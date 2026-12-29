// js/33-review-calendar-ui.js — 月度「复盘日历」交互弹窗模块（按需懒加载 feat-calendar.bundle.js，首屏 0 KB）
// 依赖 js/33-review-calendar-core.js (ReviewCalendarCore)、PracticeStore、chan_journal_v1
(function (root) {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const Core = () => root.ReviewCalendarCore;
  const MS = root.MarketShared;
  const esc = s => (MS?.esc ? MS.esc(s) : String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const getPracticeStore = () => (typeof PracticeStore !== 'undefined' ? PracticeStore : root.PracticeStore);
  const JKEY = 'chan_journal_v1';
  const PREF_KEY = 'chanlun.review_calendar.prefs.v1';
  const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const MODE_LABELS = { all: '全部', trainer: '盲测', crypto: '加密', manual: '手动' };
  const BASIS_LABELS = { session: '局均', trade: '笔均', total: '日总' };

  function loadPrefs() {
    try { return JSON.parse(localStorage.getItem(PREF_KEY) || '{}') || {}; } catch { return {}; }
  }
  function savePrefs() {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({
        pnlBasis: ST.pnlBasis,
        modeFilter: ST.modeFilter,
      }));
    } catch {}
  }

  const now0 = new Date();
  const P0 = loadPrefs();
  const ST = {
    open: false,
    overCd: false,
    rootEl: null,
    year: now0.getFullYear(),
    month: now0.getMonth() + 1,
    symFilter: 'ALL',
    modeFilter: ['all', 'trainer', 'crypto', 'manual'].includes(P0.modeFilter) ? P0.modeFilter : 'all',
    pnlBasis: ['session', 'trade', 'total'].includes(P0.pnlBasis) ? P0.pnlBasis : 'session',
    selectedYmd: null,
    viewMode: 'month',     // 'month' (完整月历) | 'day' (单日明细聚焦视图)
    expandAll: false,
    dataset: null,
    monthView: null,
    unsubStore: null,
  };

  function readJournal() {
    try {
      const raw = JSON.parse(localStorage.getItem(JKEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch { return []; }
  }

  function readSessions() {
    const ps = getPracticeStore();
    if (!ps || typeof ps.list !== 'function') return [];
    try { return ps.list(false) || []; } catch { return []; }
  }

  function readCatalogSymbols() {
    const out = new Map();
    try {
      const sel = document.getElementById('symSelect');
      if (sel) {
        for (const opt of sel.options) {
          const val = String(opt.value || '').trim().toUpperCase();
          if (!val) continue;
          const label = String(opt.textContent || val).trim();
          const group = opt.parentElement?.tagName === 'OPTGROUP' ? (opt.parentElement.label || '') : '';
          out.set(val, { sym: val, label, group });
        }
      }
    } catch {}
    return out;
  }

  function fmtCompactU(v, signed = true) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    const sign = signed ? (n > 0 ? '+' : (n < 0 ? '-' : '')) : (n < 0 ? '-' : '');
    const abs = Math.abs(n);
    if (abs >= 100000) return `${sign}${(abs / 1000).toFixed(0)}k`;
    if (abs >= 10000) return `${sign}${(abs / 1000).toFixed(1)}k`;
    if (abs >= 1000) return `${sign}${Math.round(abs).toLocaleString('en-US')}U`;
    if (abs >= 10) return `${sign}${Math.round(abs)}U`;
    if (abs === 0) return '0U';
    return `${sign}${abs.toFixed(1)}U`;
  }

  function fmtMobU(v, signed = true) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    const sign = signed ? (n > 0 ? '+' : (n < 0 ? '-' : '')) : (n < 0 ? '-' : '');
    const abs = Math.abs(n);
    if (abs >= 10000) return `${sign}${(abs / 1000).toFixed(0)}k`;
    if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    if (abs >= 10) return `${sign}${Math.round(abs)}U`;
    if (abs === 0) return '0U';
    return `${sign}${abs.toFixed(1)}U`;
  }

  function fmtExactU(v, signed = true) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    const sign = signed ? (n > 0 ? '+' : (n < 0 ? '-' : '')) : (n < 0 ? '-' : '');
    const abs = Math.abs(n);
    return `${sign}${abs.toLocaleString('en-US', { maximumFractionDigits: abs >= 100 ? 0 : 1 })}U`;
  }

  function fmtDur(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (!s) return '—';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}h${m}m`;
    if (m > 0) return `${m}m${r ? `${r}s` : ''}`;
    return `${r}s`;
  }

  function fmtPx(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const d = Math.abs(n) >= 1000 ? 1 : Math.abs(n) >= 1 ? 2 : Math.abs(n) >= 0.01 ? 4 : 6;
    return n.toLocaleString('en-US', { maximumFractionDigits: d });
  }

  function weekdayLabel(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    if (!m) return '';
    const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    const idx = (dt.getUTCDay() + 6) % 7;
    return WEEKDAYS[idx] || '';
  }

  function pnlCls(v) {
    if (v == null || !Number.isFinite(Number(v)) || Number(v) === 0) return 'is-flat';
    return Number(v) > 0 ? 'is-up' : 'is-dn';
  }

  function wrCls(wr) {
    if (wr == null || !Number.isFinite(Number(wr))) return 'is-muted';
    if (wr >= 55) return 'is-up';
    if (wr < 45) return 'is-dn';
    return 'is-mid';
  }

  function modeBadgeHtml(mode) {
    if (mode === 'crypto') return '<span class="rc-mb is-crypto">加密</span>';
    if (mode === 'manual') return '<span class="rc-mb is-manual">手动</span>';
    return '<span class="rc-mb is-trainer">盲测</span>';
  }

  // ==================== Scoped CSS（完整适配深/浅双主题与桌面/移动端） ====================
  const injectStyles = () => {
    const css = `
      #reviewCalendarRoot { position: fixed; inset: 0; z-index: 225; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--scrim, rgba(9, 12, 16, 0.58)); backdrop-filter: blur(5px); -webkit-backdrop-filter: blur(5px); overscroll-behavior: contain; opacity: 0; transition: opacity var(--dur-fast, 170ms) var(--ease-out, ease-out); }
      #reviewCalendarRoot.is-open { opacity: 1; }
      #reviewCalendarRoot.is-closing { opacity: 0; transition: opacity var(--dur-micro, 130ms) var(--ease-exit, ease-in); pointer-events: none; }
      #reviewCalendarRoot.is-over-cd { z-index: 985; }
      #reviewCalendarRoot[hidden] { display: none !important; }
      .rc-modal { width: min(1260px, 100%); height: min(90vh, 860px); display: flex; flex-direction: column; overflow: hidden; background: var(--surface); color: var(--ink); border: 1px solid var(--border-strong); border-radius: 14px; box-shadow: var(--shadow); font-size: 12.5px; opacity: 0; transform: translate3d(0, 10px, 0) scale(0.98); transition: opacity var(--dur-fast, 170ms) var(--ease-out, ease-out), transform var(--dur-normal, 220ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
      #reviewCalendarRoot.is-open .rc-modal { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
      #reviewCalendarRoot.is-closing .rc-modal { opacity: 0; transform: translate3d(0, 6px, 0) scale(0.985); transition: opacity var(--dur-micro, 130ms) var(--ease-exit, ease-in), transform var(--dur-micro, 130ms) var(--ease-exit, ease-in); }
      .rc-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 16px; border-bottom: 1px solid var(--border); background: var(--surface-2); flex-shrink: 0; }
      .rc-title { display: inline-flex; align-items: center; gap: 7px; font-size: 15px; font-weight: 800; letter-spacing: .2px; white-space: nowrap; }
      .rc-month-nav { display: inline-flex; align-items: center; gap: 4px; background: var(--plane); border: 1px solid var(--border); border-radius: 8px; padding: 2px; }
      .rc-nav-btn { min-width: 28px; height: 28px; padding: 0 7px; border: 0; background: transparent; color: var(--ink-2); border-radius: 6px; cursor: pointer; font: inherit; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; }
      .rc-nav-btn:hover { background: var(--hover); color: var(--ink); }
      .rc-month-pick { position: relative; display: inline-flex; align-items: center; height: 28px; padding: 0 10px; border-radius: 6px; font-weight: 800; font-size: 13.5px; color: var(--ink); cursor: pointer; font-variant-numeric: tabular-nums; }
      .rc-month-pick:hover { background: var(--hover); }
      .rc-month-pick input[type="month"] { position: absolute; inset: 0; opacity: 0; cursor: pointer; width: 100%; height: 100%; }
      .rc-today-btn { height: 28px; padding: 0 9px; font-size: 11.5px; font-weight: 600; border-radius: 7px; border: 1px solid var(--border); background: var(--plane); color: var(--ink-2); cursor: pointer; }
      .rc-today-btn:hover { border-color: var(--accent-border); color: var(--accent); background: var(--accent-soft); }
      .rc-head-right { margin-left: auto; display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .rc-seg-wrap { display: inline-flex; align-items: center; gap: 5px; }
      .rc-seg-lbl { font-size: 11px; color: var(--muted); white-space: nowrap; }
      .rc-close { width: 30px; height: 30px; padding: 0; display: grid; place-items: center; border-radius: 7px; border: 1px solid var(--border); background: var(--plane); color: var(--ink-2); cursor: pointer; font-size: 14px; }
      .rc-close:hover { background: var(--hover); color: var(--ink); border-color: var(--border-strong); }

      /* 品种与模式筛选条 */
      .rc-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 16px; border-bottom: 1px solid var(--border); background: var(--surface); flex-shrink: 0; }
      .rc-sym-pills { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; flex: 1 1 320px; min-width: 0; }
      .rc-sym-pill { display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--border); background: var(--plane); color: var(--ink-2); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; white-space: nowrap; transition: border-color .12s, background .12s, color .12s; }
      .rc-sym-pill:hover { border-color: var(--border-strong); color: var(--ink); background: var(--hover); }
      .rc-sym-pill.is-on { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); font-weight: 700; }
      .rc-sym-pill em { font-style: normal; font-family: var(--font-mono); font-size: 10.5px; opacity: .78; }
      .rc-sym-sel { height: 28px; min-width: 152px; max-width: 220px; padding: 0 8px; border-radius: 7px; border: 1px solid var(--border); background: var(--plane); color: var(--ink); font: inherit; font-size: 12px; cursor: pointer; }
      .rc-sym-sel:focus { outline: none; border-color: var(--accent); }
      .rc-filter-right { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; flex-wrap: wrap; }

      /* 月度汇总 KPI 栏（4 格紧凑等宽，释放月历 6 周首屏呼吸空间） */
      .rc-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; padding: 9px 16px; border-bottom: 1px solid var(--border); background: var(--surface); flex-shrink: 0; }
      .rc-kpi { display: flex; flex-direction: column; gap: 3px; padding: 8px 11px; border-radius: 9px; border: 1px solid var(--border); background: var(--plane); min-width: 0; }
      .rc-kpi-k { font-size: 11px; color: var(--muted); display: flex; align-items: center; justify-content: space-between; gap: 6px; white-space: nowrap; }
      .rc-kpi-v { font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-size: 15.5px; font-weight: 800; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .rc-kpi-v.is-up, .rc-up { color: var(--up); }
      .rc-kpi-v.is-dn, .rc-dn { color: var(--down); }
      .rc-kpi-v.is-flat { color: var(--ink); }
      .rc-kpi-sub { font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; align-items: center; gap: 6px; }
      .rc-ratio-bar { display: flex; height: 4px; border-radius: 99px; overflow: hidden; background: var(--surface-2); margin-top: 2px; gap: 1px; }
      .rc-ratio-up { background: var(--up); }
      .rc-ratio-dn { background: var(--down); }
      .rc-ratio-fl { background: var(--border-strong); }
      .rc-ext-inline { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; }
      .rc-ext-btn { border: 1px solid var(--border); background: var(--surface-2); padding: 1px 5px; border-radius: 5px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px; font: inherit; font-size: 10.5px; color: var(--ink-2); }
      .rc-ext-btn:hover { background: var(--hover); border-color: var(--accent-border); color: var(--ink); }
      .rc-ext-btn b { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }

      /* 主体双栏：左月历 + 右日详情 */
      .rc-body { flex: 1 1 0; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 340px; overflow: hidden; }
      .rc-cal-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow-y: auto; padding: 10px 14px 14px 16px; gap: 6px; border-right: 1px solid var(--border); }
      .rc-weekdays, .rc-week-row { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)) 96px; gap: 6px; }
      .rc-weekdays { flex-shrink: 0; padding-bottom: 2px; }
      .rc-wd { text-align: center; font-size: 11.5px; font-weight: 700; color: var(--muted); padding: 2px 0; }
      .rc-wd.is-wk { color: var(--ink-2); opacity: .82; }
      .rc-grid { display: flex; flex-direction: column; gap: 6px; flex: 1 1 auto; }
      .rc-week-row { flex: 1 1 0; min-height: 80px; }

      /* 日历单元格 */
      .rc-cell { position: relative; display: flex; flex-direction: column; justify-content: space-between; gap: 3px; padding: 6px 7px; border-radius: 9px; border: 1px solid var(--border); background: var(--plane); color: var(--ink); cursor: pointer; text-align: left; font: inherit; min-width: 0; min-height: 80px; transition: border-color .12s, background-color .12s, box-shadow .12s, transform .08s; }
      .rc-cell:hover { border-color: var(--border-strong); background: var(--surface-2); }
      .rc-cell:active { transform: scale(0.985); }
      .rc-cell.is-out { opacity: .32; background: transparent; border-color: transparent; }
      .rc-cell.is-out:hover { opacity: .68; border-color: var(--border); }
      .rc-cell.is-today { border-color: var(--accent-border); }
      .rc-cell.is-selected { border-color: var(--accent) !important; box-shadow: 0 0 0 2px var(--accent-soft); }

      /* 柔和盈亏热力底色 */
      .rc-cell.is-up.h1 { background: color-mix(in srgb, var(--up) 5%, var(--plane)); border-color: color-mix(in srgb, var(--up) 18%, var(--border)); }
      .rc-cell.is-up.h2 { background: color-mix(in srgb, var(--up) 9%, var(--plane)); border-color: color-mix(in srgb, var(--up) 26%, var(--border)); }
      .rc-cell.is-up.h3 { background: color-mix(in srgb, var(--up) 14%, var(--plane)); border-color: color-mix(in srgb, var(--up) 36%, var(--border)); }
      .rc-cell.is-up.h4 { background: color-mix(in srgb, var(--up) 20%, var(--plane)); border-color: color-mix(in srgb, var(--up) 48%, var(--border)); }
      .rc-cell.is-down.h1 { background: color-mix(in srgb, var(--down) 5%, var(--plane)); border-color: color-mix(in srgb, var(--down) 18%, var(--border)); }
      .rc-cell.is-down.h2 { background: color-mix(in srgb, var(--down) 9%, var(--plane)); border-color: color-mix(in srgb, var(--down) 26%, var(--border)); }
      .rc-cell.is-down.h3 { background: color-mix(in srgb, var(--down) 14%, var(--plane)); border-color: color-mix(in srgb, var(--down) 36%, var(--border)); }
      .rc-cell.is-down.h4 { background: color-mix(in srgb, var(--down) 20%, var(--plane)); border-color: color-mix(in srgb, var(--down) 48%, var(--border)); }
      .rc-cell.is-flat { background: color-mix(in srgb, var(--accent) 6%, var(--plane)); border-color: color-mix(in srgb, var(--accent) 22%, var(--border)); }

      .rc-c-top { display: flex; align-items: center; justify-content: space-between; gap: 3px; min-width: 0; }
      .rc-c-day-wrap { display: inline-flex; align-items: center; gap: 3px; min-width: 0; }
      .rc-c-day { font-family: var(--font-mono); font-size: 12px; font-weight: 700; color: var(--ink-2); line-height: 1; }
      .rc-cell.has-rev .rc-c-day { color: var(--ink); }
      .rc-c-today { font-size: 9.5px; font-weight: 800; padding: 0 4px; border-radius: 4px; background: var(--accent); color: #fff; line-height: 1.45; }
      .rc-c-cnt { font-family: var(--font-mono); font-size: 10.5px; font-weight: 700; padding: 1px 5px; border-radius: 99px; background: var(--surface-2); border: 1px solid var(--border); color: var(--ink-2); white-space: nowrap; line-height: 1.25; }
      .rc-c-abort-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--warn); opacity: .75; }
      .rc-c-pnl { font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-size: 13px; font-weight: 800; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .rc-c-pnl.is-up { color: var(--up); }
      .rc-c-pnl.is-dn { color: var(--down); }
      .rc-c-pnl.is-flat { color: var(--ink-2); }
      .rc-c-wr { font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-size: 11px; font-weight: 600; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .rc-c-wr.is-up { color: var(--up); }
      .rc-c-wr.is-dn { color: var(--down); }
      .rc-c-wr.is-mid { color: var(--ink-2); }

      /* 周汇总列 */
      .rc-week-sum { display: flex; flex-direction: column; justify-content: center; gap: 3px; padding: 6px 8px; border-radius: 9px; border: 1px solid var(--border); background: var(--surface-2); font-variant-numeric: tabular-nums; min-width: 0; }
      .rc-week-sum.is-empty { opacity: .42; align-items: center; }
      .rc-ws-top { display: flex; align-items: center; justify-content: space-between; font-size: 10.5px; color: var(--muted); }
      .rc-ws-top b { font-family: var(--font-mono); color: var(--ink-2); }
      .rc-ws-pnl { font-family: var(--font-mono); font-size: 12.5px; font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .rc-ws-pnl.is-up { color: var(--up); }
      .rc-ws-pnl.is-dn { color: var(--down); }
      .rc-ws-wr { font-family: var(--font-mono); font-size: 10.5px; color: var(--muted); }

      .rc-cal-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding-top: 4px; font-size: 11px; color: var(--muted); }
      .rc-legend { display: inline-flex; align-items: center; gap: 5px; }
      .rc-lg-sw { width: 11px; height: 11px; border-radius: 3px; display: inline-block; border: 1px solid var(--border); }
      .rc-jump-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 8px 10px; border-radius: 9px; border: 1px solid var(--accent-border); background: var(--accent-soft); color: var(--ink); font-size: 12px; }
      .rc-jump-btn { padding: 3px 9px; border-radius: 99px; border: 1px solid var(--accent-border); background: var(--surface); color: var(--accent); font: inherit; font-size: 11.5px; font-weight: 700; cursor: pointer; }
      .rc-jump-btn:hover { background: var(--accent); color: #fff; }

      /* 右侧日详情 / 月度品种分布面板 */
      .rc-detail { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow-y: auto; padding: 12px 14px; gap: 10px; background: var(--surface); }
      .rc-detail .ra-prof-bars { grid-template-columns: 1fr; gap: 8px; }
      .rc-det-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 8px; border-bottom: 1px solid var(--border); }
      .rc-det-title { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .rc-det-title b { font-size: 14px; font-weight: 800; font-family: var(--font-mono); }
      .rc-det-title span { font-size: 11px; color: var(--muted); }
      .rc-det-kpis { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
      .rc-det-kpi { padding: 7px 9px; border-radius: 8px; border: 1px solid var(--border); background: var(--plane); display: flex; flex-direction: column; gap: 2px; }
      .rc-det-kpi span { font-size: 10.5px; color: var(--muted); }
      .rc-det-kpi b { font-family: var(--font-mono); font-size: 14px; font-weight: 800; }
      .rc-det-kpi small { font-size: 10.5px; color: var(--muted); font-variant-numeric: tabular-nums; }

      .rc-det-sec { font-size: 11.5px; font-weight: 700; color: var(--ink-2); display: flex; align-items: center; justify-content: space-between; margin-top: 2px; }
      .rc-det-sec span { font-weight: 500; font-size: 10.5px; color: var(--muted); }
      .rc-sym-chips { display: flex; flex-wrap: wrap; gap: 5px; }
      .rc-sym-chip { display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px; border-radius: 7px; border: 1px solid var(--border); background: var(--plane); color: var(--ink); font: inherit; font-size: 11.5px; cursor: pointer; font-variant-numeric: tabular-nums; }
      .rc-sym-chip:hover { border-color: var(--accent-border); background: var(--accent-soft); }
      .rc-sym-chip b { font-family: var(--font-mono); }

      /* 单场复盘明细卡片 */
      .rc-sess-list { display: flex; flex-direction: column; gap: 7px; }
      .rc-sess { border: 1px solid var(--border); border-radius: 9px; background: var(--plane); overflow: hidden; }
      .rc-sess.is-aborted { opacity: .72; border-style: dashed; }
      .rc-sess summary { list-style: none; cursor: pointer; padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; }
      .rc-sess summary::-webkit-details-marker { display: none; }
      .rc-sess summary:hover { background: var(--hover); }
      .rc-s-r1 { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .rc-s-r1::before { content: '▸'; font-size: 10px; color: var(--muted); flex-shrink: 0; transition: transform 140ms var(--ease-out); }
      .rc-sess[open] .rc-s-r1::before { transform: rotate(90deg); color: var(--accent); }
      .rc-s-sym { font-weight: 800; font-size: 12.5px; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .rc-s-tf { font-family: var(--font-mono); font-size: 10.5px; padding: 0 5px; border-radius: 4px; background: var(--surface-2); border: 1px solid var(--border); color: var(--ink-2); }
      .rc-s-pnl { margin-left: auto; font-family: var(--font-mono); font-weight: 800; font-size: 12.5px; white-space: nowrap; }
      .rc-s-r2 { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; }
      .rc-mb { font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px; white-space: nowrap; }
      .rc-mb.is-trainer { background: var(--accent-soft); color: var(--accent); }
      .rc-mb.is-crypto { background: rgba(245, 158, 11, .16); color: #f59e0b; }
      .rc-mb.is-manual { background: rgba(168, 85, 247, .16); color: #a855f7; }
      :root[data-theme="light"] .rc-mb.is-crypto { background: rgba(217, 119, 6, .12); color: #b45309; }
      :root[data-theme="light"] .rc-mb.is-manual { background: rgba(147, 51, 234, .11); color: #7e22ce; }
      .rc-sess-body { padding: 0 10px 8px; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 6px; padding-top: 7px; }
      .rc-tr-row { display: flex; align-items: center; gap: 6px; font-size: 11px; padding: 4px 0; border-bottom: 1px solid var(--border); font-variant-numeric: tabular-nums; }
      .rc-tr-row:last-of-type { border-bottom: 0; }
      .rc-side { font-weight: 800; padding: 0 4px; border-radius: 4px; font-size: 10.5px; }
      .rc-side.is-long { background: var(--up-soft); color: var(--up); }
      .rc-side.is-short { background: var(--down-soft); color: var(--down); }
      .rc-tr-px { font-family: var(--font-mono); color: var(--ink-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1 1 0; min-width: 0; }
      .rc-tr-pnl { font-family: var(--font-mono); font-weight: 700; white-space: nowrap; }
      .rc-sess-acts { display: flex; gap: 6px; flex-wrap: wrap; padding-top: 2px; }
      .rc-act-btn { padding: 3px 8px; font-size: 11px; font-weight: 600; border-radius: 6px; border: 1px solid var(--border); background: var(--surface-2); color: var(--ink-2); cursor: pointer; }
      .rc-act-btn:hover { border-color: var(--accent-border); color: var(--accent); background: var(--accent-soft); }

      /* 本月品种表现榜（右侧空选态） */
      .rc-sym-rank { display: flex; flex-direction: column; gap: 5px; }
      .rc-sr-row { display: grid; grid-template-columns: minmax(68px, auto) 1fr auto auto; align-items: center; gap: 8px; padding: 7px 9px; border-radius: 8px; border: 1px solid var(--border); background: var(--plane); color: var(--ink); font: inherit; font-size: 12px; cursor: pointer; text-align: left; font-variant-numeric: tabular-nums; }
      .rc-sr-row:hover { border-color: var(--accent-border); background: var(--accent-soft); }
      .rc-sr-sym { font-weight: 800; font-family: var(--font-mono); }
      .rc-sr-meta { font-size: 11px; color: var(--muted); white-space: nowrap; }
      .rc-sr-wr { font-family: var(--font-mono); font-size: 11.5px; font-weight: 700; white-space: nowrap; }
      .rc-sr-pnl { font-family: var(--font-mono); font-size: 12px; font-weight: 800; white-space: nowrap; }
      .rc-empty { padding: 20px 12px; text-align: center; color: var(--muted); border: 1px solid var(--border); border-radius: 10px; background: var(--plane); line-height: 1.7; font-size: 12px; }
      .rc-pnl-mob { display: none; }

      /* 单日明细聚焦视图（从首页日历点选具体某天进入，不展示月度总览） */
      .rc-modal.is-day-only { width: min(780px, 100%); height: min(88vh, 840px); }
      .rc-date-pick { position: relative; display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 11px; border-radius: 6px; font-weight: 800; font-size: 13.5px; color: var(--ink); cursor: pointer; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .rc-date-pick:hover { background: var(--hover); }
      .rc-date-pick input[type="date"] { position: absolute; inset: 0; opacity: 0; cursor: pointer; width: 100%; height: 100%; }
      .rc-day-body { flex: 1 1 0; min-height: 0; overflow-y: auto; padding: 14px 18px 20px; display: flex; flex-direction: column; gap: 12px; background: var(--surface); }
      .rc-det-kpis.is-4col { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
      .rc-modal.is-day-only .rc-det-kpi { padding: 9px 11px; }
      .rc-modal.is-day-only .rc-det-kpi b { font-size: 15.5px; }
      .rc-modal.is-day-only .rc-sess summary { padding: 10px 12px; gap: 5px; }
      .rc-modal.is-day-only .rc-sess-body { padding: 8px 12px 10px; }
      .rc-day-sec-right { display: inline-flex; align-items: center; gap: 8px; }
      .rc-day-empty { padding: 34px 18px; text-align: center; border: 1px dashed var(--border-strong); border-radius: 12px; background: var(--plane); display: flex; flex-direction: column; align-items: center; gap: 10px; }
      .rc-day-empty-ico { font-size: 28px; line-height: 1; opacity: .8; }
      .rc-day-empty b { font-size: 14px; color: var(--ink); }
      .rc-day-empty p { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.6; max-width: 420px; }
      .rc-day-empty-acts { display: flex; align-items: center; justify-content: center; gap: 8px; flex-wrap: wrap; margin-top: 4px; }

      /* 平板 (<=1060px)：隐藏第 8 列周汇总保持 7 列宽敞 */
      @media (max-width: 1060px) {
        .rc-weekdays, .rc-week-row { grid-template-columns: repeat(7, minmax(0, 1fr)); }
        .rc-wd-wk, .rc-week-sum { display: none !important; }
        .rc-body { grid-template-columns: minmax(0, 1fr) 300px; }
        .rc-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }

      /* 移动端 (<=768px)：全屏铺开，上月历 + 下日详情，0 横向溢出 */
      @media (max-width: 768px) {
        #reviewCalendarRoot { padding: 0; }
        .rc-modal, .rc-modal.is-day-only { width: 100vw; height: 100dvh; max-height: 100dvh; border-radius: 0; border: 0; }
        .rc-head { padding: calc(8px + env(safe-area-inset-top, 0px)) 46px 8px 10px; gap: 6px; }
        .rc-title { font-size: 14px; }
        .rc-head-right { width: 100%; margin-left: 0; justify-content: space-between; }
        .rc-close { position: absolute; top: calc(8px + env(safe-area-inset-top, 0px)); right: 10px; min-width: 34px; min-height: 34px; }
        .rc-filters { padding: 6px 10px; gap: 6px; }
        .rc-sym-pills { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; -webkit-overflow-scrolling: touch; flex: 1 1 100%; }
        .rc-sym-pills::-webkit-scrollbar { display: none; }
        .rc-filter-right { width: 100%; margin-left: 0; justify-content: space-between; }
        .rc-sym-sel { flex: 1 1 120px; min-width: 0; max-width: none; min-height: 38px; padding: 0 24px 0 9px; }
        .rc-act-btn { min-height: 34px; padding: 5px 10px; font-size: 12px; }
        .rc-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; padding: 8px 10px; }
        .rc-kpi { padding: 6px 8px; }
        .rc-kpi-v { font-size: 14px; }
        .rc-body { display: flex; flex-direction: column; overflow-y: auto; -webkit-overflow-scrolling: touch; }
        .rc-cal-pane { overflow: visible; flex: 0 0 auto; border-right: 0; border-bottom: 1px solid var(--border); padding: 8px 8px 10px; }
        .rc-weekdays, .rc-week-row { gap: 3px; }
        .rc-week-row { min-height: 62px; }
        .rc-cell { min-height: 62px; padding: 4px 3px; border-radius: 7px; gap: 2px; }
        .rc-c-day { font-size: 10.5px; }
        .rc-cell.is-today .rc-c-day { background: var(--accent); color: #fff; padding: 0 4px; border-radius: 4px; line-height: 1.35; }
        .rc-c-today { display: none; }
        .rc-c-cnt { font-size: 9px; padding: 0 3px; }
        .rc-c-pnl { font-size: 10.5px; }
        .rc-pnl-desk { display: none; }
        .rc-pnl-mob { display: inline; }
        .rc-c-wr { font-size: 9.5px; }
        .rc-detail { overflow: visible; flex: 0 0 auto; padding: 10px 10px calc(18px + env(safe-area-inset-bottom, 0px)); }
        .rc-day-body { padding: 10px 10px calc(18px + env(safe-area-inset-bottom, 0px)); gap: 9px; }
        .rc-det-kpis.is-4col { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
        .rc-s-r1 { flex-wrap: wrap; row-gap: 4px; }
        .rc-s-sym { overflow: visible; flex-shrink: 0; }
      }
    `;
    if (MS?.injectStyleOnce) MS.injectStyleOnce('rcCalendarStyles', css);
    else if (!document.getElementById('rcCalendarStyles')) {
      const s = document.createElement('style');
      s.id = 'rcCalendarStyles';
      s.textContent = css;
      document.head.appendChild(s);
    }
  };

  function ensureRoot() {
    injectStyles();
    if (ST.rootEl) return ST.rootEl;
    ST.rootEl = document.getElementById('reviewCalendarRoot');
    if (!ST.rootEl) {
      ST.rootEl = document.createElement('div');
      ST.rootEl.id = 'reviewCalendarRoot';
      ST.rootEl.hidden = true;
      ST.rootEl.setAttribute('role', 'dialog');
      ST.rootEl.setAttribute('aria-modal', 'true');
      ST.rootEl.setAttribute('aria-label', '复盘日历');
      document.body.appendChild(ST.rootEl);
    }
    if (!ST.rootEl._rcWired) {
      ST.rootEl._rcWired = true;
      ST.rootEl.addEventListener('pointerdown', e => {
        if (e.target === ST.rootEl) closeReviewCalendar();
      });
      ST.rootEl.addEventListener('click', onClick);
      ST.rootEl.addEventListener('change', onChange);
    }
    return ST.rootEl;
  }

  function recompute(opts = {}) {
    const C = Core();
    if (!C) return;
    const sessions = readSessions();
    const journal = readJournal();
    ST.dataset = C.buildCalendarDataset(sessions, journal, {
      modeFilter: ST.modeFilter,
      symFilter: ST.symFilter,
    });
    ST.monthView = C.buildMonthView(ST.dataset, ST.year, ST.month, {
      pnlBasis: ST.pnlBasis,
    });

    // 若处于单日聚焦视图，严格锁定选定日期（绝不自动改跳其他日期）
    if (ST.viewMode === 'day' && ST.selectedYmd) return;

    // 若未指定选定日或选定日不在当前月，自动选中当月最近有复盘的一天（方便右侧立即可见明细）
    const curYm = ST.monthView.ym;
    if (opts.autoSelectDay || (ST.selectedYmd && !ST.selectedYmd.startsWith(curYm))) {
      ST.selectedYmd = null;
      for (let w = ST.monthView.weeks.length - 1; w >= 0 && !ST.selectedYmd; w--) {
        const days = ST.monthView.weeks[w].days;
        for (let d = days.length - 1; d >= 0; d--) {
          if (days[d].inMonth && days[d].hasReviews) {
            ST.selectedYmd = days[d].ymd;
            break;
          }
        }
      }
    }
  }

  function shiftMonth(delta) {
    const dt = new Date(Date.UTC(ST.year, ST.month - 1 + delta, 1));
    ST.year = dt.getUTCFullYear();
    ST.month = dt.getUTCMonth() + 1;
    ST.selectedYmd = null;
    recompute({ autoSelectDay: true });
    render();
  }

  function jumpToYm(ym) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
    if (!m) return;
    ST.year = Number(m[1]);
    ST.month = Number(m[2]);
    ST.selectedYmd = null;
    recompute({ autoSelectDay: true });
    render();
  }

  function shiftDay(delta) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ST.selectedYmd || ''));
    const base = m
      ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + delta))
      : new Date();
    const y = base.getUTCFullYear();
    const mo = base.getUTCMonth() + 1;
    const d = base.getUTCDate();
    ST.year = y;
    ST.month = mo;
    ST.selectedYmd = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    ST.expandAll = false;
    recompute({ autoSelectDay: false });
    render();
  }

  function jumpToDate(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    if (!m) return;
    ST.year = Number(m[1]);
    ST.month = Number(m[2]);
    ST.selectedYmd = ymd;
    ST.expandAll = false;
    recompute({ autoSelectDay: false });
    render();
  }

  function findNeighborActiveDays(ymd) {
    const daysMap = ST.dataset?.daysByYmd || {};
    const activeKeys = Object.keys(daysMap)
      .filter(k => {
        const d = daysMap[k];
        return d && (d.reviewCount > 0 || d.abortedCount > 0);
      })
      .sort();
    let prev = null;
    let next = null;
    for (const k of activeKeys) {
      if (k < ymd) prev = { ymd: k, count: daysMap[k].reviewCount || daysMap[k].abortedCount || 0 };
      else if (k > ymd) { next = { ymd: k, count: daysMap[k].reviewCount || daysMap[k].abortedCount || 0 }; break; }
    }
    return { prev, next };
  }

  function renderSymbolOptionsHtml(catalogMap) {
    const avail = ST.dataset?.availableSymbols || [];
    const availSet = new Set(avail.map(x => x.sym));
    const totalAll = ST.dataset?.allSymbolsReviewCount ?? ST.dataset?.totalReviewsAll ?? 0;
    const symName = s => catalogMap.get(s)?.label || s;

    let html = `<option value="ALL"${ST.symFilter === 'ALL' ? ' selected' : ''}>全部品种${totalAll ? ` · ${totalAll}次` : ''}</option>`;
    if (avail.length) {
      html += '<optgroup label="已复盘品种">';
      for (const item of avail) {
        const sel = ST.symFilter === item.sym ? ' selected' : '';
        html += `<option value="${esc(item.sym)}"${sel}>${esc(symName(item.sym))} (${item.reviews}次)</option>`;
      }
      html += '</optgroup>';
    }
    const others = [...catalogMap.values()].filter(x => !availSet.has(x.sym));
    if (others.length) {
      html += '<optgroup label="其他行情品种">';
      for (const o of others) {
        const sel = ST.symFilter === o.sym ? ' selected' : '';
        html += `<option value="${esc(o.sym)}"${sel}>${esc(o.label)}</option>`;
      }
      html += '</optgroup>';
    }
    if (ST.symFilter !== 'ALL' && !availSet.has(ST.symFilter) && !catalogMap.has(ST.symFilter)) {
      html += `<option value="${esc(ST.symFilter)}" selected>${esc(ST.symFilter)}</option>`;
    }
    return html;
  }

  function renderSessionCardsHtml(dayObj, opts = {}) {
    const forceExpand = !!opts.expandAll;
    const autoOpen = !forceExpand && dayObj.items.length <= (opts.autoOpenMax ?? 2);
    return dayObj.items.map((it, idx) => {
      const hasCurve = Array.isArray(it.raw?.curve) && it.raw.curve.length >= 2;
      const canCurate = it.sessionId != null && it.isValid && it.orders > 0;
      const tradesHtml = it.trades.length
        ? it.trades.map(tr => `
            <div class="rc-tr-row">
              <span class="rc-side ${tr.side === '空' ? 'is-short' : 'is-long'}">${tr.side}</span>
              ${ST.symFilter === 'ALL' && it.isMultiSym ? `<b>${esc(tr.sym)}</b>` : ''}
              <span class="rc-tr-px" title="${esc(tr.entryTime)} → ${esc(tr.exitTime)}">${fmtPx(tr.entry)} → ${fmtPx(tr.exitPrice)}</span>
              ${tr.rFinal != null ? `<span class="${tr.rFinal >= 0 ? 'rc-up' : 'rc-dn'}">${tr.rFinal >= 0 ? '+' : ''}${tr.rFinal}R</span>` : ''}
              <span class="rc-tr-pnl ${pnlCls(tr.pnlU)}">${fmtExactU(tr.pnlU)}</span>
            </div>`).join('')
        : `<div class="rc-tr-row"><span class="rc-tr-px">${it.isValid ? '本场无平仓交易（空仓观望）' : `未计入统计（状态：${esc(it.cond)}）`}</span></div>`;

      const scoreHtml = (it.isValid && it.raw && it.mode !== 'manual' && root.PracticeGoals?.renderScoreBadgeHtml)
        ? root.PracticeGoals.renderScoreBadgeHtml(it.raw, { compact: true, hideWatch: true })
        : '';
      const regimeHtml = (it.raw && it.mode !== 'manual' && root.PracticeGoals?.renderRegimeBadgeHtml)
        ? root.PracticeGoals.renderRegimeBadgeHtml(it.raw, { compact: true })
        : '';
      const valHtml = (it.raw && it.mode !== 'manual' && root.ReviewAuditUI?.renderValueBadgeHtml)
        ? root.ReviewAuditUI.renderValueBadgeHtml(it.raw, { compact: true })
        : '';
      const auditProgHtml = (it.raw && it.mode !== 'manual' && root.ReviewAuditUI?.renderAuditProgressBadgeHtml)
        ? root.ReviewAuditUI.renderAuditProgressBadgeHtml(it.raw)
        : '';
      const drillTagsHtml = (it.raw && it.mode !== 'manual' && root.ReviewAuditUI?.renderDrillTagsHtml)
        ? root.ReviewAuditUI.renderDrillTagsHtml(it.raw, { max: 5, includeFocus: true, includeDifficulty: true })
        : '';
      const evalNoteHtml = it.raw?.drillEval?.note
        ? `<div class="rc-s-note">📝 ${esc(it.raw.drillEval.note)}</div>`
        : '';
      const canReplaySess = it.sessionId != null && it.raw && it.mode !== 'manual' && Number.isFinite(Number(it.raw.startTs));
      const canAuditSess = canReplaySess && it.isValid && (it.raw.trades?.length > 0 || it.orders > 0 || (Array.isArray(it.raw.missedSpots) && it.raw.missedSpots.length > 0));
      const isOpen = forceExpand || (autoOpen && idx < (opts.autoOpenMax ?? 2));
      const ico = name => (root.MarketShared?.ico ? root.MarketShared.ico(name) : '');
      const hasBadges = !!(valHtml || regimeHtml || scoreHtml || auditProgHtml || (!valHtml && it.flag));
      return `
        <details class="rc-sess${it.isValid ? '' : ' is-aborted'}"${isOpen ? ' open' : ''}>
          <summary>
            <div class="rc-s-r1" style="flex-wrap:nowrap">
              ${modeBadgeHtml(it.mode)}
              <span class="rc-s-sym">${esc(it.symLabel)}</span>
              <span class="rc-s-tf">${esc(it.tf)}</span>
              <span class="rc-s-pnl ${it.isValid ? pnlCls(it.pnl) : ''}" style="margin-left:auto;flex-shrink:0">${it.isValid ? fmtExactU(it.pnl) : esc(it.cond)}</span>
            </div>
            ${hasBadges ? `<div class="rc-s-r2" style="gap:4px;flex-wrap:wrap">${valHtml}${regimeHtml}${scoreHtml}${auditProgHtml}${!valHtml && it.flag ? '<span title="已标记错题">⚑</span>' : ''}</div>` : ''}
            ${drillTagsHtml ? `<div class="rc-s-r2">${drillTagsHtml}</div>` : ''}
            <div class="rc-s-r2">
              <span>${esc(it.hm || '—')}</span>
              <span>· ${it.orders}笔${it.winRate != null ? ` (${it.winRate.toFixed(0)}%)` : ''}</span>
              ${it.durSec ? `<span>· ${fmtDur(it.durSec)}</span>` : ''}
              ${it.drill ? `<span>· ${esc(it.drill)}</span>` : ''}
            </div>
          </summary>
          <div class="rc-sess-body">
            ${evalNoteHtml}
            ${tradesHtml}
            ${(hasCurve || canCurate || canAuditSess || canReplaySess) ? `
              <div class="rc-sess-acts">
                ${canAuditSess ? `<button type="button" class="rc-act-btn is-audit" data-rc-audit="${esc(String(it.sessionId))}" title="逐笔盲视重审买卖点">${ico('eye')} 盲视重审</button>` : ''}
                ${canReplaySess ? `<button type="button" class="rc-act-btn" data-rc-retry="${esc(String(it.sessionId))}" title="同区间二刷对照">${ico('refresh')} 二刷</button>` : ''}
                ${hasCurve ? `<button type="button" class="rc-act-btn" data-rc-curve="${esc(it.id)}">${ico('chart')} 资金曲线</button>` : ''}
                ${canCurate ? `<button type="button" class="rc-act-btn" data-rc-curate="${esc(String(it.sessionId))}">${ico('inbox')} 收入题库</button>` : ''}
              </div>` : ''}
          </div>
        </details>`;
    }).join('');
  }

  function renderDetailHtml(catalogMap) {
    const mv = ST.monthView;
    const sum = mv.summary;
    const dayObj = ST.selectedYmd ? ST.dataset.daysByYmd[ST.selectedYmd] : null;
    const symScopeLabel = ST.symFilter === 'ALL' ? '全部品种（聚合）' : (catalogMap.get(ST.symFilter)?.label || ST.symFilter);

    if (ST.selectedYmd && dayObj && (dayObj.reviewCount > 0 || dayObj.abortedCount > 0)) {
      const wd = weekdayLabel(ST.selectedYmd);
      const modeParts = [];
      if (dayObj.byMode.trainer) modeParts.push(`盲测 ${dayObj.byMode.trainer}`);
      if (dayObj.byMode.crypto) modeParts.push(`加密 ${dayObj.byMode.crypto}`);
      if (dayObj.byMode.manual) modeParts.push(`手动 ${dayObj.byMode.manual}`);
      const modeBreak = modeParts.length ? modeParts.join(' · ') : '暂无完成局';

      const symChipsHtml = (ST.symFilter === 'ALL' && dayObj.symbols.length > 0)
        ? `<div class="rc-det-sec">当日涉及品种<span>点击切单品种视图</span></div>
           <div class="rc-sym-chips">
             ${dayObj.symbols.map(sb => `
               <button type="button" class="rc-sym-chip" data-rc-sym="${esc(sb.sym)}" title="点击切换到「${esc(sb.sym)}」单品种视图">
                 <b>${esc(sb.sym)}</b>
                 <span>${sb.reviews}次</span>
                 <span class="${pnlCls(sb.pnl)}">${fmtCompactU(sb.pnl)}</span>
                 ${sb.winRate != null ? `<span class="${wrCls(sb.winRate)}">${sb.winRate.toFixed(0)}%</span>` : ''}
               </button>`).join('')}
           </div>`
        : '';

      const sessionsHtml = renderSessionCardsHtml(dayObj, { autoOpenMax: 2 });

      return `
        <div class="rc-det-head">
          <div class="rc-det-title">
            <b>${esc(ST.selectedYmd)} · ${esc(wd)}</b>
            <span>${esc(symScopeLabel)}</span>
          </div>
          <button type="button" class="rc-act-btn" data-rc-act="clear-day" title="返回本月品种分布、分行情统计与决策失误画像">← 本月画像</button>
        </div>
        <div class="rc-det-kpis">
          <div class="rc-det-kpi">
            <span>复盘次数</span>
            <b>${dayObj.reviewCount} 次</b>
            <small>${esc(modeBreak)}${dayObj.abortedCount ? ` · +${dayObj.abortedCount}未完成` : ''}</small>
          </div>
          <div class="rc-det-kpi">
            <span>局均盈亏</span>
            <b class="${pnlCls(dayObj.avgSessionPnl)}">${fmtExactU(dayObj.avgSessionPnl)}</b>
            <small>日总 ${fmtExactU(dayObj.totalPnl)}</small>
          </div>
          <div class="rc-det-kpi">
            <span>平均胜率</span>
            <b class="${wrCls(dayObj.winRate)}">${dayObj.winRate != null ? `${dayObj.winRate.toFixed(1)}%` : '—'}</b>
            <small>${dayObj.orders ? `${dayObj.wins}胜 / ${dayObj.orders}笔` : '当日无平仓'}</small>
          </div>
          <div class="rc-det-kpi">
            <span>笔均盈亏</span>
            <b class="${pnlCls(dayObj.avgTradePnl)}">${fmtExactU(dayObj.avgTradePnl)}</b>
            <small>耗时 ${fmtDur(dayObj.durSec)}</small>
          </div>
        </div>
        ${symChipsHtml}
        <div class="rc-det-sec">当日复盘明细<span>共 ${dayObj.items.length} 条 · 点击展开逐笔</span></div>
        <div class="rc-sess-list">${sessionsHtml}</div>`;
    }

    // 未选中活跃日期 → 展示本月各品种聚合表现榜 + 本月 9 类行情表现统计 + 三阶段决策失误画像
    const monthRawSessions = [];
    for (const w of (mv.weeks || [])) {
      for (const c of (w.days || [])) {
        if (!c.inMonth || !c.data?.items) continue;
        for (const it of c.data.items) {
          if (it.isValid && it.raw && it.mode !== 'manual') monthRawSessions.push(it.raw);
        }
      }
    }
    const regimeStatsHtml = root.PracticeGoals?.renderRegimeStatsHtml
      ? root.PracticeGoals.renderRegimeStatsHtml(monthRawSessions, {
          symFilter: ST.symFilter,
          modeFilter: ST.modeFilter,
          title: '本月分行情统计',
        })
      : '';
    const auditProfileHtml = root.ReviewAuditUI?.renderAuditProfileHtml
      ? root.ReviewAuditUI.renderAuditProfileHtml(monthRawSessions, {
          symFilter: ST.symFilter,
          title: '本月决策一致性与失误画像',
        })
      : '';

    const heading = ST.selectedYmd
      ? `${ST.selectedYmd} · ${weekdayLabel(ST.selectedYmd)}（当日无复盘）`
      : `${mv.year}年${mv.month}月 · 品种复盘分布`;
    const listHtml = sum.perSymbol.length
      ? `<div class="rc-sym-rank">
           ${sum.perSymbol.map(r => `
             <button type="button" class="rc-sr-row" data-rc-sym="${esc(r.sym)}" title="点击只看「${esc(r.sym)}」的月度复盘日历">
               <span class="rc-sr-sym">${esc(r.sym)}</span>
               <span class="rc-sr-meta">${r.reviews}次 · ${r.activeDays}天 · ${r.orders}笔</span>
               <span class="rc-sr-wr ${wrCls(r.winRate)}">${r.winRate != null ? `${r.winRate.toFixed(0)}%` : '—'}</span>
               <span class="rc-sr-pnl ${pnlCls(r.avgSessionPnl)}" title="月总 ${fmtExactU(r.pnl)}">${fmtCompactU(r.avgSessionPnl)}</span>
             </button>`).join('')}
         </div>`
      : `<div class="rc-empty">
           ${ST.symFilter === 'ALL' ? '本月暂无复盘完成记录' : `本月暂无「${esc(ST.symFilter)}」复盘记录`}
           ${ST.dataset.availableMonths.length ? '<br>可点击左侧最近有记录的月份快速跳转，或切换「全部品种」查看。' : '<br>完成任意盲测练习、加密复盘或手动复盘交易后，每日统计将自动呈现在此日历中。'}
         </div>`;

    return `
      <div class="rc-det-head">
        <div class="rc-det-title">
          <b>${esc(heading)}</b>
          <span>${esc(symScopeLabel)}</span>
        </div>
        ${ST.symFilter !== 'ALL' ? '<button type="button" class="rc-act-btn" data-rc-sym="ALL">看全品种</button>' : ''}
      </div>
      <div class="rc-det-sec">本月分品种统计<span>列：品种 · 次数 · 胜率 · 局均盈亏</span></div>
      ${listHtml}
      ${regimeStatsHtml}
      ${auditProfileHtml}`;
  }

  function renderDayOnlyModal(catalogMap) {
    const ymd = ST.selectedYmd || `${ST.year}-${String(ST.month).padStart(2, '0')}-01`;
    const wd = weekdayLabel(ymd);
    const dayObj = ST.dataset?.daysByYmd?.[ymd] || null;
    const hasData = !!(dayObj && (dayObj.reviewCount > 0 || dayObj.abortedCount > 0));
    const neighbors = findNeighborActiveDays(ymd);

    // 品种筛选栏：优先展示当日涉及品种，若当前已锁定单品种也保持高亮可见
    const pillSyms = [];
    const seenSym = new Set();
    if (dayObj?.symbols?.length) {
      for (const s of dayObj.symbols) {
        if (!seenSym.has(s.sym)) { seenSym.add(s.sym); pillSyms.push({ sym: s.sym, count: s.reviews }); }
      }
    }
    if (ST.symFilter !== 'ALL' && !seenSym.has(ST.symFilter)) {
      seenSym.add(ST.symFilter);
      pillSyms.unshift({ sym: ST.symFilter, count: dayObj?.reviewCount || 0 });
    }
    if (!pillSyms.length) {
      for (const s of (ST.dataset?.availableSymbols || []).slice(0, 5)) {
        if (!seenSym.has(s.sym)) { seenSym.add(s.sym); pillSyms.push({ sym: s.sym, count: 0 }); }
      }
    }

    let bodyHtml = '';
    if (hasData) {
      const modeParts = [];
      if (dayObj.byMode.trainer) modeParts.push(`盲测 ${dayObj.byMode.trainer}`);
      if (dayObj.byMode.crypto) modeParts.push(`加密 ${dayObj.byMode.crypto}`);
      if (dayObj.byMode.manual) modeParts.push(`手动 ${dayObj.byMode.manual}`);
      const modeBreak = modeParts.length ? modeParts.join(' · ') : '暂无完成局';

      const symChipsHtml = (ST.symFilter === 'ALL' && dayObj.symbols.length > 1)
        ? `<div class="rc-det-sec">品种</div>
           <div class="rc-sym-chips">
             ${dayObj.symbols.map(sb => `
               <button type="button" class="rc-sym-chip" data-rc-sym="${esc(sb.sym)}" title="仅看 ${esc(sb.sym)}">
                 <b>${esc(sb.sym)}</b>
                 <span>${sb.reviews}次</span>
                 <span class="${pnlCls(sb.pnl)}">${fmtCompactU(sb.pnl)}</span>
                 ${sb.winRate != null ? `<span class="${wrCls(sb.winRate)}">${sb.winRate.toFixed(0)}%</span>` : ''}
               </button>`).join('')}
           </div>`
        : '';

      const expandBtnHtml = dayObj.items.length > 3
        ? `<button type="button" class="rc-act-btn" data-rc-act="toggle-expand-all">${ST.expandAll ? '全部收起' : '全部展开'}</button>`
        : '';
      const sessionsHtml = renderSessionCardsHtml(dayObj, { expandAll: ST.expandAll, autoOpenMax: 3 });

      bodyHtml = `
        <div class="rc-det-kpis is-4col">
          <div class="rc-det-kpi">
            <span>当日复盘</span>
            <b>${dayObj.reviewCount} 次</b>
            <small>${esc(modeBreak)}${dayObj.abortedCount ? ` · +${dayObj.abortedCount}未完成` : ''}</small>
          </div>
          <div class="rc-det-kpi">
            <span>局均盈亏</span>
            <b class="${pnlCls(dayObj.avgSessionPnl)}">${fmtExactU(dayObj.avgSessionPnl)}</b>
            <small>日总 ${fmtExactU(dayObj.totalPnl)}</small>
          </div>
          <div class="rc-det-kpi">
            <span>平均胜率</span>
            <b class="${wrCls(dayObj.winRate)}">${dayObj.winRate != null ? `${dayObj.winRate.toFixed(1)}%` : '—'}</b>
            <small>${dayObj.orders ? `${dayObj.wins}胜 / ${dayObj.orders}笔` : '无平仓'}</small>
          </div>
          <div class="rc-det-kpi">
            <span>笔均盈亏</span>
            <b class="${pnlCls(dayObj.avgTradePnl)}">${fmtExactU(dayObj.avgTradePnl)}</b>
            <small>耗时 ${fmtDur(dayObj.durSec)}</small>
          </div>
        </div>
        ${symChipsHtml}
        <div class="rc-det-sec">
          <span>复盘明细 · ${dayObj.items.length} 条</span>
          <span class="rc-day-sec-right">${expandBtnHtml}</span>
        </div>
        <div class="rc-sess-list">${sessionsHtml}</div>`;
    } else {
      const scopeHint = (ST.symFilter !== 'ALL' || ST.modeFilter !== 'all')
        ? '当前筛选下无记录，可切换品种或日期。'
        : '当日暂无复盘记录。';
      bodyHtml = `
        <div class="rc-day-empty">
          <b>${esc(ymd)} · ${esc(wd)} 暂无记录</b>
          <p>${esc(scopeHint)}</p>
          <div class="rc-day-empty-acts">
            ${ST.symFilter !== 'ALL' ? '<button type="button" class="rc-act-btn" data-rc-sym="ALL">全部品种</button>' : ''}
            ${ST.modeFilter !== 'all' ? '<button type="button" class="rc-act-btn" data-rc-mode="all">全部模式</button>' : ''}
            ${neighbors.prev ? `<button type="button" class="rc-jump-btn" data-rc-jump-day="${esc(neighbors.prev.ymd)}">◀ ${esc(neighbors.prev.ymd)} (${neighbors.prev.count})</button>` : ''}
            ${neighbors.next ? `<button type="button" class="rc-jump-btn" data-rc-jump-day="${esc(neighbors.next.ymd)}">${esc(neighbors.next.ymd)} (${neighbors.next.count}) ▶</button>` : ''}
            <button type="button" class="rc-act-btn" data-rc-act="show-month">完整月历 ↗</button>
          </div>
        </div>`;
    }

    return `
      <section class="rc-modal is-day-only">
        <header class="rc-head">
          <div class="rc-title">${root.MarketShared?.ico ? root.MarketShared.ico('calendar') : ''} 当日明细</div>
          <div class="rc-month-nav" role="group" aria-label="日期切换">
            <button type="button" class="rc-nav-btn" data-rc-act="prev-day" title="前一天 (←)" aria-label="前一天">◀</button>
            <label class="rc-date-pick" title="点击快速选择任意日期">
              <span>${esc(ymd)} · ${esc(wd)}</span>
              <input type="date" id="rcDateInput" value="${esc(ymd)}" aria-label="选择日期">
            </label>
            <button type="button" class="rc-nav-btn" data-rc-act="next-day" title="后一天 (→)" aria-label="后一天">▶</button>
          </div>
          <div class="rc-head-right">
            <button type="button" class="rc-today-btn" data-rc-act="show-month" title="切换到完整月度复盘日历">完整月历 ↗</button>
            <button type="button" class="rc-close" data-rc-act="close" title="关闭 (Esc)" aria-label="关闭当日复盘明细">✕</button>
          </div>
        </header>

        <div class="rc-filters">
          <div class="rc-sym-pills" role="group" aria-label="当日品种筛选">
            <button type="button" class="rc-sym-pill${ST.symFilter === 'ALL' ? ' is-on' : ''}" data-rc-sym="ALL">全部品种</button>
            ${pillSyms.map(s => `<button type="button" class="rc-sym-pill${ST.symFilter === s.sym ? ' is-on' : ''}" data-rc-sym="${esc(s.sym)}">${esc(s.sym)}${s.count ? ` <em>${s.count}</em>` : ''}</button>`).join('')}
          </div>
          <div class="rc-filter-right">
            <div class="seg" role="group" aria-label="按复盘模式筛选">
              ${['all', 'trainer', 'crypto', 'manual'].map(m => `<button type="button" data-rc-mode="${m}" class="${ST.modeFilter === m ? 'active' : ''}">${MODE_LABELS[m]}</button>`).join('')}
            </div>
          </div>
        </div>

        <div class="rc-day-body" aria-label="当日复盘明细">
          ${bodyHtml}
        </div>
      </section>`;
  }

  function render() {
    const el = ensureRoot();
    if (!ST.open || !ST.dataset || !ST.monthView) return;
    const catalogMap = readCatalogSymbols();
    if (ST.viewMode === 'day') {
      el.innerHTML = renderDayOnlyModal(catalogMap);
      return;
    }
    const mv = ST.monthView;
    const sum = mv.summary;
    const topSyms = (ST.dataset.availableSymbols || []).slice(0, 6);
    const totalAll = ST.dataset.allSymbolsReviewCount ?? ST.dataset.totalReviewsAll ?? 0;
    const basisTitle = ST.pnlBasis === 'trade' ? '笔均盈亏' : (ST.pnlBasis === 'total' ? '月总盈亏' : '局均盈亏');
    const basisSub = ST.pnlBasis === 'total'
      ? `局均 ${fmtExactU(sum.avgSessionPnl)} · 笔均 ${fmtExactU(sum.avgTradePnl)}`
      : `月累计 ${fmtExactU(sum.totalPnl)}${sum.payoffRatio != null ? ` · 盈亏比 ${sum.payoffRatio}` : ''}`;

    const totalDaysDist = sum.profitDays + sum.lossDays + sum.flatDays;
    const upPct = totalDaysDist ? (sum.profitDays / totalDaysDist * 100).toFixed(1) : 0;
    const dnPct = totalDaysDist ? (sum.lossDays / totalDaysDist * 100).toFixed(1) : 0;
    const flPct = totalDaysDist ? (sum.flatDays / totalDaysDist * 100).toFixed(1) : 0;

    const jumpBarHtml = (sum.reviewCount === 0 && ST.dataset.availableMonths.length > 0)
      ? `<div class="rc-jump-bar">
           <span>本月暂无复盘记录，快速跳转：</span>
           ${ST.dataset.availableMonths.slice(0, 5).map(ym => `<button type="button" class="rc-jump-btn" data-rc-jump-ym="${esc(ym)}">${esc(ym)}</button>`).join('')}
         </div>`
      : '';

    const weeksHtml = mv.weeks.map(w => {
      const ws = w.summary;
      const cellsHtml = w.days.map(c => {
        const cls = [
          'rc-cell',
          c.inMonth ? '' : 'is-out',
          c.isToday ? 'is-today' : '',
          c.hasReviews ? 'has-rev' : '',
          c.inMonth && c.hasReviews ? `is-${c.heatTone}` : '',
          c.heatLevel ? `h${c.heatLevel}` : '',
          ST.selectedYmd === c.ymd ? 'is-selected' : '',
        ].filter(Boolean).join(' ');

        const d = c.data;
        const title = c.hasReviews
          ? `${c.ymd} · 复盘 ${d.reviewCount} 次 · 局均 ${fmtExactU(d.avgSessionPnl)} · 笔均 ${fmtExactU(d.avgTradePnl)} · 日总 ${fmtExactU(d.totalPnl)} · 胜率 ${d.winRate != null ? `${d.winRate.toFixed(1)}% (${d.wins}/${d.orders})` : '无成交'}`
          : `${c.ymd}${d?.abortedCount ? ` · 未完成 ${d.abortedCount} 局` : ''}`;

        const wrTxt = c.hasReviews
          ? (d.winRate != null ? `胜 ${d.winRate.toFixed(0)}%` : '无成交')
          : '';
        const pnlTxt = c.hasReviews
          ? fmtCompactU(c.displayPnl ?? 0)
          : '';
        const pnlMobTxt = c.hasReviews
          ? fmtMobU(c.displayPnl ?? 0)
          : '';

        return `
          <button type="button" class="${cls}" data-rc-ymd="${esc(c.ymd)}" data-rc-in="${c.inMonth ? '1' : '0'}" title="${esc(title)}">
            <div class="rc-c-top">
              <span class="rc-c-day-wrap">
                <span class="rc-c-day">${c.day}</span>
                ${c.isToday ? '<span class="rc-c-today">今</span>' : ''}
              </span>
              ${c.hasReviews
                ? `<span class="rc-c-cnt">${d.reviewCount}次</span>`
                : (d?.abortedCount ? '<span class="rc-c-abort-dot" title="当日有未完成/放弃局"></span>' : '')}
            </div>
            ${c.hasReviews ? `
              <div class="rc-c-pnl ${pnlCls(c.displayPnl)}"><span class="rc-pnl-desk">${pnlTxt}</span><span class="rc-pnl-mob">${pnlMobTxt}</span></div>
              <div class="rc-c-wr ${wrCls(d.winRate)}">${wrTxt}</div>` : ''}
          </button>`;
      }).join('');

      const wkSumHtml = ws.reviewCount > 0
        ? `<div class="rc-week-sum" title="第 ${w.weekIndex} 周：${ws.reviewCount}次 (${ws.activeDays}天) · 局均 ${fmtExactU(ws.avgSessionPnl)} · 周总 ${fmtExactU(ws.totalPnl)} · 胜率 ${ws.winRate != null ? `${ws.winRate.toFixed(1)}%` : '无成交'}">
             <div class="rc-ws-top"><span>W${w.weekIndex}</span><b>${ws.reviewCount}次</b></div>
             <div class="rc-ws-pnl ${pnlCls(ws.displayPnl)}">${fmtCompactU(ws.displayPnl)}</div>
             <div class="rc-ws-wr ${wrCls(ws.winRate)}">${ws.winRate != null ? `胜 ${ws.winRate.toFixed(0)}%` : '无成交'}</div>
           </div>`
        : `<div class="rc-week-sum is-empty"><span class="rc-ws-wr">W${w.weekIndex} · —</span></div>`;

      return `<div class="rc-week-row">${cellsHtml}${wkSumHtml}</div>`;
    }).join('');

    let monthScoreSum = 0;
    let monthScoreCnt = 0;
    if (root.PracticeGoals?.score) {
      for (const w of (mv.weeks || [])) {
        for (const c of (w.days || [])) {
          if (!c.inMonth || !c.data?.items) continue;
          for (const it of c.data.items) {
            if (!it.isValid || !it.raw || it.mode === 'manual') continue;
            const sc = root.PracticeGoals.score(it.raw);
            if (sc && !sc.watchOnly && sc.score != null) {
              monthScoreSum += sc.score;
              monthScoreCnt++;
            }
          }
        }
      }
    }
    const monthAvgScore = monthScoreCnt > 0 ? Math.round(monthScoreSum / monthScoreCnt) : null;
    const monthScoreGrade = monthAvgScore != null ? (root.PracticeGoalsCore?.gradeFor?.(monthAvgScore) || '') : '';
    const monthScoreCls = monthAvgScore == null ? '' : (monthAvgScore >= 70 ? 'rc-up' : (monthAvgScore < 50 ? 'rc-dn' : ''));

    const calIco = root.MarketShared?.ico?.('calendar') || '📅';
    const hasManySyms = (ST.dataset.availableSymbols || []).length > 6;
    el.innerHTML = `
      <section class="rc-modal">
        <header class="rc-head">
          <div class="rc-title">${calIco} <span>复盘日历</span></div>
          <div class="rc-month-nav" role="group" aria-label="月份切换">
            <button type="button" class="rc-nav-btn" data-rc-act="prev-month" title="上个月" aria-label="上个月">◀</button>
            <label class="rc-month-pick" title="点击快速选择年份与月份">
              <span>${mv.year}年 ${String(mv.month).padStart(2, '0')}月</span>
              <input type="month" id="rcMonthInput" value="${esc(mv.ym)}" aria-label="选择月份">
            </label>
            <button type="button" class="rc-nav-btn" data-rc-act="next-month" title="下个月" aria-label="下个月">▶</button>
          </div>
          <button type="button" class="rc-today-btn" data-rc-act="go-today" title="回到当前月份">本月</button>
          <div class="rc-head-right">
            <div class="rc-seg-wrap">
              <span class="rc-seg-lbl">盈亏口径</span>
              <div class="seg" role="group" aria-label="日历盈亏口径">
                ${['session', 'trade', 'total'].map(b => `<button type="button" data-rc-basis="${b}" class="${ST.pnlBasis === b ? 'active' : ''}" title="${b === 'session' ? '每日按复盘次数求局均盈亏' : (b === 'trade' ? '每日按平仓笔数求笔均盈亏' : '每日累计总盈亏')}">${BASIS_LABELS[b]}</button>`).join('')}
              </div>
            </div>
            <button type="button" class="rc-close" data-rc-act="close" title="关闭 (Esc)" aria-label="关闭复盘日历">✕</button>
          </div>
        </header>

        <div class="rc-filters">
          <div class="rc-sym-pills" role="group" aria-label="品种快捷筛选">
            <button type="button" class="rc-sym-pill${ST.symFilter === 'ALL' ? ' is-on' : ''}" data-rc-sym="ALL">全部品种${totalAll ? ` <em>${totalAll}</em>` : ''}</button>
            ${topSyms.map(s => `<button type="button" class="rc-sym-pill${ST.symFilter === s.sym ? ' is-on' : ''}" data-rc-sym="${esc(s.sym)}">${esc(s.sym)} <em>${s.reviews}</em></button>`).join('')}
          </div>
          <div class="rc-filter-right">
            ${hasManySyms ? `<select id="rcSymSel" class="rc-sym-sel" aria-label="按品种筛选复盘日历">${renderSymbolOptionsHtml(catalogMap)}</select>` : ''}
            <div class="seg" role="group" aria-label="按复盘模式筛选">
              ${['all', 'trainer', 'crypto', 'manual'].map(m => `<button type="button" data-rc-mode="${m}" class="${ST.modeFilter === m ? 'active' : ''}">${MODE_LABELS[m]}</button>`).join('')}
            </div>
          </div>
        </div>

        <div class="rc-kpis">
          <div class="rc-kpi">
            <span class="rc-kpi-k"><span>本月复盘</span>${totalDaysDist ? `<span class="tnum"><span class="rc-up">${sum.profitDays}盈</span>/<span class="rc-dn">${sum.lossDays}亏</span></span>` : ''}</span>
            <span class="rc-kpi-v">${sum.reviewCount} 次</span>
            <span class="rc-kpi-sub">活跃 ${sum.activeDays} 天${sum.currentStreak >= 2 ? ` · 连刷 ${sum.currentStreak} 天` : (sum.maxStreak >= 2 ? ` · 最长 ${sum.maxStreak} 天` : '')}</span>
            ${totalDaysDist ? `<div class="rc-ratio-bar" title="盈利日 ${sum.profitDays} · 亏损日 ${sum.lossDays} · 持平/空仓日 ${sum.flatDays}">${sum.profitDays ? `<span class="rc-ratio-up" style="width:${upPct}%"></span>` : ''}${sum.flatDays ? `<span class="rc-ratio-fl" style="width:${flPct}%"></span>` : ''}${sum.lossDays ? `<span class="rc-ratio-dn" style="width:${dnPct}%"></span>` : ''}</div>` : ''}
          </div>
          <div class="rc-kpi">
            <span class="rc-kpi-k">
              <span>${basisTitle}</span>
              ${(sum.bestDay || sum.worstDay) ? `<span class="rc-ext-inline">
                ${sum.bestDay ? `<button type="button" class="rc-ext-btn" data-rc-ymd="${esc(sum.bestDay.ymd)}" title="查看最佳日 ${esc(sum.bestDay.ymd)} 明细"><span>佳</span><b class="${pnlCls(sum.bestDay.totalPnl)}">${fmtCompactU(sum.bestDay.totalPnl)}</b></button>` : ''}
                ${sum.worstDay && (!sum.bestDay || sum.worstDay.ymd !== sum.bestDay.ymd) ? `<button type="button" class="rc-ext-btn" data-rc-ymd="${esc(sum.worstDay.ymd)}" title="查看最差日 ${esc(sum.worstDay.ymd)} 明细"><span>差</span><b class="${pnlCls(sum.worstDay.totalPnl)}">${fmtCompactU(sum.worstDay.totalPnl)}</b></button>` : ''}
              </span>` : ''}
            </span>
            <span class="rc-kpi-v ${pnlCls(sum.displayPnl)}">${fmtExactU(sum.displayPnl)}</span>
            <span class="rc-kpi-sub">${esc(basisSub)}</span>
          </div>
          <div class="rc-kpi">
            <span class="rc-kpi-k">平均胜率</span>
            <span class="rc-kpi-v ${wrCls(sum.winRate)}">${sum.winRate != null ? `${sum.winRate.toFixed(1)}%` : '—'}</span>
            <span class="rc-kpi-sub">${sum.orders ? `${sum.wins}胜 / ${sum.orders}笔${sum.profitFactor != null ? ` · PF ${sum.profitFactor}` : ''}` : '本月暂无平仓'}</span>
          </div>
          <div class="rc-kpi" title="按止损、风控、记录、冷静、完成度五项纪律评估（不看盈亏）">
            <span class="rc-kpi-k">平均过程分</span>
            <span class="rc-kpi-v ${monthScoreCls}">${monthAvgScore != null ? `${monthAvgScore} 分${monthScoreGrade ? ` · ${monthScoreGrade}` : ''}` : '—'}</span>
            <span class="rc-kpi-sub">${monthScoreCnt ? `统计 ${monthScoreCnt} 局有成交练习` : '本月暂无评分局'}</span>
          </div>
        </div>

        <div class="rc-body">
          <div class="rc-cal-pane">
            ${jumpBarHtml}
            <div class="rc-weekdays">
              ${WEEKDAYS.map(w => `<div class="rc-wd">${w}</div>`).join('')}
              <div class="rc-wd is-wk rc-wd-wk">周汇总</div>
            </div>
            <div class="rc-grid">${weeksHtml}</div>
            <div class="rc-cal-foot">
              <span>单元格展示：复盘次数 · ${BASIS_LABELS[ST.pnlBasis]}盈亏 · 平均胜率（点击任意日期查看当日明细）</span>
              <span class="rc-legend">
                <span>亏</span>
                <i class="rc-lg-sw" style="background:color-mix(in srgb, var(--down) 20%, var(--plane))"></i>
                <i class="rc-lg-sw" style="background:color-mix(in srgb, var(--down) 9%, var(--plane))"></i>
                <i class="rc-lg-sw" style="background:var(--plane)"></i>
                <i class="rc-lg-sw" style="background:color-mix(in srgb, var(--up) 9%, var(--plane))"></i>
                <i class="rc-lg-sw" style="background:color-mix(in srgb, var(--up) 20%, var(--plane))"></i>
                <span>盈</span>
              </span>
            </div>
          </div>
          <aside class="rc-detail" aria-label="当日复盘明细">
            ${renderDetailHtml(catalogMap)}
          </aside>
        </div>
      </section>`;
  }

  function updateSelectedDayInPlace(ymd) {
    ST.selectedYmd = ymd;
    const rootEl = ST.rootEl;
    if (!rootEl || ST.viewMode === 'day') { render(); return; }
    rootEl.querySelectorAll('.rc-cell.is-selected').forEach(c => c.classList.remove('is-selected'));
    if (ymd) {
      rootEl.querySelector(`.rc-cell[data-rc-ymd="${CSS.escape(ymd)}"][data-rc-in="1"]`)?.classList.add('is-selected');
    }
    const detailEl = rootEl.querySelector('.rc-detail');
    if (detailEl) {
      detailEl.innerHTML = renderDetailHtml(readCatalogSymbols());
      detailEl.scrollTop = 0;
    } else {
      render();
    }
  }

  function onClick(e) {
    const t = e.target;
    const actBtn = t.closest('[data-rc-act]');
    if (actBtn) {
      const act = actBtn.dataset.rcAct;
      if (act === 'close') closeReviewCalendar();
      else if (act === 'prev-month') shiftMonth(-1);
      else if (act === 'next-month') shiftMonth(1);
      else if (act === 'prev-day') shiftDay(-1);
      else if (act === 'next-day') shiftDay(1);
      else if (act === 'show-month') {
        ST.viewMode = 'month';
        recompute({ autoSelectDay: !ST.selectedYmd });
        render();
      } else if (act === 'toggle-expand-all') {
        ST.expandAll = !ST.expandAll;
        render();
      } else if (act === 'go-today') {
        const d = new Date();
        ST.year = d.getFullYear();
        ST.month = d.getMonth() + 1;
        ST.selectedYmd = null;
        recompute({ autoSelectDay: true });
        render();
      } else if (act === 'clear-day') {
        updateSelectedDayInPlace(null);
      }
      return;
    }

    const symBtn = t.closest('[data-rc-sym]');
    if (symBtn) {
      ST.symFilter = Core().normalizeTickerSym(symBtn.dataset.rcSym) || 'ALL';
      if (symBtn.dataset.rcSym === 'ALL') ST.symFilter = 'ALL';
      recompute({ autoSelectDay: ST.viewMode !== 'day' && !ST.selectedYmd });
      render();
      return;
    }

    const modeBtn = t.closest('[data-rc-mode]');
    if (modeBtn) {
      ST.modeFilter = modeBtn.dataset.rcMode || 'all';
      savePrefs();
      recompute({ autoSelectDay: ST.viewMode !== 'day' && !ST.selectedYmd });
      render();
      return;
    }

    const basisBtn = t.closest('[data-rc-basis]');
    if (basisBtn) {
      ST.pnlBasis = basisBtn.dataset.rcBasis || 'session';
      savePrefs();
      recompute({ autoSelectDay: false });
      render();
      return;
    }

    const jumpBtn = t.closest('[data-rc-jump-ym]');
    if (jumpBtn) {
      jumpToYm(jumpBtn.dataset.rcJumpYm);
      return;
    }

    const jumpDayBtn = t.closest('[data-rc-jump-day]');
    if (jumpDayBtn) {
      jumpToDate(jumpDayBtn.dataset.rcJumpDay);
      return;
    }

    const cellBtn = t.closest('[data-rc-ymd]');
    if (cellBtn) {
      const ymd = cellBtn.dataset.rcYmd;
      const inM = cellBtn.dataset.rcIn !== '0';
      if (!inM && ymd) {
        const m = /^(\d{4})-(\d{2})-/.exec(ymd);
        if (m) {
          ST.year = Number(m[1]);
          ST.month = Number(m[2]);
          ST.selectedYmd = ymd;
          recompute({ autoSelectDay: false });
          render();
          return;
        }
      }
      updateSelectedDayInPlace(ymd);
      return;
    }

    const curveBtn = t.closest('[data-rc-curve]');
    if (curveBtn) {
      const itemId = curveBtn.dataset.rcCurve;
      const day = ST.selectedYmd ? ST.dataset?.daysByYmd?.[ST.selectedYmd] : null;
      const it = day?.items?.find(x => x.id === itemId);
      if (it?.raw && Array.isArray(it.raw.curve) && it.raw.curve.length >= 2) {
        const cap0 = Number(it.raw.capital0 || it.raw.capital) || 100000;
        root.openEquityCurveModal?.({
          title: `${it.symLabel} ${it.tf} · 局内资金曲线`,
          subtitle: `${it.ymd} ${it.hm} · ${it.cond} · ${fmtExactU(it.pnl)}`,
          mode: 'equity',
          base: cap0,
          xUnit: '步',
          points: it.raw.curve.map((pt, idx) => ({
            x: pt.step ?? idx,
            y: Number(pt.eq) || cap0,
            cf: Number(pt.cf) || Number(pt.eq) || cap0,
            label: `第${pt.step ?? idx}步`,
          })),
        });
      }
      return;
    }

    const auditBtn = t.closest('[data-rc-audit]');
    if (auditBtn) {
      const sid = Number(auditBtn.dataset.rcAudit);
      if (!Number.isFinite(sid)) return;
      const ps = getPracticeStore();
      const launch = async () => {
        const full = ps && typeof ps.getFull === 'function'
          ? ((await ps.getFull(sid)) || readSessions().find(s => String(s?.id) === String(sid)))
          : readSessions().find(s => String(s?.id) === String(sid));
        if (!full) return;
        closeReviewCalendar();
        if (full.mode === 'crypto_intraday') {
          if (root.CryptoDrillUI?.openReviewSession) root.CryptoDrillUI.openReviewSession(full, { openAudit: true });
          else root.LazyFeatures?.ensure?.('cryptoDrill').then(() => root.CryptoDrillUI?.openReviewSession?.(full, { openAudit: true })).catch(() => {});
        } else {
          root.openMainReviewSession?.(full, { openAudit: true });
        }
      };
      launch();
      return;
    }

    const retryBtn = t.closest('[data-rc-retry]');
    if (retryBtn) {
      const sid = Number(retryBtn.dataset.rcRetry);
      if (!Number.isFinite(sid)) return;
      const ps = getPracticeStore();
      const launch = async () => {
        const full = ps && typeof ps.getFull === 'function'
          ? ((await ps.getFull(sid)) || readSessions().find(s => String(s?.id) === String(sid)))
          : readSessions().find(s => String(s?.id) === String(sid));
        if (!full) return;
        closeReviewCalendar();
        if (full.mode === 'crypto_intraday') {
          if (root.CryptoDrillUI?.openReviewSession) root.CryptoDrillUI.openReviewSession(full, { repractice: true });
          else root.LazyFeatures?.ensure?.('cryptoDrill').then(() => root.CryptoDrillUI?.openReviewSession?.(full, { repractice: true })).catch(() => {});
        } else {
          if (root.HomeHub?.isHome?.()) await root.HomeHub.enterWorkspace?.();
          if (typeof root.enterTrainer === 'function') {
            root.enterTrainer({
              repeat: {
                sym: full.sym,
                tf: full.tf,
                startTs: full.startTs,
                steps: full.maxSteps || full.steps,
                capital0: full.capital0 || full.capital,
                id: full.id,
              },
            });
          }
        }
      };
      launch();
      return;
    }

    const curateBtn = t.closest('[data-rc-curate]');
    if (curateBtn) {
      const sid = Number(curateBtn.dataset.rcCurate);
      if (!Number.isFinite(sid)) return;
      closeReviewCalendar();
      if (root.QBankUI?.curateSession) root.QBankUI.curateSession(sid);
      else root.LazyFeatures?.ensure?.('qbank').then(() => root.QBankUI?.curateSession?.(sid)).catch(() => {});
    }
  }

  function onChange(e) {
    const t = e.target;
    if (t.id === 'rcSymSel') {
      ST.symFilter = t.value || 'ALL';
      recompute({ autoSelectDay: ST.viewMode !== 'day' });
      render();
    } else if (t.id === 'rcMonthInput' && t.value) {
      jumpToYm(t.value);
    } else if (t.id === 'rcDateInput' && t.value) {
      jumpToDate(t.value);
    }
  }

  let _rcKeyWired = false;
  function wireKeyHandler() {
    if (_rcKeyWired) return;
    _rcKeyWired = true;
    window.addEventListener('keydown', e => {
      if (!ST.open) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeReviewCalendar();
      } else if (ST.viewMode === 'day' && e.key === 'ArrowLeft') {
        e.preventDefault();
        shiftDay(-1);
      } else if (ST.viewMode === 'day' && e.key === 'ArrowRight') {
        e.preventDefault();
        shiftDay(1);
      }
    });
  }

  function openReviewCalendar(opts = {}) {
    wireKeyHandler();
    let explicitYmd = null;
    let wantsDayOnly = false;
    if (opts && typeof opts === 'object') {
      const symArg = opts.symFilter !== undefined ? opts.symFilter : opts.sym;
      if (symArg != null) ST.symFilter = String(symArg || 'ALL').trim().toUpperCase() || 'ALL';
      if (opts.mode != null && ['all', 'trainer', 'crypto', 'manual'].includes(opts.mode)) ST.modeFilter = opts.mode;
      if (Number.isFinite(Number(opts.year))) ST.year = Number(opts.year);
      if (Number.isFinite(Number(opts.month))) ST.month = Number(opts.month);
      if (opts.ymd) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(opts.ymd));
        if (m) {
          ST.year = Number(m[1]);
          ST.month = Number(m[2]);
          ST.selectedYmd = opts.ymd;
          explicitYmd = opts.ymd;
        }
      }
      wantsDayOnly = !!(opts.dayOnly && explicitYmd);
      if (wantsDayOnly) {
        if (opts.mode == null) ST.modeFilter = 'all';
        if (symArg == null) ST.symFilter = 'ALL';
      }
    }
    const focusSummary = !!(opts && typeof opts === 'object' && opts.focusSummary && !explicitYmd);
    const wasOpen = ST.open;
    ST.open = true;
    ST.viewMode = wantsDayOnly ? 'day' : 'month';
    ST.expandAll = false;
    ST.overCd = !!root.isCryptoDrillOpen?.();
    const el = ensureRoot();
    el.classList.toggle('is-over-cd', ST.overCd);
    if (focusSummary) ST.selectedYmd = null;
    recompute({ autoSelectDay: !explicitYmd && !focusSummary && ST.viewMode !== 'day' });
    if (explicitYmd) ST.selectedYmd = explicitYmd;
    else if (focusSummary) ST.selectedYmd = null;
    render();
    document.getElementById('reviewCalendarBtn')?.classList.add('open');

    if (!root.PracticeGoals && root.LazyFeatures?.ensure) {
      root.LazyFeatures.ensure('goals').then(() => {
        if (ST.open) render();
      }).catch(() => {});
    }

    if (!ST.unsubStore) {
      const ps = getPracticeStore();
      if (ps && typeof ps.onChange === 'function') {
        ST.unsubStore = ps.onChange(() => {
          if (ST.open) {
            recompute({ autoSelectDay: false });
            render();
          }
        });
      }
    }

    if (!wasOpen && root.uiMotion?.openOverlay) {
      root.uiMotion.openOverlay(el);
    } else {
      el.hidden = false;
      el.classList.remove('is-closing');
      el.classList.add('is-open');
    }
    if (document.activeElement && !el.contains(document.activeElement)) {
      document.activeElement.blur?.();
    }
  }

  function closeReviewCalendar() {
    ST.open = false;
    ST.overCd = false;
    document.getElementById('reviewCalendarBtn')?.classList.remove('open');
    if (ST.rootEl) {
      ST.rootEl.classList.remove('is-over-cd');
      if (root.uiMotion?.closeOverlay) root.uiMotion.closeOverlay(ST.rootEl, { duration: 150 });
      else ST.rootEl.hidden = true;
    }
  }

  function toggleReviewCalendar(opts) {
    if (ST.open) closeReviewCalendar();
    else openReviewCalendar(opts);
  }

  root.openReviewCalendar = openReviewCalendar;
  root.closeReviewCalendar = closeReviewCalendar;
  root.toggleReviewCalendar = toggleReviewCalendar;
  root.isReviewCalendarOpen = () => ST.open;
  root.setupReviewCalendar = () => { ensureRoot(); };
})(typeof window !== 'undefined' ? window : globalThis);
