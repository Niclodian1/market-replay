// js/02-data.js — 分钟级分片数据源(ChunkStore) + 全部数据访问器 + 本地MACD
// ---- 分钟级分片数据源(15F 裸K·指标级): 不做笔计算, 只服务复盘/练习 ----
// 数据由 scripts/ops/build_intraday_chunks.py 预切为月度 .bin(6×Float64 小端),
// 前端按 manifest 按需 fetch+解码, 内存中只保留滚动窗口。
const CHUNK_SYMBOLS = ['BTC', 'ETH', 'SOL', 'PEPE'];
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
const CHUNK_TFS = [];   // 小时/分钟级已从系统周期移除；ChunkStore 保留以免旧书签误入
const TF_DIR = { '15F': '15m' };
const chunkedActive = () => CHUNK_TFS.includes(activeTF);
const MACD_WARMUP_BARS = 300;   // 指标预热: 窗口前多取的根数(EMA 收敛), 不参与显示

function lowerBoundTime(arr, ts){
  let lo = 0, hi = arr.length - 1, pos = 0;
  while (lo <= hi){
    const m = (lo + hi) >> 1;
    if (arr[m] <= ts){ pos = m; lo = m + 1; } else hi = m - 1;
  }
  return pos;
}

// file:// 等禁用 fetch 的环境: 以 <script src> 注入 .js 变体(与 data_*.js 同机制)
function loadScriptSrc(src){
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => res();
    s.onerror = () => rej(new Error('脚本加载失败 ' + src));
    document.head.appendChild(s);
  });
}
function decodeChunkBuf(buf){
  const n = Math.floor(buf.byteLength / 48);
  const f64 = new Float64Array(buf);
  const out = new Array(n);
  for (let i = 0; i < n; i++){
    const b = k => f64[i * 6 + k];
    out[i] = { time: b(0), open: b(1), high: b(2), low: b(3), close: b(4), volume: b(5) };
  }
  return out;
}

const ChunkStore = {
  manifests: {},   // key "SYM/iv" -> manifest | null
  win: null,       // 活动窗口 {key,sym,tf,sec,times[],candles[],preCloses[],baseIdx,loIdx,hiIdx,total}
  _extending: false,
  _loading: 0,
  _notify(){
    document.body.classList.toggle('chunk-loading', this._loading > 0);
  },

  async manifest(sym, tf){
    const key = `${sym}/${TF_DIR[tf]}`;
    if (this.manifests[key] === undefined){
      try {
        // cb 参数防浏览器缓存旧版分片索引
        const r = await fetch(`intraday/${key}/manifest.json?cb=${Date.now()}`);
        this.manifests[key] = r.ok ? await r.json() : null;
      } catch { this.manifests[key] = null; }
      if (!this.manifests[key]){
        // file:// 下 fetch 被禁 → 回退 <script> 注入的 manifest.js
        try {
          await loadScriptSrc(`intraday/${key}/manifest.js`);
          this.manifests[key] = (window.__CHUNK_MANIFESTS || {})[key] || null;
        } catch { this.manifests[key] = null; }
      }
    }
    return this.manifests[key];
  },

  async _loadChunk(sym, tf, file){
    const base = `intraday/${sym}/${TF_DIR[tf]}/${file}`;
    // 优先 fetch(http 环境, 二进制体积小); file:// 等场景回退 <script> 注入 .js
    try {
      const r = await fetch(base + '?cb=' + Date.now());
      if (r.ok) return decodeChunkBuf(await r.arrayBuffer());
    } catch {}
    const key = `${sym}/${TF_DIR[tf]}/${file.replace(/\.bin$/, '')}`;
    await loadScriptSrc(base.replace(/\.bin$/, '') + '.js');
    const rows = (window.__CHUNKS || {})[key];
    if (!rows) throw new Error('分片数据缺失 ' + key);
    const out = rows.map(r => ({ time: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] }));
    delete window.__CHUNKS[key];   // 释放原始数组内存
    return out;
  },

  async loadWindow(sym, tf, tFrom, tTo){
    this._loading++; this._notify();
    try {
      return await this._loadWindowInner(sym, tf, tFrom, tTo);
    } finally {
      this._loading--; this._notify();
    }
  },
  async _loadWindowInner(sym, tf, tFrom, tTo){
    const man = await this.manifest(sym, tf);
    if (!man || !man.chunks.length) return false;
    let absBefore = 0, lo = -1, hi = -1;
    man.chunks.forEach((ch, i) => {
      if (ch.t1 < tFrom){ absBefore += ch.n; return; }
      if (ch.t0 > tTo) return;
      if (lo < 0) lo = i;
      hi = i;
    });
    if (lo < 0) return false;
    const parts = [];
    for (let i = lo; i <= hi; i++){
      try {
        parts.push(await this._loadChunk(sym, tf, man.chunks[i].file));
      } catch (err){
        console.warn('[ChunkStore] 分片读取失败:', man.chunks[i].file, err);
        return false;
      }
    }
    const bars = parts.flat();
    const di = lowerBoundTime(bars.map(c => c.time), tFrom);   // 预热段 [0, di)
    const display = bars.slice(di).filter(c => c.time <= tTo);
    if (!display.length) return false;
    this.win = {
      key: `${sym}/${TF_DIR[tf]}`, sym, tf, sec: man.sec,
      times: display.map(c => c.time),
      candles: display,
      preCloses: bars.slice(0, di).map(c => c.close),
      baseIdx: absBefore + di,          // 窗口第一根在全集中的绝对下标(trLabel 用)
      loIdx: lo, hiIdx: hi, total: man.total,
    };
    return true;
  },

  async extend(dir){
    // dir=+1 追加更晚一片 / -1 前插更早一片(复盘向左翻历史用)。返回新增根数(0=未加)
    this._loading++; this._notify();
    try {
      return await this._extendInner(dir);
    } finally {
      this._loading--; this._notify();
    }
  },
  async _extendInner(dir){
    const w = this.win; if (!w) return 0;
    const man = await this.manifest(w.sym, w.tf); if (!man) return 0;
    const ni = dir > 0 ? w.hiIdx + 1 : w.loIdx - 1;
    if (ni < 0 || ni >= man.chunks.length) return 0;
    const part = await this._loadChunk(w.sym, w.tf, man.chunks[ni].file);
    if (!part.length) return 0;
    if (dir > 0){
      const lastT = w.times[w.times.length - 1];
      const add = part.filter(c => c.time > lastT);
      if (!add.length) return 0;
      if (w.candles.length + add.length > 900000){ flashBtn('snapshotBtn', '⚠ 已达内存上限'); return 0; }
      w.candles = w.candles.concat(add);
      w.times = w.times.concat(add.map(c => c.time));
      w.hiIdx = ni;
      return add.length;
    } else {
      const firstT = w.times[0];
      const add = part.filter(c => c.time < firstT);
      if (!add.length) return 0;
      if (w.candles.length + add.length > 900000){ flashBtn('snapshotBtn', '⚠ 已达内存上限'); return 0; }
      w.candles = add.concat(w.candles);
      w.times = add.map(c => c.time).concat(w.times);
      w.baseIdx -= add.length;
      w.loIdx = ni;
      return add.length;
    }
  },
};

function manifestIndexAt(man, idx){
  // 绝对下标 → 该根K线的时间戳(manifest 前缀累加)
  let acc = 0;
  for (const ch of man.chunks){
    if (idx < acc + ch.n) return ch.t0 + (idx - acc) * man.sec;
    acc += ch.n;
  }
  return man.chunks[man.chunks.length - 1].t1;
}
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
function weekAvailMap(){
  return _buildWeekAvailIndex().map;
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
  const chunk = chunkedActive();
  if (chunk){
    const source = ChunkStore.win?.candles;
    if (!source) return null;
    let frame = chartCandleCache.get(source);
    if (!frame){
      frame = { bars: source, through: undefined, prefix: null, prefixLen: 0, volumes: null };
      chartCandleCache.set(source, frame);
    }
    return frame;
  }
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

// ---- 图表视口窗口化 (阶段2+3: 练习/回放/普通看图统一窗口化, 默认喂最近 ~1200 根给 LW Charts, 向左滚近左缘自动无跳动前插历史) ----
// 指标(MA/MACD/52W)仍从全量 TypedArray 预热计算, 数值 100% 逐位一致。
const NORMAL_WIN_DEFAULT = 480;
const NORMAL_WIN_PREPEND = 800;
let _activeChartWinOffset = 0;
let _activeChartWinEnd = 0;
let _manualReplayWinAnchor = -1;
let _manualReplayWinKey = '';
let _browseWinStart = -1;
let _browseWinEnd = -1;
let _browseWinKey = '';
let _revealedWinStart = -1;
let _revealedWinEnd = -1;
let _revealedWinKey = '';
function resetChartWindow(){
  _activeChartWinOffset = 0;
  _activeChartWinEnd = 0;
  _manualReplayWinAnchor = -1;
  _manualReplayWinKey = '';
  _browseWinStart = -1;
  _browseWinEnd = -1;
  _browseWinKey = '';
  _revealedWinStart = -1;
  _revealedWinEnd = -1;
  _revealedWinKey = '';
}
function chartWinOffset(){ return _activeChartWinOffset; }
function chartWinEnd(){ return _activeChartWinEnd; }
function _winContextKey(){
  return `${typeof currentSym === 'string' ? currentSym : ''}|${typeof activeTF === 'string' ? activeTF : ''}|${typeof activeView === 'string' ? activeView : ''}`;
}
function chartSliceRange(totalLen){
  if (totalLen <= 0){ _activeChartWinOffset = 0; _activeChartWinEnd = 0; return { start: 0, end: 0 }; }
  if (!chunkedActive() && typeof TR !== 'undefined' && TR.active){
    if (!TR.revealed){
      const start = Math.max(0, (TR.startIdx || 0) - (TR.LOOKBACK || 200) - 20);
      _activeChartWinOffset = Math.min(start, Math.max(0, totalLen - 1));
      _activeChartWinEnd = totalLen;
      return { start: _activeChartWinOffset, end: totalLen };
    }
    // 揭晓态：保留完整练习区间 + 前后充足背景（~420 根），且支持用户向左/向右滚屏无缝扩展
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
  // 手动回放模式：粘性窗口锚点（~600~1600 根），步进时 winStart 恒定，保持 100% O(1) update/pop 路径
  if (!chunkedActive() && inReplay() && totalLen > NORMAL_WIN_DEFAULT){
    const key = _winContextKey();
    if (_manualReplayWinKey !== key || _manualReplayWinAnchor < 0
        || totalLen < _manualReplayWinAnchor + 40){
      _manualReplayWinKey = key;
      _manualReplayWinAnchor = Math.max(0, totalLen - 600);
    }
    _activeChartWinOffset = Math.min(_manualReplayWinAnchor, Math.max(0, totalLen - 1));
    _activeChartWinEnd = totalLen;
    return { start: _activeChartWinOffset, end: totalLen };
  }
  // 普通自由看图模式：默认尾窗 1200 根，滚到左缘自动前插，点击全景/历史跳转按需扩展
  if (!chunkedActive() && !inReplay() && totalLen > NORMAL_WIN_DEFAULT){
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
  _activeChartWinOffset = 0;
  _activeChartWinEnd = totalLen;
  return { start: 0, end: totalLen };
}
function extendChartWindow(dir, step = NORMAL_WIN_PREPEND){
  if (chunkedActive() || (typeof trLocked === 'function' && trLocked())) return 0;
  const vf = visibleFrameInfo(typeof activeView !== 'undefined' ? activeView : 'raw');
  const totalLen = vf.len;
  if (!totalLen) return 0;
  const inRev = typeof TR !== 'undefined' && TR.active && TR.revealed;
  const inMan = !inRev && inReplay();
  if (dir < 0){
    const prev = _activeChartWinOffset;
    if (prev <= 0) return 0;
    const next = Math.max(0, prev - step);
    const added = prev - next;
    if (!added) return 0;
    if (inRev) _revealedWinStart = next;
    else if (inMan) _manualReplayWinAnchor = next;
    else _browseWinStart = next;
    return added;
  } else if (dir > 0){
    const prevEnd = _activeChartWinEnd;
    if (prevEnd >= totalLen || inMan) return 0;
    const nextEnd = Math.min(totalLen, prevEnd + step);
    const added = nextEnd - prevEnd;
    if (!added) return 0;
    if (inRev) _revealedWinEnd = nextEnd;
    else _browseWinEnd = nextEnd;
    return added;
  }
  return 0;
}
function expandChartWindowFull(){
  if (chunkedActive() || (typeof trLocked === 'function' && trLocked())) return false;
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
  if (chunkedActive() || (typeof trLocked === 'function' && trLocked())) return _activeChartWinOffset;
  const vf = visibleFrameInfo(typeof activeView !== 'undefined' ? activeView : 'raw');
  const totalLen = vf.len;
  if (!totalLen) return 0;
  const needFrom = Math.max(0, Math.floor(fromAbs));
  const needTo = Math.min(totalLen, Math.ceil(toAbs));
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
    _browseWinStart = newStart;
    _browseWinEnd = newEnd;
  }
  if (typeof applySeries === 'function') applySeries();
  return _activeChartWinOffset;
}
function setVisibleAbsLogicalRange(fromAbs, toAbs){
  if (typeof chart === 'undefined') return;
  const winOff = ensureChartAbsRangeLoaded(fromAbs, toAbs);
  chart.timeScale().setVisibleLogicalRange({
    from: Math.max(0, fromAbs - winOff),
    to: toAbs - winOff,
  });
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
    frame.through = replayT;
    frame.prefixLen = lo;
    frame.prefix = null;
    frame.volumes = null;
  }
  return frame.prefixLen;
}
function visibleFrameInfo(v){
  const frame = candleFrame(v);
  if (!frame) return { bars: [], len: 0 };
  return { bars: frame.bars, len: _resolveVisibleLen(frame) };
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
  if (chunkedActive()){
    const frame=candleFrame(v);
    if(!frame)return [];
    if(!inReplay())return frame.bars.map(c=>c.volume);
    const cs=candlesFor(v);
    return frame.volumes ??= cs.map(c=>c.volume);
  }
  const arr = v === 'raw' ? L().volume : L().mergedVolume;
  return inReplay() ? arr.slice(0, visibleFrameInfo(v).len) : arr;
}
function rawVolArrFor(v){
  if (chunkedActive()) return volArrFor(v);
  return v === 'raw' ? L().volume : L().mergedVolume;
}
function topMarks(v){ if (chunkedActive()) return []; return (v === 'raw' ? L().topMarkers : L().topMergedMarkers).filter(x => before(x.time)); }
function botMarks(v){ if (chunkedActive()) return []; return (v === 'raw' ? L().bottomMarkers : L().bottomMergedMarkers).filter(x => before(x.time)); }
function strokesFor(v){ if (chunkedActive()) return []; return ((v === 'raw' ? L()[PK('strokesRaw')] : L()[PK('strokesMerged')]) || []).filter(s => before(s[2])); }
function segmentsFor(v){ if (chunkedActive()) return []; return ((v === 'raw' ? L()[PK('segmentsRaw')] : L()[PK('segmentsMerged')]) || []).filter(s => before(s[2])); }
function pivotsFor(v, m){
  if (chunkedActive()) return [];
  const base = m === 'seg' ? 'pivotsSegment' : 'pivotsStroke';
  const all = (v === 'raw' ? L()[PK(base + 'Raw')] : L()[PK(base + 'Merged')]) || [];
  return all.filter(p => before(p[1]));
}
function buysFor(v, m){
  if (chunkedActive()) return [];
  const base = m === 'seg' ? 'buyPointsSegment' : 'buyPointsStroke';
  const all = (v === 'raw' ? L()[PK(base + 'Raw')] : L()[PK(base + 'Merged')]) || [];
  // 仅线段中枢模式加「·段」后缀; 笔中枢模式保持 一买/二买/三买 原名
  return all.filter(b => before(b.confirmedT))
            .map(b => (m === 'seg' ? {...b, k: b.k + '·段'} : {...b}));
}
function sellsFor(v, m){
  if (chunkedActive()) return [];
  const base = m === 'seg' ? 'sellPointsSegment' : 'sellPointsStroke';
  const all = (v === 'raw' ? L()[PK(base + 'Raw')] : L()[PK(base + 'Merged')]) || [];
  return all.filter(s => before(s.confirmedT))
            .map(s => (m === 'seg' ? {...s, k: s.k + '·段'} : {...s}));
}
function alertsFor(v){ if (chunkedActive()) return []; return ((v === 'raw' ? L()[PK('beichiAlertsRaw')] : L()[PK('beichiAlertsMerged')]) || []).filter(x => before(x.alertT ?? x.t)); }
// 背驰买卖点/盘整背驰跟随中枢模式: 笔级(beichiPoints*) 或 线段级(beichiPointsSegment*)
function fastFor(v, m){
  if (chunkedActive()) return [];
  const base = m === 'seg' ? 'beichiPointsSegment' : 'beichiPoints';
  return ((v === 'raw' ? L()[PK(base + 'Raw')] : L()[PK(base + 'Merged')]) || []).filter(x => before(x.confirmedT));
}
function panbeiFor(v, m){
  if (chunkedActive()) return [];
  const base = m === 'seg' ? 'panbeiPointsSegment' : 'panbeiPoints';
  return (((v === 'raw' ? L()[PK(base + 'Raw')] : L()[PK(base + 'Merged')]) || [])).filter(x => before(x.confirmedT));
}
function rawMacdFor(v){
  if (chunkedActive()){
    const w = ChunkStore.win;
    if (!w) return { diff: [], dea: [], hist: [] };
    if (w._macdCache) return w._macdCache;
    const closes = [...w.preCloses, ...w.candles.map(c => c.close)];
    const m = macdLocal(closes);
    const cut = w.preCloses.length;   // 预热段只喂指标不显示
    w._macdCache = { diff: m.diff.slice(cut), dea: m.dea.slice(cut), hist: m.hist.slice(cut) };
    return w._macdCache;
  }
  return v === 'raw'
    ? { diff: L().macdDiff, dea: L().macdDea, hist: L().macdHist }
    : { diff: L().macdMergedDiff, dea: L().macdMergedDea, hist: L().macdMergedHist };
}
function macdFor(v){
  const m = rawMacdFor(v);
  if (!inReplay() || chunkedActive()) return m;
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
function tradesFor(){
  // 回测交易基于新笔信号口径生成; 老笔为对照链, 无对应回测 → 返回空并在面板提示
  if (strokeStd === 'old' || chunkedActive()) return [];
  return ALL_TRADES().filter(x => x.tf === activeTF && x.mode === tradeMode && x.cfg === tradeCfg);
}
// 出场时间定位K线下标; 不在序列中(数据重算后边界变动)时二分取 <= ts 的最近K线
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
