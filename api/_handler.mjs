// Vercel function adapter: turns a Web Request into a call to the shared Uniswap proxy.
// The site itself (site/) is served as static files; see vercel.json.
import { handleApi } from '../lib/uniswap-proxy.mjs';

export async function handle(request) {
  const url = new URL(request.url);
  // Vercel sets x-real-ip (and overwrites x-forwarded-for) with the visitor's IP, so neither can be spoofed.
  const ip = request.headers.get('x-real-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  const raw = request.method === 'POST' ? await request.text() : '';
  const r = (await handleApi(request.method, url.pathname, raw, ip)) || { status: 404, body: { error: 'not found' } };
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  if (r.retryAfter) headers['retry-after'] = String(r.retryAfter);
  return new Response(JSON.stringify(r.body), { status: r.status, headers });
}
