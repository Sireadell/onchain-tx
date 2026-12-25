// Free, keyless threat lists for URL_SAFE.
// - Cloudflare 1.1.1.1 (plain) tells whether the name exists at all.
// - Cloudflare 1.1.1.2 (malware and phishing filter) and AdGuard DNS answer a
//   blocked name with a sinkhole address, so a sinkhole answer means listed.
// - OpenPhish community feed and the CERT Polska Warning List are plain text
//   lists, downloaded and cached.

import { estimateBytes } from './boundedCache.js';

const DNS_TIMEOUT_MS = 6_000;
const FEED_TIMEOUT_MS = 20_000;
const OPENPHISH_URL = 'https://openphish.com/feed.txt';
const CERTPL_URL = 'https://hole.cert.pl/domains/v2/domains.txt';
const OPENPHISH_TTL_MS = 60 * 60 * 1000;
const CERTPL_TTL_MS = 6 * 60 * 60 * 1000;
const SINKHOLES = new Set(['0.0.0.0', '94.140.14.33', '94.140.14.35', '::']);

const RESERVED_SUFFIXES = ['example', 'test', 'invalid', 'localhost'];
const RESERVED_NAMES = ['example.com', 'example.net', 'example.org'];

export function isReservedExampleHost(host) {
  const h = String(host).toLowerCase().replace(/\.$/, '');
  if (RESERVED_NAMES.some((n) => h === n || h.endsWith(`.${n}`))) return true;
  const tld = h.split('.').pop();
  return RESERVED_SUFFIXES.includes(tld);
}

export function isIpAddress(host) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
}

async function fetchWithTimeout(url, ms, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function dohJson(base, name) {
  const res = await fetchWithTimeout(
    `${base}?name=${encodeURIComponent(name)}&type=A`,
    DNS_TIMEOUT_MS,
    { headers: { accept: 'application/dns-json' } },
  );
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.json();
}

function aRecords(json) {
  return (json?.Answer ?? []).filter((a) => a.type === 1).map((a) => a.data);
}

// Does the name exist in public DNS? true, false, or null when the check failed.
export async function resolvesPublicly(host) {
  try {
    const j = await dohJson('https://cloudflare-dns.com/dns-query', host);
    if (j.Status === 3) return { checked: true, exists: false };
    return { checked: true, exists: j.Status === 0, addresses: aRecords(j) };
  } catch (err) {
    return { checked: false, reason: err.message };
  }
}

async function dnsFilter(name, base, host) {
  try {
    const j = await dohJson(base, host);
    const ips = aRecords(j);
    const blocked = ips.length > 0 && ips.every((ip) => SINKHOLES.has(ip));
    return { name, checked: true, flagged: blocked };
  } catch (err) {
    return { name, checked: false, reason: err.message };
  }
}

export const checkCloudflareSecurity = (host) =>
  dnsFilter('Cloudflare 1.1.1.2 malware and phishing DNS filter', 'https://security.cloudflare-dns.com/dns-query', host);
export const checkAdGuard = (host) =>
  dnsFilter('AdGuard DNS blocklist', 'https://dns.adguard-dns.com/resolve', host);

// Not a BoundedCache: the last good copy of each list is kept past its age on
// purpose, to answer from when a new download fails. Three lists, no more.
const cache = new Map();
const sizesLogged = new Set();
// Tests only: forget downloaded lists.
export function resetFeedCacheForTests() { cache.clear(); }
const toLines = (text) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

// A list that is only searched for exact names is kept as one lowercased string,
// which costs about its file size; an array plus a Set costs several times that.
const toNameList = (text) => {
  const lines = toLines(text);
  return { size: lines.length, text: `\n${lines.join('\n').toLowerCase()}\n` };
};

async function cachedList(url, ttl, build = toLines) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  if (hit?.pending) return hit.pending;
  const pending = (async () => {
    const res = await fetchWithTimeout(url, FEED_TIMEOUT_MS, { redirect: 'follow' });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const text = await res.text();
    // The download worked, so the old copy is not needed as a fallback any
    // more. Let it go before the new one is built.
    if (hit) hit.value = undefined;
    const value = build(text);
    if (!sizesLogged.has(url)) {
      sizesLogged.add(url);
      const count = value.size ?? value.length;
      console.log(`threat list ${url}: ${count} lines, about ${(estimateBytes(value) / 1048576).toFixed(1)} MB held`);
    }
    return value;
  })();
  // `hit` keeps the old copy for the fallback; the pending entry must not.
  cache.set(url, { pending });
  try {
    const value = await pending;
    cache.set(url, { at: Date.now(), value });
    return value;
  } catch (err) {
    if (hit?.value) { cache.set(url, hit); return hit.value; }
    cache.delete(url);
    throw err;
  }
}

function hostAndParents(host) {
  const parts = host.toLowerCase().split('.');
  const out = [];
  for (let i = 0; i < parts.length - 1; i++) out.push(parts.slice(i).join('.'));
  return out;
}

export async function checkOpenPhish(host) {
  const name = 'OpenPhish community phishing feed';
  try {
    const lines = await cachedList(OPENPHISH_URL, OPENPHISH_TTL_MS);
    const h = host.toLowerCase().replace(/^www\./, '');
    const hits = lines.filter((u) => {
      try {
        const uh = new URL(u).hostname.toLowerCase().replace(/^www\./, '');
        return uh === h;
      } catch { return false; }
    });
    return { name, checked: true, flagged: hits.length > 0, matches: hits.slice(0, 3), size: lines.length };
  } catch (err) {
    return { name, checked: false, reason: err.message };
  }
}

export async function checkCertPl(host) {
  const name = 'CERT Polska Warning List';
  try {
    const list = await cachedList(CERTPL_URL, CERTPL_TTL_MS, toNameList);
    const hit = hostAndParents(host).find((h) => list.text.includes(`\n${h}\n`));
    return { name, checked: true, flagged: Boolean(hit), match: hit ?? null, size: list.size };
  } catch (err) {
    return { name, checked: false, reason: err.message };
  }
}

function ipToInt(ip) {
  return ip.split('.').reduce((acc, o) => (acc * 256) + Number(o), 0);
}

// Spamhaus DROP: free list of hijacked and criminal IPv4 ranges (one JSON object per line).
export async function checkSpamhausDrop(ip) {
  const name = 'Spamhaus DROP list';
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return null;
  try {
    const lines = await cachedList('https://www.spamhaus.org/drop/drop_v4.json', CERTPL_TTL_MS);
    const n = ipToInt(ip);
    for (const line of lines) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row.cidr) continue;
      const [base, bits] = row.cidr.split('/');
      const size = 2 ** (32 - Number(bits));
      const start = ipToInt(base);
      if (n >= start && n < start + size) {
        return { name, checked: true, flagged: true, match: row.cidr, sblid: row.sblid ?? null };
      }
    }
    return { name, checked: true, flagged: false };
  } catch (err) {
    return { name, checked: false, reason: err.message };
  }
}

// Optional: URLhaus needs an Auth-Key since 2025. Used only when one is set.
export async function checkUrlhausWithKey(url) {
  const key = process.env.URLHAUS_AUTH_KEY;
  if (!key) return null;
  const name = 'URLhaus (abuse.ch)';
  try {
    const res = await fetchWithTimeout('https://urlhaus-api.abuse.ch/v1/url/', 8_000, {
      method: 'POST',
      headers: { 'Auth-Key': key, 'content-type': 'application/x-www-form-urlencoded' },
      body: `url=${encodeURIComponent(url)}`,
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    return { name, checked: true, flagged: data.query_status === 'ok', threat: data.threat ?? null };
  } catch (err) {
    return { name, checked: false, reason: err.message };
  }
}

// A question may carry a slice of a sorted hosts blocklist, e.g. "Snapshot:
// StevenBlack unified hosts blocklist, commit 5484bc2 (2026-12-13), 90754
// domains total. Excerpt (sorted list around the queried host): a.com b.com".
// The host is on the list only if the slice contains it.
export function parseBlocklistExcerpt(text, host) {
  const m = String(text).match(/Snapshot:\s*(.+?blocklist)\b[^.]*?\(?(\d{4}-\d{2}-\d{2})\)?,?\s*([\d,]+)\s+domains total\.?\s*Excerpt[^:]*:\s*([^?]+)/is);
  if (!m) return null;
  const names = m[4].trim().toLowerCase().split(/[\s,]+/).filter((n) => /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)+$/.test(n));
  if (!names.length) return null;
  const h = host.toLowerCase();
  const commit = m[0].match(/commit\s+([0-9a-f]{7,40})/i)?.[1] ?? null;
  const before = names.filter((n) => n < h).pop() ?? null;
  const after = names.find((n) => n > h) ?? null;
  // Without a name on each side the slice may simply stop short of the host.
  if (!names.includes(h) && !(before && after)) return null;
  return { listName: m[1].trim(), date: m[2], total: Number(m[3].replace(/,/g, '')), commit, listed: names.includes(h), before, after };
}

// A question may carry an already-completed list lookup, e.g.
// "Supplied search of all 126244 active source records; null means no exact match: {...}".
export function parseSuppliedLookup(text) {
  const m = String(text).match(/supplied search of all\s+([\d,]+)\s+[^:{]*?(?:records?)[^{]*?(\{[\s\S]*\})/i);
  if (!m) return null;
  let raw = m[2].replace(/\\"/g, '"');
  let obj;
  try { obj = JSON.parse(raw); } catch {
    const end = raw.lastIndexOf('}');
    try { obj = JSON.parse(raw.slice(0, end + 1)); } catch { return null; }
  }
  const total = Number(m[1].replace(/,/g, ''));
  const entries = Object.entries(obj);
  const hits = entries.filter(([, v]) => v !== null && v !== undefined);
  const listName = /cert[\s.]*(pl|polska)|warning list/i.test(text) ? 'CERT Polska Warning List' : 'the supplied source';
  const dated = String(text).match(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[+-]\d{2}:\d{2}|Z)?)/);
  return { total, keys: entries.map(([k]) => k), hits, listName, snapshot: dated ? dated[1] : null };
}
