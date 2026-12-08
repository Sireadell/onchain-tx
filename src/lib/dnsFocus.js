// Answers the DNS question that was asked, not a record count. Live scorer
// questions (2026-12-06..08) asked to quote yahoo.com's DMARC record and say
// where aggregate reports go, quote amd.com's SPF record with its TTL and the
// "all" qualifier, list heroku.com's MX in priority order, and check a
// reserved .invalid name; each got "N A records, M TXT records" instead.
//
// Records come from Google Public DNS over HTTPS (JSON), which returns the
// TTL of every record type and the NXDOMAIN status, neither of which Node's
// resolver gives for TXT or MX.

const DOH_URL = 'https://dns.google/resolve';
const TIMEOUT_MS = 8_000;
const TYPE_CODES = { 1: 'A', 2: 'NS', 5: 'CNAME', 6: 'SOA', 12: 'PTR', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV', 257: 'CAA' };

export async function dohQuery(name, type) {
  const r = await fetch(`${DOH_URL}?name=${encodeURIComponent(name)}&type=${type}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { accept: 'application/dns-json' },
  });
  if (!r.ok) throw new Error(`dns.google returned HTTP ${r.status}`);
  const j = await r.json();
  const answers = (j.Answer ?? [])
    .map((a) => ({ name: a.name.replace(/\.$/, ''), type: TYPE_CODES[a.type] ?? String(a.type), ttl: a.TTL, data: a.data }))
    .filter((a) => a.type === type);
  return { status: j.Status, nxdomain: j.Status === 3, answers };
}

// TXT data comes back with each 255-byte string quoted; join them.
export const txtText = (data) => String(data).replace(/^"|"$/g, '').replace(/"\s*"/g, '');

const ALL_QUALIFIERS = {
  '-': 'Fail (hard fail): mail from any host not listed should be rejected',
  '~': 'SoftFail: mail from any host not listed is suspicious and should be accepted but marked',
  '?': 'Neutral: the domain makes no statement about hosts not listed',
  '+': 'Pass: every host on the internet is allowed to send, which makes the record useless',
};

export function detectFocus(question) {
  const q = String(question ?? '');
  if (/\bDMARC\b/i.test(q)) return { kind: 'DMARC' };
  if (/\bSPF\b/i.test(q)) return { kind: 'SPF' };
  if (/\bDKIM\b/i.test(q)) return { kind: 'DKIM', selector: /\bselector\s*[:=]?\s*["']?([A-Za-z0-9._-]+)/i.exec(q)?.[1] ?? null };
  const types = [];
  for (const t of ['AAAA', 'MX', 'NS', 'TXT', 'CNAME', 'SOA', 'CAA', 'SRV']) if (new RegExp(`\\b${t}\\b`).test(q)) types.push(t);
  if (/\bA(?:\s+records?\b|\s*\/\s*AAAA\b|\s+and\s+AAAA\b)|\.[a-z]{2,}\s+A\b|\bIPv4\b/.test(q)) types.unshift('A');
  if (/\bmail\s+servers?\b/i.test(q) && !types.includes('MX')) types.push('MX');
  if (/\bname\s*servers?\b/i.test(q) && !types.includes('NS')) types.push('NS');
  if (/\bIPv6\b/i.test(q) && !types.includes('AAAA')) types.push('AAAA');
  return types.length ? { kind: 'TYPES', types } : null;
}

function tagsOf(record) {
  const tags = {};
  for (const part of record.split(';')) {
    const [k, ...v] = part.split('=');
    if (k?.trim() && v.length) tags[k.trim().toLowerCase()] = v.join('=').trim();
  }
  return tags;
}

const DMARC_POLICY = { none: 'none (monitor only, no action)', quarantine: 'quarantine (treat failing mail as spam)', reject: 'reject (refuse failing mail)' };

async function answerDmarc(host) {
  const name = `_dmarc.${host}`;
  const r = await dohQuery(name, 'TXT');
  const rec = r.answers.find((a) => /^v=DMARC1/i.test(txtText(a.data)));
  if (!rec) {
    return { summary: `${host} publishes no DMARC record: there is no v=DMARC1 TXT record at ${name}${r.nxdomain ? ' (the name does not exist, NXDOMAIN)' : ''}. Without one, receivers apply no DMARC policy and send no aggregate reports.`, records: { [name]: [] }, found: false };
  }
  const text = txtText(rec.data);
  const t = tagsOf(text);
  const rua = t.rua ? t.rua.split(',').map((s) => s.trim()) : [];
  const ruf = t.ruf ? t.ruf.split(',').map((s) => s.trim()) : [];
  const where = rua.length
    ? `Aggregate (rua) reports go to ${rua.join(' and ')}.`
    : 'It has no rua tag, so no aggregate reports are requested and they go nowhere.';
  const summary = `The DMARC record of ${host} (TXT at ${name}, TTL ${rec.ttl} seconds) is: "${text}". `
    + `Policy p=${t.p ?? 'not set'}${DMARC_POLICY[t.p] ? `, meaning ${DMARC_POLICY[t.p]}` : ''}${t.sp ? `; subdomain policy sp=${t.sp}` : ''}${t.pct ? `; applied to pct=${t.pct}% of mail` : ''}. `
    + `${where}${ruf.length ? ` Forensic (ruf) reports go to ${ruf.join(' and ')}.` : ''}`;
  return { summary, records: { [name]: [{ data: text, ttl: rec.ttl }] }, found: true, dmarc: { record: text, ttl: rec.ttl, policy: t.p ?? null, rua, ruf, tags: t } };
}

async function answerSpf(host) {
  const r = await dohQuery(host, 'TXT');
  const recs = r.answers.filter((a) => /^v=spf1\b/i.test(txtText(a.data)));
  if (!recs.length) {
    return { summary: `${host} publishes no SPF record: none of its TXT records starts with v=spf1${r.nxdomain ? ' (the name does not exist, NXDOMAIN)' : ''}.`, records: { TXT: r.answers.map((a) => ({ data: txtText(a.data), ttl: a.ttl })) }, found: false };
  }
  const rec = recs[0];
  const text = txtText(rec.data);
  const all = /(?:^|\s)([-~?+]?)all\b/i.exec(text);
  const q = all ? (all[1] || '+') : null;
  const allPart = all
    ? `It ends with "${all[1]}all", qualifier "${q}" = ${ALL_QUALIFIERS[q]}.`
    : 'It has no "all" mechanism, so hosts not listed get a Neutral result by default.';
  const summary = `The SPF record of ${host} is a TXT record with TTL ${rec.ttl} seconds: "${text}". ${allPart}`
    + `${recs.length > 1 ? ` Warning: ${recs.length} SPF records are published, which is a permanent error (PermError) under RFC 7208.` : ''}`;
  return { summary, records: { TXT: recs.map((a) => ({ data: txtText(a.data), ttl: a.ttl })) }, found: true, spf: { record: text, ttl: rec.ttl, all_qualifier: q } };
}

async function answerDkim(host, selector) {
  if (!selector) return null;
  const name = `${selector}._domainkey.${host}`;
  const r = await dohQuery(name, 'TXT');
  const rec = r.answers[0];
  if (!rec) return { summary: `No DKIM key is published at ${name} (selector "${selector}")${r.nxdomain ? '; the name does not exist (NXDOMAIN)' : ''}.`, records: { [name]: [] }, found: false };
  return { summary: `The DKIM record for selector "${selector}" of ${host} (TXT at ${name}, TTL ${rec.ttl} seconds) is: "${txtText(rec.data)}".`, records: { [name]: [{ data: txtText(rec.data), ttl: rec.ttl }] }, found: true };
}

export function describe(type, answers) {
  if (type === 'MX') {
    const sorted = answers
      .map((a) => { const [pri, ex] = String(a.data).split(/\s+/); return { priority: Number(pri), exchange: (ex ?? '').replace(/\.$/, ''), ttl: a.ttl }; })
      .sort((a, b) => a.priority - b.priority || a.exchange.localeCompare(b.exchange));
    return { text: `MX records in priority order (lowest number is tried first): ${sorted.map((m, i) => `${i + 1}. ${m.exchange} (priority ${m.priority})`).join('; ')}; TTL ${sorted[0]?.ttl} seconds`, values: sorted };
  }
  const values = answers.map((a) => ({ data: type === 'TXT' ? txtText(a.data) : String(a.data).replace(/\.$/, ''), ttl: a.ttl }));
  const shown = values.map((v) => (type === 'TXT' ? `"${v.data}"` : v.data)).join(', ');
  return { text: `${type}: ${shown} (TTL ${values[0]?.ttl} seconds)`, values };
}

export async function answerTypes(host, types) {
  const results = await Promise.all(types.map(async (t) => [t, await dohQuery(host, t)]));
  if (results.every(([, r]) => r.nxdomain)) return null;
  const parts = [];
  const records = {};
  for (const [t, r] of results) {
    if (!r.answers.length) {
      parts.push(`no ${t} records`);
      records[t] = [];
      continue;
    }
    const d = describe(t, r.answers);
    parts.push(d.text);
    records[t] = d.values;
  }
  return { summary: `DNS for ${host}, queried now: ${parts.join('. ')}.`, records, found: Object.values(records).some((v) => v.length) };
}

// .invalid, .test, .example and .localhost never resolve (RFC 6761).
const RESERVED_TLD = /\.(invalid|test|example|localhost)$/i;

export async function nxdomainAnswer(host) {
  const reserved = RESERVED_TLD.exec(host)?.[1];
  const r = reserved ? { nxdomain: true } : await dohQuery(host, 'A');
  if (!r.nxdomain) return null;
  return {
    summary: `${host} does not exist in DNS: the lookup returns NXDOMAIN (non-existent domain), so it has no A, AAAA, MX, TXT, NS or any other records.`
      + `${reserved ? ` The .${reserved.toLowerCase()} top-level domain is reserved by RFC 6761 and is guaranteed never to resolve.` : ''}`,
    records: {},
    found: false,
    nxdomain: true,
  };
}

// Returns { summary, records, found, ... } or null when the question names
// nothing specific (the caller then gives the full record overview).
export async function focusedAnswer(host, question) {
  const focus = detectFocus(question);
  if (!focus) return null;
  if (focus.kind === 'DMARC') return answerDmarc(host);
  if (focus.kind === 'SPF') return answerSpf(host);
  if (focus.kind === 'DKIM') return answerDkim(host, focus.selector);
  return answerTypes(host, focus.types);
}
