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

  const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const isLight = () => document.documentElement.dataset.theme === 'light';

  function chartPalette() {
    const th = (typeof THEMES !== 'undefined' && THEMES[isLight() ? 'light' : 'dark']) || null;
    if (isLight()) {
      return {
        bg: th?.plane || '#f8fafc', surface: th?.surface || '#ffffff', ink: th?.ink2 || '#334155',
        grid: th?.grid || '#edf1f7', border: th?.border || '#e2e8f0',
        up: th?.up || '#089981', down: th?.down || '#e11d48',
        upVol: 'rgba(8,153,129,.26)', downVol: 'rgba(225,29,72,.26)',
        macdUp: 'rgba(8,153,129,.72)', macdDn: 'rgba(225,29,72,.72)',
        macdDiff: '#334155', macdDea: '#d97706',
        maColors: ['#d97706', '#2563eb', '#7c3aed', '#0891b2', '#db2777', '#65a30d'],
        entry: '#2563eb', stop: '#e11d48', tp: '#059669', refLine: '#0ea5e9', trendLine: '#f59e0b',
      };
    }
    return {
      bg: th?.plane || '#0b0e14', surface: th?.surface || '#111620', ink: th?.ink2 || '#a9b4c7',
      grid: th?.grid || '#141923', border: th?.border || '#1f2736',
      up: th?.up || '#0d9f86', down: th?.down || '#ef4452',
      upVol: 'rgba(13,159,134,.28)', downVol: 'rgba(239,68,82,.28)',
      macdUp: 'rgba(13,159,134,.72)', macdDn: 'rgba(239,68,82,.72)',
      macdDiff: '#cbd5e1', macdDea: '#f59e0b',
      maColors: ['#f59e0b', '#3b82f6', '#a855f7', '#06b6d4', '#ec4899', '#84cc16'],
      entry: '#60a5fa', stop: '#f87171', tp: '#34d399', refLine: '#38bdf8', trendLine: '#fbbf24',
    };
  }

  function fmtPx(px, prec) {
    const n = Number(px);
    if (!Number.isFinite(n)) return '—';
    const d = prec != null ? prec : C().calcPrecision(n);
    return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function fmtU(v, signed = true) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const abs = Math.abs(n);
    const digits = abs >= 1000 ? 0 : 1;
    return `${signed && n > 0 ? '+' : ''}${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}U`;
  }

  function fmtPct(v, signed = true, d = 2) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return `${signed && n > 0 ? '+' : ''}${n.toFixed(d)}%`;
  }

  function fmtDur(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m < 10 ? '0' : ''}${m}:${r < 10 ? '0' : ''}${r}`;
  }

  // ==================== IndexedDB 缓存与偏好 ====================

  let _db = null;
  function openDb() {
    if (_db) return Promise.resolve(_db);
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    return new Promise(resolve => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VER);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks', { keyPath: 'key' });
          if (!db.objectStoreNames.contains('daily')) db.createObjectStore('daily', { keyPath: 'sym' });
        };
        req.onsuccess = () => { _db = req.result; resolve(_db); };
        req.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  }

  async function idbGet(store, key) {
    const db = await openDb();
    if (!db) return null;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(store, 'readonly');
        const req = tx.objectStore(store).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  }

  async function idbPut(store, val) {
    const db = await openDb();
    if (!db) return;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).put(val);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch { resolve(); }
    });
  }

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
      }));
    } catch {}
  }

  // ==================== 全局状态 ====================

  const P = loadPrefs();
  const ST = {
    open: false,
    booted: false,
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
    defaultLev: Math.max(1, Math.min(50, Number(P.defaultLev) || 5)),
    maPeriods: [20, 60, 120],
    freeDateStr: '2024-03-04T08:00',

    focusSym: 'BTC',
    zoomSym: null,          // null | 'BTC' | 'ETH' | 'SOL'
    drawerOpen: false,
    drawerTab: 'positions', // 'positions' | 'history'
    historyTfFilter: 'ALL',
    historySymFilter: 'ALL',

    loading: false,
    loadMsg: '',
    loadError: '',
    abortCtrl: null,
    dailyMem: Object.create(null), // sym -> daily bars[]

    // 当前练习局状态
    drill: null,            // { symbols, tf, tfSec, timeline, aligned, dailyBySym, startIdx, lookback, forward, tail, warmup, era, topic, mode, source }
    cursorIdx: 0,
    revealed: false,
    archivedId: null,
    startWallTs: 0,
    durSec: 0,
    timerId: null,
    playTimer: null,
    playSpeed: 1,           // 0.5 | 1 | 2 | 4
    portfolio: null,
    lastFrame: null,
    marks: [],              // [{ sym, time, step, kind: 'signal'|'watch' }]
    drawings: [],           // [{ id, sym, type: 'hline'|'trend', price?, p1?, p2? }]
    drawTool: null,         // null | 'hline' | 'trend'
    trendDraft: null,       // { sym, time, price }
    revealBannerHidden: false,
    replayReviewSession: null, // 若是回看历史局，保存原会话数据

    charts: Object.create(null), // sym -> { chart, candle, vol, maSeries, macd, markersApi, priceLines, trendSeries, bars, hoverBar, host, hud }
    syncingCross: false,
    syncingRange: false,
    orderPop: null,         // { sym, side } | null
    addPopPosId: null,
  };

  function displaySymLabel(sym) {
    if (ST.mode === 'blind' && !ST.revealed && ST.anonSyms) {
      const idx = ST.symbols.indexOf(sym);
      return idx >= 0 ? `品种 ${String.fromCharCode(65 + idx)}` : '品种';
    }
    return sym;
  }

  function displaySymFull(sym) {
    if (ST.mode === 'blind' && !ST.revealed && ST.anonSyms) return displaySymLabel(sym);
    const meta = C().SYMBOLS[sym];
    return meta ? `${sym} · ${meta.name}` : sym;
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
    if (opts.topic) ST.topic = opts.topic;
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
    ST.orderPop = null;
    ST.addPopPosId = null;
    ST.drawTool = null;
    ST.trendDraft = null;
    ST.revealBannerHidden = false;
    ST.replayReviewSession = opts.reviewSession || null;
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
          builtDrill = {
            symbols: syms,
            tf,
            tfSec,
            timeline: alignedData.timeline,
            aligned: alignedData.aligned,
            dailyBySym,
            startIdx: pick.startIdx,
            lookback,
            forward,
            tail: Math.min(tail, Math.max(0, pick.tailAvail)),
            warmup,
            era: ST.era,
            topic: ST.topic,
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

      ST.drill = builtDrill;
      const reviewSteps = Number(opts.reviewSession?.steps);
      ST.cursorIdx = opts.startRevealed && Number.isFinite(reviewSteps)
        ? Math.min(builtDrill.timeline.length - 1, builtDrill.startIdx + Math.max(0, reviewSteps))
        : builtDrill.startIdx;
      ST.revealed = !!opts.startRevealed;
      ST.archivedId = opts.reviewSession?.id || null;
      ST.startWallTs = Date.now();
      ST.durSec = Number(opts.reviewSession?.durSec) || 0;
      ST.marks = Array.isArray(opts.reviewSession?.marks) ? opts.reviewSession.marks.slice() : [];
      ST.drawings = Array.isArray(opts.reviewSession?.drawings) ? opts.reviewSession.drawings.slice() : [];
      ST.portfolio = C().createPortfolio({ capital0: Number(opts.reviewSession?.capital0) || ST.capital0 });

      const initPrices = {};
      for (const s of syms) initPrices[s] = builtDrill.aligned[s][builtDrill.startIdx].close;
      ST.portfolio.recordCurve(0, initPrices);

      ST.loading = false;
      ST.loadError = '';
      if (!ST.revealed && ST.mode === 'blind') startTimer();

      renderHeader();
      renderStageLayout();
      mountCharts();
      renderFrame({ fitMode: ST.revealed ? 'reveal' : 'start' });
      renderRevealBanner(opts.reviewSession ? '历史回看' : '');
      renderOverlay();
      if (opts.reviewSession) {
        root.showToast?.(`📼 已载入历史回看：${opts.reviewSession.sym} · ${opts.reviewSession.tf}`, 'info', 2400);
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

  async function extendFreeReplay() {
    if (!ST.drill || ST.mode !== 'free' || ST.loading) return;
    const d = ST.drill;
    const addBars = 200;
    const lastT = d.timeline[d.timeline.length - 1];
    const nowSec = Math.floor(Date.now() / 1000);
    const latestClosed = Math.floor(nowSec / d.tfSec) * d.tfSec;
    if (lastT + d.tfSec * 2 >= latestClosed) {
      root.showToast?.('已到达最新已收盘 K 线', 'info', 2000);
      return;
    }
    const fetchStart = lastT - 10 * d.tfSec;
    const fetchEnd = Math.min(latestClosed, lastT + (addBars + 30) * d.tfSec);

    ST.loading = true;
    ST.loadMsg = `正在向后续载 ${d.symbols.join('/')} 后续 200 根 ${d.tf} K 线…`;
    renderOverlay();
    try {
      const results = await Promise.all(d.symbols.map(s => fetchChunkCached(s, d.tf, fetchStart, fetchEnd)));
      const mergedBySym = {};
      for (const r of results) {
        mergedBySym[r.sym] = C().mergeBars(d.aligned[r.sym], r.bars);
      }
      const alignedData = C().alignMultiSymbolSeries(mergedBySym, d.symbols, d.tfSec);
      const added = alignedData.timeline.length - d.timeline.length;
      if (added <= 0) {
        root.showToast?.('暂无更多后续 K 线可加载', 'info', 2000);
      } else {
        d.timeline = alignedData.timeline;
        d.aligned = alignedData.aligned;
        d.forward = Math.min(d.timeline.length - 1 - d.startIdx, d.forward + added);
        root.showToast?.(`✓ 已续载 +${added} 根 ${d.tf} K 线`, 'ok', 2000);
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
    if (btn) { btn.textContent = '▶ 自动'; btn.classList.remove('is-active'); }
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
    if (btn) { btn.textContent = '⏸ 暂停'; btn.classList.add('is-active'); }
  }

  function cycleSpeed() {
    const speeds = [0.5, 1, 2, 4];
    const idx = speeds.indexOf(ST.playSpeed);
    ST.playSpeed = speeds[(idx + 1) % speeds.length];
    const btn = document.getElementById('cdSpeedBtn');
    if (btn) btn.textContent = `${ST.playSpeed}x`;
    if (ST.playTimer) { stopPlay(); togglePlay(); }
  }

  // ==================== 同步逐根步进 & 揭示结算 ====================

  function stepForward(count = 1, opts = {}) {
    if (!ST.drill || ST.loading) return false;
    if (ST.mode === 'blind' && ST.revealed) return false;
    const d = ST.drill;
    const maxIdx = Math.min(d.timeline.length - 1, d.startIdx + d.forward);
    if (ST.cursorIdx >= maxIdx) {
      if (ST.mode === 'blind' && !ST.revealed) revealDrill(true);
      else root.showToast?.('已走完当前窗口，可点「+200根」继续向后复盘', 'info', 2200);
      return false;
    }

    let moved = 0;
    let stopLoop = false;
    const allEvents = [];

    for (let k = 0; k < count && ST.cursorIdx < maxIdx; k++) {
      ST.cursorIdx++;
      moved++;
      const step = ST.cursorIdx - d.startIdx;
      const barBySym = {};
      for (const s of d.symbols) barBySym[s] = d.aligned[s][ST.cursorIdx];

      const res = ST.portfolio.onBarAdvance(barBySym, step);
      if (res.events.length) {
        allEvents.push(...res.events);
        stopLoop = true;
      }
      if (res.liquidated) {
        stopPlay();
        renderFrame({ fitMode: 'follow' });
        if (ST.mode === 'blind') revealDrill(true, '账户爆仓');
        else root.showToast?.('💥 账户净值归零触发爆仓！', 'err', 3500);
        return false;
      }
      if (stopLoop) break;
    }

    renderFrame({ fitMode: 'follow' });

    if (allEvents.length) {
      stopPlay();
      const summary = allEvents.map(ev => {
        const lbl = { stop: '止损', be: '保本止损', tp: '止盈', liq_pos: '单仓强平', liq_acct: '爆仓' }[ev.kind] || '平仓';
        return `${displaySymLabel(ev.sym)} ${lbl} ${fmtU(ev.trade.pnl_u)}`;
      }).join(' · ');
      const anyPos = allEvents.some(ev => ev.trade.pnl_u >= 0);
      root.showToast?.(`⚡ ${summary}`, anyPos ? 'ok' : 'warn', 3200);
    }

    if (ST.cursorIdx >= maxIdx && ST.mode === 'blind' && !ST.revealed) {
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
    ST.orderPop = null;
    ST.addPopPosId = null;
    ST.drawTool = null;
    ST.trendDraft = null;

    const d = ST.drill;
    const step = Math.max(0, ST.cursorIdx - d.startIdx);
    const barBySym = {};
    for (const s of d.symbols) barBySym[s] = d.aligned[s][ST.cursorIdx];

    const reason = customReason || (auto ? '步数走满' : '手动揭示');
    const settled = ST.portfolio.settleAll(barBySym, step, auto ? '步数走满按收盘结算' : '主动揭示按收盘结算');
    ST.durSec = Math.max(ST.durSec, Math.floor((Date.now() - ST.startWallTs) / 1000));
    ST.revealed = true;
    ST.revealBannerHidden = false;

    // 归档到 PracticeStore（仅盲测模式且非历史回看）
    const psStore = getPracticeStore();
    if (ST.mode === 'blind' && !ST.replayReviewSession && typeof psStore?.put === 'function') {
      const startDateStr = C().fmtBjt(d.timeline[d.startIdx], true);
      const endDateStr = C().fmtBjt(d.timeline[ST.cursorIdx], true);
      const archiveId = Date.now();
      ST.archivedId = archiveId;
      const row = ST.portfolio.buildArchiveRow({
        id: archiveId,
        startWallTs: ST.startWallTs,
        symbols: d.symbols,
        tf: d.tf,
        startTs: d.timeline[d.startIdx],
        steps: step,
        maxSteps: d.forward,
        endCapital: settled.endCapital,
        cond: ST.portfolio.liquidated ? '爆仓' : '完成',
        endReason: reason,
        topic: d.topic,
        era: d.era,
        replayMode: d.mode,
        desc: `${d.symbols.join('+')} · ${d.tf} (${startDateStr.slice(0, 10)} ~ ${endDateStr.slice(5, 10)})`,
        durSec: ST.durSec,
        marks: ST.marks,
        drawings: ST.drawings,
      });
      psStore.put(row);
      try {
        if (typeof root.renderTrainerSessions === 'function') root.renderTrainerSessions();
        if (typeof root.renderTrainerStats === 'function') root.renderTrainerStats();
      } catch {}
    }

    // 刷新时间轴为真实时间并展开 +60 根赛后走势
    updateTimeAxisMode();
    renderHeader();
    renderFrame({ fitMode: 'reveal' });
    renderRevealBanner(reason);
    if (ST.drawerOpen) renderDrawer();
  }

  function quitDrill() {
    if (!ST.drill || ST.revealed) return;
    if (!confirm('放弃当前盲测局并直接换新题？（本局将标记为「放弃」存档）')) return;
    stopPlay();
    stopTimer();
    const d = ST.drill;
    const step = Math.max(0, ST.cursorIdx - d.startIdx);
    const psStore = getPracticeStore();
    if (ST.mode === 'blind' && !ST.replayReviewSession && typeof psStore?.put === 'function') {
      // 退还未平仓保证金
      let openMargin = 0;
      for (const p of ST.portfolio.positions) openMargin += C().posMarginOf(p);
      const row = ST.portfolio.buildArchiveRow({
        id: Date.now(),
        startWallTs: ST.startWallTs,
        symbols: d.symbols,
        tf: d.tf,
        startTs: d.timeline[d.startIdx],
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
      });
      psStore.put(row);
      try {
        if (typeof root.renderTrainerSessions === 'function') root.renderTrainerSessions();
      } catch {}
    }
    startNewDrill();
  }

  // ==================== Lightweight Charts v5 多图挂载与联动 ====================

  function createMacdBundle(chart, pal, L, on) {
    const pIdx = on ? 1 : 0;
    const hist = chart.addSeries(L.HistogramSeries, {
      priceScaleId: 'right', lastValueVisible: false, priceLineVisible: false, visible: !!on,
    }, pIdx);
    const diff = chart.addSeries(L.LineSeries, {
      color: pal.macdDiff, lineWidth: 1.1, priceScaleId: 'right',
      lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, visible: !!on,
    }, pIdx);
    const dea = chart.addSeries(L.LineSeries, {
      color: pal.macdDea, lineWidth: 1.1, priceScaleId: 'right',
      lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, visible: !!on,
    }, pIdx);
    return { hist, diff, dea };
  }

  function applyMacdLayout(chart, macd, on) {
    if (!chart || !macd) return;
    const targetIdx = on ? 1 : 0;
    try {
      for (const s of [macd.hist, macd.diff, macd.dea]) {
        s.applyOptions({ visible: !!on });
        s.moveToPane?.(targetIdx);
      }
      const keep = on ? 2 : 1;
      const panes = chart.panes?.() || [];
      for (let i = panes.length - 1; i >= keep; i--) {
        try { panes[i].setPreserveEmptyPane?.(false); } catch {}
        try { chart.removePane?.(i); } catch {}
      }
      const cur = chart.panes?.() || [];
      if (cur[0]) cur[0].setStretchFactor?.(on ? 3.6 : 1);
      if (on && cur[1]) cur[1].setStretchFactor?.(1.1);
    } catch {}
  }

  function destroyCharts() {
    for (const sym of Object.keys(ST.charts)) {
      try { ST.charts[sym]?.chart?.remove(); } catch {}
    }
    ST.charts = Object.create(null);
  }

  function timeToRelativeLabel(ts) {
    if (!ST.drill) return '';
    const d = ST.drill;
    // 二分查找最接近索引
    const tl = d.timeline;
    let lo = 0;
    let hi = tl.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tl[mid] < ts) lo = mid + 1;
      else hi = mid;
    }
    return C().fmtRelativeStep(lo, d.startIdx);
  }

  function formatChartTime(ts, compact = true) {
    const n = Number(ts);
    if (!Number.isFinite(n)) return '';
    if (isBlindMasked()) return timeToRelativeLabel(n);
    return C().fmtBjtAxis(n, compact);
  }

  function updateTimeAxisMode() {
    for (const sym of Object.keys(ST.charts)) {
      const inst = ST.charts[sym];
      if (!inst?.chart) continue;
      inst.chart.applyOptions({
        timeScale: { tickMarkFormatter: ts => formatChartTime(ts, true) },
        localization: { timeFormatter: ts => formatChartTime(ts, false) },
      });
    }
  }

  function findBarByTime(bars, ts) {
    if (!Array.isArray(bars) || !bars.length) return null;
    let lo = 0;
    let hi = bars.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time === ts) return bars[mid];
      if (bars[mid].time < ts) lo = mid + 1;
      else hi = mid - 1;
    }
    return bars[Math.max(0, Math.min(bars.length - 1, hi))];
  }

  function mountCharts() {
    destroyCharts();
    const L = root.LightweightCharts;
    if (!L || !ST.drill) return;
    const pal = chartPalette();

    for (const sym of ST.drill.symbols) {
      const host = document.getElementById(`cdChart_${sym}`);
      const hud = document.getElementById(`cdHud_${sym}`);
      if (!host) continue;
      const samplePx = ST.drill.aligned[sym]?.[ST.drill.startIdx]?.close || 100;
      const prec = C().calcPrecision(samplePx);
      const minMove = Math.pow(10, -prec);

      const chart = L.createChart(host, {
        autoSize: true,
        layout: { background: { color: pal.bg }, textColor: pal.ink, fontSize: 11, fontFamily: 'var(--font-mono), monospace' },
        grid: { vertLines: { color: pal.grid }, horzLines: { color: pal.grid } },
        crosshair: { mode: 0 },
        rightPriceScale: { borderColor: pal.border },
        timeScale: {
          borderColor: pal.border,
          rightOffset: 8,
          timeVisible: true,
          secondsVisible: false,
          tickMarkFormatter: ts => formatChartTime(ts, true),
        },
        localization: {
          timeFormatter: ts => formatChartTime(ts, false),
        },
      });

      const candle = chart.addSeries(L.CandlestickSeries, {
        upColor: pal.up, downColor: pal.down,
        borderUpColor: pal.up, borderDownColor: pal.down,
        wickUpColor: pal.up, wickDownColor: pal.down,
        priceFormat: { type: 'price', precision: prec, minMove },
      }, 0);

      const vol = chart.addSeries(L.HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: '',
        lastValueVisible: false,
        priceLineVisible: false,
        visible: !!ST.volOn,
      }, 0);
      vol.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

      const maSeries = ST.maPeriods.map((period, idx) => ({
        period,
        color: pal.maColors[idx % pal.maColors.length],
        series: chart.addSeries(L.LineSeries, {
          color: pal.maColors[idx % pal.maColors.length],
          lineWidth: 1.15,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          visible: !!ST.maOn,
        }, 0),
      }));

      const macd = createMacdBundle(chart, pal, L, ST.macdOn);
      applyMacdLayout(chart, macd, ST.macdOn);
      const markersApi = typeof L.createSeriesMarkers === 'function' ? L.createSeriesMarkers(candle, []) : null;

      const inst = {
        sym, prec, chart, candle, vol, maSeries, macd, markersApi,
        priceLines: [], trendSeries: [], bars: [], hoverBar: null, host, hud,
      };
      ST.charts[sym] = inst;

      // 1) 多品种同步十字光标
      chart.subscribeCrosshairMove(param => {
        if (ST.syncingCross) return;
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

      // 2) 多品种可选同步逻辑视口缩放
      chart.timeScale().subscribeVisibleLogicalRangeChange(range => {
        if (!ST.syncZoom || ST.syncingRange || !range) return;
        ST.syncingRange = true;
        try {
          for (const os of ST.drill.symbols) {
            if (os === sym || !ST.charts[os]) continue;
            ST.charts[os].chart.timeScale().setVisibleLogicalRange(range);
          }
        } catch {} finally { ST.syncingRange = false; }
      });

      // 3) 图表单击交互：切焦点 + 水平参考线 / 趋势线绘制
      chart.subscribeClick(param => {
        setFocusSym(sym);
        if (!ST.drawTool || !param?.point) return;
        if (param.paneIndex != null && param.paneIndex !== 0) return;
        const px = candle.coordinateToPrice(param.point.y);
        if (!Number.isFinite(px) || px <= 0) return;
        const snappedPx = +px.toFixed(prec);

        if (ST.drawTool === 'hline') {
          ST.drawings.push({ id: `hl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, sym, type: 'hline', price: snappedPx });
          ST.drawTool = null;
          syncDrawButtons();
          renderPriceLinesAndDrawings();
          root.showToast?.(`✓ 已在 ${displaySymLabel(sym)} 添加水平参考线 ${fmtPx(snappedPx, prec)}`, 'info', 1600);
          return;
        }

        if (ST.drawTool === 'trend') {
          const tClick = Number(param.time);
          if (!Number.isFinite(tClick)) return;
          if (!ST.trendDraft || ST.trendDraft.sym !== sym) {
            ST.trendDraft = { sym, time: tClick, price: snappedPx };
            root.showToast?.(`╱ 已锚定 ${displaySymLabel(sym)} 起点，请再单击终点完成趋势线`, 'info', 2200);
          } else {
            const p1 = ST.trendDraft;
            const p2 = { time: tClick, price: snappedPx };
            if (p1.time === p2.time) {
              root.showToast?.('请在不同 K 线上单击终点', 'warn', 1600);
              return;
            }
            const pts = p1.time < p2.time ? [p1, p2] : [p2, p1];
            ST.drawings.push({
              id: `tl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              sym, type: 'trend',
              p1: { time: pts[0].time, price: pts[0].price },
              p2: { time: pts[1].time, price: pts[1].price },
            });
            ST.trendDraft = null;
            ST.drawTool = null;
            syncDrawButtons();
            renderPriceLinesAndDrawings();
            root.showToast?.(`✓ 已在 ${displaySymLabel(sym)} 绘制趋势线`, 'info', 1600);
          }
        }
      });
    }
  }

  function renderPaneHud(sym) {
    const inst = ST.charts[sym];
    if (!inst?.hud) return;
    const b = inst.hoverBar || (inst.bars.length ? inst.bars[inst.bars.length - 1] : null);
    if (!b) { inst.hud.innerHTML = ''; return; }
    const chg = b.open > 0 ? ((b.close - b.open) / b.open) * 100 : 0;
    const tLabel = formatChartTime(b.time, false);
    inst.hud.innerHTML =
      `<span class="cd-hud-t">${esc(tLabel)}</span>` +
      `<span>O <b>${fmtPx(b.open, inst.prec)}</b></span>` +
      `<span>H <b>${fmtPx(b.high, inst.prec)}</b></span>` +
      `<span>L <b>${fmtPx(b.low, inst.prec)}</b></span>` +
      `<span>C <b class="${chg >= 0 ? 'cd-up' : 'cd-dn'}">${fmtPx(b.close, inst.prec)}</b> (${fmtPct(chg)})</span>`;
  }

  function renderPriceLinesAndDrawings() {
    if (!ST.drill) return;
    const pal = chartPalette();
    const L = root.LightweightCharts;

    for (const sym of ST.drill.symbols) {
      const inst = ST.charts[sym];
      if (!inst?.candle) continue;

      // 清理旧价格线
      for (const pl of inst.priceLines) {
        try { inst.candle.removePriceLine(pl); } catch {}
      }
      inst.priceLines = [];
      const addLine = (price, color, title, style = 2, width = 1) => {
        if (!Number.isFinite(price) || price <= 0) return;
        try {
          inst.priceLines.push(inst.candle.createPriceLine({
            price, color, lineWidth: width, lineStyle: style, axisLabelVisible: true, title,
          }));
        } catch {}
      };

      // 持仓入场线 / 止损线 / 止盈线
      const openPos = (ST.portfolio?.positions || []).filter(p => p.sym === sym);
      for (const p of openPos) {
        const avg = C().posAvgEntryOf(p);
        addLine(avg, pal.entry, `${p.side}#${p.id} ${fmtPx(avg, inst.prec)}`, 2, 1.5);
        if (Number.isFinite(p.stop)) addLine(p.stop, pal.stop, `止损 ${fmtPx(p.stop, inst.prec)}`, 1, 1.2);
        if (Number.isFinite(p.tp)) addLine(p.tp, pal.tp, `止盈 ${fmtPx(p.tp, inst.prec)}`, 3, 1.2);
      }

      // 用户水平参考线
      const hlines = ST.drawings.filter(x => x.sym === sym && x.type === 'hline');
      hlines.forEach((hl, i) => addLine(hl.price, pal.refLine, `S/R#${i + 1}`, 0, 1));

      // 清理并重绘两点趋势线
      for (const ts of inst.trendSeries) {
        try { inst.chart.removeSeries(ts); } catch {}
      }
      inst.trendSeries = [];
      if (L && inst.bars.length) {
        const minT = inst.bars[0].time;
        const maxT = inst.bars[inst.bars.length - 1].time;
        const tlines = ST.drawings.filter(x => x.sym === sym && x.type === 'trend');
        for (const tl of tlines) {
          if (tl.p1.time < minT || tl.p2.time > maxT) continue;
          try {
            const s = inst.chart.addSeries(L.LineSeries, {
              color: pal.trendLine,
              lineWidth: 1.6,
              lineStyle: 0,
              priceLineVisible: false,
              lastValueVisible: false,
              crosshairMarkerVisible: false,
            }, 0);
            s.setData([
              { time: tl.p1.time, value: tl.p1.price },
              { time: tl.p2.time, value: tl.p2.price },
            ]);
            inst.trendSeries.push(s);
          } catch {}
        }
      }
    }
  }

  function renderMarkers() {
    if (!ST.drill) return;
    const d = ST.drill;
    const pal = chartPalette();
    const t0Time = d.timeline[d.startIdx];
    const tradesToMark = ST.replayReviewSession?.trades || ST.portfolio?.closedTrades || [];
    const openPos = ST.portfolio?.positions || [];

    for (const sym of d.symbols) {
      const inst = ST.charts[sym];
      if (!inst?.markersApi || !inst.bars.length) continue;
      const minT = inst.bars[0].time;
      const maxT = inst.bars[inst.bars.length - 1].time;
      const markers = [];

      // 起点 T0 标记
      if (t0Time >= minT && t0Time <= maxT) {
        markers.push({
          time: t0Time, position: 'belowBar', color: pal.refLine,
          shape: 'circle', text: 'T0',
        });
      }

      // 揭示终点标记（揭示后可见，便于一眼分辨练习终点与赛后 +60 根）
      if (ST.revealed) {
        const endT = d.timeline[ST.cursorIdx];
        if (endT >= minT && endT <= maxT && endT > t0Time) {
          markers.push({
            time: endT, position: 'aboveBar', color: '#a855f7',
            shape: 'square', text: '终点',
          });
        }
      }

      // 用户信号K / 观察标记
      for (const m of ST.marks) {
        if (m.sym !== sym || m.time < minT || m.time > maxT) continue;
        markers.push({
          time: m.time,
          position: m.kind === 'signal' ? 'belowBar' : 'aboveBar',
          color: m.kind === 'signal' ? '#f59e0b' : '#38bdf8',
          shape: m.kind === 'signal' ? 'arrowUp' : 'circle',
          text: m.kind === 'signal' ? '⚡信号' : '👁观察',
        });
      }

      // 在仓开仓/加仓箭头
      for (const p of openPos) {
        if (p.sym !== sym) continue;
        p.entries.forEach((e, idx) => {
          if (e.t < minT || e.t > maxT) return;
          const isLong = p.side !== '空';
          markers.push({
            time: e.t,
            position: isLong ? 'belowBar' : 'aboveBar',
            color: isLong ? pal.up : pal.down,
            shape: isLong ? 'arrowUp' : 'arrowDown',
            text: idx === 0 ? (isLong ? '开多' : '开空') : '加仓',
          });
        });
      }

      // 已平仓开/平箭头
      for (const tr of tradesToMark) {
        if (tr.symbol !== sym) continue;
        const isLong = tr.side !== '空';
        if (Number.isFinite(tr.entry_ts) && tr.entry_ts >= minT && tr.entry_ts <= maxT && !tr.partial) {
          markers.push({
            time: tr.entry_ts,
            position: isLong ? 'belowBar' : 'aboveBar',
            color: isLong ? pal.up : pal.down,
            shape: isLong ? 'arrowUp' : 'arrowDown',
            text: isLong ? '多' : '空',
          });
        }
        if (Number.isFinite(tr.exit_ts) && tr.exit_ts >= minT && tr.exit_ts <= maxT) {
          markers.push({
            time: tr.exit_ts,
            position: isLong ? 'aboveBar' : 'belowBar',
            color: tr.pnl_u >= 0 ? '#10b981' : '#f43f5e',
            shape: isLong ? 'arrowDown' : 'arrowUp',
            text: `${tr.partial ? '减' : '平'}${tr.pnl_u >= 0 ? '+' : ''}${Math.round(tr.pnl_u)}`,
          });
        }
      }

      markers.sort((a, b) => a.time - b.time);
      try { inst.markersApi.setMarkers(markers); } catch {}
    }
  }

  function renderFrame({ fitMode = 'none' } = {}) {
    if (!ST.drill) return;
    const pal = chartPalette();
    const frame = C().buildCausalFrame(ST.drill, ST.cursorIdx, {
      maPeriods: ST.maPeriods,
      revealed: ST.revealed,
      showDailyCtx: ST.showDailyCtx,
      includeMacd: ST.macdOn,
    });
    ST.lastFrame = frame;

    ST.syncingRange = true;
    try {
      for (const sym of frame.symbols) {
        const inst = ST.charts[sym];
        const fs = frame.perSym[sym];
        if (!inst?.candle || !fs) continue;

        inst.bars = fs.candles;
        inst.candle.setData(fs.candles.map(b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })));
        inst.vol.setData(ST.volOn
          ? fs.candles.map(b => ({ time: b.time, value: b.volume || 0, color: b.close >= b.open ? pal.upVol : pal.downVol }))
          : []);

        for (const m of inst.maSeries) {
          m.series.applyOptions({ visible: !!ST.maOn });
          m.series.setData(ST.maOn ? (fs.ma[m.period] || []) : []);
        }

        if (ST.macdOn && fs.macd) {
          inst.macd.hist.setData(fs.macd.hist.map(h => ({ time: h.time, value: h.value, color: h.value >= 0 ? pal.macdUp : pal.macdDn })));
          inst.macd.diff.setData(fs.macd.dif);
          inst.macd.dea.setData(fs.macd.dea);
        } else {
          inst.macd.hist.setData([]);
          inst.macd.diff.setData([]);
          inst.macd.dea.setData([]);
        }

        const len = fs.candles.length;
        if (len > 0) {
          if (fitMode === 'start') {
            const span = frame.symbols.length === 3 ? 85 : frame.symbols.length === 2 ? 105 : 130;
            try { inst.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, len - span), to: len + 8 }); } catch {}
          } else if (fitMode === 'reveal') {
            const from = Math.max(0, frame.startIdx - frame.visStartIdx - 40);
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

    renderPriceLinesAndDrawings();
    renderMarkers();
    renderTransport();
    if (ST.drawerOpen) renderDrawer();
  }

  function applyThemeToCharts() {
    if (!ST.open) return;
    const pal = chartPalette();
    for (const sym of Object.keys(ST.charts)) {
      const inst = ST.charts[sym];
      if (!inst?.chart) continue;
      inst.chart.applyOptions({
        layout: { background: { color: pal.bg }, textColor: pal.ink },
        grid: { vertLines: { color: pal.grid }, horzLines: { color: pal.grid } },
        rightPriceScale: { borderColor: pal.border },
        timeScale: { borderColor: pal.border },
      });
      inst.candle.applyOptions({
        upColor: pal.up, downColor: pal.down,
        borderUpColor: pal.up, borderDownColor: pal.down,
        wickUpColor: pal.up, wickDownColor: pal.down,
      });
      inst.maSeries.forEach((m, idx) => {
        m.color = pal.maColors[idx % pal.maColors.length];
        m.series.applyOptions({ color: m.color });
      });
      inst.macd.diff.applyOptions({ color: pal.macdDiff });
      inst.macd.dea.applyOptions({ color: pal.macdDea });
    }
    if (ST.drill) renderFrame({ fitMode: 'none' });
  }

  // ==================== 局部 UI 渲染 ====================

  function setFocusSym(sym) {
    if (!ST.symbols.includes(sym) || ST.focusSym === sym) return;
    ST.focusSym = sym;
    document.querySelectorAll('#cdStage .cd-pane').forEach(el => {
      el.classList.toggle('is-focus', el.dataset.sym === sym);
    });
    if (ST.symbols.length === 3 && ST.layout3 === 'focus') {
      applyStageGridClasses();
    }
    renderTransport();
  }

  function toggleZoomSym(sym) {
    ST.zoomSym = ST.zoomSym === sym ? null : sym;
    if (ST.zoomSym) ST.focusSym = ST.zoomSym;
    applyStageGridClasses();
    renderTransport();
  }

  function applyStageGridClasses() {
    const stage = document.getElementById('cdStage');
    if (!stage) return;
    const n = ST.symbols.length;
    stage.classList.remove('cd-grid-1', 'cd-grid-2-col', 'cd-grid-2-row', 'cd-grid-3-col', 'cd-grid-3-focus', 'cd-grid-zoom');
    if (ST.zoomSym && ST.symbols.includes(ST.zoomSym)) {
      stage.classList.add('cd-grid-zoom');
    } else if (n === 1) {
      stage.classList.add('cd-grid-1');
    } else if (n === 2) {
      stage.classList.add(ST.layout2 === 'row' ? 'cd-grid-2-row' : 'cd-grid-2-col');
    } else {
      stage.classList.add(ST.layout3 === 'focus' ? 'cd-grid-3-focus' : 'cd-grid-3-col');
    }
    stage.querySelectorAll('.cd-pane').forEach(el => {
      const s = el.dataset.sym;
      const isZoomed = !!ST.zoomSym;
      el.hidden = isZoomed && s !== ST.zoomSym;
      el.classList.toggle('is-focus', s === ST.focusSym);
      el.classList.toggle('is-main-slot', n === 3 && ST.layout3 === 'focus' && s === ST.focusSym);
      const zBtn = el.querySelector('.cd-zoom-btn');
      if (zBtn) zBtn.textContent = ST.zoomSym === s ? '↩ 还原' : '⛶';
    });
  }

  function renderStageLayout() {
    const stage = document.getElementById('cdStage');
    if (!stage) return;
    const syms = ST.drill ? ST.drill.symbols : ST.symbols;
    stage.innerHTML = syms.map((sym, idx) => {
      const meta = C().SYMBOLS[sym];
      return `
        <section class="cd-pane${sym === ST.focusSym ? ' is-focus' : ''}" data-sym="${sym}">
          <div class="cd-pane-head" data-pane-head="${sym}">
            <div class="cd-ph-left">
              <span class="cd-idx-kbd" title="按 ${idx + 1} 聚焦此品种">${idx + 1}</span>
              <span class="cd-sym-dot" style="background:${meta.color}"></span>
              <b class="cd-sym-name" id="cdSymName_${sym}">${esc(displaySymLabel(sym))}</b>
              <span class="cd-ph-px tnum" id="cdPx_${sym}">—</span>
              <span class="cd-ph-chg tnum" id="cdChg_${sym}"></span>
              <span class="cd-ph-rs tnum" id="cdRs_${sym}"></span>
              <span class="cd-ph-1d" id="cd1d_${sym}"></span>
            </div>
            <div class="cd-ph-right">
              <span class="cd-ph-pos" id="cdPos_${sym}"></span>
              <button type="button" class="cd-mini-btn cd-zoom-btn" data-zoom="${sym}" title="放大单图 / 恢复多图 (快捷键 F 或双击标题)">⛶</button>
            </div>
          </div>
          <div class="cd-chart-wrap">
            <div class="cd-chart-hud tnum" id="cdHud_${sym}"></div>
            <div class="cd-chart-host" id="cdChart_${sym}"></div>
          </div>
        </section>`;
    }).join('');

    stage.querySelectorAll('.cd-pane').forEach(el => {
      el.addEventListener('pointerdown', () => setFocusSym(el.dataset.sym));
    });
    stage.querySelectorAll('[data-pane-head]').forEach(el => {
      el.addEventListener('dblclick', e => {
        if (e.target.closest('button')) return;
        toggleZoomSym(el.dataset.paneHead);
      });
    });
    stage.querySelectorAll('[data-zoom]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        toggleZoomSym(btn.dataset.zoom);
      });
    });

    applyStageGridClasses();
  }

  function renderPaneHeader(sym, fs, anchorSym) {
    const nameEl = document.getElementById(`cdSymName_${sym}`);
    if (nameEl) nameEl.textContent = displaySymLabel(sym);
    const inst = ST.charts[sym];
    const prec = inst?.prec ?? C().calcPrecision(fs.curBar.close);

    const pxEl = document.getElementById(`cdPx_${sym}`);
    if (pxEl) pxEl.textContent = fmtPx(fs.curBar.close, prec);

    const chgEl = document.getElementById(`cdChg_${sym}`);
    if (chgEl) {
      chgEl.textContent = `T0 ${fmtPct(fs.pctFromT0)}`;
      chgEl.className = `cd-ph-chg tnum ${fs.pctFromT0 >= 0 ? 'cd-up' : 'cd-dn'}`;
    }

    const rsEl = document.getElementById(`cdRs_${sym}`);
    if (rsEl) {
      if (ST.symbols.length >= 2 && sym !== anchorSym) {
        const rs = fs.rsVsAnchor;
        const tag = rs >= 0.4 ? '强' : rs <= -0.4 ? '弱' : '平';
        rsEl.textContent = `RS ${fmtPct(rs)} ${tag}`;
        rsEl.title = `相对 ${displaySymLabel(anchorSym)} 强弱差: ${fmtPct(rs)}`;
        rsEl.className = `cd-ph-rs tnum ${rs >= 0.4 ? 'is-strong' : rs <= -0.4 ? 'is-weak' : ''}`;
        rsEl.hidden = false;
      } else {
        rsEl.hidden = true;
      }
    }

    const d1El = document.getElementById(`cd1d_${sym}`);
    if (d1El) {
      if (ST.showDailyCtx && fs.dailyCtx) {
        const dc = fs.dailyCtx;
        const shortAlign = dc.alignLabel.replace('排列', '').replace('均线', '');
        d1El.hidden = false;
        d1El.className = `cd-ph-1d is-${dc.alignTone}`;
        d1El.textContent = `${shortAlign} ${fmtPct(dc.dayChgPct, true, 1)}`;
        d1El.title = `严格因果 1D 背景（当日未收盘日线仅由已步进 ${ST.tf} 聚合）· ${dc.alignLabel} · 日内 ${fmtPct(dc.dayChgPct, true, 1)} · 近20日位 ${Math.round(dc.pos20Pct)}% · 距20日高 ${fmtPct(dc.distHi20Pct, true, 1)}`;
      } else {
        d1El.hidden = true;
      }
    }

    const posEl = document.getElementById(`cdPos_${sym}`);
    if (posEl) {
      const openPos = (ST.portfolio?.positions || []).filter(p => p.sym === sym);
      if (!openPos.length) {
        posEl.innerHTML = '';
      } else {
        posEl.innerHTML = openPos.map(p => {
          const pnl = C().posPnlAt(p, fs.curBar.close);
          const r = C().posRAt(p, fs.curBar.close);
          const be = C().posBeState(p, fs.curBar.close);
          return `<span class="cd-pos-chip ${pnl >= 0 ? 'is-up' : 'is-dn'}">
            <b>${p.side}${p.entries[0].leverage}x</b> ${fmtU(pnl)}${r != null ? ` (${r >= 0 ? '+' : ''}${r.toFixed(1)}R)` : ''}
            ${be.canBe ? `<button type="button" class="cd-chip-act${be.ready ? ' is-ready' : ''}" data-pos-be="${p.id}" title="一键推保本">🛡</button>` : ''}
            <button type="button" class="cd-chip-act" data-pos-half="${p.id}" title="平半仓 50%">½</button>
            <button type="button" class="cd-chip-act is-close" data-pos-close="${p.id}" title="市价全平">平</button>
          </span>`;
        }).join('');
        posEl.querySelectorAll('[data-pos-be]').forEach(b => b.addEventListener('click', e => {
          e.stopPropagation();
          quickBeOne(Number(b.dataset.posBe));
        }));
        posEl.querySelectorAll('[data-pos-half]').forEach(b => b.addEventListener('click', e => {
          e.stopPropagation();
          quickCloseOne(Number(b.dataset.posHalf), 0.5, '快捷减半');
        }));
        posEl.querySelectorAll('[data-pos-close]').forEach(b => b.addEventListener('click', e => {
          e.stopPropagation();
          quickCloseOne(Number(b.dataset.posClose), 1, '快捷全平');
        }));
      }
    }
  }

  function buildMultiSparkSvg(frame) {
    if (!frame || frame.symbols.length < 2) return '';
    const W = 132;
    const H = 24;
    let mn = -0.5;
    let mx = 0.5;
    let maxLen = 1;
    for (const s of frame.symbols) {
      const arr = frame.perSym[s]?.sparkPct || [];
      if (arr.length > maxLen) maxLen = arr.length;
      for (const v of arr) { if (v < mn) mn = v; if (v > mx) mx = v; }
    }
    if (maxLen < 2) return '';
    const span = Math.max(0.5, mx - mn);
    const yOf = v => +(H - 2 - ((v - mn) / span) * (H - 4)).toFixed(1);
    const y0 = yOf(0);
    const paths = frame.symbols.map(s => {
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

  function renderHeader() {
    const rootEl = document.getElementById('cryptoDrillModal');
    if (!rootEl) return;

    rootEl.querySelectorAll('[data-cd-mode]').forEach(b => b.classList.toggle('is-active', b.dataset.cdMode === ST.mode));
    rootEl.querySelectorAll('[data-cd-tf]').forEach(b => b.classList.toggle('is-active', b.dataset.cdTf === ST.tf));
    rootEl.querySelectorAll('[data-cd-sym]').forEach(b => b.classList.toggle('is-active', ST.symbols.includes(b.dataset.cdSym)));

    const blindWrap = document.getElementById('cdBlindOpts');
    const freeWrap = document.getElementById('cdFreeOpts');
    if (blindWrap) blindWrap.hidden = ST.mode !== 'blind';
    if (freeWrap) freeWrap.hidden = ST.mode !== 'free';

    const eraSel = document.getElementById('cdEraSel');
    if (eraSel) eraSel.value = ST.era;
    const topicSel = document.getElementById('cdTopicSel');
    if (topicSel) topicSel.value = ST.topic;
    const fwdSel = document.getElementById('cdFwdSel');
    if (fwdSel) fwdSel.value = String(ST.forward);
    const dateInp = document.getElementById('cdFreeDate');
    if (dateInp && dateInp.value !== ST.freeDateStr) dateInp.value = ST.freeDateStr;

    const layBtn = document.getElementById('cdLayoutBtn');
    if (layBtn) {
      if (ST.symbols.length <= 1) {
        layBtn.hidden = true;
      } else if (ST.symbols.length === 2) {
        layBtn.hidden = false;
        layBtn.textContent = ST.layout2 === 'col' ? '◫ 左右双列' : '☰ 上下双排';
      } else {
        layBtn.hidden = false;
        layBtn.textContent = ST.layout3 === 'col' ? '⫼ 三列并排' : '◧ 1主+2副';
      }
    }

    const setToggle = (id, on) => document.getElementById(id)?.classList.toggle('is-active', !!on);
    setToggle('cdMaBtn', ST.maOn);
    setToggle('cdVolBtn', ST.volOn);
    setToggle('cdMacdBtn', ST.macdOn);
    setToggle('cd1dBtn', ST.showDailyCtx);
    setToggle('cdSyncZoomBtn', ST.syncZoom);
    const anonBtn = document.getElementById('cdAnonBtn');
    if (anonBtn) {
      anonBtn.hidden = ST.mode !== 'blind';
      anonBtn.classList.toggle('is-active', !!ST.anonSyms);
    }

    // 统计历史加密局数
    const histCount = getCryptoHistory().length;
    const histBtn = document.getElementById('cdHistBtn');
    if (histBtn) histBtn.innerHTML = `📊 战绩${histCount ? ` <b>${histCount}</b>` : ''}`;
  }

  function syncDrawButtons() {
    document.getElementById('cdHlineBtn')?.classList.toggle('is-active', ST.drawTool === 'hline');
    document.getElementById('cdTrendBtn')?.classList.toggle('is-active', ST.drawTool === 'trend');
  }

  function renderTransport() {
    const d = ST.drill;
    const f = ST.lastFrame;
    const inRun = !!d && !(ST.mode === 'blind' && ST.revealed);

    const progEl = document.getElementById('cdProg');
    if (progEl) {
      const step = d ? Math.max(0, ST.cursorIdx - d.startIdx) : 0;
      const maxS = d ? d.forward : ST.forward;
      progEl.textContent = `T+${step} / ${maxS}`;
      progEl.style.setProperty('--p', String(Math.min(1, step / Math.max(1, maxS))));
    }

    const dateBadge = document.getElementById('cdDateBadge');
    if (dateBadge) {
      if (!d) {
        dateBadge.textContent = '等待出题';
      } else if (isBlindMasked()) {
        dateBadge.textContent = `盲测中 · ${ST.tf} · 日期隐藏`;
      } else {
        dateBadge.textContent = `${C().fmtBjt(d.timeline[ST.cursorIdx], true)} · ${d.tf}`;
      }
    }

    const timerEl = document.getElementById('cdTimer');
    if (timerEl) {
      timerEl.hidden = ST.mode !== 'blind';
      timerEl.textContent = fmtDur(ST.durSec);
    }

    const nextBtn = document.getElementById('cdNextBtn');
    const next5Btn = document.getElementById('cdNext5Btn');
    const playBtn = document.getElementById('cdPlayBtn');
    if (nextBtn) nextBtn.disabled = !inRun;
    if (next5Btn) next5Btn.disabled = !inRun;
    if (playBtn) playBtn.disabled = !inRun;

    const extBtn = document.getElementById('cdExtendBtn');
    if (extBtn) extBtn.hidden = !(ST.mode === 'free' && !!d);

    const focusLbl = displaySymLabel(ST.focusSym);
    const longBtn = document.getElementById('cdLongBtn');
    const shortBtn = document.getElementById('cdShortBtn');
    if (longBtn) { longBtn.disabled = !inRun; longBtn.innerHTML = `做多 ${esc(focusLbl)} <kbd>B</kbd>`; }
    if (shortBtn) { shortBtn.disabled = !inRun; shortBtn.innerHTML = `做空 ${esc(focusLbl)} <kbd>S</kbd>`; }

    // 推保本按钮状态
    const beBtn = document.getElementById('cdBeBtn');
    if (beBtn) {
      const openPos = ST.portfolio?.positions || [];
      const prices = {};
      if (f) for (const s of f.symbols) prices[s] = f.perSym[s]?.curBar?.close;
      const canBeList = openPos.filter(p => C().posBeState(p, prices[p.sym]).canBe);
      const readyList = openPos.filter(p => C().posBeState(p, prices[p.sym]).ready);
      beBtn.hidden = !inRun || openPos.length === 0;
      beBtn.disabled = canBeList.length === 0;
      beBtn.classList.toggle('is-ready', readyList.length > 0);
      beBtn.innerHTML = `🛡 推保本${canBeList.length > 1 ? `(${canBeList.length})` : ''} <kbd>E</kbd>`;
    }

    // 信号K / 观察
    const curT = d ? d.timeline[ST.cursorIdx] : null;
    const curMark = curT != null ? ST.marks.find(m => m.sym === ST.focusSym && m.time === curT) : null;
    const sigBtn = document.getElementById('cdSigBtn');
    const watBtn = document.getElementById('cdWatBtn');
    if (sigBtn) { sigBtn.disabled = !d; sigBtn.classList.toggle('is-active', curMark?.kind === 'signal'); }
    if (watBtn) { watBtn.disabled = !d; watBtn.classList.toggle('is-active', curMark?.kind === 'watch'); }
    syncDrawButtons();

    // 账户净值与多币对比 Sparkline
    const eqEl = document.getElementById('cdEqBox');
    if (eqEl && ST.portfolio && f) {
      const prices = {};
      for (const s of f.symbols) prices[s] = f.perSym[s]?.curBar?.close;
      const { eq } = ST.portfolio.equityAt(prices);
      const pnl = eq - ST.portfolio.capital0;
      const pct = (pnl / ST.portfolio.capital0) * 100;
      const posCnt = ST.portfolio.positions.length;
      const trCnt = ST.portfolio.closedTrades.length;
      eqEl.innerHTML =
        `<span class="cd-eq-val tnum" title="可用保证金 ${Math.round(ST.portfolio.balance).toLocaleString('en-US')}U">净值 <b class="${pnl >= 0 ? 'cd-up' : 'cd-dn'}">${Math.round(eq).toLocaleString('en-US')}U</b> (${fmtPct(pct)})</span>` +
        `<button type="button" class="cd-btn cd-pos-drawer-btn${posCnt ? ' has-pos' : ''}" id="cdPosDrawerBtn" title="在仓 ${posCnt} 笔 · 本局已平仓 ${trCnt} 笔">仓 <b>${posCnt}</b>/${trCnt}</button>`;
      document.getElementById('cdPosDrawerBtn')?.addEventListener('click', () => {
        ST.drawerTab = 'positions';
        ST.drawerOpen = !ST.drawerOpen;
        renderDrawer();
      });
    }

    const sparkHost = document.getElementById('cdMultiSpark');
    if (sparkHost) sparkHost.innerHTML = buildMultiSparkSvg(f);

    // 揭示 / 放弃 / 下一题按钮
    const revBtn = document.getElementById('cdRevealBtn');
    const quitBtn = document.getElementById('cdQuitBtn');
    const nextDrillBtn = document.getElementById('cdAgainBtn');
    if (revBtn) revBtn.hidden = !(ST.mode === 'blind' && !!d && !ST.revealed);
    if (quitBtn) quitBtn.hidden = !(ST.mode === 'blind' && !!d && !ST.revealed);
    if (nextDrillBtn) nextDrillBtn.hidden = !(ST.mode === 'blind' && !!d && ST.revealed);

    const clearDrawBtn = document.getElementById('cdClearDrawBtn');
    if (clearDrawBtn) clearDrawBtn.hidden = ST.drawings.length === 0;
  }

  function renderRevealBanner(reason = '') {
    const el = document.getElementById('cdRevealBanner');
    if (!el) return;
    if (!ST.drill || !ST.revealed || ST.revealBannerHidden) {
      el.hidden = true;
      return;
    }
    const d = ST.drill;
    const pf = ST.portfolio;
    const rev = ST.replayReviewSession;
    const step = Math.max(0, ST.cursorIdx - d.startIdx);
    const startStr = C().fmtBjt(d.timeline[d.startIdx], true);
    const endStr = C().fmtBjt(d.timeline[ST.cursorIdx], true);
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

    // 计算各品种在 T0 -> 终点的真实涨跌幅
    const mktChips = d.symbols.map(s => {
      const c0 = d.aligned[s][d.startIdx].close;
      const c1 = d.aligned[s][ST.cursorIdx].close;
      const r = ((c1 - c0) / c0) * 100;
      const ps = perSym.find(x => x.sym === s);
      const tradeStr = ps && ps.orders > 0 ? ` · 战绩 ${ps.wins}/${ps.orders} (${fmtU(ps.pnl)})` : '';
      return `<span class="cd-rev-chip"><i class="cd-sym-dot" style="background:${C().SYMBOLS[s].color}"></i><b>${s}</b> <span class="${r >= 0 ? 'cd-up' : 'cd-dn'}">${fmtPct(r)}</span>${tradeStr}</span>`;
    }).join('');

    const canCurate = ((rev?.trades?.length || pf.closedTrades.length) > 0) && ST.archivedId != null;

    el.hidden = false;
    el.innerHTML = `
      <div class="cd-rev-main">
        <span class="cd-rev-title">🎯 ${rev ? '历史回看' : '答案揭晓'} · ${esc(d.tf)}</span>
        <span class="cd-rev-meta">真实区间 <b>${esc(startStr)} → ${esc(endStr)}</b> · 走了 <b>${step}/${d.forward}</b> 根（已展开赛后 +${d.tail} 根）${reason ? ` · ${esc(reason)}` : ''} · 用时 ${fmtDur(ST.durSec)}</span>
        <span class="cd-rev-pnl">净盈亏 <b class="${pnl >= 0 ? 'cd-up' : 'cd-dn'}">${fmtU(pnl)} (${fmtPct(pct)})</b> · 最大回撤 ${ddAct.toFixed(1)}%${hadAdds ? ` · 加仓贡献 <b class="${addGain >= 0 ? 'cd-up' : 'cd-dn'}">${fmtU(addGain)}</b> (不加仓回撤 ${ddCf.toFixed(1)}%)` : ''}</span>
        ${buildEquitySparkSvg(curve, cap0)}
      </div>
      <div class="cd-rev-sub">
        <div class="cd-rev-chips">${mktChips}</div>
        <div class="cd-rev-acts">
          ${canCurate ? '<button type="button" class="cd-btn" id="cdCurateBtn">📥 核对入题库</button>' : ''}
          <button type="button" class="cd-btn is-primary" id="cdRevNextBtn">🔄 下一题 <kbd>N</kbd></button>
          <button type="button" class="cd-btn" id="cdRevCloseBtn" title="收起横幅方便看图">✕</button>
        </div>
      </div>`;

    document.getElementById('cdRevNextBtn')?.addEventListener('click', () => startNewDrill());
    document.getElementById('cdRevCloseBtn')?.addEventListener('click', () => {
      ST.revealBannerHidden = true;
      el.hidden = true;
    });
    document.getElementById('cdCurateBtn')?.addEventListener('click', () => {
      const sid = ST.archivedId;
      if (typeof root.LazyFeatures !== 'undefined') {
        root.LazyFeatures.ensure('qbank').then(() => root.QBankUI?.curateSession?.(sid));
      } else {
        root.QBankUI?.curateSession?.(sid);
      }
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
    ov.hidden = true;
  }

  // ==================== 快捷下单、持仓管理与标记 ====================

  function openOrderPopover(side, symOverride) {
    if (!ST.drill || !ST.lastFrame) return;
    if (ST.mode === 'blind' && ST.revealed) return;
    const sym = symOverride && ST.symbols.includes(symOverride) ? symOverride : ST.focusSym;
    setFocusSym(sym);
    ST.orderPop = { sym, side: side === '空' ? '空' : '多' };
    renderOrderPopover();
  }

  function closeOrderPopover() {
    ST.orderPop = null;
    const pop = document.getElementById('cdOrderPop');
    if (pop) pop.hidden = true;
  }

  function renderOrderPopover() {
    const pop = document.getElementById('cdOrderPop');
    if (!pop) return;
    if (!ST.orderPop || !ST.lastFrame || !ST.portfolio) {
      pop.hidden = true;
      return;
    }
    const { sym, side } = ST.orderPop;
    const fs = ST.lastFrame.perSym[sym];
    if (!fs) { pop.hidden = true; return; }

    const prec = C().calcPrecision(fs.curBar.close);
    const px = fs.curBar.close;
    const presets = C().calcCausalStopPresets(fs, side);
    const defStop = presets[0]?.price || '';
    const avail = Math.max(0, ST.portfolio.balance);
    const defCap = Math.min(avail, Math.round(ST.portfolio.capital0 * 0.25));
    const lev = ST.defaultLev;

    // 合并加密联动标签 + 主站 QuickCore 标签
    const extraTags = C().CRYPTO_ENTRY_TAGS;
    const isLong = side !== '空';

    pop.hidden = false;
    pop.innerHTML = `
      <div class="cd-ord-card">
        <div class="cd-ord-head">
          <div class="cd-ord-title">
            <span class="cd-side-badge ${isLong ? 'is-long' : 'is-short'}">${isLong ? '做多 LONG' : '做空 SHORT'}</span>
            <select id="cdOrdSym" class="cd-sel">
              ${ST.symbols.map(s => `<option value="${s}"${s === sym ? ' selected' : ''}>${esc(displaySymLabel(s))}</option>`).join('')}
            </select>
            <span class="cd-ord-px tnum">@ ${fmtPx(px, prec)}</span>
          </div>
          <div class="cd-ord-side-sw">
            <button type="button" class="cd-mini-btn${isLong ? ' is-long' : ''}" data-ord-side="多">做多</button>
            <button type="button" class="cd-mini-btn${!isLong ? ' is-short' : ''}" data-ord-side="空">做空</button>
            <button type="button" class="cd-mini-btn" id="cdOrdClose">✕</button>
          </div>
        </div>

        <div class="cd-ord-grid">
          <label class="cd-field">
            <span>保证金 (可用 ${Math.round(avail).toLocaleString('en-US')}U)</span>
            <input type="number" id="cdOrdCap" class="cd-inp tnum" value="${defCap}" min="10" max="${avail}" step="100">
            <div class="cd-pills">
              ${[0.1, 0.25, 0.5, 1].map(r => `<button type="button" class="cd-pill" data-cap-pct="${r}">${Math.round(r * 100)}%</button>`).join('')}
              <button type="button" class="cd-pill is-risk" data-risk-pct="0.01" title="按止损距离反推：触发止损恰好亏 1% 本金">1%风控</button>
              <button type="button" class="cd-pill is-risk" data-risk-pct="0.02" title="按止损距离反推：触发止损恰好亏 2% 本金">2%风控</button>
            </div>
          </label>

          <label class="cd-field">
            <span>杠杆倍数</span>
            <input type="number" id="cdOrdLev" class="cd-inp tnum" value="${lev}" min="1" max="50" step="1">
            <div class="cd-pills">
              ${[2, 3, 5, 10, 20].map(l => `<button type="button" class="cd-pill${l === lev ? ' is-on' : ''}" data-lev="${l}">${l}x</button>`).join('')}
            </div>
          </label>

          <label class="cd-field">
            <span>因果止损价 (SL)</span>
            <input type="number" id="cdOrdStop" class="cd-inp tnum" value="${defStop}" step="${Math.pow(10, -prec)}" placeholder="可选">
            <div class="cd-pills">
              ${presets.map(pr => `<button type="button" class="cd-pill" data-sl="${pr.price}" title="${pr.label} ${fmtPx(pr.price, prec)}">${pr.label} (${pr.distPct}%)</button>`).join('')}
              <button type="button" class="cd-pill" data-sl="">不设</button>
            </div>
          </label>

          <label class="cd-field">
            <span>目标止盈价 (TP · 可选)</span>
            <input type="number" id="cdOrdTp" class="cd-inp tnum" value="" step="${Math.pow(10, -prec)}" placeholder="留空手动平仓">
            <div class="cd-pills">
              ${[1.5, 2, 3, 5].map(rr => `<button type="button" class="cd-pill" data-rr="${rr}">${rr}R</button>`).join('')}
              <button type="button" class="cd-pill" data-tp-clear="1">清空</button>
            </div>
          </label>
        </div>

        <div class="cd-ord-tags">
          <div class="cd-ord-lbl">入场逻辑标签（可选，点击多选）</div>
          <div class="cd-tag-list" id="cdOrdTagList">
            ${extraTags.map(t => `<button type="button" class="cd-tag-pill" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}
          </div>
        </div>

        <div class="cd-ord-foot">
          <span class="cd-ord-risk tnum" id="cdOrdRiskInfo"></span>
          <div class="cd-ord-btns">
            <button type="button" class="cd-btn" id="cdOrdCancel">取消 <kbd>Esc</kbd></button>
            <button type="button" class="cd-btn ${isLong ? 'is-long-cta' : 'is-short-cta'}" id="cdOrdSubmit">确认${isLong ? '做多' : '做空'} <kbd>Enter</kbd></button>
          </div>
        </div>
      </div>`;

    const capEl = document.getElementById('cdOrdCap');
    const levEl = document.getElementById('cdOrdLev');
    const stopEl = document.getElementById('cdOrdStop');
    const tpEl = document.getElementById('cdOrdTp');
    const riskEl = document.getElementById('cdOrdRiskInfo');

    const updateRiskPreview = () => {
      const cap = Number(capEl.value) || 0;
      const lv = Number(levEl.value) || 1;
      const stp = Number(stopEl.value);
      const notional = cap * lv;
      if (Number.isFinite(stp) && stp > 0) {
        const riskPct = Math.abs(px - stp) / px;
        const riskU = notional * riskPct;
        const acctPct = (riskU / ST.portfolio.capital0) * 100;
        riskEl.textContent = `名义 ${Math.round(notional).toLocaleString('en-US')}U · 止损风险 -${Math.round(riskU)}U (${acctPct.toFixed(2)}%本金)`;
      } else {
        riskEl.textContent = `名义 ${Math.round(notional).toLocaleString('en-US')}U · 未设止损`;
      }
    };
    updateRiskPreview();

    document.getElementById('cdOrdSym')?.addEventListener('change', e => {
      ST.orderPop.sym = e.target.value;
      setFocusSym(e.target.value);
      renderOrderPopover();
    });
    pop.querySelectorAll('[data-ord-side]').forEach(b => b.addEventListener('click', () => {
      ST.orderPop.side = b.dataset.ordSide;
      renderOrderPopover();
    }));
    document.getElementById('cdOrdClose')?.addEventListener('click', closeOrderPopover);
    document.getElementById('cdOrdCancel')?.addEventListener('click', closeOrderPopover);

    pop.querySelectorAll('[data-cap-pct]').forEach(b => b.addEventListener('click', () => {
      capEl.value = String(Math.floor(avail * Number(b.dataset.capPct)));
      updateRiskPreview();
    }));
    pop.querySelectorAll('[data-risk-pct]').forEach(b => b.addEventListener('click', () => {
      const stp = Number(stopEl.value);
      const lv = Math.max(1, Number(levEl.value) || 5);
      if (!Number.isFinite(stp) || stp <= 0 || Math.abs(px - stp) <= 0) {
        root.showToast?.('请先选择止损价后再按固定风险反推仓位', 'warn', 2000);
        return;
      }
      const dist = Math.abs(px - stp) / px;
      const targetRiskU = ST.portfolio.capital0 * Number(b.dataset.riskPct);
      const needCap = Math.min(avail, Math.floor(targetRiskU / (dist * lv)));
      capEl.value = String(Math.max(10, needCap));
      updateRiskPreview();
    }));
    pop.querySelectorAll('[data-lev]').forEach(b => b.addEventListener('click', () => {
      levEl.value = b.dataset.lev;
      ST.defaultLev = Number(b.dataset.lev);
      savePrefs();
      pop.querySelectorAll('[data-lev]').forEach(x => x.classList.toggle('is-on', x === b));
      updateRiskPreview();
    }));
    pop.querySelectorAll('[data-sl]').forEach(b => b.addEventListener('click', () => {
      stopEl.value = b.dataset.sl;
      updateRiskPreview();
    }));
    pop.querySelectorAll('[data-rr]').forEach(b => b.addEventListener('click', () => {
      const stp = Number(stopEl.value);
      if (!Number.isFinite(stp) || stp <= 0) {
        root.showToast?.('请先设止损价以按盈亏比计算目标止盈', 'warn', 1800);
        return;
      }
      const rr = Number(b.dataset.rr);
      const dist = Math.abs(px - stp);
      const tpPx = isLong ? px + dist * rr : px - dist * rr;
      if (tpPx > 0) tpEl.value = tpPx.toFixed(prec);
    }));
    pop.querySelector('[data-tp-clear]')?.addEventListener('click', () => { tpEl.value = ''; });
    pop.querySelectorAll('[data-tag]').forEach(b => b.addEventListener('click', () => b.classList.toggle('is-on')));

    [capEl, levEl, stopEl].forEach(el => el.addEventListener('input', updateRiskPreview));

    const submit = () => {
      const tags = [...pop.querySelectorAll('[data-tag].is-on')].map(b => b.dataset.tag);
      const step = Math.max(0, ST.cursorIdx - ST.drill.startIdx);
      const res = ST.portfolio.openPosition({
        sym, tf: ST.drill.tf, side, price: px, t: fs.curBar.time, step,
        capital: Number(capEl.value),
        leverage: Number(levEl.value),
        stop: stopEl.value ? Number(stopEl.value) : null,
        tp: tpEl.value ? Number(tpEl.value) : null,
        tags,
      });
      if (!res.ok) {
        root.showToast?.(`⚠ ${res.error}`, 'warn', 2400);
        return;
      }
      ST.defaultLev = Math.max(1, Math.min(50, Number(levEl.value) || 5));
      savePrefs();
      closeOrderPopover();
      renderFrame({ fitMode: 'none' });
      root.showToast?.(`✓ 已${side} ${displaySymLabel(sym)} @ ${fmtPx(px, prec)}`, 'ok', 2000);
    };
    document.getElementById('cdOrdSubmit')?.addEventListener('click', submit);
    pop.onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeOrderPopover(); }
    };
    setTimeout(() => capEl?.focus(), 20);
  }

  function quickBeOne(posId) {
    if (!ST.portfolio || !ST.lastFrame) return;
    const p = ST.portfolio.positions.find(x => x.id === posId);
    if (!p) return;
    const px = ST.lastFrame.perSym[p.sym]?.curBar?.close;
    const res = ST.portfolio.pushBreakeven(posId, px);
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
    const p = ST.portfolio.positions.find(x => x.id === posId);
    if (!p) return;
    const fs = ST.lastFrame.perSym[p.sym];
    if (!fs) return;
    const step = Math.max(0, ST.cursorIdx - ST.drill.startIdx);
    const res = ST.portfolio.closePosition(posId, {
      price: fs.curBar.close, t: fs.curBar.time, step, ratio, reason,
    });
    if (res.ok) {
      const prices = {};
      for (const s of ST.lastFrame.symbols) prices[s] = ST.lastFrame.perSym[s]?.curBar?.close;
      ST.portfolio.recordCurve(step, prices);
      renderFrame({ fitMode: 'none' });
      root.showToast?.(`✓ ${displaySymLabel(p.sym)} ${ratio < 1 ? `减仓 ${Math.round(ratio * 100)}%` : '全平'} ${fmtU(res.trade.pnl_u)}`, res.trade.pnl_u >= 0 ? 'ok' : 'warn', 2200);
    }
  }

  function quickAddProfit(posId) {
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
    const raw = prompt(`使用本笔浮盈加仓 ${displaySymLabel(p.sym)}（可用浮盈预算 ${b.avail.toFixed(1)}U，默认加满 50%）：`, String(Math.floor(b.avail * 0.5)));
    if (raw == null) return;
    const cap = Number(raw);
    const step = Math.max(0, ST.cursorIdx - ST.drill.startIdx);
    const res = ST.portfolio.addPosition(posId, {
      price: fs.curBar.close, t: fs.curBar.time, step, capital: cap, leverage: p.entries[0].leverage,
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
    const t = ST.drill.timeline[ST.cursorIdx];
    const step = Math.max(0, ST.cursorIdx - ST.drill.startIdx);
    const idx = ST.marks.findIndex(m => m.sym === sym && m.time === t);
    if (idx >= 0) {
      if (ST.marks[idx].kind === kind) ST.marks.splice(idx, 1);
      else ST.marks[idx].kind = kind;
    } else {
      ST.marks.push({ sym, time: t, step, kind });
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
    el.hidden = !ST.drawerOpen;
    if (!ST.drawerOpen) return;

    const headHtml = `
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
          closedList.slice().reverse().map(t => `<tr>
            <td><b>${esc(displaySymLabel(t.symbol))}</b></td>
            <td>${esc(t.side)}${t.adds ? `+${t.adds}` : ''}</td>
            <td class="tnum">${t.entry}→${t.exit_price}</td>
            <td class="tnum">${t.partial ? `${Math.round(t.ratio * 100)}%` : '100%'}</td>
            <td class="num tnum ${t.pnl_u >= 0 ? 'cd-up' : 'cd-dn'}">${fmtU(t.pnl_u)}</td>
          </tr>`).join('') + '</tbody></table>'
        : '<div class="cd-empty">本局暂无已平仓记录。</div>';

      bodyHtml = `
        <div class="cd-dr-sec">
          <div class="cd-dr-sec-t">在仓持仓 (${openList.length})</div>
          ${openHtml}
        </div>
        <div class="cd-dr-sec">
          <div class="cd-dr-sec-t">本局已平仓明细 (${closedList.length})</div>
          ${closedHtml}
        </div>`;
    } else {
      const allHist = getCryptoHistory();
      const filtered = allHist.filter(s => {
        if (ST.historyTfFilter !== 'ALL' && s.tf !== ST.historyTfFilter) return false;
        if (ST.historySymFilter !== 'ALL' && !(s.symbols || String(s.sym).split('+')).includes(ST.historySymFilter)) return false;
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

      const listHtml = filtered.length
        ? filtered.slice(0, 60).map(s => {
            const dt = new Date(s.ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
            const symsStr = (s.symbols || String(s.sym || '').split('+')).join('+');
            return `<div class="cd-hist-item">
              <div class="cd-hi-top">
                <span><b>${esc(symsStr)}</b> · <span class="cd-tag">${esc(s.tf)}</span> <span class="cd-cond ${s.cond === '爆仓' ? 'is-bad' : s.cond === '放弃' ? 'is-muted' : 'is-ok'}">${esc(s.cond)}</span></span>
                <b class="tnum ${(s.pnl || 0) >= 0 ? 'cd-up' : 'cd-dn'}">${fmtU(s.pnl || 0)}</b>
              </div>
              <div class="cd-hi-meta">${esc(s.drill || '')} · ${s.steps}/${s.maxSteps}根 · ${dt}</div>
              <div class="cd-hi-acts">
                <button type="button" class="cd-mini-btn" data-replay-sid="${s.id}">📼 载入回看</button>
              </div>
            </div>`;
          }).join('')
        : '<div class="cd-empty">暂无加密货币小周期练习记录。完成一局盲测后会自动归档于此。</div>';

      bodyHtml = `
        <div class="cd-dr-sec">
          <div class="cd-hist-filters">
            <select id="cdHistTf" class="cd-sel">
              <option value="ALL"${ST.historyTfFilter === 'ALL' ? ' selected' : ''}>全部周期</option>
              ${C().TF_LIST.map(t => `<option value="${t}"${ST.historyTfFilter === t ? ' selected' : ''}>${t}</option>`).join('')}
            </select>
            <select id="cdHistSym" class="cd-sel">
              <option value="ALL"${ST.historySymFilter === 'ALL' ? ' selected' : ''}>全部品种</option>
              ${C().SYMBOL_ORDER.map(s => `<option value="${s}"${ST.historySymFilter === s ? ' selected' : ''}>${s}</option>`).join('')}
            </select>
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
        </div>
        <div class="cd-dr-sec">
          <div class="cd-dr-sec-t">历史记录 (${filtered.length})</div>
          ${listHtml}
        </div>`;
    }

    el.innerHTML = `${headHtml}<div class="cd-dr-body">${bodyHtml}</div>`;

    document.getElementById('cdDrawerClose')?.addEventListener('click', () => { ST.drawerOpen = false; renderDrawer(); });
    el.querySelectorAll('[data-dr-tab]').forEach(b => b.addEventListener('click', () => {
      ST.drawerTab = b.dataset.drTab;
      renderDrawer();
    }));

    el.querySelectorAll('[data-save-sltp]').forEach(b => b.addEventListener('click', () => {
      const id = Number(b.dataset.saveSltp);
      const slVal = el.querySelector(`[data-edit-sl="${id}"]`)?.value;
      const tpVal = el.querySelector(`[data-edit-tp="${id}"]`)?.value;
      ST.portfolio?.updateStopTp(id, { stop: slVal === '' ? null : Number(slVal), tp: tpVal === '' ? null : Number(tpVal) });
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
  }

  // ==================== 键盘快捷键（工坊打开时拦截，绝不污染主站） ====================

  function onKeyDown(e) {
    if (!ST.open) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    // 若下单弹窗打开，由弹窗自己处理 Enter / Esc
    if (ST.orderPop) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      if (ST.drawTool) { ST.drawTool = null; ST.trendDraft = null; syncDrawButtons(); return; }
      if (ST.zoomSym) { toggleZoomSym(ST.zoomSym); return; }
      if (ST.drawerOpen) { ST.drawerOpen = false; renderDrawer(); return; }
      closeStudio();
      return;
    }

    if (e.key === 'ArrowRight' || e.key === ' ') {
      e.preventDefault();
      stepForward(e.shiftKey ? 5 : 1);
      return;
    }

    const k = e.key.toLowerCase();
    if (k === 'p') { e.preventDefault(); togglePlay(); }
    else if (k === '1' && ST.symbols[0]) { e.preventDefault(); setFocusSym(ST.symbols[0]); }
    else if (k === '2' && ST.symbols[1]) { e.preventDefault(); setFocusSym(ST.symbols[1]); }
    else if (k === '3' && ST.symbols[2]) { e.preventDefault(); setFocusSym(ST.symbols[2]); }
    else if (k === '0' && ST.zoomSym) { e.preventDefault(); toggleZoomSym(ST.zoomSym); }
    else if (k === 'f' && ST.symbols.length > 1) { e.preventDefault(); toggleZoomSym(ST.focusSym); }
    else if (k === 'b') { e.preventDefault(); openOrderPopover('多'); }
    else if (k === 's') { e.preventDefault(); openOrderPopover('空'); }
    else if (k === 'e') { e.preventDefault(); quickBeAll(); }
    else if (k === 'q') { e.preventDefault(); toggleMark('signal'); }
    else if (k === 'w') { e.preventDefault(); toggleMark('watch'); }
    else if (k === 'h') {
      e.preventDefault();
      ST.drawTool = ST.drawTool === 'hline' ? null : 'hline';
      ST.trendDraft = null;
      syncDrawButtons();
      if (ST.drawTool) root.showToast?.('― 水平线模式：点击任意图表价位放置参考线', 'info', 2000);
    }
    else if (k === 'l') {
      e.preventDefault();
      ST.drawTool = ST.drawTool === 'trend' ? null : 'trend';
      ST.trendDraft = null;
      syncDrawButtons();
      if (ST.drawTool) root.showToast?.('╱ 趋势线模式：在目标图表依次点击两点', 'info', 2000);
    }
    else if (k === 'r' && ST.mode === 'blind' && ST.drill && !ST.revealed) {
      e.preventDefault();
      if (confirm('提前揭示本局真实日期与答案？未平仓仓位将按当前收盘结算。')) revealDrill(false);
    }
    else if (k === 'n' && ST.mode === 'blind' && ST.revealed) {
      e.preventDefault();
      startNewDrill();
    }
  }

  // ==================== DOM 与 Scoped CSS 注入 ====================

  function injectStyles() {
    if (document.getElementById('cdStudioStyles')) return;
    const st = document.createElement('style');
    st.id = 'cdStudioStyles';
    st.textContent = `
      #cryptoDrillModal[hidden], #cryptoDrillModal [hidden] { display: none !important; }
      #cryptoDrillModal {
        position: fixed; inset: 0; z-index: 960;
        display: flex; flex-direction: column;
        background: var(--bg, #090c10); color: var(--ink, #e2e8f0);
        font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
        font-size: 12.5px;
      }
      html[data-theme="light"] #cryptoDrillModal {
        background: #f1f5f9; color: #0f172a;
      }
      #cryptoDrillModal .tnum { font-variant-numeric: tabular-nums; font-family: var(--font-mono, ui-monospace, monospace); }
      #cryptoDrillModal .cd-up { color: #10b981; }
      #cryptoDrillModal .cd-dn { color: #f43f5e; }
      html[data-theme="light"] #cryptoDrillModal .cd-up { color: #059669; }
      html[data-theme="light"] #cryptoDrillModal .cd-dn { color: #e11d48; }

      .cd-top {
        display: flex; flex-direction: column; gap: 5px;
        padding: 5px 10px;
        background: var(--surface, #111620);
        border-bottom: 1px solid var(--border, #1f2736);
        flex-shrink: 0;
      }
      html[data-theme="light"] .cd-top { background: #ffffff; border-color: #e2e8f0; }

      .cd-row {
        display: flex; align-items: center; gap: 5px; flex-wrap: wrap;
      }
      .cd-brand {
        display: inline-flex; align-items: center; gap: 4px;
        font-weight: 700; font-size: 13px; letter-spacing: .1px; white-space: nowrap;
      }
      .cd-seg {
        display: inline-flex; align-items: center;
        background: rgba(148,163,184,.08);
        border: 1px solid var(--border, #1f2736);
        border-radius: 6px; padding: 1px; gap: 1px;
      }
      html[data-theme="light"] .cd-seg { background: #f1f5f9; border-color: #cbd5e1; }
      .cd-seg button {
        border: 0; background: transparent; color: inherit; cursor: pointer;
        padding: 2px 7px; border-radius: 4px; font-size: 11.5px; font-weight: 500;
        display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
      }
      .cd-seg button:hover { background: rgba(148,163,184,.14); }
      .cd-seg button.is-active {
        background: #2563eb; color: #fff; font-weight: 600;
      }
      .cd-sym-dot {
        display: inline-block; width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0;
      }
      .cd-sel, .cd-inp {
        background: rgba(148,163,184,.08); color: inherit;
        border: 1px solid var(--border, #1f2736);
        border-radius: 6px; padding: 3px 6px; font-size: 11.5px; outline: none;
      }
      html[data-theme="light"] .cd-sel, html[data-theme="light"] .cd-inp {
        background: #f8fafc; border-color: #cbd5e1; color: #0f172a;
      }
      .cd-btn {
        border: 1px solid var(--border, #283246);
        background: rgba(148,163,184,.08); color: inherit;
        border-radius: 6px; padding: 3px 7px; font-size: 11.5px; font-weight: 500;
        cursor: pointer; display: inline-flex; align-items: center; gap: 3px;
        white-space: nowrap;
      }
      .cd-btn:hover:not(:disabled) { background: rgba(148,163,184,.18); }
      .cd-btn:disabled { opacity: .42; cursor: not-allowed; }
      .cd-btn.is-active { background: rgba(59,130,246,.22); border-color: #3b82f6; color: #60a5fa; }
      html[data-theme="light"] .cd-btn.is-active { background: #dbeafe; border-color: #3b82f6; color: #1d4ed8; }
      .cd-btn.is-primary { background: #2563eb; border-color: #2563eb; color: #fff; font-weight: 600; }
      .cd-btn.is-primary:hover:not(:disabled) { background: #1d4ed8; }
      .cd-btn.is-long-cta { background: #0d9f86; border-color: #0d9f86; color: #fff; font-weight: 600; }
      .cd-btn.is-short-cta { background: #e11d48; border-color: #e11d48; color: #fff; font-weight: 600; }
      .cd-btn.is-ready { background: rgba(16,185,129,.22); border-color: #10b981; color: #10b981; }
      .cd-btn kbd {
        font-size: 9.5px; opacity: .78; padding: 0 3px; border-radius: 3px;
        border: 1px solid currentColor; font-family: var(--font-mono, monospace);
      }
      .cd-spacer { flex: 1; min-width: 4px; }
      .cd-sep { width: 1px; height: 16px; background: var(--border, #1f2736); }

      .cd-prog {
        position: relative; overflow: hidden;
        padding: 2px 8px; border-radius: 6px;
        border: 1px solid var(--border, #283246);
        font-weight: 600; font-size: 11.5px; white-space: nowrap;
        background: rgba(148,163,184,.08);
      }
      .cd-prog::before {
        content: ''; position: absolute; left: 0; top: 0; bottom: 0;
        width: calc(var(--p, 0) * 100%);
        background: rgba(59,130,246,.22); pointer-events: none;
      }
      .cd-date-badge {
        font-size: 11px; opacity: .82; padding: 2px 6px; white-space: nowrap;
        border-radius: 5px; background: rgba(148,163,184,.08);
      }
      .cd-eq-box { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; font-size: 11.5px; }
      .cd-eq-sub { font-size: 11px; opacity: .72; }
      .cd-pos-drawer-btn.has-pos { border-color: #3b82f6; color: #60a5fa; }
      .cd-spark { vertical-align: middle; opacity: .95; }

      /* Reveal Banner */
      .cd-reveal-banner {
        padding: 6px 12px;
        background: linear-gradient(90deg, rgba(37,99,235,.15), rgba(16,185,129,.10));
        border-bottom: 1px solid rgba(59,130,246,.35);
        display: flex; flex-direction: column; gap: 5px; flex-shrink: 0;
      }
      .cd-rev-main, .cd-rev-sub {
        display: flex; align-items: center; gap: 10px; flex-wrap: wrap; justify-content: space-between;
      }
      .cd-rev-title { font-weight: 700; color: #60a5fa; font-size: 12.5px; }
      html[data-theme="light"] .cd-rev-title { color: #1d4ed8; }
      .cd-rev-chips { display: flex; gap: 6px; flex-wrap: wrap; }
      .cd-rev-chip {
        display: inline-flex; align-items: center; gap: 5px;
        padding: 2px 7px; border-radius: 5px;
        background: rgba(148,163,184,.12); font-size: 11.5px;
      }
      .cd-rev-acts { display: flex; gap: 5px; align-items: center; }

      /* Main Body: Stage + Right Drawer */
      .cd-body {
        position: relative; flex: 1; min-height: 0;
        display: flex; overflow: hidden;
      }
      .cd-stage {
        flex: 1; min-width: 0; min-height: 0;
        display: grid; gap: 6px; padding: 6px;
        background: var(--bg, #090c10);
      }
      html[data-theme="light"] .cd-stage { background: #e2e8f0; }

      .cd-grid-1, .cd-grid-zoom { grid-template-columns: 1fr; grid-template-rows: 1fr; }
      .cd-grid-2-col { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr; }
      .cd-grid-2-row { grid-template-columns: 1fr; grid-template-rows: 1fr 1fr; }
      .cd-grid-3-col { grid-template-columns: repeat(3, minmax(0, 1fr)); grid-template-rows: 1fr; }
      .cd-grid-3-focus { grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr); grid-template-rows: 1fr 1fr; }
      .cd-grid-3-focus .cd-pane.is-main-slot { grid-column: 1; grid-row: 1 / span 2; }

      @media (max-width: 960px) {
        .cd-grid-2-col, .cd-grid-3-col, .cd-grid-3-focus {
          grid-template-columns: 1fr;
          grid-template-rows: auto;
          overflow-y: auto;
        }
        .cd-grid-3-focus .cd-pane.is-main-slot { grid-column: auto; grid-row: auto; }
        .cd-pane { min-height: 300px; }
      }

      .cd-pane {
        display: flex; flex-direction: column; min-width: 0; min-height: 0;
        background: var(--surface, #111620);
        border: 1.5px solid var(--border, #1f2736);
        border-radius: 8px; overflow: hidden;
        transition: border-color .15s;
      }
      html[data-theme="light"] .cd-pane { background: #fff; border-color: #cbd5e1; }
      .cd-pane.is-focus { border-color: #3b82f6; box-shadow: 0 0 0 1px rgba(59,130,246,.35); }

      .cd-pane-head {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
        padding: 3px 8px; height: 30px; min-height: 30px; flex-shrink: 0;
        background: rgba(148,163,184,.05);
        border-bottom: 1px solid var(--border, #1f2736);
        cursor: pointer; user-select: none; overflow: hidden;
      }
      html[data-theme="light"] .cd-pane-head { background: #f8fafc; border-color: #e2e8f0; }
      .cd-ph-left, .cd-ph-right {
        display: flex; align-items: center; gap: 5px; flex-wrap: nowrap; min-width: 0; white-space: nowrap;
      }
      .cd-ph-left { overflow: hidden; }
      .cd-ph-right { flex-shrink: 0; }
      .cd-idx-kbd {
        font-size: 10px; font-weight: 700; width: 15px; height: 15px; flex-shrink: 0;
        border-radius: 4px; display: inline-flex; align-items: center; justify-content: center;
        background: rgba(148,163,184,.16); opacity: .85;
      }
      .cd-pane.is-focus .cd-idx-kbd { background: #2563eb; color: #fff; opacity: 1; }
      .cd-sym-name { font-size: 12.5px; }
      .cd-ph-px { font-size: 12px; font-weight: 600; }
      .cd-ph-chg { font-size: 11px; font-weight: 600; }
      .cd-ph-rs {
        font-size: 10.5px; padding: 1px 5px; border-radius: 4px;
        background: rgba(148,163,184,.14);
      }
      .cd-ph-rs.is-strong { background: rgba(16,185,129,.18); color: #10b981; font-weight: 600; }
      .cd-ph-rs.is-weak { background: rgba(244,63,94,.18); color: #f43f5e; font-weight: 600; }

      .cd-ph-1d {
        font-size: 10.5px; padding: 1px 5px; border-radius: 4px;
        background: rgba(148,163,184,.12); opacity: .9;
        overflow: hidden; text-overflow: ellipsis;
      }
      .cd-ph-1d.is-bull { background: rgba(16,185,129,.14); color: #10b981; }
      .cd-ph-1d.is-bear { background: rgba(244,63,94,.14); color: #f43f5e; }

      .cd-pos-chip {
        display: inline-flex; align-items: center; gap: 4px;
        padding: 1px 6px; border-radius: 5px; font-size: 11px;
        border: 1px solid var(--border, #283246);
      }
      .cd-pos-chip.is-up { background: rgba(16,185,129,.14); border-color: rgba(16,185,129,.4); color: #10b981; }
      .cd-pos-chip.is-dn { background: rgba(244,63,94,.14); border-color: rgba(244,63,94,.4); color: #f43f5e; }
      .cd-chip-act {
        border: 0; background: rgba(148,163,184,.2); color: inherit; cursor: pointer;
        border-radius: 3px; padding: 0 4px; font-size: 10.5px; line-height: 16px;
      }
      .cd-chip-act.is-ready { background: #10b981; color: #fff; }
      .cd-chip-act.is-close { background: rgba(244,63,94,.28); color: #fff; }

      .cd-mini-btn {
        border: 1px solid var(--border, #283246); background: rgba(148,163,184,.08);
        color: inherit; border-radius: 5px; padding: 2px 7px; font-size: 11px; cursor: pointer;
      }
      .cd-mini-btn:hover:not(:disabled) { background: rgba(148,163,184,.2); }
      .cd-mini-btn:disabled { opacity: .4; cursor: not-allowed; }
      .cd-mini-btn.is-ready { border-color: #10b981; color: #10b981; }
      .cd-mini-btn.is-danger { border-color: rgba(244,63,94,.45); color: #f43f5e; }

      .cd-chart-wrap { position: relative; flex: 1; min-height: 0; }
      .cd-chart-host { position: absolute; inset: 0; }
      .cd-chart-hud {
        position: absolute; top: 4px; left: 8px; z-index: 5; pointer-events: none;
        display: flex; gap: 7px; flex-wrap: wrap; font-size: 11px;
        background: rgba(11,14,20,.72); padding: 2px 6px; border-radius: 4px;
      }
      html[data-theme="light"] .cd-chart-hud { background: rgba(248,250,252,.86); }
      .cd-hud-t { opacity: .75; }

      /* Right Drawer */
      .cd-drawer {
        width: 340px; max-width: 90vw; flex-shrink: 0;
        background: var(--surface, #111620);
        border-left: 1px solid var(--border, #1f2736);
        display: flex; flex-direction: column; overflow: hidden;
      }
      html[data-theme="light"] .cd-drawer { background: #fff; border-color: #e2e8f0; }
      .cd-dr-head {
        display: flex; align-items: center; justify-content: space-between;
        padding: 8px 10px; border-bottom: 1px solid var(--border, #1f2736);
      }
      .cd-dr-tabs { display: flex; gap: 4px; }
      .cd-tab {
        border: 0; background: transparent; color: inherit; cursor: pointer;
        padding: 4px 10px; border-radius: 6px; font-size: 12px; opacity: .7;
      }
      .cd-tab.is-active { background: rgba(59,130,246,.18); color: #60a5fa; opacity: 1; font-weight: 600; }
      .cd-dr-body { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 12px; }
      .cd-dr-sec-t { font-weight: 600; font-size: 12px; opacity: .85; margin-bottom: 6px; }
      .cd-empty { opacity: .65; font-size: 12px; padding: 10px 4px; }

      .cd-pos-card {
        border: 1px solid var(--border, #283246); border-radius: 7px;
        padding: 8px; margin-bottom: 8px; background: rgba(148,163,184,.04);
        display: flex; flex-direction: column; gap: 6px;
      }
      .cd-pc-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
      .cd-pc-meta { font-size: 11.5px; opacity: .8; }
      .cd-pc-sl { display: flex; align-items: center; gap: 6px; font-size: 11px; }
      .cd-mini-inp {
        width: 82px; padding: 2px 5px; font-size: 11px; border-radius: 4px;
        border: 1px solid var(--border, #283246); background: rgba(148,163,184,.08); color: inherit;
      }
      .cd-pc-acts { display: flex; gap: 4px; flex-wrap: wrap; }

      .cd-tbl { width: 100%; border-collapse: collapse; font-size: 11.5px; }
      .cd-tbl th, .cd-tbl td { padding: 4px 4px; border-bottom: 1px solid rgba(148,163,184,.12); text-align: left; }
      .cd-tbl .num { text-align: right; }

      .cd-hist-filters { display: flex; gap: 6px; margin-bottom: 8px; }
      .cd-stat-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 8px; }
      .cd-stat-box {
        padding: 6px 8px; border-radius: 6px; background: rgba(148,163,184,.08);
        display: flex; flex-direction: column; gap: 2px;
      }
      .cd-stat-box span { font-size: 10.5px; opacity: .7; }
      .cd-stat-box b { font-size: 13px; }
      .cd-sym-stats { display: flex; gap: 6px; flex-wrap: wrap; }
      .cd-ss-pill {
        font-size: 11px; padding: 2px 6px; border-radius: 4px; background: rgba(148,163,184,.1);
        display: inline-flex; align-items: center; gap: 4px;
      }
      .cd-hist-item {
        border: 1px solid var(--border, #283246); border-radius: 7px; padding: 7px 8px;
        margin-bottom: 7px; display: flex; flex-direction: column; gap: 4px;
      }
      .cd-hi-top { display: flex; justify-content: space-between; align-items: center; }
      .cd-hi-meta { font-size: 11px; opacity: .72; }
      .cd-tag { font-size: 10.5px; padding: 1px 5px; border-radius: 4px; background: rgba(59,130,246,.18); color: #60a5fa; }
      .cd-cond { font-size: 10.5px; padding: 1px 5px; border-radius: 4px; }
      .cd-cond.is-ok { background: rgba(16,185,129,.16); color: #10b981; }
      .cd-cond.is-bad { background: rgba(244,63,94,.16); color: #f43f5e; }
      .cd-cond.is-muted { background: rgba(148,163,184,.18); opacity: .8; }

      /* Quick Order Popover */
      .cd-ord-pop {
        position: absolute; inset: 0; z-index: 30;
        background: rgba(5,8,14,.55); backdrop-filter: blur(2px);
        display: flex; align-items: center; justify-content: center; padding: 16px;
      }
      .cd-ord-card {
        width: 520px; max-width: 96vw;
        background: var(--surface, #131926); color: inherit;
        border: 1px solid var(--border, #2b364d); border-radius: 10px;
        padding: 14px; box-shadow: 0 18px 48px rgba(0,0,0,.45);
        display: flex; flex-direction: column; gap: 12px;
      }
      html[data-theme="light"] .cd-ord-card { background: #fff; border-color: #cbd5e1; }
      .cd-ord-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
      .cd-ord-title { display: flex; align-items: center; gap: 8px; }
      .cd-ord-px { font-weight: 700; font-size: 14px; }
      .cd-side-badge { padding: 2px 7px; border-radius: 5px; font-size: 11px; font-weight: 700; }
      .cd-side-badge.is-long { background: rgba(16,185,129,.2); color: #10b981; }
      .cd-side-badge.is-short { background: rgba(244,63,94,.2); color: #f43f5e; }
      .cd-ord-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      .cd-field { display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; }
      .cd-field > span { opacity: .8; }
      .cd-pills { display: flex; gap: 4px; flex-wrap: wrap; }
      .cd-pill {
        border: 1px solid var(--border, #283246); background: rgba(148,163,184,.08);
        color: inherit; border-radius: 4px; padding: 2px 6px; font-size: 10.5px; cursor: pointer;
      }
      .cd-pill:hover, .cd-pill.is-on { background: #2563eb; border-color: #2563eb; color: #fff; }
      .cd-pill.is-risk { border-color: rgba(245,158,11,.45); color: #f59e0b; }
      .cd-ord-lbl { font-size: 11.5px; opacity: .8; margin-bottom: 5px; }
      .cd-tag-list { display: flex; gap: 5px; flex-wrap: wrap; }
      .cd-tag-pill {
        border: 1px solid var(--border, #283246); background: rgba(148,163,184,.08);
        color: inherit; border-radius: 12px; padding: 2px 9px; font-size: 11px; cursor: pointer;
      }
      .cd-tag-pill.is-on { background: rgba(59,130,246,.22); border-color: #3b82f6; color: #60a5fa; font-weight: 600; }
      .cd-ord-foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; padding-top: 6px; border-top: 1px solid var(--border, #1f2736); }
      .cd-ord-risk { font-size: 11.5px; opacity: .85; }
      .cd-ord-btns { display: flex; gap: 6px; }

      /* Loading / Error Overlay */
      .cd-overlay {
        position: absolute; inset: 0; z-index: 25;
        background: rgba(9,12,16,.72); backdrop-filter: blur(2px);
        display: flex; align-items: center; justify-content: center;
      }
      html[data-theme="light"] .cd-overlay { background: rgba(241,245,249,.78); }
      .cd-ov-card {
        padding: 18px 24px; border-radius: 10px;
        background: var(--surface, #131926); border: 1px solid var(--border, #283246);
        display: flex; flex-direction: column; align-items: center; gap: 10px; max-width: 420px; text-align: center;
      }
      .cd-ov-card.is-err { border-color: rgba(244,63,94,.5); }
      .cd-spinner {
        width: 24px; height: 24px; border-radius: 50%;
        border: 2.5px solid rgba(59,130,246,.25); border-top-color: #3b82f6;
        animation: cdSpin .75s linear infinite;
      }
      @keyframes cdSpin { to { transform: rotate(360deg); } }
    `;
    document.head.appendChild(st);
  }

  function buildDom() {
    if (document.getElementById('cryptoDrillModal')) return;
    injectStyles();
    const el = document.createElement('div');
    el.id = 'cryptoDrillModal';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', '加密货币专属复盘与多币联动练习工坊');

    el.innerHTML = `
      <header class="cd-top">
        <div class="cd-row">
          <span class="cd-brand">🪙 加密复盘</span>

          <div class="cd-seg" title="切换盲测随机练习或自由指定日期复盘">
            <button type="button" data-cd-mode="blind">盲测</button>
            <button type="button" data-cd-mode="free">自由</button>
          </div>

          <div class="cd-seg" title="选择练习周期">
            ${C().TF_LIST.map(tf => `<button type="button" data-cd-tf="${tf}">${tf}</button>`).join('')}
          </div>

          <div class="cd-seg" title="自由勾选 1~3 个品种同屏同步回放">
            ${C().SYMBOL_ORDER.map(s => `<button type="button" data-cd-sym="${s}"><i class="cd-sym-dot" style="background:${C().SYMBOLS[s].color}"></i>${s}</button>`).join('')}
          </div>

          <span id="cdBlindOpts" style="display:inline-flex;align-items:center;gap:5px;flex-wrap:nowrap">
            <select id="cdEraSel" class="cd-sel" title="行情年代范围">
              ${C().ERAS.map(e => `<option value="${e.id}">${esc(e.label)}</option>`).join('')}
            </select>
            <select id="cdTopicSel" class="cd-sel" title="专项题型">
              ${C().TOPICS.map(t => `<option value="${t.id}" title="${esc(t.desc)}">${esc(t.label)}</option>`).join('')}
            </select>
            <select id="cdFwdSel" class="cd-sel" title="每局向后推进步数">
              <option value="100">100根</option>
              <option value="200">200根</option>
              <option value="300">300根</option>
            </select>
            <button type="button" class="cd-btn is-primary" id="cdNewDrillBtn">🎲 出题</button>
          </span>

          <span id="cdFreeOpts" style="display:inline-flex;align-items:center;gap:5px;flex-wrap:nowrap" hidden>
            <input type="datetime-local" id="cdFreeDate" class="cd-inp" title="指定开始时间（本地时间）">
            <button type="button" class="cd-btn is-primary" id="cdFreeGoBtn">📍 开播</button>
          </span>

          <div class="cd-spacer"></div>

          <button type="button" class="cd-btn" id="cdLayoutBtn" title="切换多币屏幕排布"></button>
          <button type="button" class="cd-btn" id="cdMaBtn" title="MA20/60/120 均线开关">MA</button>
          <button type="button" class="cd-btn" id="cdVolBtn" title="内嵌成交量开关">量</button>
          <button type="button" class="cd-btn" id="cdMacdBtn" title="MACD 副图开关">MACD</button>
          <button type="button" class="cd-btn" id="cd1dBtn" title="严格因果 1D 大周期背景条开关">1D</button>
          <button type="button" class="cd-btn" id="cdSyncZoomBtn" title="多图同步缩放/平移开关">同步</button>
          <button type="button" class="cd-btn" id="cdAnonBtn" title="盲测时将 BTC/ETH/SOL 匿名为品种 A/B/C">匿名</button>
          <button type="button" class="cd-btn" id="cdHistBtn" title="查看加密小周期历史战绩与回看">📊 战绩</button>
          <button type="button" class="cd-btn" id="cdCloseBtn" title="关闭工坊 (Esc)">✕</button>
        </div>

        <div class="cd-row">
          <span class="cd-prog tnum" id="cdProg">T+0 / 200</span>
          <span class="cd-date-badge tnum" id="cdDateBadge">准备就绪</span>
          <span class="cd-date-badge tnum" id="cdTimer">00:00</span>

          <button type="button" class="cd-btn is-primary" id="cdNextBtn" title="同步推进下一根 K 线 (快捷键 → 或 Space)">▶ 下一根 <kbd>→</kbd></button>
          <button type="button" class="cd-btn" id="cdNext5Btn" title="同步快进 5 根，遇止损/止盈立即停止 (Shift+→)">⏩+5</button>
          <button type="button" class="cd-btn" id="cdPlayBtn" title="自动连续播放 (快捷键 P)">▶ 自动</button>
          <button type="button" class="cd-btn tnum" id="cdSpeedBtn" title="切换自动播放倍速">1x</button>
          <button type="button" class="cd-btn" id="cdExtendBtn" title="自由复盘模式下向后续载 200 根" hidden>+200根</button>

          <span class="cd-sep"></span>

          <button type="button" class="cd-btn is-long-cta" id="cdLongBtn" title="对当前聚焦品种市价做多 (B)">做多 <kbd>B</kbd></button>
          <button type="button" class="cd-btn is-short-cta" id="cdShortBtn" title="对当前聚焦品种市价做空 (S)">做空 <kbd>S</kbd></button>
          <button type="button" class="cd-btn" id="cdBeBtn" title="一键将浮盈持仓止损推至保本均价 (E)" hidden>🛡 保本 <kbd>E</kbd></button>
          <button type="button" class="cd-btn" id="cdSigBtn" title="标记当前焦点品种信号 K (Q)">⚡信号</button>
          <button type="button" class="cd-btn" id="cdWatBtn" title="标记当前焦点品种观察 (W)">👁观察</button>
          <button type="button" class="cd-btn" id="cdHlineBtn" title="点击图表价位画水平支撑阻力线 (H)">―水平</button>
          <button type="button" class="cd-btn" id="cdTrendBtn" title="点击两点画趋势参考线 (L)">╱趋势</button>
          <button type="button" class="cd-btn" id="cdClearDrawBtn" title="清除本局全部参考线与趋势线" hidden>清线</button>

          <div class="cd-spacer"></div>

          <span id="cdMultiSpark" title="自 T0 起多币归一化涨跌幅对比"></span>
          <div class="cd-eq-box" id="cdEqBox"></div>

          <button type="button" class="cd-btn" id="cdRevealBtn" title="揭示真实日期并结算本局 (R)" hidden>👁 揭示</button>
          <button type="button" class="cd-btn" id="cdQuitBtn" title="放弃本局" hidden>放弃</button>
          <button type="button" class="cd-btn is-primary" id="cdAgainBtn" title="开启下一道盲测题 (N)" hidden>🔄 下一题</button>
        </div>
      </header>

      <div class="cd-reveal-banner" id="cdRevealBanner" hidden></div>

      <div class="cd-body">
        <div class="cd-stage" id="cdStage"></div>
        <aside class="cd-drawer" id="cdDrawer" hidden></aside>
        <div class="cd-ord-pop" id="cdOrderPop" hidden></div>
        <div class="cd-overlay" id="cdOverlay" hidden></div>
      </div>
    `;
    document.body.appendChild(el);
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

    el.querySelectorAll('[data-cd-tf]').forEach(btn => btn.addEventListener('click', () => {
      const tf = btn.dataset.cdTf;
      if (ST.tf === tf) return;
      ST.tf = tf;
      savePrefs();
      renderHeader();
      startNewDrill({ tf });
    }));

    // 1~3 个品种多选切换（至少保留 1 个）
    el.querySelectorAll('[data-cd-sym]').forEach(btn => btn.addEventListener('click', () => {
      const sym = btn.dataset.cdSym;
      const has = ST.symbols.includes(sym);
      if (has && ST.symbols.length <= 1) {
        root.showToast?.('至少需要保留 1 个交易品种', 'info', 1600);
        return;
      }
      const next = has ? ST.symbols.filter(x => x !== sym) : C().normalizeSelectedSymbols([...ST.symbols, sym]);
      ST.symbols = next;
      if (!next.includes(ST.focusSym)) ST.focusSym = next[0];
      if (ST.zoomSym && !next.includes(ST.zoomSym)) ST.zoomSym = null;
      savePrefs();
      renderHeader();
      // 若当前局已载入，保持原起点日期重新载入对应品种组合（无缝增减屏幕品种！）
      if (ST.drill && ST.mode === 'free') {
        startNewDrill({ symbols: next, targetStartSec: ST.drill.timeline[ST.drill.startIdx] });
      } else {
        startNewDrill({ symbols: next });
      }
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
    document.getElementById('cdNewDrillBtn')?.addEventListener('click', () => startNewDrill());

    document.getElementById('cdFreeDate')?.addEventListener('change', e => {
      ST.freeDateStr = e.target.value;
    });
    document.getElementById('cdFreeGoBtn')?.addEventListener('click', () => {
      ST.freeDateStr = document.getElementById('cdFreeDate')?.value || ST.freeDateStr;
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
    document.getElementById('cdAnonBtn')?.addEventListener('click', () => {
      ST.anonSyms = !ST.anonSyms; savePrefs(); renderHeader(); renderFrame({ fitMode: 'none' });
    });
    document.getElementById('cdHistBtn')?.addEventListener('click', () => {
      if (ST.drawerOpen && ST.drawerTab === 'history') ST.drawerOpen = false;
      else { ST.drawerTab = 'history'; ST.drawerOpen = true; }
      renderDrawer();
    });
    document.getElementById('cdCloseBtn')?.addEventListener('click', closeStudio);

    document.getElementById('cdNextBtn')?.addEventListener('click', () => stepForward(1));
    document.getElementById('cdNext5Btn')?.addEventListener('click', () => stepForward(5));
    document.getElementById('cdPlayBtn')?.addEventListener('click', togglePlay);
    document.getElementById('cdSpeedBtn')?.addEventListener('click', cycleSpeed);
    document.getElementById('cdExtendBtn')?.addEventListener('click', extendFreeReplay);

    document.getElementById('cdLongBtn')?.addEventListener('click', () => openOrderPopover('多'));
    document.getElementById('cdShortBtn')?.addEventListener('click', () => openOrderPopover('空'));
    document.getElementById('cdBeBtn')?.addEventListener('click', quickBeAll);
    document.getElementById('cdSigBtn')?.addEventListener('click', () => toggleMark('signal'));
    document.getElementById('cdWatBtn')?.addEventListener('click', () => toggleMark('watch'));
    document.getElementById('cdHlineBtn')?.addEventListener('click', () => {
      ST.drawTool = ST.drawTool === 'hline' ? null : 'hline';
      ST.trendDraft = null;
      syncDrawButtons();
      if (ST.drawTool) root.showToast?.('― 点击图表价位添加水平支撑阻力线', 'info', 1800);
    });
    document.getElementById('cdTrendBtn')?.addEventListener('click', () => {
      ST.drawTool = ST.drawTool === 'trend' ? null : 'trend';
      ST.trendDraft = null;
      syncDrawButtons();
      if (ST.drawTool) root.showToast?.('╱ 在图表依次点击两点绘制趋势线', 'info', 1800);
    });
    document.getElementById('cdClearDrawBtn')?.addEventListener('click', () => {
      ST.drawings = [];
      ST.trendDraft = null;
      renderPriceLinesAndDrawings();
      renderTransport();
      root.showToast?.('已清空本局参考线与趋势线', 'info', 1500);
    });

    document.getElementById('cdRevealBtn')?.addEventListener('click', () => {
      if (!ST.drill || ST.revealed) return;
      if (confirm('提前揭示答案？未平仓仓位将按当前收盘结算。')) revealDrill(false);
    });
    document.getElementById('cdQuitBtn')?.addEventListener('click', quitDrill);
    document.getElementById('cdAgainBtn')?.addEventListener('click', () => startNewDrill());
  }

  // ==================== 打开 / 关闭 / 初始化 ====================

  function openStudio(opts = {}) {
    if (!ST.booted) setupCryptoDrill();
    const modal = document.getElementById('cryptoDrillModal');
    if (!modal) return;
    ST.open = true;
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    renderHeader();
    if (!ST.drill || opts.fresh) {
      startNewDrill(opts);
    } else {
      applyThemeToCharts();
    }
  }

  function closeStudio() {
    if (!ST.open) return;
    stopPlay();
    if (ST.abortCtrl) { try { ST.abortCtrl.abort(); } catch {} ST.abortCtrl = null; }
    ST.open = false;
    const modal = document.getElementById('cryptoDrillModal');
    if (modal) modal.hidden = true;
    document.body.style.overflow = '';
  }

  function setupCryptoDrill() {
    if (ST.booted) return;
    ST.booted = true;
    ST.symbols = C().normalizeSelectedSymbols(P.symbols || ['BTC', 'ETH', 'SOL']);
    ST.focusSym = ST.symbols[0];
    buildDom();
    document.addEventListener('keydown', onKeyDown, true);

    // 监听主站深/浅主题切换
    const mo = new MutationObserver(() => applyThemeToCharts());
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  root.setupCryptoDrill = setupCryptoDrill;
  root.openCryptoDrill = openStudio;
  root.closeCryptoDrill = closeStudio;
  root.CryptoDrillUI = { setup: setupCryptoDrill, open: openStudio, close: closeStudio, state: ST };
})(typeof window !== 'undefined' ? window : globalThis);
