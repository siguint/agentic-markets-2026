"""Local server for the shutdown-risk agent.

Serves the page in static/ and JSON endpoints. API keys come from environment variables (see ENV_KEYS and
pipeline/notify.py); the page never sees them, and they are never written to disk or logged.
Reports, alert subscriptions and sent alerts are kept in SQLite (pipeline/db.py).

    uv run --python 3.12 --with anthropic python server.py
"""
import html
import json
import mimetypes
import os
import re
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from pipeline import db, notify, premade, resolve, run, swapcard, uniswap, watcher

HOST, PORT = os.environ.get("HOST", "127.0.0.1"), int(os.environ.get("PORT", "8742"))
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
# SITE_DIR=../site serves the main shutdowns site at / and this app's files at /agent/ (the test page stays at /agent/).
SITE = os.path.realpath(os.environ["SITE_DIR"]) if os.environ.get("SITE_DIR") else None
CACHE_HOURS = float(os.environ.get("REPORT_CACHE_HOURS", "24"))
ENTITY_FIELDS = {"id", "kind", "name", "slug", "logo", "category", "chains", "domain", "gecko_id", "twitter", "symbol", "tvl", "dead", "contracts", "llama_kind", "llama_category", "announced"}
ENV_KEYS = {"anthropic": "ANTHROPIC_API_KEY", "twitterapi": "TWITTERAPI_IO_KEY", "rootdata": "ROOTDATA_API_KEY",
            "coingecko": "COINGECKO_DEMO_KEY", "uniswap": "UNISWAP_API_KEY"}
EMAIL_RE = re.compile(r"^[^@\s<>\"']{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$")
_rate, _rate_lock = {}, threading.Lock()

# Spend protection. Only full checks cost money (X posts + Claude); saved and pre-made reports are free.
MAX_BODY = 16_000                                                     # bytes per request
PAID_PER_IP_HOUR = int(os.environ.get("PAID_PER_IP_HOUR", "6"))       # full checks per visitor per hour
PAID_PER_IP_DAY = int(os.environ.get("PAID_PER_IP_DAY", "20"))        # ... and per day
PAID_PER_DAY = int(os.environ.get("PAID_PER_DAY", "300"))             # full checks for the whole site per day
FRESH_MIN_MINUTES = float(os.environ.get("FRESH_MIN_MINUTES", "30"))  # a refresh inside this window reuses the saved report
TRUST_PROXY = os.environ.get("TRUST_PROXY") == "1"                    # read the visitor IP from X-Forwarded-For

NAME_RE = re.compile(r"^[\w][\w .&'+()\-/:!]{0,59}$", re.UNICODE)
HANDLE_RE = re.compile(r"^[A-Za-z0-9_]{1,15}$")
DOMAIN_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{1,99}$")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,99}$")
SHORT_RE = re.compile(r"^[\w .&'+()\-/:]{1,60}$", re.UNICODE)
ADDR_RE = re.compile(r"^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$")


def env_keys():
    return {k: os.environ.get(v, "").strip() for k, v in ENV_KEYS.items()}


def _public(e):
    return {k: e.get(k) for k in ("id", "kind", "name", "logo", "category", "chains", "domain", "symbol", "tvl", "dead", "twitter", "gecko_id", "slug", "contracts", "llama_kind", "llama_category", "announced") if k in e}


def _str(v, rx):
    return v.strip() if isinstance(v, str) and rx.match(v.strip()) else None


def _clean_entity(ent):
    """An entity the page built itself (a project found only through its website). Every field is checked by type,
    length and pattern, so a long prompt pasted in place of a name never reaches X or Claude."""
    name = _str(ent.get("name"), NAME_RE)
    if not name:
        return None
    out = {"name": name, "kind": ent.get("kind") if ent.get("kind") in ("site", "token") else "site"}
    if isinstance(ent.get("id"), str) and re.match(r"^(gecko|site):[\w.:-]{1,100}$", ent["id"]):
        out["id"] = ent["id"]
    for k, rx in (("twitter", HANDLE_RE), ("domain", DOMAIN_RE), ("gecko_id", SLUG_RE), ("slug", SLUG_RE),
                  ("category", SHORT_RE), ("llama_category", SHORT_RE), ("symbol", HANDLE_RE)):
        v = _str(ent.get(k), rx)
        if v:
            out[k] = v
    if isinstance(ent.get("twitter"), str) and not out.get("twitter"):
        v = _str(ent["twitter"].lstrip("@"), HANDLE_RE)
        if v:
            out["twitter"] = v
    out["chains"] = [c for c in (ent.get("chains") or [])[:20] if _str(c, SHORT_RE)] if isinstance(ent.get("chains"), list) else []
    if isinstance(ent.get("contracts"), list):
        out["contracts"] = [c for c in ent["contracts"][:10] if isinstance(c, dict) and _str(c.get("address"), ADDR_RE)
                            and _str(c.get("chain") or "", SHORT_RE)]
        out["contracts"] = [{"address": c["address"].strip(), "chain": c["chain"].strip()} for c in out["contracts"]]
    logo = ent.get("logo")
    if isinstance(logo, str) and len(logo) <= 300 and re.match(r"^(/logos/[\w.-]+|https://[^\s\"'<>]+)$", logo):
        out["logo"] = logo
    if isinstance(ent.get("tvl"), (int, float)) and not isinstance(ent.get("tvl"), bool):
        out["tvl"] = ent["tvl"]
    if isinstance(ent.get("dead"), bool):
        out["dead"] = ent["dead"]
    return out


def _entity_from(ent):
    """Resolve the entity sent by the page: known list ids are looked up server-side, anything else is cleaned."""
    if not isinstance(ent, dict):
        return None
    entity = resolve.by_id(ent.get("id")) if str(ent.get("id", "")).startswith(("llama:", "chain:", "report:")) else None
    return entity or _clean_entity(ent)


def _allow(key, limit=10, window=3600):
    """Tiny in-memory sliding-window limit. key is e.g. "sub:<ip>" or "paid-day:<ip>"."""
    now = time.time()
    with _rate_lock:
        hits = [t for t in _rate.get(key, []) if now - t < window]
        if len(hits) >= limit:
            _rate[key] = hits
            return False
        _rate[key] = hits + [now]
    return True


def _retry_in(key, limit, window):
    """Seconds until the oldest hit in this window expires (when one more call will be allowed)."""
    now = time.time()
    with _rate_lock:
        hits = sorted(t for t in _rate.get(key, []) if now - t < window)
    return int(window - (now - hits[-limit])) + 1 if len(hits) >= limit else 0


def _limit(title, text, retry_in=0):
    """A usage-limit notice the page shows as its own card, so a limit never looks like a broken check."""
    return {"type": "limit", "title": title, "text": text, "retry_in": retry_in}


PAID_WHY = "A full check reads the project's X posts and runs Claude, which costs us money per check."
STILL_WORKS = "Reports checked in the last day and all shutdown pages still work."


def _peek(key, limit, window):
    """True if one more hit would still be allowed (does not record a hit)."""
    now = time.time()
    with _rate_lock:
        return len([t for t in _rate.get(key, []) if now - t < window]) < limit


PAGE = """<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title><style>body{{margin:0;background:#f4f5f7;font-family:Inter,-apple-system,Segoe UI,Arial,sans-serif;color:#16181d}}
main{{max-width:460px;margin:12vh auto;background:#fff;border:1px solid #e7e9ed;border-radius:12px;padding:28px}}
h1{{font-size:20px;margin:0 0 10px}}p{{line-height:1.6;color:#646a73;margin:0 0 16px}}a{{color:inherit}}
button{{font:inherit;background:#16181d;color:#fff;border:0;border-radius:999px;padding:9px 18px;cursor:pointer}}</style></head>
<body><main><h1>{title}</h1>{body}</main></body></html>"""


class Handler(BaseHTTPRequestHandler):
    server_version = "agent-test"

    def log_message(self, fmt, *args):  # path + status only; bodies (with keys or emails) are never logged
        sys.stderr.write("%s %s\n" % (self.command, (fmt % args).split("?")[0]))

    def _json(self, obj, code=200):
        body = json.dumps(obj, default=str).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _page(self, title, body_html, code=200):
        data = PAGE.format(title=html.escape(title), body=body_html).encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _url(self):
        # The site proxies the agent under /agent/ (vercel.json), so /agent/api/x is the same as /api/x.
        u = urlsplit(self.path)
        return u._replace(path=u.path[len("/agent"):]) if u.path.startswith("/agent/api/") else u

    def _ip(self):
        if TRUST_PROXY:
            fwd = (self.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
            if fwd:
                return fwd[:64]
        return self.client_address[0]

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        if n > MAX_BODY:
            raise ValueError("request too large")
        raw = self.rfile.read(n)
        if "application/json" in (self.headers.get("Content-Type") or ""):
            return json.loads(raw or b"{}")
        return {k: v[0] for k, v in parse_qs(raw.decode(errors="replace")).items()}

    def _home(self):
        return "/" if SITE else "/"

    # ---- GET ------------------------------------------------------------------
    def do_GET(self):
        u = self._url()
        qs = parse_qs(u.query)
        if u.path == "/api/config":
            cfg = {k: bool(v) for k, v in env_keys().items()}
            cfg.update(telegram=notify.telegram_enabled(), email=notify.email_enabled())
            cfg["uniswapApi"] = cfg["uniswap"]  # the site's swap card reads this name (same as site/server.mjs)
            return self._json(cfg)
        if u.path == "/api/search":
            q = qs.get("q", [""])[0]
            try:
                return self._json({"items": [_public(e) for e in resolve.search(q, limit=20)]})
            except Exception as e:
                return self._json({"error": f"Could not load the project list ({type(e).__name__})"}, 502)
        if u.path == "/api/recent":
            return self._json({"items": db.recent_reports(10)})
        if u.path == "/api/confirm":
            sub = db.by_token(qs.get("token", [""])[0])
            if not sub or sub["channel"] != "email":
                return self._page("Link expired", "<p>This confirmation link isn't valid any more. Subscribe again from the report.</p>", 404)
            db.confirm(sub["token"])
            name = json.loads(sub["entity"]).get("name", "this project")
            return self._page("Alerts confirmed", f"<p>You'll get an email if <b>{html.escape(name)}</b> announces a shutdown. "
                                                  f"Every email has an unsubscribe link.</p><p><a href=\"{self._home()}\">Back to the tracker</a></p>")
        if u.path == "/api/unsubscribe":
            token = qs.get("token", [""])[0]
            sub = db.by_token(token)
            if not sub:
                return self._page("Unsubscribed", "<p>You're not subscribed to these alerts.</p>")
            name = json.loads(sub["entity"]).get("name", "this project")
            # A button, not an automatic unsubscribe: mail scanners open links and would unsubscribe people by accident.
            return self._page("Stop these alerts?", f"<p>You'll stop getting alerts about <b>{html.escape(name)}</b>.</p>"
                                                     f"<form method=\"post\" action=\"/agent/api/unsubscribe?token={html.escape(token)}\"><button>Unsubscribe</button></form>")
        root, path = STATIC, u.path.lstrip("/")
        if not SITE and path.startswith("logos/"):  # project icons live with the site data
            root = os.path.join(os.path.dirname(premade.APP), "site")
        if path == "agent" or path.startswith("agent/"):  # this app's files, also when the site is hosted elsewhere
            path = path[len("agent"):].lstrip("/")
        elif SITE:
            root = SITE
        path = path or "index.html"
        full = os.path.realpath(os.path.join(root, path))
        if not full.startswith(os.path.realpath(root) + os.sep) or not os.path.isfile(full):
            self.send_error(404)
            return
        with open(full, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(full)[0] or "application/octet-stream")
        self.send_header("Cache-Control", "no-cache")  # always revalidate, so edits show up on reload
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    # ---- POST -----------------------------------------------------------------
    def do_POST(self):
        u = self._url()
        try:
            body = self._body()
        except ValueError as e:
            too_big = str(e) == "request too large"
            return self._json({"error": "Request too large" if too_big else "bad JSON"}, 413 if too_big else 400)
        if u.path in swapcard.PATHS:  # project pages' swap card (site/page.html)
            if not _allow("uni:" + self._ip(), 120):
                return self._json({"error": "Too many swap requests from your connection (limit 120 per hour). Try again in a few minutes."}, 429)
            site = SITE or os.path.join(os.path.dirname(premade.APP), "site")
            code, out = swapcard.handle(u.path, body, env_keys()["uniswap"], os.path.realpath(site))
            return self._json(out, code)
        if u.path.startswith("/api/uniswap/"):
            if not _allow("uni:" + self._ip(), 120):
                return self._json({"detail": "Too many swap requests from your connection (limit 120 per hour). Try again in a few minutes."}, 429)
            code, out = uniswap.call(u.path.rsplit("/", 1)[-1], env_keys()["uniswap"], body.get("payload"))
            return self._json(out, code)
        if u.path == "/api/unsubscribe":  # the form above, and one-click List-Unsubscribe-Post from mail apps
            db.unsubscribe(parse_qs(u.query).get("token", [""])[0])
            return self._page("Unsubscribed", f"<p>You won't get these alerts any more.</p><p><a href=\"{self._home()}\">Back to the tracker</a></p>")
        if u.path == "/api/identify":
            text = str(body.get("text") or "").strip()
            # Longest name on DefiLlama is 57 characters; a website address may be a bit longer.
            if len(text) > (100 if ("." in text and " " not in text) else 60):
                return self._json({"status": "blocked", **_limit("That's too long for a project name",
                                   "Enter a project name (up to 60 characters) or its website. Longer text isn't sent to the agent.")})
            if not _allow("id:" + self._ip(), 60):
                return self._json({"status": "blocked", **_limit("Too many lookups for now",
                                   "Each visitor can look up 60 projects per hour.", _retry_in("id:" + self._ip(), 60, 3600))})
            try:
                r = resolve.identify(text)
            except Exception as e:
                return self._json({"status": "not_found", "message": f"Lookup failed ({type(e).__name__})"}, 200)
            for k in ("entity", "fallback"):
                if r.get(k):
                    r[k] = _public(r[k])
            if r.get("options"):
                r["options"] = [_public(o) for o in r["options"]]
            return self._json(r)
        if u.path == "/api/subscribe":
            return self._subscribe(body)
        if u.path == "/api/score":
            return self._score(body)
        self._json({"error": "not found"}, 404)

    def _subscribe(self, body):
        entity = _entity_from(body.get("entity"))
        if not entity:
            return self._json({"error": "No project given"}, 400)
        if not _allow("sub:" + self._ip()):
            return self._json({"error": "Too many alert sign-ups from your connection. Try again in an hour."}, 429)
        channel = body.get("channel")
        if channel == "telegram":
            if not notify.telegram_enabled():
                return self._json({"error": "Telegram alerts aren't set up on this server"}, 503)
            block = db.alert_block(entity, "telegram")
            if block:
                return self._json({"error": block}, 429)
            sub = db.add_subscription(entity, "telegram")
            link = notify.telegram_link(sub["token"])
            if not link:
                return self._json({"error": "The Telegram bot isn't reachable right now"}, 503)
            return self._json({"status": "open", "link": link})
        if channel == "email":
            if not notify.email_enabled():
                return self._json({"error": "Email alerts aren't set up on this server"}, 503)
            email = str(body.get("email") or "").strip().lower()
            if not EMAIL_RE.match(email):
                return self._json({"error": "Enter a valid email address"}, 400)
            block = db.alert_block(entity, "email", email)
            if block:
                return self._json({"error": block}, 429)
            sub = db.add_subscription(entity, "email", email)
            if sub["confirmed"]:
                return self._json({"status": "already"})
            try:
                notify.send_confirmation(sub)
            except Exception as e:
                sys.stderr.write(f"confirmation email failed: {e}\n")
                return self._json({"error": "We couldn't send the confirmation email. Try again later"}, 502)
            return self._json({"status": "sent"})
        return self._json({"error": "Unknown channel"}, 400)

    def _score(self, body):
        keys = env_keys()
        keys["x_handle"] = _str(str(body.get("x_handle") or "").lstrip("@"), HANDLE_RE) or ""
        entity = _entity_from(body.get("entity"))
        if not entity:
            return self._json({"error": "That isn't a project name", "limit": _limit("That isn't a project name",
                              "Enter a project name (up to 60 characters) or its website. Longer text isn't sent to the agent.")}, 400)
        db.record_view(entity)
        # Projects in the repo's shutdown list get the pre-made report unless a live check is asked for.
        rep_name = entity["name"] if entity.get("kind") == "report" else None
        if not rep_name:
            hit = premade.lookup(entity["name"])
            rep_name = hit["shutdown"]["project"] if hit else None
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if rep_name and not body.get("live"):
            ev = {"type": "premade", "entity": _public(entity), "report": premade.report(rep_name)}
            self.wfile.write((json.dumps(ev, default=str) + "\n").encode())
            return
        if entity.get("kind") == "report":
            entity = dict(entity, kind=entity.get("llama_kind") or "site", category=entity.get("llama_category") or entity.get("category"))
        # A recent saved report is shown instead of paying for X and Claude again. A refresh only re-runs
        # once the saved report is older than FRESH_MIN_MINUTES, so the button can't be used to burn credits.
        cached = db.cached_report(entity, CACHE_HOURS)
        too_soon = cached and time.time() - cached["cached_at"] < FRESH_MIN_MINUTES * 60
        if cached and (too_soon or (not body.get("fresh") and not keys["x_handle"])):
            self.wfile.write((json.dumps(cached, default=str) + "\n").encode())
            return
        ip = self._ip()
        notice = None
        if not _peek("paid:" + ip, PAID_PER_IP_HOUR, 3600):
            notice = _limit(f"You've used your {PAID_PER_IP_HOUR} full check{'s' if PAID_PER_IP_HOUR != 1 else ''} for this hour",
                            f"{PAID_WHY} Each visitor gets {PAID_PER_IP_HOUR} per hour and {PAID_PER_IP_DAY} per day. {STILL_WORKS}",
                            _retry_in("paid:" + ip, PAID_PER_IP_HOUR, 3600))
        elif not _peek("paid-day:" + ip, PAID_PER_IP_DAY, 86400):
            notice = _limit(f"You've used your {PAID_PER_IP_DAY} full check{'s' if PAID_PER_IP_DAY != 1 else ''} for today",
                            f"{PAID_WHY} Each visitor gets {PAID_PER_IP_DAY} per day. {STILL_WORKS}",
                            _retry_in("paid-day:" + ip, PAID_PER_IP_DAY, 86400))
        elif not _allow("paid-all", PAID_PER_DAY, 86400):
            notice = _limit("Full checks are paused for today",
                            f"{PAID_WHY} The whole site runs up to {PAID_PER_DAY} a day, and today's are used up. {STILL_WORKS}",
                            _retry_in("paid-all", PAID_PER_DAY, 86400))
        if notice:
            self.wfile.write((json.dumps(notice) + "\n").encode())
            return
        _allow("paid:" + ip, PAID_PER_IP_HOUR, 3600)
        _allow("paid-day:" + ip, PAID_PER_IP_DAY, 86400)
        try:
            for ev in run.run(entity, keys):
                if ev.get("type") == "result":
                    try:
                        db.save_report(entity, ev)
                    except Exception as e:
                        sys.stderr.write(f"saving report failed: {e}\n")
                self.wfile.write((json.dumps(ev, default=str) + "\n").encode())
                self.wfile.flush()
        except BrokenPipeError:
            pass
        except Exception as e:
            traceback.print_exc()
            self.wfile.write((json.dumps({"type": "error", "text": f"{type(e).__name__}: {e}"}) + "\n").encode())


if __name__ == "__main__":
    db.conn()
    print(f"Shutdown-risk agent: http://{HOST}:{PORT}" + (f" (site from {SITE}, test page at /agent/)" if SITE else ""))
    print("Keys set: " + (", ".join(v for k, v in ENV_KEYS.items() if os.environ.get(v)) or "none"))
    print(f"Database: {db.PATH}. Alerts: telegram {'on' if notify.telegram_enabled() else 'off'}, email {'on' if notify.email_enabled() else 'off'}")
    notify.start_bot()
    watcher.start()
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
