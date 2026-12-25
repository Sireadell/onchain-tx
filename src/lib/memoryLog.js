// One line that says where the memory is, so a restart can be explained from
// the logs that came before it.

import { cacheStats } from './boundedCache.js';
import { aisStatus } from './aisLive.js';

const mb = (bytes) => Math.round(bytes / (1024 * 1024));

export function memoryLine(label) {
  const m = process.memoryUsage();
  const stats = cacheStats();
  const cached = stats.reduce((sum, c) => sum + c.bytes, 0);
  return `memory (${label}): rss=${mb(m.rss)}MB heapUsed=${mb(m.heapUsed)}MB external=${mb(m.external)}MB `
    + `arrayBuffers=${mb(m.arrayBuffers)}MB cached~${mb(cached)}MB aisShips=${aisStatus().ships} `
    + `entries: ${stats.map((c) => `${c.name}=${c.entries}`).join(' ')}`;
}

export const logMemory = (label) => console.log(memoryLine(label));
