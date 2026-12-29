// js/35-home-hub-ui.js — 复盘主页（Home Hub）UI、视图路由与轻量化工作台入口
// 严格遵守契约 D (HomeHubCore) 与契约 E (window.HomeHub)
(function (root) {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const Core = () => root.HomeHubCore;
  const MS = () => root.MarketShared;
  const esc = s => (MS()?.esc ? MS().esc(s) : String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));

  const JOURNAL_KEY = 'chan_journal_v1';
  const CRYPTO_DRAFT_KEY = 'chan.crypto_drill.draft.v1';
  const GOALS_KEY = 'mr_practice_goals_v1';
  const SYNC_CFG_KEY = 'chanlun.gist.sync.v1';
  const TOKEN_CREATE_URL = 'https://github.com/settings/tokens/new?scopes=gist&description=chanlun-practice-sync';

  const DEFAULT_GOALS = { focusSym: 'BTC', tf: '15m', forward: 200, sessions: 35, days: 5, minScore: 70 };

  const now0 = new Date();
  const ST = {
    booted: false,
    calYear: now0.getFullYear(),
    calMonth: now0.getMonth() + 1, // 1..12
    calSymFilter: 'ALL',           // 'ALL' | 'BTC'
    openPop: null,                 // null | 'sync' | 'workshop' | 'goals' | 'mobileMenu'
    syncDisconnectArmed: false,
    syncBusy: false,
    syncError: '',
    overview: null,
    refreshTimer: null,
    hostEl: null,
    listenersWired: false,
  };

  function isHome() {
    return document.body.classList.contains('is-home');
  }

  function hasBlockingOverlay() {
    if (root.isCryptoDrillOpen?.()) return true;
    if (root.isTraderReplayOpen?.()) return true;
    if (root.isTagStudioOpen?.()) return true;
    if (root.isPostTradeTagOpen?.()) return true;
    if (root.isCoverageAtlasOpen?.()) return true;
    if (root.isReviewCalendarOpen?.()) return true;
    if (root.isEquityCurveModalOpen?.()) return true;
    if (root.isKbdModalOpen?.()) return true;
    if (root.isSymPaletteOpen?.()) return true;
    if (root.isTrainerConfigOpen?.()) return true;
    if (root.MirrorDrawer?.isOpen?.()) return true;
    const ids = ['reviewCalendarRoot', 'qbankStudioRoot', 'logicStudioRoot', 'qbankModalBackdrop'];
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el && !el.hidden && el.children.length > 0) return true;
    }
    return false;
  }

  function readJournal() {
    if (typeof jLoad === 'function') {
      try { return jLoad() || []; } catch {}
    }
    try {
      const arr = JSON.parse(localStorage.getItem(JOURNAL_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function readCryptoDraft() {
    try {
      const raw = JSON.parse(localStorage.getItem(CRYPTO_DRAFT_KEY) || 'null');
      return raw && typeof raw === 'object' ? raw : null;
    } catch {
      return null;
    }
  }

  function readGoals() {
    if (root.PracticeGoals?.getGoals) {
      try { return root.PracticeGoals.getGoals(); } catch {}
    }
    if (root.PracticeGoalsCore?.loadGoals) {
      try { return root.PracticeGoalsCore.loadGoals(); } catch {}
    }
    try {
      const raw = JSON.parse(localStorage.getItem(GOALS_KEY) || 'null');
      if (raw && typeof raw === 'object') return { ...DEFAULT_GOALS, ...raw };
    } catch {}
    return { ...DEFAULT_GOALS };
  }

  function saveGoalsLocal(patch) {
    const next = { ...readGoals(), ...patch };
    let saved = next;
    if (root.PracticeGoalsCore?.saveGoals) {
      try { saved = root.PracticeGoalsCore.saveGoals(next); } catch {}
    } else {
      try { localStorage.setItem(GOALS_KEY, JSON.stringify(next)); } catch {}
    }
    try { root.PracticeSync?.markPrefsDirty?.('goals'); } catch {}
    try { root.PracticeGoals?.refresh?.(); } catch {}
    return saved;
  }

  function readSessions() {
    if (typeof PracticeStore !== 'undefined' && typeof PracticeStore.list === 'function') {
      try { return PracticeStore.list(true) || []; } catch {}
    }
    return [];
  }

  function formatRelSyncTime(ts) {
    if (!ts) return '尚未同步';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    const d = new Date(ts);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function fmtSignedU(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const abs = Math.abs(n);
    const txt = abs >= 1000 ? `${(abs / 1000).toFixed(1)}k` : abs.toFixed(0);
    return `${n >= 0 ? '+' : '-'}${txt}U`;
  }

  function fmtCovPct(cov) {
    if (!cov || !Number.isFinite(cov.pct)) return '0%';
    return cov.pct >= 10 ? `${Math.round(cov.pct)}%` : `${cov.pct.toFixed(1)}%`;
  }

  function getSyncStatusSafe() {
    if (root.PracticeSync?.getStatus) {
      try { return root.PracticeSync.getStatus(); } catch {}
    }
    return { connected: false, status: 'idle', statusMsg: '', lastSyncAt: 0, dirty: false, gistId: '' };
  }

  async function copyPairingCodeFromHome() {
    if (typeof root.PracticeSync?.copyPairingCode === 'function') {
      return root.PracticeSync.copyPairingCode();
    }
    const syncCore = root.PracticeSyncCore;
    if (!syncCore?.encodePairingCode) {
      root.showToast?.('同步模块尚未就绪', 'warn', 2000);
      return;
    }
    try {
      const cfg = JSON.parse(localStorage.getItem(SYNC_CFG_KEY) || 'null');
      if (!cfg?.token || !cfg?.gistId) {
        root.showToast?.('尚未连接云同步', 'warn', 2000);
        return;
      }
      const code = syncCore.encodePairingCode(cfg.token, cfg.gistId);
      try {
        await navigator.clipboard.writeText(code);
        root.showToast?.('✓ 已复制配对码（含 Token，请仅发给自己）', 'ok', 3000);
      } catch {
        root.uiDialog?.copyBox({
          title: '复制多端同步配对码',
          body: '含 GitHub Token，请仅发给自己并在另一台设备粘贴，切勿公开分享。',
          value: code,
          masked: true,
          confirmLabel: '复制配对码',
          cancelLabel: '关闭',
        });
      }
    } catch {
      root.showToast?.('复制配对码失败', 'warn', 2200);
    }
  }

  function computeFallbackOverview() {
    const y = ST.calYear, m = ST.calMonth;
    const today = new Date();
    const todayYmd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    return {
      history: { total: 0, daily: 0, hourly: 0, minute: 0, byTf: { '1W': 0, '1D': 0, '4H': 0, '1H': 0, '15m': 0 }, orders: 0, wins: 0, winRate: null },
      week: {
        total: 0, daily: 0, hourly: 0, minute: 0, byTf: { '1W': 0, '1D': 0, '4H': 0, '1H': 0, '15m': 0 },
        activeDays: 0, streak: 0, todayCount: 0, todayDone: false, weekStartYmd: todayYmd, weekEndYmd: todayYmd, todayYmd,
        goal: { focusSym: 'BTC', sessionsTarget: 35, daysTarget: 5, validSessions: 0, pctSessions: 0, pctDays: 0, allMet: false, tf: '15m', forward: 200 },
      },
      btc: {
        total: 0, daily: 0, hourly: 0, minute: 0, byTf: { '1W': 0, '1D': 0, '4H': 0, '1H': 0, '15m': 0 },
        weekTotal: 0, weekDaily: 0, weekHourly: 0, weekMinute: 0, weekByTf: { '1W': 0, '1D': 0, '4H': 0, '1H': 0, '15m': 0 },
        coverage: {
          '1D': { pct: 0, coveredBars: 0, totalBars: 0, maxDepth: 0 },
          '4H': { pct: 0, coveredBars: 0, totalBars: 0, maxDepth: 0 },
          '1H': { pct: 0, coveredBars: 0, totalBars: 0, maxDepth: 0 },
          '15m': { pct: 0, coveredBars: 0, totalBars: 0, maxDepth: 0 },
        },
      },
      miniCalendar: {
        year: y, month: m, symFilter: ST.calSymFilter, todayYmd,
        monthReviews: 0, monthActiveDays: 0, monthOrders: 0, monthWins: 0, monthWinRate: null, monthPnl: 0,
        cells: [],
      },
      resumable: { cryptoDraft: null, trainerInterrupted: null },
    };
  }

  function computeOverviewNow() {
    const core = Core();
    if (!core || typeof core.computeHomeOverview !== 'function') {
      return computeFallbackOverview();
    }
    const sessions = readSessions();
    const journal = readJournal();
    const goals = readGoals();
    const manualCoverageStore = root.ReplayCoverage?.getStore?.() || null;
    const cryptoDraft = readCryptoDraft();
    return core.computeHomeOverview(sessions, journal, {
      nowMs: Date.now(),
      monthYear: ST.calYear,
      monthNum: ST.calMonth,
      calSymFilter: ST.calSymFilter,
      goals,
      coverageCore: root.CoverageCore || null,
      manualCoverageStore,
      cryptoDraft,
    });
  }

  // ==================== 惰性加载入口路由 ====================
  async function ensureFeature(name) {
    const loader = root.LazyFeatures || root.LazyFeat;
    if (loader && typeof loader.ensure === 'function') {
      await loader.ensure(name);
    }
  }

  async function launchCryptoDrill(opts = {}) {
    closePopover();
    await ensureFeature('cryptoDrill');
    if (typeof root.openCryptoDrill === 'function') {
      root.openCryptoDrill(opts);
    } else {
      root.showToast?.('加密复盘模块加载中，请稍试', 'info', 2000);
    }
  }

  async function launchAuditSession(sessionId, mode) {
    if (sessionId == null) return;
    closePopover();
    const ps = typeof PracticeStore !== 'undefined' ? PracticeStore : root.PracticeStore;
    if (!ps) return;
    const full = typeof ps.getFull === 'function'
      ? ((await ps.getFull(sessionId)) || ps.list(true).find(s => String(s?.id) === String(sessionId)))
      : ps.list(true).find(s => String(s?.id) === String(sessionId));
    if (!full) {
      root.showToast?.('未找到该复盘局记录', 'warn', 2000);
      return;
    }
    if (full.mode === 'crypto_intraday' || mode === 'crypto') {
      await ensureFeature('cryptoDrill');
      if (typeof root.CryptoDrillUI?.openReviewSession === 'function') {
        root.CryptoDrillUI.openReviewSession(full, { openAudit: true });
      }
      return;
    }
    if (typeof root.openMainReviewSession === 'function') {
      await root.openMainReviewSession(full, { openAudit: true });
    }
  }

  async function launchTodayDrill() {
    closePopover();
    await ensureFeature('goals');
    if (typeof root.PracticeGoals?.startTodayDrill === 'function') {
      await root.PracticeGoals.startTodayDrill();
    } else {
      await launchCryptoDrill();
    }
  }

  async function launchCalendar(opts = {}) {
    closePopover();
    await ensureFeature('calendar');
    if (typeof root.openReviewCalendar === 'function') {
      root.openReviewCalendar({
        year: opts.year ?? ST.calYear,
        month: opts.month ?? ST.calMonth,
        ymd: opts.ymd || null,
        symFilter: opts.symFilter ?? ST.calSymFilter,
        dayOnly: !!opts.dayOnly,
        focusSummary: !!opts.focusSummary,
      });
    }
  }

  async function launchCoverage(opts = {}) {
    closePopover();
    if (typeof root.CoverageUI?.openAtlas === 'function') {
      root.CoverageUI.openAtlas(opts);
      return;
    }
    await ensureFeature('coverage');
    root.CoverageUI?.openAtlas?.(opts);
  }

  function readQBankSummaryFast() {
    if (root.QBankUI?.getSummaryCounts) {
      try { return root.QBankUI.getSummaryCounts(); } catch {}
    }
    try {
      const qs = JSON.parse(localStorage.getItem('chan.qbank.questions.v1') || '[]');
      const prog = JSON.parse(localStorage.getItem('chan.holding.progress.v1') || '{}') || {};
      const notes = prog.notes && typeof prog.notes === 'object' ? prog.notes : {};
      const qTb = prog.tombstones?.questions && typeof prog.tombstones.questions === 'object' ? prog.tombstones.questions : {};
      const caseTb = prog.tombstones?.cases && typeof prog.tombstones.cases === 'object' ? prog.tombstones.cases : {};
      const arr = Array.isArray(qs) ? qs.filter(q => q && q.id && !qTb[q.id] && (!q.caseId || !caseTb[q.caseId])) : [];
      const now = Date.now();
      let due = 0, mistake = 0, core = 0;
      for (const q of arr) {
        if (!q.suspended && (Number(q.due) || 0) <= now) due++;
        const tier = notes[q.caseId]?.valueTier;
        if (tier === 'mistake') mistake++;
        else if (tier === 'core') core++;
      }
      return { total: arr.length, due, mistake, core };
    } catch {
      return { total: 0, due: 0, mistake: 0, core: 0 };
    }
  }

  async function launchQBank(opts = {}) {
    closePopover();
    await ensureFeature('qbank');
    if (opts.startTraining) {
      const counts = root.QBankUI?.getSummaryCounts?.() || readQBankSummaryFast();
      if (counts.due > 0 && typeof root.QBankUI?.startTraining === 'function') {
        await enterWorkspace({ action: 'chart' });
        await root.QBankUI.startTraining();
        return;
      }
    }
    root.QBankUI?.openStudio?.({ tab: opts.tab || 'train', trainFilter: opts.trainFilter });
  }

  async function launchWorkshop(target) {
    closePopover();
    if (target === 'qbank') {
      await launchQBank({ tab: 'train' });
      return;
    }
    if (target === 'tags') {
      await ensureFeature('tags');
      root.openTagStudio?.({ tab: 'stats' });
      return;
    }
    if (target === 'logic') {
      await ensureFeature('logic');
      root.openLogicStudio?.();
      return;
    }
    if (target === 'trader') {
      await ensureFeature('traderReplay');
      root.openTraderReplay?.();
      return;
    }
    if (target === 'mirror') {
      await ensureFeature('qbank');
      if (typeof root._ensureDefaultChartLoaded === 'function') {
        try { await root._ensureDefaultChartLoaded(); } catch {}
      }
      const vis = typeof root.getVisibleRightBar === 'function' ? root.getVisibleRightBar(220) : null;
      if (root.MirrorDrawer?.open) {
        root.MirrorDrawer.open(vis || { mode: 'main' });
      } else {
        root.QBankUI?.openRag?.();
      }
      return;
    }
    if (target === 'coverage') {
      await launchCoverage({ tab: 'crypto' });
      return;
    }
    if (target === 'calendar') {
      await launchCalendar({});
      return;
    }
    if (target === 'goals') {
      ST.openPop = 'goals';
      render();
      return;
    }
    if (target === 'chart') {
      await enterWorkspace({ action: 'chart' });
    }
  }

  // ==================== 视图切换：主页 <-> 图表工作区 ====================
  async function enterWorkspace(opts = {}) {
    const action = opts.action || 'chart';
    const resumeTrainerId = opts.resumeTrainerId ?? null;
    closePopover();

    document.body.classList.remove('is-home');
    const host = ensureHost();
    if (host) host.hidden = true;

    // 触发一次立即的几何刷新，再等待默认 BTC 数据加载完成后做双帧 LWC v5 重排
    if (typeof root._ensureDefaultChartLoaded === 'function') {
      try { await root._ensureDefaultChartLoaded(); } catch (e) { console.warn('[HomeHub.enterWorkspace]', e); }
    }

    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    try {
      if (typeof chart !== 'undefined' && chart?.applyOptions) {
        chart.applyOptions({ width: undefined, height: undefined });
      }
      if (typeof alignPanes === 'function') alignPanes();
      if (typeof _refreshChartGeom === 'function') _refreshChartGeom();
      if (typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event('resize'));
      root.MobileUX?.sync?.();
      root.PosManager?.sync?.();
      root._runChartHealthCheck?.();
    } catch (e) {
      console.warn('[HomeHub.resizeChart]', e);
    }

    if (resumeTrainerId != null && typeof resumeInterruptedTrainer === 'function') {
      try { await resumeInterruptedTrainer(resumeTrainerId); } catch (e) { console.warn('[HomeHub.resumeTrainer]', e); }
      return;
    }

    if (action === 'trainer-quick') {
      if (typeof root.startDailyQuickDrill === 'function') {
        root.startDailyQuickDrill();
      } else {
        document.getElementById('trainerBtn')?.click();
      }
      return;
    }

    if (action === 'trainer') {
      const trBtn = document.getElementById('trainerBtn');
      if (trBtn) trBtn.click();
      return;
    }

    if (action === 'replay') {
      const alreadyReplay = (typeof isManualReplayActive === 'function' && isManualReplayActive())
        || (typeof replayT !== 'undefined' && replayT != null);
      if (!alreadyReplay) {
        if (typeof enterReplay === 'function') enterReplay();
        else document.getElementById('replayBtn')?.click();
      }
    }
  }

  function showHome(opts = {}) {
    if (!opts.force && typeof trLocked === 'function' && trLocked()) {
      root.uiDialog?.confirm({
        title: '先返回复盘首页？',
        body: '当前盲测练习仍在进行中，本局进度将保留，可随时返回图表继续。',
        confirmLabel: '返回首页',
        cancelLabel: '继续练习',
      }).then(ok => { if (ok) showHome({ ...opts, force: true }); });
      return false;
    }
    closePopover();
    document.body.classList.add('is-home');
    const host = ensureHost();
    if (host) host.hidden = false;
    root.MobileUX?.sync?.();
    root.PosManager?.sync?.();
    refresh();
    return true;
  }

  // ==================== 渲染模板 ====================
  function ensureHost() {
    if (ST.hostEl && document.body.contains(ST.hostEl)) return ST.hostEl;
    ST.hostEl = document.getElementById('homeHub');
    if (!ST.hostEl) {
      const app = document.getElementById('app') || document.body;
      ST.hostEl = document.createElement('section');
      ST.hostEl.id = 'homeHub';
      ST.hostEl.className = 'home-hub';
      ST.hostEl.setAttribute('aria-label', '复盘主页');
      ST.hostEl.hidden = !isHome();
      app.prepend(ST.hostEl);
    }
    if (!ST.hostEl.dataset.hhWired) {
      ST.hostEl.dataset.hhWired = '1';
      ST.hostEl.addEventListener('click', onHostClick);
      ST.hostEl.addEventListener('submit', onHostSubmit);
      ST.hostEl.addEventListener('keydown', e => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const btn = e.target.closest('[role="button"][data-hh]');
        if (!btn || e.target.closest('button, a, input, select')) return;
        e.preventDefault();
        btn.click();
      });
    }
    return ST.hostEl;
  }

  function closePopover() {
    if (!ST.openPop) return;
    ST.openPop = null;
    ST.syncDisconnectArmed = false;
    ST.syncError = '';
    if (isHome()) render();
  }

  function syncDotState(st) {
    if (!st.connected) return { cls: 'is-off', text: '未连接', tip: '云同步未配置 · 点击连接多端同步' };
    if (st.status === 'syncing') return { cls: 'is-syncing', text: '同步中', tip: st.statusMsg || '正在同步云端…' };
    if (st.status === 'error') return { cls: 'is-err', text: '同步异常', tip: st.statusMsg || '上次同步失败，点击查看详情' };
    if (st.dirty || st.status === 'dirty') return { cls: 'is-dirty', text: '待同步', tip: '有本地改动待上传，点击立即同步' };
    return { cls: 'is-ok', text: '已同步', tip: `云端已同步 · ${formatRelSyncTime(st.lastSyncAt)}` };
  }

  function renderSyncPopover(syncSt) {
    if (ST.openPop !== 'sync') return '';
    const dot = syncDotState(syncSt);
    const shortGist = syncSt.gistId ? `${syncSt.gistId.slice(0, 6)}…${syncSt.gistId.slice(-4)}` : '';
    const statusLine = syncSt.statusMsg
      ? `<div class="hh-pop-msg ${syncSt.status === 'error' ? 'is-err' : ''}">${esc(syncSt.statusMsg)}</div>`
      : '';
    return `<div class="hh-pop-backdrop" data-hh="close-pop"></div>
      <div class="hh-pop hh-pop-sync" role="dialog" aria-label="多端云同步">
        <div class="hh-pop-head">
          <div class="hh-pop-title"><i class="hh-sync-dot ${dot.cls}"></i><b>多端云同步</b><span class="hh-pill">${esc(dot.text)}</span></div>
          <button type="button" class="hh-icon-btn" data-hh="close-pop" aria-label="关闭">✕</button>
        </div>
        <div class="hh-pop-body">
          ${syncSt.connected ? `
            <div class="hh-sync-meta tnum">
              <span>Gist：<b>${esc(shortGist)}</b></span>
              <span>上次同步：<b>${esc(formatRelSyncTime(syncSt.lastSyncAt))}</b></span>
            </div>
            ${statusLine}
            <div class="hh-pop-actions">
              <button type="button" class="hh-btn is-primary" data-hh="sync-now"${syncSt.status === 'syncing' || ST.syncBusy ? ' disabled' : ''}>${syncSt.status === 'syncing' || ST.syncBusy ? '同步中…' : '↻ 立即同步'}</button>
              <button type="button" class="hh-btn" data-hh="sync-copy">📋 复制配对码</button>
              <button type="button" class="hh-btn is-danger${ST.syncDisconnectArmed ? ' is-armed' : ''}" data-hh="sync-disconnect">${ST.syncDisconnectArmed ? '确认断开？' : '断开'}</button>
            </div>
          ` : `
            <div class="hh-pop-desc">通过私有 GitHub Gist 同步你的 200 根复盘局、决策题库与实盘档案、交易员回放标注、自定义标签/场景、覆盖进度与周目标（仅存于你自己的账号）。</div>
            <form class="hh-sync-form" data-hh-form="sync-connect">
              <input type="password" name="cred" class="hh-inp" autocomplete="off" spellcheck="false" placeholder="粘贴 GitHub Token (ghp_…) 或配对码 (CLSYNC1:…)" required>
              <div class="hh-pop-actions">
                <button type="submit" class="hh-btn is-primary"${ST.syncBusy ? ' disabled' : ''}>${ST.syncBusy ? '连接中…' : '连接并同步'}</button>
                <a class="hh-btn" href="${TOKEN_CREATE_URL}" target="_blank" rel="noopener noreferrer">获取 Token ↗</a>
              </div>
            </form>
            ${ST.syncError ? `<div class="hh-pop-msg is-err">${esc(ST.syncError)}</div>` : statusLine}
          `}
        </div>
      </div>`;
  }

  function renderWorkshopPopover() {
    if (ST.openPop !== 'workshop') return '';
    const ico = name => (MS()?.ico ? MS().ico(name) : '');
    const items = [
      { id: 'tags', icon: ico('tag'), title: '标签工作台', desc: '开平仓、场景标签与胜率' },
      { id: 'logic', icon: ico('compass'), title: '交易逻辑台', desc: '开单规则与复盘记录' },
      { id: 'trader', icon: ico('film'), title: '交易员回放', desc: '三周期实盘拆解' },
      { id: 'mirror', icon: ico('search'), title: '历史镜像', desc: '相似历史 K 线对照' },
      { id: 'coverage', icon: ico('map'), title: '覆盖图谱', desc: '全品种练习覆盖热力' },
    ];
    return `<div class="hh-pop-backdrop" data-hh="close-pop"></div>
      <div class="hh-pop hh-pop-workshop" role="menu" aria-label="工坊工具">
        <div class="hh-pop-head">
          <div class="hh-pop-title"><b>工坊</b></div>
          <button type="button" class="hh-icon-btn" data-hh="close-pop" aria-label="关闭">✕</button>
        </div>
        <div class="hh-ws-list">
          ${items.map(it => `<button type="button" class="hh-ws-item" data-hh="ws" data-target="${it.id}" role="menuitem">
            <span class="hh-ws-ico">${it.icon}</span>
            <span class="hh-ws-txt"><b>${it.title}</b><small>${it.desc}</small></span>
          </button>`).join('')}
        </div>
      </div>`;
  }

  function renderGoalsPopover(ov) {
    if (ST.openPop !== 'goals') return '';
    const g = readGoals();
    return `<div class="hh-pop-backdrop" data-hh="close-pop"></div>
      <div class="hh-pop hh-pop-goals" role="dialog" aria-label="周目标设置">
        <div class="hh-pop-head">
          <div class="hh-pop-title"><b>本周目标</b></div>
          <button type="button" class="hh-icon-btn" data-hh="close-pop" aria-label="关闭">✕</button>
        </div>
        <form class="hh-goals-form" data-hh-form="goals-save">
          <label class="hh-field"><span>主攻品种</span>
            <select name="focusSym" class="hh-inp">
              ${['BTC', 'ETH', 'SOL', 'ALL'].map(s => `<option value="${s}"${g.focusSym === s ? ' selected' : ''}>${s === 'ALL' ? '全部品种' : s}</option>`).join('')}
            </select>
          </label>
          <div class="hh-field-row">
            <label class="hh-field"><span>今日一局周期</span>
              <select name="tf" class="hh-inp">
                ${['15m', '1H', '4H'].map(t => `<option value="${t}"${g.tf === t ? ' selected' : ''}>${t}</option>`).join('')}
              </select>
            </label>
            <label class="hh-field"><span>每局步数</span>
              <select name="forward" class="hh-inp">
                ${[100, 200, 300].map(f => `<option value="${f}"${Number(g.forward) === f ? ' selected' : ''}>${f} 根</option>`).join('')}
              </select>
            </label>
          </div>
          <div class="hh-field-row">
            <label class="hh-field"><span>每周局数</span>
              <input type="number" name="sessions" class="hh-inp tnum" min="1" max="200" value="${Number(g.sessions) || 35}">
            </label>
            <label class="hh-field"><span>活跃天数</span>
              <input type="number" name="days" class="hh-inp tnum" min="1" max="7" value="${Number(g.days) || 5}">
            </label>
          </div>
          <label class="hh-field"><span>过程分达标线（0–100）</span>
            <input type="number" name="minScore" class="hh-inp tnum" min="0" max="100" value="${Number.isFinite(Number(g.minScore)) ? Number(g.minScore) : 70}">
          </label>
          <div class="hh-pop-actions">
            <button type="button" class="hh-btn" data-hh="close-pop">取消</button>
            <button type="submit" class="hh-btn is-primary">保存</button>
          </div>
        </form>
      </div>`;
  }

  function renderMobileMenuSheet(ov) {
    if (ST.openPop !== 'mobileMenu') return '';
    const goal = ov.week.goal;
    const qb = readQBankSummaryFast();
    const ico = name => (MS()?.ico ? MS().ico(name) : '');
    const items = [
      { id: 'chart', icon: ico('chart'), title: '完整图表' },
      { id: 'qbank', icon: ico('book'), title: qb.due > 0 ? `决策题库 (${qb.due})` : '决策题库' },
      { id: 'calendar', icon: ico('calendar'), title: '复盘日历' },
      { id: 'coverage', icon: ico('map'), title: '覆盖图谱' },
      { id: 'tags', icon: ico('tag'), title: '标签统计' },
      { id: 'logic', icon: ico('compass'), title: '逻辑台' },
      { id: 'trader', icon: ico('film'), title: '交易员回放' },
      { id: 'mirror', icon: ico('search'), title: '历史镜像' },
      { id: 'goals', icon: ico('target'), title: `周目标 (${goal.validSessions}/${goal.sessionsTarget})` },
    ];
    return `<div class="hh-sheet-backdrop" data-hh="close-pop"></div>
      <div class="hh-sheet" role="dialog" aria-label="工坊与导航菜单">
        <div class="hh-sheet-handle" aria-hidden="true"><span></span></div>
        <div class="hh-sheet-head">
          <b>工具</b>
          <button type="button" class="hh-icon-btn" data-hh="close-pop" aria-label="关闭">✕</button>
        </div>
        <div class="hh-sheet-grid">
          ${items.map(it => `<button type="button" class="hh-sheet-tile" data-hh="ws" data-target="${it.id}">
            <span class="hh-st-ico">${it.icon}</span>
            <span class="hh-st-lbl">${esc(it.title)}</span>
          </button>`).join('')}
        </div>
      </div>`;
  }

  function renderResumableBanner(ov) {
    const cd = ov.resumable?.cryptoDraft;
    const ti = ov.resumable?.trainerInterrupted;
    if (!cd && !ti) return '';
    const ico = name => (MS()?.ico ? MS().ico(name) : '');
    const bars = [];
    if (cd) {
      bars.push(`<div class="hh-resume-bar">
        <div class="hh-rb-main">
          <span class="hh-rb-tag">未完成草稿</span>
          <b>${ico('bolt')} 加密复盘 · ${esc(cd.symLabel || 'BTC')} (${esc(cd.tf || '15m')})</b>
          <span class="hh-dim tnum">进度 ${cd.step || 0}/${cd.forward || 200} 步</span>
        </div>
        <button type="button" class="hh-btn is-primary" data-hh="resume-crypto">▶ 继续加密盲测</button>
      </div>`);
    }
    if (ti) {
      bars.push(`<div class="hh-resume-bar">
        <div class="hh-rb-main">
          <span class="hh-rb-tag">中断练习</span>
          <b>${ico('target')} 日线盲测 · ${esc(ti.tf || '1D')}</b>
          <span class="hh-dim tnum">进度 ${ti.steps || 0}/${ti.maxSteps || 200} 步（盲测保护）</span>
        </div>
        <button type="button" class="hh-btn is-primary" data-hh="resume-trainer" data-id="${esc(ti.id)}">▶ 继续日线盲测</button>
      </div>`);
    }
    return bars.length > 1 ? `<div class="hh-resume-stack">${bars.join('')}</div>` : bars[0];
  }

  function renderAuditLoopStrip(ov) {
    const rl = ov.reviewLoop;
    if (!rl) return '';
    const ap = rl.auditProfile || {};
    const hasPending = rl.unauditedSessions > 0 && rl.latestUnaudited;
    const hasStats = (ap.auditedPositions || 0) > 0;
    if (!hasPending && !hasStats) return '';
    const ico = name => (MS()?.ico ? MS().ico(name) : '');
    const latest = rl.latestUnaudited;
    const leftHtml = hasPending
      ? `<div class="hh-au-left">
          <span class="hh-au-badge tnum">${ico('eye')} 待重审 ${rl.unauditedSessions} 局 · ${rl.unauditedPositions} 笔</span>
          <span class="hh-au-meta tnum">最近：<b>${esc(latest.sym)} ${esc(latest.tf)}</b>（待审 ${latest.unauditedPos}/${latest.totalPos} 笔）</span>
        </div>`
      : `<div class="hh-au-left">
          <span class="hh-au-badge is-ok">${ico('eye')} 决策重审已清零</span>
          <span class="hh-au-meta tnum">累计体检 <b>${ap.auditedPositions}</b> 笔决策</span>
        </div>`;
    const statPills = [];
    if (ap.entryOkPct != null) statPills.push(`<span class="hh-au-stat" title="买点复核一致率">买点 <b>${ap.entryOkPct}%</b></span>`);
    if (ap.addOkPct != null) statPills.push(`<span class="hh-au-stat" title="加仓复核一致率">加仓 <b>${ap.addOkPct}%</b></span>`);
    if (ap.exitOkPct != null) statPills.push(`<span class="hh-au-stat" title="卖点/止损复核一致率">卖点 <b>${ap.exitOkPct}%</b></span>`);
    if (ap.missedTpCount > 0) statPills.push(`<span class="hh-au-stat is-warn" title="浮盈转亏或未及时兑现的「该卖没卖」笔数">贪了 <b>${ap.missedTpCount}</b></span>`);
    if (ap.poisonCount > 0) statPills.push(`<span class="hh-au-stat is-poison" title="入场不成立但侥幸盈利的毒药单">☠ 毒药单 <b>${ap.poisonCount}</b></span>`);
    if (ap.topReason?.reason) statPills.push(`<span class="hh-au-stat" title="最高频失误原因（${esc(ap.topReason.stage || '')} · ${ap.topReason.count} 次）">高频 ${esc(ap.topReason.reason)}<b>×${ap.topReason.count}</b></span>`);
    const rightHtml = `
      <div class="hh-au-right">
        ${statPills.length ? `<div class="hh-au-stats tnum">${statPills.join('')}</div>` : ''}
        ${hasPending
          ? `<button type="button" class="hh-au-cta" data-hh="audit-latest" data-id="${esc(String(latest.id))}" data-mode="${esc(latest.mode)}">${ico('eye')}<span>立即重审 →</span></button>`
          : `<button type="button" class="hh-link-btn" data-hh="open-cal-summary">查看画像 ↗</button>`}
      </div>`;
    return `<section class="hh-audit-strip" aria-label="盲视重审闭环">${leftHtml}${rightHtml}</section>`;
  }

  function renderBtcCoverageRow(label, subDetail, count, weekDelta, covs) {
    const barsHtml = covs.map(c => {
      const pct = Math.max(0, Math.min(100, Number(c.data?.pct) || 0));
      const tip = c.data?.totalBars
        ? `${c.tag} 已覆盖 ${c.data.coveredBars}/${c.data.totalBars} 根 (${fmtCovPct(c.data)})${c.data.maxDepth ? ` · 最高 ${c.data.maxDepth} 遍` : ''}`
        : `${c.tag} 暂无覆盖记录`;
      return `<div class="hh-cov-item" title="${esc(tip)}">
        ${covs.length > 1 ? `<span class="hh-cov-tf">${esc(c.tag)}</span>` : ''}
        <span class="hh-cov-track"><i style="width:${pct.toFixed(1)}%"></i></span>
        <span class="hh-cov-pct tnum">${fmtCovPct(c.data)}</span>
      </div>`;
    }).join('');

    return `<div class="hh-btc-row">
      <div class="hh-btc-meta">
        <span class="hh-btc-lvl">${esc(label)}</span>
        ${subDetail ? `<span class="hh-btc-sub tnum">${esc(subDetail)}</span>` : ''}
      </div>
      <div class="hh-btc-cnt tnum">
        <b>${count}</b>
        ${weekDelta > 0 ? `<span class="hh-delta">+${weekDelta}</span>` : '<span class="hh-delta is-zero">本周 0</span>'}
      </div>
      <div class="hh-btc-cov">${barsHtml}</div>
    </div>`;
  }

  function renderMiniCalendar(cal) {
    const monthLabel = `${cal.year}年${String(cal.month).padStart(2, '0')}月`;
    const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
    const cells = Array.isArray(cal.cells) ? cal.cells : [];

    const cellsHtml = cells.map(c => {
      const heat = Math.max(0, Math.min(4, Number(c.heatLevel) || 0));
      const cls = [
        'hh-cal-cell',
        c.inMonth ? '' : 'is-out',
        c.isToday ? 'is-today' : '',
        c.reviewCount > 0 ? `is-h${heat}` : '',
      ].filter(Boolean).join(' ');
      const dotCls = (c.pnlSign === 'up' || c.pnlSign > 0)
        ? 'is-up'
        : ((c.pnlSign === 'down' || c.pnlSign < 0) ? 'is-down' : 'is-flat');
      const tip = c.reviewCount > 0
        ? `${c.ymd} · ${c.reviewCount} 次复盘${Number.isFinite(c.totalPnl) ? ` · ${fmtSignedU(c.totalPnl)}` : ''}`
        : `${c.ymd} · 无复盘记录`;
      return `<button type="button" class="${cls}" data-hh="cal-day" data-ymd="${esc(c.ymd)}" title="${esc(tip)}">
        <span class="hh-cal-d tnum">${c.day}</span>
        ${c.reviewCount > 0
          ? `<span class="hh-cal-stat"><b class="tnum">${c.reviewCount}</b><i class="hh-cal-dot ${dotCls}"></i></span>`
          : '<span class="hh-cal-stat"></span>'}
      </button>`;
    }).join('');

    const pnlCls = cal.monthPnl > 0 ? 'is-up' : (cal.monthPnl < 0 ? 'is-down' : '');
    const wrTxt = cal.monthWinRate != null ? ` · 胜率 ${cal.monthWinRate.toFixed(0)}%` : '';
    const sumHtml = cal.monthReviews > 0
      ? `<span>本月 <b>${cal.monthReviews}</b> 次 · 活跃 <b>${cal.monthActiveDays}</b> 天</span><span class="tnum"><b class="${pnlCls}">${fmtSignedU(cal.monthPnl)}</b>${wrTxt}</span>`
      : `<span class="hh-dim">本月暂无复盘记录，点上方入口开始第一局</span>`;

    const chevL = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5 5.5 8 10 12.5"/></svg>';
    const chevR = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>';
    return `<section class="hh-card hh-card-cal">
      <div class="hh-card-head">
        <div class="hh-cal-nav">
          <button type="button" class="hh-icon-btn" data-hh="cal-prev" aria-label="上一月">${chevL}</button>
          <b class="hh-cal-ym tnum">${esc(monthLabel)}</b>
          <button type="button" class="hh-icon-btn" data-hh="cal-next" aria-label="下一月">${chevR}</button>
        </div>
        <div class="hh-cal-right">
          <div class="hh-seg" role="group" aria-label="日历品种筛选">
            <button type="button" class="${ST.calSymFilter === 'ALL' ? 'active' : ''}" data-hh="cal-sym" data-val="ALL">全部</button>
            <button type="button" class="${ST.calSymFilter === 'BTC' ? 'active' : ''}" data-hh="cal-sym" data-val="BTC">BTC</button>
          </div>
          <button type="button" class="hh-link-btn" data-hh="open-cal">完整日历 ↗</button>
        </div>
      </div>
      <div class="hh-cal-wk">${weekdays.map(w => `<span>${w}</span>`).join('')}</div>
      <div class="hh-cal-grid">${cellsHtml}</div>
      <div class="hh-cal-foot tnum">${sumHtml}</div>
    </section>`;
  }

  function render() {
    const host = ensureHost();
    if (!host) return;
    if (!isHome()) {
      host.hidden = true;
      return;
    }
    host.hidden = false;

    const ov = ST.overview || computeOverviewNow();
    ST.overview = ov;
    const syncSt = getSyncStatusSafe();
    const dot = syncDotState(syncSt);
    const light = document.documentElement.dataset.theme === 'light';
    const goal = ov.week.goal;
    const h = ov.history;
    const w = ov.week;
    const b = ov.btc;

    const goalPct = Math.max(0, Math.min(100, Number(goal.pctSessions) || 0));
    const hDailySub = h.byTf?.['1W'] > 0 ? `含周线 ${h.byTf['1W']}` : '1D · 1W';
    const btcH4 = b.byTf?.['4H'] || 0;
    const btcH1 = b.byTf?.['1H'] || 0;
    const qb = readQBankSummaryFast();
    const auditStripHtml = renderAuditLoopStrip(ov);
    const themeIco = light
      ? (root.UI_ICONS?.themeDark || '<svg class="ui-ico" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.5 12.2A6.8 6.8 0 0 1 7.8 3.5a6.8 6.8 0 1 0 8.7 8.7Z"/></svg>')
      : (root.UI_ICONS?.themeLight || '<svg class="ui-ico" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="3.6"/><path d="M10 2.4v1.8M10 15.8v1.8M2.4 10h1.8M15.8 10h1.8M4.6 4.6l1.3 1.3M14.1 14.1l1.3 1.3M15.4 4.6l-1.3 1.3M5.9 14.1l-1.3 1.3"/></svg>');

    const ico = name => (MS()?.ico ? MS().ico(name) : '');
    host.innerHTML = `
      <header class="hh-topbar">
        <div class="hh-topbar-in">
          <div class="hh-brand">
            <span class="hh-logo">逻</span>
            <span class="hh-brand-name">复盘工坊</span>
          </div>
          <div class="hh-topbar-acts">
            <button type="button" class="hh-spot-btn hh-desk-only" data-hh="open-spotlight" title="Spotlight 全局命令与品种搜索 (${esc(root.uiMotion?.MOD_KBD || '⌘K')})">
              <span aria-hidden="true">⌕</span><span>搜索</span><kbd>${esc(root.uiMotion?.MOD_KBD || '⌘K')}</kbd>
            </button>
            <button type="button" class="hh-top-btn is-qbank hh-desk-only" data-hh="open-qbank" title="决策题库与实盘档案">
              ${ico('book')}<span>题库</span>${qb.due > 0 ? `<span class="hh-top-qb-badge tnum">${qb.due > 99 ? '99+' : qb.due}</span>` : ''}
            </button>
            <button type="button" class="hh-goal-pill hh-desk-only tnum${goal.allMet ? ' is-met' : ''}" data-hh="toggle-pop" data-pop="goals" title="本周目标：${goal.validSessions}/${goal.sessionsTarget} 局 · 活跃 ${goal.activeDays ?? w.activeDays}/${goal.daysTarget} 天">
              <b>${goal.validSessions}/${goal.sessionsTarget}</b>
              <span class="hh-gp-sep">·</span>
              <span>${goal.activeDays ?? w.activeDays}/${goal.daysTarget}天</span>
            </button>
            <button type="button" class="hh-sync-btn${ST.openPop === 'sync' ? ' active' : ''}" data-hh="toggle-pop" data-pop="sync" title="${esc(dot.tip)}" aria-label="多端云同步">
              <svg class="hh-cloud" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 15.5h8.1a3.4 3.4 0 0 0 .5-6.76A4.8 4.8 0 0 0 5.5 7.4a3.6 3.6 0 0 0 .7 8.1Z"/></svg>
              <i class="hh-sync-dot ${dot.cls}"></i>
              <span class="hh-desk-only">${esc(dot.text)}</span>
            </button>
            <button type="button" class="hh-top-btn hh-desk-only${ST.openPop === 'workshop' ? ' active' : ''}" data-hh="toggle-pop" data-pop="workshop">工坊 ▾</button>
            <button type="button" class="hh-icon-btn" data-hh="toggle-theme" title="${light ? '深色主题' : '浅色主题'}" aria-label="切换主题">${themeIco}</button>
            <button type="button" class="hh-top-btn is-chart hh-desk-only" data-hh="enter-chart">图表 ↗</button>
            <button type="button" class="hh-icon-btn hh-mob-only${ST.openPop === 'mobileMenu' ? ' active' : ''}" data-hh="toggle-pop" data-pop="mobileMenu" aria-label="更多菜单">⋯</button>
          </div>
        </div>
      </header>

      <main class="hh-main">
        ${renderResumableBanner(ov)}

        <section class="hh-actions" aria-label="快捷复盘入口">
          <div class="hh-act-card is-crypto" role="button" tabindex="0" data-hh="launch-crypto">
            <div class="hh-act-top">
              <div class="hh-act-head">
                <span class="hh-act-ico">${ico('bolt')}</span>
                <div>
                  <div class="hh-act-title">加密复盘 <kbd class="hh-desk-only">1</kbd></div>
                  <div class="hh-act-sub">15m · 1H · 4H 盲测</div>
                </div>
              </div>
              <span class="hh-btc-badge tnum">BTC 本周 ${b.weekTotal}</span>
            </div>
            <div class="hh-act-foot">
              <span class="hh-act-hint tnum">主攻 ${esc(goal.focusSym || 'BTC')} · 本周 ${goal.validSessions}/${goal.sessionsTarget} 局</span>
              <span class="hh-act-btns">
                <button type="button" class="hh-today-btn" data-hh="launch-today" title="按主攻品种自动抽取空白区一局 (J)">${ico('play')}<span>今日一局</span> <kbd class="hh-desk-only">J</kbd></button>
              </span>
            </div>
          </div>

          <div class="hh-act-card is-daily" role="button" tabindex="0" data-hh="launch-daily">
            <div class="hh-act-top">
              <div class="hh-act-head">
                <span class="hh-act-ico">${ico('target')}</span>
                <div>
                  <div class="hh-act-title">日线复盘 <kbd class="hh-desk-only">2</kbd></div>
                  <div class="hh-act-sub">1D · 1W 一键开局</div>
                </div>
              </div>
              <button type="button" class="hh-cfg-btn" data-hh="launch-daily-cfg" title="调整日线复盘配置" aria-label="调整日线复盘配置">${ico('gear')}</button>
            </div>
            <div class="hh-act-foot">
              <span class="hh-act-hint tnum">${w.daily > 0 ? `本周已完成 ${w.daily} 局` : `历史累计 ${h.daily} 局`}</span>
              <span class="hh-act-arrow">→</span>
            </div>
          </div>

          <button type="button" class="hh-act-card is-manual" data-hh="launch-manual">
            <div class="hh-act-top">
              <div class="hh-act-head">
                <span class="hh-act-ico">${ico('compass')}</span>
                <div>
                  <div class="hh-act-title">手动复盘 <kbd class="hh-desk-only">3</kbd></div>
                  <div class="hh-act-sub">任意日期 · 步进下单</div>
                </div>
              </div>
            </div>
            <div class="hh-act-foot">
              <span class="hh-act-hint">自由选日 · 多周期同步推演</span>
              <span class="hh-act-arrow">→</span>
            </div>
          </button>
        </section>

        <div class="hh-loop-grid${auditStripHtml ? '' : ' is-single'}">
          <section class="hh-qb-strip" aria-label="决策题库快捷概览">
            <div class="hh-qb-left">
              <button type="button" class="hh-qb-title" data-hh="open-qbank" title="打开决策题库">${ico('book')}<span>决策题库</span></button>
              <div class="hh-qb-pills tnum">
                <button type="button" class="hh-qb-pill${qb.due > 0 ? ' is-due' : ''}" data-hh="open-qbank" data-filter="due">待练 <b>${qb.due}</b></button>
                <button type="button" class="hh-qb-pill${qb.mistake > 0 ? ' is-mistake' : ''}" data-hh="open-qbank" data-filter="mistake">⚑ 错题 <b>${qb.mistake}</b></button>
                <button type="button" class="hh-qb-pill${qb.core > 0 ? ' is-core' : ''}" data-hh="open-qbank" data-filter="core">★ 精选 <b>${qb.core}</b></button>
              </div>
            </div>
            <div class="hh-qb-acts">
              <button type="button" class="hh-qb-drill-btn" data-hh="qb-drill" title="${qb.due > 0 ? '开始今日待练' : '打开决策题库'}">${ico('play')}<span>${qb.due > 0 ? `今日刷题 (${qb.due})` : '打开题库'}</span></button>
              <button type="button" class="hh-link-btn" data-hh="ws" data-target="trader" title="交易员三周期回放">交易员回放 ↗</button>
            </div>
          </section>
          ${auditStripHtml}
        </div>

        <section class="hh-overview" aria-label="复盘总览">
          <div class="hh-col-left">
            <section class="hh-card hh-card-matrix">
              <div class="hh-card-head">
                <div class="hh-card-title"><b>复盘总览</b></div>
                <span class="hh-week-span tnum">${esc(w.weekStartYmd.slice(5))} ~ ${esc(w.weekEndYmd.slice(5))}</span>
              </div>

              <div class="hh-matrix tnum" role="table" aria-label="历史与本周分级复盘次数">
                <div class="hh-m-row is-head" role="row">
                  <span class="hh-m-lbl" role="columnheader">周期</span>
                  <span role="columnheader">总计</span>
                  <span role="columnheader" title="${esc(hDailySub)}">日线<small>1D·1W</small></span>
                  <span role="columnheader">小时<small>4H·1H</small></span>
                  <span role="columnheader">分钟<small>15m</small></span>
                </div>
                <div class="hh-m-row is-history" role="row">
                  <span class="hh-m-lbl" role="rowheader">历史累计</span>
                  <b class="hh-m-total">${h.total}</b>
                  <span>${h.daily}</span>
                  <span>${h.hourly}</span>
                  <span>${h.minute}</span>
                </div>
                <div class="hh-m-row is-week" role="row">
                  <span class="hh-m-lbl" role="rowheader">本周</span>
                  <b class="hh-m-total is-accent">${w.total}</b>
                  <span>${w.daily}</span>
                  <span>${w.hourly}</span>
                  <span>${w.minute}</span>
                </div>
              </div>

              <div class="hh-goal-bar" role="button" tabindex="0" data-hh="toggle-pop" data-pop="goals" title="调整周目标">
                <div class="hh-gb-top tnum">
                  <span>${esc(goal.focusSym)} 周目标 <b>${goal.validSessions}/${goal.sessionsTarget}</b> · <b>${goal.activeDays ?? w.activeDays}/${goal.daysTarget}</b>天${goal.avgScore != null ? ` · 均分 <b class="${goal.scoreMet === false ? 'is-dn' : ''}">${goal.avgScore}${goal.avgGrade ? ` ${esc(goal.avgGrade)}` : ''}</b>` : ''}</span>
                  <span class="hh-gb-right">${w.streak > 0 ? `连刷 <b>${w.streak}</b> 天` : (w.todayDone ? '今日已完成' : '今日待开局')}</span>
                </div>
                <div class="hh-gb-track"><i style="width:${goalPct.toFixed(1)}%"></i></div>
              </div>
            </section>

            <section class="hh-card hh-card-btc">
              <div class="hh-card-head">
                <div class="hh-card-title">
                  <span class="hh-btc-mark">₿</span>
                  <b>BTC 覆盖强度</b>
                  <span class="hh-pill is-btc tnum">累计 ${b.total} · 本周 +${b.weekTotal}</span>
                </div>
                <button type="button" class="hh-link-btn" data-hh="open-btc-atlas">图谱 ↗</button>
              </div>
              <div class="hh-btc-rows">
                ${renderBtcCoverageRow(
                  '日线 1D',
                  b.byTf?.['1W'] > 0 ? `1W ${b.byTf['1W']}` : '',
                  b.daily,
                  b.weekDaily,
                  [{ tag: '1D', data: b.coverage?.['1D'] }],
                )}
                ${renderBtcCoverageRow(
                  '小时 4H·1H',
                  `4H ${btcH4} · 1H ${btcH1}`,
                  b.hourly,
                  b.weekHourly,
                  [{ tag: '4H', data: b.coverage?.['4H'] }, { tag: '1H', data: b.coverage?.['1H'] }],
                )}
                ${renderBtcCoverageRow(
                  '分钟 15m',
                  '',
                  b.minute,
                  b.weekMinute,
                  [{ tag: '15m', data: b.coverage?.['15m'] }],
                )}
              </div>
            </section>
          </div>

          <div class="hh-col-right">
            ${renderMiniCalendar(ov.miniCalendar)}
          </div>
        </section>
      </main>

      ${renderSyncPopover(syncSt)}
      ${renderWorkshopPopover()}
      ${renderGoalsPopover(ov)}
      ${renderMobileMenuSheet(ov)}
    `;
  }

  // ==================== 交互事件 ====================
  async function onHostClick(e) {
    // 独立按钮优先级高于外层卡片
    const todayBtn = e.target.closest('[data-hh="launch-today"]');
    if (todayBtn) {
      e.stopPropagation();
      await launchTodayDrill();
      return;
    }
    const dailyCfgBtn = e.target.closest('[data-hh="launch-daily-cfg"]');
    if (dailyCfgBtn) {
      e.stopPropagation();
      await enterWorkspace({ action: 'trainer' });
      return;
    }

    const el = e.target.closest('[data-hh]');
    if (!el) return;
    const act = el.dataset.hh;

    if (act === 'close-pop') { closePopover(); return; }
    if (act === 'toggle-pop') {
      const targetPop = el.dataset.pop;
      ST.openPop = ST.openPop === targetPop ? null : targetPop;
      ST.syncDisconnectArmed = false;
      ST.syncError = '';
      render();
      if (ST.openPop === 'sync') {
        ST.hostEl?.querySelector('.hh-sync-form input')?.focus();
      }
      return;
    }
    if (act === 'toggle-theme') {
      document.getElementById('themeBtn')?.click();
      return;
    }
    if (act === 'open-qbank') {
      await launchQBank({ tab: 'train', trainFilter: el.dataset.filter || undefined });
      return;
    }
    if (act === 'qb-drill') {
      await launchQBank({ startTraining: true });
      return;
    }
    if (act === 'open-spotlight') {
      closePopover();
      root.openSymPalette?.();
      return;
    }
    if (act === 'enter-chart') { await enterWorkspace({ action: 'chart' }); return; }
    if (act === 'launch-crypto') { await launchCryptoDrill(); return; }
    if (act === 'launch-daily') { await enterWorkspace({ action: 'trainer-quick' }); return; }
    if (act === 'launch-manual') { await enterWorkspace({ action: 'replay' }); return; }
    if (act === 'resume-crypto') { await launchCryptoDrill({ autoResume: true }); return; }
    if (act === 'audit-latest') {
      const sid = el.dataset.id;
      const mode = el.dataset.mode || '';
      if (sid) await launchAuditSession(Number.isFinite(Number(sid)) ? Number(sid) : sid, mode);
      return;
    }
    if (act === 'resume-trainer') {
      const sid = Number(el.dataset.id);
      await enterWorkspace({ action: 'chart', resumeTrainerId: Number.isFinite(sid) ? sid : null });
      return;
    }
    if (act === 'open-btc-atlas') {
      await launchCoverage({ tab: 'crypto', cryptoSym: 'BTC', sym: 'BTC' });
      return;
    }
    if (act === 'open-cal') {
      await launchCalendar({});
      return;
    }
    if (act === 'open-cal-summary') {
      await launchCalendar({ focusSummary: true });
      return;
    }
    if (act === 'cal-prev') {
      ST.calMonth -= 1;
      if (ST.calMonth < 1) { ST.calMonth = 12; ST.calYear -= 1; }
      refresh();
      return;
    }
    if (act === 'cal-next') {
      ST.calMonth += 1;
      if (ST.calMonth > 12) { ST.calMonth = 1; ST.calYear += 1; }
      refresh();
      return;
    }
    if (act === 'cal-sym') {
      const v = el.dataset.val === 'BTC' ? 'BTC' : 'ALL';
      if (ST.calSymFilter !== v) {
        ST.calSymFilter = v;
        refresh();
      }
      return;
    }
    if (act === 'cal-day') {
      const ymd = el.dataset.ymd;
      if (ymd) await launchCalendar({ ymd, year: ST.calYear, month: ST.calMonth, symFilter: ST.calSymFilter, dayOnly: true });
      return;
    }
    if (act === 'ws') {
      await launchWorkshop(el.dataset.target);
      return;
    }
    if (act === 'sync-now') {
      if (!root.PracticeSync?.syncNow) return;
      ST.syncBusy = true;
      ST.syncError = '';
      render();
      try {
        await root.PracticeSync.syncNow({ force: true, silent: false });
      } catch (err) {
        ST.syncError = err?.message || '同步失败';
      } finally {
        ST.syncBusy = false;
        refresh();
      }
      return;
    }
    if (act === 'sync-copy') {
      await copyPairingCodeFromHome();
      return;
    }
    if (act === 'sync-disconnect') {
      if (!ST.syncDisconnectArmed) {
        ST.syncDisconnectArmed = true;
        render();
        return;
      }
      ST.syncDisconnectArmed = false;
      root.PracticeSync?.disconnect?.();
      ST.openPop = null;
      refresh();
      return;
    }
  }

  async function onHostSubmit(e) {
    const form = e.target.closest('[data-hh-form]');
    if (!form) return;
    e.preventDefault();
    const kind = form.dataset.hhForm;

    if (kind === 'sync-connect') {
      const cred = String(form.elements.cred?.value || '').trim();
      if (!cred) return;
      if (!root.PracticeSync?.connect) {
        ST.syncError = '同步模块尚未加载';
        render();
        return;
      }
      ST.syncBusy = true;
      ST.syncError = '';
      render();
      try {
        const res = await root.PracticeSync.connect(cred);
        if (res && res.ok === false) {
          ST.syncError = res.error || '连接失败';
        } else {
          ST.openPop = null;
        }
      } catch (err) {
        ST.syncError = err?.message || '连接失败';
      } finally {
        ST.syncBusy = false;
        refresh();
      }
      return;
    }

    if (kind === 'goals-save') {
      const minScoreRaw = Number(form.elements.minScore?.value);
      const patch = {
        focusSym: String(form.elements.focusSym?.value || 'BTC'),
        tf: String(form.elements.tf?.value || '15m'),
        forward: Number(form.elements.forward?.value) || 200,
        sessions: Math.max(1, Math.min(200, Number(form.elements.sessions?.value) || 35)),
        days: Math.max(1, Math.min(7, Number(form.elements.days?.value) || 5)),
        minScore: Number.isFinite(minScoreRaw) ? Math.max(0, Math.min(100, Math.round(minScoreRaw))) : 70,
      };
      saveGoalsLocal(patch);
      root.PracticeGoals?.refresh?.();
      ST.openPop = null;
      refresh();
      root.showToast?.('✓ 已更新本周复盘目标', 'ok', 1800);
    }
  }

  function wireGlobalListeners() {
    if (ST.listenersWired) return;
    ST.listenersWired = true;

    // 顶栏「← 首页」返回按钮
    const backBtn = document.getElementById('backHomeBtn');
    if (backBtn && !backBtn.dataset.hhWired) {
      backBtn.dataset.hhWired = '1';
      backBtn.addEventListener('click', () => showHome());
    }

    // PracticeStore 准备完成与数据变更实时刷新
    if (typeof PracticeStore !== 'undefined') {
      if (PracticeStore.ready && typeof PracticeStore.ready.then === 'function') {
        PracticeStore.ready.then(() => { if (isHome()) refresh(); }).catch(() => {});
      }
      if (typeof PracticeStore.onChange === 'function') {
        PracticeStore.onChange(() => scheduleRefresh());
      }
    }

    // 覆盖进度变更实时刷新
    if (root.ReplayCoverage?.onChange) {
      root.ReplayCoverage.onChange(() => scheduleRefresh());
    }

    // 云同步状态 / 主题 / 标签 / 题库变更实时刷新
    window.addEventListener('chanlun:sync-status', () => { if (isHome()) scheduleRefresh(); });
    window.addEventListener('chanlun:theme-changed', () => { if (isHome()) render(); });
    window.addEventListener('chanlun:tags-changed', () => { if (isHome()) scheduleRefresh(); });
    window.addEventListener('chanlun:qbank-changed', () => { if (isHome()) scheduleRefresh(); });
    window.addEventListener('focus', () => { if (isHome()) scheduleRefresh(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && isHome()) scheduleRefresh(); });

    // 主页键盘快捷键（仅主页态且无浮层/输入框聚焦）
    window.addEventListener('keydown', e => {
      if (!isHome()) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        if (e.key === 'Escape' && ST.openPop) { e.preventDefault(); closePopover(); }
        return;
      }
      if (e.key === 'Escape' && ST.openPop) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closePopover();
        return;
      }
      if (ST.openPop || hasBlockingOverlay()) return;
      if (e.key === '1') { e.preventDefault(); launchCryptoDrill(); }
      else if (e.key === '2') { e.preventDefault(); enterWorkspace({ action: 'trainer-quick' }); }
      else if (e.key === '3') { e.preventDefault(); enterWorkspace({ action: 'replay' }); }
      else if (e.key === 'j' || e.key === 'J') { e.preventDefault(); launchTodayDrill(); }
      else if (e.key === 'c' || e.key === 'C') { e.preventDefault(); launchCalendar({}); }
    });
  }

  // ==================== 契约 E 公共方法 ====================
  function refresh() {
    ST.overview = computeOverviewNow();
    if (isHome()) render();
  }

  function scheduleRefresh() {
    clearTimeout(ST.refreshTimer);
    ST.refreshTimer = setTimeout(() => {
      if (isHome()) refresh();
    }, 100);
  }

  function setup(opts = {}) {
    ensureHost();
    wireGlobalListeners();
    if (opts.startInHome) {
      document.body.classList.add('is-home');
      if (ST.hostEl) ST.hostEl.hidden = false;
      refresh();
      root.MobileUX?.sync?.();
    } else if (isHome()) {
      refresh();
      root.MobileUX?.sync?.();
    } else if (ST.hostEl) {
      ST.hostEl.hidden = true;
    }
    ST.booted = true;
  }

  root.HomeHub = {
    setup,
    showHome,
    enterWorkspace,
    isHome,
    refresh,
    scheduleRefresh,
  };
})(typeof window !== 'undefined' ? window : globalThis);
