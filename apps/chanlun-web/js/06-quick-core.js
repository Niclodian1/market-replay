// js/06-quick-core.js — 快速下单的纯计算: 市场环境自动判定 + 四大类15项入场信号(含均线20/60/120自动配级) + 默认止损。
// Bar tuple 与 PracticeCore 一致: [UTC秒, open, high, low, close, volume|null]。
// 只使用传入数组(调用方保证截止当前K线), 不访问任何未来数据。
(function(root){
'use strict';
const VERSION = 'quick-order/2';

const MA_PERIODS = [20, 60, 120];
const MA_SINGLE_LEVELS = ['MA20', 'MA60', 'MA120'];
const MA_MULTI_LEVELS = ['20/60', '60/120', '20/120', '20/60/120'];

// 四大类入场信号目录（唯一权威定义，快速条 / 右侧表单 / 测试共用）
const SIGNAL_CATALOG = [
  {
    key: 'ma', label: '均线', items: [
      { id: '均线突破', short: '突破', maLevels: MA_SINGLE_LEVELS, defaultLevel: 'MA20' },
      { id: '假突破收回', short: '假突破收回', maLevels: MA_SINGLE_LEVELS, defaultLevel: 'MA20' },
      { id: '粘合后突破', short: '粘合后突破', maLevels: MA_MULTI_LEVELS, defaultLevel: '20/60' },
      { id: '双均线突破', short: '双均线突破', maLevels: MA_MULTI_LEVELS, defaultLevel: '20/60' },
      { id: '均线回踩', short: '均线回踩', maLevels: MA_SINGLE_LEVELS, defaultLevel: 'MA20' },
    ],
  },
  {
    key: 'kline', label: '裸K', items: [
      { id: 'Pinbar', short: 'Pinbar' },
      { id: '吞没', short: '吞没' },
      { id: '大阳线', short: '大阳线' },
      { id: '大阴线', short: '大阴线' },
    ],
  },
  {
    key: 'struct', label: '结构', items: [
      { id: '蓄势', short: '蓄势' },
      { id: '收敛突破', short: '收敛突破' },
      { id: '区间反转', short: '区间反转' },
      { id: '趋势线/前高突破', short: '趋势线/前高突破' },
    ],
  },
  {
    key: 'mom', label: '动能', items: [
      { id: '背离', short: '背离' },
      { id: '放量启动', short: '放量启动' },
    ],
  },
];

const SIGNAL_META = {};
for (const cat of SIGNAL_CATALOG){
  for (const it of cat.items){
    SIGNAL_META[it.id] = { ...it, cat: cat.key, catLabel: cat.label };
  }
}

function formatSignal(id, level){
  const m = SIGNAL_META[id];
  if (m && m.maLevels){
    const lv = level && m.maLevels.includes(level) ? level : m.defaultLevel;
    return `${id}(${lv})`;
  }
  return String(id || '');
}

function parseSignal(raw){
  const s = String(raw || '').trim();
  const match = s.match(/^(.+?)\(([^()]+)\)$/);
  if (match && SIGNAL_META[match[1]]){
    const meta = SIGNAL_META[match[1]];
    const lv = meta.maLevels?.includes(match[2]) ? match[2] : (meta.defaultLevel || null);
    return { id: match[1], level: lv, cat: meta.cat };
  }
  if (SIGNAL_META[s]){
    const meta = SIGNAL_META[s];
    return { id: s, level: meta.defaultLevel || null, cat: meta.cat };
  }
  return { id: s, level: null, cat: null };
}

function nextMaLevel(id, curLevel){
  const m = SIGNAL_META[id];
  if (!m || !m.maLevels) return null;
  const idx = m.maLevels.indexOf(curLevel);
  return m.maLevels[(idx + 1) % m.maLevels.length];
}

// 阈值集中在这里, 需要时直接调
const CFG = {
  ma120FlatPct: 0.3,       // MA120 近5根变化率绝对值 ≤ 此值视为走平(%)
  ma120Lookback: 5,
  reclaimMaxBars: 3,       // 假突破收回: 允许在均线另一侧停留 1~3 根后收回
  clusterLookback: 4,      // 粘合后突破: 向前检查均线粘合的窗口根数
  clusterMaxPct: 0.016,    // 均线粘合最大相对间距 (1.6%)
  clusterAtrMult: 0.85,    // 或均线间距 ≤ 0.85×ATR14
  pullbackTouchPct: 0.008, // 均线回踩: 影线距均线 ≤ 0.8% 或 0.25×ATR
  pullbackAtrMult: 0.25,
  pullbackMaxPierce: 0.03, // 回踩允许略微刺穿但不能深破 3%
  pinWickRatio: 0.50,      // Pinbar 主影线占全振幅 ≥ 50%
  pinBodyMaxRatio: 0.35,   // Pinbar 实体占全振幅 ≤ 35%
  pinOppMaxRatio: 0.25,    // Pinbar 反向影线 ≤ 25%
  bigBarAtrMult: 1.2,      // 大阳/大阴线: 实体 ≥ 1.2×ATR14 (或涨跌幅 ≥ 3%)
  bigBarPct: 0.03,
  bigBarBodyRatio: 0.55,   // 大阳/大阴线: 实体占比 ≥ 55%
  squeezeLookback: 14,     // 收敛突破前窗(根)
  squeezeContractRatio: 0.78,
  squeezeBoxAtrMult: 3.5,
  rangeLookback: 20,       // 震荡区间统计窗口(根)
  rangeMaxEff: 0.45,       // 区间效率上限(低效率=震荡箱体)
  rangeEdgeRatio: 0.25,    // 触及区间上下 25% 边界视为反转测试位
  breakoutLookback: 20,    // 前高/前低突破窗口(根)
  volSpikeMult: 1.8,       // 放量启动: 成交量 ≥ 1.8×20日均量
  volLookback: 20,
  swingLookback: 20,       // 前一个波段低/高点: 向前最多找 20 根
  atrStopMult: 1.5,
};

const sma = (cs, p, end = cs.length) => {
  if (end < p) return null;
  let s = 0; for (let k = end - p; k < end; k++) s += cs[k][4];
  return s / p;
};

function atr14(cs){
  if (cs.length < 15) return null;
  let s = 0;
  for (let k = cs.length - 14; k < cs.length; k++){
    const x = cs[k], pc = cs[k-1][4];
    s += Math.max(x[2]-x[3], Math.abs(x[2]-pc), Math.abs(x[3]-pc));
  }
  return s / 14;
}

// 市场环境: { ma120dir:'MA120向上'|'MA120向下'|'MA120走平'|null, pricepos:'价格在MA120以上'|'价格在MA120以下'|null }
function market(cs){
  const out = { ma120dir:null, pricepos:null, ma120:null, change5Pct:null };
  if (!Array.isArray(cs) || !cs.length) return out;
  const n = cs.length, b = cs[n-1];
  const now = sma(cs, 120), prior = sma(cs, 120, n - CFG.ma120Lookback);
  out.ma120 = now;
  if (now != null) out.pricepos = b[4] >= now ? '价格在MA120以上' : '价格在MA120以下';
  if (now != null && prior != null && prior > 0){
    const ch = 100 * (now / prior - 1);
    out.change5Pct = ch;
    out.ma120dir = ch > CFG.ma120FlatPct ? 'MA120向上' : ch < -CFG.ma120FlatPct ? 'MA120向下' : 'MA120走平';
  }
  return out;
}

function isStrongBar(bar, dir, atr){
  const [, o, h, l, c] = bar;
  const rng = h - l;
  const body = (c - o) * dir;
  if (!(rng > 0) || !(body > 0)) return false;
  if (body / rng < CFG.bigBarBodyRatio) return false;
  const byAtr = atr != null && atr > 0 && body >= CFG.bigBarAtrMult * atr;
  const byPct = o > 0 && body / o >= CFG.bigBarPct;
  return byAtr || byPct;
}

// 本地纯因果轻量 MACD(12,26,9) 柱体背离检测(不依赖 3seg 叠加)
function detectLocalMacdDivergence(cs, long){
  const n = cs.length;
  if (n < 45) return false;
  const start = Math.max(0, n - 120);
  const k12 = 2 / 13, k26 = 2 / 27, k9 = 2 / 10;
  let e12 = cs[start][4], e26 = cs[start][4], sig = 0;
  const hist = [];
  for (let i = start; i < n; i++){
    const c = cs[i][4];
    if (i > start){
      e12 = c * k12 + e12 * (1 - k12);
      e26 = c * k26 + e26 * (1 - k26);
    }
    const dif = e12 - e26;
    sig = i === start ? dif : dif * k9 + sig * (1 - k9);
    hist.push(dif - sig);
  }
  const m = hist.length;
  if (m < 28) return false;
  const hNow = hist[m - 1], hPrev = hist[m - 2];
  // 当根柱体需已开始拐头缩短(右侧确认)
  if (long){
    if (!(hPrev < 0 && hNow > hPrev)) return false;
    // 近 4 根内有局部低价, 对比 6~25 根前的波段低价
    const recentSlice = cs.slice(n - 4, n);
    const recentLow = Math.min(...recentSlice.map(x => x[3]));
    const recentHistMin = Math.min(...hist.slice(m - 4, m));
    const priorSlice = cs.slice(n - 25, n - 5);
    const priorLow = Math.min(...priorSlice.map(x => x[3]));
    const priorHistMin = Math.min(...hist.slice(m - 25, m - 5));
    return recentLow < priorLow && priorHistMin < 0 && recentHistMin > priorHistMin * 0.8;
  } else {
    if (!(hPrev > 0 && hNow < hPrev)) return false;
    const recentSlice = cs.slice(n - 4, n);
    const recentHigh = Math.max(...recentSlice.map(x => x[2]));
    const recentHistMax = Math.max(...hist.slice(m - 4, m));
    const priorSlice = cs.slice(n - 25, n - 5);
    const priorHigh = Math.max(...priorSlice.map(x => x[2]));
    const priorHistMax = Math.max(...hist.slice(m - 25, m - 5));
    return recentHigh > priorHigh && priorHistMax > 0 && recentHistMax < priorHistMax * 0.8;
  }
}

// 四大类纯因果入场信号识别，返回 { items:[{id,cat,level,label}], labels:[...], levels:{[id]:level} }
function detectSignals(cs, side = '多', extra = {}){
  const items = [];
  const levels = {};
  const add = (id, level = null) => {
    const meta = SIGNAL_META[id];
    if (!meta || items.some(x => x.id === id)) return;
    const lv = meta.maLevels ? (level && meta.maLevels.includes(level) ? level : meta.defaultLevel) : null;
    if (lv) levels[id] = lv;
    items.push({ id, cat: meta.cat, level: lv, label: formatSignal(id, lv) });
  };
  if (!Array.isArray(cs) || cs.length < 2) return { items, labels: [], levels };

  const n = cs.length, b = cs[n - 1], pb = cs[n - 2];
  const [, o, h, l, c, vol] = b;
  const range = h - l, body = Math.abs(c - o);
  const atr = atr14(cs);
  const long = side !== '空';

  // ==================== 一、均线类 (自动匹配 20 / 60 / 120) ====================
  const maNow = {}, maPrev = {};
  for (const p of MA_PERIODS){
    maNow[p] = sma(cs, p, n);
    maPrev[p] = sma(cs, p, n - 1);
  }

  // 1a. 假突破收回: 先在均线同侧，随后 1~3 根收在均线另一侧，当根收盘重新收回同侧
  const reclaimed = [];
  for (const p of MA_PERIODS){
    const m = maNow[p], mp = maPrev[p];
    if (m == null || mp == null) continue;
    const crossNow = long ? (pb[4] < mp && c > m) : (pb[4] > mp && c < m);
    if (!crossNow) continue;
    let outBars = 1;
    let foundPriorSameSide = false;
    for (let k = 2; k <= CFG.reclaimMaxBars + 1; k++){
      const endIdx = n - k;
      if (endIdx < p) break;
      const mk = sma(cs, p, endIdx);
      const ck = cs[endIdx - 1][4];
      const onOtherSide = long ? ck < mk : ck > mk;
      if (onOtherSide){
        outBars++;
      } else {
        if (outBars <= CFG.reclaimMaxBars) foundPriorSameSide = true;
        break;
      }
    }
    if (foundPriorSameSide) reclaimed.push(p);
  }

  // 1b. 突破 / 双均线突破 (智能去重: 同时穿 ≥2 条归并到「双均线突破」; 单条若已被「假突破收回」命中则不重复亮普通突破)
  const crossed = [];
  for (const p of MA_PERIODS){
    const m = maNow[p], mp = maPrev[p];
    if (m == null || mp == null) continue;
    const hit = long ? (pb[4] < mp && c > m) : (pb[4] > mp && c < m);
    if (hit) crossed.push(p);
  }

  if (crossed.length >= 2){
    add('双均线突破', crossed.join('/'));
  } else if (crossed.length === 1){
    const p = crossed[0];
    if (reclaimed.includes(p)) add('假突破收回', 'MA' + p);
    else add('均线突破', 'MA' + p);
  }
  // 如果双均线突破同时还包含某条均线的假突破收回，单独也保留假突破收回（大级别优先）
  if (crossed.length >= 2 && reclaimed.length){
    add('假突破收回', 'MA' + reclaimed[reclaimed.length - 1]);
  }

  // 1c. 粘合后突破: 前 4 根内 ≥2 条 MA 极度收敛，当根顺向突破均线束
  const clusterCombos = [[20, 60, 120], [20, 60], [60, 120]];
  for (const combo of clusterCombos){
    if (combo.some(p => maNow[p] == null || n - CFG.clusterLookback < p)) continue;
    let tight = true;
    let prevInsideOrOther = false;
    for (let off = 1; off <= CFG.clusterLookback; off++){
      const endIdx = n - off;
      const vals = combo.map(p => sma(cs, p, endIdx));
      const mx = Math.max(...vals), mn = Math.min(...vals);
      const mid = (mx + mn) / 2;
      const spread = mx - mn;
      const thr = Math.max(mid * CFG.clusterMaxPct, (atr || 0) * CFG.clusterAtrMult);
      if (!(mid > 0) || spread > thr){ tight = false; break; }
      const ck = cs[endIdx - 1][4];
      if (off === 1 && (long ? ck <= mx * 1.004 : ck >= mn * 0.996)) prevInsideOrOther = true;
    }
    if (!tight || !prevInsideOrOther) continue;
    const curVals = combo.map(p => maNow[p]);
    const curMx = Math.max(...curVals), curMn = Math.min(...curVals);
    const brokeOut = long
      ? (c > curMx && c > o && c > pb[4] && (c - curMx) / c >= 0.002)
      : (c < curMn && c < o && c < pb[4] && (curMn - c) / c >= 0.002);
    if (brokeOut){
      add('粘合后突破', combo.join('/'));
      break;
    }
  }

  // 1d. 均线回踩: 顺势运行于均线同侧，当根盘中回探触及均线并收盘站稳(优先匹配最贴近影线极值的均线)
  let bestPullback = null;
  for (const p of MA_PERIODS){
    const m = maNow[p], mp = maPrev[p];
    if (m == null || mp == null) continue;
    const touchBand = Math.max(m * CFG.pullbackTouchPct, (atr || 0) * CFG.pullbackAtrMult);
    if (long){
      const stayedAbove = pb[4] > mp && c > m;
      const touched = l <= m + touchBand && l >= m * (1 - CFG.pullbackMaxPierce);
      const stabilized = c >= o || (range > 0 && (c - l) / range >= 0.45);
      if (stayedAbove && touched && stabilized){
        const dist = Math.abs(l - m) / m;
        if (!bestPullback || dist < bestPullback.dist) bestPullback = { p, dist };
      }
    } else {
      const stayedBelow = pb[4] < mp && c < m;
      const touched = h >= m - touchBand && h <= m * (1 + CFG.pullbackMaxPierce);
      const stabilized = c <= o || (range > 0 && (h - c) / range >= 0.45);
      if (stayedBelow && touched && stabilized){
        const dist = Math.abs(h - m) / m;
        if (!bestPullback || dist < bestPullback.dist) bestPullback = { p, dist };
      }
    }
  }
  if (bestPullback) add('均线回踩', 'MA' + bestPullback.p);

  // ==================== 二、裸K类 ====================
  if (range > 0){
    const lowerWick = Math.min(o, c) - l;
    const upperWick = h - Math.max(o, c);
    const pBody = Math.abs(pb[4] - pb[1]);
    // Pinbar
    const isPin = long
      ? (lowerWick / range >= CFG.pinWickRatio && body / range <= CFG.pinBodyMaxRatio && upperWick / range <= CFG.pinOppMaxRatio)
      : (upperWick / range >= CFG.pinWickRatio && body / range <= CFG.pinBodyMaxRatio && lowerWick / range <= CFG.pinOppMaxRatio);
    if (isPin) add('Pinbar');

    // 吞没
    const isEngulf = long
      ? (c > o && pb[4] < pb[1] && body > pBody && c >= pb[1] && o <= pb[4] * 1.002)
      : (c < o && pb[4] > pb[1] && body > pBody && c <= pb[1] && o >= pb[4] * 0.998);
    if (isEngulf) add('吞没');
  }
  // 大阳线 / 大阴线（按当前开仓方向自动预选，手动可任意点选）
  if (long && isStrongBar(b, 1, atr)) add('大阳线');
  if (!long && isStrongBar(b, -1, atr)) add('大阴线');

  // ==================== 三、结构类 (蓄势默认手选) ====================
  // 3a. 收敛突破: 前窗振幅收窄后当根收盘突破前窗高低点
  if (n >= CFG.squeezeLookback + 2){
    const pre = cs.slice(n - 1 - CFG.squeezeLookback, n - 1);
    const half = Math.floor(pre.length / 2);
    const pre1 = pre.slice(0, half), pre2 = pre.slice(half);
    const avgRng = arr => arr.reduce((a, x) => a + (x[2] - x[3]), 0) / arr.length;
    const hi2 = Math.max(...pre2.map(x => x[2])), lo2 = Math.min(...pre2.map(x => x[3]));
    const hiAll = Math.max(...pre.map(x => x[2])), loAll = Math.min(...pre.map(x => x[3]));
    const r1 = avgRng(pre1), r2 = avgRng(pre2);
    const contracted = (r1 > 0 && r2 <= r1 * CFG.squeezeContractRatio)
      || (atr != null && atr > 0 && (hi2 - lo2) <= atr * CFG.squeezeBoxAtrMult);
    const broke = long ? (c > hiAll && c > o) : (c < loAll && c < o);
    if (contracted && broke) add('收敛突破');
  }

  // 3b. 区间反转: 前窗低效率箱体 + 触及边界拒绝反转
  if (n >= 12 && range > 0){
    const winStart = Math.max(0, n - 1 - CFG.rangeLookback);
    const pre = cs.slice(winStart, n - 1);
    if (pre.length >= 8){
      let hi = -Infinity, lo = Infinity, path = 0;
      for (let k = 0; k < pre.length; k++){
        const x = pre[k];
        if (x[2] > hi) hi = x[2];
        if (x[3] < lo) lo = x[3];
        if (k > 0) path += Math.abs(x[4] - pre[k - 1][4]);
      }
      const span = hi - lo;
      const net = Math.abs(pre[pre.length - 1][4] - pre[0][4]);
      const isBox = span > 0 && (path > 0 ? net / path <= CFG.rangeMaxEff : true);
      if (isBox){
        const lowerWick = Math.min(o, c) - l;
        const upperWick = h - Math.max(o, c);
        const pBody = Math.abs(pb[4] - pb[1]);
        if (long){
          const nearBottom = l <= lo + span * CFG.rangeEdgeRatio;
          const pin = lowerWick / range >= 0.45 && c >= o;
          const bounce = c > o && (c - l) / range >= 0.65 && body / range >= 0.35;
          const engulf = c > o && pb[4] < pb[1] && c >= pb[1] && body > pBody;
          if (nearBottom && (pin || bounce || engulf)) add('区间反转');
        } else {
          const nearTop = h >= hi - span * CFG.rangeEdgeRatio;
          const pin = upperWick / range >= 0.45 && c <= o;
          const drop = c < o && (h - c) / range >= 0.65 && body / range >= 0.35;
          const engulf = c < o && pb[4] > pb[1] && c <= pb[1] && body > pBody;
          if (nearTop && (pin || drop || engulf)) add('区间反转');
        }
      }
    }
  }

  // 3c. 趋势线/前高突破: 首次收盘突破前 20 根最高价/最低价
  if (n >= CFG.breakoutLookback + 2){
    const pre = cs.slice(n - 1 - CFG.breakoutLookback, n - 1);
    const prevPre = cs.slice(n - 2 - CFG.breakoutLookback, n - 2);
    if (long){
      const hi20 = Math.max(...pre.map(x => x[2]));
      const prevHi20 = Math.max(...prevPre.map(x => x[2]));
      if (c > hi20 && pb[4] <= prevHi20 && c > o) add('趋势线/前高突破');
    } else {
      const lo20 = Math.min(...pre.map(x => x[3]));
      const prevLo20 = Math.min(...prevPre.map(x => x[3]));
      if (c < lo20 && pb[4] >= prevLo20 && c < o) add('趋势线/前高突破');
    }
  }

  // ==================== 四、动能类 ====================
  // 4a. 背离
  if (extra.macdDivergence || detectLocalMacdDivergence(cs, long)) add('背离');

  // 4b. 放量启动: 成交量 ≥ 1.8 × 近20日均量 且顺向收线（跳过无量品种）
  if (n >= CFG.volLookback + 1 && Number.isFinite(vol) && vol > 0){
    const preVols = [];
    for (let k = n - 1 - CFG.volLookback; k < n - 1; k++){
      const v = cs[k][5];
      if (Number.isFinite(v) && v > 0) preVols.push(v);
    }
    if (preVols.length >= 15){
      const avgV = preVols.reduce((a, v) => a + v, 0) / preVols.length;
      const dirOk = long ? c > o : c < o;
      if (avgV > 0 && vol >= avgV * CFG.volSpikeMult && dirOk) add('放量启动');
    }
  }

  return { items, labels: items.map(x => x.label), levels };
}

function signals(cs, side = '多', extra = {}){
  return detectSignals(cs, side, extra).labels;
}

// 默认止损: 'bar' 本根极值 / 'swing' 前一个波段极值 / 'atr' 入场 ∓ 1.5ATR。无效(不在不利方向)返回 null。
function stop(cs, side = '多', method = 'bar', entryPx = null){
  if (!Array.isArray(cs) || !cs.length) return null;
  const n = cs.length, b = cs[n-1], long = side !== '空';
  const entry = Number.isFinite(entryPx) && entryPx > 0 ? entryPx : b[4];
  let v = null;
  if (method === 'bar') v = long ? b[3] : b[2];
  else if (method === 'atr'){ const a = atr14(cs); v = a ? (long ? entry - CFG.atrStopMult * a : entry + CFG.atrStopMult * a) : null; }
  else if (method === 'swing'){
    // 最近一个确认的分型极值(左右各 2 根), 不含当前根; 找不到时退回区间极值
    const from = Math.max(2, n - 1 - CFG.swingLookback);
    for (let k = n - 3; k >= from; k--){
      const x = cs[k], L = [cs[k-1], cs[k-2]], R = [cs[k+1], cs[k+2]];
      if (!R[1]) continue;
      const ok = long ? [...L, ...R].every(y => y[3] > x[3]) : [...L, ...R].every(y => y[2] < x[2]);
      const px = long ? x[3] : x[2];
      if (ok && (long ? px < entry : px > entry)){ v = px; break; }
    }
    if (v == null){
      const part = cs.slice(Math.max(0, n - 1 - CFG.swingLookback), n);
      v = long ? Math.min(...part.map(x => x[3])) : Math.max(...part.map(x => x[2]));
    }
  }
  if (!Number.isFinite(v) || v <= 0) return null;
  return (long ? v < entry : v > entry) ? v : null;
}

function stops(cs, side = '多', entryPx = null){
  return {
    bar: stop(cs, side, 'bar', entryPx),
    swing: stop(cs, side, 'swing', entryPx),
    atr: stop(cs, side, 'atr', entryPx),
  };
}

// 估算止损时亏损: 保证金×杠杆×价差%
function riskAt(entry, stopPx, side, margin, leverage){
  if (!(entry > 0) || !(stopPx > 0)) return null;
  const dir = side === '空' ? -1 : 1;
  return (stopPx - entry) / entry * dir * leverage * margin;
}

// Only reduce a simulated first entry. Keep price, stop and leverage fixed.
function capMargin(margin, leverage, entry, stop, equity, pct){
  if (!pct) return margin;
  if (!(stop > 0 && entry > 0 && equity > 0 && leverage > 0 && entry !== stop)) return 0;
  const budget = equity * pct / 100;
  return Math.min(margin, Math.floor(budget * entry / (Math.abs(entry-stop)*leverage) * 100) / 100);
}
function giveback(positions, price){
  let total = 0;
  for (const p of positions){
    if (!(p.stop > 0) || !(price > 0)) return null;
    const distance = (price - p.stop) * (p.side === '多' ? 1 : -1);
    if (distance <= 0) return null;
    for (const leg of p.entries) total += distance * leg.capital * leg.leverage / leg.price;
  }
  return total;
}

function computeOpenRiskSummary(positions, equity){
  let totalStopRiskU = 0;
  let lockedProfitU = 0;
  let unprotectedCount = 0;
  let protectedCount = 0;
  for (const p of (positions || [])){
    if (!p || !Array.isArray(p.entries) || !p.entries.length) continue;
    const stopPx = Number(p.stop);
    if (!(stopPx > 0)){
      unprotectedCount++;
      continue;
    }
    const dir = p.side === '空' ? -1 : 1;
    let stopPnl = 0;
    for (const leg of p.entries){
      const px = Number(leg?.price), cap = Number(leg?.capital), lev = Number(leg?.leverage) || 1;
      if (!(px > 0) || !(cap > 0)) continue;
      stopPnl += ((stopPx - px) / px) * dir * lev * cap;
    }
    if (stopPnl < -1e-6){
      totalStopRiskU += Math.abs(stopPnl);
    } else {
      protectedCount++;
      lockedProfitU += Math.max(0, stopPnl);
    }
  }
  const eq = Number(equity) > 0 ? Number(equity) : 0;
  const riskPct = eq > 0 ? +(totalStopRiskU / eq * 100).toFixed(2) : 0;
  const level = unprotectedCount > 0 || riskPct >= 25
    ? 'danger'
    : (riskPct >= 15 ? 'warn' : (totalStopRiskU <= 1e-6 && protectedCount > 0 ? 'safe' : 'normal'));
  return {
    totalStopRiskU: +totalStopRiskU.toFixed(2),
    lockedProfitU: +lockedProfitU.toFixed(2),
    unprotectedCount,
    protectedCount,
    riskPct,
    level,
  };
}

const api = {
  VERSION, CFG, MA_PERIODS, MA_SINGLE_LEVELS, MA_MULTI_LEVELS,
  SIGNAL_CATALOG, SIGNAL_META,
  formatSignal, parseSignal, nextMaLevel,
  market, detectSignals, signals, stop, stops, riskAt, atr14, capMargin, giveback, computeOpenRiskSummary,
};
root.QuickCore = api;
if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
