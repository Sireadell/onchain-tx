// Questions that name their own publisher (SEC, ECB, NASA, Hacker News) are
// answered from that publisher's own feed. Searching the whole question as a
// news topic returned unrelated stories.

const TIMEOUT_MS = 8_000;
const FEEDS = {
  SEC: { url: 'https://www.sec.gov/news/pressreleases.rss', name: 'SEC newsroom' },
  ECB: { url: 'https://www.ecb.europa.eu/rss/press.html', name: 'European Central Bank press releases', only: /\/press\/pr\// },
};

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': 'TxLens-Miner/1.0 (public-data research)' } });
  if (!res.ok) throw new Error(`publisher feed answered with status ${res.status}`);
  return res.text();
}

const plain = (s) => String(s ?? '')
  .replace(/<!\[CDATA\[|\]\]>/g, '')
  .replace(/<[^>]+>/g, '')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ')
  .trim();

export function parseFeed(xml) {
  return [...String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => {
    const tag = (name) => plain(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(item)?.[1]);
    const at = new Date(tag('pubDate'));
    // The publisher's own calendar day, as written, not the UTC one.
    const day = /(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})/.exec(tag('pubDate'));
    return {
      title: tag('title'),
      url: tag('link'),
      date: day && !Number.isNaN(at.getTime()) ? new Date(`${day[0]} UTC`).toISOString().slice(0, 10) : null,
    };
  }).filter((i) => i.title && i.date);
}

function dateRange(text) {
  const m = /\b(20\d\d-\d\d-\d\d)\s+(?:to|and|through)\s+(20\d\d-\d\d-\d\d)\b/.exec(text);
  return m ? [m[1], m[2]] : null;
}

const askedCount = (text) => Math.min(Number(/\b(?:top|the)\s+(\d{1,2})\b|\blist\s+the\s+(\d{1,2})\b/i.exec(text)?.slice(1).find(Boolean)) || 4, 10);

const list = (items) => items.map((i, n) => `${n + 1}. "${i.title}"${i.date ? ` (${i.date})` : ''}`).join('; ');

async function fromFeed(key, text) {
  const feed = FEEDS[key];
  const range = dateRange(text);
  let items = parseFeed(await get(feed.url)).filter((i) => !feed.only || feed.only.test(i.url));
  if (range) items = items.filter((i) => i.date >= range[0] && i.date <= range[1]);
  items = items.sort((a, b) => b.date.localeCompare(a.date)).slice(0, askedCount(text));
  if (!items.length) return null;
  return {
    answer: `${items.length} ${feed.name}${range ? ` published ${range[0]} to ${range[1]}` : ', most recent first'}: ${list(items)}.`,
    source: feed.url,
    headlines: items,
  };
}

async function hackerNewsItem(id) {
  const item = JSON.parse(await get(`https://hn.algolia.com/api/v1/items/${id}`));
  if (!item?.title) return null;
  const comments = (function count(node) { return (node.children ?? []).reduce((n, c) => n + 1 + count(c), 0); }(item));
  return {
    answer: `Hacker News item ${id} is titled "${item.title}"${item.url ? `, linking to ${item.url}` : ''}. `
      + `It was submitted by ${item.author} on ${String(item.created_at).slice(0, 10)} and has ${item.points} points and ${comments} comments. `
      + `Going by the title and link alone, it is about: ${item.title}. The linked page itself was not read, so no further claims are made.`,
    source: `https://news.ycombinator.com/item?id=${id}`,
    headlines: [{ title: item.title, url: item.url ?? null }],
  };
}

async function hackerNewsFront(text) {
  const body = JSON.parse(await get(`https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=${askedCount(text)}`));
  const items = (body?.hits ?? []).map((h) => ({ title: h.title, url: h.url ?? null, date: null }));
  if (!items.length) return null;
  return {
    answer: `Top ${items.length} stories on the Hacker News front page now: ${list(items)}.`,
    source: 'https://news.ycombinator.com/',
    headlines: items,
  };
}

const STOP = /\b(?:what|which|is|are|the|a|an|of|about|on|for|and|identify|give|show|tell|me|nasa|nasa's|headline|headlines|news|include|its|reported|event|new|latest|recent|duration)\b|['’]s\b|[^a-z0-9 ]/gi;

async function nasa(text) {
  const subject = /(?:about|on)\s+(?:the\s+)?([^.?]+)/i.exec(text)?.[1] ?? text;
  const terms = subject.replace(STOP, ' ').replace(/\s+/g, ' ').trim();
  if (terms.length < 4) return null;
  for (const type of ['press-release', 'posts']) {
    const rows = JSON.parse(await get(`https://www.nasa.gov/wp-json/wp/v2/${type}?search=${encodeURIComponent(terms)}&per_page=2&_fields=date,title,excerpt,link`));
    // The publisher's search matches loosely, so a story is used only when
    // most of the subject's words are actually in it.
    const words = terms.toLowerCase().split(' ').filter((w) => w.length > 2);
    const items = rows
      .map((r) => ({ title: plain(r.title?.rendered), date: String(r.date).slice(0, 10), url: r.link, excerpt: plain(r.excerpt?.rendered) }))
      .filter((i) => words.filter((w) => `${i.title} ${i.excerpt}`.toLowerCase().includes(w)).length >= Math.ceil(words.length * 0.6));
    if (!items.length) continue;
    const [first] = items;
    return {
      answer: `NASA headline: "${first.title}" (${first.date}). ${first.excerpt}`.trim(),
      source: first.url,
      headlines: items.map(({ excerpt, ...rest }) => rest),
    };
  }
  return null;
}

// The publisher's own answer, or null when the question names none of these
// or the feed has nothing for it, so the general news path takes over.
export async function officialNews(question) {
  const text = String(question ?? '');
  try {
    const item = /hacker news|\bHN\b/i.test(text) && /\bitem\b\D{0,5}(\d{6,10})/i.exec(text);
    if (item) return await hackerNewsItem(item[1]);
    if (/hacker news/i.test(text) && /front page|top|current/i.test(text)) return await hackerNewsFront(text);
    if (/\bSEC\b/.test(text) && /newsroom|press release|headline/i.test(text)) return await fromFeed('SEC', text);
    if (/\bECB\b|European Central Bank/.test(text) && /press release|headline/i.test(text)) return await fromFeed('ECB', text);
    if (/\bNASA\b/.test(text) && /headline/i.test(text)) return await nasa(text);
  } catch {
    return null;
  }
  return null;
}
