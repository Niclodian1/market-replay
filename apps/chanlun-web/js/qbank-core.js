// js/qbank-core.js — 纯前端交易题库核心引擎（UMD, 零 DOM 依赖, 严格因果零未来函数）
// 职责:
//   1. 从历史 K 线提取尺度不变的 K 线形态轨迹 + 均线/结构/信号特征指纹
//   2. 纯前端形态 + 结构 RAG 相似度检索与历史胜率聚合
//   3. 练习模式「待核对队列」高价值自动预筛与人工核对入库状态机
//   4. 多维度题库胜率统计（来源/方向/环境/信号/周期/分类/四象限/清单违规）
//   5. 实盘交易工作台结构化复盘常量与 Markdown / AI 复盘指令导出
(function (root) {
  'use strict';

  const _reqCache = Object.create(null);
  function _tryReq(rel) {
    if (typeof require !== 'function') return null;
    if (rel in _reqCache) return _reqCache[rel];
    try { _reqCache[rel] = require(rel); } catch { _reqCache[rel] = null; }
    return _reqCache[rel];
  }
  const Quick = root.QuickCore || _tryReq('./06-quick-core.js');
  const Holding = root.HoldingCore || _tryReq('./holding-core.js');
  const _logic = () => root.LogicCore || _tryReq('./21-logic-core.js');
  const _rc = () => root.RetrievalCore || _tryReq('./28-retrieval-core.js');

  const VERSION = 'qbank-core/3';
  const SHAPE_WIN = 16;
  const ANATOMY_WIN = 6;
  const DEFAULT_TAGS = ['高价值复盘', '典型行情', '典型错误', '精选练习'];

  // 决策题库训练优先级（100% 手动打标，绝不按盈亏或四象限自动猜测）
  const DECISION_PRIORITIES = Object.freeze([
    Object.freeze({ id: 'core',    icon: '⭐', label: '必刷精选', short: '精选', tone: 'blue', desc: '手工标记的正例模板或高频肌肉记忆核心题' }),
    Object.freeze({ id: 'mistake', icon: '⚑', label: '错题警示', short: '错题', tone: 'rose', desc: '手工标记的避坑红线与痛点警示题' }),
  ]);
  const DECISION_PRIORITY_BY_ID = Object.freeze(Object.fromEntries(DECISION_PRIORITIES.map(x => [x.id, x])));
  function normalizeDecisionPriority(v) {
    return (v === 'core' || v === 'mistake') ? v : '';
  }

  // 决策题库 7 类精细场景标签兜底（浏览器端优先从 TagStore.getSceneCatalog() 动态读取以支持用户增删改）
  const FALLBACK_SCENE_DEFS = Object.freeze([
    Object.freeze({ id: 'scene:std_smooth',   icon: '🎯', label: '标准顺滑兑现', group: '标准买点',   tone: 'emerald', desc: '标准结构 + 标准买点 + 走势干净利落完全符合预期' }),
    Object.freeze({ id: 'scene:std_washout',  icon: '🌊', label: '标准洗盘兑现', group: '标准买点',   tone: 'cyan',    desc: '标准结构 + 标准买点 + 最终按预期走，但中途出现极端大阴线/极强回踩洗盘' }),
    Object.freeze({ id: 'scene:std_failed',   icon: '🛡', label: '标准买点失效', group: '标准买点',   tone: 'blue',    desc: '标准结构 + 标准买点 + 假突破或未按预期走，严格按规则止损' }),
    Object.freeze({ id: 'scene:nonstd_lucky', icon: '☠️', label: '非标侥幸盈利', group: '非标入场',   tone: 'amber',   desc: '不标准结构或非标买点，但入场且赚钱了（警惕坏习惯）' }),
    Object.freeze({ id: 'scene:nonstd_loss',  icon: '❌', label: '非标违规亏损', group: '非标入场',   tone: 'rose',    desc: '不标准结构、追高、逆势或抢跑入场导致亏损' }),
    Object.freeze({ id: 'scene:exec_flaw',    icon: '✂️', label: '买对执行失误', group: '执行与漏单', tone: 'violet',  desc: '买点本身合格，但被洗出早平、卖飞、乱加仓或扛单' }),
    Object.freeze({ id: 'scene:missed_std',   icon: '💎', label: '漏掉标准买点', group: '执行与漏单', tone: 'teal',    desc: '标准结构 + 标准买点，但当时犹豫或未及时发现导致踏空' }),
  ]);

  function getDecisionSceneCatalog() {
    const ts = root.TagStore;
    if (ts && typeof ts.getSceneCatalog === 'function') {
      const cat = ts.getSceneCatalog();
      if (cat && Array.isArray(cat.all)) return cat;
    }
    const groupsMap = new Map();
    for (const d of FALLBACK_SCENE_DEFS) {
      if (!groupsMap.has(d.group)) groupsMap.set(d.group, []);
      groupsMap.get(d.group).push({ ...d });
    }
    return {
      groups: [...groupsMap.entries()].map(([label, items]) => ({ label, items })),
      all: FALLBACK_SCENE_DEFS.map(d => ({ ...d })),
    };
  }

  function normalizeSceneTags(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const x of raw) {
      const s = String(x || '').trim();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  function resolveSceneTagMeta(token) {
    const s = String(token || '').trim();
    if (!s) return null;
    const cat = getDecisionSceneCatalog();
    const hit = cat.all.find(it => it.id === s || it.label === s || (Array.isArray(it.aliases) && it.aliases.includes(s)));
    if (hit) return hit;
    const fb = FALLBACK_SCENE_DEFS.find(it => it.id === s || it.label === s);
    return fb || { id: s, icon: '🏷', label: s.replace(/^scene:/, ''), group: '自定义', tone: 'slate', desc: '' };
  }

  // 四象限单一事实来源：委托给 LogicCore.QUADRANT_META（rr/rl/wr/wl）；旧 good_win 等 id 自动映射
  const _FALLBACK_QUADRANTS = [
    { id: 'rr', label: '逻辑对 + 赚钱', short: '复利单',   tone: 'up' },
    { id: 'rl', label: '逻辑对 + 亏钱', short: '正常损耗', tone: 'accent' },
    { id: 'wr', label: '逻辑错 + 赚钱', short: '毒药单',   tone: 'warn' },
    { id: 'wl', label: '逻辑错 + 亏钱', short: '错单',     tone: 'down' },
  ];
  const _logicQm = _logic()?.QUADRANT_META || null;
  const QUALITY_OPTIONS = _logicQm
    ? ['rr', 'rl', 'wr', 'wl'].map(id => {
        const m = _logicQm[id];
        const fb = _FALLBACK_QUADRANTS.find(x => x.id === id);
        return m ? { id: m.id, label: m.label, short: m.short, tone: m.tone } : fb;
      })
    : _FALLBACK_QUADRANTS;
  const LEGACY_QUALITY = { good_win: 'rr', good_loss: 'rl', bad_win: 'wr', bad_loss: 'wl' };
  const QUALITY_MAP = Object.fromEntries(QUALITY_OPTIONS.map(q => [q.id, q]));
  for (const [old, nid] of Object.entries(LEGACY_QUALITY)) QUALITY_MAP[old] = QUALITY_MAP[nid];
  const quadrantOf = meta => {
    const q = meta?.quadrant || meta?.quality || '';
    return LEGACY_QUALITY[q] || (QUALITY_MAP[q] ? q : '');
  };

  // 与 trading-zzy/每日交易复盘模板与开仓检查清单.md 四关严格对齐
  const CHECKLIST_ITEMS = [
    { id: 'emotion',      gate: '第一关·情绪', label: '心态平稳（≥4/5，无报复/FOMO）' },
    { id: 'cooldown',     gate: '第一关·情绪', label: '已过反手冷却期（距上笔止损 >1h）' },
    { id: 'circuit',      gate: '第一关·情绪', label: '未触发当日熔断（连亏/回撤冷静期）' },
    { id: 'macro',        gate: '第二关·结构', label: '核对 BTC/ETH 主周期共振方向' },
    { id: 'location',     gate: '第二关·结构', label: '结构位置合格（不贴阻力追多/不猜顶）' },
    { id: 'closeConfirm', gate: '第二关·结构', label: '等待信号周期完整收盘（不提前抢跑）' },
    { id: 'orderflow',    gate: '第二关·结构', label: 'CoinGlass 订单流三检通过（CVD/OI/Δ）' },
    { id: 'sizing',       gate: '第三关·风控', label: '以损定量锁死 1R（1%–2% 权益）' },
    { id: 'stopAttached', gate: '第三关·风控', label: '成交即挂系统止损（不裸奔/不改宽）' },
    { id: 'exitPlan',     gate: '第四关·退出', label: '入场前已写明分批止盈与时间止损预案' },
  ];

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function sma(bars, period, end = bars.length) {
    if (end < period || period <= 0) return null;
    let s = 0;
    for (let i = end - period; i < end; i++) s += bars[i][4];
    return s / period;
  }

  function atrN(bars, period, end = bars.length) {
    if (end < 2) return null;
    const len = Math.min(period, end - 1);
    let s = 0;
    for (let i = end - len; i < end; i++) {
      const b = bars[i], pc = bars[i - 1][4];
      s += Math.max(b[2] - b[3], Math.abs(b[2] - pc), Math.abs(b[3] - pc));
    }
    return len > 0 ? s / len : null;
  }

  // ==================== 1. 严格因果入场前 K 线提取 & 线上 ±200 根窗口 ====================
  const ONLINE_PAD_BARS = 200;

  function computeOnlineWindow(opened, closed, intervalSec = 900, padBars = ONLINE_PAD_BARS) {
    if (!Number.isFinite(opened) || !Number.isFinite(closed) || closed < opened) {
      throw Error('请检查开仓与平仓时间');
    }
    const openBucket = Math.floor(opened / intervalSec) * intervalSec;
    const closeBucket = Math.floor(closed / intervalSec) * intervalSec;
    const loSec = openBucket - padBars * intervalSec;
    const hiSec = closeBucket + padBars * intervalSec;
    return { loSec, hiSec, openBucket, closeBucket, intervalSec, padBars };
  }

  function parseExchangeRows(rows, kind, loSec, hiSec) {
    const byTs = new Map();
    for (const r of rows || []) {
      const t = Math.floor(Number(r[0]) / 1000);
      const o = Number(r[1]), h = Number(r[2]), l = Number(r[3]), c = Number(r[4]);
      if (!Number.isSafeInteger(t) || t < loSec || t > hiSec) continue;
      if (!(o > 0 && h > 0 && l > 0 && c > 0) || l > Math.min(o, c) || Math.max(o, c) > h) continue;
      const vRaw = r.length >= 6 && r[5] != null && r[5] !== '' ? Number(r[5]) : null;
      byTs.set(t, (Number.isFinite(vRaw) && vRaw >= 0) ? [t, o, h, l, c, vRaw] : [t, o, h, l, c]);
    }
    return [...byTs.values()].sort((a, b) => a[0] - b[0]);
  }

  function scaleBars(bars, factor) {
    if (!factor || factor === 1) return bars;
    return bars.map(b => {
      const hasV = b.length >= 6 && Number.isFinite(b[5]) && b[5] >= 0;
      return hasV
        ? [b[0], b[1] * factor, b[2] * factor, b[3] * factor, b[4] * factor, b[5] / factor]
        : [b[0], b[1] * factor, b[2] * factor, b[3] * factor, b[4] * factor];
    });
  }

  function alignBarsToRef(bars, refPrice, opened) {
    if (!bars.length || !(refPrice > 0)) return { bars, ok: true };
    const idx = Math.max(0, bars.findLastIndex(b => b[0] <= opened));
    const px = bars[idx]?.[4] || bars[0][4];
    if (!(px > 0)) return { bars, ok: true };
    const ratio = refPrice / px;
    if (ratio >= 0.25 && ratio <= 4) return { bars, ok: true };
    if (ratio >= 400 && ratio <= 2500) return { bars: scaleBars(bars, 1000), ok: true };
    if (ratio >= 0.0004 && ratio <= 0.0025) return { bars: scaleBars(bars, 0.001), ok: true };
    return { bars, ok: false };
  }

  function buildOnlineCandidates(cleanSym) {
    const qm = cleanSym.match(/^([A-Z0-9]+?)(USDT|BUSD|USDC)$/);
    const rawBase = qm ? qm[1] : cleanSym;
    const quote = qm ? qm[2] : 'USDT';
    const is1000 = /^1000([A-Z0-9]{2,})$/.exec(rawBase);
    const base = is1000 ? is1000[1] : rawBase;
    const mult = is1000 ? 1000 : 1;
    const spotList = [];
    const okxList = [];
    const addSpot = (s, scale = 1) => { if (!spotList.some(x => x.sym === s)) spotList.push({ sym: s, scale }); };
    const addOkx = (b, scale = 1) => { if (!okxList.some(x => x.instId === `${b}-USDT-SWAP`)) okxList.push({ instId: `${b}-USDT-SWAP`, scale }); };

    if (mult === 1000) {
      addSpot(`${base}USDT`, 1000);
      addOkx(base, 1000);
      addSpot(cleanSym, 1);
    } else {
      addSpot(cleanSym, 1);
      if (quote !== 'USDT') addSpot(`${base}USDT`, 1);
      addOkx(base, 1);
    }
    if (base === 'RNDR') { addSpot('RENDERUSDT', 1); addOkx('RENDER', 1); }
    if (base === 'MATIC') { addSpot('POLUSDT', 1); addOkx('POL', 1); }
    return { spotList, okxList };
  }

  async function fetchOnlineTradeBars(sym, opened, closed, opts = {}) {
    const cleanSym = String(sym || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{2,24}(USDT|BUSD|USDC)$/.test(cleanSym)) throw Error('仅支持 USDT/BUSD/USDC 合约品种（如 SOLUSDT）');
    if (closed - opened > 31 * 86400) throw Error('单笔持仓超过 31 天，请分段记录');
    const padBars = Math.max(20, Math.min(200, Number(opts.padBars) || ONLINE_PAD_BARS));
    const intervalSec = 900;
    const win = computeOnlineWindow(opened, closed, intervalSec, padBars);
    const fetchFn = opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    if (!fetchFn) throw Error('当前环境不支持在线请求');

    const nowSec = Math.floor(Date.now() / 1000);
    const cappedHiSec = Math.min(win.hiSec, Math.floor(nowSec / intervalSec) * intervalSec);
    const maxPages = 6; // 最多 6 页（覆盖 31 天 + 前后 200 根），绝不拉全量
    const refPrice = Number(opts.refPrice) || 0;
    const { spotList, okxList } = buildOnlineCandidates(cleanSym);

    // 1) 优先拉币安官方数据站（原生 CORS *, 单次最多 1000 根 15m，普通交易只需 1 次请求）
    for (const cand of spotList) {
      try {
        const raw = [];
        let cursorMs = win.loSec * 1000;
        const endMs = cappedHiSec * 1000;
        for (let page = 0; page < maxPages && cursorMs <= endMs; page++) {
          const url = `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(cand.sym)}&interval=15m&startTime=${cursorMs}&endTime=${endMs}&limit=1000`;
          const res = await fetchFn(url);
          if (!res.ok) break;
          const chunk = await res.json();
          if (!Array.isArray(chunk) || !chunk.length) break;
          raw.push(...chunk);
          const lastMs = Number(chunk[chunk.length - 1][0]);
          if (!Number.isFinite(lastMs) || lastMs <= cursorMs || chunk.length < 1000) break;
          cursorMs = lastMs + intervalSec * 1000;
        }
        let bars = parseExchangeRows(raw, 'binance', win.loSec, cappedHiSec);
        if (bars.length >= 20 && bars[0][0] <= win.openBucket - intervalSec && bars[bars.length - 1][0] + intervalSec > closed) {
          bars = scaleBars(bars, cand.scale);
          const aligned = alignBarsToRef(bars, refPrice, opened);
          if (aligned.ok) return { bars: aligned.bars, tf: '15m', dataSource: cand.sym === cleanSym ? 'binance-data-api-15m' : `binance-data-api-15m(${cand.sym})`, window: win };
        }
      } catch {}
    }

    // 2) 回退 OKX 永续合约公开接口（原生 CORS 支持 github.io，支持仅永续品种如 HYPEUSDT）
    for (const cand of okxList) {
      try {
        const okxRaw = [];
        let afterMs = (cappedHiSec + intervalSec) * 1000;
        const minMs = win.loSec * 1000;
        const maxOkxPages = Math.min(36, Math.ceil((cappedHiSec - win.loSec) / (intervalSec * 100)) + 2);
        for (let page = 0; page < maxOkxPages && afterMs > minMs; page++) {
          const url = `https://www.okx.com/api/v5/market/history-candles?instId=${encodeURIComponent(cand.instId)}&bar=15m&after=${afterMs}&limit=100`;
          const res = await fetchFn(url);
          if (!res.ok) break;
          const json = await res.json();
          const chunk = Array.isArray(json?.data) ? json.data : [];
          if (!chunk.length) break;
          okxRaw.push(...chunk);
          const oldestMs = Number(chunk[chunk.length - 1][0]);
          if (!Number.isFinite(oldestMs) || oldestMs >= afterMs || oldestMs <= minMs) break;
          afterMs = oldestMs;
        }
        let okxBars = parseExchangeRows(okxRaw, 'okx', win.loSec, cappedHiSec);
        if (okxBars.length >= 20 && okxBars[0][0] <= win.openBucket - intervalSec && okxBars[okxBars.length - 1][0] + intervalSec > closed) {
          okxBars = scaleBars(okxBars, cand.scale);
          const aligned = alignBarsToRef(okxBars, refPrice, opened);
          if (aligned.ok) return { bars: aligned.bars, tf: '15m', dataSource: cand.instId === `${cleanSym.replace(/(USDT|BUSD|USDC)$/, '')}-USDT-SWAP` ? 'okx-swap-15m' : `okx-swap-15m(${cand.instId})`, window: win };
        }
      } catch {}
    }
    throw Error(`在线拉取 ${cleanSym} 区间（前后 200 根 15m）行情失败（可能已下架或暂无该时段公开 15m 历史）`);
  }

  // ==================== 1b. 币安历史导出（.zip / .csv）零依赖解析与持仓归并 ====================
  async function inflateRawBytes(bytes) {
    if (typeof DecompressionStream === 'function') {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(bytes);
      writer.close();
      const chunks = [];
      const reader = ds.readable.getReader();
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
      }
      const out = new Uint8Array(total);
      let off = 0;
      for (const ch of chunks) { out.set(ch, off); off += ch.byteLength; }
      return out;
    }
    if (typeof require === 'function') {
      return new Uint8Array(require('zlib').inflateRawSync(bytes));
    }
    throw Error('当前浏览器不支持原生 ZIP 解压，请先解压出 .csv 文件再导入');
  }

  async function unzipCsvEntries(arrayBuffer, archiveName = '') {
    const u8 = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    // 查找 EOCD (0x06054b50)
    const minOff = Math.max(0, u8.byteLength - 65557);
    let eocd = -1;
    for (let i = u8.byteLength - 22; i >= minOff; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw Error(`${archiveName || '文件'} 不是有效的 ZIP 压缩包`);
    const cdCount = dv.getUint16(eocd + 10, true);
    let cdOff = dv.getUint32(eocd + 16, true);
    const td = new TextDecoder('utf-8');
    const entries = [];
    for (let k = 0; k < cdCount && cdOff + 46 <= u8.byteLength; k++) {
      if (dv.getUint32(cdOff, true) !== 0x02014b50) break;
      const method = dv.getUint16(cdOff + 10, true);
      const compSize = dv.getUint32(cdOff + 20, true);
      const nameLen = dv.getUint16(cdOff + 28, true);
      const extraLen = dv.getUint16(cdOff + 30, true);
      const commentLen = dv.getUint16(cdOff + 32, true);
      const localOff = dv.getUint32(cdOff + 42, true);
      const name = td.decode(u8.subarray(cdOff + 46, cdOff + 46 + nameLen));
      cdOff += 46 + nameLen + extraLen + commentLen;
      if (!name.toLowerCase().endsWith('.csv') || name.startsWith('__MACOSX/')) continue;
      if (localOff + 30 > u8.byteLength || dv.getUint32(localOff, true) !== 0x04034b50) continue;
      const lNameLen = dv.getUint16(localOff + 26, true);
      const lExtraLen = dv.getUint16(localOff + 28, true);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const slice = u8.subarray(dataStart, dataStart + compSize);
      let plain;
      if (method === 0) plain = slice;
      else if (method === 8) plain = await inflateRawBytes(slice);
      else throw Error(`ZIP 内 ${name} 使用了不支持的压缩方式 (${method})`);
      entries.push({ name, text: td.decode(plain).replace(/^\uFEFF/, '') });
    }
    if (!entries.length) throw Error(`${archiveName || 'ZIP'} 中未找到 .csv 文件`);
    return entries;
  }

  function parseCsvRows(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [], cell = '', inQuotes = false;
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"') {
          if (clean[i + 1] === '"') { cell += '"'; i++; }
          else inQuotes = false;
        } else cell += ch;
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell); cell = '';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && clean[i + 1] === '\n') i++;
        row.push(cell);
        if (row.some(x => x.trim() !== '')) rows.push(row);
        row = []; cell = '';
      } else {
        cell += ch;
      }
    }
    if (cell !== '' || row.length) {
      row.push(cell);
      if (row.some(x => x.trim() !== '')) rows.push(row);
    }
    return rows;
  }

  function detectCsvTzOffsetSec(filename = '', headers = []) {
    const m = String(filename || '').match(/UTC\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?/i);
    if (m) {
      const sign = m[1] === '-' ? -1 : 1;
      return sign * (Number(m[2]) * 3600 + Number(m[3] || 0) * 60);
    }
    if (/\(UTC\)/i.test(String(filename || ''))) return 0;
    const hJoined = headers.join('|').toLowerCase();
    if (hJoined.includes('date(utc)') || hJoined.includes('(utc)')) return 0;
    if (/[\u4e00-\u9fa5]/.test(hJoined)) return 8 * 3600;
    return 0;
  }

  function parseCsvTimeSec(raw, tzOffsetSec = 8 * 3600) {
    const s = String(raw || '').trim();
    if (!s) return NaN;
    if (/^\d{10,13}$/.test(s)) return s.length > 11 ? Math.floor(Number(s) / 1000) : Number(s);
    if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) return Math.floor(Date.parse(s.replace(' ', 'T')) / 1000);
    const m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/);
    if (!m) return NaN;
    const utcMs = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    return Math.floor(utcMs / 1000) - tzOffsetSec;
  }

  function parseNumWithUnit(raw) {
    const s = String(raw || '').trim();
    if (!s) return { val: 0, unit: '' };
    const m = s.match(/^([+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*([A-Za-z0-9]*)/i);
    if (!m) return { val: NaN, unit: '' };
    return { val: Number(m[1]), unit: (m[2] || '').toUpperCase() };
  }

  function compressLegs(rawLegs) {
    const out = [];
    for (const l of rawLegs) {
      const prev = out[out.length - 1];
      const sameEntry = prev && prev.t === l.t && prev.role === '开' && l.role === '加';
      const sameExit = prev && prev.t === l.t && prev.role === '减' && l.role === '平';
      if (prev && prev.t === l.t && (prev.role === l.role || sameEntry || sameExit)) {
        const q = (prev.qty || 0) + (l.qty || 0);
        prev.price = q > 0 ? +(((prev.price * (prev.qty || 0)) + l.price * (l.qty || 0)) / q).toPrecision(10) : l.price;
        prev.qty = +q.toPrecision(10);
        if (sameExit) prev.role = '平';
      } else {
        out.push({ t: l.t, role: l.role, price: +l.price.toPrecision(10), qty: +l.qty.toPrecision(10) });
      }
    }
    return out;
  }

  function parseBinanceCsvFiles(entries = []) {
    const fillsByKey = new Map();
    const posById = new Map();
    let tradeFiles = 0, posFiles = 0, skippedRows = 0, unclosedCount = 0;

    const findCol = (headers, aliases) => {
      const norm = headers.map(h => String(h || '').trim().toLowerCase());
      for (const a of aliases) {
        const i = norm.indexOf(a.toLowerCase());
        if (i >= 0) return i;
      }
      return -1;
    };

    for (const entry of entries) {
      const rows = parseCsvRows(entry.text);
      if (rows.length < 2) continue;
      const headers = rows[0].map(h => String(h || '').trim());
      const tz = detectCsvTzOffsetSec(entry.name, headers);

      const iSym = findCol(headers, ['代币名称/币种名称/币对', 'symbol', '合约', '交易对']);
      const iOpened = findCol(headers, ['已打开', 'opened', 'open time', '开仓时间']);
      const iClosed = findCol(headers, ['已关闭', 'closed', 'close time', '平仓时间']);
      const iTime = findCol(headers, ['时间', 'date(utc)', 'time', '日期(utc)', 'date']);

      // 格式 B：币安合约仓位历史记录（Position History）
      if (iSym >= 0 && iOpened >= 0 && iClosed >= 0) {
        posFiles++;
        const iDir = findCol(headers, ['持仓方向', 'position side', 'side', '方向']);
        const iAvg = findCol(headers, ['入场价格', 'entry price', '开仓均价']);
        const iExit = findCol(headers, ['平均收盘价', 'avg. close price', 'avg close price', '平仓均价']);
        const iMaxQty = findCol(headers, ['最大未平仓合约', 'max open interest', '已平仓量', 'closed vol.', '最大数量']);
        const iPnl = findCol(headers, ['结算盈亏', 'closing pnl', 'realized pnl', '已实现盈亏']);
        const iStatus = findCol(headers, ['状态', 'status']);
        for (let r = 1; r < rows.length; r++) {
          const cols = rows[r];
          const sym = String(cols[iSym] || '').trim().toUpperCase();
          const st = iStatus >= 0 ? String(cols[iStatus] || '').trim().toLowerCase() : 'closed';
          if (!sym || (st && !['closed', '已平仓', '已关闭'].includes(st))) { unclosedCount++; continue; }
          const dirRaw = String(cols[iDir] || '').trim().toLowerCase();
          const dir = (dirRaw === 'long' || dirRaw === '多' || dirRaw === '做多' || dirRaw === 'buy') ? 1
            : (dirRaw === 'short' || dirRaw === '空' || dirRaw === '做空' || dirRaw === 'sell') ? -1 : 0;
          const opened = parseCsvTimeSec(cols[iOpened], tz);
          const closed = parseCsvTimeSec(cols[iClosed], tz);
          const avg = Number(cols[iAvg]), exit = Number(cols[iExit]), qty = Number(cols[iMaxQty]);
          const pnl = cols[iPnl] !== undefined && cols[iPnl] !== '' ? parseNumWithUnit(cols[iPnl]).val : null;
          if (!dir || !Number.isFinite(opened) || !Number.isFinite(closed) || closed < opened || !(avg > 0) || !(exit > 0) || !(qty > 0)) {
            skippedRows++; continue;
          }
          const id = `live-${sym}-${opened}-${dir}`;
          posById.set(id, {
            id, source: 'live', sym, dir, opened, closed,
            avg: +avg.toPrecision(10), exit: +exit.toPrecision(10), qty: +qty.toPrecision(10),
            pnl: Number.isFinite(pnl) ? +pnl.toFixed(4) : null,
            tf: '15m', barsStatus: 'none', importSource: 'binance-position-csv',
          });
        }
        continue;
      }

      // 格式 A：币安合约交易历史记录（Trade History / Fills）
      if (iSym >= 0 && iTime >= 0) {
        tradeFiles++;
        const iSide = findCol(headers, ['方向', 'side']);
        const iPosSide = findCol(headers, ['持仓方向', 'position side', 'positionside']);
        const iPrice = findCol(headers, ['价格', 'price', '成交均价']);
        const iQty = findCol(headers, ['数量', 'quantity', 'qty', '成交数量']);
        const iFee = findCol(headers, ['手续费', 'fee', 'commission']);
        const iRpnl = findCol(headers, ['已实现利润', 'realized profit', 'realizedpnl', '已实现盈亏']);
        const iTid = findCol(headers, ['交易 id', 'trade id', 'id']);
        const iOid = findCol(headers, ['订单编号', 'order id', 'orderid']);

        for (let r = 1; r < rows.length; r++) {
          const cols = rows[r];
          const sym = String(cols[iSym] || '').trim().toUpperCase();
          const t = parseCsvTimeSec(cols[iTime], tz);
          const sideRaw = String(cols[iSide] || '').trim().toUpperCase();
          const side = (sideRaw === 'BUY' || sideRaw === '买入') ? 'BUY'
            : (sideRaw === 'SELL' || sideRaw === '卖出') ? 'SELL' : '';
          const price = Number(cols[iPrice]), qty = Number(cols[iQty]);
          if (!sym || !side || !Number.isFinite(t) || !(price > 0) || !(qty > 0)) { skippedRows++; continue; }
          const feeParsed = iFee >= 0 ? parseNumWithUnit(cols[iFee]) : { val: 0, unit: 'USDT' };
          const rpnlParsed = iRpnl >= 0 ? parseNumWithUnit(cols[iRpnl]) : { val: 0, unit: 'USDT' };
          const posRaw = iPosSide >= 0 ? String(cols[iPosSide] || '').trim().toUpperCase() : '';
          const posSide = (posRaw === 'LONG' || posRaw === '多' || posRaw === '做多') ? 'LONG'
            : (posRaw === 'SHORT' || posRaw === '空' || posRaw === '做空') ? 'SHORT' : 'BOTH';
          const tid = iTid >= 0 ? String(cols[iTid] || '').trim() : '';
          const oid = iOid >= 0 ? String(cols[iOid] || '').trim() : '';
          const key = tid ? `${sym}|${tid}` : `${sym}|${t}|${side}|${price}|${qty}|${oid}|${r}`;
          fillsByKey.set(key, {
            sym, t, side, posSide, price, qty,
            fee: Number.isFinite(feeParsed.val) ? feeParsed.val : 0,
            feeCcy: feeParsed.unit || 'USDT',
            rpnl: Number.isFinite(rpnlParsed.val) ? rpnlParsed.val : 0,
            tidNum: /^\d+$/.test(tid) ? Number(tid) : r,
          });
        }
      }
    }

    // 按 (sym, posSide) 重建完整已平仓持仓周期
    const byBucket = new Map();
    const allFills = [...fillsByKey.values()].sort((a, b) => a.t - b.t || a.tidNum - b.tidNum);
    for (const f of allFills) {
      const bk = `${f.sym}|${f.posSide}`;
      if (!byBucket.has(bk)) byBucket.set(bk, []);
      byBucket.get(bk).push(f);
    }

    const tradeCycles = new Map();
    const eps = 1e-8;
    const usdFee = f => (['USDT', 'BUSD', 'USDC', ''].includes(f.feeCcy) ? f.fee : 0);

    const finalizeCycle = cur => {
      if (!cur || cur.closed == null || !(cur.entryQty > eps) || !(cur.exitQty > eps)) return;
      const avg = +(cur.entryNotional / cur.entryQty).toPrecision(10);
      const exit = +(cur.exitNotional / cur.exitQty).toPrecision(10);
      const grossPnl = +cur.rpnl.toFixed(4);
      const fee = +cur.fee.toFixed(4);
      const pnl = +(cur.rpnl - cur.fee).toFixed(4);
      const id = `live-${cur.sym}-${cur.opened}-${cur.dir}`;
      tradeCycles.set(id, {
        id, source: 'live', sym: cur.sym, dir: cur.dir,
        opened: cur.opened, closed: cur.closed,
        avg, exit, qty: +cur.maxQty.toPrecision(10),
        pnl, grossPnl, fee, fillsCount: cur.fills,
        legs: compressLegs(cur.legs),
        tf: '15m', barsStatus: 'none', importSource: 'binance-trade-csv',
      });
    };

    for (const arr of byBucket.values()) {
      let net = 0, cur = null;
      for (const f of arr) {
        const sq = f.side === 'BUY' ? f.qty : -f.qty;
        const prev = net;
        let next = prev + sq;
        if (Math.abs(next) < 1e-7) next = 0;

        // 单笔反手穿零：先平旧仓，再开反向新仓
        if (Math.abs(prev) > eps && prev * next < -eps) {
          const closeQ = Math.abs(prev), openQ = Math.abs(next), ratio = closeQ / f.qty;
          cur.closed = f.t;
          cur.exitNotional += f.price * closeQ;
          cur.exitQty += closeQ;
          cur.rpnl += f.rpnl;
          cur.fee += usdFee(f) * ratio;
          cur.fills += 1;
          cur.legs.push({ t: f.t, role: '平', price: f.price, qty: closeQ });
          finalizeCycle(cur);
          cur = {
            sym: f.sym, dir: next > 0 ? 1 : -1, opened: f.t, closed: null,
            entryNotional: f.price * openQ, entryQty: openQ,
            exitNotional: 0, exitQty: 0, maxQty: openQ,
            rpnl: 0, fee: usdFee(f) * (1 - ratio), fills: 1,
            legs: [{ t: f.t, role: '开', price: f.price, qty: openQ }],
          };
          net = next;
          continue;
        }

        if (Math.abs(prev) < eps) {
          cur = {
            sym: f.sym, dir: sq > 0 ? 1 : -1, opened: f.t, closed: null,
            entryNotional: f.price * f.qty, entryQty: f.qty,
            exitNotional: 0, exitQty: 0, maxQty: f.qty,
            rpnl: f.rpnl, fee: usdFee(f), fills: 1,
            legs: [{ t: f.t, role: '开', price: f.price, qty: f.qty }],
          };
        } else {
          const sameDir = prev * sq > 0;
          if (sameDir) {
            cur.entryNotional += f.price * f.qty;
            cur.entryQty += f.qty;
            cur.maxQty = Math.max(cur.maxQty, Math.abs(next));
            cur.legs.push({ t: f.t, role: '加', price: f.price, qty: f.qty });
          } else {
            cur.exitNotional += f.price * f.qty;
            cur.exitQty += f.qty;
            cur.legs.push({ t: f.t, role: Math.abs(next) < eps ? '平' : '减', price: f.price, qty: f.qty });
          }
          cur.rpnl += f.rpnl;
          cur.fee += usdFee(f);
          cur.fills += 1;
          if (Math.abs(next) < eps) {
            cur.closed = f.t;
            finalizeCycle(cur);
            cur = null;
          }
        }
        net = next;
      }
      if (cur) unclosedCount++;
    }

    // 合并：同时导入交易历史和仓位历史时，优先保留含逐笔明细与手续费的交易历史
    const merged = new Map(posById);
    for (const [id, c] of tradeCycles) merged.set(id, c);
    const trades = [...merged.values()].sort((a, b) => a.opened - b.opened);
    const years = [...new Set(trades.map(t => Number(dayKey(t.opened).slice(0, 4))))].sort((a, b) => b - a);
    return {
      trades,
      fillCount: allFills.length,
      tradeFiles,
      posFiles,
      unclosedCount,
      skippedRows,
      years,
      dateRange: trades.length ? [trades[0].opened, trades[trades.length - 1].closed] : null,
    };
  }

  function hasCaseBars(c) {
    if (!c) return false;
    return (Array.isArray(c.minutes) && c.minutes.length >= 2) || (Array.isArray(c.bars) && c.bars.length >= 2);
  }

  function extractEntryBars(c) {
    if (!c) return [];
    if (c.source === 'live' && Array.isArray(c.minutes) && c.minutes.length >= 2) {
      const bucket = Math.floor(c.opened / 900) * 900;
      let preMin = c.minutes.filter(b => b[0] < bucket);
      if (preMin.length < 30) {
        const minCut = Math.floor(c.opened / 60) * 60;
        preMin = c.minutes.filter(b => b[0] < minCut);
      }
      if (!preMin.length) return [];
      return Holding ? Holding.group15(preMin) : group15Fallback(preMin);
    }
    if (c.source === 'live' && Array.isArray(c.bars) && c.bars.length >= 2) {
      const bucket = Math.floor(c.opened / 900) * 900;
      return c.bars.filter(b => b[0] < bucket);
    }
    if (Array.isArray(c.bars) && c.bars.length >= 2) {
      const idx = c.bars.findIndex(b => b[0] === c.opened);
      if (idx >= 1) return c.bars.slice(0, idx + 1);
    }
    return [];
  }

  function group15Fallback(minutes) {
    const bars = [];
    for (const [t, o, h, l, c] of minutes) {
      const bucket = Math.floor(t / 900) * 900;
      const prev = bars[bars.length - 1];
      if (!prev || prev[0] !== bucket) bars.push([bucket, o, h, l, c]);
      else {
        prev[2] = Math.max(prev[2], h);
        prev[3] = Math.min(prev[3], l);
        prev[4] = c;
      }
    }
    return bars;
  }

  function parseBaseSignal(raw) {
    if (Quick && typeof Quick.parseSignal === 'function') return Quick.parseSignal(raw).id;
    return String(raw || '').replace(/\([^()]*\)$/, '').trim();
  }

  // ==================== 2. 尺度不变形态 + 市场结构特征指纹 ====================
  function extractFeatures(pastBars, dir = 1, manualTags = [], opts = {}) {
    if (!Array.isArray(pastBars) || pastBars.length < 4) return null;
    const n = pastBars.length;
    const last = pastBars[n - 1];
    const close = last[4];
    if (!(close > 0)) return null;

    const rawAtr = (Quick && Quick.atr14(pastBars)) || atrN(pastBars, 14) ||
      (pastBars.slice(-Math.min(14, n)).reduce((a, b) => a + Math.max(b[2] - b[3], 0), 0) / Math.min(14, n));
    const atr = Math.max(rawAtr || 0, close * 1e-4);

    const ma20 = sma(pastBars, 20), ma20p = sma(pastBars, 20, n - 5);
    const ma60 = sma(pastBars, 60), ma60p = sma(pastBars, 60, n - 5);
    const ma120 = sma(pastBars, 120);

    const mkt = Quick ? { ...Quick.market(pastBars) } : { ma120dir: null, pricepos: null };
    if (!mkt.ma120dir && ma120 != null && n >= 121) {
      const lb = Math.min(5, n - 120);
      const prior120 = sma(pastBars, 120, n - lb);
      if (prior120 > 0) {
        const ch = 100 * (ma120 / prior120 - 1) * (5 / lb);
        mkt.ma120dir = ch > 0.3 ? 'MA120向上' : ch < -0.3 ? 'MA120向下' : 'MA120走平';
      }
    }
    let maAlign = null;
    if (ma20 != null && ma60 != null && ma120 != null) {
      const spread20_60 = Math.abs(ma20 - ma60) / atr;
      const spread60_120 = Math.abs(ma60 - ma120) / atr;
      if (spread20_60 < 0.7 && spread60_120 < 1.2) maAlign = '均线粘合';
      else if (ma20 > ma60 && ma60 > ma120) maAlign = '多头排列';
      else if (ma20 < ma60 && ma60 < ma120) maAlign = '空头排列';
      else maAlign = '均线交错';
    } else if (ma20 != null && ma60 != null) {
      maAlign = Math.abs(ma20 - ma60) / atr < 0.65 ? '均线粘合' : (ma20 > ma60 ? '短多排列' : '短空排列');
    }

    // 20/60 根区间位置、趋势效率、波动率比
    const rangePos = (win) => {
      const slice = pastBars.slice(Math.max(0, n - win));
      let hi = -Infinity, lo = Infinity;
      for (const b of slice) {
        if (b[2] > hi) hi = b[2];
        if (b[3] < lo) lo = b[3];
      }
      return hi > lo ? clamp((close - lo) / (hi - lo), 0, 1) : 0.5;
    };
    const pos20 = rangePos(20);
    const pos60 = rangePos(60);

    const effSlice = pastBars.slice(Math.max(0, n - 20));
    let pathLen = 0;
    for (let i = 1; i < effSlice.length; i++) pathLen += Math.abs(effSlice[i][4] - effSlice[i - 1][4]);
    const netMove20 = close - effSlice[0][4];
    const efficiency20 = pathLen > 0 ? clamp(Math.abs(netMove20) / pathLen, 0, 1) : 0;

    const atr5 = atrN(pastBars, 5) || atr;
    const atr20 = atrN(pastBars, 20) || atr;
    const volRatio = clamp(atr5 / Math.max(atr20, close * 1e-4), 0.25, 2.5);
    const trend20 = clamp(netMove20 / (atr * Math.sqrt(Math.max(effSlice.length, 4))), -3, 3);

    const distMa20 = ma20 != null ? clamp((close - ma20) / atr, -6, 6) : 0;
    const distMa60 = ma60 != null ? clamp((close - ma60) / atr, -8, 8) : 0;
    const distMa120 = ma120 != null ? clamp((close - ma120) / atr, -10, 10) : 0;
    const slopeMa20 = (ma20 != null && ma20p != null) ? clamp((ma20 - ma20p) / (atr * 2), -2, 2) : 0;
    const slopeMa60 = (ma60 != null && ma60p != null) ? clamp((ma60 - ma60p) / (atr * 2), -2, 2) : 0;
    const maSpread = (ma20 != null && ma60 != null) ? clamp(Math.abs(ma20 - ma60) / (atr * 5), 0, 2) : 0.4;

    const structVec = [
      distMa20 / 6,
      distMa60 / 8,
      distMa120 / 10,
      slopeMa20 / 2,
      slopeMa60 / 2,
      maSpread / 2,
      pos20 * 2 - 1,
      pos60 * 2 - 1,
      efficiency20,
      volRatio / 2.5,
      trend20 / 3,
    ];

    // 尺度不变 K 线形态轨迹向量：16 根收盘相对轨迹 + 最近 6 根实体/影线结构
    const winBars = [];
    const startIdx = n - SHAPE_WIN;
    for (let i = 0; i < SHAPE_WIN; i++) {
      winBars.push(pastBars[Math.max(0, startIdx + i)]);
    }
    const shapeVec = [];
    for (let i = 0; i < SHAPE_WIN; i++) {
      shapeVec.push(clamp((winBars[i][4] - close) / (atr * 3), -3, 3));
    }
    for (let i = SHAPE_WIN - ANATOMY_WIN; i < SHAPE_WIN; i++) {
      const b = winBars[i];
      const body = clamp((b[4] - b[1]) / atr, -3, 3);
      const upWick = clamp((b[2] - Math.max(b[1], b[4])) / atr, 0, 3);
      const dnWick = clamp((Math.min(b[1], b[4]) - b[3]) / atr, 0, 3);
      shapeVec.push(body, upWick, dnWick);
    }

    // 自动因果信号识别（支持做多 / 做空 / 双向）
    const detLong = Quick ? Quick.detectSignals(pastBars, '多') : { labels: [], items: [] };
    const detShort = Quick ? Quick.detectSignals(pastBars, '空') : { labels: [], items: [] };
    const autoLabels = dir === 1 ? detLong.labels : dir === -1 ? detShort.labels : [...new Set([...detLong.labels, ...detShort.labels])];
    const cleanManual = (Array.isArray(manualTags) ? manualTags : []).map(x => String(x || '').trim()).filter(Boolean);
    const allLabels = [...new Set([...autoLabels, ...cleanManual])];
    const signalIds = [...new Set(allLabels.map(parseBaseSignal).filter(Boolean))];

    // 可读结构摘要标签
    const structTags = [];
    if (maAlign) structTags.push(maAlign);
    if (pos20 >= 0.85) structTags.push('高位突破/测压');
    else if (pos20 <= 0.15) structTags.push('低位回探/测撑');
    if (volRatio <= 0.75) structTags.push('波动收敛');
    else if (volRatio >= 1.35) structTags.push('波动扩张');
    if (efficiency20 >= 0.55) structTags.push('单边推进');
    else if (efficiency20 <= 0.25) structTags.push('箱体震荡');

    const envKey = (mkt.ma120dir && mkt.pricepos)
      ? `${mkt.ma120dir} · ${mkt.pricepos === '价格在MA120以上' ? '线上' : '线下'}`
      : (maAlign || '样本不足(<120根)');

    return {
      dir,
      barCount: n,
      lastTs: last[0],
      ma120dir: mkt.ma120dir,
      pricepos: mkt.pricepos,
      maAlign,
      envKey,
      distMa20,
      distMa60,
      distMa120,
      pos20,
      pos60,
      efficiency20,
      volRatio,
      trend20,
      structVec,
      shapeVec,
      autoLabels,
      manualLabels: cleanManual,
      allLabels,
      signalIds,
      detLong: detLong.labels,
      detShort: detShort.labels,
      structTags,
      _rc: _rc()?.extractQueryDescriptor
        ? _rc().extractQueryDescriptor(pastBars, pastBars.length - 1, { dir, tf: opts?.tf || '1D', sym: opts?.sym || '' })
        : null,
    };
  }

  function caseFeatures(c, meta = null) {
    const bars = extractEntryBars(c);
    const manual = [
      ...(Array.isArray(c.entryTags) ? c.entryTags : []),
      ...(Array.isArray(meta?.signals) ? meta.signals : []),
    ];
    if (bars.length < 4) {
      if (c.featureStub && _rc()?.descriptorFromStub) {
        const rcDesc = _rc().descriptorFromStub(c.featureStub, { tf: c.tf || '1D', t0: c.opened, dir: c.dir, entryPx: c.avg });
        if (rcDesc) {
          return {
            dir: c.dir, barCount: rcDesc.barCount, lastTs: c.opened, lastClose: c.avg || 1, atr: null,
            ma120dir: null, pricepos: null, maAlign: null, envKey: rcDesc.envKey,
            distMa20: null, distMa60: null, distMa120: null, pos20: 0.5, pos60: 0.5,
            efficiency20: 0, volRatio: 1, trend20: 0,
            structVec: [], shapeVec: [], autoLabels: [], manualLabels: manual, allLabels: manual,
            signalIds: manual.map(parseBaseSignal).filter(Boolean),
            detLong: [], detShort: [], structTags: [], _rc: rcDesc,
          };
        }
      }
      return null;
    }
    const tf = c.source === 'live' ? '15m' : (c.tf || '1D');
    return extractFeatures(bars, c.dir, manual, { tf, sym: c.sym });
  }

  // ==================== 3. 形态 + 结构 RAG 相似度计算（委托 RetrievalCore，并修复回退路径） ====================
  function cosineSim(a, b) {
    let dot = 0, na = 0, nb = 0;
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
      dot += a[i] * b[i];
      na += a[i] * a[i];
      nb += b[i] * b[i];
    }
    if (na < 1e-9 && nb < 1e-9) return 1;
    if (na < 1e-9 || nb < 1e-9) return 0;
    // 移除旧版 (cos+1)/2 的 0.5 虚高地板：负相关直接归 0
    return clamp(dot / Math.sqrt(na * nb), 0, 1);
  }

  function l2Sim(a, b, scale = 1.6) {
    let sq = 0, cnt = 0;
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
      if (!Number.isFinite(a[i]) || !Number.isFinite(b[i])) continue;
      const d = a[i] - b[i];
      sq += d * d;
      cnt++;
    }
    if (!cnt) return null;
    const rms = Math.sqrt(sq / cnt);
    return Math.exp(-rms * scale);
  }

  function similarity(qFeat, cFeat) {
    if (!qFeat || !cFeat) return null;

    // 优先委托给 RetrievalCore（多尺度斜率残差 + 开放起点/固定T0带状DTW + 22维掩码结构 + 对称标签）
    const RC = _rc();
    if (RC && typeof RC.scorePair === 'function' && qFeat._rc && cFeat._rc) {
      const qMan = Array.isArray(qFeat.manualLabels) ? qFeat.manualLabels : [];
      const userQueryRefs = qMan.length
        ? qMan.map(s => ({ id: `play:${parseBaseSignal(s)}`, facet: 'play', attrs: {}, label: s }))
        : [];
      const caseManualRefs = [
        ...(cFeat._rc.autoRefs || []),
        ...(Array.isArray(cFeat.manualLabels) ? cFeat.manualLabels.map(s => ({ id: `play:${parseBaseSignal(s)}`, facet: 'play', attrs: {}, label: s })) : []),
      ];
      const sc = RC.scorePair(qFeat._rc, cFeat._rc, {
        useDtw: true,
        userQueryRefs,
        caseCausalRefs: caseManualRefs,
      });
      if (sc) {
        const qAutoIds = new Set((qFeat.dir === 0 ? (cFeat.dir === 1 ? qFeat.detLong : qFeat.detShort) : qFeat.autoLabels).map(parseBaseSignal).filter(Boolean));
        const cAutoIds = new Set((cFeat.autoLabels || []).map(parseBaseSignal).filter(Boolean));
        const commonIds = [...qAutoIds].filter(x => cAutoIds.has(x));
        const reasons = [];
        if (sc.breakdown.shape != null && sc.breakdown.shape >= 65) reasons.push(`K线形态 ${sc.breakdown.shape}%`);
        if (sc.breakdown.struct != null && sc.breakdown.struct >= 65) reasons.push(`均线/结构 ${sc.breakdown.struct}%`);
        for (const ch of (sc.matchedChips || []).slice(0, 2)) reasons.push(ch.label);
        if (!reasons.length) reasons.push(`形态 ${sc.breakdown.shape ?? 0}% · 结构 ${sc.breakdown.struct ?? 0}%`);
        return {
          score: sc.score,
          breakdown: {
            shape: sc.breakdown.shape ?? 0,
            structure: sc.breakdown.struct ?? 0,
            signals: sc.breakdown.tags ?? 0,
            env: sc.breakdown.ctx ?? 0,
          },
          commonSignals: commonIds,
          reasons: reasons.slice(0, 4),
          align: sc.align,
          diffAlerts: sc.diffAlerts,
          matchedChips: sc.matchedChips,
        };
      }
    }

    // 1) K 线形态轨迹相似度（无 +1 地板）
    const shapeCos = cosineSim(qFeat.shapeVec, cFeat.shapeVec);
    const shapeL2 = l2Sim(qFeat.shapeVec, cFeat.shapeVec, 0.85) ?? 0;
    const shape = clamp(0.65 * shapeCos + 0.35 * shapeL2, 0, 1);

    // 2) 市场结构与均线几何相似度
    const structure = l2Sim(qFeat.structVec, cFeat.structVec, 2.2);

    // 3) 对称信号重合度（仅在对称 autoLabels 空间比较，历史案例额外手打标签绝不拉低分母；无信号时不给 0.5 虚分）
    const qAutoDir = qFeat.dir === 0 ? (cFeat.dir === 1 ? qFeat.detLong : qFeat.detShort) : qFeat.autoLabels;
    const qIds = new Set((qAutoDir || []).map(parseBaseSignal).filter(Boolean));
    const cIds = new Set((cFeat.autoLabels || []).map(parseBaseSignal).filter(Boolean));
    const commonIds = [...qIds].filter(x => cIds.has(x));
    const unionSize = new Set([...qIds, ...cIds]).size;
    let signals = unionSize > 0 ? (commonIds.length / unionSize) : null;
    if (qFeat.manualLabels?.length) {
      const qm = new Set(qFeat.manualLabels.map(parseBaseSignal).filter(Boolean));
      const cm = new Set(cFeat.signalIds || []);
      const hitM = [...qm].filter(x => cm.has(x)).length;
      const mRecall = qm.size > 0 ? hitM / qm.size : null;
      signals = signals != null && mRecall != null ? (0.5 * signals + 0.5 * mRecall) : (mRecall ?? signals);
    }

    // 4) 大周期环境一致性（缺失维度不计权重，绝不给 0.5 虚分）
    let envPts = 0, envTotal = 0;
    if (qFeat.ma120dir && cFeat.ma120dir) {
      envTotal += 1;
      if (qFeat.ma120dir === cFeat.ma120dir) envPts += 1;
      else if (qFeat.ma120dir === 'MA120走平' || cFeat.ma120dir === 'MA120走平') envPts += 0.4;
    }
    if (qFeat.pricepos && cFeat.pricepos) {
      envTotal += 1;
      if (qFeat.pricepos === cFeat.pricepos) envPts += 1;
    }
    if (qFeat.maAlign && cFeat.maAlign) {
      envTotal += 1;
      if (qFeat.maAlign === cFeat.maAlign) envPts += 1;
    }
    const env = envTotal > 0 ? envPts / envTotal : null;

    const parts = [
      [shape, 0.40],
      [structure, 0.30],
      [signals, 0.20],
      [env, 0.10],
    ].filter(x => x[0] != null);
    const totalW = parts.reduce((a, x) => a + x[1], 0) || 1;
    const rawScore = parts.reduce((a, x) => a + x[0] * x[1], 0) / totalW;
    const score = Math.round(clamp(rawScore, 0, 1) * 100);

    const reasons = [];
    if (shape >= 0.72) reasons.push(`K线形态 ${Math.round(shape * 100)}%`);
    if (structure != null && structure >= 0.65) reasons.push(`均线/结构 ${Math.round(structure * 100)}%`);
    if (commonIds.length) reasons.push(`共同信号: ${commonIds.slice(0, 3).join('、')}`);
    if (qFeat.ma120dir && qFeat.ma120dir === cFeat.ma120dir) {
      reasons.push(qFeat.ma120dir + (qFeat.pricepos && qFeat.pricepos === cFeat.pricepos ? (qFeat.pricepos === '价格在MA120以上' ? '·线上' : '·线下') : ''));
    } else if (qFeat.maAlign && qFeat.maAlign === cFeat.maAlign) {
      reasons.push(qFeat.maAlign);
    }
    const commonStruct = qFeat.structTags.filter(t => cFeat.structTags.includes(t) && t !== qFeat.maAlign);
    if (commonStruct.length) reasons.push(commonStruct[0]);
    if (!reasons.length) reasons.push(`形态 ${Math.round(shape * 100)}% · 结构 ${Math.round((structure ?? 0) * 100)}%`);

    return {
      score,
      breakdown: {
        shape: Math.round(shape * 100),
        structure: Math.round((structure ?? 0) * 100),
        signals: signals != null ? Math.round(signals * 100) : 0,
        env: env != null ? Math.round(env * 100) : 0,
      },
      commonSignals: commonIds,
      reasons: reasons.slice(0, 4),
    };
  }

  // ==================== 4. 人工核对入库状态机 & 高价值候选预筛 ====================
  const CURATED_LEGACY_TAGS = new Set(['高价值复盘', '典型行情', '典型错误', '精选练习']);

  function curationStatus(c, progress = {}) {
    if (!c) return 'pending';
    const cur = progress?.curation?.[c.id];
    if (cur === 'approved' || cur === 'skipped' || cur === 'pending') return cur;
    if (c.source === 'live' || c.source === 'trader') return 'approved';
    const noteTag = progress?.notes?.[c.id]?.tag;
    if (noteTag && CURATED_LEGACY_TAGS.has(noteTag)) return 'approved';
    return 'pending';
  }

  function caseR(c) {
    if (Number.isFinite(c?.rFinal)) return c.rFinal;
    if (c?.plan > 0 && Number.isFinite(c?.pnl)) return c.pnl / c.plan;
    return null;
  }

  function isWin(c) {
    if (Number.isFinite(c?.pnl)) return c.pnl > 0;
    const r = caseR(c);
    return r != null ? r > 0 : null;
  }

  function scorePracticeCandidate(c) {
    const badges = [];
    let score = 0;
    if (!c) return { score: 0, recommended: false, badges };

    if (c.flagged) {
      score += 40;
      badges.push({ text: '⭐ 错题局', tone: 'warn' });
    }
    const r = caseR(c);
    const maxR = Number.isFinite(c.maxR) ? c.maxR : null;

    if (maxR != null && maxR >= 1.5 && ((r != null && maxR - r >= 1.5) || (Number.isFinite(c.pnl) && c.pnl <= 0))) {
      score += 35;
      badges.push({ text: `📉 浮盈大回吐 (峰值+${maxR.toFixed(1)}R)`, tone: 'down' });
    }
    if (r != null && Math.abs(r) >= 2) {
      score += 30;
      badges.push({ text: `🔥 大盈亏 (${r >= 0 ? '+' : ''}${r.toFixed(1)}R)`, tone: r >= 0 ? 'up' : 'down' });
    } else if (r == null && Number.isFinite(c.pnl) && Math.abs(c.pnl) >= 15000) {
      score += 25;
      badges.push({ text: `🔥 大盈亏 (${c.pnl >= 0 ? '+' : ''}${Math.round(c.pnl)}U)`, tone: c.pnl >= 0 ? 'up' : 'down' });
    }
    if (Array.isArray(c.legs) && c.legs.length > 2) {
      score += 15;
      badges.push({ text: `🧩 加减仓 (${c.legs.length}笔)`, tone: 'accent' });
    }
    if ((Array.isArray(c.entryTags) && c.entryTags.length > 0) || (c.note && c.note.trim().length >= 8)) {
      score += 15;
      badges.push({ text: '🏷 有入场/出场逻辑', tone: 'accent' });
    }
    if (c.stop > 0 && c.plan > 0) score += 10;

    return { score, recommended: score >= 35, badges };
  }

  // ==================== 5. 题库 RAG 检索 + 历史胜率汇总 ====================
  function summarizeMatches(matches, progress = {}) {
    const total = matches.length;
    if (!total) {
      return {
        total: 0, liveCount: 0, practiceCount: 0,
        wins: 0, losses: 0, winRate: null,
        rCount: 0, avgR: null, payoffR: null,
        liveWins: 0, liveWinRate: null, livePnlSum: 0,
        qualityCounts: {}, warnings: [],
      };
    }
    let wins = 0, losses = 0, liveCount = 0, practiceCount = 0;
    let liveWins = 0, livePnlSum = 0;
    const rList = [], winRs = [], lossRs = [];
    const qualityCounts = {};
    const warnings = [];

    for (const m of matches) {
      const c = m.case;
      const meta = progress?.notes?.[c.id] || {};
      const w = isWin(c);
      if (w === true) wins++;
      else if (w === false) losses++;

      if (c.source === 'live') {
        liveCount++;
        if (w === true) liveWins++;
        if (Number.isFinite(c.pnl)) livePnlSum += c.pnl;
      } else {
        practiceCount++;
      }

      const r = caseR(c);
      if (r != null) {
        rList.push(r);
        if (r > 0) winRs.push(r);
        else if (r < 0) lossRs.push(Math.abs(r));
      }

      const quad = quadrantOf(meta);
      if (quad) qualityCounts[quad] = (qualityCounts[quad] || 0) + 1;

      const t = meta.tag || c.tag || '';
      if (t === '典型错误' || quad === 'wl' || quad === 'wr' || w === false) {
        const lesson = meta.reflection?.nextAction || meta.reflection?.problem || c.question || meta.text || c.note;
        if (lesson && warnings.length < 3) {
          warnings.push({
            id: c.id,
            sym: c.sym,
            score: m.score,
            tag: quad ? QUALITY_MAP[quad]?.short : (t || '亏损案例'),
            text: String(lesson).slice(0, 90),
          });
        }
      }
    }

    const decided = wins + losses;
    const avgWinR = winRs.length ? winRs.reduce((a, x) => a + x, 0) / winRs.length : null;
    const avgLossR = lossRs.length ? lossRs.reduce((a, x) => a + x, 0) / lossRs.length : null;

    return {
      total,
      liveCount,
      practiceCount,
      wins,
      losses,
      winRate: decided ? wins / decided : null,
      rCount: rList.length,
      avgR: rList.length ? rList.reduce((a, x) => a + x, 0) / rList.length : null,
      payoffR: (avgWinR != null && avgLossR > 0) ? avgWinR / avgLossR : null,
      liveWins,
      liveWinRate: liveCount ? liveWins / liveCount : null,
      livePnlSum,
      qualityCounts,
      warnings,
    };
  }

  const _TF_SEC_MAP = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1H': 3600, '1h': 3600, '4H': 14400, '4h': 14400, '1D': 86400, '1d': 86400, '1W': 604800, '1w': 604800 };
  const _tfSec = tf => (_rc()?.tfToSec ? _rc().tfToSec(tf) : (_TF_SEC_MAP[String(tf || '1D').trim()] || 86400));
  const _tfFam = tf => (_rc()?.tfFamilyOf ? _rc().tfFamilyOf(tf) : (_tfSec(tf) < 86400 ? 'intraday' : 'swing'));

  function normSymBase(s) {
    if (_rc()?.normSymBase) return _rc().normSymBase(s);
    return String(s || '').toUpperCase().replace(/(USDT|BUSD|USDC|USD|PERP|-USD|\/USD)$/i, '');
  }

  function searchSimilar(queryBars, allCases, opts = {}) {
    const {
      dir = 0,                  // 1=多, -1=空, 0=不限
      source = 'all',           // 'all' | 'live' | 'practice'
      topK = 8,
      minScore = 30,
      progress = {},
      excludeId = null,
      excludeSym = null,
      excludeTs = null,
      excludeWindowSec = 0,
      queryTf = null,
      tfMode = 'all',           // 'all' | 'exact' | 'family'
      blind = false,
      sessionId = null,
      sessionStart = null,
      sessionEnd = null,
      manualTags = [],
      featureCache = null,
      onlyApproved = true,
    } = opts;

    const queryFeat = extractFeatures(queryBars, dir, manualTags, { tf: queryTf || '1D', sym: excludeSym || '' });
    if (!queryFeat) {
      return { queryFeat: null, matches: [], summary: summarizeMatches([], progress), poolSize: 0 };
    }

    const RC = _rc();
    const excludeBase = excludeSym ? normSymBase(excludeSym) : null;
    const qGroup = excludeSym && RC?.marketGroupOf ? RC.marketGroupOf(excludeSym) : null;
    const qTfNorm = queryTf && RC?.tfNorm ? RC.tfNorm(queryTf) : queryTf;
    const qTfSec = queryTf ? _tfSec(queryTf) : 0;
    const qFam = queryTf ? _tfFam(queryTf) : null;
    let poolSize = 0;
    const scored = [];

    for (const c of allCases || []) {
      if (!c) continue;
      if (onlyApproved && curationStatus(c, progress) !== 'approved') continue;
      if (source !== 'all' && c.source !== source) continue;
      if (dir !== 0 && c.dir !== dir) continue;
      if (excludeId && c.id === excludeId) continue;

      const cTf = c.source === 'live' ? '15m' : (c.tf || '1D');
      const cTfNorm = RC?.tfNorm ? RC.tfNorm(cTf) : cTf;
      if (qTfNorm && tfMode === 'exact' && cTfNorm !== qTfNorm) continue;
      if (qFam && tfMode === 'family' && _tfFam(cTf) !== qFam) continue;

      // 三重盲测防剧透保护：同会话/重练 + 同品种 60 根(含1W=60周) + 盲测跨资产同组 15 根
      if (sessionId != null && c.sessionId != null && String(c.sessionId) === String(sessionId)) continue;
      const cTfSec = _tfSec(cTf);
      const maxTfSec = Math.max(cTfSec, qTfSec || cTfSec);
      const cStart = Number.isFinite(c.sessionStart) ? c.sessionStart : c.opened;
      const cEnd = Number.isFinite(c.sessionEnd) ? c.sessionEnd : (c.closed || c.opened);
      if (excludeBase && normSymBase(c.sym) === excludeBase) {
        if (Number.isFinite(sessionStart) && Number.isFinite(sessionEnd) && cStart <= sessionEnd && cEnd >= sessionStart) continue;
        if (Number.isFinite(excludeTs)) {
          const win = excludeWindowSec || (maxTfSec * 60);
          if (Math.abs(c.opened - excludeTs) <= win || (cStart <= excludeTs + win && cEnd >= excludeTs - win)) continue;
        }
      }
      if (blind && qGroup && qGroup !== 'other' && Number.isFinite(excludeTs) && RC?.marketGroupOf) {
        if (RC.marketGroupOf(c.sym) === qGroup) {
          const crossWin = maxTfSec * 15;
          if (Math.abs(c.opened - excludeTs) <= crossWin || (cStart <= excludeTs + crossWin && cEnd >= excludeTs - crossWin)) continue;
        }
      }

      const meta = progress?.notes?.[c.id] || {};
      let cFeat = featureCache ? featureCache.get(c.id) : null;
      if (!cFeat) {
        cFeat = caseFeatures(c, meta);
        if (featureCache && cFeat) featureCache.set(c.id, cFeat);
      }
      if (!cFeat) continue;
      poolSize++;

      const sim = similarity(queryFeat, cFeat);
      if (sim && sim.score >= minScore) {
        scored.push({
          case: c,
          feat: cFeat,
          score: sim.score,
          breakdown: sim.breakdown,
          commonSignals: sim.commonSignals,
          reasons: sim.reasons,
          align: sim.align,
          diffAlerts: sim.diffAlerts,
          matchedChips: sim.matchedChips,
        });
      }
    }

    scored.sort((a, b) => b.score - a.score || (b.case.source === 'live') - (a.case.source === 'live') || b.case.opened - a.case.opened);
    const matches = scored.slice(0, topK);
    return {
      queryFeat,
      matches,
      summary: summarizeMatches(matches, progress),
      poolSize,
    };
  }

  // ==================== 6. 多维胜率统计 ====================
  function emptyBucket(key, label, filter) {
    return {
      key, label, filter,
      total: 0, wins: 0, losses: 0,
      liveCount: 0, practiceCount: 0,
      rSum: 0, rCount: 0, winRSum: 0, winRCount: 0, lossRSum: 0, lossRCount: 0,
      livePnl: 0, practicePnl: 0,
    };
  }

  function addToBucket(b, c) {
    b.total++;
    const w = isWin(c);
    if (w === true) b.wins++;
    else if (w === false) b.losses++;
    if (c.source === 'live') {
      b.liveCount++;
      if (Number.isFinite(c.pnl)) b.livePnl += c.pnl;
    } else {
      b.practiceCount++;
      if (Number.isFinite(c.pnl)) b.practicePnl += c.pnl;
    }
    const r = caseR(c);
    if (r != null) {
      b.rSum += r;
      b.rCount++;
      if (r > 0) { b.winRSum += r; b.winRCount++; }
      else if (r < 0) { b.lossRSum += Math.abs(r); b.lossRCount++; }
    }
  }

  function finalizeBucket(b) {
    const decided = b.wins + b.losses;
    const avgWinR = b.winRCount ? b.winRSum / b.winRCount : null;
    const avgLossR = b.lossRCount ? b.lossRSum / b.lossRCount : null;
    return {
      ...b,
      winRate: decided ? b.wins / decided : null,
      avgR: b.rCount ? b.rSum / b.rCount : null,
      payoffR: (avgWinR != null && avgLossR > 0) ? avgWinR / avgLossR : null,
      profitFactorR: b.lossRSum > 0 ? b.winRSum / b.lossRSum : null,
    };
  }

  function computeStats(allCases, progress = {}, filters = {}, featureCache = null) {
    const { source = 'all', dir = 0, tf = '' } = filters;
    const approved = (allCases || []).filter(c => {
      if (curationStatus(c, progress) !== 'approved') return false;
      if (source !== 'all' && c.source !== source) return false;
      if (dir !== 0 && c.dir !== dir) return false;
      if (tf && c.tf !== tf) return false;
      return true;
    });

    const overall = emptyBucket('all', '全部已入库', {});
    const maps = {
      bySource: new Map(),
      byDir: new Map(),
      byEnv: new Map(),
      bySignal: new Map(),
      byTf: new Map(),
      byTag: new Map(),
      byQuality: new Map(),
      byChecklistViolation: new Map(),
    };
    const push = (map, key, label, filter, c) => {
      if (!map.has(key)) map.set(key, emptyBucket(key, label, filter));
      addToBucket(map.get(key), c);
    };

    let liveCheckedCount = 0, liveCompliantCount = 0;

    for (const c of approved) {
      const meta = progress?.notes?.[c.id] || {};
      addToBucket(overall, c);

      push(maps.bySource, c.source, c.source === 'live' ? '实盘真题' : '练习精选', { source: c.source }, c);
      push(maps.byDir, String(c.dir), c.dir === 1 ? '做多' : '做空', { dir: c.dir }, c);
      push(maps.byTf, c.tf || '未知', c.tf || '未知', { tf: c.tf }, c);

      const t = meta.tag || c.tag || '未分类';
      push(maps.byTag, t, t, { tag: t }, c);

      const qKey = quadrantOf(meta) || 'unrated';
      const qLabel = QUALITY_MAP[qKey]?.label || '未定性';
      push(maps.byQuality, qKey, qLabel, { quality: qKey }, c);

      let feat = featureCache ? featureCache.get(c.id) : null;
      if (!feat) {
        feat = caseFeatures(c, meta);
        if (featureCache && feat) featureCache.set(c.id, feat);
      }
      if (feat) {
        push(maps.byEnv, feat.envKey, feat.envKey, { env: feat.envKey }, c);
        if (feat.signalIds.length) {
          for (const sig of feat.signalIds) push(maps.bySignal, sig, sig, { signal: sig }, c);
        } else {
          push(maps.bySignal, '无明显信号', '无明显信号', { signal: '无明显信号' }, c);
        }
      }

      // 实盘开仓清单违规项统计
      const cl = meta.checklist;
      if (cl && typeof cl === 'object' && Object.keys(cl).length > 0) {
        liveCheckedCount++;
        const skippedItems = CHECKLIST_ITEMS.filter(item => cl[item.id] === false);
        if (skippedItems.length === 0) liveCompliantCount++;
        for (const item of skippedItems) {
          push(maps.byChecklistViolation, item.id, `${item.gate} · ${item.label}`, { violation: item.id }, c);
        }
      }
    }

    const sortRows = (m) => [...m.values()].map(finalizeBucket).sort((a, b) => b.total - a.total);
    return {
      overall: finalizeBucket(overall),
      liveCheckedCount,
      liveCompliantCount,
      complianceRate: liveCheckedCount ? liveCompliantCount / liveCheckedCount : null,
      bySource: sortRows(maps.bySource),
      byDir: sortRows(maps.byDir),
      byEnv: sortRows(maps.byEnv),
      bySignal: sortRows(maps.bySignal),
      byTf: sortRows(maps.byTf),
      byTag: sortRows(maps.byTag),
      byQuality: sortRows(maps.byQuality),
      byChecklistViolation: sortRows(maps.byChecklistViolation),
    };
  }

  // ==================== 7. 实盘结构化复盘 Markdown & AI 指令导出 ====================
  function fmtBjt(sec) {
    if (!Number.isFinite(sec)) return '未知';
    return new Date((sec + 8 * 3600) * 1000).toISOString().slice(0, 19).replace('T', ' ');
  }

  function fmtDur(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '未知';
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
    if (h > 0) return `${h}小时${m}分`;
    if (m > 0) return `${m}分${s}秒`;
    return `${s}秒`;
  }

  function buildLiveMarkdown(c, meta = {}, feat = null, extra = {}) {
    const side = c.dir === 1 ? '多' : '空';
    const r = caseR(c);
    const qLabel = QUALITY_MAP[quadrantOf(meta)]?.label || '未定性';
    const cl = meta.checklist || {};
    const violatedIds = new Set([
      ...CHECKLIST_ITEMS.filter(i => cl[i.id] === false).map(i => 'cl:' + i.id),
      ...(Array.isArray(meta.violated) ? meta.violated : []),
    ]);
    const labelOf = id => extra.ruleLabel?.(id) || CHECKLIST_ITEMS.find(i => 'cl:' + i.id === id)?.label || id;
    const failed = [...violatedIds].map(labelOf);
    const passed = CHECKLIST_ITEMS.length - CHECKLIST_ITEMS.filter(i => violatedIds.has('cl:' + i.id)).length;
    const path = extra.path || null;
    const pType = path ? classifyPath(path) : null;
    const flags = Array.isArray(extra.flags) ? extra.flags : [];
    const of = meta.orderflow || {};
    const ref = meta.reflection || {};

    return [
      `### 实盘交易复盘：${c.sym} ${side}单（${fmtBjt(c.opened).slice(0, 10)}）`,
      '',
      '| 字段 | 数值 | 字段 | 数值 |',
      '| :--- | :--- | :--- | :--- |',
      `| **开仓时间** | ${fmtBjt(c.opened)} | **平仓时间（时长）** | ${fmtBjt(c.closed)}（${fmtDur(c.closed - c.opened)}） |`,
      `| **品种 / 方向** | ${c.sym} / ${side} | **最大数量** | ${c.qty ?? '未知'} |`,
      `| **开仓均价** | ${c.avg} | **平仓均价** | ${c.exit} |`,
      `| **计划风险 (1R)** | ${c.plan > 0 ? c.plan + ' U' : '未填'} | **实际盈亏** | ${Number.isFinite(c.pnl) ? (c.pnl >= 0 ? '+' : '') + c.pnl.toFixed(2) + ' U' : '未知'}${r != null ? ` (${r >= 0 ? '+' : ''}${r.toFixed(2)}R)` : ''} |`,
      `| **分类标签** | ${meta.tag || c.tag || '未分类'} | **交易质量定性** | ${qLabel} |`,
      '',
      '**1. 盘面特征与入场逻辑**',
      `- **自动识别市场环境**：${feat ? `${feat.envKey}${feat.maAlign ? ' · ' + feat.maAlign : ''}` : '未提取'}`,
      `- **自动识别信号**：${(meta.signals?.length ? meta.signals : feat?.allLabels || []).join('、') || '无'}`,
      `- **入场逻辑标签**：${meta.logicTags?.length ? meta.logicTags.join('、') : '未标注'}`,
      ...(pType ? [`- **走势类型**：${pType.icon} ${pType.label}（最大浮盈 ${path.mfeR.toFixed(2)}R · 最大浮亏 ${path.maeR.toFixed(2)}R · 回吐 ${(path.giveback * 100).toFixed(0)}%${path.rEstimated ? ' · R 为估算' : ''}）`] : []),
      ...(flags.length ? [`- **自动标记**：${flags.map(f => f.label + '（' + f.detail + '）').join('；')}`] : []),
      `- **当时判断**：${c.note || '无'}`,
      `- **关键问题**：${c.question || '无'}`,
      '',
      '**2. 开仓前检查清单与订单流快照**',
      `- **规则核对**：清单通过 ${passed}/${CHECKLIST_ITEMS.length} 项${failed.length ? `；违反：${failed.join('；')}` : ''}`,
      `- **开仓前心态**：${of.mood ? of.mood + '/5' : '未填'} · **OI**：${of.oi || '未填'} · **现货CVD**：${of.spotCvd || '未填'} · **合约CVD**：${of.perpCvd || '未填'} · **主动买卖Δ**：${of.delta || '未填'}`,
      '',
      '**3. 客观归因与下次动作**',
      `- **做得好的 1 个点**：${ref.good || '待补充'}`,
      `- **核心问题（对应清单条目）**：${ref.problem || '待补充'}`,
      `- **下次相同盘面的明确动作**：${ref.nextAction || '待补充'}`,
      ...(meta.text ? [`- **补充笔记**：${meta.text}`] : []),
    ].join('\n');
  }

  function buildAiReviewPrompt(c, meta = {}, feat = null) {
    return [
      '请帮我深度复盘下面这笔实盘交易记录：',
      '1）结合 K 线结构与订单流（OI、现货/合约 CVD、主动买卖 Δ）拆解进出场是否合理；',
      '2）指出我违反或跳过了哪条开仓清单规则，以及是否存在情绪链式反应；',
      '3）给出 3 条下次遇到同类盘面可直接执行的明确动作（如果……，就……）。',
      '',
      buildLiveMarkdown(c, meta, feat),
    ].join('\n');
  }

  // ==================== 8. 走势类型（路径指标 → 分类） ====================
  function caseBarSets(c) {
    if (c?.source === 'live') {
      if (Array.isArray(c.minutes) && c.minutes.length) {
        return { bars: Holding ? Holding.group15(c.minutes) : group15Fallback(c.minutes), fine: c.minutes };
      }
      return { bars: Array.isArray(c.bars) ? c.bars : [], fine: null };
    }
    return { bars: Array.isArray(c?.bars) ? c.bars : [], fine: null };
  }

  function pathMetrics(c, opts = {}) {
    if (!c || !(c.avg > 0) || !(c.exit > 0) || ![1, -1].includes(c.dir)) return null;
    const { bars, fine } = caseBarSets(c);
    if (!bars.length) return null;
    const dir = c.dir, avg = c.avg, exit = c.exit;
    let hold;
    if (fine) hold = fine.filter(b => b[0] + 60 > c.opened && b[0] <= c.closed);
    else if (c.source === 'live') hold = bars.filter(b => b[0] + 900 > c.opened && b[0] <= c.closed);
    else {
      const i = bars.findIndex(b => b[0] === c.opened), j = bars.findIndex(b => b[0] === c.closed);
      hold = (i >= 0 && j >= i) ? bars.slice(i + 1, j + 1) : [];
    }

    let riskUnit = null, rSource = '';
    if (c.stop > 0 && Math.abs(avg - c.stop) > 0 && (avg - c.stop) * dir > 0) { riskUnit = Math.abs(avg - c.stop); rSource = 'stop'; }
    else if (c.plan > 0 && c.qty > 0) { riskUnit = c.plan / c.qty; rSource = 'plan'; }
    else {
      const pre = extractEntryBars(c);
      const a = pre.length >= 2 ? atrN(pre, 14, pre.length) : null;
      if (a > 0) { riskUnit = 1.5 * a; rSource = 'atr'; }
    }
    if (!(riskUnit > 0)) { riskUnit = avg * 0.01; rSource = 'pct'; }

    let mfePx = avg, maePx = avg, mfeTs = c.opened, maeTs = c.opened;
    for (const b of hold) {
      const fav = dir === 1 ? b[2] : b[3], adv = dir === 1 ? b[3] : b[2];
      if ((fav - mfePx) * dir > 0) { mfePx = fav; mfeTs = b[0]; }
      if ((maePx - adv) * dir > 0) { maePx = adv; maeTs = b[0]; }
    }
    if ((exit - mfePx) * dir > 0) { mfePx = exit; mfeTs = c.closed; }
    if ((maePx - exit) * dir > 0) { maePx = exit; maeTs = c.closed; }

    const mfeR = (mfePx - avg) * dir / riskUnit;
    const maeR = (avg - maePx) * dir / riskUnit;
    const finalR = (exit - avg) * dir / riskUnit;
    const giveback = mfeR > 0.05 ? clamp((mfeR - finalR) / mfeR, 0, 5) : 0;

    const post = bars.filter(b => b[0] > c.closed).slice(0, opts.postBars || 20);
    let postFav = 0, postAdv = 0;
    for (const b of post) {
      postFav = Math.max(postFav, ((dir === 1 ? b[2] : b[3]) - exit) * dir);
      postAdv = Math.max(postAdv, (exit - (dir === 1 ? b[3] : b[2])) * dir);
    }
    const qty = c.qty > 0 ? c.qty : null;
    return {
      riskUnit, rSource, rEstimated: rSource !== 'stop' && rSource !== 'plan',
      mfePx, maePx, mfeTs, maeTs, mfeR, maeR, finalR, giveback,
      postFavR: postFav / riskUnit, postAdvR: postAdv / riskUnit, postBars: post.length,
      mfePct: (mfePx - avg) * dir / avg, maePct: (avg - maePx) * dir / avg,
      mfeU: qty ? (mfePx - avg) * dir * qty : null,
      maeU: qty ? (avg - maePx) * dir * qty : null,
      holdSec: c.closed - c.opened, holdBars: hold.length,
    };
  }

  const PATH_TYPES = {
    giveback:  { id: 'giveback',  icon: '🔻', label: '浮盈大回吐', value: 'high', problem: '拿单 / 止盈问题：第一段兑现后缺少继续持有的条件', tone: 'down' },
    reversed:  { id: 'reversed',  icon: '↩️', label: '止损后反转', value: 'high', problem: '止损位置或离场时机问题', tone: 'warn' },
    held_dd:   { id: 'held_dd',   icon: '🪨', label: '扛单回本',   value: 'high', problem: '风控问题：深度浮亏后侥幸回本', tone: 'warn' },
    trend:     { id: 'trend',     icon: '✅', label: '顺势拿住',   value: 'high', problem: '正面样本：值得固化的持有方式', tone: 'up' },
    stopped:   { id: 'stopped',   icon: '⚡', label: '直接止损',   value: 'mid',  problem: '入场判断问题：开仓后几乎没给浮盈', tone: 'down' },
    normal:    { id: 'normal',    icon: '•',  label: '常规波动',   value: 'mid',  problem: '无明显路径特征', tone: 'dim' },
    flat:      { id: 'flat',      icon: '➖', label: '走势平淡',   value: 'low',  problem: '持仓期间几乎没有波动', tone: 'dim' },
    pending:   { id: 'pending',   icon: '☁',  label: '待拉K线',   value: 'mid',  problem: '尚未拉取前后 200 根 15m K 线，点开或批量补齐即可计算走势与出题', tone: 'dim' },
  };

  function classifyPath(m, opts = {}) {
    if (!m) return opts.hasBars === false ? PATH_TYPES.pending : PATH_TYPES.normal;
    if (m.mfeR >= 1.5 && m.giveback >= 0.3) return PATH_TYPES.giveback;
    if (m.finalR >= 2 && m.giveback < 0.3) return PATH_TYPES.trend;
    if (m.finalR < 0 && m.postFavR >= 2) return PATH_TYPES.reversed;
    if (m.maeR >= 1.5 && m.finalR >= -0.3 && m.finalR < 1) return PATH_TYPES.held_dd;
    if (m.finalR <= -0.7 && m.mfeR < 0.5) return PATH_TYPES.stopped;
    if (Math.abs(m.finalR) < 0.3 && m.mfeR < 0.8 && m.maeR < 0.8) return PATH_TYPES.flat;
    return PATH_TYPES.normal;
  }

  // ==================== 9. 实盘自动标记（阈值取自开仓清单） ====================
  const dayKey = ts => new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 10);
  const bjHour = ts => new Date((ts + 8 * 3600) * 1000).getUTCHours();

  function detectAutoFlags(c, allLive = [], opts = {}) {
    const flags = [];
    if (!c) return flags;
    const others = allLive.filter(x => x && x.id !== c.id);
    const closedBefore = others.filter(x => x.closed <= c.opened).sort((a, b) => b.closed - a.closed);
    const last = closedBefore[0];
    if (last) {
      const gapMin = (c.opened - last.closed) / 60;
      const lossLast = Number.isFinite(last.pnl) && last.pnl < 0;
      if (gapMin < 15 || (lossLast && gapMin < 60)) {
        flags.push({
          id: 'cooldown', ruleId: 'cl:cooldown', severity: 'high', label: '冷却期未过',
          detail: `距上一笔 ${last.sym} ${last.dir === 1 ? '多' : '空'}单平仓仅 ${gapMin < 1 ? Math.round(gapMin * 60) + ' 秒' : gapMin.toFixed(1) + ' 分钟'}${lossLast ? '（上一笔亏损）' : ''}${last.dir !== c.dir ? '，且方向反手' : ''}`,
          refId: last.id,
        });
      }
    }
    const stacked = others.filter(x => x.opened < c.opened && x.closed > c.opened && x.dir === c.dir);
    if (stacked.length) {
      flags.push({
        id: 'stacked', ruleId: 'cl:sizing', severity: 'mid', label: '同向叠加敞口',
        detail: `开仓时已有 ${stacked.map(x => x.sym + (x.dir === 1 ? '多' : '空')).join('、')} 持仓未平`,
        refId: stacked[0].id,
      });
    }
    const sameDay = closedBefore.filter(x => dayKey(x.closed) === dayKey(c.opened));
    let streak = 0;
    for (const x of sameDay) { if (Number.isFinite(x.pnl) && x.pnl < 0) streak++; else break; }
    if (streak >= 2) {
      flags.push({ id: 'circuit', ruleId: 'cl:circuit', severity: 'high', label: '当日连亏后仍开仓', detail: `当日已连续亏损 ${streak} 笔` });
    }
    // 清单第一关：大仓位浮盈大幅回吐（回吐超峰值 30%）平仓后 24 小时强制冷静期
    if (typeof opts.pathOf === 'function') {
      const gbPrev = closedBefore.find(x => c.opened - x.closed < 86400 && classifyPath(opts.pathOf(x)).id === 'giveback');
      if (gbPrev) {
        const hrs = (c.opened - gbPrev.closed) / 3600;
        flags.push({
          id: 'giveback_cooldown', ruleId: 'cl:circuit', severity: 'high', label: '回吐后 24h 冷静期内开仓',
          detail: `${gbPrev.sym} ${gbPrev.dir === 1 ? '多' : '空'}单浮盈大回吐平仓后仅 ${hrs < 1 ? Math.round(hrs * 60) + ' 分钟' : hrs.toFixed(1) + ' 小时'}`,
          refId: gbPrev.id,
        });
      }
    }
    if (!(c.stop > 0) && !(c.plan > 0)) {
      flags.push({ id: 'no_stop', ruleId: null, severity: 'info', label: '未记录止损 / 1R', detail: '无法计算真实 R，走势指标按 1.5×ATR 估算；建议在「编辑成交」补充止损价' });
    }
    const path = opts.path;
    if (path && classifyPath(path).id === 'giveback') {
      flags.push({
        id: 'giveback', ruleId: null, severity: 'mid', label: '浮盈大回吐',
        detail: `最大浮盈 ${path.mfeR.toFixed(1)}R${path.mfeU != null ? `（约 ${Math.round(path.mfeU)}U，按最大数量估算）` : ''}，回吐 ${(path.giveback * 100).toFixed(0)}%`,
      });
    }
    return flags;
  }

  // O(N log N) 批量扫描全部实盘自动标记（698+ 笔只需 <10ms）
  function buildAutoFlagsMap(allLive = [], opts = {}) {
    const map = new Map();
    if (!allLive.length) return map;
    const byOpen = allLive.slice().sort((a, b) => a.opened - b.opened);
    const byClose = allLive.slice().sort((a, b) => a.closed - b.closed);
    const active = [];
    const dayLossStreak = new Map(); // dayKey -> current trailing loss streak
    let ci = 0, lastClosed = null, lastGiveback = null;
    const pathOf = typeof opts.pathOf === 'function' ? opts.pathOf : null;

    for (const c of byOpen) {
      while (ci < byClose.length && byClose[ci].closed <= c.opened) {
        const x = byClose[ci++];
        lastClosed = x;
        const dk = dayKey(x.closed);
        if (Number.isFinite(x.pnl) && x.pnl < 0) dayLossStreak.set(dk, (dayLossStreak.get(dk) || 0) + 1);
        else dayLossStreak.set(dk, 0);
        if (pathOf && hasCaseBars(x) && classifyPath(pathOf(x)).id === 'giveback') lastGiveback = x;
      }
      for (let j = active.length - 1; j >= 0; j--) if (active[j].closed <= c.opened) active.splice(j, 1);

      const flags = [];
      if (lastClosed && lastClosed.id !== c.id) {
        const gapMin = (c.opened - lastClosed.closed) / 60;
        const lossLast = Number.isFinite(lastClosed.pnl) && lastClosed.pnl < 0;
        if (gapMin < 15 || (lossLast && gapMin < 60)) {
          flags.push({
            id: 'cooldown', ruleId: 'cl:cooldown', severity: 'high', label: '冷却期未过',
            detail: `距上一笔 ${lastClosed.sym} ${lastClosed.dir === 1 ? '多' : '空'}单平仓仅 ${gapMin < 1 ? Math.round(gapMin * 60) + ' 秒' : gapMin.toFixed(1) + ' 分钟'}${lossLast ? '（上一笔亏损）' : ''}${lastClosed.dir !== c.dir ? '，且方向反手' : ''}`,
            refId: lastClosed.id,
          });
        }
      }
      const stacked = active.filter(x => x.id !== c.id && x.opened < c.opened && x.dir === c.dir);
      if (stacked.length) {
        flags.push({
          id: 'stacked', ruleId: 'cl:sizing', severity: 'mid', label: '同向叠加敞口',
          detail: `开仓时已有 ${stacked.map(x => x.sym + (x.dir === 1 ? '多' : '空')).join('、')} 持仓未平`,
          refId: stacked[0].id,
        });
      }
      const streak = dayLossStreak.get(dayKey(c.opened)) || 0;
      if (streak >= 2) {
        flags.push({ id: 'circuit', ruleId: 'cl:circuit', severity: 'high', label: '当日连亏后仍开仓', detail: `当日已连续亏损 ${streak} 笔` });
      }
      if (lastGiveback && lastGiveback.id !== c.id && c.opened - lastGiveback.closed < 86400) {
        const hrs = (c.opened - lastGiveback.closed) / 3600;
        flags.push({
          id: 'giveback_cooldown', ruleId: 'cl:circuit', severity: 'high', label: '回吐后 24h 冷静期内开仓',
          detail: `${lastGiveback.sym} ${lastGiveback.dir === 1 ? '多' : '空'}单浮盈大回吐平仓后仅 ${hrs < 1 ? Math.round(hrs * 60) + ' 分钟' : hrs.toFixed(1) + ' 小时'}`,
          refId: lastGiveback.id,
        });
      }
      if (!(c.stop > 0) && !(c.plan > 0)) {
        flags.push({ id: 'no_stop', ruleId: null, severity: 'info', label: '未记录止损 / 1R', detail: '无法计算真实 R，走势指标按 1.5×ATR 估算；建议在「编辑成交」补充止损价' });
      }
      const path = pathOf ? pathOf(c) : null;
      if (path && classifyPath(path).id === 'giveback') {
        flags.push({
          id: 'giveback', ruleId: null, severity: 'mid', label: '浮盈大回吐',
          detail: `最大浮盈 ${path.mfeR.toFixed(1)}R${path.mfeU != null ? `（约 ${Math.round(path.mfeU)}U，按最大数量估算）` : ''}，回吐 ${(path.giveback * 100).toFixed(0)}%`,
        });
      }
      map.set(c.id, flags);
      active.push(c);
    }
    return map;
  }

  // 已确认的违规集合：手工勾选 + 未被驳回的自动标记
  function violatedSet(meta = {}, flags = []) {
    const set = new Set(Array.isArray(meta.violated) ? meta.violated : []);
    const cl = meta.checklist || {};
    for (const it of CHECKLIST_ITEMS) if (cl[it.id] === false) set.add('cl:' + it.id);
    const dismissed = new Set(Array.isArray(meta.dismissedFlags) ? meta.dismissedFlags : []);
    for (const f of flags) if (f.ruleId && !dismissed.has(f.id)) set.add(f.ruleId);
    return set;
  }

  function reviewStage(meta = {}) {
    if (Number.isFinite(meta.stage)) return meta.stage;
    const q = quadrantOf(meta);
    const hasLesson = !!(meta.reflection?.nextAction || meta.reflection?.problem);
    if (q && hasLesson) return 2;
    if (q) return 1;
    return 0;
  }

  // ==================== 10. 实盘档案：按日分组、当日总结、统计 ====================
  function groupTradesByDay(trades = []) {
    const sorted = trades.slice().sort((a, b) => a.opened - b.opened);
    const byClose = trades.slice().sort((a, b) => a.closed - b.closed);
    const map = new Map();
    const active = [];
    let ci = 0, lastClosed = null;
    for (const c of sorted) {
      while (ci < byClose.length && byClose[ci].closed <= c.opened) {
        if (byClose[ci].id !== c.id) lastClosed = byClose[ci];
        ci++;
      }
      const prevClosed = (lastClosed && lastClosed.id !== c.id) ? lastClosed
        : byClose.slice(0, ci).reverse().find(x => x.id !== c.id) || null;
      // 维护当前开仓时刻仍在持仓中的重叠交易
      for (let j = active.length - 1; j >= 0; j--) if (active[j].closed <= c.opened) active.splice(j, 1);
      const overlaps = active.filter(x => x.id !== c.id && x.opened < c.opened);
      const k = dayKey(c.opened);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push({ c, prevClosed, gapSec: prevClosed ? c.opened - prevClosed.closed : null, overlaps });
      active.push(c);
    }
    return [...map.entries()].map(([date, rows]) => ({ date, rows })).sort((a, b) => b.date.localeCompare(a.date));
  }

  function dailySummary(day, ctx = {}) {
    const rows = day.rows || [];
    const trades = rows.map(r => r.c);
    const pnl = trades.reduce((a, c) => a + (Number.isFinite(c.pnl) ? c.pnl : 0), 0);
    const wins = trades.filter(c => c.pnl > 0).length;
    const losses = trades.filter(c => c.pnl < 0).length;
    const maxLoss = Math.min(0, ...trades.map(c => Number.isFinite(c.pnl) ? c.pnl : 0));
    const flagCounts = {};
    for (const c of trades) {
      for (const f of (ctx.flagsOf?.(c) || [])) {
        if ((ctx.reviewOf?.(c)?.dismissedFlags || []).includes(f.id)) continue;
        flagCounts[f.label] = (flagCounts[f.label] || 0) + 1;
      }
    }
    const flagPnl = {};
    for (const c of trades) {
      for (const f of (ctx.flagsOf?.(c) || [])) {
        if ((ctx.reviewOf?.(c)?.dismissedFlags || []).includes(f.id)) continue;
        flagPnl[f.label] = (flagPnl[f.label] || 0) + (Number.isFinite(c.pnl) ? c.pnl : 0);
      }
    }
    const worst = Object.entries(flagPnl).sort((a, b) => a[1] - b[1])[0] || null;
    const circuit = trades.some(c => (ctx.flagsOf?.(c) || []).some(f => f.id === 'circuit'));
    const reviewed = trades.filter(c => reviewStage(ctx.reviewOf?.(c) || {}) >= 1).length;
    const sideTxt = c => c.dir === 1 ? '多' : '空';
    const hm = ts => new Date((ts + 8 * 3600) * 1000).toISOString().slice(11, 16);
    const lessons = trades.map(c => ctx.reviewOf?.(c)?.reflection?.nextAction).filter(Boolean);
    const markdown = [
      `## ${day.date} 实盘复盘`,
      '',
      `| 总笔数（胜/负） | 当日净盈亏 | 最大单笔亏损 | 是否触发熔断 |`,
      `| :--- | :--- | :--- | :--- |`,
      `| ${trades.length} 笔（${wins} 胜 / ${losses} 负） | ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} U | ${maxLoss.toFixed(2)} U | ${circuit ? '是（连亏后仍开仓）' : '否'} |`,
      '',
      '| 顺序 | 品种 | 方向 | 开仓 → 平仓 | 盈亏 U | 走势类型 | 自动标记 |',
      '| :---: | :--- | :---: | :--- | :--- | :--- | :--- |',
      ...rows.map((r, i) => {
        const c = r.c, pt = classifyPath(ctx.pathOf?.(c));
        const fl = (ctx.flagsOf?.(c) || []).filter(f => !(ctx.reviewOf?.(c)?.dismissedFlags || []).includes(f.id)).map(f => f.label).join('、') || '—';
        return `| ${i + 1} | ${c.sym} | ${sideTxt(c)} | ${hm(c.opened)} → ${hm(c.closed)} | ${Number.isFinite(c.pnl) ? (c.pnl >= 0 ? '+' : '') + c.pnl.toFixed(2) : '未知'} | ${pt.label} | ${fl} |`;
      }),
      '',
      `- **今日最大扣分项**：${worst ? `${worst[0]}（相关交易合计 ${worst[1] >= 0 ? '+' : ''}${worst[1].toFixed(2)} U）` : '无自动标记'}`,
      `- **已复盘**：${reviewed}/${trades.length} 笔`,
      ...(lessons.length ? ['- **下次动作**：', ...lessons.map(x => `  - ${x}`)] : []),
    ].join('\n');
    return { date: day.date, n: trades.length, wins, losses, pnl, maxLoss, flagCounts, worst, circuit, reviewed, markdown };
  }

  const HOLD_BUCKETS = [
    { id: 'h1', label: '< 30 分钟', max: 1800 },
    { id: 'h2', label: '30 分钟 – 4 小时', max: 4 * 3600 },
    { id: 'h3', label: '4 – 24 小时', max: 86400 },
    { id: 'h4', label: '> 1 天', max: Infinity },
  ];
  const HOUR_BUCKETS = [
    { id: 't0', label: '凌晨 0–6 点', from: 0, to: 6 },
    { id: 't1', label: '上午 6–12 点', from: 6, to: 12 },
    { id: 't2', label: '下午 12–18 点', from: 12, to: 18 },
    { id: 't3', label: '晚间 18–24 点', from: 18, to: 24 },
  ];

  function liveLedgerStats(trades = [], ctx = {}) {
    const list = trades.slice().sort((a, b) => a.closed - b.closed);
    const pnlOf = c => Number.isFinite(c.pnl) ? c.pnl : 0;
    const n = list.length;
    const wins = list.filter(c => c.pnl > 0), losses = list.filter(c => c.pnl < 0);
    const net = list.reduce((a, c) => a + pnlOf(c), 0);
    const avgWin = wins.length ? wins.reduce((a, c) => a + c.pnl, 0) / wins.length : null;
    const avgLoss = losses.length ? Math.abs(losses.reduce((a, c) => a + c.pnl, 0) / losses.length) : null;
    let streak = 0, maxStreak = 0;
    for (const c of list) { if (c.pnl < 0) { streak++; maxStreak = Math.max(maxStreak, streak); } else streak = 0; }
    let cum = 0;
    const equity = list.map(c => {
      cum += pnlOf(c);
      const meta = ctx.reviewOf?.(c) || {};
      const flagged = violatedSet(meta, ctx.flagsOf?.(c) || []).size > 0;
      return { t: c.closed, cum, id: c.id, pnl: pnlOf(c), flagged };
    });
    let peak = 0, maxDd = 0;
    for (const p of equity) { peak = Math.max(peak, p.cum); maxDd = Math.max(maxDd, peak - p.cum); }
    const reviewedList = list.filter(c => reviewStage(ctx.reviewOf?.(c) || {}) >= 1);
    const compliant = reviewedList.filter(c => violatedSet(ctx.reviewOf?.(c) || {}, ctx.flagsOf?.(c) || []).size === 0);

    const groups = { bySignal: new Map(), byLogic: new Map(), byPath: new Map(), bySym: new Map(), byDir: new Map(), byHold: new Map(), byHour: new Map(), byFlag: new Map(), byQuadrant: new Map() };
    const add = (map, key, label, c, extra = {}) => {
      if (!map.has(key)) map.set(key, { key, label, n: 0, wins: 0, losses: 0, pnl: 0, ids: [], ...extra });
      const g = map.get(key);
      g.n++; if (c.pnl > 0) g.wins++; else if (c.pnl < 0) g.losses++;
      g.pnl += pnlOf(c); g.ids.push(c.id);
    };
    for (const c of list) {
      const meta = ctx.reviewOf?.(c) || {};
      const hasB = hasCaseBars(c);
      const feat = hasB ? ctx.featOf?.(c) : null;
      const sigs = Array.isArray(meta.signals) ? meta.signals.map(parseBaseSignal) : (feat?.signalIds || []);
      if (sigs.length) for (const s of new Set(sigs)) add(groups.bySignal, s, s, c);
      else if (!hasB && !Array.isArray(meta.signals)) add(groups.bySignal, '__nobars', '待拉K线', c);
      else add(groups.bySignal, '__none', '无明显信号', c);
      const tags = Array.isArray(meta.logicTags) ? meta.logicTags : [];
      if (tags.length) for (const t of tags) add(groups.byLogic, t, t, c);
      else add(groups.byLogic, '__none', '未标注逻辑', c);
      const pt = classifyPath(ctx.pathOf?.(c), { hasBars: hasB });
      add(groups.byPath, pt.id, `${pt.icon} ${pt.label}`, c);
      add(groups.bySym, c.sym, c.sym, c);
      add(groups.byDir, String(c.dir), c.dir === 1 ? '做多' : '做空', c);
      const hs = c.closed - c.opened, hb = HOLD_BUCKETS.find(b => hs < b.max) || HOLD_BUCKETS[3];
      add(groups.byHold, hb.id, hb.label, c);
      const h = bjHour(c.opened), tb = HOUR_BUCKETS.find(b => h >= b.from && h < b.to) || HOUR_BUCKETS[0];
      add(groups.byHour, tb.id, tb.label, c);
      const flags = (ctx.flagsOf?.(c) || []).filter(f => !(meta.dismissedFlags || []).includes(f.id));
      if (flags.length) for (const f of flags) add(groups.byFlag, f.id, f.label, c);
      else add(groups.byFlag, '__clean', '无自动标记', c);
      const q = quadrantOf(meta);
      add(groups.byQuadrant, q || '__none', q ? QUALITY_MAP[q].label : '未定性', c);
    }
    const fin = map => [...map.values()].map(g => ({ ...g, winRate: (g.wins + g.losses) ? g.wins / (g.wins + g.losses) : null, avg: g.n ? g.pnl / g.n : null })).sort((a, b) => b.n - a.n || a.pnl - b.pnl);
    const out = Object.fromEntries(Object.entries(groups).map(([k, m]) => [k, fin(m)]));

    const insights = [];
    const badFlags = out.byFlag.filter(g => g.key !== '__clean' && g.key !== 'no_stop' && g.pnl < 0).sort((a, b) => a.pnl - b.pnl);
    if (badFlags[0]) insights.push({ kind: 'worst', title: '最亏钱的习惯', text: `「${badFlags[0].label}」出现 ${badFlags[0].n} 笔，合计 ${badFlags[0].pnl.toFixed(2)} U`, group: 'byFlag', key: badFlags[0].key });
    const scenes = [...out.bySignal, ...out.byLogic, ...out.byDir, ...out.bySym].filter(g => !g.key.startsWith('__') && g.pnl > 0).sort((a, b) => b.pnl - a.pnl);
    if (scenes[0]) {
      const grp = ['bySignal', 'byLogic', 'byDir', 'bySym'].find(k => out[k].includes(scenes[0]));
      insights.push({ kind: 'best', title: '最赚钱的场景', text: `「${scenes[0].label}」${scenes[0].n} 笔，合计 +${scenes[0].pnl.toFixed(2)} U，胜率 ${scenes[0].winRate != null ? (scenes[0].winRate * 100).toFixed(0) + '%' : '—'}`, group: grp, key: scenes[0].key });
    }
    const violatedTrades = list.filter(c => violatedSet(ctx.reviewOf?.(c) || {}, ctx.flagsOf?.(c) || []).size > 0);
    const cleanTrades = list.filter(c => !violatedTrades.includes(c));
    if (violatedTrades.length && cleanTrades.length) {
      const avgV = violatedTrades.reduce((a, c) => a + pnlOf(c), 0) / violatedTrades.length;
      const avgC = cleanTrades.reduce((a, c) => a + pnlOf(c), 0) / cleanTrades.length;
      insights.push({ kind: 'rules', title: '守规则 vs 违规', text: `无违规 ${cleanTrades.length} 笔平均 ${avgC >= 0 ? '+' : ''}${avgC.toFixed(2)} U；有违规 ${violatedTrades.length} 笔平均 ${avgV >= 0 ? '+' : ''}${avgV.toFixed(2)} U` });
    } else if (violatedTrades.length) {
      insights.push({ kind: 'rules', title: '守规则 vs 违规', text: `全部 ${violatedTrades.length} 笔都有违规或自动标记，合计 ${violatedTrades.reduce((a, c) => a + pnlOf(c), 0).toFixed(2)} U` });
    }

    return {
      kpi: {
        n, wins: wins.length, losses: losses.length,
        winRate: (wins.length + losses.length) ? wins.length / (wins.length + losses.length) : null,
        net, avgWin, avgLoss, payoff: (avgWin != null && avgLoss > 0) ? avgWin / avgLoss : null,
        maxStreak, maxDd,
        avgHoldSec: n ? list.reduce((a, c) => a + (c.closed - c.opened), 0) / n : null,
        reviewed: reviewedList.length, compliant: compliant.length,
        complianceRate: reviewedList.length ? compliant.length / reviewedList.length : null,
      },
      equity,
      insights,
      ...out,
    };
  }

  // ==================== 11. 自定义入场逻辑标签（从备注预填候选） ====================
  const LOGIC_TAG_CANDIDATES = [
    { label: '急跌后追空', kw: ['急跌', '恐慌', '暴跌'] },
    { label: '突破补涨', kw: ['补涨', '突破'] },
    { label: '多品种共振', kw: ['共振', '三品种'] },
    { label: '趋势线突破', kw: ['趋势线'] },
    { label: 'Pinbar 反转', kw: ['pinbar', 'Pinbar'] },
    { label: '前高 / 前低测试', kw: ['前高', '前低'] },
    { label: '平仓后反手', kw: ['反手', '心急'] },
    { label: '均线回踩', kw: ['回踩', 'MA'] },
  ];
  function suggestLogicTags(text = '') {
    const t = String(text || '');
    return LOGIC_TAG_CANDIDATES.filter(x => x.kw.some(k => t.includes(k))).map(x => x.label);
  }

  // ==================== 12. 题目：决策点、题干、间隔重复 ====================
  const DECISION_KINDS = {
    entry:   { id: 'entry',   label: '开仓', icon: '🚪' },
    reentry: { id: 'reentry', label: '再入场', icon: '🔁' },
    hold:    { id: 'hold',    label: '持有/兑现', icon: '⏳' },
    exit:    { id: 'exit',    label: '离场', icon: '🏁' },
  };

  function extractDecisionPoints(c, path = null, flags = []) {
    if (!c) return [];
    const pts = [{ kind: 'entry', ts: c.opened }];
    if (flags.some(f => f.id === 'cooldown' || f.id === 'circuit' || f.id === 'giveback_cooldown')) pts.push({ kind: 'reentry', ts: c.opened });
    if (path && path.mfeR >= 0.8 && path.mfeTs > c.opened && path.mfeTs < c.closed) pts.push({ kind: 'hold', ts: path.mfeTs });
    pts.push({ kind: 'exit', ts: c.closed });
    return pts;
  }

  function suggestedKinds(c, path = null, flags = []) {
    const kinds = new Set(['entry']);
    const pt = classifyPath(path).id;
    if ((pt === 'giveback' || pt === 'trend') && path?.mfeTs > c.opened && path?.mfeTs < c.closed) kinds.add('hold');
    if (pt === 'reversed' || pt === 'held_dd') kinds.add('exit');
    if (flags.some(f => f.id === 'cooldown' || f.id === 'circuit' || f.id === 'giveback_cooldown')) kinds.add('reentry');
    return [...kinds];
  }

  function questionPrompt(kind, c, path, flags = []) {
    const tf = c.tf || '15m';
    if (kind === 'reentry') {
      const f = flags.find(x => x.id === 'cooldown' || x.id === 'circuit' || x.id === 'giveback_cooldown');
      return `刚平掉上一笔（${f ? f.label : '时间很近'}）。现在该等还是该进？如果进，独立的入场依据是什么？`;
    }
    if (kind === 'hold') return `持仓浮盈已到约 +${path ? path.mfeR.toFixed(1) : '?'}R。下一段凭什么继续拿？你会持有、减仓还是离场？`;
    if (kind === 'exit') {
      const pId = classifyPath(path).id;
      if (pId === 'giveback' || (path && path.mfeR >= 1 && path.finalR <= 0.1)) {
        return `这笔一度浮盈 +${path ? path.mfeR.toFixed(1) : '?'}R 却回吐至此离场。按你的止盈规则，前高该分批兑现还是这里才走？`;
      }
      return '原交易在这附近离场。按你的规则，这里该走还是继续持有？';
    }
    return `${tf} 周期，此刻你会开仓吗？方向、止损放在哪、敢用多少风险？`;
  }

  function buildQuestion(c, kind, meta = {}, opts = {}) {
    const path = opts.path || null, flags = opts.flags || [];
    const pts = extractDecisionPoints(c, path, flags);
    const pt = pts.find(p => p.kind === kind) || pts[0];
    const pType = classifyPath(path);
    const side = c.dir === 1 ? '多' : '空';
    const answer = meta.reflection?.nextAction || meta.reflection?.problem || meta.text ||
      `原交易：${side}单，最终 ${path ? (path.finalR >= 0 ? '+' : '') + path.finalR.toFixed(2) + 'R' : (Number.isFinite(c.pnl) ? c.pnl.toFixed(2) + 'U' : '未知')}（${pType.label}）`;
    const now = opts.now || Date.now();
    return {
      id: `q-${c.id}-${pt.kind}`, caseId: c.id, kind: pt.kind, ts: pt.ts,
      prompt: questionPrompt(pt.kind, c, path, flags), answer,
      ruleIds: [...violatedSet(meta, flags)], pathType: pType.id,
      createdAt: now, updatedAt: now, due: now, interval: 0, reps: 0, lapses: 0, history: [],
    };
  }

  const SRS_LADDER = [7, 21, 60, 120];
  function scheduleNext(q, grade, now = Date.now(), extra = {}) {
    const next = { ...q, updatedAt: now, history: [...(q.history || []), { at: now, grade, ...extra }] };
    if (grade === 'right') { next.interval = SRS_LADDER[Math.min(q.reps || 0, SRS_LADDER.length - 1)]; next.reps = (q.reps || 0) + 1; }
    else if (grade === 'partial') { next.interval = 3; }
    else { next.interval = 1; next.reps = 0; next.lapses = (q.lapses || 0) + 1; }
    next.due = now + next.interval * 86400000;
    return next;
  }

  function masteryOf(q) {
    const h = (q?.history || []).slice(-5);
    if (!h.length) return null;
    return h.reduce((a, x) => a + (x.grade === 'right' ? 1 : x.grade === 'partial' ? 0.5 : 0), 0) / h.length;
  }

  function dueQuestions(questions = [], now = Date.now(), opts = {}) {
    const pri = new Set(opts.priorityRuleIds || []);
    const priOf = typeof opts.priorityOf === 'function' ? opts.priorityOf : null;
    return questions.filter(q => (q.due || 0) <= now && !q.suspended)
      .map(q => {
        const mp = priOf ? priOf(q) : '';
        const p = (mp === 'mistake' ? 2 : 0) + ((q.ruleIds || []).some(r => pri.has(r)) ? 1 : 0);
        return { q, p };
      })
      .sort((a, b) => b.p - a.p || (b.q.lapses || 0) - (a.q.lapses || 0) || (a.q.due || 0) - (b.q.due || 0))
      .map(x => x.q)
      .slice(0, opts.limit || Infinity);
  }

  // ==================== 13. 收件箱价值分档与重复判断 ====================
  function inboxTier(c, path, meta = {}) {
    const pt = classifyPath(path);
    if (c.flagged || pt.value === 'high') return 'recommended';
    if (pt.id === 'flat' && !meta.text && !c.flagged) return 'low';
    return 'pending';
  }
  const isLikelyDuplicate = (score, pathTypeA, pathTypeB) => score >= 85 && pathTypeA === pathTypeB;

  // ==================== 14. 规则（与逻辑台共用）证据统计 ====================
  const CHECKLIST_RULES = CHECKLIST_ITEMS.map(i => ({ id: 'cl:' + i.id, type: 'checklist', title: i.label, rule: `${i.gate}：${i.label}`, builtin: true }));

  function ruleEvidenceStats(rule, trades = [], ctx = {}) {
    const pnlOf = c => Number.isFinite(c.pnl) ? c.pnl : 0;
    const agg = arr => ({
      n: arr.length, wins: arr.filter(c => c.pnl > 0).length,
      pnl: arr.reduce((a, c) => a + pnlOf(c), 0),
      avg: arr.length ? arr.reduce((a, c) => a + pnlOf(c), 0) / arr.length : null,
      winRate: arr.length ? arr.filter(c => c.pnl > 0).length / arr.length : null,
      ids: arr.map(c => c.id),
    });
    const isPattern = rule.type === 'pattern';
    const violatedArr = [], followedArr = [], appliedArr = [];
    for (const c of trades) {
      const meta = ctx.reviewOf?.(c) || {};
      const vs = violatedSet(meta, ctx.flagsOf?.(c) || []);
      if (isPattern) {
        if ((meta.patterns || []).includes(rule.id) || (rule.evidence || []).includes(c.id)) appliedArr.push(c);
      } else if (vs.has(rule.id)) violatedArr.push(c);
      else if (reviewStage(meta) >= 1) followedArr.push(c);
    }
    const qs = (ctx.questions || []).filter(q => (q.ruleIds || []).includes(rule.id));
    const attempts = qs.flatMap(q => q.history || []);
    const mastery = attempts.length ? attempts.reduce((a, x) => a + (x.grade === 'right' ? 1 : x.grade === 'partial' ? 0.5 : 0), 0) / attempts.length : null;
    const violated = agg(violatedArr), followed = agg(followedArr), applied = agg(appliedArr);
    const evidenceCount = isPattern ? applied.n : violated.n + (rule.evidence || []).filter(id => !violated.ids.includes(id)).length;
    let status = rule.status && rule.statusManual ? rule.status : 'hypothesis';
    if (!rule.statusManual) {
      if (evidenceCount >= 8 && (isPattern ? (applied.winRate ?? 0) >= 0.5 : (followed.n ? (followed.avg ?? 0) > (violated.avg ?? 0) : violated.pnl < 0))) status = 'solid';
      else if (evidenceCount >= 3) status = 'testing';
    }
    return { violated, followed, applied, evidenceCount, questions: qs.length, attempts: attempts.length, mastery, status };
  }
  const RULE_STATUS = { hypothesis: '假设', testing: '验证中', solid: '已固化' };

  function weeklyReport(trades = [], ctx = {}, opts = {}) {
    const from = opts.from ?? (Math.floor(Date.now() / 1000) - 7 * 86400);
    const to = opts.to ?? Math.floor(Date.now() / 1000);
    const inRange = trades.filter(c => c.closed >= from && c.closed <= to);
    const st = liveLedgerStats(inRange, ctx);
    const k = st.kpi;
    const rules = ctx.rules || [];
    const ruleRows = rules.map(r => ({ r, s: ruleEvidenceStats(r, inRange, ctx) })).filter(x => x.s.violated.n > 0).sort((a, b) => a.s.violated.pnl - b.s.violated.pnl);
    const qs = ctx.questions || [];
    const attemptsInRange = qs.flatMap(q => (q.history || []).filter(h => h.at / 1000 >= from && h.at / 1000 <= to));
    const right = attemptsInRange.filter(h => h.grade === 'right').length;
    const focus = ruleRows[0]?.r;
    return [
      `# 交易周报（${dayKey(from)} ~ ${dayKey(to)}）`,
      '',
      `## 一、实盘概况`,
      `- 笔数：${k.n}（${k.wins} 胜 / ${k.losses} 负），胜率 ${k.winRate != null ? (k.winRate * 100).toFixed(1) + '%' : '—'}`,
      `- 净盈亏：${k.net >= 0 ? '+' : ''}${k.net.toFixed(2)} U，盈亏比 ${k.payoff != null ? k.payoff.toFixed(2) : '—'}，最大连亏 ${k.maxStreak} 笔`,
      `- 已复盘 ${k.reviewed}/${k.n}，合规 ${k.compliant}/${k.reviewed}`,
      '',
      `## 二、自动结论`,
      ...(st.insights.length ? st.insights.map(x => `- **${x.title}**：${x.text}`) : ['- 样本不足']),
      '',
      `## 三、违规代价`,
      ...(ruleRows.length ? ruleRows.map(({ r, s }) => `- ${r.title}：违反 ${s.violated.n} 次，合计 ${s.violated.pnl >= 0 ? '+' : ''}${s.violated.pnl.toFixed(2)} U`) : ['- 本周无违规记录']),
      '',
      `## 四、训练`,
      `- 本周作答 ${attemptsInRange.length} 次，答对 ${right} 次${attemptsInRange.length ? `（${(right / attemptsInRange.length * 100).toFixed(0)}%）` : ''}`,
      `- 当前待练 ${dueQuestions(qs, (to + 86400) * 1000).length} 题`,
      '',
      `## 五、下周唯一重点`,
      `- ${focus ? `${focus.title}（${focus.rule || ''}）` : '保持现有纪律，继续积累样本'}`,
    ].join('\n');
  }

  const api = {
    VERSION,
    DEFAULT_TAGS,
    DECISION_PRIORITIES,
    DECISION_PRIORITY_BY_ID,
    normalizeDecisionPriority,
    FALLBACK_SCENE_DEFS,
    getDecisionSceneCatalog,
    normalizeSceneTags,
    resolveSceneTagMeta,
    QUALITY_OPTIONS,
    QUALITY_MAP,
    LEGACY_QUALITY,
    quadrantOf,
    CHECKLIST_ITEMS,
    CHECKLIST_RULES,
    PATH_TYPES,
    DECISION_KINDS,
    RULE_STATUS,
    LOGIC_TAG_CANDIDATES,
    HOLD_BUCKETS,
    HOUR_BUCKETS,
    dayKey,
    pathMetrics,
    classifyPath,
    detectAutoFlags,
    buildAutoFlagsMap,
    violatedSet,
    reviewStage,
    groupTradesByDay,
    dailySummary,
    liveLedgerStats,
    suggestLogicTags,
    extractDecisionPoints,
    suggestedKinds,
    buildQuestion,
    scheduleNext,
    masteryOf,
    dueQuestions,
    inboxTier,
    isLikelyDuplicate,
    ruleEvidenceStats,
    weeklyReport,
    ONLINE_PAD_BARS,
    computeOnlineWindow,
    parseExchangeRows,
    fetchOnlineTradeBars,
    unzipCsvEntries,
    parseCsvRows,
    parseBinanceCsvFiles,
    hasCaseBars,
    extractEntryBars,
    extractFeatures,
    caseFeatures,
    similarity,
    curationStatus,
    caseR,
    isWin,
    scorePracticeCandidate,
    summarizeMatches,
    searchSimilar,
    computeStats,
    buildLiveMarkdown,
    buildAiReviewPrompt,
  };

  root.QBankCore = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
