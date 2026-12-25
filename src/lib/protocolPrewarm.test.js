import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getProtocolChainDetail, prewarmProtocolTvl, resetDefiLlamaCache, PREWARM_BODY_INTERVAL_MS,
} from './defiLlamaApi.js';

function stub(t) {
  const seen = { bodies: 0, open: 0, mostOpen: 0 };
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (!String(url).includes('/protocol/')) return new Response('[]');
    seen.bodies += 1;
    seen.open += 1;
    seen.mostOpen = Math.max(seen.mostOpen, seen.open);
    await new Promise((r) => setImmediate(r));
    seen.open -= 1;
    return new Response(JSON.stringify({ name: 'P', currentChainTvls: { Ethereum: seen.bodies } }));
  };
  resetDefiLlamaCache();
  t.after(() => { globalThis.fetch = original; resetDefiLlamaCache(); });
  return seen;
}

test('the prewarm downloads protocol bodies one at a time', async (t) => {
  const seen = stub(t);
  await prewarmProtocolTvl();
  assert.equal(seen.bodies, 10);
  assert.equal(seen.mostOpen, 1);
});

test('a warm body is still held when the next prewarm is due, and that prewarm refreshes it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const seen = stub(t);
  await prewarmProtocolTvl();
  t.mock.timers.tick(PREWARM_BODY_INTERVAL_MS);
  assert.equal((await getProtocolChainDetail('aave', 'ethereum')).value, 1);
  assert.equal(seen.bodies, 10);
  await prewarmProtocolTvl();
  assert.equal((await getProtocolChainDetail('aave', 'ethereum')).value, 11);
});

test('two questions about one protocol share a download', async (t) => {
  const seen = stub(t);
  await Promise.all([getProtocolChainDetail('aave', 'ethereum'), getProtocolChainDetail('aave', 'ethereum')]);
  assert.equal(seen.bodies, 1);
});
