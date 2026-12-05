# Shutdown risk agent — test UI

A local page for trying the scoring agent described in [`docs/shutdown-probability-scoring.md`](../docs/shutdown-probability-scoring.md). Same look as the main site (`site/`), separate app.

## Run

Needs Python 3.10+ (the Anthropic SDK 1.x requirement). With [uv](https://docs.astral.sh/uv/):

```bash
cd agent-test
uv run --python 3.12 --with anthropic python server.py
```

Then open http://127.0.0.1:8742. API keys are read from environment variables (set them in your shell, a `.env` loader or the host's env settings when deploying). The page never sees them; `/api/config` only says which features are on.

| Variable | Used for | Needed? |
|---|---|---|
| `ANTHROPIC_API_KEY` | Classifying X posts into events, writing the summary (Claude Sonnet 5.5) | Yes, for news |
| `TWITTERAPI_IO_KEY` | Official posts, mentions, security-firm alerts, account activity | Yes, for news |
| `ROOTDATA_API_KEY` | Active flag and total raised | Optional |
| `COINGECKO_DEMO_KEY` | Higher CoinGecko rate limit | Optional |
| `UNISWAP_API_KEY` (developers.uniswap.org) | In-page swap of the project's token to a stablecoin | Optional; without it the swap links to the Uniswap app |

```bash
ANTHROPIC_API_KEY=… TWITTERAPI_IO_KEY=… uv run --python 3.12 --with anthropic python server.py
```

Usage per run (X credits, Claude cost, time) is printed to the server log, not shown on the page.

## Inside the main site

```bash
cd agent-test
SITE_DIR=../site uv run --python 3.12 --with anthropic python server.py
```

This serves the shutdowns site at `/` with the agent built in, and this test page at `/agent/`. `site/index.html` loads `agent/site-agent.js`, which adds:

1. **Search fallback.** In "All shutdowns", a search with no (or few) matches gets a row "Check shutdown risk for …".
2. **Floating button.** "Is a protocol at risk?" stays in the bottom-right corner on every page except the check page itself, and opens a small search panel.

Checks open at `#check/<name>` in the site's own layout. Projects in the shutdown list always open their pre-rendered page (`#p-…`) instead. On a plain static host without this server the agent files are missing and the site works as before.

## Swap to a stablecoin

When the project has a token, "What you can do" shows a **Swap {TOKEN} to a stablecoin** box: pick the network (Ethereum, Base, Arbitrum, Optimism, Polygon, BNB Chain, Avalanche — wherever CoinGecko lists the token's contract), USDC / USDT / DAI, slippage and amount. It runs on the Uniswap Trading API (classic routing) through the local server's `/api/uniswap/*` proxy, because the API refuses browser calls. Your browser wallet (MetaMask, Rabby…) does the signing: connect → one-time approval if needed → quote (expires after ~30 s) → optional Permit2 signature → swap. Every transaction is confirmed by you in the wallet; the server only forwards validated `check_approval`, `quote` and `swap` requests. Solana-only tokens get a Jupiter link.

## Charts

Same d3 charts as the main site: daily TVL with dashed markers for shutdown, wind-down-vote and exploit events, and a monthly bar chart next to it. That chart shows trading volume for DEXs, aggregators, perps and options (fees say little there), fees for everything else, and the token price when DefiLlama has no meaningful fees (under $10k a year).

## Score maximum

Blocks without data are left out of the maximum: no TVL or token data drops the 60 for numbers, no dated raise drops the 15 for runway. A project with only events and runway shows e.g. **20 / 40**, and the band (low / elevated / high / very high) uses the percentage. An official shutdown announcement is always 100 / 100.

## Pre-made reports

Projects in the repo's shutdown list (140, from `site/data/*.json`) show their pre-made report instead of a live run: announcement, deadline, write-up, withdrawal steps, timeline and stated figures. A **Run a live check anyway** button runs the agent. The data is read from `$SITE_DATA`, else `../site/data`, else straight from the `origin/claude/shutdowns-site` branch with `git show` (set `SITE_BRANCH` to change it), so nothing is copied.

## If a Claude call fails

Errors show as a red "Step failed" banner with the API's own message. A 400 on the refusal-fallback beta is retried once as a plain request.

## What happens when you score a project

1. **Identify.** Pick from the list (built from DefiLlama protocols and chains, with logos), or type a name or website. Results: found, several candidates ("is it one of these?"), not found ("enter the website"), or limited mode when no source knows the project.
2. **Numbers.** DefiLlama TVL, fees, revenue, raises and hacks; trading volume for DEXs, aggregators, perps and options; CoinGecko market data; 1-year price path from DefiLlama's coins API. Volume rules (under $1M a month, down 70%+ year on year, down 50%+ vs the previous 90 days, last 30 days under a quarter of the 90-day average) are labelled "not backtested" and weigh little: next to TVL they add at most 8 points; when volume is the only on-chain data the numbers block is worth 10 instead of 60 and the volume points shrink by the same factor (×1/6).
3. **X.** Profile, latest official posts, the project's own shutdown-word posts over the past year, mentions with shutdown/exploit words, security-firm alerts, and a by-name search, with a per-project credit cap (`BUDGET` in `pipeline/xnews.py`). DefiLlama's dated notes ("pools move to withdrawals-only") and hacks list are added as events too.
4. **Filter in code.** Only posts that mention the project and a shutdown/exploit word, deduplicated, at most 15.
5. **Classify with Sonnet.** Structured JSON per post. An event is kept only if its quote appears word-for-word in the post.
6. **Score in code.** Numbers (max 60, fitted weights), runway (max 15), events (max 25). An official shutdown post from the project's own account sets 100.
7. **Report.** Drivers with source links, events with quotes, key facts, actions (swap, withdrawal checklist) and data coverage.

## Files

| File | What it does |
|---|---|
| `server.py` | Local HTTP server: page, `/api/search`, `/api/identify`, `/api/score` (streams progress) |
| `pipeline/resolve.py` | Project list and identification by name, domain, X handle, homepage clues |
| `pipeline/sources.py` | DefiLlama, CoinGecko, RootData fetchers |
| `pipeline/xnews.py` | twitterapi.io search plan, per-project cap, code-side filter |
| `pipeline/llm.py` | Sonnet 5.5 classification (with quote check) and summary |
| `pipeline/score.py` | Score rules, chart choice and suggested actions (swap options per chain) |
| `pipeline/uniswap.py` | Validated proxy to the Uniswap Trading API |
| `static/` | Test page (`index.html`, `app.js`), shared report rendering (`report.js`, `charts.js`, `swap.js`), site integration (`site-agent.js`, `site-agent.css`) |

Public API responses are cached in `.cache/` for up to a day.
