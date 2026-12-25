import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoundedCache, CACHE_LIMITS, cacheStats, estimateBytes, sweepCaches } from './boundedCache.js';

test('holds no more than its entry limit, dropping the oldest first', () => {
  const cache = new BoundedCache('count', { maxEntries: 3, maxBytes: 1e6 });
  for (const k of ['a', 'b', 'c', 'd', 'e']) cache.set(k, k);
  assert.equal(cache.size, 3);
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('e'), 'e');
});

test('holds no more than its byte limit', () => {
  const cache = new BoundedCache('bytes', { maxEntries: 100, maxBytes: 3_000 });
  for (let i = 0; i < 20; i += 1) cache.set(`k${i}`, 'x'.repeat(900));
  assert.ok(cache.bytes <= 3_000, `held ${cache.bytes}`);
  assert.equal(cache.size, 3);
  assert.equal(cache.get('k19').length, 900);
});

test('does not keep a value bigger than the whole cache, and drops the older one under that key', () => {
  const cache = new BoundedCache('big', { maxEntries: 10, maxBytes: 1_000 });
  cache.set('small', 'ok');
  cache.set('k', 'old');
  cache.set('k', 'x'.repeat(5_000));
  assert.equal(cache.get('k'), undefined);
  assert.equal(cache.get('small'), 'ok');
});

test('the sweep removes expired entries nobody reads again', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  const cache = new BoundedCache('sweep', { maxEntries: 10, maxBytes: 1e6, ttlMs: 500 });
  cache.set('short', 'a');
  cache.set('long', 'b', 5_000);
  t.mock.timers.tick(501);
  sweepCaches();
  assert.equal(cache.size, 1);
  assert.equal(cache.bytes, estimateBytes('long') + estimateBytes('b'));
  assert.equal(cache.get('long'), 'b');
});

test('a write also removes expired entries', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  const cache = new BoundedCache('write', { maxEntries: 10, maxBytes: 1e6, ttlMs: 500 });
  cache.set('a', 1);
  t.mock.timers.tick(501);
  cache.set('b', 2);
  assert.equal(cache.size, 1);
});

test('a cached null is a hit', () => {
  const cache = new BoundedCache('nulls', { maxEntries: 2, maxBytes: 1e6 });
  cache.set('k', null);
  assert.equal(cache.get('k'), null);
  assert.equal(cache.has('k'), true);
});

test('sizes maps, big integers and shared objects without failing', () => {
  const row = { name: 'x'.repeat(100) };
  const once = estimateBytes({ list: [row] });
  const both = estimateBytes({ list: [row], byName: new Map([['x', row]]), lamports: 2n ** 70n });
  assert.ok(both > once && both < once + 150);
});

test('the limits of all shared caches add up to about 160 MB at most', () => {
  const total = Object.values(CACHE_LIMITS).reduce((sum, [, bytes]) => sum + bytes, 0);
  assert.ok(total <= 165 * 1024 * 1024, `${(total / 1048576).toFixed(1)} MB`);
  assert.ok(cacheStats().every((c) => typeof c.entries === 'number'));
});
