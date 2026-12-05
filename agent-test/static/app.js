// Shutdown risk agent — test UI. Plain JS, no build step.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? esc(u) : null);
const money = (v) => v == null ? "—" : v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}k` : `$${Math.round(v)}`;
const pct = (v) => v == null ? "—" : `${Math.round(v * 100)}%`;
const logo = (src, cls = "sd-logo") => src && /^https?:/.test(src)
  ? `<img class="${cls}" src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.visibility='hidden'">`
  : `<span class="${cls}"></span>`;

// API keys live in the server's environment; the page only sends an optional X handle override.
const keys = () => ({ x_handle: $("handle").value.trim() });
let CONFIG = {};  // which server-side keys are set (booleans only)
fetch("/api/config").then((r) => r.json()).then((c) => (CONFIG = c)).catch(() => {});

// ---- search dropdown --------------------------------------------------------
let timer, items = [], active = -1;
function optionRow(e, i) {
  const meta = e.kind === "chain" ? "Chain" : [e.category, e.chains && e.chains.length ? `${e.chains.length} chain${e.chains.length > 1 ? "s" : ""}` : ""].filter(Boolean).join(" · ");
  const badge = e.kind === "report" ? ` <span class="sd-pill bad">Shut down · report</span>` : e.dead ? ' <span class="sd-pill muted">flagged dead</span>' : "";
  const right = e.kind === "report" ? (e.announced ? `announced ${esc(e.announced)}` : "") : e.tvl ? "TVL " + money(e.tvl) : "";
  return `<div class="sd-opt" role="option" data-i="${i}" aria-selected="${i === active}">${logo(e.logo)}<span><b>${esc(e.name)}</b>${e.symbol ? ` <span class="sd-muted">${esc(e.symbol)}</span>` : ""}${badge}</span><span class="meta">${esc(meta)}<br>${right}</span></div>`;
}
function renderDrop() {
  const d = $("drop");
  if (!items.length) { d.hidden = true; $("q").setAttribute("aria-expanded", "false"); return; }
  d.innerHTML = items.map(optionRow).join("");
  d.hidden = false; $("q").setAttribute("aria-expanded", "true");
  d.querySelectorAll(".sd-opt").forEach((el) => (el.onmousedown = (ev) => { ev.preventDefault(); pick(items[+el.dataset.i]); }));
}
$("q").addEventListener("input", () => {
  clearTimeout(timer);
  const q = $("q").value.trim();
  if (q.length < 2) { items = []; renderDrop(); return; }
  timer = setTimeout(async () => {
    try { const r = await fetch("/api/search?q=" + encodeURIComponent(q)).then((r) => r.json()); items = r.items || []; active = -1; renderDrop(); }
    catch { items = []; renderDrop(); }
  }, 200);
});
$("q").addEventListener("keydown", (ev) => {
  if (ev.key === "ArrowDown" && items.length) { active = Math.min(active + 1, items.length - 1); renderDrop(); ev.preventDefault(); }
  else if (ev.key === "ArrowUp" && items.length) { active = Math.max(active - 1, 0); renderDrop(); ev.preventDefault(); }
  else if (ev.key === "Enter") { ev.preventDefault(); active >= 0 && items[active] ? pick(items[active]) : identify(); }
  else if (ev.key === "Escape") { items = []; renderDrop(); }
});
$("q").addEventListener("blur", () => setTimeout(() => { items = []; renderDrop(); }, 150));
$("go").onclick = () => identify();

function pick(e) { items = []; renderDrop(); $("q").value = e.name; $("identify").innerHTML = ""; score(e); }

// ---- identify: found / ambiguous / not found / limited ----------------------
async function identify() {
  const text = $("q").value.trim();
  if (!text) return;
  $("identify").innerHTML = `<p class="sd-muted">Looking up “${esc(text)}”…</p>`;
  let r;
  try { r = await fetch("/api/identify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }).then((r) => r.json()); }
  catch { $("identify").innerHTML = `<div class="sd-banner bad">The local server didn't answer. Is server.py running?</div>`; return; }
  const box = $("identify");
  if (r.status === "found") { box.innerHTML = ""; score(r.entity); return; }
  if (r.status === "limited") {
    box.innerHTML = `<div class="sd-banner muted"><span>${esc(r.message)}</span><button class="sd-btn primary" id="lim">Score in limited mode</button></div>`;
    $("lim").onclick = () => { box.innerHTML = ""; score(r.entity); };
    return;
  }
  if (r.status === "ambiguous") {
    box.innerHTML = `<div class="sd-banner"><span>${esc(r.message)}</span></div><div class="sd-options">${r.options.map((o, i) =>
      `<button class="sd-option" data-i="${i}">${logo(o.logo)}<span><b>${esc(o.name)}</b>${o.symbol ? ` <span class="sd-muted">${esc(o.symbol)}</span>` : ""}<br><span class="sd-muted">${esc([o.kind === "token" ? "Token (CoinGecko)" : o.category, o.domain].filter(Boolean).join(" · "))}</span></span></button>`).join("")}
      ${r.fallback ? `<button class="sd-option" data-fb="1"><span class="sd-logo"></span><span><b>None of these</b><br><span class="sd-muted">Score ${esc(r.fallback.domain || "")} in limited mode</span></span></button>` : ""}</div>`;
    box.querySelectorAll(".sd-option").forEach((b) => (b.onclick = () => { box.innerHTML = ""; score(b.dataset.fb ? r.fallback : r.options[+b.dataset.i]); }));
    return;
  }
  box.innerHTML = `<div class="sd-banner bad"><span>${esc(r.message || "Not found.")}</span></div>
    <div class="sd-row" style="margin-top:8px"><input class="sd-input" id="site" placeholder="https://project.xyz" style="flex:1 1 280px"><button class="sd-btn primary" id="site-go">Look up website</button></div>`;
  $("site-go").onclick = () => { const v = $("site").value.trim(); if (v) { $("q").value = v; identify(); } };
}

// ---- score: stream progress, then render the report -------------------------
async function score(entity, live = false) {
  $("report").hidden = true; $("progress").hidden = false; $("progress-title").textContent = `${live ? "Live check: " : "Scoring "}${entity.name}…`;
  $("steps").innerHTML = "";
  $("go").disabled = true;
  try {
    const res = await fetch("/api/score", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entity, live, ...keys() }) });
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
        if (ev.type === "step") { $("steps").querySelectorAll("li").forEach((li) => li.classList.add("done")); $("steps").insertAdjacentHTML("beforeend", `<li>${esc(ev.text)}</li>`); }
        else if (ev.type === "result") { $("progress-title").textContent = `Done in ${ev.seconds}s`; $("steps").querySelectorAll("li").forEach((li) => li.classList.add("done")); render(ev); }
        else if (ev.type === "premade") { $("progress").hidden = true; renderPremade(ev); }
        else if (ev.type === "error") { $("steps").insertAdjacentHTML("beforeend", `<li style="color:var(--color-bad)">${esc(ev.text)}</li>`); }
      }
    }
  } catch (e) {
    $("steps").insertAdjacentHTML("beforeend", `<li style="color:var(--color-bad)">Request failed: ${esc(e.message)}</li>`);
  } finally { $("go").disabled = false; }
}

const bandClass = (b) => ({ announced: "bad", "very high": "bad", high: "warn", elevated: "warn", low: "ok" }[b] || "muted");
const bandColor = (b) => ({ ok: "var(--color-ok)", warn: "var(--color-warn)", bad: "var(--color-bad)" }[bandClass(b)] || "var(--color-fg-muted)");

function render(r) {
  const { entity: e, result: s, data: d, actions: a } = r;
  const kpi = (label, value, max, note) => `<div class="sd-card"><p class="sd-kpi-label">${label}</p><div class="sd-kpi-value">${value}${max ? `<span class="sd-muted" style="font-size:15px"> / ${max}</span>` : ""}</div>${note ? `<p class="sd-kpi-note">${note}</p>` : ""}</div>`;
  const links = [e.domain && `https://${e.domain}`, d.tvl_source, d.token_source, e.twitter && `https://x.com/${e.twitter}`, d.rootdata_url].filter(Boolean);
  const facts = [
    ["TVL", money(d.tvl)], ["Below peak TVL", pct(d.drawdown)], ["TVL change, 90 days", d.tvl_chg90 == null ? "—" : `${d.tvl_chg90 > 0 ? "+" : ""}${pct(d.tvl_chg90)}`],
    [d.revenue_label ? d.revenue_label[0].toUpperCase() + d.revenue_label.slice(1) + " / yr" : "Revenue / yr", d.has_revenue_data ? money(d.revenue_ann) : "not tracked"],
    ["Revenue a year earlier", d.revenue_ann_1y_ago ? money(d.revenue_ann_1y_ago) : "—"],
    ...(d.volume_ann != null ? [[(d.volume_label || "Volume").replace(/^./, (c) => c.toUpperCase()) + " / yr", money(d.volume_ann)], ["Volume, last 30 days", money(d.volume_30d)], ["Volume a year earlier", d.volume_ann_1y_ago ? money(d.volume_ann_1y_ago) : "—"]] : []),
    ["Token market cap", money(d.mcap)],
    ["Token below 1-year high", pct(d.price_1y_high_drawdown)], ["Token change, 90 days", d.price_chg90 == null ? "—" : pct(d.price_chg90)],
    ["Raised (known)", s.runway ? `$${s.runway.total_m}M, last ${s.runway.last_raise}` : d.total_raised_m ? `$${d.total_raised_m.toFixed(1)}M (no dates)` : "—"],
    ["X last post", r.activity.last_post_days == null ? "—" : `${r.activity.last_post_days} days ago`], ["X posts, 30 days", r.activity.posts_30d ?? "—"],
  ];
  $("report").innerHTML = `
    <section class="sd-card">
      <div class="sd-row" style="gap:12px">${logo(e.logo, "sd-logo lg")}<div><p class="sd-eyebrow" style="margin:0">${esc([e.kind === "chain" ? "Chain" : e.category, (e.chains || []).slice(0, 4).join(", ")].filter(Boolean).join(" · "))}</p>
      <h2 style="font-family:var(--font-anthropic-serif);font-weight:400;font-size:26px;margin:0">${esc(e.name)}</h2></div></div>
      <div class="sd-row" style="margin-top:12px">${links.map((u) => safeUrl(u) ? `<a class="sd-btn" href="${safeUrl(u)}" target="_blank" rel="noopener">${esc(new URL(u).hostname.replace("www.", ""))}</a>` : "").join("")}</div>
    </section>
    ${r.example ? `<div class="sd-banner muted"><span><b>${esc(r.example.title)}</b> (${esc(r.example.generated)}). ${esc(r.example.note)}</span></div>` : ""}
    ${r.notes.filter((n) => /failed|error|declined/i.test(n)).map((n) => `<div class="sd-banner bad"><b>Step failed:</b> ${esc(n)}</div>`).join("")}
    ${s.announced ? `<div class="sd-banner bad"><b>Shutdown announced.</b> See the checklist below.</div>` : ""}
    <div class="sd-kpis">
      <div class="sd-card" style="color:${bandColor(s.band)}"><p class="sd-kpi-label">Shutdown risk</p><div class="sd-kpi-value">${s.score}<span class="sd-muted" style="font-size:15px"> / ${s.max}</span></div>
        <div class="sd-bar"><i style="width:${s.pct}%"></i></div><p class="sd-kpi-note"><span class="sd-pill ${bandClass(s.band)}">${esc(s.band)}</span>${s.max < 100 ? ` <span title="Blocks without data are left out of the maximum">${s.pct}% of what could be scored</span>` : ""}</p></div>
      ${s.block_max.numbers ? kpi("Numbers", s.blocks.numbers, s.block_max.numbers, s.block_max.numbers < 60 ? "volume only — on-chain numbers weigh little" : d.volume_ann != null ? "TVL, revenue, volume, token, age" : "TVL, revenue, token, age") : kpi("Numbers", "—", null, "no TVL or token data — left out of the maximum")}
      ${s.block_max.runway ? kpi("Runway", s.blocks.runway, 15, `${Math.round(s.runway.used * 100)}% of expected runway used`) : kpi("Runway", "—", null, "no dated raise — left out of the maximum")}
      ${kpi("Events", s.blocks.events, 25, `${r.events.length} event${r.events.length === 1 ? "" : "s"} found`)}
    </div>
    ${r.charts && (r.charts.tvl.series.length || r.charts.second) ? `<section class="sd-split">
      ${r.charts.tvl.series.length ? `<div class="sd-card"><h2>Total value locked</h2><p class="sd-sub">Daily, in US dollars${chartMarks(r).length ? ". Dashed lines mark shutdown-related events" : ""}.${safeUrl(r.charts.tvl.source) ? ` <a href="${safeUrl(r.charts.tvl.source)}" target="_blank" rel="noopener">DefiLlama</a>` : ""}</p><div class="sd-chart" id="ch-tvl"></div></div>` : ""}
      ${r.charts.second ? `<div class="sd-card"><h2>${esc(r.charts.second.metric)}${r.charts.second.kind === "bar" ? " per month" : ""}</h2><p class="sd-sub">${esc(r.charts.second.why)}${safeUrl(r.charts.second.source) ? ` <a href="${safeUrl(r.charts.second.source)}" target="_blank" rel="noopener">source</a>` : ""}</p><div class="sd-chart" id="ch-2"></div></div>` : ""}
    </section>` : ""}
    ${r.summary ? `<section class="sd-card"><h2>Summary</h2><p class="sd-summary">${esc(r.summary)}</p></section>` : ""}
    <section class="sd-card"><h2>What drives the score</h2><p class="sd-sub">Every point comes from a rule in code; links show where each number came from.</p>
      <table class="sd-table"><thead><tr><th>Points</th><th>Block</th><th>Signal</th><th>Source</th></tr></thead><tbody>
      ${s.drivers.map((x) => `<tr><td class="sd-num">${x.points > 0 ? "+" : ""}${x.points}</td><td>${esc(x.block)}</td><td>${esc(x.text)}</td><td>${safeUrl(x.source) ? `<a href="${safeUrl(x.source)}" target="_blank" rel="noopener">link</a>` : ""}</td></tr>`).join("")}
      </tbody></table></section>
    <div class="sd-split">
      <section class="sd-card sd-ev-card"><h2>Events</h2><p class="sd-sub">X posts are classified by Sonnet and kept only if the quote appears word-for-word in the post. Exploits also come from DefiLlama's hacks list.</p>
        ${r.events.length ? r.events.map((ev) => `<div class="sd-ev"><div class="sd-row"><b>${esc(ev.type.replace(/_/g, " "))}</b><span class="sd-muted">${esc(ev.date || "")}</span>
          ${ev.official ? '<span class="sd-pill ok">official</span>' : ev.security ? '<span class="sd-pill warn">security</span>' : `<span class="sd-chip">${esc(ev.via)}</span>`}
          <span class="sd-chip">${esc(ev.confidence)}</span></div><p class="sd-quote">“${esc(ev.quote)}”</p>
          <p class="sd-muted" style="margin:4px 0 0">@${esc(ev.author)} ${safeUrl(ev.source) ? `· <a href="${safeUrl(ev.source)}" target="_blank" rel="noopener">source</a>` : ""}</p></div>`).join("") : noEvents(r)}
      </section>
      <section class="sd-card"><h2>Key facts</h2><table class="sd-table"><tbody>${facts.map(([k, v]) => `<tr><td class="sd-muted">${esc(k)}</td><td class="sd-num" style="text-align:right">${esc(v)}</td></tr>`).join("")}</tbody></table></section>
    </div>
    ${(a.swap.chains.length || a.swap.solana || a.checklist.length) ? `<section class="sd-card"><h2>What you can do</h2><p class="sd-sub">Options, not advice.${a.swap.chains.length ? ` The swap runs on Uniswap from your own wallet; you confirm every transaction there.` : ""}</p>
      <div class="${a.swap.chains.length && a.checklist.length ? "sd-act" : ""}">
        ${a.swap.chains.length ? `<div id="swap-box"></div>` : a.swap.solana ? `<p><a class="sd-btn primary" href="${safeUrl(a.swap.solana)}" target="_blank" rel="noopener">Swap ${esc(a.swap.symbol)} to USDC on Jupiter (Solana)</a></p>` : ""}
        ${a.checklist.length ? `<ol class="sd-checklist">${a.checklist.map((x) => `<li>${esc(x.step)}${safeUrl(x.link) ? ` — <a href="${safeUrl(x.link)}" target="_blank" rel="noopener">open</a>` : ""}</li>`).join("")}</ol>` : ""}
      </div>
    </section>` : ""}
    ${r.posts_reviewed && r.posts_reviewed.length ? `<section class="sd-card"><details><summary><b>Posts reviewed (${r.posts_reviewed.length})</b> <span class="sd-muted">— what passed the filter and how Sonnet labelled each</span></summary>
      <table class="sd-table" style="margin-top:8px"><thead><tr><th>Date</th><th>Author</th><th>Post</th><th>Verdict</th></tr></thead><tbody>
      ${r.posts_reviewed.map((p) => `<tr><td class="sd-num">${esc(p.date || "")}</td><td>${/\s/.test(p.author) ? "" : "@"}${esc(p.author)}${p.official ? ' <span class="sd-pill ok">official</span>' : ""}</td>
        <td>${esc(p.text)}${safeUrl(p.url) ? ` <a href="${safeUrl(p.url)}" target="_blank" rel="noopener">open</a>` : ""}</td>
        <td>${p.verdict ? `${esc(p.verdict.type === "none" ? "no risk event" : p.verdict.type.replace(/_/g, " "))}${p.verdict.about_project ? "" : " (other project)"}${p.verdict.dropped ? `<br><span style="color:var(--color-bad)">${esc(p.verdict.dropped)}</span>` : ""}` : '<span class="sd-muted">not classified</span>'}</td></tr>`).join("")}
      </tbody></table></details></section>` : ""}
    <section class="sd-card"><h2>Data sources</h2>
      <div class="sd-row" style="margin-bottom:8px"><span class="sd-muted">Data found:</span>${["TVL", "revenue", ...(s.coverage.includes("volume") ? ["volume"] : []), "token", "raises", "X", "RootData"].map((k) => `<span class="sd-pill ${s.coverage.includes(k) ? "ok" : "muted"}">${k}</span>`).join("")}</div>
      ${r.notes.length ? `<ul class="sd-foot" style="margin:8px 0 0;padding-left:1.2em">${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
    </section>`;
  $("report").hidden = false;
  if (r.charts && window.d3) {
    if ($("ch-tvl")) sdLineChart($("ch-tvl"), r.charts.tvl.series, "TVL", { marks: chartMarks(r) });
    const c2 = r.charts.second;
    if (c2 && $("ch-2")) c2.kind === "bar" ? sdBarChart($("ch-2"), c2.data, c2.metric) : sdLineChart($("ch-2"), c2.data, c2.metric, { price: true });
  }
  if ($("swap-box") && window.mountSwap) mountSwap($("swap-box"), a.swap, () => CONFIG.uniswap);
  $("report").scrollIntoView({ behavior: "smooth", block: "start" });
}

function noEvents(r) {
  const xChecked = (r.result.coverage || []).includes("X") || (r.posts_reviewed || []).length > 0;
  const n = (r.posts_reviewed || []).length;
  const checks = [["Shutdown or wind-down posts", xChecked], ["Governance wind-down votes", xChecked], ["Exploits and hacks", true],
    ["Exchange delistings", xChecked], ["Layoffs or team exits", xChecked], ["DefiLlama shutdown notes", true]];
  return `<div class="sd-clear">
    <div class="sd-clear-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg></div>
    <h3>No warning signs found</h3>
    <p>${n ? `${n} post${n === 1 ? "" : "s"} reviewed; none described a shutdown, exploit or similar event for this project.` : xChecked ? "Nothing on X mentioned this project together with shutdown or exploit words." : "X was not searched for this project, so only DefiLlama's hacks list and notes were checked."}</p>
    <div class="sd-checks">${checks.map(([t, on]) => `<span class="${on ? "" : "off"}">${esc(t)}</span>`).join("")}</div>
  </div>`;
}

function chartMarks(r) {
  const label = { official_sunset: "Shutdown", wind_down_vote: "Wind-down vote", exploit: "Exploit" };
  const seen = new Set();
  return (r.events || []).filter((e) => label[e.type] && e.date && !seen.has(e.type) && seen.add(e.type)).map((e) => ({ date: e.date, t: label[e.type] }));
}

// ---- pre-made report (projects in the repo's shutdown list) ----------------
function renderPremade(ev) {
  const e = ev.entity, rep = ev.report || {}, sh = rep.shutdown || {}, p = rep.profile || {};
  const link = (u, t) => safeUrl(u) ? `<a href="${safeUrl(u)}" target="_blank" rel="noopener">${esc(t)}</a>` : "";
  const section = (title, body) => body ? `<section class="sd-card"><h2>${title}</h2>${body}</section>` : "";
  const para = (t) => t ? `<p class="sd-summary">${esc(t)}</p>` : "";
  $("report").innerHTML = `
    <section class="sd-card">
      <div class="sd-row" style="gap:12px">${logo(e.logo, "sd-logo lg")}<div><p class="sd-eyebrow" style="margin:0">${esc([sh.category, sh.chain].filter((x) => x && x !== "—").join(" · "))}</p>
      <h2 style="font-family:var(--font-anthropic-serif);font-weight:400;font-size:26px;margin:0">${esc(rep.project || e.name)}</h2></div></div>
      <div class="sd-row" style="margin-top:12px">${[p.website, sh.link, p.withdrawGuide, p.metricsLink].filter((u) => safeUrl(u)).map((u) => `<a class="sd-btn" href="${safeUrl(u)}" target="_blank" rel="noopener">${esc(new URL(u).hostname.replace("www.", ""))}</a>`).join("")}</div>
    </section>
    <div class="sd-banner bad"><span><b>Shutdown announced${sh.announced && sh.announced !== "—" ? " " + esc(sh.announced) : ""}.</b> ${sh.closing && sh.closing !== "—" ? "Closing / deadline: " + esc(sh.closing) + "." : ""}</span>
      ${link(sh.link, sh.linkKind ? (/^official/i.test(sh.linkKind) ? sh.linkKind : `Official ${sh.linkKind}`) : "Announcement")}</div>
    <div class="sd-kpis">
      <div class="sd-card" style="color:var(--color-bad)"><p class="sd-kpi-label">Shutdown risk</p><div class="sd-kpi-value">100<span class="sd-muted" style="font-size:15px"> / 100</span></div><div class="sd-bar"><i style="width:100%"></i></div><p class="sd-kpi-note"><span class="sd-pill bad">announced</span></p></div>
      <div class="sd-card"><p class="sd-kpi-label">Announced</p><div class="sd-kpi-value" style="font-size:22px">${esc(sh.announced || "—")}</div>${sh.announcedNote ? `<p class="sd-kpi-note">${esc(sh.announcedNote)}</p>` : ""}</div>
      <div class="sd-card"><p class="sd-kpi-label">Closing / deadline</p><p class="sd-summary" style="font-size:14px">${esc(sh.closing || "—")}</p></div>
    </div>
    <p class="sd-foot" style="margin:0">Pre-made report from the repo's shutdown list (site/data). <button class="sd-btn" id="live">Run a live check anyway</button></p>
    ${rep.complete ? "" : `<div class="sd-banner muted">The full write-up for this project hasn't been added yet; showing the list entry only.</div>`}
    ${section("What happened", para(p.summary) + (p.reason ? `<p class="sd-sub" style="margin:8px 0 0">Why</p>${para(p.reason)}` : ""))}
    ${section("What you should do", para(p.userAction) + (p.continues ? `<p class="sd-sub" style="margin:8px 0 0">What keeps running</p>${para(p.continues)}` : "") + (p.withdrawNote ? `<p class="sd-note sd-muted">${esc(p.withdrawNote)}</p>` : ""))}
    ${rep.steps && rep.steps.length ? section("Withdrawal steps", rep.steps.map((g) => `<p class="sd-sub" style="margin:8px 0 4px"><b>${esc(g.group)}</b></p><ol class="sd-checklist">${g.items.map((s) => `<li>${esc(s.text)}${safeUrl(s.link) ? ` — ${link(s.link, "source")}` : ""}</li>`).join("")}</ol>`).join("")) : ""}
    <div class="sd-split">
      ${rep.events && rep.events.length ? section("Timeline", `<table class="sd-table"><tbody>${rep.events.map((x) => `<tr><td class="sd-num">${esc(x.date)}</td><td>${esc(x.event)}${safeUrl(x.link) ? ` — ${link(x.link, "source")}` : ""}</td></tr>`).join("")}</tbody></table>`) : ""}
      ${rep.facts && rep.facts.length ? section("Figures the project stated", `<table class="sd-table"><tbody>${rep.facts.map((f) => `<tr><td class="sd-muted">${esc(f.label)}${f.note ? `<br><span style="font-size:12px">${esc(f.note)}</span>` : ""}</td><td class="sd-num" style="text-align:right">${esc(f.value)}${safeUrl(f.link) ? `<br>${link(f.link, "source")}` : ""}</td></tr>`).join("")}</tbody></table>`) : ""}
    </div>`;
  $("live").onclick = () => score(e, true);
  $("report").hidden = false;
  $("report").scrollIntoView({ behavior: "smooth", block: "start" });
}

$("ex-barter").onclick = async () => {
  $("identify").innerHTML = ""; $("progress").hidden = true;
  try { render(await fetch("examples/barterswap-superposition.json").then((r) => r.json())); }
  catch (e) { $("identify").innerHTML = `<div class="sd-banner bad">Could not load the example (${esc(e.message)})</div>`; }
};

