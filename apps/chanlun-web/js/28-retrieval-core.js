// js/28-retrieval-core.js — 量化形态与结构混合检索引擎（UMD, 零 DOM 依赖, 严格因果零未来函数）
// 核心能力:
//   1. 严格因果 (<= t0Idx) 多尺度形态特征（斜率-残差解耦 + 开放起点/固定终点T0带状DTW + 独立裸K微结构）
//   2. 22 维缠论/技术结构特征（均线几何/乖离 + 因果分型笔与中枢位置 + 窄幅箱体 + MACD/背离 + 缺失值掩码量能 + 大周期/周末/RS）
//   3. 对称自动标签 IDF 召回 + TagRegistry 语义层级匹配（零自定义标签逆向惩罚，事后面严禁参与打分）
//   4. 经验分位校准 (p85 / p95 / p99) + 20 根时间窗 NMS + 三重盲测防剧透（同品种60根/同题重叠/同组跨资产15根）
//   5. 统一因果结构止损 marketOutcome（5/20/60 根）+ 多空分离汇总 + Wilson 95% 置信区间
(function (root) {
  'use strict';

  const VERSION = 'retrieval-core/2';
  const FEATURE_VERSION = 2;

  const _reqCache = Object.create(null);
  function _tryReq(rel) {
    if (typeof require !== 'function') return null;
    if (rel in _reqCache) return _reqCache[rel];
    try { _reqCache[rel] = require(rel); } catch { _reqCache[rel] = null; }
    return _reqCache[rel];
  }
  const _ms = () => root.MarketShared || _tryReq('./00-market-shared.js');
  const _quick = () => root.QuickCore || _tryReq('./06-quick-core.js');
  const _reg = () => root.TagRegistry || _tryReq('./06-tag-registry.js');

  const CAUSAL_FACETS_FALLBACK = new Set(['ctx', 'rg.pre', 'vol', 'loc', 'trg', 'cfm', 'xa', 'play']);

  const TF_SEC = Object.freeze({
    '1m': 60, '5m': 300, '15m': 900, '30m': 1800,
    '1H': 3600, '1h': 3600, '2H': 7200, '2h': 7200,
    '4H': 14400, '4h': 14400, '6H': 21600, '12H': 43200,
    '1D': 86400, '1d': 86400, '1W': 604800, '1w': 604800,
  });

  const CRYPTO_SYMS = new Set([
    'BTC', 'ETH', 'SOL', 'PEPE', 'HYPE', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'SUI',
    'OP', 'ARB', 'WIF', 'LDO', 'ORDI', 'TON', 'NEAR', 'APT', 'AAVE', 'UNI', 'DOT', 'LTC', 'BCH',
    'FIL', 'ATOM', 'INJ', 'TIA', 'SEI', 'WLD', 'RNDR', 'RENDER', 'MATIC', 'POL', 'TRUMP', 'ENA',
    '1000PEPE', '1000SHIB', '1000BONK', '1000FLOKI',
  ]);
  const METALS_SYMS = new Set(['XAUUSD', 'XAGUSD', 'GC', 'SI', 'GLD', 'SLV']);
  const FX_BOND_SYMS = new Set(['TLT', 'USDJPY', 'EURUSD', 'DXY']);
  const HK_SYMS = new Set(['HSI', '0700_HK', '9988_HK']);
  const CN_SYMS = new Set(['399006_SZ', '000688_SS', '600519_SS', '002460_SZ', '300750_SZ', '600900_SS', '000333_SZ', '603259_SS', '300033_SZ']);

  const HORIZONS = Object.freeze([5, 20, 60]);
  const MESO_WIN = 24;
  const MESO_SEGS = 12;
  const MACRO_WIN = 64;
  const MACRO_SEGS = 16;
  const DTW_MAX_WIN = 32;
  const DTW_QUERY_WIN = 24;
  const MICRO_WIN = 6;
  const STRUCT_DIMS = 22;

  const STRUCT_WEIGHTS = new Float32Array([
    // [0..5] MA geometry (6)
    1.25, 1.05, 0.90, 1.00, 0.85, 1.10,
    // [6..11] Causal swing / Zhongshu / Key levels (6)
    1.10, 0.85, 1.05, 1.20, 0.95, 0.95,
    // [12..15] MACD momentum & divergence (4)
    0.90, 0.95, 0.75, 1.15,
    // [16..18] Volatility, efficiency, volume (3)
    0.95, 1.00, 0.85,
    // [19..21] Range pos20, HTF trend, RS (3)
    1.05, 1.25, 0.80,
  ]);

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  const _TF_NORM_MAP = Object.freeze({
    '1m': '1m', '1M': '1m', '5m': '5m', '5M': '5m', '15m': '15m', '15M': '15m', '30m': '30m', '30M': '30m',
    '1h': '1H', '1H': '1H', '2h': '2H', '2H': '2H', '4h': '4H', '4H': '4H', '6h': '6H', '6H': '6H', '12h': '12H', '12H': '12H',
    '1d': '1D', '1D': '1D', '1w': '1W', '1W': '1W',
  });
  function tfNorm(tf) {
    if (typeof tf === 'string' && _TF_NORM_MAP[tf]) return _TF_NORM_MAP[tf];
    const raw = String(tf || '1D').trim();
    return _TF_NORM_MAP[raw] || raw || '1D';
  }

  function tfToSec(tf) {
    if (typeof tf === 'number' && Number.isFinite(tf) && tf > 0) return tf;
    if (typeof tf === 'string' && TF_SEC[tf]) return TF_SEC[tf];
    const n = tfNorm(tf);
    return TF_SEC[n] || 86400;
  }

  function tfFamilyOf(tf) {
    const sec = tfToSec(tf);
    return sec < 86400 ? 'intraday' : 'swing';
  }

  const _symBaseCache = new Map();
  function normSymBase(raw) {
    if (!raw) return '';
    if (typeof raw === 'string') {
      const hit = _symBaseCache.get(raw);
      if (hit !== undefined) return hit;
    }
    let s = String(raw).trim().toUpperCase();
    if (!s) return '';
    if (s.includes('/')) s = s.split('/')[0];
    s = s.replace(/(-USDT-SWAP|-USD-SWAP|-PERP|PERP|USDT|BUSD|USDC|-USD)$/i, '');
    s = s.replace(/^1000([A-Z]{2,})$/, '$1');
    if (typeof raw === 'string' && _symBaseCache.size < 4096) _symBaseCache.set(raw, s);
    return s;
  }

  function marketGroupOf(sym) {
    const raw = String(sym || '').trim().toUpperCase();
    const base = normSymBase(raw);
    if (!base) return 'other';
    if (/USDT|BUSD|USDC|-SWAP$/i.test(raw) || CRYPTO_SYMS.has(base)) return 'crypto';
    if (METALS_SYMS.has(base) || METALS_SYMS.has(raw)) return 'metals';
    if (FX_BOND_SYMS.has(base) || FX_BOND_SYMS.has(raw)) return 'fx_bond';
    if (HK_SYMS.has(raw) || /_HK$/i.test(raw)) return 'hk_equity';
    if (CN_SYMS.has(raw) || /_(SS|SZ)$/i.test(raw)) return 'cn_equity';
    return 'us_equity';
  }

  function isCausalFacet(facet) {
    const reg = _reg();
    if (reg && typeof reg.isCausalFacet === 'function') return reg.isCausalFacet(facet);
    return CAUSAL_FACETS_FALLBACK.has(facet);
  }

  // ==================== 1. K 线统一读取（零未来函数切片） ====================

  function _readBar(b) {
    if (!b) return null;
    if (Array.isArray(b)) {
      if (b.length < 5) return null;
      const t = Number(b[0]), o = Number(b[1]), h = Number(b[2]), l = Number(b[3]), c = Number(b[4]);
      const v = b.length >= 6 && b[5] != null && b[5] !== '' ? Number(b[5]) : null;
      if (!(o > 0 && h > 0 && l > 0 && c > 0) || !Number.isFinite(t)) return null;
      return [t, o, Math.max(h, o, c, l), Math.min(l, o, c, h), c, (Number.isFinite(v) && v >= 0) ? v : null];
    }
    const t = Number(b.time ?? b.t), o = Number(b.open ?? b.o), h = Number(b.high ?? b.h), l = Number(b.low ?? b.l), c = Number(b.close ?? b.c);
    const vr = b.volume ?? b.vol ?? b.v;
    const v = vr != null && vr !== '' ? Number(vr) : null;
    if (!(o > 0 && h > 0 && l > 0 && c > 0) || !Number.isFinite(t)) return null;
    return [t, o, Math.max(h, o, c, l), Math.min(l, o, c, h), c, (Number.isFinite(v) && v >= 0) ? v : null];
  }

  function normalizeBarsCausal(rawBars, t0Idx = null) {
    if (!Array.isArray(rawBars) || !rawBars.length) return [];
    const end = (t0Idx == null || !Number.isInteger(t0Idx))
      ? rawBars.length - 1
      : Math.max(-1, Math.min(rawBars.length - 1, t0Idx));
    if (end < 0) return [];
    // 仅截取尾部最多 240 根做因果计算，确保 O(1) 延迟与零未来函数
    const start = Math.max(0, end - 239);
    const out = [];
    for (let i = start; i <= end; i++) {
      const nb = _readBar(rawBars[i]);
      if (nb) out.push(nb);
    }
    return out;
  }

  function normalizeAllBars(rawBars) {
    if (!Array.isArray(rawBars) || !rawBars.length) return [];
    const out = [];
    for (let i = 0; i < rawBars.length; i++) {
      const nb = _readBar(rawBars[i]);
      if (nb) out.push(nb);
    }
    return out;
  }

  function _sma(bars, p, end = bars.length) {
    if (end < p || p <= 0) return null;
    let s = 0;
    for (let i = end - p; i < end; i++) s += bars[i][4];
    return s / p;
  }

  function _atrMean(bars, p, end = bars.length) {
    if (end < 2) return bars[0] ? Math.max(bars[0][2] - bars[0][3], bars[0][4] * 1e-4) : null;
    const len = Math.min(p, end - 1);
    let s = 0;
    for (let i = end - len; i < end; i++) {
      const b = bars[i], pc = bars[i - 1][4];
      s += Math.max(b[2] - b[3], Math.abs(b[2] - pc), Math.abs(b[3] - pc));
    }
    return len > 0 ? s / len : null;
  }

  function _atrPctMean(bars, p, end = bars.length) {
    if (end < 2) return 0.02;
    const len = Math.min(p, end - 1);
    let s = 0, cnt = 0;
    for (let i = end - len; i < end; i++) {
      const b = bars[i], pc = bars[i - 1][4];
      if (!(b[4] > 0)) continue;
      const tr = Math.max(b[2] - b[3], Math.abs(b[2] - pc), Math.abs(b[3] - pc));
      s += tr / b[4];
      cnt++;
    }
    return cnt > 0 ? Math.max(s / cnt, 1e-4) : 0.02;
  }

  // ==================== 2. 形态分解（斜率-残差解耦 + PAA + 因果 DTW 序列） ====================

  function _paaAndDetrend(bars, winLen, segCount, atrPct) {
    const n = bars.length;
    if (n < 4) return { valid: false, slope: 0, residMag: 0, resid: new Float32Array(segCount) };
    const useLen = Math.min(winLen, n);
    const start = n - useLen;
    const baseC = bars[start][4];
    const scale = Math.max(atrPct || 0.01, 1e-4);
    const series = new Float64Array(useLen);
    for (let i = 0; i < useLen; i++) {
      series[i] = Math.log(bars[start + i][4] / baseC) / scale;
    }

    // PAA 线性插值重采样至 segCount 段
    const paa = new Float64Array(segCount);
    for (let s = 0; s < segCount; s++) {
      const f0 = (s / segCount) * useLen;
      const f1 = ((s + 1) / segCount) * useLen;
      const i0 = Math.floor(f0);
      const i1 = Math.min(useLen, Math.max(i0 + 1, Math.ceil(f1)));
      let sum = 0;
      for (let k = i0; k < i1; k++) sum += series[k];
      paa[s] = sum / Math.max(1, i1 - i0);
    }

    // OLS 线性拟合 y = a + b * u, u in [-1, 1]
    let sumY = 0, sumUY = 0, sumUU = 0;
    const denom = segCount > 1 ? segCount - 1 : 1;
    for (let s = 0; s < segCount; s++) {
      const u = (2 * s) / denom - 1;
      sumY += paa[s];
      sumUY += u * paa[s];
      sumUU += u * u;
    }
    const meanY = sumY / segCount;
    const slope = sumUU > 1e-9 ? sumUY / sumUU : 0;

    const rawResid = new Float64Array(segCount);
    let sq = 0;
    for (let s = 0; s < segCount; s++) {
      const u = (2 * s) / denom - 1;
      const r = paa[s] - (meanY + slope * u);
      rawResid[s] = r;
      sq += r * r;
    }
    const rms = Math.sqrt(sq / segCount);
    const norm = Math.sqrt(sq);
    const resid = new Float32Array(segCount);
    if (norm > 1e-5) {
      for (let s = 0; s < segCount; s++) resid[s] = rawResid[s] / norm;
    }
    return {
      valid: useLen >= Math.min(winLen, 8),
      slope: clamp(slope / Math.sqrt(Math.max(useLen, 4)), -3, 3),
      residMag: clamp(rms / Math.sqrt(Math.max(useLen, 4)), 0, 3),
      resid,
    };
  }

  // 构建用于开放起点/固定终点T0 DTW 的因果轨迹（长度为 min(DTW_MAX_WIN, n)，末项严格为 T0）
  // 使用对数收益相对 T0 的 ATR60% 标准化步进累积，具有 100% 价格尺度不变性
  function _buildDtwSeq(bars, atrPct) {
    const n = bars.length;
    const len = Math.min(DTW_MAX_WIN, n);
    const start = n - len;
    const lastC = bars[n - 1][4];
    const scale = Math.max(atrPct || 0.01, 1e-4);
    const seq = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      seq[i] = clamp(Math.log(bars[start + i][4] / lastC) / (scale * 3), -4, 4);
    }
    return seq;
  }

  function _buildMicroAnatomy(bars, atr14) {
    const n = bars.length;
    const len = Math.min(MICRO_WIN, n);
    const start = n - len;
    const out = new Float32Array(MICRO_WIN * 4);
    const scale = Math.max(atr14 || 1e-6, bars[n - 1][4] * 1e-4);
    const pad = MICRO_WIN - len;
    for (let i = 0; i < len; i++) {
      const b = bars[start + i];
      const rng = Math.max(b[2] - b[3], scale * 0.05);
      const body = clamp((b[4] - b[1]) / scale, -3, 3);
      const upW = clamp((b[2] - Math.max(b[1], b[4])) / scale, 0, 3);
      const dnW = clamp((Math.min(b[1], b[4]) - b[3]) / scale, 0, 3);
      const cPos = clamp(((b[4] - b[3]) / rng) * 2 - 1, -1, 1);
      const off = (pad + i) * 4;
      out[off] = body;
      out[off + 1] = upW;
      out[off + 2] = dnW;
      out[off + 3] = cPos;
    }
    return out;
  }

  // ==================== 3. 因果缠论分型笔/中枢 + 窄幅箱体 + MACD 背离 ====================

  function _causalSwingStructure(bars, atr14) {
    const n = bars.length;
    const lastC = bars[n - 1][4];
    const thr = Math.max(atr14 * 1.8, lastC * 0.008);
    // 严格因果 ATR ZigZag 扫描（只读 0..n-1）
    const pivots = []; // { idx, price, kind: 1(high)|-1(low) }
    let dir = 0;
    let extIdx = 0;
    let extHi = bars[0][2], extHiIdx = 0;
    let extLo = bars[0][3], extLoIdx = 0;

    for (let i = 1; i < n; i++) {
      const hi = bars[i][2], lo = bars[i][3];
      if (dir === 0) {
        if (hi > extHi) { extHi = hi; extHiIdx = i; }
        if (lo < extLo) { extLo = lo; extLoIdx = i; }
        if (extHi - lo >= thr && extHiIdx < i) {
          pivots.push({ idx: extHiIdx, price: extHi, kind: 1 });
          dir = -1;
          extLo = lo; extLoIdx = i; extIdx = i;
        } else if (hi - extLo >= thr && extLoIdx < i) {
          pivots.push({ idx: extLoIdx, price: extLo, kind: -1 });
          dir = 1;
          extHi = hi; extHiIdx = i; extIdx = i;
        }
      } else if (dir === 1) {
        if (hi >= extHi) { extHi = hi; extHiIdx = i; }
        if (extHi - lo >= thr && extHiIdx < i) {
          pivots.push({ idx: extHiIdx, price: extHi, kind: 1 });
          dir = -1;
          extLo = lo; extLoIdx = i; extIdx = i;
        }
      } else {
        if (lo <= extLo) { extLo = lo; extLoIdx = i; }
        if (hi - extLo >= thr && extLoIdx < i) {
          pivots.push({ idx: extLoIdx, price: extLo, kind: -1 });
          dir = 1;
          extHi = hi; extHiIdx = i; extIdx = i;
        }
      }
    }

    const strokeDir = dir !== 0 ? dir : (lastC >= bars[Math.max(0, n - 5)][4] ? 1 : -1);
    const lastPivot = pivots.length ? pivots[pivots.length - 1] : { idx: 0, price: bars[0][4], kind: -strokeDir };
    const strokeProgressAtr = clamp((lastC - lastPivot.price) / Math.max(atr14 * 6, 1e-6), -1, 1);

    let hhhlScore = 0;
    const highs = pivots.filter(p => p.kind === 1);
    const lows = pivots.filter(p => p.kind === -1);
    if (highs.length >= 2 && lows.length >= 2) {
      const hh = highs[highs.length - 1].price > highs[highs.length - 2].price;
      const hl = lows[lows.length - 1].price > lows[lows.length - 2].price;
      const lh = highs[highs.length - 1].price < highs[highs.length - 2].price;
      const ll = lows[lows.length - 1].price < lows[lows.length - 2].price;
      if (hh && hl) hhhlScore = 1;
      else if (lh && ll) hhhlScore = -1;
      else hhhlScore = (hh ? 0.35 : -0.35) + (hl ? 0.35 : -0.35);
    }

    // 近 3 笔中枢 [ZD, ZG] 重叠判定
    let zhongshu = null;
    let zhongshuPos = null;
    let chanTag = null;
    if (pivots.length >= 4) {
      const p = pivots.slice(-4);
      const s1Hi = Math.max(p[0].price, p[1].price), s1Lo = Math.min(p[0].price, p[1].price);
      const s2Hi = Math.max(p[1].price, p[2].price), s2Lo = Math.min(p[1].price, p[2].price);
      const s3Hi = Math.max(p[2].price, p[3].price), s3Lo = Math.min(p[2].price, p[3].price);
      const zg = Math.min(s1Hi, s2Hi, s3Hi);
      const zd = Math.max(s1Lo, s2Lo, s3Lo);
      if (zg > zd) {
        const zMid = (zg + zd) / 2;
        const zSpan = Math.max(zg - zd, atr14);
        zhongshu = { zd, zg, mid: zMid };
        zhongshuPos = clamp((lastC - zMid) / zSpan, -1.5, 1.5) / 1.5;
        // 三买回踩带判定：价格在中枢上沿附近且最新向下回踩低点未跌入 ZG 下方 0.3*ATR
        if (lastC > zg && lastC <= zg + 1.5 * atr14 && strokeDir === 1 && lows.length && lows[lows.length - 1].price >= zg - 0.3 * atr14) {
          chanTag = 'str:chan_b3';
        } else if (lastC < zd && lastC >= zd - 1.5 * atr14 && strokeDir === -1 && highs.length && highs[highs.length - 1].price <= zd + 0.3 * atr14) {
          chanTag = 'str:chan_s3';
        } else if (hhhlScore >= 0.5 && lows.length >= 2 && lows[lows.length - 1].price > lows[lows.length - 2].price && strokeDir === 1 && lastC - lows[lows.length - 1].price <= 2.2 * atr14) {
          chanTag = 'str:chan_b2';
        }
      }
    }

    // 极窄走平箱体检测（与 24-shelf-core.js ATR60% 口径一致，严格因果 <= T0）
    let inTightShelf = false;
    let shelfBreakDir = 0;
    if (n >= 12) {
      const atr60p = _atrPctMean(bars, 60, n);
      const boxWin = bars.slice(Math.max(0, n - 13), n - 1);
      if (boxWin.length >= 8) {
        let cHi = -Infinity, cLo = Infinity, bHi = -Infinity, bLo = Infinity;
        for (const bk of boxWin) {
          if (bk[4] > cHi) cHi = bk[4];
          if (bk[4] < cLo) cLo = bk[4];
          const top = Math.max(bk[1], bk[4]), bot = Math.min(bk[1], bk[4]);
          if (top > bHi) bHi = top;
          if (bot < bLo) bLo = bot;
        }
        const half = Math.floor(boxWin.length / 2);
        let m1 = 0, m2 = 0;
        for (let k = 0; k < half; k++) m1 += boxWin[k][4];
        for (let k = half; k < boxWin.length; k++) m2 += boxWin[k][4];
        m1 /= half; m2 /= (boxWin.length - half);
        const refPx = (cHi + cLo) / 2;
        const unit = Math.max(refPx * atr60p, 1e-6);
        if ((cHi - cLo) / unit <= 1.25 && (bHi - bLo) / unit <= 1.55 && Math.abs(m2 - m1) / unit <= 0.45) {
          inTightShelf = true;
          if (lastC > bHi && bars[n - 1][4] > bars[n - 1][1]) shelfBreakDir = 1;
          else if (lastC < bLo && bars[n - 1][4] < bars[n - 1][1]) shelfBreakDir = -1;
        }
      }
    }

    return { strokeDir, strokeProgressAtr, hhhlScore, zhongshu, zhongshuPos, chanTag, inTightShelf, shelfBreakDir, pivotsCount: pivots.length };
  }

  function _causalMacdFeatures(bars, atr14) {
    const n = bars.length;
    if (n < 15) return { difAtr: null, histNorm: null, histSlope: null, divStrength: 0 };
    const k12 = 2 / 13, k26 = 2 / 27, k9 = 2 / 10;
    let e12 = bars[0][4], e26 = bars[0][4], dea = 0;
    const hist = new Float64Array(n);
    let difLast = 0;
    for (let i = 0; i < n; i++) {
      const c = bars[i][4];
      if (i > 0) {
        e12 += (c - e12) * k12;
        e26 += (c - e26) * k26;
      }
      const dif = e12 - e26;
      dea = i === 0 ? dif : dea + (dif - dea) * k9;
      hist[i] = dif - dea;
      if (i === n - 1) difLast = dif;
    }
    const win = Math.min(60, n);
    let maxAbs = 0;
    for (let i = n - win; i < n; i++) {
      const a = Math.abs(hist[i]);
      if (a > maxAbs) maxAbs = a;
    }
    const denom = Math.max(maxAbs, 1e-9);
    const histNorm = clamp(hist[n - 1] / denom, -1, 1);
    const prev2 = n >= 3 ? hist[n - 3] : hist[0];
    const histSlope = clamp((hist[n - 1] - prev2) / denom, -1, 1);
    const difAtr = clamp(difLast / Math.max(atr14 * 2.5, 1e-6), -1, 1);

    // 连续型因果波段背离强度 [-1, +1]
    let divStrength = 0;
    if (n >= 30) {
      let recLo = Infinity, recHi = -Infinity, recHMin = Infinity, recHMax = -Infinity;
      for (let i = n - 5; i < n; i++) {
        if (bars[i][3] < recLo) recLo = bars[i][3];
        if (bars[i][2] > recHi) recHi = bars[i][2];
        if (hist[i] < recHMin) recHMin = hist[i];
        if (hist[i] > recHMax) recHMax = hist[i];
      }
      let priLo = Infinity, priHi = -Infinity, priHMin = Infinity, priHMax = -Infinity;
      for (let i = Math.max(0, n - 30); i < n - 6; i++) {
        if (bars[i][3] < priLo) priLo = bars[i][3];
        if (bars[i][2] > priHi) priHi = bars[i][2];
        if (hist[i] < priHMin) priHMin = hist[i];
        if (hist[i] > priHMax) priHMax = hist[i];
      }
      if (recLo < priLo && priHMin < 0 && recHMin > priHMin * 0.85 && hist[n - 1] > hist[n - 2]) {
        divStrength = clamp((1 - recHMin / priHMin), 0.2, 1);
      } else if (recHi > priHi && priHMax > 0 && recHMax < priHMax * 0.85 && hist[n - 1] < hist[n - 2]) {
        divStrength = -clamp((1 - recHMax / priHMax), 0.2, 1);
      }
    }

    return { difAtr, histNorm, histSlope, divStrength };
  }

  // 从 1D 因果合成简易 1W 趋势（或消费外部传入的 htfBars / dailyCtx）
  function _causalHtfTrend(bars, tf, opts = {}) {
    if (opts.dailyCtx && opts.dailyCtx.alignTone) {
      return opts.dailyCtx.alignTone === 'bull' ? 1 : opts.dailyCtx.alignTone === 'bear' ? -1 : 0;
    }
    if (Array.isArray(opts.htfBars) && opts.htfBars.length >= 20) {
      const hb = normalizeBarsCausal(opts.htfBars);
      const m20 = _sma(hb, 20), m60 = _sma(hb, 60);
      const c = hb[hb.length - 1][4];
      if (m20 != null && m60 != null) {
        if (c > m20 && m20 > m60) return 1;
        if (c < m20 && m20 < m60) return -1;
        return 0;
      }
      if (m20 != null) return c > m20 ? 0.6 : -0.6;
    }
    // 1D 时直接基于前 200 根 1D 按 5 根/周聚合估算周线趋势（纯因果，零外部依赖）
    const n = bars.length;
    if (tfNorm(tf) === '1D' && n >= 100) {
      const m100 = _sma(bars, 100);
      const m100p = n >= 110 ? _sma(bars, 100, n - 10) : null;
      const c = bars[n - 1][4];
      if (m100 != null) {
        const up = c > m100 && (m100p == null || m100 >= m100p);
        const dn = c < m100 && (m100p == null || m100 <= m100p);
        return up ? 1 : dn ? -1 : 0;
      }
    }
    return null;
  }

  // ==================== 4. 核心因果特征描述子提取 ====================

  function _makeRef(id, facet, label, attrs = {}, source = 'auto', tier = 'auto') {
    const reg = _reg();
    if (reg && typeof reg.getEntry === 'function') {
      const e = reg.getEntry(id);
      if (e) {
        return {
          id: e.id,
          facet: e.facet,
          attrs: { ...attrs },
          label: label || e.label,
          tier: e.tier || tier,
          source: e.source || source,
          decomp: e.decomp || null,
        };
      }
    }
    return { id, facet, attrs: { ...attrs }, label: label || id, tier, source, decomp: null };
  }

  function _normalizeRawLabels(labels, ctx = {}) {
    const reg = _reg();
    if (reg && typeof reg.normalizeTags === 'function') {
      return reg.normalizeTags(labels, ctx);
    }
    const Quick = _quick();
    const out = [];
    const seen = new Set();
    for (const raw of (labels || [])) {
      const s = String(raw || '').trim();
      if (!s) continue;
      const parsed = Quick && typeof Quick.parseSignal === 'function' ? Quick.parseSignal(s) : { id: s, level: null, cat: null };
      const facet = parsed.cat === 'ma' ? 'loc' : parsed.cat === 'kline' ? 'trg' : parsed.cat === 'struct' ? 'loc' : parsed.cat === 'mom' ? 'cfm' : 'play';
      const id = `${facet}:${parsed.id}`;
      const key = parsed.level ? `${id}@${parsed.level}` : id;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        id,
        facet,
        attrs: parsed.level ? { maLevel: parsed.level } : {},
        label: s,
        tier: 'setup',
        source: 'confirm',
        decomp: parsed.level ? { loc: parsed.id, maLevel: parsed.level } : null,
      });
    }
    return out;
  }

  function extractQueryDescriptor(rawBars, t0Idx = null, opts = {}) {
    const bars = normalizeBarsCausal(rawBars, t0Idx);
    const n = bars.length;
    if (n < 4) return null;

    const last = bars[n - 1];
    const close = last[4];
    const tf = tfNorm(opts.tf || '1D');
    const tfSec = tfToSec(tf);
    const tfFamily = tfFamilyOf(tf);
    const dir = opts.dir === -1 || opts.dir === 'short' || opts.dir === '空' ? -1
      : (opts.dir === 1 || opts.dir === 'long' || opts.dir === '多' ? 1 : 0);

    const atr14 = Math.max(_atrMean(bars, 14, n) || 0, close * 1e-4);
    const atr5 = Math.max(_atrMean(bars, 5, n) || atr14, close * 1e-4);
    const atr20 = Math.max(_atrMean(bars, 20, n) || atr14, close * 1e-4);
    const atr60Pct = _atrPctMean(bars, 60, n);
    const volRatio = clamp(atr5 / atr20, 0.25, 2.5);

    const ma20 = _sma(bars, 20, n);
    const ma20p = _sma(bars, 20, n - 5);
    const ma60 = _sma(bars, 60, n);
    const ma60p = _sma(bars, 60, n - 5);
    const ma120 = _sma(bars, 120, n);
    const ma120p = n >= 125 ? _sma(bars, 120, n - 5) : (n >= 121 ? _sma(bars, 120, n - (n - 120)) : null);

    let ma120dir = null;
    let pricepos = null;
    if (ma120 != null) {
      pricepos = close >= ma120 ? '价格在MA120以上' : '价格在MA120以下';
      if (ma120p > 0) {
        const lb = Math.min(5, n - 120);
        const ch = 100 * (ma120 / ma120p - 1) * (5 / Math.max(1, lb));
        ma120dir = ch > 0.3 ? 'MA120向上' : ch < -0.3 ? 'MA120向下' : 'MA120走平';
      }
    }

    let maAlign = null;
    if (ma20 != null && ma60 != null && ma120 != null) {
      const s1 = Math.abs(ma20 - ma60) / atr14;
      const s2 = Math.abs(ma60 - ma120) / atr14;
      if (s1 < 0.7 && s2 < 1.2) maAlign = '均线粘合';
      else if (ma20 > ma60 && ma60 > ma120) maAlign = '多头排列';
      else if (ma20 < ma60 && ma60 < ma120) maAlign = '空头排列';
      else maAlign = '均线交错';
    } else if (ma20 != null && ma60 != null) {
      maAlign = Math.abs(ma20 - ma60) / atr14 < 0.65 ? '均线粘合' : (ma20 > ma60 ? '短多排列' : '短空排列');
    }

    const rangeStats = (win) => {
      const st = Math.max(0, n - win);
      let hi = -Infinity, lo = Infinity;
      for (let i = st; i < n; i++) {
        if (bars[i][2] > hi) hi = bars[i][2];
        if (bars[i][3] < lo) lo = bars[i][3];
      }
      return { hi, lo, pos: hi > lo ? clamp((close - lo) / (hi - lo), 0, 1) : 0.5 };
    };
    const r20 = rangeStats(20);
    const r60 = rangeStats(60);

    const effStart = Math.max(0, n - 20);
    let pathLen = 0;
    for (let i = effStart + 1; i < n; i++) pathLen += Math.abs(bars[i][4] - bars[i - 1][4]);
    const netMove20 = close - bars[effStart][4];
    const efficiency20 = pathLen > 0 ? clamp(Math.abs(netMove20) / pathLen, 0, 1) : 0;
    const trend20 = clamp(netMove20 / (atr14 * Math.sqrt(Math.max(n - effStart, 4))), -3, 3);

    // 成交量比（严格缺失检测，无成交量则保持 null）
    let volRatio20 = null;
    const curVol = last[5];
    if (Number.isFinite(curVol) && curVol > 0 && n >= 16) {
      let vSum = 0, vCnt = 0;
      for (let i = Math.max(0, n - 21); i < n - 1; i++) {
        const v = bars[i][5];
        if (Number.isFinite(v) && v > 0) { vSum += v; vCnt++; }
      }
      if (vCnt >= 10 && vSum > 0) volRatio20 = curVol / (vSum / vCnt);
    }

    // 1) 多尺度形态分解 + DTW 因果序列 + 微结构裸K
    const meso = _paaAndDetrend(bars, MESO_WIN, MESO_SEGS, atr60Pct);
    const macro = _paaAndDetrend(bars, MACRO_WIN, MACRO_SEGS, atr60Pct);
    const dtwSeq = _buildDtwSeq(bars, atr60Pct);
    const micro = _buildMicroAnatomy(bars, atr14);

    // 2) 因果波段/缠论中枢 + 箱体 + MACD + 大周期
    const swing = _causalSwingStructure(bars, atr14);
    const macd = _causalMacdFeatures(bars, atr14);
    const htfTrend = _causalHtfTrend(bars, tf, opts);
    const rsScore = Number.isFinite(Number(opts.rs20)) ? clamp(Number(opts.rs20) / 15, -1, 1) : null;

    // 22 维结构向量（缺失维度严格为 null，绝不填 0 伪造）
    const distMa20 = ma20 != null ? clamp((close - ma20) / atr14, -6, 6) : null;
    const distMa60 = ma60 != null ? clamp((close - ma60) / atr14, -8, 8) : null;
    const distMa120 = ma120 != null ? clamp((close - ma120) / atr14, -10, 10) : null;
    const slopeMa20 = (ma20 != null && ma20p != null) ? clamp((ma20 - ma20p) / (atr14 * 2), -2, 2) : null;
    const slopeMa60 = (ma60 != null && ma60p != null) ? clamp((ma60 - ma60p) / (atr14 * 2), -2, 2) : null;
    const maFanSigned = (ma20 != null && ma60 != null)
      ? clamp(((ma20 - ma60) + (ma120 != null ? 0.5 * (ma60 - ma120) : 0)) / (atr14 * 5), -1, 1)
      : null;

    const structVec = [
      distMa20 != null ? clamp(distMa20 / 5, -1, 1) : null,
      distMa60 != null ? clamp(distMa60 / 7, -1, 1) : null,
      distMa120 != null ? clamp(distMa120 / 9, -1, 1) : null,
      slopeMa20 != null ? clamp(slopeMa20 / 2, -1, 1) : null,
      slopeMa60 != null ? clamp(slopeMa60 / 2, -1, 1) : null,
      maFanSigned,
      swing.strokeDir,
      swing.strokeProgressAtr,
      swing.hhhlScore,
      swing.zhongshuPos,
      n >= 20 ? clamp((close - r60.hi) / (atr14 * 6), -1, 0) : null,
      n >= 20 ? clamp((close - r60.lo) / (atr14 * 6), 0, 1) : null,
      macd.difAtr,
      macd.histNorm,
      macd.histSlope,
      macd.divStrength,
      clamp((volRatio - 1) / 1.0, -1, 1),
      efficiency20 * 2 - 1,
      volRatio20 != null ? clamp(Math.log2(Math.max(volRatio20, 0.1)) / 2.5, -1, 1) : null,
      r20.pos * 2 - 1,
      htfTrend,
      rsScore,
    ];

    // 3) 因果自动前序行情状态 rgPreAuto ('up' | 'flat' | 'down')
    let rgPreAuto = 'flat';
    if ((trend20 >= 0.65 && efficiency20 >= 0.30) || (maAlign === '多头排列' && trend20 >= 0.25)) {
      rgPreAuto = 'up';
    } else if ((trend20 <= -0.65 && efficiency20 >= 0.30) || (maAlign === '空头排列' && trend20 <= -0.25)) {
      rgPreAuto = 'down';
    }

    // 4) 对称自动标签（仅因果面，查询端与案例端完全同一词汇表）
    const autoRefs = [];
    const pushRef = ref => {
      if (!ref || !ref.id) return;
      const k = ref.attrs?.maLevel ? `${ref.id}@${ref.attrs.maLevel}` : ref.id;
      if (!autoRefs.some(x => (x.attrs?.maLevel ? `${x.id}@${x.attrs.maLevel}` : x.id) === k)) {
        autoRefs.push(ref);
      }
    };

    const rgPreLabel = rgPreAuto === 'up' ? '前序上涨' : rgPreAuto === 'down' ? '前序下跌' : '前序震荡';
    pushRef(_makeRef(`rg.pre:${rgPreAuto}`, 'rg.pre', rgPreLabel, {}, 'auto', 'auto'));
    if (maAlign === '多头排列') pushRef(_makeRef('rg.pre:align_bull', 'rg.pre', '多头排列', {}, 'auto', 'auto'));
    else if (maAlign === '空头排列') pushRef(_makeRef('rg.pre:align_bear', 'rg.pre', '空头排列', {}, 'auto', 'auto'));
    else if (maAlign === '均线粘合') pushRef(_makeRef('rg.pre:align_tangle', 'rg.pre', '均线粘合', {}, 'auto', 'auto'));
    if (htfTrend != null) {
      const hId = htfTrend > 0.3 ? 'htf_bull' : htfTrend < -0.3 ? 'htf_bear' : 'htf_flat';
      const hLbl = htfTrend > 0.3 ? '大周期多头' : htfTrend < -0.3 ? '大周期空头' : '大周期震荡';
      pushRef(_makeRef(`rg.pre:${hId}`, 'rg.pre', hLbl, {}, 'auto', 'auto'));
    }
    if (volRatio <= 0.78) pushRef(_makeRef('vol:squeeze', 'vol', '波动收敛', {}, 'auto', 'auto'));
    else if (volRatio >= 1.35) pushRef(_makeRef('vol:expand', 'vol', '波动扩张', {}, 'auto', 'auto'));
    if (volRatio20 != null && volRatio20 >= 1.8) {
      pushRef(_makeRef('cfm:vol_spike', 'cfm', '放量启动', {}, 'auto', 'auto'));
    }
    if (swing.inTightShelf) pushRef(_makeRef('loc:shelf_break', 'loc', '蓄势收敛突破', {}, 'auto', 'auto'));
    if (swing.chanTag === 'str:chan_b3') pushRef(_makeRef('loc:chan_b3', 'loc', '缠论三买', {}, 'auto', 'auto'));
    else if (swing.chanTag === 'str:chan_b2') pushRef(_makeRef('loc:chan_b2', 'loc', '缠论二买', {}, 'auto', 'auto'));
    if (swing.zhongshuPos != null && Math.abs(swing.zhongshuPos) <= 0.45) {
      pushRef(_makeRef('loc:zhongshu', 'loc', '中枢结构', {}, 'auto', 'auto'));
    }
    if (Math.abs(macd.divStrength) >= 0.25) {
      pushRef(_makeRef('cfm:divergence', 'cfm', '背离', { dir: macd.divStrength > 0 ? 1 : -1 }, 'auto', 'auto'));
    }
    const MS = _ms();
    const isWeekend = (MS && typeof MS.wkIsWeekendBar === 'function' && tfSec <= 86400 && marketGroupOf(opts.sym) === 'crypto')
      ? MS.wkIsWeekendBar(last[0], tfSec)
      : false;
    if (isWeekend) pushRef(_makeRef('ctx:weekend', 'ctx', '周末低流动', {}, 'auto', 'auto'));
    if (rsScore != null) {
      if (rsScore >= 0.35) pushRef(_makeRef('ctx:rs_leader', 'ctx', '强弱龙头', {}, 'auto', 'auto'));
      else if (rsScore <= -0.35) pushRef(_makeRef('ctx:rs_laggard', 'ctx', '相对弱势', {}, 'auto', 'auto'));
    }

    // QuickCore 15 项因果信号识别
    const Quick = _quick();
    const detLong = Quick && typeof Quick.detectSignals === 'function' ? Quick.detectSignals(bars, '多') : { labels: [], items: [] };
    const detShort = Quick && typeof Quick.detectSignals === 'function' ? Quick.detectSignals(bars, '空') : { labels: [], items: [] };
    const autoSignalLabels = dir === 1 ? detLong.labels
      : dir === -1 ? detShort.labels
      : [...new Set([...detLong.labels, ...detShort.labels])];
    const normSigRefs = _normalizeRawLabels(autoSignalLabels, { phase: 'entry', source: 'auto' });
    for (const r of normSigRefs) {
      if (isCausalFacet(r.facet)) pushRef({ ...r, source: 'auto' });
    }

    const envKey = (ma120dir && pricepos)
      ? `${ma120dir} · ${pricepos === '价格在MA120以上' ? '线上' : '线下'}`
      : (maAlign || '样本不足(<120根)');

    const autoChips = autoRefs.map(r => ({
      id: r.id,
      facet: r.facet,
      attrs: r.attrs || {},
      label: (_reg()?.formatRef ? _reg().formatRef(r) : r.label),
      soft: true,
    }));

    return {
      v: FEATURE_VERSION,
      dir,
      tf,
      tfSec,
      tfFamily,
      barCount: n,
      lastTs: last[0],
      lastClose: close,
      atr14,
      atr60Pct,
      rgPreAuto,
      ma120dir,
      pricepos,
      maAlign,
      envKey,
      distMa20,
      distMa60,
      distMa120,
      pos20: r20.pos,
      pos60: r60.pos,
      efficiency20,
      volRatio,
      volRatio20,
      trend20,
      htfTrend,
      isWeekend,
      rsScore,
      meso: { valid: meso.valid, slope: meso.slope, residMag: meso.residMag, resid: Array.from(meso.resid) },
      macro: { valid: macro.valid, slope: macro.slope, residMag: macro.residMag, resid: Array.from(macro.resid) },
      dtwSeq: Array.from(dtwSeq),
      micro: Array.from(micro),
      structVec,
      swing: {
        strokeDir: swing.strokeDir,
        hhhlScore: swing.hhhlScore,
        zhongshuPos: swing.zhongshuPos,
        inTightShelf: swing.inTightShelf,
        shelfBreakDir: swing.shelfBreakDir,
        chanTag: swing.chanTag,
      },
      macd,
      autoRefs,
      autoChips,
      autoSignalLabels,
      detLong: detLong.labels,
      detShort: detShort.labels,
    };
  }

  // ==================== 5. 紧凑 FeatureStub（供 06-practice-sync-core 云同步瘦身，~180B） ====================

  function _q8(v, lo = -1, hi = 1) {
    if (v == null || !Number.isFinite(v)) return null;
    return Math.round(clamp((v - lo) / (hi - lo), 0, 1) * 200 - 100);
  }
  function _dq8(q, lo = -1, hi = 1) {
    if (q == null || !Number.isFinite(q)) return null;
    return lo + ((q + 100) / 200) * (hi - lo);
  }

  function extractCompactFeatureStub(rawBars, t0Idx = null, opts = {}) {
    const d = extractQueryDescriptor(rawBars, t0Idx, opts);
    if (!d) return null;
    return {
      v: FEATURE_VERSION,
      rg: d.rgPreAuto,
      tf: d.tf,
      ms: Math.round(d.meso.slope * 100),
      mm: Math.round(d.meso.residMag * 100),
      mr: d.meso.resid.map(x => _q8(x, -1, 1)),
      sv: d.structVec.map(x => _q8(x, -1, 1)),
      ar: d.autoRefs.slice(0, 8).map(r => (r.attrs?.maLevel ? `${r.id}@${r.attrs.maLevel}` : r.id)),
    };
  }

  function descriptorFromStub(stub, meta = {}) {
    if (!stub || typeof stub !== 'object') return null;
    const tf = tfNorm(stub.tf || meta.tf || '1D');
    const resid = Array.isArray(stub.mr) ? stub.mr.map(x => _dq8(x, -1, 1) ?? 0) : new Array(MESO_SEGS).fill(0);
    const structVec = Array.isArray(stub.sv) ? stub.sv.map(x => _dq8(x, -1, 1)) : new Array(STRUCT_DIMS).fill(null);
    const autoRefs = (Array.isArray(stub.ar) ? stub.ar : []).map(tok => {
      const [id, lv] = String(tok).split('@');
      const facet = id.includes(':') ? id.split(':')[0] : 'ctx';
      return _makeRef(id, facet, id, lv ? { maLevel: lv } : {}, 'auto', 'auto');
    });
    return {
      v: stub.v || FEATURE_VERSION,
      fromStub: true,
      dir: meta.dir || 0,
      tf,
      tfSec: tfToSec(tf),
      tfFamily: tfFamilyOf(tf),
      barCount: 24,
      lastTs: meta.t0 || 0,
      lastClose: meta.entryPx || 1,
      atr14: null,
      atr60Pct: null,
      rgPreAuto: stub.rg || 'flat',
      envKey: stub.rg === 'up' ? '前序上涨' : stub.rg === 'down' ? '前序下跌' : '前序震荡',
      meso: { valid: true, slope: (stub.ms || 0) / 100, residMag: (stub.mm || 0) / 100, resid },
      macro: { valid: false, slope: 0, residMag: 0, resid: new Array(MACRO_SEGS).fill(0) },
      dtwSeq: null,
      micro: null,
      structVec,
      htfTrend: structVec[20] ?? null,
      volRatio20: structVec[18] != null ? Math.pow(2, structVec[18] * 2.5) : null,
      isWeekend: autoRefs.some(r => r.id === 'ctx:weekend'),
      autoRefs,
      autoChips: autoRefs.map(r => ({ id: r.id, facet: r.facet, attrs: r.attrs || {}, label: r.label, soft: true })),
      autoSignalLabels: [],
      detLong: [],
      detShort: [],
    };
  }

  // ==================== 6. 开放起点 / 固定终点在 T0 的 Sakoe-Chiba 带状 DTW ====================
  const _DTW_CAP = DTW_MAX_WIN * DTW_MAX_WIN;
  const _dtwDp = new Float64Array(_DTW_CAP);
  const _dtwLen = new Uint16Array(_DTW_CAP);
  const _dtwPi = new Int16Array(_DTW_CAP);
  const _dtwPj = new Int16Array(_DTW_CAP);
  const _dtwQBuf = new Float64Array(DTW_MAX_WIN);
  const _dtwCBuf = new Float64Array(DTW_MAX_WIN);

  function _runReverseBandedDtw(qRev, qLen, cRev, cLen, band, tracePath = true) {
    // qRev[0] 和 cRev[0] 严格对应各自 T0，dp[0][0] 固定锚定 T0，时间伸缩仅允许发生在 T0 之前！
    const INF = 1e9;
    const cols = cLen;
    const total = qLen * cols;
    const dp = total <= _DTW_CAP ? _dtwDp : new Float64Array(total);
    const lenMat = total <= _DTW_CAP ? _dtwLen : new Uint16Array(total);
    const prevI = total <= _DTW_CAP ? _dtwPi : new Int16Array(total);
    const prevJ = total <= _DTW_CAP ? _dtwPj : new Int16Array(total);
    for (let k = 0; k < total; k++) dp[k] = INF;

    dp[0] = Math.abs(qRev[0] - cRev[0]);
    lenMat[0] = 1;
    prevI[0] = -1;
    prevJ[0] = -1;

    for (let i = 0; i < qLen; i++) {
      const jLo = i > band ? i - band : 0;
      const jHi = (i + band) < cLen ? (i + band) : (cLen - 1);
      const qi = qRev[i];
      const dq = i > 0 ? (qi - qRev[i - 1]) : 0;
      const rowOff = i * cols;
      const prevRowOff = (i - 1) * cols;
      for (let j = jLo; j <= jHi; j++) {
        if (i === 0 && j === 0) continue;
        let best = INF;
        let bLen = 1;
        let pi = -1, pj = -1;
        if (i > 0 && j > 0) {
          const pIdx = prevRowOff + j - 1;
          const v = dp[pIdx];
          if (v < best) { best = v; bLen = lenMat[pIdx] + 1; pi = i - 1; pj = j - 1; }
        }
        if (i > 0) {
          const pIdx = prevRowOff + j;
          const v = dp[pIdx];
          if (v < best) { best = v; bLen = lenMat[pIdx] + 1; pi = i - 1; pj = j; }
        }
        if (j > 0) {
          const pIdx = rowOff + j - 1;
          const v = dp[pIdx];
          if (v < best) { best = v; bLen = lenMat[pIdx] + 1; pi = i; pj = j - 1; }
        }
        if (best < INF * 0.5) {
          const cj = cRev[j];
          const diffVal = Math.abs(qi - cj);
          const cost = (i > 0 && j > 0)
            ? (diffVal * 0.65 + Math.abs(dq - (cj - cRev[j - 1])) * 0.85)
            : diffVal;
          const idx = rowOff + j;
          dp[idx] = best + cost;
          lenMat[idx] = bLen;
          prevI[idx] = pi;
          prevJ[idx] = pj;
        }
      }
    }

    // 开放起点：查询完整走到 i = qLen - 1，历史起点 j 在允许带宽内取最优 (严格 <= T0)
    const iEnd = qLen - 1;
    const jStartMin = Math.max(Math.min(8, cLen - 1), iEnd - band);
    const jStartMax = Math.min(cLen - 1, iEnd + band);
    let bestNorm = INF;
    let bestJ = Math.min(cLen - 1, iEnd);
    const endRow = iEnd * cols;
    for (let j = jStartMin; j <= jStartMax; j++) {
      const idx = endRow + j;
      if (dp[idx] >= INF * 0.5) continue;
      const norm = dp[idx] / Math.max(1, lenMat[idx]);
      if (norm < bestNorm) {
        bestNorm = norm;
        bestJ = j;
      }
    }

    let path = [];
    if (tracePath) {
      // 回溯对齐路径：ci 从 iEnd 递减至 0，按时间从早到晚排布并严格终止于 T0 ([0, 0])
      let ci = iEnd, cj = bestJ;
      while (ci >= 0 && cj >= 0) {
        path.push([ci === 0 ? 0 : -ci, cj === 0 ? 0 : -cj]);
        const idx = ci * cols + cj;
        const ni = prevI[idx], nj = prevJ[idx];
        ci = ni; cj = nj;
      }
    }

    return {
      dist: bestNorm,
      queryLen: qLen,
      caseLen: bestJ + 1,
      warpRatio: +((bestJ + 1) / Math.max(1, qLen)).toFixed(2),
      path,
    };
  }

  function _fillRevSlice(arr, len, dropTail, outBuf) {
    const end = arr.length - 1 - dropTail;
    const effLen = Math.min(len, end + 1);
    const anchor = arr[end];
    for (let i = 0; i < effLen; i++) outBuf[i] = arr[end - i] - anchor;
    return effLen;
  }

  function openStartDtw(qSeq, cSeq, opts = {}) {
    if (!qSeq || !cSeq || qSeq.length < 4 || cSeq.length < 4) {
      return { dist: 1, sim: 0, queryLen: 0, caseLen: 0, warpRatio: 1, path: [], lag: 0 };
    }
    const band = Math.max(1, Math.min(6, Number(opts.band) || 3));
    const maxQ = Math.min(DTW_QUERY_WIN, qSeq.length);
    const maxC = Math.min(DTW_MAX_WIN, cSeq.length);

    // 严格 T0 对齐 + 因果 ±1 根微移；误差极小时跳过冗余滞后，仅误差较大时才试 ±2 根
    const lags = opts.allowLag === false ? [[0, 0]] : [[0, 0], [1, 0], [0, 1], [2, 0], [0, 2]];
    let bestAdj = Infinity;
    let bestQDrop = 0, bestCDrop = 0;
    let bestRes = null;

    for (let li = 0; li < lags.length; li++) {
      if (li >= 1 && bestAdj < 0.03) break;
      if (li >= 3 && bestAdj < 0.20) break;
      const qDrop = lags[li][0], cDrop = lags[li][1];
      if (qSeq.length - qDrop < 6 || cSeq.length - cDrop < 6) continue;
      const qLen = _fillRevSlice(qSeq, maxQ - qDrop, qDrop, _dtwQBuf);
      const cLen = _fillRevSlice(cSeq, maxC - cDrop, cDrop, _dtwCBuf);
      const res = _runReverseBandedDtw(_dtwQBuf, qLen, _dtwCBuf, cLen, band, false);
      const adj = res.dist + (qDrop + cDrop) * 0.015;
      if (adj < bestAdj) {
        bestAdj = adj;
        bestQDrop = qDrop;
        bestCDrop = cDrop;
        bestRes = res;
      }
    }
    if (!bestRes) return { dist: 1, sim: 0, queryLen: 0, caseLen: 0, warpRatio: 1, path: [], lag: 0 };

    let finalRes = bestRes;
    if (opts.tracePath !== false) {
      // 仅对最优 lag 回溯一次对齐路径
      const qLen = _fillRevSlice(qSeq, maxQ - bestQDrop, bestQDrop, _dtwQBuf);
      const cLen = _fillRevSlice(cSeq, maxC - bestCDrop, bestCDrop, _dtwCBuf);
      finalRes = _runReverseBandedDtw(_dtwQBuf, qLen, _dtwCBuf, cLen, band, true);
    }
    const sim = clamp(Math.exp(-finalRes.dist * 2.15), 0, 1);
    return {
      dist: finalRes.dist,
      sim,
      queryLen: finalRes.queryLen,
      caseLen: finalRes.caseLen,
      warpRatio: finalRes.warpRatio,
      path: finalRes.path,
      lag: bestQDrop - bestCDrop,
    };
  }

  // ==================== 7. 四通道相似度打分与可解释拆解 ====================

  function _residSim(a, b) {
    if (!a || !b || !a.valid || !b.valid) return null;
    const ra = a.resid, rb = b.resid;
    const len = Math.min(ra.length, rb.length);
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < len; i++) {
      dot += ra[i] * rb[i];
      na += ra[i] * ra[i];
      nb += rb[i] * rb[i];
    }
    // 去掉旧版 (cos+1)/2 地板：负相关直接截断为 0，仅正相关给分！
    let residCorr = 0;
    if (na < 1e-6 && nb < 1e-6) residCorr = 1;
    else if (na > 1e-6 && nb > 1e-6) residCorr = Math.max(0, dot / Math.sqrt(na * nb));
    const slopeSim = Math.exp(-Math.abs(a.slope - b.slope) * 1.65);
    const magSim = Math.exp(-Math.abs(a.residMag - b.residMag) * 1.4);
    // 兼顾斜率一致与去趋势残差形状一致（单调斜坡若残差不一致会被明显拉开）
    return clamp(0.45 * slopeSim + 0.42 * residCorr + 0.13 * magSim, 0, 1);
  }

  function _microSim(qMicro, cMicro) {
    if (!qMicro || !cMicro || qMicro.length < 16 || cMicro.length < 16) return null;
    let bestD = Infinity;
    // 允许最后 3 根微结构 ±1 根因果相位容错
    for (const shift of [0, -1, 1]) {
      let dSum = 0, cnt = 0;
      for (let k = MICRO_WIN - 3; k < MICRO_WIN; k++) {
        const ck = k + shift;
        if (ck < 0 || ck >= MICRO_WIN) continue;
        const qo = k * 4, co = ck * 4;
        const w = (k === MICRO_WIN - 1) ? 1.5 : 1.0;
        const d = (
          Math.abs(qMicro[qo] - cMicro[co]) * 0.40 +
          Math.abs(qMicro[qo + 1] - cMicro[co + 1]) * 0.20 +
          Math.abs(qMicro[qo + 2] - cMicro[co + 2]) * 0.20 +
          Math.abs(qMicro[qo + 3] - cMicro[co + 3]) * 0.20
        );
        dSum += d * w;
        cnt += w;
      }
      if (cnt > 0) {
        const avg = dSum / cnt + Math.abs(shift) * 0.04;
        if (avg < bestD) bestD = avg;
      }
    }
    return Number.isFinite(bestD) ? clamp(Math.exp(-bestD * 1.85), 0, 1) : null;
  }

  function _structSim(qVec, cVec) {
    if (!qVec || !cVec) return { sim: null, validDims: 0 };
    const len = Math.min(qVec.length, cVec.length, STRUCT_DIMS);
    let wSum = 0, dSum = 0, validDims = 0;
    for (let i = 0; i < len; i++) {
      const a = qVec[i], b = cVec[i];
      if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) continue;
      const w = STRUCT_WEIGHTS[i] || 1;
      const diff = Math.abs(a - b);
      // Huber 损失：对极端毛刺稳健，同时在 0..1 区间保持高灵敏度
      const h = diff <= 0.6 ? diff : 0.6 + (diff - 0.6) * 0.65;
      dSum += h * w;
      wSum += w;
      validDims++;
    }
    if (wSum <= 0 || validDims < 4) return { sim: null, validDims };
    const avgD = dSum / wSum;
    return { sim: clamp(Math.exp(-avgD * 2.45), 0, 1), validDims };
  }

  function _pairTagSim(refA, refB) {
    const reg = _reg();
    if (reg && typeof reg.tagPairSimilarity === 'function') {
      return reg.tagPairSimilarity(refA, refB);
    }
    if (!refA || !refB) return 0;
    if (refA.id === refB.id) {
      const la = refA.attrs?.maLevel || null;
      const lb = refB.attrs?.maLevel || null;
      if (!la || !lb || la === lb) return 1.0;
      return 0.55;
    }
    if (refA.decomp && refB.decomp) {
      if (refA.decomp.loc && refA.decomp.loc === refB.decomp.loc) return 0.45;
      if (refA.decomp.trg && refA.decomp.trg === refB.decomp.trg) return 0.45;
    }
    return 0;
  }

  function _tagChannelSim(qAutoRefs, cAutoRefs, cAllCausalRefs, opts = {}) {
    const idfMap = opts.idfMap || null;
    const idfOf = r => (idfMap && idfMap.get(r.id)) || 1.0;

    // 1) 对称自动标签空间（绝不包含用户自定义标签，避免 Jaccard 逆向惩罚）
    const qA = (qAutoRefs || []).filter(r => isCausalFacet(r.facet));
    const cA = (cAutoRefs || []).filter(r => isCausalFacet(r.facet));
    let autoSim = null;
    const matchedChips = [];
    const seenChip = new Set();

    if (qA.length && cA.length) {
      let numQ = 0, denQ = 0;
      for (const qr of qA) {
        const w = idfOf(qr);
        denQ += w;
        let best = 0;
        for (const cr of cA) {
          const s = _pairTagSim(qr, cr);
          if (s > best) best = s;
        }
        numQ += w * best;
        if (best >= 0.55) {
          const k = qr.attrs?.maLevel ? `${qr.id}@${qr.attrs.maLevel}` : qr.id;
          if (!seenChip.has(k)) {
            seenChip.add(k);
            matchedChips.push({ id: qr.id, facet: qr.facet, label: (_reg()?.formatRef ? _reg().formatRef(qr) : qr.label), weight: best });
          }
        }
      }
      let numC = 0, denC = 0;
      for (const cr of cA) {
        const w = idfOf(cr);
        denC += w;
        let best = 0;
        for (const qr of qA) {
          const s = _pairTagSim(cr, qr);
          if (s > best) best = s;
        }
        numC += w * best;
      }
      const p = denQ > 0 ? numQ / denQ : 0;
      const r = denC > 0 ? numC / denC : 0;
      autoSim = (p + r) > 1e-9 ? (2 * p * r) / (p + r) : 0;
    }

    // 2) 用户显式查询标签（非对称召回：只看用户查的标签在案例全量因果标签中命中多少）
    const qUser = (opts.userQueryRefs || []).filter(r => isCausalFacet(r.facet));
    let userSim = null;
    if (qUser.length) {
      const cPool = (cAllCausalRefs && cAllCausalRefs.length ? cAllCausalRefs : cA).filter(r => isCausalFacet(r.facet));
      let hitW = 0, totW = 0;
      for (const qr of qUser) {
        const w = idfOf(qr) * 1.25;
        totW += w;
        let best = 0;
        for (const cr of cPool) {
          const s = _pairTagSim(qr, cr);
          if (s > best) best = s;
        }
        hitW += w * best;
        if (best >= 0.45) {
          const k = qr.attrs?.maLevel ? `${qr.id}@${qr.attrs.maLevel}` : qr.id;
          if (!seenChip.has(k)) {
            seenChip.add(k);
            matchedChips.push({ id: qr.id, facet: qr.facet, label: (_reg()?.formatRef ? _reg().formatRef(qr) : qr.label), weight: best, userSelected: true });
          }
        }
      }
      userSim = totW > 0 ? hitW / totW : 0;
    }

    let sim = null;
    if (userSim != null && autoSim != null) sim = 0.65 * userSim + 0.35 * autoSim;
    else if (userSim != null) sim = userSim;
    else if (autoSim != null) sim = autoSim;

    return { sim, autoSim, userSim, matchedChips };
  }

  function _buildDiffAlerts(qDesc, cDesc) {
    const alerts = [];
    if (!qDesc || !cDesc) return alerts;
    if (qDesc.htfTrend != null && cDesc.htfTrend != null && qDesc.htfTrend * cDesc.htfTrend < -0.2) {
      alerts.push({
        id: 'diff:htf',
        severity: 'warn',
        text: `大周期反向：当前${qDesc.htfTrend > 0 ? '偏多' : '偏空'}，历史案${cDesc.htfTrend > 0 ? '偏多' : '偏空'}`,
      });
    }
    if (qDesc.rgPreAuto && cDesc.rgPreAuto && qDesc.rgPreAuto !== cDesc.rgPreAuto &&
      ((qDesc.rgPreAuto === 'up' && cDesc.rgPreAuto === 'down') || (qDesc.rgPreAuto === 'down' && cDesc.rgPreAuto === 'up'))) {
      alerts.push({
        id: 'diff:regime',
        severity: 'warn',
        text: `前序趋势相反：当前${qDesc.rgPreAuto === 'up' ? '上涨' : '下跌'}，历史案${cDesc.rgPreAuto === 'up' ? '上涨' : '下跌'}`,
      });
    }
    if (qDesc.volRatio20 != null && cDesc.volRatio20 != null) {
      if (cDesc.volRatio20 >= 1.8 && qDesc.volRatio20 <= 0.9) {
        alerts.push({ id: 'diff:vol', severity: 'info', text: `量能差异：历史放量 ${cDesc.volRatio20.toFixed(1)}x，当前量比 ${qDesc.volRatio20.toFixed(1)}x` });
      } else if (qDesc.volRatio20 >= 1.8 && cDesc.volRatio20 <= 0.9) {
        alerts.push({ id: 'diff:vol', severity: 'info', text: `量能差异：当前放量 ${qDesc.volRatio20.toFixed(1)}x，历史量比 ${cDesc.volRatio20.toFixed(1)}x` });
      }
    }
    if (Boolean(qDesc.isWeekend) !== Boolean(cDesc.isWeekend) && (qDesc.tfSec <= 86400 && cDesc.tfSec <= 86400)) {
      alerts.push({
        id: 'diff:weekend',
        severity: 'info',
        text: cDesc.isWeekend ? '历史案处于周末低流动性区间，当前非周末' : '当前处于周末低流动性区间，历史案非周末',
      });
    }
    if (qDesc.tf && cDesc.tf && qDesc.tf !== cDesc.tf) {
      alerts.push({ id: 'diff:tf', severity: 'info', text: `跨周期参考：当前 ${qDesc.tf} vs 历史 ${cDesc.tf}` });
    }
    return alerts.slice(0, 4);
  }

  function _fastResidSim(a, b) {
    if (!a || !b || !a.valid || !b.valid) return -1;
    const ra = a.resid, rb = b.resid;
    const len = ra.length < rb.length ? ra.length : rb.length;
    let dot = 0;
    for (let i = 0; i < len; i++) dot += ra[i] * rb[i];
    // _paaAndDetrend 已做 L2 归一化；仅零向量时 dot=0 且 residMag≈0
    const residCorr = (a.residMag < 1e-4 && b.residMag < 1e-4) ? 1 : (dot > 0 ? (dot > 1 ? 1 : dot) : 0);
    const ds = a.slope >= b.slope ? (a.slope - b.slope) : (b.slope - a.slope);
    const dm = a.residMag >= b.residMag ? (a.residMag - b.residMag) : (b.residMag - a.residMag);
    const s = 0.45 * Math.exp(-ds * 1.65) + 0.42 * residCorr + 0.13 * Math.exp(-dm * 1.4);
    return s > 1 ? 1 : s < 0 ? 0 : s;
  }

  function _fastMicroSim(qMicro, cMicro) {
    if (!qMicro || !cMicro || qMicro.length < 24 || cMicro.length < 24) return -1;
    // Stage 1 快速微结构（末 3 根零循环展开，Stage 2 再做 ±1 根相位容错）
    let dSum = 0;
    for (let k = MICRO_WIN - 3; k < MICRO_WIN; k++) {
      const o = k * 4;
      const w = k === MICRO_WIN - 1 ? 1.5 : 1.0;
      const d0 = qMicro[o] - cMicro[o];
      const d1 = qMicro[o + 1] - cMicro[o + 1];
      const d2 = qMicro[o + 2] - cMicro[o + 2];
      const d3 = qMicro[o + 3] - cMicro[o + 3];
      dSum += ((d0 >= 0 ? d0 : -d0) * 0.40 + (d1 >= 0 ? d1 : -d1) * 0.20 + (d2 >= 0 ? d2 : -d2) * 0.20 + (d3 >= 0 ? d3 : -d3) * 0.20) * w;
    }
    return Math.exp(-(dSum / 3.5) * 1.85);
  }

  function _fastStage1Raw(qDesc, cDesc, cCausalRefs, ctx) {
    // 零分配 Stage 1 标量评分（在 2,000+ 样本上 < 2ms 完成全量粗召回）
    const mesoS = _fastResidSim(qDesc.meso, cDesc.meso);
    const macroS = _fastResidSim(qDesc.macro, cDesc.macro);
    const microS = _fastMicroSim(qDesc.micro, cDesc.micro);
    let shapeNum = 0, shapeDen = 0;
    if (mesoS >= 0) { shapeNum += mesoS * 0.55; shapeDen += 0.55; }
    if (macroS >= 0) { shapeNum += macroS * 0.25; shapeDen += 0.25; }
    if (microS >= 0) { shapeNum += microS * 0.20; shapeDen += 0.20; }
    const shapeSim = shapeDen > 0 ? shapeNum / shapeDen : -1;

    // 22 维掩码结构距离（内联零对象分配）
    let structSim = -1;
    const qv = qDesc.structVec, cv = cDesc.structVec;
    if (qv && cv) {
      const len = qv.length < cv.length ? (qv.length < STRUCT_DIMS ? qv.length : STRUCT_DIMS) : (cv.length < STRUCT_DIMS ? cv.length : STRUCT_DIMS);
      let wSum = 0, dSum = 0, vd = 0;
      for (let i = 0; i < len; i++) {
        const a = qv[i], b = cv[i];
        if (a == null || b == null) continue;
        const w = STRUCT_WEIGHTS[i];
        const diff = a >= b ? (a - b) : (b - a);
        dSum += (diff <= 0.6 ? diff : 0.6 + (diff - 0.6) * 0.65) * w;
        wSum += w;
        vd++;
      }
      if (vd >= 4 && wSum > 0) structSim = Math.exp(-(dSum / wSum) * 2.45);
    }

    // 对称自动标签快速重叠（使用无原型字典 + 预缓存 tagKey，彻底消除万次 Map/字符串分配）
    const qA = ctx.qAuto;
    const cA = cDesc.autoRefs;
    const idfObj = ctx.idfObj;
    const regPair = ctx.regPair;
    let autoSim = -1;
    if (qA && qA.length && cA && cA.length) {
      const qMaps = ctx.qAutoMaps;
      const revMap = ctx.cRevMap;
      let numQ = 0, denQ = 0;
      for (let i = 0; i < qA.length; i++) {
        const qm = qMaps[i];
        const w = ctx.qAutoW[i];
        denQ += w;
        let best = 0;
        for (let j = 0; j < cA.length; j++) {
          const cr = cA[j];
          const ck = cr._k || (cr._k = cr.attrs?.maLevel ? (cr.id + '@' + cr.attrs.maLevel) : cr.id);
          let s = qm[ck];
          if (s === undefined) {
            const qr = qA[i];
            s = regPair ? regPair(qr, cr) : (qr.id === cr.id ? ((!qr.attrs?.maLevel || !cr.attrs?.maLevel || qr.attrs.maLevel === cr.attrs.maLevel) ? 1.0 : 0.55) : 0);
            qm[ck] = s;
          }
          if (s > best) { best = s; if (best >= 1) break; }
        }
        numQ += w * best;
      }
      let numC = 0, denC = 0;
      for (let j = 0; j < cA.length; j++) {
        const cr = cA[j];
        const w = idfObj[cr.id] || 1.0;
        denC += w;
        const ck = cr._k || (cr._k = cr.attrs?.maLevel ? (cr.id + '@' + cr.attrs.maLevel) : cr.id);
        let best = revMap[ck];
        if (best === undefined) {
          best = 0;
          for (let i = 0; i < qA.length; i++) {
            const qr = qA[i];
            const s = regPair ? regPair(cr, qr) : (cr.id === qr.id ? ((!cr.attrs?.maLevel || !qr.attrs?.maLevel || cr.attrs.maLevel === qr.attrs.maLevel) ? 1.0 : 0.55) : 0);
            if (s > best) { best = s; if (best >= 1) break; }
          }
          revMap[ck] = best;
        }
        numC += w * best;
      }
      const p = denQ > 0 ? numQ / denQ : 0;
      const r = denC > 0 ? numC / denC : 0;
      autoSim = (p + r) > 1e-9 ? (2 * p * r) / (p + r) : 0;
    }

    let userSim = -1;
    const qU = ctx.qUser;
    if (qU && qU.length) {
      const cPool = (cCausalRefs && cCausalRefs.length) ? cCausalRefs : cA;
      if (cPool && cPool.length) {
        const uMaps = ctx.qUserMaps;
        let hitW = 0, totW = 0;
        for (let i = 0; i < qU.length; i++) {
          const um = uMaps[i];
          const w = ctx.qUserW[i];
          totW += w;
          let best = 0;
          for (let j = 0; j < cPool.length; j++) {
            const cr = cPool[j];
            const ck = cr._k || (cr._k = cr.attrs?.maLevel ? (cr.id + '@' + cr.attrs.maLevel) : cr.id);
            let s = um[ck];
            if (s === undefined) {
              const qr = qU[i];
              s = regPair ? regPair(qr, cr) : (qr.id === cr.id ? ((!qr.attrs?.maLevel || !cr.attrs?.maLevel || qr.attrs.maLevel === cr.attrs.maLevel) ? 1.0 : 0.55) : 0);
              um[ck] = s;
            }
            if (s > best) { best = s; if (best >= 1) break; }
          }
          hitW += w * best;
        }
        userSim = totW > 0 ? hitW / totW : 0;
      } else {
        userSim = 0;
      }
    }

    const tagSim = (userSim >= 0 && autoSim >= 0) ? (0.65 * userSim + 0.35 * autoSim)
      : (userSim >= 0 ? userSim : autoSim);

    let ctxSim = 0.5;
    if (qDesc.tf && cDesc.tf) {
      ctxSim = qDesc.tf === cDesc.tf ? 1.0 : (qDesc.tfFamily === cDesc.tfFamily ? 0.72 : 0.25);
    }
    if (Boolean(qDesc.isWeekend) === Boolean(cDesc.isWeekend)) ctxSim = ctxSim * 0.9 + 0.1;

    const w0 = ctx.w0, w1 = ctx.w1, w2 = ctx.w2, w3 = ctx.w3;
    let num = ctxSim * w3, den = w3;
    if (shapeSim >= 0) { num += shapeSim * w0; den += w0; }
    if (structSim >= 0) { num += structSim * w1; den += w1; }
    if (tagSim >= 0) { num += tagSim * w2; den += w2; }
    return den > 0 ? clamp(num / den, 0, 1) : -1;
  }

  function scorePair(qDesc, cDesc, opts = {}) {
    if (!qDesc || !cDesc) return null;

    // 1) 形态通道（Stage 1 多尺度斜率-残差 + 微结构；Stage 2 可选带状 DTW 精排）
    const mesoS = _residSim(qDesc.meso, cDesc.meso);
    const macroS = _residSim(qDesc.macro, cDesc.macro);
    const microS = _microSim(qDesc.micro, cDesc.micro);
    let align = { queryLen: 0, caseLen: 0, warpRatio: 1, path: [], lag: 0 };
    let dtwS = null;
    if (opts.useDtw && qDesc.dtwSeq && cDesc.dtwSeq) {
      const dtw = openStartDtw(qDesc.dtwSeq, cDesc.dtwSeq, { band: opts.dtwBand || 3 });
      dtwS = dtw.sim;
      align = { queryLen: dtw.queryLen, caseLen: dtw.caseLen, warpRatio: dtw.warpRatio, path: dtw.path, lag: dtw.lag };
    }

    let shapeNum = 0, shapeDen = 0;
    if (dtwS != null) { shapeNum += dtwS * 0.45; shapeDen += 0.45; }
    if (mesoS != null) { const wm = dtwS != null ? 0.25 : 0.55; shapeNum += mesoS * wm; shapeDen += wm; }
    if (macroS != null) { const wM = dtwS != null ? 0.15 : 0.25; shapeNum += macroS * wM; shapeDen += wM; }
    if (microS != null) { const wk = dtwS != null ? 0.15 : 0.20; shapeNum += microS * wk; shapeDen += wk; }
    const shapeSim = shapeDen > 0 ? shapeNum / shapeDen : null;

    // 2) 结构通道（缺失维度自动重分配权重，绝不给 0.5 伪地板）
    const stRes = _structSim(qDesc.structVec, cDesc.structVec);
    const structSim = stRes.sim;

    // 3) 标签通道（对称自动标 + 可选用户查询标，零逆向惩罚）
    const tagRes = _tagChannelSim(
      qDesc.autoRefs,
      cDesc.autoRefs,
      opts.caseCausalRefs || cDesc.autoRefs,
      { idfMap: opts.idfMap, userQueryRefs: opts.userQueryRefs }
    );
    const tagSim = tagRes.sim;

    // 4) 周期与时空兼容通道
    let ctxSim = 0.5;
    if (qDesc.tf && cDesc.tf) {
      if (qDesc.tf === cDesc.tf) ctxSim = 1.0;
      else if (qDesc.tfFamily === cDesc.tfFamily) ctxSim = 0.72;
      else ctxSim = 0.25;
    }
    if (Boolean(qDesc.isWeekend) === Boolean(cDesc.isWeekend)) ctxSim = Math.min(1, ctxSim * 0.9 + 0.1);

    // 权重模式：默认综合 / 标签驱动（勾选标签时自动切换）/ 形态优先 / 结构优先
    const mode = opts.weightMode || (opts.userQueryRefs?.length ? 'tags' : 'balanced');
    const w0 = mode === 'tags' ? 0.30 : mode === 'shape' ? 0.58 : mode === 'structure' ? 0.22 : 0.35;
    const w1 = mode === 'tags' ? 0.25 : mode === 'shape' ? 0.27 : mode === 'structure' ? 0.53 : 0.35;
    const w2 = mode === 'tags' ? 0.40 : mode === 'shape' ? 0.10 : mode === 'structure' ? 0.20 : 0.25;
    const w3 = 0.05;

    let num = ctxSim * w3, den = w3;
    if (shapeSim != null) { num += shapeSim * w0; den += w0; }
    if (structSim != null) { num += structSim * w1; den += w1; }
    if (tagSim != null) { num += tagSim * w2; den += w2; }
    if (den <= 0) return null;
    const raw = clamp(num / den, 0, 1);

    return {
      raw,
      score: Math.round(raw * 100),
      breakdown: {
        shape: shapeSim != null ? Math.round(shapeSim * 100) : null,
        struct: structSim != null ? Math.round(structSim * 100) : null,
        tags: tagSim != null ? Math.round(tagSim * 100) : null,
        ctx: Math.round(ctxSim * 100),
      },
      align,
      matchedChips: tagRes.matchedChips,
      diffAlerts: opts.skipDiffAlerts ? [] : _buildDiffAlerts(qDesc, cDesc),
    };
  }

  // ==================== 8. 经验分位校准（p85 / p95 / p99，告别硬编码阈值） ====================

  function _mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function _quantile(sorted, q) {
    if (!sorted.length) return 0;
    const pos = clamp(q, 0, 1) * (sorted.length - 1);
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  function calibrateBaseline(samples, opts = {}) {
    const prior = { p50: 0.44, p85: 0.58, p95: 0.68, p99: 0.78 };
    const valid = (samples || []).filter(s => s && s.features);
    if (valid.length < 6) {
      return { ...prior, baselineN: 0, empirical: false };
    }
    const rng = _mulberry32(Number(opts.seed) || 20261223);
    const maxPairs = Math.min(Number(opts.maxPairs) || 360, Math.floor((valid.length * (valid.length - 1)) / 2));
    const seen = new Set();
    const scores = [];
    const idfMap = opts.idfMap || buildIdfMap(valid);
    let attempts = 0;

    while (scores.length < maxPairs && attempts < maxPairs * 4) {
      attempts++;
      const i = Math.floor(rng() * valid.length);
      const j = Math.floor(rng() * valid.length);
      if (i === j) continue;
      const a = Math.min(i, j), b = Math.max(i, j);
      const key = `${a}:${b}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const sa = valid[a], sb = valid[b];
      if (normSymBase(sa.sym) === normSymBase(sb.sym) && Math.abs((sa.t0 || 0) - (sb.t0 || 0)) <= tfToSec(sa.tf) * 30) continue;
      const sc = scorePair(sa.features, sb.features, { useDtw: false, idfMap, skipDiffAlerts: true });
      if (sc) scores.push(sc.raw);
    }

    if (scores.length < 15) {
      return { ...prior, baselineN: scores.length, empirical: false };
    }
    scores.sort((a, b) => a - b);
    const alpha = clamp(scores.length / 80, 0.25, 1.0);
    const mix = (emp, pr) => +(alpha * emp + (1 - alpha) * pr).toFixed(4);

    let p50 = mix(_quantile(scores, 0.50), prior.p50);
    let p85 = mix(_quantile(scores, 0.85), prior.p85);
    let p95 = mix(_quantile(scores, 0.95), prior.p95);
    let p99 = mix(_quantile(scores, 0.99), prior.p99);

    // 单调与合理上下界保护，保证真实双胞胎(>=0.90)必落入 high 档
    p85 = clamp(Math.max(p85, p50 + 0.08), 0.48, 0.78);
    p95 = clamp(Math.max(p95, p85 + 0.05), 0.56, 0.85);
    p99 = clamp(Math.max(p99, p95 + 0.04), 0.64, 0.91);

    return { p50, p85, p95, p99, baselineN: scores.length, empirical: true };
  }

  function buildIdfMap(samples) {
    const df = new Map();
    let total = 0;
    for (const s of (samples || [])) {
      const refs = s?.features?.autoRefs || s?.causalRefs || [];
      if (!refs.length) continue;
      total++;
      const seen = new Set();
      for (const r of refs) {
        if (!r?.id || seen.has(r.id)) continue;
        seen.add(r.id);
        df.set(r.id, (df.get(r.id) || 0) + 1);
      }
    }
    const idf = new Map();
    if (!total) return idf;
    for (const [id, c] of df.entries()) {
      idf.set(id, Math.log(1 + (total + 1) / (c + 1)));
    }
    return idf;
  }

  // ==================== 9. 统一因果结构止损 marketOutcome & Wilson 95% CI ====================

  function wilsonCI(k, n, z = 1.96) {
    const total = Math.max(0, Math.floor(Number(n) || 0));
    const succ = clamp(Math.floor(Number(k) || 0), 0, total);
    if (total === 0) {
      return { k: 0, n: 0, p: null, lo: null, hi: null, smallSample: true, hideRatio: true };
    }
    const p = succ / total;
    const z2 = z * z;
    const denom = 1 + z2 / total;
    const center = (p + z2 / (2 * total)) / denom;
    const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
    return {
      k: succ,
      n: total,
      p: +p.toFixed(4),
      lo: +clamp(center - half, 0, 1).toFixed(4),
      hi: +clamp(center + half, 0, 1).toFixed(4),
      smallSample: total < 8,
      hideRatio: total < 5,
    };
  }

  function _causalSwingOrAtrStop(bars, t0Idx, dir) {
    const entry = bars[t0Idx][4];
    const side = dir === -1 ? '空' : '多';
    const atr = Math.max(_atrMean(bars, 14, t0Idx + 1) || entry * 0.015, entry * 1e-4);
    const MS = _ms();
    let swing = null;
    if (MS && typeof MS.computeThreeTierStops === 'function') {
      const st = MS.computeThreeTierStops(bars, t0Idx, side, entry, { round: false, swingLookback: 20, atrMult: 1.5 });
      swing = st?.swing ?? null;
    } else {
      const from = Math.max(0, t0Idx - 20);
      let ext = dir === 1 ? Infinity : -Infinity;
      for (let i = from; i <= t0Idx; i++) {
        if (dir === 1 && bars[i][3] < ext) ext = bars[i][3];
        if (dir === -1 && bars[i][2] > ext) ext = bars[i][2];
      }
      if (Number.isFinite(ext) && (entry - ext) * dir > 0) swing = ext;
    }
    const atrStop = dir === 1 ? entry - 1.5 * atr : entry + 1.5 * atr;
    if (swing != null) {
      const dist = (entry - swing) * dir;
      if (dist >= 0.25 * atr && dist <= 6.0 * atr) {
        return { stop: swing, risk: dist, source: 'swing', atr };
      }
    }
    return { stop: atrStop, risk: 1.5 * atr, source: 'atr1.5', atr };
  }

  function computeMarketOutcome(rawBars, t0Idx, dir = 1, opts = {}) {
    const bars = normalizeAllBars(rawBars);
    if (!bars.length || !Number.isInteger(t0Idx) || t0Idx < 0 || t0Idx >= bars.length) return null;
    const d = (dir === -1 || dir === 'short' || dir === '空') ? -1 : 1;
    const entry = bars[t0Idx][4];
    if (!(entry > 0)) return null;
    const { stop, risk, source, atr } = _causalSwingOrAtrStop(bars, t0Idx, d);
    if (!(risk > 0)) return null;

    const horizons = {};
    const availAfter = bars.length - 1 - t0Idx;

    for (const h of HORIZONS) {
      const maxJ = Math.min(h, availAfter);
      let mfe = 0, mae = 0;
      let hitStopAt = null, hit1RAt = null, hit2RAt = null;
      let ambiguous1 = false, ambiguous2 = false;
      const target1 = entry + d * risk;
      const target2 = entry + d * 2 * risk;

      for (let j = 1; j <= maxJ; j++) {
        const b = bars[t0Idx + j];
        const fav = ((d === 1 ? b[2] : b[3]) - entry) * d;
        const adv = (entry - (d === 1 ? b[3] : b[2])) * d;
        if (fav > mfe) mfe = fav;
        if (adv > mae) mae = adv;

        const stopHit = d === 1 ? b[3] <= stop : b[2] >= stop;
        const t1Hit = d === 1 ? b[2] >= target1 : b[3] <= target1;
        const t2Hit = d === 1 ? b[2] >= target2 : b[3] <= target2;

        if (hitStopAt == null && stopHit) hitStopAt = j;
        if (hit1RAt == null && t1Hit) {
          hit1RAt = j;
          if (stopHit && hitStopAt === j) ambiguous1 = true;
        }
        if (hit2RAt == null && t2Hit) {
          hit2RAt = j;
          if (stopHit && hitStopAt === j) ambiguous2 = true;
        }
      }

      const endBar = maxJ > 0 ? bars[t0Idx + maxJ] : bars[t0Idx];
      const closeRetPct = ((endBar[4] - entry) / entry) * d * 100;
      const closeR = ((endBar[4] - entry) * d) / risk;

      // 保守规则：同根同时触发止损与目标，按先止损计（绝不乐观偏置）
      const hit1RBeforeStop = hit1RAt != null && !ambiguous1 && (hitStopAt == null || hit1RAt < hitStopAt);
      const hit2RBeforeStop = hit2RAt != null && !ambiguous2 && (hitStopAt == null || hit2RAt < hitStopAt);
      const resolved = maxJ >= h || hitStopAt != null || hit2RBeforeStop;

      horizons[h] = {
        horizon: h,
        observed: maxJ,
        resolved,
        mfeR: +(mfe / risk).toFixed(3),
        maeR: +(mae / risk).toFixed(3),
        mfeAtr: +(mfe / atr).toFixed(3),
        maeAtr: +(mae / atr).toFixed(3),
        closeRetPct: +closeRetPct.toFixed(2),
        closeR: +closeR.toFixed(3),
        hitStopAt,
        hit1RAt,
        hit2RAt,
        hit1RBeforeStop,
        hit2RBeforeStop,
      };
    }

    return {
      dir: d === 1 ? 'long' : 'short',
      entry,
      stop,
      stopSource: source,
      riskUnit: risk,
      availAfter,
      horizons,
    };
  }

  function _median(arr) {
    const xs = (arr || []).filter(Number.isFinite).sort((a, b) => a - b);
    if (!xs.length) return null;
    const m = xs.length >> 1;
    return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
  }

  // ==================== 10. 三重防剧透锁 + 多分面硬过滤 + 渐进放宽 + NMS ====================

  function _isSpoilerFast(sample, o) {
    if (o.excludeId && sample.id === o.excludeId) return true;
    if (o.sessionId !== null && sample.sessionId != null && String(sample.sessionId) === o.sessionId) return true;

    const sBase = sample._symBase || (sample._symBase = normSymBase(sample.sym));
    const qSymBase = o.qSymBase;
    const sameSym = qSymBase !== null && sBase === qSymBase;
    if (!sameSym && !o.blind) return false;

    const cTfSec = sample.features?.tfSec || tfToSec(sample.tf || '1D');
    const maxTf = o.qTfSec >= cTfSec ? o.qTfSec : cTfSec;
    const sStart = Number.isFinite(sample.sessionStart) ? sample.sessionStart : sample.t0;
    const sEnd = Number.isFinite(sample.sessionEnd) ? sample.sessionEnd : (sample.closed || sample.t0);
    const qTs = o.qTs;

    if (sameSym) {
      if (Number.isFinite(o.sessionStart) && Number.isFinite(o.sessionEnd) && sStart <= o.sessionEnd && sEnd >= o.sessionStart) {
        return true;
      }
      if (Number.isFinite(qTs)) {
        const winSec = o.excludeWindowSec || (maxTf * 60);
        const dt = (sample.t0 || 0) - qTs;
        if ((dt >= 0 ? dt : -dt) <= winSec) return true;
        if (Number.isFinite(sStart) && Number.isFinite(sEnd) && sStart <= qTs + winSec && sEnd >= qTs - winSec) return true;
      }
    }

    if (o.blind && Number.isFinite(qTs) && o.qGroup && o.qGroup !== 'other') {
      const sGroup = sample.marketGroup || marketGroupOf(sample.sym);
      if (sGroup === o.qGroup) {
        const crossWin = maxTf * 15;
        const dt = (sample.t0 || 0) - qTs;
        if ((dt >= 0 ? dt : -dt) <= crossWin) return true;
        if (Number.isFinite(sStart) && Number.isFinite(sEnd) && sStart <= qTs + crossWin && sEnd >= qTs - crossWin) return true;
      }
    }
    return false;
  }

  function _isSpoiler(sample, opts) {
    const qSymBase = opts.excludeSym ? normSymBase(opts.excludeSym) : null;
    const qTs = Number(opts.excludeTs ?? opts.queryTs);
    const qTfSec = tfToSec(opts.queryTf || '1D');
    const cTfSec = tfToSec(sample.tf || '1D');
    const maxTf = Math.max(qTfSec, cTfSec);
    const sStart = Number.isFinite(sample.sessionStart) ? sample.sessionStart : sample.t0;
    const sEnd = Number.isFinite(sample.sessionEnd) ? sample.sessionEnd : (sample.closed || sample.t0);

    // 0) 精确 ID 排除
    if (opts.excludeId && sample.id === opts.excludeId) return true;

    // 1) 同会话 / 同一道题重练（按 sessionId 或同品种+周期会话时间窗重叠）
    if (opts.sessionId != null && sample.sessionId != null && String(sample.sessionId) === String(opts.sessionId)) {
      return true;
    }
    if (qSymBase && normSymBase(sample.sym) === qSymBase && Number.isFinite(opts.sessionStart) && Number.isFinite(opts.sessionEnd)) {
      if (sStart <= opts.sessionEnd && sEnd >= opts.sessionStart) return true;
    }

    // 2) 同品种 60 根防剧透窗口（兼容 1W=60周, 1D=60天, 1H=60h, 15m=15h）
    if (qSymBase && Number.isFinite(qTs) && normSymBase(sample.sym) === qSymBase) {
      const winSec = Number.isFinite(opts.excludeWindowSec) && opts.excludeWindowSec > 0
        ? opts.excludeWindowSec
        : maxTf * 60;
      const qLo = qTs - winSec, qHi = qTs + winSec;
      if (Math.abs((sample.t0 || 0) - qTs) <= winSec) return true;
      if (Number.isFinite(sStart) && Number.isFinite(sEnd) && sStart <= qHi && sEnd >= qLo) return true;
    }

    // 3) 盲测态跨资产同市场组同日历锁（±15 根，防止 ETH 519 盲测召回同日 BTC）
    if (opts.blind && Number.isFinite(qTs)) {
      const qGroup = opts.marketGroup || (opts.excludeSym ? marketGroupOf(opts.excludeSym) : null);
      const sGroup = sample.marketGroup || marketGroupOf(sample.sym);
      if (qGroup && qGroup !== 'other' && sGroup === qGroup) {
        const crossWin = maxTf * 15;
        const qLo = qTs - crossWin, qHi = qTs + crossWin;
        if (Math.abs((sample.t0 || 0) - qTs) <= crossWin) return true;
        if (Number.isFinite(sStart) && Number.isFinite(sEnd) && sStart <= qHi && sEnd >= qLo) return true;
      }
    }

    return false;
  }

  function _sampleMatchesPinned(sample, pinnedByFacet) {
    // 契约：同分面内 OR，跨分面 AND；绝不自动删除用户锁定条件
    if (!pinnedByFacet || !pinnedByFacet.size) return true;
    const allRefs = [...(sample.causalRefs || []), ...(sample.postRefs || []), ...(sample.tagRefs || [])];
    for (const [facet, wantedRefs] of pinnedByFacet.entries()) {
      if (!wantedRefs.length) continue;
      // 特殊处理 9 类 regimeTransition
      if (facet === 'rg.post' || facet === 'rg.transition') {
        const hit = wantedRefs.some(w => {
          const v = String(w.label || w.id || '');
          return (sample.regimeTransition && (sample.regimeTransition === v || `rg.tr:${sample.regimeTransition}` === w.id))
            || (sample.rgPost && (`rg.post:${sample.rgPost}` === w.id || sample.rgPost === v));
        });
        if (!hit) return false;
        continue;
      }
      if (facet === 'judg') {
        const hit = wantedRefs.some(w => sample.quality && (`judg:${sample.quality}` === w.id || sample.quality === w.id));
        if (!hit) return false;
        continue;
      }
      if (facet === 'value') {
        const hit = wantedRefs.some(w =>
          (w.id === 'value:mistake' && sample.isMistake) ||
          (sample.rating && (`value:${sample.rating}` === w.id || sample.rating === w.id))
        );
        if (!hit) return false;
        continue;
      }
      const hit = wantedRefs.some(wr => allRefs.some(sr => _pairTagSim(wr, sr) >= 0.55));
      if (!hit) return false;
    }
    return true;
  }

  function _groupPinnedByFacet(pinnedRefs) {
    const map = new Map();
    for (const r of (pinnedRefs || [])) {
      if (!r || !r.id) continue;
      const facet = r.facet || (r.id.includes(':') ? r.id.split(':')[0] : 'play');
      if (!map.has(facet)) map.set(facet, []);
      map.get(facet).push(r);
    }
    return map;
  }

  function _applyNms(sortedItems, minGapBars = 20) {
    const kept = [];
    for (const item of sortedItems) {
      const symBase = normSymBase(item.sample.sym);
      const tfSec = tfToSec(item.sample.tf);
      const gapSec = tfSec * minGapBars;
      const t0 = item.sample.t0 || 0;
      const dup = kept.some(k =>
        normSymBase(k.sample.sym) === symBase &&
        tfFamilyOf(k.sample.tf) === tfFamilyOf(item.sample.tf) &&
        Math.abs((k.sample.t0 || 0) - t0) < gapSec
      );
      if (!dup) kept.push(item);
    }
    return kept;
  }

  function _summarizeDir(matches, dirKey, opts = {}) {
    const isLong = dirKey === 'long';
    const mMatches = matches.filter(m => {
      const sd = m.sample.dir;
      return sd === dirKey || sd === 'both' || (isLong && sd === 1) || (!isLong && sd === -1);
    });

    // 1) 市场客观演化统计（所有带 marketOutcome 的样本，含 buy/wait/skip/note/market_scan）
    const horizons = {};
    for (const h of HORIZONS) {
      let resolvedN = 0, hit2N = 0, hit1N = 0;
      const mfes = [], maes = [], rets = [];
      for (const m of mMatches) {
        const mo = m.sample.marketOutcome?.[dirKey];
        const hh = mo?.horizons?.[h];
        if (!hh || !hh.resolved) continue;
        resolvedN++;
        if (hh.hit2RBeforeStop) hit2N++;
        if (hh.hit1RBeforeStop) hit1N++;
        mfes.push(hh.mfeR);
        maes.push(hh.maeR);
        rets.push(hh.closeRetPct);
      }
      const ci2 = wilsonCI(hit2N, resolvedN);
      const ci1 = wilsonCI(hit1N, resolvedN);
      horizons[h] = {
        n: resolvedN,
        hit2RCount: hit2N,
        hit2RRate: ci2.hideRatio ? null : ci2.p,
        hit2RCI: ci2,
        hit1RRate: ci1.hideRatio ? null : ci1.p,
        hit1RCI: ci1,
        medianMfeR: _median(mfes) != null ? +_median(mfes).toFixed(2) : null,
        medianMaeR: _median(maes) != null ? +_median(maes).toFixed(2) : null,
        medianRetPct: _median(rets) != null ? +_median(rets).toFixed(2) : null,
        smallSample: resolvedN < 8,
        hideRatio: resolvedN < 5,
      };
    }

    // 2) 我的历史执行统计（严格排除 market_scan，不把客观扫描混入个人战绩）
    const personal = mMatches.filter(m => m.sample.source !== 'market_scan');
    const buys = personal.filter(m => m.sample.choice === 'buy');
    const waits = personal.filter(m => m.sample.choice === 'wait');
    const skips = personal.filter(m => m.sample.choice === 'skip');
    const hideMyDetails = Boolean(opts.blind && !opts.revealed);

    let buyWins = 0, buyDecided = 0;
    const buyRs = [];
    for (const m of buys) {
      const mo = m.sample.myOutcome;
      if (!mo) continue;
      if (Number.isFinite(mo.rFinal)) buyRs.push(mo.rFinal);
      if (mo.win === true) { buyWins++; buyDecided++; }
      else if (mo.win === false) buyDecided++;
    }
    const wait20Hit = waits.filter(m => m.sample.marketOutcome?.[dirKey]?.horizons?.[20]?.hit2RBeforeStop).length;
    const skip20Hit = skips.filter(m => m.sample.marketOutcome?.[dirKey]?.horizons?.[20]?.hit2RBeforeStop).length;

    const my = hideMyDetails
      ? {
          buyCount: buys.length,
          waitCount: waits.length,
          skipCount: skips.length,
          hiddenInBlind: true,
        }
      : {
          buyCount: buys.length,
          waitCount: waits.length,
          skipCount: skips.length,
          buyWins,
          buyDecided,
          buyAvgR: buyRs.length ? +(buyRs.reduce((a, x) => a + x, 0) / buyRs.length).toFixed(2) : null,
          buyWinCI: wilsonCI(buyWins, buyDecided),
          waitHit2R20: waits.length >= 5 ? +(wait20Hit / waits.length).toFixed(4) : null,
          skipHit2R20: skips.length >= 5 ? +(skip20Hit / skips.length).toFixed(4) : null,
          hiddenInBlind: false,
        };

    const hideMarket = Boolean(opts.blind && !opts.revealed && !opts.decisionSubmitted);
    return {
      n: mMatches.length,
      personalN: personal.length,
      market: hideMarket ? { lockedUntilDecision: true, n: mMatches.length, horizons: null } : { lockedUntilDecision: false, n: mMatches.length, horizons },
      my,
    };
  }

  function _sanitizeSampleForBlind(sample, opts) {
    if (!opts.blind || opts.revealed) return sample;
    return {
      ...sample,
      sym: '匿名案例',
      t0: null,
      closed: null,
      sessionStart: null,
      sessionEnd: null,
      reflectionText: '',
      postRefs: [],
      regimeTransition: '',
      rgPost: '',
      marketOutcome: opts.decisionSubmitted ? sample.marketOutcome : null,
      myOutcome: sample.myOutcome ? { choice: sample.choice } : null,
      _masked: true,
    };
  }

  // ==================== 11. 主检索入口 search(queryCtx, samples, opts) ====================

  function search(queryCtx, samples, opts = {}) {
    const qBars = Array.isArray(queryCtx?.bars) ? queryCtx.bars : (Array.isArray(queryCtx) ? queryCtx : []);
    const qT0Idx = Number.isInteger(queryCtx?.barIdx) ? queryCtx.barIdx : (qBars.length - 1);
    const qTf = tfNorm(queryCtx?.tf || opts.tf || '1D');
    const qSym = queryCtx?.sym || opts.sym || '';
    const qDirRaw = opts.dir ?? queryCtx?.dir ?? 0;
    const qDir = (qDirRaw === 1 || qDirRaw === 'long' || qDirRaw === '多') ? 1
      : (qDirRaw === -1 || qDirRaw === 'short' || qDirRaw === '空') ? -1 : 0;

    const qDesc = queryCtx?.descriptor || extractQueryDescriptor(qBars, qT0Idx, {
      tf: qTf,
      sym: qSym,
      dir: qDir,
      dailyCtx: queryCtx?.dailyCtx,
      htfBars: queryCtx?.htfBars,
      rs20: queryCtx?.rs20,
    });

    if (!qDesc) {
      return {
        query: null,
        calibration: { p50: 0.44, p85: 0.58, p95: 0.68, p99: 0.78, baselineN: 0, empirical: false },
        matches: [],
        relaxSuggestions: [],
        summary: {
          total: 0,
          poolIndexed: 0,
          byDir: { long: _summarizeDir([], 'long', opts), short: _summarizeDir([], 'short', opts) },
          topViolations: [],
        },
      };
    }

    const blind = Boolean(opts.blind || queryCtx?.blind);
    const revealed = Boolean(opts.revealed || queryCtx?.revealed);
    const decisionSubmitted = Boolean(opts.decisionSubmitted);
    const tfMode = opts.tfMode || 'exact'; // 'exact' | 'family' | 'all'
    const topK = Math.max(1, Number(opts.topK) || 12);
    const sourcesSet = Array.isArray(opts.sources) && opts.sources.length ? new Set(opts.sources) : null;

    // 盲测未揭晓时强制忽略事后面过滤（防止用结果标签反向套出盲测信息）
    const rawPinned = Array.isArray(opts.pinnedTags) ? opts.pinnedTags : [];
    const effectivePinned = (blind && !revealed)
      ? rawPinned.filter(r => isCausalFacet(r.facet || (r.id?.includes(':') ? r.id.split(':')[0] : 'play')))
      : rawPinned;
    const pinnedByFacet = _groupPinnedByFacet(effectivePinned);

    const userQueryRefs = [
      ...effectivePinned.filter(r => isCausalFacet(r.facet)),
      ...(Array.isArray(opts.softTags) ? opts.softTags.filter(r => isCausalFacet(r.facet)) : []),
    ];

    const spoilerOpts = {
      blind,
      excludeId: opts.excludeId || queryCtx?.excludeId || null,
      qSymBase: (opts.excludeSym || qSym) ? normSymBase(opts.excludeSym || qSym) : null,
      qTs: Number(opts.excludeTs ?? qDesc.lastTs),
      excludeWindowSec: Number.isFinite(opts.excludeWindowSec) && opts.excludeWindowSec > 0 ? opts.excludeWindowSec : 0,
      qTfSec: qDesc.tfSec || tfToSec(qTf),
      qGroup: queryCtx?.marketGroup || marketGroupOf(qSym),
      sessionId: (opts.sessionId ?? queryCtx?.sessionId) != null ? String(opts.sessionId ?? queryCtx?.sessionId) : null,
      sessionStart: opts.sessionStart ?? queryCtx?.sessionStart,
      sessionEnd: opts.sessionEnd ?? queryCtx?.sessionEnd,
    };

    const allWithFeat = [];
    const baseCandidates = []; // 通过防剧透、来源、方向与周期过滤
    let exactTfCount = 0;
    let familyTfCount = 0;

    for (let i = 0; i < (samples ? samples.length : 0); i++) {
      const s = samples[i];
      if (!s || !s.features) continue;
      if (sourcesSet && !sourcesSet.has(s.source)) continue;
      if (opts.onlyCurated && !s.curated) continue;
      if (_isSpoilerFast(s, spoilerOpts)) continue;

      if (qDir !== 0) {
        const sDir = s.dir === 'long' || s.dir === 1 ? 1 : (s.dir === 'short' || s.dir === -1 ? -1 : 0);
        if (sDir !== 0 && sDir !== qDir) continue;
      }
      allWithFeat.push(s);

      const sTf = s.tf || s.features.tf;
      const sameExact = sTf === qTf || tfNorm(sTf) === qTf;
      const sFam = s.tfFamily || tfFamilyOf(sTf);
      const sameFam = sFam === qDesc.tfFamily;
      if (sameExact) exactTfCount++;
      if (sameFam) familyTfCount++;

      if (tfMode === 'exact' && !sameExact) continue;
      if (tfMode === 'family' && !sameFam) continue;
      baseCandidates.push(s);
    }

    // 应用用户锁定芯片硬过滤（绝不自动丢弃）
    const filtered = pinnedByFacet.size
      ? baseCandidates.filter(s => _sampleMatchesPinned(s, pinnedByFacet))
      : baseCandidates;

    const idfMap = opts.idfMap || buildIdfMap(allWithFeat);
    const calibration = opts.calibration || calibrateBaseline(allWithFeat, { idfMap });

    // Stage 1: 全量零分配快速向量 + 对称标签召回（O(N) 维护 Top-M 候选池，免 2000 笔全量排序与对象分配）
    const mode = opts.weightMode || (userQueryRefs.length ? 'tags' : 'balanced');
    const regObj = _reg();
    const regPair = regObj && typeof regObj.tagPairSimilarity === 'function' ? regObj.tagPairSimilarity : null;
    const qAuto = (qDesc.autoRefs || []).filter(r => isCausalFacet(r.facet));
    const idfObj = Object.create(null);
    if (idfMap && typeof idfMap.forEach === 'function') idfMap.forEach((v, k) => { idfObj[k] = v; });
    const qAutoW = new Float64Array(qAuto.length);
    const qAutoMaps = new Array(qAuto.length);
    for (let i = 0; i < qAuto.length; i++) {
      qAutoW[i] = idfObj[qAuto[i].id] || 1.0;
      qAutoMaps[i] = Object.create(null);
    }
    const qUserW = new Float64Array(userQueryRefs.length);
    const qUserMaps = new Array(userQueryRefs.length);
    for (let i = 0; i < userQueryRefs.length; i++) {
      qUserW[i] = (idfObj[userQueryRefs[i].id] || 1.0) * 1.25;
      qUserMaps[i] = Object.create(null);
    }
    const s1Ctx = {
      qAuto, qAutoW, qAutoMaps, cRevMap: Object.create(null),
      qUser: userQueryRefs, qUserW, qUserMaps, idfObj, regPair,
      w0: mode === 'tags' ? 0.30 : mode === 'shape' ? 0.58 : mode === 'structure' ? 0.22 : 0.35,
      w1: mode === 'tags' ? 0.25 : mode === 'shape' ? 0.27 : mode === 'structure' ? 0.53 : 0.35,
      w2: mode === 'tags' ? 0.40 : mode === 'shape' ? 0.10 : mode === 'structure' ? 0.20 : 0.25,
      w3: 0.05,
    };

    const rerankLimit = Math.max(24, topK * 2);
    const rerankPool = [];
    let minTopRaw = -1;
    for (let i = 0; i < filtered.length; i++) {
      const s = filtered[i];
      const raw = _fastStage1Raw(qDesc, s.features, s.causalRefs, s1Ctx);
      if (raw < 0) continue;
      if (rerankPool.length < rerankLimit) {
        rerankPool.push({ sample: s, raw });
        if (rerankPool.length === rerankLimit) {
          rerankPool.sort((a, b) => b.raw - a.raw);
          minTopRaw = rerankPool[rerankLimit - 1].raw;
        }
      } else if (raw > minTopRaw) {
        let pos = rerankLimit - 1;
        while (pos > 0 && rerankPool[pos - 1].raw < raw) {
          rerankPool[pos] = rerankPool[pos - 1];
          pos--;
        }
        rerankPool[pos] = { sample: s, raw };
        minTopRaw = rerankPool[rerankLimit - 1].raw;
      }
    }
    if (rerankPool.length < rerankLimit) rerankPool.sort((a, b) => b.raw - a.raw);

    // Stage 2: Top-36 候选做开放起点/定终点 T0 的带状 DTW 精排
    const reranked = [];
    for (const item of rerankPool) {
      const sc = scorePair(qDesc, item.sample.features, {
        useDtw: true,
        dtwBand: opts.dtwBand || 3,
        idfMap,
        userQueryRefs,
        caseCausalRefs: item.sample.causalRefs,
        weightMode: opts.weightMode,
        skipDiffAlerts: false,
      });
      if (!sc) continue;
      // 温和的经典/实盘平局微调（最多 +1.5%，不逆转实质差距）
      const tieBoost = (item.sample.rating === 'star' ? 0.012 : 0) + (item.sample.source === 'live_trade' ? 0.006 : 0);
      const finalRaw = clamp(sc.raw + tieBoost, 0, 1);

      let tier = 'below';
      let tierLabel = '低相似';
      if (finalRaw >= calibration.p99 || sc.raw >= 0.88) { tier = 'high'; tierLabel = '高度相似'; }
      else if (finalRaw >= calibration.p95) { tier = 'mid'; tierLabel = '相似'; }
      else if (finalRaw >= calibration.p85) { tier = 'weak'; tierLabel = '弱相似'; }

      if (tier === 'below' && !opts.includeBelowP85) continue;

      reranked.push({
        sample: item.sample,
        raw: finalRaw,
        score: Math.round(finalRaw * 100),
        tier,
        tierLabel,
        breakdown: sc.breakdown,
        align: sc.align,
        matchedChips: sc.matchedChips,
        diffAlerts: sc.diffAlerts,
        relaxedBadges: [],
      });
    }

    reranked.sort((a, b) => b.raw - a.raw || (b.sample.t0 || 0) - (a.sample.t0 || 0));
    const deduped = _applyNms(reranked, Number(opts.nmsGapBars) || 20);
    const matches = deduped.slice(0, topK);

    // 统计违规规则（盲测决策前允许展示违规习惯警示，不泄露具体案例盈亏）
    const violMap = new Map();
    for (const m of matches) {
      for (const r of (m.sample.postRefs || [])) {
        if (r.facet === 'rule' || r.facet === 'exec') {
          const k = r.id;
          const prev = violMap.get(k) || { id: r.id, label: r.label || r.id, count: 0 };
          prev.count++;
          violMap.set(k, prev);
        }
      }
    }
    const topViolations = [...violMap.values()].sort((a, b) => b.count - a.count).slice(0, 3);

    // 渐进放宽建议（绝不自动删除用户锁定条件，只提供一键操作建议）
    const relaxSuggestions = [];
    if (tfMode === 'exact' && matches.length < 5 && familyTfCount > exactTfCount) {
      relaxSuggestions.push({
        id: 'relax:tf_family',
        label: `放宽至同级周期族（${qDesc.tfFamily === 'intraday' ? '15m/1H/4H' : '1D/1W'}），候选 +${familyTfCount - exactTfCount} 笔`,
        deltaCount: familyTfCount - exactTfCount,
        patch: { tfMode: 'family' },
      });
    }
    if (pinnedByFacet.size >= 2 && matches.length < 3) {
      const facets = [...pinnedByFacet.keys()];
      for (const dropFacet of facets) {
        const subMap = new Map(pinnedByFacet);
        subMap.delete(dropFacet);
        const subCount = baseCandidates.filter(s => _sampleMatchesPinned(s, subMap)).length;
        if (subCount > filtered.length) {
          const droppedLabels = pinnedByFacet.get(dropFacet).map(x => x.label || x.id).join('/');
          relaxSuggestions.push({
            id: `relax:drop:${dropFacet}`,
            label: `放宽「${droppedLabels}」（满足其余 ${facets.length - 1}/${facets.length} 个条件），候选共 ${subCount} 笔`,
            deltaCount: subCount - filtered.length,
            patch: { dropFacet },
          });
        }
      }
    }

    const sumOpts = { blind, revealed, decisionSubmitted };
    const summary = {
      total: matches.length,
      poolIndexed: filtered.length,
      poolTotal: allWithFeat.length,
      byDir: {
        long: _summarizeDir(matches, 'long', sumOpts),
        short: _summarizeDir(matches, 'short', sumOpts),
      },
      topViolations,
    };

    const outputMatches = matches.map(m => ({
      ...m,
      sample: _sanitizeSampleForBlind(m.sample, sumOpts),
    }));

    const barsSlice = [];
    if (qBars.length && qT0Idx >= 0) {
      const sStart = Math.max(0, qT0Idx - 79);
      for (let i = sStart; i <= qT0Idx; i++) {
        const nb = _readBar(qBars[i]);
        if (nb) barsSlice.push(nb);
      }
    }

    return {
      query: {
        sym: blind && !revealed ? '盲测当前盘面' : qSym,
        tf: qTf,
        tfFamily: qDesc.tfFamily,
        t0: blind && !revealed ? null : qDesc.lastTs,
        barIdx: qT0Idx,
        barsSlice,
        autoChips: qDesc.autoChips,
        rgPreAuto: qDesc.rgPreAuto,
        envKey: qDesc.envKey,
        descriptor: qDesc,
      },
      calibration,
      matches: outputMatches,
      relaxSuggestions,
      summary,
    };
  }

  const api = {
    VERSION,
    FEATURE_VERSION,
    TF_SEC,
    HORIZONS,
    tfNorm,
    tfToSec,
    tfFamilyOf,
    normSymBase,
    marketGroupOf,
    isCausalFacet,
    normalizeBarsCausal,
    extractQueryDescriptor,
    extractCompactFeatureStub,
    descriptorFromStub,
    openStartDtw,
    scorePair,
    buildIdfMap,
    calibrateBaseline,
    wilsonCI,
    computeMarketOutcome,
    search,
  };

  root.RetrievalCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
