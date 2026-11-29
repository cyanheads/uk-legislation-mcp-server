/**
 * @fileoverview CLML → Markdown renderer. Structural divisions become
 * headings, numbered provisions become indented numbered lines, amendments
 * wrap their text as `[F1 …]` labelled by their commentary, and annotations
 * are numbered per type in order of first reference, as legislation.gov.uk
 * displays them.
 * @module services/legislation/clml/render
 */

import { ANNOTATION_TYPE_ORDER, ANNOTATION_TYPES } from '../reference-data.js';
import {
  attr,
  child,
  childrenNamed,
  elements,
  findDescendant,
  findDescendants,
  localName,
  textOf,
  toHttps,
  WHITESPACE_RUN,
  type XmlChild,
  type XmlElement,
} from '../xml.js';

/** One annotation (commentary) referenced by the rendered text. */
export interface Annotation {
  citations: { title?: string; uri: string }[];
  label: string;
  text: string;
  type: string;
  type_label: string;
}

/** Rendered Markdown plus the annotations it references. */
export interface RenderResult {
  annotations: Annotation[];
  /** Rendered size in characters: the text plus each annotation's label, type, type label, text, and citation titles and URIs. */
  chars: number;
  /** The text holds a table with merged cells (a colspan or rowspan over 1), rendered as a simple grid. */
  simplifiedTable: boolean;
  text: string;
}

/** One line of a render's body, as `chunkRendered` reads it. */
interface BodyLine {
  /** The header block a chunk starting at this table row opens with: the table's header rows and separator. */
  header?: string;
  /** A chunk may not start here: a blank line, a table's separator or header rows, the row after them, or a row inside a rowspan group. */
  noBreak: boolean;
  /** A line of a table with merged cells. */
  simplified?: boolean;
  text: string;
}

/** A whole render, with the body line by line and the footnote definitions `[^1]`, `[^2]`, … in order, for `chunkRendered`. */
export interface Rendered extends RenderResult {
  footnotes: string[];
  lines: BodyLine[];
}

const HEADING_CONTAINERS = new Set([
  'Part',
  'Chapter',
  'Pblock',
  'PsubBlock',
  'Schedule',
  'EUPart',
  'EUTitle',
  'EUChapter',
  'EUSection',
  'EUSubsection',
  'Division',
  'Group',
  'Appendix',
  'Attachment',
]);

const P_LEVELS = new Set(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7']);

const INLINE = new Set([
  'Addition',
  'Substitution',
  'Repeal',
  'CommentaryRef',
  'FootnoteRef',
  'InlineAmendment',
  'Character',
  'Emphasis',
  'Strong',
  'Underline',
  'SmallCaps',
  'Superior',
  'Inferior',
  'Uppercase',
  'Expanded',
  'Span',
  'Citation',
  'CitationSubRef',
  'Term',
  'Definition',
  'Abbreviation',
  'Acronym',
  'InternalLink',
  'ExternalLink',
  'Proviso',
  'MarginNoteRef',
  'Strike',
]);

const SKIP = new Set([
  'ukm:Metadata',
  'Commentaries',
  'Footnotes',
  'Resources',
  'MarginNotes',
  'Contents',
  'PrimaryPrelims',
  'SecondaryPrelims',
  'EUPrelims',
  'ExplanatoryNotes',
  'EarlierOrders',
]);

/** `<Character Name>` → text. A `Map`, because the key is upstream text. */
const CHARACTERS: ReadonlyMap<string, string> = new Map([
  ['DotPadding', '…'],
  ['EmDash', '—'],
  ['EnDash', '–'],
  ['Minus', '−'],
  ['NonBreakingSpace', ' '],
  ['ThinSpace', ' '],
  ['LinePadding', ' … '],
  ['Ellipsis', '…'],
]);

/**
 * Escapes Markdown/HTML openers in upstream text placed in the rendered body.
 * Backslashes are escaped in the same pass, so upstream text cannot cancel an
 * escape, including the pipe escape a table cell adds.
 */
function escapeBodyText(value: string): string {
  return value.replace(/[\\*`]/g, (c) => `\\${c}`).replace(/<(?=[A-Za-z/!?])/g, '&lt;');
}

interface Line {
  /** The header block of the table this row belongs to (its header rows and separator), when it has header rows. */
  header?: Line[];
  heading?: boolean;
  indent: number;
  /** See `BodyLine.noBreak`. */
  noBreak?: boolean;
  /** See `BodyLine.simplified`. */
  simplified?: boolean;
  text: string;
}

/** The section of a table a row sits in; a row outside `thead`, `tbody` and `tfoot` is a body row. */
type TableSection = 'head' | 'body' | 'foot';

const TABLE_SECTIONS: ReadonlyMap<string, TableSection> = new Map([
  ['thead', 'head'],
  ['tbody', 'body'],
  ['tfoot', 'foot'],
]);

/** One table row, its cells rendered. */
interface TableRow {
  cells: string[];
  /** No rowspan from this row or one above it in its section reaches the next row. */
  closesGroup: boolean;
  /** The row's only text was footnotes now shown as their definitions. */
  emptied: boolean;
  /** Every cell is a `th`. */
  headerCells: boolean;
  /** A cell spans more than one column or row. */
  merged: boolean;
  section: TableSection;
  /** Largest rowspan of its cells. */
  span: number;
}

class Renderer {
  readonly lines: Line[] = [];
  private readonly commentaries = new Map<string, XmlElement>();
  private readonly counters = new Map<string, number>();
  private readonly labels = new Map<string, string>();
  private readonly footnotes = new Map<string, number>();
  private readonly footnoteElements = new Map<string, XmlElement>();
  /** Text of each referenced footnote rendered where it sits (a table cell), for its definition. */
  private readonly footnoteTexts = new Map<string, string>();
  private readonly resources = new Map<string, string>();
  /** The footnotes a `FootnoteRef` in the rendered nodes points at: their text shows as their definition. */
  private readonly referenced: ReadonlySet<string>;
  simplifiedTable = false;

  constructor(root: XmlElement, referenced: ReadonlySet<string>) {
    this.referenced = referenced;
    for (const commentary of childrenNamed(child(root, 'Commentaries'), 'Commentary')) {
      const id = attr(commentary, 'id');
      if (id) this.commentaries.set(id, commentary);
    }
    for (const footnote of findDescendants(root, (el) => el.name === 'Footnote')) {
      const id = attr(footnote, 'id');
      if (id) this.footnoteElements.set(id, footnote);
    }
    for (const resource of childrenNamed(child(root, 'Resources'), 'Resource')) {
      const id = attr(resource, 'id');
      const uri = attr(child(resource, 'ExternalVersion'), 'URI');
      if (id && uri) this.resources.set(id, toHttps(uri));
    }
  }

  /** Assigns (or returns) the display label for a commentary reference. */
  label(ref: string | undefined): string | undefined {
    if (!ref) return;
    const existing = this.labels.get(ref);
    if (existing) return existing;
    const type = attr(this.commentaries.get(ref), 'Type') ?? 'X';
    const n = (this.counters.get(type) ?? 0) + 1;
    this.counters.set(type, n);
    const label = `${type}${n}`;
    this.labels.set(ref, label);
    return label;
  }

  inline(node: XmlChild): string {
    if (typeof node === 'string') return escapeBodyText(node.replace(WHITESPACE_RUN, ' '));
    const inner = () => node.children.map((c) => this.inline(c)).join('');
    switch (node.name) {
      case 'Addition':
      case 'Substitution':
      case 'Repeal': {
        const label = this.label(attr(node, 'CommentaryRef'));
        const content = inner().trim();
        return label ? `[${label}${content ? ` ${content}` : ''}]` : `[${content}]`;
      }
      case 'CommentaryRef': {
        const label = this.label(attr(node, 'Ref'));
        return label ? `[${label}]` : '';
      }
      case 'FootnoteRef': {
        const ref = attr(node, 'Ref');
        if (!ref) return '';
        const n = this.footnotes.get(ref) ?? this.footnotes.size + 1;
        this.footnotes.set(ref, n);
        return `[^${n}]`;
      }
      case 'Footnote': {
        const id = attr(node, 'id');
        if (!id || !this.referenced.has(id)) return inner();
        /** Rendered where it sits, so its labels number in document order, and shown once: as its definition. */
        this.footnoteTexts.set(id, this.footnoteText(node));
        return '';
      }
      case 'InlineAmendment':
        return `“${inner().trim()}”`;
      case 'Character':
        return CHARACTERS.get(attr(node, 'Name') ?? '') ?? '';
      case 'Image':
        return this.image(node);
      case 'Formula':
        return this.formula(node);
      default:
        return inner();
    }
  }

  private image(node: XmlElement): string {
    const uri = this.resources.get(attr(node, 'ResourceRef') ?? '');
    return uri ? `[image](${uri})` : '[image]';
  }

  private formula(node: XmlElement): string {
    const math = findDescendant(node, (el) => localName(el.name) === 'math');
    const alt = attr(math, 'alttext') ?? attr(node, 'AltText');
    return alt ? `[formula: ${escapeBodyText(alt)}]` : '[formula]';
  }

  push(indent: number, text: string, heading = false): void {
    const trimmed = text.replace(WHITESPACE_RUN, ' ').trim();
    if (trimmed.length > 0)
      this.lines.push({ indent, text: trimmed, ...(heading ? { heading } : {}) });
  }

  /**
   * `Match="false"` says only that the element is not valid at the version served: its text
   * window may have ended as well as not yet begun, so only `Status` earns "prospective".
   */
  private statusPrefix(node: XmlElement): string {
    const status = attr(node, 'Status');
    if (status === 'Repealed') return '*(repealed)* ';
    if (status === 'Prospective') return '*(prospective — not in force at this version)* ';
    if (attr(node, 'Match') === 'false') return '*(not in force at this version)* ';
    return '';
  }

  private numberText(pnumber: XmlElement | undefined, level: string): string {
    if (!pnumber) return '';
    const value = this.inline(pnumber).trim();
    if (!value) return '';
    const before = pnumber.attrs.PuncBefore;
    const after = pnumber.attrs.PuncAfter;
    if (level === 'P1') return `**${before ?? ''}${value}${after ?? ''}**`;
    return `${before ?? '('}${value}${after ?? ')'}`;
  }

  /** Renders a block-level node at an indent. */
  block(node: XmlChild, indent: number, depth: number): void {
    if (typeof node === 'string') {
      this.push(indent, this.inline(node));
      return;
    }
    const { name } = node;
    if (SKIP.has(name)) return;
    if (HEADING_CONTAINERS.has(name)) {
      this.container(node, indent, depth);
      return;
    }
    if (P_LEVELS.has(name)) {
      this.provision(node, indent, depth);
      return;
    }
    switch (name) {
      case 'P1group': {
        const title = child(node, 'Title');
        if (title) this.push(indent, `${this.statusPrefix(node)}**${this.inline(title).trim()}**`);
        for (const c of node.children)
          if (typeof c === 'string' || c.name !== 'Title') this.block(c, indent, depth);
        return;
      }
      case 'Text':
        this.push(indent, this.inline(node));
        return;
      case 'Title':
      case 'Number':
      case 'Pnumber':
        this.push(indent, `**${this.inline(node).trim()}**`);
        return;
      case 'UnorderedList':
      case 'OrderedList': {
        let n = 0;
        for (const item of childrenNamed(node, 'ListItem')) {
          n += 1;
          const marker = name === 'OrderedList' ? `${n}.` : '-';
          const start = this.lines.length;
          for (const c of item.children) this.block(c, indent + 1, depth);
          const first = this.lines[start];
          if (first) {
            first.text = `${marker} ${first.text}`;
            first.indent = indent;
          }
        }
        return;
      }
      case 'BlockAmendment': {
        const start = this.lines.length;
        for (const c of node.children) this.block(c, 0, depth + 1);
        for (const line of this.lines.slice(start)) {
          line.text = `> ${'  '.repeat(line.indent)}${line.text}`;
          line.indent = indent;
          delete line.heading;
        }
        return;
      }
      case 'Tabular':
        this.table(node, indent);
        return;
      case 'Figure': {
        const images = findDescendants(node, (el) => el.name === 'Image').map((img) =>
          this.image(img),
        );
        this.push(indent, images.length > 0 ? images.join(' ') : '[image]');
        for (const c of elements(node)) if (c.name !== 'Image') this.block(c, indent, depth);
        return;
      }
      case 'Image':
        this.push(indent, this.image(node));
        return;
      case 'Formula':
        this.push(indent, this.formula(node));
        return;
      default:
        if (INLINE.has(name)) {
          this.push(indent, this.inline(node));
          return;
        }
        for (const c of node.children) this.block(c, indent, depth);
    }
  }

  private container(node: XmlElement, indent: number, depth: number): void {
    const titleBlock = child(node, 'TitleBlock') ?? node;
    const number = child(titleBlock, 'Number') ?? child(node, 'Number');
    const title = child(titleBlock, 'Title') ?? child(node, 'Title');
    const heading = [number, title]
      .filter((x) => x !== undefined)
      .map((x) => this.inline(x).trim())
      .filter(Boolean)
      .join(' — ');
    if (heading)
      this.push(
        indent,
        `${'#'.repeat(Math.min(2 + depth, 6))} ${this.statusPrefix(node)}${heading}`,
        true,
      );
    for (const c of node.children) {
      if (
        typeof c !== 'string' &&
        (c === titleBlock || c === number || c === title || c.name === 'Reference')
      )
        continue;
      this.block(c, indent, depth + 1);
    }
  }

  private provision(node: XmlElement, indent: number, depth: number): void {
    const number = this.numberText(child(node, 'Pnumber'), node.name);
    const prefix = `${this.statusPrefix(node)}${number}`;
    const childIndent = node.name === 'P1' ? indent : indent + 1;
    const start = this.lines.length;
    for (const c of node.children) {
      if (typeof c !== 'string' && c.name === 'Pnumber') continue;
      if (typeof c !== 'string' && /^P\dpara$/.test(c.name)) {
        for (const inner of c.children) {
          this.block(
            inner,
            P_LEVELS.has(typeof inner === 'string' ? '' : inner.name) ? childIndent : indent,
            depth,
          );
        }
        continue;
      }
      this.block(c, indent, depth);
    }
    if (!prefix) return;
    const first = this.lines[start];
    if (first && first.indent === indent && !first.heading) first.text = `${prefix} ${first.text}`;
    else this.lines.splice(start, 0, { indent, text: prefix });
  }

  /** Renders a table row's cells. */
  private row(tr: XmlElement, section: TableSection): TableRow {
    const held = this.footnoteTexts.size;
    const cells = elements(tr).filter((cell) => ['td', 'th'].includes(localName(cell.name)));
    let span = 1;
    let merged = false;
    const texts = cells.map((cell) => {
      // Upstream writes rowspan="1" colspan="1" on every cell; only a span over 1 merges.
      const rowspan = Number(cell.attrs.rowspan ?? 1);
      if (Number(cell.attrs.colspan ?? 1) > 1 || rowspan > 1) merged = true;
      if (rowspan > span) span = rowspan;
      return this.inline(cell).replace(WHITESPACE_RUN, ' ').trim().replace(/\|/g, '\\|');
    });
    if (merged) this.simplifiedTable = true;
    return {
      cells: texts,
      headerCells: cells.length > 0 && cells.every((cell) => localName(cell.name) === 'th'),
      merged,
      emptied: this.footnoteTexts.size > held && texts.every((t) => t === ''),
      closesGroup: true,
      span,
      section,
    };
  }

  /**
   * Renders a table header rows first (its `thead` rows and the `th`-only rows leading its
   * body: CLML puts real column headers in `tbody`), then body rows, then `tfoot` rows, which
   * CLML writes before the body. Cells render in document order, so labels number as
   * legislation.gov.uk shows them. Each line records where a chunk may start (never inside the
   * header block or a rowspan group) and the header block a chunk starting at a row repeats.
   */
  private table(node: XmlElement, indent: number): void {
    const table = findDescendant(node, (el) => localName(el.name) === 'table');
    if (!table) {
      this.push(indent, this.inline(node));
      return;
    }
    const rows: TableRow[] = [];
    const collect = (el: XmlElement, section: TableSection): void => {
      for (const c of elements(el)) {
        const name = localName(c.name);
        if (name === 'tr') rows.push(this.row(c, section));
        collect(c, TABLE_SECTIONS.get(name) ?? section);
      }
    };
    collect(table, 'body');
    /** Rowspan groups, per section in document order: a span never crosses a section. */
    for (const section of TABLE_SECTIONS.values()) {
      const inSection = rows.filter((r) => r.section === section);
      let reach = 0;
      for (const [i, r] of inSection.entries()) {
        reach = Math.max(reach, i + r.span);
        r.closesGroup = reach <= i + 1 || i === inSection.length - 1;
      }
    }
    const kept: TableRow[] = [];
    /** A dropped row that closed a group leaves the row kept before it in its section closing it. */
    const lastKept = new Map<TableSection, TableRow>();
    for (const r of rows) {
      if (!r.emptied) {
        kept.push(r);
        lastKept.set(r.section, r);
      } else if (r.closesGroup) {
        const before = lastKept.get(r.section);
        if (before) before.closesGroup = true;
      }
    }
    const body = kept.filter((r) => r.section === 'body');
    const lead = body.findIndex((r) => !r.headerCells);
    const headerRows = [
      ...kept.filter((r) => r.section === 'head'),
      ...body.slice(0, lead === -1 ? body.length : lead),
    ];
    const ordered = [
      ...headerRows,
      ...body.filter((r) => !headerRows.includes(r)),
      ...kept.filter((r) => r.section === 'foot'),
    ];
    const width = Math.max(0, ...ordered.map((r) => r.cells.length));
    if (width === 0) return;
    const pad = (r: string[]) => `| ${[...r, ...Array(width - r.length).fill('')].join(' | ')} |`;
    const line = (text: string): Line => {
      this.push(indent, text);
      return this.lines.at(-1) as Line;
    };
    const [first, ...rest] = ordered as [TableRow, ...TableRow[]];
    const lines = [line(pad(first.cells)), line(`|${' --- |'.repeat(width)}`)];
    for (const r of rest) lines.push(line(pad(r.cells)));
    const separator = lines[1] as Line;
    separator.noBreak = true;
    if (rows.some((r) => r.merged)) for (const l of lines) l.simplified = true;
    const header = headerRows.length > 0 ? lines.slice(0, headerRows.length + 1) : undefined;
    for (const [i, r] of ordered.entries()) {
      if (i === 0) continue;
      const at = lines[i + 1] as Line;
      /** Header rows stay together and with the first row after them; a group's rows stay together. */
      if (i <= headerRows.length || !(ordered[i - 1] as TableRow).closesGroup) at.noBreak = true;
      if (header && !headerRows.includes(r)) at.header = header;
    }
  }

  /** A footnote's text, as its definition gives it. */
  private footnoteText(footnote: XmlElement): string {
    return elements(footnote)
      .map((c) => this.inline(c))
      .join(' ');
  }

  /** Footnote lines for every footnote referenced so far. */
  footnoteLines(): string[] {
    return [...this.footnotes].map(([ref, n]) => {
      const footnote = this.footnoteElements.get(ref);
      const text = this.footnoteTexts.get(ref) ?? (footnote ? this.footnoteText(footnote) : '');
      return `[^${n}]: ${text.replace(WHITESPACE_RUN, ' ').trim()}`;
    });
  }

  annotations(): Annotation[] {
    const out: Annotation[] = [];
    for (const [ref, label] of this.labels) {
      const commentary = this.commentaries.get(ref);
      if (!commentary) continue;
      const type = attr(commentary, 'Type') ?? 'X';
      const citations = findDescendants(
        commentary,
        (el) => el.name === 'Citation' || el.name === 'CitationSubRef',
      )
        .map((el) => {
          const uri = attr(el, 'URI');
          const title = attr(el, 'Title') ?? textOf(el);
          return uri ? { uri: toHttps(uri), ...(title ? { title } : {}) } : undefined;
        })
        .filter((c) => c !== undefined);
      out.push({
        label,
        type,
        type_label: ANNOTATION_TYPES.get(type) ?? 'Annotation',
        text: childrenNamed(commentary, 'Para')
          .map((para) => textOf(para))
          .filter(Boolean)
          .join('\n'),
        citations,
      });
    }
    const typeRank = (t: string) => {
      const i = (ANNOTATION_TYPE_ORDER as readonly string[]).indexOf(t);
      return i === -1 ? ANNOTATION_TYPE_ORDER.length : i;
    };
    return out.sort(
      (a, b) =>
        typeRank(a.type) - typeRank(b.type) || Number(a.label.slice(1)) - Number(b.label.slice(1)),
    );
  }
}

/** One annotation's share of `chars`: its label, type, type label, text, and citation titles and URIs. */
function annotationChars(a: Annotation): number {
  return (
    a.label.length +
    a.type.length +
    a.type_label.length +
    a.text.length +
    a.citations.reduce((n, c) => n + (c.title?.length ?? 0) + c.uri.length, 0)
  );
}

/** A commentary label where rendered text opens a bracket: `[F1 …]` or `[F1]`. */
const LABEL_REF = /\[([^\s[\]]+)/g;
/** A footnote reference: `[^3]`. */
const FOOTNOTE_REF = /\[\^(\d+)\]/g;

/** The body's output lines: heading lines set off by blank lines, each line indented, and where a chunk may start. */
function layout(lines: Line[]): BodyLine[] {
  const out: BodyLine[] = [];
  const blank = (): BodyLine => ({ text: '', noBreak: true });
  const indented = (line: Line) => `${'  '.repeat(line.indent)}${line.text}`;
  /** Each header block formats once, however many rows repeat it. */
  const headers = new Map<Line[], string>();
  /** A heading stays with the line after it, so no chunk ends on a heading. */
  let afterHeading = false;
  for (const line of lines) {
    const text = indented(line);
    const noBreak = (line.noBreak ?? false) || afterHeading;
    afterHeading = line.heading ?? false;
    if (line.heading) {
      if (out.length > 0 && out.at(-1)?.text !== '') out.push(blank());
      out.push({ text, noBreak }, blank());
      continue;
    }
    let header: string | undefined;
    if (line.header) {
      header = headers.get(line.header) ?? line.header.map(indented).join('\n');
      headers.set(line.header, header);
    }
    out.push({
      text,
      noBreak,
      ...(header ? { header } : {}),
      ...(line.simplified ? { simplified: true } : {}),
    });
  }
  while (out.at(-1)?.text === '') out.pop();
  return out;
}

/** Ids of the footnotes a rendered `FootnoteRef` points at, skipped subtrees excluded as the renderer skips them. */
function footnotesReferenced(nodes: XmlElement[]): Set<string> {
  const out = new Set<string>();
  const walk = (node: XmlElement): void => {
    for (const c of elements(node)) {
      if (SKIP.has(c.name)) continue;
      if (c.name === 'FootnoteRef') {
        const ref = attr(c, 'Ref');
        if (ref) out.add(ref);
      }
      walk(c);
    }
  };
  for (const node of nodes) walk(node);
  return out;
}

/**
 * Renders the given nodes of a parsed CLML document. Commentary labels,
 * footnotes, and annotations are scoped to what these nodes reference.
 */
export function renderNodes(root: XmlElement, nodes: XmlElement[]): Rendered {
  const renderer = new Renderer(root, footnotesReferenced(nodes));
  for (const node of nodes) {
    /** A requested node renders even when its kind is skipped inside a larger render (prelims for `introduction`). */
    if (SKIP.has(node.name)) for (const c of node.children) renderer.block(c, 0, 0);
    else renderer.block(node, 0, 0);
  }
  const footnotes = renderer.footnoteLines();
  const lines = layout(renderer.lines);
  let text = lines.map((l) => l.text).join('\n');
  if (footnotes.length > 0) text = `${text}\n\n${footnotes.join('\n')}`;
  const annotations = renderer.annotations();
  /** Every annotation field both result surfaces carry counts, citation titles and URIs included. */
  const chars = annotations.reduce((sum, a) => sum + annotationChars(a), text.length);
  return { text, annotations, chars, simplifiedTable: renderer.simplifiedTable, lines, footnotes };
}

/** A render served in chunks: where each starts in the body text, and the chunk at each start. */
export interface Chunks {
  /** The chunk starting at `starts[index]`. */
  at(index: number): RenderResult;
  /** Length of the text the starts index: the body, footnote definitions excluded. */
  length: number;
  /** Where each chunk starts in the body text, ascending from 0. */
  starts: number[];
}

/** The annotation labels and footnote numbers a piece of rendered text references. */
interface Refs {
  labels: string[];
  notes: number[];
}

/**
 * Splits a render into chunks of at most `max` characters, measured as `chars`
 * is. A render that fits is one chunk, the whole render. Otherwise chunks are
 * cut greedily from offset 0 of the body text (the text before its footnote
 * definitions), each ending at the last break that fits: a line break no table
 * header block or rowspan group spans, else any line break, else, inside a
 * line too long to fit on its own, after its last whole word that fits (the
 * next chunk starting at the character after it), else at the last character
 * that fits. A chunk that starts at a table row opens with the table's header
 * block, and each carries the definitions of the footnotes and the annotations
 * its text references; the header block and the definitions sit outside the
 * offsets, so the chunks' body slices concatenate to the body exactly.
 */
export function chunkRendered(render: Rendered, max: number): Chunks {
  const { lines, footnotes } = render;
  const lineStart: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStart.push(offset);
    offset += line.text.length + 1;
  }
  const length = Math.max(0, offset - 1);
  if (render.chars <= max || lines.length === 0) {
    return {
      length,
      starts: [0],
      at: () => ({
        text: render.text,
        annotations: render.annotations,
        chars: render.chars,
        simplifiedTable: render.simplifiedTable,
      }),
    };
  }
  const body = render.text.slice(0, length);
  const sizes = new Map(render.annotations.map((a) => [a.label, annotationChars(a)]));
  const refsOf = (piece: string): Refs => ({
    labels: [
      ...new Set(
        [...piece.matchAll(LABEL_REF)].map(([, l]) => l as string).filter((l) => sizes.has(l)),
      ),
    ],
    notes: [
      ...new Set(
        [...piece.matchAll(FOOTNOTE_REF)]
          .map(([, n]) => Number(n))
          .filter((n) => n <= footnotes.length),
      ),
    ],
  });
  const lineRefs = lines.map((l) => refsOf(l.text));
  const noteRefs = footnotes.map((d) => refsOf(d).labels);
  const headerRefs = new Map<string, Refs>();
  const refsOfHeader = (header: string): Refs => {
    const refs = headerRefs.get(header) ?? refsOf(header);
    headerRefs.set(header, refs);
    return refs;
  };

  /** The size of a chunk being built, as an upper bound of its `chars`. */
  class Tally {
    size = 0;
    private readonly labels = new Set<string>();
    private readonly notes = new Set<number>();

    /** What a piece of `len` characters with these references adds. */
    cost(len: number, refs: Refs): number {
      let n = len;
      const fresh = new Set<string>();
      const label = (l: string) => {
        if (!this.labels.has(l) && !fresh.has(l)) {
          fresh.add(l);
          n += sizes.get(l) ?? 0;
        }
      };
      for (const l of refs.labels) label(l);
      /** The blank line before the definitions, then each definition and its line break. */
      let blankLine = this.notes.size === 0;
      for (const note of refs.notes) {
        if (this.notes.has(note)) continue;
        if (blankLine) n += 2;
        blankLine = false;
        n += (footnotes[note - 1] as string).length + 1;
        for (const l of noteRefs[note - 1] as string[]) label(l);
      }
      return n;
    }

    add(len: number, refs: Refs): void {
      this.size += this.cost(len, refs);
      for (const l of refs.labels) this.labels.add(l);
      for (const note of refs.notes) {
        this.notes.add(note);
        for (const l of noteRefs[note - 1] as string[]) this.labels.add(l);
      }
    }
  }

  /** The end of a chunk of whole lines from `pos` in line `li`, or undefined when that line does not fit. */
  const plan = (pos: number, li: number, header: string | undefined): number | undefined => {
    const tally = new Tally();
    if (header !== undefined) tally.add(header.length + 1, refsOfHeader(header));
    let rowBreak: number | undefined;
    let lineBreak: number | undefined;
    for (let j = li; j < lines.length; j += 1) {
      const from = j === li ? pos : (lineStart[j] as number);
      const to = j === lines.length - 1 ? length : (lineStart[j + 1] as number);
      /** References only add size, so a piece longer than the room left never fits. */
      if (tally.size + to - from > max) break;
      const refs = from === lineStart[j] ? (lineRefs[j] as Refs) : refsOf(body.slice(from, to));
      if (tally.size + tally.cost(to - from, refs) > max) break;
      tally.add(to - from, refs);
      if (j === lines.length - 1) return length;
      const next = lines[j + 1] as BodyLine;
      if (!next.noBreak) rowBreak = lineStart[j + 1];
      if (next.text !== '') lineBreak = lineStart[j + 1];
    }
    return rowBreak ?? lineBreak;
  };

  /** The end of a chunk inside line `li` from `pos`: after its last whole word that fits, else its last character that fits. */
  const cut = (pos: number, li: number): number => {
    const tally = new Tally();
    const lineEnd = (lineStart[li] as number) + (lines[li] as BodyLine).text.length;
    const word = /\S+/g;
    word.lastIndex = pos;
    let end = pos;
    for (let m = word.exec(body); m && m.index < lineEnd; m = word.exec(body)) {
      const to = m.index + m[0].length;
      if (tally.size + to - end > max) break;
      const refs = refsOf(body.slice(end, to));
      if (tally.size + tally.cost(to - end, refs) > max) break;
      tally.add(to - end, refs);
      end = to;
    }
    if (end > pos) return end;
    let to = Math.max(pos + 1, Math.min(pos + max, lineEnd));
    for (;;) {
      const piece = body.slice(pos, to);
      const over = tally.cost(piece.length, refsOf(piece)) - max;
      if (over <= 0) return to;
      to = Math.max(pos + 1, to - over);
    }
  };

  const starts: number[] = [];
  /** The line each chunk starts in. */
  const startLines: number[] = [];
  const headed: boolean[] = [];
  let pos = 0;
  let li = 0;
  while (pos < length) {
    const line = lines[li] as BodyLine;
    const header = pos === lineStart[li] ? line.header : undefined;
    let end = header === undefined ? undefined : plan(pos, li, header);
    starts.push(pos);
    startLines.push(li);
    headed.push(end !== undefined);
    end ??= plan(pos, li, undefined) ?? cut(pos, li);
    pos = end;
    while (li + 1 < lines.length && (lineStart[li + 1] as number) <= pos) li += 1;
  }

  return {
    length,
    starts,
    at(index) {
      const start = starts[index] as number;
      const end = starts[index + 1] ?? length;
      const slice = body.slice(start, end);
      const li = startLines[index] as number;
      const header = headed[index] ? (lines[li] as BodyLine).header : undefined;
      const head = header === undefined ? '' : `${header}\n`;
      const notes = [...new Set([...refsOf(head).notes, ...refsOf(slice).notes])].sort(
        (a, b) => a - b,
      );
      let text = `${head}${slice}`;
      if (notes.length > 0) {
        /** One blank line before the definitions, counting the line breaks the slice ends with. */
        const trailing = /\n*$/.exec(slice)?.[0].length ?? 0;
        text = `${text}${'\n'.repeat(Math.max(0, 2 - trailing))}${notes.map((n) => footnotes[n - 1]).join('\n')}`;
      }
      const labels = new Set(refsOf(text).labels);
      const annotations = render.annotations.filter((a) => labels.has(a.label));
      let simplifiedTable = false;
      for (let j = li; j < lines.length && (lineStart[j] as number) < end; j += 1) {
        if ((lines[j] as BodyLine).simplified) simplifiedTable = true;
      }
      return {
        text,
        annotations,
        chars: annotations.reduce((sum, a) => sum + annotationChars(a), text.length),
        simplifiedTable,
      };
    },
  };
}
