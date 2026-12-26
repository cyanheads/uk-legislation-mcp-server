/**
 * @fileoverview uklaw_get_amendments — effects (amendments, repeals,
 * commencements, modifications) recorded against an item or made by it, from
 * the changes feeds, filterable by counterpart item, applied status, and
 * provision.
 * @module mcp-server/tools/definitions/get-amendments
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { decodeCursor, encodeCursor } from '@/services/legislation/cursor.js';
import {
  getLegislationService,
  SCAN_PAGE_SIZE,
} from '@/services/legislation/legislation-service.js';
import {
  normalizeProvision,
  parseItemInput,
  splitProvisionExtent,
} from '@/services/legislation/provision-path.js';
import {
  CHANGES_COVERAGE,
  codesIn,
  EU_TYPE_CODES,
  supportsChangesFeed,
} from '@/services/legislation/reference-data.js';
import type { ItemPath } from '@/services/legislation/types.js';
import { attributionLines, renderEffect } from './_markdown.js';
import {
  AttributionSchema,
  blankAsUnset,
  CursorInput,
  clampLimit,
  EffectRecordSchema,
  ItemInput,
  limitField,
  ProvisionInput,
  withClamp,
} from './_schemas.js';

/** Effects a page returns at most, or with provision the most matches: 500 effects stay under about 0.75 MB on each surface. */
const LIMIT_CAP = 500;

/** Where a provision scan's misses usually are: effects that name an enclosing heading or container, which a provision read matches (Design Decision 85). */
const HEADING_ROUTE = `An effect on a heading names the enclosing cross-heading, Chapter or Part instead of the provision (e.g. "rule 77.3 heading" in uksi/1998/3132 names part/77/crossheading/1), which this URI match misses: a uklaw_get_document read of the provision lists the effects on its enclosing provisions, or pass the enclosing path as provision here. The provision's applied history is in its annotations in uklaw_get_document.`;

/** Draft type codes, numbered by ISBN: the changes feeds index none of them (Design Decision 66). */
const DRAFT_TYPES = codesIn('draft');

const DRAFTS_UNINDEXED =
  "legislation.gov.uk's changes feeds do not index drafts: a draft is not amended, and amends nothing, until it is made.";

const PRE_1994 =
  'Effects are normally recorded only from amending legislation of 1994 onwards (uklaw_list_reference topic coverage), so the changes feeds hold few or none made by a pre-1963 Act.';

/** The latest year legislation.gov.uk refuses in a changes feed's affecting segment: every such path 404s, effects or not (Design Decision 90). */
const LAST_REFUSED_AFFECTING_YEAR = 2001;

/**
 * Standalone provisions holding every provision under one child keyword: legislation.gov.uk
 * addresses a Schedule as schedule/N and an Annex as annex/N, never under schedules or annexes,
 * so the scan matches the child keyword, as for a container provision, whole-item effects
 * included. A `Map`, because the key is caller input.
 */
const HELD_UNDER: ReadonlyMap<string, string> = new Map([
  ['schedules', 'schedule'],
  ['annexes', 'annex'],
]);

/**
 * Where the provisions inside a standalone provision sit when no one path holds them, so no
 * effect names it, and the uklaw_get_document read whose outline lists their paths; undefined
 * when effects can be matched to it. The introduction of UK legislation, the signature, the
 * explanatory note and the note as to earlier commencement orders hold no provision at a path
 * of their own, so effects naming them match as for any provision.
 */
function heldElsewhere(
  provision: string,
  item: ItemPath,
): { listedBy: string; where: string } | undefined {
  const itemOutline = `uklaw_get_document with item ${item.path} and no provision`;
  if (provision === 'body') {
    return {
      where:
        "the body's Parts, sections, articles and regulations sit at their own paths (part/2, section/45, article/5)",
      listedBy: `${itemOutline} lists their paths in the item's outline`,
    };
  }
  if (provision === 'attachments') {
    return {
      where: 'each attachment sits at a path of its own (attachment/1, attachment/2, …)',
      listedBy: `${itemOutline} lists their paths at the end of the item's outline`,
    };
  }
  // The item outline lists no recital: only a read of the introduction itself outlines them.
  if (provision === 'introduction' && EU_TYPE_CODES.has(item.type)) {
    return {
      where:
        "an EU instrument's recitals sit at their own paths (division/1, division/2, …) or have none",
      listedBy: `uklaw_get_document with item ${item.path} and provision introduction lists their paths in its outline`,
    };
  }
  return undefined;
}

/** True when legislation.gov.uk refuses a normalized item path as a changes feed's affecting segment. */
function refusedAsAffecting(path: string): boolean {
  const year = /^[a-z]+\/(\d{4})(?:\/|$)/.exec(path)?.[1];
  return year !== undefined && Number(year) <= LAST_REFUSED_AFFECTING_YEAR;
}

/** The note on every response whose counterpart is matched over the affected side's own feed (Design Decision 90). */
function matchedLocally(feed: string, madeBy: ItemPath): string {
  return `Matched locally: legislation.gov.uk refuses a changes feed filtered by an affecting item dated before 2002, so this call read the effects on ${feed} and kept those made by ${madeBy.full ? madeBy.path : `an item under ${madeBy.path}`}. total and scan count the effects on ${feed}; limit caps the matches returned.`;
}

/**
 * Message and recovery for a regnal item or counterpart (Design Decision 64).
 * An item on the affected side is indexed under its calendar year, where
 * upstream records some of its effects at the calendar-year path, which the
 * Acts of two sessions can share: the recovery says which effects there are
 * the Act's. On the affecting side the feeds hold effects made from 1994 on,
 * so a pre-1963 Act there is reached through the other item's feed. A
 * counterpart is dropped and filtered by its effect side.
 */
function regnalRefusal(
  field: 'item' | 'counterpart',
  item: ItemPath,
  side: 'affected' | 'affecting',
  provision?: string,
): { hint: string; message: string } {
  const message = `${field} "${item.path}" addresses ${item.full ? 'a pre-1963 Act' : 'the Acts of a pre-1963 session'} by regnal year; legislation.gov.uk's changes feeds index effects by calendar year and chapter number, so they cannot be queried by this path.`;
  if (side === 'affecting') {
    const keep = `keep the effects whose affecting.item ${item.full ? `is ${item.path}` : `starts with ${item.path}/`}`;
    return {
      message,
      hint:
        field === 'counterpart'
          ? `${PRE_1994} Call again without counterpart and ${keep}.`
          : `${PRE_1994} To see what ${item.path} changed, call uklaw_get_amendments on the amended item (direction affected) and ${keep}, or read that item's annotations with uklaw_get_document.`,
    };
  }
  if (field === 'counterpart') {
    return {
      message,
      hint: item.full
        ? `Call again without counterpart. An effect is on ${item.path} when its affected.item is ${item.path} or its provision URIs sit under it; one naming only its calendar-year path (uklaw_get_document reports item.year) may be on another Act, as two sessions sitting in one calendar year can share a chapter number.`
        : `Call again without counterpart. An effect is on an Act of the session when its affected.item or its provision URIs sit under ${item.path}/; one naming only a calendar-year path of a year the session sat in may be on an Act of another session.`,
    };
  }
  // The provision filter matches a URI under the regnal path from the calendar path, so the provision rides the call.
  if (item.full) {
    return {
      message,
      hint: `Call uklaw_get_amendments with item ${item.type}/YYYY/${item.number}${provision ? ` and provision ${provision}` : ''}, where YYYY is the calendar year uklaw_get_document reports as item.year for ${item.path}. An effect is on ${item.path} when its affected.item is ${item.path} or its provision URIs sit under it; one naming only the calendar-year path may be on another Act, as two sessions sitting in one calendar year can share a chapter number.`,
    };
  }
  const route = `Call uklaw_get_amendments with item ${item.type}/YYYY for each calendar year the session ${item.path} sat in (uklaw_get_document reports item.year for any Act of it). An effect is on an Act of the session when its affected.item or its provision URIs sit under ${item.path}/; one naming only a calendar-year path may be on an Act of another session.`;
  const hint = provision
    ? `${route} provision filters one Act: pass it with that Act's calendar-year path, ${item.type}/YYYY/{number}.`
    : route;
  return { message, hint };
}

export const getAmendmentsTool = tool('uklaw_get_amendments', {
  title: 'List amendments to or by legislation',
  description: `List effects (amendments, repeals, revocations, commencements, modifications) recorded against an item (affected) or made by it (affecting). Filter by the other item (counterpart), applied status (unapplied = work not yet applied to the revised text) and provision. item may be partial (ukpga/2018 = effects on 2018 Acts). ${CHANGES_COVERAGE} With both sides given, an affecting path dated before 2002 is matched locally over the affected feed. Each effect names both sides with provision links, in-force dates and reasons where recorded. For a provision's applied history, see its annotations where available in uklaw_get_document.`,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  auth: ['tool:uklaw_get_amendments:read'],
  input: z.object({
    item: ItemInput.describe(
      `Item path or legislation.gov.uk URI (ukpga/2018/12), or a partial path: a type (uksi) or type and year (ukpga/2018). Get a full path from uklaw_lookup_citation or uklaw_search_legislation. A pre-1963 Act takes its calendar year (ukpga/1925/20, not ukpga/Geo5/15-16/20); its effects name the regnal path or that calendar-year path, which two sessions in one year can share, so an effect naming only the calendar-year path may be on another Act. Drafts (${DRAFT_TYPES.join(', ')}) are not in the changes feeds.`,
    ),
    direction: blankAsUnset(z.enum(['affected', 'affecting']).default('affected')).describe(
      'affected: changes made to item. affecting: changes item makes to other legislation; for an item dated 2001 or earlier legislation.gov.uk lists these only per amended item, passed as counterpart.',
    ),
    counterpart: blankAsUnset(ItemInput.optional()).describe(
      "Restrict to effects involving this other item (full or partial item path, without a provision, e.g. uksi/2019/419 or uksi/2026) — the amending item for direction affected, the amended item for affecting. A pre-1963 Act takes its calendar year, not its regnal path; drafts are not in the changes feeds. legislation.gov.uk cannot filter by an amending item dated 2001 or earlier, so that one is matched over the amended item's own feed, up to 1,500 effects a call as provision is; continue with next_cursor.",
    ),
    status: blankAsUnset(z.enum(['all', 'unapplied', 'applied']).default('all')).describe(
      'unapplied: effects not yet applied to the revised text; applied: already applied; all: both.',
    ),
    provision: blankAsUnset(ProvisionInput.optional()).describe(
      "Keep only effects touching this provision of item (path or shorthand, e.g. section/45 or s. 45), including effects on the whole item; schedules keeps those inside any Schedule, annexes inside any Annex. body, attachments and an EU instrument's introduction are refused: pass a provision inside them. A provision item carries must be this one. Needs a full item path. legislation.gov.uk cannot filter by provision, so each call scans up to 1,500 effects; continue with next_cursor.",
    ),
    limit: limitField(
      LIMIT_CAP,
      20,
      'Effects per page, or on a scan (provision, or a counterpart matched locally) the most matches returned',
    ),
    cursor: blankAsUnset(CursorInput.optional()).describe(
      'next_cursor from the previous call, passed with the other inputs unchanged; omit for the first page.',
    ),
  }),
  output: z.object({
    effects: z
      .array(EffectRecordSchema)
      .describe('Effects on this page, most recently modified first; empty when none matched.'),
    query: z
      .object({
        item: z.string().describe('Item path queried.'),
        direction: z.string().describe('Direction queried: affected or affecting.'),
        counterpart: z
          .string()
          .optional()
          .describe('Counterpart item path; present only when counterpart was given.'),
        status: z.string().describe('Applied-status filter: all, unapplied, or applied.'),
        provision: z
          .string()
          .optional()
          .describe('Provision path filtered on; present only when provision was given.'),
      })
      .describe('The query as normalized.'),
    total: z
      .number()
      .describe(
        'Total effects legislation.gov.uk holds for this query, or on a scan for the feed scanned (before any provision or local counterpart filter).',
      ),
    has_more: z.boolean().describe('True when more effects remain — call again with next_cursor.'),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor to continue; present only when has_more is true.'),
    scan: z
      .object({
        effects_scanned: z.number().describe('Effects examined by this call.'),
        pages_scanned: z.number().describe('Pages of 500 effects read by this call.'),
        total_effects: z
          .number()
          .describe(
            "Effects legislation.gov.uk holds in the feed scanned before filtering: the item's, or for a counterpart matched locally in direction affecting the counterpart's.",
          ),
      })
      .optional()
      .describe(
        'Coverage of this call; present only on a scan: filtering by provision, or a counterpart matched locally.',
      ),
    attribution: AttributionSchema,
  }),
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance when nothing matched or the list continues, opening with a note when limit was above the cap and closing with a note naming any expired cached copy the result uses because legislation.gov.uk refused its revalidation or the request queue shed it.',
      ),
    truncated: z.boolean().optional().describe('True when the list was capped at limit.'),
    shown: z.number().optional().describe('Effects returned.'),
    cap: z.number().optional().describe('The limit applied.'),
  },
  errors: [
    {
      reason: 'invalid_item',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'item or counterpart is not a (partial) item path or legislation.gov.uk URI, or its type code is unknown, or counterpart carries a provision.',
      recovery:
        'Pass an item path such as ukpga/2018/12, or a type and year such as uksi/2026; uklaw_list_reference topic types lists the codes.',
    },
    {
      reason: 'regnal_item',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'item or counterpart is a pre-1963 regnal path (ukpga/Geo5/15-16/20, aep/Ann/6): the changes feeds index effects by calendar year and chapter number only.',
      recovery:
        'Query the Act by its calendar-year path (ukpga/1925/20 for ukpga/Geo5/15-16/20; uklaw_get_document reports item.year): an effect naming the regnal path is on the Act, and one naming only the calendar-year path may be on another Act sharing it.',
    },
    {
      reason: 'draft_item',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: `item or counterpart is draft legislation (${DRAFT_TYPES.join(', ')}), which the changes feeds do not index.`,
      recovery:
        "Once made, an instrument is published under its own path with a calendar year and number: find it by title with uklaw_search_legislation (types secondary) and pass that path as item. uklaw_get_document reads a draft's own text.",
    },
    {
      reason: 'unsupported_feed',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      retryable: false,
      when: `item or counterpart requires an unavailable feed filter. ${CHANGES_COVERAGE}`,
      recovery:
        'Use uklaw_list_reference topic coverage to check available filters and uklaw_get_document for effects attached to a specific document.',
    },
    {
      reason: 'invalid_provision',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: "provision cannot be normalized, conflicts with a provision embedded in item, or is body, attachments or an EU instrument's introduction, whose provisions sit at paths of their own.",
      recovery:
        "Pass a provision path such as section/45 or schedule/2/paragraph/3; uklaw_list_reference topic provision_paths lists the forms. In place of body or attachments pass a path from the item's outline in uklaw_get_document, and in place of an EU instrument's introduction one from the outline of a uklaw_get_document read of introduction; or call without provision.",
    },
    {
      reason: 'provision_needs_full_item',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'provision is combined with a partial item.',
      recovery:
        'Pass the full item path (type/year/number) together with provision, or drop provision to list effects for the whole range.',
    },
    {
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'cursor does not decode, belongs to a different query, or holds a position no call over that query reaches (a page past 10,000, an offset past the end of its page, or a field only uklaw_track_changes writes).',
      recovery: 'Call uklaw_get_amendments again without cursor to start from the first page.',
    },
    {
      reason: 'filter_refused',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'warning',
      when: 'legislation.gov.uk answered the changes feed with 404 or 400: a path or filter combination it does not accept; or direction affecting names an item dated 2001 or earlier without a counterpart, a feed it refuses.',
      recovery:
        'Check item and counterpart with uklaw_lookup_citation, then retry with a shorter counterpart path (type or type and year) or without counterpart.',
      thrownBy: 'service',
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
        'Wait the retryAfter seconds in the error data, then call uklaw_get_amendments again.',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const served = clampLimit('uklaw_get_amendments', input.limit, LIMIT_CAP, ctx);
    const parsed = parseItemInput(input.item, { allowPartial: true });
    if (!parsed) {
      throw ctx.fail(
        'invalid_item',
        `"${input.item}" is not a legislation item path or legislation.gov.uk URI.`,
      );
    }
    const counterpart =
      input.counterpart !== undefined
        ? parseItemInput(input.counterpart, { allowPartial: true })
        : undefined;
    if (input.counterpart !== undefined && !counterpart) {
      throw ctx.fail(
        'invalid_item',
        `counterpart "${input.counterpart}" is not a legislation item path or URI.`,
      );
    }
    const counterpartSide = input.direction === 'affected' ? 'affecting' : 'affected';
    if (counterpart?.provision) {
      throw ctx.fail(
        'invalid_item',
        `counterpart "${input.counterpart}" names a provision (${counterpart.provision}); counterpart takes an item path, and legislation.gov.uk cannot filter effects by the counterpart's provision.`,
        {
          recovery: {
            hint: `Pass counterpart "${counterpart.item.path}" and read the counterpart's provisions in each effect's ${counterpartSide}.provisions; provision filters on item's side only.`,
          },
        },
      );
    }
    let provision = parsed.provision;
    if (input.provision !== undefined) {
      const normalized = normalizeProvision(input.provision);
      if (!normalized) {
        throw ctx.fail(
          'invalid_provision',
          `"${input.provision}" is not a provision path or citation shorthand.`,
        );
      }
      // Effects name provisions without an extent, so a trailing extent is dropped, as parseItemInput drops one from an item URI.
      const own = splitProvisionExtent(normalized).provision;
      if (provision && provision !== own) {
        throw ctx.fail(
          'invalid_provision',
          `item carries provision ${provision} but provision is ${own}; pass one of them.`,
        );
      }
      provision = own;
    }
    // Refused after the item checks: its recovery names calls a partial, regnal or draft item is refused.
    const held = provision ? heldElsewhere(provision, parsed.item) : undefined;
    if (parsed.item.regnal) {
      const { message, hint } = regnalRefusal(
        'item',
        parsed.item,
        input.direction,
        held ? undefined : provision,
      );
      throw ctx.fail('regnal_item', message, { recovery: { hint } });
    }
    if (DRAFT_TYPES.includes(parsed.item.type)) {
      throw ctx.fail(
        'draft_item',
        `item "${parsed.item.path}" is draft legislation; ${DRAFTS_UNINDEXED}`,
      );
    }
    if (counterpart?.item.regnal) {
      const { message, hint } = regnalRefusal('counterpart', counterpart.item, counterpartSide);
      throw ctx.fail('regnal_item', message, { recovery: { hint } });
    }
    if (counterpart && DRAFT_TYPES.includes(counterpart.item.type)) {
      throw ctx.fail(
        'draft_item',
        `counterpart "${counterpart.item.path}" is draft legislation; ${DRAFTS_UNINDEXED}`,
        {
          recovery: {
            hint: 'Call again without counterpart, or once the instrument is made pass its own path as counterpart: find it by title with uklaw_search_legislation (types secondary).',
          },
        },
      );
    }
    // Only the affected segment goes upstream when matching an older amending item locally.
    const affected = input.direction === 'affected' ? parsed.item : counterpart?.item;
    const affecting = input.direction === 'affected' ? counterpart?.item : parsed.item;
    const refused = affecting !== undefined && refusedAsAffecting(affecting.path);
    if (affected && !supportsChangesFeed(affected.type, 'affected')) {
      const field = input.direction === 'affected' ? 'item' : 'counterpart';
      const hint =
        affected.type === 'eut'
          ? 'Find the treaty in https://www.legislation.gov.uk/eut/data.feed and follow its document link to check the text directly.'
          : affected.full
            ? `Read ${affected.path} with uklaw_get_document for effects attached to the document. These may be incomplete.`
            : `Use uklaw_search_legislation with types ["${affected.type}"]${affected.year ? ` and year ${affected.year}` : ''}, then pass a full item path to uklaw_get_document for any attached effects.`;
      throw ctx.fail(
        'unsupported_feed',
        `legislation.gov.uk does not accept ${field} "${affected.path}" as an affected filter for any status.`,
        { recovery: { hint } },
      );
    }
    if (
      affecting &&
      !(refused && counterpart) &&
      !supportsChangesFeed(affecting.type, 'affecting')
    ) {
      const field = input.direction === 'affecting' ? 'item' : 'counterpart';
      const target = affected ? `item ${affected.path}` : 'a supported amended item';
      const match = affecting.full ? `is ${affecting.path}` : `starts with ${affecting.path}/`;
      throw ctx.fail(
        'unsupported_feed',
        `legislation.gov.uk does not accept ${field} "${affecting.path}" as an affecting filter for any status.`,
        {
          recovery: {
            hint: refused
              ? `Pass a supported amended item as counterpart to match ${affecting.path} locally over its feed.`
              : `Call uklaw_get_amendments with ${target}, direction affected and no counterpart. Keep effects whose affecting.item ${match}.`,
          },
        },
      );
    }
    if (provision && !parsed.item.full) {
      throw ctx.fail(
        'provision_needs_full_item',
        `provision needs a full item path; "${parsed.item.path}" is partial.`,
      );
    }
    if (held) {
      throw ctx.fail(
        'invalid_provision',
        `provision ${provision} names no path the provisions inside it sit under: ${held.where}. Effects name those paths, never ${provision}, so none can be matched to it.`,
        {
          recovery: {
            hint: `Call uklaw_get_amendments without provision to list every effect on ${parsed.item.path}, or pass one provision inside ${provision}: ${held.listedBy}. When that read returns text rather than an outline, it lists no paths: call without provision.`,
          },
        },
      );
    }
    // legislation.gov.uk 404s every changes feed whose affecting segment is dated 2001 or earlier (Design Decision 90).
    if (refused && !counterpart) {
      const path = parsed.item.path;
      throw ctx.fail(
        'filter_refused',
        `legislation.gov.uk refuses every changes feed whose affecting item is dated 2001 or earlier, so it cannot list the effects ${path} made.`,
        {
          recovery: {
            hint: `Call uklaw_get_amendments with the amended item as item and counterpart ${path}: the effects ${path} made on it are matched over that item's own feed.`,
          },
        },
      );
    }
    const local =
      refused && affecting && counterpart
        ? matchedLocally(
            input.direction === 'affected' ? parsed.item.path : counterpart.item.path,
            affecting,
          )
        : undefined;
    const scanning = provision !== undefined || local !== undefined;
    const queryKey = [
      'amendments',
      parsed.item.path,
      input.direction,
      counterpart?.item.path ?? '',
      input.status,
      provision ?? '',
      // The applied limit: a cursor issued at or below the cap keeps its key, and a clamped call continues at any limit above it.
      scanning ? '' : served.limit,
    ].join('|');
    // A scan resumes inside a 500-effect page; a plain page reads `limit` effects (Design Decision 75).
    const position =
      input.cursor !== undefined
        ? decodeCursor(input.cursor, queryKey, {
            pageSize: scanning ? SCAN_PAGE_SIZE : served.limit,
          })
        : { page: 1, offset: 0 };
    if (!position) {
      throw ctx.fail(
        'invalid_cursor',
        'cursor does not decode, belongs to a different query, or holds a position no call over this query reaches.',
      );
    }

    const outcome = await getLegislationService().getAmendments(
      {
        item: parsed.item,
        direction: input.direction,
        ...(counterpart
          ? { counterpart: { item: counterpart.item, local: local !== undefined } }
          : {}),
        status: input.status,
        // schedules and annexes are matched as the keyword their members sit under.
        ...(provision ? { provision: HELD_UNDER.get(provision) ?? provision } : {}),
        limit: served.limit,
        position,
      },
      ctx,
    );

    const nextCursor = outcome.next ? encodeCursor(queryKey, outcome.next) : undefined;
    // A document's annotations describe changes to it, not changes it makes to other items.
    const provisionRoute =
      input.direction === 'affected'
        ? HEADING_ROUTE
        : 'Call again without provision to see effects made by the item, including those that name no amending provision.';
    /** A branch's notice: the clamp sentence first, then the local-match note, then any stale-copy disclosure. */
    const say = (text: string) =>
      withClamp(served, [text, local].filter(Boolean).join(' '), outcome.staleNotice);
    if (outcome.effects.length === 0 && input.cursor !== undefined && outcome.scan) {
      ctx.enrich.notice(
        say(
          outcome.hasMore
            ? `No further matches in the ${outcome.scan.effects_scanned} effects scanned this call; call again with cursor set to next_cursor to scan further.`
            : `No further matches: this call scanned the last ${outcome.scan.effects_scanned} of ${outcome.scan.total_effects} effects, so the scan is complete.${provision ? ` If earlier pages returned no match either, no effect references this provision by URI. ${provisionRoute}` : ''}`,
        ),
      );
    } else if (outcome.effects.length === 0) {
      const fragments: string[] = ['No effects matched.'];
      if (outcome.total === 0) {
        fragments.push(
          'The changes feed returns an empty list for an item that does not exist as readily as for one with no recorded effects; confirm the item with uklaw_lookup_citation.',
        );
      }
      fragments.push(
        'Effects are normally recorded only from amending legislation of 1994 onwards; uklaw_list_reference topic coverage has the details.',
      );
      if (input.status !== 'all') fragments.push('Retry with status "all".');
      if (outcome.scan && outcome.hasMore) {
        fragments.push(
          `Only the first ${outcome.scan.effects_scanned} of ${outcome.scan.total_effects} effects were scanned; call again with cursor to continue${provision && input.direction === 'affected' ? ", or read the provision's applied history in the annotations of uklaw_get_document" : ''}.`,
        );
      } else if (outcome.scan && provision) {
        fragments.push(`No effect references this provision by URI. ${provisionRoute}`);
      }
      ctx.enrich.notice(say(fragments.join(' ')));
    } else if (outcome.capped) {
      ctx.enrich.truncated({
        shown: outcome.effects.length,
        cap: served.limit,
        guidance: say('More effects remain: call again with cursor set to next_cursor.'),
      });
    } else if (outcome.stoppedEarly && outcome.scan) {
      ctx.enrich.notice(
        say(
          `Scanned ${outcome.scan.effects_scanned} of ${outcome.scan.total_effects} effects this call; call again with cursor set to next_cursor to scan further.`,
        ),
      );
    } else {
      const notice = say('');
      if (notice) ctx.enrich.notice(notice);
    }

    return {
      effects: outcome.effects,
      query: {
        item: parsed.item.path,
        direction: input.direction,
        ...(counterpart ? { counterpart: counterpart.item.path } : {}),
        status: input.status,
        ...(provision ? { provision } : {}),
      },
      total: outcome.total,
      has_more: outcome.hasMore,
      ...(nextCursor ? { next_cursor: nextCursor } : {}),
      ...(outcome.scan ? { scan: outcome.scan } : {}),
      attribution: outcome.attribution,
    };
  },

  format: (result) => {
    const q = result.query;
    const more = `has_more: ${result.has_more}${result.next_cursor ? ` · next_cursor: \`${result.next_cursor}\`` : ''}`;
    const lines = [
      `## Effects ${q.direction === 'affected' ? 'on' : 'made by'} \`${q.item}\``,
      `**Query:** direction ${q.direction} · status ${q.status}${q.counterpart ? ` · counterpart \`${q.counterpart}\`` : ''}${q.provision ? ` · provision \`${q.provision}\`` : ''}`,
    ];
    // On a provision scan, total (= scan.total_effects) is the item's whole feed, not a match count, so it is labelled as the item's; scan figures cover this call only.
    if (result.scan) {
      // A counterpart matched locally in direction affecting scans the counterpart's feed (Design Decision 90).
      const held =
        q.counterpart !== undefined && q.direction === 'affecting' && refusedAsAffecting(q.item)
          ? 'counterpart'
          : 'item';
      lines.push(
        `**Matched this call:** ${result.effects.length} · ${held} total: ${result.total} · ${more}`,
        `**Scan:** ${result.scan.effects_scanned} of ${result.scan.total_effects} effects held for the ${held} scanned this call (${result.scan.pages_scanned} page(s))`,
      );
    } else {
      lines.push(`**Total:** ${result.total} · shown ${result.effects.length} · ${more}`);
    }
    lines.push('');
    for (const e of result.effects) lines.push(renderEffect(e));
    lines.push('', attributionLines(result.attribution));
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
