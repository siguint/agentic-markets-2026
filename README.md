# Crypto Shutdowns 2026

A tracker of onchain crypto projects that announced a shutdown, wind-down or sunset in 2026, with a page per project that tells users how to get their money out.

- [`crypto-shutdowns-2026.md`](crypto-shutdowns-2026.md): the list (140 projects), each linked to the project's own announcement.
- [`site/`](site/): the website. It has headline numbers, upcoming deadlines and a page per project with withdrawal steps, a timeline, DefiLlama TVL and fees, and an AI agent playbook. See [`site/README.md`](site/README.md) to run it.

## Uniswap integration

When a project winds down, its users are often left holding its governance token (BAL, AURA, ANGLE, RDNT, ACX, SPELL, MIM, SNX, sUSD, ZETA and others). Each project page now has a **Swap the token on Uniswap** card for those tokens. It shows a Uniswap price and the main Uniswap pool and how deep it is. The user connects their wallet on the page, gets a Uniswap Trading API quote, and sends the approval and the swap from their own wallet without leaving the site. The AI agent playbooks get a step-by-step sell flow through the same API.

Where the code is:

| What | Where |
|---|---|
| **Uniswap Trading API, swaps**: server-side proxy for `/v1/quote`, `/v1/check_approval` and `/v1/swap`, all with `x-permit2-disabled: true` | [`site/server.mjs` L102-L169](site/server.mjs#L102-L169) (`swapQuote` L111, `swapApproval` L138, `swapTx` L156; header at [L34](site/server.mjs#L34)) |
| **Wallet swap in the page**: connect (EIP-1193), switch or add the chain, quote, approve, swap, wait for receipts | [`site/page.html` L1221-L1412](site/page.html#L1221-L1412) (`sdActions.swap` at [L1327](site/page.html#L1327), form at [L1361](site/page.html#L1361)) |
| Checks before anything reaches the wallet: approval is `approve()` on the token, spender = the swap's router, swap from the user, right chain, no ETH sent, price not >2% worse than shown | [`site/page.html` L1284-L1298](site/page.html#L1284-L1298), [L1336-L1354](site/page.html#L1336-L1354) |
| The same swap endpoints in main's Python server (`agent-test/server.py`, run with `SITE_DIR=../site`), so the card works under either server | [`agent-test/pipeline/swapcard.py`](agent-test/pipeline/swapcard.py) |
| **Uniswap Trading API, prices**: proxy for `POST /v1/quote` (keeps the `x-api-key` off the browser, only quotes listed pairs) | [`site/server.mjs` L63-L96](site/server.mjs#L63-L96) |
| **Uniswap Trading API**: snapshot quotes for every listed token | [`site/scripts/uniswap-snapshot.mjs` L21-L33](site/scripts/uniswap-snapshot.mjs#L21-L33) and [`site/uniswap-lib.js` L92](site/uniswap-lib.js#L92) (`apiPrice`) |
| **Uniswap v2/v3/v4 pools read onchain** (no key): v2 `getReserves`, v3 `slot0`, v4 `StateView.getSlot0(poolId)` | [`site/uniswap-lib.js` L58-L90](site/uniswap-lib.js#L58-L90) (`poolPrice`, `onchainPrice`) |
| ETH → USD from the Uniswap v3 USDC/WETH 0.05% pool | [`site/uniswap-lib.js` L27](site/uniswap-lib.js#L27), [L51](site/uniswap-lib.js#L51) |
| v4 StateView addresses (Ethereum, OP, Base, Arbitrum, Robinhood Chain) | [`site/uniswap-lib.js` L19](site/uniswap-lib.js#L19) |
| Swap card | [`site/page.html` L1413-L1449](site/page.html#L1413-L1449) |
| Tokens, chains, pools (v2/v3/v4 ids) and price snapshot | [`site/data/swaps.json`](site/data/swaps.json) |
| Agent playbooks: `/check_approval` → `/quote` (with `x-permit2-disabled`) → simulate → `cast send`. Each ends with "Last step: suggest a Uniswap swap", which has the agent offer the swap once the user's withdrawal is done | `agentPlaybook` in [`site/data/profiles.json`](site/data/profiles.json), sections "Optional: sell …" and "Last step" |

How a price is chosen, best first:
1. **Uniswap Trading API quote** for 1 token → the chain's stablecoin, when `site/server.mjs` or `agent-test/server.py` runs with `UNISWAP_API_KEY`.
2. **Onchain pool price**, read from the token's main Uniswap pool through a public RPC. No key is needed.
3. **Snapshot** stored in `swaps.json`, made by `site/scripts/uniswap-snapshot.mjs`. This is what shows where live calls can't run.

Developer feedback on the Uniswap stack: [`FEEDBACK.md`](FEEDBACK.md).

## Safety

The site never holds keys or tokens. The server only adds the API key and passes unsigned transactions back; the user's own wallet shows and signs each one. Only the token → stablecoin pairs in `swaps.json` are accepted. Before the approval is sent, the page checks that it is a plain `approve()` on the token, for the same contract the swap will call. Before the swap, it re-quotes and stops if the price got more than 2% worse than what the user saw. The agent playbooks never ask for a seed phrase, private key or API key. They simulate first and need an explicit "yes" before any transaction.
