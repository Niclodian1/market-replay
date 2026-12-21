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
