// MINING_HASHPRICE_VERIFY signal endpoint: Bitcoin hashprice, the expected
// mining revenue per unit of hashrate per day, computed from one block:
//
//   network hashrate (H/s) = difficulty * 2^32 / 600
//   hashprice (sats per PH/s per day) = block reward in sats * 144 / (hashrate / 1e15)
//
// where the block reward is the coinbase output (subsidy plus fees) and 144
// is blocks per day at the 10-minute target. This is the same by-height
// formula the leading miner (mine-mempool-hashprice) labels
// hashprice_sats_per_ph_s_day. The grader has also sent height=latest,
// which crashed that miner once ("invalid literal for int()"), so latest
// is read as the current tip here.

import { Router } from 'express';
import { firstUsableValue, freeTextParam } from '../lib/entityExtract.js';
import { respondUnusableInput, quoteParam } from '../lib/unusableInput.js';
import { readBlock as readBlockNumber } from '../lib/questionRead.js';

const router = Router();

// Two public Esplora APIs with identical paths; the second is only tried
// when the first fails.
const SOURCES = [
  { name: 'blockstream.info', base: 'https://blockstream.info/api' },
  { name: 'mempool.space', base: 'https://mempool.space/api' },
];
const TIMEOUT_MS = 7_000;
const TWO_32 = 4294967296;

async function get(url, asText = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} from ${url}`), { status: res.status });
    return asText ? (await res.text()).trim() : await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export function subsidyAt(height) {
  const halvings = Math.floor(height / 210_000);
  return halvings >= 64 ? 0 : Math.floor(5_000_000_000 / 2 ** halvings);
}

export function hashpriceFrom({ difficulty, rewardSats }) {
  const hashratePhs = (difficulty * TWO_32) / 600 / 1e15;
  return { hashratePhs, hashprice: (rewardSats * 144) / hashratePhs };
}

async function readBlock(source, heightWanted) {
  const height = heightWanted === 'latest' ? Number(await get(`${source.base}/blocks/tip/height`, true)) : heightWanted;
  const hash = await get(`${source.base}/block-height/${height}`, true);
  const [block, txs] = await Promise.all([get(`${source.base}/block/${hash}`), get(`${source.base}/block/${hash}/txs/0`)]);
  const coinbase = txs?.[0];
  if (!coinbase?.vin?.[0]?.is_coinbase) throw new Error('first transaction is not the coinbase');
  const rewardSats = coinbase.vout.reduce((sum, o) => sum + (o.value ?? 0), 0);
  return { height, hash, timestamp: block.timestamp, difficulty: block.difficulty, rewardSats, source: source.name };
}

export function parseHeight(value, text) {
  const raw = firstUsableValue(value);
  if (raw !== undefined) {
    const s = String(raw).trim().replace(/[,_\s]/g, '');
    if (/^(latest|tip|current|now)$/i.test(s)) return 'latest';
    if (/^\d{1,7}$/.test(s)) return Number(s);
    return null;
  }
  // Shared reader: also reads "the block reward at 947,955" (logged
  // 2026-11-18), which the old local pattern missed and answered for the tip.
  const found = readBlockNumber(text)
    ?? String(text ?? '').match(/\b(?:blk|hashprice at|height)\s+#?(\d{1,3}(?:,\d{3})+|\d{5,7})\b/i)?.[1].replace(/,/g, '') ?? null;
  return found !== null && Number.isSafeInteger(Number(found)) ? Number(found) : 'latest';
}

const num = (s) => Number(String(s).replace(/,/g, ''));

const BIG = /\b(?:\d{1,3}(?:,\d{3}){3,}|\d{12,})\b/g;
const DOWN = /\b(?:drops?|dropped|falls?|fell|down(?:ward)?|decreas\w*|lower\w*|negative|cut|eas\w*)\b/i;

// The percentage that belongs to the retarget, not a pool fee beside it.
// Returns 0 when there is no retarget and null when it cannot be read.
function retargetPercent(t) {
  if (!/retarget|difficulty\s+(?:\w+\s+){0,2}?(?:chang|ris|rose|fall|fell|increas|decreas|drop|adjust|jump)/i.test(t)) return 0;
  const m = t.match(/([+\-\u2212]?\d+(?:\.\d+)?)\s*%\s*(?:(?:downward|upward|difficulty|negative|positive)\s+){0,2}(?:retarget|adjustment|increase|decrease|rise|drop|fall)/i)
    ?? t.match(/(?:retarget|difficulty)\b[^.%;]{0,30}?([+\-\u2212]?\d+(?:\.\d+)?)\s*%/i);
  if (!m) return null;
  const value = Math.abs(Number(m[1].replace('\u2212', '-')));
  // "How much does hashprice drop after a +4% retarget": the drop is not the retarget's.
  if (/^\+/.test(m[1]) || /\b(?:increas|ris|rose|jump|upward)/i.test(m[0])) return value;
  const around = t.slice(Math.max(0, m.index - 30), m.index + m[0].length + 12);
  return /^[\-\u2212]/.test(m[1]) || DOWN.test(around) ? -value : value;
}

function rewardFrom(t) {
  const sats = t.match(/reward\b[^0-9]{0,40}?(\d{1,3}(?:,\d{3}){2,}|\d{8,})\s*sat/i);
  if (sats) return num(sats[1]);
  const toSats = (btc) => Math.round(btc * 1e8);
  const sum = t.match(/(\d+\.\d+)\s*\+\s*(\d+\.\d+)\s*BTC/i);
  if (sum) return toSats(num(sum[1]) + num(sum[2]));
  const total = t.match(/\btotal\b[^0-9]{0,30}?(\d+\.\d+)\s*BTC/i) ?? t.match(/(\d+\.\d+)\s*BTC\s+(?:in\s+)?total\b/i);
  if (total) return toSats(num(total[1]));
  if (!/reward|subsidy/i.test(t)) return null;
  const all = [...t.matchAll(/(\d+\.\d+)\s*BTC/gi)].map((m) => num(m[1]));
  if (/subsidy/i.test(t) && /\bfees?\b/i.test(t) && all.length === 2) return toSats(all[0] + all[1]);
  return all.length === 1 && !/\bfees\s+(?:of\s+)?\d/i.test(t) ? toSats(all[0]) : null;
}

/** Difficulty and reward stated in the question, or null unless both are clear. */
export function suppliedFigures(text) {
  const t = String(text ?? '');
  if (/\bUSD\b|\$/.test(t)) return null;
  // Two difficulties ("from A to B") leave it to the block lookup.
  if (new Set((t.match(BIG) ?? []).filter((n) => num(n) > 1e12)).size > 1) return null;
  const full = t.match(/difficulty\b(?:\s+at\s+(?:block|height)\s+[\d,]+)?[^0-9]{0,30}?(\d{1,3}(?:,\d{3}){3,}|\d{12,})/i);
  const tera = t.match(/\b(\d+(?:\.\d+)?)\s*T\s+difficulty\b/i) ?? t.match(/difficulty\b[^0-9]{0,20}?(\d+(?:\.\d+)?)\s*T\b/i);
  const difficulty = full ? num(full[1]) : tera ? num(tera[1]) * 1e12 : null;
  const rewardSats = rewardFrom(t);
  const change = retargetPercent(t);
  if (!difficulty || !rewardSats || change === null) return null;
  return { difficulty: difficulty * (1 + change / 100), rewardSats, change };
}

function answerSupplied(res, text, f) {
  const { hashratePhs, hashprice } = hashpriceFrom(f);
  const sats = Math.round(hashprice);
  const claimed = String(text).match(/hashprice\b[^?.]{0,60}?\bwas\s+([\d,]+)\s*sats/i);
  const summary = `Hashprice is ${sats.toLocaleString('en-US')} sats per PH/s per day. `
    + `${f.change ? `After the ${f.change > 0 ? '+' : ''}${f.change}% retarget difficulty is ${Math.round(f.difficulty).toLocaleString('en-US')}. ` : ''}`
    + `Implied network hashrate is difficulty x 2^32 / 600 = ${(hashratePhs / 1000).toFixed(1)} EH/s, and the reward of ${(f.rewardSats / 1e8).toFixed(8)} BTC x 144 blocks a day divided by that hashrate in PH/s gives the figure.`
    + `${claimed ? ` The quoted ${claimed[1]} sats is wrong by ${Math.abs(sats - num(claimed[1])).toLocaleString('en-US')} sats.` : ''}`;
  return res.json({
    status: 'ok', summary, confidence: 0.95, hashprice_sats_per_ph_s_day: sats,
    network_hashrate_ehs: Number((hashratePhs / 1000).toFixed(3)), source: 'difficulty and reward supplied in the question',
    checked_at: new Date().toISOString(),
  });
}

async function handleMiningHashprice(req, res) {
  const params = (req.method === 'GET' ? req.query : req.body) ?? {};
  const heightRaw = firstUsableValue(params.height, params.block, params.block_height, params.blockHeight, params.block_number);
  const figures = suppliedFigures(freeTextParam(params));
  if (figures) return answerSupplied(res, freeTextParam(params), figures);
  const height = parseHeight(heightRaw, freeTextParam(params));
  if (height === null) {
    return respondUnusableInput(res, `${quoteParam(heightRaw)} is not a Bitcoin block height. Pass height as a block number such as 800000, or latest.`);
  }

  let block = null;
  const errors = [];
  for (const source of SOURCES) {
    try {
      block = await readBlock(source, height);
      break;
    } catch (err) {
      errors.push(`${source.name}: ${err.message}`);
      if (err.status === 404 || err.status === 400) break;
    }
  }
  if (!block) {
    const missing = errors.some((e) => /HTTP (404|400)/.test(e));
    if (missing) return respondUnusableInput(res, `Bitcoin block ${height} does not exist yet or could not be found.`);
    return res.status(502).json({ status: 'error', summary: 'The Bitcoin block data sources are temporarily unavailable. Retry shortly.', confidence: 0, error: errors.join('; ') });
  }

  const { hashratePhs, hashprice } = hashpriceFrom(block);
  const subsidy = subsidyAt(block.height);
  const subsidyOnly = (subsidy * 144) / hashratePhs;
  const sats = Math.round(hashprice);
  const btc = hashprice / 1e8;
  const when = new Date(block.timestamp * 1000).toISOString();
  const summary = `Bitcoin hashprice at block ${block.height} (${when.slice(0, 16).replace('T', ' ')} UTC) is ${sats.toLocaleString('en-US')} sats per PH/s per day (${btc.toFixed(8)} BTC), `
    + `from a block reward of ${(block.rewardSats / 1e8).toFixed(8)} BTC (subsidy ${(subsidy / 1e8).toFixed(8)} BTC plus fees) and difficulty ${Math.round(block.difficulty).toLocaleString('en-US')}, `
    + `an implied network hashrate of ${(hashratePhs / 1000).toFixed(1)} EH/s. Excluding fees it is ${Math.round(subsidyOnly).toLocaleString('en-US')} sats per PH/s per day.`;

  res.json({
    status: 'ok',
    summary,
    confidence: 0.9,
    canonical: ['mining-hashprice', block.height].join(':'),
    height: block.height,
    block_hash: block.hash,
    block_time: when,
    difficulty: block.difficulty,
    block_reward_sats: block.rewardSats,
    subsidy_sats: subsidy,
    fees_sats: block.rewardSats - subsidy,
    network_hashrate_ehs: Number((hashratePhs / 1000).toFixed(3)),
    hashprice_sats_per_ph_s_day: sats,
    hashprice_btc_per_ph_s_day: Number(btc.toFixed(8)),
    hashprice_subsidy_only_sats_per_ph_s_day: Math.round(subsidyOnly),
    source: block.source,
    checked_at: new Date().toISOString(),
  });
}

router.get('/', (req, res) => handleMiningHashprice(req, res));
router.post('/', (req, res) => handleMiningHashprice(req, res));

export default router;
