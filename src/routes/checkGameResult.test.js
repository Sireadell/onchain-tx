import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { forwardAsyncErrors, errorHandler } from '../app.js';
import router from './checkGameResult.js';
import { __clearSportsCacheForTesting } from '../lib/sportsData.js';

function buildTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/game-result', forwardAsyncErrors(router));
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

function stubSportsDb(t, { teams, lastEvents, nextEvents } = {}) {
  __clearSportsCacheForTesting();
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const str = String(url);
    if (str.includes('searchteams.php')) {
      return new Response(JSON.stringify({ teams: teams ?? null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (str.includes('eventslast.php')) {
      return new Response(JSON.stringify({ results: lastEvents ?? null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (str.includes('eventsnext.php')) {
      return new Response(JSON.stringify({ results: nextEvents ?? null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    // The free official feeds are tested in gameLookup.test.js; here they are off.
    if (str.includes('espn.com') || str.includes('wikipedia.org') || str.includes('openligadb')) return new Response('{}', { status: 404 });
    return original(url, init);
  };
  t.after(() => { globalThis.fetch = original; __clearSportsCacheForTesting(); });
}

function withPerplexityKey(t) {
  const previous = process.env.PERPLEXITY_API_KEY;
  process.env.PERPLEXITY_API_KEY = 'test-key';
  t.after(() => {
    if (previous === undefined) delete process.env.PERPLEXITY_API_KEY;
    else process.env.PERPLEXITY_API_KEY = previous;
  });
}

function stubPerplexity(t, { status = 200, content = 'The Knicks won 100-95.' } = {}) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const str = String(url);
    if (str.startsWith('https://api.perplexity.ai')) {
      return new Response(JSON.stringify({ output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: content }] }], search_results: [] }), { status, headers: { 'Content-Type': 'application/json' } });
    }
    return original(url, init);
  };
  t.after(() => { globalThis.fetch = original; });
}

const KNICKS_TEAM = [{ idTeam: '134870', strTeam: 'New York Knicks', strLeague: 'NBA', strSport: 'Basketball', strCountry: 'USA' }];
const FINISHED_EVENT = [{
  idEvent: '1', strLeague: 'NBA', strSeason: '2025-2026', dateEvent: '2026-09-15', strTime: '19:00:00',
  strStatus: 'Match Finished', strHomeTeam: 'New York Knicks', strAwayTeam: 'Boston Celtics',
  intHomeScore: '100', intAwayScore: '95',
}];
const UNFINISHED_EVENT = [{
  idEvent: '2', strLeague: 'NBA', strSeason: '2025-2026', dateEvent: '2026-09-20', strTime: '19:00:00',
  strStatus: 'Not Started', strHomeTeam: 'New York Knicks', strAwayTeam: 'Miami Heat',
  intHomeScore: null, intAwayScore: null,
}];

test('GAME_RESULT happy path reports the winner', async (t) => {
  const base = startServer(t);
  stubSportsDb(t, { teams: KNICKS_TEAM, lastEvents: FINISHED_EVENT, nextEvents: null });
  const res = await fetch(`${base}/game-result?team=Knicks`);
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.status, 'ok');
  assert.match(json.summary, /New York Knicks beat Boston Celtics 100-95/);
  assert.equal(json.winner, 'New York Knicks');
});

test('GAME_RESULT derives team from a whole question', async (t) => {
  const base = startServer(t);
  stubSportsDb(t, { teams: KNICKS_TEAM, lastEvents: FINISHED_EVENT, nextEvents: null });
  const res = await fetch(`${base}/game-result?question=${encodeURIComponent('Who won the Knicks game?')}`);
  const json = await res.json();
  assert.equal(json.status, 'ok');
  assert.match(json.summary, /Knicks/);
});

test('GAME_RESULT reports honestly when the most recent match has no score yet', async (t) => {
  const base = startServer(t);
  stubSportsDb(t, { teams: KNICKS_TEAM, lastEvents: UNFINISHED_EVENT, nextEvents: null });
  const res = await fetch(`${base}/game-result?team=Knicks`);
  const json = await res.json();
  assert.equal(json.status, 'ok');
  assert.match(json.summary, /has not finished/);
});

test('GAME_RESULT falls back to web search when team is unknown to TheSportsDB', async (t) => {
  const base = startServer(t);
  stubSportsDb(t, { teams: null, lastEvents: null, nextEvents: null });
  withPerplexityKey(t);
  stubPerplexity(t, { content: 'Obscure Rovers beat Nowhere FC 2-0 in their most recent match.' });
  const res = await fetch(`${base}/game-result?team=${encodeURIComponent('Obscure Rovers')}`);
  const json = await res.json();
  assert.equal(json.status, 'ok');
  assert.equal(json.degraded, true);
});

test('GAME_RESULT missing team refuses with 200, not 4xx', async (t) => {
  const base = startServer(t);
  const res = await fetch(`${base}/game-result`);
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.status, 'invalid_input');
});

test('GAME_RESULT unknown team with no search provider refuses honestly', async (t) => {
  const base = startServer(t);
  stubSportsDb(t, { teams: null, lastEvents: null, nextEvents: null });
  const res = await fetch(`${base}/game-result?team=${encodeURIComponent('Zzzznonexistentteamxyz')}`);
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.verdict, 'not_found');
  assert.equal(json.found, false);
});

test('GAME_RESULT handles a 12,000+ char input without crashing', async (t) => {
  const base = startServer(t);
  stubSportsDb(t, { teams: null, lastEvents: null, nextEvents: null });
  const long = 'a'.repeat(12_500);
  const res = await fetch(`${base}/game-result?team=${encodeURIComponent(long)}`);
  assert.equal(res.status, 200);
});

test('GAME_RESULT upstream and fallback both down says plainly that nothing was found', async (t) => {
  const base = startServer(t);
  __clearSportsCacheForTesting();
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const str = String(url);
    if (str.startsWith('http://127.0.0.1')) return original(url, init);
    throw new Error('network down');
  };
  t.after(() => { globalThis.fetch = original; });
  withPerplexityKey(t);
  const res = await fetch(`${base}/game-result?team=Knicks`);
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.verdict, 'not_found');
  assert.equal(json.found, false);
});

test('GAME_RESULT POST works the same as GET', async (t) => {
  const base = startServer(t);
  stubSportsDb(t, { teams: KNICKS_TEAM, lastEvents: FINISHED_EVENT, nextEvents: null });
  const res = await fetch(`${base}/game-result`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ team: 'Knicks' }),
  });
  const json = await res.json();
  assert.equal(json.status, 'ok');
});

test('an Olympic event is answered from its own page, never from a near match', async (t) => {
  const base = startServer(t);
  const original = globalThis.fetch;
  const page = (index, title, extract) => ({ index, title, extract });
  let pages;
  globalThis.fetch = async (url, init) => {
    const str = String(url);
    if (str.startsWith(base)) return original(url, init);
    if (str.includes('generator=search')) return new Response(JSON.stringify({ query: { pages } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    return new Response('{}', { status: 404 });
  };
  t.after(() => { globalThis.fetch = original; });
  const singles = page(1, "Badminton at the 2024 Summer Olympics – Men's singles", 'Viktor Axelsen of Denmark defeated Kunlavut Vitidsarn in the final to win the gold medal.');
  const doubles = page(2, "Badminton at the 2024 Summer Olympics – Men's doubles", 'Preliminary games occurred at Porte de La Chapelle, with the gold medal match last. Another pair won the gold medal in 2016. Lee Yang and Wang Chi-lin of Chinese Taipei defeated Liang Weikeng and Wang Chang of China in the final.');
  const q = "Who won the 2024 Paris Olympics Men's Badminton Doubles Gold Medal (repeating their Tokyo 2020 gold)?";
  const ask = async () => (await original(base + '/game-result?question=' + encodeURIComponent(q))).json();
  pages = { 1: singles, 2: doubles };
  const good = await ask();
  assert.match(good.answer, /^Lee Yang and Wang Chi-lin/);
  pages = { 1: singles };
  const near = await ask();
  assert.doesNotMatch(JSON.stringify(near), /Axelsen/);
});
