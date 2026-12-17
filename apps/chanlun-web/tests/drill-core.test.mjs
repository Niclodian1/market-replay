import test from 'node:test';
import assert from 'node:assert/strict';
import DrillCore from '../js/06-drill-core.js';

const { DAY_SEC, M15_SEC, H1_SEC, H4_SEC } = DrillCore;
const D0 = Date.UTC(2024, 2, 10) / 1000; // 2024-03-10 00:00 UTC
const D1 = D0 + DAY_SEC;

function makeBars15(startSec, count, basePx = 100) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const o = basePx + i * 0.2;
    out.push({
      time: startSec + i * M15_SEC,
      open: o,
      high: o + 1.5,
      low: o - 1.2,
      close: o + 0.3,
      volume: 100 + i,
    });
  }
  return out;
}

test('canDrill: 仅允许 BTC/ETH/SOL 在 1D 且有历史起点与剩余步数时下钻', () => {
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '1D', dayOpenSec: D0, remainSteps: 10 }).ok, true);
  assert.equal(DrillCore.canDrill({ sym: 'ETHUSDT', tf: '1D', dayOpenSec: D0, remainSteps: 1 }).ok, true);
  assert.equal(DrillCore.canDrill({ sym: 'SOL', tf: '1D', dayOpenSec: D0, remainSteps: 5 }).ok, true);

  assert.equal(DrillCore.canDrill({ sym: 'PEPE', tf: '1D', dayOpenSec: D0, remainSteps: 5 }).reason, 'unsupported_sym');
  assert.equal(DrillCore.canDrill({ sym: 'HYPE', tf: '1D', dayOpenSec: D0, remainSteps: 5 }).reason, 'unsupported_sym');
  assert.equal(DrillCore.canDrill({ sym: 'AAPL', tf: '1D', dayOpenSec: D0, remainSteps: 5 }).reason, 'unsupported_sym');
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '1W', dayOpenSec: D0, remainSteps: 5 }).reason, 'unsupported_tf');
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '1D', dayOpenSec: D0, remainSteps: 0 }).reason, 'no_future');
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '1D', dayOpenSec: D0, remainSteps: 5, researchMode: true }).reason, 'research_mode');
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '1D', dayOpenSec: D0, remainSteps: 5, isCaseDataset: true }).reason, 'case_dataset');
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '1D', dayOpenSec: Date.UTC(2016, 0, 1) / 1000, remainSteps: 5 }).reason, 'before_inception');
  assert.equal(DrillCore.canDrill({ sym: 'SOL', tf: '1D', dayOpenSec: Date.UTC(2019, 5, 1) / 1000, remainSteps: 5 }).reason, 'before_inception');
});

test('buildVisibleSeries: 严格前缀因果（篡改未来 15m 柱对 15m/1H/4H 零影响）', () => {
  const bars15m = makeBars15(D0, 192, 50000); // D0 + D1
  const bars4hBg = DrillCore.aggregateBars(bars15m.slice(0, 96), H4_SEC, D1);
  const cursor = D1 + 3 * M15_SEC; // D+1 00:45 (3 根已揭示 15m)

  const tampered = bars15m.map(b => (b.time + M15_SEC > cursor
    ? { ...b, open: 999999, high: 999999, low: 1, close: 1, volume: 9999999 }
    : b));

  for (const tf of ['15m', '1H', '4H']) {
    const clean = DrillCore.buildVisibleSeries({ bars15m, bars4hBg, baseDayEnd: D1, cursorEndSec: cursor, tf });
    const dirty = DrillCore.buildVisibleSeries({ bars15m: tampered, bars4hBg, baseDayEnd: D1, cursorEndSec: cursor, tf });
    assert.deepEqual(dirty, clean, `tf=${tf} 泄露了未来数据`);
  }

  // 聚合与 forming 状态校验
  const s15 = DrillCore.buildVisibleSeries({ bars15m, bars4hBg, baseDayEnd: D1, cursorEndSec: cursor, tf: '15m' });
  assert.equal(s15.length, 99);
  const s1h = DrillCore.buildVisibleSeries({ bars15m, bars4hBg, baseDayEnd: D1, cursorEndSec: cursor, tf: '1H' });
  assert.equal(s1h.length, 25);
  assert.equal(s1h[24].forming, true);
  assert.equal(s1h[24].close, bars15m[98].close);
  assert.equal(s1h[24].open, bars15m[96].open);

  const s1hClosed = DrillCore.buildVisibleSeries({ bars15m, bars4hBg, baseDayEnd: D1, cursorEndSec: D1 + H1_SEC, tf: '1H' });
  assert.equal(s1hClosed[24].forming, false);
  const s4hStillForming = DrillCore.buildVisibleSeries({ bars15m, bars4hBg, baseDayEnd: D1, cursorEndSec: D1 + H1_SEC, tf: '4H' });
  assert.equal(s4hStillForming.length, 7);
  assert.equal(s4hStillForming[6].forming, true);
});

test('nextCursorEnd & nextDayEnd & computeReturnPlan: 对齐未收盘柱与返日结算天数', () => {
  const maxEnd = D1 + 5 * DAY_SEC;
  assert.equal(DrillCore.nextCursorEnd(D1, '15m', maxEnd), D1 + M15_SEC);
  // 停在 00:15 时按 1H 步进应先补齐 01:00，再按一次才到 02:00
  assert.equal(DrillCore.nextCursorEnd(D1 + M15_SEC, '1H', maxEnd), D1 + H1_SEC);
  assert.equal(DrillCore.nextCursorEnd(D1 + H1_SEC, '1H', maxEnd), D1 + 2 * H1_SEC);
  assert.equal(DrillCore.nextCursorEnd(D1 + H1_SEC, '4H', maxEnd), D1 + H4_SEC);
  assert.equal(DrillCore.nextCursorEnd(maxEnd - M15_SEC, '4H', maxEnd), maxEnd);

  assert.equal(DrillCore.nextDayEnd(D1, maxEnd), D1 + DAY_SEC);
  assert.equal(DrillCore.nextDayEnd(D1 + 3 * H1_SEC, maxEnd), D1 + DAY_SEC);

  assert.deepEqual(DrillCore.computeReturnPlan(D1, D1), {
    daysAdvanced: 0, targetDayEnd: D1, needFinishPartialDay: false, remainM15: 0,
  });
  assert.deepEqual(DrillCore.computeReturnPlan(D1, D1 + 4 * H1_SEC + M15_SEC), {
    daysAdvanced: 1, targetDayEnd: D1 + DAY_SEC, needFinishPartialDay: true, remainM15: 79,
  });
  assert.deepEqual(DrillCore.computeReturnPlan(D1, D1 + DAY_SEC), {
    daysAdvanced: 1, targetDayEnd: D1 + DAY_SEC, needFinishPartialDay: false, remainM15: 0,
  });
});

test('evaluateBarRisk: 跳过开仓当根与已结清区间、支持跳空按开盘止损与 R 极值', () => {
  const pnlOf = (p, px) => (px - p.entry) / p.entry * (p.side === '多' ? 1 : -1) * p.lev * p.margin;
  const marginOf = p => p.margin;
  const pos = { side: '多', entry: 100, stop: 99, lev: 10, margin: 1000, r0: 100, exactEntryEnd: D1 + H1_SEC };

  // 开仓前与开仓当根不检查
  const rBefore = DrillCore.evaluateBarRisk(pos, { time: D1, open: 100, high: 100, low: 50, close: 100 }, pnlOf, marginOf);
  assert.equal(rBefore.triggered, false);

  // 未触止损但刷新 maxR / minR
  const rSafe = DrillCore.evaluateBarRisk(pos, { time: D1 + H1_SEC, open: 100, high: 102, low: 99.5, close: 101 }, pnlOf, marginOf);
  assert.equal(rSafe.triggered, false);
  assert.ok(Math.abs(rSafe.maxR - 2) < 1e-6);
  assert.ok(Math.abs(rSafe.minR - (-0.5)) < 1e-6);

  // 正常盘中触及止损
  const rStop = DrillCore.evaluateBarRisk(pos, { time: D1 + H1_SEC + M15_SEC, open: 100.2, high: 100.3, low: 98.4, close: 99.8 }, pnlOf, marginOf);
  assert.equal(rStop.triggered, true);
  assert.equal(rStop.reason, '触发止损');
  assert.equal(rStop.execPx, 99);

  // 向下跳空越过止损按开盘价成交
  const rGap = DrillCore.evaluateBarRisk(pos, { time: D1 + H1_SEC + M15_SEC, open: 97.5, high: 98, low: 97, close: 97.5 }, pnlOf, marginOf);
  assert.equal(rGap.triggered, true);
  assert.equal(rGap.execPx, 97.5);
});

test('formatBlindLabel / checkBasis / estimateFriction', () => {
  const lbl = DrillCore.formatBlindLabel(D1 + 3 * H1_SEC + M15_SEC, D0);
  assert.equal(lbl, 'D+1 03:15');
  assert.ok(!/2024/.test(lbl));
  assert.equal(DrillCore.formatBlindLabel(D0, D0, true), 'D0');

  const b = makeBars15(D0, 96, 100);
  const lastClose = b[95].close;
  assert.equal(DrillCore.checkBasis(b, D1, lastClose * 0.998).ok, true);
  assert.equal(DrillCore.checkBasis(b, D1, lastClose * 0.5).ok, false);

  const fr = DrillCore.estimateFriction(40000, 200, 0.0005);
  assert.equal(fr.costU, 40);
  assert.equal(fr.costR, 0.2);
  assert.equal(fr.high, true);
});

test('loadInitialWindow: 币安主源命中缓存，失败自动回退 OKX', async () => {
  DrillCore.clearCache();
  let calls = 0;
  const mockFetch = async url => {
    calls++;
    const u = new URL(url);
    if (u.hostname.includes('binance')) {
      const interval = u.searchParams.get('interval');
      const step = interval === '4h' ? H4_SEC : M15_SEC;
      const s = Math.floor(Number(u.searchParams.get('startTime')) / 1000);
      const e = Math.floor(Number(u.searchParams.get('endTime')) / 1000);
      const rows = [];
      for (let t = s; t <= e && rows.length < 1000; t += step) {
        rows.push([t * 1000, '100', '101', '99', '100', '50']);
      }
      return { ok: true, json: async () => rows };
    }
    throw new Error('unexpected host');
  };

  const st1 = await DrillCore.loadInitialWindow('BTC', D0, {
    refDayClose: 100,
    maxDayEndSec: D1 + 30 * DAY_SEC,
    nowSec: D1 + 60 * DAY_SEC,
    fetchFn: mockFetch,
  });
  assert.equal(st1.source, 'binance-15m');
  assert.equal(st1.bars15m.length, 960);
  assert.equal(st1.bars4hBg.length, 186);
  const callsAfterFirst = calls;
  assert.equal(callsAfterFirst, 2); // 1 次 15m + 1 次 4h

  // 第二次同区间命中内存缓存，0 新请求
  const st2 = await DrillCore.loadInitialWindow('BTC', D0, {
    refDayClose: 100,
    maxDayEndSec: D1 + 30 * DAY_SEC,
    nowSec: D1 + 60 * DAY_SEC,
    fetchFn: mockFetch,
  });
  assert.equal(st2.source, 'cache');
  assert.equal(calls, callsAfterFirst);

  // OKX 回退校验
  DrillCore.clearCache();
  const okxFetch = async url => {
    const u = new URL(url);
    if (u.hostname.includes('binance')) return { ok: false, status: 451 };
    const bar = u.searchParams.get('bar');
    const step = bar === '4H' ? H4_SEC : M15_SEC;
    const after = Math.floor(Number(u.searchParams.get('after')) / 1000);
    const rows = [];
    for (let i = 1; i <= 100; i++) {
      const t = after - i * step;
      rows.push([String(t * 1000), '200', '202', '198', '200', '10']);
    }
    return { ok: true, json: async () => ({ code: '0', data: rows }) };
  };
  const st3 = await DrillCore.loadInitialWindow('SOL', D0, {
    refDayClose: 200,
    maxDayEndSec: D1 + 2 * DAY_SEC,
    nowSec: D1 + 10 * DAY_SEC,
    fetchFn: okxFetch,
  });
  assert.equal(st3.source, 'okx-15m');
  assert.ok(st3.bars15m.some(b => b.time >= D1));
});
