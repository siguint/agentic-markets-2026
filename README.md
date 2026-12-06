# Crypto Shutdowns 2026

A tracker of onchain crypto projects that announced a shutdown, wind-down or sunset in 2026, with a page per project that tells users how to get their money out.

- [`crypto-shutdowns-2026.md`](crypto-shutdowns-2026.md): the list (140 projects), each linked to the project's own announcement.
- [`site/`](site/): the website. It has headline numbers, upcoming deadlines and a page per project with withdrawal steps, a timeline, DefiLlama TVL and fees, and an AI agent playbook. See [`site/README.md`](site/README.md) to run it.

## Uniswap integration

When a project winds down, its users are often left holding its governance token (BAL, AURA, ANGLE, RDNT, ACX, SPELL, MIM, SNX, sUSD, ZETA and others). Each project page now has a **Swap the token on Uniswap** card for those tokens. It shows a Uniswap price and the main Uniswap pool and how deep it is. The user connects their wallet on the page, gets a Uniswap Trading API quote, and sends the approval and the swap from their own wallet without leaving the site. The AI agent playbooks get a step-by-step sell flow through the same API.

Where the code is:

| What | Where |
|---|---|
| **Uniswap Trading API, swaps**: server-side proxy for `/v1/quote`, `/v1/check_approval` and `/v1/swap`, all with `x-permit2-disabled: true` | [`lib/uniswap-proxy.mjs` L66-L139](lib/uniswap-proxy.mjs#L66-L139) (`swapQuote` [L100](lib/uniswap-proxy.mjs#L100), `swapApproval` [L121](lib/uniswap-proxy.mjs#L121), `swapTx` [L131](lib/uniswap-proxy.mjs#L131); header at [L68](lib/uniswap-proxy.mjs#L68)). Served by [`site/server.mjs`](site/server.mjs) and by the Vercel functions in [`api/`](api/) |
| **Wallet swap in the page**: connect (EIP-1193), switch or add the chain, quote, approve, swap, wait for receipts | [`site/page.html` L1329-L1520](site/page.html#L1329-L1520) (`sdActions.swap` at [L1435](site/page.html#L1435), form at [L1469](site/page.html#L1469)) |
| Checks before anything reaches the wallet: approval is `approve()` on the token, spender = the swap's router, swap from the user, right chain, no ETH sent, price not >2% worse than shown | [`site/page.html` L1392-L1406](site/page.html#L1392-L1406), [L1435-L1464](site/page.html#L1435-L1464) |
| The same swap endpoints in main's Python server (`agent-test/server.py`, run with `SITE_DIR=../site`), so the card works under either server | [`agent-test/pipeline/swapcard.py`](agent-test/pipeline/swapcard.py) |
| **Uniswap Trading API, prices**: proxy for `POST /v1/quote` (keeps the `x-api-key` off the browser, only quotes listed pairs) | [`lib/uniswap-proxy.mjs` L78-L96](lib/uniswap-proxy.mjs#L78-L96) |
| **Uniswap Trading API**: snapshot quotes for every listed token | [`site/scripts/uniswap-snapshot.mjs` L21-L33](site/scripts/uniswap-snapshot.mjs#L21-L33) and [`site/uniswap-lib.js` L92](site/uniswap-lib.js#L92) (`apiPrice`) |
| **Uniswap v2/v3/v4 pools read onchain** (no key): v2 `getReserves`, v3 `slot0`, v4 `StateView.getSlot0(poolId)` | [`site/uniswap-lib.js` L58-L90](site/uniswap-lib.js#L58-L90) (`poolPrice`, `onchainPrice`) |
| ETH → USD from the Uniswap v3 USDC/WETH 0.05% pool | [`site/uniswap-lib.js` L27](site/uniswap-lib.js#L27), [L51](site/uniswap-lib.js#L51) |
| v4 StateView addresses (Ethereum, OP, Base, Arbitrum, Robinhood Chain) | [`site/uniswap-lib.js` L19](site/uniswap-lib.js#L19) |
| Swap card | [`site/page.html` L1521-L1557](site/page.html#L1521-L1557) |
| Tokens, chains, pools (v2/v3/v4 ids) and price snapshot | [`site/data/swaps.json`](site/data/swaps.json) |
| Agent playbooks: `/check_approval` → `/quote` (with `x-permit2-disabled`) → simulate → `cast send`. Each ends with "Last step: suggest a Uniswap swap", which has the agent offer the swap once the user's withdrawal is done | `agentPlaybook` in [`site/data/profiles.json`](site/data/profiles.json), sections "Optional: sell …" and "Last step" |
| Rate limit on the swap and quote endpoints, per visitor and overall, so nobody can use up the API key | [`lib/uniswap-proxy.mjs` L51-L64](lib/uniswap-proxy.mjs#L51-L64) |

How a price is chosen, best first:
1. **Uniswap Trading API quote** for 1 token → the chain's stablecoin, when `site/server.mjs`, the Vercel deployment or `agent-test/server.py` has `UNISWAP_API_KEY` set.
2. **Onchain pool price**, read from the token's main Uniswap pool through a public RPC. No key is needed.
3. **Snapshot** stored in `swaps.json`, made by `site/scripts/uniswap-snapshot.mjs`. This is what shows where live calls can't run.

Developer feedback on the Uniswap stack: [`FEEDBACK.md`](FEEDBACK.md).

## Tachi

Babylon is proposing to end BTC staking, so its project page now has a card suggesting a [Tachi](https://docs.tachibtc.com/) TAURUS vault for the BTC once it is back in the user's wallet. Code: [`site/tachi-card.js`](site/tachi-card.js).

- **What it does:** tells the user that Tachi can't unbond a Babylon stake, so they finish Babylon's own withdrawal first. It also explains the vault's two ways to spend: with Tachi's signers (5 of 7) at any time, or by the user alone after 1,008 blocks. Buttons open the TAURUS Vault app, the vault docs and the Signet faucet.
- **Where Tachi is used:** only as links to Tachi's own sites. No Tachi SDK or script is loaded, and the site makes no calls to Tachi's network.
- **What is offchain or not done:** everything here is offchain. There's no agent action on Tachi and no contract deployed on Tachi Signet. Tachi's public network is Signet (test), and this site hasn't reviewed Tachi's code or signer set.

## Deploy

See [Deploy](site/README.md#deploy) in `site/README.md`: one click on Vercel (static site plus four small functions), or any Node host with `node site/server.mjs`.

## Safety

The site never holds keys or tokens. The server (or the Vercel functions) only adds the API key and passes unsigned transactions back; the user's own wallet shows and signs each one. Only the token → stablecoin pairs in `swaps.json` are accepted. Before the approval is sent, the page checks that it is a plain `approve()` on the token, for the same contract the swap will call. Before the swap, it re-quotes and stops if the price got more than 2% worse than what the user saw. The agent playbooks never ask for a seed phrase, private key or API key. They simulate first and need an explicit "yes" before any transaction.
