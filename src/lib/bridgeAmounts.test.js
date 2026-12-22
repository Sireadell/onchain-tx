import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBridgeAsk, answerBridgeAsk, fixed, BRIDGE_TOKENS } from './bridgeAmounts.js';

const word = (n) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;

test('parseBridgeAsk ties each block to its own chain', () => {
  const ask = parseBridgeAsk('Ratio of DAI total supply on Optimism at block 125,667,787 over DAI locked in the escrow on Ethereum at block 20,800,000');
  assert.equal(ask.token, 'DAI');
  assert.equal(ask.l2, 'optimism');
  assert.deepEqual(ask.l2Blocks, [125667787]);
  assert.deepEqual(ask.ethBlocks, [20800000]);
  assert.equal(ask.supplyFirst, true);
});

test('parseBridgeAsk leaves other questions alone', () => {
  assert.equal(parseBridgeAsk('What is the gas price on Optimism?'), null);
  assert.equal(parseBridgeAsk('Compare DAI supply on Optimism with DAI locked on Ethereum at block 20,800,000'), null);
  assert.equal(parseBridgeAsk(`Compare USDC supply ${BRIDGE_TOKENS.USDC.eth} on Ethereum and ${BRIDGE_TOKENS.USDC.arbitrum} on Arbitrum locked`), null);
});

test('answerBridgeAsk divides supply by the locked amount', async () => {
  const ask = parseBridgeAsk('Ratio of DAI total supply on Optimism at block 125,667,787 over DAI locked in the escrow on Ethereum at block 20,800,000');
  const seen = [];
  const read = async (chain, to, data, block) => {
    seen.push([chain, block]);
    if (data === '0x313ce567') return word(18);
    return word(data === '0x18160ddd' ? 75n * 10n ** 18n : 100n * 10n ** 18n);
  };
  const a = await answerBridgeAsk(ask, { read });
  assert.equal(a.fields.ratio, '0.7500');
  assert.ok(seen.some(([c, b]) => c === 'optimism' && b === 125667787));
  assert.ok(seen.some(([c, b]) => c === 'eth' && b === 20800000));
});

test('an empty contract read is an error, never a zero', async () => {
  const ask = parseBridgeAsk('Ratio of DAI total supply on Optimism over DAI locked on Ethereum');
  await assert.rejects(answerBridgeAsk(ask, { read: async () => '0x' }));
});

test('fixed rounds half up and keeps the sign', () => {
  assert.equal(fixed(-1234567n, 1000n, 2), '-1,234.57');
});
