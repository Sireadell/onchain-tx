// Wash-trading screens from Mongardini and Mei's meme coin study
// (Zenodo record 17830944, CC BY 4.0). Two inputs are answered from facts:
//  1. figures stated in the question ("Observed: 8 makers, 9884 USD traded.
//     Largest makers: 3591 bought / 3592 sold; ..."), screened directly;
//  2. a token and day the study covers, read from our stored copy of its
//     per-maker daily volumes (src/data/memeWashSnapshot.json).
// A question with neither returns null and goes to the general judge.
import { readFileSync } from 'node:fs';

const SOURCE = 'the zero-risk-position screen of Mongardini and Mei (Zenodo record 17830944)';
const ZERO_RISK_PCT = 2;
const DOMINANT_PCT = 99;
const SMALL_SHARE_PCT = 5;

let snapshot = null;
function loadSnapshot() {
  if (!snapshot) {
    snapshot = JSON.parse(readFileSync(new URL('../data/memeWashSnapshot.json', import.meta.url), 'utf8'));
  }
  return snapshot;
}

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const pad = (n) => String(n).padStart(2, '0');

export function parseDay(text) {
  const t = String(text);
  let m = t.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[1].slice(0, 3).toLowerCase()])}-${pad(m[2])}`;
  m = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(20\d{2})\b/);
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[2].slice(0, 3).toLowerCase()])}-${pad(m[1])}`;
  return null;
}

export function parseChain(text) {
  const t = String(text).toLowerCase();
  if (/\bsolana\b|\bsol\b/.test(t)) return 'solana';
  if (/\bbsc\b|\bbnb\b|binance smart chain/.test(t)) return 'bsc';
  if (/\bbase\b/.test(t)) return 'base';
  if (/\bethereum\b|\beth\b|\bmainnet\b/.test(t)) return 'ethereum';
  return null;
}

export function parseToken(text) {
  const t = String(text);
  const evm = t.match(/\b0x[0-9a-fA-F]{40}\b/);
  if (evm) return evm[0].toLowerCase();
  // Questions often lowercase Solana mints, so any letters and digits are allowed.
  const sol = t.match(/\b(?=[0-9a-zA-Z]*\d)[0-9a-zA-Z]{32,44}\b/);
  return sol ? sol[0].toLowerCase() : null;
}

const num = (s) => Number(String(s).replace(/,/g, ''));

export function parseObserved(text) {
  const t = String(text);
  const head = t.match(/Observed:\s*(\d+)\s*makers?,\s*([\d,.]+)\s*USD traded/i);
  if (!head) return null;
  const makers = [];
  const tail = t.slice(head.index).match(/Largest makers?:\s*([^\n]*)/i);
  if (tail) {
    for (const m of tail[1].matchAll(/([\d,.]+)\s*bought\s*\/\s*([\d,.]+)\s*sold/gi)) {
      makers.push({ buy: num(m[1]), sell: num(m[2]) });
    }
  }
  return { count: Number(head[1]), total: num(head[2]), makers };
}

export function screenMakers(makers) {
  const both = makers.filter((m) => m.buy > 0 && m.sell > 0);
  const zr = both.filter((m) => (Math.abs(m.buy - m.sell) / (m.buy + m.sell)) * 100 <= ZERO_RISK_PCT);
  const vol = (list) => list.reduce((a, m) => a + m.buy + m.sell, 0);
  return { both: both.length, bothVol: vol(both), zr: zr.length, zrVol: vol(zr) };
}

const usd = (n) => (n >= 100 ? Math.round(n).toLocaleString('en-US') : n.toFixed(2));
const pct = (a, b) => (b > 0 ? (100 * a) / b : 0);
const pctStr = (x) => `${x >= 10 || x === 0 ? x.toFixed(1) : x.toFixed(2)}%`;

// The token as the question wrote it, since Solana addresses are case sensitive.
function asWritten(text, token) {
  const at = token ? text.toLowerCase().indexOf(token) : -1;
  return at >= 0 ? text.slice(at, at + token.length) : token;
}

function verdictFor({ zrShare, bothShare, detected }) {
  if (zrShare >= 50 || bothShare > DOMINANT_PCT || detected) return 'Likely wash trading';
  if (zrShare > 0) return 'Suspicious';
  return 'No clear sign';
}

function fromFigures({ day, token, chain, count, total, zr, zrVol, bothVol, shownMakers, detected, suspected, partial }) {
  const zrShare = pct(zrVol, total);
  const bothShare = pct(bothVol, total);
  const verdict = verdictFor({ zrShare, bothShare, detected: detected != null });
  const where = [token ? `${token}${chain ? ` on ${chain}` : ''}` : null, day ? `on ${day}` : null].filter(Boolean).join(' ');
  const parts = [];
  parts.push(`${verdict}. Wash share of volume: ${pctStr(zrShare)}${where ? ` for ${where}` : ''}.`);
  parts.push(`${zr} of ${count} makers held zero-risk positions (bought and sold within ${ZERO_RISK_PCT}% of each other the same day), carrying ${usd(zrVol)} of ${usd(total)} USD traded, under ${SOURCE}.`);
  parts.push(`Makers that both bought and sold carried ${pctStr(bothShare)} of volume; the study flags a day when that passes ${DOMINANT_PCT}%.`);
  if (partial) parts.push(`Only the ${shownMakers} largest makers were given, so the share counts those makers; the rest of the volume is treated as not wash.`);
  if (detected != null) parts.push(`The study's own list of detected wash-trading days includes this day (${detected} wash maker${detected === 1 ? '' : 's'}).`);
  else if (day && token) parts.push('The study\'s list of detected wash-trading days does not include this day.');
  if (detected != null && zrShare < SMALL_SHARE_PCT && bothShare <= DOMINANT_PCT) parts.push(`The scale is small: ${pctStr(100 - zrShare)} of the day's volume was not flagged by this screen.`);
  if (suspected) parts.push(`Its first-pass flag also marked the day: volume changed ${suspected.volume_pct_change.toLocaleString('en-US')}% while price moved ${suspected.return_pct}%.`);
  if (zr > 0 || detected != null) parts.push('This is a research flag on trading behaviour, not proof that one owner controlled the wallets.');
  if (zr === 0 && verdict === 'No clear sign') parts.push('No maker round-tripped its own volume, so nothing here shows recycled volume; a small sample is not proof of organic trading.');
  return {
    verdict,
    summary: parts.join(' '),
    wash_volume_pct: Number(zrShare.toFixed(2)),
    wash_maker_count: zr,
    maker_count: count,
    total_volume_usd: total,
  };
}

export function screenWashQuestion(text) {
  const t = String(text);
  const observed = parseObserved(t);
  const token = parseToken(t);
  const chain = parseChain(t);
  const day = parseDay(t);
  const snap = loadSnapshot();
  const keyFor = (c) => `${c}|${token}|${day}`;
  let rec = null;
  if (token && day) {
    for (const c of chain ? [chain, 'solana', 'ethereum', 'bsc', 'base'] : ['solana', 'ethereum', 'bsc', 'base']) {
      if (snap.days[keyFor(c)]) { rec = { chain: c, ...snap.days[keyFor(c)] }; break; }
    }
  }

  if (observed) {
    const s = screenMakers(observed.makers);
    return {
      ...fromFigures({
        day, token: asWritten(t, token), chain: chain ?? rec?.chain, count: observed.count, total: observed.total,
        zr: s.zr, zrVol: s.zrVol, bothVol: s.bothVol, shownMakers: observed.makers.length,
        detected: rec?.det ?? null, suspected: rec?.sus ?? null,
        partial: observed.makers.length < observed.count && s.zrVol > 0,
      }),
      method: 'Screened the maker figures given in the question.',
    };
  }

  if (rec && rec.vol) {
    return {
      ...fromFigures({
        day, token: asWritten(t, token), chain: rec.chain, count: rec.n, total: rec.vol, zr: rec.zr, zrVol: rec.zrVol,
        bothVol: rec.bothVol, shownMakers: rec.n, detected: rec.det ?? null, suspected: rec.sus ?? null, partial: false,
      }),
      method: 'Read the study\'s per-maker daily volumes for this token and day.',
    };
  }

  if (rec && rec.det != null) {
    return {
      verdict: 'Likely wash trading',
      summary: `Likely wash trading. The study's list of detected wash-trading days (${SOURCE}) includes ${asWritten(t, token)} on ${rec.chain} on ${day}, with ${rec.det} wash maker${rec.det === 1 ? '' : 's'}. Its per-maker volumes for that day are not in the published data, so no volume share can be given.`,
      method: 'Read the study\'s list of detected days.',
    };
  }

  if (token) {
    const prefix = `|${token}|`;
    const keys = Object.keys(snap.days).filter((k) => k.includes(prefix));
    if (keys.length > 0) {
      const detectedDays = keys.filter((k) => snap.days[k].det != null).map((k) => k.split('|')[2]).sort();
      return {
        verdict: 'Insufficient data',
        summary: `Insufficient data${day ? ` for ${day}` : ''}. The study (${SOURCE}) covers ${asWritten(t, token)} on ${keys[0].split('|')[0]}, but has no maker records for ${day || 'the day asked'}, so the volume share cannot be measured and the day cannot be called organic. `
          + (detectedDays.length ? `Days the study lists as wash trading for this token: ${detectedDays.slice(0, 12).join(', ')}${detectedDays.length > 12 ? ` and ${detectedDays.length - 12} more` : ''}.` : 'The study lists no detected wash-trading days for this token.'),
        method: 'Searched the study\'s per-day records for this token.',
      };
    }
  }

  return screenFeatureRow(t);
}

// "block_0_buyers=12, shared_funder_ratio=0.77, round_trip_volume_pct=0.71, weibull_arrival_k=3.85"
export function screenFeatureRow(text) {
  const t = String(text);
  const get = (name) => {
    const m = t.match(new RegExp(`${name}\\s*[=:]\\s*(\\d+(?:\\.\\d+)?)`, 'i'));
    return m ? Number(m[1]) : null;
  };
  const funder = get('shared_funder_ratio');
  const roundTrip = get('round_trip_volume_pct');
  const k = get('weibull_arrival_k');
  const block0 = get('block_0_buyers');
  if (funder == null && roundTrip == null) return null;
  const asShare = (x) => (x == null ? null : (x > 1 ? x / 100 : x));
  const f = asShare(funder);
  const r = asShare(roundTrip);
  const signals = [];
  if (f != null) signals.push(`shared funder ratio ${f.toFixed(2)} (${f >= 0.5 ? 'most wallets share one funder' : f >= 0.25 ? 'some shared funding' : 'mostly independent funding'})`);
  if (r != null) signals.push(`round-trip volume ${(r * 100).toFixed(0)}% (${r >= 0.5 ? 'most volume returns to its sender' : r >= 0.25 ? 'notable round-tripping' : 'little round-tripping'})`);
  if (k != null) signals.push(`Weibull arrival shape k=${k} (${k >= 2 ? 'clock-like, scripted timing' : k <= 1.3 ? 'close to random, organic-looking arrivals' : 'somewhat regular timing'})`);
  if (block0 != null) signals.push(`${block0} buyers in the launch block (${block0 >= 10 ? 'a coordinated launch snipe is likely' : 'not unusual'})`);
  const strong = (f ?? 0) >= 0.5 || (r ?? 0) >= 0.5;
  const weak = (f ?? 0) < 0.2 && (r ?? 0) < 0.2 && (k == null || k < 1.5);
  const verdict = strong ? 'Likely wash trading' : weak ? 'No clear sign' : 'Suspicious';
  const share = r != null ? ` Estimated wash share of volume: about ${(r * 100).toFixed(0)}% (the round-trip volume).` : '';
  return {
    verdict,
    summary: `${verdict}. ${signals.join('; ')}.${share} Classification: ${strong ? 'wash trading' : weak ? 'organic flow' : 'mixed, leaning manipulated'}.`,
    method: 'Scored the given wallet-graph features against fixed thresholds.',
  };
}
