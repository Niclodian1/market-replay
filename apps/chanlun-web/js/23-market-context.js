// js/23-market-context.js — 「最小充分信息集」历史上下文引擎与主图精简状态带 (#ctxStrip)
//   1) 宏观总阀门温度计：US10Y / DXY / VIX（严格因果，按历史当天读取 + 近 20 交易日趋势箭头）
//   2) 相对强弱 RS：标的 20 日超额收益 vs 基准（NDX / SPX / BTC / 创业板 / 腾讯）
//   3) 周期水位标尺：距 52 周高点回撤 % + 所处阶段（盲测同样可用，纯相对指标不泄露坐标）
//   4) 业绩锚与防雷：历史财报日 E+/E- 标记（可一键开关）+ 距下次财报倒计时（盲测仅提示防雷不泄露日期/业绩）
//   5) 品种分层注册表：S / A 核心主池 (42) vs B / C 观察池 (16)
(function (root) {
  'use strict';

  const EARN_PREF_KEY = 'chanlun.ctx.earn.v1';

  // 品种分层（来自 5 维综合评估：周期 / 流动性 / 技术纯度 / 宏观映射 / 业绩锚定）
  const TIER_MAP = {
    // S 级 · 核心压舱石 (22)
    BTC: 'S', ETH: 'S', SOL: 'S', XAUUSD: 'S', XAGUSD: 'S',
    TLT: 'S', USDJPY: 'S',
    SPX: 'S', NDX: 'S', IWM: 'S',
    NVDA: 'S', TSM: 'S', META: 'S', TSLA: 'S', MSFT: 'S', AAPL: 'S', GOOGL: 'S', AMZN: 'S', AVGO: 'S',
    CAT: 'S', COST: 'S', ASML: 'S',
    // A 级 · 高弹性周期/跨行业龙头/事件主池 (20)
    AMD: 'A', MU: 'A', COIN: 'A', PLTR: 'A', NFLX: 'A',
    LLY: 'A', XOM: 'A', FCX: 'A',
    XBI: 'A', MSTR: 'A', ANET: 'A', CRWD: 'A', SHOP: 'A', UNH: 'A', GS: 'A', ORCL: 'A',
    '0700_HK': 'A', '9988_HK': 'A', N225: 'A', HSI: 'A',
    // B 级 · 慢趋势/风格对照/宽基 (6)
    WMT: 'B', JPM: 'B', BRK_B: 'B', INTC: 'B',
    '399006_SZ': 'B', '000688_SS': 'B',
    // C 级 · 短样本/Meme/T+1停牌特征个股 (10)
    SNDK: 'C', HYPE: 'C', PEPE: 'C',
    '600519_SS': 'C', '300750_SZ': 'C', '002460_SZ': 'C', '600900_SS': 'C',
    '000333_SZ': 'C', '603259_SS': 'C', '300033_SZ': 'C',
  };

  const CORE_SYMBOLS = Object.keys(TIER_MAP).filter(s => TIER_MAP[s] === 'S' || TIER_MAP[s] === 'A');
  const CORE_SET = new Set(CORE_SYMBOLS);

  // 标的 → 相对强弱基准 { key: context.benchmarks key, label }
  const BENCH_MAP = {
    ETH: { key: 'BTC', label: 'BTC' },
    SOL: { key: 'BTC', label: 'BTC' },
    PEPE: { key: 'BTC', label: 'BTC' },
    HYPE: { key: 'BTC', label: 'BTC' },
    MSTR: { key: 'BTC', label: 'BTC' },
    BTC: { key: 'NDX', label: 'NDX' },
    NVDA: { key: 'NDX', label: 'NDX' }, TSM: { key: 'NDX', label: 'NDX' },
    AAPL: { key: 'NDX', label: 'NDX' }, MSFT: { key: 'NDX', label: 'NDX' },
    GOOGL: { key: 'NDX', label: 'NDX' }, META: { key: 'NDX', label: 'NDX' },
    TSLA: { key: 'NDX', label: 'NDX' }, AMZN: { key: 'NDX', label: 'NDX' },
    AVGO: { key: 'NDX', label: 'NDX' }, AMD: { key: 'NDX', label: 'NDX' },
    MU: { key: 'NDX', label: 'NDX' }, INTC: { key: 'NDX', label: 'NDX' },
    SNDK: { key: 'NDX', label: 'NDX' }, PLTR: { key: 'NDX', label: 'NDX' },
    COIN: { key: 'NDX', label: 'NDX' }, NFLX: { key: 'NDX', label: 'NDX' },
    ANET: { key: 'NDX', label: 'NDX' }, CRWD: { key: 'NDX', label: 'NDX' },
    SHOP: { key: 'NDX', label: 'NDX' }, ASML: { key: 'NDX', label: 'NDX' },
    ORCL: { key: 'NDX', label: 'NDX' },
    LLY: { key: 'SPX', label: 'SPX' }, XOM: { key: 'SPX', label: 'SPX' },
    FCX: { key: 'SPX', label: 'SPX' }, TLT: { key: 'SPX', label: 'SPX' },
    IWM: { key: 'SPX', label: 'SPX' }, XBI: { key: 'SPX', label: 'SPX' },
    CAT: { key: 'SPX', label: 'SPX' }, COST: { key: 'SPX', label: 'SPX' },
    UNH: { key: 'SPX', label: 'SPX' }, GS: { key: 'SPX', label: 'SPX' },
    USDJPY: { key: 'SPX', label: 'SPX' }, HSI: { key: 'SPX', label: 'SPX' },
    WMT: { key: 'SPX', label: 'SPX' }, JPM: { key: 'SPX', label: 'SPX' },
    BRK_B: { key: 'SPX', label: 'SPX' }, XAUUSD: { key: 'SPX', label: 'SPX' },
    XAGUSD: { key: 'SPX', label: 'SPX' }, NDX: { key: 'SPX', label: 'SPX' },
    N225: { key: 'SPX', label: 'SPX' },
    '0700_HK': { key: 'HK', label: 'HSI' },
    '9988_HK': { key: 'HK', label: 'HSI' },
    '600519_SS': { key: 'CN', label: '创业板' }, '300750_SZ': { key: 'CN', label: '创业板' },
    '002460_SZ': { key: 'CN', label: '创业板' }, '600900_SS': { key: 'CN', label: '创业板' },
    '000333_SZ': { key: 'CN', label: '创业板' }, '603259_SS': { key: 'CN', label: '创业板' },
    '300033_SZ': { key: 'CN', label: '创业板' }, '000688_SS': { key: 'CN', label: '创业板' },
  };

  function tsToYmd(ts) {
    const d = new Date(ts * 1000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }

  function ymdToEpoch(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    return Date.UTC(y, m - 1, d) / 1000;
  }

  // 二分查找 dates 中 <= target 的最大下标（严格因果，绝不读取未来）
  function leIndex(dates, target) {
    if (!Array.isArray(dates) || !dates.length) return -1;
    let lo = 0, hi = dates.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (dates[mid] <= target) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  function leIndexNum(arr, target) {
    if (!arr || !arr.length) return -1;
    let lo = 0, hi = arr.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid] <= target) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  function tsToDayInt(ts) {
    return typeof ts === 'string' ? Math.floor(ymdToEpoch(ts) / 86400) : Math.floor(ts / 86400);
  }

  function dayIntToYmd(day) {
    return tsToYmd(day * 86400);
  }

  function macroAt(ts, ctxData) {
    const data = ctxData || root.MARKET_CONTEXT;
    const m = data?.macro;
    if (!m || ts == null) return null;
    // CBIN 零字符串整数二分快路径 (0 字符串分配)
    if (m.days && typeof m.baseDay === 'number') {
      if (!m.days.length) return null;
      const targetOff = tsToDayInt(ts) - m.baseDay;
      if (targetOff < 0) return null;
      const i = leIndexNum(m.days, targetOff);
      if (i < 0 || Math.abs(targetOff - m.days[i]) > 10) return null;
      const prev = Math.max(0, i - 20);
      const val = (arr, k) => { const v = arr[k]; return Number.isFinite(v) ? +v.toFixed(2) : null; };
      const diff = (arr) => (Number.isFinite(arr[i]) && Number.isFinite(arr[prev])) ? +(arr[i] - arr[prev]).toFixed(2) : null;
      return {
        date: dayIntToYmd(m.baseDay + m.days[i]),
        us10y: val(m.us10y, i),
        dxy: val(m.dxy, i),
        vix: val(m.vix, i),
        d10y: diff(m.us10y),
        dDxy: diff(m.dxy),
        dVix: diff(m.vix),
      };
    }
    if (!Array.isArray(m.dates) || !m.dates.length) return null;
    const ymd = typeof ts === 'string' ? ts : tsToYmd(ts);
    const i = leIndex(m.dates, ymd);
    if (i < 0) return null;
    if (Math.abs(ymdToEpoch(ymd) - ymdToEpoch(m.dates[i])) > 86400 * 10) return null;
    const prev = Math.max(0, i - 20);
    const diff = (arr) => (arr[i] != null && arr[prev] != null) ? +(arr[i] - arr[prev]).toFixed(2) : null;
    return {
      date: m.dates[i],
      us10y: m.us10y[i],
      dxy: m.dxy[i],
      vix: m.vix[i],
      d10y: diff(m.us10y),
      dDxy: diff(m.dxy),
      dVix: diff(m.vix),
    };
  }

  function rsAt(sym, ts, bars, barIdx, ctxData) {
    const spec = BENCH_MAP[sym];
    const data = ctxData || root.MARKET_CONTEXT;
    const bench = spec && data?.benchmarks?.[spec.key];
    if (!spec || !bench || !Array.isArray(bars) || barIdx == null || barIdx < 20) return null;
    const cur = bars[barIdx], prev = bars[barIdx - 20];
    if (!cur || !prev || !(prev.close > 0)) return null;
    let biNow, biPrev;
    if (bench.days && typeof bench.baseDay === 'number') {
      biNow = leIndexNum(bench.days, Math.floor(cur.time / 86400) - bench.baseDay);
      biPrev = leIndexNum(bench.days, Math.floor(prev.time / 86400) - bench.baseDay);
    } else {
      const yNow = tsToYmd(cur.time), yPrev = tsToYmd(prev.time);
      biNow = leIndex(bench.d, yNow);
      biPrev = leIndex(bench.d, yPrev);
    }
    if (biNow < 0 || biPrev < 0 || biNow <= biPrev) return null;
    const bNow = bench.c[biNow], bPrev = bench.c[biPrev];
    if (!(bNow > 0) || !(bPrev > 0)) return null;
    const symRet = (cur.close / prev.close - 1) * 100;
    const benchRet = (bNow / bPrev - 1) * 100;
    return {
      benchKey: spec.key,
      benchLabel: spec.label,
      excess20: +(symRet - benchRet).toFixed(1),
      symRet20: +symRet.toFixed(1),
      benchRet20: +benchRet.toFixed(1),
    };
  }

  // O(N) 单调队列预计算 252 根滚动高低点并 WeakMap 缓存: mousemove 悬停从 252 次循环降为 O(1) 查表!
  const _cycleCache = new WeakMap();
  function _ensureCycle52w(bars) {
    const src = (bars && bars._fullBars) || bars;
    let c = _cycleCache.get(src);
    if (c && c.len === src.length) return c;
    const n = src.length, w = 253; // [barIdx - 252 .. barIdx] 共 253 根
    const hiArr = new Float64Array(n), loArr = new Float64Array(n);
    const dqH = new Int32Array(n), dqL = new Int32Array(n);
    let hH = 0, tH = 0, hL = 0, tL = 0;
    for (let i = 0; i < n; i++) {
      const hi = src[i].high, lo = src[i].low;
      while (tH > hH && src[dqH[tH - 1]].high <= hi) tH--;
      dqH[tH++] = i;
      if (i >= w && dqH[hH] <= i - w) hH++;
      hiArr[i] = src[dqH[hH]].high;

      while (tL > hL && src[dqL[tL - 1]].low >= lo) tL--;
      dqL[tL++] = i;
      if (i >= w && dqL[hL] <= i - w) hL++;
      loArr[i] = src[dqL[hL]].low;
    }
    c = { len: n, hiArr, loArr };
    _cycleCache.set(src, c);
    return c;
  }

  function cycleAt(bars, barIdx) {
    if (!Array.isArray(bars) || barIdx == null || barIdx < 20 || barIdx >= bars.length) return null;
    const { hiArr, loArr } = _ensureCycle52w(bars);
    const hi = hiArr[barIdx], lo = loArr[barIdx];
    const close = bars[barIdx]?.close;
    if (!(hi > 0) || !(close > 0)) return null;
    const dd52w = +((close / hi - 1) * 100).toFixed(1);
    const pos52w = hi > lo ? Math.round(((close - lo) / (hi - lo)) * 100) : 50;
    let stage = '回调/震荡', tone = 'muted';
    if (dd52w >= -5) { stage = '新高区'; tone = 'up'; }
    else if (dd52w >= -15) { stage = '强势区'; tone = 'accent'; }
    else if (dd52w <= -30) { stage = '深熊区'; tone = 'down'; }
    return { dd52w, pos52w, hi52w: hi, lo52w: lo, stage, tone };
  }

  function isReportPublicOnDay(row, ymd) {
    // 盘后 (AMC) 财报在当日收盘后才公布，复盘当日收盘 K 线尚未公开，需严格 > 财报日才可见；
    // 盘前/盘中 (BMO) 或旧版无时段字段的记录按 <= 财报日可见。
    const timing = row[4];
    if (timing === 'AMC') return row[0] < ymd;
    return row[0] <= ymd;
  }

  const _earnEpochCache = new WeakMap();
  function _getEarningsIndex(list) {
    let idx = _earnEpochCache.get(list);
    if (idx && idx.len === list.length) return idx;
    const n = list.length;
    const dates = new Array(n);
    const epochs = new Float64Array(n);
    const amc = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const d = list[i][0];
      dates[i] = d;
      epochs[i] = ymdToEpoch(d);
      amc[i] = list[i][4] === 'AMC' ? 1 : 0;
    }
    idx = { len: n, dates, epochs, amc };
    _earnEpochCache.set(list, idx);
    return idx;
  }

  function earningsAt(sym, ts, ctxData) {
    const data = ctxData || root.MARKET_CONTEXT;
    const list = data?.earnings?.[sym];
    if (!Array.isArray(list) || !list.length || ts == null) return null;
    const idx = _getEarningsIndex(list);
    let curEpoch;
    if (typeof ts === 'number') {
      curEpoch = Math.floor(ts / 86400) * 86400;
    } else {
      curEpoch = ymdToEpoch(ts);
    }
    // Binary search last public report: row is public if (amc ? epoch < curEpoch : epoch <= curEpoch)
    let lo = 0, hi = list.length - 1, lastIdx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const e = idx.epochs[mid];
      const pub = idx.amc[mid] ? (e < curEpoch) : (e <= curEpoch);
      if (pub) { lastIdx = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    const last = lastIdx >= 0 ? list[lastIdx] : null;
    const next = (lastIdx + 1 < list.length) ? list[lastIdx + 1] : null;
    const daysSinceLast = last ? Math.round((curEpoch - idx.epochs[lastIdx]) / 86400) : null;
    const daysToNext = next ? Math.round((idx.epochs[lastIdx + 1] - curEpoch) / 86400) : null;
    const nextIsTonightAmc = !!(next && daysToNext === 0 && next[4] === 'AMC');
    return {
      last: last ? { date: last[0], surprise: last[1], reported: last[2], estimate: last[3], timing: last[4] || null, daysAgo: daysSinceLast } : null,
      next: next ? { date: next[0], daysTo: daysToNext, timing: next[4] || null } : null,
      upcomingWarn: (daysToNext != null && daysToNext > 0 && daysToNext <= 5) || nextIsTonightAmc,
      recentReport: last != null && daysSinceLast != null && daysSinceLast >= 0 && daysSinceLast <= 5 && last[1] != null,
    };
  }

  function snapshotFor(sym, ts, bars, barIdx, ctxData, opts) {
    const idx = barIdx != null ? barIdx : (Array.isArray(bars) ? bars.length - 1 : -1);
    const useTs = ts ?? (bars?.[idx]?.time ?? null);
    const skipMacro = !!(opts && opts.skipMacro);
    const skipRs = !!(opts && opts.skipRs);
    return {
      sym,
      tier: TIER_MAP[sym] || 'B',
      isCore: CORE_SET.has(sym),
      macro: skipMacro ? null : macroAt(useTs, ctxData),
      rs: skipRs ? null : rsAt(sym, useTs, bars, idx, ctxData),
      cycle: cycleAt(bars, idx),
      earnings: earningsAt(sym, useTs, ctxData),
    };
  }

  // ---- 浏览器交互层：主图精简状态带 (#ctxStrip) + 财报日图上标记 E+/E- ----
  let earnOverlayOn = true;
  try {
    const saved = localStorage.getItem(EARN_PREF_KEY);
    if (saved === '0') earnOverlayOn = false;
  } catch {}

  function isEarnOverlayOn() { return earnOverlayOn; }
  function setEarnOverlay(on) {
    earnOverlayOn = !!on;
    try { localStorage.setItem(EARN_PREF_KEY, earnOverlayOn ? '1' : '0'); } catch {}
    const btn = root.document?.querySelector('#overlayToggle button[data-ov="earn"]');
    if (btn) {
      btn.classList.toggle('active', earnOverlayOn);
      btn.setAttribute('aria-pressed', String(earnOverlayOn));
    }
    if (typeof candleSeries !== 'undefined' && typeof buildMarkers === 'function' && typeof activeView !== 'undefined') {
      candleSeries.setMarkers(buildMarkers(activeView));
    }
  }
  function toggleEarnOverlay() { setEarnOverlay(!earnOverlayOn); }

  const _earnIdxCache = new WeakMap();
  function _getEarnMarkerIndex(fullBars, list) {
    let byList = _earnIdxCache.get(fullBars);
    if (!byList) { byList = new WeakMap(); _earnIdxCache.set(fullBars, byList); }
    let indexed = byList.get(list);
    if (indexed && indexed.barLen === fullBars.length) return indexed;
    const minTs = fullBars[0].time;
    const maxTs = fullBars[fullBars.length - 1].time;
    const items = [];
    const used = new Set();
    for (const row of list) {
      const eTs = ymdToEpoch(row[0]);
      const isAmc = row[4] === 'AMC';
      const minShowTs = isAmc ? (eTs + 1) : eTs;
      if (minShowTs < minTs || minShowTs > maxTs) continue;
      let lo = 0, hi = fullBars.length - 1, hit = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (fullBars[mid].time >= minShowTs) { hit = mid; hi = mid - 1; }
        else lo = mid + 1;
      }
      if (hit < 0 || fullBars[hit].time - eTs > 86400 * 5) continue;
      const barT = fullBars[hit].time;
      if (used.has(barT)) continue;
      used.add(barT);
      const surp = row[1];
      const color = surp == null ? '#64748b' : (surp >= 0 ? '#089981' : '#f23645');
      const text = surp == null ? 'E' : (surp >= 0 ? 'E+' : 'E-');
      items.push({ barIdx: hit, marker: { time: barT, position: 'belowBar', color, shape: 'circle', text, size: 0.6 } });
    }
    indexed = { barLen: fullBars.length, items };
    byList.set(list, indexed);
    return indexed;
  }

  function earningsMarkers(v) {
    if (!earnOverlayOn) return [];
    if (typeof trLocked === 'function' && trLocked()) return [];
    if (typeof activeTF !== 'undefined' && activeTF !== '1D') return [];
    const sym = typeof currentSym !== 'undefined' ? currentSym : 'BTC';
    const list = root.MARKET_CONTEXT?.earnings?.[sym];
    if (!Array.isArray(list) || !list.length) return [];
    const vf = typeof visibleFrameInfo === 'function' ? visibleFrameInfo(v || 'raw') : null;
    const fullBars = vf ? vf.bars : (typeof candlesFor === 'function' ? candlesFor(v || 'raw') : []);
    const visLen = vf ? vf.len : fullBars.length;
    if (!visLen) return [];
    const winOff = typeof chartWinOffset === 'function' ? chartWinOffset() : 0;
    const winEndRaw = typeof chartWinEnd === 'function' ? chartWinEnd() : visLen;
    const maxIdx = (winEndRaw > winOff && winEndRaw <= visLen) ? winEndRaw : visLen;
    const { items } = _getEarnMarkerIndex(fullBars, list);
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.barIdx >= maxIdx) break;
      if (it.barIdx >= winOff) out.push(it.marker);
    }
    return out;
  }

  function arrowOf(delta, th) {
    if (delta == null) return '';
    if (delta >= th) return '↑';
    if (delta <= -th) return '↓';
    return '→';
  }

  function hasEarnings(sym) {
    const s = sym || (typeof currentSym !== 'undefined' ? currentSym : 'BTC');
    const list = root.MARKET_CONTEXT?.earnings?.[s];
    return Array.isArray(list) && list.length > 0;
  }

  let _earnBtnEl = null, _lastEarnBtnSig = null;
  function syncEarnButton() {
    const tfOk = typeof activeTF === 'undefined' || activeTF === '1D';
    const avail = hasEarnings() && tfOk;
    const sig = `${avail ? 1 : 0}|${earnOverlayOn ? 1 : 0}`;
    if (_earnBtnEl && _earnBtnEl.isConnected && _lastEarnBtnSig === sig) return;
    const btn = (_earnBtnEl && _earnBtnEl.isConnected) ? _earnBtnEl
      : (_earnBtnEl = root.document?.querySelector('#overlayToggle button[data-ov="earn"]') || null);
    if (!btn) return;
    _lastEarnBtnSig = sig;
    btn.hidden = !avail;
    btn.classList.toggle('active', earnOverlayOn);
    btn.setAttribute('aria-pressed', String(earnOverlayOn));
  }

  const _dailyObjCache = new WeakMap();
  function _getCachedDailyObjBars(dailyLv) {
    if (!dailyLv) return null;
    if (dailyLv._kbin && typeof dailyLv._getAllObjBars === 'function') {
      let cached = _dailyObjCache.get(dailyLv._kbin);
      if (!cached) { cached = dailyLv._getAllObjBars(); _dailyObjCache.set(dailyLv._kbin, cached); }
      return cached;
    }
    const raw = dailyLv.candles;
    if (!Array.isArray(raw) || !raw.length) return null;
    let cached = _dailyObjCache.get(raw);
    if (!cached) {
      cached = new Array(raw.length);
      for (let i = 0; i < raw.length; i++) {
        const c = raw[i];
        cached[i] = { time: c[0], open: c[1], high: c[2], low: c[3], close: c[4] };
      }
      _dailyObjCache.set(raw, cached);
    }
    return cached;
  }

  function renderStrip(hoverTs) {
    const el = root.document?.getElementById('ctxStrip');
    if (!el) return;
    syncEarnButton();
    if (typeof candlesFor !== 'function' && typeof visibleFrameInfo !== 'function') { el.innerHTML = ''; return; }
    const v = typeof activeView !== 'undefined' ? activeView : 'raw';
    const vf = typeof visibleFrameInfo === 'function' ? visibleFrameInfo(v) : null;
    const cs = vf ? vf.bars : candlesFor(v);
    const len = vf ? vf.len : cs.length;
    if (!len) { el._lastCtxHtml = ''; el.innerHTML = ''; return; }
    const locked = typeof trLocked === 'function' && trLocked();
    const sym = typeof currentSym !== 'undefined' ? currentSym : 'BTC';
    let idx = len - 1;
    if (hoverTs != null && typeof idxMap !== 'undefined' && idxMap[hoverTs] != null) {
      idx = Math.min(len - 1, idxMap[hoverTs]);
    }
    const bar = cs[idx];
    if (!bar) { el._lastCtxHtml = ''; el.innerHTML = ''; return; }
    let snapBars = cs, snapIdx = idx, snapTs = bar.time;
    if (typeof activeTF !== 'undefined' && activeTF === '1W' && typeof DATA !== 'undefined' && DATA.levels?.['1D']) {
      const cutoff = typeof barAvailTs === 'function' ? barAvailTs(bar.time, '1W') : bar.time;
      const cap = (typeof inReplay === 'function' && inReplay() && replayT != null) ? Math.min(cutoff, replayT) : cutoff;
      const daily = _getCachedDailyObjBars(DATA.levels['1D']);
      if (daily && daily.length) {
        let lo = 0, hi = daily.length - 1, pos = -1;
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1;
          if (daily[mid].time <= cap) { pos = mid; lo = mid + 1; } else hi = mid - 1;
        }
        if (pos >= 0) { snapBars = daily; snapIdx = pos; snapTs = daily[pos].time; }
      }
    }
    const snap = snapshotFor(sym, snapTs, snapBars, snapIdx, null, { skipMacro: locked, skipRs: locked });
    const pills = [];

    if (!locked && snap.macro) {
      const m = snap.macro;
      if (m.us10y != null) {
        const arr = arrowOf(m.d10y, 0.18);
        const cls = arr === '↑' ? 'tone-warn' : arr === '↓' ? 'tone-up' : 'tone-muted';
        const tip = `10年期美债收益率 (${m.date})：${m.us10y}%` + (m.d10y != null ? `（20日 ${m.d10y >= 0 ? '+' : ''}${m.d10y}%）。利率上行压制成长股估值，下行利好风险资产。` : '');
        pills.push(`<button type="button" class="ctx-pill ${cls}" data-ctx-head="10年期美债收益率 (10Y)" data-ctx-desc="${tip}" title="${tip}">10Y <b>${m.us10y.toFixed(2)}%</b>${arr}</button>`);
      }
      if (m.dxy != null) {
        const arr = arrowOf(m.dDxy, 1.5);
        const cls = arr === '↑' ? 'tone-warn' : arr === '↓' ? 'tone-up' : 'tone-muted';
        const tip = `美元指数 DXY (${m.date})：${m.dxy}` + (m.dDxy != null ? `（20日 ${m.dDxy >= 0 ? '+' : ''}${m.dDxy}）。美元走强通常收紧全球流动性，走弱利好加密与黄金。` : '');
        pills.push(`<button type="button" class="ctx-pill ${cls}" data-ctx-head="美元指数 (DXY)" data-ctx-desc="${tip}" title="${tip}">DXY <b>${m.dxy.toFixed(1)}</b>${arr}</button>`);
      }
      if (m.vix != null) {
        const cls = m.vix >= 28 ? 'tone-down' : m.vix >= 20 ? 'tone-warn' : m.vix < 15 ? 'tone-up' : 'tone-muted';
        const tip = `VIX 恐慌指数 (${m.date})：${m.vix}` + (m.dVix != null ? `（20日 ${m.dVix >= 0 ? '+' : ''}${m.dVix}）。<15 偏平静，≥20 波动放大，≥28 恐慌区。` : '');
        pills.push(`<button type="button" class="ctx-pill ${cls}" data-ctx-head="标普恐慌指数 (VIX)" data-ctx-desc="${tip}" title="${tip}">VIX <b>${m.vix.toFixed(1)}</b></button>`);
      }
    }

    if (!locked && snap.rs) {
      const r = snap.rs;
      const cls = r.excess20 >= 2 ? 'tone-up' : r.excess20 <= -2 ? 'tone-down' : 'tone-muted';
      const tip = `近 20 交易日相对强弱：本标的 ${r.symRet20 >= 0 ? '+' : ''}${r.symRet20}% vs 基准 ${r.benchLabel} ${r.benchRet20 >= 0 ? '+' : ''}${r.benchRet20}%（超额 ${r.excess20 >= 0 ? '+' : ''}${r.excess20}%）。正值说明强于大盘。`;
      pills.push(`<button type="button" class="ctx-pill ${cls}" data-ctx-head="20日相对强弱 (RS/${r.benchLabel})" data-ctx-desc="${tip}" title="${tip}">RS/${r.benchLabel} <b>${r.excess20 >= 0 ? '+' : ''}${r.excess20}%</b></button>`);
    }

    if (snap.cycle) {
      const c = snap.cycle;
      const tip = `过去 52 周高点 ${c.hi52w.toPrecision(5)} / 低点 ${c.lo52w.toPrecision(5)}，当前距高点 ${c.dd52w}%（位于区间 ${c.pos52w}% 分位 · ${c.stage}）。`;
      pills.push(`<button type="button" class="ctx-pill tone-${c.tone}" data-ctx-head="52周周期水位 (${c.stage})" data-ctx-desc="${tip}" title="${tip}">52W <b>${c.dd52w}%</b> · ${c.stage}</button>`);
    }

    if (snap.earnings && (typeof activeTF === 'undefined' || activeTF === '1D' || snapBars !== cs)) {
      const e = snap.earnings;
      if (locked) {
        // 盲测模式只做防雷预警，绝不泄露具体日期或财报数字
        if (e.upcomingWarn) {
          const tip = '盲测防雷提醒：未来 5 个自然日内将公布财报，留意隔夜跳空风险（盲测隐藏具体日期）。';
          pills.push(`<button type="button" class="ctx-pill tone-warn" data-ctx-head="财报防雷提醒" data-ctx-desc="${tip}" title="${tip}">⚠ 临近财报</button>`);
        }
      } else {
        if (e.recentReport) {
          const s = e.last.surprise;
          const beat = s >= 0;
          const epsInfo = e.last.reported != null && e.last.estimate != null ? `（实际 EPS ${e.last.reported} / 预期 ${e.last.estimate}）` : '';
          const tip = `最近财报日 ${e.last.date}${epsInfo}，业绩${beat ? '超预期' : '不及预期'} ${beat ? '+' : ''}${s}%。`;
          pills.push(`<button type="button" class="ctx-pill ${beat ? 'tone-up' : 'tone-down'}" data-ctx-head="财报业绩 (${beat ? '超预期' : '不及预期'})" data-ctx-desc="${tip}" title="${tip}">E ${beat ? 'Beat' : 'Miss'} <b>${beat ? '+' : ''}${s}%</b></button>`);
        } else if (e.upcomingWarn) {
          const tonight = e.next.daysTo === 0 && e.next.timing === 'AMC';
          const tip = tonight
            ? `今日 (${e.next.date}) 盘后将公布财报，收盘前结果尚未公开，注意隔夜跳空风险。`
            : `下次财报日期 ${e.next.date}（距今 ${e.next.daysTo} 天），注意财报前降仓或防范隔夜跳空。`;
          pills.push(`<button type="button" class="ctx-pill tone-warn" data-ctx-head="临近财报日" data-ctx-desc="${tip}" title="${tip}">⚠ ${tonight ? '今晚盘后财报' : `距财报 <b>${e.next.daysTo}天</b>`}</button>`);
        }
      }
    }

    const html = pills.join('');
    if (el._lastCtxHtml === html && el.hidden === (pills.length === 0)) return;
    if (typeof root.closeCtxTip === 'function') root.closeCtxTip();
    el._lastCtxHtml = html;
    el.innerHTML = html;
    el.hidden = pills.length === 0;
  }

  function setupContextStrip() {
    if (!root.document) return;
    syncEarnButton();
    renderStrip(null);
  }

  const api = {
    TIER_MAP,
    CORE_SYMBOLS,
    isCore: sym => CORE_SET.has(sym),
    tierOf: sym => TIER_MAP[sym] || 'B',
    hasEarnings,
    syncEarnButton,
    tsToYmd,
    macroAt,
    rsAt,
    cycleAt,
    earningsAt,
    snapshotFor,
    earningsMarkers,
    isEarnOverlayOn,
    setEarnOverlay,
    toggleEarnOverlay,
    render: renderStrip,
    setup: setupContextStrip,
  };

  root.MarketContext = api;
  if (typeof module !== 'undefined') module.exports = api;
  if (root.document) {
    if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', setupContextStrip, { once: true });
    else setupContextStrip();
  }
})(typeof window !== 'undefined' ? window : globalThis);
