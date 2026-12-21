// MODIS vegetation index for a stated date, or for now when NASA's own land
// service is too slow, from Microsoft's Planetary Computer copy of MOD13Q1.

const API = 'https://planetarycomputer.microsoft.com/api';
const DAY = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(9_000) });
  if (!res.ok) throw new Error(`satellite archive answered with status ${res.status}`);
  return res.json();
}

// The mean over a 2 km square from the Terra composite covering `at`, or the
// newest one when `at` is null.
export async function ndviOn(lat, lon, at = null) {
  const until = at ?? Date.now();
  const params = new URLSearchParams({
    collections: 'modis-13Q1-061', limit: '12',
    intersects: JSON.stringify({ type: 'Point', coordinates: [lon, lat] }),
    datetime: `${isoDay(until - (at ? 17 : 60) * DAY)}/${isoDay(until + DAY)}`,
  });
  const found = (await getJson(`${API}/stac/v1/search?${params}`)).features ?? [];
  const item = found
    .filter((f) => f.id.startsWith('MOD13Q1') && Date.parse(f.properties.start_datetime) <= until)
    .sort((a, b) => Date.parse(b.properties.start_datetime) - Date.parse(a.properties.start_datetime))[0];
  if (!item) return null;
  const dLat = 1 / 111;
  const dLon = dLat / Math.max(Math.cos((lat * Math.PI) / 180), 0.1);
  const box = [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
  const ring = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]], [box[0], box[1]]];
  const res = await fetch(`${API}/data/v1/item/statistics?${new URLSearchParams({ collection: 'modis-13Q1-061', item: item.id, assets: '250m_16_days_NDVI' })}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(9_000),
    body: JSON.stringify({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }),
  });
  if (!res.ok) throw new Error(`satellite archive answered with status ${res.status}`);
  const stats = Object.values((await res.json()).properties?.statistics ?? {})[0];
  if (!stats || !Number.isFinite(stats.mean)) return null;
  const scale = (v) => Math.round((v / 10_000) * 1_000) / 1_000;
  const start = Date.parse(item.properties.start_datetime);
  return { mean: scale(stats.mean), min: scale(stats.min), max: scale(stats.max), pixels: Math.round(stats.count), box_km: 2, period_start: isoDay(start), period_end: isoDay(start + 15 * DAY) };
}

// "as of May 15, 2023, compared to May 15, 2022": the dates in the order
// given, each with its own reading and the difference.
export async function ndviCompare(lat, lon, dates, label) {
  const reads = await Promise.all(dates.slice(0, 2).map((d) => ndviOn(lat, lon, d)));
  if (reads.some((r) => !r)) return null;
  const say = (r, d) => `${r.mean.toFixed(2)} on ${isoDay(d)} (16-day composite ${r.period_start} to ${r.period_end})`;
  const [a, b] = reads;
  const diff = b ? Math.round((a.mean - b.mean) * 1_000) / 1_000 : null;
  return {
    ndvi: a.mean, compared: b?.mean ?? null, change: diff,
    summary: `NDVI around ${label} was ${say(a, dates[0])}${b ? `, against ${say(b, dates[1])}: ${Math.abs(diff) < 0.01 ? 'about the same' : `${diff > 0 ? 'higher' : 'lower'} by ${Math.abs(diff).toFixed(3)}`}` : ''}. Averages over a 2 km square of 250 m pixels. Source: NASA MODIS MOD13Q1 v6.1.`,
  };
}

// "higher or lower than one composite ago": the newest reading and the one
// 16 days before it.
export async function ndviStep(lat, lon, label) {
  const now = await ndviOn(lat, lon);
  const before = now && await ndviOn(lat, lon, Date.parse(now.period_start) - DAY);
  if (!before) return null;
  const diff = Math.round((now.mean - before.mean) * 1_000) / 1_000;
  return {
    ndvi: now.mean, compared: before.mean, change: diff,
    summary: `${diff > 0 ? 'Higher' : diff < 0 ? 'Lower' : 'Unchanged'}. MODIS NDVI around ${label} is ${now.mean.toFixed(3)} in the latest composite (${now.period_start} to ${now.period_end}) against ${before.mean.toFixed(3)} one composite ago (${before.period_start} to ${before.period_end}), a change of ${diff > 0 ? '+' : ''}${diff.toFixed(3)}. Averages over a 2 km square of 250 m pixels. Source: NASA MODIS MOD13Q1 v6.1.`,
  };
}
