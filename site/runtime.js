// Minimal stand-in for the Claude dashboard runtime, so page.html runs as a static site.
// It provides the parts of `dash` that page.html uses: data, calc, draw, onData,
// params, setParams, resetParams, setLink, refresh and colors.
(function () {
  const SOURCES = {
    shutdowns: 'data/shutdowns.json',
    metrics: 'data/metrics.json',
    profiles: 'data/profiles.json',
    facts: 'data/facts.json',
    events: 'data/events.json',
    steps: 'data/steps.json',
    swaps: 'data/swaps.json'
  };
  const DEFAULT_PARAMS = { project: '' };

  const sources = {};   // id -> {status, data, message}
  const calcs = {};     // id -> {inputs, fn}
  const draws = {};     // name -> fn | {mount, update, unmount}
  const mounted = new WeakMap();
  const dataFns = [];
  let params = Object.assign({}, DEFAULT_PARAMS);
  let ready = false;
  let scheduled = false;

  function load(id) {
    if (sources[id]) return sources[id];
    const src = { status: 'loading', data: [], message: null };
    sources[id] = src;
    fetch(SOURCES[id])
      .then((r) => { if (!r.ok) throw new Error(r.status + ' ' + r.statusText); return r.json(); })
      .then((json) => { src.status = 'ok'; src.data = json; schedule(); })
      .catch((e) => { src.status = 'error'; src.message = String(e); schedule(); });
    return src;
  }

  function result(status, data, message) {
    return { status, data, message: message || null, refreshing: false, truncated: false, meta: null,
      columns: Array.isArray(data) && data[0] && typeof data[0] === 'object' ? Object.keys(data[0]) : [] };
  }

  function data(id) {
    if (calcs[id]) {
      const c = calcs[id];
      const ins = c.inputs.map((i) => data(i));
      const bad = ins.find((r) => r.status !== 'ok');
      if (bad) return result(bad.status === 'loading' ? 'loading' : 'error', null, bad.message);
      try { return result('ok', c.fn.apply(null, ins.map((r) => r.data))); }
      catch (e) { console.error('calc ' + id, e); return result('error', null, String(e)); }
    }
    if (!SOURCES[id]) return result('missing', []);
    const s = load(id);
    return result(s.status, s.data, s.message);
  }

  function isHidden(el) {
    for (let n = el; n && n !== document.body; n = n.parentElement) if (n.hidden) return true;
    return false;
  }

  function runDraw(name, el) {
    const d = draws[name];
    if (!d) return;
    try {
      if (typeof d === 'function') { d(el); return; }
      let made = mounted.get(el);
      if (made === undefined) {
        el.replaceChildren();
        made = d.mount ? d.mount(el) : null;
        mounted.set(el, made === undefined ? null : made);
      }
      if (d.update) d.update(el, made);
    } catch (e) { console.error('draw ' + name, e); }
  }

  function render() {
    scheduled = false;
    dataFns.forEach((fn) => { try { fn(); } catch (e) { console.error('onData', e); } });
    document.querySelectorAll('[data-draw]').forEach((el) => {
      if (isHidden(el)) return;
      runDraw(el.getAttribute('data-draw'), el);
    });
  }

  function schedule() {
    if (!ready || scheduled) return;
    scheduled = true;
    setTimeout(render, 0);
  }

  const style = getComputedStyle(document.documentElement);
  window.dash = {
    data,
    calc(id, o) { calcs[id] = o; },
    loader() {},
    draw(name, fn) {
      if (fn === undefined) {
        document.querySelectorAll('[data-draw="' + name + '"]').forEach((el) => { if (!isHidden(el)) runDraw(name, el); });
        return;
      }
      draws[name] = fn;
    },
    onData(fn) { dataFns.push(fn); if (ready) { try { fn(); } catch (e) { console.error(e); } } },
    params() { return Object.assign({}, params); },
    setParams(p) { params = Object.assign({}, params, p); schedule(); },
    resetParams() { params = Object.assign({}, DEFAULT_PARAMS); schedule(); },
    setLink(name) { history.replaceState(null, '', name ? '#' + name : location.pathname); },
    refresh() {},
    colors: ['var(--dash-series-1)', 'var(--dash-series-2)', 'var(--dash-series-3)', 'var(--dash-series-4)']
  };
  window.claude = { use: () => Promise.reject(new Error('Not available outside Claude')) };

  // Load page.html into #dash-root and run its scripts in order.
  async function boot() {
    const root = document.getElementById('dash-root');
    let html;
    try {
      const r = await fetch('page.html');
      if (!r.ok) throw new Error(r.status + ' ' + r.statusText);
      html = await r.text();
    } catch (e) {
      root.textContent = 'The page could not load (' + e + '). Serve this folder over HTTP, for example: python3 -m http.server';
      return;
    }
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const scripts = Array.from(tpl.content.querySelectorAll('script'));
    scripts.forEach((s) => s.remove());
    root.replaceChildren(tpl.content);
    scripts.forEach((s) => {
      const n = document.createElement('script');
      n.textContent = s.textContent;
      document.body.append(n);
    });
    ready = true;
    render();
    let t;
    window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(schedule, 150); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
