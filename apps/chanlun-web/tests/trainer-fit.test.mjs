import test from 'node:test';
import assert from 'node:assert/strict';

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
