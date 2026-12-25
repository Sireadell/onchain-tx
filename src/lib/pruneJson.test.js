import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textWithoutArrays } from './pruneJson.js';

const prune = (text) => textWithoutArrays(Buffer.from(text), ['tokens', 'tokensInUsd']);

test('empties the named arrays at any depth and leaves the rest alone', () => {
  const body = {
    name: 'Ünï', tokens: [{ date: 1, tokens: { 'A]"[': 2 } }],
    chainTvls: { Ethereum: { tvl: [{ date: 1 }], tokensInUsd: [[1], [2]], tokens: [] } }, tvl: [3],
  };
  assert.deepEqual(JSON.parse(prune(JSON.stringify(body))), {
    name: 'Ünï', tokens: [], chainTvls: { Ethereum: { tvl: [{ date: 1 }], tokensInUsd: [], tokens: [] } }, tvl: [3],
  });
});

test('does not cut text inside a string that looks like the key', () => {
  const text = JSON.stringify({ note: 'say "tokens":[1] here', tokens: [1], after: 'x' });
  assert.deepEqual(JSON.parse(prune(text)), { note: 'say "tokens":[1] here', tokens: [], after: 'x' });
});

test('leaves a truncated body for the parser to reject', () => {
  assert.equal(prune('{"tokens":[1,2'), '{"tokens":[1,2');
});
