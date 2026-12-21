import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInstruction } from './checkLanguageTranslation.js';
import { parseAnnualQuestion } from './checkRegulatoryFilingMonitor.js';
import { readSnapshot } from '../lib/forecastVerify.js';

test('translation requests name their language in several ways', () => {
  assert.deepEqual(parseInstruction("What is the French translation for 'Where is the train station'?"), { text: 'Where is the train station', target: 'French' });
  assert.deepEqual(parseInstruction('How do you say "They are here." in Spanish? Use a formal register.'), { text: 'They are here.', target: 'Spanish' });
  assert.deepEqual(parseInstruction('Terjemahkan ke bahasa Inggris secara sopan: Mohon kirim ulang berkasnya.'), { text: 'Mohon kirim ulang berkasnya.', target: 'English' });
});

test('an annual report question names its year', () => {
  assert.deepEqual(parseAnnualQuestion('its 10-K for the fiscal year ended September 30, 2023'), { periodEnd: '2023-09-30' });
  assert.deepEqual(parseAnnualQuestion('the FY2023 10-K'), { year: 2023 });
  assert.equal(parseAnnualQuestion('latest 8-K'), null);
});

test('an issued forecast table is read from the question', () => {
  const q = 'I need a wind forecast audit, within 5 km/h. FORECAST AS ISSUED Grid point nearest latitude 43.65, longitude -79.38 Valid 2026-07-16: high 29.8 C, low 18.4 C, rain 0.0 mm, max wind 26.7 km/h';
  const s = readSnapshot(q);
  assert.equal(s.quantity.key, 'wind');
  assert.equal(s.forecast, 26.7);
  assert.equal(s.tolerance, 5);
});
