// js/32-coverage-ui.js — 历史复盘覆盖进度挂件与底边时光轨核心壳（弹窗本体按需懒加载 js/32-coverage-atlas.js）
// 视觉核心: 双通道热力（颜色深浅 = 平均复盘次数 1×~5×+，填充高度 = 桶内覆盖比例）
//   1) 顶栏微胶囊 (#coveragePill)：增量更新 SVG 环形进度 + 百分比 + 18槽 DNA + 里程碑脉冲 + 含36槽热力条的玻璃悬停浮卡
//   2) 主图底边超细时光轨 (#coverageRail)：自适应热力轨 + 复盘游标针 + 精确/桶段双层提示 + 复盘态/触屏二次确认与撤销
//   3) 历史复盘时光图谱弹窗 (#coverageAtlasModal)：由 LazyFeatures.ensure('coverage') 按需挂载，首屏零开销
(function (root) {
  'use strict';

  const COV_STORAGE_KEY = 'chan_replay_coverage_v1';
  const RAIL_PREF_KEY = 'chanlun.cov.rail.v1';
  const ATLAS_PREF_KEY = 'chanlun.cov.atlas.v1';
  const C = () => root.CoverageCore;

  const esc = s => window.MarketShared.esc(s);

  const getPracticeStore = () => (typeof PracticeStore !== 'undefined' ? PracticeStore : root.PracticeStore);
  const getKbinStore = () => (typeof KbinStore !== 'undefined' ? KbinStore : root.KbinStore);
  const getMarketGroups = () => (typeof MARKET_GROUPS !== 'undefined' ? MARKET_GROUPS : (root.MARKET_GROUPS || {}));
  const getCoreSymbols = () => (root.MarketContext?.CORE_SYMBOLS || []);
  const isBlindMasked = () => !!(typeof trLocked === 'function' ? trLocked() : document.body?.classList?.contains('trainer-blind'));
  const prefersReducedMotion = () => !!(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  function isReplayActive() {
    if (typeof isManualReplayActive === 'function') return !!isManualReplayActive();
    return typeof replayT !== 'undefined' && Number.isFinite(replayT) && !isBlindMasked();
  }

  function isTouchLike(e) {
    if (e?.pointerType === 'touch') return true;
    return !!(typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches);
  }

  // 纯 JS 千分位格式化（零 ICU/Intl 冷启动开销，与 toLocaleString('en-US') 逐字符一致）
  function _addCommas(intStr) {
    const neg = intStr.charCodeAt(0) === 45;
    const s = neg ? intStr.slice(1) : intStr;
    const len = s.length;
    if (len <= 3) return intStr;
    const rem = len % 3 || 3;
    let out = s.slice(0, rem);
    for (let i = rem; i < len; i += 3) out += ',' + s.slice(i, i + 3);
    return neg ? '-' + out : out;
  }

  function fmtPct(pct, digits = 1) {
    const n = Number(pct) || 0;
    if (n <= 0) return '0%';
    if (n > 0 && n < 0.1) return '<0.1%';
    if (n >= 99.95) return '100%';
    return `${n.toFixed(digits)}%`;
  }

  function fmtNum(n) {
    return _addCommas(String(Math.round(Number(n) || 0)));
  }

  function fmtYmd(ts) {
    return C() ? C().fmtYmdUtc(ts) : '—';
  }

  function fmtYmdHmUtc(ts) {
    if (!Number.isFinite(ts)) return '';
    const d = new Date(ts * 1000);
    const p2 = n => (n < 10 ? '0' + n : '' + n);
    return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
  }

  function fmtSourceBreakdown(seg) {
    if (!seg || !seg.depth) return '未复盘';
    const parts = [];
    if (seg.trainer > 0) parts.push(`盲测 ${seg.trainer}`);
    if (seg.manual > 0) parts.push(`手动 ${seg.manual}`);
    if (seg.crypto > 0) parts.push(`加密 ${seg.crypto}`);
    if (seg.mark > 0) parts.push(`补录 ${seg.mark}`);
    return parts.length ? parts.join(' · ') : `累计 ${seg.depth} 次`;
  }

  function toneColorForPct(pct) {
    const p = Number(pct) || 0;
    if (p <= 0) return 'var(--muted)';
    if (p < 5) return 'var(--cov-h1, #60a5fa)';
    if (p < 15) return 'var(--cov-h2, #818cf8)';
    if (p < 35) return 'var(--cov-h3, #8b5cf6)';
    if (p < 60) return 'var(--cov-h4, #ec4899)';
    if (p < 85) return 'var(--mode-trainer, #f97316)';
    return 'var(--cov-h5-solid, #f59e0b)';
  }

  // O(1) Map 缓存品种名称与分类，彻底消除列表渲染中的 116 次 #symSelect querySelector
  let _symNameMap = null;
  let _symOptList = null;
  let _symCatMap = null;
  let _symCatSrcRef = null;

  function _ensureSymOptCaches() {
    if (_symNameMap && _symOptList) return;
    _symNameMap = new Map([['BTC', '比特币'], ['ETH', '以太坊'], ['SOL', 'Solana']]);
    _symOptList = [];
    if (typeof document !== 'undefined') {
      const sel = document.getElementById('symSelect');
      if (sel && sel.options) {
        for (let i = 0; i < sel.options.length; i++) {
          const opt = sel.options[i];
          const val = opt.value;
          if (!val) continue;
          _symOptList.push(val);
          const txt = opt.textContent || '';
          const idx = txt.indexOf('·');
          if (idx >= 0) _symNameMap.set(val, txt.slice(idx + 1).trim());
        }
      }
    }
  }

  function symbolDisplayName(sym) {
    _ensureSymOptCaches();
    return _symNameMap.get(sym) || sym;
  }

  function symbolCategoryLabel(sym) {
    const groups = getMarketGroups();
    if (_symCatSrcRef !== groups || !_symCatMap) {
      _symCatSrcRef = groups;
      _symCatMap = new Map();
      for (const [mkt, syms] of Object.entries(groups)) {
        if (!Array.isArray(syms)) continue;
        for (let i = 0; i < syms.length; i++) _symCatMap.set(syms[i], mkt);
      }
    }
    return _symCatMap.get(sym) || '其他';
  }

  function sourceLabel(src) {
    if (src === 'trainer') return '仅盲测';
    if (src === 'manual') return ST.atlasTab === 'crypto' ? '仅自由复盘' : '仅手动/补录';
    return '全部口径';
  }

  function fmtPxSmart(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '—';
    if (n >= 1000) return n.toFixed(1).replace(/\.0$/, '');
    if (n >= 1) return n.toFixed(2);
    if (n >= 0.01) return n.toFixed(4);
    return n.toFixed(6);
  }

  function fmtSignedU(v) {
    const n = Number(v) || 0;
    const abs = Math.abs(n);
    const digits = abs >= 1000 ? 1 : 2;
    const sign = n > 0 ? '+' : (n < 0 ? '-' : '');
    const fixed = abs.toFixed(digits);
    const dot = fixed.indexOf('.');
    const intPart = dot >= 0 ? fixed.slice(0, dot) : fixed;
    const fracPart = dot >= 0 ? fixed.slice(dot) : '';
    return `${sign}${_addCommas(intPart)}${fracPart} U`;
  }

  function fmtCompactU(v) {
    const n = Number(v) || 0;
    const abs = Math.abs(n);
    const sign = n > 0 ? '+' : (n < 0 ? '-' : '');
    if (abs >= 1000000) return `${sign}${(abs / 1000000).toFixed(2).replace(/\.?0+$/, '')}M`;
    if (abs >= 10000) return `${sign}${(abs / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    if (abs >= 1000) return `${sign}${_addCommas(String(Math.round(abs)))}`;
    return `${sign}${abs.toFixed(abs >= 100 ? 0 : 1).replace(/\.0$/, '')}`;
  }

  function fmtSignedR(v) {
    if (!Number.isFinite(v)) return '—';
    return `${v > 0 ? '+' : ''}${v.toFixed(2)}R`;
  }

  function fmtTradeTimeShort(str, ts, tf) {
    const intraday = tf === '4H' || tf === '1H' || tf === '15m';
    if (Number.isFinite(ts)) {
      const d = new Date(ts * 1000);
      const p2 = n => (n < 10 ? '0' + n : '' + n);
      const ymd = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
      if (intraday) return `${ymd.slice(2)} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
      return ymd;
    }
    const raw = String(str || '').trim();
    if (!raw) return '—';
    return intraday ? raw.replace(/^20/, '').slice(0, 14) : raw.slice(0, 10);
  }

  function fmtDurBrief(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (!s) return '';
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m > 0 ? `${m}分${r ? `${r}秒` : ''}` : `${r}秒`;
  }

  function fmtSessionPracticeTime(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n);
    const p2 = x => (x < 10 ? '0' + x : '' + x);
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  }

  // ==================== 1. 手动复盘连续步进持久化仓库 ====================
  const ReplayCoverage = (() => {
    let _store = null;
    let _saveTimer = null;
    let _activePassId = null;
    const _listeners = new Set();

    function load() {
      if (_store) return _store;
      try {
        const raw = JSON.parse(localStorage.getItem(COV_STORAGE_KEY) || 'null');
        _store = C() ? C().normalizeManualStore(raw) : { v: 1, updatedAt: 0, passes: {}, deleted: {} };
      } catch {
        _store = { v: 1, updatedAt: 0, passes: {}, deleted: {} };
      }
      return _store;
    }

    function emit() {
      bumpDataRev();
      for (const fn of _listeners) {
        try { fn(); } catch {}
      }
    }

    function persist(immediate = false, notifySync = true) {
      const write = () => {
        if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = null; }
        try { localStorage.setItem(COV_STORAGE_KEY, JSON.stringify(load())); } catch {}
        if (notifySync) root.PracticeSync?.markPrefsDirty?.('coverage');
      };
      if (immediate) write();
      else if (!_saveTimer) _saveTimer = setTimeout(write, 400);
    }

    function newPass(prefix = 'mp') {
      _activePassId = C() ? C().makePassId(prefix) : `${prefix}-${Date.now()}`;
      return _activePassId;
    }

    function currentPassId(prefix = 'mp') {
      if (!_activePassId) _activePassId = C() ? C().makePassId(prefix) : `${prefix}-${Date.now()}`;
      return _activePassId;
    }

    function onReplayStep(sym, tf, prevTs, nextTs, source = 'manual', passOverride = null) {
      if (!C()) return { recorded: false };
      const st = load();
      const pid = passOverride || currentPassId(source === 'crypto' ? 'cp' : 'mp');
      const res = C().recordManualStep(st, {
        sym, tf, prevTs, nextTs, passId: pid, source,
      });
      if (res.recorded) {
        persist(false, true);
        emit();
        CoverageUI.scheduleRefresh();
      }
      return res;
    }

    function addBackfill(sym, tf, startTs, endTs, count = 1) {
      if (!C()) return null;
      const st = load();
      const pass = C().addManualBackfill(st, { sym, tf, startTs, endTs, count });
      if (pass) {
        persist(true, true);
        emit();
        CoverageUI.refresh();
      }
      return pass;
    }

    function removePass(sym, tf, passId) {
      if (!C()) return false;
      const ok = C().removeManualPass(load(), sym, tf, passId);
      if (ok) {
        persist(true, true);
        emit();
        CoverageUI.refresh();
      }
      return ok;
    }

    function clearSymbol(sym, tf = '1D') {
      if (!C()) return 0;
      const n = C().clearManualSymbol(load(), sym, tf);
      if (n > 0) {
        persist(true, true);
        emit();
        CoverageUI.refresh();
      }
      return n;
    }

    function restorePasses(sym, tf = '1D', passes = []) {
      if (!C()) return 0;
      const n = C().restoreManualPasses(load(), sym, tf, passes);
      if (n > 0) {
        persist(true, true);
        emit();
        CoverageUI.refresh();
      }
      return n;
    }

    function getRawForSync() {
      const st = load();
      const hasAny = Object.keys(st.passes || {}).length > 0 || Object.keys(st.deleted || {}).length > 0;
      return hasAny ? structuredClone(st) : null;
    }

    function applyRemoteSync(remoteStore) {
      if (!C() || !remoteStore) return;
      _store = C().mergeCoverageStores(load(), remoteStore);
      persist(true, false);
      emit();
      CoverageUI.scheduleRefresh();
    }

    function getStore() { return load(); }
    function onChange(fn) {
      if (typeof fn === 'function') _listeners.add(fn);
      return () => _listeners.delete(fn);
    }

    return {
      getStore,
      newPass,
      onReplayStep,
      addBackfill,
      removePass,
      clearSymbol,
      restorePasses,
      getRawForSync,
      applyRemoteSync,
      onChange,
    };
  })();
  root.ReplayCoverage = ReplayCoverage;

  // ==================== 2. 状态管理与版本感知缓存（顶栏与图谱严格隔离） ====================
  let _dataRev = 1;
  const _portfolioCache = new Map();
  const _cryptoCache = new Map();
  let _analyticsKey = '';
  let _analyticsIdx = null;
  let _atlasImpl = null;

  function bumpDataRev() {
    _dataRev++;
    _portfolioCache.clear();
    _cryptoCache.clear();
    _analyticsKey = '';
    _analyticsIdx = null;
    ST.topPortfolio = null;
    ST.atlasPortfolio = null;
    ST.atlasModalSig = null;
  }

  const ST = {
    manifest: null,
    manifestLoading: false,
    railEnabled: true,
    atlasOpen: false,
    atlasTab: 'market',       // 'market' | 'crypto'
    atlasView: 'overview',    // 'overview' | 'detail'
    atlasRenderedKey: null,   // `${atlasTab}:${atlasView}`
    atlasModalSig: null,      // DOM 复用签名
    atlasOverviewScroll: 0,
    atlasTf: '1D',            // '1D' | '1W'
    atlasCryptoTf: '1H',      // '4H' | '1H' | '15m'
    atlasCryptoSym: 'BTC',
    atlasSym: 'BTC',
    atlasSource: 'all',       // 'all' | 'trainer' | 'manual'
    atlasMarket: 'ALL',       // 'ALL' | 'CORE' | marketGroup
    atlasSort: 'pct_desc',    // 'pct_desc' | 'untouched' | 'core' | 'default'
    atlasQuery: '',
    selectedTs: null,
    selectedRange: null,      // { startTs, endTs }
    bfDraft: Object.create(null), // key -> { startYmd, endYmd, count }
    pendingBfConfirm: null,   // { sym, tf, sVal, eVal, sTs, eTs, cnt, ratio }
    pendingClearKey: null,
    detailRecTab: 'trades',          // 'trades' | 'sessions'
    detailRecTf: 'ALL',              // 'ALL' | '1D' | '1W' | '4H' | '1H' | '15m'
    detailTradeFilter: 'all',        // 'all' | 'win' | 'loss' | 'long' | 'short'
    detailTradeLimit: 25,
    detailSessLimit: 20,
    detailExpandedTrades: new Set(),
    detailExpandedSids: new Set(),
    rafId: 0,
    topPortfolio: null,       // 顶栏微胶囊 / 悬停浮卡 / 底边时光轨专用（恒为当前 tf + 全部口径）
    atlasPortfolio: null,     // 时光图谱专用（跟随 atlasTf / atlasSource）
    lastCrypto: null,
    lastRailCov: null,
    lastRailBuckets: null,
    railPinnedTs: null,
    railPinnedRatio: null,
    hoverTipTimer: 0,
    openerEl: null,
    inertEls: [],
    deferredAtlasRefresh: false,
    lastMilestoneByKey: Object.create(null),
    resizeTimer: 0,
    initialized: false,
    initialBootDone: false,
  };

  function resetDetailRecordState() {
    ST.detailRecTab = 'trades';
    ST.detailRecTf = 'ALL';
    ST.detailTradeFilter = 'all';
    ST.detailTradeLimit = 25;
    ST.detailSessLimit = 20;
    ST.detailExpandedTrades = new Set();
    ST.detailExpandedSids = new Set();
  }

  try {
    const savedRail = localStorage.getItem(RAIL_PREF_KEY);
    if (savedRail === '0') ST.railEnabled = false;
  } catch {}

  try {
    const savedAtlas = JSON.parse(localStorage.getItem(ATLAS_PREF_KEY) || 'null');
    if (savedAtlas && typeof savedAtlas === 'object') {
      if (['all', 'trainer', 'manual'].includes(savedAtlas.source)) ST.atlasSource = savedAtlas.source;
      if (typeof savedAtlas.market === 'string' && savedAtlas.market) ST.atlasMarket = savedAtlas.market;
      if (['pct_desc', 'untouched', 'core', 'default'].includes(savedAtlas.sort)) ST.atlasSort = savedAtlas.sort;
    }
  } catch {}

  function saveAtlasPrefs() {
    try {
      localStorage.setItem(ATLAS_PREF_KEY, JSON.stringify({
        source: ST.atlasSource,
        market: ST.atlasMarket,
        sort: ST.atlasSort,
      }));
    } catch {}
  }

  function readCurrentSym() {
    if (typeof currentSym === 'string' && currentSym) return currentSym;
    const sel = document.getElementById('symSelect');
    return sel?.value || 'BTC';
  }

  function readCurrentTf() {
    if (typeof activeTF === 'string' && (activeTF === '1D' || activeTF === '1W')) return activeTF;
    return '1D';
  }

  function _loadedTimesSig() {
    const sym = readCurrentSym();
    const data = typeof DATA !== 'undefined' ? DATA : root.MARKET_DATA;
    if (!sym || !data || data._isCaseDataset || !data.levels) return sym || '';
    const l1d = data.levels['1D'];
    const l1w = data.levels['1W'];
    const n1d = l1d?._kbin?.times?.length || l1d?.candles?.length || 0;
    const n1w = l1w?._kbin?.times?.length || l1w?.candles?.length || 0;
    return `${sym}:${n1d}:${n1w}`;
  }

  function _sessionsFingerprint(sessions) {
    const len = sessions ? sessions.length : 0;
    if (!len) return '0';
    const a = sessions[0];
    const b = sessions[len - 1];
    return `${len}:${a?.id ?? ''}:${a?.savedAt ?? a?.ts ?? ''}:${b?.id ?? ''}:${b?.savedAt ?? b?.ts ?? ''}`;
  }

  function getStateFingerprint() {
    const sessions = getAllSessions();
    const manualStore = ReplayCoverage.getStore();
    return `${_dataRev}|${ST.manifest ? 1 : 0}|${_loadedTimesSig()}|${_sessionsFingerprint(sessions)}|${manualStore.updatedAt || 0}`;
  }

  function readLoadedTimesMap() {
    const map = Object.create(null);
    const sym = readCurrentSym();
    const data = typeof DATA !== 'undefined' ? DATA : root.MARKET_DATA;
    if (!sym || !data || data._isCaseDataset || !data.levels) return map;
    for (const tf of ['1D', '1W']) {
      const lv = data.levels[tf];
      if (!lv) continue;
      if (lv._kbin?.times?.length) {
        map[C().keyOf(sym, tf)] = lv._kbin.times;
      } else if (Array.isArray(lv.candles) && lv.candles.length) {
        const arr = new Float64Array(lv.candles.length);
        for (let i = 0; i < lv.candles.length; i++) arr[i] = lv.candles[i][0];
        map[C().keyOf(sym, tf)] = arr;
      }
    }
    return map;
  }

  function readLoadedCloses(sym, tf) {
    if (sym !== readCurrentSym()) return null;
    const data = typeof DATA !== 'undefined' ? DATA : root.MARKET_DATA;
    if (!data || data._isCaseDataset) return null;
    const lv = data.levels?.[tf];
    if (!lv) return null;
    if (lv._kbin?.times?.length && lv._kbin?.close?.length) {
      return { times: lv._kbin.times, close: lv._kbin.close };
    }
    if (Array.isArray(lv.candles) && lv.candles.length) {
      const n = lv.candles.length;
      const times = new Float64Array(n);
      const close = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        times[i] = lv.candles[i][0];
        close[i] = lv.candles[i][4];
      }
      return { times, close };
    }
    return null;
  }

  function getManifestSymbols() {
    const syms = Object.assign({}, ST.manifest?.symbols || {});
    const cur = readCurrentSym();
    const data = typeof DATA !== 'undefined' ? DATA : root.MARKET_DATA;
    if (cur && data && !data._isCaseDataset && !syms[cur]) {
      const lv = data.levels?.['1D'];
      const times = lv?._kbin?.times;
      if (times && times.length) {
        syms[cur] = {
          key: cur,
          symbol: data.meta?.symbol || cur,
          nBars: times.length,
          firstTs: times[0],
          lastTs: times[times.length - 1],
        };
      } else if (Array.isArray(lv?.candles) && lv.candles.length) {
        syms[cur] = {
          key: cur,
          symbol: data.meta?.symbol || cur,
          nBars: lv.candles.length,
          firstTs: lv.candles[0][0],
          lastTs: lv.candles[lv.candles.length - 1][0],
        };
      }
    }
    return syms;
  }

  function getAllSymbolList(manSyms) {
    _ensureSymOptCaches();
    const opts = _symOptList.slice();
    const seen = new Set(opts);
    for (const k of Object.keys(manSyms)) {
      if (!seen.has(k)) { opts.push(k); seen.add(k); }
    }
    return opts;
  }

  function getAllSessions() {
    const ps = getPracticeStore();
    if (!ps || typeof ps.list !== 'function') return [];
    try { return ps.list(false) || []; } catch { return []; }
  }

  function computePortfolio(tf = '1D', sourceFilter = 'all') {
    if (!C()) return null;
    const sessions = getAllSessions();
    const manualStore = ReplayCoverage.getStore();
    const sig = `${_dataRev}|${ST.manifest ? 1 : 0}|${_loadedTimesSig()}|${_sessionsFingerprint(sessions)}|${manualStore.updatedAt || 0}|${tf}|${sourceFilter}`;
    const hit = _portfolioCache.get(sig);
    if (hit) return hit;

    const manSyms = getManifestSymbols();
    const symbols = getAllSymbolList(manSyms);
    const timesByKey = readLoadedTimesMap();
    const res = C().aggregatePortfolioCoverage({
      manifestSymbols: manSyms,
      symbols,
      tf,
      timesByKey,
      sessions,
      manualStore,
      coreSymbols: getCoreSymbols(),
      marketGroups: getMarketGroups(),
      includeTrainer: sourceFilter !== 'manual',
      includeManual: sourceFilter !== 'trainer',
    });
    if (_portfolioCache.size >= 8) _portfolioCache.clear();
    _portfolioCache.set(sig, res);
    return res;
  }

  function ensureTopPortfolio() {
    const tf = readCurrentTf();
    const port = computePortfolio(tf, 'all');
    ST.topPortfolio = port;
    return port;
  }

  function computeCrypto(sourceFilter = 'all') {
    if (!C()) return null;
    const sessions = getAllSessions();
    const manualStore = ReplayCoverage.getStore();
    const minBucket = Math.floor(Date.now() / 60000);
    const sig = `${_dataRev}|${_sessionsFingerprint(sessions)}|${manualStore.updatedAt || 0}|${minBucket}|${sourceFilter}`;
    const hit = _cryptoCache.get(sig);
    if (hit) return hit;

    const res = C().aggregateCryptoCoverage({
      sessions,
      manualStore,
      includeTrainer: sourceFilter !== 'manual',
      includeManual: sourceFilter !== 'trainer',
    });
    if (_cryptoCache.size >= 6) _cryptoCache.clear();
    _cryptoCache.set(sig, res);
    return res;
  }

  function getAnalyticsIndex() {
    if (!C() || typeof C().createAnalyticsIndex !== 'function') return null;
    const sessions = getAllSessions();
    let rawJournal = '';
    try { rawJournal = localStorage.getItem('chan_journal_v1') || ''; } catch {}
    const sig = `${_dataRev}|${_sessionsFingerprint(sessions)}|${rawJournal.length}:${rawJournal.slice(-48)}`;
    if (_analyticsIdx && _analyticsKey === sig) return _analyticsIdx;
    let journal = [];
    if (rawJournal) {
      try {
        const parsed = JSON.parse(rawJournal);
        if (Array.isArray(parsed)) journal = parsed;
      } catch {}
    }
    _analyticsKey = sig;
    _analyticsIdx = C().createAnalyticsIndex(sessions, journal);
    return _analyticsIdx;
  }

  async function ensureManifest() {
    if (ST.manifest || ST.manifestLoading) return ST.manifest;
    const ks = getKbinStore();
    if (!ks || typeof ks.manifest !== 'function') return null;
    ST.manifestLoading = true;
    try {
      const m = await ks.manifest(false);
      if (m && m.symbols) {
        ST.manifest = m;
        bumpDataRev();
        scheduleRefresh();
      }
    } catch {
      // 离线/本地缺失 manifest 时仍按当前已加载品种兜底工作
    } finally {
      ST.manifestLoading = false;
    }
    return ST.manifest;
  }

  // ==================== 3. SVG 环形进度与双通道热力 DNA 渲染原语 ====================
  function renderRingSvg(pct, size = 16, stroke = 2.1) {
    const r = (size - stroke) / 2;
    const circ = 2 * Math.PI * r;
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    const offset = circ * (1 - clamped / 100);
    const color = toneColorForPct(clamped);
    return `<svg class="cov-ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">`
      + `<circle class="cov-ring-bg" cx="${size / 2}" cy="${size / 2}" r="${r.toFixed(2)}" stroke-width="${stroke}"/>`
      + `<circle class="cov-ring-fg" cx="${size / 2}" cy="${size / 2}" r="${r.toFixed(2)}" stroke-width="${stroke}" `
      + `stroke="${color}" stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"/>`
      + `</svg>`;
  }

  function renderMiniDnaHtml(buckets, cls = 'cov-mini-dna', minFill = 28) {
    if (!buckets || !buckets.length) return '';
    return `<span class="${cls}" aria-hidden="true">`
      + buckets.map(b => {
        const fill = b.level > 0 ? Math.max(minFill, b.fillPct || 0) : 0;
        return `<i class="${b.level > 0 ? `has-cov cov-h${b.level}` : 'cov-h0'}" style="--cov-fill:${fill}%"></i>`;
      }).join('')
      + `</span>`;
  }

  // 增量更新胶囊 DOM（复用 SVG circle 与 DNA 槽节点，确保 stroke-dashoffset 平滑过渡不闪烁）
  function updatePillIncremental(pill, { pct, textHtml, buckets, size = 15, stroke = 2.1, dnaCount = 18, dnaCls = 'cov-mini-dna' }) {
    const r = (size - stroke) / 2;
    const circ = 2 * Math.PI * r;
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    const offset = circ * (1 - clamped / 100);
    const color = toneColorForPct(clamped);

    if (pill.dataset.covInit !== '1') {
      const slots = new Array(dnaCount).fill('<i class="cov-h0" style="--cov-fill:0%"></i>').join('');
      pill.innerHTML = `${renderRingSvg(clamped, size, stroke)}`
        + `<span class="cov-pill-txt">${textHtml}</span>`
        + `<span class="${dnaCls}" aria-hidden="true">${slots}</span>`;
      pill.dataset.covInit = '1';
      pill._covRingCirc = circ;
    }

    const fg = pill.querySelector('.cov-ring-fg');
    if (fg) {
      fg.setAttribute('stroke', color);
      fg.setAttribute('stroke-dasharray', circ.toFixed(2));
      fg.setAttribute('stroke-dashoffset', offset.toFixed(2));
    }

    const txt = pill.querySelector('.cov-pill-txt');
    if (txt && txt.innerHTML !== textHtml) txt.innerHTML = textHtml;

    const dna = pill.querySelector(`.${dnaCls.split(' ')[0]}`);
    if (dna) {
      if (!buckets || !buckets.length) {
        dna.hidden = true;
      } else {
        dna.hidden = false;
        const nodes = dna.children;
        for (let i = 0; i < nodes.length; i++) {
          const b = buckets[i];
          const el = nodes[i];
          const cls = b && b.level > 0 ? `has-cov cov-h${b.level}` : 'cov-h0';
          const fill = b && b.level > 0 ? `${Math.max(28, b.fillPct || 0)}%` : '0%';
          if (el.className !== cls) el.className = cls;
          if (el.style.getPropertyValue('--cov-fill') !== fill) el.style.setProperty('--cov-fill', fill);
        }
      }
    }
  }

  function renderSparklineSvg(sym, tf, domainStart, domainEnd) {
    const series = readLoadedCloses(sym, tf);
    if (!series || series.times.length < 4 || !(domainEnd > domainStart)) return '';
    const { times, close } = series;
    const n = times.length;
    const samples = 140;
    const pts = [];
    let minLog = Infinity;
    let maxLog = -Infinity;
    for (let s = 0; s < samples; s++) {
      const idx = Math.min(n - 1, Math.floor((s / (samples - 1)) * (n - 1)));
      const cl = close[idx];
      if (!(cl > 0)) continue;
      const lv = Math.log(cl);
      if (lv < minLog) minLog = lv;
      if (lv > maxLog) maxLog = lv;
      const x = ((times[idx] - domainStart) / (domainEnd - domainStart)) * 1000;
      pts.push([x, lv]);
    }
    if (pts.length < 3 || !(maxLog > minLog)) return '';
    const d = pts.map(([x, lv], i) => {
      const y = 8 + (1 - (lv - minLog) / (maxLog - minLog)) * 62;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    return `<svg class="cov-sparkline" viewBox="0 0 1000 84" preserveAspectRatio="none" aria-hidden="true">`
      + `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>`
      + `</svg>`;
  }

  function estimateTrackWidthPx() {
    const existing = document.getElementById('covMainTrack') || document.querySelector('#coverageAtlasModal .cov-track-stage');
    if (existing && existing.clientWidth >= 140) return existing.clientWidth;
    const body = document.getElementById('covAtlasBody');
    if (body && body.clientWidth >= 240) return Math.max(220, body.clientWidth - 84);
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1220;
    const modalW = vw <= 820 ? vw : Math.min(1220, vw * 0.95);
    return Math.max(220, Math.floor(modalW - (vw <= 820 ? 54 : 88)));
  }

  function renderYearTicksHtml(domainStart, domainEnd, widthPx) {
    if (!C() || !(domainEnd > domainStart)) return '';
    const w = widthPx || estimateTrackWidthPx();
    const ticks = C().computeYearTicks(domainStart, domainEnd, w, { labelWidthPx: 38, minGapPx: 14 });
    return ticks.map(t => `<span class="cov-yr-tick is-${t.align}" style="left:${t.pct}%">${t.year}</span>`).join('');
  }

  function syncTrackYearTicksAfterLayout(trackEl, yearsEl, ds, de, usedW) {
    if (!trackEl || !yearsEl || !(de > ds)) return;
    requestAnimationFrame(() => {
      if (!trackEl.isConnected || !yearsEl.isConnected) return;
      const realW = trackEl.clientWidth;
      if (realW >= 140 && Math.abs(realW - usedW) > 16) {
        yearsEl.innerHTML = renderYearTicksHtml(ds, de, realW);
      }
    });
  }

  function renderHeatLegendHtml(compact = false) {
    const labels = ['0×', '1×', '2×', '3×', '4×', '5+×'];
    return `<div class="cov-legend${compact ? ' is-compact' : ''}" title="柱高代表该时段覆盖比例，颜色代表覆盖区间平均复盘次数 (0× 未复盘 → 1× 靛蓝 → 2× 紫 → 3× 玫红 → 4× 炽橙 → 5+× 琥珀金)">`
      + `<span class="cov-leg-lbl">均次色阶</span>`
      + `<span class="cov-leg-steps">`
      + [0, 1, 2, 3, 4, 5].map(lv => {
        const tip = lv === 0 ? '未复盘 (0次)' : (lv === 5 ? '平均重刷 5 次及以上' : `平均已复盘 ${lv} 次`);
        return `<span class="cov-leg-item" title="${tip}"><i class="cov-leg-sw cov-h${lv}"></i><span>${labels[lv]}</span></span>`;
      }).join('')
      + `</span>`
      + `</div>`;
  }

  function renderDepthPillHtml(maxDepth) {
    const d = Math.max(0, Math.floor(Number(maxDepth) || 0));
    const lv = C() ? C().depthToHeatLevel(d) : Math.min(5, d);
    if (d <= 0) return `<span class="cov-depth-pill lv-0">—</span>`;
    return `<span class="cov-depth-pill lv-${lv}" title="最高重刷 ${d} 次">${d}×</span>`;
  }

  // ==================== 4. 顶栏微胶囊 & 含 36 槽热力 DNA 的悬停速览浮卡 ====================
  function maybeCelebrateMilestone(pill, sym, tf, cur, masked) {
    if (masked || !cur || !(cur.totalBars > 0) || !C()) return;
    const k = C().keyOf(sym, tf);
    const idx = C().MILESTONES.findIndex(m => m.id === cur.milestone?.id);
    if (idx < 0) return;
    if (!(k in ST.lastMilestoneByKey)) {
      ST.lastMilestoneByKey[k] = idx;
      return;
    }
    const prevIdx = ST.lastMilestoneByKey[k];
    ST.lastMilestoneByKey[k] = idx;
    if (idx > prevIdx && cur.pct > 0) {
      if (pill && !prefersReducedMotion()) {
        pill.classList.remove('cov-pill-pulse');
        requestAnimationFrame(() => {
          pill.classList.add('cov-pill-pulse');
          setTimeout(() => pill.classList.remove('cov-pill-pulse'), 950);
        });
      }
      root.showToast?.(`🏆 里程碑晋升：${sym} ${tf} 达成「${cur.milestone.label}」(${fmtPct(cur.pct, 1)})！`, 'ok', 3600);
    }
  }

  function renderTopbarPill() {
    const pill = document.getElementById('coveragePill');
    if (!pill || !C()) return;
    const tf = readCurrentTf();
    const sym = readCurrentSym();
    const port = computePortfolio(tf, 'all');
    ST.topPortfolio = port;
    if (!port) return;

    const masked = isBlindMasked();
    const cur = port.bySymbol[sym];
    const shownPct = masked ? port.all.pct : (cur?.pct ?? 0);
    const buckets = (!masked && cur && cur.totalBars > 0) ? C().buildDnaBuckets(cur, 18) : null;

    pill.classList.toggle('is-zero', shownPct <= 0);
    pill.classList.toggle('is-blind', masked);
    updatePillIncremental(pill, {
      pct: shownPct,
      textHtml: `${masked ? '全史 ' : ''}<b>${fmtPct(shownPct, 1)}</b>`,
      buckets,
      size: 15,
      stroke: 2.1,
      dnaCount: 18,
      dnaCls: 'cov-mini-dna',
    });

    maybeCelebrateMilestone(pill, sym, tf, cur, masked);

    pill.title = masked
      ? `全市场历史复盘覆盖 ${fmtPct(port.all.pct, 1)} · 盲测期间隐藏当前品种进度防泄题`
      : `${sym} ${tf} 已复盘 ${fmtPct(shownPct, 1)} (${fmtNum(cur?.coveredBars || 0)}/${fmtNum(cur?.totalBars || 0)} 根) · 点击打开历史复盘时光图谱`;

    const tip = document.getElementById('covHoverTip');
    if (tip && !tip.hidden) renderHoverTipContent(tip, port, sym, tf, masked);
  }

  function renderHoverTipContent(tip, port, sym, tf, masked) {
    const cur = port.bySymbol[sym];
    const core = port.core;
    const all = port.all;
    const tipBuckets = (!masked && cur && cur.totalBars > 0) ? C().buildDnaBuckets(cur, 36) : null;

    tip.innerHTML = `
      <div class="cov-tip-head">
        <b>历史复盘进度</b>
        <span class="cov-badge tone-${(masked ? all.milestone : (cur?.milestone || all.milestone)).tone}">${(masked ? all.milestone : (cur?.milestone || all.milestone)).label}</span>
      </div>
      ${masked ? `<div class="cov-tip-blind">盲测进行中 · 已隐藏当前品种进度与年份分布</div>` : `
      <div class="cov-tip-row is-main">
        <span class="cov-tip-k"><b>${esc(sym)}</b> <em>${esc(tf)}</em></span>
        <span class="cov-tip-v">${fmtPct(cur?.pct || 0, 1)}</span>
      </div>
      <div class="cov-tip-sub">已刷 ${fmtNum(cur?.coveredBars || 0)} / ${fmtNum(cur?.totalBars || 0)} 根${cur?.maxDepth ? ` · 最高重刷 <b>${cur.maxDepth}×</b>` : ''}</div>
      ${tipBuckets ? `
      <div class="cov-tip-dna-wrap">
        ${renderMiniDnaHtml(tipBuckets, 'cov-tip-dna', 20)}
        <div class="cov-tip-dna-axis">
          <span>${fmtYmd(cur.domainStart).slice(0, 4)}</span>
          <span>双通道分布（柱高=覆盖 · 色深=均次）</span>
          <span>${fmtYmd(cur.domainEnd).slice(0, 4)}</span>
        </div>
      </div>` : ''}
      `}
      <div class="cov-tip-div"></div>
      <div class="cov-tip-row">
        <span class="cov-tip-k">S/A 核心池 (${core.touched}/${core.count})</span>
        <span class="cov-tip-v">${fmtPct(core.pct, 1)}</span>
      </div>
      <div class="cov-tip-bar"><i style="width:${Math.min(100, core.pct)}%;background:${toneColorForPct(core.pct)}"></i></div>
      <div class="cov-tip-row">
        <span class="cov-tip-k">全市场 (${all.touched}/${all.count})</span>
        <span class="cov-tip-v">${fmtPct(all.pct, 1)}</span>
      </div>
      <div class="cov-tip-bar"><i style="width:${Math.min(100, all.pct)}%;background:${toneColorForPct(all.pct)}"></i></div>
      <div class="cov-tip-foot">累计去重 ${fmtNum(all.coveredBars)} 根 ≈ ${all.yearsCovered} 年 · 点击打开时光图谱</div>
    `;
  }

  function showHoverTip() {
    if (ST.atlasOpen) return;
    const pill = document.getElementById('coveragePill');
    const port = ensureTopPortfolio();
    if (!pill || !port) return;
    let tip = document.getElementById('covHoverTip');
    if (!tip) {
      tip = document.createElement('div');
      tip.id = 'covHoverTip';
      tip.className = 'cov-hover-tip';
      tip.setAttribute('role', 'tooltip');
      document.body.appendChild(tip);
    }
    renderHoverTipContent(tip, port, readCurrentSym(), readCurrentTf(), isBlindMasked());
    tip.hidden = false;
    const r = pill.getBoundingClientRect();
    const tw = Math.min(286, window.innerWidth - 16);
    const left = Math.max(8, Math.min(window.innerWidth - tw - 8, r.right - tw));
    tip.style.left = `${left}px`;
    tip.style.top = `${r.bottom + 7}px`;
  }

  function hideHoverTip() {
    const tip = document.getElementById('covHoverTip');
    if (tip) tip.hidden = true;
  }

  // ==================== 5. 主图底边超细热力时光轨（精确/段分离 + 安全跳转撤销） ====================
  function clearRailPin() {
    ST.railPinnedTs = null;
    ST.railPinnedRatio = null;
    const pin = document.getElementById('covRailPin');
    const tip = document.getElementById('covRailTip');
    if (pin) pin.hidden = true;
    if (tip) {
      tip.classList.remove('is-pinned');
      tip.hidden = true;
    }
  }

  function renderBottomRail() {
    const rail = document.getElementById('coverageRail');
    if (!rail || !C()) return;
    const masked = isBlindMasked();
    const sym = readCurrentSym();
    const port = ensureTopPortfolio();
    const cov = port?.bySymbol?.[sym];
    const shouldShow = ST.railEnabled && !masked && cov && cov.totalBars > 0;
    rail.hidden = !shouldShow;
    if (!shouldShow) { clearRailPin(); return; }

    const railW = rail.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 960);
    const nBuckets = C().computeAdaptiveBucketCount(railW, { min: 48, max: 140, pxPerCell: 6 });
    const buckets = C().buildDnaBuckets(cov, nBuckets);
    ST.lastRailCov = cov;
    ST.lastRailBuckets = buckets;

    let cells = rail.querySelector('.cov-rail-cells');
    if (!cells) {
      rail.innerHTML = `<div class="cov-rail-cells"></div>`
        + `<div class="cov-rail-needle" id="covRailNeedle" hidden></div>`
        + `<div class="cov-rail-pin" id="covRailPin" hidden></div>`
        + `<div class="cov-rail-tip" id="covRailTip" hidden></div>`;
      cells = rail.querySelector('.cov-rail-cells');
    }

    if (cells.children.length !== buckets.length) {
      cells.innerHTML = buckets.map((b, i) => {
        const fill = b.level > 0 ? Math.max(38, b.fillPct || 0) : 0;
        return `<i class="${b.level > 0 ? `has-cov cov-h${b.level}` : 'cov-h0'}" style="--cov-fill:${fill}%" data-bi="${i}"></i>`;
      }).join('');
    } else {
      const nodes = cells.children;
      for (let i = 0; i < buckets.length; i++) {
        const b = buckets[i];
        const el = nodes[i];
        const cls = b.level > 0 ? `has-cov cov-h${b.level}` : 'cov-h0';
        const fill = b.level > 0 ? `${Math.max(38, b.fillPct || 0)}%` : '0%';
        if (el.className !== cls) el.className = cls;
        if (el.style.getPropertyValue('--cov-fill') !== fill) el.style.setProperty('--cov-fill', fill);
      }
    }

    const curReplay = typeof replayT !== 'undefined' ? replayT : null;
    syncReplayCursor(curReplay);
  }

  function syncReplayCursor(ts) {
    const needle = document.getElementById('covRailNeedle');
    const cov = ST.lastRailCov;
    if (!needle || !cov || !(cov.domainEnd > cov.domainStart) || !Number.isFinite(ts) || isBlindMasked()) {
      if (needle) needle.hidden = true;
      return;
    }
    const pct = Math.max(0, Math.min(100, ((ts - cov.domainStart) / (cov.domainEnd - cov.domainStart)) * 100));
    needle.style.left = `${pct.toFixed(2)}%`;
    needle.hidden = false;
  }

  function formatRailPointHtml(cov, b, ts) {
    const exact = C().queryDepthAt(cov, ts);
    if (exact.depth > 0) {
      const peak = b && b.maxDepth > exact.depth ? ` · 本段最高 ${b.maxDepth}×` : '';
      return `<i class="cov-dot cov-h${exact.level}"></i><b>${fmtYmd(ts)}</b>`
        + `<span>该日 ${exact.depth} 次 (${fmtSourceBreakdown(exact)})${peak}</span>`;
    }
    if (b && b.maxDepth > 0) {
      const pct = Math.round((b.coveredRatio || 0) * 100);
      return `<i class="cov-dot cov-h0"></i><b>${fmtYmd(ts)}</b>`
        + `<span>该日未复盘 · 本段覆盖 ${pct}% (均 ${b.avgDepth}× / 高 ${b.maxDepth}×)</span>`;
    }
    return `<i class="cov-dot cov-h0"></i><b>${fmtYmd(ts)}</b><span>未复盘 · 点击定位复盘</span>`;
  }

  function executeRailJump(ts, cov) {
    clearRailPin();
    if (typeof enterReplay !== 'function') return;
    const prevTs = (typeof replayT !== 'undefined' && Number.isFinite(replayT)) ? replayT : null;
    enterReplay(ts, { ignoreSaved: true, silent: true });
    if (prevTs != null) {
      root.showToast?.(`▶ 已从时光轨跳转至 ${cov.sym} ${fmtYmd(ts)}`, 'info', {
        ms: 6000,
        tag: 'cov-rail-jump',
        action: {
          label: `↶ 回到 ${fmtYmd(prevTs)}`,
          onClick: () => enterReplay(prevTs, { ignoreSaved: true, silent: true }),
        },
      });
    } else {
      root.showToast?.(`▶ 已从时光轨进入复盘：${cov.sym} ${fmtYmd(ts)}`, 'info', {
        ms: 5500,
        tag: 'cov-rail-jump',
        action: {
          label: '↶ 退出复盘',
          onClick: () => { if (typeof exitReplay === 'function') exitReplay(); },
        },
      });
    }
  }

  function bindRailEvents() {
    const rail = document.getElementById('coverageRail');
    if (!rail || rail._covBound) return;
    rail._covBound = true;

    rail.addEventListener('mousemove', e => {
      if (ST.railPinnedTs != null) return;
      const cov = ST.lastRailCov;
      const buckets = ST.lastRailBuckets;
      const tip = document.getElementById('covRailTip');
      if (!cov || !buckets || !tip) return;
      const rect = rail.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const bi = Math.min(buckets.length - 1, Math.floor(ratio * buckets.length));
      const ts = Math.round(cov.domainStart + ratio * (cov.domainEnd - cov.domainStart));
      tip.innerHTML = formatRailPointHtml(cov, buckets[bi], ts);
      tip.classList.remove('is-pinned');
      tip.hidden = false;
      const half = Math.min(170, rect.width / 2 - 8);
      const clampedX = Math.max(half, Math.min(rect.width - half, e.clientX - rect.left));
      tip.style.left = `${clampedX}px`;
    });

    rail.addEventListener('mouseleave', () => {
      if (ST.railPinnedTs != null) return;
      const tip = document.getElementById('covRailTip');
      if (tip) tip.hidden = true;
    });

    rail.addEventListener('click', e => {
      const goBtn = e.target.closest('[data-rail-go]');
      if (goBtn) {
        e.stopPropagation();
        const ts = Number(goBtn.dataset.railGo);
        if (ST.lastRailCov && Number.isFinite(ts)) executeRailJump(ts, ST.lastRailCov);
        return;
      }
      if (e.target.closest('[data-rail-cancel]')) {
        e.stopPropagation();
        clearRailPin();
        return;
      }
      const cov = ST.lastRailCov;
      const buckets = ST.lastRailBuckets;
      if (!cov || !(cov.domainEnd > cov.domainStart)) return;
      const rect = rail.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const bi = buckets ? Math.min(buckets.length - 1, Math.floor(ratio * buckets.length)) : 0;
      const ts = Math.round(cov.domainStart + ratio * (cov.domainEnd - cov.domainStart));

      const needConfirm = isReplayActive() || isTouchLike(e);
      if (needConfirm) {
        if (ST.railPinnedTs != null && ST.railPinnedRatio != null && Math.abs(ratio - ST.railPinnedRatio) < 0.025) {
          executeRailJump(ST.railPinnedTs, cov);
          return;
        }
        ST.railPinnedTs = ts;
        ST.railPinnedRatio = ratio;
        const pin = document.getElementById('covRailPin');
        const tip = document.getElementById('covRailTip');
        if (pin) {
          pin.style.left = `${(ratio * 100).toFixed(2)}%`;
          pin.hidden = false;
        }
        if (tip) {
          const actLbl = isReplayActive() ? '▶ 确认跳转' : '▶ 从此复盘';
          tip.innerHTML = `${formatRailPointHtml(cov, buckets?.[bi], ts)}`
            + `<button type="button" class="cov-rt-go" data-rail-go="${ts}">${actLbl}</button>`
            + `<button type="button" class="cov-rt-x" data-rail-cancel="1" aria-label="取消">✕</button>`;
          tip.classList.add('is-pinned');
          tip.hidden = false;
          const half = Math.min(185, rect.width / 2 - 6);
          const clampedX = Math.max(half, Math.min(rect.width - half, e.clientX - rect.left));
          tip.style.left = `${clampedX}px`;
        }
        return;
      }

      executeRailJump(ts, cov);
    });
  }

  // ==================== 6. 弹窗按需懒加载代理 ====================
  function openAtlas(opts = {}) {
    if (_atlasImpl) {
      _atlasImpl.openAtlas(opts);
      return;
    }
    if (root.LazyFeatures?.ensure) {
      return root.LazyFeatures.ensure('coverage')
        .then(() => _atlasImpl?.openAtlas?.(opts))
        .catch(err => {
          console.warn('[lazy:coverage]', err);
          root.showToast?.('⚠ 复盘覆盖弹窗加载失败，请刷新重试', 'warn', 2600);
        });
    }
  }

  function closeAtlas() {
    _atlasImpl?.closeAtlas?.();
  }

  // ==================== 7. 加密复盘内嵌微胶囊渲染供 31-crypto-drill-ui.js 调用 ====================
  function renderCryptoPill(el, { tf = '1H', symbols = ['BTC', 'ETH', 'SOL'], blindMasked = false } = {}) {
    if (!el || !C()) return;
    const cry = computeCrypto('all');
    ST.lastCrypto = cry;
    const grp = cry?.matrix?.[tf];
    if (!grp) return;

    let pct = 0;
    let tot = 0;
    let cov = 0;
    let maxD = 0;
    let buckets = null;

    if (blindMasked) {
      pct = grp.pct;
      tot = grp.totalBars;
      cov = grp.coveredBars;
      maxD = grp.maxDepth;
    } else {
      const syms = Array.isArray(symbols) && symbols.length ? symbols : ['BTC'];
      for (const s of syms) {
        const sc = grp.bySymbol[s];
        if (!sc) continue;
        tot += sc.totalBars;
        cov += sc.coveredBars;
        if (sc.maxDepth > maxD) maxD = sc.maxDepth;
      }
      pct = tot > 0 ? Math.min(100, +((cov / tot) * 100).toFixed(4)) : 0;
      const anchorSym = syms[0];
      if (grp.bySymbol[anchorSym]) buckets = C().buildDnaBuckets(grp.bySymbol[anchorSym], 14);
    }

    el.classList.toggle('is-zero', pct <= 0);
    el.classList.toggle('is-blind', !!blindMasked);
    updatePillIncremental(el, {
      pct,
      textHtml: `${esc(tf)} <b>${fmtPct(pct, 1)}</b>`,
      buckets,
      size: 14,
      stroke: 2,
      dnaCount: 14,
      dnaCls: 'cov-mini-dna is-sm',
    });
    el.title = blindMasked
      ? `加密 ${tf} 盲测进行中 · 仅显示三币总覆盖率 ${fmtPct(pct, 2)} 防泄题`
      : `加密 ${tf} (${(symbols || ['BTC']).join('/')}) 历史覆盖 ${fmtPct(pct, 2)} (${fmtNum(cov)}/${fmtNum(tot)} 根${maxD ? ` · 最高 ${maxD}×` : ''}) · 点击查看历史时光图谱`;
  }

  function getSummaryLabel() {
    const port = ensureTopPortfolio();
    if (!port) return '历史覆盖';
    if (isBlindMasked()) return `历史覆盖 · 全史 ${fmtPct(port.all.pct, 1)}`;
    const sym = readCurrentSym();
    const cur = port.bySymbol?.[sym];
    return `历史覆盖 ${fmtPct(cur?.pct || 0, 1)}`;
  }

  function setRailEnabled(on) {
    ST.railEnabled = !!on;
    try { localStorage.setItem(RAIL_PREF_KEY, ST.railEnabled ? '1' : '0'); } catch {}
    renderBottomRail();
  }

  function refresh() {
    if (!C()) return;
    ST.initialBootDone = true;
    renderTopbarPill();
    renderBottomRail();
    if (ST.atlasOpen) _atlasImpl?.refreshAtlasIfOpen?.();
  }

  function scheduleRefresh() {
    // 首屏尚未完成出图时避免抢占主线程；出图后 00-app-core / 启动延时自动补刷
    if (!ST.initialBootDone && !ST.atlasOpen && typeof _hasInitialData !== 'undefined' && !_hasInitialData) {
      return;
    }
    if (ST.rafId) return;
    ST.rafId = requestAnimationFrame(() => {
      ST.rafId = 0;
      refresh();
    });
  }

  function init() {
    if (ST.initialized) { refresh(); return; }
    ST.initialized = true;

    const pill = document.getElementById('coveragePill');
    if (pill) {
      pill.addEventListener('pointerenter', () => {
        root.LazyFeatures?.ensure?.('coverage')?.catch?.(() => {});
      }, { once: true, passive: true });
      pill.addEventListener('click', () => openAtlas({ tab: 'market' }));
      pill.addEventListener('mouseenter', () => {
        clearTimeout(ST.hoverTipTimer);
        ST.hoverTipTimer = setTimeout(showHoverTip, 120);
      });
      pill.addEventListener('mouseleave', () => {
        clearTimeout(ST.hoverTipTimer);
        hideHoverTip();
      });
    }

    bindRailEvents();

    document.addEventListener('keydown', e => {
      if (ST.atlasOpen) {
        _atlasImpl?.handleAtlasKeyDown?.(e);
        return;
      }
      if (ST.railPinnedTs != null) {
        if (e.key === 'Escape') {
          e.preventDefault();
          clearRailPin();
        } else if (e.key === 'Enter' && ST.lastRailCov) {
          e.preventDefault();
          executeRailJump(ST.railPinnedTs, ST.lastRailCov);
        }
      }
    }, true);

    document.addEventListener('pointerdown', e => {
      if (ST.railPinnedTs != null && !e.target.closest('#coverageRail')) {
        clearRailPin();
      }
    });

    window.addEventListener('resize', () => {
      clearTimeout(ST.resizeTimer);
      ST.resizeTimer = setTimeout(() => {
        renderBottomRail();
        if (ST.atlasOpen && ST.atlasView === 'detail') {
          _atlasImpl?.refreshAtlasIfOpen?.();
        }
      }, 150);
    });

    const ps = getPracticeStore();
    if (ps) {
      ps.ready?.then?.(() => {
        bumpDataRev();
        scheduleRefresh();
      });
      ps.onChange?.(ev => {
        if (ev?.silent && ev?.session?.cond === '进行中') return;
        bumpDataRev();
        scheduleRefresh();
      });
    }

    window.addEventListener('chanlun:tags-changed', () => {
      bumpDataRev();
      if (ST.atlasOpen && ST.atlasView === 'detail') scheduleRefresh();
    });
    window.addEventListener('storage', e => {
      if (e.key === 'chan_journal_v1') {
        bumpDataRev();
        if (ST.atlasOpen && ST.atlasView === 'detail') scheduleRefresh();
      }
    });

    // 首屏零阻塞：把 manifest 拉取与初次覆盖聚合延后到首图渲染之后
    const bootCoverage = () => {
      ST.initialBootDone = true;
      ensureManifest();
      scheduleRefresh();
    };
    setTimeout(bootCoverage, 220);
  }

  const CoverageUI = {
    init,
    refresh,
    scheduleRefresh,
    openAtlas,
    closeAtlas,
    syncReplayCursor,
    renderCryptoPill,
    setRailEnabled,
    getSummaryLabel,
    isOpen: () => ST.atlasOpen,
    _registerAtlas(api) {
      _atlasImpl = api;
    },
    _bridge: {
      C,
      ST,
      esc,
      getPracticeStore,
      getMarketGroups,
      getCoreSymbols,
      isBlindMasked,
      fmtPct,
      fmtNum,
      fmtYmd,
      fmtYmdHmUtc,
      fmtSourceBreakdown,
      toneColorForPct,
      symbolDisplayName,
      symbolCategoryLabel,
      sourceLabel,
      fmtPxSmart,
      fmtSignedU,
      fmtCompactU,
      fmtSignedR,
      fmtTradeTimeShort,
      fmtDurBrief,
      fmtSessionPracticeTime,
      ReplayCoverage,
      resetDetailRecordState,
      saveAtlasPrefs,
      readCurrentSym,
      readCurrentTf,
      computePortfolio,
      computeCrypto,
      getAnalyticsIndex,
      getStateFingerprint,
      ensureManifest,
      renderRingSvg,
      renderSparklineSvg,
      estimateTrackWidthPx,
      renderYearTicksHtml,
      syncTrackYearTicksAfterLayout,
      renderHeatLegendHtml,
      renderDepthPillHtml,
      hideHoverTip,
      clearRailPin,
      setRailEnabled,
    },
  };

  root.CoverageUI = CoverageUI;
  root.isCoverageAtlasOpen = () => ST.atlasOpen;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else setTimeout(init, 0);
  }
})(typeof window !== 'undefined' ? window : globalThis);
