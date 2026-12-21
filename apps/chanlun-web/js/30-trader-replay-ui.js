// js/30-trader-replay-ui.js — 交易员实盘三周期逐根回放工坊 (4H / 1H / 15m 同屏联动 + 盲看推理 + 逻辑标注 + 病理分析)
// 懒加载于 feat-trader.bundle.js，首屏 0 KB。完整适配深/浅双主题与桌面/窄屏布局。
(function (root) {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const C = () => root.TraderReplayCore;
  const DB_NAME = 'chan_trader_replay_db_v1';
  const DB_VER = 1;
  const ANN_LS_KEY = 'chan.trader_replay.annotations.v1';
  const PREF_LS_KEY = 'chan.trader_replay.prefs.v1';
  const CUSTOM_TAGS_KEY = 'chan.trader_replay.custom_tags.v1';
  const BUILTIN_DATA_URL = 'data-traders/traders-2026-12-21.json?v=20261220t4';
  const MAX_KLINE_CACHE = 120;
  const LIST_PAGE_SIZE = 120;

  const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const isLight = () => document.documentElement.dataset.theme === 'light';
  const isNarrow = () => window.innerWidth < 900;

  function chartPalette() {
    const th = (typeof THEMES !== 'undefined' && THEMES[isLight() ? 'light' : 'dark']) || null;
    if (isLight()) {
      return {
        bg: th?.plane || '#f8fafc', surface: th?.surface || '#ffffff', ink: th?.ink2 || '#334155',
        grid: th?.grid || '#edf1f7', border: th?.border || '#e2e8f0',
        up: th?.up || '#089981', down: th?.down || '#e11d48',
        upVol: 'rgba(8,153,129,.28)', downVol: 'rgba(225,29,72,.28)',
        macdUp: 'rgba(8,153,129,.72)', macdDn: 'rgba(225,29,72,.72)',
        macdDiff: '#334155', macdDea: '#d97706',
        maColors: ['#d97706', '#2563eb', '#7c3aed', '#0891b2', '#db2777', '#65a30d'],
        open: '#2563eb', close: '#7c3aed', initStop: '#e11d48', finalStop: '#f59e0b', refLine: '#0ea5e9',
      };
    }
    return {
      bg: th?.plane || '#0b0e14', surface: th?.surface || '#111620', ink: th?.ink2 || '#a9b4c7',
      grid: th?.grid || '#141923', border: th?.border || '#1f2736',
      up: th?.up || '#0d9f86', down: th?.down || '#ef4452',
      upVol: 'rgba(13,159,134,.30)', downVol: 'rgba(239,68,82,.30)',
      macdUp: 'rgba(13,159,134,.72)', macdDn: 'rgba(239,68,82,.72)',
      macdDiff: '#cbd5e1', macdDea: '#f59e0b',
      maColors: ['#f59e0b', '#3b82f6', '#a855f7', '#06b6d4', '#ec4899', '#84cc16'],
      open: '#60a5fa', close: '#c084fc', initStop: '#f87171', finalStop: '#fbbf24', refLine: '#38bdf8',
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
    const digits = abs >= 1000 ? 0 : abs >= 10 ? 1 : 2;
    const prefix = signed && n > 0 ? '+' : '';
    return prefix + n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits === 0 ? 0 : 1 }) + 'U';
  }
  function fmtPct(v, signed = true, d = 2) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return `${signed && n > 0 ? '+' : ''}${n.toFixed(d)}%`;
  }
  function fmtHold(min) {
    const m = Number(min);
    if (!Number.isFinite(m)) return '—';
    if (m < 0) return `⚠ ${m.toFixed(0)}分`;
    if (m < 60) return `${m.toFixed(0)}分`;
    const h = m / 60;
    if (h < 24) return `${h.toFixed(1)}时`;
    return `${(h / 24).toFixed(1)}天`;
  }

  // ==================== IndexedDB & Preferences ====================
  let _db = null;
  function openDb() {
    if (_db) return Promise.resolve(_db);
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    return new Promise(resolve => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VER);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('klines')) db.createObjectStore('klines', { keyPath: 'key' });
          if (!db.objectStoreNames.contains('datasets')) db.createObjectStore('datasets', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('annotations')) db.createObjectStore('annotations', { keyPath: 'id' });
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

  async function idbAll(store) {
    const db = await openDb();
    if (!db) return [];
    return new Promise(resolve => {
      try {
        const tx = db.transaction(store, 'readonly');
        const req = tx.objectStore(store).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      } catch { resolve([]); }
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

  async function idbDelete(store, key) {
    const db = await openDb();
    if (!db) return;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch { resolve(); }
    });
  }

  async function cacheKlineGet(key) {
    const row = await idbGet('klines', key);
    if (!row || !row.bundle) return null;
    // Touch LRU timestamp asynchronously
    idbPut('klines', { ...row, touchedAt: Date.now() }).catch(() => {});
    return row.bundle;
  }

  async function cacheKlinePut(key, bundle) {
    await idbPut('klines', { key, bundle, touchedAt: Date.now() });
    try {
      const all = await idbAll('klines');
      if (all.length > MAX_KLINE_CACHE) {
        all.sort((a, b) => (a.touchedAt || 0) - (b.touchedAt || 0));
        for (let i = 0; i < all.length - MAX_KLINE_CACHE; i++) {
          await idbDelete('klines', all[i].key);
        }
      }
    } catch {}
  }

  function loadPrefs() {
    try { return JSON.parse(localStorage.getItem(PREF_LS_KEY) || '{}') || {}; } catch { return {}; }
  }
  function savePrefs() {
    try {
      localStorage.setItem(PREF_LS_KEY, JSON.stringify({
        blindMode: ST.blindMode,
        layout: ST.layout,
        maOn: ST.maOn,
        volOn: ST.volOn,
        macdOn: ST.macdOn,
        maStr: ST.maStr,
        stepTf: ST.stepTf,
        playSpeed: ST.playSpeed,
      }));
    } catch {}
  }

  function loadCustomTags() {
    try {
      const x = JSON.parse(localStorage.getItem(CUSTOM_TAGS_KEY) || '[]');
      return Array.isArray(x) ? x : [];
    } catch { return []; }
  }
  function saveCustomTags() {
    try { localStorage.setItem(CUSTOM_TAGS_KEY, JSON.stringify(ST.customEntryTags)); } catch {}
  }

  // ==================== State ====================
  const prefs = loadPrefs();
  const ST = {
    open: false,
    booted: false,
    loadingData: false,
    view: 'replay', // 'replay' | 'profile'
    datasets: [],
    trades: [],
    tradeMap: new Map(),
    annotations: new Map(),
    customEntryTags: loadCustomTags(),
    activeDs: 'aoying_2026',
    filters: { query: '', side: '', outcome: '', dur: '', cat: '', ann: '', legs: '', sort: 'seq_asc' },
    listLimit: LIST_PAGE_SIZE,
    filteredCache: [],
    expandedLegKeys: new Set(),
    expandedSubFull: new Set(),

    selectedId: null,
    bundle: null,
    pathology: null,
    loadingKline: false,
    loadMsg: '',
    loadError: '',
    abortCtrl: null,
    precision: 2,

    blindMode: prefs.blindMode !== undefined ? !!prefs.blindMode : true,
    blindRevealed: false,
    cursorEndSec: 0,
    minCursorSec: 0,
    maxCursorSec: 0,
    stepTf: prefs.stepTf || '15m',
    playing: false,
    playSpeed: Number(prefs.playSpeed) || 1,
    playTimer: 0,

    layout: prefs.layout === 'cols3' ? 'cols3' : 'grid21',
    focusTf: null,
    mobileTf: '15m',
    maOn: prefs.maOn !== undefined ? !!prefs.maOn : true,
    volOn: prefs.volOn !== undefined ? !!prefs.volOn : true,
    macdOn: prefs.macdOn !== undefined ? !!prefs.macdOn : false,
    maStr: prefs.maStr || '20,60,120',
    maPeriods: [20, 60, 120],
    refLineMode: false,
    userRefLines: new Map(), // tradeId -> [{ price }]

    leftCollapsed: false,
    rightCollapsed: false,
    rightTab: 'logic', // 'logic' | 'detail'
    charts: {}, // { '4H': inst, '1H': inst, '15m': inst }
    syncingCross: false,
    rootEl: null,
    noteSaveTimer: 0,
  };

  function parseMaPeriods(str) {
    const arr = String(str || '20,60,120')
      .split(/[,，\s]+/)
      .map(x => Math.floor(Number(x)))
      .filter(n => Number.isFinite(n) && n >= 2 && n <= 300);
    return [...new Set(arr)].slice(0, 6);
  }
  ST.maPeriods = parseMaPeriods(ST.maStr);
  if (!ST.maPeriods.length) ST.maPeriods = [20, 60, 120];

  // ==================== Scoped Styles ====================
  function ensureStyles() {
    if (document.getElementById('traderReplayStyles')) return;
    const st = document.createElement('style');
    st.id = 'traderReplayStyles';
    st.textContent = `
      #traderReplayRoot{--trp-sat:env(safe-area-inset-top,0px);--trp-sab:env(safe-area-inset-bottom,0px);--trp-sal:env(safe-area-inset-left,0px);--trp-sar:env(safe-area-inset-right,0px);position:fixed;inset:0;height:100dvh;z-index:1090;background:#0b0e14;color:#e2e8f0;display:flex;flex-direction:column;font-variant-numeric:tabular-nums;overflow:hidden;overscroll-behavior:contain;font-family:var(--font-sans,system-ui,-apple-system,sans-serif)}
      #traderReplayRoot[hidden],#traderReplayRoot [hidden]{display:none !important}
      #traderReplayRoot *{box-sizing:border-box}
      .trp-top{display:flex;align-items:center;gap:8px;padding:calc(7px + var(--trp-sat)) calc(12px + var(--trp-sar)) 7px calc(12px + var(--trp-sal));border-bottom:1px solid #1f2736;background:#10151f;flex:0 0 auto;flex-wrap:wrap}
      .trp-brand{display:flex;align-items:center;gap:7px;font-weight:700;font-size:13.5px;white-space:nowrap}
      .trp-logo{width:22px;height:22px;border-radius:6px;background:linear-gradient(135deg,#2563eb,#0891b2);color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:800}
      .trp-ds-tabs{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
      .trp-ds-tab{display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:7px;border:1px solid #243044;background:#141b28;color:#a9b4c7;font-size:12px;cursor:pointer;font-weight:600;transition:all .14s}
      .trp-ds-tab:hover{border-color:#3b82f6;color:#e2e8f0}
      .trp-ds-tab.active{background:#2563eb;border-color:#2563eb;color:#fff}
      .trp-ds-tab .cnt{font-size:10.5px;opacity:.85;padding:0 4px;border-radius:99px;background:rgba(255,255,255,.14)}
      .trp-spacer{flex:1 1 auto}
      .trp-btn{display:inline-flex;align-items:center;gap:4px;padding:4px 9px;border-radius:6px;border:1px solid #263248;background:#151d2b;color:#cbd5e1;font-size:12px;cursor:pointer;white-space:nowrap;line-height:1.35;font-family:inherit}
      .trp-btn:hover:not(:disabled){border-color:#4b6388;color:#fff;background:#1b2538}
      .trp-btn:disabled{opacity:.42;cursor:not-allowed}
      .trp-btn.primary{background:#2563eb;border-color:#2563eb;color:#fff;font-weight:600}
      .trp-btn.primary:hover:not(:disabled){filter:brightness(1.08)}
      .trp-btn.active{background:rgba(59,130,246,.2);border-color:#3b82f6;color:#93c5fd;font-weight:600}
      .trp-btn.warn{background:rgba(245,158,11,.18);border-color:#f59e0b;color:#fbbf24;font-weight:600}
      .trp-btn.up{background:rgba(13,159,134,.18);border-color:#0d9f86;color:#34d399;font-weight:600}
      .trp-btn.xs{padding:2px 6px;font-size:11px;border-radius:5px}

      .trp-body{flex:1 1 0;min-height:0;display:flex;overflow:hidden}
      .trp-left{width:264px;flex:0 0 264px;border-right:1px solid #1f2736;background:#0e131c;display:flex;flex-direction:column;min-height:0;overflow:hidden}
      .trp-left.collapsed{display:none}
      .trp-left-head{padding:8px;border-bottom:1px solid #1c2434;display:flex;flex-direction:column;gap:6px}
      .trp-ds-note{font-size:11px;color:#8a98b0;line-height:1.45;background:#121926;border:1px solid #1e2738;border-radius:6px;padding:6px 8px}
      .trp-search{width:100%;padding:5px 8px;border-radius:6px;border:1px solid #253047;background:#0b0f17;color:#e2e8f0;font-size:12px}
      .trp-search:focus{outline:none;border-color:#3b82f6}
      .trp-fgrid{display:grid;grid-template-columns:1fr 1fr;gap:5px}
      .trp-sel{width:100%;padding:4px 6px;border-radius:6px;border:1px solid #253047;background:#0b0f17;color:#cbd5e1;font-size:11.5px}
      .trp-list-meta{display:flex;align-items:center;justify-content:space-between;font-size:11px;color:#7f8ea6;padding:0 2px}
      .trp-list{flex:1 1 0;overflow-y:auto;padding:6px;display:flex;flex-direction:column;gap:4px}
      .trp-item{width:100%;text-align:left;padding:7px 8px;border-radius:7px;border:1px solid #1c2536;background:#111722;color:#cbd5e1;cursor:pointer;display:flex;flex-direction:column;gap:3px;font-family:inherit;transition:border-color .12s,background .12s}
      .trp-item:hover{border-color:#364a6c;background:#151d2c}
      .trp-item.active{border-color:#3b82f6;background:rgba(37,99,235,.15);box-shadow:inset 2px 0 0 #3b82f6}
      .trp-it-r1,.trp-it-r2{display:flex;align-items:center;justify-content:space-between;gap:5px}
      .trp-it-sym{font-weight:700;font-size:12.5px;color:#f1f5f9;display:inline-flex;align-items:center;gap:4px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .trp-side{font-size:10.5px;padding:0 5px;border-radius:4px;font-weight:700;white-space:nowrap}
      .trp-side.long{background:rgba(13,159,134,.2);color:#34d399}
      .trp-side.short{background:rgba(239,68,82,.2);color:#fb7185}
      .trp-up{color:#2dd4bf}
      .trp-dn{color:#fb7185}
      .trp-muted{color:#8190a8}
      .trp-warn-txt{color:#fbbf24}
      .trp-it-sub{font-size:11px;color:#8695ad;display:flex;align-items:center;gap:5px;flex-wrap:wrap}
      .trp-pill{display:inline-flex;align-items:center;gap:3px;padding:1px 6px;border-radius:99px;font-size:10.5px;border:1px solid #263248;background:#151d2b;color:#9eb0c9;white-space:nowrap}
      .trp-pill.warn{border-color:rgba(245,158,11,.45);background:rgba(245,158,11,.12);color:#fbbf24}
      .trp-pill.up{border-color:rgba(13,159,134,.45);background:rgba(13,159,134,.12);color:#34d399}
      .trp-pill.dn{border-color:rgba(239,68,82,.45);background:rgba(239,68,82,.12);color:#fb7185}
      .trp-pill.accent{border-color:rgba(59,130,246,.45);background:rgba(59,130,246,.14);color:#93c5fd}

      .trp-center{flex:1 1 0;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden;position:relative}
      .trp-bar{display:flex;align-items:center;gap:5px;padding:5px 8px;border-bottom:1px solid #1d2636;background:#0f141e;flex-wrap:wrap;flex:0 0 auto}
      .trp-trade-title{display:inline-flex;align-items:center;gap:5px;font-size:12.5px;font-weight:700;color:#f8fafc;white-space:nowrap}
      .trp-ma-inp{width:64px;padding:2px 5px;border-radius:5px;border:1px solid #253047;background:#0b0f17;color:#cbd5e1;font-size:11px;font-family:var(--font-mono,monospace)}
      .trp-warn-strip{padding:4px 10px;background:rgba(245,158,11,.10);border-bottom:1px solid rgba(245,158,11,.25);color:#fcd34d;font-size:11px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .trp-info-strip{padding:4px 10px;background:rgba(59,130,246,.10);border-bottom:1px solid rgba(59,130,246,.28);color:#93c5fd;font-size:11px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;line-height:1.45}
      .trp-drift-box{font-size:11.5px;line-height:1.5;background:rgba(59,130,246,.10);border:1px solid rgba(59,130,246,.30);border-radius:6px;padding:7px 8px;color:#bfdbfe}
      .trp-mob-tabs{display:none;gap:4px;padding:5px 8px;border-bottom:1px solid #1d2636;background:#0e131c}

      .trp-arena{flex:1 1 0;min-height:0;display:grid;gap:4px;padding:4px;background:#090c11;position:relative;overflow:hidden}
      .trp-arena.layout-grid21{grid-template-columns:1fr 1fr;grid-template-rows:45% 55%}
      .trp-arena.layout-grid21 .trp-pane[data-tf="4H"]{grid-column:1;grid-row:1}
      .trp-arena.layout-grid21 .trp-pane[data-tf="1H"]{grid-column:2;grid-row:1}
      .trp-arena.layout-grid21 .trp-pane[data-tf="15m"]{grid-column:1 / -1;grid-row:2}
      .trp-arena.layout-cols3{grid-template-columns:1fr 1fr 1fr;grid-template-rows:1fr}
      .trp-arena.has-focus{grid-template-columns:1fr !important;grid-template-rows:1fr !important}
      .trp-arena.has-focus .trp-pane{display:none}
      .trp-arena.has-focus .trp-pane.is-focused{display:flex;grid-column:1 !important;grid-row:1 !important}

      .trp-pane{position:relative;display:flex;flex-direction:column;min-width:0;min-height:0;border:1px solid #1d2636;border-radius:7px;overflow:hidden;background:#0b0e14}
      .trp-pane-head{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:3px 8px;background:rgba(16,21,31,.92);border-bottom:1px solid #1a2232;font-size:11px;flex:0 0 auto;min-height:24px}
      .trp-tf-badge{font-weight:800;font-size:11px;padding:1px 6px;border-radius:4px;letter-spacing:.2px;white-space:nowrap;flex:0 0 auto}
      .trp-tf-badge.tf-4H{background:rgba(168,85,247,.18);color:#c084fc}
      .trp-tf-badge.tf-1H{background:rgba(59,130,246,.18);color:#60a5fa}
      .trp-tf-badge.tf-15m{background:rgba(13,159,134,.2);color:#2dd4bf}
      .trp-hud{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--font-mono,monospace);font-size:11px;color:#9aa8be}
      .trp-chart-wrap{flex:1 1 0;min-height:0;position:relative;display:flex;flex-direction:column}
      .trp-chart-host{flex:1 1 0;min-height:0;position:relative}
      .trp-chart-host.picking-ref{cursor:crosshair}

      .trp-overlay{position:absolute;inset:0;z-index:20;background:rgba(11,14,20,.84);backdrop-filter:blur(2px);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center}
      .trp-overlay[hidden]{display:none}
      .trp-err-box{max-width:520px;background:#141b28;border:1px solid #35445f;border-radius:10px;padding:16px 18px;display:flex;flex-direction:column;gap:10px}
      .trp-spinner{width:24px;height:24px;border-radius:50%;border:2.5px solid #283650;border-top-color:#3b82f6;animation:trpSpin .8s linear infinite}
      @keyframes trpSpin{to{transform:rotate(360deg)}}

      .trp-transport{flex:0 0 auto;border-top:1px solid #1d2636;background:#10151f;padding:7px calc(12px + var(--trp-sar)) calc(7px + var(--trp-sab)) calc(12px + var(--trp-sal));display:flex;flex-direction:column;gap:6px}
      .trp-tr-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .trp-seg{display:inline-flex;border:1px solid #263248;border-radius:6px;overflow:hidden}
      .trp-seg button{border:0;border-right:1px solid #263248;background:#141b28;color:#94a3b8;padding:3px 8px;font-size:11.5px;cursor:pointer;font-family:inherit}
      .trp-seg button:last-child{border-right:0}
      .trp-seg button.active{background:#2563eb;color:#fff;font-weight:600}
      .trp-scrub-wrap{position:relative;display:flex;align-items:center;gap:10px}
      .trp-scrub-track{position:relative;flex:1 1 auto;height:20px;display:flex;align-items:center}
      .trp-scrub{width:100%;margin:0;accent-color:#3b82f6;cursor:pointer;position:relative;z-index:2}
      .trp-ticks{position:absolute;left:7px;right:7px;top:2px;bottom:2px;pointer-events:none;z-index:1}
      .trp-tick{position:absolute;top:0;bottom:0;width:2px;border-radius:1px;transform:translateX(-50%)}
      .trp-tick.open{background:#3b82f6;width:3px}
      .trp-tick.close{background:#c084fc;width:3px}
      .trp-tick.leg-open{background:#2dd4bf}
      .trp-tick.leg-close{background:#f59e0b}
      .trp-cursor-readout{font-family:var(--font-mono,monospace);font-size:11.5px;white-space:nowrap;display:inline-flex;align-items:center;gap:8px}

      .trp-right{width:312px;flex:0 0 312px;border-left:1px solid #1f2736;background:#0e131c;display:flex;flex-direction:column;min-height:0;overflow:hidden}
      .trp-right.collapsed{display:none}
      .trp-rtabs{display:flex;border-bottom:1px solid #1d2636;background:#10151f}
      .trp-rtab{flex:1;padding:8px 6px;border:0;border-bottom:2px solid transparent;background:transparent;color:#8a98b0;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit}
      .trp-rtab.active{color:#f8fafc;border-bottom-color:#3b82f6;background:rgba(59,130,246,.07)}
      .trp-rbody{flex:1 1 0;overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:10px}
      .trp-card{background:#121824;border:1px solid #1e283a;border-radius:8px;padding:9px 10px;display:flex;flex-direction:column;gap:7px}
      .trp-card h4{margin:0;font-size:12px;color:#cbd5e1;display:flex;align-items:center;justify-content:space-between;gap:6px}
      .trp-blind-box{background:linear-gradient(135deg,rgba(37,99,235,.16),rgba(14,165,233,.12));border:1px solid rgba(59,130,246,.38);border-radius:8px;padding:9px 10px;display:flex;flex-direction:column;gap:7px;font-size:12px}
      .trp-chips{display:flex;flex-wrap:wrap;gap:5px}
      .trp-chip{padding:3px 8px;border-radius:99px;border:1px solid #28354c;background:#0d131e;color:#9eb0c9;font-size:11.5px;cursor:pointer;font-family:inherit;transition:all .12s}
      .trp-chip:hover{border-color:#4b6591;color:#fff}
      .trp-chip.active{background:#2563eb;border-color:#2563eb;color:#fff;font-weight:600}
      .trp-chip.active-exit{background:#0d9f86;border-color:#0d9f86;color:#fff;font-weight:600}
      .trp-chip.active-star{background:#d97706;border-color:#d97706;color:#fff;font-weight:600}
      .trp-chip.active-noise{background:#be123c;border-color:#be123c;color:#fff;font-weight:600}
      .trp-textarea{width:100%;min-height:84px;resize:vertical;padding:7px 8px;border-radius:6px;border:1px solid #253047;background:#0b0f17;color:#e2e8f0;font:inherit;font-size:12px;line-height:1.5}
      .trp-textarea:focus{outline:none;border-color:#3b82f6}
      .trp-kpis{display:grid;grid-template-columns:1fr 1fr;gap:6px}
      .trp-kpi{background:#0d121c;border:1px solid #1d2638;border-radius:6px;padding:6px 8px;display:flex;flex-direction:column;gap:2px}
      .trp-kpi span{font-size:10.5px;color:#8291a8}
      .trp-kpi b{font-size:12.5px;font-family:var(--font-mono,monospace);color:#f1f5f9}
      .trp-leg-wrap{display:flex;flex-direction:column;gap:3px}
      .trp-leg-row{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 7px;border-radius:6px;border:1px solid #1d2638;background:#0d121c;cursor:pointer;font-size:11.5px;width:100%;text-align:left;color:#cbd5e1;font-family:inherit}
      .trp-leg-row:hover{border-color:#3b82f6;background:#131c2e}
      .trp-leg-row.is-future{opacity:.42}
      .trp-leg-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
      .trp-leg-vals{display:flex;flex-direction:column;align-items:flex-end;gap:1px;font-family:var(--font-mono,monospace);font-size:11px;white-space:nowrap}
      .trp-leg-subbtn{align-self:flex-start;padding:1px 7px;border-radius:4px;border:1px solid #243044;background:#111827;color:#93c5fd;font-size:10.5px;cursor:pointer;font-family:inherit}
      .trp-leg-subbtn:hover{border-color:#3b82f6;background:#172236}
      .trp-subs-box{margin-left:8px;padding:5px 6px;border-left:2px solid #2563eb;background:#0a0f18;border-radius:0 6px 6px 0;display:flex;flex-direction:column;gap:3px;max-height:220px;overflow-y:auto}
      .trp-sub-row{display:flex;align-items:center;justify-content:space-between;gap:6px;font-family:var(--font-mono,monospace);font-size:10.5px;color:#9eb0c9;padding:2px 3px;border-bottom:1px dashed rgba(148,163,184,.12)}
      .trp-sub-row:last-child{border-bottom:0}
      .trp-add-tag-row{display:flex;gap:5px}
      .trp-add-tag-row input{flex:1;padding:4px 7px;border-radius:6px;border:1px solid #253047;background:#0b0f17;color:#e2e8f0;font-size:11.5px}

      .trp-profile{flex:1 1 0;overflow-y:auto;padding:18px 22px;display:flex;flex-direction:column;gap:14px;max-width:1160px;width:100%;margin:0 auto}
      .trp-prof-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
      .trp-table{width:100%;border-collapse:collapse;font-size:12px}
      .trp-table th,.trp-table td{padding:7px 9px;border-bottom:1px solid #1e283a;text-align:left}
      .trp-table th{color:#8a98b0;font-weight:600;background:#0e141f}
      .trp-bar-track{height:8px;border-radius:99px;background:#1a2436;overflow:hidden;flex:1}
      .trp-bar-fill{height:100%;background:#3b82f6;border-radius:99px}

      /* Light theme */
      :root[data-theme="light"] #traderReplayRoot{background:#f8fafc;color:#0f172a}
      :root[data-theme="light"] .trp-top,:root[data-theme="light"] .trp-bar,:root[data-theme="light"] .trp-transport,:root[data-theme="light"] .trp-rtabs{background:#ffffff;border-color:#e2e8f0}
      :root[data-theme="light"] .trp-left,:root[data-theme="light"] .trp-right{background:#f8fafc;border-color:#e2e8f0}
      :root[data-theme="light"] .trp-left-head,:root[data-theme="light"] .trp-pane-head{border-color:#e2e8f0;background:#ffffff}
      :root[data-theme="light"] .trp-arena{background:#e2e8f0}
      :root[data-theme="light"] .trp-pane{background:#f8fafc;border-color:#cbd5e1}
      :root[data-theme="light"] .trp-ds-tab,:root[data-theme="light"] .trp-btn,:root[data-theme="light"] .trp-chip,:root[data-theme="light"] .trp-pill{background:#ffffff;border-color:#cbd5e1;color:#334155}
      :root[data-theme="light"] .trp-ds-tab.active,:root[data-theme="light"] .trp-btn.primary,:root[data-theme="light"] .trp-chip.active{background:#2563eb;border-color:#2563eb;color:#ffffff}
      :root[data-theme="light"] .trp-btn.active{background:rgba(37,99,235,.1);border-color:#2563eb;color:#1d4ed8}
      :root[data-theme="light"] .trp-item,:root[data-theme="light"] .trp-card,:root[data-theme="light"] .trp-kpi,:root[data-theme="light"] .trp-leg-row,:root[data-theme="light"] .trp-ds-note,:root[data-theme="light"] .trp-err-box{background:#ffffff;border-color:#e2e8f0;color:#1e293b}
      :root[data-theme="light"] .trp-item.active{background:#eff6ff;border-color:#2563eb}
      :root[data-theme="light"] .trp-it-sym,:root[data-theme="light"] .trp-trade-title,:root[data-theme="light"] .trp-card h4,:root[data-theme="light"] .trp-kpi b,:root[data-theme="light"] .trp-rtab.active{color:#0f172a}
      :root[data-theme="light"] .trp-search,:root[data-theme="light"] .trp-sel,:root[data-theme="light"] .trp-textarea,:root[data-theme="light"] .trp-ma-inp,:root[data-theme="light"] .trp-add-tag-row input{background:#ffffff;border-color:#cbd5e1;color:#0f172a}
      :root[data-theme="light"] .trp-info-strip,:root[data-theme="light"] .trp-drift-box{background:#eff6ff;border-color:#bfdbfe;color:#1d4ed8}
      :root[data-theme="light"] .trp-leg-subbtn{background:#eff6ff;border-color:#bfdbfe;color:#1d4ed8}
      :root[data-theme="light"] .trp-subs-box{background:#f8fafc;border-left-color:#2563eb}
      :root[data-theme="light"] .trp-sub-row{color:#475569}
      :root[data-theme="light"] .trp-hud{color:#475569}
      :root[data-theme="light"] .trp-up{color:#059669}
      :root[data-theme="light"] .trp-dn{color:#e11d48}
      :root[data-theme="light"] .trp-overlay{background:rgba(248,250,252,.88)}
      :root[data-theme="light"] .trp-table th{background:#f1f5f9;color:#475569}
      :root[data-theme="light"] .trp-table td{border-color:#e2e8f0}
      :root[data-theme="light"] .trp-seg button{background:#ffffff;color:#475569;border-color:#cbd5e1}
      :root[data-theme="light"] .trp-seg button.active{background:#2563eb;color:#ffffff}

      @media (max-width: 1180px) {
        .trp-left{width:236px;flex-basis:236px}
        .trp-right{width:290px;flex-basis:290px}
      }
      @media (max-width: 899px) {
        .trp-mob-tabs{display:flex}
        .trp-left,.trp-right{position:fixed;top:calc(48px + var(--trp-sat));bottom:0;z-index:35;box-shadow:0 12px 36px rgba(0,0,0,.45);padding-bottom:var(--trp-sab)}
        .trp-left{left:0;width:84vw;max-width:320px}
        .trp-right{right:0;width:86vw;max-width:340px}
        .trp-arena{grid-template-columns:1fr !important;grid-template-rows:1fr !important}
        .trp-arena .trp-pane{display:none}
        .trp-arena .trp-pane.is-mob-active{display:flex;grid-column:1 !important;grid-row:1 !important}
      }
    `;
    document.head.appendChild(st);
  }

  // ==================== Annotations & Data Loading ====================
  async function loadAnnotations() {
    ST.annotations.clear();
    try {
      const raw = JSON.parse(localStorage.getItem(ANN_LS_KEY) || '{}');
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw)) if (v && typeof v === 'object') ST.annotations.set(k, v);
      }
    } catch {}
    const rows = await idbAll('annotations');
    for (const r of rows) {
      if (r && r.id) {
        const cur = ST.annotations.get(r.id);
        if (!cur || (r.updatedAt || 0) >= (cur.updatedAt || 0)) ST.annotations.set(r.id, r);
      }
    }
  }

  function getAnn(id) {
    return ST.annotations.get(id) || { id, primaryTf: '', entryTags: [], exitTags: [], rating: '', note: '', updatedAt: 0 };
  }

  function isAnnotated(id) {
    const a = ST.annotations.get(id);
    if (!a) return false;
    return !!(a.primaryTf || a.rating || (a.entryTags && a.entryTags.length) || (a.exitTags && a.exitTags.length) || (a.note && a.note.trim()));
  }

  function saveAnn(id, patch) {
    const next = { ...getAnn(id), ...patch, id, updatedAt: Date.now() };
    ST.annotations.set(id, next);
    idbPut('annotations', next).catch(() => {});
    try {
      const obj = {};
      for (const [k, v] of ST.annotations.entries()) obj[k] = v;
      localStorage.setItem(ANN_LS_KEY, JSON.stringify(obj));
    } catch {}
    return next;
  }

  function mergeDatasetsIntoState(dsList, trList) {
    const dsMap = new Map(ST.datasets.map(d => [d.id, d]));
    for (const d of dsList) dsMap.set(d.id, d);
    ST.datasets = [...dsMap.values()];

    for (const raw of trList) {
      const tr = C().normalizeTradeRecord(raw);
      if (!tr) continue;
      ST.tradeMap.set(tr.id, tr);
    }
    ST.trades = [...ST.tradeMap.values()];
  }

  async function bootData() {
    if (ST.booted) return;
    ST.loadingData = true;
    renderTopBar();
    await loadAnnotations();

    // 1) 加载内置公开数据集
    try {
      const res = await fetch(BUILTIN_DATA_URL);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.datasets) && Array.isArray(data?.trades)) {
          mergeDatasetsIntoState(data.datasets, data.trades);
        }
      }
    } catch (e) {
      console.warn('[trader-replay] builtin dataset unavailable:', e);
    }

    // 2) 加载用户导入并缓存在 IndexedDB 的自定义数据集
    try {
      const customRows = await idbAll('datasets');
      for (const row of customRows) {
        if (row?.meta && Array.isArray(row?.trades)) {
          mergeDatasetsIntoState([row.meta], row.trades);
        }
      }
    } catch {}

    ST.booted = true;
    ST.loadingData = false;
    if (ST.datasets.length && !ST.datasets.some(d => d.id === ST.activeDs)) {
      ST.activeDs = ST.datasets[0].id;
    }
    if (isNarrow()) {
      ST.leftCollapsed = true;
      ST.rightCollapsed = true;
    }
    renderAllShell();
    const list = computeFilteredTrades();
    if (list.length && !ST.selectedId) {
      selectTrade(list[0].id);
    }
  }

  // ==================== Filtering & Sorting ====================
  function computeFilteredTrades() {
    const f = ST.filters;
    const q = f.query.trim().toLowerCase();
    const arr = ST.trades.filter(t => {
      if (ST.activeDs !== '__ALL__' && t.ds !== ST.activeDs) return false;
      if (q) {
        const hay = `${t.sym} ${t.seq} ${t.cat || ''} ${t.exitReason || ''} ${t.note || ''} ${getAnn(t.id).note || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (f.side === '1' && t.side !== 1) return false;
      if (f.side === '-1' && t.side !== -1) return false;
      if (f.outcome === 'win' && !(t.pnl != null ? t.pnl > 0 : (t.roi != null && t.roi > 0))) return false;
      if (f.outcome === 'loss' && !(t.pnl != null ? t.pnl < 0 : (t.roi != null && t.roi < 0))) return false;
      if (f.dur === 'scalp' && !(t.holdMin != null && t.holdMin >= 0 && t.holdMin < 60)) return false;
      if (f.dur === 'intraday' && !(t.holdMin != null && t.holdMin >= 60 && t.holdMin <= 1440)) return false;
      if (f.dur === 'swing' && !(t.holdMin != null && t.holdMin > 1440)) return false;
      if (f.cat && t.cat !== f.cat) return false;
      if (f.legs === 'with' && !(t.legs && t.legs.length)) return false;
      if (f.legs === 'without' && t.legs && t.legs.length) return false;
      if (f.ann === 'reviewed' && !isAnnotated(t.id)) return false;
      if (f.ann === 'unreviewed' && isAnnotated(t.id)) return false;
      if (f.ann === 'star' && getAnn(t.id).rating !== 'star') return false;
      if (f.ann === 'doubt' && getAnn(t.id).primaryTf !== '看不懂/存疑') return false;
      return true;
    });

    const sort = f.sort;
    arr.sort((a, b) => {
      if (sort === 'seq_desc') return (b.openSec - a.openSec) || (b.seq - a.seq);
      if (sort === 'pnl_desc') return (b.pnl ?? -Infinity) - (a.pnl ?? -Infinity);
      if (sort === 'pnl_asc') return (a.pnl ?? Infinity) - (b.pnl ?? Infinity);
      if (sort === 'roi_desc') return (b.roi ?? -Infinity) - (a.roi ?? -Infinity);
      if (sort === 'hold_desc') return (b.holdMin ?? -1) - (a.holdMin ?? -1);
      return (a.openSec - b.openSec) || (a.seq - b.seq);
    });
    ST.filteredCache = arr;
    return arr;
  }

  // ==================== 3-Chart Lightweight Charts v5 Engine ====================
  function destroyAllCharts() {
    stopPlay();
    for (const tf of C().TF_LIST) {
      const inst = ST.charts[tf];
      if (inst?.chart) {
        try { inst.chart.remove(); } catch {}
      }
      delete ST.charts[tf];
    }
  }

  function findBarAtOrBefore(bars, tSec) {
    if (!Array.isArray(bars) || !bars.length) return null;
    let lo = 0, hi = bars.length - 1, ans = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time <= tSec) { ans = bars[mid]; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  function findBarInBucket(bars, bucketStart, bucketSec) {
    if (!Array.isArray(bars) || !bars.length) return null;
    const targetEnd = bucketStart + bucketSec - 1;
    const b = findBarAtOrBefore(bars, targetEnd);
    if (b && b.time >= bucketStart) return b;
    return findBarAtOrBefore(bars, bucketStart);
  }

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
      if (cur[0]) cur[0].setStretchFactor?.(on ? 3.5 : 1);
      if (on && cur[1]) cur[1].setStretchFactor?.(1.1);
    } catch {}
  }

  function findBarIndexByTimeTrp(bars, ts) {
    if (!Array.isArray(bars) || !bars.length || !Number.isFinite(ts)) return null;
    let lo = 0;
    let hi = bars.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time === ts) return mid;
      if (bars[mid].time < ts) lo = mid + 1;
      else hi = mid - 1;
    }
    return null;
  }

  function ensureTrpDistNodes(inst) {
    if (inst.distNodes && inst.distNodes.host === inst.distEl) return inst.distNodes;
    inst.distEl.innerHTML = '<div data-pp style="font-weight:700"></div><div data-dp></div><div data-nb style="color:var(--muted)"></div>';
    inst.distNodes = {
      host: inst.distEl,
      pp: inst.distEl.querySelector('[data-pp]'),
      dp: inst.distEl.querySelector('[data-dp]'),
      nb: inst.distEl.querySelector('[data-nb]'),
    };
    return inst.distNodes;
  }

  function hideTrpDistTag(inst) {
    if (inst?.distEl && inst.distEl.style.display !== 'none') {
      inst.distEl.style.display = 'none';
    }
  }

  function updateTrpDistTag(inst, param) {
    if (!inst?.distEl || !inst.candle || !inst.bars.length) {
      hideTrpDistTag(inst);
      return;
    }
    const pt = param?.point;
    if (!pt) {
      hideTrpDistTag(inst);
      return;
    }
    const hostH = inst.host?.clientHeight || 300;
    let pane0H = hostH;
    try {
      const p0 = inst.chart?.panes?.()?.[0];
      const h = p0?.getHeight?.();
      if (Number.isFinite(h) && h > 40) pane0H = Math.min(hostH, h);
    } catch {}
    if (pt.x < 0 || pt.y < 0 || pt.y > pane0H || (param.paneIndex != null && param.paneIndex !== 0)) {
      hideTrpDistTag(inst);
      return;
    }
    const lastBar = inst.bars[inst.bars.length - 1];
    const refPx = lastBar?.close;
    const px = inst.candle.coordinateToPrice(pt.y);
    if (!Number.isFinite(px) || !(refPx > 0)) {
      hideTrpDistTag(inst);
      return;
    }
    const dp = px - refPx;
    const pct = (dp / refPx) * 100;
    const barIdx = param.time != null ? findBarIndexByTimeTrp(inst.bars, Number(param.time)) : null;
    const nb = barIdx != null ? Math.max(0, inst.bars.length - 1 - barIdx) : 0;
    const col = dp >= 0 ? 'var(--up)' : 'var(--down)';
    const dn = ensureTrpDistNodes(inst);
    dn.pp.textContent = (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%';
    dn.pp.style.color = col;
    dn.dp.textContent = (dp >= 0 ? '+' : '-') + fmtPx(Math.abs(dp), ST.precision);
    dn.dp.style.color = col;
    dn.nb.textContent = nb > 0 ? `${nb}根` : '';
    dn.nb.style.display = nb > 0 ? '' : 'none';

    let rw = 62;
    try {
      const w = inst.chart?.priceScale?.('right')?.width?.();
      if (Number.isFinite(w) && w > 30) rw = Math.max(54, Math.round(w));
    } catch {}
    const wStr = (rw - 2) + 'px';
    if (inst.distEl.style.width !== wStr) inst.distEl.style.width = wStr;
    const tagH = nb > 0 ? 44 : 32;
    const top = (pt.y > pane0H - tagH - 18) ? Math.max(4, pt.y - tagH - 13) : (pt.y + 13);
    inst.distEl.style.top = Math.round(top) + 'px';
    if (inst.distEl.style.display !== 'block') inst.distEl.style.display = 'block';
  }

  function mountAllCharts() {
    destroyAllCharts();
    const L = root.LightweightCharts;
    if (!L || !ST.bundle) return;
    const pal = chartPalette();
    const minMove = Math.pow(10, -ST.precision);

    for (const tf of C().TF_LIST) {
      const host = document.getElementById(`trpChart_${tf}`);
      const hud = document.getElementById(`trpHud_${tf}`);
      const distEl = document.getElementById(`trpDist_${tf}`);
      if (!host) continue;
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
          tickMarkFormatter: ts => C().fmtBjtAxis(Number(ts), true),
        },
        localization: {
          timeFormatter: ts => C().fmtBjtAxis(Number(ts), false),
        },
      });

      const candle = chart.addSeries(L.CandlestickSeries, {
        upColor: pal.up, downColor: pal.down,
        borderUpColor: pal.up, borderDownColor: pal.down,
        wickUpColor: pal.up, wickDownColor: pal.down,
        priceFormat: { type: 'price', precision: ST.precision, minMove },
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

      const inst = { tf, chart, candle, vol, maSeries, macd, markersApi, priceLines: [], bars: [], hoverBar: null, host, hud, distEl, distNodes: null };
      ST.charts[tf] = inst;

      // 双向三图十字光标同步 + 右侧价格轴距最新价波幅浮标
      chart.subscribeCrosshairMove(param => {
        if (ST.syncingCross) return;
        updateTrpDistTag(inst, param);
        for (const otf of C().TF_LIST) {
          if (otf !== tf && ST.charts[otf]) hideTrpDistTag(ST.charts[otf]);
        }
        if (!param || !param.time) {
          inst.hoverBar = null;
          renderChartHud(tf);
          ST.syncingCross = true;
          try {
            for (const otf of C().TF_LIST) {
              if (otf === tf || !ST.charts[otf]) continue;
              ST.charts[otf].hoverBar = null;
              ST.charts[otf].chart.clearCrosshairPosition?.();
              renderChartHud(otf);
            }
          } finally { ST.syncingCross = false; }
          return;
        }
        const tSec = Number(param.time);
        const srcStep = C().TF_SEC[tf];
        inst.hoverBar = findBarAtOrBefore(inst.bars, tSec);
        renderChartHud(tf);

        ST.syncingCross = true;
        try {
          for (const otf of C().TF_LIST) {
            if (otf === tf || !ST.charts[otf]) continue;
            const other = ST.charts[otf];
            const oStep = C().TF_SEC[otf];
            const ob = oStep >= srcStep
              ? findBarAtOrBefore(other.bars, tSec)
              : findBarInBucket(other.bars, tSec, srcStep);
            other.hoverBar = ob;
            if (ob) other.chart.setCrosshairPosition?.(ob.close, ob.time, other.candle);
            else other.chart.clearCrosshairPosition?.();
            renderChartHud(otf);
          }
        } catch {} finally { ST.syncingCross = false; }
      });

      // 按 H 开启参考线模式后，单击图表放置水平结构参考线（三图同步显示！）
      chart.subscribeClick(param => {
        if (!ST.refLineMode || !param?.point) return;
        if (param.paneIndex != null && param.paneIndex !== 0) return;
        const px = candle.coordinateToPrice(param.point.y);
        if (!Number.isFinite(px) || px <= 0) return;
        const snapped = +px.toFixed(ST.precision);
        const list = ST.userRefLines.get(ST.selectedId) || [];
        list.push({ price: snapped });
        ST.userRefLines.set(ST.selectedId, list);
        ST.refLineMode = false;
        syncRefModeUi();
        renderPriceLinesAll();
        root.showToast?.(`✓ 已在三周期标注结构参考线 ${fmtPx(snapped, ST.precision)}`, 'info', 1600);
      });
    }
  }

  function renderChartHud(tf) {
    const inst = ST.charts[tf];
    if (!inst || !inst.hud) return;
    const b = inst.hoverBar || (inst.bars.length ? inst.bars[inst.bars.length - 1] : null);
    if (!b) { inst.hud.innerHTML = '<span class="trp-muted">暂无数据</span>'; return; }
    const chg = b.open > 0 ? ((b.close - b.open) / b.open) * 100 : 0;
    const tr = ST.tradeMap.get(ST.selectedId);
    let distHtml = '';
    if (tr && Number.isFinite(tr.openPx) && tr.openPx > 0) {
      const d = ((b.close - tr.openPx) / tr.openPx) * 100;
      distHtml = ` · 距开<span class="${(d * tr.side) >= 0 ? 'trp-up' : 'trp-dn'}">${d >= 0 ? '+' : ''}${d.toFixed(2)}%</span>`;
    }
    const formTag = b.forming ? ' <span class="trp-warn-txt">[未收盘]</span>' : '';
    inst.hud.innerHTML = `${C().fmtBjtAxis(b.time, false)} · O ${fmtPx(b.open, ST.precision)} H ${fmtPx(b.high, ST.precision)} L ${fmtPx(b.low, ST.precision)} C <b class="${chg >= 0 ? 'trp-up' : 'trp-dn'}">${fmtPx(b.close, ST.precision)}</b> (${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%)${distHtml}${formTag}`;
  }

  function getActiveDrift() {
    return ST.pathology?.entryDrift || ST.bundle?.entryDrift || null;
  }

  function renderPriceLinesAll() {
    const tr = ST.tradeMap.get(ST.selectedId);
    if (!tr || !ST.bundle) return;
    const pal = chartPalette();
    const showExit = !ST.blindMode || ST.blindRevealed;
    const live = C().computeLiveState(tr, ST.lastFrame, ST.cursorEndSec, ST.blindMode && !ST.blindRevealed);
    const refs = ST.userRefLines.get(tr.id) || [];
    const drift = getActiveDrift();
    const isAvgLabel = !!(drift?.isWeightedAvg || (drift?.openLegsCount > 1 && drift?.firstLegPx != null && Number.isFinite(tr.openPx) && Math.abs(tr.openPx - drift.firstLegPx) / drift.firstLegPx >= 0.002));
    const showFirstLegLine = !!(live.revealedOpen && drift?.firstLegPx != null && Number.isFinite(tr.openPx) && Math.abs(tr.openPx - drift.firstLegPx) / drift.firstLegPx >= 0.002);

    for (const tf of C().TF_LIST) {
      const inst = ST.charts[tf];
      if (!inst?.candle) continue;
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

      if (live.revealedOpen && Number.isFinite(tr.openPx)) {
        const openTitle = isAvgLabel
          ? `开仓均价 ${fmtPx(tr.openPx, ST.precision)}`
          : `${tr.side === 1 ? '开多' : '开空'} ${fmtPx(tr.openPx, ST.precision)}`;
        addLine(tr.openPx, pal.open, openTitle, 2, 1.5);
      }
      if (showFirstLegLine) {
        addLine(drift.firstLegPx, pal.refLine, `首${tr.side === 1 ? '多' : '空'} ${fmtPx(drift.firstLegPx, ST.precision)}`, 3, 1);
      }
      if (live.revealedOpen && Number.isFinite(tr.initStop)) {
        addLine(tr.initStop, pal.initStop, `初始止损`, 1, 1);
      }
      if (showExit && live.revealedClose) {
        if (Number.isFinite(tr.finalStop) && tr.finalStop !== tr.initStop) {
          addLine(tr.finalStop, pal.finalStop, `最终止损`, 3, 1);
        }
        if (Number.isFinite(tr.closePx)) {
          addLine(tr.closePx, pal.close, `平仓 ${fmtPx(tr.closePx, ST.precision)}`, 2, 1.5);
        }
      }
      for (let i = 0; i < refs.length; i++) {
        addLine(refs[i].price, pal.refLine, `参考线#${i + 1}`, 0, 1);
      }
    }
  }

  function renderMarkersAll() {
    const tr = ST.tradeMap.get(ST.selectedId);
    if (!tr || !ST.bundle) return;
    const pal = chartPalette();
    const showExit = !ST.blindMode || ST.blindRevealed;
    const openSec = Math.min(tr.openSec, tr.closeSec);
    const closeSec = Math.max(tr.openSec, tr.closeSec);
    const drift = getActiveDrift();
    const legs = Array.isArray(tr.legs) ? tr.legs : [];
    const firstLegMerged = legs.length && legs[0].act === 'open' && Math.abs(legs[0].sec - openSec) <= 120 ? legs[0] : null;
    const lastLegMerged = !tr.isOpen && legs.length && legs[legs.length - 1].act === 'close' && Math.abs(legs[legs.length - 1].sec - closeSec) <= 120 ? legs[legs.length - 1] : null;

    for (const tf of C().TF_LIST) {
      const inst = ST.charts[tf];
      if (!inst?.markersApi || !inst.bars.length) continue;
      const step = C().TF_SEC[tf];
      const markers = [];

      const findSnapTime = sec => {
        const bk = Math.floor(sec / step) * step;
        const b = findBarAtOrBefore(inst.bars, bk);
        return b ? b.time : null;
      };

      // 开仓点
      const openBk = Math.floor(openSec / C().M15_SEC) * C().M15_SEC;
      if (ST.cursorEndSec >= openBk + C().M15_SEC) {
        const ot = findSnapTime(openSec);
        if (ot != null) {
          const dirTxt = tr.side === 1 ? '多' : '空';
          let openText;
          if (firstLegMerged && Number.isFinite(firstLegMerged.px)) {
            const cnt = firstLegMerged.n > 1 ? `(${firstLegMerged.n}笔)` : '';
            openText = `首${dirTxt}${cnt} ${fmtPx(firstLegMerged.px, ST.precision)}`;
          } else if (drift?.isWeightedAvg) {
            openText = `首${dirTxt}(均价${fmtPx(tr.openPx, ST.precision)})`;
          } else {
            openText = `开${dirTxt} ${fmtPx(tr.openPx, ST.precision)}`;
          }
          markers.push({
            time: ot,
            position: tr.side === 1 ? 'belowBar' : 'aboveBar',
            shape: tr.side === 1 ? 'arrowUp' : 'arrowDown',
            color: tr.side === 1 ? pal.up : pal.down,
            text: openText,
          });
        }
      }

      // 逐腿明细（熬鹰 / 老恶魔波次加减仓）
      if (legs.length) {
        for (const leg of legs) {
          if (leg.sec > ST.cursorEndSec) continue;
          if (leg.act === 'close' && !showExit) continue;
          if (firstLegMerged && leg === firstLegMerged) continue;
          if (lastLegMerged && leg === lastLegMerged) continue;
          const lt = findSnapTime(leg.sec);
          if (lt == null) continue;
          const isAdd = leg.act !== 'close';
          const cnt = leg.n > 1 ? `(${leg.n}笔)` : '';
          markers.push({
            time: lt,
            position: isAdd ? (tr.side === 1 ? 'belowBar' : 'aboveBar') : (tr.side === 1 ? 'aboveBar' : 'belowBar'),
            shape: 'circle',
            color: isAdd ? '#38bdf8' : '#f59e0b',
            text: `${isAdd ? '+加' : '-减'}#${leg.no}${cnt}${leg.px ? '@' + fmtPx(leg.px, ST.precision) : ''}`,
          });
        }
      }

      // 平仓点
      const closeBk = Math.floor(closeSec / C().M15_SEC) * C().M15_SEC;
      if (!tr.isOpen && showExit && ST.cursorEndSec >= closeBk + C().M15_SEC) {
        const ct = findSnapTime(closeSec);
        if (ct != null) {
          const roiTxt = tr.roi != null ? ` ${tr.roi >= 0 ? '+' : ''}${tr.roi.toFixed(1)}%` : '';
          const cnt = lastLegMerged && lastLegMerged.n > 1 ? `(${lastLegMerged.n}笔)` : '';
          markers.push({
            time: ct,
            position: tr.side === 1 ? 'aboveBar' : 'belowBar',
            shape: 'square',
            color: pal.close,
            text: `平仓${cnt}${roiTxt}`,
          });
        }
      }

      markers.sort((a, b) => a.time - b.time);
      try { inst.markersApi.setMarkers(markers); } catch {}
    }
  }

  function renderFrame({ fitMode = 'none' } = {}) {
    const tr = ST.tradeMap.get(ST.selectedId);
    if (!tr || !ST.bundle) return;
    const pal = chartPalette();
    const frame = C().buildTriTfFrame(ST.bundle, ST.cursorEndSec);
    ST.lastFrame = frame;

    const mapByTf = { '4H': frame.bars4h, '1H': frame.bars1h, '15m': frame.bars15m };
    for (const tf of C().TF_LIST) {
      const inst = ST.charts[tf];
      if (!inst?.candle) continue;
      const bars = mapByTf[tf] || [];
      inst.bars = bars;
      inst.candle.setData(bars.map(b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })));
      inst.vol.setData(ST.volOn ? bars.map(b => ({ time: b.time, value: b.volume || 0, color: b.close >= b.open ? pal.upVol : pal.downVol })) : []);
      for (const m of inst.maSeries) {
        m.series.applyOptions({ visible: !!ST.maOn });
        m.series.setData(ST.maOn ? C().computeSma(bars, m.period) : []);
      }
      if (ST.macdOn) {
        const md = C().computeMacd(bars);
        inst.macd.hist.setData(md.hist.map(h => ({ time: h.time, value: h.value, color: h.value >= 0 ? pal.macdUp : pal.macdDn })));
        inst.macd.diff.setData(md.diff);
        inst.macd.dea.setData(md.dea);
      } else {
        inst.macd.hist.setData([]); inst.macd.diff.setData([]); inst.macd.dea.setData([]);
      }

      if (bars.length) {
        if (fitMode === 'open') {
          const span = tf === '15m' ? 85 : tf === '1H' ? 75 : 68;
          const to = bars.length + 6;
          const from = Math.max(0, bars.length - span);
          try { inst.chart.timeScale().setVisibleLogicalRange({ from, to }); } catch {}
        } else if (fitMode === 'full') {
          try { inst.chart.timeScale().fitContent(); } catch {}
        } else if (fitMode === 'follow') {
          try {
            const vr = inst.chart.timeScale().getVisibleLogicalRange();
            if (vr && Number.isFinite(vr.from) && Number.isFinite(vr.to)) {
              const width = Math.max(20, vr.to - vr.from);
              if (bars.length > vr.to - 2) {
                inst.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - width + 6), to: bars.length + 6 });
              }
            }
          } catch {}
        }
      }
      renderChartHud(tf);
    }

    renderPriceLinesAll();
    renderMarkersAll();
    renderTransport();
    renderRightDrawer();
  }

  function applyThemeToCharts() {
    if (!ST.open) return;
    const pal = chartPalette();
    for (const tf of C().TF_LIST) {
      const inst = ST.charts[tf];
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
    if (ST.bundle) renderFrame({ fitMode: 'none' });
  }

  // ==================== Trade Selection & K-Line Fetch ====================
  function computeCursorBounds(bundle) {
    const base = bundle.bars15m?.length ? bundle.bars15m : (bundle.bars1h?.length ? bundle.bars1h : bundle.bars4h);
    const step = bundle.bars15m?.length ? C().M15_SEC : (bundle.bars1h?.length ? C().H1_SEC : C().H4_SEC);
    if (!base.length) return { min: 0, max: 0, openEnd: 0, closeEnd: 0 };
    const min = base[Math.min(10, base.length - 1)].time + step;
    const max = base[base.length - 1].time + step;
    const openEnd = Math.min(max, Math.max(min, Math.floor(bundle.plan.openSec / step) * step + step));
    const closeEnd = Math.min(max, Math.max(min, Math.floor(bundle.plan.closeSec / step) * step + step));
    return { min, max, openEnd, closeEnd, step };
  }

  async function selectTrade(tradeId, opts = {}) {
    const tr = ST.tradeMap.get(tradeId);
    if (!tr) return;
    stopPlay();
    if (ST.abortCtrl) { try { ST.abortCtrl.abort(); } catch {} ST.abortCtrl = null; }

    ST.selectedId = tr.id;
    ST.view = 'replay';
    ST.blindRevealed = !ST.blindMode;
    ST.expandedLegKeys.clear();
    ST.expandedSubFull.clear();
    ST.bundle = null;
    ST.pathology = null;
    ST.loadError = '';
    ST.loadingKline = true;
    ST.loadMsg = `正在拉取 ${tr.sym} 的 4H / 1H / 15m 三周期（前200 + 持仓 + 后200）…`;
    ST.precision = C().calcPrecision(tr.openPx || tr.closePx || 100);

    if (isNarrow()) ST.leftCollapsed = true;
    renderTradeList();
    renderCenterBar();
    renderOverlay();
    renderRightDrawer();

    const cacheKey = `${tr.id}|${C().DEFAULT_PAD_BARS}`;
    let bundle = null;
    if (!opts.forceRefresh) {
      bundle = await cacheKlineGet(cacheKey);
    }

    if (!bundle) {
      const ctrl = new AbortController();
      ST.abortCtrl = ctrl;
      try {
        bundle = await C().fetchTradeTriTfKlines(tr, {
          padBars: C().DEFAULT_PAD_BARS,
          signal: ctrl.signal,
          onProgress: p => {
            if (ST.selectedId !== tr.id) return;
            ST.loadMsg = p.message || ST.loadMsg;
            renderOverlay();
          },
        });
        if (ST.selectedId !== tr.id) return;
        cacheKlinePut(cacheKey, bundle).catch(() => {});
      } catch (err) {
        if (err?.name === 'AbortError' || ST.selectedId !== tr.id) return;
        ST.loadingKline = false;
        ST.loadError = err?.message || '拉取历史 K 线失败';
        renderOverlay();
        renderCenterBar();
        return;
      } finally {
        if (ST.abortCtrl === ctrl) ST.abortCtrl = null;
      }
    }

    if (ST.selectedId !== tr.id) return;
    ST.bundle = bundle;
    ST.pathology = C().computeTradePathology(tr, bundle);
    const bounds = computeCursorBounds(bundle);
    ST.minCursorSec = bounds.min;
    ST.maxCursorSec = bounds.max;
    // 盲看模式默认停在开仓点；非盲看模式默认直接展开全段（也可随时点「开仓前10根」逐根回放）
    ST.cursorEndSec = ST.blindMode ? bounds.openEnd : bounds.max;
    if (!bundle.bars15m.length && ST.stepTf === '15m') ST.stepTf = bundle.bars1h.length ? '1H' : '4H';
    const refBar = bundle.bars15m[0] || bundle.bars1h[0] || bundle.bars4h[0];
    ST.precision = C().calcPrecision(tr.openPx || refBar?.close || 100);
    ST.loadingKline = false;

    renderCenterBar();
    renderOverlay();
    mountAllCharts();
    renderFrame({ fitMode: ST.blindMode ? 'open' : 'full' });
  }

  // ==================== Playback Controls ====================
  function stepCursor(deltaSteps) {
    if (!ST.bundle) return;
    const step = C().TF_SEC[ST.stepTf] || C().M15_SEC;
    let next;
    if (deltaSteps > 0) {
      const rem = ((ST.cursorEndSec % step) + step) % step;
      const alignNext = rem === 0 ? ST.cursorEndSec + step : ST.cursorEndSec + (step - rem);
      next = alignNext + (deltaSteps - 1) * step;
    } else {
      const rem = ((ST.cursorEndSec % step) + step) % step;
      const alignPrev = rem === 0 ? ST.cursorEndSec - step : ST.cursorEndSec - rem;
      next = alignPrev + (deltaSteps + 1) * step;
    }
    next = Math.max(ST.minCursorSec, Math.min(ST.maxCursorSec, next));
    if (next === ST.cursorEndSec) {
      if (deltaSteps > 0) stopPlay();
      return;
    }
    ST.cursorEndSec = next;
    renderFrame({ fitMode: 'follow' });
  }

  function jumpToTarget(kind) {
    if (!ST.bundle) return;
    stopPlay();
    const bounds = computeCursorBounds(ST.bundle);
    if (kind === 'pre10') {
      ST.cursorEndSec = Math.max(bounds.min, bounds.openEnd - 10 * C().M15_SEC);
      renderFrame({ fitMode: 'open' });
    } else if (kind === 'open') {
      ST.cursorEndSec = bounds.openEnd;
      renderFrame({ fitMode: 'open' });
    } else if (kind === 'close') {
      if (ST.blindMode && !ST.blindRevealed) ST.blindRevealed = true;
      ST.cursorEndSec = bounds.closeEnd;
      renderCenterBar();
      renderFrame({ fitMode: 'open' });
    } else if (kind === 'full') {
      if (ST.blindMode && !ST.blindRevealed) ST.blindRevealed = true;
      ST.cursorEndSec = bounds.max;
      renderCenterBar();
      renderFrame({ fitMode: 'full' });
    }
  }

  function jumpToSec(sec) {
    if (!ST.bundle) return;
    stopPlay();
    const step = C().M15_SEC;
    const target = Math.floor(sec / step) * step + step;
    ST.cursorEndSec = Math.max(ST.minCursorSec, Math.min(ST.maxCursorSec, target));
    renderFrame({ fitMode: 'open' });
  }

  function startPlay() {
    if (!ST.bundle || ST.playing) return;
    if (ST.cursorEndSec >= ST.maxCursorSec) {
      const bounds = computeCursorBounds(ST.bundle);
      ST.cursorEndSec = Math.max(bounds.min, bounds.openEnd - 10 * C().M15_SEC);
    }
    ST.playing = true;
    const ms = Math.max(90, Math.round(600 / ST.playSpeed));
    ST.playTimer = window.setInterval(() => {
      if (!ST.open || !ST.bundle || ST.cursorEndSec >= ST.maxCursorSec) { stopPlay(); return; }
      stepCursor(1);
    }, ms);
    renderTransport();
  }

  function stopPlay() {
    if (ST.playTimer) { clearInterval(ST.playTimer); ST.playTimer = 0; }
    if (ST.playing) { ST.playing = false; renderTransport(); }
  }

  function togglePlay() {
    if (ST.playing) stopPlay(); else startPlay();
  }

  // ==================== Rendering ====================
  function buildSkeletonHtml() {
    return `
      <header class="trp-top" id="trpTopBar"></header>
      <div class="trp-body" id="trpBody">
        <aside class="trp-left" id="trpLeft">
          <div class="trp-left-head" id="trpLeftHead"></div>
          <div class="trp-list" id="trpTradeList"></div>
        </aside>
        <main class="trp-center" id="trpCenter">
          <div class="trp-bar" id="trpCenterBar"></div>
          <div class="trp-info-strip" id="trpInfoStrip" hidden></div>
          <div class="trp-warn-strip" id="trpWarnStrip" hidden></div>
          <div class="trp-mob-tabs" id="trpMobTabs"></div>
          <section class="trp-arena layout-${ST.layout}" id="trpArena">
            ${C().TF_LIST.map(tf => `
              <div class="trp-pane ${ST.mobileTf === tf ? 'is-mob-active' : ''}" data-tf="${tf}">
                <div class="trp-pane-head">
                  <span class="trp-tf-badge tf-${tf}">${tf} ${tf === '4H' ? '趋势背景' : tf === '1H' ? '结构中继' : '执行周期'}</span>
                  <span class="trp-hud" id="trpHud_${tf}"></span>
                  <button type="button" class="trp-btn xs" data-focus-tf="${tf}" title="放大/还原该周期 (快捷键 ${tf === '4H' ? '1' : tf === '1H' ? '2' : '3'})">⤢</button>
                </div>
                <div class="trp-chart-wrap">
                  <div class="dist-tag trp-dist-tag" id="trpDist_${tf}" aria-hidden="true"></div>
                  <div class="trp-chart-host" id="trpChart_${tf}"></div>
                </div>
              </div>
            `).join('')}
            <div class="trp-overlay" id="trpOverlay" hidden></div>
          </section>
          <footer class="trp-transport" id="trpTransport"></footer>
        </main>
        <aside class="trp-right" id="trpRight">
          <div class="trp-rtabs" id="trpRightTabs">
            <button type="button" class="trp-rtab ${ST.rightTab === 'logic' ? 'active' : ''}" data-rtab="logic">逻辑标注</button>
            <button type="button" class="trp-rtab ${ST.rightTab === 'detail' ? 'active' : ''}" data-rtab="detail">明细与病理</button>
          </div>
          <div class="trp-rbody" id="trpRightBody"></div>
        </aside>
      </div>
      <div class="trp-profile" id="trpProfileView" hidden></div>
      <input type="file" id="trpFileInput" accept=".xlsx,.csv,.json" hidden>
      <input type="file" id="trpKlineCsvInput" accept=".csv" hidden>
      <input type="file" id="trpAnnImportInput" accept=".json" hidden>
    `;
  }

  function renderTopBar() {
    const el = document.getElementById('trpTopBar');
    if (!el) return;
    const revCount = [...ST.annotations.keys()].filter(isAnnotated).length;
    el.innerHTML = `
      <div class="trp-brand">
        <span class="trp-logo">员</span>
        <span>交易员三周期回放</span>
      </div>
      <div class="trp-ds-tabs">
        ${ST.datasets.map(d => `
          <button type="button" class="trp-ds-tab ${ST.activeDs === d.id ? 'active' : ''}" data-ds="${esc(d.id)}" title="${esc(d.period || '')}">
            <span>${esc(d.label)}</span><span class="cnt">${esc(d.badge || d.tradeCount)}</span>
          </button>
        `).join('')}
        ${ST.datasets.length > 1 ? `<button type="button" class="trp-ds-tab ${ST.activeDs === '__ALL__' ? 'active' : ''}" data-ds="__ALL__"><span>全部</span><span class="cnt">${ST.trades.length}</span></button>` : ''}
      </div>
      <div class="trp-spacer"></div>
      <button type="button" class="trp-btn" data-act="toggleLeft" title="收起/展开左侧交易列表">${ST.leftCollapsed ? '☰ 列表' : '◧ 列表'}</button>
      <button type="button" class="trp-btn" data-act="toggleRight" title="收起/展开右侧逻辑标注">${ST.rightCollapsed ? '◨ 标注' : '◨ 标注'}</button>
      <button type="button" class="trp-btn ${ST.view === 'profile' ? 'active' : ''}" data-act="toggleProfile">📊 画像统计${revCount ? ` (${revCount})` : ''}</button>
      <button type="button" class="trp-btn" data-act="importFile" title="导入新的 .xlsx / .csv / .json 交易记录表">📂 导入表格</button>
      <button type="button" class="trp-btn" data-act="close" title="关闭工作台 (Esc)">✕ 关闭</button>
    `;
  }

  function renderLeftHead() {
    const el = document.getElementById('trpLeftHead');
    if (!el) return;
    const ds = ST.datasets.find(d => d.id === ST.activeDs);
    const scope = ST.trades.filter(t => ST.activeDs === '__ALL__' || t.ds === ST.activeDs);
    const cats = [...new Set(scope.map(t => t.cat).filter(Boolean))];
    const legCnt = scope.filter(t => t.legs && t.legs.length).length;
    const rawOrdSum = scope.reduce((s, t) => s + (t.rawOrderCount || 0), 0);
    const f = ST.filters;
    const extraCount = (cats.length > 1 ? 1 : 0) + (legCnt > 0 ? 1 : 0);
    el.innerHTML = `
      ${ds?.note ? `<div class="trp-ds-note">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;flex-wrap:wrap;margin-bottom:2px">
          <b>${esc(ds.period || '')}</b>
          ${legCnt > 0 ? `<span class="trp-pill accent">${legCnt}/${scope.length} 含逐腿${rawOrdSum > legCnt ? ` · ${rawOrdSum.toLocaleString('en-US')}单` : ''}</span>` : ''}
        </div>
        <div>${esc(ds.note)}</div>
      </div>` : ''}
      <input type="search" class="trp-search" id="trpSearch" value="${esc(f.query)}" placeholder="搜品种 / 序号 / 平仓原因 / 笔记…">
      <div class="trp-fgrid">
        <select class="trp-sel" data-filter="side">
          <option value="">全部方向</option>
          <option value="1" ${f.side === '1' ? 'selected' : ''}>仅做多</option>
          <option value="-1" ${f.side === '-1' ? 'selected' : ''}>仅做空</option>
        </select>
        <select class="trp-sel" data-filter="outcome">
          <option value="">全部盈亏</option>
          <option value="win" ${f.outcome === 'win' ? 'selected' : ''}>仅盈利单</option>
          <option value="loss" ${f.outcome === 'loss' ? 'selected' : ''}>仅亏损单</option>
        </select>
        <select class="trp-sel" data-filter="dur">
          <option value="">全部持仓时长</option>
          <option value="scalp" ${f.dur === 'scalp' ? 'selected' : ''}>超短 (&lt;1小时)</option>
          <option value="intraday" ${f.dur === 'intraday' ? 'selected' : ''}>日内 (1~24小时)</option>
          <option value="swing" ${f.dur === 'swing' ? 'selected' : ''}>波段 (&gt;24小时)</option>
        </select>
        <select class="trp-sel" data-filter="ann">
          <option value="">全部标注态</option>
          <option value="unreviewed" ${f.ann === 'unreviewed' ? 'selected' : ''}>未标注</option>
          <option value="reviewed" ${f.ann === 'reviewed' ? 'selected' : ''}>已标注</option>
          <option value="star" ${f.ann === 'star' ? 'selected' : ''}>★ 核心样本</option>
          <option value="doubt" ${f.ann === 'doubt' ? 'selected' : ''}>看不懂/存疑</option>
        </select>
        ${legCnt > 0 ? `
          <select class="trp-sel" data-filter="legs">
            <option value="">全部明细粒度</option>
            <option value="with" ${f.legs === 'with' ? 'selected' : ''}>仅看含逐腿明细 (${legCnt})</option>
            <option value="without" ${f.legs === 'without' ? 'selected' : ''}>仅看仓位汇总 (${scope.length - legCnt})</option>
          </select>
        ` : ''}
        ${cats.length > 1 ? `
          <select class="trp-sel" data-filter="cat">
            <option value="">全部资产类别</option>
            ${cats.map(c => `<option value="${esc(c)}" ${f.cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
          </select>
        ` : ''}
        <select class="trp-sel" data-filter="sort" style="${extraCount % 2 === 0 ? 'grid-column:1 / -1' : ''}">
          <option value="seq_asc" ${f.sort === 'seq_asc' ? 'selected' : ''}>按时间升序</option>
          <option value="seq_desc" ${f.sort === 'seq_desc' ? 'selected' : ''}>按时间降序</option>
          <option value="pnl_desc" ${f.sort === 'pnl_desc' ? 'selected' : ''}>按盈利额从高到低</option>
          <option value="pnl_asc" ${f.sort === 'pnl_asc' ? 'selected' : ''}>按亏损额从大到小</option>
          <option value="roi_desc" ${f.sort === 'roi_desc' ? 'selected' : ''}>按收益率从高到低</option>
          <option value="hold_desc" ${f.sort === 'hold_desc' ? 'selected' : ''}>按持仓时长降序</option>
        </select>
      </div>
      <div class="trp-list-meta" id="trpListMeta"></div>
    `;
  }

  function renderTradeList() {
    const box = document.getElementById('trpTradeList');
    const meta = document.getElementById('trpListMeta');
    if (!box) return;
    const arr = computeFilteredTrades();
    if (meta) {
      const rev = arr.filter(t => isAnnotated(t.id)).length;
      const withLeg = arr.filter(t => t.legs && t.legs.length).length;
      meta.innerHTML = `<span>匹配 ${arr.length} 笔${withLeg ? ` (${withLeg}含逐腿)` : ''}</span><span>已标注 ${rev} 笔</span>`;
    }
    if (!arr.length) {
      box.innerHTML = `<div class="trp-muted" style="padding:20px 10px;text-align:center;font-size:12px">当前筛选条件下暂无交易记录</div>`;
      return;
    }
    const slice = arr.slice(0, ST.listLimit);
    const maskPnl = ST.blindMode;
    box.innerHTML = slice.map(t => {
      const ann = getAnn(t.id);
      const active = t.id === ST.selectedId;
      const badge = ann.rating === 'star' ? '★' : ann.rating === 'noise' ? '✕' : isAnnotated(t.id) ? '✓' : '';
      const hasInv = (t.anomalies || []).includes('inverted_time');
      const pnlCell = maskPnl && !(active && ST.blindRevealed)
        ? `<span class="trp-muted" style="font-size:11px">盲看中</span>`
        : `<span class="${(t.pnl ?? 0) >= 0 ? 'trp-up' : 'trp-dn'}" style="font-weight:700;font-size:11.5px">${t.roi != null ? fmtPct(t.roi, true, 1) : fmtU(t.pnl)}</span>`;
      const legPill = t.legs?.length
        ? (t.rawOrderCount > t.legs.length
            ? `<span class="trp-pill accent" title="含 ${t.legs.length} 个执行波次 / ${t.rawOrderCount} 笔原始委托">${t.legs.length}波/${t.rawOrderCount}单</span>`
            : `<span class="trp-pill accent">${t.legs.length}腿</span>`)
        : '';
      return `
        <button type="button" class="trp-item ${active ? 'active' : ''}" data-trade="${esc(t.id)}">
          <div class="trp-it-r1">
            <span class="trp-it-sym">
              <span class="trp-side ${t.side === 1 ? 'long' : 'short'}">${t.side === 1 ? '多' : '空'}</span>
              <span>#${t.seq} ${esc(t.sym)}</span>
              ${t.lev ? `<span class="trp-muted" style="font-weight:400;font-size:11px">${t.lev}x</span>` : ''}
            </span>
            ${pnlCell}
          </div>
          <div class="trp-it-r2">
            <span class="trp-it-sub">
              <span>${C().fmtBjt(t.openSec).slice(2, 16)}</span>
              <span>· ${t.isOpen ? '持仓中' : fmtHold(t.holdMin)}</span>
              ${legPill}
              ${hasInv ? `<span class="trp-pill warn">时序异常</span>` : ''}
            </span>
            ${badge ? `<span class="${ann.rating === 'star' ? 'trp-warn-txt' : 'trp-up'}" style="font-size:11.5px">${badge}</span>` : ''}
          </div>
        </button>
      `;
    }).join('') + (arr.length > ST.listLimit
      ? `<button type="button" class="trp-btn" style="justify-content:center;margin-top:4px" data-act="moreList">加载更多（剩余 ${arr.length - ST.listLimit} 笔）</button>`
      : '');
  }

  function formatDriftBanner(drift, tr, showExit) {
    if (!drift || !drift.isWeightedAvg || !tr) return null;
    if (showExit) return drift.summary;
    if (drift.firstLegPx != null) {
      return `首开成交价 ${fmtPx(drift.firstLegPx, ST.precision)}（落于首根K线内），因盘中含多笔加仓，全仓加权均价为 ${fmtPx(tr.openPx, ST.precision)}（蓝线为全仓均价；盲看中已遮蔽后续加仓细节）`;
    }
    return `首开柱区间 ${fmtPx(drift.openBar.low, ST.precision)} ~ ${fmtPx(drift.openBar.high, ST.precision)}，记录价 ${fmtPx(tr.openPx, ST.precision)} 属交易所「首次开仓时间 + 全仓加权均价」口径（蓝线为开仓均价；盲看中已隐藏盘中极值，揭晓后可查看补仓/加仓方向）`;
  }

  function renderCenterBar() {
    const bar = document.getElementById('trpCenterBar');
    const infoEl = document.getElementById('trpInfoStrip');
    const warnEl = document.getElementById('trpWarnStrip');
    const mobTabs = document.getElementById('trpMobTabs');
    if (!bar) return;
    const tr = ST.tradeMap.get(ST.selectedId);
    const showExit = !ST.blindMode || ST.blindRevealed;
    const drift = getActiveDrift();
    const srcTxt = ST.bundle ? (ST.bundle.sources['15m'] || ST.bundle.sources['1H'] || ST.bundle.sources['4H'] || '—') : '';
    const basisTxt = drift?.isWeightedAvg
      ? ''
      : (ST.bundle?.basisPct != null ? ` · 价差 ${ST.bundle.basisPct >= 0 ? '+' : ''}${ST.bundle.basisPct}%` : '');
    const driftPill = drift?.isWeightedAvg
      ? `<span class="trp-pill accent" title="${esc(formatDriftBanner(drift, tr, showExit) || '')}">ℹ ${esc(showExit ? drift.label : '全仓加权均价')}</span>`
      : '';

    bar.innerHTML = `
      <div class="trp-trade-title">
        ${tr ? `
          <span class="trp-side ${tr.side === 1 ? 'long' : 'short'}">${tr.side === 1 ? '做多' : '做空'}</span>
          <span>${esc(tr.sym)}</span>
          ${tr.lev ? `<span class="trp-pill">${tr.lev}x</span>` : ''}
          <span class="trp-muted" style="font-weight:400;font-size:11.5px">#${tr.seq} · ${esc(tr.trader)}</span>
          ${showExit && tr.pnl != null ? `<span class="trp-pill ${tr.pnl >= 0 ? 'up' : 'dn'}">${fmtU(tr.pnl)} ${tr.roi != null ? `(${fmtPct(tr.roi, true, 1)})` : ''}</span>` : ''}
        ` : '<span>请从左侧选择一笔交易</span>'}
      </div>
      ${srcTxt ? `<span class="trp-pill" title="历史行情来源与开仓价差校验">${esc(srcTxt)}${basisTxt}</span>` : ''}
      ${driftPill}
      <div class="trp-spacer"></div>
      <button type="button" class="trp-btn ${ST.blindMode ? (ST.blindRevealed ? 'up' : 'warn') : ''}" data-act="toggleBlind" title="盲看模式：遮蔽平仓与盈亏，先独立判断开单逻辑 (快捷键 B)">
        ${ST.blindMode ? (ST.blindRevealed ? '👁 盲看·已揭晓' : '👁 盲看推理中') : '👁 盲看:关'}
      </button>
      ${ST.blindMode && !ST.blindRevealed && ST.bundle ? `<button type="button" class="trp-btn primary" data-act="revealNow">揭晓结果</button>` : ''}
      <div class="trp-seg" title="三周期同屏布局切换">
        <button type="button" class="${ST.layout === 'grid21' && !ST.focusTf ? 'active' : ''}" data-layout="grid21">上2下1</button>
        <button type="button" class="${ST.layout === 'cols3' && !ST.focusTf ? 'active' : ''}" data-layout="cols3">三列</button>
      </div>
      <button type="button" class="trp-btn xs ${ST.maOn ? 'active' : ''}" data-act="toggleMa">MA</button>
      <input class="trp-ma-inp" id="trpMaInput" value="${esc(ST.maStr)}" title="均线周期（逗号分隔，回车生效）">
      <button type="button" class="trp-btn xs ${ST.volOn ? 'active' : ''}" data-act="toggleVol">量</button>
      <button type="button" class="trp-btn xs ${ST.macdOn ? 'active' : ''}" data-act="toggleMacd">MACD</button>
      <button type="button" class="trp-btn xs ${ST.refLineMode ? 'warn' : ''}" id="trpRefBtn" data-act="toggleRefLine" title="在图上单击放置三图同步的水平结构参考线 (快捷键 H)">― 参考线</button>
      ${(ST.userRefLines.get(ST.selectedId)?.length || 0) > 0 ? `<button type="button" class="trp-btn xs" data-act="clearRefLines">清参考线</button>` : ''}
      <button type="button" class="trp-btn xs" data-act="prevTrade" title="上一笔 ([)">◀ 上笔</button>
      <button type="button" class="trp-btn xs" data-act="nextTrade" title="下一笔 (])">下笔 ▶</button>
    `;

    if (infoEl) {
      const driftMsg = formatDriftBanner(drift, tr, showExit);
      if (driftMsg) {
        infoEl.hidden = false;
        infoEl.innerHTML = `<span>ℹ <b>汇总均价偏移：</b>${esc(driftMsg)}</span>`;
      } else {
        infoEl.hidden = true;
      }
    }

    if (warnEl) {
      const rawWarns = ST.bundle?.warnings || [];
      const warns = drift?.isWeightedAvg
        ? rawWarns.filter(w => !/异所替代源或合约基差/.test(w))
        : rawWarns;
      if (warns.length) {
        warnEl.hidden = false;
        warnEl.innerHTML = warns.map(w => `<span>⚠ ${esc(w)}</span>`).join('');
      } else {
        warnEl.hidden = true;
      }
    }

    if (mobTabs) {
      mobTabs.innerHTML = C().TF_LIST.map(tf =>
        `<button type="button" class="trp-btn xs ${ST.mobileTf === tf ? 'primary' : ''}" data-mob-tf="${tf}" style="flex:1;justify-content:center">${tf}</button>`
      ).join('');
    }
  }

  function syncRefModeUi() {
    const btn = document.getElementById('trpRefBtn');
    if (btn) btn.classList.toggle('warn', ST.refLineMode);
    for (const tf of C().TF_LIST) {
      document.getElementById(`trpChart_${tf}`)?.classList.toggle('picking-ref', ST.refLineMode);
    }
  }

  function syncArenaLayout() {
    const arena = document.getElementById('trpArena');
    if (!arena) return;
    arena.className = `trp-arena layout-${ST.layout}${ST.focusTf ? ' has-focus' : ''}`;
    arena.querySelectorAll('.trp-pane').forEach(p => {
      const tf = p.dataset.tf;
      p.classList.toggle('is-focused', ST.focusTf === tf);
      p.classList.toggle('is-mob-active', ST.mobileTf === tf);
      const fbtn = p.querySelector('[data-focus-tf]');
      if (fbtn) fbtn.textContent = ST.focusTf === tf ? '⤡' : '⤢';
    });
  }

  function renderOverlay() {
    const ov = document.getElementById('trpOverlay');
    if (!ov) return;
    if (ST.loadingKline) {
      ov.hidden = false;
      ov.innerHTML = `<div class="trp-spinner"></div><div style="font-size:13px">${esc(ST.loadMsg)}</div>`;
      return;
    }
    if (ST.loadError) {
      ov.hidden = false;
      ov.innerHTML = `
        <div class="trp-err-box">
          <div style="font-weight:700;font-size:13.5px" class="trp-warn-txt">历史 K 线拉取失败</div>
          <div style="font-size:12px;line-height:1.6;color:#9eb0c9">${esc(ST.loadError)}</div>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:4px">
            <button type="button" class="trp-btn primary" data-act="retryFetch">重试拉取</button>
            <button type="button" class="trp-btn" data-act="importKlineCsv">导入本地 15m CSV</button>
            <button type="button" class="trp-btn" data-act="nextTrade">跳至下一笔 ▶</button>
          </div>
        </div>`;
      return;
    }
    if (!ST.selectedId) {
      ov.hidden = false;
      ov.innerHTML = `<div class="trp-muted" style="font-size:13px">请在左侧选择一笔交易，或点击右上角「导入表格」加载 .xlsx / .csv</div>`;
      return;
    }
    ov.hidden = true;
  }

  function renderTransport() {
    const el = document.getElementById('trpTransport');
    if (!el) return;
    const tr = ST.tradeMap.get(ST.selectedId);
    if (!tr || !ST.bundle) {
      el.innerHTML = `<div class="trp-muted" style="font-size:11.5px">等待加载交易 K 线…</div>`;
      return;
    }
    const showExit = !ST.blindMode || ST.blindRevealed;
    const live = C().computeLiveState(tr, ST.lastFrame, ST.cursorEndSec, ST.blindMode && !ST.blindRevealed);
    const min = ST.minCursorSec, max = Math.max(min + C().M15_SEC, ST.maxCursorSec);
    const pctPos = sec => Math.max(0, Math.min(100, ((sec - min) / (max - min)) * 100));
    const bounds = computeCursorBounds(ST.bundle);

    const ticks = [`<span class="trp-tick open" style="left:${pctPos(bounds.openEnd)}%" title="开仓点"></span>`];
    for (const leg of (tr.legs || [])) {
      if (leg.act === 'close' && !showExit) continue;
      ticks.push(`<span class="trp-tick ${leg.act === 'close' ? 'leg-close' : 'leg-open'}" style="left:${pctPos(leg.sec)}%" title="${esc(leg.actLabel)}"></span>`);
    }
    if (!tr.isOpen && showExit) {
      ticks.push(`<span class="trp-tick close" style="left:${pctPos(bounds.closeEnd)}%" title="平仓点"></span>`);
    }

    const phaseTxt = live.phase === 'pre'
      ? `开仓前 ${live.barFromOpen} 根`
      : live.phase === 'holding'
        ? `持仓第 +${live.barFromOpen} 根`
        : (showExit ? `平仓后 +${live.barFromClose} 根` : `开仓后 +${live.barFromOpen} 根`);

    const pnlHtml = live.revealedOpen && live.movePct != null
      ? `<span class="${live.movePct >= 0 ? 'trp-up' : 'trp-dn'}">价差 ${fmtPct(live.movePct, true, 2)}${live.estRoiPct != null ? ` · 约${fmtPct(live.estRoiPct, true, 1)}` : ''}</span>`
      : `<span class="trp-muted">未开仓</span>`;

    el.innerHTML = `
      <div class="trp-tr-row">
        <button type="button" class="trp-btn xs" data-jump="pre10" title="跳至开仓前 10 根">⏮ 开前10</button>
        <button type="button" class="trp-btn xs" data-step="-4" title="快退 4 根 (Shift+←)">⏪</button>
        <button type="button" class="trp-btn xs" data-step="-1" title="回退 1 根 (←)">◀</button>
        <button type="button" class="trp-btn xs ${ST.playing ? 'warn' : 'primary'}" data-act="togglePlay" title="自动播放/暂停 (Space)">${ST.playing ? '⏸ 暂停' : '▶ 播放'}</button>
        <button type="button" class="trp-btn xs" data-step="1" title="前进 1 根 (→)">▶</button>
        <button type="button" class="trp-btn xs" data-step="4" title="快进 4 根 (Shift+→)">⏩</button>
        <div class="trp-seg" title="每次步进粒度">
          ${['15m', '1H', '4H'].map(tf => `<button type="button" class="${ST.stepTf === tf ? 'active' : ''}" data-step-tf="${tf}">${tf}</button>`).join('')}
        </div>
        <div class="trp-seg" title="播放倍速">
          ${[0.5, 1, 2, 5].map(sp => `<button type="button" class="${ST.playSpeed === sp ? 'active' : ''}" data-speed="${sp}">${sp}x</button>`).join('')}
        </div>
        <div class="trp-spacer"></div>
        <button type="button" class="trp-btn xs" data-jump="open" title="跳至开仓点 (O)">🎯 开仓</button>
        ${!tr.isOpen ? `<button type="button" class="trp-btn xs" data-jump="close" title="跳至平仓点 (C)">🏁 平仓</button>` : ''}
        <button type="button" class="trp-btn xs" data-jump="full" title="展开全部区间（含平仓后 200 根）">🔭 全段(+200)</button>
      </div>
      <div class="trp-scrub-wrap">
        <div class="trp-scrub-track">
          <div class="trp-ticks">${ticks.join('')}</div>
          <input type="range" class="trp-scrub" id="trpScrubber" min="${min}" max="${max}" step="${C().M15_SEC}" value="${ST.cursorEndSec}">
        </div>
        <div class="trp-cursor-readout">
          <span>${C().fmtBjt(ST.cursorEndSec)}</span>
          <span class="trp-pill">${phaseTxt}</span>
          ${pnlHtml}
        </div>
      </div>
    `;
  }

  function renderRightDrawer() {
    const body = document.getElementById('trpRightBody');
    const tabs = document.getElementById('trpRightTabs');
    if (!body) return;
    if (tabs) {
      tabs.querySelectorAll('.trp-rtab').forEach(b => b.classList.toggle('active', b.dataset.rtab === ST.rightTab));
    }
    const tr = ST.tradeMap.get(ST.selectedId);
    if (!tr) {
      body.innerHTML = `<div class="trp-muted" style="padding:18px;text-align:center;font-size:12px">选择交易后可在此标注开单逻辑与查看量化病理</div>`;
      return;
    }
    const showExit = !ST.blindMode || ST.blindRevealed;
    const ann = getAnn(tr.id);

    if (ST.rightTab === 'logic') {
      const allEntryTags = [...new Set([...C().DEFAULT_ENTRY_TAGS, ...ST.customEntryTags, ...(ann.entryTags || [])])];
      body.innerHTML = `
        ${ST.blindMode && !ST.blindRevealed ? `
          <div class="trp-blind-box">
            <div><b>👁 盲看推理模式已开启</b></div>
            <div style="font-size:11.5px;line-height:1.5;opacity:.9">平仓点、盈亏金额与平仓原因已遮蔽。请先结合左侧 <b>4H / 1H / 15m</b> 三周期图表推断交易员开单逻辑并勾选下方标签，再点揭晓对照！</div>
            <button type="button" class="trp-btn primary" style="justify-content:center" data-act="revealNow">🔓 揭晓平仓与真实盈亏</button>
          </div>
        ` : ''}

        <div class="trp-card">
          <h4><span>推断主触发周期</span><span class="trp-muted" style="font-weight:400;font-size:10.5px">单选</span></h4>
          <div class="trp-chips">
            ${C().PRIMARY_TF_OPTIONS.map(tf => `<button type="button" class="trp-chip ${ann.primaryTf === tf ? 'active' : ''}" data-ann-tf="${esc(tf)}">${esc(tf)}</button>`).join('')}
          </div>
        </div>

        <div class="trp-card">
          <h4><span>开单逻辑标签</span><span class="trp-muted" style="font-weight:400;font-size:10.5px">可多选</span></h4>
          <div class="trp-chips">
            ${allEntryTags.map(tag => `<button type="button" class="trp-chip ${(ann.entryTags || []).includes(tag) ? 'active' : ''}" data-ann-entry="${esc(tag)}">${esc(tag)}</button>`).join('')}
          </div>
          <div class="trp-add-tag-row">
            <input type="text" id="trpCustomTagInp" placeholder="添加自定义开单逻辑标签…">
            <button type="button" class="trp-btn xs" data-act="addCustomTag">+ 添加</button>
          </div>
        </div>

        <div class="trp-card">
          <h4><span>出场形态评估</span><span class="trp-muted" style="font-weight:400;font-size:10.5px">${showExit ? '可多选' : '揭晓后评估'}</span></h4>
          <div class="trp-chips">
            ${C().DEFAULT_EXIT_TAGS.map(tag => `<button type="button" class="trp-chip ${(ann.exitTags || []).includes(tag) ? 'active-exit' : ''}" data-ann-exit="${esc(tag)}">${esc(tag)}</button>`).join('')}
          </div>
        </div>

        <div class="trp-card">
          <h4><span>样本价值评级</span></h4>
          <div class="trp-chips">
            ${C().RATING_OPTIONS.map(r => {
              const cls = ann.rating === r.id ? (r.id === 'star' ? 'active-star' : r.id === 'noise' ? 'active-noise' : 'active') : '';
              return `<button type="button" class="trp-chip ${cls}" data-ann-rate="${r.id}">${r.label}</button>`;
            }).join('')}
          </div>
        </div>

        <div class="trp-card">
          <h4><span>人工拆解笔记</span><span class="trp-muted" style="font-weight:400;font-size:10.5px">自动保存在本机</span></h4>
          <textarea class="trp-textarea" id="trpAnnNote" placeholder="记录你从 4H/1H/15m 观察到的结构、入场触发信号、止损/加仓推理…">${esc(ann.note || '')}</textarea>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="trp-btn xs primary" data-act="saveToQbank" title="将本笔交易与15m K线转存至实盘/题库工作台">📥 转存实盘题库</button>
            <button type="button" class="trp-btn xs" data-act="copyTradeMd">📋 复制本笔 MD</button>
          </div>
        </div>
      `;
      return;
    }

    // Tab 2: 明细与病理
    const p = ST.pathology;
    const drift = getActiveDrift();
    const driftMsg = formatDriftBanner(drift, tr, showExit);
    const conc = C().findConcurrentTrades(tr, ST.trades);
    const adj = C().findAdjacentSameSymbol(tr, ST.trades);
    const anomalies = tr.anomalies || [];

    const preRows = p?.preContext
      ? C().TF_LIST.map(tf => {
          const ctx = p.preContext[tf];
          if (!ctx) return '';
          const m20 = ctx.maDev[20] != null ? `MA20 ${ctx.maDev[20] >= 0 ? '+' : ''}${ctx.maDev[20]}%` : '';
          const m60 = ctx.maDev[60] != null ? `MA60 ${ctx.maDev[60] >= 0 ? '+' : ''}${ctx.maDev[60]}%` : '';
          const atr = ctx.atr14Pct != null ? `ATR ${ctx.atr14Pct}%` : '';
          return `<div style="font-size:11px;display:flex;justify-content:space-between;gap:6px;padding:3px 0;border-bottom:1px dashed rgba(148,163,184,.16)">
            <b>${tf}</b>
            <span>200根分位 <b>${ctx.posPct}%</b></span>
            <span class="trp-muted">${[m20, m60, atr].filter(Boolean).join(' · ')}</span>
          </div>`;
        }).join('')
      : '<div class="trp-muted" style="font-size:11.5px">等待 K 线加载…</div>';

    const ordTypeTag = t => t === 'MARKET' || t === 'M' ? '市' : t === 'LIMIT' || t === 'L' ? '限' : t === 'MIXED' ? '混' : '';
    const legsHeaderTitle = tr.rawOrderCount > (tr.legs?.length || 0)
      ? `逐腿执行明细 (${tr.legs.length} 波 / ${tr.rawOrderCount} 笔)`
      : `逐腿执行明细 (${tr.legs?.length || 0} 条)`;

    body.innerHTML = `
      <div class="trp-card">
        <h4><span>成交基础档案</span><span class="trp-pill">${esc(tr.ex.toUpperCase())} · ${esc(tr.cat)}</span></h4>
        <div class="trp-kpis">
          <div class="trp-kpi"><span>开仓时间 (UTC+8)</span><b style="font-size:11px">${C().fmtBjt(tr.openSec, true)}</b></div>
          <div class="trp-kpi"><span>平仓时间 (UTC+8)</span><b style="font-size:11px">${showExit ? (tr.isOpen ? '持仓中' : C().fmtBjt(tr.closeSec, true)) : '盲看已隐藏'}</b></div>
          <div class="trp-kpi"><span>${drift?.isWeightedAvg ? '全仓开仓均价' : '开仓均价'}</span><b>${fmtPx(tr.openPx, ST.precision)}</b></div>
          <div class="trp-kpi"><span>${drift?.firstLegPx != null ? '首开成交价' : '平仓均价'}</span><b>${drift?.firstLegPx != null ? fmtPx(drift.firstLegPx, ST.precision) : (showExit ? fmtPx(tr.closePx, ST.precision) : '—')}</b></div>
          ${drift?.firstLegPx != null ? `<div class="trp-kpi"><span>平仓均价</span><b>${showExit ? fmtPx(tr.closePx, ST.precision) : '—'}</b></div>` : ''}
          <div class="trp-kpi"><span>杠杆 / 保证金</span><b>${tr.lev ? tr.lev + 'x' : '—'} / ${tr.margin != null ? fmtU(tr.margin, false) : '—'}</b></div>
          <div class="trp-kpi" style="${drift?.firstLegPx != null ? 'grid-column:1 / -1' : ''}"><span>已实现盈亏</span><b class="${showExit ? ((tr.pnl ?? 0) >= 0 ? 'trp-up' : 'trp-dn') : ''}">${showExit ? `${fmtU(tr.pnl)} (${fmtPct(tr.roi, true, 1)})` : '盲看已隐藏'}</b></div>
        </div>
        ${driftMsg ? `<div class="trp-drift-box"><b>ℹ ${esc(showExit ? drift.label : '汇总均价说明')}：</b>${esc(driftMsg)}</div>` : ''}
        ${showExit && tr.exitReason ? `<div style="font-size:11.5px;background:rgba(59,130,246,.1);border:1px solid rgba(59,130,246,.28);border-radius:6px;padding:6px 8px"><b>官方平仓原因：</b>${esc(tr.exitReason)}${tr.exitCode ? ` <span class="trp-muted">(${esc(tr.exitCode)})</span>` : ''}</div>` : ''}
        ${Number.isFinite(tr.initStop) ? `<div style="font-size:11.5px" class="trp-muted">初始止损：<b>${fmtPx(tr.initStop, ST.precision)}</b>${showExit && Number.isFinite(tr.finalStop) ? ` → 最终止损：<b>${fmtPx(tr.finalStop, ST.precision)}</b>` : ''}</div>` : ''}
        ${tr.closeConf || tr.legComp || anomalies.length ? `
          <div class="trp-chips">
            ${tr.closeConf ? `<span class="trp-pill ${tr.closeConf === '精确' ? 'up' : 'warn'}">平仓时间:${esc(tr.closeConf)}</span>` : ''}
            ${tr.legComp ? `<span class="trp-pill ${tr.legComp === '完整' ? 'up' : 'warn'}">逐腿:${esc(tr.legComp)}</span>` : ''}
            ${tr.rawOrderCount > 0 ? `<span class="trp-pill accent">共 ${tr.rawOrderCount} 笔委托</span>` : ''}
            ${anomalies.includes('inverted_time') ? `<span class="trp-pill warn">⚠ 原始平仓早于开仓</span>` : ''}
            ${anomalies.includes('zero_duration') ? `<span class="trp-pill">0分钟同分单</span>` : ''}
            ${tr.isOpen ? `<span class="trp-pill accent">未平仓估算</span>` : ''}
          </div>
        ` : ''}
        ${tr.note ? `<div class="trp-muted" style="font-size:11px;line-height:1.45">备注：${esc(tr.note)}</div>` : ''}
      </div>

      <div class="trp-card">
        <h4><span>开仓前 200 根量化上下文</span><span class="trp-pill up">无未来泄露</span></h4>
        ${preRows}
      </div>

      <div class="trp-card">
        <h4><span>持仓病理与平仓后追踪</span>${!showExit ? `<button type="button" class="trp-btn xs primary" data-act="revealNow">揭晓查看</button>` : ''}</h4>
        ${!showExit ? `<div class="trp-muted" style="font-size:11.5px">盲看模式下已锁定 MAE / MFE 与平仓后追踪，点击「揭晓查看」即可展示。</div>` : p ? `
          <div class="trp-kpis">
            <div class="trp-kpi"><span>盘中最大浮盈 MFE</span><b class="trp-up">+${p.mfePct}%${p.mfeRoi != null ? ` (${p.mfeRoi}%)` : ''}</b></div>
            <div class="trp-kpi"><span>盘中最大浮亏 MAE</span><b class="trp-dn">${p.maePct}%${p.maeRoi != null ? ` (${p.maeRoi}%)` : ''}</b></div>
            <div class="trp-kpi"><span>利润回吐比</span><b class="${p.givebackPct > 100 ? 'trp-dn' : ''}">${p.givebackPct != null ? (p.givebackPct > 100 ? `浮盈转亏 (${p.givebackPct}%)` : p.givebackPct + '%') : '—'}</b></div>
            <div class="trp-kpi"><span>R 倍数 (实现 / MFE / MAE)</span><b>${p.realizedR != null ? `${p.realizedR}R / ${p.mfeR}R / ${p.maeR}R` : '无止损数据'}</b></div>
          </div>
          ${p.postVerdict ? `<div class="trp-pill ${p.postVerdict.tone}" style="justify-content:center;padding:4px 8px;font-size:11.5px">${esc(p.postVerdict.text)}</div>` : ''}
          ${!tr.isOpen ? `
            <div style="font-size:11px;display:flex;flex-direction:column;gap:3px">
              ${[20, 60, 200].map(n => {
                const h = p.postHorizons[n];
                if (!h) return '';
                return `<div style="display:flex;justify-content:space-between">
                  <span class="trp-muted">平后 +${h.bars} 根(15m)</span>
                  <span>续走 <b class="trp-up">+${h.favPct}%</b> · 反转 <b class="trp-dn">${h.advPct}%</b> · 终 ${fmtPct(h.endPct, true, 1)}</span>
                </div>`;
              }).join('')}
            </div>
          ` : ''}
        ` : `<div class="trp-muted" style="font-size:11.5px">暂无 K 线病理数据</div>`}
      </div>

      ${tr.legs?.length ? `
        <div class="trp-card">
          <h4><span>${legsHeaderTitle}</span><span class="trp-muted" style="font-weight:400;font-size:10.5px">点击跳至该根</span></h4>
          ${tr.legs.map(leg => {
            const hiddenLeg = !showExit && leg.act === 'close';
            const future = leg.sec > ST.cursorEndSec;
            if (hiddenLeg) return `<div class="trp-leg-row is-future"><span>#${leg.no} 减/平仓波次${leg.n > 1 ? ` (${leg.n}笔)` : ''}</span><span class="trp-muted">盲看已隐藏</span></div>`;
            const legKey = `${tr.id}#${leg.no}`;
            const expanded = ST.expandedLegKeys.has(legKey);
            const showFull = ST.expandedSubFull.has(legKey);
            const tStart = C().fmtBjt(leg.sec).slice(5, 16);
            const tRange = leg.endSec && leg.endSec > leg.sec
              ? `${tStart}~${C().fmtBjt(leg.endSec).slice(11, 16)}`
              : tStart;
            const oTag = ordTypeTag(leg.ordType);
            const pnlBadge = leg.pnl != null && showExit
              ? `<span class="${leg.pnl >= 0 ? 'trp-up' : 'trp-dn'}">${fmtU(leg.pnl)}</span>`
              : '';
            const notionalTxt = leg.notional != null ? `<span class="trp-muted">${fmtU(leg.notional, false)}</span>` : '';
            const subs = Array.isArray(leg.subs) && leg.subs.length ? leg.subs : null;
            const visSubs = subs ? (showFull ? subs : subs.slice(0, 30)) : [];
            return `<div class="trp-leg-wrap">
              <button type="button" class="trp-leg-row ${future ? 'is-future' : ''}" data-jump-sec="${leg.sec}">
                <div class="trp-leg-meta">
                  <span><b>#${leg.no}</b> <span class="${leg.act === 'close' ? 'trp-warn-txt' : 'trp-up'}">${esc(leg.actLabel)}</span>${oTag ? ` <span class="trp-pill" style="padding:0 4px;font-size:10px">${oTag}</span>` : ''}${leg.n > 1 ? ` <span class="trp-pill accent" style="padding:0 4px;font-size:10px">${leg.n}笔</span>` : ''}</span>
                  <span class="trp-muted" style="font-size:10.5px">${tRange}${leg.qty != null ? ` · 量 ${leg.qty}` : ''}</span>
                </div>
                <div class="trp-leg-vals">
                  <b>${fmtPx(leg.px, ST.precision)}</b>
                  <span style="font-size:10.5px">${pnlBadge || notionalTxt}</span>
                </div>
              </button>
              ${subs ? `
                <button type="button" class="trp-leg-subbtn" data-toggle-subs="${esc(legKey)}">${expanded ? '▾ 收起' : '▸ 展开'} ${subs.length} 笔原始拆单</button>
                ${expanded ? `<div class="trp-subs-box">
                  ${visSubs.map(s => {
                    const [sSec, sType, sQty, sPx, sNot, sPnl] = s;
                    const pStr = leg.act === 'close' && sPnl != null && showExit
                      ? `<span class="${sPnl >= 0 ? 'trp-up' : 'trp-dn'}">${fmtU(sPnl)}</span>`
                      : (sNot != null ? `<span class="trp-muted">${fmtU(sNot, false)}</span>` : '');
                    return `<div class="trp-sub-row">
                      <span>${C().fmtBjt(sSec, true).slice(5)} [${ordTypeTag(sType)}]</span>
                      <span><b>${fmtPx(sPx, ST.precision)}</b> × ${sQty} ${pStr}</span>
                    </div>`;
                  }).join('')}
                  ${subs.length > visSubs.length ? `<button type="button" class="trp-leg-subbtn" style="margin-top:3px" data-subs-full="${esc(legKey)}">展开剩余 ${subs.length - visSubs.length} 笔（共 ${subs.length} 笔）</button>` : ''}
                </div>` : ''}
              ` : ''}
            </div>`;
          }).join('')}
        </div>
      ` : ''}

      <div class="trp-card">
        <h4><span>同品种相邻 & 同期并发 (${conc.length})</span></h4>
        <div style="display:flex;gap:5px;flex-wrap:wrap">
          ${adj.prev ? `<button type="button" class="trp-btn xs" data-trade="${esc(adj.prev.id)}">◀ 同品种上一笔 #${adj.prev.seq}</button>` : ''}
          ${adj.next ? `<button type="button" class="trp-btn xs" data-trade="${esc(adj.next.id)}">同品种下一笔 #${adj.next.seq} ▶</button>` : ''}
        </div>
        ${conc.length ? `<div style="display:flex;flex-direction:column;gap:4px;max-height:130px;overflow-y:auto">
          ${conc.slice(0, 12).map(o => `<button type="button" class="trp-leg-row" data-trade="${esc(o.id)}">
            <span><span class="trp-side ${o.side === 1 ? 'long' : 'short'}">${o.side === 1 ? '多' : '空'}</span> #${o.seq} ${esc(o.sym)}</span>
            <span class="trp-muted">${C().fmtBjt(o.openSec).slice(5, 16)}</span>
          </button>`).join('')}
        </div>` : `<div class="trp-muted" style="font-size:11px">持仓期间无其他并发仓位</div>`}
      </div>
    `;
  }

  function renderProfileView() {
    const bodyEl = document.getElementById('trpBody');
    const profEl = document.getElementById('trpProfileView');
    if (!bodyEl || !profEl) return;
    if (ST.view !== 'profile') {
      bodyEl.hidden = false;
      profEl.hidden = true;
      return;
    }
    bodyEl.hidden = true;
    profEl.hidden = false;

    const ds = ST.datasets.find(d => d.id === ST.activeDs);
    const label = ds ? ds.label : '全部交易员';
    const scopeTrades = ST.activeDs === '__ALL__' ? ST.trades : ST.trades.filter(t => t.ds === ST.activeDs);
    const prof = C().computeTraderLogicProfile(scopeTrades, ST.annotations);

    const tfEntries = Object.entries(prof.primaryTf).sort((a, b) => b[1] - a[1]);
    profEl.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
        <div>
          <h2 style="margin:0;font-size:18px">交易员逻辑画像统计 · ${esc(label)}</h2>
          <div class="trp-muted" style="font-size:12px;margin-top:3px">基于你在三周期回放中沉淀的人工逻辑标注实时聚合</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" class="trp-btn primary" data-act="copyProfileMd">📋 复制研报 MD</button>
          <button type="button" class="trp-btn" data-act="dlProfileMd">⬇ 下载 .md</button>
          <button type="button" class="trp-btn" data-act="exportAnns">⬇ 备份标注 JSON</button>
          <button type="button" class="trp-btn" data-act="importAnns">⬆ 恢复标注 JSON</button>
          <button type="button" class="trp-btn" data-act="backToReplay">← 返回三周期回放</button>
        </div>
      </div>

      <div class="trp-prof-grid">
        <div class="trp-kpi"><span>当前数据集总笔数</span><b>${prof.totalTrades}</b></div>
        <div class="trp-kpi"><span>已人工拆解标注</span><b class="trp-up">${prof.reviewed}</b></div>
        <div class="trp-kpi"><span>★ 核心样本</span><b class="trp-warn-txt">${prof.ratings.star}</b></div>
        <div class="trp-kpi"><span>☆ 普通样本</span><b>${prof.ratings.normal}</b></div>
        <div class="trp-kpi"><span>✕ 噪音 / 运气单</span><b class="trp-dn">${prof.ratings.noise}</b></div>
      </div>

      <div class="trp-card">
        <h4><span>推断主触发周期分布</span></h4>
        ${tfEntries.length ? tfEntries.map(([k, v]) => {
          const pct = prof.reviewed ? (v / prof.reviewed * 100) : 0;
          return `<div style="display:flex;align-items:center;gap:10px;font-size:12px">
            <span style="width:96px;font-weight:600">${esc(k)}</span>
            <div class="trp-bar-track"><div class="trp-bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
            <span style="width:84px;text-align:right">${v} 笔 (${pct.toFixed(0)}%)</span>
          </div>`;
        }).join('') : `<div class="trp-muted" style="font-size:12px">暂未标注任何交易；回到回放页对典型单勾选主周期与开单逻辑后，这里会自动生成画像。</div>`}
      </div>

      <div class="trp-card">
        <h4><span>开单逻辑胜率与盈亏归因</span></h4>
        ${prof.entryTags.length ? `
          <table class="trp-table">
            <thead><tr><th>开单逻辑标签</th><th>笔数</th><th>胜率</th><th>平均收益率</th><th>合计盈亏</th><th>平均持仓</th></tr></thead>
            <tbody>
              ${prof.entryTags.map(r => `<tr>
                <td><b>${esc(r.tag)}</b></td>
                <td>${r.n}</td>
                <td>${r.winRate != null ? r.winRate + '%' : '—'}</td>
                <td class="${(r.avgRoi ?? 0) >= 0 ? 'trp-up' : 'trp-dn'}">${r.avgRoi != null ? fmtPct(r.avgRoi, true, 1) : '—'}</td>
                <td class="${r.pnlSum >= 0 ? 'trp-up' : 'trp-dn'}">${fmtU(r.pnlSum)}</td>
                <td>${r.avgHoldMin != null ? fmtHold(r.avgHoldMin) : '—'}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        ` : `<div class="trp-muted" style="font-size:12px">暂无开单逻辑统计</div>`}
      </div>

      <div class="trp-card">
        <h4><span>出场形态分布</span></h4>
        ${prof.exitTags.length ? `
          <table class="trp-table">
            <thead><tr><th>出场评估标签</th><th>笔数</th><th>胜率</th><th>平均收益率</th><th>合计盈亏</th></tr></thead>
            <tbody>
              ${prof.exitTags.map(r => `<tr>
                <td><b>${esc(r.tag)}</b></td>
                <td>${r.n}</td>
                <td>${r.winRate != null ? r.winRate + '%' : '—'}</td>
                <td class="${(r.avgRoi ?? 0) >= 0 ? 'trp-up' : 'trp-dn'}">${r.avgRoi != null ? fmtPct(r.avgRoi, true, 1) : '—'}</td>
                <td class="${r.pnlSum >= 0 ? 'trp-up' : 'trp-dn'}">${fmtU(r.pnlSum)}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        ` : `<div class="trp-muted" style="font-size:12px">暂无出场评估统计</div>`}
      </div>
    `;
  }

  function renderAllShell() {
    renderTopBar();
    document.getElementById('trpLeft')?.classList.toggle('collapsed', ST.leftCollapsed);
    document.getElementById('trpRight')?.classList.toggle('collapsed', ST.rightCollapsed);
    renderLeftHead();
    renderTradeList();
    renderCenterBar();
    syncArenaLayout();
    renderOverlay();
    renderTransport();
    renderRightDrawer();
    renderProfileView();
  }

  // ==================== Actions: Export / Import / QBank ====================
  function copyText(text, okMsg) {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => root.showToast?.(okMsg, 'ok', 1800)).catch(() => {});
    } else {
      root.showToast?.(okMsg, 'info', 1800);
    }
  }

  function downloadFile(content, filename, mime = 'text/plain;charset=utf-8') {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 400);
  }

  async function handleSaveToQbank() {
    const tr = ST.tradeMap.get(ST.selectedId);
    if (!tr || !ST.bundle?.bars15m?.length) {
      root.showToast?.('⚠ 请先等待 15m K 线加载完成后再转存到实盘题库', 'warn', 2400);
      return;
    }
    try {
      await root.LazyFeatures?.ensure('qbank');
      if (typeof root.QBankUI?.importExternalCase !== 'function') {
        root.showToast?.('⚠ 当前题库模块暂未就绪', 'warn', 2200);
        return;
      }
      const ann = getAnn(tr.id);
      const barsArr = ST.bundle.bars15m.map(b => [b.time, b.open, b.high, b.low, b.close, b.volume || 0]);
      const tagSummary = [
        `[${tr.trader}]`,
        ann.primaryTf ? `主周期:${ann.primaryTf}` : '',
        ann.entryTags?.length ? `入场:${ann.entryTags.join('/')}` : '',
        ann.exitTags?.length ? `出场:${ann.exitTags.join('/')}` : '',
        tr.exitReason ? `原原因:${tr.exitReason}` : '',
        ann.note || '',
      ].filter(Boolean).join(' · ');

      const payload = {
        id: `trader-${tr.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
        source: 'live',
        sym: tr.sym.replace(/-USDT-SWAP$/i, 'USDT'),
        dir: tr.side,
        opened: Math.min(tr.openSec, tr.closeSec),
        closed: Math.max(tr.openSec, tr.closeSec),
        avg: tr.openPx,
        exit: tr.closePx,
        qty: tr.qty || 1,
        pnl: tr.pnl,
        stop: tr.initStop,
        tf: '15m',
        bars: barsArr,
        dataSource: `trader-replay:${ST.bundle.sources['15m'] || 'online'}`,
        note: tagSummary,
      };
      await root.QBankUI.importExternalCase(payload);
      root.showToast?.(`✓ 已转存 ${tr.sym} 至「实盘/题库」工作台`, 'ok', 2200);
    } catch (e) {
      root.showToast?.(`⚠ 转存失败：${e?.message || e}`, 'warn', 2800);
    }
  }

  async function handleFileUpload(file) {
    if (!file) return;
    try {
      const ab = await file.arrayBuffer();
      const parsed = await C().parseUploadedFile(file.name, ab);
      for (const ds of parsed.datasets) {
        const dsTrades = parsed.trades.filter(t => t.ds === ds.id);
        await idbPut('datasets', { id: ds.id, meta: ds, trades: dsTrades, savedAt: Date.now() });
      }
      mergeDatasetsIntoState(parsed.datasets, parsed.trades);
      ST.activeDs = parsed.datasets[0].id;
      ST.listLimit = LIST_PAGE_SIZE;
      ST.view = 'replay';
      renderAllShell();
      const first = computeFilteredTrades()[0];
      if (first) selectTrade(first.id);
      root.showToast?.(`✓ 已导入 ${file.name}（${parsed.datasets.length} 个表，共 ${parsed.trades.length} 笔）`, 'ok', 2800);
    } catch (err) {
      root.showToast?.(`⚠ 导入失败：${err?.message || err}`, 'warn', 3200);
    }
  }

  async function handleManualKlineCsv(file) {
    const tr = ST.tradeMap.get(ST.selectedId);
    if (!file || !tr) return;
    try {
      const text = await file.text();
      const bars15m = C().parseCsvKlines(text, C().M15_SEC);
      if (bars15m.length < 5) throw new Error('CSV 中未解析到足够的 15m K 线（格式需为 timestamp_ms,open,high,low,close,volume）');
      const plan = C().computeTradeWindows(tr);
      const bars1h = C().aggregateSubBars(bars15m, C().M15_SEC, C().H1_SEC, Infinity);
      const bars4h = C().aggregateSubBars(bars15m, C().M15_SEC, C().H4_SEC, Infinity);
      ST.bundle = {
        tradeId: tr.id,
        sym: tr.sym,
        plan,
        bars15m,
        bars1h,
        bars4h,
        sources: { '4H': '本地CSV聚合', '1H': '本地CSV聚合', '15m': `本地CSV(${file.name})` },
        basisPct: null,
        warnings: ['使用手动导入的本地 15m CSV 聚合 1H / 4H'],
        fetchedAt: Date.now(),
      };
      ST.pathology = C().computeTradePathology(tr, ST.bundle);
      const bounds = computeCursorBounds(ST.bundle);
      ST.minCursorSec = bounds.min;
      ST.maxCursorSec = bounds.max;
      ST.cursorEndSec = ST.blindMode ? bounds.openEnd : bounds.max;
      ST.loadError = '';
      renderCenterBar();
      renderOverlay();
      mountAllCharts();
      renderFrame({ fitMode: ST.blindMode ? 'open' : 'full' });
      root.showToast?.(`✓ 已载入本地 CSV（${bars15m.length} 根 15m）`, 'ok', 2000);
    } catch (err) {
      root.showToast?.(`⚠ CSV 解析失败：${err?.message || err}`, 'warn', 2800);
    }
  }

  function stepTradeSelection(delta) {
    const arr = ST.filteredCache.length ? ST.filteredCache : computeFilteredTrades();
    if (!arr.length) return;
    const idx = arr.findIndex(t => t.id === ST.selectedId);
    const nextIdx = idx < 0 ? 0 : Math.max(0, Math.min(arr.length - 1, idx + delta));
    if (arr[nextIdx] && arr[nextIdx].id !== ST.selectedId) {
      selectTrade(arr[nextIdx].id);
    }
  }

  // ==================== Event Delegation ====================
  function onClick(e) {
    const btn = e.target.closest('button');
    if (!btn) return;

    if (btn.dataset.ds) {
      ST.activeDs = btn.dataset.ds;
      ST.listLimit = LIST_PAGE_SIZE;
      ST.filters.cat = '';
      ST.filters.legs = '';
      renderTopBar();
      renderLeftHead();
      renderTradeList();
      if (ST.view === 'profile') renderProfileView();
      else {
        const list = computeFilteredTrades();
        if (list.length) selectTrade(list[0].id);
      }
      return;
    }

    if (btn.dataset.trade) {
      selectTrade(btn.dataset.trade);
      return;
    }

    if (btn.dataset.layout) {
      ST.layout = btn.dataset.layout;
      ST.focusTf = null;
      savePrefs();
      syncArenaLayout();
      renderCenterBar();
      return;
    }

    if (btn.dataset.focusTf) {
      const tf = btn.dataset.focusTf;
      ST.focusTf = ST.focusTf === tf ? null : tf;
      syncArenaLayout();
      renderCenterBar();
      return;
    }

    if (btn.dataset.mobTf) {
      ST.mobileTf = btn.dataset.mobTf;
      syncArenaLayout();
      renderCenterBar();
      return;
    }

    if (btn.dataset.step) {
      stepCursor(Number(btn.dataset.step));
      return;
    }

    if (btn.dataset.stepTf) {
      ST.stepTf = btn.dataset.stepTf;
      savePrefs();
      renderTransport();
      return;
    }

    if (btn.dataset.speed) {
      ST.playSpeed = Number(btn.dataset.speed) || 1;
      savePrefs();
      if (ST.playing) { stopPlay(); startPlay(); } else renderTransport();
      return;
    }

    if (btn.dataset.jump) {
      jumpToTarget(btn.dataset.jump);
      return;
    }

    if (btn.dataset.jumpSec) {
      jumpToSec(Number(btn.dataset.jumpSec));
      return;
    }

    if (btn.dataset.toggleSubs) {
      const k = btn.dataset.toggleSubs;
      if (ST.expandedLegKeys.has(k)) ST.expandedLegKeys.delete(k);
      else ST.expandedLegKeys.add(k);
      renderRightDrawer();
      return;
    }

    if (btn.dataset.subsFull) {
      ST.expandedSubFull.add(btn.dataset.subsFull);
      renderRightDrawer();
      return;
    }

    if (btn.dataset.rtab) {
      ST.rightTab = btn.dataset.rtab;
      renderRightDrawer();
      return;
    }

    // Annotation toggles
    if (btn.dataset.annTf && ST.selectedId) {
      const cur = getAnn(ST.selectedId).primaryTf;
      saveAnn(ST.selectedId, { primaryTf: cur === btn.dataset.annTf ? '' : btn.dataset.annTf });
      renderRightDrawer();
      renderTradeList();
      renderTopBar();
      return;
    }
    if (btn.dataset.annEntry && ST.selectedId) {
      const tag = btn.dataset.annEntry;
      const set = new Set(getAnn(ST.selectedId).entryTags || []);
      if (set.has(tag)) set.delete(tag); else set.add(tag);
      saveAnn(ST.selectedId, { entryTags: [...set] });
      renderRightDrawer();
      renderTradeList();
      renderTopBar();
      return;
    }
    if (btn.dataset.annExit && ST.selectedId) {
      const tag = btn.dataset.annExit;
      const set = new Set(getAnn(ST.selectedId).exitTags || []);
      if (set.has(tag)) set.delete(tag); else set.add(tag);
      saveAnn(ST.selectedId, { exitTags: [...set] });
      renderRightDrawer();
      renderTradeList();
      renderTopBar();
      return;
    }
    if (btn.dataset.annRate && ST.selectedId) {
      const r = btn.dataset.annRate;
      const cur = getAnn(ST.selectedId).rating;
      saveAnn(ST.selectedId, { rating: cur === r ? '' : r });
      renderRightDrawer();
      renderTradeList();
      renderTopBar();
      return;
    }

    const act = btn.dataset.act;
    if (!act) return;
    if (act === 'close') closeTraderReplay();
    else if (act === 'toggleLeft') {
      ST.leftCollapsed = !ST.leftCollapsed;
      if (isNarrow() && !ST.leftCollapsed) ST.rightCollapsed = true;
      document.getElementById('trpLeft')?.classList.toggle('collapsed', ST.leftCollapsed);
      document.getElementById('trpRight')?.classList.toggle('collapsed', ST.rightCollapsed);
      renderTopBar();
    } else if (act === 'toggleRight') {
      ST.rightCollapsed = !ST.rightCollapsed;
      if (isNarrow() && !ST.rightCollapsed) ST.leftCollapsed = true;
      document.getElementById('trpLeft')?.classList.toggle('collapsed', ST.leftCollapsed);
      document.getElementById('trpRight')?.classList.toggle('collapsed', ST.rightCollapsed);
      renderTopBar();
    } else if (act === 'toggleProfile') {
      ST.view = ST.view === 'profile' ? 'replay' : 'profile';
      if (ST.view === 'profile') stopPlay();
      renderTopBar();
      renderProfileView();
    } else if (act === 'backToReplay') {
      ST.view = 'replay';
      renderTopBar();
      renderProfileView();
    } else if (act === 'importFile') {
      document.getElementById('trpFileInput')?.click();
    } else if (act === 'importKlineCsv') {
      document.getElementById('trpKlineCsvInput')?.click();
    } else if (act === 'moreList') {
      ST.listLimit += LIST_PAGE_SIZE;
      renderTradeList();
    } else if (act === 'toggleBlind') {
      ST.blindMode = !ST.blindMode;
      ST.blindRevealed = !ST.blindMode;
      savePrefs();
      renderTradeList();
      renderCenterBar();
      if (ST.bundle) renderFrame({ fitMode: 'none' });
      else renderRightDrawer();
    } else if (act === 'revealNow') {
      ST.blindRevealed = true;
      renderTradeList();
      renderCenterBar();
      if (ST.bundle) renderFrame({ fitMode: 'none' });
      else renderRightDrawer();
    } else if (act === 'toggleMa') {
      ST.maOn = !ST.maOn;
      savePrefs();
      renderCenterBar();
      if (ST.bundle) renderFrame({ fitMode: 'none' });
    } else if (act === 'toggleVol') {
      ST.volOn = !ST.volOn;
      savePrefs();
      for (const tf of C().TF_LIST) ST.charts[tf]?.vol?.applyOptions?.({ visible: ST.volOn });
      renderCenterBar();
      if (ST.bundle) renderFrame({ fitMode: 'none' });
    } else if (act === 'toggleMacd') {
      ST.macdOn = !ST.macdOn;
      savePrefs();
      for (const tf of C().TF_LIST) {
        if (ST.charts[tf]) applyMacdLayout(ST.charts[tf].chart, ST.charts[tf].macd, ST.macdOn);
      }
      renderCenterBar();
      if (ST.bundle) renderFrame({ fitMode: 'none' });
    } else if (act === 'toggleRefLine') {
      ST.refLineMode = !ST.refLineMode;
      syncRefModeUi();
      if (ST.refLineMode) root.showToast?.('请在任意周期图表上单击价位，放置三图同步水平参考线', 'info', 2200);
    } else if (act === 'clearRefLines' && ST.selectedId) {
      ST.userRefLines.delete(ST.selectedId);
      renderPriceLinesAll();
      renderCenterBar();
    } else if (act === 'togglePlay') {
      togglePlay();
    } else if (act === 'prevTrade') {
      stepTradeSelection(-1);
    } else if (act === 'nextTrade') {
      stepTradeSelection(1);
    } else if (act === 'retryFetch' && ST.selectedId) {
      selectTrade(ST.selectedId, { forceRefresh: true });
    } else if (act === 'addCustomTag' && ST.selectedId) {
      const inp = document.getElementById('trpCustomTagInp');
      const val = (inp?.value || '').trim();
      if (!val) return;
      if (!ST.customEntryTags.includes(val)) { ST.customEntryTags.push(val); saveCustomTags(); }
      const set = new Set(getAnn(ST.selectedId).entryTags || []);
      set.add(val);
      saveAnn(ST.selectedId, { entryTags: [...set] });
      renderRightDrawer();
      renderTradeList();
      renderTopBar();
    } else if (act === 'saveToQbank') {
      handleSaveToQbank();
    } else if (act === 'copyTradeMd' && ST.selectedId) {
      const tr = ST.tradeMap.get(ST.selectedId);
      if (tr) copyText(C().exportProfileMarkdown(`${tr.trader} · ${tr.sym} #${tr.seq}`, [tr], ST.annotations), '✓ 已复制本笔复盘 Markdown');
    } else if (act === 'copyProfileMd' || act === 'dlProfileMd') {
      const ds = ST.datasets.find(d => d.id === ST.activeDs);
      const label = ds ? ds.label : '全部交易员';
      const scopeTrades = ST.activeDs === '__ALL__' ? ST.trades : ST.trades.filter(t => t.ds === ST.activeDs);
      const md = C().exportProfileMarkdown(label, scopeTrades, ST.annotations);
      if (act === 'copyProfileMd') copyText(md, '✓ 已复制交易员逻辑研报 Markdown');
      else downloadFile(md, `交易员逻辑研报-${label}.md`, 'text/markdown;charset=utf-8');
    } else if (act === 'exportAnns') {
      const obj = {};
      for (const [k, v] of ST.annotations.entries()) obj[k] = v;
      downloadFile(JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), annotations: obj, customEntryTags: ST.customEntryTags }, null, 2), 'trader-replay-annotations.json', 'application/json;charset=utf-8');
    } else if (act === 'importAnns') {
      document.getElementById('trpAnnImportInput')?.click();
    }
  }

  function onInput(e) {
    const t = e.target;
    if (t.id === 'trpSearch') {
      ST.filters.query = t.value;
      ST.listLimit = LIST_PAGE_SIZE;
      renderTradeList();
      return;
    }
    if (t.id === 'trpScrubber') {
      stopPlay();
      ST.cursorEndSec = Number(t.value);
      renderFrame({ fitMode: 'follow' });
      return;
    }
    if (t.id === 'trpAnnNote' && ST.selectedId) {
      const id = ST.selectedId;
      const note = t.value;
      if (ST.noteSaveTimer) clearTimeout(ST.noteSaveTimer);
      ST.noteSaveTimer = setTimeout(() => {
        saveAnn(id, { note });
        renderTopBar();
      }, 280);
    }
  }

  function onChange(e) {
    const t = e.target;
    if (t.dataset.filter) {
      ST.filters[t.dataset.filter] = t.value;
      ST.listLimit = LIST_PAGE_SIZE;
      renderTradeList();
      return;
    }
    if (t.id === 'trpMaInput') {
      ST.maStr = t.value;
      const parsed = parseMaPeriods(t.value);
      if (parsed.length) {
        ST.maPeriods = parsed;
        savePrefs();
        if (ST.bundle) { mountAllCharts(); renderFrame({ fitMode: 'none' }); }
      }
      return;
    }
    if (t.id === 'trpFileInput' && t.files?.[0]) {
      handleFileUpload(t.files[0]);
      t.value = '';
      return;
    }
    if (t.id === 'trpKlineCsvInput' && t.files?.[0]) {
      handleManualKlineCsv(t.files[0]);
      t.value = '';
      return;
    }
    if (t.id === 'trpAnnImportInput' && t.files?.[0]) {
      t.files[0].text().then(txt => {
        const data = JSON.parse(txt);
        const anns = data?.annotations || data;
        let cnt = 0;
        if (anns && typeof anns === 'object') {
          for (const [k, v] of Object.entries(anns)) {
            if (v && typeof v === 'object') { saveAnn(k, v); cnt++; }
          }
        }
        if (Array.isArray(data?.customEntryTags)) {
          ST.customEntryTags = [...new Set([...ST.customEntryTags, ...data.customEntryTags])];
          saveCustomTags();
        }
        renderAllShell();
        root.showToast?.(`✓ 已恢复 ${cnt} 条人工逻辑标注`, 'ok', 2200);
      }).catch(err => root.showToast?.(`⚠ 导入标注失败：${err.message}`, 'warn', 2600));
      t.value = '';
    }
  }

  function onKeydown(e) {
    if (!ST.open) return;
    const tag = e.target?.tagName;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (ST.refLineMode) { ST.refLineMode = false; syncRefModeUi(); return; }
      if (ST.focusTf) { ST.focusTf = null; syncArenaLayout(); renderCenterBar(); return; }
      if (ST.view === 'profile') { ST.view = 'replay'; renderTopBar(); renderProfileView(); return; }
      closeTraderReplay();
      return;
    }
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (ST.view !== 'replay') return;

    if (e.key === ' ') { e.preventDefault(); e.stopImmediatePropagation(); togglePlay(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopImmediatePropagation(); stepCursor(e.shiftKey ? 4 : 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopImmediatePropagation(); stepCursor(e.shiftKey ? -4 : -1); }
    else if (e.key === 'o' || e.key === 'O') { e.preventDefault(); e.stopImmediatePropagation(); jumpToTarget('open'); }
    else if (e.key === 'c' || e.key === 'C') { e.preventDefault(); e.stopImmediatePropagation(); jumpToTarget('close'); }
    else if (e.key === 'b' || e.key === 'B') {
      e.preventDefault(); e.stopImmediatePropagation();
      ST.blindMode = !ST.blindMode; ST.blindRevealed = !ST.blindMode; savePrefs();
      renderTradeList(); renderCenterBar(); if (ST.bundle) renderFrame({ fitMode: 'none' });
    } else if (e.key === 'h' || e.key === 'H') {
      e.preventDefault(); e.stopImmediatePropagation();
      ST.refLineMode = !ST.refLineMode; syncRefModeUi();
    } else if (e.key === '1') { e.preventDefault(); e.stopImmediatePropagation(); ST.focusTf = ST.focusTf === '4H' ? null : '4H'; syncArenaLayout(); renderCenterBar(); }
    else if (e.key === '2') { e.preventDefault(); e.stopImmediatePropagation(); ST.focusTf = ST.focusTf === '1H' ? null : '1H'; syncArenaLayout(); renderCenterBar(); }
    else if (e.key === '3') { e.preventDefault(); e.stopImmediatePropagation(); ST.focusTf = ST.focusTf === '15m' ? null : '15m'; syncArenaLayout(); renderCenterBar(); }
    else if (e.key === '0') { e.preventDefault(); e.stopImmediatePropagation(); ST.focusTf = null; syncArenaLayout(); renderCenterBar(); }
    else if (e.key === '[') { e.preventDefault(); e.stopImmediatePropagation(); stepTradeSelection(-1); }
    else if (e.key === ']') { e.preventDefault(); e.stopImmediatePropagation(); stepTradeSelection(1); }
  }

  function ensureRoot() {
    if (ST.rootEl) return ST.rootEl;
    ensureStyles();
    let el = document.getElementById('traderReplayRoot');
    if (!el) {
      el = document.createElement('div');
      el.id = 'traderReplayRoot';
      el.hidden = true;
      document.body.appendChild(el);
    }
    el.innerHTML = buildSkeletonHtml();
    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    // 支持直接拖入 .xlsx / .csv / .json 文件到整个工作台
    el.addEventListener('dragover', e => { e.preventDefault(); });
    el.addEventListener('drop', e => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFileUpload(file);
    });
    ST.rootEl = el;
    return el;
  }

  async function openTraderReplay(opts = {}) {
    const el = ensureRoot();
    ST.open = true;
    el.hidden = false;
    document.getElementById('traderReplayBtn')?.classList.add('active');
    await bootData();
    if (opts.ds && ST.datasets.some(d => d.id === opts.ds)) {
      ST.activeDs = opts.ds;
      renderAllShell();
    }
    if (opts.tradeId && ST.tradeMap.has(opts.tradeId)) {
      selectTrade(opts.tradeId);
    } else if (ST.bundle && !Object.keys(ST.charts).length) {
      mountAllCharts();
      renderFrame({ fitMode: 'none' });
    }
  }

  function closeTraderReplay() {
    stopPlay();
    if (ST.abortCtrl) { try { ST.abortCtrl.abort(); } catch {} ST.abortCtrl = null; }
    ST.open = false;
    if (ST.rootEl) ST.rootEl.hidden = true;
    document.getElementById('traderReplayBtn')?.classList.remove('active');
  }

  document.addEventListener('keydown', onKeydown, true);
  window.addEventListener('chanlun:theme-changed', applyThemeToCharts);
  window.addEventListener('resize', () => { if (ST.open) syncArenaLayout(); });

  root.openTraderReplay = openTraderReplay;
  root.closeTraderReplay = closeTraderReplay;
  root.isTraderReplayOpen = () => ST.open;
  root.setupTraderReplay = () => { ensureStyles(); };
  root.TraderReplayDebug = { getState: () => ST, selectTrade, jumpToTarget, stepCursor };
})(typeof window !== 'undefined' ? window : globalThis);
