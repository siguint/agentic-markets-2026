"""X (twitterapi.io) search plan with a per-project credit budget, plus code-side filtering."""
import re
import time
import urllib.parse
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

from . import net

BASE = "https://api.twitterapi.io"
CREDITS_PER_TWEET = 15
CREDITS_PER_PROFILE = 18
MIN_CREDITS_PER_CALL = 15
BUDGET = 5000          # hard cap per project (≈ $0.05)
PAGE_COST = 20 * CREDITS_PER_TWEET
SECURITY_ACCOUNTS = ["PeckShieldAlert", "CertiKAlert", "CyversAlerts", "SlowMist_Team"]
KEYWORDS = r"sunset|wind(?:ing)?[ -]?down|winddown|shut(?:ting)?[ -]?down|deprecat|discontinu|ceas(?:e|ing) operations|" \
           r"exploit|hack(?:ed)?|drain(?:ed)?|vulnerab|delist|withdraw|migrat|maintenance mode|layoff|" \
           r"acquir|pivot|relaunch|airdrop cancel|no (?:longer|more) (?:support|operat)|closing (?:down|the)|" \
           r"final (?:day|deadline|withdraw)|treasury distribution|dissol|redeem|claim (?:your|portal)"
OFFICIAL_KW = '(sunset OR sunsetting OR "wind down" OR "wind-down" OR winddown OR "winding down" OR "shutting down" OR ' \
              '"shut down" OR deprecated OR deprecating OR "withdraw-only" OR "withdrawals only" OR "withdraw only" OR ' \
              'migration OR "maintenance mode" OR dissolve OR "final day")'
KW_RE = re.compile(KEYWORDS, re.I)


class Budget:
    def __init__(self, cap=BUDGET):
        self.cap, self.used, self.calls = cap, 0, []

    def can_afford(self, cost):
        return self.used + cost <= self.cap

    def charge(self, label, n_items, per_item):
        c = max(MIN_CREDITS_PER_CALL, n_items * per_item)
        self.used += c
        self.calls.append({"call": label, "items": n_items, "credits": c})


def _get(path, params, key):
    return net.get_json(f"{BASE}{path}?{urllib.parse.urlencode(params)}", headers={"X-API-Key": key}, timeout=30)


def _parse_time(s):
    if not s:
        return None
    try:
        return parsedate_to_datetime(s).timestamp()
    except Exception:
        try:
            return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
        except Exception:
            return None


def _norm(t, origin):
    a = t.get("author") or {}
    return {"id": str(t.get("id")), "text": t.get("text") or "", "url": t.get("url") or t.get("twitterUrl"),
            "author": a.get("userName") or "", "ts": _parse_time(t.get("createdAt")),
            "likes": t.get("likeCount") or 0, "retweets": t.get("retweetCount") or 0, "origin": origin}


def fetch(entity, handle, key, log, days=90):
    """Run the search plan. Returns tweets (normalised), activity signals and the budget record."""
    b = Budget()
    tweets, activity = [], {}
    since = int(time.time()) - days * 86400
    name = entity["name"]

    def search(label, query, pages=1):
        cursor = ""
        for _ in range(pages):
            if not b.can_afford(PAGE_COST):
                log(f"X budget reached, skipped {label}")
                return
            try:
                r = _get("/twitter/tweet/advanced_search", {"query": query[:512], "queryType": "Latest", "cursor": cursor}, key)
            except net.FetchError as e:
                b.charge(label + " (failed)", 0, 0)
                log(f"X search failed: {label} ({e})")
                return
            got = r.get("tweets") or []
            b.charge(label, len(got), CREDITS_PER_TWEET)
            tweets.extend(_norm(t, label) for t in got)
            if not (r.get("has_next_page") and len(got) >= 18):
                return
            cursor = r.get("next_cursor") or ""

    if handle:
        try:
            u = _get("/twitter/user/info", {"userName": handle}, key).get("data") or {}
            b.charge("profile", 1, CREDITS_PER_PROFILE)
            activity.update(bio=u.get("description"), followers=u.get("followers"), name=u.get("name"),
                            unavailable=u.get("unavailable"))
        except net.FetchError as e:
            b.charge("profile (failed)", 0, 0)
            log(f"X profile lookup failed ({e})")
        try:
            r = _get("/twitter/user/last_tweets", {"userName": handle, "includeReplies": "false"}, key)
            got = (r.get("data") or {}).get("tweets") or r.get("tweets") or []
            b.charge("official posts", len(got), CREDITS_PER_TWEET)
            own = [_norm(t, "official posts") for t in got]
            tweets.extend(own)
            ts = sorted([t["ts"] for t in own if t["ts"]], reverse=True)
            if ts:
                now = time.time()
                activity.update(last_post_days=round((now - ts[0]) / 86400),
                                posts_30d=sum(1 for t in ts if now - t <= 30 * 86400))
        except net.FetchError as e:
            b.charge("official posts (failed)", 0, 0)
            log(f"X timeline failed ({e})")
        # The project's own shutdown-type posts over a full year: an announcement made months ago
        # is often no longer in the latest 20 posts.
        year = int(time.time()) - 365 * 86400
        search("official posts with shutdown words (1 year)", f"from:{handle} {OFFICIAL_KW} -filter:replies since_time:{year}")
        kw = '(sunset OR "winding down" OR "wind down" OR "wind-down" OR winddown OR "shutting down" OR "shut down" OR deprecated OR exploit OR hacked OR delist OR "withdraw your")'
        search("mentions with shutdown/exploit words", f"@{handle} {kw} -filter:replies since_time:{since}", pages=2)
        sec = " OR ".join(f"from:{a}" for a in SECURITY_ACCOUNTS)
        search("security-firm alerts", f'({sec}) ("{name}" OR @{handle}) since_time:{since}')
    if len(name) >= 4:
        search("news by name", f'"{name}" (sunset OR "winding down" OR "shutting down" OR "shut down" OR exploit OR hacked) -filter:replies since_time:{since}')
    return tweets, activity, b


def prefilter(tweets, entity, handle, limit=15):
    """Keep only tweets that mention the project and a shutdown/exploit word; official and security first."""
    name = entity["name"].lower()
    h = (handle or "").lower()
    seen, keep = set(), []
    first = lambda t: 0 if t["origin"].startswith("official posts with") else 1
    for t in sorted(tweets, key=first):
        txt = t["text"]
        low = txt.lower()
        sig = re.sub(r"\W+", "", low)[:80]
        if not txt or sig in seen or low.startswith("rt @"):
            continue
        seen.add(sig)
        official = h and t["author"].lower() == h
        mentions = official or (h and f"@{h}" in low) or name in low
        if not mentions:
            continue
        if not KW_RE.search(txt) and not (official and t["origin"].startswith("official posts with")):
            continue
        if not official and t["origin"] in ("news by name",) and t["likes"] + t["retweets"] < 3:
            continue
        t["official"] = bool(official)
        t["security"] = t["author"] in SECURITY_ACCOUNTS
        keep.append(t)
    rank = lambda t: (not t["official"], not t["security"], -(t["ts"] or 0))
    return sorted(keep, key=rank)[:limit]


def iso(ts):
    return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d") if ts else None
