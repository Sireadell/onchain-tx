import test from 'node:test';
import assert from 'node:assert/strict';
import { suppliedFigures, hashpriceFrom, parseHeight } from './checkMiningHashprice.js';
import { namedInlets, generatorPolicy } from './checkDatacenterTelemetry.js';
import { companyFromText, ukCompanyNumber } from './checkCorporateRegistry.js';
import { givenEvidence } from '../lib/givenEvidence.js';

test('hashprice is computed from the difficulty and reward the question states', () => {
  const f = suppliedFigures('The block had difficulty 145,088,938,867,954, total block reward 315,304,654 sats including fees. What was hashprice really?');
  assert.equal(Math.round(hashpriceFrom(f).hashprice), 43717);
  const moved = suppliedFigures('Project hashprice after a +2.1% retarget from difficulty 140,577,680,051,919, reward unchanged at 3.13229250 BTC.');
  assert.equal(Math.round(moved.difficulty), Math.round(140577680051919 * 1.021));
  assert.equal(suppliedFigures('155.97T difficulty and 3.125+0.024 BTC reward').rewardSats, 314900000);
  assert.equal(suppliedFigures('Hashprice implied by block 946,558?'), null);
});

test('block numbers written as "at 510,641" and "blk 921992" are read', () => {
  assert.equal(parseHeight(undefined, 'Hashprice at 510,641 - and what hashrate?'), 510641);
  assert.equal(parseHeight(undefined, 'the reward (blk 921992) to hashprice'), 921992);
});

test('named rack inlets and the stated generator policy are read', () => {
  assert.deepEqual(namedInlets('Rack inlet temperatures right now: R31 27.5 C, R52 20.5 C.')[0], { name: 'R31', c: 27.5 });
  const p = generatorPolicy('last load test 33 days ago. Site policy: fuel at least 25%, a passed load test within 30 days.');
  assert.deepEqual(p, { minFuel: 25, maxDays: 30, days: 33 });
});

test('the asked company is read, not the word Identifier', () => {
  assert.equal(companyFromText('for Siemens Aktiengesellschaft registered in Germany, what is its Legal Entity Identifier (LEI) and is it active?'), 'Siemens Aktiengesellschaft');
  assert.match(companyFromText('Verify the official GLEIF Legal Entity Identifier (LEI), active status, and jurisdiction for Stripe, Inc. (US).'), /^Stripe/);
  assert.equal(ukCompanyNumber('Resolve registry identifier 03877937 in jurisdiction GB.'), '03877937');
  assert.equal(ukCompanyNumber('Resolve registry identifier 03877937 in jurisdiction SE.'), null);
});

test('email questions that state their own results skip the live lookup', () => {
  assert.ok(givenEvidence('/email-security', { query: 'The return path passes (SPF pass) and DKIM pass. Is it authenticated?' }));
  assert.ok(givenEvidence('/email-security', { query: "Evaluate a domain publishing 'v=spf1 +all' and no _dmarc TXT record." }));
  assert.equal(givenEvidence('/email-security', { query: 'Check the SPF and DMARC setup of example.com' }), null);
});

test('the retarget sign, fees and totals are read, and unclear figures are left to the lookup', () => {
  const base = 'difficulty 100,000,000,000,000, ';
  assert.equal(suppliedFigures(`${base}reward 3.15 BTC. Difficulty dropped 3% at the retarget.`).change, -3);
  assert.equal(suppliedFigures(`${base}reward 3.15 BTC, a 3% downward retarget.`).change, -3);
  assert.equal(suppliedFigures(`${base}reward 3.15 BTC, pool fee 2%. After a +4% retarget?`).change, 4);
  assert.equal(suppliedFigures(`${base}3.125 BTC subsidy plus 0.028 BTC fees`).rewardSats, 315300000);
  assert.equal(suppliedFigures(`${base}subsidy 3.125 BTC, total reward 3.153 BTC`).rewardSats, 315300000);
  assert.equal(suppliedFigures('Difficulty rose from 100,000,000,000,000 to 102,000,000,000,000, reward 3.15 BTC'), null);
});

test('only inlet labels are read as inlets', () => {
  assert.equal(namedInlets('Inlet 24 C; CPU1 75 C, CPU2 71 C. Is the inlet in range?').length, 0);
  assert.equal(namedInlets('Inlet A1 22 C, outlet B1 35 C').length, 1);
});

test('a question asking whether a domain passes or publishes a record is looked up', () => {
  for (const query of ['Check whether gmail.com passes SPF and DMARC', 'Will DMARC fail for example.com?', 'Does example.com publish a v=DMARC1 record?', 'Is v=spf1 published for github.com?', 'SPF, DKIM and DMARC pass or fail for cloudflare.com?']) {
    assert.equal(givenEvidence('/email-security', { query }), null, query);
  }
});

test('asking for a result, or a drop in hashprice, is not read as stated evidence', () => {
  for (const query of ['Please check whether gmail.com passes SPF and DMARC', 'For gmail.com, check if it passes SPF and DMARC', 'Tell me if example.com passes DMARC', 'Audit example.com: SPF, DKIM, DMARC pass/fail']) {
    assert.equal(givenEvidence('/email-security', { query }), null, query);
  }
  const base = 'difficulty 100,000,000,000,000, reward 3.15 BTC. ';
  assert.equal(suppliedFigures(`${base}How much does hashprice drop after a +4% difficulty retarget?`).change, 4);
  assert.equal(suppliedFigures(`${base}How much lower is hashprice with a 4% difficulty increase?`).change, 4);
});
