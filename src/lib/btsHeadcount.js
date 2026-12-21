// US airline staff numbers by calendar year, from the Bureau of
// Transportation Statistics monthly employment series. The yearly figure is
// the mean of the twelve monthly totals, full-time and part-time people.

const BASE = 'https://www.transtats.bts.gov/employment/';
export const BTS_SOURCE = 'US Bureau of Transportation Statistics, monthly carrier employment (transtats.bts.gov)';
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
// Carriers no longer on the current list, by the code their series is under.
const PAST = [['Swift Air', '09Q'], ['Hillwood Airways', '37Q'], ['ATX Air Services', '37Q'], ['Eastern Air Express', '37Q'], ['Kalitta Air', 'KAQ']];
const LIST_KEEP_MS = 24 * 3_600_000;

// The site's links shift every letter and digit by 13 places.
export const shift = (s, by) => [...s].map((c) => {
  const i = ALPHABET.indexOf(c);
  return i < 0 ? c : ALPHABET[(i + by + ALPHABET.length) % ALPHABET.length];
}).join('');

async function page(path) {
  const res = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`the airline statistics site answered with status ${res.status}`);
  return res.text();
}

let list = null;
async function carriers() {
  if (list && Date.now() - list.at < LIST_KEEP_MS) return list.rows;
  const html = await page('').catch(() => '');
  const rows = [...html.matchAll(/TimeSeries\?Pn44vr4=([^&"]+)&(?:amp;)?Pn44vr4_anzr=([^"&]+)/g)]
    .map((m) => [shift(decodeURIComponent(m[2].replace(/\+/g, ' ')), -13), shift(decodeURIComponent(m[1]), -13)]);
  if (rows.length) list = { at: Date.now(), rows };
  return rows;
}

const plain = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(?:llc|inc|corp|corporation|co|ltd|company)\b/g, ' ').replace(/\s+/g, ' ').trim();

export function matchCarrier(text, rows) {
  const t = ` ${plain(text)} `;
  return [...rows].filter(([name]) => plain(name).length > 4 && t.includes(` ${plain(name)} `)).sort((a, b) => b[0].length - a[0].length)[0] ?? null;
}

export function readMonths(html, year) {
  const cells = [...String(html).matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1].replace(/<[^>]+>|&nbsp;/g, '').replace(/,/g, '').trim());
  const months = new Map();
  for (let i = 0; i + 4 < cells.length; i += 1) {
    const [month, y, full, part, total] = cells.slice(i, i + 5).map((c) => (/^\d+$/.test(c) ? Number(c) : NaN));
    if (y === year && month >= 1 && month <= 12 && full + part === total && !months.has(month)) months.set(month, { full, part, total });
  }
  return months;
}

export const asksHeadcount = (text) => /\bBTS\b|bureau of transportation statistics/i.test(text) && /employee|staff|workforce|headcount/i.test(text);

// The yearly average for the airline and year a question names, or null when
// it names neither or the series does not cover the whole year.
export async function headcountAnswer(text) {
  if (!asksHeadcount(text)) return null;
  const year = Number(/\b(?:year|calendar|for)\s+(?:year\s+)?((?:19|20)\d\d)\b/i.exec(text)?.[1] ?? /\b((?:19|20)\d\d)\b/.exec(text)?.[1]);
  const hit = matchCarrier(text, PAST) ?? matchCarrier(text, await carriers());
  if (!hit || !year) return null;
  const [name, code] = hit;
  const months = readMonths(await page(`TimeSeries?Pn44vr4=${encodeURIComponent(shift(code, 13))}&Pn44vr4_anzr=${encodeURIComponent(shift(name, 13))}`), year);
  if (months.size !== 12) return null;
  const mean = Math.round([...months.values()].reduce((n, m) => n + m.total, 0) / 12);
  const asked = /\b(?:company|name|account named)\s+([A-Z][^.;]*?(?:LLC|Inc\.?|Corp\.?)(?:\s+f\/k\/a\s+[^.;]*?LLC)?)/.exec(text)?.[1] ?? name;
  return {
    employee_count: mean, year, carrier_code: code,
    summary: `company: ${asked}\nemployee_count: ${mean}\nunit: employees (full-time plus part-time people, not FTE)\nyear: ${year}\nmeasure: annual average of the 12 monthly totals\nworkforce_scope: the named carrier as it reports to BTS, not a holding company\nsource: ${BTS_SOURCE}`,
  };
}
