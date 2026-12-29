// js/35-home-hub-core.js — 复盘主页（Home Hub）纯逻辑聚合内核（零 DOM / 网络依赖 UMD）
// 口径 100% 对齐 ReviewCalendarCore（完成/爆仓计数、手动复盘去重、多币全局计 1 次且含 BTC 归属 BTC 1 次）
// 与 PracticeGoalsCore（周一~周日本地周边界、周目标有效局、连刷天数）及 CoverageCore（BTC 1D/4H/1H/15m 覆盖率）。
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof root !== 'undefined' && root) root.HomeHubCore = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  const VERSION = 1;
  const MIN_VALID_GOAL_STEPS = 30;
  const DEFAULT_GOALS = Object.freeze({
    focusSym: 'BTC',
    tf: '15m',
    forward: 200,
    sessions: 35,
    days: 5,
    minScore: 70,
  });

  const _reqCache = Object.create(null);
  function _tryReq(rel) {
    if (typeof require !== 'function') return null;
    if (rel in _reqCache) return _reqCache[rel];
    try { _reqCache[rel] = require(rel); } catch { _reqCache[rel] = null; }
    return _reqCache[rel];
  }

  const pad2 = n => (n < 10 ? `0${n}` : String(n));

  function finiteNumOrNull(v) {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  // ==================== 1. 周期规范化与三档分类 ====================

  const TF_NORM_MAP = Object.freeze({
    '1m': '1m', '1M': '1m',
    '3m': '3m', '3M': '3m',
    '5m': '5m', '5M': '5m',
    '15m': '15m', '15M': '15m',
    '30m': '30m', '30M': '30m',
    '1h': '1H', '1H': '1H',
    '2h': '2H', '2H': '2H',
    '4h': '4H', '4H': '4H',
    '6h': '6H', '6H': '6H',
    '8h': '8H', '8H': '8H',
    '12h': '12H', '12H': '12H',
    '1d': '1D', '1D': '1D', 'd': '1D', 'D': '1D',
    '1w': '1W', '1W': '1W', 'w': '1W', 'W': '1W',
  });

  function normalizeTf(tf) {
    const raw = String(tf || '').trim();
    if (!raw) return '1D';
    if (TF_NORM_MAP[raw]) return TF_NORM_MAP[raw];
    const mMin = /^(\d+)m$/i.exec(raw);
    if (mMin) return `${mMin[1]}m`;
    const mHr = /^(\d+)h$/i.exec(raw);
    if (mHr) return `${mHr[1]}H`;
    const mDay = /^(\d+)d$/i.exec(raw);
    if (mDay) return `${mDay[1]}D`;
    const mWk = /^(\d+)w$/i.exec(raw);
    if (mWk) return `${mWk[1]}W`;
    return raw.toUpperCase();
  }

  function classifyTfBucket(tf) {
    const n = normalizeTf(tf);
    if (/^\d+m$/.test(n)) return 'minute';
    if (/^\d+H$/.test(n)) return 'hourly';
    return 'daily'; // 1D、1W 及其他日线/周线级均归入 daily
  }

  // ==================== 2. 品种与本地日期工具（对齐 ReviewCalendarCore / PracticeGoalsCore） ====================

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
    const out = [];
    const seen = new Set();
    const push = v => {
      const n = normalizeTickerSym(v, '');
      if (n && !seen.has(n)) { seen.add(n); out.push(n); }
    };
    if (s.mode === 'crypto_intraday') {
      if (Array.isArray(s.symbols) && s.symbols.length) s.symbols.forEach(push);
      else String(s.sym || '').split('+').forEach(push);
      return out;
    }
    if (Array.isArray(s.symbols) && s.symbols.length) {
      s.symbols.forEach(push);
      return out;
    }
    const sym = normalizeTickerSym(s.sym, s.symbol);
    return sym ? [sym] : [];
  }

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

  function formatYmdParts(y, m, d) {
    return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  function shiftYmd(ymd, deltaDays) {
    const p = parseYmd(ymd);
    if (!p) return '';
    const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + deltaDays));
    return formatYmdParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }

  function getWeekBounds(nowMs = Date.now(), tzOffsetMin = null) {
    const todayYmd = toLocalYmd(nowMs, tzOffsetMin);
    const p = parseYmd(todayYmd);
    if (!p) return { todayYmd: '', weekStartYmd: '', weekEndYmd: '' };
    const dow = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay(); // 0=Sun..6=Sat
    const daysSinceMon = (dow + 6) % 7; // 0=Mon..6=Sun
    const weekStartYmd = shiftYmd(todayYmd, -daysSinceMon);
    const weekEndYmd = shiftYmd(weekStartYmd, 6);
    return { todayYmd, weekStartYmd, weekEndYmd };
  }

  function extractSessionWallMs(s) {
    if (!s || typeof s !== 'object') return null;
    for (const cand of [s.ts, s.savedAt, s.id]) {
      const n = finiteNumOrNull(cand);
      if (n != null && n > 1577836800000 && n < 4102444800000) return n;
    }
    return null;
  }

  function extractJournalWallMs(r) {
    if (!r || typeof r !== 'object') return null;
    const explicit = finiteNumOrNull(r.closed_wall_ts ?? r.wall_ts ?? r.savedAt);
    if (explicit != null && explicit > 1e12) return explicit;
    const tid = String(r.trade_id || '');
    const m = /^tr-([0-9a-z]+)-/i.exec(tid);
    if (m) {
      const parsed = parseInt(m[1], 36);
      if (Number.isFinite(parsed) && parsed > 1577836800000 && parsed < 4102444800000) return parsed;
    }
    return null;
  }

  function isFinalCloseLeg(r) {
    if (!r) return false;
    if (r.partial === true) return false;
    const ratio = Number(r.ratio);
    if (Number.isFinite(ratio) && ratio > 0 && ratio < 0.999) return false;
    return true;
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

  function mergeLegsToClosedStats(legs) {
    const groups = new Map();
    for (const r of (legs || [])) {
      if (!r || typeof r !== 'object') continue;
      const pk = tradePosKeyOf(r, '');
      if (!groups.has(pk)) groups.set(pk, []);
      groups.get(pk).push(r);
    }
    let orders = 0;
    let wins = 0;
    let pnl = 0;
    for (const arr of groups.values()) {
      let legPnl = 0;
      let closed = false;
      for (const leg of arr) {
        legPnl += Number(leg.pnl_u) || 0;
        if (isFinalCloseLeg(leg)) closed = true;
      }
      if (!closed) continue;
      orders++;
      if (legPnl > 0) wins++;
      pnl += legPnl;
    }
    return { orders, wins, pnl: +pnl.toFixed(2) };
  }

  function emptyByTf() {
    return { '1W': 0, '1D': 0, '4H': 0, '1H': 0, '15m': 0 };
  }

  function addTfCount(byTf, tf, delta = 1) {
    if (tf in byTf) byTf[tf] += delta;
  }

  function normalizeGoals(raw) {
    const pgc = root.PracticeGoalsCore || _tryReq('./34-practice-goals-core.js');
    if (pgc && typeof pgc.normalizeGoals === 'function') return pgc.normalizeGoals(raw);
    const src = (raw && typeof raw === 'object') ? raw : {};
    const focusSym = ['BTC', 'ETH', 'SOL', 'ALL'].includes(String(src.focusSym || '').toUpperCase())
      ? String(src.focusSym).toUpperCase() : DEFAULT_GOALS.focusSym;
    const tf = ['15m', '1H', '4H'].includes(src.tf) ? src.tf : DEFAULT_GOALS.tf;
    const fwdRaw = Number(src.forward);
    const forward = [100, 200, 300].includes(fwdRaw) ? fwdRaw : DEFAULT_GOALS.forward;
    const sessRaw = Math.round(Number(src.sessions));
    const sessions = (Number.isFinite(sessRaw) && sessRaw >= 1 && sessRaw <= 200) ? sessRaw : DEFAULT_GOALS.sessions;
    const daysRaw = Math.round(Number(src.days));
    const days = (Number.isFinite(daysRaw) && daysRaw >= 1 && daysRaw <= 7) ? daysRaw : DEFAULT_GOALS.days;
    const scoreRaw = Math.round(Number(src.minScore));
    const minScore = (Number.isFinite(scoreRaw) && scoreRaw >= 0 && scoreRaw <= 100) ? scoreRaw : DEFAULT_GOALS.minScore;
    return { focusSym, tf, forward, sessions, days, minScore };
  }

  // ==================== 3. BTC 四级别覆盖率集成（委托 CoverageCore） ====================

  function computeBtcCoverage(sessions, opts = {}) {
    const emptyCov = () => ({ pct: 0, coveredBars: 0, totalBars: 0, maxDepth: 0 });
    const result = {
      '1D': emptyCov(),
      '4H': emptyCov(),
      '1H': emptyCov(),
      '15m': emptyCov(),
    };
    const covCore = opts.coverageCore || root.CoverageCore || _tryReq('./32-coverage-core.js');
    if (!covCore) return result;

    const nowSec = Number.isFinite(opts.nowMs) ? Math.floor(opts.nowMs / 1000) : Math.floor(Date.now() / 1000);
    const manualStore = opts.manualCoverageStore || null;

    // 1) BTC 4H / 1H / 15m（复用 aggregateCryptoCoverage）
    if (typeof covCore.aggregateCryptoCoverage === 'function') {
      try {
        const agg = covCore.aggregateCryptoCoverage({
          symbols: ['BTC'],
          tfs: ['4H', '1H', '15m'],
          sessions,
          manualStore,
          nowSec,
        });
        for (const tf of ['4H', '1H', '15m']) {
          const r = agg?.matrix?.[tf]?.bySymbol?.BTC;
          if (r) {
            result[tf] = {
              pct: Number.isFinite(r.pct) ? r.pct : 0,
              coveredBars: Number.isFinite(r.coveredBars) ? r.coveredBars : 0,
              totalBars: Number.isFinite(r.totalBars) ? r.totalBars : 0,
              maxDepth: Number.isFinite(r.maxDepth) ? r.maxDepth : 0,
            };
          }
        }
      } catch {}
    }

    // 2) BTC 1D（复用 extractIntervalsFromSessions + combineIntervals + computeSymbolCoverage）
    if (typeof covCore.computeSymbolCoverage === 'function' && typeof covCore.extractIntervalsFromSessions === 'function') {
      try {
        const normManual = typeof covCore.normalizeManualStore === 'function'
          ? covCore.normalizeManualStore(manualStore)
          : { v: 1, updatedAt: 0, passes: {}, deleted: {} };
        const sessByKey = covCore.extractIntervalsFromSessions(sessions, {
          manifest: opts.manifest,
          timesByKey: opts.timesByKey,
        });
        const mergedByKey = typeof covCore.combineIntervals === 'function'
          ? covCore.combineIntervals(sessByKey, normManual, {})
          : sessByKey;
        const btcKey = typeof covCore.keyOf === 'function' ? covCore.keyOf('BTC', '1D') : 'BTC|1D';
        const btcTimes = opts.timesByKey?.[btcKey] || null;
        const btcManifest = opts.manifest?.symbols?.BTC || null;
        const fallbackStart = covCore.CRYPTO_INCEPTION?.BTC || 1502942400; // 2017-08-17 BTC 24/7 起点
        const fallbackTotal = Math.max(1, Math.floor((Math.max(nowSec, fallbackStart + 86400) - fallbackStart) / 86400));
        const r1d = covCore.computeSymbolCoverage({
          sym: 'BTC',
          tf: '1D',
          intervals: mergedByKey[btcKey] || [],
          times: btcTimes,
          manifestEntry: btcManifest,
          ...(!btcTimes && !btcManifest ? { domainStart: fallbackStart, domainEnd: nowSec, totalBars: fallbackTotal } : {}),
          nowSec,
        });
        if (r1d) {
          result['1D'] = {
            pct: Number.isFinite(r1d.pct) ? r1d.pct : 0,
            coveredBars: Number.isFinite(r1d.coveredBars) ? r1d.coveredBars : 0,
            totalBars: Number.isFinite(r1d.totalBars) ? r1d.totalBars : 0,
            maxDepth: Number.isFinite(r1d.maxDepth) ? r1d.maxDepth : 0,
          };
        }
      } catch {}
    }

    return result;
  }

  // ==================== 4. 中断练习与加密草稿检测 ====================

  function normalizeCryptoDraft(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const syms = Array.isArray(raw.symbols) && raw.symbols.length
      ? raw.symbols.map(s => String(s || '').trim().toUpperCase()).filter(Boolean)
      : (raw.sym ? [String(raw.sym).trim().toUpperCase()] : []);
    const symLabel = String(raw.symLabel || syms.join('+') || '').trim();
    if (!symLabel) return null;
    const tf = normalizeTf(raw.tf || raw.baseTf || '1H');
    const step = Math.max(0, Math.floor(Number(raw.step ?? raw.steps) || 0));
    const forward = Math.max(20, Math.floor(Number(raw.forward ?? raw.maxSteps) || 200));
    const savedAt = finiteNumOrNull(raw.savedAt ?? raw.ts) || 0;
    return { symLabel, tf, step, forward, savedAt };
  }

  // ==================== 5. 主聚合入口 computeHomeOverview ====================

  function heatLevelFor(reviewCount, absVal, maxAbsVal) {
    if (!(reviewCount > 0)) return 0;
    if (maxAbsVal > 0 && absVal > 0) {
      const ratio = absVal / maxAbsVal;
      if (ratio >= 0.72) return 4;
      if (ratio >= 0.42) return 3;
      if (ratio >= 0.16) return 2;
      return 1;
    }
    if (reviewCount >= 6) return 4;
    if (reviewCount >= 4) return 3;
    if (reviewCount >= 2) return 2;
    return 1;
  }

  function computeHomeOverview(sessions = [], journal = [], opts = {}) {
    const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
    const tzOffsetMin = Number.isFinite(opts.tzOffsetMin) ? opts.tzOffsetMin : null;
    const calSymFilter = String(opts.calSymFilter || 'ALL').trim().toUpperCase() === 'BTC' ? 'BTC' : 'ALL';
    const { todayYmd, weekStartYmd, weekEndYmd } = getWeekBounds(nowMs, tzOffsetMin);
    const todayParts = parseYmd(todayYmd) || { y: new Date(nowMs).getFullYear(), m: new Date(nowMs).getMonth() + 1, d: 1 };
    const calYear = Math.max(2000, Math.min(2100, Math.floor(Number(opts.monthYear) || todayParts.y)));
    const calMonth = Math.max(1, Math.min(12, Math.floor(Number(opts.monthNum) || todayParts.m)));

    const seenTradeIds = new Set();
    const seenRecKeys = new Set();
    const markSeen = (r, fbSym) => {
      if (r?.trade_id) seenTradeIds.add(String(r.trade_id));
      const rk = tradeRecKeyOf(r, fbSym);
      if (rk) seenRecKeys.add(rk);
    };
    const isSeen = (r, fbSym) =>
      (r?.trade_id && seenTradeIds.has(String(r.trade_id))) || seenRecKeys.has(tradeRecKeyOf(r, fbSym));

    const validEvents = [];
    let latestInterrupted = null;

    // 1) PracticeStore 历史局（经典盲测 + 加密复盘）
    for (const s of (sessions || [])) {
      if (!s || typeof s !== 'object') continue;
      const cond = String(s.cond || '完成');
      const syms = sessionSymbolsOf(s);
      const isCrypto = s.mode === 'crypto_intraday';
      const tf = normalizeTf(s.tf || (isCrypto ? '1H' : '1D'));

      if (cond === '中断' && !isCrypto && syms.length) {
        const savedAt = extractSessionWallMs(s) || 0;
        if (!latestInterrupted || savedAt > latestInterrupted.savedAt) {
          latestInterrupted = {
            id: s.id,
            sym: syms[0],
            tf,
            steps: Math.max(0, Math.floor(Number(s.steps) || 0)),
            maxSteps: Math.max(20, Math.floor(Number(s.maxSteps ?? s.maxStep) || 200)),
            savedAt,
          };
        }
      }

      if (cond === '进行中') continue;

      const legsBySym = new Map();
      for (const r of (Array.isArray(s.trades) ? s.trades : [])) {
        if (!r || typeof r !== 'object') continue;
        const rSym = normalizeTickerSym(r.sym, r.symbol) || (syms.length === 1 ? syms[0] : '');
        if (!rSym) continue;
        markSeen(r, rSym);
        if (!legsBySym.has(rSym)) legsBySym.set(rSym, []);
        legsBySym.get(rSym).push(r);
      }

      const isValid = cond === '完成' || cond === '爆仓';
      if (!isValid || !syms.length) continue;

      const wallMs = extractSessionWallMs(s);
      if (wallMs == null) continue;
      const ymd = toLocalYmd(wallMs, tzOffsetMin);
      if (!ymd) continue;

      const symSlices = Object.create(null);
      let totalOrders = 0;
      let totalWins = 0;
      let sumSymPnl = 0;
      for (const sym of syms) {
        const st = mergeLegsToClosedStats(legsBySym.get(sym) || []);
        symSlices[sym] = st;
        totalOrders += st.orders;
        totalWins += st.wins;
        sumSymPnl += st.pnl;
      }
      const explicitPnl = finiteNumOrNull(s.pnl);
      const totalPnl = explicitPnl != null ? +explicitPnl.toFixed(2) : +sumSymPnl.toFixed(2);
      // 单品种局若显式保存了整局 pnl 而单笔明细不完整，确保单品种切片一致
      if (syms.length === 1 && explicitPnl != null && symSlices[syms[0]].orders === 0 && totalPnl !== 0) {
        symSlices[syms[0]].pnl = totalPnl;
      }

      validEvents.push({
        source: isCrypto ? 'crypto' : 'trainer',
        ymd,
        wallMs,
        tf,
        bucket: classifyTfBucket(tf),
        symbols: syms,
        totalPnl,
        orders: totalOrders,
        wins: totalWins,
        symSlices,
      });
    }

    // 2) 手动复盘成交（chan_journal_v1 mode === 'replay'），按 (ymd, sym, tfBucket) 去重聚合
    const manualGroups = new Map();
    for (const r of (journal || [])) {
      if (!r || typeof r !== 'object') continue;
      if (r.mode !== 'replay') continue;
      const sym = normalizeTickerSym(r.sym, r.symbol);
      if (!sym) continue;
      if (isSeen(r, sym)) continue;
      const wallMs = extractJournalWallMs(r);
      if (wallMs == null) continue;
      const ymd = toLocalYmd(wallMs, tzOffsetMin);
      if (!ymd) continue;
      const tf = normalizeTf(r.tf || '1D');
      const bucket = classifyTfBucket(tf);
      const gk = `${ymd}|${sym}|${bucket}`;
      if (!manualGroups.has(gk)) {
        manualGroups.set(gk, { ymd, sym, bucket, tfCounts: new Map(), wallMs, legs: [] });
      }
      const g = manualGroups.get(gk);
      g.legs.push(r);
      g.tfCounts.set(tf, (g.tfCounts.get(tf) || 0) + 1);
      if (wallMs > g.wallMs) g.wallMs = wallMs;
    }

    for (const g of manualGroups.values()) {
      const st = mergeLegsToClosedStats(g.legs);
      if (st.orders <= 0) continue; // 未完整平仓不计入复盘次数
      let mainTf = '1D';
      let maxCnt = -1;
      for (const [k, cnt] of g.tfCounts.entries()) {
        if (cnt > maxCnt) { maxCnt = cnt; mainTf = k; }
      }
      const symSlices = Object.create(null);
      symSlices[g.sym] = st;
      validEvents.push({
        source: 'manual',
        ymd: g.ymd,
        wallMs: g.wallMs,
        tf: mainTf,
        bucket: g.bucket,
        symbols: [g.sym],
        totalPnl: st.pnl,
        orders: st.orders,
        wins: st.wins,
        symSlices,
      });
    }

    // 3) 一次遍历聚合 history / week / btc / miniCalendar
    const history = {
      total: 0,
      daily: 0,
      hourly: 0,
      minute: 0,
      byTf: emptyByTf(),
      orders: 0,
      wins: 0,
      winRate: null,
    };
    const week = {
      total: 0,
      daily: 0,
      hourly: 0,
      minute: 0,
      byTf: emptyByTf(),
      activeDays: 0,
      streak: 0,
      todayCount: 0,
      todayDone: false,
      weekStartYmd,
      weekEndYmd,
      todayYmd,
      goal: null,
    };
    const btc = {
      total: 0,
      daily: 0,
      hourly: 0,
      minute: 0,
      byTf: emptyByTf(),
      weekTotal: 0,
      weekDaily: 0,
      weekHourly: 0,
      weekMinute: 0,
      weekByTf: emptyByTf(),
      coverage: null,
    };

    const allActiveDays = new Set();
    const weekActiveDays = new Set();
    const calDayMap = Object.create(null);

    const ensureCalDay = ymd => {
      if (!calDayMap[ymd]) {
        calDayMap[ymd] = { reviewCount: 0, totalPnl: 0, orders: 0, wins: 0 };
      }
      return calDayMap[ymd];
    };

    for (const ev of validEvents) {
      // 全局历史累计
      history.total++;
      history[ev.bucket]++;
      addTfCount(history.byTf, ev.tf, 1);
      history.orders += ev.orders;
      history.wins += ev.wins;
      allActiveDays.add(ev.ymd);

      // 本周复盘（周一 ~ 周日）
      const inWeek = ev.ymd >= weekStartYmd && ev.ymd <= weekEndYmd;
      if (inWeek) {
        week.total++;
        week[ev.bucket]++;
        addTfCount(week.byTf, ev.tf, 1);
        weekActiveDays.add(ev.ymd);
        if (ev.ymd === todayYmd) week.todayCount++;
      }

      // BTC 专项统计（含 BTC 即计 1 次，绝不因多币重复计数）
      if (ev.symbols.includes('BTC')) {
        btc.total++;
        btc[ev.bucket]++;
        addTfCount(btc.byTf, ev.tf, 1);
        if (inWeek) {
          btc.weekTotal++;
          if (ev.bucket === 'daily') btc.weekDaily++;
          else if (ev.bucket === 'hourly') btc.weekHourly++;
          else btc.weekMinute++;
          addTfCount(btc.weekByTf, ev.tf, 1);
        }
      }

      // 迷你日历按 calSymFilter 投影
      if (calSymFilter === 'ALL' || ev.symbols.includes(calSymFilter)) {
        const d = ensureCalDay(ev.ymd);
        const slice = calSymFilter === 'ALL' ? null : ev.symSlices[calSymFilter];
        d.reviewCount++;
        d.totalPnl = +(d.totalPnl + (slice ? slice.pnl : ev.totalPnl)).toFixed(2);
        d.orders += slice ? slice.orders : ev.orders;
        d.wins += slice ? slice.wins : ev.wins;
      }
    }

    history.winRate = history.orders > 0 ? +((history.wins / history.orders) * 100).toFixed(1) : null;
    week.activeDays = weekActiveDays.size;
    week.todayDone = week.todayCount > 0;

    // 跨周连刷天数（今日已练从今日起算，否则从昨日起算）
    let streak = 0;
    if (todayYmd) {
      let cursor = allActiveDays.has(todayYmd) ? todayYmd : shiftYmd(todayYmd, -1);
      while (cursor && allActiveDays.has(cursor) && streak < 3660) {
        streak++;
        cursor = shiftYmd(cursor, -1);
      }
    }
    week.streak = streak;

    // 4) 周目标进度（优先委托 PracticeGoalsCore.weeklyProgress，未加载时使用同构兜底）
    const goalsCfg = normalizeGoals(opts.goals);
    const pgc = root.PracticeGoalsCore || _tryReq('./34-practice-goals-core.js');
    if (pgc && typeof pgc.weeklyProgress === 'function') {
      const wp = pgc.weeklyProgress(sessions, goalsCfg, nowMs, { tzOffsetMin });
      week.goal = {
        focusSym: wp.goals.focusSym,
        sessionsTarget: wp.goals.sessions,
        daysTarget: wp.goals.days,
        activeDays: wp.activeDays,
        minScore: wp.goals.minScore,
        avgScore: wp.avgScore ?? null,
        avgGrade: wp.avgGrade ?? null,
        scoreMet: wp.met ? !!wp.met.score : true,
        validSessions: wp.validSessions,
        pctSessions: wp.pct.sessions,
        pctDays: wp.pct.days,
        allMet: wp.allMet,
        tf: wp.goals.tf,
        forward: wp.goals.forward,
      };
    } else {
      let validSessions = 0;
      const goalDays = new Set();
      for (const s of (sessions || [])) {
        if (!s || typeof s !== 'object') continue;
        const cond = String(s.cond || '完成');
        if (cond !== '完成' && cond !== '爆仓') continue;
        if (Math.floor(Number(s.steps) || 0) < MIN_VALID_GOAL_STEPS) continue;
        if (goalsCfg.focusSym !== 'ALL' && !sessionSymbolsOf(s).includes(goalsCfg.focusSym)) continue;
        const wallMs = extractSessionWallMs(s);
        if (wallMs == null) continue;
        const ymd = toLocalYmd(wallMs, tzOffsetMin);
        if (ymd >= weekStartYmd && ymd <= weekEndYmd) {
          validSessions++;
          goalDays.add(ymd);
        }
      }
      const pctSessions = Math.min(100, Math.round((validSessions / Math.max(1, goalsCfg.sessions)) * 100));
      const pctDays = Math.min(100, Math.round((goalDays.size / Math.max(1, goalsCfg.days)) * 100));
      week.goal = {
        focusSym: goalsCfg.focusSym,
        sessionsTarget: goalsCfg.sessions,
        daysTarget: goalsCfg.days,
        activeDays: goalDays.size,
        minScore: goalsCfg.minScore ?? 70,
        avgScore: null,
        avgGrade: null,
        scoreMet: true,
        validSessions,
        pctSessions,
        pctDays,
        allMet: validSessions >= goalsCfg.sessions && goalDays.size >= goalsCfg.days,
        tf: goalsCfg.tf,
        forward: goalsCfg.forward,
      };
    }

    // 5) BTC 四级覆盖率
    btc.coverage = computeBtcCoverage(sessions, { ...opts, nowMs });

    // 6) 精炼当月 7 列日历（周一为首）
    const firstDt = new Date(Date.UTC(calYear, calMonth - 1, 1));
    const daysInMonth = new Date(Date.UTC(calYear, calMonth, 0)).getUTCDate();
    const leadOffset = (firstDt.getUTCDay() + 6) % 7;
    const totalCells = Math.ceil((leadOffset + daysInMonth) / 7) * 7;

    let monthReviews = 0;
    let monthActiveDays = 0;
    let monthOrders = 0;
    let monthWins = 0;
    let monthPnl = 0;
    let maxAbsDayVal = 0;

    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = formatYmdParts(calYear, calMonth, d);
      const day = calDayMap[ymd];
      if (!day || !(day.reviewCount > 0)) continue;
      monthReviews += day.reviewCount;
      monthActiveDays++;
      monthOrders += day.orders;
      monthWins += day.wins;
      monthPnl = +(monthPnl + day.totalPnl).toFixed(2);
      const avgPnl = day.totalPnl / day.reviewCount;
      maxAbsDayVal = Math.max(maxAbsDayVal, Math.abs(avgPnl));
    }

    const cells = [];
    for (let idx = 0; idx < totalCells; idx++) {
      const dt = new Date(Date.UTC(calYear, calMonth - 1, 1 - leadOffset + idx));
      const cy = dt.getUTCFullYear();
      const cm = dt.getUTCMonth() + 1;
      const cd = dt.getUTCDate();
      const ymd = formatYmdParts(cy, cm, cd);
      const inMonth = cy === calYear && cm === calMonth;
      const day = calDayMap[ymd] || null;
      const reviewCount = day ? day.reviewCount : 0;
      const totalPnl = day ? day.totalPnl : 0;
      const avgSessionPnl = reviewCount > 0 ? +(totalPnl / reviewCount).toFixed(2) : null;
      const winRate = day && day.orders > 0 ? +((day.wins / day.orders) * 100).toFixed(1) : null;
      const pnlSign = reviewCount <= 0
        ? 'none'
        : (totalPnl > 0 ? 'up' : (totalPnl < 0 ? 'down' : 'flat'));

      cells.push({
        ymd,
        day: cd,
        inMonth,
        isToday: ymd === todayYmd,
        reviewCount,
        totalPnl,
        avgSessionPnl,
        winRate,
        heatLevel: inMonth ? heatLevelFor(reviewCount, Math.abs(avgSessionPnl ?? totalPnl), maxAbsDayVal) : 0,
        pnlSign,
      });
    }

    const miniCalendar = {
      year: calYear,
      month: calMonth,
      symFilter: calSymFilter,
      todayYmd,
      monthReviews,
      monthActiveDays,
      monthOrders,
      monthWins,
      monthWinRate: monthOrders > 0 ? +((monthWins / monthOrders) * 100).toFixed(1) : null,
      monthPnl,
      cells,
    };

    const resumable = {
      cryptoDraft: normalizeCryptoDraft(opts.cryptoDraft),
      trainerInterrupted: latestInterrupted,
    };

    const reviewLoop = computeReviewLoopSummary(sessions);

    return {
      history,
      week,
      btc,
      miniCalendar,
      resumable,
      reviewLoop,
    };
  }

  // 轻量统计待盲视重审队列与三阶段决策一致性摘要（不依赖 ReviewAuditCore 懒加载）
  function computeReviewLoopSummary(sessions) {
    const valid = (Array.isArray(sessions) ? sessions : [])
      .filter(s => s && typeof s === 'object' && (s.cond === '完成' || s.cond === '爆仓'))
      .slice()
      .sort((a, b) => (Number(b.ts) || Number(b.savedAt) || 0) - (Number(a.ts) || Number(a.savedAt) || 0));

    let unauditedSessions = 0;
    let unauditedPositions = 0;
    let latestUnaudited = null;

    let entryOk = 0, entryTot = 0;
    let addOk = 0, addTot = 0;
    let exitOk = 0, exitTot = 0;
    let poisonCount = 0;
    let missedTpCount = 0;
    let auditedPositions = 0;
    let topReason = null;
    const fbReasons = new Map();

    const rac = root.ReviewAuditCore;
    if (rac && typeof rac.aggregateAuditStats === 'function') {
      const agg = rac.aggregateAuditStats(valid);
      entryOk = agg.stages?.entry?.ok || 0;
      entryTot = agg.stages?.entry?.total || 0;
      addOk = agg.stages?.add?.ok || 0;
      addTot = agg.stages?.add?.total || 0;
      exitOk = agg.stages?.exit?.ok || 0;
      exitTot = agg.stages?.exit?.total || 0;
      poisonCount = agg.poisonCount || 0;
      missedTpCount = agg.missedTpCount || 0;
      auditedPositions = agg.auditedPositions || 0;
      if (agg.topReasons && agg.topReasons[0]) {
        topReason = {
          stage: agg.topReasons[0].stage || '',
          reason: agg.topReasons[0].reason || '',
          count: agg.topReasons[0].count || 0,
        };
      }
    }

    const bumpFbReason = (stage, reason) => {
      const r = String(reason || '').trim();
      if (!r) return;
      const key = `${stage}|${r}`;
      const cur = fbReasons.get(key) || { stage, reason: r, count: 0 };
      cur.count++;
      fbReasons.set(key, cur);
    };

    const isAuditDone = au => !!(au && (
      au.completed
      || au.entry?.verdict
      || au.quadrant
      || (Array.isArray(au.adds) && au.adds.some(x => x?.verdict))
      || (Array.isArray(au.exits) && au.exits.some(x => x?.verdict))
    ));

    for (const s of valid) {
      const trades = Array.isArray(s.trades) ? s.trades : [];
      const audits = (s.tradeAudits && typeof s.tradeAudits === 'object') ? s.tradeAudits : {};

      // 计算本局唯一持仓数与未重审持仓数（与 ReviewAuditCore.buildPositionTimelines 同口径）
      if (trades.length > 0 && s.id != null && Number.isFinite(Number(s.startTs))) {
        const posKeys = new Set();
        if (rac && typeof rac.buildPositionTimelines === 'function') {
          for (const tl of rac.buildPositionTimelines(s)) {
            if (tl?.posKey) posKeys.add(tl.posKey);
          }
        } else {
          for (let i = 0; i < trades.length; i++) {
            const t = trades[i];
            if (!t || typeof t !== 'object') continue;
            const k = (rac && typeof rac.posKeyOfTrade === 'function')
              ? rac.posKeyOfTrade(t, s)
              : (t.pos_key
                  ? String(t.pos_key)
                  : `${t.pid ?? i}|${normalizeTickerSym(t.sym, t.symbol || s.sym) || ''}|${t.tf || s.tf || ''}|${t.entry_ts ?? t.entry_time ?? i}|${t.side || ''}`);
            posKeys.add(k);
          }
        }
        const totalPos = posKeys.size;
        if (totalPos > 0) {
          let donePos = 0;
          let matchedByKey = 0;
          for (const pk of posKeys) {
            if (audits[pk] && isAuditDone(audits[pk])) matchedByKey++;
          }
          if (matchedByKey > 0) {
            donePos = matchedByKey;
          } else {
            for (const au of Object.values(audits)) {
              if (isAuditDone(au)) donePos++;
            }
          }
          const rem = Math.max(0, totalPos - donePos);
          if (rem > 0) {
            unauditedSessions++;
            unauditedPositions += rem;
            if (!latestUnaudited) {
              latestUnaudited = {
                id: s.id,
                sym: String(s.sym || (Array.isArray(s.symbols) ? s.symbols.join('+') : 'BTC')),
                tf: normalizeTf(s.tf) || '1D',
                mode: s.mode === 'crypto_intraday' ? 'crypto' : 'trainer',
                ts: Number(s.ts) || Number(s.savedAt) || 0,
                unauditedPos: rem,
                totalPos,
                pnl: Number(s.pnl) || 0,
              };
            }
          }
        }
      }

      // 若 ReviewAuditCore 尚未加载，执行同构轻量三阶段聚合
      if (!(rac && typeof rac.aggregateAuditStats === 'function')) {
        for (const au of Object.values(audits)) {
          if (!au || typeof au !== 'object') continue;
          let counted = false;
          let posMissedTp = false;
          if (au.entry?.verdict) {
            entryTot++;
            if (au.entry.verdict === 'buy') entryOk++;
            else (au.entry.reasons || []).forEach(r => bumpFbReason('买点', r));
            counted = true;
          }
          for (const ad of (au.adds || [])) {
            if (!ad?.verdict) continue;
            addTot++;
            if (ad.verdict === 'add') addOk++;
            else (ad.reasons || []).forEach(r => bumpFbReason('加仓', r));
            counted = true;
          }
          for (const ex of (au.exits || [])) {
            if (!ex?.verdict) continue;
            exitTot++;
            if (ex.verdict === 'sell' || ex.verdict === 'ok_stop') exitOk++;
            else (ex.reasons || []).forEach(r => bumpFbReason('卖点', r));
            if (ex.verdict === 'missed_tp' || ex.verdict === 'greedy_hold') posMissedTp = true;
            counted = true;
          }
          if (au.quadrant === 'wr') poisonCount++;
          if (posMissedTp) missedTpCount++;
          if (counted || au.completed || au.quadrant) auditedPositions++;
        }
      }
    }

    if (!topReason && fbReasons.size) {
      topReason = [...fbReasons.values()].sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, 'zh-CN'))[0] || null;
    }

    return {
      unauditedSessions,
      unauditedPositions,
      latestUnaudited,
      auditProfile: {
        auditedPositions,
        poisonCount,
        missedTpCount,
        topReason,
        entryOkPct: entryTot > 0 ? Math.round((entryOk / entryTot) * 100) : null,
        addOkPct: addTot > 0 ? Math.round((addOk / addTot) * 100) : null,
        exitOkPct: exitTot > 0 ? Math.round((exitOk / exitTot) * 100) : null,
        entryTot,
        addTot,
        exitTot,
      },
    };
  }

  return {
    VERSION,
    classifyTfBucket,
    normalizeTf,
    computeReviewLoopSummary,
    computeHomeOverview,
  };
});
