// Shared report rendering for the shutdown-risk agent: used by the test page (index.html) and the main site (site-agent.js).
// Plain JS, no build step. Exposes window.SR.
(function () {
const API = window.AGENT_API || "";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? esc(u) : null);
const money = (v) => v == null ? "—" : v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}k` : `$${Math.round(v)}`;
const pct = (v) => v == null ? "—" : `${Math.round(v * 100)}%`;
const logo = (src, cls = "sd-logo") => src && /^https?:/.test(src)
  ? `<img class="${cls}" src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.visibility='hidden'">`
  : `<span class="${cls}"></span>`;
let config = {};  // which server-side features are on (booleans only)
const configReady = fetch(API + "/agent/api/config").then((r) => r.json()).then((c) => (config = c)).catch(() => {});

// Stream /api/score. handlers: step(text), result(ev), premade(ev), error(text)
async function stream(entity, { live = false, fresh = false, x_handle = "" } = {}, h = {}) {
  try {
    const res = await fetch(API + "/agent/api/score", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entity, live, fresh, x_handle }) });
    if (!res.ok) {
      let j = {}; try { j = await res.json(); } catch (e) {}
      if (j.limit && h.limit) return h.limit(j.limit);
      if (h.error) h.error(j.error || "Request failed"); return;
    }
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const ev = JSON.parse(line);
        if (ev.type === "limit" && !h.limit && h.error) h.error(ev.title + ". " + ev.text);
        else if (h[ev.type]) h[ev.type](ev.type === "step" || ev.type === "error" ? ev.text : ev);
      }
    }
  } catch (e) { if (h.error) h.error("Request failed: " + e.message); }
}

const bandClass = (b) => ({ announced: "bad", "very high": "bad", high: "warn", elevated: "warn", low: "ok" }[b] || "muted");
const bandColor = (b) => ({ ok: "var(--color-ok)", warn: "var(--color-warn)", bad: "var(--color-bad)" }[bandClass(b)] || "var(--color-fg-muted)");

const fdate = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}/.test(v || "")) return v || "";
  return new Date(v.slice(0, 10) + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};

function render(r, box, opts = {}) {
  const { entity: e, result: s, data: d, actions: a } = r;
  const ext = (u, t) => safeUrl(u) ? `<a href="${safeUrl(u)}" target="_blank" rel="noopener">${esc(t)}</a>` : "";
  const kpi = (label, value, max, note) => value == null
    ? `<div class="sd-card"><p class="sd-kpi-label">${label}</p><div class="sd-kpi-value sd-kpi-na">No data</div>${note ? `<p class="sd-kpi-note">${note}</p>` : ""}</div>`
    : `<div class="sd-card"><p class="sd-kpi-label">${label}</p><div class="sd-kpi-value">${value}${max ? `<span class="sd-muted" style="font-size:15px"> / ${max}</span>` : ""}</div>${note ? `<p class="sd-kpi-note">${note}</p>` : ""}</div>`;
  const links = [e.domain && `https://${e.domain}`, d.tvl_source, d.token_source, e.twitter && `https://x.com/${e.twitter}`, d.rootdata_url].filter(Boolean);
  const cap = (t) => t ? t[0].toUpperCase() + t.slice(1) : t;
  // Key facts: only what was found; the rest goes into one "not found" line.
  const facts = [
    ["TVL", d.tvl != null && money(d.tvl), "TVL"], ["Below peak TVL", d.drawdown != null && pct(d.drawdown)],
    ["TVL change, 90 days", d.tvl_chg90 != null && `${d.tvl_chg90 > 0 ? "+" : ""}${pct(d.tvl_chg90)}`],
    [`${cap(d.revenue_label || "revenue")} a year`, d.has_revenue_data && money(d.revenue_ann), "revenue"],
    ["Revenue a year earlier", d.revenue_ann_1y_ago && money(d.revenue_ann_1y_ago)],
    [`${cap(d.volume_label || "volume")} a year`, d.volume_ann != null && money(d.volume_ann), "volume"],
    ["Volume, last 30 days", d.volume_30d != null && money(d.volume_30d)], ["Volume a year earlier", d.volume_ann_1y_ago && money(d.volume_ann_1y_ago)],
    ["Token market cap", d.mcap != null && money(d.mcap), "token"], ["Token below 1-year high", d.price_1y_high_drawdown != null && pct(d.price_1y_high_drawdown)],
    ["Token change, 90 days", d.price_chg90 != null && pct(d.price_chg90)],
    ["Raised", s.runway ? `$${s.runway.total_m}M, last ${fdate(s.runway.last_raise)}` : d.total_raised_m ? `$${d.total_raised_m.toFixed(1)}M, no dates` : false, "funding"],
    ["Last X post", r.activity.last_post_days != null && `${r.activity.last_post_days} days ago`, "X activity"], ["X posts, 30 days", r.activity.posts_30d != null && String(r.activity.posts_30d)],
  ];
  const shown = facts.filter(([, v]) => v), missing = facts.filter(([, v, g]) => !v && g).map(([, , g]) => g);
  const xChecked = (s.coverage || []).includes("X");
  const meta = `${e.kind === "chain" ? '<span class="sd-chip">Chain</span>' : e.category ? `<span class="sd-chip">${esc(e.category)}</span>` : ""}${esc((e.chains || []).slice(0, 4).join(", "))}${(e.chains || []).length > 4 ? ` and ${e.chains.length - 4} more` : ""}`;
  const c2 = r.charts && r.charts.second;
  box.innerHTML = `
    <section class="sd-card">
      <div class="sd-row" style="gap:12px">${logo(e.logo, "sd-logo lg")}<div><p class="sd-eyebrow" style="margin:0 0 2px">${meta}</p>
      <h2 style="font-family:var(--font-anthropic-serif);font-weight:600;letter-spacing:-0.02em;font-size:26px;margin:0">${esc(e.name)}</h2></div></div>
      <div class="sd-row" style="margin-top:12px">${links.map((u) => safeUrl(u) ? `<a class="sd-btn" href="${safeUrl(u)}" target="_blank" rel="noopener">${esc(new URL(u).hostname.replace("www.", ""))}</a>` : "").join("")}
        ${r.example ? "" : `<span class="sd-checked">Checked ${esc(new Date((r.cached_at || Date.now() / 1000) * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}${r.cached_at && opts.onFresh ? `<button class="sd-btn" id="fresh">Refresh</button>` : ""}</span>`}</div>
    </section>
    ${r.example ? `<div class="sd-banner muted"><span><b>Example report</b>, ${esc(r.example.generated)}. News found by web search and classified by Claude, no API credits used. Numbers are live DefiLlama data</span></div>` : ""}
    ${r.notes.filter((n) => /failed|error|declined/i.test(n)).map((n) => `<div class="sd-banner bad"><b>Step failed</b> ${esc(n)}</div>`).join("")}
    ${s.announced ? `<div class="sd-banner bad"><b>Shutdown announced.</b> See what you can do below</div>` : ""}
    <div class="sd-kpis">
      <div class="sd-card" style="color:${bandColor(s.band)}"><p class="sd-kpi-label">Shutdown risk</p><div class="sd-kpi-value">${s.score}<span class="sd-muted" style="font-size:15px"> / ${s.max}</span></div>
        <div class="sd-bar"><i style="width:${s.pct}%"></i></div><p class="sd-kpi-note"><span class="sd-pill ${bandClass(s.band)}">${esc(s.band)}</span>${s.max < 100 ? `<span class="sd-muted" style="margin-left:8px" title="Blocks without data are left out of the maximum">${s.pct}% of what could be scored</span>` : ""}</p></div>
      ${s.block_max.numbers ? kpi("Numbers", s.blocks.numbers, s.block_max.numbers, s.block_max.numbers < 60 ? "Volume only, low weight" : "TVL, revenue, token, age") : kpi("Numbers", null, null, "No TVL or token data")}
      ${s.block_max.runway ? kpi("Runway", s.blocks.runway, 15, `${Math.round(s.runway.used * 100)}% of runway used`) : kpi("Runway", null, null, "No dated raise")}
      ${kpi("Events", s.blocks.events, 25, r.events.length ? `${r.events.length} found` : "None found")}
    </div>
    ${r.charts ? `<section class="sd-split">
      <div class="sd-card"><h2>Total value locked</h2><p class="sd-sub">${r.charts.tvl.series.length ? `Daily, USD${chartMarks(r).length ? ". Dashed lines mark events" : ""}` : "DefiLlama"}${r.charts.tvl.series.length && safeUrl(r.charts.tvl.source) ? `. ${ext(r.charts.tvl.source, "DefiLlama")}` : ""}</p><div class="sd-chart" id="ch-tvl"></div></div>
      <div class="sd-card"><h2>${c2 ? esc(c2.metric) + (c2.kind === "bar" ? " per month" : "") : "Fees and volume"}</h2><p class="sd-sub">${c2 ? esc(c2.why) + (safeUrl(c2.source) ? `. ${ext(c2.source, "Source")}` : "") : "DefiLlama"}</p><div class="sd-chart" id="ch-2"></div></div>
    </section>` : ""}
    ${r.summary ? `<section class="sd-card"><h2>Summary</h2><p class="sd-summary">${esc(r.summary)}</p></section>` : ""}
    ${r.example ? "" : `<section class="sd-card sd-notify" id="notify-box" hidden></section>`}
    <section class="sd-card"><h2>What drives the score</h2><p class="sd-sub">Each point comes from a rule in code</p>
      <table class="sd-table sd-drivers"><thead><tr><th>Points</th><th>Block</th><th>Signal</th><th></th></tr></thead><tbody>
      ${s.drivers.map((x) => `<tr class="${x.points ? "" : "zero"}"><td class="sd-num">${x.points > 0 ? "+" : ""}${x.points}</td><td>${esc(x.block)}</td><td>${esc(x.text)}${(x.tags || []).map((t) => `<span class="sd-pill muted">${esc(t)}</span>`).join("")}</td><td style="text-align:right">${ext(x.source, "Source")}</td></tr>`).join("")}
      </tbody></table></section>
    <div class="sd-split">
      <section class="sd-card sd-ev-card"><h2>Events</h2><p class="sd-sub">X posts, DefiLlama hacks and notes. Quotes are checked word for word</p>
        ${r.events.length ? r.events.map((ev) => `<div class="sd-ev"><div class="sd-row"><b>${esc(cap(ev.type.replace(/_/g, " ")))}</b><span class="sd-muted">${esc(fdate(ev.date))}</span>
          ${ev.official ? '<span class="sd-pill ok">official</span>' : ev.security ? '<span class="sd-pill warn">security</span>' : `<span class="sd-chip">${esc(ev.via)}</span>`}
          <span class="sd-chip">${esc(ev.confidence)}</span></div><p class="sd-quote">“${esc(ev.quote)}”</p>
          <p class="sd-muted sd-ev-by">${/\s/.test(ev.author || "") ? "" : "@"}${esc(ev.author)}${ext(ev.source, "Source")}</p></div>`).join("") : noEvents(r)}
      </section>
      <section class="sd-card"><h2>Key facts</h2>
        ${shown.length ? `<table class="sd-table"><tbody>${shown.map(([k, v]) => `<tr><td class="sd-muted">${esc(k)}</td><td class="sd-num" style="text-align:right">${esc(v)}</td></tr>`).join("")}</tbody></table>` : ""}
        ${missing.length ? `<div class="sd-missing"><span>Not found</span>${missing.map((m) => `<span class="sd-chip">${esc(m)}</span>`).join("")}</div>` : ""}
      </section>
    </div>
    ${(a.swap.chains.length || a.swap.solana || a.checklist.length) ? `<section class="sd-card"><h2>What you can do</h2><p class="sd-sub">Options, not advice${a.swap.chains.length ? ". Swaps run on Uniswap from your own wallet" : ""}</p>
      <div class="${a.swap.chains.length && a.checklist.length ? "sd-act" : ""}">
        ${a.swap.chains.length ? `<div id="swap-box"></div>` : a.swap.solana ? `<p><a class="sd-btn primary" href="${safeUrl(a.swap.solana)}" target="_blank" rel="noopener">Swap ${esc(a.swap.symbol)} to USDC on Jupiter</a></p>` : ""}
        ${a.checklist.length ? `<ol class="sd-checklist">${a.checklist.map((x) => `<li>${esc(x.step)}${safeUrl(x.link) ? ` ${ext(x.link, "Open")}` : ""}</li>`).join("")}</ol>` : ""}
      </div>
    </section>` : ""}
    ${r.posts_reviewed && r.posts_reviewed.length ? `<section class="sd-card"><details><summary><b>Posts reviewed</b><span class="sd-muted" style="margin-left:6px">${r.posts_reviewed.length}</span></summary>
      <table class="sd-table" style="margin-top:8px"><thead><tr><th>Date</th><th>Author</th><th>Post</th><th>Verdict</th></tr></thead><tbody>
      ${r.posts_reviewed.map((p) => `<tr><td class="sd-num">${esc(fdate(p.date))}</td><td>${/\s/.test(p.author) ? "" : "@"}${esc(p.author)}${p.official ? '<span class="sd-pill ok">official</span>' : ""}</td>
        <td>${esc(p.text)} ${ext(p.url, "Open")}</td>
        <td>${p.verdict ? `${esc(p.verdict.type === "none" ? "No risk event" : cap(p.verdict.type.replace(/_/g, " ")))}${p.verdict.about_project ? "" : '<span class="sd-pill muted">other project</span>'}${p.verdict.dropped ? `<div class="sd-muted" style="margin-top:4px">${esc(p.verdict.dropped)}</div>` : ""}` : '<span class="sd-muted">Not classified</span>'}</td></tr>`).join("")}
      </tbody></table></details></section>` : ""}
    <section class="sd-card"><h2>Data sources</h2>
      <div class="sd-row">${["TVL", "revenue", ...(s.coverage.includes("volume") ? ["volume"] : []), "token", "raises", "X", "RootData"].map((k) => `<span class="sd-pill ${s.coverage.includes(k) ? "ok" : "muted"}">${k}</span>`).join("")}</div>
      ${r.notes.length ? `<ul class="sd-foot" style="margin:10px 0 0;padding-left:1.2em">${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
    </section>`;
  box.hidden = false;
  if (r.charts) {
    const tvlEl = box.querySelector("#ch-tvl"), el2 = box.querySelector("#ch-2");
    if (r.charts.tvl.series.length && window.d3) agLineChart(tvlEl, r.charts.tvl.series, "TVL", { marks: chartMarks(r) });
    else sdVoidChart(tvlEl, { title: "No TVL tracked", text: "Not listed on DefiLlama", kind: "line" });
    if (c2 && window.d3) c2.kind === "bar" ? agBarChart(el2, c2.data, c2.metric) : agLineChart(el2, c2.data, c2.metric, { price: true });
    else sdVoidChart(el2, { title: "No fees or volume", text: "Nothing tracked on DefiLlama yet", kind: "bar" });
  }
  if (box.querySelector("#swap-box") && window.mountSwap) mountSwap(box.querySelector("#swap-box"), a.swap, () => config.uniswap);
  if (box.querySelector("#fresh")) box.querySelector("#fresh").onclick = () => opts.onFresh(e);
  if (box.querySelector("#notify-box")) mountNotify(box.querySelector("#notify-box"), e);
  if (!opts.noScroll) box.scrollIntoView({ behavior: "smooth", block: "start" });
}

// "Get an alert" card: Telegram deep link and/or email with confirmation. Shown only for channels the server has set up.
async function mountNotify(el, e) {
  await configReady;
  if (!config.telegram && !config.email) return;
  const bell = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
  el.innerHTML = `
    <div class="sd-notify-head"><span class="sd-notify-icon">${bell}</span><div><h2 style="margin:0">Get an alert</h2>
      <p class="sd-sub" style="margin:2px 0 0">If ${esc(e.name)} announces a shutdown, we'll tell you</p></div></div>
    <div class="sd-notify-row">
      ${config.telegram ? `<button class="sd-btn primary" id="nt-tg">Notify me in Telegram</button>` : ""}
      ${config.email ? `<form class="sd-notify-mail" id="nt-mail"><input class="sd-input" type="email" required placeholder="you@example.com" autocomplete="email" aria-label="Email"><button class="sd-btn">Email me</button></form>` : ""}
    </div>
    <p class="sd-foot" id="nt-msg" style="margin:8px 0 0"></p>`;
  el.hidden = false;
  const msg = (t, bad) => { const m = el.querySelector("#nt-msg"); m.textContent = t; m.style.color = bad ? "var(--color-bad)" : ""; };
  const post = (body) => fetch(API + "/agent/api/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entity: e, ...body }) })
    .then(async (r) => ({ ok: r.ok, ...(await r.json().catch(() => ({}))) }));
  const tg = el.querySelector("#nt-tg");
  if (tg) tg.onclick = async () => {
    const win = window.open("", "_blank");  // open synchronously so popup blockers allow it
    const r = await post({ channel: "telegram" });
    if (r.ok && r.link && /^https:\/\/t\.me\//.test(r.link)) {
      if (win) win.location = r.link; else location.href = r.link;
      msg("Press Start in Telegram to finish");
    } else { if (win) win.close(); msg(r.error || "Something went wrong", true); }
  };
  const form = el.querySelector("#nt-mail");
  if (form) form.onsubmit = async (ev) => {
    ev.preventDefault();
    const email = form.querySelector("input").value.trim();
    const r = await post({ channel: "email", email });
    if (r.ok) { msg(r.status === "already" ? "You already get alerts for this project" : `Check ${email} and confirm to start alerts`); form.reset(); }
    else msg(r.error || "Something went wrong", true);
  };
}

function noEvents(r) {
  const xChecked = (r.result.coverage || []).includes("X") || (r.posts_reviewed || []).length > 0;
  const n = (r.posts_reviewed || []).length;
  const check = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const dash = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M7 12h10"/></svg>';
  const items = [["Shutdown posts", xChecked], ["Wind-down votes", xChecked], ["Exploits and hacks", true],
    ["Exchange delistings", xChecked], ["Layoffs and exits", xChecked], ["DefiLlama notes", true]];
  return `<div class="sd-scan">
    <div class="sd-scan-head ${xChecked ? "" : "partial"}"><span class="sd-scan-icon">${check}</span>
      <div><b>No risk events</b><small>${n ? `${n} post${n === 1 ? "" : "s"} reviewed, none about a shutdown or exploit` : xChecked ? "No matching posts on X" : "X not searched, DefiLlama checked"}</small></div></div>
    <ul class="sd-scan-list">${items.map(([t, on]) => `<li class="${on ? "" : "off"}">${on ? check : dash}<span>${esc(t)}</span>${on ? "" : '<span class="sd-pill muted">needs X</span>'}</li>`).join("")}</ul>
  </div>`;
}

function chartMarks(r) {
  const label = { official_sunset: "Shutdown", wind_down_vote: "Wind-down vote", exploit: "Exploit" };
  const seen = new Set();
  return (r.events || []).filter((e) => label[e.type] && e.date && !seen.has(e.type) && seen.add(e.type)).map((e) => ({ date: e.date, t: label[e.type] }));
}

// ---- pre-made report (projects in the repo's shutdown list) ----------------
function renderPremade(ev, box, onLive, opts = {}) {
  const e = ev.entity, rep = ev.report || {}, sh = rep.shutdown || {}, p = rep.profile || {};
  const link = (u, t) => safeUrl(u) ? `<a href="${safeUrl(u)}" target="_blank" rel="noopener">${esc(t)}</a>` : "";
  const section = (title, body) => body ? `<section class="sd-card"><h2>${title}</h2>${body}</section>` : "";
  const para = (t) => t ? `<p class="sd-summary">${esc(t)}</p>` : "";
  box.innerHTML = `
    <section class="sd-card">
      <div class="sd-row" style="gap:12px">${logo(e.logo, "sd-logo lg")}<div><p class="sd-eyebrow" style="margin:0">${esc([sh.category, sh.chain].filter((x) => x && x !== "—").join(", "))}</p>
      <h2 style="font-family:var(--font-anthropic-serif);font-weight:600;letter-spacing:-0.02em;font-size:26px;margin:0">${esc(rep.project || e.name)}</h2></div></div>
      <div class="sd-row" style="margin-top:12px">${[p.website, sh.link, p.withdrawGuide, p.metricsLink].filter((u) => safeUrl(u)).map((u) => `<a class="sd-btn" href="${safeUrl(u)}" target="_blank" rel="noopener">${esc(new URL(u).hostname.replace("www.", ""))}</a>`).join("")}</div>
    </section>
    <div class="sd-banner bad"><span><b>Shutdown announced${sh.announced && sh.announced !== "—" ? " " + esc(sh.announced) : ""}.</b> ${sh.closing && sh.closing !== "—" ? "Closing / deadline: " + esc(sh.closing) + "." : ""}</span>
      ${link(sh.link, sh.linkKind ? (/^official/i.test(sh.linkKind) ? sh.linkKind : `Official ${sh.linkKind}`) : "Announcement")}</div>
    <div class="sd-kpis">
      <div class="sd-card" style="color:var(--color-bad)"><p class="sd-kpi-label">Shutdown risk</p><div class="sd-kpi-value">100<span class="sd-muted" style="font-size:15px"> / 100</span></div><div class="sd-bar"><i style="width:100%"></i></div><p class="sd-kpi-note"><span class="sd-pill bad">announced</span></p></div>
      <div class="sd-card"><p class="sd-kpi-label">Announced</p><div class="sd-kpi-value" style="font-size:22px">${esc(sh.announced || "—")}</div>${sh.announcedNote ? `<p class="sd-kpi-note">${esc(sh.announcedNote)}</p>` : ""}</div>
      <div class="sd-card"><p class="sd-kpi-label">Closing</p><p class="sd-summary" style="font-size:14px">${esc(sh.closing || "—")}</p></div>
    </div>
    <p class="sd-foot" style="margin:0">From the shutdown list. <button class="sd-btn" id="live">Run a live check</button></p>
    ${rep.complete ? "" : `<div class="sd-banner muted">No full write-up yet, showing the list entry</div>`}
    ${section("What happened", para(p.summary) + (p.reason ? `<p class="sd-sub" style="margin:8px 0 0">Why</p>${para(p.reason)}` : ""))}
    ${section("What you should do", para(p.userAction) + (p.continues ? `<p class="sd-sub" style="margin:8px 0 0">What keeps running</p>${para(p.continues)}` : "") + (p.withdrawNote ? `<p class="sd-note sd-muted">${esc(p.withdrawNote)}</p>` : ""))}
    ${rep.steps && rep.steps.length ? section("Withdrawal steps", rep.steps.map((g) => `<p class="sd-sub" style="margin:8px 0 4px"><b>${esc(g.group)}</b></p><ol class="sd-checklist">${g.items.map((s) => `<li>${esc(s.text)}${safeUrl(s.link) ? ` ${link(s.link, "Source")}` : ""}</li>`).join("")}</ol>`).join("")) : ""}
    <div class="sd-split">
      ${rep.events && rep.events.length ? section("Timeline", `<table class="sd-table"><tbody>${rep.events.map((x) => `<tr><td class="sd-num">${esc(x.date)}</td><td>${esc(x.event)}${safeUrl(x.link) ? ` ${link(x.link, "Source")}` : ""}</td></tr>`).join("")}</tbody></table>`) : ""}
      ${rep.facts && rep.facts.length ? section("Figures the project stated", `<table class="sd-table"><tbody>${rep.facts.map((f) => `<tr><td class="sd-muted">${esc(f.label)}${f.note ? `<br><span style="font-size:12px">${esc(f.note)}</span>` : ""}</td><td class="sd-num" style="text-align:right">${esc(f.value)}${safeUrl(f.link) ? `<br>${link(f.link, "source")}` : ""}</td></tr>`).join("")}</tbody></table>`) : ""}
    </div>`;
  const lv = box.querySelector("#live");
  if (lv && onLive) lv.onclick = () => onLive(e); else if (lv) lv.parentNode.remove();
  box.hidden = false;
  if (!opts.noScroll) box.scrollIntoView({ behavior: "smooth", block: "start" });
}


// Usage-limit card: says plainly that a limit was hit (not a broken check), why, and when to try again.
function fwait(s) {
  if (s <= 90) return "a minute or two";
  if (s < 3600) return `about ${Math.ceil(s / 60)} min`;
  const h = Math.round(s / 3600);
  return `about ${h} hour${h > 1 ? "s" : ""}`;
}
function limitCard(n) {
  return `<section class="sd-card ag-limit" role="status">
    <svg class="ag-limit-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/>${n.retry_in ? '<path d="M12 7v5l3 2"/>' : '<path d="M12 11v5M12 8h.01"/>'}</svg>
    <div class="ag-limit-body">
      <h2>${esc(n.title)}</h2>
      <p>${esc(n.text)}</p>
      ${n.retry_in ? `<p class="ag-limit-when">Try again in ${fwait(n.retry_in)}</p>` : ""}
      <a class="sd-btn" href="./">Browse all shutdowns</a>
    </div>
  </section>`;
}

window.SR = { API, esc, safeUrl, money, pct, logo, stream, render, renderPremade, configReady, limitCard, get config() { return config; } };
})();
