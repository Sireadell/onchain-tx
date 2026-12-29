// Answers "latest version of a software package" questions from the public registry.
// Returns null for anything else, so the existing parcel logic still handles it.

const NAME = '(@[a-z0-9-~][a-z0-9-._~]*/[a-z0-9-~][a-z0-9-._~]*|[A-Za-z0-9][A-Za-z0-9._-]*)';
const ECO = { npm: 'npm', node: 'npm', 'node.js': 'npm', pypi: 'PyPI', pip: 'PyPI', python: 'PyPI' };
const E = '(npm|node\\.js|node|pypi|pip|python)';
const PATTERNS = [
  { re: new RegExp(`\\b${E}\\s+(?:package|library|module)\\s+(?:called\\s+|named\\s+)?["'\`]?${NAME}`, 'i'), eco: 1, name: 2 },
  { re: new RegExp(`\\b${E}\\s+(?:release|version)\\s+of\\s+["'\`]?${NAME}`, 'i'), eco: 1, name: 2 },
  { re: new RegExp(`\\b(?:version|release)\\s+of\\s+(?:the\\s+)?["'\`]?${NAME}["'\`]?\\s+(?:package\\s+)?(?:on|in|from)\\s+${E}\\b`, 'i'), eco: 2, name: 1 },
  { re: new RegExp(`${NAME}["'\`]?(?:'s)?\\s+(?:latest|current|newest)\\s+(?:version|release)\\s+(?:on|in)\\s+${E}\\b`, 'i'), eco: 2, name: 1 },
];

export function parseSoftwarePackage(question) {
  const q = String(question || '');
  if (!/\b(latest|current|newest|most recent)\b/i.test(q)) return null;
  for (const p of PATTERNS) {
    const m = p.re.exec(q);
    if (!m) continue;
    const name = m[p.name].replace(/[.]+$/, '');
    const registry = ECO[m[p.eco].toLowerCase()];
    return { registry, name: registry === 'npm' ? name.toLowerCase() : name };
  }
  return null;
}

export async function answerSoftwarePackage(question, fetchImpl = fetch) {
  const p = parseSoftwarePackage(question);
  if (!p) return null;
  const url = p.registry === 'npm'
    ? `https://registry.npmjs.org/${p.name.replace('/', '%2F')}/latest`
    : `https://pypi.org/pypi/${encodeURIComponent(p.name)}/json`;
  const base = { ...p, source: url, checkedAt: new Date().toISOString() };
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
    if (res.status === 404) return { ...base, version: null, answer: `No package named ${p.name} was found on ${p.registry}.` };
    if (!res.ok) throw new Error(`registry returned ${res.status}`);
    const body = await res.json();
    const version = p.registry === 'npm' ? body.version : body.info && body.info.version;
    if (!version) throw new Error('no version in registry reply');
    return { ...base, version, answer: `The latest version of ${p.name} on ${p.registry} is ${version}.` };
  } catch (err) {
    return { ...base, version: null, answer: `Could not verify the latest version of ${p.name} on ${p.registry}: ${err.message}.` };
  }
}

