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

test('poolAddressFrom reads a Solana pool account and an EVM address, not a plain question', async () => {
  const { poolAddressFrom } = await import('./liquidityAsk.js');
  assert.equal(poolAddressFrom('the Raydium CLMM pool at address 8EzbUfvcRT1Q6RL462ekGkgqbxsPmwC5FMLQZhSPMjJ3 on the Solana chain'), '8EzbUfvcRT1Q6RL462ekGkgqbxsPmwC5FMLQZhSPMjJ3');
  assert.equal(poolAddressFrom('pool 0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640 on Ethereum'), '0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640');
  assert.equal(poolAddressFrom('Verify total liquidity for rETH/WETH on Balancer'), null);
});
