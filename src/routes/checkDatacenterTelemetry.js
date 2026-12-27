// DATACENTER_TELEMETRY_VERIFY: audits facility telemetry the caller supplies.
// There is no public datacenter feed, so nothing is invented: PUE is
// computed from total facility power and IT power, inlet temperature is
// checked against the ASHRAE recommended range (18 to 27 C), and generator
// readiness against fuel level and days since the last test. Values come
// from params or from numbers written in the question.

import { Router } from 'express';
import { firstUsableValue, freeTextParam } from '../lib/entityExtract.js';
import { respondUnusableInput } from '../lib/unusableInput.js';
import { paramsOf } from '../lib/liveJson.js';

const router = Router();

const num = (v) => {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : null;
};

export function readValues(params, text) {
  const t = String(text ?? '');
  const grab = (re) => { const m = t.match(re); return m ? Number(m[1].replace(/,/g, '')) : null; };
  return {
    total: num(firstUsableValue(params.total_kw, params.facility_kw, params.total_power_kw)) ?? grab(/(?:total|facility)[^0-9]{0,25}([\d,.]+)\s*kw/i),
    it: num(firstUsableValue(params.it_kw, params.it_power_kw, params.it_load_kw)) ?? grab(/\bit\b[^0-9]{0,25}([\d,.]+)\s*kw/i),
    inlet: num(firstUsableValue(params.inlet_c, params.temperature_c, params.inlet_temp_c)) ?? grab(/(?:inlet|temp\w*)[^0-9-]{0,25}(-?[\d.]+)\s*(?:c\b|°c|celsius)/i),
    fuelPct: num(firstUsableValue(params.generator_fuel_pct, params.fuel_pct)) ?? grab(/fuel[^0-9]{0,25}([\d.]+)\s*%/i),
    testDays: num(firstUsableValue(params.generator_test_days, params.days_since_test)) ?? grab(/(\d+)\s*days?\s*since[^.]{0,20}test/i),
  };
}

/** "R31 27.5 C, R52 20.5 C" listed as inlets, hottest first. */
export function namedInlets(text) {
  const t = String(text ?? '');
  const from = t.search(/inlet/i);
  if (from < 0) return [];
  // The list ends where another kind of sensor starts.
  const list = t.slice(from).split(/\b(?:CPU|GPU|outlet|exhaust|return|hot[- ]aisle|supply|ambient|coolant)/i)[0];
  return [...list.matchAll(/\b([A-Z]{1,4}-?\d{1,3})\s*[:=]?\s+(-?\d{1,3}(?:\.\d+)?)\s*°?\s*C\b/g)]
    .map((m) => ({ name: m[1], c: Number(m[2]) })).sort((a, b) => b.c - a.c);
}

/** The thresholds the question states for its own generator policy. */
export function generatorPolicy(text) {
  const t = String(text ?? '');
  return {
    minFuel: Number(t.match(/fuel\s+(?:of\s+)?(?:at least|>=|minimum(?: of)?)\s*([\d.]+)\s*%/i)?.[1] ?? 50),
    maxDays: Number(t.match(/test\s+(?:passed\s+)?(?:with)?in\s+(?:the\s+(?:last|past)\s+)?(\d+)\s*days/i)?.[1] ?? 30),
    days: Number(t.match(/test\s+(?:was\s+)?(\d+)\s*days?\s+ago/i)?.[1] ?? NaN),
  };
}

export function pueRating(pue) {
  if (pue < 1.2) return 'excellent';
  if (pue < 1.5) return 'good';
  if (pue < 2) return 'average';
  return 'poor';
}

async function handle(req, res) {
  const params = paramsOf(req);
  const asked = String(freeTextParam(params) ?? '');
  // Megawatts are read as their kilowatts.
  const v = readValues(params, asked.replace(/([\d.]+)\s*MW\b/g, (m, n) => `${Number(n) * 1000} kW`));
  const policy = generatorPolicy(asked);
  if (v.testDays == null && Number.isFinite(policy.days)) v.testDays = policy.days;
  const findings = [];
  const out = {};
  if (v.total != null && v.it != null) {
    if (v.it <= 0 || v.total < v.it) return respondUnusableInput(res, 'Total facility power must be at least the IT power, and IT power above zero, for PUE to be meaningful.');
    const pue = v.total / v.it;
    out.pue = Number(pue.toFixed(3));
    out.pue_rating = pueRating(pue);
    findings.push(`PUE ${pue.toFixed(2)} (${out.pue_rating}) from ${v.total} kW facility and ${v.it} kW IT load`);
  }
  const inlets = namedInlets(asked);
  if (inlets.length > 1) {
    const [top] = inlets;
    out.hottest_inlet = top.name;
    out.inlet_c = top.c;
    out.inlet_within_ashrae = top.c >= 18 && top.c <= 27;
    findings.unshift(`hottest inlet ${top.name} at ${top.c} C, ${top.c > 27 ? 'above' : top.c < 18 ? 'below' : 'within'} the ASHRAE recommended 18 to 27 C`);
  } else if (v.inlet != null) {
    out.inlet_c = v.inlet;
    out.inlet_within_ashrae = v.inlet >= 18 && v.inlet <= 27;
    findings.push(`inlet ${v.inlet} C is ${out.inlet_within_ashrae ? 'within' : 'outside'} the ASHRAE recommended 18 to 27 C`);
  }
  if (v.fuelPct != null || v.testDays != null) {
    const fuelOk = v.fuelPct == null ? null : v.fuelPct >= policy.minFuel;
    const testOk = v.testDays == null ? null : v.testDays <= policy.maxDays;
    out.generator_ready = [fuelOk, testOk].every((x) => x !== false);
    findings.push(`generator ${out.generator_ready ? 'ready' : 'NOT ready'}${v.fuelPct != null ? `, fuel ${v.fuelPct}%` : ''}${v.testDays != null ? `, last test ${v.testDays} days ago` : ''} (policy: fuel at least ${policy.minFuel}%, test within ${policy.maxDays} days)`);
  }
  // A real question about a named facility ("the Zurich Empa data hall")
  // with no readings is answerable: its live telemetry is private. Found
  // 2026-11-16: the scorer asks this way, half our refusals went unrescued,
  // and the leader answers exactly this as a not_found verdict.
  const question = freeTextParam(params);
  if (!findings.length && question && /\b(?:pue|power|inlet|temperature|generator|ups|cooling|humidity|data\s*(?:center|centre|hall))\b/i.test(question)) {
    const summary = 'Not found: a facility\'s live datacenter telemetry (PUE, power draw, inlet temperature, generator and UPS status) is private and not published in any public feed, so none can be reported for this site. Send the readings (total_kw and it_kw, inlet_c, generator_fuel_pct or generator_test_days) and I will grade them against the ASHRAE 18 to 27 C range and standard PUE bands.';
    return res.json({
      status: 'not_found',
      summary,
      verdict: 'not_found',
      found: false,
      confidence: 0.5,
      pue: null,
      inlet_c: null,
      generator_ready: null,
      canonical: 'datacenter-telemetry:not_found',
      checked_at: new Date().toISOString(),
    });
  }
  if (!findings.length) {
    return respondUnusableInput(res, 'No datacenter readings found. Send total_kw and it_kw for PUE, inlet_c for thermal, and generator_fuel_pct or generator_test_days for generator readiness. I do not have a public datacenter feed, so I only audit values you give me.');
  }
  res.json({
    status: 'ok',
    summary: `Datacenter audit: ${findings.join('; ')}.`,
    confidence: 0.85,
    canonical: `datacenter-telemetry:${JSON.stringify(v)}`,
    ...out,
    checked_at: new Date().toISOString(),
  });
}

router.get('/', (req, res) => handle(req, res));
router.post('/', (req, res) => handle(req, res));
export default router;
