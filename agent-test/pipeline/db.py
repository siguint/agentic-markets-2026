"""SQLite store: saved reports (also a cache), alert subscriptions, sent alerts, watcher state and views.

One file, standard library only. Path: $DB_PATH, default agent-test/data/agent.db.
Personal data kept: an email address or a Telegram chat id per subscription, nothing else.
"""
import json
import os
import secrets
import sqlite3
import threading
import time

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PATH = os.environ.get("DB_PATH") or os.path.join(APP, "data", "agent.db")
# Alert limits. Every watched project costs a daily X + Claude check, so both are capped.
ALERTS_PER_SUBSCRIBER = int(os.environ.get("ALERTS_PER_SUBSCRIBER", "20"))  # projects one chat or email can follow
WATCH_MAX = int(os.environ.get("WATCH_MAX", "200"))                         # projects the watcher checks in total
_lock = threading.Lock()
_conn = None

SCHEMA = """
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY, entity_key TEXT NOT NULL, name TEXT NOT NULL, created_at REAL NOT NULL,
  score INTEGER, max INTEGER, band TEXT, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reports_entity ON reports(entity_key, created_at DESC);

CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY, entity_key TEXT NOT NULL, entity TEXT NOT NULL, channel TEXT NOT NULL CHECK (channel IN ('email', 'telegram')),
  address TEXT, token TEXT NOT NULL UNIQUE, confirmed INTEGER NOT NULL DEFAULT 0, created_at REAL NOT NULL, confirmed_at REAL
);
CREATE INDEX IF NOT EXISTS subs_entity ON subscriptions(entity_key, confirmed);
CREATE UNIQUE INDEX IF NOT EXISTS subs_unique ON subscriptions(entity_key, channel, address) WHERE address IS NOT NULL;

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY, subscription_id INTEGER NOT NULL, event_key TEXT NOT NULL, sent_at REAL NOT NULL,
  UNIQUE (subscription_id, event_key)
);

CREATE TABLE IF NOT EXISTS watch_state (
  entity_key TEXT PRIMARY KEY, last_checked REAL, last_band TEXT, last_x_checked REAL
);

CREATE TABLE IF NOT EXISTS views (
  entity_key TEXT PRIMARY KEY, name TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, last_at REAL NOT NULL
);
"""


def conn():
    global _conn
    if _conn is None:
        os.makedirs(os.path.dirname(PATH), exist_ok=True)
        _conn = sqlite3.connect(PATH, check_same_thread=False, isolation_level=None)
        _conn.row_factory = sqlite3.Row
        _conn.execute("PRAGMA journal_mode=WAL")
        _conn.executescript(SCHEMA)
        cols = {r[1] for r in _conn.execute("PRAGMA table_info(watch_state)")}
        if "last_x_checked" not in cols:  # databases created before X checks were made daily
            _conn.execute("ALTER TABLE watch_state ADD COLUMN last_x_checked REAL")
    return _conn


def _q(sql, args=(), one=False):
    with _lock:
        cur = conn().execute(sql, args)
        rows = cur.fetchall()
    return (rows[0] if rows else None) if one else rows


def _x(sql, args=()):
    with _lock:
        cur = conn().execute(sql, args)
        return cur.lastrowid, cur.rowcount


def entity_key(e):
    """Stable key for a project: its list id (llama:/chain:/report:/gecko:/site:) or a name fallback."""
    return str(e.get("id") or ("site:" + e["domain"] if e.get("domain") else "name:" + (e.get("name") or "").lower()))


# ---- reports ------------------------------------------------------------------
def save_report(entity, result_event):
    r = result_event.get("result") or {}
    _x("INSERT INTO reports (entity_key, name, created_at, score, max, band, body) VALUES (?,?,?,?,?,?,?)",
       (entity_key(entity), entity.get("name") or "", time.time(), r.get("score"), r.get("max"), r.get("band"),
        json.dumps(result_event, default=str)))


def cached_report(entity, max_age_hours):
    row = _q("SELECT created_at, body FROM reports WHERE entity_key=? ORDER BY created_at DESC LIMIT 1", (entity_key(entity),), one=True)
    if not row or time.time() - row["created_at"] > max_age_hours * 3600:
        return None
    ev = json.loads(row["body"])
    ev["cached_at"] = row["created_at"]
    return ev


def recent_reports(limit=10):
    return [dict(r) for r in _q("SELECT entity_key, name, MAX(created_at) AS created_at, score, max, band FROM reports "
                                "GROUP BY entity_key ORDER BY created_at DESC LIMIT ?", (limit,))]


def record_view(entity):
    _x("INSERT INTO views (entity_key, name, count, last_at) VALUES (?,?,1,?) "
       "ON CONFLICT(entity_key) DO UPDATE SET count=count+1, last_at=excluded.last_at, name=excluded.name",
       (entity_key(entity), entity.get("name") or "", time.time()))


# ---- subscriptions ------------------------------------------------------------
def add_subscription(entity, channel, address=None):
    """Create a pending subscription (or return the existing one for the same address). Returns the row as a dict."""
    key = entity_key(entity)
    if address:
        row = _q("SELECT * FROM subscriptions WHERE entity_key=? AND channel=? AND address=?", (key, channel, address), one=True)
        if row:
            return dict(row)
    token = secrets.token_urlsafe(18)
    sid, _ = _x("INSERT INTO subscriptions (entity_key, entity, channel, address, token, created_at) VALUES (?,?,?,?,?,?)",
                (key, json.dumps(entity, default=str), channel, address, token, time.time()))
    return dict(_q("SELECT * FROM subscriptions WHERE id=?", (sid,), one=True))


def by_token(token):
    row = _q("SELECT * FROM subscriptions WHERE token=?", (token,), one=True)
    return dict(row) if row else None


def confirm(token, address=None):
    """Confirm a pending subscription; for Telegram the chat id becomes the address. Returns the row or None."""
    sub = by_token(token)
    if not sub:
        return None
    if address and not sub["address"]:
        dup = _q("SELECT id FROM subscriptions WHERE entity_key=? AND channel=? AND address=? AND id<>?",
                 (sub["entity_key"], sub["channel"], address, sub["id"]), one=True)
        if dup:  # already subscribed from this chat; drop the new pending row
            _x("DELETE FROM subscriptions WHERE id=?", (sub["id"],))
            return dict(_q("SELECT * FROM subscriptions WHERE id=?", (dup["id"],), one=True))
        _x("UPDATE subscriptions SET address=? WHERE id=?", (address, sub["id"]))
    _x("UPDATE subscriptions SET confirmed=1, confirmed_at=COALESCE(confirmed_at, ?) WHERE id=?", (time.time(), sub["id"]))
    return by_token(token)


def unsubscribe(token):
    _, n = _x("DELETE FROM subscriptions WHERE token=?", (token,))
    return n > 0


def subscriptions_for_chat(chat_id):
    return [dict(r) for r in _q("SELECT * FROM subscriptions WHERE channel='telegram' AND address=? AND confirmed=1 ORDER BY id", (str(chat_id),))]


def delete_chat_subscriptions(chat_id, sub_id=None):
    if sub_id:
        _, n = _x("DELETE FROM subscriptions WHERE channel='telegram' AND address=? AND id=?", (str(chat_id), sub_id))
    else:
        _, n = _x("DELETE FROM subscriptions WHERE channel='telegram' AND address=?", (str(chat_id),))
    return n


def address_count(channel, address):
    """Subscriptions held by one chat or email (pending ones count too, so confirmation mail can't be spammed)."""
    return _q("SELECT COUNT(DISTINCT entity_key) AS n FROM subscriptions WHERE channel=? AND address=?", (channel, str(address)), one=True)["n"]


def has_subscription(entity_key_, channel, address):
    return bool(_q("SELECT 1 FROM subscriptions WHERE entity_key=? AND channel=? AND address=? LIMIT 1",
                   (entity_key_, channel, str(address)), one=True))


def is_watched(entity_key_):
    return bool(_q("SELECT 1 FROM subscriptions WHERE entity_key=? AND confirmed=1 LIMIT 1", (entity_key_,), one=True))


def watched_count():
    return _q("SELECT COUNT(DISTINCT entity_key) AS n FROM subscriptions WHERE confirmed=1", one=True)["n"]


def alert_block(entity, channel, address=None):
    """Why a new subscription can't be added, or None. address is unknown for Telegram until /start."""
    key = entity_key(entity)
    if address and not has_subscription(key, channel, address) and address_count(channel, address) >= ALERTS_PER_SUBSCRIBER:
        return f"You already follow {ALERTS_PER_SUBSCRIBER} projects. Remove one before adding another."
    if not is_watched(key) and watched_count() >= WATCH_MAX:
        return f"Alerts are full: we watch up to {WATCH_MAX} projects to keep costs down. Projects others already follow can still be added."
    return None


def watched_entities():
    """One row per project with at least one confirmed subscription; at most WATCH_MAX, most followed first."""
    rows = _q("SELECT entity_key, MAX(entity) AS entity, MIN(created_at) AS since FROM subscriptions WHERE confirmed=1 "
              "GROUP BY entity_key ORDER BY COUNT(*) DESC, MIN(created_at) ASC LIMIT ?", (WATCH_MAX,))
    return [{"key": r["entity_key"], "entity": json.loads(r["entity"]), "since": r["since"]} for r in rows]


def confirmed_subscriptions(key):
    return [dict(r) for r in _q("SELECT * FROM subscriptions WHERE entity_key=? AND confirmed=1", (key,))]


# ---- alerts and watcher state -------------------------------------------------
def mark_alert(subscription_id, event_key):
    """Returns True the first time this event is recorded for this subscription (so it is sent once)."""
    try:
        _x("INSERT INTO alerts (subscription_id, event_key, sent_at) VALUES (?,?,?)", (subscription_id, event_key, time.time()))
        return True
    except sqlite3.IntegrityError:
        return False


def unmark_alert(subscription_id, event_key):
    _x("DELETE FROM alerts WHERE subscription_id=? AND event_key=?", (subscription_id, event_key))


def watch_state(key):
    row = _q("SELECT * FROM watch_state WHERE entity_key=?", (key,), one=True)
    return dict(row) if row else {"entity_key": key, "last_checked": None, "last_band": None, "last_x_checked": None}


def set_watch_state(key, last_checked, last_band=None, last_x_checked=None):
    _x("INSERT INTO watch_state (entity_key, last_checked, last_band, last_x_checked) VALUES (?,?,?,?) "
       "ON CONFLICT(entity_key) DO UPDATE SET last_checked=excluded.last_checked, last_band=COALESCE(excluded.last_band, last_band), "
       "last_x_checked=COALESCE(excluded.last_x_checked, last_x_checked)",
       (key, last_checked, last_band, last_x_checked))
