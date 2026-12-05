"""Pre-made reports for the projects in the repo's shutdown list (site/data/*.json).

Where the data is read from, in order:
  1. $SITE_DATA (a folder with shutdowns.json, profiles.json, steps.json, events.json, facts.json)
  2. ../site/data next to this app (once the site is merged into the same branch)
  3. the git branch $SITE_BRANCH (default origin/claude/shutdowns-site) of this repository, read with `git show`
"""
import json
import os
import re
import subprocess

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = os.path.dirname(APP)
FILES = ("shutdowns", "profiles", "steps", "events", "facts")
GENERIC = r"\b(protocol|network|chain|finance|labs|l1|l2|app)\b"
_DATA = None


def _load_file(name):
    for folder in (os.environ.get("SITE_DATA"), os.path.join(REPO, "site", "data")):
        if folder and os.path.isfile(os.path.join(folder, name + ".json")):
            with open(os.path.join(folder, name + ".json")) as f:
                return json.load(f)
    branch = os.environ.get("SITE_BRANCH", "origin/claude/shutdowns-site")
    try:
        out = subprocess.run(["git", "-C", REPO, "show", f"{branch}:site/data/{name}.json"],
                             capture_output=True, timeout=20, check=True).stdout
        return json.loads(out)
    except Exception:
        return []


def norm(name):
    name = re.sub(r"\*.*?\*|\(.*?\)", "", name or "")
    name = re.sub(GENERIC, "", name.lower())
    return re.sub(r"[^a-z0-9]", "", name)


def data():
    global _DATA
    if _DATA is None:
        raw = {f: _load_file(f) for f in FILES}
        by = {}
        for row in raw["shutdowns"]:
            by[row["project"]] = {"shutdown": row, "profile": None, "steps": [], "events": [], "facts": []}
        for p in raw["profiles"]:
            if p.get("project") in by:
                by[p["project"]]["profile"] = p
        for f in ("steps", "events", "facts"):
            for r in raw[f]:
                if r.get("project") in by:
                    by[r["project"]][f].append(r)
        index = {}
        for k in by:
            index.setdefault(norm(k), []).append(k)
        _DATA = {"projects": by, "index": index, "source": "site/data"}
    return _DATA


def lookup(name):
    """Exact match on the normalised name (e.g. 'Balancer' ↔ 'Balancer (protocol/DAO)', 'ODOS' ↔ 'Odos Protocol').
    When several list entries share a name (Balancer protocol vs Balancer Labs), prefer the protocol over the company."""
    d = data()
    names = d["index"].get(norm(name)) or []
    if not names:
        return None
    best = next((n for n in names if n.lower() == (name or "").lower()), None) or \
        next((n for n in names if not re.search(r"company|labs", n, re.I)), names[0])
    return d["projects"].get(best)


def search(q, limit=8):
    q = (q or "").strip().lower()
    if len(q) < 2:
        return []
    out = []
    for name, rep in data()["projects"].items():
        if q in name.lower() or norm(q) and norm(q) in norm(name):
            out.append(entity_for(name, rep))
    out.sort(key=lambda e: (not e["name"].lower().startswith(q), e["name"]))
    return out[:limit]


def entity_for(name, rep):
    prof = rep.get("profile") or {}
    site = prof.get("website") or ""
    dom = re.sub(r"^https?://(www\.)?", "", site).split("/")[0] or None
    return {"id": "report:" + name, "kind": "report", "name": name, "slug": None,
            "logo": ("/" + rep["shutdown"]["logo"]) if rep["shutdown"].get("logo") else (f"https://{dom}/favicon.ico" if dom else None),
            "category": rep["shutdown"].get("category"),
            "chains": [c.strip() for c in (rep["shutdown"].get("chain") or "").split(",") if c.strip() and c.strip() != "—"],
            "domain": dom, "gecko_id": None, "twitter": None, "symbol": None, "tvl": 0, "dead": True,
            "announced": rep["shutdown"].get("announced")}


def report(name):
    rep = data()["projects"].get(name)
    if not rep:
        return None
    steps = {}
    for s in sorted(rep["steps"], key=lambda s: (s.get("group") or "", s.get("step") or 0)):
        steps.setdefault(s.get("group") or "Steps", []).append({"text": s.get("text"), "link": s.get("link")})
    prof = rep.get("profile") or {}
    return {"project": name, "shutdown": rep["shutdown"],
            "profile": {k: prof.get(k) for k in ("summary", "reason", "userAction", "continues", "website", "withdrawGuide",
                                                  "withdrawNote", "metricsLink", "metricsSource")} if prof else None,
            "steps": [{"group": g, "items": v} for g, v in steps.items()],
            "events": sorted(rep["events"], key=lambda e: e.get("date") or ""),
            "facts": rep["facts"], "complete": bool(prof)}
