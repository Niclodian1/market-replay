// js/32-coverage-core.js — 历史复盘覆盖率与重刷深度热力核心引擎（零 DOM 依赖 UMD）
// 核心职责:
//   1) 严格区间并集（Interval Union）去重计算历史覆盖百分比（绝不因重叠复盘虚高 > 100%）
//   2) 扫描线重刷深度（1× / 2× / 3× / 4× / 5×+）与来源明细统计，驱动颜色由浅到深热力渲染
//   3) KBIN 精确索引并集（剔除周末休市误差）+ manifest 跨 58 品种零网络请求聚合 + 加密 4H/1H/15m 精准计算
//   4) 历史 DNA 分桶、最大未复盘空白盲区推荐、里程碑勋章、防掺水连续步进录制与 CRDT 幂等云同步合并
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CoverageCore = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const DAY_SEC = 86400;
  const TF_SEC = {
    '15m': 900,
    '1H': 3600,
    '4H': 14400,
    '1D': 86400,
    '1W': 604800,
  };

  const CRYPTO_INCEPTION = {
    BTC: Math.floor(Date.UTC(2017, 7, 17, 4, 0, 0) / 1000),
    ETH: Math.floor(Date.UTC(2017, 7, 17, 4, 0, 0) / 1000),
    SOL: Math.floor(Date.UTC(2020, 7, 11, 6, 0, 0) / 1000),
  };

  const VALID_SOURCES = new Set(['trainer', 'manual', 'crypto', 'mark']);
  const DEFAULT_MIN_STEPS = 5;
  const MAX_PASSES_PER_KEY = 600;
  const DELETED_TTL_MS = 180 * DAY_SEC * 1000;

  // 6 阶复盘深度热力色阶（0=未复盘, 1..5=复盘次数由浅到深）
  const HEAT_LEVELS = [
    { level: 0, label: '未复盘', short: '0次' },
    { level: 1, label: '1 次',   short: '1次' },
    { level: 2, label: '2 次',   short: '2次' },
    { level: 3, label: '3 次',   short: '3次' },
    { level: 4, label: '4 次',   short: '4次' },
    { level: 5, label: '5 次+',  short: '5+次' },
  ];

  const MILESTONES = [
    { id: 'idle',    minPct: 0,    maxPct: 0,    label: '未启程',   nextPct: 5,   tone: 'muted' },
    { id: 'spark',   minPct: 0.01, maxPct: 5,    label: '初探走势', nextPct: 15,  tone: 'ice' },
    { id: 'walker',  minPct: 5,    maxPct: 15,   label: '入门行者', nextPct: 35,  tone: 'cyan' },
    { id: 'cycle',   minPct: 15,   maxPct: 35,   label: '周期行者', nextPct: 60,  tone: 'emerald' },
    { id: 'veteran', minPct: 35,   maxPct: 60,   label: '穿越牛熊', nextPct: 85,  tone: 'amber' },
    { id: 'deep',    minPct: 60,   maxPct: 85,   label: '盘感深耕', nextPct: 100, tone: 'violet' },
    { id: 'master',  minPct: 85,   maxPct: 101,  label: '全史宗师', nextPct: 100, tone: 'gold' },
  ];

  function depthToHeatLevel(depth) {
    const d = Math.floor(Number(depth) || 0);
    if (d <= 0) return 0;
    if (d >= 5) return 5;
    return d;
  }

  function milestoneFor(pct) {
    const p = Number(pct) || 0;
    if (p <= 0) return MILESTONES[0];
    for (let i = 1; i < MILESTONES.length; i++) {
      if (p < MILESTONES[i].maxPct) return MILESTONES[i];
    }
    return MILESTONES[MILESTONES.length - 1];
  }

  function keyOf(sym, tf = '1D') {
    return `${String(sym || '').trim()}|${String(tf || '1D').trim()}`;
  }

  function parseKey(k) {
    const idx = String(k || '').indexOf('|');
    if (idx < 0) return { sym: String(k || ''), tf: '1D' };
    return { sym: k.slice(0, idx), tf: k.slice(idx + 1) || '1D' };
  }

  function fmtYmdUtc(ts) {
    if (!Number.isFinite(ts)) return '—';
    const d = new Date(ts * 1000);
    const p2 = n => (n < 10 ? '0' + n : '' + n);
    return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
  }

  function lowerBound(arr, target) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function upperBoundLe(arr, target) {
    let lo = 0;
    let hi = arr.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid] <= target) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  // ---- 1. 扫描线区间并集 + 重刷深度分段 ----
  // 输入 intervals: [{ startTs, endTs, source, weight }]
  // 返回 { merged: [{startTs, endTs}], depthSegments: [{startTs, endTs, depth, level, trainer, manual, crypto, mark}],
  //        totalCoveredSec, repeatSec, weightedSec, maxDepth }
  function analyzeIntervals(intervals, opts = {}) {
    const barStepSec = Math.max(1, Number(opts.barStepSec) || DAY_SEC);
    const domainStart = Number.isFinite(opts.domainStart) ? opts.domainStart : -Infinity;
    const domainEnd = Number.isFinite(opts.domainEnd) ? opts.domainEnd : Infinity;
    const mergeGapSec = Math.max(0, Number(opts.mergeGapSec) || 0);

    const events = [];
    for (const raw of (intervals || [])) {
      if (!raw || typeof raw !== 'object') continue;
      const s0 = Number(raw.startTs ?? raw.s);
      const e0 = Number(raw.endTs ?? raw.e);
      if (!Number.isFinite(s0) || !Number.isFinite(e0)) continue;
      const a = Math.min(s0, e0);
      // 单根 K 线区间或闭区间终点补足 1 根宽度，确保零宽点不会丢失且与 bar 计数口径一致
      const b = Math.max(s0, e0) + (opts.inclusiveBar ? barStepSec : (s0 === e0 ? barStepSec : 0));
      const cs = Math.max(a, domainStart);
      const ce = Math.min(b, domainEnd);
      if (!(ce > cs)) continue;
      const w = Math.max(1, Math.min(99, Math.round(Number(raw.weight ?? raw.w) || 1)));
      const src = VALID_SOURCES.has(raw.source || raw.src) ? (raw.source || raw.src) : 'manual';
      events.push([cs, w, src]);
      events.push([ce, -w, src]);
    }

    if (!events.length) {
      return {
        merged: [],
        depthSegments: [],
        totalCoveredSec: 0,
        repeatSec: 0,
        weightedSec: 0,
        maxDepth: 0,
      };
    }

    events.sort((a, b) => a[0] - b[0]);

    const depthSegments = [];
    let curDepth = 0;
    let cTrainer = 0;
    let cManual = 0;
    let cCrypto = 0;
    let cMark = 0;
    let maxDepth = 0;
    let totalCoveredSec = 0;
    let repeatSec = 0;
    let weightedSec = 0;

    let i = 0;
    while (i < events.length) {
      const ts = events[i][0];
      while (i < events.length && events[i][0] === ts) {
        const delta = events[i][1];
        const src = events[i][2];
        curDepth += delta;
        if (src === 'trainer') cTrainer += delta;
        else if (src === 'manual') cManual += delta;
        else if (src === 'crypto') cCrypto += delta;
        else if (src === 'mark') cMark += delta;
        i++;
      }
      if (i >= events.length) break;
      const nextTs = events[i][0];
      if (!(nextTs > ts) || curDepth <= 0) continue;

      const span = nextTs - ts;
      const d = curDepth;
      const lv = depthToHeatLevel(d);
      if (d > maxDepth) maxDepth = d;
      totalCoveredSec += span;
      if (d >= 2) repeatSec += span;
      weightedSec += span * d;

      const prev = depthSegments[depthSegments.length - 1];
      if (
        prev &&
        prev.endTs === ts &&
        prev.depth === d &&
        prev.trainer === cTrainer &&
        prev.manual === cManual &&
        prev.crypto === cCrypto &&
        prev.mark === cMark
      ) {
        prev.endTs = nextTs;
      } else {
        depthSegments.push({
          startTs: ts,
          endTs: nextTs,
          depth: d,
          level: lv,
          trainer: Math.max(0, cTrainer),
          manual: Math.max(0, cManual),
          crypto: Math.max(0, cCrypto),
          mark: Math.max(0, cMark),
        });
      }
    }

    const merged = [];
    for (const seg of depthSegments) {
      const prev = merged[merged.length - 1];
      if (prev && seg.startTs <= prev.endTs + mergeGapSec) {
        if (seg.endTs > prev.endTs) prev.endTs = seg.endTs;
      } else {
        merged.push({ startTs: seg.startTs, endTs: seg.endTs });
      }
    }

    return {
      merged,
      depthSegments,
      totalCoveredSec,
      repeatSec,
      weightedSec,
      maxDepth,
    };
  }

  // ---- 2. 单品种历史覆盖率与精确深度计算 ----
  // 当传入 KBIN times[] 时采用差分数组做 O(N) 精确 K 线计数（彻底消除休市漂移）；
  // 当仅传入 manifestEntry 时按有效时间并集比例快速估算（零额外网络请求）。
  function computeSymbolCoverage(opts = {}) {
    const sym = String(opts.sym || '').trim();
    const tf = String(opts.tf || '1D').trim();
    const barStepSec = TF_SEC[tf] || DAY_SEC;
    const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
    const times = (opts.times && opts.times.length) ? opts.times : null;
    const manifestEntry = opts.manifestEntry || null;
    const intervals = Array.isArray(opts.intervals) ? opts.intervals : [];

    let domainStart = Number.isFinite(opts.domainStart) ? opts.domainStart : null;
    let domainEnd = Number.isFinite(opts.domainEnd) ? opts.domainEnd : null;
    let totalBars = Number.isFinite(opts.totalBars) && opts.totalBars > 0 ? Math.floor(opts.totalBars) : 0;
    let exactMode = false;

    if (times && times.length > 0) {
      domainStart = Number(times[0]);
      domainEnd = Number(times[times.length - 1]);
      totalBars = times.length;
      exactMode = true;
    } else if (manifestEntry && Number(manifestEntry.nBars) > 0 && Number(manifestEntry.firstTs) > 0) {
      domainStart = Number(manifestEntry.firstTs);
      domainEnd = Number(manifestEntry.lastTs || manifestEntry.firstTs);
      if (tf === '1W') {
        totalBars = Math.max(1, Math.round((domainEnd - domainStart) / (7 * DAY_SEC)) + 1);
      } else {
        totalBars = Math.floor(Number(manifestEntry.nBars));
      }
    } else if (['4H', '1H', '15m'].includes(tf) && CRYPTO_INCEPTION[sym]) {
      domainStart = CRYPTO_INCEPTION[sym];
      domainEnd = Math.max(domainStart + barStepSec, nowSec);
      totalBars = Math.max(1, Math.floor((domainEnd - domainStart) / barStepSec));
      exactMode = true;
    }

    if (domainStart == null || domainEnd == null || totalBars <= 0) {
      return {
        sym, tf,
        exactMode: false,
        domainStart: 0, domainEnd: 0,
        totalBars: 0, coveredBars: 0, repeatBars: 0,
        pct: 0, repeatPct: 0,
        maxDepth: 0, avgDepth: 0,
        depthHist: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
        milestone: MILESTONES[0],
        merged: [],
        depthSegments: [],
        barCounts: null,
        passCount: intervals.length,
        yearsCovered: 0,
        yearsTotal: 0,
      };
    }

    if (intervals.length === 0) {
      const yearsTotal = +((Math.max(0, domainEnd - domainStart)) / (365.25 * DAY_SEC)).toFixed(1);
      return {
        sym, tf,
        exactMode,
        domainStart,
        domainEnd,
        totalBars,
        coveredBars: 0,
        repeatBars: 0,
        pct: 0,
        repeatPct: 0,
        maxDepth: 0,
        avgDepth: 0,
        depthHist: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
        milestone: MILESTONES[0],
        merged: [],
        depthSegments: [],
        barCounts: times ? new Uint16Array(times.length) : null,
        passCount: 0,
        yearsCovered: 0,
        yearsTotal,
      };
    }

    const domainUpper = domainEnd + barStepSec;
    const sweep = analyzeIntervals(intervals, {
      barStepSec,
      domainStart,
      domainEnd: domainUpper,
      inclusiveBar: true,
      mergeGapSec: tf === '1D' ? 4 * DAY_SEC : (tf === '1W' ? 8 * DAY_SEC : barStepSec * 2),
    });

    const depthHist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let coveredBars = 0;
    let repeatBars = 0;
    let maxDepth = sweep.maxDepth;
    let weightedBars = 0;
    let barCounts = null;

    if (times && times.length > 0) {
      const n = times.length;
      const diff = new Int32Array(n + 1);
      for (const raw of intervals) {
        if (!raw) continue;
        const s0 = Number(raw.startTs ?? raw.s);
        const e0 = Number(raw.endTs ?? raw.e);
        if (!Number.isFinite(s0) || !Number.isFinite(e0)) continue;
        const loTs = Math.min(s0, e0);
        const hiTs = Math.max(s0, e0);
        if (hiTs < times[0] || loTs > times[n - 1]) continue;
        const i0 = Math.min(n - 1, Math.max(0, lowerBound(times, loTs)));
        let i1 = upperBoundLe(times, hiTs);
        if (i1 < i0) i1 = i0;
        const w = Math.max(1, Math.min(99, Math.round(Number(raw.weight ?? raw.w) || 1)));
        diff[i0] += w;
        diff[i1 + 1] -= w;
      }
      barCounts = new Uint16Array(n);
      let acc = 0;
      maxDepth = 0;
      for (let i = 0; i < n; i++) {
        acc += diff[i];
        const c = acc > 0 ? Math.min(65535, acc) : 0;
        barCounts[i] = c;
        if (c > 0) {
          coveredBars++;
          weightedBars += c;
          if (c > maxDepth) maxDepth = c;
          if (c >= 2) repeatBars++;
          depthHist[depthToHeatLevel(c)]++;
        }
      }
    } else {
      const totalSpan = Math.max(barStepSec, domainUpper - domainStart);
      const covRatio = Math.min(1, sweep.totalCoveredSec / totalSpan);
      const repRatio = Math.min(covRatio, sweep.repeatSec / totalSpan);
      coveredBars = Math.min(totalBars, Math.round(covRatio * totalBars));
      repeatBars = Math.min(coveredBars, Math.round(repRatio * totalBars));
      weightedBars = (sweep.weightedSec / totalSpan) * totalBars;
      for (const seg of sweep.depthSegments) {
        const share = Math.max(0, (seg.endTs - seg.startTs) / totalSpan) * totalBars;
        depthHist[seg.level] += share;
      }
      for (let k = 1; k <= 5; k++) depthHist[k] = Math.round(depthHist[k]);
    }

    const pct = totalBars > 0 ? Math.min(100, +((coveredBars / totalBars) * 100).toFixed(4)) : 0;
    const repeatPct = coveredBars > 0 ? Math.min(100, +((repeatBars / coveredBars) * 100).toFixed(1)) : 0;
    const avgDepth = coveredBars > 0 ? +(weightedBars / coveredBars).toFixed(2) : 0;
    const yearsTotal = +((Math.max(0, domainEnd - domainStart)) / (365.25 * DAY_SEC)).toFixed(1);
    const yearsCovered = +(yearsTotal * (pct / 100)).toFixed(2);

    return {
      sym, tf,
      exactMode,
      domainStart,
      domainEnd,
      totalBars,
      coveredBars,
      repeatBars,
      pct,
      repeatPct,
      maxDepth,
      avgDepth,
      depthHist,
      milestone: milestoneFor(pct),
      merged: sweep.merged,
      depthSegments: sweep.depthSegments,
      barCounts,
      passCount: intervals.length,
      yearsCovered,
      yearsTotal,
    };
  }

  // ---- 3. 历史 DNA 双通道热力分桶（驱动顶栏迷你条 / 底边轨 / 图谱主轨）----
  // 双通道视觉编码：颜色深浅 = 桶内覆盖加权平均复盘次数 (avgDepth -> 1..5)，填充高度 = 该时段覆盖比例 (coveredRatio -> fillPct)；
  // 同时保留 maxDepth / maxLevel 供悬停提示展示局部重刷峰值，避免单个热点虚标整段区间。
  function buildDnaBuckets(coverage, bucketCount = 22) {
    const n = Math.max(4, Math.min(360, Math.floor(Number(bucketCount) || 22)));
    const out = new Array(n);
    const ds = Number(coverage?.domainStart) || 0;
    const de = Number(coverage?.domainEnd) || 0;
    const tfSec = TF_SEC[coverage?.tf] || DAY_SEC;
    const domEnd = Math.max(ds + tfSec, de + tfSec);
    const span = domEnd - ds;
    const step = span / n;

    for (let i = 0; i < n; i++) {
      out[i] = {
        i,
        startTs: Math.floor(ds + i * step),
        endTs: Math.floor(ds + (i + 1) * step),
        coveredSec: 0,
        coveredRatio: 0,
        fillPct: 0,
        maxDepth: 0,
        maxLevel: 0,
        weightedSec: 0,
        avgDepth: 0,
        level: 0,
        trainer: 0,
        manual: 0,
        crypto: 0,
        mark: 0,
      };
    }

    const segs = coverage?.depthSegments || [];
    if (!segs.length || !(span > 0)) return out;

    for (const seg of segs) {
      const a = Math.max(ds, seg.startTs);
      const b = Math.min(domEnd, seg.endTs);
      if (!(b > a)) continue;
      const bi0 = Math.max(0, Math.min(n - 1, Math.floor((a - ds) / step)));
      const bi1 = Math.max(0, Math.min(n - 1, Math.floor((b - ds - 1e-6) / step)));
      for (let bi = bi0; bi <= bi1; bi++) {
        const bk = out[bi];
        const ovA = Math.max(a, ds + bi * step);
        const ovB = Math.min(b, ds + (bi + 1) * step);
        const ov = Math.max(0, ovB - ovA);
        if (!(ov > 0)) continue;
        bk.coveredSec += ov;
        bk.weightedSec += ov * seg.depth;
        if (seg.depth > bk.maxDepth) bk.maxDepth = seg.depth;
        if (seg.trainer > bk.trainer) bk.trainer = seg.trainer;
        if (seg.manual > bk.manual) bk.manual = seg.manual;
        if (seg.crypto > bk.crypto) bk.crypto = seg.crypto;
        if (seg.mark > bk.mark) bk.mark = seg.mark;
      }
    }

    for (let i = 0; i < n; i++) {
      const bk = out[i];
      bk.coveredRatio = Math.min(1, +(bk.coveredSec / step).toFixed(3));
      bk.fillPct = bk.coveredSec > 0 ? Math.max(18, Math.round(bk.coveredRatio * 100)) : 0;
      bk.avgDepth = bk.coveredSec > 0 ? +(bk.weightedSec / bk.coveredSec).toFixed(2) : 0;
      bk.maxLevel = bk.maxDepth > 0 ? depthToHeatLevel(bk.maxDepth) : 0;
      bk.level = bk.avgDepth > 0 ? depthToHeatLevel(Math.max(1, Math.round(bk.avgDepth))) : 0;
    }
    return out;
  }

  // ---- 4. 未复盘空白盲区发现器 ----
  function findUncoveredGaps(coverage, opts = {}) {
    const tfSec = TF_SEC[coverage?.tf] || DAY_SEC;
    const ds = Number(coverage?.domainStart) || 0;
    const de = Number(coverage?.domainEnd) || 0;
    if (!(de > ds)) return [];
    const domEnd = de + tfSec;
    const minGapSec = Number.isFinite(opts.minGapSec)
      ? opts.minGapSec
      : (coverage.tf === '1D' ? 30 * DAY_SEC : (coverage.tf === '1W' ? 90 * DAY_SEC : tfSec * 80));
    const limit = Math.max(1, Math.min(20, Number(opts.limit) || 4));
    const merged = coverage.merged || [];
    const gaps = [];

    let cursor = ds;
    for (const seg of merged) {
      if (seg.startTs > cursor + minGapSec) {
        gaps.push({ startTs: cursor, endTs: seg.startTs, spanSec: seg.startTs - cursor });
      }
      if (seg.endTs > cursor) cursor = seg.endTs;
    }
    if (domEnd > cursor + minGapSec) {
      gaps.push({ startTs: cursor, endTs: domEnd, spanSec: domEnd - cursor });
    }

    const totalSpan = Math.max(tfSec, domEnd - ds);
    const totalBars = coverage.totalBars || 0;
    return gaps
      .sort((a, b) => b.spanSec - a.spanSec)
      .slice(0, limit)
      .map(g => {
        const share = g.spanSec / totalSpan;
        return {
          startTs: Math.floor(g.startTs),
          endTs: Math.floor(Math.min(de, g.endTs)),
          spanSec: Math.floor(g.spanSec),
          estBars: Math.max(1, Math.round(share * totalBars)),
          pctShare: +(share * 100).toFixed(1),
          startYmd: fmtYmdUtc(g.startTs),
          endYmd: fmtYmdUtc(Math.min(de, g.endTs)),
        };
      });
  }

  // ---- 5. 从 PracticeStore 历史存档自动回溯还原已练区间 ----
  function extractIntervalsFromSessions(sessions, opts = {}) {
    const minSteps = Number.isFinite(opts.minSteps) ? opts.minSteps : DEFAULT_MIN_STEPS;
    const manifestSyms = opts.manifest?.symbols || opts.manifestSymbols || {};
    const timesByKey = opts.timesByKey || {};
    const byKey = Object.create(null);

    const push = (sym, tf, item) => {
      const k = keyOf(sym, tf);
      if (!byKey[k]) byKey[k] = [];
      byKey[k].push(item);
    };

    for (const s of (sessions || [])) {
      if (!s || typeof s !== 'object') continue;
      if (s.cond === '进行中') continue;
      const steps = Math.max(0, Math.floor(Number(s.steps) || 0));
      if (steps < minSteps) continue;
      const startTs = Number(s.startTs);
      if (!Number.isFinite(startTs) || startTs <= 0) continue;

      if (s.mode === 'crypto_intraday') {
        const syms = Array.isArray(s.symbols) && s.symbols.length
          ? s.symbols
          : String(s.sym || '').split('+').filter(Boolean);
        if (!syms.length) continue;

        if (s.walk && typeof s.walk === 'object') {
          let anyWalk = false;
          for (const [wtf, segs] of Object.entries(s.walk)) {
            const sec = TF_SEC[wtf];
            if (!sec || !Array.isArray(segs)) continue;
            for (const seg of segs) {
              if (!Array.isArray(seg) || seg.length < 2) continue;
              const a = Number(seg[0]);
              const b = Number(seg[1]);
              if (!Number.isFinite(a) || !Number.isFinite(b) || !(b > a)) continue;
              let segStart;
              let segEnd;
              if ((b - a) >= sec) {
                segStart = a;
                segEnd = b - sec;
              } else if (b % sec === 0) {
                // 在高周期视图下完成了当前正在成型柱的收盘，按该根已闭合柱计 1 根
                segStart = b - sec;
                segEnd = b - sec;
              } else {
                continue;
              }
              anyWalk = true;
              for (const sym of syms) {
                push(sym, wtf, {
                  startTs: segStart,
                  endTs: segEnd,
                  source: 'crypto',
                  weight: 1,
                  sessionId: s.id,
                });
              }
            }
          }
          if (anyWalk) continue;
          // 存在显式 walk 对象但为空（如未闭合任何完整柱）时，不再退回整段跨度以免虚标
          continue;
        }

        const tf = String(s.tf || '1H');
        const stepSec = TF_SEC[tf];
        if (!stepSec) continue;
        const endTs = (Number.isFinite(s.endTs) && s.endTs >= startTs)
          ? Number(s.endTs)
          : (startTs + steps * stepSec);
        for (const sym of syms) {
          push(sym, tf, {
            startTs,
            endTs,
            source: 'crypto',
            weight: 1,
            sessionId: s.id,
          });
        }
        continue;
      }

      const sym = String(s.sym || '').trim();
      const tf = String(s.tf || '1D').trim();
      if (!sym || (tf !== '1D' && tf !== '1W')) continue;

      let endTs = Number.isFinite(s.endTs) && s.endTs >= startTs ? Number(s.endTs) : null;
      const maxReasonableSpan = tf === '1W'
        ? (Math.max(steps, 1) * 10 * DAY_SEC + 28 * DAY_SEC)
        : (Math.max(steps, 1) * 2.3 * DAY_SEC + 21 * DAY_SEC);
      if (endTs != null && steps > 0 && (endTs - startTs) > maxReasonableSpan) {
        endTs = null;
      }
      const k = keyOf(sym, tf);
      const exactTimes = timesByKey[k];
      if (endTs == null && exactTimes && exactTimes.length) {
        const i0 = Math.min(exactTimes.length - 1, Math.max(0, lowerBound(exactTimes, startTs)));
        const i1 = Math.min(exactTimes.length - 1, i0 + steps);
        endTs = Number(exactTimes[i1]);
      }
      if (endTs == null) {
        const man = manifestSyms[sym];
        let secPerBar = tf === '1W' ? 7 * DAY_SEC : 1.42 * DAY_SEC;
        if (man && man.nBars > 10 && man.lastTs > man.firstTs) {
          const est = (man.lastTs - man.firstTs) / (man.nBars - 1);
          if (tf === '1D') secPerBar = Math.max(DAY_SEC, Math.min(1.65 * DAY_SEC, est));
          else secPerBar = Math.max(6.8 * DAY_SEC, Math.min(7.5 * DAY_SEC, est * 5));
        }
        endTs = Math.round(startTs + steps * secPerBar);
      }

      push(sym, tf, {
        startTs,
        endTs,
        source: 'trainer',
        weight: 1,
        sessionId: s.id,
      });
    }

    return byKey;
  }

  // ---- 6. 手动复盘连续步进录制 + 手动补录持久化模型（CRDT 幂等同步友好）----
  function normalizeManualStore(raw) {
    const out = { v: 1, updatedAt: 0, passes: {}, deleted: {} };
    if (!raw || typeof raw !== 'object') return out;
    out.updatedAt = Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;

    if (raw.deleted && typeof raw.deleted === 'object') {
      for (const [id, ts] of Object.entries(raw.deleted)) {
        if (id && Number.isFinite(ts) && ts > 0) out.deleted[String(id)] = ts;
      }
    }

    if (raw.passes && typeof raw.passes === 'object') {
      for (const [k, list] of Object.entries(raw.passes)) {
        if (!k || !Array.isArray(list)) continue;
        const clean = [];
        const seen = new Set();
        for (const p of list) {
          if (!p || typeof p !== 'object') continue;
          const id = typeof p.id === 'string' && p.id ? p.id : '';
          const s = Number(p.s ?? p.startTs);
          const e = Number(p.e ?? p.endTs);
          if (!id || !Number.isFinite(s) || !Number.isFinite(e) || s <= 0 || e <= 0) continue;
          if (out.deleted[id] && out.deleted[id] >= (Number(p.u) || 0)) continue;
          if (seen.has(id)) continue;
          seen.add(id);
          clean.push({
            id,
            s: Math.min(s, e),
            e: Math.max(s, e),
            src: VALID_SOURCES.has(p.src || p.source) ? (p.src || p.source) : 'manual',
            w: Math.max(1, Math.min(99, Math.round(Number(p.w ?? p.weight) || 1))),
            u: Number.isFinite(p.u) ? p.u : out.updatedAt,
          });
        }
        if (clean.length) {
          clean.sort((a, b) => a.s - b.s || a.e - b.e);
          if (clean.length > MAX_PASSES_PER_KEY) {
            clean.splice(0, clean.length - MAX_PASSES_PER_KEY);
          }
          out.passes[k] = clean;
        }
      }
    }
    return out;
  }

  function makePassId(prefix = 'mp', now = Date.now()) {
    const r = Math.random().toString(36).slice(2, 7);
    return `${prefix}-${now.toString(36)}-${r}`;
  }

  // 仅当用户在连续步进/播放中推进（0 < nextTs - prevTs <= maxJumpSec）时延长当前 passId，
  // 从而彻底防止直接改日期框「一跳到结尾就显示 100%」掺水，并保留每次重刷的独立趟次计数！
  function recordManualStep(store, opts = {}) {
    const sym = String(opts.sym || '').trim();
    const tf = String(opts.tf || '1D').trim();
    const prevTs = Number(opts.prevTs);
    const nextTs = Number(opts.nextTs);
    const passId = String(opts.passId || '').trim();
    const now = Number.isFinite(opts.now) ? opts.now : Date.now();
    if (!sym || !tf || !passId || !Number.isFinite(prevTs) || !Number.isFinite(nextTs)) {
      return { recorded: false, reason: 'invalid' };
    }
    const delta = nextTs - prevTs;
    if (!(delta > 0)) return { recorded: false, reason: 'backward_or_same' };

    const barStepSec = TF_SEC[tf] || DAY_SEC;
    // 1D 需包容国庆/春节等 10~14 天休市跨度；日内按 maxJumpBars 限制
    const maxJumpBars = Number.isFinite(opts.maxJumpBars) ? opts.maxJumpBars : 5;
    const maxJumpSec = tf === '1D'
      ? Math.max(16 * DAY_SEC, maxJumpBars * 2.2 * DAY_SEC)
      : (tf === '1W' ? Math.max(28 * DAY_SEC, maxJumpBars * 8 * DAY_SEC) : barStepSec * Math.max(6, maxJumpBars + 1));
    if (delta > maxJumpSec) {
      return { recorded: false, reason: 'jump_too_large' };
    }

    const k = keyOf(sym, tf);
    if (!store.passes) store.passes = {};
    if (!store.passes[k]) store.passes[k] = [];
    const list = store.passes[k];
    const src = VALID_SOURCES.has(opts.source) ? opts.source : 'manual';

    let pass = list.find(p => p.id === passId);
    if (pass) {
      if (prevTs < pass.s) pass.s = prevTs;
      if (nextTs > pass.e) pass.e = nextTs;
      pass.u = now;
    } else {
      pass = { id: passId, s: prevTs, e: nextTs, src, w: 1, u: now };
      list.push(pass);
      if (list.length > MAX_PASSES_PER_KEY) list.shift();
    }
    store.updatedAt = Math.max(store.updatedAt || 0, now);
    return { recorded: true, pass, key: k };
  }

  function addManualBackfill(store, { sym, tf = '1D', startTs, endTs, count = 1, now = Date.now() }) {
    const s = Number(startTs);
    const e = Number(endTs);
    if (!sym || !tf || !Number.isFinite(s) || !Number.isFinite(e) || s <= 0 || e <= 0) return null;
    const k = keyOf(sym, tf);
    if (!store.passes) store.passes = {};
    if (!store.passes[k]) store.passes[k] = [];
    const pass = {
      id: makePassId('mk', now),
      s: Math.min(s, e),
      e: Math.max(s, e),
      src: 'mark',
      w: Math.max(1, Math.min(20, Math.round(Number(count) || 1))),
      u: now,
    };
    store.passes[k].push(pass);
    store.updatedAt = Math.max(store.updatedAt || 0, now);
    return pass;
  }

  function removeManualPass(store, sym, tf, passId, now = Date.now()) {
    const k = keyOf(sym, tf);
    const list = store?.passes?.[k];
    if (!Array.isArray(list)) return false;
    const before = list.length;
    store.passes[k] = list.filter(p => p.id !== passId);
    if (!store.passes[k].length) delete store.passes[k];
    if (!store.deleted) store.deleted = {};
    store.deleted[passId] = now;
    store.updatedAt = Math.max(store.updatedAt || 0, now);
    return store.passes[k]?.length !== before;
  }

  function clearManualSymbol(store, sym, tf = '1D', now = Date.now()) {
    const k = keyOf(sym, tf);
    const list = store?.passes?.[k];
    if (!Array.isArray(list) || !list.length) return 0;
    if (!store.deleted) store.deleted = {};
    for (const p of list) {
      if (p?.id) store.deleted[p.id] = now;
    }
    const n = list.length;
    delete store.passes[k];
    store.updatedAt = Math.max(store.updatedAt || 0, now);
    return n;
  }

  // CRDT 安全撤销清空：恢复被删 passes 并将 u 递增至大于旧墓碑时间戳，确保远端合并时撤销生效
  function restoreManualPasses(store, sym, tf = '1D', passes = [], now = Date.now()) {
    if (!store || !sym || !Array.isArray(passes) || !passes.length) return 0;
    const k = keyOf(sym, tf);
    if (!store.passes) store.passes = {};
    if (!Array.isArray(store.passes[k])) store.passes[k] = [];
    const existing = new Set(store.passes[k].map(p => p?.id));
    let restored = 0;
    for (const raw of passes) {
      if (!raw || !raw.id || existing.has(raw.id)) continue;
      const delTs = Number(store.deleted?.[raw.id]) || 0;
      const nextU = Math.max(now, delTs + 1, (Number(raw.u) || 0) + 1);
      if (store.deleted && raw.id in store.deleted) delete store.deleted[raw.id];
      store.passes[k].push({
        id: String(raw.id),
        s: Number(raw.s),
        e: Number(raw.e),
        src: VALID_SOURCES.has(raw.src) ? raw.src : 'manual',
        w: Math.max(1, Math.min(20, Math.round(Number(raw.w) || 1))),
        u: nextU,
      });
      existing.add(raw.id);
      restored++;
    }
    if (restored > 0) {
      store.passes[k].sort((a, b) => a.s - b.s || a.e - b.e);
      if (store.passes[k].length > MAX_PASSES_PER_KEY) {
        store.passes[k].splice(0, store.passes[k].length - MAX_PASSES_PER_KEY);
      }
      store.updatedAt = Math.max(store.updatedAt || 0, now);
    }
    return restored;
  }

  // CRDT 幂等双向并集合并：按 pass.id 去重取并集，永不因反复同步导致次数翻倍或数据丢失
  function mergeCoverageStores(localRaw, remoteRaw, now = Date.now()) {
    const local = normalizeManualStore(localRaw);
    const remote = normalizeManualStore(remoteRaw);
    const deleted = {};

    for (const srcDel of [local.deleted, remote.deleted]) {
      for (const [id, ts] of Object.entries(srcDel || {})) {
        if (!Number.isFinite(ts) || ts <= 0) continue;
        if (now - ts > DELETED_TTL_MS) continue;
        if (ts > (deleted[id] || 0)) deleted[id] = ts;
      }
    }

    const keys = new Set([...Object.keys(local.passes), ...Object.keys(remote.passes)]);
    const passes = {};
    let maxUpdatedAt = Math.max(local.updatedAt || 0, remote.updatedAt || 0);

    for (const k of keys) {
      const byId = new Map();
      for (const list of [local.passes[k] || [], remote.passes[k] || []]) {
        for (const p of list) {
          const delAt = deleted[p.id] || 0;
          if (delAt >= (p.u || 0)) continue;
          const prev = byId.get(p.id);
          if (!prev) {
            byId.set(p.id, { ...p });
          } else {
            byId.set(p.id, {
              id: p.id,
              s: Math.min(prev.s, p.s),
              e: Math.max(prev.e, p.e),
              src: (p.u || 0) >= (prev.u || 0) ? p.src : prev.src,
              w: Math.max(prev.w, p.w),
              u: Math.max(prev.u || 0, p.u || 0),
            });
          }
          if ((p.u || 0) > maxUpdatedAt) maxUpdatedAt = p.u || 0;
        }
      }
      const arr = [...byId.values()].sort((a, b) => a.s - b.s || a.e - b.e);
      if (arr.length > MAX_PASSES_PER_KEY) arr.splice(0, arr.length - MAX_PASSES_PER_KEY);
      if (arr.length) passes[k] = arr;
    }

    return { v: 1, updatedAt: maxUpdatedAt, passes, deleted };
  }

  // ---- 7. 全市场 / 核心池 / 市场分组总览聚合 ----
  function combineIntervals(sessionByKey, manualStore, opts = {}) {
    const includeTrainer = opts.includeTrainer !== false;
    const includeManual = opts.includeManual !== false;
    const out = Object.create(null);

    if (includeTrainer && sessionByKey) {
      for (const [k, list] of Object.entries(sessionByKey)) {
        out[k] = list.slice();
      }
    }
    if (includeManual && manualStore?.passes) {
      for (const [k, list] of Object.entries(manualStore.passes)) {
        if (!out[k]) out[k] = [];
        for (const p of list) {
          out[k].push({
            startTs: p.s,
            endTs: p.e,
            source: p.src || 'manual',
            weight: p.w || 1,
            passId: p.id,
          });
        }
      }
    }
    return out;
  }

  function aggregatePortfolioCoverage(opts = {}) {
    const manifestSyms = opts.manifest?.symbols || opts.manifestSymbols || {};
    const tf = opts.tf || '1D';
    const allSyms = Array.isArray(opts.symbols) && opts.symbols.length
      ? opts.symbols
      : Object.keys(manifestSyms);
    const coreSet = new Set(opts.coreSymbols || []);
    const marketGroups = opts.marketGroups || {};
    const timesByKey = opts.timesByKey || {};
    const sessions = opts.sessions || [];
    const manualStore = normalizeManualStore(opts.manualStore);
    const minSteps = Number.isFinite(opts.minSteps) ? opts.minSteps : DEFAULT_MIN_STEPS;

    const sessionByKey = extractIntervalsFromSessions(sessions, {
      minSteps,
      manifestSymbols: manifestSyms,
      timesByKey,
    });
    const mergedByKey = combineIntervals(sessionByKey, manualStore, opts);

    const bySymbol = Object.create(null);
    let allTotalBars = 0;
    let allCoveredBars = 0;
    let allRepeatBars = 0;
    let allTouched = 0;
    let allYearsCovered = 0;
    let allMaxDepth = 0;

    let coreTotalBars = 0;
    let coreCoveredBars = 0;
    let coreTouched = 0;
    let coreCount = 0;

    for (const sym of allSyms) {
      const k = keyOf(sym, tf);
      const cov = computeSymbolCoverage({
        sym,
        tf,
        intervals: mergedByKey[k] || [],
        times: timesByKey[k] || null,
        manifestEntry: manifestSyms[sym] || null,
      });
      bySymbol[sym] = cov;
      allTotalBars += cov.totalBars;
      allCoveredBars += cov.coveredBars;
      allRepeatBars += cov.repeatBars;
      allYearsCovered += cov.yearsCovered;
      if (cov.coveredBars > 0) allTouched++;
      if (cov.maxDepth > allMaxDepth) allMaxDepth = cov.maxDepth;

      if (coreSet.has(sym)) {
        coreCount++;
        coreTotalBars += cov.totalBars;
        coreCoveredBars += cov.coveredBars;
        if (cov.coveredBars > 0) coreTouched++;
      }
    }

    const byMarket = Object.create(null);
    for (const [mkt, syms] of Object.entries(marketGroups)) {
      let mTotal = 0;
      let mCov = 0;
      let mTouched = 0;
      let mCount = 0;
      for (const s of syms) {
        const c = bySymbol[s];
        if (!c) continue;
        mCount++;
        mTotal += c.totalBars;
        mCov += c.coveredBars;
        if (c.coveredBars > 0) mTouched++;
      }
      byMarket[mkt] = {
        market: mkt,
        count: mCount,
        touched: mTouched,
        totalBars: mTotal,
        coveredBars: mCov,
        pct: mTotal > 0 ? Math.min(100, +((mCov / mTotal) * 100).toFixed(4)) : 0,
      };
    }

    const allPct = allTotalBars > 0 ? Math.min(100, +((allCoveredBars / allTotalBars) * 100).toFixed(4)) : 0;
    const corePct = coreTotalBars > 0 ? Math.min(100, +((coreCoveredBars / coreTotalBars) * 100).toFixed(4)) : 0;

    return {
      tf,
      bySymbol,
      byMarket,
      mergedByKey,
      all: {
        count: allSyms.length,
        touched: allTouched,
        totalBars: allTotalBars,
        coveredBars: allCoveredBars,
        repeatBars: allRepeatBars,
        repeatPct: allCoveredBars > 0 ? +((allRepeatBars / allCoveredBars) * 100).toFixed(1) : 0,
        pct: allPct,
        yearsCovered: +allYearsCovered.toFixed(1),
        maxDepth: allMaxDepth,
        milestone: milestoneFor(allPct),
      },
      core: {
        count: coreCount,
        touched: coreTouched,
        totalBars: coreTotalBars,
        coveredBars: coreCoveredBars,
        pct: corePct,
        milestone: milestoneFor(corePct),
      },
    };
  }

  // ---- 8. 加密专属多周期（BTC/ETH/SOL × 4H/1H/15m）聚合 ----
  function aggregateCryptoCoverage(opts = {}) {
    const syms = Array.isArray(opts.symbols) && opts.symbols.length ? opts.symbols : ['BTC', 'ETH', 'SOL'];
    const tfs = Array.isArray(opts.tfs) && opts.tfs.length ? opts.tfs : ['4H', '1H', '15m'];
    const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
    const sessions = opts.sessions || [];
    const manualStore = normalizeManualStore(opts.manualStore);
    const minSteps = Number.isFinite(opts.minSteps) ? opts.minSteps : DEFAULT_MIN_STEPS;

    const sessionByKey = extractIntervalsFromSessions(sessions, { minSteps });
    const mergedByKey = combineIntervals(sessionByKey, manualStore, opts);

    const matrix = Object.create(null); // tf -> { bySymbol, totalBars, coveredBars, pct }
    for (const tf of tfs) {
      const bySymbol = Object.create(null);
      let tot = 0;
      let cov = 0;
      let rep = 0;
      let maxD = 0;
      for (const sym of syms) {
        const k = keyOf(sym, tf);
        const res = computeSymbolCoverage({
          sym,
          tf,
          intervals: mergedByKey[k] || [],
          nowSec,
        });
        bySymbol[sym] = res;
        tot += res.totalBars;
        cov += res.coveredBars;
        rep += res.repeatBars;
        if (res.maxDepth > maxD) maxD = res.maxDepth;
      }
      const pct = tot > 0 ? Math.min(100, +((cov / tot) * 100).toFixed(4)) : 0;
      matrix[tf] = {
        tf,
        bySymbol,
        totalBars: tot,
        coveredBars: cov,
        repeatBars: rep,
        maxDepth: maxD,
        pct,
        milestone: milestoneFor(pct),
      };
    }

    return { matrix, syms, tfs };
  }

  // 查询某个时间戳落在哪个深度段（供鼠标悬停实时展示精确复盘次数与来源明细）
  function queryDepthAt(coverage, ts) {
    const segs = coverage?.depthSegments;
    if (!Array.isArray(segs) || !segs.length || !Number.isFinite(ts)) {
      return { depth: 0, level: 0, trainer: 0, manual: 0, crypto: 0, mark: 0 };
    }
    let lo = 0;
    let hi = segs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const s = segs[mid];
      if (ts < s.startTs) hi = mid - 1;
      else if (ts >= s.endTs) lo = mid + 1;
      else return s;
    }
    return { depth: 0, level: 0, trainer: 0, manual: 0, crypto: 0, mark: 0 };
  }

  // 按轨道实际像素宽度自适应桶数量（避免窄屏下 120 格塌成亚像素看不清）
  function computeAdaptiveBucketCount(widthPx, opts = {}) {
    const min = Math.max(8, Math.floor(Number(opts.min) || 36));
    const max = Math.max(min, Math.floor(Number(opts.max) || 140));
    const pxPerCell = Math.max(2, Number(opts.pxPerCell) || 4.5);
    const w = Number(widthPx);
    if (!Number.isFinite(w) || w <= 0) return Math.min(max, 96);
    return Math.max(min, Math.min(max, Math.floor(w / pxPerCell)));
  }

  // 按像素边界计算零重叠年份刻度（首年左对齐、末年右对齐、中间年份居中）
  function computeYearTicks(domainStart, domainEnd, widthPx = 720, opts = {}) {
    const ds = Number(domainStart);
    const de = Number(domainEnd);
    if (!(de > ds)) return [];
    const w = Math.max(120, Number(widthPx) || 720);
    const labelW = Math.max(20, Number(opts.labelWidthPx) || 36);
    const pad = Math.max(4, Number(opts.minGapPx) || 14);
    const half = labelW / 2;
    const y0 = new Date(ds * 1000).getUTCFullYear();
    const y1 = new Date(de * 1000).getUTCFullYear();
    const span = de - ds;

    const ticks = [{ year: y0, pct: 0, align: 'start' }];
    if (y1 <= y0) return ticks;

    const totalYears = y1 - y0;
    const step = totalYears > 24 ? 5 : (totalYears > 14 ? 2 : 1);
    let prevRight = labelW;
    const rightLimit = w - labelW - pad;

    for (let y = y0 + 1; y < y1; y++) {
      if (step > 1 && (y - y0) % step !== 0) continue;
      const ts = Math.floor(Date.UTC(y, 0, 1) / 1000);
      const ratio = (ts - ds) / span;
      if (ratio <= 0 || ratio >= 1) continue;
      const x = ratio * w;
      if (x - half < prevRight + pad) continue;
      if (x + half > rightLimit) continue;
      prevRight = x + half;
      ticks.push({ year: y, pct: +(ratio * 100).toFixed(2), align: 'center' });
    }

    if (w >= labelW * 2 + pad && w - labelW >= prevRight + pad - 0.5) {
      ticks.push({ year: y1, pct: 100, align: 'end' });
    }
    return ticks;
  }

  // 计算补录区间占该品种全历史跨度的比例（用于超大跨度二次确认防误标 100%）
  function checkBackfillSpanRatio(startTs, endTs, domainStart, domainEnd) {
    const s = Number(startTs);
    const e = Number(endTs);
    const ds = Number(domainStart);
    const de = Number(domainEnd);
    if (!Number.isFinite(s) || !Number.isFinite(e) || !(de > ds)) return 0;
    const a = Math.max(ds, Math.min(s, e));
    const b = Math.min(de, Math.max(s, e));
    if (!(b >= a)) return 0;
    return Math.min(1, +((b - a) / (de - ds)).toFixed(4));
  }

  // ---- 9. 单品种复盘战绩与开平仓明细聚合引擎（全周期默认汇总 · 跨库去重 · 分批平仓合并 · 多币隔离） ----
  const ANALYTICS_TF_ORDER = ['1D', '1W', '4H', '1H', '15m'];

  function normalizeTickerSym(rawSym, rawSymbol) {
    const a = String(rawSym || '').trim();
    let base = '';
    if (a && !a.includes('+')) base = a.toUpperCase();
    else {
      const b = String(rawSymbol || '').trim();
      if (!b) return '';
      base = (b.includes('/') ? b.split('/')[0] : b).trim().toUpperCase();
    }
    if (!base) return '';
    return base.replace(/(?:\/)?(?:USDT|USDC|BUSD|PERP)$/i, m => (base.length > m.length ? '' : m));
  }

  function sessionSymbolsOf(s) {
    if (!s || typeof s !== 'object') return [];
    if (s.mode === 'crypto_intraday') {
      if (Array.isArray(s.symbols) && s.symbols.length) {
        return [...new Set(s.symbols.map(x => normalizeTickerSym(x)).filter(Boolean))];
      }
      return [...new Set(String(s.sym || '').split('+').map(x => normalizeTickerSym(x)).filter(Boolean))];
    }
    const sym = normalizeTickerSym(s.sym, s.symbol);
    return sym ? [sym] : [];
  }

  function tradeRecKeyOf(r, fallbackSym) {
    if (!r || typeof r !== 'object') return '';
    const sym = normalizeTickerSym(r.sym, r.symbol) || fallbackSym || '';
    return [
      sym,
      r.tf || '',
      r.pid ?? r.pos_id ?? '',
      r.side ?? '',
      r.entry_ts ?? r.entry_time ?? '',
      r.exit_ts ?? r.exit_time ?? '',
      r.ratio ?? 1,
      Number(r.pnl_u) || 0,
    ].join('|');
  }

  function tradePosKeyOf(r, fallbackSym) {
    const sym = normalizeTickerSym(r.sym, r.symbol) || fallbackSym || '';
    const explicitKey = r.pos_key || r.pos_id;
    if (explicitKey) return `${sym}|${explicitKey}`;
    if (r.pid == null) return `u:${tradeRecKeyOf(r, sym)}`;
    return [sym, r.pid, r.tf || '', r.entry_ts ?? r.entry_time ?? '', r.side || '多'].join('|');
  }

  function isFinalCloseLeg(r) {
    if (!r) return false;
    if (r.partial === true) return false;
    const ratio = Number(r.ratio);
    if (Number.isFinite(ratio) && ratio > 0 && ratio < 0.999) return false;
    return true;
  }

  function collectUniqueStrings(arr) {
    const out = [];
    const seen = new Set();
    for (const v of (arr || [])) {
      const s = String(v ?? '').trim();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  function extractTradeEntryTags(r) {
    if (!r || typeof r !== 'object') return [];
    const list = [];
    if (Array.isArray(r.review?.entryTags)) list.push(...r.review.entryTags);
    if (Array.isArray(r.review?.entry_tags)) list.push(...r.review.entry_tags);
    const t = r.tags;
    if (Array.isArray(t)) {
      list.push(...t);
    } else if (t && typeof t === 'object') {
      for (const k of ['entry', 'ma', 'kline', 'struct', 'mom', 'custom', 'pattern']) {
        if (Array.isArray(t[k])) list.push(...t[k]);
      }
    }
    return collectUniqueStrings(list);
  }

  function extractTradeExitTags(r) {
    if (!r || typeof r !== 'object') return [];
    const list = [];
    if (Array.isArray(r.review?.exitTags)) list.push(...r.review.exitTags);
    if (Array.isArray(r.review?.exit_tags)) list.push(...r.review.exit_tags);
    if (Array.isArray(r.tags?.exit)) list.push(...r.tags.exit);
    return collectUniqueStrings(list);
  }

  function finiteNumOrNull(v) {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function mergePositionLegs(legs, meta) {
    if (!Array.isArray(legs) || !legs.length) return null;
    const sorted = legs.slice().sort((a, b) => (Number(a.exit_ts) || 0) - (Number(b.exit_ts) || 0));
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    let pnlU = 0;
    let capital = 0;
    let addPnl = 0;
    let exitW = 0;
    let exitDen = 0;
    let r0 = null;
    let maxR = null;
    let holdBars = null;
    let closed = false;
    let reviewNote = '';
    let bestRevTs = -1;
    let bestTagLeg = null;

    for (const r of sorted) {
      const pnl = Number(r.pnl_u) || 0;
      const cap = Number(r.capital) || 0;
      pnlU += pnl;
      capital += cap;
      addPnl += Number(r.add_pnl) || 0;
      const epx = finiteNumOrNull(r.exit_price);
      const w = cap > 0 ? cap : (Number(r.ratio) > 0 ? Number(r.ratio) : 1);
      if (epx != null && epx > 0) { exitW += epx * w; exitDen += w; }
      const r0Val = finiteNumOrNull(r.r0);
      if (r0 == null && r0Val != null && r0Val > 0) r0 = r0Val;
      const mrVal = finiteNumOrNull(r.max_r);
      if (mrVal != null) maxR = maxR == null ? mrVal : Math.max(maxR, mrVal);
      const hbVal = finiteNumOrNull(r.hold_bars);
      if (hbVal != null && hbVal > 0) holdBars = holdBars == null ? hbVal : Math.max(holdBars, hbVal);
      if (isFinalCloseLeg(r)) closed = true;
      const revTs = Number(r.review?.updatedAt) || 0;
      if (revTs > 0 && revTs >= bestRevTs) {
        bestRevTs = revTs;
        bestTagLeg = r;
        if (r.review?.note) reviewNote = String(r.review.note).trim().slice(0, 240);
      } else {
        if (r.review?.note && !reviewNote) reviewNote = String(r.review.note).trim().slice(0, 240);
        if (!bestTagLeg && isFinalCloseLeg(r)) bestTagLeg = r;
      }
    }

    const refLeg = bestTagLeg || last;
    let entryTags = extractTradeEntryTags(refLeg);
    if (!entryTags.length) {
      for (const r of sorted) {
        const et = extractTradeEntryTags(r);
        if (et.length) { entryTags = et; break; }
      }
    }
    let exitTags = extractTradeExitTags(refLeg);
    if (!exitTags.length) {
      for (let i = sorted.length - 1; i >= 0; i--) {
        const xt = extractTradeExitTags(sorted[i]);
        if (xt.length) { exitTags = xt; break; }
      }
    }

    const lastRFinal = finiteNumOrNull(last.r_final);
    const rFinal = r0
      ? +(pnlU / r0).toFixed(2)
      : (lastRFinal != null ? +lastRFinal.toFixed(2) : null);
    const entryAvg = Number(first.entry) || 0;
    const exitAvg = exitDen > 0 ? +(exitW / exitDen).toPrecision(8) : (Number(last.exit_price) || 0);
    const entryTs = finiteNumOrNull(first.entry_ts);
    const exitTs = finiteNumOrNull(last.exit_ts);
    const entries = Array.isArray(first.entries) && first.entries.length ? first.entries : [];
    const adds = Math.max(0, Number(last.adds ?? first.adds) || Math.max(0, entries.length - 1));
    const tf = String(first.tf || meta.tf || '1D').trim();
    const sym = normalizeTickerSym(first.sym, first.symbol) || meta.sym || '';
    if (holdBars == null && entryTs != null && exitTs != null && exitTs > entryTs) {
      const stepSec = TF_SEC[tf] || DAY_SEC;
      holdBars = Math.max(1, Math.round((exitTs - entryTs) / stepSec));
    }

    return {
      uid: meta.sessionId != null ? `s:${meta.sessionId}:${tradePosKeyOf(first, sym)}` : `j:${tradePosKeyOf(first, sym)}`,
      sym,
      tf,
      source: meta.source, // 'trainer' | 'manual'
      mode: meta.mode || (['4H', '1H', '15m'].includes(tf) ? 'crypto_intraday' : 'trainer'),
      sessionId: meta.sessionId ?? null,
      sessionCond: meta.sessionCond || null,
      side: first.side === '空' ? '空' : '多',
      leverage: Math.max(1, Number(first.leverage) || 1),
      adds,
      closed,
      entryTs,
      exitTs,
      entryTime: String(first.entry_time || (entryTs ? fmtYmdUtc(entryTs) : '—')),
      exitTime: String(last.exit_time || (exitTs ? fmtYmdUtc(exitTs) : '—')),
      holdBars,
      entryAvg,
      exitAvg,
      capital: +capital.toFixed(2),
      pnlU: +pnlU.toFixed(2),
      pnlPct: capital > 0 ? +((pnlU / capital) * 100).toFixed(2) : 0,
      addPnl: +addPnl.toFixed(2),
      rFinal,
      maxR: maxR != null ? +maxR.toFixed(2) : null,
      exitReason: String(last.exit_reason || last.reason || '').trim(),
      entryTags,
      exitTags,
      reviewNote,
      exits: sorted.map(r => {
        const legExitTs = finiteNumOrNull(r.exit_ts);
        const legRFinal = finiteNumOrNull(r.r_final);
        return {
          exitTime: String(r.exit_time || (legExitTs != null ? fmtYmdUtc(legExitTs) : '—')),
          exitTs: legExitTs,
          exitPrice: Number(r.exit_price) || 0,
          ratio: Number(r.ratio) || 1,
          partial: !isFinalCloseLeg(r),
          capital: +(Number(r.capital) || 0).toFixed(2),
          pnlU: +(Number(r.pnl_u) || 0).toFixed(2),
          rFinal: legRFinal != null ? +legRFinal.toFixed(2) : null,
          reason: String(r.exit_reason || r.reason || '').trim(),
        };
      }),
    };
  }

  function computeMetricsForTrades(closedTrades, sessionCount, abortedSessionCount) {
    const chrono = (closedTrades || []).slice().sort((a, b) => (a.exitTs || 0) - (b.exitTs || 0) || (a.entryTs || 0) - (b.entryTs || 0));
    const tradeCount = chrono.length;
    let wins = 0;
    let losses = 0;
    let flats = 0;
    let longCount = 0;
    let longWins = 0;
    let shortCount = 0;
    let shortWins = 0;
    let totalPnl = 0;
    let grossWin = 0;
    let grossLoss = 0;
    let totalAddPnl = 0;
    let rSum = 0;
    let rCnt = 0;
    let maxRSum = 0;
    let maxRCnt = 0;
    let holdSum = 0;
    let holdCnt = 0;
    let maxWin = null;
    let maxLoss = null;
    const equityCurve = [{ i: 0, exitTs: null, pnlU: 0, cumPnl: 0 }];
    let cum = 0;

    for (let idx = 0; idx < chrono.length; idx++) {
      const p = chrono[idx];
      const pnl = Number(p.pnlU) || 0;
      totalPnl += pnl;
      totalAddPnl += Number(p.addPnl) || 0;
      cum += pnl;
      equityCurve.push({ i: idx + 1, exitTs: p.exitTs, pnlU: +pnl.toFixed(2), cumPnl: +cum.toFixed(2) });

      if (p.side === '空') {
        shortCount++;
        if (pnl > 0) shortWins++;
      } else {
        longCount++;
        if (pnl > 0) longWins++;
      }

      if (pnl > 0) {
        wins++;
        grossWin += pnl;
        maxWin = maxWin == null ? pnl : Math.max(maxWin, pnl);
      } else if (pnl < 0) {
        losses++;
        grossLoss += pnl;
        maxLoss = maxLoss == null ? pnl : Math.min(maxLoss, pnl);
      } else {
        flats++;
      }
      if (Number.isFinite(p.rFinal)) { rSum += p.rFinal; rCnt++; }
      if (Number.isFinite(p.maxR)) { maxRSum += p.maxR; maxRCnt++; }
      if (Number.isFinite(p.holdBars)) { holdSum += p.holdBars; holdCnt++; }
    }

    const winRate = tradeCount > 0 ? +((wins / tradeCount) * 100).toFixed(1) : null;
    const longWinRate = longCount > 0 ? +((longWins / longCount) * 100).toFixed(1) : null;
    const shortWinRate = shortCount > 0 ? +((shortWins / shortCount) * 100).toFixed(1) : null;
    const avgPnl = tradeCount > 0 ? +(totalPnl / tradeCount).toFixed(2) : null;
    const avgWin = wins > 0 ? +(grossWin / wins).toFixed(2) : null;
    const avgLoss = losses > 0 ? +(Math.abs(grossLoss) / losses).toFixed(2) : null;
    const payoffRatio = (avgWin != null && avgLoss != null && avgLoss > 0) ? +(avgWin / avgLoss).toFixed(2) : null;
    const profitFactor = grossLoss < 0 ? +(grossWin / Math.abs(grossLoss)).toFixed(2) : null;

    return {
      sessionCount,
      abortedSessionCount,
      tradeCount,
      wins,
      losses,
      flats,
      winRate,
      longCount,
      longWins,
      longWinRate,
      shortCount,
      shortWins,
      shortWinRate,
      totalPnl: +totalPnl.toFixed(2),
      grossWin: +grossWin.toFixed(2),
      grossLoss: +grossLoss.toFixed(2),
      totalAddPnl: +totalAddPnl.toFixed(2),
      avgPnl,
      avgWin,
      avgLoss,
      payoffRatio,
      profitFactor,
      maxWin: maxWin != null ? +maxWin.toFixed(2) : null,
      maxLoss: maxLoss != null ? +maxLoss.toFixed(2) : null,
      avgR: rCnt > 0 ? +(rSum / rCnt).toFixed(2) : null,
      avgMaxR: maxRCnt > 0 ? +(maxRSum / maxRCnt).toFixed(2) : null,
      avgHoldBars: holdCnt > 0 ? +(holdSum / holdCnt).toFixed(1) : null,
      equityCurve,
    };
  }

  /**
   * 汇总指定品种的复盘局记录、去重合并后的开平仓仓位与胜率/盈亏/R 倍数统计。
   * - 默认 tfFilter = 'ALL'（直接汇总该品种全周期全部复盘战绩）；
   * - 加密多币联练局严格只归集该单品种的交易与盈亏，不混算其他币种；
   * - 跳过「进行中/放弃/中断」局中的交易，且登记去重防经由 journal 回流。
   */
  function _buildSymbolAnalyticsBase(targetSym, sessions, journal) {
    const seenTradeIds = new Set();
    const seenRecKeys = new Set();
    const markSeen = (r, fbSym) => {
      if (r?.trade_id) seenTradeIds.add(String(r.trade_id));
      const rk = tradeRecKeyOf(r, fbSym);
      if (rk) seenRecKeys.add(rk);
    };
    const isSeen = (r, fbSym) => (r?.trade_id && seenTradeIds.has(String(r.trade_id))) || seenRecKeys.has(tradeRecKeyOf(r, fbSym));

    const allCompletedPositions = [];
    const allSessionRows = [];

    // 1) 遍历 PracticeStore 全部历史局（跳过进行中）
    for (const s of (sessions || [])) {
      if (!s || typeof s !== 'object') continue;
      const cond = String(s.cond || '完成');
      if (cond === '进行中') continue;

      const symsInSession = sessionSymbolsOf(s);
      if (!symsInSession.includes(targetSym)) continue;

      const isValidForStats = cond === '完成' || cond === '爆仓';
      const sTf = String(s.tf || (s.mode === 'crypto_intraday' ? '1H' : '1D')).trim();
      const sMode = s.mode === 'crypto_intraday' ? 'crypto_intraday' : 'trainer';
      const sGroups = new Map();

      for (const r of (Array.isArray(s.trades) ? s.trades : [])) {
        if (!r || typeof r !== 'object') continue;
        const rSym = normalizeTickerSym(r.sym, r.symbol) || (symsInSession.length === 1 ? symsInSession[0] : '');
        if (rSym !== targetSym) continue;
        if (!isValidForStats) {
          markSeen(r, targetSym);
          continue;
        }
        if (isSeen(r, targetSym)) continue;
        markSeen(r, targetSym);
        const pk = tradePosKeyOf(r, targetSym);
        if (!sGroups.has(pk)) sGroups.set(pk, []);
        sGroups.get(pk).push(r);
      }

      const sessionClosedTrades = [];
      for (const legs of sGroups.values()) {
        const pos = mergePositionLegs(legs, {
          sessionId: s.id ?? null,
          source: 'trainer',
          mode: sMode,
          sessionCond: cond,
          sym: targetSym,
          tf: sTf,
        });
        if (pos && pos.closed) {
          sessionClosedTrades.push(pos);
          allCompletedPositions.push(pos);
        }
      }
      sessionClosedTrades.sort((a, b) => (b.exitTs || 0) - (a.exitTs || 0));

      // 单品种局内盈亏：优先按该品种已完成仓位之和，避免多币联练局混入其他币种盈亏
      const isMultiSym = symsInSession.length > 1;
      let symPnl = 0;
      const sPnlNum = finiteNumOrNull(s.pnl);
      if (sessionClosedTrades.length > 0) {
        symPnl = +sessionClosedTrades.reduce((acc, t) => acc + t.pnlU, 0).toFixed(2);
      } else if (!isMultiSym && sPnlNum != null) {
        symPnl = +sPnlNum.toFixed(2);
      } else if (isMultiSym && Array.isArray(s.perSymbol)) {
        const ps = s.perSymbol.find(x => String(x?.sym || '').toUpperCase() === targetSym);
        const psPnl = finiteNumOrNull(ps?.pnl);
        if (psPnl != null) symPnl = +psPnl.toFixed(2);
      }

      const sWins = sessionClosedTrades.filter(t => t.pnlU > 0).length;
      const sCount = sessionClosedTrades.length;
      const rVals = sessionClosedTrades.map(t => t.rFinal).filter(Number.isFinite);
      const stepSec = TF_SEC[sTf] || DAY_SEC;
      const stepsCnt = Math.max(0, Math.floor(Number(s.steps) || 0));
      const startTs = finiteNumOrNull(s.startTs);
      const rawEndTs = finiteNumOrNull(s.endTs);
      let endTs = (rawEndTs != null && startTs != null && rawEndTs >= startTs) ? rawEndTs : null;
      if (endTs != null && startTs != null && stepsCnt > 0) {
        const maxReasonableSpan = sTf === '1W'
          ? (stepsCnt * 10 * DAY_SEC + 28 * DAY_SEC)
          : (sTf === '1D' ? (stepsCnt * 2.3 * DAY_SEC + 21 * DAY_SEC) : (stepsCnt * stepSec * 2 + 2 * stepSec));
        if ((endTs - startTs) > maxReasonableSpan) endTs = null;
      }
      if (endTs == null && startTs != null) {
        const estEnd = startTs + stepsCnt * stepSec;
        const maxTrExit = sessionClosedTrades.reduce((mx, t) => (Number.isFinite(t.exitTs) && t.exitTs > mx ? t.exitTs : mx), 0);
        endTs = Math.max(estEnd, maxTrExit || 0);
      }
      const ddNum = finiteNumOrNull(s.ddActual);

      allSessionRows.push({
        id: s.id ?? null,
        ts: Number(s.ts) || 0,
        mode: sMode,
        source: 'trainer',
        tf: sTf,
        isMultiSym,
        symbols: symsInSession,
        symLabel: symsInSession.join('+'),
        startTs,
        endTs,
        steps: stepsCnt,
        maxSteps: Math.max(0, Math.floor(Number(s.maxSteps) || stepsCnt)),
        cond,
        isValidForStats,
        endReason: String(s.endReason || cond),
        durSec: Math.max(0, Math.round(Number(s.durSec) || 0)),
        drill: String(s.drill || ''),
        desc: String(s.desc || ''),
        tradeCount: sCount,
        wins: sWins,
        winRate: sCount > 0 ? +((sWins / sCount) * 100).toFixed(1) : null,
        pnl: symPnl,
        avgR: rVals.length ? +(rVals.reduce((a, b) => a + b, 0) / rVals.length).toFixed(2) : null,
        ddActual: ddNum != null ? +ddNum.toFixed(1) : null,
        trades: sessionClosedTrades,
        raw: s,
      });
    }

    // 2) 遍历手动/自由复盘日志（仅收纳尚未在 PracticeStore 中出现过的记录）
    const journalGroups = new Map();
    for (const r of (journal || [])) {
      if (!r || typeof r !== 'object') continue;
      const rSym = normalizeTickerSym(r.sym, r.symbol);
      if (rSym !== targetSym) continue;
      if (isSeen(r, targetSym)) continue;
      markSeen(r, targetSym);
      const pk = tradePosKeyOf(r, targetSym);
      const gk = r.session_id != null ? `s:${r.session_id}:${pk}` : `j:${pk}`;
      if (!journalGroups.has(gk)) {
        journalGroups.set(gk, {
          meta: {
            sessionId: r.session_id ?? null,
            source: r.mode === 'trainer' ? 'trainer' : 'manual',
            mode: ['4H', '1H', '15m'].includes(String(r.tf || '')) ? 'crypto_intraday' : (r.mode === 'trainer' ? 'trainer' : 'manual'),
            sessionCond: null,
            sym: targetSym,
            tf: String(r.tf || '1D').trim(),
          },
          legs: [],
        });
      }
      journalGroups.get(gk).legs.push(r);
    }

    for (const { meta, legs } of journalGroups.values()) {
      const pos = mergePositionLegs(legs, meta);
      if (pos && pos.closed) allCompletedPositions.push(pos);
    }

    return { allCompletedPositions, allSessionRows };
  }

  function _projectSymbolAnalytics(targetSym, base, normTfFilter, normSrcFilter) {
    const { allCompletedPositions, allSessionRows } = base;

    // 3) 按来源口径过滤（与详情页顶部「全部 / 仅盲测 / 仅手动」严格联动）
    const srcMatch = src => normSrcFilter === 'all' || src === normSrcFilter;
    const srcTrades = allCompletedPositions.filter(p => srcMatch(p.source));
    const srcSessions = allSessionRows.filter(s => srcMatch(s.source));

    // 4) 统计各周期计数（供全部周期 / 单周期切换胶囊展示）
    const tfCounts = Object.create(null);
    const ensureTfCount = tf => {
      if (!tfCounts[tf]) tfCounts[tf] = { trades: 0, sessions: 0 };
      return tfCounts[tf];
    };
    for (const t of srcTrades) ensureTfCount(t.tf).trades++;
    for (const s of srcSessions) ensureTfCount(s.tf).sessions++;

    const availableTfs = Object.keys(tfCounts).sort((a, b) => {
      const ia = ANALYTICS_TF_ORDER.indexOf(a);
      const ib = ANALYTICS_TF_ORDER.indexOf(b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return a.localeCompare(b);
    });

    // 5) 应用周期过滤并排序输出
    const filteredTrades = (normTfFilter === 'ALL' ? srcTrades : srcTrades.filter(t => t.tf === normTfFilter))
      .slice()
      .sort((a, b) => (b.exitTs || 0) - (a.exitTs || 0) || (b.entryTs || 0) - (a.entryTs || 0));

    const filteredSessions = (normTfFilter === 'ALL' ? srcSessions : srcSessions.filter(s => s.tf === normTfFilter))
      .slice()
      .sort((a, b) => (b.ts || 0) - (a.ts || 0) || (Number(b.id) || 0) - (Number(a.id) || 0));

    const validSessions = filteredSessions.filter(s => s.isValidForStats);
    const abortedSessions = filteredSessions.filter(s => !s.isValidForStats);
    const summary = computeMetricsForTrades(filteredTrades, validSessions.length, abortedSessions.length);

    return {
      sym: targetSym,
      tfFilter: normTfFilter,
      sourceFilter: normSrcFilter,
      tfCounts,
      availableTfs,
      summary,
      trades: filteredTrades,
      sessions: filteredSessions,
    };
  }

  function computeSymbolReplayAnalytics({
    sym,
    sessions = [],
    journal = [],
    tfFilter = 'ALL',
    sourceFilter = 'all',
  } = {}) {
    const targetSym = String(sym || '').trim().toUpperCase();
    const normTfFilter = (tfFilter && tfFilter !== 'ALL' && TF_SEC[tfFilter]) ? tfFilter : 'ALL';
    const normSrcFilter = (sourceFilter === 'trainer' || sourceFilter === 'manual') ? sourceFilter : 'all';

    if (!targetSym) {
      return {
        sym: '',
        tfFilter: normTfFilter,
        sourceFilter: normSrcFilter,
        tfCounts: {},
        availableTfs: [],
        summary: computeMetricsForTrades([], 0, 0),
        trades: [],
        sessions: [],
      };
    }

    const base = _buildSymbolAnalyticsBase(targetSym, sessions, journal);
    return _projectSymbolAnalytics(targetSym, base, normTfFilter, normSrcFilter);
  }

  /**
   * 一次 O(S+J) 预分区索引，按品种懒构建基础仓位并按 (sym, tfFilter, sourceFilter) 缓存战绩聚合结果，
   * 与 computeSymbolReplayAnalytics 保持 100% 逐字段等价，避免在详情页/切换周期时重复全量扫描 sessions 与 journal。
   */
  function createAnalyticsIndex(sessions = [], journal = []) {
    const sessionsBySym = new Map();
    for (const s of (sessions || [])) {
      if (!s || typeof s !== 'object') continue;
      if (String(s.cond || '完成') === '进行中') continue;
      const syms = sessionSymbolsOf(s);
      for (let i = 0; i < syms.length; i++) {
        const k = syms[i];
        let arr = sessionsBySym.get(k);
        if (!arr) { arr = []; sessionsBySym.set(k, arr); }
        arr.push(s);
      }
    }

    const journalBySym = new Map();
    for (const r of (journal || [])) {
      if (!r || typeof r !== 'object') continue;
      const k = normalizeTickerSym(r.sym, r.symbol);
      if (!k) continue;
      let arr = journalBySym.get(k);
      if (!arr) { arr = []; journalBySym.set(k, arr); }
      arr.push(r);
    }

    const baseCache = new Map();
    const resultCache = new Map();

    function get(sym, { tfFilter = 'ALL', sourceFilter = 'all' } = {}) {
      const targetSym = String(sym || '').trim().toUpperCase();
      const normTfFilter = (tfFilter && tfFilter !== 'ALL' && TF_SEC[tfFilter]) ? tfFilter : 'ALL';
      const normSrcFilter = (sourceFilter === 'trainer' || sourceFilter === 'manual') ? sourceFilter : 'all';

      if (!targetSym) {
        return {
          sym: '',
          tfFilter: normTfFilter,
          sourceFilter: normSrcFilter,
          tfCounts: {},
          availableTfs: [],
          summary: computeMetricsForTrades([], 0, 0),
          trades: [],
          sessions: [],
        };
      }

      const rk = `${targetSym}|${normTfFilter}|${normSrcFilter}`;
      const hit = resultCache.get(rk);
      if (hit) return hit;

      let base = baseCache.get(targetSym);
      if (!base) {
        base = _buildSymbolAnalyticsBase(
          targetSym,
          sessionsBySym.get(targetSym) || [],
          journalBySym.get(targetSym) || []
        );
        baseCache.set(targetSym, base);
      }
      const res = _projectSymbolAnalytics(targetSym, base, normTfFilter, normSrcFilter);
      resultCache.set(rk, res);
      return res;
    }

    function symbols() {
      const set = new Set(sessionsBySym.keys());
      for (const k of journalBySym.keys()) set.add(k);
      return [...set];
    }

    return { get, symbols };
  }

  return {
    DAY_SEC,
    TF_SEC,
    CRYPTO_INCEPTION,
    HEAT_LEVELS,
    MILESTONES,
    DEFAULT_MIN_STEPS,
    depthToHeatLevel,
    milestoneFor,
    keyOf,
    parseKey,
    fmtYmdUtc,
    analyzeIntervals,
    computeSymbolCoverage,
    buildDnaBuckets,
    findUncoveredGaps,
    extractIntervalsFromSessions,
    normalizeManualStore,
    makePassId,
    recordManualStep,
    addManualBackfill,
    removeManualPass,
    clearManualSymbol,
    restoreManualPasses,
    mergeCoverageStores,
    combineIntervals,
    aggregatePortfolioCoverage,
    aggregateCryptoCoverage,
    queryDepthAt,
    computeAdaptiveBucketCount,
    computeYearTicks,
    checkBackfillSpanRatio,
    computeSymbolReplayAnalytics,
    createAnalyticsIndex,
  };
});
