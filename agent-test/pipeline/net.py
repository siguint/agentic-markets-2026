"""Small HTTP helpers (stdlib only) with an on-disk cache for public data."""
import hashlib
import ipaddress
import json
import os
import socket
import time
import urllib.parse
import urllib.request

CACHE_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".cache")
UA = "shutdown-scanner-test/0.1"


class FetchError(Exception):
    pass


def _cache_path(key):
    os.makedirs(CACHE_DIR, exist_ok=True)
    return os.path.join(CACHE_DIR, hashlib.sha1(key.encode()).hexdigest() + ".json")


def get_json(url, headers=None, ttl=0, timeout=30):
    """GET a JSON document. ttl > 0 caches public responses on disk (never use for keyed calls)."""
    if ttl:
        p = _cache_path(url)
        if os.path.exists(p) and time.time() - os.path.getmtime(p) < ttl:
            with open(p) as f:
                return json.load(f)
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise FetchError(f"{e.code} from {urllib.parse.urlsplit(url).netloc}") from None
    except Exception as e:  # network, timeout, bad JSON
        raise FetchError(f"{type(e).__name__} from {urllib.parse.urlsplit(url).netloc}") from None
    if ttl:
        with open(_cache_path(url), "w") as f:
            json.dump(data, f)
    return data


def post_json(url, body, headers=None, timeout=30):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"User-Agent": UA, "Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise FetchError(f"{e.code} from {urllib.parse.urlsplit(url).netloc}") from None
    except Exception as e:
        raise FetchError(f"{type(e).__name__} from {urllib.parse.urlsplit(url).netloc}") from None


def _public_host(host):
    """Refuse localhost and private ranges when fetching a user-supplied website."""
    try:
        for info in socket.getaddrinfo(host, None):
            ip = ipaddress.ip_address(info[4][0])
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
                return False
        return True
    except Exception:
        return False


def get_page(url, timeout=15, max_bytes=600_000):
    """Fetch a user-supplied web page as text (untrusted content: only parsed with regexes)."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname or not _public_host(parts.hostname):
        raise FetchError("not a public http(s) URL")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; shutdown-scanner-test)"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            final = r.geturl()
            raw = r.read(max_bytes)
            charset = r.headers.get_content_charset() or "utf-8"
    except Exception as e:
        raise FetchError(f"could not load {parts.hostname} ({type(e).__name__})") from None
    return final, raw.decode(charset, errors="replace")
