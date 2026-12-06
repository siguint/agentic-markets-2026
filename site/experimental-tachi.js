// EXPERIMENTAL: shown only when the site runs on localhost, so the deployed site is unchanged.
// On the Babylon page, adds a card under "How to withdraw your funds" that suggests a Tachi
// TAURUS vault for the BTC once it is back in the user's wallet. Shown only on localhost.
// Links out only: nothing from Tachi is loaded into this page.
(function () {
  const LOCAL = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname);
  if (!LOCAL || !window.dash) return;
  const PROJECT = 'Babylon (BTC staking)';
  const LINKS = [
    ['Open TAURUS Vault', 'https://vault.tachibtc.com/', true],
    ['How the vault works', 'https://docs.tachibtc.com/vault/overview', false],
    ['Refund and exit paths', 'https://docs.tachibtc.com/vault/refund-exit', false],
    ['Signet faucet (test BTC)', 'https://faucet.tachibtc.com/signet', false],
  ];

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }

  function build() {
    const card = el('section', 'sd-card sd-tachi');
    card.id = 'p-tachi';
    const tag = el('span', 'sd-tachi-tag', 'Experimental · local only');
    const h = el('h2', null, 'Next step for your BTC: a Tachi TAURUS vault');
    const sub = el('p', 'sd-sub', 'Once your BTC is back in your own wallet, you could put it in a Tachi TAURUS vault, a self-custody Bitcoin vault that Tachi\'s EVM apps (SatVM) can use.');
    const ul = el('ul', 'sd-tachi-list');
    [
      'Tachi cannot unbond or withdraw a Babylon stake. Finish the Babylon steps above first.',
      'A TAURUS vault is a taproot address you fund from your wallet. You can spend it with Tachi\'s signers (5 of 7) at any time, or alone after 1,008 blocks (about a week) if they stop responding.',
      'Tachi\'s public network is Bitcoin Signet, a test network. Try it with free signet coins before anything real.',
      'This site has not reviewed Tachi\'s code or its signer set. Links open Tachi\'s own sites.',
    ].forEach((t) => ul.append(el('li', null, t)));
    const links = el('div', 'sd-tachi-links');
    LINKS.forEach(([label, href, main]) => {
      const a = el('a', 'sd-btn' + (main ? ' sd-tachi-main' : ''), label);
      a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
      links.append(a);
    });
    card.append(tag, h, sub, ul, links);
    return card;
  }

  const css = document.createElement('style');
  css.textContent = [
    '.sd-card.sd-tachi { border-style: dashed; }',
    '.sd-tachi-tag { display: inline-block; font-size: var(--cds-font-size-caption); color: var(--color-warn); border: 1px solid currentColor; border-radius: 999px; padding: 0 var(--cds-pad-sm); margin-bottom: var(--cds-gap-sm); }',
    '.sd-tachi-list { margin: var(--cds-gap-sm) 0; padding-left: 1.2em; }',
    '.sd-tachi-list li { margin: var(--cds-gap-xs) 0; }',
    '.sd-tachi-links { display: flex; flex-wrap: wrap; gap: var(--cds-gap-sm); }',
    '.sd-tachi-links a { text-decoration: none; }',
    '.sd-tachi .sd-tachi-links a.sd-btn.sd-tachi-main { background: var(--color-fg); color: var(--color-bg) !important; border-color: var(--color-fg); }',
  ].join('\n');
  document.head.append(css);

  function sync() {
    const anchor = document.getElementById('p-withdraw');
    if (!anchor) return;
    let card = document.getElementById('p-tachi');
    if (!card) { card = build(); anchor.after(card); }
    card.hidden = (window.dash.params() || {}).project !== PROJECT;
  }
  window.dash.onData(sync);
  // Project changes go through dash.setParams; re-check after each one.
  const setParams = window.dash.setParams.bind(window.dash);
  window.dash.setParams = function (p) { const r = setParams(p); setTimeout(sync, 0); return r; };
  const resetParams = window.dash.resetParams.bind(window.dash);
  window.dash.resetParams = function () { const r = resetParams(); setTimeout(sync, 0); return r; };
  document.addEventListener('DOMContentLoaded', sync);
})();
