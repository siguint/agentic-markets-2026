# Uniswap developer feedback

Feedback from adding Uniswap to [Crypto Shutdowns 2026](README.md), a tracker of crypto projects that are shutting down. Each project page has a "Swap the token on Uniswap" card for the token users are left holding. Each AI agent playbook has a sell flow through the Uniswap Trading API. Where the code lives is listed in the [README](README.md#uniswap-integration).

## What we used

- **Trading API:** `POST /v1/quote` (through our own server-side proxy) and, in the agent playbooks, `/check_approval`, `/quote` and `/swap` with the `x-permit2-disabled` header.
- **v2/v3/v4 pools read onchain:** v2 `getReserves`, v3 `slot0`, and v4 `StateView.getSlot0(poolId)` on Ethereum, OP Mainnet, Arbitrum and Robinhood Chain.
- **App deep links:** `app.uniswap.org/swap?chain=…&inputCurrency=…&outputCurrency=…`.

## What worked well

- **Docs made for machines.** `developers.uniswap.org/llms.txt` and the `.md` version of every docs page made the docs easy for an AI coding agent to read accurately. We relied on them heavily.
- **`x-permit2-disabled`.** It turns the swap into plain approve-then-send transactions. An agent can then decode, simulate (`eth_call`) and send each step with `cast`, with no EIP-712 signing. That made a safe, human-confirmed agent flow straightforward.
- **`swapTransaction` in the `/quote` response** when no permit is needed. It saves a round trip.
- **`x-agent-info` header.** A clear, analytics-only way for agent-built integrations to identify themselves.
- **v4 deployment tables.** They include newer chains such as Robinhood Chain (StateView, Quoter). That let us price STANDARD, the token with the deepest Uniswap pool in our list, straight from the pool.
- **Deep links.** They worked first time on Ethereum and Robinhood Chain, with both `chain=mainnet` and `chain=ethereum`.

## Friction and suggestions

1. **No keyless quotes, and the API's browser access is limited to an allowlist of sites.** A static site can't call `/quote` from the browser: a CORS preflight from a non-Uniswap origin gets no `Access-Control-Allow-Origin`. The docs also rightly say never to ship the key to the front end. So even a read-only "what is this token worth on Uniswap" widget needs a backend. We wrote a small proxy, and fell back to reading pool state onchain. *Suggestion:* a public, rate-limited indicative-price endpoint, or publishable browser keys limited to `/quote`.
2. **No curl examples for `/check_approval` and `/swap`.** The quickstart has one for `/quote` only. Copy-paste curl for every step would help shell-based and agent integrations a lot.
3. **The spender for `x-permit2-disabled` isn't documented.** The header docs mention a "Proxy Universal Router", but the deployments pages don't list its address per chain. Our agent playbook has to trust `/check_approval`'s spender and check it matches the swap's `to`. A published address would let agents verify it independently.
4. **No supported embeddable widget.** `@uniswap/widgets` is archived and deprecated on npm, and the iframe embed needs a manual allowlist request. For small, independent sites, a deep link is the only option that works out of the box.
5. **Pool discovery.** We needed "the main Uniswap pool for token X on chain Y, with its TVL" and found no official API for it. We used GeckoTerminal and DefiLlama, then checked each pool onchain. `/lp/pool_info` seems to need a known pool. *Suggestion:* a pool search by token.
6. **Tokens without Uniswap liquidity.** Many governance tokens of protocols that are winding down (BAL, AURA, ANGLE, RDNT, SPELL) trade mostly on Balancer or Sushiswap. It would help to know quickly, from the API, whether a token has any Uniswap route, for example a cheap "routable?" check before asking the user for an amount. That way the UI can say so up front.

## Not tested

We didn't have a Trading API key while building, so the `/quote`, `/check_approval` and `/swap` calls are written against the documented request and response schemas and the code examples, not run end to end. Keyless requests correctly returned `401 Unauthenticated`. The onchain pool prices and the app deep links were tested live.
