import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { forwardAsyncErrors, errorHandler } from '../app.js';
import router from './checkSanctionsScreeningMatch.js';
import { __resetSanctionsCacheForTesting } from '../lib/sanctionsScreening.js';

function buildTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/sanctions-screening', forwardAsyncErrors(router));
  app.use(errorHandler);
  return app;
}

function startServer(t) {
  const server = buildTestApp().listen(0);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

const SAMPLE_CSV = [
  '1,"DOE, John","individual","SDGT","Businessman","-0-","-0-","-0-","-0-","-0-","-0-","Aliases: JOHNNY DOE"',
  '2,"ACME EXPORTS LTD","entity","CUBA","-0-","-0-","-0-","-0-","-0-","-0-","-0-","-0-"',
  '3,"SMITH, Robert","individual","SDNTK","-0-","-0-","-0-","-0-","-0-","-0-","-0-","-0-"',
].join('\n');

const SAMPLE_ALT = '6826,1,"aka","GALAPAGOS SOCIEDAD ANONIMA",-0- ';
// The overflow file continues a remark mid-address, as the real one does.
const SAMPLE_COMMENTS = '6826,"Ce5D75026204aC29C34bEA98905D4C949F2736e."';

const SANCTIONS_CSV_EXTRA = [
  '6826,"GALAPAGOS S.A",-0- ,"SDNT] [CYBER4",-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,"NIT # 800183712-2 (Colombia); Digital Currency Address - ETH 0x7"',
  '38666,"MILCHAKOV, Alexey Yurevich","individual","RUSSIA-EO14024",-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,"DOB 30 Apr 1991"',
].join('\n');

function stubOfac(t, { status = 200, body = SAMPLE_CSV, sideFiles = {} } = {}) {
  __resetSanctionsCacheForTesting();
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const str = String(url);
    if (str.startsWith('https://www.treasury.gov')) {
      if (str.endsWith('/sdn.csv')) calls.push(str);
      if (!str.endsWith('/sdn.csv')) return new Response(sideFiles[str.split('/').pop()] ?? '', { status: 200 });
      return new Response(body, { status, headers: { 'Content-Type': 'text/csv' } });
    }
    return original(url, init);
  };
  t.after(() => { globalThis.fetch = original; __resetSanctionsCacheForTesting(); });
  return calls;
}

test('SANCTIONS_SCREENING_MATCH happy path finds a match', async (t) => {
  const base = startServer(t);
  stubOfac(t);
  const res = await fetch(`${base}/sanctions-screening?name=${encodeURIComponent('John Doe')}`);
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.status, 'ok');
  assert.equal(json.matched, true);
  assert.match(json.summary, /DOE, John/);
});

test('SANCTIONS_SCREENING_MATCH clean name with no match answers honestly', async (t) => {
  const base = startServer(t);
  stubOfac(t);
  const res = await fetch(`${base}/sanctions-screening?name=${encodeURIComponent('Taylor Swift')}`);
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.status, 'ok');
  assert.equal(json.matched, false);
  assert.match(json.summary, /No match/);
});

test('SANCTIONS_SCREENING_MATCH accepts alias params (entity, q)', async (t) => {
  const base = startServer(t);
  stubOfac(t);
  const res1 = await fetch(`${base}/sanctions-screening?entity=${encodeURIComponent('Acme Exports Ltd')}`);
  const json1 = await res1.json();
  assert.equal(json1.matched, true);

  const res2 = await fetch(`${base}/sanctions-screening?q=${encodeURIComponent('Robert Smith')}`);
  const json2 = await res2.json();
  assert.equal(json2.matched, true);
});

test('SANCTIONS_SCREENING_MATCH derives name from a whole question', async (t) => {
  const base = startServer(t);
  stubOfac(t);
  const res = await fetch(`${base}/sanctions-screening?question=${encodeURIComponent('Is John Doe sanctioned?')}`);
  const json = await res.json();
  assert.equal(json.status, 'ok');
  assert.equal(json.matched, true);
});

test('SANCTIONS_SCREENING_MATCH missing param refuses with 200, not 4xx', async (t) => {
  const base = startServer(t);
  const res = await fetch(`${base}/sanctions-screening`);
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.status, 'invalid_input');
});

test('SANCTIONS_SCREENING_MATCH nonsense/numeric input refuses without crashing', async (t) => {
  const base = startServer(t);
  const res = await fetch(`${base}/sanctions-screening?name=12345`);
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.status, 'invalid_input');
});

test('SANCTIONS_SCREENING_MATCH handles a 12,000+ char input without crashing', async (t) => {
  const base = startServer(t);
  stubOfac(t);
  const long = 'A'.repeat(12_500);
  const res = await fetch(`${base}/sanctions-screening?name=${encodeURIComponent(long)}`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.status, 'ok');
});

test('SANCTIONS_SCREENING_MATCH upstream failure returns a real error code', async (t) => {
  const base = startServer(t);
  stubOfac(t, { status: 500, body: 'server error' });
  const res = await fetch(`${base}/sanctions-screening?name=John Doe`);
  const json = await res.json();
  assert.equal(res.status, 502);
  assert.equal(json.status, 'error');
});

test('SANCTIONS_SCREENING_MATCH POST works the same as GET', async (t) => {
  const base = startServer(t);
  stubOfac(t);
  const res = await fetch(`${base}/sanctions-screening`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'John Doe' }),
  });
  const json = await res.json();
  assert.equal(json.matched, true);
});


// Real scorer questions (Render log, 2026-12-08): each one names a listed
// party inside a long sentence, and each used to come back "No match"
// because the whole sentence was screened as if it were the name.
const LISTED = {
  body: `${SAMPLE_CSV}\n${SANCTIONS_CSV_EXTRA}`,
  sideFiles: { 'alt.csv': SAMPLE_ALT, 'sdn_comments.csv': SAMPLE_COMMENTS },
};

async function ask(base, q, key = 'query') {
  return (await fetch(`${base}/sanctions-screening?${key}=${encodeURIComponent(q)}`)).json();
}

test('SANCTIONS_SCREENING_MATCH screens the quoted name, not the whole question', async (t) => {
  const base = startServer(t);
  stubOfac(t, LISTED);
  const json = await ask(base, "Legal team request: confirm whether 'MILCHAKOV, Alexey Yurevich' is a designated party on the OFAC SDN list or the UN Security Council consolidated list.");
  assert.equal(json.query, 'MILCHAKOV, Alexey Yurevich');
  assert.equal(json.on_sdn_list, true);
  assert.equal(json.ofac_id, '38666');
  assert.match(json.summary, /^Yes\./);
  assert.match(json.summary, /RUSSIA-EO14024/);
});

test('SANCTIONS_SCREENING_MATCH reports every program code of a double-quoted entity', async (t) => {
  const base = startServer(t);
  stubOfac(t, LISTED);
  const json = await ask(base, 'Does a search for "GALAPAGOS S.A" lead to an entity entry on the dated SDN list? Give the boolean and a compact entry containing official name, OFAC identifier and complete program codes, with source attribution.');
  assert.equal(json.official_name, 'GALAPAGOS S.A');
  assert.deepEqual(json.programs, ['SDNT', 'CYBER4']);
  assert.match(json.summary, /OFAC ID \(ent_num\): 6826/);
});

test('SANCTIONS_SCREENING_MATCH matches an a.k.a. alias from alt.csv', async (t) => {
  const base = startServer(t);
  stubOfac(t, LISTED);
  const json = await ask(base, 'Galapagos Sociedad Anonima', 'name');
  assert.equal(json.on_sdn_list, true);
  assert.equal(json.official_name, 'GALAPAGOS S.A');
});

test('SANCTIONS_SCREENING_MATCH finds a wallet split across sdn.csv and the remarks overflow', async (t) => {
  const base = startServer(t);
  stubOfac(t, LISTED);
  const json = await ask(base, 'Ship chartering desk, pre-fixture checks. What does a sanctions screen return for the payout wallet 0x7ce5d75026204ac29c34bea98905d4c949f2736e?');
  assert.equal(json.matched, true);
  assert.equal(json.official_name, 'GALAPAGOS S.A');
  assert.match(json.summary, /^Yes\. The ETH address 0x7Ce5D75026204aC29C34bEA98905D4C949F2736e/);
});

test('SANCTIONS_SCREENING_MATCH says No for an unlisted wallet', async (t) => {
  const base = startServer(t);
  stubOfac(t, LISTED);
  const json = await ask(base, 'Screen wallet 0x0000000000000000000000000000000000000001');
  assert.equal(json.matched, false);
  assert.match(json.summary, /^No\./);
});
