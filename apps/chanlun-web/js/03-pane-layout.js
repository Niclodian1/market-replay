// js/03-pane-layout.js — LW v5 原生 Multi-Pane 布局管理 (自动兼容 v4.2 三容器回退)
const PANE_DEFAULTS = { volume: 105, macd: 140 };
const PANE_MIN_HEIGHT = 64;
const PANE_HEIGHT_KEY = 'chanlun.pane.heights.v1';
const paneHeights = { ...PANE_DEFAULTS };
const subPaneVisible = { volume: true, macd: true };
const subPanes = () => [['volume', volumeChart], ['macd', macdChart]];
let paneLayoutFrame = 0;

function _applyV5PaneLayout(){
  if (typeof IS_LWC_V5 === 'undefined' || !IS_LWC_V5) return;
  try {
    const volOn = subPaneVisible.volume;
    const macdOn = subPaneVisible.macd;
    // 动态分配窗格编号: 隐藏的副图移回 Pane 0 并设 visible:false, 依赖 preserveEmptyPane(false) 无缝收起空白区
    let nextIdx = 1;
    const volPaneIdx = volOn ? nextIdx++ : 0;
    const macdPaneIdx = macdOn ? nextIdx++ : 0;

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
    // 清理多余空窗格并应用保存高度
    const panes = chart.panes();
    for (let i = panes.length - 1; i >= nextIdx; i--){
      try { panes[i].setPreserveEmptyPane?.(false); } catch {}
      try { chart.removePane?.(i); } catch {}
    }
    const curPanes = chart.panes();
    const compact = window.innerWidth <= 900;
    if (volOn && curPanes[volPaneIdx]){
      const h = compact ? Math.min(paneHeights.volume, 68) : paneHeights.volume;
      curPanes[volPaneIdx].setHeight?.(h);
    }
    if (macdOn && curPanes[macdPaneIdx]){
      const h = compact ? Math.min(paneHeights.macd, 82) : paneHeights.macd;
      curPanes[macdPaneIdx].setHeight?.(h);
    }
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

function setupPaneLayout(){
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
    // 监听原生分隔条拖拽后保存窗格高度
    document.getElementById('chart')?.addEventListener('pointerup', () => {
      try {
        const panes = chart.panes();
        if (subPaneVisible.volume && volumeChart?._paneIdx > 0 && panes[volumeChart._paneIdx]){
          const h = Math.round(panes[volumeChart._paneIdx].getHeight());
          if (h >= PANE_MIN_HEIGHT) paneHeights.volume = h;
        }
        if (subPaneVisible.macd && macdChart?._paneIdx > 0 && panes[macdChart._paneIdx]){
          const h = Math.round(panes[macdChart._paneIdx].getHeight());
          if (h >= PANE_MIN_HEIGHT) paneHeights.macd = h;
        }
        savePaneHeights();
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
