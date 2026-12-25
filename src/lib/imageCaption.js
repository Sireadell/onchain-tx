// IMAGE_CAPTIONING_GENERAL: download the image the caller linked, check its
// SHA-256 when one was pinned, and have a Gemini vision model describe only
// what is visible. Live 2026-12-08 the route never opened the link, so captions
// such as "a cyclist in a helmet" were invented from the file name.

import { createHash } from 'node:crypto';
import { parsePublicUrl, assertResolvesPublic } from './ssrfGuard.js';
import { geminiModels, hasGemini, nextGeminiKey } from './llmProviders.js';
import { BoundedCache } from './boundedCache.js';

const API = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

class ImageError extends Error {}

// The same image is asked about again and again; a caption that worked is kept for a day.
const DAY_MS = 24 * 3_600_000;
const seenCaptions = new BoundedCache('imageCaption', { ttlMs: DAY_MS });

export function imageUrlFrom(text) {
  const m = String(text ?? '').match(/https?:\/\/[^\s"'<>]+/i);
  return m ? m[0].replace(/[.,;:)\]]+$/, '') : null;
}

export function pinnedHashFrom(text) {
  return String(text ?? '').match(/\b[a-f0-9]{64}\b/i)?.[0].toLowerCase() ?? null;
}

const sniffType = (buf) => {
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (buf.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
};

export async function fetchImage(url) {
  const parsed = parsePublicUrl(url, ImageError, 'fetched');
  await assertResolvesPublic(parsed, ImageError, 'fetched');
  const res = await fetch(parsed, { redirect: 'follow', signal: AbortSignal.timeout(6_000), headers: { 'user-agent': 'txlens-image/1.0', accept: 'image/*' } });
  if (!res.ok) throw new ImageError(`the image link answered HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) throw new ImageError('the image is larger than 6 MB');
  const mime = sniffType(buf);
  if (!mime) throw new ImageError(`the link did not return a JPEG, PNG, GIF or WebP image (content type ${res.headers.get('content-type') || 'unknown'})`);
  return { buf, mime, sha256: createHash('sha256').update(buf).digest('hex') };
}

// What the requester asked for, with the link and hash removed.
export const instructionFrom = (text) => String(text ?? '')
  .replace(/https?:\/\/[^\s"'<>]+/gi, ' ')
  .replace(/\b[a-f0-9]{64}\b/gi, ' ')
  .replace(/\b(?:pinned image bytes|expected image sha-256|image input|sha-256)\b\s*(?:\([^)]*\))?\s*:?/gi, ' ')
  .replace(/\s+/g, ' ').trim().slice(0, 400);

// Wikimedia refuses many thumbnail sizes and moved paths; its file page
// redirect serves the same picture by name.
export function wikimediaByName(url) {
  const m = /^https?:\/\/upload\.wikimedia\.org\/wikipedia\/[a-z]+\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/i.exec(String(url));
  return m ? `https://commons.wikimedia.org/wiki/Special:FilePath/${m[1]}?width=960` : null;
}

// Words in the file name, when it has any ("sunset_beach" but not "IMG_0231").
export function fileNameHint(url) {
  let name = String(url ?? '').split(/[?#]/)[0].split('/').pop() ?? '';
  try { name = decodeURIComponent(name); } catch { /* keep as is */ }
  name = name.replace(/\.[a-z]{3,4}$/i, '').replace(/[_+-]+/g, ' ').trim();
  return (name.match(/[a-z]{4,}/gi) ?? []).length >= 3 && !/vizwiz|train|val|test/i.test(name) ? name.slice(0, 150) : null;
}

// Callers wait 30 seconds, and a written fallback still has to fit after this.
const LOOK_MS = 17_000;

async function describe(image, instruction, hint = null, deadline = Date.now() + LOOK_MS) {
  const prompt = 'Describe this image for a caption. Use only what is clearly visible, name no one unless a caption in the image says who, and do not speculate. '
    + 'Reply in exactly two lines. Line 1 starts "Caption:" and is one factual sentence of at most 25 words. '
    + 'Line 2 starts "Alt text:" and is one sentence a screen reader can speak. '
    + (hint ? `The file is named "${hint}". If the picture is consistent with that, name the subject from it and say "according to the file name". ` : '')
    + (instruction ? `The requester asked: "${instruction}". Cover anything they asked about (mood, main elements, focus) inside those two lines.` : '');
  let lastError = 'no vision model answered';
  const order = geminiModels();
  for (const model of [...order, ...order]) {
    if (deadline - Date.now() < 2_000) break;
    if (lastError.includes('HTTP 503')) await new Promise((r) => setTimeout(r, 1200));
    try {
      const res = await fetch(`${API}/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        signal: AbortSignal.timeout(Math.max(deadline - Date.now(), 1_000)),
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': nextGeminiKey() },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: image.mime, data: image.buf.toString('base64') } }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 700 },
        }),
      });
      if (!res.ok) { lastError = `${model} answered HTTP ${res.status}`; continue; }
      const j = await res.json();
      const text = (j.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('\n').trim();
      const caption = text.match(/Caption:\s*(.+)/i)?.[1]?.trim() ?? text.replace(/[*\n]+/g, ' ').trim().split(/(?<=[.!?])\s/)[0];
      const alt = text.match(/Alt text:\s*(.+)/i)?.[1]?.trim();
      if (caption) return { caption: caption.replace(/\*+/g, ''), alt: (alt ?? caption).replace(/\*+/g, ''), model };
      lastError = `${model} returned no caption`;
    } catch (e) { lastError = `${model}: ${e.name}`; }
  }
  throw new ImageError(lastError);
}

// Returns null when this route cannot do the job (no link, no key, link not an image), so the caller can fall back.
export async function captionImage(text) {
  const url = imageUrlFrom(text);
  if (!url || !hasGemini()) return null;
  const deadline = Date.now() + LOOK_MS;
  let image;
  try { image = await fetchImage(url); } catch {
    const other = wikimediaByName(url);
    if (!other) return null;
    try { image = await fetchImage(other); } catch { return null; }
  }
  const pinned = pinnedHashFrom(text);
  let seen;
  const key = `${image.sha256}|${instructionFrom(text)}`;
  const kept = seenCaptions.get(key);
  if (kept !== undefined) seen = kept.seen;
  else {
    try { seen = await describe(image, instructionFrom(text), fileNameHint(url), deadline); } catch { return null; }
    seenCaptions.set(key, { seen });
  }
  const kb = Math.max(1, Math.round(image.buf.length / 1024));
  const hash = pinned
    ? (pinned === image.sha256
      ? `The downloaded bytes match the pinned SHA-256 ${image.sha256}.`
      : `Warning: the downloaded bytes have SHA-256 ${image.sha256}, which does NOT match the pinned ${pinned}, so this may not be the image that was meant.`)
    : `Image bytes SHA-256 ${image.sha256}.`;
  const summary = `Caption: ${seen.caption} Alt text: ${seen.alt} ${hash} Opened the link: ${image.mime.replace('image/', '').toUpperCase()}, ${kb} KB, described by ${seen.model}.`;
  return { summary, caption: seen.caption, alt_text: seen.alt, sha256: image.sha256, sha256_matches_pinned: pinned ? pinned === image.sha256 : null, mime_type: image.mime };
}
