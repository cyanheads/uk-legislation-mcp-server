/**
 * @fileoverview LegislationService — one method per tool, composing the URL
 * builders, the paced client, and the CLML/Atom parsers. Each call runs on its
 * own request budget; a request after the first that cannot start ends the
 * call with what it already holds.
 * @module services/legislation/legislation-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { type ChangesFeed, parseChangesFeed } from './atom/changes-feed.js';
import {
  type PublicationEvent,
  type PublicationLogPage,
  parsePublicationLog,
} from './atom/publication-log.js';
import { parseSearchFeed, type SearchFacets, type SearchResult } from './atom/search-feed.js';
import { buildAttribution } from './attribution.js';
import {
  corroboratesTitle,
  extractTitleCandidates,
  MAX_CANDIDATES,
  normalizeTitle,
  type ParsedCitation,
  type TitleCandidate,
  type TitleSuffix,
  titleYear,
} from './citations.js';
import {
  type CitedPaths,
  effectEncloses,
  effectMadeBy,
  effectTouches,
  inUkSiSeries,
  sortOutstandingFirst,
} from './clml/effects.js';
import { type DocumentMetadata, readMetadata } from './clml/metadata.js';
import { type OutlineCoverage, type OutlineEntry, tocOutline } from './clml/outline.js';
import { type Annotation, chunkRendered, type RenderResult, renderNodes } from './clml/render.js';
import { type CursorPosition, MAX_PAGE } from './cursor.js';
import {
  bodyRoot,
  FragmentState,
  type ProvisionState,
  provisionOutline,
  provisionState,
  TEXT_BUDGET_CHARS,
  TEXT_CEILING_CHARS,
} from './fragment-state.js';
import {
  type CallBudget,
  isCannotStart,
  type LegislationClient,
  type UpstreamResult,
} from './legislation-client.js';
import {
  isCalendarDate,
  isEnactedKeyword,
  OFF_YEAR_CAVEAT,
  offYearMadeDate,
  parseItemInput,
  provisionLabel,
  versionSegment,
} from './provision-path.js';
import { supportsChangesFeed, typeByCode, typeLabel } from './reference-data.js';
import type { EffectRecord, ItemPath, ParsedItemInput } from './types.js';
import {
  changesUrl,
  contentsUrl,
  type DocumentUrlInput,
  documentPath,
  documentUrl,
  idTitleUrl,
  idUrl,
  numberLookupUrl,
  ORIGIN,
  type SearchUrlInput,
  searchUrl,
  updateUrl,
} from './urls.js';
import { attr, child, legislationPath, parseXml, toHttps, type XmlElement } from './xml.js';

/** Item-level reads fetch the whole item only when its contents list at most this many leaf provisions. */
export const WHOLE_ITEM_MAX_LEAVES = 25;
const OUTLINE_MAX = 100;
/** Unapplied effects listed on a read, at item or provision level; a notice counts the rest (Design Decision 73). */
const EFFECTS_LISTED_MAX = 20;
/** Changes-feed page size a provision scan reads; a scan cursor's offset lies below it. */
export const SCAN_PAGE_SIZE = 500;
/** Publication Log page size, fixed upstream; a track cursor's offset lies below it. */
export const LOG_PAGE_SIZE = 20;
const SCAN_MAX_PAGES = 3;
/** Longest wait on the unapplied changes feed a document read checks, inside what remains of the read's deadline (Design Decisions 85 and 101). */
const ITEM_CHECK_DEADLINE_MS = 10_000;
const LOG_MAX_REQUESTS = 4;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** The UK calendar date, read by parts: the order and separators of a formatted date vary by ICU version. */
const UK_DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const SIMPLIFIED_TABLE_NOTICE =
  'Tables with merged cells were simplified; the XML link carries the exact layout.';

// ─── search ───────────────────────────────────────────────────────────────

/** Outcome of a search call. */
export interface SearchOutcome {
  attribution: string[];
  facets?: SearchFacets;
  hasMore: boolean;
  results: SearchResult[];
  /** The sentence naming the expired cache entries the call was served ({@link staleNotice}); absent when none. */
  staleNotice?: string;
  total?: number;
}

// ─── get_document ─────────────────────────────────────────────────────────

/** Document request, inputs already validated and normalized. */
export interface DocumentQuery {
  /** The date asked for when an item held only as original text is re-read at its enacted keyword. */
  asOf?: string;
  /** Provision level: the normalized extent segment selecting one of a provision's per-extent texts (Design Decision 93). */
  extent?: string;
  item: ItemPath;
  /**
   * The extent the item input carried when the provision input carried another (`extent`): the
   * text read at `extent` is returned only when its extent covers this one too (Design Decision 93).
   */
  itemExtent?: string;
  language: 'en' | 'cy';
  matchText?: string;
  /** Index of the first outline entry to return when the read answers with an outline. */
  outlineOffset: number;
  provision?: string;
  /** The item path the caller passed, once `item` is rebound to the path legislation.gov.uk served it at (Design Decision 82). */
  requestedItem?: string;
  /** The provision path the caller passed, once `provision` is rebound to the path the last redirect hop names (Design Decision 93). */
  requestedProvision?: string;
  /** Provision level: where the chunk of the provision's text to return starts; set, the text is returned in chunks, never as an outline. */
  textOffset?: number;
  /** `current`, an enacted keyword, or a calendar date. */
  version: string;
}

/** The found arm of a document read, shaped as the tool's output. */
export interface DocumentOutput {
  annotations?: Annotation[];
  /** Documents published with the item, linked from its metadata on every read. */
  associated_documents: DocumentMetadata['associatedDocuments'];
  attribution: string[];
  editorial: {
    caveat: string;
    document_status: string;
    modified?: string;
    outstanding_effects: number;
    publisher: string[];
  };
  item: {
    category?: string;
    coming_into_force?: string[];
    /** Root `RestrictExtent`: the item's extent at the version served. */
    extent?: string;
    id_uri: string;
    laid?: NonNullable<DocumentMetadata['laid']>;
    made_date?: string;
    number?: string;
    path: string;
    title: string;
    title_cy?: string;
    type: string;
    type_label: string;
    year?: number;
  };
  kind: 'full' | 'outline' | 'pdf_only';
  language: string;
  links: { akn?: string; notes?: string; pdf?: string; web: string; xml: string };
  outline?: OutlineEntry[];
  outline_notice?: string;
  provision?: {
    /** The elements enclosing the provision that the fragment names, outermost first; outside the size budget. */
    enclosing: { heading?: string; label: string; path: string }[];
    extent?: string;
    heading?: string;
    id_uri: string;
    label: string;
    path: string;
    status?: string;
    valid_from?: string;
    valid_to?: string;
  };
  text?: string;
  /** Absent on an item-level outline, which carries a count notice instead (Design Decision 58). */
  unapplied_effects?: EffectRecord[];
  version: {
    applied: string;
    available: string[];
    document_uri: string;
    requested: string;
    /** Root `RestrictEndDate`: when the item version served was superseded. */
    valid_to?: string;
  };
}

/**
 * What a read's check of the item's unapplied changes feed left unchecked, for
 * the caveat (Design Decisions 85 and 101).
 */
type Unchecked =
  /** A provision read whose feed was not read; `near` names the enclosing or contained provisions it would have matched, when any. */
  | { kind: 'provision'; near?: string }
  /** A provision read whose feed holds more than its first page: only the `checked` effects on that page were matched. */
  | { kind: 'provision_rest'; checked: number }
  /** An item read whose feed was not read. */
  | { kind: 'item' }
  /** An item read whose feed holds more than its first page: only the `checked` effects on that page were matched. */
  | { kind: 'item_rest'; checked: number };

/** What an item read's check adds beyond its document's own effects (Design Decision 101). */
interface ItemFeedCheck {
  /** The served item's effects the feed records and the document does not carry. */
  added: EffectRecord[];
  notice?: string;
  /** Set when the feed was not read, or read only in part, for the caveat. */
  unchecked?: Unchecked;
}

/** What a provision read's item check adds beyond the fragment's own effects (Design Decision 85): `added` is the effects on the provision or an element enclosing it. */
interface ItemCheck extends ItemFeedCheck {
  /** Effects on a provision inside it that its path does not nest. */
  inside: EffectRecord[];
}

/**
 * The first page of an item's unapplied changes feed, read for a document's
 * effects check: its effects, the path it was read at (`feedItem`), and the
 * notice naming how many were matched when the feed holds more. `no_year`
 * when a regnal path's document records no calendar year to read the feed at,
 * `unread` when the feed could not be read within the call.
 */
type FeedPage =
  | { kind: 'read'; effects: EffectRecord[]; feedItem: string; notice?: string }
  | { kind: 'no_year' }
  | { kind: 'unread' };

/** An upstream answer holding a body. */
type Served = Extract<UpstreamResult, { kind: 'ok' }>;

/**
 * A fetched provision fragment: the answer it was served as, its root `IdURI`
 * and metadata, and either the state kept on its cache entry or the tree this
 * call parsed it into.
 */
type Fragment = { idUri: string | undefined; md: DocumentMetadata; served: Served } & (
  | { kept: FragmentState; root?: undefined }
  | { kept?: undefined; root: XmlElement }
);

/** A document read that ends in a refusal. */
type DocumentRefusal =
  /** The path names more than one item (a document 300); the candidates its page lists. */
  | { kind: 'ambiguous'; candidates: TitleCandidate[] }
  /**
   * `offset` (the query's `textOffset`) is not where a chunk of the provision's
   * text starts; `length` is the text's, and `applied` and `modified` the
   * `version.applied` and `editorial.modified` of the text the starts belong to.
   */
  | {
      kind: 'invalid_text_offset';
      applied: string;
      length: number;
      modified?: string;
      offset: number;
      starts: number[];
    }
  | {
      kind: 'not_found';
      /** False when the item-existence check could not run within the call's budget. */
      checkRan: boolean;
      which: 'document' | 'provision' | 'version';
    }
  /** The text read at the query's `extent` does not extend to its `itemExtent`; `served` is that text's extent, in extent codes. */
  | { kind: 'extent_conflict'; served: string };

/**
 * Outcome of a document read. A found read names the expired cached copies it
 * was served last in `notices`; a refusal names them in `stale`, for its error
 * message ({@link staleNotice}).
 */
export type DocumentOutcome =
  | { kind: 'found'; notices: string[]; output: DocumentOutput }
  | (DocumentRefusal & { stale?: string });

// ─── get_amendments ───────────────────────────────────────────────────────

/** Amendments request, inputs already validated. */
export interface AmendmentsQuery {
  /**
   * The other item; `local` when legislation.gov.uk refuses it as a feed filter, so it is
   * matched over the affected side's own feed instead (Design Decision 90).
   */
  counterpart?: { item: ItemPath; local: boolean };
  direction: 'affected' | 'affecting';
  item: ItemPath;
  limit: number;
  position: CursorPosition;
  provision?: string;
  status: 'all' | 'applied' | 'unapplied';
}

/** Outcome of an amendments call. */
export interface AmendmentsOutcome {
  attribution: string[];
  /** True when the page or provision scan filled `limit` with more of the feed left to read. */
  capped: boolean;
  effects: EffectRecord[];
  hasMore: boolean;
  next?: CursorPosition;
  /** Present on scans: a provision filter, or a counterpart matched locally. */
  scan?: { effects_scanned: number; pages_scanned: number; total_effects: number };
  /** The sentence naming the expired cache entries the call was served ({@link staleNotice}); absent when none. */
  staleNotice?: string;
  /** True when a scan stopped before the end of the feed without reaching `limit`. */
  stoppedEarly: boolean;
  total: number;
}

// ─── track_changes ────────────────────────────────────────────────────────

/** Publication Log request, inputs already validated. */
export interface TrackQuery {
  category?: string;
  contentType?: string;
  direction?: string;
  endDate: string;
  event?: string;
  item?: ItemPath;
  limit: number;
  newOnly: boolean;
  position?: CursorPosition;
  startDate: string;
}

/** Outcome of a Publication Log call. */
export interface TrackOutcome {
  attribution: string[];
  /** True when `limit` events were collected with more remaining. */
  capped: boolean;
  days: { date: string; pages_read: number; total?: number }[];
  events: PublicationEvent[];
  hasMore: boolean;
  itemLogTotal?: number;
  mode: 'day_walk' | 'item_log';
  next?: CursorPosition;
  /**
   * Item-log mode: date of the oldest log event, in or out of the window, on the pages this call
   * passed: those it walked and those a page search found wholly newer than the window, never a
   * probe past the window's first page (Design Decisions 68 and 84).
   */
  readBackTo?: string;
  /** The sentence naming the expired cache entries the call was served ({@link staleNotice}); absent when none. */
  staleNotice?: string;
}

// ─── lookup_citation ──────────────────────────────────────────────────────

/** Outcome of a citation lookup, shaped as the tool's output minus `parsed`. */
export interface LookupOutcome {
  attribution: string[];
  candidates?: { id_uri: string; item: string; title: string }[];
  document_uri?: string;
  found: boolean;
  guidance?: string;
  id_uri?: string;
  item?: string;
  made_date?: string;
  number?: string;
  provision_found?: boolean;
  provision_path?: string;
  provision_uri?: string;
  title?: string;
  title_cy?: string;
  type?: string;
  type_label?: string;
  year?: number;
}

/** Constructor dependencies. */
export interface LegislationServiceOptions {
  client: LegislationClient;
  now?: () => number;
}

function idUriFor(path: string): string {
  return `${ORIGIN}/id/${path}`;
}

function asCandidate({ item, id_uri, title }: SearchResult) {
  return { item, id_uri, title };
}

/**
 * The query rebound to the item a served document or a redirect target names,
 * when that differs from the item asked for: legislation.gov.uk serves a
 * pre-1963 Act's calendar-year path at its regnal path and a Welsh SI of 2025 or
 * earlier asked for as `uksi` at `wsi`. Provision matching, outlines, effects and links then use
 * the served path, and `requestedItem` keeps the caller's (Design Decision 82).
 */
function servedAt(query: DocumentQuery, uri: string | undefined): DocumentQuery {
  const served = uri ? parseItemInput(uri)?.item : undefined;
  if (!served?.full || served.path === query.item.path) return query;
  return { ...query, item: served, requestedItem: query.requestedItem ?? query.item.path };
}

/**
 * The query rebound to the provision the last redirect hop names, when that
 * differs from the provision asked for: legislation.gov.uk 303s a provision
 * addressed by another keyword (`article/14` of an Act) to the one the item
 * holds (`section/14`). A fragment's root `IdURI` names only the item, so the
 * hop is the record of the served provision. Element, effect and annotation
 * matching and links then use it, and `requestedProvision` keeps the caller's
 * (Design Decision 93).
 */
function servedProvisionAt(query: DocumentQuery, hop: ParsedItemInput | undefined): DocumentQuery {
  const served = hop?.provision;
  const asked = query.requestedProvision ?? query.provision;
  if (!served || !asked || served === query.provision) return query;
  return { ...query, provision: served, requestedProvision: asked };
}

/** The code each extent segment member stands for, as `RestrictExtent` writes it. */
const EXTENT_CODES: Readonly<Record<string, string>> = {
  england: 'E',
  wales: 'W',
  scotland: 'S',
  ni: 'N.I.',
};

/** A normalized extent segment as codes (`england+wales+scotland` → `E+W+S`). */
function extentCodes(extent: string): string {
  return extent
    .split('+')
    .map((m) => EXTENT_CODES[m])
    .join('+');
}

/**
 * The extent segment member each `RestrictExtent` code names; upstream writes
 * Northern Ireland both `N.I.` and `NI` (`E+W+S+NI` on the root of
 * `uksi/2013/2033`). A `Map`, because the key is upstream text.
 */
const EXTENT_MEMBERS: ReadonlyMap<string, string> = new Map([
  ...Object.entries(EXTENT_CODES).map(([member, code]): [string, string] => [code, member]),
  ['NI', 'ni'],
]);

/**
 * Whether a provision text whose `RestrictExtent` is `restrictExtent` extends
 * to every member of the normalized segment `extent` (`wales` in `E+W+S`);
 * undefined when `restrictExtent` is absent or holds a code naming no extent,
 * so the two cannot be compared (Design Decision 93).
 */
function extentCovers(restrictExtent: string | undefined, extent: string): boolean | undefined {
  const members = restrictExtent?.split('+').map((code) => EXTENT_MEMBERS.get(code.trim()));
  if (!members || members.includes(undefined)) return;
  return extent.split('+').every((member) => members.includes(member));
}

/**
 * The notice for a provision held as separate per-extent texts, which a read
 * without an extent answers with the first alone: the fragment links each text
 * with `dct:hasPart`, and `documentUri` (the rendered element's `DocumentURI`)
 * names the one rendered. It names that text and the item URI reading each
 * other one (Design Decision 93). Built from parsed paths and fixed codes,
 * never upstream text, so it needs no escaping (Design Decision 74).
 */
function perExtentNotice(
  query: DocumentQuery,
  md: DocumentMetadata,
  documentUri: string | undefined,
): string | undefined {
  const { item, provision } = query;
  const extents = md.parts.flatMap((href) => {
    const part = parseItemInput(href);
    return part?.extent && part.item.path === item.path && part.provision === provision
      ? [part.extent]
      : [];
  });
  if (extents.length < 2 || !provision) return;
  const version = versionSegment(query.version, item.type);
  const shown = extents.map(extentCodes);
  const all = `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
  const returned = parseItemInput(documentUri ?? '')?.extent;
  const reads = extents
    .filter((extent) => extent !== returned)
    .map(
      (extent) =>
        `item ${ORIGIN}${documentPath({ item: item.path, provision, extent, ...(version ? { version } : {}), welsh: md.language === 'cy' })} reads the ${extentCodes(extent)} text`,
    );
  const lead =
    returned && extents.includes(returned)
      ? `this read returns the ${extentCodes(returned)} text, and `
      : '';
  return `legislation.gov.uk holds separate texts of ${provision} for ${all}; ${lead}${reads.join(', and ')}.`;
}

/**
 * A dated read legislation.gov.uk answered with the original text of an item
 * that holds no revised version (its 307 to `…/made`), rebound as the re-read
 * after a 404 is (Design Decision 55): `version` the enacted keyword the served
 * document names, `asOf` the date. A document listing a revised version
 * (`current` or a dated one) is the original text of a revised item and stays
 * as read.
 */
function asOriginal(query: DocumentQuery, md: DocumentMetadata): DocumentQuery {
  if (query.asOf || !ISO_DATE.test(query.version)) return query;
  const segments = legislationPath(md.identifier)?.split('/') ?? [];
  if (segments.at(-1) === 'welsh') segments.pop();
  const served = segments.at(-1);
  if (!served || !isEnactedKeyword(served)) return query;
  if (md.versions.some((v) => v === 'current' || isCalendarDate(v))) return query;
  return { ...query, version: served, asOf: query.version };
}

/**
 * The earliest date a dated read of an item held only as its original text
 * answers: the recorded made date, or 1 January of the item path's year when
 * that date falls in another year, since such a date says nothing of when in
 * the year the item was made (`offYearMadeDate`).
 */
function servedFrom(path: string, madeDate: string): string {
  const year = offYearMadeDate(path, madeDate);
  return year ? `${year}-01-01` : madeDate;
}

/**
 * A served document's `version.applied`: its valid date, else the enacted
 * keyword it is served at, else the enacted keyword of a final document's type,
 * else `current`.
 */
function appliedVersion(md: DocumentMetadata, type: string): string {
  const served = legislationPath(md.identifier)?.split('/').at(-1);
  return (
    md.valid ??
    (served && isEnactedKeyword(served) ? served : undefined) ??
    (md.status === 'final' ? (typeByCode(type)?.enactedKeyword ?? 'enacted') : 'current')
  );
}

/**
 * The enacted keyword an item's `/id` redirect ends at, marking an item held
 * only as its original text: `…/contents/made` for most, `…/enacted` with no
 * `/contents` for a PDF-only Act (live: `/id/ukla/Eliz2/4-5/1` 303s to
 * `/ukla/Eliz2/4-5/1/enacted`). A revised item's redirect ends at `…/contents`.
 */
function originalKeyword(location: string): string | undefined {
  const last = location.split('?')[0]?.split('/').at(-1);
  return isEnactedKeyword(last) ? last : undefined;
}

function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * A Publication Log event's date, only when its `updated` starts with a
 * calendar date: the item log places no other in the window and quotes no
 * other as read_back_to (Design Decisions 74 and 76).
 */
function calendarDateOf(event: PublicationEvent): string | undefined {
  const date = event.updated.slice(0, 10);
  return isCalendarDate(date) ? date : undefined;
}

/**
 * True when a Publication Log page holds an event dated by a calendar date and
 * every such event is after `endDate`: the item log is newest first, so neither
 * this page nor any before it holds a window event. A page with no
 * calendar-dated event, such as one past the log's end, is not (Design Decision 84).
 */
function newerThan(page: PublicationLogPage, endDate: string): boolean {
  const dates = page.events.map(calendarDateOf).filter((date) => date !== undefined);
  return dates.length > 0 && dates.every((date) => date > endDate);
}

/**
 * The caveat's count sentence when no outstanding effect was found and the
 * read's feed check left some effects unchecked: it claims none only among the
 * effects checked, never against the provision or item.
 */
function noneChecked(unchecked: Unchecked): string {
  switch (unchecked.kind) {
    case 'provision':
      return `No outstanding effects are among those legislation.gov.uk attaches to this provision; effects the item's unapplied changes feed records on it${unchecked.near ? ` and on ${unchecked.near}` : ''} were not checked.`;
    case 'provision_rest':
      return `No outstanding effects are among those legislation.gov.uk attaches to this provision or the first ${unchecked.checked} effects of the item's unapplied changes feed; the effects past those were not checked.`;
    case 'item':
      return "No outstanding effects are among those legislation.gov.uk attaches to this document; effects the item's unapplied changes feed records were not checked.";
    case 'item_rest':
      return `No outstanding effects are among those legislation.gov.uk attaches to this document or the first ${unchecked.checked} effects of the item's unapplied changes feed; the effects past those were not checked.`;
  }
}

/**
 * Where an item read's count notices took their count: the item's record when
 * its feed check read the whole feed or had no need to, else only the effects
 * that check reached, as the caveat says (Design Decision 101).
 */
function itemCounted(unchecked: Unchecked | undefined): string {
  switch (unchecked?.kind) {
    case 'item':
      return 'attached to this document';
    case 'item_rest':
      return `recorded against this item among this document and the first ${unchecked.checked} effects of its unapplied changes feed`;
    default:
      return 'recorded against this item';
  }
}

/** The caveat's sentence after a count of outstanding effects, naming what the read's feed check left unchecked. */
function partlyChecked(unchecked: Unchecked): string {
  switch (unchecked.kind) {
    case 'provision':
      return `Effects the item's unapplied changes feed records on it${unchecked.near ? ` and on ${unchecked.near}` : ''} were not checked.`;
    case 'provision_rest':
      return `The count covers those legislation.gov.uk attaches to this provision and the first ${unchecked.checked} effects of the item's unapplied changes feed; the effects past those were not checked.`;
    case 'item':
      return "Effects the item's unapplied changes feed records were not checked.";
    case 'item_rest':
      return `The count covers this document and the first ${unchecked.checked} effects of the item's unapplied changes feed; the effects past those were not checked.`;
  }
}

/**
 * Builds the fixed caveat sentence for a document's editorial status.
 * `listedOutstanding` is how many of the `outstanding` effects `unapplied_effects`
 * lists, undefined when the output omits the field (an item outline): the
 * sentence sends the caller to the list only for what it holds, and to
 * uklaw_get_amendments for the rest (the effects past the first 20, or inside an
 * outlined provision). `unchecked` says what the read's check of the item's
 * unapplied changes feed left unchecked: a count is then a lower bound, so a
 * zero claims none only among the effects checked (Design Decision 101).
 */
function caveatFor(
  type: string,
  status: string | undefined,
  outstanding: number,
  version: string,
  scope: 'provision' | 'item',
  listedOutstanding: number | undefined,
  unchecked?: Unchecked,
): string {
  const listed = listedOutstanding !== undefined;
  const historical =
    version !== 'current'
      ? ` ${listed ? 'unapplied_effects describes' : 'editorial.outstanding_effects counts'} the outstanding work on the current revised text, not the history of the version shown.`
      : '';
  if (status === 'draft') return `Draft legislation: not made law.${historical}`;
  if (!supportsChangesFeed(type, 'affected')) {
    const source =
      status === 'final'
        ? 'Original text as published. Later amendments are not reflected.'
        : status === 'revised'
          ? 'Revised text may lag behind amendments and is not authoritative.'
          : 'Editorial status unknown. Treat the text as unverified.';
    return `${source} legislation.gov.uk has no affected feed for ${type}. Only effects attached to this ${scope === 'item' ? 'document' : 'provision'} are counted. A zero count does not rule out changes.${historical}`;
  }
  if (status === 'revised') {
    const route = !listedOutstanding
      ? 'uklaw_get_amendments lists them'
      : listedOutstanding < outstanding
        ? `${listedOutstanding} ${listedOutstanding === 1 ? 'is' : 'are'} listed in unapplied_effects; uklaw_get_amendments lists the rest`
        : 'see unapplied_effects';
    const count =
      outstanding === 0
        ? unchecked
          ? noneChecked(unchecked)
          : `No outstanding effects are recorded against this ${scope}.`
        : `${outstanding} outstanding effect${outstanding === 1 ? ' is' : 's are'} recorded against this ${scope} but not yet applied (${route}).${unchecked ? ` ${partlyChecked(unchecked)}` : ''}`;
    return `Revised text: an editorial consolidation by legislation.gov.uk that can lag behind amendments; it is not the authoritative text. ${count}${historical}`;
  }
  if (status === 'final') {
    const read =
      version === 'current'
        ? `No revised version is held for this document, so the original text is served; check ${listed ? 'unapplied_effects and ' : ''}uklaw_get_amendments for changes made since.`
        : 'Read version current for the revised text.';
    return `Original text as enacted or made: later amendments are not reflected. ${read}${historical}`;
  }
  return `legislation.gov.uk did not report an editorial status for this document; treat the text as unverified.${historical}`;
}

/**
 * The uklaw_get_amendments arguments that list an item's unapplied effects:
 * `provision` scope adds "without provision", since a provision read's route
 * must not carry its provision. uklaw_get_amendments refuses a regnal path and
 * the changes feeds index a pre-1963 Act by calendar year (Design Decision
 * 64), so a regnal `path` is asked for at the calendar-year path `year` (its
 * `ukm:Year`) gives, with a parenthesis on which of that path's effects are
 * the Act's: upstream records some at the calendar-year path, which another
 * Act can share. Without `year` the path is `{type}/YYYY/{number}`, and the
 * parenthesis names the search that reports YYYY, since uklaw_get_amendments
 * refuses the placeholder as a regnal path. The caller's ", to …" or " for …"
 * follows either form. `code` renders each path (format() sets code spans);
 * `limit` adds that input.
 */
export function unappliedArgs(
  path: string,
  year: number | undefined,
  scope: 'provision' | 'item',
  { code = (p: string) => p, limit }: { code?: (path: string) => string; limit?: number } = {},
): string {
  const without = scope === 'provision' ? ', without provision' : '';
  const inputs = (item: string) =>
    limit
      ? `item ${item}, status "unapplied" and limit ${limit}${without}`
      : `item ${item} and status "unapplied"${without}`;
  const item = parseItemInput(path)?.item;
  if (!item?.regnal) return inputs(code(path));
  const calendar = code(`${item.type}/${year ?? 'YYYY'}/${item.number}`);
  const source =
    year === undefined
      ? `YYYY is the year uklaw_search_legislation reports for ${code(path)} when called with title set to item.title and types ${item.type}; `
      : '';
  return `${inputs(calendar)} (${source}an effect is on this Act when its affected.item is ${code(path)} or its provision URIs sit under it; one naming only ${calendar} may be on another Act, as two sessions sitting in one calendar year can share a chapter number)`;
}

/** The `effect_id`s of `effects`; an effect recorded without one matches nothing. */
function effectIds(effects: EffectRecord[]): Set<string> {
  return new Set(effects.flatMap((e) => (e.effect_id ? [e.effect_id] : [])));
}

/**
 * True when a record of the unapplied changes feed at `feedItem` is the
 * served `item`'s: its `affected.item` is `item`. A pre-1963 Act read at its
 * regnal path is checked against its calendar-year path, which the Acts of two
 * sessions can share, and upstream records some of its effects there (Design
 * Decision 64): such a record is the Act's when the document read (a
 * provision's fragment or the item's) carries its `effect_id`, or when every
 * provision URI it names sits under `item`. That
 * prefix compares exactly, since a URI under the calendar path cites either
 * Act. A record naming another item is left out, and so is one at the
 * calendar path that neither test attributes.
 */
function servedItemEffect(
  effect: EffectRecord,
  item: string,
  feedItem: string,
  carried: ReadonlySet<string>,
): boolean {
  const affected = effect.affected.item;
  if (affected === item) return true;
  if (affected !== feedItem) return false;
  if (carried.has(effect.effect_id)) return true;
  const refs = effect.affected.provisions.flatMap((p) =>
    [p.uri, p.up_to].flatMap((uri) => legislationPath(uri) ?? []),
  );
  return refs.length > 0 && refs.every((p) => p.startsWith(`${item}/`));
}

/**
 * Places an outline window in the whole outline (Design Decision 59):
 * `pastEnd` when the window lists nothing of a non-empty outline, else a
 * `notice` whenever it is not the whole outline, naming the offset that
 * continues it. `count` opens the notice, e.g. "The outline has 305 entries".
 */
function placeWindow(
  offset: number,
  listed: number,
  total: number,
  count: string,
): { notice?: string; pastEnd?: string } {
  if (listed === total) return {};
  if (listed === 0) {
    return {
      pastEnd: `outline_offset ${offset} is past the end of this outline, which has ${total} entries; call again with a lower outline_offset.`,
    };
  }
  const next = offset + listed;
  const more =
    next < total
      ? ` Call again with outline_offset ${next} for the next ${Math.min(total - next, OUTLINE_MAX)}.`
      : '';
  return { notice: `${count}; entries ${offset + 1}–${next} are listed.${more}` };
}

/**
 * Where a chunk of a provision's text sits: its span, the text_offset of the
 * next chunk, every chunk start, what each chunk carries outside the offsets,
 * and how long the offsets hold.
 */
function chunkPosition(starts: number[], index: number, length: number): string {
  const start = starts[index] as number;
  const next = starts[index + 1];
  const span =
    next === undefined
      ? `Chunk ${index + 1} of ${starts.length}, the last, covers the text from text_offset ${start} to its end at ${length}.`
      : `Chunk ${index + 1} of ${starts.length} covers the text from text_offset ${start} up to ${next} (the text runs to ${length}); call again with text_offset ${next} for the next chunk.`;
  return `${span} The chunks start at text_offset ${starts.join(', ')}. A chunk that starts inside a table repeats the table's header rows, and each chunk carries the annotations and footnote definitions its text references, outside the offsets. The offsets hold while version.applied and editorial.modified are unchanged; if either differs from this read's, start again at text_offset 0.`;
}

/**
 * The outline_notice sentence naming the read of an outlined provision's whole
 * text: the number of chunks text_offset 0 starts (the outline read holds the
 * render they are cut from), and whether the `listed` child provisions hold
 * all of its text, all of it but its own heading, or not. Text outside every
 * listed provision (a preamble, a table no child provision holds) is read only
 * this way.
 */
function wholeTextSentence(
  listed: number,
  count: number,
  coverage: OutlineCoverage | undefined,
): string {
  const read = `call again with text_offset 0: it is returned in ${count} chunk${count === 1 ? '' : 's'} of at most ${TEXT_CEILING_CHARS} characters.`;
  const held =
    listed === 1
      ? 'The 1 provision in the outline holds'
      : `The ${listed} provisions in the outline hold`;
  if (coverage === 'all') return `${held} all of its text. To read it whole instead, ${read}`;
  if (coverage === 'all but its heading')
    return `${held} all of its text but its own heading. To read it whole instead, heading included, ${read}`;
  return `To read its whole text instead, text outside the listed provisions included, ${read}`;
}

/**
 * The sentence naming each expired cache entry a call was served because its
 * revalidation was refused or shed (Design Decision 38): its path, when the
 * cached copy expired (UTC), and why the revalidation did not run. Undefined
 * when the call was served none. `render` writes each path: a notice is
 * authored Markdown both surfaces carry as written, and a search path can carry
 * the caller's text, so the default escapes it (Design Decision 74); `guidance`
 * is a plain field `format()` escapes, so lookup passes the path verbatim.
 */
function staleNotice(
  budget: CallBudget,
  render: (path: string) => string = escapeMarkdownInline,
): string | undefined {
  const served = budget.staleServes;
  if (served.length === 0) return;
  const listed = served
    .map(({ path, expiredAt, failure }) => {
      const why =
        failure.kind === 'shed'
          ? 'the shared request queue shed the revalidation'
          : `legislation.gov.uk answered HTTP ${failure.status}`;
      return `${render(path)} (expired ${new Date(expiredAt).toISOString().slice(0, 19)}Z; ${why})`;
    })
    .join('; ');
  return served.length === 1
    ? `This result uses an expired cached copy that could not be revalidated, so it may be out of date: ${listed}. Call again later for a fresh copy.`
    : `This result uses ${served.length} expired cached copies that could not be revalidated, so they may be out of date: ${listed}. Call again later for fresh copies.`;
}

/** The outcome carrying the call's {@link staleNotice}, when the call was served an expired entry. */
function disclosing<T extends { staleNotice?: string }>(outcome: T, budget: CallBudget): T {
  const notice = staleNotice(budget);
  return notice ? { ...outcome, staleNotice: notice } : outcome;
}

/** Composes the tool calls into upstream requests. */
export class LegislationService {
  private readonly client: LegislationClient;
  private readonly now: () => number;

  constructor(options: LegislationServiceOptions) {
    this.client = options.client;
    this.now = options.now ?? Date.now;
  }

  /**
   * Today's UK date (Europe/London), YYYY-MM-DD: the Publication Log dates
   * events in UK local time, so a UTC date runs a day behind from midnight to
   * 01:00 BST (Design Decision 65).
   */
  today(): string {
    const { year, month, day } = Object.fromEntries(
      UK_DATE.formatToParts(this.now()).map((part) => [part.type, part.value]),
    );
    return `${year}-${month}-${day}`;
  }

  /** Runs a request after the first; undefined when it cannot start. */
  private async later<T>(run: () => Promise<T>): Promise<T | undefined> {
    try {
      return await run();
    } catch (error) {
      if (isCannotStart(error)) return;
      throw error;
    }
  }

  private served(result: UpstreamResult, what: string): Served {
    if (result.kind !== 'ok') {
      throw serviceUnavailable(`legislation.gov.uk returned no ${what} (${result.kind}).`);
    }
    return result;
  }

  // ─── search ──────────────────────────────────────────────────────────

  async search(query: SearchUrlInput, ctx: Context): Promise<SearchOutcome> {
    const budget = this.client.budget(2);
    return disclosing(await this.runSearch(query, budget, ctx), budget);
  }

  private async runSearch(
    query: SearchUrlInput,
    budget: CallBudget,
    ctx: Context,
  ): Promise<SearchOutcome> {
    const result = await this.client.get(searchUrl(query), 'feed', budget, ctx);
    /** A page past the end fetched no feed, so it has no facet counts to report. */
    if (result.kind === 'past_end') {
      return { results: [], hasMore: false, attribution: buildAttribution() };
    }
    const feed = parseSearchFeed(this.served(result, 'search feed').body);
    ctx.log.debug('Search feed parsed', { results: feed.results.length, hasMore: feed.hasMore });
    return {
      results: feed.results,
      hasMore: feed.hasMore,
      ...(feed.total !== undefined ? { total: feed.total } : {}),
      ...(!query.text ? { facets: feed.facets } : {}),
      attribution: buildAttribution({ types: feed.results.map((r) => r.type) }),
    };
  }

  // ─── get_document ────────────────────────────────────────────────────

  /**
   * Checks an item exists via `/id/{item}`; undefined when the check cannot start.
   * `original` is the enacted keyword of an item held only as its original text.
   */
  private async itemExists(
    item: string,
    budget: CallBudget,
    ctx: Context,
  ): Promise<{ exists: boolean; original?: string } | undefined> {
    const result = await this.later(() => this.client.get(idUrl(item), 'identifier', budget, ctx));
    if (!result) return;
    const original = result.kind === 'redirect' ? originalKeyword(result.location) : undefined;
    return { exists: result.kind !== 'not_found', ...(original ? { original } : {}) };
  }

  /**
   * After a 404 at `url` (the last redirect hop, which names the served item):
   * a dated read of an item held only as its original text is re-read at that
   * text's keyword on the same budget (a re-read that cannot start sheds,
   * since the call holds nothing yet); otherwise the `/id` check tells a
   * missing item from a missing provision or version.
   */
  private async afterNotFound(
    asked: DocumentQuery,
    url: string,
    which: 'provision' | 'version',
    budget: CallBudget,
    ctx: Context,
  ): Promise<DocumentOutcome> {
    const query = servedAt(asked, url);
    const check = await this.itemExists(query.item.path, budget, ctx);
    if (check?.original && ISO_DATE.test(query.version)) {
      return this.readDocument(
        { ...query, version: check.original, asOf: query.version },
        budget,
        ctx,
      );
    }
    return {
      kind: 'not_found',
      which: check?.exists ? which : 'document',
      checkRan: check !== undefined,
    };
  }

  async getDocument(query: DocumentQuery, ctx: Context): Promise<DocumentOutcome> {
    const budget = this.client.budget(4);
    const outcome = await this.readDocument(query, budget, ctx);
    if (outcome.kind === 'found') {
      const stale = staleNotice(budget);
      if (stale) outcome.notices.push(stale);
      return outcome;
    }
    /** An error message carries paths as written, as the rest of the message does. */
    const stale = staleNotice(budget, (path) => path);
    return stale ? { ...outcome, stale } : outcome;
  }

  private async readDocument(
    asked: DocumentQuery,
    budget: CallBudget,
    ctx: Context,
  ): Promise<DocumentOutcome> {
    const version = versionSegment(asked.version, asked.item.type);
    const welsh = asked.language === 'cy';

    if (asked.provision) {
      const readAt = (at: DocumentUrlInput) =>
        this.client.get(documentUrl(at), 'document', budget, ctx);
      let result = await readAt({
        item: asked.item.path,
        provision: asked.provision,
        ...(asked.extent ? { extent: asked.extent } : {}),
        ...(version ? { version } : {}),
        welsh,
      });
      /** The last redirect hop names the provision and extent served (Design Decision 93). */
      let hop = result.kind === 'ok' ? parseItemInput(result.url) : undefined;
      if (asked.extent && hop?.provision && !hop.extent) {
        /** An alias redirect drops the extent (`schedule/7/article/15/ni` → `…/paragraph/15`): read the served path with it, once. */
        result = await readAt({
          item: hop.item.path,
          provision: hop.provision,
          extent: asked.extent,
          ...(hop.version ? { version: hop.version } : {}),
          welsh: hop.language === 'cy',
        });
        hop = result.kind === 'ok' ? parseItemInput(result.url) : undefined;
        /**
         * The first read returned the item, so a 404 here is the extent's alone and needs no
         * `/id` check; a re-read redirected off the extent again holds no text for it either.
         */
        if (result.kind === 'not_found' || (hop && !hop.extent))
          return { kind: 'not_found', which: 'provision', checkRan: true };
      }
      if (result.kind === 'multiple')
        return { kind: 'ambiguous', candidates: extractTitleCandidates(result.body) };
      if (result.kind === 'not_found')
        return this.afterNotFound(asked, result.url, 'provision', budget, ctx);
      const served = this.served(result, 'document');
      /** State an earlier read kept on the fragment's cache entry; otherwise the body is parsed here. */
      const kept = this.client.derived(served);
      let fragment: Fragment;
      if (kept instanceof FragmentState) {
        fragment = { served, kept, idUri: kept.idUri, md: kept.md };
      } else {
        const root = parseXml(served.body, 'a document');
        fragment = { served, root, idUri: attr(root, 'IdURI'), md: readMetadata(root) };
      }
      return this.provisionDocument(
        servedProvisionAt(servedAt(asked, fragment.idUri), hop),
        fragment,
        budget,
        ctx,
      );
    }

    const contents = await this.client.get(
      contentsUrl({
        item: asked.item.path,
        ...(version ? { version } : {}),
        welsh,
        ...(asked.matchText ? { text: asked.matchText } : {}),
      }),
      'document',
      budget,
      ctx,
    );
    if (contents.kind === 'multiple')
      return { kind: 'ambiguous', candidates: extractTitleCandidates(contents.body) };
    if (contents.kind === 'not_found') {
      if (!ISO_DATE.test(asked.version))
        return { kind: 'not_found', which: 'document', checkRan: true };
      return this.afterNotFound(asked, contents.url, 'version', budget, ctx);
    }
    const tocRoot = parseXml(
      this.served(contents, 'table of contents').body,
      'a table of contents',
    );
    const md = readMetadata(tocRoot);
    const query = asOriginal(servedAt(asked, attr(tocRoot, 'IdURI')), md);
    const item = query.item.path;
    if (query.asOf && md.madeDate && query.asOf < servedFrom(item, md.madeDate))
      return { kind: 'not_found', which: 'version', checkRan: true };
    const toc = child(tocRoot, 'Contents');
    const notices: string[] = [];

    if (!toc && md.numberOfProvisions === 0) {
      const output = await this.itemOutput(query, md, 'pdf_only', notices, budget, ctx);
      return { kind: 'found', notices, output };
    }
    const outline = toc
      ? tocOutline(
          toc,
          item,
          { offset: query.outlineOffset, max: OUTLINE_MAX },
          Boolean(query.matchText),
        )
      : { entries: [], leafCount: 0, total: 0 };

    if (!query.matchText && outline.leafCount <= WHOLE_ITEM_MAX_LEAVES) {
      /** An unrevised item's contents redirect to `/made`; fetch the whole item there directly, saving a hop. */
      const served =
        /\/contents\/(made|enacted|adopted|created|\d{4}-\d{2}-\d{2})\//.exec(
          contents.kind === 'ok' ? contents.url : '',
        )?.[1] ?? version;
      const whole = await this.later(() =>
        this.client.get(
          documentUrl({ item, ...(served ? { version: served } : {}), welsh }),
          'document',
          budget,
          ctx,
        ),
      );
      if (whole?.kind === 'ok') {
        const root = parseXml(whole.body, 'a document');
        const body = bodyRoot(root);
        const rendered = body ? renderNodes(root, [body]) : undefined;
        if (rendered && rendered.chars <= TEXT_BUDGET_CHARS) {
          if (rendered.simplifiedTable) notices.push(SIMPLIFIED_TABLE_NOTICE);
          const output = await this.itemOutput(
            query,
            readMetadata(root),
            'full',
            notices,
            budget,
            ctx,
          );
          return {
            kind: 'found',
            notices,
            output: { ...output, text: rendered.text, annotations: rendered.annotations },
          };
        }
        if (rendered) {
          notices.push(
            `The whole item renders to ${rendered.chars} characters, over the ${TEXT_BUDGET_CHARS}-character budget; the outline is returned instead.`,
          );
        }
      } else if (!whole) {
        notices.push(
          "The whole-item text could not be fetched within this call's request budget; the outline is returned instead.",
        );
      }
    }

    const window = placeWindow(
      query.outlineOffset,
      outline.entries.length,
      outline.total,
      query.matchText
        ? `match_text matched ${outline.total} table-of-contents entries`
        : `The outline has ${outline.total} entries`,
    );
    if (window.notice) notices.push(window.notice);
    /** The caller's term, escaped: the framework renders a notice as authored Markdown (Design Decision 74). */
    if (query.matchText && outline.total === 0)
      notices.push(
        `No provision of ${item} matches "${escapeMarkdownInline(query.matchText)}" at this version. Try another term, or drop match_text to list the item's provisions.`,
      );
    const output = await this.itemOutput(query, md, 'outline', notices, budget, ctx);
    const example = outline.entries.find((e) => e.level === 1) ?? outline.entries[0];
    return {
      kind: 'found',
      notices,
      output: {
        ...output,
        outline: outline.entries,
        outline_notice:
          window.pastEnd ??
          (example
            ? `Read one provision with uklaw_get_document, item ${item} and provision set to a listed path — for example ${example.provision} (${example.label}).`
            : 'No provisions are listed for this item at this version.'),
      },
    };
  }

  /**
   * Assembles the item-level output (no provision), with the effects the
   * item's unapplied changes feed adds when the document carries no
   * outstanding one (Design Decision 101). An outline omits
   * `unapplied_effects` and notes the item's count instead (Design Decision
   * 58); a full or PDF-only read lists them as `baseOutput` caps them.
   */
  private async itemOutput(
    query: DocumentQuery,
    md: DocumentMetadata,
    kind: DocumentOutput['kind'],
    notices: string[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<DocumentOutput> {
    const check = await this.checkItemFeed(query, md, budget, ctx);
    const sorted = sortOutstandingFirst([...md.unappliedEffects, ...check.added]);
    const output = this.baseOutput(query, md, kind, sorted, kind !== 'outline', notices, 'item', {
      unlisted: [],
      ...(check.unchecked ? { unchecked: check.unchecked } : {}),
    });
    if (check.notice) notices.push(check.notice);
    return output;
  }

  /**
   * The output fields every document read shares. `effects` is the whole
   * sorted list, which `editorial.outstanding_effects` counts; when `listed`,
   * the first `EFFECTS_LISTED_MAX` become `unapplied_effects`, with a notice
   * when more exist (Design Decision 73). A read's feed check adds what it
   * left unchecked, and a provision read's the effects it counts without
   * listing (Design Decisions 85 and 101).
   */
  private baseOutput(
    query: DocumentQuery,
    md: DocumentMetadata,
    kind: DocumentOutput['kind'],
    effects: EffectRecord[],
    listed: boolean,
    notices: string[],
    scope: 'provision' | 'item',
    check: { unchecked?: Unchecked; unlisted: EffectRecord[] },
  ): DocumentOutput {
    const item = query.item;
    const outstanding = [...effects, ...check.unlisted].filter((e) => e.outstanding).length;
    if (effects.length > (listed ? EFFECTS_LISTED_MAX : 0)) {
      const supported = supportsChangesFeed(item.type, 'affected');
      const counted = supported ? itemCounted(check.unchecked) : 'attached to this document';
      // A provision scan would miss enclosing and contained provisions.
      const route = (suffix: string) =>
        supported
          ? ` Call uklaw_get_amendments with ${unappliedArgs(item.path, md.year, scope)}${suffix}`
          : '';
      notices.push(
        !listed
          ? `${effects.length} unapplied effect${effects.length === 1 ? ' is' : 's are'} ${counted} (${outstanding} outstanding); an item outline does not list them.${route(' for the list.')}`
          : scope === 'item'
            ? `${effects.length} unapplied effects are ${counted}; the first ${EFFECTS_LISTED_MAX} are listed.${route(' for the full list.')}`
            : `${effects.length} unapplied effects touch this provision, whole-item effects included; the first ${EFFECTS_LISTED_MAX} are listed.${route(", for the item's full list.")}`,
      );
    }
    const version = versionSegment(query.version, item.type);
    const applied = appliedVersion(md, item.type);
    const language = md.language ?? 'en';
    /** Unshifted before the item's notice, so a read rebinding both names the item first. */
    if (query.requestedProvision) {
      notices.unshift(
        `legislation.gov.uk serves ${query.requestedProvision} of ${item.path} at ${query.provision}, which provision.path reports.`,
      );
    }
    if (query.requestedItem) {
      notices.unshift(
        `legislation.gov.uk serves ${query.requestedItem} at ${item.path}, which item.path reports.`,
      );
    }
    if (query.language === 'cy' && language !== 'cy') {
      notices.push('Welsh text is not held for this document; the English text is returned.');
    }
    if (query.asOf) {
      const keyword = query.version;
      const when = md.madeDate
        ? `${keyword} ${md.madeDate}`
        : `its ${keyword} date is not recorded`;
      notices.push(
        `legislation.gov.uk holds no revised versions of ${item.path}, only its ${keyword} text (${when}), so that text is returned for ${query.asOf}.`,
      );
    } else if (
      isCalendarDate(query.version) &&
      isCalendarDate(applied) &&
      applied > query.version
    ) {
      /** Upstream 307s a date before the earliest revised version to that version (Design Decision 83). */
      notices.push(
        `legislation.gov.uk holds no revised text of ${item.path} before ${applied}, so the ${applied} version is returned for ${query.version}; read version ${typeByCode(item.type)?.enactedKeyword ?? 'enacted'} for the original text.`,
      );
    }
    const offYear = offYearMadeDate(item.path, md.madeDate);
    if (offYear) {
      notices.push(
        `item.made_date ${md.madeDate} falls outside ${offYear}, the year in the item path. ${OFF_YEAR_CAVEAT}`,
      );
    }
    const shown = listed ? effects.slice(0, EFFECTS_LISTED_MAX) : undefined;
    const web = `${ORIGIN}${documentPath({ item: item.path, ...(query.provision ? { provision: query.provision } : {}), ...(query.provision && query.extent ? { extent: query.extent } : {}), ...(version ? { version } : {}), welsh: language === 'cy' })}`;
    const documentUri = query.provision
      ? md.identifier
      : md.identifier?.replace(/\/contents(?=\/|$)/, '');
    const number = md.number ?? item.number;
    return {
      kind,
      item: {
        path: item.path,
        id_uri: toHttps(md.idUri ?? idUriFor(item.path)),
        title: md.title,
        ...(md.titleCy ? { title_cy: md.titleCy } : {}),
        type: item.type,
        type_label: typeLabel(item.type),
        ...(md.category ? { category: md.category } : {}),
        ...(md.year !== undefined ? { year: md.year } : {}),
        ...(number ? { number } : {}),
        ...(md.restrictExtent ? { extent: md.restrictExtent } : {}),
        ...(md.madeDate ? { made_date: md.madeDate } : {}),
        ...(md.laid ? { laid: md.laid } : {}),
        ...(md.comingIntoForce ? { coming_into_force: md.comingIntoForce } : {}),
      },
      version: {
        requested: query.asOf ?? query.version,
        applied,
        ...(md.restrictEndDate ? { valid_to: md.restrictEndDate } : {}),
        document_uri: toHttps(documentUri ?? web),
        available: [...new Set([...md.versions, applied])],
      },
      language,
      editorial: {
        document_status: md.status ?? 'unknown',
        publisher: md.publishers,
        ...(md.modified ? { modified: md.modified } : {}),
        outstanding_effects: outstanding,
        /** An original-only item's text is its current text, so it takes the current-read caveat. */
        caveat: caveatFor(
          item.type,
          md.status,
          outstanding,
          query.asOf ? 'current' : query.version,
          scope,
          shown?.filter((e) => e.outstanding).length,
          check.unchecked,
        ),
      },
      ...(shown ? { unapplied_effects: shown } : {}),
      associated_documents: md.associatedDocuments,
      links: {
        web,
        xml: `${web}/data.xml`,
        ...(md.aknUri ? { akn: md.aknUri } : {}),
        ...(md.pdfUri ? { pdf: md.pdfUri } : {}),
        ...(md.notesUri ? { notes: md.notesUri } : {}),
      },
      attribution: buildAttribution({
        types: [item.type],
        categories: [md.category],
        publishers: md.publishers,
      }),
    };
  }

  /**
   * Reads the first page of the item's unapplied changes feed for a read's
   * effects check (Design Decisions 85 and 101): the URL a `provision` scan of
   * uklaw_get_amendments, and a call with `limit` 500, read first, so one
   * cached fetch serves them all. It runs on its own one-request budget whose
   * deadline is the shorter of `ITEM_CHECK_DEADLINE_MS` and what remains of the
   * read's, so a slow feed cannot fail or starve the read. A regnal path is
   * read at the calendar-year path `year` (its document's `ukm:Year`) gives,
   * since the feeds index Acts by calendar year (Design Decision 64), and is
   * `no_year` before any request without one. Every typed failure leaves the
   * feed `unread`; the caller's cancellation propagates. A feed holding more
   * than its first page carries a notice naming the effects checked against
   * `scope`, and the uklaw_get_amendments call (its `args` scope, at `limit`
   * 500) whose first page is the one checked and whose next_cursor reads the
   * rest.
   */
  private async readUnappliedFeed(
    item: ItemPath,
    year: number | undefined,
    scope: string,
    args: 'provision' | 'item',
    budget: CallBudget,
    ctx: Context,
  ): Promise<FeedPage> {
    const feedItem = !item.regnal
      ? item.path
      : year !== undefined
        ? `${item.type}/${year}/${item.number}`
        : undefined;
    if (!feedItem) return { kind: 'no_year' };
    let feed: (ChangesFeed & { total: number }) | undefined;
    try {
      const result = await this.client.get(
        changesUrl({
          item: feedItem,
          direction: 'affected',
          status: 'unapplied',
          limit: SCAN_PAGE_SIZE,
          page: 1,
        }),
        'feed',
        budget.side(1, Math.min(ITEM_CHECK_DEADLINE_MS, budget.remainingMs())),
        ctx,
      );
      const parsed = result.kind === 'ok' ? parseChangesFeed(result.body) : undefined;
      // A changes feed always states its total; one that does not is not a feed to match.
      if (parsed?.total !== undefined) feed = { ...parsed, total: parsed.total };
    } catch (error) {
      if (ctx.signal.aborted || !(error instanceof McpError)) throw error;
    }
    if (!feed) return { kind: 'unread' };
    return {
      kind: 'read',
      effects: feed.effects,
      feedItem,
      ...(feed.hasMore
        ? {
            notice: `The item's unapplied changes feed holds ${feed.total} effects; the first ${feed.effects.length} were checked against ${scope}. Call uklaw_get_amendments with ${unappliedArgs(item.path, year, args, { limit: SCAN_PAGE_SIZE })}, then with its next_cursor, for the rest.`,
          }
        : {}),
    };
  }

  /**
   * Checks the item's unapplied changes feed on an item read whose document
   * carries no outstanding effect (Design Decision 101): upstream attaches
   * none to a repealed Act's documents and only some of an item's to others,
   * so a document's count alone can read zero against a feed that records
   * outstanding effects (`ukpga/Eliz2/3-4/19`). A feed record counts when it is
   * the served item's ({@link servedItemEffect}) and the document does not
   * carry its `effect_id`, whatever field the feed's copy differs in. A
   * document carrying an outstanding effect, and a type with no affected
   * feed, skip the check without a request. A feed that cannot be read
   * leaves the document's count, which the caveat then calls unchecked.
   */
  private async checkItemFeed(
    query: DocumentQuery,
    md: DocumentMetadata,
    budget: CallBudget,
    ctx: Context,
  ): Promise<ItemFeedCheck> {
    const item = query.item;
    if (md.unappliedEffects.some((e) => e.outstanding)) return { added: [] };
    if (!supportsChangesFeed(item.type, 'affected')) return { added: [] };
    const page = await this.readUnappliedFeed(item, md.year, 'this item', 'item', budget, ctx);
    if (page.kind !== 'read') {
      const args = unappliedArgs(item.path, md.year, 'item');
      const why =
        page.kind === 'no_year'
          ? `The item's unapplied changes feed was not read: legislation.gov.uk's changes feeds index ${item.path} by calendar year, which this document does not record`
          : "The item's unapplied changes feed could not be read within this call";
      return {
        added: [],
        unchecked: { kind: 'item' },
        notice: `${why}, so the unapplied effects it records were not checked: editorial.outstanding_effects counts only those legislation.gov.uk attaches to this document. Call uklaw_get_amendments with ${args} to list them.`,
      };
    }
    const carried = effectIds(md.unappliedEffects);
    const added = page.effects.filter(
      (effect) =>
        servedItemEffect(effect, item.path, page.feedItem, carried) &&
        !carried.has(effect.effect_id),
    );
    if (!page.notice) return { added };
    return {
      added,
      notice: page.notice,
      unchecked: { kind: 'item_rest', checked: page.effects.length },
    };
  }

  /**
   * Checks the item's unapplied changes feed for the effects a read does not
   * list from its fragment (Design Decision 85): those on the provision itself
   * and on the elements enclosing it (one-way), and those on the provisions
   * inside it (two-way). A feed record counts when it is the served item's
   * ({@link servedItemEffect}) and the read does not already list its
   * `effect_id` from the fragment (`own`). The check runs on every read, a
   * provision with nothing enclosing it or inside it included, since the
   * fragment of a repealed Act carries none of the effects on it; the feed is
   * its own cache entry, and the paths inside the provision come indexed from
   * the fragment's state. It never fails the read: when the feed cannot be read
   * ({@link readUnappliedFeed}), or a regnal path's fragment records no
   * calendar year to read it at, the check reports what it left unchecked. A
   * type with no affected feed skips the request.
   */
  private async checkItemEffects(
    query: DocumentQuery,
    md: DocumentMetadata,
    own: EffectRecord[],
    enclosing: string[],
    inside: CitedPaths,
    budget: CallBudget,
    ctx: Context,
  ): Promise<ItemCheck> {
    const item = query.item;
    const none: ItemCheck = { added: [], inside: [] };
    if (!supportsChangesFeed(item.type, 'affected')) return none;
    /** Upstream element paths, escaped: the framework renders a notice as authored Markdown. */
    const shown = enclosing.map((p) => escapeMarkdownInline(p.slice(item.path.length + 1)));
    const scope =
      enclosing.length > 0
        ? `the provisions enclosing this one (${shown.join(', ')})${inside.size > 0 ? ' and those inside it' : ''}`
        : inside.size > 0
          ? 'the provisions inside this one'
          : 'this provision';
    const near =
      enclosing.length > 0
        ? `the provisions enclosing it${inside.size > 0 ? ' or inside it' : ''}`
        : inside.size > 0
          ? 'the provisions inside it'
          : undefined;
    const unchecked: Unchecked = { kind: 'provision', ...(near ? { near } : {}) };
    const route = `Call uklaw_get_amendments with ${unappliedArgs(item.path, md.year, 'provision')}`;
    const page = await this.readUnappliedFeed(item, md.year, scope, 'provision', budget, ctx);
    if (page.kind === 'no_year') {
      return {
        ...none,
        unchecked,
        notice: `Unapplied effects on ${scope} were not checked: legislation.gov.uk's changes feeds index ${item.path} by calendar year, which this document does not record. ${route}, to list them.`,
      };
    }
    if (page.kind === 'unread') {
      return {
        ...none,
        unchecked,
        notice: `Unapplied effects on ${scope} were not checked: the item's unapplied changes feed could not be read within this call, so unapplied_effects lists only those legislation.gov.uk attaches to this provision. ${route}, to list them.`,
      };
    }

    const fullPath = `${item.path}/${query.provision}`;
    /** What the fragment carries and what the read lists from it, matched by effect_id: they hold no feed state. */
    const carried = effectIds(md.unappliedEffects);
    const listed = effectIds(own);
    const check: ItemCheck = { added: [], inside: [] };
    for (const effect of page.effects) {
      /** The read lists the fragment's copy, whatever field the feed's differs in (a `Modified` stamp, cache skew). */
      if (
        !servedItemEffect(effect, item.path, page.feedItem, carried) ||
        listed.has(effect.effect_id)
      )
        continue;
      // One on the provision itself can be missing from the fragment: a repealed Act's carry none.
      if (
        effectTouches(effect, 'affected', fullPath) ||
        enclosing.some((p) => effectEncloses(effect, 'affected', p))
      )
        check.added.push(effect);
      else if (inside.cites(effect, 'affected')) check.inside.push(effect);
    }
    /** Past the first page, a count of none claims none only among the effects checked, as an item read's does. */
    if (page.notice) {
      check.notice = page.notice;
      check.unchecked = { kind: 'provision_rest', checked: page.effects.length };
    }
    return check;
  }

  /**
   * The state of a read of the provision at `fullPath`: the state kept on the
   * fragment's cache entry when it was derived for that path, else derived
   * from the fragment's tree (parsed now when the call holds only kept state
   * for another path). An oversized provision's state is kept on the entry
   * when none is, so the next chunk of a `text_offset` walk reuses it.
   */
  private provisionStateOf(
    fragment: Fragment,
    item: string,
    provision: string,
  ): { root?: XmlElement; state: ProvisionState } {
    const fullPath = `${item}/${provision}`;
    if (fragment.kept?.fullPath === fullPath) return { state: fragment.kept.provision };
    const root = fragment.root ?? parseXml(fragment.served.body, 'a document');
    const state = provisionState(root, fragment.md, item, provision);
    if (!fragment.kept && state.oversized) {
      this.client.keep(
        fragment.served,
        new FragmentState(fragment.idUri, fragment.md, fullPath, state),
      );
    }
    return { root, state };
  }

  /** Builds the provision-level output from a fetched fragment. */
  private async provisionDocument(
    served: DocumentQuery,
    fragment: Fragment,
    budget: CallBudget,
    ctx: Context,
  ): Promise<DocumentOutcome> {
    const md = fragment.md;
    const query = asOriginal(served, md);
    const item = query.item.path;
    const provision = query.provision as string;
    const fullPath = `${item}/${provision}`;
    if (query.asOf && md.madeDate && query.asOf < servedFrom(item, md.madeDate))
      return { kind: 'not_found', which: 'provision', checkRan: true };
    const { root, state } = this.provisionStateOf(fragment, item, provision);
    const notices: string[] = [];
    if (query.itemExtent && query.extent) {
      /**
       * Two extent names can read one text (`wales` and `england` both read the E+W+S text of
       * `uksi/2013/2033` Sch. 7 para. 15), which only the text read can tell: checked before the
       * item check's request, so a refusal costs one request (Design Decision 93).
       */
      const served = state.extent;
      const covers = extentCovers(served, query.itemExtent);
      if (covers === false && served) return { kind: 'extent_conflict', served };
      if (covers === undefined) {
        const why = served
          ? 'its extent, provision.extent, is not written in the codes E, W, S and N.I.'
          : 'legislation.gov.uk records no extent for it';
        notices.push(
          `item carries extent ${query.itemExtent} but provision carries extent ${query.extent}; the ${query.extent} text is returned, and whether it is also the ${query.itemExtent} text could not be checked: ${why}. Drop the extent from provision to read the ${query.itemExtent} text.`,
        );
      }
    }
    const parts = perExtentNotice(query, md, state.documentUri);
    if (parts) notices.push(parts);
    let { validFrom, validTo } = state;
    /** The notice quotes both ends, so it is raised only over calendar dates (Design Decision 74). */
    if (
      validFrom &&
      validTo &&
      isCalendarDate(validFrom) &&
      isCalendarDate(validTo) &&
      validTo < validFrom
    ) {
      notices.push(
        `legislation.gov.uk records this provision's text window as ${validFrom} to ${validTo}, which ends before it starts; valid_from and valid_to are omitted.`,
      );
      validFrom = validTo = undefined;
    }

    const { rendered, oversized } = state;
    /** With text_offset the text is read in chunks, never an outline. */
    const reading = query.textOffset !== undefined;
    const outlined = !reading && oversized !== undefined && oversized.listed > 0;
    /** Text past the ceiling with no child provisions to list, and every read naming text_offset, is served in chunks. */
    const chunks = reading
      ? (oversized?.chunks ?? (rendered ? chunkRendered(rendered, TEXT_CEILING_CHARS) : undefined))
      : oversized?.listed === 0 && (rendered?.chars ?? 0) > TEXT_CEILING_CHARS
        ? oversized.chunks
        : undefined;
    const chunk = chunks?.starts.indexOf(query.textOffset ?? 0) ?? -1;
    if (query.textOffset !== undefined && chunk === -1 && (chunks || query.textOffset !== 0)) {
      /** Checked before the item check's request: a call that fails here costs one request. */
      return {
        kind: 'invalid_text_offset',
        offset: query.textOffset,
        starts: chunks?.starts ?? [0],
        length: chunks?.length ?? 0,
        applied: appliedVersion(md, query.item.type),
        ...(md.modified ? { modified: md.modified } : {}),
      };
    }

    const { enclosed, own } = state;
    const enclosing = enclosed.map((e) => `${item}/${e.path}`);
    const check = await this.checkItemEffects(query, md, own, enclosing, state.inside, budget, ctx);
    /** An outline lists the effects inside the provision only as a count (Design Decision 58). */
    const unlisted = outlined ? check.inside : [];
    const touching = sortOutstandingFirst([
      ...own,
      ...check.added,
      ...(outlined ? [] : check.inside),
    ]);
    const base = this.baseOutput(query, md, 'full', touching, true, notices, 'provision', {
      unlisted,
      ...(check.unchecked ? { unchecked: check.unchecked } : {}),
    });
    if (check.notice) notices.push(check.notice);
    if (unlisted.length > 0) {
      const n = unlisted.length;
      notices.push(
        `${n} more unapplied effect${n === 1 ? '' : 's'} (${unlisted.filter((e) => e.outstanding).length} outstanding) touch${n === 1 ? 'es' : ''} provisions inside ${provisionLabel(provision)}; the outline does not list them, and editorial.outstanding_effects counts the outstanding ones. Read a provision from the outline to list those on it, or call uklaw_get_amendments with ${unappliedArgs(query.item.path, md.year, 'provision')}, for the item's full list.`,
      );
    }
    const { heading, status, extent } = state;
    const output: DocumentOutput = {
      ...base,
      provision: {
        path: provision,
        id_uri: idUriFor(fullPath),
        label: provisionLabel(provision),
        ...(heading ? { heading } : {}),
        enclosing: enclosed,
        ...(status ? { status } : {}),
        ...(extent ? { extent } : {}),
        ...(validFrom ? { valid_from: validFrom } : {}),
        ...(validTo ? { valid_to: validTo } : {}),
      },
    };
    if (!rendered)
      return { kind: 'found', notices, output: { ...output, text: '', annotations: [] } };

    let returned: RenderResult = rendered;
    if (oversized) {
      if (outlined) {
        /** Outline entries are measured by rendering each child, so a call holding only kept state parses the body for them. */
        const outline = provisionOutline(
          root ?? parseXml(fragment.served.body, 'a document'),
          item,
          fullPath,
          { offset: query.outlineOffset, max: OUTLINE_MAX },
        );
        const window = placeWindow(
          query.outlineOffset,
          outline.entries.length,
          outline.total,
          `The outline has ${outline.total} entries`,
        );
        if (window.notice) notices.push(window.notice);
        const fits =
          outline.entries.find((e) => (e.chars ?? 0) <= TEXT_BUDGET_CHARS) ?? outline.entries[0];
        const over = `${provisionLabel(provision)} renders to ${rendered.chars} characters, over the ${TEXT_BUDGET_CHARS}-character budget.`;
        return {
          kind: 'found',
          notices,
          output: {
            ...output,
            kind: 'outline',
            outline: outline.entries,
            outline_notice: `${over} ${window.pastEnd ?? `Re-call uklaw_get_document with a narrower provision from the outline — for example ${fits?.provision} (${fits?.chars} characters).`} ${wholeTextSentence(oversized.listed, oversized.chunks.starts.length, oversized.coverage)}`,
          },
        };
      }
      const size =
        oversized.listed > 0
          ? `${provisionLabel(provision)} renders to ${rendered.chars} characters, over the ${TEXT_BUDGET_CHARS}-character budget, and text_offset returns its text instead of the outline of its ${oversized.listed} child provisions`
          : `This provision renders to ${rendered.chars} characters and has no smaller child provisions`;
      if (chunks && chunks.starts.length > 1) {
        returned = chunks.at(chunk);
        notices.push(
          `${size}, so its text is returned in ${chunks.starts.length} chunks of at most ${TEXT_CEILING_CHARS} characters, each counting its annotations. ${chunkPosition(chunks.starts, chunk, chunks.length)}`,
        );
      } else if (oversized.listed > 0) {
        notices.push(`${size}; it fits one chunk, so the whole text is returned.`);
      } else {
        notices.push(
          `${size}; that is within the ${TEXT_CEILING_CHARS}-character ceiling, so the full text is returned.`,
        );
      }
    }
    if (returned.simplifiedTable) notices.push(SIMPLIFIED_TABLE_NOTICE);
    return {
      kind: 'found',
      notices,
      output: { ...output, text: returned.text, annotations: returned.annotations },
    };
  }

  // ─── get_amendments ──────────────────────────────────────────────────

  async getAmendments(query: AmendmentsQuery, ctx: Context): Promise<AmendmentsOutcome> {
    const budget = this.client.budget(SCAN_MAX_PAGES);
    return disclosing(await this.readAmendments(query, budget, ctx), budget);
  }

  private async readAmendments(
    query: AmendmentsQuery,
    budget: CallBudget,
    ctx: Context,
  ): Promise<AmendmentsOutcome> {
    const counterpart = query.counterpart;
    const base = {
      item: query.item.path,
      direction: query.direction,
      status: query.status,
      ...(counterpart ? { counterpart: counterpart.item.path } : {}),
    };
    const attributionOf = (effects: EffectRecord[]) =>
      buildAttribution({
        types: [
          query.item.type,
          ...effects.flatMap((e) =>
            [e.affected.item, e.affecting.item].map((p) => p?.split('/')[0]),
          ),
        ],
      });

    if (!query.provision && !counterpart?.local) {
      const result = await this.client.get(
        changesUrl({ ...base, limit: query.limit, page: query.position.page }),
        'feed',
        budget,
        ctx,
      );
      const feed = result.kind === 'ok' ? parseChangesFeed(result.body) : undefined;
      const total = feed ? feed.total : 0;
      if (total === undefined)
        throw serviceUnavailable('legislation.gov.uk returned a changes feed without a total.');
      const hasMore = feed?.hasMore ?? false;
      const effects = feed?.effects ?? [];
      return {
        effects,
        total,
        hasMore,
        ...(hasMore ? { next: { page: query.position.page + 1, offset: 0 } } : {}),
        capped: hasMore,
        stoppedEarly: false,
        attribution: attributionOf(effects),
      };
    }

    /**
     * A counterpart matched locally reads the affected side's own feed and keeps the effects
     * made by the affecting path or an item under it (Design Decision 90).
     */
    const local = counterpart?.local
      ? query.direction === 'affected'
        ? { feed: query.item.path, madeBy: counterpart.item }
        : { feed: counterpart.item.path, madeBy: query.item }
      : undefined;
    const scanBase = local
      ? { item: local.feed, direction: 'affected' as const, status: query.status }
      : base;
    const fullPath = `${query.item.path}/${query.provision}`;
    const keep = (effect: EffectRecord) => {
      if (local && !effectMadeBy(effect, local.madeBy)) return false;
      return !query.provision || effectTouches(effect, query.direction, fullPath);
    };
    const matches: EffectRecord[] = [];
    let page = query.position.page;
    let offset = query.position.offset;
    let scanned = 0;
    let pagesScanned = 0;
    let total = 0;
    let next: CursorPosition | undefined;
    let capped = false;
    let stoppedEarly = false;
    for (let i = 0; i < SCAN_MAX_PAGES; i += 1) {
      const url = changesUrl({ ...scanBase, limit: SCAN_PAGE_SIZE, page });
      const run = () => this.client.get(url, 'feed', budget, ctx);
      const result = i === 0 ? await run() : await this.later(run);
      if (!result) {
        next = { page, offset };
        stoppedEarly = true;
        break;
      }
      if (result.kind !== 'ok') {
        next = undefined;
        break;
      }
      const feed = parseChangesFeed(result.body);
      if (feed.total === undefined)
        throw serviceUnavailable('legislation.gov.uk returned a changes feed without a total.');
      total = feed.total;
      pagesScanned += 1;
      let stopAt: number | undefined;
      for (let idx = offset; idx < feed.effects.length; idx += 1) {
        const effect = feed.effects[idx] as EffectRecord;
        scanned += 1;
        if (keep(effect)) matches.push(effect);
        if (matches.length >= query.limit) {
          stopAt = idx + 1;
          break;
        }
      }
      if (stopAt !== undefined) {
        if (stopAt < feed.effects.length) next = { page, offset: stopAt };
        else if (feed.hasMore) next = { page: page + 1, offset: 0 };
        else next = undefined;
        capped = next !== undefined;
        break;
      }
      offset = 0;
      if (!feed.hasMore) {
        next = undefined;
        break;
      }
      page += 1;
      next = { page, offset: 0 };
      if (i === SCAN_MAX_PAGES - 1) stoppedEarly = true;
    }
    return {
      effects: matches,
      total,
      hasMore: next !== undefined,
      ...(next ? { next } : {}),
      scan: { effects_scanned: scanned, pages_scanned: pagesScanned, total_effects: total },
      capped,
      stoppedEarly,
      attribution: attributionOf(matches),
    };
  }

  // ─── track_changes ───────────────────────────────────────────────────

  async trackChanges(query: TrackQuery, ctx: Context): Promise<TrackOutcome> {
    const budget = this.client.budget(LOG_MAX_REQUESTS);
    return disclosing(await this.readLog(query, budget, ctx), budget);
  }

  private async readLog(
    query: TrackQuery,
    budget: CallBudget,
    ctx: Context,
  ): Promise<TrackOutcome> {
    // The log holds no events dated after today's UK date, so no request reads one (Decision 65).
    const today = this.today();
    if (query.startDate > today) {
      return {
        mode: query.item?.full ? 'item_log' : 'day_walk',
        events: [],
        days: [],
        hasMore: false,
        capped: false,
        attribution: buildAttribution(),
      };
    }
    const filters = {
      ...(query.contentType ? { contentType: query.contentType } : {}),
      ...(query.direction ? { direction: query.direction } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.event ? { event: query.event } : {}),
      newOnly: query.newOnly,
    };
    const events: PublicationEvent[] = [];
    const attributionOf = () =>
      buildAttribution({
        types: events.map((e) => e.type),
        categories: events.map((e) => e.category),
      });

    const logItem = query.item?.full ? query.item.path : undefined;
    if (logItem) {
      // Each page is fetched at most once a call: a page the search probed is walked from here.
      const pages = new Map<number, PublicationLogPage>();
      let fetches = 0;
      let itemLogTotal: number | undefined;
      let readBackTo: string | undefined;
      /** A log page; undefined once the call's four fetches are spent or a later request cannot start. */
      const read = async (page: number): Promise<PublicationLogPage | undefined> => {
        const held = pages.get(page);
        if (held) return held;
        if (fetches === LOG_MAX_REQUESTS) return;
        const run = () =>
          this.client.get(updateUrl({ ...filters, item: logItem, page }), 'feed', budget, ctx);
        const first = fetches === 0;
        fetches += 1;
        const result = first ? await run() : await this.later(run);
        if (!result) return;
        // A feed redirected off its data.feed path is past the log's last page.
        const feed =
          result.kind === 'ok' ? parsePublicationLog(result.body) : { events: [], hasMore: false };
        if (result.kind === 'ok') itemLogTotal = feed.total;
        pages.set(page, feed);
        return feed;
      };
      /** Takes read_back_to from a page the read has passed (Design Decision 68). */
      const pass = (passed: PublicationEvent[]) => {
        for (const event of passed) {
          const date = calendarDateOf(event);
          if (date !== undefined && (readBackTo === undefined || date < readBackTo)) {
            readBackTo = date;
          }
        }
      };
      const outcome = (next: CursorPosition | undefined, capped = false): TrackOutcome => ({
        mode: 'item_log',
        events,
        days: [],
        ...(itemLogTotal !== undefined ? { itemLogTotal } : {}),
        ...(readBackTo !== undefined ? { readBackTo } : {}),
        hasMore: next !== undefined,
        ...(next ? { next } : {}),
        capped,
        attribution: attributionOf(),
      });

      let page = query.position?.page ?? 1;
      let offset = query.position?.offset ?? 0;
      const start = await read(page);
      if (start?.hasMore && newerThan(start, query.endDate)) {
        /**
         * Every page before the start page was read on an earlier call, so a start page wholly
         * newer than the window opens a page search (Design Decision 84): probe 2p, 4p, … — no
         * further than the last page the total names, nor page 10,000 — until a page is not wholly
         * newer, then bisect between the highest page that is and the lowest page that is not.
         */
        pass(start.events.slice(offset));
        let lower = page;
        let upper = query.position?.upper;
        while (upper !== lower + 1 && lower < MAX_PAGE) {
          const last =
            itemLogTotal === undefined ? undefined : Math.ceil(itemLogTotal / LOG_PAGE_SIZE);
          const probe =
            upper !== undefined
              ? Math.floor((lower + upper) / 2)
              : Math.min(2 * lower, MAX_PAGE, last !== undefined && last > lower ? last : MAX_PAGE);
          const feed = await read(probe);
          if (!feed) return outcome({ page: lower, offset: 0, ...(upper ? { upper } : {}) });
          if (!newerThan(feed, query.endDate)) {
            upper = probe;
            continue;
          }
          pass(feed.events);
          lower = probe;
          // The log ends on a page newer than the window: the window precedes the whole log.
          if (!feed.hasMore) return outcome(undefined);
        }
        page = lower + 1;
        offset = 0;
      }

      for (;;) {
        const feed = await read(page);
        if (!feed) return outcome({ page, offset });
        let done = false;
        let stopAt: number | undefined;
        for (let idx = offset; idx < feed.events.length; idx += 1) {
          const event = feed.events[idx] as PublicationEvent;
          const date = calendarDateOf(event);
          if (date === undefined) continue;
          if (readBackTo === undefined || date < readBackTo) readBackTo = date;
          if (date > query.endDate) continue;
          if (date < query.startDate) {
            done = true;
            break;
          }
          events.push(event);
          if (events.length >= query.limit) {
            stopAt = idx + 1;
            break;
          }
        }
        if (stopAt !== undefined) {
          // The log is newest-first: an older event left on the page ends the window there.
          const rest = feed.events.slice(stopAt);
          const moreOnPage = rest.some((e) => {
            const date = calendarDateOf(e);
            return date !== undefined && date >= query.startDate;
          });
          const next = moreOnPage
            ? { page, offset: stopAt }
            : rest.length === 0 && feed.hasMore
              ? { page: page + 1, offset: 0 }
              : undefined;
          return outcome(next, next !== undefined);
        }
        if (done || !feed.hasMore) return outcome(undefined);
        page += 1;
        offset = 0;
      }
    }

    const days = new Map<string, { date: string; pages_read: number; total?: number }>();
    let date =
      query.position?.date ?? (query.endDate.localeCompare(today) < 0 ? query.endDate : today);
    let page = query.position?.page ?? 1;
    let offset = query.position?.offset ?? 0;
    let next: CursorPosition | undefined;
    let capped = false;
    for (let i = 0; ; i += 1) {
      if (date < query.startDate) {
        next = undefined;
        break;
      }
      if (i >= LOG_MAX_REQUESTS) {
        next = { date, page, offset };
        break;
      }
      const url = updateUrl({
        ...filters,
        date,
        ...(query.item ? { item: query.item.path } : {}),
        page,
      });
      const run = () => this.client.get(url, 'feed', budget, ctx);
      const result = i === 0 ? await run() : await this.later(run);
      if (!result) {
        next = { date, page, offset };
        break;
      }
      const feed = result.kind === 'ok' ? parsePublicationLog(result.body) : undefined;
      const day = days.get(date) ?? {
        date,
        pages_read: 0,
        ...(feed?.total !== undefined ? { total: feed.total } : {}),
      };
      day.pages_read += 1;
      days.set(date, day);
      const pageEvents = feed?.events ?? [];
      let stopAt: number | undefined;
      for (let idx = offset; idx < pageEvents.length; idx += 1) {
        events.push(pageEvents[idx] as PublicationEvent);
        if (events.length >= query.limit) {
          stopAt = idx + 1;
          break;
        }
      }
      offset = 0;
      const moreToday = feed?.hasMore ?? false;
      if (stopAt !== undefined) {
        if (stopAt < pageEvents.length) next = { date, page, offset: stopAt };
        else if (moreToday) next = { date, page: page + 1, offset: 0 };
        else
          next =
            dayBefore(date) >= query.startDate
              ? { date: dayBefore(date), page: 1, offset: 0 }
              : undefined;
        capped = next !== undefined;
        break;
      }
      if (moreToday) page += 1;
      else {
        date = dayBefore(date);
        page = 1;
      }
    }
    return {
      mode: 'day_walk',
      events,
      days: [...days.values()],
      hasMore: next !== undefined,
      ...(next ? { next } : {}),
      capped,
      attribution: attributionOf(),
    };
  }

  // ─── lookup_citation ─────────────────────────────────────────────────

  /**
   * Runs a lookup request after the call's first: undefined when it cannot
   * start, or when upstream refuses or fails it (403, 429, 5xx, a timeout, an
   * unreadable body), so the lookup answers with what it already holds (Design
   * Decision 32). A cancelled call still fails, and a throw that is no upstream
   * answer propagates.
   */
  private async readLater<T>(run: () => Promise<T>, ctx: Context): Promise<T | undefined> {
    try {
      return await this.later(run);
    } catch (error) {
      if (ctx.signal.aborted || !(error instanceof McpError)) throw error;
      ctx.log.debug('Lookup request refused or failed upstream; answering without it', {
        code: error.code,
      });
      return;
    }
  }

  /**
   * Resolves a numbered item through the listing feed: its entries for that
   * number. A feed the listing path refuses (a five-digit year, say) is a miss,
   * since a lookup reports misses as results. A read after the call's first is
   * undefined when it cannot start or upstream refuses or fails it.
   */
  private numberEntries(
    type: string,
    year: string | number,
    number: string,
    budget: CallBudget,
    ctx: Context,
    first: boolean,
  ): Promise<SearchResult[] | undefined> {
    const read = async () => {
      let result: UpstreamResult;
      try {
        result = await this.client.get(numberLookupUrl(type, year, number), 'feed', budget, ctx);
      } catch (error) {
        if (error instanceof McpError && error.data?.reason === 'filter_refused') return [];
        throw error;
      }
      return result.kind === 'ok' ? parseSearchFeed(result.body).results : [];
    };
    return first ? read() : this.readLater(read, ctx);
  }

  private foundFields(entry: SearchResult): LookupOutcome {
    return {
      found: true,
      item: entry.item,
      id_uri: entry.id_uri,
      document_uri: `${ORIGIN}/${entry.item}`,
      title: entry.title,
      ...(entry.title_cy ? { title_cy: entry.title_cy } : {}),
      type: entry.type,
      type_label: entry.type_label,
      ...(entry.year !== undefined ? { year: entry.year } : {}),
      ...(entry.number ? { number: entry.number } : {}),
      ...(entry.made_date ? { made_date: entry.made_date } : {}),
      attribution: [],
    };
  }

  private pathFields(item: ItemPath, title?: string): LookupOutcome {
    const year = Number(item.year);
    return {
      found: true,
      item: item.path,
      id_uri: idUriFor(item.path),
      document_uri: `${ORIGIN}/${item.path}`,
      ...(title ? { title } : {}),
      type: item.type,
      type_label: typeLabel(item.type),
      ...(Number.isInteger(year) ? { year } : {}),
      ...(item.number ? { number: item.number } : {}),
      attribution: [],
    };
  }

  /** Hydrates a resolved item with its listing entry; path-only fields when hydration cannot start or upstream refuses or fails it. */
  private async hydrate(
    item: ItemPath,
    title: string | undefined,
    budget: CallBudget,
    ctx: Context,
  ): Promise<{ outcome: LookupOutcome; hydrated: boolean }> {
    if (item.regnal || !item.year || !item.number)
      return { outcome: this.pathFields(item, title), hydrated: true };
    const entries = await this.numberEntries(item.type, item.year, item.number, budget, ctx, false);
    if (!entries) return { outcome: this.pathFields(item, title), hydrated: false };
    const match =
      entries.find((e) => e.item === item.path) ?? (entries.length === 1 ? entries[0] : undefined);
    return {
      outcome: match ? this.foundFields(match) : this.pathFields(item, title),
      hydrated: true,
    };
  }

  /**
   * The item named by the number written after a short title that resolved to
   * `item`, when that number names another item; undefined when there is no
   * number, it agrees with `item`, or no year is known for it. A `(c. N)`
   * chapter is compared only on primary legislation (an instrument's `(C. N)`
   * is its commencement number), in the item's own type and its year, else the
   * title's. A series number is compared on every item, with its own year, else
   * the title's, else the item's; a UK SI number agrees with the NI Order in
   * Council, and the Welsh SI up to 2025, of that year and number, and with a
   * regnal-year item of that type and number, whose calendar year is not known.
   * The phrases are how guidance cites the number: as the subject of "is", as
   * what items "carry", and in a read that could not run.
   */
  private static numberNamingAnother(
    parsed: Extract<ParsedCitation, { kind: 'title' }>,
    item: ItemPath,
    outcome: LookupOutcome,
  ):
    | {
        carried: string;
        none: string;
        number: string;
        resolves: string;
        route: string;
        subject: string;
        type: string;
        unread: string;
        year: number;
      }
    | undefined {
    const { suffix } = parsed;
    if (!suffix) return;
    if (suffix.kind === 'chapter') {
      const year = outcome.year ?? parsed.year;
      if (suffix.number === item.number || year === undefined) return;
      if (typeByCode(item.type)?.category !== 'primary') return;
      const cited = `${year} c. ${suffix.number}`;
      return {
        type: item.type,
        year,
        number: suffix.number,
        resolves: `"${parsed.title}" resolves to ${item.path}, numbered ${item.number}, but`,
        subject: cited,
        carried: cited,
        unread: `the chapter, ${cited}`,
        route: item.type === 'ukpga' ? cited : `${item.type}/${year}/${suffix.number}`,
        none: `no ${typeLabel(item.type)} item is numbered ${cited}. Check the chapter number`,
      };
    }
    const { type, number } = suffix;
    const year = titleYear(parsed) ?? outcome.year;
    if (year === undefined) return;
    const series =
      type === item.type ||
      inUkSiSeries(type, item.type, year) ||
      inUkSiSeries(item.type, type, year);
    if (series && number === item.number && (item.regnal || String(year) === item.year)) return;
    const path = `${type}/${year}/${number}`;
    const cited = `the number written after it, ${path}`;
    return {
      type,
      year,
      number,
      resolves: `"${parsed.title}" resolves to ${item.path}, but`,
      subject: `${cited},`,
      carried: cited,
      unread: cited,
      route: path,
      none: `no ${typeLabel(type)} item is numbered ${year}/${number}, the number written after it. Check that number`,
    };
  }

  /**
   * A short title resolved to an item that the number written after it does not
   * name: the title and the number name different items, so the citation does
   * not resolve (Design Decision 70). Candidates are the title's item, then what
   * the number lists in its type and year, read on the same budget; a number
   * read that cannot start, or that upstream refuses or fails, leaves the
   * title's item standing. Undefined when the number agrees (see
   * {@link numberNamingAnother}). Runs on whatever item the title branch
   * resolved; `parsed.title` is the title as looked up.
   */
  private async suffixConflict(
    parsed: Extract<ParsedCitation, { kind: 'title' }>,
    item: ItemPath,
    outcome: LookupOutcome,
    budget: CallBudget,
    ctx: Context,
  ): Promise<
    { candidates: NonNullable<LookupOutcome['candidates']>; guidance: string } | undefined
  > {
    const named = LegislationService.numberNamingAnother(parsed, item, outcome);
    if (!named) return;
    const { resolves } = named;
    const titled = {
      item: item.path,
      id_uri: idUriFor(item.path),
      title: outcome.title ?? parsed.title,
    };
    const entries = await this.numberEntries(
      named.type,
      named.year,
      named.number,
      budget,
      ctx,
      false,
    );
    if (!entries) {
      return {
        candidates: [titled],
        guidance: `${resolves} ${named.unread}, could not be looked up within this call. Call uklaw_lookup_citation with "${named.route}" to see what it names, or uklaw_get_document with item ${item.path}.`,
      };
    }
    const others = entries.filter((e) => e.item !== item.path);
    const candidates = [titled, ...others.slice(0, MAX_CANDIDATES - 1).map(asCandidate)];
    const [only] = others;
    if (!only) {
      return {
        candidates,
        guidance: `${resolves} ${named.none}, or call uklaw_get_document with item ${item.path}.`,
      };
    }
    return {
      candidates,
      guidance:
        others.length === 1
          ? `${resolves} ${named.subject} is ${only.item} (${only.title}). The citation names two items: pick the one it means and call uklaw_get_document with its item path.`
          : `${resolves} ${others.length} items carry ${named.carried}, listed after it in candidates. The citation names more than one item: pick the one it means and call uklaw_get_document with its item path.`,
    };
  }

  /**
   * The short title a citation is looked up by. legislation.gov.uk closes every
   * item's title on its year, so a title closing on no year of its own,
   * followed by a number carrying one, is that title with the number's year:
   * `Children and Young People (Scotland) Act (2014 asp 9)` is looked up as
   * `… Act 2014`, and the number is then compared with the item that title
   * names (Design Decision 70). A year closes a title bare or in brackets
   * (`Magna Carta (1297)`, `Bill of Rights [1688]`); one inside it is another
   * Act's (`Data Protection Act 2018 (Commencement No. 1 …) Regulations`).
   */
  private static lookupTitle(parsed: Extract<ParsedCitation, { kind: 'title' }>): string {
    const { suffix, title } = parsed;
    const year = suffix?.kind === 'series' ? suffix.year : undefined;
    if (year === undefined) return title;
    const normalized = normalizeTitle(title);
    const last = normalized.at(-1);
    const closing = last === ')' || last === ']' ? normalized.slice(0, -1) : normalized;
    const ownYear =
      /^\d{4}$/.test(closing.slice(-4)) && !/\w/.test(closing.charAt(closing.length - 5));
    return ownYear ? title : `${title} ${year}`;
  }

  /**
   * True when `title` normalizes to `wanted`, a short title carrying no year,
   * then a space and a four-digit year: how legislation.gov.uk titles an Act.
   */
  private static titledWithYear(title: string, wanted: string): boolean {
    const normalized = normalizeTitle(title);
    return (
      normalized.length === wanted.length + 5 &&
      normalized.startsWith(`${wanted} `) &&
      /^\d{4}$/.test(normalized.slice(-4))
    );
  }

  /**
   * The candidates of a short title carrying no year, at most 20, in three
   * tiers each kept in source order: items titled `<title> <year>` (the primary
   * feed's, then the 300 list's), other primary legislation (the 300 list's,
   * then the feed's), then the rest of the 300 list. `except` holds the items
   * already placed or resolved to.
   */
  private static rankTitleCandidates(
    wanted: string,
    listed: readonly TitleCandidate[],
    primary: readonly SearchResult[],
    except: readonly string[] = [],
  ): NonNullable<LookupOutcome['candidates']> {
    const tiers: NonNullable<LookupOutcome['candidates']>[] = [[], [], []];
    const seen = new Set(except);
    const place = (item: string, title: string, idUri: string) => {
      if (seen.has(item)) return;
      seen.add(item);
      const tier = LegislationService.titledWithYear(title, wanted)
        ? 0
        : typeByCode(item.split('/')[0] ?? '')?.category === 'primary'
          ? 1
          : 2;
      tiers[tier]?.push({ item, id_uri: idUri, title });
    };
    for (const entry of primary) {
      if (LegislationService.titledWithYear(entry.title, wanted))
        place(entry.item, entry.title, entry.id_uri);
    }
    for (const candidate of listed)
      place(candidate.item, candidate.title, idUriFor(candidate.item));
    for (const entry of primary) place(entry.item, entry.title, entry.id_uri);
    return tiers.flat().slice(0, MAX_CANDIDATES);
  }

  /**
   * Which primary legislation a number written after a year-less title names,
   * and how guidance cites it. A `(c. N)` chapter is the item's number in any
   * type of primary legislation, as Design Decision 70 compares it; a series
   * number (`(asp 8)`, or a Local Act's `(c. ii)`, read as `ukla` 2) names an
   * item of that type only.
   */
  private static suffixMatch(suffix: TitleSuffix): {
    carries: (entry: SearchResult) => boolean;
    cited: string;
  } {
    if (suffix.kind === 'chapter') {
      return { cited: `chapter ${suffix.number}`, carries: (e) => e.number === suffix.number };
    }
    return {
      cited: `${suffix.type} number ${suffix.number}`,
      carries: (e) => e.type === suffix.type && e.number === suffix.number,
    };
  }

  /**
   * A short title carrying no year whose 300 list holds no candidate titled
   * as cited. The list is capped at 20 and not ordered by type, so the primary
   * legislation whose titles hold its words is read, a later request (Design
   * Decision 32), narrowed to the number written after the title when one is:
   * the title resolves to the one entry titled `<title> <year>` (and carrying
   * that number) when the feed has no further page; otherwise those entries
   * lead the 300 list, ranked with what the feed added. A read that cannot
   * start, or that upstream refuses or fails, leaves the ranked 300 list; a
   * cancelled call still fails.
   */
  private async titleWithoutYear(
    title: string,
    suffix: TitleSuffix | undefined,
    listed: readonly TitleCandidate[],
    budget: CallBudget,
    ctx: Context,
  ): Promise<
    | {
        candidates: NonNullable<LookupOutcome['candidates']>;
        entry: SearchResult;
        found: true;
        guidance: string;
        item: ItemPath;
      }
    | { candidates: NonNullable<LookupOutcome['candidates']>; found: false; guidance: string }
  > {
    const wanted = normalizeTitle(title);
    const named = suffix ? LegislationService.suffixMatch(suffix) : undefined;
    const url = searchUrl({
      types: ['primary'],
      title,
      ...(suffix ? { number: suffix.number } : {}),
      limit: 100,
      page: 1,
      extentMatch: 'applicable',
    });
    const primary = await this.readLater(async () => {
      const result = await this.client.get(url, 'feed', budget, ctx);
      return result.kind === 'ok' ? parseSearchFeed(result.body) : undefined;
    }, ctx);
    const route = `call uklaw_search_legislation with types primary and title set to "${title}"`;
    if (!primary) {
      return {
        found: false,
        candidates: LegislationService.rankTitleCandidates(wanted, listed, []),
        guidance: `${listed.length} items match "${title}"; pick one and call uklaw_get_document with its item path. The title carries no year, and the primary legislation with that title was not looked up within this call: add the year to the title, or ${route}.`,
      };
    }
    const { results, hasMore } = primary;
    /** The entries titled `<title> <year>` and carrying the number written after the title, if any. */
    const matching = results.filter(
      (e) => LegislationService.titledWithYear(e.title, wanted) && (named?.carries(e) ?? true),
    );
    const ranked = (lead: readonly SearchResult[], except: readonly string[]) =>
      [
        ...lead.map(asCandidate),
        ...LegislationService.rankTitleCandidates(wanted, listed, results, except),
      ].slice(0, MAX_CANDIDATES);
    const [only] = matching;
    const item = only ? parseItemInput(only.item)?.item : undefined;
    if (only && item?.full && matching.length === 1 && !hasMore) {
      const candidates = ranked([], [only.item]);
      const carrying = named ? ` carrying ${named.cited}, the number written after it` : '';
      return {
        found: true,
        entry: only,
        item,
        candidates,
        guidance: `"${title}" carries no year; the year ${normalizeTitle(only.title).slice(-4)} was supplied, since ${only.title} is the only primary legislation with that title and a year${carrying}.${candidates.length > 0 ? ' Other items matching the title are listed in candidates.' : ''}`,
      };
    }
    const count = matching.length;
    const listedFirst = `listed first in candidates${count > MAX_CANDIDATES ? ` (the first ${MAX_CANDIDATES} of them)` : ''}`;
    let guidance: string;
    if (hasMore) {
      guidance = `"${title}" carries no year, and more than 100 items of primary legislation${named ? ` carrying ${named.cited}` : ''} match it, so not all were checked for that title with a year${count > 0 ? `; ${count} on the first page ${count === 1 ? 'has' : 'have'} it, ${listedFirst}` : ''}. Add the year to the title, or ${route}.`;
    } else if (named && count > 0) {
      guidance = `"${title}" carries no year, and ${count} items of primary legislation with that title and a year carry ${named.cited}, the number written after it, ${listedFirst}. Add the year to the title, or pick one and call uklaw_get_document with its item path.`;
    } else if (named) {
      guidance = `"${title}" carries no year, and no primary legislation with that title and a year carries ${named.cited}, the number written after it. Check that number, or call uklaw_lookup_citation with "${title}" alone to list the primary legislation with that title and a year.`;
    } else if (count > 0) {
      guidance = `"${title}" carries no year, and ${count} items of primary legislation have that title with a year, ${listedFirst}. Add the year to the title, or pick one and call uklaw_get_document with its item path.`;
    } else {
      guidance = `"${title}" carries no year, and no primary legislation has that title with a year. ${listed.length} items match it; pick one and call uklaw_get_document with its item path, or call uklaw_search_legislation with title set to its distinctive words.`;
    }
    return {
      found: false,
      candidates: ranked(
        matching,
        matching.map((e) => e.item),
      ),
      guidance,
    };
  }

  async lookupCitation(parsed: ParsedCitation, ctx: Context): Promise<LookupOutcome> {
    const budget = this.client.budget(4);
    const outcome = await this.resolveCitation(parsed, budget, ctx);
    const stale = staleNotice(budget, (path) => path);
    if (!stale) return outcome;
    return { ...outcome, guidance: outcome.guidance ? `${outcome.guidance} ${stale}` : stale };
  }

  private async resolveCitation(
    parsed: ParsedCitation,
    budget: CallBudget,
    ctx: Context,
  ): Promise<LookupOutcome> {
    const miss = (guidance: string, candidates?: LookupOutcome['candidates']): LookupOutcome => ({
      found: false,
      guidance,
      ...(candidates ? { candidates } : {}),
      attribution: buildAttribution(
        candidates ? { types: candidates.map((c) => c.item.split('/')[0]) } : {},
      ),
    });

    if (parsed.kind === 'unparsed') {
      return miss(
        parsed.guidance ??
          'Could not read this as a citation. Accepted forms: 2018 c. 12, S.I. 2019/419, S.S.I. 2020/123, S.R. 2020/12, W.S.I. 2026/2, 2020 asp 13, Regulation (EU) 2016/679, a legislation.gov.uk URI, or a short title such as Data Protection Act 2018 — each optionally followed by a provision such as s. 45(2)(f). uklaw_list_reference topic citation_formats lists every form.',
      );
    }
    if (parsed.kind === 'uri' && 'otherProvision' in parsed) {
      const { item, provision, otherProvision } = parsed;
      return miss(
        `The URI names provision ${provision} of ${item.path}, and the citation also names ${otherProvision}. Call uklaw_lookup_citation with the one it means: "${item.path}/${provision}" or "${item.path}/${otherProvision}".`,
      );
    }

    let outcome: LookupOutcome;
    let hydrationSkipped = false;
    /** How a title that did not resolve as written was found, and the other items it matched. */
    let foundBy: { candidates?: LookupOutcome['candidates']; guidance: string } | undefined;
    if (parsed.kind === 'numbered' || (parsed.kind === 'uri' && !parsed.item.regnal)) {
      const [type, year, number] =
        parsed.kind === 'numbered'
          ? [parsed.type, String(parsed.year), parsed.number]
          : [parsed.item.type, parsed.item.year as string, parsed.item.number as string];
      const entries = (await this.numberEntries(type, year, number, budget, ctx, true)) ?? [];
      const exact =
        parsed.kind === 'uri' ? entries.find((e) => e.item === parsed.item.path) : undefined;
      if (exact || entries.length === 1) {
        outcome = this.foundFields((exact ?? entries[0]) as SearchResult);
      } else if (entries.length > 1) {
        return miss(
          `${entries.length} items carry this number; pick one and call uklaw_get_document with its item path.`,
          entries.slice(0, MAX_CANDIDATES).map(asCandidate),
        );
      } else {
        return miss(
          `No ${typeLabel(type)} item is numbered ${year}/${number}. Check the year and the series (c., S.I., S.S.I., S.R., W.S.I.), or search by title with uklaw_search_legislation.`,
        );
      }
    } else if (parsed.kind === 'uri') {
      const result = await this.client.get(idUrl(parsed.item.path), 'identifier', budget, ctx);
      if (result.kind === 'not_found') {
        return miss(
          `legislation.gov.uk holds no item at ${parsed.item.path}. Check the path, or search by title with uklaw_search_legislation.`,
        );
      }
      if (result.kind === 'multiple') {
        const candidates = extractTitleCandidates(result.body).map((c) => ({
          item: c.item,
          id_uri: idUriFor(c.item),
          title: c.title,
        }));
        return miss(
          `${candidates.length} items match this path; pick one and call uklaw_get_document with its item path.`,
          candidates,
        );
      }
      outcome = this.pathFields(parsed.item);
    } else {
      const title = LegislationService.lookupTitle(parsed);
      const result = await this.client.get(idTitleUrl(title), 'identifier', budget, ctx);
      const wanted = normalizeTitle(title);
      const { suffix } = parsed;
      const year = titleYear(parsed);
      /** The item the title names; `entry` is its listing entry when already read, so it needs no hydration. */
      let resolved: { entry?: SearchResult; item: ItemPath; title?: string } | undefined;
      let titleMiss: { candidates?: LookupOutcome['candidates']; guidance: string } | undefined;
      if (result.kind === 'not_found') {
        titleMiss = {
          guidance: `No item has the short title "${title}". Call uklaw_search_legislation with title set to its distinctive words.`,
        };
      } else if (result.kind === 'multiple') {
        const candidates = extractTitleCandidates(result.body);
        const exact = candidates.filter((c) => normalizeTitle(c.title) === wanted);
        const only = exact.length === 1 ? exact[0] : undefined;
        const item = only ? parseItemInput(only.item)?.item : undefined;
        if (only && item) {
          resolved = { item, title: only.title };
        } else if (exact.length === 0 && year === undefined) {
          const byYear = await this.titleWithoutYear(title, suffix, candidates, budget, ctx);
          if (byYear.found) {
            resolved = { item: byYear.item, entry: byYear.entry };
            foundBy = { guidance: byYear.guidance, candidates: byYear.candidates };
          } else {
            titleMiss = { guidance: byYear.guidance, candidates: byYear.candidates };
          }
        } else {
          titleMiss = {
            guidance: `${candidates.length} items match "${title}"; pick one and call uklaw_get_document with its item path.`,
            candidates: candidates.map((c) => ({
              item: c.item,
              id_uri: idUriFor(c.item),
              title: c.title,
            })),
          };
        }
      } else if (result.kind === 'redirect') {
        const item = parseItemInput(result.location)?.item;
        if (item?.full) resolved = { item };
      }
      if (resolved) {
        if (resolved.entry) {
          outcome = this.foundFields(resolved.entry);
        } else {
          const hydrated = await this.hydrate(resolved.item, resolved.title, budget, ctx);
          outcome = hydrated.outcome;
          hydrationSkipped = !hydrated.hydrated;
        }
        const conflict = await this.suffixConflict(
          { ...parsed, title },
          resolved.item,
          outcome,
          budget,
          ctx,
        );
        if (conflict) return miss(conflict.guidance, conflict.candidates);
      } else {
        titleMiss ??= {
          guidance: `legislation.gov.uk could not resolve "${title}". Call uklaw_search_legislation with title set to its distinctive words.`,
        };
        /**
         * A number can recover a misspelt title, but cannot verify an unrelated
         * one. A pre-1963 chapter shared across sessions needs an exact title. A
         * number read that cannot start, or that upstream refuses or fails,
         * leaves the title miss.
         */
        if (!suffix || year === undefined) {
          return miss(titleMiss.guidance, titleMiss.candidates);
        }
        const [type, cited, its, unchecked] =
          suffix.kind === 'chapter'
            ? ['ukpga', `${year} c. ${suffix.number}`, 'its chapter number', 'The chapter number']
            : [
                suffix.type,
                `${suffix.type}/${year}/${suffix.number}`,
                'the number written after it',
                'The number written after it',
              ];
        const entries = await this.numberEntries(type, year, suffix.number, budget, ctx, false);
        if (!entries) {
          return miss(
            `${titleMiss.guidance} ${unchecked} could not be checked within this call; call uklaw_lookup_citation with "${cited}".`,
            titleMiss.candidates,
          );
        }
        const choices = titleMiss.candidates ?? [];
        const titled = entries.filter((entry) => {
          const titles = entry.title_cy ? [entry.title, entry.title_cy] : [entry.title];
          if (entries.length > 1) return titles.some((name) => normalizeTitle(name) === wanted);
          const listed = choices.some((choice) => choice.item === entry.item);
          return titles.some((name) => corroboratesTitle(wanted, name, listed));
        });
        const match = titled.length === 1 ? titled[0] : undefined;
        if (!match) {
          if (entries.length === 0) {
            return miss(
              `${titleMiss.guidance} No ${typeLabel(type)} item is numbered ${year}/${suffix.number} either.`,
              titleMiss.candidates,
            );
          }
          const numbered = entries.slice(0, MAX_CANDIDATES).map(asCandidate);
          const paths = new Set(numbered.map((e) => e.item));
          const candidates = [
            ...choices.filter((c) => !paths.has(c.item)).slice(0, MAX_CANDIDATES - numbered.length),
            ...numbered,
          ];
          const reason =
            entries.length === 1
              ? `the title of the item numbered ${cited} does not match`
              : `${entries.length} items carry this number (${cited})`;
          return miss(
            `"${title}" did not resolve as a short title, and ${reason}; pick one and call uklaw_get_document with its item path.`,
            candidates,
          );
        }
        outcome = this.foundFields(match);
        foundBy = {
          guidance: `"${title}" did not resolve as a short title; the item was found by ${its}, ${cited}.`,
        };
      }
    }

    const guidance: string[] = foundBy ? [foundBy.guidance] : [];
    if (hydrationSkipped) {
      guidance.push(
        `Title and dates were not fetched within this call; uklaw_get_document with item ${outcome.item} returns them.`,
      );
    }
    const offYear = outcome.item && offYearMadeDate(outcome.item, outcome.made_date);
    if (offYear) {
      guidance.push(
        `made_date ${outcome.made_date} falls outside ${offYear}, the year in the item path. ${OFF_YEAR_CAVEAT}`,
      );
    }
    const provision = parsed.provision;
    if (provision && outcome.item) {
      const itemPath = outcome.item;
      outcome.provision_path = provision;
      outcome.provision_uri = idUriFor(`${itemPath}/${provision}`);
      const check = await this.readLater(
        () => this.client.get(documentUrl({ item: itemPath, provision }), 'document', budget, ctx),
        ctx,
      );
      if (!check) {
        guidance.push(
          `The provision was not verified within this call; call uklaw_get_document with item ${itemPath} and provision ${provision} to read it.`,
        );
      } else {
        outcome.provision_found = check.kind === 'ok';
        if (!outcome.provision_found) {
          guidance.push(
            `${itemPath} has no provision at ${provision} in its current version. Call uklaw_get_document with item ${itemPath} and no provision to list its provision paths.`,
          );
        }
        /** The last redirect hop names the provision served, as for a document read (Design Decision 93). */
        const served = check.kind === 'ok' ? parseItemInput(check.url)?.provision : undefined;
        if (served && served !== provision) {
          outcome.provision_path = served;
          outcome.provision_uri = idUriFor(`${itemPath}/${served}`);
          guidance.push(
            `legislation.gov.uk serves ${provision} of ${itemPath} at ${served}, which provision_path reports.`,
          );
        }
      }
    }
    const others = foundBy?.candidates ?? [];
    return {
      ...outcome,
      ...(others.length > 0 ? { candidates: others } : {}),
      ...(guidance.length > 0 ? { guidance: guidance.join(' ') } : {}),
      attribution: buildAttribution({
        types: [outcome.type, ...others.map((c) => c.item.split('/')[0])],
      }),
    };
  }
}

// ─── init/accessor ─────────────────────────────────────────────────────────

let _service: LegislationService | undefined;

/** Registers the process-wide service (called from `setup()`, or a test's `beforeEach`). */
export function initLegislationService(service: LegislationService): void {
  _service = service;
}

/** The process-wide service. */
export function getLegislationService(): LegislationService {
  if (!_service)
    throw new Error(
      'LegislationService not initialized — call initLegislationService() in setup()',
    );
  return _service;
}
