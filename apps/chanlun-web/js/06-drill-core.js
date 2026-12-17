// js/06-drill-core.js — 1D 练习模式小周期下钻（4H / 1H / 15m）纯逻辑与零后端按需拉取核心
// 设计原则:
//   1) 严格因果（零未来函数）: 仅暴露 bar.time + 900 <= cursorEndSec 的 15m 数据；
//      1H / 4H 的未来区间完全由已揭示 15m 实时聚合（含未收盘 forming 柱）。
//   2) 单源按需拉取: 优先 data-api.binance.vision (CORS *, 1000 根/次 ≈ 10.4 天 15m),
//      失败回退 www.okx.com 永续合约公开历史 K 线；绝不预装全量小周期到静态仓库。
//   3) 零 DOM 依赖 UMD: 供浏览器 feat-drill.bundle.js 与 Node.js 单元测试共用。
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.DrillCore = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const DAY_SEC = 86400;
  const M15_SEC = 900;
  const H1_SEC = 3600;
  const H4_SEC = 14400;
  const TIMEFRAMES = ['4H', '1H', '15m'];
  const TF_SEC = { '15m': M15_SEC, '1H': H1_SEC, '4H': H4_SEC };

  // 首批仅支持高流动三大加密现货/永续品种（UTC 00:00 对齐，零隔夜跳空）
  const SUPPORTED_SYMBOLS = {
    BTC: { sym: 'BTC', binance: 'BTCUSDT', okx: 'BTC-USDT-SWAP', inceptionSec: Date.UTC(2017, 7, 17) / 1000 },
    ETH: { sym: 'ETH', binance: 'ETHUSDT', okx: 'ETH-USDT-SWAP', inceptionSec: Date.UTC(2017, 7, 17) / 1000 },
    SOL: { sym: 'SOL', binance: 'SOLUSDT', okx: 'SOL-USDT-SWAP', inceptionSec: Date.UTC(2020, 7, 11) / 1000 },
  };
  const SUPPORTED_LIST = Object.keys(SUPPORTED_SYMBOLS);
  const MIN_BG_DAYS = 2;    // 允许下钻的最小历史背景（至少 2 天）
  const PICK_BG_DAYS = 25;  // 「仅可下钻区间」随机抽起点时预留的 4H MA120 背景
  const INIT_M15_BG_DAYS = 6;   // D-6 .. D0 共 7 天已知背景 (672 根 15m / 168 根 1H)
  const INIT_M15_FWD_DAYS = 3;  // D+1 .. D+3 共 3 天待步进 (288 根 15m)，合计 960 <= 1000 仅需 1 次请求
  const EXTEND_M15_DAYS = 10;   // 向后续载 10 天 (960 根 15m <= 1000)
  const INIT_H4_BG_DAYS = 30;   // D-30 .. D0 共 31 天 4H 背景 (186 根 <= 1000)，满足 MA120
  const MAX_CACHE_BARS = 14000;

  const _barCache = new Map(); // key: `${sym}|${interval}` -> sorted bar[]

  function normSym(sym) {
    return String(sym || '').trim().toUpperCase().replace(/(USDT|USDC|BUSD|USD|-USD|-USDT-SWAP)$/i, '');
  }

  function getSymbolMeta(sym) {
    return SUPPORTED_SYMBOLS[normSym(sym)] || null;
  }

  function dayOpenOf(tsSec) {
    const n = Number(tsSec);
    if (!Number.isFinite(n)) return 0;
    return Math.floor(n / DAY_SEC) * DAY_SEC;
  }

  // 检查当前练习状态是否支持下钻（reason 不含具体品种名或年份，防止盲测泄题）
  function canDrill({ sym, tf = '1D', dayOpenSec, isCaseDataset = false, researchMode = false, remainSteps = 1 }) {
    if (isCaseDataset) return { ok: false, reason: 'case_dataset' };
    if (researchMode) return { ok: false, reason: 'research_mode' };
    if (String(tf).toUpperCase() !== '1D') return { ok: false, reason: 'unsupported_tf' };
    const meta = getSymbolMeta(sym);
    if (!meta) return { ok: false, reason: 'unsupported_sym' };
    if (!(Number(remainSteps) >= 1)) return { ok: false, reason: 'no_future' };
    const d0 = dayOpenOf(dayOpenSec);
    if (d0 < meta.inceptionSec + MIN_BG_DAYS * DAY_SEC) return { ok: false, reason: 'before_inception' };
    return { ok: true, reason: '', meta };
  }

  function mergeBars(a, b) {
    const map = new Map();
    for (const src of [a, b]) {
      if (!Array.isArray(src)) continue;
      for (const bar of src) {
        if (!bar || !Number.isFinite(bar.time)) continue;
        map.set(bar.time, bar);
      }
    }
    const out = [...map.values()].sort((x, y) => x.time - y.time);
    return out.length > MAX_CACHE_BARS ? out.slice(out.length - MAX_CACHE_BARS) : out;
  }

  function parseBinanceRows(rows, stepSec) {
    const out = [];
    if (!Array.isArray(rows)) return out;
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 6) continue;
      const time = Math.floor(Number(r[0]) / 1000);
      const open = Number(r[1]);
      const high = Number(r[2]);
      const low = Number(r[3]);
      const close = Number(r[4]);
      const volume = Number(r[5]) || 0;
      if (!Number.isFinite(time) || !Number.isFinite(open) || !Number.isFinite(close) || open <= 0 || close <= 0) continue;
      if (stepSec && time % stepSec !== 0) continue;
      out.push({
        time,
        open,
        high: Math.max(open, close, Number.isFinite(high) ? high : open),
        low: Math.min(open, close, Number.isFinite(low) ? low : open),
        close,
        volume: Math.max(0, volume),
      });
    }
    return mergeBars([], out);
  }

  function parseOkxRows(rows, stepSec) {
    const out = [];
    if (!Array.isArray(rows)) return out;
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 6) continue;
      const time = Math.floor(Number(r[0]) / 1000);
      const open = Number(r[1]);
      const high = Number(r[2]);
      const low = Number(r[3]);
      const close = Number(r[4]);
      const volume = Number(r[5]) || 0;
      if (!Number.isFinite(time) || !Number.isFinite(open) || !Number.isFinite(close) || open <= 0 || close <= 0) continue;
      if (stepSec && time % stepSec !== 0) continue;
      out.push({
        time,
        open,
        high: Math.max(open, close, Number.isFinite(high) ? high : open),
        low: Math.min(open, close, Number.isFinite(low) ? low : open),
        close,
        volume: Math.max(0, volume),
      });
    }
    return mergeBars([], out);
  }

  function cacheCovers(bars, startSec, endExclSec, stepSec) {
    if (!Array.isArray(bars) || !bars.length) return false;
    const needFirst = Math.ceil(startSec / stepSec) * stepSec;
    const needLast = Math.floor((endExclSec - stepSec) / stepSec) * stepSec;
    if (needLast < needFirst) return true;
    if (bars[0].time > needFirst + stepSec * 4) return false;
    if (bars[bars.length - 1].time < needLast - stepSec * 2) return false;
    // 确保区间内没有超大连续缺口（如两次不连续缓存拼接）
    let prev = null;
    for (let i = 0; i < bars.length; i++) {
      const t = bars[i].time;
      if (t < needFirst - stepSec) continue;
      if (t > needLast + stepSec) break;
      if (prev != null && t - prev > Math.max(stepSec * 24, 12 * H1_SEC)) return false;
      prev = t;
    }
    return prev != null;
  }

  async function fetchKlinesRange(sym, interval, startSec, endExclSec, opts = {}) {
    const meta = getSymbolMeta(sym);
    if (!meta) throw new Error('当前品种暂不支持小周期下钻');
    const stepSec = interval === '4h' ? H4_SEC : M15_SEC;
    const s0 = Math.max(meta.inceptionSec, Math.floor(startSec / stepSec) * stepSec);
    const e0 = Math.floor(endExclSec / stepSec) * stepSec;
    if (e0 <= s0) return { bars: [], source: 'empty' };

    const cacheKey = `${meta.sym}|${interval}`;
    const useCache = opts.useCache !== false;
    if (useCache) {
      const cached = _barCache.get(cacheKey);
      if (cacheCovers(cached, s0, e0, stepSec)) {
        return { bars: cached.filter(b => b.time >= s0 && b.time < e0), source: 'cache' };
      }
    }

    const fetchFn = opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    if (!fetchFn) throw new Error('当前环境不支持在线行情请求');
    const maxPages = Math.max(1, Math.min(8, Number(opts.maxPages) || 4));
    const endInclMs = (e0 - stepSec) * 1000;

    // 1) 主源: 币安公开数据站（原生 CORS *）
    try {
      const raw = [];
      let cursorMs = s0 * 1000;
      for (let page = 0; page < maxPages && cursorMs <= endInclMs; page++) {
        const url = `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(meta.binance)}&interval=${interval}&startTime=${cursorMs}&endTime=${endInclMs}&limit=1000`;
        const res = await fetchFn(url, opts.signal ? { signal: opts.signal } : undefined);
        if (!res.ok) break;
        const chunk = await res.json();
        if (!Array.isArray(chunk) || !chunk.length) break;
        raw.push(...chunk);
        const lastMs = Number(chunk[chunk.length - 1][0]);
        if (!Number.isFinite(lastMs) || lastMs <= cursorMs || chunk.length < 1000) break;
        cursorMs = lastMs + stepSec * 1000;
      }
      const parsed = parseBinanceRows(raw, stepSec).filter(b => b.time >= s0 && b.time < e0);
      if (parsed.length) {
        if (useCache) _barCache.set(cacheKey, mergeBars(_barCache.get(cacheKey), parsed));
        return { bars: parsed, source: `binance-${interval}` };
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
    }

    // 2) 备源: OKX 永续公开历史接口（原生 CORS）
    const okxBar = interval === '4h' ? '4H' : '15m';
    const okxMaxPages = Math.min(18, Math.ceil((e0 - s0) / (stepSec * 100)) + 2);
    try {
      const raw = [];
      let afterMs = e0 * 1000;
      const minMs = s0 * 1000;
      for (let page = 0; page < okxMaxPages && afterMs > minMs; page++) {
        const url = `https://www.okx.com/api/v5/market/history-candles?instId=${encodeURIComponent(meta.okx)}&bar=${okxBar}&after=${afterMs}&limit=100`;
        const res = await fetchFn(url, opts.signal ? { signal: opts.signal } : undefined);
        if (!res.ok) break;
        const json = await res.json();
        const chunk = Array.isArray(json?.data) ? json.data : [];
        if (!chunk.length) break;
        raw.push(...chunk);
        const oldestMs = Number(chunk[chunk.length - 1][0]);
        if (!Number.isFinite(oldestMs) || oldestMs >= afterMs || oldestMs <= minMs) break;
        afterMs = oldestMs;
      }
      const parsed = parseOkxRows(raw, stepSec).filter(b => b.time >= s0 && b.time < e0);
      if (parsed.length) {
        if (useCache) _barCache.set(cacheKey, mergeBars(_barCache.get(cacheKey), parsed));
        return { bars: parsed, source: `okx-${interval}` };
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
    }

    throw new Error('拉取小周期公开行情失败，请检查网络或稍后重试');
  }

  function checkBasis(bars15m, baseDayEnd, refDayClose) {
    const ref = Number(refDayClose);
    if (!Number.isFinite(ref) || ref <= 0 || !Array.isArray(bars15m) || !bars15m.length) {
      return { ok: true, pct: 0 };
    }
    let last = null;
    for (let i = bars15m.length - 1; i >= 0; i--) {
      if (bars15m[i].time + M15_SEC <= baseDayEnd) { last = bars15m[i]; break; }
    }
    if (!last) return { ok: true, pct: 0 };
    const pct = ((last.close - ref) / ref) * 100;
    return { ok: Math.abs(pct) <= 15, pct };
  }

  async function loadInitialWindow(sym, dayOpenSec, opts = {}) {
    const meta = getSymbolMeta(sym);
    if (!meta) throw new Error('当前品种暂不支持小周期下钻');
    const d0 = dayOpenOf(dayOpenSec);
    const baseDayEnd = d0 + DAY_SEC;
    const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
    const cappedNow = dayOpenOf(nowSec);
    const maxEndSec = Math.min(
      Number.isFinite(opts.maxDayEndSec) ? opts.maxDayEndSec : Infinity,
      cappedNow
    );
    if (maxEndSec <= baseDayEnd) {
      throw new Error('当前日期之后暂无可推进的未来 15m 行情');
    }

    const m15Start = Math.max(meta.inceptionSec, d0 - INIT_M15_BG_DAYS * DAY_SEC);
    const m15End = Math.min(maxEndSec, baseDayEnd + INIT_M15_FWD_DAYS * DAY_SEC);
    const h4Start = Math.max(meta.inceptionSec, d0 - INIT_H4_BG_DAYS * DAY_SEC);
    const h4End = baseDayEnd;

    const [r15, r4h] = await Promise.all([
      fetchKlinesRange(meta.sym, '15m', m15Start, m15End, opts),
      fetchKlinesRange(meta.sym, '4h', h4Start, h4End, opts).catch(() => ({ bars: [], source: 'fallback' })),
    ]);

    const fwdCount = r15.bars.filter(b => b.time >= baseDayEnd && b.time + M15_SEC <= maxEndSec).length;
    if (fwdCount < 1) {
      throw new Error('该时段未获取到后续 15m K 线，暂无法下钻');
    }
    const basis = checkBasis(r15.bars, baseDayEnd, opts.refDayClose);
    if (!basis.ok) {
      throw new Error('小周期行情与当前日线价格偏差过大，已中止下钻以防误判');
    }

    const lastEnd = r15.bars[r15.bars.length - 1].time + M15_SEC;
    return {
      sym: meta.sym,
      baseDayOpen: d0,
      baseDayEnd,
      cursorEndSec: baseDayEnd,
      maxEndSec,
      loadedEndSec: Math.min(maxEndSec, lastEnd),
      bars15m: r15.bars,
      bars4hBg: r4h.bars,
      source: r15.source,
      basisPct: basis.pct,
    };
  }

  async function extendForward(state, opts = {}) {
    if (!state || state.loadedEndSec >= state.maxEndSec) return { added: 0, state };
    const startSec = Math.max(state.baseDayEnd, state.loadedEndSec);
    const wantEnd = Number.isFinite(opts.untilSec)
      ? Math.min(state.maxEndSec, opts.untilSec)
      : Math.min(state.maxEndSec, startSec + EXTEND_M15_DAYS * DAY_SEC);
    if (wantEnd <= startSec) return { added: 0, state };
    const res = await fetchKlinesRange(state.sym, '15m', startSec, wantEnd, opts);
    if (!res.bars.length) {
      state.loadedEndSec = wantEnd;
      return { added: 0, state };
    }
    const before = state.bars15m.length;
    state.bars15m = mergeBars(state.bars15m, res.bars);
    const lastEnd = state.bars15m[state.bars15m.length - 1].time + M15_SEC;
    state.loadedEndSec = Math.min(state.maxEndSec, Math.max(wantEnd, lastEnd));
    return { added: state.bars15m.length - before, state };
  }

  function aggregateBars(bars15m, bucketSec, cursorEndSec) {
    if (!Array.isArray(bars15m) || !bars15m.length) return [];
    const out = [];
    let cur = null;
    for (let i = 0; i < bars15m.length; i++) {
      const b = bars15m[i];
      if (b.time + M15_SEC > cursorEndSec) break;
      const bk = Math.floor(b.time / bucketSec) * bucketSec;
      if (!cur || cur.time !== bk) {
        if (cur) out.push(cur);
        cur = {
          time: bk,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          volume: b.volume || 0,
          forming: bk + bucketSec > cursorEndSec,
        };
      } else {
        if (b.high > cur.high) cur.high = b.high;
        if (b.low < cur.low) cur.low = b.low;
        cur.close = b.close;
        cur.volume += b.volume || 0;
        cur.forming = bk + bucketSec > cursorEndSec;
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  // 严格因果构造当前可见序列（不读取 cursorEndSec 之后的任何 K 线）
  function buildVisibleSeries({ bars15m, bars4hBg = [], baseDayEnd, cursorEndSec, tf }) {
    const revealed15m = [];
    if (Array.isArray(bars15m)) {
      for (let i = 0; i < bars15m.length; i++) {
        const b = bars15m[i];
        if (b.time + M15_SEC > cursorEndSec) break;
        revealed15m.push(b);
      }
    }
    if (tf === '15m') {
      return revealed15m.map(b => ({ ...b, forming: false }));
    }
    if (tf === '1H') {
      return aggregateBars(revealed15m, H1_SEC, cursorEndSec);
    }
    if (tf === '4H') {
      const splitSec = Math.min(Number.isFinite(baseDayEnd) ? baseDayEnd : cursorEndSec, cursorEndSec);
      const bg = [];
      if (Array.isArray(bars4hBg)) {
        for (let i = 0; i < bars4hBg.length; i++) {
          const b = bars4hBg[i];
          if (b.time + H4_SEC > splitSec) break;
          bg.push({ ...b, forming: false });
        }
      }
      if (!bg.length) return aggregateBars(revealed15m, H4_SEC, cursorEndSec);
      const fwdStart = bg[bg.length - 1].time + H4_SEC;
      const fwd15 = revealed15m.filter(b => b.time >= fwdStart);
      const fwd = aggregateBars(fwd15, H4_SEC, cursorEndSec);
      return bg.concat(fwd);
    }
    return [];
  }

  function latestRevealedBar(bars15m, cursorEndSec) {
    if (!Array.isArray(bars15m)) return null;
    for (let i = bars15m.length - 1; i >= 0; i--) {
      if (bars15m[i].time + M15_SEC <= cursorEndSec) return bars15m[i];
    }
    return null;
  }

  // 计算下一根目标游标（若当前停在 1H/4H 未收盘柱中间，则先补齐当前柱）
  function nextCursorEnd(cursorEndSec, tf, maxEndSec) {
    const step = TF_SEC[tf] || M15_SEC;
    const rem = ((cursorEndSec % step) + step) % step;
    const next = rem === 0 ? cursorEndSec + step : cursorEndSec + (step - rem);
    return Math.min(Number.isFinite(maxEndSec) ? maxEndSec : next, next);
  }

  function nextDayEnd(cursorEndSec, maxEndSec) {
    const rem = ((cursorEndSec % DAY_SEC) + DAY_SEC) % DAY_SEC;
    const next = rem === 0 ? cursorEndSec + DAY_SEC : cursorEndSec + (DAY_SEC - rem);
    return Math.min(Number.isFinite(maxEndSec) ? maxEndSec : next, next);
  }

  function sliceBarsBetween(bars15m, fromEndSec, toEndSec) {
    const out = [];
    if (!Array.isArray(bars15m) || toEndSec <= fromEndSec) return out;
    for (let i = 0; i < bars15m.length; i++) {
      const b = bars15m[i];
      if (b.time < fromEndSec) continue;
      if (b.time + M15_SEC > toEndSec) break;
      out.push(b);
    }
    return out;
  }

  // 单根 15m 止损 / 单笔爆仓与 maxR/minR 判定（复用主站跳空按开盘成交口径）
  function evaluateBarRisk(pos, bar, pnlOfFn, marginFn) {
    if (!pos || !bar) return { triggered: false };
    const barEnd = bar.time + M15_SEC;
    if (pos.exactEntryEnd != null && bar.time < pos.exactEntryEnd) {
      return { triggered: false };
    }
    if (pos.drillSettledUntil != null && barEnd <= pos.drillSettledUntil) {
      return { triggered: false };
    }
    const long = pos.side === '多';
    const margin = marginFn(pos);
    const r0 = Number(pos.r0);
    let maxR = pos.maxR ?? null;
    let minR = pos.minR ?? null;
    if (Number.isFinite(r0) && r0 > 0) {
      const bestPx = long ? bar.high : bar.low;
      const worstPx = long ? bar.low : bar.high;
      const rHi = pnlOfFn(pos, bestPx) / r0;
      const rLo = pnlOfFn(pos, worstPx) / r0;
      if (Number.isFinite(rHi) && (maxR == null || rHi > maxR)) maxR = rHi;
      if (Number.isFinite(rLo) && (minR == null || rLo < minR)) minR = rLo;
    }
    const hitStop = pos.stop != null && (long ? bar.low <= pos.stop : bar.high >= pos.stop);
    const worst = long ? bar.low : bar.high;
    const liq = pnlOfFn(pos, worst) <= -margin;
    if (!hitStop && !liq) {
      return { triggered: false, maxR, minR };
    }
    const stopPx = hitStop ? (long ? Math.min(bar.open, pos.stop) : Math.max(bar.open, pos.stop)) : null;
    const stopFirst = hitStop && pnlOfFn(pos, stopPx) > -margin;
    const execPx = stopFirst ? stopPx : (hitStop ? stopPx : worst);
    const pnl = Math.max(stopFirst ? pnlOfFn(pos, execPx) : -margin, -margin);
    return {
      triggered: true,
      reason: stopFirst ? '触发止损' : '单笔爆仓',
      execPx,
      pnl,
      maxR,
      minR,
      barTime: bar.time,
      barEnd,
    };
  }

  function computeReturnPlan(initialCursorEndSec, cursorEndSec) {
    if (cursorEndSec <= initialCursorEndSec) {
      return { daysAdvanced: 0, targetDayEnd: initialCursorEndSec, needFinishPartialDay: false, remainM15: 0 };
    }
    const rem = ((cursorEndSec % DAY_SEC) + DAY_SEC) % DAY_SEC;
    const targetDayEnd = rem === 0 ? cursorEndSec : cursorEndSec + (DAY_SEC - rem);
    const daysAdvanced = Math.round((targetDayEnd - initialCursorEndSec) / DAY_SEC);
    return {
      daysAdvanced,
      targetDayEnd,
      needFinishPartialDay: targetDayEnd > cursorEndSec,
      remainM15: Math.max(0, Math.round((targetDayEnd - cursorEndSec) / M15_SEC)),
    };
  }

  const p2 = n => (n < 10 ? '0' + n : '' + n);

  function formatBlindLabel(tsSec, baseDayOpenSec, compact = false) {
    const dayDelta = Math.floor((tsSec - baseDayOpenSec) / DAY_SEC);
    const d = new Date(tsSec * 1000);
    const hh = p2(d.getUTCHours());
    const mm = p2(d.getUTCMinutes());
    const dayStr = dayDelta === 0 ? 'D0' : (dayDelta > 0 ? `D+${dayDelta}` : `D${dayDelta}`);
    if (compact && hh === '00' && mm === '00') return dayStr;
    return `${dayStr} ${hh}:${mm}`;
  }

  function formatCursorStatus(cursorEndSec, baseDayOpenSec, baseDayEndSec) {
    if (cursorEndSec <= baseDayEndSec) return 'D0 收盘基准（未推进）';
    const rem = ((cursorEndSec % DAY_SEC) + DAY_SEC) % DAY_SEC;
    if (rem === 0) {
      const d = Math.round((cursorEndSec - baseDayEndSec) / DAY_SEC);
      return `D+${d} 收盘 (24:00)`;
    }
    return formatBlindLabel(cursorEndSec, baseDayOpenSec, false);
  }

  function computeSma(bars, period) {
    if (!Array.isArray(bars) || bars.length < period || period < 1) return [];
    const out = [];
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      sum += bars[i].close;
      if (i >= period) sum -= bars[i - period].close;
      if (i >= period - 1) out.push({ time: bars[i].time, value: sum / period });
    }
    return out;
  }

  function estimateFriction(notional, r0, oneWayRate = 0.0005) {
    const n = Number(notional);
    if (!Number.isFinite(n) || n <= 0) return { costU: 0, costR: null, high: false };
    const costU = n * oneWayRate * 2;
    const r = Number(r0);
    const costR = Number.isFinite(r) && r > 0 ? costU / r : null;
    return { costU, costR, high: costR != null && costR >= 0.15 };
  }

  function clearCache() { _barCache.clear(); }

  return {
    DAY_SEC,
    M15_SEC,
    H1_SEC,
    H4_SEC,
    TIMEFRAMES,
    TF_SEC,
    SUPPORTED_SYMBOLS,
    SUPPORTED_LIST,
    MIN_BG_DAYS,
    PICK_BG_DAYS,
    INIT_M15_BG_DAYS,
    INIT_M15_FWD_DAYS,
    EXTEND_M15_DAYS,
    INIT_H4_BG_DAYS,
    normSym,
    getSymbolMeta,
    dayOpenOf,
    canDrill,
    mergeBars,
    parseBinanceRows,
    parseOkxRows,
    fetchKlinesRange,
    checkBasis,
    loadInitialWindow,
    extendForward,
    aggregateBars,
    buildVisibleSeries,
    latestRevealedBar,
    nextCursorEnd,
    nextDayEnd,
    sliceBarsBetween,
    evaluateBarRisk,
    computeReturnPlan,
    formatBlindLabel,
    formatCursorStatus,
    computeSma,
    estimateFriction,
    clearCache,
  };
});
