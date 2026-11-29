/**
 * @fileoverview Tests for item, provision, and version normalization: item
 * paths and legislation.gov.uk URIs (split into provision, version, language),
 * citation shorthand, enacted-keyword mapping, calendar validation, labels.
 * @module tests/services/legislation/provision-path.test
 */

import { describe, expect, it } from 'vitest';
import {
  isCalendarDate,
  isEnactedKeyword,
  normalizeProvision,
  offYearMadeDate,
  parseItemInput,
  provisionFromUri,
  provisionLabel,
  splitLeadingProvision,
  splitProvisionExtent,
  splitProvisionTail,
  versionSegment,
} from '@/services/legislation/provision-path.js';

describe('parseItemInput', () => {
  it('parses a full item path', () => {
    expect(parseItemInput('ukpga/2018/12')).toEqual({
      item: {
        path: 'ukpga/2018/12',
        type: 'ukpga',
        year: '2018',
        number: '12',
        full: true,
        regnal: false,
      },
    });
  });

  it.each([
    'https://www.legislation.gov.uk/id/ukpga/2018/12',
    'http://www.legislation.gov.uk/ukpga/2018/12',
    'legislation.gov.uk/ukpga/2018/12',
    'www.legislation.gov.uk/ukpga/2018/12/',
    'https://www.legislation.gov.uk/ukpga/2018/12/contents',
    'https://www.legislation.gov.uk/ukpga/2018/12/data.xml',
    'https://www.legislation.gov.uk/ukpga/2018/12?view=plain#top',
    '/ukpga/2018/12/',
    'UKPGA/2018/12',
  ])('accepts the item URI form %s', (input) => {
    expect(parseItemInput(input)?.item.path).toBe('ukpga/2018/12');
  });

  it('splits a provision, version, and Welsh language out of a URI', () => {
    expect(
      parseItemInput('http://www.legislation.gov.uk/ukpga/2018/12/section/45/enacted/data.xml'),
    ).toMatchObject({
      item: { path: 'ukpga/2018/12' },
      provision: 'section/45',
      version: 'enacted',
    });
    expect(parseItemInput('anaw/2016/1/section/1/welsh')).toMatchObject({
      provision: 'section/1',
      language: 'cy',
    });
    expect(parseItemInput('uksi/2019/419/regulation/5/made')).toMatchObject({
      provision: 'regulation/5',
      version: 'made',
    });
    expect(parseItemInput('ukpga/2018/12/section/45/2020-01-01')).toMatchObject({
      version: '2020-01-01',
    });
    expect(parseItemInput('ukpga/2018/12/section/45/prospective')?.version).toBe('prospective');
  });

  it('skips an extent segment inside a URI', () => {
    expect(parseItemInput('ukpga/2018/12/section/45/england+wales')).toMatchObject({
      provision: 'section/45',
      extent: 'england+wales',
    });
  });

  it.each([
    ['uksi/2013/2033/schedule/7/paragraph/15/ni', 'ni'],
    ['uksi/2013/2033/schedule/7/paragraph/15/NI', 'ni'],
    ['uksi/2013/2033/schedule/7/paragraph/15/=ni', 'ni'],
    ['uksi/2013/2033/schedule/7/paragraph/15/ni+england', 'england+ni'],
    ['uksi/2013/2033/schedule/7/paragraph/15/=Scotland+wales+England', 'england+wales+scotland'],
    ['uksi/2013/2033/schedule/7/paragraph/15/wales+ni+wales', 'wales+ni'],
  ])('normalizes the extent segment of %s to %s', (input, extent) => {
    expect(parseItemInput(input)).toMatchObject({
      item: { path: 'uksi/2013/2033' },
      provision: 'schedule/7/paragraph/15',
      extent,
    });
  });

  it('splits an extent beside a version, /welsh and /id, and reports none when absent', () => {
    expect(
      parseItemInput(
        'https://www.legislation.gov.uk/id/uksi/2013/2033/schedule/7/paragraph/15/ni/2024-05-17/data.xml',
      ),
    ).toEqual({
      item: expect.objectContaining({ path: 'uksi/2013/2033' }),
      provision: 'schedule/7/paragraph/15',
      extent: 'ni',
      version: '2024-05-17',
    });
    expect(parseItemInput('anaw/2016/1/section/1/wales/welsh')).toMatchObject({
      provision: 'section/1',
      extent: 'wales',
      language: 'cy',
    });
    expect(parseItemInput('uksi/2013/2033/schedule/7/paragraph/15')).not.toHaveProperty('extent');
    expect(parseItemInput('ukpga/2018/12/ni')).toMatchObject({
      item: { path: 'ukpga/2018/12' },
      extent: 'ni',
    });
  });

  it('parses regnal-year items as two year segments', () => {
    expect(parseItemInput('ukpga/Eliz2/3-4/19')?.item).toEqual({
      path: 'ukpga/Eliz2/3-4/19',
      type: 'ukpga',
      year: 'Eliz2/3-4',
      number: '19',
      full: true,
      regnal: true,
    });
    expect(parseItemInput('aep/Ann/6/11')?.item).toMatchObject({ year: 'Ann/6', regnal: true });
  });

  /** The four sessions a demise of the Crown split between two monarchs, as legislation.gov.uk serves them. */
  it.each([
    ['ukpga/Edw7and1Geo5/10/24', 'Edw7and1Geo5/10', '24'],
    ['ukpga/Geo5and1Edw8/26/49', 'Geo5and1Edw8/26', '49'],
    ['ukpga/Edw8and1Geo6/1/6', 'Edw8and1Geo6/1', '6'],
    ['ukpga/Geo6and1Eliz2/15-16/52', 'Geo6and1Eliz2/15-16', '52'],
  ])('parses the two-monarch regnal year of %s', (path, year, number) => {
    expect(parseItemInput(path)?.item).toEqual({
      path,
      type: 'ukpga',
      year,
      number,
      full: true,
      regnal: true,
    });
    expect(parseItemInput(`https://www.legislation.gov.uk/id/${path}/section/2/5`)).toMatchObject({
      item: { path, regnal: true },
      provision: 'section/2/5',
    });
    const session = path.split('/').slice(0, 3).join('/');
    expect(parseItemInput(session, { allowPartial: true })?.item).toMatchObject({
      path: session,
      full: false,
      regnal: true,
    });
  });

  it.each([
    'ukpga/Edw8and/1/6',
    'ukpga/Edw8andGeo6/1/6',
    'ukpga/Edw8and1/1/6',
    'ukpga/Edw8and1Geo6and1Geo7/1/6',
  ])('rejects the malformed regnal year in %s', (path) => {
    expect(parseItemInput(path, { allowPartial: true })).toBeUndefined();
  });

  it('accepts ISBN-numbered drafts and lower-case roman Local Act numbers', () => {
    expect(parseItemInput('ukdsi/2026/9780348287233')?.item).toMatchObject({
      number: '9780348287233',
      full: true,
    });
    expect(parseItemInput('ukla/1980/xliii')?.item.full).toBe(true);
  });

  it('returns partial paths only when allowed', () => {
    expect(parseItemInput('ukpga/2018')).toBeUndefined();
    expect(parseItemInput('ukpga/2018', { allowPartial: true })?.item).toEqual({
      path: 'ukpga/2018',
      type: 'ukpga',
      year: '2018',
      full: false,
      regnal: false,
    });
    expect(parseItemInput('uksi', { allowPartial: true })?.item).toMatchObject({
      path: 'uksi',
      full: false,
    });
  });

  it.each([
    'xyz/2018/12',
    'https://example.org/ukpga/2018/12',
    'https://www.legislation.gov.uk/id',
    'ukpga/2018/12/foo/1',
    'ukpga/2018/12/section',
    'ukpga/2018/12/introduction/2',
    'ukpga/twenty/12',
    '',
  ])('rejects %j', (input) => {
    expect(parseItemInput(input, { allowPartial: true })).toBeUndefined();
  });
});

describe('normalizeProvision', () => {
  it.each([
    ['s. 45(2)(f)', 'section/45/2/f'],
    ['s.45A', 'section/45A'],
    ['section 45', 'section/45'],
    ['s. 45 (2) (f)', 'section/45/2/f'],
    ['reg. 5', 'regulation/5'],
    ['art. 28(3)', 'article/28/3'],
    ['Article 28', 'article/28'],
    ['r. 7', 'rule/7'],
    ['r. 3.4', 'rule/3.4'],
    ['rule 3.4(2)(a)', 'rule/3.4/2/a'],
    ['r. 44.3A', 'rule/44.3A'],
    ['Sch. 2 para. 3(1)', 'schedule/2/paragraph/3/1'],
    ['Sch 2 para 3', 'schedule/2/paragraph/3'],
    ['Sch. 2 , para. 3', 'schedule/2/paragraph/3'],
    ['Sch. 2,, para. 3', 'schedule/2/paragraph/3'],
    ['Pt 3', 'part/3'],
    ['Part 3 Chapter 2', 'part/3/chapter/2'],
    ['Pt. 3 Ch. 2', 'part/3/chapter/2'],
    ['chapter IV', 'chapter/IV'],
    ['section/45/2/f', 'section/45/2/f'],
    ['/section/45/', 'section/45'],
    ['SECTION/45', 'section/45'],
    ['schedule/2/paragraph/3/1', 'schedule/2/paragraph/3/1'],
    ['part/3/chapter/1/crossheading/scope', 'part/3/chapter/1/crossheading/scope'],
    ['introduction', 'introduction'],
    ['INTRODUCTION', 'introduction'],
    ['Sch. 2A', 'schedule/2A'],
    ['s. 24ZA', 'section/24ZA'],
    ['Sch. 4ZZA', 'schedule/4ZZA'],
    ['Pt II Ch. I', 'part/II/chapter/I'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeProvision(input)).toBe(expected);
  });

  it.each([
    ['s. A6', 'section/A6'],
    ['s.A6', 'section/A6'],
    ['s. A6(1)(a)', 'section/A6/1/a'],
    ['Pt A1', 'part/A1'],
    ['Sch. ZA1', 'schedule/ZA1'],
    ['Sch. AA1', 'schedule/AA1'],
    ['Sch. A1A', 'schedule/A1A'],
    ['Sch. B1 para. 14', 'schedule/B1/paragraph/14'],
    ['Schedule B1 paragraph 14(1)', 'schedule/B1/paragraph/14/1'],
    ['Sch. 2 para. A1', 'schedule/2/paragraph/A1'],
    ['Pt IX Ch. A1', 'part/IX/chapter/A1'],
    ['Sch. C1', 'schedule/C1'],
    ['Pt I1', 'part/I1'],
    ['Pt XA', 'part/XA'],
    ['Ch. VA', 'chapter/VA'],
    ['Ch. VIIA', 'chapter/VIIA'],
    ['Pt IX Ch. IA', 'part/IX/chapter/IA'],
  ])('reads the letter-prefixed or suffixed value of %s → %s', (input, expected) => {
    expect(normalizeProvision(input)).toBe(expected);
  });

  it.each([
    'foo 3',
    's.',
    '',
    '   ',
    'section/45/foo bar',
    'section/',
    'section/schedule/2',
    'introduction/1',
    'para. 3 of Sch. 2',
    'r. 3.',
    'r. 3..4',
    'constructor 1',
    's. 1 constructor 2',
    's. a6',
    'sch b1 para 14',
    'sA6',
    'SchB1',
  ])('rejects %j', (input) => {
    expect(normalizeProvision(input)).toBeUndefined();
  });
});

describe('splitProvisionExtent', () => {
  it.each([
    ['schedule/7/paragraph/15/ni', { provision: 'schedule/7/paragraph/15', extent: 'ni' }],
    ['schedule/7/paragraph/15/NI', { provision: 'schedule/7/paragraph/15', extent: 'ni' }],
    ['section/13/england', { provision: 'section/13', extent: 'england' }],
    ['section/13', { provision: 'section/13' }],
    ['introduction', { provision: 'introduction' }],
  ])('splits %s', (path, expected) => {
    expect(splitProvisionExtent(path)).toEqual(expected);
  });
});

describe('splitProvisionTail', () => {
  it.each([
    ['Data Protection Act 2018 s. 45', 'Data Protection Act 2018', 'section/45'],
    ['Data Protection Act 2018, s. 45(2)(f)', 'Data Protection Act 2018', 'section/45/2/f'],
    ['S.I. 2019/419 reg. 5', 'S.I. 2019/419', 'regulation/5'],
    ['Regulation (EU) 2016/679 art. 28', 'Regulation (EU) 2016/679', 'article/28'],
    [
      'Data Protection Act 2018 Sch. 2 para. 3(1)',
      'Data Protection Act 2018',
      'schedule/2/paragraph/3/1',
    ],
    ['Civil Procedure Rules 1998 r. 3.4', 'Civil Procedure Rules 1998', 'rule/3.4'],
  ])('%s', (citation, head, provision) => {
    expect(splitProvisionTail(citation)).toEqual({ head, provision });
  });

  it.each([
    'Human Rights Act 1998',
    'Civil Partnership Act 2004',
    'Parliament Act 1911',
    'Data Protection Regulations 2018',
  ])('leaves a title without a provision tail untouched: %s', (citation) => {
    expect(splitProvisionTail(citation)).toEqual({ head: citation });
  });

  it('reads no provision from a tail naming an Object.prototype member', () => {
    expect(splitProvisionTail('Data Protection Act 2018 s. 1 constructor 2')).toEqual({
      head: 'Data Protection Act 2018 s. 1 constructor 2',
    });
  });
});

describe('splitLeadingProvision', () => {
  it.each([
    ['section 45 of the Data Protection Act 2018', 'Data Protection Act 2018', 'section/45'],
    ['s. 45(2)(f) of 2018 c. 12', '2018 c. 12', 'section/45/2/f'],
    ['Article 28 of the UK GDPR', 'UK GDPR', 'article/28'],
    [
      'Sch. 2 para. 3 of The Data Protection Act 2018',
      'Data Protection Act 2018',
      'schedule/2/paragraph/3',
    ],
    [
      'section 1 of the Representation of the People Act 1983',
      'Representation of the People Act 1983',
      'section/1',
    ],
  ])('%s', (citation, head, provision) => {
    expect(splitLeadingProvision(citation)).toEqual({ head, provision });
  });

  it.each([
    'Representation of the People Act 1983',
    'Rules of the Supreme Court 1965',
    'section 45 of',
    'Data Protection Act 2018 s. 45',
    'foo 3 of the Data Protection Act 2018',
  ])('leaves %j untouched', (citation) => {
    expect(splitLeadingProvision(citation)).toEqual({ head: citation });
  });
});

describe('versions and dates', () => {
  it('maps enacted and its synonyms to the type’s own keyword', () => {
    expect(versionSegment('current', 'ukpga')).toBeUndefined();
    expect(versionSegment('enacted', 'ukpga')).toBe('enacted');
    expect(versionSegment('enacted', 'uksi')).toBe('made');
    expect(versionSegment('made', 'ukpga')).toBe('enacted');
    expect(versionSegment('enacted', 'eur')).toBe('adopted');
    expect(versionSegment('created', 'ukdsi')).toBe('created');
    expect(versionSegment('2020-01-31', 'ukpga')).toBe('2020-01-31');
  });

  it('isEnactedKeyword', () => {
    expect(isEnactedKeyword('made')).toBe(true);
    expect(isEnactedKeyword('adopted')).toBe(true);
    expect(isEnactedKeyword('current')).toBe(false);
    expect(isEnactedKeyword(undefined)).toBe(false);
  });

  it.each([
    ['2019-02-28', true],
    ['2020-02-29', true],
    ['2019-02-29', false],
    ['2019-02-30', false],
    ['2019-13-01', false],
    ['2019-04-31', false],
    ['2019-1-1', false],
    ['20190101', false],
  ])('isCalendarDate(%s) = %s', (value, expected) => {
    expect(isCalendarDate(value)).toBe(expected);
  });
});

describe('offYearMadeDate', () => {
  it.each([
    ['a recorded date three years early', 'ukpga/1986/45', '1983-07-25', '1986'],
    ['a recorded date two years late', 'ukpga/1986/67', '1988-12-18', '1986'],
    ['1 January of the next year', 'ukpga/1986/68', '1987-01-01', '1986'],
    ['a Church Measure', 'ukcm/2005/1', '2004-03-24', '2005'],
    ['a statutory instrument', 'uksi/2019/419', '2018-12-31', '2019'],
    [
      'an identifier URI in capitals',
      'https://www.legislation.gov.uk/id/UKPGA/1986/45',
      '1983-07-25',
      '1986',
    ],
  ])('flags %s: %s made %s → %s', (_case, path, madeDate, year) => {
    expect(offYearMadeDate(path, madeDate)).toBe(year);
  });

  it.each([
    ['a made date in the path year', 'ukpga/2018/12', '2018-05-23'],
    ['31 December of the path year', 'uksi/2019/1434', '2019-12-31'],
    ['an EU regulation numbered by its Official Journal year', 'eur/2005/1', '2004-12-22'],
    ['an EU directive', 'eudr/2019/1', '2018-12-11'],
    ['an EU decision', 'eudn/2020/13', '2019-12-19'],
    ['a regnal path', 'ukpga/Geo6/14-15/15', '1950-02-15'],
    ['no made date', 'ukpga/1986/45', undefined],
    ['a made date that is not a calendar date', 'ukpga/1986/45', '1983-07-25\n## Made'],
    ['an impossible date', 'ukpga/1986/45', '1983-02-30'],
    ['a partial path', 'ukpga/1986', '1983-07-25'],
    ['a path whose number is not a number', 'ukpga/2018/12`<b>', '2017-01-01'],
    ['an unknown type', 'xyz/1986/45', '1983-07-25'],
  ])('passes %s: %s made %s', (_case, path, madeDate) => {
    expect(offYearMadeDate(path, madeDate)).toBeUndefined();
  });
});

describe('labels', () => {
  it.each([
    ['section/45/2/f', 'Section 45(2)(f)'],
    ['regulation/5', 'Regulation 5'],
    ['schedule/2/paragraph/3/1', 'Schedule 2 paragraph 3(1)'],
    ['part/3/chapter/2', 'Part 3 Chapter 2'],
    ['introduction', 'Introduction'],
    ['part/3/chapter/1/crossheading/scope', 'Part 3 Chapter 1 Cross-heading scope'],
  ])('provisionLabel(%s)', (path, label) => {
    expect(provisionLabel(path)).toBe(label);
  });

  it('provisionFromUri strips version and language relative to the item', () => {
    expect(
      provisionFromUri(
        'http://www.legislation.gov.uk/uksi/2019/419/regulation/1/made',
        'uksi/2019/419',
      ),
    ).toBe('regulation/1');
    expect(
      provisionFromUri('http://www.legislation.gov.uk/anaw/2016/1/section/1/welsh', 'anaw/2016/1'),
    ).toBe('section/1');
    /** An outline entry for one of a provision's separate per-extent texts keeps the provision's path. */
    expect(
      provisionFromUri(
        'http://www.legislation.gov.uk/uksi/2013/2033/schedule/7/paragraph/15/england+wales+scotland',
        'uksi/2013/2033',
      ),
    ).toBe('schedule/7/paragraph/15');
    expect(
      provisionFromUri('http://www.legislation.gov.uk/ukpga/2018/12/section/1', 'ukpga/2018/13'),
    ).toBeUndefined();
    expect(provisionFromUri(undefined, 'ukpga/2018/12')).toBeUndefined();
  });
});
