/**
 * @fileoverview Effect records — one shape for `ukm:UnappliedEffect` (document
 * metadata) and `ukm:Effect` (changes feeds) — plus provision matching at a
 * path-segment boundary below each path's own item prefix (ranges in natural
 * provision order, citation prefixes aside), two-way against a provision and
 * one-way against an element enclosing it, the affecting-item match of a
 * counterpart scanned over the affected side's own feed, and the
 * outstanding-first ordering.
 * @module services/legislation/clml/effects
 */

import { romanValue, splitItemPath } from '../provision-path.js';
import type { EffectRecord, EffectSide, InForceEntry, ItemPath, ProvisionRef } from '../types.js';
import {
  attr,
  boolAttr,
  child,
  childrenNamed,
  elements,
  legislationPath,
  textOf,
  toHttps,
  type XmlElement,
} from '../xml.js';

const SAME_AS_AFFECTED = /^S\+A\+M\+E\+A\+S\+A\+F\+F\+E\+C\+T\+E\+D$/i;

/** One `ukm:Section`, or one `ukm:SectionRange` read as its start (`uri`) and end (`up_to`). */
function provisionRef(el: XmlElement): ProvisionRef | undefined {
  const range = el.name === 'ukm:SectionRange';
  if (!range && el.name !== 'ukm:Section') return;
  const uri = attr(el, 'URI');
  const upTo = range ? attr(el, 'UpTo') : undefined;
  const missing = range
    ? boolAttr(el, 'MissingStart') || boolAttr(el, 'MissingEnd')
    : boolAttr(el, 'Missing');
  return {
    label: textOf(el),
    ...(uri ? { uri: toHttps(uri) } : {}),
    ...(upTo ? { up_to: toHttps(upTo) } : {}),
    ...(missing ? { missing: true } : {}),
  };
}

function sections(node: XmlElement | undefined): ProvisionRef[] {
  if (!node) return [];
  return elements(node)
    .map(provisionRef)
    .filter((ref) => ref !== undefined);
}

function side(effect: XmlElement, name: 'Affected' | 'Affecting'): EffectSide {
  const idUri = attr(effect, `${name}URI`);
  const item = legislationPath(idUri);
  const title = textOf(child(effect, `ukm:${name}Title`));
  const label = attr(effect, `${name}Provisions`);
  return {
    ...(item ? { item } : {}),
    ...(idUri ? { id_uri: toHttps(idUri) } : {}),
    ...(title ? { title } : {}),
    ...(label ? { provisions_label: label } : {}),
    provisions: sections(child(effect, `ukm:${name}Provisions`)),
  };
}

function inForce(effect: XmlElement): InForceEntry[] {
  return childrenNamed(child(effect, 'ukm:InForceDates'), 'ukm:InForce').map((entry) => {
    const date = attr(entry, 'Date');
    const qualification = attr(entry, 'Qualification');
    const prospective = boolAttr(entry, 'Prospective');
    const applied = boolAttr(entry, 'Applied');
    const commencing = attr(entry, 'CommencingURI');
    return {
      ...(date ? { date } : {}),
      ...(qualification ? { qualification } : {}),
      ...(prospective !== undefined ? { prospective } : {}),
      ...(applied !== undefined ? { applied } : {}),
      ...(commencing ? { commencing_uri: toHttps(commencing) } : {}),
    };
  });
}

/**
 * Parses one effect element. An `ukm:UnappliedEffect` is unapplied by
 * definition, so `applied` is `false` whatever its attributes say; a feed
 * `ukm:Effect` reports `applied` only when it carries the attribute. An
 * unreported `Applied` or `RequiresApplied` counts toward `outstanding`: only
 * an explicit applied or no-change-required clears it.
 */
export function parseEffect(effect: XmlElement): EffectRecord {
  const unapplied = effect.name === 'ukm:UnappliedEffect';
  const applied = unapplied ? false : boolAttr(effect, 'Applied');
  const requiresApplied = boolAttr(effect, 'RequiresApplied');
  const welshRequires = boolAttr(effect, 'RequiresWelshApplied');
  const welshApplied = boolAttr(effect, 'WelshApplied');
  const rawExtent = attr(effect, 'AffectingEffectsExtent');
  const notes = attr(effect, 'Notes');
  const modified = attr(effect, 'Modified');
  return {
    effect_id: attr(effect, 'EffectId') ?? attr(effect, 'URI') ?? '',
    type: attr(effect, 'Type') ?? '',
    ...(applied !== undefined ? { applied } : {}),
    ...(requiresApplied !== undefined ? { requires_applied: requiresApplied } : {}),
    outstanding: requiresApplied !== false && applied !== true,
    ...(welshRequires !== undefined ? { welsh_requires_applied: welshRequires } : {}),
    ...(welshApplied !== undefined ? { welsh_applied: welshApplied } : {}),
    affected: side(effect, 'Affected'),
    affecting: side(effect, 'Affecting'),
    commencement_authority: sections(child(effect, 'ukm:CommencementAuthority')),
    savings: sections(child(effect, 'ukm:Savings')),
    in_force: inForce(effect),
    ...(rawExtent
      ? { extent: SAME_AS_AFFECTED.test(rawExtent) ? 'same as affected' : rawExtent }
      : {}),
    ...(notes ? { notes } : {}),
    ...(modified ? { modified } : {}),
  };
}

/**
 * A number with optional letters on either side (lower-cased): `45`, `45a`,
 * `a30`, `za1`, `a1a`. A prefix numbers an insertion before the first
 * provision, so `a30` and `30a` are different provisions.
 */
const NUMBERED = /^([a-z]{0,3})(\d+)([a-z]*)$/;
/** Paragraph letters (a, ma, aa) and roman numerals (i, xviii); longer words name a kind, not a position. */
const ORDINAL_LETTERS = /^(?:[a-z]{1,3}|[ivxlcdm]+)$/;
const ROMAN = /^[ivxlcdm]+$/;

/**
 * Alphabetical, the order insertions keep: (ma) sits between (m) and (n), 45AA
 * between 45A and 45B. A `z` followed by more letters sorts first, as
 * legislation numbers an insertion before the first (45ZA precedes 45A, ZA1
 * precedes A1).
 */
function letterOrder(a: string, b: string): number {
  const x = a.replace(/z(?=[a-z])/g, '`');
  const y = b.replace(/z(?=[a-z])/g, '`');
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Prefixed numbers come first, by prefix in letter order, as the Insolvency Act
 * 1986 lists Schedules ZA1, ZA2, A1, B1, 1 and sections A1 to A55 before 1; then
 * by number, then by suffix.
 */
function compareNumbered(
  [, prefixX = '', numberX, suffixX = '']: RegExpExecArray,
  [, prefixY = '', numberY, suffixY = '']: RegExpExecArray,
): number {
  if (prefixX !== prefixY) {
    if (!prefixX) return 1;
    if (!prefixY) return -1;
    return letterOrder(prefixX, prefixY);
  }
  return Number(numberX) - Number(numberY) || letterOrder(suffixX, suffixY);
}

/** Natural order of two path segments; undefined when they are of different kinds. */
function compareSegments(a: string, b: string, roman: boolean): number | undefined {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  const nx = NUMBERED.exec(x);
  const ny = NUMBERED.exec(y);
  if (nx && ny) return compareNumbered(nx, ny);
  if (!ORDINAL_LETTERS.test(x) || !ORDINAL_LETTERS.test(y)) return;
  if (roman && ROMAN.test(x) && ROMAN.test(y)) return romanValue(x) - romanValue(y);
  return letterOrder(x, y);
}

/**
 * Orders two provision paths by their first differing segment; 0 when one
 * contains the other (equal, ancestor or descendant), undefined when that
 * segment differs in kind.
 */
function comparePaths(a: string[], b: string[], roman: boolean): number | undefined {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i] === b[i]) continue;
    const order = compareSegments(a[i] as string, b[i] as string, roman);
    if (order !== 0) return order;
  }
  return 0;
}

/**
 * True when a path lies within `[from, upTo]` or overlaps either endpoint.
 * Letter segments are tried in letter order and, failing that, by roman value:
 * `ii`–`ix` covers `v` only as numerals, `m`–`o` covers `ma` only as letters.
 */
function withinRef(target: string[], from: string[], upTo: string[]): boolean {
  if (comparePaths(target, from, false) === 0 || comparePaths(target, upTo, false) === 0) {
    return true;
  }
  return [false, true].some((roman) => {
    const low = comparePaths(target, from, roman);
    const high = comparePaths(target, upTo, roman);
    return low !== undefined && high !== undefined && low >= 0 && high <= 0;
  });
}

/** A path's segments below its own item prefix, with that item; the whole path when no item prefix leads it. */
interface Placed {
  item?: ItemPath;
  segments: string[];
}

function place(path: string): Placed {
  const split = splitItemPath(path);
  return split ? { item: split.item, segments: split.rest } : { segments: path.split('/') };
}

/** The last year an Act is numbered by regnal year; from 1963 its calendar path is its only path. */
const LAST_REGNAL_YEAR = 1962;

/**
 * The last year Welsh SIs carry UK SI numbers: from 2026 they are numbered in
 * their own W.S.I. series, so `uksi/2026/2` and `wsi/2026/2` are two instruments.
 */
const LAST_SHARED_WSI_YEAR = 2025;

/**
 * True when `type` is uksi and `other` a series it publishes numbers in, in
 * `year`: NI Orders in Council in every year, Welsh SIs in a calendar year up
 * to 2025 (Design Decision 82).
 */
export function inUkSiSeries(
  type: string,
  other: string,
  year: string | number | undefined,
): boolean {
  return (
    type === 'uksi' &&
    (other === 'nisi' || (other === 'wsi' && Number(year) <= LAST_SHARED_WSI_YEAR))
  );
}

/**
 * True when two item prefixes can name one item, as legislation.gov.uk names
 * an item by several paths: one type and number, a calendar year before 1963
 * against a regnal year (which calendar year a session sat in takes a lookup to
 * know, Design Decision 64); or a UK SI number against the same year and number
 * in the NI Order in Council series, or the Welsh SI series up to 2025, it is
 * also published in (Design Decision 82). Two paths without an item prefix
 * compare whole.
 */
function sameItem(a: ItemPath | undefined, b: ItemPath | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.path === b.path) return true;
  if (a.number !== b.number) return false;
  if (a.type !== b.type) {
    return (
      a.year === b.year &&
      (inUkSiSeries(a.type, b.type, a.year) || inUkSiSeries(b.type, a.type, a.year))
    );
  }
  if (a.regnal === b.regnal) return false;
  return Number(a.regnal ? b.year : a.year) <= LAST_REGNAL_YEAR;
}

/** A provision an effect names: its item, and its start and end below that item's prefix. */
interface Ref {
  from: string[];
  item: ItemPath | undefined;
  upTo: string[];
}

/** The provisions an effect names on one side; empty for a whole-item effect. */
function refsOf(effect: EffectRecord, onSide: 'affected' | 'affecting'): Ref[] {
  return effect[onSide].provisions.flatMap((p) => {
    const start = legislationPath(p.uri ?? p.up_to);
    if (!start) return [];
    const from = place(start);
    const end = legislationPath(p.up_to);
    return [
      { item: from.item, from: from.segments, upTo: end ? place(end).segments : from.segments },
    ];
  });
}

/**
 * True when an effect touches a provision on the given side: a provision it
 * cites equals the provision, descends from it, or is its ancestor, at a
 * path-segment boundary (`section/45` and `section/45/2/f` touch each other,
 * never `section/45A`); a range touches every provision between its endpoints
 * in natural order (`s. 65(2)-(4)` touches `section/65/3`, not `section/65/5`).
 * Each path is compared below its own item prefix, so a URI under a pre-1963
 * Act's regnal path matches the provision of its calendar-year path, and a wsi
 * URI up to 2025 that of the uksi path. A citation's prefix is not a target:
 * "Sch. 10 para. 6(1)(c)" touches `schedule/10` and `schedule/10/paragraph/6`,
 * never `schedule/10/paragraph/1`. An effect that names no provision URI on
 * that side is a whole-item effect and touches every provision.
 */
export function effectTouches(
  effect: EffectRecord,
  onSide: 'affected' | 'affecting',
  provisionPath: string,
): boolean {
  return refsOf(effect, onSide).length === 0 || effectCites(effect, onSide, provisionPath);
}

/** True when `path` lies strictly below `ancestor` at a path-segment boundary. */
function strictlyBelow(path: string[], ancestor: string[]): boolean {
  return path.length > ancestor.length && comparePaths(path, ancestor, false) === 0;
}

/**
 * The provisions an effect names, less any named above another it names: that
 * is the citation's prefix, not its target. Upstream records "Pt. 3 Ch. 3" as
 * `part/3` and `part/3/chapter/3`, and "Sch. 10 para. 6(1)(c)" as `schedule/10`
 * and `schedule/10/paragraph/6/1/c`.
 */
function citedRefs(effect: EffectRecord, onSide: 'affected' | 'affecting'): Ref[] {
  const refs = refsOf(effect, onSide);
  return refs.filter(
    (ref) =>
      !refs.some((other) => sameItem(other.item, ref.item) && strictlyBelow(other.from, ref.from)),
  );
}

/**
 * True when an effect reaches everything inside an enclosing element (a Part,
 * Chapter, cross-heading, EU division, or a section read in part) on the given
 * side: a provision it cites is the element or encloses it, or a range covers
 * it with neither end inside it (`Pt. 2-4` covers `part/3`; `Pt. 3 Ch. 1-5`
 * covers `part/3/chapter/3`, not `part/3`). One-way, unlike
 * {@link effectTouches}: an effect on a sibling inside the element
 * (`part/3/chapter/4`) does not reach the provisions of `part/3/chapter/3`, and
 * "Pt. 3 Ch. 3" reaches nothing of Chapter 2 through its `part/3` prefix. A
 * whole-item effect names no element and is left to {@link effectTouches}.
 */
export function effectEncloses(
  effect: EffectRecord,
  onSide: 'affected' | 'affecting',
  enclosingPath: string,
): boolean {
  const target = place(enclosingPath);
  return citedRefs(effect, onSide).some(
    ({ item, from, upTo }) =>
      sameItem(item, target.item) &&
      !strictlyBelow(from, target.segments) &&
      !strictlyBelow(upTo, target.segments) &&
      withinRef(target.segments, from, upTo),
  );
}

/**
 * {@link effectTouches} less its whole-item case: false for an effect that
 * names no provision URI on the given side, so only an effect citing a
 * provision is attributed to it.
 */
export function effectCites(
  effect: EffectRecord,
  onSide: 'affected' | 'affecting',
  provisionPath: string,
): boolean {
  const target = place(provisionPath);
  return citedRefs(effect, onSide).some(
    ({ item, from, upTo }) => sameItem(item, target.item) && withinRef(target.segments, from, upTo),
  );
}

/**
 * A segment's key under `comparePaths(…, true)`: two segments compare 0 there
 * exactly when their keys are equal. Numbers match by prefix, value and suffix
 * (`45A` and `045a`), roman numerals by value, other ordinal letters by their
 * lower case, and words only as written.
 */
function segmentKey(segment: string): string {
  const x = segment.toLowerCase();
  const n = NUMBERED.exec(x);
  if (n) return `n:${n[1]}:${Number(n[2])}:${n[3]}`;
  if (ORDINAL_LETTERS.test(x)) return ROMAN.test(x) ? `r:${romanValue(x)}` : `o:${x}`;
  return `w:${segment}`;
}

/** The joined keys of a path's segments; a key holds no `/`, so one path's keys prefix another's exactly when the paths nest. */
function pathKey(segments: string[]): string {
  return segments.map(segmentKey).join('/');
}

/** The paths of one item, as {@link effectCites} places them. */
interface ItemPaths {
  item: ItemPath | undefined;
  /** Each path's {@link pathKey}. */
  keys: Set<string>;
  segments: string[][];
  /** `keys`, sorted, for the descendant-prefix search. */
  sorted: string[];
}

/** True when a key in ascending `sorted` starts with `prefix`. */
function hasPrefixed(sorted: string[], prefix: string): boolean {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if ((sorted[mid] as string) < prefix) low = mid + 1;
    else high = mid;
  }
  return sorted[low]?.startsWith(prefix) ?? false;
}

/**
 * Provision paths indexed to answer, for an effect, what
 * `paths.some((p) => effectCites(effect, onSide, p))` answers. A provision an
 * effect cites by itself touches a path exactly when one nests in the other
 * with segments compared as {@link withinRef} compares them, so it is looked
 * up by its own key, its ancestors' keys and a descendant-prefix search: a
 * fixed number of lookups whatever the number of paths. Only a range is tested
 * against each path in turn.
 */
export class CitedPaths {
  private readonly groups: ItemPaths[] = [];
  /** How many paths were indexed. */
  readonly size: number;

  constructor(paths: readonly string[]) {
    this.size = paths.length;
    const byItem = new Map<string, ItemPaths>();
    for (const path of paths) {
      const placed = place(path);
      const key = placed.item?.path ?? '';
      let group = byItem.get(key);
      if (!group) {
        group = { item: placed.item, keys: new Set(), segments: [], sorted: [] };
        byItem.set(key, group);
      }
      group.keys.add(pathKey(placed.segments));
      group.segments.push(placed.segments);
    }
    for (const group of byItem.values()) {
      group.sorted = [...group.keys].sort();
      this.groups.push(group);
    }
  }

  /** True when the effect cites a provision on the given side that one of the paths touches. */
  cites(effect: EffectRecord, onSide: 'affected' | 'affecting'): boolean {
    return citedRefs(effect, onSide).some((ref) =>
      this.groups.some((group) => sameItem(ref.item, group.item) && touchesAny(group, ref)),
    );
  }
}

/** True when a path of `group` lies within `ref` as {@link withinRef} decides. */
function touchesAny(group: ItemPaths, { from, upTo }: Ref): boolean {
  const single = from.length === upTo.length && from.every((s, i) => s === upTo[i]);
  if (!single) return group.segments.some((segments) => withinRef(segments, from, upTo));
  const keys = from.map(segmentKey);
  for (let n = 0; n < keys.length; n += 1) {
    if (group.keys.has(keys.slice(0, n).join('/'))) return true;
  }
  const own = keys.join('/');
  /** A reference naming the item itself (no segments) has every path below it. */
  return group.keys.has(own) || hasPrefixed(group.sorted, own === '' ? '' : `${own}/`);
}

/**
 * True when an effect was made by `item`, or for a partial path by an item
 * under it. A uksi path also matches the NI Order in Council, or the Welsh SI up
 * to 2025, its number is published as, and a partial uksi path every one of its
 * year, as legislation.gov.uk's own affecting filter does (Design Decision 90);
 * a full nisi path, or wsi path up to 2025, matches the uksi path of its
 * number. A calendar-year path does not match the regnal path a pre-1963 Act's
 * effects name.
 */
export function effectMadeBy(effect: EffectRecord, item: ItemPath): boolean {
  const by = effect.affecting.item ? splitItemPath(effect.affecting.item)?.item : undefined;
  if (!by) return false;
  if (item.year !== undefined && by.year !== item.year) return false;
  if (item.number !== undefined && by.number !== item.number) return false;
  return (
    by.type === item.type ||
    inUkSiSeries(item.type, by.type, by.year) ||
    (item.full && inUkSiSeries(by.type, item.type, by.year))
  );
}

function firstInForceDate(effect: EffectRecord): string {
  const dates = effect.in_force.map((e) => e.date).filter((d) => d !== undefined);
  return dates.sort()[0] ?? '9999-12-31';
}

/** Outstanding effects first, then by earliest in-force date (undated last). */
export function sortOutstandingFirst(effects: EffectRecord[]): EffectRecord[] {
  return effects.toSorted((a, b) => {
    if (a.outstanding !== b.outstanding) return a.outstanding ? -1 : 1;
    return firstInForceDate(a).localeCompare(firstInForceDate(b));
  });
}
