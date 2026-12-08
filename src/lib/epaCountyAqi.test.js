import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { parseCountyKey, countyDailyAqi, __resetEpaCacheForTesting } from './epaCountyAqi.js';
import { hourFromText, pickHit } from '../routes/newData.js';

// One-file zip, the shape EPA AirData serves.
function zipOf(name, text) {
  const data = zlib.deflateRawSync(Buffer.from(text));
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(nameBuf.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(data.length, 20);
  cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt32LE(0, 42);
  const cdOffset = local.length + nameBuf.length + data.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, nameBuf, data, cd, nameBuf, eocd]);
}

const CSV = [
  '"State Name","county Name","State Code","County Code","Date","AQI","Category","Defining Parameter","Defining Site","Number of Sites Reporting"',
  '"Colorado","Gilpin","08","047","2025-03-11",49,"Good","Ozone","08-047-0003",1',
  '"Virginia","Prince William","51","153","2025-07-09",34,"Good","Ozone","51-153-0009",1',
  '"Virginia","Prince William","51","153","2025-07-10",52,"Moderate","Ozone","51-153-0009",1',
].join('\n');

function stubEpa(t) {
  __resetEpaCacheForTesting();
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const s = String(url);
    if (s.includes('daily_aqi_by_county_2025')) return new Response(zipOf('daily_aqi_by_county_2025.csv', CSV));
    if (s.includes('daily_aqi_by_county_')) return new Response('', { status: 404 });
    return original(url, init);
  };
  t.after(() => { globalThis.fetch = original; __resetEpaCacheForTesting(); });
}

test('parseCountyKey reads the AQS state/county key from real scorer wording', () => {
  assert.deepEqual(parseCountyKey('For Prince William, Virginia (AQS state/county key 51153), give the county AQI recorded on 2025-07-09.'), { state: '51', county: '153' });
  assert.deepEqual(parseCountyKey('What was the overall US AQI for Gilpin, Colorado (AQS state/county key 08047) on 2025-03-11?'), { state: '08', county: '047' });
  assert.deepEqual(parseCountyKey('state code 6, county code 37 on 2025-01-02'), { state: '06', county: '037' });
  assert.equal(parseCountyKey('What is the AQI in Denver on 2025-03-11?'), null);
});

test('countyDailyAqi returns the EPA row for that county and day', async (t) => {
  stubEpa(t);
  const row = await countyDailyAqi({ state: '51', county: '153' }, '2025-07-09');
  assert.equal(row.found, true);
  assert.equal(row.aqi, 34);
  assert.equal(row.category, 'Good');
  assert.equal(row.defining_site, '51-153-0009');
});

test('countyDailyAqi says when the year file is not published', async (t) => {
  stubEpa(t);
  assert.equal((await countyDailyAqi({ state: '51', county: '153' }, '2019-01-01')).published, false);
  assert.equal((await countyDailyAqi({ state: '51', county: '153' }, '2025-12-30')).published, false);
});

test('hourFromText reads a named UTC hour', () => {
  assert.equal(hourFromText('Report the PM2.5 reading and US AQI for Lima at 2026-11-04 21:00 UTC.'), 21);
  assert.equal(hourFromText('AQI in Lima at 07:00 UTC'), 7);
  assert.equal(hourFromText('AQI in Lima on 2026-11-04'), null);
});

test('pickHit prefers a geocoder result in the named state', () => {
  const results = [
    { name: 'Prince William', admin1: 'Indiana', country: 'United States' },
    { name: 'Prince William', admin1: 'Virginia', country: 'United States' },
  ];
  assert.equal(pickHit(results, 'For Prince William, Virginia, give the AQI').admin1, 'Virginia');
  assert.equal(pickHit(results, 'AQI in Prince William').admin1, 'Indiana');
});
