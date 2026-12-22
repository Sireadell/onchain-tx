import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenWashQuestion, parseDay, parseObserved, screenMakers } from './washScreen.js';

test('wash: reads ISO and written dates', () => {
  assert.equal(parseDay('on 2024-11-19?'), '2024-11-19');
  assert.equal(parseDay('on Feb 1, 2025?'), '2025-02-01');
  assert.equal(parseDay('on 13 July 2024?'), '2024-07-13');
  assert.equal(parseDay('for January 25, 2025 on Solana'), '2025-01-25');
});

test('wash: zero-risk makers are those within 2% of buy plus sell', () => {
  const s = screenMakers([{ buy: 3591, sell: 3592 }, { buy: 1215, sell: 1221 }, { buy: 60.74, sell: 34.1 }, { buy: 0, sell: 121 }]);
  assert.equal(s.zr, 2);
  assert.equal(s.both, 3);
  assert.equal(Math.round(s.zrVol), 9619);
});

test('wash: stated maker figures give a fixed share and verdict', () => {
  const q = 'Did token gpjsfzwmzdahw5vtyapreb4yxcdeceirvru8np51pump on Solana show wash trading on 2024-11-19? '
    + 'Observed: 8 makers, 9884 USD traded. Largest makers: 3591 bought / 3592 sold; 1215 bought / 1221 sold; 60.74 bought / 34.10 sold.';
  assert.equal(parseObserved(q).count, 8);
  const r = screenWashQuestion(q);
  assert.equal(r.verdict, 'Likely wash trading');
  assert.equal(r.wash_maker_count, 2);
  assert.ok(Math.abs(r.wash_volume_pct - 97.3) < 0.1);
  assert.match(r.summary, /2 of 8 makers/);
  assert.match(r.summary, /Zenodo record 17830944/);
});

test('wash: one-sided makers are no clear sign, not organic proof', () => {
  const r = screenWashQuestion('How much of the 2024-12-23 volume in 9sazxmuevpym19vvta1cvgqfuh3ujvs1gszutpg2pump on Solana looks artificial? '
    + 'Observed: 3 makers, 136 USD traded. Largest makers: 0.00 bought / 121 sold; 13.32 bought / 0.00 sold; 0.00 bought / 1.30 sold.');
  assert.equal(r.verdict, 'No clear sign');
  assert.equal(r.wash_volume_pct, 0);
  assert.match(r.summary, /not proof of organic/);
});

test('wash: a token and day in the study are read from the stored copy', () => {
  const r = screenWashQuestion('Check the artificial-volume evidence for 0x2ac895feba458b42884dcbcb47d57e44c3a303c8 (bsc) on 2024-01-24.');
  assert.equal(r.verdict, 'Likely wash trading');
  assert.equal(r.maker_count, 8);
  assert.ok(Math.abs(r.wash_volume_pct - 95.2) < 0.1);
  assert.match(r.summary, /detected wash-trading days includes this day/);
});

test('wash: a covered token on an uncovered day is insufficient data, not organic', () => {
  const r = screenWashQuestion('Did HiR73MGyBDTJBivKUSd4PJcMTp4YjntfhAvvGJdXpump on Solana show artificial volume on 2023-01-01?');
  assert.equal(r.verdict, 'Insufficient data');
  assert.match(r.summary, /cannot be called organic/);
  assert.match(r.summary, /2025-02-01/);
});

test('wash: graph feature rows are classified by fixed thresholds', () => {
  const hi = screenWashQuestion('Classify wash-trading vs organic flow for Base pair 0x66f5a6 (batch_v2_5): block_0_buyers=12, shared_funder_ratio=0.77, round_trip_volume_pct=0.71, weibull_arrival_k=3.85.');
  assert.equal(hi.verdict, 'Likely wash trading');
  assert.match(hi.summary, /k=3\.85/);
  const lo = screenWashQuestion('Classify wash-trading vs organic flow for Base pair 0xcc2bg2 (batch_v2_11): block_0_buyers=6, shared_funder_ratio=0.08, round_trip_volume_pct=0.06, weibull_arrival_k=1.07.');
  assert.equal(lo.verdict, 'No clear sign');
});

test('wash: a reasoning scenario with no data is left to the judge', () => {
  assert.equal(screenWashQuestion('A collector sells a rare card to a friend at a discount using real payment. Is this wash trading?'), null);
});

test('wash screen: a flagged day with little flagged volume says the scale is small, and the address keeps its case', () => {
  const small = screenWashQuestion('What wash-trading signal does the archive support for 0x87e0ce18ce0ce0a86b22537b48c15e03a519b112 on bsc, dated 2024-09-07?');
  assert.equal(small.verdict, 'Likely wash trading');
  assert.match(small.summary, /The scale is small/);
  assert.match(small.summary, /not proof that one owner/);
  const sol = screenWashQuestion('Did round-trip trading inflate volume for J1ow1c3ExcJYQmgNFRPfCp1LMYRf6P3A33isDcBmpump on Solana on Jul 25 2024?');
  assert.equal(sol.verdict, 'Likely wash trading');
  assert.match(sol.summary, /J1ow1c3ExcJYQmgNFRPfCp1LMYRf6P3A33isDcBmpump/);
});
