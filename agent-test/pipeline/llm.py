"""Claude Sonnet 5.5 calls: classify candidate posts into events, and write a short summary."""
import json
import os
import re

import anthropic

MODEL = "claude-sonnet-5-5"
# Token limits per request (one project check makes at most two calls: classify + summary).
MAX_INPUT_TOKENS = int(os.environ.get("LLM_MAX_INPUT_TOKENS", "10000"))      # per call, system + user text
CLASSIFY_MAX_TOKENS = int(os.environ.get("LLM_CLASSIFY_MAX_TOKENS", "2500"))  # output cap for classify
SUMMARY_MAX_TOKENS = int(os.environ.get("LLM_SUMMARY_MAX_TOKENS", "600"))     # output cap for the summary
POST_CHARS = 800                                                              # each post is cut to this length


def _est_tokens(*parts):
    """Conservative token estimate (about 3.5 characters per token; errs high so the cap holds)."""
    return int(sum(len(p) for p in parts) / 3.5) + 1
PRICE_IN, PRICE_OUT = 2.00, 10.00  # USD per million tokens (Sonnet 5.5)
EVENT_TYPES = ["official_sunset", "wind_down_vote", "exchange_delisting", "exploit", "team_layoffs_or_exit",
               "token_launch_cancelled", "parent_pulls_back", "pivot", "relaunch_or_denial", "not_relevant"]

CLASSIFY_SYSTEM = """You review social posts about one crypto project and extract events that bear on whether the project is shutting down.

Rules:
- Judge only from the post text given. Never use outside knowledge, and never guess dates or amounts.
- about_project is true only if the post is clearly about THIS project (match its name, handle and website), not a project with a similar name.
- quote must be copied exactly, character for character, from that post's text: the shortest span that shows the event.
- official_sunset means the project announces it is shutting down, sunsetting, or winding down the protocol or a product. This includes a post saying holders or the DAO APPROVED a wind-down, that pools or the app are now withdraw-only, or that a shutdown date or withdrawal deadline is set. A third party reporting it is still official_sunset only if it quotes the project; set confidence to medium in that case.
- wind_down_vote is a wind-down or dissolution PROPOSAL or vote that has not passed yet.
- relaunch_or_denial covers the team denying shutdown rumours or announcing a relaunch.
- Use not_relevant for posts that mention the words but describe no event for this project.
- event_date is the date the post was made (given), unless the text states a different event date.
Return one item per post id you were given."""

CLASSIFY_SCHEMA = {
    "type": "object",
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "post_id": {"type": "string"},
                    "about_project": {"type": "boolean"},
                    "event_type": {"type": "string", "enum": EVENT_TYPES},
                    "quote": {"type": "string"},
                    "event_date": {"type": "string"},
                    "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
                },
                "required": ["post_id", "about_project", "event_type", "quote", "event_date", "confidence"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["items"],
    "additionalProperties": False,
}

SUMMARY_SYSTEM = """You write a short, plain-language risk summary for a crypto project from the facts given.
Use only the facts provided, quote numbers exactly as given, and do not give investment advice.
Three sentences at most: the score and band, the two or three biggest drivers, and what data was missing."""


class LLMError(Exception):
    pass


def _client(api_key):
    return anthropic.Anthropic(api_key=api_key, max_retries=2, timeout=90.0)


def _api_message(e):
    """The API's own error text (no request data, never the key)."""
    body = getattr(e, "body", None)
    msg = (body.get("error") or {}).get("message") if isinstance(body, dict) else None
    return (msg or getattr(e, "message", "") or "").strip()[:300]


def _call(api_key, system, user, schema=None, max_tokens=CLASSIFY_MAX_TOKENS):
    if _est_tokens(system, user) > MAX_INPUT_TOKENS:
        raise LLMError("Input is too long for one check")
    output_config = {"effort": "low"}
    if schema:
        output_config["format"] = {"type": "json_schema", "schema": schema}
    base = dict(model=MODEL, max_tokens=max_tokens, system=system,
                messages=[{"role": "user", "content": user}], output_config=output_config)
    client = _client(api_key)
    try:
        try:
            # Server-side refusal fallback (Sonnet 5.5 → Sonnet 5 for declined categories).
            resp = client.beta.messages.create(**base, betas=["server-side-fallback-2026-07-01"], fallbacks="default")
        except anthropic.BadRequestError:
            # Some accounts don't have the fallback beta: retry once as a plain request.
            resp = client.messages.create(**base)
    except anthropic.AuthenticationError:
        raise LLMError("Anthropic API key was rejected") from None
    except anthropic.RateLimitError:
        raise LLMError("Anthropic rate limit hit; try again in a minute") from None
    except anthropic.APIStatusError as e:
        raise LLMError(f"Anthropic API error {e.status_code}: {_api_message(e)}") from None
    except anthropic.APIConnectionError:
        raise LLMError("Could not reach the Anthropic API") from None
    if resp.stop_reason == "refusal":
        raise LLMError("The model declined this request")
    text = "".join(b.text for b in resp.content if getattr(b, "type", None) == "text")
    u = resp.usage
    usage = {"input_tokens": u.input_tokens, "output_tokens": u.output_tokens,
             "cost_usd": round(u.input_tokens / 1e6 * PRICE_IN + u.output_tokens / 1e6 * PRICE_OUT, 5),
             "model": resp.model}
    return text, usage


_PUNCT = str.maketrans({"‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-",
                        "…": "...", " ": " ", "‑": "-"})


def _squash(s):
    return re.sub(r"\s+", " ", (s or "").translate(_PUNCT)).strip().lower()


def _quote_found(quote, text):
    """Exact match after normalising quotes, dashes and spaces; else 90% of the quote's words in order-insensitive overlap."""
    q, t = _squash(quote), _squash(text)
    if q and q in t:
        return True
    qw = re.findall(r"\w+", q)
    tw = set(re.findall(r"\w+", t))
    return len(qw) >= 4 and sum(w in tw for w in qw) / len(qw) >= 0.9


def classify(api_key, entity, handle, posts):
    """Classify candidate posts. Keeps only events whose quote really appears in the post text."""
    if not posts:
        return [], None
    lines = [f"Project: {entity['name']}", f"X handle: @{handle}" if handle else "X handle: unknown",
             f"Website: {entity.get('domain') or 'unknown'}", "", "Posts:"]
    used = _est_tokens(CLASSIFY_SYSTEM, json.dumps(CLASSIFY_SCHEMA), *lines)
    kept = 0
    for i, p in enumerate(posts):  # posts come ranked; stop before the input cap instead of failing
        line = json.dumps({"post_id": f"P{i}", "author": "@" + p["author"], "official_account": p.get("official", False),
                           "date": p.get("date"), "text": p["text"][:POST_CHARS]}, ensure_ascii=False)
        if used + _est_tokens(line) > MAX_INPUT_TOKENS - 200:
            break
        lines.append(line)
        used += _est_tokens(line)
        kept += 1
    posts = posts[:kept]
    if not posts:
        return [], None
    text, usage = _call(api_key, CLASSIFY_SYSTEM, "\n".join(lines), schema=CLASSIFY_SCHEMA)
    try:
        items = json.loads(text)["items"]
    except (ValueError, KeyError):
        raise LLMError("Model returned malformed JSON")
    events, rejected = [], 0
    for it in items:
        m = re.fullmatch(r"P(\d+)", it.get("post_id", ""))
        if not m or int(m.group(1)) >= len(posts):
            continue
        p = posts[int(m.group(1))]
        p["verdict"] = {"type": it["event_type"], "about_project": it["about_project"], "confidence": it["confidence"]}
        if not it["about_project"] or it["event_type"] == "not_relevant":
            continue
        if not it["quote"] or not _quote_found(it["quote"], p["text"]):
            rejected += 1
            p["verdict"]["dropped"] = "quote not found in post"
            continue
        events.append({"type": it["event_type"], "date": it["event_date"] or p.get("date"), "quote": it["quote"],
                       "confidence": it["confidence"], "source": p.get("url"), "author": p["author"],
                       "official": p.get("official", False), "security": p.get("security", False), "via": "X"})
    usage["quotes_rejected"] = rejected
    return events, usage


def summarize(api_key, facts):
    text, usage = _call(api_key, SUMMARY_SYSTEM, json.dumps(facts, ensure_ascii=False, default=str)[:20000], max_tokens=SUMMARY_MAX_TOKENS)
    return text.strip(), usage
