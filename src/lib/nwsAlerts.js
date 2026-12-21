// Questions about the text of a US National Weather Service bulletin, answered
// from the service's own alert feed. The feed keeps about a week of alerts.

const BASE = 'https://api.weather.gov/alerts';
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const ZONES = { EST: 5, EDT: 4, CST: 6, CDT: 5, MST: 7, MDT: 6, PST: 8, PDT: 7, AKST: 9, AKDT: 8, HST: 10, UTC: 0, GMT: 0 };
const EVENT_RE = /\b((?:[A-Z][a-z]+ ){1,3}(?:Warning|Watch|Advisory|Statement))\b/;

// "December 12, 2026 at 8:50 PM MST" or "6:20 PM EST on December 15, 2026".
export function issuedAt(text) {
  const day = new RegExp(`\\b(${MONTHS.join('|')})\\s+(\\d{1,2}),?\\s+(20\\d\\d)`, 'i').exec(text);
  const clock = /\b(\d{1,2}):(\d\d)\s*([AP])M\s+([A-Z]{3,4})\b/i.exec(text);
  if (!day || !clock || ZONES[clock[4].toUpperCase()] === undefined) return null;
  const hour = (Number(clock[1]) % 12) + (/p/i.test(clock[3]) ? 12 : 0) + ZONES[clock[4].toUpperCase()];
  return Date.UTC(Number(day[3]), MONTHS.indexOf(day[1].toLowerCase()), Number(day[2]), hour, Number(clock[2]));
}

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(12_000), headers: { 'User-Agent': 'TxLens-Miner/1.0 (public-data research)', Accept: 'application/geo+json' } });
  if (!res.ok) throw new Error(`the weather service answered with status ${res.status}`);
  return ((await res.json()).features ?? []).map((f) => f.properties);
}

const words = (s) => String(s ?? '').toLowerCase().match(/[a-z]{3,}/g) ?? [];

// The alert the question describes, picked by issue time, office and area.
export function pickAlert(alerts, text, at) {
  const asked = new Set(words(text));
  return alerts
    .map((a) => {
      const areas = String(a.areaDesc ?? '').split(';').map((x) => x.trim()).filter(Boolean);
      const area = areas.some((x) => text.toLowerCase().includes(x.toLowerCase().replace(/,.*$/, '')));
      const office = words(a.senderName).filter((w) => w !== 'nws');
      const sender = office.length > 0 && office.every((w) => asked.has(w));
      const onTime = at !== null && Math.abs(Date.parse(a.sent) - at) <= 5 * 60_000;
      return { a, ok: at === null ? area : onTime && (area || sender), rank: Number(area) + Number(sender) + Number(onTime) };
    })
    .filter((x) => x.ok)
    .sort((x, y) => y.rank - x.rank)[0]?.a ?? null;
}

export async function bulletinAnswer(text) {
  const at = issuedAt(text);
  const event = EVENT_RE.exec(text)?.[1]?.replace(/^(?:The|A|An)\s+/, '');
  const url = at === null
    ? `${BASE}/active`
    : `${BASE}?${new URLSearchParams({ start: new Date(at - 3_600_000).toISOString().slice(0, 19) + 'Z', end: new Date(at + 3_600_000).toISOString().slice(0, 19) + 'Z', ...(event ? { event } : {}) })}`;
  const hit = pickAlert(await get(url), text, at);
  if (!hit) return null;
  const headline = String(hit.headline ?? hit.event).replace(/\s+/g, ' ');
  const what = String(hit.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 450);
  return {
    summary: `${hit.event} issued by ${hit.senderName}. Area covered: ${hit.areaDesc}. ${headline}. ${what} Source: US National Weather Service alert feed.`.replace(/\s+/g, ' '),
    event: hit.event, office: hit.senderName, area: hit.areaDesc, sent: hit.sent, expires: hit.expires,
  };
}
