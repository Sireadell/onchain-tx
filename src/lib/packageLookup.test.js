import test from 'node:test';
import assert from 'node:assert';
import { parseSoftwarePackage as parse, answerSoftwarePackage } from './packageLookup.js';

const reply = (status, body) => async () => ({ status, ok: status < 300, json: async () => body });

test('recognises software package questions', () => {
  for (const [q, registry, name] of [
    ['Package status check: current npm release of webpack.', 'npm', 'webpack'],
    ['What is the latest published version of the npm package moment?', 'npm', 'moment'],
    ['Latest version of @types/node on npm?', 'npm', '@types/node'],
    ['What is the newest release of requests on PyPI?', 'PyPI', 'requests'],
  ]) assert.deepStrictEqual(parse(q), { registry, name }, q);
});

test('leaves parcel questions alone', () => {
  for (const q of [
    'What is the latest scan on RR738731511JP and where is the parcel at the moment?',
    'What is the current status of my package 1Z999AA10123456784?',
    'DPD parcel: delivered to DPD Pickup shop. Collected?',
  ]) assert.strictEqual(parse(q), null, q);
});

test('answers from the registry and never invents a version', async () => {
  const q = 'current npm release of express';
  assert.match((await answerSoftwarePackage(q, reply(200, { version: '9.9.9' }))).answer, /express on npm is 9\.9\.9/);
  assert.strictEqual((await answerSoftwarePackage(q, reply(404, {}))).version, null);
  assert.match((await answerSoftwarePackage(q, reply(500, {}))).answer, /Could not verify/);
});
