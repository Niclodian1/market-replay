import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

function trainerFit(tf, nBars, userSteps){
  const steps = Math.min(500, Math.max(20, Number(userSteps) || 200));
  if (tf === '1W'){
    if (nBars < 45) return null;
    const lookback = Math.min(52, Math.max(20, Math.floor(nBars * 0.4)));
    const maxStep = Math.min(steps, 80, nBars - lookback - 5);
    if (maxStep < 20) return null;
    return { lookback, maxStep };
  }
  const lookback = 200;
  if (nBars < lookback + steps + 5) return null;
  return { lookback, maxStep: steps };
}

test('trainerFit 1W SNDK 91 bars / 200 steps → lookback 36, maxStep 50', () => {
  assert.deepEqual(trainerFit('1W', 91, 200), { lookback: 36, maxStep: 50 });
});

test('trainerFit 1W rejects histories that cannot yield 20 steps', () => {
  assert.equal(trainerFit('1W', 44, 200), null);
  assert.deepEqual(trainerFit('1W', 45, 200), { lookback: 20, maxStep: 20 });
});

test('trainerFit Random catalog keeps short weekly histories that fit 1W', () => {
  const sndk = { timeframes: ['1D', '1W'], bars: { '1D': 91, '1W': 91 } };
  const fits = tf => trainerFit(tf, sndk.bars[tf] || 0, 200);
  assert.equal(fits('1D'), null);
  assert.deepEqual(fits('1W'), { lookback: 36, maxStep: 50 });
});

function loadFitDrillWindow(){
  const src = fs.readFileSync(new URL('../js/06-trainer.js', import.meta.url), 'utf8');
  const m = src.match(/const DRILL_MIN_BG_SEC =[\s\S]*?function fitDrillWindow[\s\S]*?\n\}/);
  assert.ok(m, '未找到 fitDrillWindow');
  return Function(`${m[0]}; return fitDrillWindow;`)();
}

const DAY = 86400;
const makeWeekdays = (startUtcSec, count) => {
  const out = [];
  for (let t = startUtcSec; out.length < count; t += DAY){
    const w = new Date(t * 1000).getUTCDay();
    if (w >= 1 && w <= 5) out.push(t);
  }
  return out;
};

test('fitDrillWindow keeps requested steps when history is long enough', () => {
  const fitDrillWindow = loadFitDrillWindow();
  const times = Array.from({ length: 1000 }, (_, i) => Date.UTC(2020, 0, 1) / 1000 + i * DAY);
  const res = fitDrillWindow(times, 200, 200, times[0]);
  assert.deepEqual(res, { ok: true, minLo: 200, avail: 798, steps: 200, clamped: false, usedMinBg: false });
});

test('fitDrillWindow auto-shrinks short US-stock windows with start-date slack', () => {
  const fitDrillWindow = loadFitDrillWindow();
  // 构造 600 根交易日，截尾前恰好留出 avail = 180（类似 AAPL）
  const times = makeWeekdays(Date.UTC(2024, 0, 2) / 1000, 600);
  const fiTarget = 600 - 2 - 180; // 418
  const inc = times[fiTarget] - 25 * DAY;
  const aapl = fitDrillWindow(times, 200, 200, inc);
  assert.equal(aapl.ok, true);
  assert.equal(aapl.clamped, true);
  assert.equal(aapl.usedMinBg, false);
  assert.equal(aapl.avail, 180);
  assert.equal(aapl.steps, 135);
  assert.equal(aapl.avail - aapl.steps, 45);

  // 类似 XOM: avail = 49，200 步自动收缩至 35；用户手填 30 步时保持 30 不变
  const incXom = times[600 - 2 - 49] - 25 * DAY;
  const xom200 = fitDrillWindow(times, 200, 200, incXom);
  assert.equal(xom200.ok, true);
  assert.equal(xom200.clamped, true);
  assert.equal(xom200.steps, 35);
  const xom30 = fitDrillWindow(times, 200, 30, incXom);
  assert.equal(xom30.ok, true);
  assert.equal(xom30.clamped, false);
  assert.equal(xom30.steps, 30);
});

test('fitDrillWindow falls back to 2d background and rejects windows below 20 steps', () => {
  const fitDrillWindow = loadFitDrillWindow();
  const times = Array.from({ length: 400 }, (_, i) => Date.UTC(2025, 0, 1) / 1000 + i * DAY);
  // 25d 缓冲后仅剩 10 根，回退到 2d 缓冲后有 33 根 → 收缩至 20 步
  const incRecent = times[400 - 2 - 35];
  const recent = fitDrillWindow(times, 200, 200, incRecent);
  assert.equal(recent.ok, true);
  assert.equal(recent.usedMinBg, true);
  assert.equal(recent.clamped, true);
  assert.equal(recent.steps, 20);

  // 2d 缓冲后仍不足 20 根 → ok: false
  const incTiny = times[400 - 2 - 10];
  const tiny = fitDrillWindow(times, 200, 200, incTiny);
  assert.equal(tiny.ok, false);
  assert.equal(tiny.steps, 0);
});
