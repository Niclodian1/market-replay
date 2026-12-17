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

  topMarks(v).forEach(x => {
    if (layers.fractals && !sellTimes.has(x.time) && !fastTimes.has(x.time)) out.push({ time:x.time, position:'aboveBar', color:T.top, shape:'arrowDown', text:'', size:1 });
  });
  botMarks(v).forEach(x => {
    if (layers.fractals && !fastTimes.has(x.time)) out.push({ time:x.time, position:'belowBar', color:T.bottom, shape:'arrowUp', text:'', size:1 });
  });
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

function buildVolData(v, startIdx = 0){
  const T = t(), cs = candlesFor(v), vols = volArrFor(v);
  const upCol = T.up + '99', dnCol = T.down + '99';
  const n = cs.length, a = Math.max(0, startIdx | 0);
  const out = new Array(Math.max(0, n - a));
  for (let i = a, j = 0; i < n; i++, j++){
    const c = cs[i];
    out[j] = { time: c.time, value: vols[i], color: c.close >= c.open ? upCol : dnCol };
  }
  return out;
}

function buildMacdData(v, startIdx = 0){
  const T = t(), m = macdFor(v), cs = candlesFor(v);
  const upCol = T.up, dnCol = T.down;
  const n = cs.length, a = Math.max(0, startIdx | 0), len = Math.max(0, n - a);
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

let _applySeriesRaf = 0, _renderedCandleFrame = null;
// 单次合批 setMarkers 守卫: 防止 rebuildMA → cover67 / ma20v3 / macd3seg 在一次刷新里重复跑 3~4 遍 buildMarkers + setMarkers
window._batchingMarkers = false;
function applySeries(opts = {}){
  _applyingSeries = true;
  window._batchingMarkers = true;
  if (_applySeriesRaf) cancelAnimationFrame(_applySeriesRaf);
  try {
    const v = activeView, cs = candlesFor(v), bar = cs.at(-1), previous = _renderedCandleFrame;
    const win = typeof chartSliceRange === 'function' ? chartSliceRange(cs.length) : { start: 0, end: cs.length };
    const winStart = win.start;
    const append = !!(opts.step && trLocked() && previous?.view === v && previous.theme === themeKey() &&
      previous.winStart === winStart &&
      cs.length === previous.length + 1 && cs[winStart] === previous.first && cs.at(-2) === previous.last);
    let md = null;
    if (append){
      const T = t(), i = cs.length - 1, m = macdFor(v);
      candleSeries.update(bar);
      volumeSeries.update({ time: bar.time, value: volArrFor(v)[i], color: (bar.close >= bar.open ? T.up : T.down) + '99' });
      macdHistSeries.update({ time: bar.time, value: m.hist[i], color: m.hist[i] >= 0 ? T.up : T.down });
      macdLineSeries.update({ time: bar.time, value: m.diff[i] });
      macdSignalSeries.update({ time: bar.time, value: m.dea[i] });
    } else {
      const sliceCs = winStart > 0 ? cs.slice(winStart) : cs;
      candleSeries.setData(sliceCs);
      volumeSeries.setData(buildVolData(v, winStart));
      md = buildMacdData(v, winStart);
      macdHistSeries.setData(md.hist);
      macdLineSeries.setData(md.diff);
      macdSignalSeries.setData(md.dea);
    }
    buildMaps(v, append);
    rebuildMA(append);
    if (!append && typeof applyPriceFormats === 'function') applyPriceFormats(cs, md);
    if (typeof aiMa20AlgoRefresh === 'function') aiMa20AlgoRefresh();
    if (typeof macd3segRefresh === 'function') macd3segRefresh();
    if (typeof shelfDetectorRefresh === 'function') shelfDetectorRefresh();
    if (typeof structureAnnotatorRefresh === 'function') structureAnnotatorRefresh();
    // 所有子模块状态同步完成后, 统一只执行 1 次 buildMarkers + setMarkers!
    window._batchingMarkers = false;
    candleSeries.setMarkers(buildMarkers(v));
    _renderedCandleFrame = { view: v, theme: themeKey(), winStart, first: cs[winStart], last: bar, length: cs.length };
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
  // 练习视口锁定: 任何刷新(fitContent/切视图/步进)后都把可视范围拉回锁定窗口
  if (trLocked()) requestAnimationFrame(lockViewport);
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

async function setTF(tf){
  const isCaseTf = !!(DATA?._isCaseDataset && DATA.levels?.[tf]);
  if (!isCaseTf && typeof SYSTEM_TFS !== 'undefined' && SYSTEM_TFS.length && !SYSTEM_TFS.includes(tf)
      && !(typeof CHUNK_TFS !== 'undefined' && CHUNK_TFS.includes(tf))){
    tf = '1D';
  }
  const switching = tf !== activeTF;
  const needChunkLoad = CHUNK_TFS.includes(tf) && !(ChunkStore.win && ChunkStore.win.key === `${currentSym}/${TF_DIR[tf]}`);
  if (!switching && !needChunkLoad) return;
  stopPlay();
  if (tf !== '1D') window.closeDrillEntry?.({ force: true });
  _activeSubPane = null;
  activeTF = tf;
  window.updateReplayDrillUI?.();
  if (typeof renderTfTabs === 'function') renderTfTabs();
  document.querySelectorAll('#tfToggle button').forEach(b => b.classList.toggle('active', b.dataset.tf === tf));
  document.getElementById('symbolBadge').textContent = `${DATA.meta.symbol} · ${tf}`;
  chart.applyOptions(chartOptions());
  // 副图必须保持 autoSize: false，由 alignPanes() 统一管理尺寸，避免开启内部 ResizeObserver 与主图抢占尺寸导致抖动
  volumeChart.applyOptions({ ...chartOptions(), autoSize: false, grid: { vertLines: { visible: false }, horzLines: { color: t().grid } }, timeScale: { ...chartOptions().timeScale, visible: false } });
  macdChart.applyOptions({ ...chartOptions(), autoSize: false, grid: { vertLines: { visible: false }, horzLines: { color: t().grid } }, timeScale: { ...chartOptions().timeScale, visible: false } });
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
      refreshAll();
      chart.timeScale().fitContent();
      return;
    }
  } else {
    ChunkStore.win = null;   // 离开分钟级释放窗口内存
  }
  if (inReplay()) rebaseReplayCursor();
  if (typeof window.MarketContext?.syncEarnButton === 'function') window.MarketContext.syncEarnButton();
  refreshAll();
  if (inReplay()){
    requestAnimationFrame(alignPanes);
    return;
  }
  if (chunkedActive() && ChunkStore.win && ChunkStore.win.candles.length > 60) {
    // 分钟级分片周期默认锚定右侧最新窗口 (预留左缘 > 30 根，避免切入瞬间触发左缘 <30 的自动前插分片死循环)
    const n = ChunkStore.win.candles.length;
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(35, n - 240), to: n + 5 });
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
function setReplaySpeed(spd){
  const v = Number(spd);
  replaySpeed = REPLAY_SPEEDS.includes(v) ? v : 1;
  const btn = document.getElementById('replaySpeed');
  if (btn){
    btn.textContent = `${replaySpeed}x`;
    btn.classList.toggle('is-fast', replaySpeed > 1);
    btn.classList.toggle('is-slow', replaySpeed < 1);
  }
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

function allTimes(){
  if (chunkedActive()) return ChunkStore.win ? ChunkStore.win.times : [];
  return L().candles.map(c => c[0]);
}
function replayPos(times, wall){
  let pos = -1;
  for (let i = 0; i < times.length; i++){
    if (barAvailTs(times[i]) <= wall) pos = i;
  }
  return pos;
}
function setReplayT(ts){
  const times = allTimes();
  if (!times.length) return;
  replayT = resolveBarTime(ts);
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
  checkStopAndLiquidate();   // 新K线: 检查止损/爆仓
  checkAccountBlowup();      // 账户级爆仓: 净值≤0 强平并结束本局
  if (typeof window.dismissOpenUndoToasts === 'function') window.dismissOpenUndoToasts();
  refreshAll({ light: true, step: true });   // 步进轻量刷新: 图表立即更新, 侧栏面板 rAF 合并
  window.updateReplayDrillUI?.();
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
function enterReplay(ts){
  stopPlay();
  replayT = resolveBarTime(ts == null ? ts : barAvailTs(ts));
  document.getElementById('replayCtl').style.display = 'flex';
  document.getElementById('replayBtn').textContent = '复盘中…';
  document.getElementById('replayBtn').classList.add('active');
  updateModeBadge();
  {
    const d = new Date(replayT * 1000);
    const ymd = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
    document.getElementById('replayDate').value = chunkedActive()
      ? `${ymd}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`
      : ymd;
  }
  const times = allTimes();
  const idx = replayPos(times, replayT);
  document.getElementById('replayInfo').textContent =
    `${fmtTime(replayT)} · ${idx >= 0 ? idx + 1 : 0}/${times.length}`;
  if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
  renderJournal();   // 刷新复盘模式显示与按钮可用态
  refreshAll();
  window.updateReplayDrillUI?.();
  if (typeof setSideTab === 'function') setSideTab('trade');
}
function exitReplay(){
  stopPlay();
  window.closeDrillEntry?.({ force: true });
  replayT = null;
  document.getElementById('replayCtl').style.display = 'none';
  document.getElementById('replayBtn').textContent = '进入复盘';
  document.getElementById('replayBtn').classList.remove('active');
  document.getElementById('replayInfo').textContent = '';
  updateModeBadge();
  if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
  renderJournal();   // 退出复盘: 刷新模式显示与按钮可用态
  refreshAll();
  window.updateReplayDrillUI?.();
  if (!TR.active && typeof setSideTab === 'function') setSideTab('logic');
  chart.timeScale().fitContent();
}
function stopPlay(){
  if (replayTimer){ clearInterval(replayTimer); replayTimer = null; }
  const pb = document.getElementById('replayPlay');
  if (pb) pb.textContent = '▶ 播放';
}
function stepReplay(dir){
  const times = allTimes();
  if (!times.length) return;
  const i = replayPos(times, replayT);
  const ni = i + dir;
  if (ni < 0 || ni >= times.length) return;
  setReplayT(barAvailTs(times[ni]));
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
  if (i >= times.length - 1) i = -1;   // 到末尾则从头播放
  document.getElementById('replayPlay').textContent = '⏸ 暂停';
  const tick = () => {
    i++;
    if (i >= times.length){ stopPlay(); return; }
    setReplayT(barAvailTs(times[i]));
  };
  replayTimer = setInterval(tick, replayStepMs());
}
function jumpReplayToInputValue(v){
  if (!v) return false;
  const d = String(v).trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/);
  if (!d) return false;
  stopPlay();
  const targetTs = Date.UTC(+d[1], +d[2] - 1, +d[3], +(d[4] || 0), +(d[5] || 0)) / 1000;
  if (inReplay()) setReplayT(targetTs);
  else enterReplay(targetTs);
  return true;
}
window.jumpReplayToYmd = jumpReplayToInputValue;
function setupReplay(){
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
  document.getElementById('replayExit').addEventListener('click', exitReplay);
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
