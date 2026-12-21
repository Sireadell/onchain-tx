// Weather for the exact window a question states: "the next 18 hours", "on
// 2026-12-20 and 2026-12-21", "as asked at 2026-11-25 21:30 UTC", or a
// forecast table pasted into the question. Whole-day forecasts starting today
// answered all of these for the wrong hours.

import { resolveLocation, describeWeatherCode } from './weatherForecast.js';

const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const PAST_FORECAST = 'https://historical-forecast-api.open-meteo.com/v1/forecast';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_AHEAD_DAYS = 15;

const round1 = (n) => Math.round(n * 10) / 10;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const stamp = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
const known = (values) => values.filter((v) => typeof v === 'number' && Number.isFinite(v));
const max = (values) => (known(values).length ? Math.max(...known(values)) : null);
const min = (values) => (known(values).length ? Math.min(...known(values)) : null);
const sum = (values) => (known(values).length ? round1(known(values).reduce((a, b) => a + b, 0)) : null);

// "hour_utc temp_c precip_mm wind_kmh gust_kmh 12-05 01:00 2.5 0.00 6.9 13.0"
export function readTable(text) {
  const head = /hour_utc\s+temp_c\s+precip_mm\s+wind_kmh\s+gust_kmh/i.exec(text);
  if (!head) return null;
  const rows = [...text.slice(head.index).matchAll(/(\d\d-\d\d) (\d\d:\d\d)\s+(-?\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)/g)]
    .map((m) => ({ at: `${m[1]} ${m[2]}`, temp: Number(m[3]), rain: Number(m[4]), wind: Number(m[5]), gust: Number(m[6]) }));
  const span = /\((\d\d-\d\d \d\d:\d\d) to (\d\d-\d\d \d\d:\d\d) UTC\)/.exec(text);
  const used = span ? rows.filter((r) => r.at >= span[1] && r.at <= span[2]) : rows;
  return used.length ? used : null;
}

export function readWindow(text, now = Date.now()) {
  const t = String(text ?? '');
  const hours = /\b(?:next|within the next|coming)\s+(\d{1,3})\s*[- ]?hours?\b/i.exec(t)?.[1];
  const reference = /\b(?:reference time|as asked at|asked at|as of|issued at)\s+(20\d\d-\d\d-\d\d)[ T](\d\d:\d\d)(?::\d\d)?\s*(?:Z|UTC)/i.exec(t);
  if (reference) {
    const start = Date.parse(`${reference[1]}T${reference[2]}:00Z`);
    return { kind: 'hours', start, hours: hours ? Number(hours) : 24, stated: true };
  }
  // An "asked on" or "issued" date is when it was asked, not the day wanted.
  const wanted = t.replace(/\b(?:asked|issued|initiali[sz]ed|published)(?:\s+(?:on|at))?\s+20\d\d-\d\d-\d\d\S*/gi, ' ');
  const dates = [...new Set([...wanted.matchAll(/\b(20\d\d-\d\d-\d\d)\b/g)].map((m) => m[1]))]
    .filter((d) => Number.isFinite(Date.parse(d))).sort();
  if (dates.length) {
    const start = Date.parse(dates[0]);
    const end = Date.parse(dates.at(-1));
    if (end - start > 15 * DAY || end > now + MAX_AHEAD_DAYS * DAY) return null;
    return { kind: 'days', start, end, utc: /\bUTC\b/.test(t) };
  }
  if (hours && Number(hours) > 0 && Number(hours) <= 240) return { kind: 'hours', start: Math.floor(now / HOUR) * HOUR, hours: Number(hours), stated: false };
  return null;
}

// One retry: a brief hiccup would otherwise hand the question to the forecast
// that cannot answer for its dates.
const get = (base, params) => read(base, params).catch(() => read(base, params));

async function read(base, params) {
  const res = await fetch(`${base}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(6_000) });
  if (!res.ok) throw new Error(`forecast answered with status ${res.status}`);
  return res.json();
}

// Past days come from the archive of forecasts as they were issued.
const sourceFor = (start, now) => (start < now - 2 * DAY ? PAST_FORECAST : FORECAST);

function figures({ high, low, rain, chance, wind, gust, snow, sky }) {
  return [
    `high ${round1(high)}°C, low ${round1(low)}°C`,
    rain !== null ? `precipitation total ${rain} mm` : null,
    chance !== null ? `peak chance of precipitation ${chance}%` : null,
    wind !== null ? `maximum wind ${round1(wind)} km/h` : null,
    gust !== null ? `peak gust ${round1(gust)} km/h` : null,
    snow ? `snowfall ${snow} cm` : null,
    sky ? `conditions ${sky}` : null,
  ].filter(Boolean).join(', ');
}

async function hoursAnswer(place, window, now) {
  const end = window.start + window.hours * HOUR;
  const body = await get(sourceFor(window.start, now), {
    latitude: place.latitude, longitude: place.longitude, timezone: 'UTC',
    start_date: isoDay(window.start), end_date: isoDay(end),
    hourly: 'temperature_2m,precipitation,precipitation_probability,wind_speed_10m,wind_gusts_10m,snowfall,weather_code',
  });
  const h = body.hourly;
  const pick = h.time.map((t, i) => [Date.parse(`${t}Z`), i]).filter(([at]) => at >= window.start && at < end).map(([, i]) => i);
  const col = (name) => pick.map((i) => h[name]?.[i]);
  const out = {
    high: max(col('temperature_2m')), low: min(col('temperature_2m')), rain: sum(col('precipitation')), chance: max(col('precipitation_probability')),
    wind: max(col('wind_speed_10m')), gust: max(col('wind_gusts_10m')), snow: sum(col('snowfall')), sky: describeWeatherCode(max(col('weather_code')) ?? 0),
  };
  if (out.high === null) return null;
  const label = `${stamp(window.start)} to ${stamp(end)} UTC`;
  return { ...out, summary: `${place.name}, ${window.stated ? `the ${window.hours} hours from the time asked` : `the next ${window.hours} hours`} (${label}): ${figures(out)}. Source: Open-Meteo hourly forecast.`, window: label };
}

async function daysAnswer(place, window, now) {
  const body = await get(sourceFor(window.start, now), {
    latitude: place.latitude, longitude: place.longitude, timezone: window.utc ? 'UTC' : 'auto',
    start_date: isoDay(window.start), end_date: isoDay(window.end),
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,snowfall_sum,weather_code',
  });
  const d = body.daily;
  const days = d.time.map((date, i) => ({
    date, high: d.temperature_2m_max[i], low: d.temperature_2m_min[i], rain: d.precipitation_sum[i] ?? null, chance: d.precipitation_probability_max?.[i] ?? null,
    wind: d.wind_speed_10m_max[i] ?? null, gust: d.wind_gusts_10m_max?.[i] ?? null, snow: d.snowfall_sum?.[i] ?? null, sky: describeWeatherCode(d.weather_code?.[i] ?? 0),
  })).filter((x) => typeof x.high === 'number');
  if (!days.length) return null;
  return {
    high: max(days.map((x) => x.high)), low: min(days.map((x) => x.low)), rain: sum(days.map((x) => x.rain)), days,
    summary: `${place.name}${window.utc ? ' (UTC days)' : ''}: ${days.map((x) => `${x.date}: ${figures(x)}`).join('; ')}. Source: Open-Meteo forecast.`,
    window: `${isoDay(window.start)} to ${isoDay(window.end)}`,
  };
}

// The answer for a stated window, or null when the question states none (or
// the source has nothing for it), so the ordinary forecast takes over.
export async function windowForecast(text, now = Date.now()) {
  const table = readTable(text);
  if (table) {
    const out = { high: max(table.map((r) => r.temp)), low: min(table.map((r) => r.temp)), rain: sum(table.map((r) => r.rain)), gust: max(table.map((r) => r.gust)) };
    const place = /\bin\s+(\p{Lu}[\p{L}'-]+(?:\s+\p{Lu}[\p{L}'-]+)*)/u.exec(text)?.[1] ?? 'The location';
    const label = `${table[0].at} to ${table.at(-1).at} UTC`;
    return { ...out, window: label, location: place, summary: `${place}, ${label}: high ${out.high}°C, low ${out.low}°C, rainfall total ${out.rain} mm, peak gust ${out.gust} km/h. Read from the ${table.length} hourly rows of the issued forecast in the question.` };
  }
  const window = readWindow(text, now);
  if (!window) return null;
  const place = await resolveLocation(text);
  const out = window.kind === 'hours' ? await hoursAnswer(place, window, now) : await daysAnswer(place, window, now);
  return out && { ...out, location: place.name, latitude: place.latitude, longitude: place.longitude };
}
