import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const CC = require('../js/32-coverage-core.js');

const D = CC.DAY_SEC;
const utc = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / 1000);

test('1. analyzeIntervals computes exact union and 1x..5x+ review depth without double-counting %', () => {
  const base = utc(2022, 1, 1);
  // 5 overlapping passes over [day 10..20], plus 1 single pass over [day 0..30]
  const intervals = [
    { startTs: base, endTs: base + 30 * D, source: 'manual', weight: 1 },
    { startTs: base + 10 * D, endTs: base + 20 * D, source: 'trainer', weight: 1 },
    { startTs: base + 10 * D, endTs: base + 20 * D, source: 'trainer', weight: 1 },
    { startTs: base + 12 * D, endTs: base + 18 * D, source: 'manual', weight: 1 },
    { startTs: base + 12 * D, endTs: base + 18 * D, source: 'mark', weight: 2 },
  ];
  const res = CC.analyzeIntervals(intervals, { barStepSec: D, inclusiveBar: false });
  assert.equal(res.merged.length, 1);
  assert.equal(res.merged[0].startTs, base);
  assert.equal(res.merged[0].endTs, base + 30 * D);
  assert.equal(res.totalCoveredSec, 30 * D);
  // Peak overlap at [day 12..18]: manual(1) + trainer(2) + manual(1) + mark(2) = 6 -> level 5 (5+)
  assert.equal(res.maxDepth, 6);
  const peak = res.depthSegments.find(s => s.startTs === base + 12 * D && s.endTs === base + 18 * D);
  assert.ok(peak, 'should emit peak segment');
  assert.equal(peak.depth, 6);
  assert.equal(peak.level, 5);
  assert.equal(peak.trainer, 2);
  assert.equal(peak.manual, 2);
  assert.equal(peak.mark, 2);
});

test('2. computeSymbolCoverage uses exact KBIN times[] index union (immune to weekend gaps & >100%)', () => {
  // 100 synthetic weekday-only trading bars
  const times = new Float64Array(100);
  let cur = utc(2023, 1, 2); // Monday
  for (let i = 0; i < 100; i++) {
    while (new Date(cur * 1000).getUTCDay() === 0 || new Date(cur * 1000).getUTCDay() === 6) cur += D;
    times[i] = cur;
    cur += D;
  }
  const intervals = [
    { startTs: times[0], endTs: times[49], source: 'trainer', weight: 1 },
    { startTs: times[25], endTs: times[49], source: 'manual', weight: 1 },
    { startTs: times[25], endTs: times[49], source: 'manual', weight: 2 },
    // Extra interval extending beyond bounds should still clamp <= 100%
    { startTs: times[0] - 50 * D, endTs: times[9], source: 'mark', weight: 1 },
  ];
  const cov = CC.computeSymbolCoverage({ sym: 'NVDA', tf: '1D', times, intervals });
  assert.equal(cov.exactMode, true);
  assert.equal(cov.totalBars, 100);
  assert.equal(cov.coveredBars, 50);
  assert.equal(cov.pct, 50);
  // Bars [0..9] have depth 2 (10 bars), [10..24] have depth 1 (15 bars), [25..49] have depth 4 (25 bars)
  assert.equal(cov.depthHist[1], 15);
  assert.equal(cov.depthHist[2], 10);
  assert.equal(cov.depthHist[4], 25);
  assert.equal(cov.repeatBars, 35);
  assert.equal(cov.maxDepth, 4);
  assert.equal(cov.milestone.id, 'veteran');
});

test('3. recordManualStep tracks continuous passes and blocks large date-jump cheating', () => {
  const store = CC.normalizeManualStore(null);
  const t0 = utc(2024, 1, 1);
  const pass1 = 'mp-pass-1';

  // Continuous daily steps extend pass1 cleanly
  const r1 = CC.recordManualStep(store, { sym: 'BTC', tf: '1D', prevTs: t0, nextTs: t0 + D, passId: pass1, now: 1000 });
  const r2 = CC.recordManualStep(store, { sym: 'BTC', tf: '1D', prevTs: t0 + D, nextTs: t0 + 2 * D, passId: pass1, now: 2000 });
  assert.equal(r1.recorded, true);
  assert.equal(r2.recorded, true);
  assert.equal(store.passes['BTC|1D'].length, 1);
  assert.equal(store.passes['BTC|1D'][0].s, t0);
  assert.equal(store.passes['BTC|1D'][0].e, t0 + 2 * D);

  // Big jump (90 days forward via date picker) must be rejected!
  const jump = CC.recordManualStep(store, { sym: 'BTC', tf: '1D', prevTs: t0 + 2 * D, nextTs: t0 + 92 * D, passId: pass1, now: 3000 });
  assert.equal(jump.recorded, false);
  assert.equal(jump.reason, 'jump_too_large');
  assert.equal(store.passes['BTC|1D'][0].e, t0 + 2 * D);

  // Separate second replay pass over the same range keeps distinct passId -> depth becomes 2!
  const pass2 = 'mp-pass-2';
  const r3 = CC.recordManualStep(store, { sym: 'BTC', tf: '1D', prevTs: t0, nextTs: t0 + 2 * D, passId: pass2, now: 4000 });
  assert.equal(r3.recorded, true);
  assert.equal(store.passes['BTC|1D'].length, 2);
});

test('4. buildDnaBuckets & findUncoveredGaps preserve hot spots and identify largest blank stretches', () => {
  const ds = utc(2020, 1, 1);
  const de = utc(2024, 1, 1); // ~1461 days
  const cov = CC.computeSymbolCoverage({
    sym: 'BTC',
    tf: '1D',
    manifestEntry: { firstTs: ds, lastTs: de, nBars: 1461 },
    intervals: [
      { startTs: utc(2021, 1, 1), endTs: utc(2021, 6, 1), source: 'trainer', weight: 3 },
      { startTs: utc(2023, 6, 1), endTs: utc(2023, 9, 1), source: 'manual', weight: 1 },
    ],
  });
  const buckets = CC.buildDnaBuckets(cov, 48);
  assert.equal(buckets.length, 48);
  assert.ok(buckets.some(b => b.level === 3), 'DNA buckets should preserve 3x hotspot level');
  assert.ok(buckets.some(b => b.level === 1), 'DNA buckets should show 1x manual pass');
  assert.ok(buckets.some(b => b.level === 0), 'DNA buckets should show uncovered gaps');

  const gaps = CC.findUncoveredGaps(cov, { limit: 3 });
  assert.equal(gaps.length, 3);
  // Biggest gap is 2021-06-01 ~ 2023-06-01 (~2 years)
  assert.ok(gaps[0].startYmd.startsWith('2021-06'), `Expected biggest gap starting 2021-06, got ${gaps[0].startYmd}`);
  assert.ok(gaps[0].endYmd.startsWith('2023-06'), `Expected biggest gap ending 2023-06, got ${gaps[0].endYmd}`);
});

test('5. aggregatePortfolioCoverage & aggregateCryptoCoverage unify PracticeStore + manual passes cleanly', () => {
  const manifest = {
    symbols: {
      BTC: { firstTs: utc(2020, 1, 1), lastTs: utc(2024, 1, 1), nBars: 1461 },
      ETH: { firstTs: utc(2020, 1, 1), lastTs: utc(2024, 1, 1), nBars: 1461 },
      NVDA: { firstTs: utc(2020, 1, 1), lastTs: utc(2024, 1, 1), nBars: 1006 },
    },
  };
  const sessions = [
    // Valid main-site blind drill (200 steps on BTC 1D)
    { id: 1, sym: 'BTC', tf: '1D', startTs: utc(2021, 1, 1), endTs: utc(2021, 7, 20), steps: 200, cond: '完成' },
    // Short 2-step abandoned drill -> must be ignored by minSteps=5
    { id: 2, sym: 'ETH', tf: '1D', startTs: utc(2022, 1, 1), endTs: utc(2022, 1, 3), steps: 2, cond: '放弃' },
    // Crypto intraday multi-symbol session (BTC + SOL on 1H, 200 steps)
    { id: 3, mode: 'crypto_intraday', sym: 'BTC+SOL', symbols: ['BTC', 'SOL'], tf: '1H', startTs: utc(2024, 1, 1), steps: 200, cond: '完成' },
  ];
  const manualStore = CC.normalizeManualStore(null);
  CC.addManualBackfill(manualStore, { sym: 'NVDA', tf: '1D', startTs: utc(2022, 1, 1), endTs: utc(2022, 12, 31), count: 2, now: 100 });

  const port = CC.aggregatePortfolioCoverage({
    manifest,
    sessions,
    manualStore,
    coreSymbols: ['BTC', 'ETH', 'NVDA'],
    marketGroups: { '加密': ['BTC', 'ETH'], '美股': ['NVDA'] },
  });
  assert.ok(port.bySymbol.BTC.pct > 10 && port.bySymbol.BTC.pct < 20);
  assert.equal(port.bySymbol.ETH.pct, 0);
  assert.ok(port.bySymbol.NVDA.pct > 20 && port.bySymbol.NVDA.pct < 30);
  assert.equal(port.bySymbol.NVDA.maxDepth, 2);
  assert.equal(port.core.touched, 2);
  assert.equal(port.all.count, 3);

  const crypto = CC.aggregateCryptoCoverage({
    sessions,
    manualStore,
    nowSec: utc(2026, 12, 20),
  });
  assert.ok(crypto.matrix['1H'].bySymbol.BTC.coveredBars >= 195);
  assert.ok(crypto.matrix['1H'].bySymbol.SOL.coveredBars >= 195);
  assert.equal(crypto.matrix['1H'].bySymbol.ETH.coveredBars, 0);
});

test('6. mergeCoverageStores is CRDT-idempotent and respects deletion tombstones', () => {
  const a = CC.normalizeManualStore(null);
  const b = CC.normalizeManualStore(null);
  const t0 = utc(2023, 1, 1);

  CC.recordManualStep(a, { sym: 'BTC', tf: '1D', prevTs: t0, nextTs: t0 + 3 * D, passId: 'mp-shared', now: 1000 });
  CC.recordManualStep(b, { sym: 'BTC', tf: '1D', prevTs: t0 + 2 * D, nextTs: t0 + 5 * D, passId: 'mp-shared', now: 2000 });
  const mk = CC.addManualBackfill(a, { sym: 'ETH', tf: '1D', startTs: t0, endTs: t0 + 10 * D, count: 1, now: 1500 });
  // Device B deletes mk later
  b.deleted[mk.id] = 3000;

  const merged1 = CC.mergeCoverageStores(a, b, 4000);
  assert.equal(merged1.passes['BTC|1D'].length, 1);
  assert.equal(merged1.passes['BTC|1D'][0].s, t0);
  assert.equal(merged1.passes['BTC|1D'][0].e, t0 + 5 * D);
  assert.equal(merged1.passes['ETH|1D'], undefined, 'deleted pass must stay deleted');

  // Re-merging merged1 with merged1 must produce identical result (idempotent)
  const merged2 = CC.mergeCoverageStores(merged1, merged1, 5000);
  assert.deepEqual(merged2.passes, merged1.passes);
});

test('7. PracticeSyncCore.merge unions local and remote coverage without duplicating passes', () => {
  const SyncCore = require('../js/06-practice-sync-core.js');
  const locCov = CC.normalizeManualStore(null);
  const remCov = CC.normalizeManualStore(null);
  const t0 = utc(2023, 1, 1);
  CC.recordManualStep(locCov, { sym: 'BTC', tf: '1D', prevTs: t0, nextTs: t0 + 4 * D, passId: 'mp-1', now: 1000 });
  CC.recordManualStep(remCov, { sym: 'ETH', tf: '1D', prevTs: t0, nextTs: t0 + 4 * D, passId: 'mp-2', now: 2000 });

  const out = SyncCore.merge(
    { sessions: [], tombstones: {}, coverage: { updatedAt: 1000, value: locCov } },
    { sessions: [], tombstones: {}, coverage: { updatedAt: 2000, value: remCov }, manifest: {} },
    3000,
  );
  assert.ok(out.manifest.coverage?.value?.passes['BTC|1D']?.length === 1);
  assert.ok(out.manifest.coverage?.value?.passes['ETH|1D']?.length === 1);
  assert.ok(out.localPrefsUpdates.coverage?.value?.passes['ETH|1D']?.length === 1);
});

test('8. Two-channel buildDnaBuckets separates avgDepth color level from maxDepth peak and coverage fillPct', () => {
  const ds = utc(2020, 1, 1);
  const de = utc(2020, 1, 100); // 100 days
  // Bucket 0 covers days 0..9 (10 days): 9 days at 1x + 1 day at 5x -> avgDepth = 1.4 -> level 1, maxDepth = 5, fillPct = 100
  // Bucket 2 covers days 20..29: only 3 days covered at 3x -> avgDepth = 3 -> level 3, coveredRatio ~0.3 -> fillPct ~30
  const cov = CC.computeSymbolCoverage({
    sym: 'BTC',
    tf: '1D',
    manifestEntry: { firstTs: ds, lastTs: de, nBars: 100 },
    intervals: [
      { startTs: ds, endTs: ds + 9 * D, source: 'manual', weight: 1 },
      { startTs: ds, endTs: ds + 0 * D, source: 'mark', weight: 4 }, // day 0 total = 5x
      { startTs: ds + 20 * D, endTs: ds + 22 * D, source: 'trainer', weight: 3 },
    ],
  });
  const buckets = CC.buildDnaBuckets(cov, 10);
  assert.equal(buckets[0].maxDepth, 5);
  assert.equal(buckets[0].maxLevel, 5);
  assert.equal(buckets[0].level, 1, 'tiny 5x hotspot inside 1x bucket should not overstate avg level to 5');
  assert.ok(buckets[0].fillPct >= 90);

  assert.equal(buckets[2].level, 3);
  assert.ok(buckets[2].fillPct >= 18 && buckets[2].fillPct <= 45, `partial coverage bucket fillPct expected ~30, got ${buckets[2].fillPct}`);
  assert.equal(buckets[5].level, 0);
  assert.equal(buckets[5].fillPct, 0);
});

test('9. restoreManualPasses undoes clearManualSymbol and wins CRDT merge over older delete tombstones', () => {
  const store = CC.normalizeManualStore(null);
  const t0 = utc(2024, 1, 1);
  const p = CC.addManualBackfill(store, { sym: 'BTC', tf: '1D', startTs: t0, endTs: t0 + 20 * D, count: 2, now: 1000 });
  const backup = store.passes['BTC|1D'].map(x => ({ ...x }));

  // Clear creates tombstone at t=2000; simulate remote already seeing tombstone at t=2000
  const cleared = CC.clearManualSymbol(store, 'BTC', '1D', 2000);
  assert.equal(cleared, 1);
  assert.equal(store.passes['BTC|1D'], undefined);
  const remoteAfterClear = structuredClone(store);

  // User clicks Undo at t=2500
  const restored = CC.restoreManualPasses(store, 'BTC', '1D', backup, 2500);
  assert.equal(restored, 1);
  assert.equal(store.passes['BTC|1D'].length, 1);
  assert.equal(store.passes['BTC|1D'][0].id, p.id);

  // Merging with remote holding the t=2000 tombstone must keep the restored pass!
  const merged = CC.mergeCoverageStores(store, remoteAfterClear, 3000);
  assert.equal(merged.passes['BTC|1D']?.length, 1);
  assert.equal(merged.passes['BTC|1D'][0].w, 2);
});

test('10. computeAdaptiveBucketCount & computeYearTicks guarantee crisp cells and zero overlap on 390px mobile', () => {
  assert.equal(CC.computeAdaptiveBucketCount(284, { min: 36, max: 140, pxPerCell: 4.5 }), 63);
  assert.equal(CC.computeAdaptiveBucketCount(120, { min: 36, max: 140, pxPerCell: 4.5 }), 36);
  assert.equal(CC.computeAdaptiveBucketCount(900, { min: 36, max: 140, pxPerCell: 4.5 }), 140);

  const ds = utc(2017, 8, 17);
  const de = utc(2026, 12, 20);
  const W = 292;
  const ticks = CC.computeYearTicks(ds, de, W, { labelWidthPx: 28, minGapPx: 10 });
  assert.equal(ticks[0].year, 2017);
  assert.equal(ticks[0].align, 'start');
  assert.equal(ticks[ticks.length - 1].year, 2026);
  assert.equal(ticks[ticks.length - 1].align, 'end');

  // Verify zero bounding-box overlap between every consecutive rendered year label
  const boxOf = t => {
    const x = (t.pct / 100) * W;
    if (t.align === 'start') return [0, 28];
    if (t.align === 'end') return [W - 28, W];
    return [x - 14, x + 14];
  };
  for (let i = 1; i < ticks.length; i++) {
    const prev = boxOf(ticks[i - 1]);
    const cur = boxOf(ticks[i]);
    assert.ok(cur[0] >= prev[1] + 9.5, `Overlap between ${ticks[i - 1].year} and ${ticks[i].year}: ${prev[1]} vs ${cur[0]}`);
  }
});

test('11. checkBackfillSpanRatio flags oversized ranges (>20% of symbol history)', () => {
  const ds = utc(2017, 1, 1);
  const de = utc(2027, 1, 1);
  const shortR = CC.checkBackfillSpanRatio(utc(2021, 1, 1), utc(2021, 6, 1), ds, de);
  const hugeR = CC.checkBackfillSpanRatio(utc(2017, 1, 1), utc(2026, 12, 31), ds, de);
  assert.ok(shortR > 0 && shortR < 0.1);
  assert.ok(hugeR > 0.95);
});

test('12. computeYearTicks maintains clean clearance across desktop and mobile widths for BTC 2017-08~2026-12', () => {
  const ds = utc(2017, 8, 17);
  const de = utc(2026, 12, 21);
  for (const W of [310, 360, 640, 1100]) {
    const labelW = 38;
    const minGap = 14;
    const ticks = CC.computeYearTicks(ds, de, W, { labelWidthPx: labelW, minGapPx: minGap });
    assert.ok(ticks.length >= 2, `Expected at least start/end ticks at width ${W}`);
    assert.equal(ticks[0].year, 2017);
    assert.equal(ticks[ticks.length - 1].year, 2026);
    const boxOf = t => {
      const x = (t.pct / 100) * W;
      if (t.align === 'start') return [0, labelW];
      if (t.align === 'end') return [W - labelW, W];
      return [x - labelW / 2, x + labelW / 2];
    };
    for (let i = 1; i < ticks.length; i++) {
      const prev = boxOf(ticks[i - 1]);
      const cur = boxOf(ticks[i]);
      assert.ok(
        cur[0] >= prev[1] + minGap - 1,
        `Width ${W}: overlap between ${ticks[i - 1].year} (${prev[1].toFixed(1)}) and ${ticks[i].year} (${cur[0].toFixed(1)})`
      );
    }
  }
});

test('13. computeSymbolReplayAnalytics aggregates all TFs by default and supports single-TF filtering', () => {
  const sessions = [
    {
      id: 101,
      ts: 1735000000000,
      sym: 'BTC',
      tf: '1D',
      cond: '完成',
      startTs: utc(2023, 1, 1),
      endTs: utc(2023, 4, 1),
      steps: 90,
      maxSteps: 100,
      trades: [
        {
          trade_id: 'tr-1',
          sym: 'BTC',
          tf: '1D',
          side: '多',
          entry_ts: utc(2023, 1, 10),
          exit_ts: utc(2023, 2, 1),
          entry: 20000,
          exit_price: 24000,
          capital: 1000,
          pnl_u: 200,
          r0: 100,
          r_final: 2.0,
          max_r: 2.6,
          hold_bars: 22,
          exit_reason: '止盈',
        },
        {
          trade_id: 'tr-2',
          sym: 'BTC',
          tf: '1D',
          side: '空',
          entry_ts: utc(2023, 2, 10),
          exit_ts: utc(2023, 2, 20),
          entry: 23000,
          exit_price: 24150,
          capital: 1000,
          pnl_u: -100,
          r0: 100,
          r_final: -1.0,
          max_r: 0.4,
          hold_bars: 10,
          exit_reason: '止损',
        },
      ],
    },
    {
      id: 102,
      ts: 1735100000000,
      sym: 'BTC',
      tf: '1H',
      mode: 'crypto_intraday',
      cond: '完成',
      startTs: utc(2024, 3, 1),
      steps: 120,
      maxSteps: 200,
      trades: [
        {
          trade_id: 'tr-3',
          symbol: 'BTC/USD',
          tf: '1H',
          side: '多',
          entry_ts: utc(2024, 3, 2),
          exit_ts: utc(2024, 3, 4),
          entry: 60000,
          exit_price: 66000,
          capital: 2000,
          pnl_u: 300,
          r0: 100,
          r_final: 3.0,
          max_r: 3.5,
          hold_bars: 48,
          reason: '手动平仓',
        },
      ],
    },
  ];
  const journal = [
    {
      sym: 'BTC',
      tf: '1W',
      side: '空',
      entry_ts: utc(2022, 5, 1),
      exit_ts: utc(2022, 6, 1),
      entry: 38000,
      exit_price: 30400,
      capital: 1000,
      pnl_u: 200,
      r0: 100,
      r_final: 2.0,
      hold_bars: 4,
      exit_reason: '目标止盈',
    },
  ];

  const allRes = CC.computeSymbolReplayAnalytics({ sym: 'BTC', sessions, journal });
  assert.equal(allRes.tfFilter, 'ALL');
  assert.deepEqual(allRes.availableTfs, ['1D', '1W', '1H']);
  assert.equal(allRes.tfCounts['1D'].trades, 2);
  assert.equal(allRes.tfCounts['1W'].trades, 1);
  assert.equal(allRes.tfCounts['1H'].trades, 1);

  const s = allRes.summary;
  assert.equal(s.sessionCount, 2);
  assert.equal(s.tradeCount, 4);
  assert.equal(s.wins, 3);
  assert.equal(s.losses, 1);
  assert.equal(s.winRate, 75);
  assert.equal(s.longCount, 2);
  assert.equal(s.longWinRate, 100);
  assert.equal(s.shortCount, 2);
  assert.equal(s.shortWinRate, 50);
  assert.equal(s.totalPnl, 600);
  assert.equal(s.avgPnl, 150);
  assert.equal(s.avgWin, 233.33);
  assert.equal(s.avgLoss, 100);
  assert.equal(s.payoffRatio, 2.33);
  assert.equal(s.profitFactor, 7);
  assert.equal(s.avgR, 1.5);
  assert.equal(s.avgHoldBars, 21);
  // Equity curve ordered chronologically: 2022 (+200) -> 2023-02-01 (+400) -> 2023-02-20 (+300) -> 2024-03-04 (+600)
  assert.deepEqual(s.equityCurve.map(p => p.cumPnl), [0, 200, 400, 300, 600]);
  // Trades sorted newest exit first
  assert.equal(allRes.trades[0].tf, '1H');
  assert.equal(allRes.trades[3].tf, '1W');

  const only1D = CC.computeSymbolReplayAnalytics({ sym: 'BTC', sessions, journal, tfFilter: '1D' });
  assert.equal(only1D.summary.tradeCount, 2);
  assert.equal(only1D.summary.winRate, 50);
  assert.equal(only1D.summary.totalPnl, 100);
  assert.equal(only1D.sessions.length, 1);
});

test('14. computeSymbolReplayAnalytics merges partial-close legs into one complete position', () => {
  const sessions = [
    {
      id: 201,
      ts: 1735200000000,
      sym: 'NVDA',
      tf: '1D',
      cond: '完成',
      startTs: utc(2024, 1, 1),
      steps: 60,
      trades: [
        {
          pos_id: 'p-nvda-1',
          sym: 'NVDA',
          tf: '1D',
          side: '多',
          entry_ts: utc(2024, 1, 5),
          exit_ts: utc(2024, 1, 15),
          entry: 100,
          exit_price: 110,
          capital: 500,
          ratio: 0.5,
          partial: true,
          pnl_u: 50,
          r0: 100,
          max_r: 1.2,
          hold_bars: 10,
          exit_reason: '部分止盈 50%',
          tags: ['三买'],
        },
        {
          pos_id: 'p-nvda-1',
          sym: 'NVDA',
          tf: '1D',
          side: '多',
          entry_ts: utc(2024, 1, 5),
          exit_ts: utc(2024, 1, 25),
          entry: 100,
          exit_price: 130,
          capital: 500,
          ratio: 1,
          partial: false,
          pnl_u: 150,
          r0: 100,
          max_r: 3.1,
          hold_bars: 20,
          exit_reason: '背驰终平',
          review: {
            entry_tags: ['三买', '强势放量'],
            exit_tags: ['一卖背驰'],
            note: '分批锁定利润效果很好',
            updatedAt: 1735200001000,
          },
        },
      ],
    },
  ];

  const res = CC.computeSymbolReplayAnalytics({ sym: 'NVDA', sessions });
  assert.equal(res.summary.tradeCount, 1);
  assert.equal(res.summary.wins, 1);
  assert.equal(res.summary.winRate, 100);
  assert.equal(res.summary.totalPnl, 200);
  const tr = res.trades[0];
  assert.equal(tr.exits.length, 2);
  assert.equal(tr.exits[0].partial, true);
  assert.equal(tr.exits[1].partial, false);
  assert.equal(tr.exitAvg, 120);
  assert.equal(tr.rFinal, 2);
  assert.equal(tr.maxR, 3.1);
  assert.equal(tr.holdBars, 20);
  assert.deepEqual(tr.entryTags, ['三买', '强势放量']);
  assert.deepEqual(tr.exitTags, ['一卖背驰']);
  assert.equal(tr.reviewNote, '分批锁定利润效果很好');
});

test('15. computeSymbolReplayAnalytics deduplicates journal records and blocks abandoned session leakage', () => {
  const sharedTrade = {
    trade_id: 'dup-1',
    sym: 'PLTR',
    tf: '1D',
    side: '多',
    entry_ts: utc(2024, 4, 1),
    exit_ts: utc(2024, 4, 10),
    entry: 22,
    exit_price: 26,
    capital: 1000,
    pnl_u: 180,
    r0: 60,
  };
  const abortedTrade = {
    trade_id: 'abort-1',
    sym: 'PLTR',
    tf: '1D',
    side: '空',
    entry_ts: utc(2024, 5, 1),
    exit_ts: utc(2024, 5, 5),
    entry: 25,
    exit_price: 27,
    capital: 1000,
    pnl_u: -80,
  };
  const sessions = [
    { id: 301, ts: 1735300000000, sym: 'PLTR', tf: '1D', cond: '完成', startTs: utc(2024, 3, 15), steps: 40, trades: [sharedTrade] },
    { id: 302, ts: 1735300010000, sym: 'PLTR', tf: '1D', cond: '放弃', startTs: utc(2024, 4, 20), steps: 15, trades: [abortedTrade] },
    { id: 303, ts: 1735300020000, sym: 'PLTR', tf: '1D', cond: '进行中', startTs: utc(2024, 6, 1), steps: 5, trades: [{ sym: 'PLTR', tf: '1D', side: '多', entry_ts: utc(2024, 6, 2), exit_ts: utc(2024, 6, 3), entry: 20, exit_price: 21, capital: 1000, pnl_u: 50 }] },
  ];
  // Both sharedTrade and abortedTrade also exist in journal, plus a unique manual trade
  const journal = [
    { ...sharedTrade },
    { ...abortedTrade },
    {
      sym: 'PLTR',
      tf: '1D',
      side: '多',
      entry_ts: utc(2024, 7, 1),
      exit_ts: utc(2024, 7, 12),
      entry: 26,
      exit_price: 29,
      capital: 1000,
      pnl_u: 120,
      r0: 60,
    },
  ];

  const res = CC.computeSymbolReplayAnalytics({ sym: 'PLTR', sessions, journal });
  assert.equal(res.summary.sessionCount, 1);
  assert.equal(res.summary.abortedSessionCount, 1);
  assert.equal(res.summary.tradeCount, 2); // sharedTrade (once) + manual trade; aborted & in-progress excluded
  assert.equal(res.summary.totalPnl, 300);
  // Session list includes completed + aborted (so user sees history), excludes in-progress
  assert.equal(res.sessions.length, 2);
});

test('16. computeSymbolReplayAnalytics isolates single-symbol trades and PnL inside multi-symbol crypto sessions', () => {
  const sessions = [
    {
      id: 401,
      ts: 1735400000000,
      sym: 'BTC+ETH+SOL',
      symbols: ['BTC', 'ETH', 'SOL'],
      tf: '1H',
      mode: 'crypto_intraday',
      cond: '完成',
      startTs: utc(2025, 1, 1),
      steps: 100,
      pnl: 350, // combined 3-symbol PnL
      trades: [
        { trade_id: 'c-btc', sym: 'BTC', tf: '1H', side: '多', entry_ts: utc(2025, 1, 2), exit_ts: utc(2025, 1, 3), entry: 95000, exit_price: 99000, capital: 1000, pnl_u: 400, r0: 100 },
        { trade_id: 'c-eth', sym: 'ETH', tf: '1H', side: '空', entry_ts: utc(2025, 1, 2), exit_ts: utc(2025, 1, 3), entry: 3300, exit_price: 3400, capital: 1000, pnl_u: -50, r0: 100 },
      ],
    },
  ];

  const btc = CC.computeSymbolReplayAnalytics({ sym: 'BTC', sessions });
  assert.equal(btc.summary.tradeCount, 1);
  assert.equal(btc.summary.totalPnl, 400);
  assert.equal(btc.sessions[0].isMultiSym, true);
  assert.equal(btc.sessions[0].symLabel, 'BTC+ETH+SOL');
  assert.equal(btc.sessions[0].pnl, 400); // BTC only, NOT 350

  const eth = CC.computeSymbolReplayAnalytics({ sym: 'ETH', sessions });
  assert.equal(eth.summary.tradeCount, 1);
  assert.equal(eth.summary.totalPnl, -50);
  assert.equal(eth.sessions[0].pnl, -50);

  const sol = CC.computeSymbolReplayAnalytics({ sym: 'SOL', sessions });
  assert.equal(sol.summary.tradeCount, 0);
  assert.equal(sol.sessions.length, 1);
  assert.equal(sol.sessions[0].pnl, 0);
});

test('17. computeSymbolReplayAnalytics respects sourceFilter and returns clean empty state', () => {
  const sessions = [
    {
      id: 501,
      ts: 1735500000000,
      sym: 'AAPL',
      tf: '1D',
      cond: '完成',
      startTs: utc(2024, 1, 1),
      steps: 50,
      trades: [
        { trade_id: 'a-1', sym: 'AAPL', tf: '1D', side: '多', entry_ts: utc(2024, 1, 5), exit_ts: utc(2024, 1, 15), entry: 180, exit_price: 190, capital: 1000, pnl_u: 100 },
      ],
    },
  ];
  const journal = [
    { sym: 'AAPL', tf: '1D', side: '空', entry_ts: utc(2024, 2, 1), exit_ts: utc(2024, 2, 10), entry: 190, exit_price: 195, capital: 1000, pnl_u: -50 },
  ];

  const onlyTrainer = CC.computeSymbolReplayAnalytics({ sym: 'AAPL', sessions, journal, sourceFilter: 'trainer' });
  assert.equal(onlyTrainer.summary.tradeCount, 1);
  assert.equal(onlyTrainer.summary.totalPnl, 100);
  assert.equal(onlyTrainer.sessions.length, 1);

  const onlyManual = CC.computeSymbolReplayAnalytics({ sym: 'AAPL', sessions, journal, sourceFilter: 'manual' });
  assert.equal(onlyManual.summary.tradeCount, 1);
  assert.equal(onlyManual.summary.totalPnl, -50);
  assert.equal(onlyManual.sessions.length, 0);

  const empty = CC.computeSymbolReplayAnalytics({ sym: 'TSLA', sessions, journal });
  assert.equal(empty.summary.tradeCount, 0);
  assert.equal(empty.summary.winRate, null);
  assert.equal(empty.summary.totalPnl, 0);
  assert.equal(empty.summary.equityCurve.length, 1);
  assert.deepEqual(empty.availableTfs, []);
});

test('18. Legacy overshot endTs clamping and null hold_bars derivation prevent inflated coverage and 0-bar display', () => {
  const start = utc(2022, 10, 28);
  const overshotEnd = utc(2026, 12, 21); // 4+ years later on a 16-step 1D session
  const sessions = [
    {
      id: 601,
      ts: 1766000000000,
      sym: 'BTC',
      tf: '1D',
      cond: '完成',
      startTs: start,
      endTs: overshotEnd,
      steps: 16,
      maxSteps: 30,
      trades: [
        {
          trade_id: 'hb-1',
          sym: 'BTC',
          tf: '1D',
          side: '多',
          entry_ts: utc(2022, 10, 28),
          exit_ts: utc(2022, 11, 8),
          entry: 20500,
          exit_price: 21500,
          capital: 1000,
          pnl_u: 100,
          hold_bars: null,
          max_r: null,
          r_final: null,
        },
      ],
    },
  ];

  // Interval extraction must clamp overshot endTs rather than marking 4+ years covered
  const intervals = CC.extractIntervalsFromSessions(sessions);
  const iv = intervals['BTC|1D']?.[0];
  assert.ok(iv, 'expected BTC|1D interval');
  assert.ok(iv.endTs - iv.startTs < 35 * CC.DAY_SEC, `Expected clamped interval (<35d), got ${(iv.endTs - iv.startTs) / CC.DAY_SEC}d`);

  // Analytics must clamp session endTs, derive holdBars = 11 from entry->exit span, and keep null maxR/rFinal as null (not 0)
  const res = CC.computeSymbolReplayAnalytics({ sym: 'BTC', sessions });
  assert.equal(res.trades[0].holdBars, 11);
  assert.equal(res.trades[0].maxR, null);
  assert.equal(res.trades[0].rFinal, null);
  assert.equal(res.summary.avgHoldBars, 11);
  assert.ok(res.sessions[0].endTs - res.sessions[0].startTs < 30 * CC.DAY_SEC);
});

test('crypto blind walk segments credit coverage strictly to walked TF without leaking 4H skips into 15m', () => {
  const t0 = utc(2024, 4, 1); // aligned to 4H / 1H / 15m
  const M15 = 900;
  const H4 = 14400;

  // 1) Legacy archive without `walk`: keeps exact legacy behavior (whole startTs..endTs under base tf)
  const legacySession = {
    id: 101,
    mode: 'crypto_intraday',
    symbols: ['BTC'],
    tf: '15m',
    startTs: t0,
    endTs: t0 + 50 * M15,
    steps: 50,
    cond: '完成',
  };
  const legacyByKey = CC.extractIntervalsFromSessions([legacySession]);
  assert.equal(legacyByKey['BTC|15m']?.length, 1);
  assert.equal(legacyByKey['BTC|15m'][0].startTs, t0);
  assert.equal(legacyByKey['BTC|15m'][0].endTs, t0 + 50 * M15);
  assert.equal(legacyByKey['BTC|4H'], undefined);

  // 2) New archive with `walk`: walked 40 bars in 15m, then switched to 4H and walked 3 bars (12h)
  const walk15Start = t0 + M15;
  const walk15End = walk15Start + 40 * M15;
  const walk4hStart = t0 + 3 * H4; // aligned 4H boundary
  const walk4hEnd = walk4hStart + 3 * H4;
  const walkedSession = {
    id: 102,
    mode: 'crypto_intraday',
    symbols: ['BTC', 'ETH'],
    tf: '15m',
    startTs: t0,
    endTs: walk4hEnd - M15,
    steps: 88, // passes minSteps=30
    cond: '完成',
    walk: {
      '15m': [[walk15Start, walk15End]],
      '4H': [[walk4hStart, walk4hEnd]],
    },
  };

  const cry = CC.aggregateCryptoCoverage({
    symbols: ['BTC', 'ETH'],
    tfs: ['4H', '1H', '15m'],
    sessions: [walkedSession],
    nowSec: utc(2025, 1, 1),
  });

  // BTC & ETH each get exactly 40 bars on 15m, 3 bars on 4H, and 0 on 1H (no leakage across TFs!)
  assert.equal(cry.matrix['15m'].bySymbol.BTC.coveredBars, 40);
  assert.equal(cry.matrix['15m'].bySymbol.ETH.coveredBars, 40);
  assert.equal(cry.matrix['4H'].bySymbol.BTC.coveredBars, 3);
  assert.equal(cry.matrix['4H'].bySymbol.ETH.coveredBars, 3);
  assert.equal(cry.matrix['1H'].bySymbol.BTC.coveredBars, 0);

  // 3) Partial forming 4H bar that closes on boundary credits 1 closed 4H bar; mid-bar stop without closing skips
  const partialClose = CC.extractIntervalsFromSessions([{
    id: 103,
    mode: 'crypto_intraday',
    symbols: ['BTC'],
    tf: '15m',
    startTs: t0,
    steps: 35,
    cond: '完成',
    walk: {
      '4H': [[t0 + 2 * M15, t0 + H4]], // closed forming 4H bar at t0 + 4H
    },
  }]);
  assert.equal(partialClose['BTC|4H']?.length, 1);
  assert.equal(partialClose['BTC|4H'][0].startTs, t0);
  assert.equal(partialClose['BTC|4H'][0].endTs, t0);
  assert.equal(partialClose['BTC|15m'], undefined);

  const midStop = CC.extractIntervalsFromSessions([{
    id: 104,
    mode: 'crypto_intraday',
    symbols: ['BTC'],
    tf: '15m',
    startTs: t0,
    steps: 35,
    cond: '完成',
    walk: {
      '4H': [[t0 + 2 * M15, t0 + 3 * M15]], // stopped mid-forming 4H bar
    },
  }]);
  assert.equal(midStop['BTC|4H'], undefined);
  assert.equal(midStop['BTC|15m'], undefined);
});



