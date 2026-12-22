import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { asksAboutNow, searchWeb } from './webSearch.js';
import { resetSpendGuard } from './spendGuard.js';

const KEYS = ['PERPLEXITY_API_KEY', 'TAVILY_API_KEY', 'GROQ_API_KEY', 'GEMINI_API_KEY', 'NVIDIA_API_KEY', 'SERPER_API_KEY'];
const saved = {};
const realFetch = globalThis.fetch;

beforeEach(() => {
  resetSpendGuard();
  for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  process.env.SERPER_API_KEY = 'k';
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

const page = (link, snippet) => ({ title: 'Bank Rate', link, snippet });
const OLD = page('https://example.com/october', 'Bank Rate was held at 3.75% in October.');
const NEW = page('https://example.com/december', 'Bank Rate was set at 4% in December.');

// general: what the ordinary search returns; recent: the past-month search (null = it fails).
function stubSerper(general, recent) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('serper')) return new Response('{}', { status: 500 });
    const body = JSON.parse(init.body);
    calls.push(body);
    if (body.tbs) return recent ? new Response(JSON.stringify({ organic: recent }), { status: 200 }) : new Response('{}', { status: 500 });
    return new Response(JSON.stringify({ organic: general }), { status: 200 });
  };
  return calls;
}
const ask = (q) => searchWeb(q, { topic: 'general', maxResults: 5, budgetMs: 5000 });

test('only questions about the present count as asking about now', () => {
  const now = new Date('2026-12-23T00:00:00Z');
  assert.ok(asksAboutNow('What is the current Bank of England rate?', now));
  assert.ok(asksAboutNow('latest stable Node.js version in 2026', now));
  assert.ok(!asksAboutNow('What was the latest rate decision in 2022?', now));
  assert.ok(!asksAboutNow('Who wrote Things Fall Apart?', now));
});

test('pages from the past month come before older ones, without repeats', async () => {
  const calls = stubSerper([OLD, NEW], [NEW]);
  const out = await ask('What is the current Bank of England rate?');
  assert.deepEqual(out.results.map((r) => r.url), [NEW.link, OLD.link]);
  assert.equal(calls.length, 2);
});

test('a failed past-month search falls back to the ordinary pages', async () => {
  stubSerper([OLD], null);
  const out = await ask('What is the current Bank of England rate?');
  assert.deepEqual(out.results.map((r) => r.url), [OLD.link]);
});

test('a question about the past uses one search', async () => {
  const calls = stubSerper([OLD], [NEW]);
  await ask('Who wrote Things Fall Apart?');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tbs, undefined);
});
