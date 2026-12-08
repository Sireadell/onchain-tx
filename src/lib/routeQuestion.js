// Reading route questions the way the scorer words them (live 2026-12-06..08).
// Three shapes were refused or answered with the wrong places:
//  - "Zocalo (19.4326,-99.1332) across to Chapultepec Park (19.4194,-99.1896)":
//    the coordinates are given, so they are used directly.
//  - "Saumur (49400), France towards Doue-en-Anjou ... IGN routing excerpt:
//    30.455 minutes ... Round minutes to whole seconds": the minutes are the
//    input, the answer is that figure in seconds. "to whole seconds" was
//    being read as the destination.
//  - "the routed duration for Phoenix to Detroit": no "from", so no pair.

const NUM = String.raw`(-?\d{1,3}(?:\.\d+)?)`;
const NAMED_COORD_RE = new RegExp(String.raw`([^()]{2,80}?)\s*\(\s*${NUM}\s*,\s*${NUM}\s*\)`, 'g');

export function namedCoordinatePair(text) {
  const found = [...String(text).matchAll(NAMED_COORD_RE)].map((m) => ({
    name: m[1].replace(/^.*?\b(?:from|route me from|between|and|to|across to|towards?)\s+/i, '').replace(/^[\s,:;-]+|[\s,:;-]+$/g, '') || `${m[2]}, ${m[3]}`,
    latitude: Number(m[2]),
    longitude: Number(m[3]),
  })).filter((p) => Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180);
  return found.length >= 2 ? { origin: found[0], destination: found[1] } : null;
}

// Postal codes in brackets ("Saumur (49400), France") stop the place search
// finding the town.
export const stripPostal = (s) => String(s).replace(/\s*\(\s*\d{4,5}\s*\)/g, '').replace(/\s{2,}/g, ' ').trim();

const SUPPLIED_CONTEXT_RE = /\b(?:supplied|provided|attach(?:ed)?|excerpt|source\s+minutes?|authority|no\s+live\s+(?:eta|check)|round\s+minutes|JOURNEY_DATA)\b/i;

// A minutes figure the caller handed over as the input of the question.
export function suppliedMinutes(text) {
  const t = String(text ?? '');
  const tagged = /<JOURNEY_DATA>\s*(\d+(?:\.\d+)?)\s*<\/JOURNEY_DATA>/i.exec(t);
  const plain = SUPPLIED_CONTEXT_RE.test(t) ? /(\d+(?:\.\d+)?)\s*(?:min(?:ute)?s?)\b/i.exec(t) : null;
  const m = tagged ?? plain;
  if (!m) return null;
  const minutes = Number(m[1]);
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 100_000) return null;
  const captured = /<CAPTURE_DATE>\s*([^<]+?)\s*<\/CAPTURE_DATE>/i.exec(t)?.[1]
    ?? /\bretrieved\s+(\d{4}-\d{2}-\d{2}(?:[T ][\d:.+Z-]+)?)/i.exec(t)?.[1]
    ?? null;
  return { minutes, captured: captured ? captured.replace(/[.,;]+$/, '') : null };
}

export function secondsWords(totalSeconds) {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return [h ? `${h} hour${h === 1 ? '' : 's'}` : null, m ? `${m} minute${m === 1 ? '' : 's'}` : null, s || (!h && !m) ? `${s} second${s === 1 ? '' : 's'}` : null].filter(Boolean).join(' ');
}

const STOP_RE = String.raw`(?=\s*(?:[?.!;]|,\s*(?:with|and|using|round)\b|\s(?:IGN|Supplied|Round|Use|Do|Please|with|by|using|as of)\b|$))`;
const PLACE = String.raw`([A-Za-zÀ-ÿ][^?!;]*?)`;
const PAIR_RES = [
  new RegExp(String.raw`\bfrom\s+${PLACE}\s+(?:towards?|to|→|->|=>)\s+(?!whole\b)${PLACE}${STOP_RE}`, 'i'),
  new RegExp(String.raw`\b(?:for|between|route|drive|trip|duration|journey|time|estimate)\s+(?:for\s+|from\s+)?([A-Z][A-Za-zÀ-ÿ'. -]*?(?:,\s*[A-Z][A-Za-zÀ-ÿ. -]+)?)\s*(?:→|->|=>|\bto\b)\s*(?!whole\b)([A-Z][A-Za-zÀ-ÿ'. -]*?(?:,\s*[A-Z][A-Za-zÀ-ÿ. -]+)?)${STOP_RE}`),
  new RegExp(String.raw`^\W*${PLACE}\s*(?:→|->|=>)\s*${PLACE}${STOP_RE}`),
];

export function extraPair(text) {
  for (const re of PAIR_RES) {
    const m = String(text).match(re);
    if (m && m[1]?.trim() && m[2]?.trim()) return { origin: m[1].trim(), destination: m[2].trim() };
  }
  return null;
}

export function pairForSupplied(text) {
  const direct = extraPair(text);
  if (direct) return { origin: stripPostal(direct.origin.replace(/^.*\b(?:for|from)\s+/i, '')), destination: stripPostal(direct.destination) };
  return null;
}
