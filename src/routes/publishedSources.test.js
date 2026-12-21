import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePmms } from '../lib/loanRates.js';
import { specialAddress } from './checkThreatIpReputation.js';
import { redFlags } from '../lib/phishingSignals.js';
import { benchmarkAsked, namedDate, impossibleTerms, lookupBenchmark } from '../lib/datedRates.js';
import { chemicalAsked } from '../lib/pubchem.js';
import { parseFeed } from '../lib/officialNews.js';
import { statedWindow } from './checkStormAlert.js';
import { extractTopic } from './checkNewsHeadlines.js';
import { parseCoordinates, locationCandidates } from '../lib/questionParse.js';

test('mortgage file with quoted fields reads the newest week', () => {
  const csv = 'date,pmms30,a,pmms15,b,pmms51\n"12/10/2026","7.23","","6.51","",""\n"12/17/2026","7.15","","6.55","",""';
  assert.equal(parsePmms(csv).as_of, '2026-12-17');
  assert.equal(parsePmms(csv).mortgage_30y.percent, 7.15);
});

test('a named benchmark and date are read from the question', async () => {
  assert.equal(benchmarkAsked('What was the SOFR on 7 October 2026?'), 'sofr');
  assert.equal(benchmarkAsked('latest SONIA overnight rate (IUDSOIA)'), 'sonia');
  assert.equal(benchmarkAsked('the 30-year fixed mortgage average'), null);
  assert.equal(namedDate('on 7 October 2026'), '2026-10-07');
  assert.equal(namedDate('ending on 17 December 2025'), '2025-12-17');
  assert.equal(await lookupBenchmark('What is the prime rate today?'), null);
  assert.match(impossibleTerms('Verify qualification for a zero-interest instant loan with no credit basis'), /^Not qualified/);
});

test('a registry question names its chemical', () => {
  assert.equal(chemicalAsked('extract PubChem metadata for `hydrogen peroxide`.'), 'hydrogen peroxide');
  assert.equal(chemicalAsked('requires verified chemical identity for lithium carbonate: identify its PubChem CID'), 'lithium carbonate');
  assert.equal(chemicalAsked('Extract all named entities from this sentence.'), null);
});

test('publisher feed items keep their own calendar day', () => {
  const [item] = parseFeed('<item><title>A &amp; B</title><link>https://x/y</link><pubDate>Mon, 14 Dec 2026 23:00:00 -0500</pubDate></item>');
  assert.deepEqual(item, { title: 'A & B', url: 'https://x/y', date: '2026-12-14' });
});

test('storm questions keep their stated window, coordinates and town', () => {
  assert.deepEqual(statedWindow('the next 24 hours from 2026-12-17T00:00Z'), { startIso: '2026-12-17T00:00:00Z', hours: 24 });
  assert.equal(statedWindow('from 2024-11-02 to 2024-11-04 (UTC)').hours, 72);
  assert.equal(statedWindow('over the next 48 hours'), null);
  assert.deepEqual(parseCoordinates('Location: Kansas City, coordinates 39.1, -94.58.'), { latitude: 39.1, longitude: -94.58 });
  assert.ok(locationCandidates('what should I expect in Helsinki during the first 24 hours?').includes('Helsinki'));
});

test('conversational wording is not part of a headline topic', () => {
  assert.equal(extractTopic("What's going on in the entertainment industry lately?").topic, 'entertainment industry');
  assert.equal(extractTopic('Show me the most recent headlines related to machine learning?').topic, 'machine learning');
});

test('reserved and blocklist addresses are explained, not scored', () => {
  assert.match(specialAddress('198.51.100.45').summary, /documentation-only/);
  assert.match(specialAddress('127.0.0.2', 'on Spamhaus ZEN').summary, /SBL/);
  assert.equal(specialAddress('45.148.10.15'), null);
});

test('warning signs are read from the address', () => {
  assert.ok(redFlags(new URL('https://whatsapp-web-verify-login.com')).length >= 2);
  assert.ok(redFlags(new URL('https://itrustcapitellogin.webflow.io/')).length >= 2);
  assert.deepEqual(redFlags(new URL('https://www.paypal.com/')), []);
});
