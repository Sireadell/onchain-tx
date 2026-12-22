import test from 'node:test';
import assert from 'node:assert/strict';
import { llmComplete } from './llmComplete.js';

function stubFetch(t, replies) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const who = ['groq', 'nvidia'].find((n) => String(url).includes(n)) ?? 'gemini';
    const text = replies[who];
    return new Response(JSON.stringify({
      choices: [{ message: { content: text } }],
      candidates: [{ content: { parts: [{ text }] } }],
    }), { status: 200 });
  };
  t.after(() => { globalThis.fetch = original; });
}

test('a short refusal from the first free model moves on to the next one', async (t) => {
  delete process.env.PERPLEXITY_API_KEY;
  process.env.GROQ_API_KEY = 'k';
  process.env.GEMINI_API_KEY = 'k';
  stubFetch(t, { gemini: 'I’m sorry, but I can’t answer that.', groq: 'Paris is the capital of France.' });
  const out = await llmComplete('s', 'unique refusal question one', { rejectRefusal: true });
  assert.equal(out.text, 'Paris is the capital of France.');
  assert.equal(out.provider, 'groq');
});

test('without the refusal check the first answer is returned as is', async (t) => {
  delete process.env.PERPLEXITY_API_KEY;
  process.env.GROQ_API_KEY = 'k';
  process.env.GEMINI_API_KEY = 'k';
  stubFetch(t, { gemini: 'I cannot help with that.', groq: 'Something else.' });
  const out = await llmComplete('s', 'unique refusal question two');
  assert.equal(out.provider, 'gemini');
});

test('NVIDIA is asked first and Groq last', async (t) => {
  delete process.env.PERPLEXITY_API_KEY;
  process.env.GROQ_API_KEY = 'k';
  process.env.GEMINI_API_KEY = 'k';
  process.env.NVIDIA_API_KEY = 'k';
  t.after(() => { delete process.env.NVIDIA_API_KEY; });
  const no = 'I’m sorry, but I can’t answer that.';
  stubFetch(t, { nvidia: 'From the first.', gemini: 'From the second.', groq: 'From the third.' });
  assert.equal((await llmComplete('s', 'order question one')).provider, 'nvidia');
  stubFetch(t, { nvidia: no, gemini: no, groq: 'From the third.' });
  assert.equal((await llmComplete('s', 'order question two', { rejectRefusal: true })).provider, 'groq');
});
