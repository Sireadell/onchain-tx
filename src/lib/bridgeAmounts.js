// Bridged supply against the amount locked on Ethereum, at the blocks a
// question names: "DAI supply on Optimism at 125,667,787 over the escrow's
// balance at Ethereum 20,800,000", or the change of both between two blocks.
// Old-block reads go through rawRpc, whose first provider keeps full history.

import { rawRpc } from './onchainMetricRpc.js';

// Each address checked live with symbol() on 2026-12-22.
export const BRIDGE_TOKENS = {
  DAI: { eth: '0x6B175474E89094C44Da98b954EedeAC495271d0F', optimism: '0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', arbitrum: '0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', polygon: '0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063', base: '0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb' },
  WBTC: { eth: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', arbitrum: '0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f', optimism: '0x68f180fcCe6836688e9084f035309E29Bf0A2095', polygon: '0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6' },
  USDT: { eth: '0xdAC17F958D2ee523a2206206994597C13D831ec7', arbitrum: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', optimism: '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', polygon: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F' },
  // The bridged versions (USDC.e), which are the ones backed by a lock on Ethereum.
  USDC: { eth: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', arbitrum: '0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8', optimism: '0x7F5c764cBc14f9669B88837ca1490cCa17c31607', polygon: '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174' },
  LINK: { eth: '0x514910771AF9Ca656af840dff83E8264EcF986CA', arbitrum: '0xf97f4df75117a78c1A5a0DBb814Af92458539FB4', optimism: '0x350a791Bfc2C21F9Ed5d10980Dad2e2638ffa7f6', polygon: '0x53E0bca35eC356BD5ddDFebbD1Fc0fD03FaBad39' },
};

const GATEWAYS = {
  arbitrum: { default: ['0xa3A7B6F88361F48403514059F1F16C8E78d60EeC', 'Arbitrum L1 ERC-20 gateway'], DAI: ['0xD3B5b60020504bc3489D6949d545893982BA3011', 'Arbitrum L1 DAI gateway'], USDT: ['0xcEe284F754E854890e311e3280b767F80797180d', 'Arbitrum L1 custom gateway'] },
  optimism: { default: ['0x99C9fc46f92E8a1c0deC1b1747d010903E884bE1', 'Optimism L1 standard bridge'], DAI: ['0x467194771dAe2967Aef3ECbEDD3Bf9a310C76C65', 'Optimism L1 DAI escrow'] },
  polygon: { default: ['0x40ec5B33f54e0E8A33A975908C5BA1c14e5BbbDf', 'Polygon PoS ERC-20 bridge'] },
  base: { default: ['0x3154Cf16ccdb4C6d922629664174b904d80F2C35', 'Base L1 standard bridge'] },
};

const CHAIN_WORDS = [
  ['eth', /\b(?:ethereum|eth|mainnet|l1)\b/gi],
  ['arbitrum', /\barb(?:itrum)?\b/gi],
  ['optimism', /\b(?:optimism|op mainnet)\b/gi],
  ['polygon', /\bpolygon\b/gi],
  ['base', /\bbase\b/gi],
];
const LABEL = { eth: 'Ethereum', arbitrum: 'Arbitrum', optimism: 'Optimism', polygon: 'Polygon', base: 'Base' };
const SUPPLY_WORDS = /circulating|total\s*supply|\bsupply\b|\bbridged\b|\bminted\b/i;
const LOCKED_WORDS = /\blocked\b|\bescrow(?:ed)?\b|\bgateway\b|\bbalance\b|\bheld\b|\bholds?\b|\bbridge\b|0x[0-9a-f]{40}/i;
const BLOCK_NUMBER = String.raw`\d{1,3}(?:[,_]\d{3}){2,}|\d{7,10}`;

function chainsAt(text) {
  const out = [];
  for (const [chain, re] of CHAIN_WORDS) for (const m of text.matchAll(re)) out.push({ chain, at: m.index, end: m.index + m[0].length });
  return out.sort((a, b) => a.at - b.at);
}

// Each block number belongs to the chain named right after it ("block 5 on
// Ethereum") or, failing that, to the last chain named before it.
function blocksByChain(text, chains) {
  const out = {};
  for (const m of text.matchAll(new RegExp(String.raw`(?<![\w.])(?:${BLOCK_NUMBER})(?![\w])`, 'g'))) {
    const end = m.index + m[0].length;
    const after = chains.find((c) => c.at >= end && /^\s+(?:on|of|in)\s+(?:the\s+)?$/i.test(text.slice(end, c.at)));
    const before = chains.filter((c) => c.end <= m.index).at(-1);
    const chain = (after ?? before)?.chain;
    if (!chain) return null;
    (out[chain] ??= []).push(Number(m[0].replace(/[,_]/g, '')));
  }
  return out;
}

export function parseBridgeAsk(input) {
  const raw = String(input ?? '').slice(0, 2_000);
  const address = raw.match(/\b0x[0-9a-fA-F]{40}\b/g) ?? [];
  if (address.length > 1 || /0x[0-9a-fA-F]{64}/.test(raw)) return null;
  const text = raw.replace(/0x[0-9a-fA-F]+/g, (s) => ' '.repeat(s.length));
  const token = text.match(/\b(DAI|WBTC|USDT|USDC|LINK)\b/i)?.[1].toUpperCase();
  const supplyAt = text.search(SUPPLY_WORDS);
  const lockedAt = raw.search(LOCKED_WORDS);
  if (!token || supplyAt < 0 || lockedAt < 0) return null;
  if (!/\bratio\b|\bnet\s*flow\b|\bdeltas?\b|\bdivided\b|\bover\b|\bbacked\b|\bbacking\b|\bcollaterali|\bversus\b|\bvs\b|\bcompare/i.test(text)) return null;
  const chains = chainsAt(text);
  const l2s = [...new Set(chains.map((c) => c.chain).filter((c) => c !== 'eth'))];
  if (l2s.length !== 1 || !chains.some((c) => c.chain === 'eth')) return null;
  const l2 = l2s[0];
  if (!BRIDGE_TOKENS[token][l2]) return null;
  const blocks = blocksByChain(text, chains);
  if (!blocks) return null;
  const l2Blocks = blocks[l2] ?? [];
  const ethBlocks = blocks.eth ?? [];
  // One side dated and the other not would mix two moments: leave it alone.
  if (l2Blocks.length !== ethBlocks.length || l2Blocks.length > 2) return null;
  const known = GATEWAYS[l2][token] ?? GATEWAYS[l2].default;
  const holder = address[0] ?? known[0];
  if (Object.values(BRIDGE_TOKENS[token]).some((a) => a.toLowerCase() === holder.toLowerCase())) return null;
  const name = Object.values(GATEWAYS[l2]).find(([a]) => a.toLowerCase() === holder.toLowerCase())?.[1] ?? null;
  const dp = text.match(/\b(\d|two|three|four|five|six|eight)\s*(?:d\.?p\b|decimals?\b|decimal\s+places)/i)?.[1]?.toLowerCase();
  const words = { two: 2, three: 3, four: 4, five: 5, six: 6, eight: 8 };
  return {
    token, l2, holder, holderName: name,
    l2Blocks, ethBlocks,
    decimals: dp ? words[dp] ?? Number(dp) : 4,
    supplyFirst: supplyAt <= lockedAt,
  };
}

const hexBlock = (b) => (b === 'latest' ? b : `0x${b.toString(16)}`);
const call = (chain, to, data, block) => rawRpc(chain, 'eth_call', [{ to, data }, hexBlock(block)]);
const toBig = (hex) => {
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(hex ?? '')) throw new Error('empty contract read');
  return BigInt(hex);
};

export function fixed(value, unit, dp) {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const scale = 10n ** BigInt(dp);
  const q = (abs * scale * 2n + unit) / (unit * 2n);
  const whole = (q / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${whole}${dp ? `.${(q % scale).toString().padStart(dp, '0')}` : ''}`;
}

export async function answerBridgeAsk(ask, { read = call } = {}) {
  const l2Token = BRIDGE_TOKENS[ask.token][ask.l2];
  const ethToken = BRIDGE_TOKENS[ask.token].eth;
  const l2Blocks = ask.l2Blocks.length ? ask.l2Blocks : ['latest'];
  const ethBlocks = ask.ethBlocks.length ? ask.ethBlocks : ['latest'];
  const balanceData = `0x70a08231${ask.holder.slice(2).toLowerCase().padStart(64, '0')}`;
  const [l2Dec, ethDec, ...values] = await Promise.all([
    read(ask.l2, l2Token, '0x313ce567', 'latest'),
    read('eth', ethToken, '0x313ce567', 'latest'),
    ...l2Blocks.map((b) => read(ask.l2, l2Token, '0x18160ddd', b)),
    ...ethBlocks.map((b) => read('eth', ethToken, balanceData, b)),
  ]);
  const dl = Number(toBig(l2Dec));
  const de = Number(toBig(ethDec));
  // Both sides on 18 decimals so they can be compared directly.
  const supply = values.slice(0, l2Blocks.length).map((v) => toBig(v) * 10n ** BigInt(18 - dl));
  const locked = values.slice(l2Blocks.length).map((v) => toBig(v) * 10n ** BigInt(18 - de));
  const ONE = 10n ** 18n;
  const amount = (v) => fixed(v, ONE, 4);
  const at = (b) => (b === 'latest' ? 'the latest block' : `block ${b.toLocaleString('en-US')}`);
  const where = ask.holderName ? `the ${ask.holderName} (${ask.holder})` : ask.holder;
  const l2Label = LABEL[ask.l2];

  if (l2Blocks.length === 2) {
    const dLocked = locked[1] - locked[0];
    const dSupply = supply[1] - supply[0];
    const sign = (v) => `${v > 0n ? '+' : ''}${amount(v)}`;
    const agree = dLocked === dSupply ? 'The two changes match exactly.'
      : `The two changes differ by ${amount(dLocked > dSupply ? dLocked - dSupply : dSupply - dLocked)} ${ask.token}${(dLocked < 0n) !== (dSupply < 0n) ? ' and point in opposite directions' : ''}.`;
    return {
      kind: 'delta',
      summary: `${ask.token} held by ${where} on Ethereum changed by ${sign(dLocked)} ${ask.token}, from ${amount(locked[0])} at ${at(ethBlocks[0])} to ${amount(locked[1])} at ${at(ethBlocks[1])}. `
        + `${ask.token} totalSupply on ${l2Label} changed by ${sign(dSupply)} ${ask.token}, from ${amount(supply[0])} at ${at(l2Blocks[0])} to ${amount(supply[1])} at ${at(l2Blocks[1])}. ${agree}`,
      fields: { locked_delta: amount(dLocked), supply_delta: amount(dSupply) },
    };
  }

  const [top, bottom] = ask.supplyFirst ? [supply[0], locked[0]] : [locked[0], supply[0]];
  const parts = `${ask.token} totalSupply on ${l2Label} at ${at(l2Blocks[0])} was ${amount(supply[0])}, and ${where} held ${amount(locked[0])} ${ask.token} on Ethereum at ${at(ethBlocks[0])}.`;
  if (bottom === 0n) return { kind: 'ratio', summary: `The ratio is undefined because the amount it divides by is zero. ${parts}`, fields: { ratio: null } };
  const ratio = fixed(top, bottom, ask.decimals);
  return {
    kind: 'ratio',
    summary: `The ratio is ${ratio} (${ask.supplyFirst ? `${l2Label} supply divided by the amount locked on Ethereum` : `amount locked on Ethereum divided by ${l2Label} supply`}). ${parts}`,
    fields: { ratio, supply: amount(supply[0]), locked: amount(locked[0]) },
  };
}
