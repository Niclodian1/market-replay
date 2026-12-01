// apps/perpsim-mobile/tests/exchanges.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { validateUpstreamRequest } from '../tools/cf-proxy-worker.js';

const require = createRequire(import.meta.url);
const Hub = require('../js/exchanges.js');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

console.log('Running exchanges.test.mjs...');

await test('buildUrl routes through optional proxyBaseUrl cleanly', () => {
  assert.equal(
    Hub.buildUrl('https://fapi.binance.com/fapi/v1/ticker/24hr', ''),
    'https://fapi.binance.com/fapi/v1/ticker/24hr'
  );
  assert.equal(
    Hub.buildUrl('https://fapi.binance.com/fapi/v1/ticker/24hr', 'https://my-proxy.workers.dev/'),
    'https://my-proxy.workers.dev/?url=https%3A%2F%2Ffapi.binance.com%2Ffapi%2Fv1%2Fticker%2F24hr'
  );
  assert.equal(
    Hub.buildUrl('https://fapi.binance.com/fapi/v1/ticker/24hr', 'https://my-proxy.workers.dev/proxy?url='),
    'https://my-proxy.workers.dev/proxy?url=https%3A%2F%2Ffapi.binance.com%2Ffapi%2Fv1%2Fticker%2F24hr'
  );
});

await test('Hyperliquid / OKX / Binance normalizers preserve schema including Binance funding markPrice', async () => {
  const hlM = Hub.normalizeHlMarkets([
    { universe: [{ name: 'BTC', maxLeverage: 50 }, { name: 'DEAD', isDelisted: true }] },
    [
      { markPx: '92500.5', midPx: '92501.0', prevDayPx: '90000', funding: '0.0000125', dayNtlVlm: '1500000000' },
      { markPx: '1', midPx: '1', prevDayPx: '1', funding: '0', dayNtlVlm: '0' },
    ],
  ]);
  assert.equal(hlM.length, 1);
  assert.equal(hlM[0].lastPx, 92501);

  const bnFunds = Hub.normalizeBinanceFunding([
    { symbol: 'BTCUSDT', fundingRate: '0.00012', fundingTime: 1_700_006_400_000, markPrice: '92150.5' },
  ]);
  assert.equal(bnFunds[0].rate, 0.00012);
  assert.equal(bnFunds[0].markPx, 92150.5, 'must preserve Binance settlement markPrice');

  // 451 分类测试
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('restricted', { status: 451 });
  try {
    await assert.rejects(
      () => Hub.fetchMarkets('binance'),
      err => err && err.code === 'GEO_BLOCKED_451' && err.status === 451
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

await test('[P1-4] 20-hour outage pagination covers full 1200 1m bars on both Binance and OKX (plus markBars)', async () => {
  const origFetch = globalThis.fetch;
  const toMs = 1_700_072_000_000;
  const fromMs = toMs - 20 * 3600_000; // 20 hours = 1200 minutes
  const totalBars = [];
  for (let t = fromMs - 60_000; t <= toMs; t += 60_000) totalBars.push(t);

  // 1) Binance forward pagination mock (honoring limit up to 1000)
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    const start = Number(u.searchParams.get('startTime'));
    const end = Number(u.searchParams.get('endTime'));
    const lim = Math.min(1000, Number(u.searchParams.get('limit')) || 500);
    const slice = totalBars.filter(t => t >= start && t <= end).slice(0, lim);
    const rows = slice.map(t => [t, '100', '101', '99', '100.5', '10']);
    return new Response(JSON.stringify(rows), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const bn = await Hub.fetchReconcileBars('binance', 'BTCUSDT', fromMs, toMs);
    assert.equal(bn.tf, '1m');
    assert.ok(bn.bars.length >= 1200, `expected >=1200 Binance 1m bars, got ${bn.bars.length}`);
    assert.equal(bn.bars[0].time * 1000, fromMs - 60_000);
    assert.equal(bn.bars[bn.bars.length - 1].time * 1000, toMs);
    assert.ok(Array.isArray(bn.markBars) && bn.markBars.length >= 1200, 'Binance reconcile should fetch markBars');
  } finally {
    globalThis.fetch = origFetch;
  }

  // 2) OKX backward pagination mock (max 100 bars per page, newest-first)
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    const after = u.searchParams.get('after') ? Number(u.searchParams.get('after')) : Infinity;
    const lim = Math.min(100, Number(u.searchParams.get('limit')) || 100);
    const slice = totalBars.filter(t => t < after).slice(-lim).reverse();
    const rows = slice.map(t => [String(t), '100', '101', '99', '100.5', '10', '10', '1000', '1']);
    return new Response(JSON.stringify({ code: '0', data: rows }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const okx = await Hub.fetchReconcileBars('okx', 'BTC-USDT-SWAP', fromMs, toMs);
    assert.equal(okx.tf, '1m');
    assert.ok(okx.bars.length >= 1200, `expected >=1200 OKX 1m bars across 13 pages, got ${okx.bars.length}`);
    assert.equal(okx.bars[0].time * 1000, fromMs - 60_000);
    assert.ok(Array.isArray(okx.markBars) && okx.markBars.length >= 1200, 'OKX reconcile should fetch markBars');
  } finally {
    globalThis.fetch = origFetch;
  }
});

await test('[P2-2] fetchFundingHistory paginates past 100 events and deduplicates', async () => {
  const origFetch = globalThis.fetch;
  const start = 1_700_000_000_000;
  const step = 8 * 3600_000;
  const allEvents = Array.from({ length: 135 }, (_, i) => ({
    ts: start + i * step,
    rate: '0.0001',
  }));
  const end = allEvents[allEvents.length - 1].ts;

  // OKX backward pagination (>100 events)
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    const after = u.searchParams.get('after') ? Number(u.searchParams.get('after')) : Infinity;
    const batch = allEvents.filter(e => e.ts < after).slice(-100).reverse()
      .map(e => ({ instId: 'BTC-USDT-SWAP', fundingRate: e.rate, fundingTime: String(e.ts) }));
    return new Response(JSON.stringify({ code: '0', data: batch }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const res = await Hub.fetchFundingHistory('okx', 'BTC-USDT-SWAP', start, end);
    assert.equal(res.length, 135, `expected all 135 OKX funding events, got ${res.length}`);
  } finally {
    globalThis.fetch = origFetch;
  }
});

await test('[P1-1 & P1-6] LiveFeedClient uses non-retired OKX 443 public+business & Binance /market/stream, subscribes held marks, and confirms status', async () => {
  const origWS = globalThis.WebSocket;
  const created = [];
  class FakeWS {
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.readyState = 1;
      created.push(this);
      setTimeout(() => this.onopen?.({}), 0);
    }
    send(msg) { this.sent.push(msg); }
    close() { this.readyState = 3; }
  }
  globalThis.WebSocket = FakeWS;

  const statuses = [];
  const client = new Hub.LiveFeedClient({
    onStatus: (ex, st) => statuses.push([ex, st]),
    onTick: () => {},
    onCandle: () => {},
  });

  try {
    client.setSubscriptions({
      okx: { chart: { symbol: 'BTC-USDT-SWAP', tf: '1H' }, watch: ['BTC-USDT-SWAP'], held: ['ETH-USDT-SWAP'] },
      binance: { chart: { symbol: 'BTCUSDT', tf: '1H' }, watch: ['BTCUSDT'], held: ['SOLUSDT'] },
      hyperliquid: { chart: { symbol: 'BTC', tf: '1H' }, watch: ['BTC'], held: ['HYPE'] },
    });
    await new Promise(r => setTimeout(r, 20));

    const urls = created.map(w => w.url);
    assert.ok(urls.includes('wss://ws.okx.com/ws/v5/public'), 'OKX public must use port 443');
    assert.ok(urls.includes('wss://ws.okx.com/ws/v5/business'), 'OKX candles must use /ws/v5/business');
    assert.ok(!urls.some(u => u.includes(':8443')), 'must NOT use retired OKX :8443');
    assert.ok(urls.some(u => u.startsWith('wss://fstream.binance.com/market/stream?streams=')), 'Binance must use /market/stream');

    // 状态在收到确认前不应抢跑为 open
    assert.ok(!statuses.some(([, st]) => st === 'open'), 'status must not turn open before subscription ack/data');

    // OKX public 必须为持仓 ETH-USDT-SWAP 订阅 mark-price；business 必须订阅 candle1H
    const okxPub = created.find(w => w.url.endsWith('/ws/v5/public'));
    const okxBiz = created.find(w => w.url.endsWith('/ws/v5/business'));
    const okxPubSub = JSON.parse(okxPub.sent[0]);
    const okxBizSub = JSON.parse(okxBiz.sent[0]);
    assert.ok(okxPubSub.args.some(a => a.channel === 'mark-price' && a.instId === 'ETH-USDT-SWAP'), 'OKX must subscribe mark-price for held positions');
    assert.ok(okxBizSub.args.some(a => a.channel === 'candle1H' && a.instId === 'BTC-USDT-SWAP'), 'OKX business must subscribe candle1H');

    // Hyperliquid 必须为持仓 HYPE 订阅 activeAssetCtx
    const hlWs = created.find(w => w.url.includes('hyperliquid'));
    assert.ok(hlWs.sent.some(s => s.includes('"activeAssetCtx"') && s.includes('"HYPE"')), 'HL must subscribe activeAssetCtx for held coins');

    // 模拟 OKX 订阅确认消息 -> 状态变 open
    okxPub.onmessage({ data: JSON.stringify({ event: 'subscribe', arg: { channel: 'tickers' } }) });
    assert.ok(statuses.some(([ex, st]) => ex === 'okx' && st === 'open'));

    // 模拟 OKX 订阅报错 -> 状态变 error
    okxPub.onmessage({ data: JSON.stringify({ event: 'error', code: '60012', msg: 'invalid' }) });
    assert.ok(statuses.some(([ex, st]) => ex === 'okx' && st === 'error'));
  } finally {
    client.closeAll();
    globalThis.WebSocket = origWS;
  }
});

await test('[P2-5] cf-proxy-worker strict allowlist permits market-data routes and blocks arbitrary paths/ports/bodies', () => {
  assert.equal(validateUpstreamRequest('https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT', 'GET').ok, true);
  assert.equal(validateUpstreamRequest('https://fapi.binance.com/fapi/v1/markPriceKlines?symbol=BTCUSDT', 'GET').ok, true);
  assert.equal(validateUpstreamRequest('https://www.okx.com/api/v5/market/mark-price-candles?instId=BTC-USDT-SWAP', 'GET').ok, true);
  assert.equal(validateUpstreamRequest('https://api.hyperliquid.xyz/info', 'POST', JSON.stringify({ type: 'metaAndAssetCtxs' })).ok, true);

  // 拒绝越界路径、非 443 端口、错误方法与非法 HL type
  assert.equal(validateUpstreamRequest('https://fapi.binance.com/fapi/v1/order', 'POST').ok, false);
  assert.equal(validateUpstreamRequest('https://www.binance.com/fapi/v1/exchangeInfo', 'GET').ok, true);
  assert.equal(validateUpstreamRequest('https://www.binance.info/fapi/v1/ticker/24hr', 'GET').ok, true);
  assert.equal(validateUpstreamRequest('https://www.okx.ac/api/v5/public/instruments?instType=SWAP', 'GET').ok, true);
  assert.equal(validateUpstreamRequest('https://fapi.binance.com:8443/fapi/v1/klines', 'GET').ok, false);
  assert.equal(validateUpstreamRequest('https://www.okx.com/api/v5/account/balance', 'GET').ok, false);
  assert.equal(validateUpstreamRequest('https://api.hyperliquid.xyz/exchange', 'POST', '{}').ok, false);
  assert.equal(validateUpstreamRequest('https://api.hyperliquid.xyz/info', 'POST', JSON.stringify({ type: 'clearinghouseState' })).ok, false);
  assert.equal(validateUpstreamRequest('http://fapi.binance.com/fapi/v1/klines', 'GET').ok, false);
});

await test('Multi-host REST fallback (OKX www->okx.ac, Binance www/fapi) + US Stock / Commodity categorization + HL HIP-3 WS', async () => {
  Hub.resetRuntimeCaches();
  const origFetch = globalThis.fetch;
  const seenUrls = [];
  globalThis.fetch = async (url, init) => {
    seenUrls.push(String(url));
    const u = String(url);
    if (u.startsWith('https://www.okx.com/')) throw new TypeError('network blocked');
    if (u.startsWith('https://www.okx.ac/api/v5/public/instruments')) {
      return new Response(JSON.stringify({
        code: '0',
        data: [
          { instId: 'BTC-USDT-SWAP', instCategory: '1', lever: '100', state: 'live' },
          { instId: 'NVDA-USDT-SWAP', instCategory: '3', lever: '50', state: 'live' },
          { instId: 'XAU-USDT-SWAP', instCategory: '4', lever: '100', state: 'live' },
        ],
      }), { status: 200 });
    }
    if (u.startsWith('https://www.okx.ac/api/v5/market/tickers')) {
      return new Response(JSON.stringify({
        code: '0',
        data: [
          { instId: 'BTC-USDT-SWAP', last: '60000', open24h: '59000', volCcy24h: '1000' },
          { instId: 'NVDA-USDT-SWAP', last: '151.5', open24h: '150', volCcy24h: '100000' },
          { instId: 'XAU-USDT-SWAP', last: '3670', open24h: '3650', volCcy24h: '5000' },
        ],
      }), { status: 200 });
    }
    if (u.startsWith('https://www.binance.com/fapi/v1/exchangeInfo')) {
      return new Response(JSON.stringify({
        symbols: [
          { symbol: 'BTCUSDT', status: 'TRADING', underlyingSubType: ['Crypto'] },
          { symbol: 'NVDAUSDT', status: 'TRADING', underlyingSubType: ['TradFi'] },
          { symbol: 'XAUUSDT', status: 'TRADING', underlyingSubType: ['TradFi'] },
          { symbol: 'DEADUSDT', status: 'SETTLING', underlyingSubType: ['Crypto'] },
        ],
      }), { status: 200 });
    }
    if (u.startsWith('https://www.binance.com/fapi/v1/ticker/24hr')) {
      return new Response(JSON.stringify([
        { symbol: 'BTCUSDT', lastPrice: '60000', priceChangePercent: '1.2', quoteVolume: '900000000' },
        { symbol: 'NVDAUSDT', lastPrice: '151.6', priceChangePercent: '1.1', quoteVolume: '500000000' },
        { symbol: 'XAUUSDT', lastPrice: '3668', priceChangePercent: '0.2', quoteVolume: '400000000' },
        { symbol: 'DEADUSDT', lastPrice: '1', priceChangePercent: '0', quoteVolume: '100' },
      ]), { status: 200 });
    }
    if (u.startsWith('https://www.binance.com/fapi/v1/premiumIndex')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (u === 'https://api.hyperliquid.xyz/info') {
      const body = JSON.parse(init.body || '{}');
      if (body.dex === 'xyz') {
        return new Response(JSON.stringify([
          { universe: [{ name: 'xyz:NVDA', maxLeverage: 10 }, { name: 'xyz:GOLD', maxLeverage: 25 }] },
          [
            { markPx: '151.2', midPx: '151.2', prevDayPx: '150', funding: '0.00001', dayNtlVlm: '130000000' },
            { markPx: '3665', midPx: '3665', prevDayPx: '3650', funding: '0.00001', dayNtlVlm: '65000000' },
          ],
        ]), { status: 200 });
      }
      return new Response(JSON.stringify([
        { universe: [{ name: 'BTC', maxLeverage: 50 }] },
        [{ markPx: '60000', midPx: '60000', prevDayPx: '59000', funding: '0.00001', dayNtlVlm: '2000000000' }],
      ]), { status: 200 });
    }
    return new Response('[]', { status: 404 });
  };
  try {
    const okxList = await Hub.fetchMarkets('okx');
    assert.ok(seenUrls.some(u => u.startsWith('https://www.okx.ac/')), 'OKX must auto-fallback to www.okx.ac');
    assert.equal(okxList.find(m => m.symbol === 'NVDA-USDT-SWAP')?.category, 'stock');
    assert.equal(okxList.find(m => m.symbol === 'NVDA-USDT-SWAP')?.maxLeverage, 50);
    assert.equal(okxList.find(m => m.symbol === 'XAU-USDT-SWAP')?.category, 'commodity');
    assert.equal(okxList.find(m => m.symbol === 'BTC-USDT-SWAP')?.category, 'crypto');

    const bnList = await Hub.fetchMarkets('binance');
    assert.equal(bnList.find(m => m.symbol === 'NVDAUSDT')?.category, 'stock');
    assert.equal(bnList.find(m => m.symbol === 'XAUUSDT')?.category, 'commodity');
    assert.equal(bnList.find(m => m.symbol === 'DEADUSDT'), undefined, 'non-TRADING symbol must be filtered');

    const hlList = await Hub.fetchMarkets('hyperliquid');
    assert.equal(hlList.find(m => m.symbol === 'xyz:NVDA')?.category, 'stock');
    assert.equal(hlList.find(m => m.symbol === 'xyz:NVDA')?.coin, 'NVDA');
    assert.equal(hlList.find(m => m.symbol === 'xyz:GOLD')?.category, 'commodity');
    assert.equal(hlList.find(m => m.symbol === 'BTC')?.category, 'crypto');
  } finally {
    globalThis.fetch = origFetch;
    Hub.resetRuntimeCaches();
  }

  // HL HIP-3 WS subscription must include dex:'xyz' allMids and preserve lowercase xyz:NVDA
  const origWS = globalThis.WebSocket;
  const created = [];
  class FakeWS {
    constructor(url) { this.url = url; this.sent = []; this.readyState = 1; created.push(this); setTimeout(() => this.onopen?.({}), 0); }
    send(msg) { this.sent.push(msg); }
    close() { this.readyState = 3; }
  }
  globalThis.WebSocket = FakeWS;
  const ticks = [];
  const client = new Hub.LiveFeedClient({ onTick: (ex, sym, t) => ticks.push({ ex, sym, t }) });
  try {
    client.setSubscriptions({ hyperliquid: { chart: { symbol: 'XYZ:NVDA', tf: '1H' }, watch: ['BTC', 'xyz:NVDA'], held: [] } });
    await new Promise(r => setTimeout(r, 15));
    const hlWs = created[0];
    assert.ok(hlWs.sent.some(s => s.includes('"type":"allMids"') && s.includes('"dex":"xyz"')), 'must subscribe HIP-3 allMids dex=xyz');
    assert.ok(hlWs.sent.some(s => s.includes('"coin":"xyz:NVDA"') && s.includes('"type":"candle"')), 'candle sub must keep lowercase xyz: prefix');
    hlWs.onmessage({ data: JSON.stringify({ channel: 'allMids', data: { mids: { 'xyz:NVDA': '152.3' } } }) });
    assert.equal(ticks[0]?.sym, 'xyz:NVDA');
    assert.equal(ticks[0]?.t.lastPx, 152.3);
  } finally {
    client.closeAll();
    globalThis.WebSocket = origWS;
  }
});

await test('OKX & Binance US stock fallback works even when instruments/exchangeInfo fails or stalls, with hedged mirror failover & background hydration', async () => {
  Hub.resetRuntimeCaches();
  const origFetch = globalThis.fetch;
  let releaseMeta = null;
  const metaWait = new Promise(r => { releaseMeta = r; });
  let hydratedEx = '';

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    // OKX: /instruments 彻底失败 -> 仍应靠内置 KNOWN_STOCK_COINS 识别出 NVDA/TSLA 美股，绝不出现「美股 0」
    if (u.includes('/api/v5/public/instruments')) {
      return new Response('err', { status: 503 });
    }
    if (u.startsWith('https://www.okx.com/api/v5/market/tickers')) {
      // 模拟主域名被墙挂起 -> 250ms 后应自动并发对冲切到 www.okx.ac
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const e = new Error('aborted'); e.name = 'AbortError'; reject(e);
        });
      });
    }
    if (u.startsWith('https://www.okx.ac/api/v5/market/tickers')) {
      return new Response(JSON.stringify({
        code: '0',
        data: [
          { instId: 'BTC-USDT-SWAP', last: '60000', open24h: '59000', volCcy24h: '1000' },
          { instId: 'NVDA-USDT-SWAP', last: '151.5', open24h: '150', volCcy24h: '100000' },
          { instId: 'TSLA-USDT-SWAP', last: '408.5', open24h: '400', volCcy24h: '50000' },
          { instId: 'XAU-USDT-SWAP', last: '3670', open24h: '3650', volCcy24h: '5000' },
        ],
      }), { status: 200 });
    }
    // Binance: www.binance.com 返回 451，www.binance.info 正常；exchangeInfo 慢加载先不阻塞，随后后台补全
    if (u.startsWith('https://www.binance.com/')) {
      return new Response('restricted', { status: 451 });
    }
    if (u.startsWith('https://www.binance.info/fapi/v1/ticker/24hr')) {
      return new Response(JSON.stringify([
        { symbol: 'BTCUSDT', lastPrice: '60000', priceChangePercent: '1.2', quoteVolume: '900000000' },
        { symbol: 'NVDAUSDT', lastPrice: '151.6', priceChangePercent: '1.1', quoteVolume: '500000000' },
        { symbol: 'AAPLUSDT', lastPrice: '359.1', priceChangePercent: '0.5', quoteVolume: '200000000' },
        { symbol: 'BRANDNEWSTOCKUSDT', lastPrice: '42.0', priceChangePercent: '2.0', quoteVolume: '80000000' },
      ]), { status: 200 });
    }
    if (u.startsWith('https://www.binance.info/fapi/v1/premiumIndex')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (u.startsWith('https://www.binance.info/fapi/v1/exchangeInfo')) {
      await metaWait;
      return new Response(JSON.stringify({
        symbols: [
          { symbol: 'BTCUSDT', status: 'TRADING', contractType: 'PERPETUAL', underlyingType: 'COIN', underlyingSubType: ['Crypto'] },
          { symbol: 'NVDAUSDT', status: 'TRADING', contractType: 'TRADIFI_PERPETUAL', underlyingType: 'EQUITY', underlyingSubType: ['TradFi'] },
          { symbol: 'AAPLUSDT', status: 'TRADING', contractType: 'TRADIFI_PERPETUAL', underlyingType: 'EQUITY', underlyingSubType: ['TradFi'] },
          { symbol: 'BRANDNEWSTOCKUSDT', status: 'TRADING', contractType: 'TRADIFI_PERPETUAL', underlyingType: 'EQUITY', underlyingSubType: [] },
        ],
      }), { status: 200 });
    }
    return new Response('[]', { status: 404 });
  };

  try {
    const t0 = Date.now();
    const okxList = await Hub.fetchMarkets('okx', { hedgeDelayMs: 250, metaWaitMs: 50 });
    assert.ok(Date.now() - t0 < 2000, 'hedged failover should resolve quickly instead of waiting full timeout');
    assert.equal(okxList.find(m => m.symbol === 'NVDA-USDT-SWAP')?.category, 'stock', 'OKX NVDA must still be stock without /instruments');
    assert.equal(okxList.find(m => m.symbol === 'TSLA-USDT-SWAP')?.category, 'stock', 'OKX TSLA must still be stock without /instruments');
    assert.equal(okxList.find(m => m.symbol === 'XAU-USDT-SWAP')?.category, 'commodity');
    assert.equal(okxList.find(m => m.symbol === 'BTC-USDT-SWAP')?.category, 'crypto');
    assert.equal(Hub.hasFreshMeta('okx'), false, 'failed instruments must not mark meta fresh');

    const bnList = await Hub.fetchMarkets('binance', {
      metaWaitMs: 80,
      onMetaHydrated: ex => { hydratedEx = ex; },
    });
    assert.equal(bnList.find(m => m.symbol === 'NVDAUSDT')?.category, 'stock', 'Binance NVDA must immediately show as stock before slow exchangeInfo');
    assert.equal(bnList.find(m => m.symbol === 'AAPLUSDT')?.category, 'stock', 'Binance AAPL must immediately show as stock before slow exchangeInfo');
    // 放行后台慢 exchangeInfo -> 回调触发并识别新上线美股 BRANDNEWSTOCKUSDT
    releaseMeta();
    await new Promise(r => setTimeout(r, 30));
    assert.equal(hydratedEx, 'binance', 'onMetaHydrated must fire when slow exchangeInfo completes');
    assert.equal(Hub.hasFreshMeta('binance'), true);
    const refined = Hub.applyCachedMeta('binance', bnList);
    assert.equal(refined.find(m => m.symbol === 'BRANDNEWSTOCKUSDT')?.category, 'stock', 'applyCachedMeta must classify newly listed TRADIFI_PERPETUAL stock');
  } finally {
    globalThis.fetch = origFetch;
    Hub.resetRuntimeCaches();
  }
});

await test('Binance lightweight /ticker/price fallback + onFundingHydrated callback + cf-proxy allowlist for fallback endpoints', async () => {
  assert.equal(validateUpstreamRequest('https://www.binance.com/fapi/v1/ticker/price', 'GET').ok, true);
  assert.equal(validateUpstreamRequest('https://www.okx.com/api/v5/market/ticker?instId=NVDA-USDT-SWAP', 'GET').ok, true);

  Hub.resetRuntimeCaches();
  const origFetch = globalThis.fetch;
  let fundingHydratedRows = null;
  let releasePm = null;
  const pmWait = new Promise(r => { releasePm = r; });

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/fapi/v1/ticker/24hr')) {
      throw new TypeError('bulk ticker timeout');
    }
    if (u.includes('/fapi/v1/ticker/price')) {
      return new Response(JSON.stringify([
        { symbol: 'BTCUSDT', price: '60000' },
        { symbol: 'NVDAUSDT', price: '151.8' },
        { symbol: 'TSLAUSDT', price: '409.2' },
      ]), { status: 200 });
    }
    if (u.includes('/fapi/v1/premiumIndex')) {
      await pmWait;
      return new Response(JSON.stringify([
        { symbol: 'NVDAUSDT', markPrice: '151.85', lastFundingRate: '0.0001', nextFundingTime: 1800000000000 },
      ]), { status: 200 });
    }
    if (u.includes('/fapi/v1/exchangeInfo')) {
      return new Response('err', { status: 503 });
    }
    return new Response('[]', { status: 404 });
  };
  try {
    const bnList = await Hub.fetchMarkets('binance', {
      metaWaitMs: 30,
      onFundingHydrated: (ex, rows) => { if (ex === 'binance') fundingHydratedRows = rows; },
    });
    assert.equal(bnList.find(m => m.symbol === 'NVDAUSDT')?.category, 'stock', 'price fallback must still classify NVDAUSDT as stock');
    assert.equal(bnList.find(m => m.symbol === 'TSLAUSDT')?.category, 'stock', 'price fallback must still classify TSLAUSDT as stock');
    assert.equal(bnList.find(m => m.symbol === 'NVDAUSDT')?.lastPx, 151.8);
    releasePm();
    await new Promise(r => setTimeout(r, 30));
    assert.ok(Array.isArray(fundingHydratedRows) && fundingHydratedRows[0]?.symbol === 'NVDAUSDT', 'onFundingHydrated must deliver background premiumIndex');
  } finally {
    globalThis.fetch = origFetch;
    Hub.resetRuntimeCaches();
  }
});

await test('HTTP 200 API error payloads surface clear errors (never silent empty list) + diagnoseConnectivity reports per-host status', async () => {
  Hub.resetRuntimeCaches();
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('okx')) {
      return new Response(JSON.stringify({ code: '50011', msg: 'Rate limit exceeded', data: [] }), { status: 200 });
    }
    if (u.includes('binance')) {
      return new Response(JSON.stringify({ code: -1003, msg: 'Way too much request weight used' }), { status: 200 });
    }
    if (u.includes('hyperliquid')) {
      return new Response(JSON.stringify([{ universe: [] }, []]), { status: 200 });
    }
    return new Response('<html>blocked</html>', { status: 200 });
  };

  try {
    await assert.rejects(
      () => Hub.fetchMarkets('okx', { hedgeDelayMs: 50 }),
      err => err && err.code === 'API_ERROR' && err.message.includes('50011')
    );
    await assert.rejects(
      () => Hub.fetchMarkets('binance', { hedgeDelayMs: 50 }),
      err => err && err.code === 'API_ERROR' && err.message.includes('-1003')
    );

    const diag = await Hub.diagnoseConnectivity();
    assert.equal(diag.length, 7, 'diagnoseConnectivity must probe 1 HL + 3 OKX + 3 BN hosts');
    assert.equal(diag.find(d => d.exchange === 'hyperliquid')?.ok, true);
    assert.equal(diag.filter(d => d.exchange === 'okx').every(d => !d.ok && d.code === 'API_ERROR'), true);
    assert.equal(diag.filter(d => d.exchange === 'binance').every(d => !d.ok && d.code === 'API_ERROR'), true);
  } finally {
    globalThis.fetch = origFetch;
    Hub.resetRuntimeCaches();
  }
});

await test('LiveFeedClient reuses open WebSockets with incremental subscribe/unsubscribe on TF & symbol changes', async () => {
  const origWS = globalThis.WebSocket;
  const created = [];
  class FakeWS {
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.readyState = 1;
      created.push(this);
      setTimeout(() => this.onopen?.({}), 0);
    }
    send(msg) { this.sent.push(msg); }
    close() { this.readyState = 3; }
  }
  globalThis.WebSocket = FakeWS;

  const client = new Hub.LiveFeedClient({ onTick: () => {}, onCandle: () => {}, onStatus: () => {} });
  try {
    client.setSubscriptions({
      hyperliquid: { chart: { symbol: 'BTC', tf: '1H' }, watch: ['BTC'], held: [] },
      okx: { chart: { symbol: 'BTC-USDT-SWAP', tf: '1H' }, watch: ['BTC-USDT-SWAP'], held: [] },
      binance: { chart: { symbol: 'BTCUSDT', tf: '1H' }, watch: ['BTCUSDT'], held: [] },
    });
    await new Promise(r => setTimeout(r, 15));
    const initialCount = created.length; // 1 HL + 2 OKX + 1 BN = 4
    assert.equal(initialCount, 4);

    // 切周期 1H -> 4H 并新增持仓 ETH：必须复用全部 4 条已开连接，零重连新建 Socket！
    client.setSubscriptions({
      hyperliquid: { chart: { symbol: 'BTC', tf: '4H' }, watch: ['BTC', 'ETH'], held: ['ETH'] },
      okx: { chart: { symbol: 'BTC-USDT-SWAP', tf: '4H' }, watch: ['BTC-USDT-SWAP'], held: ['ETH-USDT-SWAP'] },
      binance: { chart: { symbol: 'BTCUSDT', tf: '4H' }, watch: ['BTCUSDT'], held: ['ETHUSDT'] },
    });
    await new Promise(r => setTimeout(r, 15));
    assert.equal(created.length, initialCount, 'TF switch and new held position MUST NOT tear down and reconnect WS');

    const hlWs = created.find(w => w.url.includes('hyperliquid'));
    assert.ok(hlWs.sent.some(s => s.includes('"method":"unsubscribe"') && s.includes('"interval":"1h"')), 'HL must unsubscribe old 1h candle');
    assert.ok(hlWs.sent.some(s => s.includes('"method":"subscribe"') && s.includes('"interval":"4h"')), 'HL must subscribe new 4h candle');
    assert.ok(hlWs.sent.some(s => s.includes('"activeAssetCtx"') && s.includes('"ETH"')), 'HL must incrementally subscribe new held ETH ctx');

    const okxBiz = created.find(w => w.url.endsWith('/ws/v5/business'));
    assert.ok(okxBiz.sent.some(s => s.includes('"op":"unsubscribe"') && s.includes('"candle1H"')), 'OKX business must unsubscribe candle1H');
    assert.ok(okxBiz.sent.some(s => s.includes('"op":"subscribe"') && s.includes('"candle4H"')), 'OKX business must subscribe candle4H');

    const bnWs = created.find(w => w.url.includes('binance'));
    assert.ok(bnWs.sent.some(s => s.includes('"method":"UNSUBSCRIBE"') && s.includes('btcusdt@kline_1h')), 'Binance must UNSUBSCRIBE old kline_1h');
    assert.ok(bnWs.sent.some(s => s.includes('"method":"SUBSCRIBE"') && s.includes('btcusdt@kline_4h')), 'Binance must SUBSCRIBE new kline_4h');
  } finally {
    client.closeAll();
    globalThis.WebSocket = origWS;
  }
});

await test('Hyperliquid WS post RPC bypasses HTTP CORS preflight, stops at 1 page on off-hours candles, and streams slow xyz non-blocking', async () => {
  Hub.resetRuntimeCaches();
  const origWS = globalThis.WebSocket;
  const origFetch = globalThis.fetch;
  let httpCalls = 0;
  let wsPostCalls = 0;
  let releaseXyz = null;
  const xyzGate = new Promise(r => { releaseXyz = r; });

  globalThis.fetch = async () => {
    httpCalls++;
    await new Promise(r => setTimeout(r, 800));
    throw new Error('HTTP should lose to fast WS post RPC');
  };

  class RpcFakeWS {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      setTimeout(() => this.onopen?.({}), 0);
    }
    send(raw) {
      const msg = JSON.parse(raw);
      if (msg.method !== 'post') return;
      wsPostCalls++;
      const payload = msg.request?.payload || {};
      const reply = (data) => {
        this.onmessage?.({
          data: JSON.stringify({
            channel: 'post',
            data: { id: msg.id, response: { type: 'info', payload: { type: payload.type, data } } },
          }),
        });
      };
      if (payload.type === 'candleSnapshot') {
        // 故意返回早于 endTime 2 小时的非交易时段 K 线，验证单页即停绝不发第 2 页！
        const oldT = Date.now() - 3 * 3600_000;
        setTimeout(() => reply([
          { t: oldT, o: '100', h: '102', l: '99', c: '101', v: '50' },
          { t: oldT + 900_000, o: '101', h: '103', l: '100', c: '102', v: '60' },
        ]), 5);
      } else if (payload.type === 'metaAndAssetCtxs' && payload.dex === 'xyz') {
        xyzGate.then(() => reply([
          { universe: [{ name: 'xyz:NVDA', maxLeverage: 10 }] },
          [{ markPx: '150', midPx: '150', prevDayPx: '148', funding: '0.00001', dayNtlVlm: '120000000' }],
        ]));
      } else if (payload.type === 'metaAndAssetCtxs') {
        setTimeout(() => reply([
          { universe: [{ name: 'BTC', maxLeverage: 50 }] },
          [{ markPx: '95000', midPx: '95000', prevDayPx: '94000', funding: '0.00001', dayNtlVlm: '2000000000' }],
        ]), 5);
      }
    }
    close() { this.readyState = 3; }
  }
  globalThis.WebSocket = RpcFakeWS;

  const client = new Hub.LiveFeedClient({ onTick: () => {}, onCandle: () => {}, onStatus: () => {} });
  Hub.setHyperliquidRpcClient(client);
  try {
    client.setSubscriptions({ hyperliquid: { chart: { symbol: 'BTC', tf: '15m' }, watch: ['BTC'], held: [] } });
    await new Promise(r => setTimeout(r, 15));

    // 1) 第一次 15m 请求：WS 赢过 HTTP 并锁定 _hlPostSupported = true；且单页即止不发第 2 次请求
    const bars1 = await Hub.fetchCandles('hyperliquid', 'BTC', '15m', { limit: 300 });
    assert.equal(bars1.length, 2);
    assert.equal(wsPostCalls, 1, 'off-hours candleSnapshot must NOT trigger redundant 2nd page');

    // 2) 第二次 15m 请求：已锁定 WS post，零 HTTP fetch 调用！
    const httpBefore = httpCalls;
    const bars2 = await Hub.fetchCandles('hyperliquid', 'ETH', '15m', { limit: 300 });
    assert.equal(bars2.length, 2);
    assert.equal(httpCalls, httpBefore, 'confirmed HL WS post must bypass HTTP completely (0 CORS preflight)');

    // 3) fetchMarkets 带 onExtraMarketsHydrated：主网秒返，不被慢 xyz 阻塞，随后后台回调合并 xyz
    let extraList = null;
    const t0 = Date.now();
    const mainList = await Hub.fetchMarkets('hyperliquid', {
      xyzGraceMs: 40,
      onExtraMarketsHydrated: (_ex, list) => { extraList = list; },
    });
    assert.ok(Date.now() - t0 < 250, 'main HL markets must return immediately without blocking on slow xyz');
    assert.equal(mainList.length, 1);
    assert.equal(mainList[0].symbol, 'BTC');
    releaseXyz();
    await new Promise(r => setTimeout(r, 20));
    assert.ok(Array.isArray(extraList) && extraList[0]?.symbol === 'xyz:NVDA', 'slow xyz markets must hydrate via callback');
  } finally {
    client.closeAll();
    Hub.resetRuntimeCaches();
    globalThis.WebSocket = origWS;
    globalThis.fetch = origFetch;
  }
});

console.log(`All ${passed} exchanges tests passed.`);
