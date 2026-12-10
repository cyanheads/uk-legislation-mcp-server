/**
 * @fileoverview Tests for the service seams the tools do not reach directly:
 * the init/accessor singleton, the injected clock, and each method's request
 * budget (a redirect chain that outruns it fails as a spent budget, not a
 * rate limit; a provision or item read's check of the item's unapplied changes
 * feed runs on a budget of its own, and its cache entry serves
 * uklaw_get_amendments).
 * @module tests/services/legislation/legislation-service.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it, vi } from 'vitest';
import { getDocumentTool } from '@/mcp-server/tools/definitions/get-document.tool.js';
import { searchLegislationTool } from '@/mcp-server/tools/definitions/search-legislation.tool.js';
import { parseItemInput } from '@/services/legislation/provision-path.js';
import type { ItemPath } from '@/services/legislation/types.js';
import {
  clml,
  createUpstream,
  feed,
  notFound,
  redirect,
  routes,
  testClock,
} from '../../helpers/upstream.js';

describe('service accessor', () => {
  it('throws until a service is registered, then returns it', async () => {
    vi.resetModules();
    const mod = await import('@/services/legislation/legislation-service.js');
    expect(() => mod.getLegislationService()).toThrow(/not initialized/);
    const up = createUpstream([], { register: false });
    mod.initLegislationService(up.service);
    expect(mod.getLegislationService()).toBe(up.service);
  });
});

describe('LegislationService', () => {
  it.each([
    ['2026-09-26T23:30:00Z', '2026-09-27'],
    ['2026-01-15T23:30:00Z', '2026-01-15'],
  ])('reports today as the UK date from the injected clock (%s → %s)', (now, date) => {
    const up = createUpstream([], { clock: testClock(now), register: false });
    expect(up.service.today()).toBe(date);
  });

  it('spends at most two requests on a search, redirect hops included', async () => {
    const up = createUpstream(
      routes(
        ['/all/data.feed?results-count=20', redirect(301, '/all/data.feed?results-count=20&x=1')],
        [
          '/all/data.feed?results-count=20&x=1',
          redirect(301, '/all/data.feed?results-count=20&x=2'),
        ],
        ['/all/data.feed?results-count=20&x=2', feed('search-zero-hits.feed')],
      ),
      { register: false },
    );
    const ctx = createMockContext({ errors: searchLegislationTool.errors });
    await expect(
      up.service.search({ types: ['all'], extentMatch: 'applicable', limit: 20, page: 1 }, ctx),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'request_budget_spent' },
    });
    expect(up.paths()).toHaveLength(2);
  });
});

describe('a provision read’s item check', () => {
  const S29 = (version: string) => `/ukpga/2006/46/section/29/${version}/data.xml`;
  const FEED = '/changes/unapplied/affected/ukpga/2006/46/data.feed?results-count=500';
  const query = (version: string) => ({
    item: parseItemInput('ukpga/2006/46')?.item as ItemPath,
    provision: 'section/29',
    version,
    language: 'en' as const,
    outlineOffset: 0,
  });
  const ctx = () => createMockContext({ errors: getDocumentTool.errors });

  it('adds no request to a provision read that finds no provision', async () => {
    const up = createUpstream(
      routes(
        [S29('2010-01-01'), notFound()],
        ['/id/ukpga/2006/46', redirect(303, '/ukpga/2006/46/contents')],
      ),
      { register: false },
    );
    await expect(up.service.getDocument(query('2010-01-01'), ctx())).resolves.toEqual({
      kind: 'not_found',
      which: 'provision',
      checkRan: true,
    });
    expect(up.paths()).toEqual([S29('2010-01-01'), '/id/ukpga/2006/46']);
    expect(up.unhandled).toEqual([]);
  });

  it('checks the feed on its own budget after a redirected dated read of original text spends all four of the read’s', async () => {
    const up = createUpstream(
      routes(
        [S29('2010-01-01'), redirect(307, S29('2010-01-02'))],
        [S29('2010-01-02'), notFound()],
        ['/id/ukpga/2006/46', redirect(303, '/ukpga/2006/46/contents/enacted')],
        [S29('enacted'), clml('ukpga-2006-46-section-29.xml')],
        [FEED, feed('changes-unapplied-affected-ukpga-2006-46.feed')],
      ),
      { register: false },
    );
    const outcome = await up.service.getDocument(query('2010-01-01'), ctx());
    expect(up.paths()).toEqual([
      S29('2010-01-01'),
      S29('2010-01-02'),
      '/id/ukpga/2006/46',
      S29('enacted'),
      FEED,
    ]);
    if (outcome.kind !== 'found') throw new Error(`expected a document, got ${outcome.kind}`);
    expect(outcome.output.unapplied_effects?.[0]?.affected.provisions_label).toBe('Pt. 3 Ch. 3');
    expect(outcome.notices.join(' ')).not.toContain('were not checked');
  });
});

describe('an item read’s check of the item’s unapplied changes feed', () => {
  const ctx = () => createMockContext({ errors: getDocumentTool.errors });
  const itemQuery = (item: string, version = 'current') => ({
    item: parseItemInput(item)?.item as ItemPath,
    version,
    language: 'en' as const,
    outlineOffset: 0,
  });

  it('checks the feed on its own budget after a dated read of a whole original-only item spends all four of the read’s', async () => {
    /** S.I. 2024/1337 (W.), whose documents carry no unapplied effect. */
    const FEED = '/changes/unapplied/affected/wsi/2024/1337/data.feed?results-count=500';
    const up = createUpstream(
      routes(
        ['/wsi/2024/1337/contents/2025-06-01/data.xml', notFound()],
        ['/id/wsi/2024/1337', redirect(303, '/wsi/2024/1337/contents/made')],
        ['/wsi/2024/1337/contents/made/data.xml', clml('wsi-2024-1337-contents-made.xml')],
        ['/wsi/2024/1337/made/data.xml', clml('wsi-2024-1337-made.xml')],
        [FEED, feed('changes-empty.feed')],
      ),
      { register: false },
    );
    const outcome = await up.service.getDocument(itemQuery('wsi/2024/1337', '2025-06-01'), ctx());
    expect(up.paths()).toEqual([
      '/wsi/2024/1337/contents/2025-06-01/data.xml',
      '/id/wsi/2024/1337',
      '/wsi/2024/1337/contents/made/data.xml',
      '/wsi/2024/1337/made/data.xml',
      FEED,
    ]);
    if (outcome.kind !== 'found') throw new Error(`expected a document, got ${outcome.kind}`);
    expect(outcome.output.kind).toBe('full');
    expect(outcome.notices.join(' ')).not.toContain('not checked');
  });

  it('answers a later uklaw_get_amendments call for the feed’s first 500 effects from the entry the item read cached', async () => {
    const AFA = 'ukpga/Eliz2/3-4/19';
    const FEED = '/changes/unapplied/affected/ukpga/1955/19/data.feed?results-count=500';
    const up = createUpstream(
      routes(
        [`/${AFA}/contents/data.xml`, clml('ukpga-Eliz2-3-4-19-contents.xml')],
        [FEED, feed('changes-unapplied-affected-ukpga-1955-19.feed')],
      ),
      { register: false },
    );
    const read = await up.service.getDocument(itemQuery(AFA), ctx());
    if (read.kind !== 'found') throw new Error(`expected a document, got ${read.kind}`);
    expect(read.output.editorial.outstanding_effects).toBe(2);
    const listed = await up.service.getAmendments(
      {
        item: parseItemInput('ukpga/1955/19')?.item as ItemPath,
        direction: 'affected',
        status: 'unapplied',
        limit: 500,
        position: { page: 1, offset: 0 },
      },
      ctx(),
    );
    expect(up.paths()).toEqual([`/${AFA}/contents/data.xml`, FEED]);
    expect(listed.total).toBe(67);
    expect(listed.effects.filter((e) => e.outstanding)).toHaveLength(2);
  });
});
