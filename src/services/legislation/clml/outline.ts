/**
 * @fileoverview Outlines: the item-level outline read from a table of contents
 * (top-level Parts, Chapters, Schedules and loose provisions, or every
 * `MatchText` hit), and the outline of an oversized fragment's child
 * provisions with their measured rendered size. Each returns one window of
 * its entries plus the count of all of them.
 * @module services/legislation/clml/outline
 */

import { provisionFromUri, provisionLabel } from '../provision-path.js';
import { attr, child, elements, textOf, WHITESPACE_RUN, type XmlElement } from '../xml.js';
import { provisionHeading } from './provision-heading.js';
import { renderNodes } from './render.js';

/** One outline entry. */
export interface OutlineEntry {
  chars?: number;
  heading?: string;
  label: string;
  level: number;
  matches_text?: boolean;
  provision: string;
  status?: string;
}

/** Table-of-contents containers listed at item level; cross-headings are walked through, not listed. */
const TOC_CONTAINERS = new Set([
  'ContentsPart',
  'ContentsChapter',
  'ContentsSchedule',
  'ContentsEUPart',
  'ContentsEUTitle',
  'ContentsEUChapter',
  'ContentsEUSection',
  'ContentsEUSubsection',
  'ContentsGroup',
  'ContentsAppendix',
  'ContentsDivision',
  'ContentsAttachment',
]);

const TOC_TEXT = new Set(['ContentsTitle', 'ContentsNumber']);

/** The window of an outline to return: at most `max` entries, starting at entry `offset` (0-based). */
export interface OutlineWindow {
  max: number;
  offset: number;
}

/** One window of an outline, plus the count of every entry in it. */
export interface OutlinePage {
  /** The entries inside the window. */
  entries: OutlineEntry[];
  /** Every entry of the outline, inside the window or not. */
  total: number;
}

/** Item-level outline window plus the table of contents' leaf-provision count. */
export interface TocOutline extends OutlinePage {
  /** `ContentsItem` count — leaf provisions. */
  leafCount: number;
}

function tocEntry(node: XmlElement, item: string, level: number): OutlineEntry | undefined {
  const provision = provisionFromUri(attr(node, 'DocumentURI') ?? attr(node, 'IdURI'), item);
  if (!provision) return;
  const heading = textOf(child(node, 'ContentsTitle'));
  const status = attr(node, 'Status');
  return {
    provision,
    label: provisionLabel(provision),
    level,
    ...(heading ? { heading } : {}),
    ...(status ? { status } : {}),
    ...(attr(node, 'MatchText') === 'true' ? { matches_text: true } : {}),
  };
}

/**
 * Builds the item-level outline from `Contents`. Default mode lists containers
 * (Parts, Chapters, Schedules, EU divisions) and provisions outside any listed
 * container; `matchesOnly` lists every entry upstream marked `MatchText`.
 * Returns the entries inside `window` and the count of all of them.
 */
export function tocOutline(
  contents: XmlElement,
  item: string,
  window: OutlineWindow,
  matchesOnly: boolean,
): TocOutline {
  const entries: OutlineEntry[] = [];
  let leafCount = 0;
  let total = 0;
  const walk = (node: XmlElement, level: number): void => {
    for (const el of elements(node)) {
      if (TOC_TEXT.has(el.name)) continue;
      if (el.name === 'ContentsItem') leafCount += 1;
      const listed = matchesOnly
        ? attr(el, 'MatchText') === 'true'
        : TOC_CONTAINERS.has(el.name) || (el.name === 'ContentsItem' && level === 1);
      let nextLevel = level;
      if (listed) {
        const entry = tocEntry(el, item, level);
        if (entry) {
          if (total >= window.offset && entries.length < window.max) entries.push(entry);
          total += 1;
          if (TOC_CONTAINERS.has(el.name) || matchesOnly) nextLevel = level + 1;
        }
      }
      walk(el, nextLevel);
    }
  };
  walk(contents, 1);
  return { entries, leafCount, total };
}

/** A child provision of a fragment, what renders it, and the element it sits in. */
interface ChildProvision {
  container: XmlElement;
  node: XmlElement;
  renderAs: XmlElement;
}

/**
 * The nearest descendants of `target` carrying a `DocumentURI` — the
 * fragment's child provisions. A numbered provision wrapped in its heading
 * group is returned with the group so its heading renders with it. A table is
 * never entered: a provision in one of its cells is part of a row, and
 * legislation.gov.uk can give the paragraphs of different rows one path (REACH
 * Annex XVII table 1 holds `division/5.` twelve times), so the table is read
 * whole, in chunks.
 */
function childProvisions(target: XmlElement): ChildProvision[] {
  const out: ChildProvision[] = [];
  const walk = (node: XmlElement): void => {
    if (node.name === 'Tabular') return;
    for (const el of elements(node)) {
      if (attr(el, 'DocumentURI')) {
        out.push({ node: el, renderAs: el, container: node });
        continue;
      }
      if (el.name === 'P1group') {
        const p1s = elements(el).filter((c) => attr(c, 'DocumentURI'));
        if (p1s.length === 1 && p1s[0]) {
          out.push({ node: p1s[0], renderAs: el, container: el });
          continue;
        }
      }
      walk(el);
    }
  };
  walk(target);
  return out;
}

/** The child provisions of `target` a fragment outline lists: those whose URI names a provision of `item`. */
function listedChildren(target: XmlElement, item: string) {
  return childProvisions(target).flatMap((c) => {
    const provision = provisionFromUri(attr(c.node, 'DocumentURI'), item);
    return provision ? [{ ...c, provision }] : [];
  });
}

/**
 * How much of a fragment's text its outline's child provisions hold: `all` of
 * it, or all of it `but its heading` (the Number, Title, Subtitle, TitleBlock
 * and Reference of the element rendered and of the provision read, and the
 * provision's Pnumber). Undefined when any other text
 * renders outside them, or could: a text run, an element that renders on its
 * own (an image, a table, a commentary or footnote reference, an amendment's
 * brackets), or one whose status the render marks.
 */
export type OutlineCoverage = 'all' | 'all but its heading';

const HEADING_PARTS = new Set(['Number', 'Title', 'Subtitle', 'TitleBlock', 'Reference']);
/** Elements that put text in a render with no text of their own. */
const SELF_RENDERING = new Set([
  'Addition',
  'Substitution',
  'Repeal',
  'CommentaryRef',
  'FootnoteRef',
  'InlineAmendment',
  'Character',
  'Image',
  'Figure',
  'Formula',
  'Tabular',
]);

/**
 * The {@link OutlineCoverage} of `renderAs`, the element a read of `target`
 * renders (`target` itself, or its P1group), by `target`'s listed child
 * provisions.
 */
export function outlineCoverage(
  target: XmlElement,
  renderAs: XmlElement,
  item: string,
): OutlineCoverage | undefined {
  const listed = new Set(listedChildren(target, item).map((c) => c.renderAs));
  const heading = new Set([
    ...elements(renderAs).filter((c) => HEADING_PARTS.has(c.name)),
    ...elements(target).filter((c) => HEADING_PARTS.has(c.name) || c.name === 'Pnumber'),
  ]);
  const blank = (text: string) => text.replace(WHITESPACE_RUN, '') === '';
  let headed = false;
  const outside = (node: XmlElement): boolean =>
    node.children.some((c) => {
      if (typeof c === 'string') return !blank(c);
      if (listed.has(c)) return false;
      if (heading.has(c)) {
        headed ||= c.children.some((h) => typeof h !== 'string' || !blank(h));
        return false;
      }
      return (
        SELF_RENDERING.has(c.name) ||
        attr(c, 'Status') !== undefined ||
        attr(c, 'Match') !== undefined ||
        outside(c)
      );
    });
  if (outside(renderAs)) return;
  return headed ? 'all but its heading' : 'all';
}

/**
 * Outline of an oversized fragment's child provisions. Children whose URI
 * names no provision of `item` are dropped before the window is cut, and only
 * the entries inside it are measured, each by rendering it alone.
 */
export function fragmentOutline(
  root: XmlElement,
  target: XmlElement,
  item: string,
  window: OutlineWindow,
): OutlinePage {
  const listed = listedChildren(target, item);
  const entries = listed
    .slice(window.offset, window.offset + window.max)
    .map(({ container, node, renderAs, provision }) => {
      // The rule a read of the entry uses, so the outline and the read agree.
      const heading = provisionHeading(node, container);
      const status = attr(node, 'Status') ?? attr(renderAs, 'Status');
      return {
        provision,
        label: provisionLabel(provision),
        level: 1,
        ...(heading ? { heading } : {}),
        ...(status ? { status } : {}),
        chars: renderNodes(root, [renderAs]).chars,
      };
    });
  return { entries, total: listed.length };
}
