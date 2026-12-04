# Crypto Shutdowns 2026 — site

A static site for the shutdown list in [`../crypto-shutdowns-2026.md`](../crypto-shutdowns-2026.md): headline numbers, shutdowns per month, upcoming deadlines, a filterable table of all 140 projects, and a page per project. Projects with a deadline ahead or no fixed date have full pages: a write-up, withdrawal steps, a timeline, DefiLlama analytics where available and, where an official SDK or contract path exists, an AI agent playbook.

## Run it

```bash
python3 -m http.server 8731 --directory site
```

Then open http://localhost:8731. It must be served over HTTP; opening `index.html` as a file won't load the data.

## Files

| File | What it is |
|---|---|
| `index.html` | Page shell: colors, fonts and d3 (from jsDelivr). |
| `runtime.js` | Small stand-in for the Claude dashboard runtime (`dash.data`, `dash.calc`, `dash.draw`, params, links). |
| `page.html` | The dashboard page itself, the same file as the Claude artifact's page. |
| `data/shutdowns.json` | The shutdown list (one row per project). |
| `data/metrics.json` | Daily TVL and fees per project, from DefiLlama's public API. |
| `data/profiles.json` | Per-project write-up, withdrawal notes and the AI agent playbook. |
| `data/steps.json` | Withdrawal steps per project. |
| `data/events.json` | Timeline dates per project. |
| `data/facts.json` | Figures each project stated in its own announcement. |

Project pages are linked as `#p-<project-slug>`, for example `#p-bluefin-perps`.

## Adding a project page

Add rows for the project (matching its `project` name in `shutdowns.json`) to `metrics.json`, `profiles.json`, `steps.json`, `events.json` and `facts.json`. Any file without rows for a project shows a "not added yet" note on its page.
