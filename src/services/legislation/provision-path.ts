/**
 * @fileoverview Item, provision, and version normalization. Parses item paths
 * and legislation.gov.uk URIs (splitting out any provision, version, and
 * language they carry), normalizes citation shorthand for provisions
 * (`s. 45(2)(f)` → `section/45/2/f`, `Annex 1, para. 1` → `annex/1/1`) and the
 * chained clauses of a leading provision (`paragraph 3 of Part 1 of Schedule 2
 * to the …`), maps version keywords to the path segment each type uses, and
 * validates calendar dates.
 * @module services/legislation/provision-path
 */

import {
  EU_TYPE_CODES,
  EXTENTS,
  PROVISION_KEYWORDS,
  STANDALONE_PROVISIONS,
  typeByCode,
} from './reference-data.js';
import type { ItemPath, ParsedItemInput } from './types.js';

/** `YYYY-MM-DD` shape. */
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/** True for a well-shaped date that is also a real calendar date. */
export function isCalendarDate(value: string): boolean {
  if (!DATE_SHAPE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

const ROMAN_VALUES: Readonly<Record<string, number>> = {
  i: 1,
  v: 5,
  x: 10,
  l: 50,
  c: 100,
  d: 500,
  m: 1000,
};

/** The value of a lower-case roman numeral by the subtractive rule; a numeral not in standard spelling still sums, so a caller wanting standard spelling re-spells the value. */
export function romanValue(numeral: string): number {
  let total = 0;
  for (let i = 0; i < numeral.length; i += 1) {
    const value = ROMAN_VALUES[numeral.charAt(i)] ?? 0;
    total += value < (ROMAN_VALUES[numeral.charAt(i + 1)] ?? 0) ? -value : value;
  }
  return total;
}

const VERSION_KEYWORDS = new Set(['enacted', 'made', 'adopted', 'created']);
const EXTENT_SEGMENT = /^=?(england|wales|scotland|ni)(\+(england|wales|scotland|ni))*$/i;

/**
 * An extent segment as legislation.gov.uk serves it: lowercase (it 404s `NI`),
 * no leading `=` (ignored on documents), each member once, in the order
 * england, wales, scotland, ni that its `dc:identifier` echoes.
 */
function normalizeExtent(segment: string): string {
  const members = new Set(segment.toLowerCase().replace(/^=/, '').split('+'));
  return EXTENTS.filter((m) => members.has(m)).join('+');
}

const DATA_SUFFIX = /^data\.[a-z]+$/i;
const CALENDAR_YEAR = /^\d{4}$/;
/** A monarch (`Geo5`), or the two a demise of the Crown split one session between (`Edw8and1Geo6`). */
const MONARCH = /^[A-Z][A-Za-z]*\d*(?:and\d+[A-Z][A-Za-z]*\d*)?$/;
const SESSION = /^\d[\dA-Za-z-]*$/;
const NUMBER = /^(\d+|[ivxlcdm]+)$/;
const VALUE = /^[0-9A-Za-z][0-9A-Za-z.-]*$/;

/** Strips a legislation.gov.uk origin and `/id`, returning path segments; undefined for a foreign URL. */
function pathSegments(raw: string): string[] | undefined {
  let value = raw.trim();
  const url = /^(?:https?:\/\/)?(?:www\.)?legislation\.gov\.uk(\/[^?#]*)?(?:[?#].*)?$/i.exec(value);
  if (url) value = url[1] ?? '';
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return;
  value = value.replace(/[?#].*$/, '');
  const segments = value.split('/').filter((s) => s.length > 0);
  if (segments[0]?.toLowerCase() === 'id') segments.shift();
  return segments;
}

/**
 * Reads the year (a calendar year, or `{monarch}/{session}` for a regnal one)
 * and number that follow an item path's type, and where the segments below
 * them start.
 */
function readItemPrefix(segments: string[]): {
  index: number;
  number: string | undefined;
  regnal: boolean;
  year: string | undefined;
} {
  let index = 1;
  let year: string | undefined;
  let regnal = false;
  const first = segments[1];
  if (first !== undefined && CALENDAR_YEAR.test(first)) {
    year = first;
    index = 2;
  } else if (first !== undefined && MONARCH.test(first) && SESSION.test(segments[2] ?? '')) {
    year = `${first}/${segments[2]}`;
    regnal = true;
    index = 3;
  }
  const candidate = segments[index];
  const number = year && candidate !== undefined && NUMBER.test(candidate) ? candidate : undefined;
  return { year, number, regnal, index: number === undefined ? index : index + 1 };
}

/**
 * Parses an item path or legislation.gov.uk URI. A partial path (type, or type
 * and year) is returned only when `allowPartial` is set; trailing provision,
 * version, and `welsh` segments are split out. Undefined when the input is not
 * a recognizable item.
 */
export function parseItemInput(
  raw: string,
  { allowPartial = false }: { allowPartial?: boolean } = {},
): ParsedItemInput | undefined {
  const segments = pathSegments(raw)?.filter(
    (s) => s.toLowerCase() !== 'contents' && !DATA_SUFFIX.test(s),
  );
  if (!segments || segments.length === 0) return;
  const type = segments[0]?.toLowerCase() ?? '';
  if (!typeByCode(type)) return;

  const { year, number, regnal, index } = readItemPrefix(segments);
  const full = Boolean(year && number);
  if (!full) {
    if (!allowPartial || index < segments.length) return;
    if (!year && segments.length > 1) return;
  }

  let version: string | undefined;
  let language: 'cy' | undefined;
  /** Kept out of the provision path, which outlines and effects match by `IdURI` (Design Decision 93). */
  let extent: string | undefined;
  const provisionSegments: string[] = [];
  for (const segment of segments.slice(index)) {
    const lower = segment.toLowerCase();
    if (lower === 'welsh') language = 'cy';
    else if (VERSION_KEYWORDS.has(lower) || lower === 'prospective') version = lower;
    else if (DATE_SHAPE.test(segment)) version = segment;
    else if (EXTENT_SEGMENT.test(segment)) extent = normalizeExtent(segment);
    else provisionSegments.push(segment);
  }

  let provision: string | undefined;
  if (provisionSegments.length > 0) {
    provision = validateProvisionPath(provisionSegments);
    if (!provision) return;
  }

  const item: ItemPath = {
    path: [type, year, number].filter(Boolean).join('/'),
    type,
    ...(year ? { year } : {}),
    ...(number ? { number } : {}),
    full,
    regnal,
  };
  return {
    item,
    ...(provision ? { provision } : {}),
    ...(extent ? { extent } : {}),
    ...(version ? { version } : {}),
    ...(language ? { language } : {}),
  };
}

/** The sentence every disclosure of a made date outside its item path's year closes with. */
export const OFF_YEAR_CAVEAT =
  'legislation.gov.uk records some made and enacted dates in the wrong year, in documents as well as listings.';

/**
 * The year in a calendar-year item path when `madeDate`, a calendar date,
 * falls in another year; undefined otherwise. legislation.gov.uk records some
 * made and enacted dates in the wrong year. A regnal path names a session, not
 * a year, and EU-origin legislation is numbered by its Official Journal year,
 * which can follow the year it was adopted, so neither is checked.
 */
export function offYearMadeDate(path: string, madeDate: string | undefined): string | undefined {
  if (!madeDate || !isCalendarDate(madeDate)) return;
  const item = parseItemInput(path)?.item;
  if (!item?.full || item.regnal || !item.year || EU_TYPE_CODES.has(item.type)) return;
  return madeDate.slice(0, 4) === item.year ? undefined : item.year;
}

/**
 * Splits a legislation path (`ukpga/1925/20/section/84`, `wsi/2020/1609/…`,
 * `ukpga/Geo6and1Eliz2/15-16/52/…`) at its own full item prefix: the item, and
 * the segments below it as written, unvalidated. Undefined when the path does
 * not open with a full item path.
 */
export function splitItemPath(path: string): { item: ItemPath; rest: string[] } | undefined {
  const segments = path.split('/');
  const type = segments[0]?.toLowerCase() ?? '';
  if (!typeByCode(type)) return;
  const { year, number, regnal, index } = readItemPrefix(segments);
  if (!year || number === undefined) return;
  return {
    item: { path: `${type}/${year}/${number}`, type, year, number, full: true, regnal },
    rest: segments.slice(index),
  };
}

/** Validates provision path segments; returns the normalized path or undefined. */
function validateProvisionPath(segments: string[]): string | undefined {
  const [head] = segments;
  if (head === undefined) return;
  const keyword = head.toLowerCase();
  if (!PROVISION_KEYWORDS.has(keyword)) return;
  if (STANDALONE_PROVISIONS.has(keyword)) return segments.length === 1 ? keyword : undefined;
  const out: string[] = [];
  let expectValue = false;
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    if (PROVISION_KEYWORDS.has(lower) && !STANDALONE_PROVISIONS.has(lower)) {
      if (expectValue) return;
      out.push(lower);
      expectValue = true;
      continue;
    }
    if (!VALUE.test(segment)) return;
    out.push(segment);
    expectValue = false;
  }
  return expectValue ? undefined : out.join('/');
}

/**
 * Citation shorthand keyword → path keyword. A `Map`, because the key is
 * caller text: an object literal would answer `constructor` from `Object.prototype`.
 * Annex, Appendix and Title are read spelled out only, as legislation.gov.uk
 * writes them.
 */
const SHORTHAND: ReadonlyMap<string, string> = new Map([
  ['s', 'section'],
  ['sec', 'section'],
  ['section', 'section'],
  ['reg', 'regulation'],
  ['regulation', 'regulation'],
  ['art', 'article'],
  ['article', 'article'],
  ['r', 'rule'],
  ['rule', 'rule'],
  ['sch', 'schedule'],
  ['schedule', 'schedule'],
  ['para', 'paragraph'],
  ['paragraph', 'paragraph'],
  ['pt', 'part'],
  ['part', 'part'],
  ['ch', 'chapter'],
  ['chapter', 'chapter'],
  ['annex', 'annex'],
  ['appendix', 'appendix'],
  ['title', 'title'],
]);

/**
 * One shorthand component, read at `lastIndex` (sticky): a keyword, an optional
 * dot, a value, its bracketed sub-levels, and the spaces or commas before the
 * next component (`Sch. 2, para. 3`). A value is digit-led and may be dotted
 * (`45A`, `r. 3.4`, as procedure rules number theirs), one or two capitals then
 * digits and optional capitals (`A6`, `ZA1`, `A1A`), a roman numeral and
 * optional capitals after it (`IV`, `XA`, `VIIA`, `IC`), or a single capital
 * (`Part A`, which legislation.gov.uk serves as `annex/II/part/A`). The
 * capital-led form is tried before the roman one, so `C1` is not read as roman
 * `C`. The letter forms take capitals only: legislation.gov.uk serves
 * `section/A6` and `annex/IA`, not `section/a6` or `annex/Ia`. No numeral is
 * converted: `eur/2016/679` serves `annex/1` and 404s `annex/I`.
 */
const SHORTHAND_PART =
  /\s*([A-Za-z]+)\.?\s*(\d+[A-Za-z]*(?:\.\d+[A-Za-z]*)*|[A-Z]{1,2}\d+[A-Z]*|[IVXLC][A-Z]*|[A-Z](?![A-Za-z]))((?:\s*\(\s*[0-9A-Za-z]+\s*\))*)[\s,]*/y;

const SUB_LEVEL = /\(\s*([0-9A-Za-z]+)\s*\)/g;

/** One shorthand component: its path keyword, then its value and bracketed sub-levels. */
interface Component {
  keyword: string;
  values: string[];
}

/**
 * Reads shorthand components from `start` to the end of `text`; undefined
 * unless every character from `start` parses. `failed` holds the offsets reads
 * of the same text passed through on their way to a failure; a read reaching
 * one fails there, so a search over many start offsets reads each component
 * once.
 */
function readComponents(text: string, start: number, failed: Set<number>): Component[] | undefined {
  const components: Component[] = [];
  const visited: number[] = [];
  let at = start;
  while (at < text.length) {
    visited.push(at);
    SHORTHAND_PART.lastIndex = at;
    const match = failed.has(at) ? null : SHORTHAND_PART.exec(text);
    const keyword = match ? SHORTHAND.get(match[1]?.toLowerCase() ?? '') : undefined;
    if (!match || !keyword) {
      for (const offset of visited) failed.add(offset);
      return;
    }
    const values = [match[2] as string];
    for (const sub of (match[3] ?? '').matchAll(SUB_LEVEL)) values.push(sub[1] as string);
    components.push({ keyword, values });
    at = SHORTHAND_PART.lastIndex;
  }
  return components.length > 0 ? components : undefined;
}

/**
 * Containers whose numbered paragraphs legislation.gov.uk addresses by bare
 * number (`annex/1/1`, `article/28/3`, `regulation/5/2`, `rule/77.3/1`); it
 * keeps `paragraph/N` in an Annex only for unnumbered blocks, and a Schedule's
 * or an Appendix's paragraph keeps the keyword (`schedule/2/paragraph/3`).
 */
const BARE_PARAGRAPHS: ReadonlySet<string> = new Set(['annex', 'article', 'regulation', 'rule']);

/** Provisions numbered through their item, addressed with no division above them (`eur/2016/679/article/15`). */
const NUMBERED_THROUGH: ReadonlySet<string> = new Set(['article', 'regulation', 'rule']);

/** Divisions of an item's body that a provision numbered through the item sits in without their path. */
const BODY_DIVISIONS: ReadonlySet<string> = new Set(['part', 'chapter', 'title', 'section']);

/**
 * Composes components, outermost first, into the path legislation.gov.uk
 * serves them at. Each nests under the one before (`Pt 3 Ch. 2` →
 * `part/3/chapter/2`, `Annex II Pt A` → `annex/II/part/A`), except that a
 * paragraph of an annex, article, regulation or rule is its bare number
 * (`Annex 1 para. 1` → `annex/1/1`), and that an article, regulation or rule,
 * or a UK Act's section (one under a Part, or a Chapter of a Part), drops the
 * body divisions above it (`Pt 3 Ch. 3 s. 45` → `section/45`), which its path
 * leaves out. An EU-origin Section is itself a division, under a Chapter or a
 * Title (`chapter/III/section/4A`), so a section cited under a Chapter not of a
 * Part nests. Nothing is dropped under a Schedule, an Annex or an Appendix: a
 * provision there is not the item's own numbered one, and nesting can only
 * miss where dropping can name another provision (Design Decision 69).
 */
function composePath(components: readonly Component[]): string {
  const path: string[] = [];
  /** The last two keywords on `path`, and whether every keyword on it is a body division. */
  let last: string | undefined;
  let beforeLast: string | undefined;
  let bodyOnly = true;
  for (const { keyword, values } of components) {
    if (keyword === 'paragraph' && last !== undefined && BARE_PARAGRAPHS.has(last)) {
      for (const value of values) path.push(value);
      continue;
    }
    const ukSection =
      keyword === 'section' && (last === 'part' || (last === 'chapter' && beforeLast === 'part'));
    if (bodyOnly && last !== undefined && (NUMBERED_THROUGH.has(keyword) || ukSection)) {
      path.length = 0;
      last = undefined;
    }
    path.push(keyword);
    for (const value of values) path.push(value);
    beforeLast = last;
    last = keyword;
    bodyOnly &&= BODY_DIVISIONS.has(keyword);
  }
  return path.join('/');
}

/**
 * Normalizes a provision input: a path (`section/45/2/f`) or citation
 * shorthand (`s. 45(2)(f)`, `Sch. 2 para. 3(1)`, `Pt 3 Ch. 2`, `Annex 1, para.
 * 1`), composed by `composePath`. Undefined when neither form parses.
 */
export function normalizeProvision(raw: string): string | undefined {
  // The lookbehind starts the trailing match only where a run of slashes starts, keeping it linear.
  const value = raw.trim().replace(/^\/+|(?<!\/)\/+$/g, '');
  if (value.length === 0) return;
  if (value.includes('/')) return validateProvisionPath(value.split('/').filter(Boolean));
  const single = value.toLowerCase();
  if (STANDALONE_PROVISIONS.has(single)) return single;
  const components = readComponents(value, 0, new Set());
  return components && composePath(components);
}

/**
 * Splits a trailing extent member off a normalized provision path
 * (`schedule/7/paragraph/15/ni`), as `parseItemInput` does for a URI: no
 * provision level is named `england`, `wales`, `scotland` or `ni`, so the
 * segment can only be an extent.
 */
export function splitProvisionExtent(path: string): { extent?: string; provision: string } {
  const at = path.lastIndexOf('/');
  const last = path.slice(at + 1);
  if (at === -1 || !EXTENT_SEGMENT.test(last)) return { provision: path };
  return { provision: path.slice(0, at), extent: normalizeExtent(last) };
}

/**
 * Where a provision tail may start: a shorthand keyword, then a value's first
 * characters (a digit, one or two letters and a digit, a word starting with a
 * roman numeral's letter, or a one-letter word). A superset of the values
 * `SHORTHAND_PART` reads; the read from each candidate decides.
 */
const TAIL_START = new RegExp(
  // A roman-led word is matched once, so the scan is linear in its length.
  String.raw`(?:^|[\s,])((?:${[...SHORTHAND.keys()].join('|')})\.?\s*(?:\d|[A-Z]{1,2}\d|[IVXLC][A-Z]*\b|[A-Z]\b))`,
  'gi',
);

// Spaces and commas closing a citation's head; the lookbehind starts a match only where a run starts, keeping it linear.
const TRAILING_SEPARATORS = /(?<![\s,])[\s,]+$/;

/**
 * Finds a provision shorthand tail at the end of a citation: the earliest
 * keyword position from which the rest of the string parses completely.
 * Returns the head (citation without the tail) and the provision path.
 */
export function splitProvisionTail(citation: string): { head: string; provision?: string } {
  const failed = new Set<number>();
  for (const match of citation.matchAll(TAIL_START)) {
    const start = (match.index ?? 0) + match[0].length - (match[1]?.length ?? 0);
    const components = readComponents(citation, start, failed);
    if (components) {
      return {
        head: citation.slice(0, start).replace(TRAILING_SEPARATORS, ''),
        provision: composePath(components),
      };
    }
  }
  return { head: citation.trim() };
}

/**
 * `of` or `to` between the clauses of a leading provision, and an optional
 * `the` after it. The lookbehind starts a match only where a run of spaces
 * starts, keeping the scan linear.
 */
const JOINER = /(?<!\s)\s+(of|to)\s+(?:the\s+)?(?=\S)/gi;

/** Containers drafting cites "to" what holds them (`Schedule 2 to the …`, `Appendix 3 to Annex XVII to …`). */
const CITED_TO: ReadonlySet<string> = new Set(['schedule', 'annex', 'appendix']);

/**
 * Finds a provision written before its citation: clauses of shorthand that
 * each parse completely, joined by `of` and an optional `the` (`section 45 of
 * the Data Protection Act 2018`, `Chapter 2 of Part 3 of the …`), or by `to`
 * after a Schedule, an Annex or an Appendix (`Schedule 2 to the …`, `Appendix
 * 3 to Annex XVII to …`), as drafting writes them. The clauses read up to the
 * first that does not parse, or that a `to` follows without one of those
 * three opening it, so a range (`section 1 to 5 of the …`), a Part "to" an Act
 * and a title holding "of" or "to" stay in the head. The clauses compose
 * outermost first by `composePath` (`paragraph 3 of Part 1 of Schedule 2 to
 * the …` → `schedule/2/part/1/paragraph/3`, `section 45 of Part 3 of the …` →
 * `section/45`). Takes the citation with its whitespace collapsed, as
 * `parseCitation` passes it, and returns the citation after the provision as
 * the head.
 */
export function splitLeadingProvision(citation: string): { head: string; provision?: string } {
  const clauses: Component[][] = [];
  let start = 0;
  for (const joiner of citation.matchAll(JOINER)) {
    const clause = readComponents(citation.slice(start, joiner.index), 0, new Set());
    const opening = clause?.[0]?.keyword ?? '';
    if (!clause || (joiner[1]?.toLowerCase() === 'to' && !CITED_TO.has(opening))) break;
    clauses.push(clause);
    start = (joiner.index ?? 0) + joiner[0].length;
  }
  if (clauses.length === 0) return { head: citation };
  return { head: citation.slice(start), provision: composePath(clauses.reverse().flat()) };
}

/** Maps a version input to the path segment the item's type uses (undefined for current). */
export function versionSegment(version: string, type: string): string | undefined {
  if (version === 'current') return;
  if (VERSION_KEYWORDS.has(version)) return typeByCode(type)?.enactedKeyword ?? 'enacted';
  return version;
}

/** True when a version keyword names the as-enacted text. */
export function isEnactedKeyword(version: string | undefined): boolean {
  return version !== undefined && VERSION_KEYWORDS.has(version);
}

const LABEL_WORDS: Readonly<Record<string, string>> = {
  section: 'Section',
  regulation: 'Regulation',
  article: 'Article',
  rule: 'Rule',
  schedule: 'Schedule',
  paragraph: 'paragraph',
  part: 'Part',
  chapter: 'Chapter',
  crossheading: 'Cross-heading',
};

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** Human label for a provision path (`section/45/2/f` → `Section 45(2)(f)`). */
export function provisionLabel(path: string): string {
  const segments = path.split('/');
  const parts: string[] = [];
  let current = '';
  let values = 0;
  for (const segment of segments) {
    if (PROVISION_KEYWORDS.has(segment)) {
      if (current) parts.push(current);
      current = LABEL_WORDS[segment] ?? capitalize(segment);
      values = 0;
      continue;
    }
    current = values === 0 ? `${current} ${segment}` : `${current}(${segment})`;
    values += 1;
  }
  if (current) parts.push(current);
  return parts.join(' ');
}

/** The provision path of a document URI relative to its item, version and language segments removed. */
export function provisionFromUri(uri: string | undefined, item: string): string | undefined {
  if (!uri) return;
  const parsed = parseItemInput(uri);
  if (!parsed || parsed.item.path !== item) return;
  return parsed.provision;
}
