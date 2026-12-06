// Server-side proxy to the Uniswap Trading API, shared by site/server.mjs (local or any Node host)
// and the Vercel functions in api/.
//
// Uniswap asks integrators to keep the API key server-side and never ship it to the browser
// (developers.uniswap.org, Trading API integration guide). The browser calls /api/* and this code
// adds the key and forwards the request. Only the token -> stablecoin pairs listed in
// site/data/swaps.json are accepted, so this is not an open proxy. Nothing here holds keys or signs:
// it returns unsigned transactions, and the user's own wallet signs and sends them.
//
// Endpoints (all return {status, body}):
//   GET  /api/config                                                    -> {uniswapApi}
//   POST /api/quote         {chainId, tokenIn, tokenOut, amount}         -> price-only quote
//   POST /api/swap/quote    {chainId, tokenIn, tokenOut, amount, swapper} -> CLASSIC quote + swapTransaction
//   POST /api/swap/approval {chainId, token, amount, walletAddress}     -> approval / cancel transactions
//   POST /api/swap/tx       {quote}                                      -> swap transaction for a quote
// Every Trading API call for swaps sends `x-permit2-disabled: true`: the swap is then a plain ERC-20
// approve plus one router call, with no EIP-712 permit signature.
//
// Rate limit: every POST counts against a per-visitor limit (RATE_LIMIT_PER_MIN, default 30) and a
// limit for all visitors together (RATE_LIMIT_GLOBAL_PER_MIN, default 300), so a stranger can't burn
// through the API key's quota. Counts live in memory: on Vercel each running instance counts on its
// own, so the real ceiling is a few times higher under heavy load.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SWAPS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'site', 'data', 'swaps.json');
// TRADE_API_URL is only for tests against a mock server.
const TRADE_API = () => process.env.TRADE_API_URL || 'https://trade-api.gateway.uniswap.org/v1';
const apiKey = () => process.env.UNISWAP_API_KEY || '';
// Placeholder swapper for price-only quotes: the burn address. /swap is never called for these.
const QUOTE_SWAPPER = '0x000000000000000000000000000000000000dEaD';

export const MAX_BODY = { '/api/swap/tx': 500000 };
export const DEFAULT_MAX_BODY = 10000;

const isAddr = (s) => typeof s === 'string' && /^0x[0-9a-fA-F]{40}$/.test(s);
const isUint = (s) => typeof s === 'string' && /^[0-9]{1,40}$/.test(s);
const pairKey = (chainId, tokenIn, tokenOut) => [chainId, String(tokenIn).toLowerCase(), String(tokenOut).toLowerCase()].join(':');

let swapRows = null;
function rows() {
  if (!swapRows) swapRows = JSON.parse(fs.readFileSync(SWAPS_FILE, 'utf8'));
  return swapRows;
}
const pairListed = (chainId, tin, tout) => rows().some((r) => pairKey(r.chainId, r.address, r.quoteToken.address) === pairKey(chainId, tin, tout));

// ---- Rate limit ----------------------------------------------------------------------------------
const WINDOW_MS = 60000;
const hits = new Map(); // key -> {count, reset}
function take(key, limit, now) {
  let h = hits.get(key);
  if (!h || h.reset <= now) { h = { count: 0, reset: now + WINDOW_MS }; hits.set(key, h); }
  h.count += 1;
  return h.count <= limit ? 0 : Math.ceil((h.reset - now) / 1000);
}
export function rateLimit(ip, now = Date.now()) {
  if (hits.size > 10000) for (const [k, h] of hits) if (h.reset <= now) hits.delete(k);
  const per = Number(process.env.RATE_LIMIT_PER_MIN || 30), all = Number(process.env.RATE_LIMIT_GLOBAL_PER_MIN || 300);
  const wait = take('ip:' + (ip || 'unknown'), per, now) || take('all', all, now);
  return wait ? { status: 429, body: { error: 'Too many requests, try again in ' + wait + ' s' }, retryAfter: wait } : null;
}

// ---- Uniswap Trading API -------------------------------------------------------------------------
async function tradeApi(pathname, body, permit2Disabled) {
  const headers = { 'x-api-key': apiKey(), 'content-type': 'application/json', accept: 'application/json' };
  if (permit2Disabled) headers['x-permit2-disabled'] = 'true';
  const r = await fetch(TRADE_API() + pathname, { method: 'POST', headers, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, j, error: r.ok ? null : (j.detail || j.errorCode || 'Uniswap API error ' + r.status) };
}
const noKey = { status: 503, body: { error: 'UNISWAP_API_KEY is not set on the server' } };
const bad = (msg) => ({ status: 400, body: { error: msg } });
const notListed = (what) => ({ status: 403, body: { error: what + ' not listed in data/swaps.json' } });

// Price-only quote for 1 token -> the chain's stablecoin.
async function quote(b) {
  const chainId = Number(b.chainId);
  if (!Number.isInteger(chainId) || !isAddr(b.tokenIn) || !isAddr(b.tokenOut) || !isUint(b.amount) || b.amount === '0') return bad('expected {chainId, tokenIn, tokenOut, amount}');
  if (!pairListed(chainId, b.tokenIn, b.tokenOut)) return notListed('pair');
  const r = await tradeApi('/quote', {
    type: 'EXACT_INPUT', amount: b.amount, tokenIn: b.tokenIn, tokenOut: b.tokenOut, tokenInChainId: chainId, tokenOutChainId: chainId,
    swapper: QUOTE_SWAPPER, routingPreference: 'BEST_PRICE', autoSlippage: 'DEFAULT'
  }, false);
  if (!r.ok) return { status: r.status, body: { error: r.error } };
  const q = r.j.quote || {};
  // Route: list of hops, each a list of pools, from CLASSIC quotes.
  const route = Array.isArray(q.route) ? q.route.map((hop) => hop.map((p) => ({
    type: p.type, fee: p.fee, tokenIn: p.tokenIn && p.tokenIn.symbol, tokenOut: p.tokenOut && p.tokenOut.symbol, address: p.address
  }))) : [];
  return { status: 200, body: {
    source: 'uniswap-api', routing: r.j.routing, amountOut: (q.output && q.output.amount) || q.amountOut || null,
    gasFeeUSD: q.gasFeeUSD || null, priceImpact: q.priceImpact ?? null, route, requestId: r.j.requestId || q.quoteId || null
  } };
}

// A real quote for the connected wallet. Returns the full quote (needed by /api/swap/tx) and, when the
// API includes it, the ready-to-send swapTransaction.
async function swapQuote(b) {
  const chainId = Number(b.chainId);
  if (!Number.isInteger(chainId) || !isAddr(b.tokenIn) || !isAddr(b.tokenOut) || !isUint(b.amount) || b.amount === '0' || !isAddr(b.swapper)) {
    return bad('expected {chainId, tokenIn, tokenOut, amount, swapper}');
  }
  if (!pairListed(chainId, b.tokenIn, b.tokenOut)) return notListed('pair');
  const r = await tradeApi('/quote', {
    type: 'EXACT_INPUT', amount: b.amount, tokenIn: b.tokenIn, tokenOut: b.tokenOut, tokenInChainId: chainId, tokenOutChainId: chainId,
    swapper: b.swapper, routingPreference: 'BEST_PRICE', protocols: ['V2', 'V3', 'V4'], autoSlippage: 'DEFAULT'
  }, true);
  if (!r.ok) return { status: r.status, body: { error: r.error } };
  if (r.j.routing !== 'CLASSIC') return { status: 422, body: { error: 'Expected a CLASSIC (Uniswap pool) route, got ' + r.j.routing } };
  const q = r.j.quote || {};
  return { status: 200, body: {
    requestId: r.j.requestId || null, routing: r.j.routing, quote: q, swapTransaction: r.j.swapTransaction || null,
    amountOut: q.output && q.output.amount, minimumOut: q.output && q.output.minimumAmount,
    slippage: q.slippage ?? null, priceImpact: q.priceImpact ?? null, gasFeeUSD: q.gasFeeUSD || null
  } };
}

// -> {approval, cancel}: unsigned transactions, or null when the allowance is already enough.
async function swapApproval(b) {
  const chainId = Number(b.chainId);
  if (!Number.isInteger(chainId) || !isAddr(b.token) || !isUint(b.amount) || !isAddr(b.walletAddress)) return bad('expected {chainId, token, amount, walletAddress}');
  if (!rows().some((x) => x.chainId === chainId && x.address.toLowerCase() === b.token.toLowerCase())) return notListed('token');
  const r = await tradeApi('/check_approval', { walletAddress: b.walletAddress, token: b.token, amount: b.amount, chainId }, true);
  if (!r.ok) return { status: r.status, body: { error: r.error } };
  return { status: 200, body: { requestId: r.j.requestId || null, approval: r.j.approval || null, cancel: r.j.cancel || null } };
}

// -> {swap}: the unsigned swap transaction for a quote from /api/swap/quote.
async function swapTx(b) {
  const q = b && b.quote;
  const tin = q && q.input && q.input.token, tout = q && q.output && q.output.token;
  if (!q || !Number.isInteger(q.chainId) || !isAddr(tin) || !isAddr(tout) || !isAddr(q.swapper)) return bad('expected {quote} from /api/swap/quote');
  if (!pairListed(q.chainId, tin, tout)) return notListed('pair');
  const r = await tradeApi('/swap', { quote: q, refreshGasPrice: true }, true);
  if (!r.ok) return { status: r.status, body: { error: r.error } };
  return { status: 200, body: { requestId: r.j.requestId || null, swap: r.j.swap || null } };
}

const POST = { '/api/quote': quote, '/api/swap/quote': swapQuote, '/api/swap/approval': swapApproval, '/api/swap/tx': swapTx };
export const API_PATHS = ['/api/config', ...Object.keys(POST)];

// method, pathname, rawBody (string), ip -> {status, body, retryAfter?}. Returns null for paths it doesn't handle.
export async function handleApi(method, pathname, rawBody, ip) {
  if (pathname === '/api/config') return method === 'GET' || method === 'HEAD' ? { status: 200, body: { uniswapApi: Boolean(apiKey()) } } : { status: 405, body: { error: 'method not allowed' } };
  const fn = POST[pathname];
  if (!fn) return null;
  if (method !== 'POST') return { status: 405, body: { error: 'method not allowed' } };
  const limited = rateLimit(ip);
  if (limited) return limited;
  if (!apiKey()) return noKey;
  if ((rawBody || '').length > (MAX_BODY[pathname] || DEFAULT_MAX_BODY)) return { status: 413, body: { error: 'body too large' } };
  let b;
  try { b = JSON.parse(rawBody || '{}'); } catch { return { status: 400, body: { error: 'bad JSON' } }; }
  if (!b || typeof b !== 'object') return { status: 400, body: { error: 'bad JSON' } };
  return fn(b);
}
