# Crypto Shutdowns 2026 — site

A static site for the shutdown list in [`../crypto-shutdowns-2026.md`](../crypto-shutdowns-2026.md): headline numbers, shutdowns per month, upcoming deadlines, a filterable table of all 140 projects, and a page per project. Projects with a deadline ahead or no fixed date have full pages: a write-up, withdrawal steps, a timeline, DefiLlama analytics where available and, where an official SDK or contract path exists, an AI agent playbook.

## Run it

```bash
node site/server.mjs
```

Then open http://localhost:8731. To get live quotes and in-page wallet swaps through the Uniswap Trading API, start it with your own key (free at https://developers.uniswap.org/dashboard):

```bash
UNISWAP_API_KEY=<your key> node site/server.mjs
```

With a key, the swap card lets the user connect a browser wallet (MetaMask, Rabby or any EIP-1193 wallet), get a quote, and confirm the approval and the swap in that wallet. Without a key, the card only shows prices, read straight from the Uniswap pools onchain. Any static file server works too (for example `python3 -m http.server 8731 --directory site`); it just has no API quotes or swaps. The site must be served over HTTP: opening `index.html` as a file won't load the data.

To run the site with the shutdown-risk agent built in, use `agent-test/server.py` with `SITE_DIR=../site` instead (see [`../agent-test/README.md`](../agent-test/README.md)). It serves the same swap card endpoints, so wallet swaps work there too when `UNISWAP_API_KEY` is set.

To refresh the stored price snapshot (shown where live prices can't run, such as the Claude artifact copy):

```bash
UNISWAP_API_KEY=<your key> node site/scripts/uniswap-snapshot.mjs   # or without the key: onchain pool prices
```

## Deploy

### Vercel (recommended)

The repo has a [`vercel.json`](../vercel.json): Vercel serves `site/` as static files, with no build step, and runs the Uniswap endpoints as four small functions in [`api/`](../api/). They share their code with `server.mjs` ([`lib/uniswap-proxy.mjs`](../lib/uniswap-proxy.mjs)).

1. On vercel.com: **Add New → Project**, import this GitHub repository. Keep the root directory as the repo root and the framework preset as **Other**; `vercel.json` sets the rest.
2. Under **Environment Variables**, add `UNISWAP_API_KEY` with your key. Never commit it.
3. Click **Deploy**. Every push to `main` redeploys; pull requests get preview URLs.

Without `UNISWAP_API_KEY` the site still works: prices come from the Uniswap pools onchain and the swap button says the key is missing. The shutdown-risk checker (`agent-test/server.py`) is not part of the Vercel deployment.

### Any Node host (Render, Railway, Fly.io, a VPS)

Start command `node site/server.mjs`, no install or build step (it only uses Node's built-in modules). Set `UNISWAP_API_KEY`, and set `TRUST_PROXY=1` when the host puts a proxy in front, so the rate limit sees each visitor's real IP. The server reads `PORT` from the host.

### Rate limit

Every quote or swap request counts against a per-visitor limit (`RATE_LIMIT_PER_MIN`, default 30 a minute) and a limit for all visitors together (`RATE_LIMIT_GLOBAL_PER_MIN`, default 300 a minute). Past it the endpoints answer 429. A page view uses one or two quotes, and a swap about four requests. On Vercel the counts are kept per running function instance, so under heavy traffic the real ceiling is a few times higher; for a hard cap, also set a usage limit for the key in the Uniswap developer dashboard.

## Files

| File | What it is |
|---|---|
| `index.html` | Page shell: colors, fonts and d3 (from jsDelivr). |
| `server.mjs` | Static server plus `/api/quote` and `/api/swap/*` (quote, approval, swap transaction), a proxy to the Uniswap Trading API that keeps the API key server-side. It returns unsigned transactions only. `TRADE_API_URL` points it at a mock API for tests. |
| `../lib/uniswap-proxy.mjs` | The proxy and rate limit themselves, shared by `server.mjs` and the Vercel functions. |
| `../api/`, `../vercel.json` | The Vercel deployment: one function per endpoint, all calling `lib/uniswap-proxy.mjs`. |
| `uniswap-lib.js` | Uniswap pricing: Trading API quotes and onchain v2/v3/v4 pool prices. |
| `scripts/uniswap-snapshot.mjs` | Refreshes the price snapshot in `data/swaps.json`. |
| `experimental-tachi.js` | Experimental card on the Babylon page suggesting a Tachi TAURUS vault for BTC once it is back in the user's wallet. Links to Tachi's sites only; no Tachi code is loaded. |
| `runtime.js` | Small stand-in for the Claude dashboard runtime (`dash.data`, `dash.calc`, `dash.draw`, params, links). |
| `page.html` | The dashboard page itself, the same file as the Claude artifact's page. |
| `data/shutdowns.json` | The shutdown list (one row per project). |
| `data/metrics.json` | Daily TVL and fees per project, from DefiLlama's public API. |
| `data/profiles.json` | Per-project write-up, withdrawal notes and the AI agent playbook. |
| `data/steps.json` | Withdrawal steps per project. |
| `data/events.json` | Timeline dates per project. |
| `data/facts.json` | Figures each project stated in its own announcement. |
| `data/swaps.json` | Tokens users can sell on Uniswap: address, chain, main Uniswap pool and a price snapshot. |

Project pages are linked as `#p-<project-slug>`, for example `#p-bluefin-perps`.

## Adding a project page

Add rows for the project (matching its `project` name in `shutdowns.json`) to `metrics.json`, `profiles.json`, `steps.json`, `events.json` and `facts.json`. Any file without rows for a project shows a "not added yet" note on its page.
