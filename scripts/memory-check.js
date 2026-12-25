// Fills the caches the way a day of traffic does, with every outside call
// stubbed, and prints the heap before and after. No real API is called.
//
//   node --expose-gc scripts/memory-check.js
//
// The payloads are synthetic (real /protocol responses run from 1 to 39 MB;
// the stub is near the top of that), so compare runs with each other, not with
// Render's figures.

process.env.ANKR_API_KEY ||= 'memory-check';
process.env.ANKR_RATE_LIMIT_PER_MIN = '1000000';
process.env.ANKR_RATE_LIMIT_BURST = '1000000';
process.env.SIGNAL_RATE_LIMIT_PER_MIN = '1000000';
delete process.env.DWELLIR_API_KEY;

if (!globalThis.gc) {
  console.error('run with: node --expose-gc scripts/memory-check.js');
  process.exit(1);
}

const json = (v) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
const days = Array.from({ length: 1500 }, (_, i) => 1_600_000_000 + i * 86_400);
const series = days.map((date, i) => ({ date, totalLiquidityUSD: 1e9 + i * 12_345.6789 }));
const chainNames = ['Ethereum', ...Array.from({ length: 39 }, (_, i) => `Chain${i}`)];
// Most of a large body is per-token history, which is what made it costly.
const tokenHistory = days.slice(-500).map((date) => ({ date, tokens: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`TOK${i}`, date / (i + 3)])) }));
const protocolBody = JSON.stringify({
  name: 'Protocol', symbol: 'P', category: 'Lending', url: 'https://example.org',
  currentChainTvls: Object.fromEntries(chainNames.map((c, i) => [c, 1e8 + i])),
  chainTvls: Object.fromEntries(chainNames.map((c) => [c, { tvl: series.slice(-1300), tokens: tokenHistory, tokensInUsd: tokenHistory }])),
  tvl: series,
});
const protocolList = JSON.stringify(Array.from({ length: 6000 }, (_, i) => ({
  id: String(i), name: `Protocol ${i}`, slug: `protocol-${i}`, tvl: i * 1000, chains: chainNames.slice(0, 6),
  chainTvls: Object.fromEntries(chainNames.slice(0, 6).map((c) => [c, i * 100])), description: 'd'.repeat(300), category: 'Dexs',
})));
const pools = JSON.stringify({ data: Array.from({ length: 15_000 }, (_, i) => ({
  pool: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, symbol: i % 50 ? `TOK${i % 400}` : 'USDC', project: `project-${i % 300}`,
  chain: chainNames[i % 6], apy: 4.2, apyBase: 3, apyReward: 1.2, tvlUsd: 2e6 + i,
  predictions: { predictedClass: 'Stable', predictedProbability: 70, binnedConfidence: 2 }, rewardTokens: ['0x'.padEnd(42, 'a')], underlyingTokens: ['0x'.padEnd(42, 'b')], mu: 1.1, sigma: 0.2, count: 400,
})) });
const bigList = (n, len) => Array.from({ length: n }, (_, i) => ({ i, data: `0x${'ab'.repeat(len)}` }));
const rpcResult = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { slot: 1, transactions: bigList(60, 150) } });
const filings = JSON.stringify({ name: 'Company', filings: { recent: {
  form: Array(1000).fill('8-K'), filingDate: Array(1000).fill('2026-01-01'), accessionNumber: Array.from({ length: 1000 }, (_, i) => `0000000000-26-${i}`),
  primaryDocument: Array(1000).fill('document-name-of-usual-length.htm'), primaryDocDescription: Array(1000).fill('Current report'),
} } });
const daily = Object.fromEntries(['weathercode', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_sum', 'precipitation_probability_max', 'precipitation_hours', 'snowfall_sum', 'windspeed_10m_max', 'windgusts_10m_max', 'winddirection_10m_dominant'].map((k) => [k, Array(16).fill(1)]));
daily.time = Array.from({ length: 16 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);

// The most live heap (after a collection) and the most resident memory seen
// just after a response was parsed.
let peak = 0;
let peakRss = 0;
const realFetch = globalThis.fetch;
const realParse = Response.prototype.json;
Response.prototype.json = async function parse() {
  const value = await realParse.call(this);
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
  globalThis.gc();
  peak = Math.max(peak, process.memoryUsage().heapUsed);
  return value;
};
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
  if (url.includes('api.llama.fi/protocol/')) return new Response(protocolBody);
  if (url.endsWith('api.llama.fi/protocols')) return new Response(protocolList);
  if (url.includes('api.llama.fi/tvl/')) return new Response('123456789');
  if (url.includes('api.llama.fi/v2/chains')) return json([{ name: 'Ethereum', tvl: 1 }]);
  if (url.includes('historicalChainTvl')) return json(series.map((p) => ({ date: p.date, tvl: p.totalLiquidityUSD })));
  if (url.includes('yields.llama.fi')) return new Response(pools);
  if (url.includes('data.sec.gov/submissions')) return new Response(filings);
  if (url.includes('open-meteo.com')) return json({ daily, timezone: 'UTC' });
  if (String(init?.body ?? '').includes('jsonrpc')) return new Response(rpcResult);
  if (url.includes('nvd.nist.gov')) return json({ vulnerabilities: [{ cve: { id: 'CVE-2026-0001', descriptions: [{ lang: 'en', value: 'd'.repeat(2000) }], references: bigList(40, 40), metrics: {} } }] });
  if (url.includes('cve.circl.lu') || url.includes('cveawg.mitre.org')) return new Response('', { status: 404 });
  return json({});
};

const [{ buildApp }, llama, solana, rpc, sec, weather, cve] = await Promise.all([
  import('../src/app.js'),
  import('../src/lib/defiLlamaApi.js'),
  import('../src/lib/solanaRpc.js'),
  import('../src/lib/ankrRpc.js'),
  import('../src/lib/financialData.js'),
  import('../src/lib/weatherForecast.js'),
  import('../src/lib/cveLookup.js'),
]);
const shared = await import('../src/lib/boundedCache.js').catch(() => null);

const quiet = console.log;
console.log = () => {};
console.warn = () => {};
console.error = () => {};

const server = buildApp().listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;
const heap = () => { globalThis.gc(); globalThis.gc(); return process.memoryUsage().heapUsed; };
const failed = {};
let requests = 0;
async function run(kind, fn) {
  requests += 1;
  try { await fn(); } catch (err) { failed[kind] = failed[kind] ?? err.message; }
}
const get = (path) => async () => {
  const res = await realFetch(base + path);
  await res.arrayBuffer();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
};

// The clock is moved by hand, so that "half an hour passes" costs nothing.
const realNow = Date.now;
let skippedMs = 0;
Date.now = () => realNow() + skippedMs;

const before = heap();
for (let i = 0; i < 3; i += 1) {
  skippedMs += 30 * 60_000;
  await run('figures prewarm', () => llama.prewarmTvlFigures?.() ?? Promise.resolve());
  await run('protocol prewarm', () => llama.prewarmProtocolTvl());
}
for (let i = 0; i < 150; i += 1) await run('solana', () => solana.solanaRpc('getTransaction', [`signature${i}`]));
for (let i = 0; i < 100; i += 1) await run('rpc block', () => rpc.withRpcBudget(() => rpc.getBlockByNumber('eth', `0x${(i + 1).toString(16)}`)));
for (let i = 0; i < 100; i += 1) await run('filings', () => sec.fetchSubmissions(i + 1));
for (let i = 0; i < 100; i += 1) await run('weather', () => weather.fetchForecast(`${(i % 80) + 0.5},${i}.5`, 7));
for (let i = 0; i < 100; i += 1) await run('cve', () => cve.lookupCveById(`CVE-2026-${1000 + i}`));
for (let i = 0; i < 20; i += 1) await run('tvl route', get(`/tvl?protocol=protocol-${5000 + i}&chain=ethereum`));
for (let i = 0; i < 20; i += 1) await run('yield route', get('/crypto-yield-rate?asset=USDC'));

const after = heap();
const heldAfter = shared?.cacheStats().reduce((sum, c) => sum + c.bytes, 0);
// An hour later, with no one asking about any of it again.
skippedMs += 3_600_000;
shared?.sweepCaches();
const later = heap();

console.log = quiet;
console.log(`requests: ${requests}, stub /protocol body: ${mb(protocolBody.length)}`);
for (const [kind, message] of Object.entries(failed)) console.log(`failed (${kind}): ${message}`);
console.log(`heapUsed before:          ${mb(before)}`);
console.log(`heapUsed after requests:  ${mb(after)}`);
console.log(`heapUsed an hour later:   ${mb(later)}`);
console.log(`highest live heap seen:   ${mb(peak)}`);
console.log(`highest rss seen:         ${mb(peakRss)}`);
if (shared) console.log(`shared caches after requests: ${mb(heldAfter)} (estimate)`);
if (shared) console.log(`shared caches hold:       ${shared.cacheStats().filter((c) => c.entries).map((c) => `${c.name}=${c.entries}`).join(' ') || 'nothing'}`);
server.close();
process.exit(0);
