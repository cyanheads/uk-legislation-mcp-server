/**
 * @fileoverview Tests for uklaw_get_amendments over recorded changes feeds:
 * the path-segment filters (status, direction, counterpart, partial item),
 * cursor paging to the final page, the bounded provision scan (segment-boundary
 * matching, in-page offset cursors resumed from the cache, three-page stop,
 * degraded answers when a later page cannot start), standalone provisions
 * (schedules and annexes matched as their members; body, attachments and an EU
 * introduction refused, each refusal's named read followed to a path it
 * lists and back), a provision
 * given in both item and provision, every declared error reason, blank inputs,
 * and both result surfaces through the enrichment parse.
 * @module tests/mcp-server/tools/definitions/get-amendments.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import MarkdownIt from 'markdown-it';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStrictLimits } from '@/mcp-server/tools/definitions/_schemas.js';
import { getAmendmentsTool } from '@/mcp-server/tools/definitions/get-amendments.tool.js';
import { getDocumentTool } from '@/mcp-server/tools/definitions/get-document.tool.js';
import { ATTRIBUTION_LINES } from '@/services/legislation/reference-data.js';
import { ResponseCache } from '@/services/legislation/response-cache.js';
import {
  clml,
  contentText,
  createUpstream,
  errorOf,
  feed,
  fixture,
  forgeCursor,
  gatedPacer,
  ok,
  type Route,
  routes,
  status,
  testClock,
  thrown,
} from '../../../helpers/upstream.js';

type AmendmentsInput = z.input<typeof getAmendmentsTool.input>;

const clamped = vi.hoisted(() => ({ add: vi.fn() }));

// `createCounter` is wrapped so the clamp counter's increments can be read; nothing else is replaced.
vi.mock('@cyanheads/mcp-ts-core/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@cyanheads/mcp-ts-core/utils')>();
  return { ...actual, createCounter: () => ({ add: clamped.add }) };
});

async function amendments(input: AmendmentsInput) {
  const ctx = createMockContext({ errors: getAmendmentsTool.errors });
  const output = await getAmendmentsTool.handler(getAmendmentsTool.input.parse(input), ctx);
  return { output, enrichment: getEnrichment(ctx) };
}

function failure(input: AmendmentsInput) {
  const ctx = createMockContext({ errors: getAmendmentsTool.errors });
  return thrown(() => getAmendmentsTool.handler(getAmendmentsTool.input.parse(input), ctx));
}

/**
 * The summary paragraph under the heading (Query, count and Scan lines) from a
 * CommonMark parse: one entry per source line, its bold label and its plain text.
 */
function summaryLines(text: string): { label: string; line: string }[] {
  const tokens = new MarkdownIt('commonmark').parse(text, {});
  const paragraph = tokens.findIndex((t) => t.type === 'paragraph_open');
  const lines = [{ label: '', line: '' }];
  let strong = false;
  for (const child of tokens[paragraph + 1]?.children ?? []) {
    const current = lines.at(-1) as { label: string; line: string };
    if (child.type === 'softbreak') lines.push({ label: '', line: '' });
    else if (child.type === 'strong_open' || child.type === 'strong_close') strong = !strong;
    else {
      if (strong) current.label += child.content;
      current.line += child.content;
    }
  }
  return lines;
}

const AFFECTED = '/changes/affected/ukpga/2018/12/data.feed?results-count=3';
const SCAN = '/changes/unapplied/affected/ukpga/2018/12/data.feed?results-count=500';
const scanRoutes = (): Route[] =>
  routes(
    [SCAN, feed('changes-unapplied-scan-page-1.feed')],
    [`${SCAN}&page=2`, feed('changes-unapplied-scan-page-2.feed')],
    [`${SCAN}&page=3`, feed('changes-unapplied-scan-page-3.feed')],
    [`${SCAN}&page=4`, feed('changes-unapplied-scan-page-4.feed')],
  );
const PAGED = '/changes/unapplied/affected/ukpga/2018/12/data.feed?results-count=20';
/** next_cursor 0.2.1 minted for the first page of `ukpga/2018/12` unapplied at limit 20. */
const CURSOR_0_2_1 = 'eyJrIjoiOGRmZjgwMjciLCJwIjoyfQ';

describe('listing effects', () => {
  it('pages effects made by Church Instruments on both surfaces', async () => {
    const path = '/changes/affecting/ukci/data.feed?results-count=1';
    // The recorded feed uses a fixture ID in all three references to the same effect.
    const up = createUpstream(routes([path, feed('changes-affecting-ukci.feed')]));
    const result = await runToolContract(getAmendmentsTool, {
      item: 'ukci',
      direction: 'affecting',
      limit: 1,
    });
    expect(up.paths()).toEqual([path]);
    expect(result.structuredContent).toMatchObject({
      total: 1200,
      effects: [{ affecting: { item: 'ukci/2006/2' } }],
      next_cursor: expect.any(String),
    });
    expect(contentText(result)).toContain('ukci/2006/2');
  });

  it.each([
    [{ item: 'ukmo', direction: 'affecting' }, '/changes/affecting/ukmo'],
    [
      { item: 'ukpga/1968/60', counterpart: 'ukci/2016/1' },
      '/changes/affected/ukpga/1968/60/affecting/ukci/2016/1',
    ],
    [
      { item: 'ukmo/2026/2', direction: 'affecting', counterpart: 'ukpga/1968/60' },
      '/changes/affected/ukpga/1968/60/affecting/ukmo/2026/2',
    ],
  ] as [AmendmentsInput, string][])('keeps a valid empty feed for %j', async (input, prefix) => {
    const path = `${prefix}/data.feed?results-count=20`;
    const up = createUpstream(routes([path, feed('changes-empty.feed')]));
    const result = await runToolContract(getAmendmentsTool, input);
    expect(up.paths()).toEqual([path]);
    expect(result.structuredContent).toMatchObject({ total: 0, effects: [] });
    expect(contentText(result)).toContain('No effects matched.');
  });

  it('lists one page of effects with total, has_more and a cursor', async () => {
    const up = createUpstream(routes([AFFECTED, feed('changes-affected-ukpga-2018-12.feed')]));
    const { output, enrichment } = await amendments({ item: 'ukpga/2018/12', limit: 3 });
    expect(up.paths()).toEqual([AFFECTED]);
    expect(output).toMatchObject({
      query: { item: 'ukpga/2018/12', direction: 'affected', status: 'all' },
      total: 2271,
      has_more: true,
      next_cursor: expect.any(String),
      attribution: [ATTRIBUTION_LINES.ogl],
    });
    expect(output.effects).toHaveLength(3);
    expect(output.effects[0]).toMatchObject({
      type: 'word substituted',
      outstanding: true,
      extent: 'same as affected',
    });
    expect(output).not.toHaveProperty('scan');
    expect(enrichment).toMatchObject({ truncated: true, shown: 3, cap: 3 });
  });

  it('asks for 20 effects per page when limit is omitted, and caps at 20, on both surfaces', async () => {
    expect(getAmendmentsTool.input.parse({ item: 'ukpga/2018/12' }).limit).toBe(20);
    const path = '/changes/affected/ukpga/2018/12/data.feed?results-count=20';
    const up = createUpstream(routes([path, feed('changes-affected-ukpga-2018-12.feed')]));
    const result = await runToolContract(getAmendmentsTool, { item: 'ukpga/2018/12' });
    expect(up.paths()).toEqual([path]);
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured).toMatchObject({ has_more: true, truncated: true, cap: 20 });
    const text = contentText(result);
    expect(text).toContain('**cap:** 20');
    expect(text).toContain(`next_cursor: \`${structured.next_cursor as string}\``);
  });

  it('follows next_cursor page by page to the final page, which carries no cursor', async () => {
    const up = createUpstream(
      routes(
        [PAGED, feed('changes-unapplied-scan-page-1.feed')],
        [`${PAGED}&page=2`, feed('changes-unapplied-scan-page-2.feed')],
        [`${PAGED}&page=3`, feed('changes-unapplied-scan-page-3.feed')],
        [`${PAGED}&page=4`, feed('changes-unapplied-scan-page-4.feed')],
      ),
    );
    const base = { item: 'ukpga/2018/12', status: 'unapplied' as const };
    let cursor: string | undefined;
    const sizes: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const { output } = await amendments({ ...base, ...(cursor ? { cursor } : {}) });
      sizes.push(output.effects.length);
      cursor = output.next_cursor;
      expect(output.has_more).toBe(i < 3);
    }
    expect(sizes).toEqual([12, 6, 6, 4]);
    expect(cursor).toBeUndefined();
    expect(up.paths()).toEqual([PAGED, `${PAGED}&page=2`, `${PAGED}&page=3`, `${PAGED}&page=4`]);
  });

  it.each([
    [
      { status: 'unapplied' },
      '/changes/unapplied/affected/ukpga/2018/12/data.feed?results-count=3',
    ],
    [{ status: 'applied' }, '/changes/applied/affected/ukpga/2018/12/data.feed?results-count=3'],
    [
      { counterpart: 'https://www.legislation.gov.uk/id/ukpga/2025/18' },
      '/changes/affected/ukpga/2018/12/affecting/ukpga/2025/18/data.feed?results-count=3',
    ],
    [
      { counterpart: 'uksi/2026' },
      '/changes/affected/ukpga/2018/12/affecting/uksi/2026/data.feed?results-count=3',
    ],
    [{ item: 'ukpga/2018' }, '/changes/affected/ukpga/2018/data.feed?results-count=3'],
    [{ item: 'uksi', direction: 'affecting' }, '/changes/affecting/uksi/data.feed?results-count=3'],
    // With a counterpart the feed is addressed affected side first, whatever the direction.
    [
      { item: 'ukpga/2025/18', direction: 'affecting', counterpart: 'ukpga/2018/12' },
      '/changes/affected/ukpga/2018/12/affecting/ukpga/2025/18/data.feed?results-count=3',
    ],
    [
      { item: 'ukpga/2025/18', direction: 'affecting', counterpart: 'ukpga/2018' },
      '/changes/affected/ukpga/2018/affecting/ukpga/2025/18/data.feed?results-count=3',
    ],
    [
      {
        item: 'ukpga/2025/18',
        direction: 'affecting',
        counterpart: 'ukpga/2018/12',
        status: 'unapplied',
      },
      '/changes/unapplied/affected/ukpga/2018/12/affecting/ukpga/2025/18/data.feed?results-count=3',
    ],
    [
      { item: 'ukpga/2025', direction: 'affecting', counterpart: 'uksi/2026' },
      '/changes/affected/uksi/2026/affecting/ukpga/2025/data.feed?results-count=3',
    ],
    // An affecting side dated 2002 or later keeps the counterpart route, whatever the affected side's year.
    [
      { item: 'ukpga/1998/42', counterpart: 'ukpga/2002' },
      '/changes/affected/ukpga/1998/42/affecting/ukpga/2002/data.feed?results-count=3',
    ],
    [
      { item: 'ukpga/2025/18', direction: 'affecting', counterpart: 'ukpga/1968/60' },
      '/changes/affected/ukpga/1968/60/affecting/ukpga/2025/18/data.feed?results-count=3',
    ],
  ] as [Partial<AmendmentsInput>, string][])('%j → %s', async (input, path) => {
    const up = createUpstream(
      routes([path, feed('changes-affected-ukpga-2018-12-affecting-ukpga-2025-18.feed')]),
    );
    const { output } = await amendments({ item: 'ukpga/2018/12', limit: 3, ...input });
    expect(up.paths()).toEqual([path]);
    expect(up.unhandled).toEqual([]);
    expect(output.query).toMatchObject({
      ...(input.counterpart
        ? { counterpart: expect.stringMatching(/^[a-z]+\/\d{4}(\/\d+)?$/) }
        : {}),
    });
  });

  it('direction affecting with a counterpart reads the affected-first feed, pages on it, and echoes the query as given, on both surfaces', async () => {
    const path =
      '/changes/affected/ukpga/2018/12/affecting/ukpga/2025/18/data.feed?results-count=3';
    const up = createUpstream(
      routes(
        [path, feed('changes-affected-ukpga-2018-12-affecting-ukpga-2025-18.feed')],
        [`${path}&page=2`, feed('changes-affected-ukpga-2018-12-affecting-ukpga-2025-18.feed')],
      ),
    );
    const input = {
      item: 'ukpga/2025/18',
      direction: 'affecting',
      counterpart: 'ukpga/2018/12',
      limit: 3,
    } as const;
    const first = await runToolContract(getAmendmentsTool, input);
    expect(first.isError).toBeFalsy();
    const structured = first.structuredContent as z.output<typeof getAmendmentsTool.output>;
    expect(structured).toMatchObject({
      query: {
        item: 'ukpga/2025/18',
        direction: 'affecting',
        counterpart: 'ukpga/2018/12',
        status: 'all',
      },
      total: 414,
      has_more: true,
    });
    expect(structured.effects).toHaveLength(3);
    for (const effect of structured.effects) {
      expect(effect.affecting.item).toBe('ukpga/2025/18');
      expect(effect.affected.item).toBe('ukpga/2018/12');
    }
    const text = contentText(first);
    expect(text).toContain('## Effects made by `ukpga/2025/18`');
    expect(text).toContain(
      '**Query:** direction affecting · status all · counterpart `ukpga/2018/12`',
    );
    expect(text).toContain('**Total:** 414 · shown 3 · has_more: true');

    const second = await runToolContract(getAmendmentsTool, {
      ...input,
      cursor: structured.next_cursor as string,
    });
    expect(second.isError).toBeFalsy();
    expect(up.paths()).toEqual([path, `${path}&page=2`]);
    expect(up.unhandled).toEqual([]);
  });

  it('keeps a whole-item effect from a partial-item feed with an empty provision list', async () => {
    const path = '/changes/affecting/uksi/2026/data.feed?results-count=2';
    createUpstream(routes([path, feed('changes-affecting-uksi-2026.feed')]));
    const { output } = await amendments({ item: 'uksi/2026', direction: 'affecting', limit: 2 });
    expect(output.effects[0]?.affected.provisions).toEqual([]);
  });

  it('treats blank optional strings as unset', async () => {
    const up = createUpstream(
      routes([
        '/changes/affected/ukpga/2018/12/data.feed?results-count=20',
        feed('changes-affected-ukpga-2018-12.feed'),
      ]),
    );
    const { output } = await amendments({
      item: 'ukpga/2018/12',
      direction: '',
      counterpart: '',
      status: ' ',
      provision: '',
      cursor: '',
    } as AmendmentsInput);
    expect(up.paths()).toEqual(['/changes/affected/ukpga/2018/12/data.feed?results-count=20']);
    expect(output.query).toEqual({ item: 'ukpga/2018/12', direction: 'affected', status: 'all' });
  });

  it('throws when a changes feed lacks its total', async () => {
    const body = fixture('feeds/changes-affected-ukpga-2018-12.feed').replace(
      /<openSearch:totalResults>\d+<\/openSearch:totalResults>/,
      '',
    );
    createUpstream([{ path: AFFECTED, respond: ok(body) }]);
    await expect(failure({ item: 'ukpga/2018/12', limit: 3 })).resolves.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
    });
  });
});

describe('provision scan', () => {
  it('keeps effects touching the provision at a segment boundary and stops after three pages', async () => {
    const up = createUpstream(scanRoutes());
    const { output, enrichment } = await amendments({
      item: 'ukpga/2018/12',
      provision: 's. 45',
      status: 'unapplied',
    });
    expect(up.paths()).toEqual([SCAN, `${SCAN}&page=2`, `${SCAN}&page=3`]);
    const labels = output.effects.map((e) => e.affected.provisions_label);
    expect(labels.slice(0, 3)).toEqual(['s. 45(2)(f)', 's. 45(5)(c)(d)', 's. 45(7)(b)']);
    expect(labels).not.toContain('s. 45A(2)(c)(d)');
    expect(labels).not.toContain('s. 45A(4)(b)');
    expect(output.scan).toEqual({ effects_scanned: 24, pages_scanned: 3, total_effects: 309 });
    expect(output).toMatchObject({
      has_more: true,
      total: 309,
      query: { provision: 'section/45' },
    });
    expect(enrichment.notice).toMatch(/Scanned 24 of 309 effects this call/);
    expect(enrichment).not.toHaveProperty('truncated');
  });

  it('drops an extent segment ending provision, as it drops one in an item URI, on both surfaces', async () => {
    createUpstream(scanRoutes());
    const plain = await runToolContract(getAmendmentsTool, {
      item: 'ukpga/2018/12',
      provision: 'section/45',
      status: 'unapplied',
    });
    for (const provision of ['section/45/ni', 'section/45/England', 'section/45/wales']) {
      const withExtent = await runToolContract(getAmendmentsTool, {
        item: 'ukpga/2018/12',
        provision,
        status: 'unapplied',
      });
      expect(withExtent.structuredContent).toEqual(plain.structuredContent);
      expect(contentText(withExtent)).toBe(contentText(plain));
    }
    expect(plain.structuredContent).toMatchObject({ query: { provision: 'section/45' } });
    expect((plain.structuredContent as { effects: unknown[] }).effects.length).toBeGreaterThan(0);
  });

  it('attributes a recorded section-range effect only to its range', async () => {
    createUpstream(scanRoutes());
    const { output } = await amendments({
      item: 'ukpga/2018/12',
      provision: 'section/45',
      status: 'unapplied',
    });
    expect(output.effects.map((e) => e.affected.provisions_label)).toEqual([
      's. 45(2)(f)',
      's. 45(5)(c)(d)',
      's. 45(7)(b)',
    ]);
  });

  it('keeps a range effect for a provision inside the range, on both surfaces', async () => {
    createUpstream(scanRoutes());
    const result = await runToolContract(getAmendmentsTool, {
      item: 'ukpga/2018/12',
      provision: 'section/65/3',
      status: 'unapplied',
    });
    const structured = result.structuredContent as {
      effects: { affected: { provisions: unknown[]; provisions_label?: string } }[];
    };
    expect(structured.effects.map((e) => e.affected.provisions_label)).toEqual(['s. 65(2)-(4)']);
    expect(structured.effects[0]?.affected.provisions).toEqual([
      {
        label: 's. 65(2)-(4)',
        uri: 'https://www.legislation.gov.uk/id/ukpga/2018/12/section/65/2',
        up_to: 'https://www.legislation.gov.uk/id/ukpga/2018/12/section/65/4',
      },
    ]);
    expect(contentText(result)).toContain(
      'provisions: s. 65(2)-(4) (https://www.legislation.gov.uk/id/ukpga/2018/12/section/65/2 to https://www.legislation.gov.uk/id/ukpga/2018/12/section/65/4)',
    );
  });

  it('keeps an effect on an ancestor of the provision', async () => {
    createUpstream(scanRoutes());
    const { output } = await amendments({
      item: 'ukpga/2018/12',
      provision: 's. 51(2)',
      status: 'unapplied',
    });
    expect(output.effects.map((e) => e.affected.provisions_label)).toEqual(['s. 51']);
  });

  it('continues the scan from the cursor and reaches the end of the feed without denying earlier matches, on both surfaces', async () => {
    const up = createUpstream(scanRoutes());
    const base = { item: 'ukpga/2018/12', provision: 'section/45', status: 'unapplied' as const };
    const first = await amendments(base);
    expect(first.output.effects).toHaveLength(3);
    const result = await runToolContract(getAmendmentsTool, {
      ...base,
      cursor: first.output.next_cursor as string,
    });
    expect(up.paths().at(-1)).toBe(`${SCAN}&page=4`);
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured).toMatchObject({
      effects: [],
      has_more: false,
      scan: { effects_scanned: 4, pages_scanned: 1 },
    });
    expect(structured).not.toHaveProperty('next_cursor');
    const complete =
      'No further matches: this call scanned the last 4 of 309 effects, so the scan is complete. If earlier pages returned no match either, no effect references this provision by URI.';
    for (const surface of [structured.notice as string, contentText(result)]) {
      expect(surface).toContain(complete);
      expect(surface).toContain(
        'names part/77/crossheading/1), which this URI match misses: a uklaw_get_document read of the provision lists the effects on its enclosing provisions, or pass the enclosing path as provision here.',
      );
      expect(surface).not.toContain('No effects matched.');
      expect(surface).not.toContain('No effect references this provision by URI.');
      expect(surface).not.toContain('Retry with status');
      expect(surface).not.toContain('1994');
    }
  });

  it('says a continuation that stops early found no further matches, never "Only the first N", through to the end', async () => {
    createUpstream(scanRoutes());
    const base = {
      item: 'ukpga/2018/12',
      provision: 'section/26',
      status: 'unapplied' as const,
      limit: 1,
    };
    const first = await amendments(base);
    expect(first.output.effects.map((e) => e.affected.provisions_label)).toEqual([
      's. 26(2)(h)(i)',
    ]);

    const second = await runToolContract(getAmendmentsTool, {
      ...base,
      cursor: first.output.next_cursor as string,
    });
    const secondStructured = second.structuredContent as Record<string, unknown>;
    expect(secondStructured).toMatchObject({
      effects: [],
      has_more: true,
      scan: { effects_scanned: 23, pages_scanned: 3 },
    });
    const further =
      'No further matches in the 23 effects scanned this call; call again with cursor set to next_cursor to scan further.';
    expect(secondStructured.notice).toBe(further);
    expect(contentText(second)).toContain(further);
    expect(contentText(second)).not.toContain('Only the first');

    const third = await runToolContract(getAmendmentsTool, {
      ...base,
      cursor: secondStructured.next_cursor as string,
    });
    const thirdStructured = third.structuredContent as Record<string, unknown>;
    expect(thirdStructured).toMatchObject({
      effects: [],
      has_more: false,
      scan: { effects_scanned: 4, pages_scanned: 1 },
    });
    for (const surface of [thirdStructured.notice as string, contentText(third)]) {
      expect(surface).toContain(
        'No further matches: this call scanned the last 4 of 309 effects, so the scan is complete.',
      );
      expect(surface).not.toContain('Only the first');
      expect(surface).not.toContain('No effects matched.');
    }
  });

  it('routes a first-call full-scan zero hit to a provision read, which matches enclosing provisions, on both surfaces', async () => {
    createUpstream(routes([SCAN, feed('changes-unapplied-scan-page-4.feed')]));
    const result = await runToolContract(getAmendmentsTool, {
      item: 'ukpga/2018/12',
      provision: 'section/45',
      status: 'unapplied',
    });
    const structured = result.structuredContent as {
      effects: unknown[];
      has_more: boolean;
      notice: string;
    };
    expect(structured.effects).toEqual([]);
    expect(structured.has_more).toBe(false);
    for (const surface of [structured.notice, contentText(result)]) {
      expect(surface).toContain('No effects matched.');
      expect(surface).toContain('Retry with status "all".');
      expect(surface).toContain('No effect references this provision by URI.');
      expect(surface).toContain(
        'names part/77/crossheading/1), which this URI match misses: a uklaw_get_document read of the provision lists the effects on its enclosing provisions, or pass the enclosing path as provision here.',
      );
      expect(surface).toContain(
        "The provision's applied history is in its annotations in uklaw_get_document.",
      );
    }
  });

  it('carries an in-page offset when limit fills part-way through a page, resuming from the cache', async () => {
    const up = createUpstream(scanRoutes());
    const base = { item: 'ukpga/2018/12', provision: 'section/45', status: 'unapplied' as const };
    const first = await amendments({ ...base, limit: 2 });
    expect(first.output.effects.map((e) => e.affected.provisions_label)).toEqual([
      's. 45(2)(f)',
      's. 45(5)(c)(d)',
    ]);
    expect(first.output).toMatchObject({
      has_more: true,
      scan: { effects_scanned: 8, pages_scanned: 1 },
    });
    expect(first.enrichment).toMatchObject({ truncated: true, shown: 2, cap: 2 });
    const cursor = JSON.parse(
      Buffer.from(first.output.next_cursor as string, 'base64url').toString(),
    );
    expect(cursor).toMatchObject({ p: 1, o: 8 });

    const second = await amendments({
      ...base,
      limit: 2,
      cursor: first.output.next_cursor as string,
    });
    // Resumed at entry 8 of page 1 (from the cache): the two effects already returned are not repeated.
    expect(second.output.effects[0]?.affected.provisions_label).toBe('s. 45(7)(b)');
    expect(up.paths()).toEqual([SCAN, `${SCAN}&page=2`, `${SCAN}&page=3`]);
  });

  it('moves the cursor to the next page when limit fills on a page’s last entry', async () => {
    createUpstream(scanRoutes());
    const { output } = await amendments({
      item: 'ukpga/2018/12',
      provision: 'section/62',
      status: 'unapplied',
      limit: 1,
    });
    expect(output.effects.map((e) => e.affected.provisions_label)).toEqual(['s. 62(5)']);
    const cursor = JSON.parse(Buffer.from(output.next_cursor as string, 'base64url').toString());
    expect(cursor).toEqual({ k: expect.any(String), p: 3 });
  });

  it('never matches a sibling section sharing a prefix', async () => {
    createUpstream(scanRoutes());
    const { output } = await amendments({
      item: 'ukpga/2018/12',
      provision: 'section/45A',
      status: 'unapplied',
    });
    const labels = output.effects.map((e) => e.affected.provisions_label);
    expect(labels).toContain('s. 45A(2)(c)(d)');
    expect(labels).toContain('s. 45A(4)(b)');
    expect(labels.filter((l) => /^s\. 45\(/.test(l ?? ''))).toEqual([]);
  });

  it('a final page that holds exactly the remaining matches carries no truncation', async () => {
    createUpstream(scanRoutes());
    const base = {
      item: 'ukpga/2018/12',
      provision: 'section/71',
      status: 'unapplied' as const,
      limit: 5,
    };
    const first = await amendments(base);
    const { output, enrichment } = await amendments({
      ...base,
      cursor: first.output.next_cursor as string,
    });
    expect(output.effects.map((e) => e.affected.provisions_label)).toEqual(['s. 71(1)(c)(d)']);
    expect(output.has_more).toBe(false);
    expect(enrichment).not.toHaveProperty('truncated');
  });

  it('a scan that fills limit on the feed’s very last entry is not reported as truncated', async () => {
    createUpstream(scanRoutes());
    const base = {
      item: 'ukpga/2018/12',
      provision: 'section/71A',
      status: 'unapplied' as const,
      limit: 1,
    };
    const first = await amendments(base);
    const result = await runToolContract(getAmendmentsTool, {
      ...base,
      cursor: first.output.next_cursor as string,
    });
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured.has_more).toBe(false);
    expect(structured).not.toHaveProperty('truncated');
    expect(structured).not.toHaveProperty('next_cursor');
    const text = contentText(result);
    expect(text).toContain('has_more: false');
    expect(text).not.toContain('More effects remain');
  });

  it('returns what it scanned, with a cursor, when a later page cannot start', async () => {
    const up = createUpstream(scanRoutes(), { pacer: await gatedPacer(1) });
    const { output, enrichment } = await amendments({
      item: 'ukpga/2018/12',
      provision: 'section/45',
      status: 'unapplied',
    });
    expect(up.paths()).toEqual([SCAN]);
    expect(output).toMatchObject({
      has_more: true,
      scan: { effects_scanned: 12, pages_scanned: 1 },
    });
    expect(output.effects).toHaveLength(3);
    const cursor = JSON.parse(Buffer.from(output.next_cursor as string, 'base64url').toString());
    expect(cursor).toMatchObject({ p: 2 });
    expect(enrichment.notice).toMatch(/Scanned 12 of 309 effects this call/);
  });

  it('with nothing found yet, still answers with a cursor rather than pacer_shed', async () => {
    createUpstream(scanRoutes(), { pacer: await gatedPacer(1) });
    const { output, enrichment } = await amendments({
      item: 'ukpga/2018/12',
      provision: 'section/71',
      status: 'unapplied',
    });
    expect(output).toMatchObject({ effects: [], has_more: true });
    expect(output.next_cursor).toEqual(expect.any(String));
    expect(enrichment.notice).toContain('Only the first 12 of 309 effects were scanned');
  });

  it('takes the provision from an item URI', async () => {
    const up = createUpstream(scanRoutes());
    const { output } = await amendments({
      item: 'https://www.legislation.gov.uk/ukpga/2018/12/section/45',
      status: 'unapplied',
    });
    expect(output.query.provision).toBe('section/45');
    expect(up.paths()[0]).toBe(SCAN);
  });

  it.each([
    ['https://www.legislation.gov.uk/ukpga/2018/12/section/45', 's. 45'],
    ['ukpga/2018/12/section/45', 'section/45/ni'],
    ['ukpga/2018/12/section/45/wales', 'section/45'],
  ])(
    'item %s beside provision %j, one provision once normalized, scans for it',
    async (item, provision) => {
      const up = createUpstream(scanRoutes());
      const { output } = await amendments({ item, provision, status: 'unapplied' });
      expect(up.paths()).toEqual([SCAN, `${SCAN}&page=2`, `${SCAN}&page=3`]);
      expect(output.query).toMatchObject({ item: 'ukpga/2018/12', provision: 'section/45' });
      expect(output.effects.map((e) => e.affected.provisions_label)).toEqual([
        's. 45(2)(f)',
        's. 45(5)(c)(d)',
        's. 45(7)(b)',
      ]);
    },
  );

  it('reads an item URI ending in an extent beside the same provision without one as that provision', async () => {
    const scan = '/changes/unapplied/affected/uksi/2013/2033/data.feed?results-count=500';
    const up = createUpstream(routes([scan, feed('changes-empty.feed')]));
    const { output } = await amendments({
      item: 'uksi/2013/2033/schedule/7/paragraph/15/ni',
      provision: 'schedule/7/paragraph/15',
      status: 'unapplied',
    });
    expect(up.paths()).toEqual([scan]);
    expect(output.query).toMatchObject({
      item: 'uksi/2013/2033',
      provision: 'schedule/7/paragraph/15',
    });
  });

  it('scans for comma-separated shorthand as its provision path, on both surfaces', async () => {
    const up = createUpstream(scanRoutes());
    const result = await runToolContract(getAmendmentsTool, {
      item: 'ukpga/2018/12',
      provision: 'Sch. 2, para. 3',
      status: 'unapplied',
    });
    expect(result.isError).toBeFalsy();
    expect(up.paths()[0]).toBe(SCAN);
    expect(result.structuredContent).toMatchObject({
      query: { provision: 'schedule/2/paragraph/3' },
    });
    expect(contentText(result)).toContain('provision `schedule/2/paragraph/3`');
  });

  it.each([
    ['eur/2009/1223', 'Annex II', 'annex/II'],
    ['eur/2006/1907', 'Annex XVII, Appendix 3', 'annex/XVII/appendix/3'],
    ['eur/2016/679', 'Annex 1, para. 1', 'annex/1/1'],
  ])('%s: scans for provision %j as %s, on both surfaces', async (item, provision, path) => {
    const scan = `/changes/unapplied/affected/${item}/data.feed?results-count=500`;
    const up = createUpstream(routes([scan, feed('changes-empty.feed')]));
    const result = await runToolContract(getAmendmentsTool, {
      item,
      provision,
      status: 'unapplied',
    });
    expect(result.isError).toBeFalsy();
    expect(up.paths()).toEqual([scan]);
    expect(result.structuredContent).toMatchObject({ query: { item, provision: path } });
    expect(contentText(result)).toContain(`provision \`${path}\``);
  });

  describe('a pre-1963 Act passed by its calendar-year path, its effects naming the regnal path', () => {
    const LPA = 'ukpga/Geo5/15-16/20';

    it('advertises item and the regnal_item recovery saying an effect naming only the calendar-year path may be on another Act', () => {
      const advertised = JSON.parse(
        JSON.stringify(
          getAmendmentsTool.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' }),
        ),
      ).properties.item.description as string;
      expect(advertised).toContain(
        'A pre-1963 Act takes its calendar year (ukpga/1925/20, not ukpga/Geo5/15-16/20); its effects name the regnal path or that calendar-year path, which two sessions in one year can share, so an effect naming only the calendar-year path may be on another Act.',
      );
      expect(advertised).not.toContain('its effects name the regnal path,');
      expect(getAmendmentsTool.errors?.find((e) => e.reason === 'regnal_item')?.recovery).toBe(
        'Query the Act by its calendar-year path (ukpga/1925/20 for ukpga/Geo5/15-16/20; uklaw_get_document reports item.year): an effect naming the regnal path is on the Act, and one naming only the calendar-year path may be on another Act sharing it.',
      );
    });

    it('matches the provision of the counterpart pair’s one effect, with no zero-match notice, on both surfaces', async () => {
      const pair =
        '/changes/affected/ukpga/1925/20/affecting/ukpga/2023/52/data.feed?results-count=500';
      const up = createUpstream(
        routes([pair, feed('changes-affected-ukpga-1925-20-affecting-ukpga-2023-52.feed')]),
      );
      const result = await runToolContract(getAmendmentsTool, {
        item: 'ukpga/1925/20',
        counterpart: 'ukpga/2023/52',
        provision: 'section/64',
      });
      expect(up.paths()).toEqual([pair]);
      const structured = result.structuredContent as z.output<typeof getAmendmentsTool.output> & {
        notice?: string;
      };
      expect(structured).toMatchObject({
        total: 1,
        has_more: false,
        scan: { effects_scanned: 1, pages_scanned: 1, total_effects: 1 },
      });
      expect(structured.effects.map((e) => [e.affected.item, e.affected.provisions_label])).toEqual(
        [[LPA, 's. 64']],
      );
      expect(structured).not.toHaveProperty('notice');
      const text = contentText(result);
      expect(text).toContain(`<https://www.legislation.gov.uk/id/${LPA}> — s. 64`);
      expect(text).not.toContain('No effects matched.');
    });

    it('matches the effect naming the provision under the regnal path, keeping its affected.item', async () => {
      const scan = '/changes/unapplied/affected/ukpga/1925/20/data.feed?results-count=500';
      createUpstream(routes([scan, feed('changes-unapplied-affected-ukpga-1925-20.feed')]));
      const { output, enrichment } = await amendments({
        item: 'ukpga/1925/20',
        provision: 'section/84',
        status: 'unapplied',
      });
      expect(output.effects.map((e) => [e.affected.item, e.affected.provisions_label])).toEqual([
        [LPA, 's. 84'],
      ]);
      expect(output.effects[0]?.affected.provisions[0]?.uri).toBe(
        `https://www.legislation.gov.uk/id/${LPA}/section/84`,
      );
      expect(output).toMatchObject({ total: 4, has_more: false, query: { item: 'ukpga/1925/20' } });
      expect(enrichment).not.toHaveProperty('notice');
    });
  });

  const CA_SCAN = '/changes/unapplied/affected/ukpga/2006/46/data.feed?results-count=500';
  /**
   * The affected labels a scan of the Companies Act 2006 unapplied feed returns, once the text
   * surface is checked to list the same effects and count them on its Matched line.
   */
  const caScan = async (input: Partial<AmendmentsInput>) => {
    const up = createUpstream(
      routes([CA_SCAN, feed('changes-unapplied-affected-ukpga-2006-46.feed')]),
    );
    const result = await runToolContract(getAmendmentsTool, {
      item: 'ukpga/2006/46',
      status: 'unapplied',
      ...input,
    });
    expect(up.paths()).toEqual([CA_SCAN]);
    const structured = result.structuredContent as {
      effects: { effect_id: string; affected: { provisions_label?: string } }[];
    };
    const text = contentText(result);
    // The effect ids the text surface lists, one per top-level effect item, from a CommonMark parse.
    const textIds = new MarkdownIt('commonmark')
      .parse(text, {})
      .filter((t) => t.type === 'inline')
      .flatMap((t) => /\(effect ([^)]+)\)$/.exec(t.content)?.slice(1) ?? []);
    expect(textIds).toEqual(structured.effects.map((e) => e.effect_id));
    expect(summaryLines(text)).toContainEqual({
      label: 'Matched this call:',
      line: expect.stringMatching(`^Matched this call: ${structured.effects.length} · `),
    });
    return structured.effects.map((e) => e.affected.provisions_label);
  };

  describe('a citation recorded under its prefix (Companies Act 2006 unapplied feed)', () => {
    const scan = (provision: string) => caScan({ provision });

    it('does not return effects on other paragraphs of the Schedule the prefix names', async () => {
      expect(await scan('schedule/10/paragraph/1')).toEqual(['Act', 'Act']);
    });

    it('still returns the effects on the paragraph cited, and every effect inside the Schedule', async () => {
      expect(await scan('schedule/10/paragraph/6')).toEqual([
        'Act',
        'Act',
        'Sch. 10 para. 6(1)(c)',
        'Sch. 10 para. 6(2D)',
      ]);
      expect(await scan('schedule/10')).toEqual([
        'Act',
        'Act',
        'Sch. 10 para. 6(1)(c)',
        'Sch. 10 para. 6(2D)',
        'Sch. 10 para. 7(2)(a)(ii)',
        'Sch. 10 para. 7(2)(b)(ii)',
        'Sch. 10 para. 7(2A)',
      ]);
    });

    it('reads "Pt. 3 Ch. 3" as the Chapter, inside Part 3 but not in Chapter 2', async () => {
      expect(await scan('part/3')).toEqual(['Act', 'Act', 'Pt. 3 Ch. 3']);
      expect(await scan('part/3/chapter/2')).toEqual(['Act', 'Act']);
    });
  });

  describe('a standalone provision', () => {
    /** The feed's effects inside a Schedule (schedule/7, 11A, 1, 10) and its two on the whole Act, in feed order. */
    const SCHEDULE_EFFECTS = [
      'Sch. 7 para. 5-11',
      'Sch. 11A para. 17E-17G',
      'Act',
      'Act',
      'Sch. 1 para. 6(4)',
      'Sch. 10 para. 6(1)(c)',
      'Sch. 10 para. 6(2D)',
      'Sch. 10 para. 7(2)(a)(ii)',
      'Sch. 10 para. 7(2)(b)(ii)',
      'Sch. 10 para. 7(2A)',
    ];

    it.each([
      ['provision schedules', { provision: 'schedules' }],
      ['provision Schedules', { provision: 'Schedules' }],
      [
        'an item URI ending schedules',
        { item: 'https://www.legislation.gov.uk/ukpga/2006/46/schedules' },
      ],
      [
        'an item URI ending schedules beside provision schedules',
        { item: 'ukpga/2006/46/schedules', provision: 'schedules' },
      ],
    ] as [string, Partial<AmendmentsInput>][])(
      '%s matches every effect inside a Schedule and those on the whole item, on both surfaces',
      async (_case, input) => {
        expect(await caScan(input)).toEqual(SCHEDULE_EFFECTS);
      },
    );

    it('echoes schedules as the provision filtered on, on both surfaces', async () => {
      createUpstream(routes([CA_SCAN, feed('changes-unapplied-affected-ukpga-2006-46.feed')]));
      const result = await runToolContract(getAmendmentsTool, {
        item: 'ukpga/2006/46',
        provision: 'schedules',
        status: 'unapplied',
      });
      expect(result.structuredContent).toMatchObject({
        query: { item: 'ukpga/2006/46', provision: 'schedules' },
        has_more: false,
        scan: { effects_scanned: 45, pages_scanned: 1, total_effects: 45 },
      });
      expect(result.structuredContent).not.toHaveProperty('notice');
      expect(contentText(result)).toContain('provision `schedules`');
    });

    it('annexes matches every effect inside an Annex, on both surfaces', async () => {
      const pair =
        '/changes/affected/eur/2016/679/affecting/ukpga/2025/18/data.feed?results-count=500';
      const up = createUpstream(
        routes([pair, feed('changes-affected-eur-2016-679-affecting-ukpga-2025-18.feed')]),
      );
      const result = await runToolContract(getAmendmentsTool, {
        item: 'eur/2016/679',
        counterpart: 'ukpga/2025/18',
        provision: 'annexes',
      });
      expect(up.paths()).toEqual([pair]);
      const structured = result.structuredContent as z.output<typeof getAmendmentsTool.output> & {
        notice?: string;
      };
      expect(structured.effects.map((e) => [e.effect_id, e.affected.provisions_label])).toEqual([
        ['effect-01', 'Annex 1'],
        ['effect-02', 'Annex 2'],
      ]);
      expect(structured).toMatchObject({
        query: { item: 'eur/2016/679', counterpart: 'ukpga/2025/18', provision: 'annexes' },
        has_more: false,
        scan: { effects_scanned: 6, pages_scanned: 1, total_effects: 6 },
      });
      expect(structured).not.toHaveProperty('notice');
      const text = contentText(result);
      expect(text).toContain('(effect effect-01)');
      expect(text).toContain('(effect effect-02)');
      expect(text).not.toContain('(effect effect-03)');
      expect(summaryLines(text)).toContainEqual({
        label: 'Matched this call:',
        line: expect.stringMatching(/^Matched this call: 2 · /),
      });
    });

    it.each(['introduction', 'signature', 'note', 'earlier-orders'])(
      '%s, which holds no provision at a path of its own, matches as any provision does',
      async (provision) => {
        expect(await caScan({ provision })).toEqual(['Act', 'Act']);
      },
    );
  });
});

/**
 * legislation.gov.uk answers 404 for every changes feed whose affecting segment is dated
 * 2001 or earlier, so such a counterpart is matched over the affected side's own feed.
 */
describe('an affecting item dated 2001 or earlier', () => {
  const RTA_FEED = '/changes/affected/ukpga/1968/60/data.feed?results-count=500';
  const rtaRoutes = () => routes([RTA_FEED, feed('changes-affected-ukpga-1968-60.feed')]);

  it.each([
    { item: 'ukpga/1968/60', counterpart: 'uksro/1947/2662' },
    { item: 'uksro/1947/2662', direction: 'affecting', counterpart: 'ukpga/1968/60' },
  ] as const)('matches %j locally even when the affecting type has no feed', async (input) => {
    const up = createUpstream(rtaRoutes());
    const result = await runToolContract(getAmendmentsTool, input);
    expect(up.paths()).toEqual([RTA_FEED]);
    expect(result.structuredContent).toMatchObject({
      effects: [],
      scan: { effects_scanned: 73 },
      notice: expect.stringContaining('Matched locally'),
    });
    expect(contentText(result)).toContain('Matched locally');
  });
  const matchedLocally = (scanned: string, madeBy: string) =>
    `Matched locally: legislation.gov.uk refuses a changes feed filtered by an affecting item dated before 2002, so this call read the effects on ${scanned} and kept those made by ${madeBy}. total and scan count the effects on ${scanned}; limit caps the matches returned.`;
  type Structured = z.output<typeof getAmendmentsTool.output> & { notice?: string };
  const labels = (s: Structured) => s.effects.map((e) => e.affected.provisions_label);

  it('matches the counterpart over the item’s own feed, never asking for the pair, on both surfaces', async () => {
    const up = createUpstream(rtaRoutes());
    const result = await runToolContract(getAmendmentsTool, {
      item: 'ukpga/1968/60',
      counterpart: 'ukpga/1996/62',
    });
    expect(result.isError).toBeFalsy();
    expect(up.paths()).toEqual([RTA_FEED]);
    expect(up.unhandled).toEqual([]);
    const structured = result.structuredContent as Structured;
    expect(labels(structured)).toEqual(['s. 15A 15B', 's. 24A']);
    expect(structured.effects.map((e) => e.affecting.item)).toEqual([
      'ukpga/1996/62',
      'ukpga/1996/62',
    ]);
    expect(structured).toMatchObject({
      query: { item: 'ukpga/1968/60', direction: 'affected', counterpart: 'ukpga/1996/62' },
      total: 73,
      has_more: false,
      scan: { effects_scanned: 73, pages_scanned: 1, total_effects: 73 },
    });
    expect(structured).not.toHaveProperty('next_cursor');
    const notice = matchedLocally('ukpga/1968/60', 'ukpga/1996/62');
    expect(structured.notice).toBe(notice);
    const text = contentText(result);
    expect(text).toContain(notice);
    expect(summaryLines(text).slice(1)).toEqual([
      {
        label: 'Matched this call:',
        line: 'Matched this call: 2 · item total: 73 · has_more: false',
      },
      {
        label: 'Scan:',
        line: 'Scan: 73 of 73 effects held for the item scanned this call (1 page(s))',
      },
    ]);
  });

  it('keeps every effect made by an item under a partial counterpart', async () => {
    const up = createUpstream(rtaRoutes());
    const { output, enrichment } = await amendments({
      item: 'ukpga/1968/60',
      counterpart: 'ukpga/1996',
      limit: 20,
    });
    expect(up.paths()).toEqual([RTA_FEED]);
    expect(output.effects.map((e) => [e.affecting.item, e.affected.provisions_label])).toEqual([
      ['ukpga/1996/62', 's. 15A 15B'],
      ['ukpga/1996/62', 's. 24A'],
      ['ukpga/1996/25', 's. 27(4A)'],
      ['ukpga/1996/25', 's. 28(4)'],
    ]);
    expect(enrichment.notice).toBe(matchedLocally('ukpga/1968/60', 'an item under ukpga/1996'));
  });

  /**
   * An NI Order in Council is numbered in the UK SI series and its effects name it nisi; the
   * feeds' own affecting filter matches it for its uksi path. The Judicature (Northern Ireland)
   * Act 1978 feed (444 effects, recorded 2026-11-29) is trimmed to its first 4 entries and every
   * entry made by a UK SI, Welsh SI or NI Order dated 2001 or earlier.
   */
  describe('a uksi counterpart whose effects name the NI Order published under its number', () => {
    const JUDICATURE = '/changes/affected/ukpga/1978/23/data.feed?results-count=500';
    const judicature = () => routes([JUDICATURE, feed('changes-affected-ukpga-1978-23.feed')]);
    const madeBy = (effects: Structured['effects']) =>
      effects.map((e) => [e.affecting.item, e.affected.provisions_label]);
    const CHILDREN_ORDER = [
      ['nisi/1995/755', 's. 26(2A)'],
      ['nisi/1995/755', 's. 27'],
      ['nisi/1995/755', 's. 29(2)(c)'],
      ['nisi/1995/755', 's. 35(2)(g)(i)'],
      ['nisi/1995/755', 'Sch. 5 Pt. 2'],
    ];

    it('keeps the NI Order’s effects for its uksi path, not the next number’s, on both surfaces', async () => {
      const up = createUpstream(judicature());
      const result = await runToolContract(getAmendmentsTool, {
        item: 'ukpga/1978/23',
        counterpart: 'uksi/1995/755',
      });
      expect(up.paths()).toEqual([JUDICATURE]);
      const structured = result.structuredContent as Structured;
      expect(madeBy(structured.effects)).toEqual(CHILDREN_ORDER);
      expect(structured).toMatchObject({
        query: { item: 'ukpga/1978/23', counterpart: 'uksi/1995/755' },
        total: 444,
        has_more: false,
        scan: { effects_scanned: 31, pages_scanned: 1, total_effects: 444 },
      });
      const notice = matchedLocally('ukpga/1978/23', 'uksi/1995/755');
      expect(structured.notice).toBe(notice);
      const text = contentText(result);
      expect(text).toContain(notice);
      expect(text.match(/- Affecting: [^\n]*`nisi\/1995\/755`/g)).toHaveLength(5);
      expect(text).not.toContain('`uksi/1995/756`');
    });

    it('keeps the same effects for the nisi path the records name, and in direction affecting', async () => {
      createUpstream(judicature());
      const byNisi = await amendments({ item: 'ukpga/1978/23', counterpart: 'nisi/1995/755' });
      expect(madeBy(byNisi.output.effects)).toEqual(CHILDREN_ORDER);
      const affecting = await amendments({
        item: 'uksi/1995/755',
        direction: 'affecting',
        counterpart: 'ukpga/1978/23',
      });
      expect(madeBy(affecting.output.effects)).toEqual(CHILDREN_ORDER);
    });

    it('keeps the NI Orders of the year beside its UK SIs for a partial uksi path', async () => {
      createUpstream(judicature());
      const { output } = await amendments({ item: 'ukpga/1978/23', counterpart: 'uksi/1995' });
      expect(madeBy(output.effects)).toEqual([
        ...CHILDREN_ORDER.slice(0, 4),
        ['nisi/1995/757', 's. 48(2)(3)(5)(a)(b)'],
        ['nisi/1995/757', 's. 51(4)(a)'],
        ['uksi/1995/756', 'Sch. 5 Pt. 2'],
        ['nisi/1995/755', 'Sch. 5 Pt. 2'],
        ['uksi/1995/631', 'specified amended provision(s)'],
      ]);
    });

    it('keeps only NI Orders for a partial nisi path', async () => {
      createUpstream(judicature());
      const { output } = await amendments({ item: 'ukpga/1978/23', counterpart: 'nisi/1995' });
      expect(output.effects.map((e) => e.affecting.item)).toEqual([
        'nisi/1995/755',
        'nisi/1995/755',
        'nisi/1995/755',
        'nisi/1995/755',
        'nisi/1995/757',
        'nisi/1995/757',
        'nisi/1995/755',
      ]);
    });
  });

  it('direction affecting reads the counterpart’s feed and labels its total as the counterpart’s, on both surfaces', async () => {
    const up = createUpstream(rtaRoutes());
    const result = await runToolContract(getAmendmentsTool, {
      item: 'ukpga/1996/62',
      direction: 'affecting',
      counterpart: 'ukpga/1968/60',
    });
    expect(up.paths()).toEqual([RTA_FEED]);
    const structured = result.structuredContent as Structured;
    expect(labels(structured)).toEqual(['s. 15A 15B', 's. 24A']);
    expect(structured).toMatchObject({
      query: { item: 'ukpga/1996/62', direction: 'affecting', counterpart: 'ukpga/1968/60' },
      total: 73,
      has_more: false,
    });
    const notice = matchedLocally('ukpga/1968/60', 'ukpga/1996/62');
    expect(structured.notice).toBe(notice);
    const text = contentText(result);
    expect(text).toContain('## Effects made by `ukpga/1996/62`');
    expect(text).toContain(notice);
    expect(summaryLines(text).slice(1)).toEqual([
      {
        label: 'Matched this call:',
        line: 'Matched this call: 2 · counterpart total: 73 · has_more: false',
      },
      {
        label: 'Scan:',
        line: 'Scan: 73 of 73 effects held for the counterpart scanned this call (1 page(s))',
      },
    ]);
  });

  it.each([
    [
      'affected, provision on the item',
      { item: 'ukpga/1968/60', counterpart: 'ukpga/1996/62', provision: 'section/24A' },
      ['s. 24A'],
    ],
    [
      'affecting, provision on the item',
      {
        item: 'ukpga/1996/62',
        direction: 'affecting',
        counterpart: 'ukpga/1968/60',
        provision: 'section/2',
      },
      ['s. 24A'],
    ],
    [
      'affecting, provision on the counterpart side matches nothing',
      {
        item: 'ukpga/1996/62',
        direction: 'affecting',
        counterpart: 'ukpga/1968/60',
        provision: 'section/24A',
      },
      [],
    ],
  ] as [string, AmendmentsInput, string[]][])(
    'composes provision on the item’s side: %s',
    async (_case, input, expected) => {
      const up = createUpstream(rtaRoutes());
      const { output } = await amendments(input);
      expect(up.paths()).toEqual([RTA_FEED]);
      expect(output.effects.map((e) => e.affected.provisions_label)).toEqual(expected);
      expect(output.scan).toEqual({ effects_scanned: 73, pages_scanned: 1, total_effects: 73 });
    },
  );

  it('continues from the exact effect where limit filled part-way through a page, at any limit, from the cache', async () => {
    const up = createUpstream(rtaRoutes());
    const base = { item: 'ukpga/1968/60', counterpart: 'ukpga/1996' };
    const first = await amendments({ ...base, limit: 2 });
    expect(first.output.effects.map((e) => e.affected.provisions_label)).toEqual([
      's. 15A 15B',
      's. 24A',
    ]);
    expect(first.output).toMatchObject({
      has_more: true,
      scan: { effects_scanned: 58, pages_scanned: 1 },
    });
    expect(first.enrichment).toMatchObject({
      truncated: true,
      shown: 2,
      cap: 2,
      notice: `More effects remain: call again with cursor set to next_cursor. ${matchedLocally('ukpga/1968/60', 'an item under ukpga/1996')}`,
    });
    const cursor = first.output.next_cursor as string;
    expect(JSON.parse(Buffer.from(cursor, 'base64url').toString())).toMatchObject({ p: 1, o: 58 });

    const second = await amendments({ ...base, limit: 3, cursor });
    expect(second.output.effects.map((e) => e.affected.provisions_label)).toEqual([
      's. 27(4A)',
      's. 28(4)',
    ]);
    expect(second.output).toMatchObject({
      has_more: false,
      scan: { effects_scanned: 15, pages_scanned: 1 },
    });
    expect(up.paths()).toEqual([RTA_FEED]);

    const forged = forgeCursor(cursor, { o: 500 });
    await expect(failure({ ...base, cursor: forged })).resolves.toMatchObject({
      data: { reason: 'invalid_cursor' },
    });
  });

  it('a zero-match scan keeps the zero-hit fragments, with the local note and no provision advice, on both surfaces', async () => {
    createUpstream(rtaRoutes());
    const result = await runToolContract(getAmendmentsTool, {
      item: 'ukpga/1968/60',
      counterpart: 'ukpga/1999/9999',
    });
    const structured = result.structuredContent as Structured;
    expect(structured).toMatchObject({ effects: [], total: 73, has_more: false });
    const notice = `No effects matched. Effects are normally recorded only from amending legislation of 1994 onwards; uklaw_list_reference topic coverage has the details. ${matchedLocally('ukpga/1968/60', 'ukpga/1999/9999')}`;
    expect(structured.notice).toBe(notice);
    expect(contentText(result)).toContain(notice);
  });

  it('scans at most three pages a call on one request budget, then continues to the end of the feed', async () => {
    const up = createUpstream(scanRoutes());
    const base = { item: 'ukpga/2018/12', status: 'unapplied', counterpart: 'uksi/2001' } as const;
    const local = matchedLocally('ukpga/2018/12', 'an item under uksi/2001');
    const first = await runToolContract(getAmendmentsTool, base);
    expect(up.paths()).toEqual([SCAN, `${SCAN}&page=2`, `${SCAN}&page=3`]);
    const structured = first.structuredContent as Structured;
    expect(structured).toMatchObject({
      effects: [],
      total: 309,
      has_more: true,
      scan: { effects_scanned: 24, pages_scanned: 3, total_effects: 309 },
    });
    expect(structured.notice).toBe(
      `No effects matched. Effects are normally recorded only from amending legislation of 1994 onwards; uklaw_list_reference topic coverage has the details. Retry with status "all". Only the first 24 of 309 effects were scanned; call again with cursor to continue. ${local}`,
    );

    const second = await runToolContract(getAmendmentsTool, {
      ...base,
      cursor: structured.next_cursor as string,
    });
    expect(up.paths().slice(3)).toEqual([`${SCAN}&page=4`]);
    const last = second.structuredContent as Structured;
    expect(last).toMatchObject({
      effects: [],
      has_more: false,
      scan: { effects_scanned: 4, pages_scanned: 1 },
    });
    const complete = `No further matches: this call scanned the last 4 of 309 effects, so the scan is complete. ${local}`;
    expect(last.notice).toBe(complete);
    expect(contentText(second)).toContain(complete);
  });

  it('keeps the affecting provision advice through the end of a local scan', async () => {
    const up = createUpstream(scanRoutes());
    const input = {
      item: 'uksro/1947/2662',
      direction: 'affecting',
      counterpart: 'ukpga/2018/12',
      status: 'unapplied',
      provision: 'article/1',
    } as const;
    const first = await runToolContract(getAmendmentsTool, input);
    const page = first.structuredContent as Structured;
    expect(page).toMatchObject({ effects: [], has_more: true, next_cursor: expect.any(String) });
    const last = await runToolContract(getAmendmentsTool, {
      ...input,
      cursor: page.next_cursor as string,
    });
    expect(up.paths()).toEqual([SCAN, `${SCAN}&page=2`, `${SCAN}&page=3`, `${SCAN}&page=4`]);
    expect(last.structuredContent).toMatchObject({ effects: [], has_more: false });
    for (const result of [first, last]) {
      for (const surface of [JSON.stringify(result.structuredContent), contentText(result)]) {
        expect(surface).toContain('Matched locally');
        expect(surface).toContain(result === first ? 'cursor to continue' : 'without provision');
        expect(surface).not.toContain('annotations');
      }
    }
  });

  it('keeps the counterpart route for a type-only counterpart, which names no year', async () => {
    const path = '/changes/affected/ukpga/1968/60/affecting/uksi/data.feed?results-count=20';
    const up = createUpstream(routes([path, feed('changes-affected-ukpga-1968-60.feed')]));
    const { output, enrichment } = await amendments({ item: 'ukpga/1968/60', counterpart: 'uksi' });
    expect(up.paths()).toEqual([path]);
    expect(output).not.toHaveProperty('scan');
    expect(enrichment.notice ?? '').not.toContain('Matched locally');
  });

  it('a 404 on the feed it scans still fails filter_refused naming the refused path', async () => {
    createUpstream(routes([RTA_FEED, status(404)]));
    const error = await failure({ item: 'ukpga/1968/60', counterpart: 'ukpga/1996/62' });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'filter_refused', status: 404 },
    });
    expect(error.message).toContain(RTA_FEED);
  });
});

describe('errors', () => {
  it.each([
    [{ item: 'uksro/1947/2662', status: 'unapplied' }, 'Read uksro/1947/2662'],
    [{ item: 'ukci/2016', status: 'applied' }, 'and year 2016'],
    [{ item: 'ukmo' }, 'uklaw_search_legislation'],
    [{ item: 'eut' }, 'legislation.gov.uk/eut'],
    [{ item: 'eut', direction: 'affecting' }, 'starts with eut/'],
    [{ item: 'uksro/1947/2662', direction: 'affecting' }, 'match uksro/1947/2662 locally'],
    [{ item: 'ukpga/1968/60', counterpart: 'uksro' }, 'starts with uksro/'],
    [{ item: 'ukpga/1968/60', counterpart: 'eut/2020/1' }, 'affecting.item is eut/2020/1'],
    [
      { item: 'ukpga/1996/62', direction: 'affecting', counterpart: 'ukci' },
      'uklaw_search_legislation',
    ],
    [
      { item: 'ukmo/2026/2', direction: 'affecting', counterpart: 'ukci/2016/1' },
      'Read ukci/2016/1',
    ],
  ] as [AmendmentsInput, string][])(
    'refuses %j before requesting an unsupported feed',
    async (input, hint) => {
      const up = createUpstream([]);
      const result = await runToolContract(getAmendmentsTool, input);
      expect(up.paths()).toEqual([]);
      expect(errorOf(result)).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'unsupported_feed',
          retryable: false,
          recovery: { hint: expect.stringContaining(hint) },
        },
      });
      expect(contentText(result)).toContain(hint);
      expect(contentText(result)).toContain('unsupported_feed');
      expect(contentText(result)).not.toContain('annotations');
    },
  );

  it('does not promise provision annotations on a PDF-only Ministerial Order', async () => {
    const path = '/changes/affecting/ukmo/2026/2/data.feed?results-count=500';
    const up = createUpstream(routes([path, feed('changes-empty.feed')]));
    const result = await runToolContract(getAmendmentsTool, {
      item: 'ukmo/2026/2',
      direction: 'affecting',
      provision: 'article/1',
    });
    expect(up.paths()).toEqual([path]);
    expect(result.structuredContent).toMatchObject({ effects: [], total: 0 });
    for (const surface of [JSON.stringify(result.structuredContent), contentText(result)]) {
      expect(surface).not.toContain('annotations');
      expect(surface).toContain('without provision');
    }
  });

  it.each([
    [{ item: 'xyz/2018/12' }, 'invalid_item'],
    [{ item: 'ukpga/2018/12/foo' }, 'invalid_item'],
    [{ item: 'ukpga/2018/12', counterpart: 'foo/bar' }, 'invalid_item'],
    [{ item: 'ukpga/2018/12', provision: 'foo 3' }, 'invalid_provision'],
    [{ item: 'ukpga/1986/45', provision: 's. a6' }, 'invalid_provision'],
    [{ item: 'eur/2006/1013', provision: 'Annex Ia' }, 'invalid_provision'],
    [{ item: 'ukpga/2018', provision: 's. 45' }, 'provision_needs_full_item'],
    // Its invalid_provision recovery names a uklaw_get_document read of the item, which takes a full path.
    [{ item: 'ukpga/2018', provision: 'body' }, 'provision_needs_full_item'],
    [{ item: 'ukpga/2018/12', cursor: 'bm90LWpzb24' }, 'invalid_cursor'],
  ] as [AmendmentsInput, string][])('%j fails %s before any request', async (input, reason) => {
    const up = createUpstream([]);
    await expect(failure(input)).resolves.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason },
    });
    expect(up.paths()).toEqual([]);
    expect(up.unhandled).toEqual([]);
  });

  it.each([
    [
      'https://www.legislation.gov.uk/ukpga/2018/12/section/1',
      'section/26',
      'section/1',
      'section/26',
    ],
    ['ukpga/2018/12/section/1', 'Sch. 2, para. 3', 'section/1', 'schedule/2/paragraph/3'],
    [
      'uksi/2013/2033/schedule/7/paragraph/15/ni',
      'schedule/7/paragraph/16/ni',
      'schedule/7/paragraph/15',
      'schedule/7/paragraph/16',
    ],
    ['ukpga/2006/46/schedules', 'body', 'schedules', 'body'],
  ])(
    'item %s beside provision %j naming another provision fails invalid_provision before any request, on both surfaces',
    async (item, provision, carried, given) => {
      const up = createUpstream([]);
      const result = await runToolContract(getAmendmentsTool, { item, provision });
      expect(up.paths()).toEqual([]);
      expect(up.unhandled).toEqual([]);
      const error = errorOf(result);
      const message = `item carries provision ${carried} but provision is ${given}; pass one of them.`;
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data?.reason).toBe('invalid_provision');
      expect(error.message).toBe(message);
      expect(error.data?.recovery).toEqual({
        hint: getAmendmentsTool.errors?.find((e) => e.reason === 'invalid_provision')?.recovery,
      });
      expect(contentText(result)).toContain(message);
    },
  );

  it('declares a provision conflicting with item under invalid_provision, as uklaw_get_document does', () => {
    const when = (errors: typeof getAmendmentsTool.errors | typeof getDocumentTool.errors) =>
      errors?.find((e) => e.reason === 'invalid_provision')?.when;
    const conflict = 'conflicts with a provision embedded in item';
    expect(when(getDocumentTool.errors)).toContain(conflict);
    expect(when(getAmendmentsTool.errors)).toContain(conflict);
  });

  const BODY_WHERE =
    "the body's Parts, sections, articles and regulations sit at their own paths (part/2, section/45, article/5)";
  const RECITALS_WHERE =
    "an EU instrument's recitals sit at their own paths (division/1, division/2, …) or have none";
  const ATTACHMENTS_WHERE =
    'each attachment sits at a path of its own (attachment/1, attachment/2, …)';
  /** The read each refusal names, whose outline lists the paths inside the refused provision. */
  const itemOutline = (item: string) =>
    `uklaw_get_document with item ${item} and no provision lists their paths in the item's outline`;
  const introductionOutline = (item: string) =>
    `uklaw_get_document with item ${item} and provision introduction lists their paths in its outline`;
  const attachmentsOutline = (item: string) =>
    `uklaw_get_document with item ${item} and no provision lists their paths at the end of the item's outline`;
  const refusalHint = (item: string, provision: string, listedBy: string) =>
    `Call uklaw_get_amendments without provision to list every effect on ${item}, or pass one provision inside ${provision}: ${listedBy}. When that read returns text rather than an outline, it lists no paths: call without provision.`;

  it.each([
    [
      'body',
      { item: 'ukpga/2006/46', provision: 'body' },
      'ukpga/2006/46',
      'body',
      BODY_WHERE,
      itemOutline('ukpga/2006/46'),
    ],
    [
      'Body, as shorthand',
      { item: 'ukpga/2006/46', provision: 'Body' },
      'ukpga/2006/46',
      'body',
      BODY_WHERE,
      itemOutline('ukpga/2006/46'),
    ],
    [
      'body in an item URI',
      { item: 'https://www.legislation.gov.uk/ukpga/2006/46/body', status: 'unapplied' },
      'ukpga/2006/46',
      'body',
      BODY_WHERE,
      itemOutline('ukpga/2006/46'),
    ],
    [
      'body of an EU instrument',
      { item: 'eur/2016/679', provision: 'body' },
      'eur/2016/679',
      'body',
      BODY_WHERE,
      itemOutline('eur/2016/679'),
    ],
    [
      'introduction of an EU instrument',
      { item: 'eur/2016/679', provision: 'introduction' },
      'eur/2016/679',
      'introduction',
      RECITALS_WHERE,
      introductionOutline('eur/2016/679'),
    ],
    [
      'attachments',
      { item: 'eur/2011/1007', provision: 'attachments' },
      'eur/2011/1007',
      'attachments',
      ATTACHMENTS_WHERE,
      attachmentsOutline('eur/2011/1007'),
    ],
  ] as [string, AmendmentsInput, string, string, string, string][])(
    '%s fails invalid_provision before any request, naming the calls that answer, on both surfaces',
    async (_case, input, item, provision, where, listedBy) => {
      const up = createUpstream([]);
      const result = await runToolContract(getAmendmentsTool, input);
      expect(up.paths()).toEqual([]);
      expect(up.unhandled).toEqual([]);
      const error = errorOf(result);
      const message = `provision ${provision} names no path the provisions inside it sit under: ${where}. Effects name those paths, never ${provision}, so none can be matched to it.`;
      const hint = refusalHint(item, provision, listedBy);
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data?.reason).toBe('invalid_provision');
      expect(error.message).toBe(message);
      expect(error.data?.recovery).toEqual({ hint });
      const text = contentText(result);
      expect(text).toContain(message);
      expect(text).toContain(hint);
    },
  );

  it('the calls a refused body names answer: the whole list, and a provision inside the body', async () => {
    const scan = '/changes/unapplied/affected/ukpga/2006/46/data.feed?results-count=500';
    createUpstream(routes([scan, feed('changes-unapplied-affected-ukpga-2006-46.feed')]));
    const whole = await amendments({ item: 'ukpga/2006/46', status: 'unapplied', limit: 500 });
    expect(whole.output.effects).toHaveLength(45);
    const inside = await amendments({
      item: 'ukpga/2006/46',
      provision: 'section/155',
      status: 'unapplied',
    });
    expect(inside.output.effects.map((e) => e.affected.provisions_label)).toEqual([
      'Act',
      'Act',
      's. 155',
    ]);
  });

  /** Each refusal's hint followed as written: the uklaw_get_document read it names, then a listed path passed back as provision. */
  describe('the read a refusal names, followed past its first hop', () => {
    /** The uklaw_get_document input a hint names; fails when it names none. */
    function namedRead(hint: string): { item: string; provision?: string } {
      const m = /uklaw_get_document with item (\S+) and (?:no provision|provision (\S+))/.exec(
        hint,
      );
      if (!m) throw new Error(`the hint names no uklaw_get_document read: ${hint}`);
      return { item: m[1] as string, ...(m[2] ? { provision: m[2] } : {}) };
    }

    async function refusalOf(input: AmendmentsInput): Promise<string> {
      const result = await runToolContract(getAmendmentsTool, input);
      const recovery = errorOf(result).data?.recovery as { hint: string };
      expect(contentText(result)).toContain(recovery.hint);
      return recovery.hint;
    }

    /** Every entry of the read's outline, window by window, with the content[] text of each window. */
    async function outlineOf(read: { item: string; provision?: string }) {
      const paths: string[] = [];
      const texts: string[] = [];
      for (let offset = 0; ; offset += 100) {
        const page = await runToolContract(getDocumentTool, { ...read, outline_offset: offset });
        const s = page.structuredContent as { kind: string; outline?: { provision: string }[] };
        expect(s.kind).toBe('outline');
        paths.push(...(s.outline ?? []).map((o) => o.provision));
        texts.push(contentText(page));
        if ((s.outline ?? []).length < 100) return { paths, texts };
      }
    }

    it("body: the item's outline lists the Parts inside it, and one passed back matches its effects, on both surfaces", async () => {
      const CONTENTS = '/ukpga/2018/12/contents/data.xml';
      /** The recorded feed is a three-entry page linking a next one; an empty page ends the scan. */
      const up = createUpstream(
        routes(
          [CONTENTS, clml('ukpga-2018-12-contents.xml')],
          [SCAN, feed('changes-unapplied-affected-ukpga-2018-12.feed')],
          [`${SCAN}&page=2`, feed('changes-empty.feed')],
        ),
      );
      const read = namedRead(await refusalOf({ item: 'ukpga/2018/12', provision: 'body' }));
      expect(read).toEqual({ item: 'ukpga/2018/12' });
      const { paths, texts } = await outlineOf(read);
      expect(paths).toContain('part/5');
      expect(texts.join('\n')).toContain('- `part/5` Part 5');
      const { output } = await amendments({
        item: 'ukpga/2018/12',
        provision: 'part/5',
        status: 'unapplied',
      });
      expect(output.query.provision).toBe('part/5');
      expect(output.effects.map((e) => e.affected.provisions_label)).toContain('Pt. 5 heading');
      expect(up.paths()).toEqual([CONTENTS, SCAN, `${SCAN}&page=2`]);
    });

    it("an EU instrument's introduction: a read of it outlines its recitals, and one passed back is accepted, on both surfaces", async () => {
      const INTRODUCTION = '/eur/2016/679/introduction/data.xml';
      const GDPR_SCAN = '/changes/unapplied/affected/eur/2016/679/data.feed?results-count=500';
      const up = createUpstream(
        routes(
          [INTRODUCTION, clml('eur-2016-679-introduction.xml')],
          [GDPR_SCAN, feed('changes-empty.feed')],
        ),
      );
      const read = namedRead(await refusalOf({ item: 'eur/2016/679', provision: 'introduction' }));
      expect(read).toEqual({ item: 'eur/2016/679', provision: 'introduction' });
      const { paths, texts } = await outlineOf(read);
      expect(paths).toEqual(Array.from({ length: 173 }, (_, i) => `division/${i + 1}`));
      expect(texts[0]).toContain('- `division/1` ');
      const { output } = await amendments({
        item: 'eur/2016/679',
        provision: 'division/1',
        status: 'unapplied',
      });
      expect(output.query.provision).toBe('division/1');
      expect(up.paths()).toEqual([INTRODUCTION, GDPR_SCAN]);
    });

    it('an introduction whose recitals have no paths is read as text, and the call without provision answers', async () => {
      const INTRODUCTION = '/eur/2006/1907/introduction/data.xml';
      const REACH_FEED = '/changes/unapplied/affected/eur/2006/1907/data.feed';
      createUpstream(
        routes(
          [INTRODUCTION, clml('eur-2006-1907-introduction.xml')],
          [`${REACH_FEED}?results-count=500`, feed('changes-empty.feed')],
          [`${REACH_FEED}?results-count=20`, feed('changes-empty.feed')],
        ),
      );
      const hint = await refusalOf({ item: 'eur/2006/1907', provision: 'introduction' });
      const result = await runToolContract(getDocumentTool, namedRead(hint));
      const s = result.structuredContent as { kind: string; outline?: unknown[]; text?: string };
      expect(s.kind).toBe('full');
      expect(s).not.toHaveProperty('outline');
      expect(s.text).toContain('(1)');
      expect(hint).toContain('When that read returns text rather than an outline');
      const { output } = await amendments({ item: 'eur/2006/1907', status: 'unapplied' });
      expect(output.query).not.toHaveProperty('provision');
      expect(output.total).toBe(0);
    });

    it("attachments: the end of the item's outline lists them, and one passed back is accepted, on both surfaces", async () => {
      const CONTENTS = '/eur/2011/1007/contents/data.xml';
      const TEXTILE_SCAN = '/changes/unapplied/affected/eur/2011/1007/data.feed?results-count=500';
      const up = createUpstream(
        routes(
          [CONTENTS, clml('eur-2011-1007-contents.xml')],
          [TEXTILE_SCAN, feed('changes-empty.feed')],
        ),
      );
      const read = namedRead(await refusalOf({ item: 'eur/2011/1007', provision: 'attachments' }));
      expect(read).toEqual({ item: 'eur/2011/1007' });
      const { paths, texts } = await outlineOf(read);
      expect(paths).toHaveLength(460);
      expect(paths.filter((p) => p.startsWith('attachment'))).toEqual(['attachment/1']);
      expect(paths.at(-1)).toBe('attachment/1');
      expect(texts.at(-1)).toContain('- `attachment/1` ');
      const { output } = await amendments({
        item: 'eur/2011/1007',
        provision: 'attachment/1',
        status: 'unapplied',
      });
      expect(output.query.provision).toBe('attachment/1');
      expect(up.paths()).toEqual([CONTENTS, TEXTILE_SCAN]);
    });
  });

  it.each(['ukpga/2006/46', 'uksi/2019/419'])(
    'keeps introduction on %s, UK legislation holding no provision under it, as a provision',
    async (item) => {
      const scan = `/changes/unapplied/affected/${item}/data.feed?results-count=500`;
      const up = createUpstream(routes([scan, feed('changes-empty.feed')]));
      const { output } = await amendments({ item, provision: 'introduction', status: 'unapplied' });
      expect(up.paths()).toEqual([scan]);
      expect(output.query.provision).toBe('introduction');
    },
  );

  it.each([
    ['affected', 'ukpga/2025/18/section/103', 'section/103', 'affecting'],
    [
      'affected',
      'https://www.legislation.gov.uk/id/ukpga/2025/18/section/103',
      'section/103',
      'affecting',
    ],
    ['affecting', 'uksi/2019/419/regulation/5/2', 'regulation/5/2', 'affected'],
  ] as const)(
    'direction %s: counterpart %s carrying a provision fails invalid_item, not a whole-Act query, on both surfaces',
    async (direction, counterpart, provision, side) => {
      const up = createUpstream([]);
      const result = await runToolContract(getAmendmentsTool, {
        item: 'ukpga/2018/12',
        direction,
        counterpart,
        limit: 2,
      });
      expect(up.paths()).toEqual([]);
      expect(up.unhandled).toEqual([]);
      const error = errorOf(result);
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data?.reason).toBe('invalid_item');
      const item = counterpart.includes('uksi') ? 'uksi/2019/419' : 'ukpga/2025/18';
      const message = `counterpart "${counterpart}" names a provision (${provision}); counterpart takes an item path, and legislation.gov.uk cannot filter effects by the counterpart's provision.`;
      const hint = `Pass counterpart "${item}" and read the counterpart's provisions in each effect's ${side}.provisions; provision filters on item's side only.`;
      expect(error.message).toBe(message);
      expect(error.data?.recovery).toEqual({ hint });
      const text = contentText(result);
      expect(text).toContain(message);
      expect(text).toContain(hint);
    },
  );

  const LPA = 'ukpga/Geo5/15-16/20';
  const BY_CALENDAR_YEAR =
    "legislation.gov.uk's changes feeds index effects by calendar year and chapter number, so they cannot be queried by this path.";
  const PRE_1994 =
    'Effects are normally recorded only from amending legislation of 1994 onwards (uklaw_list_reference topic coverage), so the changes feeds hold few or none made by a pre-1963 Act.';
  const LPA_MESSAGE = `item "${LPA}" addresses a pre-1963 Act by regnal year; ${BY_CALENDAR_YEAR}`;
  /** Which effects at the calendar-year path are the Act's: upstream records some of them there, and another Act can share it. */
  const onAct = (regnal: string) =>
    `An effect is on ${regnal} when its affected.item is ${regnal} or its provision URIs sit under it; one naming only the calendar-year path may be on another Act, as two sessions sitting in one calendar year can share a chapter number.`;
  const ON_SESSION =
    'An effect is on an Act of the session when its affected.item or its provision URIs sit under aep/Ann/6/; one naming only a calendar-year path may be on an Act of another session.';
  const LPA_CALENDAR = `Call uklaw_get_amendments with item ukpga/YYYY/20, where YYYY is the calendar year uklaw_get_document reports as item.year for ${LPA}. ${onAct(LPA)}`;
  const VICT_MESSAGE = `counterpart "ukpga/Vict/24-25/100" addresses a pre-1963 Act by regnal year; ${BY_CALENDAR_YEAR}`;
  const ELIZ_MESSAGE = `counterpart "ukpga/Eliz2/3-4" addresses the Acts of a pre-1963 session by regnal year; ${BY_CALENDAR_YEAR}`;

  it.each([
    ['item, direction affected', { item: LPA, limit: 2 }, LPA_MESSAGE, LPA_CALENDAR],
    [
      'item as its URI',
      { item: `https://www.legislation.gov.uk/id/${LPA}` },
      LPA_MESSAGE,
      LPA_CALENDAR,
    ],
    [
      'item with provision',
      { item: LPA, provision: 'section/1' },
      LPA_MESSAGE,
      `Call uklaw_get_amendments with item ukpga/YYYY/20 and provision section/1, where YYYY is the calendar year uklaw_get_document reports as item.year for ${LPA}. ${onAct(LPA)}`,
    ],
    // The route leaves out a provision no effect names, which the calendar-year call would refuse.
    ['item with provision body', { item: LPA, provision: 'body' }, LPA_MESSAGE, LPA_CALENDAR],
    [
      'partial item with provision',
      { item: 'aep/Ann/6', provision: 'section/1' },
      `item "aep/Ann/6" addresses the Acts of a pre-1963 session by regnal year; ${BY_CALENDAR_YEAR}`,
      `Call uklaw_get_amendments with item aep/YYYY for each calendar year the session aep/Ann/6 sat in (uklaw_get_document reports item.year for any Act of it). ${ON_SESSION} provision filters one Act: pass it with that Act's calendar-year path, aep/YYYY/{number}.`,
    ],
    [
      'item in a session two monarchs shared',
      { item: 'ukpga/Edw8and1Geo6/1/6' },
      `item "ukpga/Edw8and1Geo6/1/6" addresses a pre-1963 Act by regnal year; ${BY_CALENDAR_YEAR}`,
      `Call uklaw_get_amendments with item ukpga/YYYY/6, where YYYY is the calendar year uklaw_get_document reports as item.year for ukpga/Edw8and1Geo6/1/6. ${onAct('ukpga/Edw8and1Geo6/1/6')}`,
    ],
    [
      'item, direction affecting',
      { item: LPA, direction: 'affecting' },
      LPA_MESSAGE,
      `${PRE_1994} To see what ${LPA} changed, call uklaw_get_amendments on the amended item (direction affected) and keep the effects whose affecting.item is ${LPA}, or read that item's annotations with uklaw_get_document.`,
    ],
    [
      'partial item',
      { item: 'aep/Ann/6' },
      `item "aep/Ann/6" addresses the Acts of a pre-1963 session by regnal year; ${BY_CALENDAR_YEAR}`,
      `Call uklaw_get_amendments with item aep/YYYY for each calendar year the session aep/Ann/6 sat in (uklaw_get_document reports item.year for any Act of it). ${ON_SESSION}`,
    ],
    [
      'counterpart, direction affected',
      { item: 'ukpga/2018/12', counterpart: 'ukpga/Vict/24-25/100' },
      VICT_MESSAGE,
      `${PRE_1994} Call again without counterpart and keep the effects whose affecting.item is ukpga/Vict/24-25/100.`,
    ],
    [
      'counterpart, direction affecting',
      { item: 'ukpga/2018/12', direction: 'affecting', counterpart: 'ukpga/Vict/24-25/100' },
      VICT_MESSAGE,
      'Call again without counterpart. An effect is on ukpga/Vict/24-25/100 when its affected.item is ukpga/Vict/24-25/100 or its provision URIs sit under it; one naming only its calendar-year path (uklaw_get_document reports item.year) may be on another Act, as two sessions sitting in one calendar year can share a chapter number.',
    ],
    [
      'partial counterpart, direction affected',
      { item: 'ukpga/2018/12', counterpart: 'ukpga/Eliz2/3-4' },
      ELIZ_MESSAGE,
      `${PRE_1994} Call again without counterpart and keep the effects whose affecting.item starts with ukpga/Eliz2/3-4/.`,
    ],
    [
      'partial counterpart, direction affecting',
      { item: 'ukpga/2018/12', direction: 'affecting', counterpart: 'ukpga/Eliz2/3-4' },
      ELIZ_MESSAGE,
      'Call again without counterpart. An effect is on an Act of the session when its affected.item or its provision URIs sit under ukpga/Eliz2/3-4/; one naming only a calendar-year path of a year the session sat in may be on an Act of another session.',
    ],
  ] as [string, AmendmentsInput, string, string][])(
    '%s: a regnal path fails regnal_item before any request, on both surfaces',
    async (_case, input, message, hint) => {
      const up = createUpstream([]);
      const result = await runToolContract(getAmendmentsTool, input);
      expect(up.unhandled).toEqual([]);
      expect(up.paths()).toEqual([]);
      const error = errorOf(result);
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data?.reason).toBe('regnal_item');
      expect(error.message).toBe(message);
      expect(error.data?.recovery).toEqual({ hint });
      const text = contentText(result);
      expect(text).toContain(message);
      expect(text).toContain(hint);
    },
  );

  it('the calendar-year path a regnal_item recovery names lists the regnal Act’s effects', async () => {
    const path = '/changes/affected/ukpga/1925/20/data.feed?results-count=2';
    const up = createUpstream(routes([path, feed('changes-affected-ukpga-1925-20.feed')]));
    const { output } = await amendments({ item: 'ukpga/1925/20', limit: 2 });
    expect(up.paths()).toEqual([path]);
    expect(output.total).toBe(277);
    expect(output.effects.map((e) => e.affected.item)).toEqual([LPA, LPA]);
  });

  const DRAFT_ITEM_HINT =
    "Once made, an instrument is published under its own path with a calendar year and number: find it by title with uklaw_search_legislation (types secondary) and pass that path as item. uklaw_get_document reads a draft's own text.";

  it.each([
    [{ item: 'ukdsi/2026/9780348287233' }, 'item "ukdsi/2026/9780348287233"', DRAFT_ITEM_HINT],
    [
      { item: 'ukdsi/2026/9780348287233', direction: 'affecting' },
      'item "ukdsi/2026/9780348287233"',
      DRAFT_ITEM_HINT,
    ],
    [{ item: 'sdsi/2026' }, 'item "sdsi/2026"', DRAFT_ITEM_HINT],
    [
      { item: 'ukdsi/2026/9780348287233', provision: 'body' },
      'item "ukdsi/2026/9780348287233"',
      DRAFT_ITEM_HINT,
    ],
    [{ item: 'nidsr' }, 'item "nidsr"', DRAFT_ITEM_HINT],
    [
      { item: 'ukpga/2018/12', counterpart: 'ukdsi/2026/9780348287233' },
      'counterpart "ukdsi/2026/9780348287233"',
      'Call again without counterpart, or once the instrument is made pass its own path as counterpart: find it by title with uklaw_search_legislation (types secondary).',
    ],
  ] as [AmendmentsInput, string, string][])(
    '%j fails draft_item before any request, on both surfaces',
    async (input, subject, hint) => {
      const up = createUpstream([]);
      const result = await runToolContract(getAmendmentsTool, input);
      expect(up.unhandled).toEqual([]);
      expect(up.paths()).toEqual([]);
      const error = errorOf(result);
      const message = `${subject} is draft legislation; legislation.gov.uk's changes feeds do not index drafts: a draft is not amended, and amends nothing, until it is made.`;
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data?.reason).toBe('draft_item');
      expect(error.message).toBe(message);
      expect(error.data?.recovery).toEqual({ hint });
      const text = contentText(result);
      expect(text).toContain(message);
      expect(text).toContain(hint);
    },
  );

  it('a changes-feed 404 fails filter_refused with its recovery, not an empty list', async () => {
    createUpstream(routes([AFFECTED, status(404)]));
    const result = await runToolContract(getAmendmentsTool, { item: 'ukpga/2018/12', limit: 3 });
    expect(errorOf(result)).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'filter_refused',
        status: 404,
        recovery: {
          hint: getAmendmentsTool.errors?.find((e) => e.reason === 'filter_refused')?.recovery,
        },
      },
    });
  });

  it.each([
    [{ item: 'ukpga/1996/62', direction: 'affecting' }, 'ukpga/1996/62'],
    [{ item: 'ukpga/2001/16', direction: 'affecting', status: 'unapplied' }, 'ukpga/2001/16'],
    [{ item: 'ukpga/1996', direction: 'affecting' }, 'ukpga/1996'],
    [
      { item: 'uksi/2001/1149', direction: 'affecting', provision: 'regulation/2' },
      'uksi/2001/1149',
    ],
  ] as [AmendmentsInput, string][])(
    'direction affecting on %j without a counterpart fails filter_refused before any request, routing in one hop, on both surfaces',
    async (input, path) => {
      const up = createUpstream([]);
      const result = await runToolContract(getAmendmentsTool, input);
      expect(up.paths()).toEqual([]);
      expect(up.unhandled).toEqual([]);
      const error = errorOf(result);
      const message = `legislation.gov.uk refuses every changes feed whose affecting item is dated 2001 or earlier, so it cannot list the effects ${path} made.`;
      const hint = `Call uklaw_get_amendments with the amended item as item and counterpart ${path}: the effects ${path} made on it are matched over that item's own feed.`;
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data?.reason).toBe('filter_refused');
      expect(error.message).toBe(message);
      expect(error.data?.recovery).toEqual({ hint });
      const text = contentText(result);
      expect(text).toContain(message);
      expect(text).toContain(hint);
    },
  );

  it('the route a direction-affecting refusal names answers', async () => {
    const up = createUpstream(
      routes([
        '/changes/affected/ukpga/1968/60/data.feed?results-count=500',
        feed('changes-affected-ukpga-1968-60.feed'),
      ]),
    );
    const { output } = await amendments({ item: 'ukpga/1968/60', counterpart: 'ukpga/1996/62' });
    expect(up.paths()).toHaveLength(1);
    expect(output.effects.map((e) => e.affecting.item)).toEqual(['ukpga/1996/62', 'ukpga/1996/62']);
  });

  it('direction affecting on an item dated 2002 keeps its own affecting feed', async () => {
    const path = '/changes/affecting/ukpga/2002/1/data.feed?results-count=20';
    const up = createUpstream(routes([path, feed('changes-empty.feed')]));
    const { output } = await amendments({ item: 'ukpga/2002/1', direction: 'affecting' });
    expect(up.paths()).toEqual([path]);
    expect(output.total).toBe(0);
  });

  it('rejects a cursor minted for a different query (status, limit or provision changed)', async () => {
    createUpstream(routes([AFFECTED, feed('changes-affected-ukpga-2018-12.feed')]));
    const { output } = await amendments({ item: 'ukpga/2018/12', limit: 3 });
    const cursor = output.next_cursor as string;
    for (const changed of [
      { item: 'ukpga/2018/12', limit: 3, status: 'unapplied' },
      { item: 'ukpga/2018/12', limit: 4 },
      { item: 'ukpga/2018/12', limit: 3, provision: 'section/45' },
      { item: 'ukpga/2018/12', limit: 3, direction: 'affecting' },
    ] as AmendmentsInput[]) {
      await expect(failure({ ...changed, cursor })).resolves.toMatchObject({
        data: { reason: 'invalid_cursor' },
      });
    }
  });

  it('resumes a cursor 0.2.1 minted at limit 20, reading the next page', async () => {
    const up = createUpstream(
      routes(
        [PAGED, feed('changes-unapplied-scan-page-1.feed')],
        [`${PAGED}&page=2`, feed('changes-unapplied-scan-page-2.feed')],
      ),
    );
    const base = { item: 'ukpga/2018/12', status: 'unapplied', limit: 20 } as const;
    expect((await amendments(base)).output.next_cursor).toBe(CURSOR_0_2_1);
    const { output } = await amendments({ ...base, cursor: CURSOR_0_2_1 });
    expect(up.paths()).toEqual([PAGED, `${PAGED}&page=2`]);
    expect(output.effects).toHaveLength(6);
  });

  it('rejects a cursor holding a position no call over its query produces, before any request', async () => {
    createUpstream([
      ...routes([AFFECTED, feed('changes-affected-ukpga-2018-12.feed')]),
      ...scanRoutes(),
    ]);
    const plain: AmendmentsInput = { item: 'ukpga/2018/12', limit: 3 };
    const scan: AmendmentsInput = {
      item: 'ukpga/2018/12',
      provision: 'section/45',
      status: 'unapplied',
      limit: 2,
    };
    const plainCursor = (await amendments(plain)).output.next_cursor as string;
    const scanCursor = (await amendments(scan)).output.next_cursor as string;
    const forged: [AmendmentsInput, string, Record<string, unknown>][] = [
      [plain, plainCursor, { p: Number.MAX_SAFE_INTEGER }],
      [plain, plainCursor, { p: 10_001 }],
      // A plain page reads `limit` effects; a scan page holds 500.
      [plain, plainCursor, { o: 3 }],
      [scan, scanCursor, { o: 500 }],
      [scan, scanCursor, { p: 10_001 }],
      // Only a Publication Log day walk carries a day.
      [scan, scanCursor, { d: '2026-09-24' }],
    ];
    for (const [input, cursor, change] of forged) {
      const up = createUpstream([]);
      await expect(
        failure({ ...input, cursor: forgeCursor(cursor, change) }),
      ).resolves.toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'invalid_cursor' },
      });
      expect(up.paths()).toEqual([]);
    }
  });

  it('maps a 403 to upstream_refused', async () => {
    createUpstream(routes([AFFECTED, status(403)]));
    await expect(failure({ item: 'ukpga/2018/12', limit: 3 })).resolves.toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'upstream_refused' },
    });
  });

  it.each([
    [{ item: 'ukpga/2018/12', limit: 3 }],
    [{ item: 'ukpga/2018/12', provision: 'section/45', status: 'unapplied' }],
  ] as [AmendmentsInput][])(
    'fails pacer_shed when the first request of %j cannot start',
    async (input) => {
      createUpstream(
        [...routes([AFFECTED, feed('changes-affected-ukpga-2018-12.feed')]), ...scanRoutes()],
        {
          pacer: await gatedPacer(0),
        },
      );
      await expect(failure(input)).resolves.toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'pacer_shed' },
      });
    },
  );

  it.each([
    { item: 'Data Protection Act 2018' },
    { item: '' },
    { item: 'ukpga/2018/12', counterpart: 'Data Protection Act' },
    { item: 'ukpga/2018/12', provision: '§ 45' },
    { item: 'ukpga/2018/12', provision: 's. 45, 46' },
    { item: 'ukpga/2018/12', cursor: 'abc+def=' },
    { item: 'ukpga/2018/12', direction: 'both' },
    { item: 'ukpga/2018/12', status: 'pending' },
    { item: 'ukpga/2018/12', limit: 0 },
    { item: 'ukpga/2018/12', limit: -1 },
    { item: 'ukpga/2018/12', limit: 1.5 },
  ])('rejects %j at the schema', async (input) => {
    createUpstream([]);
    const error = errorOf(await runToolContract(getAmendmentsTool, input as AmendmentsInput));
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.data?.reason).toBe('invalid_arguments');
  });
});

describe('limit cap and clamp', () => {
  const AFFECTED_500 = '/changes/affected/ukpga/2018/12/data.feed?results-count=500';
  const MORE = 'More effects remain: call again with cursor set to next_cursor.';

  it('requests 500 effects for limit 500, with no clamp sentence, on both surfaces', async () => {
    const up = createUpstream(routes([AFFECTED_500, feed('changes-affected-ukpga-2018-12.feed')]));
    const result = await runToolContract(getAmendmentsTool, { item: 'ukpga/2018/12', limit: 500 });
    expect(up.paths()).toEqual([AFFECTED_500]);
    expect(result.structuredContent).toMatchObject({ cap: 500, notice: MORE });
    expect(contentText(result)).toContain('**cap:** 500');
  });

  it('serves limit 501 at 500, the clamp sentence joined to the capped-page notice, on both surfaces', async () => {
    const up = createUpstream(routes([AFFECTED_500, feed('changes-affected-ukpga-2018-12.feed')]));
    const result = await runToolContract(getAmendmentsTool, { item: 'ukpga/2018/12', limit: 501 });
    expect(up.paths()).toEqual([AFFECTED_500]);
    const notice = `limit 501 is above the cap; 500 applied. ${MORE}`;
    expect(result.structuredContent).toMatchObject({ truncated: true, cap: 500, notice });
    const text = contentText(result);
    expect(text).toContain('**cap:** 500');
    expect(text).toContain(notice);
  });

  it('serves an over-cap limit on a final page with the clamp sentence alone, on both surfaces', async () => {
    createUpstream(routes([SCAN, feed('changes-unapplied-scan-page-4.feed')]));
    const result = await runToolContract(getAmendmentsTool, {
      item: 'ukpga/2018/12',
      status: 'unapplied',
      limit: 5000,
    });
    const notice = 'limit 5000 is above the cap; 500 applied.';
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured).toMatchObject({ has_more: false, notice });
    expect(structured).not.toHaveProperty('truncated');
    expect(contentText(result)).toContain(notice);
  });

  it('serves an over-cap limit on an empty feed with the clamp sentence first in its notice, on both surfaces', async () => {
    const path = '/changes/unapplied/affected/uksi/1980/2049/data.feed?results-count=500';
    createUpstream(routes([path, feed('changes-empty.feed')]));
    const result = await runToolContract(getAmendmentsTool, {
      item: 'uksi/1980/2049',
      status: 'unapplied',
      limit: 501,
    });
    const opening = 'limit 501 is above the cap; 500 applied. No effects matched.';
    expect((result.structuredContent as { notice: string }).notice.startsWith(opening)).toBe(true);
    expect(contentText(result)).toContain(opening);
  });

  it.each([
    [
      'with more to scan',
      { provision: 'section/26', limit: 1 },
      'limit 501 is above the cap; 500 applied. No further matches in the 23 effects scanned this call; call again with cursor set to next_cursor to scan further.',
    ],
    [
      'at the end of the feed',
      { provision: 'section/45' },
      'limit 501 is above the cap; 500 applied. No further matches: this call scanned the last 4 of 309 effects, so the scan is complete.',
    ],
  ] as [string, Partial<AmendmentsInput>, string][])(
    'opens the notice of a provision-scan continuation that finds no further matches %s with the clamp sentence, on both surfaces',
    async (_arm, first, opening) => {
      createUpstream(scanRoutes());
      const base = { item: 'ukpga/2018/12', status: 'unapplied' as const, ...first };
      const cursor = (await amendments(base)).output.next_cursor as string;
      const result = await runToolContract(getAmendmentsTool, { ...base, limit: 501, cursor });
      const structured = result.structuredContent as { effects: unknown[]; notice: string };
      expect(structured.effects).toEqual([]);
      expect(structured.notice.startsWith(opening)).toBe(true);
      expect(contentText(result)).toContain(opening);
    },
  );

  it('counts a clamped call under uklaw_get_amendments', async () => {
    createUpstream(routes([AFFECTED_500, feed('changes-affected-ukpga-2018-12.feed')]));
    clamped.add.mockClear();
    await amendments({ item: 'ukpga/2018/12', limit: 501 });
    expect(clamped.add).toHaveBeenCalledExactlyOnceWith(1, {
      'mcp.tool.name': 'uklaw_get_amendments',
    });
  });

  it('keys a clamped call’s cursor on the applied 500, so it continues at the cap or any limit above it', async () => {
    const up = createUpstream(
      routes(
        [AFFECTED_500, feed('changes-affected-ukpga-2018-12.feed')],
        [`${AFFECTED_500}&page=2`, feed('changes-affected-ukpga-2018-12.feed')],
      ),
    );
    const { output } = await amendments({ item: 'ukpga/2018/12', limit: 501 });
    for (const limit of [9999, 500]) {
      const next = await amendments({
        item: 'ukpga/2018/12',
        limit,
        cursor: output.next_cursor as string,
      });
      expect(next.output.effects.length).toBeGreaterThan(0);
    }
    // The second continuation reads page 2 from the response cache.
    expect(up.paths()).toEqual([AFFECTED_500, `${AFFECTED_500}&page=2`]);
  });

  it('holds a clamped plain page’s cursor offset below the applied 500, before any request', async () => {
    createUpstream(routes([AFFECTED_500, feed('changes-affected-ukpga-2018-12.feed')]));
    const input = { item: 'ukpga/2018/12', limit: 501 };
    const cursor = (await amendments(input)).output.next_cursor as string;
    const up = createUpstream([]);
    await expect(
      failure({ ...input, cursor: forgeCursor(cursor, { o: 500 }) }),
    ).resolves.toMatchObject({ data: { reason: 'invalid_cursor' } });
    expect(up.paths()).toEqual([]);
  });

  it.each([
    [
      500,
      'Scanned 24 of 309 effects this call; call again with cursor set to next_cursor to scan further.',
    ],
    [
      501,
      'limit 501 is above the cap; 500 applied. Scanned 24 of 309 effects this call; call again with cursor set to next_cursor to scan further.',
    ],
  ])(
    'a provision scan at limit %d still reads three 500-effect pages and returns its matches with next_cursor, on both surfaces',
    async (limit, notice) => {
      const up = createUpstream(scanRoutes());
      const result = await runToolContract(getAmendmentsTool, {
        item: 'ukpga/2018/12',
        provision: 'section/45',
        status: 'unapplied',
        limit,
      });
      expect(up.paths()).toEqual([SCAN, `${SCAN}&page=2`, `${SCAN}&page=3`]);
      const structured = result.structuredContent as z.output<typeof getAmendmentsTool.output> & {
        notice: string;
      };
      expect(structured).toMatchObject({
        has_more: true,
        next_cursor: expect.any(String),
        scan: { effects_scanned: 24, pages_scanned: 3, total_effects: 309 },
        notice,
      });
      expect(structured.effects.length).toBeLessThanOrEqual(500);
      expect(structured.effects.map((e) => e.affected.provisions_label).slice(0, 3)).toEqual([
        's. 45(2)(f)',
        's. 45(5)(c)(d)',
        's. 45(7)(b)',
      ]);
      expect(contentText(result)).toContain(notice);
    },
  );

  describe('an expired changes-feed page served when its revalidation is refused (Design Decision 38)', () => {
    const EMPTY_2049 = '/changes/unapplied/affected/uksi/1980/2049/data.feed?results-count=500';
    /** When a page fetched at the test clock's start with a 1 s max-age expired. */
    const EXPIRED = '2026-09-26T12:00:01Z';
    const disclosure = (path: string) =>
      `This result uses an expired cached copy that could not be revalidated, so it may be out of date: ${path} (expired ${EXPIRED}; legislation.gov.uk answered HTTP 429). Call again later for a fresh copy.`;
    /** The four recorded provision-scan pages, `page` among them cached for 1 s. */
    const scanExpiring = (page: number): Route[] =>
      [1, 2, 3, 4].map((n) => ({
        path: n === 1 ? SCAN : `${SCAN}&page=${n}`,
        respond: feed(`changes-unapplied-scan-page-${n}.feed`, n === page ? { maxAge: 1 } : {}),
      }));
    const scanBase = {
      item: 'ukpga/2018/12',
      provision: 'section/45',
      status: 'unapplied',
    } as const;

    it.each([
      [
        'a final page, alone',
        () => routes([SCAN, feed('changes-unapplied-scan-page-4.feed', { maxAge: 1 })]),
        { item: 'ukpga/2018/12', status: 'unapplied', limit: 500 },
        SCAN,
        undefined,
        false,
      ],
      [
        'a capped page, after the clamp and continuation sentences',
        () => routes([AFFECTED_500, feed('changes-affected-ukpga-2018-12.feed', { maxAge: 1 })]),
        { item: 'ukpga/2018/12', limit: 501 },
        AFFECTED_500,
        `limit 501 is above the cap; 500 applied. ${MORE}`,
        false,
      ],
      [
        'a feed with no effects, after the zero-match advice',
        () => routes([EMPTY_2049, feed('changes-empty.feed', { maxAge: 1 })]),
        { item: 'uksi/1980/2049', status: 'unapplied', limit: 500 },
        EMPTY_2049,
        'No effects matched.',
        false,
      ],
      [
        'a provision scan its request budget stopped, after the scan sentence',
        () => scanExpiring(1),
        { ...scanBase, limit: 500 },
        SCAN,
        'Scanned 24 of 309 effects this call; call again with cursor set to next_cursor to scan further.',
        false,
      ],
      [
        'a provision-scan continuation with no further matches, after the scan-complete sentence',
        () => scanExpiring(4),
        scanBase,
        `${SCAN}&page=4`,
        'No further matches: this call scanned the last 4 of 309 effects, so the scan is complete.',
        true,
      ],
    ] as [string, () => Route[], AmendmentsInput, string, string | undefined, boolean][])(
      'closes the notice of %s with the disclosure, on both surfaces',
      async (_branch, upstream, input, refused, opening, continued) => {
        const clock = testClock();
        const cache = new ResponseCache({ maxBytes: 64 * 1024 * 1024, now: clock.now });
        createUpstream(upstream(), { clock, cache });
        const call = continued
          ? { ...input, cursor: (await amendments(input)).output.next_cursor as string }
          : input;
        const first = await runToolContract(getAmendmentsTool, call);
        const before = (first.structuredContent as { notice?: string }).notice;
        if (opening === undefined) expect(before).toBeUndefined();
        else expect(before?.startsWith(opening)).toBe(true);
        clock.t += 2_000;
        const up = createUpstream(routes([refused, status(429)]), { clock, cache });
        const result = await runToolContract(getAmendmentsTool, call);
        expect(up.paths()).toEqual([refused]);
        const notice = before ? `${before} ${disclosure(refused)}` : disclosure(refused);
        expect(result.structuredContent).toEqual({
          ...(first.structuredContent as object),
          notice,
        });
        expect(contentText(result)).toContain(notice);
      },
    );
  });

  describe('strict (UK_LEGISLATION_CLAMP_LIMITS=false)', () => {
    beforeEach(() => setStrictLimits(true));
    afterEach(() => setStrictLimits(false));

    it('advertises maximum 500', () => {
      const schema = getAmendmentsTool.input['~standard'].jsonSchema.input({
        target: 'draft-2020-12',
      }) as { properties: { limit: Record<string, unknown> } };
      expect(schema.properties.limit).toMatchObject({ maximum: 500, minimum: 1, default: 20 });
    });

    it('serves limit 500', async () => {
      const up = createUpstream(
        routes([AFFECTED_500, feed('changes-affected-ukpga-2018-12.feed')]),
      );
      const result = await runToolContract(getAmendmentsTool, {
        item: 'ukpga/2018/12',
        limit: 500,
      });
      expect(result.isError).toBeFalsy();
      expect(up.paths()).toEqual([AFFECTED_500]);
    });

    it('rejects limit 501 at the schema naming the maximum, before any request', async () => {
      const up = createUpstream([]);
      const error = errorOf(
        await runToolContract(getAmendmentsTool, { item: 'ukpga/2018/12', limit: 501 }),
      );
      expect(error.data?.reason).toBe('invalid_arguments');
      expect(error.message).toBe(
        'Input validation error: Invalid arguments for tool uklaw_get_amendments: limit: Too big: expected number to be <=500',
      );
      expect(up.paths()).toEqual([]);
    });
  });
});

describe('both surfaces and enrichment', () => {
  it('the zero-result page (total 0) carries the notice and passes the enrichment parse', async () => {
    const path = '/changes/unapplied/affected/uksi/1980/2049/data.feed?results-count=20';
    createUpstream(routes([path, feed('changes-empty.feed')]));
    const result = await runToolContract(getAmendmentsTool, {
      item: 'uksi/1980/2049',
      status: 'unapplied',
    });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured).toMatchObject({ effects: [], total: 0, has_more: false });
    expect(structured).not.toHaveProperty('truncated');
    expect(structured).not.toHaveProperty('next_cursor');
    const notice = structured.notice as string;
    expect(notice).toContain('No effects matched.');
    expect(notice).toContain('confirm the item with uklaw_lookup_citation');
    expect(notice).toContain('from amending legislation of 1994 onwards');
    expect(notice).toContain('Retry with status "all".');
    const text = contentText(result);
    expect(text).toContain('## Effects on `uksi/1980/2049`');
    expect(text).toContain('**Total:** 0 · shown 0 · has_more: false');
    expect(text).toContain('No effects matched.');
  });

  it('an under-cap final page carries no truncation fields', async () => {
    createUpstream(
      routes(
        [PAGED, feed('changes-unapplied-scan-page-1.feed')],
        [`${PAGED}&page=2`, feed('changes-unapplied-scan-page-2.feed')],
        [`${PAGED}&page=3`, feed('changes-unapplied-scan-page-3.feed')],
        [`${PAGED}&page=4`, feed('changes-unapplied-scan-page-4.feed')],
      ),
    );
    const base = { item: 'ukpga/2018/12', status: 'unapplied' } as AmendmentsInput;
    let cursor = (await amendments(base)).output.next_cursor as string;
    cursor = (await amendments({ ...base, cursor })).output.next_cursor as string;
    cursor = (await amendments({ ...base, cursor })).output.next_cursor as string;
    const result = await runToolContract(getAmendmentsTool, { ...base, cursor });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured).toMatchObject({ total: 309, has_more: false });
    expect((structured.effects as unknown[]).length).toBe(4);
    for (const key of ['truncated', 'shown', 'cap', 'notice', 'next_cursor']) {
      expect(structured).not.toHaveProperty(key);
    }
  });

  it('a capped page renders every effect field and the cursor on the text surface', async () => {
    createUpstream(routes([AFFECTED, feed('changes-affected-ukpga-2018-12.feed')]));
    const result = await runToolContract(getAmendmentsTool, { item: 'ukpga/2018/12', limit: 3 });
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured).toMatchObject({
      truncated: true,
      shown: 3,
      cap: 3,
      notice: 'More effects remain: call again with cursor set to next_cursor.',
    });
    const text = contentText(result);
    expect(text).toContain('**Query:** direction affected · status all');
    expect(text).toContain(`next_cursor: \`${structured.next_cursor as string}\``);
    expect(text).toContain(
      '- **word substituted** — **outstanding** · applied: false · requires_applied: true',
    );
    expect(text).toContain(
      '  - Affected: Data Protection Act 2018 `ukpga/2018/12` <https://www.legislation.gov.uk/id/ukpga/2018/12> — s. 65 heading',
    );
    expect(text).toContain('  - In force: 2026-09-30, wholly in force, applied: false');
    expect(text).toContain(
      '  - Commencement authority: reg. 1(2) (https://www.legislation.gov.uk/id/uksi/2026/386/regulation/1/2)',
    );
    expect(text).toContain('  - Extent: same as affected');
    expect(text).toContain(ATTRIBUTION_LINES.ogl);
  });

  it('renders the scan coverage line', async () => {
    createUpstream(scanRoutes());
    const text = contentText(
      await runToolContract(getAmendmentsTool, {
        item: 'ukpga/2018/12',
        provision: 'section/45',
        status: 'unapplied',
      }),
    );
    expect(text).toContain('provision `section/45`');
    expect(text).toContain(
      '**Scan:** 24 of 309 effects held for the item scanned this call (3 page(s))',
    );
  });

  describe('count and scan lines', () => {
    const base = { item: 'ukpga/2018/12', status: 'unapplied' as const };
    const call = async (input: AmendmentsInput) => {
      const result = await runToolContract(getAmendmentsTool, input);
      const text = contentText(result);
      return {
        structured: result.structuredContent as Record<string, unknown>,
        text,
        lines: summaryLines(text),
      };
    };

    it('a filtered first page counts its matches and labels the item total as the item’s, never as a match count', async () => {
      createUpstream(scanRoutes());
      const { structured, text, lines } = await call({ ...base, provision: 'section/45' });
      expect(structured).toMatchObject({ total: 309, has_more: true });
      expect(lines.slice(1)).toEqual([
        {
          label: 'Matched this call:',
          line: `Matched this call: 3 · item total: 309 · has_more: true · next_cursor: ${structured.next_cursor as string}`,
        },
        {
          label: 'Scan:',
          line: 'Scan: 24 of 309 effects held for the item scanned this call (3 page(s))',
        },
      ]);
      expect(text).not.toContain('**Total:**');
    });

    it('a continuation page counts only this call’s matches and scan', async () => {
      createUpstream(scanRoutes());
      const input = { ...base, provision: 'section/71', limit: 5 };
      const first = await amendments(input);
      const { lines, text } = await call({ ...input, cursor: first.output.next_cursor as string });
      expect(lines.slice(1)).toEqual([
        {
          label: 'Matched this call:',
          line: 'Matched this call: 1 · item total: 309 · has_more: false',
        },
        {
          label: 'Scan:',
          line: 'Scan: 4 of 309 effects held for the item scanned this call (1 page(s))',
        },
      ]);
      expect(text).not.toContain('**Total:**');
    });

    it('a limit-capped filtered page agrees with the truncation trailer, which carries no total', async () => {
      createUpstream(scanRoutes());
      const { structured, text, lines } = await call({
        ...base,
        provision: 'section/45',
        limit: 2,
      });
      expect(structured).toMatchObject({ truncated: true, shown: 2, cap: 2 });
      expect(lines.slice(1)).toEqual([
        {
          label: 'Matched this call:',
          line: `Matched this call: 2 · item total: 309 · has_more: true · next_cursor: ${structured.next_cursor as string}`,
        },
        {
          label: 'Scan:',
          line: 'Scan: 8 of 309 effects held for the item scanned this call (1 page(s))',
        },
      ]);
      expect(text).toContain('**shown:** 2');
      expect(text).toContain('**cap:** 2');
      expect(text).not.toMatch(/\*\*total:\*\*/i);
    });

    it('a filtered read with no match renders Matched this call: 0', async () => {
      createUpstream(routes([SCAN, feed('changes-unapplied-scan-page-4.feed')]));
      const { lines, text } = await call({ ...base, provision: 'section/45' });
      expect(lines.slice(1)).toEqual([
        {
          label: 'Matched this call:',
          line: 'Matched this call: 0 · item total: 309 · has_more: false',
        },
        {
          label: 'Scan:',
          line: 'Scan: 4 of 309 effects held for the item scanned this call (1 page(s))',
        },
      ]);
      expect(text).not.toContain('**Total:**');
    });

    it('an unfiltered read keeps the Total line, the query’s own match count, and no Scan line', async () => {
      createUpstream(routes([PAGED, feed('changes-unapplied-scan-page-1.feed')]));
      const { structured, lines } = await call(base);
      expect(lines.slice(1)).toEqual([
        {
          label: 'Total:',
          line: `Total: 309 · shown 12 · has_more: true · next_cursor: ${structured.next_cursor as string}`,
        },
      ]);
    });
  });

  it('returns a declared reason in the error envelope', async () => {
    createUpstream([]);
    const result = await runToolContract(getAmendmentsTool, {
      item: 'ukpga/2018',
      provision: 's. 45',
    });
    expect(errorOf(result).data?.reason).toBe('provision_needs_full_item');
  });
});
