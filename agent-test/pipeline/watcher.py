"""Watch protocols that have subscribers and alert them when a shutdown is announced.

Checks per protocol, cheapest first:
  1. the site's shutdown list (free)          -> "added to the shutdown list"
  2. DefiLlama dead flag and dated notes (free) -> "DefiLlama marks it closed" / shutdown note
  3. X, once a day per protocol (X_CHECK_HOURS, default 24): the project's own posts with shutdown words since the
     last X check (about 15 credits), confirmed by Sonnet only when such posts exist -> official shutdown or wind-down vote
Each event is sent once per subscription (alerts table). A failed send is retried on the next run.

Run inside the server (WATCH_INTERVAL_MIN, default 360) or from cron:  python -m pipeline.watcher --once
"""
import os
import sys
import threading
import time

from . import db, llm, net, notify, premade, resolve, sources, xnews

DAY = 86400
X_CHECK_HOURS = float(os.environ.get("X_CHECK_HOURS", "24"))


def _keys():
    return {"anthropic": os.environ.get("ANTHROPIC_API_KEY", "").strip(), "twitterapi": os.environ.get("TWITTERAPI_IO_KEY", "").strip()}


def check(entity, since, log, x_since=None):
    """Return events {key, title, lines, link} found since `since` (unix time). X is searched only when x_since is given."""
    events = []
    name = entity.get("name") or "This project"

    # 1. The curated shutdown list (re-read each run so site data updates are picked up).
    premade._DATA = None
    hit = premade.lookup(name)
    if hit:
        sh = hit["shutdown"]
        lines = [f"Announced {sh.get('announced')}" if sh.get("announced") not in (None, "—") else None,
                 f"Closing {sh.get('closing')}" if sh.get("closing") not in (None, "—") else None]
        events.append({"key": "listed:" + sh["project"], "title": f"{name} announced a shutdown",
                       "lines": [x for x in lines if x] + ["Withdraw before the deadline. Use only official links."], "link": sh.get("link")})

    # 2. DefiLlama: dead flag and dated shutdown notes.
    if entity.get("kind") in ("protocol", "chain") and entity.get("slug"):
        resolve._DIR = None
        try:
            cur = resolve.by_id(entity.get("id"))
        except net.FetchError:
            cur = None
        if cur and cur.get("dead"):
            events.append({"key": "llama:dead", "title": f"DefiLlama marks {name} as closed", "lines": ["Check the project's official channels."],
                           "link": f"https://defillama.com/protocol/{entity['slug']}"})
        d = sources.defillama(entity, log)
        for m in d.get("hallmarks") or []:
            try:
                ts = time.mktime(time.strptime(m["date"], "%Y-%m-%d"))
            except (ValueError, TypeError):
                continue
            if ts >= since - DAY:
                events.append({"key": "hallmark:" + m["text"][:120], "title": f"{name}: shutdown note on DefiLlama",
                               "lines": [f"{m['date']}: {m['text']}"], "link": d.get("tvl_source")})
        entity = {**entity, "twitter": entity.get("twitter") or d.get("twitter")}

    # 3. X: new posts from the official account with shutdown words, confirmed by Sonnet.
    k = _keys()
    handle = (entity.get("twitter") or "").lstrip("@")
    if x_since is None:
        pass  # X not due yet for this protocol
    elif handle and k["twitterapi"] and k["anthropic"]:
        q = f"from:{handle} {xnews.OFFICIAL_KW} -filter:replies since_time:{int(x_since)}"
        try:
            r = xnews._get("/twitter/tweet/advanced_search", {"query": q[:512], "queryType": "Latest"}, k["twitterapi"])
            posts = [xnews._norm(t, "watch") for t in (r.get("tweets") or [])]
        except net.FetchError as e:
            log(f"X search failed for {name}: {e}")
            posts = []
        for p in posts:
            p["official"] = p["author"].lower() == handle.lower()
            p["date"] = xnews.iso(p["ts"])
        posts = [p for p in posts if p["official"]][:10]
        if posts:
            try:
                found, _ = llm.classify(k["anthropic"], entity, handle, posts)
            except llm.LLMError as e:
                log(f"Classification failed for {name}: {e}")
                found = []
            for ev in found:
                if not ev.get("official") or ev.get("confidence") == "low":
                    continue
                if ev["type"] == "official_sunset":
                    events.append({"key": "x:" + (ev.get("source") or ev["quote"][:80]), "title": f"{name} announced a shutdown",
                                   "lines": [f"“{ev['quote'][:280]}”", f"@{ev['author']}, {ev.get('date') or ''}".strip(", ")], "link": ev.get("source")})
                elif ev["type"] == "wind_down_vote":
                    events.append({"key": "x:" + (ev.get("source") or ev["quote"][:80]), "title": f"{name}: wind-down vote",
                                   "lines": [f"“{ev['quote'][:280]}”"], "link": ev.get("source")})
    elif handle:
        log("X check skipped (needs TWITTERAPI_IO_KEY and ANTHROPIC_API_KEY)")
    return events


def run_once(log=None):
    log = log or (lambda m: sys.stderr.write(f"watcher: {m}\n"))
    sent = 0
    for w in db.watched_entities():
        st = db.watch_state(w["key"])
        since = st["last_checked"] or w["since"]
        started = time.time()
        x_due = not st.get("last_x_checked") or started - st["last_x_checked"] >= X_CHECK_HOURS * 3600
        x_since = (st.get("last_x_checked") or w["since"]) if x_due else None
        try:
            events = check(w["entity"], since, log, x_since=x_since)
        except Exception as e:
            log(f"check failed for {w['entity'].get('name')}: {type(e).__name__}: {e}")
            continue
        for ev in events:
            for sub in db.confirmed_subscriptions(w["key"]):
                if not db.mark_alert(sub["id"], ev["key"]):
                    continue
                try:
                    notify.deliver(sub, ev["title"], ev["lines"], ev.get("link"))
                    sent += 1
                except Exception as e:
                    db.unmark_alert(sub["id"], ev["key"])  # retry next run
                    log(f"send failed ({sub['channel']}): {e}")
        db.set_watch_state(w["key"], started, last_x_checked=started if x_due else None)
    log(f"run done, {sent} alert(s) sent")
    return sent


def start(interval_min=None):
    """Background loop inside the server. WATCH_INTERVAL_MIN=0 disables it (use cron instead)."""
    interval = float(interval_min if interval_min is not None else os.environ.get("WATCH_INTERVAL_MIN", "360"))
    if interval <= 0:
        return None

    def loop():
        time.sleep(30)  # let the server start first
        while True:
            try:
                run_once()
            except Exception as e:
                sys.stderr.write(f"watcher error: {type(e).__name__}: {e}\n")
            time.sleep(interval * 60)

    t = threading.Thread(target=loop, name="watcher", daemon=True)
    t.start()
    return t


if __name__ == "__main__":
    if "--once" in sys.argv:
        run_once()
    else:
        print("usage: python -m pipeline.watcher --once")
