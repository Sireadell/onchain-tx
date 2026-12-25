// Empties named arrays in raw JSON bytes before they are parsed. A large
// /protocol response is mostly per-token history that no answer reads, and
// parsing it anyway is what took the process close to its memory limit.

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN = 0x5b;
const CLOSE = 0x5d;

// Index just past the ']' that closes the '[' at `start`, or -1.
function arrayEnd(buf, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < buf.length; i += 1) {
    const c = buf[i];
    if (inString) {
      if (c === BACKSLASH) i += 1;
      else if (c === QUOTE) inString = false;
    } else if (c === QUOTE) inString = true;
    else if (c === OPEN) depth += 1;
    else if (c === CLOSE) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

// Returns the JSON text of `buf` with every `"key":[...]` for the given keys
// replaced by `"key":[]`. Only compact JSON (no space before the '[') is cut;
// anything else is left as it was.
export function textWithoutArrays(buf, keys) {
  const marks = keys.map((k) => Buffer.from(`"${k}":[`));
  const next = marks.map((m) => buf.indexOf(m));
  const parts = [];
  let from = 0;
  for (;;) {
    let which = -1;
    for (let i = 0; i < marks.length; i += 1) {
      if (next[i] >= 0 && next[i] < from) next[i] = buf.indexOf(marks[i], from);
      if (next[i] >= 0 && (which < 0 || next[i] < next[which])) which = i;
    }
    if (which < 0) break;
    const at = next[which];
    const open = at + marks[which].length - 1;
    // An escaped quote means this is text inside a string, not a key.
    const end = buf[at - 1] === BACKSLASH ? -1 : arrayEnd(buf, open);
    if (end < 0) {
      next[which] = buf.indexOf(marks[which], open);
      continue;
    }
    parts.push(buf.toString('utf8', from, open), '[]');
    from = end;
  }
  parts.push(buf.toString('utf8', from));
  return parts.join('');
}
