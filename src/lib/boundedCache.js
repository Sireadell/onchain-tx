// The one in-memory cache every module uses. Each cache is capped by entry
// count and by approximate heap bytes, and expired entries are removed on
// write and by one shared sweep timer, so nothing sits in memory just because
// nobody asked for that key again.
//
// The limits live in one table so the total can be read in one place: it has
// to stay well under Render's 512 MB, next to Node itself and request buffers.

const MB = 1024 * 1024;

export const CACHE_LIMITS = {
  // name: [maxEntries, maxBytes]
  epaAqi: [2, 56 * MB], // two years of CSV text, about 26 MB each
  financial: [400, 10 * MB],
  yieldPools: [1, 10 * MB],
  gameBoards: [600, 10 * MB],
  ankrRpc: [500, 8 * MB],
  sentinelRpc: [2000, 6 * MB],
  espn: [400, 5 * MB],
  appleStore: [30, 5 * MB],
  defiProtocolBody: [60, 4 * MB],
  npmNotes: [200, 4 * MB],
  blockscout: [500, 4 * MB],
  solanaRpc: [500, 4 * MB],
  github: [200, 3 * MB],
  cveRecord: [500, 3 * MB],
  cveKeyword: [500, 3 * MB],
  spendGuard: [500, 3 * MB],
  geocode: [500, 2 * MB],
  forecast: [500, 2 * MB],
  storm: [500, 2 * MB],
  shopify: [200, 2 * MB],
  caiso: [300, 2 * MB],
  provenance: [100, 2 * MB],
  entityRegistry: [500, 1.5 * MB],
  regulatory: [500, 1.5 * MB],
  macro: [500, MB],
  macroLastGood: [300, MB],
  securityTree: [4, MB],
  currentWeather: [500, 0.5 * MB],
  historicalWeather: [500, 0.5 * MB],
  sportsTeam: [500, 0.5 * MB],
  sportsEvents: [500, 0.5 * MB],
  routing: [500, 0.5 * MB],
  loanRates: [16, 0.5 * MB],
  policyRates: [16, 0.5 * MB],
  mediaForensic: [200, 0.5 * MB],
  fxNow: [40, 0.5 * MB],
  defiTvl: [500, 0.25 * MB],
  defiPrice: [500, 0.25 * MB],
  defiHistoricalPrice: [500, 0.25 * MB],
  currencyRate: [500, 0.25 * MB],
  currencySymbols: [500, 0.25 * MB],
  coinPrice: [500, 0.25 * MB],
  coinResolution: [1000, 0.25 * MB],
  ens: [500, 0.25 * MB],
  imageCaption: [300, 0.25 * MB],
  ship: [300, 0.25 * MB],
  accountIdentity: [500, 0.25 * MB],
  methodSignature: [1000, 0.25 * MB],
  modis: [200, 0.25 * MB],
  solanaHolders: [200, 0.25 * MB],
};

const SWEEP_MS = 60_000;
const caches = new Set();
let sweeper = null;

// Rough heap bytes of a plain data value. Not exact; close enough to stop a
// cache from growing without limit.
export function estimateBytes(value, seen = new Set()) {
  switch (typeof value) {
    case 'string': return 16 + value.length;
    case 'number': return 8;
    case 'bigint': return 16;
    case 'object': break;
    default: return 4;
  }
  if (value === null || seen.has(value)) return 4;
  seen.add(value);
  if (ArrayBuffer.isView(value)) return 64 + value.byteLength;
  let bytes = 24;
  if (Array.isArray(value) || value instanceof Set) {
    for (const item of value) bytes += 8 + estimateBytes(item, seen);
  } else if (value instanceof Map) {
    for (const [k, v] of value) bytes += 24 + estimateBytes(k, seen) + estimateBytes(v, seen);
  } else {
    const keys = Object.keys(value);
    // Small objects share their key names; a big lookup table stores its own.
    for (const k of keys) bytes += 8 + (keys.length > 20 ? 16 + k.length : 0) + estimateBytes(value[k], seen);
  }
  return bytes;
}

export class BoundedCache {
  constructor(name, { ttlMs = Infinity, maxEntries, maxBytes } = {}) {
    const [entries, bytes] = CACHE_LIMITS[name] ?? [];
    this.name = name;
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries ?? entries;
    this.maxBytes = maxBytes ?? bytes;
    if (!this.maxEntries || !this.maxBytes) throw new Error(`no limits for cache '${name}'`);
    this.entries = new Map();
    this.bytes = 0;
    caches.add(this);
    if (!sweeper) {
      sweeper = setInterval(sweepCaches, SWEEP_MS);
      sweeper.unref?.();
    }
  }

  get size() { return this.entries.size; }

  // undefined means "not held"; a cached null comes back as null.
  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAt) {
      this.delete(key);
      return undefined;
    }
    return entry.value;
  }

  has(key) { return this.get(key) !== undefined; }

  set(key, value, ttlMs = this.ttlMs) {
    this.delete(key);
    this.sweep();
    const bytes = estimateBytes(key) + estimateBytes(value);
    // Too big to hold at all: the caller still has the value, it is just not kept.
    if (bytes > this.maxBytes) return this;
    while (this.entries.size && (this.entries.size >= this.maxEntries || this.bytes + bytes > this.maxBytes)) {
      this.delete(this.entries.keys().next().value);
    }
    this.entries.set(key, { value, bytes, expiresAt: Date.now() + ttlMs });
    this.bytes += bytes;
    return this;
  }

  delete(key) {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.bytes -= entry.bytes;
    return this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
    this.bytes = 0;
  }

  sweep(now = Date.now()) {
    for (const [key, entry] of this.entries) if (now >= entry.expiresAt) this.delete(key);
  }
}

export function sweepCaches() {
  const now = Date.now();
  for (const cache of caches) cache.sweep(now);
}

export function cacheStats() {
  return [...caches].map((c) => ({ name: c.name, entries: c.size, bytes: c.bytes }));
}
