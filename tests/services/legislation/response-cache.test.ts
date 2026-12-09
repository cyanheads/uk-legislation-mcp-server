/**
 * @fileoverview Tests for the process-level response cache: freshness by the
 * injected clock, LRU eviction by the bytes entries hold in memory (a string's
 * characters at one or two bytes each), renewal after a 304, clearing, and the
 * state kept on an entry: counted in the bound, kept by a renewal, dropped by
 * a store or an eviction.
 * @module tests/services/legislation/response-cache.test
 */

import { describe, expect, it } from 'vitest';
import {
  type CachedResponse,
  ResponseCache,
  stringBytes,
} from '@/services/legislation/response-cache.js';
import { testClock } from '../../helpers/upstream.js';

const entry = (body: string, expiresAt: number): CachedResponse => ({
  status: 200,
  body,
  expiresAt,
});

describe('ResponseCache', () => {
  it('reports freshness against the injected clock', () => {
    const clock = testClock();
    const cache = new ResponseCache({ maxBytes: 10_000, now: clock.now });
    cache.set('/a', entry('A', clock.t + 1000));
    expect(cache.get('/a')).toEqual({ entry: entry('A', clock.t + 1000), fresh: true });
    clock.t += 1000;
    expect(cache.get('/a')?.fresh).toBe(false);
    expect(cache.get('/a')?.entry.body).toBe('A');
  });

  it('returns undefined for a missing key', () => {
    expect(new ResponseCache({ maxBytes: 1000 }).get('/nope')).toBeUndefined();
  });

  it('evicts least-recently-used entries past the byte bound', () => {
    const clock = testClock();
    // Each entry costs 256 bytes of overhead plus its URL and body.
    const cache = new ResponseCache({ maxBytes: 3 * (256 + 2 + 100), now: clock.now });
    const body = 'x'.repeat(100);
    cache.set('/a', entry(body, clock.t + 1));
    cache.set('/b', entry(body, clock.t + 1));
    cache.set('/c', entry(body, clock.t + 1));
    cache.get('/a');
    cache.set('/d', entry(body, clock.t + 1));
    expect(cache.get('/b')).toBeUndefined();
    expect(cache.get('/a')).toBeDefined();
    expect(cache.get('/c')).toBeDefined();
    expect(cache.get('/d')).toBeDefined();
  });

  it('never stores an entry larger than the whole bound', () => {
    const cache = new ResponseCache({ maxBytes: 300 });
    cache.set('/big', entry('x'.repeat(500), Number.MAX_SAFE_INTEGER));
    expect(cache.get('/big')).toBeUndefined();
  });

  it('replacing an entry does not double-count its bytes', () => {
    const cache = new ResponseCache({ maxBytes: 2 * (256 + 2 + 50) });
    cache.set('/a', entry('x'.repeat(50), Number.MAX_SAFE_INTEGER));
    cache.set('/a', entry('y'.repeat(50), Number.MAX_SAFE_INTEGER));
    cache.set('/b', entry('z'.repeat(50), Number.MAX_SAFE_INTEGER));
    expect(cache.get('/a')?.entry.body).toBe('y'.repeat(50));
    expect(cache.get('/b')).toBeDefined();
  });

  it('counts Location bytes for redirect entries', () => {
    const cache = new ResponseCache({ maxBytes: 256 + 2 + 10 });
    cache.set('/r', { status: 303, location: 'x'.repeat(20), expiresAt: Number.MAX_SAFE_INTEGER });
    expect(cache.get('/r')).toBeUndefined();
  });

  it('renews an entry after revalidation and ignores unknown keys', () => {
    const clock = testClock();
    const cache = new ResponseCache({ maxBytes: 10_000, now: clock.now });
    cache.set('/a', entry('A', clock.t - 1));
    expect(cache.get('/a')?.fresh).toBe(false);
    cache.renew('/a', clock.t + 60_000);
    expect(cache.get('/a')?.fresh).toBe(true);
    expect(() => cache.renew('/missing', 1)).not.toThrow();
  });

  it('clear drops every entry', () => {
    const cache = new ResponseCache({ maxBytes: 10_000 });
    cache.set('/a', entry('A', Number.MAX_SAFE_INTEGER));
    cache.clear();
    expect(cache.get('/a')).toBeUndefined();
  });

  it('charges a body of Latin-1 characters one byte a character', () => {
    /** Three 100-character bodies past U+007F and within U+00FF fill a bound of three entries exactly. */
    const cache = new ResponseCache({ maxBytes: 3 * (256 + 2 + 100) });
    const body = 'é'.repeat(100);
    for (const url of ['/a', '/b', '/c']) cache.set(url, entry(body, Number.MAX_SAFE_INTEGER));
    for (const url of ['/a', '/b', '/c']) expect(cache.get(url)?.entry.body).toBe(body);
  });

  it('charges a body holding one character past U+00FF two bytes for every character', () => {
    const wide = `ā${'x'.repeat(99)}`;
    const under = new ResponseCache({ maxBytes: 256 + 2 + 199 });
    under.set('/a', entry(wide, Number.MAX_SAFE_INTEGER));
    expect(under.get('/a')).toBeUndefined();
    const exact = new ResponseCache({ maxBytes: 256 + 2 + 200 });
    exact.set('/a', entry(wide, Number.MAX_SAFE_INTEGER));
    expect(exact.get('/a')?.entry.body).toBe(wide);
    /** A wide entry and a 100-character one, one byte short of both: the wide one goes first. */
    const pair = new ResponseCache({ maxBytes: 256 + 2 + 200 + 256 + 2 + 100 - 1 });
    pair.set('/a', entry(wide, Number.MAX_SAFE_INTEGER));
    pair.set('/b', entry('x'.repeat(100), Number.MAX_SAFE_INTEGER));
    expect(pair.get('/a')).toBeUndefined();
    expect(pair.get('/b')).toBeDefined();
  });
});

describe('stringBytes', () => {
  it('counts a character up to U+00FF at one byte and every character at two once one is past it', () => {
    expect(stringBytes('')).toBe(0);
    expect(stringBytes('abc')).toBe(3);
    expect(stringBytes('ÿé'.repeat(5))).toBe(10);
    expect(stringBytes('Ā')).toBe(2);
    expect(stringBytes(`${'x'.repeat(9)}–`)).toBe(20);
    expect(stringBytes('￿')).toBe(2);
    /** A character past U+FFFF is two UTF-16 code units. */
    expect(stringBytes('😀')).toBe(4);
  });
});

describe('ResponseCache — state kept on an entry', () => {
  /** One entry's bytes: the 256-byte overhead, a two-character URL and a 100-character body. */
  const ENTRY = 256 + 2 + 100;
  const body = (c: string) => c.repeat(100);
  const store = (cache: ResponseCache, url: string, c: string) =>
    cache.set(url, entry(body(c), Number.MAX_SAFE_INTEGER));
  const state = (bytes: number) => ({ bytes });

  it('returns the state while the entry holds the body it was kept for', () => {
    const cache = new ResponseCache({ maxBytes: 10 * ENTRY });
    store(cache, '/a', 'a');
    const kept = state(10);
    cache.keep('/a', body('a'), kept);
    expect(cache.derived('/a', body('a'))).toBe(kept);
    expect(cache.derived('/a', body('b'))).toBeUndefined();
    expect(cache.derived('/b', body('a'))).toBeUndefined();
  });

  it('keeps nothing on a missing entry, one holding another body, or one already holding state', () => {
    const cache = new ResponseCache({ maxBytes: 10 * ENTRY });
    cache.keep('/a', body('a'), state(10));
    expect(cache.get('/a')).toBeUndefined();
    store(cache, '/a', 'a');
    cache.keep('/a', body('b'), state(10));
    expect(cache.derived('/a', body('a'))).toBeUndefined();
    expect(cache.derived('/a', body('b'))).toBeUndefined();
    const first = state(10);
    cache.keep('/a', body('a'), first);
    cache.keep('/a', body('a'), state(20));
    expect(cache.derived('/a', body('a'))).toBe(first);
  });

  it('keeps nothing that would put the entry and its state over the bound on their own', () => {
    const cache = new ResponseCache({ maxBytes: ENTRY + 99 });
    store(cache, '/a', 'a');
    cache.keep('/a', body('a'), state(100));
    expect(cache.derived('/a', body('a'))).toBeUndefined();
    expect(cache.get('/a')?.entry.body).toBe(body('a'));
    const fits = state(99);
    cache.keep('/a', body('a'), fits);
    expect(cache.derived('/a', body('a'))).toBe(fits);
  });

  it('counts the state in the bound, evicting the least recently used other entries', () => {
    /** Three entries fill all but 299 bytes; 300 bytes of state on the newest push the oldest out. */
    const cache = new ResponseCache({ maxBytes: 3 * ENTRY + 299 });
    store(cache, '/a', 'a');
    store(cache, '/b', 'b');
    store(cache, '/c', 'c');
    const kept = state(300);
    cache.keep('/c', body('c'), kept);
    expect(cache.derived('/c', body('c'))).toBe(kept);
    expect(cache.get('/a')).toBeUndefined();
    expect(cache.get('/b')).toBeDefined();
  });

  it('marks the entry it keeps state on most recently used', () => {
    const cache = new ResponseCache({ maxBytes: 2 * ENTRY + 100 });
    store(cache, '/a', 'a');
    store(cache, '/b', 'b');
    const kept = state(100);
    cache.keep('/a', body('a'), kept);
    store(cache, '/c', 'c');
    expect(cache.get('/b')).toBeUndefined();
    expect(cache.derived('/a', body('a'))).toBe(kept);
    expect(cache.get('/c')).toBeDefined();
  });

  it('drops the state and its bytes when a store replaces the entry, the same body included', () => {
    /** Three entries fill the bound exactly: the state's 300 bytes must be gone for the third to fit. */
    const cache = new ResponseCache({ maxBytes: 3 * ENTRY });
    store(cache, '/a', 'a');
    cache.keep('/a', body('a'), state(300));
    store(cache, '/b', 'b');
    store(cache, '/a', 'a');
    expect(cache.derived('/a', body('a'))).toBeUndefined();
    store(cache, '/c', 'c');
    for (const url of ['/a', '/b', '/c']) expect(cache.get(url)).toBeDefined();
  });

  it('drops the state and its bytes with an evicted entry', () => {
    const cache = new ResponseCache({ maxBytes: 3 * ENTRY });
    store(cache, '/a', 'a');
    cache.keep('/a', body('a'), state(300));
    store(cache, '/b', 'b');
    store(cache, '/c', 'c');
    expect(cache.get('/a')).toBeUndefined();
    /** The entry and its 300 bytes of state both left: the re-stored entry fits beside the other two. */
    store(cache, '/a', 'a');
    expect(cache.derived('/a', body('a'))).toBeUndefined();
    for (const url of ['/a', '/b', '/c']) expect(cache.get(url)).toBeDefined();
  });

  it('keeps the state across a renewal', () => {
    const clock = testClock();
    const cache = new ResponseCache({ maxBytes: 10 * ENTRY, now: clock.now });
    cache.set('/a', entry(body('a'), clock.t - 1));
    const kept = state(10);
    cache.keep('/a', body('a'), kept);
    cache.renew('/a', clock.t + 60_000);
    expect(cache.get('/a')?.fresh).toBe(true);
    expect(cache.derived('/a', body('a'))).toBe(kept);
  });

  it('drops the state with every entry on clear', () => {
    const cache = new ResponseCache({ maxBytes: 10 * ENTRY });
    store(cache, '/a', 'a');
    cache.keep('/a', body('a'), state(10));
    cache.clear();
    store(cache, '/a', 'a');
    expect(cache.derived('/a', body('a'))).toBeUndefined();
  });
});
