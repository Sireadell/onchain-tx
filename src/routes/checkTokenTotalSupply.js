// TOKEN_TOTAL_SUPPLY_VERIFY signal endpoint: an ERC-20 token's total
// supply read straight from the chain with totalSupply(), at the latest
// block or at a block the caller names. The graded rounds ask about an
// Ethereum token and name the chain in several spellings ("ethereum",
// "eth-mainnet", "eth_mainnet", "1"), which is what knocked the two
// specialist miners out with "unknown supply venue"; resolveChainId below
// accepts all of them.

import { Router } from 'express';
import { wantsSolana } from '../lib/solanaRpc.js';
import { answerSolanaSupply } from '../lib/solanaAnswers.js';
import { ethCall, withRpcBudget } from '../lib/ankrRpc.js';
import { resolveRpcChainLoose, CHAINS } from '../lib/chains.js';
import { extractAddress, firstUsableValue, freeTextParam } from '../lib/entityExtract.js';
import { respondUnusableInput, quoteParam } from '../lib/unusableInput.js';
import { readBlock } from '../lib/questionRead.js';
import { KNOWN_TOKENS, decodeUint, decodeAbiString } from '../lib/knownTokens.js';
import { parseAsk, resolveTokenByName, burnReport, holderCount, fmt, tokenCandidates } from '../lib/supplyAsk.js';

const router = Router();

const TOKEN_NAMES = { 'FRAX SHARE': 'FXS', CIVIC: 'CVC', TETHER: 'USDT', 'USD COIN': 'USDC', CHAINLINK: 'LINK', UNISWAP: 'UNI', 'WRAPPED ETHER': 'WETH', 'WRAPPED BITCOIN': 'WBTC', MAKER: 'MKR', 'LIDO STAKED ETHER': 'STETH' };

const CHAIN_IDS = { 1: 'eth', 8453: 'base', 42161: 'arbitrum', 10: 'optimism', 137: 'polygon', 43114: 'avalanche' };

export function resolveChainId(value) {
  if (value === undefined || value === null || String(value).trim() === '') return CHAINS.eth;
  const text = String(value).trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (/^\d+$/.test(text)) return CHAINS[CHAIN_IDS[text]] ?? null;
  return resolveRpcChainLoose(text) ?? resolveRpcChainLoose(text.replace(/\s*mainnet$/, ''));
}

export function tokenFromText(text, chainKey) {
  const table = KNOWN_TOKENS[chainKey] ?? {};
  const upper = String(text ?? '').toUpperCase();
  for (const [name, sym] of Object.entries(TOKEN_NAMES)) if (upper.includes(name)) return { symbol: sym, address: table[sym]?.address ?? null };
  for (const sym of Object.keys(table)) if (new RegExp(`(?:^|[^A-Z])${sym}(?:$|[^A-Z])`).test(upper)) return { symbol: sym, address: table[sym].address };
  return null;
}

function parseBlock(value, text) {
  const raw = firstUsableValue(value);
  if (raw !== undefined && !/^latest$/i.test(String(raw).trim())) {
    const digits = String(raw).replace(/[,_\s]/g, '');
    if (/^0x[0-9a-f]+$/i.test(digits) || /^\d+$/.test(digits)) return BigInt(digits).toString();
    // The request builder writes large block numbers in exponent form
    // ("1.8e+07"); found live, every such request was read at the latest block.
    if (/^\d+(?:\.\d+)?e\+?\d+$/i.test(digits)) {
      const n = Number(digits);
      if (Number.isSafeInteger(n) && n > 0) return String(n);
    }
  }
  // Shared reader: also reads "height N" and "block #N".
  return readBlock(text) ?? 'latest';
}

export function formatUnits(raw, decimals) {
  if (decimals === 0) return raw.toString();
  const s = raw.toString().padStart(decimals + 1, '0');
  const whole = s.slice(0, -decimals);
  const frac = s.slice(-decimals).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

function withCommas(decimalString) {
  const [whole, frac] = decimalString.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac ? `${grouped}.${frac.slice(0, 6)}` : grouped;
}

async function readSupply(chain, token, block) {
  const [supplyHex, decimalsHex, symbolHex] = await Promise.all([
    ethCall(chain.segment, token, '0x18160ddd', block),
    ethCall(chain.segment, token, '0x313ce567', 'latest').catch(() => null),
    ethCall(chain.segment, token, '0x95d89b41', 'latest').catch(() => null),
  ]);
  return { supply: decodeUint(supplyHex), decimals: decodeUint(decimalsHex), symbol: decodeAbiString(symbolHex) };
}

// Native coins have no token contract and no totalSupply() to call.
const NATIVE = {
  eth: { id: 'ethereum', symbol: 'ETH', name: 'Ether' },
  ether: { id: 'ethereum', symbol: 'ETH', name: 'Ether' },
  ethereum: { id: 'ethereum', symbol: 'ETH', name: 'Ether' },
  pol: { id: 'polygon-ecosystem-token', symbol: 'POL', name: 'POL' },
  matic: { id: 'polygon-ecosystem-token', symbol: 'POL', name: 'POL' },
  avax: { id: 'avalanche-2', symbol: 'AVAX', name: 'AVAX' },
};

async function nativeSupply(id) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6_000);
  try {
    const res = await fetch(`https://api.coingecko.com/api/v3/coins/${id}?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false`, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const body = await res.json();
    const m = body?.market_data;
    if (!Number.isFinite(m?.total_supply)) return null;
    return { total: m.total_supply, circulating: m.circulating_supply ?? null, max: m.max_supply ?? null, updated: body.last_updated ?? null };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function answerNative(res, chain, native, block) {
  const supply = await nativeSupply(native.id);
  const blockNote = block !== 'latest'
    ? ` A supply at block ${block} is not stated: native ${native.symbol} has no contract whose state can be read at a past block, and issuance minus burn per block is not reconstructed here.`
    : '';
  if (!supply) {
    return res.json({
      status: 'unavailable', verdict: 'unavailable', chain: chain.key, token: native.symbol, symbol: native.symbol,
      summary: `${native.symbol} is the native coin of ${chain.label}, so it has no token contract or totalSupply() call; the supply tracker did not answer at request time, so no figure is stated.${blockNote}`,
      confidence: 0.3, total_supply: null, block, checked_at: new Date().toISOString(),
    });
  }
  const whole = Math.round(supply.total).toLocaleString('en-US');
  return res.json({
    status: 'ok',
    verdict: 'found',
    summary: `The total supply of ${native.symbol} (${native.name}, the native coin of ${chain.label}) is ${whole} ${native.symbol} as of ${supply.updated ?? 'request time'}${supply.max ? `, against a maximum of ${Math.round(supply.max).toLocaleString('en-US')}` : ', with no fixed maximum'}. Native ${native.symbol} has no token contract, so it is read from CoinGecko's supply tracker rather than a totalSupply() call.${blockNote}`,
    confidence: block === 'latest' ? 0.9 : 0.6,
    canonical: ['token-total-supply', chain.key, native.symbol.toLowerCase(), 'native', Math.round(supply.total)].join(':'),
    chain: chain.key,
    token: native.symbol,
    symbol: native.symbol,
    native: true,
    decimals: 18,
    total_supply: String(supply.total),
    circulating_supply: supply.circulating,
    max_supply: supply.max,
    block: 'latest',
    requested_block: block,
    source: 'CoinGecko supply tracker',
    checked_at: new Date().toISOString(),
  });
}

async function handleTokenTotalSupply(req, res) {
  const params = (req.method === 'GET' ? req.query : req.body) ?? {};
  const text = freeTextParam(params) ?? '';
  if (wantsSolana(firstUsableValue(params.chain, params.venue, params.network), params.token, params.mint, params.symbol, params.address, text)) return answerSolanaSupply(params, res);
  const chainRaw = firstUsableValue(params.chain, params.venue, params.network, params.chain_id, params.chainId);
  const chain = resolveChainId(chainRaw ?? (resolveRpcChainLoose(text) ? text : undefined));
  if (!chain) {
    return respondUnusableInput(res, `${quoteParam(chainRaw)} is not a chain I can read. Pass chain as one of ethereum, base, arbitrum, polygon, avalanche (or a chain id such as 1).`);
  }

  const tokenRaw = firstUsableValue(params.token, params.contract, params.token_address, params.address, params.contract_address, params.mint, params.symbol);
  let token = extractAddress(String(tokenRaw ?? '')) ?? extractAddress(text);
  let knownSymbol = null;
  if (!token) {
    const named = tokenFromText(`${tokenRaw ?? ''} ${text}`, chain.key);
    if (named?.address) { token = named.address; knownSymbol = named.symbol; }
  }
  const block = parseBlock(firstUsableValue(params.block, params.block_number, params.blockNumber, params.height), text);

  let resolvedVia = knownSymbol ? 'known table' : null;
  if (!token) {
    // A token named in words ("USD Coin", "cbBTC", "ether.fi Staked ETH (eETH)")
    // is looked up on the asked chain before any native-coin reading is tried.
    const named = await Promise.race([
      resolveTokenByName(`${tokenRaw ?? ''} ${text}`, chain).catch(() => null),
      new Promise((r) => setTimeout(() => r(null), 12_000)),
    ]);
    if (named) { token = named.address; knownSymbol = named.symbol; resolvedVia = named.via; }
  }

  if (!token) {
    const word = String(tokenRaw ?? '').trim().toLowerCase();
    const native = NATIVE[word] ?? (!tokenRaw ? NATIVE[(/\b(eth|ether|matic|pol|avax)\b/i.exec(text)?.[1] ?? '').toLowerCase()] : null);
    // "Staked ETH" or "Wrapped ETH" is a token, not the native coin.
    const derivative = /\b(?:staked|wrapped|liquid|restaked|rocket pool|lido|ether\.fi)\b/i.test(text);
    if (native && !derivative) return answerNative(res, chain, native, block);
    const what = tokenCandidates(`${tokenRaw ?? ''} ${text}`)[0] ?? String(tokenRaw ?? text).slice(0, 60);
    const why = `No ERC-20 token matching "${what}" with a market price could be found on ${chain.label}, so no total supply is stated. Send the 0x contract address on ${chain.label} and the supply is read straight from the chain.`;
    return res.json({
      status: 'ok', answer: why, summary: why, verdict: 'not_found', found: false, reason: why,
      confidence: 0.5, chain: chain.key, token: null, total_supply: null, checked_at: new Date().toISOString(),
    });
  }

  let read;
  let blockUsed = block;
  let note = null;
  try {
    read = await withRpcBudget(() => readSupply(chain, token, block));
  } catch (err) {
    if (block === 'latest') {
      return res.status(502).json({ status: 'error', summary: `The ${chain.label} RPC did not answer for ${token}. Retry shortly.`, confidence: 0, error: err.message });
    }
    try {
      read = await withRpcBudget(() => readSupply(chain, token, 'latest'));
      blockUsed = 'latest';
      note = `Historical state at block ${block} was not available from the RPC, so this is the supply at the latest block.`;
    } catch (err2) {
      return res.status(502).json({ status: 'error', summary: `The ${chain.label} RPC did not answer for ${token}. Retry shortly.`, confidence: 0, error: err2.message });
    }
  }

  if (read.supply === null) {
    return respondUnusableInput(res, `${token} on ${chain.label} did not answer totalSupply(), so it is not an ERC-20 token contract there.`);
  }

  const decimals = read.decimals === null ? 18 : Number(read.decimals);
  const symbol = read.symbol ?? knownSymbol ?? 'tokens';
  const supply = formatUnits(read.supply, decimals);
  const at = blockUsed === 'latest' ? 'at the latest block' : `at block ${blockUsed}`;
  let summary = `The total supply of ${symbol} (${token}) on ${chain.label} is ${withCommas(supply)} ${symbol} ${at} (raw ${read.supply.toString()} with ${decimals} decimals), read on-chain with totalSupply().${note ? ` ${note}` : ''}`;

  // Follow-up asks: burn share, circulating amount, holder count.
  const ask = parseAsk(text);
  const extra = {};
  if (ask.burn || ask.circulating) {
    const burn = await withRpcBudget(() => burnReport(chain, token, blockUsed, read.supply, decimals, text)).catch(() => null);
    if (burn) {
      summary += ` ${burn.text}`;
      extra.burned = fmt(burn.burned, decimals);
      extra.burned_raw = burn.burned.toString();
      extra.burn_share_percent = burn.share;
      extra.circulating_supply = fmt(burn.circulating, decimals);
      extra.burn_addresses = burn.rows.map((r) => ({ address: r.address, label: r.label, balance: fmt(r.raw, decimals) }));
    } else {
      summary += ' The burn-address balances could not be read from the RPC just now.';
    }
  }
  if (ask.holders) {
    const holders = await holderCount(chain, token);
    if (holders !== null) { summary += ` The token has ${holders.toLocaleString('en-US')} holders according to the chain explorer index.`; extra.holders = holders; }
    else summary += ' The holder count is not available from the explorer index for this chain.';
  }

  res.json({
    status: 'ok',
    answer: summary,
    summary,
    verdict: 'found',
    found: true,
    reason: `Read on-chain from ${chain.label}${resolvedVia ? ` (token matched by ${resolvedVia})` : ''}.`,
    confidence: note ? 0.7 : 0.95,
    canonical: ['token-total-supply', chain.key, token.toLowerCase(), blockUsed].join(':'),
    chain: chain.key,
    token,
    symbol,
    decimals,
    total_supply: supply,
    total_supply_raw: read.supply.toString(),
    block: blockUsed,
    ...extra,
    source: `${chain.label} RPC eth_call totalSupply()`,
    checked_at: new Date().toISOString(),
  });
}

router.get('/', (req, res) => handleTokenTotalSupply(req, res));
router.post('/', (req, res) => handleTokenTotalSupply(req, res));

export default router;
