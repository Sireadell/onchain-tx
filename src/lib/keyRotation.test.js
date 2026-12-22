import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { groqComplete, geminiComplete, resetProviderState } from './llmProviders.js';
import { writeAnswer } from './webSearch.js';
import { createRefusalFallbackMiddleware, isOutageReply, resetRescueCap } from './refusalFallback.js';

const saved = { ...process.env };
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  resetProviderState();
  resetRescueCap();
});

function onlyKeys(prefix, keys) {
  for (const k of Object.keys(process.env)) if (/^(GROQ|GEMINI|NVIDIA)_API_KEY/.test(k)) delete process.env[k];
  keys.forEach((key, i) => { process.env[i ? `${prefix}_API_KEY_${i + 1}` : `${prefix}_API_KEY`] = key; });
  resetProviderState();
}

function stub(refused = []) {
  const used = [];
  globalThis.fetch = async (url, init) => {
    const h = new Headers(init.headers);
    const key = h.get('x-goog-api-key') ?? String(h.get('authorization')).replace('Bearer ', '');
    used.push(key);
    if (refused.includes(key)) return new Response('{"error":{"message":"bad key"}}', { status: 401 });
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'fine' }, finish_reason: 'stop' }],
      candidates: [{ content: { parts: [{ text: 'fine' }] }, finishReason: 'STOP' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return used;
}

test('Groq requests take turns across every key', async () => {
  onlyKeys('GROQ', ['a', 'b', 'c']);
  const used = stub();
  for (let i = 0; i < 6; i++) await groqComplete('s', 'u', { budgetMs: 5000 });
  assert.deepEqual([...new Set(used)].sort(), ['a', 'b', 'c']);
});

test('Gemini requests take turns across every key', async () => {
  onlyKeys('GEMINI', ['g1', 'g2']);
  const used = stub();
  for (let i = 0; i < 4; i++) await geminiComplete('s', 'u', { budgetMs: 5000 });
  assert.deepEqual([...new Set(used)].sort(), ['g1', 'g2']);
});

test('one refused key does not stop the others', async () => {
  onlyKeys('GROQ', ['bad', 'good']);
  stub(['bad']);
  for (let i = 0; i < 4; i++) {
    const out = await groqComplete('s', 'u', { budgetMs: 5000 });
    assert.match(JSON.stringify(out), /fine/);
  }
});

test('search results are written up as an answer, and kept when no model can write', async () => {
  const outcome = { answer: 'The most relevant source found for x', composed: true, results: [{ title: 'T', snippet: 'Rain fell.' }] };
  const done = await writeAnswer('Did it rain?', outcome, Date.now() + 9000, async () => ({ text: 'Yes, it rained.' }), () => true);
  assert.equal(done.answer, 'Yes, it rained.');
  const failed = await writeAnswer('Did it rain?', outcome, Date.now() + 9000, async () => { throw new Error('down'); }, () => true);
  assert.equal(failed.answer, outcome.answer);
});

test('an outage reply is replaced with a real answer and a 200', async () => {
  const body = { status: 'error', error: 'AI service temporarily unavailable', summary: 'temporarily unavailable, retry shortly' };
  assert.equal(isOutageReply('/chat-complete', body), true);
  assert.equal(isOutageReply('/assess-wallet', body), false);
  const mw = createRefusalFallbackMiddleware({
    search: async () => ({ answer: 'from search', results: [] }),
    complete: async () => ({ text: 'Use a hash map to count each letter.' }),
    hasProvider: () => true, hasModel: () => true,
  });
  const res = { statusCode: 502, on() {}, once() {}, status(c) { this.statusCode = c; return this; } };
  const sent = new Promise((r) => { res.json = (b) => { r(b); return res; }; });
  mw({ path: '/chat-complete', method: 'GET', query: { question: 'Write a function that counts letters in a word' }, body: {}, headers: {}, get() {} }, res, () => {});
  res.json(body);
  const out = await sent;
  assert.match(out.summary, /hash map/);
  assert.equal(res.statusCode, 200);
  assert.equal(out.error, undefined);
});
