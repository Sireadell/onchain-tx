import test from 'node:test';
import assert from 'node:assert/strict';
import { conceptQuestion, createConceptQuestionMiddleware } from './conceptQuestion.js';

const general = [
  ['/embedding', "How does Matryoshka Representation Learning (MRL) allow reducing an embedding's dimension from 1024 to 256 without retraining?"],
  ['/embedding', 'In FAISS, what is the difference between IndexFlatIP / IndexFlatL2 and IndexHNSWFlat?'],
  ['/wallet-balance', "How do you check an address's native ETH balance versus an ERC-20 token balance via Ethereum JSON-RPC?"],
  ['/loan-interest-rate-quote', 'Compute the monthly payment formula for a fixed-rate amortizing mortgage of principal P, monthly rate r, and N months.'],
  ['/news-headlines', "A news API returns 30 headlines for 'AI regulation'; 18 are slight title variations of the exact same EU AI Act milestone. How should a well-engineered headline list present them?"],
];
const lookups = [
  ['/embedding', 'Generate an embedding for: how do vaccines work?'],
  ['/embedding', 'The quick brown fox'],
  ['/tts', 'Convert this to speech: "How do I get to the station?"'],
  ['/wallet-balance', 'How do I see the balance of 0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045?'],
  ['/wallet-balance', 'How much ETH does vitalik.eth hold?'],
  ['/loan-interest-rate-quote', 'How is the payment calculated on a $300,000 mortgage at 6.5%?'],
  ['/loan-interest-rate-quote', 'What is the current 30-year mortgage rate?'],
  ['/news-headlines', 'How does the Fed decision affect markets?'],
  ['/news-search', 'Latest news on AI regulation'],
  ['/gas-price', 'How does EIP-1559 work?'],
];

test('general questions are recognised on the listed lookups', () => {
  for (const [path, question] of general) assert.equal(conceptQuestion(path, { question }), question, question);
});

test('real lookups are left to their route', () => {
  for (const [path, question] of lookups) assert.equal(conceptQuestion(path, { question }), null, question);
  assert.equal(conceptQuestion('/embedding', { question: general[1][1], text: 'embed me' }), null);
});

function run(complete, question = general[1][1]) {
  return new Promise((resolve) => {
    const res = { json: (body) => resolve({ body }) };
    createConceptQuestionMiddleware({ complete })({ path: '/embedding', method: 'GET', query: { question } }, res, () => resolve({ next: true }));
  });
}

test('answers a general question in the usual shape', async () => {
  const { body } = await run(async () => ({ text: 'Flat is exact, HNSW is approximate.' }));
  assert.equal(body.status, 'ok');
  assert.equal(body.summary, 'Flat is exact, HNSW is approximate.');
  assert.equal(typeof body.confidence, 'number');
});

test('falls through to the route when the answer fails or is empty', async () => {
  assert.deepEqual(await run(async () => { throw new Error('down'); }), { next: true });
  assert.deepEqual(await run(async () => ({ text: ' ' })), { next: true });
});
