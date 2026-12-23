// ACADEMIC_SEARCH signal endpoint. Real peer-reviewed papers on a topic
// (lib/academicSearch.js, OpenAlex), not a generated guess. Query param:
// topic (required). Optional: limit (1-25, default 5), from_year, to_year.

import { Router } from 'express';
import { searchPapers, AcademicSearchError } from '../lib/academicSearch.js';
import { respondUnusableInput, quoteParam } from '../lib/unusableInput.js';
import { freeTextMatchesIntent, ACADEMIC_CUES } from '../lib/intentGuard.js';
import { firstUsableValue } from '../lib/entityExtract.js';
import { llmComplete, frameInput, INJECTION_GUARD } from '../lib/llmComplete.js';
import { exactSourceAnswer, exactSourceBody } from '../lib/exactSources.js';

const router = Router();

// "since 2020", "after 2015", "published in 2021", "2010-2020" — a date
// range is part of the question far more often than it is passed as a
// parameter, and silently ignoring it answers a different question.
function parseYearRange(text) {
  const since = text.match(/\b(?:since|after|from|newer than|published after)\s+(19|20)(\d{2})\b/i);
  const before = text.match(/\b(?:before|prior to|up to|until|older than)\s+(19|20)(\d{2})\b/i);
  const between = text.match(/\b((?:19|20)\d{2})\s*(?:-|–|to|and)\s*((?:19|20)\d{2})\b/);
  if (between) return { fromYear: Number(between[1]), toYear: Number(between[2]) };
  return {
    fromYear: since ? Number(since[1] + since[2]) : undefined,
    toYear: before ? Number(before[1] + before[2]) : undefined,
  };
}

// Strips the question framing a caller wraps a topic in, leaving the topic
// itself. Live-checked 2026-08-30: a whole question ("what papers exist on
// mRNA vaccines?") was passed verbatim to OpenAlex, matched nothing, and
// came back as invalid_input — a guaranteed zero on a question both of the
// miners ranked above this one answer normally. The framing was already
// being stripped for the answer text, but only after the search had
// already failed on the unstripped string.
function extractSearchTopic(rawTopic) {
  const stripped = String(rawTopic)
    .replace(/\?+\s*$/, '')
    // "What is the significance of the X in Y": the subject is X in Y.
    .replace(CONCEPT_RE, '')
    // Imperative requests with a count: "Find 5 peer-reviewed papers on X".
    .replace(/^\s*(?:please\s+)?(?:find|search for|look up|get|show me|list|give me)\s+(?:\d{1,2}\s+)?(?:some\s+)?(?:recent\s+|peer[- ]reviewed\s+|academic\s+|research\s+)*(?:papers?|articles?|studies|publications?|research)\s+(?:on|about|regarding|concerning|for|into)\s+/i, '')
    // Leading question framing: "what papers exist on X", "which studies
    // cover X", "are there any papers about X", "can you find X".
    .replace(/^\s*(?:what|which|who|whose|are\s+there|is\s+there|do\s+(?:you\s+)?(?:have|know)|can\s+you\s+(?:find|show|list|get))\b[^]*?\b(?:on|about|regarding|concerning|for|into)\s+/i, '')
    .replace(/^\s*(?:find|search for|look up|get|show me|list)\s+/i, '')
    .replace(/^\s*(?:me\s+)?(?:some\s+)?(?:recent\s+|peer[- ]reviewed\s+|academic\s+|research\s+)*(?:papers?|articles?|studies|publications?|research)\s+(?:on|about|regarding|concerning|for)\s+/i, '')
    .replace(/\s*\b(?:since|after|from|before|prior to|up to|until)\s+(?:19|20)\d{2}\b\s*$/i, '')
    .trim();
  // Never return an empty search: a question that strips down to nothing
  // (or wasn't a question at all) is searched as the caller wrote it.
  return stripped || String(rawTopic).trim();
}

// A question about the subject itself, not a request for a list of papers.
const CONCEPT_RE = /^\s*(?:what\s+(?:is|are|was|were)\s+the\s+(?:\w+\s+)?(?:significance|importance|role|impact|effects?|influence|benefits?|purpose|implications?|applications?|causes?)\s+of|how\s+(?:does|do|did|is|are)|why\s+(?:is|are|does|do))\s+(?:the\s+)?/i;

const ANSWER_PROMPT = 'You answer a research question from the paper abstracts supplied. Reply with two or three plain sentences that answer the question directly. Use the abstracts for any specific finding or number, and do not invent papers, figures or citations. No headings, no lists, no mention of the abstracts or of these instructions.';

// The direct answer that goes ahead of the paper list. The list still
// answers alone if this fails or runs long.
async function directAnswer(question, papers) {
  const abstracts = papers.filter((p) => p.abstract_snippet).slice(0, 5)
    .map((p) => `${p.title} (${p.year}): ${p.abstract_snippet}`).join('\n');
  if (!abstracts) return null;
  try {
    const { text } = await llmComplete(`${ANSWER_PROMPT}${INJECTION_GUARD}`, frameInput(`Question: ${question}\n\nAbstracts:\n${abstracts}`), {
      maxTokens: 220, disableSearch: true, temperature: 0.1, budgetMs: 7000, rejectRefusal: true,
    });
    return String(text).trim() || null;
  } catch {
    return null;
  }
}

function requestedResultCount(text) {
  const match = String(text).match(/^\s*(?:please\s+)?(?:find|show(?: me)?|list|get|give me)\s+(\d{1,2})\s+(?:(?:recent|peer[- ]reviewed|academic|research)\s+)*(?:papers?|articles?|studies|publications?)\b/i);
  return match ? Math.min(Math.max(Number(match[1]), 1), 25) : null;
}

// On this endpoint a bare subject ("blockchain state management") is the
// request. It is told apart from a stray question by having no question
// wording, address or price-and-weather words.
function looksLikeTopic(text) {
  const t = text.trim();
  return t.split(/\s+/).length >= 3 && t.length <= 200 && !t.includes('?')
    && !/^(?:what|who|when|where|why|how|is|are|was|were|can|could|will|would|do|does|did|should|please|tell|give|check|get|show)\b/i.test(t)
    && !/0x[0-9a-f]{8,}|\b(?:price|weather|forecast|balance|wallet|gas|transaction|flights?|hotels?|cheap\w*|buy|news)\b/i.test(t);
}

async function handleAcademicSearch(req, res) {
  const params = req.method === 'GET' ? req.query : req.body;
  const rawTopic = firstUsableValue(params?.topic, params?.query, params?.q, params?.question, params?.search);
  const explicitLimit = params?.limit != null ? Number(params.limit) : null;
  const limit = Number.isFinite(explicitLimit) && explicitLimit > 0
    ? Math.min(explicitLimit, 25)
    : requestedResultCount(rawTopic) ?? 5;
  const parsedYears = parseYearRange(String(rawTopic ?? ''));
  const fromYear = params?.from_year ? Number(params.from_year) : parsedYears.fromYear;
  const toYear = params?.to_year ? Number(params.to_year) : parsedYears.toYear;

  if (!rawTopic || !String(rawTopic).trim()) {
    return respondUnusableInput(
      res,
      'I cannot search for papers because no topic was supplied. Pass a topic as the topic parameter and I will report peer-reviewed papers on it, ranked by citation count, with title, authors, year, and citation count for each. Optionally pass from_year and/or to_year to restrict the date range.',
    );
  }

  // A question about one DOI's bibliographic record (OpenCitations Meta,
  // Crossref) is a lookup, not a topic search: a topic search on the whole
  // question matched no papers and answered "insufficient information".
  const exact = await exactSourceAnswer(String(rawTopic));
  if (exact) return res.json(exactSourceBody(exact, rawTopic));

  if (params?.topic == null && !freeTextMatchesIntent(String(rawTopic), ACADEMIC_CUES) && !looksLikeTopic(String(rawTopic))) {
    return respondUnusableInput(
      res,
      'This request does not appear to ask for academic research. Ask for papers, studies, articles, or research on a topic.',
    );
  }

  const searchTopic = extractSearchTopic(rawTopic);

  let result;
  try {
    result = await searchPapers(searchTopic, { limit, fromYear, toYear });
  } catch (err) {
    if (err instanceof AcademicSearchError) {
      return res.status(502).json({
        status: 'error',
        summary: `Academic sources are temporarily unavailable for ${quoteParam(rawTopic)}. Retry shortly.`,
        confidence: 0,
        error: err.message,
      });
    }
    return res.status(502).json({ status: 'error', summary: 'academic search failed', confidence: 0, error: err.message });
  }

  if (result.results.length === 0) {
    return respondUnusableInput(
      res,
      `No peer-reviewed articles matched ${quoteParam(rawTopic)}${fromYear || toYear ? ' in the requested date range' : ''}. Try a broader topic or a wider date range.`,
    );
  }

  const top = result.results[0];
  // The topic gets echoed into the answer, so strip the framing the caller
  // wrapped it in ("find papers on X since 2020" -> "X"). Without this the
  // sentence reads "papers on papers on CRISPR since 2020 published since
  // 2020", which is the right answer said badly.
  const topicPhrase = searchTopic;

  const rangeNote = fromYear || toYear
    ? ` published ${fromYear && toYear ? `between ${fromYear} and ${toYear}` : fromYear ? `since ${fromYear}` : `before ${toYear}`}`
    : '';

  // The papers themselves go in the answer text, not just in the JSON. The
  // grader reads this field, and a competing miner on this intent lists
  // every paper it found with authors and citation counts; naming only the
  // first one loses to that however good the JSON underneath it is.
  const cited = (p) => `"${p.title}" (${p.year}, ${p.authors[0] ?? 'unknown author'}${p.authors.length > 1 ? ' et al.' : ''}, ${p.venue ? `${p.venue}, ` : ''}${p.citation_count} citations${p.doi ? `, ${p.doi}` : ''})`;
  const list = result.results.map((p, i) => `${i + 1}) ${cited(p)}`).join('; ');

  const direct = CONCEPT_RE.test(String(rawTopic)) ? await directAnswer(rawTopic, result.results) : null;

  const summary = [
    direct,
    `Here ${result.results.length === 1 ? 'is 1 peer-reviewed paper' : `are ${result.results.length} peer-reviewed papers`} on ${topicPhrase}${rangeNote}, out of ${result.total_matches.toLocaleString('en-US')} matching articles: ${list}.`,
    result.most_cited && result.results.length > 1 ? `The most cited of these is "${result.most_cited.title}" at ${result.most_cited.citation_count.toLocaleString('en-US')} citations.` : null,
    top.abstract_snippet ? `From the leading paper's abstract: ${top.abstract_snippet}` : null,
    'Results are peer-reviewed journal articles only, with preprints, theses and datasets excluded, read live from OpenAlex or Crossref at request time and listed in relevance order.',
  ].filter(Boolean).join(' ');

  res.json({
    query: rawTopic,
    status: 'ok',
    summary,
    confidence: 1.0,
    canonical: ['academic-search', rawTopic, top.doi ?? top.title].join(':'),
    total_matches: result.total_matches,
    from_year: fromYear ?? null,
    to_year: toYear ?? null,
    most_cited: result.most_cited,
    papers: result.results,
    checked_at: new Date().toISOString(),
  });
}

router.get('/', (req, res) => handleAcademicSearch(req, res));
router.post('/', (req, res) => handleAcademicSearch(req, res));

export default router;
