// Empty chart: a faint ghost of the chart it replaces, with a small centred label. Shared by the site and the agent.
window.sdVoidChart = window.sdVoidChart || function (el, opts) {
  opts = opts || {};
  const W = el.clientWidth || 320, H = 220, m = { t: 12, r: 8, b: 22, l: 8 };
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("height", H); svg.setAttribute("aria-hidden", "true");
  svg.classList.add("sd-void-svg");
  const add = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); svg.append(n); return n; };
  for (let i = 0; i < 4; i++) { const y = m.t + i * (H - m.t - m.b) / 3; add("line", { x1: m.l, x2: W - m.r, y1: y, y2: y, class: "sd-void-grid" }); }
  const n = 24, base = H - m.b, top = m.t + 30;
  const ys = Array.from({ length: n }, (_, i) => base - (base - top) * (0.3 + 0.35 * i / n + 0.12 * Math.sin(i / 1.7) + 0.07 * Math.sin(i / 0.9 + 1)));
  const x = (i) => m.l + i * (W - m.l - m.r) / (n - 1);
  if (opts.kind === "bar") {
    const bw = (W - m.l - m.r) / n * 0.7;
    ys.forEach((y, i) => add("rect", { x: x(i) - bw / 2, y, width: bw, height: base - y, rx: 2, class: "sd-void-bar" }));
  } else {
    const d = ys.map((y, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y.toFixed(1)}`).join("");
    add("path", { d: `${d}L${x(n - 1)},${base}L${x(0)},${base}Z`, class: "sd-void-area" });
    add("path", { d, class: "sd-void-line" });
  }
  const box = document.createElement("div"); box.className = "sd-void";
  const card = document.createElement("div"); card.className = "sd-void-card";
  card.innerHTML = `<span class="sd-void-icon" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/><path d="M3 3l18 18"/></svg></span><span><b></b><small></small></span>`;
  card.querySelector("b").textContent = opts.title || "No data";
  card.querySelector("small").textContent = opts.text || "";
  box.append(svg, card);
  el.replaceChildren(box);
};

// Charts in the main site's style (site/page.html: sdLineChart, p-feeChart) — same d3 version, sizes, classes and tokens.
(function () {
  const color = () => getComputedStyle(document.documentElement).getPropertyValue("--dash-series-1").trim() || "#3f6fd8";
  const money = (v) => (v == null || isNaN(v) ? "—" : d3.format("$.3~s")(v).replace("G", "B"));
  const price = (v) => (v == null ? "—" : v >= 1 ? d3.format("$,.2f")(v) : d3.format("$.3~g")(v));
  const fmtDate = (d) => d3.utcFormat("%b %-d, %Y")(d);
  const fmtMonth = (k) => d3.utcFormat("%b %Y")(d3.utcParse("%Y-%m")(k));
  function empty(el, text) { const p = document.createElement("p"); p.className = "sd-empty"; p.textContent = text; el.append(p); }
  function tipAt(tip, el, ev, W, text) {
    const [px, py] = d3.pointer(ev, el);
    tip.hidden = false; tip.textContent = text;
    tip.style.left = Math.min(Math.max(0, px + 10), Math.max(0, W - tip.offsetWidth)) + "px";
    tip.style.top = Math.max(0, py - 34) + "px";
  }

  // points: [[unixSeconds, value]]; marks: [{date: "YYYY-MM-DD", t: "label"}]
  window.agLineChart = function (el, points, label, opts = {}) {
    el.replaceChildren();
    const fmt = opts.price ? price : money;
    const data = (points || []).map(([a, v]) => ({ d: new Date(a * 1000), v })).filter((r) => r.v != null).sort((a, b) => a.d - b.d);
    if (data.length < 2) { sdVoidChart(el, { title: `No ${label} data`, text: "Nothing tracked yet", kind: "line" }); return; }
    const W = el.clientWidth || 320, H = 220, m = { t: 22, r: 8, b: 22, l: 52 };
    const svg = d3.select(el).append("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("height", H).attr("role", "img")
      .attr("aria-label", `${label} from ${fmtDate(data[0].d)} to ${fmtDate(data[data.length - 1].d)}, latest ${fmt(data[data.length - 1].v)}`);
    const x = d3.scaleUtc().domain(d3.extent(data, (r) => r.d)).range([m.l, W - m.r]);
    const y = d3.scaleLinear().domain([0, d3.max(data, (r) => r.v) || 1]).nice().range([H - m.b, m.t]);
    svg.append("g").attr("class", "sd-grid").attr("transform", `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(-(W - m.l - m.r)).tickFormat(""));
    svg.append("g").attr("transform", `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(0).tickPadding(6).tickFormat(fmt)).call((g) => g.select(".domain").remove());
    svg.append("g").attr("transform", `translate(0,${H - m.b})`).call(d3.axisBottom(x).ticks(Math.max(2, Math.floor(W / 90))).tickSize(0).tickPadding(6))
      .selectAll(".tick").each(function (d) {
        const t = this.querySelector("text"); if (!t) return;
        const w = t.getComputedTextLength ? t.getComputedTextLength() : 0;
        if (x(d) - w / 2 < 0 || x(d) + w / 2 > W) t.remove();
      });
    const c = color();
    const gid = "sdg" + Math.random().toString(36).slice(2, 8);
    const lg = svg.append("defs").append("linearGradient").attr("id", gid).attr("x1", 0).attr("x2", 0).attr("y1", 0).attr("y2", 1);
    lg.append("stop").attr("offset", "0%").attr("stop-color", c).attr("stop-opacity", 0.28);
    lg.append("stop").attr("offset", "100%").attr("stop-color", c).attr("stop-opacity", 0);
    svg.append("path").datum(data).attr("class", "sd-area").style("fill", `url(#${gid})`).attr("d", d3.area().curve(d3.curveMonotoneX).x((r) => x(r.d)).y0(y(0)).y1((r) => y(r.v)));
    svg.append("path").datum(data).attr("class", "sd-line").style("stroke", c).attr("d", d3.line().curve(d3.curveMonotoneX).x((r) => x(r.d)).y((r) => y(r.v)));
    { const L = data[data.length - 1]; svg.append("circle").attr("class", "sd-end-dot").attr("cx", x(L.d)).attr("cy", y(L.v)).attr("r", 4).style("fill", c); }
    const [x0, x1] = x.domain();
    (opts.marks || []).map((k) => ({ d: d3.utcParse("%Y-%m-%d")((k.date || "").slice(0, 10)), t: k.t })).filter((k) => k.d && k.d >= x0 && k.d <= x1)
      .slice(0, 3).forEach((k, i) => {
        svg.append("line").attr("class", "sd-marker").attr("x1", x(k.d)).attr("x2", x(k.d)).attr("y1", m.t - 4).attr("y2", H - m.b);
        const lt = svg.append("text").attr("class", "sd-marker-label").attr("text-anchor", "end").attr("x", x(k.d) - 3).attr("y", m.t - 8 + i * 12).text(k.t);
        const lw = lt.node().getComputedTextLength ? lt.node().getComputedTextLength() : 0;
        if (x(k.d) - 3 - lw < 0) lt.attr("text-anchor", "start").attr("x", x(k.d) + 3);
      });
    const tip = document.createElement("div"); tip.className = "sd-tip"; tip.hidden = true; el.append(tip);
    const dot = svg.append("circle").attr("r", 3.5).style("fill", c).attr("opacity", 0);
    const bis = d3.bisector((r) => r.d).center;
    svg.append("rect").attr("x", m.l).attr("y", m.t).attr("width", W - m.l - m.r).attr("height", H - m.t - m.b).attr("fill", "transparent")
      .on("pointermove", (ev) => {
        const r = data[bis(data, x.invert(d3.pointer(ev)[0]))];
        dot.attr("cx", x(r.d)).attr("cy", y(r.v)).attr("opacity", 1);
        tipAt(tip, el, ev, W, `${fmtDate(r.d)}: ${fmt(r.v)}`);
      })
      .on("pointerleave", () => { tip.hidden = true; dot.attr("opacity", 0); });
  };

  // monthly: [["YYYY-MM", value]]
  window.agBarChart = function (el, monthly, label) {
    el.replaceChildren();
    const data = (monthly || []).map(([k, v]) => ({ month: k, v }));
    if (!data.length) { sdVoidChart(el, { title: `No ${label} data`, text: "Nothing tracked yet", kind: "bar" }); return; }
    const W = el.clientWidth || 320, H = 220, m = { t: 12, r: 8, b: 22, l: 52 };
    const svg = d3.select(el).append("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("height", H).attr("role", "img")
      .attr("aria-label", `${label} per month from ${fmtMonth(data[0].month)} to ${fmtMonth(data[data.length - 1].month)}, highest ${money(d3.max(data, (d) => d.v))}`);
    const x = d3.scaleBand().domain(data.map((d) => d.month)).range([m.l, W - m.r]).padding(0.15);
    const y = d3.scaleLinear().domain([0, d3.max(data, (d) => d.v) || 1]).nice().range([H - m.b, m.t]);
    svg.append("g").attr("class", "sd-grid").attr("transform", `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(-(W - m.l - m.r)).tickFormat(""));
    svg.append("g").attr("transform", `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(0).tickPadding(6).tickFormat(money)).call((g) => g.select(".domain").remove());
    const jan = data.map((d) => d.month).filter((k) => k.endsWith("-01"));
    svg.append("g").attr("transform", `translate(0,${H - m.b})`)
      .call(d3.axisBottom(x).tickValues(jan.length ? jan : [data[0].month]).tickSize(0).tickPadding(6).tickFormat((k) => (jan.length ? k.slice(0, 4) : fmtMonth(k))));
    const tip = document.createElement("div"); tip.className = "sd-tip"; tip.hidden = true; el.append(tip);
    svg.append("g").selectAll("rect").data(data).join("rect")
      .attr("x", (d) => x(d.month)).attr("width", x.bandwidth()).attr("y", (d) => y(d.v)).attr("height", (d) => y(0) - y(d.v)).attr("rx", 3)
      .style("fill", color())
      .on("pointerenter pointermove", (ev, d) => tipAt(tip, el, ev, W, `${fmtMonth(d.month)}: ${money(d.v)}`))
      .on("pointerleave", () => { tip.hidden = true; });
  };
})();

