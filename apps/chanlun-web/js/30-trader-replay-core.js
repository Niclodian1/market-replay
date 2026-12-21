// js/30-trader-replay-core.js — 交易员实盘三周期逐根回放纯逻辑核心（零 DOM 依赖 UMD）
// 核心职责:
//   1) 标准化交易目录 + 零依赖浏览器/Node 通用 .xlsx / .csv / .json 解析器
//   2) 三周期 (4H / 1H / 15m) 各自「开仓前 200 根 + 持仓中 + 平仓后 200 根」窗口计算
//   3) 多交易所自适应公开 K 线拉取器 (OKX / Binance UM ZIP 归档 / Binance Spot / FAPI) + 1000x 倍率与价差校验
//   4) 严格因果三周期回放帧构建 (零未来函数: 1H 与 4H 未收盘 forming 柱严格由已揭示小周期动态合成)
//   5) 8 项自动量化病理指标 (MAE / MFE / 回吐比 / 平仓后 +20/+60/+200 追踪 / 开仓分位与均线乖离 / 精确 R)
//   6) 交易员人工逻辑画像聚合与 Markdown 研报导出
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TraderReplayCore = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const M15_SEC = 900;
  const H1_SEC = 3600;
  const H4_SEC = 14400;
  const DAY_SEC = 86400;
  const ARCHIVE_LAG_SEC = 40 * H1_SEC;
  const DEFAULT_PAD_BARS = 200;

  const TF_LIST = ['4H', '1H', '15m'];
  const TF_SEC = { '15m': M15_SEC, '1H': H1_SEC, '4H': H4_SEC };
  const TF_INTERVAL = { '15m': '15m', '1H': '1h', '4H': '4h' };
  const OKX_BAR = { '15m': '15m', '1H': '1H', '4H': '4H' };

  const PRIMARY_TF_OPTIONS = ['15m', '1H', '4H', '多周期共振', '看不懂/存疑'];
  const DEFAULT_ENTRY_TAGS = [
    '均线回踩(MA20/60)',
    '箱体/前高突破',
    '趋势线回踩',
    '假突破/扫流动性',
    'MACD背离',
    '恐慌抄底/急拉摸顶',
    '顺大逆小',
    '消息/异动追单',
    '滚仓加仓',
    '高频剥头皮',
  ];
  const DEFAULT_EXIT_TAGS = [
    '结构破位',
    '目标位止盈',
    '移动止损/保本',
    '死扛回本',
    '卖飞(平后大走)',
    '神逃顶(平后反转)',
    '扫损即反转',
    '触发风控/日亏上限',
  ];
  const RATING_OPTIONS = [
    { id: 'star', label: '★ 核心样本' },
    { id: 'normal', label: '☆ 普通样本' },
    { id: 'noise', label: '✕ 噪音/运气' },
  ];

  const p2 = n => (n < 10 ? '0' + n : '' + n);
  const dayOpenOf = sec => Math.floor(Number(sec) / DAY_SEC) * DAY_SEC;
  const ymdUtc = sec => {
    const d = new Date(sec * 1000);
    return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
  };

  function fmtBjt(sec, withSec = false) {
    const n = Number(sec);
    if (!Number.isFinite(n)) return '—';
    const d = new Date((n + 8 * H1_SEC) * 1000);
    const base = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
    return withSec ? `${base}:${p2(d.getUTCSeconds())}` : base;
  }

  function fmtBjtAxis(sec, compact = false) {
    const n = Number(sec);
    if (!Number.isFinite(n)) return '';
    const d = new Date((n + 8 * H1_SEC) * 1000);
    const mo = p2(d.getUTCMonth() + 1), dd = p2(d.getUTCDate());
    const hh = p2(d.getUTCHours()), mm = p2(d.getUTCMinutes());
    if (compact) return hh === '00' && mm === '00' ? `${mo}-${dd}` : `${mo}-${dd} ${hh}:${mm}`;
    return `${d.getUTCFullYear()}-${mo}-${dd} ${hh}:${mm}`;
  }

  function calcPrecision(px) {
    const n = Math.abs(Number(px));
    if (!Number.isFinite(n) || n <= 0) return 2;
    if (n >= 1000) return 1;
    if (n >= 10) return 2;
    if (n >= 1) return 3;
    if (n >= 0.01) return 4;
    return Math.min(8, Math.max(5, 3 - Math.floor(Math.log10(n))));
  }

  // ==================== 1. 交易记录标准化与并发索引 ====================
  function toNum(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(typeof v === 'string' ? v.replace(/[,%\s]/g, '') : v);
    return Number.isFinite(n) ? n : null;
  }

  function parseSide(v) {
    if (v === 1 || v === -1) return v;
    const s = String(v ?? '').trim().toLowerCase();
    if (['空', 'short', 'sell', '-1', '做空'].includes(s)) return -1;
    return 1;
  }

  function parseTimeSec(v, tzOffsetHours = 8) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number' && Number.isFinite(v)) {
      if (v > 1e12) return Math.floor(v / 1000);
      if (v > 1e8) return Math.floor(v);
      if (v >= 20000 && v <= 80000) {
        // Excel serial date in local tzOffsetHours
        const epochMs = Date.UTC(1899, 11, 30, 0, 0, 0) - tzOffsetHours * 3600 * 1000;
        return Math.floor(epochMs / 1000) + Math.round(v * 86400);
      }
      return null;
    }
    const s = String(v).trim();
    if (!s) return null;
    if (/^\d+(\.\d+)?$/.test(s)) return parseTimeSec(Number(s), tzOffsetHours);
    const norm = s.replace(/\//g, '-').replace('T', ' ');
    const m = norm.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
    if (m) {
      const utcMs = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) - tzOffsetHours * 3600 * 1000;
      return Math.floor(utcMs / 1000);
    }
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }

  function normalizeTradeRecord(raw, dsFallback = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const openSec = toNum(raw.openSec) ?? parseTimeSec(raw.openTime || raw.opened);
    const closeSec = toNum(raw.closeSec) ?? parseTimeSec(raw.closeTime || raw.closed) ?? openSec;
    if (!Number.isFinite(openSec)) return null;
    const sym = String(raw.sym || raw.symbol || '').trim();
    if (!sym) return null;
    const ds = String(raw.ds || dsFallback.id || 'custom');
    const trader = String(raw.trader || dsFallback.trader || '自定义交易员');
    const seq = toNum(raw.seq) ?? 0;
    const ex = String(raw.ex || raw.exchange || dsFallback.exchange || (sym.includes('-SWAP') ? 'okx' : 'binance')).toLowerCase();
    const legs = Array.isArray(raw.legs)
      ? raw.legs
          .map((l, idx) => ({
            no: toNum(l.no) ?? idx + 1,
            sec: toNum(l.sec) ?? parseTimeSec(l.time),
            endSec: toNum(l.endSec),
            act: l.act === 'close' || String(l.actLabel || l.act || '').includes('平') || String(l.actLabel || '').includes('减') ? 'close' : 'open',
            actLabel: String(l.actLabel || (l.act === 'close' ? '平仓/减仓' : '开仓/加仓')),
            ordType: l.ordType ? String(l.ordType) : null,
            qty: toNum(l.qty),
            px: toNum(l.px ?? l.price),
            notional: toNum(l.notional),
            pnl: toNum(l.pnl),
            n: Math.max(1, Math.floor(toNum(l.n) || 1)),
            subs: Array.isArray(l.subs) ? l.subs : null,
          }))
          .filter(l => Number.isFinite(l.sec))
          .sort((a, b) => a.sec - b.sec || a.no - b.no)
      : [];
    const rawOrderCount = toNum(raw.rawOrderCount) ?? (legs.length ? legs.reduce((s, l) => s + (l.n || 1), 0) : 0);
    const anomalies = Array.isArray(raw.anomalies) ? [...raw.anomalies] : [];
    const isOpen = !!raw.isOpen;
    if (!isOpen && Number.isFinite(closeSec) && closeSec < openSec && !anomalies.includes('inverted_time')) {
      anomalies.push('inverted_time');
    }
    const holdMin = toNum(raw.holdMin) ?? (Number.isFinite(closeSec) ? +((closeSec - openSec) / 60).toFixed(2) : null);
    return {
      id: String(raw.id || `${ds}#${seq || openSec}`),
      ds,
      trader,
      seq,
      extId: raw.extId != null ? String(raw.extId) : null,
      sym,
      cat: raw.cat || '加密货币',
      ex: ex.includes('okx') ? 'okx' : 'binance',
      side: parseSide(raw.side),
      lev: toNum(raw.lev),
      openSec: Math.floor(openSec),
      closeSec: Number.isFinite(closeSec) ? Math.floor(closeSec) : Math.floor(openSec),
      openPx: toNum(raw.openPx),
      closePx: toNum(raw.closePx),
      qty: toNum(raw.qty),
      notional: toNum(raw.notional),
      margin: toNum(raw.margin),
      pnl: toNum(raw.pnl),
      roi: toNum(raw.roi),
      fee: toNum(raw.fee),
      holdMin,
      holdLabel: raw.holdLabel || null,
      isOpen,
      initStop: toNum(raw.initStop),
      finalStop: toNum(raw.finalStop),
      exitCode: raw.exitCode || null,
      exitReason: raw.exitReason || null,
      closeConf: raw.closeConf || null,
      legComp: raw.legComp || null,
      legs,
      rawOrderCount,
      anomalies,
      concurrent: toNum(raw.concurrent) || 0,
      note: raw.note || null,
    };
  }

  function normalizeBaseKey(sym) {
    const s = String(sym || '').trim().toUpperCase();
    const cleaned = s.replace(/(-USDT-SWAP|-USD-SWAP|-USDT|-USDC|-USD|USDT|USDC|BUSD)$/i, '');
    return cleaned.replace(/^1000(?=[A-Z])/, '');
  }

  function findConcurrentTrades(trade, allTrades) {
    if (!trade || !Array.isArray(allTrades)) return [];
    const lo = Math.min(trade.openSec, trade.closeSec);
    const hi = Math.max(trade.openSec, trade.closeSec);
    const out = [];
    for (let i = 0; i < allTrades.length; i++) {
      const o = allTrades[i];
      if (!o || o.id === trade.id || o.ds !== trade.ds) continue;
      const oLo = Math.min(o.openSec, o.closeSec);
      const oHi = Math.max(o.openSec, o.closeSec);
      if (oLo < hi && oHi > lo) out.push(o);
    }
    return out.sort((a, b) => a.openSec - b.openSec);
  }

  function findAdjacentSameSymbol(trade, allTrades) {
    if (!trade || !Array.isArray(allTrades)) return { prev: null, next: null };
    const key = normalizeBaseKey(trade.sym);
    const same = allTrades
      .filter(t => t && t.ds === trade.ds && normalizeBaseKey(t.sym) === key)
      .sort((a, b) => a.openSec - b.openSec || a.seq - b.seq);
    const idx = same.findIndex(t => t.id === trade.id);
    if (idx < 0) return { prev: null, next: null };
    return { prev: same[idx - 1] || null, next: same[idx + 1] || null };
  }

  // ==================== 2. 三周期窗口计算（各自前200 + 持仓中 + 后200） ====================
  function computeTradeWindows(trade, opts = {}) {
    if (!trade || !Number.isFinite(trade.openSec)) throw new Error('无效交易记录：缺少开仓时间');
    const padBars = Math.max(20, Math.min(500, Math.floor(Number(opts.padBars) || DEFAULT_PAD_BARS)));
    const nowSec = Number.isFinite(opts.nowSec) ? Math.floor(opts.nowSec) : Math.floor(Date.now() / 1000);
    const isOpen = !!trade.isOpen;
    const rawClose = isOpen ? Math.max(trade.openSec, Math.min(nowSec, Math.max(trade.closeSec || trade.openSec, nowSec))) : (trade.closeSec ?? trade.openSec);
    const inverted = !isOpen && rawClose < trade.openSec;
    const startSec = Math.min(trade.openSec, rawClose);
    const endSec = Math.max(trade.openSec, rawClose);

    const windows = {};
    for (const tf of TF_LIST) {
      const step = TF_SEC[tf];
      const openBucket = Math.floor(startSec / step) * step;
      const closeBucket = Math.floor(endSec / step) * step;
      const loSec = openBucket - padBars * step;
      const rawHiSec = closeBucket + (padBars + 1) * step;
      const cappedNow = Math.floor(nowSec / step) * step;
      const hiSec = Math.max(openBucket + step, Math.min(rawHiSec, cappedNow));
      const postAvailBars = Math.max(0, Math.floor((hiSec - (closeBucket + step)) / step));
      windows[tf] = {
        tf,
        stepSec: step,
        openBucket,
        closeBucket,
        loSec,
        hiSec,
        rawHiSec,
        postCapped: rawHiSec > cappedNow,
        postAvailBars,
        expectedBars: Math.max(1, Math.floor((hiSec - loSec) / step)),
      };
    }

    return {
      openSec: startSec,
      closeSec: endSec,
      rawOpenSec: trade.openSec,
      rawCloseSec: trade.closeSec,
      inverted,
      isOpen,
      padBars,
      nowSec,
      windows,
    };
  }

  // ==================== 3. 多交易所路由与 K 线拉取器 ====================
  function parseSymbolParts(sym) {
    const raw = String(sym || '').trim();
    const upper = raw.toUpperCase();
    const isAscii = /^[\x20-\x7E]+$/.test(raw);
    const isSwapFormat = /-USDT-SWAP$/i.test(upper);
    let base = upper.replace(/(-USDT-SWAP|-USD-SWAP|-USDT|-USDC|-USD|USDT|USDC|BUSD)$/i, '');
    let mult = 1;
    if (/^1000[A-Z]/.test(base)) {
      mult = 1000;
      base = base.slice(4);
    }
    const binancePair = isSwapFormat ? `${base}USDT` : upper.replace(/-/g, '');
    return { raw, upper, base, mult, isSwapFormat, binancePair, isAscii };
  }

  function buildSymbolRoutes(trade) {
    const p = parseSymbolParts(trade.sym);
    const routes = [];
    const seen = new Set();
    const add = r => {
      const k = `${r.kind}|${r.pair || r.instId}|${r.scale}`;
      if (!seen.has(k)) { seen.add(k); routes.push(r); }
    };

    const aliasBases = [p.base];
    if (p.base === 'RNDR') aliasBases.push('RENDER');
    if (p.base === 'MATIC') aliasBases.push('POL');
    if (p.base === 'LUNA') aliasBases.push('LUNA2');

    const preferOkx = trade.ex === 'okx' || p.isSwapFormat;
    const isTradFi = trade.cat === '美股' || trade.cat === '大宗商品';

    if (preferOkx) {
      for (const b of aliasBases) {
        add({ kind: 'okx', instId: `${b}-USDT-SWAP`, scale: p.mult, label: `OKX ${b}-USDT-SWAP` });
      }
      if (p.isAscii) {
        for (const b of aliasBases) {
          add({ kind: 'binance-um-archive', pair: `${b}USDT`, scale: p.mult, label: `Binance UM归档 ${b}USDT` });
          if (p.mult === 1) add({ kind: 'binance-um-archive', pair: `1000${b}USDT`, scale: 0.001, label: `Binance UM归档 1000${b}USDT` });
          add({ kind: 'binance-spot', pair: `${b}USDT`, scale: p.mult, label: `Binance 现货 ${b}USDT` });
          add({ kind: 'binance-fapi', pair: `${b}USDT`, scale: p.mult, label: `Binance 永续 ${b}USDT` });
          if (p.mult === 1) add({ kind: 'binance-fapi', pair: `1000${b}USDT`, scale: 0.001, label: `Binance 永续 1000${b}USDT` });
        }
      }
    } else {
      // Binance 优先（含美/韩股与大宗商品永续、1000PEPE 等）
      if (p.isAscii) {
        add({ kind: 'binance-um-archive', pair: p.binancePair, scale: 1, label: `Binance UM归档 ${p.binancePair}` });
        add({ kind: 'binance-fapi', pair: p.binancePair, scale: 1, label: `Binance 永续 ${p.binancePair}` });
        if (!isTradFi) {
          for (const b of aliasBases) {
            add({ kind: 'binance-spot', pair: `${b}USDT`, scale: p.mult, label: `Binance 现货 ${b}USDT` });
          }
        }
        for (const b of aliasBases) {
          add({ kind: 'okx', instId: `${b}-USDT-SWAP`, scale: p.mult, label: `OKX ${b}-USDT-SWAP` });
        }
      } else {
        // 非 ASCII 合约（如 牛来USDT）仍尝试 FAPI
        add({ kind: 'binance-fapi', pair: p.raw, scale: 1, label: `Binance 永续 ${p.raw}` });
      }
    }
    return routes;
  }

  function mergeBars(a, b) {
    const map = new Map();
    for (const src of [a, b]) {
      if (!Array.isArray(src)) continue;
      for (let i = 0; i < src.length; i++) {
        const bar = src[i];
        if (!bar || !Number.isFinite(bar.time)) continue;
        map.set(bar.time, bar);
      }
    }
    return [...map.values()].sort((x, y) => x.time - y.time);
  }

  function parseOhlcvRows(rows, stepSec) {
    const out = [];
    if (!Array.isArray(rows)) return out;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!Array.isArray(r) || r.length < 5) continue;
      const rawTs = Number(r[0]);
      if (!Number.isFinite(rawTs) || rawTs <= 0) continue;
      const time = rawTs > 1e14 ? Math.floor(rawTs / 1e6) : rawTs > 1e11 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
      const open = Number(r[1]), high = Number(r[2]), low = Number(r[3]), close = Number(r[4]);
      const volume = Number(r[5]) || 0;
      if (!Number.isFinite(open) || !Number.isFinite(close) || open <= 0 || close <= 0) continue;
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

  function parseCsvKlines(text, stepSec) {
    if (typeof text !== 'string' || !text) return [];
    const lines = text.split(/\r?\n/);
    const rows = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i].trim();
      if (!ln) continue;
      const cols = ln.split(',');
      if (cols.length < 5 || !/^\d+$/.test(cols[0])) continue;
      rows.push(cols);
    }
    return parseOhlcvRows(rows, stepSec);
  }

  async function inflateRaw(slice) {
    if (typeof DecompressionStream !== 'undefined') {
      const stream = new Blob([slice]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    if (typeof require === 'function') {
      return new Uint8Array(require('zlib').inflateRawSync(Buffer.from(slice)));
    }
    throw new Error('当前环境不支持 ZIP 解压');
  }

  // 零依赖读取 ZIP 内全部条目（供 Binance 归档 ZIP 与浏览器 .xlsx 解析共用）
  async function unzipAllEntries(arrayBuffer) {
    const u8 = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (u8.byteLength < 22) throw new Error('ZIP 文件损坏或过短');
    const minOff = Math.max(0, u8.byteLength - 65557);
    let eocd = -1;
    for (let i = u8.byteLength - 22; i >= minOff; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('ZIP 缺少 EOCD 记录');
    const cdCount = dv.getUint16(eocd + 10, true);
    let cdPos = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder('utf-8');
    const entries = new Map();
    for (let n = 0; n < cdCount && cdPos + 46 <= u8.byteLength; n++) {
      if (dv.getUint32(cdPos, true) !== 0x02014b50) break;
      const method = dv.getUint16(cdPos + 10, true);
      const compSize = dv.getUint32(cdPos + 20, true);
      const nameLen = dv.getUint16(cdPos + 28, true);
      const extraLen = dv.getUint16(cdPos + 30, true);
      const commLen = dv.getUint16(cdPos + 32, true);
      const locOff = dv.getUint32(cdPos + 42, true);
      const name = dec.decode(u8.subarray(cdPos + 46, cdPos + 46 + nameLen));
      cdPos += 46 + nameLen + extraLen + commLen;
      if (name.endsWith('/') || locOff + 30 > u8.byteLength) continue;
      if (dv.getUint32(locOff, true) !== 0x04034b50) continue;
      const locNameLen = dv.getUint16(locOff + 26, true);
      const locExtraLen = dv.getUint16(locOff + 28, true);
      const dataStart = locOff + 30 + locNameLen + locExtraLen;
      if (dataStart + compSize > u8.byteLength) continue;
      const rawSlice = u8.subarray(dataStart, dataStart + compSize);
      let bytes;
      if (method === 0) bytes = rawSlice;
      else if (method === 8) bytes = await inflateRaw(rawSlice);
      else continue;
      entries.set(name, bytes);
    }
    return entries;
  }

  async function unzipFirstText(arrayBuffer) {
    const entries = await unzipAllEntries(arrayBuffer);
    for (const bytes of entries.values()) {
      return new TextDecoder('utf-8').decode(bytes);
    }
    throw new Error('ZIP 为空');
  }

  function scaleBars(bars, factor) {
    if (!factor || factor === 1) return bars;
    return bars.map(b => ({
      time: b.time,
      open: b.open * factor,
      high: b.high * factor,
      low: b.low * factor,
      close: b.close * factor,
      volume: b.volume,
    }));
  }

  function alignBarsToRef(bars, refPrice, refSec, stepSec) {
    if (!Array.isArray(bars) || !bars.length) return { ok: false, bars: [], scale: 1, basisPct: null };
    const ref = Number(refPrice);
    if (!Number.isFinite(ref) || ref <= 0) return { ok: true, bars, scale: 1, basisPct: null };
    const bucket = Math.floor(refSec / stepSec) * stepSec;
    let nearest = null;
    let bestDist = Infinity;
    for (let i = 0; i < bars.length; i++) {
      const d = Math.abs(bars[i].time - bucket);
      if (d < bestDist) { bestDist = d; nearest = bars[i]; }
      if (bars[i].time > bucket + stepSec * 4) break;
    }
    if (!nearest || bestDist > Math.max(stepSec * 6, 4 * H1_SEC)) {
      return { ok: true, bars, scale: 1, basisPct: null };
    }
    const mid = (nearest.high + nearest.low) / 2 || nearest.close;
    const factors = [1, 1000, 0.001, 1e6, 1e-6, 100, 0.01, 10, 0.1];
    let bestFactor = 1;
    let bestErr = Infinity;
    for (const f of factors) {
      const err = Math.abs(mid * f - ref) / ref;
      if (err < bestErr) { bestErr = err; bestFactor = f; }
    }
    const scaled = scaleBars(bars, bestFactor);
    const sBar = {
      open: nearest.open * bestFactor,
      high: nearest.high * bestFactor,
      low: nearest.low * bestFactor,
      close: nearest.close * bestFactor,
    };
    const inRange = ref >= sBar.low * 0.992 && ref <= sBar.high * 1.008;
    const basisPct = inRange ? 0 : ((sBar.close - ref) / ref) * 100;
    return {
      ok: bestErr <= 0.35,
      bars: scaled,
      scale: bestFactor,
      basisPct: +basisPct.toFixed(3),
      absErrPct: +(bestErr * 100).toFixed(2),
    };
  }

  function hasWindowCoverage(bars, win) {
    if (!Array.isArray(bars) || bars.length < 10) return false;
    const step = win.stepSec;
    const first = bars[0].time;
    const last = bars[bars.length - 1].time;
    const coversOpen = first <= win.openBucket + step * 2;
    const coversClose = last >= win.closeBucket - step * 2;
    const coversStart = first <= win.loSec + step * 16;
    const coversEnd = last >= win.hiSec - step * 16;
    return coversOpen && coversClose && (coversStart || coversEnd || bars.length >= Math.min(80, win.expectedBars * 0.6));
  }

  async function mapPool(items, concurrency, fn) {
    const results = new Array(items.length);
    let idx = 0;
    async function worker() {
      while (idx < items.length) {
        const cur = idx++;
        results[cur] = await fn(items[cur], cur);
      }
    }
    const workers = [];
    for (let i = 0; i < Math.min(concurrency, items.length); i++) workers.push(worker());
    await Promise.all(workers);
    return results;
  }

  async function fetchBinanceRest(baseUrl, pair, interval, loSec, hiSec, stepSec, fetchFn, signal) {
    const maxPages = Math.min(12, Math.ceil((hiSec - loSec) / (stepSec * 1000)) + 2);
    const endInclMs = (hiSec - stepSec) * 1000;
    const raw = [];
    let cursorMs = loSec * 1000;
    for (let page = 0; page < maxPages && cursorMs <= endInclMs; page++) {
      const url = `${baseUrl}?symbol=${encodeURIComponent(pair)}&interval=${interval}&startTime=${cursorMs}&endTime=${endInclMs}&limit=1000`;
      const res = await fetchFn(url, signal ? { signal } : undefined);
      if (!res.ok) {
        if (res.status === 451 || res.status === 403) return { bars: [], blocked: true, status: res.status };
        return { bars: parseOhlcvRows(raw, stepSec).filter(b => b.time >= loSec && b.time < hiSec), blocked: false, status: res.status };
      }
      const chunk = await res.json();
      if (!Array.isArray(chunk) || !chunk.length) break;
      raw.push(...chunk);
      const lastMs = Number(chunk[chunk.length - 1][0]);
      if (!Number.isFinite(lastMs) || lastMs <= cursorMs || chunk.length < 1000) break;
      cursorMs = lastMs + stepSec * 1000;
    }
    return { bars: parseOhlcvRows(raw, stepSec).filter(b => b.time >= loSec && b.time < hiSec), blocked: false, status: 200 };
  }

  async function fetchOkxCandles(instId, tf, loSec, hiSec, stepSec, fetchFn, opts = {}) {
    const okxBar = OKX_BAR[tf] || '15m';
    const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
    const maxPages = Math.min(48, Math.ceil((hiSec - loSec) / (stepSec * 100)) + 3);
    const raw = [];
    let afterMs = hiSec * 1000;
    const minMs = loSec * 1000;

    // 近期 48 小时内优先用 /candles 补齐尚未落入 history-candles 的最新 K 线
    if (hiSec >= nowSec - 48 * H1_SEC) {
      let recentAfter = hiSec * 1000;
      for (let p = 0; p < 4 && recentAfter > minMs; p++) {
        const url = `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${okxBar}&after=${recentAfter}&limit=300`;
        const res = await fetchFn(url, opts.signal ? { signal: opts.signal } : undefined);
        if (!res.ok) break;
        const json = await res.json();
        const chunk = Array.isArray(json?.data) ? json.data : [];
        if (!chunk.length) break;
        raw.push(...chunk);
        const oldestMs = Number(chunk[chunk.length - 1][0]);
        if (!Number.isFinite(oldestMs) || oldestMs >= recentAfter) break;
        recentAfter = oldestMs;
        afterMs = Math.min(afterMs, oldestMs);
        if (oldestMs <= minMs) break;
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
    return parseOhlcvRows(raw, stepSec).filter(b => b.time >= loSec && b.time < hiSec);
  }

  async function fetchBinanceUmArchive(pair, tf, loSec, hiSec, stepSec, fetchFn, opts = {}) {
    const interval = TF_INTERVAL[tf];
    const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
    const curYm = ymdUtc(nowSec).slice(0, 7);
    const firstDay = dayOpenOf(loSec);
    const lastDay = dayOpenOf(Math.max(loSec, Math.min(hiSec - stepSec, nowSec - 12 * H1_SEC)));
    if (lastDay < firstDay) return [];
    const base = 'https://data.binance.vision/data/futures/um';

    const fetchZip = async url => {
      const res = await fetchFn(url, opts.signal ? { signal: opts.signal } : undefined);
      if (!res.ok) return null;
      const txt = await unzipFirstText(await res.arrayBuffer());
      return parseCsvKlines(txt, stepSec);
    };

    const byMonth = new Map();
    for (let d = firstDay; d <= lastDay; d += DAY_SEC) {
      const ym = ymdUtc(d).slice(0, 7);
      if (!byMonth.has(ym)) byMonth.set(ym, []);
      byMonth.get(ym).push(d);
    }

    const all = [];
    const dailyFallbackDays = [];

    // 已完成月份全部优先拉单个月归档（4H / 1H / 15m 均极快），当月或失败月份再并发拉日归档
    await mapPool([...byMonth.entries()], 4, async ([ym, days]) => {
      if (ym < curYm) {
        try {
          const mBars = await fetchZip(`${base}/monthly/klines/${pair}/${interval}/${pair}-${interval}-${ym}.zip`);
          if (Array.isArray(mBars) && mBars.length) { all.push(...mBars); return; }
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
        }
      }
      dailyFallbackDays.push(...days);
    });

    if (dailyFallbackDays.length) {
      const dayResults = await mapPool(dailyFallbackDays, 6, async d => {
        try {
          return await fetchZip(`${base}/daily/klines/${pair}/${interval}/${pair}-${interval}-${ymdUtc(d)}.zip`);
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
          return null;
        }
      });
      for (const r of dayResults) if (Array.isArray(r)) all.push(...r);
    }

    return mergeBars([], all).filter(b => b.time >= loSec && b.time < hiSec);
  }

  let _fapiBlocked = false;

  async function fetchOneTimeframe(trade, tf, win, routes, opts = {}) {
    const fetchFn = opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    if (!fetchFn) throw new Error('当前环境不支持网络请求');
    const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
    const interval = TF_INTERVAL[tf];
    const tried = [];
    let best = null;

    const tryCandidate = (bars, route, srcTag) => {
      if (!Array.isArray(bars) || !bars.length) return null;
      const scaled = scaleBars(bars, route.scale);
      const aligned = alignBarsToRef(scaled, trade.openPx, win.openBucket, win.stepSec);
      const covered = hasWindowCoverage(aligned.bars, win);
      const candidate = {
        bars: aligned.bars,
        source: srcTag || route.label,
        scale: route.scale * aligned.scale,
        basisPct: aligned.basisPct,
        absErrPct: aligned.absErrPct,
        okPrice: aligned.ok,
        covered,
      };
      if (aligned.ok && covered) return candidate;
      if (!best || (candidate.okPrice && !best.okPrice) || (candidate.okPrice === best.okPrice && candidate.bars.length > best.bars.length)) {
        best = candidate;
      }
      return null;
    };

    for (const route of routes) {
      if (opts.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      try {
        if (route.kind === 'okx') {
          const bars = await fetchOkxCandles(route.instId, tf, win.loSec, win.hiSec, win.stepSec, fetchFn, opts);
          tried.push(`${route.label}(${bars.length}根)`);
          const hit = tryCandidate(bars, route);
          if (hit) return { ...hit, tried };
        } else if (route.kind === 'binance-um-archive') {
          let bars = await fetchBinanceUmArchive(route.pair, tf, win.loSec, win.hiSec, win.stepSec, fetchFn, opts);
          // 若窗口右端落入 T-40h 未归档区，自动用 FAPI / OKX 拼接尾段
          if (win.hiSec > nowSec - ARCHIVE_LAG_SEC) {
            const tailLo = bars.length ? Math.max(win.loSec, bars[bars.length - 1].time + win.stepSec) : Math.max(win.loSec, nowSec - 72 * H1_SEC);
            if (tailLo < win.hiSec) {
              let tail = [];
              if (!_fapiBlocked) {
                const fr = await fetchBinanceRest('https://fapi.binance.com/fapi/v1/klines', route.pair, interval, tailLo, win.hiSec, win.stepSec, fetchFn, opts.signal);
                if (fr.blocked) _fapiBlocked = true;
                else tail = fr.bars;
              }
              if (!tail.length) {
                const okxRoute = routes.find(r => r.kind === 'okx');
                if (okxRoute) {
                  const ob = await fetchOkxCandles(okxRoute.instId, tf, tailLo, win.hiSec, win.stepSec, fetchFn, opts);
                  tail = scaleBars(ob, okxRoute.scale / (route.scale || 1));
                }
              }
              if (tail.length) bars = mergeBars(bars, tail);
            }
          }
          tried.push(`${route.label}(${bars.length}根)`);
          const hit = tryCandidate(bars, route);
          if (hit) return { ...hit, tried };
        } else if (route.kind === 'binance-spot') {
          const r = await fetchBinanceRest('https://data-api.binance.vision/api/v3/klines', route.pair, interval, win.loSec, win.hiSec, win.stepSec, fetchFn, opts.signal);
          tried.push(`${route.label}(${r.bars.length}根)`);
          const hit = tryCandidate(r.bars, route);
          if (hit) return { ...hit, tried };
        } else if (route.kind === 'binance-fapi') {
          if (_fapiBlocked) { tried.push(`${route.label}(已跳过451)`); continue; }
          const r = await fetchBinanceRest('https://fapi.binance.com/fapi/v1/klines', route.pair, interval, win.loSec, win.hiSec, win.stepSec, fetchFn, opts.signal);
          if (r.blocked) _fapiBlocked = true;
          tried.push(`${route.label}(${r.blocked ? '451受限' : r.bars.length + '根'})`);
          const hit = tryCandidate(r.bars, route);
          if (hit) return { ...hit, tried };
        }
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        tried.push(`${route.label}(失败)`);
      }
    }

    if (best && best.bars.length) return { ...best, tried };
    return { bars: [], source: '', scale: 1, basisPct: null, absErrPct: null, okPrice: false, covered: false, tried };
  }

  function fmtNumShort(px) {
    const n = Number(px);
    if (!Number.isFinite(n)) return '—';
    const d = calcPrecision(n);
    return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function isSameExchangeSource(tradeEx, source) {
    const src = String(source || '').toLowerCase();
    if (!src || src.includes('本地csv')) return true;
    if (tradeEx === 'binance') return src.includes('binance');
    if (tradeEx === 'okx') return src.includes('okx');
    return false;
  }

  function analyzeEntryPriceDrift(trade, bars, stepSec = M15_SEC, source = '') {
    if (!trade || !Number.isFinite(trade.openPx) || trade.openPx <= 0 || !Array.isArray(bars) || !bars.length) {
      return null;
    }
    const openSec = Math.min(trade.openSec, trade.closeSec);
    const closeSec = Math.max(trade.openSec, trade.closeSec);
    const openBucket = Math.floor(openSec / stepSec) * stepSec;
    const closeBucket = Math.floor(closeSec / stepSec) * stepSec;

    let openBar = null;
    let bestDist = Infinity;
    for (let i = 0; i < bars.length; i++) {
      const d = Math.abs(bars[i].time - openBucket);
      if (d < bestDist) { bestDist = d; openBar = bars[i]; }
      if (bars[i].time > openBucket + stepSec * 2) break;
    }
    if (!openBar || bestDist > stepSec) return null;

    const sameExchange = isSameExchangeSource(trade.ex, source);
    let holdMinLow = openBar.low;
    let holdMaxHigh = openBar.high;
    let holdBarCount = 0;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (b.time < openBucket) continue;
      if (b.time > closeBucket) break;
      if (b.low < holdMinLow) holdMinLow = b.low;
      if (b.high > holdMaxHigh) holdMaxHigh = b.high;
      holdBarCount++;
    }

    const openPx = trade.openPx;
    const legs = Array.isArray(trade.legs) ? trade.legs : [];
    const openLegs = legs.filter(l => l.act === 'open' && Number.isFinite(l.px));
    const openLegsCount = openLegs.reduce((s, l) => s + (l.n || 1), 0);
    const firstOpenLeg = openLegs.length && Math.abs(openLegs[0].sec - openSec) <= Math.max(300, stepSec)
      ? openLegs[0]
      : null;
    const firstLegPx = firstOpenLeg ? firstOpenLeg.px : null;
    const firstLegInFirstBar = firstLegPx != null
      ? (firstLegPx >= openBar.low * 0.999 && firstLegPx <= openBar.high * 1.001)
      : false;

    const inFirstBar = openPx >= openBar.low * 0.9995 && openPx <= openBar.high * 1.0005;
    if (inFirstBar) {
      return {
        kind: 'exact',
        isDrifted: false,
        isWeightedAvg: false,
        sameExchange,
        openBar: { time: openBar.time, low: openBar.low, high: openBar.high },
        holdRange: { low: holdMinLow, high: holdMaxHigh, bars: holdBarCount },
        gapPct: 0,
        firstLegPx,
        openLegsCount,
        label: null,
        summary: null,
      };
    }

    const edgePx = openPx < openBar.low ? openBar.low : openBar.high;
    const gapPct = +(((openPx - edgePx) / edgePx) * 100).toFixed(2);
    const inHoldRange = holdBarCount >= 2 && openPx >= holdMinLow * 0.998 && openPx <= holdMaxHigh * 1.002;

    if ((inHoldRange && sameExchange) || (firstLegInFirstBar && openLegsCount > 1)) {
      const isLong = trade.side === 1;
      const isDca = isLong ? (openPx < openBar.low) : (openPx > openBar.high);
      const kind = isDca ? 'dca_down' : 'pyramid_up';
      const dirWord = isDca
        ? (isLong ? '浮亏补仓摊低均价' : '浮亏补仓拉高均价')
        : (isLong ? '浮盈加仓/滚仓抬高均价' : '浮盈加仓/滚仓压低均价');
      const label = firstLegPx != null
        ? (isDca ? '多腿补仓均价' : '多腿滚仓均价')
        : (isDca ? '汇总均价·浮亏补仓' : '汇总均价·浮盈加仓');
      const cmpWord = gapPct > 0 ? `高于首柱上沿 +${gapPct}%` : `低于首柱下沿 ${Math.abs(gapPct)}%`;
      const summary = firstLegPx != null
        ? `首开成交价 ${fmtNumShort(firstLegPx)}（落于首根K线内），因盘中共 ${openLegsCount} 笔开/加仓，全仓加权均价移至 ${fmtNumShort(openPx)}（${dirWord}）；蓝线标注为全仓开仓均价`
        : `首开柱区间 ${fmtNumShort(openBar.low)} ~ ${fmtNumShort(openBar.high)}，记录开仓均价 ${fmtNumShort(openPx)}（${cmpWord}），但完全落于持仓区间 [${fmtNumShort(holdMinLow)} ~ ${fmtNumShort(holdMaxHigh)}] 内 — 属交易所「首次开仓时间 + 全仓加权均价」口径，盘中大概率存在${dirWord}`;

      return {
        kind,
        isDrifted: true,
        isWeightedAvg: true,
        sameExchange,
        openBar: { time: openBar.time, low: openBar.low, high: openBar.high },
        holdRange: { low: holdMinLow, high: holdMaxHigh, bars: holdBarCount },
        gapPct,
        firstLegPx,
        openLegsCount,
        label,
        summary,
      };
    }

    const kind = !sameExchange ? 'cross_exchange_basis' : 'out_of_hold_range';
    const label = !sameExchange ? '异所替代源/基差' : '开仓价偏离持仓区间';
    const summary = !sameExchange
      ? `当前行情来自 ${source || '异所'}，记录开仓价 ${fmtNumShort(openPx)} 与首开柱存在 ${gapPct > 0 ? '+' : ''}${gapPct}% 价差（可能为异所替代源或现货/合约基差）`
      : `记录开仓价 ${fmtNumShort(openPx)} 偏离持仓期间 K 线极值 [${fmtNumShort(holdMinLow)} ~ ${fmtNumShort(holdMaxHigh)}]（${gapPct > 0 ? '+' : ''}${gapPct}%），请核实合约换算或原始记录`;

    return {
      kind,
      isDrifted: true,
      isWeightedAvg: false,
      sameExchange,
      openBar: { time: openBar.time, low: openBar.low, high: openBar.high },
      holdRange: { low: holdMinLow, high: holdMaxHigh, bars: holdBarCount },
      gapPct,
      firstLegPx,
      openLegsCount,
      label,
      summary,
    };
  }

  async function fetchTradeTriTfKlines(trade, opts = {}) {
    const plan = computeTradeWindows(trade, opts);
    const routes = buildSymbolRoutes(trade);
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
    onProgress({ stage: 'fetching', message: `并行拉取 ${trade.sym} 4H / 1H / 15m K 线…` });

    const [r4h, r1h, r15m] = await Promise.all([
      fetchOneTimeframe(trade, '4H', plan.windows['4H'], routes, opts),
      fetchOneTimeframe(trade, '1H', plan.windows['1H'], routes, opts),
      fetchOneTimeframe(trade, '15m', plan.windows['15m'], routes, opts),
    ]);

    const totalBars = r4h.bars.length + r1h.bars.length + r15m.bars.length;
    if (totalBars === 0) {
      const triedSummary = (r15m.tried || r1h.tried || r4h.tried || []).slice(0, 6).join(' · ');
      throw new Error(`无法拉取 ${trade.sym} 该时段公开历史 K 线（可能已下架或无历史归档）。已尝试：${triedSummary || '无可用路由'}`);
    }

    const warnings = [];
    const infos = [];
    if (plan.inverted) warnings.push('原始记录存在时间倒挂（平仓时间早于开仓时间），已按最早/最晚时间对齐窗口');
    if (plan.isOpen) warnings.push('当前持仓尚未平仓，平仓后 K 线截断至当前最新已收盘柱');
    if (plan.windows['15m'].postCapped) warnings.push(`平仓距当前较近，15m 平仓后仅可用 ${plan.windows['15m'].postAvailBars} 根`);
    if (!r15m.bars.length) warnings.push('15m 历史缺失，仅可用 1H / 4H 步进回放');
    if (!r1h.bars.length && r15m.bars.length) warnings.push('1H 原始流缺失，将由 15m 聚合补齐');
    if (!r4h.bars.length && (r1h.bars.length || r15m.bars.length)) warnings.push('4H 原始流缺失，将由小周期聚合补齐');
    const primaryRes = r15m.bars.length ? r15m : (r1h.bars.length ? r1h : r4h);
    const primaryStep = r15m.bars.length ? M15_SEC : (r1h.bars.length ? H1_SEC : H4_SEC);
    const entryDrift = analyzeEntryPriceDrift(trade, primaryRes.bars, primaryStep, primaryRes.source);

    if (entryDrift?.isWeightedAvg && entryDrift.summary) {
      infos.push(entryDrift.summary);
    } else if (primaryRes.basisPct != null && Math.abs(primaryRes.basisPct) > 2) {
      warnings.push(entryDrift?.summary || `开仓价与拉取行情存在 ${primaryRes.basisPct > 0 ? '+' : ''}${primaryRes.basisPct}% 价差（可能为异所替代源或合约基差）`);
    }
    if (!primaryRes.okPrice && primaryRes.absErrPct != null && !entryDrift?.isWeightedAvg) {
      warnings.push(`⚠ 行情价格与记录开仓价偏差较大 (${primaryRes.absErrPct}%)，请核实该币是否经历更名/缩股`);
    }

    return {
      tradeId: trade.id,
      sym: trade.sym,
      plan,
      bars15m: r15m.bars,
      bars1h: r1h.bars,
      bars4h: r4h.bars,
      sources: { '4H': r4h.source, '1H': r1h.source, '15m': r15m.source },
      basisPct: primaryRes.basisPct,
      entryDrift,
      infos,
      warnings,
      fetchedAt: Date.now(),
    };
  }

  // ==================== 4. 严格因果三周期回放帧（零未来函数） ====================
  function aggregateSubBars(subBars, subStepSec, bucketSec, cursorEndSec) {
    if (!Array.isArray(subBars) || !subBars.length) return [];
    const out = [];
    let cur = null;
    for (let i = 0; i < subBars.length; i++) {
      const b = subBars[i];
      if (b.time + subStepSec > cursorEndSec) break;
      const bk = Math.floor(b.time / bucketSec) * bucketSec;
      if (!cur || cur.time !== bk) {
        if (cur) out.push(cur);
        cur = {
          time: bk, open: b.open, high: b.high, low: b.low, close: b.close,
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

  function foldTailIntoBuckets(tailItems, bucketSec, cursorEndSec) {
    const out = [];
    let cur = null;
    for (let i = 0; i < tailItems.length; i++) {
      const b = tailItems[i];
      if (b.time + b.stepSec > cursorEndSec) break;
      const bk = Math.floor(b.time / bucketSec) * bucketSec;
      if (!cur || cur.time !== bk) {
        if (cur) out.push(cur);
        cur = {
          time: bk, open: b.open, high: b.high, low: b.low, close: b.close,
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

  function buildTriTfFrame(bundle, cursorEndSec) {
    if (!bundle) return { bars15m: [], bars1h: [], bars4h: [], lastPrice: null, lastTime: null };
    const cEnd = Number(cursorEndSec);

    // 1) 15m: 仅暴露已收盘 15m (time + 900 <= cursorEndSec)
    const vis15m = [];
    if (Array.isArray(bundle.bars15m)) {
      for (let i = 0; i < bundle.bars15m.length; i++) {
        const b = bundle.bars15m[i];
        if (b.time + M15_SEC > cEnd) break;
        vis15m.push({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume || 0, forming: false });
      }
    }

    // 2) 1H: 已收盘 1H (time + 3600 <= cEnd) + 尾段/当前未收盘 1H 桶由 vis15m 动态聚合
    let vis1h = [];
    if (Array.isArray(bundle.bars1h) && bundle.bars1h.length) {
      for (let i = 0; i < bundle.bars1h.length; i++) {
        const b = bundle.bars1h[i];
        if (b.time + H1_SEC > cEnd) break;
        vis1h.push({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume || 0, forming: false });
      }
      if (vis15m.length) {
        const lastClosed1hEnd = vis1h.length ? vis1h[vis1h.length - 1].time + H1_SEC : -Infinity;
        const tail15 = [];
        for (let i = 0; i < vis15m.length; i++) {
          if (vis15m[i].time >= lastClosed1hEnd) tail15.push(vis15m[i]);
        }
        if (tail15.length) vis1h = vis1h.concat(aggregateSubBars(tail15, M15_SEC, H1_SEC, cEnd));
      }
    } else if (vis15m.length) {
      vis1h = aggregateSubBars(vis15m, M15_SEC, H1_SEC, cEnd);
    }

    // 3) 4H: 已收盘 4H (time + 14400 <= cEnd) + 尾段/当前未收盘 4H 桶由已收盘 1H + vis15m 动态聚合
    let vis4h = [];
    const closed1hOnly = vis1h.filter(b => !b.forming);
    if (Array.isArray(bundle.bars4h) && bundle.bars4h.length) {
      for (let i = 0; i < bundle.bars4h.length; i++) {
        const b = bundle.bars4h[i];
        if (b.time + H4_SEC > cEnd) break;
        vis4h.push({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume || 0, forming: false });
      }
      const lastClosed4hEnd = vis4h.length ? vis4h[vis4h.length - 1].time + H4_SEC : -Infinity;
      const tailItems = [];
      let coveredEnd = lastClosed4hEnd;
      for (let i = 0; i < closed1hOnly.length; i++) {
        const b = closed1hOnly[i];
        if (b.time < coveredEnd) continue;
        tailItems.push({ ...b, stepSec: H1_SEC });
        coveredEnd = b.time + H1_SEC;
      }
      for (let i = 0; i < vis15m.length; i++) {
        const b = vis15m[i];
        if (b.time < coveredEnd) continue;
        tailItems.push({ ...b, stepSec: M15_SEC });
        coveredEnd = b.time + M15_SEC;
      }
      if (tailItems.length) vis4h = vis4h.concat(foldTailIntoBuckets(tailItems, H4_SEC, cEnd));
    } else if (closed1hOnly.length || vis15m.length) {
      vis4h = vis15m.length
        ? aggregateSubBars(vis15m, M15_SEC, H4_SEC, cEnd)
        : aggregateSubBars(closed1hOnly, H1_SEC, H4_SEC, cEnd);
    }

    const latest = vis15m.length ? vis15m[vis15m.length - 1]
      : vis1h.length ? vis1h[vis1h.length - 1]
      : vis4h.length ? vis4h[vis4h.length - 1]
      : null;

    return {
      bars15m: vis15m,
      bars1h: vis1h,
      bars4h: vis4h,
      lastPrice: latest ? latest.close : null,
      lastTime: latest ? latest.time : null,
    };
  }

  function computeSma(bars, period) {
    const out = [];
    if (!Array.isArray(bars) || period <= 0) return out;
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      sum += bars[i].close;
      if (i >= period) sum -= bars[i - period].close;
      if (i >= period - 1) out.push({ time: bars[i].time, value: sum / period });
    }
    return out;
  }

  function computeMacd(bars, fast = 12, slow = 26, signal = 9) {
    const diff = [], dea = [], hist = [];
    if (!Array.isArray(bars) || !bars.length) return { diff, dea, hist };
    const kF = 2 / (fast + 1), kS = 2 / (slow + 1), kSig = 2 / (signal + 1);
    let emaF = bars[0].close, emaS = bars[0].close, emaSig = 0;
    for (let i = 0; i < bars.length; i++) {
      const c = bars[i].close;
      if (i > 0) {
        emaF = c * kF + emaF * (1 - kF);
        emaS = c * kS + emaS * (1 - kS);
      }
      const d = emaF - emaS;
      emaSig = i === 0 ? d : d * kSig + emaSig * (1 - kSig);
      const h = (d - emaSig) * 2;
      diff.push({ time: bars[i].time, value: d });
      dea.push({ time: bars[i].time, value: emaSig });
      hist.push({ time: bars[i].time, value: h });
    }
    return { diff, dea, hist };
  }

  function computeAtr(bars, period = 14) {
    if (!Array.isArray(bars) || bars.length < 2) return null;
    const trs = [];
    for (let i = 1; i < bars.length; i++) {
      const b = bars[i], prev = bars[i - 1];
      const tr = Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close));
      trs.push(tr);
    }
    const slice = trs.slice(-period);
    if (!slice.length) return null;
    return slice.reduce((a, x) => a + x, 0) / slice.length;
  }

  function computeLiveState(trade, frame, cursorEndSec, blindMode = false) {
    const openSec = Math.min(trade.openSec, trade.closeSec);
    const closeSec = Math.max(trade.openSec, trade.closeSec);
    const openBucket = Math.floor(openSec / M15_SEC) * M15_SEC;
    const closeBucket = Math.floor(closeSec / M15_SEC) * M15_SEC;
    const revealedOpen = cursorEndSec >= openBucket + M15_SEC;
    const revealedClose = !trade.isOpen && cursorEndSec >= closeBucket + M15_SEC;
    const phase = !revealedOpen ? 'pre' : (revealedClose ? 'post' : 'holding');
    const barFromOpen = Math.floor((cursorEndSec - (openBucket + M15_SEC)) / M15_SEC);
    const barFromClose = Math.floor((cursorEndSec - (closeBucket + M15_SEC)) / M15_SEC);
    const revealedLegs = (trade.legs || []).filter(l => l.sec <= cursorEndSec);

    const markPx = frame?.lastPrice;
    const openPx = trade.openPx;
    let movePct = null, estRoiPct = null, estPnlU = null;
    if (Number.isFinite(markPx) && Number.isFinite(openPx) && openPx > 0 && revealedOpen) {
      const refExit = (revealedClose && !blindMode && Number.isFinite(trade.closePx)) ? trade.closePx : markPx;
      movePct = trade.side * ((refExit - openPx) / openPx) * 100;
      if (Number.isFinite(trade.lev) && trade.lev > 0) estRoiPct = movePct * trade.lev;
      const notional = trade.notional || (Number.isFinite(trade.margin) && Number.isFinite(trade.lev) ? trade.margin * trade.lev : null);
      if (Number.isFinite(notional) && notional > 0) estPnlU = notional * (movePct / 100);
    }
    return {
      phase,
      revealedOpen,
      revealedClose,
      barFromOpen,
      barFromClose,
      revealedLegs,
      markPx,
      movePct,
      estRoiPct,
      estPnlU,
    };
  }

  // ==================== 5. 8 项自动量化病理计算 ====================
  function computePreContext(bars, openSec, openPx, stepSec) {
    if (!Array.isArray(bars) || !bars.length || !Number.isFinite(openPx) || openPx <= 0) return null;
    const openBucket = Math.floor(openSec / stepSec) * stepSec;
    const pre = bars.filter(b => b.time <= openBucket);
    if (pre.length < 5) return null;
    const win = pre.slice(-200);
    let hi = -Infinity, lo = Infinity;
    for (let i = 0; i < win.length; i++) {
      if (win[i].high > hi) hi = win[i].high;
      if (win[i].low < lo) lo = win[i].low;
    }
    const posPct = hi > lo ? ((openPx - lo) / (hi - lo)) * 100 : 50;
    const maDev = {};
    for (const p of [20, 60, 120]) {
      if (pre.length >= p) {
        let sum = 0;
        for (let i = pre.length - p; i < pre.length; i++) sum += pre[i].close;
        const ma = sum / p;
        maDev[p] = ma > 0 ? +(((openPx - ma) / ma) * 100).toFixed(2) : null;
      } else {
        maDev[p] = null;
      }
    }
    const atr = computeAtr(pre, 14);
    return {
      barsCount: win.length,
      posPct: +posPct.toFixed(1),
      maDev,
      atr14Pct: atr != null ? +((atr / openPx) * 100).toFixed(2) : null,
    };
  }

  function computeTradePathology(trade, bundle) {
    if (!trade || !bundle) return null;
    const baseBars = bundle.bars15m?.length ? bundle.bars15m : (bundle.bars1h?.length ? bundle.bars1h : bundle.bars4h);
    const stepSec = bundle.bars15m?.length ? M15_SEC : (bundle.bars1h?.length ? H1_SEC : H4_SEC);
    if (!Array.isArray(baseBars) || !baseBars.length) return null;

    const openSec = Math.min(trade.openSec, trade.closeSec);
    const closeSec = Math.max(trade.openSec, trade.closeSec);
    const openBucket = Math.floor(openSec / stepSec) * stepSec;
    const closeBucket = Math.floor(closeSec / stepSec) * stepSec;
    const openPx = trade.openPx || baseBars.find(b => b.time >= openBucket)?.open;
    const closePx = trade.closePx || baseBars.find(b => b.time >= closeBucket)?.close;
    if (!Number.isFinite(openPx) || openPx <= 0) return null;

    // 1) 持仓期间 MAE / MFE
    const holdBars = baseBars.filter(b => b.time >= openBucket && b.time <= closeBucket);
    let maxHi = openPx, minLo = openPx;
    for (let i = 0; i < holdBars.length; i++) {
      if (holdBars[i].high > maxHi) maxHi = holdBars[i].high;
      if (holdBars[i].low < minLo) minLo = holdBars[i].low;
    }
    if (Number.isFinite(closePx)) {
      if (closePx > maxHi) maxHi = closePx;
      if (closePx < minLo) minLo = closePx;
    }
    const isLong = trade.side === 1;
    const mfePct = Math.max(0, isLong ? ((maxHi - openPx) / openPx) * 100 : ((openPx - minLo) / openPx) * 100);
    const maePct = Math.min(0, isLong ? ((minLo - openPx) / openPx) * 100 : ((openPx - maxHi) / openPx) * 100);
    const realizedMovePct = Number.isFinite(closePx)
      ? (isLong ? ((closePx - openPx) / openPx) * 100 : ((openPx - closePx) / openPx) * 100)
      : null;
    const lev = Number.isFinite(trade.lev) && trade.lev > 0 ? trade.lev : null;
    const notional = trade.notional || (Number.isFinite(trade.margin) && lev ? trade.margin * lev : null);
    const mfeRoi = lev ? +(mfePct * lev).toFixed(1) : null;
    const maeRoi = lev ? +(maePct * lev).toFixed(1) : null;
    const mfeU = notional ? +(notional * mfePct / 100).toFixed(2) : null;
    const maeU = notional ? +(notional * maePct / 100).toFixed(2) : null;
    const givebackPct = (mfePct > 0.05 && realizedMovePct != null)
      ? +Math.max(0, ((mfePct - realizedMovePct) / mfePct) * 100).toFixed(1)
      : null;

    // 2) 精确 R 倍数（若有初始止损）
    let riskPct = null, realizedR = null, mfeR = null, maeR = null;
    if (Number.isFinite(trade.initStop) && trade.initStop > 0) {
      const validStop = isLong ? trade.initStop < openPx : trade.initStop > openPx;
      if (validStop) {
        riskPct = (Math.abs(openPx - trade.initStop) / openPx) * 100;
        if (riskPct > 0.001) {
          realizedR = realizedMovePct != null ? +(realizedMovePct / riskPct).toFixed(2) : null;
          mfeR = +(mfePct / riskPct).toFixed(2);
          maeR = +(maePct / riskPct).toFixed(2);
        }
      }
    }

    // 3) 平仓后走势追踪 (+20 / +60 / +200 根 15m)
    const postBars = trade.isOpen ? [] : baseBars.filter(b => b.time > closeBucket);
    const postHorizons = {};
    const refExitPx = Number.isFinite(closePx) && closePx > 0 ? closePx : openPx;
    for (const n of [20, 60, 200]) {
      const sl = postBars.slice(0, n);
      if (!sl.length) { postHorizons[n] = null; continue; }
      let pHi = -Infinity, pLo = Infinity;
      for (let i = 0; i < sl.length; i++) {
        if (sl[i].high > pHi) pHi = sl[i].high;
        if (sl[i].low < pLo) pLo = sl[i].low;
      }
      const endC = sl[sl.length - 1].close;
      const favPct = Math.max(0, isLong ? ((pHi - refExitPx) / refExitPx) * 100 : ((refExitPx - pLo) / refExitPx) * 100);
      const advPct = Math.min(0, isLong ? ((pLo - refExitPx) / refExitPx) * 100 : ((refExitPx - pHi) / refExitPx) * 100);
      const endPct = isLong ? ((endC - refExitPx) / refExitPx) * 100 : ((refExitPx - endC) / refExitPx) * 100;
      postHorizons[n] = {
        bars: sl.length,
        favPct: +favPct.toFixed(2),
        advPct: +advPct.toFixed(2),
        endPct: +endPct.toFixed(2),
      };
    }

    let postVerdict = null;
    const h60 = postHorizons[60] || postHorizons[20];
    if (h60) {
      const isLoss = (trade.pnl != null ? trade.pnl < 0 : (realizedMovePct != null && realizedMovePct < 0));
      if (isLoss && h60.favPct >= 1.5 && Math.abs(h60.advPct) < h60.favPct * 0.6) {
        postVerdict = { tone: 'warn', text: `⚠ 疑似扫损后反走 (+${h60.favPct}%)` };
      } else if (!isLoss && h60.favPct >= Math.max(2.0, Math.abs(h60.advPct) * 1.8)) {
        postVerdict = { tone: 'accent', text: `🚀 平仓后继续大走/卖飞 (+${h60.favPct}%)` };
      } else if (Math.abs(h60.advPct) >= Math.max(1.5, h60.favPct * 1.6)) {
        postVerdict = { tone: 'up', text: `🛡 平仓后反转/躲过回撤 (${h60.advPct}%)` };
      } else {
        postVerdict = { tone: 'muted', text: `⚖ 平仓后震荡消化 (${h60.endPct >= 0 ? '+' : ''}${h60.endPct}%)` };
      }
    }

    // 4) 开仓前 200 根位置与均线乖离上下文
    const preContext = {
      '15m': computePreContext(bundle.bars15m, openSec, openPx, M15_SEC),
      '1H': computePreContext(bundle.bars1h, openSec, openPx, H1_SEC),
      '4H': computePreContext(bundle.bars4h, openSec, openPx, H4_SEC),
    };

    const primarySrc = bundle.sources?.['15m'] || bundle.sources?.['1H'] || bundle.sources?.['4H'] || '';
    const entryDrift = analyzeEntryPriceDrift(trade, baseBars, stepSec, primarySrc);

    return {
      holdBarsCount: holdBars.length,
      openPx,
      closePx,
      realizedMovePct: realizedMovePct != null ? +realizedMovePct.toFixed(2) : null,
      mfePct: +mfePct.toFixed(2),
      maePct: +maePct.toFixed(2),
      mfeRoi,
      maeRoi,
      mfeU,
      maeU,
      givebackPct,
      riskPct: riskPct != null ? +riskPct.toFixed(2) : null,
      realizedR,
      mfeR,
      maeR,
      postHorizons,
      postVerdict,
      preContext,
      entryDrift,
    };
  }

  // ==================== 6. 浏览器/Node 通用 .xlsx / .csv / .json 解析器 ====================
  function colIndexFromRef(ref) {
    let idx = 0;
    for (let i = 0; i < ref.length; i++) {
      const code = ref.charCodeAt(i);
      if (code >= 65 && code <= 90) idx = idx * 26 + (code - 64);
      else if (code >= 97 && code <= 122) idx = idx * 26 + (code - 96);
      else break;
    }
    return Math.max(0, idx - 1);
  }

  function decodeXmlEntities(s) {
    return String(s || '')
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => { try { return String.fromCodePoint(parseInt(hex, 16)); } catch { return ''; } })
      .replace(/&#(\d+);/g, (_, dec) => { try { return String.fromCodePoint(parseInt(dec, 10)); } catch { return ''; } })
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  }

  // 轻量正则 XML 单元格解析（零 DOM 依赖，同时在 Node 与浏览器运行）
  function parseXlsxSheetXml(xmlText, sharedStrings, dateStyleSet) {
    const rows = [];
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRe.exec(xmlText)) !== null) {
      const rvals = [];
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm;
      while ((cm = cellRe.exec(rm[1])) !== null) {
        const attrs = cm[1];
        const inner = cm[2] || '';
        const refM = attrs.match(/\br="([^"]+)"/);
        const tM = attrs.match(/\bt="([^"]+)"/);
        const sM = attrs.match(/\bs="(\d+)"/);
        const idx = refM ? colIndexFromRef(refM[1]) : rvals.length;
        while (rvals.length < idx) rvals.push(null);
        if (!inner) { rvals.push(null); continue; }
        const t = tM ? tM[1] : null;
        const sIdx = sM ? Number(sM[1]) : null;
        let val = null;
        if (t === 's') {
          const vm = inner.match(/<v[^>]*>([\s\S]*?)<\/v>/);
          if (vm) val = sharedStrings[Number(vm[1])] ?? '';
        } else if (t === 'inlineStr') {
          const parts = [];
          const tmRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
          let tm;
          while ((tm = tmRe.exec(inner)) !== null) parts.push(decodeXmlEntities(tm[1]));
          val = parts.join('');
        } else {
          const vm = inner.match(/<v[^>]*>([\s\S]*?)<\/v>/);
          if (vm) {
            const raw = decodeXmlEntities(vm[1]);
            if (sIdx != null && dateStyleSet.has(sIdx) && /^\d+(\.\d+)?$/.test(raw)) {
              val = parseTimeSec(Number(raw), 8);
            } else {
              val = raw;
            }
          }
        }
        rvals.push(val);
      }
      if (rvals.length) rows.push(rvals);
    }
    return rows;
  }

  function parseCsvText(text) {
    const rows = [];
    const src = String(text || '').replace(/^\uFEFF/, '');
    let row = [], cell = '', inQ = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQ) {
        if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cell += ch;
      } else {
        if (ch === '"') inQ = true;
        else if (ch === ',') { row.push(cell.trim()); cell = ''; }
        else if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && src[i + 1] === '\n') i++;
          row.push(cell.trim());
          if (row.some(x => x !== '')) rows.push(row);
          row = []; cell = '';
        } else cell += ch;
      }
    }
    if (cell !== '' || row.length) {
      row.push(cell.trim());
      if (row.some(x => x !== '')) rows.push(row);
    }
    return rows;
  }

  function rowsToGenericTrades(rows, dsId, traderName, defaultEx = 'binance') {
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const hdr = rows[0].map(h => String(h || '').trim().toLowerCase());
    const findCol = pats => hdr.findIndex(h => pats.some(p => h.includes(p)));
    const cSym = findCol(['标的', '品种', '交易对', 'symbol', 'sym', 'instid']);
    const cSide = findCol(['方向', 'side', 'dir']);
    const cOpen = findCol(['开仓时间', 'open_time', 'opened', 'entry_time']);
    const cClose = findCol(['平仓时间', 'close_time', 'closed', 'exit_time']);
    if (cSym < 0 || cOpen < 0) return [];
    const cSeq = findCol(['序号', 'seq', '#']);
    const cLev = findCol(['杠杆', 'lev']);
    const cOpenPx = findCol(['开仓均价', '开仓价', 'entry_price', 'open_price', 'openpx']);
    const cClosePx = findCol(['平仓均价', '平仓价', 'exit_price', 'close_price', 'closepx']);
    const cQty = findCol(['数量', 'qty', 'size']);
    const cNotional = findCol(['名义价值', '持仓价值', 'notional']);
    const cMargin = findCol(['保证金', 'margin']);
    const cPnl = findCol(['已实现盈亏', '净盈亏', '收益_usdt', '盈亏', 'pnl']);
    const cRoi = findCol(['收益率', 'roi']);
    const cStop0 = findCol(['初始止损', 'init_stop', 'stop']);
    const cStop1 = findCol(['最终止损', 'final_stop']);
    const cReason = findCol(['平仓原因说明', '平仓原因', 'exit_reason']);
    const cCat = findCol(['资产类别', 'cat']);
    const cEx = findCol(['交易所', 'exchange']);
    const cConf = findCol(['平仓时间可信度']);
    const cComp = findCol(['逐腿完整度']);
    const cNote = findCol(['备注', 'note']);

    const out = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || !r[cSym]) continue;
      const openSec = parseTimeSec(r[cOpen], 8);
      if (!Number.isFinite(openSec)) continue;
      const closeSec = cClose >= 0 ? (parseTimeSec(r[cClose], 8) ?? openSec) : openSec;
      const seq = cSeq >= 0 ? (toNum(r[cSeq]) ?? i) : i;
      const exStr = cEx >= 0 && r[cEx] ? String(r[cEx]).toLowerCase() : defaultEx;
      const tr = normalizeTradeRecord({
        id: `${dsId}#${seq}`,
        ds: dsId,
        trader: traderName,
        seq,
        sym: String(r[cSym]).trim(),
        cat: cCat >= 0 && r[cCat] ? String(r[cCat]).trim() : '加密货币',
        ex: exStr.includes('okx') || String(r[cSym]).includes('-SWAP') ? 'okx' : 'binance',
        side: cSide >= 0 ? r[cSide] : 1,
        lev: cLev >= 0 ? r[cLev] : null,
        openSec,
        closeSec,
        openPx: cOpenPx >= 0 ? r[cOpenPx] : null,
        closePx: cClosePx >= 0 ? r[cClosePx] : null,
        qty: cQty >= 0 ? r[cQty] : null,
        notional: cNotional >= 0 ? r[cNotional] : null,
        margin: cMargin >= 0 ? r[cMargin] : null,
        pnl: cPnl >= 0 ? r[cPnl] : null,
        roi: cRoi >= 0 ? r[cRoi] : null,
        initStop: cStop0 >= 0 ? r[cStop0] : null,
        finalStop: cStop1 >= 0 ? r[cStop1] : null,
        exitReason: cReason >= 0 ? r[cReason] : null,
        closeConf: cConf >= 0 ? r[cConf] : null,
        legComp: cComp >= 0 ? r[cComp] : null,
        note: cNote >= 0 ? r[cNote] : null,
      });
      if (tr) out.push(tr);
    }
    return out;
  }

  async function parseXlsxWorkbook(arrayBuffer, fileName = 'imported.xlsx') {
    const entries = await unzipAllEntries(arrayBuffer);
    const dec = new TextDecoder('utf-8');

    // Shared strings
    const sst = [];
    if (entries.has('xl/sharedStrings.xml')) {
      const sXml = dec.decode(entries.get('xl/sharedStrings.xml'));
      const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
      let m;
      while ((m = siRe.exec(sXml)) !== null) {
        const parts = [];
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRe.exec(m[1])) !== null) parts.push(decodeXmlEntities(tm[1]));
        sst.push(parts.join(''));
      }
    }

    // Date styles
    const dateStyleSet = new Set();
    if (entries.has('xl/styles.xml')) {
      const stXml = dec.decode(entries.get('xl/styles.xml'));
      const numFmts = new Map();
      const nfRe = /<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g;
      let nm;
      while ((nm = nfRe.exec(stXml)) !== null) numFmts.set(Number(nm[1]), decodeXmlEntities(nm[2]).toLowerCase());
      const cellXfsM = stXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
      if (cellXfsM) {
        const xfRe = /<xf\b[^>]*>/g;
        let xm, idx = 0;
        while ((xm = xfRe.exec(cellXfsM[1])) !== null) {
          const idM = xm[0].match(/numFmtId="(\d+)"/);
          const nfid = idM ? Number(idM[1]) : 0;
          const fmt = numFmts.get(nfid) || '';
          if ([14, 15, 16, 17, 22].includes(nfid) || /yy|mm|dd|hh/.test(fmt)) dateStyleSet.add(idx);
          idx++;
        }
      }
    }

    // Workbook sheets + rels
    const wbXml = dec.decode(entries.get('xl/workbook.xml') || new Uint8Array());
    const relXml = dec.decode(entries.get('xl/_rels/workbook.xml.rels') || new Uint8Array());
    const relMap = new Map();
    const relRe = /<Relationship\b[^>]*>/g;
    let relm;
    while ((relm = relRe.exec(relXml)) !== null) {
      const idM = relm[0].match(/Id="([^"]+)"/);
      const tgtM = relm[0].match(/Target="([^"]+)"/);
      if (idM && tgtM) relMap.set(idM[1], tgtM[1]);
    }

    const sheets = new Map();
    const shRe = /<sheet\b[^>]*>/g;
    let shm;
    while ((shm = shRe.exec(wbXml)) !== null) {
      const nameM = shm[0].match(/name="([^"]+)"/);
      const ridM = shm[0].match(/r:id="([^"]+)"/);
      if (!nameM || !ridM) continue;
      const name = decodeXmlEntities(nameM[1]);
      const rawTgt = relMap.get(ridM[1]);
      if (!rawTgt) continue;
      const pathKey = ('xl/' + rawTgt.replace(/^\/+/, '')).replace(/^xl\/xl\//, 'xl/');
      if (!entries.has(pathKey)) continue;
      sheets.set(name, parseXlsxSheetXml(dec.decode(entries.get(pathKey)), sst, dateStyleSet));
    }

    // 匹配逐腿明细表（如 老恶魔_逐腿明细*）
    const legsByKey = new Map();
    for (const [sName, rows] of sheets.entries()) {
      if (!sName.includes('逐腿') || rows.length < 2) continue;
      const hdr = rows[0].map(x => String(x || ''));
      const cSeq = hdr.findIndex(h => h.includes('序号'));
      const cNo = hdr.findIndex(h => h.includes('腿号'));
      const cTs = hdr.findIndex(h => h.includes('时间'));
      const cAct = hdr.findIndex(h => h.includes('动作'));
      const cQty = hdr.findIndex(h => h.includes('数量'));
      const cPx = hdr.findIndex(h => h.includes('价格'));
      if (cSeq < 0 || cTs < 0) continue;
      for (let i = 1; i < rows.length; i++) {
        const r = rows[i];
        const seq = toNum(r[cSeq]);
        const sec = parseTimeSec(r[cTs], 8);
        if (seq == null || !Number.isFinite(sec)) continue;
        const key = `${sName.split('_')[0]}|${seq}`;
        if (!legsByKey.has(key)) legsByKey.set(key, []);
        const actTxt = String(r[cAct] || '');
        legsByKey.get(key).push({
          no: cNo >= 0 ? (toNum(r[cNo]) ?? 1) : legsByKey.get(key).length + 1,
          sec,
          act: actTxt.includes('平') || actTxt.includes('减') ? 'close' : 'open',
          actLabel: actTxt || '开仓/加仓',
          qty: cQty >= 0 ? toNum(r[cQty]) : null,
          px: cPx >= 0 ? toNum(r[cPx]) : null,
        });
      }
    }

    const datasets = [];
    const trades = [];
    const baseTag = fileName.replace(/\.[^.]+$/, '').slice(0, 24);
    let dsIdx = 0;

    for (const [sName, rows] of sheets.entries()) {
      if (sName.includes('总览') || sName.includes('说明') || sName.includes('逐腿') || sName.includes('当前持仓')) continue;
      const dsId = `imp_${dsIdx++}_${sName.slice(0, 12)}`;
      const trader = sName.includes('_') ? sName.split('_')[0] : baseTag;
      const list = rowsToGenericTrades(rows, dsId, trader, sName.includes('浪浪') || sName.includes('老恶魔') ? 'okx' : 'binance');
      if (!list.length) continue;
      for (const tr of list) {
        const lk = `${trader}|${tr.seq}`;
        if (legsByKey.has(lk)) {
          tr.legs = legsByKey.get(lk).slice().sort((a, b) => a.sec - b.sec || a.no - b.no);
        }
      }
      datasets.push({
        id: dsId,
        trader,
        label: sName.slice(0, 18),
        badge: String(list.length),
        exchange: list[0].ex,
        period: `${fmtBjt(Math.min(...list.map(x => x.openSec))).slice(0, 10)} ~ ${fmtBjt(Math.max(...list.map(x => x.closeSec))).slice(0, 10)}`,
        note: `从 ${fileName} / ${sName} 导入`,
        tradeCount: list.length,
        custom: true,
      });
      trades.push(...list);
    }

    if (!trades.length) throw new Error('未能从该 Excel 中识别出包含「标的 + 开仓时间」的交易明细工作表');
    return { datasets, trades };
  }

  async function parseUploadedFile(fileName, arrayBuffer) {
    const lower = String(fileName || '').toLowerCase();
    if (lower.endsWith('.xlsx')) {
      return await parseXlsxWorkbook(arrayBuffer, fileName);
    }
    const text = new TextDecoder('utf-8').decode(arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer));
    if (lower.endsWith('.json')) {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed?.datasets) && Array.isArray(parsed?.trades)) {
        return {
          datasets: parsed.datasets.map(d => ({ ...d, custom: true })),
          trades: parsed.trades.map(t => normalizeTradeRecord(t)).filter(Boolean),
        };
      }
      const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.trades) ? parsed.trades : []);
      const dsId = `imp_json_${Date.now()}`;
      const label = fileName.replace(/\.[^.]+$/, '').slice(0, 18);
      const list = arr.map((t, i) => normalizeTradeRecord({ ...t, ds: dsId, seq: t.seq ?? i + 1 }, { id: dsId, trader: label })).filter(Boolean);
      if (!list.length) throw new Error('JSON 中未找到有效交易记录');
      return {
        datasets: [{ id: dsId, trader: label, label, badge: String(list.length), exchange: list[0].ex, note: `从 ${fileName} 导入`, tradeCount: list.length, custom: true }],
        trades: list,
      };
    }
    // CSV
    const rows = parseCsvText(text);
    const dsId = `imp_csv_${Date.now()}`;
    const label = fileName.replace(/\.[^.]+$/, '').slice(0, 18);
    const list = rowsToGenericTrades(rows, dsId, label);
    if (!list.length) throw new Error('CSV 中未识别出有效交易行（需包含 标的/品种 和 开仓时间 列）');
    return {
      datasets: [{ id: dsId, trader: label, label, badge: String(list.length), exchange: list[0].ex, note: `从 ${fileName} 导入`, tradeCount: list.length, custom: true }],
      trades: list,
    };
  }

  // ==================== 7. 交易员逻辑画像聚合与 Markdown 研报 ====================
  function computeTraderLogicProfile(trades, annotationsMap = {}) {
    const annOf = id => (annotationsMap instanceof Map ? annotationsMap.get(id) : annotationsMap?.[id]) || null;
    const summary = {
      totalTrades: trades.length,
      reviewed: 0,
      ratings: { star: 0, normal: 0, noise: 0 },
      primaryTf: {},
      entryTags: [],
      exitTags: [],
    };
    const entryAcc = new Map();
    const exitAcc = new Map();

    const bump = (map, key, tr) => {
      let row = map.get(key);
      if (!row) { row = { tag: key, n: 0, wins: 0, losses: 0, pnlSum: 0, roiSum: 0, roiN: 0, holdSum: 0, holdN: 0 }; map.set(key, row); }
      row.n++;
      const win = tr.pnl != null ? tr.pnl > 0 : (tr.roi != null ? tr.roi > 0 : null);
      if (win === true) row.wins++;
      else if (win === false) row.losses++;
      if (Number.isFinite(tr.pnl)) row.pnlSum += tr.pnl;
      if (Number.isFinite(tr.roi)) { row.roiSum += tr.roi; row.roiN++; }
      if (Number.isFinite(tr.holdMin) && tr.holdMin >= 0) { row.holdSum += tr.holdMin; row.holdN++; }
    };

    for (let i = 0; i < trades.length; i++) {
      const tr = trades[i];
      const ann = annOf(tr.id);
      if (!ann) continue;
      const hasContent = !!(ann.primaryTf || ann.rating || (ann.entryTags && ann.entryTags.length) || (ann.exitTags && ann.exitTags.length) || (ann.note && ann.note.trim()));
      if (!hasContent) continue;
      summary.reviewed++;
      if (ann.rating && summary.ratings[ann.rating] != null) summary.ratings[ann.rating]++;
      if (ann.primaryTf) summary.primaryTf[ann.primaryTf] = (summary.primaryTf[ann.primaryTf] || 0) + 1;
      for (const tag of (ann.entryTags || [])) bump(entryAcc, tag, tr);
      for (const tag of (ann.exitTags || [])) bump(exitAcc, tag, tr);
    }

    const finalize = map => [...map.values()]
      .map(r => ({
        ...r,
        winRate: (r.wins + r.losses) > 0 ? +(r.wins / (r.wins + r.losses) * 100).toFixed(1) : null,
        avgRoi: r.roiN > 0 ? +(r.roiSum / r.roiN).toFixed(2) : null,
        avgHoldMin: r.holdN > 0 ? +(r.holdSum / r.holdN).toFixed(1) : null,
      }))
      .sort((a, b) => b.n - a.n || b.pnlSum - a.pnlSum);

    summary.entryTags = finalize(entryAcc);
    summary.exitTags = finalize(exitAcc);
    return summary;
  }

  function exportProfileMarkdown(datasetLabel, trades, annotationsMap = {}) {
    const prof = computeTraderLogicProfile(trades, annotationsMap);
    const annOf = id => (annotationsMap instanceof Map ? annotationsMap.get(id) : annotationsMap?.[id]) || null;
    const lines = [
      `# 交易员逻辑拆解研报 · ${datasetLabel}`,
      '',
      `- 样本总量：**${prof.totalTrades}** 笔 · 已人工标注：**${prof.reviewed}** 笔`,
      `- 样本评级：★ 核心 ${prof.ratings.star} · ☆ 普通 ${prof.ratings.normal} · ✕ 噪音 ${prof.ratings.noise}`,
      '',
      '## 1. 推断主触发周期分布',
      ...Object.entries(prof.primaryTf).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- **${k}**：${v} 笔 (${prof.reviewed ? (v / prof.reviewed * 100).toFixed(0) : 0}%)`),
      '',
      '## 2. 开单逻辑统计',
      '| 逻辑标签 | 笔数 | 胜率 | 平均收益率 | 合计盈亏(U) | 平均持仓(分) |',
      '|---|---:|---:|---:|---:|---:|',
      ...prof.entryTags.map(r => `| ${r.tag} | ${r.n} | ${r.winRate != null ? r.winRate + '%' : '—'} | ${r.avgRoi != null ? (r.avgRoi >= 0 ? '+' : '') + r.avgRoi + '%' : '—'} | ${r.pnlSum >= 0 ? '+' : ''}${r.pnlSum.toFixed(1)} | ${r.avgHoldMin ?? '—'} |`),
      '',
      '## 3. 核心标注样本明细',
    ];
    for (const tr of trades) {
      const ann = annOf(tr.id);
      if (!ann || (!ann.primaryTf && !ann.rating && !(ann.entryTags?.length) && !(ann.note?.trim()))) continue;
      lines.push(`### ${tr.id} · ${tr.sym} · ${tr.side === 1 ? '多' : '空'}${tr.lev ? ` ${tr.lev}x` : ''} (${fmtBjt(tr.openSec)})`);
      lines.push(`- 开平仓：${tr.openPx ?? '—'} → ${tr.closePx ?? '—'} · 盈亏：${tr.pnl != null ? (tr.pnl >= 0 ? '+' : '') + tr.pnl + 'U' : '—'}${tr.roi != null ? ` (${tr.roi >= 0 ? '+' : ''}${tr.roi}%)` : ''}`);
      lines.push(`- 主周期：${ann.primaryTf || '未定'} · 评级：${ann.rating || '—'} · 入场标签：${(ann.entryTags || []).join('、') || '—'} · 出场：${(ann.exitTags || []).join('、') || '—'}`);
      if (ann.note && ann.note.trim()) lines.push(`- 笔记：${ann.note.trim()}`);
      lines.push('');
    }
    return lines.join('\n');
  }

  return {
    M15_SEC, H1_SEC, H4_SEC, DAY_SEC, DEFAULT_PAD_BARS,
    TF_LIST, TF_SEC, TF_INTERVAL, OKX_BAR,
    PRIMARY_TF_OPTIONS, DEFAULT_ENTRY_TAGS, DEFAULT_EXIT_TAGS, RATING_OPTIONS,
    fmtBjt, fmtBjtAxis, calcPrecision,
    normalizeTradeRecord, normalizeBaseKey, parseTimeSec,
    findConcurrentTrades, findAdjacentSameSymbol,
    computeTradeWindows, parseSymbolParts, buildSymbolRoutes,
    mergeBars, parseOhlcvRows, parseCsvKlines, unzipAllEntries, unzipFirstText,
    scaleBars, alignBarsToRef, hasWindowCoverage,
    analyzeEntryPriceDrift, fetchTradeTriTfKlines,
    aggregateSubBars, buildTriTfFrame,
    computeSma, computeMacd, computeAtr, computeLiveState,
    computeTradePathology,
    parseXlsxWorkbook, parseCsvText, parseUploadedFile,
    computeTraderLogicProfile, exportProfileMarkdown,
  };
});
