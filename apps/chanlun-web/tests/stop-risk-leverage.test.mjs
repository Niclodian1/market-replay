import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MS = require('../js/00-market-shared.js');
const CryptoCore = require('../js/31-crypto-drill-core.js');

test('STOP_RISK_PRESETS & fmtLev: 契约 F1 预设与任意正数杠杆格式化', () => {
  assert.deepEqual([...MS.STOP_RISK_PRESETS], [2, 5, 10, 20, 25]);
  assert.equal(MS.STOP_RISK_STORAGE_KEY, 'chanlun.qo.riskPct.v1');
  assert.equal(MS.fmtLev(200), '200x');
  assert.equal(MS.fmtLev(18.4), '18.4x');
  assert.equal(MS.fmtLev(18.40), '18.4x');
  assert.equal(MS.fmtLev(1.25), '1.25x');
  assert.equal(MS.fmtLev(350.00), '350x');
  assert.equal(MS.fmtLev(1), '1x');
});

test('calcStopRiskSizing: 极窄止损 (0.1%) 无上限算出 200x / 350x 且永不先于止损爆仓', () => {
  // 净值 100,000U，可用 100,000U，目标本金 50,000U，止损占比 10% (亏 10,000U)
  // 止损距 0.1% (entry=100, stop=99.9) → 名义 10,000,000U → 杠杆 = 10,000,000 / 50,000 = 200x
  const r200 = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000, targetMargin: 50000,
    riskPct: 10, entry: 100, stop: 99.9, side: '多',
  });
  assert.equal(r200.valid, true);
  assert.equal(r200.leverage, 200);
  assert.equal(r200.margin, 50000);
  assert.equal(r200.actualLossU, 10000);
  assert.equal(r200.actualRiskPct, 10);
  assert.equal(r200.liqBeforeStop, false);
  assert.equal(r200.cappedByAvail, false);
  assert.equal(r200.marginLiftedForSafety, false);

  // 空单更窄损 0.05% (entry=100, stop=100.05), riskPct=17.5%, avail=100,000 → 名义 35,000,000 → 350x
  const r350 = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000,
    riskPct: 17.5, entry: 100, stop: 100.05, side: '空',
  });
  assert.equal(r350.valid, true);
  assert.equal(r350.leverage, 350);
  assert.equal(r350.margin, 100000);
  assert.equal(r350.liqBeforeStop, false);
  assert.ok(r350.stopDistPct / 100 * r350.leverage < 1, '数学保证 stopDist * lev < 1');
});

test('calcStopRiskSizing: 宽止损 (20%) 自动 1x 并收缩保证金，不白锁多余本金', () => {
  // 净值 100,000U, riskPct=10% (亏 10,000U), stopDist=20% (entry=100, stop=80)
  // 名义仓位 = 50,000U <= 100,000U → leverage=1x, margin=50,000U
  const rWide = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000,
    riskPct: 10, entry: 100, stop: 80, side: '多',
  });
  assert.equal(rWide.valid, true);
  assert.equal(rWide.leverage, 1);
  assert.equal(rWide.margin, 50000);
  assert.equal(rWide.actualLossU, 10000);
  assert.equal(rWide.actualRiskPct, 10);
  assert.equal(rWide.liqBeforeStop, false);
});

test('calcStopRiskSizing: 小目标本金自动抬升防先爆仓 & 可用余额不及目标止损时安全封顶并标记 cappedByAvail', () => {
  // 1) targetMargin=5,000 <= targetLossU=10,000 → 自动抬升至 10,500U，防先于止损爆仓
  const rLift = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000, targetMargin: 5000,
    riskPct: 10, entry: 100, stop: 95, side: '多',
  });
  assert.equal(rLift.valid, true);
  assert.equal(rLift.marginLiftedForSafety, true);
  assert.equal(rLift.margin, 10500);
  assert.equal(rLift.leverage, 19.05);
  assert.equal(rLift.liqBeforeStop, false);
  assert.ok(rLift.actualLossU < rLift.margin, '触损额必须严格小于逐仓保证金');

  // 2) 可用保证金仅 8,000U < targetLossU=10,000U → cappedByAvail=true 且仍保住不先于止损爆仓
  const rCap = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 8000,
    riskPct: 10, entry: 100, stop: 95, side: '多',
  });
  assert.equal(rCap.valid, true);
  assert.equal(rCap.cappedByAvail, true);
  assert.equal(rCap.margin, 8000);
  assert.equal(rCap.liqBeforeStop, false);
  assert.ok(rCap.actualLossU < 8000, '封顶后触损仍不先爆仓');
});

test('QO 三端开仓模板: 彻底移除手动杠杆按钮与 .qo-lev 输入框，改为止损比例 + 自动杠杆徽章 + .qo-risk-inp', () => {
  const base = {
    prefix: 'qo', side: '多', lev: 184.5, riskPct: 10,
    stopControlHtml: '<div class="seg"></div>',
    riskBtnsHtml: MS.QO.renderRiskBtns({ prefix: 'qo', riskPct: 10 }),
    entryTxt: '100', stopTxt: '99.5', stopPct: '-0.50%', displayMargin: 10000,
    riskTxt: '10kU', mobRiskTxt: '10kU', stopPxTxt: '99.5', stopPctShort: '-0.5%',
    mobSignalsHtml: '', expBtnsHtml: '', entryFieldHtml: '', entryControlHtml: '<b>100</b>',
    stopBtnsHtml: '', signalRowsHtml: '', templatesHtml: '', margin: 10000, moreOpen: true,
  };
  for (const html of [
    MS.QO.renderDesktopMinDock(base),
    MS.QO.renderDesktopFullDock(base),
    MS.QO.renderMobileDock(base),
  ]) {
    assert.equal(html.includes('qo-lev-pills'), false, '不得再渲染旧杠杆快捷排');
    assert.equal(html.includes('qo-lev"'), false, '不得再渲染手输 .qo-lev 输入框');
    assert.ok(html.includes('qo-auto-lev'), '必须展示只读自动杠杆徽章');
    assert.ok(html.includes('184.5x'), '必须用 fmtLev 渲染小数/高倍自动杠杆');
  }
  assert.ok(MS.QO.renderDesktopFullDock(base).includes('qo-risk-inp'), '桌面展开态应提供自定义止损%输入');
  assert.ok(MS.QO.renderMobileDock(base).includes('qo-risk-inp'), '移动端展开态应提供自定义止损%输入');
});

test('CryptoDrillCore: 250x 高倍开仓、浮盈加仓与平仓盈亏/R倍数精准无上限截断', () => {
  const pf = CryptoCore.createPortfolio({ capital0: 100000 });
  // 入场 100,000，止损 99,900 (0.1%)，本金 40,000U，250x → 名义 10,000,000U → 1R = 10,000U
  const openRes = pf.openPosition({
    sym: 'BTC', tf: '15m', side: '多', price: 100000, t: 1700000000,
    capital: 40000, leverage: 250, stop: 99900,
  });
  assert.equal(openRes.ok, true);
  assert.equal(openRes.pos.entries[0].leverage, 250, '250x 杠杆不得被截断到 50x');
  assert.equal(Math.round(openRes.pos.r0), 10000);

  // 涨至 100,200 (+0.2%) → 浮盈 = 40,000 * 250 * 0.002 = +20,000U = +2.00R
  const pnlUp = CryptoCore.posPnlAt(openRes.pos, 100200);
  const rUp = CryptoCore.posRAt(openRes.pos, 100200);
  assert.equal(Math.round(pnlUp), 20000);
  assert.equal(+rUp.toFixed(2), 2);

  // 浮盈加仓继承 250x 不截断
  const addRes = pf.addPosition(openRes.pos.id, {
    price: 100200, t: 1700000900, capital: 10000, leverage: 250,
  });
  assert.equal(addRes.ok, true);
  assert.equal(openRes.pos.entries[1].leverage, 250);

  // 全平于 100,200 → 实现盈亏 +20,000U、R = +2R
  const closeRes = pf.closePosition(openRes.pos.id, {
    price: 100200, t: 1700001800, ratio: 1, reason: '手动平仓',
  });
  assert.equal(closeRes.ok, true);
  assert.equal(Math.round(closeRes.trade.pnl_u), 20000);
  assert.equal(+closeRes.trade.r_final.toFixed(2), 2);
});
