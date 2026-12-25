import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createGaveUpReaderMiddleware, gaveUp } from './gaveUpReader.js';

async function ask(reply, { complete, path = '/air-quality', query = 'question=What+is+PM2.5', status = 200 }) {
  const app = express();
  app.use(createGaveUpReaderMiddleware({ complete }));
  app.get(path, (req, res) => res.status(status).json(reply));
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}?${query}`);
    return await res.json();
  } finally {
    server.close();
  }
}

const model = (sort, answer = 'PM2.5 particles are smaller than PM10.') => {
  const calls = [];
  const complete = async (system) => {
    calls.push(system);
    return { text: system.startsWith('Sort') ? sort : answer };
  };
  return { complete, calls };
};
const refusal = { status: 'ok', summary: 'Insufficient information to answer.' };

test('a given-up reply to a self-contained question is answered from the question', async () => {
  const { complete } = model('SELF');
  const body = await ask(refusal, { complete });
  assert.equal(body.answer, 'PM2.5 particles are smaller than PM10.');
  assert.equal(body.answered_from_question, true);
});

test('a reply that gave an answer is never touched and no model is called', async () => {
  const { complete, calls } = model('SELF');
  for (const reply of [{ status: 'ok', summary: 'Lagos is 31 C.' }, { status: 'ok', summary: 'No, it does not comply.' }]) {
    assert.deepEqual(await ask(reply, { complete }), reply);
  }
  assert.equal(calls.length, 0);
});

test('the route reply stands when the question needs a lookup, the model fails or also gives up', async () => {
  assert.deepEqual(await ask(refusal, { complete: model('LOOKUP').complete }), refusal);
  assert.deepEqual(await ask(refusal, { complete: async () => { throw new Error('down'); } }), refusal);
  assert.deepEqual(await ask(refusal, { complete: model('SELF', 'Unknown from what is given.').complete }), refusal);
});

test('skipped paths, extra fields, outages and error codes are left alone', async () => {
  const { complete, calls } = model('SELF');
  await ask(refusal, { complete, path: '/sanctions-screening' });
  await ask(refusal, { complete, query: 'question=hi&city=Lagos' });
  await ask({ status: 'error', summary: 'Unable to reach the feed.' }, { complete });
  await ask(refusal, { complete, status: 503 });
  assert.equal(calls.length, 0);
});

test('gaveUp reads statuses and opening words', () => {
  assert.ok(gaveUp({ status: 'invalid_input', summary: 'x' }));
  assert.ok(gaveUp({ status: 'ok', answer: 'Unverified: the lock cannot be confirmed.' }));
  assert.ok(!gaveUp({ status: 'ok', answer: 'High risk' }));
});

test('real findings and outages are not read as giving up', () => {
  for (const answer of ['No known vulnerabilities affect lodash 4.17.21.', 'No active storm alerts for Miami.', 'There is no DMARC record at example.com.', 'Not found. Package 9.9.9 is not a published release.', 'Cannot tell. 3 of 5 checks have not finished.', 'None of the threat lists could be reached.']) {
    assert.ok(!gaveUp({ status: 'ok', summary: answer }), answer);
  }
  assert.ok(!gaveUp({ status: 'unavailable', summary: 'Gas price is temporarily unavailable.' }));
  assert.ok(gaveUp({ status: 'ok', summary: 'No open ports are recorded for 192.0.2.101.' }));
});

test('a model that hangs does not hold the reply past the deadline', async () => {
  const app = express();
  app.use(createGaveUpReaderMiddleware({ complete: () => new Promise(() => {}), deadlineMs: 3_200 }));
  app.get('/air-quality', (req, res) => res.json(refusal));
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/air-quality?question=What+is+PM2.5`);
    assert.deepEqual(await res.json(), refusal);
  } finally {
    server.close();
  }
});

test('a refusal the fallback kept is not answered over', async () => {
  const { complete, calls } = model('SELF');
  const app = express();
  app.use(createGaveUpReaderMiddleware({ complete }));
  app.use((req, res, next) => { res.locals.fallbackDecided = true; next(); });
  app.get('/air-quality', (req, res) => res.json(refusal));
  const server = app.listen(0);
  try {
    await fetch(`http://127.0.0.1:${server.address().port}/air-quality?question=What+is+PM2.5`);
    assert.equal(calls.length, 0);
  } finally {
    server.close();
  }
});
