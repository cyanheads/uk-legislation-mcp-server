/**
 * @fileoverview Tests for uklaw_lookup_citation over the recorded upstream:
 * numbered citations through the listing feed, short titles through `/id?title=`
 * (301, 300 with exact match or candidates, 404), URIs (calendar and regnal),
 * provision confirmation by fetching the provision document (never `/id`),
 * degraded answers when later requests cannot start, and both result surfaces.
 * @module tests/mcp-server/tools/definitions/lookup-citation.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { getDocumentTool } from '@/mcp-server/tools/definitions/get-document.tool.js';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/lookup-citation.tool.js';
import { ATTRIBUTION_LINES } from '@/services/legislation/reference-data.js';
import { ResponseCache } from '@/services/legislation/response-cache.js';
import {
  clml,
  contentText,
  createUpstream,
  errorOf,
  feed,
  fixture,
  gatedPacer,
  multipleChoices,
  notFound,
  ok,
  type Route,
  redirect,
  routes,
  status,
  testClock,
  thrown,
} from '../../../helpers/upstream.js';

const NUMBER_DPA = '/ukpga/2018/data.feed?number=12';
const S45 = '/ukpga/2018/12/section/45/data.xml';

const dpaNumber = (): Route => ({ path: NUMBER_DPA, respond: feed('number-ukpga-2018-12.feed') });

async function lookup(citation: string) {
  const ctx = createMockContext({ errors: lookupCitationTool.errors });
  return lookupCitationTool.handler(lookupCitationTool.input.parse({ citation }), ctx);
}

describe('numbered citations', () => {
  it('resolves 2018 c. 12 through the listing feed', async () => {
    const up = createUpstream([dpaNumber()]);
    const result = await lookup('2018 c. 12');
    expect(result).toEqual({
      found: true,
      parsed: { kind: 'numbered', type: 'ukpga', year: '2018', number: '12' },
      item: 'ukpga/2018/12',
      id_uri: 'https://www.legislation.gov.uk/id/ukpga/2018/12',
      document_uri: 'https://www.legislation.gov.uk/ukpga/2018/12',
      title: 'Data Protection Act 2018',
      type: 'ukpga',
      type_label: 'UK Public General Acts',
      year: 2018,
      number: '12',
      made_date: '2018-05-23',
      attribution: [ATTRIBUTION_LINES.ogl],
    });
    expect(up.paths()).toEqual([NUMBER_DPA]);
  });

  it('confirms a provision by fetching its document, never through /id', async () => {
    const up = createUpstream([
      dpaNumber(),
      { path: S45, respond: clml('ukpga-2018-12-section-45.xml') },
    ]);
    const result = await lookup('2018 c. 12 s. 45');
    expect(result).toMatchObject({
      found: true,
      item: 'ukpga/2018/12',
      provision_path: 'section/45',
      provision_uri: 'https://www.legislation.gov.uk/id/ukpga/2018/12/section/45',
      provision_found: true,
    });
    expect(result.guidance).toBeUndefined();
    expect(up.paths()).toEqual([NUMBER_DPA, S45]);
    expect(up.paths().some((p) => p.startsWith('/id/'))).toBe(false);
  });

  it('reports the provision path the check is redirected to, on both surfaces', async () => {
    const ALIAS = '/ukpga/2018/12/article/45/data.xml';
    const up = createUpstream([
      dpaNumber(),
      { path: ALIAS, respond: redirect(303, S45) },
      { path: S45, respond: clml('ukpga-2018-12-section-45.xml') },
    ]);
    const result = await runToolContract(lookupCitationTool, { citation: '2018 c. 12 art. 45' });
    expect(up.paths()).toEqual([NUMBER_DPA, ALIAS, S45]);
    const guidance =
      'legislation.gov.uk serves article/45 of ukpga/2018/12 at section/45, which provision_path reports.';
    expect(result.structuredContent).toMatchObject({
      found: true,
      parsed: { provision: 'article/45' },
      provision_path: 'section/45',
      provision_uri: 'https://www.legislation.gov.uk/id/ukpga/2018/12/section/45',
      provision_found: true,
      guidance,
    });
    const text = contentText(result);
    expect(text).toContain(
      '`section/45` (https://www.legislation.gov.uk/id/ukpga/2018/12/section/45)',
    );
    expect(text).toContain(guidance);
  });

  it('reports a provision the current version does not hold as provision_found false', async () => {
    createUpstream([
      dpaNumber(),
      { path: '/ukpga/2018/12/section/999/data.xml', respond: notFound() },
    ]);
    const result = await lookup('2018 c. 12 s. 999');
    expect(result).toMatchObject({
      found: true,
      provision_path: 'section/999',
      provision_found: false,
    });
    expect(result.guidance).toContain('no provision at section/999');
  });

  it('warms the cache so the next document read for that provision costs no request', async () => {
    const up = createUpstream([
      dpaNumber(),
      { path: S45, respond: clml('ukpga-2018-12-section-45.xml') },
    ]);
    await lookup('2018 c. 12 s. 45');
    const requestsAfterLookup = up.paths().length;
    const ctx = createMockContext({ errors: getDocumentTool.errors });
    const doc = await getDocumentTool.handler(
      getDocumentTool.input.parse({ item: 'ukpga/2018/12', provision: 'section/45' }),
      ctx,
    );
    expect(doc.kind).toBe('full');
    expect(up.paths()).toHaveLength(requestsAfterLookup);
  });

  it('follows an unrevised instrument’s 307 when confirming its provision', async () => {
    const up = createUpstream(
      routes(
        ['/uksi/2002/data.feed?number=808', feed('number-uksi-2002-808.feed')],
        [
          '/wsi/2002/808/article/1/data.xml',
          redirect(307, '/wsi/2002/808/article/1/made/data.xml'),
        ],
        ['/wsi/2002/808/article/1/made/data.xml', clml('uksi-1986-1078-regulation-1.xml')],
      ),
    );
    const result = await lookup('S.I. 2002/808 (W. 89) art. 1');
    expect(result).toMatchObject({ found: true, item: 'wsi/2002/808', provision_found: true });
    expect(up.paths()).toEqual([
      '/uksi/2002/data.feed?number=808',
      '/wsi/2002/808/article/1/data.xml',
      '/wsi/2002/808/article/1/made/data.xml',
    ]);
  });

  it('returns the canonical Welsh item for an S.I. number that is Welsh', async () => {
    createUpstream([
      { path: '/uksi/2002/data.feed?number=808', respond: feed('number-uksi-2002-808.feed') },
    ]);
    const result = await lookup('S.I. 2002/808 (W. 89)');
    expect(result).toMatchObject({
      found: true,
      parsed: { kind: 'numbered', type: 'uksi', year: '2002', number: '808' },
      item: 'wsi/2002/808',
      type: 'wsi',
      type_label: 'Wales Statutory Instruments',
      title_cy: expect.stringContaining('Gorchymyn Awdurdodau Lleol'),
      made_date: '2002-03-21',
    });
  });

  it('lists candidates when a number matches several items (pre-1963 regnal Acts)', async () => {
    createUpstream([
      { path: '/ukpga/1955/data.feed?number=19', respond: feed('number-ukpga-1955-19.feed') },
    ]);
    const result = await lookup('1955 c. 19');
    expect(result).toMatchObject({
      found: false,
      candidates: [
        {
          item: 'ukpga/Eliz2/4-5/19',
          id_uri: 'https://www.legislation.gov.uk/id/ukpga/Eliz2/4-5/19',
        },
        {
          item: 'ukpga/Eliz2/3-4/19',
          id_uri: 'https://www.legislation.gov.uk/id/ukpga/Eliz2/3-4/19',
        },
      ],
    });
    expect(result.guidance).toContain('2 items carry this number');
    expect(result.item).toBeUndefined();
  });

  it('misses an unknown number with guidance, not an error', async () => {
    createUpstream([
      { path: '/uksi/2019/data.feed?number=99999', respond: feed('search-zero-hits.feed') },
    ]);
    const result = await lookup('S.I. 2019/99999');
    expect(result.found).toBe(false);
    expect(result.guidance).toMatch(/No UK Statutory Instruments item is numbered 2019\/99999/);
  });

  it('misses a number whose listing feed answers 404, on both surfaces, not an error', async () => {
    createUpstream([{ path: '/ukpga/2018/data.feed?number=9999', respond: notFound() }]);
    const result = await runToolContract(lookupCitationTool, { citation: '2018 c. 9999' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      found: false,
      guidance: expect.stringContaining('No UK Public General Acts item is numbered 2018/9999'),
    });
    expect(contentText(result)).toContain('No UK Public General Acts item is numbered 2018/9999');
  });
});

describe('short titles', () => {
  it('resolves a unique title (301) and hydrates it from the listing feed', async () => {
    const up = createUpstream([
      {
        path: '/id?title=Data%20Protection%20Act%202018',
        respond: redirect(301, '/id/ukpga/2018/12'),
      },
      dpaNumber(),
    ]);
    const result = await lookup('Data Protection Act 2018');
    expect(result).toMatchObject({
      found: true,
      parsed: { kind: 'title', title: 'Data Protection Act 2018', year: '2018' },
      item: 'ukpga/2018/12',
      title: 'Data Protection Act 2018',
      made_date: '2018-05-23',
    });
    expect(up.paths()).toEqual(['/id?title=Data%20Protection%20Act%202018', NUMBER_DPA]);
  });

  describe('an item whose made_date falls outside the year in its path', () => {
    const TITLE_INSOLVENCY = '/id?title=Insolvency%20Act%201986';
    /** The Insolvency Act 1986's listing entry (live, 2026-11-29) records its enactment as 1983-07-25. */
    const NUMBER_INSOLVENCY = '/ukpga/1986/data.feed?number=45';
    const DISCLOSURE =
      'made_date 1983-07-25 falls outside 1986, the year in the item path. legislation.gov.uk records some made and enacted dates in the wrong year, in documents as well as listings.';
    const insolvency = (...more: [string, Response][]) =>
      createUpstream(
        routes(
          [TITLE_INSOLVENCY, redirect(301, '/id/ukpga/1986/45')],
          [NUMBER_INSOLVENCY, feed('number-ukpga-1986-45.feed')],
          ...more,
        ),
      );

    it('keeps the recorded made_date and discloses it in guidance, on both surfaces', async () => {
      const up = insolvency();
      const result = await runToolContract(lookupCitationTool, { citation: 'Insolvency Act 1986' });
      expect(up.paths()).toEqual([TITLE_INSOLVENCY, NUMBER_INSOLVENCY]);
      expect(result.structuredContent).toMatchObject({
        found: true,
        item: 'ukpga/1986/45',
        title: 'Insolvency Act 1986',
        year: 1986,
        made_date: '1983-07-25',
        guidance: DISCLOSURE,
      });
      const text = contentText(result);
      expect(text).toContain('Made/enacted: 1983-07-25');
      expect(text).toContain(`**Guidance:** ${DISCLOSURE}`);
    });

    it('puts the disclosure before the provision check’s guidance, on both surfaces', async () => {
      insolvency(['/ukpga/1986/45/section/999/data.xml', notFound()]);
      const result = await runToolContract(lookupCitationTool, {
        citation: 'Insolvency Act 1986 s. 999',
      });
      const guidance = `${DISCLOSURE} ukpga/1986/45 has no provision at section/999 in its current version. Call uklaw_get_document with item ukpga/1986/45 and no provision to list its provision paths.`;
      expect(result.structuredContent).toMatchObject({
        found: true,
        provision_found: false,
        guidance,
      });
      expect(contentText(result)).toContain(`**Guidance:** ${guidance}`);
    });

    it('follows the chapter-number line when the title did not resolve', async () => {
      createUpstream(
        routes(
          ['/id?title=Insolvncy%20Act%201986', notFound()],
          [NUMBER_INSOLVENCY, feed('number-ukpga-1986-45.feed')],
        ),
      );
      const result = await lookup('Insolvncy Act 1986 (c. 45)');
      expect(result).toMatchObject({ found: true, item: 'ukpga/1986/45', made_date: '1983-07-25' });
      expect(result.guidance).toBe(
        `"Insolvncy Act 1986" did not resolve as a short title; the item was found by its chapter number, 1986 c. 45. ${DISCLOSURE}`,
      );
    });
  });

  it('picks the one exact match from a 300 list, ignoring case and a leading "The"', async () => {
    createUpstream([
      {
        path: '/id?title=the%20data%20protection%20act%202018',
        respond: multipleChoices('id-title-300'),
      },
      dpaNumber(),
    ]);
    const result = await lookup('the data protection act 2018');
    expect(result).toMatchObject({
      found: true,
      item: 'ukpga/2018/12',
      title: 'Data Protection Act 2018',
    });
  });

  it('matches a candidate carrying a trailing "(repealed)" note, without hydrating a regnal item', async () => {
    const up = createUpstream([
      {
        path: '/id?title=Air%20Force%20Act%201955',
        respond: multipleChoices('id-ukpga-1955-19-300'),
      },
    ]);
    const result = await lookup('Air Force Act 1955');
    expect(result).toMatchObject({
      found: true,
      item: 'ukpga/Eliz2/3-4/19',
      title: 'Air Force Act 1955 (repealed)',
      type: 'ukpga',
      number: '19',
    });
    expect(result.year).toBeUndefined();
    expect(up.paths()).toHaveLength(1);
  });

  it('resolves a title that redirects to a regnal year two monarchs shared, and confirms its provision', async () => {
    const title = '/id?title=Public%20Order%20Act%201936';
    const s1 = '/ukpga/Edw8and1Geo6/1/6/section/1/data.xml';
    const up = createUpstream([
      { path: title, respond: redirect(301, '/id/ukpga/Edw8and1Geo6/1/6') },
      { path: s1, respond: ok('<Legislation/>') },
    ]);
    const result = await lookup('Public Order Act 1936 s. 1');
    expect(result).toMatchObject({
      found: true,
      item: 'ukpga/Edw8and1Geo6/1/6',
      id_uri: 'https://www.legislation.gov.uk/id/ukpga/Edw8and1Geo6/1/6',
      type: 'ukpga',
      number: '6',
      provision_path: 'section/1',
      provision_found: true,
    });
    expect(up.paths()).toEqual([title, s1]);
  });

  it('returns the candidates of an ambiguous title', async () => {
    createUpstream([
      { path: '/id?title=Data%20Protection%20Act', respond: multipleChoices('id-title-300') },
    ]);
    const result = await lookup('Data Protection Act');
    expect(result.found).toBe(false);
    expect(result.candidates).toHaveLength(20);
    expect(result.candidates).toContainEqual({
      item: 'ukpga/2018/12',
      id_uri: 'https://www.legislation.gov.uk/id/ukpga/2018/12',
      title: 'Data Protection Act 2018',
    });
    expect(result.guidance).toContain('20 items match "Data Protection Act"');
    expect(result.attribution).toEqual([ATTRIBUTION_LINES.ogl, ATTRIBUTION_LINES.eu]);
  });

  it('misses an unknown title with routing guidance', async () => {
    createUpstream([{ path: '/id?title=Widget%20Licensing%20Act', respond: notFound() }]);
    const result = await lookup('Widget Licensing Act');
    expect(result).toMatchObject({
      found: false,
      parsed: { kind: 'title', title: 'Widget Licensing Act' },
    });
    expect(result.guidance).toContain('uklaw_search_legislation');
  });

  it.each(['constructor', '__proto__'])(
    'looks up %j as a short title, on both surfaces',
    async (citation) => {
      const path = `/id?title=${citation}`;
      const up = createUpstream([{ path, respond: notFound() }]);
      const result = await runToolContract(lookupCitationTool, { citation });
      expect(up.paths()).toEqual([path]);
      expect(result.structuredContent).toMatchObject({
        found: false,
        parsed: { kind: 'title', title: citation },
        guidance: `No item has the short title "${citation}". Call uklaw_search_legislation with title set to its distinctive words.`,
      });
      const text = contentText(result);
      expect(text).toContain('No item has the short title');
      expect(text).not.toContain('undefined');
    },
  );

  it('misses when the title resolves to something that is not a full item', async () => {
    createUpstream([
      { path: '/id?title=Finance%20Acts', respond: redirect(301, '/id/ukpga/2018') },
    ]);
    const result = await lookup('Finance Acts');
    expect(result.found).toBe(false);
    expect(result.guidance).toContain('could not resolve');
  });
});

describe('written citation forms', () => {
  const TITLE_DPA = '/id?title=Data%20Protection%20Act%202018';
  const TITLE_TYPO = '/id?title=Data%20Protecton%20Act%202018';
  const TITLE_AIR_FORCE = '/id?title=Air%20Force%20Act%201955';
  const NUMBER_1955_19 = '/ukpga/1955/data.feed?number=19';
  const NUMBER_GDPR = '/eur/2016/data.feed?number=679';
  const ART28 = '/eur/2016/679/article/28/data.xml';

  it('reads a leading provision followed by "of the" and confirms it, on both surfaces', async () => {
    const up = createUpstream([
      { path: TITLE_DPA, respond: redirect(301, '/id/ukpga/2018/12') },
      dpaNumber(),
      { path: S45, respond: clml('ukpga-2018-12-section-45.xml') },
    ]);
    const result = await runToolContract(lookupCitationTool, {
      citation: 'section 45 of the Data Protection Act 2018',
    });
    expect(result.structuredContent).toMatchObject({
      found: true,
      parsed: {
        kind: 'title',
        title: 'Data Protection Act 2018',
        year: '2018',
        provision: 'section/45',
      },
      item: 'ukpga/2018/12',
      provision_path: 'section/45',
      provision_found: true,
    });
    const text = contentText(result);
    expect(text).toContain(
      '**Parsed:** kind title, year 2018, title "Data Protection Act 2018", provision section/45',
    );
    expect(text).toContain('- Item: `ukpga/2018/12`');
    expect(text).toContain('exists in the current version (provision_found: true)');
    expect(up.paths()).toEqual([TITLE_DPA, NUMBER_DPA, S45]);
    expect(up.unhandled).toEqual([]);
  });

  it('requests the path of a letter-prefixed Schedule in a provision tail, on both surfaces', async () => {
    const TITLE_IA = '/id?title=Insolvency%20Act%201986';
    const NUMBER_IA = '/ukpga/1986/data.feed?number=45';
    const SCH_B1_14 = '/ukpga/1986/45/schedule/B1/paragraph/14/data.xml';
    const up = createUpstream(
      routes(
        [TITLE_IA, redirect(301, '/id/ukpga/1986/45')],
        [NUMBER_IA, feed('search-zero-hits.feed')],
        [SCH_B1_14, ok('<Legislation/>')],
      ),
    );
    const result = await runToolContract(lookupCitationTool, {
      citation: 'Insolvency Act 1986 Sch. B1 para. 14',
    });
    expect(result.structuredContent).toMatchObject({
      found: true,
      parsed: {
        kind: 'title',
        title: 'Insolvency Act 1986',
        year: '1986',
        provision: 'schedule/B1/paragraph/14',
      },
      item: 'ukpga/1986/45',
      provision_path: 'schedule/B1/paragraph/14',
      provision_uri: 'https://www.legislation.gov.uk/id/ukpga/1986/45/schedule/B1/paragraph/14',
      provision_found: true,
    });
    const text = contentText(result);
    expect(text).toContain(
      '**Parsed:** kind title, year 1986, title "Insolvency Act 1986", provision schedule/B1/paragraph/14',
    );
    expect(text).toContain('- Provision: `schedule/B1/paragraph/14`');
    expect(up.paths()).toEqual([TITLE_IA, NUMBER_IA, SCH_B1_14]);
    expect(up.unhandled).toEqual([]);
  });

  it('nests a provision "of" a Schedule "to" its item under that Schedule, on both surfaces', async () => {
    const SCH2_3 = '/ukpga/2018/12/schedule/2/paragraph/3/data.xml';
    const up = createUpstream([
      { path: TITLE_DPA, respond: redirect(301, '/id/ukpga/2018/12') },
      dpaNumber(),
      { path: SCH2_3, respond: ok('<Legislation/>') },
    ]);
    const result = await runToolContract(lookupCitationTool, {
      citation: 'paragraph 3 of Schedule 2 to the Data Protection Act 2018',
    });
    expect(result.structuredContent).toMatchObject({
      found: true,
      parsed: {
        kind: 'title',
        title: 'Data Protection Act 2018',
        year: '2018',
        provision: 'schedule/2/paragraph/3',
      },
      item: 'ukpga/2018/12',
      provision_path: 'schedule/2/paragraph/3',
      provision_found: true,
    });
    const text = contentText(result);
    expect(text).toContain(
      '**Parsed:** kind title, year 2018, title "Data Protection Act 2018", provision schedule/2/paragraph/3',
    );
    expect(text).toContain('- Provision: `schedule/2/paragraph/3`');
    expect(up.paths()).toEqual([TITLE_DPA, NUMBER_DPA, SCH2_3]);
    expect(up.unhandled).toEqual([]);
  });

  it('resolves the UK GDPR through the listing feed of Regulation (EU) 2016/679, on both surfaces', async () => {
    const up = createUpstream([
      { path: NUMBER_GDPR, respond: feed('number-eur-2016-679.feed') },
      { path: ART28, respond: clml('eur-2016-679-article-28.xml') },
    ]);
    const result = await runToolContract(lookupCitationTool, { citation: 'UK GDPR art. 28' });
    expect(result.structuredContent).toMatchObject({
      found: true,
      parsed: {
        kind: 'numbered',
        type: 'eur',
        year: '2016',
        number: '679',
        provision: 'article/28',
      },
      item: 'eur/2016/679',
      type: 'eur',
      title: expect.stringContaining('(United Kingdom General Data Protection Regulation)'),
      provision_path: 'article/28',
      provision_found: true,
    });
    expect((result.structuredContent as { guidance?: string }).guidance).toBeUndefined();
    const text = contentText(result);
    expect(text).toContain(
      '**Parsed:** kind numbered, type eur, year 2016, number 679, provision article/28',
    );
    expect(text).toContain('- Item: `eur/2016/679`');
    expect(text).toContain('United Kingdom General Data Protection Regulation');
    expect(text).toContain(ATTRIBUTION_LINES.eu);
    expect(up.paths()).toEqual([NUMBER_GDPR, ART28]);
    expect(up.unhandled).toEqual([]);
  });

  it.each([
    [
      'Council Regulation (EC) No 1/2003',
      '/eur/2003/data.feed?number=1',
      { type: 'eur', year: '2003', number: '1' },
    ],
    [
      'Commission Implementing Regulation (EU) 2019/947',
      '/eur/2019/data.feed?number=947',
      { type: 'eur', year: '2019', number: '947' },
    ],
    [
      '2016 c. 5 (N.I.)',
      '/nia/2016/data.feed?number=5',
      { type: 'nia', year: '2016', number: '5' },
    ],
  ])('reads %s as a numbered citation, with no title lookup', async (citation, path, parsed) => {
    const up = createUpstream([{ path, respond: feed('search-zero-hits.feed') }]);
    const result = await lookup(citation);
    expect(result).toMatchObject({ found: false, parsed: { kind: 'numbered', ...parsed } });
    expect(up.paths()).toEqual([path]);
    expect(up.unhandled).toEqual([]);
  });

  it('requests a dotted rule number as its provision path', async () => {
    const up = createUpstream(
      routes(
        ['/id?title=Civil%20Procedure%20Rules%201998', redirect(301, '/id/uksi/1998/3132')],
        ['/uksi/1998/data.feed?number=3132', feed('search-zero-hits.feed')],
        ['/uksi/1998/3132/rule/3.4/data.xml', notFound()],
      ),
    );
    const result = await lookup('Civil Procedure Rules 1998 r. 3.4');
    expect(result).toMatchObject({
      found: true,
      parsed: { kind: 'title', title: 'Civil Procedure Rules 1998', provision: 'rule/3.4' },
      item: 'uksi/1998/3132',
      provision_path: 'rule/3.4',
      provision_uri: 'https://www.legislation.gov.uk/id/uksi/1998/3132/rule/3.4',
    });
    expect(up.paths()).toEqual([
      '/id?title=Civil%20Procedure%20Rules%201998',
      '/uksi/1998/data.feed?number=3132',
      '/uksi/1998/3132/rule/3.4/data.xml',
    ]);
    expect(up.unhandled).toEqual([]);
  });

  it('strips a trailing chapter number before the title lookup and echoes it, on both surfaces', async () => {
    const up = createUpstream([
      { path: TITLE_DPA, respond: redirect(301, '/id/ukpga/2018/12') },
      dpaNumber(),
    ]);
    const result = await runToolContract(lookupCitationTool, {
      citation: 'Data Protection Act 2018 (c. 12)',
    });
    expect(result.structuredContent).toMatchObject({
      found: true,
      parsed: {
        kind: 'title',
        type: 'ukpga',
        year: '2018',
        number: '12',
        title: 'Data Protection Act 2018',
      },
      item: 'ukpga/2018/12',
      title: 'Data Protection Act 2018',
    });
    expect((result.structuredContent as { guidance?: string }).guidance).toBeUndefined();
    expect(contentText(result)).toContain(
      '**Parsed:** kind title, type ukpga, year 2018, number 12, title "Data Protection Act 2018"',
    );
    expect(up.paths()).toEqual([TITLE_DPA, NUMBER_DPA]);
  });

  describe('a title whose chapter names another item', () => {
    const TITLE_HRA = '/id?title=Human%20Rights%20Act%201998';
    const NUMBER_1998_42 = '/ukpga/1998/data.feed?number=42';
    const NUMBER_1998_29 = '/ukpga/1998/data.feed?number=29';
    const TITLE_JUSTICE_NI = '/id?title=Justice%20Act%20(Northern%20Ireland)%202016';
    const NUMBER_NIA_21 = '/nia/2016/data.feed?number=21';
    const NUMBER_NIA_5 = '/nia/2016/data.feed?number=5';
    const TITLE_ARMY = '/id?title=Army%20Act%201955';
    const idUri = (item: string) => `https://www.legislation.gov.uk/id/${item}`;
    const HRA = {
      item: 'ukpga/1998/42',
      id_uri: idUri('ukpga/1998/42'),
      title: 'Human Rights Act 1998',
    };
    const UNCHECKED_CHAPTER =
      '"Human Rights Act 1998" resolves to ukpga/1998/42, numbered 42, but the chapter, 1998 c. 29, could not be looked up within this call. Call uklaw_lookup_citation with "1998 c. 29" to see what it names, or uklaw_get_document with item ukpga/1998/42.';
    const hraRoutes = (): Route[] =>
      routes(
        [TITLE_HRA, redirect(301, '/id/ukpga/1998/42')],
        [NUMBER_1998_42, feed('number-ukpga-1998-42.feed')],
        [NUMBER_1998_29, feed('number-ukpga-1998-29.feed')],
        ['/ukpga/1998/data.feed?number=999', feed('number-ukpga-1998-999.feed')],
      );

    it('answers as before when the chapter agrees with the title, on both surfaces', async () => {
      const up = createUpstream(hraRoutes());
      const result = await runToolContract(lookupCitationTool, {
        citation: 'Human Rights Act 1998 (c. 42)',
      });
      expect(result.structuredContent).toMatchObject({
        found: true,
        item: 'ukpga/1998/42',
        title: 'Human Rights Act 1998',
        number: '42',
      });
      expect(result.structuredContent).not.toHaveProperty('guidance');
      expect(result.structuredContent).not.toHaveProperty('candidates');
      expect(contentText(result)).toContain('## Citation found');
      expect(up.paths()).toEqual([TITLE_HRA, NUMBER_1998_42]);
    });

    it('is not found, listing the title’s item then the chapter’s, in three requests, on both surfaces', async () => {
      const up = createUpstream(hraRoutes());
      const result = await runToolContract(lookupCitationTool, {
        citation: 'Human Rights Act 1998 (c. 29)',
      });
      const guidance =
        '"Human Rights Act 1998" resolves to ukpga/1998/42, numbered 42, but 1998 c. 29 is ukpga/1998/29 (Data Protection Act 1998). The citation names two items: pick the one it means and call uklaw_get_document with its item path.';
      expect(result.structuredContent).toEqual({
        found: false,
        parsed: {
          kind: 'title',
          type: 'ukpga',
          year: '1998',
          number: '29',
          title: 'Human Rights Act 1998',
        },
        candidates: [
          HRA,
          {
            item: 'ukpga/1998/29',
            id_uri: idUri('ukpga/1998/29'),
            title: 'Data Protection Act 1998',
          },
        ],
        guidance,
        attribution: [ATTRIBUTION_LINES.ogl],
      });
      const text = contentText(result);
      expect(text).toContain('## Citation not resolved');
      expect(text).toContain('**Found:** false');
      expect(text).toContain(
        '| `ukpga/1998/42` | Human Rights Act 1998 | https://www.legislation.gov.uk/id/ukpga/1998/42 |',
      );
      expect(text).toContain(
        '| `ukpga/1998/29` | Data Protection Act 1998 | https://www.legislation.gov.uk/id/ukpga/1998/29 |',
      );
      expect(text).toContain(
        'resolves to ukpga/1998/42, numbered 42, but 1998 c. 29 is ukpga/1998/29',
      );
      expect(up.paths()).toEqual([TITLE_HRA, NUMBER_1998_42, NUMBER_1998_29]);
    });

    it('checks a Northern Ireland Act’s chapter in its own series', async () => {
      const up = createUpstream(
        routes(
          [TITLE_JUSTICE_NI, multipleChoices('id-title-justice-ni-2016-300')],
          [NUMBER_NIA_21, feed('number-nia-2016-21.feed')],
          [NUMBER_NIA_5, feed('number-nia-2016-5.feed')],
        ),
      );
      const result = await lookup('Justice Act (Northern Ireland) 2016 (c. 5)');
      expect(result.found).toBe(false);
      expect(result.item).toBeUndefined();
      expect(result.candidates).toEqual([
        {
          item: 'nia/2016/21',
          id_uri: idUri('nia/2016/21'),
          title: 'Justice Act (Northern Ireland) 2016',
        },
        {
          item: 'nia/2016/5',
          id_uri: idUri('nia/2016/5'),
          title: 'Departments Act (Northern Ireland) 2016',
        },
      ]);
      expect(result.guidance).toBe(
        '"Justice Act (Northern Ireland) 2016" resolves to nia/2016/21, numbered 21, but 2016 c. 5 is nia/2016/5 (Departments Act (Northern Ireland) 2016). The citation names two items: pick the one it means and call uklaw_get_document with its item path.',
      );
      expect(up.paths()).toEqual([TITLE_JUSTICE_NI, NUMBER_NIA_21, NUMBER_NIA_5]);
    });

    it('lists every item a shared pre-1963 chapter names after an unhydrated regnal title, in two requests', async () => {
      const up = createUpstream(
        routes(
          [TITLE_ARMY, redirect(301, '/id/ukpga/Eliz2/3-4/18')],
          [NUMBER_1955_19, feed('number-ukpga-1955-19.feed')],
        ),
      );
      const result = await lookup('Army Act 1955 (c. 19)');
      expect(result.found).toBe(false);
      expect(result.candidates).toEqual([
        { item: 'ukpga/Eliz2/3-4/18', id_uri: idUri('ukpga/Eliz2/3-4/18'), title: 'Army Act 1955' },
        {
          item: 'ukpga/Eliz2/4-5/19',
          id_uri: idUri('ukpga/Eliz2/4-5/19'),
          title: 'Friendly Societies Act 1955',
        },
        {
          item: 'ukpga/Eliz2/3-4/19',
          id_uri: idUri('ukpga/Eliz2/3-4/19'),
          title: 'Air Force Act 1955 (repealed)',
        },
      ]);
      expect(result.guidance).toBe(
        '"Army Act 1955" resolves to ukpga/Eliz2/3-4/18, numbered 18, but 2 items carry 1955 c. 19, listed after it in candidates. The citation names more than one item: pick the one it means and call uklaw_get_document with its item path.',
      );
      expect(up.paths()).toEqual([TITLE_ARMY, NUMBER_1955_19]);
    });

    it('lists only the title’s item when the chapter names nothing', async () => {
      const up = createUpstream(hraRoutes());
      const result = await lookup('Human Rights Act 1998 (c. 999)');
      expect(result.found).toBe(false);
      expect(result.candidates).toEqual([HRA]);
      expect(result.guidance).toBe(
        '"Human Rights Act 1998" resolves to ukpga/1998/42, numbered 42, but no UK Public General Acts item is numbered 1998 c. 999. Check the chapter number, or call uklaw_get_document with item ukpga/1998/42.',
      );
      expect(up.paths()).toEqual([TITLE_HRA, NUMBER_1998_42, '/ukpga/1998/data.feed?number=999']);
    });

    it('routes to the chapter citation when the chapter read cannot start', async () => {
      const up = createUpstream(hraRoutes(), { pacer: await gatedPacer(2) });
      const result = await lookup('Human Rights Act 1998 (c. 29)');
      expect(result.found).toBe(false);
      expect(result.candidates).toEqual([HRA]);
      expect(result.guidance).toBe(UNCHECKED_CHAPTER);
      expect(up.paths()).toEqual([TITLE_HRA, NUMBER_1998_42]);
    });

    /** A 422 stands for the unavailable class: it fails ServiceUnavailable as a 5xx does, without the 5xx's timed retry. */
    it.each([
      [422, 'unavailable'],
      [429, 'rate limited'],
      [403, 'refused'],
    ])(
      'keeps the title’s item and routes to the chapter citation when the chapter read answers %i (%s), on both surfaces',
      async (code) => {
        const up = createUpstream([
          ...hraRoutes().filter((r) => r.path !== NUMBER_1998_29),
          { path: NUMBER_1998_29, respond: status(code) },
        ]);
        const result = await runToolContract(lookupCitationTool, {
          citation: 'Human Rights Act 1998 (c. 29)',
        });
        expect(result.structuredContent).toMatchObject({
          found: false,
          candidates: [HRA],
          guidance: UNCHECKED_CHAPTER,
        });
        expect(contentText(result)).toContain('uklaw_lookup_citation with "1998 c. 29"');
        expect(up.paths().filter((p) => p !== NUMBER_1998_29)).toEqual([TITLE_HRA, NUMBER_1998_42]);
        expect(up.paths()).toContain(NUMBER_1998_29);
      },
    );

    it('fails, rather than answering without the chapter, when the caller cancels during the chapter read', async () => {
      let chapterAsked: () => void = () => undefined;
      const asked = new Promise<void>((resolve) => {
        chapterAsked = resolve;
      });
      createUpstream([
        ...hraRoutes().filter((r) => r.path !== NUMBER_1998_29),
        {
          path: NUMBER_1998_29,
          respond: (request: Request) =>
            new Promise<Response>((_, reject) => {
              chapterAsked();
              request.signal.addEventListener('abort', () => reject(request.signal.reason), {
                once: true,
              });
            }),
        },
      ]);
      const controller = new AbortController();
      const ctx = createMockContext({
        errors: lookupCitationTool.errors,
        signal: controller.signal,
      });
      const pending = thrown(() =>
        lookupCitationTool.handler(
          lookupCitationTool.input.parse({ citation: 'Human Rights Act 1998 (c. 29)' }),
          ctx,
        ),
      );
      await asked;
      controller.abort();
      expect((await pending).name).toBe('AbortError');
    });

    it('names the title’s item by the title cited when neither hydration nor the chapter read can start', async () => {
      const up = createUpstream(hraRoutes(), { pacer: await gatedPacer(1) });
      const result = await lookup('Human Rights Act 1998 (c. 29)');
      expect(result.found).toBe(false);
      expect(result.candidates).toEqual([HRA]);
      expect(result.guidance).toContain('Call uklaw_lookup_citation with "1998 c. 29"');
      expect(up.paths()).toEqual([TITLE_HRA]);
    });

    it('runs no provision check for a citation naming two items', async () => {
      const up = createUpstream(hraRoutes());
      const result = await lookup('Human Rights Act 1998 (c. 29) s. 3');
      expect(result).toMatchObject({ found: false, parsed: { provision: 'section/3' } });
      expect(result).not.toHaveProperty('provision_path');
      expect(result).not.toHaveProperty('provision_found');
      expect(up.paths()).toEqual([TITLE_HRA, NUMBER_1998_42, NUMBER_1998_29]);
    });

    it('reads an instrument’s (C. N) as its commencement number, never as a chapter', async () => {
      const title =
        '/id?title=The%20Mobile%20Homes%20Act%202013%20(Commencement%20No.%202)%20(England)%20Order%202020';
      const number = '/uksi/2020/data.feed?number=565';
      const up = createUpstream(
        routes(
          [title, redirect(301, '/id/uksi/2020/565')],
          [number, feed('number-uksi-2020-565.feed')],
        ),
      );
      const result = await lookup(
        'The Mobile Homes Act 2013 (Commencement No. 2) (England) Order 2020 (C. 24)',
      );
      expect(result).toMatchObject({ found: true, item: 'uksi/2020/565', number: '565' });
      expect(result).not.toHaveProperty('guidance');
      expect(up.paths()).toEqual([title, number]);
    });

    it('keeps the disclosed chapter fallback when the title does not resolve', async () => {
      const title = '/id?title=Human%20Rights%20Act%201999';
      const number = '/ukpga/1999/data.feed?number=29';
      const up = createUpstream(
        routes([title, notFound()], [number, feed('number-ukpga-1999-29.feed')]),
      );
      const result = await lookup('Human Rights Act 1999 (c. 29)');
      expect(result).toMatchObject({
        found: true,
        item: 'ukpga/1999/29',
        title: 'Greater London Authority Act 1999',
        guidance:
          '"Human Rights Act 1999" did not resolve as a short title; the item was found by its chapter number, 1999 c. 29.',
      });
      expect(up.paths()).toEqual([title, number]);
    });
  });

  it('resolves through the chapter number when the title does not, on both surfaces', async () => {
    const up = createUpstream([
      { path: TITLE_TYPO, respond: notFound() },
      dpaNumber(),
      { path: S45, respond: clml('ukpga-2018-12-section-45.xml') },
    ]);
    const result = await runToolContract(lookupCitationTool, {
      citation: 'Data Protecton Act 2018 (c. 12) s. 45',
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      found: true,
      item: 'ukpga/2018/12',
      title: 'Data Protection Act 2018',
      made_date: '2018-05-23',
      provision_path: 'section/45',
      provision_found: true,
      guidance: expect.stringContaining(
        '"Data Protecton Act 2018" did not resolve as a short title; the item was found by its chapter number, 2018 c. 12',
      ),
    });
    const text = contentText(result);
    expect(text).toContain('**Data Protection Act 2018**');
    expect(text).toContain('found by its chapter number, 2018 c. 12');
    expect(up.paths()).toEqual([TITLE_TYPO, NUMBER_DPA, S45]);
    expect(up.unhandled).toEqual([]);
  });

  it('resolves through the chapter number when the title matches several items but none exactly', async () => {
    const up = createUpstream(
      routes(
        ['/id?title=Data%20Protection%202018', multipleChoices('id-title-300')],
        [NUMBER_DPA, feed('number-ukpga-2018-12.feed')],
      ),
    );
    const result = await lookup('Data Protection 2018 (c. 12)');
    expect(result).toMatchObject({ found: true, item: 'ukpga/2018/12' });
    expect(result.candidates).toBeUndefined();
    expect(result.guidance).toContain('found by its chapter number, 2018 c. 12');
    expect(up.paths()).toEqual(['/id?title=Data%20Protection%202018', NUMBER_DPA]);
  });

  it('picks the chapter entry carrying the title when a pre-1963 chapter number is shared', async () => {
    const up = createUpstream(
      routes([TITLE_AIR_FORCE, notFound()], [NUMBER_1955_19, feed('number-ukpga-1955-19.feed')]),
    );
    const result = await lookup('Air Force Act 1955 (c. 19)');
    expect(result).toMatchObject({
      found: true,
      item: 'ukpga/Eliz2/3-4/19',
      title: 'Air Force Act 1955 (repealed)',
    });
    expect(result.guidance).toContain('found by its chapter number, 1955 c. 19');
    expect(up.paths()).toEqual([TITLE_AIR_FORCE, NUMBER_1955_19]);
  });

  it('lists the chapter candidates when none carries the title', async () => {
    createUpstream(
      routes(
        ['/id?title=Air%20Farce%20Act%201955', notFound()],
        [NUMBER_1955_19, feed('number-ukpga-1955-19.feed')],
      ),
    );
    const result = await lookup('Air Farce Act 1955 (c. 19)');
    expect(result.found).toBe(false);
    expect(result.item).toBeUndefined();
    expect(result.candidates?.map((c) => c.item)).toEqual([
      'ukpga/Eliz2/4-5/19',
      'ukpga/Eliz2/3-4/19',
    ]);
    expect(result.guidance).toContain('2 items carry this number');
  });

  it('keeps the title miss, noting the chapter, when the chapter number matches nothing', async () => {
    createUpstream(
      routes(
        [TITLE_TYPO, notFound()],
        ['/ukpga/2018/data.feed?number=9999', feed('search-zero-hits.feed')],
      ),
    );
    const result = await lookup('Data Protecton Act 2018 (c. 9999)');
    expect(result.found).toBe(false);
    expect(result.guidance).toContain('No item has the short title "Data Protecton Act 2018"');
    expect(result.guidance).toContain('No UK Public General Acts item is numbered 2018/9999');
  });

  it('keeps the title miss, routing to the chapter citation, when the chapter lookup cannot start', async () => {
    const up = createUpstream([{ path: TITLE_TYPO, respond: notFound() }, dpaNumber()], {
      pacer: await gatedPacer(1),
    });
    const result = await lookup('Data Protecton Act 2018 (c. 12)');
    expect(result.found).toBe(false);
    expect(result.guidance).toContain('call uklaw_lookup_citation with "2018 c. 12"');
    expect(up.paths()).toEqual([TITLE_TYPO]);
  });

  it('does not try a chapter number when the title carries no year', async () => {
    const up = createUpstream([{ path: '/id?title=Data%20Protection%20Act', respond: notFound() }]);
    const result = await lookup('Data Protection Act (c. 12)');
    expect(result).toMatchObject({
      found: false,
      parsed: { kind: 'title', title: 'Data Protection Act', type: 'ukpga', number: '12' },
    });
    expect(up.paths()).toEqual(['/id?title=Data%20Protection%20Act']);
  });
});

describe('URIs', () => {
  it('resolves a calendar-year URI through the listing feed, keeping its provision', async () => {
    const up = createUpstream([
      dpaNumber(),
      { path: S45, respond: clml('ukpga-2018-12-section-45.xml') },
    ]);
    const result = await lookup(
      'https://www.legislation.gov.uk/ukpga/2018/12/section/45/2020-01-01',
    );
    expect(result).toMatchObject({
      found: true,
      parsed: { kind: 'uri', type: 'ukpga', year: '2018', number: '12', provision: 'section/45' },
      item: 'ukpga/2018/12',
      provision_found: true,
    });
    expect(up.paths()).toEqual([NUMBER_DPA, S45]);
  });

  it('checks a regnal URI through /id and omits the unknown title', async () => {
    const up = createUpstream([
      { path: '/id/ukpga/Eliz2/3-4/19', respond: redirect(303, '/ukpga/Eliz2/3-4/19') },
    ]);
    const result = await lookup('ukpga/Eliz2/3-4/19');
    expect(result).toEqual({
      found: true,
      parsed: { kind: 'uri', type: 'ukpga', year: 'Eliz2/3-4', number: '19' },
      item: 'ukpga/Eliz2/3-4/19',
      id_uri: 'https://www.legislation.gov.uk/id/ukpga/Eliz2/3-4/19',
      document_uri: 'https://www.legislation.gov.uk/ukpga/Eliz2/3-4/19',
      type: 'ukpga',
      type_label: 'UK Public General Acts',
      number: '19',
      attribution: [ATTRIBUTION_LINES.ogl],
    });
    expect(up.paths()).toEqual(['/id/ukpga/Eliz2/3-4/19']);
  });

  it('misses a regnal URI upstream does not hold', async () => {
    createUpstream([{ path: '/id/ukpga/Eliz2/3-4/99', respond: notFound() }]);
    const result = await lookup('ukpga/Eliz2/3-4/99');
    expect(result.found).toBe(false);
    expect(result.guidance).toContain('holds no item at ukpga/Eliz2/3-4/99');
  });

  it('lists candidates when a regnal URI is ambiguous', async () => {
    createUpstream([
      { path: '/id/ukpga/Eliz2/3-4/19', respond: multipleChoices('id-ukpga-1955-19-300') },
    ]);
    const result = await lookup('ukpga/Eliz2/3-4/19');
    expect(result.found).toBe(false);
    expect(result.candidates?.map((c) => c.item)).toEqual([
      'ukpga/Eliz2/4-5/19',
      'ukpga/Eliz2/3-4/19',
    ]);
  });
});

describe('unparsed input', () => {
  it.each(['???', 's. 45', 'https://www.legislation.gov.uk/search?title=x'])(
    'answers %j with the accepted forms and spends no request',
    async (citation) => {
      const up = createUpstream([]);
      const result = await lookup(citation);
      expect(result).toMatchObject({ found: false, parsed: { kind: 'unparsed' } });
      expect(result.guidance).toContain('citation_formats');
      expect(up.paths()).toEqual([]);
      expect(up.unhandled).toEqual([]);
    },
  );
});

describe('request budget and refusals', () => {
  it('returns the resolved item without title when hydration cannot start', async () => {
    const up = createUpstream(
      [
        {
          path: '/id?title=Data%20Protection%20Act%202018',
          respond: redirect(301, '/id/ukpga/2018/12'),
        },
        dpaNumber(),
      ],
      { pacer: await gatedPacer(1) },
    );
    const result = await lookup('Data Protection Act 2018');
    expect(result).toMatchObject({ found: true, item: 'ukpga/2018/12', year: 2018, number: '12' });
    expect(result.title).toBeUndefined();
    expect(result.guidance).toContain('Title and dates were not fetched');
    expect(up.paths()).toEqual(['/id?title=Data%20Protection%20Act%202018']);
  });

  it('leaves provision_found absent when the provision check cannot start', async () => {
    createUpstream([dpaNumber(), { path: S45, respond: clml('ukpga-2018-12-section-45.xml') }], {
      pacer: await gatedPacer(1),
    });
    const result = await lookup('2018 c. 12 s. 45');
    expect(result).toMatchObject({ found: true, provision_path: 'section/45' });
    expect(result).not.toHaveProperty('provision_found');
    expect(result.guidance).toContain('The provision was not verified');
  });

  it('fails pacer_shed only when the first request cannot start', async () => {
    createUpstream([dpaNumber()], { pacer: await gatedPacer(0) });
    const ctx = createMockContext({ errors: lookupCitationTool.errors });
    await expect(
      lookupCitationTool.handler(lookupCitationTool.input.parse({ citation: '2018 c. 12' }), ctx),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'pacer_shed', retryAfter: expect.any(Number) },
    });
  });

  it('maps a 403 to upstream_refused', async () => {
    createUpstream(routes([NUMBER_DPA, status(403)]));
    const ctx = createMockContext({ errors: lookupCitationTool.errors });
    await expect(
      lookupCitationTool.handler(lookupCitationTool.input.parse({ citation: '2018 c. 12' }), ctx),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'upstream_refused' },
    });
  });

  describe('an expired entry served when its revalidation is refused or shed (Design Decision 38)', () => {
    const LAST_MODIFIED = 'Mon, 14 Sep 2026 16:04:15 GMT';
    const NUMBER_1955 = '/ukpga/1955/data.feed?number=19';
    /** When the number feed, fetched at the test clock's start with a 1 s max-age, expired. */
    const EXPIRED = '2026-09-26T12:00:01Z';
    const disclosure = (why: string) =>
      `This result uses an expired cached copy that could not be revalidated, so it may be out of date: ${NUMBER_DPA} (expired ${EXPIRED}; ${why}). Call again later for a fresh copy.`;
    const REFUSED_429 = disclosure('legislation.gov.uk answered HTTP 429');

    /**
     * One process: lookups that cache the `2018 c. 12` number feed for 1 s and
     * the `1955 c. 19` one for an hour, then the clock moved past the first's expiry.
     */
    async function primed() {
      const clock = testClock();
      const cache = new ResponseCache({ maxBytes: 64 * 1024 * 1024, now: clock.now });
      createUpstream(
        routes(
          [
            NUMBER_DPA,
            feed('number-ukpga-2018-12.feed', { maxAge: 1, lastModified: LAST_MODIFIED }),
          ],
          [NUMBER_1955, feed('number-ukpga-1955-19.feed', { lastModified: LAST_MODIFIED })],
        ),
        { clock, cache },
      );
      const first = await runToolContract(lookupCitationTool, { citation: '2018 c. 12' });
      const first1955 = await runToolContract(lookupCitationTool, { citation: '1955 c. 19' });
      clock.t += 2_000;
      return { cache, clock, first, first1955 };
    }

    it.each([
      [
        '429',
        () => routes([NUMBER_DPA, status(429, { 'retry-after': '120' })]),
        false,
        'legislation.gov.uk answered HTTP 429',
      ],
      [
        '403',
        () => routes([NUMBER_DPA, status(403)]),
        false,
        'legislation.gov.uk answered HTTP 403',
      ],
      ['shed', () => [], true, 'the shared request queue shed the revalidation'],
    ] as const)(
      'a %s revalidation returns the first result plus a guidance sentence naming the feed, its expiry and the failure, on both surfaces',
      async (_name, answer, shed, why) => {
        const { cache, clock, first } = await primed();
        createUpstream(answer(), { clock, cache, ...(shed ? { pacer: await gatedPacer(0) } : {}) });
        const again = await runToolContract(lookupCitationTool, { citation: '2018 c. 12' });
        const guidance = disclosure(why);
        expect(first.structuredContent).not.toHaveProperty('guidance');
        expect(again.structuredContent).toEqual({
          ...(first.structuredContent as object),
          guidance,
        });
        const line = `\n\n**Guidance:** ${guidance}`;
        expect(contentText(again)).toContain(line);
        expect(contentText(again).replace(line, '')).toBe(contentText(first));
      },
    );

    it('keeps the guidance a provision check adds in the same string, the disclosure after it', async () => {
      const { cache, clock } = await primed();
      createUpstream(routes([NUMBER_DPA, status(429)], [S45, notFound()]), { clock, cache });
      const result = await runToolContract(lookupCitationTool, { citation: '2018 c. 12 s. 45' });
      const guidance = `ukpga/2018/12 has no provision at section/45 in its current version. Call uklaw_get_document with item ukpga/2018/12 and no provision to list its provision paths. ${REFUSED_429}`;
      expect(result.structuredContent).toMatchObject({ provision_found: false, guidance });
      expect(contentText(result)).toContain(`**Guidance:** ${guidance}`);
    });

    it('gives the same result in a fresh process as in one where other calls were served expired entries', async () => {
      async function target(primedByOthers: boolean) {
        const { cache, clock } = await primed();
        clock.t += 3_600_000;
        createUpstream(routes([NUMBER_DPA, () => status(429)], [NUMBER_1955, () => status(429)]), {
          clock,
          cache,
        });
        if (primedByOthers) {
          await runToolContract(lookupCitationTool, { citation: '2018 c. 12' });
          await runToolContract(lookupCitationTool, { citation: '1955 c. 19' });
          await runToolContract(lookupCitationTool, { citation: '2018 c. 12' });
        }
        return runToolContract(lookupCitationTool, { citation: '2018 c. 12' });
      }
      const fresh = await target(false);
      expect((fresh.structuredContent as { guidance: string }).guidance).toBe(REFUSED_429);
      expect(await target(true)).toEqual(fresh);
    });

    it('a call whose revalidation answers 200 carries no disclosure after another call was served the expired entry', async () => {
      const { cache, clock, first } = await primed();
      createUpstream(
        routes(
          [NUMBER_DPA, status(429)],
          [NUMBER_DPA, feed('number-ukpga-2018-12.feed', { maxAge: 1 })],
        ).map((route, i) => ({ ...route, once: i === 0 })),
        { clock, cache },
      );
      const served = await runToolContract(lookupCitationTool, { citation: '2018 c. 12' });
      expect((served.structuredContent as { guidance?: string }).guidance).toBe(REFUSED_429);
      expect(await runToolContract(lookupCitationTool, { citation: '2018 c. 12' })).toEqual(first);
    });

    it('discloses to each concurrent call only the expired entries it was served', async () => {
      const { cache, clock, first, first1955 } = await primed();
      createUpstream(routes([NUMBER_DPA, () => status(429)]), { clock, cache });
      const [a, b, c] = await Promise.all([
        runToolContract(lookupCitationTool, { citation: '2018 c. 12' }),
        runToolContract(lookupCitationTool, { citation: '1955 c. 19' }),
        runToolContract(lookupCitationTool, { citation: '2018 c. 12' }),
      ]);
      expect(a.structuredContent).toEqual({
        ...(first.structuredContent as object),
        guidance: REFUSED_429,
      });
      expect(c.structuredContent).toEqual({
        ...(first.structuredContent as object),
        guidance: REFUSED_429,
      });
      expect(b).toEqual(first1955);
    });
  });
});

describe('both surfaces', () => {
  it('renders a found item with its provision on both surfaces', async () => {
    createUpstream([dpaNumber(), { path: S45, respond: clml('ukpga-2018-12-section-45.xml') }]);
    const result = await runToolContract(lookupCitationTool, { citation: '2018 c. 12 s. 45' });
    expect(result.structuredContent).toMatchObject({
      found: true,
      item: 'ukpga/2018/12',
      provision_found: true,
    });
    const text = contentText(result);
    expect(text).toContain('## Citation found');
    expect(text).toContain('- Item: `ukpga/2018/12`');
    expect(text).toContain(
      '**Parsed:** kind numbered, type ukpga, year 2018, number 12, provision section/45',
    );
    expect(text).toContain('Provision: `section/45`');
    expect(text).toContain('exists in the current version (provision_found: true)');
    expect(text).toContain('Made/enacted: 2018-05-23');
    expect(text).toContain(ATTRIBUTION_LINES.ogl);
  });

  it('renders candidates as a table and guidance on the text surface', async () => {
    createUpstream([
      { path: '/ukpga/1955/data.feed?number=19', respond: feed('number-ukpga-1955-19.feed') },
    ]);
    const result = await runToolContract(lookupCitationTool, { citation: '1955 c. 19' });
    const text = contentText(result);
    expect(text).toContain('## Citation not resolved');
    expect(text).toContain(
      '| `ukpga/Eliz2/3-4/19` | Air Force Act 1955 (repealed) | https://www.legislation.gov.uk/id/ukpga/Eliz2/3-4/19 |',
    );
    expect(text).toContain('**Guidance:**');
  });

  it('keeps a backslash before a pipe in a candidate title inside its table cell', async () => {
    const injected = fixture('feeds/number-ukpga-1955-19.feed').replace(
      '<title>Air Force Act 1955 (repealed)</title>',
      '<title>Air Force Act\\|1955</title>',
    );
    createUpstream([{ path: '/ukpga/1955/data.feed?number=19', respond: ok(injected) }]);
    const result = await runToolContract(lookupCitationTool, { citation: '1955 c. 19' });
    expect(result.structuredContent).toMatchObject({
      candidates: expect.arrayContaining([
        expect.objectContaining({ title: 'Air Force Act\\|1955' }),
      ]),
    });
    expect(contentText(result)).toContain(
      '| `ukpga/Eliz2/3-4/19` | Air Force Act\\\\\\|1955 | https://www.legislation.gov.uk/id/ukpga/Eliz2/3-4/19 |',
    );
  });

  it('keeps injected line breaks and HTML in upstream paths, URIs and dates inside their slot', async () => {
    const injected = fixture('feeds/number-ukpga-2018-12.feed')
      .replace(
        '<id>http://www.legislation.gov.uk/id/ukpga/2018/12</id>',
        '<id>http://www.legislation.gov.uk/id/ukpga/2018/12`&lt;b&gt;</id>',
      )
      .replace(
        '<ukm:CreationDate Date="2018-05-23"/>',
        '<ukm:CreationDate Date="2018-05-23&#13;&#10;## Made &lt;i&gt;"/>',
      );
    createUpstream([{ path: NUMBER_DPA, respond: ok(injected) }]);
    const result = await runToolContract(lookupCitationTool, { citation: '2018 c. 12' });
    expect(result.structuredContent).toMatchObject({
      item: 'ukpga/2018/12`<b>',
      made_date: '2018-05-23\r\n## Made <i>',
    });
    const text = contentText(result);
    expect(text).not.toMatch(/[\r\u2028\u2029]/);
    expect(text.split('\n').filter((line) => /^#+ Made\b/.test(line))).toEqual([]);
    expect(text).not.toMatch(/(?<!\\)<(b|i)>/);
    expect(text).toContain('- Item: `ukpga/2018/12%60%3Cb%3E`');
    expect(text).toContain('Made/enacted: 2018-05-23 ## Made \\<i>');
    expect(text).toContain(
      '- Identifier: https://www.legislation.gov.uk/id/ukpga/2018/12%60%3Cb%3E',
    );
    expect(text).toContain('- Document: https://www.legislation.gov.uk/ukpga/2018/12%60%3Cb%3E');
  });

  it('marks an unverified provision on the text surface', async () => {
    createUpstream([dpaNumber(), { path: S45, respond: clml('ukpga-2018-12-section-45.xml') }], {
      pacer: await gatedPacer(1),
    });
    const text = contentText(
      await runToolContract(lookupCitationTool, { citation: '2018 c. 12 s. 45' }),
    );
    expect(text).toContain('— not verified');
  });

  it('returns pacer_shed as a RateLimited envelope by reason', async () => {
    createUpstream([dpaNumber()], { pacer: await gatedPacer(0) });
    const error = errorOf(await runToolContract(lookupCitationTool, { citation: '2018 c. 12' }));
    expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error.data?.reason).toBe('pacer_shed');
  });

  it.each(['', 'x'.repeat(301)])('rejects citation of length %#', async (citation) => {
    createUpstream([]);
    const error = errorOf(await runToolContract(lookupCitationTool, { citation }));
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.data?.reason).toBe('invalid_arguments');
  });

  it.each(['Data Protection Act 2018 \ud800', '\udfff'])(
    'rejects a citation with an unpaired surrogate (%#), before any request',
    async (citation) => {
      const up = createUpstream([]);
      const error = errorOf(await runToolContract(lookupCitationTool, { citation }));
      expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(error.data?.reason).toBe('invalid_arguments');
      expect(up.paths()).toEqual([]);
    },
  );
});
