// js/24-shelf-core.js — 全品种「极窄走平箱体」检测器 + 样本确认数据结构（纯计算, UMD）
// 设计要点:
//   1) 全品种通用（加密 / 美股 / 港股 / A股 / 贵金属 / 指数 / 外汇美债），不要求前置趋势；
//   2) 用 60 根常态百分比波动 ATR60% = mean(TR / close) 作标尺，跨资产/跨价位自适应；
//   3) 以「收盘带 + 实体带 + 均实体大小 + 单根实体上限 + 重心零偏移」衡量走平，严格至多允许 1 根极端影线插针；
//   4) 突破方向严格以绘制边界 [lBox, hBox] 判定，绝不在箱体内部误报突破；
//   5) 严格因果：所有计算仅使用 <= i 的历史 K 线，零未来函数；
//   6) 内置完整参数+版本指纹、区间索引加速、复盘截止过滤与导入消毒，便于后续离线算法优化。
(function (root) {
  'use strict';

  const VERSION = 'flat-box-detector/6';
  const REVIEW_SCHEMA_VERSION = 1;
  const MAX_REVIEWS = 5000;
  const REVIEW_VERDICTS = ['confirmed', 'rejected'];
  const REJECT_REASONS = ['不够平', '波动大', '太短', '斜坡', '插针乱'];
  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  const DEFAULT_CFG = {
    atrFastPeriod: 14,
    atrBasePeriod: 60,        // 60 根常态百分比波动 ATR60%
    minBars: 8,               // 满 8 根确认形成走平箱体
    maxBars: 25,              // 单箱体最大延续根数
    maxCloseAtr: 1.05,        // 收盘带 (maxClose - minClose) <= 1.05 × ATR60%
    maxBodySpanAtr: 1.25,     // 实体带 (maxBodyTop - minBodyBot) <= 1.25 × ATR60%
    maxCoreBoxAtr: 2.00,      // 核心箱宽（至多排除 1 根极端影线 K 线）<= 2.00 × ATR60%
    maxMeanBodyAtr: 0.45,     // 平均单根实体 <= 0.45 × ATR60%
    maxSingleBodyAtr: 0.95,   // 单根最大实体 <= 0.95 × ATR60%
    maxDriftAtr: 0.30,        // 前后半段收盘均值差 <= 0.30 × ATR60%
    extendSlack: 1.15,        // 形成后继续向右延续时的轻微容差
    minGapBars: 2,            // 相邻两个独立箱体最少间隔
    stopAtrMult: 1.3,         // 止损参考提示: 箱体下/上沿外侧 1.3×ATR14
  };

  const clampNum = (v, lo, hi, fallback) => {
    if (v === '' || v === null || v === undefined || typeof v === 'boolean') return fallback;
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  };

  const isSupportedSymbol = sym => {
    if (sym == null) return false;
    return String(sym).trim().length > 0;
  };

  function normalizeCfg(userCfg = {}) {
    const u = userCfg && typeof userCfg === 'object' ? userCfg : {};
    const atrFastPeriod = Math.round(clampNum(u.atrFastPeriod, 5, 50, DEFAULT_CFG.atrFastPeriod));
    const atrBasePeriod = Math.round(clampNum(u.atrBasePeriod, 20, 200, DEFAULT_CFG.atrBasePeriod));
    const minBars = Math.round(clampNum(u.minBars, 4, 25, DEFAULT_CFG.minBars));
    const maxBars = Math.max(minBars + 2, Math.round(clampNum(u.maxBars, 8, 60, DEFAULT_CFG.maxBars)));
    const maxCloseAtr = +clampNum(u.maxCloseAtr, 0.3, 3.0, DEFAULT_CFG.maxCloseAtr).toFixed(2);
    const maxBodySpanAtr = +Math.max(
      maxCloseAtr,
      clampNum(u.maxBodySpanAtr, 0.4, 3.5, Math.max(DEFAULT_CFG.maxBodySpanAtr, maxCloseAtr + 0.2))
    ).toFixed(2);
    const maxCoreBoxAtr = +clampNum(u.maxCoreBoxAtr, 0.6, 5.0, DEFAULT_CFG.maxCoreBoxAtr).toFixed(2);
    const maxMeanBodyAtr = +clampNum(u.maxMeanBodyAtr, 0.15, 1.5, DEFAULT_CFG.maxMeanBodyAtr).toFixed(2);
    const maxSingleBodyAtr = +Math.max(
      maxMeanBodyAtr,
      clampNum(u.maxSingleBodyAtr, 0.3, 2.5, DEFAULT_CFG.maxSingleBodyAtr)
    ).toFixed(2);
    const maxDriftAtr = +clampNum(u.maxDriftAtr, 0.05, 1.0, DEFAULT_CFG.maxDriftAtr).toFixed(2);
    const extendSlack = +clampNum(u.extendSlack, 1.0, 1.5, DEFAULT_CFG.extendSlack).toFixed(2);
    const minGapBars = Math.round(clampNum(u.minGapBars, 0, 20, DEFAULT_CFG.minGapBars));
    const stopAtrMult = +clampNum(u.stopAtrMult, 0.5, 3.0, DEFAULT_CFG.stopAtrMult).toFixed(2);
    return {
      atrFastPeriod,
      atrBasePeriod,
      minBars,
      maxBars,
      maxCloseAtr,
      maxBodySpanAtr,
      maxCoreBoxAtr,
      maxMeanBodyAtr,
      maxSingleBodyAtr,
      maxDriftAtr,
      extendSlack,
      minGapBars,
      stopAtrMult,
    };
  }

  // 完整参数 + 算法版本指纹（任何影响箱体边界、数量或止损参考的设置变更都会改变指纹）
  function cfgKey(userCfg, detectorVersion = VERSION) {
    const c = normalizeCfg(userCfg);
    const ver = String(detectorVersion || VERSION).trim().slice(0, 32);
    return [
      ver,
      c.atrFastPeriod,
      c.atrBasePeriod,
      c.minBars,
      c.maxBars,
      c.maxCloseAtr.toFixed(2),
      c.maxBodySpanAtr.toFixed(2),
      c.maxCoreBoxAtr.toFixed(2),
      c.maxMeanBodyAtr.toFixed(2),
      c.maxSingleBodyAtr.toFixed(2),
      c.maxDriftAtr.toFixed(2),
      c.extendSlack.toFixed(2),
      c.minGapBars,
      c.stopAtrMult.toFixed(2),
    ].join('|');
  }

  function normBar(b, rawIdx) {
    if (!b || typeof b !== 'object') return null;
    if (Array.isArray(b)) {
      if (b.length < 5) return null;
      return {
        _rawIdx: rawIdx,
        time: +b[0],
        open: +b[1],
        high: +b[2],
        low: +b[3],
        close: +b[4],
        volume: b[5] != null ? +b[5] : 0,
      };
    }
    return {
      _rawIdx: rawIdx,
      time: +b.time,
      open: +b.open,
      high: +b.high,
      low: +b.low,
      close: +b.close,
      volume: b.volume != null ? +b.volume : 0,
    };
  }

  function isValidBar(b) {
    return !!(b &&
      Number.isFinite(b.time) &&
      Number.isFinite(b.open) &&
      Number.isFinite(b.high) &&
      Number.isFinite(b.low) &&
      Number.isFinite(b.close) &&
      b.open > 0 &&
      b.high > 0 &&
      b.low > 0 &&
      b.close > 0 &&
      b.high >= b.low &&
      b.high >= Math.max(b.open, b.close) &&
      b.low <= Math.min(b.open, b.close));
  }

  // 校验、过滤坏行，并按时间戳严格递增去重（相同时间戳保留后出现的最新有效 K 线，乱序旧时间戳跳过）
  function sanitizeBars(rawBars) {
    if (!Array.isArray(rawBars)) return [];
    const bars = [];
    for (let idx = 0; idx < rawBars.length; idx++) {
      const nb = normBar(rawBars[idx], idx);
      if (!isValidBar(nb)) continue;
      if (bars.length) {
        const prev = bars[bars.length - 1];
        if (nb.time === prev.time) {
          bars[bars.length - 1] = nb;
          continue;
        }
        if (nb.time < prev.time) continue;
      }
      bars.push(nb);
    }
    return bars;
  }

  function computeVol(bars, fastP, baseP) {
    const n = bars.length;
    const tr = new Array(n).fill(0);
    const trPct = new Array(n).fill(0);
    const atrFast = new Array(n).fill(null);
    const atrBasePct = new Array(n).fill(null);
    let sF = 0, sB = 0;
    for (let i = 0; i < n; i++) {
      const b = bars[i];
      if (i === 0) {
        tr[i] = b.high - b.low;
      } else {
        const pc = bars[i - 1].close;
        tr[i] = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
      }
      trPct[i] = b.close > 0 ? tr[i] / b.close : 0;
      sF += tr[i];
      sB += trPct[i];
      if (i >= fastP) sF -= tr[i - fastP];
      if (i >= baseP) sB -= trPct[i - baseP];
      if (i >= fastP - 1) atrFast[i] = sF / fastP;
      if (i >= baseP - 1) atrBasePct[i] = sB / baseP;
    }
    return { tr, trPct, atrFast, atrBasePct };
  }

  function windowStats(bars, trPct, a, b, Apct) {
    let h1 = -Infinity, h2 = -Infinity, h1Idx = -1;
    let l1 = Infinity, l2 = Infinity, l1Idx = -1;
    let cHi = -Infinity, cLo = Infinity;
    let bHi = -Infinity, bLo = Infinity;
    let sumBody = 0, maxBody = 0;
    let sumTrPct = 0, maxTrPct = 0;

    for (let k = a; k <= b; k++) {
      const bk = bars[k];
      if (bk.high > h1) { h2 = h1; h1 = bk.high; h1Idx = k; }
      else if (bk.high > h2) { h2 = bk.high; }

      if (bk.low < l1) { l2 = l1; l1 = bk.low; l1Idx = k; }
      else if (bk.low < l2) { l2 = bk.low; }

      if (bk.close > cHi) cHi = bk.close;
      if (bk.close < cLo) cLo = bk.close;
      const top = Math.max(bk.open, bk.close);
      const bot = Math.min(bk.open, bk.close);
      if (top > bHi) bHi = top;
      if (bot < bLo) bLo = bot;
      const bp = bk.close > 0 ? Math.abs(bk.close - bk.open) / bk.close : 0;
      sumBody += bp;
      if (bp > maxBody) maxBody = bp;
      const tp = trPct[k] || 0;
      sumTrPct += tp;
      if (tp > maxTrPct) maxTrPct = tp;
    }

    const len = b - a + 1;
    const hFull = h1;
    const lFull = l1;
    // 严格至多忽略 1 根极端影线 K 线：若最高点与最低点属不同 K 线，仅剔除收缩幅度更大的一根，绝不各自剔除两根
    let hCore = hFull;
    let lCore = lFull;
    if (len >= 6) {
      if (h1Idx === l1Idx) {
        hCore = h2;
        lCore = l2;
      } else {
        const dropHighSpan = h2 - l1;
        const dropLowSpan = h1 - l2;
        if (dropHighSpan <= dropLowSpan) {
          hCore = h2;
          lCore = l1;
        } else {
          hCore = h1;
          lCore = l2;
        }
      }
    }

    const mid = (cHi + cLo) / 2 || 1;
    const half = Math.max(1, Math.floor(len / 2));
    let s1 = 0, s2 = 0;
    for (let k = a; k < a + half; k++) s1 += bars[k].close;
    for (let k = b - half + 1; k <= b; k++) s2 += bars[k].close;
    const drift = Math.abs(s2 / half - s1 / half) / mid / Apct;
    const netEnd = Math.abs(bars[b].close - bars[a].close) / mid / Apct;

    return {
      hFull, lFull, hCore, lCore, cHi, cLo, bHi, bLo, mid,
      closeSpanA: (cHi - cLo) / mid / Apct,
      bodySpanA: (bHi - bLo) / mid / Apct,
      coreBoxA: (hCore - lCore) / mid / Apct,
      fullBoxA: (hFull - lFull) / mid / Apct,
      meanBodyA: (sumBody / len) / Apct,
      maxBodyA: maxBody / Apct,
      meanTrA: (sumTrPct / len) / Apct,
      maxBarA: maxTrPct / Apct,
      drift,
      netEnd,
    };
  }

  function fillBoxMetrics(box, st, atr14, stopMult) {
    box.hBox = st.hCore;
    box.lBox = st.lCore;
    box.hFull = st.hFull;
    box.lFull = st.lFull;
    box.cHi = st.cHi;
    box.cLo = st.cLo;
    box.midBox = (st.hCore + st.lCore) / 2;
    box.atr14 = atr14;
    box.boxAtr = +st.coreBoxA.toFixed(2);
    box.boxPct = +((st.hCore - st.lCore) / st.mid * 100).toFixed(2);
    box.fullBoxAtr = +st.fullBoxA.toFixed(2);
    box.closeSpanAtr = +st.closeSpanA.toFixed(2);
    box.closeSpanPct = +((st.cHi - st.cLo) / st.mid * 100).toFixed(2);
    box.bodySpanAtr = +st.bodySpanA.toFixed(2);
    box.meanBodyAtr = +st.meanBodyA.toFixed(2);
    box.maxBodyAtr = +st.maxBodyA.toFixed(2);
    box.meanTrAtr = +st.meanTrA.toFixed(2);
    box.maxBarAtr = +st.maxBarA.toFixed(2);
    box.driftAtr = +st.drift.toFixed(2);
    box.netEndAtr = +st.netEnd.toFixed(2);
    box.stopLongRef = st.lCore - stopMult * atr14;
    box.stopShortRef = st.hCore + stopMult * atr14;
  }

  function scan(rawBars, userCfg = {}) {
    const cfg = normalizeCfg(userCfg);
    const minBars = cfg.minBars;
    const maxBars = cfg.maxBars;
    const baseP = cfg.atrBasePeriod;
    const fastP = cfg.atrFastPeriod;

    const bars = sanitizeBars(rawBars);
    if (bars.length < baseP + minBars + 1) return [];
    const { trPct, atrFast, atrBasePct } = computeVol(bars, fastP, baseP);
    const n = bars.length;

    const boxes = [];
    let cur = null;
    let lastEnd = -999999;

    for (let i = baseP + minBars; i < n; i++) {
      const b = bars[i];
      const a14Now = atrFast[i - 1] || (b.close * (atrBasePct[i - 1] || 0.02));

      if (cur) {
        // 突破方向严格基于绘制箱体上下沿 [lBox, hBox]，绝不在箱体内部误标突破
        const brokeUp = b.close > cur.hBox;
        const brokeDn = b.close < cur.lBox;
        if (brokeUp || brokeDn) {
          cur.breakDir = brokeUp ? 1 : -1;
          cur.breakIdx = b._rawIdx;
          cur.breakTime = b.time;
          cur.breakPrice = b.close;
          cur.status = brokeUp ? 'up' : 'down';
          cur.statusLabel = brokeUp ? '▲ 向上突破' : '▼ 向下跌破';
          lastEnd = cur._endPos;
          cur = null;
          continue;
        }
        const nextLen = i - cur._startPos + 1;
        const ns = windowStats(bars, trPct, cur._startPos, i, cur.atrBasePct);
        const slack = cfg.extendSlack;
        const stillFlat =
          nextLen <= maxBars &&
          ns.closeSpanA <= cfg.maxCloseAtr * slack &&
          ns.bodySpanA <= cfg.maxBodySpanAtr * slack &&
          ns.coreBoxA <= cfg.maxCoreBoxAtr * slack &&
          ns.meanBodyA <= cfg.maxMeanBodyAtr * slack &&
          ns.maxBodyA <= cfg.maxSingleBodyAtr * slack &&
          ns.drift <= cfg.maxDriftAtr * 1.25;

        if (stillFlat) {
          cur._endPos = i;
          cur.endIdx = b._rawIdx;
          cur.endTime = b.time;
          cur.bars = nextLen;
          fillBoxMetrics(cur, ns, a14Now, cfg.stopAtrMult);
          continue;
        } else {
          // 未突破 [lBox, hBox] 但达到最大根数或走平条件失效 → 显式非突破结束态
          if (nextLen > maxBars) {
            cur.status = 'max_bars';
            cur.statusLabel = '达最长根数结束';
          } else {
            cur.status = 'ended';
            cur.statusLabel = '波动放大结束';
          }
          lastEnd = cur._endPos;
          cur = null;
        }
      }

      const t0 = i - minBars + 1;
      if (t0 <= lastEnd + cfg.minGapBars) continue;
      const Apct = atrBasePct[t0 - 1];
      if (!(Apct > 0)) continue;

      const st = windowStats(bars, trPct, t0, i, Apct);
      if (!(st.hCore > st.lCore)) continue;
      if (st.closeSpanA > cfg.maxCloseAtr) continue;
      if (st.bodySpanA > cfg.maxBodySpanAtr) continue;
      if (st.coreBoxA > cfg.maxCoreBoxAtr) continue;
      if (st.meanBodyA > cfg.maxMeanBodyAtr) continue;
      if (st.maxBodyA > cfg.maxSingleBodyAtr) continue;
      if (st.drift > cfg.maxDriftAtr) continue;

      cur = {
        id: boxes.length + 1,
        _startPos: t0,
        _endPos: i,
        startIdx: bars[t0]._rawIdx,
        startTime: bars[t0].time,
        triggerIdx: b._rawIdx,
        triggerTime: b.time,
        endIdx: b._rawIdx,
        endTime: b.time,
        bars: minBars,
        atrBasePct: Apct,
        breakDir: 0,
        breakIdx: null,
        breakTime: null,
        breakPrice: null,
        status: 'active',
        statusLabel: '横盘中',
      };
      fillBoxMetrics(cur, st, a14Now, cfg.stopAtrMult);
      boxes.push(cur);
    }

    for (const bx of boxes) {
      delete bx._startPos;
      delete bx._endPos;
    }
    return boxes;
  }

  // ---- 样本确认（正/负样本标注）与参数版本跟踪 ----
  function tsIso(ts, tf) {
    if (!Number.isFinite(ts)) return '';
    try {
      const iso = new Date(ts * 1000).toISOString();
      return tf && tf !== '1D' && tf !== '1W' ? iso.slice(0, 16).replace('T', ' ') : iso.slice(0, 10);
    } catch {
      return '';
    }
  }

  function boxKey(sym, tf, box) {
    const s = String(sym || '').trim().toUpperCase();
    const t = String(tf || '1D').trim();
    return `${s}|${t}|${box.startTime}|${box.endTime}`;
  }

  function buildReviewRecord({ sym, tf, box, verdict, reason = '', cfg = DEFAULT_CFG, reviewedAt = Date.now() }) {
    if (!box || !REVIEW_VERDICTS.includes(verdict)) return null;
    const normSym = String(sym || '').trim().toUpperCase().slice(0, 32);
    const normTf = String(tf || '1D').trim().slice(0, 16);
    if (!normSym || !Number.isFinite(box.startTime) || !Number.isFinite(box.endTime)) return null;
    const cleanCfg = normalizeCfg(cfg);
    const key = boxKey(normSym, normTf, box);
    return {
      schemaVersion: REVIEW_SCHEMA_VERSION,
      detectorVersion: VERSION,
      key,
      symbol: normSym,
      tf: normTf,
      verdict,
      reason: String(reason || '').trim().slice(0, 80),
      reviewedAt: Number.isFinite(+reviewedAt) ? +reviewedAt : Date.now(),
      cfgKey: cfgKey(cleanCfg, VERSION),
      cfgSnapshot: { ...cleanCfg },
      // 完整几何与归一化特征（供后续参数/模型优化直接使用）
      startTime: box.startTime,
      triggerTime: box.triggerTime ?? box.endTime,
      endTime: box.endTime,
      startDate: tsIso(box.startTime, normTf),
      triggerDate: tsIso(box.triggerTime ?? box.endTime, normTf),
      endDate: tsIso(box.endTime, normTf),
      bars: box.bars,
      hBox: box.hBox,
      lBox: box.lBox,
      hFull: box.hFull ?? box.hBox,
      lFull: box.lFull ?? box.lBox,
      cHi: box.cHi ?? box.hBox,
      cLo: box.cLo ?? box.lBox,
      atrBasePct: +Number(box.atrBasePct || 0).toFixed(6),
      atr14: Number.isFinite(box.atr14) ? box.atr14 : null,
      features: {
        boxAtr: box.boxAtr,
        boxPct: box.boxPct,
        fullBoxAtr: box.fullBoxAtr ?? null,
        closeSpanAtr: box.closeSpanAtr,
        closeSpanPct: box.closeSpanPct,
        bodySpanAtr: box.bodySpanAtr ?? null,
        meanBodyAtr: box.meanBodyAtr,
        maxBodyAtr: box.maxBodyAtr,
        meanTrAtr: box.meanTrAtr ?? null,
        maxBarAtr: box.maxBarAtr ?? null,
        driftAtr: box.driftAtr,
        netEndAtr: box.netEndAtr ?? null,
      },
      outcome: {
        breakDir: box.breakDir || 0,
        breakTime: box.breakTime ?? null,
        breakDate: box.breakTime != null ? tsIso(box.breakTime, normTf) : '',
        breakPrice: Number.isFinite(box.breakPrice) ? box.breakPrice : null,
        status: String(box.status || 'active').slice(0, 24),
      },
    };
  }

  function sanitizeReviewRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (!REVIEW_VERDICTS.includes(raw.verdict)) return null;
    const sym = String(raw.symbol || '').trim().toUpperCase().slice(0, 32);
    const tf = String(raw.tf || '1D').trim().slice(0, 16);
    const startTime = Number(raw.startTime);
    const endTime = Number(raw.endTime);
    if (!sym || !Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime < startTime) return null;
    const key = `${sym}|${tf}|${startTime}|${endTime}`;
    if (FORBIDDEN_KEYS.has(key)) return null;
    const numOrNull = v => (v != null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v)) ? Number(v) : null);
    const detectorVersion = String(raw.detectorVersion || 'legacy/unknown').trim().slice(0, 32) || 'legacy/unknown';
    const cfgSnap = normalizeCfg(raw.cfgSnapshot || {});
    // 永远按 detectorVersion + 规范化后的 cfgSnapshot 重新计算权威 cfgKey，绝不轻信外部伪造或不一致的 raw.cfgKey
    const canonicalCfgKey = cfgKey(cfgSnap, detectorVersion);
    const f = raw.features && typeof raw.features === 'object' ? raw.features : {};
    const o = raw.outcome && typeof raw.outcome === 'object' ? raw.outcome : {};
    return {
      schemaVersion: REVIEW_SCHEMA_VERSION,
      detectorVersion,
      key,
      symbol: sym,
      tf,
      verdict: raw.verdict,
      reason: String(raw.reason || '').trim().slice(0, 80),
      reviewedAt: numOrNull(raw.reviewedAt) || Date.now(),
      cfgKey: canonicalCfgKey,
      cfgSnapshot: { ...cfgSnap },
      startTime,
      triggerTime: numOrNull(raw.triggerTime) ?? endTime,
      endTime,
      startDate: tsIso(startTime, tf),
      triggerDate: tsIso(numOrNull(raw.triggerTime) ?? endTime, tf),
      endDate: tsIso(endTime, tf),
      bars: Math.max(1, Math.round(numOrNull(raw.bars) || 1)),
      hBox: numOrNull(raw.hBox),
      lBox: numOrNull(raw.lBox),
      hFull: numOrNull(raw.hFull),
      lFull: numOrNull(raw.lFull),
      cHi: numOrNull(raw.cHi),
      cLo: numOrNull(raw.cLo),
      atrBasePct: numOrNull(raw.atrBasePct),
      atr14: numOrNull(raw.atr14),
      features: {
        boxAtr: numOrNull(f.boxAtr),
        boxPct: numOrNull(f.boxPct),
        fullBoxAtr: numOrNull(f.fullBoxAtr),
        closeSpanAtr: numOrNull(f.closeSpanAtr),
        closeSpanPct: numOrNull(f.closeSpanPct),
        bodySpanAtr: numOrNull(f.bodySpanAtr),
        meanBodyAtr: numOrNull(f.meanBodyAtr),
        maxBodyAtr: numOrNull(f.maxBodyAtr),
        meanTrAtr: numOrNull(f.meanTrAtr),
        maxBarAtr: numOrNull(f.maxBarAtr),
        driftAtr: numOrNull(f.driftAtr),
        netEndAtr: numOrNull(f.netEndAtr),
      },
      outcome: {
        breakDir: [-1, 0, 1].includes(Number(o.breakDir)) ? Number(o.breakDir) : 0,
        breakTime: numOrNull(o.breakTime),
        breakDate: numOrNull(o.breakTime) != null ? tsIso(numOrNull(o.breakTime), tf) : '',
        breakPrice: numOrNull(o.breakPrice),
        status: String(o.status || 'active').slice(0, 24),
      },
    };
  }

  function sanitizeReviewList(raw, hardLimit = MAX_REVIEWS * 4) {
    if (!raw || typeof raw !== 'object') return { records: [], truncated: false };
    const list = Array.isArray(raw)
      ? raw
      : (Array.isArray(raw.records) ? raw.records : Object.values(raw));
    const map = Object.create(null);
    let count = 0;
    let truncated = false;
    for (const item of list) {
      const clean = sanitizeReviewRecord(item);
      if (!clean) continue;
      if (!(clean.key in map)) {
        if (count >= hardLimit) { truncated = true; break; }
        count++;
      }
      map[clean.key] = clean;
    }
    return { records: Object.values(map), truncated };
  }

  function sanitizeReviewMap(raw, maxEntries = MAX_REVIEWS) {
    const out = Object.create(null);
    if (!raw || typeof raw !== 'object') return out;
    const list = Array.isArray(raw)
      ? raw
      : (Array.isArray(raw.records) ? raw.records : Object.values(raw));
    let count = 0;
    for (const item of list) {
      const clean = sanitizeReviewRecord(item);
      if (!clean) continue;
      if (!(clean.key in out)) {
        if (count >= maxEntries) break;
        count++;
      }
      out[clean.key] = clean;
    }
    return out;
  }

  function timeIoU(a1, b1, a2, b2) {
    const lo = Math.max(a1, a2);
    const hi = Math.min(b1, b2);
    if (hi < lo) return 0;
    const uLo = Math.min(a1, a2);
    const uHi = Math.max(b1, b2);
    const span = uHi - uLo;
    if (span <= 0) return a1 === a2 && b1 === b2 ? 1 : 0;
    return (hi - lo) / span;
  }

  // O(log R + k) 区间索引：加速大量标注下的逐框匹配、复盘截止过滤与重叠去重
  function createReviewIndex(reviews, sym, tf, opts = {}) {
    const normSym = String(sym || '').trim().toUpperCase();
    const normTf = String(tf || '1D').trim();
    const maxEndTime = opts && Number.isFinite(opts.maxEndTime) ? opts.maxEndTime : null;
    const exactMap = new Map();
    const sorted = [];

    if (reviews && typeof reviews === 'object') {
      for (const k of Object.keys(reviews)) {
        const rec = reviews[k];
        if (!rec || rec.symbol !== normSym || rec.tf !== normTf) continue;
        if (maxEndTime != null && rec.endTime > maxEndTime) continue;
        exactMap.set(rec.key, rec);
        sorted.push(rec);
      }
    }

    sorted.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
    const prefixMaxEnd = new Array(sorted.length);
    let runMax = -Infinity;
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].endTime > runMax) runMax = sorted[i].endTime;
      prefixMaxEnd[i] = runMax;
    }

    // 二分查找首个可能与 [startTime, endTime] 相交的下标（prefixMaxEnd[idx] >= startTime）
    function firstOverlapIdx(startTime) {
      let lo = 0, hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (prefixMaxEnd[mid] < startTime) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }

    function findOverlappingRecords(startTime, endTime) {
      const out = [];
      if (!sorted.length || !Number.isFinite(startTime) || !Number.isFinite(endTime)) return out;
      for (let i = firstOverlapIdx(startTime); i < sorted.length; i++) {
        const rec = sorted[i];
        if (rec.startTime > endTime) break;
        const iou = timeIoU(startTime, endTime, rec.startTime, rec.endTime);
        if (iou > 0.5) out.push({ rec, iou });
      }
      return out;
    }

    function match(box, activeCfgKey) {
      if (!box) return { state: 'none', record: null, reason: '' };
      const key = boxKey(normSym, normTf, box);
      const exact = exactMap.get(key) || null;
      if (exact) {
        if (!activeCfgKey || exact.cfgKey === activeCfgKey) {
          return { state: 'exact', record: exact, reason: '' };
        }
        return { state: 'stale_cfg', record: exact, reason: 'cfg_changed' };
      }
      const overlaps = findOverlappingRecords(box.startTime, box.endTime);
      let best = null, bestScore = 0;
      for (let i = 0; i < overlaps.length; i++) {
        const { rec, iou } = overlaps[i];
        if (iou > bestScore || (iou === bestScore && (rec.reviewedAt || 0) > (best?.reviewedAt || 0))) {
          best = rec;
          bestScore = iou;
        }
      }
      if (best) {
        const reason = (!activeCfgKey || best.cfgKey === activeCfgKey) ? 'bounds_shifted' : 'cfg_changed';
        return { state: 'stale_overlap', record: best, reason };
      }
      return { state: 'none', record: null, reason: '' };
    }

    return { match, findOverlappingRecords, size: sorted.length };
  }

  function findBoxReview(reviews, sym, tf, box, activeCfgKey, opts = {}) {
    if (!reviews || !box) return { state: 'none', record: null, reason: '' };
    const normSym = String(sym || '').trim().toUpperCase();
    const normTf = String(tf || '1D').trim();
    const maxEndTime = opts && Number.isFinite(opts.maxEndTime) ? opts.maxEndTime : null;
    const key = boxKey(normSym, normTf, box);
    const exact = Object.prototype.hasOwnProperty.call(reviews, key) ? reviews[key] : null;
    if (exact && (maxEndTime == null || exact.endTime <= maxEndTime)) {
      if (!activeCfgKey || exact.cfgKey === activeCfgKey) return { state: 'exact', record: exact, reason: '' };
      return { state: 'stale_cfg', record: exact, reason: 'cfg_changed' };
    }
    let best = null, bestScore = 0;
    for (const k of Object.keys(reviews)) {
      const rec = reviews[k];
      if (!rec || rec.symbol !== normSym || rec.tf !== normTf) continue;
      if (maxEndTime != null && rec.endTime > maxEndTime) continue;
      const iou = timeIoU(box.startTime, box.endTime, rec.startTime, rec.endTime);
      if (iou > 0.5 && (iou > bestScore || (iou === bestScore && (rec.reviewedAt || 0) > (best?.reviewedAt || 0)))) {
        best = rec;
        bestScore = iou;
      }
    }
    if (best) {
      const reason = (!activeCfgKey || best.cfgKey === activeCfgKey) ? 'bounds_shifted' : 'cfg_changed';
      return { state: 'stale_overlap', record: best, reason };
    }
    return { state: 'none', record: null, reason: '' };
  }

  function summarizeReviews(reviews, sym, tf) {
    const normSym = String(sym || '').trim().toUpperCase();
    const normTf = String(tf || '1D').trim();
    let allTotal = 0, allConfirmed = 0, allRejected = 0;
    let curTotal = 0, curConfirmed = 0, curRejected = 0;
    if (reviews && typeof reviews === 'object') {
      for (const k of Object.keys(reviews)) {
        const r = reviews[k];
        if (!r || !REVIEW_VERDICTS.includes(r.verdict)) continue;
        allTotal++;
        if (r.verdict === 'confirmed') allConfirmed++; else allRejected++;
        if (r.symbol === normSym && r.tf === normTf) {
          curTotal++;
          if (r.verdict === 'confirmed') curConfirmed++; else curRejected++;
        }
      }
    }
    return { allTotal, allConfirmed, allRejected, curTotal, curConfirmed, curRejected };
  }

  const api = {
    VERSION,
    REVIEW_SCHEMA_VERSION,
    MAX_REVIEWS,
    REVIEW_VERDICTS,
    REJECT_REASONS,
    DEFAULT_CFG,
    isSupportedSymbol,
    normalizeCfg,
    cfgKey,
    scan,
    boxKey,
    buildReviewRecord,
    sanitizeReviewRecord,
    sanitizeReviewList,
    sanitizeReviewMap,
    createReviewIndex,
    findBoxReview,
    summarizeReviews,
  };

  root.ShelfCore = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
