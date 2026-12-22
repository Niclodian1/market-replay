import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MS = require('../js/00-market-shared.js');

test('STOP_RISK_PRESETS exposes [10, 20, 25]', () => {
  assert.deepEqual([...MS.STOP_RISK_PRESETS], [10, 20, 25]);
});

test('calcStopRiskSizing keeps current leverage when sufficient for 10%/20%/25%', () => {
  // equity=100,000, entry=100, stop=95 (5% dist), curLev=10x
  // 10% -> loss=10,000, notional=200,000, margin=20,000 @ 10x
  const r10 = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000, riskPct: 10, entry: 100, stop: 95, side: '多', currentLeverage: 10, maxLeverage: 50,
  });
  assert.equal(r10.valid, true);
  assert.equal(r10.leverage, 10);
  assert.equal(r10.margin, 20000);
  assert.equal(r10.levRaised, false);
  assert.equal(r10.cappedByAvail, false);
  assert.equal(r10.actualLossU, 10000);
  assert.equal(r10.actualRiskPct, 10);

  // 20% -> loss=20,000, notional=400,000, margin=40,000 @ 10x
  const r20 = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000, riskPct: 20, entry: 100, stop: 95, side: '多', currentLeverage: 10, maxLeverage: 50,
  });
  assert.equal(r20.leverage, 10);
  assert.equal(r20.margin, 40000);
  assert.equal(r20.actualRiskPct, 20);

  // 25% short (entry=100, stop=105 -> 5% dist) -> margin=50,000 @ 10x
  const r25 = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000, riskPct: 25, entry: 100, stop: 105, side: '空', currentLeverage: 10, maxLeverage: 50,
  });
  assert.equal(r25.leverage, 10);
  assert.equal(r25.margin, 50000);
  assert.equal(r25.actualRiskPct, 25);
});

test('calcStopRiskSizing auto-raises leverage just enough when current leverage cannot fit availMargin', () => {
  // equity=100,000, avail=100,000, entry=100, stop=95 (5% dist), riskPct=25% -> notional=500,000
  // curLev=3x needs 166,667 > 100,000 -> auto-raise to 5x, margin=100,000
  const r = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000, riskPct: 25, entry: 100, stop: 95, side: '多', currentLeverage: 3, maxLeverage: 50,
  });
  assert.equal(r.valid, true);
  assert.equal(r.leverage, 5);
  assert.equal(r.margin, 100000);
  assert.equal(r.levRaised, true);
  assert.equal(r.cappedByAvail, false);
  assert.equal(r.actualLossU, 25000);
  assert.equal(r.actualRiskPct, 25);
});

test('calcStopRiskSizing caps at maxLeverage and availMargin when target risk exceeds capacity', () => {
  // equity=100,000, avail=50,000, entry=100, stop=99.6 (0.4% dist), riskPct=25% -> notional=6,250,000
  // maxLev=50x -> max notional=2,500,000 -> actual loss=10,000 (10%)
  const r = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 50000, riskPct: 25, entry: 100, stop: 99.6, side: '多', currentLeverage: 10, maxLeverage: 50,
  });
  assert.equal(r.valid, true);
  assert.equal(r.leverage, 50);
  assert.equal(r.margin, 50000);
  assert.equal(r.levRaised, true);
  assert.equal(r.cappedByAvail, true);
  assert.equal(r.actualLossU, 10000);
  assert.equal(r.actualRiskPct, 10);
});

test('calcStopRiskSizing lowers leverage when curLev would liquidate before stop', () => {
  // stopDist=12% -> max safe lev is floor(0.999999 / 0.12) = 8x (since 10x * 12% = 120% >= 100%)
  const r = MS.calcStopRiskSizing({
    equity: 100000, availMargin: 100000, riskPct: 10, entry: 100, stop: 88, side: '多', currentLeverage: 10, maxLeverage: 50,
  });
  assert.equal(r.valid, true);
  assert.equal(r.leverage, 8);
  assert.equal(r.levLoweredForSafety, true);
  assert.equal(r.liqBeforeStop, false);
  assert.equal(r.margin, 10417);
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
    equity: 100000, availMargin: 100000, riskPct: 20, entry: 100, stop: 95, side: '多', currentLeverage: 3, maxLeverage: 50,
  });
  const msg = MS.formatStopRiskToast(sz);
  assert.match(msg, /20%/);
  assert.match(msg, /自动提至 4x/);
  assert.match(msg, /100,000U/);
});
