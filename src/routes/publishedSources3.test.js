import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dtiAnswer } from './checkCreditScoreVerify.js';
import { asksForDetail } from '../lib/llmIntentRoute.js';

test('debt-to-income ratios are computed from the question', () => {
  const out = dtiAnswer('monthly gross income $8,500, proposed housing PITI $2,465, auto loan $485, student loan $210, and minimum card payments $140. Compute front-end and back-end DTI ratios and check the legacy 43% DTI threshold.');
  assert.match(out, /Front-end DTI: 29\.00%/);
  assert.match(out, /Back-end DTI: 38\.82%/);
  assert.match(out, /passes the 43% threshold/);
  assert.equal(dtiAnswer('Is Acme Ltd registered?'), null);
});

test('a question wanting a figure is not answered by one word', () => {
  assert.equal(asksForDetail('A passenger switches flights. What do they owe or receive?'), true);
  assert.equal(asksForDetail('Compute exact credit and liability cap.'), true);
  assert.equal(asksForDetail('Is this claim consistent with the fare rules?'), false);
});
