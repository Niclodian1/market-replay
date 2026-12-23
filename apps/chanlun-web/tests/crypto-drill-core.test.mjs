import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Core = require('../js/31-crypto-drill-core.js');

// 同时载入 06-practice-core.js 以校验 PracticeStore 归档结构完全兼容
const practiceCorePath = path.resolve(import.meta.dirname, '../js/06-practice-core.js');
const practiceSandbox = { console };
vm.runInNewContext(fs.readFileSync(practiceCorePath, 'utf8'), practiceSandbox);
const PracticeCore = practiceSandbox.PracticeCore;

function genSeries(startSec, count, stepSec, basePrice, driftPerBar = 0.0005, amp = 0.008, skipSet = new Set()) {
  const out = [];
  let px = basePrice;
  for (let i = 0; i < count; i++) {
    const t = startSec + i * stepSec;
    if (skipSet.has(i)) continue;
    const wave = Math.sin(i * 0.27) * amp + driftPerBar;
    const open = px;
    const close = Math.max(0.01, open * (1 + wave));
    const high = Math.max(open, close) * (1 + amp * 0.6);
    const low = Math.min(open, close) * (1 - amp * 0.6);
    out.push({ time: t, open, high, low, close, volume: 1000 + (i % 7) * 150 });
    px = close;
  }
  return out;
}

function genDaily(startDaySec, count, basePrice) {
  return genSeries(startDaySec, count, Core.DAY_SEC, basePrice, 0.002, 0.02);
}

test('normalizeSelectedSymbols & effectiveInceptionSec enforce 1-3 symbols and SOL inception', () => {
  assert.deepEqual(Core.normalizeSelectedSymbols(['sol', 'btc']), ['BTC', 'SOL']);
  assert.deepEqual(Core.normalizeSelectedSymbols([]), ['BTC']);
  assert.deepEqual(Core.normalizeSelectedSymbols(['ETH', 'ETH', 'DOGE']), ['ETH']);

  const incBtcEth = Core.effectiveInceptionSec(['BTC', 'ETH']);
  const incWithSol = Core.effectiveInceptionSec(['BTC', 'ETH', 'SOL']);
  assert.ok(incWithSol > incBtcEth);
  assert.equal(incWithSol, Core.SYMBOLS.SOL.inceptionSec);

  const nowSec = Math.floor(Date.UTC(2026, 5, 1) / 1000);
  const earlyWithSol = Core.computeEraBounds('early', ['BTC', 'SOL'], '1H', nowSec);
  assert.equal(earlyWithSol.ok, false);
  assert.equal(earlyWithSol.fallbackEra, 'all');

  const earlyNoSol = Core.computeEraBounds('early', ['BTC', 'ETH'], '1H', nowSec);
  assert.equal(earlyNoSol.ok, true);
  assert.ok(earlyNoSol.minStartSec < Core.SYMBOLS.SOL.inceptionSec);
});

test('alignMultiSymbolSeries strictly intersects timestamps and audits gaps', () => {
  const t0 = Math.floor(Date.UTC(2024, 0, 1) / 1000);
  const btc = genSeries(t0, 600, Core.H1_SEC, 42000, 0.0003, 0.005, new Set([10]));
  const eth = genSeries(t0, 600, Core.H1_SEC, 2300, 0.0002, 0.006, new Set([25, 26]));
  const sol = genSeries(t0, 600, Core.H1_SEC, 100, 0.0008, 0.01, new Set([40]));

  const res = Core.alignMultiSymbolSeries({ BTC: btc, ETH: eth, SOL: sol }, ['SOL', 'BTC', 'ETH'], Core.H1_SEC);
  assert.deepEqual(res.symbols, ['BTC', 'ETH', 'SOL']);
  assert.equal(res.timeline.length, 596);
  for (let i = 0; i < res.timeline.length; i++) {
    assert.equal(res.aligned.BTC[i].time, res.timeline[i]);
    assert.equal(res.aligned.ETH[i].time, res.timeline[i]);
    assert.equal(res.aligned.SOL[i].time, res.timeline[i]);
  }
  assert.equal(res.gaps.gapEvents, 3);
  assert.equal(res.gaps.maxGapBars, 2);
});

test('buildCausalFrame enforces strict ZERO-LOOKAHEAD across candles, MA, MACD, ATR, RS and 1D background', () => {
  const t0 = Math.floor(Date.UTC(2024, 2, 1, 0, 0, 0) / 1000);
  const dailyStart = t0 - 150 * Core.DAY_SEC;
  const symbols = ['BTC', 'ETH', 'SOL'];

  const aligned = {
    BTC: genSeries(t0, 700, Core.H1_SEC, 60000, 0.0004, 0.005),
    ETH: genSeries(t0, 700, Core.H1_SEC, 3400, 0.0002, 0.006),
    SOL: genSeries(t0, 700, Core.H1_SEC, 130, 0.001, 0.01),
  };
  const timeline = aligned.BTC.map(b => b.time);
  const dailyBySym = {
    BTC: genDaily(dailyStart, 220, 45000),
    ETH: genDaily(dailyStart, 220, 2600),
    SOL: genDaily(dailyStart, 220, 90),
  };

  const drill = {
    symbols, tf: '1H', tfSec: Core.H1_SEC,
    timeline, aligned, dailyBySym,
    startIdx: 340, lookback: 200, forward: 200, tail: 60, warmup: 140,
  };

  const cursorIdx = 385; // T+45
  const frameClean = Core.buildCausalFrame(drill, cursorIdx, {
    maPeriods: [20, 60, 120],
    revealed: false,
    showDailyCtx: true,
    includeMacd: true,
  });

  assert.equal(frameClean.step, 45);
  assert.equal(frameClean.cutIdx, cursorIdx);
  assert.equal(frameClean.perSym.BTC.candles.length, 200 + 45 + 1);
  assert.equal(frameClean.perSym.BTC.candles.at(-1).time, timeline[cursorIdx]);

  // 极端篡改：把所有未来小周期 K 线（idx > cursorIdx）以及当日及未来 1D 日线全部污染为 9999999
  const curDayOpen = Math.floor(timeline[cursorIdx] / Core.DAY_SEC) * Core.DAY_SEC;
  const poisonedAligned = {};
  const poisonedDaily = {};
  for (const s of symbols) {
    poisonedAligned[s] = aligned[s].map((b, idx) => idx > cursorIdx
      ? { time: b.time, open: 9999999, high: 9999999, low: 0.001, close: 9999999, volume: 999999999 }
      : { ...b });
    poisonedDaily[s] = dailyBySym[s].map(d => d.time >= curDayOpen
      ? { time: d.time, open: 9999999, high: 9999999, low: 0.001, close: 9999999, volume: 999999999 }
      : { ...d });
  }

  const framePoisoned = Core.buildCausalFrame(
    { ...drill, aligned: poisonedAligned, dailyBySym: poisonedDaily },
    cursorIdx,
    { maPeriods: [20, 60, 120], revealed: false, showDailyCtx: true, includeMacd: true }
  );

  // 严格逐字节完全相等，证明绝对无未来函数泄露！
  assert.deepEqual(framePoisoned, frameClean);

  // 验证 1D 当日 Forming 柱确实精确由当日已揭示小周期聚合
  const btcTodayBars = aligned.BTC.slice(0, cursorIdx + 1).filter(b => Math.floor(b.time / Core.DAY_SEC) * Core.DAY_SEC === curDayOpen);
  const f1d = frameClean.perSym.BTC.dailyCtx.forming;
  assert.equal(f1d.open, btcTodayBars[0].open);
  assert.equal(f1d.close, btcTodayBars.at(-1).close);
  assert.equal(f1d.high, Math.max(...btcTodayBars.map(b => b.high)));
  assert.equal(f1d.low, Math.min(...btcTodayBars.map(b => b.low)));
});

test('pickDrillStartIndex selects clean windows and respects divergence scoring', () => {
  const t0 = Math.floor(Date.UTC(2024, 0, 1) / 1000);
  const btc = genSeries(t0, 900, Core.H1_SEC, 50000, 0.0001, 0.003);
  const eth = genSeries(t0, 900, Core.H1_SEC, 3000, 0.0001, 0.004);
  const sol = genSeries(t0, 900, Core.H1_SEC, 100, 0.0018, 0.009);
  const alignedData = Core.alignMultiSymbolSeries({ BTC: btc, ETH: eth, SOL: sol }, ['BTC', 'ETH', 'SOL'], Core.H1_SEC);

  const pick = Core.pickDrillStartIndex(alignedData, {
    tfSec: Core.H1_SEC,
    warmup: 140,
    lookback: 200,
    forward: 200,
    tail: 60,
    topic: 'divergence',
    rng: () => 0.1,
  });
  assert.equal(pick.ok, true);
  assert.ok(pick.startIdx >= 340);
  assert.ok(pick.startIdx <= 900 - 1 - 200 - 60);
  assert.equal(pick.gaps.maxGapBars, 0);
});

test('Portfolio supports concurrent BTC+SOL positions, conservative SL-over-TP, gap fill, floating-profit add-on, cfEquity & PracticeCore compat', () => {
  const pf = Core.createPortfolio({ capital0: 100000 });
  const t0 = Math.floor(Date.UTC(2024, 5, 1, 0, 0, 0) / 1000);

  // 1) 同时开 BTC 多单（本金 10000, 5x）与 SOL 空单（本金 10000, 5x）
  const openBtc = pf.openPosition({
    sym: 'BTC', tf: '1H', side: '多', price: 60000, t: t0, step: 0,
    capital: 10000, leverage: 5, stop: 58800, tp: 63600, tags: ['BTC领涨共振'],
  });
  assert.equal(openBtc.ok, true);

  const openSol = pf.openPosition({
    sym: 'SOL', tf: '1H', side: '空', price: 150, t: t0, step: 0,
    capital: 10000, leverage: 5, stop: 156, tp: 138, tags: ['滞涨空弱势'],
  });
  assert.equal(openSol.ok, true);
  assert.equal(pf.balance, 80000);

  pf.recordCurve(0, { BTC: 60000, SOL: 150 });
  assert.equal(pf.curve[0].eq, 100000);

  // 2) 第 1 步：BTC 涨到 62400 (+4% -> +2000U 浮盈 -> +2R)，SOL 涨到 151（微亏）
  const step1 = pf.onBarAdvance({
    BTC: { time: t0 + 3600, open: 60100, high: 62500, low: 59900, close: 62400 },
    SOL: { time: t0 + 3600, open: 150, high: 152, low: 149, close: 151 },
  }, 1);
  assert.equal(step1.events.length, 0);
  // BTC 浮盈 +2000, SOL 浮亏 -(1/150)*5*10000 = -333.33
  assert.ok(Math.abs(step1.equity - (100000 + 2000 - 333.33)) < 0.1);

  // 3) 检查 BTC 推保本就绪 (>= 1.5R) 并使用浮盈加仓 1000U（不消耗现金余额！）
  const beState = Core.posBeState(openBtc.pos, 62400);
  assert.equal(beState.ready, true);
  const addBad = pf.addPosition(openBtc.pos.id, { price: 62400, t: t0 + 3600, step: 1, capital: 2500, leverage: 5 });
  assert.equal(addBad.ok, false); // 超出 2000U 浮盈预算
  const addOk = pf.addPosition(openBtc.pos.id, { price: 62400, t: t0 + 3600, step: 1, capital: 1000, leverage: 5 });
  assert.equal(addOk.ok, true);
  assert.equal(pf.balance, 80000); // 现金余额绝不减少

  // 一键推保本：只动浮盈的 BTC，不动浮亏的 SOL
  const moved = pf.pushAllBreakeven({ BTC: 62400, SOL: 151 });
  assert.equal(moved.length, 1);
  assert.equal(moved[0].pos.sym, 'BTC');

  // 4) 第 2 步：BTC 同时触及 TP (63600) 但未触及已上移的保本止损 -> BTC 触发止盈；
  //    SOL 同时触及 SL (156) 和 TP (138)（宽幅插针） -> 保守判定严格先打止损，且跳空开盘 157 按开盘价成交！
  const step2 = pf.onBarAdvance({
    BTC: { time: t0 + 7200, open: 62500, high: 64000, low: 62000, close: 63800 },
    SOL: { time: t0 + 7200, open: 157, high: 158, low: 135, close: 140 },
  }, 2);
  assert.equal(step2.events.length, 2);
  assert.equal(step2.events.find(e => e.sym === 'BTC').kind, 'tp');
  assert.equal(step2.events.find(e => e.sym === 'SOL').kind, 'stop');
  assert.equal(step2.events.find(e => e.sym === 'SOL').trade.exit_price, 157); // 跳空穿损按 open 成交
  assert.equal(pf.positions.length, 0);
  assert.equal(pf.hadAdds, true);
  assert.ok(pf.addPnlRealized > 0); // 加仓在 62400 -> 63600 贡献正收益

  // 5) 校验归档与 PracticeCore.positions() 完全兼容
  const row = pf.buildArchiveRow({ symbols: ['BTC', 'SOL'], tf: '1H', startTs: t0, steps: 2, maxSteps: 200 });
  assert.equal(row.mode, 'crypto_intraday');
  assert.equal(row.sym, 'BTC+SOL');
  const parsed = PracticeCore.positions(row.trades);
  assert.equal(parsed.length, 2);
  assert.equal(parsed.filter(p => p.closed).length, 2);
  assert.equal(row.perSymbol.find(x => x.sym === 'BTC').wins, 1);
  assert.equal(row.perSymbol.find(x => x.sym === 'SOL').wins, 0);
});

test('fetchSymbolRange falls back to OKX when Binance fails', async () => {
  const t0 = Math.floor(Date.UTC(2024, 6, 1) / 1000);
  const calls = [];
  const fakeFetch = async url => {
    calls.push(url);
    if (url.includes('binance.vision')) {
      return { ok: false, status: 451, async json() { return {}; } };
    }
    if (url.includes('okx.com')) {
      // OKX 返回倒序毫秒数组
      const data = [];
      for (let i = 9; i >= 0; i--) {
        data.push([String((t0 + i * Core.H1_SEC) * 1000), '60000', '60500', '59800', '60200', '123']);
      }
      return { ok: true, status: 200, async json() { return { code: '0', data }; } };
    }
    return { ok: false, status: 404, async json() { return {}; } };
  };

  const res = await Core.fetchSymbolRange('BTC', '1H', t0, t0 + 10 * Core.H1_SEC, {
    fetchFn: fakeFetch,
    nowSec: t0 + 1000 * Core.H1_SEC,
  });
  assert.equal(res.source, 'okx');
  assert.equal(res.bars.length, 10);
  assert.equal(res.bars[0].time, t0);
  assert.ok(calls.some(u => u.includes('binance.vision')));
  assert.ok(calls.some(u => u.includes('okx.com')));
});

test('Portfolio partial close conserves margin and full loss triggers liquidation', () => {
  const pf = Core.createPortfolio({ capital0: 10000 });
  const t0 = Math.floor(Date.UTC(2024, 7, 1) / 1000);
  const o1 = pf.openPosition({ sym: 'ETH', tf: '4H', side: '多', price: 3000, t: t0, step: 0, capital: 4000, leverage: 5 });
  assert.equal(o1.ok, true);
  assert.equal(pf.balance, 6000);

  // 涨 10% 至 3300 -> 浮盈 +2000U，平半仓应收回 2000 保证金 + 1000 盈利 = +3000 -> 余额 9000
  const pc = pf.closePosition(o1.pos.id, { price: 3300, t: t0 + 14400, step: 1, ratio: 0.5, reason: '减半止盈' });
  assert.equal(pc.ok, true);
  assert.equal(pc.trade.partial, true);
  assert.equal(pc.trade.pnl_u, 1000);
  assert.equal(pf.balance, 9000);
  assert.equal(Core.posMarginOf(o1.pos), 2000);

  // 全仓重仓爆仓测试
  const pf2 = Core.createPortfolio({ capital0: 10000 });
  pf2.openPosition({ sym: 'BTC', tf: '15m', side: '多', price: 50000, t: t0, step: 0, capital: 10000, leverage: 10 });
  const liq = pf2.onBarAdvance({
    BTC: { time: t0 + 900, open: 50000, high: 50100, low: 44000, close: 44500 },
  }, 1);
  assert.equal(liq.liquidated, true);
  assert.equal(pf2.positions.length, 0);
  assert.equal(pf2.balance, 0);
});

test('computeThreeTierStops respects 5-bar causal fractals (zero-lookahead) and calcRiskSizing computes exact risk budget', () => {
  const t0 = Math.floor(Date.UTC(2024, 8, 1) / 1000);
  const bars = [];
  // 构造明确分型低点在 idx=12 (low=92)，其余单调缓升避免产生更近的随机分型，idx=19 收在 100 (low=98.5)
  for (let i = 0; i < 25; i++) {
    const low = i === 12 ? 92 : (i === 19 ? 98.5 : 95 + i * 0.15);
    const close = i === 19 ? 100 : low + 1.5;
    bars.push({ time: t0 + i * Core.H1_SEC, open: close - 0.5, high: close + 1, low, close, volume: 500 });
  }
  const sClean = Core.computeThreeTierStops(bars, 19, '多', 100);
  assert.equal(sClean.bar, 98.5);
  assert.equal(sClean.swing, 92);
  assert.ok(sClean.atr != null && sClean.atr < 100);

  // 篡改 idx > 19 的未来数据不应影响三档止损
  const poisoned = bars.map((b, idx) => idx > 19 ? { ...b, low: 1, high: 99999, close: 99999 } : b);
  const sPoison = Core.computeThreeTierStops(poisoned, 19, '多', 100);
  assert.deepEqual(sPoison, sClean);

  // 以损定仓 1.5% 风险计算
  const sz = Core.calcRiskSizing({ equity: 100000, riskPct: 1.5, entry: 100, stop: 97, side: '多', maxLeverage: 10, availMargin: 80000 });
  assert.equal(sz.valid, true);
  assert.equal(sz.maxLossU, 1500);
  // 3% 止损距离，1500U 风险 -> 名义 50,000U -> 1x 杠杆即可，保证金 50,000U
  assert.equal(sz.suggestedLev, 1);
  assert.equal(sz.suggestedMargin, 50000);
  const actualRisk = Core.riskAt(100, 97, '多', sz.suggestedMargin, sz.suggestedLev);
  assert.ok(Math.abs(actualRisk + 1500) < 1);
});

test('resolveCompactLayout defaults to single-chart on mobile, supports multi-chart toggle & landscape side-by-side, preserves desktop', () => {
  const syms3 = ['BTC', 'ETH', 'SOL'];
  const syms2 = ['BTC', 'ETH'];

  // 1) 手机竖屏 390×844：默认单图聚焦当前品种
  const mobSingle = Core.resolveCompactLayout({ width: 390, height: 844, symbols: syms3, focusSym: 'ETH', mobileMulti: false });
  assert.equal(mobSingle.isCompact, true);
  assert.equal(mobSingle.isLandscape, false);
  assert.equal(mobSingle.singlePane, true);
  assert.equal(mobSingle.gridClass, 'cd-grid-1');
  assert.deepEqual(mobSingle.visibleSymbols, ['ETH']);
  assert.equal(mobSingle.scrollable, false);

  // 2) 手机竖屏 390×844 开启多图：3 品种可滚动堆叠；2 品种上下平分
  const mobMulti3 = Core.resolveCompactLayout({ width: 390, height: 844, symbols: syms3, focusSym: 'BTC', mobileMulti: true });
  assert.equal(mobMulti3.singlePane, false);
  assert.equal(mobMulti3.gridClass, 'cd-grid-mob-stack');
  assert.deepEqual(mobMulti3.visibleSymbols, syms3);
  assert.equal(mobMulti3.scrollable, true);

  const mobMulti2 = Core.resolveCompactLayout({ width: 390, height: 844, symbols: syms2, focusSym: 'BTC', mobileMulti: true });
  assert.equal(mobMulti2.singlePane, false);
  assert.equal(mobMulti2.gridClass, 'cd-grid-2-row');
  assert.deepEqual(mobMulti2.visibleSymbols, syms2);
  assert.equal(mobMulti2.scrollable, false);

  // 3) 手机横屏 844×390：默认单图；开启多图后左右并排，不纵向挤扁
  const landSingle = Core.resolveCompactLayout({ width: 844, height: 390, symbols: syms3, focusSym: 'SOL', mobileMulti: false });
  assert.equal(landSingle.isCompact, true);
  assert.equal(landSingle.isLandscape, true);
  assert.equal(landSingle.singlePane, true);
  assert.deepEqual(landSingle.visibleSymbols, ['SOL']);

  const landMulti3 = Core.resolveCompactLayout({ width: 844, height: 390, symbols: syms3, focusSym: 'BTC', mobileMulti: true });
  assert.equal(landMulti3.isCompact, true);
  assert.equal(landMulti3.isLandscape, true);
  assert.equal(landMulti3.singlePane, false);
  assert.equal(landMulti3.gridClass, 'cd-grid-3-col');
  assert.deepEqual(landMulti3.visibleSymbols, syms3);
  assert.equal(landMulti3.scrollable, false);

  // 4) 平板 820×1180：非紧凑模式，3 品种保持可滚动堆叠
  const tablet = Core.resolveCompactLayout({ width: 820, height: 1180, symbols: syms3, focusSym: 'BTC', layout3: 'col' });
  assert.equal(tablet.isCompact, false);
  assert.equal(tablet.isTablet, true);
  assert.equal(tablet.scrollable, true);

  // 5) 桌面 1280×800：完全保留桌面排布与 zoomSym
  const desk = Core.resolveCompactLayout({ width: 1280, height: 800, symbols: syms3, focusSym: 'BTC', layout3: 'focus' });
  assert.equal(desk.isCompact, false);
  assert.equal(desk.singlePane, false);
  assert.equal(desk.gridClass, 'cd-grid-3-focus');
  assert.deepEqual(desk.visibleSymbols, syms3);

  const deskZoom = Core.resolveCompactLayout({ width: 1280, height: 800, symbols: syms3, focusSym: 'BTC', zoomSym: 'SOL' });
  assert.equal(deskZoom.singlePane, true);
  assert.equal(deskZoom.gridClass, 'cd-grid-zoom');
  assert.deepEqual(deskZoom.visibleSymbols, ['SOL']);
});

test('resolveDualPair, nextMobileLayout, cycleMobileSymbol, swapDualPaneSymbol & dual compact layout', () => {
  const syms3 = ['BTC', 'ETH', 'SOL'];
  const syms2 = ['BTC', 'ETH'];

  // 1) resolveDualPair: 默认非 BTC 配 BTC、聚焦 BTC 配 ETH，且严格保持 symbols 稳定顺序
  const pBtc = Core.resolveDualPair(syms3, 'BTC', null);
  assert.deepEqual(pBtc.pair, ['BTC', 'ETH']);
  assert.equal(pBtc.compareSym, 'ETH');

  const pSol = Core.resolveDualPair(syms3, 'SOL', null);
  assert.deepEqual(pSol.pair, ['BTC', 'SOL']);
  assert.equal(pSol.compareSym, 'BTC');

  const pEthSol = Core.resolveDualPair(syms3, 'SOL', 'ETH');
  assert.deepEqual(pEthSol.pair, ['ETH', 'SOL']);
  assert.equal(pEthSol.focusSym, 'SOL');
  assert.equal(pEthSol.compareSym, 'ETH');

  // 无效或等于 focus 的 compareSym 自动兜底
  const pBadCmp = Core.resolveDualPair(syms3, 'ETH', 'ETH');
  assert.deepEqual(pBadCmp.pair, ['BTC', 'ETH']);
  assert.equal(pBadCmp.compareSym, 'BTC');

  // 2) nextMobileLayout: 1/2/3 品种循环切换
  assert.equal(Core.nextMobileLayout('single', 1), 'single');
  assert.equal(Core.nextMobileLayout('single', 2), 'dual');
  assert.equal(Core.nextMobileLayout('dual', 2), 'single');
  assert.equal(Core.nextMobileLayout('single', 3), 'dual');
  assert.equal(Core.nextMobileLayout('dual', 3), 'all');
  assert.equal(Core.nextMobileLayout('all', 3), 'single');

  // 3) cycleMobileSymbol: 单图顺滑轮切；双图保留上一焦点作对比图，连点覆盖所有两两组合
  const c1 = Core.cycleMobileSymbol(syms3, 'BTC', 'ETH', 'single');
  assert.equal(c1.focusSym, 'ETH');
  const c2 = Core.cycleMobileSymbol(syms3, 'SOL', 'BTC', 'single');
  assert.equal(c2.focusSym, 'BTC');

  const d1 = Core.cycleMobileSymbol(syms3, 'BTC', 'ETH', 'dual');
  assert.deepEqual([d1.focusSym, d1.compareSym], ['ETH', 'BTC']);
  const d2 = Core.cycleMobileSymbol(syms3, d1.focusSym, d1.compareSym, 'dual');
  assert.deepEqual([d2.focusSym, d2.compareSym], ['SOL', 'ETH']);
  const d3 = Core.cycleMobileSymbol(syms3, d2.focusSym, d2.compareSym, 'dual');
  assert.deepEqual([d3.focusSym, d3.compareSym], ['BTC', 'SOL']);

  // 4) swapDualPaneSymbol: 锁定另一张图，原地替换为隐藏的第 3 品种
  // 当前展示 BTC(focus) + ETH(compare)，点下方 ETH 的 [⇄] -> BTC(focus) + SOL(compare)
  const swBottom = Core.swapDualPaneSymbol(syms3, 'BTC', 'ETH', 'ETH');
  assert.deepEqual(swBottom.pair, ['BTC', 'SOL']);
  assert.equal(swBottom.focusSym, 'BTC');
  assert.equal(swBottom.compareSym, 'SOL');

  // 点聚焦窗格 BTC 的 [⇄] -> SOL(focus) + ETH(compare)
  const swTop = Core.swapDualPaneSymbol(syms3, 'BTC', 'ETH', 'BTC');
  assert.deepEqual(swTop.pair, ['ETH', 'SOL']);
  assert.equal(swTop.focusSym, 'SOL');
  assert.equal(swTop.compareSym, 'ETH');

  // 5) resolveCompactLayout: 竖屏 dual 返回上下 50/50 双图；横屏 dual 返回左右双图
  const portDual = Core.resolveCompactLayout({
    width: 390, height: 844, symbols: syms3, focusSym: 'BTC', compareSym: 'SOL', mobileLayout: 'dual',
  });
  assert.equal(portDual.isCompact, true);
  assert.equal(portDual.mobileLayout, 'dual');
  assert.equal(portDual.singlePane, false);
  assert.equal(portDual.gridClass, 'cd-grid-2-row');
  assert.deepEqual(portDual.visibleSymbols, ['BTC', 'SOL']);
  assert.equal(portDual.scrollable, false);

  const landDual = Core.resolveCompactLayout({
    width: 844, height: 390, symbols: syms3, focusSym: 'ETH', compareSym: 'SOL', mobileLayout: 'dual',
  });
  assert.equal(landDual.isCompact, true);
  assert.equal(landDual.isLandscape, true);
  assert.equal(landDual.mobileLayout, 'dual');
  assert.equal(landDual.gridClass, 'cd-grid-2-col');
  assert.deepEqual(landDual.visibleSymbols, ['ETH', 'SOL']);

  // 2 品种时即便请求 all 也自动归一为 dual
  const twoAll = Core.resolveCompactLayout({
    width: 390, height: 844, symbols: syms2, focusSym: 'BTC', mobileLayout: 'all',
  });
  assert.equal(twoAll.mobileLayout, 'dual');
  assert.equal(twoAll.gridClass, 'cd-grid-2-row');
  assert.deepEqual(twoAll.visibleSymbols, syms2);
});

test('14. calcCursorDist: 光标相对最新收盘价的波幅%、价差与回溯根数（含右侧空白区）', () => {
  // 上方光标 + 历史第 90 根 (总 100 根 -> 距最新 9 根)
  const up = Core.calcCursorDist(105000, 100000, 90, 100);
  assert.ok(up);
  assert.equal(up.dp, 5000);
  assert.equal(up.pct, 5);
  assert.equal(up.isUp, true);
  assert.equal(up.barsBack, 9);

  // 下方光标 + 最新 K 线右侧空白区 (barIdx = null -> barsBack = 0)
  const dnBlank = Core.calcCursorDist(97500, 100000, null, 100);
  assert.ok(dnBlank);
  assert.equal(dnBlank.dp, -2500);
  assert.equal(dnBlank.pct, -2.5);
  assert.equal(dnBlank.isUp, false);
  assert.equal(dnBlank.barsBack, 0);

  // 最新一根 K 线 (idx = 99 -> barsBack = 0)
  const onLast = Core.calcCursorDist(100000, 100000, 99, 100);
  assert.equal(onLast.barsBack, 0);
  assert.equal(onLast.isUp, true);

  // 非法基准价返回 null
  assert.equal(Core.calcCursorDist(100, 0, 1, 10), null);
  assert.equal(Core.calcCursorDist(NaN, 100, 1, 10), null);
});

test('15. alignSymbolOntoTimeline: 局中无感叠加品种的对齐、单缺口前向补齐与上线前拒绝', () => {
  const tl = Array.from({ length: 20 }, (_, i) => 1700000000 + i * 3600);
  const fullBars = tl.map((time, i) => ({
    time, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 10,
  }));

  // 1) 完整对齐
  const ok1 = Core.alignSymbolOntoTimeline(fullBars, tl);
  assert.equal(ok1.ok, true);
  assert.equal(ok1.bars.length, tl.length);
  assert.equal(ok1.matchedRatio, 1);

  // 2) 缺失单根 (19/20 = 95% >= 90%) -> 用前一根收盘价平滑补齐
  const missingOne = fullBars.filter((_, idx) => idx !== 5);
  const ok2 = Core.alignSymbolOntoTimeline(missingOne, tl);
  assert.equal(ok2.ok, true);
  assert.equal(ok2.bars.length, tl.length);
  assert.equal(ok2.bars[5].time, tl[5]);
  assert.equal(ok2.bars[5].close, fullBars[4].close);
  assert.equal(ok2.bars[5].volume, 0);

  // 3) 覆盖率不足 (仅 5 根 / 20 根 = 25% < 90%) -> 拒绝叠加，保护当前局不被破坏
  const tooSparse = fullBars.slice(15);
  const bad = Core.alignSymbolOntoTimeline(tooSparse, tl);
  assert.equal(bad.ok, false);
  assert.ok(bad.matchedRatio < 0.9);
});

function aggregateExactBars(finerBars, bucketSec) {
  const out = [];
  let cur = null;
  for (const b of finerBars) {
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

test('16. synthesizeCausalTfSeries & buildMultiTfCausalFrame: 15m/1H/4H 切换严格零未来函数与未收盘柱精准合成', () => {
  // 生成 12 天（1152 根 15m），精确聚合出 1H (288 根) 与 4H (72 根)
  const baseT = Math.floor(Date.UTC(2024, 5, 1, 0, 0, 0) / 1000);
  const btc15m = genSeries(baseT, 1152, Core.M15_SEC, 68000, 0.00015, 0.004);
  const eth15m = genSeries(baseT, 1152, Core.M15_SEC, 3800, 0.00012, 0.005);
  const btc1h = aggregateExactBars(btc15m, Core.H1_SEC);
  const eth1h = aggregateExactBars(eth15m, Core.H1_SEC);
  const btc4h = aggregateExactBars(btc15m, Core.H4_SEC);
  const eth4h = aggregateExactBars(eth15m, Core.H4_SEC);
  const dailyStart = baseT - 150 * Core.DAY_SEC;
  const dailyClean = {
    BTC: genDaily(dailyStart, 180, 62000),
    ETH: genDaily(dailyStart, 180, 3400),
  };

  // 选定 mid-4H 且 mid-1H 的模拟时钟：第 8 天 13:15 UTC（12:00 4H 柱与 13:00 1H 柱均未收盘！）
  const startEndSec = baseT + 6 * Core.DAY_SEC;
  const cursorEndSec = baseT + 8 * Core.DAY_SEC + 13 * Core.H1_SEC + Core.M15_SEC;
  const endCapSec = baseT + 10 * Core.DAY_SEC;
  const revealEndSec = baseT + 11 * Core.DAY_SEC;

  const makeDrill = (b15, b1h, b4h, dailyBySym) => ({
    symbols: ['BTC', 'ETH'],
    baseTf: '1H',
    baseTfSec: Core.H1_SEC,
    tf: '1H',
    tfSec: Core.H1_SEC,
    startEndSec,
    endCapSec,
    revealEndSec,
    t0CloseBySym: { BTC: b1h.BTC[143].close, ETH: b1h.ETH[143].close },
    tfStore: {
      '15m': { tf: '15m', tfSec: Core.M15_SEC, barsBySym: b15 },
      '1H':  { tf: '1H',  tfSec: Core.H1_SEC,  barsBySym: b1h },
      '4H':  { tf: '4H',  tfSec: Core.H4_SEC,  barsBySym: b4h },
    },
    dailyBySym,
    lookback: 40,
    forward: 96,
    tail: 24,
    warmup: 60,
  });

  const cleanDrill = makeDrill(
    { BTC: btc15m, ETH: eth15m },
    { BTC: btc1h, ETH: eth1h },
    { BTC: btc4h, ETH: eth4h },
    dailyClean,
  );

  // 暴力篡改所有 >= cursorEndSec 的未来 K 线（包括包含未收盘尾段的 13:00 1H 与 12:00 4H 原始完整柱与当日 1D 柱）
  const poisonAfter = (arr, stepSec) => arr.map(b => (
    b.time + stepSec > cursorEndSec
      ? { ...b, open: 123456, high: 999999, low: 1, close: 777777, volume: 9e9 }
      : { ...b }
  ));
  const curDayOpen = Math.floor((cursorEndSec - 1) / Core.DAY_SEC) * Core.DAY_SEC;
  const dailyPoison = {
    BTC: dailyClean.BTC.map(b => b.time >= curDayOpen ? { ...b, high: 999999, low: 1, close: 888888 } : { ...b }),
    ETH: dailyClean.ETH.map(b => b.time >= curDayOpen ? { ...b, high: 999999, low: 1, close: 888888 } : { ...b }),
  };
  const poisonDrill = makeDrill(
    { BTC: poisonAfter(btc15m, Core.M15_SEC), ETH: poisonAfter(eth15m, Core.M15_SEC) },
    { BTC: poisonAfter(btc1h, Core.H1_SEC),   ETH: poisonAfter(eth1h, Core.H1_SEC) },
    { BTC: poisonAfter(btc4h, Core.H4_SEC),   ETH: poisonAfter(eth4h, Core.H4_SEC) },
    dailyPoison,
  );

  // 验证三个查看周期在暴力篡改未来数据后均比特级完全一致
  const frames = {};
  for (const viewTf of ['15m', '1H', '4H']) {
    const fClean = Core.buildMultiTfCausalFrame(cleanDrill, cursorEndSec, { viewTf, includeMacd: true });
    const fPoison = Core.buildMultiTfCausalFrame(poisonDrill, cursorEndSec, { viewTf, includeMacd: true });
    assert.deepEqual(fClean, fPoison, `viewTf=${viewTf} must have ZERO lookahead`);
    frames[viewTf] = fClean;
  }

  // 三周期当前最新价必须严格一致
  assert.equal(frames['15m'].perSym.BTC.curBar.close, frames['1H'].perSym.BTC.curBar.close);
  assert.equal(frames['15m'].perSym.BTC.curBar.close, frames['4H'].perSym.BTC.curBar.close);
  assert.equal(frames['15m'].perSym.ETH.curBar.close, frames['4H'].perSym.ETH.curBar.close);

  // forming 标记校验：15m 对齐收盘(false)，1H 与 4H 处于未收盘桶中(true)
  assert.equal(frames['15m'].perSym.BTC.curBar.forming, false);
  assert.equal(frames['1H'].perSym.BTC.curBar.forming, true);
  assert.equal(frames['4H'].perSym.BTC.curBar.forming, true);
  assert.equal(frames['4H'].isForming, true);

  // 核对 4H 未收盘合成柱的 OHLCV 严格等于 [12:00, 13:15) 的 5 根 15m 柱聚合值
  const bucket4hOpen = baseT + 8 * Core.DAY_SEC + 12 * Core.H1_SEC;
  const sub5 = btc15m.filter(b => b.time >= bucket4hOpen && b.time + Core.M15_SEC <= cursorEndSec);
  assert.equal(sub5.length, 5);
  const f4 = frames['4H'].perSym.BTC.curBar;
  assert.equal(f4.time, bucket4hOpen);
  assert.equal(f4.open, sub5[0].open);
  assert.equal(f4.high, Math.max(...sub5.map(b => b.high)));
  assert.equal(f4.low, Math.min(...sub5.map(b => b.low)));
  assert.equal(f4.close, sub5[sub5.length - 1].close);
  assert.equal(f4.volume, sub5.reduce((s, b) => s + b.volume, 0));

  // 1D 日内因果背景跨 15m / 1H / 4H 完全一致
  assert.deepEqual(frames['15m'].perSym.BTC.dailyCtx, frames['1H'].perSym.BTC.dailyCtx);
  assert.deepEqual(frames['15m'].perSym.BTC.dailyCtx, frames['4H'].perSym.BTC.dailyCtx);
});

test('17. computeNextStepClock: 推进步长跟随查看周期、半截大周期补齐收盘与盲测终点封顶', () => {
  const day = Math.floor(Date.UTC(2024, 6, 1, 0, 0, 0) / 1000);
  const t1200 = day + 12 * Core.H1_SEC;
  const t1315 = day + 13 * Core.H1_SEC + Core.M15_SEC;
  const t1400 = day + 14 * Core.H1_SEC;
  const t1500 = day + 15 * Core.H1_SEC;
  const t1600 = day + 16 * Core.H1_SEC;
  const t2000 = day + 20 * Core.H1_SEC;

  // 对齐边界正常按当前查看周期推进
  assert.equal(Core.computeNextStepClock(t1200, Core.M15_SEC), t1200 + Core.M15_SEC);
  assert.equal(Core.computeNextStepClock(t1200, Core.H1_SEC), day + 13 * Core.H1_SEC);
  assert.equal(Core.computeNextStepClock(t1200, Core.H4_SEC), t1600);

  // 未收盘半截柱（13:15）切到 4H 点下一根 -> 先补齐当前 4H 柱至 16:00，再点一次推到 20:00
  assert.equal(Core.computeNextStepClock(t1315, Core.H4_SEC), t1600);
  assert.equal(Core.computeNextStepClock(t1600, Core.H4_SEC), t2000);

  // 未收盘半截柱（13:15）切到 1H 点下一根 -> 先补齐当前 1H 柱至 14:00
  assert.equal(Core.computeNextStepClock(t1315, Core.H1_SEC), t1400);

  // 盲测终点（15:00）封顶，不跨过 endCapSec
  assert.equal(Core.computeNextStepClock(t1200, Core.H4_SEC, t1500), t1500);
  assert.equal(Core.computeNextStepClock(t1500, Core.H4_SEC, t1500), t1500);
});

test('18. collectStepSliceBars + Portfolio: 13:15 开多后切 4H 步进严防 12:15 历史低点触发幽灵止损', () => {
  const day = Math.floor(Date.UTC(2024, 7, 1, 0, 0, 0) / 1000);
  const t1200 = day + 12 * Core.H1_SEC;
  const t1315 = day + 13 * Core.H1_SEC + Core.M15_SEC;
  const t1600 = day + 16 * Core.H1_SEC;

  // 构造 12:00 ~ 16:00 的 16 根 15m 柱：
  // - 12:15 (idx=1) 暴跌插针到 58000（发生在开仓前！）
  // - 13:00 (idx=4, 收盘时刻 13:15) 收在 60000
  // - 13:15 ~ 16:00 (idx=5..15) 全程维持在 >= 59600 并最终拉升到 61200
  const bars15m = [];
  for (let i = 0; i < 16; i++) {
    const time = t1200 + i * Core.M15_SEC;
    if (i === 1) {
      bars15m.push({ time, open: 59800, high: 59900, low: 58000, close: 59500, volume: 500 });
    } else if (i === 4) {
      bars15m.push({ time, open: 59900, high: 60100, low: 59850, close: 60000, volume: 300 });
    } else if (i > 4) {
      const c = 60000 + (i - 4) * 100 + (i === 15 ? 100 : 0);
      bars15m.push({ time, open: c - 100, high: c + 80, low: Math.max(59600, c - 150), close: c, volume: 200 });
    } else {
      bars15m.push({ time, open: 59800, high: 60000, low: 59600, close: 59850, volume: 200 });
    }
  }
  const bars1h = aggregateExactBars(bars15m, Core.H1_SEC);
  const bars4h = aggregateExactBars(bars15m, Core.H4_SEC);
  // 确认整根 4H 柱的 low 确实是 58000（如果直接拿整根 4H 撮合必会误打 59000 止损！）
  assert.equal(bars4h[0].low, 58000);

  const tfStore = {
    '15m': { tf: '15m', tfSec: Core.M15_SEC, barsBySym: { BTC: bars15m } },
    '1H':  { tf: '1H',  tfSec: Core.H1_SEC,  barsBySym: { BTC: bars1h } },
    '4H':  { tf: '4H',  tfSec: Core.H4_SEC,  barsBySym: { BTC: bars4h } },
  };

  // 用户在 13:15 开多 @ 60000，止损 59000
  const pf = Core.createPortfolio({ capital0: 10000 });
  const openRes = pf.openPosition({
    sym: 'BTC', tf: '15m', side: '多', price: 60000,
    t: bars15m[4].time, clockEndSec: t1315, step: 0,
    capital: 2000, leverage: 5, stop: 59000,
  });
  assert.equal(openRes.ok, true);

  // 切到 4H 点下一根：补齐 [13:15, 16:00)
  const slices = Core.collectStepSliceBars(tfStore, ['BTC'], t1315, t1600, '4H');
  assert.ok(slices.length >= 3);
  // 严格校验无任何切片早于 13:15 且无缝衔接至 16:00
  assert.equal(slices[0].barBySym.BTC.time, t1315);
  assert.equal(slices[slices.length - 1].barEndSec, t1600);

  for (const sl of slices) {
    const r = pf.onBarAdvance(sl.barBySym, 1, { clockEndSec: sl.barEndSec });
    assert.equal(r.events.length, 0, 'Must NOT trigger phantom stop from pre-entry 12:15 dip');
  }
  assert.equal(pf.positions.length, 1);
  assert.equal(pf.closedTrades.length, 0);
  const finalEq = pf.equityAt({ BTC: bars15m[15].close }).eq;
  assert.ok(finalEq > 10000);

  // 反向验证：若 14:30 确实跌破 59000，则在增量切片中精准止损并记录准确 exit_clock_end_sec
  const bars15mHit = bars15m.map((b, idx) => idx === 10 ? { ...b, low: 58900, close: 59100 } : { ...b });
  const tfStoreHit = {
    '15m': { tf: '15m', tfSec: Core.M15_SEC, barsBySym: { BTC: bars15mHit } },
    '4H':  { tf: '4H',  tfSec: Core.H4_SEC,  barsBySym: { BTC: aggregateExactBars(bars15mHit, Core.H4_SEC) } },
  };
  const pf2 = Core.createPortfolio({ capital0: 10000 });
  pf2.openPosition({
    sym: 'BTC', tf: '15m', side: '多', price: 60000,
    t: bars15mHit[4].time, clockEndSec: t1315, step: 0,
    capital: 2000, leverage: 5, stop: 59000,
  });
  const hitSlices = Core.collectStepSliceBars(tfStoreHit, ['BTC'], t1315, t1600, '4H');
  let stopEvent = null;
  for (const sl of hitSlices) {
    const r = pf2.onBarAdvance(sl.barBySym, 1, { clockEndSec: sl.barEndSec });
    if (r.events.length) { stopEvent = r.events[0]; break; }
  }
  assert.ok(stopEvent);
  assert.equal(stopEvent.kind, 'stop');
  assert.equal(stopEvent.trade.exit_clock_end_sec, bars15mHit[10].time + Core.M15_SEC);
});

test('19. mapTimestampToBarTime: 交易与标记跨 4H / 1H / 15m 精准映射（避免 4H 开仓切 15m 偏移 3h45m）', () => {
  const day = Math.floor(Date.UTC(2024, 8, 1, 0, 0, 0) / 1000);
  const bars15m = genSeries(day, 96, Core.M15_SEC, 50000);
  const bars1h = aggregateExactBars(bars15m, Core.H1_SEC);
  const bars4h = aggregateExactBars(bars15m, Core.H4_SEC);

  // 场景 A：在 4H 图上于 12:00 柱收盘时刻（clockEndSec = 16:00）开多
  const clk1600 = day + 16 * Core.H1_SEC;
  assert.equal(Core.mapTimestampToBarTime(clk1600 - 1, bars4h, Core.H4_SEC), day + 12 * Core.H1_SEC);
  assert.equal(Core.mapTimestampToBarTime(clk1600 - 1, bars1h, Core.H1_SEC), day + 15 * Core.H1_SEC);
  assert.equal(Core.mapTimestampToBarTime(clk1600 - 1, bars15m, Core.M15_SEC), day + 15 * Core.H1_SEC + 3 * Core.M15_SEC);

  // 场景 B：在 15m 图上于 13:15 收盘时刻开多 -> 映射到 15m=13:00, 1H=13:00, 4H=12:00
  const clk1315 = day + 13 * Core.H1_SEC + Core.M15_SEC;
  assert.equal(Core.mapTimestampToBarTime(clk1315 - 1, bars15m, Core.M15_SEC), day + 13 * Core.H1_SEC);
  assert.equal(Core.mapTimestampToBarTime(clk1315 - 1, bars1h, Core.H1_SEC), day + 13 * Core.H1_SEC);
  assert.equal(Core.mapTimestampToBarTime(clk1315 - 1, bars4h, Core.H4_SEC), day + 12 * Core.H1_SEC);

  // 越界时间戳返回 null
  assert.equal(Core.mapTimestampToBarTime(day - 60, bars1h, Core.H1_SEC), null);
  assert.equal(Core.mapTimestampToBarTime(day + 25 * Core.H1_SEC, bars1h, Core.H1_SEC), null);
});

test('20. buildMultiTfCausalFrame: 揭示后全周期展开赛后走势且保持基准 t0Close 恒定', () => {
  const baseT = Math.floor(Date.UTC(2024, 9, 1, 0, 0, 0) / 1000);
  const btc15m = genSeries(baseT, 960, Core.M15_SEC, 63000, 0.0002, 0.003);
  const btc1h = aggregateExactBars(btc15m, Core.H1_SEC);
  const btc4h = aggregateExactBars(btc15m, Core.H4_SEC);
  const startEndSec = baseT + 4 * Core.DAY_SEC;
  const cursorEndSec = baseT + 6 * Core.DAY_SEC;
  const endCapSec = baseT + 8 * Core.DAY_SEC;
  const revealEndSec = baseT + 9 * Core.DAY_SEC;
  const fixedT0 = btc1h[95].close;

  const drill = {
    symbols: ['BTC'],
    baseTf: '1H',
    baseTfSec: Core.H1_SEC,
    startEndSec,
    endCapSec,
    revealEndSec,
    t0CloseBySym: { BTC: fixedT0 },
    tfStore: {
      '15m': { tf: '15m', tfSec: Core.M15_SEC, barsBySym: { BTC: btc15m } },
      '1H':  { tf: '1H',  tfSec: Core.H1_SEC,  barsBySym: { BTC: btc1h } },
      '4H':  { tf: '4H',  tfSec: Core.H4_SEC,  barsBySym: { BTC: btc4h } },
    },
    lookback: 40,
    forward: 96,
    tail: 24,
    warmup: 40,
  };

  const blind4h = Core.buildMultiTfCausalFrame(drill, cursorEndSec, { viewTf: '4H', revealed: false });
  const rev4h = Core.buildMultiTfCausalFrame(drill, cursorEndSec, { viewTf: '4H', revealed: true });
  const rev15m = Core.buildMultiTfCausalFrame(drill, cursorEndSec, { viewTf: '15m', revealed: true });

  assert.equal(blind4h.perSym.BTC.curBar.time + Core.H4_SEC, cursorEndSec);
  assert.equal(rev4h.perSym.BTC.curBar.time + Core.H4_SEC, revealEndSec);
  assert.equal(rev15m.perSym.BTC.curBar.time + Core.M15_SEC, revealEndSec);
  assert.equal(rev4h.perSym.BTC.t0Close, fixedT0);
  assert.equal(rev15m.perSym.BTC.t0Close, fixedT0);
  assert.equal(rev4h.perSym.BTC.curBar.close, rev15m.perSym.BTC.curBar.close);
});

test('appendWalkSeg merges contiguous segments per TF, keeps gaps, caps length, and buildArchiveRow forwards walk & today label', () => {
  let w = {};
  w = Core.appendWalkSeg(w, '15m', 900, 1800);
  w = Core.appendWalkSeg(w, '15m', 1800, 2700); // contiguous -> merges
  w = Core.appendWalkSeg(w, '4H', 2700, 14400); // switched to 4H
  w = Core.appendWalkSeg(w, '15m', 14400, 15300); // returned to 15m -> separate segment
  w = Core.appendWalkSeg(w, 'INVALID', 100, 200); // ignored
  w = Core.appendWalkSeg(w, '15m', 5000, 5000); // zero width -> ignored

  assert.deepEqual(w['15m'], [[900, 2700], [14400, 15300]]);
  assert.deepEqual(w['4H'], [[2700, 14400]]);
  assert.equal(w.INVALID, undefined);

  // Cap at 400 segments
  let capped = {};
  for (let i = 0; i < 420; i++) {
    capped = Core.appendWalkSeg(capped, '15m', i * 3600, i * 3600 + 900);
  }
  assert.equal(capped['15m'].length, 400);

  // cloneWalk returns undefined on empty and clean copy on valid walk
  assert.equal(Core.cloneWalk({}), undefined);
  assert.equal(Core.cloneWalk({ '15m': [[100, 100]] }), undefined);
  const cloned = Core.cloneWalk(w);
  assert.deepEqual(cloned, { '15m': [[900, 2700], [14400, 15300]], '4H': [[2700, 14400]] });
  cloned['15m'][0][0] = 0;
  assert.equal(w['15m'][0][0], 900); // deep copy

  const pf = Core.createPortfolio({ capital0: 100000 });
  const row = pf.buildArchiveRow({
    symbols: ['BTC'],
    tf: '15m',
    startTs: 900,
    endTs: 14400,
    steps: 40,
    topic: 'today',
    walk: w,
  });
  assert.equal(row.drill, '加密15m·今日一局');
  assert.deepEqual(row.walk, { '15m': [[900, 2700], [14400, 15300]], '4H': [[2700, 14400]] });
});



