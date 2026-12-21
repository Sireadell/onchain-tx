// Published benchmark rates a loan question can name besides mortgages, each
// read from its official source for the date asked: SOFR, the effective
// federal funds rate and prime (New York Fed), SONIA (Bank of England) and
// US Treasury average interest rates (Fiscal Data).

const TIMEOUT_MS = 8_000;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAY_MS = 86_400_000;

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': 'TxLens-Miner/1.0 (public-data research)' } });
  if (!res.ok) throw new Error(`rate source answered with status ${res.status}`);
  return res.text();
}

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const monthNumber = (name) => String(MONTHS.findIndex((m) => m.startsWith(name.slice(0, 3).toLowerCase())) + 1).padStart(2, '0');
const MONTH_NAME = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';

// The date a question names, "2026-03-12", "7 October 2026" or
// "December 17, 2025". Null when it names none.
export function namedDate(text) {
  let m = /\b(20\d\d-\d\d-\d\d)\b/.exec(text);
  if (m) return m[1];
  m = new RegExp(`\\b(\\d{1,2})\\s+${MONTH_NAME}\\s+(20\\d\\d)\\b`, 'i').exec(text);
  if (m) return `${m[3]}-${monthNumber(m[2])}-${m[1].padStart(2, '0')}`;
  m = new RegExp(`\\b${MONTH_NAME}\\s+(\\d{1,2}),?\\s+(20\\d\\d)\\b`, 'i').exec(text);
  return m ? `${m[3]}-${monthNumber(m[1])}-${m[2].padStart(2, '0')}` : null;
}

export function benchmarkAsked(text) {
  if (/\bSOFR\b|secured overnight financing/i.test(text)) return 'sofr';
  if (/\bSONIA\b|IUDSOIA/i.test(text)) return 'sonia';
  if (/federal funds|fed funds|\bEFFR\b/i.test(text)) return 'effr';
  if (/\bprime\b[^.?!]{0,20}\brate\b|\bprime base rate\b/i.test(text)) return 'prime';
  if (/treasury|fiscal data/i.test(text) && /saving|securit|bills?|notes?|bonds?|TIPS/i.test(text)) return 'treasury';
  return null;
}

async function nyFed(path, date) {
  const body = JSON.parse(await get(`https://markets.newyorkfed.org/api/rates/${path}/search.json?startDate=${iso(Date.parse(date) - 10 * DAY_MS)}&endDate=${date}`));
  return [...(body?.refRates ?? [])].sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))[0] ?? null;
}

async function sonia(date) {
  const bank = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace(/ /g, '/');
  const csv = await get(`https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp?csv.x=yes&Datefrom=${bank(Date.parse(date) - 10 * DAY_MS)}&Dateto=${bank(Date.parse(date))}&SeriesCodes=IUDSOIA&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N`);
  const last = csv.trim().split(/\r?\n/).slice(1).pop();
  if (!last) return null;
  const [day, value] = last.split(',');
  return { date: iso(Date.parse(`${day} UTC`)), percent: Number(value) };
}

async function treasury(text, date) {
  const body = JSON.parse(await get(`https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?filter=record_date:lte:${date},record_date:gte:${iso(Date.parse(date) - 45 * DAY_MS)}&sort=-record_date&page%5Bsize%5D=200`));
  const rows = body?.data ?? [];
  const wanted = text.toLowerCase();
  // Longest matching security name wins, so "Treasury Inflation-Protected
  // Securities" is not read as a shorter name inside it.
  const row = rows
    .filter((r) => wanted.includes(r.security_desc.toLowerCase()))
    .sort((a, b) => b.record_date.localeCompare(a.record_date) || b.security_desc.length - a.security_desc.length)[0];
  if (!row) return null;
  return { date: row.record_date, percent: Number(row.avg_interest_rate_amt), name: row.security_desc, type: row.security_type_desc };
}

const answer = (rate, label, date, source) => ({
  rate_percent: rate,
  as_of: date,
  source,
  summary: `rate_pct: ${rate}. The ${label} was ${rate}% on ${date} (${source}).`,
});

// The answer for a named benchmark, or null when the question names none or
// the source has no reading for the date.
export async function lookupBenchmark(text, today = new Date()) {
  const kind = benchmarkAsked(text);
  if (!kind) return null;
  const day = today.toISOString().slice(0, 10);
  const date = namedDate(text) ?? day;
  // Today's prime rate is already read by the loan quote itself.
  if (kind === 'prime' && date >= day) return null;
  if (kind === 'sofr') {
    const row = await nyFed('secured/sofr', date);
    return row && answer(row.percentRate, 'Secured Overnight Financing Rate (SOFR)', row.effectiveDate, 'Federal Reserve Bank of New York');
  }
  if (kind === 'sonia') {
    const row = await sonia(date);
    return row && answer(row.percent, 'SONIA overnight rate (series IUDSOIA)', row.date, 'Bank of England');
  }
  if (kind === 'effr' || kind === 'prime') {
    const row = await nyFed('unsecured/effr', date);
    if (!row) return null;
    if (kind === 'effr') return answer(row.percentRate, 'effective federal funds rate', row.effectiveDate, 'Federal Reserve Bank of New York');
    if (!Number.isFinite(row.targetRateTo)) return null;
    const rate = row.targetRateTo + 3;
    const out = answer(rate, 'US bank prime rate', date, 'Federal Reserve Bank of New York target range plus 3 points');
    out.summary += ` That is ${rate * 100} basis points a year, a national figure with no lender spread added.`;
    return out;
  }
  const row = await treasury(text, date);
  return row && answer(row.percent, `average interest rate on ${row.type} ${row.name}`, row.date, 'US Treasury Fiscal Data');
}

// A loan asked for on terms no lender publishes: nothing to quote, and the
// answer says why instead of quoting an unrelated mortgage rate.
export function impossibleTerms(text) {
  if (!/zero[\s-]interest|0% interest|no credit (?:check|or rate)/i.test(text)) return null;
  if (!/qualif|eligib|approv|verify/i.test(text)) return null;
  return 'Not qualified. No borrower can be verified for a zero-interest, uncollateralized instant loan with no credit or rate basis: there is no published rate, underwriting rule or lender record that supports it, and these terms are a common sign of a loan scam. Do not treat this as approved.';
}
