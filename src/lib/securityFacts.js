// Fact answers for SECURITY_REVIEW questions about a named package release.
//  1. A named advisory (GHSA id, or CVE id with a package and version): is the
//     version inside the advisory's affected range? (OSV, free, no key)
//  2. A package release (purl, name==version, name@version): its known
//     vulnerabilities from OSV, duplicates collapsed by CVE.
//  3. A Composer package checked "against FriendsOfPHP/security-advisories
//     commit X": the advisory files at that commit, matched by version range.
// Anything else returns null and goes to the general reviewer.
import {
  extractGhsaIds, fetchOsvVuln, queryOsvPackage, compareVersions, isVersionAffected,
  fixedVersions, osvSeverity, osvCves,
} from './osvLookup.js';
import { BoundedCache } from './boundedCache.js';

const TIMEOUT_MS = 8000;

async function getText(url, headers = {}) {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { status: res.status, text: null };
    return { status: res.status, text: await res.text() };
  } catch {
    return { status: 0, text: null };
  }
}

const PURL_ECOSYSTEM = {
  pypi: 'PyPI', npm: 'npm', gem: 'RubyGems', maven: 'Maven', golang: 'Go', cargo: 'crates.io',
  nuget: 'NuGet', composer: 'Packagist', hex: 'Hex', pub: 'Pub',
};

export function parsePurl(text) {
  const m = String(text).match(/pkg:([a-z]+)\/([^\s@?#"'`]+)@([^\s?#"'`,)]+)/i);
  if (!m) return null;
  const type = m[1].toLowerCase();
  const version = m[3].replace(/[.?!:;]+$/, '');
  let name = decodeURIComponent(m[2]);
  if (type === 'maven') name = name.replace('/', ':');
  return { purl: `pkg:${type}/${m[2]}@${version}`, ecosystem: PURL_ECOSYSTEM[type] ?? null, name, version };
}

// "werkzeug==0.15.4", "@scope/pkg@0.70.0", "lodash@4.17.20"
export function parseNamedRelease(text) {
  const t = String(text);
  // Source code (Solidity, JS, Python) uses == for comparisons, not releases.
  if (/pragma solidity|\bfunction\s*\w*\s*\(|\bdef\s+\w+\s*\(|[;{}]\s*\n/.test(t)) return null;
  let m = t.match(/\b([A-Za-z][A-Za-z0-9._-]*)==(\d+\.\d[\w.+-]*)/);
  if (m) return { name: m[1], version: m[2].replace(/\.$/, ''), ecosystem: 'PyPI' };
  m = t.match(/(@[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*)@(v?\d[\w.+-]*)/i);
  if (m) return { name: m[1], version: m[2].replace(/\.$/, ''), ecosystem: 'npm' };
  return null;
}

function versionAfterName(text, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = String(text).match(new RegExp(`${esc}(?:\\s*==\\s*|@|\\s+v?|,?\\s+version\\s+)(v?\\d[\\w.+-]*)`, 'i'));
  return m ? m[1].replace(/\.$/, '') : null;
}

// Collapse OSV records that are the same issue (shared CVE or listed as aliases).
export function collapseVulns(vulns) {
  const groups = [];
  for (const v of vulns) {
    const keys = new Set([v.id, ...(v.aliases ?? [])].map((k) => k.toUpperCase()));
    const hit = groups.find((g) => [...keys].some((k) => g.keys.has(k)));
    if (hit) { keys.forEach((k) => hit.keys.add(k)); hit.records.push(v); } else groups.push({ keys, records: [v] });
  }
  return groups.map((g) => {
    const primary = g.records.find((r) => r.id.startsWith('GHSA-')) ?? g.records[0];
    const cves = [...g.keys].filter((k) => k.startsWith('CVE-'));
    return {
      id: primary.id,
      cve: cves[0] ?? null,
      aliases: [...g.keys].filter((k) => k !== primary.id.toUpperCase()),
      severity: g.records.map(osvSeverity).find(Boolean) ?? null,
      title: primary.summary ?? g.records.map((r) => r.summary).find(Boolean) ?? null,
      fixed: fixedVersions(g.records.flatMap((r) => r.affected ?? [])),
    };
  });
}

async function releaseExists({ ecosystem, name, version }) {
  if (ecosystem === 'PyPI') {
    const r = await getText(`https://pypi.org/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`);
    return r.status === 200 ? true : r.status === 404 ? false : null;
  }
  if (ecosystem === 'npm') {
    const r = await getText(`https://registry.npmjs.org/${name.replace('/', '%2F')}/${encodeURIComponent(version)}`);
    return r.status === 200 ? true : r.status === 404 ? false : null;
  }
  return null;
}

function inventorySentence(label, list, sourceLabel) {
  const n = list.length;
  if (n === 0) return null;
  const shown = list.slice(0, 8).map((v) => {
    const bits = [v.id];
    if (v.cve && v.cve !== v.id) bits.push(v.cve);
    if (v.severity) bits.push(v.severity);
    const fix = v.fixed.length ? `, fixed in ${v.fixed.join(' / ')}` : '';
    return `${bits.join(', ')}: ${v.title ?? 'untitled'}${fix}`;
  });
  return `Insecure. ${label} has ${n} known vulnerabilit${n === 1 ? 'y' : 'ies'} (vulnerability_count = ${n}) in ${sourceLabel}: ${shown.join('; ')}${n > 8 ? `; and ${n - 8} more` : ''}.`;
}

async function osvInventory(pkg) {
  const label = `${pkg.name} ${pkg.version}`;
  const query = pkg.purl ? { purl: pkg.purl } : pkg;
  // Long advisory lists can pass the 5 s cap on a slow moment, so try once more.
  const raw = (await queryOsvPackage(query)) ?? (await queryOsvPackage(query));
  if (raw === null) return null;
  const list = collapseVulns(raw);
  const records = list.map((v) => ({ id: v.id, cve: v.cve, severity: v.severity, title: v.title, fixed: v.fixed }));
  // "the exact GHSA id for mlflow: "MLflow has Weak Password Requirements""
  const quoted = [...String(pkg.question ?? '').matchAll(/["“]([^"”]{8,200})["”]/g)].map((m) => m[1].toLowerCase());
  const titled = quoted.length ? list.find((v) => v.title && quoted.some((q) => v.title.toLowerCase().includes(q) || q.includes(v.title.toLowerCase()))) : null;
  if (titled) {
    const sev = titled.severity ? ` Severity: ${titled.severity}.` : '';
    const fix = titled.fixed.length ? ` Fixed in ${titled.fixed.join(' / ')}.` : '';
    return {
      verdict: 'Affected',
      summary: `${titled.id}${titled.cve ? ` (${titled.cve})` : ''} is the advisory "${titled.title}", and ${label} is inside its affected range.${sev}${fix} In all, OSV lists ${list.length} known vulnerabilit${list.length === 1 ? 'y' : 'ies'} for ${label}.`,
      vulnerabilities: { vulnerability_count: list.length, records },
    };
  }
  if (list.length > 0) {
    const fixes = list.flatMap((v) => v.fixed).filter((f) => compareVersions(f, pkg.version) > 0);
    const upgrade = fixes.length ? ` Upgrade to ${fixes.sort(compareVersions).pop()} or later to clear all of them.` : '';
    return {
      verdict: 'Insecure',
      summary: `${inventorySentence(label, list, 'the OSV vulnerability database')}${upgrade}`,
      vulnerabilities: { vulnerability_count: list.length, records },
    };
  }
  const exists = await releaseExists(pkg);
  if (exists === false) {
    return {
      verdict: 'Not found',
      summary: `Not found. ${pkg.name} ${pkg.version} is not a published release on ${pkg.ecosystem}, so there is nothing to review; OSV has no advisories for it (vulnerability_count = 0). Check the package name and version.`,
      vulnerabilities: { vulnerability_count: 0, records: [] },
    };
  }
  return {
    verdict: 'Secure',
    summary: `Secure. ${label}${pkg.ecosystem ? ` (${pkg.ecosystem})` : ''} has no known vulnerabilities in the OSV vulnerability database today (vulnerability_count = 0). This covers published advisories for this release only, not its dependencies or how it is used.`,
    vulnerabilities: { vulnerability_count: 0, records: [] },
  };
}

async function advisoryCheck(text, ids) {
  const vuln = await fetchOsvVuln(ids[0]);
  if (!vuln) return null;
  const entries = (vuln.affected ?? []).filter((a) => a.package?.name);
  const named = entries.filter((a) => versionAfterName(text, a.package.name));
  const use = named.length ? named : [];
  if (!use.length) return null;
  const name = use[0].package.name;
  const version = versionAfterName(text, name);
  const affected = isVersionAffected(use, version);
  const fixed = fixedVersions(use);
  const cves = osvCves(vuln);
  const sev = osvSeverity(vuln);
  const idLabel = [vuln.id, ...cves].join(' / ');
  const fixText = fixed.length ? ` Fixed in ${fixed.join(' / ')}.` : ' No fixed release is listed.';
  const sevText = sev ? ` Severity: ${sev}.` : ' Severity: not rated in the advisory.';
  const title = vuln.summary ? ` (${vuln.summary})` : '';
  const askTP = /true positive|false positive|alert valid|is the alert|real issue/i.test(text);
  if (affected) {
    const higher = fixed.filter((f) => compareVersions(f, version) > 0).sort(compareVersions);
    return {
      verdict: askTP ? 'True positive' : 'Affected',
      summary: `${askTP ? 'True positive' : 'Affected'}. ${name} ${version} is inside the affected range of ${idLabel}${title}.${sevText}${fixText}${higher.length ? ` Upgrade to ${higher[0]} or later.` : ''} Source: OSV record ${vuln.id}.`,
      vulnerabilities: { vulnerability_count: 1, records: [{ id: vuln.id, cve: cves[0] ?? null, severity: sev, title: vuln.summary ?? null, fixed }] },
    };
  }
  return {
    verdict: askTP ? 'False positive' : 'Not affected',
    summary: `${askTP ? 'False positive' : 'Not affected'}. ${name} ${version} is outside the affected range of ${idLabel}${title}.${fixText}${sevText} Source: OSV record ${vuln.id}.`,
    vulnerabilities: { vulnerability_count: 0, records: [] },
  };
}

// ---- FriendsOfPHP/security-advisories at a fixed commit ----
const treeCache = new BoundedCache('securityTree');
async function fopTree(commit) {
  if (treeCache.has(commit)) return treeCache.get(commit);
  const headers = { accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const r = await getText(`https://api.github.com/repos/FriendsOfPHP/security-advisories/git/trees/${commit}?recursive=1`, headers);
  if (!r.text) return null;
  const paths = JSON.parse(r.text).tree.filter((x) => x.type === 'blob').map((x) => x.path);
  treeCache.set(commit, paths);
  return paths;
}

export function parseAdvisoryYaml(text) {
  const lines = String(text).split(/\r?\n/);
  const out = { title: null, link: null, cve: null, branches: [] };
  let branch = null;
  let inVersions = false;
  const unq = (s) => s.trim().replace(/^['"]|['"]$/g, '');
  for (const line of lines) {
    const top = line.match(/^(title|link|cve):\s*(.*)$/);
    if (top) { out[top[1]] = unq(top[2]) || null; inVersions = false; continue; }
    const b = line.match(/^ {4}(\S[^:]*):\s*$/);
    if (b) { branch = { name: unq(b[1]), versions: [] }; out.branches.push(branch); inVersions = false; continue; }
    const v = line.match(/^\s+versions:\s*(.*)$/);
    if (v && branch) {
      const rest = v[1].trim();
      if (rest.startsWith('[')) {
        branch.versions = rest.replace(/^\[|\]$/g, '').split(',').map(unq).filter(Boolean);
        inVersions = false;
      } else inVersions = true;
      continue;
    }
    const item = line.match(/^\s+-\s*(.+)$/);
    if (item && inVersions && branch) { branch.versions.push(unq(item[1])); continue; }
    if (/^\s+\w+:/.test(line)) inVersions = false;
  }
  return out;
}

function meets(version, constraint) {
  const m = constraint.trim().match(/^(>=|<=|>|<|==|=)?\s*v?(.+)$/);
  if (!m) return false;
  const c = compareVersions(version, m[2]);
  switch (m[1] ?? '==') {
    case '>=': return c >= 0;
    case '>': return c > 0;
    case '<=': return c <= 0;
    case '<': return c < 0;
    default: return c === 0;
  }
}

export function advisoryMatches(adv, version) {
  return adv.branches.some((b) => b.versions.length > 0 && b.versions.every((c) => meets(version, c)));
}

async function friendsOfPhpInventory(text) {
  const commit = String(text).match(/\b([0-9a-f]{40})\b/i)?.[1];
  const pkg = String(text).match(/\b([a-z0-9][\w.-]*\/[a-z0-9][\w.-]*)@(v?\d[\w.+-]*)/i)
    ?? String(text).match(/\b([a-z0-9][\w.-]*\/[a-z0-9][\w.-]*)\s+v?(\d[\w.+-]*)/i);
  if (!commit || !pkg) return null;
  const name = pkg[1].toLowerCase();
  const version = pkg[2].replace(/\.$/, '');
  const paths = await fopTree(commit);
  if (!paths) return null;
  const files = paths.filter((p) => p.toLowerCase().startsWith(`${name}/`) && /\.ya?ml$/.test(p));
  const advisories = [];
  for (const f of files) {
    const r = await getText(`https://raw.githubusercontent.com/FriendsOfPHP/security-advisories/${commit}/${f}`);
    if (r.text) advisories.push({ file: f, ...parseAdvisoryYaml(r.text) });
  }
  const hits = advisories.filter((a) => advisoryMatches(a, version));
  const seen = new Set();
  const records = [];
  for (const a of hits) {
    const key = a.cve ? a.cve.toUpperCase() : a.file;
    if (seen.has(key)) continue;
    seen.add(key);
    records.push({ id: a.cve ?? a.file.split('/').pop().replace(/\.ya?ml$/, ''), cve: a.cve, title: a.title, severity: null, link: a.link, file: a.file });
  }
  const n = records.length;
  const src = `FriendsOfPHP/security-advisories at commit ${commit.slice(0, 12)} (${files.length} advisory file${files.length === 1 ? '' : 's'} for ${name})`;
  const list = records.map((r) => `${r.cve ?? r.file}: ${r.title}`).join('; ');
  const summary = n
    ? `vulnerability_count = ${n}. ${name} ${version} falls in the declared affected versions of ${n} advisor${n === 1 ? 'y' : 'ies'} in ${src}: ${list}. Duplicate CVEs counted once; severity is not recorded in this source, so it stays null. Direct package only, no deployed-safety verdict.`
    : `vulnerability_count = 0. ${name} ${version} is outside the declared affected versions of every advisory in ${src}. Direct package only, no deployed-safety verdict.`;
  return {
    verdict: n ? 'Insecure' : 'Secure',
    summary,
    vulnerabilities: { vulnerability_count: n, records },
  };
}

export async function answerSecurityFacts(text) {
  const t = String(text ?? '');
  if (/friendsofphp\/security-advisories/i.test(t)) {
    const r = await friendsOfPhpInventory(t);
    if (r) return { ...r, method: 'Matched the package version against the advisory files at the named commit.' };
  }
  const ids = extractGhsaIds(t);
  if (ids.length) {
    const r = await advisoryCheck(t, ids);
    if (r) return { ...r, method: 'Checked the version against the advisory\'s affected ranges in OSV.' };
  }
  const purl = parsePurl(t);
  const named = purl ?? parseNamedRelease(t);
  if (named) {
    const cve = t.match(/\bCVE-\d{4}-\d{4,}\b/i)?.[0]?.toUpperCase();
    if (cve) {
      const raw = await queryOsvPackage(named.purl ? { purl: named.purl } : named);
      if (raw) {
        const hit = raw.find((v) => [v.id, ...(v.aliases ?? [])].some((a) => a.toUpperCase() === cve));
        if (hit) return advisoryCheck(`${t} ${hit.id}`, [hit.id]).then((r) => r && { ...r, method: 'Found the CVE among the release\'s OSV records.' });
        return {
          verdict: 'Not affected',
          summary: `Not affected. ${cve} is not among the known vulnerabilities OSV lists for ${named.name} ${named.version}.`,
          vulnerabilities: { vulnerability_count: 0, records: [] },
          method: 'Searched the release\'s OSV records for the CVE.',
        };
      }
    }
    const r = await osvInventory({ ...named, question: t });
    if (r) return { ...r, method: 'Listed the release\'s known vulnerabilities in OSV.' };
  }
  return null;
}
