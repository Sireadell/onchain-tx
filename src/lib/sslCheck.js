// SSL_VERIFICATION signal — checks a domain's TLS certificate directly via
// Node's built-in `tls` module (a real TLS handshake to the domain on port
// 443). No external API, no key, no rate limit but our own — the signal is
// exactly as fresh as the certificate the server is presenting right now.
// Live-checked 2026-08-25 against google.com.

import tls from 'node:tls';

const CALL_TIMEOUT_MS = Number(process.env.SSL_CHECK_TIMEOUT_MS) || 6_000;

export class SslConnectionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SslConnectionError';
  }
}

// subjectaltname arrives as "DNS:a.example.com, DNS:*.example.com,
// IP Address:1.2.3.4" — one flat string. Only the DNS and IP entries are
// names a request can match on.
function parseAltNames(subjectAltName) {
  if (typeof subjectAltName !== 'string') return [];
  return subjectAltName
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => /^(?:DNS|IP Address):/i.test(entry))
    .map((entry) => entry.replace(/^(?:DNS|IP Address):\s*/i, ''));
}

// Wildcard matching as the TLS rules define it: "*" covers exactly one
// label, so *.example.com matches a.example.com but not a.b.example.com.
function hostMatches(host, name) {
  const h = host.toLowerCase();
  const n = name.toLowerCase();
  if (h === n) return true;
  if (!n.startsWith('*.')) return false;
  const suffix = n.slice(1);
  return h.endsWith(suffix) && !h.slice(0, h.length - suffix.length).includes('.');
}

// Counts the full path from the leaf up to and including the trust anchor,
// the convention every other SSL_VERIFICATION miner reports (developer.apple.com
// is 3, not the 2 the server transmits). The fingerprint guard stops a
// malformed chain from looping forever.
function countChain(leaf) {
  const seen = new Set();
  let node = leaf;
  let count = 0;
  while (node && count < 10) {
    const id = node.fingerprint256 ?? node.serialNumber ?? String(count);
    if (seen.has(id)) break;
    seen.add(id);
    count += 1;
    if (node.issuerCertificate === node) break;
    node = node.issuerCertificate;
  }
  return Math.max(count, 1);
}

// Returns { valid, authorized, authorizationError, issuer, subject,
// validFrom, validTo, daysUntilExpiry } for a domain, or throws
// SslConnectionError if the TLS handshake itself can't complete (domain
// doesn't resolve, port 443 closed, connection timeout).
function checkSslCertificateOnce(domain) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = tls.connect(
      443,
      domain,
      // rejectUnauthorized: false — without this, Node aborts the
      // handshake with a generic 'error' event on any cert problem
      // (self-signed, expired, wrong hostname), so we could never tell
      // those apart from the domain simply being unreachable. With it
      // false, the handshake still completes and socket.authorized /
      // socket.authorizationError report exactly what's wrong. The
      // connection is never used for anything but inspection.
      { servername: domain, timeout: CALL_TIMEOUT_MS, rejectUnauthorized: false },
      () => {
        if (settled) return;
        settled = true;
        // `true` returns the full presented chain via issuerCertificate,
        // so we can report how many certificates the server actually sent
        // and whether the intermediates are there. A server that omits its
        // intermediate still validates in browsers that cache it and fails
        // elsewhere, which is exactly the intermittent breakage callers ask
        // about, and a leaf-only check cannot see it.
        const cert = socket.getPeerCertificate(true);
        // Neither of the two top-ranked competing SSL miners report the
        // actually-negotiated protocol/cipher live — we already have the
        // handshake open, so this costs nothing extra. TLS 1.0/1.1 are
        // deprecated (disabled by most modern clients); flagging that is a
        // real signal a cert-only check misses entirely.
        const protocol = socket.getProtocol();
        const cipher = socket.getCipher();
        socket.end();

        if (!cert || Object.keys(cert).length === 0) {
          reject(new SslConnectionError(`no certificate presented by '${domain}'`));
          return;
        }

        const validTo = new Date(cert.valid_to);
        const validFrom = new Date(cert.valid_from);
        const daysUntilExpiry = Math.floor((validTo.getTime() - Date.now()) / (24 * 60 * 60 * 1000));

        const altNames = parseAltNames(cert.subjectaltname);

        resolve({
          authorized: socket.authorized,
          authorizationError: socket.authorized ? null : (socket.authorizationError ?? null),
          issuer: cert.issuer ?? null,
          subject: cert.subject ?? null,
          validFrom: validFrom.toISOString(),
          validTo: validTo.toISOString(),
          daysUntilExpiry,
          protocol,
          cipherName: cipher?.name ?? null,
          protocolDeprecated: protocol === 'TLSv1' || protocol === 'TLSv1.1',
          chainLength: countChain(cert),
          altNames,
          // Which name on the certificate the request actually matched.
          // A competing miner lists every SAN, which on a large site runs
          // to fifty entries of noise; the one that matched is the answer.
          matchedAltName: altNames.find((name) => hostMatches(domain, name)) ?? null,
          keyBits: cert.bits ?? null,
          serialNumber: cert.serialNumber ?? null,
          fingerprint256: cert.fingerprint256 ?? null,
        });
      }
    );

    socket.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(new SslConnectionError(`TLS connection to '${domain}' failed: ${err.message}`));
    });

    socket.on('timeout', () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new SslConnectionError(`TLS connection to '${domain}' timed out after ${CALL_TIMEOUT_MS}ms`));
    });
  });
}

// Some hosts drop a handshake now and then (live 2026-12-08:
// self-signed.badssl.com reset or timed out on one attempt and answered on
// the next), so a failed connection is retried before the host is called
// unreachable. A name that does not resolve is final on the first try.
const ATTEMPTS = 3;

export async function checkSslCertificate(domain) {
  let lastErr;
  for (let i = 0; i < ATTEMPTS; i += 1) {
    try {
      return await checkSslCertificateOnce(domain);
    } catch (err) {
      lastErr = err;
      if (!(err instanceof SslConnectionError) || /ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(err.message)) throw err;
    }
  }
  throw lastErr;
}
