# Crypto Shutdowns 2026

A tracker of onchain crypto projects that announced a shutdown, wind-down or sunset in 2026, with a page per project that tells users how to get their money out.

- [`crypto-shutdowns-2026.md`](crypto-shutdowns-2026.md): the list (140 projects), each linked to the project's own announcement.
- [`site/`](site/): the website. It has headline numbers, upcoming deadlines and a page per project with withdrawal steps, a timeline, DefiLlama TVL and fees, and an AI agent playbook. See [`site/README.md`](site/README.md) to run it.

## Uniswap integration

When a project winds down, its users are often left holding its governance token (BAL, AURA, ANGLE, RDNT, ACX, SPELL, MIM, SNX, sUSD, ZETA and others). Each project page now has a **Swap the token on Uniswap** card for those tokens. It shows a Uniswap price, the main Uniswap pool and how deep it is, and a button that opens the swap prefilled in the Uniswap app. The AI agent playbooks get a step-by-step sell flow through the Uniswap Trading API.

Where the code is:

| What | Where |
|---|---|
| **Uniswap Trading API**: server-side proxy for `POST /v1/quote` (keeps the `x-api-key` off the browser, only quotes listed pairs) | [`site/server.mjs` L48-L81](site/server.mjs#L48-L81) |
| **Uniswap Trading API**: snapshot quotes for every listed token | [`site/scripts/uniswap-snapshot.mjs` L21-L33](site/scripts/uniswap-snapshot.mjs#L21-L33) and [`site/uniswap-lib.js` L92](site/uniswap-lib.js#L92) (`apiPrice`) |
| **Uniswap v2/v3/v4 pools read onchain** (no key): v2 `getReserves`, v3 `slot0`, v4 `StateView.getSlot0(poolId)` | [`site/uniswap-lib.js` L58-L90](site/uniswap-lib.js#L58-L90) (`poolPrice`, `onchainPrice`) |
| ETH → USD from the Uniswap v3 USDC/WETH 0.05% pool | [`site/uniswap-lib.js` L27](site/uniswap-lib.js#L27), [L51](site/uniswap-lib.js#L51) |
| v4 StateView addresses (Ethereum, OP, Base, Arbitrum, Robinhood Chain) | [`site/uniswap-lib.js` L19](site/uniswap-lib.js#L19) |
| Swap card and prefilled `app.uniswap.org/swap` link | [`site/page.html` L951-L990](site/page.html#L951-L990) |
| Tokens, chains, pools (v2/v3/v4 ids) and price snapshot | [`site/data/swaps.json`](site/data/swaps.json) |
| Agent playbooks: `/check_approval` → `/quote` (with `x-permit2-disabled`) → simulate → `cast send` | `agentPlaybook` in [`site/data/profiles.json`](site/data/profiles.json), section "Optional: sell …" |

How a price is chosen, best first:
1. **Uniswap Trading API quote** for 1 token → the chain's stablecoin, when `site/server.mjs` runs with `UNISWAP_API_KEY`.
2. **Onchain pool price**, read from the token's main Uniswap pool through a public RPC. No key is needed.
3. **Snapshot** stored in `swaps.json`, made by `site/scripts/uniswap-snapshot.mjs`. This is what shows where live calls can't run.

Developer feedback on the Uniswap stack: [`FEEDBACK.md`](FEEDBACK.md).

## Safety

Nothing on the site holds keys or sends transactions. The swap button only opens the Uniswap app, where the user reviews and signs in their own wallet. The agent playbooks never ask for a seed phrase, private key or API key. They simulate first and need an explicit "yes" before any transaction.
