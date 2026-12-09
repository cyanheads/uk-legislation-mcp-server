/**
 * @fileoverview Process-level LRU response cache keyed by request URL and
 * bounded by the bytes its entries hold in memory, together with any state
 * derived from an entry's body and kept on it. Content is public and identical
 * for every caller, so one cache serves the whole process. Stale entries are
 * kept for `If-Modified-Since` revalidation until evicted.
 * @module services/legislation/response-cache
 */

/** One cached upstream answer. */
export interface CachedResponse {
  /** Raw body for 200 and 300 answers. */
  body?: string;
  /** Epoch ms after which the entry must be revalidated or refetched. */
  expiresAt: number;
  lastModified?: string;
  /** `Location` for 3xx answers. */
  location?: string;
  status: number;
}

/** Cache lookup result. */
export interface CacheLookup {
  entry: CachedResponse;
  fresh: boolean;
}

/** State built from an entry's body; `bytes` bounds what it holds in memory beyond the body. */
export interface DerivedState {
  readonly bytes: number;
}

/** Options for {@link ResponseCache}. */
export interface ResponseCacheOptions {
  maxBytes: number;
  now?: () => number;
}

const ENTRY_OVERHEAD_BYTES = 256;
/** A UTF-16 code unit past U+00FF: a string holding one is stored at two bytes a character. */
const WIDE_CHAR = /[Ā-￿]/;

/**
 * The bytes a string's characters hold in memory: Bun and Node store a string
 * at one byte a character until it holds a character past U+00FF, then at two.
 */
export function stringBytes(value: string): number {
  return WIDE_CHAR.test(value) ? 2 * value.length : value.length;
}

function sizeOf(url: string, entry: CachedResponse): number {
  return (
    ENTRY_OVERHEAD_BYTES +
    stringBytes(url) +
    stringBytes(entry.body ?? '') +
    stringBytes(entry.location ?? '')
  );
}

interface Slot {
  /** The entry's bytes, its derived state's included. */
  bytes: number;
  derived?: DerivedState;
  entry: CachedResponse;
}

/**
 * In-memory LRU of upstream responses, evicting least-recently-used entries
 * past `maxBytes`. An entry can carry state derived from its body: a 304
 * renewal and a stale serve keep it, a refetch storing a new entry or an
 * eviction drops it, and its bytes count toward the bound while it is held.
 */
export class ResponseCache {
  private readonly entries = new Map<string, Slot>();
  private readonly maxBytes: number;
  private readonly now: () => number;
  private totalBytes = 0;

  constructor(options: ResponseCacheOptions) {
    this.maxBytes = options.maxBytes;
    this.now = options.now ?? Date.now;
  }

  /** Looks up an entry, marking it most recently used. */
  get(url: string): CacheLookup | undefined {
    const slot = this.entries.get(url);
    if (!slot) return;
    this.entries.delete(url);
    this.entries.set(url, slot);
    return { entry: slot.entry, fresh: slot.entry.expiresAt > this.now() };
  }

  /** Stores an entry, dropping the one it replaces and its derived state, and evicting the least recently used ones past the byte bound. */
  set(url: string, entry: CachedResponse): void {
    this.delete(url);
    const bytes = sizeOf(url, entry);
    if (bytes > this.maxBytes) return;
    this.entries.set(url, { entry, bytes });
    this.totalBytes += bytes;
    this.evict();
  }

  /** Extends an entry's expiry after a 304 revalidation; its derived state stays. */
  renew(url: string, expiresAt: number): void {
    const slot = this.entries.get(url);
    if (slot) slot.entry.expiresAt = expiresAt;
  }

  /** The state kept on `url`'s entry while the entry holds `body`. */
  derived(url: string, body: string): DerivedState | undefined {
    const slot = this.entries.get(url);
    return slot?.entry.body === body ? slot.derived : undefined;
  }

  /**
   * Keeps `state`, built from `body`, on `url`'s entry and counts its bytes,
   * evicting the least recently used other entries past the bound. Nothing is
   * kept when the entry is gone, holds another body or other state, or would
   * exceed the bound with it on its own.
   */
  keep(url: string, body: string, state: DerivedState): void {
    const slot = this.entries.get(url);
    if (!slot || slot.entry.body !== body || slot.derived) return;
    if (slot.bytes + state.bytes > this.maxBytes) return;
    slot.derived = state;
    slot.bytes += state.bytes;
    this.totalBytes += state.bytes;
    this.entries.delete(url);
    this.entries.set(url, slot);
    this.evict();
  }

  /** Drops the least recently used entries until the total is within the bound. */
  private evict(): void {
    for (const [key, slot] of this.entries) {
      if (this.totalBytes <= this.maxBytes) break;
      this.entries.delete(key);
      this.totalBytes -= slot.bytes;
    }
  }

  private delete(url: string): void {
    const slot = this.entries.get(url);
    if (!slot) return;
    this.entries.delete(url);
    this.totalBytes -= slot.bytes;
  }

  /** Drops every entry. */
  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}
