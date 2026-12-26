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
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  type Responder,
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

  it('warms the cache so the next document read for that provision fetches only its unapplied effects', async () => {
    const UNAPPLIED_DPA = '/changes/unapplied/affected/ukpga/2018/12/data.feed?results-count=500';
    const up = createUpstream([
      dpaNumber(),
      { path: S45, respond: clml('ukpga-2018-12-section-45.xml') },
      { path: UNAPPLIED_DPA, respond: feed('changes-empty.feed') },
    ]);
    await lookup('2018 c. 12 s. 45');
    expect(up.paths()).toEqual([NUMBER_DPA, S45]);
    const ctx = createMockContext({ errors: getDocumentTool.errors });
    const doc = await getDocumentTool.handler(
      getDocumentTool.input.parse({ item: 'ukpga/2018/12', provision: 'section/45' }),
      ctx,
    );
    expect(doc.kind).toBe('full');
    expect(up.paths()).toEqual([NUMBER_DPA, S45, UNAPPLIED_DPA]);
    expect(up.unhandled).toEqual([]);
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

  /** From 2026 Welsh SIs are numbered in their own W.S.I. series: wsi/2026/26 and uksi/2026/26 are two instruments. */
  describe('the W.S.I. series from 2026', () => {
    const NUMBER_WSI_2026_26 = '/wsi/2026/data.feed?number=26';
    const NUMBER_UKSI_2026_26 = '/uksi/2026/data.feed?number=26';
    const series2026 = (): Route[] =>
      routes(
        [NUMBER_WSI_2026_26, feed('number-wsi-2026-26.feed')],
        [NUMBER_UKSI_2026_26, feed('number-uksi-2026-26.feed')],
      );

    it.each(['W.S.I. 2026/26', 'W.S.I. 2026 No. 26', 'WSI 2026/26'])(
      'resolves %j to the Welsh SI through its own listing feed, on both surfaces',
      async (citation) => {
        const up = createUpstream(series2026());
        const result = await runToolContract(lookupCitationTool, { citation });
        expect(result.structuredContent).toMatchObject({
          found: true,
          parsed: { kind: 'numbered', type: 'wsi', year: '2026', number: '26' },
          item: 'wsi/2026/26',
          type: 'wsi',
          title: 'The Tax Collection and Management (Visitor Levy Costs) (Wales) Regulations 2026',
          made_date: '2026-02-04',
        });
        expect(contentText(result)).toContain('- Item: `wsi/2026/26`');
        expect(up.paths()).toEqual([NUMBER_WSI_2026_26]);
      },
    );

    it('keeps resolving S.I. 2026/26 to the UK SI of that number', async () => {
      const up = createUpstream(series2026());
      const result = await lookup('S.I. 2026/26');
      expect(result).toMatchObject({
        found: true,
        item: 'uksi/2026/26',
        type: 'uksi',
        title:
          'The Air Navigation (Restriction of Flying) (Mountain Ash) (Emergency) (Revocation) Regulations 2026',
      });
      expect(up.paths()).toEqual([NUMBER_UKSI_2026_26]);
    });

    it('confirms the provision of a Welsh SI cited in its own series', async () => {
      const reg2 = '/wsi/2026/26/regulation/2/data.xml';
      const up = createUpstream([...series2026(), { path: reg2, respond: ok('<Legislation/>') }]);
      const result = await lookup('W.S.I. 2026/26 reg. 2');
      expect(result).toMatchObject({
        found: true,
        parsed: { provision: 'regulation/2' },
        item: 'wsi/2026/26',
        provision_path: 'regulation/2',
        provision_found: true,
      });
      expect(up.paths()).toEqual([NUMBER_WSI_2026_26, reg2]);
    });

    it('names the W.S.I. series in the guidance of a number no item carries', async () => {
      createUpstream([
        { path: '/wsi/2026/data.feed?number=9999', respond: feed('search-zero-hits.feed') },
      ]);
      const result = await lookup('W.S.I. 2026/9999');
      expect(result.found).toBe(false);
      expect(result.guidance).toBe(
        'No Wales Statutory Instruments item is numbered 2026/9999. Check the year and the series (c., S.I., S.S.I., S.R., W.S.I.), or search by title with uklaw_search_legislation.',
      );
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
      {
        path: '/primary/data.feed?title=Data%20Protection%20Act&results-count=100',
        respond: feed('primary-title-data-protection-act.feed'),
      },
    ]);
    const result = await lookup('Data Protection Act');
    expect(result.found).toBe(false);
    expect(result.candidates).toHaveLength(20);
    expect(result.candidates).toContainEqual({
      item: 'ukpga/2018/12',
      id_uri: 'https://www.legislation.gov.uk/id/ukpga/2018/12',
      title: 'Data Protection Act 2018',
    });
    expect(result.guidance).toContain('pick one and call uklaw_get_document with its item path');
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

describe('a short title carrying no year', () => {
  const titlePath = (title: string) => `/id?title=${encodeURIComponent(title)}`;
  const primaryPath = (title: string) =>
    `/primary/data.feed?title=${encodeURIComponent(title)}&results-count=100`;
  const idUri = (item: string) => `https://www.legislation.gov.uk/id/${item}`;
  /** A recorded `/id?title=` 300 page (live, 2026-12-09), optionally edited by the test. */
  const titleChoices = (name: string, edit: (html: string) => string = (html) => html) =>
    new Response(edit(fixture(`html/id-title-${name}-300.html.txt`)), {
      status: 300,
      headers: {
        'content-type': 'text/html;charset=utf-8',
        'cache-control': 'max-age=604800, s-maxage=604800, public, no-transform',
      },
    });
  const HRA = 'Human Rights Act';
  const NUMBER_HRA = '/ukpga/1998/data.feed?number=42';
  const S3 = '/ukpga/1998/42/section/3/data.xml';
  /** The Human Rights Act 300 list, in page order: secondary legislation first, the Act 17th. */
  const HRA_LISTED = [
    'ssi/2008/112',
    'ssi/2007/448',
    'uksi/2006/2290',
    'uksi/2001/127',
    'uksi/2026/1205',
    'uksi/2020/1160',
    'ssi/2000/301',
    'uksi/2001/3644',
    'uksi/2000/1851',
    'uksi/2005/1071',
    'uksi/2004/1574',
    'uksi/2001/4032',
    'uksi/2001/1216',
    'nisr/2020/113',
    'nisr/2018/110',
    'asp/2006/16',
    'ukpga/1998/42',
    'ssi/2000/316',
    'ssi/2000/314',
    'ssi/2000/315',
  ];
  const HRA_SECONDARY = HRA_LISTED.filter(
    (item) => !['asp/2006/16', 'ukpga/1998/42'].includes(item),
  );

  describe('makes no primary feed request', () => {
    it('for a title with a year whose 300 holds no exact candidate, listing the page in order', async () => {
      const up = createUpstream(
        routes([titlePath('Data Protection 2018'), multipleChoices('id-title-300')]),
      );
      const result = await lookup('Data Protection 2018');
      expect(result.found).toBe(false);
      expect(result.candidates?.map((c) => c.item).slice(14, 17)).toEqual([
        'ukpga/2018/12',
        'ukpga/1998/29',
        'ukpga/1984/35',
      ]);
      expect(up.paths()).toEqual([titlePath('Data Protection 2018')]);
    });

    it('for a title that redirects to one item', async () => {
      const up = createUpstream(
        routes(
          [titlePath(HRA), redirect(301, '/id/ukpga/1998/42')],
          [NUMBER_HRA, feed('number-ukpga-1998-42.feed')],
        ),
      );
      const result = await lookup(HRA);
      expect(result).toMatchObject({
        found: true,
        item: 'ukpga/1998/42',
        title: 'Human Rights Act 1998',
      });
      expect(up.paths()).toEqual([titlePath(HRA), NUMBER_HRA]);
    });

    it('for a title no item carries', async () => {
      const up = createUpstream(routes([titlePath(HRA), notFound()]));
      expect((await lookup(HRA)).found).toBe(false);
      expect(up.paths()).toEqual([titlePath(HRA)]);
    });

    it('for a 300 list holding a candidate titled exactly as cited', async () => {
      const up = createUpstream(
        routes(
          [
            titlePath(HRA),
            titleChoices('human-rights-act', (html) =>
              html.replace('>Human Rights Act 1998</a>', '>Human Rights Act</a>'),
            ),
          ],
          [NUMBER_HRA, feed('number-ukpga-1998-42.feed')],
        ),
      );
      const result = await lookup(HRA);
      expect(result).toMatchObject({ found: true, item: 'ukpga/1998/42' });
      expect(result).not.toHaveProperty('candidates');
      expect(up.paths()).toEqual([titlePath(HRA), NUMBER_HRA]);
    });

    it('for a title followed by its number that redirects to one item', async () => {
      const up = createUpstream(
        routes(
          [titlePath(HRA), redirect(301, '/id/ukpga/1998/42')],
          [NUMBER_HRA, feed('number-ukpga-1998-42.feed')],
        ),
      );
      const result = await lookup(`${HRA} (c. 42)`);
      expect(result).toMatchObject({ found: true, item: 'ukpga/1998/42' });
      expect(result).not.toHaveProperty('candidates');
      expect(up.paths()).toEqual([titlePath(HRA), NUMBER_HRA]);
    });

    it('for a title followed by its number whose 300 holds a candidate titled exactly as cited', async () => {
      const up = createUpstream(
        routes(
          [
            titlePath(HRA),
            titleChoices('human-rights-act', (html) =>
              html.replace('>Human Rights Act 1998</a>', '>Human Rights Act</a>'),
            ),
          ],
          [NUMBER_HRA, feed('number-ukpga-1998-42.feed')],
        ),
      );
      const result = await lookup(`${HRA} (c. 42)`);
      expect(result).toMatchObject({ found: true, item: 'ukpga/1998/42' });
      expect(up.paths()).toEqual([titlePath(HRA), NUMBER_HRA]);
    });
  });

  const hraRoutes = (feedResponder: Responder = feed('primary-title-human-rights-act.feed')) =>
    routes([titlePath(HRA), titleChoices('human-rights-act')], [primaryPath(HRA), feedResponder]);
  const HRA_FOUND_GUIDANCE =
    '"Human Rights Act" carries no year; the year 1998 was supplied, since Human Rights Act 1998 is the only primary legislation with that title and a year. Other items matching the title are listed in candidates.';
  /** The Human Rights Act 300 list ranked: the Act carrying the title, other primary legislation, then the rest. */
  const HRA_RANKED = ['ukpga/1998/42', 'asp/2006/16', ...HRA_SECONDARY];
  const HRA_UNREAD = `20 items match "Human Rights Act"; pick one and call uklaw_get_document with its item path. The title carries no year, and the primary legislation with that title was not looked up within this call: add the year to the title, or call uklaw_search_legislation with types primary and title set to "Human Rights Act".`;

  it('resolves Human Rights Act s3 to the one Act carrying the title with a year, in three requests, on both surfaces', async () => {
    const up = createUpstream([...hraRoutes(), { path: S3, respond: ok('<Legislation/>') }]);
    const result = await runToolContract(lookupCitationTool, { citation: 'Human Rights Act s3' });
    expect(result.structuredContent).toMatchObject({
      found: true,
      parsed: { kind: 'title', title: HRA, provision: 'section/3' },
      item: 'ukpga/1998/42',
      id_uri: idUri('ukpga/1998/42'),
      document_uri: 'https://www.legislation.gov.uk/ukpga/1998/42',
      title: 'Human Rights Act 1998',
      type: 'ukpga',
      type_label: 'UK Public General Acts',
      year: 1998,
      number: '42',
      made_date: '1998-11-09',
      provision_path: 'section/3',
      provision_uri: idUri('ukpga/1998/42/section/3'),
      provision_found: true,
      guidance: HRA_FOUND_GUIDANCE,
      attribution: [ATTRIBUTION_LINES.ogl],
    });
    const { candidates } = result.structuredContent as { candidates: { item: string }[] };
    expect(candidates.map((c) => c.item)).toEqual(['asp/2006/16', ...HRA_SECONDARY]);
    expect(candidates[0]).toEqual({
      item: 'asp/2006/16',
      id_uri: idUri('asp/2006/16'),
      title: 'Scottish Commission for Human Rights Act 2006',
    });
    const text = contentText(result);
    expect(text).toContain('## Citation found');
    expect(text).toContain('**Human Rights Act 1998**');
    expect(text).toContain(`**Guidance:** ${HRA_FOUND_GUIDANCE}`);
    expect(text).toContain(
      '| `asp/2006/16` | Scottish Commission for Human Rights Act 2006 | https://www.legislation.gov.uk/id/asp/2006/16 |',
    );
    expect(up.paths()).toEqual([titlePath(HRA), primaryPath(HRA), S3]);
  });

  it.each([
    [
      'Children and Young People (Scotland) Act',
      'children-and-young-people-scotland-act',
      'asp/2014/8',
      2014,
    ],
    [
      'Well-being of Future Generations (Wales) Act',
      'well-being-of-future-generations-wales-act',
      'anaw/2015/2',
      2015,
    ],
  ])(
    'resolves %j to the one Act carrying it with a year, in two requests',
    async (title, name, item, year) => {
      const up = createUpstream(
        routes(
          [titlePath(title), titleChoices(name)],
          [primaryPath(title), feed(`primary-title-${name}.feed`)],
        ),
      );
      const result = await lookup(title);
      expect(result).toMatchObject({ found: true, item, title: `${title} ${year}`, year });
      expect(result.guidance).toBe(
        `"${title}" carries no year; the year ${year} was supplied, since ${title} ${year} is the only primary legislation with that title and a year. Other items matching the title are listed in candidates.`,
      );
      expect(result.candidates?.map((c) => c.item)).not.toContain(item);
      expect(up.paths()).toEqual([titlePath(title), primaryPath(title)]);
    },
  );

  it.each<[string, string, Response, string[], string]>([
    [
      'Criminal Justice Act',
      '/id?title=Criminal%20Justice%20Act',
      titleChoices('criminal-justice-act'),
      [
        'ukpga/2003/44',
        'ukpga/1993/36',
        'ukpga/1991/53',
        'ukpga/1988/33',
        'ukpga/1987/38',
        'ukpga/1982/48',
        'ukpga/1972/71',
        'ukpga/1967/80',
        'ukpga/1965/26',
        'ukpga/Eliz2/9-10/39',
        'ukpga/Geo6/11-12/58',
        'ukpga/Geo5/15-16/86',
        'ukpga/Vict/18-19/126',
        'ukpga/1999/23',
        'asp/2013/3',
        'asp/2006/10',
        'nia/2015/2',
        'ukpga/1994/33',
        'ukpga/2001/16',
        'asp/2010/13',
      ],
      '"Criminal Justice Act" carries no year, and 13 items of primary legislation have that title with a year, listed first in candidates. Add the year to the title, or pick one and call uklaw_get_document with its item path.',
    ],
    [
      'Equality Act',
      '/id?title=Equality%20Act',
      titleChoices('equality-act'),
      [
        'ukpga/2010/15',
        'ukpga/2006/3',
        'ukpga/2023/51',
        'ukpga/2014/9',
        'uksi/2023/1308',
        'ssi/2025/368',
        'ssi/2024/175',
        'ssi/2021/471',
        'ssi/2023/375',
        'ssi/2025/369',
        'ssi/2024/176',
        'ssi/2022/151',
        'ssi/2021/473',
        'wsi/2023/724',
        'wsi/2021/1418',
        'uksi/2021/1322',
        'uksi/2026/787',
        'uksi/2026/788',
        'wsi/2021/1351',
        'uksi/2023/1425',
      ],
      '"Equality Act" carries no year, and 2 items of primary legislation have that title with a year, listed first in candidates. Add the year to the title, or pick one and call uklaw_get_document with its item path.',
    ],
    [
      'Data Protection Act',
      '/id?title=Data%20Protection%20Act',
      multipleChoices('id-title-300'),
      [
        'ukpga/2018/12',
        'ukpga/1998/29',
        'ukpga/1984/35',
        'uksi/2022/1022',
        'uksi/2020/688',
        'uksi/2018/657',
        'uksi/2016/682',
        'uksi/2015/1739',
        'uksi/2023/414',
        'uksi/2025/1128',
        'uksi/2019/1434',
        'uksi/2019/1188',
        'uksi/2018/625',
        'uksi/2026/425',
        'uksi/2024/342',
        'uksi/2022/76',
        'uksi/2015/312',
        'eudn/2019/419',
        'eudn/2010/146',
        'eudn/2002/2',
      ],
      '"Data Protection Act" carries no year, and 3 items of primary legislation have that title with a year, listed first in candidates. Add the year to the title, or pick one and call uklaw_get_document with its item path.',
    ],
  ])(
    'is not found for %j, listing the Acts carrying the title with a year first, in two requests',
    async (title, path, choices, ranked, guidance) => {
      const name = title.toLowerCase().replaceAll(' ', '-');
      const up = createUpstream(
        routes([path, choices], [primaryPath(title), feed(`primary-title-${name}.feed`)]),
      );
      const result = await lookup(title);
      expect(result.found).toBe(false);
      expect(result.item).toBeUndefined();
      expect(result.candidates?.map((c) => c.item)).toEqual(ranked);
      expect(result.guidance).toBe(guidance);
      expect(up.paths()).toEqual([path, primaryPath(title)]);
    },
  );

  it('lists the Acts of a title first on both surfaces when it does not resolve', async () => {
    createUpstream(
      routes(
        ['/id?title=Data%20Protection%20Act', multipleChoices('id-title-300')],
        [primaryPath('Data Protection Act'), feed('primary-title-data-protection-act.feed')],
      ),
    );
    const result = await runToolContract(lookupCitationTool, { citation: 'Data Protection Act' });
    expect(result.structuredContent).toMatchObject({
      found: false,
      candidates: expect.arrayContaining([
        {
          item: 'ukpga/1984/35',
          id_uri: idUri('ukpga/1984/35'),
          title: 'Data Protection Act 1984 (repealed 1.3.2000)',
        },
      ]),
      attribution: [ATTRIBUTION_LINES.ogl, ATTRIBUTION_LINES.eu],
    });
    const text = contentText(result);
    expect(text).toContain('## Citation not resolved');
    expect(text).toContain(
      '| `ukpga/2018/12` | Data Protection Act 2018 | https://www.legislation.gov.uk/id/ukpga/2018/12 |\n| `ukpga/1998/29` | Data Protection Act 1998 |',
    );
    expect(text).toContain('3 items of primary legislation have that title with a year');
  });

  it('lists primary legislation first when none has the title with a year', async () => {
    const title = 'Human Rights';
    const up = createUpstream(
      routes(
        [titlePath(title), titleChoices('human-rights-act')],
        [primaryPath(title), feed('primary-title-human-rights-act.feed')],
      ),
    );
    const result = await lookup(title);
    expect(result.found).toBe(false);
    expect(result.candidates?.map((c) => c.item)).toEqual([
      'asp/2006/16',
      'ukpga/1998/42',
      ...HRA_SECONDARY,
    ]);
    expect(result.guidance).toBe(
      '"Human Rights" carries no year, and no primary legislation has that title with a year. 20 items match it; pick one and call uklaw_get_document with its item path, or call uklaw_search_legislation with title set to its distinctive words.',
    );
    expect(up.paths()).toEqual([titlePath(title), primaryPath(title)]);
  });

  it('lists primary legislation the 300 list left out after the primary legislation it holds, before the rest', async () => {
    createUpstream(
      routes(
        [
          '/id?title=Equality%20Act',
          titleChoices('equality-act', (html) =>
            html.replace(
              '<li><a href="/id/ukpga/2023/51">Worker Protection (Amendment of Equality Act 2010) Act 2023</a></li>',
              '',
            ),
          ),
        ],
        [primaryPath('Equality Act'), feed('primary-title-equality-act.feed')],
      ),
    );
    const result = await lookup('Equality Act');
    expect(result.candidates?.map((c) => c.item).slice(0, 5)).toEqual([
      'ukpga/2010/15',
      'ukpga/2006/3',
      'ukpga/2014/9',
      'ukpga/2023/51',
      'uksi/2023/1308',
    ]);
    expect(result.candidates).toHaveLength(20);
  });

  it('lists the first 20 when more than 20 Acts have the title with a year', async () => {
    const title = 'Criminal Justice Act';
    const everyEntryTitled = fixture('feeds/primary-title-criminal-justice-act.feed').replace(
      /<title>(?!Search Results)[^<]*?(\d{4})<\/title>/g,
      '<title>Criminal Justice Act $1</title>',
    );
    createUpstream(
      routes(
        [titlePath(title), titleChoices('criminal-justice-act')],
        [primaryPath(title), ok(everyEntryTitled, { contentType: 'application/atom+xml' })],
      ),
    );
    const result = await lookup(title);
    expect(result.found).toBe(false);
    expect(result.candidates).toHaveLength(20);
    expect(result.candidates?.map((c) => c.title)).toEqual(
      result.candidates?.map((c) => `Criminal Justice Act ${c.title.slice(-4)}`),
    );
    expect(result.guidance).toBe(
      '"Criminal Justice Act" carries no year, and 51 items of primary legislation have that title with a year, listed first in candidates (the first 20 of them). Add the year to the title, or pick one and call uklaw_get_document with its item path.',
    );
  });

  it('does not resolve when the primary feed has a further page, ranking what it read', async () => {
    const paged = fixture('feeds/primary-title-human-rights-act.feed').replace(
      '<link rel="first"',
      '<link rel="next" type="application/atom+xml" href="http://www.legislation.gov.uk/search/data.feed?type=primary&amp;title=Human%20Rights%20Act&amp;results-count=100&amp;page=2"/><link rel="first"',
    );
    const up = createUpstream(
      hraRoutes(ok(paged, { contentType: 'application/atom+xml;charset=utf-8' })),
    );
    const result = await lookup(HRA);
    expect(result.found).toBe(false);
    expect(result.candidates?.map((c) => c.item)).toEqual(HRA_RANKED);
    expect(result.guidance).toBe(
      '"Human Rights Act" carries no year, and more than 100 items of primary legislation match it, so not all were checked for that title with a year; 1 on the first page has it, listed first in candidates. Add the year to the title, or call uklaw_search_legislation with types primary and title set to "Human Rights Act".',
    );
    expect(up.paths()).toEqual([titlePath(HRA), primaryPath(HRA)]);
  });

  it('lists the ranked 300 candidates when the primary feed read cannot start', async () => {
    const up = createUpstream(hraRoutes(), { pacer: await gatedPacer(1) });
    const result = await lookup(HRA);
    expect(result.found).toBe(false);
    expect(result.candidates?.map((c) => c.item)).toEqual(HRA_RANKED);
    expect(result.guidance).toBe(HRA_UNREAD);
    expect(up.paths()).toEqual([titlePath(HRA)]);
  });

  it.each([
    ['refused (403)', 403],
    ['failing (500)', 500],
  ])('lists the ranked 300 candidates when the primary feed read is %s', async (_name, code) => {
    createUpstream(hraRoutes(status(code)));
    const result = await lookup(HRA);
    expect(result.found).toBe(false);
    expect(result.candidates?.map((c) => c.item)).toEqual(HRA_RANKED);
    expect(result.guidance).toBe(HRA_UNREAD);
  });

  it('fails, rather than answering from the 300 list, when the caller cancels during the primary feed read', async () => {
    let feedAsked: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => {
      feedAsked = resolve;
    });
    createUpstream(
      hraRoutes(
        (request: Request) =>
          new Promise<Response>((_, reject) => {
            feedAsked();
            request.signal.addEventListener('abort', () => reject(request.signal.reason), {
              once: true,
            });
          }),
      ),
    );
    const controller = new AbortController();
    const ctx = createMockContext({ errors: lookupCitationTool.errors, signal: controller.signal });
    const pending = thrown(() =>
      lookupCitationTool.handler(lookupCitationTool.input.parse({ citation: HRA }), ctx),
    );
    const first = await Promise.race([
      asked.then(() => 'feed asked'),
      pending.then(() => 'settled'),
    ]);
    expect(first).toBe('feed asked');
    controller.abort();
    expect((await pending).name).toBe('AbortError');
  });

  describe('followed by its number, when the primary legislation read does not answer', () => {
    const HRA_42 = `${HRA} (c. 42)`;
    /** Every primary feed path a title with its number may be read through, so the test holds whichever one runs. */
    const FEED_PATHS = [
      primaryPath(HRA),
      `/primary/data.feed?title=${encodeURIComponent(HRA)}&number=42&results-count=100`,
    ];
    const anyFeed = (respond: () => Responder): Route[] =>
      FEED_PATHS.map((path) => ({ path, respond: respond() }));

    it('lists the ranked 300 candidates when the read cannot start', async () => {
      const up = createUpstream(
        [
          { path: titlePath(HRA), respond: titleChoices('human-rights-act') },
          ...anyFeed(() => feed('primary-title-human-rights-act.feed')),
        ],
        { pacer: await gatedPacer(1) },
      );
      const result = await lookup(HRA_42);
      expect(result.found).toBe(false);
      expect(result.candidates?.map((c) => c.item)).toEqual(HRA_RANKED);
      expect(result.guidance).toBe(HRA_UNREAD);
      expect(up.paths()).toEqual([titlePath(HRA)]);
    });

    it.each([
      ['refused (403)', 403],
      ['failing (500)', 500],
    ])('lists the ranked 300 candidates when the read is %s', async (_name, code) => {
      const up = createUpstream([
        { path: titlePath(HRA), respond: titleChoices('human-rights-act') },
        ...anyFeed(() => status(code)),
      ]);
      const result = await lookup(HRA_42);
      expect(result.found).toBe(false);
      expect(result.candidates?.map((c) => c.item)).toEqual(HRA_RANKED);
      expect(result.guidance).toBe(HRA_UNREAD);
      const [first, ...rest] = up.paths();
      expect(first).toBe(titlePath(HRA));
      expect(rest.length).toBeGreaterThan(0);
      expect(rest.every((path) => FEED_PATHS.includes(path))).toBe(true);
    });

    it('fails, rather than answering from the 300 list, when the caller cancels during the read', async () => {
      let feedAsked: () => void = () => undefined;
      const asked = new Promise<void>((resolve) => {
        feedAsked = resolve;
      });
      const hang = (): Responder => (request: Request) =>
        new Promise<Response>((_, reject) => {
          feedAsked();
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
        });
      createUpstream([
        { path: titlePath(HRA), respond: titleChoices('human-rights-act') },
        ...anyFeed(hang),
      ]);
      const controller = new AbortController();
      const ctx = createMockContext({
        errors: lookupCitationTool.errors,
        signal: controller.signal,
      });
      const pending = thrown(() =>
        lookupCitationTool.handler(lookupCitationTool.input.parse({ citation: HRA_42 }), ctx),
      );
      const first = await Promise.race([
        asked.then(() => 'feed asked'),
        pending.then(() => 'settled'),
      ]);
      expect(first).toBe('feed asked');
      controller.abort();
      expect((await pending).name).toBe('AbortError');
    });
  });

  describe('followed by its number: the primary legislation carrying that number is read', () => {
    const CJA = 'Criminal Justice Act';
    const CJSA = 'Criminal Justice (Scotland) Act';
    const CYP = 'Children and Young People (Scotland) Act';
    const LLAA = 'London Local Authorities Act';
    const numberedPath = (title: string, number: string) =>
      `/primary/data.feed?title=${encodeURIComponent(title)}&number=${number}&results-count=100`;
    const atom = (body: string) => ok(body, { contentType: 'application/atom+xml;charset=utf-8' });
    /**
     * A title's primary feed narrowed to one number, derived from that title's complete recorded
     * feed: upstream answers `number=` with exactly the entries carrying it (pinned below against
     * a capture). `keep` narrows the title words further, for a longer title of the same words.
     */
    const narrowedBody = (name: string, number: string, keep = (_title: string) => true) => {
      const body = fixture(`feeds/primary-title-${name}.feed`);
      const start = body.indexOf('<entry>');
      const end = body.lastIndexOf('</entry>') + '</entry>'.length;
      const kept = body
        .slice(start, end)
        .split('</entry>')
        .filter(
          (entry) =>
            entry.includes(`<ukm:Number Value="${number}"/>`) &&
            keep(/<title>([^<]*)<\/title>/.exec(entry)?.[1] ?? ''),
        )
        .map((entry) => `${entry}</entry>`);
      return `${body.slice(0, start)}${kept.join('')}${body.slice(end)}`;
    };
    const itemsOf = (body: string) =>
      [...body.matchAll(/<id>http:\/\/www\.legislation\.gov\.uk\/id\/([^<]+)<\/id>/g)].map(
        (m) => m[1],
      );
    const scottish = (title: string) => title.includes('(Scotland)');
    /** A 300 page listing `items`, standing in for a title whose 300 page was not recorded. */
    const choicesOf = (items: [item: string, title: string][]) =>
      titleChoices('criminal-justice-act', (html) =>
        html.replace(
          /(<div id="content">[\s\S]*?<ul>)[\s\S]*?(<\/ul>)/,
          (_match, open: string, close: string) =>
            `${open}${items.map(([item, title]) => `<li><a href="/id/${item}">${title}</a></li>`).join('')}${close}`,
        ),
      );
    /** The Criminal Justice Act 300 list, in page order, less the two Acts carrying the title. */
    const CJA_OTHERS = [
      'ukpga/1999/23',
      'asp/2013/3',
      'asp/2006/10',
      'nia/2015/2',
      'ukpga/1994/33',
      'ukpga/2001/16',
      'asp/2010/13',
      'ukpga/2008/4',
      'ukpga/2015/2',
      'ukpga/2000/43',
      'asp/2025/14',
      'nia/2013/7',
      'ukpga/1998/40',
      'asp/2016/1',
      'asp/2003/7',
      'ukpga/1995/20',
      'ukpga/1998/27',
      'nia/2022/4',
    ];
    /** The title's complete feed is served too, so a lookup reading it instead shows in `paths()`. */
    const cjaRoutes = (number: string, respond: Responder) =>
      routes(
        [titlePath(CJA), titleChoices('criminal-justice-act')],
        [primaryPath(CJA), feed('primary-title-criminal-justice-act.feed')],
        [numberedPath(CJA, number), respond],
      );
    const S142 = '/ukpga/2003/44/section/142/data.xml';
    const CJA_44_FOUND =
      '"Criminal Justice Act" carries no year; the year 2003 was supplied, since Criminal Justice Act 2003 is the only primary legislation with that title and a year carrying chapter 44, the number written after it. Other items matching the title are listed in candidates.';
    const noneCarries = (title: string, cited: string) =>
      `"${title}" carries no year, and no primary legislation with that title and a year carries ${cited}, the number written after it. Check that number, or call uklaw_lookup_citation with "${title}" alone to list the primary legislation with that title and a year.`;

    it.each([
      ['39', ['ukpga/1963/39', 'ukpga/Eliz2/9-10/39']],
      ['44', ['ukpga/2003/44']],
    ])(
      'derives a narrowed feed as upstream answers one: the entries of the complete title feed carrying %s',
      (number, items) => {
        const recorded = itemsOf(
          fixture(`feeds/primary-title-criminal-justice-act-number-${number}.feed`),
        );
        expect(recorded).toEqual(items);
        expect(itemsOf(narrowedBody('criminal-justice-act', number))).toEqual(recorded);
      },
    );

    it('resolves Criminal Justice Act (c. 44) s. 142 to the one Act of that title carrying chapter 44, in three requests, on both surfaces', async () => {
      const up = createUpstream([
        ...cjaRoutes('44', feed('primary-title-criminal-justice-act-number-44.feed')),
        { path: S142, respond: ok('<Legislation/>') },
      ]);
      const result = await runToolContract(lookupCitationTool, {
        citation: `${CJA} (c. 44) s. 142`,
      });
      expect(result.structuredContent).toMatchObject({
        found: true,
        parsed: {
          kind: 'title',
          type: 'ukpga',
          number: '44',
          title: CJA,
          provision: 'section/142',
        },
        item: 'ukpga/2003/44',
        id_uri: idUri('ukpga/2003/44'),
        document_uri: 'https://www.legislation.gov.uk/ukpga/2003/44',
        title: 'Criminal Justice Act 2003',
        type: 'ukpga',
        type_label: 'UK Public General Acts',
        year: 2003,
        number: '44',
        made_date: '2003-11-20',
        provision_path: 'section/142',
        provision_uri: idUri('ukpga/2003/44/section/142'),
        provision_found: true,
        guidance: CJA_44_FOUND,
        attribution: [ATTRIBUTION_LINES.ogl],
      });
      const { candidates } = result.structuredContent as { candidates: { item: string }[] };
      expect(candidates.map((c) => c.item)).toEqual(['ukpga/1993/36', ...CJA_OTHERS]);
      const text = contentText(result);
      expect(text).toContain('## Citation found');
      expect(text).toContain('**Criminal Justice Act 2003**');
      expect(text).toContain('- Item: `ukpga/2003/44`');
      expect(text).toContain(`**Guidance:** ${CJA_44_FOUND}`);
      expect(text).toContain(
        '| `ukpga/1993/36` | Criminal Justice Act 1993 | https://www.legislation.gov.uk/id/ukpga/1993/36 |',
      );
      expect(up.paths()).toEqual([titlePath(CJA), numberedPath(CJA, '44'), S142]);
    });

    it('resolves Criminal Justice Act (c. 39) to the regnal-year Act carrying chapter 39, over the recorded feed', async () => {
      const up = createUpstream(
        cjaRoutes('39', feed('primary-title-criminal-justice-act-number-39.feed')),
      );
      const result = await lookup(`${CJA} (c. 39)`);
      expect(result).toMatchObject({
        found: true,
        item: 'ukpga/Eliz2/9-10/39',
        title: 'Criminal Justice Act 1961',
        year: 1961,
        number: '39',
        made_date: '1961-07-19',
      });
      expect(result.guidance).toBe(
        '"Criminal Justice Act" carries no year; the year 1961 was supplied, since Criminal Justice Act 1961 is the only primary legislation with that title and a year carrying chapter 39, the number written after it. Other items matching the title are listed in candidates.',
      );
      expect(result.candidates?.map((c) => c.item)).toEqual([
        'ukpga/2003/44',
        'ukpga/1993/36',
        ...CJA_OTHERS,
      ]);
      expect(up.paths()).toEqual([titlePath(CJA), numberedPath(CJA, '39')]);
    });

    it.each<[string, string, () => Responder]>([
      [
        'chapter 40, carried only by an Act of another title',
        '40',
        () => atom(narrowedBody('criminal-justice-act', '40')),
      ],
      [
        'chapter 99, carried by nothing matching the title',
        '99',
        () => feed('search-zero-hits.feed'),
      ],
    ])(
      'is not found for a chapter no Act of the title carries: %s',
      async (_name, number, respond) => {
        const up = createUpstream(cjaRoutes(number, respond()));
        const result = await lookup(`${CJA} (c. ${number})`);
        expect(result.found).toBe(false);
        expect(result.item).toBeUndefined();
        expect(result.guidance).toBe(noneCarries(CJA, `chapter ${number}`));
        expect(result.candidates?.map((c) => c.item)).toEqual([
          'ukpga/2003/44',
          'ukpga/1993/36',
          ...CJA_OTHERS,
        ]);
        expect(up.paths()).toEqual([titlePath(CJA), numberedPath(CJA, number)]);
      },
    );

    it('is not found when several Acts of the title carry the chapter, listing them first on both surfaces, over the recorded feed', async () => {
      const FA = 'Finance Act';
      const up = createUpstream(
        routes(
          [
            titlePath(FA),
            choicesOf([
              ['ukpga/2024/3', 'Finance Act 2024'],
              ['ukpga/2023/30', 'Finance (No. 2) Act 2023'],
              ['ukpga/2015/11', 'Finance Act 2015'],
              ['ukpga/2023/1', 'Finance Act 2023'],
            ]),
          ],
          [numberedPath(FA, '11'), feed('primary-title-finance-act-number-11.feed')],
        ),
      );
      const guidance =
        '"Finance Act" carries no year, and 4 items of primary legislation with that title and a year carry chapter 11, the number written after it, listed first in candidates. Add the year to the title, or pick one and call uklaw_get_document with its item path.';
      const result = await runToolContract(lookupCitationTool, { citation: `${FA} (c. 11)` });
      expect(result.structuredContent).toMatchObject({
        found: false,
        parsed: { kind: 'title', type: 'ukpga', number: '11', title: FA },
        guidance,
        attribution: [ATTRIBUTION_LINES.ogl],
      });
      const { candidates } = result.structuredContent as { candidates: { item: string }[] };
      expect(candidates.map((c) => c.item)).toEqual([
        'ukpga/2026/11',
        'ukpga/2015/11',
        'ukpga/2011/11',
        'ukpga/2007/11',
        'ukpga/2024/3',
        'ukpga/2023/1',
        'ukpga/2023/30',
        'asp/2012/11',
      ]);
      expect(candidates[0]).toEqual({
        item: 'ukpga/2026/11',
        id_uri: idUri('ukpga/2026/11'),
        title: 'Finance Act 2026',
      });
      const text = contentText(result);
      expect(text).toContain('## Citation not resolved');
      expect(text).toContain(
        '| `ukpga/2026/11` | Finance Act 2026 | https://www.legislation.gov.uk/id/ukpga/2026/11 |\n| `ukpga/2015/11` | Finance Act 2015 |',
      );
      expect(text).toContain(`**Guidance:** ${guidance}`);
      expect(up.paths()).toEqual([titlePath(FA), numberedPath(FA, '11')]);
    });

    it('lists the first 20 when more than 20 Acts of the title carry the chapter', async () => {
      /** Every entry of the recorded feed titled as cited and numbered 7. */
      const everyEntry = fixture('feeds/primary-title-criminal-justice-act.feed')
        .replace(
          /<title>(?!Search Results)[^<]*?(\d{4})<\/title>/g,
          '<title>Criminal Justice Act $1</title>',
        )
        .replace(/<ukm:Number Value="\d+"\/>/g, '<ukm:Number Value="7"/>');
      createUpstream(cjaRoutes('7', atom(everyEntry)));
      const result = await lookup(`${CJA} (c. 7)`);
      expect(result.found).toBe(false);
      expect(result.candidates).toHaveLength(20);
      expect(result.candidates?.map((c) => c.title)).toEqual(
        result.candidates?.map((c) => `Criminal Justice Act ${c.title.slice(-4)}`),
      );
      expect(result.guidance).toBe(
        '"Criminal Justice Act" carries no year, and 51 items of primary legislation with that title and a year carry chapter 7, the number written after it, listed first in candidates (the first 20 of them). Add the year to the title, or pick one and call uklaw_get_document with its item path.',
      );
    });

    it('reads the number off each entry, so a feed answered without narrowing still resolves only the Act carrying it', async () => {
      const up = createUpstream(cjaRoutes('44', feed('primary-title-criminal-justice-act.feed')));
      const result = await lookup(`${CJA} (c. 44)`);
      expect(result).toMatchObject({ found: true, item: 'ukpga/2003/44' });
      expect(result.guidance).toBe(CJA_44_FOUND);
      expect(up.paths()).toEqual([titlePath(CJA), numberedPath(CJA, '44')]);
    });

    it('does not resolve when the narrowed feed has a further page, listing what it read first', async () => {
      const paged = narrowedBody('criminal-justice-act', '44').replace(
        '<link rel="first"',
        '<link rel="next" type="application/atom+xml" href="http://www.legislation.gov.uk/search/data.feed?type=primary&amp;number=44&amp;title=Criminal%20Justice%20Act&amp;results-count=100&amp;page=2"/><link rel="first"',
      );
      const up = createUpstream(cjaRoutes('44', atom(paged)));
      const result = await lookup(`${CJA} (c. 44)`);
      expect(result.found).toBe(false);
      expect(result.candidates?.map((c) => c.item)).toEqual([
        'ukpga/2003/44',
        'ukpga/1993/36',
        ...CJA_OTHERS,
      ]);
      expect(result.guidance).toBe(
        '"Criminal Justice Act" carries no year, and more than 100 items of primary legislation carrying chapter 44 match it, so not all were checked for that title with a year; 1 on the first page has it, listed first in candidates. Add the year to the title, or call uklaw_search_legislation with types primary and title set to "Criminal Justice Act".',
      );
      expect(up.paths()).toEqual([titlePath(CJA), numberedPath(CJA, '44')]);
    });

    describe('a series number, (asp N), keeps only items of that series', () => {
      const cjsaRoutes = (number: string) =>
        routes(
          [titlePath(CJSA), titleChoices('criminal-justice-act')],
          [
            numberedPath(CJSA, number),
            atom(narrowedBody('criminal-justice-act', number, scottish)),
          ],
        );

      it('resolves Criminal Justice (Scotland) Act (asp 7), a title six Acts carry with a year, in two requests', async () => {
        const up = createUpstream(cjsaRoutes('7'));
        const result = await lookup(`${CJSA} (asp 7)`);
        expect(result).toMatchObject({
          found: true,
          parsed: { kind: 'title', type: 'asp', number: '7', title: CJSA },
          item: 'asp/2003/7',
          title: 'Criminal Justice (Scotland) Act 2003',
          year: 2003,
        });
        expect(result.guidance).toBe(
          `"${CJSA}" carries no year; the year 2003 was supplied, since Criminal Justice (Scotland) Act 2003 is the only primary legislation with that title and a year carrying asp number 7, the number written after it. Other items matching the title are listed in candidates.`,
        );
        expect(result.candidates?.map((c) => c.item).slice(0, 2)).toEqual([
          'asp/2016/1',
          'ukpga/1995/20',
        ]);
        expect(up.paths()).toEqual([titlePath(CJSA), numberedPath(CJSA, '7')]);
      });

      it('is not found for (asp 39), though an Act of the title is chapter 39, listing that Act first', async () => {
        const up = createUpstream(cjsaRoutes('39'));
        const result = await lookup(`${CJSA} (asp 39)`);
        expect(result.found).toBe(false);
        expect(result.guidance).toBe(noneCarries(CJSA, 'asp number 39'));
        expect(result.candidates?.map((c) => c.item).slice(0, 4)).toEqual([
          'ukpga/1963/39',
          'asp/2016/1',
          'asp/2003/7',
          'ukpga/1995/20',
        ]);
        expect(up.paths()).toEqual([titlePath(CJSA), numberedPath(CJSA, '39')]);
      });

      const cypRoutes = (number: string) =>
        routes(
          [titlePath(CYP), titleChoices('children-and-young-people-scotland-act')],
          [primaryPath(CYP), feed('primary-title-children-and-young-people-scotland-act.feed')],
          [
            numberedPath(CYP, number),
            atom(narrowedBody('children-and-young-people-scotland-act', number)),
          ],
        );

      it('resolves Children and Young People (Scotland) Act (asp 8), the one Act of the title, in two requests', async () => {
        const up = createUpstream(cypRoutes('8'));
        const result = await lookup(`${CYP} (asp 8)`);
        expect(result).toMatchObject({
          found: true,
          parsed: { kind: 'title', type: 'asp', number: '8', title: CYP },
          item: 'asp/2014/8',
        });
        expect(up.paths()).toEqual([titlePath(CYP), numberedPath(CYP, '8')]);
      });

      it('is not found for a number the one Act of the title does not carry, listing that Act first, in two requests', async () => {
        const up = createUpstream(cypRoutes('9'));
        const result = await lookup(`${CYP} (asp 9)`);
        expect(result.found).toBe(false);
        expect(result.candidates?.[0]).toEqual({
          item: 'asp/2014/8',
          id_uri: idUri('asp/2014/8'),
          title: `${CYP} 2014`,
        });
        expect(result.guidance).toBe(noneCarries(CYP, 'asp number 9'));
        expect(up.paths()).toEqual([titlePath(CYP), numberedPath(CYP, '9')]);
      });
    });

    it('resolves a Local Act’s roman chapter, London Local Authorities Act (c. ii), by its arabic number, in two requests', async () => {
      const up = createUpstream(
        routes(
          [titlePath(LLAA), choicesOf([['ukla/2007/2', 'London Local Authorities Act 2007']])],
          [numberedPath(LLAA, '2'), feed('number-ukla-2007-2.feed')],
        ),
      );
      const result = await lookup(`${LLAA} (c. ii)`);
      expect(result).toMatchObject({
        found: true,
        parsed: { kind: 'title', type: 'ukla', number: '2', title: LLAA },
        item: 'ukla/2007/2',
        title: 'London Local Authorities Act 2007',
        type: 'ukla',
        year: 2007,
      });
      expect(result.guidance).toBe(
        `"${LLAA}" carries no year; the year 2007 was supplied, since London Local Authorities Act 2007 is the only primary legislation with that title and a year carrying ukla number 2, the number written after it.`,
      );
      expect(result).not.toHaveProperty('candidates');
      expect(up.paths()).toEqual([titlePath(LLAA), numberedPath(LLAA, '2')]);
    });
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

  describe('an Annex, an Appendix, and chained "of" clauses', () => {
    const gdpr = (provision: string) => `/eur/2016/679/${provision}/data.xml`;
    const dpa = (provision: string) => `/ukpga/2018/12/${provision}/data.xml`;
    /** The requests before the provision check: the UK GDPR's listing feed, or the DPA 2018's title then listing feed. */
    const GDPR_FIRST: [string, () => Response][] = [
      [NUMBER_GDPR, () => feed('number-eur-2016-679.feed')],
    ];
    const DPA_FIRST: [string, () => Response][] = [
      [TITLE_DPA, () => redirect(301, '/id/ukpga/2018/12')],
      [NUMBER_DPA, () => feed('number-ukpga-2018-12.feed')],
    ];

    it.each<[string, [string, () => Response][], string, string, () => Response, boolean]>([
      ['UK GDPR Annex 1', GDPR_FIRST, 'eur/2016/679', 'annex/1', () => ok('<Legislation/>'), true],
      [
        'Annex 1 to the UK GDPR',
        GDPR_FIRST,
        'eur/2016/679',
        'annex/1',
        () => ok('<Legislation/>'),
        true,
      ],
      [
        'Regulation (EU) 2016/679, Annex 1, para. 1',
        GDPR_FIRST,
        'eur/2016/679',
        'annex/1/1',
        () => clml('eur-2016-679-annex-1-1.xml'),
        true,
      ],
      ['UK GDPR Annex I', GDPR_FIRST, 'eur/2016/679', 'annex/I', () => notFound(), false],
      [
        'Section 4A of Chapter III of the UK GDPR',
        GDPR_FIRST,
        'eur/2016/679',
        'chapter/III/section/4A',
        () => ok('<Legislation/>'),
        true,
      ],
      [
        'Chapter 2 of Part 3 of the Data Protection Act 2018',
        DPA_FIRST,
        'ukpga/2018/12',
        'part/3/chapter/2',
        () => ok('<Legislation/>'),
        true,
      ],
      [
        'section 45 of Chapter 3 of Part 3 of the Data Protection Act 2018',
        DPA_FIRST,
        'ukpga/2018/12',
        'section/45',
        () => clml('ukpga-2018-12-section-45.xml'),
        true,
      ],
      [
        'paragraph 3 of Part 1 of Schedule 2 to the Data Protection Act 2018',
        DPA_FIRST,
        'ukpga/2018/12',
        'schedule/2/part/1/paragraph/3',
        () => notFound(),
        false,
      ],
    ])(
      'checks %j at the provision path its clauses compose to, on both surfaces',
      async (citation, first, item, provision, respond, found) => {
        const check = item === 'eur/2016/679' ? gdpr(provision) : dpa(provision);
        const up = createUpstream([
          ...first.map(([path, answer]) => ({ path, respond: answer() })),
          { path: check, respond: respond() },
        ]);
        const result = await runToolContract(lookupCitationTool, { citation });
        expect(result.structuredContent).toMatchObject({
          found: true,
          parsed: { provision },
          item,
          provision_path: provision,
          provision_uri: `https://www.legislation.gov.uk/id/${item}/${provision}`,
          provision_found: found,
        });
        expect(contentText(result)).toContain(
          `- Provision: \`${provision}\` (https://www.legislation.gov.uk/id/${item}/${provision}) — ${found ? 'exists' : 'not found'} in the current version (provision_found: ${found})`,
        );
        expect(up.paths()).toEqual([...first.map(([path]) => path), check]);
        expect(up.unhandled).toEqual([]);
      },
    );

    it('looks up "UK GDPR Annex Ia" as a title, reading no provision from it', async () => {
      const TITLE = '/id?title=UK%20GDPR%20Annex%20Ia';
      const up = createUpstream([{ path: TITLE, respond: notFound() }]);
      const result = await lookup('UK GDPR Annex Ia');
      expect(result).toMatchObject({
        found: false,
        parsed: { kind: 'title', title: 'UK GDPR Annex Ia' },
      });
      expect(result).not.toHaveProperty('provision_path');
      expect(up.paths()).toEqual([TITLE]);
    });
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
    [
      '1954 c. 33 (N.I.)',
      '/apni/1954/data.feed?number=33',
      { type: 'apni', year: '1954', number: '33' },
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

    it('recovers a transposed pair of letters by chapter, disclosing the fallback', async () => {
      const title = '/id?title=Human%20Rigths%20Act%201998';
      const up = createUpstream(
        routes([title, notFound()], [NUMBER_1998_42, feed('number-ukpga-1998-42.feed')]),
      );
      const result = await runToolContract(lookupCitationTool, {
        citation: 'Human Rigths Act 1998 (c. 42)',
      });
      const guidance =
        '"Human Rigths Act 1998" did not resolve as a short title; the item was found by its chapter number, 1998 c. 42.';
      expect(result.structuredContent).toMatchObject({ found: true, item: HRA.item, guidance });
      expect(contentText(result)).toContain(guidance);
      expect(up.paths()).toEqual([title, NUMBER_1998_42]);
    });

    it('offers the Greater London Authority Act as a choice for an unrelated title, even on a unique chapter hit', async () => {
      const title = '/id?title=Human%20Rights%20Act%201999';
      const number = '/ukpga/1999/data.feed?number=29';
      const up = createUpstream(
        routes([title, notFound()], [number, feed('number-ukpga-1999-29.feed')]),
      );
      const result = await runToolContract(lookupCitationTool, {
        citation: 'Human Rights Act 1999 (c. 29)',
      });
      expect(result.structuredContent).toMatchObject({
        found: false,
        candidates: [{ item: 'ukpga/1999/29', title: 'Greater London Authority Act 1999' }],
        guidance: expect.stringContaining('1999 c. 29'),
      });
      expect(contentText(result)).toContain('Greater London Authority Act 1999');
      expect(contentText(result)).toContain('**Found:** false');
      expect(up.paths()).toEqual([title, number]);
    });
  });

  /**
   * A title followed by the series number legislation.gov.uk prints after it: the number is
   * left out of the title lookup and checked against the item the title resolves to, as a
   * chapter is (Design Decision 70), on every type of item, since it is the item's own number.
   */
  describe('a title followed by its series number', () => {
    const DPA_COMMENCEMENT =
      'Data Protection Act 2018 (Commencement No. 1 and Transitional and Saving Provisions) Regulations 2018';
    const titlePath = (title: string) => `/id?title=${encodeURIComponent(title)}`;
    const TITLE_DPA_COMMENCEMENT = titlePath(DPA_COMMENCEMENT);
    const NUMBER_UKSI_2018_625 = '/uksi/2018/data.feed?number=625';
    const NUMBER_UKSI_2020_565 = '/uksi/2020/data.feed?number=565';
    const CYP = 'Children and Young People (Scotland) Act 2014';
    const TITLE_CYP = titlePath(CYP);
    const NUMBER_ASP_2014_8 = '/asp/2014/data.feed?number=8';
    const idUri = (item: string) => `https://www.legislation.gov.uk/id/${item}`;
    const DPA_COMMENCEMENT_ITEM = {
      item: 'uksi/2018/625',
      id_uri: idUri('uksi/2018/625'),
      title:
        'The Data Protection Act 2018 (Commencement No. 1 and Transitional and Saving Provisions) Regulations 2018',
    };
    const commencementRoutes = (): Route[] =>
      routes(
        [TITLE_DPA_COMMENCEMENT, redirect(301, '/id/uksi/2018/625')],
        [NUMBER_UKSI_2018_625, feed('number-uksi-2018-625.feed')],
        [NUMBER_UKSI_2020_565, feed('number-uksi-2020-565.feed')],
      );

    const abbreviated = 'Data Protection Act 2018 (Commencement) Regulations 2018';
    it.each([
      [
        'Rheoliadau Casglu a Rheoli Trethi (Costau Ardoll Ymwelwyr) (Cymru) 2026',
        'W.S.I. 2026/26',
        'wsi/2026/26',
      ],
      [
        'Tax Collection & Management (Visitor Levy Costs) (Wales) Regulations 2026',
        'W.S.I. 2026/26',
        'wsi/2026/26',
      ],
      ['Justice Act (NI) 2016', 'c. 21 (N.I.)', 'nia/2016/21'],
      ['Justice Act (N.I.) 2016', 'c. 21 (N.I.)', 'nia/2016/21'],
      [
        'The Mobile Homes Act 2013 (Commencement Number 2) (England) Order 2020',
        'S.I. 2020/565',
        'uksi/2020/565',
      ],
      ['HRA 1998', 'c. 42', 'ukpga/1998/42'],
      ['D.P.A. 2018', 'c. 12', 'ukpga/2018/12'],
    ])(
      'checks the published title or its abbreviation for %s after a title miss',
      async (title, suffix, item) => {
        const [type, year, number] = item.split('/');
        const listing = `/${type}/${year}/data.feed?number=${number}`;
        const up = createUpstream(
          routes(
            [titlePath(title), notFound()],
            [listing, feed(`number-${type}-${year}-${number}.feed`)],
          ),
        );
        const result = await runToolContract(lookupCitationTool, {
          citation: `${title} (${suffix})`,
        });
        expect(result.structuredContent).toMatchObject({
          found: true,
          item,
          guidance: expect.stringContaining(title),
        });
        expect(contentText(result)).toContain(`- Item: \`${item}\``);
        expect(up.paths()).toEqual([titlePath(title), listing]);
      },
    );

    const choices = () =>
      new Response(
        `<div id="content">
        <li><a href="/id/uksi/2019/1434">The Data Protection Act 2018 (Commencement No. 3) Regulations 2019</a></li>
        <li><a href="/id/uksi/2019/1188">The Data Protection Act 2018 (Commencement No. 2) Regulations 2019</a></li>
        <li><a href="/id/uksi/2018/625">${DPA_COMMENCEMENT_ITEM.title}</a></li>
      </div>`,
        { status: 300, headers: { 'content-type': 'text/html' } },
      );

    it.each(['C. 5', 'c. 5', 'S.I. 2020/565'])(
      'keeps the title choices on a miss with (%s), without checking a provision',
      async (suffix) => {
        const series = suffix.startsWith('S.');
        const up = createUpstream(
          routes(
            [titlePath(abbreviated), choices()],
            [NUMBER_UKSI_2020_565, feed('number-uksi-2020-565.feed')],
          ),
        );
        const result = await runToolContract(lookupCitationTool, {
          citation: `${abbreviated} (${suffix}) reg. 2`,
        });
        const items = ['uksi/2019/1434', 'uksi/2019/1188', 'uksi/2018/625'];
        if (series) items.push('uksi/2020/565');
        expect(result.structuredContent).toMatchObject({
          found: false,
          candidates: items.map((item) => ({ item })),
          guidance: expect.stringContaining('uklaw_get_document'),
        });
        expect(result.structuredContent).not.toHaveProperty('provision_found');
        const text = contentText(result);
        expect(text).toContain('**Found:** false');
        expect(text).toContain('uklaw_get_document');
        for (const item of items) expect(text).toContain(item);
        if (!series) {
          expect(result.structuredContent).not.toHaveProperty('parsed.type');
          expect(result.structuredContent).not.toHaveProperty('parsed.number');
          expect(text).not.toContain('ukpga');
        }
        expect(up.paths()).toEqual([
          titlePath(abbreviated),
          ...(series ? [NUMBER_UKSI_2020_565] : []),
        ]);
        expect(up.unhandled).toEqual([]);
      },
    );

    it.each([
      ['2020/565', NUMBER_UKSI_2020_565, 'number-uksi-2020-565.feed'],
      ['2018/625', NUMBER_UKSI_2018_625, 'number-uksi-2018-625.feed'],
    ])(
      'reserves room for SI %s once even in a full list of choices',
      async (number, path, file) => {
        const title = 'Data Protection 2018';
        createUpstream(
          routes([titlePath(title), multipleChoices('id-title-300')], [path, feed(file)]),
        );
        const result = await runToolContract(lookupCitationTool, {
          citation: `${title} (SI ${number})`,
        });
        const output = lookupCitationTool.output.parse(result.structuredContent);
        expect(output.found).toBe(false);
        expect(output.candidates).toHaveLength(20);
        expect(output.candidates?.filter((c) => c.item === `uksi/${number}`)).toHaveLength(1);
        expect(contentText(result)).toContain(`uksi/${number}`);
      },
    );

    it('recovers the abbreviated title by its own series number', async () => {
      const up = createUpstream(
        routes(
          [titlePath(abbreviated), choices()],
          [NUMBER_UKSI_2018_625, feed('number-uksi-2018-625.feed')],
        ),
      );
      const result = await lookup(`${abbreviated} (SI 2018/625)`);
      expect(result).toMatchObject({
        found: true,
        item: 'uksi/2018/625',
        guidance: expect.stringContaining('found by'),
      });
      expect(up.paths()).toEqual([titlePath(abbreviated), NUMBER_UKSI_2018_625]);
    });

    it.each([
      DPA_COMMENCEMENT.replace('No. 1', 'No. 2'),
      DPA_COMMENCEMENT.replace('2018', '2017'),
      DPA_COMMENCEMENT.replace('Saving', 'Housing'),
      'Regulations 2018',
      'Data Protection Act 2018',
    ])('does not verify %s by a series number alone', async (title) => {
      createUpstream(
        routes(
          [titlePath(title), notFound()],
          [NUMBER_UKSI_2018_625, feed('number-uksi-2018-625.feed')],
        ),
      );
      expect(await lookup(`${title} (SI 2018/625)`)).toMatchObject({
        found: false,
        candidates: [DPA_COMMENCEMENT_ITEM],
      });
    });

    it('resolves a title followed by its S.I. number in two requests, echoing the number, on both surfaces', async () => {
      const up = createUpstream(commencementRoutes());
      const result = await runToolContract(lookupCitationTool, {
        citation: `${DPA_COMMENCEMENT} (S.I. 2018/625)`,
      });
      expect(result.structuredContent).toEqual({
        found: true,
        parsed: {
          kind: 'title',
          type: 'uksi',
          year: '2018',
          number: '625',
          title: DPA_COMMENCEMENT,
        },
        item: 'uksi/2018/625',
        id_uri: idUri('uksi/2018/625'),
        document_uri: 'https://www.legislation.gov.uk/uksi/2018/625',
        title: DPA_COMMENCEMENT_ITEM.title,
        type: 'uksi',
        type_label: 'UK Statutory Instruments',
        year: 2018,
        number: '625',
        made_date: '2018-05-24',
        attribution: [ATTRIBUTION_LINES.ogl],
      });
      const text = contentText(result);
      expect(text).toContain('## Citation found');
      expect(text).toContain(
        `**Parsed:** kind title, type uksi, year 2018, number 625, title "${DPA_COMMENCEMENT}"`,
      );
      expect(up.paths()).toEqual([TITLE_DPA_COMMENCEMENT, NUMBER_UKSI_2018_625]);
    });

    it('resolves a Scottish Act followed by its year-less asp number in two requests', async () => {
      const up = createUpstream(
        routes(
          [TITLE_CYP, redirect(301, '/id/asp/2014/8')],
          [NUMBER_ASP_2014_8, feed('number-asp-2014-8.feed')],
        ),
      );
      const result = await lookup(`${CYP} (asp 8)`);
      expect(result).toMatchObject({
        found: true,
        parsed: { kind: 'title', type: 'asp', year: '2014', number: '8', title: CYP },
        item: 'asp/2014/8',
        title: CYP,
        made_date: '2014-03-27',
      });
      expect(result).not.toHaveProperty('guidance');
      expect(up.paths()).toEqual([TITLE_CYP, NUMBER_ASP_2014_8]);
    });

    it('reads the year of the title, not a four-digit number, for the parsed year', async () => {
      const title = 'The Data Protection Act 2018 (Commencement No. 3) Regulations 2019';
      const up = createUpstream([{ path: titlePath(title), respond: notFound() }], {
        pacer: await gatedPacer(1),
      });
      const result = await lookup(`${title} (S.I. 2019/1434)`);
      expect(result.parsed).toEqual({
        kind: 'title',
        type: 'uksi',
        year: '2019',
        number: '1434',
        title,
      });
      expect(up.paths()).toEqual([titlePath(title)]);
    });

    it('is not found when the number names another item, listing the title’s item then the number’s, in three requests and with no provision check, on both surfaces', async () => {
      const up = createUpstream(commencementRoutes());
      const result = await runToolContract(lookupCitationTool, {
        citation: `${DPA_COMMENCEMENT} (S.I. 2020/565) reg. 2`,
      });
      const guidance = `"${DPA_COMMENCEMENT}" resolves to uksi/2018/625, but the number written after it, uksi/2020/565, is uksi/2020/565 (The Mobile Homes Act 2013 (Commencement No. 2) (England) Order 2020). The citation names two items: pick the one it means and call uklaw_get_document with its item path.`;
      expect(result.structuredContent).toEqual({
        found: false,
        parsed: {
          kind: 'title',
          type: 'uksi',
          year: '2020',
          number: '565',
          title: DPA_COMMENCEMENT,
          provision: 'regulation/2',
        },
        candidates: [
          DPA_COMMENCEMENT_ITEM,
          {
            item: 'uksi/2020/565',
            id_uri: idUri('uksi/2020/565'),
            title: 'The Mobile Homes Act 2013 (Commencement No. 2) (England) Order 2020',
          },
        ],
        guidance,
        attribution: [ATTRIBUTION_LINES.ogl],
      });
      const text = contentText(result);
      expect(text).toContain('## Citation not resolved');
      expect(text).toContain(
        '| `uksi/2018/625` | The Data Protection Act 2018 (Commencement No. 1 and Transitional and Saving Provisions) Regulations 2018 | https://www.legislation.gov.uk/id/uksi/2018/625 |',
      );
      expect(text).toContain('the number written after it, uksi/2020/565, is uksi/2020/565');
      expect(up.paths()).toEqual([
        TITLE_DPA_COMMENCEMENT,
        NUMBER_UKSI_2018_625,
        NUMBER_UKSI_2020_565,
      ]);
    });

    it('lists only the title’s item when the number names nothing', async () => {
      const none = '/uksi/2018/data.feed?number=99999';
      const up = createUpstream([
        ...commencementRoutes(),
        { path: none, respond: feed('search-zero-hits.feed') },
      ]);
      const result = await lookup(`${DPA_COMMENCEMENT} (S.I. 2018/99999)`);
      expect(result.found).toBe(false);
      expect(result.candidates).toEqual([DPA_COMMENCEMENT_ITEM]);
      expect(result.guidance).toBe(
        `"${DPA_COMMENCEMENT}" resolves to uksi/2018/625, but no UK Statutory Instruments item is numbered 2018/99999, the number written after it. Check that number, or call uklaw_get_document with item uksi/2018/625.`,
      );
      expect(up.paths()).toEqual([TITLE_DPA_COMMENCEMENT, NUMBER_UKSI_2018_625, none]);
    });

    it('keeps the title’s item and routes to the number when its read cannot start', async () => {
      const up = createUpstream(commencementRoutes(), { pacer: await gatedPacer(2) });
      const result = await lookup(`${DPA_COMMENCEMENT} (S.I. 2020/565)`);
      expect(result.found).toBe(false);
      expect(result.candidates).toEqual([DPA_COMMENCEMENT_ITEM]);
      expect(result.guidance).toBe(
        `"${DPA_COMMENCEMENT}" resolves to uksi/2018/625, but the number written after it, uksi/2020/565, could not be looked up within this call. Call uklaw_lookup_citation with "uksi/2020/565" to see what it names, or uklaw_get_document with item uksi/2018/625.`,
      );
      expect(up.paths()).toEqual([TITLE_DPA_COMMENCEMENT, NUMBER_UKSI_2018_625]);
    });

    it('keeps the title’s item when the number’s read is refused, and fails when the caller cancels during it', async () => {
      createUpstream([
        ...commencementRoutes().filter((r) => r.path !== NUMBER_UKSI_2020_565),
        { path: NUMBER_UKSI_2020_565, respond: status(429) },
      ]);
      const refused = await lookup(`${DPA_COMMENCEMENT} (S.I. 2020/565)`);
      expect(refused).toMatchObject({ found: false, candidates: [DPA_COMMENCEMENT_ITEM] });
      expect(refused.guidance).toContain('could not be looked up within this call');

      let numberAsked: () => void = () => undefined;
      const asked = new Promise<void>((resolve) => {
        numberAsked = resolve;
      });
      createUpstream([
        ...commencementRoutes().filter((r) => r.path !== NUMBER_UKSI_2020_565),
        {
          path: NUMBER_UKSI_2020_565,
          respond: (request: Request) =>
            new Promise<Response>((_, reject) => {
              numberAsked();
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
          lookupCitationTool.input.parse({ citation: `${DPA_COMMENCEMENT} (S.I. 2020/565)` }),
          ctx,
        ),
      );
      await asked;
      controller.abort();
      expect((await pending).name).toBe('AbortError');
    });

    /**
     * Each printed form, after a title that resolves to the item it numbers: hydration cannot
     * start (one free request), so the answer shows the agreeing number spends no request.
     */
    it.each([
      [`${DPA_COMMENCEMENT} (SI 2018/625)`, DPA_COMMENCEMENT, 'uksi/2018/625'],
      [`${DPA_COMMENCEMENT} (S.I. 2018 No. 625)`, DPA_COMMENCEMENT, 'uksi/2018/625'],
      [
        'The Regulated Services (Registration) (Wales) Regulations 2017 (S.I. 2017/1098 (W. 278))',
        'The Regulated Services (Registration) (Wales) Regulations 2017',
        'wsi/2017/1098',
      ],
      [
        'Health and Personal Social Services Order 1978 (S.I. 1978/1907 (N.I. 26))',
        'Health and Personal Social Services Order 1978',
        'nisi/1978/1907',
      ],
      [
        'The Mobile Homes Act 2013 (Commencement No. 2) (England) Order 2020 (S.I. 2020/565 (C. 24))',
        'The Mobile Homes Act 2013 (Commencement No. 2) (England) Order 2020',
        'uksi/2020/565',
      ],
      [
        'The Visitor Levy (Amendment of Returns and Miscellaneous Amendment) (Scotland) Regulations 2026 (S.S.I. 2026/355)',
        'The Visitor Levy (Amendment of Returns and Miscellaneous Amendment) (Scotland) Regulations 2026',
        'ssi/2026/355',
      ],
      [
        'Gas Safety (Management) Regulations (Northern Ireland) 1997 (S.R. 1997 No. 195)',
        'Gas Safety (Management) Regulations (Northern Ireland) 1997',
        'nisr/1997/195',
      ],
      [
        'The Tax Collection and Management (Visitor Levy Costs) (Wales) Regulations 2026 (W.S.I. 2026/26)',
        'The Tax Collection and Management (Visitor Levy Costs) (Wales) Regulations 2026',
        'wsi/2026/26',
      ],
      [`${CYP} (2014 asp 8)`, CYP, 'asp/2014/8'],
      ['Public Health (Wales) Act 2017 (anaw 2)', 'Public Health (Wales) Act 2017', 'anaw/2017/2'],
      [
        'Legislation (Procedure, Publication and Repeals) (Wales) Act 2025 (asc 3)',
        'Legislation (Procedure, Publication and Repeals) (Wales) Act 2025',
        'asc/2025/3',
      ],
      [
        'Welsh Language (Wales) Measure 2011 (nawm 1)',
        'Welsh Language (Wales) Measure 2011',
        'mwa/2011/1',
      ],
      [
        'Planning and Compensation Act 1991 (c. 34, SIF 28:1)',
        'Planning and Compensation Act 1991',
        'ukpga/1991/34',
      ],
    ])('answers %j as its title alone when the number agrees', async (citation, title, item) => {
      const path = titlePath(title);
      const up = createUpstream([{ path, respond: redirect(301, `/id/${item}`) }], {
        pacer: await gatedPacer(1),
      });
      const result = await lookup(citation);
      expect(result).toMatchObject({ found: true, item });
      expect(result).not.toHaveProperty('candidates');
      expect(result.guidance).toBe(
        `Title and dates were not fetched within this call; uklaw_get_document with item ${item} returns them.`,
      );
      expect(up.paths()).toEqual([path]);
    });

    it('does not take a 2026 Welsh SI for the UK SI of its number', async () => {
      const title =
        'The Tax Collection and Management (Visitor Levy Costs) (Wales) Regulations 2026';
      const number = '/uksi/2026/data.feed?number=26';
      const up = createUpstream(
        routes(
          [titlePath(title), redirect(301, '/id/wsi/2026/26')],
          ['/wsi/2026/data.feed?number=26', feed('number-wsi-2026-26.feed')],
          [number, feed('number-uksi-2026-26.feed')],
        ),
      );
      const result = await lookup(`${title} (S.I. 2026/26)`);
      expect(result.found).toBe(false);
      expect(result.candidates?.map((c) => c.item)).toEqual(['wsi/2026/26', 'uksi/2026/26']);
      expect(result.guidance).toBe(
        `"${title}" resolves to wsi/2026/26, but the number written after it, uksi/2026/26, is uksi/2026/26 (The Air Navigation (Restriction of Flying) (Mountain Ash) (Emergency) (Revocation) Regulations 2026). The citation names two items: pick the one it means and call uklaw_get_document with its item path.`,
      );
      expect(up.paths()).toEqual([titlePath(title), '/wsi/2026/data.feed?number=26', number]);
    });

    it('agrees a pre-2026 Welsh SI with the UK SI number it carries, hydrated', async () => {
      const title = 'The Regulated Services (Registration) (Wales) Regulations 2017';
      const up = createUpstream(
        routes(
          [titlePath(title), redirect(301, '/id/wsi/2017/1098')],
          ['/wsi/2017/data.feed?number=1098', feed('number-wsi-2017-1098.feed')],
        ),
      );
      const result = await lookup(`${title} (S.I. 2017/1098 (W. 278))`);
      expect(result).toMatchObject({
        found: true,
        item: 'wsi/2017/1098',
        type: 'wsi',
        title,
        made_date: '2017-11-14',
      });
      expect(result).not.toHaveProperty('guidance');
      expect(up.paths()).toEqual([titlePath(title), '/wsi/2017/data.feed?number=1098']);
    });

    it('falls back to the number when the title does not resolve, with a guidance line, on both surfaces', async () => {
      const typo =
        'Data Protection Act 2018 (Commencement No. 1 and Transitional and Saving Provisons) Regulations 2018';
      const up = createUpstream(
        routes(
          [titlePath(typo), notFound()],
          [NUMBER_UKSI_2018_625, feed('number-uksi-2018-625.feed')],
        ),
      );
      const result = await runToolContract(lookupCitationTool, {
        citation: `${typo} (S.I. 2018/625)`,
      });
      const guidance = `"${typo}" did not resolve as a short title; the item was found by the number written after it, uksi/2018/625.`;
      expect(result.structuredContent).toMatchObject({
        found: true,
        item: 'uksi/2018/625',
        guidance,
      });
      expect(contentText(result)).toContain(`**Guidance:** ${guidance}`);
      expect(up.paths()).toEqual([titlePath(typo), NUMBER_UKSI_2018_625]);
    });

    it('takes a year-less Act number’s year from the title when the title does not resolve', async () => {
      const typo = 'Children and Young Peple (Scotland) Act 2014';
      const up = createUpstream(
        routes([titlePath(typo), notFound()], [NUMBER_ASP_2014_8, feed('number-asp-2014-8.feed')]),
      );
      const result = await lookup(`${typo} (asp 8)`);
      expect(result).toMatchObject({
        found: true,
        item: 'asp/2014/8',
        guidance: `"${typo}" did not resolve as a short title; the item was found by the number written after it, asp/2014/8.`,
      });
      expect(up.paths()).toEqual([titlePath(typo), NUMBER_ASP_2014_8]);
    });

    it('keeps the title miss, noting the number, when the number names nothing', async () => {
      const typo = 'Data Protecton (Commencement) Regulations 2018';
      const none = '/uksi/2018/data.feed?number=99999';
      createUpstream(routes([titlePath(typo), notFound()], [none, feed('search-zero-hits.feed')]));
      const result = await lookup(`${typo} (S.I. 2018/99999)`);
      expect(result).toMatchObject({
        found: false,
        guidance: `No item has the short title "${typo}". Call uklaw_search_legislation with title set to its distinctive words. No UK Statutory Instruments item is numbered 2018/99999 either.`,
      });
    });

    it('keeps the title miss, routing to the number, when its lookup cannot start', async () => {
      const typo = 'Data Protecton (Commencement) Regulations 2018';
      const up = createUpstream([{ path: titlePath(typo), respond: notFound() }], {
        pacer: await gatedPacer(1),
      });
      const result = await lookup(`${typo} (S.I. 2018/625)`);
      expect(result).toMatchObject({
        found: false,
        guidance: `No item has the short title "${typo}". Call uklaw_search_legislation with title set to its distinctive words. The number written after it could not be checked within this call; call uklaw_lookup_citation with "uksi/2018/625".`,
      });
      expect(up.paths()).toEqual([titlePath(typo)]);
    });

    /**
     * The number read after a title miss is a later request (Design Decision 32): one that
     * upstream refuses or fails leaves the title miss, saying the number could not be checked.
     * Each answer runs through the real client, its retry and its status mapping.
     */
    describe('when the number read after a title miss is refused or fails', () => {
      const typo = 'Data Protecton (Commencement) Regulations 2018';
      const citation = `${typo} (S.I. 2018/625)`;
      const UNCHECKED = `No item has the short title "${typo}". Call uklaw_search_legislation with title set to its distinctive words. The number written after it could not be checked within this call; call uklaw_lookup_citation with "uksi/2018/625".`;
      const hang = (request: Request) =>
        new Promise<Response>((_, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
        });

      afterEach(() => {
        vi.useRealTimers();
      });

      it.each<[string, () => Responder, number]>([
        ['403 (refused)', () => status(403), 1],
        ['429 (rate limited)', () => status(429, { 'retry-after': '120' }), 1],
        ['500, retried once', () => status(500), 2],
        ['nothing within the per-attempt timeout, retried once', () => hang, 2],
        [
          'an HTML page, retried once',
          () => ok('<!DOCTYPE html><html><body>Error</body></html>'),
          2,
        ],
        [
          'a body that is no feed',
          () => ok('Service temporarily unavailable', { contentType: 'text/plain' }),
          1,
        ],
      ])(
        'keeps the title miss, saying the number could not be checked, when it answers %s, on both surfaces',
        async (_name, answer, attempts) => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          const up = createUpstream(
            routes([titlePath(typo), notFound()], [NUMBER_UKSI_2018_625, answer()]),
          );
          const pending = runToolContract(lookupCitationTool, { citation });
          await vi.advanceTimersByTimeAsync(100_000);
          const result = await pending;
          expect(result.isError).toBeFalsy();
          expect(result.structuredContent).toMatchObject({ found: false, guidance: UNCHECKED });
          expect(result.structuredContent).not.toHaveProperty('item');
          expect(contentText(result)).toContain(`**Guidance:** ${UNCHECKED}`);
          expect(up.paths()).toEqual([
            titlePath(typo),
            ...Array<string>(attempts).fill(NUMBER_UKSI_2018_625),
          ]);
        },
      );

      it('answers a number feed the listing path refuses (404) as a number naming nothing, not as unchecked', async () => {
        createUpstream(routes([titlePath(typo), notFound()], [NUMBER_UKSI_2018_625, notFound()]));
        const result = await lookup(citation);
        expect(result).toMatchObject({
          found: false,
          guidance: `No item has the short title "${typo}". Call uklaw_search_legislation with title set to its distinctive words. No UK Statutory Instruments item is numbered 2018/625 either.`,
        });
      });

      it('fails, rather than answering with the title miss, when the caller cancels during the number read', async () => {
        let numberAsked: () => void = () => undefined;
        const asked = new Promise<void>((resolve) => {
          numberAsked = resolve;
        });
        createUpstream(
          routes(
            [titlePath(typo), notFound()],
            [
              NUMBER_UKSI_2018_625,
              (request: Request) => {
                numberAsked();
                return hang(request);
              },
            ],
          ),
        );
        const controller = new AbortController();
        const ctx = createMockContext({
          errors: lookupCitationTool.errors,
          signal: controller.signal,
        });
        const pending = thrown(() =>
          lookupCitationTool.handler(lookupCitationTool.input.parse({ citation }), ctx),
        );
        await asked;
        controller.abort();
        expect((await pending).name).toBe('AbortError');
      });

      it('keeps the title miss of a title followed by its chapter, routing to the chapter citation, when the chapter read is refused', async () => {
        const title = 'Data Protecton Act 2018';
        createUpstream(
          routes([titlePath(title), notFound()], ['/ukpga/2018/data.feed?number=12', status(403)]),
        );
        const result = await lookup(`${title} (c. 12)`);
        expect(result).toMatchObject({
          found: false,
          guidance: `No item has the short title "${title}". Call uklaw_search_legislation with title set to its distinctive words. The chapter number could not be checked within this call; call uklaw_lookup_citation with "2018 c. 12".`,
        });
      });
    });

    it('lists the number’s candidates when the title does not resolve and none carries it', async () => {
      const typo = 'Air Farce Act 1955';
      const number = '/ukpga/1955/data.feed?number=19';
      createUpstream(
        routes([titlePath(typo), notFound()], [number, feed('number-ukpga-1955-19.feed')]),
      );
      const result = await lookup(`${typo} (1955 c. 19)`);
      expect(result.found).toBe(false);
      expect(result.candidates?.map((c) => c.item)).toEqual([
        'ukpga/Eliz2/4-5/19',
        'ukpga/Eliz2/3-4/19',
      ]);
      expect(result.guidance).toBe(
        `"${typo}" did not resolve as a short title, and 2 items carry this number (ukpga/1955/19); pick one and call uklaw_get_document with its item path.`,
      );
    });

    it('agrees a calendar-year number with a regnal-year item of that number, whose calendar year is not known', async () => {
      const title = titlePath('Army Act 1955');
      const up = createUpstream([
        { path: title, respond: redirect(301, '/id/ukpga/Eliz2/3-4/18') },
      ]);
      const result = await lookup('Army Act 1955 (1955 c. 18)');
      expect(result).toMatchObject({ found: true, item: 'ukpga/Eliz2/3-4/18', number: '18' });
      expect(result).not.toHaveProperty('guidance');
      expect(up.paths()).toEqual([title]);
    });

    it('lists every item a series number names when it names several', async () => {
      const title = titlePath('Army Act 1955');
      const number = '/ukpga/1955/data.feed?number=19';
      const up = createUpstream(
        routes(
          [title, redirect(301, '/id/ukpga/Eliz2/3-4/18')],
          [number, feed('number-ukpga-1955-19.feed')],
        ),
      );
      const result = await lookup('Army Act 1955 (1955 c. 19)');
      expect(result.found).toBe(false);
      expect(result.candidates?.map((c) => c.item)).toEqual([
        'ukpga/Eliz2/3-4/18',
        'ukpga/Eliz2/4-5/19',
        'ukpga/Eliz2/3-4/19',
      ]);
      expect(result.guidance).toBe(
        '"Army Act 1955" resolves to ukpga/Eliz2/3-4/18, but 2 items carry the number written after it, ukpga/1955/19, listed after it in candidates. The citation names more than one item: pick the one it means and call uklaw_get_document with its item path.',
      );
      expect(up.paths()).toEqual([title, number]);
    });

    it('misses as before when a year-less Act number follows a title with no year', async () => {
      const title = 'Children and Young People (Scotland) Act';
      const up = createUpstream([{ path: titlePath(title), respond: notFound() }]);
      const result = await lookup(`${title} (asp 8)`);
      expect(result).toMatchObject({
        found: false,
        parsed: { kind: 'title', type: 'asp', number: '8', title },
        guidance: `No item has the short title "${title}". Call uklaw_search_legislation with title set to its distinctive words.`,
      });
      expect(up.paths()).toEqual([titlePath(title)]);
    });

    /**
     * A title that closes on no year of its own, followed by a number carrying one, is the
     * title with that year: legislation.gov.uk closes every item's title on its year, so the
     * title is looked up with it and the number compared with the item it names (Design
     * Decision 70). The year-less title's own 300 list is served too, so a lookup reading it
     * instead shows in `paths()`.
     */
    describe('a title with no year of its own, its number carrying one', () => {
      const CYP_NO_YEAR = 'Children and Young People (Scotland) Act';
      const NUMBER_ASP_2014_9 = '/asp/2014/data.feed?number=9';
      const PUBLIC_BODIES = 'Public Bodies (Joint Working) (Scotland) Act 2014';
      /** A recorded `/id?title=` 300 page of a title carrying no year (live, 2026-12-09). */
      const yearLessChoices = (name: string) =>
        new Response(fixture(`html/id-title-${name}-300.html.txt`), {
          status: 300,
          headers: {
            'content-type': 'text/html;charset=utf-8',
            'cache-control': 'max-age=604800, s-maxage=604800, public, no-transform',
          },
        });
      const cypRoutes = (): Route[] =>
        routes(
          [titlePath(CYP_NO_YEAR), yearLessChoices('children-and-young-people-scotland-act')],
          [TITLE_CYP, redirect(301, '/id/asp/2014/8')],
          [NUMBER_ASP_2014_8, feed('number-asp-2014-8.feed')],
          [NUMBER_ASP_2014_9, feed('number-asp-2014-9.feed')],
        );

      it('is not found when the number names another item, naming the title’s item, then the number’s, in three requests, on both surfaces', async () => {
        const up = createUpstream(cypRoutes());
        const result = await runToolContract(lookupCitationTool, {
          citation: `${CYP_NO_YEAR} (2014 asp 9)`,
        });
        const guidance = `"${CYP}" resolves to asp/2014/8, but the number written after it, asp/2014/9, is asp/2014/9 (${PUBLIC_BODIES}). The citation names two items: pick the one it means and call uklaw_get_document with its item path.`;
        expect(result.structuredContent).toEqual({
          found: false,
          parsed: { kind: 'title', type: 'asp', year: '2014', number: '9', title: CYP_NO_YEAR },
          candidates: [
            { item: 'asp/2014/8', id_uri: idUri('asp/2014/8'), title: CYP },
            { item: 'asp/2014/9', id_uri: idUri('asp/2014/9'), title: PUBLIC_BODIES },
          ],
          guidance,
          attribution: [ATTRIBUTION_LINES.ogl],
        });
        const text = contentText(result);
        expect(text).toContain('## Citation not resolved');
        expect(text).toContain(
          `| \`asp/2014/8\` | ${CYP} | https://www.legislation.gov.uk/id/asp/2014/8 |`,
        );
        expect(text).toContain(
          `| \`asp/2014/9\` | ${PUBLIC_BODIES} | https://www.legislation.gov.uk/id/asp/2014/9 |`,
        );
        expect(text).toContain(`**Guidance:** ${guidance}`);
        expect(up.paths()).toEqual([TITLE_CYP, NUMBER_ASP_2014_8, NUMBER_ASP_2014_9]);
      });

      it('names the title’s item though the year-less title’s 300 list, capped at 20, leaves it out, over the recorded upstream', async () => {
        const CJA = 'Criminal Justice Act';
        const NUMBER_1988_33 = '/ukpga/1988/data.feed?number=33';
        const NUMBER_1988_34 = '/ukpga/1988/data.feed?number=34';
        const up = createUpstream(
          routes(
            [titlePath(CJA), yearLessChoices('criminal-justice-act')],
            [titlePath(`${CJA} 1988`), redirect(301, '/id/ukpga/1988/33')],
            [NUMBER_1988_33, feed('number-ukpga-1988-33.feed')],
            [NUMBER_1988_34, feed('number-ukpga-1988-34.feed')],
          ),
        );
        const result = await lookup(`${CJA} (1988 c. 34)`);
        expect(result).toMatchObject({
          found: false,
          candidates: [
            { item: 'ukpga/1988/33', title: 'Criminal Justice Act 1988' },
            { item: 'ukpga/1988/34', title: 'Legal Aid Act 1988' },
          ],
          guidance:
            '"Criminal Justice Act 1988" resolves to ukpga/1988/33, but the number written after it, ukpga/1988/34, is ukpga/1988/34 (Legal Aid Act 1988). The citation names two items: pick the one it means and call uklaw_get_document with its item path.',
        });
        expect(result).not.toHaveProperty('item');
        expect(up.paths()).toEqual([titlePath(`${CJA} 1988`), NUMBER_1988_33, NUMBER_1988_34]);
      });

      it('resolves as the title with that year when the number agrees, in two requests, with no guidance', async () => {
        const up = createUpstream(cypRoutes());
        const result = await lookup(`${CYP_NO_YEAR} (2014 asp 8)`);
        expect(result).toMatchObject({
          found: true,
          parsed: { kind: 'title', type: 'asp', year: '2014', number: '8', title: CYP_NO_YEAR },
          item: 'asp/2014/8',
          title: CYP,
          made_date: '2014-03-27',
        });
        expect(result).not.toHaveProperty('guidance');
        expect(result).not.toHaveProperty('candidates');
        expect(up.paths()).toEqual([TITLE_CYP, NUMBER_ASP_2014_8]);
      });

      it('falls back to the number when the title with that year matches no item, naming the title looked up', async () => {
        const typo = 'Children and Young Peple (Scotland) Act';
        const up = createUpstream(
          routes(
            [titlePath(typo), notFound()],
            [titlePath(`${typo} 2014`), notFound()],
            [NUMBER_ASP_2014_8, feed('number-asp-2014-8.feed')],
          ),
        );
        const result = await lookup(`${typo} (2014 asp 8)`);
        expect(result).toMatchObject({
          found: true,
          item: 'asp/2014/8',
          guidance: `"${typo} 2014" did not resolve as a short title; the item was found by the number written after it, asp/2014/8.`,
        });
        expect(up.paths()).toEqual([titlePath(`${typo} 2014`), NUMBER_ASP_2014_8]);
      });

      /**
       * Every form of number that carries its own year, after a title that closes on none:
       * hydration cannot start (one free request), so the one request made shows the title
       * looked up, and an agreeing number spends none.
       */
      it.each([
        [`${CYP_NO_YEAR} (asp 2014/8)`, CYP, 'asp/2014/8'],
        [
          'Public Health (Wales) Act (2017 anaw 2)',
          'Public Health (Wales) Act 2017',
          'anaw/2017/2',
        ],
        [
          'Legislation (Procedure, Publication and Repeals) (Wales) Act (2025 asc 3)',
          'Legislation (Procedure, Publication and Repeals) (Wales) Act 2025',
          'asc/2025/3',
        ],
        [
          'Welsh Language (Wales) Measure (2011 nawm 1)',
          'Welsh Language (Wales) Measure 2011',
          'mwa/2011/1',
        ],
        ['Data Protection Act (2018 c. 12)', 'Data Protection Act 2018', 'ukpga/2018/12'],
        [
          'London Local Authorities Act (2007 c. ii)',
          'London Local Authorities Act 2007',
          'ukla/2007/2',
        ],
        [
          'Charities Act (Northern Ireland) (2008 c. 12) (N.I.)',
          'Charities Act (Northern Ireland) 2008',
          'nia/2008/12',
        ],
        [
          'Interpretation Act (Northern Ireland) (1954 c. 33 (N.I.))',
          'Interpretation Act (Northern Ireland) 1954',
          'apni/1954/33',
        ],
        [
          'Data Protection Act 2018 (Commencement No. 1 and Transitional and Saving Provisions) Regulations (S.I. 2018/625)',
          DPA_COMMENCEMENT,
          'uksi/2018/625',
        ],
        [
          'Data Protection Act 2018 (Commencement No. 1 and Transitional and Saving Provisions) Regulations (SI 2018 No. 625)',
          DPA_COMMENCEMENT,
          'uksi/2018/625',
        ],
        [
          'The Regulated Services (Registration) (Wales) Regulations (S.I. 2017/1098 (W. 278))',
          'The Regulated Services (Registration) (Wales) Regulations 2017',
          'wsi/2017/1098',
        ],
        [
          'Criminal Damage (Northern Ireland) Order (S.I. 1977/426 (N.I. 4))',
          'Criminal Damage (Northern Ireland) Order 1977',
          'nisi/1977/426',
        ],
        [
          'The Mobile Homes Act 2013 (Commencement No. 2) (England) Order (S.I. 2020/565 (C. 24))',
          'The Mobile Homes Act 2013 (Commencement No. 2) (England) Order 2020',
          'uksi/2020/565',
        ],
        [
          'The Visitor Levy (Amendment of Returns and Miscellaneous Amendment) (Scotland) Regulations (S.S.I. 2026/355)',
          'The Visitor Levy (Amendment of Returns and Miscellaneous Amendment) (Scotland) Regulations 2026',
          'ssi/2026/355',
        ],
        [
          'Gas Safety (Management) Regulations (Northern Ireland) (S.R. 1997 No. 195)',
          'Gas Safety (Management) Regulations (Northern Ireland) 1997',
          'nisr/1997/195',
        ],
        [
          'The Tax Collection and Management (Visitor Levy Costs) (Wales) Regulations (W.S.I. 2026/26)',
          'The Tax Collection and Management (Visitor Levy Costs) (Wales) Regulations 2026',
          'wsi/2026/26',
        ],
      ])('looks up %j as %j', async (citation, title, item) => {
        const path = titlePath(title);
        const up = createUpstream([{ path, respond: redirect(301, `/id/${item}`) }], {
          pacer: await gatedPacer(1),
        });
        const result = await lookup(citation);
        expect(result).toMatchObject({ found: true, item });
        expect(result).not.toHaveProperty('candidates');
        expect(up.paths()).toEqual([path]);
      });

      it.each([
        ['Human Rights Act 1998 (1998 c. 42)', 'Human Rights Act 1998'],
        ['Bill of Rights [1688] (1688 c. 2)', 'Bill of Rights [1688]'],
        ['Magna Carta (1297) (1297 c. 9)', 'Magna Carta (1297)'],
      ])('looks up %j, a title closing on its own year, as written', async (citation, title) => {
        const up = createUpstream([{ path: titlePath(title), respond: notFound() }], {
          pacer: await gatedPacer(1),
        });
        await lookup(citation);
        expect(up.paths()).toEqual([titlePath(title)]);
      });
    });
  });

  describe('a Local Act’s roman chapter', () => {
    const titlePath = (title: string) => `/id?title=${encodeURIComponent(title)}`;
    const LLA = 'London Local Authorities Act 2007';
    const TITLE_LLA = titlePath(LLA);
    const NUMBER_UKLA_2007_2 = '/ukla/2007/data.feed?number=2';
    const LLA_ITEM = {
      found: true,
      item: 'ukla/2007/2',
      title: LLA,
      type: 'ukla',
      type_label: 'UK Local Acts',
      year: 2007,
      number: '2',
      made_date: '2007-07-19',
    };

    it('leaves (c. ii) out of the title lookup and agrees it with the Act the title names, in two requests, on both surfaces', async () => {
      const up = createUpstream(
        routes(
          [TITLE_LLA, redirect(301, '/id/ukla/2007/2')],
          [NUMBER_UKLA_2007_2, feed('number-ukla-2007-2.feed')],
        ),
      );
      const result = await runToolContract(lookupCitationTool, { citation: `${LLA} (c. ii)` });
      expect(result.structuredContent).toMatchObject({
        ...LLA_ITEM,
        parsed: { kind: 'title', type: 'ukla', year: '2007', number: '2', title: LLA },
      });
      expect(result.structuredContent).not.toHaveProperty('guidance');
      expect(contentText(result)).toContain(
        `**Parsed:** kind title, type ukla, year 2007, number 2, title "${LLA}"`,
      );
      expect(up.paths()).toEqual([TITLE_LLA, NUMBER_UKLA_2007_2]);
    });

    it('falls back through the Local Act listing, never the UK Act chapter, when the title does not resolve', async () => {
      const typo = 'London Local Authorites Act 2007';
      const up = createUpstream(
        routes(
          [titlePath(typo), notFound()],
          [NUMBER_UKLA_2007_2, feed('number-ukla-2007-2.feed')],
        ),
      );
      const result = await lookup(`${typo} (c. ii)`);
      expect(result).toMatchObject(LLA_ITEM);
      expect(result.guidance).toBe(
        `"${typo}" did not resolve as a short title; the item was found by the number written after it, ukla/2007/2.`,
      );
      expect(up.paths()).toEqual([titlePath(typo), NUMBER_UKLA_2007_2]);
    });

    it('reads a pre-1963 Local Act through the calendar-year listing, which answers with its regnal path', async () => {
      const title = 'British Transport Commision Order Confirmation Act 1955';
      const NUMBER_UKLA_1955_1 = '/ukla/1955/data.feed?number=1';
      const up = createUpstream(
        routes(
          [titlePath(title), notFound()],
          [NUMBER_UKLA_1955_1, feed('number-ukla-1955-1.feed')],
        ),
      );
      const result = await lookup(`${title} (c. i)`);
      expect(result).toMatchObject({
        found: true,
        item: 'ukla/Eliz2/4-5/1',
        title: 'British Transport Commission Order Confirmation Act 1955',
        year: 1955,
        number: '1',
      });
      expect(up.paths()).toEqual([titlePath(title), NUMBER_UKLA_1955_1]);
    });

    it('is not found when the chapter names another Local Act, reading that chapter in the Local Act series', async () => {
      const NUMBER_UKLA_2007_3 = '/ukla/2007/data.feed?number=3';
      const up = createUpstream(
        routes(
          [TITLE_LLA, redirect(301, '/id/ukla/2007/2')],
          [NUMBER_UKLA_2007_2, feed('number-ukla-2007-2.feed')],
          [NUMBER_UKLA_2007_3, feed('search-zero-hits.feed')],
        ),
      );
      const result = await lookup(`${LLA} (c. iii)`);
      expect(result.found).toBe(false);
      expect(result.candidates).toEqual([
        {
          item: 'ukla/2007/2',
          id_uri: 'https://www.legislation.gov.uk/id/ukla/2007/2',
          title: LLA,
        },
      ]);
      expect(result.guidance).toBe(
        `"${LLA}" resolves to ukla/2007/2, but no UK Local Acts item is numbered 2007/3, the number written after it. Check that number, or call uklaw_get_document with item ukla/2007/2.`,
      );
      expect(up.paths()).toEqual([TITLE_LLA, NUMBER_UKLA_2007_2, NUMBER_UKLA_2007_3]);
    });

    it('resolves 2007 c. ii through the Local Act listing in one request', async () => {
      const up = createUpstream(routes([NUMBER_UKLA_2007_2, feed('number-ukla-2007-2.feed')]));
      const result = await lookup('2007 c. ii');
      expect(result).toMatchObject({
        ...LLA_ITEM,
        parsed: { kind: 'numbered', type: 'ukla', year: '2007', number: '2' },
      });
      expect(up.paths()).toEqual([NUMBER_UKLA_2007_2]);
    });
  });

  /**
   * A Northern Ireland Act's chapter marked (N.I.), as legislation.gov.uk prints it after the
   * title (`… 2008 (c. 12) (N.I.)`), or written inside the bracket: read in the Northern
   * Ireland Act series of the title's year — Acts of the Northern Ireland Parliament (apni)
   * 1921–1972, Acts of the Northern Ireland Assembly (nia) from 2000 — never as a UK Act chapter.
   */
  describe('a Northern Ireland Act’s chapter marked (N.I.)', () => {
    const titlePath = (title: string) => `/id?title=${encodeURIComponent(title)}`;
    const idUri = (item: string) => `https://www.legislation.gov.uk/id/${item}`;
    const DEPARTMENTS = 'Departments Act (Northern Ireland) 2016';
    const JUSTICE = 'Justice Act (Northern Ireland) 2016';
    const NUMBER_NIA_2016_5 = '/nia/2016/data.feed?number=5';
    const NUMBER_NIA_2016_21 = '/nia/2016/data.feed?number=21';
    const DEPARTMENTS_ITEM = {
      found: true,
      item: 'nia/2016/5',
      title: DEPARTMENTS,
      type: 'nia',
      type_label: 'Acts of the Northern Ireland Assembly',
      year: 2016,
      number: '5',
    };
    const NO_NI_ACT_SERIES_1985 =
      'No Northern Ireland Act series covers 1985: Acts of the Northern Ireland Parliament (apni) run from 1921 to 1972, and Acts of the Northern Ireland Assembly (nia) from 2000. Between those years Northern Ireland primary legislation was made by Order in Council (nisi), cited as S.I. YYYY/N (N.I. M). An Order lists its N.I. number as an alternative number: call uklaw_search_legislation with types nisi, year 1985 and limit 100, and pick the result whose alternative number is NI 5. Otherwise check the year.';
    const NO_NI_ACT_SERIES_1974 =
      'No Northern Ireland Act series covers 1974: Acts of the Northern Ireland Parliament (apni) run from 1921 to 1972, and Acts of the Northern Ireland Assembly (nia) from 2000. Between those years Northern Ireland primary legislation was made by Order in Council (nisi), cited as S.I. YYYY/N (N.I. M), and in 1974 also by Measure of the Northern Ireland Assembly (mnia). An Order lists its N.I. number as an alternative number: call uklaw_search_legislation with types nisi and mnia, year 1974 and limit 100, and pick the result whose alternative number is NI 2, or the Measure meant. Otherwise check the year.';

    it.each([`${DEPARTMENTS} (c. 5) (N.I.)`, `${DEPARTMENTS} (c. 5 (N.I.))`])(
      'leaves the chapter of %j out of the title lookup and agrees it with the Act the title names, in two requests, on both surfaces',
      async (citation) => {
        const up = createUpstream(
          routes(
            [titlePath(DEPARTMENTS), redirect(301, '/id/nia/2016/5')],
            [NUMBER_NIA_2016_5, feed('number-nia-2016-5.feed')],
          ),
        );
        const result = await runToolContract(lookupCitationTool, { citation });
        expect(result.structuredContent).toMatchObject({
          ...DEPARTMENTS_ITEM,
          parsed: { kind: 'title', type: 'nia', year: '2016', number: '5', title: DEPARTMENTS },
        });
        expect(result.structuredContent).not.toHaveProperty('guidance');
        const text = contentText(result);
        expect(text).toContain('## Citation found');
        expect(text).toContain(
          `**Parsed:** kind title, type nia, year 2016, number 5, title "${DEPARTMENTS}"`,
        );
        expect(up.paths()).toEqual([titlePath(DEPARTMENTS), NUMBER_NIA_2016_5]);
      },
    );

    it('is not found when the chapter names another Northern Ireland Act, reading it in that series, on both surfaces', async () => {
      const up = createUpstream(
        routes(
          [titlePath(JUSTICE), multipleChoices('id-title-justice-ni-2016-300')],
          [NUMBER_NIA_2016_21, feed('number-nia-2016-21.feed')],
          [NUMBER_NIA_2016_5, feed('number-nia-2016-5.feed')],
        ),
      );
      const result = await runToolContract(lookupCitationTool, {
        citation: `${JUSTICE} (c. 5) (N.I.)`,
      });
      const guidance = `"${JUSTICE}" resolves to nia/2016/21, but the number written after it, nia/2016/5, is nia/2016/5 (${DEPARTMENTS}). The citation names two items: pick the one it means and call uklaw_get_document with its item path.`;
      expect(result.structuredContent).toMatchObject({
        found: false,
        parsed: { kind: 'title', type: 'nia', year: '2016', number: '5', title: JUSTICE },
        candidates: [
          { item: 'nia/2016/21', id_uri: idUri('nia/2016/21'), title: JUSTICE },
          { item: 'nia/2016/5', id_uri: idUri('nia/2016/5'), title: DEPARTMENTS },
        ],
        guidance,
      });
      expect(result.structuredContent).not.toHaveProperty('item');
      expect(contentText(result)).toContain(`**Guidance:** ${guidance}`);
      expect(up.paths()).toEqual([titlePath(JUSTICE), NUMBER_NIA_2016_21, NUMBER_NIA_2016_5]);
    });

    it('falls back through the Northern Ireland Act listing, never the UK Act chapter, when the title does not resolve, on both surfaces', async () => {
      const typo = 'Departmants Act (Northern Ireland) 2016';
      const up = createUpstream(
        routes([titlePath(typo), notFound()], [NUMBER_NIA_2016_5, feed('number-nia-2016-5.feed')]),
      );
      const result = await runToolContract(lookupCitationTool, {
        citation: `${typo} (c. 5) (N.I.)`,
      });
      const guidance = `"${typo}" did not resolve as a short title; the item was found by the number written after it, nia/2016/5.`;
      expect(result.structuredContent).toMatchObject({ ...DEPARTMENTS_ITEM, guidance });
      expect(contentText(result)).toContain(`**Guidance:** ${guidance}`);
      expect(up.paths()).toEqual([titlePath(typo), NUMBER_NIA_2016_5]);
    });

    const INTERPRETATION = 'Interpretation Act (Northern Ireland) 1954';
    const NUMBER_APNI_1954_33 = '/apni/1954/data.feed?number=33';
    const INTERPRETATION_ITEM = {
      found: true,
      item: 'apni/1954/33',
      title: INTERPRETATION,
      type: 'apni',
      type_label: 'Acts of the Northern Ireland Parliament',
      year: 1954,
      number: '33',
      made_date: '1954-12-21',
    };

    it('resolves 1954 c. 33 (N.I.) through the Northern Ireland Parliament listing in one request, on both surfaces', async () => {
      const up = createUpstream(routes([NUMBER_APNI_1954_33, feed('number-apni-1954-33.feed')]));
      const result = await runToolContract(lookupCitationTool, { citation: '1954 c. 33 (N.I.)' });
      expect(result.structuredContent).toMatchObject({
        ...INTERPRETATION_ITEM,
        parsed: { kind: 'numbered', type: 'apni', year: '1954', number: '33' },
      });
      expect(result.structuredContent).not.toHaveProperty('guidance');
      const text = contentText(result);
      expect(text).toContain('**Parsed:** kind numbered, type apni, year 1954, number 33');
      expect(text).toContain('- Item: `apni/1954/33`');
      expect(text).toContain('- Type: apni — Acts of the Northern Ireland Parliament');
      expect(up.paths()).toEqual([NUMBER_APNI_1954_33]);
    });

    it('agrees the (N.I.) chapter after an Act of the Northern Ireland Parliament’s title in that series, in two requests', async () => {
      const up = createUpstream(
        routes(
          [titlePath(INTERPRETATION), redirect(301, '/id/apni/1954/33')],
          [NUMBER_APNI_1954_33, feed('number-apni-1954-33.feed')],
        ),
      );
      const result = await lookup(`${INTERPRETATION} (c. 33) (N.I.)`);
      expect(result).toMatchObject({
        ...INTERPRETATION_ITEM,
        parsed: { kind: 'title', type: 'apni', year: '1954', number: '33', title: INTERPRETATION },
      });
      expect(result).not.toHaveProperty('guidance');
      expect(up.paths()).toEqual([titlePath(INTERPRETATION), NUMBER_APNI_1954_33]);
    });

    it('looks up a title whose (N.I.) chapter falls in a year no Northern Ireland Act series covers with the chapter in it, trying no number', async () => {
      const title = 'Housing Act (Northern Ireland) 1985 (c. 5) (N.I.)';
      const up = createUpstream([{ path: titlePath(title), respond: notFound() }]);
      const result = await lookup(title);
      expect(result).toMatchObject({
        found: false,
        parsed: { kind: 'title', title, year: '1985' },
        guidance: `No item has the short title "${title}". Call uklaw_search_legislation with title set to its distinctive words.`,
      });
      expect(result.parsed).not.toHaveProperty('type');
      expect(up.paths()).toEqual([titlePath(title)]);
    });

    it('answers 1985 c. 5 (N.I.), a year no Northern Ireland Act series covers, with guidance and no request, on both surfaces', async () => {
      const up = createUpstream([]);
      const result = await runToolContract(lookupCitationTool, { citation: '1985 c. 5 (N.I.)' });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        found: false,
        parsed: { kind: 'unparsed' },
        guidance: NO_NI_ACT_SERIES_1985,
      });
      expect(result.structuredContent).not.toHaveProperty('candidates');
      const text = contentText(result);
      expect(text).toContain('## Citation not resolved');
      expect(text).toContain('**Parsed:** kind unparsed');
      expect(text).toContain(`**Guidance:** ${NO_NI_ACT_SERIES_1985}`);
      expect(up.paths()).toEqual([]);
      expect(up.unhandled).toEqual([]);
    });

    it('adds the 1974 Measures to the search the guidance names for a 1974 chapter, on both surfaces', async () => {
      const up = createUpstream([]);
      const result = await runToolContract(lookupCitationTool, { citation: '1974 c. 2 (N.I.)' });
      expect(result.structuredContent).toMatchObject({
        found: false,
        parsed: { kind: 'unparsed' },
        guidance: NO_NI_ACT_SERIES_1974,
      });
      expect(contentText(result)).toContain(`**Guidance:** ${NO_NI_ACT_SERIES_1974}`);
      expect(up.paths()).toEqual([]);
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

  it.each([
    ['ukpga/2018/12/section/1, s. 26', 'section/26'],
    ['section 26 of ukpga/2018/12/section/1', 'section/26'],
  ])(
    'misses %j, whose URI names one provision and its shorthand another, before any request, on both surfaces',
    async (citation, other) => {
      const up = createUpstream([dpaNumber()]);
      const result = await runToolContract(lookupCitationTool, { citation });
      const guidance = `The URI names provision section/1 of ukpga/2018/12, and the citation also names ${other}. Call uklaw_lookup_citation with the one it means: "ukpga/2018/12/section/1" or "ukpga/2018/12/${other}".`;
      expect(result.structuredContent).toEqual({
        found: false,
        parsed: { kind: 'uri', type: 'ukpga', year: '2018', number: '12', provision: 'section/1' },
        guidance,
        attribution: [ATTRIBUTION_LINES.ogl],
      });
      const text = contentText(result);
      expect(text).toContain('## Citation not resolved');
      expect(text).toContain(`**Guidance:** ${guidance}`);
      expect(up.paths()).toEqual([]);
    },
  );

  it('resolves a URI and shorthand that name the same provision as that provision', async () => {
    const s1 = '/ukpga/2018/12/section/1/data.xml';
    const up = createUpstream([dpaNumber(), { path: s1, respond: ok('<Legislation/>') }]);
    const result = await lookup('ukpga/2018/12/section/1, s. 1');
    expect(result).toMatchObject({
      found: true,
      item: 'ukpga/2018/12',
      provision_path: 'section/1',
      provision_found: true,
    });
    expect(result).not.toHaveProperty('guidance');
    expect(up.paths()).toEqual([NUMBER_DPA, s1]);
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

  /** Hydration and the provision check are later requests too (Design Decision 32). */
  describe('a later request upstream refuses or fails', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('returns the resolved item without title when hydration is refused, on both surfaces', async () => {
      const title = '/id?title=Data%20Protection%20Act%202018';
      const up = createUpstream(
        routes([title, redirect(301, '/id/ukpga/2018/12')], [NUMBER_DPA, status(403)]),
      );
      const result = await runToolContract(lookupCitationTool, {
        citation: 'Data Protection Act 2018',
      });
      const guidance =
        'Title and dates were not fetched within this call; uklaw_get_document with item ukpga/2018/12 returns them.';
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        found: true,
        item: 'ukpga/2018/12',
        year: 2018,
        number: '12',
        guidance,
      });
      expect(result.structuredContent).not.toHaveProperty('title');
      expect(contentText(result)).toContain(`**Guidance:** ${guidance}`);
      expect(up.paths()).toEqual([title, NUMBER_DPA]);
    });

    it('leaves provision_found absent when the provision check fails (500, retried once), on both surfaces', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const up = createUpstream([dpaNumber(), { path: S45, respond: status(500) }]);
      const pending = runToolContract(lookupCitationTool, { citation: '2018 c. 12 s. 45' });
      await vi.advanceTimersByTimeAsync(10_000);
      const result = await pending;
      const guidance =
        'The provision was not verified within this call; call uklaw_get_document with item ukpga/2018/12 and provision section/45 to read it.';
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        found: true,
        item: 'ukpga/2018/12',
        provision_path: 'section/45',
        guidance,
      });
      expect(result.structuredContent).not.toHaveProperty('provision_found');
      expect(contentText(result)).toContain(`**Guidance:** ${guidance}`);
      expect(up.paths()).toEqual([NUMBER_DPA, S45, S45]);
    });

    it('fails, rather than answering without the provision check, when the caller cancels during it', async () => {
      let checkAsked: () => void = () => undefined;
      const asked = new Promise<void>((resolve) => {
        checkAsked = resolve;
      });
      createUpstream([
        dpaNumber(),
        {
          path: S45,
          respond: (request: Request) =>
            new Promise<Response>((_, reject) => {
              checkAsked();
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
          lookupCitationTool.input.parse({ citation: '2018 c. 12 s. 45' }),
          ctx,
        ),
      );
      await asked;
      controller.abort();
      expect((await pending).name).toBe('AbortError');
    });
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
