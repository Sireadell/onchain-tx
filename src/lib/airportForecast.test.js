import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchForecasts, forecastSentence } from './airportForecast.js';

const icao = (c) => ({ LHR: 'EGLL', FRA: 'EDDF' }[c] ?? `K${c}`);
const stub = (list, ok = true) => async () => ({ ok, status: ok ? 200 : 503, json: async () => list });

test('forecasts are matched to each airport and missing ones are marked', async () => {
  const out = await fetchForecasts(['LHR', 'FRA'], icao, stub([{ icaoId: 'EGLL', issueTime: 't', rawTAF: 'TAF EGLL 191657Z 1918/2024 11010KT 9999 SCT025' }]));
  assert.equal(out[0].taf, 'TAF EGLL 191657Z 1918/2024 11010KT 9999 SCT025');
  assert.equal(out[1].taf, null);
  assert.equal(out[1].station, 'EDDF');
});

test('an upstream error is thrown so the caller can fall back', async () => {
  await assert.rejects(fetchForecasts(['LHR'], icao, stub([], false)), /HTTP 503/);
});

test('the forecast sentence trims long forecasts and is empty with nothing to say', () => {
  assert.equal(forecastSentence([{ airport: 'LHR', taf: null }]), '');
  const long = forecastSentence([{ airport: 'LHR', taf: 'X'.repeat(500) }], 50);
  assert.match(long, /LHR: X{50}\.\.\./);
});
