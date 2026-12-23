import test from 'node:test';
import assert from 'node:assert/strict';
import CI from '../js/28-case-index.js';
import RC from '../js/28-retrieval-core.js';
import H from '../js/holding-core.js';
import Q from '../js/qbank-core.js';
import SyncCore from '../js/06-practice-sync-core.js';

function genBars(n, startPx = 100, step = 0.002, startTs = 1700000000, dt = 86400, volBase = 1000) {
  const out = [];
  let p = startPx;
  for (let i = 0; i < n; i++) {
    const o = p;
    const c = o * (1 + step + Math.sin(i / 5) * 0.006);
    const h = Math.max(o, c) * 1.006;
    const l = Math.min(o, c) * 0.994;
    const v = i === n - 1 ? volBase * 2.5 : volBase;
    out.push([startTs + i * dt, o, h, l, c, v]);
    p = c;
  }
  return out;
}

test('6-source unified CaseIndex: live, practice (curated+pending+regime9+vol), decisions, journal, struct/ann, trader_replay, and cloud featureStub', async () => {
  const dailyBars = genBars(260, 100, 0.0025, 1680000000, 86400, 1500);
  const bars15m = genBars(260, 50, 0.001, 1750000000, 900, 5000);

  // 1) Live trade (with volume preserved)
  const liveCase = H.normalize({
    source: 'live',
    sym: 'SOLUSDT',
    dir: 1,
    opened: bars15m[180][0] + 60,
    closed: bars15m[200][0] + 60,
    avg: bars15m[180][4],
    exit: bars15m[200][4],
    qty: 10,
    pnl: 150,
    stop: bars15m[180][3] * 0.99,
    bars: bars15m,
  });

  // 2) Practice session (pending in Inbox, with regimeTag '上涨转震荡', volume b[5], AND wait/skip decision)
  const prSession = {
    id: 202601,
    ts: 1760000000000,
    sym: 'BTC',
    tf: '1D',
    cond: '完成',
    flag: true,
    regimeTag: '上涨转震荡',
    trades: [
      {
        pid: 1,
        symbol: 'BTC',
        tf: '1D',
        side: '多',
        entry_ts: dailyBars[170][0],
        exit_ts: dailyBars[185][0],
        entry_prices: [dailyBars[170][4]],
        exit_price: dailyBars[185][4],
        initial_stop: dailyBars[170][3] * 0.98,
        r0: 100,
        pnl_u: 220,
        r_final: 2.2,
        max_r: 2.6,
        partial: false,
        tags: { entry: ['均线突破(MA20)'], exit: ['拿不住'] },
      },
    ],
    research: {
      schema: 2,
      bars: dailyBars,
      decisions: [
        {
          id: 'dec-wait-1',
          choice: 'wait',
          side: '多',
          barTime: dailyBars[160][0],
          reason: '等回踩 MA20',
          reference: { price: dailyBars[160][4], stop: dailyBars[160][3] },
          tags: { entry: ['均线回踩(MA20)'] },
        },
      ],
      events: [],
    },
  };

  // 2b) Cloud-synced practice session packed by PracticeSyncCore (bars stripped to [], retains featureStub!)
  const syncedRaw = { ...prSession, id: 202602, sym: 'ETH', tf: '15m', mode: 'crypto_intraday', research: { schema: 2, barsBySym: { ETH: bars15m }, decisions: [], events: [] }, trades: [{ ...prSession.trades[0], pid: 2, symbol: 'ETH', tf: '15m', entry_ts: bars15m[175][0], exit_ts: bars15m[190][0], entry_prices: [bars15m[175][4]], exit_price: bars15m[190][4] }] };
  const packedSynced = SyncCore.packSession(syncedRaw);
  assert.deepEqual(packedSynced.research.bars, []);
  assert.ok(packedSynced.research.featureStub?.byTrade, 'packSession 应保留紧凑 featureStub');

  // 4) Replay journal trade (no inline bars -> reconstructed via kbinLoader!)
  const journal = [
    {
      trade_id: 'j-1',
      pos_key: '10|BTC|1D|1|多',
      sym: 'BTC',
      symbol: 'BTC',
      tf: '1D',
      mode: 'replay',
      pid: 10,
      side: '多',
      entry_ts: dailyBars[150][0],
      exit_ts: dailyBars[165][0],
      entry: dailyBars[150][4],
      exit_price: dailyBars[165][4],
      initial_stop: dailyBars[150][3] * 0.98,
      r0: 100,
      pnl_u: 180,
      tags: { entry: ['收敛突破'], exit: [] },
    },
  ];

  // 5a) Struct annotation + 5b) Buy-point annotation
  const structAnnotations = [
    {
      id: 's-box-1',
      sym: 'BTC',
      tf: '1D',
      type: 'zone',
      subtype: 'buildup',
      expectedDir: 1,
      quality: 'A',
      note: '典型窄幅蓄势',
      endTime: dailyBars[140][0],
      localBars: dailyBars.slice(100, 150),
    },
  ];
  const buyAnnotations = {
    [`BTC|1D|MA20|${dailyBars[130][0]}`]: { d: 'skip', reasons: ['高位震荡'], note: '太高不做', tag: 'MA20' },
  };

  // 6) Trader replay
  const traderDatasets = [
    {
      id: 'ds1',
      trades: [
        { id: 'tr-ext-1', trader: 'MasterA', sym: 'BTCUSDT', side: 1, openSec: bars15m[160][0], closeSec: bars15m[175][0], openPx: bars15m[160][4], closePx: bars15m[175][4], pnl: 500 },
      ],
    },
  ];
  const traderKlines = [{ key: 'tr-ext-1', bundle: { bars15m } }];
  const traderAnnotations = { 'tr-ext-1': { primaryTf: '15m', rating: 'star', entryTags: ['假突破/扫流动性'], note: '经典扫损收回' } };

  const kbinLoader = async sym => {
    if (sym === 'BTC') return { levels: { '1D': { candles: dailyBars.map(b => b.slice(0, 5)), volume: dailyBars.map(b => b[5]) } } };
    return null;
  };

  const stats = await CI.rebuild({
    skipPersist: true,
    kbinLoader,
    sources: {
      holdingCases: [liveCase],
      progress: { notes: {}, curation: {} },
      practiceSessions: [prSession, packedSynced],
      journal,
      structAnnotations,
      buyAnnotations,
      traderDatasets,
      traderKlines,
      traderAnnotations,
    },
  });

  assert.equal(stats.bySource.live_trade, 1);
  assert.equal(stats.bySource.practice_trade, 2, '含本地 pending 练习 + 云同步 featureStub 练习');
  assert.equal(stats.bySource.practice_decision, 1, '含 wait/skip 决策');
  assert.equal(stats.bySource.replay_journal, 1, '含手动复盘交易');
  assert.equal(stats.bySource.struct_annotation, 2, '含结构标注 + 买点标注');
  assert.equal(stats.bySource.trader_replay, 1, '含外部交易员案例');
  assert.equal(stats.indexed, stats.total, '所有 6 路样本均成功产出有效检索特征');

  const samples = await CI.getSamples();
  const prSample = samples.find(s => s.id.startsWith('pr-202601'));
  assert.equal(prSample.pending, true, '未核对练习也进入统一索引，不再隐身');
  assert.equal(prSample.regimeTransition, '上涨转震荡');
  assert.equal(prSample.rgPreUser, 'up');
  assert.equal(prSample.rgPost, 'flat');
  assert.ok(prSample.marketOutcome.long?.horizons?.[20], '统一因果市场结果已就绪');

  // 验证 KBIN 零冗余重建 loadSampleBars
  const jrSample = samples.find(s => s.source === 'replay_journal');
  const loadedBars = await CI.loadSampleBars(jrSample, { kbinLoader });
  assert.ok(loadedBars.length >= 100, '手动复盘样本通过 KBIN 零冗余重建 K 线切片');
  assert.ok(Number.isFinite(loadedBars[0][5]), '重建切片保留成交量');

  // 验证云同步 featureStub 样本可正常参与检索
  const syncedSample = samples.find(s => s.id.startsWith('pr-202602'));
  assert.ok(syncedSample.features && syncedSample.features.fromStub === true);
});

test('holding-core & qbank-core preserve volume and fix poolSize over-counting bug', async () => {
  const t0 = 1760000400;
  const rows = Array.from({ length: 420 }, (_, i) => {
    const ts = (t0 - 205 * 900 + i * 900) * 1000;
    return [ts, '100', '101', '99', '100.5', i === 204 ? '9500' : '1000'];
  });
  const fetched = await Q.fetchOnlineTradeBars('SOLUSDT', t0, t0 + 3600, {
    fetchFn: async () => ({ ok: true, json: async () => rows }),
  });
  assert.equal(fetched.bars[0][5], 1000, 'parseExchangeRows 必须保留成交量 r[5]');

  // poolSize 只计有效特征案例（无 K 线的 live 案例不虚增 poolSize）
  const barsWithData = genBars(150, 100, 0.002, 1700000000, 86400);
  const bars15 = genBars(250, 100, 0.002, 1700000000, 900);
  const cValid = H.normalize({
    source: 'live', sym: 'BTCUSDT', dir: 1,
    opened: bars15[180][0] + 60, closed: bars15[195][0] + 60,
    avg: bars15[180][4], exit: bars15[195][4], qty: 1, pnl: 50,
    bars: bars15,
  });
  const cNoBars1 = H.normalize({
    source: 'live', sym: 'ETHUSDT', dir: 1, opened: 1710000000, closed: 1710003600,
    avg: 2000, exit: 2100, qty: 1, pnl: 100,
  }, { allowNoBars: true });
  const cNoBars2 = H.normalize({
    source: 'live', sym: 'SOLUSDT', dir: 1, opened: 1711000000, closed: 1711003600,
    avg: 100, exit: 95, qty: 1, pnl: -5,
  }, { allowNoBars: true });
  const res = Q.searchSimilar(barsWithData, [cValid, cNoBars1, cNoBars2], { minScore: 0 });
  assert.equal(res.poolSize, 1, '无 K 线案例绝不虚报在 poolSize 中');
});

test('Domain B scanMarketAnalogues scans KBIN 1D & local crypto chunks with NMS and blind anti-spoiler', async () => {
  // 构造 900 根 1D 历史，在第 300 根植入与末尾查询完全一致的形态片段
  const base = genBars(900, 100, 0.0005, 1550000000, 86400, 2000);
  const motif = [];
  let p = 1.0;
  for (let i = 0; i < 30; i++) {
    p *= i < 12 ? 1.015 : i < 24 ? 0.991 : (i < 29 ? 1.001 : 1.045);
    motif.push(p);
  }
  const inject = (arr, endIdx, scalePx) => {
    const start = endIdx - motif.length + 1;
    for (let k = 0; k < motif.length; k++) {
      const o = k === 0 ? scalePx : arr[start + k - 1][4];
      const c = scalePx * motif[k];
      arr[start + k] = [arr[start + k][0], o, Math.max(o, c) * 1.004, Math.min(o, c) * 0.996, c, k === motif.length - 1 ? 5000 : 1200];
    }
  };
  inject(base, 300, 120);
  inject(base, 850, 480);

  const qBars = base.slice(0, 851);
  const res = await CI.scanMarketAnalogues(
    { bars: qBars, barIdx: 850, tf: '1D', sym: 'BTC', dir: 1 },
    {
      symbols: ['BTC'],
      kbinLoader: async () => ({ levels: { '1D': { candles: base.map(b => b.slice(0, 5)), volume: base.map(b => b[5]) } } }),
      includeBelowP85: true,
    }
  );
  assert.equal(res.scannedBars, 900);
  assert.ok(res.matches.length >= 1);
  assert.ok(Math.abs(res.matches[0].sample.t0 - base[300][0]) <= 86400 * 3, '应精准命中 300 根处植入的历史双胞胎');
  // 域 B 扫描结果绝不污染个人执行统计 myOutcome
  assert.equal(res.stats.byDir.long.personalN, 0);
  assert.equal(res.stats.byDir.long.my.buyCount, 0);

  // 本地加密缓存分块 (1H) 扫描
  const h1Bars = genBars(400, 2000, 0.0005, 1740000000, 3600, 3000);
  inject(h1Bars, 150, 2000);
  inject(h1Bars, 350, 2600);
  const cryptoRes = await CI.scanMarketAnalogues(
    { bars: h1Bars.slice(0, 351), barIdx: 350, tf: '1H', sym: 'ETH', dir: 1 },
    {
      cryptoChunks: [{ key: 'ETH|1H|1740000000|1742000000', bars: h1Bars.map(b => ({ time: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] })) }],
      includeBelowP85: true,
    }
  );
  assert.ok(cryptoRes.scannedBars >= 400);
  assert.ok(cryptoRes.matches.length >= 1);
  assert.ok(Math.abs(cryptoRes.matches[0].sample.t0 - h1Bars[150][0]) <= 3600 * 3, '本地加密 1H 缓存应精准召回植入片段');
});
