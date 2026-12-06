// Uniswap pricing helpers, shared by the browser (site/index.html) and Node (scripts/uniswap-snapshot.mjs).
//
// Two ways to price a token in dollars, in this order:
//   1. Uniswap Trading API quote (POST /v1/quote), when an API key is available. In the browser this
//      goes through site/server.mjs (/api/quote), which keeps the key server-side.
//   2. Uniswap pool state read onchain with no key: v2 getReserves(), v3 slot0(), or v4 StateView.getSlot0(poolId).
//      ETH-paired prices are turned into dollars with the Uniswap v3 USDC/WETH 0.05% pool on Ethereum.
// Contract addresses are from developers.uniswap.org (v3 and v4 deployment pages).
(function (root) {
  const RPC = {
    1: 'https://ethereum-rpc.publicnode.com',
    10: 'https://optimism-rpc.publicnode.com',
    8453: 'https://base-rpc.publicnode.com',
    42161: 'https://arbitrum-one-rpc.publicnode.com',
    59144: 'https://linea-rpc.publicnode.com',
    4663: 'https://rpc.mainnet.chain.robinhood.com/'
  };
  // Uniswap v4 StateView (developers.uniswap.org/docs/protocols/v4/deployments)
  const STATE_VIEW = {
    1: '0x7ffe42c4a5deea5b0fec41c94c136cf115597227',
    10: '0xc18a3169788f4f75a170290584eca6395c75ecdb',
    8453: '0xa3c0c9b65bad0b08107aa264b0f3db444b867a71',
    42161: '0x76fd297e2d437cd7f76d50f01afe6160f86e9990',
    4663: '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b'
  };
  // Uniswap v3 USDC/WETH 0.05% on Ethereum, from UniswapV3Factory.getPool(WETH, USDC, 500). token0 = USDC.
  const ETH_USD_POOL = { chainId: 1, address: '0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640' };
  const SEL = { slot0: '0x3850c7bd', getReserves: '0x0902f1ac', getSlot0: '0xc815641c' };
  const Q96 = 2 ** 96;

  let rpcId = 0;
  async function ethCall(chainId, to, data) {
    const url = RPC[chainId];
    if (!url) throw new Error('No public RPC for chain ' + chainId);
    const r = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'eth_call', params: [{ to, data }, 'latest'] })
    });
    const j = await r.json();
    if (j.error || !j.result || j.result === '0x') throw new Error('eth_call failed: ' + JSON.stringify(j.error || j.result));
    return j.result;
  }
  const word = (hex, i) => BigInt('0x' + hex.slice(2 + 64 * i, 2 + 64 * (i + 1)));

  // Price of token0 in units of token1, from sqrtPriceX96.
  function price0in1(sqrtPriceX96, dec0, dec1) {
    const s = Number(sqrtPriceX96) / Q96;
    return s * s * 10 ** (dec0 - dec1);
  }

  async function ethUsd() {
    const hex = await ethCall(ETH_USD_POOL.chainId, ETH_USD_POOL.address, SEL.slot0);
    const usdcInWeth = price0in1(word(hex, 0), 6, 18);
    return 1 / usdcInWeth;
  }

  // Spot price of row's token in the pool's pair token (before price impact).
  async function poolPrice(row) {
    const p = row.pool;
    const [d0, d1] = p.tokenIs0 ? [row.decimals, p.pairDecimals] : [p.pairDecimals, row.decimals];
    let p01;
    if (p.version === 'v2') {
      const hex = await ethCall(row.chainId, p.id, SEL.getReserves);
      const r0 = Number(word(hex, 0)) / 10 ** d0, r1 = Number(word(hex, 1)) / 10 ** d1;
      p01 = r1 / r0;
    } else if (p.version === 'v3') {
      const hex = await ethCall(row.chainId, p.id, SEL.slot0);
      p01 = price0in1(word(hex, 0), d0, d1);
    } else if (p.version === 'v4') {
      const sv = STATE_VIEW[row.chainId];
      if (!sv) throw new Error('No StateView for chain ' + row.chainId);
      const hex = await ethCall(row.chainId, sv, SEL.getSlot0 + p.id.slice(2).padStart(64, '0'));
      p01 = price0in1(word(hex, 0), d0, d1);
    } else throw new Error('Unknown pool version ' + p.version);
    if (!(p01 > 0) || !isFinite(p01)) throw new Error('Empty pool');
    return p.tokenIs0 ? p01 : 1 / p01;
  }

  // Dollar price from onchain pool state. Returns {priceUsd, source, detail}.
  async function onchainPrice(row) {
    if (!row.pool) throw new Error('No Uniswap pool listed for ' + row.symbol);
    const inPair = await poolPrice(row);
    const usd = row.pool.pairUsd ? inPair : inPair * (await ethUsd());
    return {
      priceUsd: usd, source: 'onchain',
      detail: 'Spot price in the Uniswap ' + row.pool.version + ' ' + row.symbol + '/' + row.pool.pair + ' ' + row.pool.feeTier + ' pool, before price impact'
    };
  }

  // Trading API quote for 1 token -> the chain's stablecoin. `post(body)` sends the request:
  // in the browser it calls /api/quote on site/server.mjs; in Node it calls the API with the key.
  async function apiPrice(row, post) {
    const amount = (10n ** BigInt(row.decimals)).toString();
    const q = await post({ chainId: row.chainId, tokenIn: row.address, tokenOut: row.quoteToken.address, amount });
    if (!q || !q.amountOut) throw new Error((q && q.error) || 'No route');
    const usd = Number(BigInt(q.amountOut)) / 10 ** row.quoteToken.decimals;
    const hops = (q.route || []).map((h) => h.map((p) => (p.type || '').replace('-pool', '') + ' ' + p.tokenIn + '/' + p.tokenOut).join(' → '));
    return { priceUsd: usd, source: 'uniswap-api', routing: q.routing || null, detail: 'Uniswap API quote for 1 ' + row.symbol + ' → ' + row.quoteToken.symbol + (hops.length ? ' via ' + hops.join(' + ') : '') };
  }

  root.sdUniLib = { RPC, STATE_VIEW, ETH_USD_POOL, ethCall, ethUsd, poolPrice, onchainPrice, apiPrice, price0in1 };
})(typeof window !== 'undefined' ? window : globalThis);
