import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWindow, windowForecast } from '../lib/weatherWindow.js';
import { issuedAt, pickAlert } from '../lib/nwsAlerts.js';
import { dropUnconfirmedLei } from './newIntents.js';

const now = Date.parse('2026-12-21T21:30:00Z');

test('a stated window is read exactly', () => {
  assert.deepEqual(readWindow('within the next 18 hours. Use UTC', now), { kind: 'hours', start: Date.parse('2026-12-21T21:00:00Z'), hours: 18, stated: false });
  const days = readWindow('How wet will Madrid be on 2026-12-20 and 2026-12-21?', now);
  assert.equal(days.start, Date.parse('2026-12-20'));
  assert.equal(days.end, Date.parse('2026-12-21'));
  assert.equal(readWindow('for the 24 hours of 2026-12-20 (UTC, asked on 2026-12-19)', now).start, Date.parse('2026-12-20'));
  assert.equal(readWindow('weather in Prague as asked at 2026-11-25 21:30 UTC', now).start, Date.parse('2026-11-25T21:30:00Z'));
  assert.equal(readWindow('weather in Prague this weekend', now), null);
});

test('a forecast table in the question is summed up', async () => {
  const out = await windowForecast('What should I expect in Helsinki (12-05 01:00 to 12-05 02:00 UTC)? hour_utc temp_c precip_mm wind_kmh gust_kmh 12-05 01:00 2.5 0.20 6.9 13.0 12-05 02:00 2.4 0.10 7.6 14.0 12-05 03:00 9.9 5.00 7.6 40.0');
  assert.equal(out.high, 2.5);
  assert.equal(out.rain, 0.3);
  assert.equal(out.gust, 14);
});

test('a bulletin is matched by issue time and area', () => {
  const at = issuedAt('issued at December 12, 2026 at 8:50 PM MST');
  assert.equal(new Date(at).toISOString(), '2026-12-13T03:50:00.000Z');
  const alerts = [{ areaDesc: 'Far Northeast Highlands', senderName: 'NWS Albuquerque NM', sent: '2026-12-12T20:50:00-07:00' }];
  assert.equal(pickAlert(alerts, 'Warning for Far Northeast Highlands, New Mexico', at).senderName, 'NWS Albuquerque NM');
  assert.equal(pickAlert(alerts, 'Warning for Somewhere Else', at), null);
});

test('an unconfirmed register code is not stated', () => {
  assert.equal(dropUnconfirmedLei('LEI is 549300F5J5W4J5J3K5J5.', ''), 'LEI is not confirmed in the register.');
  assert.equal(dropUnconfirmedLei('LEI is W38RGI023J3WT1HWRP32.', 'LEI W38RGI023J3WT1HWRP32'), 'LEI is W38RGI023J3WT1HWRP32.');
});
