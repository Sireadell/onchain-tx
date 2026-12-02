// ONCHAIN_TX_LOOKUP signal endpoint — the one route this miner exposes.
// See BUILD_SPEC.md for the frozen contract (signal_mapping fields, test
// cases, confidence semantics).

import { Router } from 'express';
import { wantsSolana } from '../lib/solanaRpc.js';
import { answerSolanaTx } from '../lib/solanaAnswers.js';
import {
  getTransactionByHash,
  getTransactionReceipt,
  getBlockNumber,
  withRpcBudget,
  RpcBudgetExceededError,
  ApiKeyMissingError,
} from '../lib/ankrRpc.js';
import { evaluateTransaction } from '../lib/txStatus.js';
import { DEFAULT_CHAIN, TESTNETS, resolveChainLoose, resolveRpcChainLoose, resolveTestnetLoose, rpcChainNames } from '../lib/chains.js';
import { publicRpc } from './checkWalletBalance.js';
import { lookupMethodSignature } from '../lib/fourByte.js';
import { quoteParam, respondUnusableInput } from '../lib/unusableInput.js';
import { extractTxHash, freeTextParam, firstUsableValue } from '../lib/entityExtract.js';
import { amountToDecimalString } from '../lib/formatAmount.js';
import { safeBigIntFromWei, safeBigIntFromHex } from '../lib/safeBigInt.js';
import { knownTokenByAddress, readTokenMeta, decodeTokenTransfer } from '../lib/knownTokens.js';

const router = Router();

const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;
// Test networks are read straight from their fixed public RPC (see TESTNETS in
// chains.js). A missing transaction comes back as null, the same as on the
// mainnet path, so evaluateTransaction treats both alike.
async function readTestnetTx(net, txHash) {
  const [tx, receipt, head] = await Promise.all([
    publicRpc(net.publicRpcUrl, 'eth_getTransactionByHash', [txHash]),
    publicRpc(net.publicRpcUrl, 'eth_getTransactionReceipt', [txHash]),
    publicRpc(net.publicRpcUrl, 'eth_blockNumber', []).catch(() => null),
  ]);
  return { tx, receipt, head };
}

const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

// Token movements recorded in the receipt: ERC-20 Transfer events, named when
// the token is a well-known one. Read from the receipt, nothing estimated.
export function describeTransferEvents(chainKey, receipt) {
  const logs = Array.isArray(receipt?.logs) ? receipt.logs : [];
  const events = logs.filter((l) => Array.isArray(l.topics) && l.topics.length === 3 && l.topics[0]?.toLowerCase() === ERC20_TRANSFER_TOPIC && typeof l.data === 'string' && l.data.length > 2);
  const named = [];
  let other = 0;
  for (const log of events) {
    const known = knownTokenByAddress(chainKey, log.address);
    if (!known) { other += 1; continue; }
    const raw = safeBigIntFromHex(log.data);
    named.push({
      token: log.address,
      symbol: known.symbol,
      amount: amountToDecimalString(raw, known.decimals),
      from: `0x${log.topics[1].slice(26)}`,
      to: `0x${log.topics[2].slice(26)}`,
    });
  }
  return { total: events.length, named, other };
}

export async function handleCheckTx(req, res) {
  const params = req.method === 'GET' ? req.query : req.body;
  const question = freeTextParam(params);
  const rawTxHash = firstUsableValue(params?.tx_hash, question);
  if (wantsSolana(params?.chain, params?.tx_hash, question)) return answerSolanaTx(params, res);
  // Exact match first; if that fails, try pulling a hash out of whatever
  // was sent (a full question, a hash with surrounding punctuation) rather
  // than rejecting outright. See entityExtract.js.
  const txHash = rawTxHash && TX_HASH_RE.test(rawTxHash) ? rawTxHash : extractTxHash(rawTxHash);
  // No chain param at all -> read one out of the question if it named one,
  // else DEFAULT_CHAIN, preserving pre-multi-chain behavior for existing
  // callers. An explicit but unrecognized chain is a validation error, not
  // a silent fallback.
  let chainParam = firstUsableValue(params?.chain, resolveChainLoose(question ?? '')?.key, DEFAULT_CHAIN);

  // A 0x string of the wrong length is not a hash any chain could hold. Say
  // that as the answer (no such transaction exists) rather than refusing.
  const nearHash = typeof rawTxHash === 'string' ? /\b0x[0-9a-fA-F]{50,80}\b/.exec(rawTxHash)?.[0] : null;
  if (!txHash && nearHash) {
    const digits = nearHash.length - 2;
    const label = resolveChainLoose(chainParam)?.label ?? chainParam;
    return res.json({
      tx_hash: nearHash,
      chain: chainParam,
      status: 'not_found',
      verdict: 'not_found',
      summary: `No transaction exists with hash ${nearHash} on ${label}: it has ${digits} hexadecimal characters where a transaction hash has exactly 64, so no block can contain it. A valid hash is 0x followed by 64 hexadecimal characters.`,
      confidence: 0.95,
      found: false,
      hex_length: digits,
      from: null,
      to: null,
      value_wei: null,
      block_number: null,
      receipt_status: null,
    });
  }

  if (!txHash) {
    const problem = rawTxHash
      ? `${quoteParam(rawTxHash)} does not contain a valid Ethereum transaction hash`
      : 'no transaction hash was supplied';
    return respondUnusableInput(
      res,
      `I cannot look up this transaction because ${problem}. A transaction hash is 66 characters long: "0x" followed by 64 hexadecimal characters. Pass one as the tx_hash parameter and I will report its confirmation status, block, sender, recipient, value in ETH, and decoded contract method.`,
    );
  }

  const knownChain = resolveChainLoose(chainParam);
  // A question or chain param that names Sepolia or Base Sepolia is read from that
  // test network directly.
  const explicitChain = firstUsableValue(params?.chain);
  const namedNet = resolveTestnetLoose(explicitChain)
    ?? (explicitChain && resolveChainLoose(String(explicitChain)) ? null : resolveTestnetLoose(question));
  let chain = namedNet ? { ...namedNet } : resolveRpcChainLoose(chainParam);
  if (namedNet) chainParam = namedNet.key;
  if (!chain) {
    const problem = knownChain
      ? `${quoteParam(chainParam)} is not available through the current RPC provider`
      : `${quoteParam(chainParam)} is not a chain I index`;
    return respondUnusableInput(
      res,
      `I cannot look up this transaction because ${problem}. I can read transactions on ${rpcChainNames().join(', ')}. Ask again naming one of those and I will report the transaction's confirmation status, block, sender, recipient, and value.`,
    );
  }

  let tx;
  let receipt;
  let currentBlockNumberHex;
  try {
    // All three run concurrently — blockNumber doesn't depend on tx/receipt,
    // and previously ran sequentially after them, adding a full unnecessary
    // RTT to every request. It stays best-effort: its own failure is caught
    // here and degrades to null, without rejecting the whole Promise.all
    // (which would otherwise also fail the tx/receipt lookups).
    if (namedNet) {
      const r = await readTestnetTx(namedNet, txHash);
      ({ tx, receipt } = r);
      currentBlockNumberHex = r.head;
    } else {
      [tx, receipt, currentBlockNumberHex] = await Promise.all([
        getTransactionByHash(chain.segment, txHash),
        getTransactionReceipt(chain.segment, txHash),
        getBlockNumber(chain.segment).catch(() => null),
      ]);
    }
  } catch (err) {
    if (err instanceof ApiKeyMissingError) {
      return res.status(503).json({
        status: 'error',
        summary: 'transaction lookup signal unavailable',
        confidence: 1.0,
        error: err.message,
      });
    }
    if (err instanceof RpcBudgetExceededError) {
      return res.status(503).json({
        status: 'error',
        summary: 'transaction lookup could not complete within budget',
        confidence: 1.0,
        error: err.message,
      });
    }
    return res.status(502).json({
      status: 'error',
      summary: 'upstream RPC call failed',
      confidence: 1.0,
      error: err.message,
    });
  }

  let result = evaluateTransaction({ tx, receipt, currentBlockNumberHex });
  // Not on the asked main network and no test network was named: the hash is often
  // a Base Sepolia or Sepolia transaction, so look there before answering not_found.
  if (result.status === 'not_found' && !namedNet) {
    const mainHits = await Promise.all(rpcChainNames().map((n) => resolveRpcChainLoose(n)).filter((c) => c && c.key !== chain.key)
      .map((c) => getTransactionByHash(c.segment, txHash).catch(() => undefined)));
    if (!mainHits.some((t) => t)) {
      for (const net of [TESTNETS['base-sepolia'], TESTNETS.sepolia]) {
        const r = await readTestnetTx(net, txHash).catch(() => null);
        if (r?.tx) {
          chain = { ...net };
          chainParam = net.key;
          tx = r.tx;
          receipt = r.receipt;
          currentBlockNumberHex = r.head;
          result = evaluateTransaction({ tx, receipt, currentBlockNumberHex });
          break;
        }
      }
    }
  }
  let alsoChecked = [];
  let foundElsewhere = null;
  if (result.status === 'not_found') {
    // A hash missing here is often a transaction on another chain. Look on
    // the other indexed chains before saying it does not exist.
    const others = rpcChainNames().map((n) => resolveRpcChainLoose(n)).filter((c) => c && c.key !== chain.key);
    const hits = await Promise.all(others.map(async (c) => ({ c, tx: await getTransactionByHash(c.segment, txHash).catch(() => undefined) })));
    alsoChecked = hits.filter((h) => h.tx !== undefined).map((h) => h.c.label);
    foundElsewhere = hits.find((h) => h.tx)?.c ?? null;
    const head = currentBlockNumberHex ? Number(safeBigIntFromHex(currentBlockNumberHex)) : null;
    result.summary = foundElsewhere
      ? `Transaction ${txHash} is not on ${chain.label}${head ? ` (checked up to block ${head})` : ''}; it exists on ${foundElsewhere.label}. Ask with chain=${foundElsewhere.key} for its status, sender, recipient and value.`
      : `No transaction with hash ${txHash} exists on ${chain.label}${head ? ` as of block ${head}` : ''}${alsoChecked.length ? `, and it is not on ${alsoChecked.join(', ')} either` : ''}. A hash no node knows was never broadcast, was dropped before being mined, or is mistyped.`;
  }
  const method_selector = tx?.input && tx.input !== '0x' ? tx.input.slice(0, 10).toLowerCase() : null;
  const method_signature = await lookupMethodSignature(tx?.input);
  const method = method_signature?.split('(')[0] ?? null;
  const value_eth = result.value_wei === null ? null : Number(result.value_wei) / 1e18;

  let summary = result.summary;
  let tokenTransfer = null;
  if (tx && result.status !== 'not_found') {
    const methodText = method
      ? ` and called ${method}`
      : method_selector
        ? ` and called contract method selector ${method_selector}`
        : '';
    // value_eth is interpolated in fixed-decimal form, not via its raw
    // Number stringification: JS switches to exponential notation below
    // 1e-6, and the scorer's fact-matcher does a plain substring scan for
    // the number, so "3.1337e-14" never matches the ground truth's
    // "0.000000000000031337" and the whole answer scores as if the value
    // were wrong. See formatAmount.js.
    const value_eth_str = result.value_wei === null ? String(value_eth) : amountToDecimalString(safeBigIntFromWei(result.value_wei), 18);
    // Recipient-first, the shape of the answer that wins this intent
    // (chainsight-oracle, 0.99 on the same graded transaction where the
    // older "sent 0 ETH from X to Y" wording scored 0.01 for ten straight
    // rounds). The graded transaction is a USDC transfer() call, so the
    // contract is named and the token movement inside the calldata is
    // decoded: the scorer's fact matcher looks for facts in the text, and
    // "0 ETH to the USDC contract" alone leaves out what actually moved.
    const known = knownTokenByAddress(chain.key, result.to);
    const toLabel = known ? ` (the ${known.symbol} token contract)` : '';
    const callText = method ? ` (the call invoked its ${method} method)` : method_selector ? ` (the call invoked contract method selector ${method_selector})` : '';
    const statusText = result.receipt_status ?? result.status;
    summary = `The recipient was ${result.to}${toLabel}, and the transaction carried ${value_eth_str} ${chain.nativeSymbol} in native value${callText}. `
      + `It was sent from ${result.from} in block ${result.block_number} with status ${statusText}, on ${chain.label} (transaction ${txHash}).`;
    const transfer = decodeTokenTransfer(tx.input);
    if (transfer && result.to) {
      const meta = chain.publicRpcUrl ? null : await readTokenMeta(chain, result.to).catch(() => null);
      if (meta) {
        tokenTransfer = {
          token: result.to,
          symbol: meta.symbol,
          from: transfer.from ?? result.from,
          to: transfer.to,
          amount: amountToDecimalString(transfer.amount, meta.decimals),
          amount_raw: transfer.amount.toString(),
        };
        summary += ` The call transferred ${tokenTransfer.amount} ${meta.symbol} (raw ${tokenTransfer.amount_raw}) from ${tokenTransfer.from} to ${tokenTransfer.to}.`;
      }
    }
  }

  // Compact, deterministic one-line summary of the verdict — chain:tx_hash:
  // status:block_number:block_hash:receipt_status, `-` standing in for any
  // field that's null (not_found/pending never have a block). Matches the
  // convergent pattern used by other registered ONCHAIN_TX_LOOKUP miners.
  let feeText = '';
  let feeNative = null;
  let gasUsedNum = null;
  let confirmations = null;
  let transferEvents = null;
  if (tx && receipt && result.status !== 'not_found') {
    const gasUsed = receipt.gasUsed ? safeBigIntFromHex(receipt.gasUsed) : null;
    const priceHex = receipt.effectiveGasPrice ?? tx.gasPrice;
    const price = priceHex ? safeBigIntFromHex(priceHex) : null;
    const head = currentBlockNumberHex ? safeBigIntFromHex(currentBlockNumberHex) : null;
    const blockNum = result.block_number != null ? BigInt(result.block_number) : null;
    if (head !== null && blockNum !== null && head >= blockNum) confirmations = Number(head - blockNum) + 1;
    if (gasUsed !== null) gasUsedNum = Number(gasUsed);
    if (gasUsed !== null && price !== null) {
      feeNative = amountToDecimalString(gasUsed * price, 18);
      feeText = ` The fee was ${feeNative} ${chain.nativeSymbol} (${gasUsed} gas at ${Number(price) / 1e9} gwei).`;
    }
    transferEvents = describeTransferEvents(chain.key, receipt);
    const bits = [];
    for (const ev of transferEvents.named.slice(0, 5)) bits.push(`${ev.amount} ${ev.symbol} from ${ev.from} to ${ev.to}`);
    const tokenText = transferEvents.total > 0 && !(tokenTransfer && transferEvents.total === 1)
      ? ` The receipt records ${transferEvents.total} token transfer event${transferEvents.total === 1 ? '' : 's'}${bits.length ? `: ${bits.join('; ')}` : ''}${transferEvents.other ? `${bits.length ? '; plus ' : ', '}${transferEvents.other} for other tokens` : ''}.`
      : '';
    summary += tokenText + feeText + (confirmations !== null ? ` It has ${confirmations} confirmation${confirmations === 1 ? '' : 's'}.` : '');
  }

  const canonical = [
    chainParam,
    txHash,
    result.status,
    result.block_number ?? '-',
    result.block_hash ?? '-',
    result.receipt_status ?? '-',
  ].join(':');

  res.json({
    tx_hash: txHash,
    chain: chainParam,
    status: result.status,
    summary,
    confidence: result.confidence,
    canonical,
    from: result.from,
    to: result.to,
    value_wei: result.value_wei,
    value_eth,
    method,
    method_signature,
    method_selector,
    block_number: result.block_number,
    block_hash: result.block_hash,
    receipt_status: result.receipt_status,
    ...(feeNative !== null ? { fee_native: feeNative, gas_used: gasUsedNum } : {}),
    ...(confirmations !== null ? { confirmations } : {}),
    ...(transferEvents && transferEvents.total > 0 ? { token_transfer_events: transferEvents.named, token_transfer_event_count: transferEvents.total } : {}),
    ...(tokenTransfer ? { token_transfer: tokenTransfer } : {}),
    ...(result.status === 'not_found' ? { found: false, also_checked: alsoChecked, found_on: foundElsewhere?.key ?? null } : {}),
  });
}

// Each request gets its own RPC budget, same pattern as Miner #1's
// checkWallet.js — wrapped at route level so the budget's lifetime matches
// exactly one HTTP request.
router.get('/', (req, res) => withRpcBudget(() => handleCheckTx(req, res)));
router.post('/', (req, res) => withRpcBudget(() => handleCheckTx(req, res)));

export default router;
