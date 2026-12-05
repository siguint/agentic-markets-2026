"""Local test server for the shutdown-risk agent.

Serves the page in static/ and JSON endpoints. API keys come from environment variables (see ENV_KEYS);
the page never sees them, and they are never written to disk or logged.

    uv run --python 3.12 --with anthropic python server.py
"""
import json
import mimetypes
import os
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from pipeline import premade, resolve, run, uniswap

HOST, PORT = "127.0.0.1", int(os.environ.get("PORT", "8742"))
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
# SITE_DIR=../site serves the main shutdowns site at / and this app's files at /agent/ (the test page stays at /agent/).
SITE = os.path.realpath(os.environ["SITE_DIR"]) if os.environ.get("SITE_DIR") else None
ENTITY_FIELDS = {"id", "kind", "name", "slug", "logo", "category", "chains", "domain", "gecko_id", "twitter", "symbol", "tvl", "dead", "contracts", "llama_kind", "llama_category", "announced"}
ENV_KEYS = {"anthropic": "ANTHROPIC_API_KEY", "twitterapi": "TWITTERAPI_IO_KEY", "rootdata": "ROOTDATA_API_KEY",
            "coingecko": "COINGECKO_DEMO_KEY", "uniswap": "UNISWAP_API_KEY"}


def env_keys():
    return {k: os.environ.get(v, "").strip() for k, v in ENV_KEYS.items()}


def _public(e):
    return {k: e.get(k) for k in ("id", "kind", "name", "logo", "category", "chains", "domain", "symbol", "tvl", "dead", "twitter", "gecko_id", "slug", "contracts", "llama_kind", "llama_category", "announced") if k in e}


class Handler(BaseHTTPRequestHandler):
    server_version = "agent-test"

    def log_message(self, fmt, *args):  # path + status only; bodies (with keys) are never logged
        sys.stderr.write("%s %s\n" % (self.command, fmt % args))

    def _json(self, obj, code=200):
        body = json.dumps(obj, default=str).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def do_GET(self):
        u = urlsplit(self.path)
        if u.path == "/api/config":
            return self._json({k: bool(v) for k, v in env_keys().items()})
        if u.path == "/api/search":
            q = parse_qs(u.query).get("q", [""])[0]
            try:
                return self._json({"items": [_public(e) for e in resolve.search(q, limit=20)]})
            except Exception as e:
                return self._json({"error": f"Could not load the project list ({type(e).__name__})"}, 502)
        root, path = STATIC, u.path.lstrip("/")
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

    def do_POST(self):
        u = urlsplit(self.path)
        try:
            body = self._body()
        except ValueError:
            return self._json({"error": "bad JSON"}, 400)
        if u.path.startswith("/api/uniswap/"):
            code, out = uniswap.call(u.path.rsplit("/", 1)[-1], env_keys()["uniswap"], body.get("payload"))
            return self._json(out, code)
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
        if u.path == "/api/score":
            keys = env_keys()
            keys["x_handle"] = str(body.get("x_handle") or "").strip().lstrip("@")[:15]
            ent = body.get("entity") or {}
            entity = resolve.by_id(ent.get("id")) if str(ent.get("id", "")).startswith(("llama:", "chain:", "report:")) else None
            if not entity:
                entity = {k: ent.get(k) for k in ENTITY_FIELDS}
                if not entity.get("name"):
                    return self._json({"error": "no project given"}, 400)
                entity.setdefault("chains", [])
                entity["chains"] = entity["chains"] or []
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
                rep = premade.report(rep_name)
                ev = {"type": "premade", "entity": _public(entity), "report": rep}
                self.wfile.write((json.dumps(ev, default=str) + "\n").encode())
                return
            if entity.get("kind") == "report":
                entity = dict(entity, kind=entity.get("llama_kind") or "site", category=entity.get("llama_category") or entity.get("category"))
            try:
                for ev in run.run(entity, keys):
                    self.wfile.write((json.dumps(ev, default=str) + "\n").encode())
                    self.wfile.flush()
            except BrokenPipeError:
                pass
            except Exception as e:
                traceback.print_exc()
                self.wfile.write((json.dumps({"type": "error", "text": f"{type(e).__name__}: {e}"}) + "\n").encode())
            return
        self._json({"error": "not found"}, 404)


if __name__ == "__main__":
    print(f"Shutdown-risk agent: http://{HOST}:{PORT}" + (f" (site from {SITE}, test page at /agent/)" if SITE else ""))
    print("Keys set: " + (", ".join(v for k, v in ENV_KEYS.items() if os.environ.get(v)) or "none"))
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
