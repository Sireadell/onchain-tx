// Reads a fare or seat lock from the record a question supplies: a hold with
// its start and length, or a stated status such as "Waitlisted, no seat
// confirmed". Returns null when the question carries no record.

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

export function parseUtc(text) {
  const t = String(text ?? '');
  let m = /(\d{4})-(\d{2})-(\d{2})[T\s,]+(\d{1,2}):(\d{2})/.exec(t);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  m = /(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})[,\s]+(\d{1,2}):(\d{2})/.exec(t);
  const mon = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
  return m && mon >= 0 ? Date.UTC(+m[3], mon, +m[1], +m[4], +m[5]) : null;
}

const show = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const span = (ms) => {
  const min = Math.round(Math.abs(ms) / 60_000);
  return [Math.floor(min / 60) ? `${Math.floor(min / 60)} hours` : '', min % 60 ? `${min % 60} minutes` : ''].filter(Boolean).join(' ') || '0 minutes';
};
const after = (t, label) => {
  const m = new RegExp(`(?:${label})["']?\\s*(?:\\([^)]*\\))?\\s*[:=]?\\s*["']?([^"'}]{6,40})`, 'i').exec(t);
  return m ? parseUtc(m[1]) : null;
};

export function holdFromRecord(text) {
  const t = String(text ?? '');
  const created = after(t, 'hold[_ ]created(?:[_ ]utc)?|hold[_ ]placed(?:[_ ]utc)?');
  const len = /hold[_ ]window["']?\s*[:=]?\s*["']?(\d+)\s*(hour|hr|h|day|minute|min)/i.exec(t);
  const seen = after(t, 'snapshot[_ ]taken(?:[_ ]utc)?|retrieved(?: at)?');
  if (created === null || !len || seen === null) return null;
  const unit = /^d/i.test(len[2]) ? 86_400_000 : /^m/i.test(len[2]) ? 60_000 : 3_600_000;
  const expires = created + Number(len[1]) * unit;
  const left = expires - seen;
  const pnr = /\bPNR["']?\s*:?\s*["']?([A-Z0-9]{5,8})\b/.exec(t)?.[1] ?? /\bhold on (?:PNR )?([A-Z0-9]{5,8})\b/.exec(t)?.[1];
  const what = `The fare hold${pnr ? ` on ${pnr}` : ''}`;
  return {
    locked: left > 0,
    expires_at: new Date(expires).toISOString(),
    summary: `${left > 0 ? `Yes, still valid. ${what} has ${span(left)} left at the record time of ${show(seen)}.` : `No, expired. ${what} ran out ${span(left)} before the record time of ${show(seen)}.`} `
      + `It was created ${show(created)} with a ${len[1]} ${/^d/i.test(len[2]) ? 'day' : /^m/i.test(len[2]) ? 'minute' : 'hour'} window, so it expires ${show(expires)}. `
      + 'The record does not show anything after that time, including whether the fare was ticketed.',
  };
}

const STAMP = String.raw`(\d{4}-\d{2}-\d{2}[T ,]+\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?|\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{4},?\s+\d{1,2}:\d{2})\s*(?:[(\[]\s*)?(Z\b|[+-]\d{2}:?\d{2}|[A-Z]{2,5}\b)?`;
// A time stated right after a label. Zones other than UTC are not converted.
const stamped = (t, label) => {
  const m = new RegExp(`(?:${label})(?:\\s+is)?[\\s:=\`"'*]*${STAMP}`, 'i').exec(t);
  // A lowercase word after the time ("and", "then") is not a zone.
  if (!m || (m[2] && m[2] === m[2].toUpperCase() && !/^(?:Z|UTC|GMT|[+-]00:?00)$/.test(m[2]))) return null;
  return parseUtc(m[1]);
};
const unit = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const gap = (ms) => {
  const min = Math.round(Math.abs(ms) / 60_000);
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  return [d ? unit(d, 'day') : '', h ? unit(h, 'hour') : '', min % 60 ? unit(min % 60, 'minute') : ''].filter(Boolean).join(' ') || '0 minutes';
};

// A stated ticketing deadline read against a stated current time.
export function deadlineFromRecord(text) {
  const t = String(text ?? '');
  // A cancelled or released booking is not held, whatever its deadline says.
  if (/\bcancell?ed\b|\(HX\)|\bstatus["'`]?\s*[:=]?\s*["'`(]?(?:HX|UN|UC|NO|XX)\b|\b(?:hold|seats?|booking|reservation)\s+(?:was\s+|is\s+|has been\s+)?released\b/i.test(t)) return null;
  const deadline = stamped(t, String.raw`ticket(?:ed)? by|ticketing (?:deadline|time limit)|time limit|\bTTL\b|hold expires(?: at| on)?|expires(?: at| on)?|expiry|valid until`);
  const current = stamped(t, String.raw`current time|time now|\bnow\b|as of|checked at`);
  if (deadline === null || current === null) return null;
  const left = deadline - current;
  const ticketed = /ticketed["'`]?\s*[:=]\s*["'`]?true|ticket(?:s)? (?:is |was )?issued/i.test(t);
  if (ticketed) return null;
  const ref = /\b(?:check for|PNR|booking|reservation|reference|hold on)\s+([A-Z0-9]{6})\b/.exec(t)?.[1];
  const trip = /\b\d+ seats?, [^,]+ to [^,]+, [\d,.]+ [A-Z]{3}\b/.exec(t)?.[0];
  const what = `the fare hold${ref ? ` on ${ref}` : ''}`;
  return {
    locked: left > 0,
    expires_at: new Date(deadline).toISOString(),
    summary: `${left > 0 ? `Valid, with ${gap(left)} left on ${what}` : `Lapsed. The deadline for ${what} passed ${gap(left)} ago`}: `
      + `the ticketing deadline is ${show(deadline)} and the current time is ${show(current)}.${trip ? ` Booking: ${trip}.` : ''}`
      + `${left > 0 ? ' It must be ticketed before the deadline.' : ' The record shows no ticket, so the seat and fare are no longer guaranteed.'}`,
  };
}

// Only for a question that asks whether something is locked.
export function statusFromRecord(text) {
  const t = String(text ?? '');
  if (!/\block(?:ed)?\b\s*\?/i.test(t)) return null;
  const status = /["“]([^"”]{8,240})["”]/.exec(t)?.[1];
  if (!status) return null;
  const say = (locked, summary) => ({ locked, expires_at: null, summary: `${summary} The record says: "${status}"` });
  if (/wait-?list|no seat confirmed|standby/i.test(status)) return say(false, 'No, not locked. A waitlist entry is a request for a seat, and no seat or fare is held until the airline confirms it and issues the ticket.');
  if (/not (?:yet )?(?:clicked|booked|ticketed|paid)|showing available|seats? available/i.test(status)) return say(false, 'No, not locked. This is a search result: nothing was booked, so the seat and price can go to someone else at any moment.');
  if (/price freeze|fare freeze/i.test(status)) {
    const until = /until\s+([^;,."”]+)/i.exec(status)?.[1]?.trim();
    const cap = /cap[^;."”]*/i.exec(status)?.[0]?.trim();
    return say('price only', `The price is protected${until ? ` until ${until}` : ''}, but the seat is not locked. A price freeze limits what you pay${cap ? ` (${cap})` : ''}; it does not reserve a seat, and it lapses if you do not book before it ends.`);
  }
  if (/pending|on hold|unpaid|declined|unlocked|\bnot\b[^.]{0,30}(?:lock|paid|confirm|reserved)/i.test(status)) return null;
  if (/reserved and paid|confirmed and paid|seat [^.;"]{0,20}\blocked\b/i.test(status)) return say(true, 'Yes, locked. The record shows the reservation is paid and the seat is assigned to it, under the ticket conditions.');
  if (/ticket(?:s)? issued|ticketed|reserved and confirmed/i.test(status)) return say(true, 'Yes, locked. The ticket is issued and the seat is reserved and confirmed, so the fare and seat are fixed under the ticket conditions.');
  return null;
}

export const lockFromRecord = (text) => holdFromRecord(text) ?? deadlineFromRecord(text) ?? statusFromRecord(text);
