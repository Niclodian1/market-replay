// js/34-practice-goals-core.js — 练习过程分、周目标进度与「今日一局」空白区抽题纯逻辑（UMD，支持 Node 单测）
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PracticeGoalsCore = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const STORAGE_KEY = 'mr_practice_goals_v1';
  const CELEBRATE_KEY = 'mr_practice_goals_celebrated_v1';
  const MIN_VALID_STEPS = 30;
  const VALID_TFS = ['15m', '1H', '4H'];
  const VALID_FORWARDS = [100, 200, 300];
  const VALID_FOCUS_SYMS = ['BTC', 'ETH', 'SOL', 'ALL'];

  const TF_SEC = Object.freeze({
    '15m': 900,
    '1H': 3600,
    '4H': 14400,
  });

  const DEFAULT_GOALS = Object.freeze({
    focusSym: 'BTC',
    tf: '15m',
    forward: 200,
    sessions: 35,
    days: 5,
    minScore: 70,
  });

  const WEIGHTS = Object.freeze({
    stop: 30,
    risk: 25,
    record: 20,
    calm: 10,
    completion: 15,
  });

  const ENTRY_TAG_KEYS = ['entry', 'market', 'ma', 'kline', 'struct', 'mom', 'custom', 'pattern'];

  function pad2(n) {
    return n < 10 ? `0${n}` : String(n);
  }

  function finiteOrNull(v) {
    if (v === '' || v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function normalizeSym(rawSym, rawSymbol) {
    const s = String(rawSym || rawSymbol || '').trim().toUpperCase();
    if (!s) return '';
    return s.replace(/\/USDT$|USDT$/i, m => (s.length > m.length ? '' : m));
  }

  function sessionSymbolsOf(s) {
    if (!s || typeof s !== 'object') return [];
    const out = [];
    const seen = new Set();
    const push = v => {
      const n = normalizeSym(v);
      if (n && !seen.has(n)) { seen.add(n); out.push(n); }
    };
    if (Array.isArray(s.symbols) && s.symbols.length) {
      s.symbols.forEach(push);
    } else if (typeof s.sym === 'string' && s.sym.includes('+')) {
      s.sym.split('+').forEach(push);
    } else {
      push(s.sym || s.symbol);
    }
    return out;
  }

  function extractSessionWallMs(s) {
    if (!s || typeof s !== 'object') return null;
    for (const cand of [s.ts, s.savedAt, s.id]) {
      const n = finiteOrNull(cand);
      if (n != null && n > 1577836800000 && n < 4102444800000) return n;
    }
    return null;
  }

  // 与 ReviewCalendarCore 保持一致的本地日期约定：tzOffsetMin = +480 表示东八区，缺省为运行环境本地时区
  function toLocalYmd(ms, tzOffsetMin = null) {
    if (!Number.isFinite(ms)) return '';
    if (Number.isFinite(tzOffsetMin)) {
      const shifted = new Date(ms + tzOffsetMin * 60000);
      return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
    }
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function parseYmd(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    if (!m) return null;
    return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  }

  function formatUtcDate(dt) {
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }

  function shiftYmd(ymd, deltaDays) {
    const p = parseYmd(ymd);
    if (!p) return '';
    const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + deltaDays));
    return formatUtcDate(dt);
  }

  function getWeekBounds(nowMs = Date.now(), tzOffsetMin = null) {
    const todayYmd = toLocalYmd(nowMs, tzOffsetMin);
    const p = parseYmd(todayYmd);
    if (!p) return { todayYmd: '', weekStartYmd: '', weekEndYmd: '' };
    const dow = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay(); // 0=Sun..6=Sat
    const daysSinceMon = (dow + 6) % 7; // Mon=0..Sun=6
    const weekStartYmd = shiftYmd(todayYmd, -daysSinceMon);
    const weekEndYmd = shiftYmd(weekStartYmd, 6);
    return { todayYmd, weekStartYmd, weekEndYmd };
  }

  // ==================== 1. 目标配置校验与读写 ====================

  function normalizeGoals(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const focusSym = VALID_FOCUS_SYMS.includes(String(src.focusSym || '').toUpperCase())
      ? String(src.focusSym).toUpperCase()
      : DEFAULT_GOALS.focusSym;
    const tf = VALID_TFS.includes(src.tf) ? src.tf : DEFAULT_GOALS.tf;
    const fwdRaw = Number(src.forward);
    const forward = VALID_FORWARDS.includes(fwdRaw) ? fwdRaw : DEFAULT_GOALS.forward;
    const sessRaw = Math.round(Number(src.sessions));
    const sessions = (Number.isFinite(sessRaw) && sessRaw >= 1 && sessRaw <= 200)
      ? sessRaw : DEFAULT_GOALS.sessions;
    const daysRaw = Math.round(Number(src.days));
    const days = (Number.isFinite(daysRaw) && daysRaw >= 1 && daysRaw <= 7)
      ? daysRaw : DEFAULT_GOALS.days;
    const scoreRaw = Math.round(Number(src.minScore));
    const minScore = (Number.isFinite(scoreRaw) && scoreRaw >= 0 && scoreRaw <= 100)
      ? scoreRaw : DEFAULT_GOALS.minScore;
    return { focusSym, tf, forward, sessions, days, minScore };
  }

  function loadGoals(storage) {
    const st = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!st) return { ...DEFAULT_GOALS };
    try {
      const raw = JSON.parse(st.getItem(STORAGE_KEY) || 'null');
      return normalizeGoals(raw);
    } catch {
      return { ...DEFAULT_GOALS };
    }
  }

  function saveGoals(goals, storage) {
    const clean = normalizeGoals(goals);
    const st = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (st) {
      try { st.setItem(STORAGE_KEY, JSON.stringify(clean)); } catch {}
    }
    if (!storage) {
      try { root.PracticeSync?.markPrefsDirty?.('goals'); } catch {}
    }
    return clean;
  }

  // ==================== 2. 过程分（0–100，不看盈亏） ====================

  function legHasEntryRecord(leg) {
    if (!leg || typeof leg !== 'object') return false;
    if (typeof leg.logic === 'string' && leg.logic.trim().length > 0) return true;
    if (typeof leg.review?.note === 'string' && leg.review.note.trim().length > 0) return true;
    if (Array.isArray(leg.review?.entryTags) && leg.review.entryTags.some(x => String(x || '').trim())) return true;
    if (Array.isArray(leg.entries) && leg.entries.some(e => typeof e?.logic === 'string' && e.logic.trim().length > 0)) return true;
    if (Array.isArray(leg.tags)) {
      if (leg.tags.some(x => String(x || '').trim())) return true;
    } else if (leg.tags && typeof leg.tags === 'object') {
      for (const k of ENTRY_TAG_KEYS) {
        if (Array.isArray(leg.tags[k]) && leg.tags[k].some(x => String(x || '').trim())) return true;
      }
    }
    return false;
  }

  function posKeyOf(t, fallbackSym, idx) {
    if (t.pos_key) return String(t.pos_key);
    const sym = normalizeSym(t.sym, t.symbol) || fallbackSym || 'SYM';
    if (t.pid != null && t.pid !== '') return `${sym}|${t.pid}`;
    return `${sym}|${t.entry_ts || t.entry_time || idx}|${idx}`;
  }

  function mergeSessionPositions(session) {
    const rawTrades = Array.isArray(session?.trades) ? session.trades : [];
    const fallbackSym = sessionSymbolsOf(session)[0] || '';
    const groups = new Map();
    let seq = 0;

    for (const t of rawTrades) {
      if (!t || typeof t !== 'object') continue;
      const key = posKeyOf(t, fallbackSym, seq);
      if (!groups.has(key)) groups.set(key, { order: seq, legs: [] });
      groups.get(key).legs.push(t);
      seq++;
    }

    const positions = [];
    for (const g of groups.values()) {
      const legs = g.legs.slice().sort((a, b) => (Number(a.exit_ts) || 0) - (Number(b.exit_ts) || 0));
      const first = legs[0];
      const last = legs[legs.length - 1];
      let pnlU = 0;
      let r0 = null;
      let rFinal = null;
      let hasStop = false;
      let hasRecord = false;
      let entryTs = finiteOrNull(first.entry_ts) ?? 0;
      let exitTs = finiteOrNull(last.exit_ts) ?? 0;

      const initStop = finiteOrNull(first.initial_stop);
      if (initStop != null && initStop > 0) hasStop = true;

      for (const leg of legs) {
        pnlU += Number(leg.pnl_u) || 0;
        const initR0 = finiteOrNull(leg.initial_r0);
        const lr0 = finiteOrNull(leg.r0);
        if (initR0 != null && initR0 > 0) r0 = initR0;
        else if (lr0 != null && lr0 > 0 && r0 == null) r0 = lr0;
        const lrf = finiteOrNull(leg.r_final);
        if (lrf != null) rFinal = lrf;
        const ls = finiteOrNull(leg.initial_stop);
        if (ls != null && ls > 0) hasStop = true;
        if (legHasEntryRecord(leg)) hasRecord = true;
        const et = finiteOrNull(leg.entry_ts);
        if (et != null && et > 0 && (entryTs === 0 || et < entryTs)) entryTs = et;
        const xt = finiteOrNull(leg.exit_ts);
        if (xt != null && xt > exitTs) exitTs = xt;
      }

      // 兼容旧存档：若未显式写 initial_stop 但保存了合法的 1R 基准风险 r0 或已算出 r_final，仍视作带止损
      if (!hasStop && first.initial_stop == null && ((r0 != null && r0 > 0) || rFinal != null)) {
        hasStop = true;
      }

      const hasPartial = legs.length > 1 && legs.some(l => l && l.partial);
      const posR = (hasPartial && r0 != null && r0 > 0)
        ? +(pnlU / r0).toFixed(2)
        : (rFinal != null ? rFinal : (r0 != null && r0 > 0 ? +(pnlU / r0).toFixed(2) : null));

      positions.push({
        order: g.order,
        entryTs,
        exitTs,
        pnlU: +pnlU.toFixed(2),
        hasStop,
        r0,
        rFinal: posR,
        hasRecord,
      });
    }

    return positions;
  }

  function countTiltViolations(positions) {
    if (positions.length <= 3) return 0;
    const hasTimestamps = positions.every(p => p.entryTs > 0 && p.exitTs > 0);
    if (!hasTimestamps) {
      let streak = 0;
      let violations = 0;
      for (const p of positions) {
        if (streak >= 3) violations++;
        if (p.pnlU < 0) streak++;
        else if (p.pnlU > 0) streak = 0;
      }
      return violations;
    }

    // 有时间戳时：只统计在当前持仓开仓时刻前（exitTs <= p.entryTs）已经平仓的连续亏损
    const byEntry = positions.slice().sort((a, b) => (a.entryTs - b.entryTs) || (a.order - b.order));
    const byExit = positions.slice().sort((a, b) => (a.exitTs - b.exitTs) || (a.order - b.order));
    let violations = 0;
    for (const p of byEntry) {
      let trailingLosses = 0;
      for (let i = byExit.length - 1; i >= 0; i--) {
        const q = byExit[i];
        if (q === p || q.exitTs > p.entryTs) continue;
        if (q.pnlU < 0) trailingLosses++;
        else if (q.pnlU > 0) break;
      }
      if (trailingLosses >= 3) violations++;
    }
    return violations;
  }

  function gradeFor(score) {
    if (score == null) return null;
    if (score >= 85) return 'A';
    if (score >= 70) return 'B';
    if (score >= 50) return 'C';
    return 'D';
  }

  function scoreSession(session) {
    if (!session || typeof session !== 'object') {
      return { score: null, grade: null, watchOnly: true, nPos: 0, parts: null, summaryText: '无会话数据' };
    }
    const positions = mergeSessionPositions(session);
    const nPos = positions.length;
    if (nPos === 0) {
      return {
        score: null,
        grade: null,
        watchOnly: true,
        nPos: 0,
        parts: null,
        summaryText: '空仓观望局（无平仓，不计过程分）',
      };
    }

    // 1) 止损（30）
    const stopOk = positions.filter(p => p.hasStop).length;
    const stopRatio = stopOk / nPos;

    // 2) 风控（25）：亏损且有 R 基准的持仓中 rFinal >= -1.25 的占比
    const lossWithR = positions.filter(p => p.pnlU < 0 && p.rFinal != null);
    const riskApplicable = lossWithR.length > 0;
    const riskOk = lossWithR.filter(p => p.rFinal >= -1.25).length;
    const riskRatio = riskApplicable ? (riskOk / lossWithR.length) : 1;

    // 3) 记录（20）：入场有标签或逻辑理由的占比
    const recOk = positions.filter(p => p.hasRecord).length;
    const recRatio = recOk / nPos;

    // 4) 冷静（10）：连亏 3 笔后又开新仓，每次扣一半，最低 0
    const tiltCount = countTiltViolations(positions);
    const calmRatio = Math.max(0, 1 - 0.5 * tiltCount);

    // 5) 完成度（15）：完成/爆仓且步数 >= 80% 满分；提前揭示按比例；放弃/中断 0 分
    const cond = String(session.cond || '完成');
    const steps = Math.max(0, Math.floor(Number(session.steps) || 0));
    const maxSteps = Math.max(1, Math.floor(Number(session.maxSteps) || 200));
    let compRatio;
    let compDetail;
    if (cond === '放弃' || cond === '中断') {
      compRatio = 0;
      compDetail = `${cond}（0%）`;
    } else if (steps / maxSteps >= 0.8) {
      compRatio = 1;
      compDetail = `${steps}/${maxSteps} 步（达标）`;
    } else {
      compRatio = Math.max(0, Math.min(1, steps / maxSteps));
      compDetail = `${steps}/${maxSteps} 步（提前揭示）`;
    }

    const rawParts = {
      stop: { label: '止损', weight: WEIGHTS.stop, applicable: true, ratio: stopRatio, detail: `${stopOk}/${nPos} 笔带初始止损` },
      risk: {
        label: '风控',
        weight: WEIGHTS.risk,
        applicable: riskApplicable,
        ratio: riskRatio,
        detail: riskApplicable ? `${riskOk}/${lossWithR.length} 笔亏损 ≤1.25R` : '无带 R 亏损单（不计权重）',
      },
      record: { label: '记录', weight: WEIGHTS.record, applicable: true, ratio: recRatio, detail: `${recOk}/${nPos} 笔有入场标签/理由` },
      calm: {
        label: '冷静',
        weight: WEIGHTS.calm,
        applicable: true,
        ratio: calmRatio,
        detail: tiltCount === 0 ? '无连亏3笔后上头开仓' : `连亏3笔后继续开仓 ${tiltCount} 次`,
      },
      completion: { label: '完成', weight: WEIGHTS.completion, applicable: true, ratio: compRatio, detail: compDetail },
    };

    let activeWeight = 0;
    let earnedWeight = 0;
    for (const p of Object.values(rawParts)) {
      if (!p.applicable) continue;
      activeWeight += p.weight;
      earnedWeight += p.weight * p.ratio;
    }

    const scale = activeWeight > 0 ? (100 / activeWeight) : 0;
    const parts = {};
    for (const [k, p] of Object.entries(rawParts)) {
      const maxPts = p.applicable ? +(p.weight * scale).toFixed(1) : 0;
      const earnedPts = p.applicable ? +(p.weight * p.ratio * scale).toFixed(1) : 0;
      parts[k] = {
        ...p,
        max: maxPts,
        earned: earnedPts,
      };
    }

    const score = activeWeight > 0 ? Math.max(0, Math.min(100, Math.round((earnedWeight / activeWeight) * 100))) : 0;
    const grade = gradeFor(score);
    const summaryText = Object.values(parts)
      .map(p => p.applicable ? `${p.label} ${Math.round(p.ratio * 100)}%（${p.detail}）` : `${p.label} —（${p.detail}）`)
      .join('\n');

    return {
      score,
      grade,
      watchOnly: false,
      nPos,
      tiltCount,
      parts,
      summaryText,
    };
  }

  // ==================== 3. 本周目标进度统计 ====================

  function isValidGoalSession(s, minSteps = MIN_VALID_STEPS) {
    if (!s || typeof s !== 'object') return false;
    const cond = String(s.cond || '完成');
    if (cond !== '完成' && cond !== '爆仓') return false;
    const steps = Math.max(0, Math.floor(Number(s.steps) || 0));
    return steps >= minSteps;
  }

  function sessionMatchesFocus(s, focusSym) {
    if (!focusSym || focusSym === 'ALL') return true;
    return sessionSymbolsOf(s).includes(focusSym);
  }

  function weeklyProgress(sessions = [], goalsInput = DEFAULT_GOALS, nowMs = Date.now(), opts = {}) {
    const goals = normalizeGoals(goalsInput);
    const tzOffsetMin = Number.isFinite(opts.tzOffsetMin) ? opts.tzOffsetMin : null;
    const minSteps = Number.isFinite(opts.minSteps) ? opts.minSteps : MIN_VALID_STEPS;
    const { todayYmd, weekStartYmd, weekEndYmd } = getWeekBounds(nowMs, tzOffsetMin);

    let validSessions = 0;
    let totalSteps = 0;
    let scoreSum = 0;
    let scoredCount = 0;
    let totalOrders = 0;
    const weekActiveDays = new Set();
    const allActiveDays = new Set();

    for (const s of (sessions || [])) {
      if (!isValidGoalSession(s, minSteps)) continue;
      if (!sessionMatchesFocus(s, goals.focusSym)) continue;
      const wallMs = extractSessionWallMs(s);
      if (wallMs == null) continue;
      const ymd = toLocalYmd(wallMs, tzOffsetMin);
      if (!ymd) continue;

      allActiveDays.add(ymd);
      if (ymd >= weekStartYmd && ymd <= weekEndYmd) {
        validSessions++;
        totalSteps += Math.max(0, Math.floor(Number(s.steps) || 0));
        weekActiveDays.add(ymd);
        const sc = scoreSession(s);
        totalOrders += sc.nPos || 0;
        if (!sc.watchOnly && sc.score != null) {
          scoreSum += sc.score;
          scoredCount++;
        }
      }
    }

    const activeDays = weekActiveDays.size;
    const todayDone = weekActiveDays.has(todayYmd);
    const avgScore = scoredCount > 0 ? Math.round(scoreSum / scoredCount) : null;

    // 跨周连刷天数（若今日已练从今日起算，否则若昨日已练从昨日起算）
    let streak = 0;
    let cursor = todayDone ? todayYmd : shiftYmd(todayYmd, -1);
    while (cursor && allActiveDays.has(cursor)) {
      streak++;
      cursor = shiftYmd(cursor, -1);
      if (streak > 3650) break;
    }

    const pctSessions = Math.min(100, Math.round((validSessions / Math.max(1, goals.sessions)) * 100));
    const pctDays = Math.min(100, Math.round((activeDays / Math.max(1, goals.days)) * 100));
    const pctScore = goals.minScore <= 0
      ? 100
      : (avgScore != null ? Math.min(100, Math.round((avgScore / goals.minScore) * 100)) : 0);

    const sessionsMet = validSessions >= goals.sessions;
    const daysMet = activeDays >= goals.days;
    const scoreMet = goals.minScore <= 0 || (avgScore != null && avgScore >= goals.minScore);
    const allMet = sessionsMet && daysMet && scoreMet;

    return {
      todayYmd,
      weekStartYmd,
      weekEndYmd,
      validSessions,
      activeDays,
      avgScore,
      avgGrade: gradeFor(avgScore),
      scoredCount,
      steps: totalSteps,
      orders: totalOrders,
      todayDone,
      streak,
      goals,
      pct: {
        sessions: pctSessions,
        days: pctDays,
        score: pctScore,
      },
      met: {
        sessions: sessionsMet,
        days: daysMet,
        score: scoreMet,
      },
      allMet,
    };
  }

  // ==================== 4. 「今日一局」空白区加权随机抽窗 ====================

  function pickTodayWindow(opts = {}) {
    const tfSec = Number(opts.tfSec) || TF_SEC['15m'];
    const forward = Math.max(20, Math.floor(Number(opts.forward) || DEFAULT_GOALS.forward));
    const pre = Math.max(40, Math.floor(Number(opts.pre) || 340)); // warmup(140) + lookback(200)
    const tail = Math.max(10, Math.floor(Number(opts.tail) || 60));
    const nowSec = Number.isFinite(opts.nowSec) ? Math.floor(opts.nowSec) : Math.floor(Date.now() / 1000);
    const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;

    const cov = opts.coverage || {};
    const domainStart = Number.isFinite(cov.domainStart) && cov.domainStart > 0
      ? Math.floor(cov.domainStart)
      : Math.floor(Date.UTC(2017, 7, 17) / 1000);
    const domainEnd = Number.isFinite(cov.domainEnd) && cov.domainEnd > domainStart
      ? Math.floor(cov.domainEnd)
      : nowSec;

    const minStart = Math.ceil((domainStart + (pre + 16) * tfSec) / tfSec) * tfSec;
    const maxStart = Math.floor((Math.min(domainEnd, nowSec) - (forward + tail + 16) * tfSec) / tfSec) * tfSec;
    if (!(maxStart >= minStart)) {
      const fallback = Math.floor((nowSec - (forward + tail + 24) * tfSec) / tfSec) * tfSec;
      return { targetStartSec: fallback, fromGap: false, gapStartTs: null, gapEndTs: null };
    }

    const gaps = Array.isArray(opts.gaps) ? opts.gaps : [];

    const buildEligible = requireFullForward => {
      const list = [];
      for (const g of gaps) {
        if (!g) continue;
        const gs = Number(g.startTs);
        const ge = Number(g.endTs);
        if (!Number.isFinite(gs) || !Number.isFinite(ge) || !(ge > gs)) continue;
        const lo = Math.max(minStart, Math.ceil(gs / tfSec) * tfSec);
        const hiRaw = requireFullForward ? (ge - forward * tfSec) : ge;
        const hi = Math.min(maxStart, Math.floor(hiRaw / tfSec) * tfSec);
        if (hi >= lo) {
          list.push({ lo, hi, weight: (hi - lo) + tfSec, startTs: gs, endTs: ge });
        }
      }
      return list;
    };

    const pickFromEligible = list => {
      let totalW = 0;
      for (const item of list) totalW += item.weight;
      let r = Math.max(0, Math.min(0.999999999, Number(rng()) || 0)) * totalW;
      let chosen = list[list.length - 1];
      for (const item of list) {
        r -= item.weight;
        if (r <= 0) { chosen = item; break; }
      }
      const nSlots = Math.floor((chosen.hi - chosen.lo) / tfSec) + 1;
      const r2 = Math.max(0, Math.min(0.999999999, Number(rng()) || 0));
      const slot = Math.min(nSlots - 1, Math.floor(r2 * nSlots));
      return {
        targetStartSec: chosen.lo + slot * tfSec,
        fromGap: true,
        gapStartTs: chosen.startTs,
        gapEndTs: chosen.endTs,
      };
    };

    const strict = buildEligible(true);
    if (strict.length) return pickFromEligible(strict);

    const relaxed = buildEligible(false);
    if (relaxed.length) return pickFromEligible(relaxed);

    // 无可用空白段时回退到全历史合法范围随机
    const nSlots = Math.floor((maxStart - minStart) / tfSec) + 1;
    const r = Math.max(0, Math.min(0.999999999, Number(rng()) || 0));
    const slot = Math.min(nSlots - 1, Math.floor(r * nSlots));
    return {
      targetStartSec: minStart + slot * tfSec,
      fromGap: false,
      gapStartTs: null,
      gapEndTs: null,
    };
  }

  // ==================== 5. 题目确认：9 类行情标签（3×3 状态转移矩阵）与分行情统计 ====================

  const REGIME_TAGS = Object.freeze([
    Object.freeze({ id: '上涨趋势',   group: 'up',   label: '上涨趋势',   short: '上涨' }),
    Object.freeze({ id: '上涨转震荡', group: 'up',   label: '上涨转震荡', short: '涨→震' }),
    Object.freeze({ id: '上涨转下跌', group: 'up',   label: '上涨转下跌', short: '涨→跌' }),
    Object.freeze({ id: '震荡趋势',   group: 'flat', label: '震荡趋势',   short: '震荡' }),
    Object.freeze({ id: '震荡转上涨', group: 'flat', label: '震荡转上涨', short: '震→涨' }),
    Object.freeze({ id: '震荡转下跌', group: 'flat', label: '震荡转下跌', short: '震→跌' }),
    Object.freeze({ id: '下跌趋势',   group: 'down', label: '下跌趋势',   short: '下跌' }),
    Object.freeze({ id: '下跌转震荡', group: 'down', label: '下跌转震荡', short: '跌→震' }),
    Object.freeze({ id: '下跌转上涨', group: 'down', label: '下跌转上涨', short: '跌→涨' }),
  ]);

  const REGIME_BY_ID = Object.freeze(Object.fromEntries(REGIME_TAGS.map(r => [r.id, r])));
  const REGIME_ALIASES = Object.freeze({ '振荡趋势': '震荡趋势' });

  function normalizeRegimeTag(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const mapped = REGIME_ALIASES[s] || s;
    return REGIME_BY_ID[mapped] ? mapped : '';
  }

  function regimeInfo(raw) {
    const id = normalizeRegimeTag(raw);
    return id ? REGIME_BY_ID[id] : null;
  }

  function computeRegimeStats(sessions = [], opts = {}) {
    const symFilter = String(opts.symFilter || 'ALL').trim().toUpperCase() || 'ALL';
    const modeFilter = String(opts.modeFilter || 'all').trim().toLowerCase() || 'all';
    const buckets = new Map();
    for (const r of REGIME_TAGS) {
      buckets.set(r.id, {
        tag: r.id,
        group: r.group,
        short: r.short,
        sessions: 0,
        orders: 0,
        wins: 0,
        totalPnl: 0,
        scoreSum: 0,
        scoredCount: 0,
        rSum: 0,
        rCount: 0,
      });
    }

    let totalSessions = 0;
    let confirmedSessions = 0;
    let unconfirmedCount = 0;

    for (const s of (sessions || [])) {
      if (!s || typeof s !== 'object') continue;
      const cond = String(s.cond || '完成');
      if (cond !== '完成' && cond !== '爆仓') continue;
      const isCrypto = s.mode === 'crypto_intraday';
      if (modeFilter === 'crypto' && !isCrypto) continue;
      if (modeFilter === 'trainer' && isCrypto) continue;
      if (symFilter !== 'ALL' && !sessionMatchesFocus(s, symFilter)) continue;

      totalSessions++;
      const tag = normalizeRegimeTag(s.regimeTag);
      if (!tag) {
        unconfirmedCount++;
        continue;
      }
      confirmedSessions++;
      const b = buckets.get(tag);
      b.sessions++;

      const positions = mergeSessionPositions(s);
      if (symFilter !== 'ALL' && sessionSymbolsOf(s).length > 1) {
        // 多币局按单品种筛选时，仅累加该品种的成交盈亏与胜率
        const rawTrades = Array.isArray(s.trades) ? s.trades : [];
        const symTrades = rawTrades.filter(t => normalizeSym(t?.sym, t?.symbol) === symFilter);
        const symPos = mergeSessionPositions({ ...s, trades: symTrades });
        b.orders += symPos.length;
        for (const p of symPos) {
          if (p.pnlU > 0) b.wins++;
          b.totalPnl += p.pnlU;
          if (p.rFinal != null) { b.rSum += p.rFinal; b.rCount++; }
        }
      } else {
        b.orders += positions.length;
        if (positions.length > 0) {
          for (const p of positions) {
            if (p.pnlU > 0) b.wins++;
            b.totalPnl += p.pnlU;
            if (p.rFinal != null) { b.rSum += p.rFinal; b.rCount++; }
          }
        } else if (Number.isFinite(Number(s.pnl))) {
          b.totalPnl += Number(s.pnl);
        }
      }

      const sc = scoreSession(s);
      if (!sc.watchOnly && sc.score != null) {
        b.scoreSum += sc.score;
        b.scoredCount++;
      }
    }

    const rows = [];
    for (const r of REGIME_TAGS) {
      const b = buckets.get(r.id);
      if (b.sessions === 0) continue;
      const avgScore = b.scoredCount > 0 ? Math.round(b.scoreSum / b.scoredCount) : null;
      rows.push({
        tag: b.tag,
        group: b.group,
        short: b.short,
        sessions: b.sessions,
        orders: b.orders,
        wins: b.wins,
        winRate: b.orders > 0 ? +((b.wins / b.orders) * 100).toFixed(1) : null,
        totalPnl: +b.totalPnl.toFixed(2),
        avgSessionPnl: +(b.totalPnl / b.sessions).toFixed(2),
        avgScore,
        avgGrade: gradeFor(avgScore),
        scoredCount: b.scoredCount,
        avgR: b.rCount > 0 ? +(b.rSum / b.rCount).toFixed(2) : null,
      });
    }

    return {
      rows,
      totalSessions,
      confirmedSessions,
      unconfirmedCount,
      confirmedPct: totalSessions > 0 ? Math.round((confirmedSessions / totalSessions) * 100) : 0,
    };
  }

  return {
    STORAGE_KEY,
    CELEBRATE_KEY,
    MIN_VALID_STEPS,
    VALID_TFS,
    VALID_FORWARDS,
    VALID_FOCUS_SYMS,
    TF_SEC,
    DEFAULT_GOALS,
    WEIGHTS,
    REGIME_TAGS,
    normalizeSym,
    sessionSymbolsOf,
    toLocalYmd,
    getWeekBounds,
    normalizeGoals,
    loadGoals,
    saveGoals,
    scoreSession,
    gradeFor,
    isValidGoalSession,
    weeklyProgress,
    pickTodayWindow,
    normalizeRegimeTag,
    regimeInfo,
    computeRegimeStats,
  };
});
