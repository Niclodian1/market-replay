// js/03-pane-layout.js — LW v5 原生 Multi-Pane 布局管理 (默认副图合计 : 主图 = 1 : 3，自动兼容 v4.2 回退)
const PANE_DEFAULTS = { volume: 78, macd: 108 };
const PANE_MIN_HEIGHT = 48;
const PANE_HEIGHT_KEY = 'chanlun.pane.heights.v2';
const PANE_STRETCH_KEY = 'chanlun.pane.stretch.v2';
// 默认比例：主图 3.0 (75%) : 副图合计 1.0 (25% = 成交量 0.42 + MACD 0.58) → 严格 1 : 3
const PANE_STRETCH_DEFAULTS = { main: 3.0, volume: 0.42, macd: 0.58 };
const paneHeights = { ...PANE_DEFAULTS };
let paneCustomStretch = null; // { volume, macd } 仅在用户主动拖动分隔条时写入
let _lastAppliedStretch = null;
const subPaneVisible = { volume: true, macd: true };
const subPanePauseReasons = new Set();
const subPanes = () => [['volume', volumeChart], ['macd', macdChart]];
let paneLayoutFrame = 0;

function computePaneStretchFactors(volOn, macdOn, custom){
  const main = PANE_STRETCH_DEFAULTS.main;
  if (!volOn && !macdOn) return { main: 1, volume: 0, macd: 0 };
  if (volOn && macdOn){
    const v = Number.isFinite(custom?.volume) && custom.volume >= 0.12 && custom.volume <= 1.8
      ? custom.volume : PANE_STRETCH_DEFAULTS.volume;
    const m = Number.isFinite(custom?.macd) && custom.macd >= 0.12 && custom.macd <= 1.8
      ? custom.macd : PANE_STRETCH_DEFAULTS.macd;
    return { main, volume: v, macd: m };
  }
  if (macdOn){
    const m = Number.isFinite(custom?.macd) && custom.macd >= 0.15 && custom.macd <= 1.8
      ? custom.macd : 1.0; // 单开 MACD 时仍保持 副图:主图 = 1:3 (25% : 75%)
    return { main, volume: 0, macd: m };
  }
  const v = Number.isFinite(custom?.volume) && custom.volume >= 0.15 && custom.volume <= 1.8
    ? custom.volume : 0.75; // 单开成交量保持清爽 1:4 (20% : 80%)
  return { main, volume: v, macd: 0 };
}
window.computePaneStretchFactors = computePaneStretchFactors;

function isSubPanePaused(){
  return subPanePauseReasons.size > 0;
}

function setSubPanePause(reason, paused){
  const key = String(reason || 'default');
  const prev = isSubPanePaused();
  if (paused) subPanePauseReasons.add(key);
  else subPanePauseReasons.delete(key);
  const next = isSubPanePaused();
  if (prev === next) return;
  if (typeof IS_LWC_V5 !== 'undefined' && IS_LWC_V5){
    _applyV5PaneLayout();
    return;
  }
  for (const [id] of subPanes()){
    const el = document.getElementById(id);
    const handle = document.querySelector(`.pane-resizer[data-pane="${id}"]`);
    const show = !next && subPaneVisible[id];
    if (el){
      if (!show) el.style.width = Math.max(100, el.clientWidth) + 'px';
      el.classList.toggle('pane-off', !show);
      el.setAttribute('aria-hidden', String(!show));
    }
    if (handle) handle.hidden = !show;
  }
  fitPaneHeights();
  alignPanes();
  schedulePaneLayout();
}
window.setSubPanePause = setSubPanePause;
window.setQuickOrderSubPanePause = paused => setSubPanePause('quick-order', paused);

function _applyV5PaneLayout(){
  if (typeof IS_LWC_V5 === 'undefined' || !IS_LWC_V5) return;
  try {
    const paused = isSubPanePaused();
    const volOn = !paused && subPaneVisible.volume;
    const macdOn = !paused && subPaneVisible.macd;
    const f = computePaneStretchFactors(volOn, macdOn, paneCustomStretch);
    const prev = _lastAppliedStretch || (typeof chart !== 'undefined' ? chart._initV5Stretch : null);
    let nextIdx = 1;
    const volPaneIdx = volOn ? nextIdx++ : 0;
    const macdPaneIdx = macdOn ? nextIdx++ : 0;

    if (
      prev &&
      prev.volOn === volOn &&
      prev.macdOn === macdOn &&
      prev.main === f.main &&
      prev.volume === f.volume &&
      prev.macd === f.macd &&
      chart.panes().length === nextIdx &&
      (!volumeChart?._isFacade || volumeChart._paneIdx === volPaneIdx) &&
      (!macdChart?._isFacade || macdChart._paneIdx === macdPaneIdx)
    ) {
      _lastAppliedStretch = { volOn, macdOn, ...f };
      return;
    }

    // 动态分配窗格编号: 隐藏的副图移回 Pane 0 并设 visible:false, 依赖 preserveEmptyPane(false) 无缝收起空白区
    if (typeof volumeSeries !== 'undefined' && volumeSeries.moveToPane){
      volumeSeries.applyOptions({ visible: volOn });
      volumeSeries.moveToPane(volPaneIdx);
    }
    if (typeof macdHistSeries !== 'undefined' && macdHistSeries.moveToPane){
      macdHistSeries.applyOptions({ visible: macdOn });
      macdLineSeries.applyOptions({ visible: macdOn });
      macdSignalSeries.applyOptions({ visible: macdOn });
      macdHistSeries.moveToPane(macdPaneIdx);
      macdLineSeries.moveToPane(macdPaneIdx);
      macdSignalSeries.moveToPane(macdPaneIdx);
    }
    // 清理多余空窗格并按比例 stretchFactor 精确分配高度（避免 setHeight 把差值平摊撑大 MACD）
    const panes = chart.panes();
    for (let i = panes.length - 1; i >= nextIdx; i--){
      try { panes[i].setPreserveEmptyPane?.(false); } catch {}
      try { chart.removePane?.(i); } catch {}
    }
    const curPanes = chart.panes();
    if (curPanes[0]) curPanes[0].setStretchFactor?.(f.main);
    if (volOn && curPanes[volPaneIdx]) curPanes[volPaneIdx].setStretchFactor?.(f.volume);
    if (macdOn && curPanes[macdPaneIdx]) curPanes[macdPaneIdx].setStretchFactor?.(f.macd);
    _lastAppliedStretch = { volOn, macdOn, ...f };
    if (volumeChart && volumeChart._isFacade) volumeChart._paneIdx = volPaneIdx;
    if (macdChart && macdChart._isFacade) macdChart._paneIdx = macdPaneIdx;
  } catch (e) {
    console.warn('[pane-layout v5]', e);
  }
}

function schedulePaneLayout(){
  if (typeof IS_LWC_V5 !== 'undefined' && IS_LWC_V5) return; // v5 autoSize + 原生多窗格无需手算
  if (paneLayoutFrame) return;
  paneLayoutFrame = requestAnimationFrame(() => {
    paneLayoutFrame = 0;
    fitPaneHeights();
    alignPanes();
  });
}

function fitPaneHeights(){
  if (typeof IS_LWC_V5 !== 'undefined' && IS_LWC_V5) return;
  const box = document.querySelector('.chart-box');
  const visible = subPanes().filter(([id]) => !document.getElementById(id)?.classList.contains('pane-off'));
  if (!visible.length || !box?.clientHeight) return;
  const compact = window.innerWidth <= 900;
  const minH = compact ? 48 : PANE_MIN_HEIGHT;
  const minMain = compact ? 220 : 160;
  const handlesHeight = visible.reduce((sum, [id]) => sum + (document.querySelector(`.pane-resizer[data-pane="${id}"]`)?.offsetHeight || 0), 0);
  const budget = Math.max(visible.length * minH, box.clientHeight - minMain - handlesHeight);
  const baseHeight = id => compact ? Math.min(paneHeights[id], id === 'volume' ? 60 : 72) : paneHeights[id];
  const requested = visible.reduce((sum, [id]) => sum + baseHeight(id), 0);
  const spare = Math.max(0, budget - visible.length * minH);
  const extra = requested - visible.length * minH;
  for (const [id] of visible){
    const req = baseHeight(id);
    const height = requested > budget && extra > 0
      ? minH + Math.floor((req - minH) * spare / extra)
      : req;
    const el = document.getElementById(id);
    if (el) el.style.height = height + 'px';
  }
}

function alignPanes(){
  // LW v5 单实例 Multi-Pane 已原生像素级对齐, 零布局抖动
  if (typeof IS_LWC_V5 !== 'undefined' && IS_LWC_V5) return;
  const width = chart.timeScale().width();
  if (!Number.isFinite(width) || width < 100) return;
  const range = chart.timeScale().getVisibleLogicalRange();
  if (typeof holdSyncLock === 'function') holdSyncLock();
  else _syncingRange = true;
  try {
    for (const [id, sub] of subPanes()){
      if (!paneReady(id)) continue;
      const el = document.getElementById(id);
      const rawTarget = Math.max(100, Math.round(width + sub.priceScale('right').width()));
      const target = rawTarget - (rawTarget % 2);
      if (el.style.width !== target + 'px') el.style.width = target + 'px';
      const rawH = el.clientHeight;
      const height = rawH - (rawH % 2);
      const options = sub.options();
      if (options.autoSize || Math.abs((options.width || 0) - target) >= 2 || Math.abs((options.height || 0) - height) >= 2){
        sub.applyOptions({ autoSize: false, width: target, height });
      }
      if (range && Number.isFinite(range.from) && Number.isFinite(range.to) && range.to > range.from){
        const current = sub.timeScale().getVisibleLogicalRange();
        if (!current || Math.abs(current.from - range.from) > 1e-4 || Math.abs(current.to - range.to) > 1e-4){
          sub.timeScale().setVisibleLogicalRange(range);
        }
      }
    }
  } finally {
    if (typeof holdSyncLock !== 'function') _syncingRange = false;
  }
}

function setSubPaneVisible(id, visible){
  subPaneVisible[id] = !!visible;
  const button = document.querySelector(`#overlayToggle button[data-ov="${id === 'volume' ? 'vol' : 'macd'}"]`);
  if (button) button.setAttribute('aria-pressed', String(!!visible));
  if (typeof IS_LWC_V5 !== 'undefined' && IS_LWC_V5){
    _applyV5PaneLayout();
    return;
  }
  const el = document.getElementById(id);
  const handle = document.querySelector(`.pane-resizer[data-pane="${id}"]`);
  if (!el) return;
  if (!visible) el.style.width = Math.max(100, el.clientWidth) + 'px';
  el.classList.toggle('pane-off', !visible);
  el.setAttribute('aria-hidden', String(!visible));
  if (handle) handle.hidden = !visible;
  fitPaneHeights();
  alignPanes();
  schedulePaneLayout();
}

function savePaneHeights(){
  try { localStorage.setItem(PANE_HEIGHT_KEY, JSON.stringify(paneHeights)); } catch {}
}
function savePaneStretch(){
  try {
    if (paneCustomStretch) localStorage.setItem(PANE_STRETCH_KEY, JSON.stringify(paneCustomStretch));
    else localStorage.removeItem(PANE_STRETCH_KEY);
  } catch {}
}
function resetPaneLayout(){
  paneCustomStretch = null;
  savePaneStretch();
  if (typeof IS_LWC_V5 !== 'undefined' && IS_LWC_V5) _applyV5PaneLayout();
  else {
    Object.assign(paneHeights, PANE_DEFAULTS);
    savePaneHeights();
    fitPaneHeights();
    alignPanes();
  }
}
window.resetPaneLayout = resetPaneLayout;

function setupPaneLayout(){
  try {
    const storedStretch = JSON.parse(localStorage.getItem(PANE_STRETCH_KEY) || 'null');
    if (storedStretch && typeof storedStretch === 'object'){
      const v = Number(storedStretch.volume), m = Number(storedStretch.macd);
      if ((Number.isFinite(v) && v >= 0.12 && v <= 1.8) || (Number.isFinite(m) && m >= 0.12 && m <= 1.8)){
        paneCustomStretch = {
          volume: Number.isFinite(v) ? v : PANE_STRETCH_DEFAULTS.volume,
          macd: Number.isFinite(m) ? m : PANE_STRETCH_DEFAULTS.macd,
        };
      }
    }
  } catch {}
  try {
    const stored = JSON.parse(localStorage.getItem(PANE_HEIGHT_KEY) || '{}');
    for (const id of Object.keys(PANE_DEFAULTS)){
      if (Number.isFinite(stored?.[id]) && stored[id] >= PANE_MIN_HEIGHT){
        paneHeights[id] = Math.min(800, stored[id]);
      }
    }
  } catch {}

  if (typeof IS_LWC_V5 !== 'undefined' && IS_LWC_V5){
    // 隐藏旧版独立副图 DOM 容器与手写分隔条, 由 LW v5 原生多窗格全权接管
    for (const sel of ['#volume', '#macd', '.pane-resizer']){
      document.querySelectorAll(sel).forEach(el => { el.hidden = true; });
    }
    _applyV5PaneLayout();
    // 监听原生分隔条拖拽：仅当比例确实变化时按相对主图=3.0 归一化保存用户自定义比例
    document.getElementById('chart')?.addEventListener('pointerup', () => {
      if (isSubPanePaused()) return;
      try {
        const panes = chart.panes();
        const mainF = panes[0]?.getStretchFactor?.();
        if (!(mainF > 0)) return;
        const scale = PANE_STRETCH_DEFAULTS.main / mainF;
        let changed = false;
        const next = {
          volume: paneCustomStretch?.volume ?? PANE_STRETCH_DEFAULTS.volume,
          macd: paneCustomStretch?.macd ?? PANE_STRETCH_DEFAULTS.macd,
        };
        if (subPaneVisible.volume && volumeChart?._paneIdx > 0 && panes[volumeChart._paneIdx]){
          const vf = panes[volumeChart._paneIdx].getStretchFactor?.() * scale;
          if (Number.isFinite(vf) && vf >= 0.12 && vf <= 1.8 && Math.abs(vf - (_lastAppliedStretch?.volume ?? next.volume)) > 0.02){
            next.volume = +vf.toFixed(3);
            changed = true;
          }
        }
        if (subPaneVisible.macd && macdChart?._paneIdx > 0 && panes[macdChart._paneIdx]){
          const mf = panes[macdChart._paneIdx].getStretchFactor?.() * scale;
          if (Number.isFinite(mf) && mf >= 0.12 && mf <= 1.8 && Math.abs(mf - (_lastAppliedStretch?.macd ?? next.macd)) > 0.02){
            next.macd = +mf.toFixed(3);
            changed = true;
          }
        }
        if (changed){
          paneCustomStretch = next;
          _lastAppliedStretch = { ..._lastAppliedStretch, volume: next.volume, macd: next.macd };
          savePaneStretch();
        }
      } catch {}
    }, { passive: true });
    return;
  }

  // v4.2 旧布局回退
  const observer = new ResizeObserver(schedulePaneLayout);
  for (const selector of ['.chart-box', '#chart']){
    const node = document.querySelector(selector);
    if (node) observer.observe(node);
  }
  fitPaneHeights();
  schedulePaneLayout();
}
