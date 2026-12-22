// js/32-coverage-ui.js — 历史复盘覆盖进度挂件、底边时光轨与「历史复盘时光图谱 (History Coverage Atlas)」
// 视觉核心: 双通道热力（颜色深浅 = 平均复盘次数 1×~5×+，填充高度 = 桶内覆盖比例）
//   1) 顶栏微胶囊 (#coveragePill)：增量更新 SVG 环形进度 + 百分比 + 18槽 DNA + 里程碑脉冲 + 含36槽热力条的玻璃悬停浮卡
//   2) 主图底边超细时光轨 (#coverageRail)：自适应热力轨 + 复盘游标针 + 精确/桶段双层提示 + 复盘态/触屏二次确认与撤销
//   3) 历史复盘时光图谱弹窗 (#coverageAtlasModal)：状态隔离 + 局部重绘保滚动 + 焦点陷阱 + 拖拽框选区间 + 58 品种矩阵 + 加密互动轨
(function (root) {
  'use strict';

  const COV_STORAGE_KEY = 'chan_replay_coverage_v1';
  const RAIL_PREF_KEY = 'chanlun.cov.rail.v1';
  const ATLAS_PREF_KEY = 'chanlun.cov.atlas.v1';
  const C = () => root.CoverageCore;

  const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));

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

  function fmtPct(pct, digits = 1) {
    const n = Number(pct) || 0;
    if (n <= 0) return '0%';
    if (n > 0 && n < 0.1) return '<0.1%';
    if (n >= 99.95) return '100%';
    return `${n.toFixed(digits)}%`;
  }

  function fmtNum(n) {
    const v = Math.round(Number(n) || 0);
    return v.toLocaleString('en-US');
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
    if (p < 5) return '#60a5fa';
    if (p < 15) return '#818cf8';
    if (p < 35) return '#8b5cf6';
    if (p < 60) return '#ec4899';
    if (p < 85) return '#f97316';
    return '#f59e0b';
  }

  function symbolDisplayName(sym) {
    const opt = document.querySelector(`#symSelect option[value="${CSS.escape ? CSS.escape(sym) : sym}"]`);
    if (opt) {
      const txt = opt.textContent || '';
      const idx = txt.indexOf('·');
      if (idx >= 0) return txt.slice(idx + 1).trim();
    }
    const map = { BTC: '比特币', ETH: '以太坊', SOL: 'Solana' };
    return map[sym] || sym;
  }

  function symbolCategoryLabel(sym) {
    const groups = getMarketGroups();
    for (const [mkt, syms] of Object.entries(groups)) {
      if (Array.isArray(syms) && syms.includes(sym)) return mkt;
    }
    return '其他';
  }

  function sourceLabel(src) {
    if (src === 'trainer') return '仅盲测';
    if (src === 'manual') return ST.atlasTab === 'crypto' ? '仅自由复盘' : '仅手动/补录';
    return '全部口径';
  }

  function readJournalRecords() {
    try {
      const raw = JSON.parse(localStorage.getItem('chan_journal_v1') || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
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
    return `${sign}${abs.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })} U`;
  }

  function fmtCompactU(v) {
    const n = Number(v) || 0;
    const abs = Math.abs(n);
    const sign = n > 0 ? '+' : (n < 0 ? '-' : '');
    if (abs >= 1000000) return `${sign}${(abs / 1000000).toFixed(2).replace(/\.?0+$/, '')}M`;
    if (abs >= 10000) return `${sign}${(abs / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    if (abs >= 1000) return `${sign}${Math.round(abs).toLocaleString('en-US')}`;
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

  // ==================== 2. 状态管理（顶栏与图谱严格隔离） ====================
  const ST = {
    manifest: null,
    manifestLoading: false,
    railEnabled: true,
    atlasOpen: false,
    atlasTab: 'market',       // 'market' | 'crypto'
    atlasView: 'overview',    // 'overview' | 'detail'
    atlasRenderedKey: null,   // `${atlasTab}:${atlasView}`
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
    const opts = [...document.querySelectorAll('#symSelect option')].map(o => o.value).filter(Boolean);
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
    const manSyms = getManifestSymbols();
    const symbols = getAllSymbolList(manSyms);
    const timesByKey = readLoadedTimesMap();
    const sessions = getAllSessions();
    const manualStore = ReplayCoverage.getStore();
    return C().aggregatePortfolioCoverage({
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
  }

  function ensureTopPortfolio() {
    const tf = readCurrentTf();
    if (!ST.topPortfolio || ST.topPortfolio.tf !== tf) {
      ST.topPortfolio = computePortfolio(tf, 'all');
    }
    return ST.topPortfolio;
  }

  function computeCrypto(sourceFilter = 'all') {
    if (!C()) return null;
    return C().aggregateCryptoCoverage({
      sessions: getAllSessions(),
      manualStore: ReplayCoverage.getStore(),
      includeTrainer: sourceFilter !== 'manual',
      includeManual: sourceFilter !== 'trainer',
    });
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
      + `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>`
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
        void pill.offsetWidth;
        pill.classList.add('cov-pill-pulse');
        setTimeout(() => pill.classList.remove('cov-pill-pulse'), 950);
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
        // 已钉在同一位置再次点击即直接确认跳转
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

  // ==================== 6. 「历史复盘时光图谱」浮层（局部重绘 + 焦点陷阱 + 拖拽框选） ====================
  function ensureAtlasHost() {
    let host = document.getElementById('coverageAtlasRoot');
    if (!host) {
      host = document.createElement('div');
      host.id = 'coverageAtlasRoot';
      host.hidden = true;
      document.body.appendChild(host);
    }
    return host;
  }

  function setBackgroundInert(on) {
    if (on) {
      ST.inertEls = [];
      for (const el of document.body.children) {
        if (!el || el.id === 'coverageAtlasRoot' || el.id === 'toastHost') continue;
        if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'LINK') continue;
        if (!el.inert) {
          el.inert = true;
          ST.inertEls.push(el);
        }
      }
    } else {
      for (const el of ST.inertEls) {
        try { el.inert = false; } catch {}
      }
      ST.inertEls = [];
    }
  }

  function getFocusableInModal(modal) {
    if (!modal) return [];
    const sel = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return [...modal.querySelectorAll(sel)].filter(el => {
      if (el.hidden || el.closest('[hidden]')) return false;
      return el.offsetParent !== null || el === document.activeElement;
    });
  }

  function isAtlasInputFocused() {
    const host = document.getElementById('coverageAtlasRoot');
    const act = document.activeElement;
    if (!host || !act || !host.contains(act)) return false;
    return act.tagName === 'INPUT' || act.tagName === 'SELECT' || act.tagName === 'TEXTAREA';
  }

  function withPreservedAtlasScroll(fn) {
    const body = document.getElementById('covAtlasBody');
    const y = body ? body.scrollTop : 0;
    fn();
    if (body) body.scrollTop = y;
  }

  function openAtlas(opts = {}) {
    hideHoverTip();
    clearRailPin();
    ensureManifest();
    if (!ST.atlasOpen) {
      ST.openerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    ST.atlasOpen = true;
    ST.atlasRenderedKey = null;
    ST.atlasOverviewScroll = 0;
    ST.deferredAtlasRefresh = false;

    if (opts.tab === 'crypto' || opts.tab === 'market') ST.atlasTab = opts.tab;
    else ST.atlasTab = root.isCryptoDrillOpen?.() ? 'crypto' : 'market';

    if (opts.tf === '1D' || opts.tf === '1W') ST.atlasTf = opts.tf;
    else ST.atlasTf = readCurrentTf();

    if (opts.cryptoTf && ['4H', '1H', '15m'].includes(opts.cryptoTf)) ST.atlasCryptoTf = opts.cryptoTf;
    if (opts.cryptoSym && ['BTC', 'ETH', 'SOL'].includes(opts.cryptoSym)) ST.atlasCryptoSym = opts.cryptoSym;
    ST.atlasSym = opts.sym || readCurrentSym();
    ST.atlasView = (opts.view === 'detail' && !(ST.atlasTab === 'market' && isBlindMasked())) ? 'detail' : 'overview';

    ST.selectedTs = null;
    ST.selectedRange = null;
    ST.pendingBfConfirm = null;
    ST.pendingClearKey = null;
    resetDetailRecordState();

    renderAtlasShell();
    renderAtlasTabContent(true);
    setBackgroundInert(true);

    requestAnimationFrame(() => {
      const target = ST.atlasView === 'detail'
        ? document.querySelector('#coverageAtlasModal [data-cov-act="back-overview"]')
        : document.querySelector('#coverageAtlasModal .cov-atlas-tabs [aria-selected="true"]');
      const modal = document.getElementById('coverageAtlasModal');
      (target || modal)?.focus?.({ preventScroll: true });
    });
  }

  function closeAtlas() {
    if (!ST.atlasOpen) return;
    ST.atlasOpen = false;
    ST.atlasView = 'overview';
    ST.atlasRenderedKey = null;
    ST.atlasOverviewScroll = 0;
    ST.deferredAtlasRefresh = false;
    ST.pendingBfConfirm = null;
    ST.pendingClearKey = null;
    setBackgroundInert(false);
    const host = document.getElementById('coverageAtlasRoot');
    if (host) { host.hidden = true; host.innerHTML = ''; }
    const opener = ST.openerEl;
    ST.openerEl = null;
    if (opener && opener.isConnected) {
      try { opener.focus({ preventScroll: true }); } catch {}
    }
    scheduleRefresh();
  }

  function renderAtlasShell() {
    const host = ensureAtlasHost();
    host.hidden = false;
    if (host.querySelector('#coverageAtlasModal')) {
      renderAtlasHeader();
      return;
    }
    host.innerHTML = `
      <div class="cov-backdrop" data-cov-act="close"></div>
      <section class="cov-atlas" id="coverageAtlasModal" role="dialog" aria-modal="true" aria-labelledby="covAtlasTitle" tabindex="-1">
        <header class="cov-atlas-head" id="covAtlasHead"></header>
        <div class="cov-atlas-body" id="covAtlasBody" role="tabpanel"></div>
      </section>
    `;
    renderAtlasHeader();
  }

  function renderAtlasHeader() {
    const head = document.getElementById('covAtlasHead');
    if (!head) return;

    if (ST.atlasView === 'detail') {
      if (ST.atlasTab === 'crypto') {
        const sym = ST.atlasCryptoSym || 'BTC';
        const tf = ST.atlasCryptoTf || '1H';
        const sc = ST.lastCrypto?.matrix?.[tf]?.bySymbol?.[sym];
        const ms = sc?.milestone;
        const dotColor = sym === 'BTC' ? '#f59e0b' : (sym === 'ETH' ? '#818cf8' : '#06b6d4');
        head.innerHTML = `
          <div class="cov-detail-nav">
            <button type="button" class="cov-back-btn" data-cov-act="back-overview" aria-label="返回总览 (Esc)">← 返回总览</button>
            <div class="cov-detail-heading">
              <span class="cov-sym-dot" style="background:${dotColor}"></span>
              <h2 id="covAtlasTitle">${esc(sym)}</h2>
              <span class="cov-detail-name">${esc(symbolDisplayName(sym))}</span>
              <span class="cov-tf-chip">加密 ${esc(tf)}</span>
              ${ms ? `<span class="cov-badge tone-${ms.tone}">${ms.label}</span>` : ''}
            </div>
          </div>
          <div class="cov-head-right">
            <button type="button" class="btn btn-primary cov-xs-btn" data-cov-act="open-crypto" data-sym="${esc(sym)}" data-tf="${esc(tf)}">▶ 去加密复盘</button>
            <button type="button" class="btn cov-close-btn" data-cov-act="close" aria-label="关闭 (Esc)">✕</button>
          </div>
        `;
        return;
      }

      const ctx = getAtlasMarketContext();
      const sym = ctx?.sym || ST.atlasSym;
      const cur = ctx?.cur;
      const masked = !!ctx?.masked;
      const ms = cur?.milestone;
      head.innerHTML = `
        <div class="cov-detail-nav">
          <button type="button" class="cov-back-btn" data-cov-act="back-overview" aria-label="返回总览 (Esc)">← 返回总览</button>
          <div class="cov-detail-heading">
            <h2 id="covAtlasTitle">${masked ? '单品种时光详情' : esc(sym)}</h2>
            ${!masked ? `<span class="cov-detail-name">${esc(symbolDisplayName(sym))}</span>` : ''}
            <span class="cov-tf-chip">${esc(ST.atlasTf)}</span>
            ${!masked && ms ? `<span class="cov-badge tone-${ms.tone}">${ms.label}</span>` : ''}
          </div>
        </div>
        <div class="cov-head-right">
          ${!masked ? `<button type="button" class="btn btn-primary cov-xs-btn" data-cov-act="switch-sym" data-sym="${esc(sym)}">↗ 切换主图</button>` : ''}
          <button type="button" class="btn cov-close-btn" data-cov-act="close" aria-label="关闭 (Esc)">✕</button>
        </div>
      `;
      return;
    }

    head.innerHTML = `
      <div class="cov-atlas-brand">
        <span class="cov-atlas-ico" aria-hidden="true">◷</span>
        <h2 id="covAtlasTitle">历史复盘时光图谱</h2>
      </div>
      <div class="cov-atlas-tabs" role="tablist" aria-label="图谱市场切换">
        <button type="button" role="tab" data-cov-tab="market" aria-selected="${ST.atlasTab === 'market'}" class="${ST.atlasTab === 'market' ? 'is-active' : ''}">全市场 1D / 1W</button>
        <button type="button" role="tab" data-cov-tab="crypto" aria-selected="${ST.atlasTab === 'crypto'}" class="${ST.atlasTab === 'crypto' ? 'is-active' : ''}">加密 4H / 1H / 15m</button>
      </div>
      <div class="cov-head-right">
        <button type="button" class="btn cov-close-btn" data-cov-act="close" aria-label="关闭 (Esc)">✕</button>
      </div>
    `;
  }

  function renderDepthHistChips(cov, sym, tf, gaps, isCrypto = false) {
    const h = cov?.depthHist || {};
    const items = [
      [1, '1次'], [2, '2次'], [3, '3次'], [4, '4次'], [5, '5+次'],
    ].filter(([k]) => (h[k] || 0) > 0);
    if (!items.length) {
      if (isCrypto) {
        return `<div class="cov-empty-row">`
          + `<span class="cov-hist-empty">尚无 ${esc(sym)} (${esc(tf)}) 复盘记录 · 可点击下方时光轨任意时刻直接开练</span>`
          + `<button type="button" class="btn btn-primary cov-empty-cta" data-cov-act="open-crypto" data-sym="${esc(sym)}" data-tf="${esc(tf)}">▶ 开启 ${esc(sym)} ${esc(tf)} 加密复盘 →</button>`
          + `</div>`;
      }
      const g0 = gaps?.[0];
      const minTs = g0 ? g0.startTs : cov.domainStart;
      const maxTs = g0 ? g0.endTs : cov.domainEnd;
      return `<div class="cov-empty-row">`
        + `<span class="cov-hist-empty">尚无复盘记录 · 可拖拽下方空白轨补录或直接开启盲测</span>`
        + `<button type="button" class="btn btn-primary cov-empty-cta" data-cov-act="start-blind" data-sym="${esc(sym)}" data-tf="${esc(tf)}" data-min="${minTs}" data-max="${maxTs}">🎲 从 ${esc(sym)} 空白区开第一局盲测 →</button>`
        + `</div>`;
    }
    return items.map(([lv, lbl]) =>
      `<span class="cov-hist-chip"><i class="cov-dot cov-h${lv}"></i>${lbl} <b>${fmtNum(h[lv])}</b></span>`
    ).join('');
  }

  function getAtlasMarketContext() {
    const port = ST.atlasPortfolio || computePortfolio(ST.atlasTf, ST.atlasSource);
    ST.atlasPortfolio = port;
    if (!port) return null;
    const sym = port.bySymbol[ST.atlasSym] ? ST.atlasSym : (Object.keys(port.bySymbol)[0] || 'BTC');
    ST.atlasSym = sym;
    const mainSymRaw = readCurrentSym();
    const mainSym = port.bySymbol[mainSymRaw] ? mainSymRaw : sym;
    return { port, sym, cur: port.bySymbol[sym], mainSym, mainCur: port.bySymbol[mainSym], masked: isBlindMasked() };
  }

  // ---- 6A. 全市场总览（精简看板 + 清爽行情列表） ----
  function ensureMarketOverviewSlots(body) {
    if (body.querySelector('#covSlotList')) return;
    body.innerHTML = `
      <div id="covSlotCtrl"></div>
      <div id="covSlotKpi"></div>
      <section class="cov-list-sec" id="covSlotList">
        <div class="cov-list-toolbar">
          <div class="cov-mkt-tabs" id="covMktTabs" role="tablist" aria-label="市场分类"></div>
          <div class="cov-list-tools">
            <input type="search" id="covSearchInp" class="cov-search" value="${esc(ST.atlasQuery)}" placeholder="搜索品种代号/名称…" aria-label="搜索品种">
            <select id="covSortSel" class="cov-sort" aria-label="排序方式">
              <option value="pct_desc" ${ST.atlasSort === 'pct_desc' ? 'selected' : ''}>覆盖率高→低</option>
              <option value="untouched" ${ST.atlasSort === 'untouched' ? 'selected' : ''}>未开荒优先</option>
              <option value="core" ${ST.atlasSort === 'core' ? 'selected' : ''}>核心池优先</option>
              <option value="default" ${ST.atlasSort === 'default' ? 'selected' : ''}>默认顺序</option>
            </select>
          </div>
        </div>
        <div id="covBlindBanner"></div>
        <div class="cov-list-table">
          <div class="cov-list-head" aria-hidden="true">
            <span>品种</span>
            <span>分类</span>
            <span>历史覆盖分布（柱高=占比 · 色阶=均次）</span>
            <span class="cov-lh-r">覆盖率</span>
            <span class="cov-lh-r">峰值</span>
            <span class="cov-lh-r">操作</span>
          </div>
          <div class="cov-list-rows" id="covListRows"></div>
        </div>
      </section>
    `;

    const searchInp = body.querySelector('#covSearchInp');
    if (searchInp) {
      searchInp.addEventListener('input', () => {
        ST.atlasQuery = searchInp.value;
        renderMarketListRows();
      });
    }
    const sortSel = body.querySelector('#covSortSel');
    if (sortSel) {
      sortSel.addEventListener('change', () => {
        ST.atlasSort = sortSel.value;
        saveAtlasPrefs();
        renderMarketListRows();
      });
    }
  }

  function renderMarketCtrl() {
    const el = document.getElementById('covSlotCtrl');
    if (!el) return;
    el.innerHTML = `
      <div class="cov-ctrl-strip">
        <div class="cov-ctrl-left">
          <div class="cov-seg" role="group" aria-label="周期">
            <button type="button" data-cov-tf="1D" class="${ST.atlasTf === '1D' ? 'is-active' : ''}">1D 日线</button>
            <button type="button" data-cov-tf="1W" class="${ST.atlasTf === '1W' ? 'is-active' : ''}">1W 周线</button>
          </div>
          <div class="cov-seg" role="group" aria-label="数据口径">
            <button type="button" data-cov-src="all" class="${ST.atlasSource === 'all' ? 'is-active' : ''}">全部口径</button>
            <button type="button" data-cov-src="trainer" class="${ST.atlasSource === 'trainer' ? 'is-active' : ''}">仅盲测</button>
            <button type="button" data-cov-src="manual" class="${ST.atlasSource === 'manual' ? 'is-active' : ''}">仅手动/补录</button>
          </div>
          ${ST.atlasSource !== 'all' ? `<span class="cov-filter-chip">筛选：${esc(sourceLabel(ST.atlasSource))} <button type="button" data-cov-src="all" aria-label="恢复全部口径">✕</button></span>` : ''}
        </div>
        <div class="cov-ctrl-right">
          ${renderHeatLegendHtml(true)}
          <label class="cov-rail-chk" title="在主图底边显示一条超细热力时光轨，悬停展开详情、点击跳转复盘">
            <input type="checkbox" id="covRailToggle" ${ST.railEnabled ? 'checked' : ''}> 底边时光轨
          </label>
        </div>
      </div>
    `;
    const railChk = el.querySelector('#covRailToggle');
    if (railChk) railChk.addEventListener('change', () => setRailEnabled(railChk.checked));
  }

  function renderMarketOverviewKpi() {
    const el = document.getElementById('covSlotKpi');
    const ctx = getAtlasMarketContext();
    if (!el || !ctx) return;
    const { port, mainSym, mainCur, masked } = ctx;
    const core = port.core;
    const all = port.all;
    const heroCov = masked ? all : mainCur;
    const heroMs = heroCov.milestone;

    el.innerHTML = `
      <div class="cov-kpi-grid">
        <div class="cov-kpi is-hero${!masked ? ' is-clickable' : ''}" ${!masked ? `role="button" tabindex="0" data-cov-open-detail="${esc(mainSym)}" title="点击进入 ${esc(mainSym)} 时光详情页"` : ''}>
          <div class="cov-kpi-ring">${renderRingSvg(heroCov.pct, 58, 5)}</div>
          <div class="cov-kpi-meta">
            <div class="cov-kpi-lbl">
              <span>${masked ? '盲测中 · 全市场总览' : `当前主图 · <b>${esc(mainSym)}</b> ${esc(symbolDisplayName(mainSym))}`}</span>
              <span class="cov-badge tone-${heroMs.tone}">${heroMs.label}</span>
            </div>
            <div class="cov-kpi-val-row">
              <div class="cov-kpi-val">${fmtPct(heroCov.pct, 1)}</div>
              ${!masked ? `<span class="cov-kpi-cta">时光详情 ›</span>` : ''}
            </div>
            <div class="cov-kpi-sub">${masked ? `已刷 ${fmtNum(all.coveredBars)} / ${fmtNum(all.totalBars)} 根` : `${fmtNum(mainCur.coveredBars)} / ${fmtNum(mainCur.totalBars)} 根 · ≈ ${mainCur.yearsCovered}/${mainCur.yearsTotal} 年`}</div>
          </div>
        </div>

        <div class="cov-kpi is-sub-kpi">
          <div class="cov-kpi-lbl">S/A 核心主池 <span class="cov-kpi-tag">${core.touched}/${core.count} 品种</span></div>
          <div class="cov-kpi-val">${fmtPct(core.pct, 1)}</div>
          <div class="cov-kpi-bar"><i style="width:${Math.min(100, core.pct)}%;background:${toneColorForPct(core.pct)}"></i></div>
          <div class="cov-kpi-sub">已刷 ${fmtNum(core.coveredBars)} / ${fmtNum(core.totalBars)} 根</div>
        </div>

        <div class="cov-kpi is-sub-kpi">
          <div class="cov-kpi-lbl">全市场历史覆盖 <span class="cov-kpi-tag">${all.touched}/${all.count} 品种</span></div>
          <div class="cov-kpi-val">${fmtPct(all.pct, 1)}</div>
          <div class="cov-kpi-bar"><i style="width:${Math.min(100, all.pct)}%;background:${toneColorForPct(all.pct)}"></i></div>
          <div class="cov-kpi-sub">去重 ≈ ${all.yearsCovered} 年 · 重刷 ${all.repeatPct}%${all.maxDepth ? ` · 峰 ${all.maxDepth}×` : ''}</div>
        </div>
      </div>
    `;
  }

  function renderMarketListTabs() {
    const el = document.getElementById('covMktTabs');
    const ctx = getAtlasMarketContext();
    if (!el || !ctx) return;
    const { port } = ctx;
    const mktGroups = getMarketGroups();
    const mktTabs = [
      { id: 'ALL', label: `全部 ${port.all.count}` },
      { id: 'CORE', label: `S/A核心 ${port.core.count}` },
      ...Object.keys(mktGroups).map(m => ({ id: m, label: `${m} ${port.byMarket[m]?.touched || 0}/${port.byMarket[m]?.count || 0}` })),
    ];
    el.innerHTML = mktTabs.map(t =>
      `<button type="button" role="tab" aria-selected="${ST.atlasMarket === t.id}" data-cov-mkt="${esc(t.id)}" class="${ST.atlasMarket === t.id ? 'is-active' : ''}">${esc(t.label)}</button>`
    ).join('');
  }

  function renderMarketListRows() {
    const el = document.getElementById('covListRows');
    const banner = document.getElementById('covBlindBanner');
    const ctx = getAtlasMarketContext();
    if (!el || !ctx) return;
    const { port, mainSym, masked } = ctx;

    if (banner) {
      banner.innerHTML = masked
        ? `<div class="cov-blind-note">当前正处于盲测未揭示状态，为防止泄露品种与年份，热力分布与单品种详情页已自动保护；揭示或结束后恢复。</div>`
        : '';
    }

    const mktGroups = getMarketGroups();
    const coreSet = new Set(getCoreSymbols());
    const q = ST.atlasQuery.trim().toLowerCase();
    let symList = Object.keys(port.bySymbol);
    if (ST.atlasMarket === 'CORE') {
      symList = symList.filter(s => coreSet.has(s));
    } else if (ST.atlasMarket !== 'ALL' && mktGroups[ST.atlasMarket]) {
      const set = new Set(mktGroups[ST.atlasMarket]);
      symList = symList.filter(s => set.has(s));
    }
    if (q) {
      symList = symList.filter(s => s.toLowerCase().includes(q) || symbolDisplayName(s).toLowerCase().includes(q));
    }
    if (ST.atlasSort === 'pct_desc') {
      symList.sort((a, b) => (port.bySymbol[b].pct - port.bySymbol[a].pct) || (port.bySymbol[b].maxDepth - port.bySymbol[a].maxDepth));
    } else if (ST.atlasSort === 'untouched') {
      symList.sort((a, b) => (port.bySymbol[a].pct - port.bySymbol[b].pct) || (Number(coreSet.has(b)) - Number(coreSet.has(a))));
    } else if (ST.atlasSort === 'core') {
      symList.sort((a, b) => (Number(coreSet.has(b)) - Number(coreSet.has(a))) || (port.bySymbol[b].pct - port.bySymbol[a].pct));
    }

    if (!symList.length) {
      el.innerHTML = `<div class="cov-list-empty">没有匹配「${esc(ST.atlasQuery)}」的品种</div>`;
      return;
    }

    el.innerHTML = symList.map(s => {
      const sc = port.bySymbol[s];
      const isCur = !masked && s === mainSym;
      const isCore = coreSet.has(s);
      const cat = symbolCategoryLabel(s);
      const dnaHtml = masked
        ? `<div class="cov-r-masked-bar" aria-hidden="true"></div>`
        : renderMiniDnaHtml(C().buildDnaBuckets(sc, 32), 'cov-row-dna', 28);
      return `
        <div role="button" tabindex="0" class="cov-row${isCur ? ' is-current' : ''}${sc.pct <= 0 ? ' is-zero' : ''}${masked ? ' is-masked' : ''}" data-cov-open-detail="${esc(s)}" aria-label="${esc(s)} ${esc(symbolDisplayName(s))}，覆盖率 ${fmtPct(sc.pct, 1)}，点击进入详情页">
          <div class="cov-r-id">
            <div class="cov-r-sym-line">
              <span class="cov-r-sym">${esc(s)}</span>
              ${isCore ? '<i class="cov-core-dot" title="S/A 核心主池"></i>' : ''}
              ${isCur ? '<span class="cov-cur-tag">当前</span>' : ''}
            </div>
            <span class="cov-r-name">${esc(symbolDisplayName(s))}</span>
          </div>
          <span class="cov-r-cat">${esc(cat)}</span>
          <div class="cov-r-dna-col">${dnaHtml}</div>
          <div class="cov-r-pct-col">
            <span class="cov-r-pct">${fmtPct(sc.pct, 1)}</span>
            <span class="cov-r-bars">${fmtNum(sc.coveredBars)} / ${fmtNum(sc.totalBars)}</span>
          </div>
          <div class="cov-r-depth-col">${renderDepthPillHtml(sc.maxDepth)}</div>
          <div class="cov-r-act-col">
            ${!masked ? `<button type="button" class="cov-row-go" data-cov-act="switch-sym" data-sym="${esc(s)}" title="切换到主图查看 ${esc(s)}" aria-label="切换主图到 ${esc(s)}">↗</button>` : ''}
            <span class="cov-row-enter">${masked ? '受保护' : '详情 ›'}</span>
          </div>
        </div>
      `;
    }).join('');
  }

  // ---- 6B. 全市场单品种「时光详情页」 ----
  function getBackfillDefaults(sym, tf, cur) {
    const key = C().keyOf(sym, tf);
    if (ST.bfDraft[key]) return ST.bfDraft[key];
    const barSec = C().TF_SEC[tf] || C().DAY_SEC;
    if (ST.selectedRange) {
      return {
        startYmd: fmtYmd(ST.selectedRange.startTs),
        endYmd: fmtYmd(ST.selectedRange.endTs),
        count: 1,
      };
    }
    if (ST.selectedTs) {
      const s = Math.max(cur.domainStart, ST.selectedTs - 60 * barSec);
      const e = Math.min(cur.domainEnd, ST.selectedTs + 60 * barSec);
      return { startYmd: fmtYmd(s), endYmd: fmtYmd(e), count: 1 };
    }
    // 未选定区间时默认留空，防止误点一键将整段历史标为 100%
    return { startYmd: '', endYmd: '', count: 1 };
  }

  function renderTrackOverlayHtml(cur) {
    const span = cur.domainEnd - cur.domainStart;
    if (!(span > 0)) return '';
    if (ST.selectedRange) {
      const p0 = Math.max(0, Math.min(100, ((ST.selectedRange.startTs - cur.domainStart) / span) * 100));
      const p1 = Math.max(0, Math.min(100, ((ST.selectedRange.endTs - cur.domainStart) / span) * 100));
      return `<div class="cov-track-range" id="covTrackRange" style="left:${p0.toFixed(2)}%;width:${Math.max(0.8, p1 - p0).toFixed(2)}%"></div>`;
    }
    if (ST.selectedTs) {
      const p = Math.max(0, Math.min(100, ((ST.selectedTs - cur.domainStart) / span) * 100));
      return `<div class="cov-track-range" id="covTrackRange" hidden></div><div class="cov-track-pin" style="left:${p.toFixed(2)}%"></div>`;
    }
    return `<div class="cov-track-range" id="covTrackRange" hidden></div>`;
  }

  function renderSelectionBarHtml(sym, tf, cur) {
    const barSec = C().TF_SEC[tf] || C().DAY_SEC;
    if (ST.selectedRange) {
      const { startTs, endTs } = ST.selectedRange;
      const estBars = Math.max(1, Math.round((endTs - startTs) / barSec) + 1);
      return `
        <div class="cov-sel-bar">
          <span class="cov-sel-info"><i class="cov-dot cov-h3"></i>已框选 <b>${fmtYmd(startTs)} ~ ${fmtYmd(endTs)}</b>（约 ${fmtNum(estBars)} 根）</span>
          <div class="cov-sel-acts">
            <button type="button" class="btn btn-primary" data-cov-act="fill-range-bf" data-sym="${esc(sym)}" data-tf="${esc(tf)}" data-s="${startTs}" data-e="${endTs}">＋ 填入补录</button>
            <button type="button" class="btn" data-cov-act="start-blind" data-sym="${esc(sym)}" data-tf="${esc(tf)}" data-min="${startTs}" data-max="${endTs}">🎲 在此区间开盲测</button>
            <button type="button" class="btn" data-cov-act="jump-replay" data-sym="${esc(sym)}" data-tf="${esc(tf)}" data-ts="${startTs}">▶ 从起点复盘</button>
            <button type="button" class="btn btn-ghost" data-cov-act="clear-sel">取消</button>
          </div>
        </div>`;
    }
    if (ST.selectedTs) {
      const selTs = ST.selectedTs;
      const selDepth = C().queryDepthAt(cur, selTs);
      const halfSpan = 60 * barSec;
      const minTs = Math.max(cur.domainStart, selTs - halfSpan);
      const maxTs = Math.min(cur.domainEnd, selTs + halfSpan);
      return `
        <div class="cov-sel-bar">
          <span class="cov-sel-info"><i class="cov-dot cov-h${selDepth.level}"></i>已选中 <b>${fmtYmd(selTs)}</b>（${selDepth.depth ? `已复盘 ${selDepth.depth} 次 · ${fmtSourceBreakdown(selDepth)}` : '空白未复盘区间'}）</span>
          <div class="cov-sel-acts">
            <button type="button" class="btn btn-primary" data-cov-act="jump-replay" data-sym="${esc(sym)}" data-tf="${esc(tf)}" data-ts="${selTs}">▶ 从此日自由复盘</button>
            <button type="button" class="btn" data-cov-act="start-blind" data-sym="${esc(sym)}" data-tf="${esc(tf)}" data-min="${minTs}" data-max="${maxTs}">🎲 在附近开盲测</button>
            <button type="button" class="btn" data-cov-act="fill-range-bf" data-sym="${esc(sym)}" data-tf="${esc(tf)}" data-s="${minTs}" data-e="${maxTs}">＋ 补录附近</button>
            <button type="button" class="btn btn-ghost" data-cov-act="clear-sel">取消</button>
          </div>
        </div>`;
    }
    return '';
  }

  function renderEquityCurveSvg(curve, sym) {
    if (!Array.isArray(curve) || curve.length <= 1) {
      return `
        <svg class="cov-eq-svg" viewBox="0 0 220 42" preserveAspectRatio="none" aria-hidden="true">
          <line x1="4" y1="21" x2="216" y2="21" stroke="var(--border-strong)" stroke-width="1" stroke-dasharray="3 3" />
        </svg>`;
    }
    const W = 220;
    const H = 42;
    const padX = 4;
    const padY = 5;
    const vals = curve.map(p => Number(p.cumPnl) || 0);
    const minV = Math.min(0, ...vals);
    const maxV = Math.max(0, ...vals);
    const span = (maxV - minV) || 1;
    const toX = idx => padX + (idx / Math.max(1, curve.length - 1)) * (W - padX * 2);
    const toY = v => padY + (1 - (v - minV) / span) * (H - padY * 2);
    const zeroY = toY(0);
    const pts = vals.map((v, i) => [toX(i), toY(v)]);
    const polyPts = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const lastPt = pts[pts.length - 1];
    const lastV = vals[vals.length - 1];
    const color = lastV > 0 ? 'var(--up)' : (lastV < 0 ? 'var(--down)' : 'var(--muted)');
    const gradId = `covEqG_${String(sym || 'S').replace(/[^A-Za-z0-9]/g, '')}`;
    const areaPath = `M${pts[0][0].toFixed(1)},${zeroY.toFixed(1)} `
      + pts.map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
      + ` L${lastPt[0].toFixed(1)},${zeroY.toFixed(1)} Z`;

    return `
      <svg class="cov-eq-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${color}" stop-opacity="0.28"/>
            <stop offset="100%" stop-color="${color}" stop-opacity="0.02"/>
          </linearGradient>
        </defs>
        <line x1="${padX}" y1="${zeroY.toFixed(1)}" x2="${W - padX}" y2="${zeroY.toFixed(1)}" stroke="var(--border-strong)" stroke-width="1" stroke-dasharray="3 3" />
        <path d="${areaPath}" fill="url(#${gradId})" />
        <polyline points="${polyPts}" fill="none" stroke="${color}" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" />
        <circle cx="${lastPt[0].toFixed(1)}" cy="${lastPt[1].toFixed(1)}" r="2.6" fill="${color}" />
      </svg>`;
  }

  function renderTradeItemHtml(t, { compact = false } = {}) {
    const isShort = t.side === '空';
    const pnlCls = t.pnlU > 0 ? 'is-up' : (t.pnlU < 0 ? 'is-dn' : '');
    const rCls = Number.isFinite(t.rFinal) ? (t.rFinal > 0 ? 'is-up' : (t.rFinal < 0 ? 'is-dn' : '')) : '';
    const hasDetails = (Array.isArray(t.exits) && t.exits.length > 1) || !!t.reviewNote;
    const isExp = hasDetails && ST.detailExpandedTrades.has(t.uid);
    const entryTags = (t.entryTags || []).slice(0, 3);
    const exitTags = (t.exitTags || []).slice(0, 2);
    const showReason = t.exitReason && !exitTags.includes(t.exitReason);
    const tagChips = [
      ...entryTags.map(tag => `<span class="cov-tag-chip" title="开仓：${esc(tag)}">${esc(tag)}</span>`),
      ...exitTags.map(tag => `<span class="cov-tag-chip is-exit" title="平仓：${esc(tag)}">${esc(tag)}</span>`),
      ...(showReason ? [`<span class="cov-tr-reason">${esc(t.exitReason)}</span>`] : []),
      ...(t.reviewNote ? [`<span class="cov-mini-chip" title="${esc(t.reviewNote)}">📝 笔记</span>`] : []),
    ].join('');
    const rowAttrs = hasDetails
      ? ` role="button" tabindex="0" data-cov-act="toggle-tr-legs" data-uid="${esc(t.uid)}" aria-expanded="${isExp}"`
      : '';
    const locateBtn = Number.isFinite(t.entryTs)
      ? `<button type="button" class="cov-gap-btn" data-cov-act="locate-trade" data-sym="${esc(t.sym)}" data-tf="${esc(t.tf)}" data-ts="${t.entryTs}" title="跳转到此笔开仓时刻复盘查看">▶ 定位</button>`
      : '';

    return `
      <div class="cov-tr-item">
        <div class="cov-tr-row${hasDetails ? ' is-expandable' : ''}"${rowAttrs}>
          <div class="cov-tr-side">
            <span class="cov-side-pill ${isShort ? 'is-short' : 'is-long'}">${isShort ? '空' : '多'}${t.leverage > 1 ? ` ${t.leverage}x` : ''}</span>
            <span class="cov-mini-chip">${esc(t.tf)}</span>
            ${t.adds > 0 ? `<span class="cov-mini-chip is-add">加×${t.adds}</span>` : ''}
            ${t.exits.length > 1 ? `<span class="cov-mini-chip">${isExp ? '▾' : '▸'}分批${t.exits.length}</span>` : ''}
            ${!compact && t.source === 'manual' ? `<span class="cov-mini-chip is-src">自由</span>` : ''}
          </div>
          <div class="cov-tr-time">
            <span>${esc(fmtTradeTimeShort(t.entryTime, t.entryTs, t.tf))} → ${esc(fmtTradeTimeShort(t.exitTime, t.exitTs, t.tf))}</span>
            <span class="cov-tr-sub">${t.holdBars != null ? `持仓 ${t.holdBars} 根` : (t.sessionId != null ? `局 #${t.sessionId}` : '自由复盘')}</span>
          </div>
          <div class="cov-tr-px">${fmtPxSmart(t.entryAvg)} → ${fmtPxSmart(t.exitAvg)}</div>
          <div class="cov-tr-pnl ${pnlCls}">
            <span>${fmtSignedU(t.pnlU)}</span>
            <span class="cov-tr-sub">${t.pnlPct > 0 ? '+' : ''}${t.pnlPct.toFixed(1)}%</span>
          </div>
          <div class="cov-tr-r ${rCls}">
            <div>${fmtSignedR(t.rFinal)}</div>
            ${t.maxR != null ? `<div class="cov-tr-sub">峰 ${fmtSignedR(t.maxR)}</div>` : ''}
          </div>
          <div class="cov-tr-tags">${tagChips || '<span class="cov-tr-reason">—</span>'}</div>
          <div class="cov-tr-act">${locateBtn}</div>
        </div>
        ${isExp ? `
        <div class="cov-tr-legs">
          ${t.exits.length > 1 ? t.exits.map((leg, idx) => `
            <div class="cov-tr-leg">
              <span>第 ${idx + 1} 批${leg.partial ? '部分平仓' : '终平'}</span>
              <span>${esc(fmtTradeTimeShort(leg.exitTime, leg.exitTs, t.tf))}</span>
              <span>价 ${fmtPxSmart(leg.exitPrice)}</span>
              <span>比例 ${Math.round((Number(leg.ratio) || 1) * 100)}%</span>
              <span class="${leg.pnlU > 0 ? 'is-up' : (leg.pnlU < 0 ? 'is-dn' : '')}" style="color:${leg.pnlU > 0 ? 'var(--up)' : (leg.pnlU < 0 ? 'var(--down)' : 'inherit')}">${fmtSignedU(leg.pnlU)}</span>
              ${leg.reason ? `<span>${esc(leg.reason)}</span>` : ''}
            </div>
          `).join('') : ''}
          ${t.reviewNote ? `<div class="cov-tr-leg"><span>📝 复盘笔记：${esc(t.reviewNote)}</span></div>` : ''}
        </div>` : ''}
      </div>`;
  }

  function renderSessionItemHtml(s, sym) {
    const sKey = s.id != null ? String(s.id) : `${s.ts}:${s.tf}:${s.startTs ?? ''}`;
    const isExp = ST.detailExpandedSids.has(sKey);
    const condCls = s.cond === '完成' ? 'is-done' : (s.cond === '爆仓' ? 'is-liq' : 'is-abort');
    const pnlCls = s.pnl > 0 ? 'is-up' : (s.pnl < 0 ? 'is-dn' : '');
    const rngText = Number.isFinite(s.startTs)
      ? `${fmtYmd(s.startTs)} ~ ${fmtYmd(Number.isFinite(s.endTs) ? s.endTs : s.startTs)}`
      : '区间未记录';
    const metaParts = [
      fmtSessionPracticeTime(s.ts),
      `步进 ${s.steps}/${s.maxSteps || s.steps} 根`,
      fmtDurBrief(s.durSec),
      s.drill || '',
      s.desc || '',
    ].filter(Boolean);

    let actHtml = '';
    if (s.mode === 'crypto_intraday') {
      if (s.id != null && Number.isFinite(s.startTs)) {
        actHtml = `<button type="button" class="cov-gap-btn" data-cov-act="review-crypto-session" data-sid="${esc(s.id)}" title="在加密工坊中回看本局 K 线、标注与成交">📼 回看本局</button>`;
      }
    } else if (s.id != null && Number.isFinite(s.startTs)) {
      actHtml = `<button type="button" class="cov-gap-btn" data-cov-act="retry-session" data-sid="${esc(s.id)}" title="以相同历史区间重新开一局盲测">🔄 同区间重练</button>`
        + `<button type="button" class="cov-gap-btn" data-cov-act="jump-replay" data-sym="${esc(sym)}" data-tf="${esc(s.tf)}" data-ts="${s.startTs}" title="在主图从本局起点自由复盘">▶ 复盘</button>`;
    }

    return `
      <div class="cov-sess-item">
        <div class="cov-sess-head" role="button" tabindex="0" data-cov-act="toggle-sess" data-sid="${esc(sKey)}" aria-expanded="${isExp}">
          <div class="cov-sess-left">
            <div class="cov-sess-line1">
              <span aria-hidden="true">${isExp ? '▾' : '▸'}</span>
              <span class="cov-mini-chip">${esc(s.tf)}</span>
              <span class="cov-cond-pill ${condCls}">${esc(s.cond)}</span>
              ${s.isMultiSym ? `<span class="cov-mini-chip">联练 ${esc(s.symLabel)}</span>` : ''}
              <span class="cov-sess-rng">${esc(rngText)}</span>
            </div>
            <div class="cov-sess-line2">${metaParts.map(p => `<span>${esc(p)}</span>`).join('<span>·</span>')}</div>
          </div>
          <div class="cov-sess-right">
            <div class="cov-sess-stat">
              <span class="cov-sess-pnl ${pnlCls}">${fmtSignedU(s.pnl)}</span>
              <span class="cov-sess-meta">${s.tradeCount > 0 ? `${s.tradeCount}笔 · 胜率 ${s.winRate}%${s.avgR != null ? ` · ${fmtSignedR(s.avgR)}` : ''}` : '本局0笔平仓'}${s.isMultiSym ? ` (${esc(sym)}单币)` : ''}</span>
            </div>
            ${actHtml ? `<div class="cov-sess-acts">${actHtml}</div>` : ''}
          </div>
        </div>
        ${isExp ? `
        <div class="cov-sess-body">
          ${s.trades.length ? `
          <div class="cov-tr-table">
            <div class="cov-tr-head" aria-hidden="true">
              <span>方向 · 周期</span>
              <span>开仓 → 平仓时间</span>
              <span>开/平仓均价</span>
              <span style="text-align:right">净盈亏</span>
              <span style="text-align:right">R 倍数</span>
              <span>理由与标签</span>
              <span style="text-align:right">操作</span>
            </div>
            ${s.trades.map(t => renderTradeItemHtml(t, { compact: true })).join('')}
          </div>` : `<div class="cov-sess-empty-tr">本局在 ${esc(sym)} 上无已完成平仓交易。</div>`}
        </div>` : ''}
      </div>`;
  }

  function renderSymbolPerformanceSection(sym, { isCrypto = false, defaultTf = '1D', cur = null } = {}) {
    if (!C() || typeof C().computeSymbolReplayAnalytics !== 'function') return '';
    const sessions = getPracticeStore()?.list?.() || [];
    const journal = readJournalRecords();

    const baseAll = C().computeSymbolReplayAnalytics({
      sym,
      sessions,
      journal,
      tfFilter: 'ALL',
      sourceFilter: ST.atlasSource,
    });

    if (ST.detailRecTf !== 'ALL' && !baseAll.availableTfs.includes(ST.detailRecTf)) {
      ST.detailRecTf = 'ALL';
    }
    const activeTf = ST.detailRecTf;
    const analytics = activeTf === 'ALL'
      ? baseAll
      : C().computeSymbolReplayAnalytics({
        sym,
        sessions,
        journal,
        tfFilter: activeTf,
        sourceFilter: ST.atlasSource,
      });

    const sum = analytics.summary;
    const totalAllTrades = baseAll.summary.tradeCount;
    const totalAllSessions = baseAll.sessions.length;
    const hasAny = totalAllTrades > 0 || totalAllSessions > 0;

    const tfPillsHtml = baseAll.availableTfs.length ? `
      <div class="cov-perf-tfs" role="group" aria-label="战绩周期筛选">
        <button type="button" data-cov-rec-tf="ALL" class="${activeTf === 'ALL' ? 'is-active' : ''}">全部周期 (${totalAllTrades > 0 ? `${totalAllTrades}笔` : `${totalAllSessions}局`})</button>
        ${baseAll.availableTfs.map(t => {
          const c = baseAll.tfCounts[t] || { trades: 0, sessions: 0 };
          const cntLbl = c.trades > 0 ? `${c.trades}笔` : `${c.sessions}局`;
          return `<button type="button" data-cov-rec-tf="${esc(t)}" class="${activeTf === t ? 'is-active' : ''}">${esc(t)} (${cntLbl})</button>`;
        }).join('')}
      </div>` : '';

    if (!hasAny) {
      let ctaHtml = '';
      if (ST.atlasSource !== 'all') {
        ctaHtml = `<button type="button" class="btn cov-xs-btn" data-cov-src="all">查看全部口径</button>`;
      } else if (isCrypto) {
        ctaHtml = `<button type="button" class="btn btn-primary cov-xs-btn" data-cov-act="open-crypto" data-sym="${esc(sym)}" data-tf="${esc(defaultTf)}">▶ 开启 ${esc(sym)} ${esc(defaultTf)} 复盘</button>`;
      } else {
        const minTs = cur?.domainStart ?? '';
        const maxTs = cur?.domainEnd ?? '';
        ctaHtml = `<button type="button" class="btn btn-primary cov-xs-btn" data-cov-act="start-blind" data-sym="${esc(sym)}" data-tf="${esc(defaultTf)}" data-min="${minTs}" data-max="${maxTs}">🎲 开启 ${esc(sym)} 盲测</button>`;
      }
      return `
        <section class="cov-perf-card" id="covPerfCard">
          <div class="cov-perf-head">
            <div class="cov-perf-title">
              <h3>${esc(sym)} 复盘战绩与开平仓记录</h3>
              <span class="cov-perf-sub">全周期汇总 · ${esc(sourceLabel(ST.atlasSource))}</span>
            </div>
          </div>
          <div class="cov-perf-empty">
            <span>暂无 ${esc(sym)} 在「${esc(sourceLabel(ST.atlasSource))}」下的复盘交易记录；在盲测训练、自由复盘或加密多周期中平仓后会自动汇总胜率、盈亏与每笔明细。</span>
            ${ctaHtml}
          </div>
        </section>`;
    }

    const winRateCls = sum.winRate == null ? '' : (sum.winRate >= 50 ? 'is-up' : 'is-dn');
    const pnlCls = sum.totalPnl > 0 ? 'is-up' : (sum.totalPnl < 0 ? 'is-dn' : '');
    const payoffText = sum.payoffRatio != null ? `${sum.payoffRatio}:1` : (sum.wins > 0 && sum.losses === 0 ? '∞' : '—');
    const pfText = sum.profitFactor != null ? String(sum.profitFactor) : (sum.grossWin > 0 && sum.grossLoss === 0 ? '∞' : '—');
    const recTab = ST.detailRecTab === 'sessions' ? 'sessions' : 'trades';

    let bodyHtml = '';
    let filterBarHtml = '';
    if (recTab === 'trades') {
      const f = ST.detailTradeFilter || 'all';
      const fTrades = analytics.trades.filter(t => {
        if (f === 'win') return t.pnlU > 0;
        if (f === 'loss') return t.pnlU < 0;
        if (f === 'long') return t.side === '多';
        if (f === 'short') return t.side === '空';
        return true;
      });
      const shown = fTrades.slice(0, ST.detailTradeLimit);
      const remain = fTrades.length - shown.length;

      filterBarHtml = analytics.trades.length ? `
        <div class="cov-perf-filters" role="group" aria-label="交易筛选">
          ${[
            ['all', `全部 ${analytics.trades.length}`],
            ['win', `盈利 ${sum.wins}`],
            ['loss', `亏损 ${sum.losses}`],
            ['long', `做多 ${sum.longCount}`],
            ['short', `做空 ${sum.shortCount}`],
          ].map(([k, lbl]) => `<button type="button" data-cov-tr-filter="${k}" class="${f === k ? 'is-active' : ''}">${lbl}</button>`).join('')}
        </div>` : '';

      if (shown.length) {
        bodyHtml = `
          <div class="cov-tr-table">
            <div class="cov-tr-head" aria-hidden="true">
              <span>方向 · 周期</span>
              <span>开仓 → 平仓时间</span>
              <span>开/平仓均价</span>
              <span style="text-align:right">净盈亏</span>
              <span style="text-align:right">R 倍数</span>
              <span>理由与复盘标签</span>
              <span style="text-align:right">操作</span>
            </div>
            ${shown.map(t => renderTradeItemHtml(t)).join('')}
          </div>
          ${remain > 0 ? `<div class="cov-perf-more"><button type="button" class="btn cov-xs-btn" data-cov-act="more-trades">展开更多开平仓记录（剩余 ${remain} 笔）</button></div>` : ''}`;
      } else {
        bodyHtml = `
          <div class="cov-perf-empty">
            <span>${analytics.trades.length ? '当前筛选条件下无匹配开平仓记录。' : `当前周期下尚无已完成平仓交易（共 ${analytics.sessions.length} 局复盘记录）。`}</span>
            ${analytics.trades.length
              ? `<button type="button" class="btn cov-xs-btn" data-cov-tr-filter="all">查看全部交易</button>`
              : (analytics.sessions.length ? `<button type="button" class="btn cov-xs-btn" data-cov-rec-tab="sessions">查看复盘局记录</button>` : '')}
          </div>`;
      }
    } else {
      const shownS = analytics.sessions.slice(0, ST.detailSessLimit);
      const remainS = analytics.sessions.length - shownS.length;
      if (shownS.length) {
        bodyHtml = `
          <div class="cov-sess-list">
            ${shownS.map(s => renderSessionItemHtml(s, sym)).join('')}
          </div>
          ${remainS > 0 ? `<div class="cov-perf-more"><button type="button" class="btn cov-xs-btn" data-cov-act="more-sessions">展开更多复盘局（剩余 ${remainS} 局）</button></div>` : ''}`;
      } else {
        bodyHtml = `
          <div class="cov-perf-empty">
            <span>当前筛选条件下暂无归档复盘局记录（自由复盘手动平仓记录请查看「开平仓明细」）。</span>
            ${analytics.trades.length ? `<button type="button" class="btn cov-xs-btn" data-cov-rec-tab="trades">查看开平仓明细</button>` : ''}
          </div>`;
      }
    }

    return `
      <section class="cov-perf-card" id="covPerfCard">
        <div class="cov-perf-head">
          <div class="cov-perf-title">
            <h3>${esc(sym)} 复盘战绩与开平仓记录</h3>
            <span class="cov-perf-sub">${activeTf === 'ALL' ? '全周期汇总' : `仅 ${esc(activeTf)}`} · ${esc(sourceLabel(ST.atlasSource))}${sum.abortedSessionCount > 0 ? ` · 已排除 ${sum.abortedSessionCount} 局中断` : ''}</span>
          </div>
          <div class="cov-perf-controls">${tfPillsHtml}</div>
        </div>

        <div class="cov-perf-kpis">
          <div class="cov-pkpi">
            <span class="cov-pkpi-k">胜率</span>
            <span class="cov-pkpi-v ${winRateCls}">${sum.winRate != null ? `${sum.winRate}%` : '—'}</span>
            <span class="cov-pkpi-sub">${sum.tradeCount > 0 ? `${sum.wins}胜 ${sum.losses}负${sum.flats ? ` ${sum.flats}平` : ''} · 共 ${sum.tradeCount} 笔` : '尚无平仓交易'}</span>
          </div>
          <div class="cov-pkpi">
            <span class="cov-pkpi-k">累计盈亏</span>
            <span class="cov-pkpi-v ${pnlCls}">${sum.tradeCount > 0 ? fmtSignedU(sum.totalPnl) : '—'}</span>
            <span class="cov-pkpi-sub">${sum.tradeCount > 0 ? `均 ${fmtCompactU(sum.avgPnl)} · ${sum.sessionCount}局` : `共 ${sum.sessionCount} 局`}</span>
          </div>
          <div class="cov-pkpi">
            <span class="cov-pkpi-k">盈亏比 · PF</span>
            <span class="cov-pkpi-v">${payoffText}</span>
            <span class="cov-pkpi-sub">PF ${pfText}${sum.avgR != null ? ` · 均 ${fmtSignedR(sum.avgR)}` : ''}</span>
          </div>
          <div class="cov-pkpi">
            <span class="cov-pkpi-k">多 / 空 胜率</span>
            <span class="cov-pkpi-v">${sum.longCount}多 / ${sum.shortCount}空</span>
            <span class="cov-pkpi-sub">多 ${sum.longWinRate != null ? `${sum.longWinRate}%` : '—'} · 空 ${sum.shortWinRate != null ? `${sum.shortWinRate}%` : '—'}${sum.avgHoldBars != null ? `<span class="cov-pkpi-hold"> · 均持 ${sum.avgHoldBars}根</span>` : ''}</span>
          </div>
          <div class="cov-pkpi is-eq">
            <div class="cov-eq-head">
              <span class="cov-pkpi-k">累计盈亏曲线</span>
              <span class="cov-pkpi-sub">${sum.maxWin != null || sum.maxLoss != null ? `高 ${sum.maxWin != null ? fmtCompactU(sum.maxWin) : '—'} / 低 ${sum.maxLoss != null ? fmtCompactU(sum.maxLoss) : '—'}` : `${sum.tradeCount} 笔`}</span>
            </div>
            ${renderEquityCurveSvg(sum.equityCurve, sym)}
          </div>
        </div>

        <div class="cov-perf-bar">
          <div class="cov-seg" role="tablist" aria-label="复盘记录视图">
            <button type="button" role="tab" aria-selected="${recTab === 'trades'}" data-cov-rec-tab="trades" class="${recTab === 'trades' ? 'is-active' : ''}">开平仓明细 (${analytics.trades.length})</button>
            <button type="button" role="tab" aria-selected="${recTab === 'sessions'}" data-cov-rec-tab="sessions" class="${recTab === 'sessions' ? 'is-active' : ''}">复盘局记录 (${analytics.sessions.length})</button>
          </div>
          ${filterBarHtml}
        </div>

        ${bodyHtml}
      </section>`;
  }

  function renderMarketDetail(body) {
    const ctx = getAtlasMarketContext();
    if (!body || !ctx) return;
    const { sym, cur, masked } = ctx;
    const tf = ST.atlasTf;

    if (masked) {
      body.innerHTML = `<div class="cov-blind-note">当前正处于盲测练习未揭示状态，为防止泄露品种与日期，单品种历史时光详情已保护；揭示或结束本局后自动恢复。</div>`;
      return;
    }

    const trackW = estimateTrackWidthPx();
    const nBuckets = C().computeAdaptiveBucketCount(trackW, { min: 44, max: 160, pxPerCell: 5 });
    const buckets = C().buildDnaBuckets(cur, nBuckets);
    const gaps = C().findUncoveredGaps(cur, { limit: 4 });
    const sparkSvg = renderSparklineSvg(sym, tf, cur.domainStart, cur.domainEnd);
    const yearTicks = renderYearTicksHtml(cur.domainStart, cur.domainEnd, trackW);
    const key = C().keyOf(sym, tf);
    const manualPasses = (ReplayCoverage.getStore().passes?.[key] || []).slice().reverse();
    const draft = getBackfillDefaults(sym, tf, cur);
    const minYmd = fmtYmd(cur.domainStart);
    const maxYmd = fmtYmd(cur.domainEnd);
    const pendingBf = ST.pendingBfConfirm && ST.pendingBfConfirm.sym === sym && ST.pendingBfConfirm.tf === tf ? ST.pendingBfConfirm : null;
    const pendingClear = ST.pendingClearKey === key;

    body.innerHTML = `
      <div class="cov-detail-view">
        <section class="cov-detail-hero">
          <div class="cov-detail-hero-left">
            <div class="cov-kpi-ring">${renderRingSvg(cur.pct, 68, 5.5)}</div>
            <div class="cov-detail-stats">
              <div class="cov-dstat">
                <span class="cov-dstat-k">历史覆盖率</span>
                <span class="cov-dstat-v is-accent">${fmtPct(cur.pct, 2)}</span>
                <span class="cov-dstat-sub">${cur.exactMode ? '精确索引统计' : '按 manifest 估算'}</span>
              </div>
              <div class="cov-dstat">
                <span class="cov-dstat-k">已刷 / 总 K 线</span>
                <span class="cov-dstat-v">${fmtNum(cur.coveredBars)}</span>
                <span class="cov-dstat-sub">共 ${fmtNum(cur.totalBars)} 根</span>
              </div>
              <div class="cov-dstat">
                <span class="cov-dstat-k">已覆盖历史跨度</span>
                <span class="cov-dstat-v">${cur.yearsCovered} 年</span>
                <span class="cov-dstat-sub">全史 ${cur.yearsTotal} 年</span>
              </div>
              <div class="cov-dstat">
                <span class="cov-dstat-k">重刷率 · 最高深度</span>
                <span class="cov-dstat-v">${cur.maxDepth ? `${cur.maxDepth}×` : '—'}</span>
                <span class="cov-dstat-sub">重刷占比 ${cur.repeatPct}%</span>
              </div>
            </div>
          </div>
          <div class="cov-ctrl-left">
            <div class="cov-seg" role="group" aria-label="周期">
              <button type="button" data-cov-tf="1D" class="${ST.atlasTf === '1D' ? 'is-active' : ''}">1D 日线</button>
              <button type="button" data-cov-tf="1W" class="${ST.atlasTf === '1W' ? 'is-active' : ''}">1W 周线</button>
            </div>
            <div class="cov-seg" role="group" aria-label="数据口径">
              <button type="button" data-cov-src="all" class="${ST.atlasSource === 'all' ? 'is-active' : ''}">全部</button>
              <button type="button" data-cov-src="trainer" class="${ST.atlasSource === 'trainer' ? 'is-active' : ''}">仅盲测</button>
              <button type="button" data-cov-src="manual" class="${ST.atlasSource === 'manual' ? 'is-active' : ''}">仅手动</button>
            </div>
          </div>
        </section>

        <section class="cov-track-card" id="covMainTrackCard">
          <div class="cov-track-head">
            <div class="cov-track-title">
              <b>${esc(sym)} 历史时光热力轨</b>
              <span class="cov-track-span">${minYmd} ~ ${maxYmd}</span>
              ${cur.exactMode ? '<span class="cov-exact-tag" title="基于本地 KBIN 全部真实交易日精确索引统计">精确根数</span>' : '<span class="cov-est-tag" title="未加载全量 KBIN 时按 manifest 范围估算">≈ 估算</span>'}
            </div>
            ${renderHeatLegendHtml(false)}
          </div>

          <div class="cov-hist-bar">${renderDepthHistChips(cur, sym, tf, gaps, false)}</div>

          <div class="cov-track-stage" id="covMainTrack" data-sym="${esc(sym)}" data-tf="${esc(tf)}" data-ds="${cur.domainStart}" data-de="${cur.domainEnd}">
            <div class="cov-track-cells">
              ${buckets.map((b, i) => `<div class="cov-tcell${b.level > 0 ? ` has-cov cov-h${b.level}` : ''}" style="--cov-fill:${b.fillPct}%" data-bi="${i}"></div>`).join('')}
            </div>
            ${sparkSvg}
            ${renderTrackOverlayHtml(cur)}
            <div class="cov-track-cross" id="covTrackCross" hidden></div>
          </div>
          <div class="cov-track-years" id="covMainTrackYears">${yearTicks}</div>
          <div class="cov-track-hover" id="covTrackHover">悬停查看明细 · 单击选日 · <b>拖拽可框选区间直接补录或定向盲测</b></div>

          ${renderSelectionBarHtml(sym, tf, cur)}
        </section>

        ${renderSymbolPerformanceSection(sym, { isCrypto: false, defaultTf: tf, cur })}

        <div class="cov-detail-cols">
          <section class="cov-detail-card">
            <div class="cov-dcard-head">
              <h3>推荐补刷空白盲区</h3>
              <span class="cov-dcard-sub">${gaps.length ? `Top ${gaps.length} 最大未复盘区间` : '已全覆盖'}</span>
            </div>
            ${gaps.length ? `
            <div class="cov-gaps-stack">
              ${gaps.map(g => `
                <div class="cov-gap-row">
                  <div class="cov-gap-main">
                    <span class="cov-gap-rng">${g.startYmd} ~ ${g.endYmd}</span>
                    <span class="cov-gap-meta">约 ${fmtNum(g.estBars)} 根 · 占全史 ${g.pctShare}%</span>
                  </div>
                  <div class="cov-gap-acts">
                    <button type="button" class="cov-gap-btn" data-cov-act="jump-replay" data-sym="${esc(sym)}" data-tf="${esc(tf)}" data-ts="${g.startTs}" title="从 ${g.startYmd} 开始自由复盘">▶ 复盘</button>
                    <button type="button" class="cov-gap-btn is-blind" data-cov-act="start-blind" data-sym="${esc(sym)}" data-tf="${esc(tf)}" data-min="${g.startTs}" data-max="${g.endTs}" title="锁定在 ${g.startYmd}~${g.endYmd} 空白段开一局盲测">🎲 盲测</button>
                  </div>
                </div>
              `).join('')}
            </div>` : `<div class="cov-gaps-done">🎉 ${esc(sym)} 在 ${esc(tf)} 上已基本覆盖全历史，无大段空白盲区！</div>`}
          </section>

          <section class="cov-detail-card">
            <div class="cov-dcard-head">
              <h3>手动补录与记录管理</h3>
              <span class="cov-dcard-sub">手动/补录 ${manualPasses.length} 条</span>
            </div>
            <div class="cov-bf-panel">
              <div class="cov-bf-form">
                <label>开始日期 <input type="date" id="covBfStart" min="${minYmd}" max="${maxYmd}" value="${esc(draft.startYmd)}"></label>
                <label>结束日期 <input type="date" id="covBfEnd" min="${minYmd}" max="${maxYmd}" value="${esc(draft.endYmd)}"></label>
                <label>复盘次数 <input type="number" id="covBfCount" min="1" max="20" value="${esc(draft.count)}" title="填写该区间累计复盘过的次数，次数越高热力色阶越深"></label>
                <button type="button" class="btn btn-primary" data-cov-act="add-bf" data-sym="${esc(sym)}" data-tf="${esc(tf)}">＋ 添加补录</button>
                ${manualPasses.length && !pendingClear ? `<button type="button" class="btn btn-ghost btn-danger" data-cov-act="ask-clear-sym" data-sym="${esc(sym)}" data-tf="${esc(tf)}">清空</button>` : ''}
              </div>
              ${!draft.startYmd && !draft.endYmd ? `<div class="cov-bf-hint">提示：在上方时光轨按住拖拽框选区间，日期会自动填入下方。</div>` : ''}
              ${pendingBf ? `
              <div class="cov-inline-warn" role="alert">
                <span>⚠ 本次补录跨度（${pendingBf.sVal} ~ ${pendingBf.eVal}）占 ${esc(sym)} 全历史的 <b>${Math.round(pendingBf.ratio * 100)}%</b>，确认添加到覆盖统计吗？</span>
                <div class="cov-inline-acts">
                  <button type="button" class="btn btn-primary" data-cov-act="confirm-add-bf">确认补录</button>
                  <button type="button" class="btn btn-ghost" data-cov-act="cancel-add-bf">取消</button>
                </div>
              </div>` : ''}
              ${pendingClear ? `
              <div class="cov-inline-warn is-danger" role="alert">
                <span>⚠ 确认清空 <b>${esc(sym)} (${esc(tf)})</b> 的 ${manualPasses.length} 条手动/补录记录？（盲测战绩不受影响，10 秒内可撤销）</span>
                <div class="cov-inline-acts">
                  <button type="button" class="btn btn-danger" data-cov-act="confirm-clear-sym" data-sym="${esc(sym)}" data-tf="${esc(tf)}">确认清空</button>
                  <button type="button" class="btn btn-ghost" data-cov-act="cancel-clear-sym">取消</button>
                </div>
              </div>` : ''}
              ${manualPasses.length ? `
              <div class="cov-bf-list">
                ${manualPasses.slice(0, 20).map(p => `
                  <div class="cov-bf-row">
                    <span class="cov-bf-rng"><i class="cov-dot cov-h${C().depthToHeatLevel(p.w)}"></i>${fmtYmd(p.s)} ~ ${fmtYmd(p.e)}</span>
                    <span class="cov-bf-meta">${p.src === 'mark' ? '手动补录' : '自动步进'} · ${p.w} 次</span>
                    <button type="button" class="cov-bf-del" data-cov-act="del-pass" data-sym="${esc(sym)}" data-tf="${esc(tf)}" data-pid="${esc(p.id)}" title="删除此条记录" aria-label="删除记录">×</button>
                  </div>
                `).join('')}
              </div>` : `<div class="cov-bf-empty">暂无手动步进或补录记录（主站手动复盘步进会自动记录；盲测局由练习存档自动回溯）。</div>`}
            </div>
          </section>
        </div>
      </div>
    `;

    bindMainTrackEvents(body, cur, buckets);
    bindBackfillDraftInputs(body, sym, tf);
    syncTrackYearTicksAfterLayout(
      body.querySelector('#covMainTrack'),
      body.querySelector('#covMainTrackYears'),
      cur.domainStart,
      cur.domainEnd,
      trackW
    );
  }

  function bindBackfillDraftInputs(container, sym, tf) {
    const key = C().keyOf(sym, tf);
    const sInp = container.querySelector('#covBfStart');
    const eInp = container.querySelector('#covBfEnd');
    const cInp = container.querySelector('#covBfCount');
    if (!sInp || !eInp || !cInp) return;
    const sync = () => {
      ST.bfDraft[key] = {
        startYmd: sInp.value,
        endYmd: eInp.value,
        count: Math.max(1, Math.min(20, Number(cInp.value) || 1)),
      };
      ST.pendingBfConfirm = null;
    };
    sInp.addEventListener('input', sync);
    eInp.addEventListener('input', sync);
    cInp.addEventListener('input', sync);
  }

  function bindMainTrackEvents(container, cov, buckets) {
    const track = container.querySelector('#covMainTrack');
    if (!track || !cov) return;
    const ds = Number(track.dataset.ds);
    const de = Number(track.dataset.de);
    const tf = track.dataset.tf || '1D';
    const barSec = C().TF_SEC[tf] || C().DAY_SEC;
    const cross = container.querySelector('#covTrackCross');
    const hoverBar = container.querySelector('#covTrackHover');
    const rangeEl = container.querySelector('#covTrackRange');
    const defaultHint = '悬停查看明细 · 单击选日 · <b>拖拽可框选区间直接补录或定向盲测</b>';

    let drag = null;
    const ratioFromEvent = e => {
      const rect = track.getBoundingClientRect();
      return Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    };

    const showHoverInfo = ratio => {
      if (!(de > ds)) return;
      const ts = Math.round(ds + ratio * (de - ds));
      const bi = Math.min(buckets.length - 1, Math.floor(ratio * buckets.length));
      const b = buckets[bi];
      const info = C().queryDepthAt(cov, ts);
      if (cross) { cross.hidden = false; cross.style.left = `${(ratio * 100).toFixed(2)}%`; }
      if (!hoverBar) return;
      if (info.depth > 0) {
        const segExtra = b && b.coveredRatio > 0 ? ` · 本段覆盖 ${Math.round(b.coveredRatio * 100)}% (均 ${b.avgDepth}×)` : '';
        hoverBar.innerHTML = `<i class="cov-dot cov-h${info.level}"></i><b>${fmtYmd(ts)}</b>`
          + `<span>该日已复盘 <b>${info.depth}</b> 次（${fmtSourceBreakdown(info)}）${segExtra}</span>`;
      } else if (b && b.maxDepth > 0) {
        hoverBar.innerHTML = `<i class="cov-dot cov-h0"></i><b>${fmtYmd(ts)}</b>`
          + `<span>该日未复盘 · 本段覆盖 ${Math.round(b.coveredRatio * 100)}%（均 ${b.avgDepth}× / 峰值 ${b.maxDepth}×）</span>`;
      } else {
        hoverBar.innerHTML = `<i class="cov-dot cov-h0"></i><b>${fmtYmd(ts)}</b><span>未复盘空白区 · 单击选日或拖拽框选</span>`;
      }
    };

    track.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !(de > ds)) return;
      const r0 = ratioFromEvent(e);
      drag = { pointerId: e.pointerId, startX: e.clientX, r0, r1: r0, moved: false };
      try { track.setPointerCapture(e.pointerId); } catch {}
    });

    track.addEventListener('pointermove', e => {
      if (!(de > ds)) return;
      const ratio = ratioFromEvent(e);
      if (drag && e.pointerId === drag.pointerId) {
        drag.r1 = ratio;
        if (Math.abs(e.clientX - drag.startX) >= 6) drag.moved = true;
        if (drag.moved) {
          const p0 = Math.min(drag.r0, drag.r1);
          const p1 = Math.max(drag.r0, drag.r1);
          if (rangeEl) {
            rangeEl.hidden = false;
            rangeEl.style.left = `${(p0 * 100).toFixed(2)}%`;
            rangeEl.style.width = `${Math.max(0.8, (p1 - p0) * 100).toFixed(2)}%`;
          }
          const t0 = Math.round(ds + p0 * (de - ds));
          const t1 = Math.round(ds + p1 * (de - ds));
          const estBars = Math.max(1, Math.round((t1 - t0) / barSec) + 1);
          if (hoverBar) {
            hoverBar.innerHTML = `<i class="cov-dot cov-h3"></i><b>${fmtYmd(t0)} ~ ${fmtYmd(t1)}</b><span>框选约 ${fmtNum(estBars)} 根 · 松开鼠标确认</span>`;
          }
          return;
        }
      }
      showHoverInfo(ratio);
    });

    const finishDrag = e => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const d = drag;
      drag = null;
      try { track.releasePointerCapture(e.pointerId); } catch {}
      const r1 = ratioFromEvent(e);
      ST.pendingBfConfirm = null;
      if (d.moved) {
        const p0 = Math.min(d.r0, r1);
        const p1 = Math.max(d.r0, r1);
        ST.selectedRange = {
          startTs: Math.round(ds + p0 * (de - ds)),
          endTs: Math.round(ds + p1 * (de - ds)),
        };
        ST.selectedTs = null;
      } else {
        ST.selectedTs = Math.round(ds + r1 * (de - ds));
        ST.selectedRange = null;
      }
      withPreservedAtlasScroll(() => renderAtlasTabContent(false));
    };

    track.addEventListener('pointerup', finishDrag);
    track.addEventListener('pointercancel', () => {
      drag = null;
      withPreservedAtlasScroll(() => renderAtlasTabContent(false));
    });

    track.addEventListener('pointerleave', () => {
      if (drag) return;
      if (cross) cross.hidden = true;
      if (hoverBar) hoverBar.innerHTML = defaultHint;
    });
  }

  // ---- 6C. 加密多周期总览 & 单币详情页 ----
  function renderCryptoOverview(body) {
    const cry = computeCrypto(ST.atlasSource);
    ST.lastCrypto = cry;
    if (!cry) { body.innerHTML = ''; return; }
    const tf = ST.atlasCryptoTf;
    const grp = cry.matrix[tf];

    body.innerHTML = `
      <div class="cov-ctrl-strip">
        <div class="cov-ctrl-left">
          <div class="cov-seg" role="group" aria-label="加密周期">
            ${['4H', '1H', '15m'].map(t => `<button type="button" data-cov-ctf="${t}" class="${tf === t ? 'is-active' : ''}">${t} (${fmtPct(cry.matrix[t].pct, 1)})</button>`).join('')}
          </div>
          <div class="cov-seg" role="group" aria-label="数据口径">
            <button type="button" data-cov-src="all" class="${ST.atlasSource === 'all' ? 'is-active' : ''}">全部口径</button>
            <button type="button" data-cov-src="trainer" class="${ST.atlasSource === 'trainer' ? 'is-active' : ''}">仅盲测</button>
            <button type="button" data-cov-src="manual" class="${ST.atlasSource === 'manual' ? 'is-active' : ''}">仅自由复盘</button>
          </div>
          ${ST.atlasSource !== 'all' ? `<span class="cov-filter-chip">筛选：${esc(sourceLabel(ST.atlasSource))} <button type="button" data-cov-src="all" aria-label="恢复全部口径">✕</button></span>` : ''}
        </div>
        <div class="cov-ctrl-right">
          ${renderHeatLegendHtml(true)}
        </div>
      </div>

      <div class="cov-kpi-grid is-crypto-grid">
        ${['4H', '1H', '15m'].map(t => {
          const m = cry.matrix[t];
          return `
            <div class="cov-kpi is-crypto-kpi${t === tf ? ' is-hero' : ''}" role="button" tabindex="0" data-cov-ctf="${t}">
              <div class="cov-kpi-ring">${renderRingSvg(m.pct, 50, 4.5)}</div>
              <div class="cov-kpi-meta">
                <div class="cov-kpi-lbl"><span>加密 <b>${t}</b> 三币覆盖</span><span class="cov-badge tone-${m.milestone.tone}">${m.milestone.label}</span></div>
                <div class="cov-kpi-val">${fmtPct(m.pct, 2)}</div>
                <div class="cov-kpi-sub">${fmtNum(m.coveredBars)} / ${fmtNum(m.totalBars)} 根${m.maxDepth ? ` · 峰 ${m.maxDepth}×` : ''}</div>
              </div>
            </div>
          `;
        }).join('')}
      </div>

      <section class="cov-list-sec">
        <div class="cov-list-table is-crypto">
          <div class="cov-list-head" aria-hidden="true">
            <span>币种 · ${esc(tf)}</span>
            <span>历史覆盖分布（点击行进入交互时光详情页）</span>
            <span class="cov-lh-r">覆盖率</span>
            <span class="cov-lh-r">峰值</span>
            <span class="cov-lh-r">操作</span>
          </div>
          <div class="cov-list-rows">
            ${['BTC', 'ETH', 'SOL'].map(sym => {
              const sc = grp.bySymbol[sym];
              const dotColor = sym === 'BTC' ? '#f59e0b' : (sym === 'ETH' ? '#818cf8' : '#06b6d4');
              const dnaHtml = renderMiniDnaHtml(C().buildDnaBuckets(sc, 48), 'cov-row-dna', 28);
              return `
                <div role="button" tabindex="0" class="cov-row${sc.pct <= 0 ? ' is-zero' : ''}" data-cov-open-crypto-detail="${sym}" aria-label="${sym} ${tf} 覆盖率 ${fmtPct(sc.pct, 2)}，点击进入详情页">
                  <div class="cov-r-id">
                    <div class="cov-r-sym-line">
                      <span class="cov-sym-dot" style="background:${dotColor}"></span>
                      <span class="cov-r-sym">${sym}</span>
                      <span class="cov-r-name">${esc(symbolDisplayName(sym))}</span>
                    </div>
                    <span class="cov-r-name">${fmtYmd(sc.domainStart)} ~ ${fmtYmd(sc.domainEnd)}</span>
                  </div>
                  <div class="cov-r-dna-col">${dnaHtml}</div>
                  <div class="cov-r-pct-col">
                    <span class="cov-r-pct">${fmtPct(sc.pct, 2)}</span>
                    <span class="cov-r-bars">${fmtNum(sc.coveredBars)} / ${fmtNum(sc.totalBars)}</span>
                  </div>
                  <div class="cov-r-depth-col">${renderDepthPillHtml(sc.maxDepth)}</div>
                  <div class="cov-r-act-col">
                    <button type="button" class="btn btn-primary cov-xs-btn" data-cov-act="open-crypto" data-sym="${sym}" data-tf="${tf}">▶ 复盘</button>
                    <span class="cov-row-enter">详情 ›</span>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </section>
    `;
  }

  function renderCryptoDetail(body) {
    const cry = computeCrypto(ST.atlasSource);
    ST.lastCrypto = cry;
    if (!cry) { body.innerHTML = ''; return; }
    const tf = ST.atlasCryptoTf;
    const sym = ST.atlasCryptoSym || 'BTC';
    const sc = cry.matrix?.[tf]?.bySymbol?.[sym];
    if (!sc) { body.innerHTML = ''; return; }

    const trackW = estimateTrackWidthPx();
    const nBuckets = C().computeAdaptiveBucketCount(trackW, { min: 44, max: 160, pxPerCell: 5 });
    const bList = C().buildDnaBuckets(sc, nBuckets);
    const gaps = C().findUncoveredGaps(sc, { limit: 4 });
    const yearTicks = renderYearTicksHtml(sc.domainStart, sc.domainEnd, trackW);

    body.innerHTML = `
      <div class="cov-detail-view">
        <section class="cov-detail-hero">
          <div class="cov-detail-hero-left">
            <div class="cov-kpi-ring">${renderRingSvg(sc.pct, 68, 5.5)}</div>
            <div class="cov-detail-stats">
              <div class="cov-dstat">
                <span class="cov-dstat-k">历史覆盖率</span>
                <span class="cov-dstat-v is-accent">${fmtPct(sc.pct, 2)}</span>
                <span class="cov-dstat-sub">${sym} · ${tf}</span>
              </div>
              <div class="cov-dstat">
                <span class="cov-dstat-k">已刷 / 总 K 线</span>
                <span class="cov-dstat-v">${fmtNum(sc.coveredBars)}</span>
                <span class="cov-dstat-sub">共 ${fmtNum(sc.totalBars)} 根</span>
              </div>
              <div class="cov-dstat">
                <span class="cov-dstat-k">时间跨度</span>
                <span class="cov-dstat-v">${sc.yearsCovered} 年</span>
                <span class="cov-dstat-sub">全史 ${sc.yearsTotal} 年</span>
              </div>
              <div class="cov-dstat">
                <span class="cov-dstat-k">重刷率 · 最高深度</span>
                <span class="cov-dstat-v">${sc.maxDepth ? `${sc.maxDepth}×` : '—'}</span>
                <span class="cov-dstat-sub">重刷占比 ${sc.repeatPct}%</span>
              </div>
            </div>
          </div>
          <div class="cov-ctrl-left">
            <div class="cov-seg" role="group" aria-label="加密周期">
              ${['4H', '1H', '15m'].map(t => `<button type="button" data-cov-ctf="${t}" class="${tf === t ? 'is-active' : ''}">${t}</button>`).join('')}
            </div>
            <div class="cov-seg" role="group" aria-label="数据口径">
              <button type="button" data-cov-src="all" class="${ST.atlasSource === 'all' ? 'is-active' : ''}">全部</button>
              <button type="button" data-cov-src="trainer" class="${ST.atlasSource === 'trainer' ? 'is-active' : ''}">仅盲测</button>
              <button type="button" data-cov-src="manual" class="${ST.atlasSource === 'manual' ? 'is-active' : ''}">仅自由</button>
            </div>
          </div>
        </section>

        <section class="cov-track-card">
          <div class="cov-track-head">
            <div class="cov-track-title">
              <b>${sym} · ${tf} 历史时光热力轨</b>
              <span class="cov-track-span">${fmtYmd(sc.domainStart)} ~ ${fmtYmd(sc.domainEnd)}</span>
            </div>
            ${renderHeatLegendHtml(false)}
          </div>

          <div class="cov-hist-bar">${renderDepthHistChips(sc, sym, tf, gaps, true)}</div>

          <div class="cov-track-stage is-crypto-detail is-interactive" id="covCryptoTrack" data-cov-ctrack="${sym}" data-ds="${sc.domainStart}" data-de="${sc.domainEnd}" data-tf="${tf}">
            <div class="cov-track-cells">
              ${bList.map((b, i) => `<div class="cov-tcell${b.level > 0 ? ` has-cov cov-h${b.level}` : ''}" style="--cov-fill:${b.fillPct}%" data-bi="${i}"></div>`).join('')}
            </div>
            <div class="cov-track-cross" hidden></div>
          </div>
          <div class="cov-track-years" id="covCryptoTrackYears">${yearTicks}</div>
          <div class="cov-track-hover" data-cov-chover="${sym}">悬停查看任意时刻复盘次数 · <b>点击轨道直达该时刻自由复盘</b></div>
        </section>

        ${renderSymbolPerformanceSection(sym, { isCrypto: true, defaultTf: tf })}

        <div class="cov-detail-cols is-single">
          <section class="cov-detail-card">
            <div class="cov-dcard-head">
              <h3>推荐补刷空白盲区</h3>
              <span class="cov-dcard-sub">${gaps.length ? `Top ${gaps.length} 最大未复盘空白段` : '已全覆盖'}</span>
            </div>
            ${gaps.length ? `
            <div class="cov-gaps-stack">
              ${gaps.map(g => `
                <div class="cov-gap-row">
                  <div class="cov-gap-main">
                    <span class="cov-gap-rng">${g.startYmd} ~ ${g.endYmd}</span>
                    <span class="cov-gap-meta">约 ${fmtNum(g.estBars)} 根 · 占全史 ${g.pctShare}%</span>
                  </div>
                  <div class="cov-gap-acts">
                    <button type="button" class="cov-gap-btn" data-cov-act="open-crypto-date" data-sym="${sym}" data-tf="${tf}" data-ymd="${g.startYmd}">▶ 自由复盘</button>
                  </div>
                </div>
              `).join('')}
            </div>` : `<div class="cov-gaps-done">🎉 ${sym} 在 ${tf} 上已基本覆盖全历史，无大段空白盲区！</div>`}
          </section>
        </div>
      </div>
    `;

    const track = body.querySelector('#covCryptoTrack');
    const yearsEl = body.querySelector('#covCryptoTrackYears');
    syncTrackYearTicksAfterLayout(track, yearsEl, sc.domainStart, sc.domainEnd, trackW);

    if (track) {
      const ds = Number(track.dataset.ds);
      const de = Number(track.dataset.de);
      const cross = track.querySelector('.cov-track-cross');
      const hoverBar = body.querySelector(`[data-cov-chover="${sym}"]`);
      const defaultHtml = '悬停查看任意时刻复盘次数 · <b>点击轨道直达该时刻自由复盘</b>';

      const onMove = e => {
        if (!sc || !(de > ds)) return;
        const rect = track.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
        const ts = Math.round(ds + ratio * (de - ds));
        const bi = Math.min(bList.length - 1, Math.floor(ratio * bList.length));
        const b = bList[bi];
        const info = C().queryDepthAt(sc, ts);
        if (cross) {
          cross.hidden = false;
          cross.removeAttribute('hidden');
          cross.style.left = `${(ratio * 100).toFixed(2)}%`;
        }
        if (!hoverBar) return;
        if (info.depth > 0) {
          hoverBar.innerHTML = `<i class="cov-dot cov-h${info.level}"></i><b>${fmtYmd(ts)}</b><span>该时刻已复盘 <b>${info.depth}</b> 次（${fmtSourceBreakdown(info)}）· 点击重刷</span>`;
        } else if (b && b.maxDepth > 0) {
          hoverBar.innerHTML = `<i class="cov-dot cov-h0"></i><b>${fmtYmd(ts)}</b><span>该时刻未复盘 · 本段覆盖 ${Math.round(b.coveredRatio * 100)}% (均 ${b.avgDepth}× / 峰 ${b.maxDepth}×)</span>`;
        } else {
          hoverBar.innerHTML = `<i class="cov-dot cov-h0"></i><b>${fmtYmd(ts)}</b><span>未复盘空白区 · 点击从此时刻开启 ${sym} ${tf} 自由复盘</span>`;
        }
      };

      const onLeave = () => {
        if (cross) cross.hidden = true;
        if (hoverBar) hoverBar.innerHTML = defaultHtml;
      };

      track.addEventListener('pointermove', onMove);
      track.addEventListener('mousemove', onMove);
      track.addEventListener('pointerleave', onLeave);
      track.addEventListener('mouseleave', onLeave);

      track.addEventListener('click', e => {
        if (!(de > ds)) return;
        const rect = track.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
        const ts = Math.round(ds + ratio * (de - ds));
        openCryptoStudioTarget(sym, tf, fmtYmdHmUtc(ts));
      });
    }
  }

  function renderAtlasTabContent(resetScroll = false) {
    if (!ST.atlasOpen || !C()) return;
    const body = document.getElementById('covAtlasBody');
    if (!body) return;

    const prevScroll = resetScroll ? 0 : body.scrollTop;
    const nextKey = `${ST.atlasTab}:${ST.atlasView}`;
    const switchingView = ST.atlasRenderedKey !== nextKey;
    ST.atlasRenderedKey = nextKey;

    if (ST.atlasTab === 'crypto') {
      if (ST.atlasView === 'detail') renderCryptoDetail(body);
      else renderCryptoOverview(body);
      renderAtlasHeader();
    } else {
      ST.atlasPortfolio = computePortfolio(ST.atlasTf, ST.atlasSource);
      renderAtlasHeader();
      if (ST.atlasView === 'detail') {
        renderMarketDetail(body);
      } else {
        if (switchingView) body.innerHTML = '';
        ensureMarketOverviewSlots(body);
        renderMarketCtrl();
        renderMarketOverviewKpi();
        renderMarketListTabs();
        renderMarketListRows();
      }
    }

    body.scrollTop = switchingView || resetScroll ? 0 : prevScroll;
  }

  function openDetailView(sym) {
    if (isBlindMasked()) {
      root.showToast?.('盲测未揭示期间暂不可查看单品种时光详情', 'info', 2000);
      return;
    }
    const body = document.getElementById('covAtlasBody');
    if (body && ST.atlasView === 'overview') ST.atlasOverviewScroll = body.scrollTop;
    ST.atlasSym = sym;
    ST.atlasView = 'detail';
    ST.selectedTs = null;
    ST.selectedRange = null;
    ST.pendingBfConfirm = null;
    ST.pendingClearKey = null;
    resetDetailRecordState();
    renderAtlasTabContent(true);
    requestAnimationFrame(() => {
      document.querySelector('#coverageAtlasModal [data-cov-act="back-overview"]')?.focus?.({ preventScroll: true });
    });
  }

  function openCryptoDetailView(sym) {
    const body = document.getElementById('covAtlasBody');
    if (body && ST.atlasView === 'overview') ST.atlasOverviewScroll = body.scrollTop;
    ST.atlasCryptoSym = sym;
    ST.atlasView = 'detail';
    resetDetailRecordState();
    renderAtlasTabContent(true);
    requestAnimationFrame(() => {
      document.querySelector('#coverageAtlasModal [data-cov-act="back-overview"]')?.focus?.({ preventScroll: true });
    });
  }

  function backToOverview() {
    if (ST.atlasView !== 'detail') return;
    ST.atlasView = 'overview';
    ST.selectedTs = null;
    ST.selectedRange = null;
    ST.pendingBfConfirm = null;
    ST.pendingClearKey = null;
    resetDetailRecordState();
    renderAtlasTabContent(true);
    const body = document.getElementById('covAtlasBody');
    if (body && ST.atlasOverviewScroll > 0) body.scrollTop = ST.atlasOverviewScroll;
    requestAnimationFrame(() => {
      const sel = ST.atlasTab === 'crypto'
        ? `[data-cov-open-crypto-detail="${CSS.escape ? CSS.escape(ST.atlasCryptoSym) : ST.atlasCryptoSym}"]`
        : `#covListRows [data-cov-open-detail="${CSS.escape ? CSS.escape(ST.atlasSym) : ST.atlasSym}"]`;
      const row = document.querySelector(sel);
      (row || document.querySelector('#coverageAtlasModal .cov-atlas-tabs [aria-selected="true"]'))?.focus?.({ preventScroll: true });
    });
  }

  async function openCryptoStudioTarget(sym, tf, freeDateStr) {
    closeAtlas();
    try {
      if (!root.CryptoDrillUI && root.LazyFeatures?.ensure) {
        await root.LazyFeatures.ensure('cryptoDrill');
      }
      root.CryptoDrillUI?.open?.({
        fresh: true,
        mode: freeDateStr ? 'free' : 'blind',
        tf,
        symbols: [sym],
        freeDateStr: freeDateStr || undefined,
      });
    } catch (err) {
      root.showToast?.('⚠ 无法打开加密复盘：' + (err?.message || err), 'warn', 2400);
    }
  }

  function commitBackfill({ sym, tf, sVal, eVal, sTs, eTs, cnt }) {
    const pass = ReplayCoverage.addBackfill(sym, tf, sTs, eTs, cnt);
    ST.pendingBfConfirm = null;
    if (pass) {
      delete ST.bfDraft[C().keyOf(sym, tf)];
      root.showToast?.(`✓ 已补录 ${sym} (${sVal} ~ ${eVal}) · ${cnt} 次`, 'ok', {
        ms: 6500,
        action: {
          label: '撤销',
          onClick: () => {
            ReplayCoverage.removePass(sym, tf, pass.id);
            root.showToast?.('↶ 已撤销刚才的补录', 'info', 2000);
          },
        },
      });
    }
    if (ST.atlasOpen) {
      withPreservedAtlasScroll(() => renderAtlasTabContent(false));
    }
  }

  async function switchMainSymbolAndClose(sym) {
    closeAtlas();
    if (root.isCryptoDrillOpen?.()) root.CryptoDrillUI?.close?.();
    if (typeof switchSymbol === 'function') {
      await switchSymbol(sym);
    } else if (typeof root.switchSymbol === 'function') {
      await root.switchSymbol(sym);
    }
  }

  async function handleAtlasClick(e) {
    // 优先处理嵌套按钮（如返回总览、列表行上的「切主图」↗、交易定位等）
    const actB = e.target.closest('[data-cov-act]');
    if (actB) {
      e.stopPropagation();
      const act = actB.dataset.covAct;

      if (act === 'close') { closeAtlas(); return; }
      if (act === 'back-overview') { backToOverview(); return; }
      if (act === 'clear-sel') {
        ST.selectedTs = null;
        ST.selectedRange = null;
        ST.pendingBfConfirm = null;
        withPreservedAtlasScroll(() => renderAtlasTabContent(false));
        return;
      }
      if (act === 'fill-range-bf') {
        const sym = actB.dataset.sym;
        const tf = actB.dataset.tf || '1D';
        const sTs = Number(actB.dataset.s);
        const eTs = Number(actB.dataset.e);
        ST.bfDraft[C().keyOf(sym, tf)] = { startYmd: fmtYmd(sTs), endYmd: fmtYmd(eTs), count: 1 };
        ST.pendingBfConfirm = null;
        withPreservedAtlasScroll(() => renderAtlasTabContent(false));
        requestAnimationFrame(() => document.getElementById('covBfCount')?.focus());
        return;
      }
      if (act === 'add-bf') {
        const sym = actB.dataset.sym;
        const tf = actB.dataset.tf || '1D';
        const sVal = document.getElementById('covBfStart')?.value || '';
        const eVal = document.getElementById('covBfEnd')?.value || '';
        const cnt = Math.max(1, Math.min(20, Number(document.getElementById('covBfCount')?.value) || 1));
        const sTs = Date.parse(`${sVal}T00:00:00Z`) / 1000;
        const eTs = Date.parse(`${eVal}T00:00:00Z`) / 1000;
        if (!sVal || !eVal || !Number.isFinite(sTs) || !Number.isFinite(eTs) || eTs < sTs) {
          root.showToast?.('⚠ 请先选择有效的开始与结束日期（可直接在上方轨道拖拽框选）', 'warn', 2800);
          return;
        }
        const cur = ST.atlasPortfolio?.bySymbol?.[sym];
        const ratio = cur ? C().checkBackfillSpanRatio(sTs, eTs, cur.domainStart, cur.domainEnd) : 0;
        if (ratio > 0.2) {
          ST.pendingBfConfirm = { sym, tf, sVal, eVal, sTs, eTs, cnt, ratio };
          withPreservedAtlasScroll(() => renderAtlasTabContent(false));
          return;
        }
        commitBackfill({ sym, tf, sVal, eVal, sTs, eTs, cnt });
        return;
      }
      if (act === 'confirm-add-bf') {
        if (ST.pendingBfConfirm) commitBackfill(ST.pendingBfConfirm);
        return;
      }
      if (act === 'cancel-add-bf') {
        ST.pendingBfConfirm = null;
        withPreservedAtlasScroll(() => renderAtlasTabContent(false));
        return;
      }
      if (act === 'del-pass') {
        ReplayCoverage.removePass(actB.dataset.sym, actB.dataset.tf || '1D', actB.dataset.pid);
        withPreservedAtlasScroll(() => renderAtlasTabContent(false));
        return;
      }
      if (act === 'ask-clear-sym') {
        ST.pendingClearKey = C().keyOf(actB.dataset.sym, actB.dataset.tf || '1D');
        ST.pendingBfConfirm = null;
        withPreservedAtlasScroll(() => renderAtlasTabContent(false));
        return;
      }
      if (act === 'cancel-clear-sym') {
        ST.pendingClearKey = null;
        withPreservedAtlasScroll(() => renderAtlasTabContent(false));
        return;
      }
      if (act === 'confirm-clear-sym') {
        const sym = actB.dataset.sym;
        const tf = actB.dataset.tf || '1D';
        const key = C().keyOf(sym, tf);
        const backup = (ReplayCoverage.getStore().passes?.[key] || []).map(p => ({ ...p }));
        ST.pendingClearKey = null;
        const n = ReplayCoverage.clearSymbol(sym, tf);
        if (n > 0) {
          root.showToast?.(`✓ 已清空 ${sym} (${tf}) ${n} 条手动记录`, 'info', {
            ms: 10000,
            action: {
              label: '撤销清空',
              onClick: () => {
                ReplayCoverage.restorePasses(sym, tf, backup);
                root.showToast?.(`↶ 已恢复 ${sym} (${tf}) ${backup.length} 条记录`, 'ok', 2200);
              },
            },
          });
        }
        withPreservedAtlasScroll(() => renderAtlasTabContent(false));
        return;
      }
      if (act === 'switch-sym') {
        await switchMainSymbolAndClose(actB.dataset.sym);
        return;
      }
      if (act === 'jump-replay') {
        const sym = actB.dataset.sym;
        const tf = actB.dataset.tf || '1D';
        const ts = Number(actB.dataset.ts);
        closeAtlas();
        if (root.isCryptoDrillOpen?.()) root.CryptoDrillUI?.close?.();
        if (typeof root.jumpToReplayTarget === 'function') {
          await root.jumpToReplayTarget(sym, tf, ts);
        } else if (typeof enterReplay === 'function') {
          enterReplay(ts, { ignoreSaved: true });
        }
        return;
      }
      if (act === 'locate-trade') {
        const sym = actB.dataset.sym;
        const tf = actB.dataset.tf || '1D';
        const ts = Number(actB.dataset.ts);
        if (!sym || !Number.isFinite(ts)) return;
        if (tf === '4H' || tf === '1H' || tf === '15m') {
          await openCryptoStudioTarget(sym, tf, fmtYmdHmUtc(ts));
          return;
        }
        closeAtlas();
        if (root.isCryptoDrillOpen?.()) root.CryptoDrillUI?.close?.();
        if (typeof root.jumpToReplayTarget === 'function') {
          await root.jumpToReplayTarget(sym, tf, ts);
        } else if (typeof enterReplay === 'function') {
          enterReplay(ts, { ignoreSaved: true });
        }
        return;
      }
      if (act === 'retry-session') {
        const sid = actB.dataset.sid;
        const s = (getPracticeStore()?.list?.() || []).find(x => String(x?.id) === String(sid));
        if (!s || !Number.isFinite(Number(s.startTs))) return;
        if (typeof TR !== 'undefined' && TR.active) {
          root.showToast?.('⚠ 当前有进行中的练习，请先结束再重练', 'warn', 2400);
          return;
        }
        if (typeof positions !== 'undefined' && Array.isArray(positions) && positions.length) {
          root.showToast?.('⚠ 当前有未平仓持仓，请先平仓再开始练习', 'warn', 2400);
          return;
        }
        closeAtlas();
        if (root.isCryptoDrillOpen?.()) root.CryptoDrillUI?.close?.();
        const steps = s.maxSteps || s.steps;
        if (typeof TR !== 'undefined') TR.maxStep = Math.min(500, Math.max(20, Number(steps) || 200));
        if (typeof enterTrainer === 'function') {
          await enterTrainer({
            repeat: {
              sym: s.sym,
              tf: s.tf,
              startTs: s.startTs,
              steps,
              capital0: s.capital0 || s.capital,
              id: s.id,
              mode: s.research?.mode,
              rule: s.research?.rule,
            },
          });
        }
        return;
      }
      if (act === 'review-crypto-session') {
        const sid = actB.dataset.sid;
        const ps = getPracticeStore();
        const baseRow = (ps?.list?.() || []).find(x => String(x?.id) === String(sid));
        if (!baseRow) return;
        let fullRow = baseRow;
        if (typeof ps?.getFull === 'function') {
          try { fullRow = (await ps.getFull(baseRow.id)) || baseRow; } catch {}
        }
        if (!Number.isFinite(Number(fullRow.startTs))) return;
        closeAtlas();
        try {
          if (!root.CryptoDrillUI && root.LazyFeatures?.ensure) {
            await root.LazyFeatures.ensure('cryptoDrill');
          }
          const syms = Array.isArray(fullRow.symbols) && fullRow.symbols.length
            ? fullRow.symbols
            : String(fullRow.sym || 'BTC').split('+').filter(Boolean);
          root.CryptoDrillUI?.open?.({
            fresh: true,
            symbols: syms.length ? syms : ['BTC'],
            tf: fullRow.tf || '1H',
            mode: 'blind',
            forward: fullRow.maxSteps || 200,
            targetStartSec: fullRow.startTs,
            startRevealed: true,
            reviewSession: fullRow,
          });
        } catch (err) {
          root.showToast?.('⚠ 无法打开加密历史回看：' + (err?.message || err), 'warn', 2400);
        }
        return;
      }
      if (act === 'toggle-tr-legs') {
        const uid = actB.dataset.uid;
        if (!uid) return;
        if (ST.detailExpandedTrades.has(uid)) ST.detailExpandedTrades.delete(uid);
        else ST.detailExpandedTrades.add(uid);
        withPreservedAtlasScroll(() => renderAtlasTabContent(false));
        return;
      }
      if (act === 'toggle-sess') {
        const sid = actB.dataset.sid;
        if (!sid) return;
        if (ST.detailExpandedSids.has(sid)) ST.detailExpandedSids.delete(sid);
        else ST.detailExpandedSids.add(sid);
        withPreservedAtlasScroll(() => renderAtlasTabContent(false));
        return;
      }
      if (act === 'more-trades') {
        ST.detailTradeLimit += 25;
        withPreservedAtlasScroll(() => renderAtlasTabContent(false));
        return;
      }
      if (act === 'more-sessions') {
        ST.detailSessLimit += 20;
        withPreservedAtlasScroll(() => renderAtlasTabContent(false));
        return;
      }
      if (act === 'start-blind') {
        const sym = actB.dataset.sym;
        const tf = actB.dataset.tf || '1D';
        const barSec = C().TF_SEC[tf] || C().DAY_SEC;
        const minTs = Number(actB.dataset.min || actB.dataset.ts);
        const maxTs = Number(actB.dataset.max || (minTs + 120 * barSec));
        closeAtlas();
        if (root.isCryptoDrillOpen?.()) root.CryptoDrillUI?.close?.();
        if (typeof enterTrainer === 'function') {
          await enterTrainer({ rangeHint: { sym, tf, minTs, maxTs } });
        }
        return;
      }
      if (act === 'open-crypto' || act === 'open-crypto-date') {
        const sym = actB.dataset.sym || 'BTC';
        const tf = actB.dataset.tf || '1H';
        const ymd = actB.dataset.ymd || '';
        await openCryptoStudioTarget(sym, tf, ymd ? `${ymd}T00:00` : '');
        return;
      }
      return;
    }

    const recTfB = e.target.closest('[data-cov-rec-tf]');
    if (recTfB) {
      const nextTf = recTfB.dataset.covRecTf || 'ALL';
      if (ST.detailRecTf === nextTf) return;
      ST.detailRecTf = nextTf;
      ST.detailTradeLimit = 25;
      ST.detailSessLimit = 20;
      withPreservedAtlasScroll(() => renderAtlasTabContent(false));
      return;
    }

    const recTabB = e.target.closest('[data-cov-rec-tab]');
    if (recTabB) {
      const nextTab = recTabB.dataset.covRecTab === 'sessions' ? 'sessions' : 'trades';
      if (ST.detailRecTab === nextTab) return;
      ST.detailRecTab = nextTab;
      withPreservedAtlasScroll(() => renderAtlasTabContent(false));
      return;
    }

    const trFilterB = e.target.closest('[data-cov-tr-filter]');
    if (trFilterB) {
      const nextF = trFilterB.dataset.covTrFilter || 'all';
      if (ST.detailTradeFilter === nextF) return;
      ST.detailTradeFilter = nextF;
      ST.detailTradeLimit = 25;
      withPreservedAtlasScroll(() => renderAtlasTabContent(false));
      return;
    }

    const tabB = e.target.closest('[data-cov-tab]');
    if (tabB) {
      if (ST.atlasTab === tabB.dataset.covTab && ST.atlasView === 'overview') return;
      ST.atlasTab = tabB.dataset.covTab;
      ST.atlasView = 'overview';
      ST.atlasOverviewScroll = 0;
      ST.selectedTs = null;
      ST.selectedRange = null;
      ST.pendingBfConfirm = null;
      ST.pendingClearKey = null;
      resetDetailRecordState();
      renderAtlasTabContent(true);
      return;
    }

    const tfB = e.target.closest('[data-cov-tf]');
    if (tfB) {
      if (ST.atlasTf === tfB.dataset.covTf) return;
      ST.atlasTf = tfB.dataset.covTf;
      ST.selectedTs = null;
      ST.selectedRange = null;
      ST.pendingBfConfirm = null;
      ST.pendingClearKey = null;
      withPreservedAtlasScroll(() => renderAtlasTabContent(false));
      return;
    }

    const ctfB = e.target.closest('[data-cov-ctf]');
    if (ctfB) {
      if (ST.atlasCryptoTf === ctfB.dataset.covCtf) return;
      ST.atlasCryptoTf = ctfB.dataset.covCtf;
      withPreservedAtlasScroll(() => renderAtlasTabContent(false));
      return;
    }

    const srcB = e.target.closest('[data-cov-src]');
    if (srcB) {
      if (ST.atlasSource === srcB.dataset.covSrc) return;
      ST.atlasSource = srcB.dataset.covSrc;
      saveAtlasPrefs();
      withPreservedAtlasScroll(() => renderAtlasTabContent(false));
      return;
    }

    const mktB = e.target.closest('[data-cov-mkt]');
    if (mktB) {
      ST.atlasMarket = mktB.dataset.covMkt;
      saveAtlasPrefs();
      withPreservedAtlasScroll(() => {
        renderMarketListTabs();
        renderMarketListRows();
      });
      return;
    }

    const openCryptoDet = e.target.closest('[data-cov-open-crypto-detail]');
    if (openCryptoDet) {
      openCryptoDetailView(openCryptoDet.dataset.covOpenCryptoDetail);
      return;
    }

    const openDet = e.target.closest('[data-cov-open-detail]');
    if (openDet) {
      openDetailView(openDet.dataset.covOpenDetail);
    }
  }

  function handleAtlasDblClick(e) {
    if (isBlindMasked()) return;
    const row = e.target.closest('[data-cov-open-detail]');
    if (row && !e.target.closest('button')) {
      openDetailView(row.dataset.covOpenDetail);
    }
  }

  function handleAtlasKeyDown(e) {
    if (!ST.atlasOpen) return;
    const modal = document.getElementById('coverageAtlasModal');
    if (!modal) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (ST.atlasView === 'detail') backToOverview();
      else closeAtlas();
      return;
    }

    if (e.key === 'Tab') {
      const items = getFocusableInModal(modal);
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!modal.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && (active === first || active === modal)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }

    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const tab = document.activeElement?.closest?.('[role="tab"]');
      const list = tab?.closest?.('[role="tablist"]');
      if (tab && list && modal.contains(list)) {
        const tabs = [...list.querySelectorAll('[role="tab"]')];
        const idx = tabs.indexOf(tab);
        if (idx >= 0 && tabs.length > 1) {
          e.preventDefault();
          const next = tabs[(idx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
          next.focus();
          next.click();
        }
      }
      return;
    }

    if ((e.key === 'Enter' || e.key === ' ') && document.activeElement?.matches?.('[data-cov-open-detail], [data-cov-open-crypto-detail], [data-cov-ctf], [data-cov-act="toggle-tr-legs"], [data-cov-act="toggle-sess"]')) {
      e.preventDefault();
      document.activeElement.click();
    }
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
      // 盲测未揭示期间按三币总口径展示，不泄露当前具体标的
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
    renderTopbarPill();
    renderBottomRail();
    if (ST.atlasOpen) {
      if (isAtlasInputFocused()) {
        ST.deferredAtlasRefresh = true;
      } else {
        withPreservedAtlasScroll(() => renderAtlasTabContent(false));
      }
    }
  }

  function scheduleRefresh() {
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

    const host = ensureAtlasHost();
    host.addEventListener('click', handleAtlasClick);
    host.addEventListener('dblclick', handleAtlasDblClick);
    host.addEventListener('focusout', () => {
      if (ST.atlasOpen && ST.deferredAtlasRefresh) {
        setTimeout(() => {
          if (ST.atlasOpen && ST.deferredAtlasRefresh && !isAtlasInputFocused()) {
            ST.deferredAtlasRefresh = false;
            withPreservedAtlasScroll(() => renderAtlasTabContent(false));
          }
        }, 0);
      }
    });

    document.addEventListener('keydown', e => {
      if (ST.atlasOpen) {
        handleAtlasKeyDown(e);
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
        if (ST.atlasOpen && ST.atlasView === 'detail' && !isAtlasInputFocused()) {
          withPreservedAtlasScroll(() => renderAtlasTabContent(false));
        }
      }, 150);
    });

    const ps = getPracticeStore();
    if (ps) {
      ps.ready?.then?.(() => scheduleRefresh());
      ps.onChange?.(ev => {
        if (ev?.silent && ev?.session?.cond === '进行中') return;
        scheduleRefresh();
      });
    }

    window.addEventListener('chanlun:tags-changed', () => {
      if (ST.atlasOpen && ST.atlasView === 'detail') scheduleRefresh();
    });
    window.addEventListener('storage', e => {
      if (e.key === 'chan_journal_v1' && ST.atlasOpen && ST.atlasView === 'detail') scheduleRefresh();
    });

    ensureManifest();
    scheduleRefresh();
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
  };

  root.CoverageUI = CoverageUI;
  root.isCoverageAtlasOpen = () => ST.atlasOpen;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else setTimeout(init, 0);
  }
})(typeof window !== 'undefined' ? window : globalThis);
