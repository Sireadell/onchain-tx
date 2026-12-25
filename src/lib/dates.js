// The one reader for calendar dates written in a question. Every intent that
// needs a date goes through here, so a style understood by one is understood
// by all. A year is always required: a yearless "7 April" is left to the
// caller, which knows whether it means the past or the future.
//
// Read: 2005-04-07, 2005/04/07, 7 April 2005, 7th of April, 2005, 7-Apr-2005,
// April 7, 2005, Apr 7th 2005, April the 7th 2005, 07.04.2005 (day first),
// 04/07/2005 (month first unless the numbers only fit day first).

const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?';
const ORDINAL = '(?:st|nd|rd|th)?';
const YEAR = '((?:19|20)\\d{2})(?![\\d])';
const PREFIXES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthOf = (word) => PREFIXES.indexOf(word.toLowerCase().slice(0, 3)) + 1;
const pad = (n) => String(n).padStart(2, '0');

const PATTERNS = [
  { re: /(?:\b(?=\d{4}-)|(?<![\d/.-])(?=\d{4}\/))((?:19|20)\d{2})([-/])(\d{1,2})\2(\d{1,2})(?!\d)/g, iso: true, read: (m) => [+m[1], +m[3], +m[4]] },
  { re: new RegExp(`(?<![\\d.]|[A-Za-z]-)(\\d{1,2})${ORDINAL}(?:\\s+of\\s+|[\\s-]+)${MONTH}(?:\\s*,\\s*|[\\s-]+)${YEAR}`, 'gi'), read: (m) => [+m[3], monthOf(m[2]), +m[1]] },
  { re: new RegExp(`\\b${MONTH}[\\s-]+(?:the\\s+)?(\\d{1,2})${ORDINAL}(?:\\s*,\\s*|[\\s-]+)${YEAR}`, 'gi'), read: (m) => [+m[3], monthOf(m[1]), +m[2]] },
  { re: /(?<![\d./-])(\d{1,2})\/(\d{1,2})\/((?:19|20)\d{2})(?![\d/])/g, read: (m) => (+m[1] > 12 ? [+m[3], +m[2], +m[1]] : [+m[3], +m[1], +m[2]]) },
  { re: /(?<![\d./-])(\d{2})\.(\d{2})\.((?:19|20)\d{2})(?![\d.]?\d)/g, read: (m) => [+m[3], +m[2], +m[1]] },
];
const MONTH_YEAR = new RegExp(`\\b${MONTH}(?:\\s+of)?(?:\\s*,\\s*|\\s+)${YEAR}`, 'gi');

function real(y, m, d) {
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}

/**
 * Every date in the text, in the order written: { y, m (1-12), d, iso, index,
 * end, numericIso }. With monthOnly, "January 2023" counts too and has d null.
 */
export function findDates(text, { monthOnly = false } = {}) {
  const t = String(text ?? '');
  const out = [];
  const free = (index, end) => !out.some((f) => index < f.end && end > f.index);
  for (const { re, read, iso } of PATTERNS) {
    for (const m of t.matchAll(re)) {
      const [y, month, d] = read(m);
      const end = m.index + m[0].length;
      if (month < 1 || !real(y, month, d) || !free(m.index, end)) continue;
      out.push({ y, m: month, d, iso: `${y}-${pad(month)}-${pad(d)}`, index: m.index, end, numericIso: Boolean(iso) });
    }
  }
  if (monthOnly) {
    for (const m of t.matchAll(MONTH_YEAR)) {
      const end = m.index + m[0].length;
      const y = +m[2];
      const month = monthOf(m[1]);
      if (free(m.index, end)) out.push({ y, m: month, d: null, iso: `${y}-${pad(month)}`, index: m.index, end, numericIso: false });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/** The date a question names as YYYY-MM-DD, a year-first one before others. */
export function firstDate(text) {
  const all = findDates(text);
  return (all.find((f) => f.numericIso) ?? all[0])?.iso ?? null;
}

/** The date written at the very start of the text (after spaces and quotes), or null. */
export function leadingDate(text) {
  const t = String(text ?? '').slice(0, 60);
  const first = findDates(t)[0];
  return first && /^[\s"'`*(:=]*$/.test(t.slice(0, first.index)) ? first : null;
}
