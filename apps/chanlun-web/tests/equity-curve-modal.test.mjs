import test from 'node:test';
import assert from 'node:assert/strict';
import MS from '../js/00-market-shared.js';

test('niceAxisTicks generates clean ascending ticks spanning data range', () => {
  const res = MS.niceAxisTicks(94200, 118500, 6);
  assert.ok(res.ticks.length >= 4 && res.ticks.length <= 10);
  assert.ok(res.min <= 94200 && res.max >= 118500);
  for (let i = 1; i < res.ticks.length; i++) {
    assert.ok(res.ticks[i] > res.ticks[i - 1]);
  }
  const flat = MS.niceAxisTicks(100000, 100000, 5);
  assert.ok(flat.min < 100000 && flat.max > 100000);
});

test('analyzeEquityCurve computes equity mode peak, trough, exact max drawdown span, and counterfactual diff', () => {
  const res = MS.analyzeEquityCurve({
    mode: 'equity',
    base: 100000,
    xUnit: '步',
    points: [
      { step: 0, eq: 100000, cf: 100000 },
      { step: 1, eq: 120000, cf: 110000 },
      { step: 2, eq: 96000, cf: 102000 },
      { step: 3, eq: 115000, cf: 108000 },
    ],
  });
  assert.equal(res.n, 4);
  assert.equal(res.peakIdx, 1);
  assert.equal(res.peakY, 120000);
  assert.equal(res.troughIdx, 2);
  assert.equal(res.troughY, 96000);
  assert.equal(res.maxDdStartIdx, 1);
  assert.equal(res.maxDdEndIdx, 2);
  assert.equal(res.maxDdU, 24000);
  assert.equal(Number(res.maxDdPct.toFixed(2)), 20);
  assert.equal(res.hasCf, true);
  assert.equal(res.cfDiffU, 7000);
  assert.equal(res.netU, 15000);
  assert.equal(Number(res.netPct.toFixed(2)), 15);
  assert.equal(res.points[2].ddU, -24000);
  assert.equal(Number(res.points[2].ddPct.toFixed(2)), -20);
});

test('analyzeEquityCurve supports cumulative PnL mode with numeric arrays and objects', () => {
  const res = MS.analyzeEquityCurve({
    mode: 'pnl',
    base: 0,
    xUnit: '笔',
    points: [
      { i: 0, cumPnl: 0, pnlU: 0, label: '起点' },
      { i: 1, cumPnl: 3000, pnlU: 3000 },
      { i: 2, cumPnl: 1200, pnlU: -1800, flagged: true },
      { i: 3, cumPnl: 4500, pnlU: 3300 },
    ],
  });
  assert.equal(res.mode, 'pnl');
  assert.equal(res.lastY, 4500);
  assert.equal(res.maxDdU, 1800);
  assert.equal(res.maxDdStartIdx, 1);
  assert.equal(res.maxDdEndIdx, 2);
  assert.equal(res.points[2].flagged, true);
  assert.equal(res.points[2].delta, -1800);
  assert.equal(res.hasCf, false);
});
