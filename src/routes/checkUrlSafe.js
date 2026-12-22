// URL_SAFE signal endpoint. Given a URL or domain, checks it against free,
// keyless threat lists and says which ones list it: Cloudflare's malware and
// phishing DNS filter, AdGuard DNS, the OpenPhish feed and the CERT Polska
// Warning List. VirusTotal and URLhaus are added when their keys are set.
// A question that carries an already-completed list lookup is answered from it.

import { Router } from 'express';
import { respondUnusableInput, quoteParam } from '../lib/unusableInput.js';
import { firstUsableValue } from '../lib/entityExtract.js';
import { parsePublicUrl as parsePublicUrlGuarded } from '../lib/ssrfGuard.js';
import {
  resolvesPublicly, checkCloudflareSecurity, checkAdGuard, checkOpenPhish, checkCertPl,
  checkUrlhausWithKey, checkSpamhausDrop, parseSuppliedLookup, isReservedExampleHost, isIpAddress, parseBlocklistExcerpt,
} from '../lib/urlThreatFeeds.js';
import { redFlags } from '../lib/phishingSignals.js';

const router = Router();

const VIRUSTOTAL_BASE = 'https://www.virustotal.com/api/v3/urls';
const VIRUSTOTAL_TIMEOUT_MS = 10_000;
const MAX_INPUT_CHARS = 2000;

class UrlSafeCheckError extends Error {}

// VirusTotal: free tier if key available
async function checkVirusTotal(url) {
  const vt_key = process.env.VIRUSTOTAL_API_KEY;
  if (!vt_key) return { checked: false, reason: 'VirusTotal key not configured' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VIRUSTOTAL_TIMEOUT_MS);
  try {
    // VirusTotal requires URL to be analyzed, use a simple hash submission approach
    const encodedUrl = encodeURIComponent(url);
    const res = await fetch(`${VIRUSTOTAL_BASE}/?url=${encodedUrl}`, {
      signal: controller.signal,
      headers: {
        'x-apikey': vt_key,
        'User-Agent': 'Mozilla/5.0 (compatible; TelegraphTxLensBot/1.0; +https://telegraphprotocol.com)',
      },
    });
    if (res.status === 404) return { checked: true, flagged: false, detection_count: 0, detection_ratio: '0/0' };
    if (!res.ok) throw new UrlSafeCheckError(`VirusTotal request failed with status ${res.status}`);

    const data = await res.json();
    if (data.data && data.data.attributes) {
      const stats = data.data.attributes.last_analysis_stats || {};
      const malicious = stats.malicious || 0;
      const suspicious = stats.suspicious || 0;
      const total = (stats.malicious || 0) + (stats.suspicious || 0) + (stats.undetected || 0) + (stats.harmless || 0);
      const detection_count = malicious + suspicious;
      const flagged = detection_count > 0;

      return {
        checked: true,
        flagged,
        detection_count,
        detection_ratio: `${detection_count}/${total || 'unknown'}`,
        malicious: malicious,
        suspicious: suspicious,
      };
    }
    return { checked: true, flagged: false, detection_count: 0, detection_ratio: '0/0' };
  } catch (err) {
    if (err instanceof UrlSafeCheckError) return { checked: false, reason: err.message };
    if (err.name === 'AbortError') return { checked: false, reason: 'VirusTotal did not respond in time' };
    return { checked: false, reason: `VirusTotal check failed: ${err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

const LIST_SCOPE = {
  'Cloudflare 1.1.1.2 malware and phishing DNS filter': 'malware and phishing',
  'AdGuard DNS blocklist': 'malware, phishing and tracking',
  'OpenPhish community phishing feed': 'phishing',
  'CERT Polska Warning List': 'phishing and fraud',
  'URLhaus (abuse.ch)': 'malware distribution',
  'Spamhaus DROP list': 'hijacked or criminal IP ranges',
  VirusTotal: 'multi-engine URL scan',
};

function joinNames(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function noneOf(n) {
  return n === 1 ? 'the one source checked does not list it' : `none of the ${n} sources checked lists it`;
}

function fmtInt(n) {
  return Number(n).toLocaleString('en-US');
}

// Answer for a question that already carries a completed list lookup.
function suppliedLookupAnswer(lookup, host) {
  const n = lookup.hits.length;
  const scope = `${lookup.listName}${lookup.snapshot ? ` snapshot dated ${lookup.snapshot}` : ''}, all ${fmtInt(lookup.total)} active records searched`;
  if (n === 0) {
    return {
      verdict: 'Not flagged',
      summary: `Count: 0. No exact match for ${joinNames(lookup.keys)} in the supplied lookup (${scope}). `
        + `So 0 flagging databases list ${host} in this source. This covers that one list only, not every threat feed.`,
      detection_count: 0,
    };
  }
  const details = lookup.hits.map(([k, v]) => {
    const parts = [k];
    if (v && typeof v === 'object') {
      if (v.RegisterPositionId) parts.push(`entry ${v.RegisterPositionId}`);
      if (v.InsertDate) parts.push(`added ${String(v.InsertDate).slice(0, 10)}`);
      if ('DeleteDate' in v) parts.push(v.DeleteDate ? `removed ${String(v.DeleteDate).slice(0, 10)}` : 'still active');
    }
    return parts.join(', ');
  });
  return {
    verdict: 'Unsafe',
    summary: `Count: 1. ${host} is listed in the supplied lookup (${scope}): ${details.join('; ')}. `
      + `So 1 flagging database (${lookup.listName}, a ${LIST_SCOPE[lookup.listName] ?? 'threat'} warning list) lists this hostname. `
      + 'This is a list entry, not a check of the page contents.',
    detection_count: 1,
  };
}

// Answer for a question that already carries the part of a blocklist around the host.
function blocklistExcerptAnswer(x, host) {
  const source = `${x.listName} of ${x.date}${x.commit ? ` (commit ${x.commit})` : ''}, ${fmtInt(x.total)} domains`;
  if (x.listed) {
    return {
      verdict: 'Unsafe',
      summary: `Blocked. ${host} is present in the ${source}. That list is the source that flags it.`,
      detection_count: 1,
    };
  }
  return {
    verdict: 'Not flagged',
    summary: `Not blocked. ${host} is not in the ${source}: the sorted list goes from ${x.before} straight to ${x.after}, with no entry for ${host} between them. `
      + `So this list does not flag it. That covers this one list on that date, not every blocklist.`,
    detection_count: 0,
  };
}

function buildVerdict({ host, exists, reserved, isIp, checks, assumedClean, flags }) {
  const done = checks.filter((c) => c && c.checked);
  const flagged = done.filter((c) => c.flagged);
  const clean = done.filter((c) => !c.flagged);
  const failed = checks.filter((c) => c && !c.checked);
  const failNote = failed.length ? ` Could not reach: ${joinNames(failed.map((c) => c.name))}.` : '';
  const listed = (c) => {
    if (c.match && c.match !== host) return `${c.name} (lists ${c.match}${c.sblid ? `, ${c.sblid}` : ''}, ${LIST_SCOPE[c.name]})`;
    if (c.detection_ratio) return `${c.name} (${c.detection_ratio} engines)`;
    return `${c.name} (${LIST_SCOPE[c.name] ?? 'threat list'})`;
  };

  if (done.length === 0) {
    return {
      verdict: 'Unknown',
      confidence: 0.3,
      summary: `Unknown. None of the threat lists could be reached for ${host} right now.${failNote}`,
      detection_count: 0,
    };
  }
  if (flagged.length > 0) {
    const notList = clean.length ? ` Not listed by: ${joinNames(clean.map((c) => c.name))}.` : '';
    const dns = exists === false ? ' The name does not resolve in normal public DNS at the moment.' : '';
    return {
      verdict: 'Unsafe',
      confidence: flagged.length >= 2 ? 0.9 : 0.8,
      summary: `Unsafe. ${host} is flagged by ${flagged.length} of ${done.length} sources checked: ${joinNames(flagged.map(listed))}.${notList}${dns}${failNote}`,
      detection_count: flagged.length,
    };
  }
  const names = joinNames(done.map((c) => c.name));
  if (flags.length) {
    const notLive = exists === false ? ' The name does not resolve in public DNS right now, which does not make it trustworthy.' : '';
    return {
      verdict: 'Suspicious',
      confidence: 0.75,
      summary: `Suspicious. Do not treat ${host} as safe: ${flags.join('; ')}. No list names it yet (checked ${names}), but new phishing pages are often not listed.${notLive}${failNote}`,
      detection_count: 0,
    };
  }
  if (assumedClean) {
    return {
      verdict: 'Not flagged',
      confidence: 0.65,
      summary: `Not flagged. The supplied lookup found no threat matches, and ${noneOf(done.length)}: ${names}. A clean result means no known reports, it does not prove the page is harmless.${failNote}`,
      detection_count: 0,
    };
  }
  if (reserved) {
    return {
      verdict: 'Not flagged',
      confidence: 0.85,
      summary: `Not flagged. ${host} is a reserved example domain (RFC 2606, kept by IANA for documentation), not a real site, and ${noneOf(done.length)}: ${names}.${failNote}`,
      detection_count: 0,
    };
  }
  if (isIp) {
    return {
      verdict: 'Not flagged',
      confidence: 0.55,
      summary: `Not flagged. ${host} is an IP address and ${noneOf(done.length)}: ${names}. DNS blocklists list names, not IP addresses, so they do not apply here.${failNote}`,
      detection_count: 0,
    };
  }
  if (exists === false) {
    return {
      verdict: 'Not flagged',
      confidence: 0.75,
      summary: `Not flagged. ${host} does not exist in public DNS (no such domain, so it is not registered or not in use), and ${noneOf(done.length)}: ${names}. There is no live site at this address to be harmful.${failNote}`,
      detection_count: 0,
    };
  }
  return {
    verdict: 'Safe',
    confidence: 0.7,
    summary: `Safe. ${host} is not flagged by any of the ${done.length} sources checked: ${names}. No known reports, which does not prove a page is harmless.${failNote}`,
    detection_count: 0,
  };
}

async function handleUrlSafe(req, res) {
  const params = req.method === 'GET' ? req.query : req.body;
  const rawInput = firstUsableValue(
    params?.url, params?.link, params?.website, params?.target,
    params?.query, params?.q, params?.question, params?.text, params?.input,
  );

  if (!rawInput) {
    return respondUnusableInput(
      res,
      'I cannot check a URL because none was supplied. Pass the URL as the url parameter (including http:// or https://) and I will report whether it is flagged as unsafe.',
    );
  }

  const text = String(rawInput).trim().slice(0, MAX_INPUT_CHARS);
  const urlMatch = text.match(/https?:\/\/[^\s"'<>]+/i);
  const ipMatch = !urlMatch && text.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
  const bareDomainMatch = !urlMatch && !ipMatch && text.match(/\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\b/i);
  const candidate = urlMatch ? urlMatch[0] : (ipMatch ? ipMatch[0] : (bareDomainMatch ? bareDomainMatch[0] : text));

  let parsed;
  try {
    parsed = parsePublicUrlGuarded(
      candidate.includes('://') ? candidate : `http://${candidate}`,
      UrlSafeCheckError,
      'checked',
    );
  } catch (err) {
    return respondUnusableInput(res, `${quoteParam(rawInput)} does not resolve to a valid URL: ${err.message}.`);
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const excerpt = parseBlocklistExcerpt(text, host);
  if (excerpt) {
    const r = blocklistExcerptAnswer(excerpt, host);
    return res.json({
      query: parsed.href,
      status: 'ok',
      summary: r.summary,
      confidence: 0.9,
      canonical: ['url-safe', 'supplied', host].join(':'),
      verdict: r.verdict,
      detection_count: r.detection_count,
      source: excerpt.listName,
      snapshot: excerpt.date,
      checked_at: new Date().toISOString(),
    });
  }
  const lookup = parseSuppliedLookup(text);
  if (lookup) {
    const r = suppliedLookupAnswer(lookup, host);
    return res.json({
      query: parsed.href,
      status: 'ok',
      summary: r.summary,
      confidence: 0.9,
      canonical: ['url-safe', 'supplied', host].join(':'),
      verdict: r.verdict,
      detection_count: r.detection_count,
      flagging_database_count: r.detection_count,
      source: lookup.listName,
      snapshot: lookup.snapshot,
      checked_at: new Date().toISOString(),
    });
  }

  const isIp = isIpAddress(host);
  const reserved = isReservedExampleHost(host);
  const [dns, cloudflare, adguard, openphish, certpl, urlhaus, virustotal, drop] = await Promise.all([
    isIp ? Promise.resolve({ checked: false }) : resolvesPublicly(host),
    isIp ? null : checkCloudflareSecurity(host),
    isIp ? null : checkAdGuard(host),
    checkOpenPhish(host),
    isIp ? null : checkCertPl(host),
    checkUrlhausWithKey(parsed.href),
    checkVirusTotal(parsed.href),
    isIp ? checkSpamhausDrop(host) : null,
  ]);
  const vt = virustotal.checked
    ? { name: 'VirusTotal', checked: true, flagged: virustotal.flagged, detection_ratio: virustotal.detection_ratio }
    : null;
  const checks = [cloudflare, adguard, openphish, certpl, drop, urlhaus, vt].filter(Boolean);
  const assumedClean = /returned no threat matches|no threat matches/i.test(text);

  const { verdict, confidence, summary, detection_count } = buildVerdict({
    host, exists: dns.checked ? dns.exists : null, reserved, isIp, checks, assumedClean, flags: isIp ? [] : redFlags(parsed),
  });

  // "Can an HTTP status clear it from blocklists?" needs that answered first.
  const statusQuestion = /http status/i.test(text) && /blocklist|blacklist/i.test(text) && /\b(?:clear|prove|enough|rule out)/i.test(text);
  const lead = statusQuestion
    ? 'No. An HTTP status only shows that a server answered a request. It says nothing about whether a DNS blocklist names the host, so the lists have to be checked directly. '
    : '';

  res.json({
    query: parsed.href,
    status: 'ok',
    summary: `${lead}${summary}`,
    confidence,
    canonical: ['url-safe', host].join(':'),
    verdict,
    detection_count,
    flagged_by: checks.filter((c) => c.checked && c.flagged).map((c) => c.name),
    sources_checked: checks.filter((c) => c.checked).map((c) => c.name),
    domain_exists: dns.checked ? dns.exists : null,
    urlhaus_flagged: urlhaus?.checked ? urlhaus.flagged : null,
    virustotal_detections: virustotal.checked ? virustotal.detection_ratio : null,
    checked_at: new Date().toISOString(),
  });
}

router.get('/', (req, res) => handleUrlSafe(req, res));
router.post('/', (req, res) => handleUrlSafe(req, res));

export default router;
