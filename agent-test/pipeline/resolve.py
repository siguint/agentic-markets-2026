"""Project directory and identification: pick from a list, or type a name / website."""
import re
import urllib.parse

from . import net, premade

DAY = 86400
_DIR = None


def _domain(url):
    if not url:
        return None
    if "://" not in url:
        url = "https://" + url
    host = (urllib.parse.urlsplit(url).hostname or "").lower()
    for p in ("www.", "app.", "docs.", "beta.", "v2.", "v3."):
        if host.startswith(p):
            host = host[len(p):]
    return host or None


def _clean_name(name):
    return re.sub(r"\s+(v\d+|amm|lending|perps|dex|bridge|staking|liquid staking)$", "", name, flags=re.I).strip()


def directory():
    """Nightly-style list built from DefiLlama protocols (children merged into parents) and chains."""
    global _DIR
    if _DIR is not None:
        return _DIR
    protos = net.get_json("https://api.llama.fi/protocols", ttl=DAY)
    groups = {}
    for p in protos:
        if p.get("category") == "CEX":
            continue
        key = p.get("parentProtocol") or p["slug"]
        g = groups.setdefault(key, {"members": []})
        g["members"].append(p)
    out = []
    for key, g in groups.items():
        ms = sorted(g["members"], key=lambda m: -(m.get("tvl") or 0))
        top = ms[0]
        parent = key.startswith("parent#")
        out.append({
            "id": "llama:" + key.replace("parent#", ""),
            "kind": "protocol",
            "name": _clean_name(top["name"]) if parent else top["name"],
            "slug": key.replace("parent#", ""),
            # Grouped protocols use the parent's icon (the largest child's is often a "V3"-style variant).
            "logo": f"https://icons.llamao.fi/icons/protocols/{key.replace('parent#', '')}?w=48&h=48" if parent else top.get("logo"),
            "category": top.get("category"),
            "chains": sorted({c for m in ms for c in (m.get("chains") or [])}),
            "domain": _domain(top.get("url")),
            "gecko_id": next((m.get("gecko_id") for m in ms if m.get("gecko_id")), None),
            "twitter": next((m.get("twitter") for m in ms if m.get("twitter")), None),
            "symbol": top.get("symbol") if top.get("symbol") not in (None, "-") else None,
            "tvl": sum(m.get("tvl") or 0 for m in ms),
            "dead": any(m.get("deadFrom") for m in ms) and all(m.get("deadFrom") or m.get("deadUrl") for m in ms),
        })
    try:
        for c in net.get_json("https://api.llama.fi/v2/chains", ttl=DAY):
            out.append({"id": "chain:" + c["name"], "kind": "chain", "name": c["name"], "slug": c["name"],
                        "logo": f"https://icons.llamao.fi/icons/chains/rsz_{c['name'].lower().replace(' ', '%20')}.jpg",
                        "category": "Chain", "chains": [c["name"]], "domain": None, "gecko_id": c.get("gecko_id"),
                        "twitter": None, "symbol": c.get("tokenSymbol"), "tvl": c.get("tvl") or 0, "dead": False})
    except net.FetchError:
        pass
    out.sort(key=lambda e: -e["tvl"])
    _DIR = out
    return out


def enrich(report_entity):
    """Give a pre-made report entry the matching DefiLlama protocol's logo, slug, token and X handle."""
    key = premade.norm(report_entity["name"])
    match = next((e for e in directory() if premade.norm(e["name"]) == key), None)
    if not match:
        return report_entity
    out = dict(report_entity)
    for k in ("logo", "slug", "gecko_id", "twitter", "symbol", "tvl", "chains"):
        if match.get(k) and not (k == "logo" and str(out.get("logo") or "").startswith("/logos/")):  # keep the site's checked icon
            out[k] = match[k]
    out["llama_kind"] = match["kind"]
    out["llama_category"] = match.get("category")
    if not out.get("domain"):
        out["domain"] = match.get("domain")
    return out


def search(q, limit=20):
    reports = [enrich(r) for r in premade.search(q)]
    rest = _search_dir(q, limit)
    names = {premade.norm(r["name"]) for r in reports}
    return (reports + [e for e in rest if premade.norm(e["name"]) not in names])[:limit]


def _search_dir(q, limit=20):
    q = (q or "").strip().lower()
    items = directory()
    if not q:
        return items[:limit]
    dom = _domain(q) if "." in q else None
    exact, starts, contains = [], [], []
    for e in items:
        n = e["name"].lower()
        if n == q or (e["symbol"] or "").lower() == q or (dom and e["domain"] == dom):
            exact.append(e)
        elif n.startswith(q):
            starts.append(e)
        elif q in n or (e["domain"] and q in e["domain"]):
            contains.append(e)
    return (exact + starts + contains)[:limit]


def by_id(pid):
    if str(pid).startswith("report:"):
        name = pid[len("report:"):]
        rep = premade.data()["projects"].get(name)
        return enrich(premade.entity_for(name, rep)) if rep else None
    return next((e for e in directory() if e["id"] == pid), None)


def _site_clues(url):
    """Read a project's homepage for name, X handle and contract links (regex only; content is untrusted)."""
    final, html = net.get_page(url)
    clues = {"domain": _domain(final)}
    m = re.search(r'<meta[^>]+property=["\']og:site_name["\'][^>]+content=["\']([^"\']{2,60})', html, re.I) or \
        re.search(r"<title[^>]*>([^<]{2,80})</title>", html, re.I)
    if m:
        clues["name"] = re.split(r"\s[|\-–—:]\s", m.group(1).strip())[0].strip()
    handles = re.findall(r"https?://(?:www\.)?(?:twitter|x)\.com/([A-Za-z0-9_]{2,15})(?![A-Za-z0-9_/])", html)
    handles = [h for h in handles if h.lower() not in ("share", "intent", "home", "search", "i")]
    if handles:
        clues["twitter"] = max(set(handles), key=handles.count)
    clues["contracts"] = sorted(set(re.findall(r"(?:etherscan\.io|basescan\.org|arbiscan\.io|bscscan\.com)/(?:token|address)/(0x[a-fA-F0-9]{40})", html)))[:5]
    return clues


def identify(text):
    """Return {status: found|ambiguous|not_found|limited, entity?, options?, message}."""
    text = (text or "").strip()
    if not text:
        return {"status": "not_found", "message": "Type a project name or paste its website."}
    looks_url = "." in text and " " not in text
    if not looks_url:
        hits = search(text, limit=8)
        exact = [h for h in hits if h["name"].lower() == text.lower() or
                 (h["kind"] == "report" and premade.norm(h["name"]) == premade.norm(text))]
        if len(exact) == 1:
            return {"status": "found", "entity": exact[0]}
        if hits:
            return {"status": "ambiguous", "options": hits[:5],
                    "message": "We found several projects with a similar name. Pick one, or paste the website."}
        return {"status": "not_found", "message": "We couldn't find this project. Enter its website."}

    dom = _domain(text)
    matches = [e for e in directory() if e["domain"] == dom]
    if len(matches) == 1:
        return {"status": "found", "entity": matches[0]}
    if len(matches) > 1:
        return {"status": "ambiguous", "options": matches[:5], "message": "This website belongs to several listed projects. Pick one."}

    try:
        clues = _site_clues(text if "://" in text else "https://" + text)
    except net.FetchError as e:
        return {"status": "not_found", "message": f"We couldn't open that website ({e}). Check the address."}
    if clues.get("twitter"):
        tw = [e for e in directory() if (e["twitter"] or "").lower() == clues["twitter"].lower()]
        if len(tw) == 1:
            return {"status": "found", "entity": tw[0]}
    options = []
    if clues.get("name"):
        options = search(clues["name"], limit=5)
        try:
            cg = net.get_json("https://api.coingecko.com/api/v3/search?query=" + urllib.parse.quote(clues["name"]), ttl=DAY)
            for c in (cg.get("coins") or [])[:3]:
                options.append({"id": "gecko:" + c["id"], "kind": "token", "name": c["name"], "slug": None,
                                "logo": c.get("large") or c.get("thumb"), "category": "Token", "chains": [],
                                "domain": None, "gecko_id": c["id"], "twitter": None, "symbol": c.get("symbol"),
                                "tvl": 0, "dead": False})
        except net.FetchError:
            pass
    limited = {"id": "site:" + (clues.get("domain") or dom), "kind": "site", "name": clues.get("name") or dom,
               "slug": None, "logo": f"https://{clues.get('domain') or dom}/favicon.ico",
               "category": None, "chains": [], "domain": clues.get("domain") or dom, "gecko_id": None,
               "twitter": clues.get("twitter"), "symbol": None, "tvl": 0, "dead": False,
               "contracts": clues.get("contracts") or []}
    if options:
        return {"status": "ambiguous", "options": options[:5], "fallback": limited,
                "message": "We can't identify this project for sure. Is it one of these?"}
    return {"status": "limited", "entity": limited,
            "message": "No data source lists this project yet. We'll score it in limited mode (news, X activity, token data if found)."}
