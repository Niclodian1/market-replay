// js/33-review-calendar-core.js — 复盘日历纯数据聚合引擎（按自然月 / 自然日聚合复盘次数、平均盈亏、平均胜率；支持全品种聚合与单品种钻取）
// UMD 导出：浏览器挂 window.ReviewCalendarCore，Node.js 可直接 require 测试。
(function (root, factory) {
  const api = factory();
  if (typeof root !== 'undefined' && root) root.ReviewCalendarCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const pad2 = n => String(n).padStart(2, '0');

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

  function finiteNumOrNull(v) {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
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

  // 从手动复盘成交记录解析真实复盘墙钟时间戳 (ms)
  function extractJournalWallMs(r) {
    if (!r || typeof r !== 'object') return null;
    const explicit = finiteNumOrNull(r.closed_wall_ts ?? r.wall_ts ?? r.savedAt);
    if (explicit != null && explicit > 1e12) return explicit;
    const tid = String(r.trade_id || '');
    const m = /^tr-([0-9a-z]+)-/i.exec(tid);
    if (m) {
      const parsed = parseInt(m[1], 36);
      if (Number.isFinite(parsed) && parsed > 1577836800000 && parsed < 4102444800000) {
        return parsed;
      }
    }
    return null;
  }

  function extractSessionWallMs(s) {
    if (!s || typeof s !== 'object') return null;
    for (const cand of [s.ts, s.savedAt, s.id]) {
      const n = finiteNumOrNull(cand);
      if (n != null && n > 1577836800000 && n < 4102444800000) return n;
    }
    return null;
  }

  // 支持可选 tzOffsetMin（与 Date.getTimezoneOffset 相反，例如东八区 +480，美西 -480；缺省使用运行环境本地时区）
  function toLocalYmd(ms, tzOffsetMin = null) {
    if (!Number.isFinite(ms)) return '';
    if (Number.isFinite(tzOffsetMin)) {
      const shifted = new Date(ms + tzOffsetMin * 60000);
      return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
    }
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function toLocalHm(ms, tzOffsetMin = null) {
    if (!Number.isFinite(ms)) return '';
    if (Number.isFinite(tzOffsetMin)) {
      const shifted = new Date(ms + tzOffsetMin * 60000);
      return `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}`;
    }
    const d = new Date(ms);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function ymOfYmd(ymd) {
    return typeof ymd === 'string' && ymd.length >= 7 ? ymd.slice(0, 7) : '';
  }

  function parseYmd(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    if (!m) return null;
    return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  }

  function formatYmdParts(y, m, d) {
    return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  function prevYmd(ymd) {
    const p = parseYmd(ymd);
    if (!p) return '';
    const dt = new Date(Date.UTC(p.y, p.m - 1, p.d - 1));
    return formatYmdParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }

  function mergePositionLegs(legs, fallbackSym, fallbackTf) {
    if (!Array.isArray(legs) || !legs.length) return null;
    const sorted = legs.slice().sort((a, b) => (Number(a.exit_ts) || 0) - (Number(b.exit_ts) || 0));
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    let pnlU = 0;
    let capital = 0;
    let closed = false;
    let rFinal = null;
    let wallMs = null;

    for (const leg of sorted) {
      pnlU += Number(leg.pnl_u) || 0;
      capital += Number(leg.capital) || 0;
      if (isFinalCloseLeg(leg)) closed = true;
      const rf = finiteNumOrNull(leg.r_final);
      if (rf != null) rFinal = rf;
      const wm = extractJournalWallMs(leg);
      if (wm != null && (wallMs == null || wm > wallMs)) wallMs = wm;
    }

    const sym = normalizeTickerSym(first.sym, first.symbol) || fallbackSym || '';
    const entryTags = [];
    const seenT = new Set();
    const pushTag = x => {
      const s = String(x || '').trim();
      if (s && !seenT.has(s)) { seenT.add(s); entryTags.push(s); }
    };
    for (const leg of sorted) {
      if (Array.isArray(leg.review?.entryTags)) leg.review.entryTags.forEach(pushTag);
      if (Array.isArray(leg.tags)) leg.tags.forEach(pushTag);
      else if (leg.tags && typeof leg.tags === 'object') {
        for (const k of ['entry', 'ma', 'kline', 'struct', 'mom', 'custom', 'pattern']) {
          if (Array.isArray(leg.tags[k])) leg.tags[k].forEach(pushTag);
        }
      }
    }

    return {
      sym,
      tf: String(first.tf || fallbackTf || ''),
      side: first.side === '空' ? '空' : '多',
      entry: finiteNumOrNull(first.entry),
      exitPrice: finiteNumOrNull(last.exit_price),
      entryTime: String(first.entry_time || ''),
      exitTime: String(last.exit_time || ''),
      exitReason: String(last.exit_reason || ''),
      pnlU: +pnlU.toFixed(2),
      capital: +capital.toFixed(2),
      pnlPct: capital > 0 ? +((pnlU / capital) * 100).toFixed(2) : null,
      rFinal: rFinal != null ? +rFinal.toFixed(2) : null,
      closed,
      wallMs,
      tags: entryTags,
      legsCount: sorted.length,
    };
  }

  function normalizeModeFilter(modeFilter) {
    const v = String(modeFilter || 'all').toLowerCase();
    return (v === 'trainer' || v === 'crypto' || v === 'manual') ? v : 'all';
  }

  function normalizeSymFilter(symFilter) {
    const v = String(symFilter || 'ALL').trim().toUpperCase();
    return (!v || v === 'ALL') ? 'ALL' : v;
  }

  /**
   * 从 PracticeStore 历史局 + 手动复盘成交日志构建标准化复盘事件与日历数据集。
   *
   * 关键口径：
   * - 盲测练习 / 加密复盘：每场已结束（完成/爆仓）的复盘局计 1 次复盘；放弃/中断局不计入盈亏与胜率，但保留于 abortedCount 供日明细查看。
   * - 多币加密复盘局（如 BTC+ETH+SOL）：
   *   · 「全部品种（聚合）」视图计 1 次复盘，采用整局盈亏与全部品种已完成持仓。
   *   · 「单品种（如 BTC）」视图归属所有包含 BTC 的局（计 1 次），盈亏与胜率仅统计该局内 BTC 的已完成持仓，绝不混入 ETH/SOL 盈亏。
   * - 手动复盘（chan_journal_v1 中未在 PracticeStore 出现过的 mode==='replay' 平仓）：按「自然日 × 品种」聚合成手动复盘场次并去重。
   */
  function buildCalendarDataset(sessions = [], journal = [], opts = {}) {
    const modeFilter = normalizeModeFilter(opts.modeFilter);
    const symFilter = normalizeSymFilter(opts.symFilter);
    const tzOffsetMin = Number.isFinite(opts.tzOffsetMin) ? opts.tzOffsetMin : null;

    const seenTradeIds = new Set();
    const seenRecKeys = new Set();
    const markSeen = (r, fbSym) => {
      if (r?.trade_id) seenTradeIds.add(String(r.trade_id));
      const rk = tradeRecKeyOf(r, fbSym);
      if (rk) seenRecKeys.add(rk);
    };
    const isSeen = (r, fbSym) =>
      (r?.trade_id && seenTradeIds.has(String(r.trade_id))) || seenRecKeys.has(tradeRecKeyOf(r, fbSym));

    // 先收集全量标准化事件（按所选 modeFilter 过滤，但先保留全品种以构造 availableSymbols 菜单）
    const allEvents = [];

    // 1) PracticeStore 历史局（盲测练习 + 加密复盘）
    for (const s of (sessions || [])) {
      if (!s || typeof s !== 'object') continue;
      const cond = String(s.cond || '完成');
      if (cond === '进行中') continue;

      const syms = sessionSymbolsOf(s);
      if (!syms.length) continue;

      const wallMs = extractSessionWallMs(s);
      if (wallMs == null) continue;
      const ymd = toLocalYmd(wallMs, tzOffsetMin);
      if (!ymd) continue;

      const isCrypto = s.mode === 'crypto_intraday';
      const srcMode = isCrypto ? 'crypto' : 'trainer';
      const sTf = String(s.tf || (isCrypto ? '1H' : '1D')).trim();
      const isValid = cond === '完成' || cond === '爆仓';

      // 按品种归组该局内已完成持仓
      const posBySym = new Map();
      const groups = new Map();
      for (const r of (Array.isArray(s.trades) ? s.trades : [])) {
        if (!r || typeof r !== 'object') continue;
        const rSym = normalizeTickerSym(r.sym, r.symbol) || (syms.length === 1 ? syms[0] : '');
        if (!rSym) continue;
        if (!isValid) {
          markSeen(r, rSym);
          continue;
        }
        if (isSeen(r, rSym)) continue;
        markSeen(r, rSym);
        const pk = tradePosKeyOf(r, rSym);
        if (!groups.has(pk)) groups.set(pk, { sym: rSym, legs: [] });
        groups.get(pk).legs.push(r);
      }

      const allClosedPos = [];
      for (const { sym: gSym, legs } of groups.values()) {
        const pos = mergePositionLegs(legs, gSym, sTf);
        if (pos && pos.closed) {
          allClosedPos.push(pos);
          if (!posBySym.has(gSym)) posBySym.set(gSym, []);
          posBySym.get(gSym).push(pos);
        }
      }

      // 构造每个品种的局内拆解
      const symSlices = {};
      const sPnlNum = finiteNumOrNull(s.pnl);
      for (const sym of syms) {
        const sPos = posBySym.get(sym) || [];
        let pnl = 0;
        if (sPos.length > 0) {
          pnl = +sPos.reduce((a, p) => a + p.pnlU, 0).toFixed(2);
        } else if (syms.length === 1 && sPnlNum != null) {
          pnl = +sPnlNum.toFixed(2);
        } else if (Array.isArray(s.perSymbol)) {
          const ps = s.perSymbol.find(x => String(x?.sym || '').toUpperCase() === sym);
          const psPnl = finiteNumOrNull(ps?.pnl);
          if (psPnl != null) pnl = +psPnl.toFixed(2);
        }
        const wins = sPos.filter(p => p.pnlU > 0).length;
        const grossWin = +sPos.filter(p => p.pnlU > 0).reduce((a, p) => a + p.pnlU, 0).toFixed(2);
        const grossLoss = +sPos.filter(p => p.pnlU < 0).reduce((a, p) => a + p.pnlU, 0).toFixed(2);
        symSlices[sym] = {
          sym,
          orders: sPos.length,
          wins,
          pnl,
          grossWin,
          grossLoss,
          trades: sPos,
        };
      }

      // 整局聚合盈亏：优先使用已完成持仓之和，若无成交但有结算 pnl 则回退 s.pnl
      const totalPnl = allClosedPos.length > 0
        ? +allClosedPos.reduce((a, p) => a + p.pnlU, 0).toFixed(2)
        : (sPnlNum != null ? +sPnlNum.toFixed(2) : 0);
      const totalWins = allClosedPos.filter(p => p.pnlU > 0).length;
      const totalGrossWin = +allClosedPos.filter(p => p.pnlU > 0).reduce((a, p) => a + p.pnlU, 0).toFixed(2);
      const totalGrossLoss = +allClosedPos.filter(p => p.pnlU < 0).reduce((a, p) => a + p.pnlU, 0).toFixed(2);

      allEvents.push({
        id: s.id != null ? String(s.id) : `s-${wallMs}`,
        sessionId: s.id ?? null,
        wallMs,
        ymd,
        hm: toLocalHm(wallMs, tzOffsetMin),
        mode: srcMode,
        cond,
        isValid,
        tf: sTf,
        symbols: syms,
        symLabel: syms.join('+'),
        durSec: Math.max(0, Math.round(Number(s.durSec) || 0)),
        steps: Math.max(0, Math.floor(Number(s.steps) || 0)),
        maxSteps: Math.max(0, Math.floor(Number(s.maxSteps) || 0)),
        flag: !!s.flag,
        drill: String(s.drill || ''),
        desc: String(s.desc || ''),
        totalPnl,
        orders: allClosedPos.length,
        wins: totalWins,
        grossWin: totalGrossWin,
        grossLoss: totalGrossLoss,
        trades: allClosedPos,
        symSlices,
        raw: s,
      });
    }

    // 2) 手动复盘成交日志（chan_journal_v1 中未在 PracticeStore 出现的 mode === 'replay' 完整持仓）
    const classifyTfBucketLocal = rawTf => {
      const s = String(rawTf || '1D').trim().toUpperCase();
      if (s === '1W' || s === 'W' || s === '1D' || s === 'D' || s === 'DAILY') return 'daily';
      if (s === '4H' || s === '2H' || s === '1H' || s === '60M' || s === 'H') return 'hourly';
      if (s === '30M' || s === '15M' || s === '5M' || s === '1M') return 'minute';
      return 'daily';
    };
    const manualGroups = new Map();
    for (const r of (journal || [])) {
      if (!r || typeof r !== 'object') continue;
      if (r.mode !== 'replay') continue;
      const rSym = normalizeTickerSym(r.sym, r.symbol);
      if (!rSym) continue;
      if (isSeen(r, rSym)) continue;
      markSeen(r, rSym);
      const pk = tradePosKeyOf(r, rSym);
      if (!manualGroups.has(pk)) manualGroups.set(pk, { sym: rSym, tf: String(r.tf || '1D'), legs: [] });
      manualGroups.get(pk).legs.push(r);
    }

    // 按 (自然日, 品种, 周期层级) 聚合手动复盘为独立复盘场次（与 HomeHubCore 完全同口径）
    const manualDayBuckets = new Map();
    for (const { sym: mSym, tf: mTf, legs } of manualGroups.values()) {
      const pos = mergePositionLegs(legs, mSym, mTf);
      if (!pos || !pos.closed || pos.wallMs == null) continue;
      const ymd = toLocalYmd(pos.wallMs, tzOffsetMin);
      if (!ymd) continue;
      const bucket = classifyTfBucketLocal(mTf);
      const bk = `${ymd}|${mSym}|${bucket}`;
      if (!manualDayBuckets.has(bk)) {
        manualDayBuckets.set(bk, { ymd, sym: mSym, tf: mTf, bucket, wallMs: pos.wallMs, trades: [] });
      }
      const b = manualDayBuckets.get(bk);
      if (pos.wallMs > b.wallMs) b.wallMs = pos.wallMs;
      b.trades.push(pos);
    }

    for (const b of manualDayBuckets.values()) {
      const pnl = +b.trades.reduce((a, p) => a + p.pnlU, 0).toFixed(2);
      const wins = b.trades.filter(p => p.pnlU > 0).length;
      const grossWin = +b.trades.filter(p => p.pnlU > 0).reduce((a, p) => a + p.pnlU, 0).toFixed(2);
      const grossLoss = +b.trades.filter(p => p.pnlU < 0).reduce((a, p) => a + p.pnlU, 0).toFixed(2);
      allEvents.push({
        id: `manual-${b.ymd}-${b.sym}-${b.bucket}`,
        sessionId: null,
        wallMs: b.wallMs,
        ymd: b.ymd,
        hm: toLocalHm(b.wallMs, tzOffsetMin),
        mode: 'manual',
        cond: '完成',
        isValid: true,
        tf: b.tf,
        symbols: [b.sym],
        symLabel: b.sym,
        durSec: 0,
        steps: 0,
        maxSteps: 0,
        flag: false,
        drill: '手动复盘',
        desc: `${b.sym} · 手动复盘交易`,
        totalPnl: pnl,
        orders: b.trades.length,
        wins,
        grossWin,
        grossLoss,
        trades: b.trades,
        symSlices: {
          [b.sym]: { sym: b.sym, orders: b.trades.length, wins, pnl, grossWin, grossLoss, trades: b.trades },
        },
        raw: null,
      });
    }

    // 3) 按 modeFilter 过滤，并汇总全库品种列表（availableSymbols）
    const modeEvents = modeFilter === 'all'
      ? allEvents
      : allEvents.filter(ev => ev.mode === modeFilter);

    const symTotalsMap = new Map();
    let allSymbolsReviewCount = 0;
    for (const ev of modeEvents) {
      if (!ev.isValid) continue;
      allSymbolsReviewCount++;
      for (const sym of ev.symbols) {
        const sl = ev.symSlices[sym];
        if (!sl) continue;
        let agg = symTotalsMap.get(sym);
        if (!agg) {
          agg = { sym, reviews: 0, orders: 0, wins: 0, totalPnl: 0 };
          symTotalsMap.set(sym, agg);
        }
        agg.reviews++;
        agg.orders += sl.orders;
        agg.wins += sl.wins;
        agg.totalPnl = +(agg.totalPnl + sl.pnl).toFixed(2);
      }
    }
    const availableSymbols = [...symTotalsMap.values()]
      .map(x => ({
        ...x,
        avgSessionPnl: x.reviews > 0 ? +(x.totalPnl / x.reviews).toFixed(2) : 0,
        winRate: x.orders > 0 ? +((x.wins / x.orders) * 100).toFixed(1) : null,
      }))
      .sort((a, b) => b.reviews - a.reviews || Math.abs(b.totalPnl) - Math.abs(a.totalPnl) || a.sym.localeCompare(b.sym));

    // 4) 按 symFilter 投影到每日桶（daysByYmd）
    const daysByYmd = Object.create(null);
    const monthsSet = new Set();

    const ensureDay = ymd => {
      if (!daysByYmd[ymd]) {
        daysByYmd[ymd] = {
          ymd,
          reviewCount: 0,
          abortedCount: 0,
          orders: 0,
          wins: 0,
          losses: 0,
          totalPnl: 0,
          avgSessionPnl: null,
          avgTradePnl: null,
          winRate: null,
          grossWin: 0,
          grossLoss: 0,
          durSec: 0,
          byMode: { trainer: 0, crypto: 0, manual: 0 },
          _symMap: new Map(),
          symbols: [],
          items: [],
        };
      }
      return daysByYmd[ymd];
    };

    for (const ev of modeEvents) {
      if (symFilter !== 'ALL' && !ev.symbols.includes(symFilter)) continue;

      const day = ensureDay(ev.ymd);
      const slice = symFilter === 'ALL' ? null : ev.symSlices[symFilter];
      const itemPnl = slice ? slice.pnl : ev.totalPnl;
      const itemOrders = slice ? slice.orders : ev.orders;
      const itemWins = slice ? slice.wins : ev.wins;
      const itemGrossWin = slice ? slice.grossWin : ev.grossWin;
      const itemGrossLoss = slice ? slice.grossLoss : ev.grossLoss;
      const itemTrades = slice ? slice.trades : ev.trades;

      day.items.push({
        id: ev.id,
        sessionId: ev.sessionId,
        wallMs: ev.wallMs,
        ymd: ev.ymd,
        hm: ev.hm,
        mode: ev.mode,
        cond: ev.cond,
        isValid: ev.isValid,
        tf: ev.tf,
        symbols: ev.symbols,
        symLabel: symFilter === 'ALL' ? ev.symLabel : symFilter,
        isMultiSym: ev.symbols.length > 1,
        durSec: ev.durSec,
        steps: ev.steps,
        maxSteps: ev.maxSteps,
        flag: ev.flag,
        drill: ev.drill,
        desc: ev.desc,
        pnl: itemPnl,
        orders: itemOrders,
        wins: itemWins,
        winRate: itemOrders > 0 ? +((itemWins / itemOrders) * 100).toFixed(1) : null,
        trades: itemTrades,
        raw: ev.raw,
      });

      if (!ev.isValid) {
        day.abortedCount++;
        continue;
      }

      monthsSet.add(ymOfYmd(ev.ymd));
      day.reviewCount++;
      day.orders += itemOrders;
      day.wins += itemWins;
      day.totalPnl = +(day.totalPnl + itemPnl).toFixed(2);
      day.grossWin = +(day.grossWin + itemGrossWin).toFixed(2);
      day.grossLoss = +(day.grossLoss + itemGrossLoss).toFixed(2);
      day.durSec += ev.durSec;
      day.byMode[ev.mode] = (day.byMode[ev.mode] || 0) + 1;

      const symsForBreakdown = symFilter === 'ALL' ? ev.symbols : [symFilter];
      for (const s of symsForBreakdown) {
        const sl = ev.symSlices[s];
        if (!sl) continue;
        let sb = day._symMap.get(s);
        if (!sb) { sb = { sym: s, reviews: 0, orders: 0, wins: 0, pnl: 0 }; day._symMap.set(s, sb); }
        sb.reviews++;
        sb.orders += sl.orders;
        sb.wins += sl.wins;
        sb.pnl = +(sb.pnl + sl.pnl).toFixed(2);
      }
    }

    // 5) 收口每日聚合指标并排序明细
    let totalReviewsAll = 0;
    let totalActiveDaysAll = 0;
    for (const day of Object.values(daysByYmd)) {
      day.losses = Math.max(0, day.orders - day.wins);
      day.avgSessionPnl = day.reviewCount > 0 ? +(day.totalPnl / day.reviewCount).toFixed(2) : null;
      day.avgTradePnl = day.orders > 0 ? +(day.totalPnl / day.orders).toFixed(2) : null;
      day.winRate = day.orders > 0 ? +((day.wins / day.orders) * 100).toFixed(1) : null;
      day.symbols = [...day._symMap.values()]
        .map(x => ({
          ...x,
          avgSessionPnl: x.reviews > 0 ? +(x.pnl / x.reviews).toFixed(2) : 0,
          winRate: x.orders > 0 ? +((x.wins / x.orders) * 100).toFixed(1) : null,
        }))
        .sort((a, b) => b.reviews - a.reviews || Math.abs(b.pnl) - Math.abs(a.pnl) || a.sym.localeCompare(b.sym));
      delete day._symMap;
      day.items.sort((a, b) => b.wallMs - a.wallMs);
      if (day.reviewCount > 0) {
        totalReviewsAll += day.reviewCount;
        totalActiveDaysAll++;
      }
    }

    const availableMonths = [...monthsSet].sort().reverse();

    return {
      modeFilter,
      symFilter,
      daysByYmd,
      availableSymbols,
      availableMonths,
      allSymbolsReviewCount,
      totalReviewsAll,
      totalActiveDaysAll,
    };
  }

  function heatLevelFor(pnl, maxAbs) {
    if (!(maxAbs > 0) || !Number.isFinite(pnl) || pnl === 0) return 0;
    const r = Math.min(1, Math.abs(pnl) / maxAbs);
    if (r >= 0.72) return 4;
    if (r >= 0.42) return 3;
    if (r >= 0.16) return 2;
    return 1;
  }

  /**
   * 为指定自然月 (year, month: 1..12) 构建周一为首的 5~6 周网格、每周汇总与整月汇总。
   */
  function buildMonthView(dataset, year, month, opts = {}) {
    const y = Math.max(2000, Math.min(2100, Math.floor(Number(year) || new Date().getFullYear())));
    const m = Math.max(1, Math.min(12, Math.floor(Number(month) || (new Date().getMonth() + 1))));
    const todayYmd = opts.todayYmd || toLocalYmd(Date.now(), opts.tzOffsetMin ?? null);
    const pnlBasis = (opts.pnlBasis === 'trade' || opts.pnlBasis === 'total') ? opts.pnlBasis : 'session';
    const daysByYmd = dataset?.daysByYmd || {};

    const firstDt = new Date(Date.UTC(y, m - 1, 1));
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    // 0=周一 .. 6=周日
    const leadOffset = (firstDt.getUTCDay() + 6) % 7;
    const totalCells = Math.ceil((leadOffset + daysInMonth) / 7) * 7;

    // 先算本月统计与热力归一化基准
    let mReviews = 0;
    let mAborted = 0;
    let mActiveDays = 0;
    let mOrders = 0;
    let mWins = 0;
    let mTotalPnl = 0;
    let mGrossWin = 0;
    let mGrossLoss = 0;
    let mDurSec = 0;
    let profitDays = 0;
    let lossDays = 0;
    let flatDays = 0;
    let maxAbsDayVal = 0;
    let bestDay = null;
    let worstDay = null;
    let curRun = 0;
    let maxStreak = 0;
    const mSymMap = new Map();

    const metricPnlOf = day => {
      if (!day || !(day.reviewCount > 0)) return null;
      if (pnlBasis === 'trade') return day.avgTradePnl;
      if (pnlBasis === 'total') return day.totalPnl;
      return day.avgSessionPnl;
    };

    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = formatYmdParts(y, m, d);
      const day = daysByYmd[ymd];
      if (!day) {
        curRun = 0;
        continue;
      }
      mAborted += day.abortedCount || 0;
      if (day.reviewCount > 0) {
        mReviews += day.reviewCount;
        mActiveDays++;
        mOrders += day.orders;
        mWins += day.wins;
        mTotalPnl = +(mTotalPnl + day.totalPnl).toFixed(2);
        mGrossWin = +(mGrossWin + day.grossWin).toFixed(2);
        mGrossLoss = +(mGrossLoss + day.grossLoss).toFixed(2);
        mDurSec += day.durSec || 0;

        if (day.totalPnl > 0) profitDays++;
        else if (day.totalPnl < 0) lossDays++;
        else flatDays++;

        const val = metricPnlOf(day);
        if (val != null) maxAbsDayVal = Math.max(maxAbsDayVal, Math.abs(val));

        if (!bestDay || day.totalPnl > bestDay.totalPnl) {
          bestDay = { ymd, dayNum: d, totalPnl: day.totalPnl, avgSessionPnl: day.avgSessionPnl, reviewCount: day.reviewCount, winRate: day.winRate };
        }
        if (!worstDay || day.totalPnl < worstDay.totalPnl) {
          worstDay = { ymd, dayNum: d, totalPnl: day.totalPnl, avgSessionPnl: day.avgSessionPnl, reviewCount: day.reviewCount, winRate: day.winRate };
        }

        curRun++;
        if (curRun > maxStreak) maxStreak = curRun;

        for (const sb of (day.symbols || [])) {
          let agg = mSymMap.get(sb.sym);
          if (!agg) { agg = { sym: sb.sym, reviews: 0, orders: 0, wins: 0, pnl: 0, activeDays: 0 }; mSymMap.set(sb.sym, agg); }
          agg.reviews += sb.reviews;
          agg.orders += sb.orders;
          agg.wins += sb.wins;
          agg.pnl = +(agg.pnl + sb.pnl).toFixed(2);
          agg.activeDays++;
        }
      } else {
        curRun = 0;
      }
    }

    // 计算截至今天（或昨天）的全局连续复盘天数 streak
    let currentStreak = 0;
    if (todayYmd) {
      let probe = (daysByYmd[todayYmd]?.reviewCount > 0) ? todayYmd : prevYmd(todayYmd);
      while (probe && daysByYmd[probe]?.reviewCount > 0 && currentStreak < 3660) {
        currentStreak++;
        probe = prevYmd(probe);
      }
    }

    // 构建周矩阵
    const weeks = [];
    for (let idx = 0; idx < totalCells; idx += 7) {
      const days = [];
      let wReviews = 0;
      let wActiveDays = 0;
      let wOrders = 0;
      let wWins = 0;
      let wTotalPnl = 0;

      for (let col = 0; col < 7; col++) {
        const dt = new Date(Date.UTC(y, m - 1, 1 - leadOffset + idx + col));
        const cy = dt.getUTCFullYear();
        const cm = dt.getUTCMonth() + 1;
        const cd = dt.getUTCDate();
        const ymd = formatYmdParts(cy, cm, cd);
        const inMonth = cy === y && cm === m;
        const day = daysByYmd[ymd] || null;
        const dispPnl = inMonth ? metricPnlOf(day) : null;
        const hasReviews = !!(day && day.reviewCount > 0);

        if (inMonth && hasReviews) {
          wReviews += day.reviewCount;
          wActiveDays++;
          wOrders += day.orders;
          wWins += day.wins;
          wTotalPnl = +(wTotalPnl + day.totalPnl).toFixed(2);
        }

        const heatTone = !hasReviews
          ? 'empty'
          : (dispPnl != null && dispPnl > 0 ? 'up' : (dispPnl != null && dispPnl < 0 ? 'down' : 'flat'));

        days.push({
          ymd,
          year: cy,
          month: cm,
          day: cd,
          weekday: col, // 0=周一 .. 6=周日
          inMonth,
          isToday: ymd === todayYmd,
          data: day,
          hasReviews,
          displayPnl: dispPnl,
          heatTone,
          heatLevel: inMonth && hasReviews ? heatLevelFor(dispPnl ?? day.totalPnl, maxAbsDayVal) : 0,
        });
      }

      const wAvgSessionPnl = wReviews > 0 ? +(wTotalPnl / wReviews).toFixed(2) : null;
      const wAvgTradePnl = wOrders > 0 ? +(wTotalPnl / wOrders).toFixed(2) : null;
      weeks.push({
        weekIndex: weeks.length + 1,
        days,
        summary: {
          reviewCount: wReviews,
          activeDays: wActiveDays,
          orders: wOrders,
          wins: wWins,
          totalPnl: wTotalPnl,
          avgSessionPnl: wAvgSessionPnl,
          avgTradePnl: wAvgTradePnl,
          displayPnl: pnlBasis === 'trade' ? wAvgTradePnl : (pnlBasis === 'total' ? (wReviews > 0 ? wTotalPnl : null) : wAvgSessionPnl),
          winRate: wOrders > 0 ? +((wWins / wOrders) * 100).toFixed(1) : null,
        },
      });
    }

    const perSymbol = [...mSymMap.values()]
      .map(x => ({
        ...x,
        avgSessionPnl: x.reviews > 0 ? +(x.pnl / x.reviews).toFixed(2) : 0,
        avgTradePnl: x.orders > 0 ? +(x.pnl / x.orders).toFixed(2) : null,
        winRate: x.orders > 0 ? +((x.wins / x.orders) * 100).toFixed(1) : null,
      }))
      .sort((a, b) => b.reviews - a.reviews || b.pnl - a.pnl || a.sym.localeCompare(b.sym));

    const mAvgSessionPnl = mReviews > 0 ? +(mTotalPnl / mReviews).toFixed(2) : null;
    const mAvgTradePnl = mOrders > 0 ? +(mTotalPnl / mOrders).toFixed(2) : null;
    const avgWin = mWins > 0 ? mGrossWin / mWins : 0;
    const mLosses = Math.max(0, mOrders - mWins);
    const avgLoss = mLosses > 0 ? Math.abs(mGrossLoss) / mLosses : 0;

    return {
      year: y,
      month: m,
      ym: `${y}-${pad2(m)}`,
      daysInMonth,
      pnlBasis,
      todayYmd,
      weeks,
      summary: {
        reviewCount: mReviews,
        abortedCount: mAborted,
        activeDays: mActiveDays,
        orders: mOrders,
        wins: mWins,
        losses: mLosses,
        winRate: mOrders > 0 ? +((mWins / mOrders) * 100).toFixed(1) : null,
        totalPnl: mTotalPnl,
        avgSessionPnl: mAvgSessionPnl,
        avgTradePnl: mAvgTradePnl,
        displayPnl: pnlBasis === 'trade' ? mAvgTradePnl : (pnlBasis === 'total' ? (mReviews > 0 ? mTotalPnl : null) : mAvgSessionPnl),
        grossWin: mGrossWin,
        grossLoss: mGrossLoss,
        payoffRatio: (avgWin > 0 && avgLoss > 0) ? +(avgWin / avgLoss).toFixed(2) : null,
        profitFactor: mGrossLoss < 0 ? +(mGrossWin / Math.abs(mGrossLoss)).toFixed(2) : null,
        durSec: mDurSec,
        profitDays,
        lossDays,
        flatDays,
        bestDay,
        worstDay,
        maxStreak,
        currentStreak,
        maxAbsDayVal,
        perSymbol,
      },
    };
  }

  return {
    normalizeTickerSym,
    sessionSymbolsOf,
    extractJournalWallMs,
    extractSessionWallMs,
    toLocalYmd,
    toLocalHm,
    buildCalendarDataset,
    buildMonthView,
  };
});
