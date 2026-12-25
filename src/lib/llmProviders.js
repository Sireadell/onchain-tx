import { noteKey } from './keyHealth.js';
// Free-allowance language model providers: Groq and Google Gemini. Neither
// searches the web by itself here (Gemini can, when GEMINI_GROUNDING=1); they
// answer from the text the caller gives them. Both are used two ways: as the
// fallback for llmComplete.js when Perplexity is unavailable, and as voters in
// consensus.js.
//
// Model names change often, so both are env settings with a working default:
//   GROQ_MODEL    (default openai/gpt-oss-120b)
//   GEMINI_MODEL  (default gemini-3-flash-preview)
// When that main model is out of its free daily allowance, smaller models on the
// same key are tried in turn (groqModels / geminiModels below). A wrong model
// name shows up as a 404 whose reason is carried in the error.

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const geminiUrl = (model) => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

export class ProviderError extends Error {
  constructor(message, { status = null, provider = null } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.provider = provider;
  }
}

const groqModel = () => process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
const geminiModel = () => process.env.GEMINI_MODEL || 'gemini-3-flash-preview';

// Each model has its own free daily allowance, so when the main one is used up
// the smaller models on the same key still answer. They are tried in order.
export const groqModels = () => [...new Set([groqModel(), 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'])];
// Extra Groq accounts (GROQ_API_KEY_2, GROQ_API_KEY_3, ...) each have their
// own daily allowance. Each model is tried on every key in turn before the
// next smaller model, so the best model stays in use for as long as any key
// has room. Entries for key N carry an "@N" suffix, which also keeps their
// pauses apart from the other keys'.
// Gemini and NVIDIA take extra keys the same way (GEMINI_API_KEY_2,
// NVIDIA_API_KEY_2, ... up to 9).
const KEY_PREFIX = { groq: 'GROQ_API_KEY', gemini: 'GEMINI_API_KEY', nvidia: 'NVIDIA_API_KEY' };
const keyFor = (provider, n) => process.env[n === 1 ? KEY_PREFIX[provider] : `${KEY_PREFIX[provider]}_${n}`];
const keyNumbers = (provider) => [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((n) => keyFor(provider, n));
const slotName = (model, n) => (n === 1 ? model : `${model}@${n}`);
function splitSlot(slot) {
  const at = slot.match(/^(.*)@(\d)$/);
  return at ? [at[1], Number(at[2])] : [slot, 1];
}
export const groqSlots = () => {
  // One turn per question, so equal keys share the load instead of key 1 taking it all.
  const keys = rotatedKeys('groq');
  return groqModels().flatMap((m) => orderByRoom(keys.map((n) => slotName(m, n))));
};

// Gemini and NVIDIA do not report the room left, so their keys take turns:
// each question starts on the next key along.
const turns = new Map();
export const resetKeyTurns = () => turns.clear();
function rotatedKeys(provider) {
  const numbers = keyNumbers(provider);
  const turn = turns.get(provider) ?? 0;
  turns.set(provider, turn + 1);
  const start = numbers.length ? turn % numbers.length : 0;
  return [...numbers.slice(start), ...numbers.slice(0, start)];
}
function rotatedSlots(provider, models) {
  const numbers = rotatedKeys(provider);
  return models.flatMap((m) => numbers.map((n) => slotName(m, n)));
}
// For callers that talk to Gemini directly (pictures, speech, embeddings).
export const nextGeminiKey = () => keyFor('gemini', rotatedKeys('gemini')[0] ?? 1);

// Per-minute room left on each key and model, read from Groq's own
// x-ratelimit headers after every call. A burst of questions used to go to
// key 1 first, fill its minute, and only then spill over; now each question
// goes to the key with the most room, so a burst spreads over every key, and
// a key known to be too full for the question is skipped without a wasted call.
const room = new Map(); // slot -> { tokens, resetAt }
export function parseDurationMs(text) {
  const m = /^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)(ms|s))?$/.exec(String(text ?? '').trim());
  if (!m || !(m[1] || m[2] || m[3])) return null;
  const ms = Number(m[1] ?? 0) * 3_600_000 + Number(m[2] ?? 0) * 60_000 + (m[3] ? Number(m[3]) * (m[4] === 'ms' ? 1 : 1_000) : 0);
  return Number.isFinite(ms) ? ms : null;
}
function noteRoom(slot, headers) {
  const tokens = Number(headers.get('x-ratelimit-remaining-tokens'));
  const reset = parseDurationMs(headers.get('x-ratelimit-reset-tokens'));
  if (Number.isFinite(tokens) && headers.get('x-ratelimit-remaining-tokens') !== null) room.set(slot, { tokens, resetAt: Date.now() + (reset ?? 60_000) });
}
const roomFor = (slot) => {
  const r = room.get(slot);
  if (!r || Date.now() >= r.resetAt) return Infinity;
  return r.tokens;
};
function orderByRoom(slots) {
  return slots.map((slot, i) => ({ slot, i, left: roomFor(slot) })).sort((a, b) => (b.left - a.left) || (a.i - b.i)).map((x) => x.slot);
}
// Rough token count for a request: about 3.5 characters a token in, plus part
// of the reply allowance (most replies use well under the cap).
const estimateTokens = (system, user, maxTokens) => Math.ceil((String(system).length + String(user).length) / 3.5 + maxTokens * 0.6);
export const geminiModels = () => [...new Set([geminiModel(), 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemma-4-31b-it'])];
export const hasGroq = () => keyNumbers('groq').length > 0;
export const hasGemini = () => keyNumbers('gemini').length > 0;

// A provider that refuses our key or has no credit will refuse the next
// request too, so it is skipped for a while instead of costing a round trip
// on every question.
const disabledUntil = new Map();
// Route tests stub providers with deliberate refusals, so under `node --test`
// nothing is paused unless a test sets LLM_GUARD_FORCE.
const pausingOff = () => Boolean(process.env.NODE_TEST_CONTEXT) && !process.env.LLM_GUARD_FORCE;
export function providerDisabled(name) {
  if (pausingOff()) return false;
  const until = disabledUntil.get(name);
  if (!until) return false;
  if (Date.now() >= until) { disabledUntil.delete(name); return false; }
  return true;
}
export function disableProvider(name, ms = 6 * 3_600_000) {
  if (pausingOff()) return;
  disabledUntil.set(name, Date.now() + ms);
}
export function resetProviderState() {
  disabledUntil.clear();
  modelPausedUntil.clear();
  room.clear();
  turns.clear();
}

// One model out of allowance (or missing) pauses only that model, so the next
// model in the list is used straight away on the following requests too.
const modelPausedUntil = new Map();
const modelPaused = (provider, model) => {
  if (pausingOff()) return false;
  const key = `${provider}/${model}`;
  const until = modelPausedUntil.get(key);
  if (!until) return false;
  if (Date.now() >= until) { modelPausedUntil.delete(key); return false; }
  return true;
};
const pauseModel = (provider, model, ms) => {
  if (!pausingOff()) modelPausedUntil.set(`${provider}/${model}`, Date.now() + ms);
};

// Runs `attempt(model, budgetMs)` down the model list. A 429 (allowance used),
// a 404 (model gone) or a server error moves on to the next model; anything
// else (bad key, bad request) is the same for every model and is thrown.
// "Please try again in 5.9s" / "in 450ms" from a per-minute limit, in ms.
export function retryAfterMs(message) {
  const m = /try again in\s+(?:(\d+)m)?([\d.]+)(ms|s)\b/i.exec(String(message));
  if (!m) return null;
  const ms = (Number(m[1] ?? 0) * 60_000) + Number(m[2]) * (m[3].toLowerCase() === 'ms' ? 1 : 1_000);
  return Number.isFinite(ms) ? Math.ceil(ms) : null;
}

// The soonest moment one of these models comes off a short pause, or null.
function soonestResume(provider, models) {
  let soonest = null;
  for (const model of models) {
    const until = modelPausedUntil.get(`${provider}/${model}`);
    if (until && (soonest === null || until < soonest)) soonest = until;
  }
  return soonest;
}

async function tryModels(provider, models, budgetMs, attempt) {
  const deadline = Date.now() + budgetMs;
  const reasons = [];
  let last = null;
  // A burst of questions can put every key and model on a per-minute pause of a
  // few seconds at once (logged 2026-11-20 with three Groq keys, all with daily
  // room left). Waiting out the shortest pause answers the question; giving up
  // books a zero. A second pass runs only when that wait fits the budget.
  // A key the provider refuses is set aside with all its models. The other keys carry on.
  const refused = new Set();
  const keysInUse = new Set(models.map((m) => splitSlot(m)[1]));
  for (let pass = 0; pass < 2; pass += 1) {
    for (const model of models) {
      const keyNumber = splitSlot(model)[1];
      if (refused.has(keyNumber) || modelPaused(provider, model)) continue;
      const left = deadline - Date.now();
      if (reasons.length && left < 1_500) break;
      try {
        return await attempt(model, Math.max(left, 1_500));
      } catch (err) {
        if (!(err instanceof ProviderError)) throw err;
        const status = err.status;
        // A daily/quota limit holds for a while; a per-minute limit clears in seconds.
        if (status === 429) {
          const daily = /per day|tpd|rpd|quota|exceeded/i.test(err.message);
          pauseModel(provider, model, daily ? 10 * 60_000 : Math.min(Math.max(retryAfterMs(err.message) ?? 3_000, 500), 60_000));
        } else if (status === 404) pauseModel(provider, model, 60 * 60_000);
        else if (status === 401 || status === 403) {
          refused.add(keyNumber);
          if (keysInUse.size === 1 && keyNumbers(provider).length <= 1) {
            disableProvider(provider);
            throw err;
          }
          for (const m of models) if (splitSlot(m)[1] === keyNumber) pauseModel(provider, m, 6 * 3_600_000);
        } else if (!(status >= 500) && status !== 400 && status !== null) throw err;
        reasons.push(`${model}: ${err.message}`);
        last = err;
      }
    }
    if (pass > 0 || pausingOff()) break;
    const resume = soonestResume(provider, models);
    if (resume === null || resume + 2_500 > deadline) break;
    await new Promise((r) => setTimeout(r, Math.max(resume - Date.now(), 0) + 50));
  }
  if (!last) throw new ProviderError(`every ${provider} model is paused until its allowance resets`, { status: 429, provider });
  throw new ProviderError(reasons.join(' | '), { status: last.status, provider });
}

// The variable name a key came from, for the key health report.
function keyName(provider, headers) {
  const sent = Object.values(headers ?? {}).join(' ');
  const n = keyNumbers(provider).find((i) => sent.includes(keyFor(provider, i)));
  return n ? (n === 1 ? KEY_PREFIX[provider] : `${KEY_PREFIX[provider]}_${n}`) : null;
}
function noteAnswer(provider, headers, status, why = '', details = '') {
  const name = keyName(provider, headers);
  if (!name) return;
  // Gemini words a busy minute and a spent day the same; only its quota id tells them apart.
  const spent = provider === 'gemini' ? /PerDay/i.test(details) : /per day|tpd|rpd|quota|credit/i.test(why);
  if (status === 401 || status === 403 || status === 402 || (status === 429 && spent) || (status === 400 && /api key/i.test(why))) noteKey(name, 'dead');
  else if (status === 429) noteKey(name, 'limited');
  else if (status < 400) noteKey(name, 'ok');
}

async function post(url, { headers, body, budgetMs, provider, keepOnNotFound = false, onHeaders = null }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    if (onHeaders) { try { onHeaders(res.headers); } catch { /* bookkeeping only */ } }
    if (!res.ok) {
      const errBody = await res.json().catch(() => null);
      const why = String(errBody?.error?.message ?? errBody?.message ?? '').slice(0, 160);
      noteAnswer(provider, headers, res.status, why, JSON.stringify(errBody?.error?.details ?? ''));
      // Refused keys (401, 403) are handled per key in tryModels.
      if (res.status === 404 && !keepOnNotFound) disableProvider(provider, 30 * 60_000);
      throw new ProviderError(`${provider} request failed with status ${res.status}${why ? `: ${why}` : ''}`, { status: res.status, provider });
    }
    noteAnswer(provider, headers, res.status);
    return await res.json();
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    if (err.name === 'AbortError') throw new ProviderError(`${provider} did not respond in time`, { provider });
    throw new ProviderError(`${provider}: ${err.message}`, { provider });
  } finally {
    clearTimeout(timer);
  }
}

export async function groqComplete(system, user, { maxTokens = 400, temperature = 0.1, budgetMs = 9_000, model = null } = {}) {
  if (!hasGroq()) throw new ProviderError('GROQ_API_KEY is not set', { provider: 'groq' });
  if (providerDisabled('groq')) throw new ProviderError('groq is paused after a refusal', { provider: 'groq' });
  const need = estimateTokens(system, user, maxTokens);
  const one = async (slot, ms) => {
    const [model, keyNumber] = splitSlot(slot);
    const apiKey = keyFor('groq', keyNumber);
    const r = room.get(slot);
    if (r && Date.now() < r.resetAt && r.tokens < need) {
      throw new ProviderError(`groq ${slot} has no room this minute. Please try again in ${Math.max(r.resetAt - Date.now(), 200)}ms`, { provider: 'groq', status: 429 });
    }
    const body = await post(GROQ_URL, {
      onHeaders: (h) => noteRoom(slot, h),
      provider: 'groq',
      budgetMs: ms,
      keepOnNotFound: true,
      headers: { Authorization: `Bearer ${apiKey}` },
      body: {
        model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        max_tokens: maxTokens,
        temperature,
        ...(/gpt-oss/i.test(model) ? { reasoning_effort: 'low' } : {}),
      },
    });
    const text = body?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new ProviderError(`groq ${model} returned no text`, { provider: 'groq', status: 502 });
    return { text: text.trim(), cost_usd: 0, provider: 'groq', model: slot };
  };
  return tryModels('groq', model ? [model] : groqSlots(), budgetMs, one);
}

// A spare for the moments when every Groq and Gemini allowance is used up.
const NVIDIA_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
// Checked 2026-12-22: these two answer in under a second. qwen/qwen4-35b-a3b, used
// before, stopped answering at all, so one model alone is never relied on.
const NVIDIA_MODELS = ['nvidia/nemotron-3-ultra-550b-a55b', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'];
const nvidiaModels = () => [...new Set([process.env.NVIDIA_MODEL, ...NVIDIA_MODELS].filter(Boolean))];
export const hasNvidia = () => keyNumbers('nvidia').length > 0;

export async function nvidiaComplete(system, user, { maxTokens = 400, temperature = 0.1, budgetMs = 9_000 } = {}) {
  if (!hasNvidia()) throw new ProviderError('NVIDIA_API_KEY is not set', { provider: 'nvidia' });
  if (providerDisabled('nvidia')) throw new ProviderError('nvidia is paused after a refusal', { provider: 'nvidia' });
  const slots = rotatedSlots('nvidia', nvidiaModels());
  return tryModels('nvidia', slots, budgetMs, async (slot, ms) => {
    const [model, keyNumber] = splitSlot(slot);
    // A stuck model must leave time for the next one.
    const share = slot === slots.at(-1) ? ms : Math.max(Math.round(ms * 0.55), 1_500);
    const body = await post(NVIDIA_URL, {
      provider: 'nvidia',
      budgetMs: share,
      keepOnNotFound: true,
      headers: { Authorization: `Bearer ${keyFor('nvidia', keyNumber)}` },
      body: {
        model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        max_tokens: maxTokens,
        temperature,
        chat_template_kwargs: { enable_thinking: false },
      },
    });
    const text = String(body?.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    if (!text) throw new ProviderError(`nvidia ${model} returned no text`, { provider: 'nvidia', status: 502 });
    return { text, cost_usd: 0, provider: 'nvidia', model };
  });
}

export async function geminiComplete(system, user, { maxTokens = 400, temperature = 0.1, budgetMs = 9_000, grounded = process.env.GEMINI_GROUNDING === '1', model = null } = {}) {
  if (!hasGemini()) throw new ProviderError('GEMINI_API_KEY is not set', { provider: 'gemini' });
  if (providerDisabled('gemini')) throw new ProviderError('gemini is paused after a refusal', { provider: 'gemini' });
  const one = async (slot, ms) => {
    const [name, keyNumber] = splitSlot(slot);
    // Gemma models take no system instruction, so it is placed ahead of the text.
    const gemma = /gemma/i.test(name);
    const body = await post(geminiUrl(name), {
      provider: 'gemini',
      budgetMs: ms,
      keepOnNotFound: true,
      headers: { 'x-goog-api-key': keyFor('gemini', keyNumber) },
      body: {
        ...(gemma ? {} : { systemInstruction: { parts: [{ text: system }] } }),
        contents: [{ role: 'user', parts: [{ text: gemma ? `${system}

${user}` : user }] }],
        generationConfig: {
          maxOutputTokens: maxTokens,
          temperature,
          // Flash models spend part of the token allowance on hidden thinking,
          // which can leave the visible answer cut off. (3.5 models reject the setting.)
          ...(/flash/i.test(name) && !/3\.5/.test(name) ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
        },
        ...(grounded && !gemma ? { tools: [{ google_search: {} }] } : {}),
      },
    });
    const text = (body?.candidates?.[0]?.content?.parts ?? []).filter((p) => !p?.thought).map((p) => p?.text ?? '').join('').trim();
    if (!text) throw new ProviderError(`gemini ${name} returned no text`, { provider: 'gemini', status: 502 });
    return { text, cost_usd: 0, provider: 'gemini', model: name };
  };
  return tryModels('gemini', rotatedSlots('gemini', model ? [model] : geminiModels()), budgetMs, one);
}
