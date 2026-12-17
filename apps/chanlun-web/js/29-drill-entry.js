// js/29-drill-entry.js — 1D 练习模式独立「精细入场下钻」子模式 (4H / 1H / 15m)
// 懒加载于 feat-drill.bundle.js，首屏 0 KB。严格因果、盲测脱敏、双主题适配。
(function (root) {
  'use strict';

  const C = () => root.DrillCore;
  const B = () => root.DrillJournalBridge;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const isLight = () => document.documentElement.dataset.theme === 'light';
  const chartPalette = () => {
    const th = (typeof THEMES !== 'undefined' && THEMES[isLight() ? 'light' : 'dark']) || null;
    if (isLight()) {
      return {
        bg: th?.plane || '#f8fafc', surface: th?.surface || '#ffffff', ink: th?.ink2 || '#334155',
        grid: th?.grid || '#edf1f7', border: th?.border || '#e2e8f0',
        up: th?.up || '#089981', down: th?.down || '#e11d48',
        upVol: 'rgba(8,153,129,.30)', downVol: 'rgba(225,29,72,.30)',
        ma20: '#d97706', ma60: '#2563eb', ma120: '#7c3aed',
        ref: '#64748b', entry: '#2563eb', stop: '#e11d48', draftStop: '#d97706',
      };
    }
    return {
      bg: th?.plane || '#0b0e14', surface: th?.surface || '#111620', ink: th?.ink2 || '#a9b4c7',
      grid: th?.grid || '#141923', border: th?.border || '#1f2736',
      up: th?.up || '#0d9f86', down: th?.down || '#ef4452',
      upVol: 'rgba(13,159,134,.32)', downVol: 'rgba(239,68,82,.32)',
      ma20: '#f59e0b', ma60: '#3b82f6', ma120: '#a855f7',
      ref: '#6b7689', entry: '#60a5fa', stop: '#f87171', draftStop: '#fbbf24',
    };
  };

  function calcPrecision(price) {
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) return 2;
    if (p >= 1000) return 1;
    if (p >= 10) return 2;
    if (p >= 1) return 3;
    return Math.min(8, Math.max(4, 3 - Math.floor(Math.log10(p))));
  }
  function fmtPx(p, prec) {
    const n = Number(p);
    if (!Number.isFinite(n)) return '—';
    const d = prec != null ? prec : calcPrecision(n);
    return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtU(n, signed = false) {
    const v = Number(n);
    if (!Number.isFinite(v)) return '—';
    const s = signed && v > 0 ? '+' : '';
    return s + v.toLocaleString('en-US', { maximumFractionDigits: 1 }) + 'U';
  }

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
    returning: false,
    confirmReturn: false,
    error: '',
    ctx: null,          // getTrainerDrillContext()
    data: null,         // DrillCore window state
    tf: '15m',          // '4H' | '1H' | '15m'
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
    selectedTags: new Set(),
    tagsExpanded: false,
    pickingStop: null,  // null | 'draft' | posId
    editStopPid: null,
    editStopStr: '',
    events: [],         // { ts, text, kind }
    markers: [],        // { exactT, side, text, color, pos }
    openedCount: 0,
    closedCount: 0,
    stoppedCount: 0,
    abortCtrl: null,
    rootEl: null,
    chart: null,
    candleSeries: null,
    volSeries: null,
    maSeries: {},
    markersApi: null,
    priceLines: [],
    lastVisibleBars: [],
    barIdxMap: new Map(),
    hoverBar: null,
    distNodes: null,
    chartGeom: { hostW: 600, hostH: 400, rightW: 68 },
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
      .de-modal{width:min(1440px,100%);height:min(880px,100%);background:var(--surface,#0f141d);color:var(--ink,#edf2f9);border:1px solid var(--border-strong,#2d384d);border-radius:14px;display:flex;flex-direction:column;overflow:hidden;box-shadow:var(--shadow,0 20px 60px rgba(0,0,0,.6));font-variant-numeric:tabular-nums}
      .de-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:9px 14px;border-bottom:1px solid var(--border,#1e2635);background:var(--surface-2,#151b26);flex-shrink:0}
      .de-hl,.de-hr{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .de-title{font-weight:700;font-size:14px;display:inline-flex;align-items:center;gap:6px}
      .de-tag{font-size:11px;padding:2px 7px;border-radius:999px;background:var(--mode-trainer-soft,rgba(245,158,11,.14));color:var(--mode-trainer,#f59e0b);border:1px solid var(--mode-trainer-border,rgba(245,158,11,.4));font-weight:600}
      .de-tag.is-replay{background:var(--accent-soft,rgba(59,130,246,.14));color:var(--accent,#3b82f6);border-color:var(--accent-border,rgba(59,130,246,.4))}
      .de-seg{display:inline-flex;background:var(--plane,#090c10);border:1px solid var(--border-strong,#2d384d);border-radius:8px;padding:2px;gap:2px}
      .de-seg button{background:transparent;border:none;color:var(--muted,#6d788c);padding:4px 10px;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600;display:inline-flex;align-items:center;gap:4px}
      .de-seg button:hover{color:var(--ink,#edf2f9);background:var(--hover,rgba(148,163,184,.1))}
      .de-seg button.active{background:var(--accent,#3b82f6);color:#fff}
      .de-seg button kbd{font-size:10px;opacity:.7;font-family:var(--font-mono,monospace)}
      .de-clock{font-size:12px;font-weight:600;padding:4px 9px;border-radius:7px;background:var(--plane,#090c10);border:1px solid var(--border,#1e2635);color:var(--ink-2,#aeb9cc)}
      .de-clock.is-fwd{border-color:var(--accent-border,rgba(59,130,246,.42));color:var(--accent,#3b82f6)}
      .de-banner{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:7px 14px;font-size:12px;background:var(--mode-trainer-soft,rgba(245,158,11,.14));border-bottom:1px solid var(--mode-trainer-border,rgba(245,158,11,.4));color:var(--ink,#edf2f9);flex-shrink:0}
      .de-banner.is-info{background:var(--accent-soft,rgba(59,130,246,.12));border-bottom-color:var(--accent-border,rgba(59,130,246,.35))}
      .de-banner-acts{display:flex;gap:6px;align-items:center}
      .de-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 338px;overflow:hidden}
      .de-chart-wrap{position:relative;min-width:0;min-height:0;background:var(--plane,#090c10);display:flex;flex-direction:column}
      .de-chart-wrap.is-picking{cursor:crosshair}
      .de-chart-host{flex:1;min-height:0;width:100%}
      .de-hud{position:absolute;top:8px;left:10px;right:72px;z-index:4;pointer-events:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11.5px;color:var(--ink-2,#aeb9cc)}
      .de-hud-box{display:inline-flex;align-items:center;gap:7px;flex-wrap:wrap;padding:3px 8px;border-radius:7px;background:color-mix(in srgb,var(--surface,#0f141d) 82%,transparent);backdrop-filter:blur(6px);border:1px solid var(--border,#1e2635);pointer-events:auto}
      .de-forming{font-size:10.5px;padding:0 5px;border-radius:4px;background:var(--mode-trainer-soft,rgba(245,158,11,.16));color:var(--mode-trainer,#f59e0b);font-weight:600}
      .de-ma-btn{background:transparent;border:none;font-size:11px;font-weight:600;cursor:pointer;padding:1px 4px;border-radius:4px;opacity:.45}
      .de-ma-btn.on{opacity:1}
      .de-pick-tip{position:absolute;bottom:34px;left:50%;transform:translateX(-50%);z-index:5;padding:5px 12px;border-radius:999px;background:var(--mode-trainer,#f59e0b);color:#0b0e14;font-size:12px;font-weight:700;box-shadow:0 6px 18px rgba(0,0,0,.35);display:inline-flex;align-items:center;gap:8px}
      .de-pick-tip button{background:rgba(0,0,0,.18);border:none;color:#0b0e14;font-weight:700;padding:1px 7px;border-radius:999px;cursor:pointer;font-size:11px}
      .de-state-mask{position:absolute;inset:0;z-index:8;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:color-mix(in srgb,var(--plane,#090c10) 90%,transparent);color:var(--ink,#edf2f9);padding:20px;text-align:center}
      .de-pick-tip[hidden],.de-state-mask[hidden]{display:none}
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
      .de-pos-h{display:flex;align-items:center;justify-content:space-between;gap:6px}
      .de-pos-acts{display:flex;gap:4px;flex-wrap:wrap}
      .de-pos-acts .btn{padding:2px 7px;font-size:11px;height:24px}
      .de-log{display:flex;flex-direction:column;gap:4px;max-height:120px;overflow:auto;font-size:11px;color:var(--ink-2,#aeb9cc)}
      .de-log-row{display:flex;gap:6px;line-height:1.4}
      .de-log-row .t{color:var(--muted,#6d788c);white-space:nowrap}
      .de-log-row.stop{color:var(--down,#ef4452)}
      .de-log-row.open{color:var(--accent,#3b82f6)}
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
        .de-head{padding:7px 10px;gap:6px}
        .de-title span.de-title-txt,.de-seg button kbd,.de-stop-tiers button kbd{display:none}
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
    el.addEventListener('keydown', onKeydown);
    ST.rootEl = el;
    return el;
  }

  function current15mBar() {
    if (!ST.data) return null;
    return C().latestRevealedBar(ST.data.bars15m, ST.data.cursorEndSec);
  }
  function currentPrice() {
    const b = current15mBar();
    return b ? b.close : (ST.ctx?.refDayClose || 0);
  }
  const isBlind = () => ST.ctx?.blind !== false;
  function currentPlan() {
    if (!ST.data) return { daysAdvanced: 0, targetDayEnd: 0, needFinishPartialDay: false, remainM15: 0 };
    return C().computeReturnPlan(ST.data.baseDayEnd, ST.data.cursorEndSec, ST.data.sessions);
  }
  function sessionForBar(barTimeSec) {
    return C().sessionForBarTime(barTimeSec, ST.data?.sessions, ST.data?.baseDayOpen, ST.data?.baseDayEnd);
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
      blind: isBlind(), session: ST.data.session || 'utc24', sessions: ST.data.sessions || null,
    });
  }
  function currentDailyStep() {
    if (!ST.ctx || !ST.data) return 0;
    const bar = current15mBar();
    const s = bar ? sessionForBar(bar.time) : { step: currentPlan().daysAdvanced };
    return ST.ctx.step + s.step;
  }
  function currentDayOpenSec() {
    if (!ST.data) return 0;
    const bar = current15mBar();
    return bar ? sessionForBar(bar.time).dayOpenSec : ST.data.baseDayOpen;
  }

  function logEvent(kind, text, tsSec) {
    const tStr = ST.data ? fmtStatus(tsSec ?? ST.data.cursorEndSec) : '';
    ST.events.unshift({ kind, tStr, text });
    if (ST.events.length > 30) ST.events.length = 30;
  }

  function hideDistTag() {
    const el = document.getElementById('drillDistTag');
    if (el && el.style.display !== 'none') el.style.display = 'none';
  }

  function ensureDistNodes(dist) {
    if (ST.distNodes && ST.distNodes.host === dist) return ST.distNodes;
    dist.innerHTML = '<div data-pp style="font-weight:700"></div><div data-dp></div><div data-nb style="color:var(--muted)"></div>';
    ST.distNodes = {
      host: dist,
      pp: dist.querySelector('[data-pp]'),
      dp: dist.querySelector('[data-dp]'),
      nb: dist.querySelector('[data-nb]'),
    };
    return ST.distNodes;
  }

  function refreshChartGeom() {
    const host = document.getElementById('drillChartHost');
    if (!host) return;
    const rc = host.getBoundingClientRect();
    ST.chartGeom.hostW = rc.width || 600;
    ST.chartGeom.hostH = rc.height || 400;
    try {
      const rw = ST.chart?.priceScale?.('right')?.width?.();
      if (rw && Number.isFinite(rw)) ST.chartGeom.rightW = Math.max(54, rw);
    } catch {}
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
      return;
    }
    const prevHover = ST.hoverBar;
    if (!param.time || !param.seriesData) {
      ST.hoverBar = null;
    } else {
      const d = param.seriesData.get(ST.candleSeries);
      const idx = d ? ST.barIdxMap.get(d.time) : undefined;
      ST.hoverBar = idx != null ? ST.lastVisibleBars[idx] : null;
    }
    if (ST.hoverBar !== prevHover) renderHud();

    const pt = param.point;
    const refPx = currentPrice();
    const inPane = !!(pt && pt.x >= 0 && pt.y >= 0 && pt.y <= ST.chartGeom.hostH);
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
    const top = (pt.y > ST.chartGeom.hostH - tagH - 18)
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
      const localY = Math.max(8, Math.min(rc.height - 8, e.clientY - rc.top));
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
        const margin = Math.max(0, parseFloat(ST.marginStr) || 0);
        const lev = Math.min(50, Math.max(1, parseFloat(ST.levStr) || 1));
        const pct = ((snapped / d.entry) - 1) * 100;
        const risk = valid && margin > 0 ? margin * lev * Math.abs(d.entry - snapped) / d.entry : null;
        badge.textContent = valid
          ? `↕ 止损 ${fmtPx(snapped, ST.precision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%${risk != null ? ` · 亏 ${risk.toFixed(0)}U` : ''})`
          : `⚠ 止损须在${isShort ? '上方' : '下方'}`;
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

  function destroyChart() {
    if (ST.crossRaf) { cancelAnimationFrame(ST.crossRaf); ST.crossRaf = 0; }
    ST.pendingCross = null;
    if (ST.geomRo) { try { ST.geomRo.disconnect(); } catch {} ST.geomRo = null; }
    if (ST.hostCleanup) { try { ST.hostCleanup(); } catch {} ST.hostCleanup = null; }
    ST.dragStop = null;
    ST.distNodes = null;
    ST.priceLines = [];
    ST.stopLines = [];
    ST.stopFocus = null;
    ST.markersApi = null;
    ST.maSeries = {};
    ST.candleSeries = null;
    ST.volSeries = null;
    if (ST.chart) {
      try { ST.chart.remove(); } catch {}
      ST.chart = null;
    }
  }

  function mountChart() {
    destroyChart();
    const host = document.getElementById('drillChartHost');
    const L = root.LightweightCharts;
    if (!host || !L || !ST.data) return;
    const pal = chartPalette();
    ST.precision = calcPrecision(currentPrice());
    const minMove = Math.pow(10, -ST.precision);
    ST.chart = L.createChart(host, {
      autoSize: true,
      layout: { background: { color: pal.bg }, textColor: pal.ink, fontSize: 11, fontFamily: 'var(--font-mono), monospace' },
      grid: { vertLines: { color: pal.grid }, horzLines: { color: pal.grid } },
      crosshair: { mode: 0 },
      rightPriceScale: { borderColor: pal.border },
      timeScale: {
        borderColor: pal.border,
        rightOffset: 10,
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: ts => fmtAxisLabel(Number(ts), true),
      },
      localization: {
        timeFormatter: ts => fmtAxisLabel(Number(ts), false),
      },
    });
    ST.candleSeries = ST.chart.addSeries(L.CandlestickSeries, {
      upColor: pal.up, downColor: pal.down,
      borderUpColor: pal.up, borderDownColor: pal.down,
      wickUpColor: pal.up, wickDownColor: pal.down,
      priceFormat: { type: 'price', precision: ST.precision, minMove },
    });
    ST.volSeries = ST.chart.addSeries(L.HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
      lastValueVisible: false,
      priceLineVisible: false,
    });
    ST.volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

    for (const [period, color] of [[20, pal.ma20], [60, pal.ma60], [120, pal.ma120]]) {
      ST.maSeries[period] = ST.chart.addSeries(L.LineSeries, {
        color,
        lineWidth: 1.2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        visible: !!ST.maOn[period],
      });
    }
    if (typeof L.createSeriesMarkers === 'function') {
      ST.markersApi = L.createSeriesMarkers(ST.candleSeries, []);
    }
    refreshChartGeom();
    if (typeof ResizeObserver !== 'undefined') {
      ST.geomRo = new ResizeObserver(refreshChartGeom);
      ST.geomRo.observe(host);
    }
    ST.hostCleanup = bindHostDrag(host);
    ST.chart.subscribeCrosshairMove(param => {
      ST.pendingCross = param;
      if (!ST.crossRaf) ST.crossRaf = requestAnimationFrame(flushCrosshair);
    });
    ST.chart.subscribeClick(param => {
      if (Date.now() < ST.dragSuppressUntil) return;
      if (!param?.point || !ST.candleSeries) return;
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

  function applyChartTheme() {
    if (!ST.chart || !ST.candleSeries) return;
    const pal = chartPalette();
    ST.chart.applyOptions({
      layout: { background: { color: pal.bg }, textColor: pal.ink },
      grid: { vertLines: { color: pal.grid }, horzLines: { color: pal.grid } },
      rightPriceScale: { borderColor: pal.border },
      timeScale: { borderColor: pal.border },
    });
    ST.candleSeries.applyOptions({
      upColor: pal.up, downColor: pal.down,
      borderUpColor: pal.up, borderDownColor: pal.down,
      wickUpColor: pal.up, wickDownColor: pal.down,
    });
    if (ST.maSeries[20]) ST.maSeries[20].applyOptions({ color: pal.ma20 });
    if (ST.maSeries[60]) ST.maSeries[60].applyOptions({ color: pal.ma60 });
    if (ST.maSeries[120]) ST.maSeries[120].applyOptions({ color: pal.ma120 });
    if (ST.volSeries && ST.lastVisibleBars.length) {
      ST.volSeries.setData(ST.lastVisibleBars.map(b => ({
        time: b.time, value: b.volume || 0, color: b.close >= b.open ? pal.upVol : pal.downVol,
      })));
    }
    renderPriceLines();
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
      addLine(ST.ctx.refDayClose, 'D0收', pal.ref, 3, 1);
    }
    const bridge = B();
    const openPos = bridge ? bridge.getPositions() : [];
    for (const pos of openPos) {
      const avg = bridge.posAvgEntry(pos);
      addLine(avg, `#${pos.id}${pos.side}${pos.entry_tf ? '·' + pos.entry_tf : ''}`, pal.entry, 2, 1);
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
    requestAnimationFrame(refreshChartGeom);
  }

  function renderMarkers() {
    if (!ST.markersApi || !ST.data || !ST.lastVisibleBars.length) return;
    const step = C().TF_SEC[ST.tf] || 900;
    const validTimes = new Set(ST.lastVisibleBars.map(b => b.time));
    const list = [];
    // D0 收盘基准柱标记
    const d0Bucket = Math.floor((ST.data.baseDayEnd - 900) / step) * step;
    if (validTimes.has(d0Bucket)) {
      list.push({
        time: d0Bucket, position: 'belowBar', color: chartPalette().ref, shape: 'circle', text: 'D0收',
      });
    }
    for (const m of ST.markers) {
      const bk = Math.floor(m.exactT / step) * step;
      if (!validTimes.has(bk)) continue;
      list.push({ time: bk, position: m.position, color: m.color, shape: m.shape, text: m.text });
    }
    list.sort((a, b) => a.time - b.time);
    ST.markersApi.setMarkers(list);
  }

  function syncChartData(fitRange = false) {
    if (!ST.data) return;
    if (!ST.chart) mountChart();
    if (!ST.candleSeries) return;
    const bars = C().buildVisibleSeries({
      bars15m: ST.data.bars15m,
      bars4hBg: ST.data.bars4hBg,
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
    renderPriceLines({ updateFocus: true, autoScaleNow: fitRange });
    renderMarkers();
    if (fitRange && bars.length) {
      const span = ST.tf === '4H' ? 72 : (ST.tf === '1H' ? 84 : 96);
      ST.chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, bars.length - span),
        to: bars.length + 8,
      });
    } else if (bars.length) {
      const vr = ST.chart.timeScale().getVisibleLogicalRange();
      if (vr && vr.to >= bars.length - 12) {
        const w = Math.max(20, vr.to - vr.from);
        ST.chart.timeScale().setVisibleLogicalRange({ from: bars.length - w + 6, to: bars.length + 6 });
      }
    }
    renderHud();
  }

  function renderHud() {
    const el = document.getElementById('drillHud');
    if (!el || !ST.data) return;
    const b = ST.hoverBar || ST.lastVisibleBars[ST.lastVisibleBars.length - 1];
    if (!b) { el.innerHTML = ''; return; }
    const pal = chartPalette();
    const chg = b.open > 0 ? ((b.close - b.open) / b.open) * 100 : 0;
    const cls = b.close >= b.open ? 'de-up' : 'de-down';
    const maBtns = [[20, pal.ma20], [60, pal.ma60], [120, pal.ma120]].map(([p, col]) =>
      `<button type="button" class="de-ma-btn${ST.maOn[p] ? ' on' : ''}" data-de="ma" data-p="${p}" style="color:${col}">MA${p}</button>`
    ).join('');
    el.innerHTML = `
      <div class="de-hud-box">
        <b>${esc(fmtAxisLabel(b.time, false))}</b>
        ${b.forming ? '<span class="de-forming">未收盘</span>' : ''}
        <span>开 <b>${fmtPx(b.open, ST.precision)}</b></span>
        <span>高 <b>${fmtPx(b.high, ST.precision)}</b></span>
        <span>低 <b>${fmtPx(b.low, ST.precision)}</b></span>
        <span>收 <b class="${cls}">${fmtPx(b.close, ST.precision)}</b></span>
        <span class="${cls}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span>
        <span>${maBtns}</span>
      </div>`;
  }

  function renderPickBanner() {
    const wrap = document.getElementById('drillChartWrap');
    const tip = document.getElementById('drillPickTip');
    if (wrap) wrap.classList.toggle('is-picking', !!ST.pickingStop);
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
    const plan = currentPlan();
    const statusTxt = d ? fmtStatus(d.cursorEndSec) : '加载中…';
    const atEnd = !d || d.cursorEndSec >= d.maxEndSec || ST.loading || ST.returning;
    const nextLbl = ST.extending ? '续载中…' : `▶ 下一根 ${ST.tf}`;
    const unit = (!blind && d && d.kind !== 'crypto') ? '日' : '天';
    const retLbl = ST.returning ? '结算中…'
      : (plan.daysAdvanced === 0 ? '返回日线'
        : (plan.needFinishPartialDay
          ? `结清当天并返回 (+${plan.daysAdvanced}${unit})`
          : `返回日线 (+${plan.daysAdvanced}${unit})`));
    const zoneTag = d?.session === 'us_et' ? '16:00 ET' : 'UTC';
    const kindTag = d && d.kind !== 'crypto' ? ' · 永续 24/7' : '';
    const titleHtml = blind
      ? `🔬 <span class="de-title-txt">精细入场下钻</span><span class="de-tag">盲测 · 仅向未来</span>`
      : `🔬 <span class="de-title-txt">${esc(ST.ctx?.sym || '')} 下钻</span><span class="de-tag is-replay">复盘 · ${zoneTag}${kindTag}</span>`;
    const clockTip = plan.needFinishPartialDay
      ? `当前交易日尚未收盘，剩余 ${plan.remainM15} 根 15m`
      : (blind ? '当前已揭示游标 (相对时间)' : `当前已揭示游标 (${zoneTag})`);
    el.innerHTML = `
      <div class="de-hl">
        <span class="de-title">${titleHtml}</span>
        <div class="de-seg" role="tablist" aria-label="下钻周期">
          ${C().TIMEFRAMES.map((tf, i) => `<button type="button" data-de="tf" data-tf="${tf}" class="${ST.tf === tf ? 'active' : ''}"${ST.loading ? ' disabled' : ''}>${tf}<kbd>${i + 1}</kbd></button>`).join('')}
        </div>
        <span class="de-clock${plan.daysAdvanced > 0 ? ' is-fwd' : ''}" title="${esc(clockTip)}">${esc(statusTxt)}${plan.needFinishPartialDay ? ` · 余 ${plan.remainM15} 根` : ''}</span>
      </div>
      <div class="de-hr">
        <button type="button" class="btn btn-primary" data-de="step"${atEnd || ST.extending ? ' disabled' : ''} title="快捷键 → 或空格（按当前周期推进 1 根，并逐根 15m 校验止损）">${nextLbl}</button>
        <button type="button" class="btn" data-de="finish-day"${atEnd || ST.extending ? ' disabled' : ''} title="逐根 15m 推进至当前/下一交易日收盘">${plan.needFinishPartialDay ? '⏩ 收完本日' : '⏩ 推完1日'}</button>
        <button type="button" class="btn${plan.daysAdvanced > 0 ? ' btn-outline' : ''}" data-de="return"${ST.returning ? ' disabled' : ''} title="快捷键 Esc">${retLbl}</button>
      </div>`;
  }

  function renderBanners() {
    const el = document.getElementById('drillBanners');
    if (!el) return;
    const parts = [];
    const blind = isBlind();
    if (ST.confirmReturn && ST.data) {
      const plan = currentPlan();
      const wkNote = (!blind && plan.remainM15 > 96) ? '（含周末/休市 24/7 永续时段）' : '';
      parts.push(`<div class="de-banner">
        <span>⚠ 当前停在 <b>${esc(fmtStatus(ST.data.cursorEndSec))}</b>，返回日线将自动用剩余 <b>${plan.remainM15}</b> 根 15m 走完本交易日${wkNote}并校验止损/爆仓（日线进度 +${plan.daysAdvanced} ${(!blind && ST.data.kind !== 'crypto') ? '日' : '天'}）。</span>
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
        <span>ℹ 公开 ${esc(ST.data.source)} 与主图日线收盘基准存在 <b>${s}${ST.data.basisPct.toFixed(2)}%</b> 基差（${reason}），止损与成交均以小周期实价结算。</span>
      </div>`);
    }
    el.innerHTML = parts.join('');
  }

  function renderStateMask() {
    const el = document.getElementById('drillStateMask');
    if (!el) return;
    if (ST.loading) {
      el.hidden = false;
      el.innerHTML = `<b>正在按需拉取 4H / 15m 公开行情…</b><p>仅拉取 D-6 ~ D+3 窗口（约 1 次请求，零后端、不预装全量数据）。</p>`;
    } else if (ST.error) {
      el.hidden = false;
      el.innerHTML = `<b>⚠ 无法加载小周期行情</b><p>${esc(ST.error)}</p><div class="de-banner-acts"><button type="button" class="btn btn-primary" data-de="retry">重试</button><button type="button" class="btn" data-de="return">返回日线</button></div>`;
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

  function renderSide() {
    const el = document.getElementById('drillSide');
    if (!el) return;
    const bridge = B();
    const px = currentPrice();
    const bal = bridge ? bridge.getBalance() : 0;
    const eq = bridge ? bridge.getEquity(px) : 0;
    const plan = currentPlan();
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
      const editing = ST.editStopPid === pos.id;
      return `<div class="de-pos">
        <div class="de-pos-h">
          <span><b>#${pos.id}</b> <span class="${pos.side === '空' ? 'de-down' : 'de-up'}">${pos.side}</span> <span class="drill-tf-pill is-xs">${esc(pos.entry_tf || '1D')}</span></span>
          <b class="${cls}">${fmtU(pnl, true)} (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%${rv != null ? ' · ' + (rv >= 0 ? '+' : '') + rv.toFixed(2) + 'R' : ''})</b>
        </div>
        <div class="de-field-row de-note">
          <span>均价 <b>${fmtPx(avg, ST.precision)}</b></span>
          <span>止损 <b>${pos.stop > 0 ? fmtPx(pos.stop, ST.precision) : '未设'}</b></span>
          <span>本金 <b>${fmtU(cap)}</b></span>
        </div>
        ${editing ? `<div class="de-inp-wrap">
          <input type="number" step="any" class="de-inp" id="drillEditStopInp" value="${esc(ST.editStopStr)}" placeholder="新止损价">
          <button type="button" class="btn" data-de="pick-pos-stop" data-pid="${pos.id}" title="点图选取">🎯</button>
          <button type="button" class="btn btn-primary" data-de="save-pos-stop" data-pid="${pos.id}">保存</button>
          <button type="button" class="btn" data-de="cancel-pos-stop">✕</button>
        </div>` : `<div class="de-pos-acts">
          <button type="button" class="btn" data-de="be-pos" data-pid="${pos.id}">🛡 推保本</button>
          <button type="button" class="btn" data-de="edit-pos-stop" data-pid="${pos.id}">✎ 改损</button>
          <button type="button" class="btn" data-de="close-pos" data-pid="${pos.id}" data-r="0.5">平50%</button>
          <button type="button" class="btn btn-danger" data-de="close-pos" data-pid="${pos.id}" data-r="1">全平</button>
        </div>`}
      </div>`;
    }).join('') : '<div class="de-note">当前无持仓。按 <kbd>→</kbd> 步进观察结构，找到窄止损买点后开单。</div>';

    const logHtml = ST.events.length ? ST.events.map(ev =>
      `<div class="de-log-row ${ev.kind}"><span class="t">${esc(ev.tStr)}</span><span>${esc(ev.text)}</span></div>`
    ).join('') : '<div class="de-note">暂无本轮操作记录。</div>';

    el.innerHTML = `
      <div class="de-acct">
        <div><small>可用保证金</small><b>${fmtU(bal)}</b></div>
        <div><small>实时净值</small><b>${fmtU(eq)}</b></div>
        <div><small>剩余日线</small><b>${remDays} 天</b></div>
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
        ${atBase ? `<div class="de-note">提示：当前停在${isBlind() ? ' D0 ' : ''}收盘基准（与主图一致），点「下一根」可推进到后续行情。</div>` : ''}
        <button type="button" class="de-submit ${isShort ? 'short' : 'long'}" data-de="open"${ST.loading || !ST.data || !(px > 0) ? ' disabled' : ''}>
          确认${ST.side === '空' ? '做空' : '做多'} · ${esc(ST.tf)}
        </button>
      </div>

      <div class="de-card">
        <div class="de-card-h"><span>当前持仓 (${openPos.length})</span><span class="de-note">按 15m 逐根判止损</span></div>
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
            <div class="de-hud" id="drillHud"></div>
            <div class="de-chart-host" id="drillChartHost"></div>
            <div class="dist-tag" id="drillDistTag" aria-hidden="true"></div>
            <div class="stop-drag-badge tnum is-dn" id="drillDragBadge" hidden></div>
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
    const bars = C().sliceBarsBetween(ST.data.bars15m, fromEndSec, toEndSec);
    const hits = [];
    for (const b of bars) {
      const openPos = bridge.getPositions();
      if (!openPos.length) break;
      for (const pos of openPos) {
        const res = C().evaluateBarRisk(pos, b, bridge.pnlOf, bridge.posMargin);
        if (res.maxR != null) pos.maxR = res.maxR;
        if (res.minR != null) pos.minR = res.minR;
        if (res.triggered) {
          const sess = sessionForBar(b.time);
          const dayOpen = sess.dayOpenSec;
          const stepAt = (ST.ctx?.step || 0) + sess.step;
          const out = bridge.stopOut(pos, res.execPx, res.pnl, dayOpen, b.time, '15m', res.reason, stepAt);
          if (out) {
            ST.stoppedCount++;
            hits.push({ pos, res, rec: out.rec });
            ST.markers.push({
              exactT: b.time,
              position: pos.side === '多' ? 'belowBar' : 'aboveBar',
              color: chartPalette().stop,
              shape: 'circle',
              text: `#${pos.id}${res.reason === '触发止损' ? '损' : '爆'}`,
            });
            logEvent('stop', `#${pos.id} ${pos.side} ${res.reason} @ ${fmtPx(res.execPx, ST.precision)} (${fmtU(res.pnl, true)})`, b.time + C().M15_SEC);
          }
        }
      }
    }
    if (hits.length && !silent) {
      root.showToast?.(`⚠ 触发 ${hits.length} 笔止损/强平（按 15m 逐根判定）`, 'warn', 2600);
    }
    return hits;
  }

  async function ensureLoadedTo(targetEndSec) {
    if (!ST.data || ST.data.loadedEndSec >= targetEndSec || ST.data.loadedEndSec >= ST.data.maxEndSec) return;
    if (ST.extending) return;
    ST.extending = true;
    renderHeader();
    try {
      await C().extendForward(ST.data, {
        untilSec: Math.min(ST.data.maxEndSec, Math.max(targetEndSec, ST.data.loadedEndSec + C().EXTEND_M15_DAYS * C().DAY_SEC)),
        signal: ST.abortCtrl?.signal,
      });
    } catch (err) {
      if (err?.name !== 'AbortError') {
        root.showToast?.('⚠ 续载后续 15m 行情失败：' + (err?.message || '网络异常'), 'warn', 2800);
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
    // 距离已加载末尾 ≤ 12 小时时后台预续载
    if (ST.data.loadedEndSec - ST.data.cursorEndSec <= 48 * C().M15_SEC && ST.data.loadedEndSec < ST.data.maxEndSec) {
      ensureLoadedTo(ST.data.cursorEndSec + C().EXTEND_M15_DAYS * C().DAY_SEC);
    }
    refreshAll();
    return hits;
  }

  async function stepOne() {
    if (!ST.data || ST.loading || ST.returning || ST.extending) return;
    if (ST.data.cursorEndSec >= ST.data.maxEndSec) {
      root.showToast?.('已达本局剩余步数上限，请点击「返回日线」结算', 'info', 2200);
      return;
    }
    const next = C().nextCursorEnd(ST.data.cursorEndSec, ST.tf, ST.data.maxEndSec);
    await advanceTo(next);
  }

  async function finishCurrentDay() {
    if (!ST.data || ST.loading || ST.returning || ST.extending) return;
    if (ST.data.cursorEndSec >= ST.data.maxEndSec) return;
    const next = C().nextDayEnd(ST.data.cursorEndSec, ST.data.maxEndSec, ST.data.sessions);
    await advanceTo(next);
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
    const bar = current15mBar();
    const exactT = bar ? bar.time : (ST.data.cursorEndSec - C().M15_SEC);
    const dayOpen = sessionForBar(exactT).dayOpenSec;
    const stepAt = currentDailyStep();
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

  function submitClosePos(pid, ratio) {
    const bridge = B();
    const px = currentPrice();
    if (!bridge || !ST.data || !(px > 0)) return;
    const pos = bridge.getPositions().find(p => p.id === pid);
    if (!pos) return;
    const bar = current15mBar();
    const exactT = bar ? bar.time : (ST.data.cursorEndSec - C().M15_SEC);
    const dayOpen = sessionForBar(exactT).dayOpenSec;
    const stepAt = currentDailyStep();
    const out = bridge.close(pos, ratio, px, dayOpen, exactT, ST.tf, ratio >= 1 ? `下钻 ${ST.tf} 平仓` : `下钻 ${ST.tf} 减仓`, stepAt);
    if (!out) return;
    if (ratio >= 1) ST.closedCount++;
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
    if (plan.daysAdvanced === 0) {
      const opened = ST.openedCount;
      const baseEnd = ST.data?.baseDayEnd;
      closeImmediate();
      root.commitDrillAdvance?.(0, baseEnd);
      if (opened > 0) root.showToast?.(`✓ 已返回日线 · 新增 ${opened} 笔下钻仓位`, 'ok', 1800);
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
      const stopped = ST.stoppedCount;
      const unit = (!isBlind() && ST.data?.kind !== 'crypto') ? '日' : '天';
      closeImmediate();
      root.commitDrillAdvance?.(daysAdv, targetDayEnd);
      if (settleHits.length) {
        root.showToast?.(`⚠ 返回日线 (+${daysAdv} ${unit}) · 结清当天剩余时段触发 ${settleHits.length} 笔止损/强平`, 'warn', 3200);
      } else {
        const extra = [];
        if (opened) extra.push(`开仓 ${opened} 笔`);
        if (stopped) extra.push(`止损 ${stopped} 笔`);
        root.showToast?.(`✓ 已返回日线 (+${daysAdv} ${unit})${extra.length ? ' · ' + extra.join(' / ') : ''}`, 'ok', 2200);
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
    ST.returning = false;
    ST.confirmReturn = false;
    ST.pickingStop = null;
    ST.editStopPid = null;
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
      ST.data = await C().loadInitialWindow(ST.ctx.sym, ST.ctx.dayOpenSec, {
        refDayClose: ST.ctx.refDayClose,
        futureDayOpens: ST.ctx.futureDayOpens,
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
    ST.error = '';
    ST.confirmReturn = false;
    ST.pickingStop = null;
    ST.editStopPid = null;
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
    ST.selectedTags = new Set();
    ST.tagsExpanded = false;
    ST.events = [];
    ST.markers = [];
    ST.openedCount = 0;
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
      const tf = btn.dataset.tf;
      if (C().TIMEFRAMES.includes(tf) && tf !== ST.tf) {
        ST.tf = tf;
        ST.hoverBar = null;
        renderHeader();
        syncChartData(true);
        renderSide();
      }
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
        renderPriceLines({ updateFocus: true, autoScaleNow: true });
        renderSide();
      }
    } else if (act === 'stop-bar') {
      selectStopTier('bar', true);
    } else if (act === 'lev') {
      ST.levStr = String(btn.dataset.val || 5);
      renderSide();
    } else if (act === 'risk-size') {
      const px = currentPrice();
      const sp = parseFloat(ST.stopStr);
      const lev = Math.min(50, Math.max(1, parseFloat(ST.levStr) || 1));
      const pct = Number(btn.dataset.pct) || 1;
      const valid = Number.isFinite(sp) && sp > 0 && px > 0 && (ST.side === '空' ? sp > px : sp < px);
      if (!valid) { root.showToast?.('⚠ 请先设置有效止损价再按风险算仓', 'warn', 2000); return; }
      const eq = B()?.getEquity?.(px) || 0;
      const bal = B()?.getBalance?.() || 0;
      const budget = eq * pct / 100;
      const dist = Math.abs(px - sp) / px;
      const m = Math.min(bal, Math.max(1, Math.floor((budget / (dist * lev)) * 100) / 100));
      ST.marginStr = String(m);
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
      renderPriceLines({ updateFocus: true });
      updateRiskSummaryOnly();
    } else if (t.id === 'drillMarginInp') {
      ST.marginStr = t.value;
      updateRiskSummaryOnly();
    } else if (t.id === 'drillLevInp') {
      ST.levStr = t.value;
      updateRiskSummaryOnly();
    } else if (t.id === 'drillEditStopInp') {
      ST.editStopStr = t.value;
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
    if (!ST.open || ST.loading || ST.returning) return;
    if (root.isPostTradeTagOpen?.() || root.isTagStudioOpen?.()) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
    if (e.key === 'ArrowRight' || e.key === ' ') {
      e.preventDefault();
      e.stopImmediatePropagation();
      stepOne();
    } else if (e.key === '1' || e.key === '2' || e.key === '3') {
      const tf = C().TIMEFRAMES[Number(e.key) - 1];
      if (tf && tf !== ST.tf) {
        e.preventDefault();
        ST.tf = tf;
        ST.hoverBar = null;
        renderHeader();
        syncChartData(true);
        renderSide();
      }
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

  window.addEventListener('chanlun:theme-changed', () => {
    if (ST.open) applyChartTheme();
  });

  root.openDrillEntry = openDrillEntry;
  root.requestCloseDrillEntry = requestClose;
  root.closeDrillEntry = ({ force = false } = {}) => { if (force) closeImmediate(); else requestClose(); };
  root.isDrillEntryOpen = () => ST.open;
  root.setupDrillEntry = () => { ensureStyles(); };
  root.DrillEntryDebug = { getState: () => ST };
})(typeof window !== 'undefined' ? window : globalThis);
