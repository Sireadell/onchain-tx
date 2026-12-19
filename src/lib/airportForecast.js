// Terminal aerodrome forecasts (TAF) from aviationweather.gov, for the
// airports a travel question names. Public data, no key needed.

const TIMEOUT_MS = 5000;

// codes: IATA codes. icaoFor: maps one IATA code to its ICAO station id.
export async function fetchForecasts(codes, icaoFor, fetchImpl = fetch) {
  const ids = codes.map(icaoFor);
  if (!ids.length) return [];
  const attempt = () => fetchImpl(`https://aviationweather.gov/api/data/taf?ids=${ids.map(encodeURIComponent).join(',')}&format=json`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'user-agent': 'txlens-transit/1.0', accept: 'application/json' },
  });
  // The first call to a cold connection is sometimes slow, so try once more.
  const res = await attempt().catch(() => attempt());
  if (!res.ok) throw new Error(`aviationweather.gov answered HTTP ${res.status}`);
  const list = await res.json();
  return codes.map((code) => {
    const t = (Array.isArray(list) ? list : []).find((x) => x.icaoId === icaoFor(code));
    return t?.rawTAF
      ? { airport: code, station: t.icaoId, issued_at: t.issueTime ?? null, taf: t.rawTAF }
      : { airport: code, station: icaoFor(code), issued_at: null, taf: null };
  });
}

// "EGLL: TAF EGLL 191657Z ..." trimmed so a long forecast does not crowd out the answer.
export function forecastSentence(forecasts, maxEach = 240) {
  const seen = forecasts.filter((f) => f.taf);
  if (!seen.length) return '';
  return ` Forecast (TAF) from aviationweather.gov: ${seen.map((f) => `${f.airport}: ${f.taf.length > maxEach ? `${f.taf.slice(0, maxEach)}...` : f.taf}`).join(' | ')}.`;
}
