import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteKey, keyReport, resetKeyHealth } from './keyHealth.js';

function withKeys(t, vars) {
  const before = { ...process.env };
  for (const n of Object.keys(process.env)) if (/^(?:NVIDIA|GEMINI|GROQ|TAVILY|SERPER)_API_KEY/.test(n)) delete process.env[n];
  Object.assign(process.env, vars);
  resetKeyHealth();
  t.after(() => { process.env = before; resetKeyHealth(); });
}

test('key health: quiet while every key answers, and one busy minute is not a warning', (t) => {
  withKeys(t, { NVIDIA_API_KEY: 'secret-one' });
  for (let i = 0; i < 20; i += 1) noteKey('NVIDIA_API_KEY', 'ok');
  for (let i = 0; i < 3; i += 1) noteKey('NVIDIA_API_KEY', 'limited');
  assert.equal(keyReport().status, 'ok');
});

test('key health: warns by name while other keys still work, and never shows a value', (t) => {
  withKeys(t, { TAVILY_API_KEY: 'secret-a,secret-b', GROQ_API_KEY: 'secret-g', GROQ_API_KEY_2: 'secret-h' });
  noteKey('TAVILY_API_KEY #1', 'dead');
  for (let i = 0; i < 8; i += 1) noteKey('GROQ_API_KEY_2', 'limited');
  const r = keyReport();
  assert.equal(r.status, 'warning');
  assert.match(r.warnings.join(' '), /TAVILY_API_KEY #1 has used up its allowance.*1 other key\(s\) still work/);
  assert.match(r.warnings.join(' '), /GROQ_API_KEY_2 keeps hitting its limit/);
  assert.doesNotMatch(JSON.stringify(r), /secret/);
});

test('key health: a key that answers again is cleared, and old trouble expires', (t) => {
  withKeys(t, { SERPER_API_KEY: 'x' });
  noteKey('SERPER_API_KEY', 'dead');
  assert.equal(keyReport().providers.serper.working, 0);
  noteKey('SERPER_API_KEY', 'ok');
  assert.equal(keyReport().status, 'ok');
  noteKey('SERPER_API_KEY', 'dead', Date.now() - 7 * 3_600_000);
  assert.equal(keyReport().status, 'ok');
});

test('key health: a busy Gemini minute is not a dead key, a spent day is', async (t) => {
  withKeys(t, { GEMINI_API_KEY: 'fake-gem' });
  const { geminiComplete, resetProviderState } = await import('./llmProviders.js');
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; resetProviderState(); });
  const reply = (quotaId) => async () => new Response(JSON.stringify({ error: { message: 'You exceeded your current quota', details: [{ violations: [{ quotaId }] }] } }), { status: 429 });
  globalThis.fetch = reply('GenerateRequestsPerMinutePerProjectPerModel-FreeTier');
  await geminiComplete('s', 'u', { budgetMs: 2000 }).catch(() => {});
  assert.notEqual(keyReport().providers.gemini.trouble[0]?.state, 'dead');
  resetProviderState();
  globalThis.fetch = reply('GenerateRequestsPerDayPerProjectPerModel-FreeTier');
  await geminiComplete('s', 'u', { budgetMs: 2000 }).catch(() => {});
  assert.equal(keyReport().providers.gemini.trouble[0]?.state, 'dead');
});

test('key health: a refused query does not mark Serper keys dead', async (t) => {
  withKeys(t, { SERPER_API_KEY: 'fake-1,fake-2' });
  for (const n of ['PERPLEXITY_API_KEY', 'TAVILY_API_KEY']) delete process.env[n];
  const { searchWeb } = await import('./webSearch.js');
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => new Response('{"message":"Query not allowed"}', { status: 400 });
  await searchWeb('odd query').catch(() => {});
  assert.equal(keyReport().providers.serper.working, 2);
});
