/**
 * @fileoverview Tests for the citation grammar (numbered UK, devolved and
 * EU-origin citations, URIs, short titles, provision tails and leading
 * provisions), the bounded text scan of the `/id?title=` 300 page, and the
 * work (characters scanned) and time the scan and parsers take as their input
 * grows.
 * @module tests/services/legislation/citations.test
 */

import { describe, expect, it } from 'vitest';
import {
  corroboratesTitle,
  extractTitleCandidates,
  normalizeTitle,
  type ParsedCitation,
  parseCitation,
} from '@/services/legislation/citations.js';
import { normalizeProvision } from '@/services/legislation/provision-path.js';
import { countScans } from '../../helpers/scan-work.js';
import { leastCpuMs } from '../../helpers/thread-cpu.js';
import { fixture } from '../../helpers/upstream.js';

/** Calls that bring one batch of `run` to about 2 ms of CPU, above the timer's resolution. */
function batchSize(run: () => unknown): number {
  return Math.min(64, Math.ceil(2 / Math.max(leastCpuMs(run, 1, 1), 0.01)));
}

/**
 * Reads `make(chars)` from 5k characters to 320k, doubling, checks each result,
 * and fails at the first size whose characters scanned per input character
 * (`countScans`: `exec` plus `indexOf`) reach twice the 5k rate: linear work
 * holds the rate flat, and work repeated per item over the input multiplies it.
 * The count is the same on every machine and runtime. Sizes up to `timeTo` are
 * also timed, for backtracking inside one match, which a count reads as one
 * scan: the least growth in per-call thread CPU over 5k, from three pairs with
 * the 5k input timed again beside each size, stays below four times the span.
 * Each bound is checked before the next size runs, so a quadratic fails within a
 * few doublings; no bound in milliseconds is set.
 */
function expectLinearWork<T>(
  run: (input: string) => T,
  make: (chars: number) => string,
  check: (result: T, input: string) => void,
  { timeTo = 0 }: { timeTo?: number } = {},
): void {
  const scanRate = (input: string) => {
    const { result, exec, indexOf } = countScans(() => run(input));
    check(result, input);
    return (exec + indexOf) / input.length;
  };
  const base = make(5_000);
  const baseRate = scanRate(base);
  const runBase = () => run(base);
  const baseCalls = timeTo > 0 ? batchSize(runBase) : 0;
  for (let chars = 10_000; chars <= 320_000; chars *= 2) {
    const input = make(chars);
    expect(scanRate(input)).toBeLessThan(2 * baseRate);
    if (chars > timeTo) continue;
    const runSize = () => run(input);
    const calls = batchSize(runSize);
    let growth = Number.POSITIVE_INFINITY;
    for (let pair = 0; pair < 3; pair += 1) {
      const baseMs = leastCpuMs(runBase, baseCalls, 1);
      const sizeMs = leastCpuMs(runSize, calls, 1);
      growth = Math.min(growth, sizeMs / Math.max(baseMs, 0.001));
    }
    expect(growth).toBeLessThan((4 * chars) / 5_000);
  }
}

/** Times every size of a sweep, the full 64× span. */
const TIMED = { timeTo: 320_000 };

/** `unit` repeated to at least `chars` characters. */
const fill = (unit: string, chars: number) => unit.repeat(Math.ceil(chars / unit.length));

/** A citation as `parseCitation` reads it, whitespace collapsed. */
const collapse = (input: string) => input.trim().replace(/\s+/g, ' ');

/** The whole input read as a title. */
const wholeTitle = (parsed: ParsedCitation, input: string) =>
  expect(parsed).toEqual({ kind: 'title', title: collapse(input) });

describe('a title corroborating a unique numbered entry', () => {
  it.each([
    ['Humn Act 1998', 'Human Act 1998', true],
    ['Hman Rights Act 1998', 'Human Rights Act 1998', true],
    ['Dtaa Protection Act 2018', 'Data Protection Act 2018', true],
    ['Dta Protection Act 2018', 'Data Protection Act 2018', true],
    ['Data Protectio Act 2018', 'Data Protection Act 2018', true],
    ['Data Protectionn Act 2018', 'Data Protection Act 2018', true],
    ['Public Oder Act 1986', 'Public Order Act 1986', true],
    ['Road Act 1986', 'Roam Act 1986', false],
    ['Gas Act 1986', 'Gap Act 1986', false],
    ['Human Lights Act 1998', 'Human Rights Act 1998', false],
    ['Crime (Scotland) Act 1998', 'Crime (England) Act 1998', false],
    ['Crime (Ireland) Act 1998', 'Crime (Iceland) Act 1998', false],
    ['Crime (Wales) Act 1998', 'Crime (Sales) Act 1998', false],
    ['Finance (No. 2) Act 1986', 'Finance (No. 3) Act 1986', false],
    ['Data Protecton Act 2018', 'Data Protection Act 2018 (repealed)', true],
    ['Human Rigths Act 1999', 'Human Rights Act 1998', false],
    ['HRA 1998', 'Human Rights Act 1999', false],
    ['HRA 1998', 'Data Protection Act 1998', false],
    ['HRA 1998', 'Human Rights (No. 2) Act 1998', false],
    ['Justice Act (NI) 2016', 'Justice Act (Scotland) 2016', false],
    ['Justice Act (N. I.) 2016', 'Justice Act (Northern Ireland) 2016', true],
    ['Health & Safety (NI) Order 2000', 'Health and Safety (Northern Ireland) Order 2000', true],
    ['Order (Number 5) 2000', 'Order (No. 6) 2000', false],
    ['Order (No.5) 2000', 'Order (Number 5) 2000', true],
  ] as const)('checks %s against %s', (title, listed, matches) => {
    expect(corroboratesTitle(normalizeTitle(title), listed, false)).toBe(matches);
  });
});

describe('parseCitation — numbered forms', () => {
  it.each([
    ['2018 c. 12', 'ukpga', 2018, '12'],
    ['2018 c.12', 'ukpga', 2018, '12'],
    ['2018 c 012', 'ukpga', 2018, '12'],
    ['1955 c. 19', 'ukpga', 1955, '19'],
    ['S.I. 2019/419', 'uksi', 2019, '419'],
    ['SI 2019 No. 419', 'uksi', 2019, '419'],
    ['S.I. 2002/808 (W. 89)', 'uksi', 2002, '808'],
    ['S.I. 2026/26', 'uksi', 2026, '26'],
    ['W.S.I. 2026/26', 'wsi', 2026, '26'],
    ['WSI 2026/26', 'wsi', 2026, '26'],
    ['W.S.I. 2026 No. 26', 'wsi', 2026, '26'],
    ['w.s.i. 2026/2', 'wsi', 2026, '2'],
    ['S.S.I. 2020/123', 'ssi', 2020, '123'],
    ['SSI 2020/123', 'ssi', 2020, '123'],
    ['S.R. 2020/12', 'nisr', 2020, '12'],
    ['S.R. 2020 No. 12', 'nisr', 2020, '12'],
    ['2020 asp 13', 'asp', 2020, '13'],
    ['asp 2020/13', 'asp', 2020, '13'],
    ['2016 anaw 1', 'anaw', 2016, '1'],
    ['2021 asc 1', 'asc', 2021, '1'],
    ['2010 nawm 1', 'mwa', 2010, '1'],
    ['Regulation (EU) 2016/679', 'eur', 2016, '679'],
    ['Regulation (EC) No 1535/2003', 'eur', 2003, '1535'],
    ['Regulation (EC) 1907/2006', 'eur', 2006, '1907'],
    ['Regulation (EEC) No 1408/71', 'eur', 1971, '1408'],
    ['Regulation (EU) 2015/2120', 'eur', 2015, '2120'],
    ['Directive 95/46/EC', 'eudr', 1995, '46'],
    ['Directive 2016/680', 'eudr', 2016, '680'],
    ['Directive 2000/31/EC', 'eudr', 2000, '31'],
    ['Decision (EU) 2019/419', 'eudn', 2019, '419'],
    ['2016 c. 5 (N.I.)', 'nia', 2016, '5'],
    ['2016 c 5 (NI)', 'nia', 2016, '5'],
    ['2000 c. 1 (N.I.)', 'nia', 2000, '1'],
    // Acts of the Northern Ireland Parliament, 1921 to 1972, numbered by calendar year.
    ['1954 c. 33 (N.I.)', 'apni', 1954, '33'],
    ['1954 c 33 (NI)', 'apni', 1954, '33'],
    ['1921 c. 1 (N.I.)', 'apni', 1921, '1'],
    ['1972 c. 9 (N.I.)', 'apni', 1972, '9'],
    // A Local Act's chapter is a lower-case roman numeral; its path number is arabic.
    ['2007 c. ii', 'ukla', 2007, '2'],
    ['1991 c.xxii', 'ukla', 1991, '22'],
    ['1900 c ccxii', 'ukla', 1900, '212'],
    ['Council Regulation (EC) No 1/2003', 'eur', 2003, '1'],
    ['Commission Implementing Regulation (EU) 2019/947', 'eur', 2019, '947'],
    ['Commission Delegated Regulation (EU) 2019/945', 'eur', 2019, '945'],
    ['Commission Regulation (EC) No 1907/2006', 'eur', 2006, '1907'],
    ['European Parliament and Council Directive 2000/31/EC', 'eudr', 2000, '31'],
    ['European Parliament and of the Council Regulation (EU) 2016/679', 'eur', 2016, '679'],
    ['Commission Implementing Decision (EU) 2019/419', 'eudn', 2019, '419'],
    ['UK GDPR', 'eur', 2016, '679'],
    ['the UK GDPR', 'eur', 2016, '679'],
  ])('%s → %s %i/%s', (citation, type, year, number) => {
    expect(parseCitation(citation)).toEqual({ kind: 'numbered', type, year, number });
  });

  it('keeps a provision tail on a numbered citation', () => {
    expect(parseCitation('S.I. 2019/419 reg. 5')).toEqual({
      kind: 'numbered',
      type: 'uksi',
      year: 2019,
      number: '419',
      provision: 'regulation/5',
    });
    expect(parseCitation('Regulation (EU) 2016/679 art. 28(3)')).toMatchObject({
      type: 'eur',
      provision: 'article/28/3',
    });
  });

  it.each(['W.S.I. 2026/26 reg. 2', 'regulation 2 of W.S.I. 2026/26'])(
    'keeps the provision of a Welsh SI cited in its own series: %j',
    (citation) => {
      expect(parseCitation(citation)).toEqual({
        kind: 'numbered',
        type: 'wsi',
        year: 2026,
        number: '26',
        provision: 'regulation/2',
      });
    },
  );

  it('does not read an out-of-range year as a numbered citation', () => {
    expect(parseCitation('3000 c. 1')).toEqual({ kind: 'title', title: '3000 c. 1' });
    expect(parseCitation('3000 c. 1 (N.I.)')).toEqual({ kind: 'title', title: '3000 c. 1 (N.I.)' });
  });

  it('keeps the provision of an Act of the Northern Ireland Parliament', () => {
    expect(parseCitation('1954 c. 33 (N.I.) s. 1')).toEqual({
      kind: 'numbered',
      type: 'apni',
      year: 1954,
      number: '33',
      provision: 'section/1',
    });
  });

  it('reports the 1985 chapter as naming no Northern Ireland Act, with guidance', () => {
    expect(parseCitation('1985 c. 5 (N.I.)')).toEqual({
      kind: 'unparsed',
      guidance:
        'No Northern Ireland Act series covers 1985: Acts of the Northern Ireland Parliament (apni) run from 1921 to 1972, and Acts of the Northern Ireland Assembly (nia) from 2000. Between those years Northern Ireland primary legislation was made by Order in Council (nisi), cited as S.I. YYYY/N (N.I. M). An Order lists its N.I. number as an alternative number: call uklaw_search_legislation with types nisi, year 1985 and limit 100, and pick the result whose alternative number is NI 5. Otherwise check the year.',
    });
  });

  it('names the Orders in Council only for a year between the two Northern Ireland Act series', () => {
    expect(parseCitation('1920 c. 1 (N.I.)')).toEqual({
      kind: 'unparsed',
      guidance:
        'No Northern Ireland Act series covers 1920: Acts of the Northern Ireland Parliament (apni) run from 1921 to 1972, and Acts of the Northern Ireland Assembly (nia) from 2000. Check the year.',
    });
  });

  it.each(['1920 c. 1 (N.I.)', '1973 c. 1 (N.I.)', '1974 c. 2 (N.I.)', '1999 c 1 (NI) s. 2'])(
    'maps %j, a year no Northern Ireland Act series covers, to no type',
    (citation) => {
      const year = citation.slice(0, 4);
      expect(parseCitation(citation)).toEqual({
        kind: 'unparsed',
        guidance: expect.stringMatching(
          new RegExp(`^No Northern Ireland Act series covers ${year}: `),
        ),
      });
    },
  );

  it('keeps a Local Act chapter on its provision tail', () => {
    expect(parseCitation('2007 c. ii s. 77(2)')).toEqual({
      kind: 'numbered',
      type: 'ukla',
      year: 2007,
      number: '2',
      provision: 'section/77/2',
    });
  });

  it.each(['2007 c. iiii', '2007 c. ic', '2007 cii', '2007 c. II'])(
    'does not read %j, no standard lower-case roman chapter, as a numbered citation',
    (citation) => {
      expect(parseCitation(citation)).toEqual({ kind: 'title', title: citation, year: 2007 });
    },
  );
});

describe('parseCitation — written forms', () => {
  it('reads a leading provision followed by "of the"', () => {
    expect(parseCitation('section 45 of the Data Protection Act 2018')).toEqual({
      kind: 'title',
      title: 'Data Protection Act 2018',
      year: 2018,
      provision: 'section/45',
    });
    expect(parseCitation('s. 45(2)(f) of 2018 c. 12')).toEqual({
      kind: 'numbered',
      type: 'ukpga',
      year: 2018,
      number: '12',
      provision: 'section/45/2/f',
    });
    expect(parseCitation('regulation 5 of S.I. 2019/419')).toMatchObject({
      kind: 'numbered',
      type: 'uksi',
      provision: 'regulation/5',
    });
  });

  it('keeps "of" inside a title that has no leading provision', () => {
    expect(parseCitation('Representation of the People Act 1983')).toEqual({
      kind: 'title',
      title: 'Representation of the People Act 1983',
      year: 1983,
    });
  });

  it('strips a trailing chapter number from a title and keeps it', () => {
    const chapter = { kind: 'chapter', number: '42' };
    expect(parseCitation('Human Rights Act 1998 (c. 42)')).toEqual({
      kind: 'title',
      title: 'Human Rights Act 1998',
      year: 1998,
      suffix: chapter,
    });
    expect(parseCitation('Human Rights Act 1998 (c.42) s. 3')).toEqual({
      kind: 'title',
      title: 'Human Rights Act 1998',
      year: 1998,
      suffix: chapter,
      provision: 'section/3',
    });
    expect(parseCitation('section 3 of the Human Rights Act 1998 (c. 42)')).toEqual({
      kind: 'title',
      title: 'Human Rights Act 1998',
      year: 1998,
      suffix: chapter,
      provision: 'section/3',
    });
  });

  /** The series forms legislation.gov.uk prints after a title, as recorded in its documents and listings. */
  const DPA_COMMENCEMENT =
    'Data Protection Act 2018 (Commencement No. 1 and Transitional and Saving Provisions) Regulations 2018';
  const series = (type: string, number: string, year?: number) => ({
    kind: 'series',
    type,
    number,
    ...(year !== undefined ? { year } : {}),
  });
  it.each([
    [`${DPA_COMMENCEMENT} (S.I. 2018/625)`, DPA_COMMENCEMENT, 2018, series('uksi', '625', 2018)],
    [`${DPA_COMMENCEMENT} (SI 2018/625)`, DPA_COMMENCEMENT, 2018, series('uksi', '625', 2018)],
    [
      `${DPA_COMMENCEMENT} (S.I. 2018 No. 625)`,
      DPA_COMMENCEMENT,
      2018,
      series('uksi', '625', 2018),
    ],
    [
      'The Data Protection Act 2018 (Commencement No. 3) Regulations 2019 (S.I. 2019/1434)',
      'The Data Protection Act 2018 (Commencement No. 3) Regulations 2019',
      2019,
      series('uksi', '1434', 2019),
    ],
    [
      'The Regulated Services (Registration) (Wales) Regulations 2017 (S.I. 2017/1098 (W. 278))',
      'The Regulated Services (Registration) (Wales) Regulations 2017',
      2017,
      series('uksi', '1098', 2017),
    ],
    [
      'Health and Personal Social Services Order 1978 (S.I. 1978/1907 (N.I. 26))',
      'Health and Personal Social Services Order 1978',
      1978,
      series('uksi', '1907', 1978),
    ],
    [
      'The Mobile Homes Act 2013 (Commencement No. 2) (England) Order 2020 (S.I. 2020/565 (C. 24))',
      'The Mobile Homes Act 2013 (Commencement No. 2) (England) Order 2020',
      2020,
      series('uksi', '565', 2020),
    ],
    [
      'The Visitor Levy (Amendment of Returns and Miscellaneous Amendment) (Scotland) Regulations 2026 (S.S.I. 2026/355)',
      'The Visitor Levy (Amendment of Returns and Miscellaneous Amendment) (Scotland) Regulations 2026',
      2026,
      series('ssi', '355', 2026),
    ],
    [
      'Gas Safety (Management) Regulations (Northern Ireland) 1997 (S.R. 1997 No. 195)',
      'Gas Safety (Management) Regulations (Northern Ireland) 1997',
      1997,
      series('nisr', '195', 1997),
    ],
    [
      'Official Controls (Plant Protection Products) Regulations (Northern Ireland) 2020 (S.R. 2020 No.360)',
      'Official Controls (Plant Protection Products) Regulations (Northern Ireland) 2020',
      2020,
      series('nisr', '360', 2020),
    ],
    [
      'The Tax Collection and Management (Visitor Levy Costs) (Wales) Regulations 2026 (W.S.I. 2026/26)',
      'The Tax Collection and Management (Visitor Levy Costs) (Wales) Regulations 2026',
      2026,
      series('wsi', '26', 2026),
    ],
    [
      'Children and Young People (Scotland) Act 2014 (asp 8)',
      'Children and Young People (Scotland) Act 2014',
      2014,
      series('asp', '8'),
    ],
    [
      'Children and Young People (Scotland) Act 2014 (2014 asp 8)',
      'Children and Young People (Scotland) Act 2014',
      2014,
      series('asp', '8', 2014),
    ],
    [
      'Public Health (Wales) Act 2017 (anaw 2)',
      'Public Health (Wales) Act 2017',
      2017,
      series('anaw', '2'),
    ],
    [
      'Legislation (Procedure, Publication and Repeals) (Wales) Act 2025 (asc 3)',
      'Legislation (Procedure, Publication and Repeals) (Wales) Act 2025',
      2025,
      series('asc', '3'),
    ],
    [
      'Welsh Language (Wales) Measure 2011 (nawm 1)',
      'Welsh Language (Wales) Measure 2011',
      2011,
      series('mwa', '1'),
    ],
    [
      'Planning and Compensation Act 1991 (c. 34, SIF 28:1)',
      'Planning and Compensation Act 1991',
      1991,
      { kind: 'chapter', number: '34' },
    ],
    [
      'Northern Ireland Constitution Act 1973 (c. 36 SIF 29:3)',
      'Northern Ireland Constitution Act 1973',
      1973,
      { kind: 'chapter', number: '36' },
    ],
    [
      'Public Order Act 1986 (C. 64)',
      'Public Order Act 1986',
      1986,
      { kind: 'chapter', number: '64' },
    ],
    // A Local Act's chapter, a lower-case roman numeral, read as the arabic number of its path.
    [
      'London Local Authorities Act 2007 (c. ii)',
      'London Local Authorities Act 2007',
      2007,
      series('ukla', '2'),
    ],
    [
      'Commercial and Private Bank Act 1991 (c. xxii)',
      'Commercial and Private Bank Act 1991',
      1991,
      series('ukla', '22'),
    ],
    [
      'East London Waterworks Act 1900 (c. ccxii)',
      'East London Waterworks Act 1900',
      1900,
      series('ukla', '212'),
    ],
    [
      'British Transport Commission Order Confirmation Act 1955 (c.i)',
      'British Transport Commission Order Confirmation Act 1955',
      1955,
      series('ukla', '1'),
    ],
    [
      'London Local Authorities Act 2007 (2007 c. ii)',
      'London Local Authorities Act 2007',
      2007,
      series('ukla', '2', 2007),
    ],
    /**
     * A Northern Ireland Act's chapter marked (N.I.), as legislation.gov.uk prints it after
     * the title, read in the Northern Ireland Act series of the title's year.
     */
    [
      'Charities Act (Northern Ireland) 2008 (c. 12) (N.I.)',
      'Charities Act (Northern Ireland) 2008',
      2008,
      series('nia', '12'),
    ],
    [
      'Charities Act (Northern Ireland) 2008 (c. 12 (N.I.))',
      'Charities Act (Northern Ireland) 2008',
      2008,
      series('nia', '12'),
    ],
    [
      'Charities Act (Northern Ireland) 2008 (c.12) (NI)',
      'Charities Act (Northern Ireland) 2008',
      2008,
      series('nia', '12'),
    ],
    [
      'Interpretation Act (Northern Ireland) 1954 (c. 33) (N.I.)',
      'Interpretation Act (Northern Ireland) 1954',
      1954,
      series('apni', '33'),
    ],
    [
      'Interpretation Act (Northern Ireland) 1954 (c. 33 (N.I.))',
      'Interpretation Act (Northern Ireland) 1954',
      1954,
      series('apni', '33'),
    ],
    [
      'Interpretation Act (Northern Ireland) 1954 (1954 c. 33 (N.I.))',
      'Interpretation Act (Northern Ireland) 1954',
      1954,
      series('apni', '33', 1954),
    ],
    // A closing (N.I.) is read with the bracket before it, as if written inside it.
    [
      'Health and Personal Social Services Order 1978 (S.I. 1978/1907) (N.I.)',
      'Health and Personal Social Services Order 1978',
      1978,
      series('uksi', '1907', 1978),
    ],
  ])('reads the number written after the title %j', (citation, title, year, suffix) => {
    expect(parseCitation(citation)).toEqual({ kind: 'title', title, year, suffix });
  });

  it.each([
    ['The Mobile Homes Act 2013 (Commencement No. 2) (England) Order 2020', 'C. 24', 2020],
    [
      'The Pharmacy (Responsible Pharmacists, Superintendent Pharmacists etc.) Order 2022 (Commencement) Order of Council 2022',
      'c. 5',
      2022,
    ],
    ['Data Protection Act 2018 (Commencement) Regulations 2018', 'C5', 2018],
    ['Data Protection Act 2018 (Commencement)', 'c. 5', 2018],
    ['Bankruptcy Rules (Northern Ireland) 1991', 'C. 7', 1991],
    ['Health Act (Commencement) Order (Amendment) 2018', 'C. 7', 2018],
    ['Health Regulations (Health Act 2006) 2018', 'C. 7', 2018],
    ['Health Act 2018 ((Commencement Regulations 2018', 'C. 7', 2018],
  ])('strips a commencement number from %s without inventing a chapter', (title, number, year) => {
    expect(parseCitation(`${title} (${number}) reg. 3`)).toEqual({
      kind: 'title',
      title,
      year,
      provision: 'regulation/3',
    });
  });

  it('keeps the provision of a title followed by its series number', () => {
    expect(parseCitation(`${DPA_COMMENCEMENT} (S.I. 2018/625) reg. 2`)).toEqual({
      kind: 'title',
      title: DPA_COMMENCEMENT,
      year: 2018,
      suffix: series('uksi', '625', 2018),
      provision: 'regulation/2',
    });
    expect(
      parseCitation('section 1 of the Children and Young People (Scotland) Act 2014 (asp 8)'),
    ).toEqual({
      kind: 'title',
      title: 'Children and Young People (Scotland) Act 2014',
      year: 2014,
      suffix: series('asp', '8'),
      provision: 'section/1',
    });
  });

  it('reads a year-less Act number after a title that carries no year', () => {
    expect(parseCitation('Children and Young People (Scotland) Act (asp 8)')).toEqual({
      kind: 'title',
      title: 'Children and Young People (Scotland) Act',
      suffix: series('asp', '8'),
    });
  });

  it('reads a Northern Ireland chapter after a title that carries no year as a chapter, its series unknown', () => {
    expect(parseCitation('Charities Act (Northern Ireland) (c. 12) (N.I.)')).toEqual({
      kind: 'title',
      title: 'Charities Act (Northern Ireland)',
      suffix: { kind: 'chapter', number: '12' },
    });
  });

  it('keeps the provision of a title followed by its Northern Ireland chapter', () => {
    expect(
      parseCitation('section 1 of the Charities Act (Northern Ireland) 2008 (c. 12) (N.I.)'),
    ).toEqual({
      kind: 'title',
      title: 'Charities Act (Northern Ireland) 2008',
      year: 2008,
      suffix: series('nia', '12'),
      provision: 'section/1',
    });
    expect(
      parseCitation('Charities Act (Northern Ireland) 2008 (c. 12 (N.I.)) s. 1'),
    ).toMatchObject({
      title: 'Charities Act (Northern Ireland) 2008',
      suffix: series('nia', '12'),
      provision: 'section/1',
    });
  });

  it('keeps a bare year and chapter in brackets as a title', () => {
    expect(parseCitation('2018 (c. 12)')).toEqual({
      kind: 'title',
      title: '2018 (c. 12)',
      year: 2018,
    });
    expect(parseCitation('1954 (c. 33) (N.I.)')).toEqual({
      kind: 'title',
      title: '1954 (c. 33) (N.I.)',
      year: 1954,
    });
  });

  it.each([
    // A status note, not a number.
    ['Data Protection Act 1984 (repealed)', 1984],
    // A roman numeral in no standard spelling, or in capitals, names no Local Act chapter.
    ['London Local Authorities Act 2007 (c. iiii)', 2007],
    ['London Local Authorities Act 2007 (c. ic)', 2007],
    ['London Local Authorities Act 2007 (C. II)', 2007],
    // An alternative number alone names no series.
    ['The Regulated Services (Registration) (Wales) Regulations 2017 (W. 278)', 2017],
    ['Health and Personal Social Services (Northern Ireland) Order 1972 (N.I. 14)', 1972],
    // The Northern Ireland marker alone, or after a chapter in a year no Northern Ireland Act series covers.
    ['Charities Act (Northern Ireland) 2008 (N.I.)', 2008],
    ['Housing Act (Northern Ireland) 1985 (c. 5) (N.I.)', 1985],
    ['Housing Act (Northern Ireland) 1985 (c. 5 (N.I.))', 1985],
    ['Housing Act (Northern Ireland) 1985 (1985 c. 5 (N.I.))', 1985],
  ])('keeps a closing bracket that is no series number in the title: %j', (citation, year) => {
    expect(parseCitation(citation)).toEqual({ kind: 'title', title: citation, year });
  });

  it('reads a dotted rule number in a provision tail', () => {
    expect(parseCitation('Civil Procedure Rules 1998 r. 3.4')).toEqual({
      kind: 'title',
      title: 'Civil Procedure Rules 1998',
      year: 1998,
      provision: 'rule/3.4',
    });
  });

  it('reads the UK GDPR as Regulation (EU) 2016/679, with or without a provision', () => {
    expect(parseCitation('UK GDPR art. 28')).toEqual({
      kind: 'numbered',
      type: 'eur',
      year: 2016,
      number: '679',
      provision: 'article/28',
    });
    expect(parseCitation('Article 28(3) of the UK GDPR')).toEqual({
      kind: 'numbered',
      type: 'eur',
      year: 2016,
      number: '679',
      provision: 'article/28/3',
    });
  });

  it('does not read an issuing body without an EU act as a citation', () => {
    expect(parseCitation('Council Tax Act 1992')).toEqual({
      kind: 'title',
      title: 'Council Tax Act 1992',
      year: 1992,
    });
  });
});

describe('parseCitation — letter-prefixed values, a Schedule "to" its item, commas', () => {
  const title = (text: string, year: number, provision?: string) => ({
    kind: 'title',
    title: text,
    year,
    ...(provision ? { provision } : {}),
  });

  it.each([
    ['Access to Justice Act 1999', title('Access to Justice Act 1999', 1999)],
    [
      'section 1 of the Access to Justice Act 1999',
      title('Access to Justice Act 1999', 1999, 'section/1'),
    ],
    [
      'section 1 to 5 of the Data Protection Act 2018',
      title('section 1 to 5 of the Data Protection Act 2018', 2018),
    ],
    [
      'regulation 3 to the Civil Procedure Rules 1998',
      title('regulation 3 to the Civil Procedure Rules 1998', 1998),
    ],
    [
      'Part 2 to the Data Protection Act 2018',
      title('Part 2 to the Data Protection Act 2018', 2018),
    ],
    [
      'Schedules 2 to 4 to the Data Protection Act 2018',
      title('Schedules 2 to 4 to the Data Protection Act 2018', 2018),
    ],
    ['Henry VIII', { kind: 'title', title: 'Henry VIII' }],
    ['Solvency II', { kind: 'title', title: 'Solvency II' }],
    [
      'Representation of the People Act 1983 Pt II',
      title('Representation of the People Act 1983', 1983, 'part/II'),
    ],
    [
      'The A1 and A19 Trunk Roads (Speed Limits) Order 2020',
      title('The A1 and A19 Trunk Roads (Speed Limits) Order 2020', 2020),
    ],
    ['Value Added Tax Act 1994', title('Value Added Tax Act 1994', 1994)],
  ])('keeps the reading of %j', (citation, parsed) => {
    expect(parseCitation(citation)).toEqual(parsed);
  });

  it.each([
    [
      'Insolvency Act 1986 Sch. B1 para. 14',
      title('Insolvency Act 1986', 1986, 'schedule/B1/paragraph/14'),
    ],
    ['Insolvency Act 1986 s. A6', title('Insolvency Act 1986', 1986, 'section/A6')],
    ['Children Act 1989 Pt XA', title('Children Act 1989', 1989, 'part/XA')],
    ['Insolvency Act 1986 Pt IX Ch. IA', title('Insolvency Act 1986', 1986, 'part/IX/chapter/IA')],
    [
      'Schedule 2 to the Data Protection Act 2018',
      title('Data Protection Act 2018', 2018, 'schedule/2'),
    ],
    [
      'paragraph 3 of Schedule 2 to the Data Protection Act 2018',
      title('Data Protection Act 2018', 2018, 'schedule/2/paragraph/3'),
    ],
    [
      'paragraph 14 of Schedule B1 to the Insolvency Act 1986',
      title('Insolvency Act 1986', 1986, 'schedule/B1/paragraph/14'),
    ],
    [
      'Part 1 of Schedule 2 to the Data Protection Act 2018',
      title('Data Protection Act 2018', 2018, 'schedule/2/part/1'),
    ],
    [
      'Schedule 2 to the Access to Justice Act 1999',
      title('Access to Justice Act 1999', 1999, 'schedule/2'),
    ],
    [
      'Schedule 2 to the Representation of the People Act 1983',
      title('Representation of the People Act 1983', 1983, 'schedule/2'),
    ],
    [
      'Schedule 2 to 2018 c. 12',
      { kind: 'numbered', type: 'ukpga', year: 2018, number: '12', provision: 'schedule/2' },
    ],
    [
      'Data Protection Act 2018, Sch. 2, para. 3',
      title('Data Protection Act 2018', 2018, 'schedule/2/paragraph/3'),
    ],
    [
      'Insolvency Act 1986, sch B1, para 14',
      title('Insolvency Act 1986', 1986, 'schedule/B1/paragraph/14'),
    ],
    [
      'Data Protection Act 2018, Sch. 2 , para. 3',
      title('Data Protection Act 2018', 2018, 'schedule/2/paragraph/3'),
    ],
    [
      'Data Protection Act 2018, Sch. 2,, para. 3',
      title('Data Protection Act 2018', 2018, 'schedule/2/paragraph/3'),
    ],
  ])('reads %j', (citation, parsed) => {
    expect(parseCitation(citation)).toEqual(parsed);
  });
});

describe('parseCitation — Annexes, Appendices, chained "of" clauses', () => {
  const eu = (year: number, number: string, provision?: string) => ({
    kind: 'numbered',
    type: 'eur',
    year,
    number,
    ...(provision ? { provision } : {}),
  });
  const dpa = (provision: string) => ({
    kind: 'title',
    title: 'Data Protection Act 2018',
    year: 2018,
    provision,
  });

  it.each([
    ['UK GDPR Annex 1', eu(2016, '679', 'annex/1')],
    ['Regulation (EC) No 1223/2009 Annex II', eu(2009, '1223', 'annex/II')],
    ['Annex 1 to the UK GDPR', eu(2016, '679', 'annex/1')],
    ['Regulation (EU) 2016/679, Annex 1, para. 1', eu(2016, '679', 'annex/1/1')],
    [
      'Appendix 3 to Annex XVII to Regulation (EC) No 1907/2006',
      eu(2006, '1907', 'annex/XVII/appendix/3'),
    ],
    ['Annex IC of Regulation (EC) No 1013/2006', eu(2006, '1013', 'annex/IC')],
    ['Part A of Annex II to Regulation (EC) No 1907/2006', eu(2006, '1907', 'annex/II/part/A')],
    ['UK GDPR Annex 17', eu(2016, '679', 'annex/17')],
    ['UK GDPR Annex I', eu(2016, '679', 'annex/I')],
    ['paragraph 3 of Schedule 2 of the Data Protection Act 2018', dpa('schedule/2/paragraph/3')],
    ['Chapter 2 of Part 3 of the Data Protection Act 2018', dpa('part/3/chapter/2')],
    ['Section 4A of Chapter III of the UK GDPR', eu(2016, '679', 'chapter/III/section/4A')],
    [
      'Section 1 of Chapter 2 of Title IV of Regulation (EC) No 1013/2006',
      eu(2006, '1013', 'title/IV/chapter/2/section/1'),
    ],
    ['section 45 of Part 3 of the Data Protection Act 2018', dpa('section/45')],
    ['section 45 of Chapter 3 of Part 3 of the Data Protection Act 2018', dpa('section/45')],
    ['Article 22A of Section 4A of Chapter III of the UK GDPR', eu(2016, '679', 'article/22A')],
    [
      'paragraph 3 of Part 1 of Schedule 2 to the Data Protection Act 2018',
      dpa('schedule/2/part/1/paragraph/3'),
    ],
  ])('reads %j', (citation, parsed) => {
    expect(parseCitation(citation)).toEqual(parsed);
  });

  it.each([
    ['UK GDPR Annex Ia', { kind: 'title', title: 'UK GDPR Annex Ia' }],
    [
      'Annex Ia to Regulation (EC) No 1013/2006',
      { kind: 'title', title: 'Annex Ia to Regulation (EC) No 1013/2006', year: 2006 },
    ],
    [
      'Commission Regulation (EU) No 126/2013 of 13 February 2013 amending Annex XVII to Regulation (EC) No 1907/2006 of the European Parliament and of the Council concerning the Registration, Evaluation, Authorisation and Restriction of Chemicals (REACH)',
      {
        kind: 'title',
        title:
          'Commission Regulation (EU) No 126/2013 of 13 February 2013 amending Annex XVII to Regulation (EC) No 1907/2006 of the European Parliament and of the Council concerning the Registration, Evaluation, Authorisation and Restriction of Chemicals (REACH)',
        year: 2006,
      },
    ],
  ])('keeps the reading of %j', (citation, parsed) => {
    expect(parseCitation(citation)).toEqual(parsed);
  });
});

describe('parseCitation — URIs, titles, and unparsed input', () => {
  it('splits a legislation.gov.uk URI into item and provision', () => {
    const parsed = parseCitation(
      'https://www.legislation.gov.uk/ukpga/2018/12/section/45/2020-01-01',
    );
    expect(parsed).toMatchObject({
      kind: 'uri',
      item: { path: 'ukpga/2018/12' },
      provision: 'section/45',
    });
  });

  it('reads an item path with a shorthand provision tail', () => {
    expect(parseCitation('ukpga/2018/12 s. 45(2)(f)')).toMatchObject({
      kind: 'uri',
      item: { path: 'ukpga/2018/12' },
      provision: 'section/45/2/f',
    });
  });

  it.each([
    'ukpga/2018/12/section/1, s. 1',
    'section 1 of ukpga/2018/12/section/1',
    'https://www.legislation.gov.uk/ukpga/2018/12/section/1/2020-01-01 s. 1',
  ])('reads one provision from %j, whose URI and shorthand name the same one', (citation) => {
    const parsed = parseCitation(citation);
    expect(parsed).toMatchObject({
      kind: 'uri',
      item: { path: 'ukpga/2018/12' },
      provision: 'section/1',
    });
    expect(parsed).not.toHaveProperty('otherProvision');
  });

  it('reads one provision when the URI carries an extent the shorthand leaves out', () => {
    const parsed = parseCitation('uksi/2013/2033/schedule/7/paragraph/15/ni Sch. 7 para. 15');
    expect(parsed).toMatchObject({ kind: 'uri', provision: 'schedule/7/paragraph/15' });
    expect(parsed).not.toHaveProperty('otherProvision');
  });

  it.each([
    ['ukpga/2018/12/section/1, s. 26', 'section/26'],
    ['section 26 of ukpga/2018/12/section/1', 'section/26'],
    [
      'https://www.legislation.gov.uk/ukpga/2018/12/section/1 Sch. 2 para. 3',
      'schedule/2/paragraph/3',
    ],
    ['uksi/2013/2033/schedule/7/paragraph/15/ni para. 16', 'paragraph/16'],
  ])(
    'keeps both provisions of %j, whose URI and shorthand name different ones',
    (citation, other) => {
      const parsed = parseCitation(citation);
      expect(parsed).toMatchObject({ kind: 'uri', otherProvision: other });
      expect(parsed).toHaveProperty('provision');
      expect((parsed as { provision: string }).provision).not.toBe(other);
    },
  );

  it('reads a regnal item path', () => {
    expect(parseCitation('ukpga/Eliz2/3-4/19')).toMatchObject({
      kind: 'uri',
      item: { regnal: true, year: 'Eliz2/3-4', number: '19' },
    });
  });

  it('reads a short title with its year and a provision', () => {
    expect(parseCitation('Data Protection Act 2018 s. 45')).toEqual({
      kind: 'title',
      title: 'Data Protection Act 2018',
      year: 2018,
      provision: 'section/45',
    });
    expect(parseCitation('  Human   Rights Act 1998. ')).toEqual({
      kind: 'title',
      title: 'Human Rights Act 1998',
      year: 1998,
    });
  });

  it.each([
    // An instrument titled after its parent Act: the instrument's own year is written last.
    ['The Pensions Act 2008 (Commencement No. 3) Order 2009', 2009],
    // An ISBN after the year is one longer digit run, never a year.
    ['Draft Order 2026 ISBN 9780348288018', 2026],
  ])('takes the year of %j from the last year written as its own word', (citation, year) => {
    expect(parseCitation(citation)).toEqual({ kind: 'title', title: citation, year });
  });

  it.each([
    '???',
    '',
    '   ',
    '1234',
    's. 45',
    'Pt 3',
    'https://www.legislation.gov.uk/search?title=x',
  ])('marks %j unparsed', (input) => {
    expect(parseCitation(input)).toEqual({ kind: 'unparsed' });
  });

  it.each(['constructor', '__proto__'])('reads %j as a title, never as a defined name', (input) => {
    expect(parseCitation(input)).toEqual({ kind: 'title', title: input });
  });

  it('reads no provision from a tail naming an Object.prototype member', () => {
    const parsed = parseCitation('Data Protection Act 2018 s. 1 constructor 2');
    expect(parsed).toEqual({
      kind: 'title',
      title: 'Data Protection Act 2018 s. 1 constructor 2',
      year: 2018,
    });
    expect(JSON.stringify(parsed)).not.toContain('function');
  });
});

describe('extractTitleCandidates', () => {
  it('reads the candidates of the recorded 300 page in order', () => {
    const candidates = extractTitleCandidates(fixture('html/id-title-300.html.txt'));
    expect(candidates).toHaveLength(20);
    expect(candidates[0]?.item).toBe('uksi/2022/1022');
    expect(candidates).toContainEqual({ item: 'ukpga/2018/12', title: 'Data Protection Act 2018' });
    expect(candidates).toContainEqual({
      item: 'ukpga/1984/35',
      title: 'Data Protection Act 1984 (repealed 1.3.2000)',
    });
  });

  it('honours the cap', () => {
    expect(extractTitleCandidates(fixture('html/id-title-300.html.txt'), 3)).toHaveLength(3);
  });

  it('reads regnal candidates of the /id/{item} 300 page', () => {
    expect(extractTitleCandidates(fixture('html/id-ukpga-1955-19-300.html.txt'))).toEqual([
      { item: 'ukpga/Eliz2/4-5/19', title: 'Friendly Societies Act 1955' },
      { item: 'ukpga/Eliz2/3-4/19', title: 'Air Force Act 1955 (repealed)' },
    ]);
  });

  it('reads the item paths of a document 300 page, which links each candidate’s provision', () => {
    expect(extractTitleCandidates(fixture('html/ukpga-1955-19-section-1-300.html.txt'))).toEqual([
      { item: 'ukpga/Eliz2/4-5/19', title: 'Friendly Societies Act 1955' },
      { item: 'ukpga/Eliz2/3-4/19', title: 'Air Force Act 1955 (repealed)' },
    ]);
  });

  it('reads a candidate once whether its anchor names the item, a provision, or a version', () => {
    const html =
      '<div id="content"><ul>' +
      '<li><a href="/ukpga/Eliz2/4-5/19/section/1/1980-01-01">Friendly Societies Act 1955</a></li>' +
      '<li><a href="/id/ukpga/Eliz2/4-5/19">Again</a></li>' +
      '<li><a href="/ukpga/Eliz2/3-4/19/contents">Air Force Act 1955</a></li>' +
      '<li><a href="/help">Help</a></li>' +
      '<li><a href="/cy/ukpga/2018/12">Cymraeg</a></li>' +
      '</ul></div>';
    expect(extractTitleCandidates(html)).toEqual([
      { item: 'ukpga/Eliz2/4-5/19', title: 'Friendly Societies Act 1955' },
      { item: 'ukpga/Eliz2/3-4/19', title: 'Air Force Act 1955' },
    ]);
  });

  it('ignores anchors outside the content div, duplicates and non-item paths', () => {
    const html =
      '<li><a href="/id/ukpga/1998/42">Outside</a></li><div id="content"><ul>' +
      '<li><a href="/id/ukpga/2018/12">Data Protection Act 2018</a></li>' +
      '<li><a href="/id/ukpga/2018/12">Duplicate</a></li>' +
      '<li><a href="/id/ukpga">Partial</a></li>' +
      '<li><a href="/id/uksi/2019/419/">The &amp; Regulations&#8217; <em>2019</em></a></li>' +
      '</ul></div><div id="footerNav"><li><a href="/id/ukpga/2000/1">Footer</a></li></div>';
    expect(extractTitleCandidates(html)).toEqual([
      { item: 'ukpga/2018/12', title: 'Data Protection Act 2018' },
      { item: 'uksi/2019/419', title: 'The & Regulations’ 2019' },
    ]);
  });

  it('leaves a named reference it does not define literal, Object.prototype members included', () => {
    const html =
      '<div id="content"><ul><li><a href="/id/ukpga/2018/12">Data &constructor; &bogus; &amp; Act</a></li></ul></div>';
    expect(extractTitleCandidates(html)).toEqual([
      { item: 'ukpga/2018/12', title: 'Data &constructor; &bogus; & Act' },
    ]);
  });

  it('returns nothing when the page has no content div', () => {
    expect(
      extractTitleCandidates('<html><body><a href="/id/ukpga/2018/12">x</a></body></html>'),
    ).toEqual([]);
  });

  it('reads no further than 200,000 characters past the content div, footer or not', () => {
    const anchor = '<li><a href="/id/ukpga/2018/12">Data Protection Act 2018</a></li>';
    const page = (gap: number) =>
      `<div id="content"><ul>${' '.repeat(gap)}${anchor}</ul></div><div id="footerNav"></div>`;
    expect(extractTitleCandidates(page(100_000))).toHaveLength(1);
    expect(extractTitleCandidates(page(200_000))).toEqual([]);
  });

  it('skips an anchor whose text runs past 2,000 characters', () => {
    const html =
      '<div id="content"><ul>' +
      `<li><a href="/id/ukpga/2018/12">${'x'.repeat(2_001)}</a></li>` +
      '<li><a href="/id/uksi/2019/419">The Regulations 2019</a></li>' +
      '</ul></div>';
    expect(extractTitleCandidates(html)).toEqual([
      { item: 'uksi/2019/419', title: 'The Regulations 2019' },
    ]);
  });

  const unclosed = (kb: number) => '<li><a href="/id/a">'.repeat((kb * 1024) / 20);
  /**
   * The anchor pattern reads no further than the first anchor, far below the
   * page length, and the two searches (for the footer, and for the first
   * anchor's `</a>`) each read the page at most once.
   */
  it.each([
    [
      '400 KB of anchors with no </a>, the footer after them',
      `${unclosed(400)}<div id="footerNav">`,
    ],
    ['190 KB of anchors with no </a>, no footer', unclosed(190)],
    [
      'one 190 KB anchor text of "<"',
      `<li><a href="/id/ukpga/2018/12">${'<'.repeat(190 * 1024)}</a>`,
    ],
    [
      '320k characters of anchors whose href runs into the next, ending in a break',
      `${fill('<li><a href="/x/', 320_000)}\ny`,
    ],
  ])('scans an adversarial page within its scan ceiling: %s', (_name, list) => {
    const html = `<div id="content"><ul>${list}`;
    const { result, exec, indexOf } = countScans(() => extractTitleCandidates(html));
    expect(result).toEqual([]);
    expect(exec).toBeLessThan(1_000);
    expect(indexOf).toBeLessThanOrEqual(2 * html.length);
  });

  it.each([
    [
      'one long line of anchors whose href runs into the next, ending in a break',
      '<li><a href="/x/',
      '\ny',
    ],
    ['list items with line breaks throughout and no anchor', '<li>  \r\n', ''],
  ])(
    'scans in linear work and time from 5k to 320k characters: %s',
    (_name, unit, tail) => {
      const page = (chars: number) => `<div id="content"><ul>${fill(unit, chars)}${tail}`;
      expectLinearWork(
        extractTitleCandidates,
        page,
        (candidates) => expect(candidates).toEqual([]),
        TIMED,
      );
    },
    0,
  );
});

describe('normalizeTitle', () => {
  it.each([
    ['The Data Protection Act 2018', 'data protection act 2018'],
    ['Data Protection Act 1984 (repealed 1.3.2000)', 'data protection act 1984'],
    ['The Foo Order 2020 (revoked)', 'foo order 2020'],
    ['Consumer’s  Rights Act 2015', "consumer's rights act 2015"],
    ['Air Force Act 1955  (repealed)  ', 'air force act 1955'],
    ['The Foo (Revoked) Order 2020', 'foo (revoked) order 2020'],
    ['Foo Act 2001 (repealed (in part))', 'foo act 2001 (repealed (in part))'],
    ['Foo (Amendment) Order 2020 (revoked)', 'foo (amendment) order 2020'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeTitle(input)).toBe(expected);
  });

  it.each<[string, (chars: number) => string]>([
    ['repeated unclosed status notes', (n) => fill('(repealed', n)],
    [
      'one long line of unclosed status notes ending in a break',
      (n) => `${fill('(repealed', n)}\ny`,
    ],
    ['unclosed status notes with line breaks throughout', (n) => fill('(repealed  \r\n', n)],
  ])(
    'normalizes a title in linear work and time from 5k to 320k characters: %s',
    (_name, make) => {
      expectLinearWork(
        normalizeTitle,
        make,
        (normalized, title) => expect(normalized).toBe(collapse(title)),
        TIMED,
      );
    },
    0,
  );
});

describe('parser work and time as the input grows', () => {
  /** Inputs that start a read at many offsets: the count sees a read repeated per offset over the input. */
  it.each<[string, (chars: number) => string, (parsed: ParsedCitation, input: string) => void]>([
    ['digit-led components ending in junk', (n) => `${fill('s 1 ', n)}x`, wholeTitle],
    ['letter-prefixed components ending in junk', (n) => `${fill('Sch B1 ', n)}x`, wholeTitle],
    [
      'roman components with a letter suffix ending in junk',
      (n) => `${fill('Pt XA ', n)}x`,
      wholeTitle,
    ],
    ['single-capital components ending in junk', (n) => `${fill('Pt A ', n)}x`, wholeTitle],
    ['comma-separated components ending in junk', (n) => `${fill('s 1, ', n)}x`, wholeTitle],
    [
      'a provision "of" a chain of Schedules "to"',
      (n) => `paragraph 3 of ${fill('Schedule 2 to ', n)}`,
      (parsed, input) =>
        expect(parsed).toEqual({
          kind: 'title',
          title: 'Schedule 2 to',
          provision: `${'schedule/2/'.repeat((input.length - 'paragraph 3 of '.length) / 'Schedule 2 to '.length - 1)}paragraph/3`,
        }),
    ],
  ])(
    'parses a citation in linear work from 5k to 320k characters: %s',
    (_name, make, check) => {
      expectLinearWork(parseCitation, make, check);
    },
    0,
  );

  /** Inputs that one match reads whole, whose backtracking a count reads as one scan, timed too, with the two line-break shapes. */
  it.each<[string, (chars: number) => string, (parsed: ParsedCitation, input: string) => void]>([
    [
      'a keyword, then one run of roman-numeral letters ending in a digit',
      (n) => `Pt ${'I'.repeat(n)}5`,
      wholeTitle,
    ],
    ['one component, then a run of commas and junk', (n) => `s 1${fill(', ', n)}x`, wholeTitle],
    [
      'a title, a run of commas, then a component',
      (n) => `Act${fill(', ', n)}x s. 1`,
      (parsed, input) =>
        expect(parsed).toEqual({
          kind: 'title',
          title: collapse(input).slice(0, -' s. 1'.length),
          provision: 'section/1',
        }),
    ],
    ['a title holding a run of semicolons', (n) => `Act${fill('; ', n)}x`, wholeTitle],
    ['repeated "to" with no Schedule before it', (n) => fill('a to ', n), wholeTitle],
    [
      'years, then a long stretch without one',
      (n) => `${fill('2018 ', n / 2)}${'a'.repeat(n / 2)}`,
      (parsed, input) => expect(parsed).toEqual({ kind: 'title', title: input, year: 2018 }),
    ],
    ['one long line ending in a break', (n) => `${fill('s 1 ', n)}\ny`, wholeTitle],
    ['line breaks throughout', (n) => `${fill('s 1  \r\n', n)}x`, wholeTitle],
  ])(
    'parses a citation in linear work and time from 5k to 320k characters: %s',
    (_name, make, check) => {
      expectLinearWork(parseCitation, make, check, TIMED);
    },
    0,
  );

  it.each<[string, (chars: number) => string, object]>([
    ['a title followed by a long run of "("', (n) => `Act 2018 ${'('.repeat(n)}`, { year: 2018 }],
    [
      'a title, a long run of "(", then a chapter number',
      (n) => `Act 2018 ${'('.repeat(n)}c. 5)`,
      { year: 2018, suffix: { kind: 'chapter', number: '5' } },
    ],
    [
      'a title closing on a long run of ")"',
      (n) => `Act 2018 (c. 5${')'.repeat(n)}`,
      { year: 2018 },
    ],
    [
      'a title, then one bracket holding a long run of letters',
      (n) => `Act 2018 (${'x'.repeat(n)})`,
      { year: 2018 },
    ],
    [
      'a title, then a number with a long run of alternative numbers',
      (n) => `Act 2018 (S.I. 2018/625${fill(' (W. 1)', n)})`,
      { year: 2018, suffix: { kind: 'series', type: 'uksi', year: 2018, number: '625' } },
    ],
    [
      'a title, then a number with a long run of alternative numbers ending in junk',
      (n) => `Act 2018 (S.I. 2018/625${fill(' (W. 1)', n)} x)`,
      { year: 2018 },
    ],
    [
      'a W.S.I. number followed by a long run of unclosed alternative numbers',
      (n) => `W.S.I. 2026/26${fill(' (W. 1', n)}`,
      { year: 2026 },
    ],
    [
      'a W.S.I. number running into a long run of digits ending in junk',
      (n) => `W.S.I. 2026/${'1'.repeat(n)}x`,
      { year: 2026 },
    ],
    [
      'a title, then a chapter number whose SIF reference runs into a long run of digits',
      (n) => `Act 2018 (c. 5, SIF ${'1'.repeat(n)}x)`,
      { year: 2018 },
    ],
    [
      'a title, then a year-less Act number running into a long run of digits',
      (n) => `Act 2014 (asp ${'1'.repeat(n)}x)`,
      { year: 2014 },
    ],
    [
      'a title, then a Local Act chapter whose roman numeral runs into junk',
      (n) => `Act 2018 (c. ${'i'.repeat(n)}5)`,
      { year: 2018 },
    ],
    [
      'a Local Act chapter citation whose roman numeral runs into junk',
      (n) => `2007 c. ${'i'.repeat(n)}5`,
      { year: 2007 },
    ],
    [
      'one long line of titles closing on a Local Act chapter, ending in a break',
      (n) => `${fill('Act 2018 (c. ii) ', n)}\ny`,
      { year: 2018 },
    ],
    [
      'titles closing on a Local Act chapter with line breaks throughout',
      (n) => `${fill('Act 2018 (c. ii)  \r\n', n)}(c. ii)`,
      { year: 2018, suffix: { kind: 'series', type: 'ukla', number: '2' } },
    ],
    [
      'one long line of numbered titles ending in a break',
      (n) => `${fill('Act 2018 (c. 5) ', n)}\ny`,
      { year: 2018 },
    ],
    [
      'numbered titles with line breaks throughout',
      (n) => `${fill('Act 2018 (c. 5)  \r\n', n)}(c. 5)`,
      { year: 2018, suffix: { kind: 'chapter', number: '5' } },
    ],
    [
      'a title closing on a long run of Northern Ireland markers',
      (n) => `Act 2018 ${fill('(N.I.) ', n)}`,
      { year: 2018 },
    ],
    [
      'a title, then a Northern Ireland chapter running into a long run of digits ending in junk',
      (n) => `Act 2018 (c. ${'1'.repeat(n)}x (N.I.))`,
      { year: 2018 },
    ],
    [
      'a title, then a chapter running into a long run of digits ending in junk, then the Northern Ireland marker',
      (n) => `Act 2018 (c. ${'1'.repeat(n)}x) (N.I.)`,
      { year: 2018 },
    ],
    [
      'a Northern Ireland chapter citation running into a long run of digits ending in junk',
      (n) => `1985 c. ${'1'.repeat(n)}x (N.I.)`,
      { year: 1985 },
    ],
    [
      'a Northern Ireland chapter citation with a long number, in a year no Northern Ireland Act series covers',
      (n) => `1985 c. ${'1'.repeat(n)} (N.I.)`,
      {
        kind: 'unparsed',
        guidance: expect.stringMatching(/^No Northern Ireland Act series covers 1985: /),
      },
    ],
    [
      'one long line of titles closing on a Northern Ireland chapter, ending in a break',
      (n) => `${fill('Act 2018 (c. 5) (N.I.) ', n)}\ny`,
      { year: 2018 },
    ],
    [
      'titles closing on a Northern Ireland chapter with line breaks throughout',
      (n) => `${fill('Act 2018 (c. 5) (N.I.)  \r\n', n)}(c. 5) (N.I.)`,
      { year: 2018, suffix: { kind: 'series', type: 'nia', number: '5' } },
    ],
  ])(
    'reads a title and the number closing it in linear work and time from 5k to 320k characters: %s',
    (_name, make, parsed) => {
      expectLinearWork(
        parseCitation,
        make,
        (read) => {
          expect(read).toMatchObject({ kind: 'title', ...parsed });
          // A row naming no suffix reads none: the closing bracket stays in the title.
          if (!('suffix' in parsed)) expect(read).not.toHaveProperty('suffix');
        },
        TIMED,
      );
    },
    0,
  );

  /** A Local Act chapter of `m`s spells a thousand per letter, so the number read checks every letter was read. */
  it.each<[string, string, string, object]>([
    ['after a title', 'Act 2018 (c. ', ')', { kind: 'title', year: 2018 }],
    ['as a numbered citation', '2007 c. ', '', { kind: 'numbered', type: 'ukla', year: 2007 }],
  ])(
    'reads a long Local Act chapter %s in linear work and time from 5k to 320k characters',
    (_name, head, tail, parsed) => {
      const make = (n: number) => `${head}${'m'.repeat(n)}${tail}`;
      expectLinearWork(
        parseCitation,
        make,
        (read, input) => {
          expect(read).toMatchObject(parsed);
          expect(read.kind === 'title' ? read.suffix : read).toMatchObject({
            type: 'ukla',
            number: String((input.length - head.length - tail.length) * 1000),
          });
        },
        TIMED,
      );
    },
    0,
  );

  it.each<[string, (chars: number) => string]>([
    ['digit-led components ending in junk', (n) => `${fill('s 1 ', n)}x`],
    ['letter-prefixed components ending in junk', (n) => `${fill('Sch B1 ', n)}x`],
    ['roman components with a letter suffix ending in junk', (n) => `${fill('Pt XA ', n)}x`],
    ['single-capital components ending in junk', (n) => `${fill('Pt A ', n)}x`],
    ['comma-separated components ending in junk', (n) => `${fill('s 1, ', n)}x`],
    ['slashes between two letters', (n) => `x${'/'.repeat(n)}x`],
    [
      'bracketed sub-levels with long values ending in an open bracket',
      (n) => `s. 1${fill(' (123456789012345678)', n)}(`,
    ],
    ['one long line ending in a break', (n) => `${fill('s 1 ', n)}\ny`],
    ['line breaks throughout', (n) => `${fill('s 1  \r\n', n)}x`],
  ])(
    'normalizes a provision in linear work and time from 5k to 320k characters: %s',
    (_name, make) => {
      expectLinearWork(normalizeProvision, make, (path) => expect(path).toBeUndefined(), TIMED);
    },
    0,
  );

  /**
   * Bun's regex engine switches to a several-fold slower mode once one match
   * repeats a sub-level about fifty thousand times, so this shape is timed to
   * 80k characters, below the switch; the long-value shape above carries the
   * full span, and the count, which no engine mode moves, runs to 320k.
   */
  it('normalizes a provision in linear work from 5k to 320k characters and time from 5k to 80k: bracketed sub-levels ending in an open bracket', () => {
    const make = (n: number) => `s. 1${fill(' (1)', n)}(`;
    expectLinearWork(normalizeProvision, make, (path) => expect(path).toBeUndefined(), {
      timeTo: 80_000,
    });
  }, 0);

  /**
   * `unit` repeated, then `head`: every clause is read into the provision at
   * every size, so each call's provision holds one `path` per unit, a check
   * that fails a parse stopping short instead of reading the whole chain.
   */
  it.each<[string, string, string, string]>([
    ['a long "Part 2 of" chain', 'Part 2 of ', 'the Data Protection Act 2018', 'part/2'],
    ['a long "Appendix 1 to" chain', 'Appendix 1 to ', 'the UK GDPR', 'appendix/1'],
    ['one long line ending in a break', 'Part 2 of ', '\ny', 'part/2'],
    ['line breaks throughout', 'Part 2 of  \r\n', 'x', 'part/2'],
  ])(
    'reads a leading provision in linear work from 5k to 320k characters: %s',
    (_name, unit, head, path) => {
      expectLinearWork(
        parseCitation,
        (n) => `${fill(unit, n)}${head}`,
        (parsed, input) => {
          const clauses = (input.length - head.length) / unit.length;
          expect(parsed.kind === 'unparsed' ? undefined : parsed.provision?.length).toBe(
            clauses * (path.length + 1) - 1,
          );
        },
      );
    },
    0,
  );
});
