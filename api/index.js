import { buildApp } from '../src/app.js';
import { prefetchSdnList } from '../src/lib/sanctionsScreening.js';
import { prewarmMacroCache } from '../src/lib/macroData.js';
import { prewarmProtocolTvl } from '../src/lib/defiLlamaApi.js';

prefetchSdnList();
prewarmMacroCache().catch(() => {});
prewarmProtocolTvl().catch(() => {});

export default buildApp();
