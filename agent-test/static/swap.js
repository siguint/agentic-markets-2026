// Embedded Uniswap swap: "Swap BAL to a stablecoin" in the report.
// Uniswap Trading API (through the local server's /api/uniswap proxy) + the browser wallet (EIP-1193), no build step.
// Flow: connect → switch chain → check approval (approve once if needed) → classic quote → review → sign permit if asked → swap.
// Nothing is sent without the user's click here and their confirmation in the wallet.
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ADDR = /^0x[a-fA-F0-9]{40}$/;
  const AMOUNT = /^[0-9]+\.?[0-9]*$/;
  const QUOTE_TTL_MS = 30000;

  const hex = (n) => "0x" + BigInt(n).toString(16);
  function toUnits(str, dec) {
    if (!AMOUNT.test(str)) throw new Error("Enter an amount like 12.5");
    const [i, f = ""] = str.split(".");
    if (f.length > dec) throw new Error(`At most ${dec} decimals`);
    return BigInt(i || "0") * 10n ** BigInt(dec) + BigInt((f + "0".repeat(dec)).slice(0, dec) || "0");
  }
  function fromUnits(v, dec, digits = 4) {
    v = BigInt(v); const base = 10n ** BigInt(dec);
    const i = v / base, f = (v % base).toString().padStart(dec, "0").slice(0, digits).replace(/0+$/, "");
    return i.toLocaleString("en-US") + (f ? "." + f : "");
  }
  const pad = (addr) => addr.slice(2).toLowerCase().padStart(64, "0");

  async function api(op, payload) {
    const r = await fetch("/agent/api/uniswap/" + op, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ payload }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.detail || `Uniswap ${op} failed (${r.status})`);
    return j;
  }

  function typedData(permitData) {
    const { domain, types, values } = permitData;
    const domainTypes = [["name", "string"], ["version", "string"], ["chainId", "uint256"], ["verifyingContract", "address"], ["salt", "bytes32"]]
      .filter(([k]) => domain[k] !== undefined).map(([name, type]) => ({ name, type }));
    const own = Object.keys(types).filter((t) => t !== "EIP712Domain");
    const referenced = new Set(own.flatMap((t) => types[t].map((f) => f.type.replace(/\[\]$/, ""))));
    const primaryType = own.find((t) => !referenced.has(t)) || own[0];
    return JSON.stringify({ domain, types: { EIP712Domain: domainTypes, ...types }, primaryType, message: values },
      (_, v) => (typeof v === "bigint" ? v.toString() : v));
  }

  window.mountSwap = function (el, opts, enabled) {
    const eth = window.ethereum;
    const st = { chain: opts.chains[0], stable: opts.chains[0].stables[0], account: null, balance: null, quote: null, quotedAt: 0, busy: false, approvalNeeded: null };

    el.innerHTML = `
      <div class="sd-swap">
        <div class="sd-row" style="justify-content:space-between">
          <div class="sd-row">${opts.logo && /^https:/.test(opts.logo) ? `<img class="sd-logo" src="${esc(opts.logo)}" alt="">` : ""}<b>Swap ${esc(opts.symbol)} to a stablecoin</b><span class="sd-muted">on Uniswap</span></div>
          <span class="sd-muted" data-r="acct"></span>
        </div>
        <div class="sd-swap-grid">
          <label class="sd-field"><span>Network</span><select class="sd-input" data-r="chain">${opts.chains.map((c, i) => `<option value="${i}">${esc(c.name)}</option>`).join("")}</select></label>
          <label class="sd-field"><span>Receive</span><select class="sd-input" data-r="stable"></select></label>
          <label class="sd-field"><span>Slippage</span><select class="sd-input" data-r="slip"><option>0.5</option><option selected>1</option><option>2</option><option>3</option></select></label>
        </div>
        <label class="sd-field"><span>You send (${esc(opts.symbol)}) <span data-r="bal"></span></span>
          <div class="sd-row" style="flex-wrap:nowrap"><input class="sd-input" data-r="amt" inputmode="decimal" placeholder="0.0" autocomplete="off"><button class="sd-btn" data-r="max" disabled>Max</button></div></label>
        <div data-r="quote"></div>
        <div class="sd-row"><button class="sd-btn primary" data-r="main">Connect wallet</button><span class="sd-muted" data-r="status"></span></div>
        <p class="sd-foot" style="margin:0">Token: <a data-r="tok" target="_blank" rel="noopener"></a><a data-r="app" style="margin-left:12px" target="_blank" rel="noopener">Open in Uniswap</a>${opts.solana ? `<a style="margin-left:12px" href="${esc(opts.solana)}" target="_blank" rel="noopener">Jupiter for Solana</a>` : ""}</p>
      </div>`;
    const $r = (n) => el.querySelector(`[data-r="${n}"]`);
    const status = (t, bad) => { $r("status").textContent = t || ""; $r("status").style.color = bad ? "var(--color-bad)" : ""; };

    function syncChain() {
      st.chain = opts.chains[+$r("chain").value];
      $r("stable").innerHTML = st.chain.stables.map((s, i) => `<option value="${i}">${esc(s.symbol)}</option>`).join("");
      st.stable = st.chain.stables[0];
      $r("tok").href = `${st.chain.explorer}/token/${st.chain.token.address}`;
      $r("tok").textContent = st.chain.token.address.slice(0, 6) + "…" + st.chain.token.address.slice(-4) + " on " + st.chain.name;
      appLink();
      reset(); st.balance = null; showBalance();
      if (st.account) refreshBalance();
    }
    function appLink() {
      const a = $r("amt").value.trim();
      $r("app").href = st.chain.app_url.replace(/outputCurrency=[^&]+/, "outputCurrency=" + st.stable.address) + (AMOUNT.test(a) ? `&exactAmount=${a}&exactField=input` : "");
    }
    function reset() { st.quote = null; st.approvalNeeded = null; $r("quote").innerHTML = ""; setMain(); }
    function showBalance() {
      $r("bal").textContent = st.balance == null ? "" : `balance ${fromUnits(st.balance, st.chain.token.decimals)}`;
      $r("max").disabled = st.balance == null || st.balance === 0n;
    }
    function setMain() {
      const b = $r("main");
      b.disabled = st.busy;
      if (!eth) { b.textContent = "No browser wallet found"; b.disabled = true; return; }
      if (!enabled()) { b.textContent = "In-page swap not configured"; b.disabled = true; return; }
      if (!st.account) b.textContent = "Connect wallet";
      else if (st.approvalNeeded) b.textContent = `Approve ${opts.symbol} (one time)`;
      else if (st.quote) b.textContent = `Swap in wallet`;
      else b.textContent = "Get quote";
    }

    async function rpc(method, params) { return eth.request({ method, params }); }
    async function ensureChain() {
      const want = hex(st.chain.chain_id);
      if ((await rpc("eth_chainId")).toLowerCase() === want) return;
      try { await rpc("wallet_switchEthereumChain", [{ chainId: want }]); }
      catch (e) { throw new Error(e.code === 4902 ? `Add ${st.chain.name} to your wallet first` : `Switch your wallet to ${st.chain.name}`); }
    }
    async function refreshBalance() {
      try {
        await ensureChain();
        const t = st.chain.token;
        if (t.decimals == null) t.decimals = Number(BigInt(await rpc("eth_call", [{ to: t.address, data: "0x313ce567" }, "latest"])));
        st.balance = BigInt(await rpc("eth_call", [{ to: t.address, data: "0x70a08231" + pad(st.account) }, "latest"]));
      } catch (e) { st.balance = null; status(e.message, true); }
      showBalance();
    }
    async function waitReceipt(hash) {
      for (let i = 0; i < 120; i++) {
        const r = await rpc("eth_getTransactionReceipt", [hash]);
        if (r) { if (r.status !== "0x1") throw new Error("Transaction failed on-chain"); return r; }
        await new Promise((ok) => setTimeout(ok, 2500));
      }
      throw new Error("Still pending after 5 minutes — check your wallet");
    }
    const txLink = (h) => `<a href="${esc(st.chain.explorer)}/tx/${esc(h)}" target="_blank" rel="noopener">${esc(h.slice(0, 10))}…</a>`;

    function amountUnits() {
      const a = $r("amt").value.trim();
      const v = toUnits(a, st.chain.token.decimals ?? 18);
      if (v <= 0n) throw new Error("Enter an amount");
      if (st.balance != null && v > st.balance) throw new Error(`You have ${fromUnits(st.balance, st.chain.token.decimals)} ${opts.symbol}`);
      return v;
    }

    async function connect() {
      const accts = await rpc("eth_requestAccounts");
      if (!accts || !ADDR.test(accts[0])) throw new Error("No account");
      st.account = accts[0];
      $r("acct").textContent = st.account.slice(0, 6) + "…" + st.account.slice(-4);
      await refreshBalance();
    }

    async function getQuote() {
      await ensureChain();
      const amount = amountUnits().toString();
      status("Checking approval…");
      const ap = await api("check_approval", { walletAddress: st.account, token: st.chain.token.address, amount, chainId: st.chain.chain_id });
      if (ap.approval) { st.approvalNeeded = ap.approval; status(`Uniswap needs a one-time approval to move your ${opts.symbol}.`); return; }
      status("Getting quote…");
      const q = await api("quote", {
        swapper: st.account, tokenIn: st.chain.token.address, tokenOut: st.stable.address,
        tokenInChainId: String(st.chain.chain_id), tokenOutChainId: String(st.chain.chain_id), amount,
        type: "EXACT_INPUT", slippageTolerance: Number($r("slip").value), routingPreference: "CLASSIC" });
      if (!q.quote || !q.quote.output) throw new Error(`Unexpected routing ${q.routing || ""} — try the Uniswap app`);
      st.quote = q; st.quotedAt = Date.now();
      const out = BigInt(q.quote.output.amount), slip = Number($r("slip").value);
      const min = out * BigInt(Math.round((100 - slip) * 100)) / 10000n;
      const usdIn = opts.price ? Number($r("amt").value) * opts.price : null;
      $r("quote").innerHTML = `<table class="sd-table"><tbody>
        <tr><td class="sd-muted">You send</td><td class="sd-num" style="text-align:right">${esc($r("amt").value)} ${esc(opts.symbol)}${usdIn ? ` <span class="sd-muted">(≈ $${usdIn.toLocaleString("en-US", { maximumFractionDigits: 2 })})</span>` : ""}</td></tr>
        <tr><td class="sd-muted">You receive (estimate)</td><td class="sd-num" style="text-align:right"><b>${fromUnits(out, st.stable.decimals, 2)} ${esc(st.stable.symbol)}</b></td></tr>
        <tr><td class="sd-muted">Minimum after ${slip}% slippage</td><td class="sd-num" style="text-align:right">${fromUnits(min, st.stable.decimals, 2)} ${esc(st.stable.symbol)}</td></tr>
        ${q.quote.priceImpact != null ? `<tr><td class="sd-muted">Price impact</td><td class="sd-num" style="text-align:right;${Number(q.quote.priceImpact) > 3 ? "color:var(--color-bad)" : ""}">${esc(Number(q.quote.priceImpact).toFixed(2))}%</td></tr>` : ""}
        ${q.quote.gasFeeUSD ? `<tr><td class="sd-muted">Network fee</td><td class="sd-num" style="text-align:right">≈ $${esc(Number(q.quote.gasFeeUSD).toFixed(2))}</td></tr>` : ""}
        <tr><td class="sd-muted">Network</td><td class="sd-num" style="text-align:right">${esc(st.chain.name)}</td></tr>
      </tbody></table><p class="sd-foot" style="margin:6px 0 0">Quotes expire after about 30 seconds. Check the amounts in your wallet before confirming.</p>`;
      status("");
    }

    async function approve() {
      await ensureChain();
      const a = st.approvalNeeded;
      if (!ADDR.test(a.to) || !/^0x[0-9a-fA-F]*$/.test(a.data || "")) throw new Error("Bad approval transaction from the API");
      status("Confirm the approval in your wallet…");
      const h = await rpc("eth_sendTransaction", [{ from: st.account, to: a.to, data: a.data, value: hex(a.value || 0) }]);
      $r("status").innerHTML = `Approval sent ${txLink(h)} — waiting…`;
      await waitReceipt(h);
      st.approvalNeeded = null;
      await getQuote();
    }

    async function swap() {
      if (Date.now() - st.quotedAt > QUOTE_TTL_MS) { status("Quote expired — refreshed, review it again."); st.quote = null; await getQuote(); return; }
      await ensureChain();
      const { permitData, permitTransaction, ...clean } = st.quote;  // never send permitData: null
      const body = { ...clean };
      if (permitData && typeof permitData === "object") {
        status("Sign the Permit2 message in your wallet…");
        body.signature = await rpc("eth_signTypedData_v4", [st.account, typedData(permitData)]);
        body.permitData = permitData;
      }
      status("Building the transaction…");
      const r = await api("swap", body);
      const tx = r.swap || {};
      if (!tx.data || tx.data === "0x" || !/^0x[0-9a-fA-F]+$/.test(tx.data)) throw new Error("Empty swap data — the quote may have expired. Get a new quote.");
      if (!ADDR.test(tx.to || "") || !ADDR.test(tx.from || "") || tx.from.toLowerCase() !== st.account.toLowerCase()) throw new Error("Swap transaction doesn't match your account");
      if (tx.chainId && Number(tx.chainId) !== st.chain.chain_id) throw new Error("Swap transaction is for a different network");
      status("Confirm the swap in your wallet…");
      const send = { from: st.account, to: tx.to, data: tx.data, value: hex(tx.value || 0) };
      if (tx.gasLimit) send.gas = hex(tx.gasLimit);
      const h = await rpc("eth_sendTransaction", [send]);
      st.quote = null; setMain();
      $r("status").innerHTML = `Swap sent ${txLink(h)} — waiting for confirmation…`;
      await waitReceipt(h);
      $r("status").innerHTML = `Done: ${txLink(h)}`;
      $r("quote").innerHTML = ""; $r("amt").value = "";
      refreshBalance();
    }

    $r("main").onclick = async () => {
      if (st.busy) return;
      st.busy = true; setMain();
      try {
        if (!st.account) await connect();
        else if (st.approvalNeeded) await approve();
        else if (st.quote) await swap();
        else await getQuote();
      } catch (e) {
        status(e && e.code === 4001 ? "Cancelled in wallet." : (e && e.message) || String(e), true);
      } finally { st.busy = false; setMain(); }
    };
    $r("chain").onchange = syncChain;
    $r("stable").onchange = () => { st.stable = st.chain.stables[+$r("stable").value]; appLink(); reset(); };
    $r("slip").onchange = reset;
    $r("amt").oninput = () => { appLink(); reset(); status(""); };
    $r("max").onclick = () => { if (st.balance != null) { $r("amt").value = fromUnits(st.balance, st.chain.token.decimals, st.chain.token.decimals).replace(/,/g, ""); appLink(); reset(); } };
    if (eth && eth.on) {
      eth.on("accountsChanged", (a) => { st.account = a && a[0] && ADDR.test(a[0]) ? a[0] : null; $r("acct").textContent = st.account ? st.account.slice(0, 6) + "…" + st.account.slice(-4) : ""; reset(); if (st.account) refreshBalance(); });
      eth.on("chainChanged", () => reset());
    }
    syncChain();
    if (!eth) status("Install a browser wallet (MetaMask, Rabby…) to swap here, or use the Uniswap app link.");
    else if (!enabled()) status("Use the Uniswap app link below.");
  };
})();
