// SANCTIONS_SCREENING_MATCH signal endpoint. Given a person or entity name,
// screens it against the US Treasury OFAC SDN list (lib/sanctionsScreening.js)
// and reports whether it matches, and on what program, honestly reporting no
// match rather than a false positive or false certainty.

import { Router } from 'express';
import { screenName, screenAddress, SanctionsUpstreamError, OFAC_ATTRIBUTION } from '../lib/sanctionsScreening.js';
import { respondUnusableInput, quoteParam } from '../lib/unusableInput.js';
import { firstUsableValue } from '../lib/entityExtract.js';

const router = Router();

const PARAM_KEYS = [
  'name', 'entity', 'entity_name', 'person', 'person_name', 'company',
  'company_name', 'query', 'q', 'question', 'text', 'input', 'search',
];

const MAX_INPUT_CHARS = 2000;
const MAX_NAME_CHARS = 200;

// Digital currency addresses OFAC lists: Ethereum style (also USDT on ETH),
// Tron, and Bitcoin (legacy and bech32).
const ADDRESS_RES = [
  /\b0x[0-9a-fA-F]{40}\b/,
  /\bT[1-9A-HJ-NP-Za-km-z]{33}\b/,
  /\bbc1[02-9ac-hj-np-z]{11,71}\b/,
  /\b[13][1-9A-HJ-NP-Za-km-z]{25,34}\b/,
];

export function extractAddress(text) {
  for (const re of ADDRESS_RES) {
    const m = String(text).match(re);
    if (m) return m[0];
  }
  return null;
}

// Real scorer questions put the name in quotes inside a long sentence
// ("confirm whether 'MILCHAKOV, Alexey Yurevich' is a designated party"),
// so a quoted span is the strongest signal of what to screen. A single
// quote only counts when it opens after a space or punctuation, so the
// apostrophe in "company's" never starts one.
const QUOTED_RES = [
  /“([^”]{2,150})”/,
  /"([^"]{2,150})"/,
  /‘([^’]{2,150})’/,
  /(?:^|[\s(:,])'([^']{2,150}?)'(?=[\s,.;:?!)]|$)/,
];

export function extractQuotedName(text) {
  for (const re of QUOTED_RES) {
    const m = String(text).match(re);
    if (m && /[A-Za-z]/.test(m[1])) return m[1].trim();
  }
  return null;
}

// Unquoted fallback: the words between a lead-in ("screen", "whether",
// "is") and the list wording ("is sanctioned", "on the SDN list").
const UNQUOTED_RE = /(?:screen|check|whether|if|is|for|named|entity|person|company|individual)\s+([A-Z][\w.,&'\- ]{1,120}?)\s+(?:is\s+|are\s+|appears?\s+)?(?:sanctioned|on\s+(?:the\s+)?(?:US\s+)?(?:OFAC|SDN|sanctions?|treasury)|listed|designated|against|a\s+sanctioned)/;

// Strips question framing ("is X sanctioned", "check X against the OFAC
// list") down to the name itself, the same shallow-strip approach
// entityExtract.js's extractSubject uses for other intents.
const FRAMING_RE = /^\s*(?:is|are|check|screen|does|do|was|were)\b[^]*?\b(?:sanctioned|on\s+the\s+(?:ofac\s+)?(?:sdn\s+)?(?:sanctions\s+)?list|a\s+sanctioned\s+entity|banned|blacklisted|against\s+the\s+ofac\s+(?:sdn\s+)?list)?\s*/i;

// "Does NAME appear on OFAC ..." and "the vessel NAME." with the name in capitals.
const APPEARS_RE = /\b(?:Does|Do|Did|does|do|did)\s+(?:the\s+(?:company|entity|vessel|firm|person)\s+)?([A-Z0-9].{1,150}?)\s+appear\b/;
const KIND_NAME_RE = /\b(?:vessel|ship|tanker|company|firm|entity|supplier|bank)\s+(?:named\s+|called\s+)?([A-Z][A-Z0-9&'-]+(?:\s+[A-Z0-9][A-Z0-9&'-]*)*)(?=\s*(?:[.?,;:!]|$)|\s+[a-z])/;

export function extractName(text) {
  const quoted = extractQuotedName(text);
  if (quoted) return quoted.slice(0, MAX_NAME_CHARS);
  if (String(text).length > 60) {
    const m = String(text).match(UNQUOTED_RE);
    if (m) return m[1].replace(/[,.]+$/, '').trim().slice(0, MAX_NAME_CHARS);
  }
  const named = String(text).match(APPEARS_RE) ?? String(text).match(KIND_NAME_RE);
  if (named) return named[1].replace(/[,.]+$/, '').trim().slice(0, MAX_NAME_CHARS);
  const trimmed = text.replace(/\?+\s*$/, '').trim();
  // Only strip framing when it actually matched a leading interrogative;
  // otherwise a bare name would be untouched anyway since the regex
  // requires the leading keyword.
  const stripped = trimmed.replace(FRAMING_RE, '').replace(/^(?:whether|if)\s+/i, '').trim();
  const cleaned = (stripped || trimmed)
    .replace(/\b(?:is|are|sanctioned|on the (?:ofac )?(?:sdn )?(?:sanctions )?list|a sanctioned entity|banned|blacklisted|against the ofac (?:sdn )?list)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || trimmed).slice(0, MAX_NAME_CHARS);
}

function entryLine(m) {
  const programs = m.programs?.length ? m.programs.join(', ') : m.program;
  return [
    `Official name: ${m.name}`,
    `OFAC ID (ent_num): ${m.ent_num}`,
    m.type ? `Type: ${m.type}` : 'Type: entity',
    programs ? `Programs: ${programs}` : null,
    m.matched_alias ? `Matched alias: ${m.matched_alias}` : null,
    m.title ? `Title: ${m.title}` : null,
  ].filter(Boolean).join('. ');
}

const SOURCE_LINE = 'Source: US Treasury OFAC Specially Designated Nationals (SDN) list, sdn.csv with alt.csv aliases, treasury.gov.';

function summarize(name, result) {
  if (!result.matches.length) {
    return `No. No match for "${name}" on the US Treasury OFAC Specially Designated Nationals (SDN) list, names and aliases checked across ${result.total_records} records. ${SOURCE_LINE} This does not cover other sanctions or watch lists.`;
  }
  const top = result.matches[0];
  const lead = top.match_score >= 0.95 ? `Yes. "${name}" is on the OFAC SDN list.` : `Possible match. "${name}" closely matches an OFAC SDN entry (match score ${top.match_score}).`;
  const others = result.matches.slice(1, 3).map((m) => `${m.name} (ent_num ${m.ent_num})`);
  return `${lead} ${entryLine(top)}.${others.length ? ` Other possible matches: ${others.join('; ')}.` : ''} ${SOURCE_LINE}`;
}

function summarizeAddress(address, result) {
  if (!result.matches.length) {
    return `No. The address ${address} is not listed as a digital currency address on the US Treasury OFAC SDN list (${result.total_records} records checked). ${SOURCE_LINE}`;
  }
  const top = result.matches[0];
  return `Yes. The ${top.currency} address ${top.address} is listed on the OFAC SDN list as a digital currency address of ${top.name}. ${entryLine(top)}. ${SOURCE_LINE}`;
}

async function handleSanctionsScreening(req, res) {
  const params = (req.method === 'GET' ? req.query : req.body) ?? {};
  const candidates = PARAM_KEYS.map((k) => params[k]);
  for (const [key, value] of Object.entries(params)) {
    if (!PARAM_KEYS.includes(key)) candidates.push(value);
  }
  const strings = candidates
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => v.trim().slice(0, MAX_INPUT_CHARS));

  const rawInput = firstUsableValue(...strings);
  if (!rawInput) {
    return respondUnusableInput(
      res,
      'I cannot screen for sanctions because no name was supplied. Pass a person or entity name as the name parameter.',
    );
  }

  const address = extractAddress(rawInput);
  if (address) return answerAddress(res, address);

  const name = extractName(rawInput);
  if (!name || name.length < 2 || /^\d+$/.test(name)) {
    return respondUnusableInput(
      res,
      `${quoteParam(rawInput)} does not name a person or entity to screen. Pass a name such as "John Smith" or a company name.`,
    );
  }

  let result;
  try {
    result = await screenName(name);
  } catch (err) {
    if (err instanceof SanctionsUpstreamError) {
      return res.status(502).json({
        status: 'error',
        summary: `The OFAC sanctions list is temporarily unavailable, so ${quoteParam(name)} could not be screened. Retry shortly.`,
        confidence: 0,
        error: err.message,
      });
    }
    throw err;
  }

  const matched = result.matches.length > 0;
  const top = result.matches[0];
  res.json({
    status: 'ok',
    summary: summarize(name, result),
    on_sdn_list: matched && top.match_score >= 0.95,
    official_name: top?.name ?? null,
    ofac_id: top?.ent_num ?? null,
    programs: top?.programs ?? [],
    confidence: matched ? Math.max(0.5, result.matches[0].match_score) : 0.75,
    canonical: ['sanctions-screening', name.toLowerCase().replace(/\s+/g, '-')].join(':'),
    query: name,
    matched,
    matches: result.matches,
    records_screened: result.total_records,
    source: 'OFAC SDN list (treasury.gov)',
    attribution: OFAC_ATTRIBUTION,
    checked_at: new Date().toISOString(),
  });
}

async function answerAddress(res, address) {
  let result;
  try {
    result = await screenAddress(address);
  } catch (err) {
    if (err instanceof SanctionsUpstreamError) {
      return res.status(502).json({
        status: 'error',
        summary: `The OFAC sanctions list is temporarily unavailable, so ${address} could not be screened. Retry shortly.`,
        confidence: 0,
        error: err.message,
      });
    }
    throw err;
  }
  const matched = result.matches.length > 0;
  const top = result.matches[0];
  return res.json({
    status: 'ok',
    summary: summarizeAddress(address, result),
    confidence: matched ? 0.98 : 0.8,
    canonical: `sanctions-screening:${address.toLowerCase()}`,
    query: address,
    matched,
    on_sdn_list: matched,
    official_name: top?.name ?? null,
    ofac_id: top?.ent_num ?? null,
    programs: top?.programs ?? [],
    matches: result.matches,
    records_screened: result.total_records,
    source: 'OFAC SDN list (treasury.gov)',
    attribution: OFAC_ATTRIBUTION,
    checked_at: new Date().toISOString(),
  });
}

router.get('/', (req, res) => handleSanctionsScreening(req, res));
router.post('/', (req, res) => handleSanctionsScreening(req, res));

export default router;
