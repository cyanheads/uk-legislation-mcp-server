/**
 * @fileoverview Tests for uklaw_search_legislation over recorded feeds: title
 * listings with facets, full-text search, bilingual entries, the canonical
 * redirect-free URL, zero hits and past-the-end pages, feed 404s as validation
 * errors, every declared error reason, blank inputs, and both result surfaces
 * through the production enrichment parse.
 * @module tests/mcp-server/tools/definitions/search-legislation.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStrictLimits } from '@/mcp-server/tools/definitions/_schemas.js';
import { searchLegislationTool } from '@/mcp-server/tools/definitions/search-legislation.tool.js';
import {
  ATTRIBUTION_LINES,
  EXTENTS,
  TYPE_CODES,
  TYPE_GROUPS,
} from '@/services/legislation/reference-data.js';
import { ResponseCache } from '@/services/legislation/response-cache.js';
import {
  contentText,
  createUpstream,
  errorOf,
  feed,
  fixture,
  gatedPacer,
  notFound,
  ok,
  redirect,
  routes,
  status,
  testClock,
} from '../../../helpers/upstream.js';

type SearchInput = z.input<typeof searchLegislationTool.input>;

const clamped = vi.hoisted(() => ({ add: vi.fn() }));

// `createCounter` is wrapped so the clamp counter's increments can be read; nothing else is replaced.
vi.mock('@cyanheads/mcp-ts-core/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@cyanheads/mcp-ts-core/utils')>();
  return { ...actual, createCounter: () => ({ add: clamped.add }) };
});

/** Every value `types` accepts. */
const TYPE_VALUES = [...TYPE_GROUPS, ...TYPE_CODES];

async function search(input: SearchInput) {
  const ctx = createMockContext({ errors: searchLegislationTool.errors });
  return searchLegislationTool.handler(searchLegislationTool.input.parse(input), ctx);
}

/** The `recovery` the tool's contract declares for a reason. */
const declaredRecovery = (reason: string) =>
  searchLegislationTool.errors?.find((e) => e.reason === reason)?.recovery;

const TITLE_2018 = '/ukpga/2018/data.feed?title=data&results-count=3';
const TEXT = '/all/data.feed?text=processor&results-count=3';
const TITLE_ALL = '/all/data.feed?title=data%20protection&results-count=3';
const ZERO = '/ukpga/2018/=scotland/data.feed?results-count=20';
const PAST_END_9 =
  'Page 9 is past the last page of results; call again with page 1 or a lower page.';

describe('results', () => {
  it('lists a type and year with facets and the applied scope', async () => {
    const up = createUpstream(routes([TITLE_2018, feed('search-ukpga-2018-title-data.feed')]));
    const result = await search({ title: 'data', types: ['ukpga'], year: 2018, limit: 3 });
    expect(up.paths()).toEqual([TITLE_2018]);
    expect(result).toMatchObject({
      page: 1,
      limit: 3,
      has_more: false,
      scope: { types: ['ukpga'], as_of: 'current' },
      attribution: [ATTRIBUTION_LINES.ogl],
    });
    expect(result.results.map((r) => r.item)).toEqual(['ukpga/2018/31', 'ukpga/2018/12']);
    expect(result.facets?.types).toEqual([
      { type: 'ukpga', label: 'UK Public General Acts', count: 2 },
    ]);
    expect(result.scope).not.toHaveProperty('extent');
  });

  it('returns no facets for a full-text search and carries the EU line for EU-origin hits', async () => {
    createUpstream(routes([TEXT, feed('search-text-processor.feed')]));
    const result = await search({ text: 'processor', limit: 3 });
    expect(result.facets).toBeUndefined();
    expect(result.has_more).toBe(true);
    expect(result.results.map((r) => r.type)).toContain('eur');
    expect(result.attribution).toEqual([ATTRIBUTION_LINES.ogl, ATTRIBUTION_LINES.eu]);
  });

  it('keeps bilingual titles', async () => {
    const path = '/anaw/2016/data.feed?results-count=3';
    createUpstream(routes([path, feed('search-bilingual.feed')]));
    const result = await search({ types: ['anaw'], year: 2016, limit: 3 });
    expect(result.results[0]).toMatchObject({
      title: 'Tax Collection and Management (Wales) Act 2016',
      title_cy: 'Deddf Casglu a Rheoli Trethi (Cymru) 2016',
    });
  });

  it('caps the year facet at 25 years and counts the rest', async () => {
    createUpstream(routes([TITLE_ALL, feed('search-title-data-protection.feed')]));
    const result = await search({ title: 'data protection', limit: 3 });
    expect(result.facets?.years).toHaveLength(25);
    expect(result.facets?.years_omitted).toBe(12);
    expect(result.facets?.types.map((t) => t.type)).toEqual([
      'uksi',
      'eudn',
      'eur',
      'eudr',
      'ukpga',
      'ssi',
    ]);
  });
});

describe('canonical URL', () => {
  it.each([
    [{ types: ['ukpga', 'all'] }, '/all/data.feed?results-count=20'],
    [{ types: [] }, '/all/data.feed?results-count=20'],
    [{ types: ['ukpga', 'uksi', 'ukpga'] }, '/ukpga+uksi/data.feed?results-count=20'],
    [{ types: ['primary', 'eu-origin'] }, '/primary+eu-origin/data.feed?results-count=20'],
    [{ year_from: 2020 }, '/all/2020-*/data.feed?results-count=20'],
    [{ year_to: 1990 }, '/all/*-1990/data.feed?results-count=20'],
    [{ year_from: 2010, year_to: 2010 }, '/all/2010-2010/data.feed?results-count=20'],
    [
      { types: ['ukpga'], as_of: '2000-01-01', title: 'data protection' },
      '/ukpga/2000-01-01/data.feed?title=data%20protection&results-count=20',
    ],
    [{ extent: ['wales', 'england', 'wales'] }, '/all/wales+england/data.feed?results-count=20'],
    [
      { extent: ['ni'], extent_match: 'exact', text: 'processor' },
      '/all/=ni/data.feed?text=processor&results-count=20',
    ],
    [{ page: 2, limit: 50 }, '/all/data.feed?results-count=50&page=2'],
  ] as [SearchInput, string][])('%j → %s', async (input, path) => {
    const up = createUpstream(routes([path, feed('search-zero-hits.feed')]));
    await search(input);
    expect(up.paths()).toEqual([path]);
  });

  it('treats blank optional strings as unset', async () => {
    const up = createUpstream(
      routes(['/all/data.feed?results-count=20', feed('search-zero-hits.feed')]),
    );
    const result = await search({ text: '', title: '   ', as_of: '', extent_match: '' });
    expect(up.paths()).toEqual(['/all/data.feed?results-count=20']);
    expect(result.scope).toEqual({ types: ['all'], as_of: 'current' });
  });

  it('echoes extent and extent_match in scope', async () => {
    createUpstream(routes([ZERO, feed('search-zero-hits.feed')]));
    const result = await search({
      types: ['ukpga'],
      year: 2018,
      extent: ['scotland'],
      extent_match: 'exact',
    });
    expect(result.scope).toEqual({
      types: ['ukpga'],
      as_of: 'current',
      extent: ['scotland'],
      extent_match: 'exact',
    });
  });
});

describe('empty results and pages past the end', () => {
  it('answers a past-the-end page (307 to the HTML search page) as empty, with no facets claimed, on both surfaces', async () => {
    const path = '/ukpga/data.feed?title=data%20protection&results-count=20&page=9';
    createUpstream(routes([path, redirect(307, '/search?type=ukpga&title=data%20protection')]));
    const result = await runToolContract(searchLegislationTool, {
      title: 'data protection',
      types: ['ukpga'],
      page: 9,
    });
    expect(result.structuredContent).toMatchObject({ results: [], has_more: false, page: 9 });
    expect(result.structuredContent).not.toHaveProperty('facets');
    const text = contentText(result);
    expect(text).not.toContain('Facets');
    /** The query matched; only the page is out of range, so no filter advice follows. */
    const notice = (result.structuredContent as { notice: string }).notice;
    for (const surface of [notice, text]) {
      expect(surface).toContain(PAST_END_9);
      expect(surface).not.toContain('No legislation matched');
      expect(surface).not.toContain('Widen types');
      expect(surface).not.toContain('Title search');
    }
    expect(notice).toBe(PAST_END_9);
  });

  it('a later page of a query that matched nothing keeps the no-match notice and its filter hints', async () => {
    createUpstream(
      routes([
        '/ukpga/2018/=scotland/data.feed?results-count=20&page=2',
        feed('search-zero-hits.feed'),
      ]),
    );
    const result = await runToolContract(searchLegislationTool, {
      types: ['ukpga'],
      year: 2018,
      extent: ['scotland'],
      extent_match: 'exact',
      page: 2,
    });
    const notice = (result.structuredContent as { notice: string }).notice;
    for (const surface of [notice, contentText(result)]) {
      expect(surface).toContain('No legislation matched.');
      expect(surface).toContain('Widen types');
      expect(surface).not.toContain('past the last page');
    }
  });

  it('a feed 404 fails filter_refused naming the refused path, not zero hits, on both surfaces', async () => {
    const path = '/ukpga/2018/scotland/data.feed?results-count=20';
    createUpstream(routes([path, notFound()]));
    const result = await runToolContract(searchLegislationTool, {
      types: ['ukpga'],
      year: 2018,
      extent: ['scotland'],
    });
    const error = errorOf(result);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: expect.stringContaining(path),
      data: { reason: 'filter_refused', status: 404 },
    });
    const hint = (error.data?.recovery as { hint: string } | undefined)?.hint;
    expect(hint).toBe(
      searchLegislationTool.errors?.find((e) => e.reason === 'filter_refused')?.recovery,
    );
    const text = contentText(result);
    expect(text).toContain(`Recovery: ${hint}`);
    expect(text).toContain('reason filter_refused');
  });
});

describe('errors', () => {
  it.each([
    [{ year: 2018, year_from: 2010 }, 'invalid_year_range'],
    [{ year: 2018, year_to: 2020 }, 'invalid_year_range'],
    [{ year_from: 2020, year_to: 2010 }, 'invalid_year_range'],
    [{ as_of: '2019-02-30' }, 'invalid_date'],
    [{ as_of: '2019-13-01' }, 'invalid_date'],
    [{ extent: ['scotland'], as_of: '2020-01-01' }, 'extent_with_as_of'],
  ] as [SearchInput, string][])('%j fails %s before any request', async (input, reason) => {
    const up = createUpstream([]);
    const ctx = createMockContext({ errors: searchLegislationTool.errors });
    await expect(
      searchLegislationTool.handler(searchLegislationTool.input.parse(input), ctx),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.ValidationError, data: { reason } });
    expect(up.paths()).toEqual([]);
    expect(up.unhandled).toEqual([]);
  });

  it('accepts an empty extent list as unset alongside as_of', async () => {
    const up = createUpstream(
      routes(['/all/2020-01-01/data.feed?results-count=20', feed('search-zero-hits.feed')]),
    );
    await search({ extent: [], as_of: '2020-01-01' });
    expect(up.paths()).toHaveLength(1);
  });

  it('maps a 403 to upstream_refused', async () => {
    createUpstream(routes([TEXT, status(403)]));
    const error = errorOf(
      await runToolContract(searchLegislationTool, { text: 'processor', limit: 3 }),
    );
    expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error.data?.reason).toBe('upstream_refused');
    expect(error.data?.recovery).toEqual({ hint: declaredRecovery('upstream_refused') });
  });

  it('fails pacer_shed when its only request cannot start', async () => {
    createUpstream(routes([TEXT, feed('search-text-processor.feed')]), {
      pacer: await gatedPacer(0),
    });
    const error = errorOf(
      await runToolContract(searchLegislationTool, { text: 'processor', limit: 3 }),
    );
    expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error.data?.reason).toBe('pacer_shed');
    expect(error.data?.retryAfter).toEqual(expect.any(Number));
    expect(error.data?.recovery).toEqual({ hint: declaredRecovery('pacer_shed') });
  });

  it.each([
    { as_of: '2019/01/01' },
    { as_of: '1 Jan 2019' },
    { year: 1266 },
    { year: 2101 },
    { year_from: 12345 },
    { limit: 0 },
    { limit: -1 },
    { limit: 1.5 },
    { page: 0 },
    { types: ['statutes'] },
    { extent: ['northern-ireland'] },
    { extent_match: 'fuzzy' },
    { text: 'x'.repeat(501) },
  ])('rejects %j at the schema', async (input) => {
    createUpstream([]);
    const error = errorOf(await runToolContract(searchLegislationTool, input as SearchInput));
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.data?.reason).toBe('invalid_arguments');
  });

  it.each([
    ['page 10,001', { page: 10_001 }],
    ['page 2^53 - 1', { page: Number.MAX_SAFE_INTEGER }],
    ['more types than there are type values', { types: Array(TYPE_VALUES.length + 1).fill('all') }],
    ['more extents than there are extents', { extent: [...EXTENTS, 'england'] }],
    ['text with an unpaired surrogate', { text: 'data \ud800' }],
    ['title with an unpaired surrogate', { title: '\udc00 protection' }],
  ])('rejects %s at the schema, on both surfaces, before any request', async (_name, input) => {
    const up = createUpstream([]);
    const result = await runToolContract(searchLegislationTool, input as SearchInput);
    const error = errorOf(result);
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.data?.reason).toBe('invalid_arguments');
    expect(contentText(result)).toContain('invalid_arguments');
    expect(up.paths()).toEqual([]);
  });

  it('accepts page 10,000 with each type value and each extent once', async () => {
    const up = createUpstream(
      routes([
        '/all/england+wales+scotland+ni/data.feed?text=x&results-count=20&page=10000',
        feed('search-zero-hits.feed'),
      ]),
    );
    const result = await runToolContract(searchLegislationTool, {
      text: 'x',
      page: 10_000,
      types: [...TYPE_VALUES],
      extent: [...EXTENTS],
    });
    expect(result.isError).toBeFalsy();
    expect(up.paths()).toHaveLength(1);
  });

  it('sends text holding a character outside the BMP, percent-encoded', async () => {
    const up = createUpstream(
      routes([
        '/all/data.feed?text=data%20%F0%9F%98%80&results-count=20',
        feed('search-zero-hits.feed'),
      ]),
    );
    const result = await runToolContract(searchLegislationTool, { text: 'data 😀' });
    expect(result.isError).toBeFalsy();
    expect(up.paths()).toHaveLength(1);
  });

  it('refuses a redirect to another legislation.gov.uk host, on both surfaces', async () => {
    const path = '/all/data.feed?text=x&results-count=20';
    const up = createUpstream(
      routes([path, redirect(301, `https://other.legislation.gov.uk${path}`)]),
    );
    const result = await runToolContract(searchLegislationTool, { text: 'x' });
    expect(errorOf(result)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringMatching(/without a usable Location/),
    });
    expect(contentText(result)).toMatch(/without a usable Location/);
    expect(up.paths()).toEqual([path]);
  });

  it('passes on a 429 Retry-After clamped to one hour, on both surfaces', async () => {
    createUpstream(routes([TEXT, status(429, { 'retry-after': '99999999' })]));
    const result = await runToolContract(searchLegislationTool, { text: 'processor', limit: 3 });
    expect(errorOf(result)).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'upstream_refused', retryAfter: 3_600 },
    });
    expect(contentText(result)).toContain('upstream_refused');
  });
});

describe('limit cap and clamp', () => {
  const TEXT_1000 = '/all/data.feed?text=processor&results-count=1000';
  const TITLE_1000 = '/ukpga/2018/data.feed?title=data&results-count=1000';
  const NEXT_PAGE = 'More results exist: call again with page 2.';

  it('requests 1,000 results for limit 1000, with no clamp sentence, on both surfaces', async () => {
    const up = createUpstream(routes([TEXT_1000, feed('search-text-processor.feed')]));
    const result = await runToolContract(searchLegislationTool, { text: 'processor', limit: 1000 });
    expect(up.paths()).toEqual([TEXT_1000]);
    expect(result.structuredContent).toMatchObject({ limit: 1000, cap: 1000, notice: NEXT_PAGE });
    expect(contentText(result)).toContain('(limit 1000, has_more: true)');
  });

  it('serves limit 1001 at 1,000, the clamp sentence joined to the next-page notice, on both surfaces', async () => {
    const up = createUpstream(routes([TEXT_1000, feed('search-text-processor.feed')]));
    const result = await runToolContract(searchLegislationTool, { text: 'processor', limit: 1001 });
    expect(up.paths()).toEqual([TEXT_1000]);
    const notice = `limit 1001 is above the cap; 1000 applied. ${NEXT_PAGE}`;
    expect(result.structuredContent).toMatchObject({
      limit: 1000,
      truncated: true,
      cap: 1000,
      notice,
    });
    const text = contentText(result);
    expect(text).toContain('(limit 1000, has_more: true)');
    expect(text).toContain(notice);
  });

  it('serves limit 1e20 at 1,000 with the clamp sentence alone when no other notice applies, on both surfaces', async () => {
    const up = createUpstream(routes([TITLE_1000, feed('search-ukpga-2018-title-data.feed')]));
    const result = await runToolContract(searchLegislationTool, {
      title: 'data',
      types: ['ukpga'],
      year: 2018,
      limit: 1e20,
    });
    expect(up.paths()).toEqual([TITLE_1000]);
    const notice = 'limit 100000000000000000000 is above the cap; 1000 applied.';
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured).toMatchObject({ limit: 1000, has_more: false, notice });
    expect(structured).not.toHaveProperty('truncated');
    expect(contentText(result)).toContain(notice);
  });

  it.each([
    [
      'a zero-hit page',
      { types: ['ukpga'], year: 2018, extent: ['scotland'], extent_match: 'exact' },
      '/ukpga/2018/=scotland/data.feed?results-count=1000',
      feed('search-zero-hits.feed'),
      'limit 1001 is above the cap; 1000 applied. No legislation matched.',
    ],
    [
      'a page past the end',
      { title: 'data protection', page: 9 },
      '/all/data.feed?title=data%20protection&results-count=1000&page=9',
      redirect(307, '/search?title=data%20protection'),
      `limit 1001 is above the cap; 1000 applied. ${PAST_END_9}`,
    ],
  ] as [string, SearchInput, string, Response, string][])(
    'serves limit 1001 on %s with the clamp sentence first in its notice, on both surfaces',
    async (_name, input, path, response, opening) => {
      const up = createUpstream(routes([path, response]));
      const result = await runToolContract(searchLegislationTool, { ...input, limit: 1001 });
      expect(up.paths()).toEqual([path]);
      const notice = (result.structuredContent as { notice: string }).notice;
      expect(notice.startsWith(opening)).toBe(true);
      expect(contentText(result)).toContain(opening);
    },
  );

  it('closes the notice with the expired-cache disclosure, the caller’s text escaped in the path it names, on both surfaces', async () => {
    const TEXT_STAR = '/all/data.feed?text=processor*&results-count=1000';
    const clock = testClock();
    const cache = new ResponseCache({ maxBytes: 64 * 1024 * 1024, now: clock.now });
    createUpstream(routes([TEXT_STAR, feed('search-text-processor.feed')]), { clock, cache });
    const input = { text: 'processor*', limit: 1001 };
    const first = await runToolContract(searchLegislationTool, input);
    const before = `limit 1001 is above the cap; 1000 applied. ${NEXT_PAGE}`;
    expect(first.structuredContent).toMatchObject({ truncated: true, notice: before });
    clock.t += 3_601_000;
    const up = createUpstream(routes([TEXT_STAR, status(429)]), { clock, cache });
    const result = await runToolContract(searchLegislationTool, input);
    expect(up.paths()).toEqual([TEXT_STAR]);
    const notice = `${before} This result uses an expired cached copy that could not be revalidated, so it may be out of date: /all/data.feed?text=processor\\*&results-count=1000 (expired 2026-09-26T13:00:00Z; legislation.gov.uk answered HTTP 429). Call again later for a fresh copy.`;
    expect(result.structuredContent).toEqual({ ...(first.structuredContent as object), notice });
    expect(contentText(result)).toContain(notice);
  });

  it('counts a clamped call under uklaw_search_legislation', async () => {
    createUpstream(routes([TEXT_1000, feed('search-text-processor.feed')]));
    clamped.add.mockClear();
    await search({ text: 'processor', limit: 1001 });
    expect(clamped.add).toHaveBeenCalledExactlyOnceWith(1, {
      'mcp.tool.name': 'uklaw_search_legislation',
    });
  });

  describe('strict (UK_LEGISLATION_CLAMP_LIMITS=false)', () => {
    beforeEach(() => setStrictLimits(true));
    afterEach(() => setStrictLimits(false));

    it('advertises maximum 1000', () => {
      const schema = searchLegislationTool.input['~standard'].jsonSchema.input({
        target: 'draft-2020-12',
      }) as { properties: { limit: Record<string, unknown> } };
      expect(schema.properties.limit).toMatchObject({ maximum: 1000, minimum: 1, default: 20 });
    });

    it('serves limit 1000', async () => {
      const up = createUpstream(routes([TEXT_1000, feed('search-text-processor.feed')]));
      const result = await runToolContract(searchLegislationTool, {
        text: 'processor',
        limit: 1000,
      });
      expect(result.isError).toBeFalsy();
      expect(up.paths()).toEqual([TEXT_1000]);
    });

    it('rejects limit 1001 at the schema naming the maximum, before any request', async () => {
      const up = createUpstream([]);
      const error = errorOf(await runToolContract(searchLegislationTool, { limit: 1001 }));
      expect(error.data?.reason).toBe('invalid_arguments');
      expect(error.message).toBe(
        'Input validation error: Invalid arguments for tool uklaw_search_legislation: limit: Too big: expected number to be <=1000',
      );
      expect(up.paths()).toEqual([]);
    });
  });
});

describe('page 10,000, the page ceiling', () => {
  /** `uksi` at one result a page, page 10,000 (live, 2026-11-29): one entry and a `next` link. */
  const PAGE_10000 = (limit: number) => `/uksi/data.feed?results-count=${limit}&page=10000`;
  const pageAt = () => feed('listing-uksi-page-10000.feed');
  const NARROW =
    'More results exist past the 10,000-page ceiling, and limit 1000 is the largest page size; narrow the search by types or year to reach them.';
  const continueAt = (page: number) =>
    `More results exist past the 10,000-page ceiling; call again with limit 1000 and page ${page} to continue from the next result.`;

  it('directs limit 1 at page 10,000 to limit 1000 and page 11, naming no page past the ceiling, on both surfaces', async () => {
    const up = createUpstream(routes([PAGE_10000(1), pageAt()]));
    const result = await runToolContract(searchLegislationTool, {
      types: ['uksi'],
      limit: 1,
      page: 10_000,
    });
    expect(up.paths()).toEqual([PAGE_10000(1)]);
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured).toMatchObject({
      results: [{ item: 'uksi/2019/1302' }],
      page: 10_000,
      has_more: true,
      truncated: true,
      shown: 1,
      cap: 1,
      notice: continueAt(11),
    });
    const text = contentText(result);
    expect(text).toContain(continueAt(11));
    for (const surface of [structured.notice as string, text]) {
      expect(surface).not.toMatch(/page 1000[1-9]/);
    }
  });

  it.each([
    [20, 201],
    [999, 9991],
  ])('directs limit %i at page 10,000 to page %i at limit 1000', async (limit, next) => {
    createUpstream(routes([PAGE_10000(limit), pageAt()]));
    const result = await runToolContract(searchLegislationTool, {
      types: ['uksi'],
      limit,
      page: 10_000,
    });
    expect(result.structuredContent).toMatchObject({ has_more: true, notice: continueAt(next) });
    expect(contentText(result)).toContain(continueAt(next));
  });

  it('tells limit 1000 at page 10,000 to narrow by types or year, naming no page, on both surfaces', async () => {
    createUpstream(routes([PAGE_10000(1000), pageAt()]));
    const result = await runToolContract(searchLegislationTool, {
      types: ['uksi'],
      limit: 1000,
      page: 10_000,
    });
    expect(result.structuredContent).toMatchObject({
      has_more: true,
      truncated: true,
      notice: NARROW,
    });
    expect(contentText(result)).toContain(NARROW);
    expect(NARROW).not.toMatch(/page \d/);
  });

  it('opens with the clamp sentence when a larger limit is served at 1000 on page 10,000, on both surfaces', async () => {
    const up = createUpstream(routes([PAGE_10000(1000), pageAt()]));
    const result = await runToolContract(searchLegislationTool, {
      types: ['uksi'],
      limit: 5000,
      page: 10_000,
    });
    expect(up.paths()).toEqual([PAGE_10000(1000)]);
    const notice = `limit 5000 is above the cap; 1000 applied. ${NARROW}`;
    expect(result.structuredContent).toMatchObject({ limit: 1000, has_more: true, notice });
    expect(contentText(result)).toContain(notice);
  });

  it('keeps the next-page sentence below the ceiling', async () => {
    const path = '/uksi/data.feed?results-count=1&page=9999';
    createUpstream(routes([path, pageAt()]));
    const result = await runToolContract(searchLegislationTool, {
      types: ['uksi'],
      limit: 1,
      page: 9_999,
    });
    const notice = 'More results exist: call again with page 10000.';
    expect(result.structuredContent).toMatchObject({ has_more: true, notice });
    expect(contentText(result)).toContain(notice);
  });
});

describe('made dates outside the year in the item path', () => {
  /** The `ukpga` 1986 listing (live, 2026-11-29): 68 Acts, 17 of them dated outside 1986. */
  const LISTING = (limit: number, page = 1) =>
    `/ukpga/1986/data.feed?results-count=${limit}${page > 1 ? `&page=${page}` : ''}`;
  const OFF_YEAR = [
    ['ukpga/1986/68', '1988-12-18'],
    ['ukpga/1986/67', '1988-12-18'],
    ['ukpga/1986/66', '1988-11-07'],
    ['ukpga/1986/65', '1988-11-07'],
    ['ukpga/1986/64', '1988-11-07'],
    ['ukpga/1986/63', '1988-11-07'],
    ['ukpga/1986/62', '1988-11-07'],
    ['ukpga/1986/61', '1988-11-07'],
    ['ukpga/1986/60', '1988-11-07'],
    ['ukpga/1986/49', '1983-07-25'],
    ['ukpga/1986/48', '1983-07-25'],
    ['ukpga/1986/47', '1983-07-25'],
    ['ukpga/1986/46', '1983-07-25'],
    ['ukpga/1986/45', '1983-07-25'],
    ['ukpga/1986/44', '1983-07-25'],
    ['ukpga/1986/43', '1983-07-25'],
    ['ukpga/1986/42', '1983-05-25'],
  ];
  const DISCLOSURE = `17 results carry a made_date outside the year in their item path: ${OFF_YEAR.map(([item, date]) => `${item} (${date})`).join(', ')}. legislation.gov.uk records some made and enacted dates in the wrong year, in documents as well as listings.`;
  const SELF =
    '<link rel="self" type="application/atom+xml" href="http://www.legislation.gov.uk/ukpga/1986/data.feed?results-count=200"/>';
  /** The recorded listing with a `next` link, as a page with more results carries one. */
  function continuing(): Response {
    const recorded = fixture('feeds/listing-ukpga-1986.feed');
    expect(recorded).toContain(SELF);
    return ok(
      recorded.replace(
        SELF,
        `${SELF}<link rel="next" type="application/atom+xml" href="http://www.legislation.gov.uk/ukpga/1986/data.feed?results-count=200&amp;page=2"/>`,
      ),
    );
  }

  it('names each result dated outside 1986 in one notice, keeping every made_date as recorded, on both surfaces', async () => {
    const up = createUpstream(routes([LISTING(200), feed('listing-ukpga-1986.feed')]));
    const result = await runToolContract(searchLegislationTool, {
      types: ['ukpga'],
      year: 1986,
      limit: 200,
    });
    expect(up.paths()).toEqual([LISTING(200)]);
    const structured = result.structuredContent as {
      has_more: boolean;
      notice?: string;
      results: { item: string; made_date?: string }[];
    };
    expect(structured.results).toHaveLength(68);
    expect(structured.has_more).toBe(false);
    expect(structured.results.find((r) => r.item === 'ukpga/1986/45')?.made_date).toBe(
      '1983-07-25',
    );
    expect(structured.results.find((r) => r.item === 'ukpga/1986/55')?.made_date).toBe(
      '1986-11-07',
    );
    expect(structured.notice).toBe(DISCLOSURE);
    const text = contentText(result);
    expect(text).toContain(DISCLOSURE);
    expect(text).toContain('Made/enacted: 1983-07-25');
    expect(structured).not.toHaveProperty('truncated');
  });

  it.each([
    [
      'the clamp sentence',
      { limit: 1001 },
      LISTING(1000),
      () => feed('listing-ukpga-1986.feed'),
      `limit 1001 is above the cap; 1000 applied. ${DISCLOSURE}`,
    ],
    [
      'the next-page sentence',
      { limit: 200 },
      LISTING(200),
      continuing,
      `More results exist: call again with page 2. ${DISCLOSURE}`,
    ],
    [
      'the clamp and next-page sentences',
      { limit: 1001 },
      LISTING(1000),
      continuing,
      `limit 1001 is above the cap; 1000 applied. More results exist: call again with page 2. ${DISCLOSURE}`,
    ],
    [
      'the continuation past the page ceiling',
      { limit: 200, page: 10_000 },
      LISTING(200, 10_000),
      continuing,
      `More results exist past the 10,000-page ceiling; call again with limit 1000 and page 2001 to continue from the next result. ${DISCLOSURE}`,
    ],
    [
      'the clamp sentence and the narrowing advice at the page ceiling',
      { limit: 1001, page: 10_000 },
      LISTING(1000, 10_000),
      continuing,
      `limit 1001 is above the cap; 1000 applied. More results exist past the 10,000-page ceiling, and limit 1000 is the largest page size; narrow the search by types or year to reach them. ${DISCLOSURE}`,
    ],
  ] as [string, SearchInput, string, () => Response, string][])(
    'follows %s in the same notice, on both surfaces',
    async (_name, input, path, response, notice) => {
      const up = createUpstream(routes([path, response()]));
      const result = await runToolContract(searchLegislationTool, {
        types: ['ukpga'],
        year: 1986,
        ...input,
      });
      expect(up.paths()).toEqual([path]);
      expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
      expect(contentText(result)).toContain(notice);
    },
  );

  it('keeps the expired-cache disclosure last, after the clamp, next-page and made-date sentences, on both surfaces', async () => {
    const clock = testClock();
    const cache = new ResponseCache({ maxBytes: 64 * 1024 * 1024, now: clock.now });
    createUpstream(routes([LISTING(1000), continuing()]), { clock, cache });
    const input = { types: ['ukpga'], year: 1986, limit: 1001 };
    const first = await runToolContract(searchLegislationTool, input);
    const before = `limit 1001 is above the cap; 1000 applied. More results exist: call again with page 2. ${DISCLOSURE}`;
    expect((first.structuredContent as { notice?: string }).notice).toBe(before);
    clock.t += 3_601_000;
    createUpstream(routes([LISTING(1000), status(403)]), { clock, cache });
    const result = await runToolContract(searchLegislationTool, input);
    const notice = `${before} This result uses an expired cached copy that could not be revalidated, so it may be out of date: ${LISTING(1000)} (expired 2026-09-26T13:00:00Z; legislation.gov.uk answered HTTP 403). Call again later for a fresh copy.`;
    expect(result.structuredContent).toEqual({ ...(first.structuredContent as object), notice });
    expect(contentText(result)).toContain(notice);
  });

  it('names a single result in the singular', async () => {
    /** The recorded listing with every off-year date but ukpga/1986/45's moved into 1986. */
    const ID_45 = '<id>http://www.legislation.gov.uk/id/ukpga/1986/45</id>';
    const one = fixture('feeds/listing-ukpga-1986.feed')
      .split('<entry>')
      .map((entry, i) =>
        i === 0 || entry.includes(ID_45)
          ? entry
          : entry.replace(/<ukm:CreationDate Date="198[38]-/, '<ukm:CreationDate Date="1986-'),
      )
      .join('<entry>');
    expect(one).toContain(ID_45);
    createUpstream(routes([LISTING(200), ok(one)]));
    const result = await runToolContract(searchLegislationTool, {
      types: ['ukpga'],
      year: 1986,
      limit: 200,
    });
    const notice =
      '1 result carries a made_date outside the year in its item path: ukpga/1986/45 (1983-07-25). legislation.gov.uk records some made and enacted dates in the wrong year, in documents as well as listings.';
    expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
    expect(contentText(result)).toContain(notice);
  });
});

describe('both surfaces and enrichment', () => {
  it('an under-cap partial page carries total and no truncation fields', async () => {
    createUpstream(routes([TITLE_2018, feed('search-ukpga-2018-title-data.feed')]));
    const result = await runToolContract(searchLegislationTool, {
      title: 'data',
      types: ['ukpga'],
      year: 2018,
      limit: 3,
    });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured).toMatchObject({ total: 2, has_more: false });
    expect(structured).not.toHaveProperty('truncated');
    expect(structured).not.toHaveProperty('notice');
    const text = contentText(result);
    expect(text).toContain('## Search results — page 1 (limit 3, has_more: false)');
    expect(text).toContain('### Data Protection Act 2018');
    expect(text).toContain(
      '- Item: `ukpga/2018/12` · ukpga (UK Public General Acts) · year 2018 · number 12',
    );
    expect(text).toContain('Made/enacted: 2018-05-23');
    expect(text).toContain('| ukpga | UK Public General Acts | 2 |');
    expect(text).toContain('**Facets — years** (0 further years omitted): 2025 (1), 2018 (2)');
    expect(text).toMatch(/total\**:?\** ?2/);
    expect(text).toContain(ATTRIBUTION_LINES.ogl);
  });

  it('an under-cap full-text page with a total carries no facets and no truncation', async () => {
    const path = '/ukpga/2010-2020/data.feed?text=processor&results-count=20';
    createUpstream(routes([path, feed('search-ukpga-2010-2020-text-processor.feed')]));
    const result = await runToolContract(searchLegislationTool, {
      text: 'processor',
      types: ['ukpga'],
      year_from: 2010,
      year_to: 2020,
    });
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured).toMatchObject({ total: 2, has_more: false });
    expect(structured).not.toHaveProperty('facets');
    expect(structured).not.toHaveProperty('truncated');
    expect(contentText(result)).not.toContain('Facets');
  });

  it('a capped page carries truncated, shown, cap and the next-page notice; no total when upstream omits it', async () => {
    createUpstream(routes([TEXT, feed('search-text-processor.feed')]));
    const result = await runToolContract(searchLegislationTool, { text: 'processor', limit: 3 });
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured).toMatchObject({
      has_more: true,
      truncated: true,
      shown: 3,
      cap: 3,
      notice: 'More results exist: call again with page 2.',
    });
    expect(structured).not.toHaveProperty('total');
    expect(contentText(result)).toContain('More results exist: call again with page 2.');
  });

  it('a capped page with a reported total carries both', async () => {
    createUpstream(routes([TITLE_ALL, feed('search-title-data-protection.feed')]));
    const result = await runToolContract(searchLegislationTool, {
      title: 'data protection',
      limit: 3,
    });
    expect(result.structuredContent).toMatchObject({
      total: 149,
      truncated: true,
      shown: 3,
      cap: 3,
    });
    expect(contentText(result)).toContain('(12 further years omitted)');
  });

  it('the zero-result page carries total 0 and a notice composed per condition', async () => {
    createUpstream(routes([ZERO, feed('search-zero-hits.feed')]));
    const result = await runToolContract(searchLegislationTool, {
      types: ['ukpga'],
      year: 2018,
      extent: ['scotland'],
      extent_match: 'exact',
    });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured).toMatchObject({ results: [], total: 0, has_more: false });
    expect(structured).not.toHaveProperty('truncated');
    const notice = structured.notice as string;
    expect(notice).toContain('No legislation matched.');
    expect(notice).toContain('Widen types');
    expect(notice).toContain('retry without extent');
    expect(notice).not.toContain('Title search');
    expect(contentText(result)).toContain('No legislation matched.');
  });

  it.each([
    [{ title: 'zzqx' }, '/all/data.feed?title=zzqx&results-count=20', 'uklaw_lookup_citation'],
    [
      { text: '"data subject" zzqx' },
      '/all/data.feed?text=%22data%20subject%22%20zzqx&results-count=20',
      'drop the quotes',
    ],
    [
      { as_of: '1990-01-01' },
      '/all/1990-01-01/data.feed?results-count=20',
      'drop it to search current law',
    ],
  ] as [SearchInput, string, string][])(
    'zero hits for %j add the matching notice fragment',
    async (input, path, fragment) => {
      createUpstream(routes([path, feed('search-zero-hits.feed')]));
      const result = await runToolContract(searchLegislationTool, input);
      expect((result.structuredContent as { notice: string }).notice).toContain(fragment);
      expect((result.structuredContent as { notice: string }).notice).not.toContain('Widen types');
    },
  );

  it('a past-the-end page says so in the notice', async () => {
    const path = '/all/data.feed?title=data%20protection&results-count=20&page=9';
    createUpstream(routes([path, redirect(307, '/search?title=data%20protection')]));
    const result = await runToolContract(searchLegislationTool, {
      title: 'data protection',
      page: 9,
    });
    expect((result.structuredContent as { notice: string }).notice).toBe(PAST_END_9);
    expect(contentText(result)).toContain(PAST_END_9);
    expect(result.structuredContent).not.toHaveProperty('total');
  });

  it('keeps injected line breaks and HTML in upstream paths, URIs and dates inside their slot', async () => {
    const injected = fixture('feeds/search-ukpga-2018-title-data.feed')
      .replace(
        '<id>http://www.legislation.gov.uk/id/ukpga/2018/12</id>',
        '<id>http://www.legislation.gov.uk/id/ukpga/2018/12`&lt;b&gt;</id>',
      )
      .replace(
        '<link href="http://www.legislation.gov.uk/ukpga/2018/12/2026-06-19"/>',
        '<link href="http://www.legislation.gov.uk/ukpga/2018/12/2026-06-19&#13;&#10;## Doc &lt;b&gt;"/>',
      )
      .replace(
        '<ukm:CreationDate Date="2018-05-23"/>',
        '<ukm:CreationDate Date="2018-05-23&#10;## Made"/>',
      )
      .replace(
        '<updated>2026-07-09T10:58:22+01:00</updated>',
        '<updated>2026-07-09T10:58:22+01:00 **x** &lt;i&gt;</updated>',
      );
    createUpstream([{ path: TITLE_2018, respond: ok(injected) }]);
    const result = await runToolContract(searchLegislationTool, {
      title: 'data',
      types: ['ukpga'],
      year: 2018,
      limit: 3,
    });
    const structured = result.structuredContent as {
      results: { document_uri?: string; item: string; made_date?: string }[];
    };
    expect(structured.results[1]).toMatchObject({
      item: 'ukpga/2018/12`<b>',
      made_date: '2018-05-23\n## Made',
      document_uri: 'https://www.legislation.gov.uk/ukpga/2018/12/2026-06-19\r\n## Doc <b>',
    });
    const text = contentText(result);
    expect(text).not.toMatch(/[\r\u2028\u2029]/);
    expect(text.split('\n').filter((line) => /^#+ (Doc|Made)\b/.test(line))).toEqual([]);
    expect(text).not.toMatch(/(?<!\\)<(b|i)>/);
    expect(text).toContain('- Item: `ukpga/2018/12%60%3Cb%3E` · ukpga (UK Public General Acts)');
    expect(text).toContain(
      '· Document: https://www.legislation.gov.uk/ukpga/2018/12/2026-06-19%0D%0A##%20Doc%20%3Cb%3E',
    );
    expect(text).toContain(
      'Made/enacted: 2018-05-23 ## Made · Updated: 2026-07-09T10:58:22+01:00 \\*\\*x\\*\\* \\<i>',
    );
  });

  it('renders bilingual titles, summaries and alternative numbers on the text surface', async () => {
    const path = '/uksi/2002/data.feed?results-count=20';
    createUpstream(routes([path, feed('number-uksi-2002-808.feed')]));
    const text = contentText(
      await runToolContract(searchLegislationTool, { types: ['uksi'], year: 2002 }),
    );
    expect(text).toContain(' / Gorchymyn Awdurdodau Lleol');
    expect(text).toContain('Alternative numbers: W 89, Cy 89');
    expect(text).toMatch(/^> This Order modifies/m);
  });
});
