// js/04-panels.js — 标记与索引 / applySeries / refreshAll / 周期切换 / 复盘 / 快照
// ---- 标记(分型 + 买点 + 卖点) ----
function buildMarkers(v){
  const T = t(), out = [];
  const sellTimes = new Set();
  if (layers.sells) sellsFor(v, pivotMode).forEach(x => sellTimes.add(x.t));
  // 注意: 底分型 ▲ 在 bar 下方(belowBar), 买点 ● 在 bar 上方(aboveBar),
  //       二者不重叠, 故底分型箭头不再被买点跳过 —— 一买/二买/三买处的
  //       ▲ 底分型应始终可见(如 2026-06-30 一买 与 ▲ 同 bar 并存)。
  //       顶分型↔卖点同在上方、真重叠, 仍跳过。
  // 抢先背驰层开启时, 分型箭头在其时间处让位给 告警/背驰买/背驰卖 标记。
  const fastTimes = new Set();
  if (layers.fast){
    alertsFor(v).forEach(x => fastTimes.add(x.t));
    fastFor(v, pivotMode).forEach(x => fastTimes.add(x.t));
  }

  if (layers.fractals){
    topMarks(v).forEach(x => {
      if (!sellTimes.has(x.time) && !fastTimes.has(x.time)) out.push({ time:x.time, position:'aboveBar', color:T.top, shape:'arrowDown', text:'', size:1 });
    });
    botMarks(v).forEach(x => {
      if (!fastTimes.has(x.time)) out.push({ time:x.time, position:'belowBar', color:T.bottom, shape:'arrowUp', text:'', size:1 });
    });
  }
  if (layers.buys) buysFor(v, pivotMode).forEach(b => {
    out.push({ time:b.t, position:'aboveBar', color:kindColor(b.k), shape:'circle', text:b.k, size:1 });
  });
  if (layers.sells) sellsFor(v, pivotMode).forEach(s => {
    out.push({ time:s.t, position:'aboveBar', color:kindColor(s.k), shape:'square', text:s.k, size:1 });
  });
  if (layers.fast){
    alertsFor(v).forEach(x => {
      out.push({ time:x.t, position: x.side === '卖' ? 'aboveBar' : 'belowBar', color:kindColor('告警'), shape:'circle', text:'警', size:1 });
    });
    fastFor(v, pivotMode).forEach(x => {
      out.push({ time:x.t, position: x.side === '卖' ? 'aboveBar' : 'belowBar', color:kindColor(x.k), shape:'circle', text:x.k, size:1 });
    });
  }
  if (layers.panbei) panbeiFor(v, pivotMode).forEach(p => {
    out.push({ time:p.t, position:'belowBar', color:kindColor(p.k), shape:'triangle', text:p.k, size:1 });
  });
  // 练习: 信号K(⚡ aboveBar 橙) 与 观察(观 belowBar 灰) —— 揭示后保留供复盘(仅限本局对应品种与周期)
  if (typeof TR !== 'undefined' && (TR.marks || []).length && (!TR.sym || (currentSym === TR.sym && activeTF === TR.tf))){
    for (const m of TR.marks){
      out.push(m.kind === 'signal'
        ? { time: m.t, position: 'aboveBar', color: T.top, shape: 'circle', text: '⚡', size: 0.5 }
        : { time: m.t, position: 'belowBar', color: T.muted, shape: 'circle', text: '观', size: 0.5 });
    }
  }
  // 注: 回测交易不在 setMarkers 中画点 —— TradeOverlay 已在入场价处画 ●,
  //     避免同一位置双重圆点; 悬停提示走 markerMap(见 buildMaps)。
  if (typeof cover67IndicatorMarkers === 'function') out.push(...cover67IndicatorMarkers(v));
  if (typeof ma20StructureMarkers === 'function') out.push(...ma20StructureMarkers(v));
  if (typeof ma20AIMarkers === 'function') out.push(...ma20AIMarkers(v));
  if (typeof macd3segMarkers === 'function') out.push(...macd3segMarkers(v));
  if (typeof window.MarketContext?.earningsMarkers === 'function') out.push(...window.MarketContext.earningsMarkers(v));
  // 真题主图标记（实盘/精选原开平点位：盲测锁定期间严格隐藏，揭示答案或主图复盘时显示）
  if (window._qbankCaseOverlay && !(typeof trLocked === 'function' && trLocked())){
    const c = window._qbankCaseOverlay;
    const cs = candlesFor(v);
    if (cs && cs.length){
      const findIdx = ts => cs.findLastIndex(b => b.time <= ts);
      const legs = c.legs?.length ? c.legs : [{ t: c.opened, role: '原开' }, { t: c.closed, role: '原平' }];
      const seen = new Set();
      for (const leg of legs){
        const idx = findIdx(leg.t);
        if (idx < 0) continue;
        const role = String(leg.role);
        const k = idx + '|' + role;
        if (seen.has(k)) continue;
        seen.add(k);
        const isEntry = role === '开' || role === '加' || role === '原开';
        const buy = isEntry === (c.dir === 1);
        out.push({
          time: cs[idx].time,
          position: buy ? 'belowBar' : 'aboveBar',
          color: buy ? '#49d6ad' : '#ff8794',
          shape: buy ? 'arrowUp' : 'arrowDown',
          text: role,
          size: 1.2,
        });
      }
    }
  }
  out.sort((a,b) => a.time < b.time ? -1 : a.time > b.time ? 1 : 0);
  return out;
}

function buildVolData(v, startIdx = 0, endIdx = null){
  const T = t(), vf = visibleFrameInfo(v), cs = vf.bars, vols = rawVolArrFor(v);
  const upCol = T.up + '99', dnCol = T.down + '99';
  const n = endIdx == null ? vf.len : Math.min(vf.len, endIdx | 0);
  const a = Math.max(0, startIdx | 0);
  const out = new Array(Math.max(0, n - a));
  for (let i = a, j = 0; i < n; i++, j++){
    const c = cs[i];
    out[j] = { time: c.time, value: vols[i], color: c.close >= c.open ? upCol : dnCol };
  }
  return out;
}

function buildMacdData(v, startIdx = 0, endIdx = null){
  const T = t(), m = rawMacdFor(v), vf = visibleFrameInfo(v), cs = vf.bars;
  const upCol = T.up, dnCol = T.down;
  const n = endIdx == null ? vf.len : Math.min(vf.len, endIdx | 0);
  const a = Math.max(0, startIdx | 0), len = Math.max(0, n - a);
  const hist = new Array(len), diff = new Array(len), dea = new Array(len);
  const mh = m.hist, md = m.diff, me = m.dea;
  for (let i = a, j = 0; i < n; i++, j++){
    const time = cs[i].time, hv = mh[i];
    hist[j] = { time, value: hv, color: hv >= 0 ? upCol : dnCol };
    diff[j] = { time, value: md[i] };
    dea[j] = { time, value: me[i] };
  }
  return { hist, diff, dea };
}
function buildMacdHistData(v, startIdx = 0, endIdx = null){
  const T = t(), m = rawMacdFor(v), vf = visibleFrameInfo(v), cs = vf.bars;
  const upCol = T.up, dnCol = T.down;
  const n = endIdx == null ? vf.len : Math.min(vf.len, endIdx | 0);
  const a = Math.max(0, startIdx | 0), len = Math.max(0, n - a);
  const hist = new Array(len);
  const mh = m.hist;
  for (let i = a, j = 0; i < n; i++, j++){
    const hv = mh[i];
    hist[j] = { time: cs[i].time, value: hv, color: hv >= 0 ? upCol : dnCol };
  }
  return hist;
}

function buildMaps(v, append = false){
  // idxMap 已升级为零内存 O(logN) Proxy, 无需再构造 16K 键哈希表!
  markerMap = {};
  if (layers.fractals){
    topMarks(v).forEach(x => { markerMap[x.time] = { kind:'top',    price:x.price, color:t().top }; });
    botMarks(v).forEach(x => { markerMap[x.time] = { kind:'bottom', price:x.price, color:t().bottom }; });
  }
  if (layers.buys) buysFor(v, pivotMode).forEach(b => {
    if (!markerMap[b.t]) markerMap[b.t] = { kind:b.k, price:b.p, color:kindColor(b.k) };
  });
  if (layers.sells) sellsFor(v, pivotMode).forEach(s => {
    if (!markerMap[s.t]) markerMap[s.t] = { kind:s.k, price:s.p, color:kindColor(s.k) };
  });
  if (layers.fast){
    alertsFor(v).forEach(x => markerMap[x.t] = { kind:'告警', price:x.p, color:kindColor('告警') });
    fastFor(v, pivotMode).forEach(x => markerMap[x.t] = { kind:x.k, price:x.p, color:kindColor(x.k) });
  }
  if (layers.panbei) panbeiFor(v, pivotMode).forEach(p => {
    if (!markerMap[p.t]) markerMap[p.t] = { kind:p.k, price:p.p, color:kindColor(p.k) };
  });
  // 回测交易入场点(最低优先级: 不覆盖分型/买卖点/抢先标记)
  if (layers.trades) tradesFor().forEach(tr => {
    if (!markerMap[tr.entry_t]) markerMap[tr.entry_t] = {
      kind:`回测·${tr.type}`, price:tr.entry, color:kindColor(tr.type), trade:tr,
    };
  });
  // ---- 悬停详情索引: bar时间 → 该bar上所有信号的完整生成依据 ----
  function replayLinkText(text, fieldT){
    if (!text || text === '—') return null;
    if (!inReplay()) return text;
    if (fieldT == null) return null;
    return barAvailTs(fieldT) <= replayT ? text : null;
  }
  detailMap = {};
  const lvTag = pivotMode === 'seg' ? '线段级' : '笔级';
  const stdTag = strokeStd === 'old' ? '老笔' : '新笔';
  const pushD = (time, title, color, rows, why) =>
    (detailMap[time] = detailMap[time] || []).push({ title, color, rows, why });
  if (layers.buys) buysFor(v, pivotMode).forEach(b => {
    const rows = [
      ['级别', `${lvTag} · ${stdTag}`],
      ['价格', fmt(b.p)],
      ['触发', fmtTime(b.t) + (b.confirmedT !== b.t ? ' → 确认 ' + fmtTime(b.confirmedT) : '')],
    ];
    if (b.tier) rows.push(['强度', b.tier + (b.ratio != null ? ' · 比' + b.ratio : '')]);
    const sub = replayLinkText(b.sub, b.subT);
    const upper = replayLinkText(b.upper, b.upperT);
    if (sub) rows.push(['次级别', sub]);
    if (upper) rows.push(['上级别', upper]);
    pushD(b.t, b.k, kindColor(b.k), rows, b.why);
  });
  if (layers.sells) sellsFor(v, pivotMode).forEach(s => {
    const rows = [
      ['级别', `${lvTag} · ${stdTag}`],
      ['价格', fmt(s.p)],
      ['触发', fmtTime(s.t) + (s.confirmedT !== s.t ? ' → 确认 ' + fmtTime(s.confirmedT) : '')],
    ];
    if (s.tier) rows.push(['强度', s.tier + (s.ratio != null ? ' · 比' + s.ratio : '')]);
    const sub = replayLinkText(s.sub, s.subT);
    const upper = replayLinkText(s.upper, s.upperT);
    if (sub) rows.push(['次级别', sub]);
    if (upper) rows.push(['上级别', upper]);
    pushD(s.t, s.k, kindColor(s.k), rows, s.why);
  });
  if (layers.fast){
    fastFor(v, pivotMode).forEach(x => {
      pushD(x.t, `⚡ ${x.k}(抢先·${lvTag})`, kindColor(x.k), [
        ['价格', fmt(x.p)], ['比', x.ratio], ['触发', fmtTime(x.confirmedT)]], x.why);
    });
  }
  if (layers.panbei) panbeiFor(v, pivotMode).forEach(p => {
    pushD(p.t, `◈ ${p.k}(${lvTag})`, kindColor(p.k), [
      ['价格', fmt(p.p)], ['触发', fmtTime(p.confirmedT)]], p.why);
  });
  if (layers.trades) tradesFor().forEach(tr => {
    pushD(tr.entry_t, `回测·${tr.type}`, kindColor(tr.type), [
      ['入场', fmtTime(tr.entry_t) + ' @ ' + fmt(tr.entry)],
      ['出场', fmt(tr.exit)],
      ['收益', fmtRet(tr.ret)], ['原因', tr.reason],
    ], null);
  });
}

let _applySeriesRaf = 0, _renderedCandleFrame = null, _lastRenderedMarkers = null;
function _markersEqual(a, b){
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++){
    const x = a[i], y = b[i];
    if (x.time !== y.time || x.position !== y.position || x.color !== y.color
        || x.shape !== y.shape || x.text !== y.text || x.size !== y.size) return false;
  }
  return true;
}
window.__resetIncrementalCache = () => {
  _renderedCandleFrame = null;
  _lastRenderedMarkers = null;
};
window._syncRenderedTheme = () => {
  if (_renderedCandleFrame) _renderedCandleFrame.theme = themeKey();
};
window._setMarkersMemo = markers => {
  if (!_markersEqual(markers, _lastRenderedMarkers)){
    candleSeries.setMarkers(markers);
    _lastRenderedMarkers = markers;
  }
};
// 单次合批 setMarkers 守卫: 防止 rebuildMA → cover67 / ma20v3 / macd3seg 在一次刷新里重复跑 3~4 遍 buildMarkers + setMarkers
window._batchingMarkers = false;
function applySeries(opts = {}){
  _applyingSeries = true;
  window._batchingMarkers = true;
  if (_applySeriesRaf) cancelAnimationFrame(_applySeriesRaf);
  try {
    const v = activeView;
    const vf = visibleFrameInfo(v);
    const fullBars = vf.bars, visLen = vf.len;
    const previous = _renderedCandleFrame;
    const win = typeof chartSliceRange === 'function' ? chartSliceRange(visLen) : { start: 0, end: visLen };
    const winStart = win.start, winEnd = win.end;
    const firstBar = winEnd > winStart ? fullBars[winStart] : null;
    const bar = winEnd > winStart ? fullBars[winEnd - 1] : null;
    const sameCtx = !!(opts.step && previous && previous.view === v && previous.theme === themeKey()
      && previous.fullBars === fullBars && previous.winStart === winStart
      && winEnd === visLen && previous.winEnd === previous.length
      && firstBar && firstBar === previous.first);
    const append = sameCtx && visLen === previous.length + 1 && visLen >= 2 && fullBars[visLen - 2] === previous.last;
    const canPop = sameCtx && visLen === previous.length - 1 && visLen > winStart
      && typeof candleSeries.pop === 'function'
      && typeof volumeSeries.pop === 'function'
      && typeof macdHistSeries.pop === 'function'
      && typeof macdLineSeries.pop === 'function'
      && typeof macdSignalSeries.pop === 'function';
    const incMode = append ? 'append' : (canPop ? 'pop' : false);
    let md = null;
    if (append){
      const T = t(), i = visLen - 1, m = rawMacdFor(v), vols = rawVolArrFor(v);
      candleSeries.update(bar);
      volumeSeries.update({ time: bar.time, value: vols[i], color: (bar.close >= bar.open ? T.up : T.down) + '99' });
      macdHistSeries.update({ time: bar.time, value: m.hist[i], color: m.hist[i] >= 0 ? T.up : T.down });
      macdLineSeries.update({ time: bar.time, value: m.diff[i] });
      macdSignalSeries.update({ time: bar.time, value: m.dea[i] });
    } else if (canPop){
      candleSeries.pop(1);
      volumeSeries.pop(1);
      macdHistSeries.pop(1);
      macdLineSeries.pop(1);
      macdSignalSeries.pop(1);
    } else {
      const sliceCs = (winStart > 0 || winEnd < fullBars.length) ? fullBars.slice(winStart, winEnd) : fullBars;
      candleSeries.setData(sliceCs);
      volumeSeries.setData(buildVolData(v, winStart, winEnd));
      md = buildMacdData(v, winStart, winEnd);
      macdHistSeries.setData(md.hist);
      macdLineSeries.setData(md.diff);
      macdSignalSeries.setData(md.dea);
      _lastRenderedMarkers = null;
    }
    buildMaps(v, !!incMode);
    rebuildMA(incMode, previous ? previous.length : 0);
    if (!incMode && typeof applyPriceFormats === 'function'){
      applyPriceFormats(bar ? [bar] : [], md);
    }
    if (typeof aiMa20AlgoRefresh === 'function') aiMa20AlgoRefresh();
    if (typeof macd3segRefresh === 'function') macd3segRefresh();
    if (typeof shelfDetectorRefresh === 'function') shelfDetectorRefresh();
    if (typeof structureAnnotatorRefresh === 'function') structureAnnotatorRefresh();
    // 所有子模块状态同步完成后, 统一最多执行 1 次 buildMarkers + setMarkers!
    window._batchingMarkers = false;
    const markers = buildMarkers(v);
    if (!_markersEqual(markers, _lastRenderedMarkers)){
      candleSeries.setMarkers(markers);
      _lastRenderedMarkers = markers;
    }
    _renderedCandleFrame = {
      view: v, theme: themeKey(), fullBars, winStart, winEnd,
      first: firstBar, last: bar, length: visLen,
    };
  } finally {
    window._batchingMarkers = false;
    _applySeriesRaf = requestAnimationFrame(() => {
      _applySeriesRaf = 0;
      _applyingSeries = false;
    });
  }
}

function refreshPanels(){
  renderTradeList();
  computeStats();
  renderTradePanel();
}
let _panelRaf = null;
// refreshAll 分级: light=true 时(步进/回放)面板走 rAF 合并刷新, 图表立即更新
function refreshAll(opts = {}){
  applySeries(opts);
  updateLivePnl();   // 复盘持仓浮动盈亏随K线实时刷新(只改文本, 不重建表单)
  if (typeof window.MarketContext?.render === 'function') window.MarketContext.render(null);
  if (typeof window.ReplayHud?.render === 'function') window.ReplayHud.render(null);
  if (typeof window.renderLegendBar === 'function' && (typeof syncT === 'undefined' || syncT == null)) {
    window.renderLegendBar(null);
  }
  if (opts.light){
    if (_panelRaf == null){
      _panelRaf = requestAnimationFrame(() => { _panelRaf = null; refreshPanels(); });
    }
  } else {
    refreshPanels();
  }
  // LW v5 原生 Multi-Pane 不再需要每帧 alignPanes + 80ms 补算回流
  if (typeof IS_LWC_V5 === 'undefined' || !IS_LWC_V5){
    requestAnimationFrame(alignPanes);
    setTimeout(alignPanes, 80);
  }
  if (typeof window.syncWeeklySplitChart === 'function' && !opts.light) window.syncWeeklySplitChart();
  // 练习视口锁定: 任何刷新(fitContent/切视图/步进)后都把可视范围拉回锁定窗口(trainerStep 内部已同步调用一次 lockViewport，避免同帧双调用)
  if (trLocked() && !opts.fromTrainerStep) requestAnimationFrame(lockViewport);
}
if (typeof IS_LWC_V5 === 'undefined' || !IS_LWC_V5){
  window.addEventListener('resize', () => requestAnimationFrame(alignPanes));
}

function setView(v){
  activeView = v;
  document.querySelectorAll('#viewToggle button').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  refreshAll();
  // 练习中禁止 fitContent(会暴露练习窗口之外的全部历史), 改为锁定视口
  if (trLocked()) lockViewport();
  else if (typeof setDefaultReadableRange === 'function') setDefaultReadableRange();
  else chart.timeScale().fitContent();
}

function setPivotMode(m){
  pivotMode = m;
  document.querySelectorAll('#pivotToggle button').forEach(b => b.classList.toggle('active', b.dataset.mode === m));
  refreshAll();
}

function setStd(s){
  if (strokeStd === s) return;
  strokeStd = s;
  document.querySelectorAll('#stdToggle button').forEach(b => b.classList.toggle('active', b.dataset.std === s));
  selectTrade(null);   // 交易锚点属于旧口径, 切换后清除
  refreshAll();
}

async function setTF(tf, opts = {}){
  const deferRender = !!(opts && opts.deferRender);
  const isCaseTf = !!(DATA?._isCaseDataset && DATA.levels?.[tf]);
  if (!isCaseTf && typeof SYSTEM_TFS !== 'undefined' && SYSTEM_TFS.length && !SYSTEM_TFS.includes(tf)
      && !(typeof CHUNK_TFS !== 'undefined' && CHUNK_TFS.includes(tf))){
    tf = '1D';
  }
  const switching = tf !== activeTF;
  const needChunkLoad = CHUNK_TFS.includes(tf) && !(ChunkStore.win && ChunkStore.win.key === `${currentSym}/${TF_DIR[tf]}`);
  if (!switching && !needChunkLoad) return;
  stopPlay();
  if (switching) window.closeDrillEntry?.({ force: true });
  if (typeof resetChartWindow === 'function') resetChartWindow();
  _activeSubPane = null;
  activeTF = tf;
  window.updateReplayDrillUI?.();
  if (typeof renderTfTabs === 'function') renderTfTabs();
  document.querySelectorAll('#tfToggle button').forEach(b => b.classList.toggle('active', b.dataset.tf === tf));
  document.getElementById('symbolBadge').textContent = `${DATA.meta.symbol} · ${tf}`;
  chart.applyOptions(chartOptions());
  // 副图必须保持 autoSize: false，由 alignPanes() 统一管理尺寸，避免开启内部 ResizeObserver 与主图抢占尺寸导致抖动
  if (!volumeChart?._isFacade){
    volumeChart.applyOptions({ ...chartOptions(), autoSize: false, grid: { vertLines: { visible: false }, horzLines: { color: t().grid } }, timeScale: { ...chartOptions().timeScale, visible: false } });
  }
  if (!macdChart?._isFacade){
    macdChart.applyOptions({ ...chartOptions(), autoSize: false, grid: { vertLines: { visible: false }, horzLines: { color: t().grid } }, timeScale: { ...chartOptions().timeScale, visible: false } });
  }
  // 分片或真题分钟级: 复盘日期输入升级到分钟精度
  document.getElementById('replayDate').type = (chunkedActive() || (typeof isDateTf === 'function' && !isDateTf())) ? 'datetime-local' : 'date';
  document.body.classList.toggle('tf-chunked', chunkedActive());
  if (chunkedActive()){
    if (typeof window.ShelfDetector?.setLoading === 'function') window.ShelfDetector.setLoading(true);
    if (typeof window.StructureAnnotator?.setLoading === 'function') window.StructureAnnotator.setLoading(true, { sym: currentSym, tf });
    if (!(await ensureChunkWindow())){
      activeTF = '1D';   // 无分片数据回退日线
      document.querySelectorAll('#tfToggle button').forEach(b => b.classList.toggle('active', b.dataset.tf === '1D'));
      document.getElementById('symbolBadge').textContent = `${DATA.meta.symbol} · 1D`;
      document.getElementById('replayDate').type = 'date';
      document.body.classList.remove('tf-chunked');
      if (typeof window.StructureAnnotator?.setLoading === 'function') window.StructureAnnotator.setLoading(false);
      if (!deferRender){
        refreshAll();
        if (typeof setDefaultReadableRange === 'function') setDefaultReadableRange();
        else chart.timeScale().fitContent();
      }
      return;
    }
  } else {
    ChunkStore.win = null;   // 离开分钟级释放窗口内存
  }
  if (inReplay()) rebaseReplayCursor();
  if (typeof window.MarketContext?.syncEarnButton === 'function') window.MarketContext.syncEarnButton();
  if (deferRender) return;
  refreshAll();
  updateReplayResumeUI();
  if (inReplay()){
    requestAnimationFrame(alignPanes);
    return;
  }
  if (chunkedActive() && ChunkStore.win && ChunkStore.win.candles.length > 60) {
    // 分钟级分片周期默认锚定右侧最新窗口 (预留左缘 > 30 根，避免切入瞬间触发左缘 <30 的自动前插分片死循环)
    const n = ChunkStore.win.candles.length;
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(35, n - 240), to: n + 5 });
  } else if (typeof setDefaultReadableRange === 'function') {
    setDefaultReadableRange();
  } else {
    chart.timeScale().fitContent();
  }
  requestAnimationFrame(alignPanes);
}

// ---- 分钟级分片窗口装载 ----
function chunkWindowReady(){
  const w = ChunkStore.win;
  return !!w && w.key === `${currentSym}/${TF_DIR[activeTF]}`;
}
async function ensureChunkWindow(){
  if (chunkWindowReady()) return true;
  const man = await ChunkStore.manifest(currentSym, activeTF);
  if (!man || !man.total){ window.showToast?.(`⚠ ${currentSym} 暂无 ${activeTF} 分钟级分片数据`, 'warn', 2800); return false; }
  const sec = man.sec;
  const lastT = man.chunks[man.chunks.length - 1].t1;
  const span = (TR.LOOKBACK * 2 + 20) * sec;   // 默认展示最近 LOOKBACK*2 根
  const ok = await ChunkStore.loadWindow(currentSym, activeTF,
    Math.max(man.chunks[0].t0, lastT - span), lastT + sec);
  if (!ok){ window.showToast?.('✗ 分片加载失败，请稍后重试', 'err', 2800); return false; }
  return true;
}

// ---- 复盘模式: 截断到任意K线 + 向后逐根回放 ----
// 数据访问器全部按 replayT 过滤(买卖点按 confirmedT), 因此截断后的
// 笔/分型/中枢/信号 = 因果引擎在该时刻的真实所见, 无未来信息。
let replayTimer = null;
const REPLAY_SPEEDS = [0.5, 1, 2, 4];
let replaySpeed = 1;
const replayStepMs = () => Math.max(80, Math.round(400 / replaySpeed));

// ---- 手动复盘断点持久化（按品种/周期自动记住进度 + 命名断点列表 + 倍速）----
const REPLAY_STATE_KEY = 'chan_replay_state_v1';
const REPLAY_BP_MAX = 200;
function _fmtBpDate(tsSec, tf){
  if (!Number.isFinite(tsSec)) return '—';
  const d = new Date(tsSec * 1000);
  const ymd = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
  return (tf === '1D' || tf === '1W' || !tf) ? ymd : `${ymd} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}
function _escBp(s){
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function normalizeReplayState(raw){
  const out = { v: 1, speed: 1, cursors: {}, bookmarks: [] };
  if (!raw || typeof raw !== 'object') return out;
  if (REPLAY_SPEEDS.includes(Number(raw.speed))) out.speed = Number(raw.speed);
  if (raw.cursors && typeof raw.cursors === 'object'){
    for (const [sym, tfs] of Object.entries(raw.cursors)){
      if (!sym || !tfs || typeof tfs !== 'object') continue;
      for (const [tf, entry] of Object.entries(tfs)){
        if (!tf || !entry || typeof entry !== 'object') continue;
        const ts = Number(entry.ts);
        if (!Number.isFinite(ts) || ts <= 0) continue;
        if (!out.cursors[sym]) out.cursors[sym] = {};
        out.cursors[sym][tf] = {
          ts,
          barIdx: Math.max(0, Math.floor(Number(entry.barIdx) || 0)),
          total: Math.max(0, Math.floor(Number(entry.total) || 0)),
          updatedAt: Number(entry.updatedAt) || 0,
        };
      }
    }
  }
  if (Array.isArray(raw.bookmarks)){
    const seen = new Set();
    for (const b of raw.bookmarks){
      if (!b || typeof b !== 'object' || !b.sym || !b.tf) continue;
      const ts = Number(b.ts);
      if (!Number.isFinite(ts) || ts <= 0) continue;
      const k = `${b.sym}|${b.tf}|${ts}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.bookmarks.push({
        id: typeof b.id === 'string' && b.id ? b.id : `bp-${b.sym}-${b.tf}-${ts}`,
        sym: String(b.sym),
        tf: String(b.tf),
        ts,
        label: String(b.label || '').trim().slice(0, 60),
        updatedAt: Number(b.updatedAt) || 0,
      });
    }
    out.bookmarks.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (out.bookmarks.length > REPLAY_BP_MAX) out.bookmarks.length = REPLAY_BP_MAX;
  }
  return out;
}
function isManualReplayActive(){
  return !!(typeof inReplay === 'function' && inReplay()
    && !(typeof TR !== 'undefined' && TR.active)
    && !DATA?._isCaseDataset
    && typeof currentSym === 'string' && currentSym
    && typeof activeTF === 'string' && activeTF);
}
window.isManualReplayActive = isManualReplayActive;

const ReplayProgress = (() => {
  let _cache = null;
  let _saveTimer = null;
  function load(){
    if (_cache) return _cache;
    try {
      const raw = JSON.parse(localStorage.getItem(REPLAY_STATE_KEY) || 'null');
      _cache = normalizeReplayState(raw);
    } catch {
      _cache = normalizeReplayState(null);
    }
    return _cache;
  }
  function persist(){
    if (_saveTimer){ clearTimeout(_saveTimer); _saveTimer = null; }
    try { localStorage.setItem(REPLAY_STATE_KEY, JSON.stringify(load())); } catch {}
  }
  function getCursor(sym, tf){
    if (!sym || !tf) return null;
    return load().cursors?.[sym]?.[tf] || null;
  }
  function setCursor(sym, tf, ts, barIdx, total, immediate = true){
    if (!sym || !tf || !Number.isFinite(ts) || ts <= 0) return;
    const st = load();
    if (!st.cursors[sym]) st.cursors[sym] = {};
    st.cursors[sym][tf] = {
      ts,
      barIdx: Math.max(0, Math.floor(barIdx || 0)),
      total: Math.max(0, Math.floor(total || 0)),
      updatedAt: Date.now(),
    };
    if (immediate) persist();
    else if (!_saveTimer) _saveTimer = setTimeout(persist, 260);
  }
  function clearCursor(sym, tf){
    const st = load();
    if (st.cursors?.[sym]?.[tf]){
      delete st.cursors[sym][tf];
      if (!Object.keys(st.cursors[sym]).length) delete st.cursors[sym];
      persist();
      return true;
    }
    return false;
  }
  function listCursors(){
    const st = load();
    const out = [];
    for (const [sym, tfs] of Object.entries(st.cursors || {})){
      for (const [tf, c] of Object.entries(tfs || {})){
        out.push({ sym, tf, ...c });
      }
    }
    return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }
  function addBookmark(sym, tf, ts, label = ''){
    if (!sym || !tf || !Number.isFinite(ts) || ts <= 0) return null;
    const st = load();
    const clean = String(label || '').trim().slice(0, 60);
    const now = Date.now();
    const existing = st.bookmarks.find(b => b.sym === sym && b.tf === tf && b.ts === ts);
    if (existing){
      existing.label = clean || existing.label || _fmtBpDate(ts, tf);
      existing.updatedAt = now;
      st.bookmarks.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      persist();
      return { item: existing, updated: true };
    }
    const item = { id: `bp-${sym}-${tf}-${ts}`, sym, tf, ts, label: clean || _fmtBpDate(ts, tf), updatedAt: now };
    st.bookmarks.unshift(item);
    if (st.bookmarks.length > REPLAY_BP_MAX) st.bookmarks.length = REPLAY_BP_MAX;
    persist();
    return { item, updated: false };
  }
  function removeBookmark(id){
    const st = load();
    const n0 = st.bookmarks.length;
    st.bookmarks = st.bookmarks.filter(b => b.id !== id);
    if (st.bookmarks.length !== n0){ persist(); return true; }
    return false;
  }
  function listBookmarks(sym = null, tf = null){
    const arr = load().bookmarks;
    return arr.filter(b => (!sym || b.sym === sym) && (!tf || b.tf === tf));
  }
  function setSpeed(v){
    if (!REPLAY_SPEEDS.includes(Number(v))) return;
    load().speed = Number(v);
    persist();
  }
  function getSpeed(){ return load().speed; }
  function saveCurrent(immediate = true){
    if (!isManualReplayActive()) return;
    const times = allTimes();
    if (!times.length) return;
    const pos = replayPos(times, replayT);
    if (pos < 0) return;
    setCursor(currentSym, activeTF, times[pos], pos, times.length, immediate);
  }
  function saveCurrentBookmark(label = ''){
    if (!isManualReplayActive()) return null;
    const times = allTimes();
    const pos = replayPos(times, replayT);
    if (pos < 0) return null;
    saveCurrent(true);
    return addBookmark(currentSym, activeTF, times[pos], label);
  }
  function resetCache(){ _cache = null; }
  return {
    getCursor, setCursor, clearCursor, listCursors,
    addBookmark, removeBookmark, listBookmarks,
    getSpeed, setSpeed, saveCurrent, saveCurrentNow: () => saveCurrent(true),
    saveCurrentBookmark, persist, resetCache,
  };
})();
window.ReplayProgress = ReplayProgress;

function updateReplayResumeUI(){
  const btn = document.getElementById('replayBtn');
  const saveQb = document.getElementById('replaySaveQbBtn');
  const bpPop = document.getElementById('replayBpPop');
  const manualOn = isManualReplayActive();
  if (saveQb) saveQb.style.display = manualOn ? '' : 'none';
  if (bpPop) bpPop.style.display = manualOn ? '' : 'none';
  if (!manualOn && document.querySelector('#replayBpPanel:not([hidden])')){
    window.closeToolbarPopovers?.();
  }
  if (btn && !(typeof inReplay === 'function' && inReplay())){
    const saved = (!DATA?._isCaseDataset && typeof currentSym === 'string' && typeof activeTF === 'string')
      ? ReplayProgress.getCursor(currentSym, activeTF) : null;
    if (saved){
      const pct = saved.total > 0 ? Math.min(100, Math.round(((saved.barIdx + 1) / saved.total) * 100)) : 0;
      btn.textContent = '继续复盘';
      btn.title = `接续上次复盘断点：${_fmtBpDate(saved.ts, activeTF)}${saved.total ? ` (${saved.barIdx + 1}/${saved.total} · ${pct}%)` : ''}`;
    } else {
      btn.textContent = '进入复盘';
      btn.title = '从任意日期开始逐根回放, 可模拟开平仓';
    }
  }
}
window.updateReplayResumeUI = updateReplayResumeUI;

function applyReplayChrome(tsWall){
  const times = allTimes();
  const idx = replayPos(times, tsWall);
  const ctl = document.getElementById('replayCtl');
  if (ctl) ctl.style.display = 'flex';
  const btn = document.getElementById('replayBtn');
  if (btn){ btn.textContent = '复盘中…'; btn.classList.add('active'); }
  const inp = document.getElementById('replayDate');
  if (inp && Number.isFinite(tsWall)){
    const d = new Date(tsWall * 1000);
    const ymd = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
    inp.value = chunkedActive()
      ? `${ymd}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`
      : ymd;
  }
  const info = document.getElementById('replayInfo');
  if (info && Number.isFinite(tsWall)){
    info.textContent = `${fmtTime(tsWall)} · ${idx >= 0 ? idx + 1 : 0}/${times.length}`;
  }
}
window.applyReplayChrome = applyReplayChrome;

function renderReplayBpPopover(){
  const panel = document.getElementById('replayBpPanel');
  if (!panel) return;
  if (!isManualReplayActive()){
    panel.innerHTML = '<div class="rbp-empty">仅在手动复盘模式下管理断点。</div>';
    return;
  }
  const times = allTimes();
  const pos = replayPos(times, replayT);
  const curTs = pos >= 0 ? times[pos] : null;
  const pct = times.length && pos >= 0 ? Math.min(100, Math.round(((pos + 1) / times.length) * 100)) : 0;
  const bps = ReplayProgress.listBookmarks(currentSym, activeTF);
  const cursors = ReplayProgress.listCursors().slice(0, 14);
  panel.innerHTML = `
    <div class="rbp-cur"><b>${_escBp(currentSym)} · ${_escBp(activeTF)}</b><span>${curTs ? _fmtBpDate(curTs, activeTF) : '—'} · ${pct}%</span></div>
    <div class="rbp-add">
      <input type="text" id="rbpLabelInp" maxlength="60" placeholder="断点备注（留空自动填日期）">
      <button type="button" class="btn btn-primary" data-rbp="save">保存</button>
    </div>
    <div class="rbp-quick">
      <button type="button" class="btn" data-rbp="jump-start" title="跳到第 200 根（保留左侧均线/结构回看）">从头 +200</button>
      <button type="button" class="btn" data-rbp="jump-80" title="跳到默认 80% 位置">跳至 80%</button>
      <button type="button" class="btn" data-rbp="clear-cur" title="清除本品种自动续刷断点">清除进度</button>
    </div>
    <div class="rbp-sec"><span>本品种已存断点</span><span>${bps.length}</span></div>
    <div class="rbp-list">${bps.length ? bps.map(b => `
      <div class="rbp-item">
        <button type="button" class="rbp-go" data-rbp="go-bp" data-ts="${b.ts}" title="跳转到 ${_fmtBpDate(b.ts, b.tf)}">
          <span class="rbp-go-lbl">${_escBp(b.label || _fmtBpDate(b.ts, b.tf))}</span>
          <span class="rbp-go-meta">${_fmtBpDate(b.ts, b.tf)}</span>
        </button>
        <button type="button" class="rbp-del" data-rbp="del-bp" data-id="${_escBp(b.id)}" title="删除断点" aria-label="删除断点">×</button>
      </div>`).join('') : '<div class="rbp-empty">暂无命名断点（当前游标会自动保存，退出/刷新后点「继续复盘」即可接续）</div>'}
    </div>
    <div class="rbp-sec"><span>最近复盘进度（跨品种）</span><span>${cursors.length}</span></div>
    <div class="rbp-list">${cursors.length ? cursors.map(c => {
      const cp = c.total > 0 ? Math.min(100, Math.round(((c.barIdx + 1) / c.total) * 100)) : 0;
      const isCur = c.sym === currentSym && c.tf === activeTF;
      return `<div class="rbp-item">
        <button type="button" class="rbp-go" data-rbp="go-cur" data-sym="${_escBp(c.sym)}" data-tf="${_escBp(c.tf)}" data-ts="${c.ts}">
          <span class="rbp-go-lbl">${isCur ? '● ' : ''}${_escBp(c.sym)} ${c.tf}</span>
          <span class="rbp-go-meta">${_fmtBpDate(c.ts, c.tf)} · ${cp}%</span>
        </button>
        <button type="button" class="rbp-del" data-rbp="del-cur" data-sym="${_escBp(c.sym)}" data-tf="${_escBp(c.tf)}" title="清除该品种进度" aria-label="清除进度">×</button>
      </div>`;
    }).join('') : '<div class="rbp-empty">暂无进度记录</div>'}
    </div>`;
}
window.renderReplayBpPopover = renderReplayBpPopover;

async function jumpToReplayTarget(sym, tf, ts){
  window.closeToolbarPopovers?.();
  stopPlay();
  if (sym === currentSym){
    if (tf && tf !== activeTF && typeof setTF === 'function') await setTF(tf);
    enterReplay(ts, { silent: true });
    window.showToast?.(`📌 已定位至 ${sym} ${_fmtBpDate(ts, activeTF)}`, 'info', 1800);
  } else if (typeof switchSymbol === 'function'){
    await switchSymbol(sym, false, { replayTs: ts, replayTf: tf });
  }
}
window.jumpToReplayTarget = jumpToReplayTarget;

async function openReplayCapture(opts = {}){
  const isTrade = !!(opts && opts.trade && typeof opts.trade === 'object');
  if (typeof trLocked === 'function' && trLocked()){
    window.showToast?.('⚠ 盲测练习进行中暂不可直接收藏，请结束后从战绩收入题库', 'warn', 2400);
    return;
  }
  if (!isTrade && !isManualReplayActive()){
    window.showToast?.('⚠ 请先进入手动复盘模式', 'warn', 2000);
    return;
  }
  stopPlay();
  let payload;
  if (isTrade){
    const t = opts.trade;
    const sym = opts.sym || t.sym || (typeof currentSym === 'string' ? currentSym : '');
    const tf = opts.tf || t.tf || (typeof activeTF === 'string' ? activeTF : '1D');
    let candles = Array.isArray(opts.candles) ? opts.candles : ((sym === currentSym && DATA?.levels?.[tf]?.candles) ? DATA.levels[tf].candles : null);
    if (!candles && typeof KbinStore !== 'undefined' && sym){
      try {
        const d = await KbinStore.loadSymbol(sym, false);
        candles = d?.levels?.[tf]?.candles || null;
      } catch {}
    }
    payload = { trade: t, sym, tf, candles };
  } else {
    const bar = typeof curBar === 'function' ? curBar() : null;
    const candles = (typeof L === 'function' ? L()?.candles : null) || null;
    const mine = (typeof positions !== 'undefined' && Array.isArray(positions) && typeof posLayoutOk === 'function')
      ? positions.filter(p => posLayoutOk(p)) : [];
    payload = { sym: currentSym, tf: activeTF, bar, candles, openPos: mine[0] || null };
  }
  try {
    if (typeof window.QBankUI?.openReplayCaptureModal !== 'function' && typeof LazyFeatures !== 'undefined'){
      await LazyFeatures.ensure('qbank');
    }
    if (typeof window.QBankUI?.openReplayCaptureModal !== 'function'){
      window.showToast?.('⚠ 题库模块未就绪，请刷新重试', 'warn', 2400);
      return;
    }
    await window.QBankUI.openReplayCaptureModal(payload);
  } catch (e){
    window.showToast?.('⚠ 打开入题库弹窗失败：' + (e?.message || e), 'warn', 2600);
  }
}
window.openReplayCapture = openReplayCapture;

function setReplaySpeed(spd, opts = {}){
  const v = Number(spd);
  replaySpeed = REPLAY_SPEEDS.includes(v) ? v : 1;
  const btn = document.getElementById('replaySpeed');
  if (btn){
    btn.textContent = `${replaySpeed}x`;
    btn.classList.toggle('is-fast', replaySpeed > 1);
    btn.classList.toggle('is-slow', replaySpeed < 1);
  }
  if (!opts.silent) ReplayProgress.setSpeed(replaySpeed);
  if (replayTimer){
    stopPlay();
    togglePlay();
  }
  window.MobileUX?.sync?.();
  return replaySpeed;
}
function cycleReplaySpeed(){
  const idx = REPLAY_SPEEDS.indexOf(replaySpeed);
  const next = REPLAY_SPEEDS[(idx + 1) % REPLAY_SPEEDS.length];
  setReplaySpeed(next);
  window.showToast?.(`复盘倍速：${next}x`, 'info', 1200);
  return next;
}
window.setReplaySpeed = setReplaySpeed;
window.cycleReplaySpeed = cycleReplaySpeed;
window.getReplaySpeed = () => replaySpeed;

const _allTimesCache = new WeakMap();
function allTimes(){
  if (chunkedActive()) return ChunkStore.win ? ChunkStore.win.times : [];
  const lv = L();
  if (!lv) return [];
  if (lv._kbin?.times) return lv._kbin.times;
  const candles = lv.candles;
  if (!Array.isArray(candles) || !candles.length) return [];
  let cached = _allTimesCache.get(candles);
  if (!cached || cached.length !== candles.length){
    cached = new Float64Array(candles.length);
    for (let i = 0; i < candles.length; i++) cached[i] = candles[i][0];
    _allTimesCache.set(candles, cached);
  }
  return cached;
}
function replayPos(times, wall){
  const n = times ? times.length : 0;
  if (!n) return -1;
  const isW = typeof activeTF !== 'undefined' && activeTF === '1W';
  let lo = 0, hi = n - 1, pos = -1;
  if (!isW){
    while (lo <= hi){
      const mid = (lo + hi) >>> 1;
      if (times[mid] <= wall){ pos = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return pos;
  }
  while (lo <= hi){
    const mid = (lo + hi) >>> 1;
    if (barAvailTs(times[mid], '1W') <= wall){ pos = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return pos;
}
function setReplayT(ts, opts = {}){
  const times = allTimes();
  if (!times.length) return;
  replayT = resolveBarTime(ts);
  const locked = typeof trLocked === 'function' && trLocked();
  if (!locked){
    const pos = replayPos(times, replayT);
    const shown = pos >= 0 ? pos + 1 : 0;
    document.getElementById('replayInfo').textContent =
      `${fmtTime(replayT)} · ${shown}/${times.length}`;
    const inp = document.getElementById('replayDate');
    if (inp){
      const d = new Date(replayT * 1000);
      const ymd = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
      inp.value = chunkedActive()
        ? `${ymd}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`
        : ymd;
    }
  }
  checkStopAndLiquidate();   // 新K线: 检查止损/爆仓
  checkAccountBlowup();      // 账户级爆仓: 净值≤0 强平并结束本局
  if (typeof window.dismissOpenUndoToasts === 'function') window.dismissOpenUndoToasts();
  refreshAll({ light: true, step: true, fromTrainerStep: !!opts.fromTrainerStep });   // 步进轻量刷新: 图表立即更新, 侧栏面板 rAF 合并
  if (!opts.fromTrainerStep) window.updateReplayDrillUI?.();
  if (isManualReplayActive()) ReplayProgress.saveCurrent(false);
  window.CoverageUI?.syncReplayCursor?.(replayT);
}
// 模式徽标与重点色: 复盘=蓝 / 练习=橙; body class 统一由这里维护
function updateModeBadge(){
  const on = !!TR.active;
  document.body.classList.toggle('mode-trainer', on);
  document.body.classList.toggle('mode-replay', !on && inReplay());
  const el = document.getElementById('modeBadge');
  if (!el) return;
  let txt = '', cls = '';
  if (on){
    txt = TR.revealed ? '练习 · 已揭示' : (document.body.classList.contains('trainer-blind') ? '练习中 · 盲测' : '练习中');
    cls = 'trainer';
  } else if (inReplay()){
    txt = '复盘中'; cls = 'replay';
  }
  el.textContent = txt;
  el.className = 'mode-badge' + (cls ? ' ' + cls : '');
  window.updateReplayDrillUI?.();
  updateReplayResumeUI();
  window.CoverageUI?.scheduleRefresh?.();
}
function resolveBarTime(ts){
  const times = allTimes();
  if (!times.length) return ts;
  if (ts == null){
    const i = Math.floor(times.length * 0.8);
    return barAvailTs(times[i]);
  }
  const lastAvail = barAvailTs(times[times.length - 1]);
  if (ts > lastAvail) return lastAvail;
  return ts;
}
function rebaseReplayCursor(){
  if (!inReplay()) return;
  const wall = replayT;
  setReplayT(wall);
  const d = new Date(replayT * 1000);
  const ymd = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
  const inp = document.getElementById('replayDate');
  if (inp) inp.value = chunkedActive()
    ? `${ymd}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`
    : ymd;
}
function enterReplay(ts, opts = {}){
  stopPlay();
  window.ReplayCoverage?.newPass?.();
  let target = ts;
  let resumed = null;
  if (target == null && !(typeof TR !== 'undefined' && TR.active) && !DATA?._isCaseDataset && !opts.ignoreSaved && typeof currentSym === 'string' && typeof activeTF === 'string'){
    const saved = ReplayProgress.getCursor(currentSym, activeTF);
    const times0 = allTimes();
    if (saved && times0.length && saved.ts >= times0[0] && saved.ts <= times0[times0.length - 1]){
      target = saved.ts;
      resumed = saved;
    }
  }
  replayT = resolveBarTime(target == null ? target : barAvailTs(target));
  applyReplayChrome(replayT);
  updateModeBadge();
  if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
  renderJournal();   // 刷新复盘模式显示与按钮可用态
  refreshAll();
  window.updateReplayDrillUI?.();
  if (isManualReplayActive()) ReplayProgress.saveCurrentNow();
  updateReplayResumeUI();
  window.CoverageUI?.syncReplayCursor?.(replayT);
  if (typeof setSideTab === 'function') setSideTab('trade');
  if (resumed && !opts.silent){
    window.showToast?.(`↩ 已接续上次复盘断点：${_fmtBpDate(resumed.ts, activeTF)}`, 'info', 2200);
  }
}
function exitReplay(opts = {}){
  const deferRender = !!(opts && opts.deferRender);
  const wasManual = isManualReplayActive();
  stopPlay();
  if (wasManual) ReplayProgress.saveCurrentNow();
  window.ReplayCoverage?.newPass?.();
  window.closeToolbarPopovers?.();
  window.closeDrillEntry?.({ force: true });
  const openMine = (wasManual && typeof positions !== 'undefined' && Array.isArray(positions) && typeof posLayoutOk === 'function')
    ? positions.filter(p => posLayoutOk(p)).length : 0;
  replayT = null;
  document.getElementById('replayCtl').style.display = 'none';
  document.getElementById('replayBtn').classList.remove('active');
  document.getElementById('replayInfo').textContent = '';
  updateModeBadge();
  if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
  if (!deferRender){
    renderJournal();   // 退出复盘: 刷新模式显示与按钮可用态
    refreshAll();
  }
  window.updateReplayDrillUI?.();
  updateReplayResumeUI();
  if (!deferRender){
    if (!TR.active && typeof setSideTab === 'function') setSideTab('logic');
    if (typeof setDefaultReadableRange === 'function') setDefaultReadableRange();
    else chart.timeScale().fitContent();
  }
  if (wasManual && openMine > 0 && !opts.silent){
    window.showToast?.(`ℹ 已保存断点与 ${openMine} 笔未平仓持仓，下次点击「继续复盘」可继续`, 'info', 2800);
  }
}
function stopPlay(){
  const wasPlaying = !!replayTimer;
  if (replayTimer){ clearInterval(replayTimer); replayTimer = null; }
  const pb = document.getElementById('replayPlay');
  if (pb) pb.textContent = '▶ 播放';
  if (wasPlaying && isManualReplayActive()) ReplayProgress.saveCurrentNow();
}
function stepReplay(dir, opts = {}){
  const times = allTimes();
  if (!times.length) return;
  const i = replayPos(times, replayT);
  const ni = i + dir;
  if (ni < 0 || ni >= times.length) return;
  if (dir > 0 && i >= 0 && isManualReplayActive()){
    window.ReplayCoverage?.onReplayStep?.(currentSym, activeTF, times[i], times[ni], 'manual');
  }
  setReplayT(barAvailTs(times[ni]), opts);
  // 分钟级: 步进到窗口末尾时自动续载下一分片并补一步(普通复盘向右漫游用)
  if (chunkedActive() && dir > 0 && ni === times.length - 1 && !ChunkStore._extending){
    ChunkStore._extending = true;
    ChunkStore.extend(1).then(added => {
      ChunkStore._extending = false;
      if (added > 0){ refreshAll(); stepReplay(1); }
    });
  }
}
function togglePlay(){
  if (replayTimer){ stopPlay(); return; }
  const times = allTimes();
  if (!times.length) return;
  let i = replayPos(times, replayT);
  if (i >= times.length - 1){ i = -1; window.ReplayCoverage?.newPass?.(); }   // 到末尾则从头播放并计为新一趟
  document.getElementById('replayPlay').textContent = '⏸ 暂停';
  const tick = () => {
    const prevIdx = i;
    i++;
    if (i >= times.length){ stopPlay(); return; }
    if (prevIdx >= 0 && isManualReplayActive()){
      window.ReplayCoverage?.onReplayStep?.(currentSym, activeTF, times[prevIdx], times[i], 'manual');
    }
    setReplayT(barAvailTs(times[i]));
  };
  replayTimer = setInterval(tick, replayStepMs());
}
function jumpReplayToInputValue(v){
  if (!v) return false;
  const d = String(v).trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/);
  if (!d) return false;
  stopPlay();
  window.ReplayCoverage?.newPass?.();
  const targetTs = Date.UTC(+d[1], +d[2] - 1, +d[3], +(d[4] || 0), +(d[5] || 0)) / 1000;
  if (inReplay()) setReplayT(targetTs);
  else enterReplay(targetTs);
  return true;
}
window.jumpReplayToYmd = jumpReplayToInputValue;
function setupReplay(){
  setReplaySpeed(ReplayProgress.getSpeed(), { silent: true });
  const btn = document.getElementById('replayBtn');
  btn.addEventListener('click', () => inReplay() ? exitReplay() : enterReplay());
  const jumpToInputDate = () => {
    const v = document.getElementById('replayDate').value;
    jumpReplayToInputValue(v);
  };
  document.getElementById('replayGo').addEventListener('click', jumpToInputDate);
  document.getElementById('replayDate').addEventListener('change', jumpToInputDate);
  document.getElementById('replayPrev').addEventListener('click', () => { stopPlay(); stepReplay(-1); });
  document.getElementById('replayNext').addEventListener('click', () => { stopPlay(); stepReplay(1); });
  document.getElementById('replayPlay').addEventListener('click', togglePlay);
  document.getElementById('replaySpeed')?.addEventListener('click', cycleReplaySpeed);
  document.getElementById('replaySaveQbBtn')?.addEventListener('click', () => openReplayCapture());
  document.getElementById('replayBpBtn')?.addEventListener('click', () => {
    stopPlay();
    renderReplayBpPopover();
  });
  const bpPanel = document.getElementById('replayBpPanel');
  const doSaveBp = () => {
    const inp = document.getElementById('rbpLabelInp');
    const res = ReplayProgress.saveCurrentBookmark(inp?.value || '');
    if (res){
      window.showToast?.(`📌 ${res.updated ? '已更新' : '已保存'}断点：${res.item.label}`, 'ok', 1800);
      renderReplayBpPopover();
    }
  };
  bpPanel?.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target?.id === 'rbpLabelInp'){ e.preventDefault(); doSaveBp(); }
  });
  bpPanel?.addEventListener('click', e => {
    const el = e.target.closest('[data-rbp]');
    if (!el) return;
    const act = el.dataset.rbp;
    if (act === 'save'){ doSaveBp(); return; }
    if (act === 'jump-start'){
      const times = allTimes();
      if (!times.length) return;
      const idx = Math.min(times.length - 1, Math.min(200, Math.floor(times.length * 0.25)));
      setReplayT(barAvailTs(times[idx]));
      renderReplayBpPopover();
      window.closeToolbarPopovers?.();
      window.showToast?.(`↩ 已跳至 ${_fmtBpDate(times[idx], activeTF)}`, 'info', 1600);
      return;
    }
    if (act === 'jump-80'){
      const times = allTimes();
      if (!times.length) return;
      const idx = Math.floor(times.length * 0.8);
      setReplayT(barAvailTs(times[idx]));
      renderReplayBpPopover();
      window.closeToolbarPopovers?.();
      return;
    }
    if (act === 'clear-cur'){
      ReplayProgress.clearCursor(currentSym, activeTF);
      renderReplayBpPopover();
      updateReplayResumeUI();
      window.showToast?.(`已清除 ${currentSym} ${activeTF} 的自动续刷进度`, 'info', 1800);
      return;
    }
    if (act === 'go-bp'){
      const ts = Number(el.dataset.ts);
      if (Number.isFinite(ts)){ setReplayT(barAvailTs(ts)); window.closeToolbarPopovers?.(); }
      return;
    }
    if (act === 'del-bp'){
      if (ReplayProgress.removeBookmark(el.dataset.id)) renderReplayBpPopover();
      return;
    }
    if (act === 'go-cur'){
      const ts = Number(el.dataset.ts);
      if (el.dataset.sym && Number.isFinite(ts)) jumpToReplayTarget(el.dataset.sym, el.dataset.tf || '1D', ts);
      return;
    }
    if (act === 'del-cur'){
      if (ReplayProgress.clearCursor(el.dataset.sym, el.dataset.tf)){ renderReplayBpPopover(); updateReplayResumeUI(); }
    }
  });
  document.getElementById('replayExit').addEventListener('click', exitReplay);
  const flush = () => { if (isManualReplayActive()) ReplayProgress.saveCurrentNow(); else ReplayProgress.persist(); };
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', flush);
  updateReplayResumeUI();
}

// ---- 一键快照: 仅合成当前可见面板 → 剪贴板 ----
function setupSnapshot(){
  document.getElementById('snapshotBtn').addEventListener('click', async () => {
    // 有未读错误时优先展示完整堆栈(诊断用), 无错误才走截图
    if (globalThis.__ERRS && __ERRS.length){
      alert('最近捕获的错误:\n\n' + __ERRS.map((s, i) => `[${i + 1}] ${s}`).join('\n\n'));
      __ERRS.length = 0;
      const sb = document.getElementById('snapshotBtn');
      if (sb) sb.innerHTML = window.UI_ICONS?.camera || '📷';
      return;
    }
    try {
      const canvases = [chart.takeScreenshot()];
      if (!document.getElementById('volume')?.classList.contains('pane-off')) canvases.push(volumeChart.takeScreenshot());
      if (!document.getElementById('macd')?.classList.contains('pane-off')) canvases.push(macdChart.takeScreenshot());
      const W = Math.max(...canvases.map(c => c.width));
      const H = canvases.reduce((sum, c) => sum + c.height, 0) + 30;
      const out = document.createElement('canvas');
      out.width = W; out.height = H;
      const ctx = out.getContext('2d');
      ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--plane').trim() || '#131722';
      ctx.fillRect(0, 0, W, H);
      // 标题行
      ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim() || '#fff';
      ctx.font = '13px -apple-system, sans-serif';
      const symShow = trLocked() ? '???' : DATA.meta.symbol;   // 盲测态快照不泄露品种
      const info = inReplay()
        ? `${symShow} ${activeTF} · 复盘至 ${fmtTime(replayT)}`
        : `${symShow} ${activeTF} · ${fmtTime(candlesFor(activeView).at(-1)?.time)}`;
      ctx.fillText(info, 12, 20);
      let y = 30;
      for (const c of canvases){ ctx.drawImage(c, 0, y); y += c.height; }
      // 仅复制到剪贴板(不下载)
      const blob = await new Promise(r => out.toBlob(r, 'image/png'));
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        flashBtn('snapshotBtn', '✓ 图表快照已复制到剪贴板');
      } catch { flashBtn('snapshotBtn', '✗ 剪贴板不可用，请检查浏览器权限'); }
    } catch (e) { window.showToast?.('✗ 快照失败：' + e.message, 'err', 3000); }
  });
}
function flashBtn(id, txt){
  // 业务通知统一走独立浮动 Toast，不再把消息硬塞进「📷」快照按钮文字
  if (id === 'snapshotBtn' && typeof window.showToast === 'function' && !String(txt || '').includes('点此查看') && txt !== '📷'){
    window.showToast(txt);
    return;
  }
  const b = document.getElementById(id);
  if (!b) return;
  const old = b.textContent;
  b.textContent = txt;
  setTimeout(() => { b.textContent = old; }, 1600);
}
