// A dated reading at a NOAA tide station is public record. Asked for one, the
// route answered "not answerable" or let a web search quote a different time.
const PRODUCTS = [
  [/air[_ ]temperature/i, 'air_temperature', 'air temperature', 'degrees Celsius'],
  [/water[_ ]temperature/i, 'water_temperature', 'water temperature', 'degrees Celsius'],
  [/water[_ ]level/i, 'water_level', 'verified water level', 'meters above MLLW'],
];

export function noaaRequest(text) {
  const t = String(text ?? '');
  const station = /\b(?:NOAA|tides?)\b/i.test(t) ? t.match(/\bstation\s*(?:id\s*)?[#:]?\s*(\d{7})\b/i)?.[1] : null;
  const product = PRODUCTS.find(([re]) => re.test(t));
  const when = t.match(/(\d{4})-(\d{2})-(\d{2})(?:T|\s+(?:at\s+)?)(\d{2}):(\d{2})/);
  if (!station || !product || !when) return null;
  const [, y, m, d, hh, mm] = when;
  return { station, product: product[1], label: product[2], unit: product[3], day: `${y}${m}${d}`, time: `${y}-${m}-${d} ${hh}:${mm}` };
}

export async function noaaReading(want, fetchImpl = fetch) {
  const url = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?station=${want.station}&product=${want.product}&begin_date=${want.day}&end_date=${want.day}&datum=MLLW&units=metric&time_zone=gmt&format=json&application=txlens`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(9000) });
  if (!res.ok) return null;
  const rows = (await res.json())?.data ?? [];
  const i = rows.findIndex((r) => r.t === want.time);
  if (i < 0 || rows[i].v === '') return null;
  const before = i > 0 ? rows[i - 1] : null;
  const minutes = before ? (Date.parse(`${want.time.replace(' ', 'T')}Z`) - Date.parse(`${before.t.replace(' ', 'T')}Z`)) / 60000 : null;
  const flagged = String(rows[i].f ?? '').split(',').some((f) => f.trim() === '1');
  const summary = `The ${want.label} at NOAA station ${want.station} at ${want.time} UTC was ${Number(rows[i].v)} ${want.unit}.`
    + `${before ? ` The prior sample was ${Number(before.v)}, ${minutes} minutes earlier.` : ''}`
    + ` NOAA's quality flags for this sample are ${rows[i].f ?? 'not given'}${flagged ? ', so at least one limit check is raised' : ', with no limit check raised'}.`
    + ' The record carries no calibration certificate or signature, so neither can be verified.';
  return { status: 'ok', found: true, summary, confidence: 0.95, reading: Number(rows[i].v), observed_at: `${want.time.replace(' ', 'T')}:00Z`, sensor_id: want.station, source: 'NOAA CO-OPS' };
}
