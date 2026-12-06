"""Alert channels: a Telegram bot (long polling, no public webhook needed) and email through Resend.

Environment:
  TELEGRAM_BOT_TOKEN      from @BotFather
  TELEGRAM_BOT_USERNAME   optional, read from getMe when missing
  RESEND_API_KEY          from resend.com (a verified sending domain is needed)
  EMAIL_FROM              e.g. "Shutdown alerts <alerts@yourdomain.xyz>"
  PUBLIC_URL              base URL for confirm/unsubscribe links, e.g. https://shutdowns.xyz
"""
import html
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request

from . import db

TG_API = "https://api.telegram.org/bot{token}/{method}"
RESEND_URL = "https://api.resend.com/emails"
_bot_username = None


def public_url():
    return (os.environ.get("PUBLIC_URL") or f"http://127.0.0.1:{os.environ.get('PORT', '8742')}").rstrip("/")


def _post(url, body, headers=None, timeout=30):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "shutdown-risk-agent", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            detail = json.loads(e.read() or b"{}")
        except ValueError:
            detail = {}
        raise RuntimeError(detail.get("description") or detail.get("message") or f"HTTP {e.code}") from None


# ---- Telegram -----------------------------------------------------------------
def telegram_enabled():
    return bool(os.environ.get("TELEGRAM_BOT_TOKEN"))


def _tg(method, body, timeout=30):
    return _post(TG_API.format(token=os.environ["TELEGRAM_BOT_TOKEN"], method=method), body, timeout=timeout)


def bot_username():
    global _bot_username
    if _bot_username is None:
        _bot_username = (os.environ.get("TELEGRAM_BOT_USERNAME") or "").lstrip("@") or None
        if not _bot_username and telegram_enabled():
            try:
                _bot_username = _tg("getMe", {}).get("result", {}).get("username")
            except RuntimeError as e:
                sys.stderr.write(f"telegram getMe failed: {e}\n")
    return _bot_username


def telegram_link(token):
    u = bot_username()
    return f"https://t.me/{u}?start={token}" if u else None


def send_telegram(chat_id, text):
    _tg("sendMessage", {"chat_id": chat_id, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True})


def _handle_update(u):
    msg = u.get("message") or {}
    chat = (msg.get("chat") or {}).get("id")
    text = (msg.get("text") or "").strip()
    if not chat or not text.startswith("/"):
        return
    cmd, _, arg = text.partition(" ")
    cmd = cmd.split("@")[0].lower()
    arg = arg.strip()
    if cmd == "/start" and arg:
        pending = db.by_token(arg)
        if pending and pending["channel"] == "telegram" and not pending["confirmed"]:
            block = db.alert_block(json.loads(pending["entity"]), "telegram", str(chat))
            if block:
                return send_telegram(chat, html.escape(block) + "\n\n/list shows what you follow, /stop 2 removes the second one")
        sub = db.confirm(arg, address=str(chat))
        if not sub or sub["channel"] != "telegram":
            return send_telegram(chat, "This link has expired. Open the report again and press <b>Notify me in Telegram</b>.")
        name = json.loads(sub["entity"]).get("name", "this project")
        send_telegram(chat, f"You'll get a message here if <b>{html.escape(name)}</b> announces a shutdown.\n\n"
                            "/list shows what you follow\n/stop removes everything")
    elif cmd == "/start":
        send_telegram(chat, "Open a protocol's report on the site and press <b>Notify me in Telegram</b> to follow it here.")
    elif cmd == "/list":
        subs = db.subscriptions_for_chat(chat)
        if not subs:
            return send_telegram(chat, "You don't follow any protocol yet.")
        lines = [f"{i + 1}. {html.escape(json.loads(s['entity']).get('name', '?'))}" for i, s in enumerate(subs)]
        send_telegram(chat, "You follow:\n" + "\n".join(lines) + "\n\n/stop 2 removes the second one, /stop removes all")
    elif cmd == "/stop":
        subs = db.subscriptions_for_chat(chat)
        if arg.isdigit() and 1 <= int(arg) <= len(subs):
            s = subs[int(arg) - 1]
            db.delete_chat_subscriptions(chat, s["id"])
            send_telegram(chat, f"Removed {html.escape(json.loads(s['entity']).get('name', '?'))}.")
        else:
            n = db.delete_chat_subscriptions(chat)
            send_telegram(chat, f"Removed {n} subscription{'s' if n != 1 else ''}. You won't get more alerts.")


def start_bot():
    """Long-poll Telegram in a background thread. No-op without TELEGRAM_BOT_TOKEN."""
    if not telegram_enabled():
        return None

    def loop():
        offset = 0
        try:
            _tg("deleteWebhook", {})  # polling and webhooks can't both be active
        except RuntimeError:
            pass
        while True:
            try:
                r = _tg("getUpdates", {"offset": offset, "timeout": 50, "allowed_updates": ["message"]}, timeout=60)
                for u in r.get("result") or []:
                    offset = u["update_id"] + 1
                    try:
                        _handle_update(u)
                    except Exception as e:  # one bad message must not stop the bot
                        sys.stderr.write(f"telegram update failed: {type(e).__name__}: {e}\n")
            except Exception as e:
                sys.stderr.write(f"telegram polling error: {type(e).__name__}: {e}\n")
                time.sleep(5)

    t = threading.Thread(target=loop, name="telegram-bot", daemon=True)
    t.start()
    return t


# ---- email (Resend) -----------------------------------------------------------
def email_enabled():
    return bool(os.environ.get("RESEND_API_KEY") and os.environ.get("EMAIL_FROM"))


def send_email(to, subject, text, html_body, unsubscribe_url=None):
    body = {"from": os.environ["EMAIL_FROM"], "to": [to], "subject": subject, "text": text, "html": html_body}
    if unsubscribe_url:
        body["headers"] = {"List-Unsubscribe": f"<{unsubscribe_url}>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"}
    _post(RESEND_URL, body, headers={"Authorization": f"Bearer {os.environ['RESEND_API_KEY']}"})


def _email_html(title, paragraphs, button=None, foot=None):
    p = "".join(f'<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#16181d">{x}</p>' for x in paragraphs)
    b = (f'<p style="margin:20px 0"><a href="{html.escape(button[1])}" style="background:#16181d;color:#fff;text-decoration:none;'
         f'padding:10px 18px;border-radius:999px;font-size:14px;display:inline-block">{html.escape(button[0])}</a></p>') if button else ""
    f = f'<p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#646a73">{foot}</p>' if foot else ""
    return (f'<div style="font-family:Inter,-apple-system,Segoe UI,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px">'
            f'<h1 style="font-size:20px;margin:0 0 16px;color:#16181d">{html.escape(title)}</h1>{p}{b}{f}</div>')


def send_confirmation(sub):
    name = json.loads(sub["entity"]).get("name", "this project")
    confirm = f"{public_url()}/agent/api/confirm?token={sub['token']}"
    unsub = f"{public_url()}/agent/api/unsubscribe?token={sub['token']}"
    send_email(sub["address"], f"Confirm shutdown alerts for {name}",
               f"Confirm that you want an email if {name} announces a shutdown:\n{confirm}\n\nIf you didn't ask for this, ignore this email.",
               _email_html(f"Confirm alerts for {name}", [f"Confirm that you want an email if <b>{html.escape(name)}</b> announces a shutdown."],
                           button=("Confirm alerts", confirm), foot="If you didn't ask for this, ignore this email and nothing will be sent."),
               unsubscribe_url=unsub)


# ---- alerts ---------------------------------------------------------------------
def deliver(sub, title, lines, link=None):
    """Send one alert to one subscription. Raises on failure so the caller can retry later."""
    unsub = f"{public_url()}/agent/api/unsubscribe?token={sub['token']}"
    if sub["channel"] == "telegram":
        body = f"<b>{html.escape(title)}</b>\n\n" + "\n".join(html.escape(x) for x in lines)
        if link:
            body += f'\n\n<a href="{html.escape(link)}">Open the source</a>'
        send_telegram(sub["address"], body)
    else:
        text = title + "\n\n" + "\n".join(lines) + (f"\n\nSource: {link}" if link else "") + f"\n\nUnsubscribe: {unsub}"
        send_email(sub["address"], title, text,
                   _email_html(title, [html.escape(x) for x in lines], button=("Open the source", link) if link else None,
                               foot=f'You follow this protocol on the shutdown tracker. <a href="{html.escape(unsub)}" style="color:#646a73">Unsubscribe</a>'),
                   unsubscribe_url=unsub)
