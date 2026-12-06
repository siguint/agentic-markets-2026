"""Numeric data for one project, from free sources. Every value keeps the URL it came from."""
import time
import urllib.parse

from . import net

DAY = 86400
RISKY_CATEGORIES = {"Lending", "Derivatives", "CDP", "Algo-Stables", "Yield Aggregator"}
# Categories where trading volume says more about usage than fees. DefiLlama serves volume per category family.
VOLUME_ENDPOINT = {"Dexs": "dexs", "DEX Aggregator": "aggregators", "Derivatives": "derivatives", "Options": "options",
                   "Prediction Market": "dexs"}


def _at(series, t):
    v = None
    for a, x in series:
        if a <= t:
            v = x
        else:
            break
    return v


def _window(series, t0, t1):
    return sum(x for a, x in series if t0 < a <= t1)


def monthly(chart, months=36):
    """Daily [ts, value] pairs -> [["YYYY-MM", sum], ...] for the last `months` complete-or-current months."""
    m = {}
    for a, x in chart:
        k = time.strftime("%Y-%m", time.gmtime(a))
        m[k] = m.get(k, 0) + x
    return [[k, round(v)] for k, v in sorted(m.items())][-months:]


def _thin(series, n=600):
    step = max(1, len(series) // n)
    out = series[::step]
    if out and out[-1] is not series[-1]:
        out.append(series[-1])
    return out


def _daily(url, ttl=6 * 3600):
    try:
        return sorted((int(a), float(b or 0)) for a, b in net.get_json(url, ttl=ttl).get("totalDataChart") or [])
    except (net.FetchError, AttributeError, TypeError, ValueError):
        return []


def defillama(entity, log):
    """TVL, revenue, raises and hacks for a DefiLlama protocol or chain."""
    out = {}
    now = time.time()
    slug = entity.get("slug")
    if not slug or entity["kind"] not in ("protocol", "chain"):
        return out
    q = urllib.parse.quote(slug)
    if entity["kind"] == "chain":
        tvl_url = f"https://api.llama.fi/v2/historicalChainTvl/{q}"
        fees_url = f"https://api.llama.fi/overview/fees/{q}?excludeTotalDataChartBreakdown=true&dataType=dailyFees"
        page = f"https://defillama.com/chain/{q}"
        try:
            series = sorted((int(x["date"]), float(x["tvl"] or 0)) for x in net.get_json(tvl_url, ttl=6 * 3600))
        except net.FetchError as e:
            log(f"DefiLlama chain TVL unavailable ({e})")
            series = []
        detail = {}
    else:
        tvl_url = f"https://api.llama.fi/protocol/{q}"
        fees_url = f"https://api.llama.fi/summary/fees/{q}?dataType=dailyRevenue"
        page = f"https://defillama.com/protocol/{q}"
        try:
            detail = net.get_json(tvl_url, ttl=6 * 3600, timeout=75)  # large protocols return several MB
            series = sorted((int(x["date"]), float(x.get("totalLiquidityUSD") or 0)) for x in detail.get("tvl") or [])
        except net.FetchError as e:
            log(f"DefiLlama protocol data unavailable ({e})")
            detail, series = {}, []
    if series:
        v = _at(series, now) or 0
        peak = max(x for _, x in series)
        v90 = _at(series, now - 90 * DAY)
        out.update(tvl=v, tvl_peak=peak, drawdown=(1 - v / peak) if peak else None,
                   tvl_chg90=(v / v90 - 1) if v90 else None, age_days=(now - series[0][0]) / DAY,
                   tvl_series=[[a, round(x)] for a, x in _thin(series)], tvl_source=page)
    try:
        fees = net.get_json(fees_url, ttl=6 * 3600)
        chart = sorted((int(a), float(b or 0)) for a, b in fees.get("totalDataChart") or [])
    except net.FetchError:
        chart = []
    out["has_revenue_data"] = bool(chart)
    if chart:
        out["revenue_ann"] = _window(chart, now - 90 * DAY, now) * 4
        prev = _window(chart, now - 455 * DAY, now - 365 * DAY) * 4
        out["revenue_ann_1y_ago"] = prev or None
        out["revenue_label"] = "app fees" if entity["kind"] == "chain" else "protocol revenue"
    # Fees paid by users, for the chart (the score uses revenue above). Chains already return fees.
    fees_chart = chart if entity["kind"] == "chain" else _daily(f"https://api.llama.fi/summary/fees/{q}?dataType=dailyFees")
    if fees_chart:
        out["fees_monthly"] = monthly(fees_chart)
        out["fees_ann"] = _window(fees_chart, now - 90 * DAY, now) * 4
        out["fees_source"] = page
    # Trading volume for DEXs, aggregators, perps and options (free DefiLlama endpoint).
    vol_kind = VOLUME_ENDPOINT.get(entity.get("category")) if entity["kind"] == "protocol" else None
    if vol_kind:
        vol = _daily(f"https://api.llama.fi/summary/{vol_kind}/{q}?excludeTotalDataChartBreakdown=true")
        if vol:
            out["volume_monthly"] = monthly(vol)
            out["volume_ann"] = _window(vol, now - 90 * DAY, now) * 4
            out["volume_ann_1y_ago"] = _window(vol, now - 455 * DAY, now - 365 * DAY) * 4 or None
            prev90 = _window(vol, now - 180 * DAY, now - 90 * DAY) * 4
            out["volume_chg90"] = (out["volume_ann"] / prev90 - 1) if prev90 else None
            out["volume_30d"] = _window(vol, now - 30 * DAY, now)
            out["volume_label"] = {"dexs": "DEX volume", "aggregators": "aggregator volume", "derivatives": "perp volume",
                                   "options": "options volume"}[vol_kind]
            out["volume_source"] = page
        else:
            log(f"DefiLlama has no {vol_kind} volume for this protocol")
    raises = detail.get("raises") or []
    if not raises and str(detail.get("parentProtocol") or "").startswith("parent#"):
        try:  # child protocols (e.g. "BarterSwap Superposition") list funding on the parent
            raises = net.get_json("https://api.llama.fi/protocol/" + urllib.parse.quote(detail["parentProtocol"][7:]), ttl=6 * 3600).get("raises") or []
        except net.FetchError:
            raises = []
    out["raises"] = [{"date": time.strftime("%Y-%m-%d", time.gmtime(r["date"])), "amount_m": r.get("amount"),
                      "round": r.get("round"), "lead": ", ".join(r.get("leadInvestors") or []) or None, "source": "DefiLlama"} for r in raises if r.get("date")]
    out["hacks"] = [{"date": time.strftime("%Y-%m-%d", time.gmtime(h["date"])), "amount": h.get("amount"),
                     "technique": h.get("technique") or h.get("classification")} for h in detail.get("hacks") or [] if h.get("date")]
    # DefiLlama "hallmarks": dated notes its editors add (e.g. "pools move to withdrawals-only").
    import re as _re
    kw = _re.compile(r"wind[ -]?down|sunset|shut ?down|withdraw(?:als)?[ -]only|deprecat|ceas|clos(?:e|ing)|deadline|dissol", _re.I)
    marks = []
    for h in detail.get("hallmarks") or []:
        try:
            ts, text = h[0], h[1]
        except (TypeError, IndexError):
            continue
        if isinstance(text, str) and kw.search(text):
            marks.append({"date": time.strftime("%Y-%m-%d", time.gmtime(ts if isinstance(ts, (int, float)) else 0)), "text": text})
    out["hallmarks"] = list({m["text"]: m for m in marks}.values())
    if detail.get("gecko_id"):
        out["gecko_id"] = detail["gecko_id"]
    if detail.get("twitter"):
        out["twitter"] = detail["twitter"]
    out["chains_count"] = len(entity.get("chains") or []) or None
    out["risky_category"] = entity.get("category") in RISKY_CATEGORIES
    return out


def token(entity, log, cg_key=None):
    """Token market data (CoinGecko) and 1-year price path (DefiLlama coins API)."""
    gid = entity.get("gecko_id")
    if not gid:
        return {}
    out = {"token_source": f"https://www.coingecko.com/en/coins/{gid}"}
    headers = {"x-cg-demo-api-key": cg_key} if cg_key else None
    try:
        c = net.get_json(f"https://api.coingecko.com/api/v3/coins/{gid}?localization=false&tickers=false"
                         "&community_data=false&developer_data=false", headers=headers, ttl=6 * 3600)
        md = c.get("market_data") or {}
        out.update(symbol=(c.get("symbol") or "").upper(), mcap=(md.get("market_cap") or {}).get("usd"),
                   price=(md.get("current_price") or {}).get("usd"),
                   ath_drawdown=-((md.get("ath_change_percentage") or {}).get("usd") or 0) / 100 or None,
                   homepage=((c.get("links") or {}).get("homepage") or [None])[0],
                   twitter=(c.get("links") or {}).get("twitter_screen_name") or None,
                   platforms={k: v for k, v in (c.get("platforms") or {}).items() if k and v},
                   token_contracts={k: {"address": v.get("contract_address"), "decimals": v.get("decimal_place")}
                                    for k, v in (c.get("detail_platforms") or {}).items() if k and v and v.get("contract_address")},
                   token_name=c.get("name"), token_logo=(c.get("image") or {}).get("small"))
    except net.FetchError as e:
        log(f"CoinGecko unavailable ({e}); continuing without market data")
    try:
        start = int(time.time()) - 370 * DAY
        px = net.get_json(f"https://coins.llama.fi/chart/coingecko:{gid}?start={start}&span=124&period=3d", ttl=6 * 3600)
        pts = sorted((p["timestamp"], p["price"]) for p in px["coins"][f"coingecko:{gid}"]["prices"])
        if len(pts) > 10:
            now_p = pts[-1][1]
            hi = max(p for _, p in pts)
            p90 = _at(pts, pts[-1][0] - 90 * DAY)
            out.update(price_1y_high_drawdown=1 - now_p / hi if hi else None,
                       price_chg90=(now_p / p90 - 1) if p90 else None,
                       price_series=[[a, p] for a, p in pts])
    except (net.FetchError, KeyError):
        pass
    return out


def rootdata(entity, log, key=None):
    """RootData: free search gives the active flag; one detail call (2 credits) gives total raised."""
    if not key:
        return {}
    hdr = {"apikey": key, "language": "en"}
    try:
        res = net.post_json("https://api.rootdata.com/open/ser_inv", {"query": entity["name"]}, headers=hdr)
    except net.FetchError as e:
        log(f"RootData search failed ({e})")
        return {}
    items = [x for x in res.get("data") or [] if str(x.get("type")) == "1" and x.get("id")]
    hit = next((x for x in items if x.get("name", "").lower() == entity["name"].lower()), None)
    if not hit:
        return {}
    out = {"rootdata_active": str(hit.get("active")) == "True", "rootdata_url": hit.get("rootdataurl")}
    try:
        d = net.post_json("https://api.rootdata.com/open/get_item", {"project_id": int(hit["id"])}, headers=hdr).get("data") or {}
        out.update(total_raised_m=(d.get("total_funding") or 0) / 1e6 or None, founded=d.get("establishment_date"))
        sm = d.get("social_media") or {}
        if sm.get("X"):
            out["twitter"] = sm["X"].rstrip("/").split("/")[-1]
    except net.FetchError as e:
        log(f"RootData details failed ({e})")
    return out
