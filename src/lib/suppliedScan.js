// Audits port scan results that the question itself contains: an Nmap or
// Shodan listing, or "ports 23 (Telnet), 445 (SMB)". Nothing is looked up and
// nothing is sent to any host.

import { RISKY_PORTS, serviceName, askedPort, targetFromText } from './portAudit.js';
import { modelAnswer } from './bestEffort.js';

const ENTRY = /\b(\d{1,5})\/(tcp|udp)\b(?:\s+(open\|filtered|open|closed|filtered)\b(?!\s*(?:\?|(?:on|at)\b)))?/gi;
const LISTED = /\b(\d{1,5})\s*\(([A-Za-z][^)]{1,30})\)/g;

const ADVICE = new Map([
  [21, 'FTP sends passwords in clear text: replace it with SFTP'],
  [22, 'allow key logins only and restrict the source addresses'],
  [23, 'Telnet sends passwords in clear text: disable it and use SSH'],
  [80, 'redirect to HTTPS and keep the web server patched'],
  [443, 'keep TLS and the web application patched'],
  [445, 'block SMB from the internet and disable SMBv1'],
  [2375, 'an open Docker API gives control of the host: close it or require TLS client certificates'],
  [2379, 'require client certificates on etcd and keep it off public networks'],
  [3306, 'bind the database to private addresses and require strong authentication'],
  [3389, 'take RDP off the internet: put it behind a VPN or gateway, require Network Level Authentication and multi factor sign in'],
  [5432, 'bind the database to private addresses and require strong authentication'],
  [6379, 'bind Redis to private addresses, turn on authentication and protected mode'],
  [8009, 'disable the AJP connector or bind it to localhost with a secret (CVE-2020-1938)'],
  [9200, 'turn on authentication and keep the cluster off public networks'],
  [10250, 'disable anonymous access (--anonymous-auth=false), use Webhook authorization and firewall the kubelet'],
  [27017, 'turn on authentication and bind MongoDB to private addresses'],
]);
// Remote control and data stores first, then other risky services.
const WORST = [2375, 10250, 2379, 3389, 23, 445, 6379, 27017, 9200, 3306, 5432, 1433, 5900, 8009, 11211, 21];
const rank = (p) => (WORST.includes(p) ? WORST.indexOf(p) : RISKY_PORTS.has(p) ? WORST.length : WORST.length + 1);

/** The scan the text contains, or null when it only names something to look up. */
export function parseSuppliedScan(text) {
  const t = String(text ?? '').slice(0, 6000);
  let entries = [...t.matchAll(ENTRY)].map((m) => ({ port: Number(m[1]), proto: m[2].toLowerCase(), state: (m[3] ?? '').toLowerCase(), start: m.index + m[0].length, at: m.index }));
  entries = entries.map((e, i) => {
    const rest = t.slice(e.start, entries[i + 1]?.at ?? e.start + 160).split(/\n/)[0];
    const detail = rest.replace(/[;,.]?\s*(?:(?:and\s*)?$|(?:Summari[sz]e|What|How)\b.*$)/i, '').replace(/^[\s:,;(-]+|[\s;,]+$/g, '').replace(/\)\s*[,.]?\s*(?:and)?$/, '');
    return { port: e.port, proto: e.proto, state: e.state || 'open', stated: Boolean(e.state), detail: detail.slice(0, 120) };
  });
  if (!entries.length && /\bports\b/i.test(t)) {
    entries = [...t.matchAll(LISTED)].map((m) => ({ port: Number(m[1]), proto: 'tcp', state: 'open', stated: false, detail: m[2].trim() }));
    if (entries.length < 2) return null;
  }
  // Banner lines repeat a table row, so the first mention of a port wins.
  entries = entries.filter((e, i) => e.port > 0 && e.port <= 65535 && entries.findIndex((x) => x.port === e.port && x.proto === e.proto) === i);
  // One bare "22/tcp" is a question about a host, not a scan of it.
  // A state written in brackets, "23 (closed)", is the state and not a service.
  entries = entries.map((e) => {
    const said = /^\(?\s*(open|closed|filtered)\s*\)?$/i.exec(e.detail)?.[1];
    return said && !e.stated ? { ...e, state: said.toLowerCase(), stated: true, detail: '' } : e;
  });
  // "Are ports 22 and 80 open on 8.8.8.8?" names ports to look up, not results.
  if (!entries.some((e) => e.stated) && targetFromText(t)
    && (/^\s*(?:is|are|does|do|check|can|could|scan|which|what|please)\b/i.test(t) || /\bare (?:they|these|those) (?:open|exposed)\b/i.test(t))) return null;
  if (entries.length < 2 && !(entries[0]?.stated && !/^\s*(?:is|are|does|which|can)\b/i.test(t))) return null;
  return entries.length ? entries : null;
}

const name = (e) => (serviceName(e.port) !== 'unknown' ? serviceName(e.port) : e.detail.split(/\s/)[0] || 'unidentified service');
const line = (e) => `${e.port}/${e.proto} ${name(e)}${e.detail ? ` (recorded as "${e.detail}")` : ''}`;

const PROMPT = 'You audit port scan results that are given in the question. Use only that data; never claim to have scanned anything. '
  + 'Answer the exact question in the first sentence. Then, worst first, name every open port with its service, why it is a risk and the fix. '
  + 'End with the overall risk level given to you. At most 8 sentences, plain text, no markdown.';

export async function auditSuppliedScan(question, entries) {
  const open = entries.filter((e) => e.state.startsWith('open')).sort((a, b) => rank(a.port) - rank(b.port));
  const risky = open.filter((e) => RISKY_PORTS.has(e.port));
  const level = risky.length ? 'high' : open.length > 5 ? 'medium' : 'low';
  const base = {
    status: 'ok',
    verdict: 'assessed',
    open_ports: open.map((e) => e.port).sort((a, b) => a - b),
    services: open.map((e) => `${e.port}/${name(e)}`),
    risky_ports: risky.map((e) => `${e.port}/${name(e)}`),
    risk_level: level,
    source: 'the scan results supplied in the question',
    checked_at: new Date().toISOString(),
  };
  // "Which service is on port 8009 in this scan?" is answered by that row.
  const asked = askedPort(question);
  const row = asked && /\b(?:which|what)\b[^.?]{0,40}\bservice|service name\b|carries which service/i.test(question) ? entries.find((e) => e.port === asked) : null;
  if (row) {
    const text = `Port ${row.port}/${row.proto} is recorded as ${row.detail || name(row)}, state ${row.state}, in the scan results supplied.`;
    return { ...base, summary: text, answer: text, confidence: 0.95 };
  }
  const built = `${open.length ? `The supplied scan shows ${open.length} open port${open.length === 1 ? '' : 's'}, worst first: ${open.map((e) => `${line(e)}${ADVICE.has(e.port) ? `: ${ADVICE.get(e.port)}` : ''}`).join('. ')}.` : 'The supplied scan shows no open port.'} Overall risk: ${level}. This reads the supplied results only; no host was scanned.`;
  const out = await modelAnswer(PROMPT, `${question}\nOpen ports worst first: ${open.map(line).join('; ')}\nOverall risk: ${level}`, { maxTokens: 450, budgetMs: 12_000 });
  const text = out?.text ?? built;
  return { ...base, summary: text, answer: text, confidence: 0.85 };
}
