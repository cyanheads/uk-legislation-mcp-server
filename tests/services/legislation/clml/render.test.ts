/**
 * @fileoverview Tests for the CLML → Markdown renderer over recorded
 * documents (section 45 of the Data Protection Act 2018, a repealed section, a
 * cross-heading whose text window has ended, a whole Westlaw-contributed
 * instrument) and CLML-schema snippets for the rarer constructs: tables,
 * formulae, figures, characters, status prefixes.
 * @module tests/services/legislation/clml/render.test
 */

import { describe, expect, it } from 'vitest';
import {
  type Annotation,
  chunkRendered,
  type Rendered,
  renderNodes,
} from '@/services/legislation/clml/render.js';
import {
  attr,
  elements,
  findDescendant,
  localName,
  parseXml,
  type XmlElement,
} from '@/services/legislation/xml.js';
import { fixture } from '../../../helpers/upstream.js';

function load(name: string): XmlElement {
  return parseXml(fixture(`clml/${name}`), 'a document');
}

function byId(root: XmlElement, idUri: string): XmlElement {
  const el = findDescendant(root, (e) => attr(e, 'IdURI') === idUri);
  if (!el) throw new Error(`no element ${idUri}`);
  return el;
}

/** Renders a CLML snippet wrapped in a Legislation root, with optional commentaries. */
function render(body: string, extras = '') {
  const root = parseXml(`<Legislation>${body}${extras}</Legislation>`, 'x');
  const first = elements(root)[0] as XmlElement;
  return renderNodes(root, [first]);
}

describe('renderNodes — recorded section 45', () => {
  const root = load('ukpga-2018-12-section-45.xml');
  const p1 = byId(root, 'http://www.legislation.gov.uk/id/ukpga/2018/12/section/45');
  const group = findDescendant(root, (e) => e.name === 'P1group' && e.children.includes(p1));
  const result = renderNodes(root, [group as XmlElement]);
  const lines = result.text.split('\n');

  it('renders the group heading bold and the section number with its commencement label', () => {
    expect(lines[0]).toBe('**Right of access by the data subject**');
    expect(lines[1]).toBe(
      '**[I1]45** (1) A data subject is entitled to obtain from the controller—',
    );
  });

  it('indents each paragraph level', () => {
    expect(lines).toContain(
      '  (a) confirmation as to whether or not personal data concerning him or her is being processed, and',
    );
    expect(lines).toContain('    (i) rectification of personal data (see section 46), and');
    expect(lines).toContain('(2) That information is—');
  });

  it('wraps inserted text with the label of its commentary', () => {
    expect(result.text).toContain(
      "(f) the existence of the data subject's right to lodge a complaint with the Commissioner [F2 (see section 165)] and the contact details of the Commissioner;",
    );
    expect(result.text).toContain('([F3 2A]) [F3 Under subsection (1),');
  });

  it('numbers labels per annotation type in order of first reference and sorts annotations by type', () => {
    const labels = result.annotations.map((a) => a.label);
    expect(labels.slice(0, 9)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9']);
    expect(labels).toContain('I1');
    expect(labels.indexOf('I1')).toBeGreaterThan(labels.indexOf('F9'));
    expect(result.annotations[0]).toMatchObject({
      type: 'F',
      type_label: 'Textual amendment',
      text: expect.stringContaining('S. 45(2)(ea) inserted (19.6.2026)'),
    });
    expect(result.annotations[0]?.citations[0]).toEqual({
      uri: 'https://www.legislation.gov.uk/id/ukpga/2025/18',
      title: 'Data (Use and Access) Act 2025',
    });
  });

  it('measures size as the text plus every annotation field both surfaces carry, citations included', () => {
    const annotationChars = result.annotations.reduce(
      (n, a) =>
        n +
        a.label.length +
        a.type.length +
        a.type_label.length +
        a.text.length +
        a.citations.reduce((c, cite) => c + (cite.title?.length ?? 0) + cite.uri.length, 0),
      0,
    );
    expect(result.annotations.some((a) => a.citations.length > 0)).toBe(true);
    expect(result.chars).toBe(result.text.length + annotationChars);
    expect(result.simplifiedTable).toBe(false);
  });
});

describe('renderNodes — recorded documents', () => {
  it('prefixes a repealed provision', () => {
    const root = load('ukpga-1998-29-section-1.xml');
    const p1 = byId(root, 'http://www.legislation.gov.uk/id/ukpga/1998/29/section/1');
    const group = findDescendant(root, (e) => e.name === 'P1group' && e.children.includes(p1));
    const { text, annotations } = renderNodes(root, [group as XmlElement]);
    expect(text.split('\n')[0]).toBe('*(repealed)* **Basic interpretative provisions.**');
    expect(annotations[0]?.text).toMatch(/^Act repealed/);
  });

  it('marks a superseded cross-heading and its group not in force, never prospective', () => {
    const root = load('ukpga-1989-41-part-XA-crossheading-regulations.xml');
    const pblock = byId(
      root,
      'http://www.legislation.gov.uk/id/ukpga/1989/41/part/XA/crossheading/regulations',
    );
    // The Pblock and its P1group carry Match="false" and RestrictEndDate 2011-04-01, no Status.
    const { text } = renderNodes(root, [pblock]);
    const lines = text.split('\n');
    expect(lines[0]).toBe('## *(not in force at this version)* Regulations');
    expect(lines[2]).toBe(
      '*(not in force at this version)* **Regulations etc. governing child minders and day care providers.**',
    );
    expect(text).not.toContain('prospective');
  });

  it('renders a whole instrument without its prelims, with footnotes and quoted amendments', () => {
    const root = load('uksi-1984-458-made.xml');
    const secondary = elements(root).find((e) => e.name === 'Secondary') as XmlElement;
    const { text } = renderNodes(root, [secondary]);
    expect(text).not.toContain('1984 No. 458');
    expect(text).not.toContain('hereby makes the following regulations');
    expect(text.startsWith('**Citation and commencement**')).toBe(true);
    expect(text).toContain('Regulations 1974[^1]');
    expect(text).toMatch(
      /^\[\^1\]: to which there are amendments not relevant to these regulations\.$/m,
    );
    expect(text).toMatch(/^> - \\`“the determining authority” means/m);
    expect(text).toContain('Tony Newton');
  });

  it('renders the prelims when the introduction itself is requested', () => {
    const root = load('uksi-1984-458-made.xml');
    const prelims = findDescendant(root, (e) => e.name === 'SecondaryPrelims') as XmlElement;
    const { text } = renderNodes(root, [prelims]);
    expect(text).toContain('**1984 No. 458**');
    expect(text).toContain('hereby makes the following regulations.');
  });
});

describe('renderNodes — recorded Annex II of the Cosmetics Regulation', () => {
  /** eur/2009/1223 annex/II: a 1,890-row table whose CLML puts its tfoot (ten footnotes) before its tbody. */
  const root = load('eur-2009-1223-annex-II.xml');
  const annex = byId(root, 'http://www.legislation.gov.uk/id/eur/2009/1223/annex/II');
  const result = renderNodes(root, [annex]);
  const lines = result.text.split('\n');
  const HEADER = [
    '| Reference number | Substance identification | | |',
    '| --- | --- | --- | --- |',
    '| Chemical name/INN | CAS number | EC number | |',
    '| a | b | c | d |',
  ];

  it('numbers the commentaries inside the tfoot footnotes first, in document order', () => {
    expect(result.text).toContain(
      '[F1 From 23 August 2019 cosmetic products containing that substance shall not be placed on the Union market.',
    );
    expect(result.text).toContain('[F2 [X1 From 1 May 2019 cosmetic products');
    expect(result.text).toContain('[F3 From 22 November 2019 hair dye products');
    expect(result.text).toContain(
      '[F4 From 3 September 2021 hair and eyelash dye products containing those substances',
    );
    expect(result.annotations.map((a) => a.label)).toEqual([
      ...Array.from({ length: 17 }, (_, i) => `F${i + 1}`),
      'X1',
      'X2',
    ]);
  });

  it('renders the three header rows and ends the body at reference number 1760, then the ten footnote definitions', () => {
    for (const row of [HEADER[0], HEADER[2], HEADER[3]]) expect(lines).toContain(row);
    const definitions = lines.filter((l) => /^\[\^\d+\]: /.test(l));
    expect(definitions.map((l) => /^\[\^(\d+)\]/.exec(l)?.[1])).toEqual(
      Array.from({ length: 10 }, (_, i) => String(i + 1)),
    );
    expect(lines.at(-definitions.length - 2)).toBe(
      '| [F17 1760] | [F17 Trimethyl borate] | [F17 121-43-7] | [F17 204-468-9] |',
    );
    expect(result.simplifiedTable).toBe(true);
  });

  it('renders the header rows first, then the body, and each tfoot footnote once, as its definition', () => {
    expect(lines.slice(0, 2 + HEADER.length)).toEqual([
      '## ANNEX II — LIST OF SUBSTANCES PROHIBITED IN COSMETIC PRODUCTS',
      '',
      ...HEADER,
    ]);
    expect(lines[2 + HEADER.length]).toBe(
      '| 1 | N-(5-Chlorobenzoxazol-2-yl)acetamide | 35783-57-4 | |',
    );
    expect(result.text.split('Modified INNM-name.')).toHaveLength(2);
    expect(lines).toContain('[^2]: Modified INNM-name.');
    expect(result.text.split('[F1 From 23 August 2019')).toHaveLength(2);
    expect(lines.find((l) => l.includes('[F1 From 23 August 2019'))).toMatch(/^\[\^6\]: /);
  });
});

describe('chunkRendered', () => {
  const CEILING = 40_000;

  /** One annotation's share of `chars`: label, type, type label, text, citation titles and URIs. */
  const annotationSize = (a: Annotation) =>
    a.label.length +
    a.type.length +
    a.type_label.length +
    a.text.length +
    a.citations.reduce((n, c) => n + (c.title?.length ?? 0) + c.uri.length, 0);

  /**
   * Every chunk of `render` at `max`, each checked: within `max` measured as `chars` is,
   * carrying exactly the annotations its text references and a definition for every footnote
   * it references; and the body slices concatenating to the body. Returns each chunk with its
   * body slice and what comes before (`lead`) and after (`tail`) the slice.
   */
  function chunksOf(rendered: Rendered, max: number) {
    const chunks = chunkRendered(rendered, max);
    const body = rendered.text.slice(0, chunks.length);
    const known = new Set(rendered.annotations.map((a) => a.label));
    const out = chunks.starts.map((start, i) => {
      const chunk = chunks.at(i);
      const slice = body.slice(start, chunks.starts[i + 1] ?? chunks.length);
      const at = chunk.text.indexOf(slice);
      expect(at).toBeGreaterThanOrEqual(0);
      const lead = chunk.text.slice(0, at);
      const tail = chunk.text.slice(at + slice.length);
      expect(chunk.chars).toBeLessThanOrEqual(max);
      expect(chunk.chars).toBe(
        chunk.annotations.reduce((n, a) => n + annotationSize(a), chunk.text.length),
      );
      const referenced = new Set(
        [...chunk.text.matchAll(/\[([^\s[\]]+)/g)]
          .map(([, l]) => l)
          .filter((l) => known.has(l as string)),
      );
      expect(new Set(chunk.annotations.map((a) => a.label))).toEqual(referenced);
      const notes = [...new Set([...`${lead}${slice}`.matchAll(/\[\^(\d+)\]/g)].map(([, n]) => n))];
      expect(tail.split('\n').filter(Boolean)).toEqual(
        notes
          .toSorted((a, b) => Number(a) - Number(b))
          .map((n) => rendered.footnotes[Number(n) - 1]),
      );
      return { chunk, slice, lead, tail };
    });
    expect(chunks.starts[0]).toBe(0);
    expect(out.map((c) => c.slice).join('')).toBe(body);
    return { chunks, body, out };
  }

  it('returns a render within the size as one chunk, the whole render', () => {
    const root = load('ukpga-2018-12-section-45.xml');
    const p1 = byId(root, 'http://www.legislation.gov.uk/id/ukpga/2018/12/section/45');
    const rendered = renderNodes(root, [p1]);
    for (const max of [rendered.chars, CEILING]) {
      const chunks = chunkRendered(rendered, max);
      expect(chunks.starts).toEqual([0]);
      expect(chunks.at(0)).toEqual({
        text: rendered.text,
        annotations: rendered.annotations,
        chars: rendered.chars,
        simplifiedTable: false,
      });
    }
    expect(chunkRendered(rendered, rendered.chars - 1).starts.length).toBeGreaterThan(1);
  });

  it('flags as simplified only the chunks holding a line of a table with merged cells', () => {
    /** Paragraphs, a merged-cell table, more paragraphs, a plain table: about 1,000 characters each. */
    const paragraphs = (from: number) =>
      Array.from(
        { length: 10 },
        (_, i) => `<P><Text>Paragraph ${from + i} ${'z'.repeat(90)}</Text></P>`,
      ).join('');
    const rows = (n: number, tag: string) =>
      Array.from(
        { length: n },
        (_, i) => `<tr><td>${tag} ${i} ${'q'.repeat(80)}</td><td>v</td></tr>`,
      ).join('');
    const rendered = render(
      `<Schedule>${paragraphs(0)}<Tabular><table><tr><th colspan="2">Merged</th></tr>${rows(10, 'm')}</table></Tabular>${paragraphs(10)}<Tabular><table><tr><th>Plain</th><th>x</th></tr>${rows(10, 'p')}</table></Tabular></Schedule>`,
    );
    expect(rendered.simplifiedTable).toBe(true);
    const { out } = chunksOf(rendered, 1_000);
    expect(out.length).toBeGreaterThan(3);
    for (const { chunk, slice } of out) {
      /** A chunk holds the merged table exactly when its body slice carries one of that table's lines. */
      expect(chunk.simplifiedTable).toBe(/\| (?:Merged|m \d+ q+) \|/.test(slice));
    }
    expect(out.some(({ chunk }) => chunk.simplifiedTable)).toBe(true);
    expect(out.some(({ chunk }) => !chunk.simplifiedTable)).toBe(true);
    /** The plain table alone never flags a chunk. */
    expect(out.some(({ chunk, slice }) => !chunk.simplifiedTable && slice.includes('| p '))).toBe(
      true,
    );
  });

  describe('recorded Annex II of the Cosmetics Regulation', () => {
    const root = load('eur-2009-1223-annex-II.xml');
    const annex = byId(root, 'http://www.legislation.gov.uk/id/eur/2009/1223/annex/II');
    const rendered = renderNodes(root, [annex]);
    const { chunks, body, out } = chunksOf(rendered, CEILING);
    const HEADER =
      '| Reference number | Substance identification | | |\n| --- | --- | --- | --- |\n| Chemical name/INN | CAS number | EC number | |\n| a | b | c | d |\n';

    it('splits the 213,952-character body into six chunks, each starting at a line', () => {
      expect(chunks.length).toBe(213_952);
      expect(chunks.starts).toHaveLength(6);
      for (const start of chunks.starts.slice(1)) expect(body[start - 1]).toBe('\n');
    });

    it('opens the first chunk with the annex heading and the header rows, and every later one with the header rows', () => {
      expect(out[0]?.lead).toBe('');
      expect(
        out[0]?.slice.startsWith(
          `## ANNEX II — LIST OF SUBSTANCES PROHIBITED IN COSMETIC PRODUCTS\n\n${HEADER}`,
        ),
      ).toBe(true);
      for (const { lead } of out.slice(1)) expect(lead).toBe(HEADER);
    });

    it('ends every chunk on a row boundary no rowspan crosses', () => {
      /** Which body rows start a rowspan group, read from the CLML: the rows after the three header rows. */
      const tbody = findDescendant(annex, (e) => localName(e.name) === 'tbody') as XmlElement;
      const rows = elements(tbody)
        .filter((e) => localName(e.name) === 'tr')
        .slice(3);
      const starts: boolean[] = [];
      let reach = 0;
      for (const [i, tr] of rows.entries()) {
        starts.push(i >= reach);
        for (const cell of elements(tr))
          reach = Math.max(reach, i + Number(cell.attrs.rowspan ?? 1));
      }
      expect(starts.filter((s) => !s).length).toBeGreaterThan(100);
      /** Body rows rendered before each later chunk's start: the table's lines after its four header lines. */
      const top = body.indexOf(HEADER) + HEADER.length;
      for (const start of chunks.starts.slice(1)) {
        const before = body.slice(top, start).split('\n').filter(Boolean).length;
        expect(starts[before]).toBe(true);
        expect(body.slice(start).split('\n')[0]).toMatch(/^\| (\[F\d+ )?\d+\]? \|/);
      }
    });

    it('carries the definition of every footnote a chunk references and none other, outside the offsets', () => {
      const tails = out.map((c) => c.tail);
      expect(tails.filter((t) => t !== '')).not.toHaveLength(0);
      for (const { tail } of out) if (tail !== '') expect(tail).toMatch(/^\n{1,2}\[\^\d+\]: /);
      /** Each of the ten definitions sits with the chunk holding its first reference, at least. */
      const all = tails.join('\n');
      for (const definition of rendered.footnotes) expect(all).toContain(definition);
    });
  });

  it('splits a recorded leaf with no table at line breaks, never right after a heading', () => {
    const root = load('eur-2006-1907-introduction.xml');
    const intro = byId(root, 'http://www.legislation.gov.uk/id/eur/2006/1907/introduction');
    const rendered = renderNodes(root, [intro]);
    expect(rendered.chars).toBe(69_875);
    const { chunks, body, out } = chunksOf(rendered, CEILING);
    expect(chunks.starts).toHaveLength(2);
    for (const { lead } of out) expect(lead).toBe('');
    for (const start of chunks.starts.slice(1)) {
      expect(body[start - 1]).toBe('\n');
      const ended = body.slice(0, start).trimEnd().split('\n').at(-1);
      expect(ended?.startsWith('#')).toBe(false);
    }
  });

  it('cuts a line longer than the size after its last whole word that fits, the next chunk starting at the character after it', () => {
    const rendered = render(`<P><Text>${'word '.repeat(700)}</Text><Text>after</Text></P>`);
    const { chunks, out } = chunksOf(rendered, 1_000);
    expect(chunks.starts.slice(0, 3)).toEqual([0, 999, 1999]);
    expect(out[0]?.slice).toMatch(/^(word ){199}word$/);
    expect(out[1]?.slice).toMatch(/^( word){200}$/);
    expect(out.at(-1)?.slice.endsWith(' word\nafter')).toBe(true);
  });

  it('cuts a word longer than the size at the last character that fits', () => {
    const rendered = render(`<P><Text>${'x'.repeat(2_500)}</Text></P>`);
    const { chunks, out } = chunksOf(rendered, 1_000);
    expect(chunks.starts).toEqual([0, 1_000, 2_000]);
    expect(out.map((c) => c.slice.length)).toEqual([1_000, 1_000, 500]);
  });

  /**
   * A table of `rows` rows, each `| <ref> | y…y <i> |` (80 `y`s, about 90 characters a line),
   * under one header row; rows `from` to `from + spanned - 1` are one rowspan group, whose
   * first row's reference cell reads `group` and whose later rows have no reference cell.
   */
  function spannedTable(rows: number, from: number, spanned: number): Rendered {
    const tr = (i: number) =>
      `<tr>${i === from ? `<td rowspan="${spanned}">group</td>` : i > from && i < from + spanned ? '' : `<td>${i}</td>`}<td>${'y'.repeat(80)} ${i}</td></tr>`;
    return render(
      `<Tabular><table><thead><tr><th>Ref</th><th>Text</th></tr></thead><tbody>${Array.from({ length: rows }, (_, i) => tr(i)).join('')}</tbody></table></Tabular>`,
    );
  }
  const SPAN_HEADER = '| Ref | Text |\n| --- | --- |\n';

  it('keeps a rowspan group whole, starting the next chunk at its first row with the header rows', () => {
    /** Rows 15–29 are one group: a greedy cut at 2,000 characters lands inside it, about row 21. */
    const rendered = spannedTable(60, 15, 15);
    const { chunks, body, out } = chunksOf(rendered, 2_000);
    expect(chunks.starts.length).toBeGreaterThan(2);
    expect(body.slice(chunks.starts[1]).split('\n')[0]).toMatch(/^\| group \| y{80} 15 \|$/);
    /** No chunk starts on a row inside the group: every start's row has its own reference cell. */
    for (const start of chunks.starts.slice(1)) {
      expect(body.slice(start).split('\n')[0]).toMatch(/^\| (group|\d+) \| y{80} \d+ \|$/);
    }
    for (const { lead } of out.slice(1)) expect(lead).toBe(SPAN_HEADER);
  });

  it('breaks inside a rowspan group too large for one chunk at any line break', () => {
    const rendered = spannedTable(60, 0, 60);
    const { chunks, body, out } = chunksOf(rendered, 2_000);
    expect(chunks.starts.length).toBeGreaterThan(2);
    /** Rows after the group's first carry no reference cell: the group's span covers them. */
    for (const start of chunks.starts.slice(1)) {
      expect(body[start - 1]).toBe('\n');
      expect(body.slice(start).split('\n')[0]).toMatch(/^\| y{80} \d+ \| \|$/);
    }
    for (const { lead } of out.slice(1)) expect(lead).toBe(SPAN_HEADER);
  });

  it('repeats no header for a table without header rows, and drops one that cannot fit with a row', () => {
    const plain = render(
      `<Tabular><table>${Array.from({ length: 60 }, (_, i) => `<tr><td>row ${i}</td><td>${'z'.repeat(60)}</td></tr>`).join('')}</table></Tabular>`,
    );
    const plainChunks = chunksOf(plain, 1_000).out;
    expect(plainChunks.length).toBeGreaterThan(1);
    for (const { lead } of plainChunks) expect(lead).toBe('');
    const wide = render(
      `<Tabular><table><thead><tr><th>${'h'.repeat(700)}</th></tr></thead><tbody>${Array.from({ length: 6 }, (_, i) => `<tr><td>${'r'.repeat(400)} ${i}</td></tr>`).join('')}</tbody></table></Tabular>`,
    );
    const { out } = chunksOf(wide, 1_000);
    expect(out.length).toBeGreaterThan(1);
    expect(out.slice(1).every((c) => c.lead === '')).toBe(true);
  });

  it('carries each chunk’s own annotations and footnote definitions, counted toward its size', () => {
    const commentaries = `<Commentaries>${Array.from({ length: 30 }, (_, i) => `<Commentary id="c${i}" Type="F"><Para><Text>Entry ${i} substituted by ${'s'.repeat(60)}.</Text></Para></Commentary>`).join('')}</Commentaries>`;
    const footnotes = `<Footnotes>${Array.from({ length: 30 }, (_, i) => `<Footnote id="f${i}"><FootnoteText><Para><Text>Note ${i} ${'n'.repeat(50)}.</Text></Para></FootnoteText></Footnote>`).join('')}</Footnotes>`;
    const rendered = render(
      `<P>${Array.from({ length: 30 }, (_, i) => `<Text><Substitution CommentaryRef="c${i}">Text ${i}</Substitution> ${'t'.repeat(100)}<FootnoteRef Ref="f${i}"/></Text>`).join('')}</P>`,
      `${commentaries}${footnotes}`,
    );
    const { out } = chunksOf(rendered, 1_200);
    expect(out.length).toBeGreaterThan(4);
    expect(out.every((c) => c.chunk.annotations.length > 0 && c.tail !== '')).toBe(true);
  });

  /**
   * The work of a whole walk (`chunkRendered`, then every chunk), counted rather than timed so
   * it is the same on every machine and runtime: the characters its regular expressions scan
   * (each `exec`, which `matchAll` also calls, from where it starts to the end of its match, or
   * of the string when it finds none) per character of text, and its reads of the render's lines
   * per line and chunk.
   */
  function walkWork(
    rendered: Rendered,
    size: number,
  ): { chunks: number; read: number; scan: number } {
    let reads = 0;
    const lines = new Proxy(rendered.lines, {
      get(target, key, receiver) {
        if (typeof key === 'string' && key !== '' && Number.isInteger(Number(key))) reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    const exec = RegExp.prototype.exec;
    let scanned = 0;
    RegExp.prototype.exec = function (this: RegExp, value: string) {
      const from = this.global || this.sticky ? this.lastIndex : 0;
      const match = exec.call(this, value);
      scanned += (match ? match.index + match[0].length : value.length) - from;
      return match;
    };
    let chunks = 0;
    try {
      const walk = chunkRendered({ ...rendered, lines }, size);
      chunks = walk.starts.length;
      for (let i = 0; i < chunks; i += 1) walk.at(i);
    } finally {
      RegExp.prototype.exec = exec;
    }
    return {
      chunks,
      scan: scanned / rendered.text.length,
      read: reads / (rendered.lines.length + chunks),
    };
  }

  /**
   * Walks at doubling sizes and fails when either rate grows with the text: linear work holds
   * both flat, while work repeated per chunk over the text before it, or over every line,
   * multiplies one of them. The chunk size splits even the 5,000-character baseline, so every
   * size measures real chunking rather than the one-chunk shortcut.
   */
  function assertLinear(build: (chars: number) => Rendered): void {
    const SIZE = 1_000;
    const base = walkWork(build(5_000), SIZE);
    expect(base.chunks).toBeGreaterThan(4);
    for (let chars = 10_000; chars <= 320_000; chars *= 2) {
      const { scan, read } = walkWork(build(chars), SIZE);
      expect(scan).toBeLessThan(2 * base.scan);
      expect(read).toBeLessThan(2 * base.read);
    }
  }

  it('chunks in linear work: one long line ending in a line break', () => {
    assertLinear((chars) =>
      render(`<P><Text>${'word '.repeat(chars / 5)}</Text><Text>end</Text></P>`),
    );
  });

  it('chunks in linear work: line breaks throughout, with annotations and footnotes', () => {
    assertLinear((chars) => {
      const n = Math.ceil(chars / 85);
      return render(
        `<P>${Array.from({ length: n }, (_, i) => `<Text>${i % 7 === 0 ? `<Addition CommentaryRef="c${i % 50}">amended</Addition>` : 'plain'} ${'w'.repeat(80)}${i % 11 === 0 ? `<FootnoteRef Ref="f${i % 40}"/>` : ''}</Text>`).join('')}</P>`,
        `<Commentaries>${Array.from({ length: 50 }, (_, i) => `<Commentary id="c${i}" Type="F"><Para><Text>Note ${i}.</Text></Para></Commentary>`).join('')}</Commentaries><Footnotes>${Array.from({ length: 40 }, (_, i) => `<Footnote id="f${i}"><FootnoteText><Para><Text>Footnote ${i}.</Text></Para></FootnoteText></Footnote>`).join('')}</Footnotes>`,
      );
    });
  });
});

describe('renderNodes — CLML constructs', () => {
  it('turns divisions into headings nested by depth', () => {
    const { text } = render(
      '<Part><Number>PART 3</Number><Title>Law enforcement processing</Title>' +
        '<Chapter><Number>CHAPTER 1</Number><Title>Scope</Title>' +
        '<Pblock><Title>Scope</Title><P1group><Title>Processing</Title><P1><Pnumber>29</Pnumber><P1para><Text>This Part applies.</Text></P1para></P1></P1group></Pblock>' +
        '</Chapter></Part>',
    );
    expect(text).toBe(
      [
        '## PART 3 — Law enforcement processing',
        '',
        '### CHAPTER 1 — Scope',
        '',
        '#### Scope',
        '',
        '**Processing**',
        '**29** This Part applies.',
      ].join('\n'),
    );
  });

  it('marks a prospective provision prospective and any other non-matching one not in force', () => {
    expect(
      render(
        '<P1 Status="Prospective"><Pnumber>9</Pnumber><P1para><Text>Later.</Text></P1para></P1>',
      ).text,
    ).toBe('*(prospective — not in force at this version)* **9** Later.');
    for (const attrs of [
      'Match="false"',
      'Match="false" RestrictEndDate="2011-04-01"',
      'Match="false" RestrictStartDate="2025-02-27"',
      'Status="Discarded" Match="false"',
    ]) {
      expect(
        render(`<P1 ${attrs}><Pnumber>9</Pnumber><P1para><Text>X.</Text></P1para></P1>`).text,
      ).toBe('*(not in force at this version)* **9** X.');
    }
  });

  it('labels a prospective or repealed division, group, and provision at each prefix site', () => {
    const { text } = render(
      '<Part Status="Prospective" Match="false"><Number>PART 2</Number><Title>Later</Title><P1group Status="Repealed" Match="false"><Title>Gone</Title><P1 Status="Prospective" Match="false"><Pnumber>3</Pnumber><P1para><Text>Not yet.</Text></P1para></P1></P1group><P1group><Title>Kept</Title><P1 Status="Repealed" Match="false"><Pnumber>4</Pnumber><P1para><Text>. . .</Text></P1para></P1></P1group></Part>',
    );
    expect(text).toBe(
      [
        '## *(prospective — not in force at this version)* PART 2 — Later',
        '',
        '*(repealed)* **Gone**',
        '*(prospective — not in force at this version)* **3** Not yet.',
        '**Kept**',
        '*(repealed)* **4** . . .',
      ].join('\n'),
    );
  });

  it('honours number punctuation and indents sub-paragraphs', () => {
    const { text } = render(
      '<P1><Pnumber PuncBefore="" PuncAfter=".">4</Pnumber><P1para><Text>Lead—</Text>' +
        '<P2><Pnumber PuncBefore="[" PuncAfter="]">1</Pnumber><P2para><Text>one</Text></P2para></P2></P1para></P1>',
    );
    expect(text).toBe('**4.** Lead—\n[1] one');
  });

  it('renders ordered and unordered lists', () => {
    const { text } = render(
      '<P><OrderedList><ListItem><Para><Text>first</Text></Para></ListItem><ListItem><Para><Text>second</Text></Para></ListItem></OrderedList>' +
        '<UnorderedList><ListItem><Para><Text>dot</Text></Para></ListItem></UnorderedList></P>',
    );
    expect(text).toBe('1. first\n2. second\n- dot');
  });

  it('quotes block and inline amendments', () => {
    const { text } = render(
      '<P><Text>substitute—</Text><BlockAmendment><P1group><Title>New</Title><P1><Pnumber>5</Pnumber><P1para><Text>Text.</Text></P1para></P1></P1group></BlockAmendment>' +
        '<Text>for <InlineAmendment>old words</InlineAmendment> substitute</Text></P>',
    );
    expect(text).toBe('substitute—\n> **New**\n> **5** Text.\nfor “old words” substitute');
  });

  it('labels amendments and bare references by commentary type', () => {
    const commentaries =
      '<Commentaries><Commentary id="c1" Type="F"><Para><Text>Words substituted by <Citation URI="http://www.legislation.gov.uk/id/ukpga/2025/18">2025 c. 18</Citation></Text></Para></Commentary>' +
      '<Commentary id="c2" Type="C"><Para><Text>Modified.</Text></Para><Para><Text>Second para.</Text></Para></Commentary></Commentaries>';
    const result = render(
      '<P><Text><Substitution CommentaryRef="c1">new</Substitution> and <Repeal CommentaryRef="c1">gone</Repeal><CommentaryRef Ref="c2"/> <Addition>unlabelled</Addition> <CommentaryRef Ref="missing"/></Text></P>',
      commentaries,
    );
    expect(result.text).toBe('[F1 new] and [F1 gone][C1] [unlabelled] [X1]');
    expect(result.annotations).toEqual([
      {
        label: 'F1',
        type: 'F',
        type_label: 'Textual amendment',
        text: 'Words substituted by 2025 c. 18',
        citations: [
          { uri: 'https://www.legislation.gov.uk/id/ukpga/2025/18', title: '2025 c. 18' },
        ],
      },
      {
        label: 'C1',
        type: 'C',
        type_label: 'Modification without textual change',
        text: 'Modified.\nSecond para.',
        citations: [],
      },
    ]);
  });

  it('renders a table as Markdown with pipes escaped', () => {
    const result = render(
      '<Tabular><table><thead><tr><th>Column (1)</th><th>Column (2)</th></tr></thead><tbody>' +
        '<tr><td>a|b</td><td>£64.99</td></tr><tr><td>only one</td></tr></tbody></table></Tabular>',
    );
    expect(result.text).toBe(
      '| Column (1) | Column (2) |\n| --- | --- |\n| a\\|b | £64.99 |\n| only one | |',
    );
    expect(result.simplifiedTable).toBe(false);
  });

  it('renders header rows first, then the body, then tfoot rows, numbering labels in document order', () => {
    const commentaries =
      '<Commentaries><Commentary id="c1" Type="F"><Para><Text>Foot amended.</Text></Para></Commentary>' +
      '<Commentary id="c2" Type="F"><Para><Text>Body amended.</Text></Para></Commentary></Commentaries>';
    const result = render(
      '<Tabular><table><thead><tr><td>Note</td></tr></thead>' +
        '<tfoot><tr><td><Addition CommentaryRef="c1">Foot</Addition></td></tr></tfoot>' +
        '<tbody><tr><th>Col A</th><th>Col B</th></tr><tr><td><Addition CommentaryRef="c2">a</Addition></td><td>b</td></tr></tbody>' +
        '</table></Tabular>',
      commentaries,
    );
    expect(result.text).toBe(
      [
        '| Note | |',
        '| --- | --- |',
        '| Col A | Col B |',
        '| [F2 a] | b |',
        '| [F1 Foot] | |',
      ].join('\n'),
    );
    expect(result.annotations.map((a) => [a.label, a.text])).toEqual([
      ['F1', 'Foot amended.'],
      ['F2', 'Body amended.'],
    ]);
  });

  it('escapes backslashes in text so a backslash before a pipe cannot split a table cell', () => {
    const result = render(
      '<Tabular><table><tr><th>Head</th><th>Other</th></tr><tr><td>a\\|b</td><td>c\\*d*</td></tr></table></Tabular>',
    );
    expect(result.text).toBe('| Head | Other |\n| --- | --- |\n| a\\\\\\|b | c\\\\\\*d\\* |');
  });

  it('flags a table with a merged cell as simplified', () => {
    const result = render(
      '<Tabular><table><tr><th colspan="2">Head</th></tr><tr><td>a</td><td>b</td></tr></table></Tabular>',
    );
    expect(result.simplifiedTable).toBe(true);
    const rowMerge = render(
      '<Tabular><table><tr><td rowspan="2" colspan="1">a</td><td colspan="1">b</td></tr><tr><td>c</td></tr></table></Tabular>',
    );
    expect(rowMerge.simplifiedTable).toBe(true);
  });

  it('does not flag a table whose cells carry rowspan="1" colspan="1" as upstream writes them', () => {
    // Cell shape from the CLML guide example ssi/2012/303/schedule/1/paragraph/3/made.
    const result = render(
      '<Tabular Orientation="portrait"><table cols="2"><thead><tr>' +
        '<th rowspan="1" colspan="1">Child or Young Person</th><th rowspan="1" colspan="1">Amount</th>' +
        '</tr></thead><tbody><tr><td rowspan="1" colspan="1">A person</td><td rowspan="1" colspan="1">£64.99</td></tr></tbody></table></Tabular>',
    );
    expect(result.text).toContain('| Child or Young Person | Amount |');
    expect(result.simplifiedTable).toBe(false);
  });

  it('renders formulae by alt text, figures by image link, and characters by name', () => {
    const resources =
      '<Resources><Resource id="r1"><ExternalVersion URI="http://www.legislation.gov.uk/uksi/2014/333/images/uksi_20140333_en_009"/></Resource></Resources>';
    const { text } = render(
      '<P><Formula><math xmlns="http://www.w3.org/1998/Math/MathML" alttext="A × B / 12"><mi>A</mi></math></Formula>' +
        '<Formula AltText="x &lt; y"/><Formula/>' +
        '<Figure><Image ResourceRef="r1"/><Image ResourceRef="missing"/></Figure>' +
        '<Text>a<Character Name="EmDash"/>b<Character Name="Unknown"/>c</Text></P>',
      resources,
    );
    expect(text).toBe(
      [
        '[formula: A × B / 12]',
        '[formula: x < y]',
        '[formula]',
        '[image](https://www.legislation.gov.uk/uksi/2014/333/images/uksi_20140333_en_009) [image]',
        'a—bc',
      ].join('\n'),
    );
  });

  it('renders a character or annotation type named after an Object.prototype member as unknown', () => {
    const result = render(
      '<P><Text>a<Character Name="constructor"/>b<Character Name="__proto__"/>c<CommentaryRef Ref="c1"/></Text></P>',
      '<Commentaries><Commentary id="c1" Type="constructor"><Para><Text>Note.</Text></Para></Commentary></Commentaries>',
    );
    expect(result.text).toBe('abc[constructor1]');
    expect(result.annotations).toEqual([
      {
        label: 'constructor1',
        type: 'constructor',
        type_label: 'Annotation',
        text: 'Note.',
        citations: [],
      },
    ]);
  });

  it('renders an unreferenced footnote held in a table cell in place', () => {
    const { text } = render(
      '<Tabular><table><tfoot><tr><td><Footnote id="f1"><FootnoteText><Para><Text>Kept in its row.</Text></Para></FootnoteText></Footnote></td></tr></tfoot>' +
        '<tbody><tr><td>Body</td></tr></tbody></table></Tabular>',
    );
    expect(text).toContain('| Kept in its row. |');
    expect(text).not.toContain('[^1]');
  });

  it('renders a referenced footnote held in a table cell once, as its definition, dropping the row it empties', () => {
    const { text } = render(
      '<Tabular><table><tfoot>' +
        '<tr><td><Footnote id="f1"><FootnoteText><Para><Text>Note one.</Text></Para></FootnoteText></Footnote></td></tr>' +
        '<tr><td>See<Footnote id="f2"><FootnoteText><Para><Text>Note two.</Text></Para></FootnoteText></Footnote></td></tr>' +
        '</tfoot><tbody><tr><td>Body<FootnoteRef Ref="f1"/> and<FootnoteRef Ref="f2"/></td></tr></tbody></table></Tabular>',
    );
    expect(text).toBe(
      ['| Body[^1] and[^2] |', '| --- |', '| See |', '', '[^1]: Note one.', '[^2]: Note two.'].join(
        '\n',
      ),
    );
  });

  it('numbers footnotes once per reference target', () => {
    const { text } = render(
      '<P><Text>one<FootnoteRef Ref="f1"/> two<FootnoteRef Ref="f2"/> again<FootnoteRef Ref="f1"/></Text></P>',
      '<Footnotes><Footnote id="f1"><FootnoteText><Para><Text>First note.</Text></Para></FootnoteText></Footnote><Footnote id="f2"><FootnoteText><Para><Text>Second.</Text></Para></FootnoteText></Footnote></Footnotes>',
    );
    expect(text).toBe('one[^1] two[^2] again[^1]\n\n[^1]: First note.\n[^2]: Second.');
  });

  it('escapes Markdown and HTML openers in upstream text', () => {
    const { text } = render(
      '<P><Text>a *b* `c` &lt;script&gt;x&lt;/script&gt; 2 &lt; 3</Text></P>',
    );
    expect(text).toBe('a \\*b\\* \\`c\\` &lt;script>x&lt;/script> 2 < 3');
  });

  it('collapses U+0085 (NEL) like other whitespace in headings, numbers, text, table cells and footnotes', () => {
    const { text } = render(
      '<Part><Number>Part&#133;1</Number><Title>One&#133;two</Title><P1><Pnumber>1&#133;A</Pnumber><P1para><Text>a&#133;## b<FootnoteRef Ref="f1"/></Text></P1para></P1><Tabular><table><tr><td>c&#133;d</td></tr></table></Tabular></Part>',
      '<Footnotes><Footnote id="f1"><FootnoteText><Para><Text>note&#133;here</Text></Para></FootnoteText></Footnote></Footnotes>',
    );
    expect(text).not.toContain('\u0085');
    for (const piece of ['Part 1 — One two', '**1 A** a ## b[^1]', '| c d |', '[^1]: note here']) {
      expect(text).toContain(piece);
    }
  });

  it('renders an unknown element by its text content', () => {
    expect(render('<P><Mystery><Text>kept</Text> text</Mystery></P>').text).toBe('kept\ntext');
  });

  it('renders inline images and formulae inside running text', () => {
    const resources =
      '<Resources><Resource id="r2"><ExternalVersion URI="http://www.legislation.gov.uk/uksi/2014/2848/images/uksi_20142848_en_002"/></Resource></Resources>';
    const { text } = render(
      '<P><Text>see <Image ResourceRef="r2"/> where <Formula AltText="A × B"/> applies<FootnoteRef/></Text></P>',
      resources,
    );
    expect(text).toBe(
      'see [image](https://www.legislation.gov.uk/uksi/2014/2848/images/uksi_20142848_en_002) where [formula: A × B] applies',
    );
  });

  it('renders a block-level image, an empty figure, and a block-level inline element', () => {
    const { text } = render(
      '<P><Image ResourceRef="none"/><Figure><Title>Figure 1</Title></Figure><Emphasis>Stressed</Emphasis></P>',
    );
    expect(text).toBe('[image]\n[image]\n**Figure 1**\nStressed');
  });

  it('renders a Tabular without an XHTML table as text and skips an empty table', () => {
    expect(render('<P><Tabular><Para><Text>Table not held</Text></Para></Tabular></P>').text).toBe(
      'Table not held',
    );
    expect(render('<P><Tabular><table><tr/></table></Tabular><Text>after</Text></P>').text).toBe(
      'after',
    );
  });

  it('renders a provision with an empty number without a prefix', () => {
    expect(render('<P1><Pnumber/><P1para><Text>Unnumbered.</Text></P1para></P1>').text).toBe(
      'Unnumbered.',
    );
  });
});
