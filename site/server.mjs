// Static server for the site, plus a small proxy to the Uniswap Trading API.
//
//   UNISWAP_API_KEY=... node site/server.mjs      # live quotes and in-page wallet swaps
//   node site/server.mjs                          # no key: the page quotes onchain, no swaps
//
// Uniswap asks integrators to keep the API key server-side and never ship it to the
// browser (developers.uniswap.org, Trading API integration guide). The browser therefore
// calls /api/* here, and this server adds the key and forwards the request.
// Only the token -> stablecoin pairs listed in data/swaps.json are accepted, so this is not an open proxy.
// This server never holds keys or signs anything: it returns unsigned transactions, and the
// user's own wallet (window.ethereum in the page) signs and sends them.
//
// Endpoints:
//   GET  /api/config                                                -> {uniswapApi}
//   POST /api/quote        {chainId, tokenIn, tokenOut, amount}     -> price-only quote
//   POST /api/swap/quote   {chainId, tokenIn, tokenOut, amount, swapper} -> CLASSIC quote + swapTransaction
//   POST /api/swap/approval {chainId, token, amount, walletAddress} -> approval / cancel transactions
//   POST /api/swap/tx      {quote}                                  -> swap transaction for a quote
// Every Trading API call sends `x-permit2-disabled: true`: the swap is then a plain ERC-20 approve
// plus one router call, with no EIP-712 permit signature.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8731);
const API_KEY = process.env.UNISWAP_API_KEY || '';
// TRADE_API_URL is only for tests against a mock server.
const TRADE_API = process.env.TRADE_API_URL || 'https://trade-api.gateway.uniswap.org/v1';
const API_HEADERS = { 'x-api-key': API_KEY, 'content-type': 'application/json', accept: 'application/json' };
// Direct approve-then-swap, no Permit2 signature (accepted on /quote, /check_approval and /swap).
const SWAP_HEADERS = { ...API_HEADERS, 'x-permit2-disabled': 'true' };
// Placeholder swapper for price-only quotes: the burn address. /swap is never called here.
const QUOTE_SWAPPER = '0x000000000000000000000000000000000000dEaD';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const isAddr = (s) => typeof s === 'string' && /^0x[0-9a-fA-F]{40}$/.test(s);
const isUint = (s) => typeof s === 'string' && /^[0-9]{1,40}$/.test(s);

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function allowedPairs() {
  const rows = JSON.parse(await fs.readFile(path.join(ROOT, 'data', 'swaps.json'), 'utf8'));
  const set = new Set();
  rows.forEach((r) => set.add([r.chainId, r.address.toLowerCase(), r.quoteToken.address.toLowerCase()].join(':')));
  return set;
}

async function readBody(req, max = 10000) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw new Error('body too large'); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

// POST /api/quote {chainId, tokenIn, tokenOut, amount} -> trimmed Uniswap API quote
async function quote(req, res) {
  if (!API_KEY) return send(res, 503, { error: 'UNISWAP_API_KEY is not set on the server' });
  let b;
  try { b = await readBody(req); } catch { return send(res, 400, { error: 'bad JSON' }); }
  const chainId = Number(b.chainId);
  if (!Number.isInteger(chainId) || !isAddr(b.tokenIn) || !isAddr(b.tokenOut) || !isUint(b.amount) || b.amount === '0') {
    return send(res, 400, { error: 'expected {chainId, tokenIn, tokenOut, amount}' });
  }
  const allowed = await allowedPairs();
  if (!allowed.has([chainId, b.tokenIn.toLowerCase(), b.tokenOut.toLowerCase()].join(':'))) {
    return send(res, 403, { error: 'pair not listed in data/swaps.json' });
  }
  const r = await fetch(TRADE_API + '/quote', {
    method: 'POST',
    headers: API_HEADERS,
    body: JSON.stringify({
      type: 'EXACT_INPUT', amount: b.amount,
      tokenIn: b.tokenIn, tokenOut: b.tokenOut, tokenInChainId: chainId, tokenOutChainId: chainId,
      swapper: QUOTE_SWAPPER, routingPreference: 'BEST_PRICE', autoSlippage: 'DEFAULT'
    })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return send(res, r.status, { error: j.detail || j.errorCode || 'Uniswap API error' });
  const q = j.quote || {};
  // Route: list of hops, each a list of pools, from CLASSIC quotes.
  const route = Array.isArray(q.route) ? q.route.map((hop) => hop.map((p) => ({
    type: p.type, fee: p.fee, tokenIn: p.tokenIn && p.tokenIn.symbol, tokenOut: p.tokenOut && p.tokenOut.symbol, address: p.address
  }))) : [];
  send(res, 200, {
    source: 'uniswap-api', routing: j.routing,
    amountOut: (q.output && q.output.amount) || q.amountOut || null,
    gasFeeUSD: q.gasFeeUSD || null, priceImpact: q.priceImpact ?? null, route, requestId: j.requestId || q.quoteId || null
  });
}

// ---- In-page wallet swaps -------------------------------------------------------------------

const pairKey = (chainId, tokenIn, tokenOut) => [chainId, String(tokenIn).toLowerCase(), String(tokenOut).toLowerCase()].join(':');

async function tradeApi(pathname, body) {
  const r = await fetch(TRADE_API + pathname, { method: 'POST', headers: SWAP_HEADERS, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, j, error: r.ok ? null : (j.detail || j.errorCode || 'Uniswap API error ' + r.status) };
}

// POST /api/swap/quote {chainId, tokenIn, tokenOut, amount, swapper}
// A real quote for the connected wallet. Returns the full quote (needed by /api/swap/tx) and,
// when the API includes it, the ready-to-send swapTransaction.
async function swapQuote(req, res) {
  if (!API_KEY) return send(res, 503, { error: 'UNISWAP_API_KEY is not set on the server' });
  let b;
  try { b = await readBody(req); } catch { return send(res, 400, { error: 'bad JSON' }); }
  const chainId = Number(b.chainId);
  if (!Number.isInteger(chainId) || !isAddr(b.tokenIn) || !isAddr(b.tokenOut) || !isUint(b.amount) || b.amount === '0' || !isAddr(b.swapper)) {
    return send(res, 400, { error: 'expected {chainId, tokenIn, tokenOut, amount, swapper}' });
  }
  if (!(await allowedPairs()).has(pairKey(chainId, b.tokenIn, b.tokenOut))) return send(res, 403, { error: 'pair not listed in data/swaps.json' });
  const r = await tradeApi('/quote', {
    type: 'EXACT_INPUT', amount: b.amount, tokenIn: b.tokenIn, tokenOut: b.tokenOut,
    tokenInChainId: chainId, tokenOutChainId: chainId, swapper: b.swapper,
    routingPreference: 'BEST_PRICE', protocols: ['V2', 'V3', 'V4'], autoSlippage: 'DEFAULT'
  });
  if (!r.ok) return send(res, r.status, { error: r.error });
  if (r.j.routing !== 'CLASSIC') return send(res, 422, { error: 'Expected a CLASSIC (Uniswap pool) route, got ' + r.j.routing });
  const q = r.j.quote || {};
  send(res, 200, {
    requestId: r.j.requestId || null, routing: r.j.routing, quote: q,
    swapTransaction: r.j.swapTransaction || null,
    amountOut: q.output && q.output.amount, minimumOut: q.output && q.output.minimumAmount,
    slippage: q.slippage ?? null, priceImpact: q.priceImpact ?? null, gasFeeUSD: q.gasFeeUSD || null
  });
}

// POST /api/swap/approval {chainId, token, amount, walletAddress}
// -> {approval, cancel}: unsigned transactions, or null when the allowance is already enough.
async function swapApproval(req, res) {
  if (!API_KEY) return send(res, 503, { error: 'UNISWAP_API_KEY is not set on the server' });
  let b;
  try { b = await readBody(req); } catch { return send(res, 400, { error: 'bad JSON' }); }
  const chainId = Number(b.chainId);
  if (!Number.isInteger(chainId) || !isAddr(b.token) || !isUint(b.amount) || !isAddr(b.walletAddress)) {
    return send(res, 400, { error: 'expected {chainId, token, amount, walletAddress}' });
  }
  const rows = JSON.parse(await fs.readFile(path.join(ROOT, 'data', 'swaps.json'), 'utf8'));
  if (!rows.some((x) => x.chainId === chainId && x.address.toLowerCase() === b.token.toLowerCase())) {
    return send(res, 403, { error: 'token not listed in data/swaps.json' });
  }
  const r = await tradeApi('/check_approval', { walletAddress: b.walletAddress, token: b.token, amount: b.amount, chainId });
  if (!r.ok) return send(res, r.status, { error: r.error });
  send(res, 200, { requestId: r.j.requestId || null, approval: r.j.approval || null, cancel: r.j.cancel || null });
}

// POST /api/swap/tx {quote} -> {swap}: the unsigned swap transaction for a quote from /api/swap/quote.
async function swapTx(req, res) {
  if (!API_KEY) return send(res, 503, { error: 'UNISWAP_API_KEY is not set on the server' });
  let b;
  try { b = await readBody(req, 500000); } catch { return send(res, 400, { error: 'bad JSON' }); }
  const q = b && b.quote;
  const tin = q && q.input && q.input.token, tout = q && q.output && q.output.token;
  if (!q || !Number.isInteger(q.chainId) || !isAddr(tin) || !isAddr(tout) || !isAddr(q.swapper)) {
    return send(res, 400, { error: 'expected {quote} from /api/swap/quote' });
  }
  if (!(await allowedPairs()).has(pairKey(q.chainId, tin, tout))) return send(res, 403, { error: 'pair not listed in data/swaps.json' });
  const r = await tradeApi('/swap', { quote: q, refreshGasPrice: true });
  if (!r.ok) return send(res, r.status, { error: r.error });
  send(res, 200, { requestId: r.j.requestId || null, swap: r.j.swap || null });
}

async function serveStatic(req, res) {
  const url = new URL(req.url, 'http://localhost');
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT + path.sep) || path.basename(file) === 'server.mjs') return send(res, 404, 'Not found', 'text/plain');
  try {
    const buf = await fs.readFile(file);
    send(res, 200, buf, TYPES[path.extname(file)] || 'application/octet-stream');
  } catch { send(res, 404, 'Not found', 'text/plain'); }
}

http.createServer(async (req, res) => {
  try {
    if (req.url === '/api/config') return send(res, 200, { uniswapApi: Boolean(API_KEY) });
    if (req.method === 'POST') {
      if (req.url === '/api/quote') return await quote(req, res);
      if (req.url === '/api/swap/quote') return await swapQuote(req, res);
      if (req.url === '/api/swap/approval') return await swapApproval(req, res);
      if (req.url === '/api/swap/tx') return await swapTx(req, res);
    }
    if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(req, res);
    send(res, 405, { error: 'method not allowed' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'server error' });
  }
}).listen(PORT, () => {
  console.log(`Site on http://localhost:${PORT} (Uniswap API quotes and swaps ${API_KEY ? 'on' : 'off: set UNISWAP_API_KEY'})`);
});
