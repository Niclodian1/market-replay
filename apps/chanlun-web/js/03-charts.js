// js/03-charts.js — Lightweight Charts v5 单实例原生 Multi-Pane / HiDPI 对齐 / MA / overlay原语 / 测距 / 1D+1W联动分屏
const IS_LWC_V5 = typeof LightweightCharts !== 'undefined' && typeof LightweightCharts.CandlestickSeries !== 'undefined';

function chartOptions(){
  const T = t();
  return {
    layout: {
      background: { type: LightweightCharts.ColorType.Solid, color: T.plane },
      textColor: T.muted, fontSize: 11, fontFamily: FONT, attributionLogo: false,
      ...(IS_LWC_V5 ? {
        panes: {
          separatorColor: T.border,
          separatorHoverColor: T.accent || '#3b82f6',
          enableResize: true,
        },
      } : {}),
    },
    localization: { timeFormatter: fmtTime },
    grid: {
      vertLines: { color: T.grid, style: LightweightCharts.LineStyle.Solid },
      horzLines: { color: T.grid, style: LightweightCharts.LineStyle.Solid },
    },
    crosshair: {
      mode: LightweightCharts.CrosshairMode.Normal,
      vertLine: { color: T.muted, width: 1, lineStyle: LightweightCharts.LineStyle.Dashed, labelBackgroundColor: T.panel, labelTextColor: T.ink },
      horzLine: { color: T.muted, width: 1, lineStyle: LightweightCharts.LineStyle.Dashed, labelBackgroundColor: T.panel, labelTextColor: T.ink },
    },
    rightPriceScale: { borderColor: T.border, minimumWidth: 68 },
    timeScale: { borderColor: T.border, timeVisible: !isDateTf(), secondsVisible: false, rightOffset: 6, barSpacing: (typeof window !== 'undefined' && window.innerWidth <= 768) ? 11 : 9.5, minBarSpacing: 2 },
    autoSize: true,
  };
}

if (!IS_LWC_V5 && typeof document !== 'undefined') {
  document.body.classList.remove('lwc-v5-multipane');
  document.querySelectorAll('#volume, #macd, .pane-resizer').forEach(el => { el.hidden = false; });
} else if (IS_LWC_V5 && typeof document !== 'undefined') {
  document.body.classList.add('lwc-v5-multipane');
}

const chart = LightweightCharts.createChart(document.getElementById('chart'), chartOptions());

function _addCandleSeries(c, opts, paneIdx){
  return IS_LWC_V5 ? c.addSeries(LightweightCharts.CandlestickSeries, opts, paneIdx) : c.addCandlestickSeries(opts);
}
function _addHistSeries(c, opts, paneIdx){
  return IS_LWC_V5 ? c.addSeries(LightweightCharts.HistogramSeries, opts, paneIdx) : c.addHistogramSeries(opts);
}
function _addLineSeries(c, opts, paneIdx){
  return IS_LWC_V5 ? c.addSeries(LightweightCharts.LineSeries, opts, paneIdx) : c.addLineSeries(opts);
}

const candleSeries = _addCandleSeries(chart, {
  upColor: t().up, downColor: t().down,
  borderUpColor: t().up, borderDownColor: t().down,
  wickUpColor: t().up, wickDownColor: t().down,
}, 0);

// LW v5 markers 插件适配: 全站继续透明调用 candleSeries.setMarkers(arr)
const _candleMarkersPlugin = (IS_LWC_V5 && typeof LightweightCharts.createSeriesMarkers === 'function')
  ? LightweightCharts.createSeriesMarkers(candleSeries, [])
  : null;
if (_candleMarkersPlugin){
  candleSeries.setMarkers = m => _candleMarkersPlugin.setMarkers(Array.isArray(m) ? m : []);
}

let volumeChart, volumeSeries, macdChart, macdHistSeries, macdLineSeries, macdSignalSeries;

if (IS_LWC_V5){
  // ---- LW v5 原生 Multi-Pane: 单引擎统一渲染主图(0) + 成交量(1) + MACD(2) ----
  // 物理级 0 帧延迟时间轴与十字光标同步, 彻底消灭 3 图错位/微抖动并省去 2 套引擎内存。
  volumeSeries = _addHistSeries(chart, {
    priceFormat: { type: 'volume' }, priceScaleId: 'right',
    lastValueVisible: false, priceLineVisible: false,
  }, 1);
  volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.16, bottom: 0.12 } });

  macdHistSeries = _addHistSeries(chart, {
    priceScaleId: 'right', lastValueVisible: false, priceLineVisible: false,
  }, 2);
  macdLineSeries = _addLineSeries(chart, {
    color: t().ink2, lineWidth: 1.2, priceScaleId: 'right',
    lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
  }, 2);
  macdSignalSeries = _addLineSeries(chart, {
    color: t().muted, lineWidth: 1.2, priceScaleId: 'right',
    lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
  }, 2);
  macdHistSeries.priceScale().applyOptions({ scaleMargins: { top: 0.22, bottom: 0.10 } });

  // 首帧前直接写入最终 stretchFactor（含已保存自定义比例），避免 setupPaneLayout 再次触发全窗格重绘
  try {
    let initV = 0.42, initM = 0.58;
    const savedSt = JSON.parse(localStorage.getItem('chanlun.pane.stretch.v2') || 'null');
    if (savedSt && typeof savedSt === 'object') {
      const sv = Number(savedSt.volume), sm = Number(savedSt.macd);
      if (Number.isFinite(sv) && sv >= 0.12 && sv <= 1.8) initV = sv;
      if (Number.isFinite(sm) && sm >= 0.12 && sm <= 1.8) initM = sm;
    }
    const initPanes = chart.panes();
    if (initPanes[0]) initPanes[0].setStretchFactor?.(3.0);
    if (initPanes[1]) initPanes[1].setStretchFactor?.(initV);
    if (initPanes[2]) initPanes[2].setStretchFactor?.(initM);
    chart._initV5Stretch = { volOn: true, macdOn: true, main: 3.0, volume: initV, macd: initM };
  } catch {}

  // 向下兼容代理: 所有读取 volumeChart/macdChart 的旧模块与插件零修改无缝运行
  const makePaneFacade = paneIdx => ({
    _isFacade: true,
    _paneIdx: paneIdx,
    timeScale: () => chart.timeScale(),
    priceScale: (id) => chart.priceScale(id || 'right', paneIdx),
    options: () => chart.options(),
    applyOptions: () => {},
    subscribeCrosshairMove: () => {},
    subscribeVisibleLogicalRangeChange: () => {},
    subscribeClick: () => {},
    panes: () => chart.panes(),
  });
  volumeChart = makePaneFacade(1);
  macdChart = makePaneFacade(2);
} else {
  // v4.2 回退路径
  const subChartOptions = () => ({ ...chartOptions(), autoSize: false, width: 800, height: 90 });
  volumeChart = LightweightCharts.createChart(document.getElementById('volume'), {
    ...subChartOptions(),
    grid: { vertLines: { visible: false }, horzLines: { color: t().grid } },
    timeScale: { ...chartOptions().timeScale, visible: false },
  });
  volumeSeries = volumeChart.addHistogramSeries({
    priceFormat: { type: 'volume' }, priceScaleId: '',
    lastValueVisible: false, priceLineVisible: false,
  });
  volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.12, bottom: 0.04 } });

  macdChart = LightweightCharts.createChart(document.getElementById('macd'), {
    ...subChartOptions(),
    grid: { vertLines: { visible: false }, horzLines: { color: t().grid } },
    timeScale: { ...chartOptions().timeScale, visible: false },
  });
  macdHistSeries = macdChart.addHistogramSeries({
    priceScaleId: '', lastValueVisible: false, priceLineVisible: false,
  });
  macdLineSeries = macdChart.addLineSeries({
    color: t().ink2, lineWidth: 1, priceScaleId: '',
    lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
  });
  macdSignalSeries = macdChart.addLineSeries({
    color: t().muted, lineWidth: 1, priceScaleId: '',
    lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
  });
  macdHistSeries.priceScale().applyOptions({ scaleMargins: { top: 0.25, bottom: 0.05 } });
}

// ---- 快速下单 Y 轴自动聚焦: 确保当前入场价 + 选中止损 + 合理候选止损永远处于主图可见范围内 ----
let _qoPriceFocus = null;
function computeStopFocusBounds(entry, selectedStop, candidateStops = []){
  if (!Number.isFinite(entry) || entry <= 0) return null;
  const pts = [entry];
  if (Number.isFinite(selectedStop) && selectedStop > 0) pts.push(selectedStop);
  for (const s of (Array.isArray(candidateStops) ? candidateStops : [])){
    if (Number.isFinite(s) && s > 0 && Math.abs(s - entry) / entry <= 0.30){
      pts.push(s);
    }
  }
  if (pts.length < 2) return null;
  const mn = Math.min(...pts);
  const mx = Math.max(...pts);
  const span = Math.max(mx - mn, entry * 0.015);
  const pad = Math.max(span * 0.16, entry * 0.008);
  return { min: Math.max(1e-12, mn - pad), max: mx + pad };
}
function setQuickOrderPriceFocus(entry, selectedStop, candidateStops){
  _qoPriceFocus = entry == null ? null : computeStopFocusBounds(entry, selectedStop, candidateStops);
  try {
    candleSeries.applyOptions({
      autoscaleInfoProvider: _qoPriceFocus
        ? (baseImpl) => {
            const base = typeof baseImpl === 'function' ? baseImpl() : null;
            if (!base || !base.priceRange){
              return { priceRange: { minValue: _qoPriceFocus.min, maxValue: _qoPriceFocus.max } };
            }
            return {
              ...base,
              priceRange: {
                minValue: Math.min(base.priceRange.minValue, _qoPriceFocus.min),
                maxValue: Math.max(base.priceRange.maxValue, _qoPriceFocus.max),
              },
            };
          }
        : undefined,
    });
    if (_qoPriceFocus){
      candleSeries.priceScale().applyOptions({ autoScale: true });
    }
  } catch {}
}
window.computeStopFocusBounds = computeStopFocusBounds;
window.setQuickOrderPriceFocus = setQuickOrderPriceFocus;

// 默认高清晰视口范围: 长历史品种优先展示合适根数 K 线(移动端更宽大醒目, 桌面保持高信息密度)
const _chartMobMq = (typeof window !== 'undefined' && typeof window.matchMedia === 'function')
  ? window.matchMedia('(max-width: 768px)') : null;
let _chartIsMob = _chartMobMq ? _chartMobMq.matches : false;
if (_chartMobMq){
  const onMq = e => { _chartIsMob = e.matches; };
  if (_chartMobMq.addEventListener) _chartMobMq.addEventListener('change', onMq);
  else if (_chartMobMq.addListener) _chartMobMq.addListener(onMq);
}
function setDefaultReadableRange(){
  const vf = typeof visibleFrameInfo === 'function' ? visibleFrameInfo(activeView) : null;
  const totalLen = vf ? vf.len : candlesFor(activeView).length;
  const winOff = typeof chartWinOffset === 'function' ? chartWinOffset() : 0;
  const winEndRaw = typeof chartWinEnd === 'function' ? chartWinEnd() : totalLen;
  const winEnd = (winEndRaw > winOff && winEndRaw <= totalLen) ? winEndRaw : totalLen;
  const n = Math.max(0, winEnd - winOff);
  if (!n) return;
  const isMob = _chartIsMob;
  const span = isMob
    ? (activeTF === '1W' ? 52 : 68)
    : (activeTF === '1W' ? 120 : 150);
  if (n <= span + 15){
    chart.timeScale().fitContent();
  } else {
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - span), to: n + (isMob ? 4 : 6) });
  }
}

// ---- 可选 1D + 1W 同步双图分屏 (OpenMarket 风格多周期联动, 共享内存 KBIN 零额外网络) ----
let _splitChart = null, _splitCandle = null, _splitMa20 = null, _splitOn = false;
function _buildWeeklySplitData(){
  const wLv = DATA?.levels?.['1W'];
  if (!wLv) return { bars: [], ma20: [] };
  let bars;
  if (wLv._kbin){
    const s = wLv._kbin;
    bars = new Array(s.n);
    for (let i = 0; i < s.n; i++){
      bars[i] = { time: s.times[i], open: s.open[i], high: s.high[i], low: s.low[i], close: s.close[i] };
    }
  } else {
    bars = (wLv.candles || []).map(c => ({ time: c[0], open: c[1], high: Math.max(c[1],c[2],c[3],c[4]), low: Math.min(c[1],c[2],c[3],c[4]), close: c[4] }));
  }
  if (inReplay()){
    bars = bars.filter(b => barAvailTs(b.time, '1W') <= replayT);
  }
  const ma20 = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++){
    sum += bars[i].close;
    if (i >= 20) sum -= bars[i - 20].close;
    if (i >= 19) ma20.push({ time: bars[i].time, value: sum / 20 });
  }
  return { bars, ma20 };
}
function syncWeeklySplitChart(){
  if (!_splitOn || !_splitChart || !_splitCandle) return;
  const { bars, ma20 } = _buildWeeklySplitData();
  _splitCandle.setData(bars);
  if (_splitMa20) _splitMa20.setData(ma20);
  if (bars.length){
    const pf = priceFormatFor(bars[bars.length - 1].close);
    _splitCandle.applyOptions({ priceFormat: pf });
    if (_splitMa20) _splitMa20.applyOptions({ priceFormat: pf });
    const n = bars.length;
    _splitChart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 120), to: n + 4 });
  }
  const lbl = document.getElementById('splitWeeklyLabel');
  if (lbl) lbl.textContent = `${DATA?.meta?.symbol || currentSym} · 1W 联动`;
}
function toggleWeeklySplit(force){
  const next = force !== undefined ? !!force : !_splitOn;
  if (next && typeof trLocked === 'function' && trLocked()){
    window.showToast?.('盲测练习期间已锁定单图，防止周线剧透', 'warn', 2000);
    return;
  }
  _splitOn = next;
  const host = document.getElementById('splitWeeklyPane');
  const btn = document.getElementById('splitToggleBtn');
  if (btn){
    btn.classList.toggle('active', _splitOn);
    btn.setAttribute('aria-pressed', String(_splitOn));
  }
  document.body.classList.toggle('split-weekly-on', _splitOn);
  if (!host) return;
  host.hidden = !_splitOn;
  if (_splitOn && !_splitChart){
    const el = document.getElementById('splitWeeklyChart');
    if (el){
      _splitChart = LightweightCharts.createChart(el, {
        ...chartOptions(),
        timeScale: { borderColor: t().border, timeVisible: false, secondsVisible: false, rightOffset: 4, barSpacing: 7 },
      });
      _splitCandle = _addCandleSeries(_splitChart, {
        upColor: t().up, downColor: t().down,
        borderUpColor: t().up, borderDownColor: t().down,
        wickUpColor: t().up, wickDownColor: t().down,
      }, 0);
      _splitMa20 = _addLineSeries(_splitChart, {
        color: MA_COLORS[0], lineWidth: 1.3, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
      }, 0);
    }
  }
  if (_splitOn){
    _splitChart?.applyOptions(chartOptions());
    _splitCandle?.applyOptions({
      upColor: t().up, downColor: t().down,
      borderUpColor: t().up, borderDownColor: t().down,
      wickUpColor: t().up, wickDownColor: t().down,
    });
    syncWeeklySplitChart();
  }
}
window.syncWeeklySplitChart = syncWeeklySplitChart;
window.toggleWeeklySplit = toggleWeeklySplit;

function priceFormatFor(ref){
  const a = Math.abs(Number(ref)) || 0;
  if (!a || a >= 1) return { type: 'price', precision: 2, minMove: 0.01 };
  if (a >= 0.01) return { type: 'price', precision: 4, minMove: 0.0001 };
  const prec = Math.min(10, Math.max(6, -Math.floor(Math.log10(a)) + 2));
  return { type: 'price', precision: prec, minMove: +Math.pow(10, -prec).toPrecision(1) };
}
function applyPriceFormats(cs, md){
  const last = cs && cs.length ? cs[cs.length - 1].close : 1;
  const pf = priceFormatFor(last);
  candleSeries.applyOptions({ priceFormat: pf });
  for (const m of maSeries) m.series.applyOptions({ priceFormat: pf });
  let macdRef = 0;
  if (md && md.diff){
    for (let i = Math.max(0, md.diff.length - 200); i < md.diff.length; i++){
      const v = Math.abs(md.diff[i]?.value || 0);
      if (v > macdRef) macdRef = v;
    }
  }
  const mf = priceFormatFor(macdRef || last * 1e-2);
  macdHistSeries.applyOptions({ priceFormat: mf });
  macdLineSeries.applyOptions({ priceFormat: mf });
  macdSignalSeries.applyOptions({ priceFormat: mf });
}

// ---- MA 均线(主图叠加, 周期可配) ----
// 默认 MA20/MA60/MA120; 输入框可改周期, 逗号分隔, 留空隐藏。颜色循环取 MA_COLORS。
// 注: 前三项保持 ['#2962ff', '#ff9800', '#9c27b0'] 以兼容 MA 图例回归校验。
const MA_COLORS = ['#2962ff', '#ff9800', '#9c27b0', '#06b6d4', '#ec4899', '#64748b'];
const maSeries = [];   // {period, series}
function parseMaPeriods(){
  const raw = document.getElementById('maPeriods').value.trim();
  if (!raw) return [];
  return [...new Set(raw.split(/[,，\s]+/).map(Number).filter(n => n >= 1 && n <= 2000))].slice(0, 6);
}
function sma(closes, period){
  const out = new Array(closes.length).fill(null);
  let sum = 0;
  for (let i = 0; i < closes.length; i++){
    sum += closes[i];
    if (i >= period) sum -= closes[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}
const _smaFullCache = new WeakMap();
function _getCachedSmaArray(fullBars, period){
  let byP = _smaFullCache.get(fullBars);
  if (!byP){ byP = Object.create(null); _smaFullCache.set(fullBars, byP); }
  let arr = byP[period];
  if (arr && arr.length === fullBars.length) return arr;
  const n = fullBars.length;
  arr = new Float64Array(n);
  arr.fill(NaN);
  let sum = 0;
  for (let i = 0; i < n; i++){
    sum += fullBars[i].close;
    if (i >= period) sum -= fullBars[i - period].close;
    if (i >= period - 1) arr[i] = sum / period;
  }
  byP[period] = arr;
  return arr;
}
function rebuildMA(mode = false, prevLen = 0){
  const periods = parseMaPeriods();
  const vf = typeof visibleFrameInfo === 'function' ? visibleFrameInfo(activeView) : null;
  const fullBars = vf ? vf.bars : candlesFor(activeView);
  const n = vf ? vf.len : fullBars.length;
  const winOff = typeof chartWinOffset === 'function' ? chartWinOffset() : 0;
  const winEndRaw = typeof chartWinEnd === 'function' ? chartWinEnd() : n;
  const winEnd = (winEndRaw > winOff && winEndRaw <= n) ? winEndRaw : n;
  const samePeriods = maSeries.length === periods.length && maSeries.every((item, i) => item.period === periods[i]);
  const isAppend = (mode === true || mode === 'append') && samePeriods && winEnd === n && n > 0;
  const isPop = mode === 'pop' && samePeriods && winEnd === n && prevLen === n + 1;
  if (isAppend){
    const lastIdx = n - 1;
    const barTime = fullBars[lastIdx].time;
    for (const { period, series } of maSeries){
      if (n < period) continue;
      const vals = _getCachedSmaArray(fullBars, period);
      const v = vals[lastIdx];
      if (!Number.isNaN(v)) series.update({ time: barTime, value: v });
    }
  } else if (isPop){
    for (const { period, series } of maSeries){
      // Only pop if the removed bar at index (prevLen - 1) actually had an MA point (>= period - 1)
      if (prevLen >= period && typeof series.pop === 'function') series.pop(1);
    }
  } else {
    // 复用已有 series, 多退少补
    while (maSeries.length < periods.length){
      const s = _addLineSeries(chart, {
        lineWidth: 1.4, priceLineVisible: false, lastValueVisible: false,
        crosshairMarkerVisible: false,
      }, 0);
      maSeries.push({ period: 0, series: s });
    }
    while (maSeries.length > periods.length){
      const { series } = maSeries.pop();
      chart.removeSeries(series);
    }
    periods.forEach((p, i) => {
      const item = maSeries[i];
      item.period = p;
      const col = MA_COLORS[i % MA_COLORS.length];
      if (item._color !== col){
        item._color = col;
        item.series.applyOptions({ color: col });
      }
      const vals = _getCachedSmaArray(fullBars, p);
      const startJ = Math.max(winOff, p - 1);
      const cnt = Math.max(0, winEnd - startJ);
      const pts = new Array(cnt);
      for (let j = startJ, k = 0; j < winEnd; j++, k++){
        pts[k] = { time: fullBars[j].time, value: vals[j] };
      }
      item.series.setData(pts);
    });
    renderMaLegend();
  }
  // 均线重建后同步斜率高亮(数据/周期/复盘位置变了)
  if (typeof maSlopeRefresh === 'function') maSlopeRefresh();
  if (typeof maTrendRefresh === 'function') maTrendRefresh();
  if (typeof maDualRefresh === 'function') maDualRefresh();
  if (typeof annRefresh === 'function') annRefresh();
  if (typeof cover67IndicatorRefresh === 'function') cover67IndicatorRefresh();
  if (typeof ma20StructureRefresh === 'function') ma20StructureRefresh();
  if (typeof ma20AIRefresh === 'function') ma20AIRefresh();
}
// 左上角 MA 图例: 颜色色块 + 周期, 与 MA_COLORS 顺序一致; MA 关闭或留空时隐藏
let _lastMaLegendSig = null;
function renderMaLegend(){
  const el = document.getElementById('legendMa');
  if (!el) return;
  const btn = document.querySelector('#overlayToggle button[data-ov="ma"]');
  const on = !btn || btn.classList.contains('active');
  const periods = parseMaPeriods();
  const sig = on ? periods.join(',') : '';
  if (_lastMaLegendSig === sig) return;
  _lastMaLegendSig = sig;
  if (!on || !periods.length){ el.innerHTML = ''; return; }
  el.innerHTML = periods.map((p, i) =>
    `<span class="ma-item"><i style="background:${MA_COLORS[i % MA_COLORS.length]}"></i>MA${p}</span>`).join('');
}

// ---- 乖离档位: 收盘对 MA20/MA60 的乖离率 + 滚动分位(全品种/全周期通用) ----
// 口径: 原始K线收盘; 复盘/练习按 replayT 截断(无未来信息); 分位=当前b20在该品种
// 自身过去约1年(按周期折算根数)内的位置, 低波动品种以分位档为准。
function biasSnapshot(){
  const cs = candlesFor('raw');
  const n = cs.length;
  if (n < 60) return null;
  let s20 = 0, s60 = 0;
  for (let i = n - 60; i < n; i++){
    s60 += cs[i].close;
    if (i >= n - 20) s20 += cs[i].close;
  }
  const ma20 = s20 / 20, ma60 = s60 / 60;
  const last = cs[n - 1].close;
  const b20 = (last / ma20 - 1) * 100;
  const b60 = (last / ma60 - 1) * 100;
  const lb = Math.min(n, BIAS_CFG.lookback[activeTF] || 365);
  let sum = 0, cnt = 0, le = 0;
  for (let i = n - lb; i < n; i++){
    sum += cs[i].close;
    if (i - 20 >= n - lb) sum -= cs[i - 20].close;
    if (i - (n - lb) >= 19){
      cnt++;
      if ((cs[i].close / (sum / 20) - 1) * 100 <= b20) le++;
    }
  }
  return { close: last, ma20, ma60, b20, b60, p20: cnt ? le / cnt : null, n };
}
// 删除旧 macdHistSeries 重复配置行 (已在上方统一初始化)
// ---- 三面板时间轴同步 ----
// LW v5 单实例 Multi-Pane 已物理级 0 帧延迟原生同步, 仅保留 v4.2 回退同步钩子。
let _syncingRange = false;
let _applyingSeries = false;
let _syncUnlockRaf = 0;
let _activeSubPane = null;

const holdSyncLock = () => {
  _syncingRange = true;
  if (_syncUnlockRaf) cancelAnimationFrame(_syncUnlockRaf);
  _syncUnlockRaf = requestAnimationFrame(() => {
    _syncUnlockRaf = 0;
    _syncingRange = false;
  });
};

const paneReady = id => {
  if (IS_LWC_V5) return true;
  const el = document.getElementById(id);
  return !!el && !el.classList.contains('pane-off') && el.clientWidth >= 10 && el.clientHeight >= 10;
};
const syncAll = (r, source = 'chart') => {
  if (IS_LWC_V5) return;
  if (!r || _syncingRange || _applyingSeries || !paneReady(source)) return;
  if (source !== 'chart' && _activeSubPane !== source) return;
  if (!Number.isFinite(r.from) || !Number.isFinite(r.to) || r.to - r.from <= 0) return;
  holdSyncLock();
  for (const [c, id] of [[chart, 'chart'], [volumeChart, 'volume'], [macdChart, 'macd']]) {
    if (id === source || !paneReady(id)) continue;
    const cur = c.timeScale().getVisibleLogicalRange();
    if (cur && Math.abs(cur.from - r.from) < 1e-4 && Math.abs(cur.to - r.to) < 1e-4) continue;
    c.timeScale().setVisibleLogicalRange(r);
  }
};
if (!IS_LWC_V5){
  for (const subId of ['volume', 'macd']) {
    const el = document.getElementById(subId);
    if (!el) continue;
    el.addEventListener('pointerenter', () => { _activeSubPane = subId; }, { passive: true });
    el.addEventListener('pointerleave', () => { if (_activeSubPane === subId) _activeSubPane = null; }, { passive: true });
    el.addEventListener('wheel', () => { _activeSubPane = subId; }, { passive: true });
  }
  document.getElementById('chart')?.addEventListener('pointerenter', () => { _activeSubPane = null; }, { passive: true });
  chart.timeScale().subscribeVisibleLogicalRangeChange(r => syncAll(r, 'chart'));
  volumeChart.timeScale().subscribeVisibleLogicalRangeChange(r => syncAll(r, 'volume'));
  macdChart.timeScale().subscribeVisibleLogicalRangeChange(r => syncAll(r, 'macd'));
}
// 分钟级复盘(非练习): 向左滚近窗口左缘自动前插上一分片, 并平移视口保持画面不跳
// 练习模式(trLocked)不走此漫游——练习视口有硬边界, 只展示本次练习窗口
chart.timeScale().subscribeVisibleLogicalRangeChange(r => {
  if (!chunkedActive() || trLocked() || _applyingSeries || _syncingRange || !r || !ChunkStore.win || ChunkStore._extending) return;
  if (ChunkStore.win.loIdx <= 0) return;
  if (r.from < 30){
    ChunkStore._extending = true;
    ChunkStore.extend(-1).then(added => {
      if (added > 0){
        const cur = chart.timeScale().getVisibleLogicalRange() || r;
        refreshAll();
        chart.timeScale().setVisibleLogicalRange({ from: cur.from + added, to: cur.to + added });
      }
      requestAnimationFrame(() => { ChunkStore._extending = false; });
    });
  }
});

// 阶段3: 日线/周线窗口化平滑漫游 — 向左滚近左缘自动前插历史，向右滚近右缘自动续载，保持像素级零跳动
let _winExtending = false;
chart.timeScale().subscribeVisibleLogicalRangeChange(r => {
  if (chunkedActive() || (typeof trLocked === 'function' && trLocked()) || _applyingSeries || _syncingRange || _winExtending || !r) return;
  if (typeof extendChartWindow !== 'function' || typeof visibleFrameInfo !== 'function') return;
  const winOff = chartWinOffset(), winEnd = chartWinEnd();
  const visLen = visibleFrameInfo(activeView).len;
  const winLen = winEnd - winOff;
  if (winLen <= 0) return;
  if (winOff > 0 && r.from < 60){
    const added = extendChartWindow(-1);
    if (added > 0){
      _winExtending = true;
      const snap = { from: r.from, to: r.to };
      queueMicrotask(() => {
        const cur = chart.timeScale().getVisibleLogicalRange() || snap;
        applySeries();
        chart.timeScale().setVisibleLogicalRange({ from: cur.from + added, to: cur.to + added });
        requestAnimationFrame(() => { _winExtending = false; });
      });
      return;
    }
  }
  if (winEnd < visLen && r.to > winLen - 60){
    const added = extendChartWindow(1);
    if (added > 0){
      _winExtending = true;
      const snap = { from: r.from, to: r.to };
      queueMicrotask(() => {
        const cur = chart.timeScale().getVisibleLogicalRange() || snap;
        applySeries();
        chart.timeScale().setVisibleLogicalRange({ from: cur.from, to: cur.to });
        requestAnimationFrame(() => { _winExtending = false; });
      });
    }
  }
});

// ---- 笔/线段/中枢 overlay primitive ----
function getLayerData(){
  const T = t(), th = themeKey();
  return {
    strokes:  layers.strokes  ? strokesFor(activeView)  : null,
    segments: layers.segments ? segmentsFor(activeView) : null,
    pivots:   layers.pivots   ? pivotsFor(activeView, pivotMode) : null,
    segUp:   T.segUp,
    segDown: T.segDown,
    // 老笔口径下笔线用紫罗兰, 提示当前为对照链
    strokeColor: strokeStd === 'old'
      ? (th === 'dark' ? 'rgba(139,92,246,0.85)' : 'rgba(124,58,237,0.75)')
      : (th === 'dark' ? 'rgba(107,118,137,0.58)' : 'rgba(100,116,139,0.62)'),
    strokeDash: strokeStd === 'old' ? [5,4] : [2,3],
    pivotFill: th === 'dark' ? 'rgba(59,130,246,0.07)' : 'rgba(37,99,235,0.05)',
    pivotEdge: th === 'dark' ? 'rgba(107,118,137,0.45)' : 'rgba(37,99,235,0.35)',
  };
}
// ---- HiDPI 物理像素对齐助手 (Retina/2K/4K 锐利绘制, 消除 1px 发虚) ----
const _snapPx = (v, dpr) => (Math.round(v * dpr) + 0.5) / dpr;
const _snapInt = (v, dpr) => Math.round(v * dpr) / dpr;

class ChanOverlayRenderer {
  constructor(prim){ this._prim = prim; }
  draw(target){
    const Ld = getLayerData();
    const m = window._measure;
    if (!m && (!Ld || (!Ld.strokes?.length && !Ld.segments?.length && !Ld.pivots?.length))) return;
    const series = this._prim._series;
    target.useMediaCoordinateSpace(scope => {
      const ctx = scope.context;
      const dpr = window.devicePixelRatio || 1;
      ctx.lineCap = 'round';
      const X = t => timeToX(t);
      const Y = p => series.priceToCoordinate(p);

      if (Ld && Ld.strokes && Ld.strokes.length){
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = Ld.strokeColor;
        ctx.setLineDash(Ld.strokeDash || [2,3]);
        ctx.beginPath();
        for (const s of Ld.strokes){
          const x1 = X(s[0]), y1 = Y(s[1]);
          const x2 = X(s[2]), y2 = Y(s[3]);
          if (x1 == null || x2 == null || y1 == null || y2 == null) continue;
          ctx.moveTo(_snapInt(x1, dpr), _snapInt(y1, dpr));
          ctx.lineTo(_snapInt(x2, dpr), _snapInt(y2, dpr));
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (Ld && Ld.segments && Ld.segments.length){
        ctx.lineWidth = 2.4;
        for (const s of Ld.segments){
          ctx.strokeStyle = s[4] === 1 ? Ld.segUp : Ld.segDown;
          const x1 = X(s[0]), y1 = Y(s[1]);
          const x2 = X(s[2]), y2 = Y(s[3]);
          if (x1 == null || x2 == null || y1 == null || y2 == null) continue;
          ctx.beginPath();
          ctx.moveTo(_snapInt(x1, dpr), _snapInt(y1, dpr));
          ctx.lineTo(_snapInt(x2, dpr), _snapInt(y2, dpr));
          ctx.stroke();
        }
      }
      if (Ld && Ld.pivots && Ld.pivots.length){
        ctx.lineWidth = 1;
        for (const p of Ld.pivots){
          const x1 = X(p[0]), x2 = X(p[1]);
          const yz = Y(p[3]);
          const yd = Y(p[2]);
          if (x1 == null || x2 == null || yz == null || yd == null) continue;
          const X0 = _snapInt(Math.min(x1, x2), dpr), W = Math.abs(x2 - x1);
          const sz = _snapPx(yz, dpr), sd = _snapPx(yd, dpr);
          ctx.fillStyle = Ld.pivotFill;
          ctx.fillRect(X0, Math.min(sz, sd), W, Math.abs(sd - sz));
          ctx.strokeStyle = Ld.pivotEdge;
          ctx.setLineDash([3,3]);
          ctx.beginPath();
          ctx.moveTo(X0, sz); ctx.lineTo(X0 + W, sz);
          ctx.moveTo(X0, sd); ctx.lineTo(X0 + W, sd);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
      if (m){
        const mx1 = X(m.t1), my1 = Y(m.p1), mx2 = X(m.t2), my2 = Y(m.p2);
        if (mx1 != null && my1 != null && mx2 != null && my2 != null){
          ctx.save();
          const sx1 = _snapPx(mx1, dpr), sy1 = _snapPx(my1, dpr);
          const sx2 = _snapPx(mx2, dpr), sy2 = _snapPx(my2, dpr);
          ctx.fillStyle = m.dir >= 0 ? 'rgba(13,159,134,.11)' : 'rgba(239,68,82,.11)';
          ctx.fillRect(Math.min(sx1,sx2), Math.min(sy1,sy2), Math.abs(sx2-sx1), Math.abs(sy2-sy1));
          ctx.strokeStyle = m.color; ctx.lineWidth = 1.5; ctx.setLineDash([5,4]);
          ctx.beginPath(); ctx.moveTo(sx1,sy1); ctx.lineTo(sx2,sy2); ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = m.color;
          ctx.beginPath(); ctx.arc(sx1,sy1,3,0,Math.PI*2); ctx.fill();
          ctx.beginPath(); ctx.arc(sx2,sy2,3,0,Math.PI*2); ctx.fill();
          ctx.font = '11px ' + FONT;
          const lines = m.label.split('\n');
          const lw = Math.max(...lines.map(s => ctx.measureText(s).width)) + 14;
          const lh = lines.length * 15 + 8;
          let lx = mx2 + 12, ly = my2 - lh - 8;
          lx = Math.min(Math.max(4, lx), chartElW() - lw - 4);
          if (ly < 4) ly = my2 + 12;
          const T = t();
          ctx.fillStyle = T.panel;
          ctx.strokeStyle = m.color; ctx.lineWidth = 1;
          const slx = _snapPx(lx, dpr), sly = _snapPx(ly, dpr);
          ctx.fillRect(slx, sly, lw, lh); ctx.strokeRect(slx, sly, lw, lh);
          ctx.fillStyle = T.ink;
          ctx.textBaseline = 'top';
          lines.forEach((s,i) => {
            ctx.fillStyle = i === 0 ? m.color : T.ink;
            ctx.fillText(s, lx + 7, ly + 5 + i * 15);
          });
          ctx.restore();
        }
      }
    });
  }
}
class ChanOverlayView {
  constructor(prim){ this._prim = prim; this._renderer = new ChanOverlayRenderer(prim); }
  update(){}
  renderer(){ return this._renderer; }
}
class ChanOverlayPrimitive {
  constructor(series, chart){ this._series = series; this._chart = chart; this._view = new ChanOverlayView(this); this._req = null; }
  attached(p){ this._req = p.requestUpdate; }   // 画线预览需主动请求重绘
  updateAllViews(){}
  paneViews(){ return [this._view]; }
}
const chanOverlayPrim = new ChanOverlayPrimitive(candleSeries, chart);
candleSeries.attachPrimitive(chanOverlayPrim);
const refreshChanOverlay = () => { if (chanOverlayPrim._req) chanOverlayPrim._req(); };

// ---- 手绘线时间↔坐标换算 ----
// LW 的 timeToCoordinate/coordinateToTime 在数据范围(首/尾K线)之外返回 null,
// 画线需要能拉到K线之外的空白区 — 用首/尾各两根K线的坐标线性外推补齐。
function _barAnchors(){
  const cs = candlesFor(activeView);
  const ts = chart.timeScale();
  if (!cs.length) return null;
  if (cs.length === 1){
    const x = ts.timeToCoordinate(cs[0].time);
    return x == null ? null : { one: true, tF: cs[0].time, xF: x };
  }
  const tF = cs[0].time, tS = cs[1].time, tL = cs[cs.length-1].time, tP = cs[cs.length-2].time;
  const xF = ts.timeToCoordinate(tF), xS = ts.timeToCoordinate(tS);
  const xL = ts.timeToCoordinate(tL), xP = ts.timeToCoordinate(tP);
  if (xF == null || xS == null || xL == null || xP == null) return null;
  return { one: false, tF, xF, tS, xS, tL, xL, tP, xP };
}
// 时间 → x 像素: 整数K线时间走 LW 原生; 小数时间用相邻两根K线插值(LW 对非K线时间返回 null); 范围外线性外推
function timeToX(t){
  const ts = chart.timeScale();
  const x = ts.timeToCoordinate(t);
  if (x != null) return x;
  const a = _barAnchors();
  if (!a) return null;
  if (a.one) return a.xF;
  if (t >= a.tL) return a.xL + (t - a.tL) / (a.tL - a.tP) * (a.xL - a.xP);
  if (t <= a.tF) return a.xF + (t - a.tF) / (a.tS - a.tF) * (a.xS - a.xF);
  // 范围内的小数时间: 定位相邻两根K线, 按时间比例线性插值
  const cs = candlesFor(activeView);
  const n = cs.length;
  let i = Math.floor((t - a.tF) / (a.tL - a.tF) * (n - 1));
  i = Math.max(0, Math.min(n - 2, i));
  while (i > 0 && cs[i].time > t) i--;
  while (i < n - 2 && cs[i+1].time <= t) i++;
  const xa = ts.timeToCoordinate(cs[i].time), xb = ts.timeToCoordinate(cs[i+1].time);
  if (xa == null || xb == null) return null;
  return xa + (t - cs[i].time) / (cs[i+1].time - cs[i].time) * (xb - xa);
}
// 鼠标 x 像素 → 精确时间(K线之外可外推, K线之间含小数部分, 完全跟手)
function xToTime(x){
  const a = _barAnchors();
  if (!a) return null;
  if (a.one) return a.tF;
  if (x >= a.xL) return a.tL + (x - a.xL) / (a.xL - a.xP) * (a.tL - a.tP);
  if (x <= a.xF) return a.tF + (x - a.xF) / (a.xS - a.xF) * (a.tS - a.tF);
  // 范围内: coordinateToTime 给出 ≤x 的K线时间, 再按相邻K线间距补小数部分
  const t0 = chart.timeScale().coordinateToTime(x);
  if (t0 == null) return null;
  const x0 = chart.timeScale().timeToCoordinate(t0);
  if (x0 == null) return t0;
  const cs = candlesFor(activeView);
  const i = idxMap[t0] ?? 0;
  const dt = i > 0 ? t0 - cs[i-1].time : cs[1].time - cs[0].time;
  const xp = i > 0 ? chart.timeScale().timeToCoordinate(cs[i-1].time) : x0 - (x0 - a.xS);
  if (xp == null || xp === x0) return t0;
  return t0 + (x - x0) / (x0 - xp) * dt;
}

// ---- Shift+单击测距: 从一个点到另一个点的波动距离 ----
// Shift+单击锚定起点后即可松开左键, 移动鼠标仍实时显示 Δ价格 / 波幅% / K线数 / 时间跨度;
// 再次 Shift+单击固定终点, 读数保留(随缩放平移跟随); 普通单击或 Esc 清除。
const chartElW = () => document.getElementById('chart').clientWidth;
function humanSpan(sec){
  const d = Math.floor(sec/86400), h = Math.floor(sec % 86400 / 3600), mi = Math.round(sec % 3600 / 60);
  if (d) return `${d}天${h}小时`;
  if (h) return `${h}小时${mi}分`;
  return `${mi}分钟`;
}
function setupMeasure(){
  const chartEl = document.getElementById('chart');
  let measuring = false;   // true=移动鼠标实时更新终点(无需按住左键)
  const rightAxisW = () => { try { return chart.priceScale('right').width(); } catch { return 60; } };
  const pickPoint = e => {
    const rect = chartEl.getBoundingClientRect();
    const cx = e.clientX - rect.left, cy = e.clientY - rect.top;
    if (cx >= chartEl.clientWidth - rightAxisW()) return null;
    const t = xToTime(cx), pr = cursorPrice(cy);
    // 价格保留全精度(旧版 toFixed(2) 会把微价币(PEPE≈0.000004)抹成 0, 测距全部失效)
    return t == null || pr == null ? null : { t, p: pr };
  };
  // capture 阶段拦截 shift+左键, 阻止 lightweight-charts 把它当平移手势
  chartEl.addEventListener('mousedown', e => {
    if (!e.shiftKey || e.button !== 0){
      if (window._measure){ window._measure = null; refreshChanOverlay(); }   // 普通单击清除测量
      return;
    }
    e.preventDefault(); e.stopPropagation();
    const pt = pickPoint(e);
    if (!pt){ flashBtn('snapshotBtn', '✗ 该位置无法定位'); return; }
    if (!measuring){
      // 第1次 Shift+单击: 锚定起点; 松开左键后移动鼠标仍实时测量
      measuring = true;
      window._measure = { t1: pt.t, p1: pt.p, t2: pt.t, p2: pt.p, dir: 1, color: t().bottom, label: 'Δ 0.00' };
      flashBtn('snapshotBtn', '测距: 起点已定, 移动鼠标读数; 再 Shift+单击固定终点');
    } else {
      // 第2次 Shift+单击: 固定终点, 读数保留(单击/Esc清除)
      measuring = false;
      flashBtn('snapshotBtn', '✓ 测距完成(单击或Esc清除)');
    }
    refreshChanOverlay();
  }, true);
  chartEl.addEventListener('mousemove', e => {
    if (!measuring || !window._measure) return;
    const pt = pickPoint(e);
    if (!pt) return;
    const m = window._measure;
    const dp = pt.p - m.p1;
    m.t2 = pt.t; m.p2 = pt.p; m.dir = dp >= 0 ? 1 : -1;
    const cs = candlesFor(activeView);
    const dt = cs.length > 1 ? cs[cs.length-1].time - cs[cs.length-2].time : 86400;   // 一根K线秒数
    const nb = Math.max(0, Math.round(Math.abs(pt.t - m.t1) / dt));
    const dd = Math.abs(dp) >= 1 ? 2 : Math.abs(dp) >= 0.01 ? 4 : 8;   // 自适应精度(微价币可用)
    m.label = `Δ ${dp >= 0 ? '+' : ''}${Math.abs(dp).toFixed(dd)} (${fmtRet(dp/m.p1*100)})\n${nb}根K线 · ${humanSpan(Math.abs(pt.t - m.t1))}`;
    refreshChanOverlay();
  });
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && window._measure){ window._measure = null; refreshChanOverlay(); }
  });
}

// ---- 回测交易 overlay: 入场点●→出场点■ 连线(绿盈红亏, 止损为虚线) ----
class TradeOverlayRenderer {
  constructor(prim){ this._prim = prim; }
  draw(target){
    const list = layers.trades ? tradesFor() : [];
    if (!list.length && !selectedTrade) return;
    const series = this._prim._series;
    const timeScale = this._prim._chart.timeScale();
    target.useMediaCoordinateSpace(scope => {
      const ctx = scope.context;
      ctx.lineCap = 'round';
      const X = tt => timeScale.timeToCoordinate(tt);
      const Y = p => series.priceToCoordinate(p);
      const H = scope.mediaSize.height;
      const dim = selectedTrade != null;
      for (const tr of list){
        if (tr !== selectedTrade) this._drawTrade(ctx, X, Y, H, tr, false, dim);
      }
      if (selectedTrade) this._drawTrade(ctx, X, Y, H, selectedTrade, true, false);
    });
  }
  _drawTrade(ctx, X, Y, H, tr, isSel, dim){
    const xi = X(tr.entry_t), yi = Y(tr.entry);
    const xo = X(tr.exit_ts != null ? tr.exit_ts : tr.entry_t), yo = Y(tr.exit);
    if (xi == null || xo == null || yi == null || yo == null) return;
    const win = tr.ret > 0;
    const col = win ? t().up : t().down;
    ctx.save();
    ctx.globalAlpha = isSel ? 1 : (dim ? 0.22 : 0.75);
    ctx.lineWidth = isSel ? 2.5 : 1.5;
    ctx.strokeStyle = col;
    if (tr.reason === '止损') ctx.setLineDash([5,3]);
    ctx.beginPath(); ctx.moveTo(xi, yi); ctx.lineTo(xo, yo); ctx.stroke();
    ctx.setLineDash([]);
    // 入场圆点: 买点类型色
    ctx.fillStyle = kindColor(tr.type);
    ctx.beginPath(); ctx.arc(xi, yi, isSel ? 4.5 : 3, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = t().surface; ctx.lineWidth = 1; ctx.stroke();
    // 出场方块: 盈亏色
    const s = isSel ? 3.5 : 2.5;
    ctx.fillStyle = col;
    ctx.fillRect(xo - s, yo - s, s * 2, s * 2);
    // 选中: 入/出场竖直参考线贯穿面板
    if (isSel){
      ctx.strokeStyle = t().muted;
      ctx.lineWidth = 1;
      ctx.setLineDash([3,4]);
      ctx.beginPath(); ctx.moveTo(xi, 0); ctx.lineTo(xi, H); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(xo, 0); ctx.lineTo(xo, H); ctx.stroke();
    }
    ctx.restore();
  }
}
class TradeOverlayView {
  constructor(prim){ this._prim = prim; this._renderer = new TradeOverlayRenderer(prim); }
  update(){}
  renderer(){ return this._renderer; }
}
class TradeOverlayPrimitive {
  constructor(series, chart){ this._series = series; this._chart = chart; this._view = new TradeOverlayView(this); this._req = null; }
  attached(p){ this._req = p.requestUpdate; }
  updateAllViews(){}
  paneViews(){ return [this._view]; }
}
const tradeOverlay = new TradeOverlayPrimitive(candleSeries, chart);
candleSeries.attachPrimitive(tradeOverlay);
const refreshTrades = () => { if (tradeOverlay._req) tradeOverlay._req(); };

// ---- 三面板纵向虚线联动 ----
// LW v5 单实例 Multi-Pane 已内置原生跨窗格十字光标虚线, 零额外绘制开销; 仅在 v4.2 回退时挂载 VLinePrimitive。
let syncT = null;
let refreshVLine = () => {};
if (!IS_LWC_V5){
  class VLineRenderer {
    constructor(prim){ this._prim = prim; }
    draw(target){
      if (syncT == null) return;
      const x = this._prim._chart.timeScale().timeToCoordinate(syncT);
      if (x == null) return;
      target.useMediaCoordinateSpace(scope => {
        const ctx = scope.context;
        ctx.save();
        ctx.lineCap = 'butt';
        ctx.lineWidth = 1;
        ctx.strokeStyle = t().muted;
        ctx.globalAlpha = 0.75;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, scope.mediaSize.height);
        ctx.stroke();
        ctx.restore();
      });
    }
  }
  class VLineView {
    constructor(prim){ this._prim = prim; this._renderer = new VLineRenderer(prim); }
    update(){}
    renderer(){ return this._renderer; }
  }
  class VLinePrimitive {
    constructor(series, chart){ this._series = series; this._chart = chart; this._view = new VLineView(this); this._req = null; }
    attached(p){ this._req = p.requestUpdate; }
    updateAllViews(){}
    paneViews(){ return [this._view]; }
  }
  const vlineMain = new VLinePrimitive(candleSeries, chart);
  const vlineVolume = new VLinePrimitive(volumeSeries, volumeChart);
  const vlineMacd = new VLinePrimitive(macdHistSeries, macdChart);
  candleSeries.attachPrimitive(vlineMain);
  volumeSeries.attachPrimitive(vlineVolume);
  macdHistSeries.attachPrimitive(vlineMacd);
  refreshVLine = () => {
    if (vlineMain._req) vlineMain._req();
    if (vlineVolume._req) vlineVolume._req();
    if (vlineMacd._req) vlineMacd._req();
  };
}
