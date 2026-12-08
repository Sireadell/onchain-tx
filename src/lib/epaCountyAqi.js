// Official US county daily AQI from EPA AirData's pre-generated yearly files
// (daily_aqi_by_county_<year>.zip, keyless). Scored AIR_QUALITY questions name
// a county by its AQS state/county key ("Prince William, Virginia (AQS
// state/county key 51153)") and expect EPA's figure for that day, which a
// modelled city reading cannot match: Prince William on 2025-07-09 is 34 in
// the EPA file and the model said 79.

import { unzipFirst } from './caisoOasis.js';

const FILE_URL = (year) => `https://aqs.epa.gov/aqsweb/airdata/daily_aqi_by_county_${year}.zip`;
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_YEARS_CACHED = 2;
const TIMEOUT_MS = 25_000;

// year -> { text, at } ; the CSV text is kept whole (about 26 MB a year) and
// searched with indexOf, far smaller than an object per row.
const cache = new Map();
const inflight = new Map();

export function __resetEpaCacheForTesting() {
  cache.clear();
  inflight.clear();
}

// "AQS state/county key 51153", "state/county code 08-047", "FIPS 51153",
// "state code 51, county code 153".
export function parseCountyKey(text) {
  const t = String(text ?? '');
  let m = /\b(?:AQS|FIPS|state\s*\/\s*county)\b[^.;)]{0,40}?\b(\d{2})[-\s]?(\d{3})\b/i.exec(t);
  if (m) return { state: m[1], county: m[2] };
  m = /\bstate\s+code\s*:?\s*(\d{1,2})\b[^.;]{0,20}?\bcounty\s+code\s*:?\s*(\d{1,3})\b/i.exec(t);
  if (m) return { state: m[1].padStart(2, '0'), county: m[2].padStart(3, '0') };
  return null;
}

async function loadYear(year) {
  const hit = cache.get(year);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.text;
  if (inflight.has(year)) return inflight.get(year);
  const p = (async () => {
    const res = await fetch(FILE_URL(year), { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'txlens-miner/1.0' } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`aqs.epa.gov returned HTTP ${res.status}`);
    const { text } = unzipFirst(Buffer.from(await res.arrayBuffer()));
    cache.set(year, { text, at: Date.now() });
    while (cache.size > MAX_YEARS_CACHED) cache.delete(cache.keys().next().value);
    return text;
  })().finally(() => inflight.delete(year));
  inflight.set(year, p);
  return p;
}

function splitCsv(line) {
  return line.split(',').map((f) => f.replace(/^"|"$/g, ''));
}

// Returns the EPA row for that county and day, { published: false } when the
// year's file does not reach that date yet, or { found: false } when EPA has
// no monitor reading for that county on that day.
export async function countyDailyAqi({ state, county }, date) {
  const year = date.slice(0, 4);
  const text = await loadYear(year);
  if (!text) return { published: false };
  const key = `"${state}","${county}","${date}"`;
  const i = text.indexOf(key);
  if (i < 0) {
    const lastDate = text.slice(text.lastIndexOf('\n', text.length - 2) + 1).match(/"(\d{4}-\d{2}-\d{2})"/)?.[1];
    const countyListed = text.includes(`"${state}","${county}","`);
    if (lastDate && date > lastDate) return { published: false, through: lastDate };
    return { found: false, countyListed };
  }
  const start = text.lastIndexOf('\n', i) + 1;
  const end = text.indexOf('\n', i);
  const f = splitCsv(text.slice(start, end < 0 ? undefined : end).trim());
  return {
    found: true,
    state_name: f[0],
    county_name: f[1],
    state_code: f[2],
    county_code: f[3],
    date: f[4],
    aqi: Number(f[5]),
    category: f[6],
    defining_parameter: f[7],
    defining_site: f[8],
    sites_reporting: Number(f[9]),
  };
}
