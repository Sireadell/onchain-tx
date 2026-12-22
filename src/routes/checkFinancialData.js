// FINANCIAL_DATA signal endpoint. Company fundamentals (revenue, net income,
// assets, equity, cash, debt, per-share earnings, share count) for a US-listed
// company, from the figures the company itself filed with the SEC. Accepts a
// company name or ticker as a param or inside a whole question. With no metric
// named it answers a short snapshot; "quarter" in the question switches from
// the latest annual report to the latest quarterly one.

import { Router } from 'express';
import {
  resolveCompany, resolveMetric, resolveMetrics, resolvePeriod, resolveTarget, fetchMetric, formatValue,
  FinancialUpstreamError, SEC_ATTRIBUTION,
} from '../lib/financialData.js';
import { respondUnusableInput, quoteParam } from '../lib/unusableInput.js';
import { firstUsableValue } from '../lib/entityExtract.js';
import { searchWeb } from '../lib/webSearch.js';
import { citationsFrom } from './checkQuestionAnswering.js';
import { looksLikeWdiQuestion, findCountry, indicatorFromText, yearFromText, wdiValue, formatUsdLarge, prefetchWorldBankCountries } from '../lib/worldBankData.js';
import { getCoinPaprikaMarket } from '../lib/coinPaprikaApi.js';

const router = Router();
if (!process.env.NODE_TEST_CONTEXT) prefetchWorldBankCountries();

const COMPANY_PARAM_KEYS = ['company', 'company_name', 'ticker', 'symbol', 'name', 'entity', 'issuer'];
const METRIC_PARAM_KEYS = ['metric', 'field', 'item', 'measure', 'statistic', 'indicator', 'data_point'];
const FREE_TEXT_KEYS = ['query', 'q', 'question', 'text', 'input', 'search'];
// Scored WDI questions run past 400 characters and name the country last.
const MAX_INPUT_CHARS = 1200;
const SNAPSHOT = ['revenue', 'net_income', 'total_assets', 'equity'];

const periodWords = (m, period) => {
  if (m.fiscal_period === 'FY' || period === 'annual') return `the fiscal year ended ${m.period_end}`;
  return `the quarter ended ${m.period_end}`;
};

const targetWords = (t) => `${t.quarter ? `Q${t.quarter} ` : ''}${t.fiscal ? 'fiscal ' : ''}${t.year}`;

// Market questions about coins, tokens and DeFi pools. A company name search
// on these finds the wrong filer (a WETH/USDC pool question matched Pool
// Corp), so they go to a live web search instead.
const CRYPTO_QUESTION = /\b(crypto|bitcoin|btc|wbtc|ethereum|eth|ether|weth|usdc|usdt|stablecoin|solana|token|tokens|defi|tvl|total value locked|uniswap|on-?chain|liquidity pool|order book)\b/i;

// A live web answer with its sources, for what SEC filings do not hold:
// crypto markets, forecasts, products and non-US companies.
async function webAnswer(res, question, why) {
  let out = null;
  try {
    out = await searchWeb(question, { topic: 'finance', budgetMs: 15_000, maxResults: 5 });
  } catch {
    out = null;
  }
  if (!out?.answer) return false;
  const citations = citationsFrom(out.results);
  res.json({
    status: 'ok',
    summary: String(out.answer).trim(),
    found: true,
    confidence: 0.75,
    source: 'live web search',
    ...(citations.length ? { citations } : {}),
    method: `${why} so this was answered from a live web search of current sources, listed under citations.`,
  });
  return true;
}

// A World Bank WDI series for one country and year (live 2026-12-08:
// Romania, Russia and Canada end-2022 market capitalisation were answered
// with an SEC filing of an unrelated "WDI" fund).
async function wdiAnswer(res, question) {
  let country;
  let found;
  const code = indicatorFromText(question);
  const year = yearFromText(question);
  const read = async () => {
    country = await findCountry(question);
    if (country && code) found = await wdiValue(country.iso3, code, year);
  };
  try {
    await read().catch(read);
  } catch (err) {
    if (!code) return false;
    // A named World Bank series never falls through to a company filing.
    console.warn(`[financial-data] World Bank read failed twice: ${err?.message}`);
    res.json({
      status: 'unavailable',
      found: false,
      summary: `The World Bank WDI series ${code}${country ? ` for ${country.name}` : ''}${year ? `, ${year},` : ''} could not be read because the World Bank data service did not respond.`,
      confidence: 0.2,
      series: code,
      year,
      source: 'World Bank World Development Indicators (api.worldbank.org)',
    });
    return true;
  }
  if (!country || !code) return false;
  if (!found) return false;
  if (!found.found) {
    res.json({
      status: 'not_found',
      found: false,
      summary: `The World Bank WDI has no value for ${country.name}, series ${code} (${found.indicator}), for ${year ?? 'any recent year'}.`,
      confidence: 0.6,
      series: code,
      country: country.name,
      year,
      source: 'World Bank World Development Indicators (api.worldbank.org)',
    });
    return true;
  }
  const usd = /current US\$/.test(found.indicator);
  const pct = /% of GDP|(%)/.test(found.indicator);
  const shown = usd ? `${formatUsdLarge(found.value)} (${Math.round(found.value).toLocaleString('en-US')} US dollars)` : pct ? `${Number(found.value.toFixed(2))}%${/of GDP/.test(found.indicator) ? ' of GDP' : ''}` : `${found.value}`;
  const summary = `${found.country}: ${found.indicator} for ${found.year} was ${shown}. `
    + `Source: World Bank World Development Indicators, series ${found.code}${/^CM\.MKT/.test(found.code) ? ' (data from the World Federation of Exchanges)' : ''}, database last updated ${found.lastUpdated}.`;
  res.json({
    status: 'ok',
    found: true,
    summary,
    confidence: 0.92,
    canonical: ['financial-data', 'wdi', found.iso3, found.code, found.year].join(':'),
    country: found.country,
    iso3: found.iso3,
    series: found.code,
    indicator: found.indicator,
    year: found.year,
    value: found.value,
    unit: usd ? 'USD' : null,
    source: 'World Bank World Development Indicators (api.worldbank.org)',
    last_updated: found.lastUpdated,
    checked_at: new Date().toISOString(),
  });
  return true;
}

const COIN_MARKET_WORDS = /\b(market\s*cap(?:itali[sz]ation)?|24[-\s]?h(?:our)?\s+(?:trading\s+)?volume|trading\s+volume|circulating\s+supply|total\s+supply|max(?:imum)?\s+supply|fully\s+diluted|price)\b/i;

const usdShort = (v) => (v == null ? 'not reported' : v >= 1e9 ? `$${(v / 1e9).toFixed(2)} billion` : v >= 1e6 ? `$${(v / 1e6).toFixed(2)} million` : `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
const supplyWords = (v) => (v == null ? 'not reported' : v >= 1e12 ? `${(v / 1e12).toFixed(2)} trillion` : v >= 1e9 ? `${(v / 1e9).toFixed(2)} billion` : v >= 1e6 ? `${(v / 1e6).toFixed(2)} million` : v.toLocaleString('en-US'));

// Live coin market figures (live 2026-12-08: "market capitalization, 24-hour
// volume and circulating supply for Ondo Finance (ONDO)" was answered with
// Finance of America's 10-K, and PEPE's supply came back 1,000 times low).
async function coinMarketAnswer(res, question) {
  if (!COIN_MARKET_WORDS.test(question)) return false;
  const symbol = /\(\s*\$?([A-Za-z0-9]{2,10})\s*\)/.exec(question)?.[1];
  const cryptoWords = CRYPTO_QUESTION.test(question);
  if (!symbol && !cryptoWords) return false;
  let m = null;
  try {
    m = await getCoinPaprikaMarket(symbol ?? question);
  } catch {
    return false;
  }
  // A stock ticker in brackets ("Apple (AAPL)") can also name an obscure
  // token; only a ranked coin, or a question that says it is crypto, counts.
  if (!m || (!cryptoWords && !(m.rank && m.rank <= 500))) return false;
  const sym = m.symbol;
  const summary = `${m.name} (${sym}), live from CoinPaprika as of ${m.lastUpdated ?? new Date().toISOString()}: `
    + `market capitalization ${usdShort(m.marketCapUsd)}, 24-hour trading volume ${usdShort(m.volume24hUsd)}, `
    + `circulating supply ${supplyWords(m.circulatingSupply)} ${sym}`
    + `${m.totalSupply ? ` (total supply ${supplyWords(m.totalSupply)}${m.maxSupply ? `, max supply ${supplyWords(m.maxSupply)}` : ''})` : ''}, `
    + `price $${m.priceUsd < 0.01 ? m.priceUsd.toPrecision(4) : m.priceUsd.toFixed(4)}${m.change24hPct != null ? ` (${m.change24hPct >= 0 ? '+' : ''}${m.change24hPct.toFixed(2)}% in 24 hours)` : ''}. Market cap rank ${m.rank}.`;
  res.json({
    status: 'ok',
    found: true,
    summary,
    confidence: 0.9,
    canonical: ['financial-data', 'coin', m.id].join(':'),
    asset: m.name,
    symbol: sym,
    market_cap_usd: m.marketCapUsd,
    volume_24h_usd: m.volume24hUsd,
    circulating_supply: m.circulatingSupply,
    total_supply: m.totalSupply,
    max_supply: m.maxSupply,
    price_usd: m.priceUsd,
    change_24h_pct: m.change24hPct,
    rank: m.rank,
    as_of: m.lastUpdated,
    source: 'CoinPaprika (api.coinpaprika.com)',
    checked_at: new Date().toISOString(),
  });
  return true;
}

async function handleFinancialData(req, res) {
  const params = (req.method === 'GET' ? req.query : req.body) ?? {};
  const slice = (v) => (typeof v === 'string' ? v.slice(0, MAX_INPUT_CHARS) : v);
  const companyRaw = slice(firstUsableValue(...COMPANY_PARAM_KEYS.map((k) => params[k])));
  const metricRaw = slice(firstUsableValue(...METRIC_PARAM_KEYS.map((k) => params[k])));
  const freeText = slice(firstUsableValue(...FREE_TEXT_KEYS.map((k) => params[k])));

  if (!companyRaw && !freeText) {
    return respondUnusableInput(
      res,
      'I cannot look up company financials because no company was supplied. Pass a company name or ticker (for example Apple or AAPL) and optionally a metric such as revenue, net income or total assets.',
    );
  }

  const question = String(freeText ?? '');
  if (!companyRaw && looksLikeWdiQuestion(question) && await wdiAnswer(res, question)) return;
  if (!companyRaw && await coinMarketAnswer(res, question)) return;
  if (!companyRaw && CRYPTO_QUESTION.test(question)) {
    if (await webAnswer(res, question, 'This is a crypto market question that company SEC filings do not cover,')) return;
    // A company name search would only find an unrelated filer here.
    return res.json({
      status: 'unavailable',
      summary: 'This is a crypto market question, which company SEC filings do not cover, and the live market sources did not answer in time, so no figure is stated rather than one guessed. Retry shortly.',
      confidence: 0.2,
    });
  }

  let company = null;
  try {
    for (const text of [companyRaw, freeText]) {
      if (!company && typeof text === 'string' && text.trim()) company = await resolveCompany(text);
    }
  } catch (err) {
    if (err instanceof FinancialUpstreamError) return upstreamError(res, err);
    throw err;
  }

  const echo = String(companyRaw ?? freeText ?? '');
  if (!company) {
    if (question && await webAnswer(res, question, 'No US SEC filer matched the question,')) return;
    return res.json({
      status: 'not_found',
      summary: `No US SEC filer matching ${quoteParam(echo)} was found. This lookup covers companies listed in the United States that file with the SEC, so a private or non-US company will not appear.`,
      confidence: 0.3,
      canonical: ['financial-data', 'unknown-company'].join(':'),
      checked_at: new Date().toISOString(),
    });
  }

  const named = [...new Set([...resolveMetrics(metricRaw), ...resolveMetrics(freeText)])];
  const metricKey = named[0] ?? resolveMetric(companyRaw);
  const period = resolvePeriod([metricRaw, freeText, companyRaw].filter(Boolean).join(' '));
  const target = resolveTarget([metricRaw, freeText].filter(Boolean).join(' '));
  const keys = named.length > 1 ? named : metricKey ? [metricKey] : SNAPSHOT;

  let metrics;
  let missedTarget = false;
  try {
    metrics = (await Promise.all(keys.map((k) => fetchMetric(company, k, period, target)))).filter(Boolean);
    // The asked period is not on file (not yet reported, or before the
    // company's XBRL filings start): give the latest one and say so.
    if (!metrics.length && target) {
      missedTarget = true;
      metrics = (await Promise.all(keys.map((k) => fetchMetric(company, k, period)))).filter(Boolean);
    }
  } catch (err) {
    if (err instanceof FinancialUpstreamError) return upstreamError(res, err);
    throw err;
  }

  const who = `${company.name} (${company.ticker})`;
  if (!metrics.length) {
    return res.json({
      status: 'not_found',
      summary: `${who} has no ${metricKey ? 'reported ' + keys[0].replace(/_/g, ' ') : 'financial figures'} in its SEC ${period === 'quarter' ? 'quarterly' : 'annual'} filings that this lookup could read.`,
      confidence: 0.3,
      canonical: ['financial-data', String(company.cik), metricKey ?? 'snapshot', period].join(':'),
      company: company.name,
      ticker: company.ticker,
      cik: company.cik,
      checked_at: new Date().toISOString(),
    });
  }

  const head = metrics[0];
  const several = named.length > 1;
  const samePeriod = metrics.every((m) => m.period_end === head.period_end && m.form === head.form);
  const summary = several && samePeriod
    ? `${who} reported ${metrics.map((m) => `${m.label} of ${formatValue(m.value, m.unit)}`).join(' and ')} for ${periodWords(head, period)}, according to its ${head.form} filed ${head.filed ?? 'on the SEC record'} (SEC EDGAR).`
    : several
      ? `${who}, from its SEC EDGAR filings: ${metrics.map((m) => `${m.label} ${formatValue(m.value, m.unit)} for ${periodWords(m, period)} (${m.form} filed ${m.filed ?? 'on the SEC record'})`).join('; ')}.`
    : metricKey
    ? `${who} reported ${head.label} of ${formatValue(head.value, head.unit)} for ${periodWords(head, period)}, according to its ${head.form} filed ${head.filed ?? 'on the SEC record'} (SEC EDGAR).`
    : `${who}, from its ${head.form} filed ${head.filed ?? 'on the SEC record'} (SEC EDGAR), for ${periodWords(head, period)}: `
      + `${metrics.map((m) => `${m.label} ${formatValue(m.value, m.unit)}`).join(', ')}.`;
  const note = missedTarget ? ` No ${targetWords(target)} figure is in its SEC filings, so this is the latest one filed.` : '';

  res.json({
    status: 'ok',
    summary: summary + note,
    confidence: missedTarget ? 0.6 : 0.9,
    canonical: ['financial-data', String(company.cik), metricKey ?? 'snapshot', period].join(':'),
    company: company.name,
    ticker: company.ticker,
    cik: company.cik,
    metric: several ? named.join(',') : metricKey ?? 'snapshot',
    period,
    ...(target ? { requested_period: targetWords(target) } : {}),
    value: metricKey && !several ? head.value : null,
    unit: metricKey && !several ? head.unit : null,
    period_end: head.period_end,
    figures: metrics,
    source: 'SEC EDGAR',
    attribution: SEC_ATTRIBUTION,
    checked_at: new Date().toISOString(),
  });
}

function upstreamError(res, err) {
  return res.status(502).json({
    status: 'error',
    summary: 'SEC EDGAR is temporarily unavailable, so the financial figures could not be checked right now. Retry shortly.',
    confidence: 0,
    error: err.message,
  });
}

router.get('/', (req, res) => handleFinancialData(req, res));
router.post('/', (req, res) => handleFinancialData(req, res));

export default router;
