// js/00-app-core.js — 全局数据句柄 / 周期标签 / 品种切换
"use strict";
const SYSTEM_TFS = ['1D', '1W'];
const RETIRED_TFS = new Set(['4H', '1H', '15F', '15M']);
const DATA_FILE_V = '20261127w3';

function sanitizeMarketData(raw){
  if (!raw || typeof raw !== 'object' || !raw.levels) return raw;
  const levels = {};
  const tfs = [];
  for (const tf of SYSTEM_TFS){
    if (raw.levels[tf]){ levels[tf] = raw.levels[tf]; tfs.push(tf); }
  }
  if (!tfs.length) return raw;
  const meta = { ...(raw.meta || {}), timeframes: tfs, multiTF: tfs.length > 1 };
  if (meta.subRelation && typeof meta.subRelation === 'object'){
    const sub = {};
    for (const [a, b] of Object.entries(meta.subRelation)){
      if (tfs.includes(a) && tfs.includes(b)) sub[a] = b;
    }
    meta.subRelation = sub;
  }
  return { ...raw, meta, levels };
}

let DATA = sanitizeMarketData(window.MARKET_DATA) || window.MARKET_DATA || {
  meta: { symbol: 'BTC/USD', timeframes: ['1D', '1W'], subRelation: { '1W': '1D' }, multiTF: true, source: 'loading' },
  levels: {
    '1D': {
      meta: { interval: '1D', firstDate: '', lastDate: '', nBars: 0 },
      candles: [], volume: [], mergedCandles: [], mergedVolume: [],
      topMarkers: [], bottomMarkers: [], topMergedMarkers: [], bottomMergedMarkers: [],
      macdDiff: [], macdDea: [], macdHist: [], macdMergedDiff: [], macdMergedDea: [], macdMergedHist: [],
    },
  },
};
const QP = new URLSearchParams(location.search);
// 回测交易层仅 BTC 生成(trades_data.js), 其余品种切换时清空避免残留
window._BTC_TRADES = window.TRADES_DATA || null;
let currentSym = 'BTC';
let _hasInitialData = !!(window.MARKET_DATA && window.MARKET_DATA.levels);

function _needsChanlunOverlay(){
  return !!(
    (typeof activeView !== 'undefined' && activeView === 'merged') ||
    (typeof layers !== 'undefined' && Object.values(layers).some(Boolean)) ||
    QP.get('layers') || QP.get('view') === 'merged' || QP.get('fast') === '1' || QP.get('detail')
  );
}

async function ensureChanlunOverlayLoaded(sym = currentSym, tf = (typeof activeTF !== 'undefined' ? activeTF : '1D')){
  const lv = DATA?.levels?.[tf];
  if (!lv || !DATA?._isKbin || lv._chanLoaded) return false;
  if (typeof KbinStore === 'undefined') return false;
  const includeOld = typeof strokeStd !== 'undefined' && strokeStd === 'old';
  const overlay = await KbinStore.loadChanlunOverlay(sym, tf, includeOld);
  if (overlay){
    Object.assign(lv, overlay);
    lv._chanLoaded = true;
    return true;
  }
  return false;
}

async function _loadLegacySymbolScript(sym){
  const src = (sym === 'BTC' ? 'data-view/data.js' : 'data-view/data_' + sym.toLowerCase() + '.js') + '?v=' + DATA_FILE_V;
  await new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => { s.remove(); res(); };
    s.onerror = () => { s.remove(); rej(new Error('加载品种数据失败 (' + src + ')')); };
    document.head.appendChild(s);
  });
  if (!window['MARKET_DATA'] || !window['MARKET_DATA'].levels){
    throw new Error('品种数据格式异常 (' + src + ')');
  }
  return sanitizeMarketData(window['MARKET_DATA']) || window['MARKET_DATA'];
}

// 周期标签页按品种实际数据动态生成：系统周期为 1D / 1W（真题模式按该题实际周期展示如 15m / 1h / 1m）
function availableTfsForCurrent() {
  if (DATA?._isCaseDataset && Array.isArray(DATA.meta?.timeframes) && DATA.meta.timeframes.length) {
    return [...DATA.meta.timeframes];
  }
  const raw = (DATA?.meta?.timeframes && DATA.meta.timeframes.length) ? DATA.meta.timeframes : ['1D'];
  const base = raw.filter(tf => SYSTEM_TFS.includes(tf));
  const tfs = base.length ? [...base] : ['1D'];
  const isChunk = typeof CHUNK_TFS !== 'undefined' && CHUNK_TFS.includes(activeTF);
  if (isChunk && !tfs.includes(activeTF)) tfs.push(activeTF);
  return tfs;
}
function syncTfTabs(){
  const tfs = availableTfsForCurrent();
  const isChunk = typeof CHUNK_TFS !== 'undefined' && CHUNK_TFS.includes(activeTF);
  if (!isChunk && !tfs.includes(activeTF)) activeTF = tfs[0];
  renderTfTabs(tfs);
}
function renderTfTabs(tfs){
  const box = document.getElementById('tfToggle');
  if (!box) return;
  const list = Array.isArray(tfs) && tfs.length ? tfs : availableTfsForCurrent();
  box.classList.toggle('tf-single', list.length <= 1);
  box.innerHTML =
    list.map(tf => `<button data-tf="${tf}"${tf === activeTF ? ' class="active"' : ''}${list.length <= 1 ? ' tabindex="-1" aria-label="当前周期 ' + tf + '"' : ''}>${tf}</button>`).join('');
}
async function refreshChunkTabs(){
  if (typeof CHUNK_SYMBOLS === 'undefined' || !CHUNK_SYMBOLS.includes(currentSym)) return;
  const sym0 = currentSym;
  const base = (DATA?.meta?.timeframes && DATA.meta.timeframes.length) ? [...DATA.meta.timeframes] : ['1D'];
  const extra = [];
  for (const tf of (typeof CHUNK_TFS !== 'undefined' ? CHUNK_TFS : [])) {
    if (base.includes(tf)) continue;
    try {
      const m = await ChunkStore.manifest(sym0, tf);
      if (m && m.total) extra.push(tf);
    } catch {}
  }
  if (currentSym !== sym0) return;
  renderTfTabs([...base, ...extra]);
}

// 品种代码别名归一化(兼容 URL 参数/外部链接/指数符号 ^NDX、纳指、399006.SZ 等)
const SYM_ALIASES = {
  '^NDX': 'NDX', 'NDX': 'NDX', '^IXIC': 'NDX', 'IXIC': 'NDX',
  'NAS100': 'NDX', 'NASDAQ': 'NDX', 'NASDAQ100': 'NDX',
  '纳指': 'NDX', '纳指100': 'NDX', '纳斯达克': 'NDX', '纳斯达克100': 'NDX',
  '^GSPC': 'SPX', 'SPX': 'SPX', 'SP500': 'SPX', 'S&P500': 'SPX',
  '标普': 'SPX', '标普500': 'SPX',
  '^N225': 'N225', 'N225': 'N225', 'NIKKEI': 'N225', '日经': 'N225', '日经225': 'N225',
  '^HSI': 'HSI', 'HSI': 'HSI', '恒指': 'HSI', '恒生': 'HSI', '恒生指数': 'HSI',
  'JPY=X': 'USDJPY', 'USD/JPY': 'USDJPY', 'USD-JPY': 'USDJPY', 'USDJPY': 'USDJPY', '日元': 'USDJPY', '美元日元': 'USDJPY',
  '美债': 'TLT', '20年美债': 'TLT', '长债': 'TLT',
  '台积电': 'TSM', '礼来': 'LLY', '埃克森美孚': 'XOM', '自由港': 'FCX', '铜矿': 'FCX',
  '罗素': 'IWM', '罗素2000': 'IWM', '小盘股': 'IWM', '生物科技': 'XBI', '生科': 'XBI',
  '微策略': 'MSTR', 'STRATEGY': 'MSTR', '卡特彼勒': 'CAT', '卡特': 'CAT',
  'ARISTA': 'ANET', 'CROWDSTRIKE': 'CRWD', '网安': 'CRWD', 'SHOPIFY': 'SHOP',
  '好市多': 'COST', 'COSTCO': 'COST', '联合健康': 'UNH', '阿斯麦': 'ASML',
  '高盛': 'GS', '甲骨文': 'ORCL',
  'GC=F': 'XAUUSD', 'XAU/USD': 'XAUUSD', 'XAU-USD': 'XAUUSD', 'GOLD': 'XAUUSD', '黄金': 'XAUUSD', '现货黄金': 'XAUUSD',
  'SI=F': 'XAGUSD', 'XAG/USD': 'XAGUSD', 'XAG-USD': 'XAGUSD', 'SILVER': 'XAGUSD', '白银': 'XAGUSD', '现货白银': 'XAGUSD',
  'BRK-B': 'BRK_B', 'BRK.B': 'BRK_B',
  '0700.HK': '0700_HK', '9988.HK': '9988_HK',
  '000688.SS': '000688_SS', '399006.SZ': '399006_SZ',
  'BTC-USD': 'BTC', 'BTC/USD': 'BTC', 'BTCUSDT': 'BTC', 'BTC/USDT': 'BTC',
  'ETH-USD': 'ETH', 'ETH/USD': 'ETH', 'ETHUSDT': 'ETH', 'ETH/USDT': 'ETH',
  'SOL-USD': 'SOL', 'SOL/USD': 'SOL', 'SOLUSDT': 'SOL', 'SOL/USDT': 'SOL',
};
function normalizeSymKey(raw){
  if (!raw) return 'BTC';
  let s = String(raw).trim().toUpperCase();
  if (SYM_ALIASES[s]) return SYM_ALIASES[s];
  if (SYM_ALIASES[String(raw).trim()]) return SYM_ALIASES[String(raw).trim()];
  if (s.startsWith('^')) s = s.slice(1);
  s = s.replace(/_(1D|1W|4H|1H|15F|15M)$/i, '');
  if (SYM_ALIASES[s]) return SYM_ALIASES[s];
  s = s.replace(/[.\-]/g, '_');
  return SYM_ALIASES[s] || s;
}

// 品种切换: 优先零拷贝 KBIN 二进制 (40~180KB br, ~2ms 解码), 失败时优雅回退旧 data_<sym>.js
let _switchSymSeq = 0;
async function switchSymbol(sym, force, opts = {}){
  sym = normalizeSymKey(sym);
  if (!force && _hasInitialData && currentSym === sym && !DATA?._isCaseDataset){
    const sel0 = document.getElementById('symSelect');
    if (sel0 && sel0.value !== currentSym) sel0.value = currentSym;
    window.updateReplayResumeUI?.();
    return;
  }
  const prevManualReplay = typeof window.isManualReplayActive === 'function' && window.isManualReplayActive();
  if (prevManualReplay) window.ReplayProgress?.saveCurrentNow?.();
  if (typeof window.clearMainChartCaseOverlay === 'function') window.clearMainChartCaseOverlay();
  const reqId = ++_switchSymSeq;
  stopPlay();
  document.body.classList.add('sym-loading');
  const reloadData = !!(opts && opts.reloadData);
  const deferRender = !!(opts && opts.deferRender);
  try {
    let loadedData = null;
    if (typeof KbinStore !== 'undefined' && !_needsChanlunOverlay()){
      try {
        loadedData = await KbinStore.loadSymbol(sym, reloadData);
      } catch (kbinErr) {
        console.warn('[KBIN] 切换回退旧格式:', sym, kbinErr?.message || kbinErr);
      }
    }
    if (!loadedData){
      // 若需要缠论图层且 KBIN 可用, 先加载 KBIN 再按需叠加 /api/chanlun; 仅当离线或静态旧页才回退 .js
      if (typeof KbinStore !== 'undefined'){
        try {
          loadedData = await KbinStore.loadSymbol(sym, reloadData);
          const ov = await KbinStore.loadChanlunOverlay(sym, typeof activeTF !== 'undefined' ? activeTF : '1D', typeof strokeStd !== 'undefined' && strokeStd === 'old');
          if (ov && loadedData.levels?.[activeTF || '1D']){
            Object.assign(loadedData.levels[activeTF || '1D'], ov);
            loadedData.levels[activeTF || '1D']._chanLoaded = true;
          } else {
            loadedData = null; // 本地无 serve.py API 且页面明确要求缠论图层 → 回退 legacy .js
          }
        } catch {
          loadedData = null;
        }
      }
      if (!loadedData) loadedData = await _loadLegacySymbolScript(sym);
    }
    if (reqId !== _switchSymSeq) return;
    const prevSym = currentSym;
    DATA = loadedData;
    window.MARKET_DATA = loadedData;
    _hasInitialData = true;
    currentSym = sym;
    if (opts && opts.replayTf && loadedData.levels?.[opts.replayTf] && typeof activeTF !== 'undefined'){
      activeTF = opts.replayTf;
    }
    if (typeof resetChartWindow === 'function') resetChartWindow();
    ChunkStore.win = null;                          // 切品种释放分钟级窗口
    document.body.classList.remove('tf-chunked');
    document.getElementById('replayDate').type = 'date';
    window.TRADES_DATA = sym === 'BTC' ? window._BTC_TRADES : null;
    const sel = document.getElementById('symSelect');
    if (sel && sel.value !== sym) sel.value = sym;
    const explicitReplayTs = (opts && Number.isFinite(opts.replayTs)) ? opts.replayTs : null;
    const canResume = !deferRender && !(typeof TR !== 'undefined' && TR.active) && !(opts && opts.exitReplay);
    const savedCur = (canResume && explicitReplayTs == null && prevManualReplay)
      ? window.ReplayProgress?.getCursor?.(sym, typeof activeTF !== 'undefined' ? activeTF : '1D') : null;
    const targetTimes = (canResume && typeof allTimes === 'function') ? allTimes() : [];
    let resumeTs = null;
    if (canResume && targetTimes.length){
      const cand = explicitReplayTs != null ? explicitReplayTs : savedCur?.ts;
      if (Number.isFinite(cand) && cand >= targetTimes[0] && cand <= targetTimes[targetTimes.length - 1]){
        resumeTs = cand;
      }
    }
    if (resumeTs != null && typeof resolveBarTime === 'function' && typeof barAvailTs === 'function'){
      // 在 refreshAll 渲染前先截断 replayT，切换品种续刷时零未来剧透
      replayT = resolveBarTime(barAvailTs(resumeTs));
      window.applyReplayChrome?.(replayT);
    } else {
      replayT = null;
      document.getElementById('replayCtl').style.display = 'none';
      const rInfo = document.getElementById('replayInfo');
      if (rInfo) rInfo.textContent = '';
      document.getElementById('replayBtn').classList.remove('active');
    }
    if (typeof QO !== 'undefined' && QO.open && typeof qoClose === 'function') qoClose();
    if (typeof updateModeBadge === 'function') updateModeBadge();
    if (typeof selectTrade === 'function') selectTrade(null);
    const td = document.getElementById('tradeDetail');
    if (td) td.style.display = 'none';
    window._measure = null;
    if (typeof syncT !== 'undefined') syncT = null;
    if (typeof pointCardEl !== 'undefined' && pointCardEl) pointCardEl.style.display = 'none';
    if (typeof aiMa20HideHoverCard === 'function') aiMa20HideHoverCard(true);
    for (const id of ['markerTip', 'distTag']){
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    }
    if (typeof window.syncSymTrigger === 'function') window.syncSymTrigger();
    syncTfTabs();
    chart.applyOptions(chartOptions());
    if (typeof volumeChart !== 'undefined' && volumeChart !== chart && !volumeChart._isFacade){
      volumeChart.applyOptions({ ...chartOptions(), autoSize: false, grid: { vertLines: { visible: false }, horzLines: { color: t().grid } }, timeScale: { ...chartOptions().timeScale, visible: false } });
    }
    if (typeof macdChart !== 'undefined' && macdChart !== chart && !macdChart._isFacade){
      macdChart.applyOptions({ ...chartOptions(), autoSize: false, grid: { vertLines: { visible: false }, horzLines: { color: t().grid } }, timeScale: { ...chartOptions().timeScale, visible: false } });
    }
    document.title = DATA.meta.symbol + ' · 行情复盘与逻辑工坊';
    document.getElementById('symbolBadge').textContent = `${DATA.meta.symbol} · ${activeTF}`;
    const ls = document.querySelector('.legend-symbol');
    if (ls) ls.textContent = DATA.meta.symbol;
    if (typeof window.MarketContext?.syncEarnButton === 'function') window.MarketContext.syncEarnButton();
    if (typeof window.onDrawSymbolChange === 'function') window.onDrawSymbolChange(prevSym, sym);
    window.closeDrillEntry?.({ force: true });
    window.updateReplayDrillUI?.();
    window.ReplayCoverage?.newPass?.();
    if (deferRender) return;
    refreshAll();
    if (typeof window.renderLegendBar === 'function') window.renderLegendBar(null);
    // 默认展示最近约 180 根高清晰视角（或短历史全量），比把 64 年压成 1px 竖线清晰 100 倍
    if (typeof setDefaultReadableRange === 'function') setDefaultReadableRange();
    else chart.timeScale().fitContent();
    if (typeof alignPanes === 'function') alignPanes();
    if (typeof window.syncWeeklySplitChart === 'function') window.syncWeeklySplitChart();
    renderJournal();   // 切品种重建持仓卡与图表侧持仓线
    if (resumeTs != null){
      window.ReplayProgress?.saveCurrentNow?.();
      if (!(opts && opts.silent)){
        const dStr = new Date(resumeTs * 1000).toISOString().slice(0, 10);
        window.showToast?.(`↩ 已接续 ${sym} 复盘断点：${dStr}`, 'info', 2200);
      }
    }
    window.updateReplayResumeUI?.();
    window.CoverageUI?.refresh?.();
    if (typeof window.syncSBgHud === 'function') window.syncSBgHud();
    if (typeof window.renderLogicSidebar === 'function') window.renderLogicSidebar();
    const chartBox = document.querySelector('.chart-box');
    if (chartBox && !window.uiMotion?.prefersReduced?.()) {
      chartBox.classList.remove('sym-swap-in');
      void chartBox.offsetWidth;
      chartBox.classList.add('sym-swap-in');
    }
    if (positions.length) flashBtn('snapshotBtn', '⚠ 有持仓，结算需切回原品种/周期');
  } catch (e) {
    const sel = document.getElementById('symSelect');
    if (sel && sel.value !== currentSym) sel.value = currentSym;
    if (typeof window.showToast === 'function') window.showToast('✗ ' + e.message, 'err', 3600);
    else alert(e.message);
  } finally {
    if (reqId === _switchSymSeq) document.body.classList.remove('sym-loading');
  }
}

// ==================== 题库真题直接载入主图（复盘与盲测共用同一张主图） ====================
let _qbankCasePriceLines = [];
window._qbankCaseOverlay = null;
window._qbankPrevSym = null;

function _buildCaseLevel(bars){
  const clean = (bars || []).map(b => [b[0], b[1], Math.max(b[1], b[2], b[3], b[4]), Math.min(b[1], b[2], b[3], b[4]), b[4]]);
  const closes = clean.map(b => b[4]);
  const vols = (bars || []).map(b => Number.isFinite(b[5]) ? b[5] : 0);
  const m = typeof macdLocal === 'function' ? macdLocal(closes) : { diff: closes.map(() => 0), dea: closes.map(() => 0), hist: closes.map(() => 0) };
  return {
    candles: clean, volume: vols, mergedCandles: [], mergedVolume: [],
    macdDiff: m.diff, macdDea: m.dea, macdHist: m.hist,
    macdMergedDiff: [], macdMergedDea: [], macdMergedHist: [],
    topMarkers: [], bottomMarkers: [], topMergedMarkers: [], bottomMergedMarkers: [],
    strokesRaw: [], strokesMerged: [], oldStrokesRaw: [], oldStrokesMerged: [],
    segmentsRaw: [], segmentsMerged: [], oldSegmentsRaw: [], oldSegmentsMerged: [],
    pivotsStrokeRaw: [], pivotsStrokeMerged: [], oldPivotsStrokeRaw: [], oldPivotsStrokeMerged: [],
    pivotsSegmentRaw: [], pivotsSegmentMerged: [], oldPivotsSegmentRaw: [], oldPivotsSegmentMerged: [],
    buyPointsStrokeRaw: [], buyPointsStrokeMerged: [], oldBuyPointsStrokeRaw: [], oldBuyPointsStrokeMerged: [],
    buyPointsSegmentRaw: [], buyPointsSegmentMerged: [], oldBuyPointsSegmentRaw: [], oldBuyPointsSegmentMerged: [],
    sellPointsStrokeRaw: [], sellPointsStrokeMerged: [], oldSellPointsStrokeRaw: [], oldSellPointsStrokeMerged: [],
    sellPointsSegmentRaw: [], sellPointsSegmentMerged: [], oldSellPointsSegmentRaw: [], oldSellPointsSegmentMerged: [],
    beichiAlertsRaw: [], beichiAlertsMerged: [], oldBeichiAlertsRaw: [], oldBeichiAlertsMerged: [],
    beichiPointsRaw: [], beichiPointsMerged: [], oldBeichiPointsRaw: [], oldBeichiPointsMerged: [],
    beichiPointsSegmentRaw: [], beichiPointsSegmentMerged: [], oldBeichiPointsSegmentRaw: [], oldBeichiPointsSegmentMerged: [],
    panbeiPointsRaw: [], panbeiPointsMerged: [], oldPanbeiPointsRaw: [], oldPanbeiPointsMerged: [],
    panbeiPointsSegmentRaw: [], panbeiPointsSegmentMerged: [], oldPanbeiPointsSegmentRaw: [], oldPanbeiPointsSegmentMerged: [],
    stats: { nRaw: clean.length, nMerged: 0, nStrokes: 0, nSegments: 0, nPivotsStroke: 0, nPivotsSegment: 0 },
  };
}

function clearCasePriceLines(){
  if (typeof candleSeries === 'undefined' || !candleSeries) { _qbankCasePriceLines = []; return; }
  for (const pl of _qbankCasePriceLines){
    try { candleSeries.removePriceLine(pl); } catch {}
  }
  _qbankCasePriceLines = [];
}

function syncCasePriceLines(){
  clearCasePriceLines();
  const c = window._qbankCaseOverlay;
  if (!c || (typeof trLocked === 'function' && trLocked()) || typeof candleSeries === 'undefined' || !candleSeries) return;
  const defs = c.replaySpot
    ? [[c.avg, '参考点', '#eab308']]
    : [
        [c.avg, c.source === 'live' ? '实盘开均' : '原首开', '#88bbff'],
        [c.exit, c.source === 'live' ? '实盘平' : '原退出', '#efbb6b'],
      ];
  if (c.stop > 0) defs.push([c.stop, '原止损', '#ff8794']);
  for (const [price, title, color] of defs){
    if (!(price > 0)) continue;
    try {
      _qbankCasePriceLines.push(candleSeries.createPriceLine({ price, title, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true }));
    } catch {}
  }
}

function renderCaseBanner(c){
  const el = document.getElementById('qbankCaseBanner');
  if (!el) return;
  if (!c || (typeof TR !== 'undefined' && TR.active)){
    el.hidden = true; el.innerHTML = ''; return;
  }
  const side = c.dir === 1 ? '多' : '空';
  const pnl = Number.isFinite(c.pnl) ? (c.pnl >= 0 ? '+' : '') + c.pnl.toFixed(2) + 'U' : '未知';
  const dStr = new Date((c.opened + 8 * 3600) * 1000).toISOString().slice(0, c.tf === '1D' ? 10 : 16).replace('T', ' ');
  const escH = s => String(s ?? '').replace(/[&<>"']/g, x => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[x]));
  el.hidden = false;
  const titleHtml = c.replaySpot
    ? `⭐ 典型点位：<b>${escH(c.sym)} ${side}</b> · ${escH(c.tf || '1D')} · ${escH(dStr)}${c.tag ? ` · ${escH(c.tag)}` : ''}`
    : `📌 真题主图：<b>${escH(c.sym)} ${side}单</b> · ${escH(c.tf || '15m')} · ${escH(dStr)} · <b style="color:${c.pnl >= 0 ? 'var(--up)' : 'var(--down)'}">${pnl}</b>`;
  el.innerHTML = `
    <span class="qb-cb-title">${titleHtml}</span>
    <span class="qb-cb-acts">
      <button type="button" class="btn" id="qbCbDrill">🎯 转主图盲练</button>
      <button type="button" class="btn" id="qbCbReplay">▶ 从开仓前回放</button>
      <button type="button" class="btn" id="qbCbCard">📝 复盘卡</button>
      <button type="button" class="btn" id="qbCbExit">✕ 退出真题</button>
    </span>`;
  document.getElementById('qbCbDrill').onclick = () => window.enterCaseTrainer?.(c);
  document.getElementById('qbCbReplay').onclick = () => {
    const arr = L()?.candles || [];
    const idx = arr.findLastIndex(b => b[0] <= c.opened);
    const startIdx = Math.max(Math.min(20, Math.max(0, idx)), idx - 3);
    if (arr[startIdx] && typeof enterReplay === 'function') enterReplay(arr[startIdx][0]);
  };
  document.getElementById('qbCbCard').onclick = () => {
    if (typeof LazyFeatures !== 'undefined') LazyFeatures.ensure('qbank').then(() => window.QBankUI?.openStudio({ caseId: c.id }));
    else window.QBankUI?.openStudio({ caseId: c.id });
  };
  document.getElementById('qbCbExit').onclick = () => window.exitCaseDataset();
}

window.clearMainChartCaseOverlay = function clearMainChartCaseOverlay(){
  window._qbankCaseOverlay = null;
  clearCasePriceLines();
  const el = document.getElementById('qbankCaseBanner');
  if (el){ el.hidden = true; el.innerHTML = ''; }
};

window.loadCaseDatasetOnMainChart = async function loadCaseDatasetOnMainChart(c, opts = {}){
  if (!c) throw Error('案例无效');
  if (!DATA?._isCaseDataset && typeof currentSym !== 'undefined' && currentSym) window._qbankPrevSym = currentSym;
  stopPlay();
  if (typeof _splitOn !== 'undefined' && _splitOn && typeof toggleWeeklySplit === 'function') toggleWeeklySplit(false);

  // 日/周线练习题若属于站内 KBIN 品种，可直接切真实全量 KBIN（除非显式要求只用快照）
  const sel = document.getElementById('symSelect');
  const inKbin = c.source === 'practice' && ['1D', '1W'].includes(c.tf) && sel && [...sel.options].some(o => o.value === c.sym);
  if (inKbin && !opts.forceSnapshot){
    await switchSymbol(c.sym, DATA?._isCaseDataset, { exitReplay: true });
    if (activeTF !== c.tf && typeof setTF === 'function') await setTF(c.tf);
    window._qbankCaseOverlay = opts.hideOverlay ? null : c;
    syncCasePriceLines();
    if (!opts.silent) renderCaseBanner(c);
    refreshAll();
    return;
  }

  const H = window.HoldingCore;
  const levels = {};
  let timeframes = [];
  let defaultTf = c.tf || '15m';
  if (c.source === 'live'){
    const has1m = Array.isArray(c.minutes) && c.minutes.length > 0;
    const bars15 = has1m ? H.group15(c.minutes) : (c.bars || []);
    const bars1h = H.groupBars(has1m ? c.minutes : bars15, 3600);
    levels['15m'] = _buildCaseLevel(bars15);
    if (bars1h.length >= 2) levels['1h'] = _buildCaseLevel(bars1h);
    if (has1m) levels['1m'] = _buildCaseLevel(c.minutes);
    timeframes = Object.keys(levels);
    defaultTf = '15m';
  } else {
    const tf = c.tf || '1D';
    levels[tf] = _buildCaseLevel(c.bars || []);
    timeframes = [tf];
    defaultTf = tf;
  }

  DATA = {
    _isCaseDataset: true,
    _case: c,
    meta: { symbol: c.sym, timeframes, multiTF: timeframes.length > 1, source: 'qbank-case' },
    levels,
  };
  window.MARKET_DATA = DATA;
  _hasInitialData = true;
  currentSym = c.sym;
  activeTF = defaultTf;
  if (typeof resetChartWindow === 'function') resetChartWindow();
  ChunkStore.win = null;
  document.body.classList.remove('tf-chunked');
  replayT = null;
  document.getElementById('replayCtl').style.display = 'none';
  document.getElementById('replayBtn').textContent = '进入复盘';
  document.getElementById('replayBtn').classList.remove('active');
  document.getElementById('replayDate').type = (typeof isDateTf === 'function' && isDateTf()) ? 'date' : 'datetime-local';
  if (typeof QO !== 'undefined' && QO.open && typeof qoClose === 'function') qoClose();
  syncTfTabs();
  chart.applyOptions(chartOptions());
  if (typeof volumeChart !== 'undefined' && volumeChart !== chart && !volumeChart._isFacade){
    volumeChart.applyOptions({ ...chartOptions(), autoSize: false, grid: { vertLines: { visible: false }, horzLines: { color: t().grid } }, timeScale: { ...chartOptions().timeScale, visible: false } });
  }
  if (typeof macdChart !== 'undefined' && macdChart !== chart && !macdChart._isFacade){
    macdChart.applyOptions({ ...chartOptions(), autoSize: false, grid: { vertLines: { visible: false }, horzLines: { color: t().grid } }, timeScale: { ...chartOptions().timeScale, visible: false } });
  }
  document.title = `${c.sym} (${defaultTf}) · 真题复盘`;
  document.getElementById('symbolBadge').textContent = `${c.sym} · ${defaultTf}`;
  const ls = document.querySelector('.legend-symbol');
  if (ls) ls.textContent = c.sym;
  const trig = document.getElementById('symTrigger');
  if (trig){
    const code = trig.querySelector('.sym-code'), name = trig.querySelector('.sym-name'), mkt = trig.querySelector('.sym-mkt');
    if (mkt) mkt.textContent = c.source === 'live' ? '实盘真题' : '题库';
    if (code) code.textContent = c.sym;
    if (name) name.textContent = defaultTf;
  }
  window._qbankCaseOverlay = opts.hideOverlay ? null : c;
  refreshAll();
  syncCasePriceLines();
  if (!opts.silent) renderCaseBanner(c);
  if (typeof window.renderLegendBar === 'function') window.renderLegendBar(null);
  if (typeof alignPanes === 'function') alignPanes();
  renderJournal();
};

window.openCaseOnMainChart = async function openCaseOnMainChart(c, opts = {}){
  if (typeof TR !== 'undefined' && TR.active){
    window.showToast?.('⚠ 当前正在盲测练习中，请先结束练习再载入真题复盘', 'warn', 2600);
    return;
  }
  await window.loadCaseDatasetOnMainChart(c);
  const arr = L()?.candles || [];
  const a = arr.findLastIndex(b => b[0] <= c.opened);
  const z = arr.findLastIndex(b => b[0] <= c.closed);
  if (opts.replay && a >= 0 && typeof enterReplay === 'function'){
    const startIdx = Math.max(Math.min(20, a), a - 3);
    enterReplay(arr[startIdx][0]);
  } else if (a >= 0){
    const from = Math.max(0, a - 36);
    const to = Math.min(arr.length + 4, Math.max(z + 24, a + 48));
    chart.timeScale().setVisibleLogicalRange({ from, to });
  } else {
    chart.timeScale().fitContent();
  }
  window.showToast?.(`📊 已在主图打开真题：${c.sym} ${c.dir === 1 ? '多' : '空'}单`, 'ok', 2200);
};

window.exitCaseDataset = async function exitCaseDataset(){
  const wasCase = !!DATA?._isCaseDataset;
  window.clearMainChartCaseOverlay();
  if (wasCase){
    await switchSymbol(window._qbankPrevSym || 'BTC', true);
  } else {
    refreshAll();
  }
};
window.syncCasePriceLines = syncCasePriceLines;
window.renderCaseBanner = renderCaseBanner;
document.getElementById('symSelect').addEventListener('change', e => switchSymbol(e.target.value));
