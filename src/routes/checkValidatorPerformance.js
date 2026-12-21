// VALIDATOR_PERFORMANCE_VERIFY: Ethereum consensus-layer validator status
// from a public beacon node (no key). Reports status, balance, slashing
// and activation/exit epochs for a validator index or 0x pubkey. Staking
// APR is not computed because it needs reward history the public node does
// not serve, and it is left out rather than guessed.

import { Router } from 'express';
import { firstUsableValue, freeTextParam } from '../lib/entityExtract.js';
import { respondUnusableInput, quoteParam } from '../lib/unusableInput.js';
import { getJson, upstreamDown, paramsOf } from '../lib/liveJson.js';
import { modelAnswer } from '../lib/bestEffort.js';

const router = Router();
const BASE = 'https://ethereum-beacon-api.publicnode.com/eth/v1/beacon';
const FAR = '18446744073709551615';

export function parseValidatorId(value, text) {
  const raw = String(firstUsableValue(value) ?? '').trim();
  if (/^\d{1,9}$/.test(raw)) return raw;
  if (/^0x[0-9a-fA-F]{96}$/.test(raw)) return raw.toLowerCase();
  const m = String(text ?? '').match(/\b(0x[0-9a-fA-F]{96})\b|\bvalidator\s*(?:index\s*)?[#`'"]?\s*(\d{1,9})\b/i);
  return m ? (m[1] ? m[1].toLowerCase() : m[2]) : null;
}

export const gwei = (s) => Number(s) / 1e9;

const SOLANA_RPC = 'https://api.mainnet-beta.solana.com';

export function solanaVoteKey(text) {
  const t = String(text ?? '');
  if (!/solana|vote account/i.test(t)) return null;
  return /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/.exec(t)?.[0] ?? null;
}

async function solanaValidator(res, key, askedEpoch) {
  const reply = await fetch(SOLANA_RPC, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getVoteAccounts', params: [{ votePubkey: key, keepUnstakedDelinquents: true }] }),
  }).then((r) => r.json());
  const current = reply?.result?.current?.[0];
  const hit = current ?? reply?.result?.delinquent?.[0];
  if (!hit) return false;
  const stake = hit.activatedStake / 1e9;
  const [epoch, credits, previous] = hit.epochCredits?.find((e) => e[0] === askedEpoch) ?? hit.epochCredits?.at(-1) ?? [];
  const summary = `Solana vote account ${hit.votePubkey} is ${current ? 'active (not delinquent)' : 'delinquent'}: commission ${hit.commission}%, activated stake ${stake.toFixed(2)} SOL, last vote at slot ${hit.lastVote}${epoch !== undefined ? `, ${credits - previous} vote credits in epoch ${epoch}${epoch === hit.epochCredits.at(-1)[0] ? ' so far' : ''}` : ''}. Node identity ${hit.nodePubkey}. Source: Solana mainnet getVoteAccounts.`;
  res.json({ status: 'ok', summary, answer: summary, confidence: 0.9, active: Boolean(current), commission: hit.commission, activated_stake_sol: stake, source: 'Solana mainnet RPC', checked_at: new Date().toISOString() });
  return true;
}

async function handle(req, res) {
  const params = paramsOf(req);
  const raw = firstUsableValue(params.validator, params.validator_index, params.index, params.pubkey, params.id);
  const asked = freeTextParam(params) ?? '';
  if (/\|\s*field\s*\||\brecord as of\b|\b(?:eff|yield|slash|blk)\s*=/i.test(asked)) {
    const told = await modelAnswer('You report validator performance from the record supplied in the question. State every value the question asks for, with units (a rate of 0.25 is 25%, a max_rate of 1 is 100%), and name the validator. Use only the supplied values, add no outside facts, and keep to at most three plain sentences.', asked, { maxTokens: 250, temperature: 0 });
    if (told) return res.json({ status: 'ok', answer: told.text, summary: told.text, confidence: 0.85, source: 'The record supplied in the question', checked_at: new Date().toISOString() });
  }
  // The record is still readable when the model is not available.
  const fields = [...asked.matchAll(/\|\s*(\w+)\s*\|\s*([^|\n]+?)\s*(?=\|)|\b(\w+)=([\w.%]+)/g)]
    .map((m) => [m[1] ?? m[3], m[2] ?? m[4]]).filter(([k, v]) => k !== 'field' && !/^-+$/.test(v));
  if (fields.length >= 3) {
    const said = `From the record supplied: ${fields.map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}${/rate/.test(k) && Number(v) <= 1 ? ` (${Number((Number(v) * 100).toFixed(4))}%)` : ''}`).join(', ')}.`;
    return res.json({ status: 'ok', answer: said, summary: said, confidence: 0.75, source: 'The record supplied in the question', checked_at: new Date().toISOString() });
  }
  const voteKey = solanaVoteKey(`${raw ?? ''} ${freeTextParam(params) ?? ''}`);
  if (voteKey) {
    if (await solanaValidator(res, voteKey, Number(/\bepoch\s*#?\s*(\d{1,6})/i.exec(freeTextParam(params) ?? '')?.[1])).catch(() => false)) return;
    return respondUnusableInput(res, `No current or delinquent Solana vote account ${voteKey} was returned by Solana mainnet just now.`);
  }
  const id = parseValidatorId(raw, freeTextParam(params));
  if (!id) return respondUnusableInput(res, `${quoteParam(raw)} is not a validator. Pass a validator index such as 1 or a 0x public key (96 hex characters).`);
  let v;
  // A named epoch is read from that epoch's state when the node still holds
  // it. Public nodes keep only recent states, so otherwise the latest
  // finalized one answers and the reply says so.
  const text = freeTextParam(params) ?? '';
  const askedEpoch = /\bepoch\s*#?\s*(\d{1,9})\b/i.exec(text)?.[1] ?? null;
  let stateUsed = 'head';
  try {
    if (askedEpoch) {
      try {
        v = (await getJson(`${BASE}/states/${Number(askedEpoch) * 32}/validators/${id}`)).data;
        stateUsed = `epoch ${askedEpoch}`;
      } catch {
        v = (await getJson(`${BASE}/states/finalized/validators/${id}`)).data;
        stateUsed = 'finalized';
      }
    } else {
      v = (await getJson(`${BASE}/states/head/validators/${id}`)).data;
    }
  } catch (err) {
    if (err.status === 404) return respondUnusableInput(res, `No Ethereum validator found for ${quoteParam(id)}.`);
    return upstreamDown(res, 'The Ethereum beacon node', err);
  }
  const bal = gwei(v.balance);
  const eff = gwei(v.validator.effective_balance);
  const slashed = Boolean(v.validator.slashed);
  const exit = v.validator.exit_epoch === FAR ? null : Number(v.validator.exit_epoch);
  const active = String(v.status).startsWith('active') && !slashed;
  const effGwei = Number(v.validator.effective_balance);
  const balGwei = Number(v.balance);
  const creds = String(v.validator.withdrawal_credentials ?? '');
  const credType = creds.slice(0, 4);
  const credAddr = creds.length === 66 && credType !== '0x00' ? `0x${creds.slice(26)}` : null;
  const wantsGwei = /\bgwei\b|effective balance/i.test(text);
  let lead = '';
  if (wantsGwei) {
    const asked = askedEpoch && stateUsed !== `epoch ${askedEpoch}`
      ? ` The beacon node no longer serves the state of epoch ${askedEpoch} (public nodes keep only recent states), so this is read from the latest finalized state. Effective balance only changes in whole 1 ETH steps, so it is unlikely to have differed a few days earlier.`
      : '';
    const claim = /\b32\s*ETH\b/i.test(text) && effGwei !== 32e9
      ? ` It does not hold 32 ETH: it holds ${eff} ETH effective${credType === '0x02' ? ' because its 0x02 compounding withdrawal credentials allow a balance above 32 ETH up to 2048 ETH' : ''}.`
      : '';
    const addr = credAddr && new RegExp(credAddr.slice(2), 'i').test(text) ? ` Its withdrawal address ${credAddr} matches the one given.` : '';
    lead = `The effective balance of validator ${v.index} is ${effGwei.toLocaleString('en-US')} gwei (${eff} ETH); its actual balance is ${balGwei.toLocaleString('en-US')} gwei.${claim}${addr}${asked} `;
  }
  res.json({
    status: 'ok',
    summary: `${lead}Ethereum validator ${v.index} is ${v.status}${slashed ? ' and has been SLASHED' : ' and has not been slashed'}, balance ${bal.toFixed(9)} ETH (effective ${eff} ETH), active since epoch ${v.validator.activation_epoch}${exit === null ? ', no exit scheduled' : `, exit epoch ${exit}`}.`,
    confidence: 0.9,
    canonical: `validator-performance:${v.index}`,
    validator_index: Number(v.index),
    pubkey: v.validator.pubkey,
    validator_status: v.status,
    active,
    slashed,
    balance_eth: Number(bal.toFixed(9)),
    effective_balance_eth: eff,
    effective_balance_gwei: effGwei,
    balance_gwei: balGwei,
    withdrawal_credentials_type: credType,
    state_used: stateUsed,
    activation_epoch: Number(v.validator.activation_epoch),
    exit_epoch: exit,
    source: 'Ethereum beacon node (publicnode)',
    checked_at: new Date().toISOString(),
  });
}

router.get('/', (req, res) => handle(req, res));
router.post('/', (req, res) => handle(req, res));
export default router;
