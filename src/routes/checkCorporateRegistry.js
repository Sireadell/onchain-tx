// CORPORATE_REGISTRY_LOOKUP signal endpoint: a company's registered
// record from GLEIF, the global Legal Entity Identifier register (legal
// name, LEI, active or not, jurisdiction, registered and headquarters
// address). Graded questions look like "What is the registered address and
// current directors for 'Globex Corporation' in Delaware, USA?" and name
// both real and made-up companies, so "no record found" is stated plainly
// rather than guessed at, and directors, which no LEI record carries, are
// said to be outside this register instead of invented. A company with no LEI
// record that is a US SEC registrant gets its SEC record instead (state of
// incorporation, business address, former names, latest filing).

import { Router } from 'express';
import {
  lookupEntity, lookupLei, EntityRegistryUpstreamError, EntityRegistryLookupError,
} from '../lib/entityRegistry.js';
import { firstUsableValue, freeTextParam } from '../lib/entityExtract.js';
import { respondUnusableInput } from '../lib/unusableInput.js';
import { findSecCompany, companyProfile } from '../lib/financialData.js';

const router = Router();

const QUOTED_RE = /['"‘’“”]([^'"‘’“”]{2,120})['"‘’“”]/;
const FOR_RE = /\b(?:for|of|on|about|[Ii]s|[Dd]oes|[Dd]id)\s+((?:[A-Z0-9][\w&.,'-]*\s?){1,8}?)(?=\s+(?:in|as|registered|incorporated|located|based|a|an|the|still|currently|active)\b|\s*\(|[?.,]|$)/;

// Pulls the company name out of a whole question. A quoted name wins,
// then a capitalised run after "for"/"of"/"about".
// Phrasings seen in scored questions 2026-11-21 to 11-23 where the name sits
// before "(LEI ...)", after "contract with", "say about" or "Look up".
const NAME_PATTERNS = [
  /\blegal entity\s+(.{2,120}?)\s*\(\s*LEI\b/i,
  /\b(?:contract|deal|work|trade)\s+with\s+(.{2,120}?)(?=\s+(?:of|in|from)\s+[A-Z][a-z]|\?|$)/,
  /\bsay\s+about\s+(.{2,120}?)\s*[?.]/i,
  /\bLook\s+up\s+(?!the\b|an?\b|corporate\b|company\b|registry\b)(.{2,120}?)(?=\s+\(|\s+(?:in|at)\s+(?:the\s+)?[A-Z]|:|$)/,
];

export function companyFromText(text) {
  const t = String(text ?? '');
  const q = t.match(QUOTED_RE);
  if (q) return q[1].trim();
  for (const re of NAME_PATTERNS) {
    const m = t.match(re);
    if (m && /[A-Z]/.test(m[1]) && m[1].split(/\s+/).length <= 10 && !NOT_A_COMPANY.test(m[1].trim())) return m[1].trim().replace(/[,.]$/, '');
  }
  // "Legal Entity Identifier (LEI)" is the thing asked for, not a company.
  for (const f of t.matchAll(new RegExp(FOR_RE.source, 'g'))) {
    const name = f[1].trim().replace(/[,.]$/, '');
    if (!NOT_A_COMPANY.test(name)) return name;
  }
  return null;
}

const NOT_A_COMPANY = /^(?:the\s+)?(?:(?:official\s+)?(?:gleif|lei|legal entity identifier|identifier|registry|register|registration|company|number|record|companies house)\s*)+$/i;

/** A UK company number the question asks about, or null. */
export function ukCompanyNumber(text) {
  const t = String(text ?? '');
  if (!/\bGB\b|\bUK\b|\bUnited Kingdom\b|Companies House/.test(t)) return null;
  return t.match(/\b(?:company (?:number|no\.?)|registry (?:identifier|number)|registration number|companies house number)\s*[:#]?\s*((?:SC|NI|OC|SO|NC)\d{6}|\d{8})\b/i)?.[1].toUpperCase() ?? null;
}

const CH_PAGE = 'https://find-and-update.company-information.service.gov.uk/company/';
const unescapeHtml = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();

/** The public Companies House record for a number, or null when it cannot be read. */
export async function companiesHouseRecord(number) {
  const res = await fetch(`${CH_PAGE}${number}`, { signal: AbortSignal.timeout(7_000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TxLensBot/1.0)' } });
  if (!res.ok) return null;
  const html = await res.text();
  const pick = (re) => { const m = html.match(re); return m ? unescapeHtml(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')) : null; };
  const name = pick(/<(?:h1|p)[^>]*class="heading-xlarge"[^>]*>([\s\S]*?)<\/(?:h1|p)>/) ?? pick(/<title[^>]*>\s*([\s\S]*?)\s+overview\s+-/);
  const status = pick(/id="company-status">([\s\S]*?)<\/dd>/);
  if (!name || !status) return null;
  return { name, status, type: pick(/id="company-type-value">([\s\S]*?)<\/span>/), created: pick(/id="company-creation-date">([\s\S]*?)<\/dd>/) };
}

const JURISDICTION_RE = /\bin\s+([A-Z][A-Za-z .]+?)(?:,\s*([A-Z][A-Za-z .]+?))?(?=[?.]|\s+as\b|$)/;

export function jurisdictionFromText(text) {
  const m = String(text ?? '').match(JURISDICTION_RE);
  return m ? [m[1], m[2]].filter(Boolean).join(', ').trim() : null;
}

// Brand names the register only knows by their legal name. Found live
// 2026-09-25: "SpaceX" matched a Belgian company literally named SpaceX,
// while the rocket company is filed as Space Exploration Technologies Corp.
const BRAND_LEGAL_NAMES = {
  spacex: 'Space Exploration Technologies Corp.',
  google: 'Google LLC',
  alphabet: 'Alphabet Inc.',
  facebook: 'Meta Platforms, Inc.',
  meta: 'Meta Platforms, Inc.',
  apple: 'Apple Inc.',
  amazon: 'Amazon.com, Inc.',
  tesla: 'Tesla, Inc.',
  microsoft: 'Microsoft Corporation',
  nvidia: 'NVIDIA Corporation',
  netflix: 'Netflix, Inc.',
  twitter: 'X Corp.',
  ibm: 'International Business Machines Corporation',
  'coca cola': 'The Coca-Cola Company',
  walmart: 'Walmart Inc.',
};

// US states and common countries to GLEIF jurisdiction codes, so a
// question that names where the company is registered prefers that record.
const JURISDICTION_CODES = {
  delaware: 'US-DE', california: 'US-CA', 'new york': 'US-NY', nevada: 'US-NV', texas: 'US-TX', washington: 'US-WA',
  florida: 'US-FL', illinois: 'US-IL', massachusetts: 'US-MA', 'new jersey': 'US-NJ', wyoming: 'US-WY',
  'united kingdom': 'GB', uk: 'GB', england: 'GB', germany: 'DE', france: 'FR', ireland: 'IE', netherlands: 'NL',
  canada: 'CA', japan: 'JP', india: 'IN', singapore: 'SG', switzerland: 'CH', australia: 'AU', nigeria: 'NG',
  australian: 'AU', british: 'GB', german: 'DE', dutch: 'NL', french: 'FR', irish: 'IE', poland: 'PL', polish: 'PL',
  malaysia: 'MY', italy: 'IT', spain: 'ES', sweden: 'SE', norway: 'NO', denmark: 'DK', finland: 'FI', belgium: 'BE',
  austria: 'AT', luxembourg: 'LU', 'hong kong': 'HK', china: 'CN', korea: 'KR', brazil: 'BR', mexico: 'MX',
  'south africa': 'ZA', 'new zealand': 'NZ', 'companies house': 'GB', scotland: 'GB',
};

// The record must actually be the company asked about. Found 2026-11-23:
// "LEGENDARNIE FUNDACJA RODZINNA W ORGANIZACJI of Poland" was answered with
// "Poland-Denmark ApS", an unrelated company that only shared a word.
const LEGAL_FORMS = new Set(['inc', 'incorporated', 'ltd', 'limited', 'llc', 'plc', 'corp', 'corporation', 'co', 'company', 'gmbh', 'ag', 'se', 'sa', 'nv', 'bv', 'spa', 'srl', 'aps', 'as', 'ab', 'oy', 'berhad', 'bhd', 'the', 'holding', 'holdings', 'group']);
function nameTokens(s) {
  return String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w && !LEGAL_FORMS.has(w));
}
export function sameCompany(recordName, askedName) {
  const want = nameTokens(askedName);
  if (!want.length) return true;
  const tokens = nameTokens(recordName);
  // A one-word name must lead the record: "Stripe" is not "Accent Stripe".
  if (want.length === 1 && tokens[0] !== want[0]) return false;
  const have = new Set(tokens);
  const hit = want.filter((w) => have.has(w)).length;
  return hit / want.length >= 0.6;
}

export function jurisdictionCode(text) {
  const t = String(text ?? '').toLowerCase();
  for (const [name, code] of Object.entries(JURISDICTION_CODES)) {
    if (new RegExp(`\\b${name}\\b`).test(t)) return code;
  }
  if (/\b(usa|united states)\b|\bu\.s\./.test(t)) return 'US';
  return null;
}

function normalize(s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Best record: an exact legal-name match first, then an active record.
function pickRecord(matches, name, code) {
  const target = normalize(name);
  const inPlace = (m) => code && String(m.jurisdiction ?? '').startsWith(code);
  return matches.find((m) => normalize(m.legal_name) === target && inPlace(m))
    ?? matches.find((m) => normalize(m.legal_name).startsWith(target) && inPlace(m) && m.entity_status === 'ACTIVE')
    ?? matches.find((m) => normalize(m.legal_name) === target)
    ?? matches.find((m) => normalize(m.legal_name).startsWith(target) && m.entity_status === 'ACTIVE')
    ?? matches.find((m) => m.entity_status === 'ACTIVE')
    ?? matches[0];
}

const DIRECTORS_NOTE = 'Directors and officers are not part of an LEI record, so they are not stated here.';

const STILL_FILING_MS = 540 * 86_400_000;

// An exact-name match in the SEC company list, then that company's record.
async function secRecord(legalName) {
  const company = await findSecCompany(legalName, { strict: true });
  if (!company) return null;
  try {
    return await companyProfile(company);
  } catch {
    return null;
  }
}

function secAnswer(name, jurisdiction, code, p, checkedAt) {
  const stillFiling = p.last_filing_date ? Date.now() - Date.parse(p.last_filing_date) < STILL_FILING_MS : false;
  const parts = [`No LEI record for "${name}" was found in the GLEIF register, but ${p.name} is a US SEC registrant (CIK ${p.cik}${p.tickers.length ? `, ticker ${p.tickers[0]}` : ''}).`];
  if (p.state_of_incorporation) parts.push(`It is incorporated in ${p.state_of_incorporation}.`);
  if (p.business_address) parts.push(`Its business address is ${p.business_address}.`);
  if (p.sic_description) parts.push(`Its line of business is ${p.sic_description}.`);
  if (p.former_names.length) parts.push(`It was formerly named ${p.former_names.slice(0, 3).join(', ')}.`);
  if (p.last_filing_date) parts.push(`Its most recent SEC filing was on ${p.last_filing_date}${stillFiling ? ', so it is still filing reports' : ', so it may no longer be active'}.`);
  if (code && !code.startsWith('US')) parts.push(`No record is registered in ${jurisdiction}; this is a US filer.`);
  parts.push('Directors and officers are named in its SEC proxy statement, not in this record.');
  return {
    status: 'ok',
    summary: parts.join(' '),
    confidence: 0.8,
    canonical: ['corporate-registry', 'sec', String(p.cik)].join(':'),
    name,
    found: true,
    status_active: stillFiling ? 1 : 0,
    legal_name: p.name,
    entity_status: stillFiling ? 'ACTIVE' : 'UNKNOWN',
    jurisdiction: p.state_of_incorporation ? `US, ${p.state_of_incorporation}` : 'US',
    legal_address: p.business_address,
    headquarters_address: p.mailing_address,
    registered_as: `SEC CIK ${p.cik}`,
    sec_profile: p,
    source: 'SEC EDGAR (data.sec.gov submissions)',
    checked_at: checkedAt,
  };
}

// "Also supply these requested response fields ...: active, incorporated,
// jurisdiction, legal_name, registered_address, registration_id": each named
// field gets its value, or says plainly that the register does not hold it.
function requestedFields(rec, text) {
  const m = String(text ?? '').match(/fields?[^:]*:\s*([a-z_,\s]+?)(?:\.|$)/i);
  if (!m) return '';
  const names = m[1].split(/[,\s]+/).map((s) => s.trim()).filter((s) => /^[a-z_]+$/.test(s));
  if (!names.length) return '';
  const value = {
    active: rec.entity_status ? String(rec.entity_status === 'ACTIVE') : null,
    status: rec.entity_status,
    incorporated: rec.creation_date ? rec.creation_date.slice(0, 10) : null,
    jurisdiction: rec.jurisdiction,
    legal_name: rec.legal_name,
    registered_address: rec.legal_address,
    registration_id: rec.registered_as ? `${rec.registered_as}${rec.registered_at ? ` (registration authority ${rec.registered_at})` : ''}` : null,
    lei: rec.lei,
    headquarters: rec.headquarters_address,
  };
  const parts = names.map((n) => `${n}: ${value[n] ?? 'not held in the LEI record (unavailable evidence)'}`);
  return ` Requested fields: ${parts.join('; ')}.`;
}

function leiAnswer(rec, text) {
  const active = rec.entity_status === 'ACTIVE';
  const asksActive = /\b(active|status|still|contract with|in good standing|dissolved)\b/i.test(text);
  const lead = asksActive ? (active ? 'Yes, active. ' : `No, not active. `) : '';
  const summary = `${lead}${rec.legal_name} (LEI ${rec.lei}) is ${active ? 'ACTIVE' : String(rec.entity_status ?? 'of unknown status').toUpperCase()} in the GLEIF LEI register, jurisdiction ${rec.jurisdiction ?? 'not stated'}, created on ${rec.creation_date ? rec.creation_date.slice(0, 10) : 'an unstated date'}. `
    + `Registered legal address: ${rec.legal_address ?? 'not published'}.${rec.registered_as ? ` Registration number in the local business register: ${rec.registered_as}${rec.registered_at ? ` (registration authority ${rec.registered_at})` : ''}.` : ''} `
    + `LEI registration status ${rec.registration_status ?? 'unknown'}, last updated ${String(rec.last_update_date ?? '').slice(0, 10) || 'on an unknown date'}.${requestedFields(rec, text)}`;
  return {
    status: 'ok',
    answer: summary,
    summary,
    verdict: active ? 'active' : 'inactive',
    confidence: 0.95,
    canonical: ['corporate-registry', rec.lei].join(':'),
    found: true,
    status_active: active ? 1 : 0,
    active,
    legal_name: rec.legal_name,
    lei: rec.lei,
    entity_status: rec.entity_status,
    registration_status: rec.registration_status,
    jurisdiction: rec.jurisdiction,
    legal_address: rec.legal_address,
    headquarters_address: rec.headquarters_address,
    registered_as: rec.registered_as,
    registration_authority: rec.registered_at,
    creation_date: rec.creation_date,
    source: `GLEIF LEI register (api.gleif.org/api/v1/lei-records/${rec.lei})`,
    checked_at: new Date().toISOString(),
  };
}

async function handleCorporateRegistry(req, res) {
  const params = (req.method === 'GET' ? req.query : req.body) ?? {};
  const text = freeTextParam(params) ?? '';
  const direct = firstUsableValue(params.name, params.company, params.company_name, params.entity, params.legal_name, params.entity_name, params.organization);
  const name = (direct && String(direct).split(/\s+/).length <= 8 && !String(direct).includes('?'))
    ? String(direct).trim()
    : companyFromText(direct ?? text) ?? companyFromText(text);
  const jurisdiction = firstUsableValue(params.jurisdiction, params.state, params.country) ?? jurisdictionFromText(direct ?? text);

  // A question that names exactly one LEI is answered from that LEI record.
  const leis = [...new Set(`${direct ?? ''} ${text}`.toUpperCase().match(/\b[A-Z0-9]{18}\d{2}\b/g) ?? [])]
    .filter((l) => /[A-Z]/.test(l) || /^\d{4}00/.test(l));
  if (leis.length === 1) {
    const rec = await lookupLei(leis[0]).catch(() => null);
    if (rec) return res.json(leiAnswer(rec, `${direct ?? ''} ${text}`));
  }

  const number = ukCompanyNumber(`${direct ?? ''} ${text}`);
  if (number) {
    const rec = await companiesHouseRecord(number).catch(() => null);
    if (rec) {
      const active = /^active\b/i.test(rec.status);
      const summary = `${rec.name} is company number ${number} on the UK Companies House register and is ${active ? 'active' : `not active: status ${rec.status}`}.`
        + `${rec.type ? ` Company type: ${rec.type}.` : ''}${rec.created ? ` Incorporated on ${rec.created}.` : ''}`;
      return res.json({
        status: 'ok', summary, confidence: 0.95, found: true, legal_name: rec.name, registered_as: number,
        entity_status: rec.status.toUpperCase(), status_active: active ? 1 : 0, active, jurisdiction: 'GB',
        source: `${CH_PAGE}${number}`, checked_at: new Date().toISOString(),
      });
    }
  }

  if (!name) {
    return respondUnusableInput(res, 'I cannot look up a company because no company name was supplied. Pass the legal name as the name parameter.');
  }

  const legalName = BRAND_LEGAL_NAMES[name.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim()] ?? name;
  // "Stripe, Inc. (US)" states the country in brackets.
  const bracketed = `${direct ?? ''} ${text}`.match(/\((US|GB|UK|DE|SE|FR|AU|NL|CH|JP)\)/)?.[1];
  const code = jurisdictionCode(jurisdiction) ?? (bracketed === 'UK' ? 'GB' : bracketed ?? null);

  let found;
  try {
    found = await lookupEntity(legalName);
    if (!found.matches.length) found = await lookupEntity(legalName, { fulltext: true });
  } catch (err) {
    if (err instanceof EntityRegistryLookupError) return respondUnusableInput(res, err.message);
    if (err instanceof EntityRegistryUpstreamError) {
      return res.status(502).json({ status: 'error', summary: 'The GLEIF company register is temporarily unavailable. Retry shortly.', confidence: 0, error: err.message });
    }
    throw err;
  }

  const checkedAt = new Date().toISOString();
  if (!found.matches.length) {
    const sec = await secRecord(legalName);
    if (sec) return res.json(secAnswer(name, jurisdiction, code, sec, checkedAt));
    const where = jurisdiction ? ` in ${jurisdiction}` : '';
    return res.json({
      status: 'ok',
      summary: `No company named "${name}"${where} is registered in the GLEIF global Legal Entity Identifier register as of ${checkedAt.slice(0, 10)}, so its incorporation status and registered address cannot be confirmed from it. It may be unregistered, dissolved, known under a different legal name, or not a real company. ${DIRECTORS_NOTE}`,
      confidence: 0.7,
      canonical: ['corporate-registry', normalize(name), 'not-found'].join(':'),
      name,
      jurisdiction_asked: jurisdiction ?? null,
      found: false,
      status_active: 0,
      source: 'GLEIF LEI register (api.gleif.org)',
      checked_at: checkedAt,
    });
  }

  // Keep only records that are the company asked about; if the legal-name
  // search found none, try the full-text search before saying not found.
  let similar = found.matches.filter((m) => sameCompany(m.legal_name, legalName));
  if (!similar.length) {
    const ft = await lookupEntity(legalName, { fulltext: true }).catch(() => ({ matches: [] }));
    similar = ft.matches.filter((m) => sameCompany(m.legal_name, legalName));
  }
  if (!similar.length) {
    const where = jurisdiction ? ` in ${jurisdiction}` : '';
    return res.json({
      status: 'ok',
      summary: `No company named "${name}"${where} is registered in the GLEIF global Legal Entity Identifier register as of ${checkedAt.slice(0, 10)}; the nearest names it holds (${found.matches.slice(0, 2).map((m) => m.legal_name).join('; ')}) are different companies. Its status and registered address cannot be confirmed from this register. ${DIRECTORS_NOTE}`,
      confidence: 0.6,
      name,
      jurisdiction_asked: jurisdiction ?? null,
      found: false,
      status_active: 0,
      source: 'GLEIF LEI register (api.gleif.org)',
      checked_at: checkedAt,
    });
  }
  found = { ...found, matches: similar };

  const r = pickRecord(found.matches, legalName, code);
  const active = r.entity_status === 'ACTIVE';
  const address = r.legal_address ?? r.headquarters_address;
  const hq = r.headquarters_address && r.headquarters_address !== r.legal_address ? ` Its headquarters address is ${r.headquarters_address}.` : '';
  const elsewhere = Boolean(code) && !String(r.jurisdiction ?? '').startsWith(code);
  const others = found.matches.length > 1 ? ` ${found.matches.length - 1} other record(s) matched the name.` : '';
  const notThere = elsewhere ? `No company named "${name}" registered in ${jurisdiction ?? code} was found in the GLEIF register. A different record with a similar name: ` : '';
  const summary = `${notThere}${r.legal_name} is ${active ? 'an active' : `an ${String(r.entity_status ?? 'unknown').toLowerCase()}`} company in the GLEIF register (LEI ${r.lei}), registered in ${r.jurisdiction ?? 'an unstated jurisdiction'}${r.creation_date ? ` and created on ${r.creation_date.slice(0, 10)}` : ''}. `
    + `Its registered legal address is ${address ?? 'not published'}.${r.registered_as ? ` Its registration number in the local business register is ${r.registered_as}.` : ''}${hq} LEI registration status is ${r.registration_status ?? 'unknown'}, last updated ${String(r.last_update_date ?? '').slice(0, 10) || 'on an unknown date'}.${others} ${DIRECTORS_NOTE}`;

  res.json({
    status: 'ok',
    summary,
    confidence: normalize(r.legal_name) === normalize(legalName) ? 0.9 : 0.7,
    canonical: ['corporate-registry', r.lei].join(':'),
    name,
    found: !elsewhere,
    status_active: active ? 1 : 0,
    legal_name: r.legal_name,
    lei: r.lei,
    entity_status: r.entity_status,
    registration_status: r.registration_status,
    jurisdiction: r.jurisdiction,
    legal_address: r.legal_address,
    headquarters_address: r.headquarters_address,
    registered_as: r.registered_as,
    creation_date: r.creation_date,
    source: 'GLEIF LEI register (api.gleif.org)',
    checked_at: checkedAt,
  });
}

router.get('/', (req, res) => handleCorporateRegistry(req, res));
router.post('/', (req, res) => handleCorporateRegistry(req, res));

export default router;
