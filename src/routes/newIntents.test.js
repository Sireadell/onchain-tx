import test from 'node:test';
import assert from 'node:assert/strict';
import { asksHeaderOnly, sanctionsLines, asksSanctionsOnly } from './newIntents.js';
import { bandAnswer } from './checkCreditScoreVerify.js';
import { bareName, matchDomain, legalNameVariants } from '../lib/secCompany.js';
import { readJpegFacts } from '../lib/jpegFacts.js';

test('a header inspection is answered from the file, a forgery question is not', () => {
  assert.equal(asksHeaderOnly('Run container-header inspection (dims, EXIF/XMP, quantization tables) on https://x.org/a.jpg'), true);
  assert.equal(asksHeaderOnly('Check the EXIF and say whether this photo was manipulated'), false);
});

test('each address gets its own sanctions result', async () => {
  const bad = `0x${'a'.repeat(40)}`;
  const burn = '0x000000000000000000000000000000000000dEaD';
  const screen = async (a) => ({ matches: a === bad ? [{ name: 'SOMEONE', program: 'CYBER2' }] : [] });
  const r = await sanctionsLines([bad, burn], screen);
  assert.equal(r.hits, 1);
  assert.match(r.lines[0], /SANCTIONED, listed under SOMEONE \(CYBER2\)/);
  assert.match(r.lines[1], /no match.*burn address/);
});

test('an unreadable sanctions list is never reported as clean', async () => {
  await assert.rejects(sanctionsLines(['0x1'], async () => { throw new Error('timed out'); }));
});

test('a score is placed in the bands the question gives', () => {
  const q = 'a consumer has a FICO score of 782 (range 300-850; 580-669 fair, 670-739 good, 740-799 very good, 800+ excellent). Wait - using bands poor <580, fair 580-669, good 670-739, very_good 740-799, excellent 800+: which band is 782 in? Give verdict as the band name.';
  assert.equal(bandAnswer(q).band, 'very_good');
  assert.equal(bandAnswer('What is a good FICO score?'), null);
});

test('a web address matches one listed company by its exact name', () => {
  const list = [{ cik_str: 1, ticker: 'NVDA', title: 'NVIDIA CORP' }, { cik_str: 2, ticker: 'DAL', title: 'DELTA AIR LINES, INC.' }];
  assert.equal(matchDomain('nvidia.com', list).ticker, 'NVDA');
  assert.equal(matchDomain('delta.com', list), null);
  assert.equal(bareName('Apple Inc.'), 'apple');
  assert.equal(legalNameVariants('NVIDIA CORP')[0], 'NVIDIA CORPORATION');
});

test('a file that is not a JPEG gives no facts', () => {
  assert.equal(readJpegFacts(Buffer.from('not an image')), null);
});

test('only a pure list check skips the full risk judgement', () => {
  const a = '0xEFE301d259F525cA1ba74A7977b80D5b060B3ccA';
  assert.equal(asksSanctionsOnly(`Is ${a} on the OFAC list?`), true);
  assert.equal(asksSanctionsOnly(`Score this $58 payment to ${a}, sanctioned adds 50 points`), false);
  assert.equal(asksSanctionsOnly(`Is ${a} safe to pay?`), false);
});
