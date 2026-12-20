// apps/perpsim-mobile/tests/sim-core.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../js/sim-core.js');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

console.log('Running sim-core.test.mjs...');

test('initial state and configurable reset preserve settings', () => {
  const s0 = C.createInitialState({ initialCapital: 12000, fundingEnabled: true });
  assert.equal(s0.cashBalance, 12000);
  assert.equal(s0.cfg.initialCapital, 12000);

  const opened = C.openMarketPosition(s0, {
    exchange: 'hyperliquid', symbol: 'BTC', side: '多',
    fillPrice: 100000, qty: 0.1, leverage: 5, stop: 98000, ts: 1_700_000_000_000,
  });
  assert.equal(opened.ok, true);

  const reset = C.resetAccountState(opened.state, 3500);
  assert.equal(reset.cashBalance, 3500);
  assert.equal(reset.cfg.initialCapital, 3500);
  assert.equal(reset.positions.length, 0);
  assert.equal(reset.trades.length, 0);
  assert.equal(reset.fundingLedger.length, 0);
});

test('risk-based sizing includes round-trip fee+slippage and flags liqBeforeStop / cappedByCash', () => {
  const plan = C.calcRiskSizedOrder({
    equity: 5000, cashAvailable: 5000, side: '多',
    entryPrice: 100, stopPrice: 98, leverage: 5, feeSlipRate: 0.0007,
    riskMode: 'pct', riskValue: 1,
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.cappedByCash, false);
  assert.equal(plan.liqBeforeStop, false);
  assert.ok(Math.abs(plan.estLossAtStop - 50) < 0.05);

  const risky = C.calcRiskSizedOrder({
    equity: 5000, cashAvailable: 5000, side: '多',
    entryPrice: 100, stopPrice: 95, leverage: 50, feeSlipRate: 0.0007,
    riskMode: 'usd', riskValue: 100,
  });
  assert.equal(risky.liqBeforeStop, true);

  const capped = C.calcRiskSizedOrder({
    equity: 5000, cashAvailable: 100, side: '多',
    entryPrice: 100, stopPrice: 99, leverage: 2, feeSlipRate: 0.0007,
    riskMode: 'usd', riskValue: 200,
  });
  assert.equal(capped.cappedByCash, true);
  assert.ok(capped.margin + capped.openFee <= 100.01);
});

test('account conservation holds across open -> float add -> partial close -> full close', () => {
  let s = C.createInitialState({ initialCapital: 5000, useGlobalFeeSlip: true, globalFeeSlipBps: 10 });
  const t0 = 1_700_000_000_000;

  let r = C.openMarketPosition(s, {
    exchange: 'okx', symbol: 'ETH-USDT-SWAP', side: '多',
    fillPrice: 2000, qty: 10, leverage: 5, stop: 1900, ts: t0,
    tags: { market: ['MA120向上'], entry: ['回踩均线'] },
  });
  assert.equal(r.ok, true);
  s = r.state;

  const bd = C.addBudgetForPosition(s.positions[0], 2200);
  assert.equal(bd.avail, 2000);

  r = C.addToPosition(s, s.positions[0].id, {
    fillPrice: 2200, addMargin: 500, useFloatProfit: true, ts: t0 + 60_000,
  });
  assert.equal(r.ok, true);
  s = r.state;

  const pid = s.positions[0].id;
  r = C.closePosition(s, pid, { fillPrice: 2300, ratio: 0.5, reason: '保护利润', ts: t0 + 120_000 });
  s = r.state;
  r = C.closePosition(s, pid, { fillPrice: 2150, ratio: 1, reason: '趋势走弱', ts: t0 + 180_000 });
  s = r.state;

  const sumNet = s.trades.reduce((acc, tr) => acc + tr.netPnl, 0);
  assert.ok(Math.abs((5000 + sumNet) - s.cashBalance) < 0.05);
});

test('[P2-3] fee-covering breakeven yields exact 0 net PnL even at 2% fee and handles 1e-8 micro prices without false protection', () => {
  // 2% 单边费率 = 200 bps (normalizeCfg clamp 上限 200 bps => 2%)
  let s = C.createInitialState({ initialCapital: 50000, beCoverFees: true, useGlobalFeeSlip: true, globalFeeSlipBps: 200 });
  const op = C.openMarketPosition(s, {
    exchange: 'hyperliquid', symbol: 'BTC', side: '多',
    fillPrice: 100, qty: 1000, leverage: 5, stop: 90, ts: 1_700_000_000_000,
  }); // 名义 100,000U，开仓费 2,000U
  s = op.state;
  const pos = s.positions[0];

  const st = C.posBeState(pos, 115, s.cfg);
  assert.equal(st.canBe, true);
  assert.equal(st.ready, true); // +1.5R
  // 精确解算 P = (100 + 2) / (1 - 0.02) = 104.08163...
  assert.ok(Math.abs(st.bePrice - 104.0816) < 0.01, `expected ~104.0816, got ${st.bePrice}`);

  // 在算出的保本价平仓，净盈亏（扣完往返手续费）必须逼近 0.00U（不能像近似公式一样亏 80U）
  const cl = C.closePosition(s, pos.id, { fillPrice: st.bePrice, ratio: 1, reason: '保本/锁利止损', ts: 1_700_000_060_000 });
  assert.ok(Math.abs(cl.trade.netPnl) < 0.1, `expected ~0 netPnl at BE, got ${cl.trade.netPnl}`);

  // 1e-8 微价币种，止损设在 5% 以下 (9.5e-9) 绝不可因固定 1e-9 容差误判为已保本
  let sMicro = C.createInitialState({ initialCapital: 5000, beCoverFees: false });
  const opM = C.openMarketPosition(sMicro, {
    exchange: 'okx', symbol: 'MICRO-USDT-SWAP', side: '多',
    fillPrice: 1e-8, qty: 1e11, leverage: 5, stop: 9.5e-9, ts: 1_700_000_000_000,
  });
  const stM = C.posBeState(opM.state.positions[0], 1.2e-8, opM.state.cfg);
  assert.equal(stM.protected, false, '5% below entry at 1e-8 must NOT be labeled protected');
  assert.equal(stM.costProtected, false);
  assert.equal(stM.canBe, true);
});

test('[P1-2 & P1-6] live tick does NOT advance historical coverage cursor and trade-only tick does NOT liquidate without markPx', () => {
  const t0 = 1_700_000_000_000;
  let s = C.createInitialState({ initialCapital: 5000 });
  const op = C.openMarketPosition(s, {
    exchange: 'hyperliquid', symbol: 'SOL', side: '多',
    fillPrice: 100, qty: 20, leverage: 10, stop: 95, ts: t0,
  });
  s = op.state;
  const pid = s.positions[0].id;

  // 1) 重连瞬间收到一条安全价 100 的实时 tick（时间戳 t0 + 180s），绝不能覆盖 reconciledThroughTs
  const liveSafe = C.evaluateLiveTick(s, pid, { lastPx: 100, ts: t0 + 180_000 });
  assert.equal(liveSafe.triggered, null);
  assert.equal(liveSafe.state.positions[0].reconciledThroughTs, t0);

  // 随后历史补算返回 t0 + 60s 低至 94 的封盘 K 线 => 依然必须正确触发止损！
  const rec = C.reconcilePositionOnBars(
    liveSafe.state, pid,
    [{ timeMs: t0 + 60_000, open: 99, high: 100, low: 94, close: 99.5 }],
    [], liveSafe.state.cfg,
    { barStepMs: 60_000, nowMs: t0 + 180_000 }
  );
  assert.ok(rec.closedTrade, 'stop at 95 must still trigger after safe reconnect tick');
  assert.equal(rec.closedTrade.exitReason, '离屏触发止损');

  // 2) 纯成交价插针至 50（无 markPx）不应触发强平；给出 markPx <= liqPrice 才强平
  const noStop = C.openMarketPosition(C.createInitialState({ initialCapital: 1000 }), {
    exchange: 'okx', symbol: 'SOL-USDT-SWAP', side: '多',
    fillPrice: 100, qty: 50, leverage: 10, ts: t0,
  });
  const tradeOnlySpike = C.evaluateLiveTick(noStop.state, noStop.state.positions[0].id, { lastPx: 50, ts: t0 + 5000 });
  assert.equal(tradeOnlySpike.triggered, null, 'trade-only tick without markPx must not liquidate');
  const markDrop = C.evaluateLiveTick(noStop.state, noStop.state.positions[0].id, { lastPx: 89, markPx: 89, ts: t0 + 6000 });
  assert.equal(markDrop.triggered?.kind, 'liq', 'explicit markPx <= liqPrice must liquidate');
});

test('[P1-3, P1-4, P1-5, P1-6] replay respects gap-open order, forming candle boundary, entry partial bar, markBars, and gap detection', () => {
  const t0 = 1_700_000_000_000;
  // 1) [P1-5] 跳空低开至 94（低于止损 95、高于强平 ~80）后柱内下探至 75：必须按已知开盘时序在 94 止损，而非强平，且不收下一边界资金费！
  let s = C.createInitialState({ initialCapital: 5000, fundingEnabled: true });
  const op = C.openMarketPosition(s, {
    exchange: 'okx', symbol: 'SOL-USDT-SWAP', side: '多',
    fillPrice: 100, qty: 20, leverage: 5, stop: 95, ts: t0,
  });
  s = op.state;
  const pid = s.positions[0].id;
  const barStart = t0 + 60_000;
  const recGap = C.reconcilePositionOnBars(
    s, pid,
    [
      { timeMs: t0, open: 100, high: 101, low: 99, close: 100 },
      { timeMs: barStart, open: 94, high: 95, low: 75, close: 76 },
    ],
    [{ timeMs: barStart + 60_000, rate: 0.005 }], // 下一根开盘时的资金费
    s.cfg,
    { barStepMs: 60_000, nowMs: barStart + 120_000 }
  );
  assert.equal(recGap.closedTrade?.exitReason, '离屏触发止损');
  assert.equal(recGap.closedTrade?.exitPrice, 94);
  assert.equal(recGap.closedTrade?.closedAt, barStart);
  assert.equal(recGap.fundingCount, 0, 'gap-open exit at bar.startMs must NOT be charged funding at bar.endMs');

  // 2) [P1-3] 未封盘形成中 K 线绝不推进 reconciledThroughTs 到未来 bar.endMs
  const formingStart = t0 + 60_000;
  const recForming = C.reconcilePositionOnBars(
    s, pid,
    [
      { timeMs: t0, open: 100, high: 101, low: 99, close: 100 },
      { timeMs: formingStart, open: 100, high: 101, low: 99, close: 100.5 },
    ],
    [], s.cfg,
    { barStepMs: 60_000, nowMs: formingStart + 20_000 } // 只过了 20 秒，仍在形成中
  );
  assert.equal(recForming.closedTrade, null);
  assert.equal(recForming.state.positions[0].reconciledThroughTs, t0 + 60_000, 'forming bar must NOT advance cursor to bar.endMs');

  // 随后该 K 线封盘且后 40 秒跌穿 94 => 下次补算必须重新检验并触发止损！
  const recFinalized = C.reconcilePositionOnBars(
    recForming.state, pid,
    [{ timeMs: formingStart, open: 100, high: 101, low: 94, close: 94.5 }],
    [], recForming.state.cfg,
    { barStepMs: 60_000, nowMs: formingStart + 65_000 }
  );
  assert.equal(recFinalized.closedTrade?.exitReason, '离屏触发止损');

  // 3) [P1-6] 传入 markBars 时，纯成交插针低至 75 但标记价最低 96 不得误强平
  const noStopOp = C.openMarketPosition(C.createInitialState({ initialCapital: 1000 }), {
    exchange: 'okx', symbol: 'SOL-USDT-SWAP', side: '多',
    fillPrice: 100, qty: 20, leverage: 5, ts: t0,
  });
  const recMark = C.reconcilePositionOnBars(
    noStopOp.state, noStopOp.state.positions[0].id,
    [{ timeMs: t0, open: 100, high: 101, low: 70, close: 98 }],
    [], noStopOp.state.cfg,
    {
      barStepMs: 60_000,
      nowMs: t0 + 120_000,
      markBars: [{ timeMs: t0, open: 100, high: 101, low: 96, close: 98 }],
    }
  );
  assert.equal(recMark.closedTrade, null, 'trade-only wick must not liquidate when markBar stays above liqPrice');

  // 4) [P1-4] 历史柱存在缺口时停止推进游标并标记 incompleteCoverage
  const recHole = C.reconcilePositionOnBars(
    s, pid,
    [
      { timeMs: t0, open: 100, high: 101, low: 99, close: 100 },
      { timeMs: t0 + 10 * 60_000, open: 100, high: 101, low: 99, close: 100 }, // 缺少中间 9 分钟
    ],
    [], s.cfg,
    { barStepMs: 60_000, nowMs: t0 + 15 * 60_000 }
  );
  assert.equal(recHole.incompleteCoverage, true);
  assert.deepEqual(recHole.gapRange, [t0 + 60_000, t0 + 10 * 60_000]);
  assert.equal(recHole.state.positions[0].reconciledThroughTs, t0 + 60_000, 'must not advance cursor past missing hole');
});

test('[P1-8] funding debit caps to actual cash+margin paid so trade netPnl strictly conserves account equity', () => {
  // 100x OKX 多单: 初始本金 107U，开仓名义 10,000U，保证金 100U，单边费 7 bps = 7U，剩余现金 0U
  const t0 = 1_700_000_000_000;
  let s = C.createInitialState({ initialCapital: 107, fundingEnabled: true, useGlobalFeeSlip: true, globalFeeSlipBps: 7 });
  const op = C.openMarketPosition(s, {
    exchange: 'okx', symbol: 'BTC-USDT-SWAP', side: '多',
    fillPrice: 10000, qty: 1, leverage: 100, ts: t0,
  });
  assert.equal(op.ok, true);
  s = op.state;
  assert.ok(Math.abs(s.cashBalance) < 1e-4);

  // 2% 极端正资金费 = 请求扣 200U，但账户只有 0U 现金 + 100U 保证金 => 实际最多扣 100U，随后强平
  const rec = C.reconcilePositionOnBars(
    s, s.positions[0].id,
    [
      { timeMs: t0, open: 10000, high: 10005, low: 9995, close: 10000 },
      { timeMs: t0 + 60_000, open: 10000, high: 10000, low: 9800, close: 9800 },
    ],
    [{ timeMs: t0 + 60_000, rate: 0.02, markPx: 10000 }],
    s.cfg,
    { barStepMs: 60_000, nowMs: t0 + 180_000 }
  );
  assert.ok(rec.closedTrade, 'position with drained margin must liquidate');
  assert.equal(rec.fundingNetU, -100, 'booked funding must equal actual 100U deducted, not -200U');
  assert.equal(rec.closedTrade.fundingPnl, -100);
  assert.equal(rec.closedTrade.netPnl, -107, 'trade netPnl (-107) must equal actual account loss (-107)');
  assert.equal(rec.state.cashBalance, 0);
  assert.equal(rec.state.fundingLedger[0].cashFlow, -100);
  assert.equal(rec.state.fundingLedger[0].unpaidShortfall, 100);
});

test('[P2-1] live close across funding boundary queues pendingFunding and reconciles delayed funding onto trade & cash', () => {
  // Hyperliquid 整点结算：在 00:55 开仓，01:02 平仓，跨越 01:00 结算点
  const hourBoundary = 1_700_006_400_000; // exact hour multiple (1700006400 % 3600 === 0)
  const openTs = hourBoundary - 5 * 60_000;
  const closeTs = hourBoundary + 2 * 60_000;
  let s = C.createInitialState({ initialCapital: 5000, fundingEnabled: true, useGlobalFeeSlip: true, globalFeeSlipBps: 0 });
  const op = C.openMarketPosition(s, {
    exchange: 'hyperliquid', symbol: 'BTC', side: '多',
    fillPrice: 10000, qty: 1, leverage: 5, ts: openTs,
  });
  const cl = C.closePosition(op.state, op.state.positions[0].id, {
    fillPrice: 10000, ratio: 1, reason: '手动平仓', ts: closeTs,
  });
  assert.equal(cl.state.pendingFunding.length, 1, 'close across funding boundary should queue pendingFunding');

  // 稍后补拉资金费历史：01:00 费率 +0.001 => 多头扣 10U
  const settled = C.reconcilePendingFundingOnEvents(
    cl.state,
    cl.state.pendingFunding[0].id,
    [{ timeMs: hourBoundary, rate: 0.001, markPx: 10000 }]
  );
  assert.equal(settled.fundingCount, 1);
  assert.equal(settled.fundingNetU, -10);
  assert.equal(settled.state.pendingFunding.length, 0);
  assert.equal(settled.state.cashBalance, 4990);
  assert.equal(settled.state.trades[0].fundingPnl, -10);
  assert.equal(settled.state.trades[0].netPnl, -10);
});

test('MA120 auto-detect, MA20/60 bias, attribution stats, CSV export, and XSS/prototype sanitizer', () => {
  const candles = Array.from({ length: 140 }, (_, i) => {
    const px = 100 + i * 1.5;
    return { time: 1_700_000_000 + i * 3600, open: px - 0.5, high: px + 1, low: px - 1, close: px, volume: 1000 };
  });
  const auto = C.autoDetectMarketTags(candles);
  assert.equal(auto.ma120dir, 'MA120向上');
  assert.equal(auto.pricepos, '价格在MA120以上');

  const bias = C.computeBiasSnapshot(candles, '1H');
  assert.ok(bias && bias.b20 > 0 && bias.b60 > 0);

  const dirty = JSON.parse(`{
    "cashBalance": 4200,
    "cfg": { "initialCapital": -500, "globalFeeSlipBps": "NaN" },
    "positions": [{ "exchange": "invalid_ex", "symbol": "BTC", "qty": 1, "avgEntry": 100, "cashMargin": 50 }],
    "trades": [
      { "exchange": "hyperliquid", "symbol": "BTC", "side": "多", "netPnl": 120, "tags": { "entry": ["__proto__", "箱体突破"] } },
      { "exchange": "okx", "symbol": "ETH-USDT-SWAP", "side": "空", "netPnl": "Infinity" }
    ]
  }`);
  const clean = C.sanitizeStateBackup(dirty);
  assert.ok(clean);
  assert.equal(clean.cashBalance, 4200);
  assert.equal(clean.cfg.initialCapital, 100);
  assert.equal(clean.positions.length, 0);
  assert.equal(clean.trades.length, 1);

  const stats = C.computePerformanceStats(clean);
  assert.equal(stats.tradeCount, 1);
  assert.equal(stats.byLogic.some(g => g.key === '__proto__'), false);
  assert.equal(stats.byLogic.some(g => g.key === '箱体突破'), true);

  const csv = C.buildTradesCsv(clean.trades);
  assert.ok(csv.startsWith('\ufeffid,exchange,symbol'));
});

test('[P1-7] openMarketPosition and updatePositionLevels validate rounded storage precision', () => {
  const s0 = C.createInitialState({ initialCapital: 10000 });
  // 100000.01 rounds to 100000 at 7 sig figs -> must be rejected at entry 100000 instead of persisting tp === entry
  const badOpen = C.openMarketPosition(s0, {
    exchange: 'hyperliquid',
    symbol: 'BTC',
    side: '多',
    fillPrice: 100000,
    qty: 0.05,
    leverage: 5,
    stop: 98000,
    tp: 100000.01,
  });
  assert.equal(badOpen.ok, false, 'rounded TP equal to entry must fail on open');

  const okOpen = C.openMarketPosition(s0, {
    exchange: 'hyperliquid',
    symbol: 'BTC',
    side: '多',
    fillPrice: 100000,
    qty: 0.05,
    leverage: 5,
    stop: 98000,
    tp: 105000,
  });
  assert.equal(okOpen.ok, true);
  const badLvl = C.updatePositionLevels(okOpen.state, okOpen.position.id, {
    stop: 98000,
    tp: 100000.01,
    curPrice: 100000,
  });
  assert.equal(badLvl.ok, false, 'rounded TP equal to curPrice must fail on updatePositionLevels');
});

test('Hyperliquid HIP-3 US stock perpetuals preserve lowercase dex prefix and clean display coin', () => {
  assert.equal(C.normalizeSymbol('hyperliquid', 'xyz:NVDA'), 'xyz:NVDA');
  assert.equal(C.normalizeSymbol('hyperliquid', 'XYZ:nvda'), 'xyz:NVDA');
  assert.equal(C.displayCoin('hyperliquid', 'xyz:NVDA'), 'NVDA');
  assert.equal(C.marketKey('hyperliquid', 'XYZ:NVDA'), 'hyperliquid:xyz:NVDA');

  const s0 = C.createInitialState({ initialCapital: 10000 });
  const res = C.openMarketPosition(s0, {
    exchange: 'hyperliquid',
    symbol: 'XYZ:NVDA',
    side: '多',
    fillPrice: 150,
    qty: 10,
    leverage: 5,
    stop: 145,
  });
  assert.equal(res.ok, true);
  assert.equal(res.position.symbol, 'xyz:NVDA', 'must store canonical lowercase dex prefix');
  assert.equal(res.position.coin, 'NVDA');

  const clean = C.sanitizeStateBackup(JSON.parse(JSON.stringify(res.state)));
  assert.equal(clean.positions[0].symbol, 'xyz:NVDA', 'backup sanitizer must preserve lowercase dex prefix');
  assert.equal(clean.positions[0].coin, 'NVDA');
});

test('Equity curve preserves initial capital anchor within 60s and updates on addToPosition & live stats drawdown', () => {
  const t0 = 1_700_000_000_000;
  const s0 = C.createInitialState({ initialCapital: 5000 }, t0);
  // Open within 5s of creation -> anchor [0] MUST stay 5000, new point pushed at [1]
  const s1 = C.openMarketPosition(s0, {
    exchange: 'hyperliquid',
    symbol: 'BTC',
    side: '多',
    fillPrice: 100000,
    qty: 0.05,
    leverage: 5,
    stop: 98000,
    ts: t0 + 5000,
  });
  assert.equal(s1.ok, true);
  assert.equal(s1.state.equityCurve.length, 2, 'must preserve initial capital anchor instead of overwriting index 0');
  assert.equal(s1.state.equityCurve[0].equity, 5000);
  assert.ok(s1.state.equityCurve[1].equity < 5000 && s1.state.equityCurve[1].equity > 4990);

  // Live unrealized gain lifts account equity above 5000 while open
  const stats = C.computePerformanceStats(s1.state, { 'hyperliquid:BTC': 104000 });
  assert.ok(stats.account.equity > 5150, `live equity should include +200U float PnL, got ${stats.account.equity}`);
});

test('Structural sharing on live ticks + exact O(1) MACD & O(log N) bias cache parity', () => {
  const t0 = 1_700_000_000_000;
  let s = C.createInitialState({ initialCapital: 10000 }, t0);
  const op = C.openMarketPosition(s, {
    exchange: 'hyperliquid', symbol: 'BTC', side: '多',
    fillPrice: 100000, qty: 0.05, leverage: 5, stop: 95000, tp: 110000, ts: t0,
  });
  s = op.state;
  const pid = op.position.id;
  const origPos = s.positions[0];

  const tick1 = C.evaluateLiveTick(s, pid, { lastPx: 101000, markPx: 101000, ts: t0 + 1000 });
  assert.equal(tick1.triggered, null);
  assert.notEqual(tick1.state, s);
  assert.equal(origPos.lastPrice, 100000, 'prevState position must remain immutable');
  assert.equal(tick1.state.positions[0].lastPrice, 101000);
  // 历史冷表必须零深拷贝、引用严格共享
  assert.equal(tick1.state.trades, s.trades, 'trades array reference must be shared on live tick');
  assert.equal(tick1.state.fundingLedger, s.fundingLedger, 'fundingLedger reference must be shared on live tick');
  assert.equal(tick1.state.equityCurve, s.equityCurve, 'equityCurve reference must be shared on live tick');

  // 相同价格与时间戳的重复 Tick 应返回原引用零分配
  const tickDup = C.evaluateLiveTick(tick1.state, pid, { lastPx: 101000, markPx: 101000, ts: t0 + 1000 });
  assert.equal(tickDup.state, tick1.state, 'no-op tick must return exact prevState reference');

  // O(1) 增量 MACD 与 O(log N) 乖离缓存必须与全量计算逐位一致
  const candles = Array.from({ length: 140 }, (_, i) => {
    const close = 100 + Math.sin(i / 7) * 18 + i * 0.4;
    return { time: 1_700_000_000 + i * 3600, open: close - 0.5, high: close + 1, low: close - 1, close, volume: 100 };
  });
  const closes = candles.map(c => c.close);
  const fullMacd = C.computeMacdWithState(closes);
  const stepLast = C.stepMacdPoint(fullMacd, closes[closes.length - 1]);
  assert.ok(Math.abs(stepLast.diff - fullMacd.diff[fullMacd.diff.length - 1]) < 1e-12);
  assert.ok(Math.abs(stepLast.dea - fullMacd.dea[fullMacd.dea.length - 1]) < 1e-12);
  assert.ok(Math.abs(stepLast.hist - fullMacd.hist[fullMacd.hist.length - 1]) < 1e-12);

  const biasFull = C.computeBiasSnapshot(candles, '1H');
  const biasCache = C.createBiasCache(candles, '1H');
  const biasFast = C.evalBiasFromCache(biasCache, closes[closes.length - 1]);
  assert.deepEqual(biasFast, biasFull);
});

test('3-tier stop-loss (bar / swing fractal & fallback / 1.5xATR) matches chanlun-web QuickCore', () => {
  // 1) Insufficient bars (<15): atr14 returns null, bar & swing fallback still work
  const shortBars = [
    { time: 1, open: 100, high: 102, low: 98, close: 101 },
    { time: 2, open: 101, high: 103, low: 99, close: 102 },
  ];
  assert.equal(C.atr14(shortBars), null);
  const shortLong = C.calcStopTiers(shortBars, '多', 102);
  assert.equal(shortLong.bar, 99);
  assert.equal(shortLong.swing, 98);
  assert.equal(shortLong.atr, null);

  // 2) Confirmed 5-bar fractal swing low (long) & high (short) + exact 1.5xATR14
  const bars = [];
  for (let i = 0; i < 30; i++) {
    const base = 1000 + i * 2;
    bars.push({
      time: 1_700_000_000 + i * 3600,
      open: base,
      high: base + 10,
      low: base - 10,
      close: base + 4,
    });
  }
  // Place a crisp confirmed 5-bar fractal low at index 24 (neighbors 22,23,25,26 all higher low)
  bars[22].low = 1038;
  bars[23].low = 1035;
  bars[24].low = 1012;
  bars[25].low = 1036;
  bars[26].low = 1040;
  // Place a crisp confirmed 5-bar fractal high at index 23 (neighbors 21,22,24,25 all lower high)
  bars[21].high = 1068;
  bars[22].high = 1072;
  bars[23].high = 1096;
  bars[24].high = 1071;
  bars[25].high = 1069;
  // Last bar (index 29)
  bars[29] = { time: 1_700_000_000 + 29 * 3600, open: 1055, high: 1082, low: 1044, close: 1060 };

  const longTiers = C.calcStopTiers(bars, '多', 1060);
  const shortTiers = C.calcStopTiers(bars, '空', 1060);
  const a14 = C.atr14(bars);
  assert.ok(a14 > 0);
  assert.equal(longTiers.bar, 1044, 'long bar tier must be current bar low');
  assert.equal(longTiers.swing, 1012, 'long swing tier must find confirmed 5-bar fractal low');
  assert.equal(longTiers.atr, C.roundSig(1060 - 1.5 * a14, 7), 'long ATR tier must be entry - 1.5*ATR14');

  assert.equal(shortTiers.bar, 1082, 'short bar tier must be current bar high');
  assert.equal(shortTiers.swing, 1096, 'short swing tier must find confirmed 5-bar fractal high');
  assert.equal(shortTiers.atr, C.roundSig(1060 + 1.5 * a14, 7), 'short ATR tier must be entry + 1.5*ATR14');

  // 3) Invalid unfavorable-side guard: if entry <= bar.low on long, bar tier must be null
  const invalidBarLong = C.calcStopTiers(bars, '多', 1044);
  assert.equal(invalidBarLong.bar, null, 'stop === entry must return null');
  assert.equal(invalidBarLong.swing, 1012);

  // 4) Exact parity with chanlun-web 06-quick-core.js on tuple bars
  const QuickCore = require('../../chanlun-web/js/06-quick-core.js');
  const tuples = bars.map(b => [b.time, b.open, b.high, b.low, b.close, 100]);
  for (const side of ['多', '空']) {
    const qc = QuickCore.stops(tuples, side, 1060);
    const sc = C.calcStopTiers(bars, side, 1060);
    for (const k of ['bar', 'swing', 'atr']) {
      const expected = qc[k] != null ? C.roundSig(qc[k], 7) : null;
      assert.equal(sc[k], expected, `SimCore.${k} must match QuickCore.${k} for side=${side}`);
    }
  }
});

test('exitTags, autoPostTag config, updateTradeReview, suggestExitTags, byExitTag stats, CSV & backup sanitization', () => {
  // 1) autoPostTag defaults false and normalizes boolean
  assert.equal(C.normalizeCfg({}).autoPostTag, false);
  assert.equal(C.normalizeCfg({ autoPostTag: true }).autoPostTag, true);
  assert.equal(C.normalizeCfg({ autoPostTag: 0 }).autoPostTag, false);

  // 2) closePosition initializes exitTags: [] & reviewNote: ''
  let st = C.createInitialState({ initialCapital: 10000, useGlobalFeeSlip: true, globalFeeSlipBps: 5, fundingEnabled: false });
  const o1 = C.openMarketPosition(st, {
    exchange: 'hyperliquid', symbol: 'BTC', coin: 'BTC', tf: '1H', side: '多',
    fillPrice: 100000, qty: 0.05, leverage: 5, stop: 98000,
    tags: { market: ['MA120向上'], entry: ['箱体突破'] }, ts: 1_700_000_000_000,
  });
  assert.equal(o1.ok, true);
  st = o1.state;
  const c1 = C.closePosition(st, st.positions[0].id, { ratio: 1, fillPrice: 104500, reason: '手动全平', ts: 1_700_003_600_000 });
  assert.equal(c1.ok, true);
  st = c1.state;
  assert.deepEqual(c1.trade.exitTags, []);
  assert.equal(c1.trade.reviewNote, '');

  // 3) updateTradeReview updates exitTags (deduped, sanitized, max 16) & reviewNote immutably
  const beforeTrades = st.trades;
  const revRes = C.updateTradeReview(st, c1.trade.id, {
    exitTags: ['  严格执行 ', '典型好机会', '严格执行', '', '  ', '__proto__'],
    reviewNote: '  顺势拿满2R  ',
  });
  assert.equal(revRes.ok, true);
  const stReviewed = revRes.state;
  assert.notEqual(stReviewed, st);
  assert.deepEqual(beforeTrades[0].exitTags, [], 'original state trade must not be mutated');
  assert.deepEqual(stReviewed.trades[0].exitTags, ['严格执行', '典型好机会'], 'sanitizeExitTags must trim, dedupe, and strip __proto__');
  assert.equal(stReviewed.trades[0].reviewNote, '顺势拿满2R');

  // 4) computePerformanceStats aggregates byExitTag and drops FORBIDDEN_KEYS safely
  const stats = C.computePerformanceStats(stReviewed);
  assert.ok(Array.isArray(stats.byExitTag));
  const execRow = stats.byExitTag.find(r => r.key === '严格执行');
  assert.ok(execRow && execRow.count === 1 && execRow.netPnl > 0);
  const rawStats = C.computePerformanceStats({
    ...stReviewed,
    trades: [{ ...stReviewed.trades[0], exitTags: ['__proto__', 'constructor', '严格执行'] }],
  });
  assert.equal(rawStats.byExitTag.some(r => r.key === '__proto__' || r.key === 'constructor'), false, 'byExitTag must drop prototype-pollution keys');
  assert.equal(rawStats.byExitTag.some(r => r.key === '严格执行' && r.count === 1), true);

  // 5) buildTradesCsv includes exitTags (joined by |) and reviewNote
  const csv = C.buildTradesCsv(stReviewed.trades);
  const lines = csv.trim().split('\n');
  assert.ok(lines[0].includes('exitTags') && lines[0].includes('reviewNote'));
  assert.ok(lines[1].includes('严格执行|典型好机会') && lines[1].includes('顺势拿满2R'));

  // 6) sanitizeStateBackup preserves & sanitizes exitTags, reviewNote, and autoPostTag
  const backup = C.sanitizeStateBackup({
    ...stReviewed,
    cfg: { ...stReviewed.cfg, autoPostTag: true },
    trades: [{
      ...stReviewed.trades[0],
      exitTags: Array.from({ length: 20 }, (_, i) => `标签${i + 1}`),
      reviewNote: 'x'.repeat(400),
    }],
  });
  assert.equal(backup.cfg.autoPostTag, true);
  assert.equal(backup.trades[0].exitTags.length, 16, 'exitTags must be capped at 16');
  assert.equal(backup.trades[0].reviewNote.length, 300, 'reviewNote must be capped at 300 chars');

  // 7) suggestExitTags heuristic coverage
  const beTags = C.suggestExitTags({ exitReason: '保本止损', rMult: 0.02, maxR: 1.8, netPnl: 1 });
  assert.ok(beTags.includes('推保本被打') && beTags.includes('利润回吐') && !beTags.includes('浮盈转亏'));
  assert.ok(C.suggestExitTags({ exitReason: '手动全平', rMult: 0.4, maxR: 2.5, netPnl: 40 }).includes('大幅回吐'));
  assert.ok(C.suggestExitTags({ exitReason: '触发止损', rMult: -0.9, maxR: 1.6, netPnl: -90 }).includes('浮盈转亏'));
  const bigWin = C.suggestExitTags({ exitReason: '触发止盈', rMult: 2.5, maxR: 2.6, netPnl: 250, adds: 1 });
  assert.ok(bigWin.includes('严格执行') && bigWin.includes('加仓成功') && bigWin.includes('典型好机会'));
  assert.ok(C.suggestExitTags({ exitReason: '手动全平', rMult: -1.6, maxR: 0.1, netPnl: -160, adds: 1 }).includes('加仓拖累'));
  assert.ok(C.suggestExitTags({ exitReason: '强平', rMult: -3.0, maxR: 0, netPnl: -300 }).includes('扛单'));
});

test('PerpChart.computeStopFocusBounds frames entry & stops with +-30% outlier guard', () => {
  const PerpChart = require('../js/chart.js');
  assert.equal(PerpChart.computeStopFocusBounds(0, 98000, []), null);
  assert.equal(PerpChart.computeStopFocusBounds(100000, null, []), null);
  // Outlier stop > 30% away (e.g., 250000 vs 100000) must be ignored so chart never squashes
  assert.equal(PerpChart.computeStopFocusBounds(100000, 250000, [40000]), null);
  const b = PerpChart.computeStopFocusBounds(100000, 98000, [99200, 96500, 250000]);
  assert.ok(b && b.minValue < 96500 && b.maxValue > 100000 && b.maxValue < 105000, `unexpected bounds: ${JSON.stringify(b)}`);
  // Very tight stop enforces minimum visual span padding
  const tight = PerpChart.computeStopFocusBounds(100000, 99990, []);
  assert.ok(tight && tight.maxValue - tight.minValue >= 400);
});

console.log(`All ${passed} sim-core tests passed.`);

