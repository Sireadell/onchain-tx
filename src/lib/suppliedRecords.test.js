import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holdFromRecord, statusFromRecord, lockFromRecord } from './bookingRecord.js';
import { parcelFacts, fitVerdict } from './parcelSize.js';
import { quotedPassage, nasaId, ecbMatch, alignPassage } from './provenance.js';
import { wikimediaByName, fileNameHint } from './imageCaption.js';
import { wordCap, trimToWords, countWords } from '../routes/checkTextSummarization.js';
import { wantsAltTextOnly } from '../routes/newIntents.js';

test('booking record: time left on a hold, plain text record', () => {
  const r = holdFromRecord('Count down the fare hold on NFVBER: how long is left as of the record timestamp? Reservation record as retrieved at 2026-10-16 21:40 UTC: Operator: Vantage Air Departure: 29 Oct 2026, 12:00 UTC PNR: NFVBER Hold window: 48 hours Seats held: 1 Snapshot taken (UTC): 2026-10-16 21:40 UTC Hold created (UTC): 16 Oct 2026, 14:15 Fare per seat: EUR 69.00');
  assert.equal(r.locked, true);
  assert.equal(r.expires_at, '2026-10-18T14:15:00.000Z');
  assert.match(r.summary, /40 hours 35 minutes/);
});

test('booking record: time left on a hold, JSON record', () => {
  const r = holdFromRecord('Is the fare hold on PNR MFZ26X still valid? Booking record snapshot (JSON excerpt, retrieved 2026-11-09 00:38 UTC): {"fare_per_seat": "EUR 79.00", "snapshot_taken_utc": "2026-11-09 00:38 UTC", "departure": "2026-11-22 20:45 UTC", "pnr": "MFZ26X", "hold_created_utc": "2026-11-08 09:00 UTC", "hold_window": "24 hours"}');
  assert.equal(r.expires_at, '2026-11-09T09:00:00.000Z');
  assert.match(r.summary, /8 hours 22 minutes/);
});

test('booking record: stated statuses', () => {
  assert.equal(statusFromRecord('Waitlist SQ-WL-318: "Waitlisted — no seat confirmed." Locked?').locked, false);
  assert.equal(statusFromRecord('Award search: "1 Classic Reward seat showing available; user has not clicked Book." Locked?').locked, false);
  assert.equal(statusFromRecord('Eurostar ES-773419: status "Ticket issued – seat reserved and confirmed". Is it locked?').locked, true);
  assert.equal(statusFromRecord('PF-4409: "Price Freeze active until 21 Dec 14:00 UTC; cap up to $200 difference." Checked 18 Dec. Locked?').locked, 'price only');
  assert.equal(lockFromRecord('Is my fare locked for JFK to LHR, booking ABC123?'), null);
});

test('parcel size: girth, length and weight', () => {
  assert.match(parcelFacts('Box measures 52 in long × 22 in wide × 20 in high (40 lb).').text, /length plus girth is 136 in/);
  assert.match(parcelFacts('aluminum extrusions (length 3.2m, weight 18 kg)').text, /126 in.*39\.7 lb/);
  assert.equal(parcelFacts('FedEx Ground 10001 to 90210').text, '');
});

test('provenance: passages, ids and the ECB feed', () => {
  assert.equal(quotedPassage('Is "ECB wage tracker at 2.7% in 2027" a real ECB headline?'), 'ECB wage tracker at 2.7% in 2027');
  assert.equal(nasaId('the NASA record KSC-19690518-MH-NAS01-0001-Apollo_10_Launch_Mission_Report-HM_135 title'), 'KSC-19690518-MH-NAS01-0001-Apollo_10_Launch_Mission_Report-HM_135');
  const xml = '<item><title><![CDATA[ECB wage tracker at 2.7% in 2027]]></title><pubDate>Fri, 18 Dec 2026 10:00:00 +0100</pubDate></item>';
  assert.match(ecbMatch(xml, 'ECB wage tracker at 2.7% in 2027'), /titled exactly/);
  assert.match(ecbMatch(xml, 'ECB buys gold'), /has no release/);
});

test('image caption: Wikimedia by name and file name hint', () => {
  assert.equal(wikimediaByName('https://upload.wikimedia.org/wikipedia/commons/thumb/a/a4/Ada_Lovelace_portrait.jpg/800px-Ada_Lovelace_portrait.jpg'), 'https://commons.wikimedia.org/wiki/Special:FilePath/Ada_Lovelace_portrait.jpg?width=960');
  assert.equal(fileNameHint('https://x.org/VizWiz_train_00000230.jpg'), null);
  assert.match(fileNameHint('https://x.org/The_Great_Wave_off_Kanagawa.png'), /Great Wave/);
  assert.equal(wantsAltTextOnly('Write clear alt-text for a chart'), true);
  assert.equal(wantsAltTextOnly('Write a caption and alt text'), false);
});

test('summary: stated word limits', () => {
  assert.equal(wordCap('Summarize in under 40 words: text'), 39);
  assert.equal(wordCap('Summarize in 25 words or fewer: text'), 25);
  assert.equal(wordCap('Summarize this'), null);
  assert.ok(countWords(trimToWords('One two three four. Five six seven eight nine ten.', 6)) <= 6);
});

test('parcel size: verdicts from published limits', () => {
  const v = (q) => fitVerdict(q)?.verdict ?? null;
  assert.equal(v('oversized aluminum extrusions (length 3.2m, weight 18 kg) via standard UPS/FedEx Ground parcel tiers'), 'not serviceable');
  assert.equal(v('Box measures 52 in long × 22 in wide × 20 in high (40 lb). Check USPS length+girth limit'), 'not serviceable');
  assert.equal(v('Can a manufacturer ship a damaged/recalled 80 Wh lithium-ion laptop battery by air under 49 CFR 173.185(f)?'), 'not serviceable');
  assert.equal(v('Will FedEx Ground ship a 50lb package containing non-hazardous electronics from 10001 to 90210?'), 'serviceable');
  assert.equal(v('Check whether FedEx SameDay City services 59011 Wolf Point, MT, USA [case #11] and report status.'), null);
  assert.equal(v('Check whether La Poste Colissimo services 20000 Ajaccio'), null);
  assert.equal(v('Will FedEx Ground ship a 20 lb lithium battery from 10001 to 90210?'), null);
});

test('provenance: a changed word in a quotation is found', () => {
  const src = 'Intro words here. The third is freedom from want—which means a healthy peacetime life for its inhabitants. More follows after that.';
  assert.equal(alignPassage(src, 'The third is freedom from want--which means a healthy peacetime life for its inhabitants').same, true);
  const bad = alignPassage(src, 'The third is freedom from want--which means a secure and prosperous life for its inhabitants');
  assert.equal(bad.same, false);
  assert.match(bad.text, /healthy peacetime life/);
  assert.equal(alignPassage(src, 'The manifesto was signed in a tavern by the sea'), null);
});
