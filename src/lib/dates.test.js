import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findDates, firstDate } from './dates.js';
import { parseDate } from './gameLookup.js';
import { parseDay } from './washScreen.js';
import { namedDate } from './datedRates.js';
import { datesIn as forecastDates } from './forecastVerify.js';
import { parseWhen } from './whenParse.js';
import { historicalDateParam } from './asOfDate.js';
import { askedReportDate } from './assetReserve.js';
import { parseUtc, deadlineFromRecord } from './bookingRecord.js';
import { issuedAt } from './nwsAlerts.js';
import { parsePriceTarget } from './pastPriceTarget.js';
import { parseCalendarDate } from './questionParse.js';
import { pastDateFromText } from '../routes/newData.js';
import { datesIn as sceneDates } from '../routes/checkSatelliteImagery.js';
import { filingDateFromText, parseAnnualQuestion } from '../routes/checkRegulatoryFilingMonitor.js';
import { notAboutNow } from '../routes/newIntents.js';

const STYLES = [
  '2015-04-07', '2015/04/07', '7 April 2015', '07 Apr 2015', '7th of April, 2015', '7-Apr-2015',
  'April 7, 2015', 'Apr 7th 2015', 'April the 7th, 2015', 'Apr. 7, 2015', '07.04.2015', '04/07/2015',
];

const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const READERS = {
  shared: (s) => firstDate(`What happened on ${s}?`),
  sports: (s) => parseDate(`Who won on ${s}?`),
  washTrading: (s) => parseDay(`Screen the trades of ${s}`),
  interestRates: (s) => namedDate(`SOFR on ${s}`),
  forecastCheck: (s) => forecastDates(`forecast for ${s}`)[0],
  gridPrice: (s) => day(parseWhen(`price on ${s}`).at.getTime()),
  stockAndCrypto: (s) => historicalDateParam({ date: s })?.isoDay,
  reserves: (s) => askedReportDate(`reserves on ${s}`),
  bookings: (s) => day(parseUtc(`${s} 11:30 UTC`)),
  weatherBulletin: (s) => day(issuedAt(`issued ${s} at 8:50 PM UTC`)),
  airQualityAndLoans: (s) => pastDateFromText(`rate on ${s}`),
  satellite: (s) => day(sceneDates(`image of ${s}`)[0].at),
  filings: (s) => filingDateFromText(`Filed on ${s}?`),
  annualFiling: (s) => parseAnnualQuestion(`10-K for the fiscal year ended ${s}`)?.periodEnd,
};

for (const [name, read] of Object.entries(READERS)) {
  test(`dates: ${name} reads every written style`, () => {
    for (const style of STYLES) assert.equal(read(style), '2015-04-07', `${name} on "${style}"`);
  });
}

test('dates: price target, travel and weather readers take any style', () => {
  for (const style of STYLES) {
    assert.ok(parsePriceTarget(`Did BTC reach $100,000 before ${style}?`, Date.UTC(2026, 0, 1)), style);
    assert.equal(notAboutNow(`delays on ${style}`), true, style);
  }
  const now = new Date('2027-04-01T00:00:00Z');
  for (const style of ['2027-04-07', '7-Apr-2027', '07.04.2027', 'April 7, 2027', '7th of April 2027']) assert.equal(parseCalendarDate(`rain on ${style}?`, now)?.date, '2027-04-07', style);
});

test('dates: a booking deadline is read in any style', () => {
  for (const style of STYLES) {
    const r = deadlineFromRecord(`Ticket by ${style} 11:30 UTC. Current time ${style} 10:00 UTC.`);
    assert.equal(r?.locked, true, style);
  }
});

test('dates: things that only look like dates are not read', () => {
  for (const s of ['version 1.2.2005', 'IP 10.12.2005.1', 'April 31, 2005', '2005-13-01', 'you may 2 request it', 'order 12/2005', 'path /2005/04/07/post', 'range 3-5 2005']) assert.equal(firstDate(s), null, s);
  assert.equal(firstDate('25/12/2005'), '2005-12-25');
  assert.deepEqual(findDates('between January 2023 and 2024-03-05', { monthOnly: true }).map((f) => f.iso), ['2023-01', '2024-03-05']);
});

test('dates: ranges, tagged dates and product names are read correctly', () => {
  for (const s of ['2026-12-20/2026-12-21', '2026-12-20-2026-12-21']) assert.deepEqual(findDates(s).map((f) => f.iso), ['2026-12-20', '2026-12-21'], s);
  assert.equal(firstDate('BTC-2024-12-27 close'), '2024-12-27');
  assert.equal(firstDate('https://x.gov/content/pkg/FR-2024-01-03/pdf/a.pdf'), '2024-01-03');
  assert.equal(firstDate('https://x.com/2026/12/20/story'), null);
  assert.deepEqual(findDates('Sentinel-2 May 2023 flooding', { monthOnly: true }).map((f) => f.iso), ['2023-05']);
  assert.deepEqual(findDates('Sentinel-2 January 2023', { monthOnly: true }).map((f) => f.iso), ['2023-01']);
});
