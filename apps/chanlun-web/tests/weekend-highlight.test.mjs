import test from 'node:test';
import assert from 'node:assert/strict';
import MS from '../js/00-market-shared.js';

const W = MS.Weekend;

// Helper: convert Beijing Time (UTC+8) YYYY-MM-DD HH:MM:SS -> epoch seconds
function bjt(y, mo, d, h = 0, mi = 0, s = 0) {
  return Math.floor(Date.UTC(y, mo - 1, d, h, mi, s) / 1000) - 8 * 3600;
}

test('Weekend.isWeekendTs: exact Beijing Time Sat 10:00 (inclusive) to Mon 16:00 (exclusive)', () => {
  // 2026-12-19 is Saturday, 2026-12-20 is Sunday, 2026-12-21 is Monday
  assert.equal(W.isWeekendTs(bjt(2026, 12, 18, 23, 59, 59)), false, 'Fri 23:59:59 BJT');
  assert.equal(W.isWeekendTs(bjt(2026, 12, 19, 9, 59, 59)), false, 'Sat 09:59:59 BJT');
  assert.equal(W.isWeekendTs(bjt(2026, 12, 19, 10, 0, 0)), true, 'Sat 10:00:00 BJT inclusive');
  assert.equal(W.isWeekendTs(bjt(2026, 12, 19, 23, 59, 59)), true, 'Sat night BJT');
  assert.equal(W.isWeekendTs(bjt(2026, 12, 20, 0, 0, 0)), true, 'Sun 00:00:00 BJT');
  assert.equal(W.isWeekendTs(bjt(2026, 12, 20, 15, 30, 0)), true, 'Sun afternoon BJT');
  assert.equal(W.isWeekendTs(bjt(2026, 12, 21, 0, 0, 0)), true, 'Mon 00:00:00 BJT');
  assert.equal(W.isWeekendTs(bjt(2026, 12, 21, 15, 59, 59)), true, 'Mon 15:59:59 BJT');
  assert.equal(W.isWeekendTs(bjt(2026, 12, 21, 16, 0, 0)), false, 'Mon 16:00:00 BJT exclusive');
  assert.equal(W.isWeekendTs(bjt(2026, 12, 22, 12, 0, 0)), false, 'Tue noon BJT');
});

test('Weekend.isWeekendBar: 15m, 1H, 4H, 1D, 1W and causal forming bars', () => {
  // 15m exact boundaries
  assert.equal(W.isWeekendBar(bjt(2026, 12, 19, 9, 45), '15m'), false);
  assert.equal(W.isWeekendBar(bjt(2026, 12, 19, 10, 0), '15m'), true);
  assert.equal(W.isWeekendBar(bjt(2026, 12, 21, 15, 45), '15m'), true);
  assert.equal(W.isWeekendBar(bjt(2026, 12, 21, 16, 0), '15m'), false);

  // 1H exact boundaries
  assert.equal(W.isWeekendBar(bjt(2026, 12, 19, 9, 0), '1H'), false);
  assert.equal(W.isWeekendBar(bjt(2026, 12, 19, 10, 0), '1H'), true);
  assert.equal(W.isWeekendBar(bjt(2026, 12, 21, 15, 0), '1H'), true);
  assert.equal(W.isWeekendBar(bjt(2026, 12, 21, 16, 0), '1H'), false);

  // 4H Binance boundaries (08:00, 12:00, 16:00 BJT)
  assert.equal(W.isWeekendBar(bjt(2026, 12, 19, 4, 0), '4H'), false);
  assert.equal(W.isWeekendBar(bjt(2026, 12, 19, 8, 0), '4H'), true, 'Sat 08:00-12:00 overlaps 50%');
  assert.equal(W.isWeekendBar(bjt(2026, 12, 21, 12, 0), '4H'), true, 'Mon 12:00-16:00 inside');
  assert.equal(W.isWeekendBar(bjt(2026, 12, 21, 16, 0), '4H'), false, 'Mon 16:00-20:00 outside');

  // Strict zero-lookahead causality for forming 4H bar (opened Sat 08:00)
  assert.equal(W.isWeekendBar(bjt(2026, 12, 19, 8, 0), '4H', {
    forming: true, clockEndSec: bjt(2026, 12, 19, 9, 45),
  }), false, 'forming bar before Sat 10:00 must not trigger early');
  assert.equal(W.isWeekendBar(bjt(2026, 12, 19, 8, 0), '4H', {
    forming: true, clockEndSec: bjt(2026, 12, 19, 10, 15),
  }), true, 'forming bar after Sat 10:00 triggers immediately');

  // 1D Crypto daily bars (open 00:00 UTC = 08:00 BJT)
  assert.equal(W.isWeekendBar(bjt(2026, 12, 18, 8, 0), '1D'), false, 'Friday 1D');
  assert.equal(W.isWeekendBar(bjt(2026, 12, 19, 8, 0), '1D'), true, 'Saturday 1D');
  assert.equal(W.isWeekendBar(bjt(2026, 12, 20, 8, 0), '1D'), true, 'Sunday 1D');
  assert.equal(W.isWeekendBar(bjt(2026, 12, 21, 8, 0), '1D'), false, 'Monday 1D');

  // 1W never highlights
  assert.equal(W.isWeekendBar(bjt(2026, 12, 19, 8, 0), '1W'), false);
});

test('Weekend.computeBands: merges contiguous weekend runs and supports windowed slices', () => {
  const startTs = bjt(2026, 12, 19, 8, 0); // Sat 08:00 BJT
  // 64 hourly bars: Sat 08:00 -> Mon 23:00
  const bars = Array.from({ length: 64 }, (_, i) => ({ time: startTs + i * 3600 }));
  const bands = W.computeBands(bars, '1H');
  assert.equal(bands.length, 1);
  // Sat 10:00 is idx 2; Mon 15:00 is idx 55 (54 hourly bars: Sat 10..23 = 14, Sun 0..23 = 24, Mon 0..15 = 16 -> 54)
  assert.equal(bands[0].startIdx, 2);
  assert.equal(bands[0].endIdx, 55);
  assert.equal(bands[0].count, 54);

  // Windowed slice starting at idx 10 (Sat 18:00)
  const sliced = W.computeBands(bars, '1H', { start: 10, end: 60 });
  assert.equal(sliced.length, 1);
  assert.equal(sliced[0].startIdx, 0);
  assert.equal(sliced[0].endIdx, 45);
  assert.equal(sliced[0].count, 46);
});

test('Weekend.formatReminder: blind-safe non-identifying BJT weekday/clock text', () => {
  assert.equal(W.formatReminder(bjt(2026, 12, 19, 9, 0), '1H'), null);
  const sat14 = W.formatReminder(bjt(2026, 12, 19, 14, 0), '1H');
  assert.equal(sat14.text, '🌙 周末区间 · 周六 14:00');
  assert.equal(sat14.shortText, '🌙 周末 · 周六 14:00');
  assert.ok(!sat14.text.includes('2026') && !sat14.text.includes('12-19'), 'must not leak calendar date');

  // 4H Sat 08:00-12:00 clamps display label to 10:00
  const sat4h = W.formatReminder(bjt(2026, 12, 19, 8, 0), '4H');
  assert.equal(sat4h.text, '🌙 周末区间 · 周六 10:00');

  // Daily bar omits HH:MM
  const sun1d = W.formatReminder(bjt(2026, 12, 20, 8, 0), '1D');
  assert.equal(sun1d.text, '🌙 周末区间 · 周日');
});
