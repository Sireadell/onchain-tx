// Looks up what GitHub Actions really reported for a run or a commit, so a
// "did the CI pass" question is answered from the record instead of from a
// model's reading of the question. Public repositories only. A GITHUB_TOKEN
// (no scopes needed) lifts the limit from 60 to 5000 requests an hour.

import { BoundedCache } from './boundedCache.js';

const API = 'https://api.github.com';
const TIMEOUT_MS = 6000;
const CACHE_MS = 10 * 60 * 1000;
const cache = new BoundedCache('github', { ttlMs: CACHE_MS });

async function getJson(path) {
  const hit = cache.get(path);
  if (hit !== undefined) return hit;
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'txlens-miner' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  let value = null;
  try {
    const res = await fetch(`${API}${path}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.ok) value = await res.json();
  } catch {
    value = null;
  }
  if (value) cache.set(path, value);
  return value;
}

// Candidate owner/repo pairs in the text, best first: a github.com link, then
// "owner/repo@sha", then any owner/repo-looking word. A candidate only counts
// once GitHub confirms it exists.
export function repoCandidates(text) {
  const out = [];
  const add = (o, r) => {
    const repo = String(r).replace(/\.git$/, '').replace(/[.,;:)]+$/, '');
    const key = `${o}/${repo}`;
    if (!out.includes(key)) out.push(key);
  };
  const t = String(text);
  for (const m of t.matchAll(/github\.com\/([\w.-]+)\/([\w.-]+)/gi)) add(m[1], m[2]);
  for (const m of t.matchAll(/\b([A-Za-z0-9][\w.-]{0,38})\/([A-Za-z0-9][\w.-]{0,99})(?=@|\s|,|\.|:|[?!;)"']|$)/g)) {
    if (/\d{4}\/\d/.test(m[0]) || /^(and|or|http|https)$/i.test(m[1])) continue;
    add(m[1], m[2]);
  }
  return out.slice(0, 4);
}

export function readRunId(text) {
  const t = String(text);
  return t.match(/actions\/runs\/(\d{6,})/i)?.[1]
    ?? t.match(/\brun(?:\s+id)?\s*#?:?\s*(\d{8,})/i)?.[1]
    ?? t.match(/\b(\d{10,12})\b/)?.[1]
    ?? null;
}

export function readSha(text) {
  const t = String(text);
  return t.match(/@([0-9a-f]{7,40})\b/i)?.[1]
    ?? t.match(/\b(?:commit|revision|sha|at)\s*:?\s*([0-9a-f]{7,40})\b/i)?.[1]
    ?? t.match(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])([0-9a-f]{40})\b/i)?.[1]
    ?? null;
}

function runFacts(repo, run) {
  const done = run.status === 'completed';
  const conclusion = done ? run.conclusion : null;
  const sha = String(run.head_sha ?? '').slice(0, 7);
  const label = `${run.name ?? 'workflow'}${run.event ? ` (${run.event})` : ''}`;
  const where = `GitHub Actions run ${run.id} of ${repo}${sha ? ` at commit ${sha}` : ''}`;
  if (!done) {
    return {
      verdict: 'Cannot tell', record_id: run.id, conclusion: null, run_status: run.status,
      summary: `Cannot tell. ${where}, ${label}, is ${run.status} and has no conclusion yet.`,
    };
  }
  const ok = conclusion === 'success';
  return {
    verdict: ok ? 'Correct' : 'Incorrect', record_id: run.id, conclusion, run_status: run.status,
    run_url: run.html_url ?? null,
    summary: `${ok ? 'Correct' : 'Incorrect'}. ${where}, ${label}, completed with conclusion ${conclusion}.`,
  };
}

const GOOD = new Set(['success', 'skipped', 'neutral']);

function commitFacts(repo, sha, checks, text) {
  const runs = checks.check_runs ?? [];
  if (!runs.length) return null;
  const lower = String(text).toLowerCase();
  const named = runs.filter((c) => c.name && (c.name.length >= 6 || /[s(]/.test(c.name)) && lower.includes(c.name.toLowerCase()));
  const pool = named.length ? named : runs;
  const pending = pool.filter((c) => c.status !== 'completed');
  const bad = pool.filter((c) => c.status === 'completed' && !GOOD.has(c.conclusion));
  const counts = {};
  for (const c of pool) counts[c.conclusion ?? c.status] = (counts[c.conclusion ?? c.status] ?? 0) + 1;
  const tally = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ');
  const where = `${repo} at commit ${sha.slice(0, 7)}`;
  const subject = named.length ? [...new Set(named.map((c) => c.name))].slice(0, 3).join(', ') : `${pool.length} checks`;
  if (bad.length) {
    return {
      verdict: 'Incorrect', record_id: sha.slice(0, 7), conclusion: 'failure',
      summary: `Incorrect. GitHub reports failing checks for ${where}: ${bad.slice(0, 4).map((c) => `${c.name} (${c.conclusion})`).join(', ')}. ${subject}: ${tally}.`,
    };
  }
  if (pending.length) {
    return {
      verdict: 'Cannot tell', record_id: sha.slice(0, 7), conclusion: null,
      summary: `Cannot tell. ${pending.length} of ${pool.length} checks for ${where} have not finished. ${tally}.`,
    };
  }
  return {
    verdict: 'Correct', record_id: sha.slice(0, 7), conclusion: 'success',
    summary: `Correct. GitHub reports every check passed for ${where}. ${subject}: ${tally}.`,
  };
}

// Returns { verdict, summary, ... } when GitHub has a record for the repo and
// run or commit named in the text, otherwise null so the caller falls back.
export async function lookupGithubCi(text) {
  const runId = readRunId(text);
  const sha = readSha(text);
  if (!runId && !sha) return null;
  for (const repo of repoCandidates(text)) {
    if (runId) {
      const run = await getJson(`/repos/${repo}/actions/runs/${runId}`);
      if (run?.id) return runFacts(repo, run);
    }
    if (sha) {
      const checks = await getJson(`/repos/${repo}/commits/${sha}/check-runs?per_page=100`);
      if (checks?.check_runs) {
        const facts = commitFacts(repo, sha, checks, text);
        if (facts) return facts;
      }
    }
  }
  return null;
}
