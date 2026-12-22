// /wash-trading: questions carrying maker figures, or naming a token and day
// covered by the meme coin study, are screened from facts; everything else
// goes to the existing LLM judge unchanged.
import { Router } from 'express';
import { screenWashQuestion } from '../lib/washScreen.js';
import { washTradingRouter as washJudge } from './newIntents.js';

export const washTradingRouter = Router();

washTradingRouter.all('/', async (req, res, next) => {
  try {
    const params = (req.method === 'GET' ? req.query : req.body) ?? {};
    const text = Object.values(params).map((v) => (typeof v === 'string' ? v : JSON.stringify(v ?? ''))).join('\n');
    const r = screenWashQuestion(text);
    if (r) {
      return res.json({
        status: 'ok',
        summary: r.summary,
        verdict: r.verdict,
        confidence: r.verdict === 'Insufficient data' ? 0.4 : 0.85,
        canonical: 'wash-trading-detection',
        ...(r.wash_volume_pct != null ? {
          wash_volume_pct: r.wash_volume_pct,
          wash_maker_count: r.wash_maker_count,
          maker_count: r.maker_count,
          total_volume_usd: r.total_volume_usd,
        } : {}),
        method: r.method,
        source: 'https://zenodo.org/records/17830944',
      });
    }
  } catch { /* fall through to the judge */ }
  return washJudge(req, res, next);
});
