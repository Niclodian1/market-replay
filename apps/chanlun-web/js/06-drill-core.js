// js/06-drill-core.js — 1D 复盘/练习模式小周期下钻（4H / 1H / 15m）纯逻辑与零后端按需拉取核心
// 设计原则:
//   1) 严格因果（零未来函数）: 仅暴露 bar.time + 900 <= cursorEndSec 的 15m 数据；
//      1H / 4H 的未来区间完全由已揭示 15m 实时聚合（含未收盘 forming 柱）。
//   2) 品种与数据源:
//      - 加密现货 (BTC / ETH / SOL): data-api.binance.vision (CORS *) → OKX 永续回退。
//      - 贵金属 (XAUUSD / XAGUSD) 与 21 只美股 (不含 FCX / PEPE / HYPE):
//        data.binance.vision U 本位永续归档 ZIP (CORS *, 无 451) → OKX 永续 → fapi.binance.com。
//      绝不预装全量小周期到静态仓库。
//   3) 交易日历与收盘切分:
//      - 加密 / 贵金属按 UTC 24:00 (00:00) 切分；美股按 America/New_York 16:00 ET（自动处理夏/冬令时）。
//      - 当传入主图 futureDayOpens 时，严格按真实交易日映射步进与落账时间（周末/休市 24/7 永续柱归入下一交易日）。
//   4) 零 DOM 依赖 UMD: 供浏览器 feat-drill.bundle.js 与 Node.js 单元测试共用。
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
  const ARCHIVE_LAG_SEC = 40 * H1_SEC; // data.binance.vision 日归档约 T+1~T+2 发布

  const utc = (y, m, d) => Date.UTC(y, m - 1, d) / 1000;
  const mkTradFi = (sym, kind, session, binance, bDate, okx, oDate) => {
    const binanceInceptionSec = utc(...bDate);
    const okxInceptionSec = utc(...oDate);
    return {
      sym, kind, session, binance, okx,
      binanceInceptionSec, okxInceptionSec,
      inceptionSec: Math.min(binanceInceptionSec, okxInceptionSec),
    };
  };

  // 支持列表（共 26 个：3 加密 + 2 贵金属 + 21 美股；不含 PEPE / HYPE / FCX）
  const SUPPORTED_SYMBOLS = {
    BTC: { sym: 'BTC', kind: 'crypto', session: 'utc24', binance: 'BTCUSDT', okx: 'BTC-USDT-SWAP', inceptionSec: utc(2017, 8, 17), binanceInceptionSec: utc(2017, 8, 17), okxInceptionSec: utc(2019, 1, 1) },
    ETH: { sym: 'ETH', kind: 'crypto', session: 'utc24', binance: 'ETHUSDT', okx: 'ETH-USDT-SWAP', inceptionSec: utc(2017, 8, 17), binanceInceptionSec: utc(2017, 8, 17), okxInceptionSec: utc(2019, 1, 1) },
    SOL: { sym: 'SOL', kind: 'crypto', session: 'utc24', binance: 'SOLUSDT', okx: 'SOL-USDT-SWAP', inceptionSec: utc(2020, 8, 11), binanceInceptionSec: utc(2020, 8, 11), okxInceptionSec: utc(2020, 10, 1) },

    XAUUSD: mkTradFi('XAUUSD', 'metal', 'utc24', 'XAUUSDT', [2025, 12, 11], 'XAU-USDT-SWAP', [2025, 4, 9]),
    XAGUSD: mkTradFi('XAGUSD', 'metal', 'utc24', 'XAGUSDT', [2026, 1, 7], 'XAG-USDT-SWAP', [2026, 1, 28]),

    AAPL:  mkTradFi('AAPL',  'us_stock', 'us_et', 'AAPLUSDT',  [2026, 4, 6],  'AAPL-USDT-SWAP',  [2026, 3, 4]),
    AMD:   mkTradFi('AMD',   'us_stock', 'us_et', 'AMDUSDT',   [2026, 5, 6],  'AMD-USDT-SWAP',   [2026, 3, 11]),
    AMZN:  mkTradFi('AMZN',  'us_stock', 'us_et', 'AMZNUSDT',  [2026, 2, 9],  'AMZN-USDT-SWAP',  [2026, 2, 26]),
    AVGO:  mkTradFi('AVGO',  'us_stock', 'us_et', 'AVGOUSDT',  [2026, 4, 20], 'AVGO-USDT-SWAP',  [2026, 4, 29]),
    BRK_B: mkTradFi('BRK_B', 'us_stock', 'us_et', 'BRKBUSDT',  [2026, 5, 18], 'BRKB-USDT-SWAP',  [2026, 8, 6]),
    COIN:  mkTradFi('COIN',  'us_stock', 'us_et', 'COINUSDT',  [2026, 2, 9],  'COIN-USDT-SWAP',  [2026, 2, 26]),
    GOOGL: mkTradFi('GOOGL', 'us_stock', 'us_et', 'GOOGLUSDT', [2026, 3, 26], 'GOOGL-USDT-SWAP', [2026, 3, 4]),
    INTC:  mkTradFi('INTC',  'us_stock', 'us_et', 'INTCUSDT',  [2026, 2, 2],  'INTC-USDT-SWAP',  [2026, 2, 26]),
    JPM:   mkTradFi('JPM',   'us_stock', 'us_et', 'JPMUSDT',   [2026, 5, 18], 'JPM-USDT-SWAP',   [2026, 10, 16]),
    LLY:   mkTradFi('LLY',   'us_stock', 'us_et', 'LLYUSDT',   [2026, 6, 1],  'LLY-USDT-SWAP',   [2026, 4, 27]),
    META:  mkTradFi('META',  'us_stock', 'us_et', 'METAUSDT',  [2026, 3, 26], 'META-USDT-SWAP',  [2026, 3, 4]),
    MSFT:  mkTradFi('MSFT',  'us_stock', 'us_et', 'MSFTUSDT',  [2026, 4, 20], 'MSFT-USDT-SWAP',  [2026, 3, 4]),
    MU:    mkTradFi('MU',    'us_stock', 'us_et', 'MUUSDT',    [2026, 4, 7],  'MU-USDT-SWAP',    [2026, 3, 4]),
    NFLX:  mkTradFi('NFLX',  'us_stock', 'us_et', 'NFLXUSDT',  [2026, 6, 9],  'NFLX-USDT-SWAP',  [2026, 3, 11]),
    NVDA:  mkTradFi('NVDA',  'us_stock', 'us_et', 'NVDAUSDT',  [2026, 3, 26], 'NVDA-USDT-SWAP',  [2026, 3, 4]),
    PLTR:  mkTradFi('PLTR',  'us_stock', 'us_et', 'PLTRUSDT',  [2026, 2, 9],  'PLTR-USDT-SWAP',  [2026, 2, 26]),
    SNDK:  mkTradFi('SNDK',  'us_stock', 'us_et', 'SNDKUSDT',  [2026, 4, 7],  'SNDK-USDT-SWAP',  [2026, 3, 4]),
    TSLA:  mkTradFi('TSLA',  'us_stock', 'us_et', 'TSLAUSDT',  [2026, 1, 28], 'TSLA-USDT-SWAP',  [2026, 2, 25]),
    TSM:   mkTradFi('TSM',   'us_stock', 'us_et', 'TSMUSDT',   [2026, 4, 6],  'TSM-USDT-SWAP',   [2026, 3, 11]),
    WMT:   mkTradFi('WMT',   'us_stock', 'us_et', 'WMTUSDT',   [2026, 5, 18], 'WMT-USDT-SWAP',   [2026, 8, 27]),
    XOM:   mkTradFi('XOM',   'us_stock', 'us_et', 'XOMUSDT',   [2026, 9, 28], 'XOM-USDT-SWAP',   [2026, 9, 10]),
  };
  const SUPPORTED_LIST = Object.keys(SUPPORTED_SYMBOLS);
  const MIN_BG_DAYS = 2;
  const PICK_BG_DAYS = 25;
  const INIT_M15_BG_DAYS = 6;
  const INIT_M15_FWD_DAYS = 3;
  const EXTEND_M15_DAYS = 10;
  const INIT_H4_BG_DAYS = 30;
  const MAX_CACHE_BARS = 14000;

  const _barCache = new Map(); // key: `${sym}|${interval}` -> sorted bar[]
  let _fapiBlocked = false;

  const p2 = n => (n < 10 ? '0' + n : '' + n);

  const ALIASES = {
    XAU: 'XAUUSD', XAUUSD: 'XAUUSD', XAUUSDT: 'XAUUSD', 'XAU-USDT-SWAP': 'XAUUSD', 'XAU-USD': 'XAUUSD',
    XAG: 'XAGUSD', XAGUSD: 'XAGUSD', XAGUSDT: 'XAGUSD', 'XAG-USDT-SWAP': 'XAGUSD', 'XAG-USD': 'XAGUSD',
    BRK_B: 'BRK_B', 'BRK.B': 'BRK_B', 'BRK-B': 'BRK_B', BRKB: 'BRK_B', BRKBUSDT: 'BRK_B', 'BRKB-USDT-SWAP': 'BRK_B',
  };

  function normSym(sym) {
    const raw = String(sym || '').trim().toUpperCase();
    if (!raw) return '';
    if (ALIASES[raw]) return ALIASES[raw];
    const stripped = raw.replace(/(-USDT-SWAP|-USD|USDT|USDC|BUSD|USD)$/i, '');
    if (ALIASES[stripped]) return ALIASES[stripped];
    return stripped;
  }

  function getSymbolMeta(sym) {
    return SUPPORTED_SYMBOLS[normSym(sym)] || null;
  }

  function dayOpenOf(tsSec) {
    const n = Number(tsSec);
    if (!Number.isFinite(n)) return 0;
    return Math.floor(n / DAY_SEC) * DAY_SEC;
  }

  // 计算美东时间 16:00 ET 对应的 UTC 秒数（自动处理夏令时 EDT=UTC-4 -> 20:00 UTC，冬令时 EST=UTC-5 -> 21:00 UTC）
  let _nyHourFmt = null;
  let _nyPartsFmt = null;
  function getNyParts(tsSec) {
    try {
      if (!_nyPartsFmt) {
        _nyPartsFmt = new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/New_York',
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
        });
      }
      const parts = _nyPartsFmt.formatToParts(new Date(tsSec * 1000));
      const m = {};
      for (const p of parts) m[p.type] = p.value;
      return { y: m.year, mo: m.month, d: m.day, hh: m.hour === '24' ? '00' : m.hour, mm: m.minute };
    } catch {
      const dt = new Date((tsSec - 5 * H1_SEC) * 1000);
      return { y: String(dt.getUTCFullYear()), mo: p2(dt.getUTCMonth() + 1), d: p2(dt.getUTCDate()), hh: p2(dt.getUTCHours()), mm: p2(dt.getUTCMinutes()) };
    }
  }

  function isUsEdt(dayOpenSec) {
    try {
      if (!_nyHourFmt) {
        _nyHourFmt = new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23',
        });
      }
      // 17:00 UTC 在 EDT(UTC-4) 为 13:00，在 EST(UTC-5) 为 12:00
      return _nyHourFmt.format(new Date((dayOpenSec + 17 * H1_SEC) * 1000)) === '13';
    } catch {
      const dt = new Date(dayOpenSec * 1000);
      const y = dt.getUTCFullYear();
      const mar1Dow = new Date(Date.UTC(y, 2, 1)).getUTCDay();
      const mar2Sun = Date.UTC(y, 2, 1 + ((7 - mar1Dow) % 7) + 7) / 1000;
      const nov1Dow = new Date(Date.UTC(y, 10, 1)).getUTCDay();
      const nov1Sun = Date.UTC(y, 10, 1 + ((7 - nov1Dow) % 7)) / 1000;
      return dayOpenSec >= mar2Sun && dayOpenSec < nov1Sun;
    }
  }

  function sessionCloseOf(dayOpenSec, session = 'utc24') {
    const d0 = dayOpenOf(dayOpenSec);
    if (session === 'us_et') return d0 + (isUsEdt(d0) ? 20 : 21) * H1_SEC;
    return d0 + DAY_SEC;
  }

  function buildSessions(baseDayOpenSec, futureDayOpens, session = 'utc24', nowSec = Infinity) {
    if (!Array.isArray(futureDayOpens)) return null;
    const d0 = dayOpenOf(baseDayOpenSec);
    const list = [{ step: 0, dayOpenSec: d0, closeSec: sessionCloseOf(d0, session) }];
    let prev = d0;
    for (let i = 0; i < futureDayOpens.length; i++) {
      const t = dayOpenOf(futureDayOpens[i]);
      if (!(t > prev)) continue;
      const closeSec = sessionCloseOf(t, session);
      if (Number.isFinite(nowSec) && closeSec > nowSec) break;
      list.push({ step: list.length, dayOpenSec: t, closeSec });
      prev = t;
    }
    return list;
  }

  function sessionForBarTime(barTimeSec, sessions, baseDayOpenSec, baseDayEndSec) {
    const barEnd = barTimeSec + M15_SEC;
    if (Array.isArray(sessions) && sessions.length) {
      for (let i = 0; i < sessions.length; i++) {
        if (barEnd <= sessions[i].closeSec) return sessions[i];
      }
      return sessions[sessions.length - 1];
    }
    const dOpen = dayOpenOf(barTimeSec);
    const bEnd = Number.isFinite(baseDayEndSec) ? baseDayEndSec : (dayOpenOf(baseDayOpenSec) + DAY_SEC);
    const step = Math.max(0, Math.round((dOpen + DAY_SEC - bEnd) / DAY_SEC));
    return { step, dayOpenSec: dOpen, closeSec: dOpen + DAY_SEC };
  }

  function canDrill({ sym, tf = '1D', dayOpenSec, isCaseDataset = false, researchMode = false, remainSteps = 1 }) {
    if (isCaseDataset) return { ok: false, reason: 'case_dataset' };
    if (researchMode) return { ok: false, reason: 'research_mode' };
    if (String(tf).toUpperCase() !== '1D') return { ok: false, reason: 'unsupported_tf' };
    const meta = getSymbolMeta(sym);
    if (!meta) return { ok: false, reason: 'unsupported_sym' };
    if (!(Number(remainSteps) >= 1)) return { ok: false, reason: 'no_future' };
    const d0 = dayOpenOf(dayOpenSec);
    if (d0 < meta.inceptionSec + MIN_BG_DAYS * DAY_SEC) return { ok: false, reason: 'before_inception', meta };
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

  function parseOhlcvRows(rows, stepSec) {
    const out = [];
    if (!Array.isArray(rows)) return out;
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 6) continue;
      const rawTs = Number(r[0]);
      if (!Number.isFinite(rawTs) || rawTs <= 0) continue;
      const time = rawTs > 1e14 ? Math.floor(rawTs / 1e6) : Math.floor(rawTs / 1000);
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
  const parseBinanceRows = parseOhlcvRows;
  const parseOkxRows = parseOhlcvRows;

  function parseCsvKlines(text, stepSec) {
    if (typeof text !== 'string' || !text) return [];
    const lines = text.split(/\r?\n/);
    const rows = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i].trim();
      if (!ln) continue;
      const cols = ln.split(',');
      if (cols.length < 6 || !/^\d+$/.test(cols[0])) continue;
      rows.push(cols);
    }
    return parseOhlcvRows(rows, stepSec);
  }

  // 零依赖解压单文件 ZIP（通过 EOCD + Central Directory 兼容 Data Descriptor）
  async function unzipFirstText(arrayBuffer) {
    const u8 = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (u8.byteLength < 22) throw new Error('zip too short');
    const minOff = Math.max(0, u8.byteLength - 65557);
    let eocd = -1;
    for (let i = u8.byteLength - 22; i >= minOff; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('zip EOCD missing');
    const cdOff = dv.getUint32(eocd + 16, true);
    if (cdOff + 46 > u8.byteLength || dv.getUint32(cdOff, true) !== 0x02014b50) throw new Error('zip CD invalid');
    const method = dv.getUint16(cdOff + 10, true);
    const compSize = dv.getUint32(cdOff + 20, true);
    const locOff = dv.getUint32(cdOff + 42, true);
    if (locOff + 30 > u8.byteLength || dv.getUint32(locOff, true) !== 0x04034b50) throw new Error('zip LFH invalid');
    const nameLen = dv.getUint16(locOff + 26, true);
    const extraLen = dv.getUint16(locOff + 28, true);
    const dataStart = locOff + 30 + nameLen + extraLen;
    if (dataStart + compSize > u8.byteLength) throw new Error('zip truncated');
    const slice = u8.subarray(dataStart, dataStart + compSize);
    if (method === 0) return new TextDecoder().decode(slice);
    if (method === 8) {
      if (typeof DecompressionStream === 'undefined') throw new Error('DecompressionStream unavailable');
      const stream = new Blob([slice]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return await new Response(stream).text();
    }
    throw new Error(`zip method ${method} unsupported`);
  }

  function cacheCovers(bars, startSec, endExclSec, stepSec) {
    if (!Array.isArray(bars) || !bars.length) return false;
    const needFirst = Math.ceil(startSec / stepSec) * stepSec;
    const needLast = Math.floor((endExclSec - stepSec) / stepSec) * stepSec;
    if (needLast < needFirst) return true;
    if (bars[0].time > needFirst + stepSec * 4) return false;
    if (bars[bars.length - 1].time < needLast - stepSec * 2) return false;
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

  function ymdOf(daySec) {
    const d = new Date(daySec * 1000);
    return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
  }

  async function fetchBinanceRest(baseUrl, pair, interval, s0, e0, stepSec, fetchFn, opts = {}) {
    const maxPages = Math.max(1, Math.min(8, Number(opts.maxPages) || 4));
    const endInclMs = (e0 - stepSec) * 1000;
    const raw = [];
    let cursorMs = s0 * 1000;
    for (let page = 0; page < maxPages && cursorMs <= endInclMs; page++) {
      const url = `${baseUrl}?symbol=${encodeURIComponent(pair)}&interval=${interval}&startTime=${cursorMs}&endTime=${endInclMs}&limit=1000`;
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
    return { bars: parseBinanceRows(raw, stepSec).filter(b => b.time >= s0 && b.time < e0), blocked: false };
  }

  async function fetchZipBars(url, stepSec, fetchFn, signal) {
    const res = await fetchFn(url, signal ? { signal } : undefined);
    if (!res.ok) return null;
    const ab = await res.arrayBuffer();
    const txt = await unzipFirstText(ab);
    return parseCsvKlines(txt, stepSec);
  }

  async function fetchBinanceUmArchive(meta, interval, s0, e0, stepSec, fetchFn, opts = {}) {
    if (typeof DecompressionStream === 'undefined' && !opts.allowNoDecompress) return [];
    const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
    const nowDt = new Date(nowSec * 1000);
    const curYm = `${nowDt.getUTCFullYear()}-${p2(nowDt.getUTCMonth() + 1)}`;
    const firstDay = dayOpenOf(s0);
    const lastDay = dayOpenOf(Math.max(s0, e0 - stepSec));
    const base = `https://data.binance.vision/data/futures/um`;

    const fetchDailyList = async days => {
      const results = await Promise.all(days.map(d =>
        fetchZipBars(`${base}/daily/klines/${meta.binance}/${interval}/${meta.binance}-${interval}-${ymdOf(d)}.zip`, stepSec, fetchFn, opts.signal)
          .catch(err => { if (err?.name === 'AbortError') throw err; return null; })
      ));
      const all = [];
      for (const r of results) if (Array.isArray(r)) all.push(...r);
      return all;
    };

    const all = [];
    if (interval === '4h') {
      // 按自然月分组：已完成月份优先拉单个约 6KB 月归档，失败回退日归档
      const byMonth = new Map();
      for (let d = firstDay; d <= lastDay; d += DAY_SEC) {
        const ym = ymdOf(d).slice(0, 7);
        if (!byMonth.has(ym)) byMonth.set(ym, []);
        byMonth.get(ym).push(d);
      }
      await Promise.all([...byMonth.entries()].map(async ([ym, days]) => {
        if (ym < curYm) {
          const mBars = await fetchZipBars(`${base}/monthly/klines/${meta.binance}/4h/${meta.binance}-4h-${ym}.zip`, stepSec, fetchFn, opts.signal)
            .catch(err => { if (err?.name === 'AbortError') throw err; return null; });
          if (Array.isArray(mBars) && mBars.length) { all.push(...mBars); return; }
        }
        all.push(...(await fetchDailyList(days)));
      }));
    } else {
      const days = [];
      for (let d = firstDay; d <= lastDay; d += DAY_SEC) days.push(d);
      all.push(...(await fetchDailyList(days)));
    }
    return mergeBars([], all).filter(b => b.time >= s0 && b.time < e0);
  }

  async function fetchOkxSwap(meta, interval, s0, e0, stepSec, fetchFn, opts = {}) {
    const okxBar = interval === '4h' ? '4H' : '15m';
    const okxMaxPages = Math.min(28, Math.ceil((e0 - s0) / (stepSec * 100)) + 2);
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
    return parseOkxRows(raw, stepSec).filter(b => b.time >= s0 && b.time < e0);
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
    const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
    const saveAndReturn = (bars, source) => {
      if (useCache && bars.length) _barCache.set(cacheKey, mergeBars(_barCache.get(cacheKey), bars));
      return { bars, source };
    };

    if (meta.kind === 'crypto') {
      // 加密现货：沿用 data-api.binance.vision → OKX 永续
      try {
        const r = await fetchBinanceRest('https://data-api.binance.vision/api/v3/klines', meta.binance, interval, s0, e0, stepSec, fetchFn, opts);
        if (r.bars.length) return saveAndReturn(r.bars, `binance-${interval}`);
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
      }
      try {
        const bars = await fetchOkxSwap(meta, interval, s0, e0, stepSec, fetchFn, opts);
        if (bars.length) return saveAndReturn(bars, `okx-${interval}`);
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
      }
      throw new Error('拉取小周期公开行情失败，请检查网络或稍后重试');
    }

    // TradFi 永续（贵金属 / 美股）：
    // 1) data.binance.vision UM 归档 ZIP（CORS *，无 451 封锁，避开 T-40h 未归档期与早于币安上线期）
    // 2) OKX 永续 JSON（CORS 支持 github.io，覆盖近两天与更早上线如 XAU 2025-04）
    // 3) fapi.binance.com（最后兜底，非受限区可用）
    let best = null;
    const consider = (bars, source) => {
      if (!bars || !bars.length) return null;
      if (cacheCovers(bars, s0, e0, stepSec)) return saveAndReturn(bars, source);
      if (!best || bars.length > best.bars.length) best = { bars, source };
      return null;
    };

    const canTryArchive = s0 >= meta.binanceInceptionSec && e0 <= nowSec - ARCHIVE_LAG_SEC;
    if (canTryArchive) {
      try {
        const bars = await fetchBinanceUmArchive(meta, interval, s0, e0, stepSec, fetchFn, opts);
        const hit = consider(bars, `binance-um-${interval}`);
        if (hit) return hit;
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
      }
    }

    if (e0 > meta.okxInceptionSec) {
      try {
        const bars = await fetchOkxSwap(meta, interval, Math.max(s0, meta.okxInceptionSec), e0, stepSec, fetchFn, opts);
        const hit = consider(bars, `okx-${interval}`);
        if (hit) return hit;
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
      }
    }

    // 若因 T-40h 跳过了归档且 OKX 失败，仍尝试拉归档已存在部分 + fapi
    if (!canTryArchive && e0 > meta.binanceInceptionSec) {
      try {
        const bars = await fetchBinanceUmArchive(meta, interval, Math.max(s0, meta.binanceInceptionSec), e0, stepSec, fetchFn, opts);
        const hit = consider(bars, `binance-um-${interval}`);
        if (hit) return hit;
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
      }
    }

    if (!_fapiBlocked && e0 > meta.binanceInceptionSec) {
      try {
        const r = await fetchBinanceRest('https://fapi.binance.com/fapi/v1/klines', meta.binance, interval, Math.max(s0, meta.binanceInceptionSec), e0, stepSec, fetchFn, opts);
        if (r.blocked) _fapiBlocked = true;
        else {
          const hit = consider(r.bars, `binance-fapi-${interval}`);
          if (hit) return hit;
        }
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        _fapiBlocked = true;
      }
    }

    if (best && best.bars.length) return saveAndReturn(best.bars, best.source);
    throw new Error('拉取小周期公开行情失败，请检查网络或稍后重试');
  }

  function checkBasis(bars15m, baseDayEnd, refDayClose) {
    const ref = Number(refDayClose);
    if (!Number.isFinite(ref) || ref <= 0 || !Array.isArray(bars15m) || !bars15m.length) {
      return { ok: true, pct: 0, ratio: 1 };
    }
    let last = null;
    for (let i = bars15m.length - 1; i >= 0; i--) {
      if (bars15m[i].time + M15_SEC <= baseDayEnd) { last = bars15m[i]; break; }
    }
    if (!last) return { ok: true, pct: 0, ratio: 1 };
    const pct = ((last.close - ref) / ref) * 100;
    const ratio = last.close > 0 ? ref / last.close : 1;
    return { ok: Math.abs(pct) <= 15, pct, ratio };
  }

  async function loadInitialWindow(sym, dayOpenSec, opts = {}) {
    const meta = getSymbolMeta(sym);
    if (!meta) throw new Error('当前品种暂不支持小周期下钻');
    const d0 = dayOpenOf(dayOpenSec);
    const session = meta.session || 'utc24';
    const baseDayEnd = sessionCloseOf(d0, session);
    const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
    const sessions = buildSessions(d0, opts.futureDayOpens, session, nowSec);
    let maxEndSec;
    if (sessions) {
      if (sessions.length < 2) throw new Error('当前日期之后暂无已收盘的后续交易日');
      maxEndSec = Math.min(sessions[sessions.length - 1].closeSec, Number.isFinite(opts.maxDayEndSec) ? opts.maxDayEndSec : Infinity);
    } else {
      const cappedNow = session === 'us_et' ? nowSec : dayOpenOf(nowSec);
      maxEndSec = Math.min(Number.isFinite(opts.maxDayEndSec) ? opts.maxDayEndSec : Infinity, cappedNow);
    }
    if (maxEndSec <= baseDayEnd) {
      throw new Error('当前日期之后暂无可推进的未来 15m 行情');
    }

    const firstNextClose = sessions && sessions.length > 1 ? sessions[1].closeSec : (baseDayEnd + DAY_SEC);
    const m15Start = Math.max(meta.inceptionSec, d0 - INIT_M15_BG_DAYS * DAY_SEC);
    const m15End = Math.min(maxEndSec, Math.max(baseDayEnd + INIT_M15_FWD_DAYS * DAY_SEC, firstNextClose));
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
      const extra = meta.kind === 'us_stock' ? '（可能因历史拆股/大额分红前复权导致）' : '';
      throw new Error(`小周期行情与当前日线价格偏差过大 (${basis.pct.toFixed(1)}%)${extra}，已中止下钻以防误判`);
    }

    const lastEnd = r15.bars[r15.bars.length - 1].time + M15_SEC;
    return {
      sym: meta.sym,
      kind: meta.kind,
      session,
      baseDayOpen: d0,
      baseDayEnd,
      cursorEndSec: baseDayEnd,
      maxEndSec,
      loadedEndSec: Math.min(maxEndSec, lastEnd),
      sessions,
      bars15m: r15.bars,
      bars4hBg: r4h.bars,
      source: r15.source,
      basisPct: basis.pct,
      basisRatio: basis.ratio,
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

  function buildVisibleSeries({ bars15m, bars4hBg = [], baseDayEnd, cursorEndSec, tf }) {
    const revealed15m = [];
    if (Array.isArray(bars15m)) {
      for (let i = 0; i < bars15m.length; i++) {
        const b = bars15m[i];
        if (b.time + M15_SEC > cursorEndSec) break;
        revealed15m.push(b);
      }
    }
    if (tf === '15m') return revealed15m.map(b => ({ ...b, forming: false }));
    if (tf === '1H') return aggregateBars(revealed15m, H1_SEC, cursorEndSec);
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
      return bg.concat(aggregateBars(fwd15, H4_SEC, cursorEndSec));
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

  function nextCursorEnd(cursorEndSec, tf, maxEndSec) {
    const step = TF_SEC[tf] || M15_SEC;
    const rem = ((cursorEndSec % step) + step) % step;
    const next = rem === 0 ? cursorEndSec + step : cursorEndSec + (step - rem);
    return Math.min(Number.isFinite(maxEndSec) ? maxEndSec : next, next);
  }

  function nextDayEnd(cursorEndSec, maxEndSec, sessions = null) {
    if (Array.isArray(sessions) && sessions.length) {
      for (let i = 0; i < sessions.length; i++) {
        if (sessions[i].closeSec > cursorEndSec) {
          return Math.min(Number.isFinite(maxEndSec) ? maxEndSec : sessions[i].closeSec, sessions[i].closeSec);
        }
      }
      return Number.isFinite(maxEndSec) ? maxEndSec : cursorEndSec;
    }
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

  function evaluateBarRisk(pos, bar, pnlOfFn, marginFn) {
    if (!pos || !bar) return { triggered: false };
    const barEnd = bar.time + M15_SEC;
    if (pos.exactEntryEnd != null && bar.time < pos.exactEntryEnd) return { triggered: false };
    if (pos.drillSettledUntil != null && barEnd <= pos.drillSettledUntil) return { triggered: false };
    const long = pos.side === '多';
    const margin = marginFn(pos);
    const r0 = Number(pos.r0);
    let maxR = pos.maxR ?? null;
    let minR = pos.minR ?? null;
    if (Number.isFinite(r0) && r0 > 0) {
      const rHi = pnlOfFn(pos, long ? bar.high : bar.low) / r0;
      const rLo = pnlOfFn(pos, long ? bar.low : bar.high) / r0;
      if (Number.isFinite(rHi) && (maxR == null || rHi > maxR)) maxR = rHi;
      if (Number.isFinite(rLo) && (minR == null || rLo < minR)) minR = rLo;
    }
    const hitStop = pos.stop != null && (long ? bar.low <= pos.stop : bar.high >= pos.stop);
    const worst = long ? bar.low : bar.high;
    const liq = pnlOfFn(pos, worst) <= -margin;
    if (!hitStop && !liq) return { triggered: false, maxR, minR };
    const stopPx = hitStop ? (long ? Math.min(bar.open, pos.stop) : Math.max(bar.open, pos.stop)) : null;
    const stopFirst = hitStop && pnlOfFn(pos, stopPx) > -margin;
    const execPx = stopFirst ? stopPx : (hitStop ? stopPx : worst);
    const pnl = Math.max(stopFirst ? pnlOfFn(pos, execPx) : -margin, -margin);
    return { triggered: true, reason: stopFirst ? '触发止损' : '单笔爆仓', execPx, pnl, maxR, minR, barTime: bar.time, barEnd };
  }

  function computeReturnPlan(initialCursorEndSec, cursorEndSec, sessions = null) {
    if (cursorEndSec <= initialCursorEndSec) {
      return { daysAdvanced: 0, targetDayEnd: initialCursorEndSec, needFinishPartialDay: false, remainM15: 0 };
    }
    if (Array.isArray(sessions) && sessions.length > 1) {
      let target = sessions[sessions.length - 1];
      for (let i = 1; i < sessions.length; i++) {
        if (sessions[i].closeSec >= cursorEndSec) { target = sessions[i]; break; }
      }
      return {
        daysAdvanced: target.step,
        targetDayEnd: target.closeSec,
        needFinishPartialDay: target.closeSec > cursorEndSec,
        remainM15: Math.max(0, Math.round((target.closeSec - cursorEndSec) / M15_SEC)),
      };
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

  function formatBlindLabel(tsSec, baseDayOpenSec, compact = false) {
    const dayDelta = Math.floor((tsSec - baseDayOpenSec) / DAY_SEC);
    const d = new Date(tsSec * 1000);
    const hh = p2(d.getUTCHours());
    const mm = p2(d.getUTCMinutes());
    const dayStr = dayDelta === 0 ? 'D0' : (dayDelta > 0 ? `D+${dayDelta}` : `D${dayDelta}`);
    if (compact && hh === '00' && mm === '00') return dayStr;
    return `${dayStr} ${hh}:${mm}`;
  }

  function formatRealLabel(tsSec, session = 'utc24', compact = false) {
    if (session === 'us_et') {
      const p = getNyParts(tsSec);
      if (compact && p.hh === '16' && p.mm === '00') return `${p.mo}-${p.d}`;
      if (compact && p.hh === '00' && p.mm === '00') return `${p.mo}-${p.d}`;
      return `${p.mo}-${p.d} ${p.hh}:${p.mm}`;
    }
    const d = new Date(tsSec * 1000);
    const mo = p2(d.getUTCMonth() + 1);
    const dd = p2(d.getUTCDate());
    const hh = p2(d.getUTCHours());
    const mm = p2(d.getUTCMinutes());
    if (compact && hh === '00' && mm === '00') return `${mo}-${dd}`;
    return `${mo}-${dd} ${hh}:${mm}`;
  }

  function formatCursorStatus(cursorEndSec, baseDayOpenSec, baseDayEndSec, opts = null) {
    const blind = !opts || opts.blind !== false;
    const session = opts?.session || 'utc24';
    const sessions = opts?.sessions || null;
    if (!blind) {
      const zone = session === 'us_et' ? 'ET' : 'UTC';
      const closeTag = session === 'us_et' ? '16:00 ET' : '24:00 UTC';
      if (cursorEndSec <= baseDayEndSec) return `${ymdOf(baseDayOpenSec)} 收盘 (${closeTag} · 未推进)`;
      if (Array.isArray(sessions)) {
        const hit = sessions.find(s => s.step >= 1 && s.closeSec === cursorEndSec);
        if (hit) return `${ymdOf(hit.dayOpenSec)} 收盘 (${closeTag})`;
      } else if (((cursorEndSec % DAY_SEC) + DAY_SEC) % DAY_SEC === 0) {
        return `${ymdOf(cursorEndSec - DAY_SEC)} 收盘 (${closeTag})`;
      }
      return `${formatRealLabel(cursorEndSec, session, false)} ${zone}`;
    }
    if (cursorEndSec <= baseDayEndSec) return 'D0 收盘基准（未推进）';
    if (Array.isArray(sessions)) {
      const hit = sessions.find(s => s.step >= 1 && s.closeSec === cursorEndSec);
      if (hit) return `D+${hit.step} 收盘`;
      return formatBlindLabel(cursorEndSec, baseDayOpenSec, false);
    }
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

  function clearCache() {
    _barCache.clear();
    _fapiBlocked = false;
  }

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
    isUsEdt,
    sessionCloseOf,
    buildSessions,
    sessionForBarTime,
    canDrill,
    mergeBars,
    parseBinanceRows,
    parseOkxRows,
    parseCsvKlines,
    unzipFirstText,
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
    formatRealLabel,
    formatCursorStatus,
    computeSma,
    estimateFriction,
    clearCache,
  };
});
