// js/07-main.js — 全屏 / 面板对齐 / 统计与列表 / 控件绑定 / 初始化
// 手绘线(趋势线/水平线/斐波那契/折线)已迁移到 js/08-draw.js, 使用 TradingView 风格画线组件。
// 鼠标像素 Y → 真实价位(测距完全跟手的关键, 而非取K线收盘价)
const cursorPrice = y => candleSeries.coordinateToPrice(y);

// ---- 全屏模式: 仅图表区(chart-pane)全屏, 侧栏隐藏 ----
function setupFullscreen(){
  document.getElementById('fsBtn').addEventListener('click', () => {
    const pane = document.querySelector('.chart-pane');
    if (!document.fullscreenElement){
      (pane.requestFullscreen?.() || Promise.reject()).catch(() =>
        window.showToast?.('⚠ 当前环境不支持或拒绝了全屏请求', 'warn', 2400));
    } else {
      document.exitFullscreen?.();
    }
  });
  document.addEventListener('fullscreenchange', () => {
    const fb = document.getElementById('fsBtn');
    if (fb) {
      const icoHtml = document.fullscreenElement
        ? (window.UI_ICONS?.fsExit || '⤢')
        : (window.UI_ICONS?.fsEnter || '⛶');
      const icoSlot = fb.querySelector('.vm-ico');
      const lblSlot = fb.querySelector('.vm-lbl');
      if (icoSlot) icoSlot.innerHTML = icoHtml;
      else fb.innerHTML = icoHtml;
      if (lblSlot) lblSlot.textContent = document.fullscreenElement ? '退出全屏' : '图表全屏';
      fb.title = document.fullscreenElement ? '退出全屏 (Esc)' : '图表全屏';
      window.uiMotion?.animateIconSwap?.(fb);
    }
    setTimeout(() => chart.applyOptions({ width: undefined, height: undefined }), 120);
  });
}

function applyTheme(){
  chart.applyOptions(chartOptions());
  candleSeries.applyOptions({
    upColor: t().up, downColor: t().down,
    borderUpColor: t().up, borderDownColor: t().down,
    wickUpColor: t().up, wickDownColor: t().down,
  });
  macdLineSeries.applyOptions({ color: t().ink2 });
  macdSignalSeries.applyOptions({ color: t().muted });
  const winStart = typeof chartWinOffset === 'function' ? chartWinOffset() : 0;
  const winEndRaw = typeof chartWinEnd === 'function' ? chartWinEnd() : 0;
  const winEnd = winEndRaw > winStart ? winEndRaw : null;
  window._batchingMarkers = true;
  try {
    volumeSeries.setData(buildVolData(activeView, winStart, winEnd));
    if (typeof buildMacdHistData === 'function'){
      macdHistSeries.setData(buildMacdHistData(activeView, winStart, winEnd));
    } else {
      macdHistSeries.setData(buildMacdData(activeView, winStart, winEnd).hist);
    }
    if (typeof window._syncRenderedTheme === 'function') window._syncRenderedTheme();
    buildMaps(activeView);
    renderTradeList();
    computeStats();
    renderTradePanel();
    refreshTrades();
    if (typeof refreshChanOverlay === 'function') refreshChanOverlay();
    if (typeof refreshPositionLines === 'function') refreshPositionLines();
    if (typeof macd3segRefresh === 'function') macd3segRefresh();
    if (typeof shelfDetectorRefresh === 'function') shelfDetectorRefresh();
    if (typeof structureAnnotatorRefresh === 'function') structureAnnotatorRefresh();
    if (typeof window.syncWeeklySplitChart === 'function') window.syncWeeklySplitChart();
  } finally {
    window._batchingMarkers = false;
  }
  const markers = buildMarkers(activeView);
  if (typeof window._setMarkersMemo === 'function') window._setMarkersMemo(markers);
  else candleSeries.setMarkers(markers);
}

// 价格格式化: 自适应精度(PEPE 等微价币 ≥0.01 显示4位, 否则8位; 常规价格1位)
const fmt = n => {
  n = Number(n);
  if (!Number.isFinite(n)) return String(n);
  const abs = Math.abs(n);
  const d = abs >= 1 ? 1 : abs >= 0.01 ? 4 : 8;
  const neg = n < 0;
  let s = (neg ? -n : n).toFixed(d);
  if (d > 0) s = s.replace(/\.?0+$/, '');
  const dot = s.indexOf('.');
  const intLen = dot < 0 ? s.length : dot;
  if (intLen <= 3) return (neg && s !== '0' ? '-' : '') + s;
  let i = intLen % 3;
  let out = i > 0 ? s.slice(0, i) : '';
  for (; i < intLen; i += 3) out += (out ? ',' : '') + s.slice(i, i + 3);
  return (neg ? '-' : '') + out + (dot < 0 ? '' : s.slice(dot));
};
// 信号悬停详情卡(fixed 定位跟随光标): 展示买卖点/背驰/盘整/交易的完整生成依据
const pointCardEl = document.createElement('div');
pointCardEl.className = 'point-card';
pointCardEl.style.display = 'none';
document.body.appendChild(pointCardEl);

// 零回流固定节点池: 彻底消灭 mousemove 每像素重建 innerHTML 与强制同步布局
let _ohNodes = null;
function _ensureOhlcNodes(oh){
  if (_ohNodes && _ohNodes.host === oh) return _ohNodes;
  oh.innerHTML = 'O <span data-o></span>  H <span data-h style="color:var(--up)"></span>  L <span data-l style="color:var(--down)"></span>  C <span data-c></span>';
  _ohNodes = {
    host: oh,
    o: oh.querySelector('[data-o]'),
    h: oh.querySelector('[data-h]'),
    l: oh.querySelector('[data-l]'),
    c: oh.querySelector('[data-c]'),
  };
  return _ohNodes;
}
let _distNodes = null;
function _ensureDistNodes(dist){
  if (_distNodes && _distNodes.host === dist) return _distNodes;
  dist.innerHTML = '<div data-pp style="font-weight:700"></div><div data-dp></div><div data-nb style="color:var(--muted)"></div>';
  _distNodes = {
    host: dist,
    pp: dist.querySelector('[data-pp]'),
    dp: dist.querySelector('[data-dp]'),
    nb: dist.querySelector('[data-nb]'),
  };
  return _distNodes;
}

// 缓存图表布局几何(仅 ResizeObserver / 滚轮尺寸变更更新, 彻底消除 mousemove 内 getBoundingClientRect 强制回流)
const _chartGeom = { boxTop: 0, chTop: 0, chLeft: 0, chHeight: 400, rightW: 68 };
function _refreshChartGeom(){
  const box = document.querySelector('.chart-box');
  const ch = document.getElementById('chart');
  if (!box || !ch) return;
  const br = box.getBoundingClientRect();
  const cr = ch.getBoundingClientRect();
  _chartGeom.boxTop = br.top;
  _chartGeom.chTop = cr.top;
  _chartGeom.chLeft = cr.left;
  _chartGeom.chHeight = cr.height || 400;
  try {
    const rw = chart.priceScale('right').width();
    if (rw && Number.isFinite(rw)) _chartGeom.rightW = Math.max(54, rw);
  } catch {}
}
if (typeof ResizeObserver !== 'undefined'){
  const _geomRo = new ResizeObserver(_refreshChartGeom);
  const _chEl = document.getElementById('chart');
  if (_chEl) _geomRo.observe(_chEl);
}
window.addEventListener('resize', _refreshChartGeom, { passive: true });
requestAnimationFrame(_refreshChartGeom);

// 图例默认回退最新一根 K 线(告别 "BTC/USD — —" 空白态)，光标移入则实时跟踪悬停 K 线
let _lastLegendTime = null;
let _legendEls = null;
function renderLegendBar(bar){
  if (!_legendEls || !_legendEls.oh?.isConnected){
    _legendEls = {
      oh: document.getElementById('legendOhlc'),
      ch: document.getElementById('legendChg'),
      dt: document.getElementById('legendDate'),
      wk: document.getElementById('legendWeekend'),
    };
  }
  const { oh, ch, dt, wk } = _legendEls;
  if (!oh || !ch || !dt) return;
  const vf = typeof visibleFrameInfo === 'function' ? visibleFrameInfo(activeView) : null;
  const cs = vf ? vf.bars : candlesFor(activeView);
  const len = vf ? vf.len : cs.length;
  const d = bar || (len ? cs[len - 1] : null);
  if (!d){
    _lastLegendTime = null;
    oh.textContent = '—'; _ohNodes = null;
    ch.textContent = ''; dt.textContent = '—';
    if (wk) { wk.hidden = true; wk.textContent = ''; }
    if (typeof window.updateLegendFgi === 'function') window.updateLegendFgi(null);
    return;
  }
  const nodes = _ensureOhlcNodes(oh);
  const blind = typeof trLocked === 'function' && trLocked();
  if (!blind) dt.textContent = fmtTime(d.time);
  if (wk){
    const Wk = window.MarketShared?.Weekend;
    const showWk = !!(typeof TR !== 'undefined' && TR.active && Wk?.isEnabled?.());
    const rem = showWk ? Wk.formatReminder(d.time, typeof activeTF !== 'undefined' ? activeTF : '1D') : null;
    if (rem){
      const wasHidden = wk.hidden;
      wk.hidden = false;
      if (wk.textContent !== rem.text) wk.textContent = rem.text;
      if (wk.title !== rem.title) wk.title = rem.title;
      if (wasHidden){
        wk.classList.remove('is-enter');
        void wk.offsetWidth;
        wk.classList.add('is-enter');
      }
    } else if (!wk.hidden){
      wk.hidden = true;
      wk.classList.remove('is-enter');
    }
  }
  if (typeof window.updateLegendFgi === 'function') window.updateLegendFgi(d.time);
  nodes.o.textContent = fmt(d.open);
  nodes.h.textContent = fmt(d.high);
  nodes.l.textContent = fmt(d.low);
  nodes.c.textContent = fmt(d.close);
  const i = bar ? idxMap[d.time] : (len - 1);
  const prev = (i > 0 && i < len && cs[i]?.time === d.time) ? cs[i - 1]?.close : null;
  if (prev){
    const pct = (d.close - prev) / prev * 100;
    ch.textContent = (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%';
    ch.style.color = pct >= 0 ? 'var(--up)' : 'var(--down)';
  } else ch.textContent = '';
  _lastLegendTime = d.time;
}
window.renderLegendBar = renderLegendBar;

// 120fps rAF 合帧十字光标处理器: 单帧最多执行 1 次, 0 次强制回流
let _crossRaf = 0;
let _pendingCross = null;
let _lastDetailKey = null;
function _renderMainDistTag(dist, pt, last, nb){
  if (!dist || !last || !pt){
    if (dist && dist.style.display !== 'none') dist.style.display = 'none';
    return;
  }
  if (pt.x < 0 || pt.y < 0 || pt.y > _chartGeom.chHeight){
    if (dist.style.display !== 'none') dist.style.display = 'none';
    return;
  }
  const px = cursorPrice(pt.y);
  if (px == null){
    if (dist.style.display !== 'none') dist.style.display = 'none';
    return;
  }
  const dp = px - last.close;
  const pp = last.close ? dp / last.close * 100 : 0;
  const col = dp >= 0 ? 'var(--up)' : 'var(--down)';
  const dn = _ensureDistNodes(dist);
  dn.pp.textContent = (pp >= 0 ? '+' : '') + pp.toFixed(2) + '%';
  dn.pp.style.color = col;
  dn.dp.textContent = (dp >= 0 ? '+' : '') + fmt(dp);
  dn.dp.style.color = col;
  dn.nb.textContent = nb > 0 ? `${nb}根` : '';
  dn.nb.style.display = nb > 0 ? '' : 'none';
  const rw = _chartGeom.rightW;
  const wStr = (rw - 2) + 'px';
  if (dist.style.width !== wStr) dist.style.width = wStr;
  const rawY = (_chartGeom.chTop - _chartGeom.boxTop) + pt.y;
  const tagH = nb > 0 ? 44 : 32;
  const top = (pt.y > _chartGeom.chHeight - tagH - 18)
    ? Math.max(4, rawY - tagH - 13)
    : (rawY + 13);
  dist.style.top = Math.round(top) + 'px';
  if (dist.style.display !== 'block') dist.style.display = 'block';
}
function _flushCrosshair(){
  _crossRaf = 0;
  const param = _pendingCross;
  _pendingCross = null;
  if (!param) return;
  const dist = document.getElementById('distTag');
  const tip = document.getElementById('markerTip');
  const cs = candlesFor(activeView);
  const last = cs.length ? cs[cs.length - 1] : null;
  const d = param.seriesData && param.seriesData.get(candleSeries);
  if (!param.time || !d){
    syncT = null;
    if (_lastLegendTime !== null) renderLegendBar(null);
    if (typeof window.MarketContext?.render === 'function') window.MarketContext.render(null);
    if (typeof window.ReplayHud?.render === 'function') window.ReplayHud.render(null);
    if (tip && tip.style.display !== 'none') tip.style.display = 'none';
    if (pointCardEl.style.display !== 'none'){ pointCardEl.style.display = 'none'; _lastDetailKey = null; }
    // 光标位于最新 K 线右侧空白区时仍展示距最新价波幅%与价差；光标离开图表则隐藏
    _renderMainDistTag(dist, param.point, last, 0);
    return;
  }
  syncT = param.time;
  if (d.time !== _lastLegendTime){
    renderLegendBar(d);
    if (typeof window.MarketContext?.render === 'function') window.MarketContext.render(d.time);
    if (typeof window.ReplayHud?.render === 'function') window.ReplayHud.render(d.time);
  }
  const i = idxMap[d.time];
  const nb = i == null ? 0 : Math.max(0, cs.length - 1 - i);
  _renderMainDistTag(dist, param.point, last, nb);

  const ents = detailMap && detailMap[d.time];
  if (ents && ents.length && param.point){
    if (_lastDetailKey !== d.time){
      _lastDetailKey = d.time;
      let h = '';
      for (const e of ents){
        h += `<div class="pc-t" style="color:${e.color}">${e.title}</div>`;
        h += `<div class="pc-r">${e.rows.map(r =>
          `<span class="pc-k">${r[0]}</span><span class="pc-v">${r[1]}</span>`).join('')}</div>`;
        if (e.why) h += `<div class="pc-why">${e.why}</div>`;
      }
      pointCardEl.innerHTML = h;
    }
    pointCardEl.style.display = 'block';
    const pw = pointCardEl.offsetWidth || 240, ph = pointCardEl.offsetHeight || 120;
    let px = _chartGeom.chLeft + param.point.x + 18, py = _chartGeom.chTop + param.point.y + 14;
    if (px + pw > window.innerWidth - 8) px = Math.max(8, _chartGeom.chLeft + param.point.x - pw - 14);
    if (py + ph > window.innerHeight - 8) py = Math.max(8, window.innerHeight - ph - 8);
    pointCardEl.style.left = Math.round(px) + 'px';
    pointCardEl.style.top = Math.round(py) + 'px';
    if (tip) tip.style.display = 'none';
    return;
  }
  if (pointCardEl.style.display !== 'none'){ pointCardEl.style.display = 'none'; _lastDetailKey = null; }
  const mk = markerMap[d.time];
  if (mk && tip){
    if (mk.kind === 'top') tip.textContent = `▼ 顶分型 · 最高 ${fmt(mk.price)}`;
    else if (mk.kind === 'bottom') tip.textContent = `▲ 底分型 · 最低 ${fmt(mk.price)}`;
    else if (mk.kind === '告警') tip.textContent = `⚠ 告警(潜在背驰) · ${fmt(mk.price)}`;
    else if (mk.kind === '背驰买' || mk.kind === '背驰卖') tip.textContent = `⚡ ${mk.kind}(抢先) · ${fmt(mk.price)}`;
    else if (mk.kind.indexOf('回测') === 0){
      tip.textContent = `${mk.kind} · 入场 ${fmt(mk.price)} → 出场 ${fmt(mk.trade.exit)} (${fmtRet(mk.trade.ret)})`;
    }
    else tip.textContent = `${mk.kind} · ${mk.kind.indexOf('买') >= 0 ? '买入价' : '卖出价'} ${fmt(mk.price)}`;
    tip.style.color = mk.color;
    tip.style.display = 'block';
  } else if (tip && tip.style.display !== 'none') tip.style.display = 'none';
}
chart.subscribeCrosshairMove(param => {
  _pendingCross = param;
  if (!_crossRaf) _crossRaf = requestAnimationFrame(_flushCrosshair);
});

// ---- 统计面板 (简化界面移除统计卡片时安全跳过) ----
function computeStats(){
  if (!document.getElementById('statsGrid')) return;
  const m = L().meta;
  const cs = candlesFor('raw');
  const ridx = {}; cs.forEach((c,i) => ridx[c.time] = i);
  const topIdx = L().topMarkers.map(x => ridx[x.time]).filter(i => i != null);
  const botIdx = L().bottomMarkers.map(x => ridx[x.time]).filter(i => i != null);
  const hi = cs.reduce((a,c) => c.high > a.high ? c : a, cs[0]);
  const lo = cs.reduce((a,c) => c.low  < a.low  ? c : a, cs[0]);
  const lastC = cs[cs.length-1];
  const buys = buysFor(activeView, pivotMode);
  const sells = sellsFor(activeView, pivotMode);
  const cnt = (arr, k) => arr.filter(b => b.k.startsWith(k) && !b.k.includes('·段')).length;
  const cntSeg = (arr, k) => arr.filter(b => b.k.startsWith(k) && b.k.includes('·段')).length;
  const nB = buys.length, nS = sells.length;
  // 结构计数随笔口径切换(老笔链为独立推导的对照结构)
  const nStrokes = strokeStd === 'old' ? m.nOldStrokes : m.nStrokes;
  const nSegments = strokeStd === 'old' ? m.nOldSegments : m.nSegments;
  const nPivS = strokeStd === 'old' ? m.nOldPivotsStroke : m.nPivotsStroke;
  const nPivG = strokeStd === 'old' ? m.nOldPivotsSegment : m.nPivotsSegment;
  const rows = [
    ['周期 / 口径', `<strong>${m.interval}</strong> · <strong>${strokeStd === 'old' ? '老笔' : '新笔'}</strong> · <strong>${m.nBars}</strong> 根`],
    ['原始/合并', `<strong>${m.nBars}</strong> / <strong>${m.nMerged}</strong>`],
    ['顶/底分型', `<strong>${m.nTops}</strong> / <strong>${m.nBottoms}</strong>`],
    ['笔 / 线段', `<strong>${nStrokes}</strong> / <strong>${nSegments}</strong>`],
    ['中枢 笔/线段', `<strong>${nPivS}</strong> / <strong>${nPivG}</strong>`],
    ['当前买点', `<strong>${nB}</strong>（笔级: 一${cnt(buys,'一买')}·二${cnt(buys,'二买')}·三${cnt(buys,'三买')} / 线段级: 一${cntSeg(buys,'一买')}·二${cntSeg(buys,'二买')}·三${cntSeg(buys,'三买')}）`],
    ['当前卖点', `<strong>${nS}</strong>（笔级: 一${cnt(sells,'一卖')}·二${cnt(sells,'二卖')}·三${cnt(sells,'三卖')} / 线段级: 一${cntSeg(sells,'一卖')}·二${cntSeg(sells,'二卖')}·三${cntSeg(sells,'三卖')}）`],
    ['区间最高/最低', `${fmt(hi.high)} / ${fmt(lo.low)}`],
    ['最新收盘', `${fmt(lastC.close)} (${fmtTime(lastC.time)})`],
  ];
  if (m.nBeichiAlert != null){
    rows.push(['抢先(告警/买/卖)', `<strong>${m.nBeichiAlert}</strong> / ${m.nBeichiBuy} / ${m.nBeichiSell}`]);
  }
  const edge = strokeStd === 'old' ? (m.edgeOld || m.edge) : m.edge;
  if (edge){
    rows.push(['末端分型', edge.lastFractal || '—']);
    rows.push(['末端在途', edge.pending || '—']);
    const lv = edge.live;
    if (lv){
      rows.push(['抢先实时', `${lv.side}侧[${lv.from}~${lv.to}] 比${lv.ratio} ${lv.note || lv.alert || ''}`]);
    }
  }
  document.getElementById('statsGrid').innerHTML =
    rows.map(r => `<span class="k">${r[0]}</span><span class="v">${r[1]}</span>`).join('');
  document.getElementById('dataNote').textContent = DATA.meta.source
    ? `数据源: ${DATA.meta.source} · ${DATA.meta.multiTF ? '多级别独立计算 + 次级别联动' : '日线单级别'}缠论计算, 导出 ${currentSym === 'BTC' ? 'data-view/data.js' : 'data-view/data_' + currentSym.toLowerCase() + '.js'}`
    : `数据源: BTC_USD_${m.interval.toLowerCase()}.parquet · ${m.nBars} 根 (${m.firstDate} ~ ${m.lastDate}) · chanlun.py 三周期独立计算 + 次级别联动, 导出 data.js`;
  document.getElementById('tradeListMode').textContent =
    `（${pivotMode === 'seg' ? '线段中枢' : '笔中枢'} · ${activeView === 'raw' ? '原始' : '合并'}）`;
}

// ---- 买卖点列表 + 详情 (简化界面移除信号面板时安全跳过) ----
function renderTradeList(){
  const grid = document.getElementById('tradeList');
  if (!grid) return;
  const buys = buysFor(activeView, pivotMode);
  const sells = sellsFor(activeView, pivotMode);
  const fastCnt = layers.fast ? (alertsFor(activeView).length + fastFor(activeView, pivotMode).length) : 0;
  const sigBadge = document.getElementById('sideTabSigBadge');
  if (sigBadge){
    const nSig = buys.length + sells.length + fastCnt;
    sigBadge.textContent = nSig ? String(nSig) : '';
    sigBadge.classList.toggle('on', nSig > 0);
  }
  if (!buys.length && !sells.length && !fastCnt){
    grid.innerHTML = '<div class="note">当前模式/视图下无买卖点。</div>';
    return;
  }
  const groups = { '一买':[], '二买':[], '三买':[], '一卖':[], '二卖':[], '三卖':[], '告警':[], '背驰买':[], '背驰卖':[] };
  buys.forEach(b => (groups[b.k] || []).push(b));
  sells.forEach(s => (groups[s.k] || []).push(s));
  if (layers.fast){
    alertsFor(activeView).forEach(x => groups['告警'].push(x));
    fastFor(activeView, pivotMode).forEach(x => (groups[x.k] || []).push(x));
  }
  let html = '';
  for (const kind of ['一买','二买','三买','一卖','二卖','三卖',
                      ...(layers.fast ? ['告警','背驰买','背驰卖'] : [])]){
    const g = groups[kind];
    if (!g.length) continue;
    html += `<div class="buy-group"><span style="color:${kindColor(kind)}">${kind}</span><span class="buy-count">${g.length}</span></div>`;
    g.forEach(b => {
      html += `<div class="buy-row" data-time="${b.t}" title="点击查看产生说明"><span class="buy-date">${fmtTime(b.t)}</span><span class="buy-price">${fmt(b.p)}</span></div>`;
    });
  }
  grid.innerHTML = html;
}

function showDetail(b){
  const el = document.getElementById('tradeDetail');
  if (!el) return;
  const sub = b.sub && b.sub !== '' ? b.sub : '—';
  const upper = b.upper && b.upper !== '' ? b.upper : '—';
  const ct = b.confirmedT ? fmtTime(b.confirmedT) : '—（在途，待收盘确认）';
  const tier = b.tier ? ` · 背驰${b.tier}` : '';
  const ratio = b.ratio != null ? ` · 运行/参考=${b.ratio}` : '';
  const st = b.state === 'forming' ? '（末端在途）' : '';
  const fastLine = (b.trigger && b.alertT)
    ? `<div class="dsub">⚡ 抢先触发 ${b.trigger} · 告警 ${fmtTime(b.alertT)}${ratio}</div>` : '';
  el.innerHTML =
    `<div class="dk" style="color:${kindColor(b.k)}">${b.k} · ${fmtTime(b.t)} @ ${fmt(b.p)}${st}</div>` +
    (fastLine || `<div class="dsub">⏱ 最早可确认 ${ct}${tier}</div>`) +
    `<div class="dwhy">${b.why}</div>` +
    `<div class="dsub">◆ 次级别确认：${sub}</div>` +
    `<div class="dsub">◇ 上级别语境：${upper}</div>`;
  el.style.display = 'block';
}
document.getElementById('tradeList')?.addEventListener('click', e => {
  const row = e.target.closest('.buy-row');
  if (!row || row.dataset.time == null) return;
  const time = Number(row.dataset.time);
  const i = idxMap[time];
  const all = buysFor(activeView, pivotMode).concat(sellsFor(activeView, pivotMode));
  const p = all.find(x => x.t === time);
  if (p) showDetail(p);
  if (i == null) return;
  const half = Math.max(60, Math.floor((typeof visibleFrameInfo === 'function' ? visibleFrameInfo('raw').len : candlesFor('raw').length) * 0.08));
  if (typeof setVisibleAbsLogicalRange === 'function') setVisibleAbsLogicalRange(Math.max(0, i - half), i + half);
  else chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, i - half), to: i + half });
});

// ---- 回测交易面板 ----
function computeTradeStats(list){
  const n = list.length;
  if (!n) return null;
  const rets = list.map(x => x.ret);
  const wins = rets.filter(r => r > 0), losses = rets.filter(r => r <= 0);
  let eq = 1, peak = 1, mdd = 0;
  for (const r of rets){ eq *= 1 + r / 100; peak = Math.max(peak, eq); mdd = Math.max(mdd, (peak - eq) / peak); }
  const gw = wins.reduce((a,b)=>a+b,0), gl = losses.reduce((a,b)=>a+b,0);
  return {
    n,
    win: 100 * wins.length / n,
    avg: rets.reduce((a,b)=>a+b,0) / n,
    total: (eq - 1) * 100,
    pf: gl !== 0 ? gw / Math.abs(gl) : Infinity,
    mdd: mdd * 100,
    stops: list.filter(x => x.reason === '止损').length,
    hold: list.reduce((a,x)=>a+x.hold_bars,0) / n,
  };
}

function renderTradePanel(){
  const stBox = document.getElementById('tradeStats');
  const listBox = document.getElementById('backtestTradeList');
  if (!stBox || !listBox) return;
  document.getElementById('tradePanelMode').textContent =
    `（${activeTF} · ${tradeMode === 'stroke' ? '笔级' : '线段级'} · ${tradeCfg}${layers.trades ? '' : ' · 图层已关闭'}）`;
  const list = layers.trades ? tradesFor() : [];
  const st = computeTradeStats(list);
  if (!st){
    stBox.innerHTML = '';
    listBox.innerHTML = `<div class="note">${strokeStd === 'old'
      ? '老笔为对照口径，暂无对应回测交易（回测基于新笔信号）。'
      : layers.trades ? '当前组合无交易。' : '「交易」图层未开启，打开后显示回测交易。'}</div>`;
    return;
  }
  const cells = [
    ['笔数', String(st.n)],
    ['胜率', st.win.toFixed(1) + '%'],
    ['均笔', (st.avg >= 0 ? '+' : '') + st.avg.toFixed(2) + '%'],
    ['复利', (st.total >= 0 ? '+' : '') + st.total.toFixed(1) + '%'],
    ['PF', st.pf === Infinity ? '∞' : st.pf.toFixed(2)],
    ['最大回撤', st.mdd.toFixed(1) + '%'],
    ['止损次数', String(st.stops)],
    ['平均持有', st.hold.toFixed(0) + '根'],
  ];
  stBox.innerHTML = cells.map(c => `<div><span class="k">${c[0]}</span><span class="v"><strong>${c[1]}</strong></span></div>`).join('');
  // 按类型分组逐笔列出: 入场时间 | 出场原因 | 收益率
  const groups = { '一买':[], '二买':[], '三买':[] };
  list.forEach((tr,i) => { if (groups[tr.type]) groups[tr.type].push({tr,i}); });
  let html = '';
  for (const kind of ['一买','二买','三买']){
    const g = groups[kind];
    if (!g.length) continue;
    html += `<div class="trade-group"><span style="color:${kindColor(kind)}">${kind}</span><span style="color:var(--muted);font-weight:400">${g.length}</span></div>`;
    for (const {tr,i} of g){
      html += `<div class="trade-row${selectedTrade === tr ? ' sel' : ''}" data-i="${i}" title="点击定位该笔交易">` +
        `<span class="buy-date">${fmtTime(tr.entry_t)}</span>` +
        `<span style="display:flex;gap:8px"><span style="color:var(--muted)">${tr.reason}</span>` +
        `<span class="trade-ret" style="color:${tr.ret > 0 ? 'var(--up)' : 'var(--down)'}">${fmtRet(tr.ret)}</span></span></div>`;
    }
  }
  listBox.innerHTML = html;
}

function showTradeDetail(tr){
  const el = document.getElementById('tradeDetailBox');
  if (!el) return;
  const reasonTxt = tr.reason === '止损' ? '🛑 盘中止损触发'
                  : tr.reason === '期末' ? '⏹ 数据末端强平'
                  : `🏁 ${tr.reason} 确认收盘卖出`;
  el.innerHTML =
    `<div class="dk" style="color:${kindColor(tr.type)}">回测·${tr.type} · ${tr.mode === 'stroke' ? '笔级' : '线段级'} · ${tr.cfg}</div>` +
    `<div>入场 <strong>${fmtTime(tr.entry_t)}</strong> @ <strong>${fmt(tr.entry)}</strong>（买点确认根收盘）</div>` +
    `<div>出场 <strong>${fmtTime(tr.exit_ts)}</strong> @ <strong>${fmt(tr.exit)}</strong> · ${reasonTxt}</div>` +
    `<div>收益 <strong style="color:${tr.ret > 0 ? 'var(--up)' : 'var(--down)'}">${fmtRet(tr.ret)}</strong> · 持有 ${tr.hold_bars} 根K线 · 止损距离 ${tr.stop_dist}%</div>`;
  el.style.display = 'block';
}

// 选中一笔交易: 图表高亮 + 框住入场→出场区间
function selectTrade(tr){
  selectedTrade = tr;
  refreshTrades();
  renderTradePanel();
  const box = document.getElementById('tradeDetailBox');
  if (!tr){ if (box) box.style.display = 'none'; return; }
  showTradeDetail(tr);
  const i1 = locateIdx(tr.entry_t), i2 = locateIdx(tr.exit_ts);
  if (i1 != null){
    const pad = 20;
    const from = Math.max(0, i1 - pad);
    const to = i2 != null && i2 > i1 ? i2 + pad : from + 160;
    if (typeof setVisibleAbsLogicalRange === 'function') setVisibleAbsLogicalRange(from, Math.max(to, from + 60));
    else chart.timeScale().setVisibleLogicalRange({ from, to: Math.max(to, from + 60) });
  }
}

document.getElementById('backtestTradeList')?.addEventListener('click', e => {
  const row = e.target.closest('.trade-row');
  if (!row || row.dataset.i == null) return;
  const tr = tradesFor()[Number(row.dataset.i)];
  if (tr) selectTrade(tr);
});

function setTradeMode(m){
  tradeMode = m;
  document.querySelectorAll('#tradeModeToggle button').forEach(b => b.classList.toggle('active', b.dataset.tmode === m));
  selectTrade(null);
  refreshAll();
}
document.getElementById('tradeModeToggle')?.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (b) setTradeMode(b.dataset.tmode);
});

// ---- 控件 ----
let _mirrorRangeTimer = 0;
function _scheduleMirrorMainRefresh(fromScroll){
  if (!window.MirrorDrawer?.isOpen?.()) return;
  if (_mirrorRangeTimer) clearTimeout(_mirrorRangeTimer);
  _mirrorRangeTimer = setTimeout(() => {
    _mirrorRangeTimer = 0;
    if (!window.MirrorDrawer?.isOpen?.()) return;
    const ctx = window.getVisibleRightBar?.(220);
    if (ctx) window.MirrorDrawer.refresh({ ...ctx, fromScroll: !!fromScroll });
  }, fromScroll ? 180 : 40);
}
if (typeof chart !== 'undefined' && chart?.timeScale?.()?.subscribeVisibleLogicalRangeChange){
  chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
    if (window.MirrorDrawer?.isOpen?.() && !(typeof inReplay === 'function' && inReplay()) && !(typeof TR !== 'undefined' && TR.active)){
      _scheduleMirrorMainRefresh(true);
    }
  });
}
document.getElementById('tfToggle')?.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (b) {
    setTF(b.dataset.tf);
    _scheduleMirrorMainRefresh(false);
  }
});
document.getElementById('viewToggle')?.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (b) setView(b.dataset.view);
});
document.getElementById('pivotToggle')?.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (b) setPivotMode(b.dataset.mode);
});
document.getElementById('stdToggle')?.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (b) setStd(b.dataset.std);
});
document.getElementById('layerToggle')?.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || b.dataset.layer == null) return;
  const key = b.dataset.layer;
  layers[key] = !layers[key];
  b.classList.toggle('active', layers[key]);
  refreshAll();
});
document.getElementById('fitBtn').addEventListener('click', () => {
  if (trLocked()) return;
  if (typeof expandChartWindowFull === 'function' && expandChartWindowFull()) applySeries();
  chart.timeScale().fitContent();
  window.showToast?.('已适应全部 K 线', 'info', 1200);
});
const THEME_KEY = 'chanlun.theme.v1';
const MA_PERIODS_KEY = 'chanlun.ma.periods.v1';
function syncThemeButton(theme){
  const btn = document.getElementById('themeBtn');
  if (!btn) return;
  btn.innerHTML = theme === 'dark'
    ? (window.UI_ICONS?.themeDark || '')
    : (window.UI_ICONS?.themeLight || '');
  btn.title = theme === 'dark' ? '切换浅色主题' : '切换深色主题';
  const tc = document.getElementById('themeColorMeta');
  if (tc) tc.setAttribute('content', theme === 'dark' ? '#090c10' : '#f8fafc');
}
window.syncThemeButton = syncThemeButton;
document.getElementById('themeBtn').addEventListener('click', () => {
  const cur = document.documentElement.dataset.theme;
  const next = cur === 'dark' ? 'light' : 'dark';
  const commit = () => {
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(THEME_KEY, next); } catch {}
    syncThemeButton(next);
    window.uiMotion?.animateIconSwap?.(document.getElementById('themeBtn'));
    applyTheme();
    try { window.dispatchEvent(new CustomEvent('chanlun:theme-changed', { detail: { theme: next } })); } catch {}
  };
  document.body.classList.add('theme-switching');
  commit();
  setTimeout(() => document.body.classList.remove('theme-switching'), 220);
});
window.addEventListener('storage', e => {
  if (e.key !== THEME_KEY || (e.newValue !== 'dark' && e.newValue !== 'light')) return;
  if (document.documentElement.dataset.theme === e.newValue) return;
  document.documentElement.dataset.theme = e.newValue;
  syncThemeButton(e.newValue);
  applyTheme();
  try { window.dispatchEvent(new CustomEvent('chanlun:theme-changed', { detail: { theme: e.newValue } })); } catch {}
});
// 右侧面板 5-Tab 分页(逻辑 / 交易 / 战绩 / 题库 / 结构): 方向性丝滑切换 + 滑动胶囊指示器
const SIDE_TAB_ORDER = ['logic', 'trade', 'practice', 'qbank', 'struct'];
const SIDE_TABS = new Set(SIDE_TAB_ORDER);
let activeSideTab = 'logic';
function setSideTab(tab){
  if (!SIDE_TABS.has(tab)) tab = 'logic';
  if (tab === 'practice') window._ensureTrainerDeferredSetup?.();
  const prevIdx = SIDE_TAB_ORDER.indexOf(activeSideTab);
  const nextIdx = SIDE_TAB_ORDER.indexOf(tab);
  const changed = activeSideTab !== tab;
  activeSideTab = tab;
  document.querySelectorAll('#sideTabs .side-tab').forEach(b => {
    const on = b.dataset.sideTab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  const dirCls = nextIdx >= prevIdx ? 'pane-enter-right' : 'pane-enter-left';
  document.querySelectorAll('.side [data-tab-pane]').forEach(p => {
    const show = p.dataset.tabPane === tab;
    p.classList.toggle('side-pane-hidden', !show);
    p.classList.remove('pane-enter-left', 'pane-enter-right');
    if (show && changed && !window.uiMotion?.prefersReduced?.()) {
      requestAnimationFrame(() => p.classList.add(dirCls));
    }
  });
  const tabsEl = document.getElementById('sideTabs');
  if (tabsEl && window.uiMotion?.syncTabIndicator){
    if (setSideTab._indRaf) cancelAnimationFrame(setSideTab._indRaf);
    const instant = !changed;
    setSideTab._indRaf = requestAnimationFrame(() => {
      setSideTab._indRaf = 0;
      window.uiMotion?.syncTabIndicator?.(tabsEl, '.side-tab.active', instant);
    });
  }
}
document.getElementById('sideTabs')?.addEventListener('click', e => {
  const b = e.target.closest('[data-side-tab]');
  if (b) setSideTab(b.dataset.sideTab);
});

// 侧栏折叠/展开: 收起后只保留主图+副图(量/MACD), 图表占满全宽
const SIDE_KEY = 'chanlun.side.collapsed';
function setSideCollapsed(v, opts = {}) {
  const collapsed = !!v;
  const persist = opts.persist !== false;
  document.body.classList.toggle('side-collapsed', collapsed);
  const tb = document.getElementById('sideToggleBtn');
  if (tb) {
    tb.innerHTML = `${collapsed ? (window.UI_ICONS?.sideClosed || '') : (window.UI_ICONS?.sideOpen || '')}<span class="tb-side-lbl">${collapsed ? '展开' : '侧栏'}</span>`;
    tb.title = collapsed ? '展开右侧面板' : '收起右侧面板';
    tb.classList.toggle('active', !collapsed);
  }
  // alignPanes 会把副图宽度写死成 px; 折叠后先清掉让其回到 100% 弹性, 再重新对齐
  ['volume', 'macd'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.width = '';
  });
  requestAnimationFrame(alignPanes);
  setTimeout(alignPanes, 140);
  if (!collapsed) {
    requestAnimationFrame(() => window.uiMotion?.syncTabIndicator?.(document.getElementById('sideTabs'), '.side-tab.active', true));
  }
  if (persist) {
    window._zenPrevSideOpen = false;
    try { localStorage.setItem(SIDE_KEY, collapsed ? '1' : '0'); } catch (e) { /* 隐私模式 */ }
  }
}
const isSideCollapsed = () => document.body.classList.contains('side-collapsed');
window.setSideCollapsed = setSideCollapsed;
window.isSideCollapsed = isSideCollapsed;
document.getElementById('sideToggleBtn').addEventListener('click', () => setSideCollapsed(!isSideCollapsed()));
document.getElementById('sideHideBtn').addEventListener('click', () => setSideCollapsed(true));
document.getElementById('sideShowBtn').addEventListener('click', () => setSideCollapsed(false));
try { if (localStorage.getItem(SIDE_KEY) === '1') setSideCollapsed(true, { persist: false }); } catch (e) { /* ignore */ }

// ---- 初始化 ----
window.__INIT_OK = false;
try {
setupPaneLayout();
document.title = document.title.replace('BTC/USD', DATA.meta.symbol);
document.getElementById('symbolBadge').textContent = `${DATA.meta.symbol} · ${activeTF}`;
syncTfTabs();
// ?layers=buys,sells,fractals,fast... 深链直达指定结构图层(分享视图/渲染测试用)
if (QP.get('layers')){
  for (const k of QP.get('layers').split(',')) if (k in layers) layers[k] = true;
}
// 图层按钮高亮状态与内部开关对齐(默认全关)
document.querySelectorAll('#layerToggle button').forEach(b => b.classList.toggle('active', !!layers[b.dataset.layer]));
{
  const ls = document.querySelector('.legend-symbol');
  if (ls) ls.textContent = DATA.meta.symbol;
}
setupReplay();
setupTrainer();
setupSnapshot();
setupJournal();
if (typeof setupQuickOrder === 'function') setupQuickOrder();
setupMeasure();
setupFullscreen();
// 恢复用户记忆的主题与均线周期（未保存时默认暗色，保持测试基线一致）
try {
  const savedTheme = localStorage.getItem(THEME_KEY);
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.dataset.theme = savedTheme;
    syncThemeButton(savedTheme);
    if (savedTheme !== 'dark') applyTheme();
  }
  const savedMa = localStorage.getItem(MA_PERIODS_KEY);
  if (savedMa != null && savedMa.trim()) {
    const maInp = document.getElementById('maPeriods');
    if (maInp) maInp.value = savedMa;
  }
} catch {}
// MA 周期输入: 回车/失焦时重建并记忆
document.getElementById('maPeriods').addEventListener('change', () => {
  const val = document.getElementById('maPeriods').value.trim();
  try { localStorage.setItem(MA_PERIODS_KEY, val); } catch {}
  rebuildMA();
  if (typeof window.ReplayHud?.render === 'function') window.ReplayHud.render();
  flashBtn('snapshotBtn', '✓ 均线周期已更新');
});
// MA 关闭/恢复: 隐藏时记住周期, 再点一键恢复
let _maSaved = document.getElementById('maPeriods').value.trim();
// ---- 视角开关: 缠论 / MA / MACD / 量 —— 平级的观察视角 ----
let chanMaster = true, savedLayers = null;
document.getElementById('overlayToggle').addEventListener('click', e => {
  const b = e.target.closest('button[data-ov]'); if (!b) return;
  const ov = b.dataset.ov;
  b.classList.toggle('active');
  const on = b.classList.contains('active');
  b.setAttribute('aria-pressed', String(on));
  if (ov === 'earn'){
    if (typeof window.MarketContext?.setEarnOverlay === 'function') window.MarketContext.setEarnOverlay(on);
    return;
  }
  if (ov === 'shelf'){
    if (typeof window.ShelfDetector?.setOn === 'function') window.ShelfDetector.setOn(on, on);
    return;
  }
  if (ov === 'chan'){
    // 缠论总开关: 关=全部结构图层隐藏(记住子开关), 开=恢复; ⚙ 入口随动
    chanMaster = on;
    if (!on){ savedLayers = {...layers}; Object.keys(layers).forEach(k => layers[k] = false); }
    else if (savedLayers) Object.assign(layers, savedLayers);
    document.querySelectorAll('#layerToggle button').forEach(x =>
      x.classList.toggle('active', !!layers[x.dataset.layer]));
    const cdBtn = document.getElementById('chanDetailsBtn');
    if (cdBtn) cdBtn.style.display = on ? '' : 'none';
    refreshAll();
  } else if (ov === 'ma'){
    maSeries.forEach(it => it.series.applyOptions({ visible: on }));
    const maInp = document.getElementById('maPeriods');
    if (maInp) {
      maInp.disabled = !on;
      if (!maInp.closest('#popMaRow')) maInp.style.display = on ? '' : 'none';
    }
    document.getElementById('popMaRow')?.classList.toggle('is-off', !on);
    renderMaLegend();
  } else {
    setSubPaneVisible(ov === 'macd' ? 'macd' : 'volume', on);
  }
});
document.getElementById('chanDetailsBtn')?.addEventListener('click', () => {
  const d = document.getElementById('chanDetails');
  if (d) d.style.display = d.style.display === 'none' ? 'flex' : 'none';
});
document.getElementById('splitToggleBtn')?.addEventListener('click', () => {
  if (typeof window.toggleWeeklySplit === 'function') window.toggleWeeklySplit();
});
const __initSym = QP.get('sym') || QP.get('symbol');
const __targetSym = __initSym
  ? (typeof normalizeSymKey === 'function' ? normalizeSymKey(__initSym) : __initSym.toUpperCase())
  : 'BTC';
const __shouldStartHome = !(__initSym || QP.get('detail') || QP.get('t') || QP.get('mode') === 'chart');
if (__shouldStartHome && typeof document !== 'undefined' && document.body) {
  document.body.classList.add('is-home');
}
if (typeof document !== 'undefined' && document.documentElement) {
  document.documentElement.dataset.bootDone = '1';
}

let __defaultChartLoadPromise = null;
window._ensureDefaultChartLoaded = function ensureDefaultChartLoaded(){
  if (__defaultChartLoadPromise) return __defaultChartLoadPromise;
  __defaultChartLoadPromise = (async () => {
    if (typeof _hasInitialData !== 'undefined' && _hasInitialData){
      setView(QP.get('view') === 'merged' ? 'merged' : 'raw');
      if (QP.get('pivot') === 'stroke') setPivotMode('stroke');
      if (QP.get('std') === 'old') setStd('old');
      if (QP.get('tf') && SYSTEM_TFS.includes(QP.get('tf')) && DATA.meta.timeframes.includes(QP.get('tf'))) setTF(QP.get('tf'));
      if (__initSym) await switchSymbol(__targetSym, true);
      return;
    }
    // 零阻塞首屏启动: 异步拉取 KBIN 出图, 宏观/FGI 后台并行加载不阻塞首帧
    if (QP.get('pivot') === 'stroke') pivotMode = 'stroke';
    if (QP.get('std') === 'old') strokeStd = 'old';
    if (QP.get('view') === 'merged') activeView = 'merged';
    const __wantTf = QP.get('tf');
    await switchSymbol(__targetSym, true);
    if (__wantTf && SYSTEM_TFS.includes(__wantTf) && DATA?.meta?.timeframes?.includes(__wantTf) && __wantTf !== activeTF){
      setTF(__wantTf);
    }
    if (QP.get('detail')){
      const all = buysFor(activeView, pivotMode).concat(sellsFor(activeView, pivotMode));
      let target = QP.get('t') ? all.find(x => String(x.t) === QP.get('t')) : null;
      if (!target) target = all.find(x => x.k === '一买') || all[0];
      if (target){
        showDetail(target);
        const i = idxMap[target.t];
        if (i != null){
          const half = Math.max(60, Math.floor((typeof visibleFrameInfo === 'function' ? visibleFrameInfo('raw').len : candlesFor('raw').length) * 0.08));
          if (typeof setVisibleAbsLogicalRange === 'function') setVisibleAbsLogicalRange(Math.max(0, i - half), i + half);
          else chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, i - half), to: i + half });
        }
      }
    }
    // 出图完成后再异步加载宏观/FGI，避免 459KB context.cbin 与首帧抢占主线程和带宽
    if (typeof KbinStore !== 'undefined'){
      setTimeout(() => {
        KbinStore.loadContext().then(() => {
          if (typeof window.MarketContext?.syncEarnButton === 'function') window.MarketContext.syncEarnButton();
          if (typeof window.MarketContext?.render === 'function') window.MarketContext.render(null);
          if (typeof buildMarkers === 'function' && typeof candleSeries !== 'undefined' && _hasInitialData){
            const mk = buildMarkers(activeView);
            if (typeof window._setMarkersMemo === 'function') window._setMarkersMemo(mk);
            else candleSeries.setMarkers(mk);
          }
        }).catch(() => {});
        KbinStore.loadFng().then(() => {
          if (typeof window.renderLegendBar === 'function' && _hasInitialData) window.renderLegendBar(null);
          if (typeof window.ReplayHud?.render === 'function' && _hasInitialData) window.ReplayHud.render();
        }).catch(() => {});
      }, 120);
    }
  })().catch(err => {
    __defaultChartLoadPromise = null;
    throw err;
  });
  return __defaultChartLoadPromise;
};

if (__shouldStartHome) {
  // 主页态下延后 450ms 空闲静默预热默认 BTC KBIN，不阻塞主页 <50ms 首帧渲染
  setTimeout(() => { window._ensureDefaultChartLoaded().catch(() => {}); }, 450);
} else {
  window._ensureDefaultChartLoaded().catch(() => {});
}
// 全局错误捕获: 保留最近 5 条完整堆栈, 点快照按钮可查看(避免静默失败且信息丢失)
globalThis.__ERRS = [];
const __isBenignErr = (msg, errObj) => {
  const s = String(msg || '').trim();
  const name = String(errObj?.name || '');
  if (name === 'AbortError') return true;
  if (/^ResizeObserver loop/i.test(s)) return true;
  if (/^Script error\.?$/i.test(s)) return true;
  if (/AbortError|The user aborted a request|signal is aborted/i.test(s)) return true;
  return false;
};
const __pushErr = msg => {
  __ERRS.unshift(String(msg).slice(0, 600));
  if (__ERRS.length > 5) __ERRS.pop();
  flashBtn('snapshotBtn', `⚠ 错误×${__ERRS.length} 点此查看`);
};
window.addEventListener('error', e => {
  if (__isBenignErr(e.message, e.error)) return;
  __pushErr((e.message || '脚本错误') + '\n' + ((e.error && e.error.stack) || '').split('\n').slice(1, 4).join('\n'));
});
window.addEventListener('unhandledrejection', e => {
  const msg = (e.reason && e.reason.message) || (typeof e.reason === 'string' ? e.reason : '');
  if (__isBenignErr(msg, e.reason)) return;
  __pushErr((msg || '异步错误') + '\n' + ((e.reason && e.reason.stack) || '').split('\n').slice(0, 3).join('\n'));
});
if (QP.get('fast') === '1'){
  layers.fast = true;
  document.querySelectorAll('#layerToggle button').forEach(b => {
    if (b.dataset.layer === 'fast') b.classList.add('active');
  });
}
setSideTab('logic');
if (typeof window.setupUiPolish === 'function') window.setupUiPolish();
if (typeof window.setupLogicStudio === 'function') window.setupLogicStudio();
if (typeof window.ShelfDetector?.setup === 'function') window.ShelfDetector.setup();
if (typeof window.StructureAnnotator?.setup === 'function') window.StructureAnnotator.setup();
if (typeof window.HomeHub?.setup === 'function') window.HomeHub.setup({ startInHome: __shouldStartHome });
  window.__INIT_OK = true;
} catch (e){
  globalThis.__ERRS = globalThis.__ERRS || [];
  __ERRS.unshift('init: ' + e.message + '\n' + String(e.stack || '').split('\n').slice(1, 5).join('\n'));
  flashBtn('snapshotBtn', '⚠ init 异常 点此查看');
  try { applySeries(); alignPanes(); } catch {}
}

let __chartHealthChecked = false;
window._runChartHealthCheck = function runChartHealthCheck(){
  if (document.body.classList.contains('is-home')) return true;
  if (typeof IS_LWC_V5 !== 'undefined' && IS_LWC_V5){
    const ch = document.getElementById('chart');
    const ok = !!(ch && ch.querySelector('canvas')) && ch.clientHeight > 60;
    if (!window.__INIT_OK || !ok){
      console.warn('[页面自检异常 v5]', { initOk: window.__INIT_OK, ok, errs: globalThis.__ERRS });
      window.showToast?.('⚠ 图表渲染异常，请尝试刷新页面或点击右上角查看错误', 'warn', 5000);
      return false;
    }
    __chartHealthChecked = true;
    return true;
  }
  const v = document.getElementById('volume'), m = document.getElementById('macd');
  const volOff = !!v?.classList.contains('pane-off');
  const macdOff = !!m?.classList.contains('pane-off');
  const volOk = volOff || (!!(v && v.querySelector('canvas')) && v.clientHeight > 20);
  const macdOk = macdOff || (!!(m && m.querySelector('canvas')) && m.clientHeight > 20);
  if (!window.__INIT_OK || !volOk || !macdOk){
    console.warn('[页面自检异常]', { initOk: window.__INIT_OK, volOk, macdOk, errs: globalThis.__ERRS });
    window.showToast?.('⚠ 图表渲染异常，请尝试刷新页面或点击右上角查看错误', 'warn', 5000);
    return false;
  }
  __chartHealthChecked = true;
  return true;
};

window.addEventListener('load', () => setTimeout(() => {
  if (document.body.classList.contains('is-home') || __chartHealthChecked) return;
  window._runChartHealthCheck();
}, 1500));
