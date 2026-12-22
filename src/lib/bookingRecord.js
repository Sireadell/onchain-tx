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
  if (/pending|on hold|unpaid|declined/i.test(status)) return null;
  if (/ticket(?:s)? issued|ticketed|reserved and confirmed/i.test(status)) return say(true, 'Yes, locked. The ticket is issued and the seat is reserved and confirmed, so the fare and seat are fixed under the ticket conditions.');
  return null;
}

export const lockFromRecord = (text) => holdFromRecord(text) ?? statusFromRecord(text);
