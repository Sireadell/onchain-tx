import { Router } from 'express';
import { keyReport } from '../lib/keyHealth.js';

const router = Router();

router.get('/', (req, res) => {
  res.json({ status: 'ok' });
});

// Which outside keys are running out, by variable name only.
router.get('/keys', (req, res) => {
  res.json(keyReport());
});

export default router;
