"""Run the full pipeline for one identified project, yielding progress events for the UI."""
import sys
import time

from . import llm, score, sources, xnews


def run(entity, keys):
    """Generator of dicts: {"type": "step", ...} while working, then {"type": "result", ...} or {"type": "error"}."""
    t0 = time.time()
    notes = []
    log = notes.append

    yield {"type": "step", "text": f"Fetching DefiLlama data for {entity['name']}"}
    d = sources.defillama(entity, log)

    if not entity.get("gecko_id") and d.get("gecko_id"):
        entity = {**entity, "gecko_id": d["gecko_id"]}
    yield {"type": "step", "text": "Fetching token data (CoinGecko, DefiLlama prices)"}
    d.update(sources.token(entity, log, keys.get("coingecko")))

    if keys.get("rootdata"):
        yield {"type": "step", "text": "Checking RootData (active flag, total raised)"}
        d.update(sources.rootdata(entity, log, keys["rootdata"]))

    handle = keys.get("x_handle") or entity.get("twitter") or d.get("twitter")
    handle = (handle or "").lstrip("@") or None
    events, activity, x_budget, posts, cls_usage = [], {}, None, [], None

    for h in d.get("hacks") or []:
        events.append({"type": "exploit", "date": h["date"], "quote": f"{h.get('technique') or 'Exploit'}"
                       + (f", ${h['amount']:,.0f} lost" if h.get("amount") else ""),
                       "confidence": "high", "source": d.get("tvl_source"), "author": "DefiLlama hacks",
                       "official": False, "security": True, "via": "DefiLlama"})

    for m in d.get("hallmarks") or []:
        events.append({"type": "official_sunset", "date": m["date"], "quote": m["text"], "confidence": "medium",
                       "source": d.get("tvl_source"), "author": "DefiLlama note", "official": False, "security": False,
                       "via": "DefiLlama"})

    if keys.get("twitterapi"):
        yield {"type": "step", "text": f"Searching X{' for @' + handle if handle else ' by name'}"}
        tweets, activity, x_budget = xnews.fetch(entity, handle, keys["twitterapi"], log)
        activity["checked"] = True
        posts = xnews.prefilter(tweets, entity, handle)
        for p in posts:
            p["date"] = xnews.iso(p["ts"])
        yield {"type": "step", "text": f"X: {len(tweets)} posts fetched, {len(posts)} passed the filter"}
    else:
        log("X news and activity skipped (TWITTERAPI_IO_KEY not set)")

    if posts:
        if not keys.get("anthropic"):
            log("Posts were found but not classified (ANTHROPIC_API_KEY not set)")
        else:
            yield {"type": "step", "text": f"Classifying {len(posts)} posts with Claude Sonnet 5.5"}
            try:
                found, cls_usage = llm.classify(keys["anthropic"], entity, handle, posts)
                events.extend(found)
                if cls_usage.get("quotes_rejected"):
                    log(f"{cls_usage['quotes_rejected']} event(s) dropped: quote not found in the post text")
            except llm.LLMError as e:
                log(f"Classification failed: {e}")

    yield {"type": "step", "text": "Computing the score"}
    result = score.compute(entity, d, events, activity)
    acts = score.actions(entity, d, result, events)

    summary, sum_usage = None, None
    if keys.get("anthropic"):
        yield {"type": "step", "text": "Writing the summary"}
        try:
            facts = {"project": entity["name"], "score": f"{result['score']} of a possible {result['max']}", "band": result["band"],
                     "blocks": {k: f"{v} / {result['block_max'][k]}" for k, v in result["blocks"].items()},
                     "drivers": [x["text"] + f" (+{x['points']})" for x in result["drivers"][:8]],
                     "data_found": result["coverage"], "notes": notes}
            summary, sum_usage = llm.summarize(keys["anthropic"], facts)
        except llm.LLMError as e:
            log(f"Summary failed: {e}")

    cost = sum((u or {}).get("cost_usd", 0) for u in (cls_usage, sum_usage))
    # Usage goes to the server log only (not to the page).
    sys.stderr.write(f"usage {entity['name']!r}: X {x_budget.used if x_budget else 0} credits, Claude ${cost:.4f}, {time.time() - t0:.1f}s\n")
    yield {"type": "result", "entity": entity, "result": result, "actions": acts, "summary": summary,
           "events": sorted(events, key=lambda e: e.get("date") or "", reverse=True),
           "activity": {k: v for k, v in activity.items() if k != "checked"},
           "charts": score.charts(entity, d),
           "data": {k: v for k, v in d.items() if k not in ("platforms", "token_contracts", "tvl_series", "fees_monthly",
                                                           "volume_monthly", "price_series")},
           "posts_reviewed": [{"date": p.get("date"), "author": p["author"], "official": p.get("official", False),
                               "text": p["text"][:400], "url": p.get("url"), "verdict": p.get("verdict")} for p in posts],
           "notes": notes, "seconds": round(time.time() - t0, 1)}
