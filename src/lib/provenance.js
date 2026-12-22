// Looks up the thing a TEXT_AUTHENTICITY question is about before any judgment
// is made: a NASA catalogue record by its id, an ECB headline in the bank's own
// feed, or a quoted passage in Wikisource. A model alone called a real ECB
// headline fabricated because its date was recent.

const UA = 'TxLens-Miner/1.0 (public data research)';
const getOnce = async (url, type) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(3_500), headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return type === 'json' ? res.json() : res.text();
};
// One slow connection should not cost the fact, so a failed fetch is tried again.
// Good replies are kept for an hour, since the same questions come round again.
const kept = new Map();
async function get(url, type) {
  const old = kept.get(url);
  if (old && Date.now() - old.at < 3_600_000) return old.body;
  const body = await getOnce(url, type).catch((err) => {
    if (/HTTP 4\d\d/.test(err.message)) throw err;
    return getOnce(url, type);
  });
  if (kept.size >= 100) kept.delete(kept.keys().next().value);
  kept.set(url, { body, at: Date.now() });
  return body;
}
const plain = (s) => String(s ?? '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const norm = (s) => plain(s).toLowerCase().replace(/[^a-z0-9%.]+/g, ' ').trim();

// The longest quoted span, with any quote marks nested inside it removed.
export function quotedPassage(text) {
  const t = String(text ?? '');
  const spans = [/“([^”]{20,})”/g, /"([^"]{20,})"/g, /(?:^|[\s:(])'(.{20,}?)'(?=[\s.,;?!)]|$)/g]
    .flatMap((re) => [...t.matchAll(re)].map((m) => m[1]));
  const best = spans.sort((a, b) => b.length - a.length)[0];
  return best ? best.replace(/["“”]/g, '').trim() : null;
}

export const nasaId = (text) => (/\bNASA\b/.test(String(text ?? ''))
  ? String(text).match(/\b(?=[\w.~-]*\d)[A-Za-z0-9]{2,12}[-_][A-Za-z0-9._~-]{8,}/)?.[0].replace(/[.]+$/, '') ?? null : null);

async function nasaFacts(id) {
  const j = await get(`https://images-api.nasa.gov/search?nasa_id=${encodeURIComponent(id)}`, 'json');
  const d = j?.collection?.items?.[0]?.data?.[0];
  if (!d) return `The NASA Image and Video Library has no record with the id ${id}.`;
  return `The NASA Image and Video Library record ${id} has the title "${plain(d.title)}", the description "${plain(d.description).slice(0, 400)}", type ${d.media_type}, dated ${String(d.date_created).slice(0, 10)}.`;
}

export function ecbMatch(xml, headline) {
  const items = [...String(xml).matchAll(/<item[\s\S]*?<\/item>/g)].map(([x]) => ({
    title: plain(/<title>([\s\S]*?)<\/title>/.exec(x)?.[1]?.replace(/<!\[CDATA\[|\]\]>/g, '')),
    date: plain(/<pubDate>([\s\S]*?)<\/pubDate>/.exec(x)?.[1]),
  })).filter((x) => x.title);
  if (!items.length) return null;
  const hit = items.find((x) => norm(x.title) === norm(headline));
  if (hit) return `The European Central Bank's own press feed lists a release titled exactly "${hit.title}", dated ${hit.date}.`;
  return `The European Central Bank's press feed (back to ${items.at(-1).date}) has no release titled "${headline}". Its titles from the same period: ${items.slice(0, 15).map((x) => `"${x.title}" (${x.date})`).join('; ')}.`;
}

// Where a passage starts in a source text and what the source says there, so a
// changed word shows up. Null when the opening words are not in the source.
export function alignPassage(source, passage) {
  const split = (x) => String(x).replace(/[-\u2013\u2014]+/g, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const bare = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const src = split(source);
  const want = split(passage).map(bare);
  const head = want.slice(0, 6);
  if (head.length < 6) return null;
  const keys = src.map(bare);
  const at = keys.findIndex((_, i) => head.every((w, k) => keys[i + k] === w));
  if (at < 0) return null;
  const same = want.every((w, k) => keys[at + k] === w);
  return { same, text: src.slice(at, at + want.length + (same ? 0 : 6)).join(' '), percent: Math.round((at / src.length) * 100) };
}

async function sourceWording(title, passage) {
  try {
    const j = await get(`https://en.wikisource.org/w/api.php?action=parse&prop=text&formatversion=2&format=json&redirects=1&page=${encodeURIComponent(title)}`, 'json');
    const hit = alignPassage(plain(String(j?.parse?.text ?? '').replace(/<(style|script)[\s\S]*?<\/\1>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))), passage);
    if (!hit) return '';
    const where = ` It starts about ${hit.percent}% of the way into that page.`;
    return hit.same
      ? ` Every word of the passage matches "${title}".${where}`
      : ` The passage does NOT match "${title}" word for word. The source reads there: "${hit.text}".${where}`;
  } catch {
    return '';
  }
}

async function wikisourceFacts(passage) {
  const words = passage.replace(/[^\p{L}\p{N}'’\s-]+/gu, ' ').replace(/--+/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length < 6) return null;
  const tries = [words.slice(0, 14), ...(words.length >= 12 ? [words.slice(-9)] : [])];
  for (const w of tries) {
    const j = await get(`https://en.wikisource.org/w/api.php?action=query&list=search&format=json&srlimit=3&srsearch=${encodeURIComponent(`"${w.join(' ')}"`)}`, 'json');
    const hits = j?.query?.search ?? [];
    if (hits.length) {
      return `Wikisource holds these texts containing the words "${w.join(' ')}": ${hits.map((h) => `"${plain(h.title)}" (excerpt: ${plain(h.snippet).slice(0, 260)})`).join('; ')}.${(await sourceWording(hits.at(-1).title, passage)) || ' Compare the wording closely, since only part of the passage was searched.'}`;
    }
  }
  return 'A phrase search of Wikisource found no text with this wording. That does not prove it is invented, because Wikisource is not complete.';
}

// Facts to put next to the question, or '' when there is nothing to look up.
export async function provenanceFacts(question) {
  const t = String(question ?? '');
  try {
    const id = nasaId(t);
    if (id) return await nasaFacts(id);
    const passage = quotedPassage(t);
    if (!passage) return '';
    if (/\bECB\b|European Central Bank/.test(t)) return ecbMatch(await get('https://www.ecb.europa.eu/rss/press.html'), passage) ?? '';
    // Whether a machine wrote it, or one text paraphrases another, is not a lookup.
    if (/\b(?:AI|artificial intelligence|machine[ _-]generated|paraphras\w*|verbatim)\b/i.test(t)) return '';
    return (await wikisourceFacts(passage)) ?? '';
  } catch {
    return '';
  }
}
