// js/31-crypto-drill-core.js — 加密货币专属复盘与多币联动练习核心引擎 (4H / 1H / 15m · 零 DOM 依赖 UMD)
// 核心职责:
//   1) BTC / ETH / SOL 多源公开 K 线拉取 (data-api.binance.vision 主源 + OKX 永续自动回退)
//   2) 多品种时间戳严格交集对齐与交易所停机缺口审计 (alignMultiSymbolSeries)
//   3) 两阶段智能出题器 (年代范围 + 1D 宏观区段过滤 + 1000 根块内专项/强弱分化滑窗评分)
//   4) 严格零未来函数因果帧构建 (K线 / MA / MACD / ATR / 相对强弱 RS / 1D 实时因果合成背景)
//   5) 多品种并发虚拟交易引擎 (共享资金池、多币同时持仓、三档因果止损、浮盈加仓、保守盘中撮合、PracticeStore 兼容归档)
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CryptoDrillCore = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const M15_SEC = 900;
  const H1_SEC = 3600;
  const H4_SEC = 14400;
  const DAY_SEC = 86400;
  const BJT_OFFSET = 8 * H1_SEC;

  const DEFAULT_WARMUP = 140;
  const DEFAULT_LOOKBACK = 200;
  const DEFAULT_FORWARD = 200;
  const DEFAULT_TAIL = 60;
  const DEFAULT_CAPITAL = 100000;
  const DEFAULT_MA_PERIODS = [20, 60, 120];
  const MAX_GAP_BARS_ALLOWED = 3;

  const utc = (y, m, d, h = 0) => Math.floor(Date.UTC(y, m - 1, d, h, 0, 0) / 1000);
  const p2 = n => (n < 10 ? '0' + n : '' + n);

  const SYMBOL_ORDER = ['BTC', 'ETH', 'SOL'];
  const SYMBOLS = {
    BTC: {
      sym: 'BTC', name: '比特币', short: 'BTC',
      binance: 'BTCUSDT', okx: 'BTC-USDT-SWAP',
      inceptionSec: utc(2017, 8, 17, 4),
      okxInceptionSec: utc(2019, 1, 1),
      color: '#f59e0b',
    },
    ETH: {
      sym: 'ETH', name: '以太坊', short: 'ETH',
      binance: 'ETHUSDT', okx: 'ETH-USDT-SWAP',
      inceptionSec: utc(2017, 8, 17, 4),
      okxInceptionSec: utc(2019, 1, 1),
      color: '#6366f1',
    },
    SOL: {
      sym: 'SOL', name: 'Solana', short: 'SOL',
      binance: 'SOLUSDT', okx: 'SOL-USDT-SWAP',
      inceptionSec: utc(2020, 8, 11, 6),
      okxInceptionSec: utc(2020, 10, 1),
      color: '#14b8a6',
    },
  };

  const TF_LIST = ['4H', '1H', '15m'];
  const TF_SEC = { '15m': M15_SEC, '1H': H1_SEC, '4H': H4_SEC, '1D': DAY_SEC };
  const TF_BINANCE = { '15m': '15m', '1H': '1h', '4H': '4h', '1D': '1d' };
  const TF_OKX = { '15m': '15m', '1H': '1H', '4H': '4H', '1D': '1Dutc' };

  const ERAS = [
    { id: 'all', label: '全部行情', startSec: null, endSec: null },
    { id: '2025_2026', label: '2025~2026 近期', startSec: utc(2025, 1, 1), endSec: null },
    { id: '2023_2024', label: '2023~2024 复苏牛', startSec: utc(2023, 1, 1), endSec: utc(2024, 12, 31, 23) },
    { id: '2022', label: '2022 熊市', startSec: utc(2022, 1, 1), endSec: utc(2022, 12, 31, 23) },
    { id: '2021', label: '2021 牛市', startSec: utc(2021, 1, 1), endSec: utc(2021, 12, 31, 23) },
    { id: 'early', label: '2017~2020 早期', startSec: utc(2017, 9, 1), endSec: utc(2020, 8, 10, 23), noSol: true },
  ];

  const TOPICS = [
    { id: 'random', label: '随机综合', desc: '全行情均衡随机抽取，过滤停盘缺口段' },
    { id: 'trend', label: '趋势高波', desc: '优选高波动与明显单边趋势段，训练顺势持有与加仓' },
    { id: 'divergence', label: '强弱分化', desc: '优选 BTC/ETH/SOL 相对强弱剧烈分化段，训练龙头领涨与选强不做弱' },
    { id: 'fakeout', label: '震荡假突破', desc: '优选宽幅震荡与扫流动性假突破段，训练识破陷阱与防守' },
  ];

  const CRYPTO_ENTRY_TAGS = [
    'BTC领涨共振',
    '强弱分化选龙头',
    '抗跌底背离',
    '滞涨空弱势',
    '扫流动性收回',
    '均线回踩(MA20)',
    '箱体/前高突破',
    '趋势线突破',
    'Pinbar反转',
    '放量启动',
  ];

  const CRYPTO_EXIT_TAGS = [
    '结构破位离场',
    '目标位止盈',
    '龙头滞涨减仓',
    '推保本离场',
    '触发止损',
    '趋势延续卖飞',
    '纪律执行',
  ];

  function calcPrecision(px) {
    const n = Math.abs(Number(px));
    if (!Number.isFinite(n) || n <= 0) return 2;
    if (n >= 10000) return 1;
    if (n >= 100) return 2;
    if (n >= 1) return 3;
    if (n >= 0.01) return 4;
    return 6;
  }

  function fmtBjt(sec, withTime = true) {
    const n = Number(sec);
    if (!Number.isFinite(n)) return '—';
    const d = new Date((n + BJT_OFFSET) * 1000);
    const ymd = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
    if (!withTime) return ymd;
    return `${ymd} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
  }

  function fmtBjtAxis(sec, compact = true) {
    const n = Number(sec);
    if (!Number.isFinite(n)) return '';
    const d = new Date((n + BJT_OFFSET) * 1000);
    const mo = p2(d.getUTCMonth() + 1);
    const dd = p2(d.getUTCDate());
    const hh = p2(d.getUTCHours());
    const mm = p2(d.getUTCMinutes());
    if (compact) return hh === '00' && mm === '00' ? `${mo}-${dd}` : `${mo}-${dd} ${hh}:${mm}`;
    return `${d.getUTCFullYear()}-${mo}-${dd} ${hh}:${mm}`;
  }

  function fmtRelativeStep(idx, startIdx) {
    const diff = Math.round(idx - startIdx);
    if (diff === 0) return 'T0';
    return diff > 0 ? `T+${diff}` : `T${diff}`;
  }

  function normalizeSelectedSymbols(list) {
    const raw = Array.isArray(list) ? list : (typeof list === 'string' ? list.split(/[,+\s]+/) : []);
    const set = new Set();
    for (const item of raw) {
      const s = String(item || '').trim().toUpperCase();
      if (SYMBOLS[s]) set.add(s);
    }
    const out = SYMBOL_ORDER.filter(s => set.has(s));
    return out.length ? out : ['BTC'];
  }

  function effectiveInceptionSec(symbols) {
    const syms = normalizeSelectedSymbols(symbols);
    let maxInc = 0;
    for (const s of syms) {
      if (SYMBOLS[s].inceptionSec > maxInc) maxInc = SYMBOLS[s].inceptionSec;
    }
    return maxInc;
  }

  function parseMaPeriods(input) {
    const arr = Array.isArray(input)
      ? input
      : String(input || '').split(/[,，\s]+/).filter(Boolean);
    const out = [];
    const seen = new Set();
    for (const v of arr) {
      const n = Math.floor(Number(v));
      if (Number.isFinite(n) && n >= 2 && n <= 250 && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
      if (out.length >= 6) break;
    }
    return out.length ? out : DEFAULT_MA_PERIODS.slice();
  }

  // ==================== 1. K线解析与多源公开拉取器 ====================

  function mergeBars(a, b) {
    const map = new Map();
    for (const src of [a, b]) {
      if (!Array.isArray(src)) continue;
      for (const bar of src) {
        if (!bar || !Number.isFinite(bar.time)) continue;
        map.set(bar.time, bar);
      }
    }
    return [...map.values()].sort((x, y) => x.time - y.time);
  }

  function parseOhlcvRows(rows, stepSec) {
    const out = [];
    if (!Array.isArray(rows)) return out;
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 6) continue;
      const rawTs = Number(r[0]);
      if (!Number.isFinite(rawTs) || rawTs <= 0) continue;
      const time = rawTs > 1e14 ? Math.floor(rawTs / 1e6) : (rawTs > 1e11 ? Math.floor(rawTs / 1000) : Math.floor(rawTs));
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

  async function fetchBinanceRange(pair, interval, startSec, endExclSec, stepSec, fetchFn, opts = {}) {
    const maxPages = Math.max(1, Math.min(12, Number(opts.maxPages) || 3));
    const endInclMs = (endExclSec - stepSec) * 1000;
    const raw = [];
    let cursorMs = startSec * 1000;
    for (let page = 0; page < maxPages && cursorMs <= endInclMs; page++) {
      const url = `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(pair)}&interval=${interval}&startTime=${cursorMs}&endTime=${endInclMs}&limit=1000`;
      const res = await fetchFn(url, opts.signal ? { signal: opts.signal } : undefined);
      if (!res.ok) {
        if (res.status === 451 || res.status === 403) return { bars: [], blocked: true };
        break;
      }
      const chunk = await res.json();
      if (!Array.isArray(chunk) || !chunk.length) break;
      raw.push(...chunk);
      const lastMs = Number(chunk[chunk.length - 1][0]);
      if (!Number.isFinite(lastMs) || lastMs <= cursorMs || chunk.length < 1000) break;
      cursorMs = lastMs + stepSec * 1000;
    }
    return {
      bars: parseOhlcvRows(raw, stepSec).filter(b => b.time >= startSec && b.time < endExclSec),
      blocked: false,
    };
  }

  async function fetchOkxRange(instId, okxBar, startSec, endExclSec, stepSec, fetchFn, opts = {}) {
    const maxPages = Math.max(1, Math.min(20, Math.ceil((endExclSec - startSec) / (stepSec * 100)) + 2));
    const raw = [];
    let afterMs = endExclSec * 1000;
    const minMs = startSec * 1000;
    const nowMs = (Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000)) * 1000;

    // 最近几根 K 线 history-candles 可能尚未入库，先尝试 candles 兜底近端
    if (nowMs - afterMs < stepSec * 1000 * 120) {
      try {
        const urlRecent = `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${okxBar}&after=${afterMs}&limit=100`;
        const resR = await fetchFn(urlRecent, opts.signal ? { signal: opts.signal } : undefined);
        if (resR.ok) {
          const jR = await resR.json();
          const cR = Array.isArray(jR?.data) ? jR.data : [];
          if (cR.length) {
            raw.push(...cR);
            const oldestR = Number(cR[cR.length - 1][0]);
            if (Number.isFinite(oldestR) && oldestR < afterMs) afterMs = oldestR;
          }
        }
      } catch (e) {
        if (e?.name === 'AbortError') throw e;
      }
    }

    for (let page = 0; page < maxPages && afterMs > minMs; page++) {
      const url = `https://www.okx.com/api/v5/market/history-candles?instId=${encodeURIComponent(instId)}&bar=${okxBar}&after=${afterMs}&limit=100`;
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
    return parseOhlcvRows(raw, stepSec).filter(b => b.time >= startSec && b.time < endExclSec);
  }

  async function fetchSymbolRange(sym, tf, startSec, endExclSec, opts = {}) {
    const meta = SYMBOLS[String(sym || '').toUpperCase()];
    if (!meta) throw new Error(`不支持的加密货币品种: ${sym}`);
    const stepSec = TF_SEC[tf];
    if (!stepSec) throw new Error(`不支持的练习周期: ${tf}`);
    const fetchFn = opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    if (!fetchFn) throw new Error('当前环境不支持网络行情拉取');

    const s0 = Math.max(meta.inceptionSec, Math.floor(startSec / stepSec) * stepSec);
    const e0 = Math.floor(endExclSec / stepSec) * stepSec;
    if (e0 <= s0) return { sym: meta.sym, tf, bars: [], source: 'empty' };

    const expected = Math.max(1, Math.floor((e0 - s0) / stepSec));
    let bestBars = [];
    let source = 'none';

    try {
      const binRes = await fetchBinanceRange(meta.binance, TF_BINANCE[tf], s0, e0, stepSec, fetchFn, opts);
      if (binRes.bars.length) {
        bestBars = binRes.bars;
        source = 'binance';
      }
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
    }

    // 若 Binance 缺失或覆盖不足 70%，尝试 OKX 永续容灾回退
    const minAcceptable = expected <= 20
      ? Math.max(1, Math.ceil(expected * 0.7))
      : Math.min(Math.ceil(expected * 0.7), expected - 10);
    if (bestBars.length < minAcceptable && s0 >= meta.okxInceptionSec) {
      try {
        const okxBars = await fetchOkxRange(meta.okx, TF_OKX[tf], s0, e0, stepSec, fetchFn, opts);
        if (okxBars.length > bestBars.length) {
          bestBars = okxBars;
          source = 'okx';
        }
      } catch (e) {
        if (e?.name === 'AbortError') throw e;
      }
    }

    return { sym: meta.sym, tf, bars: bestBars, source };
  }

  async function fetchDailySeries(sym, opts = {}) {
    const meta = SYMBOLS[String(sym || '').toUpperCase()];
    if (!meta) return [];
    const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
    const endExcl = Math.floor(nowSec / DAY_SEC) * DAY_SEC + DAY_SEC;
    const startSec = Math.floor(meta.inceptionSec / DAY_SEC) * DAY_SEC;
    const res = await fetchSymbolRange(meta.sym, '1D', startSec, endExcl, { ...opts, maxPages: 6 });
    return res.bars;
  }

  // ==================== 2. 多品种时间戳对齐与缺口审计 ====================

  function countGaps(timeline, fromIdx, toIdx, tfSec) {
    const a = Math.max(0, fromIdx);
    const b = Math.min(timeline.length - 1, toIdx);
    let gapEvents = 0;
    let missingBars = 0;
    let maxGapBars = 0;
    for (let i = a + 1; i <= b; i++) {
      const dt = timeline[i] - timeline[i - 1];
      if (dt > tfSec) {
        const miss = Math.round(dt / tfSec) - 1;
        if (miss > 0) {
          gapEvents++;
          missingBars += miss;
          if (miss > maxGapBars) maxGapBars = miss;
        }
      }
    }
    return { gapEvents, missingBars, maxGapBars };
  }

  function alignMultiSymbolSeries(seriesBySym, symbols, tfSec) {
    const syms = normalizeSelectedSymbols(symbols);
    const maps = {};
    for (const s of syms) {
      const arr = Array.isArray(seriesBySym?.[s]) ? seriesBySym[s] : [];
      const m = new Map();
      for (const bar of arr) {
        if (bar && Number.isFinite(bar.time) && (!tfSec || bar.time % tfSec === 0)) {
          m.set(bar.time, bar);
        }
      }
      maps[s] = m;
    }

    // 取所有已选品种的严格时间戳交集，保证 1:1 步进同步
    const baseSym = syms[0];
    const timeline = [];
    for (const t of maps[baseSym].keys()) {
      let ok = true;
      for (let k = 1; k < syms.length; k++) {
        if (!maps[syms[k]].has(t)) { ok = false; break; }
      }
      if (ok) timeline.push(t);
    }
    timeline.sort((a, b) => a - b);

    const aligned = {};
    for (const s of syms) {
      const m = maps[s];
      aligned[s] = timeline.map(t => m.get(t));
    }
    const gaps = countGaps(timeline, 0, timeline.length - 1, tfSec || H1_SEC);
    return { symbols: syms, timeline, aligned, gaps };
  }

  /**
   * 将单个新增品种的 K 线严格对齐到当前局已有 timeline 上（用于局中无感叠加未预载品种，不重置当前局进度）。
   * 若匹配率低于 90%（如当前局早于该品种上线时间）则返回 { ok: false }。
   */
  function alignSymbolOntoTimeline(rawBars, timeline) {
    if (!Array.isArray(timeline) || !timeline.length) {
      return { ok: false, reason: '当前局时间轴为空', bars: [], matchedRatio: 0 };
    }
    const map = new Map();
    for (const bar of (Array.isArray(rawBars) ? rawBars : [])) {
      if (bar && Number.isFinite(bar.time)) map.set(bar.time, bar);
    }
    let matched = 0;
    let firstValid = null;
    for (const t of timeline) {
      const hit = map.get(t);
      if (hit) {
        matched++;
        if (!firstValid) firstValid = hit;
      }
    }
    const matchedRatio = matched / timeline.length;
    if (!firstValid || matchedRatio < 0.9) {
      return { ok: false, reason: '该时段历史 K 线覆盖不足，无法与当前局对齐', bars: [], matchedRatio };
    }
    const out = [];
    let last = firstValid;
    for (const t of timeline) {
      const hit = map.get(t);
      if (hit) {
        out.push(hit);
        last = hit;
      } else {
        out.push({
          time: t,
          open: last.close,
          high: last.close,
          low: last.close,
          close: last.close,
          volume: 0,
        });
      }
    }
    return { ok: true, bars: out, matchedRatio };
  }

  // ==================== 3. 两阶段智能出题器 ====================

  function computeEraBounds(eraId, symbols, tf, nowSec, opts = {}) {
    const syms = normalizeSelectedSymbols(symbols);
    const tfSec = TF_SEC[tf] || H1_SEC;
    const warmup = Number.isFinite(opts.warmup) ? opts.warmup : DEFAULT_WARMUP;
    const lookback = Number.isFinite(opts.lookback) ? opts.lookback : DEFAULT_LOOKBACK;
    const forward = Number.isFinite(opts.forward) ? opts.forward : DEFAULT_FORWARD;
    const tail = Number.isFinite(opts.tail) ? opts.tail : DEFAULT_TAIL;
    const now = Number.isFinite(nowSec) ? nowSec : Math.floor(Date.now() / 1000);
    const latestClosed = Math.floor(now / tfSec) * tfSec - tfSec;

    const absMinStart = Math.ceil((effectiveInceptionSec(syms) + (warmup + lookback) * tfSec) / tfSec) * tfSec;
    const absMaxStart = Math.floor((latestClosed - (forward + Math.min(tail, 10)) * tfSec) / tfSec) * tfSec;
    if (absMaxStart <= absMinStart) {
      return { ok: false, reason: '可用历史区间不足以生成 200 根前瞻练习题', minStartSec: absMinStart, maxStartSec: absMaxStart };
    }

    const era = ERAS.find(e => e.id === eraId) || ERAS[0];
    if (era.noSol && syms.includes('SOL')) {
      return {
        ok: false,
        reason: 'SOL 上市于 2020-08-11，已自动切换为全部可用区间（取消勾选 SOL 可练习 2017~2020 早期行情）',
        minStartSec: absMinStart,
        maxStartSec: absMaxStart,
        fallbackEra: 'all',
      };
    }

    let minStartSec = era.startSec != null ? Math.max(absMinStart, era.startSec) : absMinStart;
    let maxStartSec = era.endSec != null ? Math.min(absMaxStart, era.endSec) : absMaxStart;
    if (maxStartSec <= minStartSec + 10 * tfSec) {
      return {
        ok: false,
        reason: `所选年代「${era.label}」在当前周期与品种组合下可用样本不足，已回退为全部区间`,
        minStartSec: absMinStart,
        maxStartSec: absMaxStart,
        fallbackEra: 'all',
      };
    }
    return { ok: true, era: era.id, minStartSec, maxStartSec };
  }

  function pickDailyAnchors(dailyBySym, symbols, topic, bounds, rng = Math.random) {
    const syms = normalizeSelectedSymbols(symbols);
    const anchorSym = syms.includes('BTC') ? 'BTC' : syms[0];
    const dBars = Array.isArray(dailyBySym?.[anchorSym]) ? dailyBySym[anchorSym] : [];
    const { minStartSec, maxStartSec } = bounds;
    if (!dBars.length || topic === 'random') {
      const span = Math.max(DAY_SEC, maxStartSec - minStartSec);
      const out = [];
      for (let k = 0; k < 8; k++) {
        out.push(Math.floor(minStartSec + rng() * span));
      }
      return out;
    }

    // 建每日收盘查找表（供强弱分化评分使用）
    const closeMaps = {};
    for (const s of syms) {
      const m = new Map();
      for (const b of (dailyBySym?.[s] || [])) m.set(b.time, b.close);
      closeMaps[s] = m;
    }

    const scored = [];
    for (let i = 20; i < dBars.length - 5; i++) {
      const t = dBars[i].time;
      if (t < minStartSec || t > maxStartSec) continue;
      const win = dBars.slice(i - 14, i + 1);
      const c0 = win[0].close;
      const c1 = win[win.length - 1].close;
      const ret14 = Math.abs((c1 - c0) / c0);
      let trSum = 0;
      let wickSum = 0;
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = 1; j < win.length; j++) {
        const b = win[j];
        const prevC = win[j - 1].close;
        const tr = Math.max(b.high - b.low, Math.abs(b.high - prevC), Math.abs(b.low - prevC));
        trSum += tr / prevC;
        const rngBar = Math.max(1e-9, b.high - b.low);
        const body = Math.abs(b.close - b.open);
        wickSum += (rngBar - body) / rngBar;
        if (b.high > hi) hi = b.high;
        if (b.low < lo) lo = b.low;
      }
      const avgTr = trSum / (win.length - 1);
      const avgWick = wickSum / (win.length - 1);
      const boxWidth = (hi - lo) / Math.max(1e-9, lo);

      let score = 0;
      if (topic === 'trend') {
        score = ret14 * 4 + avgTr * 6;
      } else if (topic === 'divergence') {
        // 比较最近 10 日内不同品种间的收益差
        const tPrev = dBars[i - 10].time;
        const rets = [];
        for (const s of syms) {
          const pA = closeMaps[s].get(tPrev);
          const pB = closeMaps[s].get(t);
          if (pA > 0 && pB > 0) rets.push((pB - pA) / pA);
        }
        if (rets.length >= 2) {
          score = (Math.max(...rets) - Math.min(...rets)) * 10 + avgTr * 2;
        } else {
          score = avgTr * 5;
        }
      } else if (topic === 'fakeout') {
        // 宽幅震荡且上下影线长、净涨跌幅小
        score = avgWick * 2.5 + (boxWidth > 0.08 && boxWidth < 0.35 ? 1.2 : 0) - ret14 * 2.5;
      }
      if (Number.isFinite(score)) scored.push({ time: t, score });
    }

    if (!scored.length) {
      const span = Math.max(DAY_SEC, maxStartSec - minStartSec);
      return [Math.floor(minStartSec + rng() * span)];
    }

    scored.sort((a, b) => b.score - a.score);
    const topN = Math.max(12, Math.floor(scored.length * 0.28));
    const pool = scored.slice(0, topN);
    const picks = [];
    for (let k = 0; k < Math.min(8, pool.length); k++) {
      const idx = Math.floor(rng() * pool.length);
      picks.push(pool[idx].time);
    }
    return picks;
  }

  function scoreCandidateWindow(aligned, symbols, startIdx, forward, topic) {
    const anchor = symbols.includes('BTC') ? 'BTC' : symbols[0];
    const bars = aligned[anchor];
    const endIdx = startIdx + forward;
    const c0 = bars[startIdx].close;
    const cEnd = bars[endIdx].close;
    let hi = -Infinity;
    let lo = Infinity;
    let pathLen = 0;
    for (let i = startIdx + 1; i <= endIdx; i++) {
      const b = bars[i];
      if (b.high > hi) hi = b.high;
      if (b.low < lo) lo = b.low;
      pathLen += Math.abs(b.close - bars[i - 1].close);
    }
    const rangePct = (hi - lo) / Math.max(1e-9, c0);
    const netMove = Math.abs(cEnd - c0);
    const efficiency = pathLen > 0 ? netMove / pathLen : 0;

    if (rangePct < 0.008) return -1e6; // 过滤极端死水行情

    if (topic === 'trend') {
      return efficiency * 5 + rangePct * 8;
    }

    if (topic === 'divergence' && symbols.length >= 2) {
      // 衡量前瞻 200 根期间多币收益率最大分化度 + 终点分化度
      let maxSpread = 0;
      for (let i = startIdx + 10; i <= endIdx; i += 5) {
        let mn = Infinity;
        let mx = -Infinity;
        for (const s of symbols) {
          const r = (aligned[s][i].close - aligned[s][startIdx].close) / aligned[s][startIdx].close;
          if (r < mn) mn = r;
          if (r > mx) mx = r;
        }
        if (mx - mn > maxSpread) maxSpread = mx - mn;
      }
      const endRets = symbols.map(s => (aligned[s][endIdx].close - aligned[s][startIdx].close) / aligned[s][startIdx].close);
      const endSpread = Math.max(...endRets) - Math.min(...endRets);
      return maxSpread * 6 + endSpread * 5 + rangePct * 2;
    }

    if (topic === 'fakeout') {
      // 计算区间突破后迅速收回的假突破次数
      let fakeouts = 0;
      for (let i = startIdx + 25; i <= endIdx - 5; i++) {
        let boxHi = -Infinity;
        let boxLo = Infinity;
        for (let j = i - 20; j < i; j++) {
          if (bars[j].high > boxHi) boxHi = bars[j].high;
          if (bars[j].low < boxLo) boxLo = bars[j].low;
        }
        const cur = bars[i];
        const aft = bars[i + 3];
        if (cur.high > boxHi && aft.close < boxHi) fakeouts++;
        if (cur.low < boxLo && aft.close > boxLo) fakeouts++;
      }
      return fakeouts * 1.5 + (1 - efficiency) * 3 + Math.min(rangePct, 0.25) * 4;
    }

    // random: 轻微偏好有波动的行情但保持高随机性
    return rangePct > 0.015 ? 1 : 0.2;
  }

  function pickDrillStartIndex(alignedData, opts = {}) {
    const { symbols, timeline, aligned } = alignedData;
    const tfSec = Number(opts.tfSec) || H1_SEC;
    const warmup = Number.isFinite(opts.warmup) ? opts.warmup : DEFAULT_WARMUP;
    const lookback = Number.isFinite(opts.lookback) ? opts.lookback : DEFAULT_LOOKBACK;
    const forward = Number.isFinite(opts.forward) ? opts.forward : DEFAULT_FORWARD;
    const tail = Number.isFinite(opts.tail) ? opts.tail : DEFAULT_TAIL;
    const topic = opts.topic || 'random';
    const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;

    const minIdx = warmup + lookback;
    const maxIdxWithTail = timeline.length - 1 - forward - tail;
    const maxIdxHard = timeline.length - 1 - forward;
    const maxIdx = maxIdxWithTail >= minIdx ? maxIdxWithTail : maxIdxHard;

    if (maxIdx < minIdx) {
      return { ok: false, reason: `对齐后 K 线数量不足 (${timeline.length} 根，至少需要 ${minIdx + forward + 1} 根)` };
    }

    // 若指定目标时间（如自由复盘模式或历史回看），直接精确锚定最近时间戳
    if (Number.isFinite(opts.targetStartSec)) {
      let best = minIdx;
      let bestDiff = Infinity;
      for (let i = minIdx; i <= maxIdxHard; i++) {
        const d = Math.abs(timeline[i] - opts.targetStartSec);
        if (d < bestDiff) { bestDiff = d; best = i; }
      }
      const g = countGaps(timeline, best - lookback, best + forward, tfSec);
      return { ok: true, startIdx: best, gaps: g, tailAvail: timeline.length - 1 - (best + forward) };
    }

    const candidates = [];
    const step = Math.max(1, Math.floor((maxIdx - minIdx) / 120));
    for (let i = minIdx; i <= maxIdx; i += step) {
      const g = countGaps(timeline, i - lookback, i + forward, tfSec);
      if (g.maxGapBars > MAX_GAP_BARS_ALLOWED || g.missingBars > 6) continue;
      const score = scoreCandidateWindow(aligned, symbols, i, forward, topic);
      if (score > -1e5) candidates.push({ idx: i, score, gaps: g });
    }

    if (!candidates.length) {
      // 兜底放宽缺口阈值
      const mid = Math.floor((minIdx + maxIdx) / 2);
      const g = countGaps(timeline, mid - lookback, mid + forward, tfSec);
      return { ok: true, startIdx: mid, gaps: g, tailAvail: timeline.length - 1 - (mid + forward) };
    }

    let picked;
    if (topic === 'random') {
      picked = candidates[Math.floor(rng() * candidates.length)];
    } else {
      candidates.sort((a, b) => b.score - a.score);
      const topK = Math.max(1, Math.ceil(candidates.length * 0.22));
      picked = candidates[Math.floor(rng() * topK)];
    }

    return {
      ok: true,
      startIdx: picked.idx,
      score: picked.score,
      gaps: picked.gaps,
      tailAvail: timeline.length - 1 - (picked.idx + forward),
    };
  }

  // ==================== 4. 严格因果指标与 1D 实时背景合成 ====================

  const _rawBarCache = new WeakMap();
  const _dailyTimesCache = new WeakMap();

  function _getRawBarCache(rawBars) {
    if (!Array.isArray(rawBars) || !rawBars.length) return null;
    const n = rawBars.length;
    const t0 = rawBars[0]?.time;
    const tN = rawBars[n - 1]?.time;
    let c = _rawBarCache.get(rawBars);
    if (c && c.len === n && c.t0 === t0 && c.tN === tN) return c;
    const clean = [];
    for (let i = 0; i < n; i++) {
      const b = rawBars[i];
      if (!b || !Number.isFinite(b.time)) continue;
      clean.push({
        time: b.time,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume || 0,
        forming: false,
      });
    }
    const m = clean.length;
    const times = new Float64Array(m);
    for (let i = 0; i < m; i++) times[i] = clean[i].time;
    c = { len: n, t0, tN, clean, times, sma: Object.create(null), macd: null };
    _rawBarCache.set(rawBars, c);
    return c;
  }

  function _upperBoundClosed(times, targetTfSec, cEnd) {
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (times[mid] + targetTfSec <= cEnd) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function _lowerBoundTime(times, target) {
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (times[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function _getCachedSma(cache, period) {
    const p = Number(period);
    if (cache.sma[p]) return cache.sma[p];
    const bars = cache.clean;
    const n = bars.length;
    const sums = new Float64Array(n);
    const pts = new Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += bars[i].close;
      if (i >= p) sum -= bars[i - p].close;
      sums[i] = sum;
      if (i >= p - 1) {
        pts[i] = { time: bars[i].time, value: +(sum / p).toFixed(6) };
      }
    }
    const entry = { period: p, sums, pts };
    cache.sma[p] = entry;
    return entry;
  }

  function _getCachedMacd(cache) {
    if (cache.macd) return cache.macd;
    const bars = cache.clean;
    const n = bars.length;
    const ema12Arr = new Float64Array(n);
    const ema26Arr = new Float64Array(n);
    const deaRawArr = new Float64Array(n);
    const difPts = new Array(n);
    const deaPts = new Array(n);
    const histPts = new Array(n);
    if (n > 0) {
      let ema12 = bars[0].close;
      let ema26 = bars[0].close;
      let dea = 0;
      const k12 = 2 / 13;
      const k26 = 2 / 27;
      const k9 = 2 / 10;
      for (let i = 0; i < n; i++) {
        const c = bars[i].close;
        if (i > 0) {
          ema12 += (c - ema12) * k12;
          ema26 += (c - ema26) * k26;
        }
        const dif = ema12 - ema26;
        dea = i === 0 ? dif : dea + (dif - dea) * k9;
        const hist = (dif - dea) * 2;
        ema12Arr[i] = ema12;
        ema26Arr[i] = ema26;
        deaRawArr[i] = dea;
        const t = bars[i].time;
        difPts[i] = { time: t, value: +dif.toFixed(6) };
        deaPts[i] = { time: t, value: +dea.toFixed(6) };
        histPts[i] = { time: t, value: +hist.toFixed(6) };
      }
    }
    cache.macd = { ema12: ema12Arr, ema26: ema26Arr, deaRaw: deaRawArr, difPts, deaPts, histPts };
    return cache.macd;
  }

  function _formingSmaPoint(cache, closedCount, formingBar, period) {
    if (!formingBar || closedCount < period - 1) return null;
    const entry = _getCachedSma(cache, period);
    const prevSum = closedCount > 0 ? entry.sums[closedCount - 1] : 0;
    const drop = closedCount >= period ? cache.clean[closedCount - period].close : 0;
    const sum = prevSum + formingBar.close - drop;
    return { time: formingBar.time, value: +(sum / period).toFixed(6) };
  }

  function _formingMacdPoint(cache, closedCount, formingBar) {
    if (!formingBar) return null;
    const m = _getCachedMacd(cache);
    const k12 = 2 / 13;
    const k26 = 2 / 27;
    const k9 = 2 / 10;
    const c = formingBar.close;
    let ema12 = c;
    let ema26 = c;
    let dif = 0;
    let dea = 0;
    if (closedCount > 0) {
      ema12 = m.ema12[closedCount - 1] + (c - m.ema12[closedCount - 1]) * k12;
      ema26 = m.ema26[closedCount - 1] + (c - m.ema26[closedCount - 1]) * k26;
      dif = ema12 - ema26;
      dea = m.deaRaw[closedCount - 1] + (dif - m.deaRaw[closedCount - 1]) * k9;
    }
    const hist = (dif - dea) * 2;
    const t = formingBar.time;
    return {
      dif: { time: t, value: +dif.toFixed(6) },
      dea: { time: t, value: +dea.toFixed(6) },
      hist: { time: t, value: +hist.toFixed(6) },
    };
  }

  function _getDailyTimes(dailyBars) {
    if (!Array.isArray(dailyBars) || !dailyBars.length) return null;
    const n = dailyBars.length;
    const t0 = dailyBars[0]?.time;
    const tN = dailyBars[n - 1]?.time;
    let c = _dailyTimesCache.get(dailyBars);
    if (c && c.len === n && c.t0 === t0 && c.tN === tN) return c.times;
    const times = new Float64Array(n);
    for (let i = 0; i < n; i++) times[i] = dailyBars[i]?.time ?? 0;
    _dailyTimesCache.set(dailyBars, { len: n, t0, tN, times });
    return times;
  }

  function computeCausalSMA(bars, cutIdx, visStartIdx, period) {
    const out = [];
    let sum = 0;
    for (let i = 0; i <= cutIdx; i++) {
      sum += bars[i].close;
      if (i >= period) sum -= bars[i - period].close;
      if (i >= period - 1 && i >= visStartIdx) {
        out.push({ time: bars[i].time, value: +(sum / period).toFixed(6) });
      }
    }
    return out;
  }

  function computeCausalMACD(bars, cutIdx, visStartIdx) {
    const difArr = [];
    const deaArr = [];
    const histArr = [];
    if (cutIdx < 0) return { dif: difArr, dea: deaArr, hist: histArr };
    let ema12 = bars[0].close;
    let ema26 = bars[0].close;
    let dea = 0;
    const k12 = 2 / 13;
    const k26 = 2 / 27;
    const k9 = 2 / 10;
    for (let i = 0; i <= cutIdx; i++) {
      const c = bars[i].close;
      if (i > 0) {
        ema12 += (c - ema12) * k12;
        ema26 += (c - ema26) * k26;
      }
      const dif = ema12 - ema26;
      dea = i === 0 ? dif : dea + (dif - dea) * k9;
      const hist = (dif - dea) * 2;
      if (i >= visStartIdx) {
        const t = bars[i].time;
        difArr.push({ time: t, value: +dif.toFixed(6) });
        deaArr.push({ time: t, value: +dea.toFixed(6) });
        histArr.push({ time: t, value: +hist.toFixed(6) });
      }
    }
    return { dif: difArr, dea: deaArr, hist: histArr };
  }

  function computeCausalATR(bars, cutIdx, period = 14) {
    if (cutIdx < 1) return bars[0] ? Math.max(1e-9, bars[0].high - bars[0].low) : 0;
    const start = Math.max(1, cutIdx - period + 1);
    let sum = 0;
    let cnt = 0;
    for (let i = start; i <= cutIdx; i++) {
      const b = bars[i];
      const prevC = bars[i - 1].close;
      sum += Math.max(b.high - b.low, Math.abs(b.high - prevC), Math.abs(b.low - prevC));
      cnt++;
    }
    return cnt > 0 ? sum / cnt : 0;
  }

  function computeCausalSwing(bars, cutIdx, lookback = 12) {
    const from = Math.max(0, cutIdx - lookback + 1);
    let high = -Infinity;
    let low = Infinity;
    for (let i = from; i <= cutIdx; i++) {
      if (bars[i].high > high) high = bars[i].high;
      if (bars[i].low < low) low = bars[i].low;
    }
    return { high, low };
  }

  function _finalizeDailyContext(forming, dailyBars) {
    const curDayOpen = forming.time;
    const dTimes = _getDailyTimes(dailyBars);
    const priorCount = dTimes ? _lowerBoundTime(dTimes, curDayOpen) : 0;
    const n = priorCount + 1;
    const smaAt = p => {
      if (n < p) return null;
      let s = 0;
      const start = priorCount - (p - 1);
      for (let i = start; i < priorCount; i++) s += dailyBars[i].close;
      s += forming.close;
      return s / p;
    };
    const ma20 = smaAt(20);
    const ma60 = smaAt(60);
    const ma120 = smaAt(120);
    const prevClose = priorCount >= 1 ? dailyBars[priorCount - 1].close : forming.open;
    const dayChgPct = prevClose > 0 ? ((forming.close - prevClose) / prevClose) * 100 : 0;

    // 近 20 日高低位百分位（零切片分配）
    const rStart = Math.max(0, priorCount - 19);
    let hi20 = forming.high;
    let lo20 = forming.low;
    for (let i = rStart; i < priorCount; i++) {
      const d = dailyBars[i];
      if (d.high > hi20) hi20 = d.high;
      if (d.low < lo20) lo20 = d.low;
    }
    const pos20Pct = hi20 > lo20 ? ((forming.close - lo20) / (hi20 - lo20)) * 100 : 50;
    const distHi20Pct = hi20 > 0 ? ((forming.close - hi20) / hi20) * 100 : 0;

    let alignLabel = '样本不足';
    let alignTone = 'flat';
    if (ma20 != null && ma60 != null) {
      const above20 = forming.close > ma20;
      const above60 = forming.close > ma60;
      const above120 = ma120 == null || forming.close > ma120;
      if (above20 && ma20 > ma60 && (ma120 == null || ma60 > ma120)) {
        alignLabel = '1D多头排列';
        alignTone = 'bull';
      } else if (!above20 && ma20 < ma60 && (ma120 == null || ma60 < ma120)) {
        alignLabel = '1D空头排列';
        alignTone = 'bear';
      } else if (above20 && above60 && above120) {
        alignLabel = '1D偏多';
        alignTone = 'bull';
      } else if (!above20 && !above60) {
        alignLabel = '1D偏空';
        alignTone = 'bear';
      } else {
        alignLabel = '1D均线缠绕';
        alignTone = 'flat';
      }
    }
    return {
      dayOpenSec: curDayOpen,
      forming,
      ma20,
      ma60,
      ma120,
      dayChgPct: +dayChgPct.toFixed(2),
      pos20Pct: +pos20Pct.toFixed(1),
      distHi20Pct: +distHi20Pct.toFixed(2),
      alignLabel,
      alignTone,
      hasDailyHistory: priorCount >= 20,
    };
  }

  /**
   * 严格因果 1D 背景合成器：
   * - 昨日及更早的 1D 柱取自 dailyBars（严格过滤 time < curDayOpen）；
   * - 今日（curDayOpen）未收盘的 Forming 1D 柱，严格只由 intradayBars[0..cutIdx] 中 time >= curDayOpen 的已揭示小周期实时聚合，
   *   绝不读取 dailyBars 中当日的收盘/高低价，确保 100% 零未来函数。
   */
  function buildCausalDailyContext(intradayBars, cutIdx, dailyBars) {
    if (!Array.isArray(intradayBars) || cutIdx < 0 || !intradayBars[cutIdx]) return null;
    const curBar = intradayBars[cutIdx];
    const curDayOpen = Math.floor(curBar.time / DAY_SEC) * DAY_SEC;

    // 聚合今日已揭示部分
    let fOpen = null;
    let fHigh = -Infinity;
    let fLow = Infinity;
    const fClose = curBar.close;
    let fVol = 0;
    for (let i = cutIdx; i >= 0; i--) {
      const b = intradayBars[i];
      if (b.time < curDayOpen) break;
      fOpen = b.open;
      if (b.high > fHigh) fHigh = b.high;
      if (b.low < fLow) fLow = b.low;
      fVol += b.volume || 0;
    }
    const forming = {
      time: curDayOpen,
      open: fOpen ?? curBar.open,
      high: Number.isFinite(fHigh) ? fHigh : curBar.high,
      low: Number.isFinite(fLow) ? fLow : curBar.low,
      close: fClose,
      volume: fVol,
      forming: true,
    };
    return _finalizeDailyContext(forming, dailyBars);
  }

  function _buildCausalDailyContextFromParts(clean, closedCount, formingBar, dailyBars) {
    const curBar = formingBar || (closedCount > 0 ? clean[closedCount - 1] : null);
    if (!curBar) return null;
    const curDayOpen = Math.floor(curBar.time / DAY_SEC) * DAY_SEC;
    let fOpen = null;
    let fHigh = -Infinity;
    let fLow = Infinity;
    const fClose = curBar.close;
    let fVol = 0;
    if (formingBar && formingBar.time >= curDayOpen) {
      fOpen = formingBar.open;
      fHigh = formingBar.high;
      fLow = formingBar.low;
      fVol = formingBar.volume || 0;
    }
    for (let i = closedCount - 1; i >= 0; i--) {
      const b = clean[i];
      if (b.time < curDayOpen) break;
      fOpen = b.open;
      if (b.high > fHigh) fHigh = b.high;
      if (b.low < fLow) fLow = b.low;
      fVol += b.volume || 0;
    }
    const forming = {
      time: curDayOpen,
      open: fOpen ?? curBar.open,
      high: Number.isFinite(fHigh) ? fHigh : curBar.high,
      low: Number.isFinite(fLow) ? fLow : curBar.low,
      close: fClose,
      volume: fVol,
      forming: true,
    };
    return _finalizeDailyContext(forming, dailyBars);
  }

  function buildCausalFrame(drill, cursorIdx, opts = {}) {
    const symbols = normalizeSelectedSymbols(drill.symbols);
    const revealed = !!opts.revealed;
    const maPeriods = parseMaPeriods(opts.maPeriods || DEFAULT_MA_PERIODS);
    const showDailyCtx = opts.showDailyCtx !== false;
    const includeMacd = !!opts.includeMacd;

    const maxBlindIdx = Math.min(drill.timeline.length - 1, drill.startIdx + drill.forward);
    const maxRevealedIdx = Math.min(drill.timeline.length - 1, drill.startIdx + drill.forward + (drill.tail ?? DEFAULT_TAIL));
    const cutIdx = revealed
      ? Math.max(drill.startIdx, Math.min(maxRevealedIdx, Number.isFinite(opts.revealedEndIdx) ? opts.revealedEndIdx : maxRevealedIdx))
      : Math.max(0, Math.min(maxBlindIdx, cursorIdx));

    const visStartIdx = Math.max(0, drill.startIdx - drill.lookback);
    const anchorSym = symbols.includes('BTC') ? 'BTC' : symbols[0];

    const perSym = {};
    for (const s of symbols) {
      const bars = drill.aligned[s];
      const candles = [];
      for (let i = visStartIdx; i <= cutIdx; i++) {
        const b = bars[i];
        candles.push({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
      }
      const ma = {};
      for (const p of maPeriods) ma[p] = computeCausalSMA(bars, cutIdx, visStartIdx, p);
      const macd = includeMacd ? computeCausalMACD(bars, cutIdx, visStartIdx) : null;
      const atr14 = computeCausalATR(bars, cutIdx, 14);
      const swing = computeCausalSwing(bars, cutIdx, 12);
      const curBar = bars[cutIdx];
      const t0Bar = bars[drill.startIdx];
      const pctFromT0 = (cutIdx >= drill.startIdx && t0Bar && t0Bar.close > 0)
        ? ((curBar.close - t0Bar.close) / t0Bar.close) * 100
        : 0;

      // 从 T0 到当前 cutIdx 的归一化走势（供顶部三币联动对比 Sparkline 使用）
      const sparkPct = [];
      if (t0Bar && t0Bar.close > 0 && cutIdx >= drill.startIdx) {
        for (let i = drill.startIdx; i <= cutIdx; i++) {
          sparkPct.push(+(((bars[i].close - t0Bar.close) / t0Bar.close) * 100).toFixed(3));
        }
      }

      const dailyCtx = showDailyCtx
        ? buildCausalDailyContext(bars, cutIdx, drill.dailyBySym?.[s])
        : null;

      perSym[s] = {
        sym: s,
        candles,
        ma,
        macd,
        atr14,
        swing,
        curBar: { ...curBar },
        t0Close: t0Bar?.close ?? curBar.close,
        pctFromT0: +pctFromT0.toFixed(2),
        rsVsAnchor: 0,
        sparkPct,
        dailyCtx,
      };
    }

    const anchorPct = perSym[anchorSym]?.pctFromT0 ?? 0;
    for (const s of symbols) {
      perSym[s].rsVsAnchor = +(perSym[s].pctFromT0 - anchorPct).toFixed(2);
    }

    const step = Math.max(0, Math.min(drill.forward, (revealed ? cursorIdx : cutIdx) - drill.startIdx));
    return {
      symbols,
      anchorSym,
      tf: drill.tf,
      tfSec: drill.tfSec,
      visStartIdx,
      startIdx: drill.startIdx,
      cutIdx,
      step,
      maxStep: drill.forward,
      cursorTime: drill.timeline[cutIdx],
      startTime: drill.timeline[drill.startIdx],
      revealed,
      perSym,
    };
  }

  // ==================== 4B. 局中多周期无缝切换（严格零未来函数） ====================

  /**
   * 将任意 UTC 时间戳映射到目标周期 K 线数组的对应 K 线索引：
   * - 匹配区间满足 b.time <= ts < b.time + tfSec；
   * - 若处于相邻两根 K 线之间的交易所停服缺口，则回落到前一根已收盘柱；
   * - 越界（早于首根或 >= 末根收盘）返回 -1。
   */
  function mapTimestampToBarIdx(ts, bars, tfSec) {
    const t = Number(ts);
    const step = Number(tfSec) || H1_SEC;
    if (!Number.isFinite(t) || !Array.isArray(bars) || !bars.length) return -1;
    const n = bars.length;
    if (t < bars[0].time || t >= bars[n - 1].time + step) return -1;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid].time <= t) lo = mid;
      else hi = mid - 1;
    }
    return bars[lo].time <= t ? lo : -1;
  }

  function mapTimestampToBarTime(ts, bars, tfSec) {
    const idx = mapTimestampToBarIdx(ts, bars, tfSec);
    return idx >= 0 ? bars[idx].time : null;
  }

  function readTfBars(tfStore, tf, sym) {
    const bucket = tfStore?.[tf];
    if (!bucket) return [];
    if (Array.isArray(bucket.barsBySym?.[sym])) return bucket.barsBySym[sym];
    if (Array.isArray(bucket.aligned?.[sym])) return bucket.aligned[sym];
    return [];
  }

  function findBarAtOpenTime(bars, openSec) {
    if (!Array.isArray(bars) || !bars.length) return null;
    let lo = 0;
    let hi = bars.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const mt = bars[mid].time;
      if (mt === openSec) return bars[mid];
      if (mt < openSec) lo = mid + 1;
      else hi = mid - 1;
    }
    return null;
  }

  function foldTailIntoTfBuckets(tailItems, targetTfSec, cursorEndSec) {
    const out = [];
    let cur = null;
    for (let i = 0; i < tailItems.length; i++) {
      const b = tailItems[i];
      if (b.time + b.stepSec > cursorEndSec) break;
      const bk = Math.floor(b.time / targetTfSec) * targetTfSec;
      if (!cur || cur.time !== bk) {
        if (cur) out.push(cur);
        cur = {
          time: bk,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          volume: b.volume || 0,
          forming: bk + targetTfSec > cursorEndSec,
        };
      } else {
        if (b.high > cur.high) cur.high = b.high;
        if (b.low < cur.low) cur.low = b.low;
        cur.close = b.close;
        cur.volume += b.volume || 0;
        cur.forming = bk + targetTfSec > cursorEndSec;
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  /**
   * 严格因果多周期序列合成器（100% 零未来函数）：
   * - 已收盘目标周期 K 线（bar.time + targetTfSec <= cursorEndSec）直接取自缓存；
   * - 当 cursorEndSec 落在目标大周期桶中间时，严禁读取历史完整大周期 K 线，
   *   而是仅用 [lastClosedEnd, cursorEndSec) 内已揭示的更细周期（1H → 15m）动态聚合为 forming: true 合成柱。
   */
  function synthesizeCausalTfSeries(tfStore, sym, targetTf, cursorEndSec) {
    const tf = TF_SEC[targetTf] ? targetTf : '1H';
    const targetTfSec = TF_SEC[tf];
    const cEnd = Number(cursorEndSec);
    if (!Number.isFinite(cEnd)) return [];

    const rawTarget = readTfBars(tfStore, tf, sym);
    const out = [];
    for (let i = 0; i < rawTarget.length; i++) {
      const b = rawTarget[i];
      if (!b || !Number.isFinite(b.time)) continue;
      if (b.time + targetTfSec > cEnd) break;
      out.push({
        time: b.time,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume || 0,
        forming: false,
      });
    }

    const lastClosedEnd = out.length ? out[out.length - 1].time + targetTfSec : -Infinity;
    if (cEnd > lastClosedEnd && targetTfSec > M15_SEC) {
      const finerOrder = tf === '4H' ? ['1H', '15m'] : ['15m'];
      const tailItems = [];
      let coveredEnd = lastClosedEnd;
      for (const ftf of finerOrder) {
        const fSec = TF_SEC[ftf];
        const fBars = readTfBars(tfStore, ftf, sym);
        if (!fBars.length) continue;
        // 若尚无已收盘主周期柱（防御回退），允许从更细周期整体聚合；否则只收集 lastClosedEnd 之后的尾段
        const startGate = Number.isFinite(coveredEnd) ? coveredEnd : -Infinity;
        for (let i = 0; i < fBars.length; i++) {
          const b = fBars[i];
          if (!b || !Number.isFinite(b.time)) continue;
          if (b.time < startGate) continue;
          if (b.time + fSec > cEnd) break;
          if (b.time < coveredEnd) continue;
          tailItems.push({
            time: b.time,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
            volume: b.volume || 0,
            stepSec: fSec,
          });
          coveredEnd = b.time + fSec;
        }
      }
      if (tailItems.length) {
        const folded = foldTailIntoTfBuckets(tailItems, targetTfSec, cEnd);
        for (const fb of folded) {
          if (out.length && out[out.length - 1].time === fb.time) {
            out[out.length - 1] = fb;
          } else {
            out.push(fb);
          }
        }
      }
    }

    return out;
  }

  /**
   * 计算当前查看周期推进 1 步后的目标截止时刻：
   * - 已对齐 viewTfSec 边界时推进 +viewTfSec；
   * - 处于未收盘大周期柱中间（如 15m 走到 13:15 后切 4H）时，先补齐当前未收盘柱至收盘（16:00）；
   * - 始终不超过 endCapSec（盲测终点截止时刻）。
   */
  function computeNextStepClock(cursorEndSec, viewTfSec, endCapSec = Infinity) {
    const cEnd = Number(cursorEndSec);
    const step = Number(viewTfSec) || H1_SEC;
    const cap = Number.isFinite(endCapSec) ? Number(endCapSec) : Infinity;
    if (!Number.isFinite(cEnd)) return cap;
    if (cEnd >= cap) return cap;
    const rem = ((cEnd % step) + step) % step;
    const rawNext = rem === 0 ? (cEnd + step) : (cEnd + (step - rem));
    return Math.min(cap, rawNext);
  }

  /**
   * 采集 [prevEndSec, nextEndSec) 严格增量区间的撮合 K 线切片（防幽灵止损/止盈）：
   * - 若刚好是完整对齐的一根 viewTf 柱，直接取该根 viewTf 柱；
   * - 若属于未收盘大周期的增量尾段（如 13:15 → 16:00）或盲测终点截断段（如 12:00 → 15:00），
   *   仅切取 [prevEndSec, nextEndSec) 内的细周期非重叠柱按时间顺序逐根撮合，绝不回测开仓前历史价格。
   */
  function collectStepSliceBars(tfStore, symbols, prevEndSec, nextEndSec, viewTf) {
    const syms = normalizeSelectedSymbols(symbols);
    const vTf = TF_SEC[viewTf] ? viewTf : '1H';
    const vSec = TF_SEC[vTf];
    const pEnd = Number(prevEndSec);
    const nEnd = Number(nextEndSec);
    if (!Number.isFinite(pEnd) || !Number.isFinite(nEnd) || nEnd <= pEnd) return [];

    const readAllAt = (tf, openSec) => {
      const barBySym = {};
      let found = 0;
      for (const s of syms) {
        const b = findBarAtOpenTime(readTfBars(tfStore, tf, s), openSec);
        if (b) {
          barBySym[s] = b;
          found++;
        }
      }
      return found === syms.length ? barBySym : null;
    };

    // 快路径：完整对齐的一根 viewTf 柱
    if (pEnd % vSec === 0 && (nEnd - pEnd) === vSec) {
      const full = readAllAt(vTf, pEnd);
      if (full) return [{ barEndSec: nEnd, stepTf: vTf, barBySym: full }];
    }

    // 增量/细粒度铺砖：贪心从大到小选择严格落在 [cur, nEnd] 且对齐 cur 的已缓存周期
    const candTfs = ['4H', '1H', '15m'].filter(tf => TF_SEC[tf] <= vSec);
    const slices = [];
    let cur = pEnd;
    let guard = 0;
    while (cur < nEnd && guard < 256) {
      guard++;
      let picked = false;
      for (const ctf of candTfs) {
        const cSec = TF_SEC[ctf];
        if (cur % cSec !== 0 || cur + cSec > nEnd) continue;
        const barBySym = readAllAt(ctf, cur);
        if (barBySym) {
          slices.push({ barEndSec: cur + cSec, stepTf: ctf, barBySym });
          cur += cSec;
          picked = true;
          break;
        }
      }
      if (!picked) {
        // 遇到个别交易所缺口或某品种缺失时，寻找至少部分品种命中的最小粒度，否则跳过当前最小步长
        let partialPicked = false;
        for (let i = candTfs.length - 1; i >= 0; i--) {
          const ctf = candTfs[i];
          const cSec = TF_SEC[ctf];
          if (cur % cSec !== 0 || cur + cSec > nEnd) continue;
          const barBySym = {};
          let any = false;
          for (const s of syms) {
            const b = findBarAtOpenTime(readTfBars(tfStore, ctf, s), cur);
            if (b) { barBySym[s] = b; any = true; }
          }
          if (any) {
            slices.push({ barEndSec: cur + cSec, stepTf: ctf, barBySym });
            cur += cSec;
            partialPicked = true;
            break;
          }
        }
        if (!partialPicked) {
          const minStep = candTfs.length ? TF_SEC[candTfs[candTfs.length - 1]] : M15_SEC;
          cur = Math.min(nEnd, cur + minStep);
        }
      }
    }
    return slices;
  }

  function _resolveFastSeries(tfStore, sym, targetTf, targetTfSec, cEnd) {
    const rawTarget = readTfBars(tfStore, targetTf, sym);
    const cache = _getRawBarCache(rawTarget);
    if (!cache || !cache.clean.length) return null;
    const closedCount = _upperBoundClosed(cache.times, targetTfSec, cEnd);
    if (closedCount <= 0) return null;
    const lastClosedBar = cache.clean[closedCount - 1];
    const lastClosedEnd = lastClosedBar.time + targetTfSec;
    let formingBar = null;
    if (cEnd > lastClosedEnd && targetTfSec > M15_SEC) {
      const finerOrder = targetTf === '4H' ? ['1H', '15m'] : ['15m'];
      const tailItems = [];
      let coveredEnd = lastClosedEnd;
      for (const ftf of finerOrder) {
        const fSec = TF_SEC[ftf];
        const fRaw = readTfBars(tfStore, ftf, sym);
        const fCache = _getRawBarCache(fRaw);
        if (!fCache || !fCache.clean.length) continue;
        const fClean = fCache.clean;
        const startI = _lowerBoundTime(fCache.times, coveredEnd);
        for (let i = startI; i < fClean.length; i++) {
          const b = fClean[i];
          if (b.time + fSec > cEnd) break;
          if (b.time < coveredEnd) continue;
          tailItems.push({
            time: b.time, open: b.open, high: b.high, low: b.low, close: b.close,
            volume: b.volume || 0, stepSec: fSec,
          });
          coveredEnd = b.time + fSec;
        }
      }
      if (tailItems.length) {
        const folded = foldTailIntoTfBuckets(tailItems, targetTfSec, cEnd);
        if (folded.length > 1) return null;
        if (folded.length === 1) {
          if (folded[0].time === lastClosedBar.time) return null;
          formingBar = folded[0];
        }
      }
    }
    return { cache, closedCount, formingBar, totalLen: closedCount + (formingBar ? 1 : 0) };
  }

  function _mapTsFast(ts, clean, times, closedCount, formingBar, tfSec) {
    const t = Number(ts);
    const step = Number(tfSec) || H1_SEC;
    const totalLen = closedCount + (formingBar ? 1 : 0);
    if (!Number.isFinite(t) || totalLen <= 0) return -1;
    const firstT = clean[0].time;
    const lastBar = formingBar || clean[closedCount - 1];
    if (t < firstT || t >= lastBar.time + step) return -1;
    if (formingBar && t >= formingBar.time) return closedCount;
    let lo = 0;
    let hi = closedCount - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (times[mid] <= t) lo = mid;
      else hi = mid - 1;
    }
    return times[lo] <= t ? lo : -1;
  }

  function _atrFast(clean, closedCount, formingBar, cutIdx, period = 14) {
    if (cutIdx < 1) {
      const b0 = closedCount > 0 ? clean[0] : formingBar;
      return b0 ? Math.max(1e-9, b0.high - b0.low) : 0;
    }
    const start = Math.max(1, cutIdx - period + 1);
    let sum = 0;
    let cnt = 0;
    for (let i = start; i <= cutIdx; i++) {
      const b = i < closedCount ? clean[i] : formingBar;
      const prev = (i - 1) < closedCount ? clean[i - 1] : formingBar;
      const prevC = prev.close;
      sum += Math.max(b.high - b.low, Math.abs(b.high - prevC), Math.abs(b.low - prevC));
      cnt++;
    }
    return cnt > 0 ? sum / cnt : 0;
  }

  function _swingFast(clean, closedCount, formingBar, cutIdx, lookback = 12) {
    const from = Math.max(0, cutIdx - lookback + 1);
    let high = -Infinity;
    let low = Infinity;
    for (let i = from; i <= cutIdx; i++) {
      const b = i < closedCount ? clean[i] : formingBar;
      if (b.high > high) high = b.high;
      if (b.low < low) low = b.low;
    }
    return { high, low };
  }

  /**
   * 局中多周期统一因果帧构建器：
   * 支持在 4H / 1H / 15m 间任意切换并严格以 cursorEndSec 为截止时钟，保证全图/均线/MACD/ATR/Swing/1D 100% 零未来函数。
   */
  function buildMultiTfCausalFrame(drill, cursorEndSec, opts = {}) {
    const symbols = normalizeSelectedSymbols(drill.symbols);
    const baseTf = drill.baseTf || drill.tf || '1H';
    const baseTfSec = TF_SEC[baseTf] || H1_SEC;
    const viewTf = (opts.viewTf && TF_SEC[opts.viewTf]) ? opts.viewTf : baseTf;
    const viewTfSec = TF_SEC[viewTf] || H1_SEC;
    const revealed = !!opts.revealed;
    const maPeriods = parseMaPeriods(opts.maPeriods || DEFAULT_MA_PERIODS);
    const showDailyCtx = opts.showDailyCtx !== false;
    const includeMacd = !!opts.includeMacd;
    const includeMa = opts.includeMa !== false;
    const includeSpark = opts.includeSpark !== false;
    const tailOnlyOpt = !!opts.tailOnly;
    const withIncInfo = !!(opts.withIncInfo || tailOnlyOpt);
    const visSet = opts.visibleSymbols
      ? (opts.visibleSymbols instanceof Set ? opts.visibleSymbols : new Set(opts.visibleSymbols))
      : null;
    const priceSet = opts.priceSymbols
      ? (opts.priceSymbols instanceof Set ? opts.priceSymbols : new Set(opts.priceSymbols))
      : null;
    const lookback = Number.isFinite(opts.lookback) ? opts.lookback : (drill.lookback || DEFAULT_LOOKBACK);
    const warmup = Number.isFinite(opts.warmup) ? opts.warmup : (drill.warmup || DEFAULT_WARMUP);

    // 兼容仅含旧字段（无 tfStore）的 drill 对象
    const tfStore = drill.tfStore || {
      [baseTf]: { tf: baseTf, tfSec: baseTfSec, barsBySym: drill.aligned || {}, timeline: drill.timeline || [], aligned: drill.aligned || {} },
    };

    const startEndSec = Number.isFinite(drill.startEndSec)
      ? drill.startEndSec
      : ((drill.timeline?.[drill.startIdx] ?? 0) + baseTfSec);
    const maxBlindEnd = Number.isFinite(drill.endCapSec)
      ? drill.endCapSec
      : ((drill.timeline?.[Math.min((drill.timeline?.length || 1) - 1, (drill.startIdx || 0) + (drill.forward || DEFAULT_FORWARD))] ?? startEndSec) + baseTfSec);
    const maxRevealEnd = Number.isFinite(drill.revealEndSec)
      ? drill.revealEndSec
      : ((drill.timeline?.[Math.min((drill.timeline?.length || 1) - 1, (drill.startIdx || 0) + (drill.forward || DEFAULT_FORWARD) + (drill.tail ?? DEFAULT_TAIL))] ?? maxBlindEnd) + baseTfSec);

    const clampedClock = Math.max(startEndSec, Math.min(maxBlindEnd, Number(cursorEndSec) || startEndSec));
    const evalClock = revealed
      ? Math.max(startEndSec, Math.min(maxRevealEnd, Number.isFinite(opts.revealedEndSec) ? opts.revealedEndSec : maxRevealEnd))
      : clampedClock;

    const anchorSym = symbols.includes('BTC') ? 'BTC' : symbols[0];
    const perSym = {};
    let anchorStartIdx = 0;
    let anchorVisStartIdx = 0;
    let anchorCutIdx = 0;
    let anchorT0BarTime = Math.floor((startEndSec - 1) / viewTfSec) * viewTfSec;
    let anchorCursorTime = anchorT0BarTime;

    for (const s of symbols) {
      const isVis = !visSet || visSet.has(s);
      if (!isVis && priceSet && !priceSet.has(s) && s !== anchorSym) {
        const fallbackPx = drill.t0CloseBySym?.[s] || 0;
        perSym[s] = {
          sym: s, skippedFull: true, candles: null, causalBars: null, causalCutIdx: -1,
          ma: null, macd: null, atr14: null, swing: null,
          curBar: { time: anchorCursorTime, open: fallbackPx, high: fallbackPx, low: fallbackPx, close: fallbackPx, volume: 0, forming: false },
          clockClose: fallbackPx, t0Close: fallbackPx, pctFromT0: 0, rsVsAnchor: 0, sparkPct: [],
          dailyCtx: null, t0Idx: -1, visStartIdx: 0, t0BarTime: anchorT0BarTime,
        };
        continue;
      }
      const fast = _resolveFastSeries(tfStore, s, viewTf, viewTfSec, evalClock);

      if (fast) {
        const { cache, closedCount, formingBar, totalLen } = fast;
        const clean = cache.clean;
        const cutIdx = totalLen - 1;
        const barAt = idx => (idx < closedCount ? clean[idx] : formingBar);
        const t0Idx = _mapTsFast(startEndSec - 1, clean, cache.times, closedCount, formingBar, viewTfSec);
        const clockIdx = revealed
          ? Math.max(0, _mapTsFast(clampedClock - 1, clean, cache.times, closedCount, formingBar, viewTfSec))
          : cutIdx;
        const visStartIdx = t0Idx >= 0
          ? Math.max(0, t0Idx - lookback)
          : Math.max(0, Math.min(warmup, totalLen - lookback));

        const curBar = barAt(cutIdx);
        const clockBar = barAt(clockIdx) || curBar;
        const t0Close = Number.isFinite(drill.t0CloseBySym?.[s])
          ? drill.t0CloseBySym[s]
          : (t0Idx >= 0 ? barAt(t0Idx).close : curBar.close);
        const pctFromT0 = (evalClock >= startEndSec && t0Close > 0)
          ? ((curBar.close - t0Close) / t0Close) * 100
          : 0;

        const sparkPct = [];
        if (includeSpark && t0Close > 0 && evalClock >= startEndSec) {
          if (t0Idx >= 0 && cutIdx >= t0Idx) {
            for (let i = t0Idx; i <= cutIdx; i++) {
              sparkPct.push(+(((barAt(i).close - t0Close) / t0Close) * 100).toFixed(3));
            }
          } else {
            const baseFast = _resolveFastSeries(tfStore, s, baseTf, baseTfSec, evalClock);
            if (baseFast) {
              const bT0 = _mapTsFast(startEndSec - 1, baseFast.cache.clean, baseFast.cache.times, baseFast.closedCount, baseFast.formingBar, baseTfSec);
              if (bT0 >= 0) {
                for (let i = bT0; i < baseFast.totalLen; i++) {
                  const bb = i < baseFast.closedCount ? baseFast.cache.clean[i] : baseFast.formingBar;
                  sparkPct.push(+(((bb.close - t0Close) / t0Close) * 100).toFixed(3));
                }
              }
            } else {
              const baseBars = synthesizeCausalTfSeries(tfStore, s, baseTf, evalClock);
              const bT0 = mapTimestampToBarIdx(startEndSec - 1, baseBars, baseTfSec);
              if (bT0 >= 0) {
                for (let i = bT0; i < baseBars.length; i++) {
                  sparkPct.push(+(((baseBars[i].close - t0Close) / t0Close) * 100).toFixed(3));
                }
              }
            }
          }
        }

        const t0BarTime = t0Idx >= 0 ? barAt(t0Idx).time : Math.floor((startEndSec - 1) / viewTfSec) * viewTfSec;
        if (s === anchorSym) {
          anchorStartIdx = t0Idx >= 0 ? t0Idx : visStartIdx;
          anchorVisStartIdx = visStartIdx;
          anchorCutIdx = cutIdx;
          anchorT0BarTime = t0BarTime;
          anchorCursorTime = curBar.time;
        }

        if (!isVis) {
          perSym[s] = {
            sym: s,
            skippedFull: true,
            candles: null,
            causalBars: null,
            causalCutIdx: cutIdx,
            ma: null,
            macd: null,
            atr14: null,
            swing: null,
            curBar: { ...curBar },
            clockClose: clockBar.close,
            t0Close,
            pctFromT0: +pctFromT0.toFixed(2),
            rsVsAnchor: 0,
            sparkPct,
            dailyCtx: null,
            t0Idx,
            visStartIdx,
            t0BarTime,
          };
          continue;
        }

        // Precompute/reuse cached SMA & MACD once per raw bar array
        const formingMa = {};
        if (includeMa) {
          for (const p of maPeriods) {
            _getCachedSma(cache, p);
            if (formingBar) formingMa[p] = _formingSmaPoint(cache, closedCount, formingBar, p);
          }
        }
        let formingMacd = null;
        if (includeMacd) {
          _getCachedMacd(cache);
          if (formingBar) formingMacd = _formingMacdPoint(cache, closedCount, formingBar);
        }

        const incInfo = {
          cache,
          viewTf,
          visStartIdx,
          barCount: cutIdx - visStartIdx + 1,
          closedCount,
          hasForming: !!formingBar,
          formingBar,
          formingMa,
          formingMacd,
        };

        const atr14 = _atrFast(clean, closedCount, formingBar, cutIdx, 14);
        const swing = _swingFast(clean, closedCount, formingBar, cutIdx, 12);
        const dailyCtx = showDailyCtx
          ? _buildCausalDailyContextFromParts(clean, closedCount, formingBar, drill.dailyBySym?.[s])
          : null;

        if (tailOnlyOpt) {
          perSym[s] = {
            sym: s,
            tailOnly: true,
            incInfo,
            candles: null,
            causalBars: null,
            causalCutIdx: cutIdx,
            ma: null,
            macd: null,
            atr14,
            swing,
            curBar: { ...curBar },
            clockClose: clockBar.close,
            t0Close,
            pctFromT0: +pctFromT0.toFixed(2),
            rsVsAnchor: 0,
            sparkPct,
            dailyCtx,
            t0Idx,
            visStartIdx,
            t0BarTime,
          };
          continue;
        }

        // Full arrays requested (initial render, TF switch, reveal, newly shown pane, unit tests)
        const candles = clean.slice(visStartIdx, closedCount);
        if (formingBar) candles.push(formingBar);
        const causalBars = formingBar ? clean.slice(0, closedCount).concat([formingBar]) : clean.slice(0, closedCount);

        const ma = {};
        if (includeMa) {
          for (const p of maPeriods) {
            const entry = _getCachedSma(cache, p);
            const fromI = Math.max(p - 1, visStartIdx);
            const arr = fromI < closedCount ? entry.pts.slice(fromI, closedCount) : [];
            if (formingBar && formingMa[p]) arr.push(formingMa[p]);
            ma[p] = arr;
          }
        }
        let macd = null;
        if (includeMacd) {
          const m = _getCachedMacd(cache);
          const dif = visStartIdx < closedCount ? m.difPts.slice(visStartIdx, closedCount) : [];
          const dea = visStartIdx < closedCount ? m.deaPts.slice(visStartIdx, closedCount) : [];
          const hist = visStartIdx < closedCount ? m.histPts.slice(visStartIdx, closedCount) : [];
          if (formingMacd) {
            dif.push(formingMacd.dif);
            dea.push(formingMacd.dea);
            hist.push(formingMacd.hist);
          }
          macd = { dif, dea, hist };
        }

        const entryObj = {
          sym: s,
          candles,
          causalBars,
          causalCutIdx: cutIdx,
          ma,
          macd,
          atr14,
          swing,
          curBar: { ...curBar },
          clockClose: clockBar.close,
          t0Close,
          pctFromT0: +pctFromT0.toFixed(2),
          rsVsAnchor: 0,
          sparkPct,
          dailyCtx,
          t0Idx,
          visStartIdx,
          t0BarTime,
        };
        if (withIncInfo) entryObj.incInfo = incInfo;
        perSym[s] = entryObj;
        continue;
      }

      // Fallback path (rare: closedCount===0 or multi-bucket synthetic gap fill)
      const causalBars = synthesizeCausalTfSeries(tfStore, s, viewTf, evalClock);
      const cutIdx = causalBars.length - 1;
      if (cutIdx < 0) {
        const fallbackPx = drill.t0CloseBySym?.[s] || 0;
        const dummy = { time: anchorT0BarTime, open: fallbackPx, high: fallbackPx, low: fallbackPx, close: fallbackPx, volume: 0, forming: false };
        perSym[s] = {
          sym: s, candles: [], causalBars: [], causalCutIdx: -1,
          ma: {}, macd: null, atr14: null, swing: null,
          curBar: dummy, clockClose: fallbackPx,
          t0Close: fallbackPx, pctFromT0: 0, rsVsAnchor: 0, sparkPct: [], dailyCtx: null,
          t0Idx: -1, visStartIdx: 0, t0BarTime: anchorT0BarTime,
        };
        continue;
      }

      const t0Idx = mapTimestampToBarIdx(startEndSec - 1, causalBars, viewTfSec);
      const clockIdx = revealed
        ? Math.max(0, mapTimestampToBarIdx(clampedClock - 1, causalBars, viewTfSec))
        : cutIdx;
      const visStartIdx = t0Idx >= 0
        ? Math.max(0, t0Idx - lookback)
        : Math.max(0, Math.min(warmup, causalBars.length - lookback));

      const candles = [];
      for (let i = visStartIdx; i <= cutIdx; i++) {
        const b = causalBars[i];
        candles.push({
          time: b.time,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          volume: b.volume,
          forming: !!b.forming,
        });
      }

      const ma = {};
      if (includeMa) {
        for (const p of maPeriods) ma[p] = computeCausalSMA(causalBars, cutIdx, visStartIdx, p);
      }
      const macd = includeMacd ? computeCausalMACD(causalBars, cutIdx, visStartIdx) : null;
      const atr14 = computeCausalATR(causalBars, cutIdx, 14);
      const swing = computeCausalSwing(causalBars, cutIdx, 12);

      const curBar = causalBars[cutIdx];
      const clockBar = causalBars[clockIdx] || curBar;
      const t0Close = Number.isFinite(drill.t0CloseBySym?.[s])
        ? drill.t0CloseBySym[s]
        : (t0Idx >= 0 ? causalBars[t0Idx].close : curBar.close);
      const pctFromT0 = (evalClock >= startEndSec && t0Close > 0)
        ? ((curBar.close - t0Close) / t0Close) * 100
        : 0;

      // 归一化走势 Sparkline：当前周期覆盖 T0 时直接采样，否则回退到 baseTf 因果序列保证完整 T0 → 当前轨迹
      const sparkPct = [];
      if (includeSpark && t0Close > 0 && evalClock >= startEndSec) {
        if (t0Idx >= 0 && cutIdx >= t0Idx) {
          for (let i = t0Idx; i <= cutIdx; i++) {
            sparkPct.push(+(((causalBars[i].close - t0Close) / t0Close) * 100).toFixed(3));
          }
        } else {
          const baseBars = synthesizeCausalTfSeries(tfStore, s, baseTf, evalClock);
          const bT0 = mapTimestampToBarIdx(startEndSec - 1, baseBars, baseTfSec);
          if (bT0 >= 0) {
            for (let i = bT0; i < baseBars.length; i++) {
              sparkPct.push(+(((baseBars[i].close - t0Close) / t0Close) * 100).toFixed(3));
            }
          }
        }
      }

      const dailyCtx = showDailyCtx
        ? buildCausalDailyContext(causalBars, cutIdx, drill.dailyBySym?.[s])
        : null;

      const t0BarTime = t0Idx >= 0 ? causalBars[t0Idx].time : Math.floor((startEndSec - 1) / viewTfSec) * viewTfSec;
      if (s === anchorSym) {
        anchorStartIdx = t0Idx >= 0 ? t0Idx : visStartIdx;
        anchorVisStartIdx = visStartIdx;
        anchorCutIdx = cutIdx;
        anchorT0BarTime = t0BarTime;
        anchorCursorTime = curBar.time;
      }

      perSym[s] = {
        sym: s,
        candles,
        causalBars,
        causalCutIdx: cutIdx,
        ma,
        macd,
        atr14,
        swing,
        curBar: { ...curBar },
        clockClose: clockBar.close,
        t0Close,
        pctFromT0: +pctFromT0.toFixed(2),
        rsVsAnchor: 0,
        sparkPct,
        dailyCtx,
        t0Idx,
        visStartIdx,
        t0BarTime,
      };
    }

    const anchorPct = perSym[anchorSym]?.pctFromT0 ?? 0;
    for (const s of symbols) {
      perSym[s].rsVsAnchor = +(perSym[s].pctFromT0 - anchorPct).toFixed(2);
    }

    const elapsedSec = Math.max(0, clampedClock - startEndSec);
    const totalSpanSec = Math.max(baseTfSec, maxBlindEnd - startEndSec);
    const viewStep = Math.floor(elapsedSec / viewTfSec);
    const viewMaxStep = Math.max(1, Math.round(totalSpanSec / viewTfSec));
    const baseStep = Math.round(elapsedSec / baseTfSec);
    const baseMaxStep = Math.max(1, Math.round(totalSpanSec / baseTfSec));
    const progressFrac = Math.min(1, elapsedSec / totalSpanSec);
    const isForming = symbols.some(s => !!perSym[s]?.curBar?.forming);

    return {
      symbols,
      anchorSym,
      tf: viewTf,
      tfSec: viewTfSec,
      baseTf,
      baseTfSec,
      visStartIdx: anchorVisStartIdx,
      startIdx: anchorStartIdx,
      cutIdx: anchorCutIdx,
      step: viewStep,
      maxStep: viewMaxStep,
      baseStep,
      baseMaxStep,
      elapsedSec,
      totalSpanSec,
      progressFrac,
      isForming,
      cursorTime: anchorCursorTime,
      startTime: anchorT0BarTime,
      t0BarTime: anchorT0BarTime,
      startEndSec,
      clockEndSec: clampedClock,
      cursorEndSec: evalClock,
      revealed,
      perSym,
    };
  }


  // ==================== 5. 多品种并发模拟交易引擎 (Portfolio) ====================

  const STOP_TIER_ORDER = ['bar', 'swing', 'atr'];
  const STOP_TIER_SPEC = {
    bar:   { key: 'L', label: '本根极值', short: '本根', color: '#f59e0b' },
    swing: { key: 'P', label: '前波段',   short: '波段', color: '#0ea5e9' },
    atr:   { key: 'A', label: '1.5×ATR',  short: 'ATR',  color: '#a855f7' },
  };

  /**
   * 与主站 QuickCore.stops 口径一致的严格因果三档止损计算：
   * - bar: 本根极值 (多=bar.low, 空=bar.high)，须严格处于开仓价不利方向；
   * - swing: 前 20 根内最近一个已确认的 5-bar 分型极值 (k+2 <= cutIdx，零未来函数)，找不到则退回前 20 根极值；
   * - atr: 入场价 ∓ 1.5 × ATR(14)。
   */
  function computeThreeTierStops(bars, cutIdx, side = '多', entryPx = null) {
    if (!Array.isArray(bars) || !bars.length || cutIdx < 0 || cutIdx >= bars.length) {
      return { bar: null, swing: null, atr: null };
    }
    const cur = bars[cutIdx];
    const isLong = side !== '空';
    const entry = Number.isFinite(entryPx) && entryPx > 0 ? Number(entryPx) : cur.close;
    if (!Number.isFinite(entry) || entry <= 0) return { bar: null, swing: null, atr: null };
    const prec = calcPrecision(entry);
    const validStop = v => {
      if (!Number.isFinite(v) || v <= 0) return null;
      const r = +Number(v).toFixed(prec);
      if (!(r > 0)) return null;
      return (isLong ? r < entry : r > entry) ? r : null;
    };

    // 1) 本根极值
    const barStop = validStop(isLong ? cur.low : cur.high);

    // 2) 前波段确认分型极值 (左右各 2 根严格确认，右边界 <= cutIdx)
    let rawSwing = null;
    const from = Math.max(2, cutIdx - 20);
    for (let k = cutIdx - 2; k >= from; k--) {
      const x = bars[k];
      const neighbors = [bars[k - 2], bars[k - 1], bars[k + 1], bars[k + 2]];
      const ok = isLong
        ? neighbors.every(y => y && y.low > x.low)
        : neighbors.every(y => y && y.high < x.high);
      const px = isLong ? x.low : x.high;
      if (ok && (isLong ? px < entry : px > entry)) {
        rawSwing = px;
        break;
      }
    }
    if (rawSwing == null) {
      const partStart = Math.max(0, cutIdx - 20);
      let ext = isLong ? Infinity : -Infinity;
      for (let k = partStart; k <= cutIdx; k++) {
        if (isLong && bars[k].low < ext) ext = bars[k].low;
        if (!isLong && bars[k].high > ext) ext = bars[k].high;
      }
      rawSwing = Number.isFinite(ext) ? ext : null;
    }
    const swingStop = validStop(rawSwing);

    // 3) 1.5 × ATR(14)
    const atr = computeCausalATR(bars, cutIdx, 14);
    const atrStop = atr > 0 ? validStop(isLong ? entry - 1.5 * atr : entry + 1.5 * atr) : null;

    return { bar: barStop, swing: swingStop, atr: atrStop };
  }

  function riskAt(entry, stopPx, side, margin, leverage) {
    const en = Number(entry);
    const st = Number(stopPx);
    const mg = Number(margin);
    const lv = Number(leverage);
    if (!(en > 0) || !(st > 0) || !(mg > 0) || !(lv > 0)) return null;
    const dir = side === '空' ? -1 : 1;
    return ((st - en) / en) * dir * lv * mg;
  }

  function calcRiskSizing({ equity, riskPct = 1.5, entry, stop, side = '多', maxLeverage = 10, availMargin = null }) {
    const eq = Number(equity);
    const rp = Number(riskPct);
    const en = Number(entry);
    const st = Number(stop);
    const maxLev = Math.max(1, Math.min(50, Number(maxLeverage) || 10));
    const dir = side === '空' ? -1 : 1;

    if (!Number.isFinite(eq) || eq <= 0 || !Number.isFinite(en) || en <= 0 || !Number.isFinite(st) || st <= 0) {
      return { valid: false, error: '请先选择有效止损位再按风险算仓' };
    }
    const riskPerUnit = (en - st) * dir;
    if (riskPerUnit <= 0) {
      return { valid: false, error: side === '空' ? '空单止损须高于开仓价' : '多单止损须低于开仓价' };
    }
    if (!Number.isFinite(rp) || rp <= 0) {
      return { valid: false, error: '风险比例须大于 0%' };
    }

    const stopDistPct = (riskPerUnit / en) * 100;
    const maxLossU = +(eq * (rp / 100)).toFixed(2);
    const notionalU = maxLossU / (stopDistPct / 100);
    const effectiveLev = notionalU / eq;
    const suggestedLev = Math.min(maxLev, Math.max(1, Math.ceil(effectiveLev)));
    let suggestedMargin = Math.max(1, Math.round(notionalU / suggestedLev));
    if (Number.isFinite(availMargin) && availMargin > 0) {
      suggestedMargin = Math.min(Math.floor(availMargin), suggestedMargin);
    }
    return {
      valid: true,
      stopDistPct: +stopDistPct.toFixed(2),
      maxLossU,
      notionalU: +notionalU.toFixed(2),
      suggestedLev,
      suggestedMargin,
    };
  }

  function calcCausalStopPresets(frameSym, side) {
    if (!frameSym || !frameSym.curBar) return [];
    const bar = frameSym.curBar;
    const close = bar.close;
    const isLong = side !== '空';
    const prec = calcPrecision(close);
    const roundPx = v => +Number(v).toFixed(prec);
    const buf = close * 0.0005;

    const rawBar = isLong ? Math.min(bar.low - buf, close * 0.998) : Math.max(bar.high + buf, close * 1.002);
    const rawSwing = isLong
      ? Math.min((frameSym.swing?.low ?? bar.low) - buf, close * 0.997)
      : Math.max((frameSym.swing?.high ?? bar.high) + buf, close * 1.003);
    const atr = Math.max(frameSym.atr14 || close * 0.008, close * 0.002);
    const rawAtr = isLong ? close - 1.5 * atr : close + 1.5 * atr;

    const mk = (id, label, px) => {
      const p = roundPx(Math.max(1e-8, px));
      const distPct = Math.abs(close - p) / close * 100;
      return { id, label, price: p, distPct: +distPct.toFixed(2) };
    };
    return [
      mk('bar', '本根极值', rawBar),
      mk('swing', '前波段极值', rawSwing),
      mk('atr', '1.5×ATR', rawAtr),
    ];
  }

  function posMarginOf(pos) {
    return pos?.entries?.[0] ? pos.entries[0].capital : 0;
  }

  function posAvgEntryOf(pos) {
    let nv = 0;
    let dn = 0;
    for (const e of pos.entries) {
      const w = e.capital * e.leverage;
      nv += e.price * w;
      dn += w;
    }
    return dn > 0 ? nv / dn : 0;
  }

  function posNotionalOf(pos) {
    let sum = 0;
    for (const e of pos.entries) sum += e.capital * e.leverage;
    return sum;
  }

  function posPnlAt(pos, price) {
    const dir = pos.side === '空' ? -1 : 1;
    let sum = 0;
    for (const e of pos.entries) {
      sum += ((price - e.price) / e.price) * dir * e.leverage * e.capital;
    }
    return sum;
  }

  function posBaseOnlyPnlAt(pos, price) {
    const e0 = pos.entries[0];
    if (!e0) return 0;
    const dir = pos.side === '空' ? -1 : 1;
    return ((price - e0.price) / e0.price) * dir * e0.leverage * e0.capital;
  }

  function ensurePosRisk(pos) {
    if (pos.r0 != null && pos.r0 > 0) return pos.r0;
    if (!Number.isFinite(pos.stop) || pos.stop <= 0) return null;
    const avg = posAvgEntryOf(pos);
    if (!avg) return null;
    const risk = Math.abs(avg - pos.stop) / avg * posNotionalOf(pos);
    if (!Number.isFinite(risk) || risk <= 0) return null;
    pos.r0 = +risk.toFixed(6);
    return pos.r0;
  }

  function posRAt(pos, price) {
    const r0 = ensurePosRisk(pos);
    return r0 ? posPnlAt(pos, price) / r0 : null;
  }

  function posBeState(pos, curPrice) {
    if (!pos || !Number.isFinite(curPrice)) return { ok: false, protected: false, canBe: false, ready: false, avg: 0, r: null };
    const avg = +posAvgEntryOf(pos).toPrecision(7);
    const eps = Math.max(1e-9, Math.abs(avg) * 1e-6);
    const isLong = pos.side !== '空';
    const isProt = Number.isFinite(pos.stop) && (isLong ? pos.stop >= avg - eps : pos.stop <= avg + eps);
    const inProfit = isLong ? curPrice > avg + eps : curPrice < avg - eps;
    const canBe = inProfit && !isProt;
    const r = posRAt(pos, curPrice);
    const ready = canBe && r != null && r >= 1.5;
    return { ok: true, avg, protected: isProt, canBe, ready, r };
  }

  function addBudgetOf(pos, curPrice) {
    if (!pos || !Number.isFinite(curPrice)) return { u: 0, used: 0, avail: 0 };
    const u = posPnlAt(pos, curPrice);
    const used = pos.entries.slice(1).reduce((a, e) => a + e.capital, 0);
    return { u, used, avail: Math.max(0, u - used) };
  }

  function maxDrawdownPct(curve, key = 'eq') {
    if (!Array.isArray(curve) || curve.length < 2) return 0;
    let peak = -Infinity;
    let maxDd = 0;
    for (const pt of curve) {
      const v = Number(pt?.[key]);
      if (!Number.isFinite(v)) continue;
      if (v > peak) peak = v;
      if (peak > 0) {
        const dd = ((peak - v) / peak) * 100;
        if (dd > maxDd) maxDd = dd;
      }
    }
    return +maxDd.toFixed(2);
  }

  function createPortfolio(opts = {}) {
    const capital0 = Math.max(1000, Number(opts.capital0) || DEFAULT_CAPITAL);
    let balance = capital0;
    let cfBalance = capital0;
    let posSeq = 1;
    let hadAdds = false;
    let addPnlRealized = 0;
    let liquidated = false;

    const positions = [];
    const closedTrades = [];
    const curve = [];

    function equityAt(priceBySym) {
      let eq = balance;
      let cf = cfBalance;
      for (const p of positions) {
        const px = priceBySym?.[p.sym];
        const m = posMarginOf(p);
        eq += m;
        cf += m;
        if (Number.isFinite(px)) {
          eq += posPnlAt(p, px);
          cf += posBaseOnlyPnlAt(p, px);
        }
      }
      return { eq: +eq.toFixed(2), cf: +cf.toFixed(2) };
    }

    function recordCurve(step, priceBySym) {
      const { eq, cf } = equityAt(priceBySym);
      if (curve.length && curve[curve.length - 1].step === step) {
        curve[curve.length - 1] = { step, eq, cf };
      } else {
        curve.push({ step, eq, cf });
      }
      return { eq, cf };
    }

    function openPosition({ sym, tf, side, price, t, clockEndSec = null, step = 0, capital, leverage = 5, stop = null, tp = null, tags = [], logic = '' }) {
      const s = String(sym || '').toUpperCase();
      if (!SYMBOLS[s]) return { ok: false, error: '无效品种' };
      const sd = side === '空' ? '空' : '多';
      const px = Number(price);
      const cap = Number(capital);
      const lev = Math.max(1, Math.min(50, Number(leverage) || 5));
      if (!Number.isFinite(px) || px <= 0) return { ok: false, error: '无效成交价' };
      if (!Number.isFinite(cap) || cap <= 0) return { ok: false, error: '开仓保证金必须大于 0' };
      if (cap > balance + 1e-6) return { ok: false, error: `可用余额不足（可用 ${balance.toFixed(1)}U）` };

      const stp = (stop != null && stop !== '' && Number.isFinite(Number(stop)) && Number(stop) > 0) ? Number(stop) : null;
      const take = (tp != null && tp !== '' && Number.isFinite(Number(tp)) && Number(tp) > 0) ? Number(tp) : null;
      if (stp != null) {
        if (sd === '多' && stp >= px) return { ok: false, error: '做多止损价必须低于入场价' };
        if (sd === '空' && stp <= px) return { ok: false, error: '做空止损价必须高于入场价' };
      }
      if (take != null) {
        if (sd === '多' && take <= px) return { ok: false, error: '做多止盈价必须高于入场价' };
        if (sd === '空' && take >= px) return { ok: false, error: '做空止盈价必须低于入场价' };
      }

      const useCap = Math.min(cap, balance);
      balance = +(balance - useCap).toFixed(6);
      cfBalance = +(cfBalance - useCap).toFixed(6);

      const cleanTags = Array.isArray(tags) ? [...new Set(tags.map(x => String(x).trim()).filter(Boolean))] : [];
      const openClk = Number.isFinite(clockEndSec) ? Number(clockEndSec) : null;
      const pos = {
        id: posSeq++,
        sym: s,
        tf: tf || '1H',
        side: sd,
        stop: stp,
        tp: take,
        r0: null,
        maxR: null,
        openedTs: t,
        openedClockEndSec: openClk,
        openedStep: step,
        tags: { entry: cleanTags, exit: [] },
        entries: [{ t, clockEndSec: openClk, step, price: px, capital: useCap, leverage: lev, logic: String(logic || '').trim() }],
      };
      ensurePosRisk(pos);
      positions.push(pos);
      return { ok: true, pos };
    }

    function addPosition(posId, { price, t, clockEndSec = null, step = 0, capital, leverage, logic = '浮盈加仓' }) {
      const pos = positions.find(p => p.id === posId);
      if (!pos) return { ok: false, error: '持仓不存在' };
      const px = Number(price);
      if (!Number.isFinite(px) || px <= 0) return { ok: false, error: '无效加仓价' };
      const budget = addBudgetOf(pos, px);
      const cap = Number(capital);
      if (!Number.isFinite(cap) || cap <= 0) return { ok: false, error: '加仓额必须大于 0' };
      if (cap > budget.avail + 1e-6) return { ok: false, error: `加仓额超出可用浮盈预算（可加 ${budget.avail.toFixed(1)}U）` };
      const lev = Math.max(1, Math.min(50, Number(leverage) || pos.entries[0].leverage));
      const useCap = Math.min(cap, budget.avail);
      const addClk = Number.isFinite(clockEndSec) ? Number(clockEndSec) : null;
      // 浮盈加仓不从可用余额划扣（与 05-journal.js 口径完全一致）
      pos.entries.push({ t, clockEndSec: addClk, step, price: px, capital: useCap, leverage: lev, logic: String(logic || '浮盈加仓').trim() });
      hadAdds = true;
      return { ok: true, pos };
    }

    function updateStopTp(posId, { stop, tp }) {
      const pos = positions.find(p => p.id === posId);
      if (!pos) return { ok: false, error: '持仓不存在' };
      if (stop !== undefined) {
        pos.stop = (stop != null && stop !== '' && Number.isFinite(Number(stop)) && Number(stop) > 0) ? Number(stop) : null;
        ensurePosRisk(pos);
      }
      if (tp !== undefined) {
        pos.tp = (tp != null && tp !== '' && Number.isFinite(Number(tp)) && Number(tp) > 0) ? Number(tp) : null;
      }
      return { ok: true, pos };
    }

    function pushBreakeven(posId, curPrice) {
      const pos = positions.find(p => p.id === posId);
      if (!pos) return { ok: false, reason: 'missing' };
      const st = posBeState(pos, curPrice);
      if (st.protected) return { ok: false, reason: 'already_protected', st };
      if (!st.canBe) return { ok: false, reason: 'not_in_profit', st };
      pos.stop = st.avg;
      ensurePosRisk(pos);
      return { ok: true, pos, avg: st.avg };
    }

    function pushAllBreakeven(priceBySym) {
      const moved = [];
      for (const p of positions) {
        const res = pushBreakeven(p.id, priceBySym?.[p.sym]);
        if (res.ok) moved.push(res);
      }
      return moved;
    }

    function closePosition(posId, { price, t, clockEndSec = null, step = 0, ratio = 1, reason = '手动平仓', exitTags = [], capLossAtMargin = false }) {
      const idx = positions.findIndex(p => p.id === posId);
      if (idx < 0) return { ok: false, error: '持仓不存在' };
      const pos = positions[idx];
      const px = Number(price);
      if (!Number.isFinite(px) || px <= 0) return { ok: false, error: '无效平仓价' };

      const r = Math.max(0.05, Math.min(1, Number(ratio) || 1));
      const isFull = r >= 0.9999;
      const frac = isFull ? 1 : r;

      const avgEntry = posAvgEntryOf(pos);
      const marginAll = posMarginOf(pos);
      const marginClosed = +(marginAll * frac).toFixed(6);
      let rawPnl = posPnlAt(pos, px) * frac;
      let basePnl = posBaseOnlyPnlAt(pos, px) * frac;

      if (capLossAtMargin && rawPnl < -marginClosed) rawPnl = -marginClosed;
      if (capLossAtMargin && basePnl < -marginClosed) basePnl = -marginClosed;

      const addPnl = +(rawPnl - basePnl).toFixed(2);
      const pnlU = +rawPnl.toFixed(2);
      const pnlPct = marginClosed > 0 ? +((pnlU / marginClosed) * 100).toFixed(2) : 0;

      const r0 = ensurePosRisk(pos);
      const rFinal = r0 ? +(posPnlAt(pos, px) / r0).toFixed(2) : null;
      const maxR = pos.maxR != null ? +pos.maxR.toFixed(2) : rFinal;

      balance = +(balance + marginClosed + pnlU).toFixed(6);
      cfBalance = +(cfBalance + marginClosed + basePnl).toFixed(6);
      addPnlRealized = +(addPnlRealized + addPnl).toFixed(2);

      const cleanExitTags = Array.isArray(exitTags) ? [...new Set(exitTags.map(x => String(x).trim()).filter(Boolean))] : [];
      const exitClk = Number.isFinite(clockEndSec) ? Number(clockEndSec) : null;
      const row = {
        pid: pos.id,
        symbol: pos.sym,
        tf: pos.tf,
        side: pos.side,
        entry: +avgEntry.toFixed(calcPrecision(avgEntry)),
        entry_ts: pos.openedTs,
        entry_clock_end_sec: pos.openedClockEndSec ?? null,
        entry_time: fmtBjt(pos.openedTs, true),
        exit_price: +px.toFixed(calcPrecision(px)),
        exit_ts: t,
        exit_clock_end_sec: exitClk,
        exit_time: fmtBjt(t, true),
        step,
        ratio: +frac.toFixed(4),
        partial: !isFull,
        capital: +marginClosed.toFixed(2),
        leverage: pos.entries[0]?.leverage ?? 5,
        pnl_u: pnlU,
        pnl_pct: pnlPct,
        adds: Math.max(0, pos.entries.length - 1),
        add_pnl: addPnl,
        r_final: rFinal,
        max_r: maxR,
        reason: String(reason || '手动平仓'),
        tags: {
          entry: (pos.tags?.entry || []).slice(),
          exit: cleanExitTags.length ? cleanExitTags : [String(reason || '手动平仓')],
        },
        entries: pos.entries.map(e => ({ ...e })),
      };
      closedTrades.push(row);

      if (isFull) {
        positions.splice(idx, 1);
      } else {
        const keep = 1 - frac;
        for (const e of pos.entries) e.capital = +(e.capital * keep).toFixed(6);
        if (pos.r0 != null) pos.r0 = +(pos.r0 * keep).toFixed(6);
      }

      return { ok: true, trade: row };
    }

    /**
     * 每步向后推进时对全部在仓品种同步执行盘中撮合（保守成交原则）：
     * - 同根 K 线同时触及 SL 与 TP 时优先判定触发 SL；
     * - 跳空穿损/穿盈按新 K 线 open 价成交；
     * - 单仓盘中浮亏 >= 保证金触发单仓强平；
     * - 账户总净值 <= 0 触发整体爆仓。
     */
    function onBarAdvance(barBySym, step, opts = {}) {
      const clk = Number.isFinite(opts?.clockEndSec) ? Number(opts.clockEndSec) : null;
      const events = [];
      // 复制 ID 列表，防止遍历中平仓修改原数组
      const ids = positions.map(p => p.id);

      for (const id of ids) {
        const pos = positions.find(p => p.id === id);
        if (!pos) continue;
        const bar = barBySym?.[pos.sym];
        if (!bar) continue;

        const isLong = pos.side !== '空';
        const hasStop = Number.isFinite(pos.stop) && pos.stop > 0;
        const hasTp = Number.isFinite(pos.tp) && pos.tp > 0;

        // 1) 检查止损（同根既打止损又打止盈，保守按止损优先）
        const hitStop = hasStop && (isLong ? bar.low <= pos.stop : bar.high >= pos.stop);
        const hitTp = hasTp && (isLong ? bar.high >= pos.tp : bar.low <= pos.tp);

        if (hitStop) {
          const fillPx = isLong
            ? (bar.open <= pos.stop ? bar.open : pos.stop)
            : (bar.open >= pos.stop ? bar.open : pos.stop);
          const avg = posAvgEntryOf(pos);
          const eps = Math.max(1e-9, avg * 1e-6);
          const isBe = isLong ? pos.stop >= avg - eps : pos.stop <= avg + eps;
          const res = closePosition(pos.id, {
            price: fillPx, t: bar.time, clockEndSec: clk, step, ratio: 1,
            reason: isBe ? '保本/移动止损离场' : '触发止损',
            exitTags: [isBe ? '推保本离场' : '触发止损'],
            capLossAtMargin: true,
          });
          if (res.ok) events.push({ kind: isBe ? 'be' : 'stop', sym: pos.sym, trade: res.trade });
          continue;
        }

        if (hitTp) {
          const fillPx = isLong
            ? (bar.open >= pos.tp ? bar.open : pos.tp)
            : (bar.open <= pos.tp ? bar.open : pos.tp);
          const rBest = posRAt(pos, fillPx);
          if (rBest != null && (pos.maxR == null || rBest > pos.maxR)) pos.maxR = rBest;
          const res = closePosition(pos.id, {
            price: fillPx, t: bar.time, clockEndSec: clk, step, ratio: 1,
            reason: '触发止盈',
            exitTags: ['目标位止盈'],
          });
          if (res.ok) events.push({ kind: 'tp', sym: pos.sym, trade: res.trade });
          continue;
        }

        // 2) 检查单仓盘中强平（最不利极值亏损 >= 保证金）
        const worstPx = isLong ? bar.low : bar.high;
        const margin = posMarginOf(pos);
        if (posPnlAt(pos, worstPx) <= -margin) {
          const res = closePosition(pos.id, {
            price: worstPx, t: bar.time, clockEndSec: clk, step, ratio: 1,
            reason: '单仓爆仓强平',
            exitTags: ['触发止损'],
            capLossAtMargin: true,
          });
          if (res.ok) events.push({ kind: 'liq_pos', sym: pos.sym, trade: res.trade });
          continue;
        }

        // 3) 更新收盘最大盈利 R
        const rClose = posRAt(pos, bar.close);
        if (rClose != null && (pos.maxR == null || rClose > pos.maxR)) pos.maxR = rClose;
      }

      const priceBySym = {};
      for (const s of Object.keys(barBySym || {})) {
        if (barBySym[s]) priceBySym[s] = barBySym[s].close;
      }
      const { eq, cf } = equityAt(priceBySym);
      if (eq <= 0 && !liquidated) {
        liquidated = true;
        while (positions.length) {
          const p = positions[0];
          const b = barBySym?.[p.sym];
          const px = b ? b.close : posAvgEntryOf(p);
          const res = closePosition(p.id, {
            price: px, t: b?.time ?? p.openedTs, clockEndSec: clk, step, ratio: 1,
            reason: '账户爆仓结算', exitTags: ['触发止损'], capLossAtMargin: true,
          });
          if (res.ok) events.push({ kind: 'liq_acct', sym: p.sym, trade: res.trade });
        }
        balance = 0;
      }

      const pt = recordCurve(step, priceBySym);
      return { events, equity: pt.eq, cfEquity: pt.cf, liquidated };
    }

    function settleAll(barBySym, step, reason = '练习结束结算', opts = {}) {
      const clk = Number.isFinite(opts?.clockEndSec) ? Number(opts.clockEndSec) : null;
      const settled = [];
      while (positions.length) {
        const p = positions[0];
        const b = barBySym?.[p.sym];
        const px = b ? b.close : posAvgEntryOf(p);
        const res = closePosition(p.id, {
          price: px, t: b?.time ?? p.openedTs, clockEndSec: clk, step, ratio: 1, reason,
        });
        if (res.ok) settled.push(res.trade);
      }
      const priceBySym = {};
      for (const s of Object.keys(barBySym || {})) {
        if (barBySym[s]) priceBySym[s] = barBySym[s].close;
      }
      const pt = recordCurve(step, priceBySym);
      return { settled, endCapital: pt.eq, cfEndCapital: pt.cf };
    }

    function perSymbolSummary(symbols) {
      const syms = normalizeSelectedSymbols(symbols);
      const map = {};
      for (const s of syms) map[s] = { sym: s, orders: 0, wins: 0, pnl: 0, rSum: 0, rCnt: 0 };

      // 按完整仓位聚合 (与 PracticeCore.positions 口径一致)
      const groups = new Map();
      for (const tr of closedTrades) {
        const key = `${tr.pid}|${tr.symbol}`;
        let g = groups.get(key);
        if (!g) { g = { sym: tr.symbol, pnl: 0, closed: false, rFinal: null }; groups.set(key, g); }
        g.pnl += Number(tr.pnl_u) || 0;
        if (!tr.partial) {
          g.closed = true;
          if (tr.r_final != null) g.rFinal = tr.r_final;
        }
      }
      for (const g of groups.values()) {
        if (!g.closed) continue;
        if (!map[g.sym]) map[g.sym] = { sym: g.sym, orders: 0, wins: 0, pnl: 0, rSum: 0, rCnt: 0 };
        const row = map[g.sym];
        row.orders++;
        if (g.pnl > 0) row.wins++;
        row.pnl = +(row.pnl + g.pnl).toFixed(2);
        if (g.rFinal != null) { row.rSum += g.rFinal; row.rCnt++; }
      }
      return syms.map(s => {
        const r = map[s];
        return {
          sym: s,
          orders: r.orders,
          wins: r.wins,
          winRate: r.orders ? +((r.wins / r.orders) * 100).toFixed(1) : null,
          pnl: r.pnl,
          avgR: r.rCnt ? +(r.rSum / r.rCnt).toFixed(2) : null,
        };
      });
    }

    function buildArchiveRow(meta = {}) {
      const syms = normalizeSelectedSymbols(meta.symbols || ['BTC']);
      const endCapital = +(meta.endCapital ?? balance).toFixed(2);
      const pnl = +(endCapital - capital0).toFixed(2);
      const topicObj = TOPICS.find(t => t.id === meta.topic);
      return {
        id: meta.id ?? Date.now(),
        ts: meta.startWallTs || Date.now(),
        mode: 'crypto_intraday',
        sym: syms.join('+'),
        symbols: syms,
        tf: meta.tf || '1H',
        startTs: meta.startTs || 0,
        endTs: Number.isFinite(meta.endTs) ? meta.endTs : undefined,
        steps: meta.steps || 0,
        maxSteps: meta.maxSteps || DEFAULT_FORWARD,
        capital: capital0,
        capital0,
        endCapital,
        pnl,
        cond: meta.cond || (liquidated ? '爆仓' : '完成'),
        endReason: meta.endReason || (liquidated ? '账户爆仓' : '步数走满'),
        drill: `加密${meta.tf || '1H'}·${topicObj ? topicObj.label : '随机综合'}`,
        topic: meta.topic || 'random',
        era: meta.era || 'all',
        replayMode: meta.replayMode || 'blind',
        desc: meta.desc || `${syms.join('/')} · ${meta.tf || '1H'} 联动练习`,
        transition: meta.transition || '',
        durSec: Math.max(0, Math.round(meta.durSec || 0)),
        marks: Array.isArray(meta.marks) ? meta.marks.slice() : [],
        drawings: Array.isArray(meta.drawings) ? meta.drawings.slice() : [],
        curve: curve.slice(),
        addGain: +addPnlRealized.toFixed(2),
        ddActual: maxDrawdownPct(curve, 'eq'),
        ddCf: maxDrawdownPct(curve, 'cf'),
        hadAdds,
        flag: false,
        perSymbol: perSymbolSummary(syms),
        trades: closedTrades.slice(),
        research: null,
      };
    }

    return {
      get capital0() { return capital0; },
      get balance() { return +balance.toFixed(2); },
      get cfBalance() { return +cfBalance.toFixed(2); },
      get positions() { return positions; },
      get closedTrades() { return closedTrades; },
      get curve() { return curve; },
      get hadAdds() { return hadAdds; },
      get addPnlRealized() { return addPnlRealized; },
      get liquidated() { return liquidated; },
      equityAt,
      recordCurve,
      openPosition,
      addPosition,
      updateStopTp,
      pushBreakeven,
      pushAllBreakeven,
      closePosition,
      onBarAdvance,
      settleAll,
      perSymbolSummary,
      buildArchiveRow,
    };
  }

  /**
   * 计算移动端双图同屏时的稳定品种对：
   * - 聚焦非 BTC 且 BTC 在已选列表内时，默认以 BTC 作大饼参照；聚焦 BTC 时默认配对下一个品种（ETH）。
   * - 返回的 pair 严格保持 symbols 原始顺序，切换聚焦品种时上下图不会跳动互换。
   */
  function resolveDualPair(symbols, focusSym, compareSym) {
    const syms = Array.isArray(symbols) && symbols.length ? symbols.slice() : ['BTC'];
    const focus = syms.includes(focusSym) ? focusSym : syms[0];
    if (syms.length <= 1) return { pair: [focus], focusSym: focus, compareSym: null };
    let cmp = (compareSym && syms.includes(compareSym) && compareSym !== focus) ? compareSym : null;
    if (!cmp) {
      cmp = (focus !== 'BTC' && syms.includes('BTC'))
        ? 'BTC'
        : (syms.find(s => s !== focus) || null);
    }
    const chosen = new Set([focus, cmp].filter(Boolean));
    const pair = syms.filter(s => chosen.has(s));
    return { pair, focusSym: focus, compareSym: cmp };
  }

  /**
   * 移动端视图模式循环：1 品种固定 single；2 品种 single ↔ dual；3 品种 single → dual → all → single。
   */
  function nextMobileLayout(currentLayout, symbolCount) {
    const n = Number(symbolCount) || 0;
    if (n <= 1) return 'single';
    if (n === 2) return currentLayout === 'dual' ? 'single' : 'dual';
    if (currentLayout === 'single') return 'dual';
    if (currentLayout === 'dual') return 'all';
    return 'single';
  }

  /**
   * 移动端底部单手品种快切：按 symbols 顺序轮切焦点；双图模式下保留原焦点为对比图，连点可顺滑遍历全组合。
   */
  function cycleMobileSymbol(symbols, focusSym, compareSym, mobileLayout = 'single') {
    const syms = Array.isArray(symbols) && symbols.length ? symbols.slice() : ['BTC'];
    const curFocus = syms.includes(focusSym) ? focusSym : syms[0];
    if (syms.length <= 1) return { focusSym: curFocus, compareSym: null };
    const idx = syms.indexOf(curFocus);
    const nextFocus = syms[(idx + 1) % syms.length];
    if (mobileLayout === 'dual') {
      const nextCompare = curFocus !== nextFocus ? curFocus : (syms.find(s => s !== nextFocus) || null);
      return { focusSym: nextFocus, compareSym: nextCompare };
    }
    const nextCompare = (compareSym && syms.includes(compareSym) && compareSym !== nextFocus)
      ? compareSym
      : resolveDualPair(syms, nextFocus, null).compareSym;
    return { focusSym: nextFocus, compareSym: nextCompare };
  }

  /**
   * 3 品种双图模式下，点击某窗格标题 [⇄] 将该窗格直接替换为未展示的第 3 品种，另一张对比图锁定不动。
   */
  function swapDualPaneSymbol(symbols, focusSym, compareSym, slotSym) {
    const syms = Array.isArray(symbols) && symbols.length ? symbols.slice() : ['BTC'];
    const base = resolveDualPair(syms, focusSym, compareSym);
    if (syms.length < 3 || !base.pair.includes(slotSym)) {
      return { focusSym: base.focusSym, compareSym: base.compareSym, pair: base.pair };
    }
    const hiddenSym = syms.find(s => !base.pair.includes(s));
    if (!hiddenSym) return { focusSym: base.focusSym, compareSym: base.compareSym, pair: base.pair };
    const otherVisible = base.pair.find(s => s !== slotSym);
    const nextFocus = slotSym === base.focusSym ? hiddenSym : base.focusSym;
    const nextCompare = slotSym === base.focusSym ? otherVisible : hiddenSym;
    const next = resolveDualPair(syms, nextFocus, nextCompare);
    return { focusSym: next.focusSym, compareSym: next.compareSym, pair: next.pair };
  }

  /**
   * 计算加密货币复盘工坊的自适应视口排布（纯函数）。
   * - 窄屏 (<=768px) 或矮横屏 (height<=500 且横屏) 进入紧凑极简模式；
   * - 紧凑模式支持 single（默认单图）/ dual（上下双图 50/50，横屏左右双图）/ all（三图）；向后兼容 mobileMulti；
   * - 桌面端 (>768px 且非矮横屏) 完全保留原有 layout2/layout3 与 zoomSym 行为。
   */
  function resolveCompactLayout(opts = {}) {
    const width = Number(opts.width) || 0;
    const height = Number(opts.height) || 0;
    const coarsePointer = !!opts.coarsePointer;
    const symbols = Array.isArray(opts.symbols) && opts.symbols.length
      ? opts.symbols.slice()
      : ['BTC'];
    const n = symbols.length;
    const focusSym = symbols.includes(opts.focusSym) ? opts.focusSym : symbols[0];
    const zoomSym = opts.zoomSym && symbols.includes(opts.zoomSym) ? opts.zoomSym : null;
    const rawLay = opts.mobileLayout;
    const reqMobileLayout = (rawLay === 'single' || rawLay === 'dual' || rawLay === 'all')
      ? rawLay
      : (opts.mobileMulti ? 'all' : 'single');
    const layout2 = opts.layout2 === 'row' ? 'row' : 'col';
    const layout3 = opts.layout3 === 'focus' ? 'focus' : 'col';

    const isLandscape = height > 0 && height <= 500 && width > height && (width <= 960 || coarsePointer);
    const isCompact = (width > 0 && width <= 768) || isLandscape;
    const isTablet = !isCompact && width > 0 && width <= 960;

    if (!isCompact) {
      if (zoomSym) {
        return {
          isCompact: false, isLandscape: false, isTablet,
          mobileLayout: 'single', singlePane: true, gridClass: 'cd-grid-zoom',
          visibleSymbols: [zoomSym], focusSym, compareSym: null, scrollable: false,
        };
      }
      if (n <= 1) {
        return {
          isCompact: false, isLandscape: false, isTablet,
          mobileLayout: 'single', singlePane: true, gridClass: 'cd-grid-1',
          visibleSymbols: symbols, focusSym, compareSym: null, scrollable: false,
        };
      }
      const gridClass = n === 2
        ? (layout2 === 'row' ? 'cd-grid-2-row' : 'cd-grid-2-col')
        : (layout3 === 'focus' ? 'cd-grid-3-focus' : 'cd-grid-3-col');
      const scrollable = isTablet && gridClass !== 'cd-grid-2-row';
      return {
        isCompact: false, isLandscape: false, isTablet,
        mobileLayout: 'all', singlePane: false, gridClass,
        visibleSymbols: symbols, focusSym, compareSym: null, scrollable,
      };
    }

    if (n <= 1) {
      return {
        isCompact: true, isLandscape, isTablet: false,
        mobileLayout: 'single', singlePane: true, gridClass: 'cd-grid-1',
        visibleSymbols: symbols, focusSym, compareSym: null, scrollable: false,
      };
    }
    if (zoomSym) {
      return {
        isCompact: true, isLandscape, isTablet: false,
        mobileLayout: 'single', singlePane: true, gridClass: 'cd-grid-zoom',
        visibleSymbols: [zoomSym], focusSym: zoomSym, compareSym: null, scrollable: false,
      };
    }

    const dual = resolveDualPair(symbols, focusSym, opts.compareSym);
    const effLayout = (reqMobileLayout === 'all' && n === 2) ? 'dual' : reqMobileLayout;

    if (effLayout === 'single') {
      return {
        isCompact: true, isLandscape, isTablet: false,
        mobileLayout: 'single', singlePane: true, gridClass: 'cd-grid-1',
        visibleSymbols: [focusSym], focusSym, compareSym: dual.compareSym, scrollable: false,
      };
    }

    if (effLayout === 'dual') {
      return {
        isCompact: true, isLandscape, isTablet: false,
        mobileLayout: 'dual', singlePane: false,
        gridClass: isLandscape ? 'cd-grid-2-col' : 'cd-grid-2-row',
        visibleSymbols: dual.pair, focusSym: dual.focusSym, compareSym: dual.compareSym,
        scrollable: false,
      };
    }

    // effLayout === 'all' (n >= 3)
    if (isLandscape) {
      return {
        isCompact: true, isLandscape: true, isTablet: false,
        mobileLayout: 'all', singlePane: false,
        gridClass: 'cd-grid-3-col',
        visibleSymbols: symbols, focusSym, compareSym: dual.compareSym, scrollable: false,
      };
    }
    return {
      isCompact: true, isLandscape: false, isTablet: false,
      mobileLayout: 'all', singlePane: false, gridClass: 'cd-grid-mob-stack',
      visibleSymbols: symbols, focusSym, compareSym: dual.compareSym, scrollable: true,
    };
  }

  /**
   * 计算图表十字光标相对最新收盘价的波动幅度、绝对价差与回溯根数。
   * 当光标位于最新 K 线右侧空白区时，barIdx 为 null/undefined，barsBack 为 0。
   */
  function calcCursorDist(cursorPx, refPx, barIdx = null, totalBars = 0) {
    const px = Number(cursorPx);
    const ref = Number(refPx);
    if (!Number.isFinite(px) || !Number.isFinite(ref) || ref <= 0) return null;
    const dp = px - ref;
    const pct = (dp / ref) * 100;
    const n = Math.max(0, Math.floor(Number(totalBars) || 0));
    let barsBack = 0;
    if (barIdx != null && Number.isFinite(Number(barIdx)) && n > 0) {
      const idx = Math.floor(Number(barIdx));
      if (idx >= 0 && idx < n) barsBack = Math.max(0, n - 1 - idx);
    }
    return {
      price: px,
      refPrice: ref,
      dp,
      pct,
      isUp: dp >= 0,
      barsBack,
    };
  }

  return {
    M15_SEC, H1_SEC, H4_SEC, DAY_SEC,
    DEFAULT_WARMUP, DEFAULT_LOOKBACK, DEFAULT_FORWARD, DEFAULT_TAIL,
    DEFAULT_CAPITAL, DEFAULT_MA_PERIODS,
    SYMBOL_ORDER, SYMBOLS, TF_LIST, TF_SEC, TF_BINANCE, TF_OKX,
    ERAS, TOPICS, CRYPTO_ENTRY_TAGS, CRYPTO_EXIT_TAGS,
    calcPrecision, fmtBjt, fmtBjtAxis, fmtRelativeStep,
    normalizeSelectedSymbols, effectiveInceptionSec, parseMaPeriods,
    mergeBars, parseOhlcvRows, fetchBinanceRange, fetchOkxRange, fetchSymbolRange, fetchDailySeries,
    countGaps, alignMultiSymbolSeries, alignSymbolOntoTimeline,
    computeEraBounds, pickDailyAnchors, scoreCandidateWindow, pickDrillStartIndex,
    computeCausalSMA, computeCausalMACD, computeCausalATR, computeCausalSwing,
    buildCausalDailyContext, buildCausalFrame,
    mapTimestampToBarIdx, mapTimestampToBarTime, synthesizeCausalTfSeries,
    computeNextStepClock, collectStepSliceBars, buildMultiTfCausalFrame,
    STOP_TIER_ORDER, STOP_TIER_SPEC, computeThreeTierStops, riskAt, calcRiskSizing,
    calcCausalStopPresets, posMarginOf, posAvgEntryOf, posNotionalOf, posPnlAt, posRAt,
    posBeState, addBudgetOf, maxDrawdownPct, createPortfolio,
    resolveDualPair, nextMobileLayout, cycleMobileSymbol, swapDualPaneSymbol,
    resolveCompactLayout, calcCursorDist,
  };
});
