// A question that hands over its own air readings wants them worked through,
// not replaced by today's reading for a place guessed from the sentence.
// US EPA breakpoints as in force since 6 May 2024.
const BANDS = [[0, 50], [51, 100], [101, 150], [151, 200], [201, 300], [301, 500]];
const POLLUTANTS = [
  { name: 'ozone (8-hour)', words: '(?:ozone|O3)', unit: 'ppm', decimals: 3, edges: [[0, 0.054], [0.055, 0.07], [0.071, 0.085], [0.086, 0.105], [0.106, 0.2]] },
  { name: 'PM2.5 (24-hour)', words: 'PM\\s?2\\.5', unit: 'ug', decimals: 1, edges: [[0, 9], [9.1, 35.4], [35.5, 55.4], [55.5, 125.4], [125.5, 225.4], [225.5, 325.4]] },
  { name: 'PM10 (24-hour)', words: 'PM\\s?10', unit: 'ug', decimals: 0, edges: [[0, 54], [55, 154], [155, 254], [255, 354], [355, 424], [425, 604]] },
  { name: 'nitrogen dioxide (1-hour)', words: '(?:nitrogen dioxide|NO2)', unit: 'ppb', decimals: 0, edges: [[0, 53], [54, 100], [101, 360], [361, 649], [650, 1249], [1250, 2049]] },
  { name: 'sulfur dioxide (1-hour)', words: '(?:sulfur dioxide|sulphur dioxide|SO2)', unit: 'ppb', decimals: 0, edges: [[0, 35], [36, 75], [76, 185], [186, 304]] },
  { name: 'carbon monoxide (8-hour)', words: '(?:carbon monoxide)', unit: 'ppm', decimals: 1, edges: [[0, 4.4], [4.5, 9.4], [9.5, 12.4], [12.5, 15.4], [15.5, 30.4], [30.5, 50.4]] },
];
const UNIT = '(ppm|ppb|(?:µ|μ|u)g\\s*/\\s*m(?:³|\\^?3))';
const CATEGORY = ['Good', 'Moderate', 'Unhealthy for Sensitive Groups', 'Unhealthy', 'Very Unhealthy', 'Hazardous'];

function reading(text, p) {
  const after = new RegExp(`${p.words}[^\\d;,.?]{0,30}?(\\d+(?:\\.\\d+)?)\\s*${UNIT}`, 'i').exec(text);
  const before = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${UNIT}\\s+(?:of\\s+)?${p.words}(?![\\d.])`, 'i').exec(text);
  const m = after ?? before;
  if (!m) return null;
  let value = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (p.unit === 'ug') return /g/.test(unit) ? value : null;
  if (/g/.test(unit)) return null;
  if (p.unit === 'ppm' && unit === 'ppb') value /= 1000;
  if (p.unit === 'ppb' && unit === 'ppm') value *= 1000;
  return value;
}

export function aqiFromReading(p, value) {
  const step = 10 ** p.decimals;
  const c = Math.floor(value * step + 1e-6) / step;
  const i = p.edges.findIndex(([, hi]) => c <= hi);
  if (i < 0) return null;
  const [lo, hi] = p.edges[i];
  const [ilo, ihi] = BANDS[i];
  return { aqi: Math.round(((ihi - ilo) / (hi - lo)) * (c - lo) + ilo), category: CATEGORY[i] };
}

function seriesAnswer(text) {
  const points = [...text.matchAll(/\b(\d{2})h=(\d+(?:\.\d+)?)/g)].map((m) => ({ hour: m[1], value: Number(m[2]) }));
  if (points.length < 6) return null;
  const low = /\b(?:lowest|minimum|how low)\b/i.test(text);
  if (!low && !/\b(?:highest|maximum|peak|how high)\b/i.test(text)) return null;
  const best = points.reduce((a, b) => ((low ? b.value < a.value : b.value > a.value) ? b : a));
  const hours = points.filter((q) => q.value === best.value).map((q) => `${q.hour}:00`);
  const index = /european/i.test(text) ? 'European AQI' : 'AQI';
  const answer = `The ${index} ${low ? 'fell to' : 'peaked at'} ${best.value} at ${hours.join(' and ')} UTC, the ${low ? 'lowest' : 'highest'} of the ${points.length} hourly values supplied.`;
  return { answer, aqi: best.value };
}

export function givenAirReadings(question) {
  const raw = String(question ?? '');
  const series = seriesAnswer(raw);
  if (series) return series;
  if (!/\bAQI\b|air quality index/i.test(raw)) return null;
  const text = raw.replace(/\([^)]*\)/g, ' ');
  const rows = [];
  for (const p of POLLUTANTS) {
    const value = reading(text, p);
    if (value === null) continue;
    const r = aqiFromReading(p, value);
    if (r) rows.push({ pollutant: p.name, ...r });
  }
  if (!rows.length) return null;
  const top = rows.reduce((a, b) => (b.aqi > a.aqi ? b : a));
  const parts = rows.map((r) => `${r.pollutant} ${r.aqi}`).join(', ');
  const answer = `The overall US AQI is ${top.aqi} (${top.category}), set by ${top.pollutant}.${rows.length > 1 ? ` Sub-indices: ${parts}.` : ''} Computed from the readings supplied with US EPA breakpoints in force since 6 May 2024.`;
  return { answer, aqi: top.aqi, category: top.category, defining_parameter: top.pollutant };
}
