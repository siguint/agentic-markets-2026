// Static server for the site, plus a small proxy to the Uniswap Trading API.
//
//   UNISWAP_API_KEY=... node site/server.mjs      # live quotes from the Uniswap API
//   node site/server.mjs                          # no key: the page quotes onchain instead
//
// Uniswap asks integrators to keep the API key server-side and never ship it to the
// browser (developers.uniswap.org, Trading API integration guide). The browser therefore
// calls /api/quote here, and this server adds the key and forwards the request.
// Only the tokens listed in data/swaps.json can be quoted, so this is not an open proxy.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8731);
const API_KEY = process.env.UNISWAP_API_KEY || '';
const TRADE_API = 'https://trade-api.gateway.uniswap.org/v1';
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

async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 10000) throw new Error('body too large'); chunks.push(c); }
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
    headers: { 'x-api-key': API_KEY, 'content-type': 'application/json', accept: 'application/json' },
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
    if (req.url === '/api/quote' && req.method === 'POST') return await quote(req, res);
    if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(req, res);
    send(res, 405, { error: 'method not allowed' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'server error' });
  }
}).listen(PORT, () => {
  console.log(`Site on http://localhost:${PORT} (Uniswap API quotes ${API_KEY ? 'on' : 'off: set UNISWAP_API_KEY'})`);
});
