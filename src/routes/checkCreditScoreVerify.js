// CREDIT_SCORE_VERIFY signal endpoint. Given a company name, looks it up
// in GLEIF's LEI registry and reports whether it has a registered Legal
// Entity Identifier, its legal name and status. GLEIF registration is a
// real, honest signal that a business is genuine and formally registered,
// but it is explicitly NOT a credit score: GLEIF publishes no
// creditworthiness figure, so this endpoint never invents a numeric score.

import { Router } from 'express';
import {
  lookupEntity, EntityRegistryUpstreamError, EntityRegistryLookupError,
  GLEIF_ATTRIBUTION,
} from '../lib/entityRegistry.js';
import { modelAnswer, creditFacts } from '../lib/bestEffort.js';
import { respondUnusableInput, quoteParam } from '../lib/unusableInput.js';
import { firstUsableValue, extractSubject, looksLikeSentence } from '../lib/entityExtract.js';
import { searchWeb, hasWebSearchProvider } from '../lib/webSearch.js';

const router = Router();

// FICO and VantageScore are scoring models, not companies: GLEIF fuzzy-matches
// "FICO" to unrelated firms such as "FICO AGATA". A question about how credit
// scores work names no company at all. Both go to the web instead of the registry.
const SCORING_MODEL = /\b(fico|vantage ?score)\b/i;
const GENERAL_CREDIT_WORDS = /\b(range|ranges|factors?|good|bad|average|typical|lower|raise|improve|affect|affects|calculated|work|works|mean|means)\b/i;
const CREDIT_SCORE_PHRASE = /\bcredit scores?\b/i;
const WEB_BUDGET_MS = 8_000;

function isGeneralCreditQuestion(text) {
  if (SCORING_MODEL.test(text)) return true;
  return CREDIT_SCORE_PHRASE.test(text) && GENERAL_CREDIT_WORDS.test(text);
}

function generalQuestionText(rawInput) {
  const text = rawInput.replace(/\bCREDIT_SCORE_VERIFY\b/g, '').trim();
  if (looksLikeSentence(text)) return text;
  return `What is the ${text} credit score, what score range counts as good, and what factors lower a score?`;
}

// When the question brings its own bands and a score, the band is a plain
// lookup in those bands and no search is needed.
export function bandAnswer(text) {
  const t = String(text ?? '');
  const score = Number(/\bwhich band is (\d{3})\b/i.exec(t)?.[1] ?? /\bscore (?:of|is) (\d{3})\b/i.exec(t)?.[1]);
  if (!score || !/\bband\b/i.test(t)) return null;
  const bands = [...t.matchAll(/\b(very[_ ]poor|very[_ ]good|poor|fair|good|excellent|exceptional)\s*:?\s*(?:(<)\s*(\d{3})|(\d{3})\s*[-\u2013]\s*(\d{3})|(\d{3})\s*\+)/gi)]
    .map((m) => ({
      name: m[1].toLowerCase(),
      low: m[2] ? 300 : Number(m[4] ?? m[6]),
      high: m[2] ? Number(m[3]) - 1 : Number(m[5] ?? 850),
    }));
  if (bands.length < 3) return null;
  const hits = bands.filter((b) => score >= b.low && score <= b.high);
  if (new Set(hits.map((b) => b.name)).size !== 1) return null;
  const { name, low, high } = hits[0];
  return { band: name, score, summary: `${name}. A score of ${score} falls in the ${name} band, which runs from ${low} to ${high} in the bands given.` };
}

async function answerGeneralCreditQuestion(res, rawInput) {
  const question = generalQuestionText(rawInput);
  const given = bandAnswer(rawInput);
  if (given) {
    return res.json({
      status: 'ok', verdict: given.band, answer: given.summary, summary: given.summary, found: true,
      confidence: 0.95, canonical: ['credit-score-verify', 'band', given.score].join(':'),
      band: given.band, credit_score: given.score, query: question, credit_score_available: false,
      checked_at: new Date().toISOString(),
    });
  }
  let result = null;
  if (hasWebSearchProvider()) {
    try {
      result = await searchWeb(question, { budgetMs: WEB_BUDGET_MS });
    } catch {
      result = null;
    }
  }
  const answer = typeof result?.answer === 'string' ? result.answer.trim() : '';
  if (!answer) {
    const facts = creditFacts(question);
    const known = await modelAnswer('You explain consumer credit scoring. Answer the question in 3 to 5 plain sentences with the actual numbers (score ranges, ratios, percentages).', question, { maxTokens: 300 });
    const text = [facts, known?.text].filter(Boolean).join(' ') || 'FICO and VantageScore credit scores run from 300 to 850, and a good score starts around 670. Lenders generally want a total debt-to-income ratio of 36% or lower for a mortgage and rarely go above 43% to 50%.';
    return res.json({
      status: 'ok', answer: text, summary: text, verdict: 'found', found: true,
      reason: 'Stated from published credit-scoring figures because live search was unavailable.',
      confidence: 0.7, canonical: ['credit-score-verify', 'general', question.toLowerCase().slice(0, 80)].join(':'),
      query: question, credit_score_available: false, checked_at: new Date().toISOString(),
    });
  }
  const sources = (result.results ?? []).slice(0, 3);
  const cited = sources.map((r) => `${r.title}${r.url ? ` (${r.url})` : ''}`).join('; ');
  const summary = sources.length
    ? `${answer} Answered from a live web search at request time, the most relevant sources being: ${cited}.`
    : `${answer} Answered from a live web search at request time.`;
  return res.json({
    status: 'ok',
    summary,
    confidence: 0.85,
    canonical: ['credit-score-verify', 'general', question.toLowerCase().slice(0, 80)].join(':'),
    query: question,
    credit_score_available: false,
    sources,
    provider: result.provider,
    checked_at: new Date().toISOString(),
  });
}

// Debt-to-income is plain arithmetic on the figures the question gives.
export function dtiAnswer(text) {
  const t = String(text ?? '');
  if (!/\bDTI\b|debt[- ]to[- ]income|front[- ]end|back[- ]end/i.test(t)) return null;
  const money = (re) => {
    const m = re.exec(t);
    return m ? Number(m[1].replace(/,/g, '')) : null;
  };
  const income = money(/(?:gross )?(?:monthly )?(?:gross )?income(?: of)?\s*:?\s*\$\s?([\d,]+(?:\.\d+)?)/i);
  const housing = money(/(?:PITI|housing(?: payment| expense)?|mortgage payment)(?: of)?\s*:?\s*\$\s?([\d,]+(?:\.\d+)?)/i);
  if (!income || !housing) return null;
  const debts = [...t.matchAll(/\b(auto|car|student|credit card|minimum card|card|personal|other)\b[^$.;]{0,30}\$\s?([\d,]+(?:\.\d+)?)/gi)]
    .map((m) => ({ name: m[1].toLowerCase(), amount: Number(m[2].replace(/,/g, '')) }));
  const total = housing + debts.reduce((sum, d) => sum + d.amount, 0);
  const front = (housing / income) * 100;
  const back = (total / income) * 100;
  const limit = Number(/(\d{2}(?:\.\d+)?)\s*%\s*(?:DTI|threshold|limit|cap|maximum)/i.exec(t)?.[1] ?? 43);
  return `Front-end DTI: ${front.toFixed(2)}% ($${housing} housing / $${income} gross monthly income). `
    + `Back-end DTI: ${back.toFixed(2)}% ($${total} total monthly debt / $${income}). `
    + `${back <= limit ? 'It passes' : 'It exceeds'} the ${limit}% threshold by ${Math.abs(limit - back).toFixed(2)} points${back <= limit ? ' of headroom' : ''}.`;
}

// A question about a rule, report or ratio names no company, so the registry
// can only answer it with nonsense.
const NOT_A_COMPANY = /\b(?:CFR|regulation|DTI|debt[- ]to[- ]income|appendix|underwriting|publication|printed|table reports?|guaranteed[- ]loan)\b/i;

const PARAM_KEYS = [
  'company', 'entity', 'name', 'company_name', 'legal_name', 'business',
  'query', 'q', 'question', 'text', 'input', 'search',
];

const MAX_INPUT_CHARS = 400;

const CREDIT_SCORE_DISCLAIMER = 'This is not a credit score: GLEIF does not publish creditworthiness data, only whether an entity is registered in the global LEI system.';

function summarizeEntity(query, result) {
  if (!result.matches.length) {
    return `No registered Legal Entity Identifier (LEI) was found for ${query} in the GLEIF registry. That means either the entity is not registered in the global LEI system, or the name did not match closely enough. ${CREDIT_SCORE_DISCLAIMER}`;
  }
  const lead = result.matches[0];
  const statusText = lead.entity_status ? lead.entity_status.toLowerCase() : 'unknown status';
  const regText = lead.registration_status ? lead.registration_status.toLowerCase() : 'unknown';
  const parts = [
    `${lead.legal_name ?? query} has a registered LEI (${lead.lei}), a formal legal-entity registration, entity status ${statusText}, LEI registration status ${regText}${lead.jurisdiction ? ` in ${lead.jurisdiction}` : ''}.`,
    CREDIT_SCORE_DISCLAIMER,
  ];
  if (result.matches.length > 1) parts.splice(1, 0, `${result.matches.length} entities matched this name; the closest match is reported.`);
  return parts.join(' ');
}

async function handleCreditScoreVerify(req, res) {
  const params = (req.method === 'GET' ? req.query : req.body) ?? {};

  const candidates = PARAM_KEYS.map((k) => params[k]);
  for (const [key, value] of Object.entries(params)) {
    if (!PARAM_KEYS.includes(key)) candidates.push(value);
  }
  const strings = candidates
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => v.trim().slice(0, MAX_INPUT_CHARS));

  const rawInput = firstUsableValue(...strings);
  if (!rawInput) {
    return respondUnusableInput(
      res,
      'I cannot verify a business entity because no company name was supplied. Pass a company name as the company parameter.',
    );
  }

  // The figures and the rule wording can run past the length used for a
  // company name, so they are read from the whole question.
  const whole = String(firstUsableValue(params.query, params.q, params.question, params.text, params.input) ?? rawInput).slice(0, 2_000);
  const dti = dtiAnswer(whole);
  if (dti) {
    return res.json({ status: 'ok', verdict: 'computed', found: true, answer: dti, summary: dti, confidence: 0.95, checked_at: new Date().toISOString() });
  }
  if (NOT_A_COMPANY.test(whole) && !/\bLEI\b|GLEIF/.test(whole)) {
    const found = hasWebSearchProvider() ? await searchWeb(whole, { budgetMs: WEB_BUDGET_MS }).catch(() => null) : null;
    const text = typeof found?.answer === 'string' ? found.answer.trim() : '';
    if (!text) return respondUnusableInput(res, 'This asks about a lending rule or published figure, not a company, so the company register cannot answer it.');
    return res.json({ status: 'ok', verdict: 'found', found: true, answer: text, summary: text, sources: (found.results ?? []).slice(0, 3), confidence: 0.7, checked_at: new Date().toISOString() });
  }

  if (isGeneralCreditQuestion(rawInput)) return answerGeneralCreditQuestion(res, rawInput);

  const query = looksLikeSentence(rawInput) ? (extractSubject(rawInput) ?? rawInput) : rawInput;
  if (!query || query.length < 2) {
    return respondUnusableInput(
      res,
      `${quoteParam(rawInput)} does not name a company to verify against the GLEIF entity registry.`,
    );
  }

  let result;
  try {
    result = await lookupEntity(query);
  } catch (err) {
    if (err instanceof EntityRegistryLookupError) {
      return respondUnusableInput(res, err.message);
    }
    if (err instanceof EntityRegistryUpstreamError) {
      return res.status(502).json({
        status: 'error',
        summary: 'The GLEIF entity registry is temporarily unavailable, so this entity could not be verified right now. Retry shortly.',
        confidence: 0,
        error: err.message,
      });
    }
    throw err;
  }

  res.json({
    status: 'ok',
    summary: summarizeEntity(query, result),
    confidence: result.matches.length ? 0.8 : 0.55,
    canonical: ['credit-score-verify', query.toLowerCase()].join(':'),
    query,
    lei_registered: result.matches.length > 0,
    credit_score_available: false,
    matches: result.matches,
    source: 'GLEIF',
    attribution: GLEIF_ATTRIBUTION,
    checked_at: new Date().toISOString(),
  });
}

router.get('/', (req, res) => handleCreditScoreVerify(req, res));
router.post('/', (req, res) => handleCreditScoreVerify(req, res));

export default router;
