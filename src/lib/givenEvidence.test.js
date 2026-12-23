import { test } from 'node:test';
import assert from 'node:assert/strict';
import { givenEvidence } from './givenEvidence.js';
import { extractTrackingNumber } from '../routes/checkPackageStatus.js';
import { extractName } from '../routes/checkSanctionsScreeningMatch.js';
import { stripAskNoise } from '../routes/checkWeatherForecastVerify.js';

const g = (path, question) => givenEvidence(path, { question });

test('a holder count is read from the pasted snapshot row of the named token', () => {
  const r = g('/token-holders', 'Count of distinct holders for PEPE on Ethereum: what figure does the attached snapshot report? Blockscout token snapshot for Ethereum, retrieved 16 December 2026: | symbol | address | holders_count | total_supply | decimals | |---|---|---|---|---| | PEPE | 0x6982508145454ce325ddbe47a25d4ec3d2311933 | 580697 | 420689899644005296947347711844012 | 18 | | YFI | 0x0bc529c00c6401aef6d220be8c6ea1667f6ad93e | 56164 | 36666000000000000000000 | 18 |');
  assert.equal(r?.row?.symbol, 'PEPE');
  assert.equal(Number(r.row.holders), 580697);
});

test('a market question with its outcome supplied is resolved from it, one without is not', () => {
  assert.ok(g('/event-outcome', "Market: 'Will Bitcoin reach $100,000 USD on Coinbase spot (`BTC-USD`) before January 1, 2025 00:00 UTC?' Coinbase `BTC-USD` traded above $100,000 on December 5, 2024 (peaking >$108k in Dec 2024). Resolution?"));
  assert.equal(g('/event-outcome', 'Will the Portland Trail Blazers win the Western Conference? Resolution criteria: This market will resolve to "Yes" if the team wins the 2026 title.'), null);
});

test('a supplied parcel timeline is used, a bare tracking number is not', () => {
  assert.ok(g('/package-status', 'Australia Post 33ABC123456701000935001. Timeline: "Delivered to parcel locker" 15 Dec 2:14pm, Parcel Locker 102345678, Parramatta NSW. Has it been delivered?'));
  assert.ok(g('/package-status', "What's happening with DEMO-PKG-0010? Entries: 8 Feb 02:10 sorted, Chicago; 8 Feb 09:00 departed Chicago; 9 Feb 14:00 weather delay, flight cancelled, held in Chicago; 10 Feb 07:00 departed Chicago by ground transport."));
  assert.equal(g('/package-status', 'Where is 33ABC123456701000935001?'), null);
});

test('a described contract is reviewed, pasted full source and addresses go to the route', () => {
  assert.ok(g('/smart-contract-audit', 'Audit a token staking contract where withdraw() sends ether with msg.sender.call before it sets the balance to zero.'));
  // A quoted formula that divides first is stated by the route itself.
  assert.equal(g('/smart-contract-audit', 'Audit a token staking contract where rewards are calculated using integer division: reward = (stakedAmount * rate) / totalStaked * elapsed; where totalStaked is large.'), null);
  assert.equal(g('/smart-contract-audit', 'Review this pinned source: pragma solidity ^0.4.24; contract A { mapping(address => uint) balance; function add(uint v) public { balance[msg.sender] += v; } }'), null);
});

test('names and numbers come out of whole-sentence questions', () => {
  assert.equal(extractTrackingNumber("What's happening with DEMO-PKG-0010? Entries: 8 Feb 02:10 sorted, Chicago"), 'DEMO-PKG-0010');
  assert.equal(extractName('A port agent wants to bunker fuel for the vessel BICENTENARIO XI. Are we clear to proceed from a sanctions-screening point of view?'), 'BICENTENARIO XI');
  assert.equal(extractName('Does RESEARCH AND DEVELOPMENT COMPANY TR INDUSTRIES appear on OFAC, UK, UN or EU sanctions lists?'), 'RESEARCH AND DEVELOPMENT COMPANY TR INDUSTRIES');
  assert.equal(stripAskNoise('Weather forecast verify for Chicago, USA on 2024-01-15 (asked 2026-12-20): what were the temperatures?'), 'Chicago, USA on 2024-01-15 : what were the temperatures?');
});
