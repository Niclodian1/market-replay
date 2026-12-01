// js/25-struct-core.js — 全模式图表结构标注 + 因果特征提取 + 前向走势统计引擎（纯计算, UMD）
// 支持 4 大结构:
//   1) trendline : 趋势线（上升支撑线 / 下降压力线 / 水平关键位）
//   2) zone      : 区间结构（蓄势 / 箱体震荡 / 上涨趋势中继 / 下跌中继）
//   3) triangle  : 三角形（两条趋势线组成的上升/下降/对称/楔形收敛）
//   4) kline     : 裸K强势K线（光头光脚阳线 / 光头光脚阴线 / 看涨Pinbar / 看跌Pinbar）
// 设计铁律:
//   - 特征提取严格因果（仅读取 <= evalIdx 的历史 K 线，零未来函数）；
//   - 盲测模式 (blind=true) 绝对禁止读取/返回未来走势；复盘模式严格截断至 cutoffTime；
//   - 导出 AI 研究数据包自带完整特征、局部 OHLCV 窗口与前向统计，开箱即用。
(function (root) {
  'use strict';

  const VERSION = 'struct-annotator/1';
  const SCHEMA_VERSION = 1;
  const MAX_ANNOTATIONS = 2000;
  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  const TYPES = ['trendline', 'zone', 'triangle', 'kline'];
  const TYPE_LABELS = {
    trendline: '趋势线',
    zone: '区间结构',
    triangle: '三角形',
    kline: '裸K',
  };

  const SUBTYPES = {
    trendline: [
      { id: 'up_support', label: '上升趋势线' },
      { id: 'down_resist', label: '下降趋势线' },
      { id: 'horizontal', label: '水平关键位' },
    ],
    zone: [
      { id: 'buildup', label: '蓄势' },
      { id: 'box', label: '箱体震荡' },
      { id: 'uptrend_relay', label: '上涨中继' },
      { id: 'downtrend_relay', label: '下跌中继' },
    ],
    triangle: [
      { id: 'ascending', label: '上升三角' },
      { id: 'descending', label: '下降三角' },
      { id: 'symmetrical', label: '对称三角' },
      { id: 'wedge_rising', label: '上升楔形' },
      { id: 'wedge_falling', label: '下降楔形' },
      { id: 'expanding', label: '扩散喇叭' },
    ],
    kline: [
      { id: 'marubozu_bull', label: '光头光脚阳' },
      { id: 'marubozu_bear', label: '光头光脚阴' },
      { id: 'pinbar_bull', label: '看涨Pinbar' },
      { id: 'pinbar_bear', label: '看跌Pinbar' },
    ],
  };

  const SUBTYPE_DEFAULT_DIR = {
    trendline: { up_support: 1, down_resist: -1, horizontal: 0 },
    zone: { buildup: 0, box: 0, uptrend_relay: 1, downtrend_relay: -1 },
    triangle: { ascending: 1, descending: -1, symmetrical: 0, wedge_rising: -1, wedge_falling: 1, expanding: 0 },
    kline: { marubozu_bull: 1, marubozu_bear: -1, pinbar_bull: 1, pinbar_bear: -1 },
  };

  const SUBTYPE_MAP = Object.create(null);
  for (const t of TYPES) {
    SUBTYPE_MAP[t] = Object.create(null);
    for (const s of SUBTYPES[t]) SUBTYPE_MAP[t][s.id] = s.label;
  }

  const QUALITIES = [
    { id: 'A', label: 'A 经典' },
    { id: 'B', label: 'B 标准' },
    { id: 'C', label: 'C 勉强' },
    { id: 'neg', label: '反例' },
  ];
  const QUALITY_IDS = new Set(QUALITIES.map(q => q.id));
  const COLLECTION_MODES = new Set(['normal_hindsight', 'replay_causal', 'practice_blind']);
  const SNAP_MODES = ['auto_extreme', 'close', 'free'];
  const KLINE_HORIZONS = [1, 2, 3, 5];
  const STRUCT_HORIZONS = [3, 5, 10, 20];

  const r2 = v => (Number.isFinite(v) ? +v.toFixed(2) : null);
  const r3 = v => (Number.isFinite(v) ? +v.toFixed(3) : null);
  const r4 = v => (Number.isFinite(v) ? +v.toFixed(4) : null);
  const r6 = v => (Number.isFinite(v) ? +Number(v).toPrecision(7) : null);
  const ratio = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b > 0 ? a / b : null);

  function mean(arr) {
    if (!arr || !arr.length) return null;
    let s = 0, c = 0;
    for (let i = 0; i < arr.length; i++) {
      if (Number.isFinite(arr[i])) { s += arr[i]; c++; }
    }
    return c ? s / c : null;
  }

  function median(arr) {
    const xs = arr.filter(Number.isFinite).sort((a, b) => a - b);
    if (!xs.length) return null;
    const m = xs.length >> 1;
    return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
  }

  function normBar(b, rawIdx, volFallback) {
    if (!b || typeof b !== 'object') return null;
    let time, open, high, low, close, volume;
    if (Array.isArray(b)) {
      if (b.length < 5) return null;
      time = +b[0]; open = +b[1]; high = +b[2]; low = +b[3]; close = +b[4];
      volume = b[5] != null && b[5] !== '' ? +b[5] : (volFallback != null ? +volFallback : null);
    } else {
      time = +b.time; open = +b.open; high = +b.high; low = +b.low; close = +b.close;
      volume = b.volume != null && b.volume !== '' ? +b.volume : (volFallback != null ? +volFallback : null);
    }
    if (!Number.isFinite(time) || !Number.isFinite(open) || !Number.isFinite(high) ||
        !Number.isFinite(low) || !Number.isFinite(close)) return null;
    if (!(open > 0 && high > 0 && low > 0 && close > 0)) return null;
    if (high < low || high < Math.max(open, close) || low > Math.min(open, close)) return null;
    const volClean = Number.isFinite(volume) && volume >= 0 ? volume : null;
    return { _rawIdx: rawIdx, time, open, high, low, close, volume: volClean };
  }

  // 清洗 K 线数组并合并外部 parallel volumes，时间戳严格递增去重（保留最新有效行）
  function sanitizeBars(rawBars, rawVols) {
    if (!Array.isArray(rawBars)) return [];
    const hasVols = Array.isArray(rawVols);
    const out = [];
    for (let i = 0; i < rawBars.length; i++) {
      const nb = normBar(rawBars[i], i, hasVols ? rawVols[i] : null);
      if (!nb) continue;
      if (out.length) {
        const prev = out[out.length - 1];
        if (nb.time === prev.time) { out[out.length - 1] = nb; continue; }
        if (nb.time < prev.time) continue;
      }
      out.push(nb);
    }
    return out;
  }

  function findBarByTime(bars, ts) {
    if (!bars || !bars.length || !Number.isFinite(ts)) return -1;
    let lo = 0, hi = bars.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const mt = bars[mid].time;
      if (mt === ts) return mid;
      if (mt < ts) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  }

  // 严格因果指标计算（索引 i 仅使用 <= i 的数据）
  function computeIndicators(bars) {
    const n = bars.length;
    const tr = new Array(n).fill(0);
    const trPct = new Array(n).fill(0);
    const atr14 = new Array(n).fill(null);
    const atr60Pct = new Array(n).fill(null);
    const ma20 = new Array(n).fill(null);
    const ma60 = new Array(n).fill(null);
    const ma120 = new Array(n).fill(null);

    let s14 = 0, s60p = 0, c20 = 0, c60 = 0, c120 = 0;
    for (let i = 0; i < n; i++) {
      const b = bars[i];
      tr[i] = i === 0
        ? (b.high - b.low)
        : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close));
      trPct[i] = b.close > 0 ? tr[i] / b.close : 0;

      s14 += tr[i];
      if (i >= 14) s14 -= tr[i - 14];
      atr14[i] = i >= 13 ? s14 / 14 : (i >= 3 ? s14 / (i + 1) : (tr[i] || b.close * 0.02));

      s60p += trPct[i];
      if (i >= 60) s60p -= trPct[i - 60];
      atr60Pct[i] = i >= 59 ? s60p / 60 : (i >= 13 ? s60p / (i + 1) : (trPct[i] || 0.02));

      c20 += b.close; if (i >= 20) c20 -= bars[i - 20].close;
      if (i >= 19) ma20[i] = c20 / 20;

      c60 += b.close; if (i >= 60) c60 -= bars[i - 60].close;
      if (i >= 59) ma60[i] = c60 / 60;

      c120 += b.close; if (i >= 120) c120 -= bars[i - 120].close;
      if (i >= 119) ma120[i] = c120 / 120;
    }
    return { tr, trPct, atr14, atr60Pct, ma20, ma60, ma120 };
  }

  function volRatioAt(bars, idx, lookback) {
    const cur = bars[idx]?.volume;
    if (!(cur > 0) || idx < lookback) return null;
    let sum = 0, cnt = 0;
    for (let k = idx - lookback; k < idx; k++) {
      const v = bars[k].volume;
      if (Number.isFinite(v) && v >= 0) { sum += v; cnt++; }
    }
    if (cnt < Math.min(lookback, 5) || !(sum > 0)) return null;
    return cur / (sum / cnt);
  }

  // 严格因果公共上下文特征（仅访问 <= evalIdx）
  function commonContext(bars, evalIdx, ind) {
    const b = bars[evalIdx];
    const a14 = ind.atr14[evalIdx] || (b.close * 0.02);
    const a60p = ind.atr60Pct[evalIdx] || 0.02;
    const m20 = ind.ma20[evalIdx];
    const m60 = ind.ma60[evalIdx];
    const m120 = ind.ma120[evalIdx];

    const slopeOf = (arr, w) => {
      if (evalIdx < w || arr[evalIdx] == null || arr[evalIdx - w] == null || !(a14 > 0)) return null;
      return (arr[evalIdx] - arr[evalIdx - w]) / (w * a14);
    };
    const retOf = w => {
      if (evalIdx < w || !(bars[evalIdx - w].close > 0)) return null;
      return (b.close / bars[evalIdx - w].close - 1) * 100;
    };
    const posInWin = w => {
      const a = Math.max(0, evalIdx - w + 1);
      let hi = -Infinity, lo = Infinity;
      for (let k = a; k <= evalIdx; k++) {
        if (bars[k].high > hi) hi = bars[k].high;
        if (bars[k].low < lo) lo = bars[k].low;
      }
      return hi > lo ? (b.close - lo) / (hi - lo) : 0.5;
    };

    let maAlignment = 'unknown';
    if (m20 != null && m60 != null && m120 != null) {
      if (m20 > m60 && m60 > m120) maAlignment = 'bull_stack';
      else if (m20 < m60 && m60 < m120) maAlignment = 'bear_stack';
      else maAlignment = 'tangled';
    } else if (m20 != null && m60 != null) {
      maAlignment = m20 >= m60 ? 'bull_partial' : 'bear_partial';
    }

    return {
      evalClose: r6(b.close),
      atr14: r6(a14),
      atr14Pct: r2(b.close > 0 ? (a14 / b.close) * 100 : null),
      atr60Pct: r2(a60p * 100),
      distMa20Atr: m20 != null ? r2((b.close - m20) / a14) : null,
      distMa60Atr: m60 != null ? r2((b.close - m60) / a14) : null,
      distMa120Atr: m120 != null ? r2((b.close - m120) / a14) : null,
      ma20SlopeAtr: r3(slopeOf(ind.ma20, 5)),
      ma60SlopeAtr: r3(slopeOf(ind.ma60, 10)),
      ma120SlopeAtr: r3(slopeOf(ind.ma120, 20)),
      maAlignment,
      ret5Pct: r2(retOf(5)),
      ret20Pct: r2(retOf(20)),
      ret60Pct: r2(retOf(60)),
      pos20: r3(posInWin(20)),
      pos60: r3(posInWin(60)),
      volRatio20: r2(volRatioAt(bars, evalIdx, 20)),
    };
  }

  // ---- 1. 磁吸锚点工具 ----
  function snapAnchor(bars, barIdx, rawPrice, snapMode = 'auto_extreme') {
    if (!bars || barIdx < 0 || barIdx >= bars.length) return null;
    const b = bars[barIdx];
    const p = Number(rawPrice);
    let price = b.close;
    let snap = 'close';
    if (snapMode === 'free' && Number.isFinite(p) && p > 0) {
      price = p;
      snap = 'free';
    } else if (snapMode === 'high') {
      price = b.high; snap = 'high';
    } else if (snapMode === 'low') {
      price = b.low; snap = 'low';
    } else if (snapMode === 'close') {
      price = b.close; snap = 'close';
    } else {
      // auto_extreme: 根据鼠标纵坐标就近吸附到当根最高/最低极值
      const mid = (b.high + b.low) / 2;
      if (Number.isFinite(p) && p >= mid) { price = b.high; snap = 'high'; }
      else { price = b.low; snap = 'low'; }
    }
    return {
      time: b.time,
      barIdx,
      rawIdx: b._rawIdx,
      price,
      snap,
    };
  }

  // 在给定区间内严格因果计算某锚点的局部高低分型显著度（绝不读取 > maxIdx 的 K 线）
  function swingProminence(bars, idx, role, maxIdx) {
    const b = bars[idx];
    if (!b) return { left: 0, right: 0 };
    const isHigh = role === 'high';
    let left = 0, right = 0;
    for (let k = idx - 1; k >= Math.max(0, idx - 25); k--) {
      if (isHigh ? bars[k].high <= b.high : bars[k].low >= b.low) left++; else break;
    }
    for (let k = idx + 1; k <= Math.min(maxIdx, idx + 25); k++) {
      if (isHigh ? bars[k].high <= b.high : bars[k].low >= b.low) right++; else break;
    }
    return { left, right };
  }

  // 按时间线性求直线在时刻 t 的价格（免疫周末/停牌断档）
  function linePriceAtTime(p1, p2, t) {
    if (!p1 || !p2 || !Number.isFinite(t)) return null;
    const dt = p2.time - p1.time;
    if (dt === 0) return p2.price;
    return p1.price + ((p2.price - p1.price) * (t - p1.time)) / dt;
  }

  // ---- 2. 自动分类器：裸K & 三角形 ----
  function classifyKline(bars, idx, ind) {
    const b = bars[idx];
    if (!b) return { subtype: 'marubozu_bull', confidence: 'low', expectedDir: 1 };
    const rng = Math.max(1e-12, b.high - b.low);
    const body = Math.abs(b.close - b.open);
    const upWick = b.high - Math.max(b.open, b.close);
    const loWick = Math.min(b.open, b.close) - b.low;
    const bodyR = body / rng;
    const upR = upWick / rng;
    const loR = loWick / rng;
    const bull = b.close >= b.open;

    if (loR >= 0.55 && upR <= 0.25 && bodyR <= 0.38) {
      return { subtype: 'pinbar_bull', confidence: loR >= 0.65 ? 'high' : 'medium', expectedDir: 1 };
    }
    if (upR >= 0.55 && loR <= 0.25 && bodyR <= 0.38) {
      return { subtype: 'pinbar_bear', confidence: upR >= 0.65 ? 'high' : 'medium', expectedDir: -1 };
    }
    if (bull && bodyR >= 0.72 && upR <= 0.18 && loR <= 0.18) {
      return { subtype: 'marubozu_bull', confidence: bodyR >= 0.85 ? 'high' : 'medium', expectedDir: 1 };
    }
    if (!bull && bodyR >= 0.72 && upR <= 0.18 && loR <= 0.18) {
      return { subtype: 'marubozu_bear', confidence: bodyR >= 0.85 ? 'high' : 'medium', expectedDir: -1 };
    }
    // 软回退：优先按最长影线 vs 实体方向给出合理建议
    if (loR >= 0.48 && loR > upR * 1.8) return { subtype: 'pinbar_bull', confidence: 'low', expectedDir: 1 };
    if (upR >= 0.48 && upR > loR * 1.8) return { subtype: 'pinbar_bear', confidence: 'low', expectedDir: -1 };
    return { subtype: bull ? 'marubozu_bull' : 'marubozu_bear', confidence: 'low', expectedDir: bull ? 1 : -1 };
  }

  function classifyTriangle(uSlopeAtr, lSlopeAtr, compressionRatio = null) {
    if (Number.isFinite(compressionRatio) && compressionRatio > 1.05) {
      return { subtype: 'expanding', expectedDir: 0 };
    }
    const FLAT = 0.045;
    if (Math.abs(uSlopeAtr) <= FLAT && lSlopeAtr > 0.02) return { subtype: 'ascending', expectedDir: 1 };
    if (Math.abs(lSlopeAtr) <= FLAT && uSlopeAtr < -0.02) return { subtype: 'descending', expectedDir: -1 };
    if (uSlopeAtr < -0.02 && lSlopeAtr > 0.02) return { subtype: 'symmetrical', expectedDir: 0 };
    if (uSlopeAtr > 0.02 && lSlopeAtr > uSlopeAtr) return { subtype: 'wedge_rising', expectedDir: -1 };
    if (lSlopeAtr < -0.02 && uSlopeAtr < lSlopeAtr) return { subtype: 'wedge_falling', expectedDir: 1 };
    return { subtype: 'symmetrical', expectedDir: 0 };
  }

  function classifyTrendline(p1, p2, atrRef, spanBars) {
    const slopeAtr = (p2.price - p1.price) / (Math.max(1, spanBars) * Math.max(1e-12, atrRef));
    if (Math.abs(slopeAtr) <= 0.03) return { subtype: 'horizontal', expectedDir: 0 };
    if (slopeAtr > 0) return { subtype: 'up_support', expectedDir: 1 };
    return { subtype: 'down_resist', expectedDir: -1 };
  }

  // ---- 3. 四大结构严格因果特征提取器（绝不访问 > evalIdx） ----
  function extractTrendlineFeatures(bars, rawP1, rawP2, ind) {
    const i1 = findBarByTime(bars, rawP1.time);
    const i2 = findBarByTime(bars, rawP2.time);
    if (i1 < 0 || i2 < 0 || i1 === i2) return null;
    const p1 = i1 < i2 ? { ...rawP1, barIdx: i1 } : { ...rawP2, barIdx: i2 };
    const p2 = i1 < i2 ? { ...rawP2, barIdx: i2 } : { ...rawP1, barIdx: i1 };
    const evalIdx = p2.barIdx;
    const spanBars = p2.barIdx - p1.barIdx;
    const a14 = ind.atr14[evalIdx] || (bars[evalIdx].close * 0.02);
    const slopeAtrPerBar = (p2.price - p1.price) / (spanBars * a14);
    const slopePctPerBar = p1.price > 0 ? ((p2.price / p1.price - 1) * 100) / spanBars : null;

    const tol = 0.25 * a14;
    let touchCount = 0;
    let closeAbove = 0, closeBelow = 0;
    let maxDevAtr = 0;
    const touchTimes = [];
    for (let k = p1.barIdx; k <= evalIdx; k++) {
      const lp = linePriceAtTime(p1, p2, bars[k].time);
      const bk = bars[k];
      const dHi = Math.abs(bk.high - lp);
      const dLo = Math.abs(bk.low - lp);
      if (Math.min(dHi, dLo) <= tol || (bk.low <= lp && bk.high >= lp)) {
        touchCount++;
        touchTimes.push(bk.time);
      }
      if (bk.close > lp) closeAbove++; else if (bk.close < lp) closeBelow++;
      const dev = Math.abs(bk.close - lp) / a14;
      if (dev > maxDevAtr) maxDevAtr = dev;
    }
    const isSupportLike = p1.snap === 'low' || p2.snap === 'low' || closeAbove >= closeBelow;
    const closeViolations = isSupportLike ? closeBelow : closeAbove;
    const role = isSupportLike ? 'low' : 'high';
    const sw1 = swingProminence(bars, p1.barIdx, role, evalIdx);
    const sw2 = swingProminence(bars, p2.barIdx, role, evalIdx);
    const auto = classifyTrendline(p1, p2, a14, spanBars);
    const lineAtEval = p2.price;
    const distCloseAtr = (bars[evalIdx].close - lineAtEval) / a14;

    return {
      startIdx: p1.barIdx,
      endIdx: evalIdx,
      startTime: p1.time,
      endTime: p2.time,
      anchors: {
        p1: { time: p1.time, price: r6(p1.price), snap: p1.snap || 'free' },
        p2: { time: p2.time, price: r6(p2.price), snap: p2.snap || 'free' },
      },
      autoSubtype: auto.subtype,
      autoExpectedDir: auto.expectedDir,
      features: {
        spanBars,
        slopeAtrPerBar: r4(slopeAtrPerBar),
        slopePctPerBar: r4(slopePctPerBar),
        touchCount,
        touchDensity: r3(touchCount / Math.max(1, spanBars + 1)),
        closeViolations,
        isSupportLike,
        p1SwingLeft: sw1.left,
        p1SwingRight: sw1.right,
        p2SwingLeft: sw2.left,
        p2SwingRight: sw2.right,
        maxDevAtr: r2(maxDevAtr),
        linePriceAtEval: r6(lineAtEval),
        distCloseToLineAtr: r2(distCloseAtr),
        ...commonContext(bars, evalIdx, ind),
      },
      extra: { touchTimes: touchTimes.slice(0, 12) },
    };
  }

  function extractZoneFeatures(bars, rawStartTime, rawEndTime, ind, customBounds) {
    const ia = findBarByTime(bars, rawStartTime);
    const ib = findBarByTime(bars, rawEndTime);
    if (ia < 0 || ib < 0) return null;
    const a = Math.min(ia, ib);
    const b = Math.max(ia, ib);
    if (b - a < 1) return null;
    const len = b - a + 1;
    const a14 = ind.atr14[b] || (bars[b].close * 0.02);
    const Apct = (a > 0 ? ind.atr60Pct[a - 1] : ind.atr60Pct[b]) || 0.02;

    let h1 = -Infinity, h2 = -Infinity, h1Idx = -1;
    let l1 = Infinity, l2 = Infinity, l1Idx = -1;
    let cHi = -Infinity, cLo = Infinity, bHi = -Infinity, bLo = Infinity;
    let sumBody = 0, maxBody = 0, sumTrPct = 0, maxTrPct = 0;
    for (let k = a; k <= b; k++) {
      const bk = bars[k];
      if (bk.high > h1) { h2 = h1; h1 = bk.high; h1Idx = k; }
      else if (bk.high > h2) h2 = bk.high;
      if (bk.low < l1) { l2 = l1; l1 = bk.low; l1Idx = k; }
      else if (bk.low < l2) l2 = bk.low;
      if (bk.close > cHi) cHi = bk.close;
      if (bk.close < cLo) cLo = bk.close;
      const top = Math.max(bk.open, bk.close);
      const bot = Math.min(bk.open, bk.close);
      if (top > bHi) bHi = top;
      if (bot < bLo) bLo = bot;
      const bp = bk.close > 0 ? Math.abs(bk.close - bk.open) / bk.close : 0;
      sumBody += bp;
      if (bp > maxBody) maxBody = bp;
      const tp = ind.trPct[k] || 0;
      sumTrPct += tp;
      if (tp > maxTrPct) maxTrPct = tp;
    }

    // 严格至多忽略 1 根极端插针 K 线得到核心边界
    let hCore = h1, lCore = l1;
    if (len >= 6) {
      if (h1Idx === l1Idx) { hCore = h2; lCore = l2; }
      else if (h2 - l1 <= h1 - l2) { hCore = h2; lCore = l1; }
      else { hCore = h1; lCore = l2; }
    }
    const hBox = Number.isFinite(customBounds?.hBox) && customBounds.hBox > 0 ? customBounds.hBox : hCore;
    const lBox = Number.isFinite(customBounds?.lBox) && customBounds.lBox > 0 && customBounds.lBox < hBox ? customBounds.lBox : lCore;

    const mid = (cHi + cLo) / 2 || bars[b].close || 1;
    const half = Math.max(1, Math.floor(len / 2));
    let s1 = 0, s2 = 0, tr1 = 0, tr2 = 0;
    const vol1 = [], vol2 = [];
    for (let k = a; k < a + half; k++) {
      s1 += bars[k].close; tr1 += ind.tr[k];
      if (bars[k].volume != null) vol1.push(bars[k].volume);
    }
    for (let k = b - half + 1; k <= b; k++) {
      s2 += bars[k].close; tr2 += ind.tr[k];
      if (bars[k].volume != null) vol2.push(bars[k].volume);
    }
    const driftAtr60 = Math.abs(s2 / half - s1 / half) / mid / Apct;
    const netEndAtr60 = Math.abs(bars[b].close - bars[a].close) / mid / Apct;
    const trSecondHalfRatio = tr1 > 0 ? (tr2 / half) / (tr1 / half) : null;
    const v1m = mean(vol1), v2m = mean(vol2);
    const volSecondHalfRatio = v1m > 0 && v2m != null ? v2m / v1m : null;
    const closePosInBox = hBox > lBox ? (bars[b].close - lBox) / (hBox - lBox) : 0.5;

    // 区间之前的趋势脉冲与整理回撤深度（区分「上涨中继 / 蓄势 / 纯横盘箱体」）
    const pre20Idx = Math.max(0, a - 20);
    const pre60Idx = Math.max(0, a - 60);
    const priorRet20Pct = a > pre20Idx && bars[pre20Idx].close > 0 ? (bars[a].close / bars[pre20Idx].close - 1) * 100 : null;
    const priorRet60Pct = a > pre60Idx && bars[pre60Idx].close > 0 ? (bars[a].close / bars[pre60Idx].close - 1) * 100 : null;
    let preLo = Infinity, preHi = -Infinity;
    for (let k = Math.max(0, a - 30); k <= a; k++) {
      if (bars[k].low < preLo) preLo = bars[k].low;
      if (bars[k].high > preHi) preHi = bars[k].high;
    }
    const priorMove = preHi > preLo ? preHi - preLo : 0;
    const priorImpulseAtr = a14 > 0 ? priorMove / a14 : null;
    const retraceOfPriorMovePct = priorMove > 0 ? ((h1 - l1) / priorMove) * 100 : null;

    // 自动推荐子类型
    let autoSubtype = 'box';
    let autoExpectedDir = 0;
    if (priorRet20Pct != null && priorRet20Pct >= 8 && closePosInBox >= 0.55) {
      autoSubtype = closePosInBox >= 0.72 && (trSecondHalfRatio == null || trSecondHalfRatio <= 0.9) ? 'buildup' : 'uptrend_relay';
      autoExpectedDir = 1;
    } else if (priorRet20Pct != null && priorRet20Pct <= -8 && closePosInBox <= 0.45) {
      autoSubtype = 'downtrend_relay';
      autoExpectedDir = -1;
    } else if ((trSecondHalfRatio != null && trSecondHalfRatio <= 0.8) && (closePosInBox >= 0.72 || closePosInBox <= 0.28)) {
      autoSubtype = 'buildup';
      autoExpectedDir = closePosInBox >= 0.72 ? 1 : -1;
    }

    return {
      startIdx: a,
      endIdx: b,
      startTime: bars[a].time,
      endTime: bars[b].time,
      anchors: {
        startTime: bars[a].time,
        endTime: bars[b].time,
        hBox: r6(hBox),
        lBox: r6(lBox),
        hFull: r6(h1),
        lFull: r6(l1),
      },
      autoSubtype,
      autoExpectedDir,
      features: {
        bars: len,
        hBox: r6(hBox),
        lBox: r6(lBox),
        hFull: r6(h1),
        lFull: r6(l1),
        boxPct: r2(((hBox - lBox) / mid) * 100),
        boxAtr14: r2((hBox - lBox) / a14),
        boxAtr60: r2((hBox - lBox) / mid / Apct),
        fullBoxAtr60: r2((h1 - l1) / mid / Apct),
        closeSpanPct: r2(((cHi - cLo) / mid) * 100),
        closeSpanAtr60: r2((cHi - cLo) / mid / Apct),
        bodySpanAtr60: r2((bHi - bLo) / mid / Apct),
        meanBodyAtr60: r2((sumBody / len) / Apct),
        maxBodyAtr60: r2(maxBody / Apct),
        meanTrAtr60: r2((sumTrPct / len) / Apct),
        maxBarAtr60: r2(maxTrPct / Apct),
        driftAtr60: r2(driftAtr60),
        netEndAtr60: r2(netEndAtr60),
        trSecondHalfRatio: r2(trSecondHalfRatio),
        volSecondHalfRatio: r2(volSecondHalfRatio),
        closePosInBox: r3(closePosInBox),
        priorRet20Pct: r2(priorRet20Pct),
        priorRet60Pct: r2(priorRet60Pct),
        priorImpulseAtr: r2(priorImpulseAtr),
        retraceOfPriorMovePct: r1(retraceOfPriorMovePct),
        ...commonContext(bars, b, ind),
      },
    };
  }
  function r1(v) { return Number.isFinite(v) ? +v.toFixed(1) : null; }

  function normalizeLinePair(bars, lA1, lA2, lB1, lB2) {
    const normLine = (p1, p2) => {
      const i1 = findBarByTime(bars, p1.time);
      const i2 = findBarByTime(bars, p2.time);
      if (i1 < 0 || i2 < 0 || i1 === i2) return null;
      return i1 < i2
        ? [{ ...p1, barIdx: i1 }, { ...p2, barIdx: i2 }]
        : [{ ...p2, barIdx: i2 }, { ...p1, barIdx: i1 }];
    };
    const A = normLine(lA1, lA2);
    const B = normLine(lB1, lB2);
    if (!A || !B) return null;
    const tMid = (Math.max(A[0].time, B[0].time) + Math.min(A[1].time, B[1].time)) / 2;
    const pA = linePriceAtTime(A[0], A[1], tMid);
    const pB = linePriceAtTime(B[0], B[1], tMid);
    if (pA == null || pB == null || Math.abs(pA - pB) < 1e-12) return null;
    return pA >= pB ? { upper: A, lower: B } : { upper: B, lower: A };
  }

  function extractTriangleFeatures(bars, rawLineA, rawLineB, ind) {
    if (!rawLineA || !rawLineB) return null;
    const pair = normalizeLinePair(bars, rawLineA[0], rawLineA[1], rawLineB[0], rawLineB[1]);
    if (!pair) return null;
    const { upper, lower } = pair;
    const startIdx = Math.min(upper[0].barIdx, lower[0].barIdx);
    const endIdx = Math.max(upper[1].barIdx, lower[1].barIdx);
    if (endIdx <= startIdx) return null;
    const spanBars = endIdx - startIdx + 1;
    const a14 = ind.atr14[endIdx] || (bars[endIdx].close * 0.02);

    const uSpan = Math.max(1, upper[1].barIdx - upper[0].barIdx);
    const lSpan = Math.max(1, lower[1].barIdx - lower[0].barIdx);
    const uSlopeAtr = (upper[1].price - upper[0].price) / (uSpan * a14);
    const lSlopeAtr = (lower[1].price - lower[0].price) / (lSpan * a14);
    const uSlopeTime = (upper[1].price - upper[0].price) / (upper[1].time - upper[0].time);
    const lSlopeTime = (lower[1].price - lower[0].price) / (lower[1].time - lower[0].time);

    const tStart = bars[startIdx].time;
    const tEnd = bars[endIdx].time;
    const uStart = linePriceAtTime(upper[0], upper[1], tStart);
    const lStart = linePriceAtTime(lower[0], lower[1], tStart);
    const uEnd = linePriceAtTime(upper[0], upper[1], tEnd);
    const lEnd = linePriceAtTime(lower[0], lower[1], tEnd);
    // 严格校验两条边在标注区间 [tStart, tEnd] 内未相交（交叉几何直接拒绝）
    if (uStart == null || lStart == null || uEnd == null || lEnd == null) return null;
    if (!(uStart > lStart + 1e-12) || !(uEnd > lEnd + 1e-12)) return null;
    const widthStart = uStart - lStart;
    const widthEnd = uEnd - lEnd;
    const midPx = (uEnd + lEnd) / 2 || bars[endIdx].close || 1;
    const compressionRatio = widthEnd / widthStart;

    // 仅当真正收敛（上边斜率 < 下边斜率）时计算前向交点 Apex，避免负距离或回溯交点
    let apexTime = null, apexPrice = null, barsToApex = null, apexProgressPct = null;
    const dSlope = uSlopeTime - lSlopeTime;
    const avgBarSec = spanBars > 1 ? (tEnd - tStart) / (spanBars - 1) : 86400;
    if (dSlope < -1e-18) {
      const tX = (lower[0].price - upper[0].price + uSlopeTime * upper[0].time - lSlopeTime * lower[0].time) / dSlope;
      if (Number.isFinite(tX) && tX > tEnd) {
        apexTime = Math.round(tX);
        apexPrice = linePriceAtTime(upper[0], upper[1], tX);
        barsToApex = (tX - tEnd) / Math.max(1, avgBarSec);
        apexProgressPct = Math.min(100, Math.max(0, ((tEnd - tStart) / (tX - tStart)) * 100));
      }
    }

    // 扫描上下沿触碰次数 + 前后半段波幅/量能收缩比
    const tol = 0.25 * a14;
    let upperTouches = 0, lowerTouches = 0, violations = 0;
    const half = Math.max(1, Math.floor(spanBars / 2));
    let tr1 = 0, tr2 = 0;
    const vol1 = [], vol2 = [];
    for (let k = startIdx; k <= endIdx; k++) {
      const bk = bars[k];
      const up = linePriceAtTime(upper[0], upper[1], bk.time);
      const lo = linePriceAtTime(lower[0], lower[1], bk.time);
      if (Math.abs(bk.high - up) <= tol || (bk.high >= up && bk.low <= up)) upperTouches++;
      if (Math.abs(bk.low - lo) <= tol || (bk.low <= lo && bk.high >= lo)) lowerTouches++;
      if (bk.close > up + tol || bk.close < lo - tol) violations++;
      if (k < startIdx + half) { tr1 += ind.tr[k]; if (bk.volume != null) vol1.push(bk.volume); }
      if (k >= endIdx - half + 1) { tr2 += ind.tr[k]; if (bk.volume != null) vol2.push(bk.volume); }
    }
    const trSecondHalfRatio = tr1 > 0 ? (tr2 / half) / (tr1 / half) : null;
    const v1m = mean(vol1), v2m = mean(vol2);
    const volSecondHalfRatio = v1m > 0 && v2m != null ? v2m / v1m : null;
    const closePosInTriangle = uEnd > lEnd ? (bars[endIdx].close - lEnd) / (uEnd - lEnd) : 0.5;
    const auto = classifyTriangle(uSlopeAtr, lSlopeAtr, compressionRatio);

    return {
      startIdx,
      endIdx,
      startTime: tStart,
      endTime: tEnd,
      anchors: {
        upper: [
          { time: upper[0].time, price: r6(upper[0].price), snap: upper[0].snap || 'high' },
          { time: upper[1].time, price: r6(upper[1].price), snap: upper[1].snap || 'high' },
        ],
        lower: [
          { time: lower[0].time, price: r6(lower[0].price), snap: lower[0].snap || 'low' },
          { time: lower[1].time, price: r6(lower[1].price), snap: lower[1].snap || 'low' },
        ],
      },
      autoSubtype: auto.subtype,
      autoExpectedDir: auto.expectedDir,
      features: {
        bars: spanBars,
        upperSlopeAtr: r4(uSlopeAtr),
        lowerSlopeAtr: r4(lSlopeAtr),
        upperTouches,
        lowerTouches,
        violations,
        widthStartPct: r2((widthStart / midPx) * 100),
        widthEndPct: r2((widthEnd / midPx) * 100),
        widthStartAtr: r2(widthStart / a14),
        widthEndAtr: r2(widthEnd / a14),
        compressionRatio: r3(compressionRatio),
        converging: widthEnd < widthStart,
        apexTime,
        apexPrice: r6(apexPrice),
        barsToApex: r1(barsToApex),
        apexProgressPct: r1(apexProgressPct),
        trSecondHalfRatio: r2(trSecondHalfRatio),
        volSecondHalfRatio: r2(volSecondHalfRatio),
        closePosInTriangle: r3(closePosInTriangle),
        ...commonContext(bars, endIdx, ind),
      },
    };
  }

  function extractKlineFeatures(bars, rawTime, ind) {
    const idx = findBarByTime(bars, rawTime);
    if (idx < 0) return null;
    const b = bars[idx];
    const a14 = ind.atr14[idx] || (b.close * 0.02);
    const a60p = ind.atr60Pct[idx] || 0.02;
    const rng = Math.max(1e-12, b.high - b.low);
    const body = Math.abs(b.close - b.open);
    const upWick = b.high - Math.max(b.open, b.close);
    const loWick = Math.min(b.open, b.close) - b.low;
    const dir = b.close >= b.open ? 1 : -1;
    const prev = idx > 0 ? bars[idx - 1] : null;
    const prevBodyTop = prev ? Math.max(prev.open, prev.close) : null;
    const prevBodyBot = prev ? Math.min(prev.open, prev.close) : null;
    const curBodyTop = Math.max(b.open, b.close);
    const curBodyBot = Math.min(b.open, b.close);
    const engulfsPrev = !!(prev && curBodyTop >= prevBodyTop && curBodyBot <= prevBodyBot && body > Math.abs(prev.close - prev.open));
    const insidePrev = !!(prev && b.high <= prev.high && b.low >= prev.low);

    // 扫流动性检测（Pinbar 核心辨识指标：是否跌破前 N 根低点后收回 / 刺穿前 N 根高点后回落）
    const sweepCheck = w => {
      if (idx < 2) return { sweepLow: false, sweepHigh: false };
      let hi = -Infinity, lo = Infinity;
      for (let k = Math.max(0, idx - w); k < idx; k++) {
        if (bars[k].high > hi) hi = bars[k].high;
        if (bars[k].low < lo) lo = bars[k].low;
      }
      return {
        sweepLow: b.low < lo && b.close > lo,
        sweepHigh: b.high > hi && b.close < hi,
      };
    };
    const sw5 = sweepCheck(5);
    const sw20 = sweepCheck(20);

    // 前置连续同向根数（用于判断超跌/连涨后裸K反转 vs 顺势启动）
    let priorConsec = 0;
    if (idx >= 1) {
      const pDir = bars[idx - 1].close >= bars[idx - 1].open ? 1 : -1;
      for (let k = idx - 1; k >= Math.max(0, idx - 12); k--) {
        const kd = bars[k].close >= bars[k].open ? 1 : -1;
        if (kd === pDir) priorConsec += pDir; else break;
      }
    }
    const prior3BarRetPct = idx >= 3 && bars[idx - 3].close > 0
      ? ((bars[idx - 1].close / bars[idx - 3].close) - 1) * 100
      : null;

    const m20 = ind.ma20[idx];
    const touchingMa20 = m20 != null && b.low <= m20 && b.high >= m20;
    const auto = classifyKline(bars, idx, ind);

    return {
      startIdx: idx,
      endIdx: idx,
      startTime: b.time,
      endTime: b.time,
      anchors: {
        time: b.time,
        open: r6(b.open),
        high: r6(b.high),
        low: r6(b.low),
        close: r6(b.close),
      },
      autoSubtype: auto.subtype,
      autoExpectedDir: auto.expectedDir,
      autoConfidence: auto.confidence,
      features: {
        barDir: dir,
        rangePct: r2(b.low > 0 ? (rng / b.low) * 100 : null),
        bodyPct: r2(b.open > 0 ? (body / b.open) * 100 : null),
        bodyToRange: r3(body / rng),
        upperWickToRange: r3(upWick / rng),
        lowerWickToRange: r3(loWick / rng),
        upperWickToBody: body > 1e-12 ? r2(upWick / body) : null,
        lowerWickToBody: body > 1e-12 ? r2(loWick / body) : null,
        closePosInBar: r3((b.close - b.low) / rng),
        bodyAtr14: r2(body / a14),
        rangeAtr14: r2(rng / a14),
        bodyAtr60: r2((body / b.close) / a60p),
        rangeAtr60: r2((rng / b.close) / a60p),
        gapPct: prev && prev.close > 0 ? r2(((b.open - prev.close) / prev.close) * 100) : null,
        volRatio5: r2(volRatioAt(bars, idx, 5)),
        engulfsPrev,
        insidePrev,
        sweepPrev5Low: sw5.sweepLow,
        sweepPrev5High: sw5.sweepHigh,
        sweepPrev20Low: sw20.sweepLow,
        sweepPrev20High: sw20.sweepHigh,
        touchingMa20,
        priorConsecDirBars: priorConsec,
        prior3BarRetPct: r2(prior3BarRetPct),
        ...commonContext(bars, idx, ind),
      },
    };
  }

  // 截取严格因果的局部 OHLCV 窗口，确保 AI 导出包跨品种自包含、可自由派生新特征
  function extractLocalBars(bars, startIdx, endIdx, preBars = 12, maxTotal = 42) {
    if (!bars || !bars.length || startIdx < 0 || endIdx < startIdx) return [];
    const from = Math.max(0, Math.min(startIdx - preBars, endIdx - maxTotal + 1));
    const clampedFrom = Math.max(from, endIdx - maxTotal + 1);
    const out = [];
    for (let k = clampedFrom; k <= endIdx; k++) {
      const b = bars[k];
      out.push([b.time, r6(b.open), r6(b.high), r6(b.low), r6(b.close), b.volume != null ? Math.round(b.volume * 100) / 100 : null]);
    }
    return out;
  }

  // ---- 4. 结构前向走势评估引擎（严守盲测隔离与复盘截断） ----
  function evalKlineOutcome(bars, idx, ind, record, maxIdx) {
    const sig = bars[idx];
    const a14 = ind.atr14[idx] || (sig.close * 0.02);
    const sub = record.subtype || '';
    const inferredDir = sub.endsWith('_bear') ? -1 : (sub.endsWith('_bull') ? 1 : (sig.close >= sig.open ? 1 : -1));
    const dir = record.expectedDir === 1 || record.expectedDir === -1 ? record.expectedDir : inferredDir;
    const entry = sig.close;
    const stop = dir === 1 ? sig.low : sig.high;
    const risk = (entry - stop) * dir;
    const availAfter = Math.max(0, maxIdx - idx);

    if (availAfter === 0) {
      return {
        status: 'open_end',
        kind: 'kline',
        evalDir: dir,
        entryPrice: r6(entry),
        stopRef: r6(stop),
        observedBars: 0,
        horizons: {},
        consecSameDirBars: 0,
        moveClass: '待观察',
      };
    }

    // 计算 +1, +2, +3, +5 根短线表现
    const horizons = {};
    for (const h of KLINE_HORIZONS) {
      const endK = Math.min(maxIdx, idx + h);
      const obs = endK - idx;
      if (obs <= 0) continue;
      let mfe = 0, mae = 0;
      let brokeExtreme = false, failedStop = false;
      for (let k = idx + 1; k <= endK; k++) {
        const bk = bars[k];
        const fav = dir === 1 ? (bk.high - entry) : (entry - bk.low);
        const adv = dir === 1 ? (entry - bk.low) : (bk.high - entry);
        if (fav > mfe) mfe = fav;
        if (adv > mae) mae = adv;
        if (dir === 1 ? bk.high > sig.high : bk.low < sig.low) brokeExtreme = true;
        if (dir === 1 ? bk.low < stop : bk.high > stop) failedStop = true;
      }
      const closeAt = bars[endK].close;
      const retRaw = ((closeAt - entry) / entry) * 100;
      const dirRet = retRaw * dir;
      const retAtr = ((closeAt - entry) * dir) / a14;
      const sameDir = dirRet > 0;
      const entryObj = {
        horizon: h,
        observed: obs,
        resolved: obs === h,
        retPct: r2(retRaw),
        dirRetPct: r2(dirRet),
        dirRetAtr: r2(retAtr),
        sameDir,
        mfePct: r2((mfe / entry) * 100),
        maePct: r2((mae / entry) * 100),
        mfeAtr: r2(mfe / a14),
        maeAtr: r2(mae / a14),
        mfeR: risk > 0 ? r2(mfe / risk) : null,
        maeR: risk > 0 ? r2(mae / risk) : null,
        brokeSignalExtreme: brokeExtreme,
        failedSignalStop: failedStop,
      };
      if (h === 1) {
        const b1 = bars[idx + 1];
        entryObj.barBodySameDir = dir === 1 ? b1.close > b1.open : b1.close < b1.open;
      }
      if (h === 2 && obs === 2) {
        const b1 = bars[idx + 1], b2 = bars[idx + 2];
        entryObj.twoBarConsecSameDir = dir === 1
          ? (b1.close > entry && b2.close > b1.close)
          : (b1.close < entry && b2.close < b1.close);
      }
      horizons[h] = entryObj;
    }

    // 紧接信号后的连续顺向收盘根数（最多扫描 10 根，标记连续序列是否已终结）
    let consecSameDirBars = 0;
    let consecEnded = false;
    const consecLimit = Math.min(maxIdx, idx + 10);
    for (let k = idx + 1; k <= consecLimit; k++) {
      const prevC = bars[k - 1].close;
      const ok = dir === 1 ? bars[k].close > prevC : bars[k].close < prevC;
      if (ok) consecSameDirBars++;
      else { consecEnded = true; break; }
    }
    const consecResolved = consecEnded || availAfter >= 10;

    // 5 根内先达 1R / 2R 还是先触发信号极值止损（先判开盘跳空，再判盘内极值，严格处理同根先后未知歧义）
    let stopBar = null, hit1R = false, hit2R = false, amb1R = false, amb2R = false;
    const riskEligible = risk > 0;
    if (riskEligible) {
      for (let j = 1; j <= Math.min(5, availAfter); j++) {
        const bk = bars[idx + j];
        const openStop = dir === 1 ? bk.open <= stop : bk.open >= stop;
        const openFav = dir === 1 ? (bk.open - entry) : (entry - bk.open);
        if (openStop) {
          stopBar = j;
          break;
        }
        if (openFav >= risk) hit1R = true;
        if (openFav >= 2 * risk) hit2R = true;

        const hitStop = dir === 1 ? bk.low <= stop : bk.high >= stop;
        const fav = dir === 1 ? (bk.high - entry) : (entry - bk.low);
        const reach1 = fav >= risk;
        const reach2 = fav >= 2 * risk;
        if (hitStop) {
          stopBar = j;
          if (!hit1R && reach1) amb1R = true;
          if (!hit2R && reach2) amb2R = true;
          break;
        }
        if (reach1) hit1R = true;
        if (reach2) hit2R = true;
      }
    }
    const riskResolved = riskEligible && (availAfter >= 5 || stopBar != null || (hit1R && hit2R));
    const fullySettled = availAfter >= 5 && consecResolved;

    const h1 = horizons[1], h2 = horizons[2];
    let moveClass = '震荡消化';
    if (h1 && h1.failedSignalStop && h1.dirRetPct <= 0) moveClass = '次根失败';
    else if ((h1 && h1.sameDir && h1.dirRetAtr >= 0.4) || (h2 && h2.twoBarConsecSameDir) || hit1R) moveClass = '短线延续';
    else if (h2 && h2.dirRetAtr <= -0.5) moveClass = '短线反转';

    return {
      status: fullySettled ? 'resolved' : 'partial',
      fullySettled,
      kind: 'kline',
      evalDir: dir,
      entryPrice: r6(entry),
      stopRef: r6(stop),
      riskPct: risk > 0 ? r2((risk / entry) * 100) : null,
      observedBars: Math.min(5, availAfter),
      availAfterEnd: availAfter,
      horizons,
      consecSameDirBars,
      consecResolved,
      riskRace5: {
        eligible: riskEligible,
        resolved: riskResolved,
        stopBar,
        hit1RBeforeStop: hit1R,
        hit2RBeforeStop: hit2R,
        ambiguous1R: amb1R,
        ambiguous2R: amb2R,
      },
      moveClass,
    };
  }

  function evalStructureOutcome(bars, endIdx, ind, record, maxIdx) {
    const endBar = bars[endIdx];
    const a14 = ind.atr14[endIdx] || (endBar.close * 0.02);
    const availAfter = Math.max(0, maxIdx - endIdx);
    if (availAfter === 0) {
      return {
        status: 'open_end',
        kind: record.type,
        observedBars: 0,
        breakoutDir: 0,
        breakoutState: 'pending',
        fakeout: false,
        horizons: {},
        moveClass: '待观察',
      };
    }

    // 1. 突破 / 反应检测（结构结束后最多观察 15 根）
    const waitLimit = Math.min(maxIdx, endIdx + 15);
    let breakDir = 0, breakIdx = null, breakState = 'no_breakout';
    let structHeight = null;

    if (record.type === 'zone') {
      const hBox = Number(record.anchors?.hBox ?? record.features?.hBox);
      const lBox = Number(record.anchors?.lBox ?? record.features?.lBox);
      if (Number.isFinite(hBox) && Number.isFinite(lBox) && hBox > lBox) {
        structHeight = hBox - lBox;
        for (let k = endIdx + 1; k <= waitLimit; k++) {
          if (bars[k].close > hBox) { breakDir = 1; breakIdx = k; breakState = 'break_up'; break; }
          if (bars[k].close < lBox) { breakDir = -1; breakIdx = k; breakState = 'break_down'; break; }
        }
      }
    } else if (record.type === 'triangle') {
      const u = record.anchors?.upper, l = record.anchors?.lower;
      if (Array.isArray(u) && u.length === 2 && Array.isArray(l) && l.length === 2) {
        const u0 = linePriceAtTime(u[0], u[1], endBar.time);
        const l0 = linePriceAtTime(l[0], l[1], endBar.time);
        if (u0 != null && l0 != null && u0 > l0) structHeight = u0 - l0;
        for (let k = endIdx + 1; k <= waitLimit; k++) {
          const up = linePriceAtTime(u[0], u[1], bars[k].time);
          const lo = linePriceAtTime(l[0], l[1], bars[k].time);
          if (up == null || lo == null || up < lo) break; // 超过交点停止按未相交线判突破
          if (bars[k].close > up) { breakDir = 1; breakIdx = k; breakState = 'break_up'; break; }
          if (bars[k].close < lo) { breakDir = -1; breakIdx = k; breakState = 'break_down'; break; }
        }
      }
    } else if (record.type === 'trendline') {
      const p1 = record.anchors?.p1, p2 = record.anchors?.p2;
      if (p1 && p2) {
        const isSup = record.subtype === 'up_support' || (record.subtype !== 'down_resist' && !!record.features?.isSupportLike);
        for (let k = endIdx + 1; k <= waitLimit; k++) {
          const lp = linePriceAtTime(p1, p2, bars[k].time);
          if (lp == null) break;
          const bk = bars[k];
          if (isSup) {
            if (bk.close < lp - 0.1 * a14) { breakDir = -1; breakIdx = k; breakState = 'break_down'; break; }
            if (bk.low <= lp + 0.35 * a14 && bk.close >= lp + 0.5 * a14) { breakDir = 1; breakIdx = k; breakState = 'bounce_up'; break; }
          } else {
            if (bk.close > lp + 0.1 * a14) { breakDir = 1; breakIdx = k; breakState = 'break_up'; break; }
            if (bk.high >= lp - 0.35 * a14 && bk.close <= lp - 0.5 * a14) { breakDir = -1; breakIdx = k; breakState = 'bounce_down'; break; }
          }
        }
      }
    }

    // 2. 假突破检测（真实突破后 3 根内收盘重新回到结构内部 / 趋势线另一侧；三角形两条线反转后停止检测）
    const isTrueBreakout = breakState === 'break_up' || breakState === 'break_down';
    const isBounce = breakState === 'bounce_up' || breakState === 'bounce_down';
    let fakeout = false;
    if (breakIdx != null && isTrueBreakout) {
      const checkTo = Math.min(maxIdx, breakIdx + 3);
      for (let k = breakIdx + 1; k <= checkTo; k++) {
        const bk = bars[k];
        if (record.type === 'zone') {
          const hBox = Number(record.anchors?.hBox), lBox = Number(record.anchors?.lBox);
          if (breakDir === 1 && bk.close <= hBox) { fakeout = true; break; }
          if (breakDir === -1 && bk.close >= lBox) { fakeout = true; break; }
        } else if (record.type === 'triangle') {
          const u = record.anchors.upper, l = record.anchors.lower;
          const up = linePriceAtTime(u[0], u[1], bk.time);
          const lo = linePriceAtTime(l[0], l[1], bk.time);
          if (up == null || lo == null || up <= lo) break; // 上下轨已相交反转，停止测试假突破回落
          if (breakDir === 1 && bk.close <= up) { fakeout = true; break; }
          if (breakDir === -1 && bk.close >= lo) { fakeout = true; break; }
        } else if (record.type === 'trendline') {
          const lp = linePriceAtTime(record.anchors.p1, record.anchors.p2, bk.time);
          if (breakDir === 1 && lp != null && bk.close <= lp) { fakeout = true; break; }
          if (breakDir === -1 && lp != null && bk.close >= lp) { fakeout = true; break; }
        }
      }
    }

    // 3. 多周期延续与连续涨跌统计（以突破根为起点；未突破则从结构结束根起算）
    const refIdx = breakIdx != null ? breakIdx : endIdx;
    const refPrice = bars[refIdx].close;
    const refAtr = ind.atr14[refIdx] || a14;
    const evalDir = breakDir !== 0 ? breakDir : (record.expectedDir === 1 || record.expectedDir === -1 ? record.expectedDir : 0);

    const horizons = {};
    for (const h of STRUCT_HORIZONS) {
      const endK = Math.min(maxIdx, refIdx + h);
      const obs = endK - refIdx;
      if (obs <= 0) continue;
      let maxUp = 0, maxDn = 0;
      for (let k = refIdx + 1; k <= endK; k++) {
        const up = bars[k].high - refPrice;
        const dn = refPrice - bars[k].low;
        if (up > maxUp) maxUp = up;
        if (dn > maxDn) maxDn = dn;
      }
      const closeAt = bars[endK].close;
      const retPct = ((closeAt - refPrice) / refPrice) * 100;
      const mfeDir = evalDir === -1 ? maxDn : maxUp;
      const maeDir = evalDir === -1 ? maxUp : maxDn;
      horizons[h] = {
        horizon: h,
        observed: obs,
        resolved: obs === h,
        retPct: r2(retPct),
        dirRetPct: evalDir !== 0 ? r2(retPct * evalDir) : null,
        mfeUpPct: r2((maxUp / refPrice) * 100),
        mfeDownPct: r2((maxDn / refPrice) * 100),
        mfeDirPct: evalDir !== 0 ? r2((mfeDir / refPrice) * 100) : null,
        maeDirPct: evalDir !== 0 ? r2((maeDir / refPrice) * 100) : null,
        mfeDirAtr: evalDir !== 0 ? r2(mfeDir / refAtr) : null,
        maeDirAtr: evalDir !== 0 ? r2(maeDir / refAtr) : null,
        boxHeightMult: evalDir !== 0 && structHeight > 0 ? r2(mfeDir / structHeight) : null,
      };
    }

    // 4. 连续上涨 / 连续下跌统计（观察 refIdx 之后最多 20 根）
    const runEnd = Math.min(maxIdx, refIdx + 20);
    let curUp = 0, curDn = 0, maxConsecUp = 0, maxConsecDn = 0;
    let upCnt10 = 0, tot10 = 0, upCnt20 = 0, tot20 = 0;
    let maxUp20 = 0, maxDn20 = 0;
    for (let k = refIdx + 1; k <= runEnd; k++) {
      const diff = bars[k].close - bars[k - 1].close;
      if (diff > 0) { curUp++; curDn = 0; if (curUp > maxConsecUp) maxConsecUp = curUp; upCnt20++; if (k <= refIdx + 10) upCnt10++; }
      else if (diff < 0) { curDn++; curUp = 0; if (curDn > maxConsecDn) maxConsecDn = curDn; }
      else { curUp = 0; curDn = 0; }
      tot20++;
      if (k <= refIdx + 10) tot10++;
      const uMove = bars[k].high - refPrice;
      const dMove = refPrice - bars[k].low;
      if (uMove > maxUp20) maxUp20 = uMove;
      if (dMove > maxDn20) maxDn20 = dMove;
    }
    const net10Atr = horizons[10] ? ((bars[Math.min(maxIdx, refIdx + 10)].close - refPrice) / refAtr) : null;
    const net20Atr = horizons[20] ? ((bars[Math.min(maxIdx, refIdx + 20)].close - refPrice) / refAtr) : null;
    const bestNetUp = Math.max(net10Atr ?? -99, net20Atr ?? -99);
    const bestNetDn = Math.max(-(net10Atr ?? 99), -(net20Atr ?? 99));
    const maxUp20Atr = maxUp20 / refAtr;
    const maxDn20Atr = maxDn20 / refAtr;

    let sustainedDir = 0;
    if (maxUp20Atr >= 2.0 && bestNetUp >= 1.0 && !(breakDir === 1 && fakeout) && maxUp20Atr >= maxDn20Atr * 1.15) {
      sustainedDir = 1;
    } else if (maxDn20Atr >= 2.0 && bestNetDn >= 1.0 && !(breakDir === -1 && fakeout) && maxDn20Atr >= maxUp20Atr * 1.15) {
      sustainedDir = -1;
    }

    let moveClass = '延续震荡';
    if (fakeout) moveClass = '假突破回落';
    else if (sustainedDir === 1) moveClass = '连续上涨';
    else if (sustainedDir === -1) moveClass = '连续下跌';

    const postRefBars = Math.max(0, maxIdx - refIdx);
    const breakoutWindowComplete = breakIdx != null || availAfter >= 15;
    const fakeoutResolved = isTrueBreakout ? (fakeout || (maxIdx - breakIdx) >= 3) : false;
    const trendWindowComplete = postRefBars >= 20;
    const fullySettled = breakoutWindowComplete && (!isTrueBreakout || fakeoutResolved) && trendWindowComplete;

    return {
      status: fullySettled ? 'resolved' : 'partial',
      fullySettled,
      kind: record.type,
      evalDir,
      breakoutDir: breakDir,
      breakoutState: breakState,
      isTrueBreakout,
      isBounce,
      breakoutWindowComplete,
      fakeoutResolved,
      trendWindowComplete,
      breakoutTime: breakIdx != null ? bars[breakIdx].time : null,
      breakoutPrice: breakIdx != null ? r6(bars[breakIdx].close) : null,
      barsToBreakout: breakIdx != null ? breakIdx - endIdx : null,
      fakeout,
      observedBars: Math.min(20, postRefBars),
      availAfterEnd: availAfter,
      horizons,
      runMetrics: {
        maxConsecUpBars: maxConsecUp,
        maxConsecDownBars: maxConsecDn,
        upBarRatio10: tot10 > 0 ? r2(upCnt10 / tot10) : null,
        upBarRatio20: tot20 > 0 ? r2(upCnt20 / tot20) : null,
        maxUp20Atr: r2(maxUp20Atr),
        maxDown20Atr: r2(maxDn20Atr),
        sustainedDir,
      },
      moveClass,
    };
  }

  function evaluateOutcome(rawBars, record, opts = {}) {
    if (!record) return null;
    // 盲测铁律：绝不读取或暴露任何未来 K 线
    if (opts.blind === true) {
      return { status: 'blind_pending', revealed: false, kind: record.type, observedBars: 0, moveClass: '盲测待揭示' };
    }
    const bars = Array.isArray(rawBars) && rawBars[0]?._rawIdx != null
      ? rawBars
      : sanitizeBars(rawBars, opts.volumes);
    if (!bars.length) return { status: 'no_data', kind: record.type, observedBars: 0, moveClass: '无数据' };

    let maxIdx = bars.length - 1;
    if (Number.isFinite(opts.cutoffTime)) {
      const availFn = typeof opts.availFn === 'function' ? opts.availFn : (t => t);
      while (maxIdx >= 0 && availFn(bars[maxIdx].time) > opts.cutoffTime) maxIdx--;
      if (maxIdx < 0) return { status: 'replay_pending', kind: record.type, observedBars: 0, moveClass: '复盘待推进' };
    }
    const endIdx = findBarByTime(bars, record.endTime);
    if (endIdx < 0 || endIdx > maxIdx) {
      return { status: Number.isFinite(opts.cutoffTime) ? 'replay_pending' : 'unmatched', kind: record.type, observedBars: 0, moveClass: '未匹配' };
    }

    const ind = opts.ind || computeIndicators(bars.slice(0, maxIdx + 1));
    if (record.type === 'kline') {
      return evalKlineOutcome(bars, endIdx, ind, record, maxIdx);
    }
    return evalStructureOutcome(bars, endIdx, ind, record, maxIdx);
  }

  // ---- 5. 标注记录构造、消毒与 AI 研究包导出 ----
  function tsIso(ts, tf) {
    if (!Number.isFinite(ts)) return '';
    try {
      const iso = new Date(ts * 1000).toISOString();
      return tf && tf !== '1D' && tf !== '1W' ? iso.slice(0, 16).replace('T', ' ') : iso.slice(0, 10);
    } catch { return ''; }
  }

  function makeId() {
    return 'st_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function buildAnnotation({
    id, sym, tf, type, subtype, anchors, rawBars, rawVols,
    expectedDir, quality = 'B', note = '',
    collectionMode = 'normal_hindsight', cutoffTime = null,
    practiceSessionId = null, source = 'manual', blind = false, availFn = null,
    createdAt = Date.now(),
  }) {
    if (!TYPES.includes(type)) return null;
    const normSym = String(sym || '').trim().toUpperCase().slice(0, 32);
    const normTf = String(tf || '1D').trim().slice(0, 16);
    if (!normSym) return null;

    const fullBars = sanitizeBars(rawBars, rawVols);
    if (!fullBars.length) return null;
    // 特征提取严格只用 <= cutoffTime 的因果前缀
    let causalEnd = fullBars.length - 1;
    if (Number.isFinite(cutoffTime)) {
      const fn = typeof availFn === 'function' ? availFn : (t => t);
      while (causalEnd >= 0 && fn(fullBars[causalEnd].time) > cutoffTime) causalEnd--;
    }
    if (causalEnd < 0) return null;
    const causalBars = fullBars.slice(0, causalEnd + 1);
    const ind = computeIndicators(causalBars);

    let extracted = null;
    if (type === 'trendline' && anchors?.p1 && anchors?.p2) {
      extracted = extractTrendlineFeatures(causalBars, anchors.p1, anchors.p2, ind);
    } else if (type === 'zone' && anchors?.startTime != null && anchors?.endTime != null) {
      extracted = extractZoneFeatures(causalBars, anchors.startTime, anchors.endTime, ind, anchors);
    } else if (type === 'triangle' && anchors?.upper && anchors?.lower) {
      extracted = extractTriangleFeatures(causalBars, anchors.upper, anchors.lower, ind);
    } else if (type === 'kline' && anchors?.time != null) {
      extracted = extractKlineFeatures(causalBars, anchors.time, ind);
    }
    if (!extracted) return null;

    const hasExplicitSub = !!(subtype && SUBTYPE_MAP[type][subtype]);
    const validSub = hasExplicitSub ? subtype : extracted.autoSubtype;
    let dir;
    if (expectedDir !== undefined && expectedDir !== null && [-1, 0, 1].includes(Number(expectedDir))) {
      dir = Number(expectedDir);
    } else if (hasExplicitSub && validSub !== extracted.autoSubtype && SUBTYPE_DEFAULT_DIR[type] && validSub in SUBTYPE_DEFAULT_DIR[type]) {
      dir = SUBTYPE_DEFAULT_DIR[type][validSub];
    } else {
      dir = extracted.autoExpectedDir ?? 0;
    }
    const qual = QUALITY_IDS.has(quality) ? quality : 'B';
    const mode = COLLECTION_MODES.has(collectionMode) ? collectionMode : 'normal_hindsight';

    const rec = {
      schemaVersion: SCHEMA_VERSION,
      engineVersion: VERSION,
      id: (typeof id === 'string' && id.trim() && !FORBIDDEN_KEYS.has(id.trim())) ? id.trim().slice(0, 48) : makeId(),
      symbol: normSym,
      tf: normTf,
      type,
      subtype: validSub,
      expectedDir: dir,
      quality: qual,
      note: String(note || '').trim().slice(0, 300),
      source: String(source || 'manual').slice(0, 24),
      collectionMode: mode,
      cutoffTime: Number.isFinite(cutoffTime) ? cutoffTime : null,
      practiceSessionId: practiceSessionId != null && String(practiceSessionId).trim() ? String(practiceSessionId).slice(0, 48) : null,
      createdAt: Number.isFinite(+createdAt) ? +createdAt : Date.now(),
      updatedAt: Date.now(),
      startTime: extracted.startTime,
      endTime: extracted.endTime,
      startDate: tsIso(extracted.startTime, normTf),
      endDate: tsIso(extracted.endTime, normTf),
      anchors: extracted.anchors,
      features: extracted.features,
      localBars: extractLocalBars(causalBars, extracted.startIdx, extracted.endIdx),
      outcome: null,
    };

    rec.outcome = evaluateOutcome(fullBars, rec, {
      blind: !!blind,
      cutoffTime: Number.isFinite(cutoffTime) ? cutoffTime : null,
      availFn,
    });
    return rec;
  }

  function sanitizePoint(p) {
    if (!p || typeof p !== 'object') return null;
    const time = Number(p.time), price = Number(p.price);
    if (!Number.isFinite(time) || !Number.isFinite(price) || !(price > 0)) return null;
    const snap = ['high', 'low', 'close', 'free'].includes(p.snap) ? p.snap : 'free';
    return { time, price, snap };
  }

  const OUTCOME_STATUSES = new Set(['resolved', 'partial', 'open_end', 'blind_pending', 'replay_pending', 'no_data', 'unmatched']);
  const BREAKOUT_STATES = new Set(['pending', 'no_breakout', 'break_up', 'break_down', 'bounce_up', 'bounce_down']);
  const MOVE_CLASSES = new Set(['待观察', '盲测待揭示', '复盘待推进', '无数据', '未匹配', '震荡消化', '次根失败', '短线延续', '短线反转', '延续震荡', '假突破回落', '连续上涨', '连续下跌']);
  const HORIZON_KEYS = new Set(['1', '2', '3', '5', '10', '20']);

  function numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function sanitizeAnchors(type, raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (type === 'trendline') {
      const p1 = sanitizePoint(raw.p1), p2 = sanitizePoint(raw.p2);
      if (!p1 || !p2 || p1.time === p2.time) return null;
      return p1.time < p2.time ? { p1, p2 } : { p1: p2, p2: p1 };
    }
    if (type === 'zone') {
      const st = Number(raw.startTime), en = Number(raw.endTime);
      const hBox = Number(raw.hBox), lBox = Number(raw.lBox);
      if (!Number.isFinite(st) || !Number.isFinite(en) || en <= st) return null;
      if (!Number.isFinite(hBox) || !Number.isFinite(lBox) || !(hBox > lBox) || !(lBox > 0)) return null;
      const hFullRaw = Number(raw.hFull);
      const lFullRaw = Number(raw.lFull);
      const hFull = Number.isFinite(hFullRaw) && hFullRaw >= hBox ? hFullRaw : hBox;
      const lFull = Number.isFinite(lFullRaw) && lFullRaw > 0 && lFullRaw <= lBox ? lFullRaw : lBox;
      return { startTime: st, endTime: en, hBox, lBox, hFull, lFull };
    }
    if (type === 'triangle') {
      if (!Array.isArray(raw.upper) || raw.upper.length !== 2 || !Array.isArray(raw.lower) || raw.lower.length !== 2) return null;
      const u0 = sanitizePoint(raw.upper[0]), u1 = sanitizePoint(raw.upper[1]);
      const l0 = sanitizePoint(raw.lower[0]), l1 = sanitizePoint(raw.lower[1]);
      if (!u0 || !u1 || !l0 || !l1 || u0.time === u1.time || l0.time === l1.time) return null;
      const upper = u0.time < u1.time ? [u0, u1] : [u1, u0];
      const lower = l0.time < l1.time ? [l0, l1] : [l1, l0];
      const tStart = Math.min(upper[0].time, lower[0].time);
      const tEnd = Math.max(upper[1].time, lower[1].time);
      if (tEnd <= tStart) return null;
      const uS = linePriceAtTime(upper[0], upper[1], tStart);
      const lS = linePriceAtTime(lower[0], lower[1], tStart);
      const uE = linePriceAtTime(upper[0], upper[1], tEnd);
      const lE = linePriceAtTime(lower[0], lower[1], tEnd);
      if (uS == null || lS == null || uE == null || lE == null) return null;
      if (!(uS > lS + 1e-12) || !(uE > lE + 1e-12)) return null;
      return { upper, lower };
    }
    if (type === 'kline') {
      const time = Number(raw.time), open = Number(raw.open), high = Number(raw.high), low = Number(raw.low), close = Number(raw.close);
      if (!Number.isFinite(time) || !Number.isFinite(open) || !Number.isFinite(high) ||
          !Number.isFinite(low) || !Number.isFinite(close)) return null;
      if (!(open > 0 && high > 0 && low > 0 && close > 0)) return null;
      if (high < low || high < Math.max(open, close) || low > Math.min(open, close)) return null;
      return { time, open, high, low, close };
    }
    return null;
  }

  function deriveSpanFromAnchors(type, anchors) {
    if (type === 'kline') return { startTime: anchors.time, endTime: anchors.time };
    if (type === 'trendline') return { startTime: anchors.p1.time, endTime: anchors.p2.time };
    if (type === 'zone') return { startTime: anchors.startTime, endTime: anchors.endTime };
    if (type === 'triangle') {
      return {
        startTime: Math.min(anchors.upper[0].time, anchors.lower[0].time),
        endTime: Math.max(anchors.upper[1].time, anchors.lower[1].time),
      };
    }
    return null;
  }

  // 严格类型化特征消毒：所有特征值均为 finite number | boolean | null，杜绝任意字符串/HTML 注入
  function sanitizeFeatures(obj, maxKeys = 64) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out = {};
    let n = 0;
    for (const k of Object.keys(obj)) {
      if (FORBIDDEN_KEYS.has(k) || n >= maxKeys) continue;
      if (!/^[a-zA-Z0-9_]{1,40}$/.test(k)) continue;
      const v = obj[k];
      if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
        out[k] = v;
        n++;
      }
    }
    return out;
  }

  function sanitizePlainObject(obj, maxKeys = 64) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out = {};
    let n = 0;
    for (const k of Object.keys(obj)) {
      if (FORBIDDEN_KEYS.has(k) || n >= maxKeys) continue;
      const v = obj[k];
      if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
        out[k] = v; n++;
      } else if (typeof v === 'string') {
        out[k] = v.slice(0, 64); n++;
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        out[k] = sanitizePlainObject(v, 24); n++;
      }
    }
    return out;
  }

  function sanitizeHorizonEntry(raw, keyNum) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obs = numOrNull(raw.observed);
    if (obs == null || obs < 0) return null;
    const out = {
      horizon: keyNum,
      observed: Math.round(obs),
      resolved: raw.resolved === true,
      retPct: numOrNull(raw.retPct),
      dirRetPct: numOrNull(raw.dirRetPct),
      dirRetAtr: numOrNull(raw.dirRetAtr),
      mfePct: numOrNull(raw.mfePct),
      maePct: numOrNull(raw.maePct),
      mfeAtr: numOrNull(raw.mfeAtr),
      maeAtr: numOrNull(raw.maeAtr),
      mfeR: numOrNull(raw.mfeR),
      maeR: numOrNull(raw.maeR),
      mfeUpPct: numOrNull(raw.mfeUpPct),
      mfeDownPct: numOrNull(raw.mfeDownPct),
      mfeDirPct: numOrNull(raw.mfeDirPct),
      maeDirPct: numOrNull(raw.maeDirPct),
      mfeDirAtr: numOrNull(raw.mfeDirAtr),
      maeDirAtr: numOrNull(raw.maeDirAtr),
      boxHeightMult: numOrNull(raw.boxHeightMult),
    };
    if (typeof raw.sameDir === 'boolean') out.sameDir = raw.sameDir;
    if (typeof raw.brokeSignalExtreme === 'boolean') out.brokeSignalExtreme = raw.brokeSignalExtreme;
    if (typeof raw.failedSignalStop === 'boolean') out.failedSignalStop = raw.failedSignalStop;
    if (typeof raw.barBodySameDir === 'boolean') out.barBodySameDir = raw.barBodySameDir;
    if (typeof raw.twoBarConsecSameDir === 'boolean') out.twoBarConsecSameDir = raw.twoBarConsecSameDir;
    return out;
  }

  // 严格类型化前向走势消毒：所有枚举走白名单，所有指标严格为 finite number | boolean | null
  function sanitizeOutcome(raw, expectedKind) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const status = OUTCOME_STATUSES.has(raw.status) ? raw.status : 'partial';
    const kind = TYPES.includes(raw.kind) ? raw.kind : expectedKind;
    const moveClass = MOVE_CLASSES.has(raw.moveClass) ? raw.moveClass : '待观察';
    const out = {
      status,
      fullySettled: raw.fullySettled === true,
      kind,
      moveClass,
      observedBars: Math.max(0, Math.round(numOrNull(raw.observedBars) ?? 0)),
    };
    if (typeof raw.revealed === 'boolean') out.revealed = raw.revealed;
    if ([-1, 0, 1].includes(Number(raw.evalDir))) out.evalDir = Number(raw.evalDir);
    if (numOrNull(raw.availAfterEnd) != null) out.availAfterEnd = Math.max(0, Math.round(numOrNull(raw.availAfterEnd)));

    if (status === 'blind_pending' || status === 'replay_pending' || status === 'no_data' || status === 'unmatched') {
      out.fullySettled = false;
      return out;
    }

    const horizons = {};
    if (raw.horizons && typeof raw.horizons === 'object' && !Array.isArray(raw.horizons)) {
      for (const hk of Object.keys(raw.horizons)) {
        if (!HORIZON_KEYS.has(String(hk))) continue;
        const cleanH = sanitizeHorizonEntry(raw.horizons[hk], Number(hk));
        if (cleanH) horizons[Number(hk)] = cleanH;
      }
    }
    out.horizons = horizons;

    if (kind === 'kline') {
      out.entryPrice = numOrNull(raw.entryPrice);
      out.stopRef = numOrNull(raw.stopRef);
      out.riskPct = numOrNull(raw.riskPct);
      out.consecSameDirBars = Math.max(0, Math.round(numOrNull(raw.consecSameDirBars) ?? 0));
      out.consecResolved = raw.consecResolved === true;
      if (raw.riskRace5 && typeof raw.riskRace5 === 'object' && !Array.isArray(raw.riskRace5)) {
        const rr = raw.riskRace5;
        const sb = numOrNull(rr.stopBar);
        out.riskRace5 = {
          eligible: rr.eligible === true || (rr.eligible === undefined && out.riskPct != null && out.riskPct > 0),
          resolved: rr.resolved === true || (rr.resolved === undefined && out.observedBars >= 5 && out.riskPct != null && out.riskPct > 0),
          stopBar: sb != null && sb >= 1 && sb <= 5 ? Math.round(sb) : null,
          hit1RBeforeStop: rr.hit1RBeforeStop === true,
          hit2RBeforeStop: rr.hit2RBeforeStop === true,
          ambiguous1R: rr.ambiguous1R === true,
          ambiguous2R: rr.ambiguous2R === true,
        };
      }
    } else {
      out.breakoutDir = [-1, 0, 1].includes(Number(raw.breakoutDir)) ? Number(raw.breakoutDir) : 0;
      out.breakoutState = BREAKOUT_STATES.has(raw.breakoutState) ? raw.breakoutState : 'no_breakout';
      out.isTrueBreakout = out.breakoutState === 'break_up' || out.breakoutState === 'break_down';
      out.isBounce = out.breakoutState === 'bounce_up' || out.breakoutState === 'bounce_down';
      out.breakoutWindowComplete = raw.breakoutWindowComplete === true;
      out.fakeoutResolved = raw.fakeoutResolved === true;
      out.trendWindowComplete = raw.trendWindowComplete === true;
      out.breakoutTime = numOrNull(raw.breakoutTime);
      out.breakoutPrice = numOrNull(raw.breakoutPrice);
      const btb = numOrNull(raw.barsToBreakout);
      out.barsToBreakout = btb != null && btb >= 0 ? Math.round(btb) : null;
      out.fakeout = raw.fakeout === true;
      if (raw.runMetrics && typeof raw.runMetrics === 'object' && !Array.isArray(raw.runMetrics)) {
        const rm = raw.runMetrics;
        out.runMetrics = {
          maxConsecUpBars: Math.max(0, Math.round(numOrNull(rm.maxConsecUpBars) ?? 0)),
          maxConsecDownBars: Math.max(0, Math.round(numOrNull(rm.maxConsecDownBars) ?? 0)),
          upBarRatio10: numOrNull(rm.upBarRatio10),
          upBarRatio20: numOrNull(rm.upBarRatio20),
          maxUp20Atr: numOrNull(rm.maxUp20Atr),
          maxDown20Atr: numOrNull(rm.maxDown20Atr),
          sustainedDir: [-1, 0, 1].includes(Number(rm.sustainedDir)) ? Number(rm.sustainedDir) : 0,
        };
      }
    }
    return out;
  }

  function sanitizeLocalBars(raw, maxTime = Infinity) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    let prevT = -Infinity;
    for (let i = 0; i < Math.min(raw.length, 60); i++) {
      const row = raw[i];
      if (!Array.isArray(row) || row.length < 5) continue;
      const t = Number(row[0]), o = Number(row[1]), h = Number(row[2]), l = Number(row[3]), c = Number(row[4]);
      if (!Number.isFinite(t) || !Number.isFinite(o) || !Number.isFinite(h) ||
          !Number.isFinite(l) || !Number.isFinite(c)) continue;
      if (t <= prevT || t > maxTime) continue;
      if (!(o > 0 && h > 0 && l > 0 && c > 0)) continue;
      if (h < l || h < Math.max(o, c) || l > Math.min(o, c)) continue;
      const vRaw = row[5] != null && row[5] !== '' ? Number(row[5]) : null;
      const v = vRaw != null && Number.isFinite(vRaw) && vRaw >= 0 ? vRaw : null;
      out.push([t, o, h, l, c, v]);
      prevT = t;
    }
    return out;
  }

  function sanitizeAnnotation(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (!TYPES.includes(raw.type)) return null;
    const sym = String(raw.symbol || '').trim().toUpperCase().slice(0, 32);
    const tf = String(raw.tf || '1D').trim().slice(0, 16);
    if (!sym) return null;
    const idRaw = String(raw.id || '').trim().slice(0, 48);
    if (!idRaw || FORBIDDEN_KEYS.has(idRaw)) return null;
    const anchors = sanitizeAnchors(raw.type, raw.anchors);
    if (!anchors) return null;
    // 起止时间严格由已校验锚点派生，防止篡改 startTime/endTime 绕过复盘/盲测截断
    const span = deriveSpanFromAnchors(raw.type, anchors);
    if (!span || !Number.isFinite(span.startTime) || !Number.isFinite(span.endTime) || span.endTime < span.startTime) return null;
    const { startTime, endTime } = span;
    const subtype = SUBTYPE_MAP[raw.type][raw.subtype] ? raw.subtype : SUBTYPES[raw.type][0].id;
    const expectedDir = [-1, 0, 1].includes(Number(raw.expectedDir)) ? Number(raw.expectedDir) : 0;
    const quality = QUALITY_IDS.has(raw.quality) ? raw.quality : 'B';
    const collectionMode = COLLECTION_MODES.has(raw.collectionMode) ? raw.collectionMode : 'normal_hindsight';

    return {
      schemaVersion: SCHEMA_VERSION,
      engineVersion: String(raw.engineVersion || VERSION).slice(0, 32),
      id: idRaw,
      symbol: sym,
      tf,
      type: raw.type,
      subtype,
      expectedDir,
      quality,
      note: String(raw.note || '').trim().slice(0, 300),
      source: String(raw.source || 'manual').slice(0, 24),
      collectionMode,
      cutoffTime: Number.isFinite(Number(raw.cutoffTime)) && raw.cutoffTime !== null && raw.cutoffTime !== '' ? Number(raw.cutoffTime) : null,
      practiceSessionId: raw.practiceSessionId != null && String(raw.practiceSessionId).trim() ? String(raw.practiceSessionId).slice(0, 48) : null,
      createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
      updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now(),
      startTime,
      endTime,
      startDate: tsIso(startTime, tf),
      endDate: tsIso(endTime, tf),
      anchors,
      features: sanitizeFeatures(raw.features, 64),
      localBars: sanitizeLocalBars(raw.localBars, endTime),
      outcome: sanitizeOutcome(raw.outcome, raw.type),
    };
  }

  function sanitizeStoreList(raw, hardLimit = MAX_ANNOTATIONS * 4) {
    if (!raw || typeof raw !== 'object') return { records: [], truncated: false };
    const list = Array.isArray(raw)
      ? raw
      : (Array.isArray(raw.records) ? raw.records : Object.values(raw));
    const map = Object.create(null);
    let count = 0, truncated = false;
    for (const item of list) {
      const clean = sanitizeAnnotation(item);
      if (!clean) continue;
      if (!(clean.id in map)) {
        if (count >= hardLimit) { truncated = true; break; }
        count++;
      }
      map[clean.id] = clean;
    }
    return { records: Object.values(map), truncated };
  }

  function sanitizeStoreMap(raw, maxEntries = MAX_ANNOTATIONS) {
    const out = Object.create(null);
    if (!raw || typeof raw !== 'object') return out;
    const list = Array.isArray(raw)
      ? raw
      : (Array.isArray(raw.records) ? raw.records : Object.values(raw));
    let count = 0;
    for (const item of list) {
      const clean = sanitizeAnnotation(item);
      if (!clean) continue;
      if (!(clean.id in out)) {
        if (count >= maxEntries) break;
        count++;
      }
      out[clean.id] = clean;
    }
    return out;
  }

  // ---- 6. 聚合效果统计引擎（各指标按独立完备观察窗口分母计算，杜绝不同窗口混算） ----
  function summarizeKlineGroup(list) {
    const n = list.length;
    const valid = list.filter(r => r.outcome && r.outcome.status !== 'blind_pending' && r.outcome.status !== 'replay_pending' && r.outcome.status !== 'open_end' && r.outcome.observedBars > 0);
    const pickH = h => valid.map(r => r.outcome.horizons?.[String(h)] || r.outcome.horizons?.[h]).filter(x => x && x.resolved === true);
    const h1 = pickH(1);
    const h2 = pickH(2);
    const h5 = pickH(5);
    // 零风险 K 线 (risk <= 0, eligible=false) 与未满风控判定窗口的样本绝不进入 1R/2R 分母
    const race = valid
      .map(r => r.outcome.riskRace5)
      .filter(rr => rr && rr.eligible === true && rr.resolved === true);
    const consecDone = valid.filter(r => r.outcome.consecResolved === true || r.outcome.fullySettled === true);

    const pctRate = (arr, pred) => (arr.length ? r1((arr.filter(pred).length / arr.length) * 100) : null);
    return {
      total: n,
      evaluated: valid.length,
      pending: n - valid.length,
      raceEligibleCount: race.length,
      next1WinRate: pctRate(h1, x => x.sameDir),
      next1AvgRetPct: r2(mean(h1.map(x => x.dirRetPct))),
      next1BrokeExtRate: pctRate(h1, x => x.brokeSignalExtreme),
      next2ConsecRate: pctRate(h2, x => x.twoBarConsecSameDir),
      next2AvgRetPct: r2(mean(h2.map(x => x.dirRetPct))),
      avgMfe5Pct: r2(mean(h5.map(x => x.mfePct))),
      avgMae5Pct: r2(mean(h5.map(x => x.maePct))),
      avgMfe5R: r2(mean(h5.map(x => x.mfeR))),
      hit1RRate: pctRate(race, x => x.hit1RBeforeStop),
      hit2RRate: pctRate(race, x => x.hit2RBeforeStop),
      avgConsecBars: r2(mean(consecDone.map(r => r.outcome.consecSameDirBars))),
    };
  }

  function summarizeStructGroup(list) {
    const n = list.length;
    const activeOut = list.filter(r => r.outcome && r.outcome.status !== 'blind_pending' && r.outcome.status !== 'replay_pending' && r.outcome.status !== 'open_end' && r.outcome.status !== 'no_data' && r.outcome.status !== 'unmatched');
    // 突破检出分母：已发生突破/反弹，或 15 根等待窗口已结束（即使最新一根刚突破 observedBars=0 也计入）
    const breakoutEligible = activeOut.filter(r => r.outcome.breakoutWindowComplete === true);
    const upBrk = breakoutEligible.filter(r => r.outcome.breakoutState === 'break_up');
    const dnBrk = breakoutEligible.filter(r => r.outcome.breakoutState === 'break_down');
    const bounces = breakoutEligible.filter(r => r.outcome.breakoutState === 'bounce_up' || r.outcome.breakoutState === 'bounce_down');
    // 假突破分母：仅含真实突破（不含趋势线反弹）且 3 根确认窗口已完结或已确认假突破
    const fakeoutEligible = activeOut.filter(r => r.outcome.isTrueBreakout === true && r.outcome.fakeoutResolved === true);
    // 连续趋势分母：完整走完用于分类的 20 根观察窗口
    const trendEligible = activeOut.filter(r => r.outcome.trendWindowComplete === true);
    const evaluated = activeOut.filter(r => r.outcome.breakoutWindowComplete === true || r.outcome.observedBars > 0);
    const pickH = h => activeOut.map(r => r.outcome.horizons?.[String(h)] || r.outcome.horizons?.[h]).filter(x => x && x.resolved === true);
    const h5 = pickH(5);
    const h10 = pickH(10);
    const h20 = pickH(20);

    const pctRate = (arr, pred) => (arr.length ? r1((arr.filter(pred).length / arr.length) * 100) : null);
    return {
      total: n,
      evaluated: evaluated.length,
      pending: n - evaluated.length,
      breakoutEligibleCount: breakoutEligible.length,
      fakeoutEligibleCount: fakeoutEligible.length,
      trendEligibleCount: trendEligible.length,
      breakoutUpRate: pctRate(breakoutEligible, r => r.outcome.breakoutState === 'break_up'),
      breakoutDownRate: pctRate(breakoutEligible, r => r.outcome.breakoutState === 'break_down'),
      bounceRate: pctRate(breakoutEligible, r => r.outcome.breakoutState === 'bounce_up' || r.outcome.breakoutState === 'bounce_down'),
      fakeoutRate: pctRate(fakeoutEligible, r => r.outcome.fakeout === true),
      sustainedTrendRate: pctRate(trendEligible, r => r.outcome.moveClass === '连续上涨' || r.outcome.moveClass === '连续下跌'),
      sustainedUpRate: pctRate(trendEligible, r => r.outcome.moveClass === '连续上涨'),
      sustainedDownRate: pctRate(trendEligible, r => r.outcome.moveClass === '连续下跌'),
      chopRate: pctRate(trendEligible, r => r.outcome.moveClass === '延续震荡'),
      avgRet5DirPct: r2(mean(h5.map(x => x.dirRetPct))),
      avgRet10DirPct: r2(mean(h10.map(x => x.dirRetPct))),
      avgRet20DirPct: r2(mean(h20.map(x => x.dirRetPct))),
      medianMfe20Pct: r2(median(h20.map(x => x.mfeDirPct))),
      avgMfe20Atr: r2(mean(h20.map(x => x.mfeDirAtr))),
      avgMae20Atr: r2(mean(h20.map(x => x.maeDirAtr))),
      avgBoxHeightMult: r2(mean(h20.map(x => x.boxHeightMult))),
      avgMaxConsecUp: r1(mean(trendEligible.map(r => r.outcome.runMetrics?.maxConsecUpBars))),
      avgMaxConsecDown: r1(mean(trendEligible.map(r => r.outcome.runMetrics?.maxConsecDownBars))),
      upCount: upBrk.length,
      downCount: dnBrk.length,
      bounceCount: bounces.length,
    };
  }

  function aggregateStats(recordsOrMap, filters = {}) {
    const all = Array.isArray(recordsOrMap)
      ? recordsOrMap
      : (recordsOrMap && typeof recordsOrMap === 'object' ? Object.values(recordsOrMap) : []);

    const symF = filters.sym ? String(filters.sym).trim().toUpperCase() : '';
    const tfF = filters.tf ? String(filters.tf).trim() : '';
    const typeF = filters.type || '';
    const modeF = filters.collectionMode || 'all'; // 'all' | 'causal_only' | 'practice_blind' | 'normal_hindsight'
    const excludeNeg = filters.excludeNeg !== false;

    const scoped = all.filter(r => {
      if (!r || !TYPES.includes(r.type)) return false;
      if (symF && r.symbol !== symF) return false;
      if (tfF && r.tf !== tfF) return false;
      if (typeF && r.type !== typeF) return false;
      if (modeF === 'causal_only' && r.collectionMode === 'normal_hindsight') return false;
      if (modeF === 'practice_blind' && r.collectionMode !== 'practice_blind') return false;
      if (modeF === 'normal_hindsight' && r.collectionMode !== 'normal_hindsight') return false;
      return true;
    });

    const negCount = scoped.filter(r => r.quality === 'neg').length;
    const active = excludeNeg ? scoped.filter(r => r.quality !== 'neg') : scoped;
    const klines = active.filter(r => r.type === 'kline');
    const structs = active.filter(r => r.type !== 'kline');

    const bySubtype = [];
    for (const t of TYPES) {
      for (const s of SUBTYPES[t]) {
        const subRows = active.filter(r => r.type === t && r.subtype === s.id);
        if (!subRows.length) continue;
        bySubtype.push({
          type: t,
          typeLabel: TYPE_LABELS[t],
          subtype: s.id,
          subtypeLabel: s.label,
          stats: t === 'kline' ? summarizeKlineGroup(subRows) : summarizeStructGroup(subRows),
        });
      }
    }

    return {
      totalAll: scoped.length,
      positiveTotal: active.length,
      negCount,
      kline: summarizeKlineGroup(klines),
      structure: summarizeStructGroup(structs),
      bySubtype,
    };
  }

  function buildAiResearchExport(recordsOrMap, meta = {}) {
    const records = (Array.isArray(recordsOrMap)
      ? recordsOrMap
      : (recordsOrMap && typeof recordsOrMap === 'object' ? Object.values(recordsOrMap) : [])
    ).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    return {
      schemaVersion: SCHEMA_VERSION,
      engineVersion: VERSION,
      exportedAt: new Date().toISOString(),
      purpose: 'chart-structure-annotation-and-algorithm-synthesis',
      guideForAi: {
        types: TYPE_LABELS,
        subtypes: SUBTYPE_MAP,
        qualityMeaning: 'A/B/C are positive structure samples; neg are hard negative counter-examples.',
        collectionModeMeaning: 'practice_blind = zero future knowledge; replay_causal = truncated at cutoffTime; normal_hindsight = historical review.',
        localBarsTuple: '[utcEpochSec, open, high, low, close, volumeOrNull] strictly <= endTime.',
        outcomeMeaning: 'kline evaluates +1/+2/+3/+5 short-term follow-through & 1R/2R race; zone/triangle/trendline evaluate breakout, 3-bar fakeout, +3/+5/+10/+20 continuation, consecutive runs & moveClass.',
      },
      meta: sanitizePlainObject(meta, 16),
      summary: aggregateStats(records, { excludeNeg: true }),
      records,
    };
  }

  const api = {
    VERSION,
    SCHEMA_VERSION,
    MAX_ANNOTATIONS,
    TYPES,
    TYPE_LABELS,
    SUBTYPES,
    SUBTYPE_MAP,
    QUALITIES,
    SNAP_MODES,
    KLINE_HORIZONS,
    STRUCT_HORIZONS,
    sanitizeBars,
    findBarByTime,
    computeIndicators,
    snapAnchor,
    linePriceAtTime,
    classifyKline,
    classifyTriangle,
    classifyTrendline,
    extractTrendlineFeatures,
    extractZoneFeatures,
    extractTriangleFeatures,
    extractKlineFeatures,
    extractLocalBars,
    evaluateOutcome,
    buildAnnotation,
    sanitizeAnnotation,
    sanitizeStoreList,
    sanitizeStoreMap,
    aggregateStats,
    buildAiResearchExport,
  };

  root.StructCore = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
