// js/29-drill-entry.js — 1D / 1W 复盘与练习模式独立「精细入场下钻」子模式
// 支持 4H | 15m / 1D | 4H 同屏联动、MACD 副图、浮盈加仓、120 天 4H 背景与纯 4H 步进。
// 懒加载于 feat-drill.bundle.js，首屏 0 KB。严格因果、盲测脱敏、双主题适配。
(function (root) {
  'use strict';

  const C = () => root.DrillCore;
  const B = () => root.DrillJournalBridge;
  const MACD_PREF_KEY = 'chan_drill_macd_v1';
  const readMacdPref = () => { try { return localStorage.getItem(MACD_PREF_KEY) !== '0'; } catch { return true; } };
  const saveMacdPref = on => { try { localStorage.setItem(MACD_PREF_KEY, on ? '1' : '0'); } catch {} };
  const MS = root.MarketShared;
  const esc = MS.esc;
  const isLight = MS.isLightTheme;
  const chartPalette = () => MS.chartPalette(
    { upVol: 'rgba(8,153,129,.30)', downVol: 'rgba(225,29,72,.30)', macdUp: 'rgba(8,153,129,.74)', macdDn: 'rgba(225,29,72,.74)', ma20: '#d97706', ma60: '#2563eb', ma120: '#7c3aed', ref: '#64748b', entry: '#2563eb', stop: '#e11d48', draftStop: '#d97706', add: '#d97706' },
    { upVol: 'rgba(13,159,134,.32)', downVol: 'rgba(239,68,82,.32)', macdUp: 'rgba(13,159,134,.74)', macdDn: 'rgba(239,68,82,.74)', ma20: '#f59e0b', ma60: '#3b82f6', ma120: '#a855f7', ref: '#6b7689', entry: '#60a5fa', stop: '#f87171', draftStop: '#fbbf24', add: '#fbbf24' }
  );
  const calcPrecision = price => MS.calcPrecision(price, 'std');
  const fmtPx = (p, prec) => MS.fmtPx(p, prec, 'std');
  const fmtU = (n, signed = false) => MS.fmtU(n, signed, { digits: 1, trimZero: true });

  const STOP_SPEC = {
    bar:   { key: 'L', label: '本根极值', short: '本根', color: '#f59e0b' },
    swing: { key: 'P', label: '前波段',   short: '波段', color: '#0ea5e9' },
    atr:   { key: 'A', label: '1.5×ATR',  short: 'ATR',  color: '#a855f7' },
  };
  const STOP_ORDER = ['bar', 'swing', 'atr'];
  const CUSTOM_STOP_COLOR = '#f23645';

  const ST = {
    open: false,
    loading: false,
    extending: false,
    switchingMode: false,
    returning: false,
    confirmReturn: false,
    error: '',
    ctx: null,          // getDrillContext()
    data: null,         // DrillCore window state
    tf: '15m',          // 1D: '4H'|'1H'|'15m'; 1W: '1D'|'4H'
    macdOn: readMacdPref(),
    splitOn: false,
    precision: 2,
    maOn: { 20: true, 60: true, 120: true },
    side: '多',
    stopStr: '',
    stopMethod: null,   // null | 'bar' | 'swing' | 'atr' | 'pct' | 'chart' | 'manual'
    showStopTiers: true,
    stops: { bar: null, swing: null, atr: null },
    stopLines: [],      // [{ key, price, color, line }]
    stopFocus: null,    // { min, max } | null
    dragStop: null,
    dragSuppressUntil: 0,
    hostCleanup: null,
    marginStr: '10000',
    levStr: '5',
    riskPct: null,
    riskBaseLev: null,
    selectedTags: new Set(),
    tagsExpanded: false,
    pickingStop: null,  // null | 'draft' | posId
    editStopPid: null,
    editStopStr: '',
    addPosPid: null,
    addCapStr: '',
    addLevStr: '',
    addStopStr: '',
    events: [],         // { kind, tStr, text }
    markers: [],        // { exactT, side, text, color, position, shape }
    openedCount: 0,
    addedCount: 0,
    closedCount: 0,
    stoppedCount: 0,
    abortCtrl: null,
    rootEl: null,
    chart: null,
    candleSeries: null,
    volSeries: null,
    maSeries: {},
    macdSeries: null,   // { hist, diff, dea }
    markersApi: null,
    priceLines: [],
    lastVisibleBars: [],
    barIdxMap: new Map(),
    hoverBar: null,
    secChart: null,
    secCandle: null,
    secVol: null,
    secMa: {},
    secMacd: null,
    secMarkersApi: null,
    secPriceLines: [],
    secBars: [],
    secHoverBar: null,
    syncingCross: false,
    distNodes: null,
    chartGeom: { hostW: 600, hostH: 400, pane0H: 400, rightW: 68 },
    geomRo: null,
    crossRaf: 0,
    pendingCross: null,
  };

  function ensureStyles() {
    if (document.getElementById('drillEntryStyle')) return;
    const st = document.createElement('style');
    st.id = 'drillEntryStyle';
    st.textContent = `
      #drillEntryRoot{position:fixed;inset:0;z-index:205;background:rgba(4,8,14,.76);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:12px}
      #drillEntryRoot[hidden]{display:none}
      .de-modal{width:min(1480px,100%);height:min(900px,100%);background:var(--surface,#0f141d);color:var(--ink,#edf2f9);border:1px solid var(--border-strong,#2d384d);border-radius:14px;display:flex;flex-direction:column;overflow:hidden;box-shadow:var(--shadow,0 20px 60px rgba(0,0,0,.6));font-variant-numeric:tabular-nums}
      .de-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 14px;border-bottom:1px solid var(--border,#1e2635);background:var(--surface-2,#151b26);flex-shrink:0}
      .de-hl,.de-hr{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .de-title{font-weight:700;font-size:14px;display:inline-flex;align-items:center;gap:6px}
      .de-tag{font-size:11px;padding:2px 7px;border-radius:999px;background:var(--mode-trainer-soft,rgba(245,158,11,.14));color:var(--mode-trainer,#f59e0b);border:1px solid var(--mode-trainer-border,rgba(245,158,11,.4));font-weight:600}
      .de-tag.is-replay{background:var(--accent-soft,rgba(59,130,246,.14));color:var(--accent,#3b82f6);border-color:var(--accent-border,rgba(59,130,246,.4))}
      .de-tag.is-week{background:rgba(168,85,247,.14);color:#c084fc;border-color:rgba(168,85,247,.42)}
      :root[data-theme="light"] .de-tag.is-week{color:#7c3aed;background:rgba(124,58,237,.1)}
      .de-seg{display:inline-flex;background:var(--plane,#090c10);border:1px solid var(--border-strong,#2d384d);border-radius:8px;padding:2px;gap:2px}
      .de-seg button{background:transparent;border:none;color:var(--muted,#6d788c);padding:4px 9px;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600;display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
      .de-seg button:hover:not(:disabled){color:var(--ink,#edf2f9);background:var(--hover,rgba(148,163,184,.1))}
      .de-seg button.active{background:var(--accent,#3b82f6);color:#fff}
      .de-seg button.is-dim{opacity:.55}
      .de-seg button:disabled{opacity:.4;cursor:not-allowed}
      .de-seg button kbd{font-size:10px;opacity:.7;font-family:var(--font-mono,monospace)}
      .de-tog{background:var(--plane,#090c10);border:1px solid var(--border-strong,#2d384d);color:var(--ink-2,#aeb9cc);border-radius:7px;padding:4px 8px;font-size:11.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;height:28px}
      .de-tog:hover:not(:disabled){color:var(--ink,#edf2f9);border-color:var(--accent-border,rgba(59,130,246,.45))}
      .de-tog.on{background:var(--accent-soft,rgba(59,130,246,.16));border-color:var(--accent,#3b82f6);color:var(--accent,#3b82f6)}
      .de-tog.is-lite.on{background:var(--mode-trainer-soft,rgba(245,158,11,.15));border-color:var(--mode-trainer,#f59e0b);color:var(--mode-trainer,#f59e0b)}
      .de-tog:disabled{opacity:.4;cursor:not-allowed}
      .de-tog kbd{font-size:9.5px;opacity:.65;font-family:var(--font-mono,monospace)}
      .de-clock{font-size:12px;font-weight:600;padding:4px 9px;border-radius:7px;background:var(--plane,#090c10);border:1px solid var(--border,#1e2635);color:var(--ink-2,#aeb9cc);white-space:nowrap}
      .de-clock.is-fwd{border-color:var(--accent-border,rgba(59,130,246,.42));color:var(--accent,#3b82f6)}
      .de-banner{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:7px 14px;font-size:12px;background:var(--mode-trainer-soft,rgba(245,158,11,.14));border-bottom:1px solid var(--mode-trainer-border,rgba(245,158,11,.4));color:var(--ink,#edf2f9);flex-shrink:0}
      .de-banner.is-info{background:var(--accent-soft,rgba(59,130,246,.12));border-bottom-color:var(--accent-border,rgba(59,130,246,.35))}
      .de-banner-acts{display:flex;gap:6px;align-items:center}
      .de-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 340px;overflow:hidden}
      .de-chart-wrap{position:relative;min-width:0;min-height:0;background:var(--plane,#090c10);display:flex;flex-direction:column}
      .de-charts{flex:1;min-height:0;min-width:0;display:grid;grid-template-columns:minmax(0,1fr)}
      .de-charts.is-split{grid-template-columns:minmax(0,1fr) minmax(0,1.08fr)}
      .de-pane{position:relative;min-width:0;min-height:0;display:flex;flex-direction:column}
      .de-pane-sec{border-right:1px solid var(--border-strong,#2d384d)}
      .de-pane-sec[hidden],.de-pane-badge[hidden],.de-pick-tip[hidden],.de-state-mask[hidden],.de-add-box[hidden]{display:none}
      .de-pane-main.is-picking{cursor:crosshair}
      .de-chart-host{flex:1;min-height:0;width:100%}
      .de-hud{position:absolute;top:8px;left:10px;right:72px;z-index:4;pointer-events:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11.5px;color:var(--ink-2,#aeb9cc)}
      .de-charts.is-split .de-hud{right:72px;font-size:11px}
      .de-hud-box{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;padding:3px 8px;border-radius:7px;background:color-mix(in srgb,var(--surface,#0f141d) 86%,transparent);backdrop-filter:blur(6px);border:1px solid var(--border,#1e2635);pointer-events:auto}
      .de-hud-tf{font-size:10.5px;font-weight:700;padding:1px 5px;border-radius:4px;background:var(--panel,#1b2230);border:1px solid var(--border-strong,#2d384d);color:var(--ink,#edf2f9);white-space:nowrap}
      .de-hud-tf.is-main{background:var(--accent-soft,rgba(59,130,246,.16));border-color:var(--accent-border,rgba(59,130,246,.45));color:var(--accent,#3b82f6)}
      .de-forming{font-size:10.5px;padding:0 5px;border-radius:4px;background:var(--mode-trainer-soft,rgba(245,158,11,.16));color:var(--mode-trainer,#f59e0b);font-weight:600}
      .de-ma-btn{background:transparent;border:none;font-size:11px;font-weight:600;cursor:pointer;padding:1px 4px;border-radius:4px;opacity:.45}
      .de-ma-btn.on{opacity:1}
      .de-pick-tip{position:absolute;bottom:34px;left:50%;transform:translateX(-50%);z-index:5;padding:5px 12px;border-radius:999px;background:var(--mode-trainer,#f59e0b);color:#0b0e14;font-size:12px;font-weight:700;box-shadow:0 6px 18px rgba(0,0,0,.35);display:inline-flex;align-items:center;gap:8px}
      .de-pick-tip button{background:rgba(0,0,0,.18);border:none;color:#0b0e14;font-weight:700;padding:1px 7px;border-radius:999px;cursor:pointer;font-size:11px}
      .de-state-mask{position:absolute;inset:0;z-index:8;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:color-mix(in srgb,var(--plane,#090c10) 90%,transparent);color:var(--ink,#edf2f9);padding:20px;text-align:center}
      #drillDistTag{z-index:5}
      #drillChartHost.de-line-hover,#drillChartHost.de-line-hover canvas,#drillChartHost.de-stop-dragging,#drillChartHost.de-stop-dragging canvas{cursor:ns-resize!important}
      .de-state-mask p{margin:0;max-width:420px;font-size:13px;color:var(--ink-2,#aeb9cc)}
      .de-side{border-left:1px solid var(--border,#1e2635);background:var(--surface,#0f141d);overflow:auto;padding:10px 12px 16px;display:flex;flex-direction:column;gap:10px;min-height:0}
      .de-acct{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;background:var(--surface-2,#151b26);border:1px solid var(--border,#1e2635);border-radius:9px;padding:7px 9px}
      .de-acct div{display:grid;gap:1px;min-width:0}
      .de-acct small{font-size:10.5px;color:var(--muted,#6d788c)}
      .de-acct b{font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .de-card{background:var(--surface-2,#151b26);border:1px solid var(--border,#1e2635);border-radius:10px;padding:10px 11px;display:flex;flex-direction:column;gap:8px}
      .de-card-h{display:flex;align-items:center;justify-content:space-between;font-size:12.5px;font-weight:700}
      .de-side-seg{display:grid;grid-template-columns:1fr 1fr;gap:4px;background:var(--plane,#090c10);border:1px solid var(--border,#1e2635);border-radius:8px;padding:2px}
      .de-side-seg button{border:none;border-radius:6px;padding:6px;font-size:12.5px;font-weight:700;cursor:pointer;background:transparent;color:var(--muted,#6d788c)}
      .de-side-seg button.long.active{background:var(--up,#0d9f86);color:#fff}
      .de-side-seg button.short.active{background:var(--down,#ef4452);color:#fff}
      .de-field{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--ink-2,#aeb9cc)}
      .de-field-row{display:flex;align-items:center;justify-content:space-between;gap:6px}
      .de-inp-wrap{display:flex;gap:5px;align-items:center}
      .de-inp{width:100%;min-width:0;height:30px;padding:0 8px;border-radius:7px;background:var(--plane,#090c10);color:var(--ink,#edf2f9);border:1px solid var(--border-strong,#2d384d);font:inherit;font-size:12.5px}
      .de-inp:focus{outline:none;border-color:var(--accent,#3b82f6)}
      .de-inp[readonly]{opacity:.8;cursor:default}
      .de-grid2{display:grid;grid-template-columns:1fr 1fr;gap:7px}
      .de-chips{display:flex;gap:4px;flex-wrap:wrap}
      .de-chip{background:var(--panel,#1b2230);border:1px solid var(--border,#1e2635);color:var(--ink-2,#aeb9cc);border-radius:6px;padding:2px 7px;font-size:11px;cursor:pointer}
      .de-chip:hover{border-color:var(--accent-border,rgba(59,130,246,.42));color:var(--ink,#edf2f9)}
      .de-chip.on{background:var(--accent-soft,rgba(59,130,246,.16));border-color:var(--accent,#3b82f6);color:var(--accent,#3b82f6);font-weight:600}
      .de-risk-chip.on{background:color-mix(in srgb,var(--warn,#f59e0b) 18%,transparent);border-color:var(--warn,#f59e0b);color:var(--warn,#f59e0b);font-weight:700}
      .de-stop-tiers{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px}
      .de-stop-tiers button{display:inline-flex;align-items:center;justify-content:center;gap:3px;min-width:0;height:27px;padding:0 4px;border-radius:6px;border:1px solid var(--border,#1e2635);background:var(--panel,#1b2230);color:var(--ink-2,#aeb9cc);font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap}
      .de-stop-tiers button:hover:not(:disabled){border-color:var(--stop-col);color:var(--ink,#edf2f9)}
      .de-stop-tiers button .de-sdot{width:6px;height:6px;border-radius:50%;flex:0 0 auto;border:1.5px dashed var(--stop-col);opacity:.9}
      .de-stop-tiers button .de-spct{font-style:normal;font-size:10px;opacity:.78;font-family:var(--font-mono,monospace)}
      .de-stop-tiers button kbd{font-size:9.5px;opacity:.62;font-family:var(--font-mono,monospace)}
      .de-stop-tiers button.active{color:var(--stop-col);background:color-mix(in srgb,var(--stop-col) 15%,transparent);border-color:color-mix(in srgb,var(--stop-col) 72%,transparent)}
      .de-stop-tiers button.active .de-sdot{border-style:solid;background:var(--stop-col);opacity:1;box-shadow:0 0 5px color-mix(in srgb,var(--stop-col) 60%,transparent)}
      .de-stop-tiers button:disabled{opacity:.35;cursor:not-allowed}
      .de-risk{background:var(--plane,#090c10);border:1px solid var(--border,#1e2635);border-radius:8px;padding:7px 9px;font-size:11.5px;display:grid;grid-template-columns:1fr 1fr;gap:4px 8px}
      .de-risk span{color:var(--muted,#6d788c)}
      .de-risk b{text-align:right}
      .de-fric{grid-column:1/-1;border-top:1px dashed var(--border,#1e2635);padding-top:4px;margin-top:2px;font-size:11px;color:var(--muted,#6d788c);display:flex;justify-content:space-between;gap:6px}
      .de-fric.is-high{color:var(--mode-trainer,#f59e0b);font-weight:600}
      .de-submit{width:100%;height:34px;border:none;border-radius:8px;font-size:13px;font-weight:700;cursor:pointer;color:#fff}
      .de-submit.long{background:var(--up,#0d9f86)}
      .de-submit.short{background:var(--down,#ef4452)}
      .de-submit:disabled{opacity:.45;cursor:default}
      .de-note{font-size:11px;color:var(--muted,#6d788c);line-height:1.45}
      .de-pos{background:var(--plane,#090c10);border:1px solid var(--border,#1e2635);border-radius:8px;padding:8px 9px;display:flex;flex-direction:column;gap:5px;font-size:11.5px}
      .de-pos-h{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
      .de-pos-acts{display:flex;gap:4px;flex-wrap:wrap}
      .de-pos-acts .btn{padding:2px 6.5px;font-size:11px;height:24px}
      .de-pos-acts .btn:disabled{opacity:.4;cursor:not-allowed}
      .de-add-box{margin-top:2px;padding:7px 8px;border-radius:7px;background:var(--surface-2,#151b26);border:1px solid var(--accent-border,rgba(59,130,246,.36));display:flex;flex-direction:column;gap:6px}
      .de-add-box .de-inp{height:27px;font-size:12px}
      .de-add-box .de-inp-wrap .de-chip{white-space:nowrap;flex-shrink:0;height:27px;padding:0 8px}
      .de-add-prev{font-size:10.5px;color:var(--ink-2,#aeb9cc);display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap}
      .de-log{display:flex;flex-direction:column;gap:4px;max-height:120px;overflow:auto;font-size:11px;color:var(--ink-2,#aeb9cc)}
      .de-log-row{display:flex;gap:6px;line-height:1.4}
      .de-log-row .t{color:var(--muted,#6d788c);white-space:nowrap}
      .de-log-row.stop{color:var(--down,#ef4452)}
      .de-log-row.open{color:var(--accent,#3b82f6)}
      .de-log-row.add{color:var(--mode-trainer,#f59e0b)}
      .de-log-row.close{color:var(--up,#0d9f86)}
      .de-tags-wrap{display:flex;flex-wrap:wrap;gap:4px;max-height:110px;overflow:auto;padding-top:4px}
      .de-up{color:var(--up,#0d9f86)}.de-down{color:var(--down,#ef4452)}
      :root[data-theme="light"] #drillEntryRoot{background:rgba(15,23,42,.38)}
      :root[data-theme="light"] .de-pick-tip{color:#fff}
      :root[data-theme="light"] .de-pick-tip button{color:#fff;background:rgba(0,0,0,.22)}
      @media(max-width:960px){
        #drillEntryRoot{padding:0}
        .de-modal{border-radius:0;border:0;height:100dvh;max-height:100dvh}
        .de-body{grid-template-columns:1fr;grid-template-rows:minmax(260px,46vh) minmax(0,1fr)}
        .de-side{border-left:none;border-top:1px solid var(--border,#1e2635)}
        .de-head{padding:7px 10px;gap:5px}
        .de-title span.de-title-txt,.de-seg button kbd,.de-tog kbd,.de-stop-tiers button kbd,.de-hide-mob{display:none!important}
        .de-charts.is-split{grid-template-columns:minmax(0,1fr)}
        .de-pane-sec{display:none!important}
        .de-clock{font-size:11px;padding:3px 7px}
        .de-tog{font-size:11px;padding:3px 6px;height:25px}
      }
    `;
    document.head.appendChild(st);
  }

  function ensureRoot() {
    if (ST.rootEl) return ST.rootEl;
    ensureStyles();
    let el = document.getElementById('drillEntryRoot');
    if (!el) {
      el = document.createElement('div');
      el.id = 'drillEntryRoot';
      el.hidden = true;
      document.body.appendChild(el);
    }
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', '精细入场下钻');
    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    el.addEventListener('keydown', onKeydown);
    ST.rootEl = el;
    return el;
  }

  const isWeekly = () => (ST.data?.parentTf || ST.ctx?.parentTf) === '1W';
  const isH4Only = () => !!(ST.data?.h4Only || isWeekly());
  const availTfs = () => isWeekly() ? C().TIMEFRAMES_1W : C().TIMEFRAMES;
  const canSplit = () => window.innerWidth > 960;
  const secTf = () => isWeekly() ? '1D' : '4H';
  const activeStepSec = () => isH4Only() ? C().H4_SEC : C().M15_SEC;
  const parentWord = () => isWeekly() ? '周线' : '日线';
  const baseTag = () => isWeekly() ? 'W0收' : 'D0收';
  const isBlind = () => ST.ctx?.blind !== false;
  function unitWord() {
    if (isWeekly()) return '周';
    return (!isBlind() && ST.data && ST.data.kind !== 'crypto') ? '日' : '天';
  }
  function remainText(plan) {
    if (!plan.needFinishPartialDay) return '';
    return isH4Only() ? ` · 余 ${plan.remainSteps} 根 4H` : ` · 余 ${plan.remainM15} 根`;
  }
  function formatLegTfs(pos) {
    const def = isWeekly() ? '1W' : '1D';
    const legs = Array.isArray(pos?.entries) && pos.entries.length
      ? pos.entries.map(e => e.entry_tf || pos.entry_tf || def)
      : [pos?.entry_tf || def];
    if (legs.length === 1) return legs[0];
    if (legs.length <= 3) return legs.join('+');
    return `${legs[0]}+${legs[legs.length - 1]} · ${legs.length}笔`;
  }
  function previewAddAvg(pos, cap, lev, px) {
    const entries = Array.isArray(pos?.entries) ? pos.entries : [];
    let nv = 0;
    let dn = 0;
    for (const e of entries) {
      const n = e.capital * e.leverage;
      nv += e.price * n;
      dn += n;
    }
    if (Number.isFinite(cap) && cap > 0 && Number.isFinite(lev) && lev > 0 && Number.isFinite(px) && px > 0) {
      nv += px * cap * lev;
      dn += cap * lev;
    }
    return { avg: dn > 0 ? nv / dn : 0, notional: dn };
  }
  function latestStateBar() {
    if (!ST.data) return { bar: null, stepSec: C().M15_SEC };
    return C().latestRevealedFromState(ST.data);
  }
  function currentPrice() {
    const r = latestStateBar();
    return r.bar ? r.bar.close : (ST.ctx?.refDayClose || 0);
  }
  function currentPlan() {
    if (!ST.data) return { daysAdvanced: 0, targetDayEnd: 0, needFinishPartialDay: false, remainM15: 0, remainSteps: 0 };
    return C().computeReturnPlan(ST.data.baseDayEnd, ST.data.cursorEndSec, ST.data.sessions, activeStepSec());
  }
  function sessionForBar(barTimeSec, stepSec) {
    return C().sessionForBarTime(barTimeSec, ST.data?.sessions, ST.data?.baseDayOpen, ST.data?.baseDayEnd, stepSec || activeStepSec());
  }
  function fmtAxisLabel(tsSec, compact = false) {
    if (!ST.data) return '';
    return isBlind()
      ? C().formatBlindLabel(tsSec, ST.data.baseDayOpen, compact)
      : C().formatRealLabel(tsSec, ST.data.session || 'utc24', compact);
  }
  function fmtStatus(tsSec) {
    if (!ST.data) return '';
    return C().formatCursorStatus(tsSec ?? ST.data.cursorEndSec, ST.data.baseDayOpen, ST.data.baseDayEnd, {
      blind: isBlind(), session: ST.data.session || 'utc24', sessions: ST.data.sessions || null, parentTf: ST.data.parentTf || '1D',
    });
  }
  function currentParentStep() {
    if (!ST.ctx || !ST.data) return 0;
    const r = latestStateBar();
    const s = r.bar ? sessionForBar(r.bar.time, r.stepSec) : { step: currentPlan().daysAdvanced };
    return ST.ctx.step + s.step;
  }

  const findBarAtOrBefore = MS.findBarAtOrBefore;
  const findBarInBucket = MS.findBarInBucket;

  function logEvent(kind, text, tsSec) {
    const tStr = ST.data ? fmtStatus(tsSec ?? ST.data.cursorEndSec) : '';
    ST.events.unshift({ kind, tStr, text });
    if (ST.events.length > 30) ST.events.length = 30;
  }

  const hideDistTag = () => MS.hideDistTag(document.getElementById('drillDistTag'));
  const ensureDistNodes = dist => MS.ensureDistNodes(ST, dist);

  function refreshChartGeom() {
    const host = document.getElementById('drillChartHost');
    if (!host) return;
    const rc = host.getBoundingClientRect();
    const hostH = rc.height || 400;
    ST.chartGeom.hostW = rc.width || 600;
    ST.chartGeom.hostH = hostH;
    let p0h = hostH;
    try {
      const p0 = ST.chart?.panes?.()?.[0];
      const h = p0?.getHeight?.();
      if (Number.isFinite(h) && h > 40) p0h = h;
    } catch {}
    ST.chartGeom.pane0H = Math.min(hostH, p0h);
    try {
      const rw = ST.chart?.priceScale?.('right')?.width?.();
      if (rw && Number.isFinite(rw)) ST.chartGeom.rightW = Math.max(54, rw);
    } catch {}
  }

  function syncCrossToSec(timeSec) {
    if (ST.syncingCross || !ST.splitOn || !ST.secChart || !ST.secCandle || !ST.secBars.length) return;
    ST.syncingCross = true;
    try {
      if (timeSec == null) {
        ST.secChart.clearCrosshairPosition?.();
        if (ST.secHoverBar !== null) { ST.secHoverBar = null; renderSecHud(); }
      } else {
        const b = findBarAtOrBefore(ST.secBars, Number(timeSec));
        if (b) {
          ST.secChart.setCrosshairPosition?.(b.close, b.time, ST.secCandle);
          if (ST.secHoverBar !== b) { ST.secHoverBar = b; renderSecHud(); }
        } else {
          ST.secChart.clearCrosshairPosition?.();
        }
      }
    } catch {} finally {
      ST.syncingCross = false;
    }
  }

  function flushCrosshair() {
    ST.crossRaf = 0;
    const param = ST.pendingCross;
    ST.pendingCross = null;
    const host = document.getElementById('drillChartHost');
    if (!param || !ST.candleSeries || !ST.lastVisibleBars.length) {
      if (ST.hoverBar !== null) { ST.hoverBar = null; renderHud(); }
      hideDistTag();
      host?.classList.remove('de-line-hover');
      syncCrossToSec(null);
      return;
    }
    const prevHover = ST.hoverBar;
    if (!param.time || !param.seriesData) {
      ST.hoverBar = null;
      syncCrossToSec(null);
    } else {
      const d = param.seriesData.get(ST.candleSeries);
      const tKey = d ? d.time : param.time;
      const idx = tKey != null ? ST.barIdxMap.get(tKey) : undefined;
      ST.hoverBar = idx != null ? ST.lastVisibleBars[idx] : null;
      syncCrossToSec(tKey);
    }
    if (ST.hoverBar !== prevHover) renderHud();

    const pt = param.point;
    const refPx = currentPrice();
    const p0H = ST.chartGeom.pane0H || ST.chartGeom.hostH;
    const inPane = !!(pt && pt.x >= 0 && pt.y >= 0 && pt.y <= p0H && (param.paneIndex == null || param.paneIndex === 0));
    if (host) {
      const hoverHit = !ST.pickingStop && !ST.dragStop && inPane && hitStopLine(pt.y, 9) != null;
      host.classList.toggle('de-line-hover', hoverHit);
    }
    const dist = document.getElementById('drillDistTag');
    if (!dist || !inPane || !(refPx > 0) || ST.dragStop || ST.loading) {
      hideDistTag();
      return;
    }
    const px = ST.candleSeries.coordinateToPrice(pt.y);
    if (!Number.isFinite(px)) { hideDistTag(); return; }
    const dp = px - refPx;
    const pp = (dp / refPx) * 100;
    const idx = param.time != null ? ST.barIdxMap.get(param.time) : undefined;
    const nb = idx != null ? Math.max(0, ST.lastVisibleBars.length - 1 - idx) : 0;
    const col = dp >= 0 ? 'var(--up)' : 'var(--down)';
    const dn = ensureDistNodes(dist);
    dn.pp.textContent = (pp >= 0 ? '+' : '') + pp.toFixed(2) + '%';
    dn.pp.style.color = col;
    dn.dp.textContent = (dp >= 0 ? '+' : '') + dp.toFixed(ST.precision);
    dn.dp.style.color = col;
    dn.nb.textContent = nb > 0 ? `${nb}根` : '';
    dn.nb.style.display = nb > 0 ? '' : 'none';
    const wStr = Math.max(52, Math.round(ST.chartGeom.rightW) - 2) + 'px';
    if (dist.style.width !== wStr) dist.style.width = wStr;
    const tagH = nb > 0 ? 44 : 32;
    const top = (pt.y > p0H - tagH - 18)
      ? Math.max(4, pt.y - tagH - 13)
      : (pt.y + 13);
    dist.style.top = Math.round(top) + 'px';
    if (dist.style.display !== 'block') dist.style.display = 'block';
  }

  function snapStopPx(raw, isShort, entryPx) {
    if (!Number.isFinite(raw) || raw <= 0 || !(entryPx > 0)) return null;
    if (isShort ? raw <= entryPx : raw >= entryPx) return null;
    const step = Math.pow(10, -ST.precision);
    const snapped = isShort ? Math.ceil(raw / step) * step : Math.floor(raw / step) * step;
    const v = +snapped.toFixed(ST.precision);
    if (v <= 0 || (isShort ? v <= entryPx : v >= entryPx)) return +raw.toPrecision(8);
    return v;
  }

  function applyLinkedRiskSizing({ notify = false } = {}) {
    if (ST.riskPct == null || !MS?.calcStopRiskSizing) return null;
    const px = currentPrice();
    const sp = parseFloat(ST.stopStr);
    const eq = B()?.getEquity?.(px) || 0;
    const bal = B()?.getBalance?.() || 0;
    const curLev = ST.riskBaseLev ?? Math.min(50, Math.max(1, parseFloat(ST.levStr) || 1));
    const sz = MS.calcStopRiskSizing({
      equity: eq, availMargin: bal, riskPct: ST.riskPct,
      entry: px, stop: sp, side: ST.side,
      currentLeverage: curLev, maxLeverage: 50, minMargin: 1, marginDecimals: 0,
    });
    if (!sz.valid) {
      if (notify) root.showToast?.(`⚠ ${sz.error}`, 'warn', 2000);
      return sz;
    }
    let extra = '';
    const riskCapEl = document.getElementById('jRiskCap');
    if (riskCapEl && Number(riskCapEl.value) > 0 && Number(riskCapEl.value) < ST.riskPct) {
      riskCapEl.value = '0';
      extra = '已切为手动首仓上限';
    }
    ST.marginStr = String(sz.margin);
    ST.levStr = String(sz.leverage);
    if (notify) root.showToast?.(MS.formatStopRiskToast(sz, extra), sz.cappedByAvail ? 'warn' : 'ok', 2400);
    return sz;
  }

  function recomputeStops({ sideFlipped = false } = {}) {
    const px = currentPrice();
    const isShort = ST.side === '空';
    const out = { bar: null, swing: null, atr: null };
    if (root.QuickCore?.stops && ST.lastVisibleBars.length && px > 0) {
      const tuples = ST.lastVisibleBars.map(b => [b.time, b.open, b.high, b.low, b.close, b.volume || 0]);
      const raw = root.QuickCore.stops(tuples, ST.side, px);
      for (const m of STOP_ORDER) out[m] = snapStopPx(raw[m], isShort, px);
    }
    ST.stops = out;
    if (ST.stopMethod && STOP_SPEC[ST.stopMethod]) {
      const next = out[ST.stopMethod];
      if (next != null) {
        ST.stopStr = String(next);
      } else {
        ST.stopStr = '';
        ST.stopMethod = null;
      }
    } else if (sideFlipped && ST.stopStr.trim()) {
      const cur = parseFloat(ST.stopStr);
      if (Number.isFinite(cur) && px > 0 && (isShort ? cur <= px : cur >= px)) {
        ST.stopStr = '';
        ST.stopMethod = null;
      }
    }
    if (ST.riskPct != null) applyLinkedRiskSizing();
  }

  function selectStopTier(method, notify = false) {
    const spec = STOP_SPEC[method];
    if (!spec) return false;
    const px = ST.stops[method];
    if (px == null) {
      if (notify) root.showToast?.(`⚠ ${spec.label}止损在当前 K 线不可用`, 'warn', 1800);
      return false;
    }
    ST.stopMethod = method;
    ST.stopStr = String(px);
    ST.pickingStop = null;
    if (ST.riskPct != null) applyLinkedRiskSizing();
    renderPickBanner();
    renderPriceLines({ updateFocus: true });
    renderSide();
    if (notify) root.showToast?.(`✓ 已选${spec.label}止损 ${fmtPx(px, ST.precision)}`, 'info', 1400);
    return true;
  }

  function hitStopLine(localY, tol = 9) {
    if (!ST.candleSeries || !Number.isFinite(localY)) return null;
    let best = null;
    let bestD = tol + 0.0001;
    const draft = parseFloat(ST.stopStr);
    if (Number.isFinite(draft) && draft > 0) {
      const py = ST.candleSeries.priceToCoordinate(draft);
      if (py != null) {
        const d = Math.abs(py - localY);
        if (d <= tol && d < bestD) { bestD = d; best = ST.stopMethod || 'manual'; }
      }
    }
    if (ST.showStopTiers) {
      for (const m of STOP_ORDER) {
        const px = ST.stops[m];
        if (px == null) continue;
        const py = ST.candleSeries.priceToCoordinate(px);
        if (py == null) continue;
        const d = Math.abs(py - localY);
        if (d <= tol && d < bestD) { bestD = d; best = m; }
      }
    }
    return best;
  }

  function computeDrillStopFocus(entry, selectedStop) {
    if (!(entry > 0)) return null;
    const pts = [entry];
    if (Number.isFinite(selectedStop) && selectedStop > 0 && Math.abs(selectedStop - entry) / entry <= 0.25) {
      pts.push(selectedStop);
    }
    if (ST.showStopTiers) {
      for (const m of STOP_ORDER) {
        const s = ST.stops[m];
        if (Number.isFinite(s) && s > 0 && Math.abs(s - entry) / entry <= 0.12) pts.push(s);
      }
    }
    if (pts.length < 2) return null;
    const mn = Math.min(...pts);
    const mx = Math.max(...pts);
    const pad = Math.max((mx - mn) * 0.12, entry * 0.0012);
    return { min: Math.max(1e-12, mn - pad), max: mx + pad };
  }

  function applyStopFocus(entry, selectedStop, autoScaleNow = false) {
    if (!ST.candleSeries) return;
    ST.stopFocus = computeDrillStopFocus(entry, selectedStop);
    try {
      ST.candleSeries.applyOptions({
        autoscaleInfoProvider: ST.stopFocus
          ? (baseImpl) => {
              const base = typeof baseImpl === 'function' ? baseImpl() : null;
              if (!ST.stopFocus) return base;
              if (!base || !base.priceRange) return { priceRange: { minValue: ST.stopFocus.min, maxValue: ST.stopFocus.max } };
              return {
                ...base,
                priceRange: {
                  minValue: Math.min(base.priceRange.minValue, ST.stopFocus.min),
                  maxValue: Math.max(base.priceRange.maxValue, ST.stopFocus.max),
                },
              };
            }
          : undefined,
      });
      if (autoScaleNow && ST.stopFocus) {
        ST.candleSeries.priceScale().applyOptions({ autoScale: true });
      }
    } catch {}
  }

  function bindHostDrag(host) {
    if (!host) return null;
    const onDown = e => {
      if (!ST.open || !ST.data || ST.loading || ST.returning || ST.pickingStop || !ST.candleSeries) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const rc = host.getBoundingClientRect();
      const localY = e.clientY - rc.top;
      const p0H = ST.chartGeom.pane0H || rc.height;
      if (localY < 0 || localY > p0H) return;
      const tol = e.pointerType === 'touch' ? 16 : 10;
      const hit = hitStopLine(localY, tol);
      if (!hit) return;
      const entry = currentPrice();
      if (!(entry > 0)) return;
      e.preventDefault();
      e.stopPropagation();
      const liveEntry = ST.stopLines.find(l => l.key === hit);
      const initPx = STOP_SPEC[hit] ? (ST.stops[hit] ?? entry) : (parseFloat(ST.stopStr) || entry);
      ST.dragStop = { id: e.pointerId, hit, entry, startY: e.clientY, moved: false, price: initPx, liveLine: liveEntry?.line || null };
      hideDistTag();
      host.classList.add('de-stop-dragging');
      try { ST.chart?.applyOptions({ handleScroll: false, handleScale: false }); } catch {}
      try { host.setPointerCapture(e.pointerId); } catch {}
    };
    const onMove = e => {
      const d = ST.dragStop;
      if (!d || e.pointerId !== d.id || !ST.candleSeries) return;
      const rc = host.getBoundingClientRect();
      const p0H = ST.chartGeom.pane0H || rc.height;
      const localY = Math.max(8, Math.min(p0H - 8, e.clientY - rc.top));
      if (Math.abs(e.clientY - d.startY) >= 4) d.moved = true;
      if (!d.moved) return;
      const rawPx = ST.candleSeries.coordinateToPrice(localY);
      if (!Number.isFinite(rawPx) || rawPx <= 0) return;
      const snapped = +rawPx.toFixed(ST.precision);
      d.price = snapped;
      const isShort = ST.side === '空';
      const valid = isShort ? snapped > d.entry : snapped < d.entry;
      try {
        if (d.liveLine) {
          d.liveLine.applyOptions({
            price: snapped,
            color: valid ? CUSTOM_STOP_COLOR : '#94a3b8',
            lineWidth: 2,
            lineStyle: 0,
            title: '↕ 止损·拖拽',
          });
        }
      } catch {}
      const badge = document.getElementById('drillDragBadge');
      if (badge) {
        const pct = ((snapped / d.entry) - 1) * 100;
        if (!valid) {
          badge.textContent = `⚠ 止损须在${isShort ? '上方' : '下方'}`;
        } else if (ST.riskPct != null && MS?.calcStopRiskSizing) {
          const eq = B()?.getEquity?.(d.entry) || 0;
          const bal = B()?.getBalance?.() || 0;
          const sz = MS.calcStopRiskSizing({
            equity: eq, availMargin: bal, riskPct: ST.riskPct,
            entry: d.entry, stop: snapped, side: ST.side,
            currentLeverage: ST.riskBaseLev ?? Math.min(50, Math.max(1, parseFloat(ST.levStr) || 1)),
            maxLeverage: 50, minMargin: 1, marginDecimals: 0,
          });
          badge.textContent = sz.valid
            ? `↕ 止损 ${fmtPx(snapped, ST.precision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% · 仓 ${MS.fmtCompactMargin(sz.margin)} · ${sz.leverage}x · 亏 ${Math.round(sz.actualLossU)}U)`
            : `↕ 止损 ${fmtPx(snapped, ST.precision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
        } else {
          const margin = Math.max(0, parseFloat(ST.marginStr) || 0);
          const lev = Math.min(50, Math.max(1, parseFloat(ST.levStr) || 1));
          const risk = margin > 0 ? margin * lev * Math.abs(d.entry - snapped) / d.entry : null;
          badge.textContent = `↕ 止损 ${fmtPx(snapped, ST.precision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%${risk != null ? ` · 亏 ${risk.toFixed(0)}U` : ''})`;
        }
        badge.style.right = (Math.max(54, Math.round(ST.chartGeom.rightW)) + 8) + 'px';
        badge.style.top = Math.round(Math.max(8, Math.min(rc.height - 32, localY - 14))) + 'px';
        badge.hidden = false;
      }
    };
    const onEnd = e => {
      const d = ST.dragStop;
      if (!d || (e.pointerId != null && e.pointerId !== d.id)) return;
      ST.dragStop = null;
      host.classList.remove('de-stop-dragging');
      try { ST.chart?.applyOptions({ handleScroll: true, handleScale: true }); } catch {}
      const badge = document.getElementById('drillDragBadge');
      if (badge) badge.hidden = true;
      ST.dragSuppressUntil = Date.now() + 260;
      if (!d.moved) {
        if (STOP_SPEC[d.hit]) selectStopTier(d.hit, false);
        return;
      }
      const isShort = ST.side === '空';
      const valid = isShort ? d.price > d.entry : d.price < d.entry;
      if (!valid) {
        root.showToast?.(`⚠ ${ST.side}单止损须位于现价 ${fmtPx(d.entry, ST.precision)} 的${isShort ? '上方' : '下方'}`, 'warn', 2000);
        renderPriceLines();
        return;
      }
      ST.stopStr = String(d.price);
      ST.stopMethod = 'chart';
      if (ST.riskPct != null) applyLinkedRiskSizing();
      renderPriceLines({ updateFocus: true });
      renderSide();
    };
    const onLeave = () => {
      if (!ST.dragStop) {
        hideDistTag();
        host.classList.remove('de-line-hover');
      }
    };
    host.addEventListener('pointerdown', onDown, true);
    host.addEventListener('pointermove', onMove);
    host.addEventListener('pointerup', onEnd);
    host.addEventListener('pointercancel', onEnd);
    host.addEventListener('mouseleave', onLeave);
    return () => {
      host.removeEventListener('pointerdown', onDown, true);
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerup', onEnd);
      host.removeEventListener('pointercancel', onEnd);
      host.removeEventListener('mouseleave', onLeave);
    };
  }

  const applyMacdLayout = (chart, bundle, on) => MS.applyMacdLayout(chart, bundle, on, {
    mainStretch: 3.5, subStretch: 1.15, scaleMargins: { top: 0.2, bottom: 0.12 },
  });

  function setMacdData(bundle, bars, pal) {
    if (!bundle) return;
    if (!ST.macdOn || !Array.isArray(bars) || !bars.length) {
      try { bundle.hist.setData([]); bundle.diff.setData([]); bundle.dea.setData([]); } catch {}
      return;
    }
    const md = C().computeMacd(bars);
    bundle.hist.setData(md.hist.map(h => ({ time: h.time, value: h.value, color: h.value >= 0 ? pal.macdUp : pal.macdDn })));
    bundle.diff.setData(md.diff);
    bundle.dea.setData(md.dea);
  }

  function destroySecChart() {
    ST.secPriceLines = [];
    ST.secMarkersApi = null;
    ST.secMa = {};
    ST.secMacd = null;
    ST.secCandle = null;
    ST.secVol = null;
    ST.secBars = [];
    ST.secHoverBar = null;
    if (ST.secChart) {
      try { ST.secChart.remove(); } catch {}
      ST.secChart = null;
    }
  }

  function updateSplitDom() {
    const active = !!(ST.splitOn && canSplit());
    const box = document.getElementById('drillCharts');
    const secPane = document.getElementById('drillSecPane');
    const mainBadge = document.getElementById('drillMainBadge');
    const secBadge = document.getElementById('drillSecBadge');
    if (box) box.classList.toggle('is-split', active);
    if (secPane) secPane.hidden = !active;
    if (mainBadge) {
      mainBadge.hidden = !active;
      mainBadge.textContent = `${ST.tf} 执行`;
    }
    if (secBadge) secBadge.textContent = `${secTf()} 背景`;
    if (!active && ST.secChart) destroySecChart();
  }

  function mountSecChart() {
    destroySecChart();
    if (!ST.splitOn || !canSplit() || !ST.data) return;
    const host = document.getElementById('drillSecHost');
    const pal = chartPalette();
    const c = MS.createStandardChart(host, {
      pal, precision: ST.precision, rightOffset: 6, macdOn: ST.macdOn, macdLineWidth: 1.2,
      macdLayout: { mainStretch: 3.5, subStretch: 1.15, scaleMargins: { top: 0.2, bottom: 0.12 } },
      tickMarkFormatter: ts => fmtAxisLabel(Number(ts), true),
      timeFormatter: ts => fmtAxisLabel(Number(ts), false),
      maSpecs: [[20, pal.ma20], [60, pal.ma60], [120, pal.ma120]].map(([period, color]) => ({ period, color, lineWidth: 1.1, visible: !!ST.maOn[period] })),
    });
    if (!c) return;
    ST.secChart = c.chart; ST.secCandle = c.candle; ST.secVol = c.vol;
    ST.secWeekendPrim = MS.Weekend?.createBandPrimitive?.(c.chart, c.candle, {
      getBars: () => ST.secBars,
      getTfSec: () => C().TF_SEC[secTf()] || C().H4_SEC,
      isEnabled: () => isBlind() && !!MS.Weekend?.isEnabled?.(),
      getClockEndSec: () => ST.data?.cursorEndSec ?? null,
    }) || null;
    for (const m of c.maSeries) ST.secMa[m.period] = m.series;
    ST.secMacd = c.macd; ST.secMarkersApi = c.markersApi;
    ST.secChart.subscribeCrosshairMove(param => {
      if (ST.syncingCross) return;
      if (!param || !param.time) {
        if (ST.secHoverBar !== null) { ST.secHoverBar = null; renderSecHud(); }
        if (ST.chart) {
          ST.syncingCross = true;
          try { ST.chart.clearCrosshairPosition?.(); } catch {} finally { ST.syncingCross = false; }
        }
        return;
      }
      const b = findBarAtOrBefore(ST.secBars, Number(param.time));
      if (ST.secHoverBar !== b) { ST.secHoverBar = b; renderSecHud(); }
      if (ST.chart && ST.candleSeries && ST.lastVisibleBars.length) {
        const sStep = C().TF_SEC[secTf()] || C().H4_SEC;
        const mb = findBarInBucket(ST.lastVisibleBars, Number(param.time), sStep);
        ST.syncingCross = true;
        try {
          if (mb) ST.chart.setCrosshairPosition?.(mb.close, mb.time, ST.candleSeries);
          else ST.chart.clearCrosshairPosition?.();
        } catch {} finally {
          ST.syncingCross = false;
        }
      }
    });
  }

  function destroyChart() {
    if (ST.crossRaf) { cancelAnimationFrame(ST.crossRaf); ST.crossRaf = 0; }
    ST.pendingCross = null;
    if (ST.geomRo) { try { ST.geomRo.disconnect(); } catch {} ST.geomRo = null; }
    if (ST.hostCleanup) { try { ST.hostCleanup(); } catch {} ST.hostCleanup = null; }
    try { ST.weekendPrim?.detach?.(); } catch {}
    ST.weekendPrim = null;
    try { ST.secWeekendPrim?.detach?.(); } catch {}
    ST.secWeekendPrim = null;
    ST.dragStop = null;
    ST.distNodes = null;
    ST.priceLines = [];
    ST.stopLines = [];
    ST.stopFocus = null;
    ST.markersApi = null;
    ST.maSeries = {};
    ST.macdSeries = null;
    ST.candleSeries = null;
    ST.volSeries = null;
    if (ST.chart) {
      try { ST.chart.remove(); } catch {}
      ST.chart = null;
    }
    destroySecChart();
  }

  function mountChart() {
    destroyChart();
    const host = document.getElementById('drillChartHost');
    if (!host || !ST.data) return;
    const pal = chartPalette();
    ST.precision = calcPrecision(currentPrice());
    const c = MS.createStandardChart(host, {
      pal, precision: ST.precision, rightOffset: 10, macdOn: ST.macdOn, macdLineWidth: 1.2,
      macdLayout: { mainStretch: 3.5, subStretch: 1.15, scaleMargins: { top: 0.2, bottom: 0.12 } },
      tickMarkFormatter: ts => fmtAxisLabel(Number(ts), true),
      timeFormatter: ts => fmtAxisLabel(Number(ts), false),
      maSpecs: [[20, pal.ma20], [60, pal.ma60], [120, pal.ma120]].map(([period, color]) => ({ period, color, lineWidth: 1.2, visible: !!ST.maOn[period] })),
    });
    if (!c) return;
    ST.chart = c.chart; ST.candleSeries = c.candle; ST.volSeries = c.vol;
    ST.weekendPrim = MS.Weekend?.createBandPrimitive?.(c.chart, c.candle, {
      getBars: () => ST.lastVisibleBars,
      getTfSec: () => C().TF_SEC[ST.tf] || C().M15_SEC,
      isEnabled: () => isBlind() && !!MS.Weekend?.isEnabled?.(),
      getClockEndSec: () => ST.data?.cursorEndSec ?? null,
    }) || null;
    for (const m of c.maSeries) ST.maSeries[m.period] = m.series;
    ST.macdSeries = c.macd; ST.markersApi = c.markersApi;
    refreshChartGeom();
    if (typeof ResizeObserver !== 'undefined') {
      ST.geomRo = new ResizeObserver(refreshChartGeom);
      ST.geomRo.observe(host);
    }
    ST.hostCleanup = bindHostDrag(host);
    ST.chart.subscribeCrosshairMove(param => {
      if (ST.syncingCross) return;
      ST.pendingCross = param;
      if (!ST.crossRaf) ST.crossRaf = requestAnimationFrame(flushCrosshair);
    });
    ST.chart.subscribeClick(param => {
      if (Date.now() < ST.dragSuppressUntil) return;
      if (!param?.point || !ST.candleSeries) return;
      if (param.paneIndex != null && param.paneIndex !== 0) return;
      const p0H = ST.chartGeom.pane0H || ST.chartGeom.hostH;
      if (param.point.y > p0H) return;
      if (!ST.pickingStop) {
        const hit = hitStopLine(param.point.y, 9);
        if (hit && STOP_SPEC[hit]) selectStopTier(hit, false);
        return;
      }
      if (ST.pickingStop === 'draft') {
        const hit = hitStopLine(param.point.y, 9);
        if (hit && STOP_SPEC[hit]) { selectStopTier(hit, true); return; }
      }
      const rawPx = ST.candleSeries.coordinateToPrice(param.point.y);
      if (!Number.isFinite(rawPx) || rawPx <= 0) return;
      const snapped = +rawPx.toFixed(ST.precision);
      if (ST.pickingStop === 'draft') {
        ST.stopStr = String(snapped);
        ST.stopMethod = 'chart';
        ST.pickingStop = null;
        if (ST.riskPct != null) applyLinkedRiskSizing();
        renderPriceLines({ updateFocus: true });
        renderSide();
        renderPickBanner();
        root.showToast?.(`✓ 已点选止损价 ${fmtPx(snapped, ST.precision)}`, 'info', 1400);
      } else {
        ST.editStopStr = String(snapped);
        ST.pickingStop = null;
        renderPriceLines();
        renderSide();
        renderPickBanner();
      }
    });
  }

  function applyThemeToInstance(chart, candle, vol, maMap, macd, bars, pal) {
    if (!chart || !candle) return;
    MS.applyStandardChartTheme(chart, candle, macd, pal);
    if (maMap[20]) maMap[20].applyOptions({ color: pal.ma20 });
    if (maMap[60]) maMap[60].applyOptions({ color: pal.ma60 });
    if (maMap[120]) maMap[120].applyOptions({ color: pal.ma120 });
    if (vol && bars.length) {
      vol.setData(bars.map(b => ({ time: b.time, value: b.volume || 0, color: b.close >= b.open ? pal.upVol : pal.downVol })));
    }
    if (macd) {
      try { chart.priceScale?.('right', 1)?.applyOptions?.({ borderColor: pal.border }); } catch {}
      setMacdData(macd, bars, pal);
    }
  }

  function applyChartTheme() {
    const pal = chartPalette();
    applyThemeToInstance(ST.chart, ST.candleSeries, ST.volSeries, ST.maSeries, ST.macdSeries, ST.lastVisibleBars, pal);
    applyThemeToInstance(ST.secChart, ST.secCandle, ST.secVol, ST.secMa, ST.secMacd, ST.secBars, pal);
    renderPriceLines();
  }

  function renderSecPriceLines() {
    if (!ST.secCandle) return;
    for (const pl of ST.secPriceLines) {
      try { ST.secCandle.removePriceLine(pl); } catch {}
    }
    ST.secPriceLines = [];
    const pal = chartPalette();
    const add = (price, title, color, lineStyle = 2, lineWidth = 1) => {
      if (!Number.isFinite(price) || price <= 0) return;
      ST.secPriceLines.push(ST.secCandle.createPriceLine({ price, title, color, lineStyle, lineWidth, axisLabelVisible: true }));
    };
    if (ST.ctx?.refDayClose > 0) add(ST.ctx.refDayClose, baseTag(), pal.ref, 3, 1);
    const bridge = B();
    const openPos = bridge ? bridge.getPositions() : [];
    for (const pos of openPos) {
      const avg = bridge.posAvgEntry(pos);
      add(avg, `#${pos.id}${pos.side}·${formatLegTfs(pos)}`, pal.entry, 2, 1);
      if (pos.stop > 0) add(pos.stop, `#${pos.id}损`, pal.stop, 2, 1);
    }
  }

  function renderPriceLines({ updateFocus = false, autoScaleNow = false } = {}) {
    if (!ST.candleSeries) return;
    for (const pl of ST.priceLines) {
      try { ST.candleSeries.removePriceLine(pl); } catch {}
    }
    ST.priceLines = [];
    ST.stopLines = [];
    const pal = chartPalette();
    const addLine = (price, title, color, lineStyle = 2, lineWidth = 1) => {
      if (!Number.isFinite(price) || price <= 0) return null;
      const pl = ST.candleSeries.createPriceLine({
        price, title, color, lineStyle, lineWidth, axisLabelVisible: true,
      });
      ST.priceLines.push(pl);
      return pl;
    };
    if (ST.ctx?.refDayClose > 0) {
      addLine(ST.ctx.refDayClose, baseTag(), pal.ref, 3, 1);
    }
    const bridge = B();
    const openPos = bridge ? bridge.getPositions() : [];
    for (const pos of openPos) {
      const avg = bridge.posAvgEntry(pos);
      addLine(avg, `#${pos.id}${pos.side}·${formatLegTfs(pos)}`, pal.entry, 2, 1);
      if (pos.stop > 0) addLine(pos.stop, `#${pos.id}损`, pal.stop, 2, 1);
    }
    const px = currentPrice();
    const isShort = ST.side === '空';
    const draftStop = parseFloat(ST.stopStr);
    const draftValid = Number.isFinite(draftStop) && draftStop > 0 && (!(px > 0) || (isShort ? draftStop > px : draftStop < px));
    if (ST.showStopTiers) {
      for (const m of STOP_ORDER) {
        const sp = ST.stops[m];
        if (sp == null) continue;
        if (draftValid && ST.stopMethod === m) continue;
        const spec = STOP_SPEC[m];
        const pl = addLine(sp, `${spec.short}(${spec.key})`, spec.color, 2, 1);
        if (pl) ST.stopLines.push({ key: m, price: sp, color: spec.color, line: pl });
      }
    }
    if (draftValid) {
      if (ST.stopMethod && STOP_SPEC[ST.stopMethod]) {
        const spec = STOP_SPEC[ST.stopMethod];
        const pl = addLine(draftStop, `↕ 止损·${spec.short}`, spec.color, 0, 2);
        if (pl) ST.stopLines.push({ key: ST.stopMethod, price: draftStop, color: spec.color, line: pl });
      } else {
        const lbl = ST.stopMethod === 'chart' ? '↕ 止损·拖拽/点选' : '↕ 止损·拟损';
        const pl = addLine(draftStop, lbl, CUSTOM_STOP_COLOR, 0, 2);
        if (pl) ST.stopLines.push({ key: ST.stopMethod || 'manual', price: draftStop, color: CUSTOM_STOP_COLOR, line: pl });
      }
    }
    if (updateFocus) applyStopFocus(px, draftValid ? draftStop : null, autoScaleNow);
    renderSecPriceLines();
    requestAnimationFrame(refreshChartGeom);
  }

  function buildMarkersFor(bars, tf) {
    if (!ST.data || !Array.isArray(bars) || !bars.length) return [];
    const step = C().TF_SEC[tf] || 900;
    const validTimes = new Set(bars.map(b => b.time));
    const resolveT = t => {
      const bk = Math.floor(t / step) * step;
      if (validTimes.has(bk)) return bk;
      const hit = findBarAtOrBefore(bars, t);
      return hit ? hit.time : null;
    };
    const list = [];
    const baseT = resolveT(ST.data.baseDayEnd - 900);
    if (baseT != null) {
      list.push({ time: baseT, position: 'belowBar', color: chartPalette().ref, shape: 'circle', text: baseTag() });
    }
    for (const m of ST.markers) {
      const mt = resolveT(m.exactT);
      if (mt == null) continue;
      list.push({ time: mt, position: m.position, color: m.color, shape: m.shape, text: m.text });
    }
    list.sort((a, b) => a.time - b.time);
    return list;
  }

  function renderMarkers() {
    if (ST.markersApi) ST.markersApi.setMarkers(buildMarkersFor(ST.lastVisibleBars, ST.tf));
    if (ST.secMarkersApi && ST.splitOn) ST.secMarkersApi.setMarkers(buildMarkersFor(ST.secBars, secTf()));
  }

  function applyRange(chart, len, tf, fitRange, rightPad) {
    if (!chart || !len) return;
    const span = tf === '1D' ? 90 : (tf === '4H' ? 110 : (tf === '1H' ? 84 : 96));
    if (fitRange) {
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, len - span),
        to: len + rightPad,
      });
    } else {
      const vr = chart.timeScale().getVisibleLogicalRange();
      if (vr && vr.to >= len - 12) {
        const w = Math.max(20, vr.to - vr.from);
        chart.timeScale().setVisibleLogicalRange({ from: len - w + 6, to: len + 6 });
      }
    }
  }

  function syncSecChartData(fitRange = false) {
    updateSplitDom();
    if (!ST.splitOn || !canSplit() || !ST.data) return;
    if (!ST.secChart) mountSecChart();
    if (!ST.secCandle) return;
    const stf = secTf();
    const bars = C().buildVisibleSeries({
      bars15m: ST.data.bars15m,
      bars4hBg: ST.data.bars4hBg,
      bars1d: ST.data.bars1d,
      session: ST.data.session,
      baseDayEnd: ST.data.baseDayEnd,
      cursorEndSec: ST.data.cursorEndSec,
      tf: stf,
    });
    ST.secBars = bars;
    const pal = chartPalette();
    ST.secCandle.setData(bars.map(b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })));
    ST.secVol.setData(bars.map(b => ({ time: b.time, value: b.volume || 0, color: b.close >= b.open ? pal.upVol : pal.downVol })));
    for (const p of [20, 60, 120]) {
      if (ST.secMa[p]) {
        ST.secMa[p].applyOptions({ visible: !!ST.maOn[p] });
        ST.secMa[p].setData(C().computeSma(bars, p));
      }
    }
    setMacdData(ST.secMacd, bars, pal);
    ST.secWeekendPrim?.refresh?.();
    applyRange(ST.secChart, bars.length, stf, fitRange, 6);
    renderSecHud();
  }

  function syncChartData(fitRange = false) {
    if (!ST.data) return;
    updateSplitDom();
    if (!ST.chart) mountChart();
    if (!ST.candleSeries) return;
    const bars = C().buildVisibleSeries({
      bars15m: ST.data.bars15m,
      bars4hBg: ST.data.bars4hBg,
      bars1d: ST.data.bars1d,
      session: ST.data.session,
      baseDayEnd: ST.data.baseDayEnd,
      cursorEndSec: ST.data.cursorEndSec,
      tf: ST.tf,
    });
    ST.lastVisibleBars = bars;
    ST.barIdxMap = new Map();
    for (let i = 0; i < bars.length; i++) ST.barIdxMap.set(bars[i].time, i);
    recomputeStops();
    hideDistTag();
    const pal = chartPalette();
    ST.candleSeries.setData(bars.map(b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })));
    ST.volSeries.setData(bars.map(b => ({ time: b.time, value: b.volume || 0, color: b.close >= b.open ? pal.upVol : pal.downVol })));
    for (const p of [20, 60, 120]) {
      if (ST.maSeries[p]) {
        ST.maSeries[p].applyOptions({ visible: !!ST.maOn[p] });
        ST.maSeries[p].setData(C().computeSma(bars, p));
      }
    }
    setMacdData(ST.macdSeries, bars, pal);
    ST.weekendPrim?.refresh?.();
    syncSecChartData(fitRange);
    renderPriceLines({ updateFocus: true, autoScaleNow: fitRange });
    renderMarkers();
    applyRange(ST.chart, bars.length, ST.tf, fitRange, 8);
    renderHud();
  }

  function renderHudBox(el, b, showMa, badge = null, tfName = null) {
    if (!el || !ST.data) return;
    if (!b) { el.innerHTML = ''; return; }
    const pal = chartPalette();
    const chg = b.open > 0 ? ((b.close - b.open) / b.open) * 100 : 0;
    const cls = b.close >= b.open ? 'de-up' : 'de-down';
    const maBtns = showMa ? [[20, pal.ma20], [60, pal.ma60], [120, pal.ma120]].map(([p, col]) =>
      `<button type="button" class="de-ma-btn${ST.maOn[p] ? ' on' : ''}" data-de="ma" data-p="${p}" style="color:${col}">MA${p}</button>`
    ).join('') : '';
    const badgeHtml = badge
      ? `<span class="de-hud-tf${badge.main ? ' is-main' : ''}" id="${esc(badge.id)}">${esc(badge.text)}</span>`
      : '';
    const Wk = MS.Weekend;
    const wkRem = (isBlind() && Wk?.isEnabled?.())
      ? Wk.formatReminder(b.time, C().TF_SEC[tfName || ST.tf] || C().M15_SEC, { forming: !!b.forming, clockEndSec: ST.data?.cursorEndSec })
      : null;
    const wkHtml = wkRem ? `<span class="wknd-pill is-sm" title="${esc(wkRem.title)}">${esc(wkRem.shortText)}</span>` : '';
    el.innerHTML = `
      <div class="de-hud-box">
        ${badgeHtml}
        <b>${esc(fmtAxisLabel(b.time, false))}</b>
        ${b.forming ? '<span class="de-forming">未收盘</span>' : ''}
        ${wkHtml}
        <span>开 <b>${fmtPx(b.open, ST.precision)}</b></span>
        <span>高 <b>${fmtPx(b.high, ST.precision)}</b></span>
        <span>低 <b>${fmtPx(b.low, ST.precision)}</b></span>
        <span>收 <b class="${cls}">${fmtPx(b.close, ST.precision)}</b></span>
        <span class="${cls}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span>
        ${maBtns ? `<span>${maBtns}</span>` : ''}
      </div>`;
  }

  function renderHud() {
    const b = ST.hoverBar || ST.lastVisibleBars[ST.lastVisibleBars.length - 1];
    const badge = (ST.splitOn && canSplit()) ? { id: 'drillMainBadge', text: `${ST.tf} 执行`, main: true } : null;
    renderHudBox(document.getElementById('drillHud'), b, true, badge, ST.tf);
  }

  function renderSecHud() {
    if (!ST.splitOn) return;
    const b = ST.secHoverBar || ST.secBars[ST.secBars.length - 1];
    renderHudBox(document.getElementById('drillSecHud'), b, false, { id: 'drillSecBadge', text: `${secTf()} 背景`, main: false }, secTf());
  }

  function renderPickBanner() {
    const pane = document.getElementById('drillMainPane') || document.getElementById('drillChartWrap');
    const tip = document.getElementById('drillPickTip');
    if (pane) pane.classList.toggle('is-picking', !!ST.pickingStop);
    if (!tip) return;
    if (!ST.pickingStop) { tip.hidden = true; tip.innerHTML = ''; return; }
    tip.hidden = false;
    tip.innerHTML = `🎯 点图设止损中 — 请在图表上点击目标价格 <button type="button" data-de="cancel-pick">取消</button>`;
  }

  function renderHeader() {
    const el = document.getElementById('drillHead');
    if (!el) return;
    const d = ST.data;
    const blind = isBlind();
    const wk = isWeekly();
    const lite = isH4Only();
    const busy = ST.loading || ST.returning || ST.switchingMode;
    const plan = currentPlan();
    const statusTxt = d ? fmtStatus(d.cursorEndSec) : '加载中…';
    const atEnd = !d || d.cursorEndSec >= d.maxEndSec || busy;
    const nextLbl = ST.extending ? '续载中…' : `▶ 下一根 ${ST.tf}`;
    const unit = unitWord();
    const pWord = parentWord();
    const retLbl = ST.returning ? '结算中…'
      : (plan.daysAdvanced === 0 ? `返回${pWord}`
        : (plan.needFinishPartialDay
          ? `结清本${wk ? '周' : '天'}并返回 (+${plan.daysAdvanced}${unit})`
          : `返回${pWord} (+${plan.daysAdvanced}${unit})`));
    const zoneTag = d?.session === 'us_et' ? '16:00 ET' : 'UTC';
    const kindTag = d && d.kind !== 'crypto' ? ' · 永续' : '';
    const wkBadge = wk ? `<span class="de-tag is-week">周线</span>` : '';
    const titleHtml = blind
      ? `🔬 <span class="de-title-txt">${wk ? '周线下钻' : '精细入场下钻'}</span>${wkBadge}<span class="de-tag">盲测</span>`
      : `🔬 <span class="de-title-txt">${esc(ST.ctx?.sym || '')} 下钻</span>${wkBadge}<span class="de-tag is-replay">复盘 · ${zoneTag}${kindTag}</span>`;
    const riskTf = lite ? '4H' : '15m';
    const remCount = lite ? plan.remainSteps : plan.remainM15;
    const clockTip = plan.needFinishPartialDay
      ? `当前${wk ? '周线' : '交易日'}尚未收盘，剩余 ${remCount} 根 ${riskTf}`
      : (blind ? '当前已揭示游标 (相对时间)' : `当前已揭示游标 (${zoneTag})`);
    const tfs = availTfs();
    const splitPair = wk ? '1D|4H' : '4H|15m';
    const h4OnlyBtn = !wk
      ? `<button type="button" class="de-tog is-lite${lite ? ' on' : ''}" data-de="toggle-h4only"${!d || busy ? ' disabled' : ''} title="纯 4H 步进（仅拉取 4H，省流量看多周行情；点 1H/15m 或分屏随时按需切回）">${ST.switchingMode && !lite ? '切换中…' : '纯4H'}</button>`
      : '';
    el.innerHTML = `
      <div class="de-hl">
        <span class="de-title">${titleHtml}</span>
        <div class="de-seg" role="tablist" aria-label="下钻周期">
          ${tfs.map((tf, i) => {
            const dim = !wk && lite && (tf === '1H' || tf === '15m');
            return `<button type="button" data-de="tf" data-tf="${tf}" class="${ST.tf === tf ? 'active' : ''}${dim ? ' is-dim' : ''}"${busy ? ' disabled' : ''}${dim ? ' title="点击按需加载当前附近 15m 窗口"' : ''}>${tf}<kbd>${i + 1}</kbd></button>`;
          }).join('')}
        </div>
        <button type="button" class="de-tog de-hide-mob${ST.splitOn ? ' on' : ''}" data-de="toggle-split"${!d || busy ? ' disabled' : ''} title="${splitPair} 同屏联动（快捷键 V）">${ST.splitOn ? `◫ ${splitPair}` : '◫ 分屏'}<kbd>V</kbd></button>
        <button type="button" class="de-tog${ST.macdOn ? ' on' : ''}" data-de="toggle-macd"${!d || busy ? ' disabled' : ''} title="显示 / 隐藏 MACD (12,26,9) 副图">MACD</button>
        ${h4OnlyBtn}
        <span class="de-clock${plan.daysAdvanced > 0 ? ' is-fwd' : ''}" title="${esc(clockTip)}">${esc(statusTxt)}${esc(remainText(plan))}</span>
      </div>
      <div class="de-hr">
        <button type="button" class="btn btn-primary" data-de="step"${atEnd || ST.extending ? ' disabled' : ''} title="快捷键 → 或空格（按当前周期推进 1 根，并逐根 ${riskTf} 校验止损）">${nextLbl}</button>
        <button type="button" class="btn" data-de="finish-day"${atEnd || ST.extending ? ' disabled' : ''} title="逐根 ${riskTf} 推进至当前/下一${wk ? '周线' : '交易日'}收盘">${plan.needFinishPartialDay ? `⏩ 收完本${wk ? '周' : '日'}` : `⏩ 推完1${wk ? '周' : '日'}`}</button>
        <button type="button" class="btn${plan.daysAdvanced > 0 ? ' btn-outline' : ''}" data-de="return"${ST.returning ? ' disabled' : ''} title="快捷键 Esc">${retLbl}</button>
      </div>`;
  }

  function renderBanners() {
    const el = document.getElementById('drillBanners');
    if (!el) return;
    const parts = [];
    const blind = isBlind();
    const wk = isWeekly();
    const lite = isH4Only();
    const pWord = parentWord();
    const unit = unitWord();
    if (ST.confirmReturn && ST.data) {
      const plan = currentPlan();
      const riskTf = lite ? '4H' : '15m';
      const remCount = lite ? plan.remainSteps : plan.remainM15;
      const wkNote = (!blind && !wk && !lite && plan.remainM15 > 96) ? '（含周末/休市 24/7 永续时段）' : '';
      parts.push(`<div class="de-banner">
        <span>⚠ 当前停在 <b>${esc(fmtStatus(ST.data.cursorEndSec))}</b>，返回${pWord}将自动用剩余 <b>${remCount}</b> 根 ${riskTf} 走完本${wk ? '周' : '交易日'}${wkNote}并校验止损/爆仓（${pWord}进度 +${plan.daysAdvanced} ${unit}）。</span>
        <div class="de-banner-acts">
          <button type="button" class="btn" data-de="cancel-ret">继续留在此处</button>
          <button type="button" class="btn btn-primary" data-de="confirm-ret">确认结清并返回</button>
        </div>
      </div>`);
    }
    if (ST.data && Math.abs(ST.data.basisPct || 0) > 0.5) {
      const s = ST.data.basisPct > 0 ? '+' : '';
      const reason = (!blind && ST.data.kind === 'us_stock')
        ? '属永续/前复权分红或盘后差异'
        : ((!blind && ST.data.kind === 'metal') ? '属现货与永续基差' : '属数据源基差');
      parts.push(`<div class="de-banner is-info">
        <span>ℹ 公开 ${esc(ST.data.source)} 与主图${pWord}收盘基准存在 <b>${s}${ST.data.basisPct.toFixed(2)}%</b> 基差（${reason}），止损与成交均以小周期实价结算。</span>
      </div>`);
    }
    el.innerHTML = parts.join('');
  }

  function renderStateMask() {
    const el = document.getElementById('drillStateMask');
    if (!el) return;
    const wk = isWeekly();
    const pWord = parentWord();
    if (ST.loading) {
      el.hidden = false;
      el.innerHTML = wk
        ? `<b>正在按需拉取周线下钻 4H 行情…</b><p>1D 复用本地主图数据，4H 拉取约 120 天背景 + 30 天前瞻（不下载 15m，零后端）。</p>`
        : `<b>正在按需拉取 4H / 15m 公开行情…</b><p>4H 背景 120 天 + 15m 仅 D-6 ~ D+3 窗口（零后端、不预装全量数据）。</p>`;
    } else if (ST.switchingMode) {
      el.hidden = false;
      el.innerHTML = `<b>正在按需拉取当前游标附近行情…</b><p>仅拉取所需窗口，请稍候。</p>`;
    } else if (ST.error) {
      el.hidden = false;
      el.innerHTML = `<b>⚠ 无法加载小周期行情</b><p>${esc(ST.error)}</p><div class="de-banner-acts"><button type="button" class="btn btn-primary" data-de="retry">重试</button><button type="button" class="btn" data-de="return">返回${pWord}</button></div>`;
    } else {
      el.hidden = true;
      el.innerHTML = '';
    }
  }

  function renderTagPickerHtml() {
    if (!ST.tagsExpanded) return '';
    const groups = root.TagStore?.getEntryCatalog?.() || [];
    if (!groups.length) return '<div class="de-note">暂无可用入场标签。</div>';
    const pills = [];
    for (const g of groups) {
      for (const it of g.items) {
        const lbl = it.label;
        const on = ST.selectedTags.has(lbl);
        pills.push(`<button type="button" class="de-chip${on ? ' on' : ''}" data-de="tag" data-val="${esc(lbl)}" title="${esc(g.label + (it.desc ? ' · ' + it.desc : ''))}">${esc(it.short || lbl)}</button>`);
      }
    }
    return `<div class="de-tags-wrap">${pills.join('')}</div>`;
  }

  function buildAddPreviewText(pos, px) {
    const cap = Math.max(0, parseFloat(ST.addCapStr) || 0);
    const lev = Math.min(125, Math.max(1, parseFloat(ST.addLevStr) || (pos.entries.at(-1)?.leverage || 5)));
    const pv = previewAddAvg(pos, cap, lev, px);
    if (!(cap > 0) || !(pv.avg > 0)) return `<span>输入加仓额后预览新均价</span><span></span>`;
    return `<span>加后均价 <b>${fmtPx(pv.avg, ST.precision)}</b></span><span>总名义 <b>${fmtU(pv.notional)}</b></span>`;
  }

  function updateAddPreviewOnly() {
    const box = document.getElementById('drillAddPrev');
    if (!box || ST.addPosPid == null) return;
    const pos = B()?.getPositions().find(p => p.id === ST.addPosPid);
    if (!pos) return;
    box.innerHTML = buildAddPreviewText(pos, currentPrice());
  }

  function renderSide() {
    const el = document.getElementById('drillSide');
    if (!el) return;
    const bridge = B();
    const px = currentPrice();
    const bal = bridge ? bridge.getBalance() : 0;
    const eq = bridge ? bridge.getEquity(px) : 0;
    const plan = currentPlan();
    const wk = isWeekly();
    const lite = isH4Only();
    const pWord = parentWord();
    const unit = unitWord();
    const riskTf = lite ? '4H' : '15m';
    const remDays = Math.max(0, (ST.ctx?.remainSteps || 0) - plan.daysAdvanced);
    const isShort = ST.side === '空';
    const margin = Math.max(0, parseFloat(ST.marginStr) || 0);
    const lev = Math.min(50, Math.max(1, parseFloat(ST.levStr) || 1));
    const stopPx = parseFloat(ST.stopStr);
    const stopValid = Number.isFinite(stopPx) && stopPx > 0 && px > 0 && (isShort ? stopPx > px : stopPx < px);
    const distPct = stopValid ? Math.abs(px - stopPx) / px * 100 : null;
    const notional = margin * lev;
    const r0 = stopValid ? notional * (Math.abs(px - stopPx) / px) : null;
    const fric = C().estimateFriction(notional, r0, 0.0005);
    const riskPctEq = (r0 != null && eq > 0) ? (r0 / eq * 100) : null;
    const openPos = bridge ? bridge.getPositions() : [];
    const atBase = ST.data && ST.data.cursorEndSec <= ST.data.baseDayEnd;

    const posHtml = openPos.length ? openPos.map(pos => {
      const avg = bridge.posAvgEntry(pos);
      const pnl = px > 0 ? bridge.pnlOf(pos, px) : 0;
      const cap = bridge.posMargin(pos);
      const pct = cap > 0 ? pnl / cap * 100 : 0;
      const r0p = bridge.ensureRisk(pos);
      const rv = r0p ? pnl / r0p : null;
      const cls = pnl >= 0 ? 'de-up' : 'de-down';
      const bd = bridge.addBudget ? bridge.addBudget(pos, px) : { u: 0, used: 0, avail: 0 };
      const canAdd = bd.avail > 0.01 && px > 0;
      const editing = ST.editStopPid === pos.id;
      const adding = ST.addPosPid === pos.id;
      const legPill = formatLegTfs(pos);
      const addCount = Math.max(0, (pos.entries?.length || 1) - 1);
      return `<div class="de-pos" data-pid="${pos.id}">
        <div class="de-pos-h">
          <span><b>#${pos.id}</b> <span class="${pos.side === '空' ? 'de-down' : 'de-up'}">${pos.side}</span> <span class="drill-tf-pill is-xs">${esc(legPill)}</span>${addCount ? ` <span class="de-note">+${addCount}加</span>` : ''}</span>
          <b class="${cls}">${fmtU(pnl, true)} (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%${rv != null ? ' · ' + (rv >= 0 ? '+' : '') + rv.toFixed(2) + 'R' : ''})</b>
        </div>
        <div class="de-field-row de-note">
          <span>均价 <b>${fmtPx(avg, ST.precision)}</b></span>
          <span>止损 <b>${pos.stop > 0 ? fmtPx(pos.stop, ST.precision) : '未设'}</b></span>
          <span>本金 <b>${fmtU(cap)}</b></span>
        </div>
        ${bd.avail > 0.01 || bd.used > 0.01 ? `<div class="de-field-row de-note">
          <span>可加浮盈 <b class="${canAdd ? 'de-up' : ''}">${fmtU(bd.avail)}</b></span>
          <span>${bd.used > 0.01 ? `已滚仓 <b>${fmtU(bd.used)}</b>` : '并入同笔算总 R'}</span>
        </div>` : ''}
        ${editing ? `<div class="de-inp-wrap">
          <input type="number" step="any" class="de-inp" id="drillEditStopInp" value="${esc(ST.editStopStr)}" placeholder="新止损价">
          <button type="button" class="btn" data-de="pick-pos-stop" data-pid="${pos.id}" title="点图选取">🎯</button>
          <button type="button" class="btn btn-primary" data-de="save-pos-stop" data-pid="${pos.id}">保存</button>
          <button type="button" class="btn" data-de="cancel-pos-stop">✕</button>
        </div>` : `<div class="de-pos-acts">
          <button type="button" class="btn${adding ? ' btn-primary' : ''}" data-de="toggle-add" data-pid="${pos.id}"${!canAdd && !adding ? ' disabled title="需本笔产生未用浮盈才可加仓"' : ' title="用本笔浮盈加仓（不扣可用余额、不改 1R 基准）"'}>＋ 加仓</button>
          <button type="button" class="btn" data-de="be-pos" data-pid="${pos.id}">🛡 保本</button>
          <button type="button" class="btn" data-de="edit-pos-stop" data-pid="${pos.id}">✎ 改损</button>
          <button type="button" class="btn" data-de="close-pos" data-pid="${pos.id}" data-r="0.5">平50%</button>
          <button type="button" class="btn btn-danger" data-de="close-pos" data-pid="${pos.id}" data-r="1">全平</button>
        </div>`}
        ${adding ? `<div class="de-add-box" id="drillAddBox">
          <div class="de-field-row">
            <b style="font-size:11.5px">浮盈加仓 · ${esc(ST.tf)}</b>
            <span class="de-note">最多 ${fmtU(bd.avail)} · 不扣余额</span>
          </div>
          <div class="de-chips">
            <button type="button" class="de-chip" data-de="add-frac" data-pid="${pos.id}" data-f="0.333333">1/3</button>
            <button type="button" class="de-chip" data-de="add-frac" data-pid="${pos.id}" data-f="0.5">1/2</button>
            <button type="button" class="de-chip" data-de="add-frac" data-pid="${pos.id}" data-f="1">全加</button>
          </div>
          <div class="de-grid2">
            <label class="de-field">
              <span>加仓浮盈 (U)</span>
              <input type="number" step="any" min="0.01" class="de-inp" id="drillAddCapInp" value="${esc(ST.addCapStr)}" placeholder="≤ ${bd.avail.toFixed(1)}">
            </label>
            <label class="de-field">
              <span>杠杆 (1–125x)</span>
              <input type="number" step="1" min="1" max="125" class="de-inp" id="drillAddLevInp" value="${esc(ST.addLevStr)}">
            </label>
          </div>
          <div class="de-inp-wrap">
            <input type="number" step="any" class="de-inp" id="drillAddStopInp" value="${esc(ST.addStopStr)}" placeholder="可选：新止损价">
            <button type="button" class="de-chip" data-de="add-new-be" data-pid="${pos.id}" title="填入加仓后新加权均价作为保本止损">新保本</button>
          </div>
          <div class="de-add-prev" id="drillAddPrev">${buildAddPreviewText(pos, px)}</div>
          <div class="de-pos-acts" style="justify-content:flex-end">
            <button type="button" class="btn" data-de="cancel-add">取消</button>
            <button type="button" class="btn btn-primary" data-de="confirm-add" data-pid="${pos.id}"${!canAdd ? ' disabled' : ''}>确认加仓</button>
          </div>
        </div>` : ''}
      </div>`;
    }).join('') : '<div class="de-note">当前无持仓。按 <kbd>→</kbd> 步进观察结构，找到窄止损买点后开单。</div>';

    const logHtml = ST.events.length ? ST.events.map(ev =>
      `<div class="de-log-row ${ev.kind}"><span class="t">${esc(ev.tStr)}</span><span>${esc(ev.text)}</span></div>`
    ).join('') : '<div class="de-note">暂无本轮操作记录。</div>';

    el.innerHTML = `
      <div class="de-acct">
        <div><small>可用保证金</small><b>${fmtU(bal)}</b></div>
        <div><small>实时净值</small><b>${fmtU(eq)}</b></div>
        <div><small>剩余${pWord}</small><b>${remDays} ${unit}</b></div>
      </div>

      <div class="de-card">
        <div class="de-card-h">
          <span>快捷开仓（${esc(ST.tf)} 实价）</span>
          <span class="de-note">现价 <b>${fmtPx(px, ST.precision)}</b></span>
        </div>
        <div class="de-side-seg">
          <button type="button" class="long${!isShort ? ' active' : ''}" data-de="side" data-side="多">做多 B</button>
          <button type="button" class="short${isShort ? ' active' : ''}" data-de="side" data-side="空">做空 S</button>
        </div>
        <div class="de-field">
          <div class="de-field-row">
            <span>初始止损价</span>
            <span style="display:inline-flex;gap:4px">
              <button type="button" class="de-chip${ST.showStopTiers ? ' on' : ''}" data-de="toggle-tiers" title="在图表上显示/隐藏本根、前波段、1.5×ATR 三档止损虚线（可直接点击或拖动）">三档线</button>
              <button type="button" class="de-chip${ST.pickingStop === 'draft' ? ' on' : ''}" data-de="pick-draft-stop">🎯 点图设止损</button>
            </span>
          </div>
          <div class="de-stop-tiers" role="group" aria-label="三档候选止损">
            ${STOP_ORDER.map(m => {
              const spec = STOP_SPEC[m];
              const sp = ST.stops[m];
              const avail = sp != null;
              const on = avail && ST.stopMethod === m;
              const pct = (avail && px > 0) ? ((sp / px - 1) * 100) : null;
              const pctTxt = pct != null ? `<em class="de-spct">${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%</em>` : '';
              const tip = avail ? `${spec.label} ${fmtPx(sp, ST.precision)} · 快捷键 ${spec.key} · 可在图上直接点击或拖动` : `${spec.label}在当前 K 线不可用`;
              return `<button type="button" data-de="stop-tier" data-m="${m}" style="--stop-col:${spec.color}" class="${on ? 'active' : ''}"${avail ? '' : ' disabled'} title="${esc(tip)}"><i class="de-sdot"></i>${spec.short}${pctTxt}<kbd>${spec.key}</kbd></button>`;
            }).join('')}
          </div>
          <input type="number" step="any" class="de-inp" id="drillStopInp" value="${esc(ST.stopStr)}" placeholder="${isShort ? '高于现价，如 +1%（或拖动图上线）' : '低于现价，如 -1%（或拖动图上线）'}">
          <div class="de-chips">
            <button type="button" class="de-chip" data-de="stop-pct" data-pct="0.5">${isShort ? '+0.5%' : '-0.5%'}</button>
            <button type="button" class="de-chip" data-de="stop-pct" data-pct="1">${isShort ? '+1%' : '-1%'}</button>
            <button type="button" class="de-chip" data-de="stop-pct" data-pct="2">${isShort ? '+2%' : '-2%'}</button>
          </div>
        </div>
        <div class="de-grid2">
          <label class="de-field">
            <span>保证金 (U)</span>
            <input type="number" step="any" min="1" class="de-inp" id="drillMarginInp" value="${esc(ST.marginStr)}">
          </label>
          <label class="de-field">
            <span>杠杆 (1–50x)</span>
            <input type="number" step="1" min="1" max="50" class="de-inp" id="drillLevInp" value="${esc(ST.levStr)}">
          </label>
        </div>
        <div class="de-chips">
          ${[3, 5, 10, 20].map(x => `<button type="button" class="de-chip${Math.round(lev) === x ? ' on' : ''}" data-de="lev" data-val="${x}">${x}x</button>`).join('')}
          <button type="button" class="de-chip" data-de="risk-size" data-pct="0.5" title="按实时净值 0.5% 风险反算保证金">0.5%R</button>
          <button type="button" class="de-chip" data-de="risk-size" data-pct="1" title="按实时净值 1% 风险反算保证金">1%R</button>
          <button type="button" class="de-chip" data-de="risk-size" data-pct="2" title="按实时净值 2% 风险反算保证金">2%R</button>
        </div>
        <div class="de-chips" role="group" aria-label="按账户净值止损比例反算开仓保证金">
          <span class="de-note" style="align-self:center;margin-right:2px">止损定仓</span>
          ${(MS.STOP_RISK_PRESETS || [10, 20, 25]).map(p => `<button type="button" class="de-chip de-risk-chip${ST.riskPct === p ? ' on' : ''}" data-de="stop-risk" data-pct="${p}" aria-pressed="${ST.riskPct === p}" title="选中后按实时净值 ${p}% 止损额反算开仓保证金（拖止损线/切档位/换杠杆自动联动；再点或手改保证金退出）">${p}%</button>`).join('')}
        </div>
        <div class="de-risk">
          <span>止损距离</span><b>${distPct != null ? distPct.toFixed(2) + '%' : '未设'}</b>
          <span>1R 风险</span><b class="${r0 != null ? 'de-down' : ''}">${r0 != null ? fmtU(r0) + (riskPctEq != null ? ` (${riskPctEq.toFixed(1)}%)` : '') : '—'}</b>
          <span>名义仓位</span><b>${fmtU(notional)}</b>
          <div class="de-fric${fric.high ? ' is-high' : ''}">
            <span>参考双边 0.10% 摩擦</span>
            <span>${notional > 0 ? fmtU(fric.costU) + (fric.costR != null ? ` (${fric.costR.toFixed(2)}R)` : '') : '—'}</span>
          </div>
        </div>
        <div>
          <button type="button" class="de-chip${ST.tagsExpanded ? ' on' : ''}" data-de="toggle-tags">🏷 开仓标签${ST.selectedTags.size ? ` (${ST.selectedTags.size})` : ''}</button>
          ${renderTagPickerHtml()}
        </div>
        ${atBase ? `<div class="de-note">提示：当前停在${isBlind() ? ` ${wk ? 'W0' : 'D0'} ` : ''}收盘基准（与主图一致），点「下一根」可推进到后续行情。</div>` : ''}
        <button type="button" class="de-submit ${isShort ? 'short' : 'long'}" data-de="open"${ST.loading || ST.switchingMode || !ST.data || !(px > 0) ? ' disabled' : ''}>
          确认${ST.side === '空' ? '做空' : '做多'} · ${esc(ST.tf)}
        </button>
      </div>

      <div class="de-card">
        <div class="de-card-h"><span>当前持仓 (${openPos.length})</span><span class="de-note">按 ${riskTf} 逐根判止损</span></div>
        ${posHtml}
      </div>

      <div class="de-card">
        <div class="de-card-h"><span>本轮下钻流水</span></div>
        <div class="de-log">${logHtml}</div>
      </div>`;
  }

  function renderShell() {
    const el = ensureRoot();
    el.innerHTML = `
      <div class="de-modal">
        <div class="de-head" id="drillHead"></div>
        <div id="drillBanners"></div>
        <div class="de-body">
          <div class="de-chart-wrap" id="drillChartWrap">
            <div class="de-charts" id="drillCharts">
              <div class="de-pane de-pane-sec" id="drillSecPane" hidden>
                <div class="de-hud de-hud-sec" id="drillSecHud"></div>
                <div class="de-chart-host" id="drillSecHost"></div>
              </div>
              <div class="de-pane de-pane-main" id="drillMainPane">
                <div class="de-hud" id="drillHud"></div>
                <div class="de-chart-host" id="drillChartHost"></div>
                <div class="dist-tag" id="drillDistTag" aria-hidden="true"></div>
                <div class="stop-drag-badge tnum is-dn" id="drillDragBadge" hidden></div>
              </div>
            </div>
            <div class="de-pick-tip" id="drillPickTip" hidden></div>
            <div class="de-state-mask" id="drillStateMask" hidden></div>
          </div>
          <aside class="de-side" id="drillSide"></aside>
        </div>
      </div>`;
    renderHeader();
    renderBanners();
    renderStateMask();
    renderPickBanner();
    renderSide();
  }

  function refreshAll() {
    renderHeader();
    renderBanners();
    renderStateMask();
    renderPickBanner();
    syncChartData(false);
    renderSide();
  }

  function processStopsBetween(fromEndSec, toEndSec, silent = false) {
    const bridge = B();
    if (!bridge || !ST.data || toEndSec <= fromEndSec) return [];
    const { bars, stepSec, tfLabel } = C().getRiskBarsBetween(ST.data, fromEndSec, toEndSec);
    const hits = [];
    for (const b of bars) {
      const openPos = bridge.getPositions();
      if (!openPos.length) break;
      for (const pos of openPos) {
        const res = C().evaluateBarRisk(pos, b, bridge.pnlOf, bridge.posMargin, stepSec);
        if (res.maxR != null) pos.maxR = res.maxR;
        if (res.minR != null) pos.minR = res.minR;
        if (res.triggered) {
          const sess = sessionForBar(b.time, stepSec);
          const dayOpen = sess.dayOpenSec;
          const stepAt = (ST.ctx?.step || 0) + sess.step;
          const out = bridge.stopOut(pos, res.execPx, res.pnl, dayOpen, b.time, tfLabel, res.reason, stepAt);
          if (out) {
            ST.stoppedCount++;
            if (ST.addPosPid === pos.id) ST.addPosPid = null;
            if (ST.editStopPid === pos.id) ST.editStopPid = null;
            hits.push({ pos, res, rec: out.rec });
            ST.markers.push({
              exactT: b.time,
              position: pos.side === '多' ? 'belowBar' : 'aboveBar',
              color: chartPalette().stop,
              shape: 'circle',
              text: `#${pos.id}${res.reason === '触发止损' ? '损' : '爆'}`,
            });
            logEvent('stop', `#${pos.id} ${pos.side} ${res.reason} @ ${fmtPx(res.execPx, ST.precision)} (${fmtU(res.pnl, true)})`, b.time + stepSec);
          }
        }
      }
    }
    if (hits.length && !silent) {
      root.showToast?.(`⚠ 触发 ${hits.length} 笔止损/强平（按 ${tfLabel} 逐根判定）`, 'warn', 2600);
    }
    return hits;
  }

  async function ensureLoadedTo(targetEndSec) {
    if (!ST.data || ST.data.loadedEndSec >= targetEndSec || ST.data.loadedEndSec >= ST.data.maxEndSec) return;
    if (ST.extending) return;
    ST.extending = true;
    renderHeader();
    const lite = isH4Only();
    const extSpan = (lite ? C().EXTEND_H4_DAYS : C().EXTEND_M15_DAYS) * C().DAY_SEC;
    try {
      await C().extendForward(ST.data, {
        h4Only: lite,
        untilSec: Math.min(ST.data.maxEndSec, Math.max(targetEndSec, ST.data.loadedEndSec + extSpan)),
        signal: ST.abortCtrl?.signal,
      });
    } catch (err) {
      if (err?.name !== 'AbortError') {
        root.showToast?.(`⚠ 续载后续 ${lite ? '4H' : '15m'} 行情失败：` + (err?.message || '网络异常'), 'warn', 2800);
      }
    } finally {
      ST.extending = false;
      renderHeader();
    }
  }

  async function advanceTo(targetEndSec, { silentStops = false } = {}) {
    if (!ST.data || targetEndSec <= ST.data.cursorEndSec) return [];
    const clamped = Math.min(targetEndSec, ST.data.maxEndSec);
    if (clamped > ST.data.loadedEndSec && ST.data.loadedEndSec < ST.data.maxEndSec) {
      await ensureLoadedTo(clamped);
    }
    const prev = ST.data.cursorEndSec;
    const next = Math.min(clamped, ST.data.loadedEndSec);
    if (next <= prev) return [];
    ST.data.cursorEndSec = next;
    ST.confirmReturn = false;
    const hits = processStopsBetween(prev, next, silentStops);
    const lite = isH4Only();
    const lowWater = lite ? (3 * C().DAY_SEC) : (48 * C().M15_SEC);
    const extSpan = (lite ? C().EXTEND_H4_DAYS : C().EXTEND_M15_DAYS) * C().DAY_SEC;
    if (ST.data.loadedEndSec - ST.data.cursorEndSec <= lowWater && ST.data.loadedEndSec < ST.data.maxEndSec) {
      ensureLoadedTo(ST.data.cursorEndSec + extSpan);
    }
    refreshAll();
    return hits;
  }

  async function stepOne() {
    if (!ST.data || ST.loading || ST.returning || ST.extending || ST.switchingMode) return;
    if (ST.data.cursorEndSec >= ST.data.maxEndSec) {
      root.showToast?.(`已达本局剩余步数上限，请点击「返回${parentWord()}」结算`, 'info', 2200);
      return;
    }
    let next = null;
    if (ST.tf === '1D' && Array.isArray(ST.data.bars1d) && ST.data.bars1d.length) {
      const sess = ST.data.session || 'utc24';
      for (let i = 0; i < ST.data.bars1d.length; i++) {
        const c = C().sessionCloseOf(ST.data.bars1d[i].time, sess);
        if (c > ST.data.cursorEndSec) { next = Math.min(ST.data.maxEndSec, c); break; }
      }
    }
    if (next == null) next = C().nextCursorEnd(ST.data.cursorEndSec, ST.tf, ST.data.maxEndSec);
    await advanceTo(next);
  }

  async function finishCurrentDay() {
    if (!ST.data || ST.loading || ST.returning || ST.extending || ST.switchingMode) return;
    if (ST.data.cursorEndSec >= ST.data.maxEndSec) return;
    const next = C().nextDayEnd(ST.data.cursorEndSec, ST.data.maxEndSec, ST.data.sessions);
    await advanceTo(next);
  }

  async function exitH4Only() {
    if (!ST.data || isWeekly() || !ST.data.h4Only) return true;
    if (ST.switchingMode) return false;
    ST.switchingMode = true;
    renderHeader();
    renderStateMask();
    renderSide();
    try {
      const res = await C().ensure15mAround(ST.data, ST.data.cursorEndSec, { signal: ST.abortCtrl?.signal });
      if (!ST.open) return false;
      if (res.fetched) root.showToast?.('✓ 已按需加载当前附近 15m 窗口', 'info', 1600);
      return true;
    } catch (err) {
      if (err?.name !== 'AbortError') {
        root.showToast?.('⚠ ' + (err?.message || '拉取 15m 失败，保持纯 4H 模式'), 'warn', 2600);
      }
      return false;
    } finally {
      ST.switchingMode = false;
      renderStateMask();
    }
  }

  async function toggleH4Only() {
    if (!ST.data || isWeekly() || ST.loading || ST.returning || ST.switchingMode) return;
    if (!ST.data.h4Only) {
      ST.switchingMode = true;
      renderHeader();
      renderStateMask();
      try {
        const want = Math.min(ST.data.maxEndSec, ST.data.cursorEndSec + C().INIT_H4_FWD_DAYS * C().DAY_SEC);
        await C().ensure4hTo(ST.data, want, { signal: ST.abortCtrl?.signal });
        if (!ST.open) return;
        ST.data.h4Only = true;
        ST.data.loadedEndSec = ST.data.loaded4hEndSec;
        ST.tf = '4H';
        ST.hoverBar = null;
        if (ST.splitOn) { ST.splitOn = false; destroySecChart(); }
        root.showToast?.('✓ 已切至纯 4H 步进（后续不再拉取 15m）', 'info', 1800);
      } catch (err) {
        if (err?.name !== 'AbortError') {
          root.showToast?.('⚠ 切换纯 4H 失败：' + (err?.message || '网络异常'), 'warn', 2400);
        }
      } finally {
        ST.switchingMode = false;
      }
      renderHeader();
      renderBanners();
      renderStateMask();
      updateSplitDom();
      syncChartData(true);
      renderSide();
    } else {
      const ok = await exitH4Only();
      if (!ST.open) return;
      if (ok && ST.tf === '4H') ST.tf = '15m';
      renderHeader();
      renderBanners();
      renderStateMask();
      syncChartData(true);
      renderSide();
    }
  }

  async function switchTf(tf) {
    if (!ST.data || ST.loading || ST.returning || ST.switchingMode) return;
    if (!availTfs().includes(tf)) return;
    const wasH4Only = !!ST.data.h4Only;
    if (!isWeekly() && wasH4Only && (tf === '1H' || tf === '15m')) {
      const ok = await exitH4Only();
      if (!ok || !ST.open) { renderHeader(); renderSide(); return; }
    }
    const hadSplit = ST.splitOn && tf === secTf();
    if (hadSplit) {
      ST.splitOn = false;
      destroySecChart();
    }
    if (tf !== ST.tf || wasH4Only || hadSplit) {
      ST.tf = tf;
      ST.hoverBar = null;
      renderHeader();
      renderBanners();
      updateSplitDom();
      syncChartData(true);
      renderSide();
    }
  }

  async function toggleSplit() {
    if (!ST.data || ST.loading || ST.returning || ST.switchingMode || !canSplit()) return;
    if (!ST.splitOn) {
      if (!isWeekly() && ST.data.h4Only) {
        const ok = await exitH4Only();
        if (!ok || !ST.open) { renderHeader(); renderSide(); return; }
      }
      if (ST.tf === secTf()) ST.tf = isWeekly() ? '4H' : '15m';
      ST.splitOn = true;
    } else {
      ST.splitOn = false;
      destroySecChart();
    }
    renderHeader();
    renderBanners();
    updateSplitDom();
    syncChartData(true);
    renderSide();
    requestAnimationFrame(refreshChartGeom);
  }

  function toggleMacd() {
    if (!ST.data || ST.loading || ST.returning) return;
    ST.macdOn = !ST.macdOn;
    saveMacdPref(ST.macdOn);
    const pal = chartPalette();
    if (ST.chart && ST.macdSeries) {
      applyMacdLayout(ST.chart, ST.macdSeries, ST.macdOn);
      setMacdData(ST.macdSeries, ST.lastVisibleBars, pal);
    }
    if (ST.secChart && ST.secMacd) {
      applyMacdLayout(ST.secChart, ST.secMacd, ST.macdOn);
      setMacdData(ST.secMacd, ST.secBars, pal);
    }
    renderHeader();
    requestAnimationFrame(() => requestAnimationFrame(refreshChartGeom));
  }

  function submitOpen() {
    const bridge = B();
    const px = currentPrice();
    if (!bridge || !ST.data || !(px > 0)) return;
    const margin = parseFloat(ST.marginStr);
    const lev = Math.min(50, Math.max(1, parseFloat(ST.levStr) || 1));
    const stopRaw = ST.stopStr.trim();
    const stop = stopRaw ? parseFloat(stopRaw) : null;
    const isShort = ST.side === '空';
    if (!Number.isFinite(margin) || margin <= 0) { root.showToast?.('⚠ 保证金须大于 0', 'warn', 2000); return; }
    if (margin > bridge.getBalance()) { root.showToast?.('⚠ 可用保证金不足', 'warn', 2000); return; }
    if (stop != null && (!Number.isFinite(stop) || stop <= 0 || (isShort ? stop <= px : stop >= px))) {
      root.showToast?.(`⚠ ${ST.side}单止损必须位于现价 ${fmtPx(px, ST.precision)} 的不利一侧`, 'warn', 2400);
      return;
    }
    const { bar, stepSec } = latestStateBar();
    const exactT = bar ? bar.time : (ST.data.cursorEndSec - stepSec);
    const dayOpen = sessionForBar(exactT, stepSec).dayOpenSec;
    const stepAt = currentParentStep();
    const tags = [...ST.selectedTags];
    const logic = `下钻 ${ST.tf} 入场` + (tags.length ? ` · ${tags.join(' / ')}` : '');
    let errMsg = '';
    const pos = bridge.open({
      side: ST.side,
      entry: px,
      stop,
      margin,
      leverage: lev,
      barTime: dayOpen,
      stepOverride: stepAt,
      entryTf: ST.tf,
      exactEntryT: exactT,
      exactEntryEnd: ST.data.cursorEndSec,
      entryTags: tags,
      logic,
      quick: { version: 'drill-entry/1', via: 'drill', entryTf: ST.tf, stopMethod: ST.stopMethod || (stop != null ? 'manual' : null) },
      onError: m => { errMsg = String(m); },
    });
    if (!pos) {
      root.showToast?.('⚠ ' + (errMsg || '开仓失败'), 'warn', 2400);
      return;
    }
    ST.openedCount++;
    ST.markers.push({
      exactT,
      position: isShort ? 'aboveBar' : 'belowBar',
      color: isShort ? chartPalette().down : chartPalette().up,
      shape: isShort ? 'arrowDown' : 'arrowUp',
      text: `#${pos.id}${ST.side}`,
    });
    logEvent('open', `#${pos.id} ${ST.side} ${ST.tf} @ ${fmtPx(px, ST.precision)} · 损 ${stop != null ? fmtPx(stop, ST.precision) : '未设'} · ${fmtU(margin)}×${lev}x`);
    ST.stopStr = '';
    ST.stopMethod = null;
    ST.pickingStop = null;
    renderPriceLines({ updateFocus: true });
    renderMarkers();
    renderPickBanner();
    renderSide();
    root.showToast?.(`✓ #${pos.id} ${ST.side}单已按 ${ST.tf} 价 ${fmtPx(px, ST.precision)} 开仓`, 'ok', 1800);
  }

  function submitAddPos(pid) {
    const bridge = B();
    const px = currentPrice();
    if (!bridge || !ST.data || !(px > 0) || typeof bridge.add !== 'function') return;
    const pos = bridge.getPositions().find(p => p.id === pid);
    if (!pos) return;
    const cap = parseFloat(ST.addCapStr);
    const lev = Math.min(125, Math.max(1, parseFloat(ST.addLevStr) || (pos.entries.at(-1)?.leverage || 5)));
    const stopRaw = ST.addStopStr.trim();
    const newStop = stopRaw ? parseFloat(stopRaw) : null;
    const { bar, stepSec } = latestStateBar();
    const exactT = bar ? bar.time : (ST.data.cursorEndSec - stepSec);
    const dayOpen = sessionForBar(exactT, stepSec).dayOpenSec;
    const stepAt = currentParentStep();
    const res = bridge.add(pos, {
      price: px,
      capital: cap,
      leverage: lev,
      stop: newStop,
      barTime: dayOpen,
      exactT,
      entryTf: ST.tf,
      exactEntryEnd: ST.data.cursorEndSec,
      stepOverride: stepAt,
      logic: `下钻 ${ST.tf} 浮盈加仓`,
    });
    if (!res?.ok) {
      root.showToast?.('⚠ ' + (res?.msg || '加仓失败'), 'warn', 2400);
      return;
    }
    ST.addedCount++;
    ST.addPosPid = null;
    ST.addCapStr = '';
    ST.addStopStr = '';
    const isShort = pos.side === '空';
    ST.markers.push({
      exactT,
      position: isShort ? 'aboveBar' : 'belowBar',
      color: chartPalette().add,
      shape: isShort ? 'arrowDown' : 'arrowUp',
      text: `#${pos.id}+${ST.tf}`,
    });
    logEvent('add', `#${pos.id} 浮盈加仓 ${ST.tf} @ ${fmtPx(px, ST.precision)} · +${fmtU(res.leg.capital)}×${res.leg.leverage}x · 新均价 ${fmtPx(res.avg, ST.precision)}`);
    renderPriceLines();
    renderMarkers();
    renderSide();
    root.showToast?.(`✓ #${pos.id} 已用浮盈加仓 +${fmtU(res.leg.capital)} · 新均价 ${fmtPx(res.avg, ST.precision)}`, 'ok', 2000);
  }

  function submitClosePos(pid, ratio) {
    const bridge = B();
    const px = currentPrice();
    if (!bridge || !ST.data || !(px > 0)) return;
    const pos = bridge.getPositions().find(p => p.id === pid);
    if (!pos) return;
    const { bar, stepSec } = latestStateBar();
    const exactT = bar ? bar.time : (ST.data.cursorEndSec - stepSec);
    const dayOpen = sessionForBar(exactT, stepSec).dayOpenSec;
    const stepAt = currentParentStep();
    const out = bridge.close(pos, ratio, px, dayOpen, exactT, ST.tf, ratio >= 1 ? `下钻 ${ST.tf} 平仓` : `下钻 ${ST.tf} 减仓`, stepAt);
    if (!out) return;
    if (ratio >= 1) {
      ST.closedCount++;
      if (ST.addPosPid === pid) ST.addPosPid = null;
      if (ST.editStopPid === pid) ST.editStopPid = null;
    }
    ST.markers.push({
      exactT,
      position: pos.side === '多' ? 'aboveBar' : 'belowBar',
      color: chartPalette().entry,
      shape: 'circle',
      text: `#${pos.id}平${ratio < 1 ? Math.round(ratio * 100) + '%' : ''}`,
    });
    logEvent('close', `#${pos.id} 平${Math.round(ratio * 100)}% @ ${fmtPx(px, ST.precision)} (${fmtU(out.rec.pnl_u, true)})`);
    renderPriceLines();
    renderMarkers();
    renderSide();
  }

  async function returnToDaily() {
    if (!ST.open || ST.returning) return;
    if (!ST.data || ST.error) {
      closeImmediate();
      return;
    }
    const plan = currentPlan();
    const pWord = parentWord();
    const wk = isWeekly();
    if (plan.daysAdvanced === 0) {
      const opened = ST.openedCount;
      const added = ST.addedCount;
      const baseEnd = ST.data?.baseDayEnd;
      closeImmediate();
      root.commitDrillAdvance?.(0, baseEnd);
      if (opened > 0 || added > 0) {
        const msg = [opened ? `新增 ${opened} 笔` : '', added ? `加仓 ${added} 次` : ''].filter(Boolean).join(' / ');
        root.showToast?.(`✓ 已返回${pWord} · ${msg}`, 'ok', 1800);
      }
      return;
    }
    ST.returning = true;
    ST.confirmReturn = false;
    renderHeader();
    renderBanners();
    root.PostTradeTagCard?.setDeferred?.(true);
    let settleHits = [];
    try {
      if (plan.needFinishPartialDay) {
        const clampedTarget = Math.min(plan.targetDayEnd, ST.data.maxEndSec);
        if (clampedTarget > ST.data.loadedEndSec && ST.data.loadedEndSec < ST.data.maxEndSec) {
          await ensureLoadedTo(clampedTarget);
        }
        const from = ST.data.cursorEndSec;
        const to = Math.min(clampedTarget, ST.data.loadedEndSec);
        if (to > from) {
          settleHits = processStopsBetween(from, to, true);
          ST.data.cursorEndSec = to;
        }
      }
      const targetDayEnd = plan.targetDayEnd;
      const daysAdv = plan.daysAdvanced;
      const opened = ST.openedCount;
      const added = ST.addedCount;
      const stopped = ST.stoppedCount;
      const unit = unitWord();
      closeImmediate();
      root.commitDrillAdvance?.(daysAdv, targetDayEnd);
      if (settleHits.length) {
        root.showToast?.(`⚠ 返回${pWord} (+${daysAdv} ${unit}) · 结清本${wk ? '周' : '天'}剩余时段触发 ${settleHits.length} 笔止损/强平`, 'warn', 3200);
      } else {
        const extra = [];
        if (opened) extra.push(`开仓 ${opened} 笔`);
        if (added) extra.push(`加仓 ${added} 次`);
        if (stopped) extra.push(`止损 ${stopped} 笔`);
        root.showToast?.(`✓ 已返回${pWord} (+${daysAdv} ${unit})${extra.length ? ' · ' + extra.join(' / ') : ''}`, 'ok', 2200);
      }
    } finally {
      ST.returning = false;
      root.PostTradeTagCard?.setDeferred?.(false);
    }
  }

  function requestClose() {
    if (!ST.open || ST.returning) return;
    if (ST.pickingStop) {
      ST.pickingStop = null;
      renderPickBanner();
      renderSide();
      return;
    }
    if (ST.addPosPid != null) {
      ST.addPosPid = null;
      renderSide();
      return;
    }
    if (ST.editStopPid != null) {
      ST.editStopPid = null;
      renderSide();
      return;
    }
    if (ST.data && !ST.error) {
      const plan = currentPlan();
      if (plan.needFinishPartialDay && !ST.confirmReturn) {
        ST.confirmReturn = true;
        renderBanners();
        return;
      }
    }
    returnToDaily();
  }

  function closeImmediate() {
    if (ST.abortCtrl) { try { ST.abortCtrl.abort(); } catch {} ST.abortCtrl = null; }
    ST.open = false;
    ST.loading = false;
    ST.extending = false;
    ST.switchingMode = false;
    ST.returning = false;
    ST.confirmReturn = false;
    ST.pickingStop = null;
    ST.editStopPid = null;
    ST.addPosPid = null;
    ST.splitOn = false;
    destroyChart();
    if (ST.rootEl) {
      ST.rootEl.hidden = true;
      ST.rootEl.innerHTML = '';
    }
  }

  async function loadData() {
    if (!ST.ctx) return;
    if (ST.abortCtrl) { try { ST.abortCtrl.abort(); } catch {} }
    ST.abortCtrl = new AbortController();
    ST.loading = true;
    ST.error = '';
    ST.data = null;
    renderHeader();
    renderStateMask();
    renderSide();
    try {
      const wk = ST.ctx.parentTf === '1W';
      ST.data = await C().loadInitialWindow(ST.ctx.sym, ST.ctx.dayOpenSec, {
        parentTf: ST.ctx.parentTf || '1D',
        h4Only: wk,
        baseWeekOpenSec: ST.ctx.baseWeekOpenSec,
        refDayClose: ST.ctx.refDayClose,
        futureDayOpens: ST.ctx.futureDayOpens,
        futureWeeks: ST.ctx.futureWeeks,
        dailyBars: ST.ctx.dailyBars,
        maxDayEndSec: ST.ctx.maxDayEndSec,
        signal: ST.abortCtrl.signal,
      });
      if (!ST.open) return;
      ST.loading = false;
      ST.precision = calcPrecision(currentPrice());
      renderHeader();
      renderBanners();
      renderStateMask();
      syncChartData(true);
      renderSide();
      requestAnimationFrame(() => requestAnimationFrame(refreshChartGeom));
    } catch (err) {
      if (err?.name === 'AbortError' || !ST.open) return;
      ST.loading = false;
      ST.error = err?.message || '拉取小周期行情失败';
      renderHeader();
      renderStateMask();
      renderSide();
    }
  }

  async function openDrillEntry(targetMode = null) {
    const modeArg = (targetMode === 'replay' || targetMode === 'trainer') ? targetMode : null;
    const ctx = root.getDrillContext?.(modeArg) || root.getTrainerDrillContext?.();
    if (!ctx) {
      const st = root.getDrillState?.(modeArg) || root.getTrainerDrillState?.();
      root.showToast?.('⚠ ' + (st?.title || '当前状态暂不支持小周期下钻'), 'warn', 2600);
      return;
    }
    if (typeof stopPlay === 'function') stopPlay();
    if (typeof qoIsOpen === 'function' && qoIsOpen()) qoClose?.();
    root.MobileUX?.stopHoldRepeat?.();
    ST.open = true;
    ST.ctx = ctx;
    ST.data = null;
    ST.tf = ctx.parentTf === '1W' ? '4H' : '15m';
    ST.splitOn = false;
    ST.switchingMode = false;
    ST.error = '';
    ST.confirmReturn = false;
    ST.pickingStop = null;
    ST.editStopPid = null;
    ST.addPosPid = null;
    ST.addCapStr = '';
    ST.addLevStr = '';
    ST.addStopStr = '';
    ST.side = '多';
    ST.stopStr = '';
    ST.stopMethod = null;
    ST.stops = { bar: null, swing: null, atr: null };
    ST.stopFocus = null;
    ST.dragStop = null;
    ST.barIdxMap = new Map();
    ST.distNodes = null;
    const bal = B()?.getBalance?.() || ctx.defaultMargin;
    ST.marginStr = String(Math.max(100, Math.min(Math.round(bal), Math.round(ctx.defaultMargin || 10000))));
    ST.levStr = String(Math.min(50, Math.max(1, Math.round(ctx.defaultLeverage || 5))));
    ST.riskPct = null;
    ST.riskBaseLev = null;
    ST.selectedTags = new Set();
    ST.tagsExpanded = false;
    ST.events = [];
    ST.markers = [];
    ST.openedCount = 0;
    ST.addedCount = 0;
    ST.closedCount = 0;
    ST.stoppedCount = 0;
    const el = ensureRoot();
    renderShell();
    el.hidden = false;
    if (document.activeElement && !el.contains(document.activeElement)) document.activeElement.blur?.();
    await loadData();
  }

  function onClick(e) {
    const btn = e.target.closest('[data-de]');
    if (!btn) return;
    const act = btn.dataset.de;
    if (act === 'tf') {
      switchTf(btn.dataset.tf);
    } else if (act === 'toggle-split') {
      toggleSplit();
    } else if (act === 'toggle-macd') {
      toggleMacd();
    } else if (act === 'toggle-h4only') {
      toggleH4Only();
    } else if (act === 'step') {
      stepOne();
    } else if (act === 'finish-day') {
      finishCurrentDay();
    } else if (act === 'return' || act === 'confirm-ret') {
      returnToDaily();
    } else if (act === 'cancel-ret') {
      ST.confirmReturn = false;
      renderBanners();
    } else if (act === 'retry') {
      loadData();
    } else if (act === 'ma') {
      const p = Number(btn.dataset.p);
      ST.maOn[p] = !ST.maOn[p];
      if (ST.maSeries[p]) ST.maSeries[p].applyOptions({ visible: !!ST.maOn[p] });
      if (ST.secMa[p]) ST.secMa[p].applyOptions({ visible: !!ST.maOn[p] });
      renderHud();
    } else if (act === 'side') {
      ST.side = btn.dataset.side === '空' ? '空' : '多';
      recomputeStops({ sideFlipped: true });
      renderPriceLines({ updateFocus: true, autoScaleNow: true });
      renderSide();
    } else if (act === 'toggle-tiers') {
      ST.showStopTiers = !ST.showStopTiers;
      renderPriceLines({ updateFocus: true, autoScaleNow: ST.showStopTiers });
      renderSide();
    } else if (act === 'stop-tier') {
      selectStopTier(btn.dataset.m, false);
    } else if (act === 'pick-draft-stop') {
      ST.pickingStop = ST.pickingStop === 'draft' ? null : 'draft';
      renderPickBanner();
      renderSide();
    } else if (act === 'cancel-pick') {
      ST.pickingStop = null;
      renderPickBanner();
      renderSide();
    } else if (act === 'stop-pct') {
      const px = currentPrice();
      const pct = Number(btn.dataset.pct) || 1;
      if (px > 0) {
        const sp = ST.side === '空' ? px * (1 + pct / 100) : px * (1 - pct / 100);
        ST.stopStr = sp.toFixed(ST.precision);
        ST.stopMethod = 'pct';
        if (ST.riskPct != null) applyLinkedRiskSizing();
        renderPriceLines({ updateFocus: true, autoScaleNow: true });
        renderSide();
      }
    } else if (act === 'stop-bar') {
      selectStopTier('bar', true);
    } else if (act === 'lev') {
      const nextLev = Math.min(50, Math.max(1, Number(btn.dataset.val) || 5));
      ST.levStr = String(nextLev);
      if (ST.riskPct != null) {
        ST.riskBaseLev = nextLev;
        applyLinkedRiskSizing({ notify: true });
      }
      renderSide();
    } else if (act === 'stop-risk') {
      const pct = Number(btn.dataset.pct);
      if (Number.isFinite(pct) && pct > 0) {
        if (ST.riskPct === pct) {
          ST.riskPct = null;
          ST.riskBaseLev = null;
          renderSide();
          root.showToast?.(`已关闭 ${pct}% 止损比例联动（保持当前保证金）`, 'info', 1600);
        } else {
          if (ST.riskBaseLev == null) ST.riskBaseLev = Math.min(50, Math.max(1, parseFloat(ST.levStr) || 5));
          ST.riskPct = pct;
          const sz = applyLinkedRiskSizing({ notify: true });
          if (sz && !sz.valid) { ST.riskPct = null; ST.riskBaseLev = null; }
          renderSide();
        }
      }
    } else if (act === 'risk-size') {
      ST.riskPct = null;
      ST.riskBaseLev = null;
      const px = currentPrice();
      const sp = parseFloat(ST.stopStr);
      const lev = Math.min(50, Math.max(1, parseFloat(ST.levStr) || 1));
      const pct = Number(btn.dataset.pct) || 1;
      const eq = B()?.getEquity?.(px) || 0;
      const bal = B()?.getBalance?.() || 0;
      const sz = MS.calcStopRiskSizing({
        equity: eq, availMargin: bal, riskPct: pct,
        entry: px, stop: sp, side: ST.side,
        currentLeverage: lev, maxLeverage: 50, minMargin: 1, marginDecimals: 2,
      });
      if (!sz.valid) { root.showToast?.(`⚠ ${sz.error}`, 'warn', 2000); return; }
      ST.marginStr = String(sz.margin);
      ST.levStr = String(sz.leverage);
      renderSide();
    } else if (act === 'toggle-tags') {
      ST.tagsExpanded = !ST.tagsExpanded;
      renderSide();
    } else if (act === 'tag') {
      const v = btn.dataset.val;
      if (ST.selectedTags.has(v)) ST.selectedTags.delete(v);
      else ST.selectedTags.add(v);
      renderSide();
    } else if (act === 'open') {
      submitOpen();
    } else if (act === 'toggle-add') {
      const pid = Number(btn.dataset.pid);
      if (ST.addPosPid === pid) {
        ST.addPosPid = null;
      } else {
        const pos = B()?.getPositions().find(p => p.id === pid);
        const bd = pos && B()?.addBudget ? B().addBudget(pos, currentPrice()) : { avail: 0 };
        ST.addPosPid = pid;
        ST.editStopPid = null;
        ST.addCapStr = bd.avail > 0 ? String(Math.max(0.01, Math.floor(bd.avail * 50) / 100)) : '';
        ST.addLevStr = String(pos?.entries?.at(-1)?.leverage || 5);
        ST.addStopStr = '';
      }
      renderSide();
      if (ST.addPosPid != null) {
        requestAnimationFrame(() => document.getElementById('drillAddBox')?.scrollIntoView?.({ block: 'nearest' }));
      }
    } else if (act === 'cancel-add') {
      ST.addPosPid = null;
      renderSide();
    } else if (act === 'add-frac') {
      const pid = Number(btn.dataset.pid);
      const frac = Number(btn.dataset.f) || 0.5;
      const pos = B()?.getPositions().find(p => p.id === pid);
      const bd = pos && B()?.addBudget ? B().addBudget(pos, currentPrice()) : { avail: 0 };
      const val = frac >= 0.999 ? Math.floor(bd.avail * 100) / 100 : Math.floor(bd.avail * frac * 100) / 100;
      ST.addCapStr = val > 0 ? String(val) : '';
      const inp = document.getElementById('drillAddCapInp');
      if (inp) inp.value = ST.addCapStr;
      updateAddPreviewOnly();
    } else if (act === 'add-new-be') {
      const pid = Number(btn.dataset.pid);
      const pos = B()?.getPositions().find(p => p.id === pid);
      const px = currentPrice();
      if (pos && px > 0) {
        const cap = Math.max(0, parseFloat(ST.addCapStr) || 0);
        const lev = Math.min(125, Math.max(1, parseFloat(ST.addLevStr) || (pos.entries.at(-1)?.leverage || 5)));
        const pv = previewAddAvg(pos, cap, lev, px);
        if (pv.avg > 0) {
          ST.addStopStr = String(+pv.avg.toFixed(ST.precision));
          const inp = document.getElementById('drillAddStopInp');
          if (inp) inp.value = ST.addStopStr;
        }
      }
    } else if (act === 'confirm-add') {
      submitAddPos(Number(btn.dataset.pid));
    } else if (act === 'be-pos') {
      const pid = Number(btn.dataset.pid);
      const pos = B()?.getPositions().find(p => p.id === pid);
      const res = B()?.pushBreakeven(pos, currentPrice());
      if (res?.ok) {
        logEvent('open', `#${pid} 止损推至保本 ${fmtPx(res.avg, ST.precision)}`);
        renderPriceLines();
        renderSide();
        root.showToast?.(`✓ #${pid} 已推至保本 ${fmtPx(res.avg, ST.precision)}`, 'ok', 1600);
      } else {
        root.showToast?.('⚠ ' + (res?.msg || '无法推保本'), 'warn', 2000);
      }
    } else if (act === 'edit-pos-stop') {
      const pid = Number(btn.dataset.pid);
      const pos = B()?.getPositions().find(p => p.id === pid);
      ST.editStopPid = pid;
      ST.addPosPid = null;
      ST.editStopStr = pos?.stop > 0 ? String(pos.stop) : '';
      renderSide();
    } else if (act === 'cancel-pos-stop') {
      ST.editStopPid = null;
      ST.pickingStop = null;
      renderPickBanner();
      renderSide();
    } else if (act === 'pick-pos-stop') {
      ST.pickingStop = Number(btn.dataset.pid);
      renderPickBanner();
      renderSide();
    } else if (act === 'save-pos-stop') {
      const pid = Number(btn.dataset.pid);
      const pos = B()?.getPositions().find(p => p.id === pid);
      const v = parseFloat(ST.editStopStr);
      const px = currentPrice();
      if (pos && Number.isFinite(v) && v > 0 && px > 0 && (pos.side === '多' ? v >= px : v <= px)) {
        root.showToast?.('⚠ 新止损必须位于现价不利一侧', 'warn', 2200);
        return;
      }
      B()?.updateStop(pos, Number.isFinite(v) && v > 0 ? v : null, `下钻 ${ST.tf} 调损`);
      logEvent('open', `#${pid} 止损改为 ${Number.isFinite(v) && v > 0 ? fmtPx(v, ST.precision) : '无'}`);
      ST.editStopPid = null;
      ST.pickingStop = null;
      renderPickBanner();
      renderPriceLines();
      renderSide();
    } else if (act === 'close-pos') {
      submitClosePos(Number(btn.dataset.pid), Number(btn.dataset.r) || 1);
    }
  }

  function onInput(e) {
    const t = e.target;
    if (t.id === 'drillStopInp') {
      ST.stopStr = t.value;
      ST.stopMethod = t.value.trim() ? 'manual' : null;
      document.querySelectorAll('#drillSide .de-stop-tiers button.active').forEach(b => b.classList.remove('active'));
      if (ST.riskPct != null) {
        const sz = applyLinkedRiskSizing();
        if (sz?.valid) {
          const mInp = document.getElementById('drillMarginInp');
          const lInp = document.getElementById('drillLevInp');
          if (mInp) mInp.value = ST.marginStr;
          if (lInp) lInp.value = ST.levStr;
        }
      }
      renderPriceLines({ updateFocus: true });
      updateRiskSummaryOnly();
    } else if (t.id === 'drillMarginInp') {
      ST.marginStr = t.value;
      if (ST.riskPct != null) {
        ST.riskPct = null;
        ST.riskBaseLev = null;
        document.querySelectorAll('#drillSide .de-risk-chip.on').forEach(b => { b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); });
      }
      updateRiskSummaryOnly();
    } else if (t.id === 'drillLevInp') {
      ST.levStr = t.value;
      if (ST.riskPct != null) {
        const lv = parseFloat(t.value);
        if (Number.isFinite(lv) && lv >= 1) {
          ST.riskBaseLev = Math.min(50, Math.max(1, Math.round(lv)));
          const sz = applyLinkedRiskSizing();
          if (sz?.valid) {
            const mInp = document.getElementById('drillMarginInp');
            if (mInp) mInp.value = ST.marginStr;
          }
        }
      }
      updateRiskSummaryOnly();
    } else if (t.id === 'drillEditStopInp') {
      ST.editStopStr = t.value;
    } else if (t.id === 'drillAddCapInp') {
      ST.addCapStr = t.value;
      updateAddPreviewOnly();
    } else if (t.id === 'drillAddLevInp') {
      ST.addLevStr = t.value;
      updateAddPreviewOnly();
    } else if (t.id === 'drillAddStopInp') {
      ST.addStopStr = t.value;
    }
  }

  function onChange(e) {
    const t = e.target;
    if ((t.id === 'drillStopInp' || t.id === 'drillLevInp') && ST.riskPct != null) {
      applyLinkedRiskSizing({ notify: t.id === 'drillLevInp' });
      renderSide();
    }
  }

  function updateRiskSummaryOnly() {
    const box = document.querySelector('#drillSide .de-risk');
    if (!box) return;
    const px = currentPrice();
    const eq = B()?.getEquity?.(px) || 0;
    const isShort = ST.side === '空';
    const margin = Math.max(0, parseFloat(ST.marginStr) || 0);
    const lev = Math.min(50, Math.max(1, parseFloat(ST.levStr) || 1));
    const stopPx = parseFloat(ST.stopStr);
    const stopValid = Number.isFinite(stopPx) && stopPx > 0 && px > 0 && (isShort ? stopPx > px : stopPx < px);
    const distPct = stopValid ? Math.abs(px - stopPx) / px * 100 : null;
    const notional = margin * lev;
    const r0 = stopValid ? notional * (Math.abs(px - stopPx) / px) : null;
    const fric = C().estimateFriction(notional, r0, 0.0005);
    const riskPctEq = (r0 != null && eq > 0) ? (r0 / eq * 100) : null;
    box.innerHTML = `
      <span>止损距离</span><b>${distPct != null ? distPct.toFixed(2) + '%' : '未设'}</b>
      <span>1R 风险</span><b class="${r0 != null ? 'de-down' : ''}">${r0 != null ? fmtU(r0) + (riskPctEq != null ? ` (${riskPctEq.toFixed(1)}%)` : '') : '—'}</b>
      <span>名义仓位</span><b>${fmtU(notional)}</b>
      <div class="de-fric${fric.high ? ' is-high' : ''}">
        <span>参考双边 0.10% 摩擦</span>
        <span>${notional > 0 ? fmtU(fric.costU) + (fric.costR != null ? ` (${fric.costR.toFixed(2)}R)` : '') : '—'}</span>
      </div>`;
  }

  function onKeydown(e) {
    if (!ST.open) return;
    if (root.isPostTradeTagOpen?.() || root.isTagStudioOpen?.()) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      requestClose();
    }
  }

  // 全局监听窗口内快捷键（焦点在 body 时也生效）
  window.addEventListener('keydown', e => {
    if (!ST.open || ST.loading || ST.returning || ST.switchingMode) return;
    if (root.isPostTradeTagOpen?.() || root.isTagStudioOpen?.()) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
    if (e.key === 'ArrowRight' || e.key === ' ') {
      e.preventDefault();
      e.stopImmediatePropagation();
      stepOne();
    } else if (e.key === '1' || e.key === '2' || e.key === '3') {
      const tf = availTfs()[Number(e.key) - 1];
      if (tf) {
        e.preventDefault();
        switchTf(tf);
      }
    } else if (e.key.toLowerCase() === 'v') {
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleSplit();
    } else if (e.key.toLowerCase() === 'b') {
      e.preventDefault();
      e.stopImmediatePropagation();
      ST.side = '多';
      recomputeStops({ sideFlipped: true });
      renderPriceLines({ updateFocus: true, autoScaleNow: true });
      renderSide();
    } else if (e.key.toLowerCase() === 's') {
      e.preventDefault();
      e.stopImmediatePropagation();
      ST.side = '空';
      recomputeStops({ sideFlipped: true });
      renderPriceLines({ updateFocus: true, autoScaleNow: true });
      renderSide();
    } else if (e.key.toLowerCase() === 'l') {
      e.preventDefault();
      e.stopImmediatePropagation();
      selectStopTier('bar', true);
    } else if (e.key.toLowerCase() === 'p') {
      e.preventDefault();
      e.stopImmediatePropagation();
      selectStopTier('swing', true);
    } else if (e.key.toLowerCase() === 'a') {
      e.preventDefault();
      e.stopImmediatePropagation();
      selectStopTier('atr', true);
    }
  }, true);

  window.addEventListener('resize', () => {
    if (!ST.open) return;
    if (ST.splitOn && !canSplit()) {
      ST.splitOn = false;
      destroySecChart();
      updateSplitDom();
      renderHeader();
      renderHud();
    }
    requestAnimationFrame(refreshChartGeom);
  });

  window.addEventListener('chanlun:theme-changed', () => {
    if (!ST.open) return;
    applyChartTheme();
    ST.weekendPrim?.refresh?.();
    ST.secWeekendPrim?.refresh?.();
  });

  window.addEventListener('chanlun:weekend-highlight-changed', () => {
    if (!ST.open) return;
    ST.weekendPrim?.refresh?.();
    ST.secWeekendPrim?.refresh?.();
    renderHud();
    renderSecHud();
  });

  root.openDrillEntry = openDrillEntry;
  root.requestCloseDrillEntry = requestClose;
  root.closeDrillEntry = ({ force = false } = {}) => { if (force) closeImmediate(); else requestClose(); };
  root.isDrillEntryOpen = () => ST.open;
  root.setupDrillEntry = () => { ensureStyles(); };
  root.DrillEntryDebug = { getState: () => ST };
})(typeof window !== 'undefined' ? window : globalThis);
