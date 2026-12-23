import test from 'node:test';
import assert from 'node:assert/strict';
import { conceptQuestion, createConceptQuestionMiddleware, scenarioQuestion, hashrateFacts } from './conceptQuestion.js';

const general = [
  ['/embedding', "How does Matryoshka Representation Learning (MRL) allow reducing an embedding's dimension from 1024 to 256 without retraining?"],
  ['/embedding', 'In FAISS, what is the difference between IndexFlatIP / IndexFlatL2 and IndexHNSWFlat?'],
  ['/wallet-balance', "How do you check an address's native ETH balance versus an ERC-20 token balance via Ethereum JSON-RPC?"],
  ['/loan-interest-rate-quote', 'Compute the monthly payment formula for a fixed-rate amortizing mortgage of principal P, monthly rate r, and N months.'],
  ['/news-headlines', "A news API returns 30 headlines for 'AI regulation'; 18 are slight title variations of the exact same EU AI Act milestone. How should a well-engineered headline list present them?"],
  ['/image-captioning', "When captioning a bar chart showing quarterly company revenue from Q1 to Q4, why is a 10-word alt text like 'Quarterly revenue bar chart' insufficient?"],
  ['/news-search', 'When evaluating news search results for a contested breaking event, why should an aggregator report publication date, outlet name, and link for each cited article?'],
  ['/satellite-imagery', 'In Landsat 8/9 imagery over a forested area before and after wildfire, how is dNBR (differenced Normalized Burn Ratio) computed and what does a high positive dNBR signify?'],
  ['/ip-geolocate', 'Why can IP geolocation databases report different cities for anycast IP addresses like 1.1.1.1 or 8.8.8.8?'],
  ['/onchain-metric-verify', "What does Ethereum's eth_getBlockByNumber('finalized', false) return compared with 'latest'?"],
  ['/url-safe', 'Does seeing `https://` and a green padlock icon in the browser prove a newly registered domain `metamask-airdrop-claim[.]top` is safe and legitimate?'],
  ['/macro-economic-indicator', 'What is the IPCA-15?'],
];
const lookups = [
  ['/url-safe', 'Does https://example.com prove safe?'],
  ['/ip-geolocate', 'Where is 8.8.8.8?'],
  ['/macro-economic-indicator', 'What is the CPI?'],
  ['/macro-economic-indicator', 'What is the latest IPCA-15 reading for Brazil?'],
  ['/onchain-metric-verify', 'What is the total supply of USDC?'],
  ['/news-search', 'Breaking news on the port strike'],
  ['/satellite-imagery', 'Latest Sentinel-2 image of Lagos'],
  ['/embedding', 'Generate an embedding for: how do vaccines work?'],
  ['/embedding', 'The quick brown fox'],
  ['/tts', 'Convert this to speech: "How do I get to the station?"'],
  ['/wallet-balance', 'How do I see the balance of 0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045?'],
  ['/wallet-balance', 'How much ETH does vitalik.eth hold?'],
  ['/loan-interest-rate-quote', 'How is the payment calculated on a $300,000 mortgage at 6.5%?'],
  ['/loan-interest-rate-quote', 'What is the current 30-year mortgage rate?'],
  ['/news-headlines', 'How does the Fed decision affect markets?'],
  ['/news-search', 'Latest news on AI regulation'],
  ['/gas-price', 'How does EIP-1559 work?'],
];

test('general questions are recognised on the listed lookups', () => {
  for (const [path, question] of general) assert.equal(conceptQuestion(path, { question }), question, question);
});

test('real lookups are left to their route', () => {
  for (const [path, question] of lookups) assert.equal(conceptQuestion(path, { question }), null, question);
  assert.equal(conceptQuestion('/embedding', { question: general[1][1], text: 'embed me' }), null);
});

function run(complete, question = general[1][1]) {
  return new Promise((resolve) => {
    const res = { json: (body) => resolve({ body }) };
    createConceptQuestionMiddleware({ complete })({ path: '/embedding', method: 'GET', query: { question } }, res, () => resolve({ next: true }));
  });
}

test('answers a general question in the usual shape', async () => {
  const { body } = await run(async () => ({ text: 'Flat is exact, HNSW is approximate.' }));
  assert.equal(body.status, 'ok');
  assert.equal(body.summary, 'Flat is exact, HNSW is approximate.');
  assert.equal(typeof body.confidence, 'number');
});

test('falls through to the route when the answer fails or is empty', async () => {
  assert.deepEqual(await run(async () => { throw new Error('down'); }), { next: true });
  assert.deepEqual(await run(async () => ({ text: ' ' })), { next: true });
});

test('cases that state their own facts are judged from them', () => {
  const cases = [
    ['/email-security', "Email from 'admin@your-company-payroll.net' display name 'HR Payroll'. SPF passes, DKIM passes. Subject 'Urgent: Direct Deposit Update Required'. Reply-To 'payroll-updates@gmail.com'. Should this be considered phishing?"],
    ['/url-safe', 'Is https://tax-refund-portal-2026-claim.top/verify-ssn safe to use? WHOIS shows the domain was registered 36 hours ago and it asks for Social Security number and banking login credentials.'],
    ['/customer-ticket-resolution', 'Webhook deliveries stopped after rotating their TLS certificate. Identify the two most common root causes to verify first.'],
    ['/mining-hashprice', 'Compare Braiins estimated hashrate (921.31 EH/s) vs reported 30-day average (982.43 EH/s) and current difficulty (134676186573113).'],
  ];
  for (const [path, question] of cases) assert.equal(scenarioQuestion(path, { question }), question, question);
  for (const [path, question] of [
    ['/email-security', 'Does github.com pass SPF and DMARC?'],
    ['/url-safe', 'Is https://example.com safe?'],
    ['/customer-ticket-resolution', 'Customer says the app crashes on login. How should we respond?'],
    ['/mining-hashprice', 'What is the current hashprice?'],
  ]) assert.equal(scenarioQuestion(path, { question }), null, question);
});

test('works out the hashrate gap and what the difficulty implies', () => {
  const facts = hashrateFacts('Compare hashrate (921.31 EH/s) vs average (982.43 EH/s) and current difficulty (134676186573113).');
  assert.match(facts, /6\.22% below 982\.43/);
  assert.match(facts, /964\.\d EH\/s/);
  assert.equal(hashrateFacts('What is the hashprice?'), '');
});
