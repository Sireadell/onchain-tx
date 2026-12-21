// Link checks that need no key, used beside the keyed services: two public
// phishing lists and the plain warning signs visible in the address itself.

const LISTS = {
  'OpenPhish': 'https://openphish.com/feed.txt',
  'Phishing.Database': 'https://raw.githubusercontent.com/Phishing-Database/Phishing.Database/master/phishing-domains-ACTIVE.txt',
};
const TTL_MS = 6 * 3_600_000;
const cache = new Map();

async function load(name) {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.entries;
  const res = await fetch(LISTS[name], { signal: AbortSignal.timeout(6_000) });
  if (!res.ok) throw new Error(`${name} answered with status ${res.status}`);
  const entries = new Set((await res.text()).split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter(Boolean));
  cache.set(name, { at: Date.now(), entries });
  return entries;
}

// The lists that name this link, and the lists that could be read.
export async function listedOn(url) {
  const host = url.hostname.toLowerCase();
  const read = [];
  const listed = [];
  await Promise.all(Object.keys(LISTS).map(async (name) => {
    try {
      const entries = await load(name);
      read.push(name);
      if (entries.has(host) || entries.has(url.href.toLowerCase())) listed.push(name);
    } catch {
      // An unread list is simply not named in the answer.
    }
  }));
  return { read, listed };
}

const BRANDS = ['paypal', 'whatsapp', 'metamask', 'apple', 'microsoft', 'office365', 'amazon', 'netflix', 'binance', 'coinbase', 'ledger', 'trezor', 'itrustcapit', 'facebook', 'instagram', 'google', 'dhl', 'usps', 'fedex'];
const FREE_HOSTS = /\.(?:webflow\.io|vercel\.app|netlify\.app|weebly\.com|wixsite\.com|000webhostapp\.com|github\.io|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|blogspot\.com)$/;

export function redFlags(url) {
  const host = url.hostname.toLowerCase();
  const labels = host.split('.');
  const owner = labels.slice(-2, -1)[0] ?? '';
  const flags = [];
  const brand = BRANDS.find((b) => host.replace(/-/g, '').includes(b));
  if (brand && owner !== brand && !(brand === 'itrustcapit' && owner === 'itrustcapital')) flags.push(`the address uses the name "${brand.replace(/capit$/, 'capital')}" on a domain that brand does not own`);
  if (/(?:login|verify|secure|account|wallet|session|unlock|signin)/.test(host)) flags.push('the host name asks you to log in or verify');
  if (FREE_HOSTS.test(host) && (brand || /login|verify|wallet|support/.test(host))) flags.push('it sits on a free page builder anyone can sign up to');
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) flags.push('it points at a bare number address, not a named site');
  if (host.includes('xn--')) flags.push('the host name uses look-alike characters');
  if (/\.(?:zip|exe|scr|js|vbs|apk|msi|iso)$/i.test(url.pathname)) flags.push('it downloads a file of a kind often used to deliver malware');
  return flags;
}
