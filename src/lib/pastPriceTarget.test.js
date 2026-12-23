import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePriceTarget, resolvePastPriceTarget } from './pastPriceTarget.js';

const Q = 'Will Bitcoin reach $100,000 USD on Coinbase spot (`BTC-USD`) before January 1, 2025 00:00 UTC?';
const reply = (high) => async (url) => {
  const start = Date.parse(new URL(url).searchParams.get('start'));
  return { ok: true, json: async () => [[start / 1000, 1, high]] };
};

test('a passed deadline is read with its target', () => {
  const p = parsePriceTarget(Q);
  assert.equal(p.target, 100000);
  assert.equal(p.end, Date.parse('2025-01-01T00:00:00Z'));
});

test('a deadline still ahead is left alone', () => {
  assert.equal(parsePriceTarget('Will Bitcoin reach $200k before January 1, 2099?'), null);
});

test('daily highs settle yes and no', async () => {
  assert.equal((await resolvePastPriceTarget(Q, reply(104000))).outcome, 'yes');
  assert.equal((await resolvePastPriceTarget(Q, reply(90000))).outcome, 'no');
});
