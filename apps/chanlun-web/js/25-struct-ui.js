// js/25-struct-ui.js — 全模式（正常 / 复盘 / 盲测练习）图表结构标注画布原语、交互状态机与右侧「结构」工作台
// 负责:
//   1) Lightweight Charts 画布渲染（趋势线+射线 / 区间框 / 三角形收敛填充+交点 / 裸K高亮光晕 + 磁吸橡皮筋预览 + 2D精确命中）
//   2) 三大模式协同与严格防泄题（盲测期仅显示本局且脱敏日期、封锁未来统计；揭示后自动结算归档）
//   3) 右侧「结构」Tab：4类结构工具 / 选中检视与反例标记 / 效果统计看板（中段趋势连续率 + 裸K下1~2根短线胜率）/ AI数据包导出导入
(function (root) {
  'use strict';

  const STORAGE_KEY = 'chanlun.struct.v1';
  const STORAGE_PREFS = 'chanlun.struct.prefs.v1';
  const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

  const ST = {
    store: Object.create(null),       // id -> sanitized annotation record
    visible: [],                      // 当前品种/周期/模式下可见的标注（按 startTime 递增）
    liveOutcomes: new Map(),          // 复盘模式下临时截断的 outcome（不污染全历史存储）
    selId: null,                      // 当前选中的标注 ID
    tool: null,                       // null | 'trendline' | 'zone' | 'triangle' | 'kline'
    presetSubtype: '',                // 可选的预设子类型（留空则自动推断）
    snapMode: 'auto_extreme',         // 'auto_extreme' | 'close' | 'free'
    continuous: false,                // 完成一个标注后是否保持工具继续标注
    showOverlay: true,                // 画布叠加开关
    draftPts: [],                     // 绘制中的锚点数组
    hoverPt: null,                    // 鼠标实时磁吸点
    subTab: 'annotate',               // 'annotate' | 'stats'
    filterType: 'all',                // 列表筛选: 'all' | 'trendline' | 'zone' | 'triangle' | 'kline'
    statsScope: 'sym',                // 'sym' | 'all'
    statsMode: 'all',                 // 'all' | 'causal_only' | 'practice_blind' | 'normal_hindsight'
    statsType: '',                    // '' | 'kline' | 'zone' | 'triangle' | 'trendline'
    statsExcludeNeg: true,
    _frame: null,                     // { sym, tf, view, replay, blind, sessionId, cutoffTime, firstTime, len }
    _loading: false,
    _pendingTarget: null,             // 异步切周期/品种期间等待的目标 { sym, tf }
    _cacheKey: '',
    _prim: null,
    _ready: false,
    _clearArmTimer: null,
    _clearArmedScope: '',
    _suppressClickUntil: 0,
  };

  const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));

  const curSym = () => (typeof currentSym !== 'undefined' ? String(currentSym).toUpperCase() : 'BTC');
  const curTf = () => (typeof activeTF !== 'undefined' ? String(activeTF) : '1D');
  const curView = () => (typeof activeView !== 'undefined' ? String(activeView) : 'raw');
  const curReplay = () => (typeof inReplay === 'function' && inReplay());
  const isBlind = () => (typeof trLocked === 'function' && trLocked());
  const curSessionId = () => {
    if (typeof TR === 'undefined' || !TR) return null;
    if (TR.archiveId != null) return String(TR.archiveId);
    if (TR.active && TR.startWallTs) return `tr_${TR.startWallTs}`;
    return null;
  };
  const availFnFor = tf => (typeof barAvailTs === 'function' ? (t => barAvailTs(t, tf)) : (t => t));

  function showStructToast(msg, tone = 'info', msOrOpts = 2200) {
    if (typeof window.showToast !== 'function') return;
    const opts = (typeof msOrOpts === 'object' && msOrOpts !== null)
      ? { ...msOrOpts, tag: 'struct' }
      : { ms: msOrOpts, tag: 'struct' };
    window.showToast(msg, tone, opts);
  }

  function fmtNum(v, suffix = '') {
    return typeof v === 'number' && Number.isFinite(v) ? `${v}${suffix}` : '—';
  }
  function fmtInt(v) {
    return typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v)) : '0';
  }
  function fmtPct01(v) {
    return typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v * 100)}%` : '—';
  }

  function isFrameSynced() {
    if (ST._loading || !ST._frame) return false;
    return ST._frame.sym === curSym() && ST._frame.tf === curTf();
  }

  function fmtPx(p) {
    if (!Number.isFinite(p)) return '—';
    const a = Math.abs(p);
    if (a === 0) return '0';
    const d = a >= 1000 ? 1 : a >= 1 ? 2 : a >= 0.01 ? 4 : 8;
    return p.toLocaleString('en-US', { maximumFractionDigits: d });
  }

  function fmtPct(v, signed = true) {
    if (!Number.isFinite(v)) return '—';
    const prefix = signed && v > 0 ? '+' : '';
    return `${prefix}${v.toFixed(2)}%`;
  }

  function fmtRate(v) {
    return Number.isFinite(v) ? `${v.toFixed(1)}%` : '—';
  }

  function fmtTimeLabel(ts, tfOverride) {
    if (!Number.isFinite(ts)) return '—';
    if (isBlind()) {
      if (typeof trLabel === 'function') return trLabel(ts);
      const cs = typeof candlesFor === 'function' ? candlesFor('raw') : [];
      const i = cs.findIndex(c => c.time === ts);
      return i >= 0 ? `第${i + 1}根` : '练习K线';
    }
    const tf = tfOverride || ST._frame?.tf || curTf();
    try {
      const iso = new Date(ts * 1000).toISOString();
      return tf !== '1D' && tf !== '1W' ? iso.slice(0, 16).replace('T', ' ') : iso.slice(0, 10);
    } catch { return '—'; }
  }

  function cloneStore(src) {
    const out = Object.create(null);
    if (!src) return out;
    for (const k of Object.keys(src)) out[k] = src[k];
    return out;
  }

  function hydrate() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw && typeof StructCore !== 'undefined') {
        ST.store = StructCore.sanitizeStoreMap(JSON.parse(raw), StructCore.MAX_ANNOTATIONS);
      }
      const prefs = localStorage.getItem(STORAGE_PREFS);
      if (prefs) {
        const p = JSON.parse(prefs);
        if (StructCore?.SNAP_MODES.includes(p.snapMode)) ST.snapMode = p.snapMode;
        if (typeof p.showOverlay === 'boolean') ST.showOverlay = p.showOverlay;
        if (typeof p.continuous === 'boolean') ST.continuous = p.continuous;
      }
    } catch {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_PREFS, JSON.stringify({
        snapMode: ST.snapMode,
        showOverlay: ST.showOverlay,
        continuous: ST.continuous,
      }));
    } catch {}
  }

  // 先持久化成功再提交内存态，严防 QuotaExceededError 或超上限静默丢失
  function commitStore(nextMap, silent = false) {
    const cap = typeof StructCore !== 'undefined' ? StructCore.MAX_ANNOTATIONS : 2000;
    const keys = Object.keys(nextMap);
    if (keys.length > cap) {
      if (!silent) window.showToast?.(`结构标注库已达上限 ${cap} 条，请先导出备份并清理部分旧记录`, 'err', 3200);
      return { ok: false, reason: 'cap' };
    }
    const plain = {};
    for (let i = 0; i < keys.length; i++) plain[keys[i]] = nextMap[keys[i]];
    let serialized = '';
    try {
      serialized = JSON.stringify(plain);
      localStorage.setItem(STORAGE_KEY, serialized);
    } catch {
      if (!silent) window.showToast?.('保存失败：浏览器本地存储空间不足，本次标注未写入', 'err', 3200);
      return { ok: false, reason: 'quota' };
    }
    ST.store = nextMap;
    return { ok: true, bytes: serialized.length };
  }

  function storageUsageKb() {
    try {
      const s = localStorage.getItem(STORAGE_KEY) || '';
      return Math.round(s.length / 1024);
    } catch { return 0; }
  }

  function getRawBarsAndVols(fullHistory = false) {
    if (typeof candlesFor !== 'function') return { bars: [], vols: [] };
    if (fullHistory && !isBlind() && typeof L === 'function' && !chunkedActive?.()) {
      const lv = L();
      if (lv && Array.isArray(lv.candles)) {
        return { bars: lv.candles, vols: lv.volume || [] };
      }
    }
    return {
      bars: candlesFor('raw') || [],
      vols: typeof volArrFor === 'function' ? (volArrFor('raw') || []) : [],
    };
  }

  function getOutcomeForDisplay(rec) {
    if (!rec) return null;
    if (isBlind()) {
      return { status: 'blind_pending', revealed: false, kind: rec.type, observedBars: 0, moveClass: '盲测待揭示' };
    }
    if (ST.liveOutcomes.has(rec.id)) return ST.liveOutcomes.get(rec.id);
    return rec.outcome;
  }

  // ---- 刷新可见列表与自动结算前向走势 ----
  function resetClearArm() {
    clearTimeout(ST._clearArmTimer);
    ST._clearArmTimer = null;
    ST._clearArmedScope = '';
  }

  function setLoading(flag, target = null) {
    const next = !!flag;
    ST._pendingTarget = next && target
      ? { sym: String(target.sym || '').toUpperCase(), tf: String(target.tf || '') }
      : null;
    if (ST._loading === next && !next) return;
    ST._loading = next;
    if (next) {
      cancelTool(true);
      resetClearArm();
    }
    renderPanel();
  }

  function rebuildVisibleAndOutcomes() {
    ST.liveOutcomes = new Map();
    if (!ST._frame || typeof StructCore === 'undefined') {
      ST.visible = [];
      syncBadges();
      return;
    }
    const { sym, tf, replay, blind, sessionId, cutoffTime } = ST._frame;
    const availFn = availFnFor(tf);
    const list = [];

    for (const id of Object.keys(ST.store)) {
      const r = ST.store[id];
      if (!r || r.symbol !== sym || r.tf !== tf) continue;
      if (blind) {
        // 盲测模式铁律：仅展示本局盲测标注且 endTime <= replayT，绝不泄历史旧标注
        if (!sessionId || r.practiceSessionId !== sessionId) continue;
        if (Number.isFinite(cutoffTime) && availFn(r.endTime) > cutoffTime) continue;
      } else if (replay && Number.isFinite(cutoffTime)) {
        if (availFn(r.endTime) > cutoffTime) continue;
      }
      list.push(r);
    }
    list.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime || (a.createdAt || 0) - (b.createdAt || 0));
    ST.visible = list;

    if (ST.selId && !list.some(x => x.id === ST.selId)) {
      ST.selId = list.length ? list[list.length - 1].id : null;
    }

    // 结算前向走势（盲测模式绝对不结算）
    if (!blind && list.length) {
      const { bars: rawBars, vols: rawVols } = getRawBarsAndVols(!replay);
      const bars = StructCore.sanitizeBars(rawBars, rawVols);
      if (bars.length) {
        if (replay && Number.isFinite(cutoffTime)) {
          // 复盘中：仅在内存中按 cutoffTime 计算局部进度，不篡改磁盘全历史结果
          let maxI = bars.length - 1;
          while (maxI >= 0 && availFn(bars[maxI].time) > cutoffTime) maxI--;
          const cutBars = maxI >= 0 ? bars.slice(0, maxI + 1) : [];
          const ind = cutBars.length ? StructCore.computeIndicators(cutBars) : null;
          for (const r of list) {
            ST.liveOutcomes.set(r.id, cutBars.length
              ? StructCore.evaluateOutcome(cutBars, r, { blind: false, ind })
              : { status: 'replay_pending', kind: r.type, observedBars: 0, moveClass: '复盘待推进' });
          }
        } else {
          // 正常模式：所有尚未完全结清全部观察窗口（fullySettled !== true）的记录均自动重算
          const ind = StructCore.computeIndicators(bars);
          let dirtyMap = null;
          for (const r of list) {
            if (!r.outcome || r.outcome.fullySettled !== true) {
              const nextOut = StructCore.evaluateOutcome(bars, r, { blind: false, ind });
              if (nextOut && JSON.stringify(nextOut) !== JSON.stringify(r.outcome)) {
                if (!dirtyMap) dirtyMap = cloneStore(ST.store);
                dirtyMap[r.id] = { ...r, outcome: nextOut };
              }
            }
          }
          if (dirtyMap) {
            if (commitStore(dirtyMap, true).ok) {
              // 同步刷新 ST.visible 里的对象引用
              ST.visible = ST.visible.map(x => ST.store[x.id] || x);
            }
          }
        }
      }
    }

    syncBadges();
  }

  function syncBadges() {
    const badge = document.getElementById('sideTabStructBadge');
    if (badge) {
      const n = ST.visible.length;
      badge.textContent = n ? String(n) : '';
      badge.classList.toggle('on', n > 0);
    }
  }

  function recompute(force = false) {
    const sym = curSym(), tf = curTf(), view = curView(), replay = curReplay(), blind = isBlind(), sessionId = curSessionId();
    // 异步周期切换未落定前不提前解除 loading，避免旧帧抢先开放交互
    if (ST._pendingTarget) {
      if (ST._pendingTarget.sym === sym && ST._pendingTarget.tf === tf) {
        ST._pendingTarget = null;
        ST._loading = false;
      } else {
        renderPanel();
        return;
      }
    } else {
      ST._loading = false;
    }

    const cs = typeof candlesFor === 'function' ? (candlesFor('raw') || []) : [];
    const first = cs.length ? cs[0].time : 0;
    const last = cs.length ? cs[cs.length - 1].time : 0;
    const cutoffTime = (replay || blind) && typeof replayT !== 'undefined' && Number.isFinite(replayT) ? replayT : (replay || blind ? last : null);

    const prevFrame = ST._frame;
    if (blind && !prevFrame?.blind) {
      // 进入盲测瞬间撤销所有旧模式确认态与残留结构提示（防 Undo Toast 暴露历史品种）
      resetClearArm();
      window.dismissToastsByTag?.('struct');
    }

    const modeKeyChanged = !prevFrame || prevFrame.sym !== sym || prevFrame.tf !== tf ||
      prevFrame.replay !== replay || prevFrame.blind !== blind || prevFrame.sessionId !== sessionId;
    if (modeKeyChanged && ST._clearArmedScope) resetClearArm();

    const viewChanged = !!(prevFrame && prevFrame.view !== view);
    if ((modeKeyChanged || viewChanged) && ST.tool) {
      if (view !== 'raw') {
        cancelTool(true);
      } else {
        ST.draftPts = [];
        ST.hoverPt = null;
        syncPickBanner();
      }
    }

    const key = `${sym}|${tf}|${view}|${replay ? 1 : 0}|${blind ? 1 : 0}|${sessionId || ''}|${cutoffTime ?? ''}|${cs.length}|${first}|${last}`;
    if (!force && key === ST._cacheKey) {
      renderPanel();
      requestRedraw();
      return;
    }
    ST._cacheKey = key;
    ST._frame = { sym, tf, view, replay, blind, sessionId, cutoffTime, firstTime: first, len: cs.length };
    rebuildVisibleAndOutcomes();
    renderPanel();
    requestRedraw();
  }

  // 练习揭示答案钩子：自动解锁并结算本局盲测标注
  function onTrainerReveal(sessionId) {
    const sid = sessionId != null ? String(sessionId) : curSessionId();
    recompute(true);
    if (!sid) return;
    let count = 0;
    for (const k of Object.keys(ST.store)) {
      if (ST.store[k]?.practiceSessionId === sid) count++;
    }
    if (count > 0) {
      window.showToast?.(`✓ 本局 ${count} 条结构标注已解锁并结算后续行情统计`, 'ok', 2800);
    }
  }

  // ---- 视图定位（兼容原始与包含处理视图） ----
  function findActiveBarIdx(cs, ts) {
    if (!cs || !cs.length) return 0;
    let lo = 0, hi = cs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cs[mid].time < ts) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(cs[lo - 1].time - ts) < Math.abs(cs[lo].time - ts)) return lo - 1;
    return lo;
  }

  function focusAnnotation(id) {
    const rec = ST.store[id];
    if (!rec) return;
    ST.selId = id;
    renderPanel();
    requestRedraw();
    // 盲测模式严禁移动锁定视口
    if (isBlind()) return;
    if (typeof chart === 'undefined' || typeof candlesFor !== 'function') return;
    const view = typeof activeView !== 'undefined' ? activeView : 'raw';
    const cs = candlesFor(view);
    if (!cs || !cs.length) return;
    const iStart = findActiveBarIdx(cs, rec.startTime);
    const dispOut = getOutcomeForDisplay(rec);
    const iEnd = findActiveBarIdx(cs, dispOut?.breakoutTime ?? rec.endTime);
    const padL = rec.type === 'kline' ? 28 : 22;
    const padR = rec.type === 'kline' ? 24 : 30;
    try {
      const from = Math.max(0, iStart - padL), to = Math.min(cs.length + 6, Math.max(iStart, iEnd) + padR);
      if (typeof setVisibleAbsLogicalRange === 'function') setVisibleAbsLogicalRange(from, to);
      else chart.timeScale().setVisibleLogicalRange({ from, to });
    } catch {}
  }

  // ---- 交互绘制状态机 ----
  function requiredClicksFor(tool) {
    if (tool === 'kline') return 1;
    if (tool === 'trendline' || tool === 'zone') return 2;
    if (tool === 'triangle') return 4;
    return 0;
  }

  function startTool(tool, presetSubtype = '') {
    if (!StructCore || !StructCore.TYPES.includes(tool)) {
      cancelTool(false);
      return;
    }
    if (!isFrameSynced()) {
      window.showToast?.('周期数据切换中，请稍候再开始标注', 'info', 1800);
      return;
    }
    // 互斥：取消手绘画线与练习选点
    if (typeof drawingMgr !== 'undefined' && drawingMgr) {
      try { drawingMgr.setTool(null); } catch {}
      if (typeof paintDrawButtons === 'function') paintDrawButtons('none');
    }
    if (typeof prEndPick === 'function' && typeof prChartPicking === 'function' && prChartPicking()) {
      try { prEndPick(); } catch {}
    }
    if (typeof annCancelChartPick === 'function') {
      try { annCancelChartPick(); } catch {}
    }
    // 保障锚点绑定到原始 OHLCV K 线
    if (typeof activeView !== 'undefined' && activeView !== 'raw' && typeof setView === 'function') {
      const vr = typeof chart !== 'undefined' ? chart.timeScale().getVisibleRange() : null;
      setView('raw');
      if (vr && !isBlind()) {
        try { chart.timeScale().setVisibleRange(vr); } catch {}
      }
      window.showToast?.('已自动切换至原始 K 线进行精确结构标注', 'info', 1800);
    }

    ST.tool = tool;
    ST.presetSubtype = presetSubtype || '';
    ST.draftPts = [];
    ST.hoverPt = null;
    ST.showOverlay = true;
    document.getElementById('chart')?.classList.add('struct-picking');
    syncPickBanner();
    renderPanel();
    requestRedraw();
  }

  function cancelTool(silent = false) {
    const wasActive = !!ST.tool;
    ST.tool = null;
    ST.presetSubtype = '';
    ST.draftPts = [];
    ST.hoverPt = null;
    document.getElementById('chart')?.classList.remove('struct-picking');
    syncPickBanner();
    if (wasActive && !silent) {
      renderPanel();
      requestRedraw();
    }
  }

  function undoDraftPoint() {
    if (!ST.tool || !ST.draftPts.length) return false;
    ST.draftPts.pop();
    syncPickBanner();
    requestRedraw();
    return true;
  }

  function pickInstructionText() {
    const t = ST.tool;
    const n = ST.draftPts.length;
    if (!t) return '';
    if (t === 'kline') return '裸K标注：单击目标 K 线（自动辨识光头阳/阴/Pinbar）';
    if (t === 'trendline') return n === 0 ? '趋势线 (1/2)：点击第 1 个高低点' : '趋势线 (2/2)：点击第 2 个高低点完成连线';
    if (t === 'zone') return n === 0 ? '区间/箱体 (1/2)：点击整理起点 K 线' : '区间/箱体 (2/2)：点击整理终点 K 线';
    if (t === 'triangle') {
      const steps = [
        '三角形 (1/4)：点击第一条边线起点',
        '三角形 (2/4)：点击第一条边线终点',
        '三角形 (3/4)：点击第二条边线起点',
        '三角形 (4/4)：点击第二条边线终点完成收敛形态',
      ];
      return steps[n] || steps[3];
    }
    return '';
  }

  function syncPickBanner() {
    const el = document.getElementById('structPickBanner');
    if (!el) return;
    if (!ST.tool) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const txt = el.querySelector('[data-st-banner-msg]');
    if (txt) txt.textContent = pickInstructionText();
    const backBtn = el.querySelector('[data-st-banner-back]');
    if (backBtn) backBtn.hidden = ST.draftPts.length === 0;
  }

  function resolveChartCursorPoint(param) {
    if (!param || !param.point || typeof candlesFor !== 'function' || !ST._prim?._series) return null;
    const rawBars = candlesFor('raw') || [];
    if (!rawBars.length) return null;
    const bars = StructCore.sanitizeBars(rawBars, typeof volArrFor === 'function' ? volArrFor('raw') : null);
    if (!bars.length) return null;

    let barIdx = -1;
    if (param.time != null) {
      barIdx = StructCore.findBarByTime(bars, Number(param.time));
    }
    // 仅在原始 K 线视图下允许逻辑下标回退，防止包含处理视图下标错位映射到错误原始 K 线
    if (barIdx < 0 && curView() === 'raw' && typeof chart !== 'undefined' && chart?.timeScale) {
      const logical = chart.timeScale().coordinateToLogical(param.point.x);
      if (Number.isFinite(logical)) {
        const clamped = Math.max(0, Math.min(bars.length - 1, Math.round(logical)));
        barIdx = clamped;
      }
    }
    if (barIdx < 0) return null;
    const rawPrice = ST._prim._series.coordinateToPrice(param.point.y);
    const snapMode = ST.tool === 'kline' || ST.tool === 'zone' ? 'close' : ST.snapMode;
    return StructCore.snapAnchor(bars, barIdx, rawPrice, snapMode);
  }

  function commitDraftAnnotation(tool, pts) {
    if (!isFrameSynced() || !ST._frame) return;
    const liveSid = curSessionId();
    if (ST._frame.blind && liveSid && ST._frame.sessionId !== liveSid) ST._frame.sessionId = liveSid;
    const { sym, tf, replay, blind, sessionId, cutoffTime } = ST._frame;
    const { bars: rawBars, vols: rawVols } = getRawBarsAndVols(!replay && !blind);
    const availFn = availFnFor(tf);
    const collectionMode = blind ? 'practice_blind' : (replay ? 'replay_causal' : 'normal_hindsight');

    let anchors = null;
    if (tool === 'kline') {
      anchors = { time: pts[0].time };
    } else if (tool === 'trendline') {
      if (pts[0].time === pts[1].time) {
        window.showToast?.('趋势线两点不能在同一根 K 线上，请另选一点', 'warn', 2000);
        return false;
      }
      anchors = { p1: pts[0], p2: pts[1] };
    } else if (tool === 'zone') {
      if (pts[0].time === pts[1].time) {
        window.showToast?.('区间至少需要 2 根 K 线，请另选终点', 'warn', 2000);
        return false;
      }
      anchors = { startTime: pts[0].time, endTime: pts[1].time };
    } else if (tool === 'triangle') {
      if (pts[0].time === pts[1].time || pts[2].time === pts[3].time) {
        window.showToast?.('三角形每条边线的两点不能在同一根 K 线上', 'warn', 2200);
        return false;
      }
      anchors = { upper: [pts[0], pts[1]], lower: [pts[2], pts[3]] };
    }

    const rec = StructCore.buildAnnotation({
      sym, tf, type: tool, subtype: ST.presetSubtype || undefined,
      anchors, rawBars, rawVols,
      collectionMode,
      cutoffTime: (replay || blind) ? cutoffTime : null,
      practiceSessionId: blind ? sessionId : null,
      blind,
      availFn,
    });
    if (!rec) {
      window.showToast?.('结构几何无效（如两条线重合或数据不足），请重新选点', 'warn', 2200);
      return false;
    }
    if (replay && !blind) {
      // 复盘模式下磁盘持久化保持 replay_pending，当前视口由 liveOutcomes 实时按 cutoffTime 截断展示，退出复盘后自动全历史结算
      rec.outcome = { status: 'replay_pending', fullySettled: false, kind: rec.type, observedBars: 0, moveClass: '复盘待推进' };
    }

    const nextMap = cloneStore(ST.store);
    nextMap[rec.id] = rec;
    if (!commitStore(nextMap).ok) return false;

    ST.selId = rec.id;
    ST._suppressClickUntil = Date.now() + 180;
    ST.draftPts = [];
    ST.hoverPt = null;
    if (!ST.continuous) {
      ST.tool = null;
      ST.presetSubtype = '';
      document.getElementById('chart')?.classList.remove('struct-picking');
    }
    syncPickBanner();
    rebuildVisibleAndOutcomes();
    renderPanel();
    requestRedraw();

    const subLbl = StructCore.SUBTYPE_MAP[rec.type]?.[rec.subtype] || rec.subtype;
    const dispOut = getOutcomeForDisplay(rec);
    const outHint = blind ? '（盲测中，揭示后自动结算效果）'
      : (dispOut?.moveClass ? ` · 后续：${dispOut.moveClass}` : '');
    showStructToast(`✓ 已标注【${subLbl}】${outHint}`, 'ok', 2200);
    return true;
  }

  // ---- 一键从「自动箱体 HUD」转存为结构标注样本 ----
  function importShelfBox(box, verdict = '') {
    if (!isFrameSynced() || !ST._frame || !box) return false;
    const liveSid = curSessionId();
    if (ST._frame.blind && liveSid && ST._frame.sessionId !== liveSid) ST._frame.sessionId = liveSid;
    const { sym, tf, replay, blind, sessionId, cutoffTime } = ST._frame;
    // 防重：同品种/同周期起止一致的区间不重复写入（盲测模式严格隔离在当前练习局内，绝不匹配历史库）
    for (const id of Object.keys(ST.store)) {
      const r = ST.store[id];
      if (!r || r.symbol !== sym || r.tf !== tf || r.type !== 'zone') continue;
      if (blind && (!sessionId || r.practiceSessionId !== sessionId)) continue;
      if (r.startTime === box.startTime && r.endTime === box.endTime) {
        ST.selId = r.id;
        if (typeof setSideTab === 'function') setSideTab('struct');
        if (typeof isSideCollapsed === 'function' && isSideCollapsed() && typeof setSideCollapsed === 'function') setSideCollapsed(false);
        renderPanel();
        requestRedraw();
        showStructToast('该箱体已在结构标注库中，已为你定位', 'info', 2000);
        return true;
      }
    }
    const { bars: rawBars, vols: rawVols } = getRawBarsAndVols(!replay && !blind);
    const quality = verdict === 'rejected' ? 'neg' : (verdict === 'confirmed' ? 'A' : 'B');
    const rec = StructCore.buildAnnotation({
      sym, tf, type: 'zone', subtype: 'box',
      anchors: { startTime: box.startTime, endTime: box.endTime, hBox: box.hBox, lBox: box.lBox },
      rawBars, rawVols,
      quality,
      note: verdict === 'rejected' ? '来自自动箱体（标记为误报反例）' : '来自自动箱体一键转存',
      source: 'shelf_promote',
      collectionMode: blind ? 'practice_blind' : (replay ? 'replay_causal' : 'normal_hindsight'),
      cutoffTime: (replay || blind) ? cutoffTime : null,
      practiceSessionId: blind ? sessionId : null,
      blind,
      availFn: availFnFor(tf),
    });
    if (!rec) {
      showStructToast('转存失败：箱体范围未匹配当前 K 线', 'warn', 2200);
      return false;
    }
    if (replay && !blind) {
      rec.outcome = { status: 'replay_pending', fullySettled: false, kind: rec.type, observedBars: 0, moveClass: '复盘待推进' };
    }
    const nextMap = cloneStore(ST.store);
    nextMap[rec.id] = rec;
    if (!commitStore(nextMap).ok) return false;
    ST.selId = rec.id;
    ST.showOverlay = true;
    rebuildVisibleAndOutcomes();
    if (typeof setSideTab === 'function') setSideTab('struct');
    if (typeof isSideCollapsed === 'function' && isSideCollapsed() && typeof setSideCollapsed === 'function') setSideCollapsed(false);
    renderPanel();
    requestRedraw();
    showStructToast(`✓ 箱体 #${box.id} 已转存到结构库（${quality === 'neg' ? '反例' : quality + '级'}）`, 'ok', 2400);
    return true;
  }

  // ---- 记录编辑 / 删除 / 导出 / 导入 / 两步清空+安全合并撤销 ----
  function updateSelectedRecord(patch) {
    if (!ST.selId || !ST.store[ST.selId]) return;
    const prev = ST.store[ST.selId];
    const nextRec = { ...prev, ...patch, updatedAt: Date.now() };
    // 若修改了预期方向或裸K/趋势线子类且非盲测：
    //   - 复盘中严禁读取或写入游标之后的完整未来结果，仅置 replay_pending 并由 liveOutcomes 按游标实时展示，退出复盘后自动全历史重算；
    //   - 正常模式下即时按全历史重算。
    const needReeval = !isBlind() && (patch.expectedDir !== undefined || patch.subtype !== undefined);
    if (needReeval && ST._frame && prev.symbol === ST._frame.sym && prev.tf === ST._frame.tf) {
      if (ST._frame.replay) {
        nextRec.outcome = { status: 'replay_pending', fullySettled: false, kind: nextRec.type, observedBars: 0, moveClass: '复盘待推进' };
      } else {
        const { bars: rawBars, vols: rawVols } = getRawBarsAndVols(true);
        nextRec.outcome = StructCore.evaluateOutcome(rawBars, nextRec, {
          blind: false,
          volumes: rawVols,
          availFn: availFnFor(ST._frame.tf),
        });
      }
    }
    const nextMap = cloneStore(ST.store);
    nextMap[nextRec.id] = nextRec;
    if (!commitStore(nextMap).ok) return;
    rebuildVisibleAndOutcomes();
    renderPanel();
    requestRedraw();
  }

  function deleteAnnotation(id) {
    const rec = ST.store[id];
    if (!rec) return;
    const backup = JSON.parse(JSON.stringify(rec));
    const wasBlind = isBlind();
    const backupSid = wasBlind ? curSessionId() : null;
    const nextMap = cloneStore(ST.store);
    delete nextMap[id];
    if (!commitStore(nextMap).ok) return;
    if (ST.selId === id) ST.selId = null;
    rebuildVisibleAndOutcomes();
    renderPanel();
    requestRedraw();
    showStructToast('已删除该条结构标注', 'info', {
      ms: 5000,
      action: {
        label: '撤销',
        onClick: () => {
          if (isBlind() && (!wasBlind || curSessionId() !== backupSid)) {
            showStructToast('盲测练习期间无法恢复其他模式的历史标注', 'warn', 2000);
            return;
          }
          const merged = cloneStore(ST.store);
          if (!Object.prototype.hasOwnProperty.call(merged, backup.id)) {
            merged[backup.id] = backup;
            if (!commitStore(merged).ok) return;
            ST.selId = backup.id;
            rebuildVisibleAndOutcomes();
            renderPanel();
            requestRedraw();
            showStructToast('✓ 已恢复结构标注', 'ok', 1600);
          }
        },
      },
    });
  }

  function exportAiJson() {
    if (isBlind()) {
      showStructToast('盲测练习期间暂停导出，揭示答案后可一键导出含盲测标记的数据包', 'info', 2600);
      return;
    }
    const inRep = !!(ST._frame?.replay || curReplay());
    // 复盘模式下严格仅导出当前品种游标之前的可见样本及实时截断 outcome，杜绝跨品种/未来数据泄露
    const records = inRep
      ? ST.visible.map(r => ({ ...r, outcome: getOutcomeForDisplay(r) }))
      : Object.values(ST.store);
    if (!records.length) {
      showStructToast(inRep ? '当前复盘游标前暂无结构标注记录可导出' : '暂无结构标注记录可导出', 'info', 2000);
      return;
    }
    const payload = StructCore.buildAiResearchExport(records, {
      activeSym: curSym(),
      activeTF: curTf(),
      replayTruncated: inRep,
      cutoffTime: inRep ? (ST._frame?.cutoffTime ?? null) : null,
      totalRecords: records.length,
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chart-structures-ai-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showStructToast(inRep
      ? `✓ 复盘中已导出当前游标前 ${records.length} 条可见结构样本`
      : `✓ 已导出 ${records.length} 条 AI 结构研究数据包`, 'ok', 2400);
  }

  async function importJsonFile(file) {
    if (!file) return;
    if (isBlind() || curReplay()) {
      showStructToast(isBlind() ? '盲测练习期间禁止导入历史标注' : '复盘模式中请先退出复盘再导入历史标注', 'warn', 2400);
      return;
    }
    if (Number.isFinite(file.size) && file.size > MAX_IMPORT_BYTES) {
      showStructToast('导入失败：文件超过 10 MB 上限', 'err', 2800);
      return;
    }
    try {
      const text = await file.text();
      // 异步读取完成后再次检查模式，严防读取期间切入盲测或复盘的竞态注入
      if (isBlind() || curReplay()) {
        showStructToast(isBlind() ? '已进入盲测练习，本次导入已中止' : '已进入复盘模式，本次导入已中止', 'warn', 2400);
        return;
      }
      const parsed = JSON.parse(text);
      const { records, truncated } = StructCore.sanitizeStoreList(parsed);
      if (!records.length) {
        showStructToast('未找到有效的结构标注记录', 'warn', 2400);
        return;
      }
      if (truncated || records.length > StructCore.MAX_ANNOTATIONS) {
        showStructToast(`导入已拦截：文件记录超过单库 ${StructCore.MAX_ANNOTATIONS} 条上限`, 'err', 3200);
        return;
      }
      const nextMap = cloneStore(ST.store);
      let added = 0, updated = 0;
      for (const rec of records) {
        if (Object.prototype.hasOwnProperty.call(nextMap, rec.id)) updated++; else added++;
        nextMap[rec.id] = rec;
      }
      if (!commitStore(nextMap).ok) return;
      rebuildVisibleAndOutcomes();
      renderPanel();
      requestRedraw();
      showStructToast(`✓ 已导入结构标注（新增 ${added} / 覆盖 ${updated}）`, 'ok', 2600);
    } catch {
      showStructToast('导入失败：JSON 文件格式无效', 'err', 2600);
    }
  }

  function currentClearTargetMeta() {
    if (!ST._frame) return { targets: [], armKey: '' };
    const { sym, tf, replay, blind, sessionId, cutoffTime } = ST._frame;
    const targets = (blind || replay)
      ? ST.visible.slice()
      : Object.values(ST.store).filter(r => r && r.symbol === sym && r.tf === tf);
    const modeTag = blind ? `blind:${sessionId || ''}` : (replay ? `replay:${cutoffTime ?? ''}` : 'normal');
    const idSig = targets.map(r => r.id).sort().join(',');
    return { targets, armKey: `${sym}|${tf}|${modeTag}|${idSig}` };
  }

  function clearCurrentScope() {
    if (!isFrameSynced() || !ST._frame) return;
    const { sym, tf, blind, sessionId } = ST._frame;
    const { targets, armKey } = currentClearTargetMeta();
    if (!targets.length) {
      resetClearArm();
      showStructToast('当前范围内没有可清空的结构标注', 'info', 1800);
      return;
    }
    if (ST._clearArmedScope !== armKey) {
      ST._clearArmedScope = armKey;
      clearTimeout(ST._clearArmTimer);
      ST._clearArmTimer = setTimeout(() => { ST._clearArmedScope = ''; renderPanel(); }, 3500);
      renderPanel();
      return;
    }
    resetClearArm();
    const backup = targets.map(r => JSON.parse(JSON.stringify(r)));
    const wasBlind = blind;
    const backupSid = sessionId;
    const nextMap = cloneStore(ST.store);
    for (const r of targets) delete nextMap[r.id];
    if (!commitStore(nextMap).ok) return;
    ST.selId = null;
    rebuildVisibleAndOutcomes();
    renderPanel();
    requestRedraw();

    const scopeLabel = blind ? '本局练习' : `${sym} ${tf}`;
    showStructToast(`已清空 ${scopeLabel} 的 ${backup.length} 条结构标注`, 'info', {
      ms: 5500,
      action: {
        label: '撤销',
        onClick: () => {
          if (isBlind() && (!wasBlind || curSessionId() !== backupSid)) {
            showStructToast('盲测练习期间无法恢复其他模式的历史标注', 'warn', 2200);
            return;
          }
          const merged = cloneStore(ST.store);
          let restored = 0;
          for (const rec of backup) {
            if (!Object.prototype.hasOwnProperty.call(merged, rec.id)) {
              merged[rec.id] = rec;
              restored++;
            }
          }
          if (!commitStore(merged).ok) return;
          rebuildVisibleAndOutcomes();
          renderPanel();
          requestRedraw();
          const restoreLbl = isBlind() ? '本局练习' : scopeLabel;
          showStructToast(`✓ 已恢复 ${restoreLbl} 的 ${restored} 条结构标注`, 'ok', 1800);
        },
      },
    });
  }

  // ---- 画布投影与 2D 命中几何（绘制与点选共用，采用区间重叠裁剪避免长区间漏绘） ----
  function getViewportRecords(list) {
    if (!list.length) return [];
    try {
      const vr = typeof chart !== 'undefined' && chart?.timeScale ? chart.timeScale().getVisibleRange() : null;
      if (vr && Number.isFinite(vr.from) && Number.isFinite(vr.to)) {
        const out = [];
        for (let i = 0; i < list.length; i++) {
          const rec = list[i];
          if (rec.startTime > vr.to) break; // list 按 startTime 递增，后续均在视口右侧
          // 趋势线向右延伸 180px 虚线射线，故只要起点在视口右侧之内均进入投影判断
          if (rec.type === 'trendline' || rec.endTime >= vr.from) {
            out.push(rec);
          }
        }
        return out;
      }
    } catch {}
    return list;
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-6) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function pointInPolygon(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1];
      const xj = poly[j][0], yj = poly[j][1];
      const intersect = ((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function projectRecord(rec, series, X, W = 1600) {
    if (!rec || !series || typeof X !== 'function') return null;
    const Y = p => series.priceToCoordinate(p);
    if (rec.type === 'trendline') {
      const p1 = rec.anchors?.p1, p2 = rec.anchors?.p2;
      if (!p1 || !p2) return null;
      const x1 = X(p1.time), y1 = Y(p1.price), x2 = X(p2.time), y2 = Y(p2.price);
      if (x1 == null || y1 == null || x2 == null || y2 == null) return null;
      // 与画布渲染共享完全一致的向右虚线射线几何
      let rayX = null, rayY = null;
      const dx = x2 - x1, dy = y2 - y1;
      if (Math.abs(dx) > 4) {
        const ext = Math.min(180, W - x2);
        if (ext > 12) {
          rayX = x2 + ext;
          rayY = y2 + (dy / dx) * ext;
        }
      }
      const maxX = rayX != null ? Math.max(x1, x2, rayX) : Math.max(x1, x2);
      const minX = Math.min(x1, x2);
      if (maxX < -40 || minX > W + 40) return null;
      return { type: 'trendline', x1, y1, x2, y2, rayX, rayY };
    }
    if (rec.type === 'zone') {
      const a = rec.anchors;
      if (!a) return null;
      const x1 = X(a.startTime), x2 = X(a.endTime), yHi = Y(a.hBox), yLo = Y(a.lBox);
      if (x1 == null || x2 == null || yHi == null || yLo == null) return null;
      return {
        type: 'zone',
        bx: Math.min(x1, x2) - 4,
        bw: Math.max(10, Math.abs(x2 - x1) + 8),
        by: Math.min(yHi, yLo),
        bh: Math.max(6, Math.abs(yLo - yHi)),
      };
    }
    if (rec.type === 'triangle') {
      const u = rec.anchors?.upper, l = rec.anchors?.lower;
      if (!u || !l) return null;
      const ux1 = X(u[0].time), uy1 = Y(u[0].price), ux2 = X(u[1].time), uy2 = Y(u[1].price);
      const lx1 = X(l[0].time), ly1 = Y(l[0].price), lx2 = X(l[1].time), ly2 = Y(l[1].price);
      if ([ux1, uy1, ux2, uy2, lx1, ly1, lx2, ly2].some(v => v == null)) return null;
      const xStart = X(rec.startTime), xEnd = X(rec.endTime);
      const uStartP = StructCore.linePriceAtTime(u[0], u[1], rec.startTime);
      const uEndP = StructCore.linePriceAtTime(u[0], u[1], rec.endTime);
      const lStartP = StructCore.linePriceAtTime(l[0], l[1], rec.startTime);
      const lEndP = StructCore.linePriceAtTime(l[0], l[1], rec.endTime);
      const polyRaw = xStart != null && xEnd != null && uStartP != null && uEndP != null && lStartP != null && lEndP != null
        ? [
            [xStart, Y(uStartP)], [xEnd, Y(uEndP)],
            [xEnd, Y(lEndP)], [xStart, Y(lStartP)],
          ]
        : null;
      const poly = polyRaw && polyRaw.every(pt => pt[0] != null && pt[1] != null) ? polyRaw : null;
      return {
        type: 'triangle',
        ux1, uy1, ux2, uy2, lx1, ly1, lx2, ly2,
        poly,
        apexX: rec.features?.apexTime != null ? X(rec.features.apexTime) : null,
        apexY: rec.features?.apexPrice != null ? Y(rec.features.apexPrice) : null,
      };
    }
    if (rec.type === 'kline') {
      const a = rec.anchors;
      if (!a) return null;
      const x = X(a.time), yHi = Y(a.high), yLo = Y(a.low);
      if (x == null || yHi == null || yLo == null) return null;
      const top = Math.min(yHi, yLo), bot = Math.max(yHi, yLo);
      return { type: 'kline', x, top, bot, bx: x - 9, bw: 18, by: top - 4, bh: Math.max(12, bot - top + 8) };
    }
    return null;
  }

  function hitTestRecord(proj, px, py) {
    if (!proj) return Infinity;
    if (proj.type === 'trendline') {
      const dMain = distToSegment(px, py, proj.x1, proj.y1, proj.x2, proj.y2);
      const dRay = proj.rayX != null && proj.rayY != null
        ? distToSegment(px, py, proj.x2, proj.y2, proj.rayX, proj.rayY)
        : Infinity;
      const d = Math.min(dMain, dRay);
      return d <= 8 ? d : Infinity;
    }
    if (proj.type === 'zone') {
      if (px >= proj.bx - 4 && px <= proj.bx + proj.bw + 4 && py >= proj.by - 16 && py <= proj.by + proj.bh + 4) {
        return Math.hypot(px - (proj.bx + proj.bw / 2), py - (proj.by + proj.bh / 2)) * 0.25;
      }
      return Infinity;
    }
    if (proj.type === 'triangle') {
      const du = distToSegment(px, py, proj.ux1, proj.uy1, proj.ux2, proj.uy2);
      const dl = distToSegment(px, py, proj.lx1, proj.ly1, proj.lx2, proj.ly2);
      const minEdge = Math.min(du, dl);
      if (minEdge <= 8) return minEdge;
      // 精确多边形内部点测（与填充区域完全一致，不再误命中外接矩形空白角落）
      if (proj.poly && pointInPolygon(px, py, proj.poly)) {
        return 7.5;
      }
      return Infinity;
    }
    if (proj.type === 'kline') {
      if (px >= proj.bx - 4 && px <= proj.bx + proj.bw + 4 && py >= proj.by - 18 && py <= proj.by + proj.bh + 18) {
        return Math.hypot(px - proj.x, py - (proj.top + proj.bot) / 2) * 0.2;
      }
      return Infinity;
    }
    return Infinity;
  }

  // ---- Lightweight Charts Canvas Overlay Primitive ----
  class StructRenderer {
    constructor(prim) { this._prim = prim; }
    draw(target) {
      if (!ST.showOverlay && !ST.tool) return;
      if (typeof timeToX !== 'function' || !this._prim._series) return;
      const series = this._prim._series;
      const dark = (typeof themeKey === 'function' ? themeKey() : 'dark') !== 'light';
      const font = typeof FONT !== 'undefined' ? FONT : 'sans-serif';

      target.useMediaCoordinateSpace(scope => {
        const ctx = scope.context;
        const W = scope.mediaSize?.width || 1600;
        const H = scope.mediaSize?.height || 600;
        const X = ts => timeToX(ts);
        const Y = p => series.priceToCoordinate(p);

        const pal = {
          trend: dark ? '#60a5fa' : '#2563eb',
          zone: dark ? '#22d3ee' : '#0891b2',
          tri: dark ? '#c084fc' : '#9333ea',
          bull: dark ? '#10b981' : '#059669',
          bear: dark ? '#f43f5e' : '#e11d48',
          neg: dark ? '#94a3b8' : '#64748b',
          pillBg: dark ? 'rgba(15,23,42,0.88)' : 'rgba(255,255,255,0.92)',
        };

        const drawPill = (x, y, text, color, alignTop = false) => {
          ctx.font = `600 10px ${font}`;
          const tw = ctx.measureText(text).width;
          const lx = Math.max(4, Math.min(W - tw - 10, x));
          const ly = Math.max(12, Math.min(H - 12, alignTop ? y + 12 : y - 4));
          ctx.fillStyle = pal.pillBg;
          ctx.fillRect(lx - 3, ly - 11, tw + 6, 13);
          ctx.fillStyle = color;
          ctx.textBaseline = 'bottom';
          ctx.fillText(text, lx, ly);
        };

        // 1. 绘制已保存结构
        if (ST.showOverlay && ST.visible.length && isFrameSynced()) {
          const drawList = getViewportRecords(ST.visible);
          for (let i = 0; i < drawList.length; i++) {
            const rec = drawList[i];
            const proj = projectRecord(rec, series, X, W);
            if (!proj) continue;
            const isSel = rec.id === ST.selId;
            const isNeg = rec.quality === 'neg';
            const subLbl = StructCore.SUBTYPE_MAP[rec.type]?.[rec.subtype] || rec.subtype;
            const tagPrefix = isNeg ? '反·' : (rec.quality === 'A' ? '★' : '');

            ctx.save();
            if (proj.type === 'trendline') {
              const col = isNeg ? pal.neg : (rec.subtype === 'up_support' ? pal.bull : (rec.subtype === 'down_resist' ? pal.bear : pal.trend));
              ctx.strokeStyle = col;
              ctx.lineWidth = isSel ? 2.4 : 1.7;
              ctx.globalAlpha = isSel ? 1 : (isNeg ? 0.45 : 0.85);
              ctx.setLineDash(isNeg ? [4, 4] : []);
              ctx.beginPath();
              ctx.moveTo(proj.x1, proj.y1);
              ctx.lineTo(proj.x2, proj.y2);
              ctx.stroke();

              // 轻微向右虚线延长射线（与 hitTestRecord 共享精确投影终点）
              if (proj.rayX != null && proj.rayY != null) {
                ctx.globalAlpha = isSel ? 0.6 : 0.35;
                ctx.setLineDash([4, 4]);
                ctx.lineWidth = 1.2;
                ctx.beginPath();
                ctx.moveTo(proj.x2, proj.y2);
                ctx.lineTo(proj.rayX, proj.rayY);
                ctx.stroke();
              }
              ctx.setLineDash([]);
              // 锚点圆环
              ctx.globalAlpha = isSel ? 1 : 0.85;
              for (const [ax, ay] of [[proj.x1, proj.y1], [proj.x2, proj.y2]]) {
                ctx.fillStyle = pal.pillBg;
                ctx.beginPath(); ctx.arc(ax, ay, isSel ? 4 : 3, 0, Math.PI * 2); ctx.fill();
                ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.stroke();
              }
              drawPill(proj.x2 + 6, proj.y2, `${tagPrefix}${subLbl}`, col);
            } else if (proj.type === 'zone') {
              const col = isNeg ? pal.neg : (rec.subtype === 'uptrend_relay' ? pal.bull : (rec.subtype === 'downtrend_relay' ? pal.bear : pal.zone));
              if (proj.bx + proj.bw < -40 || proj.bx > W + 40) { ctx.restore(); continue; }
              ctx.fillStyle = col;
              ctx.globalAlpha = isSel ? 0.17 : (isNeg ? 0.05 : 0.10);
              ctx.fillRect(proj.bx, proj.by, proj.bw, proj.bh);
              ctx.strokeStyle = col;
              ctx.globalAlpha = isSel ? 0.98 : (isNeg ? 0.42 : 0.72);
              ctx.lineWidth = isSel ? 2 : 1.2;
              ctx.setLineDash(isSel ? [] : [4, 3]);
              ctx.strokeRect(proj.bx, proj.by, proj.bw, proj.bh);
              ctx.setLineDash([]);
              const barsN = rec.features?.bars ? ` · ${rec.features.bars}根` : '';
              drawPill(proj.bx + 2, proj.by, `${tagPrefix}${subLbl}${barsN}`, col);
            } else if (proj.type === 'triangle') {
              const col = isNeg ? pal.neg : pal.tri;
              if (proj.poly && proj.poly.every(p => p[0] != null && p[1] != null)) {
                ctx.fillStyle = col;
                ctx.globalAlpha = isSel ? 0.16 : (isNeg ? 0.05 : 0.09);
                ctx.beginPath();
                ctx.moveTo(proj.poly[0][0], proj.poly[0][1]);
                for (let k = 1; k < 4; k++) ctx.lineTo(proj.poly[k][0], proj.poly[k][1]);
                ctx.closePath();
                ctx.fill();
              }
              ctx.strokeStyle = col;
              ctx.globalAlpha = isSel ? 1 : (isNeg ? 0.45 : 0.85);
              ctx.lineWidth = isSel ? 2.2 : 1.5;
              ctx.setLineDash(isNeg ? [4, 4] : []);
              ctx.beginPath();
              ctx.moveTo(proj.ux1, proj.uy1); ctx.lineTo(proj.ux2, proj.uy2);
              ctx.moveTo(proj.lx1, proj.ly1); ctx.lineTo(proj.lx2, proj.ly2);
              ctx.stroke();
              // 收敛交点虚线
              if (proj.apexX != null && proj.apexY != null && proj.apexX > Math.min(proj.ux2, proj.lx2) && proj.apexX < W + 240) {
                ctx.globalAlpha = 0.4;
                ctx.setLineDash([3, 3]);
                ctx.lineWidth = 1.1;
                ctx.beginPath();
                ctx.moveTo(proj.ux2, proj.uy2); ctx.lineTo(proj.apexX, proj.apexY);
                ctx.moveTo(proj.lx2, proj.ly2); ctx.lineTo(proj.apexX, proj.apexY);
                ctx.stroke();
              }
              ctx.setLineDash([]);
              for (const [ax, ay] of [[proj.ux1, proj.uy1], [proj.ux2, proj.uy2], [proj.lx1, proj.ly1], [proj.lx2, proj.ly2]]) {
                ctx.fillStyle = pal.pillBg;
                ctx.beginPath(); ctx.arc(ax, ay, isSel ? 3.5 : 2.5, 0, Math.PI * 2); ctx.fill();
                ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.stroke();
              }
              drawPill(Math.min(proj.ux1, proj.lx1) + 2, Math.min(proj.uy1, proj.uy2), `${tagPrefix}${subLbl}`, col);
            } else if (proj.type === 'kline') {
              const bull = rec.subtype === 'marubozu_bull' || rec.subtype === 'pinbar_bull';
              const col = isNeg ? pal.neg : (bull ? pal.bull : pal.bear);
              if (proj.x < -30 || proj.x > W + 30) { ctx.restore(); continue; }
              ctx.fillStyle = col;
              ctx.globalAlpha = isSel ? 0.22 : (isNeg ? 0.08 : 0.14);
              ctx.fillRect(proj.bx, proj.by, proj.bw, proj.bh);
              ctx.strokeStyle = col;
              ctx.globalAlpha = isSel ? 1 : (isNeg ? 0.45 : 0.8);
              ctx.lineWidth = isSel ? 1.8 : 1.1;
              ctx.strokeRect(proj.bx, proj.by, proj.bw, proj.bh);
              const shortLbl = rec.subtype === 'marubozu_bull' ? '光头阳'
                : rec.subtype === 'marubozu_bear' ? '光头阴'
                  : rec.subtype === 'pinbar_bull' ? 'Pin↑' : 'Pin↓';
              drawPill(proj.x - 16, bull ? proj.bot + 4 : proj.top - 2, `${tagPrefix}${shortLbl}`, col, bull);
            }
            ctx.restore();
          }
        }

        // 2. 绘制进行中的橡皮筋预览与磁吸瞄准点
        if (ST.tool) {
          const col = ST.tool === 'trendline' ? pal.trend : (ST.tool === 'zone' ? pal.zone : (ST.tool === 'triangle' ? pal.tri : pal.bull));
          const pts = ST.draftPts;
          const hov = ST.hoverPt;
          ctx.save();
          // 已落点圆环
          for (let i = 0; i < pts.length; i++) {
            const x = X(pts[i].time), y = Y(pts[i].price);
            if (x == null || y == null) continue;
            ctx.fillStyle = col;
            ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5; ctx.stroke();
          }
          // 鼠标磁吸点
          if (hov) {
            const hx = X(hov.time), hy = Y(hov.price);
            if (hx != null && hy != null) {
              ctx.strokeStyle = col;
              ctx.lineWidth = 1.6;
              ctx.beginPath(); ctx.arc(hx, hy, 6, 0, Math.PI * 2); ctx.stroke();

              // 实时预览连线 / 区间 / 三角形
              if (ST.tool === 'trendline' && pts.length === 1) {
                const x1 = X(pts[0].time), y1 = Y(pts[0].price);
                if (x1 != null && y1 != null) {
                  ctx.setLineDash([5, 4]); ctx.lineWidth = 1.8;
                  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(hx, hy); ctx.stroke();
                }
              } else if (ST.tool === 'zone' && pts.length === 1) {
                const x1 = X(pts[0].time);
                if (x1 != null) {
                  const raw = typeof candlesFor === 'function' ? candlesFor('raw') : [];
                  const tA = Math.min(pts[0].time, hov.time), tB = Math.max(pts[0].time, hov.time);
                  let hi = -Infinity, lo = Infinity;
                  for (const c of raw) {
                    if (c.time < tA) continue;
                    if (c.time > tB) break;
                    if (c.high > hi) hi = c.high;
                    if (c.low < lo) lo = c.low;
                  }
                  const yHi = hi > -Infinity ? Y(hi) : null, yLo = lo < Infinity ? Y(lo) : null;
                  if (yHi != null && yLo != null) {
                    const bx = Math.min(x1, hx) - 4, bw = Math.max(10, Math.abs(hx - x1) + 8);
                    const by = Math.min(yHi, yLo), bh = Math.max(6, Math.abs(yLo - yHi));
                    ctx.fillStyle = col; ctx.globalAlpha = 0.14;
                    ctx.fillRect(bx, by, bw, bh);
                    ctx.globalAlpha = 0.9; ctx.setLineDash([4, 3]);
                    ctx.strokeRect(bx, by, bw, bh);
                  }
                }
              } else if (ST.tool === 'triangle') {
                // 已完成的第一条边
                if (pts.length >= 2) {
                  const ax = X(pts[0].time), ay = Y(pts[0].price), bx = X(pts[1].time), by = Y(pts[1].price);
                  if (ax != null && ay != null && bx != null && by != null) {
                    ctx.lineWidth = 2; ctx.setLineDash([]);
                    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
                  }
                }
                if (pts.length === 1 || pts.length === 3) {
                  const anchor = pts[pts.length - 1];
                  const ax = X(anchor.time), ay = Y(anchor.price);
                  if (ax != null && ay != null) {
                    ctx.setLineDash([5, 4]); ctx.lineWidth = 1.6;
                    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(hx, hy); ctx.stroke();
                  }
                }
              }
            }
          }
          ctx.restore();
        }
      });
    }
  }

  class StructView {
    constructor(prim) { this._prim = prim; this._renderer = new StructRenderer(prim); }
    update() {}
    renderer() { return this._renderer; }
  }

  class StructPrimitive {
    constructor(series) { this._series = series; this._view = new StructView(this); this._req = null; }
    attached(p) { this._req = p.requestUpdate; }
    updateAllViews() {}
    paneViews() { return [this._view]; }
  }

  function requestRedraw() {
    if (ST._prim && ST._prim._req) ST._prim._req();
  }

  // ---- 右侧「结构」面板渲染 ----
  function renderOutcomeHtml(rec, out) {
    if (!out || out.status === 'blind_pending') {
      return '<div class="st-out-blind">🔒 盲测保护中 · 本局揭示答案后自动结算后续行情走势</div>';
    }
    if (out.status === 'open_end' || out.status === 'replay_pending' || out.status === 'no_data' || out.status === 'unmatched') {
      return `<div class="st-out-empty">⏳ ${esc(out.moveClass || '暂无后续 K 线，向后推进复盘即可实时更新')}</div>`;
    }

    if (rec.type === 'kline') {
      const hRows = StructCore.KLINE_HORIZONS.map(h => {
        const d = out.horizons?.[h] || out.horizons?.[String(h)];
        if (!d) return '';
        const dirRet = typeof d.dirRetPct === 'number' && Number.isFinite(d.dirRetPct) ? d.dirRetPct : null;
        const cls = dirRet > 0 ? 'up' : (dirRet < 0 ? 'down' : '');
        const tag = h === 1
          ? (d.brokeSignalExtreme ? '破极值' : (d.failedSignalStop ? '破止损' : '内敛'))
          : (h === 2 ? (d.twoBarConsecSameDir ? '连2根同向' : '非连续') : fmtNum(d.mfeR, 'R'));
        return `<tr><td>+${h}根${d.resolved ? '' : '*'}</td><td class="${cls}"><b>${fmtPct(dirRet)}</b></td><td>+${fmtNum(d.mfePct)}% / -${fmtNum(d.maePct)}%</td><td>${esc(tag)}</td></tr>`;
      }).join('');
      const race = out.riskRace5 || {};
      const sb = typeof race.stopBar === 'number' && Number.isFinite(race.stopBar) ? Math.round(race.stopBar) : null;
      const raceTxt = race.eligible === false ? '无止损距离'
        : race.hit2RBeforeStop ? '先达 2R'
          : race.hit1RBeforeStop ? '先达 1R'
            : (race.ambiguous1R ? '同根歧义' : (sb ? `第${sb}根破止损` : '5根内未触发'));
      return `
        <div class="st-out-head">
          <span>裸K 短线效果（${out.evalDir === 1 ? '看涨' : '看跌'}）</span>
          <span class="st-move-pill">${esc(out.moveClass)}</span>
        </div>
        <div class="st-out-meta">连续同向 <b>${fmtInt(out.consecSameDirBars)}</b> 根 · 5根风控 <b>${esc(raceTxt)}</b></div>
        <table class="st-tbl">
          <thead><tr><th>窗口</th><th>顺向收益</th><th>MFE / MAE</th><th>特征</th></tr></thead>
          <tbody>${hRows}</tbody>
        </table>`;
    }

    // 区间 / 三角形 / 趋势线
    const btb = fmtNum(out.barsToBreakout);
    const brkTxt = out.breakoutState === 'bounce_up'
      ? `↗ 支撑弹起（+${btb}根）`
      : out.breakoutState === 'bounce_down'
        ? `↘ 阻力回落（+${btb}根）`
        : out.breakoutDir === 1
          ? `▲ 上破（+${btb}根${out.fakeout ? ' · 假突破' : ''}）`
          : out.breakoutDir === -1
            ? `▼ 下破（+${btb}根${out.fakeout ? ' · 假突破' : ''}）`
            : '— 15根内未有效突破';
    const rm = out.runMetrics || {};
    const hRows = StructCore.STRUCT_HORIZONS.map(h => {
      const d = out.horizons?.[h] || out.horizons?.[String(h)];
      if (!d) return '';
      const vRaw = typeof d.dirRetPct === 'number' && Number.isFinite(d.dirRetPct) ? d.dirRetPct : d.retPct;
      const v = typeof vRaw === 'number' && Number.isFinite(vRaw) ? vRaw : null;
      const cls = v > 0 ? 'up' : (v < 0 ? 'down' : '');
      const mult = typeof d.boxHeightMult === 'number' && Number.isFinite(d.boxHeightMult)
        ? `${d.boxHeightMult}×高`
        : fmtNum(d.mfeDirAtr, 'A');
      const mfeP = fmtNum(typeof d.mfeDirPct === 'number' ? d.mfeDirPct : d.mfeUpPct);
      const maeP = fmtNum(typeof d.maeDirPct === 'number' ? d.maeDirPct : d.mfeDownPct);
      return `<tr><td>+${h}根${d.resolved ? '' : '*'}</td><td class="${cls}"><b>${fmtPct(v)}</b></td><td>+${mfeP}% / -${maeP}%</td><td>${esc(mult)}</td></tr>`;
    }).join('');
    return `
      <div class="st-out-head">
        <span>结构后续走势${out.status === 'partial' ? '（未满）' : ''}</span>
        <span class="st-move-pill st-move-${out.moveClass === '连续上涨' ? 'up' : (out.moveClass === '连续下跌' ? 'dn' : (out.moveClass === '假突破回落' ? 'warn' : 'flat'))}">${esc(out.moveClass)}</span>
      </div>
      <div class="st-out-meta">${esc(brkTxt)} · 最长连涨 <b>${fmtInt(rm.maxConsecUpBars)}</b> / 连跌 <b>${fmtInt(rm.maxConsecDownBars)}</b> 根</div>
      <table class="st-tbl">
        <thead><tr><th>窗口</th><th>顺向收益</th><th>MFE / MAE</th><th>延伸</th></tr></thead>
        <tbody>${hRows}</tbody>
      </table>`;
  }

  function renderFeaturesPreview(rec) {
    const f = rec.features || {};
    if (rec.type === 'kline') {
      const sw = f.sweepPrev20Low ? '扫20低' : (f.sweepPrev20High ? '扫20高' : (f.sweepPrev5Low ? '扫5低' : (f.sweepPrev5High ? '扫5高' : '无扫单')));
      return `
        <span>实体占比 <b>${fmtPct01(f.bodyToRange)}</b></span>
        <span>下影/上影 <b>${fmtPct01(f.lowerWickToRange)} / ${fmtPct01(f.upperWickToRange)}</b></span>
        <span>实体/ATR14 <b>${fmtNum(f.bodyAtr14, 'A')}</b></span>
        <span>量比20 <b>${fmtNum(f.volRatio20, '×')}</b></span>
        <span>流动性 <b>${esc(sw)}</b></span>
        <span>60日分位 <b>${fmtPct01(f.pos60)}</b></span>`;
    }
    if (rec.type === 'zone') {
      return `
        <span>持续 <b>${fmtNum(f.bars)} 根</b></span>
        <span>核心箱宽 <b>${fmtNum(f.boxPct, '%')}</b> (${fmtNum(f.boxAtr60, 'A60')})</span>
        <span>后半波幅比 <b>${fmtNum(f.trSecondHalfRatio, '×')}</b></span>
        <span>后半量能比 <b>${fmtNum(f.volSecondHalfRatio, '×')}</b></span>
        <span>前20根涨跌 <b>${fmtPct(f.priorRet20Pct)}</b></span>
        <span>箱内收盘位 <b>${fmtPct01(f.closePosInBox)}</b></span>`;
    }
    if (rec.type === 'triangle') {
      return `
        <span>跨度 <b>${fmtNum(f.bars)} 根</b></span>
        <span>收敛压缩 <b>${fmtPct01(f.compressionRatio)}</b></span>
        <span>距交点 <b>${fmtNum(f.barsToApex)} 根</b> (${fmtNum(f.apexProgressPct, '%')})</span>
        <span>上下触碰 <b>${fmtInt(f.upperTouches)} / ${fmtInt(f.lowerTouches)} 次</b></span>
        <span>后半波幅比 <b>${fmtNum(f.trSecondHalfRatio, '×')}</b></span>
        <span>后半量能比 <b>${fmtNum(f.volSecondHalfRatio, '×')}</b></span>`;
    }
    return `
      <span>跨度 <b>${fmtNum(f.spanBars)} 根</b></span>
      <span>斜率 <b>${fmtNum(f.slopeAtrPerBar, ' A/根')}</b></span>
      <span>线内触碰 <b>${fmtInt(f.touchCount)} 次</b></span>
      <span>收盘穿刺 <b>${fmtInt(f.closeViolations)} 次</b></span>
      <span>锚点分型 <b>L${fmtInt(f.p1SwingLeft)} / L${fmtInt(f.p2SwingLeft)}</b></span>
      <span>距线距离 <b>${fmtNum(f.distCloseToLineAtr, 'A')}</b></span>`;
  }

  function renderStatsView() {
    if (isBlind()) {
      return '<div class="st-out-blind">🔒 盲测练习期间已隐藏全库历史统计，避免暴露品种与历史胜率；揭示答案后自动开放。</div>';
    }
    const sym = ST._frame?.sym || curSym();
    const tf = ST._frame?.tf || curTf();
    const inRep = !!ST._frame?.replay;
    // 复盘模式下强制仅统计当前品种/周期游标前可见样本（其他品种无对应游标 K 线，不可混入全市场防止未来泄露）
    const effectiveScope = inRep ? 'sym' : ST.statsScope;
    const statsInput = inRep
      ? ST.visible.map(r => ({ ...r, outcome: getOutcomeForDisplay(r) }))
      : ST.store;
    const stats = StructCore.aggregateStats(statsInput, {
      sym: effectiveScope === 'sym' ? sym : '',
      tf: effectiveScope === 'sym' ? tf : '',
      type: ST.statsType,
      collectionMode: ST.statsMode,
      excludeNeg: ST.statsExcludeNeg,
    });

    const ks = stats.kline;
    const ss = stats.structure;

    const subRowsHtml = stats.bySubtype.length
      ? stats.bySubtype.map(row => {
          const isK = row.type === 'kline';
          const s = row.stats;
          const m1 = isK ? `次根胜 ${fmtRate(s.next1WinRate)}` : `连趋势 ${fmtRate(s.sustainedTrendRate)}`;
          const m2 = isK ? `连2根 ${fmtRate(s.next2ConsecRate)}` : `假突破 ${fmtRate(s.fakeoutRate)}`;
          const m3 = isK ? fmtPct(s.next2AvgRetPct) : fmtPct(s.avgRet10DirPct);
          return `<tr>
            <td><b>${esc(row.subtypeLabel)}</b></td>
            <td>${s.evaluated}/${s.total}</td>
            <td>${esc(m1)}</td>
            <td>${esc(m2)}</td>
            <td><b>${esc(m3)}</b></td>
          </tr>`;
        }).join('')
      : '<tr><td colspan="5" class="st-empty-cell">当前筛选下暂无已结算标注样本</td></tr>';

    return `
      <div class="st-stats-filters">
        <div class="st-seg-mini">
          <button type="button" class="st-chip${effectiveScope === 'sym' ? ' active' : ''}" data-st="stats-scope" data-val="sym">当前 ${esc(sym)}${inRep ? '（复盘）' : ''}</button>
          <button type="button" class="st-chip${effectiveScope === 'all' ? ' active' : ''}" data-st="stats-scope" data-val="all" ${inRep ? 'disabled title="复盘模式下仅统计当前品种游标前可见样本，退出复盘后可看全市场"' : ''}>全市场</button>
        </div>
        <select class="st-sel" data-st-sel="statsMode" aria-label="样本来源">
          <option value="all"${ST.statsMode === 'all' ? ' selected' : ''}>全部采集模式</option>
          <option value="causal_only"${ST.statsMode === 'causal_only' ? ' selected' : ''}>仅因果（盲测+复盘）</option>
          <option value="practice_blind"${ST.statsMode === 'practice_blind' ? ' selected' : ''}>仅纯盲测练习</option>
          <option value="normal_hindsight"${ST.statsMode === 'normal_hindsight' ? ' selected' : ''}>仅正常历史回看</option>
        </select>
        <label class="st-chk"><input type="checkbox" data-st-chk="excludeNeg" ${ST.statsExcludeNeg ? 'checked' : ''}>排除反例 (${stats.negCount})</label>
      </div>

      <div class="st-stat-card">
        <div class="st-stat-title">波段结构效果（箱体/蓄势/中继/三角/趋势线）<span>N=${ss.evaluated}/${ss.total}</span></div>
        <div class="st-kpi-grid">
          <div class="st-kpi"><span>连续趋势率</span><b>${fmtRate(ss.sustainedTrendRate)}</b><small>涨${fmtRate(ss.sustainedUpRate)} · 跌${fmtRate(ss.sustainedDownRate)}</small></div>
          <div class="st-kpi"><span>假突破率</span><b>${fmtRate(ss.fakeoutRate)}</b><small>上破${ss.upCount} · 下破${ss.downCount}${ss.bounceCount ? ` · 弹${ss.bounceCount}` : ''}</small></div>
          <div class="st-kpi"><span>+10根顺向均幅</span><b>${fmtPct(ss.avgRet10DirPct)}</b><small>+20根 ${fmtPct(ss.avgRet20DirPct)}</small></div>
          <div class="st-kpi"><span>20根 MFE/MAE</span><b>${fmtNum(ss.avgMfe20Atr, 'A')} / ${fmtNum(ss.avgMae20Atr, 'A')}</b><small>箱高 ${fmtNum(ss.avgBoxHeightMult, '×')}</small></div>
        </div>
      </div>

      <div class="st-stat-card">
        <div class="st-stat-title">裸K 短线效果（光头阳/阴/Pinbar · +1~+5根）<span>N=${ks.evaluated}/${ks.total}</span></div>
        <div class="st-kpi-grid">
          <div class="st-kpi"><span>下1根顺向胜率</span><b>${fmtRate(ks.next1WinRate)}</b><small>均幅 ${fmtPct(ks.next1AvgRetPct)}</small></div>
          <div class="st-kpi"><span>连续2根同向率</span><b>${fmtRate(ks.next2ConsecRate)}</b><small>2根均幅 ${fmtPct(ks.next2AvgRetPct)}</small></div>
          <div class="st-kpi"><span>5根先达 1R / 2R</span><b>${fmtRate(ks.hit1RRate)} / ${fmtRate(ks.hit2RRate)}</b><small>平均连涨/跌 ${fmtNum(ks.avgConsecBars)}根</small></div>
          <div class="st-kpi"><span>5根均 MFE/MAE</span><b>+${fmtNum(ks.avgMfe5Pct, '%')} / -${fmtNum(ks.avgMae5Pct, '%')}</b><small>均 ${fmtNum(ks.avgMfe5R, 'R')}</small></div>
        </div>
      </div>

      <div class="st-stat-card">
        <div class="st-stat-title">各子类型真实表现对比</div>
        <table class="st-tbl st-tbl-comp">
          <thead><tr><th>形态</th><th>样本</th><th>核心延续</th><th>风险/次级</th><th>均收益</th></tr></thead>
          <tbody>${subRowsHtml}</tbody>
        </table>
      </div>`;
  }

  function renderPanel() {
    const host = document.getElementById('structSideHost');
    if (!host || typeof StructCore === 'undefined') return;
    const synced = isFrameSynced();
    const blind = isBlind();
    const sym = ST._frame?.sym || curSym();
    const tf = ST._frame?.tf || curTf();
    const allCount = Object.keys(ST.store).length;
    const selRec = ST.selId ? ST.visible.find(x => x.id === ST.selId) || null : null;

    const toolBtn = (t, ico, lbl, sub) => `
      <button type="button" class="st-tool-btn${ST.tool === t ? ' active' : ''}" data-st="tool" data-val="${t}" ${synced ? '' : 'disabled'}>
        <span class="st-tool-ico">${ico}</span>
        <span class="st-tool-lbl">${lbl}</span>
        <small>${sub}</small>
      </button>`;

    const presetRow = ST.tool ? `
      <div class="st-preset-row">
        <span class="st-lbl-xs">子类预设：</span>
        <button type="button" class="st-chip${!ST.presetSubtype ? ' active' : ''}" data-st="preset" data-val="">自动识别</button>
        ${StructCore.SUBTYPES[ST.tool].map(s =>
          `<button type="button" class="st-chip${ST.presetSubtype === s.id ? ' active' : ''}" data-st="preset" data-val="${s.id}">${esc(s.label)}</button>`
        ).join('')}
      </div>` : '';

    let inspectorHtml = '';
    if (selRec) {
      const out = getOutcomeForDisplay(selRec);
      const modeLabel = selRec.collectionMode === 'practice_blind' ? '盲测'
        : selRec.collectionMode === 'replay_causal' ? '复盘' : '历史';
      const timeRange = selRec.type === 'kline'
        ? fmtTimeLabel(selRec.startTime, selRec.tf)
        : `${fmtTimeLabel(selRec.startTime, selRec.tf)} ~ ${fmtTimeLabel(selRec.endTime, selRec.tf)}`;

      inspectorHtml = `
        <div class="st-inspector">
          <div class="st-insp-head">
            <span class="st-type-tag st-type-${selRec.type}">${esc(StructCore.TYPE_LABELS[selRec.type])}</span>
            <span class="st-insp-date">${esc(timeRange)}</span>
            <span class="st-mode-tag">${modeLabel}</span>
            ${blind ? '' : `<button type="button" class="st-link" data-st="focus" data-id="${esc(selRec.id)}">定位</button>`}
            <button type="button" class="st-link st-danger" data-st="delete" data-id="${esc(selRec.id)}">删除</button>
          </div>
          <div class="st-edit-row">
            ${StructCore.SUBTYPES[selRec.type].map(s =>
              `<button type="button" class="st-chip${selRec.subtype === s.id ? ' active' : ''}" data-st="set-sub" data-val="${s.id}">${esc(s.label)}</button>`
            ).join('')}
          </div>
          <div class="st-edit-row">
            <span class="st-lbl-xs">预期：</span>
            ${[[1, '看涨'], [-1, '看跌'], [0, '中性']].map(([v, l]) =>
              `<button type="button" class="st-chip${selRec.expectedDir === v ? ' active' : ''}" data-st="set-dir" data-val="${v}">${l}</button>`
            ).join('')}
            <span class="st-lbl-xs" style="margin-left:4px;">质量：</span>
            ${StructCore.QUALITIES.map(q =>
              `<button type="button" class="st-chip${selRec.quality === q.id ? ' active' : ''}${q.id === 'neg' ? ' st-chip-neg' : ''}" data-st="set-qual" data-val="${q.id}">${esc(q.label)}</button>`
            ).join('')}
          </div>
          <input type="text" class="st-note-inp" data-st-note maxlength="300" value="${esc(selRec.note || '')}" placeholder="写下判断依据（供 AI 提取规则，回车保存）">
          <div class="st-feat-grid">${renderFeaturesPreview(selRec)}</div>
          <div class="st-outcome-box">${renderOutcomeHtml(selRec, out)}</div>
        </div>`;
    }

    const filteredList = ST.visible.filter(r => ST.filterType === 'all' || r.type === ST.filterType);
    const listHtml = filteredList.length
      ? filteredList.slice().reverse().map(r => {
          const out = getOutcomeForDisplay(r);
          const subLbl = StructCore.SUBTYPE_MAP[r.type]?.[r.subtype] || r.subtype;
          const tLbl = fmtTimeLabel(r.endTime, r.tf);
          const outBadge = out?.moveClass ? `<span class="st-row-out">${esc(out.moveClass)}</span>` : '';
          const qBadge = r.quality === 'neg' ? '<span class="st-row-neg">反例</span>' : `<span class="st-row-q">${esc(r.quality)}</span>`;
          return `
            <button type="button" class="st-list-row${r.id === ST.selId ? ' active' : ''}" data-st="select" data-id="${esc(r.id)}">
              <span class="st-dot st-dot-${r.type}"></span>
              <span class="st-row-main"><b>${esc(subLbl)}</b><small>${esc(tLbl)}</small></span>
              ${qBadge}
              ${outBadge}
            </button>`;
        }).join('')
      : `<div class="st-empty-list">${ST.visible.length ? '当前类别下暂无标注' : '点击上方 4 类工具，直接在 K 线图上点选即可标注结构'}</div>`;

    const isArmed = synced && !!ST._clearArmedScope && ST._clearArmedScope === currentClearTargetMeta().armKey;
    const annotateHtml = `
      <div class="st-tool-grid">
        ${toolBtn('trendline', '╱', '趋势线', '2点连线')}
        ${toolBtn('zone', '▭', '区间/箱体', '蓄势·箱体·中继')}
        ${toolBtn('triangle', '△', '三角形', '4点两线收敛')}
        ${toolBtn('kline', '▮', '裸K', '光头阳阴·Pinbar')}
      </div>
      ${presetRow}
      <div class="st-opt-bar">
        <label class="st-opt-lbl">吸附
          <select class="st-sel" data-st-sel="snapMode">
            <option value="auto_extreme"${ST.snapMode === 'auto_extreme' ? ' selected' : ''}>极值自动</option>
            <option value="close"${ST.snapMode === 'close' ? ' selected' : ''}>收盘价</option>
            <option value="free"${ST.snapMode === 'free' ? ' selected' : ''}>自由价位</option>
          </select>
        </label>
        <label class="st-chk" title="标完一个结构后保持当前工具继续标注"><input type="checkbox" data-st-chk="continuous" ${ST.continuous ? 'checked' : ''}>连续</label>
        <label class="st-chk" title="主图显示/隐藏已标注结构"><input type="checkbox" data-st-chk="showOverlay" ${ST.showOverlay ? 'checked' : ''}>显示图层</label>
        ${ST.tool ? '<button type="button" class="st-chip st-chip-neg" data-st="cancel-tool">退出标点</button>' : ''}
      </div>
      ${inspectorHtml}
      <div class="st-list-head">
        <span>${blind ? '本局标注' : `${esc(sym)} ${esc(tf)} 标注`} (${ST.visible.length})</span>
        <div class="st-list-filters">
          ${[['all', '全'], ['trendline', '线'], ['zone', '框'], ['triangle', '角'], ['kline', 'K']].map(([v, l]) =>
            `<button type="button" class="st-chip${ST.filterType === v ? ' active' : ''}" data-st="filter-list" data-val="${v}">${l}</button>`
          ).join('')}
        </div>
      </div>
      <div class="st-list">${listHtml}</div>`;

    host.innerHTML = `
      <div class="st-subtabs">
        <button type="button" class="st-subtab${ST.subTab === 'annotate' ? ' active' : ''}" data-st="subtab" data-val="annotate">图上标注 (${ST.visible.length})</button>
        <button type="button" class="st-subtab${ST.subTab === 'stats' ? ' active' : ''}" data-st="subtab" data-val="stats">效果统计${blind ? ' 🔒' : ''}</button>
      </div>
      ${ST.subTab === 'stats' ? renderStatsView() : annotateHtml}
      <div class="st-foot">
        <span class="st-foot-meta">${blind ? '盲测中仅限本局操作' : `全库 <b>${allCount}</b> 条 · ${storageUsageKb()} KB`}</span>
        <div class="st-foot-acts">
          ${blind ? '' : `<button type="button" class="btn btn-ghost st-fbtn" data-st="export" ${allCount ? '' : 'disabled'} title="导出含 35+ 因果特征、局部 K 线窗口与前向统计的 JSON 数据包供 AI 生成算法">导出 AI 包</button>`}
          ${blind ? '' : '<label class="btn btn-ghost st-fbtn st-imp-lbl">导入<input type="file" accept=".json,application/json" data-st-import hidden></label>'}
          <button type="button" class="btn btn-ghost btn-danger st-fbtn${isArmed ? ' is-armed' : ''}" data-st="clear-scope" ${(synced && ST.visible.length) ? '' : 'disabled'}>${isArmed ? '再点确认' : (blind ? '清本局' : '清本品种')}</button>
        </div>
      </div>`;
  }

  // ---- 事件绑定 ----
  function bindPanelEvents() {
    const host = document.getElementById('structSideHost');
    if (!host || host._structBound) return;
    host._structBound = true;

    host.addEventListener('click', e => {
      const btn = e.target.closest('[data-st]');
      if (!btn || btn.disabled) return;
      const act = btn.dataset.st;
      if (act === 'subtab') {
        ST.subTab = btn.dataset.val === 'stats' ? 'stats' : 'annotate';
        renderPanel();
      } else if (act === 'tool') {
        const t = btn.dataset.val;
        if (ST.tool === t) cancelTool(false);
        else startTool(t);
      } else if (act === 'preset') {
        ST.presetSubtype = btn.dataset.val || '';
        renderPanel();
      } else if (act === 'cancel-tool') {
        cancelTool(false);
      } else if (act === 'select') {
        focusAnnotation(btn.dataset.id);
      } else if (act === 'focus') {
        focusAnnotation(btn.dataset.id);
      } else if (act === 'delete') {
        deleteAnnotation(btn.dataset.id);
      } else if (act === 'set-sub') {
        updateSelectedRecord({ subtype: btn.dataset.val });
      } else if (act === 'set-dir') {
        updateSelectedRecord({ expectedDir: Number(btn.dataset.val) });
      } else if (act === 'set-qual') {
        updateSelectedRecord({ quality: btn.dataset.val });
      } else if (act === 'filter-list') {
        ST.filterType = btn.dataset.val || 'all';
        renderPanel();
      } else if (act === 'stats-scope') {
        ST.statsScope = btn.dataset.val === 'all' ? 'all' : 'sym';
        renderPanel();
      } else if (act === 'export') {
        exportAiJson();
      } else if (act === 'clear-scope') {
        clearCurrentScope();
      }
    });

    host.addEventListener('change', e => {
      const sel = e.target.closest('[data-st-sel]');
      if (sel) {
        const k = sel.dataset.stSel;
        if (k === 'snapMode') { ST.snapMode = sel.value; savePrefs(); }
        else if (k === 'statsMode') { ST.statsMode = sel.value; renderPanel(); }
        return;
      }
      const chk = e.target.closest('[data-st-chk]');
      if (chk) {
        const k = chk.dataset.stChk;
        if (k === 'continuous') { ST.continuous = !!chk.checked; savePrefs(); }
        else if (k === 'showOverlay') { ST.showOverlay = !!chk.checked; savePrefs(); requestRedraw(); }
        else if (k === 'excludeNeg') { ST.statsExcludeNeg = !!chk.checked; renderPanel(); }
        return;
      }
      if (e.target.matches('[data-st-import]')) {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) importJsonFile(f);
      }
    });

    host.addEventListener('focusout', e => {
      if (e.target.matches('[data-st-note]')) {
        const v = String(e.target.value || '').trim().slice(0, 300);
        const cur = ST.selId ? ST.store[ST.selId] : null;
        if (cur && (cur.note || '') !== v) updateSelectedRecord({ note: v });
      }
    });

    host.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target.matches('[data-st-note]')) {
        e.preventDefault();
        e.target.blur();
      }
    });
  }

  function bindGlobalEvents() {
    // 顶部悬浮标点引导条
    const banner = document.getElementById('structPickBanner');
    if (banner && !banner._structBound) {
      banner._structBound = true;
      banner.addEventListener('click', e => {
        if (e.target.closest('[data-st-banner-back]')) undoDraftPoint();
        else if (e.target.closest('[data-st-banner-cancel]')) cancelTool(false);
      });
    }

    // 画线菜单快捷入口
    const openBtn = document.getElementById('openStructStudioBtn');
    if (openBtn && !openBtn._structBound) {
      openBtn._structBound = true;
      openBtn.addEventListener('click', () => {
        window.closeToolbarPopovers?.();
        if (typeof isSideCollapsed === 'function' && isSideCollapsed() && typeof setSideCollapsed === 'function') {
          setSideCollapsed(false);
        }
        if (typeof setSideTab === 'function') setSideTab('struct');
      });
    }

    // 右键取消正在进行的结构标点
    const chartEl = document.getElementById('chart');
    if (chartEl && !chartEl._structCtxBound) {
      chartEl._structCtxBound = true;
      chartEl.addEventListener('contextmenu', e => {
        if (!ST.tool) return;
        e.preventDefault();
        e.stopPropagation();
        cancelTool(false);
        window.showToast?.('已退出结构标注工具', 'info', 1400);
      }, true);
    }

    // Backspace 退回上一点
    window.addEventListener('keydown', e => {
      if (!ST.tool) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
      if (e.key === 'Backspace' && ST.draftPts.length > 0) {
        e.preventDefault();
        undoDraftPoint();
      }
    });
  }

  function setupStructureAnnotator() {
    if (ST._ready) return;
    ST._ready = true;
    hydrate();
    bindPanelEvents();
    bindGlobalEvents();

    if (typeof candleSeries !== 'undefined' && candleSeries && !ST._prim) {
      ST._prim = new StructPrimitive(candleSeries);
      candleSeries.attachPrimitive(ST._prim);
    }

    if (typeof chart !== 'undefined' && chart) {
      if (typeof chart.subscribeCrosshairMove === 'function') {
        chart.subscribeCrosshairMove(param => {
          if (!ST.tool) return;
          ST.hoverPt = resolveChartCursorPoint(param);
          requestRedraw();
        });
      }
      if (typeof chart.subscribeClick === 'function') {
        chart.subscribeClick(param => {
          if (!isFrameSynced() || !param || !param.point) return;
          if (param.sourceEvent?.shiftKey) return; // 保留给 Shift+单击测距
          if (typeof prChartPicking === 'function' && prChartPicking()) return;
          if (typeof annChartPickBusy === 'function' && annChartPickBusy()) return;
          if (typeof drawingMgr !== 'undefined' && drawingMgr && drawingMgr.tool?.()) return;

          if (ST.tool) {
            const pt = resolveChartCursorPoint(param);
            if (!pt) return;
            const need = requiredClicksFor(ST.tool);
            // 同点防误双击（三角形的第 3 点属于第二条边线起点，允许与第一条边线终点同根）
            const nPts = ST.draftPts.length;
            const mustDifferFrom = (ST.tool === 'triangle')
              ? (nPts === 1 ? ST.draftPts[0] : (nPts === 3 ? ST.draftPts[2] : null))
              : (ST.tool !== 'kline' && nPts > 0 ? ST.draftPts[nPts - 1] : null);
            if (mustDifferFrom && mustDifferFrom.time === pt.time) {
              window.showToast?.('请选择另一根 K 线作为下一点', 'warn', 1600);
              return;
            }
            ST.draftPts.push(pt);
            if (ST.draftPts.length >= need) {
              const ok = commitDraftAnnotation(ST.tool, ST.draftPts.slice());
              if (!ok) ST.draftPts.pop();
            } else {
              syncPickBanner();
              requestRedraw();
            }
            return;
          }

          // 空闲态 2D 命中选择已有结构（与画布渲染共享视口区间裁剪及精确投影/多边形几何）
          if (!ST.showOverlay || !ST.visible.length || Date.now() < ST._suppressClickUntil) return;
          if (typeof timeToX !== 'function' || !ST._prim?._series) return;
          const px = param.point.x, py = param.point.y;
          const series = ST._prim._series;
          const chartW = document.getElementById('chart')?.clientWidth || 1600;
          const hitList = getViewportRecords(ST.visible);
          let bestId = null, bestDist = Infinity;
          for (let i = 0; i < hitList.length; i++) {
            const rec = hitList[i];
            const d = hitTestRecord(projectRecord(rec, series, timeToX, chartW), px, py);
            if (d < bestDist) { bestDist = d; bestId = rec.id; }
          }
          if (bestId) {
            ST.selId = bestId;
            renderPanel();
            requestRedraw();
          }
        });
      }
    }

    recompute(true);
  }

  root.StructureAnnotator = {
    setup: setupStructureAnnotator,
    refresh: () => recompute(false),
    recompute: () => recompute(true),
    setLoading,
    onTrainerReveal,
    startTool,
    cancelTool,
    isPicking: () => !!ST.tool,
    importShelfBox,
    focusAnnotation,
    exportAiJson,
    state: () => ST,
  };
  root.structureAnnotatorRefresh = () => recompute(false);

  if (root.document) {
    if (root.document.readyState === 'loading') {
      root.document.addEventListener('DOMContentLoaded', setupStructureAnnotator, { once: true });
    } else {
      setupStructureAnnotator();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
