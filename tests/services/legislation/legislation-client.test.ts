/**
 * @fileoverview Tests for the HTTP boundary to legislation.gov.uk, driven
 * through the injected fetch fake and real pacers: per-kind accept-lists,
 * manual redirects (paced and budgeted), the response cache with TTL caps and
 * `If-Modified-Since` revalidation, stale bodies served when revalidation is
 * refused, state kept on the entry an answer was served from, 403/429 mapping
 * inside the paced task, retries, budget and deadline, and the response size
 * cap.
 * @module tests/services/legislation/legislation-client.test
 */

import { JsonRpcErrorCode, McpError, rateLimited } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { createPacer, type Pacer, type PacerRunOptions } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isCannotStart,
  MAX_BODY_BYTES,
  type UpstreamResult,
} from '@/services/legislation/legislation-client.js';
import { ResponseCache } from '@/services/legislation/response-cache.js';
import {
  clml,
  createUpstream,
  feed,
  fixture,
  gatedPacer,
  multipleChoices,
  notFound,
  ok,
  openPacer,
  recordingPacer,
  redirect,
  routes,
  status,
  streamedBody,
  testClock,
  USER_AGENT,
} from '../../helpers/upstream.js';

const ctx = () => createMockContext();
const S45 = '/ukpga/2018/12/section/45/data.xml';
const LAST_MODIFIED = 'Mon, 14 Sep 2026 16:04:15 GMT';

afterEach(() => {
  vi.useRealTimers();
});

describe('LegislationClient — answers by kind', () => {
  it('returns a 200 document with the identifying User-Agent and manual redirects', async () => {
    const up = createUpstream(routes([S45, clml('ukpga-2018-12-section-45.xml')]));
    const result = await up.client.get(S45, 'document', up.client.budget(4), ctx());
    expect(result).toMatchObject({ kind: 'ok', url: S45 });
    expect(result.kind === 'ok' && result.body).toContain('<dc:identifier>');
    const [request] = up.requests();
    expect(request?.url).toBe(`https://www.legislation.gov.uk${S45}`);
    expect(request?.headers.get('user-agent')).toBe(USER_AGENT);
    expect(request?.redirect).toBe('manual');
  });

  it.each([404, 400] as const)('a document %i is a not-found result', async (code) => {
    const up = createUpstream(routes([S45, notFound(code)]));
    await expect(up.client.get(S45, 'document', up.client.budget(4), ctx())).resolves.toEqual({
      kind: 'not_found',
      status: code,
      url: S45,
    });
  });

  it.each([404, 400] as const)('a feed %i is a validation error, not zero hits', async (code) => {
    const path = '/ukpga/2018/scotland/2020-01-01/data.feed?results-count=20';
    const up = createUpstream(routes([path, notFound(code)]));
    await expect(up.client.get(path, 'feed', up.client.budget(2), ctx())).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { status: code },
    });
  });

  it('identifier answers are results and are never followed', async () => {
    const up = createUpstream(
      routes(
        ['/id/ukpga/2018/12', redirect(303, '/ukpga/2018/12/contents')],
        ['/id?title=Data%20Protection%20Act', multipleChoices('id-title-300')],
        ['/id/ukpga/2018/99999', notFound()],
        ['/id/uksi/2002/808', redirect(301, 'http://www.legislation.gov.uk/id/wsi/2002/808')],
      ),
    );
    const b = up.client.budget(4);
    await expect(up.client.get('/id/ukpga/2018/12', 'identifier', b, ctx())).resolves.toEqual({
      kind: 'redirect',
      location: '/ukpga/2018/12/contents',
      status: 303,
    });
    const multiple = await up.client.get(
      '/id?title=Data%20Protection%20Act',
      'identifier',
      b,
      ctx(),
    );
    expect(multiple.kind).toBe('multiple');
    expect(multiple.kind === 'multiple' && multiple.body).toContain('20 items found');
    await expect(
      up.client.get('/id/ukpga/2018/99999', 'identifier', b, ctx()),
    ).resolves.toMatchObject({
      kind: 'not_found',
      status: 404,
    });
    await expect(up.client.get('/id/uksi/2002/808', 'identifier', b, ctx())).resolves.toEqual({
      kind: 'redirect',
      location: '/id/wsi/2002/808',
      status: 301,
    });
    expect(up.paths()).toHaveLength(4);
  });

  it('a document 300 is a multiple result carrying the page, never followed', async () => {
    const path = '/ukpga/1955/19/section/1/data.xml';
    const page = fixture('html/ukpga-1955-19-section-1-300.html.txt');
    const up = createUpstream(
      routes([
        path,
        new Response(page, {
          status: 300,
          headers: { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'max-age=3600' },
        }),
      ]),
    );
    await expect(up.client.get(path, 'document', up.client.budget(4), ctx())).resolves.toEqual({
      kind: 'multiple',
      body: page,
    });
    expect(up.paths()).toEqual([path]);
  });

  it('a feed 300 without a Location still fails as an unusable redirect', async () => {
    const path = '/ukpga/1955/data.feed?results-count=20';
    const up = createUpstream(routes([path, redirect(300)]));
    await expect(up.client.get(path, 'feed', up.client.budget(2), ctx())).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringMatching(/without a usable Location/),
    });
  });

  it('refuses an HTML page served as a 200 before parsing', async () => {
    const up = createUpstream([
      { path: S45, respond: ok('<!DOCTYPE html><html><body>maintenance</body></html>') },
    ]);
    await expect(up.client.get(S45, 'document', up.client.budget(1), ctx())).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringMatching(/HTML page where XML was expected/),
    });
  });

  it('refuses a 200 XML body carrying a DOCTYPE', async () => {
    const up = createUpstream([
      {
        path: S45,
        respond: ok('<?xml version="1.0"?><!DOCTYPE x SYSTEM "file:///etc/passwd"><x/>'),
      },
    ]);
    await expect(up.client.get(S45, 'document', up.client.budget(1), ctx())).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
    });
  });
});

describe('LegislationClient — redirects', () => {
  it('follows an unrevised item’s 307 to /made, pacing and budgeting the hop', async () => {
    const pacer = recordingPacer(openPacer());
    const up = createUpstream(
      routes(
        [
          '/uksi/1985/2081/contents/data.xml',
          redirect(307, '/uksi/1985/2081/contents/made/data.xml'),
        ],
        ['/uksi/1985/2081/contents/made/data.xml', clml('uksi-1985-2081-contents-made.xml')],
      ),
      { pacer, clock: testClock() },
    );
    const result = await up.client.get(
      '/uksi/1985/2081/contents/data.xml',
      'document',
      up.client.budget(4),
      ctx(),
    );
    expect(result).toMatchObject({ kind: 'ok', url: '/uksi/1985/2081/contents/made/data.xml' });
    expect(up.paths()).toEqual([
      '/uksi/1985/2081/contents/data.xml',
      '/uksi/1985/2081/contents/made/data.xml',
    ]);
    expect(pacer.starts).toEqual([{ maxWaitMs: 40_000 }, { maxWaitMs: 40_000 }]);
  });

  it('resolves an absolute legislation.gov.uk Location to a path', async () => {
    const up = createUpstream(
      routes(
        [
          '/eur/2016/679/article/28/enacted/data.xml',
          redirect(301, 'https://www.legislation.gov.uk/eur/2016/679/article/28/adopted/data.xml'),
        ],
        ['/eur/2016/679/article/28/adopted/data.xml', clml('eur-2016-679-article-28.xml')],
      ),
    );
    await expect(
      up.client.get(
        '/eur/2016/679/article/28/enacted/data.xml',
        'document',
        up.client.budget(4),
        ctx(),
      ),
    ).resolves.toMatchObject({ kind: 'ok', url: '/eur/2016/679/article/28/adopted/data.xml' });
  });

  it('follows at most two hops', async () => {
    const up = createUpstream(
      routes(
        ['/a/data.xml', redirect(307, '/b/data.xml')],
        ['/b/data.xml', redirect(307, '/c/data.xml')],
        ['/c/data.xml', redirect(307, '/d/data.xml')],
      ),
    );
    await expect(
      up.client.get('/a/data.xml', 'document', up.client.budget(4), ctx()),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringMatching(/more than 2 times/),
    });
    expect(up.paths()).toEqual(['/a/data.xml', '/b/data.xml', '/c/data.xml']);
  });

  it('refuses a redirect to another host or without a Location', async () => {
    const up = createUpstream(
      routes(
        ['/a/data.xml', redirect(302, 'https://evil.example/ukpga/2018/12/data.xml')],
        ['/b/data.xml', redirect(307)],
      ),
    );
    for (const path of ['/a/data.xml', '/b/data.xml']) {
      await expect(
        up.client.get(path, 'document', up.client.budget(4), ctx()),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        message: expect.stringMatching(/without a usable Location/),
      });
    }
  });

  it.each([
    'ftp://evil.legislation.gov.uk/ukpga/2018/12/data.xml',
    'https://other.legislation.gov.uk/ukpga/2018/12/data.xml',
    'https://www.legislation.gov.uk:8443/ukpga/2018/12/data.xml',
    'https://www.legislation.gov.uk./ukpga/2018/12/data.xml',
    'javascript:alert(1)',
    'http://',
  ])('refuses a Location naming any other origin, or none: %s', async (location) => {
    const up = createUpstream(routes(['/a/data.xml', redirect(301, location)]));
    await expect(
      up.client.get('/a/data.xml', 'document', up.client.budget(4), ctx()),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringMatching(/without a usable Location/),
    });
    expect(up.paths()).toEqual(['/a/data.xml']);
  });

  it.each([
    'http://www.legislation.gov.uk/ukpga/2018/12/data.xml',
    'https://legislation.gov.uk/ukpga/2018/12/data.xml',
    'HTTPS://WWW.LEGISLATION.GOV.UK:443/ukpga/2018/12/data.xml',
  ])('follows a legislation.gov.uk Location at the https origin: %s', async (location) => {
    const up = createUpstream(
      routes(
        ['/a/data.xml', redirect(301, location)],
        ['/ukpga/2018/12/data.xml', clml('ukpga-2018-12-section-45.xml')],
      ),
    );
    await expect(
      up.client.get('/a/data.xml', 'document', up.client.budget(4), ctx()),
    ).resolves.toMatchObject({ kind: 'ok', url: '/ukpga/2018/12/data.xml' });
    expect(up.requests().map((r) => r.url)).toEqual([
      'https://www.legislation.gov.uk/a/data.xml',
      'https://www.legislation.gov.uk/ukpga/2018/12/data.xml',
    ]);
  });

  it('a feed redirected off its data.feed path is past its last page', async () => {
    const path = '/ukpga/data.feed?title=data%20protection&results-count=20&page=9';
    const up = createUpstream(
      routes([path, redirect(307, '/search?type=ukpga&title=data%20protection')]),
    );
    await expect(up.client.get(path, 'feed', up.client.budget(2), ctx())).resolves.toEqual({
      kind: 'past_end',
      url: path,
    });
    expect(up.paths()).toHaveLength(1);
  });

  it('a feed redirected to another data.feed path is followed', async () => {
    const up = createUpstream(
      routes(
        ['/search/data.feed?text=processor', redirect(301, '/all/data.feed?text=processor')],
        ['/all/data.feed?text=processor', feed('search-text-processor.feed')],
      ),
    );
    await expect(
      up.client.get('/search/data.feed?text=processor', 'feed', up.client.budget(2), ctx()),
    ).resolves.toMatchObject({ kind: 'ok', url: '/all/data.feed?text=processor' });
  });
});

describe('LegislationClient — cache', () => {
  it('serves a fresh hit without a request', async () => {
    const up = createUpstream(routes([S45, clml('ukpga-2018-12-section-45.xml')]));
    await up.client.get(S45, 'document', up.client.budget(4), ctx());
    await up.client.get(S45, 'document', up.client.budget(4), ctx());
    expect(up.paths()).toHaveLength(1);
  });

  it('caps an upstream max-age at one hour', async () => {
    const clock = testClock();
    const up = createUpstream(
      [{ path: S45, respond: clml('ukpga-2018-12-section-45.xml', { maxAge: 604_800 }) }],
      { clock },
    );
    await up.client.get(S45, 'document', up.client.budget(4), ctx());
    clock.t += 3_599_000;
    await up.client.get(S45, 'document', up.client.budget(4), ctx());
    expect(up.paths()).toHaveLength(1);
    clock.t += 2_000;
    await up.client.get(S45, 'document', up.client.budget(4), ctx());
    expect(up.paths()).toHaveLength(2);
  });

  it('caps the Publication Log at five minutes', async () => {
    const clock = testClock();
    const path = '/update/2026-09-24/data.feed';
    const up = createUpstream(
      [{ path, respond: feed('update-2026-09-24.feed', { maxAge: 3600 }) }],
      {
        clock,
      },
    );
    await up.client.get(path, 'feed', up.client.budget(4), ctx());
    clock.t += 299_000;
    await up.client.get(path, 'feed', up.client.budget(4), ctx());
    expect(up.paths()).toHaveLength(1);
    clock.t += 2_000;
    await up.client.get(path, 'feed', up.client.budget(4), ctx());
    expect(up.paths()).toHaveLength(2);
  });

  it('caps a not-found answer at ten minutes', async () => {
    const clock = testClock();
    const up = createUpstream([{ path: S45, respond: notFound() }], { clock });
    await up.client.get(S45, 'document', up.client.budget(4), ctx());
    clock.t += 599_000;
    await up.client.get(S45, 'document', up.client.budget(4), ctx());
    expect(up.paths()).toHaveLength(1);
    clock.t += 2_000;
    await up.client.get(S45, 'document', up.client.budget(4), ctx());
    expect(up.paths()).toHaveLength(2);
  });

  it('does not cache an answer without max-age', async () => {
    const up = createUpstream([
      {
        path: '/id?title=x',
        respond: new Response(null, {
          status: 301,
          headers: { location: '/id/ukpga/2018/12', 'cache-control': 'public, no-transform' },
        }),
      },
    ]);
    await up.client.get('/id?title=x', 'identifier', up.client.budget(4), ctx());
    await up.client.get('/id?title=x', 'identifier', up.client.budget(4), ctx());
    expect(up.paths()).toHaveLength(2);
  });

  it('caches each redirect hop by its own URL', async () => {
    const up = createUpstream(
      routes(
        [
          '/uksi/1985/2081/contents/data.xml',
          redirect(307, '/uksi/1985/2081/contents/made/data.xml'),
        ],
        ['/uksi/1985/2081/contents/made/data.xml', clml('uksi-1985-2081-contents-made.xml')],
      ),
    );
    const path = '/uksi/1985/2081/contents/data.xml';
    await up.client.get(path, 'document', up.client.budget(4), ctx());
    const again = await up.client.get(path, 'document', up.client.budget(4), ctx());
    expect(again).toMatchObject({ kind: 'ok', url: '/uksi/1985/2081/contents/made/data.xml' });
    expect(up.paths()).toHaveLength(2);
  });

  it('revalidates an expired entry with If-Modified-Since and renews it on 304', async () => {
    const clock = testClock();
    const up = createUpstream(
      [
        {
          path: S45,
          once: true,
          respond: clml('ukpga-2018-12-section-45.xml', { lastModified: LAST_MODIFIED }),
        },
        { path: S45, once: true, respond: status(304, { 'cache-control': 'max-age=3600' }) },
      ],
      { clock },
    );
    const first = await up.client.get(S45, 'document', up.client.budget(4), ctx());
    clock.t += 3_601_000;
    const second = await up.client.get(S45, 'document', up.client.budget(4), ctx());
    expect(second).toEqual(first);
    expect(up.requests()[1]?.headers.get('if-modified-since')).toBe(LAST_MODIFIED);
    clock.t += 3_000_000;
    await up.client.get(S45, 'document', up.client.budget(4), ctx());
    expect(up.paths()).toHaveLength(2);
  });

  it('refetches an expired entry without Last-Modified unconditionally', async () => {
    const clock = testClock();
    const up = createUpstream([{ path: S45, respond: clml('ukpga-2018-12-section-45.xml') }], {
      clock,
    });
    await up.client.get(S45, 'document', up.client.budget(4), ctx());
    clock.t += 3_601_000;
    await up.client.get(S45, 'document', up.client.budget(4), ctx());
    expect(up.requests()[1]?.headers.get('if-modified-since')).toBeNull();
  });

  it('serves the expired body when the revalidation is shed by the pacer', async () => {
    const clock = testClock();
    const cache = new ResponseCache({ maxBytes: 64 * 1024 * 1024, now: clock.now });
    const warm = createUpstream(
      [
        {
          path: S45,
          respond: clml('ukpga-2018-12-section-45.xml', { lastModified: LAST_MODIFIED }),
        },
      ],
      { clock, cache },
    );
    const fresh = await warm.client.get(S45, 'document', warm.client.budget(4), ctx());
    clock.t += 3_601_000;
    const shed = createUpstream([], { clock, cache, pacer: await gatedPacer(0) });
    await expect(shed.client.get(S45, 'document', shed.client.budget(4), ctx())).resolves.toEqual(
      fresh,
    );
    expect(shed.paths()).toEqual([]);
    expect(shed.unhandled).toEqual([]);
  });

  it.each([
    [403, {}],
    [429, { 'retry-after': '120' }],
  ] as const)(
    'serves the expired body when revalidation is refused with %i',
    async (code, headers) => {
      const clock = testClock();
      const up = createUpstream(
        [
          {
            path: S45,
            once: true,
            respond: clml('ukpga-2018-12-section-45.xml', { lastModified: LAST_MODIFIED }),
          },
          { path: S45, once: true, respond: status(code, headers) },
        ],
        { clock },
      );
      const fresh = await up.client.get(S45, 'document', up.client.budget(4), ctx());
      clock.t += 3_601_000;
      await expect(up.client.get(S45, 'document', up.client.budget(4), ctx())).resolves.toEqual(
        fresh,
      );
      expect(up.paths()).toHaveLength(2);
    },
  );

  describe('state kept on the entry an answer was served from', () => {
    /** The `ok` answer a `get` returned; fails on any other kind. */
    const okOf = (result: UpstreamResult) => {
      if (result.kind !== 'ok') throw new Error(`expected an ok answer, got ${result.kind}`);
      return result;
    };
    const s45 = () => clml('ukpga-2018-12-section-45.xml', { lastModified: LAST_MODIFIED });
    const kept = { bytes: 10 };

    it('keeps it across a 304 revalidation', async () => {
      const clock = testClock();
      const up = createUpstream(
        [
          { path: S45, once: true, respond: s45() },
          { path: S45, once: true, respond: status(304, { 'cache-control': 'max-age=3600' }) },
        ],
        { clock },
      );
      const first = okOf(await up.client.get(S45, 'document', up.client.budget(4), ctx()));
      up.client.keep(first, kept);
      clock.t += 3_601_000;
      const second = okOf(await up.client.get(S45, 'document', up.client.budget(4), ctx()));
      expect(up.paths()).toHaveLength(2);
      expect(up.client.derived(second)).toBe(kept);
    });

    it.each([
      [403, {}],
      [429, { 'retry-after': '120' }],
    ] as const)('keeps it when the revalidation is refused with %i', async (code, headers) => {
      const clock = testClock();
      const up = createUpstream(
        [
          { path: S45, once: true, respond: s45() },
          { path: S45, once: true, respond: status(code, headers) },
        ],
        { clock },
      );
      const first = okOf(await up.client.get(S45, 'document', up.client.budget(4), ctx()));
      up.client.keep(first, kept);
      clock.t += 3_601_000;
      const second = okOf(await up.client.get(S45, 'document', up.client.budget(4), ctx()));
      expect(up.paths()).toHaveLength(2);
      expect(up.client.derived(second)).toBe(kept);
    });

    it('keeps it when the revalidation is shed by the pacer', async () => {
      const clock = testClock();
      const cache = new ResponseCache({ maxBytes: 64 * 1024 * 1024, now: clock.now });
      const warm = createUpstream(routes([S45, s45()]), { clock, cache });
      const first = okOf(await warm.client.get(S45, 'document', warm.client.budget(4), ctx()));
      warm.client.keep(first, kept);
      clock.t += 3_601_000;
      const shed = createUpstream([], { clock, cache, pacer: await gatedPacer(0) });
      const second = okOf(await shed.client.get(S45, 'document', shed.client.budget(4), ctx()));
      expect(shed.paths()).toEqual([]);
      expect(shed.client.derived(second)).toBe(kept);
    });

    it.each([
      ['a changed body', () => ok('<Legislation>changed</Legislation>')],
      ['the same body', () => s45()],
    ])('drops it when the refetch stores a 200 with %s', async (_, refetched) => {
      const clock = testClock();
      const up = createUpstream(
        [
          { path: S45, once: true, respond: s45() },
          { path: S45, once: true, respond: refetched() },
        ],
        { clock },
      );
      const first = okOf(await up.client.get(S45, 'document', up.client.budget(4), ctx()));
      up.client.keep(first, kept);
      expect(up.client.derived(first)).toBe(kept);
      clock.t += 3_601_000;
      const second = okOf(await up.client.get(S45, 'document', up.client.budget(4), ctx()));
      expect(up.paths()).toHaveLength(2);
      expect(up.client.derived(second)).toBeUndefined();
      expect(up.client.derived(first)).toBeUndefined();
    });

    it('keeps it on the entry of the URL a redirect led to', async () => {
      const CONTENTS = '/uksi/1985/2081/contents/data.xml';
      const MADE = '/uksi/1985/2081/contents/made/data.xml';
      const up = createUpstream(
        routes([CONTENTS, redirect(307, MADE)], [MADE, clml('uksi-1985-2081-contents-made.xml')]),
      );
      const first = okOf(await up.client.get(CONTENTS, 'document', up.client.budget(4), ctx()));
      expect(first.url).toBe(MADE);
      up.client.keep(first, kept);
      const again = okOf(await up.client.get(CONTENTS, 'document', up.client.budget(4), ctx()));
      expect(up.client.derived(again)).toBe(kept);
      expect(up.paths()).toEqual([CONTENTS, MADE]);
    });

    it('keeps nothing for an answer the cache did not store', async () => {
      const up = createUpstream(
        routes([S45, clml('ukpga-2018-12-section-45.xml', { maxAge: null })]),
      );
      const first = okOf(await up.client.get(S45, 'document', up.client.budget(4), ctx()));
      up.client.keep(first, kept);
      expect(up.client.derived(first)).toBeUndefined();
    });
  });

  it('does not serve an expired not-found answer when its refetch is shed', async () => {
    const clock = testClock();
    const cache = new ResponseCache({ maxBytes: 1024 * 1024, now: clock.now });
    const warm = createUpstream([{ path: S45, respond: notFound() }], { clock, cache });
    await warm.client.get(S45, 'document', warm.client.budget(4), ctx());
    clock.t += 601_000;
    const shed = createUpstream([], { clock, cache, pacer: await gatedPacer(0) });
    await expect(
      shed.client.get(S45, 'document', shed.client.budget(4), ctx()),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'pacer_shed' },
    });
  });

  describe('expired entries served, as the call budget records them (Design Decision 38)', () => {
    /** When the section 45 entry, fetched at the test clock's start with a 3,600 s max-age, expired. */
    const EXPIRED_AT = Date.parse('2026-09-26T13:00:00Z');
    const S46 = '/ukpga/2018/12/section/46/data.xml';
    const s45 = () => clml('ukpga-2018-12-section-45.xml', { lastModified: LAST_MODIFIED });

    /** A shared cache holding section 45 fetched at the clock's start, then the clock moved past its expiry. */
    async function expiredS45() {
      const clock = testClock();
      const cache = new ResponseCache({ maxBytes: 64 * 1024 * 1024, now: clock.now });
      const warm = createUpstream(routes([S45, s45()]), { clock, cache });
      const fresh = await warm.client.get(S45, 'document', warm.client.budget(4), ctx());
      clock.t += 3_601_000;
      return { cache, clock, fresh };
    }

    /** A response that never arrives; it fails only when its request is aborted. */
    const hang = (request: Request) =>
      new Promise<Response>((_resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason), {
          once: true,
        });
      });

    it.each([
      [403, {}],
      [429, { 'retry-after': '120' }],
    ] as const)(
      'a %i revalidation records the path, its expiry and the status',
      async (code, headers) => {
        const { cache, clock, fresh } = await expiredS45();
        const up = createUpstream(routes([S45, status(code, headers)]), { clock, cache });
        const budget = up.client.budget(4);
        await expect(up.client.get(S45, 'document', budget, ctx())).resolves.toEqual(fresh);
        expect(budget.staleServes).toEqual([
          { path: S45, expiredAt: EXPIRED_AT, failure: { kind: 'refused', status: code } },
        ]);
        expect(up.paths()).toEqual([S45]);
      },
    );

    it('a shed revalidation records the path, its expiry and the shed, sending nothing', async () => {
      const { cache, clock, fresh } = await expiredS45();
      const up = createUpstream([], { clock, cache, pacer: await gatedPacer(0) });
      const budget = up.client.budget(4);
      await expect(up.client.get(S45, 'document', budget, ctx())).resolves.toEqual(fresh);
      expect(budget.staleServes).toEqual([
        { path: S45, expiredAt: EXPIRED_AT, failure: { kind: 'shed' } },
      ]);
      expect(up.paths()).toEqual([]);
    });

    it.each([
      ['a fresh hit', 0, undefined],
      ['a 304 renewal', 3_601_000, () => status(304, { 'cache-control': 'max-age=3600' })],
      ['a 200 refetch', 3_601_000, s45],
    ] as const)('%s records nothing', async (_name, elapsed, answer) => {
      const clock = testClock();
      const cache = new ResponseCache({ maxBytes: 64 * 1024 * 1024, now: clock.now });
      const warm = createUpstream(routes([S45, s45()]), { clock, cache });
      const fresh = await warm.client.get(S45, 'document', warm.client.budget(4), ctx());
      clock.t += elapsed;
      const up = createUpstream(answer ? routes([S45, answer()]) : [], { clock, cache });
      const budget = up.client.budget(4);
      await expect(up.client.get(S45, 'document', budget, ctx())).resolves.toEqual(fresh);
      expect(budget.staleServes).toEqual([]);
      expect(up.paths()).toEqual(answer ? [S45] : []);
    });

    it.each([
      ['an HTTP 500', () => status(500), JsonRpcErrorCode.ServiceUnavailable, 2],
      ['a timeout', hang, JsonRpcErrorCode.Timeout, 2],
      [
        'a network error',
        () => {
          throw new TypeError('fetch failed');
        },
        JsonRpcErrorCode.ServiceUnavailable,
        2,
      ],
    ] as const)(
      'a revalidation failing with %s fails the call: the expired entry is not served',
      async (_name, answer, code, attempts) => {
        const { cache, clock } = await expiredS45();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const up = createUpstream(routes([S45, answer as never]), { clock, cache });
        const budget = up.client.budget(4);
        const pending = up.client.get(S45, 'document', budget, ctx()).catch((e) => e);
        await vi.advanceTimersByTimeAsync(50_000);
        await expect(pending).resolves.toMatchObject({ code });
        expect(up.paths()).toHaveLength(attempts);
        expect(budget.staleServes).toEqual([]);
      },
    );

    it('records a path once however often the call is served it', async () => {
      const { cache, clock } = await expiredS45();
      const up = createUpstream([], { clock, cache, pacer: await gatedPacer(0) });
      const budget = up.client.budget(4);
      await up.client.get(S45, 'document', budget, ctx());
      await up.client.get(S45, 'document', budget, ctx());
      expect(budget.staleServes).toEqual([
        { path: S45, expiredAt: EXPIRED_AT, failure: { kind: 'shed' } },
      ]);
    });

    it('a side budget records into the call it is drawn from, with its own request count and deadline', async () => {
      const { cache, clock } = await expiredS45();
      const up = createUpstream(routes([S45, status(429)]), { clock, cache });
      const budget = up.client.budget(4);
      const side = budget.side(1, 10_000);
      await up.client.get(S45, 'document', side, ctx());
      const recorded = [
        { path: S45, expiredAt: EXPIRED_AT, failure: { kind: 'refused', status: 429 } },
      ];
      expect(budget.staleServes).toEqual(recorded);
      expect(side.staleServes).toEqual(recorded);
      expect(side.canStart()).toBe(false);
      expect(budget.canStart()).toBe(true);
      expect(side.remainingMs()).toBe(10_000);
    });

    it('records on the budget of the call it served alone, concurrent calls on one shared cache included', async () => {
      const { cache, clock } = await expiredS45();
      const up = createUpstream(
        routes([S45, () => status(429)], [S46, clml('ukpga-2018-12-section-45.xml')]),
        { clock, cache },
      );
      const [a, b, c] = [up.client.budget(4), up.client.budget(4), up.client.budget(4)];
      await Promise.all([
        up.client.get(S45, 'document', a, ctx()),
        up.client.get(S45, 'document', b, ctx()),
        up.client.get(S46, 'document', c, ctx()),
      ]);
      const recorded = [
        { path: S45, expiredAt: EXPIRED_AT, failure: { kind: 'refused', status: 429 } },
      ];
      expect(a.staleServes).toEqual(recorded);
      expect(b.staleServes).toEqual(recorded);
      expect(c.staleServes).toEqual([]);
      // Each call revalidated on its own: no load is shared between concurrent calls.
      expect(up.paths().filter((p) => p === S45)).toHaveLength(2);
      // Serving leaves the entry expired, so a later call revalidates again and records afresh.
      const d = up.client.budget(4);
      await up.client.get(S45, 'document', d, ctx());
      expect(d.staleServes).toEqual(recorded);
    });

    it('does not serve the expired entry to a caller that cancelled while its refusal came back', async () => {
      const { cache, clock } = await expiredS45();
      const controller = new AbortController();
      const inner = openPacer();
      /** The caller cancels after its request was refused, before the client decides what to serve. */
      const cancelling: Pacer = {
        get cooldown() {
          return inner.cooldown;
        },
        run<T>(task: (signal: AbortSignal) => Promise<T>, options?: PacerRunOptions): Promise<T> {
          return inner.run(task, options).catch((error: unknown) => {
            controller.abort();
            throw error;
          });
        },
        dispose: () => inner.dispose(),
        [Symbol.dispose]: () => inner.dispose(),
      };
      const up = createUpstream(routes([S45, () => status(429)]), {
        clock,
        cache,
        pacer: cancelling,
      });
      const budget = up.client.budget(4);
      await expect(
        up.client.get(S45, 'document', budget, createMockContext({ signal: controller.signal })),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'upstream_refused' },
      });
      expect(budget.staleServes).toEqual([]);
      // Another caller on the same expired entry is still served it, on its own budget.
      const other = createUpstream(routes([S45, () => status(429)]), { clock, cache });
      const otherBudget = other.client.budget(4);
      await expect(other.client.get(S45, 'document', otherBudget, ctx())).resolves.toMatchObject({
        kind: 'ok',
      });
      expect(otherBudget.staleServes).toHaveLength(1);
    });

    it('fails a caller that cancels while its revalidation is in flight, serving nothing', async () => {
      const { cache, clock } = await expiredS45();
      let asked: () => void = () => undefined;
      const sent = new Promise<void>((resolve) => {
        asked = resolve;
      });
      const up = createUpstream(
        routes([
          S45,
          (request) => {
            asked();
            return hang(request);
          },
        ]),
        { clock, cache },
      );
      const controller = new AbortController();
      const budget = up.client.budget(4);
      const pending = up.client
        .get(S45, 'document', budget, createMockContext({ signal: controller.signal }))
        .catch((e) => e);
      await sent;
      controller.abort();
      expect((await pending).name).toBe('AbortError');
      expect(budget.staleServes).toEqual([]);
    });
  });
});

describe('LegislationClient — refusals, retries, budget', () => {
  it('maps a 403 to upstream_refused with a five-minute retryAfter, without retrying', async () => {
    const up = createUpstream(routes([S45, status(403)]));
    const error = await up.client.get(S45, 'document', up.client.budget(4), ctx()).catch((e) => e);
    expect(error).toBeInstanceOf(McpError);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'upstream_refused', retryAfter: 300, status: 403 },
    });
    expect(up.paths()).toHaveLength(1);
  });

  it('maps a 429 to upstream_refused honouring Retry-After', async () => {
    const up = createUpstream(routes([S45, status(429, { 'retry-after': '120' })]));
    await expect(up.client.get(S45, 'document', up.client.budget(4), ctx())).rejects.toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'upstream_refused', retryAfter: 120, status: 429 },
    });
    const noHeader = createUpstream(routes([S45, status(429)]));
    await expect(
      noHeader.client.get(S45, 'document', noHeader.client.budget(4), ctx()),
    ).rejects.toMatchObject({ data: { retryAfter: 300 } });
  });

  it.each([
    ['99999999', 3_600],
    ['3600', 3_600],
    ['0', 60],
    ['30', 60],
    ['-5', 300],
    ['1.5', 300],
    ['Wed, 21 Oct 2026 07:28:00 GMT', 300],
  ])('clamps a 429 Retry-After of %s to %i seconds', async (header, retryAfter) => {
    const up = createUpstream(routes([S45, status(429, { 'retry-after': header })]));
    await expect(up.client.get(S45, 'document', up.client.budget(4), ctx())).rejects.toMatchObject({
      data: { reason: 'upstream_refused', retryAfter },
    });
  });

  it.each([403, 429])(
    'a %i closes the shared pacer gate for the next request (mapped inside the paced task)',
    async (code) => {
      const pacer = createPacer({
        name: 'test-cooldown',
        cooldown: { baseMs: 60_000, maxMs: 300_000 },
      });
      const up = createUpstream(
        routes(
          [S45, status(code)],
          ['/ukpga/2018/12/section/46/data.xml', clml('ukpga-2018-12-section-45.xml')],
        ),
        { pacer },
      );
      await expect(
        up.client.get(S45, 'document', up.client.budget(4), ctx()),
      ).rejects.toMatchObject({
        data: { reason: 'upstream_refused' },
      });
      await expect(
        up.client.get('/ukpga/2018/12/section/46/data.xml', 'document', up.client.budget(4), ctx()),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'pacer_shed', retryAfter: expect.any(Number) },
      });
      expect(up.paths()).toEqual([S45]);
    },
  );

  it('sheds a request that cannot start within the call deadline as pacer_shed', async () => {
    const up = createUpstream(routes([S45, clml('ukpga-2018-12-section-45.xml')]), {
      pacer: await gatedPacer(0),
    });
    const error = await up.client.get(S45, 'document', up.client.budget(4), ctx()).catch((e) => e);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'pacer_shed', retryAfter: expect.any(Number) },
    });
    expect(error.data.retryAfter).toBeGreaterThan(0);
    expect(isCannotStart(error)).toBe(true);
    expect(up.paths()).toEqual([]);
    expect(up.unhandled).toEqual([]);
  });

  it('retries a 5xx once and succeeds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const up = createUpstream([
      { path: S45, once: true, respond: status(500) },
      { path: S45, respond: clml('ukpga-2018-12-section-45.xml') },
    ]);
    const pending = up.client.get(S45, 'document', up.client.budget(4), ctx());
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(pending).resolves.toMatchObject({ kind: 'ok' });
    expect(up.paths()).toHaveLength(2);
  });

  it('gives up after one retry with ServiceUnavailable', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const up = createUpstream([{ path: S45, respond: status(503) }]);
    const pending = up.client.get(S45, 'document', up.client.budget(4), ctx()).catch((e) => e);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(pending).resolves.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: expect.objectContaining({ status: 503 }),
    });
    expect(up.paths()).toHaveLength(2);
  });

  it('maps a network failure to ServiceUnavailable', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const up = createUpstream([
      {
        path: S45,
        respond: () => {
          throw new TypeError('fetch failed');
        },
      },
    ]);
    const pending = up.client.get(S45, 'document', up.client.budget(4), ctx()).catch((e) => e);
    await vi.advanceTimersByTimeAsync(3_000);
    const error = await pending;
    expect(error).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
    expect(error.message).toMatch(/Network error reaching legislation\.gov\.uk/);
  });

  it('does not retry when the budget has no request left', async () => {
    const up = createUpstream([{ path: S45, respond: status(500) }]);
    await expect(up.client.get(S45, 'document', up.client.budget(1), ctx())).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
    });
    expect(up.paths()).toHaveLength(1);
  });

  it('fails an unexpected status outside the accept-list without retrying', async () => {
    const up = createUpstream([{ path: S45, respond: status(410) }]);
    await expect(up.client.get(S45, 'document', up.client.budget(4), ctx())).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { status: 410 },
    });
    expect(up.paths()).toHaveLength(1);
  });

  it('times out one attempt after 30 s, retries once, and fails within the call deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const up = createUpstream([
      {
        path: S45,
        respond: (request) =>
          new Promise<Response>((_resolve, reject) => {
            request.signal.addEventListener('abort', () => reject(request.signal.reason));
          }),
      },
    ]);
    const pending = up.client.get(S45, 'document', up.client.budget(4), ctx()).catch((e) => e);
    await vi.advanceTimersByTimeAsync(50_000);
    await expect(pending).resolves.toMatchObject({ code: JsonRpcErrorCode.Timeout });
    expect(up.paths()).toHaveLength(2);
  });

  it('refuses a request once the budget is spent', async () => {
    const up = createUpstream(
      routes([S45, clml('ukpga-2018-12-section-45.xml')], ['/x/data.xml', notFound()]),
    );
    const budget = up.client.budget(1);
    await up.client.get('/x/data.xml', 'document', budget, ctx());
    const error = await up.client.get(S45, 'document', budget, ctx()).catch((e) => e);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'request_budget_spent' },
    });
    expect(isCannotStart(error)).toBe(true);
  });

  it('counts a redirect hop against the budget', async () => {
    const up = createUpstream(
      routes([
        '/uksi/1985/2081/contents/data.xml',
        redirect(307, '/uksi/1985/2081/contents/made/data.xml'),
      ]),
    );
    await expect(
      up.client.get('/uksi/1985/2081/contents/data.xml', 'document', up.client.budget(1), ctx()),
    ).rejects.toMatchObject({ data: { reason: 'request_budget_spent' } });
  });

  it('refuses a request once the call deadline has passed', async () => {
    const clock = testClock();
    const up = createUpstream(routes([S45, clml('ukpga-2018-12-section-45.xml')]), { clock });
    const budget = up.client.budget(4);
    clock.t += 45_001;
    await expect(up.client.get(S45, 'document', budget, ctx())).rejects.toMatchObject({
      data: { reason: 'request_budget_spent' },
    });
    expect(budget.remainingMs()).toBe(0);
  });

  it('times out a request that outlasts the call deadline', async () => {
    const up = createUpstream([
      {
        path: S45,
        respond: (request) =>
          new Promise<Response>((_resolve, reject) => {
            request.signal.addEventListener('abort', () => reject(request.signal.reason));
          }),
      },
    ]);
    await expect(
      up.client.get(S45, 'document', up.client.budget(1, 150), ctx()),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.Timeout });
  });
});

describe('LegislationClient — response size cap', () => {
  const OVER_CAP = {
    code: JsonRpcErrorCode.ServiceUnavailable,
    message: `legislation.gov.uk returned more than 24 MB for ${S45}; the response was refused before parsing.`,
    data: { retryable: false },
  };

  function streamed(total: number, headers: Record<string, string> = {}) {
    const body = streamedBody(total);
    const up = createUpstream([
      {
        path: S45,
        respond: () =>
          new Response(body.stream, {
            status: 200,
            headers: { 'content-type': 'application/xml;charset=utf-8', ...headers },
          }),
      },
    ]);
    return { body, up };
  }

  it('refuses a body one byte over the cap, cancelling the stream, without a retry', async () => {
    const { body, up } = streamed(MAX_BODY_BYTES + 1);
    await expect(up.client.get(S45, 'document', up.client.budget(4), ctx())).rejects.toMatchObject(
      OVER_CAP,
    );
    expect(body.state.cancelled).toBe(true);
    expect(up.paths()).toEqual([S45]);
  });

  it('refuses a body whose Content-Length is over the cap before reading any of it', async () => {
    const { body, up } = streamed(MAX_BODY_BYTES + 1, {
      'content-length': String(MAX_BODY_BYTES + 1),
    });
    await expect(up.client.get(S45, 'document', up.client.budget(4), ctx())).rejects.toMatchObject(
      OVER_CAP,
    );
    expect(body.state).toEqual({ cancelled: true, pulled: 0 });
  });

  it('reads a body of exactly the cap', async () => {
    const { body, up } = streamed(MAX_BODY_BYTES);
    const result = await up.client.get(S45, 'document', up.client.budget(4), ctx());
    expect(result.kind === 'ok' && result.body.length).toBe(MAX_BODY_BYTES);
    expect(body.state.cancelled).toBe(false);
  });
});

describe('isCannotStart', () => {
  it('is true only for a request that never started', () => {
    expect(isCannotStart(rateLimited('shed', { reason: 'pacer_shed' }))).toBe(true);
    expect(isCannotStart(rateLimited('x', { reason: 'upstream_refused' }))).toBe(false);
    expect(
      isCannotStart(
        new McpError(JsonRpcErrorCode.Timeout, 'x', { reason: 'retry_deadline_exceeded' }),
      ),
    ).toBe(true);
    expect(isCannotStart(new Error('pacer_shed'))).toBe(false);
    expect(isCannotStart(new McpError(JsonRpcErrorCode.ServiceUnavailable, 'x'))).toBe(false);
  });
});
