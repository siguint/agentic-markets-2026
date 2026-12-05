"""Proxy to the Uniswap Trading API for the embedded swap (the API rejects browser CORS preflights).

The page sends {payload}; the API key comes from the UNISWAP_API_KEY environment variable and is never logged.
Only check_approval, quote and swap are forwarded, and the inputs are validated first.
Every transaction is signed and sent by the user's own wallet after they review it, so decision_origin is human_mediated.
"""
import json
import re
import urllib.error
import urllib.request

BASE = "https://trade-api.gateway.uniswap.org/v1"
OPS = {"check_approval", "quote", "swap"}
AGENT_INFO = json.dumps({"integration_name": "swap-integration", "decision_origin": "human_mediated", "version": "1.6.0"},
                        separators=(",", ":"))
CHAINS = {1, 10, 56, 137, 8453, 42161, 43114}
ADDR = re.compile(r"^0x[a-fA-F0-9]{40}$")
AMOUNT = re.compile(r"^[0-9]{1,78}$")


class Invalid(ValueError):
    pass


def _check(op, p):
    if not isinstance(p, dict):
        raise Invalid("payload must be an object")
    if op == "check_approval":
        if not (ADDR.match(str(p.get("walletAddress", ""))) and ADDR.match(str(p.get("token", "")))):
            raise Invalid("bad address")
        if not AMOUNT.match(str(p.get("amount", ""))) or int(p.get("chainId", 0)) not in CHAINS:
            raise Invalid("bad amount or chain")
    elif op == "quote":
        for k in ("swapper", "tokenIn", "tokenOut"):
            if not ADDR.match(str(p.get(k, ""))):
                raise Invalid(f"bad {k}")
        if not AMOUNT.match(str(p.get("amount", ""))):
            raise Invalid("bad amount")
        if p.get("tokenInChainId") != p.get("tokenOutChainId") or int(p.get("tokenInChainId", 0)) not in CHAINS:
            raise Invalid("bad chain")
        s = p.get("slippageTolerance")
        if s is not None and not (isinstance(s, (int, float)) and 0 < s <= 5):
            raise Invalid("slippage must be between 0 and 5%")
    elif op == "swap":
        if not isinstance(p.get("quote"), dict) or p.get("routing") not in ("CLASSIC", "WRAP", "UNWRAP"):
            raise Invalid("only classic quotes are supported")
        if "permitData" in p and not isinstance(p["permitData"], dict):
            raise Invalid("permitData must be an object or omitted")
        if ("signature" in p) != ("permitData" in p):
            raise Invalid("signature and permitData go together")


def call(op, key, payload):
    """Return (status, json)."""
    if op not in OPS:
        return 404, {"detail": "unknown operation"}
    if not key or not re.match(r"^[A-Za-z0-9_\-\.]{8,200}$", key):
        return 400, {"detail": "The in-page swap is not configured on this server (UNISWAP_API_KEY is not set)."}
    try:
        _check(op, payload)
    except (Invalid, TypeError, ValueError) as e:
        return 400, {"detail": f"Rejected before sending: {e}"}
    req = urllib.request.Request(f"{BASE}/{op}", data=json.dumps(payload).encode(), method="POST", headers={
        "Content-Type": "application/json", "x-api-key": key, "x-universal-router-version": "2.0", "x-agent-info": AGENT_INFO,
        "User-Agent": "shutdown-risk-agent-test"})
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            body = json.loads(e.read() or b"{}")
        except ValueError:
            body = {}
        return e.code, {"detail": body.get("detail") or body.get("errorCode") or f"Uniswap API error {e.code}"}
    except (urllib.error.URLError, TimeoutError) as e:
        return 502, {"detail": f"Could not reach the Uniswap API ({e})"}
