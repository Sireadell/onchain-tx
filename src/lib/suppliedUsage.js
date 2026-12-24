// Answers resource questions from the figures they contain. Percentages and
// ratios are worked out here rather than by a model. A question about a
// machine of the caller's own, with no figures, is said to be unreadable.

import { modelAnswer } from './bestEffort.js';

const PAIR = /\b(cpu|mem|memory|iops|disk|throttle|queue|conn|connections|lag|gpu|net|network)\s*=\s*(\d{1,12}(?:\.\d{1,6})?)(?:\s?(%|[A-Za-z]{1,6}(?:\/s)?\b(?!\s*=)))?/gi;
const LOADS = { cpu: 'CPU', mem: 'memory', memory: 'memory', iops: 'disk IOPS', disk: 'disk', conn: 'connections', connections: 'connections', gpu: 'GPU', net: 'network', network: 'network' };
const FIGURE = /(?<![\d,.])\d[\d,.]{0,20}\s?(?:%|[MG]bit\/s|[GM]iB\b|GB\b|vCPU\b|m\b|ms\b)|\bnr_\w+\s+\d+|\$\s?\d/gi;
const OWN_MACHINE = /\b(?:my|our)\s+(?:own\s+)?(?:vm|server|instance|cluster|container|pod|node|database|host)\b/i;
const DATASET = /\bclusterdata\b|\btrace interval\b|\bjob\s+\d{6,}/i;

const pct = (n) => Number(n.toFixed(2));
const band = (v) => (v >= 90 ? 'saturated' : v >= 75 ? 'tight' : 'within normal range');
const num = (s) => Number(String(s).replace(/,/g, '').replace(/\.$/, ''));
const mbit = (value, prefix) => num(value) * (prefix.toUpperCase() === 'G' ? 1000 : 1);
const SCALE = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };
const MAX_CHARS = 6000;

/** Verdict and sums the text's own figures support. */
export function usageFacts(text) {
  const t = String(text ?? '').slice(0, MAX_CHARS);
  const facts = [];
  const pairs = [...t.matchAll(PAIR)].map((m) => ({ key: m[1].toLowerCase(), value: Number(m[2]), unit: m[3] ?? '' }));
  if (pairs.length) {
    // Only a percentage can be judged as a load; "240 connections" cannot.
    const load = (p) => LOADS[p.key] && p.unit === '%';
    const hot = pairs.filter((p) => load(p) && p.value >= 90);
    const tight = pairs.filter((p) => load(p) && p.value >= 75 && p.value < 90);
    const throttle = pairs.find((p) => p.key === 'throttle' && p.unit === '%' && p.value >= 5);
    const named = (list) => list.map((p) => `${LOADS[p.key]} ${p.value}%`).join(' and ');
    if (hot.length) facts.push(`No margin: ${named(hot)} ${hot.length === 1 ? 'is' : 'are'} saturated`);
    else if (tight.length) facts.push(`Little margin: ${named(tight)} ${tight.length === 1 ? 'is' : 'are'} tight`);
    else if (throttle) facts.push('Constrained by throttling');
    else if (pairs.some(load)) facts.push('Normal, not exhausted');
    if (throttle) facts.push(`throttling ${throttle.value}% shows work is being held back`);
    for (const p of pairs) {
      if (p.key === 'throttle' || hot.includes(p) || tight.includes(p)) continue;
      if (load(p)) facts.push(`${LOADS[p.key]} ${p.value}% is ${band(p.value)}`);
      else facts.push(`${p.key} ${p.value}${p.unit}${p.key === 'queue' && p.value >= 8 ? ' is a long queue, so requests are waiting' : ''}`);
    }
  }
  const RATE = String.raw`(\d[\d,.]{0,20})\s?([MG])bit`;
  const cap = new RegExp(String.raw`\bcap\b[^.]{0,80}?${RATE}`, 'i').exec(t);
  const sends = new RegExp(String.raw`\b(?:sends|sent|transmits|tx)\b[^.\d]{0,20}${RATE}`, 'i').exec(t);
  const receives = new RegExp(String.raw`\b(?:receives|received|rx)\b[^.\d]{0,20}${RATE}`, 'i').exec(t);
  if (cap && sends && receives) {
    const used = mbit(sends[1], sends[2]) + mbit(receives[1], receives[2]);
    const total = mbit(cap[1], cap[2]);
    const share = pct((used / total) * 100);
    const line = /\balert\b[^.\d]{0,30}(\d{1,3}(?:\.\d+)?)\s*%/i.exec(t)?.[1];
    facts.unshift(`${line ? (share >= Number(line) ? 'Alert' : 'No alert') : 'Share of cap'}: ${used} of ${total} Mbit/s is ${share}% of the cap${line ? `, ${share >= Number(line) ? 'at or above' : 'below'} the ${line}% alert line` : ''}`);
  }
  const periods = /\bnr_periods\D{0,5}(\d[\d,]*)/i.exec(t);
  const throttled = /\bnr_throttled\D{0,5}(\d[\d,]*)/i.exec(t);
  if (periods && throttled) facts.unshift(`CPU throttling: ${num(throttled[1])} of ${num(periods[1])} periods, ${pct((num(throttled[1]) / num(periods[1])) * 100)}%, were throttled`);
  const spend = /\$\s?(\d[\d,.]{0,20})(?:\s?(k|m|bn|b|thousand|million|billion)\b)?/i.exec(t);
  const requests = /(?<![\d,])(\d[\d,]{3,20})`?\s*(?:\*\*)?\s*(?:total\s+)?(?:successful\s+)?(?:API\s+)?requests|requests[^.]{0,30}?\b(?:is|are)\s+`?(\d[\d,]{3,20})/i.exec(t);
  const per = /per\s+(\d+)?\s*(million|thousand)/i.exec(t);
  if (spend && requests && per) {
    const size = (per[1] ? Number(per[1]) : 1) * (per[2].toLowerCase() === 'million' ? 1e6 : 1e3);
    const cost = ((num(spend[1]) * (SCALE[spend[2]?.toLowerCase()] ?? 1)) / num(requests[1] ?? requests[2])) * size;
    facts.unshift(`Cost per ${per[1] ?? 1} ${per[2].toLowerCase()} requests: $${cost.toFixed(2)}`);
  }
  return facts;
}

const PROMPT = 'You answer a question about computing resources using only the figures it gives and the computed facts after it, which are exact. '
  + 'Open with the direct verdict or value asked for, with the figures behind it, quoting the numbers. Then, only where the figures show it, say what is the bottleneck, what is healthy and what to do. At most 4 sentences. Plain text, no markdown.';

const reply = (summary, confidence, source) => ({ status: 'ok', summary, answer: summary, confidence, source, checked_at: new Date().toISOString() });

/** A response body for a question that carries its own data, else null. */
export async function answerFromQuestion(question) {
  const t = String(question ?? '').trim().slice(0, MAX_CHARS);
  if (!t) return null;
  const facts = usageFacts(t);
  if (facts.length || (t.match(FIGURE)?.length ?? 0) >= 2) {
    const out = await modelAnswer(PROMPT, facts.length ? `${t}\nComputed facts: ${facts.join('; ')}` : t, { maxTokens: 350, budgetMs: 12_000 });
    if (out) return reply(out.text, 0.85, 'the figures supplied in the question');
    if (facts.length) return reply(`${facts.join('; ')}.`, 0.85, 'the figures supplied in the question');
    return reply(`The question supplies its own figures, but they could not be assessed right now: ${t}`, 0.3, 'the figures supplied in the question');
  }
  if (OWN_MACHINE.test(t) || DATASET.test(t)) {
    return reply(`${DATASET.test(t) ? 'That trace dataset is not read by this service' : 'That machine cannot be read: this service has no access to your monitoring'}, so no usage figure is stated for it. Send the CPU, memory, disk or network readings and they will be assessed.`, 0.4, 'none');
  }
  return null;
}
