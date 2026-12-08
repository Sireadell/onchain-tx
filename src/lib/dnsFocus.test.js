import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectFocus, focusedAnswer, nxdomainAnswer, txtText } from './dnsFocus.js';

// Google Public DNS JSON answers for the live scorer questions (2026-12-06..08).
const ZONES = {
  '_dmarc.yahoo.com/TXT': { Status: 0, Answer: [{ name: '_dmarc.yahoo.com.', type: 16, TTL: 876, data: '"v=DMARC1; p=reject; pct=100; rua=mailto:d@rua.agari.com; ruf=mailto:d@ruf.agari.com;"' }] },
  'amd.com/TXT': { Status: 0, Answer: [
    { name: 'amd.com.', type: 16, TTL: 3600, data: '"google-site-verification=abc"' },
    { name: 'amd.com.', type: 16, TTL: 3600, data: '"v=spf1 include:oktamail.amd.com " "include:_spf.salesforce.com ~all"' },
  ] },
  'heroku.com/MX': { Status: 0, Answer: [
    { name: 'heroku.com.', type: 15, TTL: 450, data: '10 alt1.smtp.google.com.' },
    { name: 'heroku.com.', type: 15, TTL: 450, data: '1 smtp.google.com.' },
  ] },
  'postgresql.org/A': { Status: 0, Answer: [{ name: 'postgresql.org.', type: 1, TTL: 1212, data: '217.196.149.50' }] },
  'nodmarc.example.org/TXT': { Status: 0 },
  '_dmarc.nodmarc.example.org/TXT': { Status: 3 },
};

function stubDoh(t) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    if (u.hostname === 'dns.google') {
      const body = ZONES[`${u.searchParams.get('name')}/${u.searchParams.get('type')}`] ?? { Status: 0 };
      return new Response(JSON.stringify(body), { status: 200 });
    }
    return original(url, init);
  };
  t.after(() => { globalThis.fetch = original; });
}

test('detectFocus reads what the question asks about', () => {
  assert.equal(detectFocus('Quote the DMARC record of yahoo.com').kind, 'DMARC');
  assert.equal(detectFocus('Quote the SPF TXT record of amd.com').kind, 'SPF');
  assert.deepEqual(detectFocus('Look up the MX records of heroku.com').types, ['MX']);
  assert.deepEqual(detectFocus('What are the current records for postgresql.org A current at 2026-11-25').types, ['A']);
  assert.equal(detectFocus('Check DNS records for github.com'), null);
});

test('DMARC answer quotes the record and says where aggregate reports go', async (t) => {
  stubDoh(t);
  const a = await focusedAnswer('yahoo.com', 'Quote the DMARC record of yahoo.com and say where aggregate reports go');
  assert.match(a.summary, /"v=DMARC1; p=reject; pct=100; rua=mailto:d@rua\.agari\.com; ruf=mailto:d@ruf\.agari\.com;"/);
  assert.match(a.summary, /Aggregate \(rua\) reports go to mailto:d@rua\.agari\.com/);
  assert.match(a.summary, /TTL 876 seconds/);
});

test('missing DMARC record is stated, not guessed', async (t) => {
  stubDoh(t);
  const a = await focusedAnswer('nodmarc.example.org', 'DMARC record of nodmarc.example.org?');
  assert.equal(a.found, false);
  assert.match(a.summary, /publishes no DMARC record/);
});

test('SPF answer joins split strings, explains the all qualifier and gives the TTL', async (t) => {
  stubDoh(t);
  const a = await focusedAnswer('amd.com', 'Quote the SPF TXT record of amd.com and explain the qualifier on all. Include the TTL.');
  assert.match(a.summary, /"v=spf1 include:oktamail\.amd\.com include:_spf\.salesforce\.com ~all"/);
  assert.match(a.summary, /SoftFail/);
  assert.match(a.summary, /TTL 3600 seconds/);
  assert.equal(a.spf.all_qualifier, '~');
});

test('MX answer lists hosts in priority order', async (t) => {
  stubDoh(t);
  const a = await focusedAnswer('heroku.com', 'Look up the MX records of heroku.com and give them in priority order.');
  assert.match(a.summary, /1\. smtp\.google\.com \(priority 1\); 2\. alt1\.smtp\.google\.com \(priority 10\)/);
});

test('A answer gives the address and TTL', async (t) => {
  stubDoh(t);
  const a = await focusedAnswer('postgresql.org', 'What are the current records for postgresql.org A');
  assert.match(a.summary, /A: 217\.196\.149\.50 \(TTL 1212 seconds\)/);
});

test('a reserved .invalid name is answered as NXDOMAIN without a lookup', async () => {
  const a = await nxdomainAnswer('invalid-nonexistent-domain-998877.invalid');
  assert.equal(a.nxdomain, true);
  assert.match(a.summary, /NXDOMAIN/);
  assert.match(a.summary, /RFC 6761/);
});

test('txtText joins quoted chunks', () => {
  assert.equal(txtText('"v=spf1 a " "~all"'), 'v=spf1 a ~all');
});
