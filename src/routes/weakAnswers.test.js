import test from 'node:test';
import assert from 'node:assert/strict';
import { askedBlock, withoutFeeTerms } from './checkGasPrice.js';
import { notAboutNow } from './newIntents.js';
import { isNonAnswer } from '../lib/refusalFallback.js';

test('a named block is read from the question', () => {
  assert.equal(askedBlock('gas price on ethereum at block 26659741?'), 26659741);
  assert.equal(askedBlock('Gnosis Chain at block 49,819,772'), 49819772);
  assert.equal(askedBlock('what is the gas price right now'), null);
});

test('"base fee" is not read as the Base chain', () => {
  assert.doesNotMatch(withoutFeeTerms('add the base fee and the tip on Gnosis'), /\bbase\b/);
  assert.match(withoutFeeTerms('gas on Base now'), /\bBase\b/);
});

test('questions about another day do not get today\'s flight status', () => {
  const now = new Date('2026-12-21T12:00:00Z');
  assert.equal(notAboutNow('flights in Europe on 12 March 2019', now), true);
  assert.equal(notAboutNow('ground stops at FLL on 2026-10-31', now), true);
  assert.equal(notAboutNow('is JFK delayed right now', now), false);
});

test('a reply with no answer is spotted on the listed routes only', () => {
  const body = { status: 'ok', summary: 'Insufficient information. No range was given.' };
  assert.equal(isNonAnswer('/sensor-telemetry', body), true);
  assert.equal(isNonAnswer('/weather-forecast', body), false);
  assert.equal(isNonAnswer('/weather-forecast', { status: 'invalid_input' }), true);
});
