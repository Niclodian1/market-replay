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

