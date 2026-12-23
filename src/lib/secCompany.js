// Finds the US-listed company behind a web address, from the SEC's public files.
// The SEC files carry no website, so the match is by name and the reply says so.
const LIST_URL = 'https://www.sec.gov/files/company_tickers.json';
const HEADERS = { 'User-Agent': 'txlens service', Accept: 'application/json' };
const SUFFIX = /[\s,.]+(?:incorporated|inc|corporation|corp|company|co|ltd|limited|plc|llc|holdings|group|n\.?v|s\.?a)\.?$/i;
const DAY_MS = 24 * 60 * 60 * 1000;
let cached = null;

const plain = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

export function bareName(title) {
  let name = String(title ?? '').replace(/\s*\/[A-Z]{2,3}\/?\s*$/, '').trim();
  while (SUFFIX.test(name)) name = name.replace(SUFFIX, '').trim();
  return plain(name);
}

export function matchDomain(domain, companies) {
  const labels = String(domain ?? '').toLowerCase().replace(/^www\./, '').split('.');
  // Only a plain name.com style address: anything longer is a guess.
  if (labels.length !== 2 || labels[0].length < 4) return null;
  const stem = plain(labels[0]);
  const found = new Map(companies.filter((c) => bareName(c.title) === stem).map((c) => [c.cik_str, c]));
  return found.size === 1 ? [...found.values()][0] : null;
}

async function getJson(url, ms) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`SEC answered ${res.status}`);
  return res.json();
}

export async function companyForDomain(domain) {
  if (!cached || Date.now() - cached.at > DAY_MS) {
    cached = { at: Date.now(), list: Object.values(await getJson(LIST_URL, 5000)) };
  }
  const hit = matchDomain(domain, cached.list);
  if (!hit) return null;
  const cik = String(hit.cik_str).padStart(10, '0');
  const filing = await getJson(`https://data.sec.gov/submissions/CIK${cik}.json`, 4000);
  return {
    name: filing.name ?? hit.title, ticker: hit.ticker, cik,
    state: filing.stateOfIncorporationDescription || filing.stateOfIncorporation || null,
  };
}

// The SEC shortens names; the LEI register spells them out.
export function legalNameVariants(name) {
  const long = name.replace(/\bCORP\b\.?/i, 'CORPORATION').replace(/\bCO\b\.?$/i, 'COMPANY');
  return [...new Set([long, name])];
}
