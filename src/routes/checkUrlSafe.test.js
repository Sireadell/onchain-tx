import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import urlSafeRouter from './checkUrlSafe.js';
import { resetFeedCacheForTests } from '../lib/urlThreatFeeds.js';

function startServer(t) {
  const app = express();
  app.use(express.json());
  app.use('/url-safe', urlSafeRouter);
  const server = app.listen(0);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

const json = (obj) => new Response(JSON.stringify(obj), { status: 200 });
const dnsA = (ip) => json({ Status: 0, Answer: [{ type: 1, data: ip }] });
const nx = () => json({ Status: 3 });

// Stub every outside call. `world` says how each source answers for the test.
function stubWorld(t, world = {}) {
  resetFeedCacheForTests();
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1')) return original(url, init);
    calls.push(u);
    if (u.startsWith('https://cloudflare-dns.com/')) return world.exists === false ? nx() : dnsA('93.184.216.34');
    if (u.startsWith('https://security.cloudflare-dns.com/')) return world.cloudflare ? dnsA('0.0.0.0') : (world.exists === false ? nx() : dnsA('93.184.216.34'));
    if (u.startsWith('https://dns.adguard-dns.com/')) return world.adguard ? dnsA('94.140.14.33') : (world.exists === false ? nx() : dnsA('93.184.216.34'));
    if (u.includes('openphish')) return new Response((world.openphish ?? []).join('\n'), { status: 200 });
    if (u.includes('hole.cert.pl')) return new Response((world.certpl ?? []).join('\n'), { status: 200 });
    if (u.includes('spamhaus.org/drop')) return new Response((world.drop ?? []).map((r) => JSON.stringify(r)).join('\n'), { status: 200 });
    return new Response('', { status: 404 });
  };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}

function withoutKeys(t) {
  const saved = {};
  for (const k of ['URLHAUS_AUTH_KEY', 'VIRUSTOTAL_API_KEY']) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  });
}

const ask = async (base, q) => (await fetch(`${base}/url-safe?query=${encodeURIComponent(q)}`)).json();

test('url-safe: missing URL answered with guidance, not a 400', async (t) => {
  const base = startServer(t);
  const res = await fetch(`${base}/url-safe`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'invalid_input');
});

test('url-safe: a real domain no list has is Safe and names every source checked', async (t) => {
  withoutKeys(t);
  stubWorld(t, {});
  const base = startServer(t);
  const body = await ask(base, 'Is amazon.com safe according to threat feeds?');
  assert.equal(body.verdict, 'Safe');
  assert.equal(body.detection_count, 0);
  assert.match(body.summary, /^Safe\. amazon\.com is not flagged by any of the 4 sources checked/);
  assert.match(body.summary, /CERT Polska Warning List/);
  assert.doesNotMatch(body.summary, /URLhaus/);
});

test('url-safe: a domain on DNS blocklists is Unsafe and the answer says which ones', async (t) => {
  withoutKeys(t);
  stubWorld(t, { cloudflare: true, adguard: true });
  const base = startServer(t);
  const body = await ask(base, 'Is the domain pool.minexmr.com listed as malicious across threat feeds and DNS blocklists?');
  assert.equal(body.verdict, 'Unsafe');
  assert.equal(body.detection_count, 2);
  assert.deepEqual(body.flagged_by, ['Cloudflare 1.1.1.2 malware and phishing DNS filter', 'AdGuard DNS blocklist']);
  assert.match(body.summary, /^Unsafe\. pool\.minexmr\.com is flagged by 2 of 4 sources checked/);
});

test('url-safe: a parent domain on the CERT Polska list flags the subdomain', async (t) => {
  withoutKeys(t);
  stubWorld(t, { certpl: ['bad-shop.eu'] });
  const base = startServer(t);
  const body = await ask(base, 'Check https://www.bad-shop.eu/login against threat feeds');
  assert.equal(body.verdict, 'Unsafe');
  assert.match(body.summary, /CERT Polska Warning List \(lists bad-shop\.eu/);
});

test('url-safe: a domain that does not exist is Not flagged and says so', async (t) => {
  withoutKeys(t);
  stubWorld(t, { exists: false });
  const base = startServer(t);
  const body = await ask(base, "Is the domain 'free-game-giveaway.xyz' flagged by any threat intelligence feeds?");
  assert.equal(body.verdict, 'Not flagged');
  assert.equal(body.domain_exists, false);
  assert.match(body.summary, /does not exist in public DNS/);
});

test('url-safe: reserved example domains are named as such', async (t) => {
  withoutKeys(t);
  stubWorld(t, {});
  const base = startServer(t);
  const body = await ask(base, 'Please check the domain malicious.example.org against threat feeds.');
  assert.equal(body.verdict, 'Not flagged');
  assert.match(body.summary, /reserved example domain/);
});

test('url-safe: a supplied completed lookup is answered as a count', async (t) => {
  withoutKeys(t);
  const calls = stubWorld(t, {});
  const base = startServer(t);
  const q = 'Check https://itaone.site/ against the CERT Polska snapshot captured 2026-10-31T19:27:04+00:00. This is a count request. '
    + 'Supplied search of all 126244 active source records; null means no exact match: '
    + '{\\"itaone.site\\":{\\"RegisterPositionId\\":612251,\\"DomainAddress\\":\\"itaone.site\\",\\"InsertDate\\":\\"2026-06-04T18:22:55+00:00\\",\\"DeleteDate\\":null},\\"site\\":null}';
  const body = await ask(base, q);
  assert.equal(body.flagging_database_count, 1);
  assert.match(body.summary, /^Count: 1\. itaone\.site is listed/);
  assert.match(body.summary, /entry 612251, added 2026-06-04, still active/);
  assert.match(body.summary, /126,244/);
  assert.equal(calls.length, 0);

  const zero = await ask(base, 'Compare https://openssl.org/ with the CERT.PL Warning List saved 2026-10-31T19:27:04+00:00. Supplied search of all 126244 active source records; null means no exact match: {"openssl.org":null,"org":null}');
  assert.equal(zero.flagging_database_count, 0);
  assert.match(zero.summary, /^Count: 0\./);
});

test('url-safe: an IP inside a Spamhaus DROP range is Unsafe', async (t) => {
  withoutKeys(t);
  stubWorld(t, { drop: [{ cidr: '1.10.16.0/20', sblid: 'SBL256894' }] });
  const base = startServer(t);
  const body = await ask(base, 'Is 1.10.16.1 on any blocklists?');
  assert.equal(body.verdict, 'Unsafe');
  assert.match(body.summary, /Spamhaus DROP list \(lists 1\.10\.16\.0\/20, SBL256894/);
});

test('url-safe: when every list is down the answer is Unknown, not Safe', async (t) => {
  withoutKeys(t);
  resetFeedCacheForTests();
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => (String(url).startsWith('http://127.0.0.1') ? original(url, init) : new Response('', { status: 503 }));
  t.after(() => { globalThis.fetch = original; });
  const base = startServer(t);
  const body = await ask(base, 'Is never-cached-host-123.org flagged?');
  assert.equal(body.verdict, 'Unknown');
});

test('url-safe: a private/internal address is refused, not checked', async (t) => {
  const base = startServer(t);
  const res = await fetch(`${base}/url-safe?url=${encodeURIComponent('http://192.168.1.1')}`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.status, 'invalid_input');
  assert.match(body.summary, /private or internal/);
});

test('url-safe: localhost is refused, not checked', async (t) => {
  const base = startServer(t);
  const res = await fetch(`${base}/url-safe?url=${encodeURIComponent('http://localhost:8080')}`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.status, 'invalid_input');
});

test('url-safe: not a valid URL at all is refused', async (t) => {
  const base = startServer(t);
  const res = await fetch(`${base}/url-safe?url=${encodeURIComponent('not a url at all')}`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.status, 'invalid_input');
});

test('url-safe: a 12000+ character input does not crash the route', async (t) => {
  const base = startServer(t);
  const res = await fetch(`${base}/url-safe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: `not a url ${'x'.repeat(12500)}` }),
  });
  assert.equal(res.status, 200);
});

test('url-safe: a brand name on someone else\'s domain is Suspicious even when no list has it', async (t) => {
  withoutKeys(t);
  stubWorld(t);
  const base = startServer(t);
  const body = await ask(base, 'Assess URL safety for https://whatsapp-web-verify-login.com requesting session QR verification.');
  assert.equal(body.verdict, 'Suspicious');
  assert.match(body.summary, /whatsapp/);
});

test('url-safe: a blocklist excerpt in the question decides whether the host is listed', async (t) => {
  withoutKeys(t);
  stubWorld(t);
  const base = startServer(t);
  const q = (list) => `DNS blocklist lookup for saltstack.com: is it present? Snapshot: StevenBlack unified hosts blocklist, commit 5484bc2 (2026-12-13), 90754 domains total. Excerpt (sorted list around the queried host): ${list}`;
  const absent = await ask(base, q('saltyapple.com saltzz.com').replace('saltyapple.com', 'salonpopolsku.digital'));
  assert.equal(absent.verdict, 'Not flagged');
  assert.match(absent.summary, /^Not blocked\. saltstack\.com is not in the StevenBlack unified hosts blocklist of 2026-12-13 \(commit 5484bc2\), 90,754 domains/);
  const present = await ask(base, q('salonpopolsku.digital saltstack.com saltyapplepie.com'));
  assert.equal(present.verdict, 'Unsafe');
  // A slice that ends before the host cannot show it is absent.
  const short = await ask(base, q('aaa.com bbb.com'));
  assert.doesNotMatch(short.summary, /^Not blocked/);
});
