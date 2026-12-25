// Remembers how each outside API key has been answering, so a warning can go
// out while other keys still work. Only the key's variable name is kept, never
// its value. Held in memory: a restart starts a fresh count.

const WINDOW_MS = 60 * 60_000;
// A spent allowance or a refused key is remembered longer than a busy minute.
const DEAD_MS = 6 * 60 * 60_000;
const events = new Map();

const PROVIDERS = {
  nvidia: /^NVIDIA_API_KEY/, gemini: /^GEMINI_API_KEY/, groq: /^GROQ_API_KEY/, tavily: /^TAVILY_API_KEY/, serper: /^SERPER_API_KEY/,
};

/** result: 'ok', 'limited' (try later) or 'dead' (no credit left, or refused). */
export function noteKey(name, result, now = Date.now()) {
  const list = (events.get(name) ?? []).filter((e) => now - e.at < DEAD_MS);
  list.push({ at: now, result });
  events.set(name, list.slice(-200));
}

export const resetKeyHealth = () => events.clear();

function stateOf(list, now) {
  // The newest dead answer stands until the same key answers again.
  const last = [...list].reverse().find((e) => e.result !== 'limited');
  if (last?.result === 'dead' && now - last.at < DEAD_MS) return 'dead';
  const recent = list.filter((e) => now - e.at < WINDOW_MS);
  const limited = recent.filter((e) => e.result === 'limited').length;
  return limited >= 5 && limited >= recent.length * 0.2 ? 'limited' : 'ok';
}

function configured(prefix) {
  return Object.keys(process.env).filter((n) => prefix.test(n) && process.env[n])
    // TAVILY_API_KEY and SERPER_API_KEY may each hold a comma list.
    .flatMap((n) => {
      const many = /^(?:TAVILY|SERPER)/.test(n) ? process.env[n].split(',').filter((k) => k.trim()).length : 1;
      return many > 1 ? Array.from({ length: many }, (_, i) => `${n} #${i + 1}`) : [n];
    }).sort();
}

export function keyReport(now = Date.now()) {
  const providers = {};
  const warnings = [];
  for (const [provider, prefix] of Object.entries(PROVIDERS)) {
    const keys = configured(prefix).map((name) => ({ name, state: stateOf(events.get(name) ?? [], now) }));
    const bad = keys.filter((k) => k.state !== 'ok');
    providers[provider] = { keys: keys.length, working: keys.length - bad.length, trouble: bad };
    if (!bad.length) continue;
    const what = bad.map((k) => `${k.name} ${k.state === 'dead' ? 'has used up its allowance or is refused' : 'keeps hitting its limit'}`).join(', ');
    warnings.push(`${provider}: ${what}. ${keys.length - bad.length ? `${keys.length - bad.length} other key(s) still work.` : `No ${provider} key is working.`} Add another ${provider} key on Render.`);
  }
  return { status: warnings.length ? 'warning' : 'ok', warnings, providers };
}
