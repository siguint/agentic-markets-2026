"""Endpoints for the project pages' "Swap the token on Uniswap" card (site/page.html), when the site runs here
with SITE_DIR=../site. Same contract as site/server.mjs, so the card works under either server:

    POST /api/quote          {chainId, tokenIn, tokenOut, amount}          price-only quote
    POST /api/swap/quote     {chainId, tokenIn, tokenOut, amount, swapper} CLASSIC quote + swapTransaction
    POST /api/swap/approval  {chainId, token, amount, walletAddress}       approval / cancel transactions
    POST /api/swap/tx        {quote}                                       swap transaction for a quote

Every Trading API call sends `x-permit2-disabled: true` (plain approve, then one router call; no permit signature).
Only the token -> stablecoin pairs listed in site/data/swaps.json are accepted. The key comes from
UNISWAP_API_KEY and is never logged; nothing is signed here, the user's wallet signs and sends.
"""
import json
import os
import re
import urllib.error
import urllib.request

BASE = os.environ.get("TRADE_API_URL", "https://trade-api.gateway.uniswap.org/v1")
ADDR = re.compile(r"^0x[0-9a-fA-F]{40}$")
UINT = re.compile(r"^[0-9]{1,40}$")
QUOTE_SWAPPER = "0x000000000000000000000000000000000000dEaD"  # price-only quotes; /swap is never called with it
AGENT_INFO = json.dumps({"integration_name": "sundown-swap-card", "decision_origin": "human_mediated", "version": "1.0.0"},
                        separators=(",", ":"))


def _rows(site_dir):
    with open(os.path.join(site_dir, "data", "swaps.json"), encoding="utf-8") as f:
        return json.load(f)


def _pairs(site_dir):
    return {(r["chainId"], r["address"].lower(), r["quoteToken"]["address"].lower()) for r in _rows(site_dir)}


def _api(op, key, body, permit2_disabled=True):
    headers = {"Content-Type": "application/json", "Accept": "application/json", "x-api-key": key,
               "x-agent-info": AGENT_INFO, "User-Agent": "sundown-swap-card"}
    if permit2_disabled:
        headers["x-permit2-disabled"] = "true"
    req = urllib.request.Request(f"{BASE}/{op}", data=json.dumps(body).encode(), method="POST", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            j = json.loads(e.read() or b"{}")
        except ValueError:
            j = {}
        return e.code, {"error": j.get("detail") or j.get("errorCode") or f"Uniswap API error {e.code}"}
    except (urllib.error.URLError, TimeoutError) as e:
        return 502, {"error": f"Could not reach the Uniswap API ({type(e).__name__})"}


def _int(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def handle(path, body, key, site_dir):
    """Return (status, json) for one of the card's endpoints."""
    if not key:
        return 503, {"error": "UNISWAP_API_KEY is not set on the server"}
    b = body if isinstance(body, dict) else {}
    if path in ("/api/quote", "/api/swap/quote"):
        chain = _int(b.get("chainId"))
        swapper = QUOTE_SWAPPER if path == "/api/quote" else b.get("swapper")
        ok = chain and ADDR.match(str(b.get("tokenIn", ""))) and ADDR.match(str(b.get("tokenOut", ""))) \
            and UINT.match(str(b.get("amount", ""))) and str(b.get("amount")) != "0" and ADDR.match(str(swapper or ""))
        if not ok:
            return 400, {"error": "expected {chainId, tokenIn, tokenOut, amount" + ("" if path == "/api/quote" else ", swapper") + "}"}
        if (chain, b["tokenIn"].lower(), b["tokenOut"].lower()) not in _pairs(site_dir):
            return 403, {"error": "pair not listed in data/swaps.json"}
        req = {"type": "EXACT_INPUT", "amount": str(b["amount"]), "tokenIn": b["tokenIn"], "tokenOut": b["tokenOut"],
               "tokenInChainId": chain, "tokenOutChainId": chain, "swapper": swapper,
               "routingPreference": "BEST_PRICE", "autoSlippage": "DEFAULT"}
        if path == "/api/swap/quote":
            req["protocols"] = ["V2", "V3", "V4"]
        code, j = _api("quote", key, req)
        if code != 200:
            return code, j
        q = j.get("quote") or {}
        out = q.get("output") or {}
        if path == "/api/quote":
            route = [[{"type": p.get("type"), "fee": p.get("fee"), "address": p.get("address"),
                       "tokenIn": (p.get("tokenIn") or {}).get("symbol"), "tokenOut": (p.get("tokenOut") or {}).get("symbol")}
                      for p in hop] for hop in (q.get("route") or []) if isinstance(hop, list)]
            return 200, {"source": "uniswap-api", "routing": j.get("routing"), "amountOut": out.get("amount"),
                         "gasFeeUSD": q.get("gasFeeUSD"), "priceImpact": q.get("priceImpact"), "route": route,
                         "requestId": j.get("requestId")}
        if j.get("routing") != "CLASSIC":
            return 422, {"error": f"Expected a CLASSIC (Uniswap pool) route, got {j.get('routing')}"}
        return 200, {"requestId": j.get("requestId"), "routing": j["routing"], "quote": q,
                     "swapTransaction": j.get("swapTransaction"), "amountOut": out.get("amount"),
                     "minimumOut": out.get("minimumAmount"), "slippage": q.get("slippage"),
                     "priceImpact": q.get("priceImpact"), "gasFeeUSD": q.get("gasFeeUSD")}
    if path == "/api/swap/approval":
        chain = _int(b.get("chainId"))
        if not (chain and ADDR.match(str(b.get("token", ""))) and UINT.match(str(b.get("amount", "")))
                and ADDR.match(str(b.get("walletAddress", "")))):
            return 400, {"error": "expected {chainId, token, amount, walletAddress}"}
        if not any(r["chainId"] == chain and r["address"].lower() == b["token"].lower() for r in _rows(site_dir)):
            return 403, {"error": "token not listed in data/swaps.json"}
        code, j = _api("check_approval", key, {"walletAddress": b["walletAddress"], "token": b["token"],
                                               "amount": str(b["amount"]), "chainId": chain})
        if code != 200:
            return code, j
        return 200, {"requestId": j.get("requestId"), "approval": j.get("approval"), "cancel": j.get("cancel")}
    if path == "/api/swap/tx":
        q = b.get("quote")
        tin = ((q or {}).get("input") or {}).get("token", "")
        tout = ((q or {}).get("output") or {}).get("token", "")
        if not (isinstance(q, dict) and isinstance(q.get("chainId"), int) and ADDR.match(str(tin))
                and ADDR.match(str(tout)) and ADDR.match(str(q.get("swapper", "")))):
            return 400, {"error": "expected {quote} from /api/swap/quote"}
        if (q["chainId"], tin.lower(), tout.lower()) not in _pairs(site_dir):
            return 403, {"error": "pair not listed in data/swaps.json"}
        code, j = _api("swap", key, {"quote": q, "refreshGasPrice": True})
        if code != 200:
            return code, j
        return 200, {"requestId": j.get("requestId"), "swap": j.get("swap")}
    return 404, {"error": "not found"}


PATHS = {"/api/quote", "/api/swap/quote", "/api/swap/approval", "/api/swap/tx"}
