// js/02-data.js — 市场分组 + 全部数据访问器 + 图表视口窗口化 + 本地MACD
// 练习器市场分组(与 symSelect 品种对应)
const MARKET_GROUPS = {
  '加密': ['BTC', 'ETH', 'SOL', 'PEPE', 'HYPE'],
  '美股': ['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'META', 'TSLA', 'AMZN', 'BRK_B', 'JPM',
           'PLTR', 'COIN', 'AVGO', 'MU', 'WMT', 'AMD', 'NFLX', 'INTC', 'SNDK',
           'TSM', 'LLY', 'XOM', 'FCX',
           'IWM', 'XBI', 'MSTR', 'CAT', 'ANET', 'CRWD', 'SHOP', 'COST', 'UNH', 'ASML', 'GS', 'ORCL'],
  '港股': ['0700_HK', '9988_HK'],
  'A股': ['600519_SS', '002460_SZ', '300750_SZ', '600900_SS', '000333_SZ', '603259_SS', '300033_SZ'],
  '贵金属': ['XAUUSD', 'XAGUSD'],
  '外汇/美债': ['TLT', 'USDJPY'],
  '指数': ['N225', 'SPX', 'NDX', 'HSI', '399006_SZ', '000688_SS'],
};
const chunkedActive = () => false;

// 前端本地 MACD(与引擎同口径: EMA 种子=首值, hist=diff-dea)
function macdLocal(closes){
  const ema = (vals, period) => {
    const k = 2 / (period + 1);
    let e = null;
    return vals.map(v => { e = e == null ? v : v * k + e * (1 - k); return e; });
  };
  const e12 = ema(closes, 12), e26 = ema(closes, 26);
  const diff = e12.map((x, i) => x - e26[i]);
  const dea = ema(diff, 9);
  const hist = diff.map((x, i) => x - dea[i]);
  return { diff, dea, hist };
}

// ---- 数据访问器 ----
let replayT = null;   // 复盘截止 epoch(null=完整数据)。墙钟时刻，不强制对齐K线 time。
                      // 周线 K 线标签仍是周一，但可见性按该周最后一根日线(avail)截断。
const WEEK_SEC = 7 * 86400;
let _weekAvail = { data: null, map: null, starts: null, avails: null };
function _buildWeekAvailIndex(){
  if (_weekAvail.data === DATA && _weekAvail.map) return _weekAvail;
  const map = Object.create(null);
  const wLv = DATA?.levels?.['1W'];
  if (wLv?._kbin?.avail && wLv._kbin.times){
    const wt = wLv._kbin.times, wa = wLv._kbin.avail;
    for (let i = 0; i < wt.length; i++) map[wt[i]] = wa[i];
    _weekAvail = { data: DATA, map, starts: wt, avails: wa };
    return _weekAvail;
  }
  const weekly = wLv?.candles || [];
  const daily = DATA?.levels?.['1D']?.candles || [];
  const starts = new Float64Array(weekly.length);
  const avails = new Float64Array(weekly.length);
  let di = 0;
  for (let wi = 0; wi < weekly.length; wi++){
    const t0 = weekly[wi][0];
    const t1 = t0 + WEEK_SEC;
    while (di < daily.length && daily[di][0] < t0) di++;
    let last = t0;
    let j = di;
    while (j < daily.length && daily[j][0] < t1){ last = daily[j][0]; j++; }
    map[t0] = last;
    starts[wi] = t0;
    avails[wi] = last;
  }
  _weekAvail = { data: DATA, map, starts, avails };
  return _weekAvail;
}
function barAvailTs(ts, tf = (typeof activeTF !== 'undefined' ? activeTF : '1D')){
  if (ts == null || tf !== '1W') return ts;
  const idx = _buildWeekAvailIndex();
  const hit = idx.map[ts];
  if (hit != null) return hit;
  const starts = idx.starts;
  if (starts && starts.length){
    let lo = 0, hi = starts.length - 1, pos = -1;
    while (lo <= hi){
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= ts){ pos = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (pos >= 0 && ts < starts[pos] + WEEK_SEC) return idx.avails[pos];
  }
  return ts;
}
const inReplay = () => replayT != null;
const before = ts => !inReplay() || barAvailTs(ts) <= replayT;
const L = () => DATA.levels[activeTF];
// 笔口径 → 数据键前缀: 老笔链系列以 old* 命名(oldStrokesRaw / oldPivotsStrokeRaw /
// oldBuyPointsSegmentRaw / oldBeichiPointsRaw ...), 与新笔主键一一对应。
const PK = n => strokeStd === 'old' ? 'old' + n.charAt(0).toUpperCase() + n.slice(1) : n;
// The source arrays are replaced when a market or a chunk changes. Cache only the
// normalized history and its current replay prefix; consumers treat both as read-only.
const chartCandleCache = new WeakMap();
function candleFrame(v){
  const lv = L();
  if (!lv) return null;
  // 零拷贝优先路径: 直接从 KBIN TypedArray 构造一次读专用对象缓存（不触发 lv.candles 嵌套数组物化）
  if (v === 'raw' && lv._kbin){
    let frame = chartCandleCache.get(lv._kbin);
    if (!frame){
      const bars = lv._getAllObjBars();
      frame = { bars, through: undefined, prefix: null, prefixLen: 0, volumes: null };
      chartCandleCache.set(lv._kbin, frame);
    }
    return frame;
  }
  const source = v === 'raw' ? lv.candles : lv.mergedCandles;
  if (!source) return null;
  let frame = chartCandleCache.get(source);
  if (!frame){
    const bars = source.map(c => {
      const o = c[1], cl = c[4];
      const hi = Math.max(o, cl, c[2], c[3]), lo = Math.min(o, cl, c[2], c[3]);
      return { time:c[0], open:o, high:hi, low:lo, close:cl };
    });
    frame = { bars, through:undefined, prefix:null, prefixLen: 0, volumes:null };
    chartCandleCache.set(source,frame);
  }
  return frame;
}

// ---- 图表视口窗口化 (练习/回放/普通看图统一窗口化, 默认喂尾窗给 LW Charts, 向左滚近左缘自动无跳动前插历史) ----
const NORMAL_WIN_DEFAULT = 480;
const NORMAL_WIN_PREPEND = 800;
let _activeChartWinOffset = 0, _activeChartWinEnd = 0;
let _manualReplayWinAnchor = -1, _manualReplayWinKey = '';
let _browseWinStart = -1, _browseWinEnd = -1, _browseWinKey = '';
let _revealedWinStart = -1, _revealedWinEnd = -1, _revealedWinKey = '';
function resetChartWindow(){
  _activeChartWinOffset = 0; _activeChartWinEnd = 0;
  _manualReplayWinAnchor = -1; _manualReplayWinKey = '';
  _browseWinStart = -1; _browseWinEnd = -1; _browseWinKey = '';
  _revealedWinStart = -1; _revealedWinEnd = -1; _revealedWinKey = '';
}
function chartWinOffset(){ return _activeChartWinOffset; }
function chartWinEnd(){ return _activeChartWinEnd; }
function _winContextKey(){
  return `${typeof currentSym === 'string' ? currentSym : ''}|${typeof activeTF === 'string' ? activeTF : ''}|${typeof activeView === 'string' ? activeView : ''}`;
}
function chartSliceRange(totalLen){
  if (totalLen <= 0){ _activeChartWinOffset = 0; _activeChartWinEnd = 0; return { start: 0, end: 0 }; }
  if (typeof TR !== 'undefined' && TR.active){
    if (!TR.revealed){
      const start = Math.max(0, (TR.startIdx || 0) - (TR.LOOKBACK || 200) - 20);
      _activeChartWinOffset = Math.min(start, Math.max(0, totalLen - 1));
      _activeChartWinEnd = totalLen;
      return { start: _activeChartWinOffset, end: totalLen };
    }
    const rKey = `${_winContextKey()}|${TR.startIdx || 0}|${TR.step || 0}`;
    if (_revealedWinKey !== rKey || _revealedWinStart < 0 || _revealedWinEnd <= _revealedWinStart){
      _revealedWinKey = rKey;
      const start = Math.max(0, (TR.startIdx || 0) - (TR.LOOKBACK || 200) - 40);
      const end = Math.min(totalLen, (TR.startIdx || 0) + Math.max(TR.step || 0, 60) + 120);
      _revealedWinStart = Math.min(start, Math.max(0, totalLen - 1));
      _revealedWinEnd = Math.max(_revealedWinStart + 1, end);
    }
    _activeChartWinOffset = Math.min(_revealedWinStart, Math.max(0, totalLen - 1));
    _activeChartWinEnd = Math.min(totalLen, Math.max(_activeChartWinOffset + 1, _revealedWinEnd));
    return { start: _activeChartWinOffset, end: _activeChartWinEnd };
  }
  if (inReplay() && totalLen > NORMAL_WIN_DEFAULT){
    const key = _winContextKey();
    if (_manualReplayWinKey !== key || _manualReplayWinAnchor < 0 || totalLen < _manualReplayWinAnchor + 40){
      _manualReplayWinKey = key;
      _manualReplayWinAnchor = Math.max(0, totalLen - 600);
    }
    _activeChartWinOffset = Math.min(_manualReplayWinAnchor, Math.max(0, totalLen - 1));
    _activeChartWinEnd = totalLen;
    return { start: _activeChartWinOffset, end: totalLen };
  }
  if (!inReplay() && totalLen > NORMAL_WIN_DEFAULT){
    const key = _winContextKey();
    if (_browseWinKey !== key || _browseWinStart < 0 || _browseWinEnd <= _browseWinStart){
      _browseWinKey = key;
      _browseWinStart = Math.max(0, totalLen - NORMAL_WIN_DEFAULT);
      _browseWinEnd = totalLen;
    }
    _activeChartWinOffset = Math.min(Math.max(0, _browseWinStart), Math.max(0, totalLen - 1));
    _activeChartWinEnd = Math.min(totalLen, Math.max(_activeChartWinOffset + 1, _browseWinEnd));
    return { start: _activeChartWinOffset, end: _activeChartWinEnd };
  }
  _activeChartWinOffset = 0; _activeChartWinEnd = totalLen;
  return { start: 0, end: totalLen };
}
function extendChartWindow(dir, step = NORMAL_WIN_PREPEND){
  if (typeof trLocked === 'function' && trLocked()) return 0;
  const vf = visibleFrameInfo(typeof activeView !== 'undefined' ? activeView : 'raw');
  const totalLen = vf.len;
  if (!totalLen) return 0;
  const inRev = typeof TR !== 'undefined' && TR.active && TR.revealed;
  const inMan = !inRev && inReplay();
  if (dir < 0){
    const prev = _activeChartWinOffset;
    if (prev <= 0) return 0;
    const next = Math.max(0, prev - step), added = prev - next;
    if (!added) return 0;
    if (inRev) _revealedWinStart = next;
    else if (inMan) _manualReplayWinAnchor = next;
    else _browseWinStart = next;
    return added;
  } else if (dir > 0){
    const prevEnd = _activeChartWinEnd;
    if (prevEnd >= totalLen || inMan) return 0;
    const nextEnd = Math.min(totalLen, prevEnd + step), added = nextEnd - prevEnd;
    if (!added) return 0;
    if (inRev) _revealedWinEnd = nextEnd;
    else _browseWinEnd = nextEnd;
    return added;
  }
  return 0;
}
function expandChartWindowFull(){
  if (typeof trLocked === 'function' && trLocked()) return false;
  const vf = visibleFrameInfo(typeof activeView !== 'undefined' ? activeView : 'raw');
  const totalLen = vf.len;
  if (!totalLen || (_activeChartWinOffset === 0 && _activeChartWinEnd === totalLen)) return false;
  const inRev = typeof TR !== 'undefined' && TR.active && TR.revealed;
  const inMan = !inRev && inReplay();
  if (inRev){ _revealedWinStart = 0; _revealedWinEnd = totalLen; }
  else if (inMan){ _manualReplayWinAnchor = 0; }
  else { _browseWinKey = _winContextKey(); _browseWinStart = 0; _browseWinEnd = totalLen; }
  return true;
}
function ensureChartAbsRangeLoaded(fromAbs, toAbs){
  if (typeof trLocked === 'function' && trLocked()) return _activeChartWinOffset;
  const vf = visibleFrameInfo(typeof activeView !== 'undefined' ? activeView : 'raw');
  const totalLen = vf.len;
  if (!totalLen) return 0;
  const needFrom = Math.max(0, Math.floor(fromAbs)), needTo = Math.min(totalLen, Math.ceil(toAbs));
  if (needFrom >= _activeChartWinOffset && needTo <= _activeChartWinEnd) return _activeChartWinOffset;
  const pad = 400;
  const newStart = Math.max(0, Math.min(needFrom - pad, totalLen - 1));
  const newEnd = Math.min(totalLen, Math.max(needTo + pad, newStart + NORMAL_WIN_DEFAULT));
  const inRev = typeof TR !== 'undefined' && TR.active && TR.revealed;
  const inMan = !inRev && inReplay();
  if (inRev){
    _revealedWinKey = `${_winContextKey()}|${TR.startIdx || 0}|${TR.step || 0}`;
    _revealedWinStart = Math.min(_revealedWinStart >= 0 ? _revealedWinStart : newStart, newStart);
    _revealedWinEnd = Math.max(_revealedWinEnd > 0 ? _revealedWinEnd : newEnd, newEnd);
  } else if (inMan){
    _manualReplayWinKey = _winContextKey();
    _manualReplayWinAnchor = Math.min(_manualReplayWinAnchor >= 0 ? _manualReplayWinAnchor : newStart, newStart);
  } else {
    _browseWinKey = _winContextKey();
    _browseWinStart = newStart; _browseWinEnd = newEnd;
  }
  if (typeof applySeries === 'function') applySeries();
  return _activeChartWinOffset;
}
function setVisibleAbsLogicalRange(fromAbs, toAbs){
  if (typeof chart === 'undefined') return;
  const winOff = ensureChartAbsRangeLoaded(fromAbs, toAbs);
  chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, fromAbs - winOff), to: toAbs - winOff });
}
function _resolveVisibleLen(frame){
  if (!inReplay()) return frame.bars.length;
  if (frame.through !== replayT){
    const tf = typeof activeTF !== 'undefined' ? activeTF : '1D';
    let lo = 0, hi = frame.bars.length;
    while (lo < hi){
      const mid = (lo + hi) >>> 1;
      if (barAvailTs(frame.bars[mid].time, tf) <= replayT) lo = mid + 1;
      else hi = mid;
    }
    frame.through = replayT; frame.prefixLen = lo; frame.prefix = null; frame.volumes = null;
  }
  return frame.prefixLen;
}
function visibleFrameInfo(v){
  const frame = candleFrame(v);
  return frame ? { bars: frame.bars, len: _resolveVisibleLen(frame) } : { bars: [], len: 0 };
}
function candlesFor(v){
  const frame = candleFrame(v);
  if (!frame) return [];
  if (!inReplay()) return frame.bars;
  const lo = _resolveVisibleLen(frame);
  if (!frame.prefix){
    const pref = frame.bars.slice(0, lo);
    Object.defineProperty(pref, '_fullBars', { value: frame.bars, configurable: true });
    frame.prefix = pref;
  }
  return frame.prefix;
}
function volArrFor(v){
  const arr = v === 'raw' ? L().volume : L().mergedVolume;
  return inReplay() ? arr.slice(0, visibleFrameInfo(v).len) : arr;
}
const rawVolArrFor = v => v === 'raw' ? L().volume : L().mergedVolume;
const topMarks = v => (v === 'raw' ? L().topMarkers : L().topMergedMarkers).filter(x => before(x.time));
const botMarks = v => (v === 'raw' ? L().bottomMarkers : L().bottomMergedMarkers).filter(x => before(x.time));
const strokesFor = v => ((v === 'raw' ? L()[PK('strokesRaw')] : L()[PK('strokesMerged')]) || []).filter(s => before(s[2]));
const segmentsFor = v => ((v === 'raw' ? L()[PK('segmentsRaw')] : L()[PK('segmentsMerged')]) || []).filter(s => before(s[2]));
function pivotsFor(v, m){
  const base = m === 'seg' ? 'pivotsSegment' : 'pivotsStroke';
  return ((v === 'raw' ? L()[PK(base + 'Raw')] : L()[PK(base + 'Merged')]) || []).filter(p => before(p[1]));
}
function buysFor(v, m){
  const base = m === 'seg' ? 'buyPointsSegment' : 'buyPointsStroke';
  return ((v === 'raw' ? L()[PK(base + 'Raw')] : L()[PK(base + 'Merged')]) || [])
    .filter(b => before(b.confirmedT)).map(b => (m === 'seg' ? { ...b, k: b.k + '·段' } : { ...b }));
}
function sellsFor(v, m){
  const base = m === 'seg' ? 'sellPointsSegment' : 'sellPointsStroke';
  return ((v === 'raw' ? L()[PK(base + 'Raw')] : L()[PK(base + 'Merged')]) || [])
    .filter(s => before(s.confirmedT)).map(s => (m === 'seg' ? { ...s, k: s.k + '·段' } : { ...s }));
}
const alertsFor = v => ((v === 'raw' ? L()[PK('beichiAlertsRaw')] : L()[PK('beichiAlertsMerged')]) || []).filter(x => before(x.alertT ?? x.t));
function fastFor(v, m){
  const base = m === 'seg' ? 'beichiPointsSegment' : 'beichiPoints';
  return ((v === 'raw' ? L()[PK(base + 'Raw')] : L()[PK(base + 'Merged')]) || []).filter(x => before(x.confirmedT));
}
function panbeiFor(v, m){
  const base = m === 'seg' ? 'panbeiPointsSegment' : 'panbeiPoints';
  return ((v === 'raw' ? L()[PK(base + 'Raw')] : L()[PK(base + 'Merged')]) || []).filter(x => before(x.confirmedT));
}
function rawMacdFor(v){
  return v === 'raw'
    ? { diff: L().macdDiff, dea: L().macdDea, hist: L().macdHist }
    : { diff: L().macdMergedDiff, dea: L().macdMergedDea, hist: L().macdMergedHist };
}
function macdFor(v){
  const m = rawMacdFor(v);
  if (!inReplay()) return m;
  const n = visibleFrameInfo(v).len;
  return { diff: m.diff.slice(0, n), dea: m.dea.slice(0, n), hist: m.hist.slice(0, n) };
}
const kindColor = k => {
  const th = themeKey();
  if (k.startsWith('一买')) return BUY_COLORS[th].b1;
  if (k.startsWith('二买')) return BUY_COLORS[th].b2;
  if (k.startsWith('三买')) return BUY_COLORS[th].b3;
  if (k.startsWith('一卖')) return SELL_COLORS[th].s1;
  if (k.startsWith('二卖')) return SELL_COLORS[th].s2;
  if (k === '告警') return FAST_COLORS[th].alert;
  if (k === '背驰买') return FAST_COLORS[th].buy;
  if (k === '背驰卖') return FAST_COLORS[th].sell;
  if (k === '盘整背驰买') return PANBEI_COLORS[th].buy;
  if (k === '盘整背驰卖') return PANBEI_COLORS[th].sell;
  return SELL_COLORS[th].s3;
};

// ---- 回测交易数据 ----
const ALL_TRADES = () => window.TRADES_DATA || [];
const tradesFor = () => strokeStd === 'old' ? [] : ALL_TRADES().filter(x => x.tf === activeTF && x.mode === tradeMode && x.cfg === tradeCfg);
function locateIdx(ts){
  if (idxMap[ts] != null) return idxMap[ts];
  const cs = candlesFor(activeView);
  let lo = 0, hi = cs.length - 1, ans = null;
  while (lo <= hi){
    const mid = (lo + hi) >> 1;
    if (cs[mid].time <= ts){ ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}
const fmtRet = r => (r >= 0 ? '+' : '') + r.toFixed(1) + '%';
