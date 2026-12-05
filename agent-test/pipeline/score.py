"""Deterministic score: numbers (max 60) + runway (max 15) + events (max 25). No LLM decides a number."""
import re
import time
from datetime import datetime

NUM_MAX_VOLUME_ONLY = 10   # numbers block max when trading volume is the only on-chain data
VOL_CAP_WITH_TVL = 8       # most points volume can add when TVL is also known
EVENT_POINTS = {"wind_down_vote": 20, "exchange_delisting": 10, "exploit": 8, "team_layoffs_or_exit": 8,
                "token_launch_cancelled": 8, "parent_pulls_back": 5, "pivot": 5}
EVENT_LABEL = {"official_sunset": "Official shutdown announcement", "wind_down_vote": "Wind-down vote",
               "exchange_delisting": "Exchange delisting", "exploit": "Exploit", "team_layoffs_or_exit": "Layoffs or team exit",
               "token_launch_cancelled": "Token launch cancelled", "parent_pulls_back": "Parent company pulls back",
               "pivot": "Pivot announced", "relaunch_or_denial": "Relaunch or denial"}


def _days_since(date_str):
    try:
        return (time.time() - datetime.strptime(date_str[:10], "%Y-%m-%d").timestamp()) / 86400
    except Exception:
        return None


def _band(s):
    return "very high" if s >= 75 else "high" if s >= 50 else "elevated" if s >= 30 else "low"


def compute(entity, d, events, activity):
    drivers = []  # (points, block, text, source)

    def add(points, block, text, source=None):
        if points:
            drivers.append({"points": round(points, 1), "block": block, "text": text, "source": source})
        return points

    # Numbers block — fitted points (DefiLlama backtest, 790 protocols, 90 days before shutdown)
    num = 0.0
    tvl = d.get("tvl")
    has_tvl = tvl is not None
    if has_tvl:
        src = d.get("tvl_source")
        if not d.get("has_revenue_data"):
            num += add(12, "numbers", "No fees or revenue tracked on DefiLlama", src)
        elif (d.get("revenue_ann") or 0) < 1e5:
            num += add(5, "numbers", f"{d.get('revenue_label','Revenue')} under $100k a year (${d.get('revenue_ann',0):,.0f})", src)
        if tvl < 1e6:
            num += add(11, "numbers", f"TVL under $1M (${tvl:,.0f})", src)
        elif tvl < 1e7:
            num += add(6, "numbers", f"TVL $1–10M (${tvl:,.0f})", src)
        if (d.get("age_days") or 0) > 1095:
            num += add(8, "numbers", f"Older than 3 years ({d['age_days']/365:.1f} years of TVL history)", src)
        if d.get("risky_category"):
            num += add(7, "numbers", f"Higher-risk category ({entity.get('category')})", src)
        if (d.get("chains_count") or 0) == 1:
            num += add(5, "numbers", "Deployed on a single chain", src)
        if d.get("tvl_chg90") is not None and d["tvl_chg90"] < -0.5:
            num += add(4, "numbers", f"TVL fell {abs(d['tvl_chg90']):.0%} in 90 days", src)
        if d.get("revenue_ann_1y_ago") and d.get("revenue_ann") is not None:
            yoy = d["revenue_ann"] / d["revenue_ann_1y_ago"] - 1
            if yoy < -0.7:
                num += add(6, "numbers", f"Revenue down {abs(yoy):.0%} from a year earlier", src)
    # Trading volume (DEXs, aggregators, perps, options). Not in the backtest yet, so it gets little weight:
    # next to TVL it adds at most VOL_CAP_WITH_TVL points; on its own the whole numbers block is worth NUM_MAX_VOLUME_ONLY.
    tsrc = d.get("token_source")
    has_volume = d.get("volume_ann") is not None
    volume_only = has_volume and not has_tvl and not tsrc
    if has_volume:
        vsrc, vl = d.get("volume_source") or d.get("tvl_source"), d.get("volume_label", "volume")
        Vl = vl[0].upper() + vl[1:]
        rules = []
        if d["volume_ann"] < 1.2e7:
            rules.append((5, f"{Vl} under $1M a month (${d['volume_ann'] / 12:,.0f}/mo)"))
        if d.get("volume_ann_1y_ago"):
            vyoy = d["volume_ann"] / d["volume_ann_1y_ago"] - 1
            if vyoy < -0.7:
                rules.append((5, f"{Vl} down {abs(vyoy):.0%} from a year earlier"))
        if d.get("volume_chg90") is not None and d["volume_chg90"] < -0.5:
            rules.append((3, f"{Vl} down {abs(d['volume_chg90']):.0%} vs the previous 90 days"))
        monthly_avg = d["volume_ann"] / 12
        if d.get("volume_30d") is not None and monthly_avg and d["volume_30d"] < 0.25 * monthly_avg:
            rules.append((3, f"Last 30 days {vl} ${d['volume_30d']:,.0f}, under a quarter of the 90-day monthly average (${monthly_avg:,.0f})"))
        raw = sum(p for p, _ in rules)
        # Volume only: shrink points and block together (same share of a 10-point block as of a 60-point one).
        # Next to TVL: cap what volume can add.
        scale = NUM_MAX_VOLUME_ONLY / 60 if volume_only else (min(1.0, VOL_CAP_WITH_TVL / raw) if raw else 1.0)
        why = "only volume data, so on-chain numbers count for little" if volume_only else "volume capped next to TVL"
        for p, text in rules:
            num += add(round(p * scale, 1), "numbers", f"{text} — not backtested" + (f"; scaled ×{scale:.2f} ({why})" if scale < 1 else ""), vsrc)
    if d.get("price_chg90") is not None and d["price_chg90"] < -0.4:
        num += add(6 if has_tvl else 12, "numbers", f"Token down {abs(d['price_chg90']):.0%} in 90 days", tsrc)
    if d.get("price_1y_high_drawdown") is not None and d["price_1y_high_drawdown"] > 0.9:
        num += add(4 if has_tvl else 12, "numbers", f"Token {d['price_1y_high_drawdown']:.0%} below its 1-year high", tsrc)
    if not has_tvl and d.get("mcap") is not None and d["mcap"] < 1e7:
        num += add(8, "numbers", f"Token market cap under $10M (${d['mcap']:,.0f})", tsrc)
    if not has_tvl and not tsrc and not has_volume:
        drivers.append({"points": 0, "block": "numbers", "text": "No TVL or token data found — numbers block is empty", "source": None})
    num = min(num, 60)

    # Runway block — months since last announced raise vs expected runway for its size
    runway = 0.0
    raises = sorted([r for r in d.get("raises") or [] if r.get("date")], key=lambda r: r["date"])
    total_m = sum(r.get("amount_m") or 0 for r in raises) or d.get("total_raised_m") or 0
    runway_info = None
    if raises:
        months = (_days_since(raises[-1]["date"]) or 0) / 30.44
        expected = 18 if total_m < 5 else 24 if total_m < 20 else 30
        used = months / expected
        runway = max(0.0, min(15.0, (used - 0.75) / 0.5 * 15))
        runway_info = {"last_raise": raises[-1]["date"], "months_since": round(months), "total_m": round(total_m, 1),
                       "expected_months": expected, "used": round(used, 2)}
        add(runway, "runway", f"{round(months)} months since last raise ({raises[-1]['date']}); expected runway {expected} months "
                              f"for ${total_m:.1f}M raised → {used:.0%} used", None)
    else:
        drivers.append({"points": 0, "block": "runway", "text": "No dated raise found — runway block not scored", "source": None})

    # Events block
    ev_points, hard = 0.0, None
    seen = set()
    for e in sorted(events, key=lambda e: e.get("date") or "", reverse=True):
        age = _days_since(e.get("date") or "")
        if e["type"] == "official_sunset" and e.get("official") and e.get("confidence") in ("high", "medium"):
            hard = e
        if e["type"] in seen or e["type"] not in EVENT_POINTS:
            continue
        if e["type"] == "exploit" and age is not None and age > 90:
            continue
        seen.add(e["type"])
        p = EVENT_POINTS[e["type"]]
        ev_points += add(p, "events", f"{EVENT_LABEL.get(e['type'], e['type'])} ({e.get('date')}): “{e['quote'][:140]}”", e.get("source"))
    unofficial_sunset = [e for e in events if e["type"] == "official_sunset" and not e.get("official")]
    if unofficial_sunset and not hard:
        ev_points += add(15, "events", f"Shutdown reported by third parties, not yet confirmed by the project: “{unofficial_sunset[0]['quote'][:140]}”",
                         unofficial_sunset[0].get("source"))
    if activity.get("last_post_days") is not None and activity["last_post_days"] > 60:
        ev_points += add(5, "events", f"Official X account silent for {activity['last_post_days']} days", None)
    if d.get("rootdata_active") is False:
        ev_points += add(8, "events", "RootData marks the project inactive", d.get("rootdata_url"))
    denial = next((e for e in events if e["type"] == "relaunch_or_denial" and e.get("official")), None)
    if denial and not hard:
        ev_points += add(-10, "events", f"Team denies shutdown or announces a relaunch ({denial.get('date')}): “{denial['quote'][:140]}”",
                         denial.get("source"))
    ev_points = max(0.0, min(ev_points, 25))

    # The maximum counts only blocks that had data: no TVL/token data drops the 60, no dated raise drops the 15.
    num_max = 60 if (has_tvl or tsrc) else NUM_MAX_VOLUME_ONLY if has_volume else 0
    num = min(num, num_max)
    maxes = {"numbers": num_max, "runway": 15 if raises else 0, "events": 25}
    if hard:
        total, max_total = 100, 100
        drivers.insert(0, {"points": 100, "block": "events", "text": f"Official shutdown announcement ({hard.get('date')}): “{hard['quote'][:160]}”",
                           "source": hard.get("source")})
    else:
        max_total = sum(maxes.values())
        total = round(min(max_total, num + runway + ev_points))
    pct = round(100 * total / max_total) if max_total else 0
    coverage = [k for k, ok in (("TVL", has_tvl), ("revenue", d.get("has_revenue_data")), ("token", bool(tsrc)),
                                ("raises", bool(raises)), ("X", activity.get("checked")), ("RootData", "rootdata_active" in d)) if ok]
    if d.get("volume_ann") is not None:
        coverage.append("volume")
    return {"score": total, "max": max_total, "pct": pct, "band": "announced" if hard else _band(pct), "announced": bool(hard),
            "blocks": {"numbers": round(num, 1), "runway": round(runway, 1), "events": round(ev_points, 1)},
            "block_max": maxes,
            "drivers": sorted(drivers, key=lambda x: -x["points"]), "runway": runway_info, "coverage": coverage}


def charts(entity, d):
    """Which second chart to draw next to TVL. Fees are a weak usage signal for DEXs and perps (most fees go to LPs or
    are tiny per trade), so those get trading volume; projects with no usable fees fall back to the token price."""
    out = {"tvl": {"series": d.get("tvl_series") or [], "source": d.get("tvl_source")}}
    fees12 = sum(v for _, v in (d.get("fees_monthly") or [])[-12:])
    if d.get("volume_monthly"):
        vl = d.get("volume_label", "volume")
        out["second"] = {"metric": vl[0].upper() + vl[1:], "kind": "bar", "data": d["volume_monthly"],
                         "source": d.get("volume_source"), "why": "Trading volume per month. For exchanges and perps volume shows usage better than fees."}
    elif d.get("fees_monthly") and fees12 >= 10000:
        out["second"] = {"metric": "App fees" if entity.get("kind") == "chain" else "Fees", "kind": "bar", "data": d["fees_monthly"],
                         "source": d.get("fees_source"), "why": "Fees paid by users, per calendar month."}
    elif d.get("price_series"):
        why = "No fee data on DefiLlama, so the token price is shown instead." if not d.get("fees_monthly") else \
              f"Fees are under $10k a year, so the token price is shown instead."
        out["second"] = {"metric": f"{d.get('symbol') or 'Token'} price", "kind": "line", "data": d["price_series"],
                         "source": d.get("token_source"), "why": why + " Every 3 days, past year."}
    return out


# Chains the embedded Uniswap swap supports, with stablecoins to swap into (address, decimals).
UNISWAP_CHAINS = {
    "ethereum": {"id": 1, "name": "Ethereum", "app": "mainnet", "explorer": "https://etherscan.io", "stables": [
        ("USDC", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", 6), ("USDT", "0xdAC17F958D2ee523a2206206994597C13D831ec7", 6),
        ("DAI", "0x6B175474E89094C44Da98b954EedeAC495271d0F", 18)]},
    "base": {"id": 8453, "name": "Base", "app": "base", "explorer": "https://basescan.org", "stables": [
        ("USDC", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", 6), ("DAI", "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", 18)]},
    "arbitrum-one": {"id": 42161, "name": "Arbitrum", "app": "arbitrum", "explorer": "https://arbiscan.io", "stables": [
        ("USDC", "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", 6), ("USDT", "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", 6),
        ("DAI", "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", 18)]},
    "optimistic-ethereum": {"id": 10, "name": "Optimism", "app": "optimism", "explorer": "https://optimistic.etherscan.io", "stables": [
        ("USDC", "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", 6), ("USDT", "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", 6),
        ("DAI", "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", 18)]},
    "polygon-pos": {"id": 137, "name": "Polygon", "app": "polygon", "explorer": "https://polygonscan.com", "stables": [
        ("USDC", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", 6), ("USDT", "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", 6),
        ("DAI", "0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c3A063", 18)]},
    "binance-smart-chain": {"id": 56, "name": "BNB Chain", "app": "bnb", "explorer": "https://bscscan.com", "stables": [
        ("USDT", "0x55d398326f99059fF775485246999027B3197955", 18), ("USDC", "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", 18)]},
    "avalanche": {"id": 43114, "name": "Avalanche", "app": "avalanche", "explorer": "https://snowtrace.io", "stables": [
        ("USDC", "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", 6), ("USDT", "0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7", 6)]},
}
_ADDR = re.compile(r"^0x[a-fA-F0-9]{40}$")
_STABLE = {"USDC", "USDT", "DAI", "USDS", "FRAX", "USDE", "PYUSD", "RLUSD", "FDUSD", "TUSD", "GHO", "CRVUSD", "LUSD"}


def swap_options(d):
    """Token-specific swap into a stablecoin: one entry per chain where the token has a contract and Uniswap runs."""
    sym = (d.get("symbol") or "").upper()
    if not sym or sym in _STABLE:
        return {"symbol": sym, "chains": [], "solana": None}
    contracts = d.get("token_contracts") or {k: {"address": v, "decimals": None} for k, v in (d.get("platforms") or {}).items()}
    chains = []
    for key, c in UNISWAP_CHAINS.items():
        t = contracts.get(key) or {}
        addr = t.get("address") or ""
        if not _ADDR.match(addr):
            continue
        chains.append({"key": key, "chain_id": c["id"], "name": c["name"], "explorer": c["explorer"],
                       "token": {"symbol": sym, "address": addr, "decimals": t.get("decimals")},
                       "stables": [{"symbol": s, "address": a, "decimals": dec} for s, a, dec in c["stables"]],
                       "app_url": f"https://app.uniswap.org/swap?chain={c['app']}&inputCurrency={addr}&outputCurrency={c['stables'][0][1]}"})
    sol = (contracts.get("solana") or {}).get("address")
    return {"symbol": sym, "name": d.get("token_name"), "logo": d.get("token_logo"), "price": d.get("price"), "chains": chains,
            "solana": f"https://jup.ag/swap/{sol}-USDC" if sol and re.match(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$", sol) else None}


def actions(entity, d, result, events):
    """Neutral options for the user — information, not advice."""
    out = {"swap": swap_options(d), "checklist": [], "watch": True}
    site = f"https://{entity['domain']}" if entity.get("domain") else None
    if result["announced"] or result["score"] >= 75:
        out["checklist"] = [
            {"step": "Check the deadline in the official announcement", "link": next((e.get("source") for e in events if e["type"] == "official_sunset"), None)},
            {"step": "Withdraw funds through the official app or migration page", "link": site},
            {"step": "Close open positions (perps, loans) and repay borrows"},
            {"step": "Unstake and claim rewards before claim windows close"},
            {"step": "Bridge assets off the chain before its bridge closes (if it runs its own chain)"},
            {"step": "Claim any payout or refund the team offers"},
            {"step": "If you hold the token, note exchange delisting dates — liquidity often drains fast"},
            {"step": "Revoke token approvals to the project's contracts", "link": "https://revoke.cash"},
            {"step": "Export your recovery phrase if the wallet app itself is closing"},
            {"step": "Ignore 'recovery' sites and support DMs — use only official links"},
            {"step": "Save your transaction history for taxes"},
        ]
    elif result["score"] >= 50:
        out["checklist"] = [
            {"step": "Consider reducing exposure: withdraw LP, staked or lent funds through the official app", "link": site},
            {"step": "Watch for an official announcement or a governance vote"},
        ]
    return out
