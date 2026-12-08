// Country statistics from the World Bank's World Development Indicators
// (keyless API at api.worldbank.org). Scored FINANCIAL_DATA questions ask
// for a WDI series for one country and year, such as Romania's end-2022
// market capitalisation of listed domestic companies (CM.MKT.LCAP.CD).
// Before this, "WDI" was read as a US fund ticker and an SEC filing answered.

const API = 'https://api.worldbank.org/v2';
const TIMEOUT_MS = 12_000;
const COUNTRY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'txlens-miner/1.0' } });
  if (!r.ok) throw new Error(`api.worldbank.org returned HTTP ${r.status}`);
  return r.json();
}

// Everyday names the World Bank spells differently.
const COUNTRY_ALIASES = {
  russia: 'RUS', 'south korea': 'KOR', korea: 'KOR', 'north korea': 'PRK', egypt: 'EGY', iran: 'IRN',
  turkey: 'TUR', vietnam: 'VNM', 'united states': 'USA', usa: 'USA', 'u.s.': 'USA', america: 'USA',
  uk: 'GBR', britain: 'GBR', 'great britain': 'GBR', england: 'GBR', 'hong kong': 'HKG', macau: 'MAC',
  venezuela: 'VEN', slovakia: 'SVK', 'czech republic': 'CZE', kyrgyzstan: 'KGZ', laos: 'LAO', syria: 'SYR',
  yemen: 'YEM', gambia: 'GMB', bahamas: 'BHS', 'ivory coast': 'CIV', "cote d'ivoire": 'CIV', taiwan: 'TWN',
  'saudi arabia': 'SAU', uae: 'ARE', 'united arab emirates': 'ARE', congo: 'COG', 'dr congo': 'COD',
  'democratic republic of the congo': 'COD', micronesia: 'FSM', 'st. lucia': 'LCA', 'saint lucia': 'LCA',
};

let countries = null;
let countriesAt = 0;

async function countryList() {
  if (countries && Date.now() - countriesAt < COUNTRY_TTL_MS) return countries;
  const j = await getJson(`${API}/country?format=json&per_page=400`);
  // Aggregates (regions, income groups) have region id "NA".
  countries = (j?.[1] ?? []).filter((c) => c.region?.id !== 'NA').map((c) => ({ iso3: c.id, name: c.name }));
  countriesAt = Date.now();
  return countries;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The longest country name found in the text wins, so "Niger" never beats
// "Nigeria" and "Guinea" never beats "Papua New Guinea".
export async function findCountry(text) {
  const t = String(text ?? '');
  const list = await countryList();
  const names = [
    ...list.map((c) => ({ name: c.name, iso3: c.iso3 })),
    ...Object.entries(COUNTRY_ALIASES).map(([name, iso3]) => ({ name, iso3 })),
  ];
  let best = null;
  for (const n of names) {
    const re = new RegExp(`(?:^|[^A-Za-z])${escapeRe(n.name)}(?![A-Za-z])`, n.name === n.name.toLowerCase() ? 'i' : '');
    if (re.test(t) && (!best || n.name.length > best.name.length)) best = n;
  }
  if (!best) return null;
  return list.find((c) => c.iso3 === best.iso3) ?? { iso3: best.iso3, name: best.name };
}

// Plain-words series most often asked, mapped to their WDI codes.
const SERIES_WORDS = [
  { re: /market[\s-]+capitali[sz]ation[^.]*(?:%|percent|share)\s+of\s+gdp|(?:%|percent)\s+of\s+gdp[^.]*market[\s-]+capitali[sz]ation/i, code: 'CM.MKT.LCAP.GD.ZS' },
  { re: /stocks?\s+traded[^.]*(?:%|percent)\s+of\s+gdp/i, code: 'CM.MKT.TRAD.GD.ZS' },
  { re: /stocks?\s+traded|value\s+(?:of\s+)?shares?\s+traded/i, code: 'CM.MKT.TRAD.CD' },
  { re: /turnover\s+ratio/i, code: 'CM.MKT.TRNR' },
  { re: /number\s+of\s+listed|listed\s+domestic\s+companies,?\s+total/i, code: 'CM.MKT.LDOM.NO' },
  { re: /market[\s-]+(?:capitali[sz]ation|cap|value)|capitali[sz]ation\s+measure|(?:domestic\s+listed|listed\s+domestic)\s+companies/i, code: 'CM.MKT.LCAP.CD' },
];

export function indicatorFromText(text) {
  const t = String(text ?? '');
  const code = /\b([A-Z]{2,3}(?:\.[A-Z0-9]{2,6}){2,4})\b/.exec(t)?.[1];
  if (code) return code;
  // "Return the national aggregate in current USD, not the percent-of-GDP
  // series" must not pick the percent series.
  const cleaned = t.replace(/\bnot\s+(?:the\s+)?(?:percent|%)[\w\s-]*?(?:of[-\s]gdp)[\w\s-]*/gi, ' ');
  for (const s of SERIES_WORDS) if (s.re.test(cleaned)) return s.code;
  return null;
}

// The data year, ignoring the edition wording ("edition 202607 (2026 Jul)",
// "archive version 202607", "WDI 2026 Jul").
export function yearFromText(text, now = new Date()) {
  const t = String(text ?? '')
    .replace(/[^.?!]*\b(?:edition|version|revision|vintage|archive|release)\b[^.?!]*/gi, ' ')
    .replace(/\b20\d{4}\b/g, ' ');
  const anchored = /\b(?:end(?:\s+of)?|year[-\s]end|close\s+of|in|for|during|as\s+of)\s+(?:the\s+year\s+)?((?:19|20)\d{2})\b/i.exec(t)
    ?? /\b((?:19|20)\d{2})\s+(?:year[-\s]end|figure|value|data)\b/i.exec(t);
  if (anchored) return anchored[1];
  const years = [...t.matchAll(/\b((?:19|20)\d{2})\b/g)].map((m) => m[1]).filter((y) => Number(y) <= now.getUTCFullYear());
  return years[0] ?? null;
}

export function looksLikeWdiQuestion(text) {
  return /\b(?:WDI|World\s+Bank|World\s+Development\s+Indicators|World\s+Federation\s+of\s+Exchanges|listed\s+domestic\s+companies|domestic\s+listed\s+companies)\b|\b[A-Z]{2}\.[A-Z]{3}\.[A-Z]{3,5}\b/i.test(String(text ?? ''));
}

export async function wdiValue(iso3, code, year) {
  const url = `${API}/country/${encodeURIComponent(iso3)}/indicator/${encodeURIComponent(code)}?format=json&per_page=60${year ? `&date=${year}` : '&mrnev=1'}`;
  const j = await getJson(url);
  if (j?.[0]?.message) return null;
  const row = (j?.[1] ?? []).find((r) => r.value != null);
  if (!row) return { found: false, indicator: j?.[1]?.[0]?.indicator?.value ?? code, lastUpdated: j?.[0]?.lastupdated ?? null };
  return {
    found: true,
    code: row.indicator.id,
    indicator: row.indicator.value,
    country: row.country.value,
    iso3: row.countryiso3code,
    year: row.date,
    value: row.value,
    lastUpdated: j[0].lastupdated ?? null,
  };
}

export function formatUsdLarge(v) {
  const abs = Math.abs(v);
  if (abs >= 1e12) return `US$${(v / 1e12).toFixed(3)} trillion`;
  if (abs >= 1e9) return `US$${(v / 1e9).toFixed(2)} billion`;
  if (abs >= 1e6) return `US$${(v / 1e6).toFixed(2)} million`;
  return `US$${v.toLocaleString('en-US')}`;
}

// Warm the country list at startup so the first scored question does not pay
// for it (live check 2026-12-08: a cold first call fell through to SEC).
export function prefetchWorldBankCountries() {
  countryList().catch(() => {});
}
