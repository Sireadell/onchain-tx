import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isInterpretation } from './checkSatelliteImagery.js';
import { asksAboutEmbeddings, countVector } from './newData.js';
import { looksLikeSourcelessRequest } from './checkTextSummarization.js';
import { shift, matchCarrier, readMonths } from '../lib/btsHeadcount.js';
import { describePasted, describePort, describeSpan, portNamed } from '../lib/portWatch.js';

const days = (from, n, calls) => Array.from({ length: n }, (_, i) => ({ date: new Date(Date.parse(from) + i * 86400000).toISOString().slice(0, 10), calls: calls(i), container: 4 }));

test('questions about reading imagery are told from questions about a place', () => {
  assert.equal(isInterpretation('The hotspot sits by a refinery stack. Does this hotspot prove a new conflict strike?'), true);
  assert.equal(isInterpretation('What does the latest NDVI show near Lubbock?'), false);
});

test('questions about embeddings are told from text to embed', () => {
  assert.equal(asksAboutEmbeddings('What does the MTEB benchmark evaluate across embedding models?'), true);
  assert.equal(asksAboutEmbeddings("What is the vector embedding for the phrase 'decentralized AI'?"), false);
  assert.equal(asksAboutEmbeddings('Why did I get a message saying that my transfer is not possible?'), false);
});

test('a count vector is worked out', () => {
  const out = countVector(`Standardize counts into an L2-scaled 4D vector for "cpu mem cpu cpu mem" against ['latency', 'timeout', 'cpu', 'mem'].`);
  assert.deepEqual(out.counts, [0, 0, 3, 2]);
  assert.deepEqual(out.vector, [0, 0, 0.83205, 0.5547]);
});

test('port calls are compared and summed', () => {
  const text = days('2026-07-25', 14, (i) => (i < 7 ? 90 : 100)).map((r) => `${r.date}: calls=${r.calls} container=20`).join(' ');
  assert.equal(describePasted(`Did Shanghai see more calls? ${text}`).summary.startsWith('Shanghai saw more vessel calls: 700'), true);
  assert.equal(describeSpan('Rotterdam', days('2026-07-14', 7, () => 10), '2026-07-14', '2026-07-20').vessel_calls, 70);
  assert.equal(describeSpan('Rotterdam', days('2026-07-14', 3, () => 10), '2026-07-14', '2026-07-20'), null);
  assert.equal(describePort('Rotterdam', days('2026-11-01', 35, (i) => (i < 28 ? 50 : 60))).congestion_level, 'high');
  assert.equal(portNamed('congestion at Kaohsiung (TWKHH)'), 'Kaohsiung');
});

test('airline staff rows are read by carrier and month', () => {
  assert.equal(shift('KAQ', 13), 'XNd');
  assert.equal(matchCarrier('company Kalitta Air LLC, year 2014', [['Kalitta Air', 'KAQ']])[1], 'KAQ');
  assert.equal(matchCarrier('Acme Ltd', [['Kalitta Air', 'KAQ']]), null);
  const months = readMonths('<td>1</td><td>2014</td><td>985</td><td>26</td><td>1,011</td>', 2014);
  assert.equal(months.get(1).total, 1011);
});

test('short text to summarise is not treated as missing', () => {
  assert.equal(looksLikeSourcelessRequest('Summarize keeping who decided: The manager approved the budget, the designer chose the layout, and the client must approve.'), false);
  assert.equal(looksLikeSourcelessRequest('Summarize the latest news on interest rates.'), true);
  assert.equal(isInterpretation('Shadows inside six tanks, no foam residue around the bunds. What does this indicate?'), true);
});
