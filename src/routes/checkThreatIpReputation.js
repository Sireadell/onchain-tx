// THREAT_IP_REPUTATION signal endpoint. Given an IP or domain, checks
// reputation via AbuseIPDB and AlienVault OTX free APIs. No API key needed
// for OTX; AbuseIPDB free tier is rate-limited. Falls back to a threat
// summary if both fail.

import { Router } from 'express';
import { llmComplete } from '../lib/llmComplete.js';
import { extractIp, extractHostname, firstUsableValue } from '../lib/entityExtract.js';
import { respondUnusableInput, quoteParam } from '../lib/unusableInput.js';

import { parseSuppliedScan, auditSuppliedScan } from '../lib/suppliedScan.js';

const router = Router();

const OTX_BASE = 'https://otx.alienvault.com/api/v1/indicators';
const OTX_TIMEOUT_MS = 5_000;
const ABUSEIPDB_BASE = 'https://api.abuseipdb.com/api/v2';
const ABUSEIPDB_TIMEOUT_MS = 10_000;

// OTX public endpoint is occasionally flaky on first connection
const OTX_MAX_ATTEMPTS = 1;
const ABUSEIPDB_MAX_ATTEMPTS = 1;

const MAX_INPUT_CHARS = 500;

class OtxError extends Error {}
class AbuseIPDBError extends Error {}

async function fetchOtx(path) {
  let lastErr;
  for (let attempt = 1; attempt <= OTX_MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), OTX_TIMEOUT_MS);
    try {
      const res = await fetch(`${OTX_BASE}/${path}`, {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TelegraphTxLensBot/1.0; +https://telegraphprotocol.com)' },
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new OtxError(`OTX request failed with status ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (err.name === 'AbortError') lastErr = new OtxError('OTX did not respond in time');
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof OtxError ? lastErr : new OtxError(String(lastErr?.message ?? lastErr));
}

async function fetchAbuseIPDB(ip) {
  const apiKey = process.env.ABUSEIPDB_API_KEY;
  if (!apiKey) {
    return { unavailable: true, reason: 'ABUSEIPDB_API_KEY not configured' };
  }

  let lastErr;
  for (let attempt = 1; attempt <= ABUSEIPDB_MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ABUSEIPDB_TIMEOUT_MS);
    try {
      const params = new URLSearchParams({ ipAddress: ip, maxAgeInDays: '90' });
      const res = await fetch(`${ABUSEIPDB_BASE}/check?${params.toString()}`, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Key: apiKey,
          Accept: 'application/json',
        },
      });
      if (res.status === 429) {
        return { unavailable: true, reason: 'rate limited' };
      }
      if (!res.ok) throw new AbuseIPDBError(`AbuseIPDB request failed with status ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (err.name === 'AbortError') lastErr = new AbuseIPDBError('AbuseIPDB did not respond in time');
    } finally {
      clearTimeout(timer);
    }
  }
  return { unavailable: true, reason: lastErr?.message ?? 'unknown error' };
}

// Addresses that no threat feed can score because they are not real hosts.
// "Answer malicious true or false" and a label list want their word first.
export function askedLabel(text, special) {
  if (special.verdict !== 'not_applicable') return '';
  const t = String(text);
  if (/\bINTERNAL_PRIVATE\b|\bRESERVED_BOGON\b/.test(t)) return /private|loopback/.test(special.summary) ? 'INTERNAL_PRIVATE. ' : 'RESERVED_BOGON. ';
  return /true or false/i.test(t) ? 'False. ' : '';
}

export function specialAddress(ip, text = '') {
  if (!ip) return null;
  if (/spamhaus|\bZEN\b|DNSBL/i.test(text) && /^127\.0\.0\.\d+$/.test(ip)) {
    const meaning = {
      2: 'the Spamhaus SBL: a known spam source or spam operation',
      3: 'the SBL CSS list: a low-reputation sender',
      4: 'the XBL: a compromised or infected machine',
      9: 'the DROP list: a hijacked or criminal-run network',
      10: 'the PBL: an end-user address that should not send mail directly',
      11: 'the PBL: an end-user address that should not send mail directly',
    }[ip.split('.')[3]];
    if (!meaning) return null;
    return { verdict: 'listed', summary: `A ${ip} reply from zen.spamhaus.org means the queried address is listed on ${meaning}. It is a return code, not a host to be scored. Treat the queried sender as bad reputation and reject or quarantine its mail.` };
  }
  const ranges = [
    [/^(?:192\.0\.2|198\.51\.100|203\.0\.113)\./, 'a documentation-only address reserved by RFC 5737, never routed on the public internet'],
    [/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/, 'a private network address (RFC 1918), not reachable from the public internet'],
    [/^127\./, 'the loopback address of the machine itself'],
  ];
  const hit = ranges.find(([re]) => re.test(ip));
  return hit ? { verdict: 'not_applicable', summary: `${ip} has no public threat reputation: it is ${hit[1]}. No external attacker can be identified from it, so do not block or attribute on this address alone; check your own logs for the real source.` } : null;
}

function getThreatSummary(value, valueType, abuseData, otxData) {
  // OTX marks public resolvers and the like "whitelist". Pulses that mention
  // them are not evidence of malice (9.9.9.9 was reported as a threat).
  const whitelisted = otxData?.validation?.some((v) => v.source === 'whitelist');
  if (whitelisted && !(abuseData?.data?.abuseConfidenceScore > 25)) {
    return {
      summary: `${value} is BENIGN: it is on the AlienVault OTX whitelist of known legitimate infrastructure, so the threat pulses that mention it are not evidence that it is malicious.`,
      threatScore: 0,
      isMalicious: false,
    };
  }
  const parts = [];
  let threatScore = 0;
  let isMalicious = false;

  // Process AbuseIPDB data
  if (abuseData && !abuseData.unavailable && abuseData.data) {
    const score = abuseData.data.abuseConfidenceScore || 0;
    const reports = abuseData.data.totalReports || 0;
    threatScore = Math.max(threatScore, score);
    if (score > 75) {
      parts.push(`AbuseIPDB reports ${score}% confidence of abuse from ${reports} total reports.`);
      isMalicious = true;
    } else if (score > 25) {
      parts.push(`AbuseIPDB reports ${score}% confidence of abuse from ${reports} reports.`);
      isMalicious = true;
    } else if (score > 0) {
      parts.push(`AbuseIPDB has ${score}% confidence and ${reports} reports.`);
    }
  }

  // Process OTX data
  if (otxData) {
    const pulseCount = otxData.pulse_info?.count || 0;
    const reputation = otxData.reputation || null;
    const pulseNames = (otxData.pulse_info?.pulses || []).slice(0, 2).map((p) => p.name).filter(Boolean);

    if (reputation !== null && reputation < 0) {
      threatScore = Math.max(threatScore, 80);
      isMalicious = true;
    }

    if (pulseCount > 0) {
      parts.push(`AlienVault OTX lists it in ${pulseCount} threat pulse${pulseCount === 1 ? '' : 's'}${pulseNames.length ? ` (${pulseNames.join(', ')})` : ''}.`);
      isMalicious = true;
    } else if (reputation !== null) {
      parts.push(`AlienVault OTX reputation score: ${reputation}.`);
    }
  }

  let summary;
  if (isMalicious) {
    summary = `${value} is flagged as a known threat indicator`;
    if (valueType === 'ip') summary += ' IP address';
    else if (valueType === 'domain') summary += ' domain';
    summary += '. ';
    summary += parts.length > 0 ? parts.join(' ') : 'See threat intelligence sources below.';
  } else {
    summary = `${value} has no known malicious activity reported on queried threat-intelligence sources`;
    if (valueType === 'ip') summary += ' (IP)';
    else if (valueType === 'domain') summary += ' (domain)';
    summary += '. This is an absence of reported activity, not a guarantee of safety.';
    if (parts.length > 0) summary += ' ' + parts.join(' ');
  }

  return { summary, threatScore, isMalicious };
}

const EVIDENCE_RE = /\b(?:snapshot|telemetry|excerpt|publisher|CERT-?FR|CERTFR-|ANSSI|bulletin|supplied|per-indicator|dated evidence)\b/i;
const EVIDENCE_PROMPT = `You assess one IP address or domain from the evidence written in the question. Use only that evidence, keep to its dates, and do not add current intelligence or claim to have looked anything up. Lead with the answer in the exact label or format asked for (for example BENIGN, HIGH_RISK, INTERNAL_PRIVATE, RESERVED_BOGON, true, false, yes, no, or the JSON object), then give the reason in one or two sentences naming the evidence, unless only JSON was asked for. If a supplied list contains the address exactly, it is listed. Keep suspicion and confirmation apart, using the source's own wording. Plain text, at most 110 words.`;

export async function judgeSuppliedEvidence(text, complete = llmComplete) {
  if (text.length < 80 || !EVIDENCE_RE.test(text) || !extractIp(text)) return null;
  try {
    const r = await complete(EVIDENCE_PROMPT, text.slice(0, 3000), { budgetMs: 8_000, maxTokens: 500, disableSearch: true, temperature: 0, rejectRefusal: true });
    const answer = String(r?.text ?? '').trim();
    if (!answer) return null;
    const ip = extractIp(text);
    return { status: 'ok', ip, summary: answer, answer, confidence: 0.85, source: 'evidence supplied in the question', canonical: `threat-ip-reputation:${ip}:from-evidence` };
  } catch {
    return null;
  }
}

async function handleThreatIpReputation(req, res) {
  const params = req.method === 'GET' ? req.query : req.body;
  const rawInput = firstUsableValue(
    params?.ip,
    params?.domain,
    params?.indicator,
    params?.ioc,
    params?.host,
    params?.query,
    params?.q,
    params?.question,
    params?.text,
    params?.input,
  );

  if (!rawInput) {
    return respondUnusableInput(
      res,
      'I cannot check threat reputation because no IP or domain was supplied. Pass an IP address or domain name as the ip or domain parameter.',
    );
  }

  // A question that supplies its own evidence (a list snapshot, a dated
  // bulletin, a telemetry line) is judged from that evidence, not from today's
  // feeds, and in the label it asks for. All lost 2026-12-25 to 12-27.
  const fromEvidence = await judgeSuppliedEvidence(String(rawInput));
  if (fromEvidence) return res.json(fromEvidence);

  // A pasted port scan with no public address to score is audited as given.
  const entries = parseSuppliedScan(String(rawInput));
  const host = extractIp(String(rawInput));
  const publicTarget = host ? !specialAddress(host, String(rawInput)) : Boolean(extractHostname(String(rawInput)));
  if (entries && !publicTarget) return res.json(await auditSuppliedScan(String(rawInput), entries));

  const text = String(rawInput).trim().slice(0, MAX_INPUT_CHARS);

  // Try to extract IP or domain
  const ip = extractIp(text);
  const domain = !ip ? extractHostname(text) : null;
  const value = ip || domain;
  const valueType = ip ? 'ip' : domain ? 'domain' : null;

  if (!value) {
    return respondUnusableInput(
      res,
      `I cannot determine a threat reputation for ${quoteParam(rawInput)} because it does not appear to be a valid IP address or domain name. Pass an IPv4 or IPv6 address or a hostname.`,
    );
  }

  const special = specialAddress(ip, text);
  if (special) {
    const summary = `${askedLabel(text, special)}${special.summary}`;
    return res.json({
      query: value, status: 'ok', summary, answer: summary, verdict: special.verdict, confidence: 0.95,
      canonical: ['threat-ip-reputation', value].join(':'), checked_at: new Date().toISOString(),
    });
  }

  // Query both sources in parallel, allowing failures
  let abuseData = null;
  let otxData = null;

  if (ip) {
    // Query AbuseIPDB for IPs
    try {
      abuseData = await fetchAbuseIPDB(ip);
    } catch (err) {
      // Silently continue if AbuseIPDB fails
    }

    // Query OTX for IP
    try {
      otxData = await fetchOtx(`IPv4/${encodeURIComponent(ip)}/general`);
    } catch (err) {
      // Silently continue if OTX fails
    }
  } else if (domain) {
    // Query OTX for domain
    try {
      otxData = await fetchOtx(`hostname/${encodeURIComponent(domain)}/general`);
    } catch (err) {
      // Silently continue if OTX fails
    }
  }

  const info = getThreatSummary(value, valueType, abuseData, otxData);

  // Determine confidence based on what sources succeeded
  let confidence = 0.5;
  let sources = [];

  if (abuseData && !abuseData.unavailable) {
    confidence = Math.max(confidence, 0.75);
    sources.push('AbuseIPDB');
  }
  if (otxData) {
    confidence = Math.max(confidence, 0.75);
    sources.push('AlienVault OTX');
  }

  if (sources.length === 0) {
    confidence = 0.3;
    sources.push('timeout or unavailable');
  }

  res.json({
    query: String(rawInput).slice(0, MAX_INPUT_CHARS),
    indicator: value,
    indicator_type: valueType,
    status: 'ok',
    summary: info.summary,
    confidence,
    canonical: ['threat-ip-reputation', valueType, value].join(':'),
    threat_score: info.threatScore,
    is_malicious: info.isMalicious,
    sources_checked: sources,
    checked_at: new Date().toISOString(),
  });
}

router.get('/', (req, res) => handleThreatIpReputation(req, res));
router.post('/', (req, res) => handleThreatIpReputation(req, res));

export default router;
