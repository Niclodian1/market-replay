import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MS = require('../js/00-market-shared.js');

test('STOP_RISK_PRESETS exposes [2, 5, 10, 20, 25]', () => {
  assert.deepEqual([...MS.STOP_RISK_PRESETS], [2, 5, 10, 20, 25]);
});

test('calcStopRiskSizing derives exact unlimited leverage directly from stop distance and riskPct', () => {
  // equity=100,000, avail=100,000, entry=100, stop=95 (5% dist)
  // 10% -> loss=10,000, notional=200,000, margin=100,000 -> lev=2x
  const r10 = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000, riskPct: 10, entry: 100, stop: 95, side: '多',
  });
  assert.equal(r10.valid, true);
  assert.equal(r10.leverage, 2);
  assert.equal(r10.margin, 100000);
  assert.equal(r10.cappedByAvail, false);
  assert.equal(r10.liqBeforeStop, false);
  assert.equal(r10.actualLossU, 10000);
  assert.equal(r10.actualRiskPct, 10);

  // 20% -> loss=20,000, notional=400,000, margin=100,000 -> lev=4x
  const r20 = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000, riskPct: 20, entry: 100, stop: 95, side: '多',
  });
  assert.equal(r20.leverage, 4);
  assert.equal(r20.margin, 100000);
  assert.equal(r20.actualRiskPct, 20);

  // 25% short (entry=100, stop=105 -> 5% dist) -> notional=500,000, margin=100,000 -> lev=5x
  const r25 = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000, riskPct: 25, entry: 100, stop: 105, side: '空',
  });
  assert.equal(r25.leverage, 5);
  assert.equal(r25.margin, 100000);
  assert.equal(r25.actualRiskPct, 25);
});

test('calcStopRiskSizing supports explicit finite maxLeverage cap when caller specifies one', () => {
  // equity=100,000, avail=50,000, entry=100, stop=99.6 (0.4% dist), riskPct=25% -> notional=6,250,000 -> needs 125x
  // with explicit maxLeverage=50 -> capped at 50x, actual loss=10,000 (10%)
  const r = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 50000, riskPct: 25, entry: 100, stop: 99.6, side: '多', maxLeverage: 50,
  });
  assert.equal(r.valid, true);
  assert.equal(r.leverage, 50);
  assert.equal(r.margin, 50000);
  assert.equal(r.cappedByAvail, true);
  assert.equal(r.actualLossU, 10000);
  assert.equal(r.actualRiskPct, 10);
});

test('calcStopRiskSizing auto-lifts small targetMargin above targetLossU to guarantee zero pre-stop liquidation', () => {
  const r = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000, targetMargin: 8000, riskPct: 10, entry: 100, stop: 88, side: '多',
  });
  assert.equal(r.valid, true);
  assert.equal(r.marginLiftedForSafety, true);
  assert.equal(r.liqBeforeStop, false);
  assert.ok(r.actualLossU < r.margin, 'stop loss must be strictly smaller than isolated margin');
  assert.ok(Math.abs(r.actualRiskPct - 10) < 0.05);
});

test('calcStopRiskSizing rejects invalid stops and zero balance cleanly', () => {
  assert.equal(MS.calcStopRiskSizing({ equity: 100000, riskPct: 10, entry: 100, stop: 105, side: '多' }).valid, false);
  assert.equal(MS.calcStopRiskSizing({ equity: 100000, riskPct: 10, entry: 100, stop: 95, side: '空' }).valid, false);
  assert.equal(MS.calcStopRiskSizing({ equity: 100000, availMargin: 0, riskPct: 10, entry: 100, stop: 95, side: '多' }).valid, false);
});

test('formatStopRiskToast and fmtCompactMargin produce readable strings', () => {
  assert.equal(MS.fmtCompactMargin(40000), '40.0kU');
  assert.equal(MS.fmtCompactMargin(850), '850U');
  const sz = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000, riskPct: 20, entry: 100, stop: 95, side: '多',
  });
  const msg = MS.formatStopRiskToast(sz);
  assert.match(msg, /20%/);
  assert.match(msg, /自动 4x/);
  assert.match(msg, /100,000U/);
});
