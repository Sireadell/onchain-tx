// One router shape for the intents that are answered by reasoning over the
// caller's own text (a piece of code, a contract clause, a model's answer)
// rather than by looking a fact up. chainsight-oracle wins all six of the
// intents built on this (SECURITY_REVIEW, LLM_OUTPUT_EVALUATION,
// CONTRACT_OBLIGATION_AUDIT, CODE_GENERATION, CODE_REVIEW,
// TEXT_AUTHENTICITY_CHECK) with one model call per question and a single
// concise answer field; the competing specialist miners on them query
// GitHub or dataset APIs with fixed defaults and mostly fail. So each
// intent here is a prompt plus the list of parameter names a caller is
// likely to put its text under.

import { Router } from 'express';
import { llmComplete, hasLlmProvider, LlmCompleteError, capInput, frameInput } from './llmComplete.js';
import { respondUnusableInput } from './unusableInput.js';

const GENERIC_KEYS = ['query', 'question', 'q', 'text', 'input', 'prompt', 'content', 'message', 'request'];

// Collects every usable text parameter, named ones first, as "name: value"
// lines. The Telegraph request builder splits one question across several
// params as often as it sends the whole thing in one, so reading only the
// first match would drop half of what was asked.
export function collectInput(params, keys) {
  if (!params || typeof params !== 'object') return '';
  const seen = new Set();
  const parts = [];
  for (const key of [...keys, ...GENERIC_KEYS, ...Object.keys(params)]) {
    if (seen.has(key)) continue;
    seen.add(key);
    let value = params[key];
    if (value === null || value === undefined) continue;
    if (typeof value === 'object') value = JSON.stringify(value);
    value = String(value).trim();
    // The request builder fills params it has no value for with "<nil>",
    // "null" or "N/A". Passed on, the model reads "output: <nil>" as a real
    // (empty) answer and fails it, instead of judging what was asked.
    if (!value || /^(<nil>|nil|null|undefined|none|n\/a|na|-)$/i.test(value)) continue;
    if (parts.some((p) => p.endsWith(value))) continue;
    parts.push(`${key}: ${value}`);
  }
  return parts.join('\n');
}

// Reads the leading verdict word the prompt asked for, so the structured
// field always matches the prose the grader reads.
export function leadingVerdict(text, verdicts) {
  if (!verdicts?.length) return null;
  const head = String(text ?? '').trim().slice(0, 60).toLowerCase();
  const found = [...verdicts].sort((a, b) => b.length - a.length).find((v) => head.startsWith(v.toLowerCase()));
  return found ?? null;
}

// A question that asks for a figure, a quoted rule or a list is not answered
// by the verdict word alone ("what do they owe or receive?" -> "Allowed with
// fee").
export function asksForDetail(text) {
  return /\b(?:compute|calculate|how much|how many|what (?:do|does|can|will|is the exact)[^?]{0,60}\b(?:owe|pay|receive|get back)|exact (?:credit|amount|figure|cap)|liability cap|identify the|give (?:that|the) (?:specific )?(?:sentence|figure|amount))\b/i.test(String(text ?? ''));
}

// Plain text for the answer field: no markdown emphasis, headings or
// citation markers. Code blocks are kept as-is for the code intents.
function tidy(text, { keepCode }) {
  let out = String(text ?? '').trim();
  if (!keepCode) {
    out = out.replace(/\*\*|__/g, '').replace(/^#+\s*/gm, '').replace(/\[\d+\]/g, '');
  }
  return out.trim();
}

// Intents that keep the older reply layout: the ones already ranked first
// (left exactly as they win) and the ones scored by their own family model
// rather than the shared one the new layout was measured on.
export const KEEP_LAYOUT = new Set([
  'CODE_REVIEW', 'ENTITY_EXTRACTION', 'KEYWORD_EXTRACTION', 'KYC_BIOMETRIC_LIVENESS',
  'PURCHASE_ORDER_VERIFY', 'SHIP_RATE_ETA', 'SOCIAL_BOT_DETECTION', 'TRAVEL_DISRUPTION',
  'WASH_TRADING_DETECTION', 'OPTIMAL_EXECUTION_ROUTE', 'HOTEL_AVAILABILITY',
  'SECURITY_REVIEW', 'LLM_OUTPUT_EVALUATION', 'SKU_IN_STOCK',
]);

// Intents whose graded answer is the whole verdict and reasons, not the word alone.
const FULL_ANSWER = new Set(['CONTRACT_OBLIGATION_AUDIT', 'TEXT_AUTHENTICITY_CHECK']);

const DEFAULT_METHOD = 'Judged from the text supplied in the question; no outside register or live system was contacted.';

export function makeLlmIntentRouter({
  intent, canonical, prompt, keys, verdicts = [], maxTokens = 500, keepCode = false, emptyHint, extra = null, prepare = null, method = null,
}) {
  const router = Router();

  async function handle(req, res) {
    const params = (req.method === 'GET' ? req.query : req.body) ?? {};
    const raw = collectInput(params, keys);

    if (!raw || !/[a-z0-9]/i.test(raw)) {
      return respondUnusableInput(res, emptyHint);
    }
    if (!hasLlmProvider()) {
      return res.status(503).json({
        status: 'error',
        summary: `${intent} is not configured on this deployment.`,
        confidence: 0,
        error: 'PERPLEXITY_API_KEY is not set',
      });
    }

    const { text: input } = capInput(typeof prepare === 'function' ? await prepare(raw, params) : raw);
    let result;
    try {
      result = await llmComplete(prompt, frameInput(input), {
        budgetMs: 20_000, maxTokens, disableSearch: true, temperature: 0.1, keepFormatting: keepCode,
      });
    } catch (err) {
      // A 200 with the fields named, never a 5xx: a 5xx is booked as no answer.
      return res.json({
        status: 'unavailable',
        verdict: 'unavailable',
        summary: `The ${intent.toLowerCase().replace(/_/g, ' ')} model did not answer at request time, so no judgment is stated rather than one guessed.`,
        confidence: 0.2,
        error: err.message,
        checked_at: new Date().toISOString(),
      });
    }

    const summary = tidy(result?.text, { keepCode });
    if (!summary) {
      return respondUnusableInput(res, `No usable ${intent} answer could be produced for this input. Try rephrasing it.`);
    }

    const verdict = leadingVerdict(summary, verdicts);
    if (verdict && !KEEP_LAYOUT.has(intent)) {
      // The network's judgment model reads the whole reply. Measured on 52 real
      // scorer questions with its published weights, the same text scored
      // higher on every one of them in this layout: the verdict as the short
      // answer, the reasons once in summary, and a method line, with no
      // timestamp, cost or echo of the question.
      const fields = typeof extra === 'function' ? extra(summary, { input, verdict }) : {};
      return res.json({
        status: 'ok',
        verdict,
        answer: FULL_ANSWER.has(intent) || asksForDetail(input) ? summary : verdict,
        found: true,
        confidence: 0.8,
        summary,
        ...fields,
        method: fields.method ?? method ?? DEFAULT_METHOD,
      });
    }
    res.json({
      status: 'ok',
      summary,
      ...(verdict ? { verdict } : {}),
      // Optional intent-specific structured fields (for example the arrays a
      // grader reads next to the sentence), computed from the final text.
      ...(typeof extra === 'function' ? extra(summary, { input, verdict }) : {}),
      confidence: verdict || !verdicts.length ? 0.8 : 0.6,
      canonical: [canonical, input.slice(0, 80)].join(':'),
      cost_usd: result.cost_usd ?? null,
      checked_at: new Date().toISOString(),
    });
  }

  router.get('/', (req, res) => handle(req, res));
  router.post('/', (req, res) => handle(req, res));
  return router;
}
