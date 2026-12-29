// js/31-crypto-drill-ui.js — 加密货币专属复盘与多币联动练习工坊 UI (4H / 1H / 15m · BTC/ETH/SOL 1~3 品种同屏)
// 懒加载于 feat-crypto-drill.bundle.js，首屏 0 KB。完整适配深/浅双主题、同步十字光标与缩放、多币模拟交易与 PracticeStore 归档。
(function (root) {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const C = () => root.CryptoDrillCore;
  const getPracticeStore = () => (typeof PracticeStore !== 'undefined' ? PracticeStore : root.PracticeStore);
  const DB_NAME = 'chan_crypto_drill_db_v1';
  const DB_VER = 1;
  const PREF_KEY = 'chan.crypto_drill.prefs.v1';
  const MAX_CHUNK_CACHE = 80;
  const DAILY_TTL_MS = 6 * 3600 * 1000;

  const MS = root.MarketShared;
  const esc = MS.esc;
  const isLight = MS.isLightTheme;

  const chartPalette = () => MS.chartPalette(
    { upVol: 'rgba(8,153,129,.26)', downVol: 'rgba(225,29,72,.26)', entry: '#2563eb', stop: '#e11d48', tp: '#059669', refLine: '#0ea5e9', trendLine: '#f59e0b' },
    { upVol: 'rgba(13,159,134,.28)', downVol: 'rgba(239,68,82,.28)', entry: '#60a5fa', stop: '#f87171', tp: '#34d399', refLine: '#38bdf8', trendLine: '#fbbf24' }
  );
  const fmtInt = MS.fmtInt;
  const fmtPx = (px, prec) => MS.fmtPx(px, prec, 'crypto');
  const fmtU = (v, signed = true) => MS.fmtU(v, signed);
  const fmtPct = MS.fmtPct;
  const fmtDur = MS.fmtDur;

  // ==================== IndexedDB 缓存与偏好 ====================
  const idb = MS.createIdbKv(DB_NAME, DB_VER, [
    { name: 'chunks', keyPath: 'key' },
    { name: 'daily', keyPath: 'sym' },
  ]);
  const openDb = idb.open;
  const idbGet = idb.get;
  const idbPut = idb.put;

  async function cacheChunkPut(key, bars, source) {
    await idbPut('chunks', { key, bars, source, ts: Date.now() });
    try {
      const db = await openDb();
      if (!db) return;
      const tx = db.transaction('chunks', 'readwrite');
      const st = tx.objectStore('chunks');
      const allReq = st.getAll();
      allReq.onsuccess = () => {
        const list = allReq.result || [];
        if (list.length <= MAX_CHUNK_CACHE) return;
        list.sort((a, b) => (a.ts || 0) - (b.ts || 0));
        for (let i = 0; i < list.length - MAX_CHUNK_CACHE; i++) st.delete(list[i].key);
      };
    } catch {}
  }

  function loadPrefs() {
    try { return JSON.parse(localStorage.getItem(PREF_KEY) || '{}') || {}; } catch { return {}; }
  }
  function savePrefs() {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({
        mode: ST.mode,
        tf: ST.tf,
        symbols: ST.symbols,
        era: ST.era,
        topic: ST.topic,
        forward: ST.forward,
        layout2: ST.layout2,
        layout3: ST.layout3,
        maOn: ST.maOn,
        volOn: ST.volOn,
        macdOn: ST.macdOn,
        showDailyCtx: ST.showDailyCtx,
        syncZoom: ST.syncZoom,
        anonSyms: ST.anonSyms,
        capital0: ST.capital0,
        defaultLev: ST.defaultLev,
        qoMin: ST.qo?.min !== false,
        qoExpect: ST.qo?.expect || '中线',
      }));
    } catch {}
  }

  const DRAFT_KEY = 'chan.crypto_drill.draft.v1';
  let _draftTimer = 0;

  function hasActiveBlindProgress() {
    if (!ST.drill || !ST.portfolio || ST.mode !== 'blind' || ST.revealed || ST.replayReviewSession) return false;
    const step = getBaseStep(ST.drill, ST.cursorEndSec);
    return step > 0 || ST.portfolio.positions.length > 0 || ST.portfolio.closedTrades.length > 0
      || (ST.marks && ST.marks.length > 0) || (ST.drawings && ST.drawings.length > 0);
  }

  function clearBlindDraft() {
    if (_draftTimer) { clearTimeout(_draftTimer); _draftTimer = 0; }
    try { localStorage.removeItem(DRAFT_KEY); } catch {}
  }

  function saveBlindDraft() {
    if (_draftTimer) { clearTimeout(_draftTimer); _draftTimer = 0; }
    if (!hasActiveBlindProgress()) return;
    try {
      const d = ST.drill;
      const startTs = d.startEndSec - d.baseTfSec;
      const durSec = Math.max(ST.durSec || 0, Math.floor((Date.now() - (ST.startWallTs || Date.now())) / 1000));
      const payload = {
        v: 1,
        savedAt: Date.now(),
        symbols: d.symbols.slice(),
        baseTf: d.baseTf,
        viewTf: ST.tf,
        startTs,
        startEndSec: d.startEndSec,
        cursorEndSec: ST.cursorEndSec,
        forward: d.forward,
        topic: d.topic || 'random',
        era: d.era || 'all',
        repeatOfSessionId: ST.repeatOfSessionId ?? null,
        capital0: ST.portfolio.capital0,
        durSec,
        marks: (ST.marks || []).slice(0, 120),
        drawings: (ST.drawings || []).slice(0, 120),
        walk: C().cloneWalk(ST.walk),
        portfolio: ST.portfolio.serializeState(),
      };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
    } catch {}
  }

  function scheduleDraftSave() {
    if (!hasActiveBlindProgress()) return;
    if (_draftTimer) return;
    _draftTimer = setTimeout(saveBlindDraft, 500);
  }

  function loadBlindDraft() {
    try {
      const raw = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (!C().isValidCryptoDraft(raw)) {
        if (raw) localStorage.removeItem(DRAFT_KEY);
        return null;
      }
      return raw;
    } catch {
      return null;
    }
  }

  function archiveDraftAsInterrupted(draft) {
    const psStore = getPracticeStore();
    if (!draft || typeof psStore?.put !== 'function') return;
    const pf = C().createPortfolio({ capital0: Number(draft.capital0) || 100000 });
    pf.restoreState(draft.portfolio);
    let openMargin = 0;
    for (const p of pf.positions) openMargin += C().posMarginOf(p);
    const tfSec = C().TF_SEC[draft.baseTf] || C().H1_SEC;
    const step = Math.max(0, Math.round(((Number(draft.cursorEndSec) || draft.startEndSec) - draft.startEndSec) / tfSec));
    const endTs = Math.max(draft.startTs, Math.floor(((Number(draft.cursorEndSec) || draft.startEndSec) - 1) / tfSec) * tfSec);
    const row = pf.buildArchiveRow({
      id: Date.now(),
      startWallTs: Number(draft.savedAt) - (Number(draft.durSec) || 0) * 1000,
      symbols: draft.symbols,
      tf: draft.baseTf,
      startTs: draft.startTs,
      endTs,
      steps: step,
      maxSteps: Number(draft.forward) || 200,
      endCapital: +(pf.balance + openMargin).toFixed(2),
      cond: '中断',
      endReason: '页面刷新中断',
      topic: draft.topic || 'random',
      era: draft.era || 'all',
      durSec: Number(draft.durSec) || 0,
      marks: Array.isArray(draft.marks) ? draft.marks : [],
      drawings: Array.isArray(draft.drawings) ? draft.drawings : [],
      walk: draft.walk,
    });
    psStore.put(row);
    try {
      if (typeof root.renderTrainerSessions === 'function') root.renderTrainerSessions();
      if (typeof root.renderTrainerStats === 'function') root.renderTrainerStats();
    } catch {}
  }

  // ==================== 全局状态 ====================

  const P = loadPrefs();
  const ST = {
    open: false,
    booted: false,
    pendingDraft: null,
    mode: P.mode === 'free' ? 'free' : 'blind',      // 'blind' | 'free'
    tf: ['4H', '1H', '15m'].includes(P.tf) ? P.tf : '1H',
    symbols: ['BTC', 'ETH', 'SOL'],                  // initialized via normalizeSelectedSymbols on setup
    era: typeof P.era === 'string' ? P.era : 'all',
    topic: typeof P.topic === 'string' ? P.topic : 'random',
    forward: [100, 200, 300].includes(Number(P.forward)) ? Number(P.forward) : 200,
    layout2: P.layout2 === 'row' ? 'row' : 'col',
    layout3: P.layout3 === 'focus' ? 'focus' : 'col',
    maOn: P.maOn !== false,
    volOn: P.volOn !== false,
    macdOn: !!P.macdOn,
    showDailyCtx: P.showDailyCtx !== false,
    syncZoom: P.syncZoom !== false,
    anonSyms: !!P.anonSyms,
    capital0: Math.max(1000, Number(P.capital0) || 100000),
    defaultLev: Math.max(1, Number(P.defaultLev) || 5),
    maPeriods: [20, 60, 120],
    freeDateStr: '2024-03-04T08:00',

    focusSym: 'BTC',
    zoomSym: null,          // null | 'BTC' | 'ETH' | 'SOL'
    isCompact: false,
    isLandscape: false,
    isSinglePane: false,
    mobileLayout: 'single', // 'single' | 'dual' | 'all'，默认纯图单图，支持双图上下分屏与三图同屏
    compareSym: null,       // 双图同屏时的对比品种
    lastVisibleRange: null, // 切换视图前捕获的逻辑时间视野，保证隐藏图切出时严格对齐
    mobSheet: null,         // null | 'setup' | 'more'
    pushedHistory: false,
    drawerOpen: false,
    drawerTab: 'positions', // 'positions' | 'history'
    historyTfFilter: 'ALL',
    historySymFilter: 'ALL',
    historyValFilter: 'ALL',
    historyStructFilter: 'ALL',
    historyFocusFilter: 'ALL',
    historyDiffFilter: 'ALL',
    loading: false,
    loadMsg: '',
    loadError: '',
    abortCtrl: null,
    dailyMem: Object.create(null), // sym -> daily bars[]

    // 当前练习局状态
    drill: null,            // { symbols, baseTf, baseTfSec, tf, tfSec, startEndSec, endCapSec, revealEndSec, t0CloseBySym, endCloseBySym, tfStore, visitedTfs, timeline, aligned, dailyBySym, startIdx, lookback, forward, tail, warmup, era, topic, mode, source }
    cursorIdx: 0,
    cursorEndSec: 0,        // 统一因果模拟时钟（UTC 秒，严格已收盘截止时刻）
    tfSwitchSeq: 0,         // 局中切周期并发防抖令牌
    tfSwitching: false,
    revealed: false,
    archivedId: null,
    archivedRow: null,
    startWallTs: 0,
    durSec: 0,
    timerId: null,
    playTimer: null,
    playSpeed: 1,           // 0.5 | 1 | 2 | 4
    portfolio: null,
    lastFrame: null,
    marks: [],              // [{ sym, time, step, kind: 'signal'|'watch' }]
    drawings: [],           // [{ v: 2, sym, count, json }] (兼容历史 v1 hline/trend)
    walk: Object.create(null), // 盲测局按实际步进视图周期记录的覆盖段: { [tf]: [[fromEndSec, toEndSec], ...] }
    drawTool: null,         // null | 'hline' | 'trend' | 'fib' | 'poly'
    revealBannerHidden: false,
    replayReviewSession: null, // 若是回看历史局，保存原会话数据
    repeatOfSessionId: null,   // 若本局为二刷高价值/错题，记录原局 ID 用于揭示对照
    auditBlindSec: null,       // 逐笔盲视重审时的零未来时钟覆盖（UTC 秒）
    auditVisual: null,         // { focusedPosKey, activeStepKey, visibleEndSec }
    spotPickCb: null,          // 补标踏空漏单/精彩忍手时的图上点选回调

    charts: Object.create(null), // sym -> { chart, candle, vol, maSeries, macd, markersApi, drawWrap, tradePrim, priceLines, bars, hoverBar, host, hud }
    syncingCross: false,
    syncingRange: false,
    qo: {
      open: false,
      min: P.qoMin !== false,
      mobMore: false,
      presetId: null,
      sym: 'BTC',
      side: '多',
      expect: ['短线', '中线', '长线'].includes(P.qoExpect) ? P.qoExpect : '中线',
      barTime: null,
      entry: null,
      stop: null,
      tp: null,
      stopMethod: 'bar',
      stopPicked: true,
      stops: { bar: null, swing: null, atr: null },
      margin: null,
      targetMargin: null,
      leverage: 1,
      riskPct: MS?.loadStopRiskPct ? MS.loadStopRiskPct(10) : 10,
      riskBaseLev: null,
      autoEntry: new Set(),
      selEntry: new Set(),
      manualEntry: new Set(),
      rejectedEntry: new Set(),
      autoMaLevels: {},
      maLevels: {},
      touchedMaLevels: new Set(),
      cryptoTags: new Set(),
      note: '',
      err: '',
      lines: [],
      entryLine: null,
      tpLine: null,
      dragSuppressUntil: 0,
    },
    addPopPosId: null,
  };

  function displaySymLabel(sym) {
    if (ST.mode === 'blind' && !ST.revealed && ST.anonSyms) {
      const idx = ST.symbols.indexOf(sym);
      return idx >= 0 ? `品种 ${String.fromCharCode(65 + idx)}` : '品种';
    }
    return sym;
  }

  function isBlindMasked() {
    return ST.mode === 'blind' && !ST.revealed;
  }

  // ==================== 1D 历史日线获取（优先复用本地 KBIN，秒级响应） ====================

  async function ensureDailyForSymbols(syms, signal) {
    const out = {};
    await Promise.all(syms.map(async sym => {
      if (ST.dailyMem[sym]?.length) { out[sym] = ST.dailyMem[sym]; return; }

      // 1) 优先从主站 KbinStore 读取本地 1D 数据（~15ms，零外部请求）
      try {
        if (typeof root.KbinStore?.loadSymbol === 'function') {
          const data = await root.KbinStore.loadSymbol(sym);
          const raw = data?.levels?.['1D']?.candles;
          if (Array.isArray(raw) && raw.length > 100) {
            const bars = raw.map(r => ({
              time: Number(r[0]), open: Number(r[1]), high: Number(r[2]),
              low: Number(r[3]), close: Number(r[4]), volume: Number(r[5]) || 0,
            })).filter(b => Number.isFinite(b.time) && b.close > 0);
            if (bars.length > 100) {
              ST.dailyMem[sym] = bars;
              out[sym] = bars;
              return;
            }
          }
        }
      } catch {}

      // 2) 检查 IndexedDB 缓存
      const cached = await idbGet('daily', sym);
      if (cached && Array.isArray(cached.bars) && cached.bars.length > 100 && Date.now() - (cached.ts || 0) < DAILY_TTL_MS) {
        ST.dailyMem[sym] = cached.bars;
        out[sym] = cached.bars;
        return;
      }

      // 3) 线上拉取 Binance/OKX 1D
      try {
        const bars = await C().fetchDailySeries(sym, { signal });
        if (bars.length) {
          ST.dailyMem[sym] = bars;
          out[sym] = bars;
          idbPut('daily', { sym, bars, ts: Date.now() }).catch(() => {});
          return;
        }
      } catch (e) {
        if (e?.name === 'AbortError') throw e;
      }
      out[sym] = [];
    }));
    return out;
  }

  async function fetchChunkCached(sym, tf, startSec, endExclSec, signal) {
    const tfSec = C().TF_SEC[tf];
    const s0 = Math.floor(startSec / tfSec) * tfSec;
    const e0 = Math.floor(endExclSec / tfSec) * tfSec;
    const key = `${sym}|${tf}|${s0}|${e0}`;
    const hit = await idbGet('chunks', key);
    if (hit && Array.isArray(hit.bars) && hit.bars.length >= 200) {
      return { sym, tf, bars: hit.bars, source: hit.source || 'cache' };
    }
    const res = await C().fetchSymbolRange(sym, tf, s0, e0, { signal, maxPages: 2 });
    if (res.bars.length >= 200) {
      cacheChunkPut(key, res.bars, res.source).catch(() => {});
    }
    return res;
  }

  // ==================== 出题与载入管线 ====================

  async function startNewDrill(opts = {}) {
    stopPlay();
    stopTimer();
    if (ST.abortCtrl) { try { ST.abortCtrl.abort(); } catch {} ST.abortCtrl = null; }

    const syms = C().normalizeSelectedSymbols(opts.symbols || ST.symbols);
    ST.symbols = syms;
    if (!syms.includes(ST.focusSym)) ST.focusSym = syms[0];
    if (ST.zoomSym && !syms.includes(ST.zoomSym)) ST.zoomSym = null;
    if (opts.tf && C().TF_LIST.includes(opts.tf)) ST.tf = opts.tf;
    if (opts.mode) ST.mode = opts.mode;
    if (opts.era) ST.era = opts.era;
    const isTodayDrill = opts.topic === 'today';
    if (opts.topic && !isTodayDrill && C().TOPICS.some(t => t.id === opts.topic)) ST.topic = opts.topic;
    if (opts.freeDateStr) {
      ST.freeDateStr = String(opts.freeDateStr).includes('T') ? String(opts.freeDateStr) : `${opts.freeDateStr}T08:00`;
    }
    ST.freeCovPassId = root.CoverageCore?.makePassId?.('cp') || `cp-${Date.now()}`;
    savePrefs();

    const tf = ST.tf;
    const tfSec = C().TF_SEC[tf];
    const warmup = C().DEFAULT_WARMUP;
    const lookback = C().DEFAULT_LOOKBACK;
    const forward = Number(opts.forward) || ST.forward || C().DEFAULT_FORWARD;
    const tail = C().DEFAULT_TAIL;

    ST.loading = true;
    ST.loadError = '';
    ST.loadMsg = `正在为 ${syms.join(' / ')} 生成 ${tf} ${ST.mode === 'blind' ? '盲测练习题' : '自由复盘'}…`;
    qoClose();
    if (root.ReviewAuditUI?.isActiveFor?.('crypto')) root.ReviewAuditUI.closeAuditDock();
    ST.auditBlindSec = null;
    ST.auditVisual = null;
    ST.spotPickCb = null;
    ST.addPopPosId = null;
    cancelActiveDrawingState();
    ST.revealBannerHidden = false;
    ST.replayReviewSession = opts.reviewSession || null;
    ST.repeatOfSessionId = opts.repeatOfSessionId ?? null;
    renderHeader();
    renderOverlay();

    const ctrl = new AbortController();
    ST.abortCtrl = ctrl;

    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const dailyBySym = await ensureDailyForSymbols(syms, ctrl.signal);
      if (ctrl.signal.aborted) return;

      let targetStartSec = null;
      let anchorCandidates = [];

      if (Number.isFinite(opts.targetStartSec)) {
        targetStartSec = Math.floor(opts.targetStartSec / tfSec) * tfSec;
        anchorCandidates = [targetStartSec];
      } else if (ST.mode === 'free') {
        const parsedMs = Date.parse(ST.freeDateStr);
        const rawSec = Number.isFinite(parsedMs) ? Math.floor(parsedMs / 1000) : (nowSec - 30 * C().DAY_SEC);
        const minOk = C().effectiveInceptionSec(syms) + (warmup + lookback) * tfSec;
        const maxOk = Math.floor(nowSec / tfSec) * tfSec - (forward + 2) * tfSec;
        targetStartSec = Math.max(minOk, Math.min(maxOk, Math.floor(rawSec / tfSec) * tfSec));
        anchorCandidates = [targetStartSec];
      } else {
        const bounds = C().computeEraBounds(ST.era, syms, tf, nowSec, { warmup, lookback, forward, tail });
        if (!bounds.ok && bounds.fallbackEra) {
          ST.era = bounds.fallbackEra;
          root.showToast?.(`ℹ ${bounds.reason}`, 'info', 3000);
        } else if (!bounds.ok) {
          throw new Error(bounds.reason || '当前配置无法生成练习题');
        }
        anchorCandidates = C().pickDailyAnchors(dailyBySym, syms, ST.topic, bounds);
      }

      let builtDrill = null;
      let lastErr = '';
      const maxTries = Math.min(3, Math.max(1, anchorCandidates.length));

      for (let attempt = 0; attempt < maxTries; attempt++) {
        const anchor = anchorCandidates[attempt];
        // 单次 limit=1000 覆盖 140 预热 + 200 背景 + 200 前瞻 + 60 赛后 + ~400 精选滑窗
        const chunkBars = Math.max(960, warmup + lookback + forward + tail + 160);
        let chunkStart;
        let chunkEnd;
        if (targetStartSec != null) {
          chunkStart = targetStartSec - (warmup + lookback + 12) * tfSec;
          chunkEnd = targetStartSec + (forward + tail + 24) * tfSec;
        } else {
          const half = Math.floor(chunkBars / 2);
          chunkStart = anchor - half * tfSec;
          chunkEnd = chunkStart + chunkBars * tfSec;
        }

        const latestClosed = Math.floor(nowSec / tfSec) * tfSec;
        if (chunkEnd > latestClosed) {
          chunkEnd = latestClosed;
          chunkStart = chunkEnd - chunkBars * tfSec;
        }
        const effInc = C().effectiveInceptionSec(syms);
        if (chunkStart < effInc) {
          chunkStart = effInc;
          chunkEnd = Math.min(latestClosed, chunkStart + chunkBars * tfSec);
        }

        ST.loadMsg = `正在并发拉取 ${syms.join(' / ')} 的 ${tf} 历史 K 线${attempt > 0 ? `（换段重试 ${attempt + 1}/${maxTries}）` : ''}…`;
        renderOverlay();

        const results = await Promise.all(syms.map(s => fetchChunkCached(s, tf, chunkStart, chunkEnd, ctrl.signal)));
        if (ctrl.signal.aborted) return;

        const seriesBySym = {};
        const sources = new Set();
        for (const r of results) {
          seriesBySym[r.sym] = r.bars;
          if (r.source) sources.add(r.source);
        }

        const alignedData = C().alignMultiSymbolSeries(seriesBySym, syms, tfSec);
        const pick = C().pickDrillStartIndex(alignedData, {
          tfSec, warmup, lookback, forward, tail,
          topic: ST.mode === 'free' ? 'random' : ST.topic,
          targetStartSec,
        });

        if (pick.ok) {
          const effTail = Math.min(tail, Math.max(0, pick.tailAvail));
          const tl = alignedData.timeline;
          const startEndSec = tl[pick.startIdx] + tfSec;
          const maxBlindIdx = Math.min(tl.length - 1, pick.startIdx + forward);
          const maxRevealIdx = Math.min(tl.length - 1, pick.startIdx + forward + effTail);
          const endCapSec = tl[maxBlindIdx] + tfSec;
          const revealEndSec = tl[maxRevealIdx] + tfSec;
          const t0CloseBySym = Object.create(null);
          const barsBySym = Object.create(null);
          const loadedStartBySym = Object.create(null);
          const loadedEndBySym = Object.create(null);
          for (const s of syms) {
            t0CloseBySym[s] = alignedData.aligned[s][pick.startIdx].close;
            const bArr = alignedData.aligned[s].slice();
            barsBySym[s] = bArr;
            loadedStartBySym[s] = bArr.length ? bArr[0].time : chunkStart;
            loadedEndBySym[s] = bArr.length ? (bArr[bArr.length - 1].time + tfSec) : chunkEnd;
          }
          const tfStore = Object.create(null);
          tfStore[tf] = {
            tf,
            tfSec,
            barsBySym,
            loadedStartBySym,
            loadedEndBySym,
          };
          builtDrill = {
            symbols: syms,
            baseTf: tf,
            baseTfSec: tfSec,
            tf,
            tfSec,
            startEndSec,
            endCapSec,
            revealEndSec,
            t0CloseBySym,
            endCloseBySym: null,
            tfStore,
            visitedTfs: new Set([tf]),
            timeline: tl,
            aligned: alignedData.aligned,
            dailyBySym,
            startIdx: pick.startIdx,
            lookback,
            forward,
            tail: effTail,
            warmup,
            era: ST.era,
            topic: isTodayDrill ? 'today' : ST.topic,
            mode: ST.mode,
            source: [...sources].join('/'),
            gaps: pick.gaps,
          };
          break;
        }
        lastErr = pick.reason || '对齐 K 线数量不足';
      }

      if (!builtDrill) {
        throw new Error(lastErr || '未能拉取到足够完整的 K 线，请检查网络或切换时段重试');
      }

      ST.tfSwitchSeq++;
      ST.tfSwitching = false;
      ST.pendingDraft = null;
      ST.drill = builtDrill;
      ST.lastVisibleRange = null;
      const draft = opts.resumeDraft || null;
      const reviewSteps = Number(opts.reviewSession?.steps);
      ST.cursorIdx = opts.startRevealed && Number.isFinite(reviewSteps)
        ? Math.min(builtDrill.timeline.length - 1, builtDrill.startIdx + Math.max(0, reviewSteps))
        : builtDrill.startIdx;
      ST.cursorEndSec = builtDrill.timeline[ST.cursorIdx] + builtDrill.baseTfSec;
      ST.revealed = !!opts.startRevealed;
      if (ST.revealed) {
        const endMap = Object.create(null);
        for (const s of syms) endMap[s] = builtDrill.aligned[s][ST.cursorIdx].close;
        builtDrill.endCloseBySym = endMap;
      }
      ST.archivedId = opts.reviewSession?.id || null;
      ST.archivedRow = opts.reviewSession || null;
      ST.durSec = draft ? Math.max(0, Number(draft.durSec) || 0) : (Number(opts.reviewSession?.durSec) || 0);
      ST.startWallTs = Date.now() - ST.durSec * 1000;
      ST.marks = draft && Array.isArray(draft.marks) ? draft.marks.slice()
        : (Array.isArray(opts.reviewSession?.marks) ? opts.reviewSession.marks.slice() : []);
      ST.drawings = draft && Array.isArray(draft.drawings) ? draft.drawings.slice()
        : (Array.isArray(opts.reviewSession?.drawings) ? opts.reviewSession.drawings.slice() : []);
      ST.walk = (draft && C().cloneWalk(draft.walk)) || Object.create(null);
      ST.portfolio = C().createPortfolio({ capital0: Number(draft?.capital0 || opts.reviewSession?.capital0) || ST.capital0 });

      if (draft && draft.portfolio && ST.portfolio.restoreState(draft.portfolio)) {
        const minEnd = builtDrill.startEndSec;
        const maxEnd = Math.max(minEnd, builtDrill.endCapSec - builtDrill.baseTfSec);
        const restoredEnd = Number(draft.cursorEndSec);
        if (Number.isFinite(restoredEnd)) {
          ST.cursorEndSec = Math.min(maxEnd, Math.max(minEnd, restoredEnd));
        }
        syncBaseCursorIdx();
      } else {
        const initPrices = {};
        for (const s of syms) initPrices[s] = builtDrill.aligned[s][builtDrill.startIdx].close;
        ST.portfolio.recordCurve(0, initPrices);
      }

      ST.loading = false;
      ST.loadError = '';
      if (!ST.revealed && ST.mode === 'blind') startTimer();

      renderHeader();
      renderStageLayout();
      mountCharts();
      renderFrame({ fitMode: ST.revealed ? 'reveal' : (draft ? 'follow' : 'start') });
      renderRevealBanner(opts.reviewSession ? '历史回看' : '');
      renderOverlay();
      if (draft) {
        const stepNow = getBaseStep(builtDrill, ST.cursorEndSec);
        root.showToast?.(`↩ 已恢复上次中断加密盲测：T+${stepNow}/${builtDrill.forward}${ST.portfolio.positions.length ? ` · ${ST.portfolio.positions.length} 笔在仓` : ''}`, 'ok', 3200);
        if (draft.viewTf && draft.viewTf !== builtDrill.baseTf && C().TF_SEC[draft.viewTf] && typeof switchDrillTimeframe === 'function') {
          switchDrillTimeframe(draft.viewTf);
        }
      } else if (opts.reviewSession) {
        root.showToast?.(`📼 已载入历史回看：${opts.reviewSession.sym} · ${opts.reviewSession.tf}`, 'info', 2400);
        if (opts.openAudit && root.ReviewAuditUI?.openAuditDock) {
          requestAnimationFrame(() => root.ReviewAuditUI.openAuditDock('crypto', {
            posKey: opts.auditPosKey || null,
            openSpots: !!opts.openSpots,
            spotId: opts.spotId || null,
          }));
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      ST.loading = false;
      ST.loadError = err?.message || '行情加载失败';
      renderHeader();
      renderOverlay();
    } finally {
      if (ST.abortCtrl === ctrl) ST.abortCtrl = null;
    }
  }

  // ==================== 局中多周期按需缓存与无感切换 ====================

  function getBaseStep(drill = ST.drill, clockEndSec = ST.cursorEndSec) {
    if (!drill) return 0;
    const baseSec = drill.baseTfSec || drill.tfSec || C().H1_SEC;
    return Math.max(0, Math.round(((Number(clockEndSec) || drill.startEndSec) - drill.startEndSec) / baseSec));
  }

  function syncBaseCursorIdx() {
    if (!ST.drill?.symbols?.length) return;
    const d = ST.drill;
    const refBars = d.aligned?.[d.symbols[0]] || [];
    const idx = C().mapTimestampToBarIdx(ST.cursorEndSec - 1, refBars, d.baseTfSec);
    if (idx >= 0) ST.cursorIdx = idx;
  }

  function getTfBucket(drill, tf) {
    if (!drill.tfStore) drill.tfStore = Object.create(null);
    if (!drill.tfStore[tf]) {
      drill.tfStore[tf] = {
        tf,
        tfSec: C().TF_SEC[tf] || C().H1_SEC,
        barsBySym: Object.create(null),
        loadedStartBySym: Object.create(null),
        loadedEndBySym: Object.create(null),
      };
    }
    return drill.tfStore[tf];
  }

  function recordBucketBars(bucket, sym, bars, fetchStart, fetchEnd) {
    const tfSec = bucket.tfSec;
    const prev = bucket.barsBySym[sym] || [];
    const merged = C().mergeBars(prev, bars || []);
    bucket.barsBySym[sym] = merged;
    const minT = merged.length ? Math.min(fetchStart, merged[0].time) : fetchStart;
    const maxEnd = merged.length ? Math.max(fetchEnd, merged[merged.length - 1].time + tfSec) : fetchEnd;
    bucket.loadedStartBySym[sym] = Number.isFinite(bucket.loadedStartBySym[sym])
      ? Math.min(bucket.loadedStartBySym[sym], minT)
      : minT;
    bucket.loadedEndBySym[sym] = Number.isFinite(bucket.loadedEndBySym[sym])
      ? Math.max(bucket.loadedEndBySym[sym], maxEnd)
      : maxEnd;
  }

  function computeTfCoverageNeed(drill, targetTf, centerEndSec, sym, opts = {}) {
    const tfSec = C().TF_SEC[targetTf] || C().H1_SEC;
    const warmup = drill.warmup || C().DEFAULT_WARMUP;
    const lookback = drill.lookback || C().DEFAULT_LOOKBACK;
    const nowSec = Math.floor(Date.now() / 1000);
    const latestClosed = Math.floor(nowSec / tfSec) * tfSec;
    const symInc = C().effectiveInceptionSec([sym]);
    const maxCap = ST.mode === 'free'
      ? latestClosed
      : Math.min(latestClosed, drill.revealEndSec || drill.endCapSec || latestClosed);
    const targetRightEnd = opts.revealed
      ? Math.min(maxCap, Math.max(centerEndSec, drill.revealEndSec || centerEndSec))
      : Math.min(maxCap, centerEndSec + 12 * tfSec);
    const reqLeft = Math.max(symInc, centerEndSec - (warmup + lookback) * tfSec);
    const reqRight = Math.max(centerEndSec, targetRightEnd);
    return { tfSec, warmup, lookback, symInc, maxCap, latestClosed, reqLeft, reqRight };
  }

  function isTfSymCovered(drill, targetTf, centerEndSec, sym, opts = {}) {
    const bucket = drill?.tfStore?.[targetTf];
    if (!bucket || !Array.isArray(bucket.barsBySym?.[sym]) || !bucket.barsBySym[sym].length) return false;
    const { tfSec, symInc, maxCap, reqLeft, reqRight } = computeTfCoverageNeed(drill, targetTf, centerEndSec, sym, opts);
    const lStart = bucket.loadedStartBySym?.[sym];
    const lEnd = bucket.loadedEndBySym?.[sym];
    if (!Number.isFinite(lStart) || !Number.isFinite(lEnd)) return false;
    const leftOk = lStart <= reqLeft + 4 * tfSec || lStart <= symInc + 4 * tfSec;
    const rightOk = lEnd >= reqRight - 2 * tfSec || lEnd >= maxCap - 2 * tfSec;
    return leftOk && rightOk;
  }

  function isTfFullyCovered(drill, targetTf, centerEndSec, opts = {}) {
    if (!drill?.symbols?.length) return false;
    return drill.symbols.every(s => isTfSymCovered(drill, targetTf, centerEndSec, s, opts));
  }

  const _prefetchingTfs = new Set();

  /**
   * 按需补齐目标周期围绕 centerEndSec 的滑窗数据：
   * - 已覆盖直接返回（0 网络请求）；
   * - 未覆盖时按单次 <= 950 根窗口向 Binance/IDB 拉取（避免 4H→15m 一次性拉 3200+ 根卡顿）。
   */
  async function ensureTfCoverage(drill, targetTf, centerEndSec, opts = {}) {
    const tfSec = C().TF_SEC[targetTf] || C().H1_SEC;
    const bucket = getTfBucket(drill, targetTf);
    const missingSyms = drill.symbols.filter(s => !isTfSymCovered(drill, targetTf, centerEndSec, s, opts));
    if (!missingSyms.length) return { fetchedAny: false, ok: true };

    const tasks = missingSyms.map(async sym => {
      const { warmup, lookback, symInc, maxCap, reqLeft, reqRight } = computeTfCoverageNeed(drill, targetTf, centerEndSec, sym, opts);
      const prevStart = bucket.loadedStartBySym?.[sym];
      const prevEnd = bucket.loadedEndBySym?.[sym];
      const hasPrev = Array.isArray(bucket.barsBySym?.[sym]) && bucket.barsBySym[sym].length > 0 && Number.isFinite(prevStart) && Number.isFinite(prevEnd);

      let fetchStart;
      let fetchEnd;
      // 1) 已有左半段覆盖、只需向后续载
      if (hasPrev && (prevStart <= reqLeft + 4 * tfSec || prevStart <= symInc + 4 * tfSec) && prevEnd < reqRight) {
        fetchStart = Math.max(symInc, prevEnd - 12 * tfSec);
        fetchEnd = Math.min(maxCap, Math.max(reqRight + 60 * tfSec, fetchStart + 820 * tfSec));
      } else {
        // 2) 首次切入或远距离跳转：若整局跨度 <= 940 根直接一次拉全，否则围绕 centerEndSec 取 ~900 根滑窗
        const fullLeft = Math.max(symInc, drill.startEndSec - (warmup + lookback + 12) * tfSec);
        const fullSpanBars = Math.ceil((maxCap - fullLeft) / tfSec);
        if (fullSpanBars <= 940 && centerEndSec >= fullLeft && centerEndSec <= maxCap) {
          fetchStart = fullLeft;
          fetchEnd = maxCap;
        } else {
          fetchStart = Math.max(symInc, centerEndSec - (warmup + lookback + 16) * tfSec);
          const wantRight = opts.revealed
            ? Math.min(maxCap, Math.max(centerEndSec + 180 * tfSec, drill.revealEndSec || centerEndSec))
            : Math.min(maxCap, centerEndSec + 520 * tfSec);
          fetchEnd = Math.min(maxCap, Math.max(reqRight + 16 * tfSec, Math.min(wantRight, fetchStart + 920 * tfSec)));
          // 若揭示后尾部超过 920 根，优先确保包含 centerEndSec 附近并往右延伸
          if (fetchEnd < reqRight) {
            fetchEnd = Math.min(maxCap, reqRight + 16 * tfSec);
            fetchStart = Math.max(symInc, fetchEnd - 920 * tfSec);
          }
        }
      }
      if (fetchEnd <= fetchStart) fetchEnd = Math.min(maxCap, fetchStart + 400 * tfSec);
      const res = await fetchChunkCached(sym, targetTf, fetchStart, fetchEnd, opts.signal);
      if (ST.drill !== drill) return;
      recordBucketBars(bucket, sym, res?.bars || [], fetchStart, fetchEnd);
    });

    await Promise.all(tasks);
    return { fetchedAny: true, ok: true };
  }

  function prefetchTfAhead(drill, tf, clockEndSec) {
    if (!drill || !C().TF_SEC[tf]) return;
    const tfSec = C().TF_SEC[tf];
    const bucket = drill.tfStore?.[tf];
    if (!bucket) return;
    const maxCap = ST.mode === 'free'
      ? Math.floor(Date.now() / 1000 / tfSec) * tfSec
      : (drill.revealEndSec || drill.endCapSec || clockEndSec);
    if (clockEndSec >= maxCap - 2 * tfSec) return;
    const nearEdge = drill.symbols.some(s => {
      const lEnd = bucket.loadedEndBySym?.[s];
      return Number.isFinite(lEnd) && lEnd < maxCap - 2 * tfSec && (lEnd - clockEndSec) <= 28 * tfSec;
    });
    if (!nearEdge) return;
    const key = `${drill.startEndSec}|${tf}`;
    if (_prefetchingTfs.has(key)) return;
    _prefetchingTfs.add(key);
    ensureTfCoverage(drill, tf, Math.min(maxCap, clockEndSec + 60 * tfSec), { revealed: ST.revealed })
      .catch(() => {})
      .finally(() => { _prefetchingTfs.delete(key); });
  }

  function setTfBtnLoading(targetTf) {
    const rootEl = document.getElementById('cryptoDrillModal');
    if (!rootEl) return;
    rootEl.querySelectorAll('[data-cd-tf]').forEach(b => {
      b.classList.toggle('is-loading', !!targetTf && b.dataset.cdTf === targetTf);
    });
    const mobTf = document.getElementById('cdMobTfBtn');
    if (mobTf) {
      mobTf.classList.toggle('is-loading', !!targetTf);
      if (targetTf) {
        const lbl = mobTf.querySelector('.cd-mob-tf-lbl');
        if (lbl) lbl.textContent = targetTf;
      }
    }
  }

  // 局中无感切周期：保留当前模拟时钟、持仓、浮盈亏、画线与标记，绝不重新出题
  async function switchDrillTimeframe(targetTf) {
    if (!C().TF_LIST.includes(targetTf)) return;
    if (ST.tf === targetTf && !ST.tfSwitching) {
      if (ST.isCompact && ST.mobSheet === 'setup') closeMobSheets();
      return;
    }

    // 尚未出题时仅更新偏好
    if (!ST.drill) {
      ST.tf = targetTf;
      savePrefs();
      renderHeader();
      return;
    }

    stopPlay();
    const drillRef = ST.drill;
    const prevTf = ST.tf;
    const seq = ++ST.tfSwitchSeq;
    const effClock = ST.auditBlindSec != null ? ST.auditBlindSec : ST.cursorEndSec;
    const effRevealed = ST.auditBlindSec != null ? false : ST.revealed;
    const alreadyCovered = isTfFullyCovered(drillRef, targetTf, effClock, { revealed: effRevealed });

    if (!alreadyCovered) {
      ST.tfSwitching = true;
      setTfBtnLoading(targetTf);
    }

    try {
      if (!alreadyCovered) {
        await ensureTfCoverage(drillRef, targetTf, effClock, { revealed: effRevealed });
      }
      if (ST.drill !== drillRef || ST.tfSwitchSeq !== seq) return;

      ST.tf = targetTf;
      if (!alreadyCovered) {
        ST.tfSwitching = false;
        setTfBtnLoading(null);
      }
      if (drillRef.visitedTfs?.add) drillRef.visitedTfs.add(targetTf);
      for (const s of Object.keys(ST.charts)) {
        if (ST.charts[s]) ST.charts[s].hoverBar = null;
      }
      updateTimeAxisMode();
      renderHeader({ skipMob: true, skipCov: alreadyCovered });
      renderFrame({ fitMode: ST.auditBlindSec != null ? 'audit-blind' : (ST.revealed ? 'reveal' : 'start') });
      if (ST.qo.open) qoSyncBar(true);
      if (ST.revealed) renderRevealBanner();
      if (ST.isCompact && ST.mobSheet === 'setup') closeMobSheets();
      requestAnimationFrame(() => savePrefs());
    } catch (err) {
      if (ST.drill !== drillRef || ST.tfSwitchSeq !== seq) return;
      ST.tf = prevTf;
      ST.tfSwitching = false;
      setTfBtnLoading(null);
      renderHeader();
      root.showToast?.(`⚠ 切换 ${targetTf} 失败：${err?.message || err}`, 'warn', 2600);
    }
  }

  function getClockBarBySym(drill, clockEndSec) {
    const out = {};
    const viewTf = C().TF_SEC[ST.tf] ? ST.tf : drill.baseTf;
    for (const s of drill.symbols) {
      const fromFrame = !ST.revealed ? ST.lastFrame?.perSym?.[s]?.curBar : null;
      if (fromFrame && Number.isFinite(fromFrame.close)) {
        out[s] = fromFrame;
      } else {
        const seq = C().synthesizeCausalTfSeries(drill.tfStore, s, viewTf, clockEndSec);
        if (seq.length) {
          out[s] = seq[seq.length - 1];
        } else {
          const baseSeq = C().synthesizeCausalTfSeries(drill.tfStore, s, drill.baseTf, clockEndSec);
          if (baseSeq.length) out[s] = baseSeq[baseSeq.length - 1];
        }
      }
    }
    return out;
  }

  async function extendFreeReplay() {
    if (!ST.drill || ST.mode !== 'free' || ST.loading) return;
    const d = ST.drill;
    const viewTf = ST.tf || d.baseTf;
    const viewTfSec = C().TF_SEC[viewTf] || d.baseTfSec;
    const addBars = 200;
    const bucket = getTfBucket(d, viewTf);
    let curMaxEnd = d.endCapSec;
    for (const s of d.symbols) {
      const lEnd = bucket.loadedEndBySym?.[s];
      if (Number.isFinite(lEnd) && lEnd > curMaxEnd) curMaxEnd = lEnd;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const latestClosed = Math.floor(nowSec / viewTfSec) * viewTfSec;
    if (curMaxEnd + viewTfSec >= latestClosed) {
      root.showToast?.('已到达最新已收盘 K 线', 'info', 2000);
      return;
    }
    const fetchStart = Math.max(C().effectiveInceptionSec(d.symbols), curMaxEnd - 12 * viewTfSec);
    const fetchEnd = Math.min(latestClosed, curMaxEnd + (addBars + 30) * viewTfSec);

    ST.loading = true;
    ST.loadMsg = `正在向后续载 ${d.symbols.join('/')} 后续 200 根 ${viewTf} K 线…`;
    renderOverlay();
    try {
      const results = await Promise.all(d.symbols.map(s => fetchChunkCached(s, viewTf, fetchStart, fetchEnd)));
      let newMaxEnd = d.endCapSec;
      for (const r of results) {
        recordBucketBars(bucket, r.sym, r.bars, fetchStart, fetchEnd);
        const arr = bucket.barsBySym[r.sym] || [];
        if (arr.length) {
          const lastEnd = arr[arr.length - 1].time + viewTfSec;
          if (lastEnd > newMaxEnd) newMaxEnd = lastEnd;
        }
      }
      const addedBars = Math.max(0, Math.round((newMaxEnd - d.endCapSec) / viewTfSec));
      if (addedBars <= 0) {
        root.showToast?.('暂无更多后续 K 线可加载', 'info', 2000);
      } else {
        d.endCapSec = newMaxEnd;
        d.revealEndSec = Math.max(d.revealEndSec || 0, newMaxEnd);
        if (viewTf === d.baseTf) {
          const alignedData = C().alignMultiSymbolSeries(bucket.barsBySym, d.symbols, d.baseTfSec);
          d.timeline = alignedData.timeline;
          d.aligned = alignedData.aligned;
          d.forward = Math.max(d.forward, Math.round((d.endCapSec - d.startEndSec) / d.baseTfSec));
        }
        root.showToast?.(`✓ 已续载 +${addedBars} 根 ${viewTf} K 线`, 'ok', 2000);
      }
    } catch (e) {
      root.showToast?.(`⚠ 续载失败：${e?.message || e}`, 'warn', 2600);
    } finally {
      ST.loading = false;
      renderOverlay();
      renderFrame({ fitMode: 'none' });
    }
  }

  // ==================== 计时器与自动播放 ====================

  function startTimer() {
    stopTimer();
    ST.timerId = setInterval(() => {
      if (!ST.open || !ST.drill || ST.revealed || ST.mode !== 'blind') return;
      ST.durSec = Math.floor((Date.now() - ST.startWallTs) / 1000);
      const el = document.getElementById('cdTimer');
      if (el) el.textContent = fmtDur(ST.durSec);
    }, 1000);
  }
  function stopTimer() {
    if (ST.timerId) { clearInterval(ST.timerId); ST.timerId = null; }
  }

  function stopPlay() {
    if (ST.playTimer) { clearInterval(ST.playTimer); ST.playTimer = null; }
    const btn = document.getElementById('cdPlayBtn');
    if (btn) { btn.textContent = '自动'; btn.classList.remove('is-active'); }
    renderMobChrome();
  }

  function togglePlay() {
    if (!ST.drill || (ST.mode === 'blind' && ST.revealed)) return;
    if (ST.playTimer) { stopPlay(); return; }
    const ms = Math.max(120, Math.round(650 / ST.playSpeed));
    ST.playTimer = setInterval(() => {
      const ok = stepForward(1, { fromAuto: true });
      if (!ok) stopPlay();
    }, ms);
    const btn = document.getElementById('cdPlayBtn');
    if (btn) { btn.textContent = '暂停'; btn.classList.add('is-active'); }
    renderMobChrome();
  }

  function cycleSpeed() {
    const speeds = [0.5, 1, 2, 4];
    const idx = speeds.indexOf(ST.playSpeed);
    ST.playSpeed = speeds[(idx + 1) % speeds.length];
    const btn = document.getElementById('cdSpeedBtn');
    if (btn) btn.textContent = `${ST.playSpeed}x`;
    if (ST.playTimer) { stopPlay(); togglePlay(); }
    renderMobChrome();
  }

  // ==================== 同步逐根步进 & 揭示结算 ====================

  let _steppingLoad = false;

  function stepForward(count = 1, opts = {}) {
    if (!ST.drill || ST.loading || ST.tfSwitching || _steppingLoad) return false;
    if (ST.mode === 'blind' && ST.revealed) return false;
    const d = ST.drill;
    const viewTf = C().TF_SEC[ST.tf] ? ST.tf : d.baseTf;
    const viewTfSec = C().TF_SEC[viewTf];

    if (ST.cursorEndSec >= d.endCapSec) {
      if (ST.mode === 'blind' && !ST.revealed) revealDrill(true);
      else root.showToast?.('已走完当前窗口，可点「+200根」继续向后复盘', 'info', 2200);
      return false;
    }

    // 预检完整 +count 步的目标时刻是否已在当前周期缓存内；若滑窗已达右边界则异步续载后自动继续
    const firstNextEnd = C().computeNextStepClock(ST.cursorEndSec, viewTfSec, d.endCapSec);
    let targetEnd = firstNextEnd;
    for (let k = 1; k < count && targetEnd < d.endCapSec; k++) {
      const nxt = C().computeNextStepClock(targetEnd, viewTfSec, d.endCapSec);
      if (nxt <= targetEnd) break;
      targetEnd = nxt;
    }
    const needFinerTf = (ST.cursorEndSec % viewTfSec !== 0 || (firstNextEnd - ST.cursorEndSec) < viewTfSec)
      ? (ST.cursorEndSec % C().H1_SEC !== 0 ? '15m' : '1H')
      : null;
    const missingView = !isTfFullyCovered(d, viewTf, targetEnd, { revealed: false });
    const missingFiner = needFinerTf && !isTfFullyCovered(d, needFinerTf, firstNextEnd, { revealed: false });
    if (missingView || missingFiner) {
      stopPlay();
      _steppingLoad = true;
      const drillRef = d;
      root.showToast?.(`正在续载 ${missingFiner ? needFinerTf : viewTf} 后续 K 线…`, 'info', 1600);
      const jobs = [];
      if (missingView) jobs.push(ensureTfCoverage(d, viewTf, targetEnd, { revealed: false }));
      if (missingFiner) jobs.push(ensureTfCoverage(d, needFinerTf, firstNextEnd, { revealed: false }));
      Promise.all(jobs).then(() => {
        _steppingLoad = false;
        if (ST.drill === drillRef) stepForward(count, { ...opts, fromAuto: false });
      }).catch(err => {
        _steppingLoad = false;
        root.showToast?.(`⚠ 续载失败：${err?.message || err}`, 'warn', 2400);
      });
      return false;
    }

    let moved = 0;
    let stopLoop = false;
    const allEvents = [];

    for (let k = 0; k < count && ST.cursorEndSec < d.endCapSec; k++) {
      const prevEndSec = ST.cursorEndSec;
      const nextEndSec = C().computeNextStepClock(prevEndSec, viewTfSec, d.endCapSec);
      if (nextEndSec <= prevEndSec) break;
      if (!isTfFullyCovered(d, viewTf, nextEndSec, { revealed: false })) break;

      const slices = C().collectStepSliceBars(d.tfStore, d.symbols, prevEndSec, nextEndSec, viewTf);
      if (!slices.length) {
        ST.cursorEndSec = nextEndSec;
        moved++;
        continue;
      }

      for (const sl of slices) {
        const slStepSec = C().TF_SEC[sl.stepTf] || viewTfSec;
        const slPrevEnd = ST.cursorEndSec;
        ST.cursorEndSec = sl.barEndSec;

        if (ST.mode === 'free' && !ST.replayReviewSession && root.ReplayCoverage?.onReplayStep) {
          const pTs = slPrevEnd - slStepSec;
          const nTs = sl.barEndSec - slStepSec;
          const passId = ST.freeCovPassId || (ST.freeCovPassId = root.CoverageCore?.makePassId?.('cp') || `cp-${Date.now()}`);
          for (const s of ST.symbols) {
            root.ReplayCoverage.onReplayStep(s, sl.stepTf, pTs, nTs, 'crypto', passId);
          }
        } else if (ST.mode === 'blind' && !ST.replayReviewSession) {
          ST.walk = C().appendWalkSeg(ST.walk, viewTf, slPrevEnd, sl.barEndSec);
        }

        const curveStep = +((ST.cursorEndSec - d.startEndSec) / d.baseTfSec).toFixed(4);
        const res = ST.portfolio.onBarAdvance(sl.barBySym, curveStep, { clockEndSec: ST.cursorEndSec });
        if (res.events.length) {
          allEvents.push(...res.events);
          stopLoop = true;
        }
        if (res.liquidated) {
          syncBaseCursorIdx();
          stopPlay();
          renderFrame({ fitMode: 'follow' });
          if (ST.mode === 'blind') revealDrill(true, '账户爆仓');
          else root.showToast?.('💥 账户净值归零触发爆仓！', 'err', 3500);
          return false;
        }
        if (stopLoop) break;
      }
      moved++;
      if (stopLoop) break;
    }

    syncBaseCursorIdx();
    prefetchTfAhead(d, viewTf, ST.cursorEndSec);
    renderFrame({ fitMode: 'follow' });
    if (ST.qo.open) qoSyncBar();
    if (ST.mode === 'free' && moved > 0) renderHeader();

    if (allEvents.length) {
      stopPlay();
      const summary = allEvents.map(ev => {
        const lbl = { stop: '止损', be: '保本止损', tp: '止盈', liq_pos: '单仓强平', liq_acct: '爆仓' }[ev.kind] || '平仓';
        return `${displaySymLabel(ev.sym)} ${lbl} ${fmtU(ev.trade.pnl_u)}`;
      }).join(' · ');
      const anyPos = allEvents.some(ev => ev.trade.pnl_u >= 0);
      root.showToast?.(`⚡ ${summary}`, anyPos ? 'ok' : 'warn', 3200);
    }

    if (ST.cursorEndSec >= d.endCapSec && ST.mode === 'blind' && !ST.revealed) {
      stopPlay();
      revealDrill(true);
      return false;
    }
    return moved > 0 && !stopLoop;
  }

  function revealDrill(auto = false, customReason = '') {
    if (!ST.drill || ST.revealed) return;
    stopPlay();
    stopTimer();
    qoClose();
    ST.addPopPosId = null;
    cancelActiveDrawingState();
    syncDrawingsFromManagers();

    const d = ST.drill;
    syncBaseCursorIdx();
    const step = getBaseStep(d, ST.cursorEndSec);
    const barBySym = getClockBarBySym(d, ST.cursorEndSec);
    const endMap = Object.create(null);
    for (const s of d.symbols) {
      endMap[s] = barBySym[s]?.close ?? d.t0CloseBySym?.[s] ?? 0;
    }
    d.endCloseBySym = endMap;

    const reason = customReason || (auto ? '步数走满' : '手动揭示');
    const settled = ST.portfolio.settleAll(
      barBySym,
      step,
      auto ? '步数走满按收盘结算' : '主动揭示按收盘结算',
      { clockEndSec: ST.cursorEndSec },
    );
    ST.durSec = Math.max(ST.durSec, Math.floor((Date.now() - ST.startWallTs) / 1000));
    ST.revealed = true;
    ST.revealBannerHidden = false;
    clearBlindDraft();

    // 归档到 PracticeStore（仅盲测模式且非历史回看）
    const psStore = getPracticeStore();
    if (ST.mode === 'blind' && !ST.replayReviewSession && typeof psStore?.put === 'function') {
      const startTs = d.startEndSec - d.baseTfSec;
      const endTs = Math.max(startTs, Math.floor((ST.cursorEndSec - 1) / d.baseTfSec) * d.baseTfSec);
      const startDateStr = C().fmtBjt(startTs, true);
      const endDateStr = C().fmtBjt(endTs, true);
      const archiveId = Date.now();
      ST.archivedId = archiveId;
      let research = null;
      if (ST.portfolio.closedTrades.length) {
        const barsBySym = Object.create(null);
        const tradedSyms = [...new Set(ST.portfolio.closedTrades.map(t => t.symbol).filter(Boolean))];
        const tfSec = d.baseTfSec || C().H1_SEC;
        for (const sym of tradedSyms) {
          const srcBars = d.tfStore?.[d.baseTf]?.barsBySym?.[sym] || d.aligned?.[sym] || [];
          if (srcBars.length > 1) {
            const symTrades = ST.portfolio.closedTrades.filter(t => t.symbol === sym);
            const minEntry = Math.min(...symTrades.map(t => Number(t.entry_ts) || Infinity));
            const maxExit = Math.max(...symTrades.map(t => Number(t.exit_ts) || 0), endTs);
            const loT = Number.isFinite(minEntry) ? minEntry - 140 * tfSec : -Infinity;
            const hiT = maxExit + 40 * tfSec;
            const sliced = [];
            for (const b of srcBars) {
              if (!b || !Number.isFinite(b.time) || b.time < loT || b.time > hiT) continue;
              const o = Number(b.open), h = Number(b.high), l = Number(b.low), c = Number(b.close);
              if (!(o > 0 && h > 0 && l > 0 && c > 0)) continue;
              const hi = Math.max(h, o, c, l), lo = Math.min(l, o, c, h);
              sliced.push([Math.round(b.time), o, hi, lo, c]);
            }
            if (sliced.length > 1) barsBySym[sym] = sliced;
          }
        }
        if (Object.keys(barsBySym).length) {
          research = { schema: 2, mode: 'crypto_intraday', tf: d.baseTf, barsBySym };
        }
      }
      const row = ST.portfolio.buildArchiveRow({
        id: archiveId,
        startWallTs: ST.startWallTs,
        symbols: d.symbols,
        tf: d.baseTf,
        startTs,
        endTs,
        steps: step,
        maxSteps: d.forward,
        endCapital: settled.endCapital,
        cond: ST.portfolio.liquidated ? '爆仓' : '完成',
        endReason: reason,
        topic: d.topic,
        era: d.era,
        replayMode: d.mode,
        desc: `${d.symbols.join('+')} · ${d.baseTf} (${startDateStr.slice(0, 10)} ~ ${endDateStr.slice(5, 10)})`,
        durSec: ST.durSec,
        marks: ST.marks,
        drawings: ST.drawings,
        walk: C().cloneWalk(ST.walk),
        research,
      });
      if (ST.repeatOfSessionId != null) row.repeatOfSessionId = ST.repeatOfSessionId;
      if (root.ReviewAuditCore?.analyzeDrillWindow) {
        const anchorSym = d.symbols.includes('BTC') ? 'BTC' : d.symbols[0];
        const alignedAnchor = d.aligned?.[anchorSym] || [];
        const walked = ST.cursorIdx - d.startIdx;
        const targetEnd = walked >= 11
          ? ST.cursorIdx
          : Math.min(alignedAnchor.length - 1, d.startIdx + Math.max(12, Number(d.forward) || 200));
        const winBars = alignedAnchor.slice(d.startIdx, Math.min(alignedAnchor.length, targetEnd + 1));
        if (winBars.length >= 12) {
          const autoStats = root.ReviewAuditCore.analyzeDrillWindow(winBars, {
            tfSec: d.baseTfSec || C().H1_SEC,
            isCrypto: true,
            trades: ST.portfolio.closedTrades,
            cond: row.cond,
            liquidated: ST.portfolio.liquidated,
          });
          row.drillEval = {
            valueTier: '',
            structTags: [],
            focusTags: [],
            note: '',
            autoStats,
            updatedAt: Date.now(),
          };
        }
      }
      ST.archivedRow = row;
      psStore.put(row);
      try {
        if (typeof root.renderTrainerSessions === 'function') root.renderTrainerSessions();
        if (typeof root.renderTrainerStats === 'function') root.renderTrainerStats();
      } catch {}
    }

    // 刷新时间轴为真实时间并展开赛后走势
    updateTimeAxisMode();
    renderHeader();
    renderFrame({ fitMode: 'reveal' });
    renderRevealBanner(reason);
    root.PosManager?.toggle?.(false);
    if (root.isPostTradeTagOpen?.()) root.PostTradeTagCard?.close?.(false);
    if (ST.drawerOpen) renderDrawer();

    // 若揭示时处于非主周期且尾部尚未拉满，后台补全赛后 +tail K 线并平滑刷新
    if (!isTfFullyCovered(d, ST.tf, ST.cursorEndSec, { revealed: true })) {
      const drillRef = d;
      const viewTf = ST.tf;
      ensureTfCoverage(d, viewTf, ST.cursorEndSec, { revealed: true }).then(() => {
        if (ST.drill === drillRef && ST.tf === viewTf && ST.revealed) {
          renderFrame({ fitMode: 'reveal' });
        }
      }).catch(() => {});
    }
  }

  async function quitDrill() {
    if (!ST.drill || ST.revealed) return;
    const ok = await root.uiDialog?.confirm({
      title: '放弃当前加密盲测局？',
      body: '本局将标记为「放弃」存档，并直接换新题。',
      confirmLabel: '放弃并换题',
      tone: 'danger',
    });
    if (!ok || !ST.drill || ST.revealed) return;
    stopPlay();
    stopTimer();
    cancelActiveDrawingState();
    syncDrawingsFromManagers();
    clearBlindDraft();
    const d = ST.drill;
    const step = getBaseStep(d, ST.cursorEndSec);
    const psStore = getPracticeStore();
    if (ST.mode === 'blind' && !ST.replayReviewSession && typeof psStore?.put === 'function') {
      // 退还未平仓保证金
      let openMargin = 0;
      for (const p of ST.portfolio.positions) openMargin += C().posMarginOf(p);
      const startTs = d.startEndSec - d.baseTfSec;
      const endTs = Math.max(startTs, Math.floor((ST.cursorEndSec - 1) / d.baseTfSec) * d.baseTfSec);
      const row = ST.portfolio.buildArchiveRow({
        id: Date.now(),
        startWallTs: ST.startWallTs,
        symbols: d.symbols,
        tf: d.baseTf,
        startTs,
        endTs,
        steps: step,
        maxSteps: d.forward,
        endCapital: +(ST.portfolio.balance + openMargin).toFixed(2),
        cond: '放弃',
        endReason: '主动放弃',
        topic: d.topic,
        era: d.era,
        durSec: Math.floor((Date.now() - ST.startWallTs) / 1000),
        marks: ST.marks,
        drawings: ST.drawings,
        walk: C().cloneWalk(ST.walk),
      });
      psStore.put(row);
      try {
        if (typeof root.renderTrainerSessions === 'function') root.renderTrainerSessions();
      } catch {}
    }
    startNewDrill();
  }

  // ==================== Lightweight Charts v5 多图挂载与联动 ====================
  const applyMacdLayout = (chart, macd, on) => MS.applyMacdLayout(chart, macd, on, { mainStretch: 3.6, subStretch: 1.1 });

  let _drawSyncing = false;

  function countAllDrawings() {
    let total = 0;
    let mountedAny = false;
    for (const sym of Object.keys(ST.charts)) {
      const dw = ST.charts[sym]?.drawWrap;
      if (dw) {
        mountedAny = true;
        total += dw.count();
      }
    }
    if (mountedAny) return total;
    for (const d of (ST.drawings || [])) {
      if (d?.v === 2 && Number.isFinite(d.count)) total += d.count;
      else if (d) total += 1;
    }
    return total;
  }

  function syncDrawingsFromManagers() {
    if (_drawSyncing) return;
    const byMountedSym = new Set(Object.keys(ST.charts).filter(s => ST.charts[s]?.drawWrap));
    const next = (ST.drawings || []).filter(d => d && !byMountedSym.has(d.sym));
    for (const sym of byMountedSym) {
      const dw = ST.charts[sym]?.drawWrap;
      const n = dw?.count?.() || 0;
      if (n > 0) {
        try {
          next.push({ v: 2, sym, count: n, json: dw.mgr.exportJSON() });
        } catch {}
      }
    }
    ST.drawings = next;
    scheduleDraftSave();
    const clearDrawBtn = document.getElementById('cdClearDrawBtn');
    if (clearDrawBtn) {
      const tot = countAllDrawings();
      clearDrawBtn.hidden = tot === 0;
      clearDrawBtn.textContent = tot > 0 ? `清线(${tot})` : '清线';
    }
  }

  function restorePaneDrawings(inst) {
    const dw = inst?.drawWrap;
    if (!dw || !ST.drawings?.length) return;
    const sym = inst.sym;
    const pal = chartPalette();
    const items = ST.drawings.filter(x => x && x.sym === sym);
    if (!items.length) return;
    const tFallback = inst.bars?.length
      ? inst.bars[inst.bars.length - 1].time
      : ((ST.drill?.startEndSec || Math.floor(Date.now() / 1000)) - (ST.drill?.baseTfSec || 900));
    _drawSyncing = true;
    try {
      for (const item of items) {
        if (item.v === 2 && typeof item.json === 'string') {
          try { dw.mgr.importJSON(item.json); } catch {}
        } else if (item.type === 'hline' && Number.isFinite(item.price)) {
          try {
            dw.mgr.add({
              kind: 'horizontal-line',
              points: [{ time: tFallback, price: item.price }],
              style: { color: pal.refLine, width: 1.4 },
            });
          } catch {}
        } else if (item.type === 'trend' && item.p1 && item.p2) {
          try {
            dw.mgr.add({
              kind: 'trend-line',
              points: [
                { time: item.p1.time, price: item.p1.price },
                { time: item.p2.time, price: item.p2.price },
              ],
              style: { color: pal.trendLine, width: 1.6 },
            });
          } catch {}
        }
      }
    } finally {
      _drawSyncing = false;
    }
    syncDrawingsFromManagers();
  }

  function attachDrawingManagerToInst(inst) {
    if (!inst || inst.drawWrap || !inst.chart || !inst.candle) return null;
    const dw = MS.createDrawingManager?.(inst.chart, inst.candle, inst.host, {
      magnet: 'off',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      onCancelTool() {
        setDrawTool(null, { silent: true });
      },
    });
    if (!dw) return null;
    inst.drawWrap = dw;

    const deselectOthers = () => {
      for (const os of Object.keys(ST.charts)) {
        if (os !== inst.sym) ST.charts[os]?.drawWrap?.mgr?.select?.([]);
      }
    };
    const onPanePtrDown = () => deselectOthers();
    inst.host?.addEventListener('pointerdown', onPanePtrDown, true);
    inst._unsubDrawPtr = () => inst.host?.removeEventListener('pointerdown', onPanePtrDown, true);

    dw.mgr.on('change', () => {
      if ((dw.mgr.selection?.() || []).length) deselectOthers();
      syncDrawingsFromManagers();
    });
    dw.mgr.on('gestureEnd', () => syncDrawingsFromManagers());
    dw.mgr.on('tool', kind => {
      if (!kind && ST.drawTool) setDrawTool(null, { silent: true });
    });

    restorePaneDrawings(inst);
    if (ST.drawTool) dw.setTool(ST.drawTool);
    return dw;
  }

  async function ensureDrawLibLoaded() {
    if (typeof root.LightweightChartsDrawing === 'undefined' && root.LazyFeatures?.ensure) {
      try { await root.LazyFeatures.ensure('draw'); } catch {}
    }
    for (const sym of Object.keys(ST.charts)) {
      attachDrawingManagerToInst(ST.charts[sym]);
    }
    return typeof root.LightweightChartsDrawing !== 'undefined';
  }

  function setDrawTool(tool, opts = {}) {
    const next = tool && MS.DRAW_TOOL_KIND?.[tool] ? tool : null;
    ST.drawTool = next;
    const applyAll = () => {
      for (const sym of Object.keys(ST.charts)) {
        const inst = ST.charts[sym];
        if (!inst) continue;
        if (next && !inst.drawWrap) attachDrawingManagerToInst(inst);
        inst.drawWrap?.setTool(next);
      }
    };
    if (next && typeof root.LightweightChartsDrawing === 'undefined') {
      ensureDrawLibLoaded().then(() => {
        if (ST.drawTool === next) applyAll();
      });
    } else {
      applyAll();
    }
    syncDrawButtons();
    if (next && !opts.silent) {
      const lbl = MS.DRAW_TOOL_LABEL?.[next] || next;
      root.showToast?.(`✏️ 画线：${lbl}（与练习模式同款引擎 · 可拖锚点 / Delete 单删 / Esc 或右键退出）`, 'info', 2200);
    }
  }

  function hasActiveDrawingState() {
    if (ST.drawTool) return true;
    for (const sym of Object.keys(ST.charts)) {
      const mgr = ST.charts[sym]?.drawWrap?.mgr;
      if (!mgr) continue;
      if (mgr.tool?.() || (mgr.selection?.() || []).length > 0) return true;
    }
    return false;
  }

  function cancelActiveDrawingState() {
    ST.drawTool = null;
    for (const sym of Object.keys(ST.charts)) {
      const mgr = ST.charts[sym]?.drawWrap?.mgr;
      if (!mgr) continue;
      try { mgr.setTool(null); } catch {}
      try { mgr.select([]); } catch {}
    }
    syncDrawButtons();
  }

  function clearAllDrawings() {
    _drawSyncing = true;
    try {
      for (const sym of Object.keys(ST.charts)) {
        try { ST.charts[sym]?.drawWrap?.mgr?.clear?.(); } catch {}
      }
    } finally {
      _drawSyncing = false;
    }
    ST.drawings = [];
    setDrawTool(null, { silent: true });
    syncDrawingsFromManagers();
    renderTransport();
    root.showToast?.('已清空本局全部画线', 'info', 1500);
  }

  function destroyCharts() {
    for (const sym of Object.keys(ST.charts)) {
      const inst = ST.charts[sym];
      try { inst?._unsubDrawPtr?.(); } catch {}
      try { inst?.drawWrap?.destroy(); } catch {}
      try { inst?.weekendPrim?.detach?.(); } catch {}
      try { inst?.chart?.remove(); } catch {}
    }
    ST.charts = Object.create(null);
  }

  function timeToRelativeLabel(ts) {
    if (!ST.drill) return '';
    const d = ST.drill;
    const viewTfSec = ST.lastFrame?.tfSec || C().TF_SEC[ST.tf] || d.baseTfSec || C().H1_SEC;
    const t0BarTime = Number.isFinite(ST.lastFrame?.t0BarTime)
      ? ST.lastFrame.t0BarTime
      : Math.floor((d.startEndSec - 1) / viewTfSec) * viewTfSec;
    const diff = Math.round((ts - t0BarTime) / viewTfSec);
    return C().fmtRelativeStep(diff, 0);
  }

  function formatChartTime(ts, compact = true) {
    const n = Number(ts);
    if (!Number.isFinite(n)) return '';
    if (isBlindMasked()) return timeToRelativeLabel(n);
    return C().fmtBjtAxis(n, compact);
  }

  function updateTimeAxisMode(onlySyms = null) {
    const visSet = onlySyms ? new Set(onlySyms) : _getVisibleSymSet();
    for (const sym of Object.keys(ST.charts)) {
      const inst = ST.charts[sym];
      if (!inst?.chart) continue;
      if (!visSet.has(sym)) {
        inst._dirtyTimeAxis = true;
        continue;
      }
      inst._dirtyTimeAxis = false;
      inst.chart.applyOptions({
        timeScale: { tickMarkFormatter: ts => formatChartTime(ts, true) },
        localization: { timeFormatter: ts => formatChartTime(ts, false) },
      });
    }
  }

  const findBarByTime = MS.findBarByTime;
  const hidePaneDistTag = inst => MS.hideDistTag(inst?.distEl);
  const updatePaneDistTag = (inst, param) => MS.updateDistTag(inst, param, {
    prec: inst?.prec, mode: 'crypto', skip: !!inst?.host?.classList?.contains('cd-stop-dragging'),
  });

  function mountCharts() {
    destroyCharts();
    if (!root.LightweightCharts || !ST.drill) return;
    const pal = chartPalette();
    for (const sym of ST.drill.symbols) {
      mountSingleChart(sym, pal);
    }
    if (ST.drawings?.length && typeof root.LightweightChartsDrawing === 'undefined') {
      ensureDrawLibLoaded();
    }
  }

  function mountSingleChart(sym, palOverride) {
    if (!root.LightweightCharts || !ST.drill || ST.charts[sym]?.chart) return;
    const pal = palOverride || chartPalette();
    const host = document.getElementById(`cdChart_${sym}`);
    const hud = document.getElementById(`cdHud_${sym}`);
    const distEl = document.getElementById(`cdDist_${sym}`);
    const samplePx = ST.drill.aligned[sym]?.[ST.drill.startIdx]?.close || 100;
    const prec = C().calcPrecision(samplePx);
    const c = MS.createStandardChart(host, {
      pal, precision: prec, rightOffset: 8, volVisible: !!ST.volOn, macdOn: ST.macdOn,
      macdLayout: { mainStretch: 3.6, subStretch: 1.1 },
      tickMarkFormatter: ts => formatChartTime(ts, true),
      timeFormatter: ts => formatChartTime(ts, false),
      maSpecs: ST.maPeriods.map((period, idx) => ({ period, color: pal.maColors[idx % pal.maColors.length], visible: !!ST.maOn })),
    });
    if (!c) return;
    const { chart, candle, vol, maSeries, macd, markersApi } = c;
    const inst = {
      sym, prec, chart, candle, vol, maSeries, macd, markersApi,
      priceLines: [], drawWrap: null, weekendPrim: null, tradePrim: null, bars: [], hoverBar: null, host, hud,
      distEl, distNodes: null,
      hasSized: host.clientWidth > 0 && host.clientHeight > 0,
      needsRangeSync: false,
    };
    inst.weekendPrim = MS.Weekend?.createBandPrimitive?.(chart, candle, {
      getBars: () => inst.bars,
      getTfSec: () => ST.lastFrame?.tfSec || C().TF_SEC[ST.tf] || ST.drill?.baseTfSec || C().H1_SEC,
      isEnabled: () => !!MS.Weekend?.isEnabled?.(),
      getClockEndSec: () => (ST.auditBlindSec != null ? ST.auditBlindSec : (ST.revealed ? null : ST.cursorEndSec)),
    }) || null;
    inst.tradePrim = MS.createTradeVisualPrimitive?.(chart, candle, {
      mapTime: (ts, clk) => {
        const viewTfSec = ST.lastFrame?.tfSec || C().TF_SEC[ST.tf] || ST.drill?.baseTfSec || C().H1_SEC;
        const target = Number.isFinite(clk) ? (clk - 1) : ts;
        return C().mapTimestampToBarTime(target, inst.bars, viewTfSec);
      },
      getState: () => {
        const vis = ST.auditVisual || root.ReviewAuditUI?.getVisualState?.('crypto') || {};
        const openPositions = (ST.portfolio?.positions || []).filter(p => p.sym === sym);
        const curSession = getActiveAuditSession();
        const allTls = getCachedCryptoTimelines(curSession);
        const timelines = allTls.filter(t => t.sym === sym);
        const missedSpots = (curSession?.missedSpots || []).filter(sp => (sp.sym || sym) === sym);
        return {
          bars: inst.bars,
          timelines,
          openPositions,
          missedSpots,
          revealed: ST.auditBlindSec != null ? false : !!ST.revealed,
          closedMode: MS.TradeMarks?.getMode?.() || 'subtle',
          focusedPosKey: vis.focusedPosKey || null,
          focusedSpotId: vis.focusedSpotId || null,
          activeStepKey: vis.activeStepKey || null,
          visibleEndSec: Number.isFinite(vis.visibleEndSec) ? vis.visibleEndSec : (ST.auditBlindSec != null ? ST.auditBlindSec : null),
          light: MS.isLightTheme(),
        };
      },
    }) || null;
    ST.charts[sym] = inst;
    if (typeof root.LightweightChartsDrawing !== 'undefined') {
      attachDrawingManagerToInst(inst);
    }

      // 1) 多品种同步十字光标 + 三档止损线悬浮手势 + 右侧价格轴距最新价波幅浮标 + 悬停提亮已平交易
      chart.subscribeCrosshairMove(param => {
        if (inst.tradePrim) {
          if (param?.point && (param.paneIndex == null || param.paneIndex === 0)) {
            inst.tradePrim.setHoverPoint?.(param.point.x, param.point.y);
          } else {
            inst.tradePrim.clearHover?.();
          }
        }
        if (ST.qo.open && ST.qo.sym === sym && !ST.drawTool && param?.point && (param.paneIndex == null || param.paneIndex === 0)) {
          host.classList.toggle('cd-stop-hover', qoHitStopLine(sym, param.point.y) != null);
        } else if (!ST.qo.open && !ST.drawTool && !ST.revealed && param?.point && (param.paneIndex == null || param.paneIndex === 0)) {
          host.classList.toggle('cd-stop-hover', hitOpenPosLine(sym, param.point.y) != null);
        } else {
          host.classList.remove('cd-stop-hover');
        }
        if (ST.syncingCross) return;

        // 仅在主动悬停窗格显示距最新价波幅（含最新 K 线右侧空白区），其余同步窗格隐藏防遮挡
        updatePaneDistTag(inst, param);
        for (const os of ST.drill.symbols) {
          if (os !== sym && ST.charts[os]) hidePaneDistTag(ST.charts[os]);
        }

        if (!param || !param.time) {
          inst.hoverBar = null;
          renderPaneHud(sym);
          ST.syncingCross = true;
          try {
            for (const os of ST.drill.symbols) {
              if (os === sym || !ST.charts[os]) continue;
              ST.charts[os].hoverBar = null;
              ST.charts[os].chart.clearCrosshairPosition?.();
              renderPaneHud(os);
            }
          } finally { ST.syncingCross = false; }
          return;
        }
        const tSec = Number(param.time);
        inst.hoverBar = findBarByTime(inst.bars, tSec);
        renderPaneHud(sym);

        ST.syncingCross = true;
        try {
          for (const os of ST.drill.symbols) {
            if (os === sym || !ST.charts[os]) continue;
            const other = ST.charts[os];
            const ob = findBarByTime(other.bars, tSec);
            other.hoverBar = ob;
            if (ob) other.chart.setCrosshairPosition?.(ob.close, ob.time, other.candle);
            else other.chart.clearCrosshairPosition?.();
            renderPaneHud(os);
          }
        } catch {} finally { ST.syncingCross = false; }
      });

      // 2) 多品种可选同步逻辑视口缩放（忽略隐藏 0 宽容器触发的回响，防止切图时冲掉主图视野）
      chart.timeScale().subscribeVisibleLogicalRangeChange(range => {
        if (ST.syncingRange || !range || !inst.host?.clientWidth) return;
        if (Number.isFinite(range.from) && Number.isFinite(range.to)) {
          ST.lastVisibleRange = range;
        }
        if (!ST.syncZoom) return;
        ST.syncingRange = true;
        try {
          for (const os of ST.drill.symbols) {
            if (os === sym || !ST.charts[os]) continue;
            const other = ST.charts[os];
            if (!other.host?.clientWidth) {
              other.needsRangeSync = true;
              continue;
            }
            other.chart.timeScale().setVisibleLogicalRange(range);
          }
        } catch {} finally { ST.syncingRange = false; }
      });

      // 3) 图上直接拖拽止损线（与主站三档止损卡共用 MS.QO.bindStopLineDrag，松手即更新止损与风险）
      MS.QO.bindStopLineDrag(host, chart, candle, {
        dragClass: 'cd-stop-dragging',
        canDrag: () => ST.qo.open && ST.qo.sym === sym && !ST.drawTool,
        hitTest: (localY, tol) => qoHitStopLine(sym, localY, tol),
        getContext: () => ({ side: ST.qo.side, entry: qoEntryPx(), stop: ST.qo.stop, stops: ST.qo.stops }),
        findLiveLine: hit => ST.qo.lines.find(l => l.sym === sym && l.key === hit)?.line || null,
        onDragStart: () => {
          hidePaneDistTag(inst);
          ST.qo._dragBackup = { stop: ST.qo.stop, stopMethod: ST.qo.stopMethod, stopPicked: ST.qo.stopPicked };
        },
        snapPrice: rawPx => +rawPx.toFixed(prec),
        onCreateLiveLine: (price, line) => {
          ST.qo.lines.push({ sym, key: 'chart', price, line });
        },
        getBadge: () => document.getElementById(`cdStopDragBadge_${sym}`),
        formatBadge: ({ price, entry, valid, pct, side }) => {
          if (!valid) return `⚠ 止损须在${side === '空' ? '上方' : '下方'}`;
          if (ST.qo.riskPct != null && MS?.calcStopRiskSizing) {
            const avail = Math.max(0, ST.portfolio?.balance ?? 0);
            const sz = MS.calcStopRiskSizing({
              equity: qoAccountEquity(), availMargin: avail, targetMargin: ST.qo.targetMargin, riskPct: ST.qo.riskPct,
              entry, stop: price, side,
              maxLeverage: Infinity, minMargin: avail >= 10 ? 10 : 1, marginDecimals: 0,
            });
            return sz.valid
              ? `↕ 止损 ${fmtPx(price, prec)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% · 仓 ${MS.fmtCompactMargin(sz.margin)} · ${MS.fmtLev(sz.leverage)} · 亏 ${Math.round(sz.actualLossU)}U)`
              : `↕ 止损 ${fmtPx(price, prec)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
          }
          const risk = C().riskAt(entry, price, side, qoCurrentMargin(), ST.qo.leverage);
          return `↕ 止损 ${fmtPx(price, prec)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%${risk != null ? ` · 亏 ${Math.round(Math.abs(risk))}U` : ''})`;
        },
        setSuppressUntil: ts => { ST.qo.dragSuppressUntil = ts; },
        onTap: hit => { if (C().STOP_TIER_SPEC[hit]) qoSelectStopMethod(hit); },
        onInvalidDrop: ({ side }) => {
          if (ST.qo._dragBackup) {
            ST.qo.stop = ST.qo._dragBackup.stop;
            ST.qo.stopMethod = ST.qo._dragBackup.stopMethod;
            ST.qo.stopPicked = ST.qo._dragBackup.stopPicked;
            ST.qo._dragBackup = null;
          }
          ST.qo.err = `止损须在开仓价不利方向：${side === '空' ? '空单拖至上方' : '多单拖至下方'}`;
          qoRender();
        },
        onDragMove: ({ price, entry, valid }) => {
          if (!valid) return;
          ST.qo.stop = price; ST.qo.stopMethod = 'chart'; ST.qo.stopPicked = true;
          if (ST.qo.riskPct != null) qoApplyLinkedRiskSizing();
          const dock = document.getElementById('cdQuickOrder');
          if (!dock) return;
          const stopInp = dock.querySelector('.qo-stop');
          if (stopInp) stopInp.value = String(price);
          const levTxt = MS?.fmtLev ? MS.fmtLev(ST.qo.leverage) : `${(Number(ST.qo.leverage) || 1).toFixed(1)}x`;
          dock.querySelectorAll('.qo-auto-lev b, .qo-live-lev').forEach(n => { n.textContent = levTxt; });
          const goBtn = dock.querySelector('.qo-go');
          if (goBtn) {
            const kbd = goBtn.querySelector('kbd');
            goBtn.innerHTML = `确认${ST.qo.side === '空' ? '开空' : '开多'} · ${levTxt}${kbd ? ` ${kbd.outerHTML}` : ''}`;
          }
          const pctEl = dock.querySelector('.qo-stop-pct');
          if (pctEl && entry > 0) {
            const pctVal = (price / entry - 1) * 100;
            pctEl.textContent = `${pctVal >= 0 ? '+' : ''}${pctVal.toFixed(ST.isCompact ? 1 : 2)}%`;
          }
          const mobStop = dock.querySelector('.qo-mob-stop-px');
          if (mobStop) mobStop.textContent = fmtPx(price, prec);
          const marginNow = qoCurrentMargin();
          const mInp = dock.querySelector('.qo-margin');
          if (mInp) mInp.value = String(marginNow);
          const riskEl = dock.querySelector('.qo-risk');
          if (riskEl) {
            const eq = qoAccountEquity();
            const rObj = C().riskAt(entry, price, ST.qo.side, marginNow, ST.qo.leverage);
            riskEl.innerHTML = ST.isCompact ? qoFmtMobRisk(rObj, eq) : MS.QO.fmtRiskHtml(rObj, eq);
          }
        },
        onCancel: () => {
          if (ST.qo._dragBackup) {
            ST.qo.stop = ST.qo._dragBackup.stop;
            ST.qo.stopMethod = ST.qo._dragBackup.stopMethod;
            ST.qo.stopPicked = ST.qo._dragBackup.stopPicked;
            ST.qo._dragBackup = null;
          }
          if (ST.qo.riskPct != null) qoApplyLinkedRiskSizing();
          qoRender();
        },
        onCommit: price => {
          ST.qo._dragBackup = null;
          ST.qo.stop = price; ST.qo.stopMethod = 'chart'; ST.qo.stopPicked = true; ST.qo.err = '';
          if (ST.qo.riskPct != null) qoApplyLinkedRiskSizing();
          qoRender();
        },
      });

      // 3b) 持仓中直接拖拽已开仓的止损 / 止盈线（松手即校验方向并更新，Esc 取消）
      bindOpenPosLineDrag(host, chart, candle, sym, inst);

      // 4) 图表单击交互：补标漏单点选 + 点击交易徽标进入重审 + 切焦点 + 开仓点选止损
      chart.subscribeClick(param => {
        setFocusSym(sym);
        if (!param?.point) return;
        if (param.paneIndex != null && param.paneIndex !== 0) return;

        // 4a) 局后补标「踏空漏单 / 精彩忍手」模式：点击任意 K 线直接采点
        if (typeof ST.spotPickCb === 'function') {
          const tSec = Number(param.time);
          const bar = Number.isFinite(tSec) ? findBarByTime(inst.bars, tSec) : null;
          if (bar) {
            const cb = ST.spotPickCb;
            ST.spotPickCb = null;
            cb({ sym, tf: ST.tf, ts: bar.time, price: bar.close });
          }
          return;
        }

        // 4b) 揭示/回看态下点击图上交易/漏单胶囊徽标，直接定位进入盲视重审或漏单管理
        if (ST.revealed && !ST.qo.open && !ST.drawTool && inst.tradePrim?.hitTest) {
          const hit = inst.tradePrim.hitTest(param.point.x, param.point.y);
          if (hit?.kind === 'trade' && hit.posKey && root.ReviewAuditUI?.openAuditDock) {
            root.ReviewAuditUI.openAuditDock('crypto', { posKey: hit.posKey, stepKey: hit.stepKey });
            return;
          }
          if (hit?.kind === 'missed' && hit.spotId && root.ReviewAuditUI?.openAuditDock) {
            root.ReviewAuditUI.openAuditDock('crypto', { openSpots: true, spotId: hit.spotId });
            return;
          }
        }

        // 开仓卡打开且未激活画线工具：支持点击吸附三档虚线或点击任意不利价位设止损
        if (ST.qo.open && ST.qo.sym === sym && !ST.drawTool) {
          if (Date.now() < ST.qo.dragSuppressUntil) return;
          const hit = qoHitStopLine(sym, param.point.y, 10);
          if (hit && C().STOP_TIER_SPEC[hit]) {
            qoSelectStopMethod(hit);
            return;
          }
          const rawPx = candle.coordinateToPrice(param.point.y);
          const entry = qoEntryPx();
          if (Number.isFinite(rawPx) && rawPx > 0 && entry > 0) {
            const snapped = +rawPx.toFixed(prec);
            const ok = ST.qo.side === '空' ? snapped > entry : snapped < entry;
            if (!ok) {
              ST.qo.err = `止损须在开仓价不利方向：${ST.qo.side === '空' ? '空单点在上方' : '多单点在下方'}`;
              qoRender();
              return;
            }
            ST.qo.stop = snapped;
            ST.qo.stopMethod = 'chart';
            ST.qo.stopPicked = true;
            ST.qo.err = '';
            if (ST.qo.riskPct != null) qoApplyLinkedRiskSizing();
            qoRender();
          }
          return;
        }
        // 画线交互由与练习模式共用的 DrawingManager (lightweight-charts-drawing) 原生接管
      });
  }

  function _ensureHudRefs(inst, compact) {
    if (inst._hudRefs && inst._hudRefs.compact === compact) return inst._hudRefs;
    if (compact) {
      inst.hud.innerHTML =
        `<span class="cd-hud-t"><span></span><span class="cd-hud-forming" hidden> [未收盘]</span><span class="cd-wknd-pill" hidden></span></span>` +
        `<span>H<b></b></span><span>L<b></b></span><span>C<b></b> <i></i></span>`;
      const spans = inst.hud.children;
      inst._hudRefs = {
        compact: true,
        tText: spans[0].children[0],
        formEl: spans[0].children[1],
        wkndEl: spans[0].children[2],
        oEl: null,
        hEl: spans[1].lastChild,
        lEl: spans[2].lastChild,
        cEl: spans[3].querySelector('b'),
        pctEl: spans[3].querySelector('i'),
      };
    } else {
      inst.hud.innerHTML =
        `<span class="cd-hud-t"><span></span><span class="cd-hud-forming" hidden> [未收盘]</span><span class="cd-wknd-pill" hidden></span></span>` +
        `<span>O <b></b></span><span>H <b></b></span><span>L <b></b></span><span>C <b></b> <i></i></span>`;
      const spans = inst.hud.children;
      inst._hudRefs = {
        compact: false,
        tText: spans[0].children[0],
        formEl: spans[0].children[1],
        wkndEl: spans[0].children[2],
        oEl: spans[1].lastChild,
        hEl: spans[2].lastChild,
        lEl: spans[3].lastChild,
        cEl: spans[4].querySelector('b'),
        pctEl: spans[4].querySelector('i'),
      };
    }
    if (inst._hudRefs.pctEl) inst._hudRefs.pctEl.style.fontStyle = 'normal';
    return inst._hudRefs;
  }

  function renderPaneHud(sym) {
    const inst = ST.charts[sym];
    if (!inst?.hud) return;
    const isHover = !!inst.hoverBar;
    if (inst._lastHudHover !== isHover) {
      inst.hud.classList.toggle('is-hover', isHover);
      inst._lastHudHover = isHover;
    }
    const b = inst.hoverBar || (inst.bars.length ? inst.bars[inst.bars.length - 1] : null);
    if (!b) {
      if (inst._hudRefs) { inst.hud.innerHTML = ''; inst._hudRefs = null; }
      return;
    }
    const refs = _ensureHudRefs(inst, !!ST.isCompact);
    const chg = b.open > 0 ? ((b.close - b.open) / b.open) * 100 : 0;
    const tLabel = formatChartTime(b.time, false);
    const showForm = !ST.revealed && !!b.forming;
    if (refs.tText.textContent !== tLabel) refs.tText.textContent = tLabel;
    if (refs.formEl.hidden !== !showForm) refs.formEl.hidden = !showForm;
    if (refs.wkndEl) {
      const Wk = MS.Weekend;
      const viewTfSec = ST.lastFrame?.tfSec || C().TF_SEC[ST.tf] || ST.drill?.baseTfSec || C().H1_SEC;
      const rem = Wk?.isEnabled?.()
        ? Wk.formatReminder(b.time, viewTfSec, { forming: showForm, clockEndSec: ST.revealed ? null : ST.cursorEndSec })
        : null;
      if (rem) {
        const txt = ST.isCompact ? rem.compactText : rem.shortText;
        if (refs.wkndEl.hidden) refs.wkndEl.hidden = false;
        if (refs.wkndEl.textContent !== txt) refs.wkndEl.textContent = txt;
        if (refs.wkndEl.title !== rem.title) refs.wkndEl.title = rem.title;
      } else if (!refs.wkndEl.hidden) {
        refs.wkndEl.hidden = true;
      }
    }
    if (refs.oEl) refs.oEl.textContent = fmtPx(b.open, inst.prec);
    refs.hEl.textContent = fmtPx(b.high, inst.prec);
    refs.lEl.textContent = fmtPx(b.low, inst.prec);
    refs.cEl.textContent = fmtPx(b.close, inst.prec);
    const cCls = chg >= 0 ? 'cd-up' : 'cd-dn';
    if (refs.cEl.className !== cCls) refs.cEl.className = cCls;
    refs.pctEl.textContent = `(${fmtPct(chg)})`;
  }

  function _getVisibleSymSet() {
    if (ST._visibleSymSet) return ST._visibleSymSet;
    const lay = computeViewportLayout();
    ST._visibleSymSet = new Set(lay.visibleSymbols || ST.symbols);
    return ST._visibleSymSet;
  }

  function renderPriceLinesAndDrawings(onlySyms = null) {
    if (!ST.drill) return;
    const pal = chartPalette();
    const visSet = onlySyms ? new Set(onlySyms) : _getVisibleSymSet();
    const allPos = ST.portfolio?.positions || [];

    for (const sym of ST.drill.symbols) {
      if (!visSet.has(sym)) continue;
      const inst = ST.charts[sym];
      if (!inst?.candle) continue;

      const openPos = allPos.length ? allPos.filter(p => p.sym === sym) : [];

      // Cheap signature check: skip remove+recreate when nothing affecting position lines changed
      let sig = `${ST.tf}|${pal.entry}|${pal.stop}|${pal.tp}`;
      for (const p of openPos) sig += `|P:${p.id}:${p.entries.length}:${p.stop}:${p.tp}`;
      if (inst._lastLinesSig === sig) continue;
      inst._lastLinesSig = sig;

      // 清理旧价格线
      for (const pl of inst.priceLines) {
        try { inst.candle.removePriceLine(pl); } catch {}
      }
      inst.priceLines = [];
      inst.posLineMeta = [];
      const addLine = (price, color, title, style = 2, width = 1, meta = null) => {
        if (!Number.isFinite(price) || price <= 0) return;
        try {
          const pl = inst.candle.createPriceLine({
            price, color, lineWidth: width, lineStyle: style, axisLabelVisible: true, title,
          });
          inst.priceLines.push(pl);
          if (meta) inst.posLineMeta.push({ ...meta, price, line: pl });
        } catch {}
      };

      // 持仓入场线 / 止损线 / 止盈线
      for (const p of openPos) {
        const avg = C().posAvgEntryOf(p);
        addLine(avg, pal.entry, `${p.side}#${p.id} ${fmtPx(avg, inst.prec)}`, 2, 1.5);
        if (Number.isFinite(p.stop)) addLine(p.stop, pal.stop, `止损 ${fmtPx(p.stop, inst.prec)}`, 1, 1.2, { posId: p.id, kind: 'stop' });
        if (Number.isFinite(p.tp)) addLine(p.tp, pal.tp, `止盈 ${fmtPx(p.tp, inst.prec)}`, 3, 1.2, { posId: p.id, kind: 'tp' });
      }
    }
  }

  function hitOpenPosLine(sym, localY, tol = 9) {
    const inst = ST.charts[sym];
    if (!inst?.candle || !Array.isArray(inst.posLineMeta) || !inst.posLineMeta.length) return null;
    if (!Number.isFinite(localY)) return null;
    let best = null;
    let bestDist = tol;
    for (const m of inst.posLineMeta) {
      const y = inst.candle.priceToCoordinate(m.price);
      if (!Number.isFinite(y)) continue;
      const d = Math.abs(y - localY);
      if (d <= bestDist) { bestDist = d; best = m; }
    }
    return best;
  }

  function bindOpenPosLineDrag(host, chart, candle, sym, inst) {
    if (!host || !chart || !candle) return;
    let drag = null;

    const getBadge = () => document.getElementById(`cdStopDragBadge_${sym}`);
    const hideBadge = () => {
      const b = getBadge();
      if (b) { b.hidden = true; b.classList.remove('is-invalid'); }
    };
    const restoreChartInteract = () => {
      try { chart.applyOptions({ handleScroll: true, handleScale: true }); } catch {}
    };
    const cancelDrag = () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      host.classList.remove('cd-stop-dragging');
      hideBadge();
      restoreChartInteract();
      try { d.line.applyOptions({ price: d.origPrice }); } catch {}
      try { if (d.pid != null && host.hasPointerCapture?.(d.pid)) host.releasePointerCapture(d.pid); } catch {}
      window.removeEventListener('keydown', onEsc, true);
    };
    const onEsc = e => {
      if (e.key === 'Escape' && drag) {
        e.preventDefault();
        e.stopImmediatePropagation();
        cancelDrag();
      }
    };

    host.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      if (ST.qo.open || ST.drawTool || ST.revealed || !ST.portfolio?.positions?.length) return;
      const rect = host.getBoundingClientRect();
      const localY = e.clientY - rect.top;
      const tol = e.pointerType === 'touch' ? 18 : 9;
      const hit = hitOpenPosLine(sym, localY, tol);
      if (!hit) return;
      const pos = ST.portfolio.positions.find(p => p.id === hit.posId);
      if (!pos) return;
      const curPx = ST.lastFrame?.perSym?.[sym]?.curBar?.close;
      if (!(curPx > 0)) return;
      const prec = inst?.prec ?? C().calcPrecision(curPx);
      e.preventDefault();
      e.stopPropagation();
      hidePaneDistTag(inst);
      drag = {
        posId: pos.id,
        side: pos.side,
        kind: hit.kind,
        line: hit.line,
        origPrice: hit.price,
        curPx,
        prec,
        lastPrice: hit.price,
        lastValid: true,
        moved: false,
        startY: e.clientY,
        pid: e.pointerId,
      };
      host.classList.add('cd-stop-dragging');
      try { chart.applyOptions({ handleScroll: false, handleScale: false }); } catch {}
      try { host.setPointerCapture?.(e.pointerId); } catch {}
      window.addEventListener('keydown', onEsc, true);
    }, true);

    host.addEventListener('pointermove', e => {
      if (!drag) return;
      if (Math.abs(e.clientY - drag.startY) >= 3) drag.moved = true;
      const rect = host.getBoundingClientRect();
      const localY = Math.max(4, Math.min(rect.height - 4, e.clientY - rect.top));
      const rawPx = candle.coordinateToPrice(localY);
      if (!Number.isFinite(rawPx) || rawPx <= 0) return;
      const snapped = +rawPx.toFixed(drag.prec);
      const isLong = drag.side !== '空';
      const valid = drag.kind === 'tp'
        ? (isLong ? snapped > drag.curPx : snapped < drag.curPx)
        : (isLong ? snapped < drag.curPx : snapped > drag.curPx);
      drag.lastPrice = snapped;
      drag.lastValid = valid;
      try { drag.line.applyOptions({ price: snapped }); } catch {}
      const b = getBadge();
      const pos = ST.portfolio?.positions?.find(p => p.id === drag.posId);
      if (b && pos) {
        if (!valid) {
          b.textContent = drag.kind === 'tp'
            ? `⚠ 止盈须在现价${isLong ? '上方' : '下方'}`
            : `⚠ 止损须在现价${isLong ? '下方' : '上方'}`;
          b.classList.add('is-invalid');
        } else {
          const pnlU = C().posPnlAt(pos, snapped);
          const rVal = C().posRAt(pos, snapped);
          const rTxt = rVal != null ? ` (${rVal >= 0 ? '+' : ''}${rVal.toFixed(2)}R)` : '';
          b.textContent = `↕ ${drag.kind === 'tp' ? '止盈' : '止损'} ${fmtPx(snapped, drag.prec)} · ${pnlU >= 0 ? '+' : ''}${Math.round(pnlU)}U${rTxt}`;
          b.classList.remove('is-invalid');
        }
        b.style.top = `${Math.max(8, Math.min(rect.height - 32, localY - 14))}px`;
        b.hidden = false;
      }
    });

    const finishDrag = e => {
      if (!drag) return;
      const d = drag;
      drag = null;
      host.classList.remove('cd-stop-dragging');
      hideBadge();
      restoreChartInteract();
      try { if (d.pid != null && host.hasPointerCapture?.(d.pid)) host.releasePointerCapture(d.pid); } catch {}
      window.removeEventListener('keydown', onEsc, true);
      if (!d.moved) {
        try { d.line.applyOptions({ price: d.origPrice }); } catch {}
        return;
      }
      ST.qo.dragSuppressUntil = Date.now() + 260;
      if (!d.lastValid) {
        try { d.line.applyOptions({ price: d.origPrice }); } catch {}
        root.showToast?.(`⚠ ${d.kind === 'tp' ? '止盈' : '止损'}方向无效，已恢复原价`, 'warn', 1800);
        return;
      }
      const patch = d.kind === 'tp'
        ? { tp: d.lastPrice, refPrice: d.curPx }
        : { stop: d.lastPrice, refPrice: d.curPx };
      const res = ST.portfolio?.updateStopTp?.(d.posId, patch);
      if (!res?.ok) {
        try { d.line.applyOptions({ price: d.origPrice }); } catch {}
        root.showToast?.(`⚠ ${res?.error || '修改失败'}`, 'warn', 1800);
        return;
      }
      inst._lastLinesSig = '';
      renderFrame({ fitMode: 'none' });
      root.showToast?.(`✓ 已更新${d.kind === 'tp' ? '止盈' : '止损'} @ ${fmtPx(d.lastPrice, d.prec)}`, 'ok', 1600);
    };

    host.addEventListener('pointerup', finishDrag);
    host.addEventListener('pointercancel', cancelDrag);
  }

  let _cdTlCacheKey = '';
  let _cdTlCacheVal = [];

  function getActiveAuditSession() {
    if (ST.replayReviewSession) return ST.replayReviewSession;
    if (ST.archivedRow) return ST.archivedRow;
    if (!ST.drill) return null;
    return {
      id: ST.archivedId,
      mode: 'crypto_intraday',
      sym: ST.drill.symbols.join('+'),
      symbols: ST.drill.symbols,
      tf: ST.drill.baseTf,
      trades: ST.portfolio?.closedTrades || [],
      missedSpots: [],
    };
  }

  function getCachedCryptoTimelines(session) {
    const core = root.ReviewAuditCore;
    if (!core || !session) return [];
    const trades = session.trades || [];
    const key = `${session.id ?? 'live'}|${ST.drill?.baseTf || ''}|${trades.length}|${trades[trades.length - 1]?.exit_ts || 0}|${ST.revealed ? 1 : 0}`;
    if (_cdTlCacheKey === key) return _cdTlCacheVal;
    const barsBySym = ST.drill?.aligned || ST.drill?.tfStore?.[ST.drill?.baseTf]?.barsBySym || null;
    _cdTlCacheVal = core.buildPositionTimelines(session, barsBySym, { tfSec: ST.drill?.baseTfSec || C().H1_SEC });
    _cdTlCacheKey = key;
    return _cdTlCacheVal;
  }

  function refreshTradeVisuals(onlySyms = null) {
    if (!ST.drill) return;
    _cdTlCacheKey = '';
    const visSet = onlySyms ? new Set(onlySyms) : _getVisibleSymSet();
    for (const sym of ST.drill.symbols) {
      if (!visSet.has(sym)) continue;
      ST.charts[sym]?.tradePrim?.refresh?.();
    }
  }

  function renderMarkers(onlySyms = null) {
    if (!ST.drill) return;
    const d = ST.drill;
    const pal = chartPalette();
    const viewTfSec = ST.lastFrame?.tfSec || C().TF_SEC[ST.tf] || d.baseTfSec || C().H1_SEC;
    const tradesToMark = ST.replayReviewSession?.trades || ST.portfolio?.closedTrades || [];
    const openPos = ST.portfolio?.positions || [];
    const visSet = onlySyms ? new Set(onlySyms) : _getVisibleSymSet();
    const effRevealed = ST.auditBlindSec != null ? false : ST.revealed;

    for (const sym of d.symbols) {
      if (!visSet.has(sym)) continue;
      const inst = ST.charts[sym];
      if (!inst?.markersApi || !inst.bars.length) continue;

      if (inst.tradePrim) inst.tradePrim.refresh();

      // Signature check: avoid rebuilding & setting identical markers every step
      const usePrim = !!inst.tradePrim;
      let sig = `${ST.tf}|${effRevealed ? 1 : 0}|${usePrim ? 1 : 0}|${d.startEndSec}|${pal.up}|${pal.down}|${pal.refLine}`;
      if (effRevealed) sig += `|R:${ST.cursorEndSec}`;
      for (const m of ST.marks) if (m.sym === sym) sig += `|M:${m.time}:${m.kind}`;
      if (!usePrim) {
        for (const p of openPos) if (p.sym === sym) sig += `|O:${p.id}:${p.entries.length}`;
        for (const tr of tradesToMark) if (tr.symbol === sym) sig += `|C:${tr.exit_ts}:${tr.pnl_u}`;
      }
      if (inst._lastMarkersSig === sig) continue;
      inst._lastMarkersSig = sig;

      const snap = (ts, clockEndSec) => {
        const target = Number.isFinite(clockEndSec) ? (clockEndSec - 1) : ts;
        return C().mapTimestampToBarTime(target, inst.bars, viewTfSec);
      };
      const markers = [];

      // 起点 T0 标记
      const t0Time = snap(d.timeline?.[d.startIdx], d.startEndSec);
      if (t0Time != null) {
        markers.push({
          time: t0Time, position: 'belowBar', color: pal.refLine,
          shape: 'circle', text: 'T0',
        });
      }

      // 揭示终点标记（非盲视遮蔽态下显示，便于一眼分辨练习终点与赛后走势）
      if (effRevealed) {
        const endT = snap(d.timeline?.[ST.cursorIdx], ST.cursorEndSec);
        if (endT != null && (t0Time == null || endT > t0Time)) {
          markers.push({
            time: endT, position: 'aboveBar', color: '#a855f7',
            shape: 'square', text: '终点',
          });
        }
      }

      // 用户信号K / 观察标记
      for (const m of ST.marks) {
        if (m.sym !== sym) continue;
        if (ST.auditBlindSec != null && Number.isFinite(m.time) && m.time > ST.auditBlindSec) continue;
        const mt = snap(m.time, m.clockEndSec);
        if (mt == null) continue;
        markers.push({
          time: mt,
          position: m.kind === 'signal' ? 'belowBar' : 'aboveBar',
          color: m.kind === 'signal' ? '#f59e0b' : '#38bdf8',
          shape: m.kind === 'signal' ? 'arrowUp' : 'circle',
          text: m.kind === 'signal' ? '⚡信号' : '👁观察',
        });
      }

      // 当 TradeVisualPrimitive 可用时，开仓/加仓/减仓/平仓由高显眼 Canvas 胶囊原语接管；仅兜底回退旧箭头
      if (!usePrim) {
        for (const p of openPos) {
          if (p.sym !== sym) continue;
          p.entries.forEach((e, idx) => {
            const et = snap(e.t, e.clockEndSec);
            if (et == null) return;
            const isLong = p.side !== '空';
            markers.push({
              time: et,
              position: isLong ? 'belowBar' : 'aboveBar',
              color: isLong ? pal.up : pal.down,
              shape: isLong ? 'arrowUp' : 'arrowDown',
              text: idx === 0 ? (isLong ? '开多' : '开空') : '加仓',
            });
          });
        }

        for (const tr of tradesToMark) {
          if (tr.symbol !== sym) continue;
          const isLong = tr.side !== '空';
          if (!tr.partial) {
            const entT = snap(tr.entry_ts, tr.entry_clock_end_sec);
            if (entT != null) {
              markers.push({
                time: entT,
                position: isLong ? 'belowBar' : 'aboveBar',
                color: isLong ? pal.up : pal.down,
                shape: isLong ? 'arrowUp' : 'arrowDown',
                text: isLong ? '多' : '空',
              });
            }
          }
          const exT = snap(tr.exit_ts, tr.exit_clock_end_sec);
          if (exT != null) {
            markers.push({
              time: exT,
              position: isLong ? 'aboveBar' : 'belowBar',
              color: tr.pnl_u >= 0 ? '#10b981' : '#f43f5e',
              shape: isLong ? 'arrowDown' : 'arrowUp',
              text: `${tr.partial ? '减' : '平'}${tr.pnl_u >= 0 ? '+' : ''}${Math.round(tr.pnl_u)}`,
            });
          }
        }
      }

      markers.sort((a, b) => a.time - b.time);
      try { inst.markersApi.setMarkers(markers); } catch {}
    }
  }

  function _applyFullSeriesToChart(inst, fs, pal, feedMeta) {
    let candles = fs.candles;
    let maMap = fs.ma;
    let macd = fs.macd;

    // If frame was built with tailOnly, materialize arrays directly from cached incInfo
    if (!candles && fs.incInfo) {
      const inc = fs.incInfo;
      const clean = inc.cache.clean;
      candles = clean.slice(inc.visStartIdx, inc.closedCount);
      if (inc.formingBar) candles.push(inc.formingBar);
      maMap = {};
      if (ST.maOn) {
        for (const m of inst.maSeries) {
          const entry = inc.cache.sma[m.period];
          const fromI = Math.max(m.period - 1, inc.visStartIdx);
          const arr = (entry && fromI < inc.closedCount) ? entry.pts.slice(fromI, inc.closedCount) : [];
          if (inc.formingBar && inc.formingMa?.[m.period]) arr.push(inc.formingMa[m.period]);
          maMap[m.period] = arr;
        }
      }
      if (ST.macdOn && inc.cache.macd) {
        const mc = inc.cache.macd;
        const dif = inc.visStartIdx < inc.closedCount ? mc.difPts.slice(inc.visStartIdx, inc.closedCount) : [];
        const dea = inc.visStartIdx < inc.closedCount ? mc.deaPts.slice(inc.visStartIdx, inc.closedCount) : [];
        const hist = inc.visStartIdx < inc.closedCount ? mc.histPts.slice(inc.visStartIdx, inc.closedCount) : [];
        if (inc.formingMacd) {
          dif.push(inc.formingMacd.dif);
          dea.push(inc.formingMacd.dea);
          hist.push(inc.formingMacd.hist);
        }
        macd = { dif, dea, hist };
      }
    }

    const barsArr = candles || [];
    inst.bars = barsArr.slice();
    inst.candle.setData(barsArr.map(b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })));
    inst.vol.setData(ST.volOn
      ? barsArr.map(b => ({ time: b.time, value: b.volume || 0, color: b.close >= b.open ? pal.upVol : pal.downVol }))
      : []);

    const maVis = !!ST.maOn;
    const visChanged = inst._lastMaVis !== maVis;
    inst._lastMaVis = maVis;
    for (const m of inst.maSeries) {
      if (visChanged) m.series.applyOptions({ visible: maVis });
      m.series.setData(maVis ? (maMap?.[m.period] || []) : []);
    }

    if (ST.macdOn && macd) {
      inst.macd.hist.setData(macd.hist.map(h => ({ time: h.time, value: h.value, color: h.value >= 0 ? pal.macdUp : pal.macdDn })));
      inst.macd.diff.setData(macd.dif);
      inst.macd.dea.setData(macd.dea);
    } else {
      inst.macd.hist.setData([]);
      inst.macd.diff.setData([]);
      inst.macd.dea.setData([]);
    }

    const lastB = inst.bars.length ? inst.bars[inst.bars.length - 1] : null;
    inst.weekendPrim?.refresh?.();
    inst._dirtyFrame = false;
    inst._feedState = fs.incInfo ? {
      ...feedMeta,
      rawCache: fs.incInfo.cache,
      visStartIdx: fs.incInfo.visStartIdx,
      barCount: inst.bars.length,
      lastTime: lastB ? lastB.time : null,
      lastClose: lastB ? lastB.close : null,
      lastHigh: lastB ? lastB.high : null,
      lastLow: lastB ? lastB.low : null,
      lastVol: lastB ? lastB.volume : null,
      lastForming: !!(lastB && lastB.forming),
    } : null;
  }

  function _tryIncrementalUpdateChart(inst, fs, pal, feedMeta) {
    const prev = inst._feedState;
    const inc = fs.incInfo;
    if (!prev || !inc || inst._dirtyFrame) return false;
    if (prev.drill !== feedMeta.drill || prev.tf !== feedMeta.tf || prev.revealed !== feedMeta.revealed
        || prev.volOn !== feedMeta.volOn || prev.maOn !== feedMeta.maOn || prev.maKey !== feedMeta.maKey
        || prev.macdOn !== feedMeta.macdOn || prev.palKey !== feedMeta.palKey) {
      return false;
    }
    if (prev.rawCache !== inc.cache || prev.visStartIdx !== inc.visStartIdx) return false;

    const oldLen = prev.barCount;
    const newLen = inc.barCount;
    if (oldLen <= 0 || newLen < oldLen || newLen - oldLen > 6) return false;

    const clean = inc.cache.clean;
    const pushOrUpdate = visIdx => {
      const absIdx = inc.visStartIdx + visIdx;
      const isF = inc.hasForming && absIdx === inc.closedCount;
      const b = isF ? inc.formingBar : clean[absIdx];
      if (!b) return;
      if (visIdx < inst.bars.length) inst.bars[visIdx] = b;
      else inst.bars.push(b);

      inst.candle.update({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close });
      if (ST.volOn) {
        inst.vol.update({ time: b.time, value: b.volume || 0, color: b.close >= b.open ? pal.upVol : pal.downVol });
      }
      if (ST.maOn) {
        for (const m of inst.maSeries) {
          const pt = isF ? inc.formingMa?.[m.period] : inc.cache.sma[m.period]?.pts?.[absIdx];
          if (pt) m.series.update(pt);
        }
      }
      if (ST.macdOn) {
        let difPt = null;
        let deaPt = null;
        let histPt = null;
        if (isF && inc.formingMacd) {
          difPt = inc.formingMacd.dif;
          deaPt = inc.formingMacd.dea;
          histPt = inc.formingMacd.hist;
        } else if (inc.cache.macd) {
          difPt = inc.cache.macd.difPts[absIdx];
          deaPt = inc.cache.macd.deaPts[absIdx];
          histPt = inc.cache.macd.histPts[absIdx];
        }
        if (histPt) {
          inst.macd.hist.update({ time: histPt.time, value: histPt.value, color: histPt.value >= 0 ? pal.macdUp : pal.macdDn });
        }
        if (difPt) inst.macd.diff.update(difPt);
        if (deaPt) inst.macd.dea.update(deaPt);
      }
    };

    const lastAbs = inc.visStartIdx + newLen - 1;
    const curLast = (inc.hasForming && lastAbs === inc.closedCount) ? inc.formingBar : clean[lastAbs];
    if (!curLast) return false;

    if (newLen === oldLen) {
      if (prev.lastTime !== curLast.time) return false;
      if (prev.lastClose !== curLast.close || prev.lastHigh !== curLast.high
          || prev.lastLow !== curLast.low || prev.lastVol !== curLast.volume
          || prev.lastForming !== !!curLast.forming) {
        pushOrUpdate(oldLen - 1);
      }
    } else {
      // If previous bar was forming, refresh it once with its final closed OHLCV/MA/MACD
      if (prev.lastForming) pushOrUpdate(oldLen - 1);
      for (let v = oldLen; v < newLen; v++) pushOrUpdate(v);
    }

    prev.barCount = newLen;
    prev.lastTime = curLast.time;
    prev.lastClose = curLast.close;
    prev.lastHigh = curLast.high;
    prev.lastLow = curLast.low;
    prev.lastVol = curLast.volume;
    prev.lastForming = !!curLast.forming;
    inst.weekendPrim?.refresh?.();
    return true;
  }

  function flushDirtyVisibleCharts() {
    if (!ST.drill) return;
    const visSet = _getVisibleSymSet();
    const dirty = [];
    for (const sym of visSet) {
      const inst = ST.charts[sym];
      if (inst?.candle && inst._dirtyFrame) dirty.push(sym);
    }
    if (!dirty.length) return;
    const pal = chartPalette();
    const feedMeta = {
      drill: ST.drill,
      tf: ST.tf,
      revealed: ST.auditBlindSec != null ? false : !!ST.revealed,
      auditBlindSec: ST.auditBlindSec ?? null,
      volOn: !!ST.volOn,
      maOn: !!ST.maOn,
      maKey: ST.maPeriods.join(','),
      macdOn: !!ST.macdOn,
      palKey: `${pal.upVol}|${pal.downVol}|${pal.macdUp}|${pal.macdDn}`,
    };
    const effClock = ST.auditBlindSec != null ? ST.auditBlindSec : ST.cursorEndSec;
    const effRevealed = ST.auditBlindSec != null ? false : ST.revealed;
    const frame = C().buildMultiTfCausalFrame(ST.drill, effClock, {
      viewTf: ST.tf,
      maPeriods: ST.maPeriods,
      revealed: effRevealed,
      showDailyCtx: ST.showDailyCtx,
      includeMa: ST.maOn,
      includeMacd: ST.macdOn,
      includeSpark: false,
      visibleSymbols: dirty,
      withIncInfo: true,
      tailOnly: false,
    });
    if (ST.lastFrame) {
      for (const sym of dirty) {
        if (frame.perSym[sym]) ST.lastFrame.perSym[sym] = frame.perSym[sym];
      }
    } else {
      ST.lastFrame = frame;
    }
    ST.syncingRange = true;
    try {
      for (const sym of dirty) {
        const inst = ST.charts[sym];
        const fs = frame.perSym[sym];
        if (!inst?.candle || !fs) continue;
        if (inst._dirtyTimeAxis) updateTimeAxisMode([sym]);
        _applyFullSeriesToChart(inst, fs, pal, feedMeta);
        inst.needsRangeSync = true;
        renderPaneHeader(sym, fs, frame.anchorSym);
        renderPaneHud(sym);
      }
    } finally {
      ST.syncingRange = false;
    }
    renderPriceLinesAndDrawings(dirty);
    renderMarkers(dirty);
  }

  function renderFrame({ fitMode = 'none' } = {}) {
    if (!ST.drill) return;
    const pal = chartPalette();
    const visSet = _getVisibleSymSet();
    const effClock = ST.auditBlindSec != null ? ST.auditBlindSec : ST.cursorEndSec;
    const effRevealed = ST.auditBlindSec != null ? false : !!ST.revealed;
    const feedMeta = {
      drill: ST.drill,
      tf: ST.tf,
      revealed: effRevealed,
      auditBlindSec: ST.auditBlindSec ?? null,
      volOn: !!ST.volOn,
      maOn: !!ST.maOn,
      maKey: ST.maPeriods.join(','),
      macdOn: !!ST.macdOn,
      palKey: `${pal.upVol}|${pal.downVol}|${pal.macdUp}|${pal.macdDn}`,
    };

    // Use zero-copy tailOnly frame when all visible charts are already primed and eligible for incremental update
    let allVisCanInc = fitMode !== 'start' && fitMode !== 'reveal' && fitMode !== 'audit-blind' && ST.auditBlindSec == null;
    if (allVisCanInc) {
      for (const sym of visSet) {
        const inst = ST.charts[sym];
        const prev = inst?._feedState;
        if (!inst?.candle || inst._dirtyFrame || !prev
            || prev.drill !== feedMeta.drill || prev.tf !== feedMeta.tf || prev.revealed !== feedMeta.revealed
            || prev.auditBlindSec !== feedMeta.auditBlindSec
            || prev.volOn !== feedMeta.volOn || prev.maOn !== feedMeta.maOn || prev.maKey !== feedMeta.maKey
            || prev.macdOn !== feedMeta.macdOn || prev.palKey !== feedMeta.palKey) {
          allVisCanInc = false;
          break;
        }
      }
    }

    // Only compute prices for hidden symbols that have open positions (or when sparkline needs all symbols on desktop)
    let priceSyms = null;
    if (ST.isCompact) {
      priceSyms = new Set(visSet);
      const openPos = ST.portfolio?.positions;
      if (openPos && openPos.length) {
        for (const p of openPos) priceSyms.add(p.sym);
      }
    }

    const frame = C().buildMultiTfCausalFrame(ST.drill, effClock, {
      viewTf: ST.tf,
      maPeriods: ST.maPeriods,
      revealed: effRevealed,
      showDailyCtx: ST.showDailyCtx,
      includeMa: ST.maOn,
      includeMacd: ST.macdOn,
      includeSpark: !ST.isCompact,
      visibleSymbols: visSet,
      priceSymbols: priceSyms,
      withIncInfo: true,
      tailOnly: allVisCanInc,
    });
    ST.lastFrame = frame;

    ST.syncingRange = true;
    try {
      for (const sym of frame.symbols) {
        const inst = ST.charts[sym];
        const fs = frame.perSym[sym];
        if (!inst?.candle || !fs) continue;

        if (!visSet.has(sym)) {
          inst._dirtyFrame = true;
          continue;
        }

        const didInc = allVisCanInc && _tryIncrementalUpdateChart(inst, fs, pal, feedMeta);
        if (!didInc) {
          _applyFullSeriesToChart(inst, fs, pal, feedMeta);
        }

        const len = inst.bars.length;
        if (len > 0) {
          if (fitMode === 'audit-blind') {
            const span = ST.isCompact ? 55 : 75;
            try { inst.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, len - span), to: len + 12 }); } catch {}
          } else if (fitMode === 'start') {
            const visN = ST.symbols.length;
            const span = visN === 3 ? 85 : visN === 2 ? 105 : 130;
            try { inst.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, len - span), to: len + 8 }); } catch {}
          } else if (fitMode === 'reveal') {
            const from = Math.max(0, (fs.t0Idx >= 0 ? fs.t0Idx - fs.visStartIdx : 0) - 40);
            try { inst.chart.timeScale().setVisibleLogicalRange({ from, to: len + 6 }); } catch {}
          } else if (fitMode === 'follow') {
            try {
              const vr = inst.chart.timeScale().getVisibleLogicalRange();
              if (vr && Number.isFinite(vr.from) && Number.isFinite(vr.to)) {
                const width = Math.max(25, vr.to - vr.from);
                if (len > vr.to - 3) {
                  inst.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, len - width + 8), to: len + 8 });
                }
              }
            } catch {}
          }
        }
        renderPaneHeader(sym, fs, frame.anchorSym);
        renderPaneHud(sym);
      }
    } finally {
      ST.syncingRange = false;
    }

    renderPriceLinesAndDrawings(visSet);
    renderMarkers(visSet);
    renderTransport();
    if (ST.qo.open) qoDrawLines();
    if (ST.drawerOpen) renderDrawer();
    scheduleDraftSave();
    _refreshCryptoMirror();
    root.PosManager?.sync?.();
  }

  function _buildCryptoMirrorCtx() {
    if (!ST.drill || !ST.lastFrame) return null;
    const sym = ST.focusSym || ST.symbols[0];
    let fs = ST.lastFrame.perSym?.[sym];
    if (!fs) return null;
    const tf = ST.tf || ST.drill.baseTf || '1H';
    const TAIL = 220;
    const bars = [];
    const pushBar = b => {
      if (!b || !Number.isFinite(b.time) || !(b.close > 0)) return;
      bars.push([b.time, b.open, b.high, b.low, b.close, Number.isFinite(b.volume) ? b.volume : 0]);
    };

    if (Array.isArray(fs.causalBars) && fs.causalBars.length >= 4) {
      const start = Math.max(0, fs.causalBars.length - TAIL);
      for (let i = start; i < fs.causalBars.length; i++) pushBar(fs.causalBars[i]);
    } else if (Array.isArray(fs.candles) && fs.candles.length >= 4) {
      const start = Math.max(0, fs.candles.length - TAIL);
      for (let i = start; i < fs.candles.length; i++) pushBar(fs.candles[i]);
    } else if (fs.incInfo?.cache?.clean && Number.isFinite(fs.incInfo.closedCount)) {
      // 增量帧 tailOnly: true 时从严格因果缓存 clean[0..closedCount-1] + formingBar 切片，绝不触碰未来 K 线
      const clean = fs.incInfo.cache.clean;
      const closedCount = Math.min(clean.length, Math.max(0, fs.incInfo.closedCount));
      const forming = fs.incInfo.formingBar || null;
      const wantClosed = forming ? (TAIL - 1) : TAIL;
      const start = Math.max(0, closedCount - wantClosed);
      for (let i = start; i < closedCount; i++) pushBar(clean[i]);
      if (forming) pushBar(forming);
    } else if (typeof C === 'function' && typeof C()?.buildMultiTfCausalFrame === 'function') {
      // skippedFull 等兜底场景：按当前 cursorEndSec 重新构造严格因果全帧
      const rebuilt = C().buildMultiTfCausalFrame(ST.drill, ST.cursorEndSec, {
        viewTf: tf,
        visibleSymbols: [sym],
        includeMa: false,
        includeMacd: false,
        includeSpark: false,
        showDailyCtx: !!ST.showDailyCtx,
        tailOnly: false,
      });
      const rfs = rebuilt?.perSym?.[sym];
      const src = (Array.isArray(rfs?.causalBars) && rfs.causalBars.length) ? rfs.causalBars : (rfs?.candles || []);
      const start = Math.max(0, src.length - TAIL);
      for (let i = start; i < src.length; i++) pushBar(src[i]);
      if (rfs) fs = rfs;
    }

    if (bars.length < 4) return null;
    const lastBar = bars[bars.length - 1];
    const isBlind = ST.mode === 'blind' && !ST.revealed;
    return {
      mode: 'crypto',
      sym,
      tf,
      bars,
      barIdx: bars.length - 1,
      t0: fs.curBar?.time ?? lastBar[0],
      blind: isBlind,
      revealed: !isBlind,
      dailyCtx: fs.dailyCtx || null,
      rs20: Number.isFinite(fs.rsVsAnchor) ? fs.rsVsAnchor : null,
      sessionId: ST.archivedId || ST.startWallTs || null,
      sessionStart: Number.isFinite(ST.drill.startEndSec) ? ST.drill.startEndSec - ST.drill.baseTfSec : null,
      decisionCommitted: !!(ST.portfolio && (ST.portfolio.positions.length > 0 || ST.portfolio.closedTrades.length > 0)),
      autoRun: true,
    };
  }

  function _refreshCryptoMirror() {
    if (!ST.open || !root.MirrorDrawer?.isOpen?.()) return;
    const ctx = _buildCryptoMirrorCtx();
    if (ctx) root.MirrorDrawer.refresh(ctx);
  }

  async function openCryptoMirror() {
    const ctx = _buildCryptoMirrorCtx();
    if (!ctx) {
      root.showToast?.('⚠ 请先开始一局加密复盘后再打开历史镜像', 'warn', 2200);
      return;
    }
    try {
      if (typeof root.LazyFeatures?.ensure === 'function') await root.LazyFeatures.ensure('qbank');
      if (typeof root.MirrorDrawer?.openFromCryptoDrill === 'function') root.MirrorDrawer.openFromCryptoDrill(ctx);
      else root.MirrorDrawer?.open?.(ctx);
    } catch (e) {
      root.showToast?.(`⚠ 历史镜像加载失败：${e?.message || e}`, 'warn', 2400);
    }
  }

  function applyThemeToCharts() {
    if (!ST.open) return;
    const pal = chartPalette();
    for (const sym of Object.keys(ST.charts)) {
      const inst = ST.charts[sym];
      if (!inst?.chart) continue;
      inst._lastLinesSig = '';
      inst._lastMarkersSig = '';
      inst._dirtyFrame = true;
      MS.applyStandardChartTheme(inst.chart, inst.candle, inst.macd, pal, inst.maSeries);
    }
    if (ST.drill) renderFrame({ fitMode: 'none' });
  }

  // ==================== 移动端极简纯图模式与视口自适应 ====================

  let _coarseMql = null;
  let _cachedLayoutKey = '';
  let _cachedLayoutVal = null;

  function computeViewportLayout() {
    const w = window.innerWidth || document.documentElement.clientWidth || 1280;
    const h = window.innerHeight || document.documentElement.clientHeight || 800;
    if (_coarseMql === null) _coarseMql = window.matchMedia ? window.matchMedia('(pointer: coarse)') : false;
    const coarse = _coarseMql ? !!_coarseMql.matches : false;
    const key = `${w}|${h}|${coarse ? 1 : 0}|${ST.symbols.join(',')}|${ST.focusSym}|${ST.compareSym || ''}|${ST.zoomSym || ''}|${ST.mobileLayout}|${ST.layout2}|${ST.layout3}`;
    if (_cachedLayoutKey === key && _cachedLayoutVal) return _cachedLayoutVal;
    _cachedLayoutKey = key;
    _cachedLayoutVal = C().resolveCompactLayout({
      width: w,
      height: h,
      coarsePointer: coarse,
      symbols: ST.symbols,
      focusSym: ST.focusSym,
      compareSym: ST.compareSym,
      zoomSym: ST.zoomSym,
      mobileLayout: ST.mobileLayout,
      layout2: ST.layout2,
      layout3: ST.layout3,
    });
    return _cachedLayoutVal;
  }

  function captureVisibleRange() {
    const order = [ST.focusSym, ...ST.symbols.filter(s => s !== ST.focusSym)];
    for (const s of order) {
      const inst = ST.charts[s];
      if (!inst?.chart || !inst.hasSized || !inst.host?.clientWidth) continue;
      try {
        const r = inst.chart.timeScale().getVisibleLogicalRange();
        if (r && Number.isFinite(r.from) && Number.isFinite(r.to)) {
          ST.lastVisibleRange = r;
          return r;
        }
      } catch {}
    }
    return ST.lastVisibleRange || null;
  }

  function resizeVisibleCharts({ syncRange = false } = {}) {
    if (typeof requestAnimationFrame === 'undefined') return;
    requestAnimationFrame(() => {
      const refRange = captureVisibleRange();
      ST.syncingRange = true;
      try {
        for (const sym of Object.keys(ST.charts)) {
          const inst = ST.charts[sym];
          if (!inst?.chart || !inst.host) continue;
          const w = inst.host.clientWidth;
          const h = inst.host.clientHeight;
          if (w > 0 && h > 0) {
            const firstShow = !inst.hasSized;
            const needSync = firstShow || !!inst.needsRangeSync || !!syncRange;
            inst.hasSized = true;
            inst.needsRangeSync = false;
            try { inst.chart.resize(w, h); } catch {}
            if (needSync && inst.bars?.length > 0) {
              const len = inst.bars.length;
              const span = ST.isCompact ? 68 : 95;
              const range = (ST.syncZoom && refRange && Number.isFinite(refRange.from) && Number.isFinite(refRange.to))
                ? refRange
                : { from: Math.max(0, len - span), to: len + 6 };
              try { inst.chart.timeScale().setVisibleLogicalRange(range); } catch {}
            }
          }
        }
      } finally {
        ST.syncingRange = false;
      }
    });
  }

  function mountSetupControls(toMobileSheet) {
    const groups = [
      { id: 'cdGrpMode', mob: 'cdMobSecMode' },
      { id: 'cdGrpTf', mob: 'cdMobSecMode' },
      { id: 'cdGrpSym', mob: 'cdMobSecSym' },
      { id: 'cdBlindOpts', mob: 'cdMobSecDrill' },
      { id: 'cdFreeOpts', mob: 'cdMobSecDrill' },
      { id: 'cdNewDrillBtn', mob: 'cdMobSecDrill' },
      { id: 'cdGrpTools', mob: 'cdMobSecTools' },
      { id: 'cdMirrorBtn', mob: 'cdMobSecTools' },
      { id: 'cdCovPill', mob: 'cdMobSecStats' },
      { id: 'cdHistBtn', mob: 'cdMobSecStats' },
    ];
    if (toMobileSheet) {
      for (const g of groups) {
        const node = document.getElementById(g.id);
        const host = document.getElementById(g.mob);
        if (node && host && node.parentElement !== host) host.appendChild(node);
      }
      return;
    }
    const row1 = document.getElementById('cdTopRow1');
    const condPop = document.getElementById('cdCondPop');
    const condBody = document.getElementById('cdCondPopBody');
    const viewPop = document.getElementById('cdViewPop');
    const viewBody = document.getElementById('cdViewPopBody');
    const spacer = document.getElementById('cdTopRow1Spacer');
    const closeBtn = document.getElementById('cdCloseBtn');
    if (!row1) return;
    for (const id of ['cdGrpMode', 'cdGrpTf', 'cdGrpSym']) {
      const n = document.getElementById(id);
      if (n && condPop) row1.insertBefore(n, condPop);
    }
    for (const id of ['cdBlindOpts', 'cdFreeOpts']) {
      const n = document.getElementById(id);
      if (n && condBody && n.parentElement !== condBody) condBody.appendChild(n);
    }
    const newBtn = document.getElementById('cdNewDrillBtn');
    if (newBtn && spacer) row1.insertBefore(newBtn, spacer);
    const grpTools = document.getElementById('cdGrpTools');
    if (grpTools && viewBody && grpTools.parentElement !== viewBody) viewBody.appendChild(grpTools);
    const mirrorBtn = document.getElementById('cdMirrorBtn');
    if (mirrorBtn && closeBtn) row1.insertBefore(mirrorBtn, closeBtn);
    for (const id of ['cdCovPill', 'cdHistBtn']) {
      const n = document.getElementById(id);
      if (n && closeBtn) row1.insertBefore(n, closeBtn);
    }
    if (viewPop && mirrorBtn) row1.insertBefore(viewPop, mirrorBtn);
  }

  function syncMobBackdrop() {
    const bd = document.getElementById('cdMobBackdrop');
    const sheetActive = !!(ST.isCompact && (ST.mobSheet || ST.drawerOpen));
    document.body.classList.toggle('cd-sheet-open', sheetActive);
    if (!bd) return;
    bd.hidden = !sheetActive;
  }

  function closeMobSheets() {
    ST.mobSheet = null;
    const setupEl = document.getElementById('cdMobSetupSheet');
    const moreEl = document.getElementById('cdMobMoreSheet');
    if (setupEl) setupEl.hidden = true;
    if (moreEl) moreEl.hidden = true;
    document.getElementById('cdMobCfgBtn')?.classList.remove('is-active');
    document.getElementById('cdMobMoreBtn')?.classList.remove('is-active');
    syncMobBackdrop();
  }

  function openMobSheet(kind) {
    if (!ST.isCompact) return;
    if (ST.mobSheet === kind) { closeMobSheets(); return; }
    if (ST.drawerOpen) { ST.drawerOpen = false; renderDrawer(); }
    if (ST.qo.open) qoClose();
    ST.mobSheet = kind;
    const setupEl = document.getElementById('cdMobSetupSheet');
    const moreEl = document.getElementById('cdMobMoreSheet');
    if (setupEl) setupEl.hidden = kind !== 'setup';
    if (moreEl) moreEl.hidden = kind !== 'more';
    document.getElementById('cdMobCfgBtn')?.classList.toggle('is-active', kind === 'setup');
    document.getElementById('cdMobMoreBtn')?.classList.toggle('is-active', kind === 'more');
    if (kind === 'more') renderMobMoreSheet();
    else renderMobChrome();
    syncMobBackdrop();
  }

  function renderMobMoreSheet() {
    const sheet = document.getElementById('cdMobMoreSheet');
    if (!sheet) return;
    const d = ST.drill;
    const f = ST.lastFrame;
    const inRun = !!d && !(ST.mode === 'blind' && ST.revealed);
    const openPos = ST.portfolio?.positions || [];
    const posCnt = openPos.length;
    const trCnt = ST.portfolio?.closedTrades?.length || 0;
    const prices = {};
    if (f) for (const s of f.symbols) prices[s] = f.perSym[s]?.curBar?.close;
    const eqInfo = ST.portfolio && f ? ST.portfolio.equityAt(prices) : null;
    const eqPct = eqInfo ? ((eqInfo.eq - ST.portfolio.capital0) / ST.portfolio.capital0) * 100 : 0;
    const canBeList = openPos.filter(p => C().posBeState(p, prices[p.sym]).canBe);
    const readyList = openPos.filter(p => C().posBeState(p, prices[p.sym]).ready);
    const curBarT = f?.perSym?.[ST.focusSym]?.curBar?.time ?? null;
    const curMark = d ? ST.marks.find(m => m.sym === ST.focusSym && (m.clockEndSec === ST.cursorEndSec || (curBarT != null && m.time === curBarT))) : null;
    const playing = !!ST.playTimer;

    const tile = (act, ico, lbl, opts = {}) =>
      `<button type="button" class="cd-m-tile${opts.on ? ' is-on' : ''}${opts.ready ? ' is-ready' : ''}${opts.danger ? ' is-danger' : ''}" data-cd-mact="${act}"${opts.disabled ? ' disabled' : ''}><span class="cd-m-ico">${ico}</span><span>${esc(lbl)}</span></button>`;

    const subText = eqInfo
      ? `净值 ${Math.round(eqInfo.eq).toLocaleString('en-US')}U (${fmtPct(eqPct)})`
      : '复盘工具';

    sheet.innerHTML = `
      <div class="cd-sheet-handle" data-cd-sheet-close><span></span></div>
      <div class="cd-sheet-head">
        <b>快捷操作</b>
        <span class="cd-sheet-eq tnum">${esc(subText)}</span>
        <button type="button" class="cd-mini-btn cd-sheet-x" data-cd-sheet-close>完成</button>
      </div>
      <div class="cd-m-grid">
        ${tile('play', playing ? '⏸' : '▶', playing ? '暂停播放' : '自动播放', { on: playing, disabled: !inRun })}
        ${tile('speed', '⏩', `倍速 ${ST.playSpeed}x`, { disabled: !inRun })}
        ${tile('positions', '💼', `持仓 (${posCnt}/${trCnt})`, { on: posCnt > 0 })}
        ${posCnt > 0 && inRun ? tile('be', '🛡', canBeList.length > 1 ? `推保本 (${canBeList.length})` : '一键推保本', { ready: readyList.length > 0, disabled: canBeList.length === 0 }) : ''}
        ${tile('signal', '⚡', '标记信号K', { on: curMark?.kind === 'signal', disabled: !d })}
        ${tile('watch', '👁', '标记观察', { on: curMark?.kind === 'watch', disabled: !d })}
        ${tile('hline', '―', '水平线', { on: ST.drawTool === 'hline', disabled: !d })}
        ${tile('trend', '╱', '趋势线', { on: ST.drawTool === 'trend', disabled: !d })}
        ${tile('fib', '≡', '斐波那契', { on: ST.drawTool === 'fib', disabled: !d })}
        ${tile('poly', '⌇', '折线', { on: ST.drawTool === 'poly', disabled: !d })}
        ${countAllDrawings() > 0 ? tile('cleardraw', '🗑', `清线 (${countAllDrawings()})`, { danger: true }) : ''}
        ${ST.mode === 'free' && d ? tile('extend', '➕', '续载+200根') : ''}
        ${tile('history', '📊', `战绩 (${getCryptoHistory().length})`)}
        ${tile('mirror', '🪞', '历史镜像', { disabled: !d })}
        ${tile('coverage', '◷', '历史覆盖')}
        ${ST.mode === 'blind' && d && !ST.revealed ? tile('reveal', '👁', '提前揭示') : ''}
        ${ST.mode === 'blind' && d && !ST.revealed ? tile('quit', '🏳', '放弃换题', { danger: true }) : ''}
        ${ST.mode === 'blind' && d && ST.revealed ? tile('again', '🔄', '下一题', { on: true }) : ''}
      </div>`;
  }

  function renderMobChrome() {
    if (!ST.isCompact) return;
    const d = ST.drill;
    const f = ST.lastFrame;
    const inRun = !!d && !(ST.mode === 'blind' && ST.revealed);
    const openPos = ST.portfolio?.positions || [];
    const posSyms = new Set(openPos.map(p => p.sym));
    const lay = computeViewportLayout();
    const effLay = lay.mobileLayout || 'single';
    const visSet = new Set(lay.visibleSymbols || [ST.focusSym]);

    // 1) 顶部极简品种切换（仅当品种/焦点/布局/持仓状态变更时重建 DOM）
    const symsHost = document.getElementById('cdMobSyms');
    if (symsHost) {
      const symsSig = `${ST.symbols.join(',')}|${ST.focusSym}|${effLay}|${lay.compareSym || ''}|${ST.anonSyms ? 1 : 0}|${[...posSyms].sort().join(',')}`;
      if (ST._mobSymsSig !== symsSig) {
        ST._mobSymsSig = symsSig;
        if (ST.symbols.length <= 1) {
          const s = ST.symbols[0];
          const col = C().SYMBOLS[s]?.color || '#3b82f6';
          symsHost.innerHTML = `<span class="cd-ms-one"><i class="cd-sym-dot" style="background:${col}"></i><b>${esc(displaySymLabel(s))}</b>${posSyms.has(s) ? '<i class="cd-ms-posdot"></i>' : ''}</span>`;
        } else {
          symsHost.innerHTML = ST.symbols.map(s => {
            const col = C().SYMBOLS[s]?.color || '#3b82f6';
            const active = s === ST.focusSym;
            const isCompare = effLay === 'dual' && visSet.has(s) && !active;
            return `<button type="button" class="cd-ms-tab${active ? ' is-active' : ''}${isCompare ? ' is-compare' : ''}${posSyms.has(s) ? ' has-pos' : ''}" data-mob-sym="${s}"><i class="cd-sym-dot" style="background:${col}"></i><span>${esc(displaySymLabel(s))}</span>${posSyms.has(s) ? '<i class="cd-ms-posdot"></i>' : ''}</button>`;
          }).join('');
        }
      }
    }

    const mobTfBtn = document.getElementById('cdMobTfBtn');
    if (mobTfBtn) {
      const isAux = !!(d && d.baseTf && ST.tf !== d.baseTf);
      const tfSig = `${ST.tf}|${isAux ? 1 : 0}|${ST.tfSwitching ? 1 : 0}`;
      if (ST._mobTfSig !== tfSig) {
        ST._mobTfSig = tfSig;
        const lbl = mobTfBtn.querySelector('.cd-mob-tf-lbl');
        if (lbl) lbl.textContent = ST.tf;
        mobTfBtn.classList.toggle('is-aux', isAux);
        mobTfBtn.classList.toggle('is-loading', !!ST.tfSwitching);
        mobTfBtn.title = isAux
          ? `当前查看辅助级别 ${ST.tf}（主周期 ${d.baseTf}）· 点击快捷切换 15m / 1H / 4H`
          : `当前级别 ${ST.tf} · 点击快捷切换 15m / 1H / 4H`;
        mobTfBtn.setAttribute('aria-label', `当前级别 ${ST.tf}，点击切换 K 线级别`);
      }
    }

    let cachedEq = null;
    const getEq = () => {
      if (cachedEq !== null) return cachedEq;
      if (!ST.portfolio || !f) return (cachedEq = false);
      const prices = {};
      for (const s of f.symbols) prices[s] = f.perSym[s]?.curBar?.close;
      const { eq } = ST.portfolio.equityAt(prices);
      const pct = ((eq - ST.portfolio.capital0) / ST.portfolio.capital0) * 100;
      return (cachedEq = { eq, pct });
    };

    const statusEl = document.getElementById('cdMobStatus');
    if (statusEl) {
      const step = f ? f.step : (d ? getBaseStep(d, ST.cursorEndSec) : 0);
      const maxS = f ? f.maxStep : (d ? d.forward : ST.forward);
      let extra = '';
      const eqInfo = getEq();
      if (eqInfo) {
        if (Math.abs(eqInfo.pct) >= 0.05) {
          extra = ` <b class="${eqInfo.pct >= 0 ? 'cd-up' : 'cd-dn'}">${fmtPct(eqInfo.pct, true, 1)}</b>`;
        } else if (openPos.length > 0) {
          extra = ` <b class="cd-ms-cnt">仓${openPos.length}</b>`;
        }
      }
      const Wk = MS.Weekend;
      const viewTfSec = f?.tfSec || C().TF_SEC[ST.tf] || d?.baseTfSec || C().H1_SEC;
      const focusBars = ST.charts[ST.focusSym]?.bars;
      const focusLast = focusBars?.length ? focusBars[focusBars.length - 1] : null;
      const wkRem = (d && focusLast && Wk?.isEnabled?.())
        ? Wk.formatReminder(focusLast.time, viewTfSec, { forming: !ST.revealed && !!focusLast.forming, clockEndSec: ST.revealed ? null : ST.cursorEndSec })
        : null;
      const wkHtml = wkRem ? ` <span class="cd-wknd-mob" title="${esc(wkRem.title)}">🌙周末</span>` : '';
      const nextHtml = `T+${step}/${maxS}${extra}${wkHtml}`;
      if (ST._mobStatusHtml !== nextHtml) {
        ST._mobStatusHtml = nextHtml;
        statusEl.innerHTML = nextHtml;
      }
    }

    const multiBtn = document.getElementById('cdMobMultiBtn');
    if (multiBtn) {
      const multiSig = `${ST.symbols.length}|${effLay}`;
      if (ST._mobMultiSig !== multiSig) {
        ST._mobMultiSig = multiSig;
        multiBtn.hidden = ST.symbols.length <= 1;
        multiBtn.classList.toggle('is-active', effLay !== 'single');
        multiBtn.textContent = effLay === 'dual' ? '2图' : effLay === 'all' ? '3图' : '1图';
        const nextLay = C().nextMobileLayout(effLay, ST.symbols.length);
        multiBtn.title = nextLay === 'dual' ? '切换双图同屏对比' : nextLay === 'all' ? '切换三图同屏' : '切回单图专注';
        multiBtn.setAttribute('aria-pressed', effLay !== 'single' ? 'true' : 'false');
      }
    }

    // 2) 设置抽屉内账户净值摘要（仅在设置抽屉打开时更新）
    if (ST.mobSheet === 'setup') {
      const setupEq = document.getElementById('cdMobSetupEq');
      const eqInfo = getEq();
      if (setupEq && eqInfo) {
        setupEq.innerHTML = `${fmtInt(eqInfo.eq)}U <b class="${eqInfo.pct >= 0 ? 'cd-up' : 'cd-dn'}">${fmtPct(eqInfo.pct, true, 1)}</b>`;
      }
    }

    // 3) 画线中提示条
    const drawBar = document.getElementById('cdMobDrawBar');
    if (drawBar) {
      const hideDraw = !ST.drawTool;
      if (drawBar.hidden !== hideDraw) drawBar.hidden = hideDraw;
      if (!hideDraw) {
        const lbl = document.getElementById('cdMobDrawLbl');
        const toolName = MS.DRAW_TOOL_LABEL?.[ST.drawTool] || ST.drawTool;
        if (lbl) lbl.textContent = `✏️ ${toolName}模式：在图表落点（双击结束折线）`;
        const clr = document.getElementById('cdMobDrawClear');
        if (clr) clr.hidden = countAllDrawings() === 0;
      }
    }

    // 4) 底部拇指栏：单手品种快切按钮 + 交易/步进状态
    const isRevealedBlind = ST.mode === 'blind' && !!d && ST.revealed;
    const symB = document.getElementById('cdMobSymBtn');
    const longB = document.getElementById('cdMobLong');
    const shortB = document.getElementById('cdMobShort');
    const nextB = document.getElementById('cdMobNext');
    const next5B = document.getElementById('cdMobNext5');
    const revHistB = document.getElementById('cdMobRevHist');
    const revAgainB = document.getElementById('cdMobRevAgain');
    const moreB = document.getElementById('cdMobMoreBtn');

    if (symB) {
      const hasOtherPos = openPos.some(p => p.sym !== ST.focusSym);
      const symBSig = `${ST.symbols.length}|${ST.focusSym}|${ST.anonSyms ? 1 : 0}|${hasOtherPos ? 1 : 0}`;
      if (ST._mobSymBSig !== symBSig) {
        ST._mobSymBSig = symBSig;
        symB.hidden = ST.symbols.length <= 1;
        if (ST.symbols.length > 1) {
          const col = C().SYMBOLS[ST.focusSym]?.color || '#3b82f6';
          const lbl = displaySymLabel(ST.focusSym);
          symB.innerHTML = `<i class="cd-sym-dot" style="background:${col}"></i><span class="cd-mt-sym-lbl">${esc(lbl)}</span><span class="cd-mt-swap" aria-hidden="true">⇄</span>`;
          symB.classList.toggle('has-other-pos', hasOtherPos);
          symB.title = `当前 ${lbl} · 单手点击轮切品种`;
        }
      }
    }
    const ctrlSig = `${isRevealedBlind ? 1 : 0}|${inRun ? 1 : 0}|${ST.playTimer ? 1 : 0}|${ST.drawTool ? 1 : 0}|${openPos.length > 0 ? 1 : 0}`;
    if (ST._mobCtrlSig !== ctrlSig) {
      ST._mobCtrlSig = ctrlSig;
      if (longB) { longB.hidden = isRevealedBlind; longB.disabled = !inRun; }
      if (shortB) { shortB.hidden = isRevealedBlind; shortB.disabled = !inRun; }
      if (nextB) {
        nextB.hidden = isRevealedBlind;
        nextB.disabled = !inRun;
        nextB.textContent = ST.playTimer ? '⏸ 暂停' : '▶ 下一根';
        nextB.classList.toggle('is-playing', !!ST.playTimer);
      }
      if (next5B) { next5B.hidden = isRevealedBlind; next5B.disabled = !inRun; }
      if (revHistB) revHistB.hidden = !isRevealedBlind;
      if (revAgainB) revAgainB.hidden = !isRevealedBlind;
      if (moreB) {
        const hasDot = !!ST.playTimer || !!ST.drawTool || openPos.length > 0;
        moreB.classList.toggle('has-dot', hasDot);
      }
    }

    if (ST.mobSheet === 'more') renderMobMoreSheet();
  }

  function syncViewportMode(force = false) {
    const modal = document.getElementById('cryptoDrillModal');
    if (!modal) return;
    const lay = computeViewportLayout();
    const changed = force || lay.isCompact !== ST.isCompact || lay.isLandscape !== ST.isLandscape;
    ST.isCompact = lay.isCompact;
    ST.isLandscape = lay.isLandscape;
    ST.isSinglePane = lay.singlePane;
    modal.classList.toggle('is-compact', lay.isCompact);
    modal.classList.toggle('is-landscape', lay.isLandscape);
    modal.classList.toggle('is-single', lay.singlePane);
    modal.classList.toggle('is-dual', lay.isCompact && lay.mobileLayout === 'dual');
    const mobBar = document.getElementById('cdMobBar');
    if (mobBar) mobBar.hidden = !lay.isCompact;
    const mobThumb = document.getElementById('cdMobThumb');
    if (mobThumb) mobThumb.hidden = !lay.isCompact;

    if (changed) {
      mountSetupControls(lay.isCompact);
      if (!lay.isCompact && ST.mobSheet) closeMobSheets();
      captureVisibleRange();
      applyStageGridClasses();
      renderHeader();
      renderTransport();
      for (const s of Object.keys(ST.charts)) renderPaneHud(s);
      if (ST.qo.open) qoRender();
      if (ST.drawerOpen) renderDrawer();
      syncMobBackdrop();
      resizeVisibleCharts({ syncRange: true });
    } else {
      applyStageGridClasses();
    }
  }

  // ==================== 局部 UI 渲染 ====================

  function syncQuickOrderSym(sym) {
    if (!ST.qo.open || ST.qo.sym === sym) return;
    ST.qo.sym = sym;
    ST.qo.entry = null;
    ST.qo.tp = null;
    ST.qo.stopMethod = 'bar';
    ST.qo.stopPicked = true;
    ST.qo.err = '';
    qoRecalc(true);
    qoRender();
  }

  function setFocusSym(sym) {
    if (!ST.symbols.includes(sym)) return;
    const prevFocus = ST.focusSym;
    const changed = prevFocus !== sym;
    if (ST.isCompact && ST.mobileLayout === 'dual' && changed && ST.symbols.length >= 2) {
      // 双图模式下：若点击另一在屏图则保持原配对只切焦点；若点击隐藏的第3品种则保留原焦点作对比并拉入新图
      ST.compareSym = prevFocus;
    }
    ST.focusSym = sym;
    document.querySelectorAll('#cdStage .cd-pane').forEach(el => {
      el.classList.toggle('is-focus', el.dataset.sym === sym);
    });
    if (ST.isCompact || (ST.symbols.length === 3 && ST.layout3 === 'focus')) {
      captureVisibleRange();
      applyStageGridClasses();
      if (ST.isCompact) {
        resizeVisibleCharts({ syncRange: true });
        if (ST.mobileLayout === 'all' && changed) {
          document.querySelector(`#cdStage .cd-pane[data-sym="${sym}"]`)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
        }
      }
    }
    if (changed) syncQuickOrderSym(sym);
    renderTransport();
    if (changed) _refreshCryptoMirror();
  }

  function swapDualPane(slotSym) {
    if (!ST.isCompact || ST.mobileLayout !== 'dual' || ST.symbols.length < 3) return;
    captureVisibleRange();
    const next = C().swapDualPaneSymbol(ST.symbols, ST.focusSym, ST.compareSym, slotSym);
    const focusChanged = next.focusSym !== ST.focusSym;
    ST.focusSym = next.focusSym;
    ST.compareSym = next.compareSym;
    applyStageGridClasses();
    if (focusChanged) syncQuickOrderSym(ST.focusSym);
    renderHeader();
    renderTransport();
    resizeVisibleCharts({ syncRange: true });
  }

  function toggleZoomSym(sym) {
    if (ST.isCompact) {
      captureVisibleRange();
      if (ST.mobileLayout !== 'single') {
        ST.focusSym = sym;
        ST.mobileLayout = 'single';
        ST.zoomSym = null;
      } else if (ST.symbols.length > 1) {
        ST.mobileLayout = 'dual';
        ST.zoomSym = null;
      }
      applyStageGridClasses();
      renderHeader();
      renderTransport();
      resizeVisibleCharts({ syncRange: true });
      return;
    }
    ST.zoomSym = ST.zoomSym === sym ? null : sym;
    if (ST.zoomSym) ST.focusSym = ST.zoomSym;
    applyStageGridClasses();
    renderTransport();
  }

  function applyStageGridClasses() {
    const stage = document.getElementById('cdStage');
    if (!stage) return;
    const lay = computeViewportLayout();
    ST.isSinglePane = lay.singlePane;
    if (lay.isCompact && lay.compareSym) ST.compareSym = lay.compareSym;
    const modal = document.getElementById('cryptoDrillModal');
    if (modal) {
      modal.classList.toggle('is-single', lay.singlePane);
      modal.classList.toggle('is-dual', lay.isCompact && lay.mobileLayout === 'dual');
    }

    stage.classList.remove('cd-grid-1', 'cd-grid-2-col', 'cd-grid-2-row', 'cd-grid-3-col', 'cd-grid-3-focus', 'cd-grid-zoom', 'cd-grid-mob-stack');
    stage.classList.add(lay.gridClass);

    const visSet = new Set(lay.visibleSymbols);
    ST._visibleSymSet = visSet;
    const n = ST.symbols.length;
    const showDualSwap = lay.isCompact && lay.mobileLayout === 'dual' && n >= 3;
    let hasNewlyVisibleDirty = false;
    stage.querySelectorAll('.cd-pane').forEach(el => {
      const s = el.dataset.sym;
      const wasHidden = el.hidden;
      const nextHidden = !visSet.has(s);
      el.hidden = nextHidden;
      if (nextHidden && ST.charts[s]) {
        hidePaneDistTag(ST.charts[s]);
      }
      if (wasHidden && !nextHidden && ST.charts[s]) {
        ST.charts[s].needsRangeSync = true;
        if (ST.charts[s]._dirtyFrame) hasNewlyVisibleDirty = true;
      }
      const activeIdx = ST.symbols.indexOf(s);
      const kbdEl = el.querySelector('.cd-idx-kbd');
      if (kbdEl && activeIdx >= 0) {
        kbdEl.textContent = String(activeIdx + 1);
        kbdEl.title = `按 ${activeIdx + 1} 聚焦此品种`;
      }
      el.classList.toggle('is-focus', s === ST.focusSym);
      el.classList.toggle('is-main-slot', !lay.isCompact && n === 3 && ST.layout3 === 'focus' && s === ST.focusSym);
      const swapBtn = el.querySelector('.cd-swap-btn');
      if (swapBtn) swapBtn.hidden = !showDualSwap;
      const zBtn = el.querySelector('.cd-zoom-btn');
      if (zBtn) zBtn.textContent = (!lay.isCompact && ST.zoomSym === s) ? '↩ 还原' : '⛶';
    });
    if (hasNewlyVisibleDirty) flushDirtyVisibleCharts();
  }

  function buildPaneHtml(sym, idx) {
    const meta = C().SYMBOLS[sym];
    return `
      <section class="cd-pane${sym === ST.focusSym ? ' is-focus' : ''}" data-sym="${sym}">
        <div class="cd-pane-head" data-pane-head="${sym}">
          <div class="cd-ph-left">
            <span class="cd-idx-kbd" title="按 ${idx + 1} 聚焦此品种">${idx + 1}</span>
            <span class="cd-sym-dot" style="background:${meta.color}"></span>
            <b class="cd-sym-name" id="cdSymName_${sym}">${esc(displaySymLabel(sym))}</b>
            <span class="cd-ph-px tnum" id="cdPx_${sym}">—</span>
            <span class="cd-ph-forming" id="cdForm_${sym}" hidden>未收盘</span>
            <span class="cd-ph-chg tnum" id="cdChg_${sym}"></span>
            <span class="cd-ph-rs tnum" id="cdRs_${sym}"></span>
            <span class="cd-ph-1d" id="cd1d_${sym}"></span>
          </div>
          <div class="cd-ph-right">
            <span class="cd-ph-pos" id="cdPos_${sym}"></span>
            <button type="button" class="cd-mini-btn cd-swap-btn" data-swap="${sym}" title="切换此窗格对比品种" hidden>⇄</button>
            <button type="button" class="cd-mini-btn cd-zoom-btn" data-zoom="${sym}" title="放大单图 / 恢复多图 (快捷键 F 或双击标题)">⛶</button>
          </div>
        </div>
        <div class="cd-chart-wrap">
          <div class="cd-chart-hud tnum" id="cdHud_${sym}"></div>
          <div class="cd-stop-drag-badge tnum" id="cdStopDragBadge_${sym}" hidden></div>
          <div class="dist-tag cd-dist-tag" id="cdDist_${sym}" aria-hidden="true"></div>
          <div class="cd-chart-host" id="cdChart_${sym}"></div>
        </div>
      </section>`;
  }

  function bindPaneElement(el) {
    if (!el || el._cdBound) return;
    el._cdBound = true;
    el.addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return;
      setFocusSym(el.dataset.sym);
    });
    const head = el.querySelector('[data-pane-head]');
    if (head) {
      head.addEventListener('dblclick', e => {
        if (e.target.closest('button')) return;
        toggleZoomSym(head.dataset.paneHead);
      });
    }
    const swapBtn = el.querySelector('[data-swap]');
    if (swapBtn) {
      swapBtn.addEventListener('click', e => {
        e.stopPropagation();
        swapDualPane(swapBtn.dataset.swap);
      });
    }
    const zoomBtn = el.querySelector('[data-zoom]');
    if (zoomBtn) {
      zoomBtn.addEventListener('click', e => {
        e.stopPropagation();
        toggleZoomSym(zoomBtn.dataset.zoom);
      });
    }
  }

  function ensurePaneMounted(sym) {
    const stage = document.getElementById('cdStage');
    if (!stage) return null;
    const existing = stage.querySelector(`.cd-pane[data-sym="${sym}"]`);
    if (existing) return existing;
    const order = C().SYMBOL_ORDER || ['BTC', 'ETH', 'SOL'];
    const targetRank = order.indexOf(sym);
    const tpl = document.createElement('template');
    tpl.innerHTML = buildPaneHtml(sym, Math.max(0, ST.symbols.indexOf(sym))).trim();
    const node = tpl.content.firstElementChild;
    if (!node) return null;
    let insertBeforeEl = null;
    for (const child of stage.querySelectorAll('.cd-pane')) {
      const rank = order.indexOf(child.dataset.sym);
      if (rank > targetRank) { insertBeforeEl = child; break; }
    }
    stage.insertBefore(node, insertBeforeEl);
    bindPaneElement(node);
    return node;
  }

  function renderStageLayout() {
    const stage = document.getElementById('cdStage');
    if (!stage) return;
    const syms = ST.drill ? ST.drill.symbols : ST.symbols;
    stage.innerHTML = syms.map((sym, idx) => buildPaneHtml(sym, idx)).join('');
    stage.querySelectorAll('.cd-pane').forEach(bindPaneElement);
    applyStageGridClasses();
  }

  const _attachingSyms = new Set();

  // 局中无感增删品种：已加载品种仅做收回/展开（0 网络请求、不丢步数与持仓）；未预载品种按当前时间轴单独补拉并叠加
  async function toggleDrillSymbol(sym) {
    const has = ST.symbols.includes(sym);
    if (has && ST.symbols.length <= 1) {
      root.showToast?.('至少需要保留 1 个交易品种', 'info', 1600);
      return;
    }

    const next = has
      ? ST.symbols.filter(x => x !== sym)
      : C().normalizeSelectedSymbols([...ST.symbols, sym]);

    // 尚未出题时仅更新偏好与顶栏状态
    if (!ST.drill) {
      ST.symbols = next;
      if (!next.includes(ST.focusSym)) ST.focusSym = next[0];
      if (ST.compareSym && (!next.includes(ST.compareSym) || ST.compareSym === ST.focusSym)) ST.compareSym = null;
      if (ST.zoomSym && !next.includes(ST.zoomSym)) ST.zoomSym = null;
      savePrefs();
      renderHeader();
      return;
    }

    const baseTf = ST.drill.baseTf || ST.drill.tf;
    const alreadyLoaded = !!ST.drill.aligned?.[sym] || !!ST.drill.tfStore?.[baseTf]?.barsBySym?.[sym]?.length;
    if (has || alreadyLoaded) {
      captureVisibleRange();
      const prevFocus = ST.focusSym;
      ST.symbols = next;
      if (!next.includes(ST.focusSym)) ST.focusSym = next[0];
      if (ST.compareSym && (!next.includes(ST.compareSym) || ST.compareSym === ST.focusSym)) ST.compareSym = null;
      if (ST.zoomSym && !next.includes(ST.zoomSym)) ST.zoomSym = null;
      if (next.length <= 1) ST.mobileLayout = 'single';
      else if (next.length === 2 && ST.mobileLayout === 'all') ST.mobileLayout = 'dual';

      if (!has && !ST.charts[sym]) {
        ensurePaneMounted(sym);
        mountSingleChart(sym, chartPalette());
      }
      savePrefs();
      applyStageGridClasses();
      if (ST.lastFrame) {
        const anchorSym = ST.symbols.includes(ST.lastFrame.anchorSym) ? ST.lastFrame.anchorSym : ST.symbols[0];
        for (const s of ST.symbols) {
          const fs = ST.lastFrame.perSym?.[s];
          if (fs) renderPaneHeader(s, fs, anchorSym);
        }
      }
      if (ST.focusSym !== prevFocus) syncQuickOrderSym(ST.focusSym);
      renderHeader();
      renderTransport();
      resizeVisibleCharts({ syncRange: true });
      return;
    }

    // 展开一个本局尚未拉取过的品种：按当前局时间轴单独拉取并叠加，不中断/重置当前复盘
    if (_attachingSyms.has(sym)) return;
    const drillRef = ST.drill;
    const tl = drillRef.timeline || [];
    if (!tl.length) return;

    const minAvail = C().effectiveInceptionSec([sym]);
    if (tl[0] < minAvail - 2 * C().DAY_SEC) {
      root.showToast?.(`当前局日期早于 ${sym} 上线时间，无法叠加 ${sym} 图表`, 'info', 2600);
      return;
    }

    _attachingSyms.add(sym);
    root.showToast?.(`正在为当前局加载 ${sym} 对齐 K 线…`, 'info', 2200);
    try {
      const bTf = drillRef.baseTf || drillRef.tf;
      const bTfSec = drillRef.baseTfSec || drillRef.tfSec || C().TF_SEC[bTf] || C().H1_SEC;
      const chunkStart = tl[0] - 4 * bTfSec;
      const chunkEnd = tl[tl.length - 1] + 4 * bTfSec;
      const [dailyMap, chunkRes] = await Promise.all([
        ensureDailyForSymbols([sym]),
        fetchChunkCached(sym, bTf, chunkStart, chunkEnd),
      ]);
      // 若等待期间用户已切换或新开了一局，直接放弃写入
      if (ST.drill !== drillRef) return;

      const alignedRes = C().alignSymbolOntoTimeline(chunkRes?.bars, tl);
      if (!alignedRes.ok) {
        root.showToast?.(`⚠ ${sym} ${alignedRes.reason || '数据不足，无法与当前局对齐'}`, 'warn', 2600);
        return;
      }

      drillRef.aligned[sym] = alignedRes.bars;
      const baseBucket = getTfBucket(drillRef, bTf);
      recordBucketBars(baseBucket, sym, alignedRes.bars, tl[0], tl[tl.length - 1] + bTfSec);
      if (!drillRef.t0CloseBySym) drillRef.t0CloseBySym = Object.create(null);
      drillRef.t0CloseBySym[sym] = alignedRes.bars[drillRef.startIdx]?.close ?? alignedRes.bars[0]?.close ?? 0;
      if (dailyMap?.[sym]) {
        if (!drillRef.dailyBySym) drillRef.dailyBySym = {};
        drillRef.dailyBySym[sym] = dailyMap[sym];
      }
      drillRef.symbols = C().normalizeSelectedSymbols([...drillRef.symbols, sym]);

      // 若当前正查看非主周期，顺带补齐该品种在当前查看周期的数据
      if (ST.tf && ST.tf !== bTf) {
        await ensureTfCoverage(drillRef, ST.tf, ST.cursorEndSec, { revealed: ST.revealed });
        if (ST.drill !== drillRef) return;
      }
      if (ST.revealed && drillRef.endCloseBySym) {
        const endBars = C().synthesizeCausalTfSeries(drillRef.tfStore, sym, ST.tf || bTf, ST.cursorEndSec);
        if (endBars.length) drillRef.endCloseBySym[sym] = endBars[endBars.length - 1].close;
      }

      captureVisibleRange();
      ST.symbols = C().normalizeSelectedSymbols([...ST.symbols, sym]);
      if (ST.symbols.length === 2 && ST.mobileLayout === 'all') ST.mobileLayout = 'dual';
      ensurePaneMounted(sym);
      mountSingleChart(sym, chartPalette());
      savePrefs();
      applyStageGridClasses();
      renderFrame({ fitMode: 'none' });
      renderHeader();
      if (ST.revealed) renderRevealBanner();
      resizeVisibleCharts({ syncRange: true });
      root.showToast?.(`✓ 已叠加 ${sym} 图表（当前步数与持仓已保留）`, 'ok', 2000);
    } catch (err) {
      root.showToast?.(`⚠ 加载 ${sym} 失败：${err?.message || err}`, 'warn', 2600);
    } finally {
      _attachingSyms.delete(sym);
    }
  }

  function _getPaneHeaderRefs(inst, sym) {
    if (inst?._hdrRefs && inst._hdrRefs.nameEl?.isConnected) return inst._hdrRefs;
    const posEl = document.getElementById(`cdPos_${sym}`);
    if (posEl && !posEl._cdDelegated) {
      posEl._cdDelegated = true;
      posEl.addEventListener('click', e => {
        const beB = e.target.closest('[data-pos-be]');
        if (beB) { e.stopPropagation(); quickBeOne(Number(beB.dataset.posBe)); return; }
        const halfB = e.target.closest('[data-pos-half]');
        if (halfB) { e.stopPropagation(); quickCloseOne(Number(halfB.dataset.posHalf), 0.5, '快捷减半'); return; }
        const closeB = e.target.closest('[data-pos-close]');
        if (closeB) { e.stopPropagation(); quickCloseOne(Number(closeB.dataset.posClose), 1, '快捷全平'); }
      });
    }
    const refs = {
      nameEl: document.getElementById(`cdSymName_${sym}`),
      pxEl: document.getElementById(`cdPx_${sym}`),
      formEl: document.getElementById(`cdForm_${sym}`),
      chgEl: document.getElementById(`cdChg_${sym}`),
      rsEl: document.getElementById(`cdRs_${sym}`),
      d1El: document.getElementById(`cd1d_${sym}`),
      posEl,
      paneHead: posEl?.closest('.cd-pane-head') || null,
      hadPos: null,
      posHtml: '',
    };
    if (inst) inst._hdrRefs = refs;
    return refs;
  }

  function renderPaneHeader(sym, fs, anchorSym) {
    const inst = ST.charts[sym];
    const r = _getPaneHeaderRefs(inst, sym);
    const lbl = displaySymLabel(sym);
    if (r.nameEl && r.nameEl.textContent !== lbl) r.nameEl.textContent = lbl;
    const prec = inst?.prec ?? C().calcPrecision(fs.curBar.close);

    if (r.pxEl) {
      const pxTxt = fmtPx(fs.curBar.close, prec);
      if (r.pxEl.textContent !== pxTxt) r.pxEl.textContent = pxTxt;
    }

    if (r.formEl) {
      const isForming = !ST.revealed && !!fs.curBar?.forming;
      if (r.formEl.hidden !== !isForming) r.formEl.hidden = !isForming;
      if (isForming) {
        const fTitle = `当前 ${ST.tf} 柱尚未收盘，由已揭示细周期实时因果聚合（100% 零未来函数）`;
        if (r.formEl.title !== fTitle) r.formEl.title = fTitle;
      }
    }

    if (r.chgEl) {
      const chgTxt = `T0 ${fmtPct(fs.pctFromT0)}`;
      if (r.chgEl.textContent !== chgTxt) r.chgEl.textContent = chgTxt;
      const chgCls = `cd-ph-chg tnum ${fs.pctFromT0 >= 0 ? 'cd-up' : 'cd-dn'}`;
      if (r.chgEl.className !== chgCls) r.chgEl.className = chgCls;
    }

    if (r.rsEl) {
      if (ST.symbols.length >= 2 && sym !== anchorSym) {
        const rs = fs.rsVsAnchor;
        const tag = rs >= 0.4 ? '强' : rs <= -0.4 ? '弱' : '平';
        const rsTxt = `RS ${fmtPct(rs)} ${tag}`;
        const changed = r.rsEl.textContent !== rsTxt;
        if (changed) r.rsEl.textContent = rsTxt;
        const rsCls = `cd-ph-rs tnum ${rs >= 0.4 ? 'is-strong' : rs <= -0.4 ? 'is-weak' : ''}`;
        if (r.rsEl.className !== rsCls) r.rsEl.className = rsCls;
        if (r.rsEl.hidden) r.rsEl.hidden = false;
        if (changed && !ST.isCompact) r.rsEl.title = `相对 ${displaySymLabel(anchorSym)} 强弱差: ${fmtPct(rs)}`;
      } else if (!r.rsEl.hidden) {
        r.rsEl.hidden = true;
      }
    }

    if (r.d1El) {
      if (ST.showDailyCtx && fs.dailyCtx) {
        const dc = fs.dailyCtx;
        const shortAlign = dc.alignLabel.replace('排列', '').replace('均线', '');
        if (r.d1El.hidden) r.d1El.hidden = false;
        const d1Cls = `cd-ph-1d is-${dc.alignTone}`;
        if (r.d1El.className !== d1Cls) r.d1El.className = d1Cls;
        const d1Txt = `${shortAlign} ${fmtPct(dc.dayChgPct, true, 1)}`;
        const changed = r.d1El.textContent !== d1Txt;
        if (changed) {
          r.d1El.textContent = d1Txt;
          if (!ST.isCompact) {
            r.d1El.title = `严格因果 1D 背景（当日未收盘日线仅由已步进 ${ST.tf} 聚合）· ${dc.alignLabel} · 日内 ${fmtPct(dc.dayChgPct, true, 1)} · 近20日位 ${Math.round(dc.pos20Pct)}% · 距20日高 ${fmtPct(dc.distHi20Pct, true, 1)}`;
          }
        }
      } else if (!r.d1El.hidden) {
        r.d1El.hidden = true;
      }
    }

    if (r.posEl) {
      const allPos = ST.portfolio?.positions;
      const openPos = allPos && allPos.length ? allPos.filter(p => p.sym === sym) : [];
      const hasPos = openPos.length > 0;
      if (r.paneHead && r.hadPos !== hasPos) {
        r.paneHead.classList.toggle('has-pos', hasPos);
        r.hadPos = hasPos;
      }
      if (!hasPos) {
        if (r.posHtml !== '') {
          r.posEl.innerHTML = '';
          r.posHtml = '';
        }
      } else {
        const html = openPos.map(p => {
          const pnl = C().posPnlAt(p, fs.curBar.close);
          const rVal = C().posRAt(p, fs.curBar.close);
          const be = C().posBeState(p, fs.curBar.close);
          return `<span class="cd-pos-chip ${pnl >= 0 ? 'is-up' : 'is-dn'}">
            <b>${p.side}${p.entries[0].leverage}x</b> ${fmtU(pnl)}${rVal != null ? ` (${rVal >= 0 ? '+' : ''}${rVal.toFixed(1)}R)` : ''}
            ${be.canBe ? `<button type="button" class="cd-chip-act${be.ready ? ' is-ready' : ''}" data-pos-be="${p.id}" title="一键推保本">🛡</button>` : ''}
            <button type="button" class="cd-chip-act" data-pos-half="${p.id}" title="平半仓 50%">½</button>
            <button type="button" class="cd-chip-act is-close" data-pos-close="${p.id}" title="市价全平">平</button>
          </span>`;
        }).join('');
        if (r.posHtml !== html) {
          r.posEl.innerHTML = html;
          r.posHtml = html;
        }
      }
    }
  }

  function buildMultiSparkSvg(frame) {
    const syms = (frame?.symbols || []).filter(s => ST.symbols.includes(s));
    if (!frame || syms.length < 2) return '';
    const W = 132;
    const H = 24;
    let mn = -0.5;
    let mx = 0.5;
    let maxLen = 1;
    for (const s of syms) {
      const arr = frame.perSym[s]?.sparkPct || [];
      if (arr.length > maxLen) maxLen = arr.length;
      for (const v of arr) { if (v < mn) mn = v; if (v > mx) mx = v; }
    }
    if (maxLen < 2) return '';
    const span = Math.max(0.5, mx - mn);
    const yOf = v => +(H - 2 - ((v - mn) / span) * (H - 4)).toFixed(1);
    const y0 = yOf(0);
    const paths = syms.map(s => {
      const arr = frame.perSym[s]?.sparkPct || [];
      const pts = arr.map((v, i) => `${+((i / Math.max(1, maxLen - 1)) * (W - 4) + 2).toFixed(1)},${yOf(v)}`).join(' ');
      return `<polyline fill="none" stroke="${C().SYMBOLS[s].color}" stroke-width="1.5" points="${pts}" />`;
    }).join('');
    return `<svg class="cd-spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-label="多币自T0归一化对比">
      <line x1="0" y1="${y0}" x2="${W}" y2="${y0}" stroke="currentColor" stroke-opacity="0.22" stroke-dasharray="2 2" />
      ${paths}
    </svg>`;
  }

  function buildEquitySparkSvg(curve, cap0, W = 160, H = 30) {
    if (!Array.isArray(curve) || curve.length < 2) return '';
    const vals = [];
    for (const pt of curve) {
      if (Number.isFinite(pt.eq)) vals.push(pt.eq);
      if (Number.isFinite(pt.cf)) vals.push(pt.cf);
    }
    vals.push(cap0);
    const mn = Math.min(...vals);
    const mx = Math.max(...vals);
    const span = Math.max(1, mx - mn);
    const yOf = v => +(H - 2 - ((v - mn) / span) * (H - 4)).toFixed(1);
    const xOf = i => +((i / Math.max(1, curve.length - 1)) * (W - 4) + 2).toFixed(1);
    const eqPts = curve.map((pt, i) => `${xOf(i)},${yOf(pt.eq)}`).join(' ');
    const cfPts = curve.map((pt, i) => `${xOf(i)},${yOf(pt.cf)}`).join(' ');
    const lastEq = curve[curve.length - 1].eq;
    const col = lastEq >= cap0 ? '#10b981' : '#ef4444';
    const yBase = yOf(cap0);
    return `<svg class="cd-eq-spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <line x1="0" y1="${yBase}" x2="${W}" y2="${yBase}" stroke="currentColor" stroke-opacity="0.2" stroke-dasharray="2 2"/>
      <polyline fill="none" stroke="currentColor" stroke-opacity="0.38" stroke-width="1.1" stroke-dasharray="3 2" points="${cfPts}"/>
      <polyline fill="none" stroke="${col}" stroke-width="1.6" points="${eqPts}"/>
    </svg>`;
  }

  function renderHeader(opts = {}) {
    const rootEl = document.getElementById('cryptoDrillModal');
    if (!rootEl) return;

    rootEl.querySelectorAll('[data-cd-mode]').forEach(b => b.classList.toggle('is-active', b.dataset.cdMode === ST.mode));
    rootEl.querySelectorAll('[data-cd-tf]').forEach(b => {
      const tf = b.dataset.cdTf;
      const active = tf === ST.tf;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
      b.title = ST.drill
        ? `切换当前题至 ${tf} 周期查看（保留进度与持仓，不重新出题；如需新题请点右侧「出题」）`
        : `选择默认练习周期 ${tf}`;
    });
    rootEl.querySelectorAll('[data-cd-sym]').forEach(b => {
      const s = b.dataset.cdSym;
      const active = ST.symbols.includes(s);
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
      b.title = active
        ? `点击收回 ${s} 图表（保留当前进度，不重拉数据）`
        : `点击展开 ${s} 图表`;
    });

    const blindWrap = document.getElementById('cdBlindOpts');
    const freeWrap = document.getElementById('cdFreeOpts');
    if (blindWrap) blindWrap.hidden = ST.mode !== 'blind';
    if (freeWrap) freeWrap.hidden = ST.mode !== 'free';
    const newDrillBtn = document.getElementById('cdNewDrillBtn');
    if (newDrillBtn) newDrillBtn.hidden = ST.mode !== 'blind';

    const eraSel = document.getElementById('cdEraSel');
    if (eraSel) eraSel.value = ST.era;
    const topicSel = document.getElementById('cdTopicSel');
    if (topicSel) topicSel.value = ST.topic;
    const fwdSel = document.getElementById('cdFwdSel');
    if (fwdSel) fwdSel.value = String(ST.forward);
    const dateInp = document.getElementById('cdFreeDate');
    if (dateInp && dateInp.value !== ST.freeDateStr) dateInp.value = ST.freeDateStr;

    const condLbl = document.getElementById('cdCondLbl');
    if (condLbl) {
      if (ST.mode === 'free') {
        condLbl.textContent = ST.freeDateStr ? ST.freeDateStr.slice(2, 10) : '选日期';
      } else {
        const eraMeta = C().ERAS.find(e => e.id === ST.era);
        const topMeta = C().TOPICS.find(t => t.id === ST.topic);
        const bits = [];
        if (ST.era && ST.era !== 'all' && eraMeta) bits.push(eraMeta.label.slice(0, 4));
        if (ST.topic && ST.topic !== 'any' && topMeta) bits.push(topMeta.label.slice(0, 4));
        bits.push(`${ST.forward || 200}根`);
        condLbl.textContent = bits.join('·');
      }
    }

    const layBtn = document.getElementById('cdLayoutBtn');
    if (layBtn) {
      if (ST.symbols.length <= 1) {
        layBtn.hidden = true;
      } else if (ST.symbols.length === 2) {
        layBtn.hidden = false;
        layBtn.textContent = ST.layout2 === 'col' ? '左右双列' : '上下双排';
      } else {
        layBtn.hidden = false;
        layBtn.textContent = ST.layout3 === 'col' ? '三列并排' : '1主+2副';
      }
    }

    const setToggle = (id, on) => document.getElementById(id)?.classList.toggle('is-active', !!on);
    setToggle('cdMaBtn', ST.maOn);
    setToggle('cdVolBtn', ST.volOn);
    setToggle('cdMacdBtn', ST.macdOn);
    setToggle('cd1dBtn', ST.showDailyCtx);
    setToggle('cdSyncZoomBtn', ST.syncZoom);
    setToggle('cdWeekendBtn', MS.Weekend ? MS.Weekend.isEnabled() : true);
    const tmBtn = document.getElementById('cdTradeMarksBtn');
    if (tmBtn && MS.TradeMarks) {
      const m = MS.TradeMarks.meta();
      tmBtn.textContent = `标:${m.short}`;
      tmBtn.title = `已平仓交易标注：${m.label} · 点击切换 淡/隐/显`;
      tmBtn.classList.toggle('is-active', m.id !== 'hidden');
    }
    const anonBtn = document.getElementById('cdAnonBtn');
    if (anonBtn) {
      anonBtn.hidden = ST.mode !== 'blind';
      anonBtn.classList.toggle('is-active', !!ST.anonSyms);
    }

    if (!opts.skipCov) {
      const histCount = getCryptoHistory().length;
      const histBtn = document.getElementById('cdHistBtn');
      if (histBtn) histBtn.innerHTML = `${MS.ico ? MS.ico('stats') : ''}<span>战绩</span>${histCount ? `<b class="tnum">${histCount}</b>` : ''}`;
      const covPill = document.getElementById('cdCovPill');
      if (covPill && root.CoverageUI?.renderCryptoPill) {
        root.CoverageUI.renderCryptoPill(covPill, {
          tf: ST.tf,
          symbols: ST.symbols,
          blindMasked: isBlindMasked(),
        });
      }
    }
    if (!opts.skipMob) renderMobChrome();
  }

  function syncDrawButtons(skipMob = false) {
    document.getElementById('cdHlineBtn')?.classList.toggle('is-active', ST.drawTool === 'hline');
    document.getElementById('cdTrendBtn')?.classList.toggle('is-active', ST.drawTool === 'trend');
    document.getElementById('cdFibBtn')?.classList.toggle('is-active', ST.drawTool === 'fib');
    document.getElementById('cdPolyBtn')?.classList.toggle('is-active', ST.drawTool === 'poly');
    const toolBtn = document.getElementById('cdToolBtn');
    const toolLbl = document.getElementById('cdToolLbl');
    if (toolBtn && toolLbl) {
      const names = { hline: '水平线', trend: '趋势线', fib: '斐波', poly: '折线' };
      const on = !!ST.drawTool && !!names[ST.drawTool];
      toolBtn.classList.toggle('is-active', on);
      toolLbl.textContent = on ? names[ST.drawTool] : '工具';
    }
    if (!skipMob) renderMobChrome();
  }

  function renderTransport() {
    const d = ST.drill;
    const f = ST.lastFrame;
    const inRun = !!d && !(ST.mode === 'blind' && ST.revealed);

    const nextBtn = document.getElementById('cdNextBtn');
    const next5Btn = document.getElementById('cdNext5Btn');
    const playBtn = document.getElementById('cdPlayBtn');
    if (nextBtn && nextBtn.disabled !== !inRun) nextBtn.disabled = !inRun;
    if (next5Btn && next5Btn.disabled !== !inRun) next5Btn.disabled = !inRun;
    if (playBtn && playBtn.disabled !== !inRun) playBtn.disabled = !inRun;

    // 移动端隐藏桌面底部条：直接走精简 renderMobChrome，避免每步重建不可见的桌面 DOM 与 SVG
    if (ST.isCompact) {
      renderMobChrome();
      return;
    }

    const progEl = document.getElementById('cdProg');
    if (progEl) {
      const step = f ? f.step : (d ? getBaseStep(d, ST.cursorEndSec) : 0);
      const maxS = f ? f.maxStep : (d ? d.forward : ST.forward);
      const frac = f ? f.progressFrac : Math.min(1, step / Math.max(1, maxS));
      const pTxt = `T+${step} / ${maxS}`;
      if (progEl.textContent !== pTxt) progEl.textContent = pTxt;
      const pVal = String(frac);
      if (ST._trProgVal !== pVal) { ST._trProgVal = pVal; progEl.style.setProperty('--p', pVal); }
      if (d && ST.tf !== d.baseTf && f) {
        progEl.title = `当前 ${ST.tf} 视角：T+${step}/${maxS} · 原题 ${d.baseTf} 进度：${f.baseStep}/${f.baseMaxStep} 根 (${Math.round(frac * 100)}%)`;
      } else {
        progEl.title = `已推进 ${step} / ${maxS} 根`;
      }
    }

    const dateBadge = document.getElementById('cdDateBadge');
    if (dateBadge) {
      let dTxt;
      if (!d) {
        dTxt = '等待出题';
      } else if (isBlindMasked()) {
        const baseNote = ST.tf !== d.baseTf ? ` (原题${d.baseTf})` : '';
        const formNote = f?.isForming ? ' · 未收盘' : '';
        dTxt = `盲测 · ${ST.tf}${baseNote}${formNote}`;
      } else if (ST.revealed) {
        const endTs = Math.max(d.startEndSec - d.baseTfSec, Math.floor((ST.cursorEndSec - 1) / d.baseTfSec) * d.baseTfSec);
        dTxt = `已揭示 · ${C().fmtBjt(endTs, true).slice(5)}`;
      } else {
        const viewTfSec = f?.tfSec || C().TF_SEC[ST.tf] || d.baseTfSec;
        const dispTs = f?.isForming ? ST.cursorEndSec : (ST.cursorEndSec - viewTfSec);
        dTxt = `${C().fmtBjt(dispTs, true)} · ${ST.tf}${f?.isForming ? ' [未收盘]' : ''}`;
      }
      if (dateBadge.textContent !== dTxt) dateBadge.textContent = dTxt;
    }

    const wkBadge = document.getElementById('cdWeekendBadge');
    if (wkBadge) {
      const Wk = MS.Weekend;
      const viewTfSec = f?.tfSec || C().TF_SEC[ST.tf] || d?.baseTfSec || C().H1_SEC;
      const focusBars = ST.charts[ST.focusSym]?.bars;
      const focusLast = focusBars?.length ? focusBars[focusBars.length - 1] : null;
      const wkRem = (d && focusLast && Wk?.isEnabled?.())
        ? Wk.formatReminder(focusLast.time, viewTfSec, { forming: !ST.revealed && !!focusLast.forming, clockEndSec: ST.revealed ? null : ST.cursorEndSec })
        : null;
      if (wkRem) {
        const wasHidden = wkBadge.hidden;
        wkBadge.hidden = false;
        if (wkBadge.textContent !== wkRem.text) wkBadge.textContent = wkRem.text;
        if (wkBadge.title !== wkRem.title) wkBadge.title = wkRem.title;
        if (wasHidden) {
          wkBadge.classList.remove('is-enter');
          void wkBadge.offsetWidth;
          wkBadge.classList.add('is-enter');
        }
      } else if (!wkBadge.hidden) {
        wkBadge.hidden = true;
        wkBadge.classList.remove('is-enter');
      }
    }

    const timerEl = document.getElementById('cdTimer');
    if (timerEl) {
      const hideT = ST.mode !== 'blind';
      if (timerEl.hidden !== hideT) timerEl.hidden = hideT;
      if (!hideT) {
        const tTxt = fmtDur(ST.durSec);
        if (timerEl.textContent !== tTxt) timerEl.textContent = tTxt;
      }
    }

    const extBtn = document.getElementById('cdExtendBtn');
    if (extBtn) {
      const hideExt = !(ST.mode === 'free' && !!d);
      if (extBtn.hidden !== hideExt) extBtn.hidden = hideExt;
    }

    const focusLbl = displaySymLabel(ST.focusSym);
    const longBtn = document.getElementById('cdLongBtn');
    const shortBtn = document.getElementById('cdShortBtn');
    const lsSig = `${inRun ? 1 : 0}|${focusLbl}`;
    if (ST._trLsSig !== lsSig) {
      ST._trLsSig = lsSig;
      if (longBtn) { longBtn.disabled = !inRun; longBtn.innerHTML = `做多 ${esc(focusLbl)} <kbd>B</kbd>`; }
      if (shortBtn) { shortBtn.disabled = !inRun; shortBtn.innerHTML = `做空 ${esc(focusLbl)} <kbd>S</kbd>`; }
    }

    // 推保本按钮状态
    const beBtn = document.getElementById('cdBeBtn');
    if (beBtn) {
      const openPos = ST.portfolio?.positions || [];
      if (!inRun || openPos.length === 0) {
        if (!beBtn.hidden) beBtn.hidden = true;
      } else {
        const prices = {};
        if (f) for (const s of f.symbols) prices[s] = f.perSym[s]?.curBar?.close;
        const canBeList = openPos.filter(p => C().posBeState(p, prices[p.sym]).canBe);
        const readyList = openPos.filter(p => C().posBeState(p, prices[p.sym]).ready);
        const beSig = `${canBeList.length}|${readyList.length > 0 ? 1 : 0}`;
        beBtn.hidden = false;
        if (ST._trBeSig !== beSig) {
          ST._trBeSig = beSig;
          beBtn.disabled = canBeList.length === 0;
          beBtn.classList.toggle('is-ready', readyList.length > 0);
          beBtn.innerHTML = `🛡 推保本${canBeList.length > 1 ? `(${canBeList.length})` : ''} <kbd>E</kbd>`;
        }
      }
    }

    // 信号K / 观察
    const curBarT = f?.perSym?.[ST.focusSym]?.curBar?.time ?? null;
    const curMark = (d && ST.marks.length)
      ? ST.marks.find(m => m.sym === ST.focusSym && (m.clockEndSec === ST.cursorEndSec || (curBarT != null && m.time === curBarT)))
      : null;
    const sigBtn = document.getElementById('cdSigBtn');
    const watBtn = document.getElementById('cdWatBtn');
    if (sigBtn) { sigBtn.disabled = !d; sigBtn.classList.toggle('is-active', curMark?.kind === 'signal'); }
    if (watBtn) { watBtn.disabled = !d; watBtn.classList.toggle('is-active', curMark?.kind === 'watch'); }
    syncDrawButtons(true);

    // 账户净值与多币对比 Sparkline（事件委托仅绑定一次）
    const eqEl = document.getElementById('cdEqBox');
    if (eqEl && ST.portfolio && f) {
      if (!eqEl._cdDelegated) {
        eqEl._cdDelegated = true;
        eqEl.addEventListener('click', e => {
          if (e.target.closest('[data-cd-eq-zoom]')) {
            const curve = ST.portfolio?.curve || [];
            if (curve.length < 2) {
              root.showToast?.('推进至少 1 根 K 线后可放大查看本局资金曲线', 'info', 1800);
              return;
            }
            const cap0 = ST.portfolio.capital0 || 100000;
            const blind = isBlindMasked();
            root.openEquityCurveModal?.({
              title: blind ? `加密复盘资金曲线 · ${ST.tf} 盲测中` : `加密复盘资金曲线 · ${ST.symbols.join('/')} ${ST.tf}`,
              subtitle: `初始本金 ${cap0.toLocaleString('en-US')}U · ${curve.length} 个节点`,
              mode: 'equity',
              base: cap0,
              xUnit: '步',
              points: curve.map((pt, i) => ({
                x: pt.step ?? i,
                y: pt.eq,
                cf: pt.cf ?? pt.eq,
                label: `T+${Number.isInteger(pt.step) ? pt.step : (pt.step ?? i)}`,
              })),
            });
            return;
          }
          if (e.target.closest('#cdPosDrawerBtn')) {
            if (typeof root.PosManager?.toggle === 'function') {
              root.PosManager.toggle();
            } else {
              ST.drawerTab = 'positions';
              ST.drawerOpen = !ST.drawerOpen;
              renderDrawer();
            }
          }
        });
      }
      const posCnt = ST.portfolio.positions.length;
      const trCnt = ST.portfolio.closedTrades.length;
      let eq = ST.portfolio.balance;
      if (posCnt > 0) {
        const prices = {};
        for (const s of f.symbols) prices[s] = f.perSym[s]?.curBar?.close;
        eq = ST.portfolio.equityAt(prices).eq;
      }
      const pnl = eq - ST.portfolio.capital0;
      const pct = (pnl / ST.portfolio.capital0) * 100;
      const eqRounded = Math.round(eq);
      const balRounded = Math.round(ST.portfolio.balance);
      const pctStr = fmtPct(pct);
      const canCurve = (ST.portfolio.curve?.length || 0) >= 2;
      const eqSig = `${eqRounded}|${balRounded}|${pctStr}|${posCnt}|${trCnt}|${canCurve ? 1 : 0}`;
      if (ST._trEqSig !== eqSig) {
        ST._trEqSig = eqSig;
        eqEl.innerHTML =
          `<button type="button" class="cd-eq-val tnum" data-cd-eq-zoom="1" style="background:transparent;border:1px solid transparent;padding:2px 6px;border-radius:6px;cursor:${canCurve ? 'zoom-in' : 'default'};color:inherit;font:inherit;" title="${canCurve ? '点击放大查看本局资金曲线 · ' : ''}可用保证金 ${fmtInt(balRounded)}U">净值 <b class="${pnl >= 0 ? 'cd-up' : 'cd-dn'}">${fmtInt(eqRounded)}U</b> (${pctStr})${canCurve ? ' <span class="eq-zoom-ico" aria-hidden="true">⤢</span>' : ''}</button>` +
          `<button type="button" class="cd-btn cd-pos-drawer-btn${posCnt ? ' has-pos' : ''}" id="cdPosDrawerBtn" title="在仓 ${posCnt} 笔 · 本局已平仓 ${trCnt} 笔">仓 <b>${posCnt}</b>/${trCnt}</button>`;
      }
    }

    const sparkHost = document.getElementById('cdMultiSpark');
    if (sparkHost) {
      const sparkHtml = buildMultiSparkSvg(f);
      if (ST._trSparkHtml !== sparkHtml) {
        ST._trSparkHtml = sparkHtml;
        sparkHost.innerHTML = sparkHtml;
      }
    }

    // 揭示 / 放弃 / 下一题按钮
    const revBtn = document.getElementById('cdRevealBtn');
    const quitBtn = document.getElementById('cdQuitBtn');
    const nextDrillBtn = document.getElementById('cdAgainBtn');
    if (revBtn) { const h = !(ST.mode === 'blind' && !!d && !ST.revealed); if (revBtn.hidden !== h) revBtn.hidden = h; }
    if (quitBtn) { const h = !(ST.mode === 'blind' && !!d && !ST.revealed); if (quitBtn.hidden !== h) quitBtn.hidden = h; }
    if (nextDrillBtn) { const h = !(ST.mode === 'blind' && !!d && ST.revealed); if (nextDrillBtn.hidden !== h) nextDrillBtn.hidden = h; }

    const clearDrawBtn = document.getElementById('cdClearDrawBtn');
    if (clearDrawBtn) {
      const totDraw = countAllDrawings();
      const h = totDraw === 0;
      if (clearDrawBtn.hidden !== h) clearDrawBtn.hidden = h;
      const txt = totDraw > 0 ? `清线(${totDraw})` : '清线';
      if (clearDrawBtn.textContent !== txt) clearDrawBtn.textContent = txt;
    }
  }

  function renderRevealBanner(reason = '') {
    const el = document.getElementById('cdRevealBanner');
    if (!el) return;
    if (!ST.drill || !ST.revealed) {
      el.hidden = true;
      el.classList.remove('is-collapsed');
      return;
    }
    const d = ST.drill;
    const pf = ST.portfolio;
    const rev = ST.replayReviewSession;
    const step = getBaseStep(d, ST.cursorEndSec);
    const startTs = d.startEndSec - d.baseTfSec;
    const endTs = Math.max(startTs, Math.floor((ST.cursorEndSec - 1) / d.baseTfSec) * d.baseTfSec);
    const startStr = C().fmtBjt(startTs, true);
    const endStr = C().fmtBjt(endTs, true);
    const cap0 = rev ? (Number(rev.capital0) || pf.capital0) : pf.capital0;
    const curve = rev && Array.isArray(rev.curve) && rev.curve.length ? rev.curve : pf.curve;
    const endCap = rev ? (Number(rev.endCapital) ?? cap0) : (pf.curve.length ? pf.curve[pf.curve.length - 1].eq : pf.balance);
    const pnl = endCap - cap0;
    const pct = (pnl / cap0) * 100;
    const perSym = rev && Array.isArray(rev.perSymbol) ? rev.perSymbol : pf.perSymbolSummary(d.symbols);
    const ddAct = rev && Number.isFinite(rev.ddActual) ? rev.ddActual : C().maxDrawdownPct(curve, 'eq');
    const ddCf = rev && Number.isFinite(rev.ddCf) ? rev.ddCf : C().maxDrawdownPct(curve, 'cf');
    const hadAdds = rev ? !!rev.hadAdds : pf.hadAdds;
    const addGain = rev ? (Number(rev.addGain) || 0) : pf.addPnlRealized;

    // 折叠态：保留 1 行紧凑摘要条，随时可一键展开，不再永久消失
    if (ST.revealBannerHidden) {
      const scoreRow = rev || ST.archivedRow || { cond: pf.liquidated ? '爆仓' : '完成', steps: step, maxSteps: d.forward, symbols: d.symbols, trades: pf.closedTrades };
      const tlCount = getCachedCryptoTimelines(scoreRow).length;
      el.hidden = false;
      el.classList.add('is-collapsed');
      el.classList.remove('is-mob-eval-open');
      el.innerHTML = `<div class="cd-rev-collapsed">
        <span class="cd-rev-title">${MS.ico ? MS.ico('target') : ''}<span>${rev ? '回看' : '揭晓'} · ${esc(d.baseTf)}</span></span>
        <span class="cd-rev-pnl tnum"><b class="${pnl >= 0 ? 'cd-up' : 'cd-dn'}">${fmtU(pnl)} (${fmtPct(pct)})</b></span>
        <span class="cd-rev-meta tnum">${esc(startStr)} → ${esc(endStr)}</span>
        <div class="cd-rev-acts">
          ${tlCount > 0 ? `<button type="button" class="cd-btn is-audit-cta" id="cdStartAuditBtn">${MS.ico ? MS.ico('eye') : ''}<span>盲视重审</span></button>` : ''}
          <button type="button" class="cd-btn" id="cdRevExpandBtn" title="展开完整揭晓横幅与打标">展开摘要 ▾</button>
          <button type="button" class="cd-btn is-primary" id="cdRevNextBtn">下一题 <kbd>N</kbd></button>
        </div>
      </div>`;
      document.getElementById('cdStartAuditBtn')?.addEventListener('click', () => {
        root.ReviewAuditUI?.openAuditDock?.('crypto', { session: scoreRow });
      });
      document.getElementById('cdRevExpandBtn')?.addEventListener('click', () => {
        ST.revealBannerHidden = false;
        renderRevealBanner(reason);
        resizeVisibleCharts();
      });
      document.getElementById('cdRevNextBtn')?.addEventListener('click', () => startNewDrill());
      return;
    }

    el.classList.remove('is-collapsed');

    // 计算各品种在 T0 -> 终点的真实涨跌幅（跨周期切换保持恒定）
    const mktChips = d.symbols.map(s => {
      const c0 = d.t0CloseBySym?.[s] ?? d.aligned[s]?.[d.startIdx]?.close ?? 0;
      const c1 = d.endCloseBySym?.[s] ?? ST.lastFrame?.perSym?.[s]?.clockClose ?? c0;
      const r = c0 > 0 ? ((c1 - c0) / c0) * 100 : 0;
      const ps = perSym.find(x => x.sym === s);
      const tradeStr = ps && ps.orders > 0 ? ` · 战绩 ${ps.wins}/${ps.orders} (${fmtU(ps.pnl)})` : '';
      return `<span class="cd-rev-chip"><i class="cd-sym-dot" style="background:${C().SYMBOLS[s].color}"></i><b>${s}</b> <span class="${r >= 0 ? 'cd-up' : 'cd-dn'}">${fmtPct(r)}</span>${tradeStr}</span>`;
    }).join('');

    const canCurate = ((rev?.trades?.length || pf.closedTrades.length) > 0) && ST.archivedId != null;
    const viewNote = ST.tf !== d.baseTf ? ` · 当前查看 ${ST.tf}` : '';
    const sparkSvg = buildEquitySparkSvg(curve, cap0);
    const scoreTargetRow = rev || ST.archivedRow || {
      cond: pf.liquidated ? '爆仓' : '完成',
      steps: step,
      maxSteps: d.forward,
      symbols: d.symbols,
      trades: pf.closedTrades,
    };
    const scoreBadgeHtml = root.PracticeGoals?.renderScoreBadgeHtml
      ? root.PracticeGoals.renderScoreBadgeHtml(scoreTargetRow)
      : '';

    const timelines = getCachedCryptoTimelines(scoreTargetRow);
    const auditedDone = timelines.filter(t => scoreTargetRow.tradeAudits?.[t.posKey]?.completed || scoreTargetRow.tradeAudits?.[t.posKey]?.entry?.verdict).length;
    const missedCnt = Array.isArray(scoreTargetRow.missedSpots) ? scoreTargetRow.missedSpots.length : 0;

    // 若本局是「二刷高价值/错题」，拉取原局展示前后战绩对比与上次本题看点
    const repeatRefId = scoreTargetRow.repeatOfSessionId ?? ST.repeatOfSessionId ?? null;
    let repeatCmpHtml = '';
    if (repeatRefId != null && root.ReviewAuditUI?.renderRepeatCompareHtml) {
      const prevRow = getCryptoHistory().find(x => String(x.id) === String(repeatRefId)) || null;
      if (prevRow) repeatCmpHtml = root.ReviewAuditUI.renderRepeatCompareHtml(prevRow, scoreTargetRow);
    }

    const ico = name => (MS.ico ? MS.ico(name) : '');
    el.hidden = false;
    el.classList.remove('is-mob-eval-open');
    el.innerHTML = `
      <div class="cd-rev-main">
        <div class="cd-rev-left">
          <span class="cd-rev-title">${ico('target')}<span>${rev ? '回看' : '揭晓'} · ${esc(d.baseTf)}${esc(viewNote)}</span></span>
          <span id="cdRevScoreSlot">${scoreBadgeHtml}</span>
          <span class="cd-rev-meta tnum">${esc(startStr)} → ${esc(endStr)} · ${step}/${d.forward}${reason ? ` · ${esc(reason)}` : ''}</span>
          <span class="cd-rev-pnl tnum"><b class="${pnl >= 0 ? 'cd-up' : 'cd-dn'}">${fmtU(pnl)} (${fmtPct(pct)})</b> · 撤 ${ddAct.toFixed(1)}%${hadAdds ? ` · 加仓 <b class="${addGain >= 0 ? 'cd-up' : 'cd-dn'}">${fmtU(addGain)}</b>` : ''}</span>
          ${sparkSvg ? `<button type="button" class="eq-zoom-wrap" id="cdRevCurveBtn" title="放大查看资金曲线">${sparkSvg}<span class="eq-zoom-ico" aria-hidden="true">⤢</span></button>` : ''}
        </div>
        <div class="cd-rev-acts">
          ${timelines.length > 0 ? `<button type="button" class="cd-btn is-audit-cta" id="cdStartAuditBtn" title="逐笔盲视重审买点、加仓与卖点">${ico('eye')}<span>盲视重审</span> <b class="tnum">${auditedDone}/${timelines.length}</b></button>` : ''}
          <button type="button" class="cd-btn" id="cdSpotPickBtn" title="${missedCnt ? '管理本局漏单/忍手' : '图上点选补标漏单/忍手'}">★ ${missedCnt ? `漏单/忍手 (${missedCnt})` : '补标漏单'}</button>
          <button type="button" class="cd-btn cd-rev-eval-tog" id="cdRevEvalTog" aria-expanded="false">趋势 ▾</button>
          <span class="pg-next-soft-hint" id="cdRevRegimeHint" hidden>未标趋势</span>
          <button type="button" class="cd-btn" id="cdRevRetryBtn" title="同品种同起点立刻盲测二刷（揭晓后自动对照本次战绩）">🔄 二刷</button>
          <button type="button" class="cd-btn is-primary" id="cdRevNextBtn">${ico('refresh')}<span>下一题</span> <kbd>N</kbd></button>
          <button type="button" class="cd-btn" id="cdRevCloseBtn" title="收起横幅为摘要条（随时可展开）">收起 ▴</button>
        </div>
      </div>
      ${repeatCmpHtml}
      ${d.symbols.length > 1 ? `<div class="cd-rev-sub"><div class="cd-rev-chips">${mktChips}</div></div>` : ''}
      <div class="pg-regime-slot" id="cdRevRegimeSlot"></div>`;

    const anchorSym = d.symbols.includes('BTC') ? 'BTC' : d.symbols[0];
    const alignedAnchor = d.aligned?.[anchorSym] || [];
    const winBars = alignedAnchor.slice(d.startIdx, Math.min(alignedAnchor.length, ST.cursorIdx + 1));

    const mountEvalBar = () => {
      const regSlot = document.getElementById('cdRevRegimeSlot');
      const hintEl = document.getElementById('cdRevRegimeHint');
      if (!regSlot || ST.archivedId == null) return;
      if (root.ReviewAuditUI?.mountDrillEvalBar && root.PracticeGoalsCore) {
        root.ReviewAuditUI.mountDrillEvalBar(regSlot, scoreTargetRow, {
          sessionId: ST.archivedId,
          windowBars: winBars,
          tfSec: d.baseTfSec || C().H1_SEC,
          isCrypto: true,
          onChange(tag, ev) {
            if (hintEl) hintEl.hidden = !!tag;
            if (ST.archivedRow) { ST.archivedRow.regimeTag = tag; ST.archivedRow.drillEval = ev; }
            if (ST.replayReviewSession) { ST.replayReviewSession.regimeTag = tag; ST.replayReviewSession.drillEval = ev; }
          },
        });
      } else if (root.PracticeGoals?.mountRegimeConfirm) {
        root.PracticeGoals.mountRegimeConfirm(regSlot, scoreTargetRow, {
          sessionId: ST.archivedId,
          onChange(tag) {
            if (hintEl) hintEl.hidden = !!tag;
            if (ST.archivedRow) ST.archivedRow.regimeTag = tag;
            if (ST.replayReviewSession) ST.replayReviewSession.regimeTag = tag;
          },
        });
      }
    };
    if (root.PracticeGoalsCore) {
      mountEvalBar();
    } else if (root.LazyFeatures?.ensure) {
      const drillRef = d;
      root.LazyFeatures.ensure('goals').then(() => {
        if (ST.drill !== drillRef || !ST.revealed) return;
        const slot = document.getElementById('cdRevScoreSlot');
        if (slot && !scoreBadgeHtml && root.PracticeGoals?.renderScoreBadgeHtml) {
          slot.innerHTML = root.PracticeGoals.renderScoreBadgeHtml(scoreTargetRow);
        }
        mountEvalBar();
      }).catch(() => {});
    }

    document.getElementById('cdStartAuditBtn')?.addEventListener('click', () => {
      root.ReviewAuditUI?.openAuditDock?.('crypto', { session: scoreTargetRow });
    });
    document.getElementById('cdSpotPickBtn')?.addEventListener('click', () => {
      const hasSpots = Array.isArray(scoreTargetRow?.missedSpots) && scoreTargetRow.missedSpots.length > 0;
      root.ReviewAuditUI?.openAuditDock?.('crypto', hasSpots ? { session: scoreTargetRow, openSpots: true } : { session: scoreTargetRow, startSpotPick: true });
    });
    document.getElementById('cdRevEvalTog')?.addEventListener('click', ev => {
      const open = el.classList.toggle('is-mob-eval-open');
      ev.currentTarget.setAttribute('aria-expanded', String(open));
      ev.currentTarget.textContent = open ? '收起 ▴' : '趋势 ▾';
    });
    document.getElementById('cdRevCurveBtn')?.addEventListener('click', () => {
      root.openEquityCurveModal?.({
        title: `加密复盘资金曲线 · ${d.symbols.join('/')} ${d.baseTf}`,
        subtitle: `${startStr} → ${endStr} · 初始本金 ${cap0.toLocaleString('en-US')}U · ${step}/${d.forward} 步`,
        mode: 'equity',
        base: cap0,
        xUnit: '步',
        points: curve.map((pt, i) => ({
          x: pt.step ?? i,
          y: pt.eq,
          cf: pt.cf ?? pt.eq,
          label: `T+${Number.isInteger(pt.step) ? pt.step : (pt.step ?? i)}`,
        })),
      });
    });
    document.getElementById('cdRevRetryBtn')?.addEventListener('click', () => {
      startNewDrill({
        symbols: d.symbols.slice(),
        tf: d.baseTf,
        mode: 'blind',
        forward: d.forward,
        targetStartSec: d.startEndSec - d.baseTfSec,
        startRevealed: false,
        repeatOfSessionId: ST.archivedId ?? scoreTargetRow?.id ?? null,
      });
      root.showToast?.('🔄 同区间盲测二刷已开启（揭晓后自动对照本次战绩）', 'ok', 2400);
    });
    document.getElementById('cdRevNextBtn')?.addEventListener('click', () => startNewDrill());
    document.getElementById('cdRevCloseBtn')?.addEventListener('click', () => {
      ST.revealBannerHidden = true;
      renderRevealBanner(reason);
      resizeVisibleCharts();
    });
  }

  function renderOverlay() {
    const ov = document.getElementById('cdOverlay');
    if (!ov) return;
    if (ST.loading) {
      ov.hidden = false;
      ov.innerHTML = `<div class="cd-ov-card">
        <div class="cd-spinner"></div>
        <div class="cd-ov-msg">${esc(ST.loadMsg || '正在加载历史行情…')}</div>
        <button type="button" class="cd-btn" id="cdAbortBtn">取消</button>
      </div>`;
      document.getElementById('cdAbortBtn')?.addEventListener('click', () => {
        if (ST.abortCtrl) { try { ST.abortCtrl.abort(); } catch {} ST.abortCtrl = null; }
        ST.loading = false;
        renderOverlay();
      });
      return;
    }
    if (ST.loadError) {
      ov.hidden = false;
      ov.innerHTML = `<div class="cd-ov-card is-err">
        <div class="cd-ov-msg">⚠ ${esc(ST.loadError)}</div>
        <button type="button" class="cd-btn is-primary" id="cdRetryBtn">重新出题</button>
      </div>`;
      document.getElementById('cdRetryBtn')?.addEventListener('click', () => startNewDrill());
      return;
    }
    if (ST.pendingDraft) {
      const dr = ST.pendingDraft;
      const tfSec = C().TF_SEC[dr.baseTf] || C().H1_SEC;
      const step = Math.max(0, Math.round(((Number(dr.cursorEndSec) || dr.startEndSec) - dr.startEndSec) / tfSec));
      const openN = Array.isArray(dr.portfolio?.positions) ? dr.portfolio.positions.length : 0;
      const closedN = Array.isArray(dr.portfolio?.closedTrades) ? dr.portfolio.closedTrades.length : 0;
      const dt = dr.savedAt ? new Date(dr.savedAt).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
      ov.hidden = false;
      ov.innerHTML = `<div class="cd-ov-card cd-ov-resume">
        <div class="cd-ov-msg"><b>↩ 检测到上次中断的加密盲测</b></div>
        <div class="cd-ov-sub">${esc(dr.baseTf)} · 进度 T+${step}/${Number(dr.forward) || 200}${openN ? ` · ${openN} 笔在仓` : ''}${closedN ? ` · ${closedN} 次平仓` : ''}${dt ? ` · ${dt}` : ''}</div>
        <div class="cd-ov-sub" style="opacity:.75">已隐藏币种与真实日期，恢复后仍保持盲测状态</div>
        <div class="cd-ov-acts" style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:6px">
          <button type="button" class="cd-btn is-primary" id="cdResumeDraftBtn">▶ 恢复继续</button>
          <button type="button" class="cd-btn" id="cdArchiveDraftBtn">🗂 存为中断局并开新题</button>
          <button type="button" class="cd-btn" id="cdDiscardDraftBtn">🆕 忽略并开新题</button>
        </div>
      </div>`;
      document.getElementById('cdResumeDraftBtn')?.addEventListener('click', () => {
        const draft = ST.pendingDraft;
        ST.pendingDraft = null;
        if (!draft) { startNewDrill(); return; }
        startNewDrill({
          symbols: draft.symbols,
          tf: draft.baseTf,
          mode: 'blind',
          forward: Number(draft.forward) || 200,
          targetStartSec: draft.startTs,
          repeatOfSessionId: draft.repeatOfSessionId ?? null,
          resumeDraft: draft,
        });
      });
      document.getElementById('cdArchiveDraftBtn')?.addEventListener('click', () => {
        const draft = ST.pendingDraft;
        ST.pendingDraft = null;
        if (draft) archiveDraftAsInterrupted(draft);
        clearBlindDraft();
        root.showToast?.('🗂 已将上次中断局归档，正在开启新题', 'info', 2200);
        startNewDrill();
      });
      document.getElementById('cdDiscardDraftBtn')?.addEventListener('click', () => {
        ST.pendingDraft = null;
        clearBlindDraft();
        startNewDrill();
      });
      return;
    }
    ov.hidden = true;
  }

  // ==================== 底部停靠三档止损开仓卡（与主站 06-quick-order.js 共用 MarketShared.QO） ====================

  const QO_EXPECTS = MS.QO.EXPECTS;
  const QO_EXP_CLS = MS.QO.EXP_CLS;
  const QO_LEV_PRESETS = MS.QO.LEV_PRESETS;
  const QO_CUSTOM_STOP_COLOR = MS.QO.CUSTOM_STOP_COLOR;
  const QO_TPL_KEY = MS.QO.TPL_KEY;

  const qoTemplates = () => MS.QO.loadTemplates(true);
  const qoSaveTemplates = arr => MS.QO.saveTemplates(arr, 9);

  function qoSignalSummary() {
    return [...[...ST.qo.selEntry].map(qoFmtEntry), ...[...ST.qo.cryptoTags]].join('、');
  }

  function qoApplyTemplate(i) {
    const t = qoTemplates()[i];
    if (!t) return;
    const { entryIds: nextEntry, cryptoTags: nextCrypto, maLevels } = MS.QO.resolveTemplateSelection(t, {
      validCrypto: new Set(C().CRYPTO_ENTRY_TAGS || []),
    });
    for (const [id, lv] of Object.entries(maLevels)) {
      ST.qo.maLevels[id] = lv;
      ST.qo.touchedMaLevels.add(id);
    }
    ST.qo.selEntry = new Set(nextEntry);
    ST.qo.manualEntry = new Set(nextEntry.filter(v => !ST.qo.autoEntry.has(v)));
    ST.qo.rejectedEntry = new Set([...ST.qo.autoEntry].filter(v => !ST.qo.selEntry.has(v)));
    ST.qo.cryptoTags = new Set(nextCrypto);
    ST.qo.presetId = t.id;
    ST.qo.err = '';
    qoRender();
  }

  async function qoSaveTemplate() {
    if (!ST.qo.selEntry.size && !ST.qo.cryptoTags.size) {
      ST.qo.err = '先选至少 1 个入场信号再存模板';
      qoRender();
      return;
    }
    const def = qoSignalSummary();
    const name = await root.uiDialog?.prompt({
      title: '保存开单模板',
      label: '模板名称',
      defaultValue: def.slice(0, 16),
      placeholder: '如：突破回踩 · MA20',
      confirmLabel: '保存模板',
    });
    if (!name || !name.trim()) return;
    const arr = qoTemplates();
    const item = {
      id: 'tpl-' + Date.now().toString(36),
      name: name.slice(0, 20),
      entry: [...ST.qo.selEntry].map(qoFmtEntry),
      pattern: [],
    };
    if (ST.qo.cryptoTags.size) item.crypto = [...ST.qo.cryptoTags];
    arr.push(item);
    qoSaveTemplates(arr);
    ST.qo.presetId = item.id;
    ST.qo.err = '';
    qoRender();
  }

  const qoFmtMobRisk = (risk, eq) => MS.QO.fmtMobRiskHtml(risk, eq);

  function qoTargetBars() {
    if (!ST.drill) return { bars: [], cutIdx: -1 };
    const fs = ST.lastFrame?.perSym?.[ST.qo.sym];
    if (fs && Array.isArray(fs.causalBars) && fs.causalBars.length) {
      return { bars: fs.causalBars, cutIdx: fs.causalCutIdx };
    }
    if (fs && fs.incInfo) {
      const inc = fs.incInfo;
      const bars = inc.hasForming
        ? inc.cache.clean.slice(0, inc.closedCount).concat([inc.formingBar])
        : inc.cache.clean;
      return { bars, cutIdx: fs.causalCutIdx };
    }
    const bars = ST.drill.aligned[ST.qo.sym] || [];
    const cutIdx = Math.min(bars.length - 1, ST.cursorIdx);
    return { bars, cutIdx };
  }

  function qoEntryPx() {
    const fs = ST.lastFrame?.perSym?.[ST.qo.sym];
    const close = fs?.curBar?.close ?? null;
    if (ST.mode === 'blind' || ST.qo.entry == null) return close;
    return Number.isFinite(ST.qo.entry) && ST.qo.entry > 0 ? ST.qo.entry : close;
  }

  function qoCurrentMargin() {
    const avail = Math.max(0, Math.floor((ST.portfolio?.balance ?? 0) * 100) / 100);
    if (Number.isFinite(ST.qo.margin) && ST.qo.margin > 0) {
      return Math.min(avail, ST.qo.margin);
    }
    const def = Math.min(avail, Math.round((ST.portfolio?.capital0 || ST.capital0) * 0.25));
    return Math.max(0, def);
  }

  function qoAccountEquity() {
    if (!ST.portfolio || !ST.lastFrame) return ST.capital0;
    const prices = {};
    for (const s of ST.lastFrame.symbols) prices[s] = ST.lastFrame.perSym[s]?.curBar?.close;
    return ST.portfolio.equityAt(prices).eq;
  }

  const qoEntryCatalog = () => MS.QO.getEntryCatalog();
  const qoMaLevelOf = id => MS.QO.getMaLevel(id, ST.qo.maLevels, ST.qo.autoMaLevels);
  const qoFmtEntry = id => MS.QO.formatEntryLabel(id, ST.qo.maLevels, ST.qo.autoMaLevels);

  function qoClearLines() {
    for (const it of ST.qo.lines) {
      try { ST.charts[it.sym]?.candle?.removePriceLine(it.line); } catch {}
    }
    ST.qo.lines = [];
    if (ST.qo.entryLine) {
      try { ST.charts[ST.qo.entryLine.sym]?.candle?.removePriceLine(ST.qo.entryLine.line); } catch {}
      ST.qo.entryLine = null;
    }
    if (ST.qo.tpLine) {
      try { ST.charts[ST.qo.tpLine.sym]?.candle?.removePriceLine(ST.qo.tpLine.line); } catch {}
      ST.qo.tpLine = null;
    }
    for (const s of Object.keys(ST.charts)) {
      ST.charts[s]?.host?.classList.remove('cd-stop-hover', 'cd-stop-dragging');
      if (ST.charts[s]?.candle) MS.QO.applyPriceFocus(ST.charts[s].candle, null);
    }
  }

  function qoDrawLines() {
    qoClearLines();
    if (!ST.qo.open || !ST.drill) return;
    const sym = ST.qo.sym;
    const inst = ST.charts[sym];
    const L = root.LightweightCharts;
    if (!inst?.candle || !L) return;
    const entry = qoEntryPx();
    const drawn = MS.QO.drawPriceLines(inst.candle, L, {
      side: ST.qo.side, entry, stops: ST.qo.stops, stop: ST.qo.stop,
      stopMethod: ST.qo.stopMethod, stopPicked: ST.qo.stopPicked, tp: ST.qo.tp, sym,
    });
    ST.qo.entryLine = drawn.entryLine;
    ST.qo.lines = drawn.lines;
    ST.qo.tpLine = drawn.tpLine;
    MS.QO.applyPriceFocus(inst.candle, entry, ST.qo.stop, Object.values(ST.qo.stops));
  }

  function qoHitStopLine(sym, y, tol = 9) {
    if (!ST.qo.open || ST.qo.sym !== sym || !Number.isFinite(y)) return null;
    const inst = ST.charts[sym];
    return MS.QO.hitStopLine(inst?.candle, y, {
      stop: ST.qo.stop, stops: ST.qo.stops, stopMethod: ST.qo.stopMethod, stopPicked: ST.qo.stopPicked, tol,
    });
  }

  function qoApplyLinkedRiskSizing({ notify = false } = {}) {
    if (ST.qo.riskPct == null || !MS?.calcStopRiskSizing) return null;
    const entry = qoEntryPx();
    const eq = qoAccountEquity();
    const avail = Math.max(0, ST.portfolio?.balance ?? 0);
    const sz = MS.calcStopRiskSizing({
      equity: eq, availMargin: avail, targetMargin: ST.qo.targetMargin, riskPct: ST.qo.riskPct,
      entry, stop: ST.qo.stop, side: ST.qo.side,
      maxLeverage: Infinity,
      minMargin: avail >= 10 ? 10 : 1, marginDecimals: 0,
    });
    if (!sz.valid) {
      if (notify) ST.qo.err = sz.error;
      return sz;
    }
    ST.qo.margin = sz.margin;
    ST.qo.leverage = sz.leverage;
    ST.qo.err = '';
    if (notify) root.showToast?.(MS.formatStopRiskToast(sz), sz.cappedByAvail ? 'warn' : 'ok', 2400);
    return sz;
  }

  function qoResetStop() {
    const { bars, cutIdx } = qoTargetBars();
    const entry = qoEntryPx();
    ST.qo.stops = C().computeThreeTierStops(bars, cutIdx, ST.qo.side, entry);

    if (ST.qo.stopMethod === 'chart' || ST.qo.stopMethod === 'manual') {
      const ok = ST.qo.stop != null && entry > 0 && (ST.qo.side === '空' ? ST.qo.stop > entry : ST.qo.stop < entry);
      if (!ok) {
        ST.qo.stopMethod = 'bar';
        ST.qo.stop = ST.qo.stops.bar ?? null;
        ST.qo.stopPicked = ST.qo.stop != null;
      }
    } else if (ST.qo.stops[ST.qo.stopMethod] != null) {
      ST.qo.stop = ST.qo.stops[ST.qo.stopMethod];
      ST.qo.stopPicked = true;
    } else {
      const fb = C().STOP_TIER_ORDER.find(m => ST.qo.stops[m] != null) || 'bar';
      ST.qo.stopMethod = fb;
      ST.qo.stop = ST.qo.stops[fb] ?? null;
      ST.qo.stopPicked = ST.qo.stop != null;
    }
    if (ST.qo.riskPct != null) qoApplyLinkedRiskSizing();
  }

  function qoComputeAutoSignals(fresh) {
    const { bars, cutIdx } = qoTargetBars();
    const prevAuto = new Set(ST.qo.autoEntry);
    ST.qo.autoEntry = new Set();
    ST.qo.autoMaLevels = {};
    if (typeof root.QuickCore?.detectSignals === 'function' && cutIdx >= 1) {
      // 严格仅传 0..cutIdx 因果数据，杜绝未来泄露
      const tuples = [];
      const from = Math.max(0, cutIdx - 160);
      for (let i = from; i <= cutIdx; i++) {
        const b = bars[i];
        tuples.push([b.time, b.open, b.high, b.low, b.close, b.volume || 0]);
      }
      const det = root.QuickCore.detectSignals(tuples, ST.qo.side);
      const activeIds = new Set(qoEntryCatalog().flatMap(c => (c.items || []).map(x => x.id)));
      for (const it of (det.items || [])) {
        if (!activeIds.size || activeIds.has(it.id)) ST.qo.autoEntry.add(it.id);
      }
      ST.qo.autoMaLevels = { ...(det.levels || {}) };
    }
    if (fresh) {
      ST.qo.selEntry = new Set(ST.qo.autoEntry);
      ST.qo.manualEntry = new Set();
      ST.qo.rejectedEntry = new Set();
      ST.qo.maLevels = {};
      ST.qo.touchedMaLevels = new Set();
      ST.qo.cryptoTags = new Set();
    } else {
      for (const v of prevAuto) {
        if (!ST.qo.autoEntry.has(v) && !ST.qo.manualEntry.has(v)) ST.qo.selEntry.delete(v);
      }
      for (const v of ST.qo.autoEntry) {
        if (!ST.qo.rejectedEntry.has(v)) ST.qo.selEntry.add(v);
      }
    }
    const maCat = qoEntryCatalog().find(c => c.key === 'ma');
    if (maCat) {
      for (const it of (maCat.items || [])) {
        if (fresh || !ST.qo.touchedMaLevels.has(it.id)) {
          ST.qo.maLevels[it.id] = ST.qo.autoMaLevels[it.id] || it.defaultLevel;
        }
      }
    }
  }

  function qoRecalc(fresh = false) {
    qoComputeAutoSignals(fresh);
    qoResetStop();
  }

  function qoSyncBar(forceRecalc = false) {
    if (!ST.qo.open || !ST.drill || !ST.lastFrame) return;
    const key = `${ST.tf}|${ST.cursorEndSec}`;
    if (!forceRecalc && key === ST.qo.barTime) return;
    ST.qo.barTime = key;
    ST.qo.entry = null;
    ST.qo.tp = null;
    if (ST.qo.stopMethod === 'chart' || ST.qo.stopMethod === 'manual') ST.qo.stopMethod = 'bar';
    ST.qo.err = '';
    qoRecalc(false);
    qoRender();
  }

  function qoOpen(side, symOverride) {
    if (!ST.drill || !ST.lastFrame) return;
    if (ST.mode === 'blind' && ST.revealed) return;
    const targetSym = symOverride && ST.symbols.includes(symOverride) ? symOverride : ST.focusSym;
    const targetSide = side === '空' ? '空' : '多';
    const curKey = `${ST.tf}|${ST.cursorEndSec}`;

    // 按下去有回应，再按同方向能收回（与主站完全一致）
    if (ST.qo.open && ST.qo.sym === targetSym && ST.qo.side === targetSide && ST.qo.barTime === curKey) {
      qoClose();
      return;
    }

    const reopenSame = ST.qo.barTime === curKey && ST.qo.sym === targetSym;
    ST.qo.sym = targetSym;
    if (ST.focusSym !== targetSym) setFocusSym(targetSym);
    if (!reopenSame) {
      ST.qo.entry = null;
      ST.qo.tp = null;
      ST.qo.note = '';
      ST.qo.presetId = null;
      ST.qo.stopMethod = 'bar';
      ST.qo.stopPicked = true;
      ST.qo.targetMargin = null;
      ST.qo.riskPct = MS?.loadStopRiskPct ? MS.loadStopRiskPct(10) : (ST.qo.riskPct || 10);
      ST.qo.margin = Math.max(0, Math.floor(ST.portfolio?.balance ?? 0));
      ST.qo.leverage = 1;
    } else if (targetSide !== ST.qo.side && (ST.qo.stopMethod === 'chart' || ST.qo.stopMethod === 'manual')) {
      ST.qo.stopMethod = 'bar';
      ST.qo.stopPicked = true;
    }
    if (ST.mobSheet) closeMobSheets();
    if (ST.isCompact && ST.drawerOpen) { ST.drawerOpen = false; renderDrawer(); }
    ST.qo.side = targetSide;
    ST.qo.barTime = curKey;
    ST.qo.err = '';
    ST.qo.open = true;
    qoRecalc(!reopenSame);
    qoRender();
  }

  function qoClose() {
    ST.qo.open = false;
    ST.qo.mobMore = false;
    ST.qo.err = '';
    qoClearLines();
    const el = document.getElementById('cdQuickOrder');
    if (el) {
      el.style.transform = '';
      el.classList.remove('qo-dragging');
      el.hidden = true;
    }
    document.getElementById('cryptoDrillModal')?.classList.remove('is-qo-open');
    document.body.classList.remove('cd-qo-open');
    resizeVisibleCharts();
  }

  function qoSelectStopMethod(m) {
    const sp = C().STOP_TIER_SPEC[m];
    if (!sp) return false;
    if (ST.qo.stops[m] == null) {
      ST.qo.err = `${sp.label}止损在当前 K 线不可用`;
      qoRender();
      return false;
    }
    ST.qo.stopMethod = m;
    ST.qo.stopPicked = true;
    ST.qo.stop = ST.qo.stops[m];
    ST.qo.err = '';
    if (ST.qo.riskPct != null) qoApplyLinkedRiskSizing();
    qoRender();
    return true;
  }

  function qoToggleMin() {
    ST.qo.min = !ST.qo.min;
    savePrefs();
    qoRender();
  }

  function qoSizeByRisk(riskPct = 10) {
    const pct = Number(riskPct);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) return;
    ST.qo.riskPct = +pct.toFixed(2);
    MS?.saveStopRiskPct?.(ST.qo.riskPct);
    qoApplyLinkedRiskSizing({ notify: true });
    qoRender();
  }

  function qoSubmit() {
    if (!ST.qo.open || !ST.drill || !ST.lastFrame || !ST.portfolio) return;
    const sym = ST.qo.sym;
    const fs = ST.lastFrame.perSym[sym];
    if (!fs) return;
    const entry = qoEntryPx();
    const prec = C().calcPrecision(entry || fs.curBar.close);
    if (!(entry > 0)) { ST.qo.err = '开仓价须大于 0'; qoRender(); return; }
    if (ST.qo.stop != null) {
      const okStop = ST.qo.side === '空' ? ST.qo.stop > entry : ST.qo.stop < entry;
      if (!okStop) {
        ST.qo.err = ST.qo.side === '空' ? '空单止损须高于开仓价' : '多单止损须低于开仓价';
        qoRender();
        return;
      }
    }
    if (ST.qo.riskPct != null) qoApplyLinkedRiskSizing();
    const margin = qoCurrentMargin();
    const lev = Math.max(0.01, +(Number(ST.qo.leverage) || 1).toFixed(2));
    const entryTags = [
      ...[...ST.qo.selEntry].map(qoFmtEntry),
      ...[...ST.qo.cryptoTags],
    ];
    const step = getBaseStep(ST.drill, ST.cursorEndSec);
    const res = ST.portfolio.openPosition({
      sym, tf: ST.tf || ST.drill.baseTf, side: ST.qo.side, price: entry,
      t: fs.curBar.time, clockEndSec: ST.cursorEndSec, step,
      capital: margin,
      leverage: lev,
      stop: ST.qo.stop,
      tp: ST.qo.tp,
      tags: entryTags,
      logic: ST.qo.note || entryTags.join(' + ') || `${ST.qo.expect}·快速开单`,
    });
    if (!res.ok) {
      ST.qo.err = res.error;
      qoRender();
      return;
    }
    ST.qo.note = '';
    ST.qo.barTime = null;
    savePrefs();
    qoClose();
    renderFrame({ fitMode: 'none' });
    try {
      root.MirrorDrawer?.notifyDecisionCommit?.({
        decision: ST.qo.side === '空' ? 'short' : 'long',
        sym,
        tf: ST.tf || ST.drill.baseTf,
        t0: fs.curBar.time,
        mode: 'crypto',
      });
    } catch {}
    const levTxt = MS?.fmtLev ? MS.fmtLev(lev) : `${lev}x`;
    const openedPosId = res.pos.id;
    root.showToast?.(`✓ 已${ST.qo.side} ${displaySymLabel(sym)} @ ${fmtPx(entry, prec)} · ${levTxt}`, 'ok', {
      ms: 4800,
      action: { label: '↩ 撤单', onClick: () => quickCancelOne(openedPosId) },
    });
  }

  function qoSigOpts() {
    return { prefix: 'cdqo', selEntry: ST.qo.selEntry, autoEntry: ST.qo.autoEntry, maLevels: ST.qo.maLevels, autoMaLevels: ST.qo.autoMaLevels };
  }
  const qoStopBtnsHtml = (compact, entry) => MS.QO.renderStopBtns({
    prefix: 'cdqo', stops: ST.qo.stops, stopMethod: ST.qo.stopMethod, stopPicked: ST.qo.stopPicked,
    entry, compact, fmtPrice: px => fmtPx(px),
  });
  const qoRiskBtnsHtml = () => MS.QO.renderRiskBtns({ prefix: 'cdqo', riskPct: ST.qo.riskPct, presets: MS.STOP_RISK_PRESETS });
  const qoCatRowHtml = key => MS.QO.renderCatRow(key, qoSigOpts());
  const qoCustomCatRowsHtml = () => MS.QO.renderCustomCatRows(qoSigOpts());
  const qoMobileSignalsRowHtml = () => MS.QO.renderMobileSignalsRow({
    ...qoSigOpts(), side: ST.qo.side,
    extraCryptoTags: (C().CRYPTO_ENTRY_TAGS || []).slice(0, 5),
    selCryptoTags: ST.qo.cryptoTags,
  });

  function qoRender() {
    const el = document.getElementById('cdQuickOrder');
    if (!el) return;
    const modal = document.getElementById('cryptoDrillModal');
    if (!ST.qo.open || !ST.drill || !ST.lastFrame || !ST.portfolio) {
      el.hidden = true;
      modal?.classList.remove('is-qo-open');
      document.body.classList.remove('cd-qo-open');
      qoClearLines();
      return;
    }
    const sym = ST.qo.sym;
    const fs = ST.lastFrame.perSym[sym];
    if (!fs) {
      el.hidden = true;
      modal?.classList.remove('is-qo-open');
      document.body.classList.remove('cd-qo-open');
      return;
    }

    const entry = qoEntryPx();
    const prec = C().calcPrecision(entry || fs.curBar.close);
    const margin = qoCurrentMargin();
    const avail = Math.max(0, Math.floor(ST.portfolio.balance));
    const lev = Math.max(0.01, +(Number(ST.qo.leverage) || 1).toFixed(2));
    const eq = qoAccountEquity();
    const risk = ST.qo.stop != null ? C().riskAt(entry, ST.qo.stop, ST.qo.side, margin, lev) : null;
    const riskTxt = MS.QO.fmtRiskHtml(risk, eq);
    const stopPct = (ST.qo.stop != null && entry > 0)
      ? `${((ST.qo.stop / entry - 1) * 100) >= 0 ? '+' : ''}${((ST.qo.stop / entry - 1) * 100).toFixed(2)}%`
      : '—';
    const isLong = ST.qo.side !== '空';
    const expBtns = MS.QO.renderExpectBtns({ attrName: 'data-cdqo-exp', expect: ST.qo.expect });
    const tpls = qoTemplates();
    const showTplKbd = ST.symbols.length <= 1;

    const symPills = ST.symbols.length > 1
      ? `<div class="seg qo-syms" title="切换下单品种 (快捷键 1/2/3)">` +
        ST.symbols.map(s => `<button type="button" data-cdqo-sym="${s}" class="${s === sym ? 'active' : ''}"><i class="cd-sym-dot" style="background:${C().SYMBOLS[s].color}"></i>${esc(displaySymLabel(s))}</button>`).join('') +
        '</div>'
      : `<span class="qo-sym-tag"><i class="cd-sym-dot" style="background:${C().SYMBOLS[sym].color}"></i><b>${esc(displaySymLabel(sym))}</b></span>`;

    const allSigLabels = [...[...ST.qo.selEntry].map(qoFmtEntry), ...[...ST.qo.cryptoTags]];
    const stepStr = String(Math.pow(10, -prec));

    el.classList.toggle('qo-is-long', isLong);
    el.classList.toggle('qo-is-short', !isLong);

    if (ST.isCompact) {
      const moreOpen = !!ST.qo.mobMore;
      const stopPxTxt = ST.qo.stop != null ? fmtPx(ST.qo.stop, prec) : '未设';
      const stopPctShort = (ST.qo.stop != null && entry > 0) ? `${((ST.qo.stop / entry - 1) * 100).toFixed(1)}%` : '—';
      const tpMetaTxt = ST.qo.tp != null ? `<em class="qo-dim">· 盈 ${fmtPx(ST.qo.tp, prec)}</em>` : '';

      el.classList.add('qo-mobile');
      el.classList.toggle('qo-mob-more-open', moreOpen);
      el.classList.remove('qo-min');

      el.innerHTML = MS.QO.renderMobileDock({
        prefix: 'cdqo', side: ST.qo.side, moreOpen, sigLabels: allSigLabels, requireSig: false, submitAct: 'submit',
        topBannerHtml: ST.symbols.length > 1 ? `<div class="qo-mob-sym-row">${symPills}</div>` : '',
        stopControlHtml: qoStopBtnsHtml(false, entry),
        riskBtnsHtml: qoRiskBtnsHtml(),
        riskPct: ST.qo.riskPct,
        displayMargin: margin,
        stopPxTxt, stopPctShort, tpMetaTxt,
        mobRiskTxt: qoFmtMobRisk(risk, eq),
        mobSignalsHtml: qoMobileSignalsRowHtml(),
        expBtnsHtml: expBtns,
        marginMin: 10, marginMax: avail, margin, lev,
        entryFieldHtml: ST.mode === 'blind'
          ? `<div class="qo-mob-field"><span>开仓价</span><b class="qo-num">${fmtPx(entry, prec)}</b></div>`
          : `<label class="qo-mob-field"><span>开仓价</span><input class="qo-inp qo-entry" type="number" step="any" value="${ST.qo.entry ?? ''}" placeholder="${fmtPx(fs.curBar.close, prec)}"></label>`,
        stop: ST.qo.stop, stopStep: stepStr,
        mobExtraRowsHtml: `
          <div class="qo-mob-tp-row">
            <label class="qo-mob-field"><span>止盈价（可选）</span><input class="qo-inp qo-tp" type="number" step="${stepStr}" value="${ST.qo.tp ?? ''}" placeholder="可选"></label>
            <button type="button" class="btn qo-btn qo-rr-btn" data-cdqo-rr="2" title="按 2R 设置目标止盈">2R</button>
            <button type="button" class="btn qo-btn qo-rr-btn" data-cdqo-rr="3" title="按 3R 设置目标止盈">3R</button>
          </div>`,
        mobToolsHtml: `
          <button type="button" class="btn qo-risk-btn" data-cdqo-act="manage-tags">🏷 管理标签</button>`,
        mobTemplatesHtml: `<div class="qo-mob-subrow"><span class="qo-k">模板</span>${MS.QO.renderTemplatePills({ prefix: 'cdqo', tpls, presetId: ST.qo.presetId, showKbd: false, showAddBtn: true, emptyText: '暂无模板' })}</div>`,
        note: ST.qo.note, noteMaxLen: 200, notePlaceholder: '开单备注 / 联动观察（可选）',
        err: ST.qo.err,
      });
    } else if (ST.qo.min) {
      el.classList.remove('qo-mobile', 'qo-mob-more-open');
      el.classList.add('qo-min');
      el.innerHTML = MS.QO.renderDesktopMinDock({
        prefix: 'cdqo', side: ST.qo.side, sigLabels: allSigLabels, requireSig: false, submitAct: 'submit', lev,
        symPillsHtml: symPills,
        stopControlHtml: qoStopBtnsHtml(true, entry),
        riskBtnsHtml: qoRiskBtnsHtml(),
        riskPct: ST.qo.riskPct,
        entryTxt: fmtPx(entry, prec),
        stopTxt: ST.qo.stop != null ? fmtPx(ST.qo.stop, prec) : '—',
        stopPct,
        displayMargin: margin,
        marginTitle: `开仓保证金 ${margin.toLocaleString('en-US')}U / 可用 ${avail.toLocaleString('en-US')}U`,
        riskTxt,
        moreBtnTitle: '展开全部信号/止盈/参数设置 (H)',
        err: ST.qo.err,
      });
    } else {
      el.classList.remove('qo-mobile', 'qo-mob-more-open', 'qo-min');
      const cryptoChips = C().CRYPTO_ENTRY_TAGS.slice(0, 5).map(t =>
        `<button type="button" class="qo-chip${ST.qo.cryptoTags.has(t) ? ' on' : ''}" data-cdqo-ctag="${esc(t)}">${esc(t)}</button>`
      ).join('');
      const hasQuickCatalog = qoEntryCatalog().length > 0;

      el.innerHTML = MS.QO.renderDesktopFullDock({
        prefix: 'cdqo', side: ST.qo.side, submitAct: 'submit', lev,
        symPillsHtml: symPills,
        expBtnsHtml: expBtns,
        entryControlHtml: ST.mode === 'blind'
          ? `<b class="qo-num">${fmtPx(entry, prec)}</b>`
          : `<input class="qo-inp qo-entry" type="number" step="any" value="${ST.qo.entry ?? ''}" placeholder="${fmtPx(fs.curBar.close, prec)}" title="留空 = 当前收盘价">`,
        stop: ST.qo.stop, stopStep: stepStr, stopInputExtra: 'placeholder="止损价"',
        stopPct, stopBtnsHtml: qoStopBtnsHtml(false, entry),
        margin, marginMin: 10, marginMax: avail,
        marginLabelTitle: `可用保证金 ${avail.toLocaleString('en-US')}U`,
        riskBtnsHtml: qoRiskBtnsHtml(),
        riskPct: ST.qo.riskPct,
        topExtraControlsHtml: `
          <label class="qo-k">止盈<input class="qo-inp qo-tp" type="number" step="${stepStr}" value="${ST.qo.tp ?? ''}" placeholder="可选"></label>
          <button type="button" class="btn qo-btn qo-rr-btn" data-cdqo-rr="2" title="按 2R 设置目标止盈">2R</button>
          <button type="button" class="btn qo-btn qo-rr-btn" data-cdqo-rr="3" title="按 3R 设置目标止盈">3R</button>`,
        riskTxt,
        signalRowsHtml: `
          ${hasQuickCatalog ? `
            <div class="qo-row"><span class="qo-k qo-lbl">均线</span>${qoCatRowHtml('ma')}
              <button type="button" class="qo-addtpl" data-cdqo-act="manage-tags" title="管理开平仓标签" style="margin-left:auto">管理标签</button></div>
            <div class="qo-row"><span class="qo-k qo-lbl">裸K</span>${qoCatRowHtml('kline')}<span class="qo-gap"></span><span class="qo-k qo-lbl qo-lbl-sm">动能</span>${qoCatRowHtml('mom')}</div>
            <div class="qo-row"><span class="qo-k qo-lbl">结构</span>${qoCatRowHtml('struct')}</div>
            ${qoCustomCatRowsHtml()}
          ` : ''}
          <div class="qo-row"><span class="qo-k qo-lbl">联动</span>${cryptoChips}${!hasQuickCatalog ? '<button type="button" class="qo-addtpl" data-cdqo-act="manage-tags" style="margin-left:auto">管理标签</button>' : ''}</div>`,
        templatesHtml: MS.QO.renderTemplatePills({ prefix: 'cdqo', tpls, presetId: ST.qo.presetId, showKbd: showTplKbd, showAddBtn: true, emptyText: '' }),
        note: ST.qo.note, noteMaxLen: 200, notePlaceholder: '备注（回车下单）',
        err: ST.qo.err,
      });
    }

    el.hidden = false;
    modal?.classList.add('is-qo-open');
    document.body.classList.add('cd-qo-open');
    qoDrawLines();
    resizeVisibleCharts();
  }

  function qoBindDockEvents(el) {
    if (!el || el._cdQoBound) return;
    el._cdQoBound = true;

    window.addEventListener('chanlun:tags-changed', () => {
      if (ST.open && ST.qo.open) qoRender();
    });

    // 移动端顶栏把手下滑手势：与练习模式共用 MS.QO.bindSwipeDown
    MS.QO.bindSwipeDown(el, {
      dragSelector: '[data-cdqo-drag]',
      isEnabled: () => ST.isCompact && !ST.isLandscape,
      isMoreOpen: () => ST.qo.mobMore,
      onCollapseMore: () => { ST.qo.mobMore = false; qoRender(); },
      onClose: () => qoClose(),
    });

    const syncLiveAutoLevDom = () => {
      const levTxt = MS?.fmtLev ? MS.fmtLev(ST.qo.leverage) : `${ST.qo.leverage}x`;
      el.querySelectorAll('.qo-auto-lev b, .qo-live-lev').forEach(b => { b.textContent = levTxt; });
      const goBtn = el.querySelector('.qo-go');
      if (goBtn) {
        const isLong = ST.qo.side !== '空';
        const kbd = goBtn.querySelector('kbd');
        goBtn.innerHTML = `确认${isLong ? '开多' : '开空'} · ${levTxt}${kbd ? ' <kbd>Enter</kbd>' : ''}`;
      }
      const mInp = el.querySelector('.qo-margin');
      if (mInp && document.activeElement !== mInp && ST.qo.margin != null) mInp.value = String(ST.qo.margin);
      const entry = qoEntryPx();
      if (Number.isFinite(entry) && entry > 0 && ST.portfolio) {
        const prec = C().calcPrecision(entry);
        const pctEl = el.querySelector('.qo-stop-pct');
        if (pctEl) {
          pctEl.textContent = ST.qo.stop != null
            ? `${((ST.qo.stop / entry - 1) * 100).toFixed(ST.isCompact ? 1 : 2)}%`
            : '—';
        }
        const mobStopPx = el.querySelector('.qo-mob-stop-px');
        if (mobStopPx) mobStopPx.textContent = ST.qo.stop != null ? fmtPx(ST.qo.stop, prec) : '未设';
        const eq = qoAccountEquity();
        const margin = qoCurrentMargin();
        const risk = ST.qo.stop != null ? C().riskAt(entry, ST.qo.stop, ST.qo.side, margin, ST.qo.leverage) : null;
        const riskEl = el.querySelector('.qo-risk');
        if (riskEl) riskEl.innerHTML = ST.isCompact ? MS.QO.fmtMobRiskHtml(risk, eq) : MS.QO.fmtRiskHtml(risk, eq);
        const mobMarginEl = el.querySelector('.qo-mob-margin-val b');
        if (mobMarginEl && MS?.QO?.fmtCompactMargin) mobMarginEl.textContent = MS.QO.fmtCompactMargin(margin);
      }
    };

    el.addEventListener('click', e => {
      const t = e.target;
      const symB = t.closest('[data-cdqo-sym]');
      if (symB) { setFocusSym(symB.dataset.cdqoSym); return; }

      const sideB = t.closest('[data-cdqo-side]');
      if (sideB) {
        const nextSide = sideB.dataset.cdqoSide;
        if (nextSide !== ST.qo.side) {
          ST.qo.side = nextSide;
          ST.qo.tp = null;
          if (ST.qo.stopMethod === 'chart' || ST.qo.stopMethod === 'manual') ST.qo.stopMethod = 'bar';
          ST.qo.err = '';
          qoRecalc(false);
          qoRender();
        }
        return;
      }

      const stopB = t.closest('[data-cdqo-stop]');
      if (stopB) { qoSelectStopMethod(stopB.dataset.cdqoStop); return; }

      const srB = t.closest('[data-cdqo-stop-risk]');
      if (srB) {
        const pct = Number(srB.dataset.cdqoStopRisk);
        if (Number.isFinite(pct) && pct > 0) {
          ST.qo.riskPct = pct;
          MS?.saveStopRiskPct?.(pct);
          qoApplyLinkedRiskSizing({ notify: true });
          qoRender();
        }
        return;
      }

      const expB = t.closest('[data-cdqo-exp]');
      if (expB) { ST.qo.expect = expB.dataset.cdqoExp; savePrefs(); qoRender(); return; }

      const rrB = t.closest('[data-cdqo-rr]');
      if (rrB) {
        const entry = qoEntryPx();
        if (!(ST.qo.stop > 0) || !(entry > 0)) {
          ST.qo.err = '请先选定止损位再按盈亏比设止盈';
          qoRender();
          return;
        }
        const rr = Number(rrB.dataset.cdqoRr);
        const dist = Math.abs(entry - ST.qo.stop);
        const tpPx = ST.qo.side === '空' ? entry - dist * rr : entry + dist * rr;
        if (tpPx > 0) {
          ST.qo.tp = +tpPx.toFixed(C().calcPrecision(entry));
          ST.qo.err = '';
          qoRender();
        }
        return;
      }

      const maLvB = t.closest('[data-cdqo-malv]');
      if (maLvB) {
        const id = maLvB.dataset.cdqoMalv;
        const cur = qoMaLevelOf(id);
        const next = root.QuickCore?.nextMaLevel?.(id, cur);
        if (next) {
          ST.qo.maLevels[id] = next;
          ST.qo.touchedMaLevels.add(id);
          ST.qo.selEntry.add(id);
          ST.qo.rejectedEntry.delete(id);
          if (!ST.qo.autoEntry.has(id)) ST.qo.manualEntry.add(id);
          ST.qo.presetId = null;
          qoRender();
        }
        return;
      }

      const entryB = t.closest('[data-cdqo-entry]');
      if (entryB) {
        const id = entryB.dataset.cdqoEntry;
        if (ST.qo.selEntry.has(id)) {
          ST.qo.selEntry.delete(id);
          ST.qo.manualEntry.delete(id);
          if (ST.qo.autoEntry.has(id)) ST.qo.rejectedEntry.add(id);
        } else {
          ST.qo.selEntry.add(id);
          ST.qo.rejectedEntry.delete(id);
          if (!ST.qo.autoEntry.has(id)) ST.qo.manualEntry.add(id);
        }
        ST.qo.presetId = null;
        qoRender();
        return;
      }

      const ctagB = t.closest('[data-cdqo-ctag]');
      if (ctagB) {
        const tag = ctagB.dataset.cdqoCtag;
        if (ST.qo.cryptoTags.has(tag)) ST.qo.cryptoTags.delete(tag);
        else ST.qo.cryptoTags.add(tag);
        ST.qo.presetId = null;
        qoRender();
        return;
      }

      const tplB = t.closest('[data-cdqo-tpl]');
      if (tplB) { qoApplyTemplate(+tplB.dataset.cdqoTpl); return; }

      const tplDelB = t.closest('[data-cdqo-tpl-del]');
      if (tplDelB) {
        MS.QO.deleteTemplateWithUndo(+tplDelB.dataset.cdqoTplDel, {
          load: qoTemplates, save: qoSaveTemplates,
          getPresetId: () => ST.qo.presetId, setPresetId: v => { ST.qo.presetId = v; },
          isOpen: () => ST.open && ST.qo.open, onRender: () => qoRender(),
        });
        return;
      }

      const actB = t.closest('[data-cdqo-act]');
      if (actB) {
        const act = actB.dataset.cdqoAct;
        if (act === 'close') qoClose();
        else if (act === 'toggle-min') qoToggleMin();
        else if (act === 'toggle-mob-more') { ST.qo.mobMore = !ST.qo.mobMore; qoRender(); }
        else if (act === 'save-tpl') qoSaveTemplate();
        else if (act === 'manage-tags') root.TagStore?.openStudio?.({ tab: 'manage', phase: 'entry' });
        else if (act === 'size-risk') qoSizeByRisk(Number(actB.dataset.rp) || 10);
        else if (act === 'submit') qoSubmit();
      }
    });

    el.addEventListener('input', e => {
      const t = e.target;
      if (t.classList.contains('qo-note')) { ST.qo.note = t.value; return; }
      if (t.classList.contains('qo-entry')) {
        const v = Number(t.value);
        ST.qo.entry = t.value.trim() && Number.isFinite(v) && v > 0 ? v : null;
        qoResetStop();
        syncLiveAutoLevDom();
        qoDrawLines();
        return;
      }
      if (t.classList.contains('qo-stop')) {
        const v = Number(t.value);
        ST.qo.stop = t.value.trim() && Number.isFinite(v) && v > 0 ? v : null;
        ST.qo.stopMethod = 'manual';
        ST.qo.stopPicked = ST.qo.stop != null;
        if (ST.qo.riskPct != null) qoApplyLinkedRiskSizing();
        syncLiveAutoLevDom();
        qoDrawLines();
        return;
      }
      if (t.classList.contains('qo-tp')) {
        const v = Number(t.value);
        ST.qo.tp = t.value.trim() && Number.isFinite(v) && v > 0 ? v : null;
        qoDrawLines();
        return;
      }
      if (t.classList.contains('qo-margin')) {
        const v = Number(t.value);
        if (Number.isFinite(v) && v > 0) {
          ST.qo.targetMargin = v;
          ST.qo.margin = v;
          if (ST.qo.riskPct != null) qoApplyLinkedRiskSizing();
          syncLiveAutoLevDom();
        }
        return;
      }
      if (t.classList.contains('qo-risk-inp')) {
        const v = Number(t.value);
        if (Number.isFinite(v) && v > 0 && v <= 100) {
          ST.qo.riskPct = +v.toFixed(2);
          MS?.saveStopRiskPct?.(ST.qo.riskPct);
          qoApplyLinkedRiskSizing();
          syncLiveAutoLevDom();
        }
      }
    });

    el.addEventListener('change', e => {
      if (e.target.matches('.qo-entry, .qo-stop, .qo-tp, .qo-margin, .qo-risk-inp')) {
        if (e.target.classList.contains('qo-entry')) qoResetStop();
        else if (e.target.matches('.qo-stop, .qo-margin, .qo-risk-inp') && ST.qo.riskPct != null) {
          qoApplyLinkedRiskSizing({ notify: e.target.classList.contains('qo-risk-inp') });
        }
        qoRender();
      }
    });
  }

  const openOrderPopover = qoOpen;
  const closeOrderPopover = qoClose;

  function canCancelPos(pos) {
    if (!pos || ST.revealed || !ST.portfolio) return false;
    if (!Array.isArray(pos.entries) || pos.entries.length !== 1) return false;
    if (pos.openedClockEndSec == null || Number(pos.openedClockEndSec) !== Number(ST.cursorEndSec)) return false;
    return !ST.portfolio.closedTrades.some(t => t.pid === pos.id);
  }

  function quickCancelOne(posId) {
    if (!ST.portfolio || ST.revealed) return false;
    const res = ST.portfolio.cancelPosition?.(posId, ST.cursorEndSec);
    if (!res?.ok) {
      root.showToast?.(`⚠ ${res?.error || '仅支持在开仓当根 K 线内撤单'}`, 'warn', 1800);
      return false;
    }
    renderFrame({ fitMode: 'none' });
    root.showToast?.(`↩ 已撤单 ${displaySymLabel(res.pos.sym)} #${res.pos.id}，退回保证金 ${Math.round(res.refunded)}U`, 'info', 2000);
    return true;
  }

  function quickBeOne(posId) {
    if (!ST.portfolio || !ST.lastFrame) return;
    const p = ST.portfolio.positions.find(x => String(x.id) === String(posId));
    if (!p) return;
    const px = ST.lastFrame.perSym[p.sym]?.curBar?.close;
    const res = ST.portfolio.pushBreakeven(p.id, px);
    if (res.ok) {
      renderFrame({ fitMode: 'none' });
      root.showToast?.(`🛡 ${displaySymLabel(p.sym)} #${p.id} 止损已推至保本均价`, 'ok', 1800);
    } else {
      root.showToast?.(res.reason === 'already_protected' ? '✓ 已处于保本位' : '⚠ 尚未脱离成本', 'info', 1600);
    }
  }

  function quickBeAll() {
    if (!ST.portfolio || !ST.lastFrame) return;
    const prices = {};
    for (const s of ST.lastFrame.symbols) prices[s] = ST.lastFrame.perSym[s]?.curBar?.close;
    const moved = ST.portfolio.pushAllBreakeven(prices);
    if (moved.length) {
      renderFrame({ fitMode: 'none' });
      root.showToast?.(`🛡 已一键推保本 ${moved.length} 笔浮盈持仓`, 'ok', 2000);
    } else {
      root.showToast?.('当前没有可推保本的浮盈持仓', 'info', 1600);
    }
  }

  function quickCloseOne(posId, ratio = 1, reason = '手动平仓') {
    if (!ST.portfolio || !ST.lastFrame) return;
    const p = ST.portfolio.positions.find(x => String(x.id) === String(posId));
    if (!p) return;
    const fs = ST.lastFrame.perSym[p.sym];
    if (!fs) return;
    const step = getBaseStep(ST.drill, ST.cursorEndSec);
    const res = ST.portfolio.closePosition(p.id, {
      price: fs.curBar.close, t: fs.curBar.time, clockEndSec: ST.cursorEndSec, step, ratio, reason,
    });
    if (res.ok) {
      const prices = {};
      for (const s of ST.lastFrame.symbols) prices[s] = ST.lastFrame.perSym[s]?.curBar?.close;
      ST.portfolio.recordCurve(step, prices);
      renderFrame({ fitMode: 'none' });
      try {
        root.MirrorDrawer?.notifyDecisionCommit?.({
          decision: p.side === '空' ? 'short' : 'long',
          sym: p.sym,
          tf: ST.tf || ST.drill.baseTf,
          t0: fs.curBar.time,
          mode: 'crypto',
        });
      } catch {}
      root.showToast?.(`✓ ${displaySymLabel(p.sym)} ${ratio < 1 ? `减仓 ${Math.round(ratio * 100)}%` : '全平'} ${fmtU(res.trade.pnl_u)}`, res.trade.pnl_u >= 0 ? 'ok' : 'warn', 2200);
    }
  }

  async function confirmRevealDrill() {
    if (!ST.drill || ST.revealed) return;
    const hasOpen = !!(ST.portfolio?.positions?.length);
    const ok = await root.uiDialog?.confirm({
      title: '提前揭示答案？',
      body: hasOpen
        ? `当前仍有 ${ST.portfolio.positions.length} 笔未平仓位，揭示时将按当前收盘价结算并展示真实日期。`
        : '将立即揭晓本局真实品种与日期，并进入复盘与盲视重审。',
      confirmLabel: '揭示答案',
      tone: 'warn',
    });
    if (ok && ST.drill && !ST.revealed) revealDrill(false);
  }

  async function quickAddProfit(posId) {
    if (!ST.portfolio || !ST.lastFrame) return;
    const p = ST.portfolio.positions.find(x => x.id === posId);
    if (!p) return;
    const fs = ST.lastFrame.perSym[p.sym];
    if (!fs) return;
    const b = C().addBudgetOf(p, fs.curBar.close);
    if (b.avail < 10) {
      root.showToast?.('当前浮盈不足，暂无法使用浮盈加仓', 'warn', 2000);
      return;
    }
    const p25 = Math.max(10, Math.floor(b.avail * 0.25));
    const p50 = Math.max(10, Math.floor(b.avail * 0.5));
    const p100 = Math.floor(b.avail);
    const raw = await root.uiDialog?.prompt({
      title: `浮盈加仓 · ${displaySymLabel(p.sym)}`,
      body: `可用浮盈预算 ${b.avail.toFixed(1)}U（本笔浮盈再投入，不占用可用余额）`,
      label: '加仓本金 (U)',
      defaultValue: String(p50),
      inputMode: 'decimal',
      confirmLabel: '确认加仓',
      presets: [
        { label: `25% (${p25}U)`, value: p25 },
        { label: `50% (${p50}U)`, value: p50 },
        { label: `加满 100% (${p100}U)`, value: p100 },
      ],
    });
    if (raw == null || raw === '') return;
    const cap = Number(raw);
    if (!ST.portfolio || !ST.lastFrame) return;
    const step = getBaseStep(ST.drill, ST.cursorEndSec);
    const res = ST.portfolio.addPosition(posId, {
      price: fs.curBar.close, t: fs.curBar.time, clockEndSec: ST.cursorEndSec, step, capital: cap, leverage: p.entries[0].leverage,
    });
    if (!res.ok) {
      root.showToast?.(`⚠ ${res.error}`, 'warn', 2200);
      return;
    }
    renderFrame({ fitMode: 'none' });
    root.showToast?.(`✓ 已浮盈加仓 ${displaySymLabel(p.sym)} +${Math.round(cap)}U`, 'ok', 2000);
  }

  function toggleMark(kind) {
    if (!ST.drill) return;
    const sym = ST.focusSym;
    const curBar = ST.lastFrame?.perSym?.[sym]?.curBar;
    const t = curBar?.time ?? ST.drill.timeline[ST.cursorIdx];
    const step = getBaseStep(ST.drill, ST.cursorEndSec);
    const idx = ST.marks.findIndex(m => m.sym === sym && (m.clockEndSec === ST.cursorEndSec || m.time === t));
    if (idx >= 0) {
      if (ST.marks[idx].kind === kind) ST.marks.splice(idx, 1);
      else ST.marks[idx].kind = kind;
    } else {
      ST.marks.push({ sym, time: t, clockEndSec: ST.cursorEndSec, tf: ST.tf, step, kind });
    }
    renderMarkers();
    renderTransport();
  }

  // ==================== 右侧抽屉：持仓明细 & 加密战绩历史 ====================

  function getCryptoHistory() {
    const psStore = getPracticeStore();
    if (typeof psStore?.list !== 'function') return [];
    return psStore.list().filter(s => s && s.mode === 'crypto_intraday');
  }

  function renderDrawer() {
    const el = document.getElementById('cdDrawer');
    if (!el) return;
    if (ST.drawerOpen && ST.mobSheet) closeMobSheets();
    el.hidden = !ST.drawerOpen;
    syncMobBackdrop();
    if (!ST.drawerOpen) return;

    const headHtml = `
      ${ST.isCompact && !ST.isLandscape ? '<div class="cd-sheet-handle" id="cdDrawerHandle"><span></span></div>' : ''}
      <div class="cd-dr-head">
        <div class="cd-dr-tabs">
          <button type="button" class="cd-tab${ST.drawerTab === 'positions' ? ' is-active' : ''}" data-dr-tab="positions">持仓与成交</button>
          <button type="button" class="cd-tab${ST.drawerTab === 'history' ? ' is-active' : ''}" data-dr-tab="history">加密战绩与回看</button>
        </div>
        <button type="button" class="cd-mini-btn" id="cdDrawerClose">✕</button>
      </div>`;

    let bodyHtml = '';
    if (ST.drawerTab === 'positions') {
      const pf = ST.portfolio;
      const f = ST.lastFrame;
      const openList = pf?.positions || [];
      const closedList = pf?.closedTrades || [];

      const openHtml = openList.length
        ? openList.map(p => {
            const px = f?.perSym?.[p.sym]?.curBar?.close ?? C().posAvgEntryOf(p);
            const prec = C().calcPrecision(px);
            const avg = C().posAvgEntryOf(p);
            const pnl = C().posPnlAt(p, px);
            const r = C().posRAt(p, px);
            const be = C().posBeState(p, px);
            const bud = C().addBudgetOf(p, px);
            return `<div class="cd-pos-card">
              <div class="cd-pc-top">
                <span><i class="cd-sym-dot" style="background:${C().SYMBOLS[p.sym].color}"></i><b>${esc(displaySymLabel(p.sym))}</b> <span class="cd-side-badge ${p.side === '多' ? 'is-long' : 'is-short'}">${p.side} ${p.entries[0].leverage}x</span>${p.entries.length > 1 ? ` <small>+${p.entries.length - 1}加</small>` : ''}</span>
                <b class="tnum ${pnl >= 0 ? 'cd-up' : 'cd-dn'}">${fmtU(pnl)}${r != null ? ` (${r >= 0 ? '+' : ''}${r.toFixed(2)}R)` : ''}</b>
              </div>
              <div class="cd-pc-meta tnum">均价 ${fmtPx(avg, prec)} → 现价 ${fmtPx(px, prec)} · 保证金 ${Math.round(C().posMarginOf(p))}U</div>
              <div class="cd-pc-sl">
                <span>SL <input type="number" class="cd-mini-inp tnum" data-edit-sl="${p.id}" value="${p.stop ?? ''}" placeholder="未设" step="${Math.pow(10, -prec)}"></span>
                <span>TP <input type="number" class="cd-mini-inp tnum" data-edit-tp="${p.id}" value="${p.tp ?? ''}" placeholder="未设" step="${Math.pow(10, -prec)}"></span>
                <button type="button" class="cd-mini-btn" data-save-sltp="${p.id}">改</button>
              </div>
              <div class="cd-pc-acts">
                <button type="button" class="cd-mini-btn${be.ready ? ' is-ready' : ''}" data-dr-be="${p.id}" ${be.canBe ? '' : 'disabled'}>🛡 保本</button>
                <button type="button" class="cd-mini-btn" data-dr-add="${p.id}" ${bud.avail >= 10 ? '' : 'disabled'} title="可用浮盈 ${bud.avail.toFixed(0)}U">+浮盈加仓</button>
                <button type="button" class="cd-mini-btn" data-dr-close="${p.id}" data-ratio="0.25">平¼</button>
                <button type="button" class="cd-mini-btn" data-dr-close="${p.id}" data-ratio="0.5">平½</button>
                <button type="button" class="cd-mini-btn is-danger" data-dr-close="${p.id}" data-ratio="1">全平</button>
              </div>
            </div>`;
          }).join('')
        : '<div class="cd-empty">当前空仓。选中任意品种窗格后按 <kbd>B</kbd> 做多 / <kbd>S</kbd> 做空。</div>';

      const closedHtml = closedList.length
        ? `<table class="cd-tbl"><thead><tr><th>品种</th><th>向</th><th>入→出</th><th>比例</th><th class="num">盈亏</th></tr></thead><tbody>` +
          closedList.slice().reverse().map((t, idx) => {
            const pk = root.ReviewAuditCore?.posKeyOfTrade ? root.ReviewAuditCore.posKeyOfTrade(t, t.symbol, idx) : '';
            return `<tr${ST.revealed && pk ? ` data-dr-audit-pk="${esc(pk)}" style="cursor:pointer" title="点击进入该笔交易的逐点盲视重审"` : ''}>
            <td><b>${esc(displaySymLabel(t.symbol))}</b></td>
            <td>${esc(t.side)}${t.adds ? `+${t.adds}` : ''}</td>
            <td class="tnum">${t.entry}→${t.exit_price}</td>
            <td class="tnum">${t.partial ? `${Math.round(t.ratio * 100)}%` : '100%'}</td>
            <td class="num tnum ${t.pnl_u >= 0 ? 'cd-up' : 'cd-dn'}">${fmtU(t.pnl_u)}</td>
          </tr>`;
          }).join('') + '</tbody></table>'
        : '<div class="cd-empty">本局暂无已平仓记录。</div>';

      bodyHtml = `
        <div class="cd-dr-sec">
          <div class="cd-dr-sec-t">在仓持仓 (${openList.length})</div>
          ${openHtml}
        </div>
        <div class="cd-dr-sec">
          <div class="cd-dr-sec-t">本局已平仓明细 (${closedList.length})${ST.revealed && closedList.length ? ' <small style="opacity:.7">· 点击行重审</small>' : ''}</div>
          ${closedHtml}
        </div>`;
    } else {
      const allHist = getCryptoHistory();
      const drillCat = root.TagStore?.getDrillCatalog?.() || {
        struct: root.ReviewAuditCore?.FALLBACK_DRILL_STRUCT || [],
        focus: root.ReviewAuditCore?.FALLBACK_DRILL_FOCUS || [],
      };
      const diffDefs = root.ReviewAuditCore?.DRILL_DIFFICULTIES || [];
      const tierOf = s => (root.ReviewAuditCore?.repracticeTierOf ? root.ReviewAuditCore.repracticeTierOf(s) : ((s.drillEval?.starred || s.drillEval?.valueTier === 'core') ? 'repeat' : ''));
      const diffOf = s => (root.ReviewAuditCore?.normalizeDifficulty ? root.ReviewAuditCore.normalizeDifficulty(s.drillEval?.difficulty) : String(s.drillEval?.difficulty || ''));
      const matchTagToken = (arr, target) => {
        if (!Array.isArray(arr) || !arr.length) return false;
        const clean = String(target || '').replace(/^drill:/, '');
        return arr.some(x => x === target || x === clean || String(x).replace(/^drill:/, '') === clean);
      };
      const repeatPool = root.ReviewAuditCore?.listRepracticeCandidates
        ? root.ReviewAuditCore.listRepracticeCandidates(allHist, {
            tier: 'repeat',
            mode: 'crypto',
            sym: ST.historySymFilter,
            tf: ST.historyTfFilter,
            structTag: ST.historyStructFilter,
            focusTag: ST.historyFocusFilter,
            difficulty: ST.historyDiffFilter,
          })
        : allHist.filter(s => tierOf(s) === 'repeat').map(session => ({ session }));
      const filtered = allHist.filter(s => {
        if (ST.historyTfFilter !== 'ALL' && s.tf !== ST.historyTfFilter) return false;
        if (ST.historySymFilter !== 'ALL' && !(s.symbols || String(s.sym).split('+')).includes(ST.historySymFilter)) return false;
        const t = tierOf(s);
        if ((ST.historyValFilter === 'repeat' || ST.historyValFilter === 'starred') && t !== 'repeat') return false;
        if (ST.historyValFilter === 'ref' && t !== 'ref') return false;
        if (ST.historyValFilter === 'noise' && t !== 'noise') return false;
        if (ST.historyValFilter === 'loss' && !((Number(s.pnl) || 0) < 0 || s.cond === '爆仓')) return false;
        if (ST.historyValFilter === 'win' && !((Number(s.pnl) || 0) > 0)) return false;
        if (ST.historyStructFilter !== 'ALL' && !matchTagToken(s.drillEval?.structTags, ST.historyStructFilter)) return false;
        if (ST.historyFocusFilter !== 'ALL' && !matchTagToken(s.drillEval?.focusTags, ST.historyFocusFilter)) return false;
        if (ST.historyDiffFilter !== 'ALL' && diffOf(s) !== ST.historyDiffFilter) return false;
        return true;
      });
      const finished = filtered.filter(s => s.cond === '完成' || s.cond === '爆仓');
      const totPnl = finished.reduce((a, s) => a + (Number(s.pnl) || 0), 0);
      let ordCnt = 0;
      let winCnt = 0;
      const bySym = { BTC: { n: 0, w: 0, pnl: 0 }, ETH: { n: 0, w: 0, pnl: 0 }, SOL: { n: 0, w: 0, pnl: 0 } };
      for (const s of finished) {
        const psList = Array.isArray(s.perSymbol) ? s.perSymbol : [];
        for (const ps of psList) {
          ordCnt += ps.orders || 0;
          winCnt += ps.wins || 0;
          if (bySym[ps.sym]) {
            bySym[ps.sym].n += ps.orders || 0;
            bySym[ps.sym].w += ps.wins || 0;
            bySym[ps.sym].pnl += Number(ps.pnl) || 0;
          }
        }
      }
      const wr = ordCnt ? `${((winCnt / ordCnt) * 100).toFixed(1)}%` : '—';
      const chronoFin = finished.slice().reverse();
      let cumPnl = 0;
      const totalPts = [{ x: 0, y: 0, delta: 0, label: '起点', meta: '' }];
      for (let i = 0; i < chronoFin.length; i++) {
        const s = chronoFin[i];
        const p = Number(s.pnl) || 0;
        cumPnl = +(cumPnl + p).toFixed(2);
        const dt = s.ts ? new Date(s.ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : `#${i + 1}`;
        const symsStr = (s.symbols || String(s.sym || '').split('+')).join('+');
        totalPts.push({
          x: i + 1,
          y: cumPnl,
          delta: p,
          label: `第${i + 1}局`,
          meta: `${dt} · ${symsStr} ${s.tf || ''} · ${s.cond || ''}`,
          flagged: !!s.flag,
        });
      }
      const totalCurveHtml = totalPts.length > 1
        ? `<button type="button" class="tr-total-curve-card" id="cdHistTotalCurveBtn" style="margin-top:8px;width:100%" title="点击放大查看加密演练累计资金曲线">
             <div class="tr-total-curve-meta">
               <b>加密累计资金曲线 ⤢</b>
               <span>${chronoFin.length} 局累计 ${fmtU(cumPnl)} · 点击放大</span>
             </div>
             ${buildEquitySparkSvg(totalPts.map(pt => ({ eq: pt.y, cf: pt.y })), 0)}
           </button>`
        : '';

      const auditProfileHtml = root.ReviewAuditUI?.renderAuditProfileHtml
        ? root.ReviewAuditUI.renderAuditProfileHtml(finished, { symFilter: ST.historySymFilter, title: '三阶段决策失误画像' })
        : '';

      const listHtml = filtered.length
        ? filtered.slice(0, 60).map(s => {
            const dt = new Date(s.ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
            const symsStr = (s.symbols || String(s.sym || '').split('+')).join('+');
            const condCls = s.cond === '爆仓' ? 'is-bad' : (s.cond === '放弃' || s.cond === '中断') ? 'is-muted' : 'is-ok';
            const isNoise = tierOf(s) === 'noise';
            const hasCurve = Array.isArray(s.curve) && s.curve.length >= 2;
            const hasTrades = (Array.isArray(s.trades) && s.trades.length > 0) || (Array.isArray(s.missedSpots) && s.missedSpots.length > 0);
            const regimeTagHtml = root.PracticeGoals?.renderRegimeBadgeHtml
              ? root.PracticeGoals.renderRegimeBadgeHtml(s, { compact: true })
              : '';
            const valBadgeHtml = root.ReviewAuditUI?.renderValueBadgeHtml
              ? root.ReviewAuditUI.renderValueBadgeHtml(s, { compact: true })
              : '';
            const structTagsHtml = root.ReviewAuditUI?.renderDrillTagsHtml
              ? root.ReviewAuditUI.renderDrillTagsHtml(s, { max: 5, includeFocus: true, includeDifficulty: true })
              : '';
            const auditProgHtml = root.ReviewAuditUI?.renderAuditProgressBadgeHtml
              ? root.ReviewAuditUI.renderAuditProgressBadgeHtml(s)
              : '';
            return `<div class="cd-hist-item${isNoise ? ' is-noise' : ''}">
              <div class="cd-hi-top">
                <span><b>${esc(symsStr)}</b> · <span class="cd-tag">${esc(s.tf)}</span> <span class="cd-cond ${condCls}">${esc(s.cond)}</span> ${valBadgeHtml} ${regimeTagHtml} ${auditProgHtml}</span>
                <b class="tnum ${(s.pnl || 0) >= 0 ? 'cd-up' : 'cd-dn'}">${fmtU(s.pnl || 0)}</b>
              </div>
              <div class="cd-hi-meta">${esc(s.drill || '')} · ${s.steps}/${s.maxSteps}根 · ${dt}${s.repeatOfSessionId ? ' · 🔄二刷' : ''}</div>
              ${structTagsHtml ? `<div class="cd-hi-tags">${structTagsHtml}</div>` : ''}
              ${s.drillEval?.note ? `<div class="cd-hi-note">“${esc(s.drillEval.note)}”</div>` : ''}
              <div class="cd-hi-acts" style="display:flex;gap:5px;flex-wrap:wrap;align-items:center">
                <button type="button" class="cd-mini-btn" data-replay-sid="${s.id}" title="载入揭示态完整回看">📼 回看</button>
                ${hasTrades ? `<button type="button" class="cd-mini-btn is-audit-mini" data-audit-sid="${s.id}" title="载入并开启逐笔盲视重审，可把值得练的决策收入题库">🎯 重审</button>` : ''}
                <button type="button" class="cd-mini-btn" data-retry-sid="${s.id}" title="用同一品种与起点重新盲练二刷（揭示时自动对比前后战绩）">🔄 二刷</button>
                ${hasCurve ? `<button type="button" class="cd-mini-btn" data-curve-sid="${s.id}" title="放大查看本局资金曲线">📈 曲线</button>` : ''}
                <button type="button" class="cd-mini-btn" data-del-sid="${s.id}" style="margin-left:auto" title="删除本局记录（6 秒内可撤销）">🗑</button>
              </div>
            </div>`;
          }).join('')
        : '<div class="cd-empty">当前筛选下暂无记录。可切换筛选或完成新盲测后归档于此。</div>';

      bodyHtml = `
        <div class="cd-dr-sec">
          <div class="cd-hist-filters">
            <select id="cdHistTf" class="cd-sel" aria-label="按周期筛选">
              <option value="ALL"${ST.historyTfFilter === 'ALL' ? ' selected' : ''}>全部周期</option>
              ${C().TF_LIST.map(t => `<option value="${t}"${ST.historyTfFilter === t ? ' selected' : ''}>${t}</option>`).join('')}
            </select>
            <select id="cdHistSym" class="cd-sel" aria-label="按品种筛选">
              <option value="ALL"${ST.historySymFilter === 'ALL' ? ' selected' : ''}>全部品种</option>
              ${C().SYMBOL_ORDER.map(s => `<option value="${s}"${ST.historySymFilter === s ? ' selected' : ''}>${s}</option>`).join('')}
            </select>
            <select id="cdHistVal" class="cd-sel" aria-label="按二刷价值筛选">
              <option value="ALL"${ST.historyValFilter === 'ALL' ? ' selected' : ''}>二刷价值</option>
              <option value="repeat"${(ST.historyValFilter === 'repeat' || ST.historyValFilter === 'starred') ? ' selected' : ''}>🔁 值得反复练</option>
              <option value="ref"${ST.historyValFilter === 'ref' ? ' selected' : ''}>📌 典型参考</option>
              <option value="noise"${ST.historyValFilter === 'noise' ? ' selected' : ''}>⊘ 噪音跳过</option>
              <option value="loss"${ST.historyValFilter === 'loss' ? ' selected' : ''}>📉 上次亏损</option>
              <option value="win"${ST.historyValFilter === 'win' ? ' selected' : ''}>📈 上次盈利</option>
            </select>
            <select id="cdHistStruct" class="cd-sel" aria-label="按行情结构筛选">
              <option value="ALL"${ST.historyStructFilter === 'ALL' ? ' selected' : ''}>全部结构</option>
              ${(drillCat.struct || []).map(it => `<option value="${esc(it.key || it.id)}"${ST.historyStructFilter === (it.key || it.id) ? ' selected' : ''}>${esc(it.label)}</option>`).join('')}
            </select>
            <select id="cdHistFocus" class="cd-sel" aria-label="按训练焦点筛选">
              <option value="ALL"${ST.historyFocusFilter === 'ALL' ? ' selected' : ''}>全部焦点</option>
              ${(drillCat.focus || []).map(it => `<option value="${esc(it.key || it.id)}"${ST.historyFocusFilter === (it.key || it.id) ? ' selected' : ''}>${esc(it.label)}</option>`).join('')}
            </select>
            <select id="cdHistDiff" class="cd-sel" aria-label="按难度筛选">
              <option value="ALL"${ST.historyDiffFilter === 'ALL' ? ' selected' : ''}>全部难度</option>
              ${diffDefs.map(d => `<option value="${esc(d.id)}"${ST.historyDiffFilter === d.id ? ' selected' : ''}>${d.icon} ${esc(d.label)}</option>`).join('')}
            </select>
          </div>
          <div class="cd-hist-cta-row">
            ${repeatPool.length ? `<button type="button" class="cd-btn is-repractice-cta" id="cdStartRepracticeBtn" title="随机抽取标记为「值得反复练」的历史区间盲测二刷，揭示时自动对照上次战绩">🔁 二刷「值得反复练」(${repeatPool.length}局)</button>` : ''}
            <button type="button" class="cd-btn" id="cdHistCalBtn" title="打开复盘日历按月查看每日复盘次数、平均盈亏与胜率">📅 日历</button>
          </div>
          <div class="cd-stat-grid">
            <div class="cd-stat-box"><span>完赛局数</span><b>${finished.length}</b></div>
            <div class="cd-stat-box"><span>总盈亏</span><b class="${totPnl >= 0 ? 'cd-up' : 'cd-dn'}">${fmtU(totPnl)}</b></div>
            <div class="cd-stat-box"><span>完整单胜率</span><b>${wr}</b></div>
          </div>
          <div class="cd-sym-stats">
            ${C().SYMBOL_ORDER.map(s => {
              const x = bySym[s];
              return `<span class="cd-ss-pill"><i class="cd-sym-dot" style="background:${C().SYMBOLS[s].color}"></i>${s}: ${x.n}单 <b class="${x.pnl >= 0 ? 'cd-up' : 'cd-dn'}">${fmtU(x.pnl)}</b></span>`;
            }).join('')}
          </div>
          ${totalCurveHtml}
          ${auditProfileHtml}
        </div>
        <div class="cd-dr-sec">
          <div class="cd-dr-sec-t">历史记录 (${filtered.length})</div>
          ${listHtml}
        </div>`;
    }

    el.innerHTML = `${headHtml}<div class="cd-dr-body">${bodyHtml}</div>`;

    document.getElementById('cdDrawerClose')?.addEventListener('click', () => { ST.drawerOpen = false; renderDrawer(); });
    document.getElementById('cdDrawerHandle')?.addEventListener('click', () => { ST.drawerOpen = false; renderDrawer(); });
    el.querySelectorAll('[data-dr-tab]').forEach(b => b.addEventListener('click', () => {
      ST.drawerTab = b.dataset.drTab;
      renderDrawer();
    }));

    el.querySelectorAll('[data-dr-audit-pk]').forEach(tr => tr.addEventListener('click', () => {
      ST.drawerOpen = false;
      renderDrawer();
      root.ReviewAuditUI?.openAuditDock?.('crypto', { posKey: tr.dataset.drAuditPk });
    }));

    el.querySelectorAll('[data-save-sltp]').forEach(b => b.addEventListener('click', () => {
      const id = Number(b.dataset.saveSltp);
      const pos = ST.portfolio?.positions?.find(p => p.id === id);
      if (!pos) return;
      const slRaw = String(el.querySelector(`[data-edit-sl="${id}"]`)?.value ?? '').trim();
      const tpRaw = String(el.querySelector(`[data-edit-tp="${id}"]`)?.value ?? '').trim();
      const refPrice = ST.lastFrame?.perSym?.[pos.sym]?.curBar?.close ?? C().posAvgEntryOf(pos);
      const res = ST.portfolio?.updateStopTp(id, {
        stop: slRaw === '' ? null : Number(slRaw),
        tp: tpRaw === '' ? null : Number(tpRaw),
        refPrice,
      });
      if (!res?.ok) {
        root.showToast?.(`⚠ ${res?.error || '止损/止盈参数无效'}`, 'warn', 2200);
        return;
      }
      renderFrame({ fitMode: 'none' });
      root.showToast?.('✓ 已更新止损/止盈', 'ok', 1400);
    }));
    el.querySelectorAll('[data-dr-be]').forEach(b => b.addEventListener('click', () => quickBeOne(Number(b.dataset.drBe))));
    el.querySelectorAll('[data-dr-add]').forEach(b => b.addEventListener('click', () => quickAddProfit(Number(b.dataset.drAdd))));
    el.querySelectorAll('[data-dr-close]').forEach(b => b.addEventListener('click', () => {
      quickCloseOne(Number(b.dataset.drClose), Number(b.dataset.ratio));
    }));

    document.getElementById('cdHistTf')?.addEventListener('change', e => { ST.historyTfFilter = e.target.value; renderDrawer(); });
    document.getElementById('cdHistSym')?.addEventListener('change', e => { ST.historySymFilter = e.target.value; renderDrawer(); });
    document.getElementById('cdHistVal')?.addEventListener('change', e => { ST.historyValFilter = e.target.value; renderDrawer(); });
    document.getElementById('cdHistStruct')?.addEventListener('change', e => { ST.historyStructFilter = e.target.value; renderDrawer(); });
    document.getElementById('cdHistFocus')?.addEventListener('change', e => { ST.historyFocusFilter = e.target.value; renderDrawer(); });
    document.getElementById('cdHistDiff')?.addEventListener('change', e => { ST.historyDiffFilter = e.target.value; renderDrawer(); });
    document.getElementById('cdStartRepracticeBtn')?.addEventListener('click', () => {
      ST.drawerOpen = false;
      renderDrawer();
      launchRepracticeDrill({
        sym: ST.historySymFilter,
        tf: ST.historyTfFilter,
        structTag: ST.historyStructFilter,
        focusTag: ST.historyFocusFilter,
        difficulty: ST.historyDiffFilter,
      });
    });
    document.getElementById('cdHistCalBtn')?.addEventListener('click', async () => {
      const opts = { sym: ST.historySymFilter || 'ALL', mode: 'crypto' };
      if (typeof root.openReviewCalendar === 'function') root.openReviewCalendar(opts);
      else await root.LazyFeatures?.ensure?.('calendar').then(() => root.openReviewCalendar?.(opts)).catch(() => {});
    });
    document.getElementById('cdHistTotalCurveBtn')?.addEventListener('click', () => {
      const allH = getCryptoHistory().filter(s => {
        if (ST.historyTfFilter !== 'ALL' && s.tf !== ST.historyTfFilter) return false;
        if (ST.historySymFilter !== 'ALL' && !(s.symbols || String(s.sym).split('+')).includes(ST.historySymFilter)) return false;
        return s.cond === '完成' || s.cond === '爆仓';
      }).slice().reverse();
      let cSum = 0;
      const pts = [{ x: 0, y: 0, delta: 0, label: '起点', meta: '' }];
      for (let i = 0; i < allH.length; i++) {
        const s = allH[i];
        const p = Number(s.pnl) || 0;
        cSum = +(cSum + p).toFixed(2);
        const dt = s.ts ? new Date(s.ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : `#${i + 1}`;
        const symsStr = (s.symbols || String(s.sym || '').split('+')).join('+');
        pts.push({ x: i + 1, y: cSum, delta: p, label: `第${i + 1}局`, meta: `${dt} · ${symsStr} ${s.tf || ''} · ${s.cond || ''}`, flagged: !!s.flag });
      }
      const scope = `${ST.historyTfFilter === 'ALL' ? '全部周期' : ST.historyTfFilter} · ${ST.historySymFilter === 'ALL' ? '全部品种' : ST.historySymFilter}`;
      root.openEquityCurveModal?.({
        title: '加密短线演练 · 累计资金曲线',
        subtitle: `${scope} · 共 ${allH.length} 局`,
        mode: 'pnl',
        base: 0,
        xUnit: '局',
        points: pts,
      });
    });
    el.querySelectorAll('[data-replay-sid]').forEach(b => b.addEventListener('click', () => {
      const sid = Number(b.dataset.replaySid);
      const row = getCryptoHistory().find(x => x.id === sid);
      if (!row || !Number.isFinite(row.startTs)) return;
      ST.drawerOpen = false;
      renderDrawer();
      startNewDrill({
        symbols: row.symbols || String(row.sym || 'BTC').split('+'),
        tf: row.tf || '1H',
        mode: 'blind',
        forward: row.maxSteps || 200,
        targetStartSec: row.startTs,
        startRevealed: true,
        reviewSession: row,
      });
    }));
    el.querySelectorAll('[data-audit-sid]').forEach(b => b.addEventListener('click', () => {
      const sid = Number(b.dataset.auditSid);
      const row = getCryptoHistory().find(x => x.id === sid);
      if (!row || !Number.isFinite(row.startTs)) return;
      ST.drawerOpen = false;
      renderDrawer();
      startNewDrill({
        symbols: row.symbols || String(row.sym || 'BTC').split('+'),
        tf: row.tf || '1H',
        mode: 'blind',
        forward: row.maxSteps || 200,
        targetStartSec: row.startTs,
        startRevealed: true,
        reviewSession: row,
        openAudit: true,
      });
    }));
    el.querySelectorAll('[data-retry-sid]').forEach(b => b.addEventListener('click', () => {
      const sid = Number(b.dataset.retrySid);
      const row = getCryptoHistory().find(x => x.id === sid);
      if (!row || !Number.isFinite(row.startTs)) return;
      ST.drawerOpen = false;
      renderDrawer();
      startNewDrill({
        symbols: row.symbols || String(row.sym || 'BTC').split('+'),
        tf: row.tf || '1H',
        mode: 'blind',
        forward: row.maxSteps || 200,
        targetStartSec: row.startTs,
        startRevealed: false,
        repeatOfSessionId: row.id,
      });
      root.showToast?.('🔄 已载入盲测二刷（揭示答案后自动对照上次战绩）', 'info', 2400);
    }));
    el.querySelectorAll('[data-curve-sid]').forEach(b => b.addEventListener('click', () => {
      const sid = Number(b.dataset.curveSid);
      const row = getCryptoHistory().find(x => x.id === sid);
      if (!row || !Array.isArray(row.curve) || row.curve.length < 2) return;
      const cap0 = Number(row.capital0 || row.capital) || 100000;
      const symsStr = (row.symbols || String(row.sym || '').split('+')).join('+');
      const dt = row.ts ? new Date(row.ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
      root.openEquityCurveModal?.({
        title: `加密演练资金曲线 · ${symsStr} ${row.tf || ''}`,
        subtitle: `${dt} · ${row.cond || ''} · 本金 ${cap0.toLocaleString('en-US')}U · ${row.steps || 0}/${row.maxSteps || 200} 根`,
        mode: 'equity',
        base: cap0,
        xUnit: '根',
        points: row.curve.map((pt, i) => ({
          x: pt.step ?? i,
          y: pt.eq,
          cf: pt.cf,
          label: `T+${pt.step ?? i}`,
        })),
      });
    }));
    el.querySelectorAll('[data-curate-sid]').forEach(b => b.addEventListener('click', () => {
      const sid = Number(b.dataset.curateSid);
      if (!Number.isFinite(sid)) return;
      if (typeof root.LazyFeatures !== 'undefined') root.LazyFeatures.ensure('qbank').then(() => root.QBankUI?.curateSession?.(sid));
      else root.QBankUI?.curateSession?.(sid);
    }));
    el.querySelectorAll('[data-del-sid]').forEach(b => b.addEventListener('click', async () => {
      const sid = Number(b.dataset.delSid);
      const psStore = getPracticeStore();
      const row = getCryptoHistory().find(x => x.id === sid);
      if (!row || typeof psStore?.remove !== 'function') return;
      const full = typeof psStore.getFull === 'function' ? ((await psStore.getFull(sid)) || row) : row;
      await psStore.remove(sid);
      renderDrawer();
      renderHeader();
      try {
        if (typeof root.renderTrainerSessions === 'function') root.renderTrainerSessions();
        if (typeof root.renderTrainerStats === 'function') root.renderTrainerStats();
      } catch {}
      root.showToast?.(`🗑 已删除 ${row.sym || ''} ${row.tf || ''} 记录`, 'info', {
        ms: 6000,
        action: {
          label: '撤销',
          onClick: async () => {
            await psStore.put(full);
            renderDrawer();
            renderHeader();
            try {
              if (typeof root.renderTrainerSessions === 'function') root.renderTrainerSessions();
              if (typeof root.renderTrainerStats === 'function') root.renderTrainerStats();
            } catch {}
            root.showToast?.('✓ 已撤销删除', 'ok', 1800);
          },
        },
      });
    }));
  }

  // ==================== 键盘快捷键（工坊打开时拦截，绝不污染主站） ====================

  let _cdEscArmedUntil = 0;

  function onKeyDown(e) {
    if (!ST.open) return;
    if (root.uiDialog?.isOpen?.() || root.isEquityCurveModalOpen?.() || root.isCoverageAtlasOpen?.() || root.isReviewCalendarOpen?.()
      || root.isTagStudioOpen?.() || root.isPostTradeTagOpen?.()
      || (root.isReviewAuditExpanded ? root.isReviewAuditExpanded() : root.isReviewAuditOpen?.())
      || root.MirrorDrawer?.isOpen?.() || root.isKbdModalOpen?.() || root.isSymPaletteOpen?.()
      || (document.getElementById('qbankStudioRoot') && !document.getElementById('qbankStudioRoot').hidden)
      || !!document.getElementById('qbankModalBackdrop')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target?.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    const qoEl = document.getElementById('cdQuickOrder');
    const inQo = !!(qoEl && qoEl.contains(e.target));

    if (typing) {
      if (ST.qo.open && inQo) {
        if (e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); e.target.blur(); qoSubmit(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); e.target.blur(); qoClose(); }
      } else if (e.key === 'Escape') {
        e.preventDefault(); e.stopImmediatePropagation(); e.target.blur?.();
      }
      return;
    }

    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    // 底部停靠开仓卡打开时，独占主站同款开仓快捷键 (L/P/A 切三档止损, H 展开/精简, Enter 确认, Esc 收起)
    if (ST.qo.open) {
      if (k === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); qoClose(); return; }
      if (k === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); qoSubmit(); return; }
      if (k === 'h') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (ST.isCompact) { ST.qo.mobMore = !ST.qo.mobMore; qoRender(); }
        else qoToggleMin();
        return;
      }
      if (k === 'l' || k === 'p' || k === 'a') {
        e.preventDefault();
        e.stopImmediatePropagation();
        qoSelectStopMethod({ l: 'bar', p: 'swing', a: 'atr' }[k]);
        return;
      }
      if (k === 'b' || k === 's') {
        e.preventDefault();
        e.stopImmediatePropagation();
        qoOpen(k === 'b' ? '多' : '空');
        return;
      }
      if (ST.symbols.length > 1) {
        if (k === '1' && ST.symbols[0]) { e.preventDefault(); e.stopImmediatePropagation(); setFocusSym(ST.symbols[0]); return; }
        if (k === '2' && ST.symbols[1]) { e.preventDefault(); e.stopImmediatePropagation(); setFocusSym(ST.symbols[1]); return; }
        if (k === '3' && ST.symbols[2]) { e.preventDefault(); e.stopImmediatePropagation(); setFocusSym(ST.symbols[2]); return; }
      } else if (/^[1-9]$/.test(k)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        qoApplyTemplate(+k - 1);
        return;
      }
      // 避免开仓条打开时 Space/→/R/P/E/Q/W/V/X 穿透触发步进或平仓
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      const openPopPanels = document.querySelectorAll('#cryptoDrillModal .cd-pop-panel:not([hidden])');
      if (openPopPanels.length) {
        openPopPanels.forEach(p => {
          p.hidden = true;
          const btn = p.closest('.cd-pop')?.querySelector('[data-cd-pop]');
          btn?.setAttribute('aria-expanded', 'false');
          btn?.classList.remove('is-pop-open');
        });
        return;
      }
      if (hasActiveDrawingState()) { cancelActiveDrawingState(); return; }
      if (ST.mobSheet) { closeMobSheets(); return; }
      if (root.PosManager?.isOpen?.()) { root.PosManager.toggle(false); return; }
      if (ST.zoomSym) { toggleZoomSym(ST.zoomSym); return; }
      if (ST.drawerOpen) { ST.drawerOpen = false; renderDrawer(); return; }
      if (hasActiveBlindProgress()) {
        const now = Date.now();
        if (now > _cdEscArmedUntil) {
          _cdEscArmedUntil = now + 2600;
          root.showToast?.('再按一次 Esc 退出加密复盘（当前盲测进度已自动暂存）', 'info', 2500);
          return;
        }
        _cdEscArmedUntil = 0;
      }
      closeStudio();
      return;
    }

    if (ST.pendingDraft) return;

    if (e.key === 'ArrowRight' || e.key === ' ') {
      e.preventDefault();
      e.stopImmediatePropagation();
      stepForward(e.shiftKey ? 5 : 1);
      return;
    }

    if (k === 'p') { e.preventDefault(); e.stopImmediatePropagation(); togglePlay(); }
    else if (k === 'v') { e.preventDefault(); e.stopImmediatePropagation(); root.PosManager?.toggle?.(); }
    else if (k === 'x') { e.preventDefault(); e.stopImmediatePropagation(); root.PosManager?.openQuickClose?.({ preferredSym: ST.focusSym }); }
    else if (k === '1' && ST.symbols[0]) { e.preventDefault(); e.stopImmediatePropagation(); setFocusSym(ST.symbols[0]); }
    else if (k === '2' && ST.symbols[1]) { e.preventDefault(); e.stopImmediatePropagation(); setFocusSym(ST.symbols[1]); }
    else if (k === '3' && ST.symbols[2]) { e.preventDefault(); e.stopImmediatePropagation(); setFocusSym(ST.symbols[2]); }
    else if (k === '0' && ST.zoomSym) { e.preventDefault(); e.stopImmediatePropagation(); toggleZoomSym(ST.zoomSym); }
    else if (k === 'f' && ST.symbols.length > 1) { e.preventDefault(); e.stopImmediatePropagation(); toggleZoomSym(ST.focusSym); }
    else if (k === 'b') { e.preventDefault(); e.stopImmediatePropagation(); qoOpen('多'); }
    else if (k === 's') { e.preventDefault(); e.stopImmediatePropagation(); qoOpen('空'); }
    else if (k === 'e') { e.preventDefault(); e.stopImmediatePropagation(); quickBeAll(); }
    else if (k === 'q') { e.preventDefault(); e.stopImmediatePropagation(); toggleMark('signal'); }
    else if (k === 'w') { e.preventDefault(); e.stopImmediatePropagation(); toggleMark('watch'); }
    else if (k === 'h') {
      e.preventDefault();
      e.stopImmediatePropagation();
      setDrawTool(ST.drawTool === 'hline' ? null : 'hline');
    }
    else if (k === 'l') {
      e.preventDefault();
      e.stopImmediatePropagation();
      setDrawTool(ST.drawTool === 'trend' ? null : 'trend');
    }
    else if (k === 'r' && ST.mode === 'blind' && ST.drill && !ST.revealed) {
      e.preventDefault();
      e.stopImmediatePropagation();
      confirmRevealDrill();
    }
    else if (k === 'n' && ST.mode === 'blind' && ST.revealed) {
      e.preventDefault();
      e.stopImmediatePropagation();
      startNewDrill();
    }
  }

  // ==================== DOM 与 Scoped CSS 注入 ====================

  const injectStyles = () => MS.injectStyleOnce('cdStudioStyles', `
      #cryptoDrillModal[hidden], #cryptoDrillModal [hidden] { display: none !important; }
      #cryptoDrillModal { --cd-sat: env(safe-area-inset-top, 0px); --cd-sab: env(safe-area-inset-bottom, 0px); --cd-sal: env(safe-area-inset-left, 0px); --cd-sar: env(safe-area-inset-right, 0px); position: fixed; inset: 0; z-index: 960; height: 100dvh; display: flex; flex-direction: column; background: var(--bg, #090c10); color: var(--ink, #e2e8f0); font-family: var(--font-sans, system-ui, -apple-system, sans-serif); font-size: 12.5px; overscroll-behavior: contain; -webkit-tap-highlight-color: transparent; }
      html[data-theme="light"] #cryptoDrillModal { background: #f1f5f9; color: #0f172a; }
      #cryptoDrillModal .tnum { font-variant-numeric: tabular-nums; font-family: var(--font-mono, ui-monospace, monospace); }
      #cryptoDrillModal .cd-up { color: #10b981; }
      #cryptoDrillModal .cd-dn { color: #f43f5e; }
      html[data-theme="light"] #cryptoDrillModal .cd-up { color: #059669; }
      html[data-theme="light"] #cryptoDrillModal .cd-dn { color: #e11d48; }
      .cd-top { position: relative; z-index: 40; display: flex; flex-direction: column; gap: 5px; padding: calc(6px + var(--cd-sat)) calc(12px + var(--cd-sar)) 6px calc(12px + var(--cd-sal)); background: var(--surface, #11141b); border-bottom: 1px solid var(--border, rgba(255,255,255,.08)); flex-shrink: 0; }
      html[data-theme="light"] .cd-top { background: #ffffff; border-color: rgba(15,23,42,.08); }
      .cd-desk-top { display: flex; flex-direction: column; gap: 5px; }
      .cd-row { display: flex; align-items: center; gap: 6px; flex-wrap: nowrap; min-height: 30px; }
      #cdTopRow2 { gap: 5px; }
      #cdTopRow2 .cd-btn { padding: 4px 8px; }
      #cdTopRow2 .cd-seg button { padding: 3px 7px; }
      .cd-brand { display: inline-flex; align-items: center; gap: 5px; font-weight: 700; font-size: 13px; letter-spacing: -.01em; white-space: nowrap; color: var(--ink); }
      .cd-seg { display: inline-flex; align-items: center; background: var(--plane, #090b0f); border: 1px solid var(--border, rgba(255,255,255,.08)); border-radius: 8px; padding: 2px; gap: 1px; flex-shrink: 0; }
      html[data-theme="light"] .cd-seg { background: #f2f4f8; border-color: rgba(15,23,42,.08); }
      .cd-seg button { border: 0; background: transparent; color: var(--ink-2, inherit); cursor: pointer; padding: 3px 8px; border-radius: 6px; font-size: 11.5px; font-weight: 600; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; transition: background 120ms, color 120ms, transform 90ms; }
      .cd-seg button:hover { background: var(--hover, rgba(255,255,255,.06)); color: var(--ink); }
      .cd-seg button:active { transform: scale(.97); }
      .cd-seg button.is-active { background: var(--accent, #3b82f6); color: #fff; font-weight: 600; }
      .cd-sym-dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
      .cd-sel, .cd-inp { background: var(--surface-2, #171b24); color: inherit; border: 1px solid var(--border, rgba(255,255,255,.1)); border-radius: 8px; padding: 4px 8px; font-size: 12px; outline: none; }
      html[data-theme="light"] .cd-sel, html[data-theme="light"] .cd-inp { background: #f8fafc; border-color: rgba(15,23,42,.12); color: #0f172a; }
      .cd-btn { border: 1px solid var(--border, rgba(255,255,255,.1)); background: var(--surface-2, #171b24); color: var(--ink, inherit); border-radius: 8px; padding: 4px 9px; font-size: 12px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; flex-shrink: 0; transition: background 120ms, border-color 120ms, color 120ms, transform 90ms; }
      .cd-btn:hover:not(:disabled) { background: var(--panel, #1d2330); border-color: var(--border-strong); }
      .cd-btn:active:not(:disabled) { transform: scale(.97); }
      .cd-btn:disabled { opacity: .4; cursor: not-allowed; }
      .cd-btn.is-active { background: var(--accent-soft, rgba(59,130,246,.16)); border-color: var(--accent-border, #3b82f6); color: var(--accent, #60a5fa); font-weight: 600; }
      html[data-theme="light"] .cd-btn.is-active { background: rgba(0,113,227,.10); border-color: rgba(0,113,227,.36); color: #0071e3; }
      .cd-btn.is-primary { background: var(--accent, #3b82f6); border-color: var(--accent, #3b82f6); color: #fff; font-weight: 600; }
      .cd-btn.is-primary:hover:not(:disabled) { background: var(--accent-hover, #2563eb); border-color: var(--accent-hover, #2563eb); }
      .cd-btn.is-audit-cta { background: linear-gradient(135deg, #f59e0b 0%, #ea580c 100%); border-color: #f59e0b; color: #fff; font-weight: 700; padding: 4px 11px; font-size: 12px; box-shadow: 0 3px 12px rgba(245,158,11,.35); }
      .cd-btn.is-audit-cta:hover:not(:disabled) { filter: brightness(1.07); }
      .cd-btn.is-repractice-cta { background: var(--accent, #3b82f6); border-color: var(--accent, #3b82f6); color: #fff; font-weight: 600; width: 100%; justify-content: center; padding: 6px 10px; margin-bottom: 8px; }
      .cd-btn.is-repractice-cta:hover:not(:disabled) { filter: brightness(1.06); }
      .cd-btn.is-long-cta { background: var(--up, #10b981); border-color: var(--up, #10b981); color: #fff; font-weight: 600; }
      .cd-btn.is-short-cta { background: var(--down, #f43f5e); border-color: var(--down, #f43f5e); color: #fff; font-weight: 600; }
      .cd-btn.is-ready { background: rgba(16,185,129,.18); border-color: #10b981; color: #10b981; }
      .cd-btn kbd { font-size: 9.5px; opacity: .78; padding: 0 3px; border-radius: 3px; border: 1px solid currentColor; font-family: var(--font-mono, monospace); }
      .cd-pop { position: relative; display: inline-flex; flex-shrink: 0; }
      .cd-pop-panel { position: absolute; top: calc(100% + 6px); left: 0; z-index: 120; min-width: 248px; padding: 10px; border-radius: 12px; background: var(--glass-bg, rgba(17,20,27,.94)); backdrop-filter: var(--glass-blur, blur(20px)); -webkit-backdrop-filter: var(--glass-blur, blur(20px)); border: 0.5px solid var(--border-strong, rgba(255,255,255,.15)); box-shadow: 0 18px 44px rgba(0,0,0,.5); display: flex; flex-direction: column; gap: 8px; }
      .cd-pop.is-right .cd-pop-panel { left: auto; right: 0; }
      .cd-pop-panel[hidden] { display: none !important; }
      html[data-theme="light"] .cd-pop-panel { background: rgba(255,255,255,.96); border-color: rgba(15,23,42,.12); box-shadow: 0 14px 36px rgba(15,23,42,.14); }
      .cd-pop-title { font-size: 11px; font-weight: 700; color: var(--muted); letter-spacing: .02em; }
      .cd-pop-panel .cd-blind-opts, .cd-pop-panel .cd-free-opts { display: flex; flex-direction: column; gap: 7px; }
      .cd-pop-panel .cd-blind-opts[hidden], .cd-pop-panel .cd-free-opts[hidden] { display: none !important; }
      .cd-pop-panel .cd-sel, .cd-pop-panel .cd-inp { width: 100%; height: 32px; }
      .cd-grp-tools { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5px; }
      .cd-grp-tools .cd-btn { justify-content: center; padding: 5px 6px; font-size: 11.5px; }
      .cd-pop-panel .cd-seg { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; padding: 3px; width: 100%; }
      .cd-pop-panel .cd-seg button { justify-content: center; padding: 5px 6px; }
      .cd-pop-marks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px; }
      .cd-pop-marks .cd-btn { justify-content: center; }
      .cd-spacer { flex: 1; min-width: 4px; }
      .cd-sep { width: 1px; height: 16px; background: var(--border, rgba(255,255,255,.1)); flex-shrink: 0; }
      .cd-prog { position: relative; overflow: hidden; padding: 3px 8px; border-radius: 7px; border: 1px solid var(--border); font-weight: 600; font-size: 11.5px; white-space: nowrap; background: var(--surface-2); flex-shrink: 0; }
      .cd-prog::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: calc(var(--p, 0) * 100%); background: rgba(59,130,246,.22); pointer-events: none; transition: width 180ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)); }
      .cd-date-badge { font-size: 11px; color: var(--ink-2); padding: 3px 7px; white-space: nowrap; border-radius: 6px; background: var(--surface-2); flex-shrink: 0; }
      .cd-wknd-badge { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; white-space: nowrap; color: #fbbf24; background: rgba(245, 158, 11, 0.16); border: 1px solid rgba(245, 158, 11, 0.45); flex-shrink: 0; }
      .cd-wknd-badge.is-enter { animation: cdWkndPop 360ms ease-out; }
      .cd-wknd-badge[hidden] { display: none; }
      :root[data-theme="light"] .cd-wknd-badge { color: #b45309; background: rgba(245, 158, 11, 0.14); border-color: rgba(217, 119, 6, 0.46); }
      .cd-wknd-pill { display: inline-flex; align-items: center; margin-left: 4px; padding: 0 5px; border-radius: 999px; font-size: 10px; font-weight: 700; color: #fbbf24; background: rgba(245, 158, 11, 0.18); border: 1px solid rgba(245, 158, 11, 0.45); line-height: 1.45; vertical-align: baseline; }
      .cd-wknd-pill[hidden] { display: none; }
      :root[data-theme="light"] .cd-wknd-pill { color: #b45309; background: rgba(245, 158, 11, 0.15); border-color: rgba(217, 119, 6, 0.42); }
      .cd-wknd-mob { display: inline-flex; align-items: center; padding: 0 5px; margin-left: 2px; border-radius: 999px; font-size: 9.5px; font-weight: 700; color: #fbbf24; background: rgba(245, 158, 11, 0.18); border: 1px solid rgba(245, 158, 11, 0.45); }
      :root[data-theme="light"] .cd-wknd-mob { color: #b45309; background: rgba(245, 158, 11, 0.14); border-color: rgba(217, 119, 6, 0.42); }
      @keyframes cdWkndPop { 0% { transform: scale(0.92); box-shadow: 0 0 0 4px rgba(245, 158, 11, 0.34); } 100% { transform: scale(1); box-shadow: none; } }
      .cd-eq-box { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; font-size: 11.5px; flex-shrink: 0; }
      .cd-pos-drawer-btn.has-pos { border-color: var(--accent); color: var(--accent); }
      .cd-spark { vertical-align: middle; opacity: .95; }
      /* Reveal Banner: 苹果极简 2 行态，盲审打开时自动收敛为 1 行释放图表视野，收起后保留 1 行可逆展开摘要条 */
      .cd-reveal-banner { padding: 7px 12px; background: color-mix(in srgb, var(--surface) 94%, var(--accent) 6%); border-bottom: 1px solid var(--border-strong); display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
      .cd-reveal-banner.is-collapsed { padding: 4px 12px; gap: 0; }
      .cd-rev-collapsed { display: flex; align-items: center; gap: 8px; flex-wrap: nowrap; min-width: 0; }
      .cd-rev-collapsed .cd-rev-acts { margin-left: auto; }
      #cryptoDrillModal.is-compact .cd-rev-collapsed .cd-rev-meta { display: none; }
      .cd-rev-main { display: flex; align-items: center; gap: 10px; justify-content: space-between; flex-wrap: nowrap; min-width: 0; }
      .cd-rev-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
      .cd-rev-sub { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .cd-rev-title { display: inline-flex; align-items: center; gap: 5px; font-weight: 700; color: var(--accent); font-size: 12.5px; white-space: nowrap; }
      .cd-rev-meta { font-size: 11.5px; color: var(--ink-2); white-space: nowrap; }
      .cd-rev-pnl { font-size: 12px; white-space: nowrap; }
      .cd-rev-chips { display: flex; gap: 6px; flex-wrap: wrap; }
      .cd-rev-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 7px; border-radius: 6px; background: var(--surface-2); font-size: 11.5px; }
      .cd-rev-acts { display: flex; gap: 5px; align-items: center; flex-shrink: 0; }
      .cd-rev-eval-tog { display: none; }
      #cryptoDrillModal.is-audit-open .cd-reveal-banner .pg-regime-slot,
      #cryptoDrillModal.is-audit-open .cd-reveal-banner .cd-rev-sub,
      #cryptoDrillModal.is-audit-open .cd-reveal-banner .ra-repeat-cmp { display: none !important; }
      #cryptoDrillModal.is-audit-open .cd-reveal-banner { padding: 5px 12px; gap: 0; }
      #cryptoDrillModal.is-compact .cd-reveal-banner .cd-rev-eval-tog { display: inline-flex; }
      #cryptoDrillModal.is-compact .cd-reveal-banner:not(.is-mob-eval-open) .pg-regime-slot,
      #cryptoDrillModal.is-compact .cd-reveal-banner:not(.is-mob-eval-open) .cd-rev-sub { display: none; }
      #cryptoDrillModal.is-compact .cd-reveal-banner .cd-rev-main { flex-wrap: wrap; gap: 5px 6px; }
      #cryptoDrillModal.is-compact .cd-reveal-banner .cd-rev-meta { display: none; }
      #cryptoDrillModal.is-compact .cd-reveal-banner .cd-rev-acts { width: 100%; flex-wrap: wrap; gap: 5px; }
      #cryptoDrillModal.is-compact .cd-reveal-banner #cdRevNextBtn { display: none; }
      #cryptoDrillModal.is-compact .cd-reveal-banner #cdRevCloseBtn { margin-left: auto; }
      #cryptoDrillModal.is-compact .cd-reveal-banner .eq-zoom-wrap svg { max-width: 96px; height: 24px; }
      #cryptoDrillModal.is-compact .cd-reveal-banner.is-mob-eval-open { max-height: 44dvh; overflow-y: auto; }
      /* Main Body: Stage + Right Drawer */
      .cd-body { position: relative; flex: 1; min-height: 0; display: flex; overflow: hidden; }
      .cd-stage { flex: 1; min-width: 0; min-height: 0; display: grid; gap: 6px; padding: 6px; background: var(--bg, #090c10); }
      html[data-theme="light"] .cd-stage { background: #e2e8f0; }
      .cd-grid-1, .cd-grid-zoom { grid-template-columns: 1fr; grid-template-rows: 1fr; }
      .cd-grid-2-col { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr; }
      .cd-grid-2-row { grid-template-columns: 1fr; grid-template-rows: 1fr 1fr; }
      .cd-grid-3-col { grid-template-columns: repeat(3, minmax(0, 1fr)); grid-template-rows: 1fr; }
      .cd-grid-3-focus { grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr); grid-template-rows: 1fr 1fr; }
      .cd-grid-3-focus .cd-pane.is-main-slot { grid-column: 1; grid-row: 1 / span 2; }
      .cd-grid-mob-stack { grid-template-columns: 1fr; grid-auto-rows: minmax(215px, 1fr); overflow-y: auto; -webkit-overflow-scrolling: touch; }
      .cd-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--surface, #111620); border: 1.5px solid var(--border, #1f2736); border-radius: 8px; overflow: hidden; transition: border-color .15s; }
      html[data-theme="light"] .cd-pane { background: #fff; border-color: #cbd5e1; }
      .cd-pane.is-focus { border-color: #3b82f6; box-shadow: 0 0 0 1px rgba(59,130,246,.35); }
      .cd-pane-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 3px 8px; height: 30px; min-height: 30px; flex-shrink: 0; background: rgba(148,163,184,.05); border-bottom: 1px solid var(--border, #1f2736); cursor: pointer; user-select: none; overflow: hidden; }
      html[data-theme="light"] .cd-pane-head { background: #f8fafc; border-color: #e2e8f0; }
      .cd-ph-left, .cd-ph-right { display: flex; align-items: center; gap: 5px; flex-wrap: nowrap; min-width: 0; white-space: nowrap; }
      .cd-ph-left { overflow: hidden; }
      .cd-ph-right { flex-shrink: 0; }
      .cd-idx-kbd { font-size: 10px; font-weight: 700; width: 15px; height: 15px; flex-shrink: 0; border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; background: rgba(148,163,184,.16); opacity: .85; }
      .cd-pane.is-focus .cd-idx-kbd { background: #2563eb; color: #fff; opacity: 1; }
      .cd-sym-name { font-size: 12.5px; }
      .cd-ph-px { font-size: 12px; font-weight: 600; }
      .cd-ph-chg { font-size: 11px; font-weight: 600; }
      .cd-ph-rs { font-size: 10.5px; padding: 1px 5px; border-radius: 4px; background: rgba(148,163,184,.14); }
      .cd-ph-rs.is-strong { background: rgba(16,185,129,.18); color: #10b981; font-weight: 600; }
      .cd-ph-rs.is-weak { background: rgba(244,63,94,.18); color: #f43f5e; font-weight: 600; }
      .cd-ph-1d { font-size: 10.5px; padding: 1px 5px; border-radius: 4px; background: rgba(148,163,184,.12); opacity: .9; overflow: hidden; text-overflow: ellipsis; }
      .cd-ph-1d.is-bull { background: rgba(16,185,129,.14); color: #10b981; }
      .cd-ph-1d.is-bear { background: rgba(244,63,94,.14); color: #f43f5e; }
      .cd-ph-forming { font-size: 10px; font-weight: 600; padding: 1px 5px; border-radius: 4px; background: rgba(245,158,11,.16); color: #f59e0b; border: 1px solid rgba(245,158,11,.36); line-height: 1.35; flex-shrink: 0; }
      .cd-hud-forming { color: #f59e0b; font-weight: 600; margin-left: 2px; }
      #cryptoDrillModal [data-cd-tf].is-loading { opacity: .68; cursor: wait; position: relative; }
      #cryptoDrillModal [data-cd-tf].is-loading::after { content: '·'; margin-left: 2px; animation: cdPulse .7s ease-in-out infinite; }
      @keyframes cdPulse {
        0%, 100% { opacity: .25; }
        50% { opacity: 1; }
      }
      .cd-pos-chip { display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; border-radius: 5px; font-size: 11px; border: 1px solid var(--border, #283246); }
      .cd-pos-chip.is-up { background: rgba(16,185,129,.14); border-color: rgba(16,185,129,.4); color: #10b981; }
      .cd-pos-chip.is-dn { background: rgba(244,63,94,.14); border-color: rgba(244,63,94,.4); color: #f43f5e; }
      .cd-chip-act { border: 0; background: rgba(148,163,184,.2); color: inherit; cursor: pointer; border-radius: 3px; padding: 0 4px; font-size: 10.5px; line-height: 16px; }
      .cd-chip-act.is-ready { background: #10b981; color: #fff; }
      .cd-chip-act.is-close { background: rgba(244,63,94,.28); color: #fff; }
      .cd-mini-btn { border: 1px solid var(--border, #283246); background: rgba(148,163,184,.08); color: inherit; border-radius: 5px; padding: 2px 7px; font-size: 11px; cursor: pointer; }
      .cd-mini-btn:hover:not(:disabled) { background: rgba(148,163,184,.2); }
      .cd-mini-btn:disabled { opacity: .4; cursor: not-allowed; }
      .cd-mini-btn.is-ready { border-color: #10b981; color: #10b981; }
      .cd-mini-btn.is-danger { border-color: rgba(244,63,94,.45); color: #f43f5e; }
      .cd-mini-btn.is-audit-mini { background: linear-gradient(135deg, rgba(245,158,11,.24), rgba(234,88,12,.22)); border-color: #f59e0b; color: #fbbf24; font-weight: 700; }
      html[data-theme="light"] .cd-mini-btn.is-audit-mini { background: #fef3c7; border-color: #d97706; color: #b45309; }
      .cd-chart-wrap { position: relative; flex: 1; min-height: 0; }
      .cd-chart-host { position: absolute; inset: 0; }
      .cd-chart-hud { position: absolute; top: 4px; left: 8px; z-index: 5; pointer-events: none; display: flex; gap: 7px; flex-wrap: wrap; font-size: 11px; background: rgba(11,14,20,.72); padding: 2px 6px; border-radius: 4px; }
      html[data-theme="light"] .cd-chart-hud { background: rgba(248,250,252,.86); }
      .cd-hud-t { opacity: .75; }
      /* Right Drawer */
      .cd-drawer { width: 340px; max-width: 90vw; flex-shrink: 0; background: var(--surface, #111620); border-left: 1px solid var(--border, #1f2736); display: flex; flex-direction: column; overflow: hidden; }
      html[data-theme="light"] .cd-drawer { background: #fff; border-color: #e2e8f0; }
      .cd-dr-head { display: flex; align-items: center; justify-content: space-between; padding: 8px 10px; border-bottom: 1px solid var(--border, #1f2736); }
      .cd-dr-tabs { display: flex; gap: 4px; }
      .cd-tab { border: 0; background: transparent; color: inherit; cursor: pointer; padding: 4px 10px; border-radius: 6px; font-size: 12px; opacity: .7; }
      .cd-tab.is-active { background: rgba(59,130,246,.18); color: #60a5fa; opacity: 1; font-weight: 600; }
      .cd-dr-body { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 12px; }
      .cd-dr-sec-t { font-weight: 600; font-size: 12px; opacity: .85; margin-bottom: 6px; }
      .cd-empty { opacity: .65; font-size: 12px; padding: 10px 4px; }
      .cd-pos-card { border: 1px solid var(--border, #283246); border-radius: 7px; padding: 8px; margin-bottom: 8px; background: rgba(148,163,184,.04); display: flex; flex-direction: column; gap: 6px; }
      .cd-pc-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
      .cd-pc-meta { font-size: 11.5px; opacity: .8; }
      .cd-pc-sl { display: flex; align-items: center; gap: 6px; font-size: 11px; }
      .cd-mini-inp { width: 82px; padding: 2px 5px; font-size: 11px; border-radius: 4px; border: 1px solid var(--border, #283246); background: rgba(148,163,184,.08); color: inherit; }
      .cd-pc-acts { display: flex; gap: 4px; flex-wrap: wrap; }
      .cd-tbl { width: 100%; border-collapse: collapse; font-size: 11.5px; }
      .cd-tbl th, .cd-tbl td { padding: 4px 4px; border-bottom: 1px solid rgba(148,163,184,.12); text-align: left; }
      .cd-tbl .num { text-align: right; }
      .cd-hist-filters { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5px; margin-bottom: 6px; }
      .cd-hist-filters .cd-sel { width: 100%; min-width: 0; }
      .cd-hist-cta-row { display: flex; gap: 6px; margin-bottom: 8px; }
      .cd-hist-cta-row .is-repractice-cta { flex: 1 1 auto; justify-content: center; white-space: nowrap; }
      .cd-hist-cta-row #cdHistCalBtn { flex: 0 0 auto; }
      .cd-stat-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 8px; }
      .cd-stat-box { padding: 6px 8px; border-radius: 6px; background: rgba(148,163,184,.08); display: flex; flex-direction: column; gap: 2px; }
      .cd-stat-box span { font-size: 10.5px; opacity: .7; }
      .cd-stat-box b { font-size: 13px; }
      .cd-sym-stats { display: flex; gap: 6px; flex-wrap: wrap; }
      .cd-ss-pill { font-size: 11px; padding: 2px 6px; border-radius: 4px; background: rgba(148,163,184,.1); display: inline-flex; align-items: center; gap: 4px; }
      .cd-hist-item { border: 1px solid var(--border, #283246); border-radius: 7px; padding: 7px 8px; margin-bottom: 7px; display: flex; flex-direction: column; gap: 4px; }
      .cd-hist-item.is-noise { opacity: .62; }
      .cd-hi-top { display: flex; justify-content: space-between; align-items: center; gap: 4px; flex-wrap: wrap; }
      .cd-hi-meta { font-size: 11px; opacity: .72; }
      .cd-hi-tags { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
      .cd-hi-note { font-size: 11px; opacity: .82; line-height: 1.4; padding: 2px 6px; border-left: 2px solid rgba(59,130,246,.55); background: rgba(148,163,184,.06); border-radius: 0 4px 4px 0; }
      .cd-tag { font-size: 10.5px; padding: 1px 5px; border-radius: 4px; background: rgba(59,130,246,.18); color: #60a5fa; }
      .cd-cond { font-size: 10.5px; padding: 1px 5px; border-radius: 4px; }
      .cd-cond.is-ok { background: rgba(16,185,129,.16); color: #10b981; }
      .cd-cond.is-bad { background: rgba(244,63,94,.16); color: #f43f5e; }
      .cd-cond.is-muted { background: rgba(148,163,184,.18); opacity: .8; }
      /* 非遮挡底部停靠开仓栏：直接复用主站 main.css 的 .qo / .qo-mobile 统一样式，仅补充安全区与层级 */
      .cd-chart-host.cd-stop-hover, .cd-chart-host.cd-stop-hover canvas, .cd-chart-host.cd-stop-dragging, .cd-chart-host.cd-stop-dragging canvas { cursor: ns-resize !important; }
      .cd-stop-drag-badge { position: absolute; right: 72px; z-index: 12; pointer-events: none; padding: 3px 8px; border-radius: 5px; font-size: 11.5px; font-weight: 600; background: rgba(242,54,69,.92); color: #fff; box-shadow: 0 4px 12px rgba(0,0,0,.35); white-space: nowrap; }
      #cdQuickOrder.qo { padding-left: calc(14px + var(--cd-sal)); padding-right: calc(14px + var(--cd-sar)); padding-bottom: calc(9px + var(--cd-sab)); z-index: 30; }
      #cdQuickOrder.qo.qo-min { padding-bottom: calc(8px + var(--cd-sab)); }
      #cdQuickOrder.qo.qo-mobile { padding: 4px calc(10px + var(--cd-sar)) calc(10px + var(--cd-sab)) calc(10px + var(--cd-sal)); z-index: 964; }
      .cd-side-badge { padding: 2px 6px; border-radius: 5px; font-size: 11px; font-weight: 700; }
      .cd-side-badge.is-long { background: rgba(16,185,129,.2); color: #10b981; }
      .cd-side-badge.is-short { background: rgba(244,63,94,.2); color: #f43f5e; }
      /* Loading / Error Overlay */
      .cd-overlay { position: absolute; inset: 0; z-index: 25; background: rgba(9,12,16,.72); backdrop-filter: blur(2px); display: flex; align-items: center; justify-content: center; }
      html[data-theme="light"] .cd-overlay { background: rgba(241,245,249,.78); }
      .cd-ov-card { padding: 18px 24px; border-radius: 10px; background: var(--surface, #131926); border: 1px solid var(--border, #283246); display: flex; flex-direction: column; align-items: center; gap: 10px; max-width: 420px; text-align: center; }
      .cd-ov-card.is-err { border-color: rgba(244,63,94,.5); }
      .cd-spinner { width: 24px; height: 24px; border-radius: 50%; border: 2.5px solid rgba(59,130,246,.25); border-top-color: #3b82f6; animation: cdSpin .75s linear infinite; }
      @keyframes cdSpin {
        to { transform: rotate(360deg); }
      }
      .cd-blind-opts, .cd-free-opts { display: inline-flex; align-items: center; gap: 5px; flex-wrap: nowrap; }
      /* 平板中等宽度 (769px~960px 且非紧凑模式)：堆叠可滚动且保持单图最小高度（位于 .cd-pane 之后防止被覆盖） */
      @media (max-width: 960px) {
        #cryptoDrillModal:not(.is-compact) .cd-grid-2-col, #cryptoDrillModal:not(.is-compact) .cd-grid-3-col, #cryptoDrillModal:not(.is-compact) .cd-grid-3-focus { grid-template-columns: 1fr; grid-template-rows: auto; overflow-y: auto; -webkit-overflow-scrolling: touch; }
        #cryptoDrillModal:not(.is-compact) .cd-grid-3-focus .cd-pane.is-main-slot { grid-column: auto; grid-row: auto; }
        #cryptoDrillModal:not(.is-compact) .cd-pane { min-height: 300px; }
      }
      /* ==================== 移动端极简纯图模式 (.is-compact) ==================== */
      .cd-mob-bar, .cd-mob-thumb, .cd-mob-drawbar, .cd-mob-backdrop, .cd-mob-sheet { display: none; }
      #cryptoDrillModal.is-compact .cd-top { padding: calc(3px + var(--cd-sat)) calc(6px + var(--cd-sar)) 3px calc(6px + var(--cd-sal)); gap: 0; }
      #cryptoDrillModal.is-compact .cd-desk-top { display: none !important; }
      #cryptoDrillModal.is-compact #cdLayoutBtn { display: none !important; }
      #cryptoDrillModal.is-compact kbd { display: none !important; }
      #cryptoDrillModal.is-compact button { touch-action: manipulation; }
      #cryptoDrillModal.is-compact .cd-mob-bar { display: flex; align-items: center; gap: 4px; min-height: 38px; width: 100%; }
      .cd-mob-syms { display: inline-flex; align-items: center; gap: 2px; background: rgba(148,163,184,.08); border: 1px solid var(--border, #1f2736); border-radius: 8px; padding: 2px; flex: 0 0 auto; }
      html[data-theme="light"] .cd-mob-syms { background: #f1f5f9; border-color: #cbd5e1; }
      .cd-ms-one { display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px; font-size: 12.5px; white-space: nowrap; }
      .cd-ms-tab { position: relative; border: 0; background: transparent; color: inherit; border-radius: 6px; padding: 4px 5.5px; min-height: 30px; font-size: 11px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 3px; white-space: nowrap; opacity: .72; }
      .cd-ms-tab.is-active { background: #2563eb; color: #fff; opacity: 1; }
      .cd-ms-tab.is-compare { background: rgba(59,130,246,.16); box-shadow: inset 0 0 0 1px rgba(59,130,246,.58); color: #93c5fd; opacity: .96; }
      html[data-theme="light"] .cd-ms-tab.is-compare { background: #eff6ff; box-shadow: inset 0 0 0 1px #3b82f6; color: #1d4ed8; }
      .cd-ms-posdot { width: 5px; height: 5px; border-radius: 50%; background: #10b981; display: inline-block; flex-shrink: 0; }
      .cd-ms-tab.is-active .cd-ms-posdot { background: #fde047; }
      .cd-mob-tf { flex: 0 0 auto; min-height: 34px; padding: 0 6.5px; border-radius: 8px; border: 1px solid rgba(59,130,246,.42); background: rgba(59,130,246,.14); color: #93c5fd; font-size: 11.5px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 2.5px; white-space: nowrap; line-height: 1; transition: background 120ms, border-color 120ms, color 120ms; }
      .cd-mob-tf:active { transform: scale(.96); }
      .cd-mob-tf .cd-mob-tf-ico { font-style: normal; font-size: 10px; opacity: .78; }
      .cd-mob-tf.is-aux { border-color: rgba(245,158,11,.55); background: rgba(245,158,11,.16); color: #fbbf24; }
      .cd-mob-tf.is-loading { opacity: .68; cursor: wait; }
      .cd-mob-tf.is-loading .cd-mob-tf-ico { animation: cdPulse .7s ease-in-out infinite; }
      html[data-theme="light"] .cd-mob-tf { background: #eff6ff; border-color: #93c5fd; color: #1d4ed8; }
      html[data-theme="light"] .cd-mob-tf.is-aux { background: #fef3c7; border-color: #f59e0b; color: #b45309; }
      .cd-mob-status { flex: 1 1 0; min-width: 0; border: 0; background: transparent; color: inherit; font-size: 11px; opacity: .82; text-align: center; cursor: pointer; padding: 4px 1px; min-height: 32px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .cd-ms-cnt { color: #60a5fa; }
      .cd-mob-acts { display: inline-flex; align-items: center; gap: 3px; flex: 0 0 auto; }
      .cd-mob-ico { min-width: 33px; min-height: 34px; padding: 0; border-radius: 8px; border: 1px solid var(--border, #283246); background: rgba(148,163,184,.09); color: inherit; font-size: 15px; line-height: 1; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
      #cdMobMultiBtn { min-width: 34px; padding: 0 5px; font-size: 11.5px; font-weight: 700; white-space: nowrap; }
      .cd-mob-ico.is-active { background: rgba(59,130,246,.22); border-color: #3b82f6; color: #60a5fa; }
      html[data-theme="light"] .cd-mob-ico.is-active { background: #dbeafe; border-color: #3b82f6; color: #1d4ed8; }
      /* 纯图单图模式：零冗余边距、零冗余标题栏、空闲隐藏 OHLC 浮层 */
      #cryptoDrillModal.is-compact.is-single .cd-stage { padding: 0; gap: 0; }
      #cryptoDrillModal.is-compact.is-single .cd-pane { border: 0; border-radius: 0; box-shadow: none; }
      #cryptoDrillModal.is-compact.is-single .cd-pane-head:not(.has-pos) { display: none; }
      #cryptoDrillModal.is-compact.is-single .cd-pane-head.has-pos { height: 32px; min-height: 32px; padding: 2px 8px; justify-content: center; }
      #cryptoDrillModal.is-compact.is-single .cd-pane-head.has-pos .cd-ph-left, #cryptoDrillModal.is-compact.is-single .cd-pane-head.has-pos .cd-zoom-btn, #cryptoDrillModal.is-compact.is-single .cd-pane-head.has-pos .cd-swap-btn { display: none; }
      /* 移动端多图模式：精简每窗顶栏，隐藏截断字段；双图模式支持单窗 [⇄] 快速换币 */
      #cryptoDrillModal.is-compact:not(.is-single) .cd-stage { padding: 4px; gap: 4px; }
      #cryptoDrillModal.is-compact:not(.is-single) .cd-pane-head { height: 26px; min-height: 26px; padding: 2px 6px; }
      #cryptoDrillModal.is-compact:not(.is-single) .cd-idx-kbd, #cryptoDrillModal.is-compact:not(.is-single) .cd-ph-rs, #cryptoDrillModal.is-compact:not(.is-single) .cd-ph-1d { display: none !important; }
      #cryptoDrillModal.is-compact .cd-swap-btn { min-width: 26px; min-height: 22px; padding: 0 5px; font-size: 12px; line-height: 1; }
      #cryptoDrillModal.is-compact .cd-pos-chip .cd-chip-act { min-width: 26px; min-height: 24px; padding: 1px 6px; font-size: 11px; }
      /* 空闲隐藏 OHLC HUD，十字光标拖动时单行浮现 */
      #cryptoDrillModal.is-compact .cd-chart-hud:not(.is-hover) { display: none; }
      #cryptoDrillModal.is-compact .cd-chart-hud.is-hover { flex-wrap: nowrap; overflow: hidden; max-width: calc(100% - 72px); font-size: 10.5px; gap: 5px; padding: 2px 6px; white-space: nowrap; }
      /* 揭晓横幅在紧凑模式下收紧 */
      #cryptoDrillModal.is-compact .cd-reveal-banner { padding: 6px 10px; max-height: 32dvh; overflow-y: auto; font-size: 11.5px; gap: 4px; }
      /* 画线提示条 + 底部单手拇指操控坞 */
      #cryptoDrillModal.is-compact .cd-mob-drawbar { display: flex; align-items: center; gap: 6px; flex-shrink: 0; padding: 5px calc(10px + var(--cd-sar)) 5px calc(10px + var(--cd-sal)); background: rgba(37,99,235,.16); border-top: 1px solid rgba(59,130,246,.4); font-size: 12px; z-index: 27; }
      .cd-mob-drawbar span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      #cryptoDrillModal.is-compact .cd-mob-thumb { display: flex; align-items: center; gap: 5px; flex-shrink: 0; padding: 6px calc(6px + var(--cd-sar)) calc(6px + var(--cd-sab)) calc(6px + var(--cd-sal)); background: var(--surface, #111620); border-top: 1px solid var(--border, #1f2736); z-index: 28; }
      html[data-theme="light"] #cryptoDrillModal.is-compact .cd-mob-thumb { background: #ffffff; border-color: #e2e8f0; }
      #cryptoDrillModal.is-qo-open .cd-mob-thumb, #cryptoDrillModal.is-qo-open .cd-mob-drawbar { display: none !important; }
      .cd-mt-btn { min-height: 44px; padding: 0 8px; border-radius: 10px; border: 1px solid var(--border, #283246); background: rgba(148,163,184,.10); color: inherit; font-size: 12.5px; font-weight: 650; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 4px; white-space: nowrap; flex: 0 0 auto; min-width: 0; }
      .cd-mt-btn.is-sym { position: relative; flex: 0 0 auto; min-width: 62px; padding: 0 7px; font-size: 12px; font-weight: 700; gap: 4px; background: rgba(148,163,184,.15); border-color: rgba(148,163,184,.34); }
      html[data-theme="light"] .cd-mt-btn.is-sym { background: #f1f5f9; border-color: #cbd5e1; }
      .cd-mt-btn.is-sym.has-other-pos::after { content: ''; position: absolute; top: 6px; right: 6px; width: 6px; height: 6px; border-radius: 50%; background: #10b981; }
      .cd-mt-swap { font-size: 11px; opacity: .72; line-height: 1; }
      .cd-mt-btn.is-long { background: #0d9f86; border-color: #0d9f86; color: #fff; flex: 0.9 1 0; }
      .cd-mt-btn.is-short { background: #e11d48; border-color: #e11d48; color: #fff; flex: 0.9 1 0; }
      .cd-mt-btn.is-next { background: #2563eb; border-color: #2563eb; color: #fff; flex: 1.38 1 0; }
      .cd-mt-btn.is-next.is-playing { background: #d97706; border-color: #d97706; }
      .cd-mt-btn.is-n5 { flex: 0 0 42px; padding: 0 4px; font-variant-numeric: tabular-nums; }
      .cd-mt-btn.is-more { position: relative; flex: 0 0 42px; padding: 0; font-size: 18px; letter-spacing: 1px; }
      .cd-mt-btn.is-more.has-dot::after { content: ''; position: absolute; top: 8px; right: 8px; width: 7px; height: 7px; border-radius: 50%; background: #3b82f6; }
      .cd-mt-btn.is-rev-hist { flex: 1 1 0; }
      .cd-mt-btn.is-rev-again { flex: 1.4 1 0; }
      .cd-mt-btn:disabled { opacity: .42; cursor: not-allowed; }
      @media (max-width: 389px) {
        #cryptoDrillModal.is-compact .cd-mob-bar { gap: 4px; }
        .cd-ms-tab { padding: 3px 5px; font-size: 11px; }
        .cd-mob-tf { padding: 0 6px; font-size: 11px; }
        #cryptoDrillModal.is-compact .cd-mob-thumb { gap: 4px; }
        .cd-mt-btn { font-size: 12px; padding: 0 6px; }
        .cd-mt-btn.is-sym { min-width: 58px; padding: 0 6px; gap: 3px; }
        .cd-mt-btn.is-n5, .cd-mt-btn.is-more { flex: 0 0 38px; }
      }
      /* 移动端遮罩、设置抽屉、更多操作面板、持仓/战绩底部浮层（绝不挤压图表） */
      #cryptoDrillModal.is-compact .cd-mob-backdrop { display: block; position: fixed; inset: 0; z-index: 962; background: rgba(4, 8, 14, .56); backdrop-filter: blur(2px); }
      #cryptoDrillModal.is-compact .cd-mob-sheet { display: flex; flex-direction: column; position: fixed; left: 0; right: 0; bottom: 0; z-index: 966; max-height: min(82dvh, 620px); background: var(--surface, #111620); border-top: 1px solid var(--border, #283246); border-radius: 16px 16px 0 0; box-shadow: 0 -14px 40px rgba(0, 0, 0, .48); padding-bottom: calc(10px + var(--cd-sab)); overflow: hidden; }
      html[data-theme="light"] #cryptoDrillModal.is-compact .cd-mob-sheet { background: #ffffff; border-color: #cbd5e1; }
      .cd-sheet-handle { display: flex; justify-content: center; padding: 8px 0 4px; cursor: pointer; flex-shrink: 0; }
      .cd-sheet-handle span { width: 38px; height: 4px; border-radius: 99px; background: rgba(148,163,184,.38); }
      .cd-sheet-head { display: flex; align-items: center; gap: 8px; padding: 4px 14px 10px; border-bottom: 1px solid var(--border, #1f2736); flex-shrink: 0; }
      .cd-sheet-head b { font-size: 14px; }
      .cd-sheet-eq { margin-left: auto; font-size: 11.5px; opacity: .82; white-space: nowrap; }
      .cd-sheet-x { min-height: 32px; padding: 4px 12px; font-size: 12px; }
      .cd-sheet-body { flex: 1 1 auto; overflow-y: auto; -webkit-overflow-scrolling: touch; padding: 12px 14px 10px; display: flex; flex-direction: column; gap: 12px; }
      .cd-sheet-sec { display: flex; flex-direction: column; gap: 6px; }
      .cd-sheet-lbl { font-size: 11px; opacity: .68; font-weight: 600; }
      .cd-sheet-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      /* 移动端设置抽屉内：彻底消除横向溢出，兼容 16px 防缩放下拉框 */
      .cd-mob-sheet .cd-blind-opts, .cd-mob-sheet .cd-free-opts { display: flex; flex-wrap: wrap; gap: 6px; width: 100%; }
      .cd-mob-sheet .cd-sel, .cd-mob-sheet .cd-inp { min-height: 36px; height: 36px; padding: 4px 8px; flex: 1 1 112px; min-width: 0; max-width: 100%; }
      .cd-mob-sheet .cd-seg button, .cd-mob-sheet .cd-btn { min-height: 36px; padding: 5px 10px; font-size: 12.5px; }
      .cd-mob-sheet #cdNewDrillBtn, .cd-mob-sheet #cdFreeGoBtn { flex: 1 1 100px; justify-content: center; }
      .cd-mob-sheet #cdCovPill { min-height: 36px; padding: 0 10px 0 6px; }
      /* 快捷操作网格 */
      .cd-m-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; padding: 12px 14px 8px; overflow-y: auto; -webkit-overflow-scrolling: touch; }
      .cd-m-tile { min-height: 52px; padding: 7px 6px; border-radius: 10px; border: 1px solid var(--border, #283246); background: rgba(148,163,184,.08); color: inherit; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; font-size: 11.5px; font-weight: 500; cursor: pointer; text-align: center; }
      .cd-m-tile .cd-m-ico { font-size: 16px; line-height: 1.1; }
      .cd-m-tile.is-on { background: rgba(59,130,246,.2); border-color: #3b82f6; color: #60a5fa; font-weight: 600; }
      .cd-m-tile.is-ready { background: rgba(16,185,129,.2); border-color: #10b981; color: #10b981; font-weight: 600; }
      .cd-m-tile.is-danger { border-color: rgba(244,63,94,.45); color: #f43f5e; }
      .cd-m-tile:disabled { opacity: .38; cursor: not-allowed; }
      /* 紧凑模式下：持仓/战绩抽屉改为视口底部浮层，覆盖拇指栏且绝不挤图表 */
      #cryptoDrillModal.is-compact .cd-drawer { position: fixed; left: 0; right: 0; bottom: 0; top: auto; width: 100%; max-width: 100%; height: min(76dvh, 600px); z-index: 965; border-left: 0; border-top: 1px solid var(--border, #283246); border-radius: 16px 16px 0 0; box-shadow: 0 -14px 40px rgba(0, 0, 0, .48); padding-bottom: var(--cd-sab); }
      /* 移动端横屏沉浸模式（高 <= 500px）：压扁顶底，多图并排，开仓卡与抽屉改为右侧浮层不压扁 K 线 */
      #cryptoDrillModal.is-compact.is-landscape .cd-top { padding: calc(2px + var(--cd-sat)) calc(8px + var(--cd-sar)) 2px calc(8px + var(--cd-sal)); }
      #cryptoDrillModal.is-compact.is-landscape .cd-mob-bar { min-height: 32px; }
      #cryptoDrillModal.is-compact.is-landscape .cd-mob-ico { min-width: 32px; min-height: 30px; font-size: 14px; }
      #cryptoDrillModal.is-compact.is-landscape .cd-mob-tf { min-height: 28px; padding: 0 7px; font-size: 11px; }
      #cryptoDrillModal.is-compact.is-landscape .cd-ms-tab { min-height: 26px; padding: 2px 7px; }
      #cryptoDrillModal.is-compact.is-landscape .cd-stage { padding-left: calc(4px + var(--cd-sal)); padding-right: calc(4px + var(--cd-sar)); }
      #cryptoDrillModal.is-compact.is-landscape.is-single .cd-stage { padding-left: var(--cd-sal); padding-right: var(--cd-sar); }
      #cryptoDrillModal.is-compact.is-landscape .cd-mob-thumb { padding: 3px calc(10px + var(--cd-sar)) calc(4px + var(--cd-sab)) calc(10px + var(--cd-sal)); }
      #cryptoDrillModal.is-compact.is-landscape .cd-mt-btn { min-height: 34px; font-size: 12px; border-radius: 8px; }
      #cryptoDrillModal.is-compact.is-landscape .cd-drawer { top: calc(36px + var(--cd-sat)); bottom: 0; left: auto; right: 0; width: min(360px, 76vw); height: auto; border-radius: 0; border-top: 0; border-left: 1px solid var(--border, #283246); padding-right: var(--cd-sar); }
      #cryptoDrillModal.is-compact.is-landscape #cdQuickOrder.qo.qo-mobile { position: fixed; top: calc(37px + var(--cd-sat)); right: 0; bottom: 0; left: auto; width: min(350px, 48vw); max-height: none; border-radius: 0; border-top: 0; border-left: 2px solid var(--accent); padding: 8px calc(10px + var(--cd-sar)) calc(8px + var(--cd-sab)) 10px; overflow-y: auto; }
      #cryptoDrillModal.is-compact.is-landscape #cdQuickOrder.qo.qo-mobile.qo-is-long { border-left-color: var(--up); }
      #cryptoDrillModal.is-compact.is-landscape #cdQuickOrder.qo.qo-mobile.qo-is-short { border-left-color: var(--down); }
      #cryptoDrillModal.is-compact.is-landscape #cdQuickOrder .qo-mob-handle { display: none; }
      #cryptoDrillModal.is-compact.is-landscape #cdQuickOrder .qo-mob-drawer { max-height: none; }
      #cryptoDrillModal.is-compact.is-landscape .cd-mob-sheet { left: auto; width: min(440px, 86vw); max-height: 92dvh; border-radius: 14px 0 0 0; padding-right: var(--cd-sar); }
      @media (pointer: coarse) {
        #cryptoDrillModal kbd { display: none !important; }
        #cryptoDrillModal button { touch-action: manipulation; }
      }
    `);

  function buildDom() {
    if (document.getElementById('cryptoDrillModal')) return;
    injectStyles();
    const el = document.createElement('div');
    el.id = 'cryptoDrillModal';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', '加密货币专属复盘与多币联动练习工坊');

    const ico = name => (MS.ico ? MS.ico(name) : '');
    el.innerHTML = `
      <header class="cd-top">
        <div class="cd-desk-top" id="cdDeskTop">
          <div class="cd-row" id="cdTopRow1">
            <span class="cd-brand">${ico('bolt')}<span>加密复盘</span></span>

            <div class="cd-seg" id="cdGrpMode" title="盲测随机 / 自由指定日期">
              <button type="button" data-cd-mode="blind">盲测</button>
              <button type="button" data-cd-mode="free">自由</button>
            </div>

            <div class="cd-seg" id="cdGrpTf" title="切换当前题周期（零未来泄漏）">
              ${C().TF_LIST.map(tf => `<button type="button" data-cd-tf="${tf}">${tf}</button>`).join('')}
            </div>

            <div class="cd-seg" id="cdGrpSym" title="勾选 1~3 个品种联动">
              ${C().SYMBOL_ORDER.map(s => `<button type="button" data-cd-sym="${s}"><i class="cd-sym-dot" style="background:${C().SYMBOLS[s].color}"></i>${s}</button>`).join('')}
            </div>

            <div class="cd-pop" id="cdCondPop">
              <button type="button" class="cd-btn" id="cdCondBtn" data-cd-pop="cdCondPop" aria-haspopup="true" aria-expanded="false" title="设置出题年代、题型、步数或自由起始时间">
                ${ico('sliders')}<span id="cdCondLbl">200根</span><span style="opacity:.6;font-size:10px">▾</span>
              </button>
              <div class="cd-pop-panel" id="cdCondPopBody" hidden>
                <div class="cd-pop-title">出题条件</div>
                <span id="cdBlindOpts" class="cd-blind-opts">
                  <select id="cdEraSel" class="cd-sel" title="行情年代">
                    ${C().ERAS.map(e => `<option value="${e.id}">${esc(e.label)}</option>`).join('')}
                  </select>
                  <select id="cdTopicSel" class="cd-sel" title="专项题型">
                    ${C().TOPICS.map(t => `<option value="${t.id}" title="${esc(t.desc)}">${esc(t.label)}</option>`).join('')}
                  </select>
                  <select id="cdFwdSel" class="cd-sel" title="每局步数">
                    <option value="100">100根</option>
                    <option value="200">200根</option>
                    <option value="300">300根</option>
                  </select>
                </span>
                <span id="cdFreeOpts" class="cd-free-opts" hidden>
                  <input type="datetime-local" id="cdFreeDate" class="cd-inp" title="起始时间">
                  <button type="button" class="cd-btn is-primary" id="cdFreeGoBtn">开始复盘</button>
                </span>
              </div>
            </div>

            <button type="button" class="cd-btn is-primary" id="cdNewDrillBtn">${ico('refresh')}<span>出题</span></button>

            <div class="cd-spacer" id="cdTopRow1Spacer"></div>

            <div class="cd-pop is-right" id="cdViewPop">
              <button type="button" class="cd-btn" id="cdViewBtn" data-cd-pop="cdViewPop" aria-haspopup="true" aria-expanded="false" title="图表指标、布局、周末提醒与标注显示">
                ${ico('layers')}<span>显示</span><span style="opacity:.6;font-size:10px">▾</span>
              </button>
              <div class="cd-pop-panel" id="cdViewPopBody" hidden>
                <div class="cd-pop-title">图层与显示</div>
                <span class="cd-grp-tools" id="cdGrpTools">
                  <button type="button" class="cd-btn" id="cdMaBtn" title="MA20/60/120">MA</button>
                  <button type="button" class="cd-btn" id="cdVolBtn" title="成交量">量</button>
                  <button type="button" class="cd-btn" id="cdMacdBtn" title="MACD">MACD</button>
                  <button type="button" class="cd-btn" id="cd1dBtn" title="1D 大周期背景">1D</button>
                  <button type="button" class="cd-btn" id="cdSyncZoomBtn" title="多图同步缩放">同步</button>
                  <button type="button" class="cd-btn" id="cdWeekendBtn" title="周末区间高亮">周末</button>
                  <button type="button" class="cd-btn" id="cdAnonBtn" title="匿名品种">匿名</button>
                  <button type="button" class="cd-btn" id="cdTradeMarksBtn" title="已平仓标注模式：淡/隐/显">标:淡</button>
                  <button type="button" class="cd-btn" id="cdLayoutBtn" title="多币排布"></button>
                </span>
              </div>
            </div>

            <button type="button" class="cd-btn" id="cdMirrorBtn" title="历史镜像对照">${ico('search')}<span>镜像</span></button>
            <button type="button" class="cov-pill is-zero" id="cdCovPill" title="覆盖率图谱">0%</button>
            <button type="button" class="cd-btn" id="cdHistBtn" title="加密复盘战绩">${ico('stats')}<span>战绩</span></button>
            <button type="button" class="cd-btn" id="cdCloseBtn" title="关闭 (Esc)">✕</button>
          </div>

          <div class="cd-row" id="cdTopRow2">
            <span class="cd-prog tnum" id="cdProg">T+0 / 200</span>
            <span class="cd-date-badge tnum" id="cdDateBadge">就绪</span>
            <span class="cd-wknd-badge" id="cdWeekendBadge" hidden></span>
            <span class="cd-date-badge tnum" id="cdTimer">00:00</span>

            <button type="button" class="cd-btn is-primary" id="cdNextBtn" title="下一根 (→ / Space)">${ico('play')}<span>下一根</span> <kbd>→</kbd></button>
            <button type="button" class="cd-btn" id="cdNext5Btn" title="快进 5 根 (Shift+→)">+5</button>
            <button type="button" class="cd-btn" id="cdPlayBtn" title="自动播放 (P)">自动</button>
            <button type="button" class="cd-btn tnum" id="cdSpeedBtn" title="播放倍速">1x</button>
            <button type="button" class="cd-btn" id="cdExtendBtn" title="续载 200 根" hidden>+200</button>

            <span class="cd-sep"></span>

            <button type="button" class="cd-btn is-long-cta" id="cdLongBtn" title="市价做多 (B)">做多 <kbd>B</kbd></button>
            <button type="button" class="cd-btn is-short-cta" id="cdShortBtn" title="市价做空 (S)">做空 <kbd>S</kbd></button>
            <button type="button" class="cd-btn" id="cdBeBtn" title="一键推保本 (E)" hidden>${ico('shield')}<span>保本</span> <kbd>E</kbd></button>

            <div class="cd-pop" id="cdToolPop">
              <button type="button" class="cd-btn" id="cdToolBtn" data-cd-pop="cdToolPop" aria-haspopup="true" aria-expanded="false" title="画线与 K 线标记工具 (H/L/Q/W)">
                ${ico('pen')}<span id="cdToolLbl">工具</span><span style="opacity:.6;font-size:10px">▾</span>
              </button>
              <div class="cd-pop-panel" id="cdToolPopBody" hidden>
                <div class="cd-pop-title">画线工具</div>
                <span class="cd-seg" id="cdDrawSeg" aria-label="画线工具">
                  <button type="button" id="cdHlineBtn" title="水平线 (H)">― 水平</button>
                  <button type="button" id="cdTrendBtn" title="趋势线 (L)">╱ 趋势</button>
                  <button type="button" id="cdFibBtn" title="斐波那契">≡ 斐波</button>
                  <button type="button" id="cdPolyBtn" title="折线">⌇ 折线</button>
                </span>
                <button type="button" class="cd-btn" id="cdClearDrawBtn" title="清空画线" hidden>清空画线</button>
                <div class="cd-pop-title">K 线标记</div>
                <div class="cd-pop-marks">
                  <button type="button" class="cd-btn" id="cdSigBtn" title="标记信号 K (Q)">${ico('bolt')}<span>信号 K</span></button>
                  <button type="button" class="cd-btn" id="cdWatBtn" title="标记观察 (W)">${ico('eye')}<span>观察</span></button>
                </div>
              </div>
            </div>

            <div class="cd-spacer"></div>

            <span id="cdMultiSpark" title="多币相对走势"></span>
            <div class="cd-eq-box" id="cdEqBox"></div>

            <button type="button" class="cd-btn" id="cdRevealBtn" title="揭示结算 (R)" hidden>${ico('eye')}<span>揭示</span></button>
            <button type="button" class="cd-btn" id="cdQuitBtn" title="放弃本局" hidden>放弃</button>
            <button type="button" class="cd-btn is-primary" id="cdAgainBtn" title="下一题 (N)" hidden>${ico('refresh')}<span>下一题</span></button>
          </div>
        </div>

        <div class="cd-mob-bar" id="cdMobBar" hidden>
          <div class="cd-mob-syms" id="cdMobSyms"></div>
          <button type="button" class="cd-mob-tf tnum" id="cdMobTfBtn" title="点击快捷切换 K 线级别 (15m / 1H / 4H)" aria-label="快捷切换 K 线级别"><span class="cd-mob-tf-lbl">1H</span><i class="cd-mob-tf-ico" aria-hidden="true">⇄</i></button>
          <button type="button" class="cd-mob-status tnum" id="cdMobStatus" title="查看持仓或设置">T+0/200</button>
          <div class="cd-mob-acts">
            <button type="button" class="cd-mob-ico" id="cdMobMultiBtn" title="切换单图/双图/三图" aria-label="切换图表数量">1图</button>
            <button type="button" class="cd-mob-ico" id="cdMobCfgBtn" title="复盘设置" aria-label="复盘设置">${ico('gear')}</button>
            <button type="button" class="cd-mob-ico" id="cdMobCloseBtn" title="退出" aria-label="退出">✕</button>
          </div>
        </div>
      </header>

      <div class="cd-reveal-banner" id="cdRevealBanner" hidden></div>

      <div class="cd-body">
        <div class="cd-stage" id="cdStage"></div>
        <aside class="cd-drawer" id="cdDrawer" hidden></aside>
        <div class="cd-overlay" id="cdOverlay" hidden></div>
      </div>

      <div class="cd-mob-drawbar" id="cdMobDrawBar" hidden>
        <span id="cdMobDrawLbl"></span>
        <button type="button" class="cd-mini-btn is-danger" id="cdMobDrawClear" hidden>清线</button>
        <button type="button" class="cd-mini-btn" id="cdMobDrawDone">完成</button>
      </div>

      <nav class="cd-mob-thumb" id="cdMobThumb" hidden aria-label="复盘单手操作栏">
        <button type="button" class="cd-mt-btn is-sym" id="cdMobSymBtn" title="切换品种" aria-label="快速切换品种"><i class="cd-sym-dot" style="background:#f59e0b"></i><span class="cd-mt-sym-lbl">BTC</span><span class="cd-mt-swap" aria-hidden="true">⇄</span></button>
        <button type="button" class="cd-mt-btn is-long" id="cdMobLong">做多</button>
        <button type="button" class="cd-mt-btn is-short" id="cdMobShort">做空</button>
        <button type="button" class="cd-mt-btn is-next" id="cdMobNext">${ico('play')}<span>下一根</span></button>
        <button type="button" class="cd-mt-btn is-n5" id="cdMobNext5">+5</button>
        <button type="button" class="cd-mt-btn is-rev-hist" id="cdMobRevHist" hidden>${ico('stats')}<span>战绩</span></button>
        <button type="button" class="cd-mt-btn is-next is-rev-again" id="cdMobRevAgain" hidden>${ico('refresh')}<span>下一题</span></button>
        <button type="button" class="cd-mt-btn is-more" id="cdMobMoreBtn" aria-label="更多工具">⋯</button>
      </nav>

      <section class="qo" id="cdQuickOrder" hidden aria-label="三档止损快速开仓"></section>

      <div class="cd-mob-backdrop" id="cdMobBackdrop" hidden></div>

      <section class="cd-mob-sheet" id="cdMobSetupSheet" hidden role="dialog" aria-label="加密复盘设置">
        <div class="cd-sheet-handle" data-cd-sheet-close><span></span></div>
        <div class="cd-sheet-head">
          <b>🪙 复盘设置</b>
          <span class="cd-sheet-eq tnum" id="cdMobSetupEq"></span>
          <button type="button" class="cd-mini-btn cd-sheet-x" data-cd-sheet-close>完成</button>
        </div>
        <div class="cd-sheet-body">
          <div class="cd-sheet-sec">
            <div class="cd-sheet-lbl">模式与周期</div>
            <div class="cd-sheet-row" id="cdMobSecMode"></div>
          </div>
          <div class="cd-sheet-sec">
            <div class="cd-sheet-lbl">联动品种（顶栏 1图/2图/3图 随时切换）</div>
            <div class="cd-sheet-row" id="cdMobSecSym"></div>
          </div>
          <div class="cd-sheet-sec">
            <div class="cd-sheet-lbl">出题范围 / 起始时间</div>
            <div class="cd-sheet-row" id="cdMobSecDrill"></div>
          </div>
          <div class="cd-sheet-sec">
            <div class="cd-sheet-lbl">图表叠加与选项</div>
            <div class="cd-sheet-row" id="cdMobSecTools"></div>
          </div>
          <div class="cd-sheet-sec">
            <div class="cd-sheet-lbl">历史覆盖与战绩</div>
            <div class="cd-sheet-row" id="cdMobSecStats"></div>
          </div>
        </div>
      </section>

      <section class="cd-mob-sheet" id="cdMobMoreSheet" hidden role="dialog" aria-label="快捷工具"></section>
    `;
    document.body.appendChild(el);
    qoBindDockEvents(document.getElementById('cdQuickOrder'));
    bindDomEvents(el);
  }

  function bindDomEvents(el) {
    el.querySelectorAll('[data-cd-mode]').forEach(btn => btn.addEventListener('click', () => {
      const m = btn.dataset.cdMode;
      if (ST.mode === m) return;
      ST.mode = m;
      savePrefs();
      renderHeader();
      startNewDrill({ mode: m });
    }));

    // 局中多周期无缝切换（保留当前模拟时钟、持仓、浮盈亏与画线，不重新出题；重新出题请点右侧「出题」）
    el.querySelectorAll('[data-cd-tf]').forEach(btn => btn.addEventListener('click', () => {
      switchDrillTimeframe(btn.dataset.cdTf);
    }));

    // 1~3 个品种多选切换（至少保留 1 个；点击直接收回/展开对应图表，不重拉数据、不重置当前进度）
    el.querySelectorAll('[data-cd-sym]').forEach(btn => btn.addEventListener('click', () => {
      toggleDrillSymbol(btn.dataset.cdSym);
    }));

    document.getElementById('cdEraSel')?.addEventListener('change', e => {
      ST.era = e.target.value;
      savePrefs();
      startNewDrill({ era: ST.era });
    });
    document.getElementById('cdTopicSel')?.addEventListener('change', e => {
      ST.topic = e.target.value;
      savePrefs();
      startNewDrill({ topic: ST.topic });
    });
    document.getElementById('cdFwdSel')?.addEventListener('change', e => {
      ST.forward = Number(e.target.value) || 200;
      savePrefs();
      startNewDrill({ forward: ST.forward });
    });
    const closeDeskPops = (exceptId = '') => {
      el.querySelectorAll('.cd-pop').forEach(pop => {
        if (exceptId && pop.id === exceptId) return;
        const panel = pop.querySelector('.cd-pop-panel');
        const btn = pop.querySelector('[data-cd-pop]');
        if (panel) panel.hidden = true;
        if (btn) {
          btn.setAttribute('aria-expanded', 'false');
          btn.classList.remove('is-pop-open');
        }
      });
    };
    el.querySelectorAll('[data-cd-pop]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.stopPropagation();
        const pid = btn.dataset.cdPop;
        const pop = document.getElementById(pid);
        const panel = pop?.querySelector('.cd-pop-panel');
        if (!panel) return;
        const willOpen = panel.hidden;
        closeDeskPops(willOpen ? pid : '');
        panel.hidden = !willOpen;
        btn.setAttribute('aria-expanded', String(willOpen));
        btn.classList.toggle('is-pop-open', willOpen);
      });
    });
    el.addEventListener('pointerdown', ev => {
      if (!ev.target.closest('.cd-pop')) closeDeskPops();
    });

    document.getElementById('cdNewDrillBtn')?.addEventListener('click', () => {
      closeDeskPops();
      if (ST.isCompact) closeMobSheets();
      startNewDrill();
    });

    document.getElementById('cdFreeDate')?.addEventListener('change', e => {
      ST.freeDateStr = e.target.value;
      renderHeader({ skipCov: true });
    });
    document.getElementById('cdFreeGoBtn')?.addEventListener('click', () => {
      ST.freeDateStr = document.getElementById('cdFreeDate')?.value || ST.freeDateStr;
      closeDeskPops();
      if (ST.isCompact) closeMobSheets();
      startNewDrill({ mode: 'free' });
    });

    document.getElementById('cdLayoutBtn')?.addEventListener('click', () => {
      if (ST.symbols.length === 2) ST.layout2 = ST.layout2 === 'col' ? 'row' : 'col';
      else if (ST.symbols.length === 3) ST.layout3 = ST.layout3 === 'col' ? 'focus' : 'col';
      ST.zoomSym = null;
      savePrefs();
      renderHeader();
      applyStageGridClasses();
    });

    document.getElementById('cdMaBtn')?.addEventListener('click', () => {
      ST.maOn = !ST.maOn; savePrefs(); renderHeader(); renderFrame({ fitMode: 'none' });
    });
    document.getElementById('cdVolBtn')?.addEventListener('click', () => {
      ST.volOn = !ST.volOn; savePrefs(); renderHeader();
      for (const sym of Object.keys(ST.charts)) ST.charts[sym]?.vol?.applyOptions({ visible: !!ST.volOn });
      renderFrame({ fitMode: 'none' });
    });
    document.getElementById('cdMacdBtn')?.addEventListener('click', () => {
      ST.macdOn = !ST.macdOn; savePrefs(); renderHeader();
      for (const sym of Object.keys(ST.charts)) applyMacdLayout(ST.charts[sym]?.chart, ST.charts[sym]?.macd, ST.macdOn);
      renderFrame({ fitMode: 'none' });
    });
    document.getElementById('cd1dBtn')?.addEventListener('click', () => {
      ST.showDailyCtx = !ST.showDailyCtx; savePrefs(); renderHeader(); renderFrame({ fitMode: 'none' });
    });
    document.getElementById('cdSyncZoomBtn')?.addEventListener('click', () => {
      ST.syncZoom = !ST.syncZoom; savePrefs(); renderHeader();
    });
    document.getElementById('cdWeekendBtn')?.addEventListener('click', () => {
      if (!MS.Weekend) return;
      const next = MS.Weekend.setEnabled(!MS.Weekend.isEnabled());
      root.showToast?.(next ? '周末高亮：开' : '周末高亮：关', 'info', 1400);
    });
    window.addEventListener('chanlun:weekend-highlight-changed', () => {
      if (!ST.open) return;
      renderHeader();
      for (const sym of Object.keys(ST.charts)) {
        ST.charts[sym]?.weekendPrim?.refresh?.();
        renderPaneHud(sym);
      }
      renderTransport();
    });
    document.getElementById('cdTradeMarksBtn')?.addEventListener('click', () => {
      if (!MS.TradeMarks) return;
      const next = MS.TradeMarks.cycleMode();
      const m = MS.TradeMarks.meta(next);
      root.showToast?.(`平仓标注：${m.label}`, 'info', 1400);
    });
    window.addEventListener('chanlun:trade-marks-changed', () => {
      if (!ST.open) return;
      renderHeader();
      refreshTradeVisuals();
    });
    document.getElementById('cdAnonBtn')?.addEventListener('click', () => {
      ST.anonSyms = !ST.anonSyms; savePrefs(); renderHeader(); renderFrame({ fitMode: 'none' });
    });
    document.getElementById('cdMirrorBtn')?.addEventListener('click', () => {
      if (ST.isCompact) closeMobSheets();
      openCryptoMirror();
    });
    document.getElementById('cdCovPill')?.addEventListener('click', () => {
      if (ST.isCompact) closeMobSheets();
      root.CoverageUI?.openAtlas?.({ tab: 'crypto', cryptoTf: ST.tf });
    });
    document.getElementById('cdHistBtn')?.addEventListener('click', () => {
      if (ST.isCompact) closeMobSheets();
      if (ST.drawerOpen && ST.drawerTab === 'history') ST.drawerOpen = false;
      else { ST.drawerTab = 'history'; ST.drawerOpen = true; }
      renderDrawer();
    });
    document.getElementById('cdCloseBtn')?.addEventListener('click', () => closeStudio());

    document.getElementById('cdNextBtn')?.addEventListener('click', () => stepForward(1));
    document.getElementById('cdNext5Btn')?.addEventListener('click', () => stepForward(5));
    document.getElementById('cdPlayBtn')?.addEventListener('click', togglePlay);
    document.getElementById('cdSpeedBtn')?.addEventListener('click', cycleSpeed);
    document.getElementById('cdExtendBtn')?.addEventListener('click', extendFreeReplay);

    document.getElementById('cdLongBtn')?.addEventListener('click', () => openOrderPopover('多'));
    document.getElementById('cdShortBtn')?.addEventListener('click', () => openOrderPopover('空'));
    document.getElementById('cdBeBtn')?.addEventListener('click', quickBeAll);
    document.getElementById('cdSigBtn')?.addEventListener('click', () => { toggleMark('signal'); closeDeskPops(); });
    document.getElementById('cdWatBtn')?.addEventListener('click', () => { toggleMark('watch'); closeDeskPops(); });
    document.getElementById('cdHlineBtn')?.addEventListener('click', () => { setDrawTool(ST.drawTool === 'hline' ? null : 'hline'); closeDeskPops(); });
    document.getElementById('cdTrendBtn')?.addEventListener('click', () => { setDrawTool(ST.drawTool === 'trend' ? null : 'trend'); closeDeskPops(); });
    document.getElementById('cdFibBtn')?.addEventListener('click', () => { setDrawTool(ST.drawTool === 'fib' ? null : 'fib'); closeDeskPops(); });
    document.getElementById('cdPolyBtn')?.addEventListener('click', () => { setDrawTool(ST.drawTool === 'poly' ? null : 'poly'); closeDeskPops(); });
    document.getElementById('cdClearDrawBtn')?.addEventListener('click', () => { clearAllDrawings(); closeDeskPops(); });

    document.getElementById('cdRevealBtn')?.addEventListener('click', () => {
      confirmRevealDrill();
    });
    document.getElementById('cdQuitBtn')?.addEventListener('click', quitDrill);
    document.getElementById('cdAgainBtn')?.addEventListener('click', () => startNewDrill());

    // ==================== 移动端极简纯图事件绑定 ====================
    document.getElementById('cdMobSyms')?.addEventListener('click', e => {
      const b = e.target.closest('[data-mob-sym]');
      if (!b) return;
      setFocusSym(b.dataset.mobSym);
    });
    document.getElementById('cdMobTfBtn')?.addEventListener('click', () => {
      const order = ['15m', '1H', '4H'].filter(t => C().TF_LIST.includes(t));
      if (!order.length) return;
      const curIdx = order.indexOf(ST.tf);
      const nextTf = order[(curIdx + 1) % order.length];
      switchDrillTimeframe(nextTf);
    });
    document.getElementById('cdMobStatus')?.addEventListener('click', () => {
      const hasActivity = (ST.portfolio?.positions?.length || 0) > 0 || (ST.portfolio?.closedTrades?.length || 0) > 0;
      if (hasActivity) {
        ST.drawerTab = 'positions';
        ST.drawerOpen = !ST.drawerOpen;
        renderDrawer();
      } else {
        openMobSheet('setup');
      }
    });
    document.getElementById('cdMobMultiBtn')?.addEventListener('click', () => {
      if (ST.symbols.length <= 1) return;
      captureVisibleRange();
      ST.mobileLayout = C().nextMobileLayout(ST.mobileLayout, ST.symbols.length);
      ST.zoomSym = null;
      applyStageGridClasses();
      renderMobChrome();
      resizeVisibleCharts({ syncRange: true });
    });
    document.getElementById('cdMobCfgBtn')?.addEventListener('click', () => openMobSheet('setup'));
    document.getElementById('cdMobCloseBtn')?.addEventListener('click', () => closeStudio());

    document.getElementById('cdMobSymBtn')?.addEventListener('click', () => {
      if (ST.symbols.length <= 1) return;
      captureVisibleRange();
      const next = C().cycleMobileSymbol(ST.symbols, ST.focusSym, ST.compareSym, ST.mobileLayout);
      const changed = next.focusSym !== ST.focusSym;
      ST.focusSym = next.focusSym;
      ST.compareSym = next.compareSym;
      applyStageGridClasses();
      if (changed) syncQuickOrderSym(ST.focusSym);
      renderTransport();
      resizeVisibleCharts({ syncRange: true });
    });
    document.getElementById('cdMobLong')?.addEventListener('click', () => openOrderPopover('多'));
    document.getElementById('cdMobShort')?.addEventListener('click', () => openOrderPopover('空'));
    document.getElementById('cdMobNext')?.addEventListener('click', () => {
      if (ST.playTimer) togglePlay();
      else stepForward(1);
    });
    document.getElementById('cdMobNext5')?.addEventListener('click', () => stepForward(5));
    document.getElementById('cdMobRevHist')?.addEventListener('click', () => {
      ST.drawerTab = 'history';
      ST.drawerOpen = true;
      renderDrawer();
    });
    document.getElementById('cdMobRevAgain')?.addEventListener('click', () => startNewDrill());
    document.getElementById('cdMobMoreBtn')?.addEventListener('click', () => openMobSheet('more'));

    document.getElementById('cdMobDrawDone')?.addEventListener('click', () => setDrawTool(null, { silent: true }));
    document.getElementById('cdMobDrawClear')?.addEventListener('click', clearAllDrawings);

    document.getElementById('cdMobBackdrop')?.addEventListener('click', () => {
      if (ST.mobSheet) closeMobSheets();
      if (ST.drawerOpen) { ST.drawerOpen = false; renderDrawer(); }
    });

    document.getElementById('cdMobSetupSheet')?.addEventListener('click', e => {
      if (e.target.closest('[data-cd-sheet-close]')) closeMobSheets();
    });

    document.getElementById('cdMobMoreSheet')?.addEventListener('click', e => {
      if (e.target.closest('[data-cd-sheet-close]')) { closeMobSheets(); return; }
      const btn = e.target.closest('[data-cd-mact]');
      if (!btn || btn.disabled) return;
      const act = btn.dataset.cdMact;
      if (act === 'speed') { cycleSpeed(); return; }
      closeMobSheets();
      if (act === 'play') togglePlay();
      else if (act === 'positions') {
        if (typeof root.PosManager?.toggle === 'function') root.PosManager.toggle(true);
        else { ST.drawerTab = 'positions'; ST.drawerOpen = true; renderDrawer(); }
      }
      else if (act === 'history') { ST.drawerTab = 'history'; ST.drawerOpen = true; renderDrawer(); }
      else if (act === 'mirror') openCryptoMirror();
      else if (act === 'coverage') root.CoverageUI?.openAtlas?.({ tab: 'crypto', cryptoTf: ST.tf });
      else if (act === 'be') quickBeAll();
      else if (act === 'signal') toggleMark('signal');
      else if (act === 'watch') toggleMark('watch');
      else if (act === 'hline' || act === 'trend' || act === 'fib' || act === 'poly') {
        setDrawTool(ST.drawTool === act ? null : act);
      } else if (act === 'cleardraw') {
        clearAllDrawings();
      } else if (act === 'extend') extendFreeReplay();
      else if (act === 'reveal') {
        confirmRevealDrill();
      } else if (act === 'quit') quitDrill();
      else if (act === 'again') startNewDrill();
    });
  }

  // ==================== 统一悬浮持仓管理窗适配器（Contract F2: 'crypto'） ====================

  let _cryptoPosRegistered = false;
  function registerCryptoPosAdapter() {
    if (_cryptoPosRegistered || typeof root.PosManager?.registerAdapter !== 'function') return;
    _cryptoPosRegistered = true;
    root.PosManager.registerAdapter('crypto', {
      isActive: () => !!(ST.open && ST.drill && ST.portfolio),
      getBoundsEl: () => document.getElementById('cdStage') || document.getElementById('cryptoDrillModal'),
      isOverCrypto: () => true,
      getAccount: () => {
        const pf = ST.portfolio;
        if (!pf) return { equity: 0, avail: 0, capital0: ST.capital0 || 100000, label: '加密复盘' };
        let eq = pf.balance;
        if (pf.positions.length && ST.lastFrame) {
          const prices = {};
          for (const s of ST.lastFrame.symbols) prices[s] = ST.lastFrame.perSym[s]?.curBar?.close;
          eq = pf.equityAt(prices).eq;
        }
        return {
          equity: eq,
          avail: pf.balance,
          capital0: pf.capital0 || 100000,
          label: ST.mode === 'blind' && !ST.revealed ? '加密盲测' : '加密复盘',
        };
      },
      getPositions: () => {
        if (!ST.portfolio || !ST.lastFrame) return [];
        const core = C();
        return ST.portfolio.positions.map(pos => {
          const fs = ST.lastFrame.perSym?.[pos.sym];
          const curPrice = fs?.curBar?.close ?? core.posAvgEntryOf(pos);
          const avgEntry = core.posAvgEntryOf(pos);
          const margin = core.posMarginOf(pos);
          const pnlU = core.posPnlAt(pos, curPrice);
          const pnlPct = margin > 0 ? (pnlU / margin) * 100 : 0;
          const rVal = core.posRAt(pos, curPrice);
          const be = core.posBeState(pos, curPrice);
          const bd = core.addBudgetOf(pos, curPrice);
          const prec = core.calcPrecision(curPrice || avgEntry);
          return {
            id: pos.id,
            sym: pos.sym,
            symLabel: displaySymLabel(pos.sym),
            symColor: core.SYMBOLS[pos.sym]?.color || '#3b82f6',
            side: pos.side,
            leverage: pos.entries[0]?.leverage || 1,
            margin,
            avgEntry,
            curPrice,
            prec,
            pnlU,
            pnlPct,
            rVal,
            stop: pos.stop,
            tp: pos.tp,
            supportsTp: true,
            canBe: !!be?.canBe,
            beReady: !!be?.canBe && !be?.protected,
            beProtected: !!be?.protected,
            canCancel: canCancelPos(pos),
            addBudget: bd ? { avail: bd.avail || 0, u: bd.u ?? pnlU } : { avail: 0, u: pnlU },
            adds: Math.max(0, (pos.entries?.length || 1) - 1),
            expect: '',
            entries: pos.entries || [],
          };
        });
      },
      getClosedTrades: () => {
        if (!ST.portfolio) return [];
        return ST.portfolio.closedTrades.map(tr => {
          const sym = tr.symbol || tr.sym || '';
          return {
            sym,
            symLabel: displaySymLabel(sym),
            side: tr.side,
            entry: tr.entry,
            exitPrice: tr.exit_price,
            ratio: tr.ratio ?? 1,
            partial: !!tr.partial,
            pnlU: tr.pnl_u,
            rFinal: tr.r_final ?? null,
            exitReason: tr.exit_reason || '',
            exitTime: tr.exit_time || '',
          };
        });
      },
      actions: {
        cancel: posId => {
          const p = ST.portfolio?.positions.find(x => String(x.id) === String(posId));
          if (p) quickCancelOne(p.id);
        },
        pushBe: posId => {
          const p = ST.portfolio?.positions.find(x => String(x.id) === String(posId));
          if (p) quickBeOne(p.id);
        },
        pushBeAll: () => quickBeAll(),
        reduce: (posId, ratio, reason) => {
          const p = ST.portfolio?.positions.find(x => String(x.id) === String(posId));
          if (p) quickCloseOne(p.id, ratio, reason || (ratio < 1 ? '分批减仓' : '手动平仓'));
        },
        add: (posId, { capital, logic } = {}) => {
          if (!ST.portfolio || !ST.lastFrame) return false;
          const p = ST.portfolio.positions.find(x => String(x.id) === String(posId));
          if (!p) return false;
          const fs = ST.lastFrame.perSym[p.sym];
          if (!fs) return false;
          const cap = Number(capital);
          const step = getBaseStep(ST.drill, ST.cursorEndSec);
          const res = ST.portfolio.addPosition(p.id, {
            price: fs.curBar.close, t: fs.curBar.time, clockEndSec: ST.cursorEndSec, step,
            capital: cap, leverage: p.entries[0]?.leverage || 1, logic: logic || '浮盈加仓',
          });
          if (!res.ok) { root.showToast?.(`⚠ ${res.error}`, 'warn', 2200); return false; }
          renderFrame({ fitMode: 'none' });
          root.showToast?.(`✓ 已浮盈加仓 ${displaySymLabel(p.sym)} +${Math.round(cap)}U`, 'ok', 2000);
          return true;
        },
        updateStopTp: (posId, { stop, tp } = {}) => {
          if (!ST.portfolio || !ST.lastFrame) return false;
          const p = ST.portfolio.positions.find(x => String(x.id) === String(posId));
          if (!p) return false;
          const curPx = ST.lastFrame.perSym[p.sym]?.curBar?.close;
          const nextStop = stop === '' || stop == null ? null : Number(stop);
          const nextTp = tp === '' || tp == null ? null : Number(tp);
          if (nextStop != null && (!Number.isFinite(nextStop) || nextStop <= 0)) {
            root.showToast?.('⚠ 请输入有效止损价', 'warn', 2000);
            return false;
          }
          if (nextStop != null && curPx > 0) {
            const ok = p.side === '空' ? nextStop > curPx : nextStop < curPx;
            if (!ok) { root.showToast?.(`⚠ ${p.side}单止损必须位于现价不利一侧`, 'warn', 2200); return false; }
          }
          if (nextTp != null && (!Number.isFinite(nextTp) || nextTp <= 0)) {
            root.showToast?.('⚠ 请输入有效止盈价', 'warn', 2000);
            return false;
          }
          if (nextTp != null && curPx > 0) {
            const okTp = p.side === '空' ? nextTp < curPx : nextTp > curPx;
            if (!okTp) { root.showToast?.(`⚠ ${p.side}单止盈必须位于现价有利一侧`, 'warn', 2200); return false; }
          }
          const res = ST.portfolio.updateStopTp(p.id, { stop: nextStop, tp: nextTp });
          if (!res.ok) { root.showToast?.(`⚠ ${res.error}`, 'warn', 2200); return false; }
          renderFrame({ fitMode: 'none' });
          root.showToast?.(`✓ 已更新 ${displaySymLabel(p.sym)} 止损/止盈`, 'ok', 1800);
          return true;
        },
        focusSym: sym => { if (sym && ST.symbols.includes(sym)) setFocusSym(sym); },
        openHistory: () => { ST.drawerTab = 'history'; ST.drawerOpen = true; renderDrawer(); },
      },
    });
  }

  // ==================== 逐笔盲视重审 & 间隔二刷适配器（ReviewAuditUI: 'crypto'） ====================

  let _cryptoAuditRegistered = false;
  function focusTradeWindowOnChart(tl) {
    if (!tl || !ST.charts[tl.sym]) return;
    const inst = ST.charts[tl.sym];
    const bars = inst.bars || [];
    if (!bars.length) return;
    const findIdx = ts => {
      if (!Number.isFinite(ts)) return -1;
      let lo = 0, hi = bars.length - 1, ans = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (bars[mid].time <= ts) { ans = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      return ans;
    };
    const i0 = findIdx(tl.entryTs);
    const i1 = findIdx(tl.exitTs || tl.entryTs);
    const span = Math.max(24, i1 - i0);
    const padL = Math.max(14, Math.round(span * 0.45));
    const padR = Math.max(22, Math.round(span * 0.65));
    const from = Math.max(0, i0 - padL);
    const to = Math.min(bars.length + 6, i1 + padR);
    try { inst.chart.timeScale().setVisibleLogicalRange({ from, to }); } catch {}
  }

  function registerCryptoAuditAdapter() {
    if (_cryptoAuditRegistered || typeof root.ReviewAuditUI?.registerAdapter !== 'function') return;
    _cryptoAuditRegistered = true;
    root.ReviewAuditUI.registerAdapter('crypto', {
      isActive: () => !!(ST.open && ST.drill && ST.revealed),
      isOverCrypto: () => true,
      getContainerRect: () => {
        const el = document.getElementById('cdStage') || document.getElementById('cryptoDrillModal');
        return el ? el.getBoundingClientRect() : { left: 0, top: 48, width: window.innerWidth, height: window.innerHeight - 48 };
      },
      getSession: () => getActiveAuditSession(),
      getBarsBySym: () => ST.drill?.aligned || ST.drill?.tfStore?.[ST.drill?.baseTf]?.barsBySym || null,
      setBlindCursor: (step, tl, { cutoffSec } = {}) => {
        if (!ST.drill) return;
        if (tl?.sym && ST.symbols.includes(tl.sym) && ST.focusSym !== tl.sym) {
          setFocusSym(tl.sym);
        }
        const tfSec = ST.drill.baseTfSec || C().H1_SEC;
        const cut = Number.isFinite(cutoffSec) ? cutoffSec : (Number.isFinite(step?.ts) ? step.ts + tfSec : ST.cursorEndSec);
        ST.auditBlindSec = cut;
        const covered = isTfFullyCovered(ST.drill, ST.tf, cut, { revealed: false });
        if (covered) {
          renderFrame({ fitMode: 'audit-blind' });
        } else {
          const drillRef = ST.drill;
          const viewTf = ST.tf;
          ensureTfCoverage(drillRef, viewTf, cut, { revealed: false })
            .then(() => {
              if (ST.drill === drillRef && ST.tf === viewTf && ST.auditBlindSec === cut) {
                renderFrame({ fitMode: 'audit-blind' });
              }
            })
            .catch(() => renderFrame({ fitMode: 'audit-blind' }));
        }
      },
      restoreFullReveal: (tl, { keepRange = false, focusTrade = false } = {}) => {
        const hadBlind = ST.auditBlindSec != null;
        ST.auditBlindSec = null;
        if (tl?.sym && ST.symbols.includes(tl.sym) && ST.focusSym !== tl.sym) {
          setFocusSym(tl.sym);
        }
        if (hadBlind || !keepRange) {
          renderFrame({ fitMode: focusTrade ? 'none' : (keepRange ? 'none' : 'reveal') });
        }
        if (focusTrade && tl) {
          focusTradeWindowOnChart(tl);
        }
      },
      focusSpot: spot => {
        if (!spot || !Number.isFinite(Number(spot.ts))) return;
        const sym = spot.sym && ST.symbols.includes(spot.sym) ? spot.sym : ST.focusSym;
        if (sym && ST.focusSym !== sym) setFocusSym(sym);
        const hadBlind = ST.auditBlindSec != null;
        ST.auditBlindSec = null;
        if (hadBlind) renderFrame({ fitMode: 'none' });
        focusTradeWindowOnChart({ sym, entryTs: Number(spot.ts), exitTs: Number(spot.ts) });
      },
      refreshVisuals: vis => {
        ST.auditVisual = vis || { focusedPosKey: null, focusedSpotId: null, activeStepKey: null, visibleEndSec: null };
        refreshTradeVisuals();
      },
      onSessionUpdated: updated => {
        if (!updated) return;
        if (ST.replayReviewSession && String(ST.replayReviewSession.id) === String(updated.id)) {
          ST.replayReviewSession = updated;
        }
        if (ST.archivedRow && String(ST.archivedRow.id) === String(updated.id)) {
          ST.archivedRow = updated;
        }
        refreshTradeVisuals();
        renderRevealBanner();
        if (ST.drawerOpen) renderDrawer();
      },
      startSpotPick: cb => {
        cancelActiveDrawingState();
        ST.spotPickCb = cb;
        for (const s of Object.keys(ST.charts)) {
          const host = ST.charts[s]?.host;
          if (host) host.style.cursor = 'crosshair';
        }
      },
      cancelSpotPick: () => {
        ST.spotPickCb = null;
        for (const s of Object.keys(ST.charts)) {
          const host = ST.charts[s]?.host;
          if (host) host.style.cursor = '';
        }
      },
    });
  }

  function launchRepracticeDrill(opts = {}) {
    const core = root.ReviewAuditCore;
    const all = getCryptoHistory();
    const rawList = core?.listRepracticeCandidates
      ? core.listRepracticeCandidates(all, {
          tier: 'repeat',
          mode: 'crypto',
          sym: opts.sym || 'ALL',
          tf: opts.tf || 'ALL',
          structTag: opts.structTag || 'ALL',
          focusTag: opts.focusTag || 'ALL',
          difficulty: opts.difficulty || 'ALL',
        }).map(x => x.session)
      : all.filter(s => s.drillEval?.repracticeTier === 'repeat' || s.drillEval?.starred || s.drillEval?.valueTier === 'core');
    const valid = rawList.filter(s => s && Number.isFinite(Number(s.startTs)));
    if (!valid.length) {
      root.showToast?.('暂无「🔁 值得反复练」记录，可在揭晓后点击「🔁 值得反复练」标记重点题', 'info', 2800);
      return false;
    }
    const target = opts.sessionId != null
      ? (valid.find(x => String(x.id) === String(opts.sessionId)) || valid[0])
      : valid[0];
    if (!ST.open) openStudio({ fresh: true, repracticeTarget: target });
    else {
      startNewDrill({
        symbols: target.symbols || String(target.sym || 'BTC').split('+'),
        tf: target.tf || '1H',
        mode: 'blind',
        forward: target.maxSteps || 200,
        targetStartSec: target.startTs,
        startRevealed: false,
        repeatOfSessionId: target.id,
      });
      const regLbl = target.regimeTag || '值得反复练';
      root.showToast?.(`🔁 已抽取「${regLbl}」盲测二刷（揭晓后自动对照上次战绩）`, 'ok', 2600);
    }
    return true;
  }

  function openReviewSession(row, opts = {}) {
    if (!row || !Number.isFinite(Number(row.startTs))) {
      root.showToast?.('该记录缺少起始时间戳，无法回到原图回看', 'warn', 2200);
      return false;
    }
    const startOpts = {
      symbols: row.symbols || String(row.sym || 'BTC').split('+'),
      tf: row.tf || '1H',
      mode: 'blind',
      forward: row.maxSteps || 200,
      targetStartSec: row.startTs,
      startRevealed: !opts.repractice,
      reviewSession: opts.repractice ? null : row,
      repeatOfSessionId: opts.repractice ? row.id : null,
      openAudit: !!opts.openAudit && !opts.repractice,
      auditPosKey: opts.auditPosKey || null,
      openSpots: !!opts.openSpots && !opts.repractice,
      spotId: opts.spotId || null,
    };
    if (!ST.open) {
      openStudio({ fresh: true, reviewOpts: startOpts });
    } else {
      startNewDrill(startOpts);
    }
    return true;
  }

  // ==================== 打开 / 关闭 / 初始化 ====================

  function openStudio(opts = {}) {
    if (!ST.booted) setupCryptoDrill();
    registerCryptoPosAdapter();
    registerCryptoAuditAdapter();
    const modal = document.getElementById('cryptoDrillModal');
    if (!modal) return;
    ST.open = true;
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    document.body.classList.add('cd-studio-open');
    root.PosManager?.setActiveMode?.('crypto');
    // P2-2: iOS 右滑返回手势直接退出工坊而不离开站点
    try {
      if (location.hash !== '#crypto-drill') {
        history.pushState({ cryptoDrill: true }, '', '#crypto-drill');
        ST.pushedHistory = true;
      } else {
        ST.pushedHistory = false;
      }
    } catch {}
    syncViewportMode(true);
    ensureDrawLibLoaded().catch(() => {});
    if (opts.reviewOpts) {
      ST.pendingDraft = null;
      startNewDrill(opts.reviewOpts);
      return;
    }
    if (opts.repracticeTarget) {
      ST.pendingDraft = null;
      const t = opts.repracticeTarget;
      startNewDrill({
        symbols: t.symbols || String(t.sym || 'BTC').split('+'),
        tf: t.tf || '1H',
        mode: 'blind',
        forward: t.maxSteps || 200,
        targetStartSec: t.startTs,
        startRevealed: false,
        repeatOfSessionId: t.id,
      });
      const tierLbl = root.ReviewAuditCore?.repracticeTierOf?.(t) === 'repeat' ? '值得反复练' : '历史行情';
      root.showToast?.(`🔁 已抽取「${tierLbl}」盲测二刷（揭晓后自动对照上次战绩）`, 'ok', 2600);
      return;
    }
    if (opts.repractice) {
      ST.pendingDraft = null;
      if (launchRepracticeDrill(opts)) return;
    }
    const wantsFresh = !!(opts.fresh || opts.mode || opts.tf || opts.symbols || opts.freeDateStr);
    if (!ST.drill && !wantsFresh) {
      const savedDraft = loadBlindDraft();
      if (savedDraft) {
        if (opts.autoResume) {
          ST.pendingDraft = null;
          startNewDrill({
            symbols: savedDraft.symbols,
            tf: savedDraft.baseTf,
            mode: 'blind',
            forward: Number(savedDraft.forward) || 200,
            targetStartSec: savedDraft.startTs,
            repeatOfSessionId: savedDraft.repeatOfSessionId ?? null,
            resumeDraft: savedDraft,
          });
          return;
        }
        ST.pendingDraft = savedDraft;
        renderHeader();
        renderOverlay();
        return;
      }
      startNewDrill(opts);
    } else if (!ST.drill || wantsFresh) {
      ST.pendingDraft = null;
      startNewDrill(opts);
    } else {
      applyThemeToCharts();
      resizeVisibleCharts();
      root.PosManager?.sync?.();
    }
  }

  function closeStudio(opts = {}) {
    if (!ST.open) return;
    stopPlay();
    cancelActiveDrawingState();
    saveBlindDraft();
    qoClose();
    closeMobSheets();
    if (root.ReviewAuditUI?.isActiveFor?.('crypto')) root.ReviewAuditUI.closeAuditDock();
    ST.auditBlindSec = null;
    ST.spotPickCb = null;
    if (root.MirrorDrawer?.isOpen?.()) root.MirrorDrawer.close();
    if (ST.abortCtrl) { try { ST.abortCtrl.abort(); } catch {} ST.abortCtrl = null; }
    ST.open = false;
    const modal = document.getElementById('cryptoDrillModal');
    if (modal) modal.hidden = true;
    document.body.style.overflow = '';
    document.body.classList.remove('cd-studio-open', 'cd-qo-open', 'cd-sheet-open');
    root.PosManager?.setActiveMode?.('main');
    if (document.body.classList.contains('is-home')) {
      root.HomeHub?.refresh?.();
    }
    if (!opts.fromPopState) {
      try {
        if (ST.pushedHistory) {
          ST.pushedHistory = false;
          history.back();
        } else if (location.hash === '#crypto-drill') {
          history.replaceState(null, '', location.pathname + location.search);
        }
      } catch {}
    } else {
      ST.pushedHistory = false;
    }
  }

  function setupCryptoDrill() {
    if (ST.booted) return;
    ST.booted = true;
    ST.symbols = C().normalizeSelectedSymbols(P.symbols || ['BTC', 'ETH', 'SOL']);
    ST.focusSym = ST.symbols[0];
    buildDom();
    registerCryptoPosAdapter();
    registerCryptoAuditAdapter();
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pagehide', saveBlindDraft);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saveBlindDraft();
    });
    window.addEventListener('beforeunload', e => {
      if (hasActiveBlindProgress()) {
        saveBlindDraft();
        e.preventDefault();
        e.returnValue = '';
      }
    });

    // 监听视口尺寸与横竖屏旋转，实时切换桌面/移动端极简纯图布局
    let vpTimer = null;
    const onViewportChange = () => {
      if (!ST.open) return;
      if (vpTimer) clearTimeout(vpTimer);
      vpTimer = setTimeout(() => {
        vpTimer = null;
        if (!ST.open) return;
        syncViewportMode(false);
        resizeVisibleCharts();
      }, 60);
    };
    window.addEventListener('resize', onViewportChange, { passive: true });
    window.addEventListener('orientationchange', () => setTimeout(onViewportChange, 140), { passive: true });
    window.visualViewport?.addEventListener('resize', onViewportChange, { passive: true });

    // 监听浏览器返回手势 (P2-2)
    window.addEventListener('popstate', () => {
      if (ST.open && location.hash !== '#crypto-drill') {
        closeStudio({ fromPopState: true });
      } else if (!ST.open && location.hash === '#crypto-drill') {
        openStudio();
      }
    });

    // 监听主站深/浅主题切换
    const mo = new MutationObserver(() => applyThemeToCharts());
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  root.setupCryptoDrill = setupCryptoDrill;
  root.openCryptoDrill = openStudio;
  root.closeCryptoDrill = closeStudio;
  root.isCryptoDrillOpen = () => ST.open;
  root.CryptoDrillUI = {
    setup: setupCryptoDrill,
    open: openStudio,
    close: closeStudio,
    openRepractice: launchRepracticeDrill,
    openReviewSession,
    state: ST,
    getPendingDraft: () => loadBlindDraft(),
    archivePendingDraft: () => {
      const dr = loadBlindDraft();
      if (dr) archiveDraftAsInterrupted(dr);
      clearBlindDraft();
    },
    archiveActiveAsInterrupted: () => {
      if (hasActiveBlindProgress()) {
        saveBlindDraft();
        const dr = loadBlindDraft();
        if (dr) archiveDraftAsInterrupted(dr);
      }
      clearBlindDraft();
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
