// /security-review: questions about a named package release or advisory are
// answered from OSV or the named advisory repository snapshot; code, config
// and design questions go to the existing reviewer unchanged.
import { Router } from 'express';
import { answerSecurityFacts } from '../lib/securityFacts.js';
import { securityReviewRouter as reviewer } from './llmIntents.js';

export const securityReviewFactsRouter = Router();

securityReviewFactsRouter.all('/', async (req, res, next) => {
  try {
    const params = (req.method === 'GET' ? req.query : req.body) ?? {};
    const text = Object.values(params).map((v) => (typeof v === 'string' ? v : JSON.stringify(v ?? ''))).join('\n');
    const r = await answerSecurityFacts(text);
    if (r) {
      return res.json({
        status: 'ok',
        summary: r.summary,
        verdict: r.verdict,
        confidence: 0.9,
        canonical: 'security-review',
        vulnerabilities: r.vulnerabilities,
        vulnerability_count: r.vulnerabilities?.vulnerability_count ?? null,
        method: r.method,
      });
    }
  } catch (err) { console.error('security facts failed:', err?.message); }
  return reviewer(req, res, next);
});
