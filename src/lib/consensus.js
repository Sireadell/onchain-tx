// Consensus answers for web questions. Tavily searches the web and writes its
// own answer, or Serper supplies the pages when Tavily cannot. Two models then
// each answer the same question from the same evidence, and a third is asked
// only when one is missing or they disagree. An answer is only returned when at
// least two voters agree on it. Disagreement is reported as inconclusive.
//
// No pages means no vote. Models left to memory agreed on out-of-date facts
// (a 2023 champion for "the most recent"), so that case is "unavailable".
//
// A voter that errors or times out is simply absent. If fewer than two voters
// answered at all, consensus is "unavailable" and the caller falls back to its
// older best-effort chain.

import { guarded } from './spendGuard.js';
import { groqComplete, geminiComplete, nvidiaComplete, hasGroq, hasGemini, hasNvidia } from './llmProviders.js';

export function consensusConfigured() {
  return Boolean(process.env.TAVILY_API_KEY || process.env.SERPER_API_KEY) && (hasNvidia() || hasGemini() || hasGroq());
}

const STOP = new Set(['that', 'this', 'with', 'from', 'were', 'have', 'been', 'which', 'their', 'there', 'about', 'would', 'could', 'also', 'into', 'than', 'then', 'they', 'them', 'what', 'when', 'where', 'while', 'after', 'before', 'being', 'does', 'will']);

function tokens(text) {
  return String(text ?? '').toLowerCase().replace(/(\d),(?=\d{3})/g, '$1').replace(/[^a-z0-9.\s]/g, ' ').replace(/\.(?!\d)/g, ' ')
    .split(/\s+/).filter(Boolean);
}

// The words that carry a claim: numbers, and words of 4+ letters that are not
// filler.
function keyTokens(text) {
  return [...new Set(tokens(text).filter((t) => /\d/.test(t) || (t.length >= 4 && !STOP.has(t))))];
}

// How much of a short claim shows up in another voter's fuller answer.
function coverage(short, full) {
  const key = keyTokens(short);
  if (!key.length) return 0;
  const have = new Set(tokens(full));
  return key.filter((t) => have.has(t)).length / key.length;
}

export function agrees(a, b, threshold = 0.6) {
  return coverage(a.short, b.full) >= threshold || coverage(b.short, a.full) >= threshold;
}

// Picks the largest group of mutually agreeing voters.
export function findConsensus(voters, minAgree = 2) {
  let best = [];
  for (const v of voters) {
    const group = voters.filter((o) => o === v || agrees(v, o));
    if (group.length > best.length) best = group;
  }
  return best.length >= minAgree ? best : null;
}

const VOTER_SYSTEM = 'You answer a factual question for an automated checker. Use the evidence supplied, and your own knowledge only for facts that never change. '
  + 'Reply with ONLY a JSON object, no markdown: {"short":"the bare answer in 12 words or fewer","full":"one to three plain sentences stating the answer with exact names, numbers and dates"}. '
  + 'Commit to the best-supported answer. For anything that can change over time (latest, current, recent, prices, rates, records, office holders), trust the newest dated evidence over your memory.';

function parseVote(text) {
  const raw = String(text ?? '');
  const match = raw.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const j = JSON.parse(match[0]);
      if (typeof j.short === 'string' && typeof j.full === 'string' && j.short.trim() && j.full.trim()) {
        return { short: j.short.trim(), full: j.full.trim() };
      }
    } catch { /* fall through to plain text */ }
  }
  const flat = raw.replace(/\s+/g, ' ').trim();
  return flat ? { short: flat.split(/(?<=[.!?])\s/)[0].slice(0, 120), full: flat } : null;
}

function evidenceBlock(results) {
  return (results ?? []).slice(0, 5).map((r, i) => `[${i + 1}] ${r.title ?? ''} (${r.url ?? ''})${r.published ? ` published ${r.published}` : ''}: ${String(r.snippet ?? '').slice(0, 500)}`).join('\n');
}

const firstSentence = (text) => String(text ?? '').split(/(?<=[.!?])\s/)[0].slice(0, 160);

const fromSearch = (v) => v.name === 'tavily' || v.name === 'serper';

// tavily, serper: async (query, {topic, maxResults, budgetMs}) -> {answer, results}
// "searched" is Serper's own reply, handed back so the caller can reuse it
// instead of paying for the same search twice.
// Returns { status: 'consensus'|'inconclusive'|'unavailable', ... }.
export async function consensusSearch(query, { topic, maxResults, budgetMs, tavily, serper, plainQuery }) {
  const started = Date.now();
  const left = () => budgetMs - (Date.now() - started);

  const tav = !process.env.TAVILY_API_KEY ? null : await guarded(JSON.stringify(['tavily', query, topic]), () => tavily(query, { topic, maxResults, budgetMs: Math.min(left(), 9_000) }), { kind: 'tavily' })
    .catch(() => null);

  const voters = [];
  if (tav?.answer) voters.push({ name: 'tavily', short: firstSentence(tav.answer), full: tav.answer });

  let searched = null;
  if (!tav?.results?.length && serper && process.env.SERPER_API_KEY) {
    searched = await serper(query, { topic, maxResults, budgetMs: Math.min(left(), 5_000), plainQuery }).catch(() => null);
    // Stitched snippets are evidence, not an answer, so they get no vote.
    if (searched?.answer && !searched.composed) voters.push({ name: 'serper', short: firstSentence(searched.answer), full: searched.answer });
  }
  const results = tav?.results?.length ? tav.results : searched?.results ?? [];
  if (!results.length) return { status: 'unavailable', voters: voters.map((v) => v.name), results, searched };

  const evidence = evidenceBlock(results);
  const userContent = `Today is ${new Date().toISOString().slice(0, 10)}.\nQuestion: ${query}\n\nEvidence from a web search:\n${evidence}`;
  const ask = (name, fn) => guarded(JSON.stringify([name, query, evidence]), () => fn(VOTER_SYSTEM, userContent, { budgetMs: Math.max(Math.min(left(), 9_000), 1_500) }), { kind: 'free' })
    .then((out) => ({ name, ...parseVote(out.text) }))
    .catch(() => null);
  const models = [['nvidia', hasNvidia, nvidiaComplete], ['gemini', hasGemini, geminiComplete], ['groq', hasGroq, groqComplete]]
    .filter(([, has]) => has());
  const collect = async (list) => {
    for (const v of await Promise.all(list.map(([name, , fn]) => ask(name, fn)))) if (v?.short && v?.full) voters.push(v);
  };
  await collect(models.slice(0, 2));
  let group = findConsensus(voters);
  if (!group && models.length > 2 && left() > 1_500) {
    await collect(models.slice(2));
    group = findConsensus(voters);
  }
  if (voters.length < 2) return { status: 'unavailable', voters: voters.map((v) => v.name), results, searched };

  if (!group) {
    // Kept for open-ended callers (research) that prefer the fullest model
    // answer over no answer. Fact checks ignore this and report the split.
    const best = [...voters].sort((a, b) => fromSearch(a) - fromSearch(b) || b.full.length - a.full.length)[0];
    return { status: 'inconclusive', voters: voters.map((v) => ({ name: v.name, short: v.short })), results, bestEffort: best.full };
  }

  // The cleanest wording wins: a model's sentence over the search tool's, then the longest.
  const preferred = [...group].sort((a, b) => fromSearch(a) - fromSearch(b) || b.full.length - a.full.length)[0];
  return {
    status: 'consensus',
    answer: preferred.full,
    agree: group.length,
    total: voters.length,
    voters: group.map((v) => v.name),
    results,
  };
}
