import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLiquidityAsk, isInflatedPool } from './liquidityAsk.js';

test('named pools give symbols, chain and venue', () => {
  const a = parseLiquidityAsk('Verify total liquidity depth for Balancer rETH/WETH pool on Ethereum.');
  assert.deepEqual([a.a, a.b, a.chain, a.dex], ['rETH', 'WETH', 'ethereum', 'balancer']);
  const b = parseLiquidityAsk('Verify total liquidity depth for Aerodrome DEGEN/WETH pool on Base.');
  assert.deepEqual([b.a, b.b, b.chain, b.dex], ['DEGEN', 'WETH', 'base', 'aerodrome']);
});

test('pool ids and swap questions are read', () => {
  const id = parseLiquidityAsk('ETH-WETH-USDC-005');
  assert.deepEqual([id.a, id.b, id.chain, id.fee], ['WETH', 'USDC', 'ethereum', '005']);
  const sw = parseLiquidityAsk('If I push 0.873 AAVE through the AAVE/WETH Uniswap V2 pair, how much WETH do I get?');
  assert.deepEqual(sw.swap, { amount: 0.873, symbol: 'AAVE' });
  assert.equal(sw.version, '2');
});

test('a huge pool with almost no trading is flagged as inflated', () => {
  assert.equal(isInflatedPool({ liquidity: { usd: 2314312038 }, volume: { h24: 55 } }), true);
  assert.equal(isInflatedPool({ liquidity: { usd: 999252 }, volume: { h24: 922389 } }), false);
  assert.equal(isInflatedPool({ liquidity: { usd: 2191049995 }, volume: { h24: 189845 } }), true);
  assert.equal(isInflatedPool({ liquidity: { usd: 80e6 }, volume: { h24: 40e6 } }), false);
  assert.equal(isInflatedPool({ liquidity: { usd: 20000 }, volume: { h24: 0 } }), false);
});
