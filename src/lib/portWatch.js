// Daily vessel calls at major ports worldwide, from the IMF PortWatch open
// dataset. The service is shared and often over its per-minute limit, so the
// ports asked about most are read in the background and kept, and a question
// never waits on it for long.

const URL_BASE = 'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Ports_Data/FeatureServer/0/query';
export const PORTWATCH_SOURCE = 'IMF PortWatch Daily_Ports_Data (satellite AIS port calls)';
const DAY = 86_400_000;
const KEEP_MS = 12 * 3_600_000;
const RETRY_MS = 75_000;

// Dataset name, then the words that name the port in a question.
const PORTS = {
  Rotterdam: /rotterdam|NLRTM/i, Antwerp: /antwerp|BEANR/i, Hamburg: /hamburg|DEHAM/i, Shanghai: /shanghai|CNSHA/i, Singapore: /singapore|SGSIN/i,
  'Los Angeles-Long Beach': /los angeles|long beach|USLAX|USLGB/i, Kaohsiung: /kaohsiung|TWKHH/i, Cartagena: /cartagena|COCTG/i,
  'Laem Chabang': /laem chabang|THLCH/i, Busan: /busan|KRPUS/i, Ningbo: /ningbo|CNNGB/i, 'Hong Kong': /hong kong|HKHKG/i, 'Jebel Ali': /jebel ali|AEJEA/i,
  Felixstowe: /felixstowe|GBFXT/i, Valencia: /valencia|ESVLC/i, Santos: /santos|BRSSZ/i, Savannah: /savannah|USSAV/i, Houston: /houston|USHOU/i,
  Colombo: /colombo|LKCMB/i, Durban: /durban|ZADUR/i,
};

const store = new Map();
let refreshing = false;

export const portNamed = (text) => Object.entries(PORTS).find(([, re]) => re.test(String(text ?? '')))?.[0] ?? null;

async function query(where, count) {
  const params = new URLSearchParams({ where, outFields: 'date,portname,country,portcalls,portcalls_container', orderByFields: 'date DESC', resultRecordCount: String(count), f: 'json' });
  const body = await fetch(`${URL_BASE}?${params}`, { signal: AbortSignal.timeout(15_000) }).then((r) => r.json());
  if (body.error) throw new Error(`port data service: ${body.error.message}`);
  return (body.features ?? []).map(({ attributes: a }) => ({
    date: typeof a.date === 'number' ? new Date(a.date).toISOString().slice(0, 10) : String(a.date).slice(0, 10),
    port: a.portname, country: a.country, calls: a.portcalls, container: a.portcalls_container,
  }));
}

function keep(rows) {
  const byPort = new Map();
  for (const r of rows) byPort.set(r.port, [...(byPort.get(r.port) ?? []), r]);
  for (const [port, list] of byPort) store.set(port, { at: Date.now(), rows: list.sort((a, b) => a.date.localeCompare(b.date)) });
}

// Asks once every 75 seconds until the service lets one request through,
// then leaves it alone for half a day.
export function startPortWatch() {
  if (refreshing || process.env.NODE_TEST_CONTEXT) return;
  refreshing = true;
  const names = Object.keys(PORTS).map((n) => `'${n}'`).join(',');
  const turn = async () => {
    let wait = KEEP_MS;
    try {
      keep(await query(`portname IN (${names}) AND date >= CURRENT_TIMESTAMP - INTERVAL '45' DAY`, 1_000));
      console.log(`port calls: ${store.size} ports held`);
    } catch (err) {
      if (!/too many/i.test(err.message)) console.log(`port calls: ${err.message}`);
      wait = RETRY_MS + Math.random() * 15_000;
    }
    setTimeout(turn, wait).unref();
  };
  turn();
}

const total = (rows, key) => rows.reduce((n, r) => n + (r[key] ?? 0), 0);

export function describePort(port, rows) {
  const week = rows.slice(-7);
  const before = rows.slice(-35, -7);
  if (week.length < 7 || before.length < 14) return null;
  const now = total(week, 'calls') / 7;
  const usual = total(before, 'calls') / before.length;
  const change = usual ? ((now - usual) / usual) * 100 : 0;
  const level = change >= 15 ? 'high' : change >= 5 ? 'moderate' : 'low';
  return {
    port, congestion_level: level, as_of: week.at(-1).date, daily_calls: Number(now.toFixed(1)), usual_daily_calls: Number(usual.toFixed(1)),
    summary: `${port}: congestion level ${level}, judged from arrivals. ${total(week, 'calls')} vessel calls in the 7 days ${week[0].date} to ${week.at(-1).date} (${now.toFixed(1)} a day, ${total(week, 'container')} of them container ships), against a usual ${usual.toFixed(1)} a day over the ${before.length} days before (${change >= 0 ? '+' : ''}${change.toFixed(0)}%). `
      + `Ships waiting at anchor, wait hours and berth occupancy are not published by this source, so none are stated. Source: ${PORTWATCH_SOURCE}, latest day ${week.at(-1).date}.`,
  };
}

// Calls in a week the question names.
export function describeSpan(port, rows, from, to) {
  const span = rows.filter((r) => r.date >= from && r.date <= to);
  const days = (Date.parse(to) - Date.parse(from)) / DAY + 1;
  if (!span.length || span.length !== days) return null;
  const calls = total(span, 'calls');
  const container = total(span, 'container');
  return {
    port, as_of: to, vessel_calls: calls, container_calls: container,
    summary: `${port}, ${from} to ${to}: ${container} container ship calls out of ${calls} vessel calls in total, a share of ${calls ? ((container / calls) * 100).toFixed(1) : '0.0'}%. Source: ${PORTWATCH_SOURCE}.`,
  };
}

// "2026-07-25: calls=90 container=23 ..." pasted into the question, asked as
// one week against the week before.
export function describePasted(text) {
  const rows = [...String(text ?? '').matchAll(/(20\d\d-\d\d-\d\d):\s*calls=(\d+)(?:\s+container=(\d+))?/g)]
    .map((m) => ({ date: m[1], calls: Number(m[2]), container: Number(m[3] ?? 0) })).sort((a, b) => a.date.localeCompare(b.date));
  if (rows.length < 14) return null;
  const last = rows.slice(-7);
  const prior = rows.slice(-14, -7);
  const [a, b] = [total(last, 'calls'), total(prior, 'calls')];
  const diff = a - b;
  const port = portNamed(text) ?? 'The port';
  return {
    port, vessel_calls: a, previous_vessel_calls: b,
    summary: `${port} saw ${diff > 0 ? 'more' : diff < 0 ? 'fewer' : 'the same number of'} vessel calls: ${a} from ${last[0].date} to ${last[6].date} against ${b} from ${prior[0].date} to ${prior[6].date}, a change of ${diff > 0 ? '+' : ''}${diff} (${diff > 0 ? '+' : ''}${((diff / b) * 100).toFixed(1)}%). Source: IMF PortWatch Daily_Ports_Data, as given in the question.`,
  };
}

export async function portWatchAnswer(text) {
  const pasted = describePasted(text);
  if (pasted) return pasted;
  const port = portNamed(text);
  if (!port) return null;
  const span = /\b(20\d\d-\d\d-\d\d)\s*(?:to|through|until|and)\s*(20\d\d-\d\d-\d\d)\b/.exec(text);
  const kept = store.get(port)?.rows ?? [];
  if (span) {
    const held = describeSpan(port, kept, span[1], span[2]);
    if (held) return held;
    const ask = () => query(`portname = '${port}' AND date >= DATE '${span[1]}' AND date <= DATE '${span[2]}'`, 60);
    const later = () => new Promise((r) => { setTimeout(r, 7_000); });
    const rows = await ask().catch(() => later().then(ask)).catch(() => later().then(ask)).catch(() => []);
    return describeSpan(port, rows.sort((a, b) => a.date.localeCompare(b.date)), span[1], span[2]);
  }
  return kept.length ? describePort(port, kept) : null;
}
