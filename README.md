# TxLens

TxLens is a Telegraph miner (id 6121) that answers live questions for apps, from "did this transaction go through" to "is this website safe", and every paid answer it gives leaves a public receipt you can check yourself.

Built for the Telegraph Protocol Season II hackathon, Miner track. This entry is prize-eligible. @Telegraphprotoc

Everything here runs on Telegraph's test network. Payments are test USDC, not real money.

## What it answers

Its public record lists 136 request types. Here they are by group.

| Group | Examples |
|---|---|
| Blockchain and crypto | transaction lookup, gas price, wallet balance, token holders, token supply, total value locked, crypto price and yield, transfer checks, wash trading, validator performance |
| Money and markets | stock price, currency exchange, economic indicators, loan rates, power prices, fraud and transaction risk, invoice and payment checks |
| Security | SSL certificates, DNS records, link safety and scans, known software flaws (CVE), malware file checks, risky IP addresses, sanctions lists, email security |
| Weather and places | forecasts, storm alerts, air quality, IP location |
| Travel and shipping | ship positions, port congestion, parcel status, route times, delivery windows, flights, hotels |
| Search and text | web, news and paper search, fact checks, research summaries, translation, sentiment, grammar, spotting machine-written text |
| Companies, people and media | company registry lookups, business identity, vendor checks, document and media authenticity |
| Results | sports scores, game results, how real-world events turned out |

The full list with every parameter is in [miner.yaml](miner.yaml).

## One-minute proof

You need Windows PowerShell and nothing else. No keys, no account.

**1. Look up one paid answer in the public records.** This is a real request another team's app paid TxLens for.

```powershell
$r = Invoke-RestMethod -Uri "https://devnode.telegraphprotocol.com/v1/blocks/44/deliveries/0xfaf21c91c5b7ea4bc3c5b869daef677ed213e723687068da6d94e7c6955b6e17" -UserAgent "txlens-check"
$r.delivery
```

You should see `miner_id : 6121`, `class : paid_consumer` and `usdc : 10000`, which is 0.01 USDC.

**2. See TxLens's live standing.**

```powershell
$m = (Invoke-RestMethod -Uri "https://devnode.telegraphprotocol.com/miner-dispatcher/integrations" -UserAgent "txlens-check") | Where-Object { $_.id -eq "6121" }
$m.total_requests_served
($m.scores | Where-Object { $_.rank -eq 1 }).Count
$m.scores | Sort-Object score | Format-Table intent_id, rank, score
```

The first line is how many requests TxLens has served so far. The second is how many request types it ranks first on in the latest round. The table shows every score, worst first.

**3. Run it on your own computer.** You need Node.js 22 or newer and Git.

```powershell
git clone https://github.com/Sireadell/onchain-tx.git
cd onchain-tx
npm install
Copy-Item .env.example .env
node --env-file-if-exists=.env -e "import('./src/app.js').then(m => m.buildApp().listen(3000, () => console.log('ready on 3000')))"
```

Leave that window open. In a second PowerShell window:

```powershell
curl.exe "http://localhost:3000/health"
curl.exe "http://localhost:3000/ssl-check?domain=example.com&query=Is%20the%20SSL%20certificate%20for%20example.com%20valid"
curl.exe "http://localhost:3000/crypto-price?symbol=BTC&query=What%20is%20the%20price%20of%20BTC%20in%20USD"
```

These answers need no keys. Blockchain lookups do. For the full version, put a free key from ankr.com in `ANKR_API_KEY` inside `.env`, then start it with `npm start`. The other keys in `.env.example` are optional. Each one switches on or improves a few more request types.

## Try your own question

Once it is running (step 3 above), send it anything in plain words. A real answer, copied from a run on 8 December 2026:

```powershell
curl.exe "http://localhost:3000/ssl-check?domain=example.com&query=Is%20the%20SSL%20certificate%20for%20example.com%20valid"
```

```
status: ok
answer: The TLS/SSL certificate configuration for example.com is valid. Certificate validity:
currently valid, expiring in 76 days on 2027-02-22 ... Hostname verification: passes ...
Read from a real TLS handshake performed against the host at request time.
```

Every answer has the same shape: `status`, `summary` (also copied to `answer`), `confidence`, plus fields for that request type. Leave the domain out and you get a plain explanation instead of a crash:

```powershell
curl.exe "http://localhost:3000/ssl-check"
```

```
status: invalid_input
answer: Insufficient information to answer. I cannot check a certificate because no domain was supplied. Pass a bare hostname such as "example.com" as the domain parameter ...
```

On Telegraph, the network sends the question to this service's address and a scorer grades the answer. You can call the same paths yourself, as above. Every path is listed in [miner.yaml](miner.yaml).

## Network, costs and limits

| | |
|---|---|
| Network | Telegraph's test network. Payments are test USDC, not real money. |
| Price | The receipt in step 1 shows 10000 units of USDC, which is 0.01 test USDC for one request. |
| Spending | This service never spends anything. It only answers. Telegraph handles payment before the question reaches it. |
| Running it yourself | Free. Only the optional keys in `.env.example` are paid by whoever owns them. |
| Private data | Keys live in `.env`, which is not committed. A chain name you supply is checked against a fixed list and never used to build a server address. |
| Rate limits | Every path has its own rate limit. |

## If something goes wrong

| What you see | What to do |
|---|---|
| `431 Request Header Fields Too Large` | Start it with `npm start`, or add `--max-http-header-size=65536` to the node command. Telegraph sends the whole question in the address and Node's default limit is too small. |
| Blockchain questions say a key is missing | Put a free key from ankr.com in `ANKR_API_KEY` in `.env`, then restart. |
| First start takes a few seconds | It checks that every supported chain answers before it opens. |
| An answer says `invalid_input` | The question was missing something it needs. The answer text says what to add. |

## Links and updates

| Item | Link |
|---|---|
| Demo video (2 minutes, TxLens running) | https://youtu.be/zKf-LmGtV-s |
| 7 Dec 2026, post with the demo | https://x.com/Sireadell/status/2130057066547233148 |
| 3 Dec 2026, update from my Evaluator track entry | https://x.com/Sireadell/status/2128419822950285574 |
| 24 Nov 2026, post explaining Telegraph and my Evaluator track entry (hackathon participation disclosed) | https://x.com/Sireadell/status/2125192092896911441 |
| My other Season II entry, adapters for the Evaluator track | https://github.com/Sireadell/telegraph-adapters |
| Telegraph bounties repository | https://github.com/telegraphprotocol/bounties |

## Short summary

TxLens is one service that answers 136 kinds of live questions for apps on Telegraph, from "did this transaction go through" to "is this website safe". It is Miner track, registered as miner 6121, on the test network. What works today: it has been paid for 3,980 requests by 107 wallets (numbers above, each one checkable), and any question can be tried locally in a few minutes with no key. The next step for a developer: run step 1 to see a real paid receipt, then send TxLens a question of your own. If an answer is wrong or a request type is missing, open an issue here and I will look at it.

## The numbers

These were pulled on 7 December 2026, in scoring round 138. Scores are redone every round, so your numbers will be different. The public record only keeps the latest round.

| Number | How to check |
|---|---|
| 5,670 requests served | Step 2 above, first line. It only goes up. |
| 52 request types scored | Step 2 above, count the rows in the table |
| First place on 10 types in round 138 | Step 2 above, second line. This moves every round. |
| Average score 0.624 | Average the score column from step 2. Among the 5 miners scored on 20 or more types, that was the highest. |
| 3,980 paid requests from 107 wallets, rounds 1 to 138 | Run the count below. It reads 138 rounds and takes a few minutes. |

```powershell
$n = 0; $w = @{}
1..138 | ForEach-Object {
  $b = Invoke-RestMethod -Uri "https://devnode.telegraphprotocol.com/v1/blocks/$_" -UserAgent "txlens-check"
  $b.body.deliveries | Where-Object { $_.miner_id -eq "6121" -and $_.class -eq "paid_consumer" } | ForEach-Object { $n++; $w[$_.payer] = 1 }
}
"$n paid requests from $($w.Count) wallets"
```

## Real app use

Every sale is in the public records, so you don't have to take my word for any of this.

Up to round 138 (7 December), TxLens was paid for 3,980 requests by 107 different wallets. 29 of those came from our own app, which leaves 3,951 requests from 106 wallets. A wallet isn't an app, so I only count an app when I can tie it to a receipt.

Six other teams keep TxLens receipts in their own public code, and the records confirm each one as a TxLens sale. Each of those repos has a different owner from ours. I call them Team A to F here rather than naming them. Their wallets made 768 paid requests between them. Team A's wallet came back on 17 different days across 25 request types, and Team B's on 13 days across 18 types.

| Team | Request type | Round | Receipt |
|---|---|---|---|
| Team A | EVENT_OUTCOME_RESOLUTION_GENERAL | 54 | 0xd9932dac4a765c2c8e4a31b859292ef86248ea757abc324d2f39c0529a216f5c |
| Team B | SANCTIONS_SCREENING_MATCH_GENERAL | 18 | 0xd9d7cf24e015c09902231e9d393c560e7e2f1f43a88e038480abe9d3f85e83b8 |
| Team C | VESSEL_TELEMETRY_VERIFY_GENERAL | 44 | 0xfaf21c91c5b7ea4bc3c5b869daef677ed213e723687068da6d94e7c6955b6e17 |
| Team D | LIQUIDITY_DEPTH_VERIFY_GENERAL | 15 | 0x9f90a3a6fcccb8ae582fd3b1ff687294e096d67ed870bcccdc369eb34d5465f5 |
| Team E | WEB_SEARCH_GENERAL | 46 | 0x29a22d06f3f145a80a0c1712306e7cd2b5adc03178b1d0d49fd54d2e034240f5 |
| Team F | WASH_TRADING_DETECTION_GENERAL | 18 | 0x5471711cb67673bfbc027fd607a8cc91c11d2fd7ba7c00ced4451b4cbdc5f97f |

To check any of them, put the round and receipt into this address and open it with the command from step 1:

```
https://devnode.telegraphprotocol.com/v1/blocks/{round}/deliveries/{receipt}
```

Each record shows the receipt, the paying wallet, the miner id, the request type and the price, with a proof against that round's record.

Acceptor is our own app. It made 29 paid requests to TxLens between 27 November and 7 December. I'm listing it so you know it's there, and I'm not counting it as outside use.

## What this is not

- **Not good at everything.** In round 133, eight request types scored 0.00 (speech to text, warehouse stock, code patch checks, some travel and shipping checks, and SLA compliance). They scored above zero by round 137, but scores move every round and some types will dip again.
- **Not first on most types.** It led on 10 of the 52 types it was scored on in round 138. One round earlier, it was not the highest on average among miners that cover 20 or more types.
- **Not a fixed rank.** Ranks are redone every round. A type it leads today can drop tomorrow without any change on our side.
- **Not proof of ranked routing.** The records don't show whether a request reached TxLens through Telegraph's ranking or was sent to it directly, so I don't claim either.
- **Not all outside use.** Our own app Acceptor made 29 of the paid requests. It's named above and left out of any claim.
