import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extraGasChain, smallUsd, plainNumber } from './checkGasPrice.js';
import { txPosition, transferLead, tipBlockFromText } from './checkCryptoTransferVerify.js';
import { blockFromText } from '../lib/onchainMetric.js';
import { exactUnits, parsePastFeedAsk } from '../lib/assetReserve.js';

test('gas: Linea is recognised, Ethereum is left to the main list', () => {
  assert.ok(extraGasChain('What is the current gas price on Linea?'));
  assert.ok(!extraGasChain('What is the current gas price on Ethereum?'));
});

test('gas: tiny amounts are written out, never as 0.0000 or 5e-7', () => {
  assert.equal(smallUsd(1.23456), '1.2346');
  assert.equal(smallUsd(0.000046), '0.000046');
  assert.equal(smallUsd(0), '0.0000');
  assert.equal(plainNumber(5e-7), '0.0000005');
  assert.equal(plainNumber(17.5), '17.5');
});

test('metric: a bare height after "at" is a block, a money amount is not', () => {
  assert.equal(blockFromText('ETH balance of the contract at 15,507,714'), '15507714');
  assert.equal(blockFromText('valued at 15,507,714 USD'), null);
});

test('reserves: exact units keep every digit', () => {
  assert.equal(exactUnits(712196548022935468400001n, 18), '712,196.548022935468400001');
  assert.equal(exactUnits(5n, 2), '0.05');
  assert.equal(exactUnits(1200n, 0), '1,200');
});

test('reserves: a feed round and a feed at a block are both read', () => {
  const feed = `0x${'a'.repeat(40)}`;
  const token = `0x${'b'.repeat(40)}`;
  assert.deepEqual(parsePastFeedAsk(`feed ${feed} round 42`), { kind: 'round', feed, round: 42n });
  assert.deepEqual(parsePastFeedAsk(`feed ${feed} and token ${token} at block 17,500,000`), { kind: 'block', feed, token, block: 17500000n });
  assert.equal(parsePastFeedAsk('is this stablecoin fully backed?'), null);
});

const position = txPosition({ nonce: '0x5', transactionIndex: '0x1b', type: '0x2' }, {});
const base = {
  chain: { label: 'Ethereum', nativeSymbol: 'ETH' }, position, fee: { total_fee: '0.001' },
  confirmations: 11, tip: { given: true, number: 110 }, blockNumber: 100, succeeded: true,
};

test('transfer: position in the block is read from the transaction', () => {
  assert.equal(position.nonce, 5);
  assert.equal(position.transaction_index, 27);
  assert.equal(position.transaction_type, 2);
});

test('transfer: the asked fact leads, ordinary wording keeps the usual answer', () => {
  assert.match(transferLead('What nonce, index and transaction type?', base), /nonce 5, index 27 within block 100, transaction type 2/);
  assert.match(transferLead('Give the confirmation count.', base), /^Confirmation count: 11,/);
  assert.match(transferLead('Did it confirm and what was the gas cost?', base), /^Yes, .*Gas cost: 0\.001 ETH/);
  assert.match(transferLead('gas cost?', { ...base, succeeded: false }), /^No, it failed/);
  assert.equal(transferLead('Verify this transfer.', base), null);
});

test('transfer: "Reference block: N" is read as the tip', () => {
  assert.equal(Number(tipBlockFromText('Reference block: 125,000,000')), 125000000);
});
