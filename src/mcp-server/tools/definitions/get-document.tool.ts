/**
 * @fileoverview uklaw_get_document — reads one item or provision as current,
 * enacted/made, or dated text with its editorial status, annotations, the
 * unapplied effects touching it, available versions, the item's made, laid
 * and in-force dates, links to its associated documents, and attribution.
 * Oversized reads return an outline to narrow from.
 * @module mcp-server/tools/definitions/get-document
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { ASSOCIATED_DOCUMENT_KINDS } from '@/services/legislation/clml/metadata.js';
import {
  getLegislationService,
  unappliedArgs,
} from '@/services/legislation/legislation-service.js';
import {
  isCalendarDate,
  normalizeProvision,
  parseItemInput,
  splitProvisionExtent,
} from '@/services/legislation/provision-path.js';
import { CHANGES_COVERAGE, supportsChangesFeed } from '@/services/legislation/reference-data.js';
import { attributionLines, blockquote, inline, renderEffect, uri } from './_markdown.js';
import {
  AttributionSchema,
  blankAsUnset,
  DATE_PATTERN,
  EffectRecordSchema,
  FullItemInput,
  ProvisionInput,
  TextInput,
} from './_schemas.js';

const VERSION_PATTERN = /^(current|enacted|made|adopted|created|\d{4}-\d{2}-\d{2})$/;
/** Markdown nesting depth for outline entries; deeper levels render at this depth, labelled with their level. */
const MAX_OUTLINE_INDENT = 6;

export const getDocumentTool = tool('uklaw_get_document', {
  title: 'Read UK legislation text',
  description: `Read one item or one provision of UK legislation from legislation.gov.uk — as it stands now (revised), as enacted/made, or as it stood on a date — in Markdown, with its editorial status, annotations where available, the unapplied effects touching it, the versions available, the item’s made, laid and coming-into-force dates, links to its explanatory notes or memorandum and other associated documents, and attribution. Provision-level reads are the main path; an item-level read returns the whole text only for small items and otherwise an outline of provision paths to read next. A provision too large to return whole comes back as an outline of its child provisions, or, with none to list, in chunks; text_offset reads any provision’s whole text in chunks. With match_text (item level), returns the provisions whose text matches. Revised text is an editorial consolidation that can lag: read editorial.caveat and unapplied_effects before relying on it, and use uklaw_get_amendments for supported feeds. ${CHANGES_COVERAGE} Without an affected feed, only attached effects are counted.`,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  auth: ['tool:uklaw_get_document:read'],
  input: z.object({
    item: FullItemInput.describe(
      'Item path {type}/{year}/{number} — ukpga/2018/12, uksi/2019/419, eur/2016/679, ukpga/Eliz2/3-4/19 — or any legislation.gov.uk URI (a URI carrying a provision, extent, version, or /welsh is split into those parts; a version or /welsh in the URI applies unless the version or language input is set). An extent segment after the provision (…/schedule/7/paragraph/15/ni, /england+wales) reads the text for that extent of a provision held as separate per-extent texts; an item-level read ignores it. Get it from uklaw_lookup_citation or uklaw_search_legislation. A path legislation.gov.uk serves at another path — a pre-1963 Act by calendar year (ukpga/1925/20 is ukpga/Geo5/15-16/20), a Welsh SI of 2025 or earlier as uksi — is read there, and item.path reports the served path, with a notice.',
    ),
    provision: blankAsUnset(ProvisionInput.optional()).describe(
      'Provision path — section/45/2/f, regulation/5, article/28/3, schedule/2/paragraph/3, part/3/chapter/2, introduction — or citation shorthand (s. 45(2)(f), reg. 5, art. 28(3), Sch. 2 para. 3), normalized before the request. A trailing england, wales, scotland or ni segment (schedule/7/paragraph/15/ni) is the extent, as in an item URI. item may carry the same provision, not a different one, and another extent only when the text read at this one extends there too. A provision legislation.gov.uk serves at another path (article/14 of an Act it holds as section/14) is read there, and provision.path reports the served path, with a notice. Omit to read the item; an item-level outline lists the paths.',
    ),
    version: blankAsUnset(
      z
        .string()
        .regex(
          VERSION_PATTERN,
          'Pass version as current, enacted (or made, adopted, created), or a date YYYY-MM-DD such as 2020-01-31.',
        )
        .optional(),
    ).describe(
      'current (the latest revised text, or the original text for an item never revised), enacted (made, adopted and created are synonyms — the original text), or a date YYYY-MM-DD for the text as it stood then. Omitted: the version in an item URI, else current. A future date returns the latest version; a date before the earliest revised version (1991-02-01 for most primary legislation, 2006-01-01 for Northern Ireland) returns that version, with a notice; and a date on or after the made or enactment date of an item never revised returns its original text, with a notice. version.applied reports the version served.',
    ),
    language: blankAsUnset(z.enum(['en', 'cy']).optional()).describe(
      'en, or cy for the Welsh text of Welsh legislation (asc, anaw, mwa, wsi). Omitted: cy when an item URI ends in /welsh, else en. English is returned, with a notice, when no Welsh text exists.',
    ),
    match_text: blankAsUnset(TextInput.max(200).optional()).describe(
      'Item level only (omit provision): return the outline of provisions whose text contains this term, e.g. "processor" — 100 entries per call; outline_offset reaches the rest.',
    ),
    outline_offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Where a returned outline starts: 0 lists entries 1–100, 100 the next 100. Applies only when kind is outline (ignored when text is returned, as with text_offset); a notice names the next offset while entries remain.',
      ),
    text_offset: blankAsUnset(z.number().int().min(0).optional()).describe(
      'Provision level only (ignored without provision): read the provision’s text in chunks of at most 40,000 characters, starting at this character position in its text. Only a chunk start is accepted: 0, then each next text_offset the notice names; the notice of every chunk lists them all. A provision that would come back as an outline returns its whole text this way instead, text outside its child provisions included. Omitted, a provision over 40,000 characters with no smaller child provisions returns its first chunk.',
    ),
  }),
  output: z.object({
    kind: z
      .enum(['full', 'outline', 'pdf_only'])
      .describe(
        'full: text returned; outline: a list of provisions to read instead; pdf_only: the item is held as PDF only (see links.pdf).',
      ),
    item: z
      .object({
        path: z
          .string()
          .describe(
            'Item path legislation.gov.uk serves the item at, e.g. ukpga/2018/12; a redirected input (ukpga/1925/20 → ukpga/Geo5/15-16/20) reports the served path, with a notice.',
          ),
        id_uri: z.string().describe('Identifier URI of the item.'),
        title: z.string().describe('Title of the item.'),
        title_cy: z.string().optional().describe('Welsh title, when held.'),
        type: z.string().describe('Type code, e.g. ukpga.'),
        type_label: z.string().describe('Human label of the type code.'),
        category: z
          .string()
          .optional()
          .describe(
            'Category legislation.gov.uk reports: primary, secondary, or euretained; absent when not reported.',
          ),
        year: z
          .number()
          .optional()
          .describe('Calendar year; absent when the metadata reports none.'),
        number: z
          .string()
          .optional()
          .describe('Number within the year (an ISBN for drafts); absent when not known.'),
        extent: z
          .string()
          .optional()
          .describe(
            'Territorial extent of the whole item at the version served, e.g. E+W+S+N.I.; absent when not recorded (enacted and made text records none).',
          ),
        made_date: z
          .string()
          .optional()
          .describe('Date enacted or made (YYYY-MM-DD); absent when not recorded, as on a draft.'),
        laid: z
          .array(
            z
              .object({
                date: z.string().describe('Date laid (YYYY-MM-DD).'),
                legislature: z
                  .string()
                  .describe(
                    'Legislature it was laid before, as legislation.gov.uk names it, e.g. UnitedKingdomParliament or ScottishParliament.',
                  ),
              })
              .describe('One laying.'),
          )
          .optional()
          .describe(
            'When and before which legislature the item was laid, in document order; absent when none is recorded (Acts, and many instruments).',
          ),
        coming_into_force: z
          .array(z.string())
          .optional()
          .describe(
            "Coming-into-force dates (YYYY-MM-DD) the item's metadata records, in document order; on a draft, the date it proposes. Absent when none is recorded. A provision's own commencement is in its I annotations and the effects, not here.",
          ),
      })
      .describe('The item read.'),
    provision: z
      .object({
        path: z.string().describe('Provision path, e.g. section/45/2/f.'),
        id_uri: z.string().describe('Identifier URI of the provision.'),
        label: z.string().describe('Human label, e.g. "Section 45(2)(f)".'),
        heading: z
          .string()
          .optional()
          .describe(
            "Heading of the provision: its title (a section's heading, a Part's or Schedule's title), or a cross-heading's number when that is all it carries; absent when it has none.",
          ),
        enclosing: z
          .array(
            z
              .object({
                path: z
                  .string()
                  .describe('Provision path of the element, e.g. part/3 — pass it as provision.'),
                label: z.string().describe('Human label, e.g. "Part 3 Chapter 3".'),
                heading: z
                  .string()
                  .optional()
                  .describe(
                    'Heading of the element, by the same rule as provision.heading; absent when it has none.',
                  ),
              })
              .describe('One enclosing element.'),
          )
          .describe(
            "The elements enclosing the provision, outermost first to its parent: Part, Chapter, cross-heading, Schedule or EU division, and for a sub-provision its section and the levels between. Headings are as the version served gives them, and can carry meaning the provision's own text lacks (a commencement date, a cross-heading that is a paragraph's only heading). Empty when none encloses it (a regulation or Schedule at the top level of its item).",
          ),
        status: z
          .string()
          .optional()
          .describe(
            'Status legislation.gov.uk marks on the provision, e.g. Repealed or Prospective; absent when unmarked.',
          ),
        extent: z
          .string()
          .optional()
          .describe('Territorial extent, e.g. E+W+S+N.I.; absent when not recorded.'),
        valid_from: z
          .string()
          .optional()
          .describe(
            "Start date (YYYY-MM-DD) of this provision's own text window; it can differ from version.applied, which dates the whole document version. Both window ends come from one element, the nearest carrying either. Absent when that element records no start (enacted and made text records none), or when its window ends before it starts (a notice says so).",
          ),
        valid_to: z
          .string()
          .optional()
          .describe(
            "End date (YYYY-MM-DD) of this provision's own text window, when a later text of the provision supersedes it, from the same element as valid_from; absent while revised text is current, on enacted or made text, which records no window, and when the window ends before it starts (a notice says so).",
          ),
      })
      .optional()
      .describe('The provision read — present for provision-level reads.'),
    version: z
      .object({
        requested: z.string().describe('Version requested.'),
        applied: z
          .string()
          .describe(
            'Version served: its start date (YYYY-MM-DD), the enacted keyword, or current when no date is reported.',
          ),
        valid_to: z
          .string()
          .optional()
          .describe(
            'End date (YYYY-MM-DD) of the item version served — when a later version of the item takes over; absent for the latest version, and on enacted or made text, which records no window.',
          ),
        document_uri: z.string().describe('URI of the document served.'),
        available: z
          .array(z.string())
          .describe(
            'Versions legislation.gov.uk lists for the document plus the one served — keywords such as enacted and point-in-time dates, each usable as version.',
          ),
      })
      .describe('Version requested and served.'),
    language: z.string().describe('Language actually served (en or cy).'),
    editorial: z
      .object({
        document_status: z
          .string()
          .describe(
            'final (as enacted/made), revised, or draft as legislation.gov.uk reports it; unknown when it reports none.',
          ),
        publisher: z
          .array(z.string())
          .describe(
            'Publishers of the document as legislation.gov.uk reports them; empty when none.',
          ),
        modified: z
          .string()
          .optional()
          .describe(
            'When legislation.gov.uk last modified the document; absent when not reported.',
          ),
        outstanding_effects: z
          .number()
          .describe(
            'Effects requiring a text change not yet applied: at provision level those touching the provision, an element enclosing it (Part, Chapter, cross-heading) or a provision inside it; at item level every such effect on the item. The full count, beyond the 20 unapplied_effects lists and the effects inside an outlined provision, which it does not list. A lower bound when caveat or a notice says effects were not checked: the item has no affected feed, its feed could not be read, or only its first 500 effects were.',
          ),
        caveat: z.string().describe('How far to rely on this text, given its status.'),
      })
      .describe('Editorial status — read before relying on revised text.'),
    text: z
      .string()
      .optional()
      .describe(
        'The text as Markdown, present when kind is full; amendments are wrapped as [F1 …] keyed to annotations, footnotes as [^1] with their definitions after the body. A provision with no smaller child provisions that renders over 40,000 characters, counting its annotations, and any provision read with text_offset, comes back one chunk of at most 40,000 at a time; the notice gives the chunk’s span, the next text_offset and every chunk start. A chunk that starts inside a table opens with the table’s header rows, and each chunk carries the footnote definitions its text references; neither counts toward the offsets.',
      ),
    annotations: z
      .array(
        z
          .object({
            label: z.string().describe('Label as it appears in the text, e.g. F1, I1.'),
            type: z
              .string()
              .describe(
                'Annotation type letter: F, C, I, M, E, P, or X (uklaw_list_reference topic annotation_types).',
              ),
            type_label: z.string().describe('What the type records, e.g. Textual amendment.'),
            text: z.string().describe('Annotation text.'),
            citations: z
              .array(
                z
                  .object({
                    title: z
                      .string()
                      .optional()
                      .describe('Title of the cited item or provision, when given.'),
                    uri: z.string().describe('Identifier URI cited.'),
                  })
                  .describe('One citation.'),
              )
              .describe('Legislation the annotation cites; empty when none.'),
          })
          .describe('One annotation.'),
      )
      .optional()
      .describe(
        'Annotations referenced by the text, present when kind is full — the applied amendment history of the version served. When the text is a chunk, only those the chunk references.',
      ),
    unapplied_effects: z
      .array(EffectRecordSchema)
      .optional()
      .describe(
        'Recorded effects not yet applied to the revised text that touch this provision — whole-item effects, those on an element enclosing it (Part, Chapter, cross-heading), and when kind is full those on a provision inside it — or at item level the item’s, with those its unapplied changes feed adds when the item’s document carries none outstanding: the first 20, outstanding first, with a notice when more exist; empty when none was found, and caveat or a notice says what was not checked. An outlined provision does not list the effects inside it; a notice counts them. Absent on an item-level outline, where a notice gives the item’s count. Where the affected feed exists, uklaw_get_amendments with the item (for a pre-1963 Act, its calendar-year path, as the notices name it) and status "unapplied", without provision, lists the feed’s effects.',
      ),
    outline: z
      .array(
        z
          .object({
            provision: z.string().describe('Provision path to pass back as provision.'),
            label: z.string().describe('Human label, e.g. "Part 3".'),
            heading: z.string().optional().describe('Heading, when the provision has one.'),
            level: z.number().describe('Nesting level, from 1.'),
            status: z
              .string()
              .optional()
              .describe(
                'Status legislation.gov.uk marks on the provision, e.g. Repealed; absent when unmarked.',
              ),
            chars: z
              .number()
              .optional()
              .describe(
                'Rendered size in characters, counting the text and its annotations with their citations; present in outlines of an oversized provision, absent at item level.',
              ),
            matches_text: z
              .boolean()
              .optional()
              .describe('True when the provision matched match_text.'),
          })
          .describe('One outline entry.'),
      )
      .optional()
      .describe(
        'Provisions to read next, present when kind is outline: up to 100 entries from outline_offset; empty when outline_offset is past the end.',
      ),
    outline_notice: z
      .string()
      .optional()
      .describe(
        'How to read a provision from the outline, naming one to start with (past the outline’s end, its entry count), and, on an oversized provision’s outline, the text_offset that reads its whole text instead, how many chunks it comes back in, and whether the listed provisions hold all of its text, all of it but its own heading, or not all of it.',
      ),
    associated_documents: z
      .array(
        z
          .object({
            kind: z
              .enum(ASSOCIATED_DOCUMENT_KINDS)
              .describe(
                'notes: an Explanatory Notes, Explanatory Memorandum or Policy Note PDF, as title says; notes_correction_slip: a correction to those notes; correction_slip: a correction to the legislation itself; the rest name the document family.',
              ),
            title: z
              .string()
              .optional()
              .describe(
                'Title as legislation.gov.uk records it, e.g. UK Explanatory Memorandum; absent when none.',
              ),
            date: z
              .string()
              .optional()
              .describe('Publication date (YYYY-MM-DD); absent when not recorded.'),
            language: z
              .string()
              .optional()
              .describe(
                'Language as legislation.gov.uk words it, Welsh or Mixed (not an en/cy code); absent when not recorded, as for English.',
              ),
            uri: z.string().describe('URL of the document, usually a PDF.'),
          })
          .describe('One associated document.'),
      )
      .describe(
        'Documents legislation.gov.uk publishes with the item — explanatory notes or memorandum, policy note, correction slips, impact assessments, transposition notes, tables of origins and destinations, and others — in document order, linked, never fetched by this server; empty when none.',
      ),
    links: z
      .object({
        web: z.string().describe('legislation.gov.uk page for the version read.'),
        xml: z.string().describe('CLML XML of the version read.'),
        akn: z.string().optional().describe('Akoma Ntoso XML, when legislation.gov.uk offers it.'),
        pdf: z
          .string()
          .optional()
          .describe(
            'Original PDF in the language served, else the first listed, when held (linked, never fetched by this server).',
          ),
        notes: z
          .string()
          .optional()
          .describe(
            'legislation.gov.uk page of the explanatory notes (Acts), explanatory memorandum (UK and Northern Ireland instruments, drafts) or policy note (Scottish instruments); on a provision read of an Act it can name that provision’s notes. Absent when none.',
          ),
      })
      .describe('Links to the document.'),
    attribution: AttributionSchema,
  }),
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Notices: the path an item or provision input is served at, the separate per-extent texts a provision holds (the one returned and the item URI that reads each other one), an extent in item that could not be checked against the text read at the one in provision, Welsh fallback, original text served for a dated read, a later version served for a date before the earliest revised version, an item.made_date outside the year in the item path, an omitted provision window, the unapplied effects an item outline or an outlined provision leaves out, unapplied effects in the item’s unapplied changes feed (on the item, or on the provision and its enclosing or contained provisions) that could not be checked, how many effects of a multi-page unapplied changes feed were checked, truncated lists, an outline window with the outline_offset that continues it, an oversized provision returned whole or in chunks (its full size; for a chunk, its span, the next text_offset, every chunk start, and that the offsets hold while version.applied and editorial.modified are unchanged), how to continue, and last, any expired cached copy the result uses because legislation.gov.uk refused its revalidation or the request queue shed it.',
      ),
  },
  errors: [
    {
      reason: 'invalid_item',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'item is not a full {type}/{year}/{number} item path or legislation.gov.uk URI, its type code is unknown, or a URI carries an unreadable provision.',
      recovery:
        'Pass an item path such as ukpga/2018/12 from uklaw_lookup_citation or uklaw_search_legislation; uklaw_list_reference topic types lists the codes.',
    },
    {
      reason: 'invalid_provision',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'provision cannot be normalized, carries more than one extent segment, or conflicts with a provision embedded in item; or item carries another extent than provision, and the text read at provision’s extent does not extend there.',
      recovery:
        'Pass a provision path such as section/45/2/f, regulation/5, article/28 or schedule/2/paragraph/3; uklaw_list_reference topic provision_paths lists the forms.',
    },
    {
      reason: 'invalid_version',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'version is shaped YYYY-MM-DD but is not a real calendar date, or a URI carried an unsupported version.',
      recovery: 'Pass version as current, enacted, or a calendar date such as 2020-01-31.',
    },
    {
      reason: 'ambiguous_item',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'item names more than one item on legislation.gov.uk (a 300), as a pre-1963 calendar year and chapter shared by two parliamentary sessions does: ukpga/1955/19.',
      recovery:
        'Pass one of the item paths the error names as item; data.candidates gives the title of each.',
    },
    {
      reason: 'invalid_text_offset',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'text_offset is not where a chunk of the provision’s text starts, or is past the end of the text.',
      recovery:
        'Call again with text_offset 0, or with one of the chunk starts the error message lists; each chunk’s notice names the next. Start again at text_offset 0 when a chunk already read reports another version.applied or editorial.modified than the message names.',
    },
    {
      reason: 'match_text_needs_item_level',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'match_text is combined with provision.',
      recovery:
        'Call uklaw_get_document with match_text and no provision to find matching provisions, then read one with provision.',
    },
    {
      reason: 'document_not_found',
      code: JsonRpcErrorCode.NotFound,
      severity: 'notice',
      when: 'legislation.gov.uk has no such item, or the identifier check that would tell a missing item from a missing provision could not run in time.',
      recovery:
        'Resolve the item with uklaw_lookup_citation or uklaw_search_legislation, then call uklaw_get_document with the returned item path.',
    },
    {
      reason: 'provision_not_found',
      code: JsonRpcErrorCode.NotFound,
      severity: 'notice',
      when: 'The item exists but has no document at that provision path, extent and version.',
      recovery:
        "Call uklaw_get_document without provision to list this item's provision paths; if the provision was inserted later, use version current or a later date; for an extent the provision has no separate text for, read it without the extent segment.",
    },
    {
      reason: 'version_not_found',
      code: JsonRpcErrorCode.NotFound,
      severity: 'notice',
      when: 'Item level: the item exists but has no version at the requested date (the date precedes it).',
      recovery:
        'Call uklaw_get_document with version enacted or current; version.available in that response lists the dated versions.',
    },
    {
      reason: 'upstream_refused',
      code: JsonRpcErrorCode.RateLimited,
      when: 'legislation.gov.uk answered 403 or 429 (its fair use rate limit or a block).',
      recovery:
        'Wait the retryAfter seconds in the error data (five minutes after a block) before calling again; cached searches and documents keep working meanwhile.',
      thrownBy: 'service',
    },
    {
      reason: 'pacer_shed',
      code: JsonRpcErrorCode.RateLimited,
      when: 'The shared request queue cannot start this call within its deadline.',
      recovery:
        'Wait the retryAfter seconds in the error data, then call uklaw_get_document again.',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const parsed = parseItemInput(input.item);
    if (!parsed?.item.full) {
      throw ctx.fail(
        'invalid_item',
        `"${input.item}" is not a legislation item path or legislation.gov.uk URI.`,
      );
    }
    let provision = parsed.provision;
    let extent = parsed.extent;
    /** Set when item carries another extent than provision: the text read is checked against it (Design Decision 93). */
    let itemExtent: string | undefined;
    if (input.provision !== undefined) {
      const normalized = normalizeProvision(input.provision);
      if (!normalized) {
        throw ctx.fail(
          'invalid_provision',
          `"${input.provision}" is not a provision path or citation shorthand.`,
        );
      }
      /** A trailing extent member names one of the provision's per-extent texts (Design Decision 93). */
      const own = splitProvisionExtent(normalized);
      /** Checked first: a second extent segment left on the path would read as the provision itself. */
      if (splitProvisionExtent(own.provision).extent) {
        throw ctx.fail(
          'invalid_provision',
          `provision ${normalized} carries more than one extent segment; pass one of them.`,
        );
      }
      if (provision && provision !== own.provision) {
        throw ctx.fail(
          'invalid_provision',
          `item carries provision ${provision} but provision is ${own.provision}; pass one of them.`,
        );
      }
      /**
       * Two extent names can read one text or two, which only the text read can tell, so the
       * provision's extent is read and the item's checked against that text's extent; both are
       * normalized, so NI and ni agree.
       */
      if (extent && own.extent && extent !== own.extent) itemExtent = extent;
      provision = own.provision;
      extent = own.extent ?? extent;
    }
    const version = input.version ?? parsed.version ?? 'current';
    if (version === 'prospective' || (DATE_PATTERN.test(version) && !isCalendarDate(version))) {
      throw ctx.fail(
        'invalid_version',
        `version ${version} is not supported: use current, enacted, or a real calendar date.`,
      );
    }
    if (input.match_text !== undefined && provision) {
      throw ctx.fail(
        'match_text_needs_item_level',
        "match_text searches an item's table of contents and cannot combine with provision.",
      );
    }
    const language = input.language ?? parsed.language ?? 'en';

    const outcome = await getLegislationService().getDocument(
      {
        item: parsed.item,
        /** An item-level read ignores the extent: the table of contents is the same for every extent. */
        ...(provision
          ? { provision, ...(extent ? { extent } : {}), ...(itemExtent ? { itemExtent } : {}) }
          : {}),
        version,
        language,
        ...(input.match_text !== undefined ? { matchText: input.match_text } : {}),
        outlineOffset: input.outline_offset,
        ...(input.text_offset !== undefined ? { textOffset: input.text_offset } : {}),
      },
      ctx,
    );

    /** A refusal built from an expired cached copy names it (Design Decision 38). */
    const stale = outcome.kind !== 'found' && outcome.stale ? ` ${outcome.stale}` : '';
    if (outcome.kind === 'ambiguous') {
      const listed = outcome.candidates.map((c) => `${c.item} (${c.title})`).join(', ');
      throw ctx.fail(
        'ambiguous_item',
        `legislation.gov.uk holds more than one item at ${parsed.item.path}${listed ? `: ${listed}` : ''}.${stale}`,
        { candidates: outcome.candidates },
      );
    }
    if (outcome.kind === 'extent_conflict') {
      throw ctx.fail(
        'invalid_provision',
        `item carries extent ${itemExtent} but provision carries extent ${extent}, and legislation.gov.uk serves the ${extent} text with extent ${outcome.served}, so it is not the ${itemExtent} text; pass one of them: drop the extent from item to read the ${extent} text, or from provision to read the ${itemExtent} text.${stale}`,
      );
    }
    if (outcome.kind === 'invalid_text_offset') {
      const why =
        outcome.offset >= outcome.length && outcome.offset > 0
          ? `is past the end of the text of ${provision}, which runs to ${outcome.length} characters`
          : `is not where a chunk of the text of ${provision} starts`;
      /** The starts hold for one version of the text, so the message names it; the declared recovery says to restart when a chunk already read names another. */
      const at = `version.applied ${outcome.applied}${outcome.modified ? ` and editorial.modified ${outcome.modified}` : ''}`;
      throw ctx.fail(
        'invalid_text_offset',
        `text_offset ${outcome.offset} ${why}; the chunks start at text_offset ${outcome.starts.join(', ')} for the text at ${at}.${stale}`,
      );
    }
    if (outcome.kind === 'not_found') {
      const where = `${parsed.item.path}${provision ? `/${provision}` : ''} at version ${version}`;
      if (outcome.which === 'provision' && provision && extent) {
        throw ctx.fail(
          'provision_not_found',
          `${parsed.item.path} exists but has no document at ${provision} for extent ${extent} (version ${version}).${stale}`,
          {
            recovery: {
              hint: `Call uklaw_get_document again without the extent segment ${extent} to read the text legislation.gov.uk holds for ${provision} at this version; provision.extent then reports where it extends.`,
            },
          },
        );
      }
      if (outcome.which === 'provision') {
        throw ctx.fail(
          'provision_not_found',
          `${parsed.item.path} exists but has no document at ${provision} (version ${version}).${stale}`,
        );
      }
      if (outcome.which === 'version') {
        throw ctx.fail(
          'version_not_found',
          `${parsed.item.path} exists but has no version at ${version}.${stale}`,
        );
      }
      if (!outcome.checkRan) {
        throw ctx.fail(
          'document_not_found',
          `legislation.gov.uk has no document at ${where}; whether the item itself exists could not be checked in time.${stale}`,
          {
            recovery: {
              hint: `Resolve the item with uklaw_lookup_citation or uklaw_search_legislation; if the item resolves, call uklaw_get_document without provision (or with version current) to list what exists.`,
            },
          },
        );
      }
      throw ctx.fail(
        'document_not_found',
        `legislation.gov.uk has no item at ${parsed.item.path}.${stale}`,
      );
    }

    if (outcome.notices.length > 0) ctx.enrich.notice(outcome.notices.join(' '));
    ctx.log.debug('Document read', {
      item: parsed.item.path,
      provision,
      kind: outcome.output.kind,
    });
    return outcome.output;
  },

  format: (result) => {
    const item = result.item;
    const dates = [
      item.made_date ? `made/enacted ${inline(item.made_date)}` : undefined,
      item.laid
        ? `laid ${item.laid.map((l) => `${inline(l.date)} (${inline(l.legislature)})`).join(', ')}`
        : undefined,
      item.coming_into_force
        ? `coming into force ${item.coming_into_force.map(inline).join(', ')}${result.editorial.document_status === 'draft' ? ' (proposed)' : ''}`
        : undefined,
    ].filter(Boolean);
    const lines = [
      `## ${inline(item.title)}${item.title_cy ? ` / ${inline(item.title_cy)}` : ''}`,
      `**Item:** \`${uri(item.path)}\` · ${item.type} (${inline(item.type_label)})${item.category ? ` · category ${inline(item.category)}` : ''} · year ${item.year ?? 'unknown'} · number ${inline(item.number ?? 'unknown')} · extent ${inline(item.extent ?? 'not recorded')} · ${uri(item.id_uri)}`,
      ...(dates.length > 0 ? [`**Dates:** ${dates.join(' · ')}`] : []),
    ];
    const p = result.provision;
    if (p) {
      const openEnd =
        result.editorial.document_status === 'revised' ? 'present' : 'an unrecorded date';
      lines.push(
        `**Provision:** ${inline(p.label)} (\`${uri(p.path)}\`)${p.heading ? ` — ${inline(p.heading)}` : ''} · ${uri(p.id_uri)}`,
        `**Status:** ${inline(p.status ?? 'none marked')} · extent ${inline(p.extent ?? 'not recorded')} · valid from ${inline(p.valid_from ?? 'an unrecorded date')} to ${inline(p.valid_to ?? openEnd)}`,
      );
      if (p.enclosing.length === 0) lines.push('**Enclosing:** none');
      else
        lines.push(
          '**Enclosing (outermost first):**',
          ...p.enclosing.map(
            (e) =>
              `- ${inline(e.label)} (\`${uri(e.path)}\`)${e.heading ? ` — ${inline(e.heading)}` : ''}`,
          ),
          // A blank line ends the list, so the next line cannot continue its last item.
          '',
        );
    }
    const v = result.version;
    lines.push(
      `**Kind:** ${result.kind} · **Version:** requested ${v.requested}, applied ${inline(v.applied)}${v.valid_to ? `, valid to ${inline(v.valid_to)}` : ''} · language ${inline(result.language)} · ${uri(v.document_uri)}`,
      `**Versions available:** ${v.available.map(inline).join(', ') || 'none listed'}`,
      `**Editorial:** status ${inline(result.editorial.document_status)} · publisher ${result.editorial.publisher.map(inline).join('; ') || 'not reported'}${result.editorial.modified ? ` · modified ${inline(result.editorial.modified)}` : ''} · outstanding effects ${result.editorial.outstanding_effects}`,
      `> ${inline(result.editorial.caveat)}`,
    );
    if (result.text !== undefined)
      lines.push('', '### Text', '', blockquote(result.text || '(no text)'));
    if (result.annotations && result.annotations.length > 0) {
      lines.push('', '### Annotations');
      for (const a of result.annotations) {
        lines.push(`- **${inline(a.label)}** (${inline(a.type)}: ${inline(a.type_label)})`);
        lines.push(
          ...blockquote(a.text || '(no text)')
            .split('\n')
            .map((line) => `  ${line}`),
        );
        if (a.citations.length > 0) {
          lines.push(
            `  - Cites: ${a.citations.map((c) => `${c.title ? `${inline(c.title)} ` : ''}<${uri(c.uri)}>`).join('; ')}`,
          );
        }
      }
    }
    if (result.outline) {
      lines.push('', '### Outline', '');
      for (const o of result.outline) {
        const facts = [
          o.status ? `status ${inline(o.status)}` : undefined,
          o.chars !== undefined ? `${o.chars} chars` : undefined,
          o.matches_text ? 'matches text' : undefined,
        ].filter(Boolean);
        const indent = '  '.repeat(Math.min(Math.max(0, o.level - 1), MAX_OUTLINE_INDENT));
        lines.push(
          `${indent}- \`${uri(o.provision)}\` ${inline(o.label)}${o.heading ? ` — ${inline(o.heading)}` : ''}${facts.length > 0 ? ` (${facts.join(', ')})` : ''} [level ${o.level}]`,
        );
      }
    }
    if (result.outline_notice) lines.push('', `**Next:** ${inline(result.outline_notice)}`);
    const effects = result.unapplied_effects;
    if (effects) {
      lines.push('', `### Unapplied effects (${effects.length} listed)`);
      /** Not "none recorded": the caveat says when effects in the item's unapplied changes feed were not checked. */
      if (effects.length === 0) lines.push('None listed.');
      for (const e of effects) lines.push(renderEffect(e));
    } else {
      lines.push(
        '',
        '### Unapplied effects',
        supportsChangesFeed(item.type, 'affected')
          ? `Not listed on an item outline; call uklaw_get_amendments with ${unappliedArgs(item.path, item.year, 'item', { code: (p) => `\`${uri(p)}\`` })} for them.`
          : 'Not listed on an item outline.',
      );
    }
    const docs = result.associated_documents;
    lines.push('', `### Associated documents (${docs.length})`);
    if (docs.length === 0) lines.push('None recorded for this item.');
    for (const d of docs) {
      lines.push(
        `- **${d.kind}**${d.title ? ` — ${inline(d.title)}` : ''}${d.date ? ` · ${inline(d.date)}` : ''}${d.language ? ` · language ${inline(d.language)}` : ''} · ${uri(d.uri)}`,
      );
    }
    const l = result.links;
    lines.push(
      '',
      `**Links:** web ${uri(l.web)} · xml ${uri(l.xml)}${l.akn ? ` · akn ${uri(l.akn)}` : ''}${l.pdf ? ` · pdf ${uri(l.pdf)}` : ''}${l.notes ? ` · notes ${uri(l.notes)}` : ''}`,
      '',
      attributionLines(result.attribution),
    );
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
