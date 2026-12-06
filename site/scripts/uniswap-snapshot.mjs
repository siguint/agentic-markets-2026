// Refresh the price snapshot in site/data/swaps.json.
//
//   UNISWAP_API_KEY=... node site/scripts/uniswap-snapshot.mjs   # Uniswap Trading API quotes (preferred)
//   node site/scripts/uniswap-snapshot.mjs                       # onchain Uniswap pool prices, no key
//
// The snapshot is what pages show where live quotes can't run (the Claude artifact copy of the
// dashboard, or the static site without site/server.mjs). Rows the API can't route keep the onchain price.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../uniswap-lib.js';

const lib = globalThis.sdUniLib;
const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(SITE, 'data', 'swaps.json');
const KEY = process.env.UNISWAP_API_KEY || '';
const API = 'https://trade-api.gateway.uniswap.org/v1';
const SWAPPER = '0x000000000000000000000000000000000000dEaD'; // price-only quotes; /swap is never called

async function postQuote(b) {
  const r = await fetch(API + '/quote', {
    method: 'POST',
    headers: { 'x-api-key': KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ type: 'EXACT_INPUT', amount: b.amount, tokenIn: b.tokenIn, tokenOut: b.tokenOut,
      tokenInChainId: b.chainId, tokenOutChainId: b.chainId, swapper: SWAPPER, routingPreference: 'BEST_PRICE', autoSlippage: 'DEFAULT' })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { error: j.detail || j.errorCode || String(r.status) };
  const q = j.quote || {};
  const route = Array.isArray(q.route) ? q.route.map((hop) => hop.map((p) => ({ type: p.type, tokenIn: p.tokenIn?.symbol, tokenOut: p.tokenOut?.symbol }))) : [];
  return { amountOut: q.output?.amount || q.amountOut || null, routing: j.routing, route };
}

const rows = JSON.parse(await fs.readFile(FILE, 'utf8'));
const at = new Date().toISOString();
for (const row of rows) {
  let snap = null;
  if (KEY) {
    try { snap = await lib.apiPrice(row, postQuote); } catch (e) { console.warn(row.symbol, 'API:', e.message); }
    await new Promise((r) => setTimeout(r, 250)); // stay under the 6 requests/second default limit
  }
  if (!snap && row.pool) {
    try { snap = await lib.onchainPrice(row); } catch (e) { console.warn(row.symbol, 'onchain:', e.message); }
  }
  row.snapshot = snap ? { priceUsd: Number(snap.priceUsd.toPrecision(6)), source: snap.source, detail: snap.detail, at } : null;
  console.log(row.symbol.padEnd(9), row.chain.padEnd(10), snap ? '$' + snap.priceUsd.toPrecision(4) + '  ' + snap.source : 'no quote');
}
await fs.writeFile(FILE, JSON.stringify(rows, null, 1) + '\n');
