/**
 * @fileoverview Citation grammar for `uklaw_lookup_citation` — numbered UK,
 * devolved, and EU-origin citations, legislation.gov.uk URIs, and short
 * titles (with the item's own number when one closes the title, as
 * legislation.gov.uk prints `(c. 42)`, `(S.I. 2018/625)`, a Local Act's
 * `(c. ii)` or a Northern Ireland Act's `(c. 12) (N.I.)` after it), each
 * with an optional provision: a shorthand tail (`s. 45(2)(f)`,
 * `Sch. B1 para. 14`, `Annex XVII, Appendix 3`, its components optionally
 * separated by commas), or a leading provision of clauses joined by "of", or
 * by "to" after a Schedule, an Annex or an Appendix ("Chapter 2 of Part 3 of
 * the …", "paragraph 3 of Schedule 2 to the …", "Appendix 3 to Annex XVII to
 * …"), composed to the path legislation.gov.uk serves — plus the bounded text
 * scan that reads candidates out of a 300 (Multiple Choices) page.
 * @module services/legislation/citations
 */

import {
  parseItemInput,
  romanValue,
  splitLeadingProvision,
  splitProvisionTail,
} from './provision-path.js';
import type { ItemPath } from './types.js';

/** The item's own number written in brackets after a short title. */
export type TitleSuffix =
  /**
   * `(c. 42)`: a chapter number, in the series of the primary legislation the
   * title resolves to. An instrument's commencement number is omitted.
   */
  | { kind: 'chapter'; number: string }
  /**
   * A series citation, `(S.I. 2018/625)`, `(W.S.I. 2026/26)`, `(2014 asp 8)`,
   * a Local Act's chapter, its lower-case roman numeral read as the `ukla`
   * number it spells (`(c. ii)` is 2), or a Northern Ireland Act's chapter
   * marked `(N.I.)`, read in the Northern Ireland Act series of the title's
   * year (`(c. 12) (N.I.)` after a 2008 title is `nia` 12); a year-less number
   * (`(asp 8)`, `(c. ii)`) takes the title's year, else the year of the item
   * the title resolves to.
   */
  | { kind: 'series'; number: string; type: string; year?: number };

/** A citation as the parser read it. */
export type ParsedCitation =
  | { kind: 'numbered'; number: string; provision?: string; type: string; year: number }
  | { item: ItemPath; kind: 'uri'; provision?: string }
  | {
      item: ItemPath;
      kind: 'uri';
      /** A shorthand provision written beside the URI, other than the `provision` the URI carries. */
      otherProvision: string;
      provision: string;
    }
  | { kind: 'title'; provision?: string; suffix?: TitleSuffix; title: string; year?: number }
  /** Not read as a citation; `guidance` says why when the form was read but names no series. */
  | { guidance?: string; kind: 'unparsed' };

const MIN_YEAR = 1267;
const MAX_YEAR = 2100;

function validYear(year: number): boolean {
  return year >= MIN_YEAR && year <= MAX_YEAR;
}

/**
 * The Northern Ireland Act series a chapter marked `(N.I.)` is numbered in,
 * by calendar year: Acts of the Northern Ireland Parliament (`apni`) 1921 to
 * 1972, Acts of the Northern Ireland Assembly (`nia`) from 2000, the years
 * legislation.gov.uk holds items of each. No Act series covers the years
 * between, when Northern Ireland primary legislation was made by Order in
 * Council, apart from the 1974 Measures (`mnia`).
 */
const NI_ACT_SERIES = {
  apni: { from: 1921, to: 1972 },
  nia: { from: 2000, to: MAX_YEAR },
} as const;

/** The Northern Ireland Act series numbering `year`; undefined for a year neither covers. */
function niActType(year: number): 'apni' | 'nia' | undefined {
  if (year >= NI_ACT_SERIES.apni.from && year <= NI_ACT_SERIES.apni.to) return 'apni';
  if (year >= NI_ACT_SERIES.nia.from && year <= NI_ACT_SERIES.nia.to) return 'nia';
  return;
}

/**
 * Why a Northern Ireland chapter `number` of `year`, a year no Northern Ireland
 * Act series covers, names no item, and how to find what it can mean. Between
 * the two series an Order in Council carries its `N.I.` number as an
 * alternative number in a listing of that year, so the listing finds it with
 * no title.
 */
function niYearGuidance(year: number, number: string): string {
  const { apni, nia } = NI_ACT_SERIES;
  const series = `No Northern Ireland Act series covers ${year}: Acts of the Northern Ireland Parliament (apni) run from ${apni.from} to ${apni.to}, and Acts of the Northern Ireland Assembly (nia) from ${nia.from}.`;
  if (year < apni.from) return `${series} Check the year.`;
  const measures = year === 1974;
  return `${series} Between those years Northern Ireland primary legislation was made by Order in Council (nisi), cited as S.I. YYYY/N (N.I. M)${measures ? ', and in 1974 also by Measure of the Northern Ireland Assembly (mnia)' : ''}. An Order lists its N.I. number as an alternative number: call uklaw_search_legislation with types ${measures ? 'nisi and mnia' : 'nisi'}, year ${year} and limit 100, and pick the result whose alternative number is NI ${number}${measures ? ', or the Measure meant' : ''}. Otherwise check the year.`;
}

/** The Northern Ireland marker, `N.I.` or `NI`. */
const NI = String.raw`N\.?\s*I\.?`;
/** A chapter marked as a Northern Ireland Act's, `c. 5 (N.I.)`. */
const NI_MARKED_CHAPTER = String.raw`c\.?\s*(\d+)\s*\(\s*${NI}\s*\)`;

/** A Northern Ireland Act's chapter, `2016 c. 5 (N.I.)`. */
const NI_CHAPTER = new RegExp(String.raw`^(\d{4})\s*${NI_MARKED_CHAPTER}$`, 'i');

/** Two-digit EU years: 50–99 → 19xx, else 20xx. */
function expandYear(raw: string): number {
  const value = Number(raw);
  if (raw.length === 4) return value;
  return value >= 50 ? 1900 + value : 2000 + value;
}

const SERIES = String.raw`(?:\s*\([^)]*\))*`;
const SLASH_OR_NO = String.raw`\s*(?:/|No\.?)\s*`;
/** A Local Act's chapter, `c. ii`: `c` is itself a numeral letter, so a dot or a space follows it. */
const LOCAL_CHAPTER = String.raw`c(?:\.\s*|\s+)([ivxlcdm]+)`;

const ROMAN_STEPS: readonly (readonly [number, string])[] = [
  [1000, 'm'],
  [900, 'cm'],
  [500, 'd'],
  [400, 'cd'],
  [100, 'c'],
  [90, 'xc'],
  [50, 'l'],
  [40, 'xl'],
  [10, 'x'],
  [9, 'ix'],
  [5, 'v'],
  [4, 'iv'],
  [1, 'i'],
];

/**
 * The `ukla` number a Local Act's lower-case roman chapter spells (`xxii` →
 * `22`): legislation.gov.uk numbers Local Acts in arabic in their paths and
 * listings. Undefined for a numeral not in its standard spelling (`iiii`,
 * `ic`), so a misspelt chapter never names some other item. One pass sums the
 * numeral and one re-spells the sum, each linear in the numeral.
 */
function localActNumber(numeral: string): string | undefined {
  const value = romanValue(numeral);
  let spelt = '';
  let rest = value;
  for (const [step, letters] of ROMAN_STEPS) {
    for (; rest >= step; rest -= step) spelt += letters;
  }
  return value > 0 && spelt === numeral ? String(value) : undefined;
}

/** The type code of a devolved Act series as written (`asp`, `anaw`, `asc`, `nawm`): Measures of Senedd Cymru are `mwa`. */
function devolvedType(written: string): string {
  const series = written.toLowerCase();
  return series === 'nawm' ? 'mwa' : series;
}

const NUMBERED: readonly {
  pattern: RegExp;
  build: (m: RegExpExecArray) => { type: string; year: string; number: string } | undefined;
}[] = [
  {
    pattern: /^(\d{4})\s*c\.?\s*(\d+)$/i,
    build: (m) => ({ type: 'ukpga', year: m[1] as string, number: m[2] as string }),
  },
  {
    pattern: new RegExp(String.raw`^(\d{4})\s*${LOCAL_CHAPTER}$`),
    build: (m) => {
      const number = localActNumber(m[2] as string);
      return number ? { type: 'ukla', year: m[1] as string, number } : undefined;
    },
  },
  {
    pattern: NI_CHAPTER,
    build: (m) => {
      const type = niActType(Number(m[1]));
      return type ? { type, year: m[1] as string, number: m[2] as string } : undefined;
    },
  },
  {
    pattern: new RegExp(
      String.raw`^S\.?\s*S\.?\s*I\.?\s*(\d{4})${SLASH_OR_NO}(\d+)${SERIES}$`,
      'i',
    ),
    build: (m) => ({ type: 'ssi', year: m[1] as string, number: m[2] as string }),
  },
  {
    // Welsh SIs from 2026, numbered in their own series (W.S.I. 2026/2), not the UK SI one.
    pattern: new RegExp(
      String.raw`^W\.?\s*S\.?\s*I\.?\s*(\d{4})${SLASH_OR_NO}(\d+)${SERIES}$`,
      'i',
    ),
    build: (m) => ({ type: 'wsi', year: m[1] as string, number: m[2] as string }),
  },
  {
    pattern: new RegExp(String.raw`^S\.?\s*I\.?\s*(\d{4})${SLASH_OR_NO}(\d+)${SERIES}$`, 'i'),
    build: (m) => ({ type: 'uksi', year: m[1] as string, number: m[2] as string }),
  },
  {
    pattern: new RegExp(String.raw`^S\.?\s*R\.?\s*(\d{4})${SLASH_OR_NO}(\d+)${SERIES}$`, 'i'),
    build: (m) => ({ type: 'nisr', year: m[1] as string, number: m[2] as string }),
  },
  {
    pattern: /^(\d{4})\s+(asp|anaw|asc|nawm)\s+(\d+)$/i,
    build: (m) => ({
      type: devolvedType(m[2] as string),
      year: m[1] as string,
      number: m[3] as string,
    }),
  },
  {
    pattern: /^(asp|anaw|asc)\s+(\d{4})\s*\/\s*(\d+)$/i,
    build: (m) => ({
      type: (m[1] as string).toLowerCase(),
      year: m[2] as string,
      number: m[3] as string,
    }),
  },
];

const EU_KINDS: Readonly<Record<string, string>> = {
  regulation: 'eur',
  directive: 'eudr',
  decision: 'eudn',
};

/** The issuing body written before an EU act ("Council Regulation", "Commission Implementing Regulation"). */
const EU_ISSUER = String.raw`(?:(?:European\s+Parliament\s+and\s+(?:of\s+the\s+)?Council|(?:Council|Commission)(?:\s+(?:Implementing|Delegated))?)\s+)?`;

const EU_CITATION = new RegExp(
  String.raw`^${EU_ISSUER}(Regulation|Directive|Decision)\s*(?:\((?:EU|EC|EEC|Euratom)(?:\s*,\s*Euratom)?\))?\s*(No\.?\s*)?(\d{1,4})\/(\d{1,4})(?:\/(?:EC|EEC|EU|Euratom))?$`,
  'i',
);

function parseEu(head: string): { type: string; year: number; number: string } | undefined {
  const m = EU_CITATION.exec(head);
  if (!m) return;
  const type = EU_KINDS[(m[1] as string).toLowerCase()] as string;
  const [a, b] = [m[3] as string, m[4] as string];
  const hasNo = Boolean(m[2]);
  /**
   * Post-2015 numbering is year/number (`2016/679`); earlier numbering is
   * number/year (`No 1535/2003`). `No` marks the older form outright; without
   * it, a four-digit second part in the 1952–2014 range reads as the year.
   */
  const numberFirst =
    hasNo || (/^\d{4}$/.test(b) && Number(b) >= 1952 && Number(b) <= 2014 && !(Number(a) >= 2015));
  const year = expandYear(numberFirst ? b : a);
  const number = String(Number(numberFirst ? a : b));
  return validYear(year) ? { type, year, number } : undefined;
}

/**
 * Short names legislation defines for an item, keyed by `normalizeTitle`:
 * `the UK GDPR` is Regulation (EU) 2016/679 as retained in UK law (Data
 * Protection Act 2018 s. 3(10)). A `Map`, because the key is caller text.
 */
const DEFINED_NAMES: ReadonlyMap<string, { type: string; year: number; number: string }> = new Map([
  ['uk gdpr', { type: 'eur', year: 2016, number: '679' }],
]);

/** A numbered citation through the `NUMBERED` grammar; undefined when none reads it with a valid year. */
function parseNumbered(text: string): { type: string; year: number; number: string } | undefined {
  for (const { pattern, build } of NUMBERED) {
    const m = pattern.exec(text);
    const built = m ? build(m) : undefined;
    if (!built) continue;
    const y = Number(built.year);
    if (validYear(y)) return { type: built.type, year: y, number: String(Number(built.number)) };
  }
  return;
}

/** A chapter number after a title, `(c. 42)`, with any Statutes in Force reference after it (`c. 34, SIF 28:1`). */
const CHAPTER_NUMBER = /^c\.?\s*(\d+)(?:(?:\s*,\s*|\s+)SIF\s*\d+(?::\d+)?)?$/i;

/** A devolved Act or Measure number after a title, its year left to the title (`asp 8`). */
const YEARLESS_ACT = /^(asp|anaw|asc|nawm)\s*(\d+)$/i;

/** A Local Act's chapter after a title, its year left to the title (`c. ii`). */
const YEARLESS_LOCAL_ACT = new RegExp(`^${LOCAL_CHAPTER}$`);

/** A Northern Ireland Act's chapter after a title, its series left to the title's year (`c. 12 (N.I.)`). */
const YEARLESS_NI_CHAPTER = new RegExp(`^${NI_MARKED_CHAPTER}$`, 'i');

/** The marker legislation.gov.uk prints after a Northern Ireland Act's chapter, `(N.I.)`. */
const NI_MARKER = new RegExp(`^${NI}$`, 'i');

/** A title's closing number as read, before a Northern Ireland chapter is given the series of the title's year. */
type ReadNumber = TitleSuffix | { kind: 'niChapter'; number: string };

/**
 * The bracketed group closing `text`, with at most one bracket level inside it
 * (`(S.I. 2017/1098 (W. 278))`): where it opens, and the text inside it.
 * Undefined when `text` does not close on one. One backward pass that stops at
 * the opening bracket, so linear in the text.
 */
function closingGroup(text: string): { inner: string; start: number } | undefined {
  if (!text.endsWith(')')) return;
  let depth = 0;
  for (let at = text.length - 1; at >= 0; at -= 1) {
    const char = text[at];
    if (char === ')') {
      depth += 1;
      if (depth > 2) return;
    } else if (char === '(') {
      depth -= 1;
      if (depth === 0) return { start: at, inner: text.slice(at + 1, -1).trim() };
    }
  }
  return;
}

/**
 * The closing group holding a title's number: a closing `(N.I.)` is read with
 * the group before it, so `(c. 12) (N.I.)` reads as `c. 12 (N.I.)`, as
 * `(c. 12 (N.I.))` does. At most two backward passes, so linear in the text.
 */
function numberGroup(text: string): { inner: string; start: number } | undefined {
  const group = closingGroup(text);
  if (!group || !NI_MARKER.test(group.inner)) return group;
  const prior = closingGroup(text.slice(0, group.start).trimEnd());
  return prior ? { start: prior.start, inner: `${prior.inner} (N.I.)` } : group;
}

/** Reads the number in a title's closing brackets; undefined when they hold no series number. */
function readSuffix(inner: string): ReadNumber | undefined {
  const chapter = CHAPTER_NUMBER.exec(inner);
  if (chapter) return { kind: 'chapter', number: String(Number(chapter[1])) };
  const ni = YEARLESS_NI_CHAPTER.exec(inner);
  if (ni) return { kind: 'niChapter', number: String(Number(ni[1])) };
  const local = YEARLESS_LOCAL_ACT.exec(inner);
  const localNumber = local ? localActNumber(local[1] as string) : undefined;
  if (localNumber) return { kind: 'series', type: 'ukla', number: localNumber };
  const act = YEARLESS_ACT.exec(inner);
  if (act) {
    return { kind: 'series', type: devolvedType(act[1] as string), number: String(Number(act[2])) };
  }
  const numbered = parseNumbered(inner);
  return numbered ? { kind: 'series', ...numbered } : undefined;
}

/**
 * A title's closing number as its suffix, `year` being the title's: a Northern
 * Ireland chapter is the number of the Northern Ireland Act series of that
 * year, a plain chapter when the title has no year, and undefined (left in the
 * title) for a year no series covers, so it never names an item of a guessed
 * type.
 */
function titleSuffix(read: ReadNumber, year: number | undefined): TitleSuffix | undefined {
  if (read.kind !== 'niChapter') return read;
  if (year === undefined) return { kind: 'chapter', number: read.number };
  const type = niActType(year);
  return type ? { kind: 'series', type, number: read.number } : undefined;
}

// Punctuation closing a head or title; the lookbehind starts a match only where a run starts, keeping it linear.
const TRAILING_PUNCTUATION = /(?<![\s,;:.])[\s,;:.]+$/;

/** A four-digit year written as its own word. */
const YEAR = /\b\d{4}\b/g;

/** The last four-digit year written in `text`, when it is a valid year. */
function yearOf(text: string): number | undefined {
  const last = text.match(YEAR)?.at(-1);
  const year = last !== undefined ? Number(last) : undefined;
  return year !== undefined && validYear(year) ? year : undefined;
}

/** The year a parsed short title carries: that of the number written after it when that has one, else the title's. */
export function titleYear(parsed: Extract<ParsedCitation, { kind: 'title' }>): number | undefined {
  const { suffix } = parsed;
  return suffix?.kind === 'series' ? (suffix.year ?? parsed.year) : parsed.year;
}

/**
 * The last legislative form governs: Public Order Act and Order Confirmation
 * Act are Acts, but an Act's Commencement Order is an instrument. Case does
 * not distinguish a commencement number from an Act chapter.
 */
function instrumentTitle(title: string): boolean {
  let depth = 0;
  let instrument = false;
  let lastInstrument = false;
  for (const token of title
    .toLowerCase()
    .match(
      /[()]|\b(?:act|measure|commencement|orders?|regulations?|rules?|directions?|schemes?|instruments?|regs?)\b/g,
    ) ?? []) {
    if (token === '(') depth++;
    else if (token === ')') depth = Math.max(0, depth - 1);
    else {
      lastInstrument = token !== 'act' && token !== 'measure';
      if (!depth || token === 'commencement') instrument = lastInstrument;
    }
  }
  return depth ? lastInstrument : instrument;
}

/** Parses a citation, URI, or short title. */
export function parseCitation(raw: string): ParsedCitation {
  const input = raw.trim().replace(/\s+/g, ' ');
  if (input.length === 0) return { kind: 'unparsed' };

  const leading = splitLeadingProvision(input);
  const { head, provision } = leading.provision ? leading : splitProvisionTail(input);
  const cleanHead = head.replace(TRAILING_PUNCTUATION, '');

  const isUrl = /^(?:https?:\/\/)?(?:www\.)?legislation\.gov\.uk\//i.test(cleanHead);
  if (isUrl || /^[a-z]+\/\S+$/.test(cleanHead)) {
    const parsed = parseItemInput(cleanHead);
    if (parsed?.item.full) {
      const own = parsed.provision;
      if (own && provision && provision !== own) {
        return { kind: 'uri', item: parsed.item, provision: own, otherProvision: provision };
      }
      const path = own ?? provision;
      return { kind: 'uri', item: parsed.item, ...(path ? { provision: path } : {}) };
    }
    if (isUrl) return { kind: 'unparsed' };
  }

  const tail = provision ? { provision } : {};

  const numbered = parseNumbered(cleanHead);
  if (numbered) return { kind: 'numbered', ...numbered, ...tail };
  const eu = parseEu(cleanHead);
  if (eu) return { kind: 'numbered', ...eu, ...tail };
  const defined = DEFINED_NAMES.get(normalizeTitle(cleanHead));
  if (defined) return { kind: 'numbered', ...defined, ...tail };
  /** A Northern Ireland chapter `parseNumbered` left unread: its year has no Northern Ireland Act series. */
  const niChapter = NI_CHAPTER.exec(cleanHead);
  const niYear = Number(niChapter?.[1]);
  if (niChapter && validYear(niYear)) {
    return {
      kind: 'unparsed',
      guidance: niYearGuidance(niYear, String(Number(niChapter[2]))),
    };
  }

  if (!/[A-Za-z]/.test(cleanHead)) return { kind: 'unparsed' };
  const group = numberGroup(cleanHead);
  const read = group ? readSuffix(group.inner) : undefined;
  const before =
    group && read ? cleanHead.slice(0, group.start).replace(TRAILING_PUNCTUATION, '') : '';
  const suffix = read && /[A-Za-z]/.test(before) ? titleSuffix(read, yearOf(before)) : undefined;
  const title = suffix ? before : cleanHead;
  const year = yearOf(title);
  return {
    kind: 'title',
    title,
    ...(year !== undefined ? { year } : {}),
    ...(suffix && !(suffix.kind === 'chapter' && instrumentTitle(title)) ? { suffix } : {}),
    ...tail,
  };
}

const JURISDICTIONS = new Set([
  'england',
  'wales',
  'scotland',
  'northern',
  'ireland',
  'britain',
  'kingdom',
  'cymru',
]);

/**
 * Preserve jurisdictions, numbers and abbreviations. For short words allow
 * omissions and adjacent swaps, but no substitutions (Road vs Roam).
 */
function spellingSlip(a: string, b: string): boolean {
  if (a.length > b.length) return spellingSlip(b, a);
  if (
    a.length < 3 ||
    b.length < 4 ||
    b.length - a.length > 1 ||
    JURISDICTIONS.has(a) ||
    JURISDICTIONS.has(b) ||
    !/^\p{L}+$/u.test(a) ||
    !/^\p{L}+$/u.test(b)
  ) {
    return false;
  }
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  return (
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)) ||
    (a.length >= 6 && i > 0 && i < a.length - 1 && a.slice(i + 1) === b.slice(i + 1))
  );
}

const NI_IN_TITLE = new RegExp(String.raw`\b${NI}\b`, 'gi');

/** Expand citation shorthand only for comparison, preserving the publisher's spelling on the wire. */
function titleWords(normalized: string): string[] {
  return (
    normalized
      .replaceAll(NI_IN_TITLE, 'northern ireland')
      .replaceAll('&', ' and ')
      .replaceAll(/\b(?:no\.?|number) *(?=\d)/g, 'no ')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/**
 * Evidence for a unique number hit after a title miss. Keep every word and
 * numeral in order, allowing a single spelling slip in a longer word. A
 * citation may omit "Act" before the year. Expand a bare (Commencement)
 * only when the title lookup also listed this instrument.
 */
export function corroboratesTitle(wanted: string, listed: string, inChoices: boolean): boolean {
  let actual = normalizeTitle(listed);
  if (actual === wanted) return true;
  if (inChoices && wanted.includes('(commencement)')) {
    actual = actual.replace(/\(commencement no\.? \d+[^()]*\)/, '(commencement)');
  }
  const cited = titleWords(wanted);
  const words = titleWords(actual);
  const year = words.at(-1);
  if (words.at(-2) === 'act' && year && /^\d{4}$/.test(year)) {
    // A printed chapter can corroborate an initialism only with every initial and the same year.
    const initials = wanted.replaceAll('.', '');
    if (/^[a-z]{2,} \d{4}$/.test(initials)) {
      const name = words.slice(0, -1);
      if (
        name.every((word) => /^[a-z]+$/.test(word)) &&
        initials === `${name.map((word) => word[0]).join('')} ${year}`
      )
        return true;
    }
    if (words.length === cited.length + 1) words.splice(-2, 1);
  }
  if (!cited.length || words.length !== cited.length) return false;
  let corrected = false;
  for (const [i, word] of words.entries()) {
    const input = cited[i] as string;
    if (input === word) continue;
    if (corrected || !spellingSlip(input, word)) return false;
    corrected = true;
  }
  return true;
}

/** One candidate from a Multiple Choices (300) page. */
export interface TitleCandidate {
  item: string;
  title: string;
}

/** HTML named references the 300 page uses. A `Map`, because the key is upstream text. */
const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
]);

function decodeHtml(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code =
        ref[1] === 'x' || ref[1] === 'X' ? Number.parseInt(ref.slice(2), 16) : Number(ref.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED_ENTITIES.get(ref.toLowerCase()) ?? whole;
  });
}

/** Maximum choices returned across title, chapter and series lookups. */
export const MAX_CANDIDATES = 20;
/** Longest stretch of the 300 page read, from its `id="content"` marker. */
const CANDIDATE_REGION_CHARS = 200_000;
/** Longest anchor text read as a candidate title; a longer anchor is skipped. */
const MAX_CANDIDATE_TITLE_CHARS = 2_000;

/**
 * Reads candidate items out of a 300 page by a bounded text scan of
 * `<li><a href="…">title</a>` anchors inside `<div id="content">`: the `/id`
 * pages link `/id/{item}`, a document's 300 links `/{item}/{provision}`, and
 * each candidate is the full item path its link parses to. The page is XHTML
 * with a DOCTYPE, so it never reaches the XML parser. The scan is linear in
 * the region: each anchor's title runs to the next `</a>`, the next anchor is
 * sought after it, the first anchor with no `</a>` after it ends the scan, and
 * an anchor text too long to be a title is skipped unread.
 */
export function extractTitleCandidates(html: string, max = MAX_CANDIDATES): TitleCandidate[] {
  const start = html.indexOf('id="content"');
  if (start === -1) return [];
  const footer = html.indexOf('id="footerNav"', start);
  const region = html.slice(
    start,
    Math.min(footer === -1 ? html.length : footer, start + CANDIDATE_REGION_CHARS),
  );
  const out: TitleCandidate[] = [];
  const seen = new Set<string>();
  const anchor = /<li>\s*<a href="(\/[^"#?]+)"[^>]*>/g;
  for (let m = anchor.exec(region); m && out.length < max; m = anchor.exec(region)) {
    const titleStart = anchor.lastIndex;
    const titleEnd = region.indexOf('</a>', titleStart);
    if (titleEnd === -1) break;
    anchor.lastIndex = titleEnd + '</a>'.length;
    if (titleEnd - titleStart > MAX_CANDIDATE_TITLE_CHARS) continue;
    const parsed = parseItemInput(m[1] as string)?.item;
    if (!parsed?.full || seen.has(parsed.path)) continue;
    const item = parsed.path;
    seen.add(item);
    out.push({
      item,
      title: decodeHtml(region.slice(titleStart, titleEnd).replace(/<[^>]*>/g, ''))
        .replace(/\s+/g, ' ')
        .trim(),
    });
  }
  return out;
}

/**
 * Normalizes a title for exact matching: case, a leading "The", trailing status
 * notes. Whitespace is collapsed first and a note's text holds no parenthesis,
 * so the note match is linear in the title, which can come from upstream.
 */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/\s*\((?:repealed|revoked)[^()]*\)\s*$/, '')
    .replace(/^the\s+/, '')
    .trim();
}
