// Works out a parcel's length, length plus girth and weight from the question,
// so carrier limits are checked with arithmetic instead of a model's guess.

const IN = { mm: 1 / 25.4, cm: 1 / 2.54, m: 39.3701, in: 1, inch: 1, inches: 1, '"': 1, ft: 12, feet: 12 };
const U = '(mm|cm|inches|inch|in|ft|feet|m|")';
const round = (n) => Math.round(n * 10) / 10;

export function parcelFacts(text) {
  const t = String(text ?? '');
  const out = [];
  const three = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${U}?(?:\\s*(?:long|wide|high|tall|deep|[lwh]))?\\s*[x×*]\\s*(\\d+(?:\\.\\d+)?)\\s*${U}?(?:\\s*(?:long|wide|high|tall|deep|[lwh]))?\\s*[x×*]\\s*(\\d+(?:\\.\\d+)?)\\s*${U}?(?![a-z])`, 'i').exec(t);
  let longest = null;
  let girth = null;
  if (three) {
    const unit = (three[6] ?? three[4] ?? three[2])?.toLowerCase();
    if (unit) {
      const d = [1, 3, 5].map((i) => Number(three[i]) * IN[(three[i + 1] ?? unit).toLowerCase()]).sort((a, b) => b - a);
      longest = d[0];
      girth = d[0] + 2 * (d[1] + d[2]);
      out.push(`Longest side ${round(d[0])} in. Girth is 2 x (${round(d[1])} + ${round(d[2])}) = ${round(2 * (d[1] + d[2]))} in, so length plus girth is ${round(d[0] + 2 * (d[1] + d[2]))} in.`);
    }
  } else {
    const one = new RegExp(`(?:length(?: of)?|long)\\s*:?\\s*(\\d+(?:\\.\\d+)?)\\s*${U}(?![a-z])`, 'i').exec(t) ?? new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${U}\\s*(?:long|in length)\\b`, 'i').exec(t);
    if (one) {
      longest = Number(one[1]) * IN[one[2].toLowerCase()];
      out.push(`Length ${one[1]} ${one[2]} = ${round(longest)} in.`);
    }
  }
  let pounds = null;
  const w = /(\d+(?:\.\d+)?)[\s-]*(kg|kgs|kilograms?|lbs?|pounds?)\b/i.exec(t);
  if (w) {
    const kg = /^k/i.test(w[2]);
    pounds = kg ? w[1] * 2.20462 : Number(w[1]);
    out.push(`Weight ${w[1]} ${kg ? 'kg' : 'lb'} = ${round(kg ? w[1] * 2.20462 : w[1] / 2.20462)} ${kg ? 'lb' : 'kg'}.`);
  }
  return { text: out.join(' '), longest, girth, pounds };
}

const GROUND = { lb: 150, length: 108, girth: 165 };

// Yes or No from the published size and weight limits of UPS Ground, FedEx
// Ground and USPS, or null when the question gives nothing to check.
export function fitVerdict(text) {
  const t = String(text ?? '');
  if (/173\.185\(f\)|(?:damaged|defective|recalled)[^.?]{0,60}(?:lithium|batter)/i.test(t) && /\b(?:air|aircraft|fly|flight)\b/i.test(t)) {
    return { verdict: 'not serviceable', summary: 'No. Under 49 CFR 173.185(f), damaged, defective or recalled lithium cells and batteries may go only by highway, rail or vessel, so air transport is not allowed, whatever the watt-hour rating. By those surface modes each one needs its own non-metallic inner packaging, cushioning that is non-combustible and non-conductive, a UN specification outer package meeting Packing Group I, and an outer mark saying it holds a damaged or defective lithium ion battery.' };
  }
  const usps = /\bUSPS\b/i.test(t);
  const ground = /\b(?:UPS|FedEx)\b/i.test(t) && !/same ?day|express|freight|overnight|international|\bair\b/i.test(t);
  if (usps === ground) return null;
  const { longest, girth, pounds } = parcelFacts(t);
  if (longest === null && pounds === null) return null;
  const r = (n) => Math.round(n * 10) / 10;
  if (usps) {
    if (girth === null) return null;
    const heavy = pounds !== null && pounds > 70;
    const weight = pounds === null ? '' : ` The weight of ${r(pounds)} lb is ${heavy ? 'over' : 'within'} the 70 lb limit.`;
    if (girth > 130) return { verdict: 'not serviceable', summary: `No. Length plus girth is ${r(girth)} in, which is over both USPS limits: 108 in for most services and 130 in for USPS Ground Advantage. The longest side is ${r(longest)} in.${weight} USPS will not accept this box at that size.` };
    if (heavy) return { verdict: 'not serviceable', summary: `No.${weight} Length plus girth is ${r(girth)} in.` };
    if (girth > 108) return { verdict: 'serviceable with restrictions', summary: `Yes with restrictions. Length plus girth is ${r(girth)} in, over the 108 in limit for most USPS services but within the 130 in limit for USPS Ground Advantage, so only Ground Advantage can take it, at oversized pricing.${weight}` };
    return { verdict: 'serviceable', summary: `Yes. Length plus girth is ${r(girth)} in, within the 108 in USPS limit.${weight}` };
  }
  const name = [/\bUPS\b/i.test(t) && 'UPS Ground', /\bFedEx\b/i.test(t) && 'FedEx Ground'].filter(Boolean).join(' and ');
  const over = [];
  if (pounds !== null && pounds > GROUND.lb) over.push(`the weight of ${r(pounds)} lb is over the ${GROUND.lb} lb limit`);
  if (longest !== null && longest > GROUND.length) over.push(`the length of ${r(longest)} in is over the ${GROUND.length} in limit`);
  if (girth !== null && girth > GROUND.girth) over.push(`length plus girth of ${r(girth)} in is over the ${GROUND.girth} in limit`);
  const limits = `The limits per package are ${GROUND.lb} lb (68 kg), ${GROUND.length} in (274 cm) long, and ${GROUND.girth} in (419 cm) in length plus girth.`;
  if (over.length) {
    const okWeight = pounds !== null && pounds <= GROUND.lb ? ` The weight of ${r(pounds)} lb is fine on its own.` : '';
    return { verdict: 'not serviceable', summary: `No. For ${name}, ${over.join(', and ')}. ${limits}${okWeight} A shipment this size has to go by freight (LTL) instead.` };
  }
  const zips = [...new Set(t.match(/\b\d{5}\b/g) ?? [])];
  // Hazardous contents need their own check, which this does not make.
  if (zips.length !== 2 || (/hazardous|hazmat|lithium|batter/i.test(t) && !/non-?\s?hazardous/i.test(t))) return null;
  if (zips.some((z) => /^(?:99[5-9]|96[789]|00[6-9])/.test(z))) return null;
  return { verdict: 'serviceable', summary: `Yes. ${name} delivers between ZIP codes ${zips[0]} and ${zips[1]}, both in the 48 contiguous states, and ${r(pounds ?? 0)} lb (${r((pounds ?? 0) / 2.20462)} kg) is within its limit. ${limits}${/non-?\s?hazardous/i.test(t) ? ' Non-hazardous contents need no dangerous goods paperwork; keep the safety data sheet to hand if they are chemicals.' : ''} This is from the published service rules, not a live check of the exact address.` };
}
