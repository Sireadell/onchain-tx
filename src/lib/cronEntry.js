// Builds an exact crontab line for "write a crontab entry that runs <path> at
// HH:MM ... every <days>" requests. A language model kept writing "0 9" for
// 09:30, so the time and day fields are computed here instead.

const DAYS = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
const DAY_RE = Object.keys(DAYS).join('|');

function dayField(text) {
  const t = text.toLowerCase();
  const range = t.match(new RegExp(`\\b(${DAY_RE})s?\\s+(?:through|to|thru|-)\\s+(${DAY_RE})s?\\b`));
  if (range) return `${DAYS[range[1]]}-${DAYS[range[2]]}`;
  if (/\bevery\s+day\b|\bdaily\b/.test(t)) return '*';
  if (/\bweekdays?\b/.test(t)) return '1-5';
  if (/\bweekends?\b/.test(t)) return '0,6';
  const one = t.match(new RegExp(`\\bevery\\s+(${DAY_RE})\\b`));
  if (one) return String(DAYS[one[1]]);
  return null;
}

export function cronEntryFor(text) {
  const t = String(text ?? '');
  if (!/\bcron(?:tab)?\b/i.test(t)) return null;
  const path = t.match(/(?:^|\s)(\/[\w./-]+)/)?.[1]?.replace(/[.,;]+$/, '');
  const time = t.match(/\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b/);
  const days = dayField(t);
  if (!path || !time || !days) return null;
  const minute = Number(time[2]);
  const hour = Number(time[1]);
  const line = `${minute} ${hour} * * ${days} ${path}`;
  const tz = /\bUTC\b/i.test(t) ? ' Cron uses the server time zone, so set CRON_TZ=UTC above the line (or confirm the server runs in UTC) to make 09:30 mean UTC.' : '';
  return {
    line,
    summary: `${line} . Install it for the current user with: (crontab -l 2>/dev/null; echo "${line}") | crontab - . Verify with crontab -l, which lists the new line.${tz.replace('09:30', `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`)}`,
  };
}
