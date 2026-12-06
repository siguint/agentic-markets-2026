// Static server for the site, plus a small proxy to the Uniswap Trading API (lib/uniswap-proxy.mjs,
// shared with the Vercel functions in api/).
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
// Every swap call sends `x-permit2-disabled: true`: the swap is then a plain ERC-20 approve
// plus one router call, with no EIP-712 permit signature. POSTs are rate limited per visitor.
// Behind a proxy (Render, Railway, Fly.io), set TRUST_PROXY=1 so the visitor's IP is read from
// X-Forwarded-For.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApi, API_PATHS, MAX_BODY, DEFAULT_MAX_BODY } from '../lib/uniswap-proxy.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8731);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png' };

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

// Keeps at most max + 1 bytes (enough for the size check to fail) and drains the rest.
async function readBody(req, max) {
  let size = 0; const chunks = [];
  for await (const c of req) { if (size <= max) chunks.push(c); size += c.length; }
  return Buffer.concat(chunks).toString('utf8').slice(0, max + 1);
}

function clientIp(req) {
  if (process.env.TRUST_PROXY) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return req.socket.remoteAddress;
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
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (API_PATHS.includes(pathname)) {
      const ip = clientIp(req);
      const raw = req.method === 'POST' ? await readBody(req, MAX_BODY[pathname] || DEFAULT_MAX_BODY) : '';
      const r = await handleApi(req.method, pathname, raw, ip);
      return send(res, r.status, r.body, undefined, r.retryAfter ? { 'retry-after': String(r.retryAfter) } : {});
    }
    if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(req, res);
    send(res, 405, { error: 'method not allowed' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'server error' });
  }
}).listen(PORT, () => {
  console.log(`Site on http://localhost:${PORT} (Uniswap API quotes and swaps ${process.env.UNISWAP_API_KEY ? 'on' : 'off: set UNISWAP_API_KEY'})`);
});
