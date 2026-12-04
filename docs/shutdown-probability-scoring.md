# Shutdown Probability Scoring — Method, Data and Results

We score any crypto project 0–100 for the risk it announces a shutdown in the next \~6 months. The score adds three blocks: on-chain and market numbers (60 points), funding runway (15) and news events (25). Tested on 140 projects that shut down in 2026 and \~800 DeFi protocols, the numbers block alone ranks future shutdowns at AUC 0.74; a recent exploit is the clearest single trigger, while 61% of shutdowns had no single event and faded slowly.

## How the score works

![Scoring pipeline · 5 source groups → 3 blocks → score](img/scoring-pipeline.png)

Five groups of sources feed three blocks; the blocks add up to the score, and the agent stores the top drivers with links so every score can be explained. An official sunset post is no longer a prediction: it sets the score to 100.

## Score weights

![Score v0 · maximum points per signal](img/score-weights.png)

Weights shown are v0, set by hand; the fitted weights and their accuracy are in Results. Revenue and size carry the numbers block because they separated shutdowns best; momentum is measured against the category, since the whole market fell in 2026.

## Data we use and where we fetch it

All inputs are free. DefiLlama covers anything with TVL or fees; funding comes from RootData and [crypto-fundraising.info](https://crypto-fundraising.info); events come from governance, exchanges, exploit feeds and news. All endpoints below were tested live on 2026-12-04.

| Signal | Source | Endpoint / method | Cost | Coverage |
| --- | --- | --- | --- | --- |
| TVL history, raises, hacks, dated events | DefiLlama | `GET /protocol/{slug}` | Free | \~9,200 protocols |
| Protocol list, category, chains, **dead flag** (`deadFrom`) | DefiLlama | `GET /protocols` | Free | 823 dead, 321 dated 2026 |
| Fees and revenue history | DefiLlama | `GET /summary/fees/{slug}?dataType=dailyRevenue` | Free | \~4,000 protocols with a fee adapter |
| Treasury balances | DefiLlama | `GET /treasury/{slug}` | Free | Where an adapter exists |
| Exploits | DefiLlama, SlowMist, Rekt, security firms on X | `GET /hacks` + feeds | Free | 1,388 incidents in DefiLlama |
| Chain health (value secured, activity, fees) | L2BEAT, growthepie | `/api/scaling/summary`, `fundamentals.json` | Free | Ethereum L2s |
| Token market cap, FDV, drawdown | CoinGecko, CryptoRank, DexScreener | `/coins/{id}`, `/v3/currencies/{id}` | Free tiers | Most listed tokens |
| Total raised, investors, founding year, active flag | RootData | `ser_inv` (free), `get_item` (2 credits) | Free Basic: 1,000 credits/mo | 116 of our 140 |
| Raise dates, amounts, rounds | [crypto-fundraising.info](https://crypto-fundraising.info) | Site feed or export, regex parser | Free | 5,446 posts, 2018–2026 |
| Governance wind-down votes | Snapshot | GraphQL `proposals` search | Free | All Snapshot spaces |
| Delistings, announcements, layoffs, pivots | Exchange notices, project X/blogs, news RSS | Polling + LLM classification | Free | Ongoing |

Free sources only, by design: no paid APIs (Token Terminal, Artemis, DefiLlama Pro, CryptoRank Pro, RootData Plus). What they would add — revenue vs burn, dated raises — comes from DefiLlama's free fees and treasury endpoints and from crypto-fundraising.info.

**Usage data for projects with no TVL** (games, NFT, consumer apps). For these, usage is the real signal: daily active users, transactions, trading volume and retention. DappRadar's relaunched site is now built on CoinGecko, DefiLlama and growthepie data and shows user counts for few projects (8 of the top 50 games), with no history, so the agent computes usage from free on-chain data instead:

| Metric | Source | Access | Status |
| --- | --- | --- | --- |
| L2 active addresses, transactions | growthepie | Free, no key | Tested |
| NFT collection volume, sales, holders | OpenSea API, Magic Eden API | Free with a key | Not tested |
| Token price drawdown and momentum | DefiLlama coins API, CoinGecko | Free | Tested (backtest below) |
| Users, volume per dapp | [DappRadar](https://dappradar.com) | Site re-packages CoinGecko, DefiLlama, growthepie; users shown for few dapps, no history | Checked 2026-12-04, adds nothing new |

## What separates shutdowns from survivors

The whole market fell in 2026, so survivors look weak too; shutdowns differ by degree, not direction. Measured 30 days before each announcement for notable DeFi shutdowns, and against survivors with TVL ≥ $5M:

| Metric | Shutdowns | Survivors |
| --- | --- | --- |
| Median TVL drawdown from all-time peak | **93%** | 73% |
| Share more than 80% below peak | **69%** | 38% |
| Median revenue change vs a year earlier | **−80%** | −66% |
| Share with revenue down more than 70% | **63%** | 47% |
| No fees or revenue tracked at all (long tail) | **73%** | 51% |
| Older than 3 years (long tail) | **44%** | 31% |

Other checks: TVL above $100M almost never died (1 of \~150). Lending, perps and CDP protocols died at about twice the base rate. Raw TVL momentum barely separates the groups, so the score compares it with the category median instead.

## Clusters and reasons

![Final 2026 shutdown list (140 projects) · reasons tagged from announcements and DefiLlama hacks](img/clusters-and-reasons.png)

Chains were the VC-funded casualties (median raise $6.8M); trading and gaming casualties were mostly small or self-funded teams. Projects with no single event typically show the slow pattern the numbers block catches: revenue down 80%+ from a year earlier, TVL 90%+ below peak, and 18–31 months since the last raise.

## Results

The numbers block works but is not enough alone; exploits and events carry the rest.

**Numbers block (DefiLlama backtest).**

| Test | AUC | Hit rate in top 50 | Base rate |
| --- | --- | --- | --- |
| 90 days before shutdown | **0.74** | **40%** | 10% |
| 30 days before shutdown | 0.70 | 24% | 9% |
| 12 months ahead (snapshot 2025-12-31) | 0.65 | — | 6% |
| 90 days before, with funding features added | 0.74 | — | 10% |

AUC 0.5 is a coin flip, 1.0 is perfect. Strongest drivers: small TVL, deep drawdown, no or tiny revenue, age, single chain.

**Runway.** Among 49 of the 140 shutdowns with a dated raise, the median gap from the last announced raise to the shutdown post is **23 months**, growing with money raised: **18 months** under $5M, **23** for $5–20M, **31.5** for $20M+. Tested against 420 funded projects labelled by RootData's active flag (which also catches quiet deaths), runway predicts well: a funding-only model scores **AUC 0.70**, and projects past their expected runway are about 4× likelier to be inactive. Raising $20M+ cuts the inactive rate to 13% (vs 34%).

![crypto-fundraising.info raises since 2021 · 420 projects found on RootData · active flag as of 2026-12-04](img/runway-inactive.png)

**Exploits.** 15 of the 140 were exploited in the 12 months before announcing. Most exploit-led shutdowns came within weeks: Full Sail 3 days, Summer.fi 10, Flash Trade 17, Secret Network 18, Syndicate 22, Step Finance 24, Harmony 26. "Ever hacked" alone does not separate (\~18% of protocols with TVL > $100k had an incident in the past year); recency and loss size do.

**Fitted weights.** Refit on the 790-protocol set with yes/no signals (points of 60, fitted vs hand-set v0):

| Signal | Fitted | v0 |
| --- | --- | --- |
| No revenue tracked | 12 | 10 |
| TVL under $1M | 11 | 8 |
| Older than 3 years | 8 | 4 |
| Risky category (lending, perps, CDP) | 7 | — |
| TVL $1–10M | 6 | — |
| Revenue under $100k/yr | 5 | 10 |
| Single chain | 5 | 4 |
| TVL fell >50% in 90 days | 4 | 6 |
| No token | 3 | — |
| TVL >90% below peak | 0 (covered by TVL size) | 8 |

Simple points reach AUC 0.64 out of sample (v0: 0.63); a gradient-boosted model on the raw numbers reaches **0.74**. Recommendation: the numbers block uses the model's probability scaled to 60 points, and the points table explains each score.

**Chain score.** 145 chains with TVL ≥ $1M; 9 later announced a shutdown (Abstract, Blast, Botanix, Dogechain, ICON, Moonbeam, Movement, Sophon, Swellchain). AUC **0.65** on this small sample. Dying chains, 90 days before announcing: TVL down a median 61% in 90 days (survivors 25%), app fees under $1M/yr in 89% of cases (58%), median age 1.4 years (2.8). Highest-ranked live chains as of 2026-12-01 (a ranking, not a probability):

| Chain | Rank score | TVL | Below peak | 90-day TVL change | App fees/yr | Age |
| --- | --- | --- | --- | --- | --- | --- |
| Mezo | 86 | $1.4M | 96% | −87% | $0.68M | 1.2y |
| MegaETH | 82 | $8.1M | 97% | −82% | $2.1M | 0.9y |
| 0G | 79 | $1.1M | 81% | −65% | $0.53M | 1.1y |
| Gala | 77 | $1.9M | 92% | −53% | $0.20M | 1.2y |
| Katana | 63 | $28M | 96% | −54% | $3.8M | 1.5y |
| Scroll | 60 | $5.0M | 99% | −45% | $0.18M | 3.1y |
| Morph | 59 | $20M | 87% | −77% | $0.87M | 2.1y |

**Token-only signal (for projects with no TVL).** 29 dead tokens from the list against 230 small-cap tokens still trading in the same CoinGecko categories, measured 90 days before: price down a median 45% over 90 days (live 25%) and 69% over 180 days (52%); 34% were more than 90% below their 1-year high (17%). A token-only model scores **AUC 0.70**. Usage metrics (above) are the next layer for this group.

## What we tested on

Three project sets, labelled from shutdown announcements and DefiLlama's dead flag.

| Set | Projects | Label | Used for |
| --- | --- | --- | --- |
| 2026 shutdown list ([agentic-markets-2026](https://github.com/siguint/agentic-markets-2026)) | 140 (128 announced in 2026) | Official shutdown post | Clusters, triggers, funding, runway, exploits |
| DefiLlama backtest | 790–1,437 protocols (81 died in the 90-day test) | `deadFrom` dated 2026 vs random survivors | Numbers-block accuracy |
| Notable DeFi shutdowns | 42 (Balancer, Radiant, Goldfinch, ZeroLend, Blast, Abstract, Sophon, Bluefin…) | Official post | Drawdown and revenue before announcing |
| Projects with raises on crypto-fundraising.info | 2,907 that raised since 2021 | Announced shutdown in 2026 | Runway vs survivors (being re-labelled) |

The DefiLlama dead set is mostly long-tail (median TVL \~$0.4M); most headline 2026 shutdowns are not flagged dead there, so the two sets complement each other.

## Limits and next steps

- **Projects with no TVL** (about half the list): token signal works (AUC 0.70); add usage metrics — DAU, transactions, NFT volume — from the sources above.
- **Chain score**: first version built (AUC 0.65 on 9 dead chains); add growthepie sequencer profit (revenue minus L1 costs) as the run-cost check, then feed chain risk into app scores.
- **Weights**: fitted; move the numbers block to the gradient-boosted model and recalibrate monthly against new shutdowns.
- **Labels**: RootData's active flag fixed the runway test; use it as a second label everywhere, since announced shutdowns miss quiet deaths.
- **Revenue vs burn**: estimate real burn from DefiLlama's free treasury and revenue data (treasury change minus revenue) where both exist.
- **Funding dates** cover 49 of 140 shutdowns; keep the crypto-fundraising.info feed live and add a second source.

## Sources

- [DefiLlama API](https://api-docs.defillama.com/) — protocols, TVL, fees, treasury, hacks
- [RootData API](https://www.rootdata.com/api/doc) — funding totals, investors, active flag
- [CryptoRank API docs](https://docs.cryptorank.io/) — plans and Sandbox endpoints
- [L2BEAT](https://l2beat.com/) and [growthepie](https://www.growthepie.com/) — L2 health
- [Snapshot GraphQL](https://hub.snapshot.org/graphql) — governance proposals
- [crypto-fundraising.info](https://crypto-fundraising.info) — dated raises
- [2026 shutdown list](https://github.com/siguint/agentic-markets-2026/blob/main/crypto-shutdowns-2026.md)
