import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');
const Core = require(path.join(APP, 'js/30-trader-replay-core.js'));

function makeSyntheticBars(startSec, count, stepSec, basePrice = 100) {
  const out = [];
  let px = basePrice;
  for (let i = 0; i < count; i++) {
    const t = startSec + i * stepSec;
    const open = px;
    const delta = Math.sin(i * 0.35) * 2.1 + 0.15;
    const close = +(open + delta).toFixed(4);
    const high = +(Math.max(open, close) + 1.2 + (i % 3) * 0.3).toFixed(4);
    const low = +(Math.min(open, close) - 1.1 - (i % 4) * 0.25).toFixed(4);
    out.push({ time: t, open, high, low, close, volume: 100 + i * 3 });
    px = close;
  }
  return out;
}

function aggExact(bars15m, bucketSec) {
  const out = [];
  let cur = null;
  for (const b of bars15m) {
    const bk = Math.floor(b.time / bucketSec) * bucketSec;
    if (!cur || cur.time !== bk) {
      if (cur) out.push(cur);
      cur = { time: bk, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    }
  }
  if (cur) out.push(cur);
  return out;
}

test('built-in trader dataset json has exact 4 datasets, 5035 trades, 43 legs, and anomaly tags', () => {
  const jsonPath = path.join(APP, 'data-traders/traders-2026-12-21.json');
  assert.ok(fs.existsSync(jsonPath), 'built-in dataset file should exist');
  const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.equal(data.datasets.length, 4);
  assert.equal(data.trades.length, 5035);
  const byDs = Object.fromEntries(data.datasets.map(d => [d.id, d.tradeCount]));
  assert.deepEqual(byDs, { aoying_2026: 122, laoemo_2026: 15, bll_2026: 91, bll_hist: 4807 });
  const totalLegs = data.trades.reduce((s, t) => s + (t.legs?.length || 0), 0);
  assert.equal(totalLegs, 43);
  const invCount = data.trades.filter(t => (t.anomalies || []).includes('inverted_time')).length;
  assert.equal(invCount, 7);
  const openPos = data.trades.filter(t => t.isOpen);
  assert.equal(openPos.length, 1);
  assert.equal(openPos[0].sym, 'ETHUSDT');
});

test('computeTradeWindows: independent 200-before/in-trade/200-after windows, future cap, inverted & open safety', () => {
  const openSec = Date.UTC(2026, 10, 10, 8, 22, 0) / 1000;
  const closeSec = Date.UTC(2026, 10, 10, 14, 5, 0) / 1000;
  const nowFar = closeSec + 400 * Core.H4_SEC;
  const tr = Core.normalizeTradeRecord({ id: 't1', sym: 'ETHUSDT', side: 1, openSec, closeSec, openPx: 2000, closePx: 2100 });
  const plan = Core.computeTradeWindows(tr, { padBars: 200, nowSec: nowFar });

  assert.equal(plan.inverted, false);
  for (const tf of ['15m', '1H', '4H']) {
    const step = Core.TF_SEC[tf];
    const w = plan.windows[tf];
    assert.equal(w.openBucket % step, 0);
    assert.equal(w.closeBucket % step, 0);
    assert.equal(w.openBucket - w.loSec, 200 * step, `${tf} should have 200 bars before open`);
    assert.equal(w.hiSec - (w.closeBucket + step), 200 * step, `${tf} should have 200 bars after close`);
    assert.equal(w.postCapped, false);
  }

  // Future cap
  const nearNow = closeSec + 30 * Core.M15_SEC;
  const planNear = Core.computeTradeWindows(tr, { padBars: 200, nowSec: nearNow });
  assert.equal(planNear.windows['15m'].postCapped, true);
  assert.ok(planNear.windows['15m'].postAvailBars <= 30);

  // Inverted timestamps handled safely without throwing
  const invTr = Core.normalizeTradeRecord({ id: 'inv1', sym: 'UMA-USDT-SWAP', side: -1, openSec: closeSec, closeSec: openSec });
  const invPlan = Core.computeTradeWindows(invTr, { padBars: 200, nowSec: nowFar });
  assert.equal(invPlan.inverted, true);
  assert.equal(invPlan.openSec, openSec);
  assert.equal(invPlan.closeSec, closeSec);
});

test('buildTriTfFrame: strict zero-lookahead prefix causality across every 15m step', () => {
  const start = Date.UTC(2026, 10, 1, 0, 0, 0) / 1000;
  const bars15m = makeSyntheticBars(start, 64, Core.M15_SEC, 2000); // 16 hours = four 4H bars
  const bars1h = aggExact(bars15m, Core.H1_SEC);
  const bars4h = aggExact(bars15m, Core.H4_SEC);
  const cleanBundle = { bars15m, bars1h, bars4h };

  // Test every single 15m cursor step from step 8 to step 60
  for (let idx = 8; idx <= 60; idx++) {
    const cursorEndSec = start + idx * Core.M15_SEC;
    const clean = Core.buildTriTfFrame(cleanBundle, cursorEndSec);

    // Mutate ALL future bars (> cursorEndSec) violently across all 3 timeframes
    const poisoned = {
      bars15m: bars15m.map(b => b.time + Core.M15_SEC > cursorEndSec ? { ...b, open: 999999, high: 999999, low: 1, close: 1, volume: 9e9 } : b),
      bars1h: bars1h.map(b => b.time + Core.H1_SEC > cursorEndSec ? { ...b, open: 999999, high: 999999, low: 1, close: 1, volume: 9e9 } : b),
      bars4h: bars4h.map(b => b.time + Core.H4_SEC > cursorEndSec ? { ...b, open: 999999, high: 999999, low: 1, close: 1, volume: 9e9 } : b),
    };
    const testFrame = Core.buildTriTfFrame(poisoned, cursorEndSec);

    assert.deepEqual(testFrame.bars15m, clean.bars15m, `15m leaked future at step ${idx}`);
    assert.deepEqual(testFrame.bars1h, clean.bars1h, `1H leaked future at step ${idx}`);
    assert.deepEqual(testFrame.bars4h, clean.bars4h, `4H leaked future at step ${idx}`);

    // Verify forming flag exactness
    const last1h = clean.bars1h[clean.bars1h.length - 1];
    const last4h = clean.bars4h[clean.bars4h.length - 1];
    assert.equal(last1h.forming, cursorEndSec % Core.H1_SEC !== 0);
    assert.equal(last4h.forming, cursorEndSec % Core.H4_SEC !== 0);
    assert.equal(last1h.close, clean.bars15m[clean.bars15m.length - 1].close);
    assert.equal(last4h.close, clean.bars15m[clean.bars15m.length - 1].close);
  }
});

test('buildSymbolRoutes, alignBarsToRef (1000x scaling), and fetchTradeTriTfKlines failover', async () => {
  const okxTrade = Core.normalizeTradeRecord({
    id: 'okx1', sym: 'PEPE-USDT-SWAP', ex: 'okx', side: -1,
    openSec: Date.UTC(2026, 10, 19, 10, 0, 0) / 1000,
    closeSec: Date.UTC(2026, 10, 19, 12, 0, 0) / 1000,
    openPx: 0.00000375, closePx: 0.00000360,
  });
  const okxRoutes = Core.buildSymbolRoutes(okxTrade);
  assert.equal(okxRoutes[0].kind, 'okx');
  assert.equal(okxRoutes[0].instId, 'PEPE-USDT-SWAP');

  const binTrade = Core.normalizeTradeRecord({
    id: 'bin1', sym: 'SKHYNIXUSDT', cat: '美股', ex: 'binance', side: 1,
    openSec: Date.UTC(2026, 7, 11, 2, 0, 0) / 1000,
    closeSec: Date.UTC(2026, 7, 12, 13, 0, 0) / 1000,
    openPx: 1010, closePx: 1085,
  });
  const binRoutes = Core.buildSymbolRoutes(binTrade);
  assert.equal(binRoutes[0].kind, 'binance-um-archive');
  assert.equal(binRoutes[0].pair, 'SKHYNIXUSDT');

  // 1000x price alignment test
  const t0 = Date.UTC(2026, 10, 19, 9, 0, 0) / 1000;
  const rawBars1000 = makeSyntheticBars(t0, 20, Core.M15_SEC, 0.00375).map(b => ({
    time: b.time, open: 0.00375, high: 0.00382, low: 0.00370, close: 0.00376, volume: 100,
  }));
  const aligned = Core.alignBarsToRef(rawBars1000, 0.00000375, t0 + 4 * Core.M15_SEC, Core.M15_SEC);
  assert.equal(aligned.ok, true);
  assert.equal(aligned.scale, 0.001);
  assert.equal(aligned.basisPct, 0);

  // Mocked fetchTradeTriTfKlines: OKX fails -> falls back to Binance Spot cleanly
  const openSec = Date.UTC(2026, 10, 10, 12, 0, 0) / 1000;
  const closeSec = Date.UTC(2026, 10, 10, 15, 0, 0) / 1000;
  const mockTrade = Core.normalizeTradeRecord({ id: 'm1', sym: 'ETH-USDT-SWAP', ex: 'okx', side: 1, openSec, closeSec, openPx: 2000, closePx: 2040 });
  const mockFetch = async url => {
    if (url.includes('okx.com')) return { ok: false, status: 503 };
    if (url.includes('data.binance.vision')) return { ok: false, status: 404 };
    if (url.includes('data-api.binance.vision')) {
      const u = new URL(url);
      const iv = u.searchParams.get('interval');
      const step = iv === '4h' ? Core.H4_SEC : iv === '1h' ? Core.H1_SEC : Core.M15_SEC;
      const s = Math.floor(Number(u.searchParams.get('startTime')) / 1000);
      const e = Math.floor(Number(u.searchParams.get('endTime')) / 1000);
      const rows = [];
      for (let t = s; t <= e && rows.length < 1000; t += step) {
        rows.push([t * 1000, '2000', '2050', '1980', '2020', '500']);
      }
      return { ok: true, status: 200, json: async () => rows };
    }
    return { ok: false, status: 404 };
  };
  const bundle = await Core.fetchTradeTriTfKlines(mockTrade, {
    padBars: 40,
    nowSec: closeSec + 100 * Core.H4_SEC,
    fetchFn: mockFetch,
  });
  assert.ok(bundle.bars15m.length >= 80);
  assert.ok(bundle.bars1h.length >= 80);
  assert.ok(bundle.bars4h.length >= 80);
  assert.match(bundle.sources['15m'], /Binance 现货/);
});

test('computeTradePathology: MAE, MFE, giveback, exact R, post-exit verdict & pre-entry context', () => {
  const start = Date.UTC(2026, 10, 1, 0, 0, 0) / 1000;
  const openIdx = 200;
  const closeIdx = 208;
  const bars15m = [];
  for (let i = 0; i < 420; i++) {
    const t = start + i * Core.M15_SEC;
    let o = 100, h = 101, l = 99, c = 100;
    if (i < openIdx) { o = 90 + (i / openIdx) * 10; h = o + 1; l = o - 1; c = o; }
    else if (i === openIdx) { o = 100; h = 102; l = 98; c = 101; } // MAE = -2%
    else if (i === openIdx + 3) { o = 104; h = 110; l = 103; c = 108; } // MFE = +10%
    else if (i <= closeIdx) { o = 106; h = 107; l = 105; c = 106; } // exit @ 106 (+6%)
    else { o = 106; h = 116; l = 105.5; c = 114; } // post-exit rockets another +9.4% -> 卖飞!
    bars15m.push({ time: t, open: o, high: h, low: l, close: c, volume: 100 });
  }
  const bars1h = aggExact(bars15m, Core.H1_SEC);
  const bars4h = aggExact(bars15m, Core.H4_SEC);
  const tr = Core.normalizeTradeRecord({
    id: 'p1', sym: 'SOL-USDT-SWAP', ex: 'okx', side: 1, lev: 5,
    openSec: start + openIdx * Core.M15_SEC,
    closeSec: start + closeIdx * Core.M15_SEC,
    openPx: 100, closePx: 106, initStop: 96, margin: 1000, notional: 5000, pnl: 300, roi: 30,
  });
  const patho = Core.computeTradePathology(tr, { bars15m, bars1h, bars4h });
  assert.equal(patho.mfePct, 10);
  assert.equal(patho.maePct, -2);
  assert.equal(patho.givebackPct, 40); // (10 - 6) / 10 = 40%
  assert.equal(patho.realizedR, 1.5);  // +6% / 4% risk = 1.5R
  assert.equal(patho.mfeR, 2.5);       // +10% / 4% risk = 2.5R
  assert.equal(patho.maeR, -0.5);      // -2% / 4% risk = -0.5R
  assert.ok(patho.postHorizons[60].favPct > 8);
  assert.match(patho.postVerdict.text, /卖飞/);
  assert.ok(patho.preContext['15m'].posPct > 80);
});

test('parseUploadedFile: CSV auto-mapping and real Excel workbook roundtrip', async () => {
  const csv = [
    '序号,标的,方向,杠杆,开仓时间(UTC+8),平仓时间(UTC+8),开仓均价,平仓均价,已实现盈亏_USDT,保证金收益率(%)',
    '1,BTCUSDT,多,10,2026-11-01 08:00:00,2026-11-01 12:00:00,70000,71400,2000,20',
    '2,ETHUSDT,空,5,2026-11-02 10:00:00,2026-11-02 11:30:00,2500,2550,-500,-10',
  ].join('\n');
  const csvRes = await Core.parseUploadedFile('sample.csv', new TextEncoder().encode(csv));
  assert.equal(csvRes.trades.length, 2);
  assert.equal(csvRes.trades[0].sym, 'BTCUSDT');
  assert.equal(csvRes.trades[0].side, 1);
  assert.equal(csvRes.trades[1].side, -1);

  const realXlsx = '/home/antigravity/upload/e5a50282-6e91-4d33-be3e-20fdb06b291b/加密交易员开平仓记录_2026-12-21.xlsx';
  if (fs.existsSync(realXlsx)) {
    const buf = fs.readFileSync(realXlsx);
    const xlsxRes = await Core.parseUploadedFile('加密交易员开平仓记录_2026-12-21.xlsx', buf);
    assert.equal(xlsxRes.datasets.length, 4);
    assert.equal(xlsxRes.trades.length, 5034); // 4 closed sheets
    const laoLegs = xlsxRes.trades.filter(t => t.trader === '老恶魔').reduce((s, t) => s + t.legs.length, 0);
    assert.equal(laoLegs, 41);
  }
});

test('computeTraderLogicProfile, exportProfileMarkdown & concurrency helpers', () => {
  const t1 = Core.normalizeTradeRecord({ id: 'a#1', ds: 'a', trader: '熬鹰', seq: 1, sym: 'BTCUSDT', side: 1, openSec: 1000, closeSec: 5000, openPx: 100, closePx: 110, pnl: 500, roi: 50, holdMin: 66 });
  const t2 = Core.normalizeTradeRecord({ id: 'a#2', ds: 'a', trader: '熬鹰', seq: 2, sym: 'ETHUSDT', side: -1, openSec: 2000, closeSec: 4000, openPx: 50, closePx: 52, pnl: -200, roi: -20, holdMin: 33 });
  const t3 = Core.normalizeTradeRecord({ id: 'a#3', ds: 'a', trader: '熬鹰', seq: 3, sym: 'BTCUSDT', side: 1, openSec: 8000, closeSec: 9000, openPx: 112, closePx: 118, pnl: 300, roi: 30, holdMin: 16 });
  const all = [t1, t2, t3];
  assert.deepEqual(Core.findConcurrentTrades(t1, all).map(x => x.id), ['a#2']);
  assert.equal(Core.findAdjacentSameSymbol(t1, all).next.id, 'a#3');

  const anns = {
    'a#1': { primaryTf: '4H', entryTags: ['均线回踩(MA20/60)'], exitTags: ['目标位止盈'], rating: 'star', note: '4H MA20 回踩放量' },
    'a#2': { primaryTf: '15m', entryTags: ['均线回踩(MA20/60)', '假突破/扫流动性'], exitTags: ['结构破位'], rating: 'normal', note: '' },
  };
  const prof = Core.computeTraderLogicProfile(all, anns);
  assert.equal(prof.reviewed, 2);
  assert.equal(prof.ratings.star, 1);
  assert.equal(prof.primaryTf['4H'], 1);
  const maRow = prof.entryTags.find(r => r.tag === '均线回踩(MA20/60)');
  assert.equal(maRow.n, 2);
  assert.equal(maRow.winRate, 50);
  const md = Core.exportProfileMarkdown('熬鹰测试', all, anns);
  assert.match(md, /交易员逻辑拆解研报/);
  assert.match(md, /4H MA20 回踩放量/);
});
