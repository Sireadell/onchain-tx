// "Will <coin> reach $X before <date>?" asked after that date is a settled
// fact: daily highs answer it, so it must not be treated as a forecast.

import { leadingDate } from './dates.js';

const BINANCE_BASE = process.env.BINANCE_DATA_BASE || 'https://data-api.binance.vision/api/v3';
const COINBASE_BASE = process.env.COINBASE_EXCHANGE_BASE || 'https://api.exchange.coinbase.com';
const DAY = 86_400_000;
const PAGE = 300;
const ASSETS = [
  { re: /\b(bitcoin|btc)\b/i, symbol: 'BTC', name: 'Bitcoin' },
  { re: /\b(ethereum|ether|eth)\b/i, symbol: 'ETH', name: 'Ethereum' },
  { re: /\b(solana|sol)\b/i, symbol: 'SOL', name: 'Solana' },
];

export function parsePriceTarget(text, now = Date.now()) {
  const q = String(text ?? '');
  const asset = ASSETS.find((a) => a.re.test(q));
  if (!asset || !/\b(reach|hit|exceed|surpass|cross|break|top|trade above|go above|rise above)(es|ed|s)?\b/i.test(q)) return null;
  const money = q.match(/\$\s?(\d[\d,]*(?:\.\d+)?)\s?(k\b|thousand\b|million\b|m\b)?/i);
  const when = [...q.matchAll(/\b(before|by)\s+/gi)]
    .map((m) => ({ word: m[1].toLowerCase(), at: m.index + m[0].length }))
    .map((w) => ({ ...w, date: leadingDate(q.slice(w.at)) }))
    .find((w) => w.date);
  if (!money || !when) return null;
  const unit = (money[2] || '').toLowerCase();
  const target = Number(money[1].replace(/,/g, '')) * (unit === 'k' || unit === 'thousand' ? 1e3 : unit ? 1e6 : 1);
  let end = Date.UTC(when.date.y, when.date.m - 1, when.date.d);
  if (!Number.isFinite(end) || !(target > 0)) return null;
  if (when.word === 'by') end += DAY;
  // Only a deadline already passed is settled.
  return end <= now ? { asset, target, end, deadline: q.slice(when.at + when.date.index, when.at + when.date.end) } : null;
}

async function getRows(url, fetchImpl) {
  const res = await fetchImpl(url, { headers: { 'User-Agent': 'TxLens/1.0 (telegraph miner)' }, signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error('unexpected price reply');
  return rows;
}

// Daily [time, high] pairs for [start, end), oldest first.
async function dailyHighs(symbol, start, end, fetchImpl) {
  try {
    const rows = await getRows(`${COINBASE_BASE}/products/${symbol}-USD/candles?granularity=86400&start=${new Date(start).toISOString()}&end=${new Date(end - DAY).toISOString()}`, fetchImpl);
    if (rows.length) return { source: `Coinbase ${symbol}-USD`, days: rows.map((r) => [r[0] * 1000, Number(r[2])]).sort((a, b) => a[0] - b[0]) };
  } catch { /* try the second source */ }
  const rows = await getRows(`${BINANCE_BASE}/klines?symbol=${symbol}USDT&interval=1d&startTime=${start}&endTime=${end - 1}&limit=${PAGE}`, fetchImpl);
  return { source: `Binance ${symbol}USDT`, days: rows.map((r) => [r[0], Number(r[2])]) };
}

const usd = (n) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const day = (t) => new Date(t).toISOString().slice(0, 10);

export async function resolvePastPriceTarget(text, fetchImpl = fetch, now = Date.now()) {
  const parsed = parsePriceTarget(text, now);
  if (!parsed) return null;
  const { asset, target, end, deadline } = parsed;
  // Three pages back from the deadline, about two and a half years.
  const pages = await Promise.all([3, 2, 1].map((i) => dailyHighs(asset.symbol, end - i * PAGE * DAY, end - (i - 1) * PAGE * DAY, fetchImpl)));
  const days = pages.flatMap((p) => p.days).filter(([t]) => t < end);
  if (!days.length) return null;
  const source = [...new Set(pages.filter((p) => p.days.length).map((p) => p.source))].join(' and ');
  const hit = days.find(([, high]) => high >= target);
  if (hit) {
    return {
      outcome: 'yes', provider: source, confidence: 0.95,
      summary: `Yes, ${asset.name} reached ${usd(target)} before ${deadline}. The daily high first got there on ${day(hit[0])}, at ${usd(hit[1])} (${source}).`,
    };
  }
  const [peakAt, peak] = days.reduce((a, b) => (b[1] > a[1] ? b : a));
  return {
    outcome: 'no', provider: source, confidence: 0.85,
    summary: `No, ${asset.name} did not reach ${usd(target)} before ${deadline}. Between ${day(days[0][0])} and the deadline the highest daily price was ${usd(peak)}, on ${day(peakAt)} (${source}).`,
  };
}
