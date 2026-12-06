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


def env_keys():
    return {k: os.environ.get(v, "").strip() for k, v in ENV_KEYS.items()}


def _public(e):
    return {k: e.get(k) for k in ("id", "kind", "name", "logo", "category", "chains", "domain", "symbol", "tvl", "dead", "twitter", "gecko_id", "slug", "contracts", "llama_kind", "llama_category", "announced") if k in e}


def _entity_from(ent):
    """Resolve the entity sent by the page: known list ids are looked up server-side, anything else is whitelisted."""
    ent = ent or {}
    entity = resolve.by_id(ent.get("id")) if str(ent.get("id", "")).startswith(("llama:", "chain:", "report:")) else None
    if not entity:
        entity = {k: ent.get(k) for k in ENTITY_FIELDS}
        if not entity.get("name"):
            return None
        entity["chains"] = entity.get("chains") or []
    return entity


def _allow(ip, limit=10, window=3600):
    """Tiny in-memory rate limit for subscribe calls (per IP per hour)."""
    now = time.time()
    with _rate_lock:
        hits = [t for t in _rate.get(ip, []) if now - t < window]
        if len(hits) >= limit:
            _rate[ip] = hits
            return False
        _rate[ip] = hits + [now]
    return True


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

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        raw = self.rfile.read(n)
        if "application/json" in (self.headers.get("Content-Type") or ""):
            return json.loads(raw or b"{}")
        return {k: v[0] for k, v in parse_qs(raw.decode(errors="replace")).items()}

    def _home(self):
        return "/" if SITE else "/"

    # ---- GET ------------------------------------------------------------------
    def do_GET(self):
        u = urlsplit(self.path)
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
                                                     f"<form method=\"post\" action=\"/api/unsubscribe?token={html.escape(token)}\"><button>Unsubscribe</button></form>")
        root, path = STATIC, u.path.lstrip("/")
        if not SITE and path.startswith("logos/"):  # project icons live with the site data
            root = os.path.join(os.path.dirname(premade.APP), "site")
        if SITE:
            if path == "agent" or path.startswith("agent/"):
                path = path[len("agent"):].lstrip("/")
            else:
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
        u = urlsplit(self.path)
        try:
            body = self._body()
        except ValueError:
            return self._json({"error": "bad JSON"}, 400)
        if u.path in swapcard.PATHS:  # project pages' swap card (site/page.html)
            site = SITE or os.path.join(os.path.dirname(premade.APP), "site")
            code, out = swapcard.handle(u.path, body, env_keys()["uniswap"], os.path.realpath(site))
            return self._json(out, code)
        if u.path.startswith("/api/uniswap/"):
            code, out = uniswap.call(u.path.rsplit("/", 1)[-1], env_keys()["uniswap"], body.get("payload"))
            return self._json(out, code)
        if u.path == "/api/unsubscribe":  # the form above, and one-click List-Unsubscribe-Post from mail apps
            db.unsubscribe(parse_qs(u.query).get("token", [""])[0])
            return self._page("Unsubscribed", f"<p>You won't get these alerts any more.</p><p><a href=\"{self._home()}\">Back to the tracker</a></p>")
        if u.path == "/api/identify":
            try:
                r = resolve.identify(body.get("text", ""))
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
        if not _allow(self.client_address[0]):
            return self._json({"error": "Too many requests, try again later"}, 429)
        channel = body.get("channel")
        if channel == "telegram":
            if not notify.telegram_enabled():
                return self._json({"error": "Telegram alerts aren't set up on this server"}, 503)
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
        keys["x_handle"] = str(body.get("x_handle") or "").strip().lstrip("@")[:15]
        entity = _entity_from(body.get("entity"))
        if not entity:
            return self._json({"error": "no project given"}, 400)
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
        # A recent saved report is shown instead of paying for X and Claude again (unless a fresh check is asked for).
        if not body.get("fresh") and not keys["x_handle"]:
            cached = db.cached_report(entity, CACHE_HOURS)
            if cached:
                self.wfile.write((json.dumps(cached, default=str) + "\n").encode())
                return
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
