// Shutdown risk agent — test UI. Plain JS, no build step.
const $ = (id) => document.getElementById(id);
const { esc, money, logo } = SR;
const API = SR.API;
const keys = () => ({ x_handle: $("handle").value.trim() });

let timer, items = [], active = -1;
function optionRow(e, i) {
  const meta = e.kind === "chain" ? "Chain" : [e.category, e.chains && e.chains.length ? `${e.chains.length} chain${e.chains.length > 1 ? "s" : ""}` : ""].filter(Boolean).join(", ");
  const badge = e.kind === "report" ? ` <span class="sd-pill bad">Shutdown report</span>` : e.dead ? ' <span class="sd-pill muted">flagged dead</span>' : "";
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
    try { const r = await fetch(API + "/api/search?q=" + encodeURIComponent(q)).then((r) => r.json()); items = r.items || []; active = -1; renderDrop(); }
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
  try { r = await fetch(API + "/api/identify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }).then((r) => r.json()); }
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
      `<button class="sd-option" data-i="${i}">${logo(o.logo)}<span><b>${esc(o.name)}</b>${o.symbol ? ` <span class="sd-muted">${esc(o.symbol)}</span>` : ""}<br><span class="sd-muted">${esc([o.kind === "token" ? "Token (CoinGecko)" : o.category, o.domain].filter(Boolean).join(", "))}</span></span></button>`).join("")}
      ${r.fallback ? `<button class="sd-option" data-fb="1"><span class="sd-logo"></span><span><b>None of these</b><br><span class="sd-muted">Score ${esc(r.fallback.domain || "")} in limited mode</span></span></button>` : ""}</div>`;
    box.querySelectorAll(".sd-option").forEach((b) => (b.onclick = () => { box.innerHTML = ""; score(b.dataset.fb ? r.fallback : r.options[+b.dataset.i]); }));
    return;
  }
  box.innerHTML = `<div class="sd-banner bad"><span>${esc(r.message || "Not found.")}</span></div>
    <div class="sd-row" style="margin-top:8px"><input class="sd-input" id="site" placeholder="https://project.xyz" style="flex:1 1 280px"><button class="sd-btn primary" id="site-go">Look up website</button></div>`;
  $("site-go").onclick = () => { const v = $("site").value.trim(); if (v) { $("q").value = v; identify(); } };
}


// ---- score: stream progress, then render the report -------------------------
async function score(entity, live = false, fresh = false) {
  $("report").hidden = true; $("progress").hidden = false; $("progress-title").textContent = `${live ? "Live check: " : "Scoring "}${entity.name}…`;
  $("steps").innerHTML = "";
  $("go").disabled = true;
  const done = () => $("steps").querySelectorAll("li").forEach((li) => li.classList.add("done"));
  await SR.stream(entity, { live, fresh, ...keys() }, {
    step: (t) => { done(); $("steps").insertAdjacentHTML("beforeend", `<li>${esc(t)}</li>`); },
    result: (ev) => { if (ev.cached_at) $("progress").hidden = true; else { $("progress-title").textContent = `Done in ${ev.seconds}s`; done(); } SR.render(ev, $("report"), { onFresh: (en) => score(en, false, true) }); },
    premade: (ev) => { $("progress").hidden = true; SR.renderPremade(ev, $("report"), (e) => score(e, true)); },
    error: (t) => $("steps").insertAdjacentHTML("beforeend", `<li style="color:var(--color-bad)">${esc(t)}</li>`),
  });
  $("go").disabled = false;
}

$("ex-barter").onclick = async () => {
  $("identify").innerHTML = ""; $("progress").hidden = true;
  try { SR.render(await fetch("examples/barterswap-superposition.json").then((r) => r.json()), $("report")); }
  catch (e) { $("identify").innerHTML = `<div class="sd-banner bad">Could not load the example (${esc(e.message)})</div>`; }
};
