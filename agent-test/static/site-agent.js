// Shutdown-risk agent inside the main site (site/). Adds three entry points and a #check view:
//  1. "All shutdowns" search: when the list has no (or few) matches, a row offers a risk check for the query
//  2. a floating button, always in the bottom-right corner (except on the check page itself)
// Projects that are in the shutdown list always open their pre-rendered page instead of a live check.
(function () {
  const ASSETS = (window.AGENT_ASSETS || "agent/");
  const { esc, money, logo } = SR;
  const API = SR.API;

  function whenReady(fn) {
    const t = setInterval(() => { if (document.getElementById("list") && window.sdOpen) { clearInterval(t); fn(); } }, 100);
  }

  // ---- shared search dropdown -------------------------------------------------
  function attachSearch(input, drop, onPick, onEnter) {
    let timer, items = [], active = -1;
    const row = (e, i) => {
      const meta = e.kind === "chain" ? "Chain" : [e.category, e.chains && e.chains.length ? `${e.chains.length} chain${e.chains.length > 1 ? "s" : ""}` : ""].filter(Boolean).join(", ");
      const badge = e.kind === "report" ? ' <span class="sd-pill bad">shutdown announced</span>' : "";
      const right = e.kind === "report" ? (e.announced ? esc(e.announced) : "") : e.tvl ? "TVL " + money(e.tvl) : "";
      return `<div class="sd-opt" role="option" data-i="${i}" aria-selected="${i === active}">${logo(e.logo)}<span><b>${esc(e.name)}</b>${e.symbol ? ` <span class="sd-muted">${esc(e.symbol)}</span>` : ""}${badge}</span><span class="meta">${esc(meta)}<br>${right}</span></div>`;
    };
    const draw = () => {
      if (!items.length) { drop.hidden = true; input.setAttribute("aria-expanded", "false"); return; }
      drop.innerHTML = items.map(row).join(""); drop.hidden = false; input.setAttribute("aria-expanded", "true");
      drop.querySelectorAll(".sd-opt").forEach((el) => (el.onmousedown = (ev) => { ev.preventDefault(); const e = items[+el.dataset.i]; items = []; draw(); onPick(e); }));
    };
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2) { items = []; draw(); return; }
      timer = setTimeout(async () => {
        try { items = ((await fetch(API + "/api/search?q=" + encodeURIComponent(q)).then((r) => r.json())).items || []).slice(0, 8); active = -1; draw(); }
        catch { items = []; draw(); }
      }, 200);
    });
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowDown" && items.length) { active = Math.min(active + 1, items.length - 1); draw(); ev.preventDefault(); }
      else if (ev.key === "ArrowUp" && items.length) { active = Math.max(active - 1, 0); draw(); ev.preventDefault(); }
      else if (ev.key === "Enter") { ev.preventDefault(); const e = active >= 0 && items[active]; items = []; draw(); e ? onPick(e) : onEnter(input.value.trim()); }
      else if (ev.key === "Escape") { items = []; draw(); }
    });
    input.addEventListener("blur", () => setTimeout(() => { items = []; draw(); }, 150));
  }

  // ---- the #check view ----------------------------------------------------------
  let view, box, progress;
  function buildView() {
    const list = document.getElementById("list");
    view = document.createElement("div");
    view.className = "sd-view ag-view"; view.id = "check"; view.hidden = true;
    view.innerHTML = `
      <button type="button" class="sd-back ag-back">← All shutdowns</button>
      <header class="sd-head">
        <p class="sd-eyebrow">Shutdown risk check</p>
        <h1>Is a protocol at risk of shutting down?</h1>
        <p class="sd-lede">On-chain data, funding runway and recent news, scored by rules you can inspect. Projects that already announced a shutdown open their own page</p>
      </header>
      <section class="sd-card">
        <div class="sd-row">
          <div class="ag-search-wrap"><input class="sd-input" id="ag-q" placeholder="Protocol name, ticker or website" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="ag-drop"><div class="sd-drop" id="ag-drop" role="listbox" hidden></div></div>
          <button class="sd-btn primary" id="ag-go">Check</button>
        </div>
        <p class="sd-foot" style="margin:8px 0 0">Example <button class="sd-btn" id="ag-ex">BarterSwap Superposition</button></p>
        <div id="ag-identify" style="margin-top:12px"></div>
      </section>
      <section class="sd-card" id="ag-progress" hidden><h2 id="ag-ptitle">Working…</h2><ol class="sd-steps-log" id="ag-steps"></ol></section>
      <div class="ag-report" id="ag-report" hidden></div>`;
    list.parentNode.insertBefore(view, list.nextSibling);
    box = view.querySelector("#ag-report"); progress = view.querySelector("#ag-progress");
    attachSearch(view.querySelector("#ag-q"), view.querySelector("#ag-drop"), pick, identify);
    view.querySelector("#ag-go").onclick = () => identify(view.querySelector("#ag-q").value.trim());
    view.querySelector(".ag-back").onclick = () => { hideCheck(); window.sdClose(); };
    view.querySelector("#ag-ex").onclick = async () => {
      setHash("example");
      view.querySelector("#ag-identify").innerHTML = ""; progress.hidden = true;
      try { SR.render(await fetch(ASSETS + "examples/barterswap-superposition.json").then((r) => r.json()), box); }
      catch (e) { view.querySelector("#ag-identify").innerHTML = `<div class="sd-banner bad">Could not load the example (${esc(e.message)})</div>`; }
    };
  }

  function setHash(q) { history.replaceState(null, "", "#check" + (q ? "/" + encodeURIComponent(q) : "")); }

  function showCheck(q, opts = {}) {
    document.querySelectorAll(".sd-view-list, .sd-view-project").forEach((el) => (el.hidden = true));
    view.hidden = false; floatHide();
    if (!opts.keepHash) setHash(q);
    const inp = view.querySelector("#ag-q");
    if (q != null) inp.value = q;
    view.scrollIntoView({ block: "start" });
    if (q && opts.run) identify(q); else if (!q) inp.focus();
  }
  function hideCheck() { if (view) view.hidden = true; if (fl) fl.hidden = false; }

  function openListed(name) { hideCheck(); window.sdOpen(name); }

  function pick(e) {
    view.querySelector("#ag-q").value = e.name;
    view.querySelector("#ag-identify").innerHTML = "";
    if (e.kind === "report") return openListed(e.name);
    run(e);
  }

  async function identify(text) {
    if (!text) return;
    setHash(text);
    const out = view.querySelector("#ag-identify");
    out.innerHTML = `<p class="sd-muted">Looking up “${esc(text)}”…</p>`;
    let r;
    try { r = await fetch(API + "/api/identify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }).then((x) => x.json()); }
    catch { out.innerHTML = `<div class="sd-banner bad">The risk check is unavailable right now</div>`; return; }
    if (r.status === "found") { out.innerHTML = ""; return pick(r.entity); }
    if (r.status === "limited") {
      out.innerHTML = `<div class="sd-banner muted"><span>${esc(r.message)}</span><button class="sd-btn primary" id="ag-lim">Check anyway</button></div>`;
      out.querySelector("#ag-lim").onclick = () => { out.innerHTML = ""; run(r.entity); };
      return;
    }
    if (r.status === "ambiguous" && r.options.length === 1 && !r.fallback) { out.innerHTML = ""; return pick(r.options[0]); }
    if (r.status === "ambiguous") {
      out.innerHTML = `<div class="sd-banner"><span>${esc(r.message)}</span></div><div class="sd-options">${r.options.map((o, i) =>
        `<button class="sd-option" data-i="${i}">${logo(o.logo)}<span><b>${esc(o.name)}</b>${o.kind === "report" ? ' <span class="sd-pill bad">shutdown announced</span>' : ""}<br><span class="sd-muted">${esc([o.kind === "token" ? "Token (CoinGecko)" : o.category, o.domain].filter(Boolean).join(", "))}</span></span></button>`).join("")}
        ${r.fallback ? `<button class="sd-option" data-fb="1"><span class="sd-logo"></span><span><b>None of these</b><br><span class="sd-muted">Check ${esc(r.fallback.domain || "")} in limited mode</span></span></button>` : ""}</div>`;
      out.querySelectorAll(".sd-option").forEach((b) => (b.onclick = () => { out.innerHTML = ""; b.dataset.fb ? run(r.fallback) : pick(r.options[+b.dataset.i]); }));
      return;
    }
    out.innerHTML = `<div class="sd-banner bad"><span>${esc(r.message || "Not found. Try the website")}</span></div>
      <div class="sd-row" style="margin-top:8px"><input class="sd-input" id="ag-site" placeholder="https://project.xyz" style="flex:1 1 280px"><button class="sd-btn primary" id="ag-site-go">Look up website</button></div>`;
    out.querySelector("#ag-site-go").onclick = () => { const v = out.querySelector("#ag-site").value.trim(); if (v) { view.querySelector("#ag-q").value = v; identify(v); } };
  }

  async function run(entity, live = false, fresh = false) {
    setHash(entity.name);
    box.hidden = true; progress.hidden = false;
    const steps = view.querySelector("#ag-steps"), title = view.querySelector("#ag-ptitle");
    title.textContent = `Checking ${entity.name}…`; steps.innerHTML = "";
    const done = () => steps.querySelectorAll("li").forEach((li) => li.classList.add("done"));
    await SR.stream(entity, { live, fresh }, {
      step: (t) => { done(); steps.insertAdjacentHTML("beforeend", `<li>${esc(t)}</li>`); },
      result: (ev) => { if (ev.cached_at) progress.hidden = true; else { title.textContent = `Done in ${ev.seconds}s`; done(); } SR.render(ev, box, { onFresh: (en) => run(en, false, true) }); },
      premade: (ev) => { progress.hidden = true; openListed(ev.report.project); },
      error: (t) => steps.insertAdjacentHTML("beforeend", `<li style="color:var(--color-bad)">${esc(t)}</li>`),
    });
  }

  // ---- 1. search fallback in "All shutdowns" ---------------------------------------
  function hookTable() {
    const tb = document.querySelector('#all .sd-table[data-source="shutdowns"] tbody');
    if (!tb) return;
    const add = () => {
      const q = ((window.sdState && window.sdState.q) || "").trim();
      if (q.length < 2 || tb.querySelector(".ag-fallback")) return;
      const empty = tb.querySelector("td.sd-empty");
      if (empty) empty.textContent = `No shutdown announced for “${q}” in this list.`;
      const tr = tb.insertRow(); tr.className = "ag-fallback";
      const td = tr.insertCell(); td.colSpan = 7;
      td.innerHTML = `<button type="button" class="ag-fallback-btn"><span class="ag-spark" aria-hidden="true">◆</span><span>${empty ? "Check shutdown risk for" : "Not here? Check shutdown risk for"} <b>${esc(q)}</b></span><span class="sd-muted">runway, volume, news</span><span aria-hidden="true">→</span></button>`;
      td.querySelector("button").onclick = () => showCheck(q, { run: true });
    };
    new MutationObserver(add).observe(tb, { childList: true });
    add();
  }

  // ---- 2. floating button ---------------------------------------------------------------
  let fl;
  function floatBuild() {
    fl = document.createElement("div"); fl.className = "ag-float"; fl.hidden = true;
    fl.innerHTML = `
      <button type="button" class="ag-float-pill"><span class="ag-float-icon" aria-hidden="true"><svg width="24" height="24" viewBox="0 -1 24 24" fill="none"><path d="M4 14A8 8 0 0 1 8 7.07" stroke="var(--color-ok)" stroke-width="2.6"/><path d="M8.6 6.75A8 8 0 0 1 15.4 6.75" stroke="var(--color-warn)" stroke-width="2.6"/><path d="M16 7.07A8 8 0 0 1 20 14" stroke="var(--color-bad)" stroke-width="2.6"/><g class="ag-needle"><path d="M12 14L15.9 9.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="14" r="2" fill="currentColor"/></g></svg></span><span class="ag-float-text"><b>Is a protocol at risk?</b><span>Check its shutdown risk</span></span></button>
      <div class="ag-float-panel" hidden>
        <div class="sd-row" style="justify-content:space-between"><b>Is a protocol at risk?</b><button type="button" class="ag-x" aria-label="Close">×</button></div>
        <p class="sd-sub" style="margin:4px 0 8px">On-chain data and news, scored in seconds</p>
        <div class="ag-search-wrap"><input class="sd-input" placeholder="Name or website" autocomplete="off" role="combobox" aria-expanded="false"><div class="sd-drop ag-drop-up" role="listbox" hidden></div></div>
      </div>`;
    document.body.append(fl);
    fl.hidden = false;
    const panel = fl.querySelector(".ag-float-panel"), pill = fl.querySelector(".ag-float-pill"), inp = fl.querySelector("input");
    pill.onclick = () => { pill.hidden = true; panel.hidden = false; inp.focus(); };
    fl.querySelector(".ag-x").onclick = () => { panel.hidden = true; pill.hidden = false; };
    attachSearch(inp, fl.querySelector(".sd-drop"), (e) => { panel.hidden = true; pill.hidden = false; showCheck(e.name, { keepHash: false }); pick(e); },
      (q) => { panel.hidden = true; pill.hidden = false; showCheck(q, { run: true }); });
    const update = () => {
      fl.hidden = !!(view && !view.hidden);  // everywhere except the check page
    };
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("hashchange", update);
    document.addEventListener("click", () => setTimeout(update, 0));
  }
  function floatHide() { if (fl) fl.hidden = true; }

  // ---- routing ---------------------------------------------------------------------------
  function route() {
    const h = decodeURIComponent(location.hash || "");
    if (h.startsWith("#check")) {
      const q = h.slice(7);
      if (q === "example") { showCheck("", { keepHash: true }); view.querySelector("#ag-ex").click(); }
      else showCheck(q, { keepHash: true, run: !!q });
    } else hideCheck();
  }

  whenReady(() => {
    buildView(); hookTable(); floatBuild();
    // The site's own "← All shutdowns" and project links hide the list/project views; keep #check hidden then too.
    document.addEventListener("click", (ev) => { if (ev.target.closest && (ev.target.closest("[data-open]") || ev.target.closest(".sd-back:not(.ag-back)"))) hideCheck(); });
    window.addEventListener("hashchange", route);
    route();
  });
})();
