// js/00-market-shared.js — 全站共享基础设施（格式化/时间/哈希/ZIP/交易所K线/指标/IDB/LW v5副图与距离标）
// UMD：浏览器挂载 window.MarketShared，Node 单测可通过 require('./00-market-shared.js') 直接复用。
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MarketShared = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const DAY_SEC = 86400;
  const BJT_OFFSET = 8 * 3600;
  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ESC_MAP[m]);
  const p2 = n => (n < 10 ? '0' : '') + n;
  const dayOpenOf = sec => Math.floor(sec / DAY_SEC) * DAY_SEC;

  function fastFmtNum(n, digits) {
    const neg = n < 0;
    const d = digits > 0 ? digits : 0;
    const s = (neg ? -n : n).toFixed(d);
    const dot = s.indexOf('.');
    const intLen = dot < 0 ? s.length : dot;
    if (intLen <= 3) return neg ? '-' + s : s;
    let i = intLen % 3;
    let out = i > 0 ? s.slice(0, i) : '';
    for (; i < intLen; i += 3) out += (out ? ',' : '') + s.slice(i, i + 3);
    return (neg ? '-' : '') + out + (dot < 0 ? '' : s.slice(dot));
  }

  function calcPrecision(px, mode = 'std') {
    const n = Math.abs(Number(px));
    if (!Number.isFinite(n) || n <= 0) return 2;
    if (mode === 'crypto') {
      if (n >= 10000) return 1;
      if (n >= 100) return 2;
      if (n >= 1) return 3;
      if (n >= 0.01) return 4;
      return 6;
    }
    if (n >= 1000) return 1;
    if (n >= 10) return 2;
    if (n >= 1) return 3;
    return Math.min(8, Math.max(4, 3 - Math.floor(Math.log10(n))));
  }

  function fmtPx(px, prec, mode = 'std') {
    const n = Number(px);
    if (!Number.isFinite(n)) return '—';
    const d = prec != null ? prec : calcPrecision(n, mode);
    return fastFmtNum(n, d);
  }

  function fmtInt(v) {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? fastFmtNum(n, 0) : '—';
  }

  function fmtU(v, signed = true, opts = {}) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const abs = Math.abs(n);
    const digits = opts.digits != null ? opts.digits : (abs >= 1000 ? 0 : (opts.small2 && abs < 10 ? 2 : 1));
    const prefix = signed && n > 0 ? '+' : '';
    if (opts.trimZero) {
      return prefix + n.toLocaleString('en-US', { maximumFractionDigits: digits }) + 'U';
    }
    return prefix + fastFmtNum(n, digits) + 'U';
  }

  function fmtPct(v, signed = true, d = 2) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return `${signed && n > 0 ? '+' : ''}${n.toFixed(d)}%`;
  }

  function fmtDur(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    return `${p2(Math.floor(s / 60))}:${p2(s % 60)}`;
  }

  function fmtDurZh(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '—';
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
    if (h >= 24) return `${Math.floor(h / 24)}天${h % 24}时`;
    if (h > 0) return `${h}时${m}分`;
    if (m > 0) return `${m}分${s}秒`;
    return `${s}秒`;
  }

  function ymdUtc(sec) {
    const d = new Date(sec * 1000);
    return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
  }

  function fmtBjt(sec, withTime = true) {
    const n = Number(sec);
    if (!Number.isFinite(n)) return '—';
    const d = new Date((n + BJT_OFFSET) * 1000);
    const ymd = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
    return withTime ? `${ymd} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}` : ymd;
  }

  function fmtBjtAxis(sec, compact = true) {
    const n = Number(sec);
    if (!Number.isFinite(n)) return '';
    const d = new Date((n + BJT_OFFSET) * 1000);
    const mo = p2(d.getUTCMonth() + 1), dd = p2(d.getUTCDate());
    const hh = p2(d.getUTCHours()), mm = p2(d.getUTCMinutes());
    if (compact) return hh === '00' && mm === '00' ? `${mo}-${dd}` : `${mo}-${dd} ${hh}:${mm}`;
    return `${d.getUTCFullYear()}-${mo}-${dd} ${hh}:${mm}`;
  }

  const toBjtInput = t => new Date((t + BJT_OFFSET) * 1000).toISOString().slice(0, 19);
  const parseBjtInput = s => s ? Math.floor(Date.parse(s.length === 16 ? s + ':00+08:00' : s + '+08:00') / 1000) : NaN;

  function parseMaPeriods(input, fallback = [20, 60, 120], max = 6) {
    const arr = Array.isArray(input) ? input : String(input || '').split(/[,，\s]+/).filter(Boolean);
    const out = [], seen = new Set();
    for (const v of arr) {
      const n = Math.floor(Number(v));
      if (Number.isFinite(n) && n >= 2 && n <= 250 && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
      if (out.length >= max) break;
    }
    return out.length ? out : fallback.slice();
  }

  function fnv1aHex(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  async function copyText(text) {
    try {
      if (navigator?.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  }

  function downloadText(filename, content, mime = 'application/json') {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  function injectStyleOnce(id, css) {
    if (typeof document === 'undefined' || document.getElementById(id)) return;
    const st = document.createElement('style');
    st.id = id;
    st.textContent = css;
    document.head.appendChild(st);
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

  // ==================== OHLCV 解析、ZIP 解压与交易所 K 线拉取 ====================

  function mergeBars(a, b, maxBars = 0) {
    const map = new Map();
    for (const src of [a, b]) {
      if (!Array.isArray(src)) continue;
      for (let i = 0; i < src.length; i++) {
        const bar = src[i];
        if (!bar || !Number.isFinite(bar.time)) continue;
        map.set(bar.time, bar);
      }
    }
    const out = [...map.values()].sort((x, y) => x.time - y.time);
    return maxBars > 0 && out.length > maxBars ? out.slice(out.length - maxBars) : out;
  }

  function parseOhlcvRows(rows, stepSec, minCols = 6, maxBars = 0) {
    const out = [];
    if (!Array.isArray(rows)) return out;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!Array.isArray(r) || r.length < minCols) continue;
      const rawTs = Number(r[0]);
      if (!Number.isFinite(rawTs) || rawTs <= 0) continue;
      const time = rawTs > 1e14 ? Math.floor(rawTs / 1e6) : (rawTs > 1e11 ? Math.floor(rawTs / 1000) : Math.floor(rawTs));
      const open = Number(r[1]), high = Number(r[2]), low = Number(r[3]), close = Number(r[4]);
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
    return mergeBars([], out, maxBars);
  }

  function parseCsvKlines(text, stepSec, minCols = 6, maxBars = 0) {
    if (typeof text !== 'string' || !text) return [];
    const lines = text.split(/\r?\n/);
    const rows = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i].trim();
      if (!ln) continue;
      const cols = ln.split(',');
      if (cols.length < minCols || !/^\d+$/.test(cols[0])) continue;
      rows.push(cols);
    }
    return parseOhlcvRows(rows, stepSec, minCols, maxBars);
  }

  async function inflateRaw(slice) {
    if (typeof DecompressionStream !== 'undefined') {
      const stream = new Blob([slice]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    if (typeof require === 'function') {
      return new Uint8Array(require('zlib').inflateRawSync(Buffer.from(slice)));
    }
    throw new Error('DecompressionStream unavailable');
  }

  // 零依赖读取 ZIP 内全部条目（通过 EOCD + Central Directory 兼容 Data Descriptor）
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
      const dataStart = locOff + 30 + dv.getUint16(locOff + 26, true) + dv.getUint16(locOff + 28, true);
      if (dataStart + compSize > u8.byteLength) continue;
      const rawSlice = u8.subarray(dataStart, dataStart + compSize);
      const bytes = method === 0 ? rawSlice : (method === 8 ? await inflateRaw(rawSlice) : null);
      if (bytes) entries.set(name, bytes);
    }
    return entries;
  }

  async function unzipFirstText(arrayBuffer) {
    const entries = await unzipAllEntries(arrayBuffer);
    for (const bytes of entries.values()) return new TextDecoder('utf-8').decode(bytes);
    throw new Error('ZIP 为空');
  }

  async function fetchBinanceRest(baseUrl, pair, interval, loSec, hiSec, stepSec, fetchFn, opts = {}) {
    const maxPages = Math.max(1, Math.min(12, Number(opts.maxPages) || Math.ceil((hiSec - loSec) / (stepSec * 1000)) + 2));
    const endInclMs = (hiSec - stepSec) * 1000;
    const minCols = opts.minCols || 6;
    const maxBars = opts.maxBars || 0;
    const raw = [];
    let cursorMs = loSec * 1000;
    let status = 200;
    for (let page = 0; page < maxPages && cursorMs <= endInclMs; page++) {
      const url = `${baseUrl}?symbol=${encodeURIComponent(pair)}&interval=${interval}&startTime=${cursorMs}&endTime=${endInclMs}&limit=1000`;
      const res = await fetchFn(url, opts.signal ? { signal: opts.signal } : undefined);
      if (!res.ok) {
        status = res.status;
        if (res.status === 451 || res.status === 403) return { bars: [], blocked: true, status };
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
      bars: parseOhlcvRows(raw, stepSec, minCols, maxBars).filter(b => b.time >= loSec && b.time < hiSec),
      blocked: false,
      status,
    };
  }

  async function fetchOkxCandles(instId, okxBar, loSec, hiSec, stepSec, fetchFn, opts = {}) {
    const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
    const maxCap = opts.maxPagesCap || 28;
    const maxPages = Math.max(1, Math.min(maxCap, Math.ceil((hiSec - loSec) / (stepSec * 100)) + (opts.pageSlack ?? 2)));
    const minCols = opts.minCols || 6;
    const maxBars = opts.maxBars || 0;
    const raw = [];
    let afterMs = hiSec * 1000;
    const minMs = loSec * 1000;
    const fetchOpts = opts.signal ? { signal: opts.signal } : undefined;

    // 可选近端兜底：history-candles 尚未落库的最新 K 线先走 /candles
    const recentWin = opts.recentWindowSec || 0;
    if (recentWin > 0 && hiSec >= nowSec - recentWin) {
      let recentAfter = afterMs;
      const rPages = opts.recentPages || 1;
      const rLimit = opts.recentLimit || 100;
      for (let p = 0; p < rPages && recentAfter > minMs; p++) {
        try {
          const url = `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${okxBar}&after=${recentAfter}&limit=${rLimit}`;
          const res = await fetchFn(url, fetchOpts);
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
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
          break;
        }
      }
    }

    for (let page = 0; page < maxPages && afterMs > minMs; page++) {
      const url = `https://www.okx.com/api/v5/market/history-candles?instId=${encodeURIComponent(instId)}&bar=${okxBar}&after=${afterMs}&limit=100`;
      const res = await fetchFn(url, fetchOpts);
      if (!res.ok) break;
      const json = await res.json();
      const chunk = Array.isArray(json?.data) ? json.data : [];
      if (!chunk.length) break;
      raw.push(...chunk);
      const oldestMs = Number(chunk[chunk.length - 1][0]);
      if (!Number.isFinite(oldestMs) || oldestMs >= afterMs || oldestMs <= minMs) break;
      afterMs = oldestMs;
    }
    return parseOhlcvRows(raw, stepSec, minCols, maxBars).filter(b => b.time >= loSec && b.time < hiSec);
  }

  async function fetchBinanceUmArchive(pair, interval, loSec, hiSec, stepSec, fetchFn, opts = {}) {
    if (opts.requireDecompressionStream && typeof DecompressionStream === 'undefined' && !opts.allowNoDecompress) return [];
    const nowSec = Number.isFinite(opts.nowSec) ? opts.nowSec : Math.floor(Date.now() / 1000);
    const curYm = ymdUtc(nowSec).slice(0, 7);
    const firstDay = dayOpenOf(loSec);
    const maxEndSec = opts.endLagSec ? Math.min(hiSec - stepSec, nowSec - opts.endLagSec) : (hiSec - stepSec);
    const lastDay = dayOpenOf(Math.max(loSec, maxEndSec));
    if (lastDay < firstDay) return [];
    const base = 'https://data.binance.vision/data/futures/um';
    const minCols = opts.minCols || 6;
    const maxBars = opts.maxBars || 0;

    const fetchZip = async url => {
      const res = await fetchFn(url, opts.signal ? { signal: opts.signal } : undefined);
      if (!res.ok) return null;
      return parseCsvKlines(await unzipFirstText(await res.arrayBuffer()), stepSec, minCols, maxBars);
    };

    const all = [];
    const dailyFallbackDays = [];
    if (opts.preferMonthly !== false) {
      const byMonth = new Map();
      for (let d = firstDay; d <= lastDay; d += DAY_SEC) {
        const ym = ymdUtc(d).slice(0, 7);
        if (!byMonth.has(ym)) byMonth.set(ym, []);
        byMonth.get(ym).push(d);
      }
      await mapPool([...byMonth.entries()], opts.monthConcurrency || 4, async ([ym, days]) => {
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
    } else {
      for (let d = firstDay; d <= lastDay; d += DAY_SEC) dailyFallbackDays.push(d);
    }

    if (dailyFallbackDays.length) {
      const dayResults = await mapPool(dailyFallbackDays, opts.dayConcurrency || 6, async d => {
        try {
          return await fetchZip(`${base}/daily/klines/${pair}/${interval}/${pair}-${interval}-${ymdUtc(d)}.zip`);
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
          return null;
        }
      });
      for (const r of dayResults) if (Array.isArray(r)) all.push(...r);
    }
    return mergeBars([], all, maxBars).filter(b => b.time >= loSec && b.time < hiSec);
  }

  function normBar(b, rawIdx, volFallback, nullVol = false) {
    if (!b || typeof b !== 'object') return null;
    let time, open, high, low, close, volume;
    if (Array.isArray(b)) {
      if (b.length < 5) return null;
      time = +b[0]; open = +b[1]; high = +b[2]; low = +b[3]; close = +b[4];
      volume = b[5] != null && b[5] !== '' ? +b[5] : (volFallback != null ? +volFallback : (nullVol ? null : 0));
    } else {
      time = +b.time; open = +b.open; high = +b.high; low = +b.low; close = +b.close;
      volume = b.volume != null && b.volume !== '' ? +b.volume : (volFallback != null ? +volFallback : (nullVol ? null : 0));
    }
    if (!Number.isFinite(time) || !Number.isFinite(open) || !Number.isFinite(high) ||
        !Number.isFinite(low) || !Number.isFinite(close)) return null;
    if (!(open > 0 && high > 0 && low > 0 && close > 0)) return null;
    if (high < low || high < Math.max(open, close) || low > Math.min(open, close)) return null;
    const volClean = Number.isFinite(volume) && volume >= 0 ? volume : (nullVol ? null : 0);
    return { _rawIdx: rawIdx, time, open, high, low, close, volume: volClean };
  }

  function sanitizeBars(rawBars, rawVols, nullVol = false) {
    if (!Array.isArray(rawBars)) return [];
    const hasVols = Array.isArray(rawVols);
    const out = [];
    for (let i = 0; i < rawBars.length; i++) {
      const nb = normBar(rawBars[i], i, hasVols ? rawVols[i] : null, nullVol);
      if (!nb) continue;
      if (out.length) {
        const prev = out[out.length - 1];
        if (nb.time === prev.time) { out[out.length - 1] = nb; continue; }
        if (nb.time < prev.time) continue;
      }
      out.push(nb);
    }
    return out;
  }

  // ==================== 指标计算与时间二分查找 ====================

  function computeSma(bars, period) {
    if (!Array.isArray(bars) || period < 1 || bars.length < period) return [];
    const out = [];
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      sum += bars[i].close;
      if (i >= period) sum -= bars[i - period].close;
      if (i >= period - 1) out.push({ time: bars[i].time, value: sum / period });
    }
    return out;
  }

  // 与 02-data.js macdLocal 同口径: EMA 种子=首值；histScale 默认 1，2 则为经典 2*(DIF-DEA)
  function computeMacd(bars, fast = 12, slow = 26, signal = 9, histScale = 1) {
    const n = Array.isArray(bars) ? bars.length : 0;
    if (!n) return { diff: [], dea: [], hist: [] };
    const kF = 2 / (fast + 1), kS = 2 / (slow + 1), kSig = 2 / (signal + 1);
    const diff = new Array(n), dea = new Array(n), hist = new Array(n);
    let eF = bars[0].close, eS = bars[0].close, eSig = 0;
    for (let i = 0; i < n; i++) {
      const c = bars[i].close, t = bars[i].time;
      if (i > 0) {
        eF = c * kF + eF * (1 - kF);
        eS = c * kS + eS * (1 - kS);
      }
      const d = eF - eS;
      eSig = i === 0 ? d : d * kSig + eSig * (1 - kSig);
      diff[i] = { time: t, value: d };
      dea[i] = { time: t, value: eSig };
      hist[i] = { time: t, value: (d - eSig) * histScale };
    }
    return { diff, dea, hist };
  }

  function computeAtr(bars, period = 14) {
    if (!Array.isArray(bars) || bars.length < 2) return null;
    const start = Math.max(1, bars.length - period);
    let sum = 0, cnt = 0;
    for (let i = start; i < bars.length; i++) {
      const b = bars[i], prev = bars[i - 1];
      sum += Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close));
      cnt++;
    }
    return cnt ? sum / cnt : null;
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
          volume: b.volume || 0, forming: bk + bucketSec > cursorEndSec,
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

  function findBarByTime(bars, ts) {
    if (!Array.isArray(bars) || !bars.length) return null;
    let lo = 0, hi = bars.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time === ts) return bars[mid];
      if (bars[mid].time < ts) lo = mid + 1; else hi = mid - 1;
    }
    return bars[Math.max(0, Math.min(bars.length - 1, hi))];
  }

  function findBarIndexByTime(bars, ts) {
    if (!Array.isArray(bars) || !bars.length || !Number.isFinite(ts)) return null;
    let lo = 0, hi = bars.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time === ts) return mid;
      if (bars[mid].time < ts) lo = mid + 1; else hi = mid - 1;
    }
    return null;
  }

  function findBarAtOrBefore(bars, ts) {
    if (!Array.isArray(bars) || !bars.length || !Number.isFinite(ts)) return null;
    let lo = 0, hi = bars.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (bars[mid].time <= ts) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans >= 0 ? bars[ans] : null;
  }

  function findBarInBucket(bars, startT, bucketSec) {
    if (!Array.isArray(bars) || !bars.length || !Number.isFinite(startT)) return null;
    const last = findBarAtOrBefore(bars, startT + bucketSec - 1);
    return (last && last.time >= startT) ? last : findBarAtOrBefore(bars, startT);
  }

  function findActiveBarIdx(cs, ts) {
    if (!Array.isArray(cs) || !cs.length) return 0;
    let lo = 0, hi = cs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cs[mid].time < ts) lo = mid + 1; else hi = mid;
    }
    return (lo > 0 && Math.abs(cs[lo - 1].time - ts) < Math.abs(cs[lo].time - ts)) ? lo - 1 : lo;
  }

  // ==================== IndexedDB KV 封装 ====================

  function createIdbKv(dbName, version, stores) {
    let _db = null;
    const open = () => {
      if (_db) return Promise.resolve(_db);
      if (typeof indexedDB === 'undefined') return Promise.resolve(null);
      return new Promise(resolve => {
        try {
          const req = indexedDB.open(dbName, version);
          req.onupgradeneeded = () => {
            const db = req.result;
            for (const s of stores) {
              if (!db.objectStoreNames.contains(s.name)) db.createObjectStore(s.name, { keyPath: s.keyPath || 'key' });
            }
          };
          req.onsuccess = () => { _db = req.result; resolve(_db); };
          req.onerror = () => resolve(null);
        } catch { resolve(null); }
      });
    };
    async function run(store, mode, fn, fallback) {
      const db = await open();
      if (!db) return fallback;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(store, mode);
          const os = tx.objectStore(store);
          if (mode === 'readonly') {
            const req = fn(os);
            req.onsuccess = () => resolve(req.result || fallback);
            req.onerror = () => resolve(fallback);
          } else {
            fn(os);
            tx.oncomplete = tx.onerror = () => resolve();
          }
        } catch { resolve(fallback); }
      });
    }
    return {
      open,
      get: (store, key) => run(store, 'readonly', os => os.get(key), null),
      all: store => run(store, 'readonly', os => os.getAll(), []),
      put: (store, val) => run(store, 'readwrite', os => os.put(val)),
      putMany: (store, items) => (items?.length ? run(store, 'readwrite', os => { for (const it of items) os.put(it); }) : Promise.resolve()),
      del: (store, key) => run(store, 'readwrite', os => os.delete(key)),
    };
  }

  // ==================== Lightweight Charts v5 共享主题/建图/MACD/距离标 ====================

  const isLightTheme = () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';

  function chartPalette(extraLight = null, extraDark = null) {
    const light = isLightTheme();
    const th = (typeof THEMES !== 'undefined' && THEMES[light ? 'light' : 'dark']) || null;
    if (light) {
      return Object.assign({
        bg: th?.plane || '#f8fafc', surface: th?.surface || '#ffffff', ink: th?.ink2 || '#334155',
        grid: th?.grid || '#edf1f7', border: th?.border || '#e2e8f0',
        up: th?.up || '#089981', down: th?.down || '#e11d48',
        upVol: 'rgba(8,153,129,.28)', downVol: 'rgba(225,29,72,.28)',
        macdUp: 'rgba(8,153,129,.72)', macdDn: 'rgba(225,29,72,.72)',
        macdDiff: '#334155', macdDea: '#d97706',
        maColors: ['#d97706', '#2563eb', '#7c3aed', '#0891b2', '#db2777', '#65a30d'],
      }, extraLight || {});
    }
    return Object.assign({
      bg: th?.plane || '#0b0e14', surface: th?.surface || '#111620', ink: th?.ink2 || '#a9b4c7',
      grid: th?.grid || '#141923', border: th?.border || '#1f2736',
      up: th?.up || '#0d9f86', down: th?.down || '#ef4452',
      upVol: 'rgba(13,159,134,.30)', downVol: 'rgba(239,68,82,.30)',
      macdUp: 'rgba(13,159,134,.72)', macdDn: 'rgba(239,68,82,.72)',
      macdDiff: '#cbd5e1', macdDea: '#f59e0b',
      maColors: ['#f59e0b', '#3b82f6', '#a855f7', '#06b6d4', '#ec4899', '#84cc16'],
    }, extraDark || {});
  }

  function createMacdBundle(chart, pal, L, on, lineWidth = 1.1) {
    if (!chart || !L) return null;
    const pIdx = on ? 1 : 0;
    const base = { priceScaleId: 'right', lastValueVisible: false, priceLineVisible: false, visible: !!on };
    return {
      hist: chart.addSeries(L.HistogramSeries, base, pIdx),
      diff: chart.addSeries(L.LineSeries, { ...base, color: pal.macdDiff, lineWidth, crosshairMarkerVisible: false }, pIdx),
      dea:  chart.addSeries(L.LineSeries, { ...base, color: pal.macdDea,  lineWidth, crosshairMarkerVisible: false }, pIdx),
    };
  }

  function applyMacdLayout(chart, bundle, on, opts = {}) {
    if (!chart || !bundle) return;
    const targetIdx = on ? 1 : 0;
    try {
      for (const s of [bundle.hist, bundle.diff, bundle.dea]) {
        s.applyOptions({ visible: !!on });
        s.moveToPane?.(targetIdx);
      }
      const keep = on ? 2 : 1;
      const panes = chart.panes?.() || [];
      for (let i = panes.length - 1; i >= keep; i--) {
        try { panes[i].setPreserveEmptyPane?.(false); } catch {}
        try { chart.removePane?.(i); } catch {}
      }
      const cur = chart.panes?.() || [];
      if (cur[0]) cur[0].setStretchFactor?.(on ? (opts.mainStretch || 3.5) : 1);
      if (on && cur[1]) cur[1].setStretchFactor?.(opts.subStretch || 1.1);
      if (on && opts.scaleMargins) {
        try { chart.priceScale?.('right', 1)?.applyOptions?.({ scaleMargins: opts.scaleMargins, borderColor: chartPalette().border }); } catch {}
      }
    } catch {}
  }

  function createStandardChart(host, opts) {
    const L = opts.L || root.LightweightCharts;
    if (!host || !L) return null;
    const pal = opts.pal || chartPalette();
    const prec = opts.precision ?? 2;
    const minMove = Math.pow(10, -prec);
    const chart = L.createChart(host, {
      autoSize: true,
      layout: { background: { color: pal.bg }, textColor: pal.ink, fontSize: 11, fontFamily: 'var(--font-mono), monospace' },
      grid: { vertLines: { color: pal.grid }, horzLines: { color: pal.grid } },
      crosshair: { mode: 0 },
      rightPriceScale: { borderColor: pal.border },
      timeScale: {
        borderColor: pal.border, rightOffset: opts.rightOffset ?? 8,
        timeVisible: true, secondsVisible: false,
        tickMarkFormatter: opts.tickMarkFormatter,
      },
      localization: opts.timeFormatter ? { timeFormatter: opts.timeFormatter } : undefined,
    });
    const candle = chart.addSeries(L.CandlestickSeries, {
      upColor: pal.up, downColor: pal.down,
      borderUpColor: pal.up, borderDownColor: pal.down,
      wickUpColor: pal.up, wickDownColor: pal.down,
      priceFormat: { type: 'price', precision: prec, minMove },
    }, 0);
    const volOpts = { priceFormat: { type: 'volume' }, priceScaleId: '', lastValueVisible: false, priceLineVisible: false };
    if (opts.volVisible !== undefined) volOpts.visible = !!opts.volVisible;
    const vol = chart.addSeries(L.HistogramSeries, volOpts, 0);
    vol.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    const maSeries = (opts.maSpecs || []).map(spec => ({
      period: spec.period,
      color: spec.color,
      series: chart.addSeries(L.LineSeries, {
        color: spec.color, lineWidth: spec.lineWidth ?? 1.15,
        priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
        visible: spec.visible !== false,
      }, 0),
    }));
    const macd = createMacdBundle(chart, pal, L, opts.macdOn, opts.macdLineWidth ?? 1.1);
    applyMacdLayout(chart, macd, opts.macdOn, opts.macdLayout || {});
    const markersApi = typeof L.createSeriesMarkers === 'function' ? L.createSeriesMarkers(candle, []) : null;
    return { chart, candle, vol, maSeries, macd, markersApi };
  }

  function applyStandardChartTheme(chart, candle, macd, pal, maSeries) {
    if (!chart || !candle) return;
    chart.applyOptions({
      layout: { background: { color: pal.bg }, textColor: pal.ink },
      grid: { vertLines: { color: pal.grid }, horzLines: { color: pal.grid } },
      rightPriceScale: { borderColor: pal.border },
      timeScale: { borderColor: pal.border },
    });
    candle.applyOptions({
      upColor: pal.up, downColor: pal.down,
      borderUpColor: pal.up, borderDownColor: pal.down,
      wickUpColor: pal.up, wickDownColor: pal.down,
    });
    if (Array.isArray(maSeries) && pal.maColors) {
      maSeries.forEach((m, idx) => {
        m.color = pal.maColors[idx % pal.maColors.length];
        m.series.applyOptions({ color: m.color });
      });
    }
    if (macd) {
      macd.diff.applyOptions({ color: pal.macdDiff });
      macd.dea.applyOptions({ color: pal.macdDea });
    }
  }

  function clearPriceLines(series, lines) {
    if (!Array.isArray(lines)) return [];
    if (series) {
      for (const pl of lines) {
        try { series.removePriceLine(pl.line || pl); } catch {}
      }
    }
    return [];
  }

  function ensureDistNodes(holder, distEl) {
    if (holder.distNodes && holder.distNodes.host === distEl) return holder.distNodes;
    distEl.innerHTML = '<div data-pp style="font-weight:700"></div><div data-dp></div><div data-nb style="color:var(--muted)"></div>';
    holder.distNodes = {
      host: distEl,
      pp: distEl.querySelector('[data-pp]'),
      dp: distEl.querySelector('[data-dp]'),
      nb: distEl.querySelector('[data-nb]'),
    };
    return holder.distNodes;
  }

  function hideDistTag(distEl) {
    if (distEl && distEl.style.display !== 'none') distEl.style.display = 'none';
  }

  function updateDistTag(inst, param, opts = {}) {
    const distEl = inst?.distEl;
    if (!distEl || !inst.candle || !inst.bars?.length || !param?.point || opts.skip) {
      hideDistTag(distEl);
      return;
    }
    const pt = param.point;
    const hostH = inst.host?.clientHeight || 300;
    let pane0H = hostH;
    try {
      const h = inst.chart?.panes?.()?.[0]?.getHeight?.();
      if (Number.isFinite(h) && h > 40) pane0H = Math.min(hostH, h);
    } catch {}
    if (pt.x < 0 || pt.y < 0 || pt.y > pane0H || (param.paneIndex != null && param.paneIndex !== 0)) {
      hideDistTag(distEl);
      return;
    }
    const refPx = inst.bars[inst.bars.length - 1]?.close;
    const px = inst.candle.coordinateToPrice(pt.y);
    if (!Number.isFinite(px) || !(refPx > 0)) {
      hideDistTag(distEl);
      return;
    }
    const dp = px - refPx;
    const pct = (dp / refPx) * 100;
    const barIdx = param.time != null ? findBarIndexByTime(inst.bars, Number(param.time)) : null;
    const nb = barIdx != null ? Math.max(0, inst.bars.length - 1 - barIdx) : 0;
    const col = dp >= 0 ? 'var(--up)' : 'var(--down)';
    const dn = ensureDistNodes(inst, distEl);
    const prec = opts.prec != null ? opts.prec : inst.prec;
    const mode = opts.mode || 'std';
    dn.pp.textContent = (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%';
    dn.pp.style.color = col;
    dn.dp.textContent = (dp >= 0 ? '+' : '-') + fmtPx(Math.abs(dp), prec, mode);
    dn.dp.style.color = col;
    dn.nb.textContent = nb > 0 ? `${nb}根` : '';
    dn.nb.style.display = nb > 0 ? '' : 'none';

    let rw = 62;
    try {
      const w = inst.chart?.priceScale?.('right')?.width?.();
      if (Number.isFinite(w) && w > 30) rw = Math.max(54, Math.round(w));
    } catch {}
    const wStr = (rw - 2) + 'px';
    if (distEl.style.width !== wStr) distEl.style.width = wStr;
    const tagH = nb > 0 ? 44 : 32;
    const top = (pt.y > pane0H - tagH - 18) ? Math.max(4, pt.y - tagH - 13) : (pt.y + 13);
    distEl.style.top = Math.round(top) + 'px';
    if (distEl.style.display !== 'block') distEl.style.display = 'block';
  }

  // ==================== 统一「以损定杠杆（不限倍数）」开仓算仓引擎 ====================
  // 主图快速下单条、加密复盘、下钻开单三端共用单一真理：
  // 1) 目标止损额 = 账户净值 * (riskPct / 100)，名义仓位 = 目标止损额 / 止损距离
  // 2) 基准保证金 = targetMargin > 0 ? min(avail, targetMargin) : avail
  // 3) 逐仓防先爆仓保护：若基准保证金 <= 目标止损额，自动抬升至 min(avail, round(targetLossU * 1.05))
  // 4) 直接以损定杠杆（无倍数上限）：
  //    - 若 notionalU <= marginBase：leverage = 1，margin 缩至 notionalU（宽损不白锁多余本金）
  //    - 若 notionalU > marginBase：margin = marginBase，leverage = +(notionalU / margin).toFixed(2)
  //      数学保证 stopDist * leverage = targetLossU / margin < 1，永不先于止损爆仓
  const STOP_RISK_PRESETS = Object.freeze([2, 5, 10, 20, 25]);
  const STOP_RISK_STORAGE_KEY = 'chanlun.qo.riskPct.v1';

  function fmtLev(lev) {
    const n = Number(lev);
    if (!Number.isFinite(n) || n <= 0) return '1x';
    const rounded = +n.toFixed(2);
    return `${rounded}x`;
  }

  function loadStopRiskPct(fallback = 10) {
    try {
      if (typeof localStorage === 'undefined') return fallback;
      const v = Number(localStorage.getItem(STOP_RISK_STORAGE_KEY));
      if (Number.isFinite(v) && v > 0 && v <= 100) return +v.toFixed(2);
    } catch {}
    return fallback;
  }

  function saveStopRiskPct(pct) {
    const v = Number(pct);
    if (!Number.isFinite(v) || v <= 0 || v > 100) return;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STOP_RISK_STORAGE_KEY, String(+v.toFixed(2)));
      }
    } catch {}
  }

  function calcStopRiskSizing({
    equity,
    availMargin = null,
    targetMargin = null,
    riskPct,
    entry,
    stop,
    side = '多',
    maxLeverage = Infinity,
    minMargin = 1,
    marginDecimals = 0,
  } = {}) {
    const eq = Number(equity);
    const rp = Number(riskPct);
    const en = Number(entry);
    const st = Number(stop);
    const maxLev = (maxLeverage === Infinity || maxLeverage == null)
      ? Infinity
      : Math.max(1, Number(maxLeverage) || Infinity);
    const availRaw = availMargin != null && Number.isFinite(Number(availMargin)) ? Number(availMargin) : eq;
    const dec = Math.max(0, Math.min(2, Math.floor(Number(marginDecimals) || 0)));
    const pow = Math.pow(10, dec);
    const floorM = v => Math.floor(v * pow + 1e-9) / pow;
    const roundM = v => Math.round(v * pow) / pow;
    const avail = Math.max(0, floorM(availRaw));
    const minM = Math.max(0.01, Number(minMargin) || 1);
    const dir = side === '空' ? -1 : 1;

    if (!Number.isFinite(eq) || eq <= 0) return { valid: false, error: '当前账户净值无效' };
    if (!(avail > 0) || avail < Math.min(minM, 1)) return { valid: false, error: `可用保证金不足（可用 ${avail}U）` };
    if (!Number.isFinite(en) || en <= 0 || !Number.isFinite(st) || st <= 0) {
      return { valid: false, error: '请先选择有效止损位再按止损比例定杠杆' };
    }
    const riskPerUnit = (en - st) * dir;
    if (riskPerUnit <= 0) {
      return { valid: false, error: side === '空' ? '空单止损须高于开仓价' : '多单止损须低于开仓价' };
    }
    if (!Number.isFinite(rp) || rp <= 0) return { valid: false, error: '止损占比须大于 0%' };

    const stopDist = riskPerUnit / en;
    const stopDistPct = stopDist * 100;
    const targetLossU = eq * (rp / 100);
    const notionalU = targetLossU / stopDist;

    const rawTargetM = (targetMargin != null && targetMargin !== '' && Number.isFinite(Number(targetMargin)) && Number(targetMargin) > 0)
      ? Number(targetMargin)
      : null;
    let marginBase = rawTargetM != null ? Math.min(avail, rawTargetM) : avail;

    // 逐仓防先爆仓保护：若基准保证金 <= 目标止损额，自动抬升保证金至 targetLossU * 1.05（不超过可用余额）
    let marginLiftedForSafety = false;
    if (marginBase <= targetLossU + 1e-9) {
      const lifted = Math.min(avail, Math.max(minM, roundM(targetLossU * 1.05)));
      if (lifted > marginBase + 1e-9) {
        marginBase = lifted;
        marginLiftedForSafety = true;
      }
    }

    const availInsufficientForLoss = avail <= targetLossU + 1e-9;
    let margin;
    let lev;
    let cappedByMaxLev = false;

    if (notionalU <= marginBase + 1e-9) {
      // 止损较宽：1x 即可覆盖且只锁所需本金，不白占多余保证金
      lev = 1;
      margin = Math.max(minM, Math.min(avail, roundM(notionalU)));
    } else {
      margin = Math.max(minM, Math.min(avail, roundM(marginBase)));
      let desiredLev = notionalU / margin;
      // 若连全部可用保证金都不及目标止损额，压到逐仓安全上限（0.99 / stopDist）防先于止损爆仓，并标记 cappedByAvail
      if (availInsufficientForLoss) {
        const safeCapLev = Math.max(1, +((0.99 / stopDist).toFixed(2)));
        if (desiredLev > safeCapLev) desiredLev = safeCapLev;
      }
      if (Number.isFinite(maxLev) && desiredLev > maxLev + 1e-6) {
        desiredLev = maxLev;
        cappedByMaxLev = true;
      }
      lev = Math.max(1, +desiredLev.toFixed(2));
    }

    const actualNotionalU = margin * lev;
    const actualLossU = actualNotionalU * stopDist;
    const actualRiskPct = eq > 0 ? (actualLossU / eq) * 100 : 0;
    const cappedByAvail = availInsufficientForLoss || cappedByMaxLev;
    const liqBeforeStop = stopDist * lev >= 1 - 1e-9;

    return {
      valid: true,
      riskPct: rp,
      stopDistPct: +stopDistPct.toFixed(2),
      targetLossU: +targetLossU.toFixed(2),
      notionalU: +actualNotionalU.toFixed(2),
      leverage: lev,
      margin,
      actualLossU: +actualLossU.toFixed(2),
      actualRiskPct: +actualRiskPct.toFixed(2),
      cappedByAvail,
      liqBeforeStop,
      marginLiftedForSafety,
    };
  }

  function fmtCompactMargin(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '0U';
    if (n >= 1000) return `${(n / 1000).toFixed(1)}kU`;
    return `${Math.round(n)}U`;
  }

  function formatStopRiskToast(sz, extra = '') {
    if (!sz || !sz.valid) return sz?.error || '无法定杠杆';
    const mTxt = `${sz.margin.toLocaleString('en-US')}U`;
    const levTxt = fmtLev(sz.leverage);
    const suffix = extra ? ` · ${extra}` : '';
    if (sz.cappedByAvail) {
      return `⚠ 损 ${sz.riskPct}% · 本金封顶 ${mTxt} · 自动 ${levTxt}${suffix}`;
    }
    return `✓ 损 ${sz.riskPct}% · 自动 ${levTxt} · 本金 ${mTxt}${suffix}`;
  }

  function niceAxisTicks(minV, maxV, targetCount = 5) {
    let lo = Number(minV), hi = Number(maxV);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { min: 0, max: 1, ticks: [0, 1] };
    if (lo > hi) { const tmp = lo; lo = hi; hi = tmp; }
    if (Math.abs(hi - lo) < 1e-9) {
      const pad = Math.max(Math.abs(lo) * 0.05, 1);
      lo -= pad;
      hi += pad;
    }
    const rawStep = (hi - lo) / Math.max(2, targetCount - 1);
    const pow = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const norm = rawStep / pow;
    const mult = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
    const step = mult * pow;
    const tMin = Math.floor(lo / step) * step;
    const tMax = Math.ceil(hi / step) * step;
    const ticks = [];
    const maxLoop = 20;
    for (let i = 0; i <= maxLoop; i++) {
      const v = +(tMin + i * step).toPrecision(10);
      ticks.push(Math.abs(v) < step * 1e-9 ? 0 : v);
      if (v >= tMax - step * 1e-6) break;
    }
    return { min: ticks[0], max: ticks[ticks.length - 1], step, ticks };
  }

  function analyzeEquityCurve(spec = {}) {
    const rawPts = Array.isArray(spec.points) ? spec.points : [];
    const inferredMode = spec.mode === 'pnl' ? 'pnl' : (spec.mode === 'equity' ? 'equity' : (Number(spec.base) > 0 ? 'equity' : 'pnl'));
    const xUnit = spec.xUnit || (inferredMode === 'equity' ? '步' : '笔');
    const unit = spec.unit || 'U';
    const firstRaw = rawPts[0];
    const firstVal = typeof firstRaw === 'number'
      ? firstRaw
      : Number(firstRaw?.y ?? firstRaw?.eq ?? firstRaw?.cumPnl ?? firstRaw?.cum ?? 0);
    const base = Number.isFinite(Number(spec.base))
      ? Number(spec.base)
      : (inferredMode === 'equity' ? (Number.isFinite(firstVal) && firstVal > 0 ? firstVal : 100000) : 0);

    const points = [];
    let runPeak = inferredMode === 'equity' ? base : 0;
    let runPeakIdx = 0;
    let maxDdU = 0, maxDdPct = 0, maxDdStartIdx = 0, maxDdEndIdx = 0;
    let cfPeak = base, cfMaxDdPct = 0, cfMaxDdU = 0;
    let peakIdx = 0, troughIdx = 0;
    let hasCf = false;
    let prevY = base;

    for (let i = 0; i < rawPts.length; i++) {
      const p = rawPts[i];
      const isNum = typeof p === 'number';
      const y = isNum ? p : Number(p?.y ?? p?.eq ?? p?.cumPnl ?? p?.cum);
      if (!Number.isFinite(y)) continue;
      const idx = points.length;
      const cfRaw = isNum ? null : (p?.cf != null && Number.isFinite(Number(p.cf)) ? Number(p.cf) : null);
      if (cfRaw != null && Math.abs(cfRaw - y) > 0.01) hasCf = true;
      const x = isNum ? idx : (Number.isFinite(Number(p?.x ?? p?.step ?? p?.i)) ? Number(p.x ?? p.step ?? p.i) : idx);
      const explicitDelta = isNum ? null : (p?.delta ?? p?.pnlU ?? p?.pnl);
      const delta = Number.isFinite(Number(explicitDelta)) ? Number(explicitDelta) : (idx === 0 ? y - base : y - prevY);
      prevY = y;

      if (idx === 0) {
        runPeak = inferredMode === 'equity' ? Math.max(base, y) : Math.max(0, y);
        runPeakIdx = 0;
        cfPeak = cfRaw != null ? Math.max(base, cfRaw) : base;
      } else if (y > runPeak) {
        runPeak = y;
        runPeakIdx = idx;
      }
      const ddAbs = Math.max(0, runPeak - y);
      const ddPctVal = runPeak > 0 ? (ddAbs / runPeak) * 100 : null;
      if (inferredMode === 'equity' && ddPctVal != null) {
        if (ddPctVal > maxDdPct) {
          maxDdPct = ddPctVal;
          maxDdU = ddAbs;
          maxDdStartIdx = runPeakIdx;
          maxDdEndIdx = idx;
        }
      } else if (ddAbs > maxDdU) {
        maxDdU = ddAbs;
        maxDdPct = ddPctVal ?? 0;
        maxDdStartIdx = runPeakIdx;
        maxDdEndIdx = idx;
      }

      if (cfRaw != null) {
        if (cfRaw > cfPeak) cfPeak = cfRaw;
        const cDd = Math.max(0, cfPeak - cfRaw);
        if (cDd > cfMaxDdU) cfMaxDdU = cDd;
        if (cfPeak > 0) cfMaxDdPct = Math.max(cfMaxDdPct, (cDd / cfPeak) * 100);
      }

      const defaultLabel = !isNum && p?.label
        ? String(p.label)
        : (xUnit === '步' ? `T+${Number.isInteger(x) ? x : +x.toFixed(1)}` : (idx === 0 && inferredMode === 'pnl' && y === 0 ? '起点' : `第${idx}笔`));
      const pct = base > 0 ? ((y - base) / base) * 100 : null;
      const cfPct = base > 0 && cfRaw != null ? ((cfRaw - base) / base) * 100 : null;

      points.push({
        idx,
        x,
        y,
        cf: cfRaw,
        pct,
        cfPct,
        delta,
        ddU: -ddAbs,
        ddPct: ddPctVal != null ? -ddPctVal : null,
        label: defaultLabel,
        meta: !isNum && p?.meta ? String(p.meta) : '',
        flagged: !isNum && !!p?.flagged,
      });

      if (y > points[peakIdx].y) peakIdx = idx;
      if (y < points[troughIdx].y) troughIdx = idx;
    }

    const n = points.length;
    const last = n ? points[n - 1] : null;
    const first = n ? points[0] : null;
    const lastY = last ? last.y : base;
    const netU = lastY - base;
    const netPct = base > 0 ? (netU / base) * 100 : null;
    const cfLastY = hasCf && last && last.cf != null ? last.cf : null;
    const cfDiffU = cfLastY != null ? lastY - cfLastY : null;

    return {
      mode: inferredMode,
      base,
      unit,
      xUnit,
      n,
      points,
      firstY: first ? first.y : base,
      lastY,
      netU,
      netPct,
      peakIdx: n ? peakIdx : 0,
      peakY: n ? points[peakIdx].y : base,
      troughIdx: n ? troughIdx : 0,
      troughY: n ? points[troughIdx].y : base,
      maxDdU,
      maxDdPct,
      maxDdStartIdx,
      maxDdEndIdx,
      hasCf,
      cfLastY,
      cfDiffU,
      cfMaxDdU,
      cfMaxDdPct,
    };
  }

  const WORKSPACE_BACKUP_FORMAT = 'chanlun-full-backup-v1';
  const WORKSPACE_SAFE_KEYS = Object.freeze([
    'chan_journal_v1',
    'chan_account_v2',
    'chan_replay_positions_v1',
    'chan_replay_state_v1',
    'chan_replay_coverage_v1',
    'chan_trainer_recent_v1',
    'chanlun.quick.templates.v1',
    'chanlun.journal.sizing.v1',
    'chanlun.tags.catalog.v1',
    'chanlun.tags.customAliasMap.v1',
    'chan.holding.progress.v1',
    'chan.qbank.questions.v1',
    'chan.qbank.logicTags.v1',
    'chanlun.logic.cards.v1',
    'chanlun.logic.patterns.v1',
    'chanlun.logic.taboos.v1',
    'chanlun.logic.sbg.v1',
    'chanlun.logic.prefs.v1',
    'chanlun.struct.v1',
    'chanlun.struct.prefs.v1',
    'chanlun.ann.v1',
    'chanlun.shelf.reviews.v1',
    'chanlun.shelf.cfg.v4',
    'chanlun.shelf.on',
    'chanlun.shelf.on.v1',
    'chanlun.shelf.autonext',
    'chanlun.shelf.autonext.v1',
    'chanlun.cover67.indicator.v1',
    'chanlun.macd3seg.v3',
    'chanlun.ctx.earn.v1',
    'chan.crypto_drill.prefs.v1',
    'chan.crypto_drill.draft.v1',
    'chan.trader_replay.annotations.v1',
    'chan.trader_replay.custom_tags.v1',
    'chan.trader_replay.prefs.v1',
    'chan_drawings_v2',
    'mr_practice_goals_v1',
    'mr_practice_goals_celebrated_v1',
    'chanlun.mirrorHelpfulness.v1',
    'chanlun.auditDock.pos.v1',
    'chanlun.auditDock.size.v1',
    'chanlun.auditDock.autoNext.v1',
    'chanlun.qo.riskPct.v1',
    'chanlun.weekendHighlight.v1',
    'chanlun.tradeMarks.mode.v1',
    'chanlun.posWidget.pos.v2',
    'chanlun.review_calendar.prefs.v1',
    'chanlun.theme.v1',
    'chanlun.ma.periods.v1',
    'chanlun.pane.stretch.v2',
    'chanlun.side.width.v1',
    'chanlun.side.collapsed',
    'chanlun.quick.min.v1',
    'chanlun.cov.rail.v1',
    'chanlun.cov.atlas.v1',
    'chan_drill_macd_v1',
  ]);
  const _SAFE_KEY_SET = new Set(WORKSPACE_SAFE_KEYS);

  function isSafeBackupStorageKey(key) {
    if (typeof key !== 'string' || !key || key.length > 120) return false;
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return false;
    const low = key.toLowerCase();
    if (low.includes('token') || low.includes('gist.sync') || low.includes('secret')) return false;
    if (_SAFE_KEY_SET.has(key)) return true;
    if (key.startsWith('chan_drawings_v2:') && key.length <= 64) return true;
    return false;
  }

  function validateWorkspaceBackup(doc) {
    if (!doc || typeof doc !== 'object') return { ok: false, error: '备份文件不是有效的 JSON 对象' };
    if (doc.format !== WORKSPACE_BACKUP_FORMAT || doc.version !== 1) {
      return { ok: false, error: '不支持的备份格式或版本号' };
    }
    const sessions = Array.isArray(doc.sessions) ? doc.sessions.filter(s => s && typeof s === 'object' && s.id != null) : [];
    const storage = Object.create(null);
    if (doc.storage && typeof doc.storage === 'object' && !Array.isArray(doc.storage)) {
      for (const [k, v] of Object.entries(doc.storage)) {
        if (!isSafeBackupStorageKey(k)) continue;
        if (typeof v === 'string' && v.length <= 8 * 1024 * 1024) storage[k] = v;
      }
    }
    const tagCatalog = doc.tagCatalog && typeof doc.tagCatalog === 'object' ? doc.tagCatalog : null;
    const qbankCases = Array.isArray(doc.qbankCases) ? doc.qbankCases.filter(c => c && typeof c === 'object' && c.id) : [];
    const traderAnnotations = doc.traderAnnotations && typeof doc.traderAnnotations === 'object' ? doc.traderAnnotations : null;
    return { ok: true, sessions, storage, tagCatalog, qbankCases, traderAnnotations };
  }

  function _itemUpdatedTs(x) {
    if (!x || typeof x !== 'object') return 0;
    return Math.max(Number(x.updatedAt) || 0, Number(x.savedAt) || 0, Number(x.createdAt) || 0, Number(x.ts) || 0);
  }

  function _mergeArrayById(a, b, idFn) {
    const byId = new Map();
    const order = [];
    for (const item of a) {
      const k = idFn(item);
      byId.set(k, item);
      order.push(k);
    }
    let added = 0, updated = 0;
    for (const item of b) {
      const k = idFn(item);
      if (!byId.has(k)) {
        byId.set(k, item);
        order.push(k);
        added++;
      } else {
        const cur = byId.get(k);
        const curTs = _itemUpdatedTs(cur);
        const incTs = _itemUpdatedTs(item);
        const curHist = Array.isArray(cur?.history) ? cur.history.length : 0;
        const incHist = Array.isArray(item?.history) ? item.history.length : 0;
        const curReps = Number(cur?.reps) || 0;
        const incReps = Number(item?.reps) || 0;
        if (incTs > curTs || (incTs === curTs && (incHist > curHist || incReps > curReps))) {
          byId.set(k, item);
          updated++;
        }
      }
    }
    return { changed: added > 0 || updated > 0, list: order.map(k => byId.get(k)), added, updated };
  }

  function _mergeObjectMap(a, b) {
    const out = { ...a };
    let changed = false;
    for (const [k, bv] of Object.entries(b)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (!(k in out) || out[k] == null || out[k] === '') {
        out[k] = bv;
        changed = true;
      } else if (Array.isArray(out[k]) && Array.isArray(bv)) {
        const r = _mergeArrayById(out[k], bv, x => x?.id || x?.key || JSON.stringify(x));
        if (r.changed) { out[k] = r.list; changed = true; }
      } else if (typeof out[k] === 'object' && typeof bv === 'object' && !Array.isArray(out[k]) && !Array.isArray(bv)) {
        const curTs = _itemUpdatedTs(out[k]);
        const incTs = _itemUpdatedTs(bv);
        if (incTs > curTs) {
          out[k] = { ...out[k], ...bv };
          changed = true;
        } else if (curTs === 0 && incTs === 0) {
          const sub = _mergeObjectMap(out[k], bv);
          if (sub.changed) { out[k] = sub.value; changed = true; }
        }
      }
    }
    return { changed, value: out };
  }

  function _mergeHoldingProgressFallback(a, b) {
    const la = a && typeof a === 'object' ? a : {};
    const lb = b && typeof b === 'object' ? b : {};
    const notes = { ...(la.notes || {}) };
    let changed = false;
    for (const [id, bn] of Object.entries(lb.notes || {})) {
      const an = notes[id];
      if (!an) { notes[id] = bn; changed = true; continue; }
      const at = Number(an.updatedAt) || 0, bt = Number(bn.updatedAt) || 0;
      if (bt > at) {
        notes[id] = { ...an, ...bn };
        changed = true;
      } else if (bt === at) {
        const mergedScenes = [...new Set([...(Array.isArray(an.sceneTags) ? an.sceneTags : []), ...(Array.isArray(bn.sceneTags) ? bn.sceneTags : [])])];
        const next = {
          ...bn,
          ...an,
          valueTier: an.valueTier || bn.valueTier || '',
          sceneTags: mergedScenes,
        };
        if (JSON.stringify(next) !== JSON.stringify(an)) { notes[id] = next; changed = true; }
      }
    }
    const curationUpdatedAt = { ...(la.curationUpdatedAt || {}) };
    const curation = { ...(la.curation || {}) };
    const allCurIds = new Set([...Object.keys(curation), ...Object.keys(lb.curation || {})]);
    for (const id of allCurIds) {
      const lv = curation[id], rv = lb.curation?.[id];
      if (rv === undefined || lv === rv) continue;
      if (lv === undefined) {
        curation[id] = rv;
        if (lb.curationUpdatedAt?.[id]) curationUpdatedAt[id] = lb.curationUpdatedAt[id];
        changed = true;
        continue;
      }
      const lt = Number(la.curationUpdatedAt?.[id]) || Number(la.notes?.[id]?.updatedAt) || 0;
      const rt = Number(lb.curationUpdatedAt?.[id]) || Number(lb.notes?.[id]?.updatedAt) || 0;
      if (rt > lt || (rt === lt && rv === 'approved' && lv !== 'approved')) {
        curation[id] = rv;
        curationUpdatedAt[id] = Math.max(lt, rt);
        changed = true;
      }
    }
    const runKey = r => `${r?.id || ''}|${r?.at || 0}|${r?.via || ''}`;
    const seenRuns = new Set((la.runs || []).map(runKey));
    const runs = Array.isArray(la.runs) ? la.runs.slice() : [];
    for (const r of (Array.isArray(lb.runs) ? lb.runs : [])) {
      const k = runKey(r);
      if (!seenRuns.has(k)) { seenRuns.add(k); runs.push(r); changed = true; }
    }
    runs.sort((x, y) => (Number(y?.at) || 0) - (Number(x?.at) || 0));
    const triage = { ...(la.triage || {}) };
    for (const [k, v] of Object.entries(lb.triage || {})) {
      const curV = triage[k];
      if (typeof v === 'number' || typeof curV === 'number') {
        const nextN = Math.max(Number(curV) || 0, Number(v) || 0);
        if (nextN !== curV) {
          triage[k] = nextN;
          changed = true;
        }
      } else if (!curV || (Number(v?.updatedAt) || 0) > (Number(curV?.updatedAt) || 0)) {
        triage[k] = v;
        changed = true;
      }
    }
    const tombstones = {
      cases: { ...(la.tombstones?.cases || {}) },
      questions: { ...(la.tombstones?.questions || {}) },
    };
    for (const bucket of ['cases', 'questions']) {
      for (const [k, v] of Object.entries(lb.tombstones?.[bucket] || {})) {
        const nv = Number(v) || 0;
        if (nv > (Number(tombstones[bucket][k]) || 0)) {
          tombstones[bucket][k] = nv;
          changed = true;
        }
      }
    }
    const out = { ...lb, ...la, notes, runs: runs.slice(0, 1200), curation, curationUpdatedAt, triage, tombstones };
    return { changed: changed || JSON.stringify(out) !== JSON.stringify(la), value: out };
  }

  function mergeStorageValue(key, localRaw, incomingRaw) {
    if (typeof incomingRaw !== 'string' || !incomingRaw) return { changed: false, value: localRaw };
    if (localRaw == null || localRaw === '') return { changed: true, value: incomingRaw };
    if (localRaw === incomingRaw) return { changed: false, value: localRaw };
    try {
      if (key === 'chan_journal_v1') {
        const a = JSON.parse(localRaw), b = JSON.parse(incomingRaw);
        if (!Array.isArray(a) || !Array.isArray(b)) return { changed: false, value: localRaw };
        const sig = r => `${r?.pid ?? ''}|${r?.symbol || ''}|${r?.entry_ts ?? r?.entry_time ?? ''}|${r?.exit_ts ?? r?.exit_time ?? ''}|${r?.side || ''}|${r?.pnl_u ?? ''}`;
        const seen = new Set(a.map(sig));
        const merged = a.slice();
        let added = 0;
        for (const row of b) {
          const k = sig(row);
          if (!seen.has(k)) { seen.add(k); merged.push(row); added++; }
        }
        return added ? { changed: true, value: JSON.stringify(merged), added } : { changed: false, value: localRaw };
      }
      if (key === 'chanlun.quick.templates.v1' || key === 'chan.qbank.questions.v1' || key === 'chan.qbank.logicTags.v1') {
        const a = JSON.parse(localRaw), b = JSON.parse(incomingRaw);
        if (!Array.isArray(a) || !Array.isArray(b)) return { changed: false, value: localRaw };
        const r = _mergeArrayById(a, b, x => (typeof x === 'string' ? x : (x?.id || x?.name || JSON.stringify(x))));
        return r.changed ? { changed: true, value: JSON.stringify(r.list), added: r.added, updated: r.updated } : { changed: false, value: localRaw };
      }
      if (key === 'chan_trainer_recent_v1') {
        const a = JSON.parse(localRaw), b = JSON.parse(incomingRaw);
        if (!Array.isArray(a) || !Array.isArray(b)) return { changed: false, value: localRaw };
        const sig = x => `${x?.sym || ''}|${x?.tf || ''}|${Math.round(Number(x?.ts) || 0)}`;
        const seen = new Set(a.map(sig));
        const merged = a.slice();
        let added = 0;
        for (const item of b) {
          const k = sig(item);
          if (!seen.has(k)) { seen.add(k); merged.push(item); added++; }
        }
        return added ? { changed: true, value: JSON.stringify(merged.slice(0, 60)), added } : { changed: false, value: localRaw };
      }
      if (key === 'chan.holding.progress.v1') {
        const a = JSON.parse(localRaw), b = JSON.parse(incomingRaw);
        const r = _mergeHoldingProgressFallback(a, b);
        return r.changed ? { changed: true, value: JSON.stringify(r.value) } : { changed: false, value: localRaw };
      }
      if (key === 'chan_replay_coverage_v1') {
        const a = JSON.parse(localRaw), b = JSON.parse(incomingRaw);
        const cc = typeof root !== 'undefined' ? root.CoverageCore : null;
        if (cc?.mergeCoverageStores) {
          const merged = cc.mergeCoverageStores(a, b);
          const out = JSON.stringify(merged);
          return out !== localRaw ? { changed: true, value: out } : { changed: false, value: localRaw };
        }
        if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
          const r = _mergeObjectMap(a, b);
          return r.changed ? { changed: true, value: JSON.stringify(r.value) } : { changed: false, value: localRaw };
        }
      }
      if (
        key === 'chanlun.logic.patterns.v1' ||
        key === 'chanlun.logic.taboos.v1' ||
        key === 'chanlun.logic.cards.v1' ||
        key === 'chanlun.logic.sbg.v1' ||
        key === 'chanlun.struct.v1' ||
        key === 'chanlun.ann.v1' ||
        key === 'chanlun.shelf.reviews.v1' ||
        key === 'chanlun.tags.customAliasMap.v1' ||
        key === 'chanlun.mirrorHelpfulness.v1' ||
        key === 'chan_drawings_v2' ||
        key.startsWith('chan_drawings_v2:')
      ) {
        const a = JSON.parse(localRaw), b = JSON.parse(incomingRaw);
        if (Array.isArray(a) && Array.isArray(b)) {
          const r = _mergeArrayById(a, b, x => (typeof x === 'string' ? x : (x?.id || x?.key || x?.name || JSON.stringify(x))));
          return r.changed ? { changed: true, value: JSON.stringify(r.list), added: r.added } : { changed: false, value: localRaw };
        }
        if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
          const r = _mergeObjectMap(a, b);
          return r.changed ? { changed: true, value: JSON.stringify(r.value) } : { changed: false, value: localRaw };
        }
      }
      if (key === 'mr_practice_goals_v1') {
        const a = JSON.parse(localRaw), b = JSON.parse(incomingRaw);
        if (a && b && typeof a === 'object' && typeof b === 'object') {
          if ((Number(b.updatedAt) || 0) > (Number(a.updatedAt) || 0)) {
            return { changed: true, value: incomingRaw };
          }
        }
      }
    } catch {
      return { changed: false, value: localRaw };
    }
    // 非结构化配置类键：保留本机非空配置，不做破坏性覆盖
    return { changed: false, value: localRaw };
  }

  /**
   * Field-level lossless merge for two PracticeStore sessions sharing the same ID.
   * Merges tradeAudits (per posKey by updatedAt), missedSpots (per id with deletedSpotIds tombstones),
   * drillEval (by updatedAt), regimeTag (by regimeConfirmedAt), and preserves local heavy bars/openPositions.
   */
  function mergeSessionFields(localS, remoteS) {
    if (!localS) return remoteS ? { ...remoteS } : null;
    if (!remoteS) return { ...localS };
    const lt = Number(localS.savedAt) || Number(localS.ts) || 0;
    const rt = Number(remoteS.savedAt) || Number(remoteS.ts) || 0;
    const win = rt > lt ? remoteS : localS;
    const lose = rt > lt ? localS : remoteS;
    const out = { ...lose, ...win };
    out.savedAt = Math.max(Number(localS.savedAt) || 0, Number(remoteS.savedAt) || 0) || out.savedAt || Date.now();

    // Preserve heavy local research bars/barsBySym if winner doesn't carry them
    const wRes = win.research && typeof win.research === 'object' ? win.research : null;
    const lRes = lose.research && typeof lose.research === 'object' ? lose.research : null;
    if (wRes || lRes) {
      const mergedRes = { ...(lRes || {}), ...(wRes || {}) };
      if (!mergedRes.bars?.length && lRes?.bars?.length) mergedRes.bars = lRes.bars;
      if (!mergedRes.barsBySym && lRes?.barsBySym) mergedRes.barsBySym = lRes.barsBySym;
      if (!mergedRes.repeatOf && lRes?.repeatOf) mergedRes.repeatOf = lRes.repeatOf;
      out.research = mergedRes;
    }

    // Preserve openPositions for interrupted sessions so margin is never evaporated
    if (out.cond === '中断') {
      if ((!Array.isArray(out.openPositions) || !out.openPositions.length) && Array.isArray(lose.openPositions) && lose.openPositions.length) {
        out.openPositions = lose.openPositions;
      }
    }

    // Preserve repeatOfSessionId
    if (out.repeatOfSessionId == null && lose.repeatOfSessionId != null) {
      out.repeatOfSessionId = lose.repeatOfSessionId;
    }

    // Merge tradeAudits per posKey by updatedAt
    const la = localS.tradeAudits && typeof localS.tradeAudits === 'object' ? localS.tradeAudits : {};
    const ra = remoteS.tradeAudits && typeof remoteS.tradeAudits === 'object' ? remoteS.tradeAudits : {};
    const auditKeys = new Set([...Object.keys(la), ...Object.keys(ra)]);
    if (auditKeys.size) {
      const mergedAudits = {};
      for (const pk of auditKeys) {
        const a = la[pk], b = ra[pk];
        if (!a) { mergedAudits[pk] = b; continue; }
        if (!b) { mergedAudits[pk] = a; continue; }
        const at = Number(a.updatedAt) || 0;
        const bt = Number(b.updatedAt) || 0;
        let chosen;
        if (bt > at) chosen = { ...a, ...b };
        else if (at > bt) chosen = { ...b, ...a };
        else chosen = (b.completed && !a.completed) ? { ...a, ...b } : { ...b, ...a };
        if (a.importedToQBank || b.importedToQBank) {
          chosen.importedToQBank = true;
          chosen.importedCaseId = chosen.importedCaseId || a.importedCaseId || b.importedCaseId || null;
        }
        mergedAudits[pk] = chosen;
      }
      out.tradeAudits = mergedAudits;
    }

    // Merge deletedSpotIds tombstones + missedSpots per id
    const delSpots = { ...(localS.deletedSpotIds || {}), ...(remoteS.deletedSpotIds || {}) };
    for (const [sid, ts] of Object.entries(remoteS.deletedSpotIds || {})) {
      delSpots[sid] = Math.max(Number(delSpots[sid]) || 0, Number(ts) || 0);
    }
    if (Object.keys(delSpots).length) out.deletedSpotIds = delSpots;

    const lSpots = Array.isArray(localS.missedSpots) ? localS.missedSpots : [];
    const rSpots = Array.isArray(remoteS.missedSpots) ? remoteS.missedSpots : [];
    if (lSpots.length || rSpots.length) {
      const spotKey = sp => sp?.id || `${sp?.sym || ''}|${sp?.tf || ''}|${sp?.ts || 0}|${sp?.kind || ''}`;
      const byId = new Map();
      for (const sp of [...lSpots, ...rSpots]) {
        if (!sp || typeof sp !== 'object') continue;
        const k = spotKey(sp);
        const spTs = Math.max(Number(sp.updatedAt) || 0, Number(sp.createdAt) || 0);
        if (delSpots[k] && Number(delSpots[k]) >= spTs) continue;
        const prev = byId.get(k);
        if (!prev) {
          byId.set(k, { ...sp });
        } else {
          const prevTs = Math.max(Number(prev.updatedAt) || 0, Number(prev.createdAt) || 0);
          const merged = spTs >= prevTs ? { ...prev, ...sp } : { ...sp, ...prev };
          if (prev.importedToQBank || sp.importedToQBank) {
            merged.importedToQBank = true;
            merged.importedCaseId = merged.importedCaseId || prev.importedCaseId || sp.importedCaseId || null;
          }
          byId.set(k, merged);
        }
      }
      out.missedSpots = [...byId.values()].sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
    }

    // Merge drillEval by updatedAt (preserving autoStats if only one side computed it)
    const le = localS.drillEval && typeof localS.drillEval === 'object' ? localS.drillEval : null;
    const re = remoteS.drillEval && typeof remoteS.drillEval === 'object' ? remoteS.drillEval : null;
    if (le || re) {
      if (!le) out.drillEval = re;
      else if (!re) out.drillEval = le;
      else {
        const letTs = Number(le.updatedAt) || 0;
        const retTs = Number(re.updatedAt) || 0;
        const ew = retTs > letTs ? re : le;
        const el = retTs > letTs ? le : re;
        out.drillEval = { ...el, ...ew, autoStats: ew.autoStats || el.autoStats || null };
      }
    }

    // Merge regimeTag by regimeConfirmedAt
    const lrc = Number(localS.regimeConfirmedAt) || 0;
    const rrc = Number(remoteS.regimeConfirmedAt) || 0;
    if (rrc > lrc && remoteS.regimeTag) {
      out.regimeTag = remoteS.regimeTag;
      out.regimeConfirmedAt = rrc;
    } else if (lrc > rrc && localS.regimeTag) {
      out.regimeTag = localS.regimeTag;
      out.regimeConfirmedAt = lrc;
    } else if (!out.regimeTag && lose.regimeTag) {
      out.regimeTag = lose.regimeTag;
      out.regimeConfirmedAt = lose.regimeConfirmedAt || null;
    }

    return out;
  }

  // ==================== 共享画线组件适配层（练习模式 & 加密复盘共用 DrawingManager） ====================
  const DRAW_TOOL_KIND = Object.freeze({
    trend: 'trend-line',
    hline: 'horizontal-line',
    sandr: 'horizontal-line',
    fib: 'fib-retracement',
    poly: 'polyline',
  });
  const DRAW_KIND_TOOL = Object.freeze({
    'trend-line': 'trend',
    'horizontal-line': 'hline',
    'fib-retracement': 'fib',
    'polyline': 'poly',
  });
  const DRAW_TOOL_LABEL = Object.freeze({
    none: '选择/编辑',
    trend: '趋势线',
    hline: '水平线',
    sandr: '水平线',
    fib: '斐波那契',
    poly: '折线',
  });

  function createDrawingManager(chart, series, hostEl, opts = {}) {
    const lib = typeof LightweightChartsDrawing !== 'undefined'
      ? LightweightChartsDrawing
      : (typeof window !== 'undefined' ? window.LightweightChartsDrawing : null);
    if (!lib || !chart || !series) return null;
    if (typeof series.getPane !== 'function' && hostEl) {
      const pane = { paneIndex: () => 0, getHTMLElement: () => hostEl };
      series.getPane = () => pane;
    }
    const mgr = new lib.DrawingManager(chart, series, {
      magnet: opts.magnet || 'off',
      fontFamily: opts.fontFamily || 'system-ui, -apple-system, sans-serif',
    });
    let onCtx = null;
    if (hostEl && opts.rightClickCancel !== false) {
      onCtx = e => {
        const tool = mgr.tool?.();
        const hasSel = (mgr.selection?.() || []).length > 0;
        if (!tool && !hasSel) return;
        e.preventDefault();
        if (tool) {
          mgr.setTool(null);
          opts.onCancelTool?.();
        } else {
          mgr.select?.([]);
          opts.onClearSelection?.();
        }
      };
      hostEl.addEventListener('contextmenu', onCtx);
    }
    return {
      mgr,
      setTool(tool) {
        mgr.setTool(tool ? (DRAW_TOOL_KIND[tool] || null) : null);
      },
      count() {
        return mgr.drawings?.()?.length || 0;
      },
      destroy() {
        if (hostEl && onCtx) hostEl.removeEventListener('contextmenu', onCtx);
        try { mgr.destroy(); } catch {}
      },
    };
  }

  // ==================== 共享模拟交易与风控核心（练习模式 & 加密复盘单一事实来源） ====================
  const STOP_TIER_ORDER = Object.freeze(['bar', 'swing', 'atr']);
  const STOP_TIER_SPEC = Object.freeze({
    bar:   Object.freeze({ key: 'L', label: '本根极值', short: '本根', color: '#f59e0b' }),
    swing: Object.freeze({ key: 'P', label: '前波段',   short: '波段', color: '#0ea5e9' }),
    atr:   Object.freeze({ key: 'A', label: '1.5×ATR',  short: 'ATR',  color: '#a855f7' }),
  });

  function _barHigh(b) { return Array.isArray(b) ? Number(b[2]) : Number(b?.high); }
  function _barLow(b) { return Array.isArray(b) ? Number(b[3]) : Number(b?.low); }
  function _barClose(b) { return Array.isArray(b) ? Number(b[4]) : Number(b?.close); }

  function _causalAtrAt(bars, cutIdx, period = 14) {
    if (!Array.isArray(bars) || cutIdx < 1) return 0;
    const end = Math.min(bars.length - 1, cutIdx);
    const start = Math.max(1, end - period + 1);
    let sum = 0;
    let cnt = 0;
    for (let i = start; i <= end; i++) {
      const h = _barHigh(bars[i]);
      const l = _barLow(bars[i]);
      const pc = _barClose(bars[i - 1]);
      if (!Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(pc)) continue;
      sum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
      cnt++;
    }
    return cnt > 0 ? sum / cnt : 0;
  }

  // 严格因果三档止损计算（兼容对象 K 线 {high,low,close} 与元组 K 线 [t,o,h,l,c]）
  function computeThreeTierStops(bars, cutIdx, side = '多', entryPx = null, opts = {}) {
    if (!Array.isArray(bars) || !bars.length || cutIdx < 0 || cutIdx >= bars.length) {
      return { bar: null, swing: null, atr: null };
    }
    const cur = bars[cutIdx];
    const isLong = side !== '空';
    const curClose = _barClose(cur);
    const entry = Number.isFinite(entryPx) && entryPx > 0 ? Number(entryPx) : curClose;
    if (!Number.isFinite(entry) || entry <= 0) return { bar: null, swing: null, atr: null };

    const doRound = opts.round !== false;
    const prec = doRound ? calcPrecision(entry, opts.precMode || 'crypto') : null;
    const swingLookback = Number.isFinite(opts.swingLookback) ? opts.swingLookback : 20;
    const atrMult = Number.isFinite(opts.atrMult) ? opts.atrMult : 1.5;

    const validStop = v => {
      if (!Number.isFinite(v) || v <= 0) return null;
      const r = doRound ? +Number(v).toFixed(prec) : Number(v);
      if (!(r > 0)) return null;
      return (isLong ? r < entry : r > entry) ? r : null;
    };

    const barStop = validStop(isLong ? _barLow(cur) : _barHigh(cur));

    let rawSwing = null;
    const from = Math.max(2, cutIdx - swingLookback);
    for (let k = cutIdx - 2; k >= from; k--) {
      const x = bars[k];
      const neighbors = [bars[k - 2], bars[k - 1], bars[k + 1], bars[k + 2]];
      const xVal = isLong ? _barLow(x) : _barHigh(x);
      const ok = isLong
        ? neighbors.every(y => y && _barLow(y) > xVal)
        : neighbors.every(y => y && _barHigh(y) < xVal);
      if (ok && (isLong ? xVal < entry : xVal > entry)) {
        rawSwing = xVal;
        break;
      }
    }
    if (rawSwing == null) {
      const partStart = Math.max(0, cutIdx - swingLookback);
      let ext = isLong ? Infinity : -Infinity;
      for (let k = partStart; k <= cutIdx; k++) {
        const v = isLong ? _barLow(bars[k]) : _barHigh(bars[k]);
        if (isLong && v < ext) ext = v;
        if (!isLong && v > ext) ext = v;
      }
      rawSwing = Number.isFinite(ext) ? ext : null;
    }
    const swingStop = validStop(rawSwing);

    const atr = _causalAtrAt(bars, cutIdx, 14);
    const atrStop = atr > 0 ? validStop(isLong ? entry - atrMult * atr : entry + atrMult * atr) : null;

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

  function posMarginOf(pos) {
    return pos?.entries?.[0] ? pos.entries[0].capital : 0;
  }

  function posAvgEntryOf(pos) {
    if (!pos || !Array.isArray(pos.entries)) return 0;
    let qty = 0;
    let dn = 0;
    for (const e of pos.entries) {
      const px = Number(e?.price);
      const w = (Number(e?.capital) || 0) * (Number(e?.leverage) || 0);
      if (!(px > 0) || !(w > 0)) continue;
      qty += w / px;
      dn += w;
    }
    return qty > 0 ? dn / qty : 0;
  }

  function posNotionalOf(pos) {
    if (!pos || !Array.isArray(pos.entries)) return 0;
    let sum = 0;
    for (const e of pos.entries) sum += e.capital * e.leverage;
    return sum;
  }

  function posPnlAt(pos, price) {
    if (!pos || !Array.isArray(pos.entries)) return 0;
    const dir = pos.side === '空' ? -1 : 1;
    let sum = 0;
    for (const e of pos.entries) {
      sum += ((price - e.price) / e.price) * dir * e.leverage * e.capital;
    }
    return sum;
  }

  function posBaseOnlyPnlAt(pos, price) {
    const e0 = pos?.entries?.[0];
    if (!e0) return 0;
    const dir = pos.side === '空' ? -1 : 1;
    return ((price - e0.price) / e0.price) * dir * e0.leverage * e0.capital;
  }

  function ensurePosRisk(pos) {
    if (!pos) return null;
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
    const used = (pos.entries || []).slice(1).reduce((a, e) => a + e.capital, 0);
    return { u, used, avail: Math.max(0, u - used) };
  }

  function maxDrawdownPct(curve, key = 'eq') {
    if (!Array.isArray(curve) || curve.length < 2) return 0;
    let peak = -Infinity;
    let maxDd = 0;
    for (const pt of curve) {
      const v = typeof pt === 'number' ? pt : Number(pt?.[key]);
      if (!Number.isFinite(v)) continue;
      if (v > peak) peak = v;
      if (peak > 0) {
        const dd = ((peak - v) / peak) * 100;
        if (dd > maxDd) maxDd = dd;
      }
    }
    return +maxDd.toFixed(2);
  }

  // ==================== 共享快速下单 UI 引擎（练习模式 06-quick-order & 加密复盘 31-crypto-drill-ui 单一事实来源） ====================
  const QO_TPL_KEY = 'chanlun.quick.templates.v1';
  const QO_EXPECTS = Object.freeze(['短线', '中线', '长线']);
  const QO_EXP_CLS = Object.freeze({ '短线': 'exp-short', '中线': 'exp-mid', '长线': 'exp-long' });
  const QO_LEV_PRESETS = Object.freeze([1, 3, 5, 10]);
  const QO_CUSTOM_STOP_COLOR = '#f23645';

  function qoGetEntryCatalog() {
    if (typeof root.TagStore?.getEntryCatalog === 'function') return root.TagStore.getEntryCatalog();
    if (Array.isArray(root.QuickCore?.SIGNAL_CATALOG)) return root.QuickCore.SIGNAL_CATALOG;
    return [];
  }

  function qoGetMaLevel(id, maLevels, autoMaLevels) {
    const item = root.TagStore?.findItem?.('entry', id) || root.QuickCore?.SIGNAL_META?.[id];
    if (!item || !item.maLevels) return null;
    return maLevels?.[id] || autoMaLevels?.[id] || item.defaultLevel || item.maLevels[0];
  }

  function qoFormatEntryLabel(id, maLevels, autoMaLevels) {
    const lv = qoGetMaLevel(id, maLevels, autoMaLevels);
    if (typeof root.TagStore?.formatEntry === 'function') return root.TagStore.formatEntry(id, lv);
    if (lv && typeof root.QuickCore?.formatSignal === 'function') return root.QuickCore.formatSignal(id, lv);
    return id;
  }

  function qoLoadTemplates(fallbackDefaults = false) {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(QO_TPL_KEY) : null;
      const arr = raw ? JSON.parse(raw) : null;
      if (Array.isArray(arr)) return arr;
    } catch {}
    if (!fallbackDefaults) return [];
    return (root.QuickCore?.DEFAULT_TEMPLATES || []).map(t => ({
      ...t,
      entry: [...(t.entry || [])],
      pattern: [...(t.pattern || [])],
    }));
  }

  function qoSaveTemplates(arr, maxCount = 9) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(QO_TPL_KEY, JSON.stringify((arr || []).slice(0, maxCount)));
      }
    } catch {}
    root.PracticeSync?.markPrefsDirty?.('templates');
  }

  function qoResolveTemplateSelection(tpl, { validEntry = null, validCrypto = null } = {}) {
    const entrySet = validEntry || new Set(qoGetEntryCatalog().flatMap(c => (c.items || []).map(it => it.id)));
    const cryptoSet = validCrypto || null;
    const entryIds = [];
    const cryptoTags = [];
    const maLevels = {};
    for (const raw of [...(tpl?.entry || []), ...(tpl?.pattern || [])]) {
      if (cryptoSet && cryptoSet.has(raw)) { cryptoTags.push(raw); continue; }
      const p = root.TagCore?.parseEntryLabel
        ? root.TagCore.parseEntryLabel(raw, root.TagStore?.getCatalog?.())
        : (root.QuickCore?.parseSignal ? root.QuickCore.parseSignal(raw) : { id: raw, base: raw, level: null });
      const resolved = root.TagStore?.resolveEntryId ? root.TagStore.resolveEntryId(raw) : (p.id || p.base);
      if (entrySet.size && !entrySet.has(resolved)) continue;
      entryIds.push(resolved);
      if (p.level) maLevels[resolved] = p.level;
    }
    if (cryptoSet && Array.isArray(tpl?.crypto)) {
      for (const ct of tpl.crypto) if (cryptoSet.has(ct)) cryptoTags.push(ct);
    }
    return { entryIds, cryptoTags, maLevels };
  }

  function qoDeleteTemplateWithUndo(idx, opts = {}) {
    const load = opts.load || (() => qoLoadTemplates(false));
    const save = opts.save || (a => qoSaveTemplates(a));
    const arr = load();
    const [gone] = arr.splice(idx, 1);
    if (!gone) return null;
    const prevPreset = opts.getPresetId?.();
    save(arr);
    if (prevPreset === gone.id) opts.setPresetId?.(null);
    opts.onRender?.();
    root.showToast?.(`已删除模板「${gone.name}」`, 'info', {
      ms: 5000,
      action: {
        label: '撤销',
        onClick: () => {
          const cur = load();
          cur.splice(Math.min(idx, cur.length), 0, gone);
          save(cur);
          if (prevPreset === gone.id) opts.setPresetId?.(gone.id);
          if (!opts.isOpen || opts.isOpen()) opts.onRender?.();
          root.showToast?.(`✓ 已恢复模板「${gone.name}」`, 'ok', 1600);
        },
      },
    });
    return gone;
  }

  function qoFmtPx(v, prec) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    if (prec != null) return fmtPx(n, prec);
    const d = Math.abs(n) >= 1000 ? 1 : Math.abs(n) >= 1 ? 2 : Math.abs(n) >= 0.01 ? 4 : 8;
    return n.toLocaleString('en-US', { maximumFractionDigits: d });
  }

  function qoFmtRiskHtml(risk, eq, { sized = null, margin = null } = {}) {
    if (risk == null) return '<span class="qo-warn">无止损</span>';
    const prefix = (sized != null && margin != null && sized < margin) ? `首仓缩至 ${sized}U · ` : '';
    const abs = Math.abs(risk);
    const numTxt = abs >= 1000 ? Math.round(abs).toLocaleString('en-US') : Math.round(abs).toString();
    const pct = eq > 0 ? ` (${(abs / eq * 100).toFixed(1)}%)` : '';
    return `${prefix}亏 <b class="qo-neg">${numTxt}U</b>${pct}`;
  }

  function qoFmtMobRiskHtml(risk, eq, { sized = null, margin = null } = {}) {
    const prefix = (sized != null && margin != null && sized < margin) ? `缩至 ${sized}U · ` : '';
    if (risk == null) return `${prefix}<span class="qo-warn">无止损</span>`;
    const abs = Math.abs(risk);
    const amt = abs >= 10000 ? `${(abs / 1000).toFixed(1)}k` : `${Math.round(abs)}U`;
    const pct = eq > 0 ? `(${Math.round(abs / eq * 100)}%)` : '';
    return `${prefix}亏 <b class="qo-neg">${amt}</b>${pct}`;
  }

  function qoRenderStopBtns({ prefix = 'qo', stops = {}, stopMethod = 'bar', stopPicked = false, entry = null, compact = false, fmtPrice = null } = {}) {
    const fmt = fmtPrice || (px => qoFmtPx(px));
    return `<div class="seg qo-stopm${compact ? ' qo-stopm-min' : ''}">` + STOP_TIER_ORDER.map(m => {
      const sp = STOP_TIER_SPEC[m];
      const px = stops[m];
      const avail = px != null;
      const on = stopPicked && stopMethod === m;
      const pct = (avail && entry > 0) ? ((px / entry - 1) * 100) : null;
      const pctTxt = pct != null ? `<em class="qo-spct">${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%</em>` : '';
      const title = avail
        ? `${sp.label} (${fmt(px)}) · 快捷键 ${sp.key} · 可直接在图上拖动止损线`
        : `${sp.label}在当前 K 线不可用`;
      const lbl = compact ? `${sp.short}${pctTxt}<kbd>${sp.key}</kbd>` : `${sp.short}${pctTxt} <kbd>${sp.key}</kbd>`;
      return `<button type="button" data-${prefix}-stop="${m}" style="--stop-col:${sp.color}" class="${on ? 'active' : ''}" ${avail ? '' : 'disabled'} title="${esc(title)}"><i class="qo-sdot"></i>${lbl}</button>`;
    }).join('') + '</div>';
  }

  function qoRenderLevBtns({ prefix = 'qo', lev = 1, presets = QO_LEV_PRESETS } = {}) {
    return `<div class="seg qo-lev-pills" aria-label="快捷杠杆">` +
      presets.map(v => `<button type="button" data-${prefix}-lev="${v}" class="${Math.round(lev) === v ? 'active' : ''}">${v}x</button>`).join('') +
      '</div>';
  }

  function qoRenderRiskBtns({ prefix = 'qo', riskPct = 10, presets = STOP_RISK_PRESETS } = {}) {
    return `<div class="seg qo-risk-pills" role="group" aria-label="以损定杠杆：按账户净值止损比例自动反算无限杠杆" title="以损定杠杆：按账户净值止损比例自动反算杠杆（拖止损线/切三档/改本金实时联动，无倍数上限）">` +
      presets.map((p, idx) => {
        const on = Number(riskPct) === p;
        return `<button type="button" data-${prefix}-stop-risk="${p}" class="${on ? 'active' : ''}" aria-pressed="${on}">${idx === 0 ? `损${p}%` : `${p}%`}</button>`;
      }).join('') + '</div>';
  }

  function qoRenderExpectBtns({ attrName = 'data-qo-expect', expect = '中线' } = {}) {
    return `<div class="seg qo-exp">${QO_EXPECTS.map(x => `<button type="button" ${attrName}="${x}" class="${expect === x ? 'active ' + QO_EXP_CLS[x] : ''}">${x}</button>`).join('')}</div>`;
  }

  function qoRenderEntryItem(it, opts = {}) {
    const { prefix = 'qo', catKey = 'entry', selEntry, autoEntry, maLevels, autoMaLevels } = opts;
    const on = !!selEntry?.has?.(it.id);
    const auto = !!autoEntry?.has?.(it.id);
    const entryAttr = prefix === 'qo'
      ? `data-qo-cat="entry" data-qo-group="${esc(catKey)}" data-qo-val="${esc(it.id)}"`
      : `data-${prefix}-entry="${esc(it.id)}"`;
    if (it.maLevels) {
      const lv = qoGetMaLevel(it.id, maLevels, autoMaLevels);
      const lvAuto = auto && autoMaLevels?.[it.id] === lv;
      return `<span class="qo-ma-wrap${on ? ' on' : ''}${auto ? ' auto' : ''}">` +
        `<button type="button" class="qo-chip qo-ma-btn${on ? ' on' : ''}${auto ? ' auto' : ''}" ${entryAttr} title="${auto ? '系统自动识别 ' + esc(lv) : '点击选择 ' + esc(it.id)}">${esc(it.short || it.id)}</button>` +
        `<button type="button" class="qo-ma-lv${lvAuto ? ' is-auto' : ''}" data-${prefix}-malv="${esc(it.id)}" title="点击切换均线级别 (${it.maLevels.join(' / ')})">${esc(lv)}</button>` +
        `</span>`;
    }
    return `<button type="button" class="qo-chip${on ? ' on' : ''}${auto ? ' auto' : ''}" ${entryAttr} title="${auto ? '系统自动判定/预选' : ''}">${esc(it.short || it.label || it.id)}</button>`;
  }

  function qoRenderCatRow(key, opts = {}) {
    const cat = qoGetEntryCatalog().find(c => c.key === key);
    if (!cat) return '';
    return (cat.items || []).map(it => qoRenderEntryItem(it, { ...opts, catKey: key })).join('');
  }

  function qoRenderCustomCatRows(opts = {}) {
    const coreKeys = new Set(['ma', 'kline', 'struct', 'mom']);
    return qoGetEntryCatalog()
      .filter(c => !coreKeys.has(c.key) && c.items && c.items.length)
      .map(c => `<div class="qo-row"><span class="qo-k qo-lbl">${esc(c.label)}</span>${c.items.map(it => qoRenderEntryItem(it, { ...opts, catKey: c.key })).join('')}</div>`)
      .join('');
  }

  function qoRenderMobileSignalsRow(opts = {}) {
    const { side = '多', selEntry, autoEntry, extraCryptoTags = [], selCryptoTags = null } = opts;
    const all = [];
    for (const c of qoGetEntryCatalog()) {
      for (const it of (c.items || [])) all.push({ kind: 'entry', catKey: c.key, it });
    }
    for (const tag of extraCryptoTags) all.push({ kind: 'crypto', tag });
    const rank = item => {
      if (item.kind === 'crypto') return selCryptoTags?.has?.(item.tag) ? 0 : 6;
      const it = item.it;
      if (selEntry?.has?.(it.id)) return 0;
      if (autoEntry?.has?.(it.id)) return 1;
      if (side === '多' && it.id === '大阳线') return 2;
      if (side === '空' && it.id === '大阴线') return 2;
      if (side === '多' && it.id === '大阴线') return 9;
      if (side === '空' && it.id === '大阳线') return 9;
      if (!it.builtin) return 3;
      if (it.id === '均线突破' || it.id === '均线回踩' || it.id === 'Pinbar' || it.id === '吞没') return 4;
      return 5;
    };
    all.sort((a, b) => rank(a) - rank(b));
    return all.map(item => item.kind === 'crypto'
      ? `<button type="button" class="qo-chip${selCryptoTags?.has?.(item.tag) ? ' on' : ''}" data-cdqo-ctag="${esc(item.tag)}">${esc(item.tag)}</button>`
      : qoRenderEntryItem(item.it, { ...opts, catKey: item.catKey })
    ).join('');
  }

  function qoRenderTemplatePills({ prefix = 'qo', tpls = [], presetId = null, showKbd = true, showAddBtn = true, emptyText = '暂无模板' } = {}) {
    const items = tpls.length
      ? tpls.map((t, i) => {
          const title = [...(t.entry || []), ...(t.pattern || []), ...(t.crypto || [])].join(' + ');
          return `<span class="qo-tpl${presetId === t.id ? ' on' : ''}">` +
            `<button type="button" data-${prefix}-tpl="${i}" title="${esc(title)}">${showKbd ? `<kbd>${i + 1}</kbd> ` : ''}${esc(t.name)}</button>` +
            `<button type="button" class="qo-tpl-del" data-${prefix}-tpl-del="${i}" title="删除模板">×</button></span>`;
        }).join('')
      : (emptyText ? `<span class="qo-dim">${esc(emptyText)}</span>` : '');
    const addBtn = showAddBtn && tpls.length < 9
      ? `<button type="button" class="qo-addtpl" data-${prefix}-act="save-tpl">＋ 存模板</button>`
      : '';
    return items + addBtn;
  }

  function qoRenderMobileDock(o) {
    const p = o.prefix || 'qo';
    const isLong = o.side !== '空';
    const moreOpen = !!o.moreOpen;
    const sigCount = o.sigLabels?.length || 0;
    const submitAct = o.submitAct || 'buy';
    const levTxt = fmtLev(o.lev);
    const riskVal = o.riskPct != null && Number.isFinite(Number(o.riskPct)) ? String(o.riskPct) : '';
    return `
      <div class="qo-mob-handle" data-${p}-drag aria-label="下滑取消开仓" title="下滑收起或取消"><span></span></div>
      ${o.topBannerHtml || ''}
      <div class="qo-mob-head">
        <div class="seg qo-side">
          <button type="button" data-${p}-side="多" class="${isLong ? 'active long' : ''}">做多</button>
          <button type="button" data-${p}-side="空" class="${!isLong ? 'active short' : ''}">做空</button>
        </div>
        ${o.stopControlHtml}
        <button type="button" class="btn qo-mob-more-btn${moreOpen ? ' active' : ''}" data-${p}-act="toggle-mob-more" aria-expanded="${moreOpen}">${moreOpen ? '收起 ▴' : '更多 ▾'}</button>
      </div>
      <div class="qo-mob-strip qo-mob-risk-row">
        ${o.riskBtnsHtml}
        <button type="button" class="qo-mob-sig-pill${sigCount ? ' has-sig' : (o.requireSig ? ' is-req' : ' is-empty')}" data-${p}-act="toggle-mob-more" title="${sigCount ? '已选入场信号：' + esc(o.sigLabels.join('、')) : '点击选择入场标签'}">
          ${sigCount || o.requireSig ? '<span class="qo-mob-sig-dot" aria-hidden="true"></span>' : ''}
          <span class="qo-mob-sig-txt">${sigCount ? esc(o.sigLabels[0]) : (o.requireSig ? '选入场信号' : '+ 入场标签')}</span>
          ${sigCount > 1 ? `<span class="qo-mob-sig-cnt">+${sigCount - 1}</span>` : ''}
        </button>
      </div>
      <div class="qo-mob-meta tnum">
        <span class="qo-mob-stop-info"><span class="qo-mob-meta-k">损</span><b class="qo-mob-stop-px">${o.stopPxTxt}</b><em class="qo-dim qo-stop-pct">${o.stopPctShort}</em>${o.tpMetaTxt || ''}</span>
        <span class="qo-auto-lev tnum" title="以损定杠杆（自动计算）"><b>${levTxt}</b></span>
        <span class="qo-risk">${o.mobRiskTxt}</span>
      </div>
      ${moreOpen ? `
        <div class="qo-mob-drawer">
          <div class="qo-mob-sigs${o.requireSig && sigCount === 0 ? ' needs-sig' : ''}">
            <span class="qo-mob-sig-tag">${sigCount ? `已选${sigCount}` : (o.requireSig ? '信号(必填)' : '信号')}</span>
            ${o.mobSignalsHtml}
          </div>
          <div class="qo-mob-exp-row">${o.expBtnsHtml}<span class="qo-mob-margin-val tnum" style="margin-left:auto">仓 <b>${fmtCompactMargin(o.displayMargin)}</b></span></div>
          <div class="qo-mob-grid">
            <label class="qo-mob-field"><span>本金 U</span><input class="qo-inp qo-margin" type="number" min="${o.marginMin ?? 1}" max="${o.marginMax ?? ''}" value="${o.margin}"></label>
            <label class="qo-mob-field"><span>止损% (<b class="qo-live-lev">${levTxt}</b>)</span><input class="qo-inp qo-risk-inp" type="number" step="0.5" min="0.1" max="100" value="${esc(riskVal)}" placeholder="10"></label>
            ${o.entryFieldHtml}
            <label class="qo-mob-field"><span>止损价</span><input class="qo-inp qo-stop" type="number" step="${o.stopStep || 'any'}" value="${o.stop ?? ''}" ${o.stopDisabled ? 'disabled' : ''}></label>
          </div>
          ${o.mobExtraRowsHtml || ''}
          <div class="qo-mob-tools-row">${o.mobToolsHtml}</div>
          ${o.mobTemplatesHtml || ''}
          <input class="qo-inp qo-note qo-mob-note" maxlength="${o.noteMaxLen || 300}" value="${esc(o.note || '')}" placeholder="${esc(o.notePlaceholder || '备注')}">
        </div>` : ''}
      <div class="qo-err" role="status">${esc(o.err || '')}</div>
      <div class="qo-mob-actions">
        <button type="button" class="btn qo-mob-cancel" data-${p}-act="close">取消</button>
        ${o.mobAuxActionsHtml || ''}
        <button type="button" class="btn qo-mob-submit qo-go ${isLong ? 'long' : 'short'}" data-${p}-act="${submitAct}">确认${isLong ? '开多' : '开空'} · ${levTxt}</button>
      </div>`;
  }

  function qoRenderDesktopMinDock(o) {
    const p = o.prefix || 'qo';
    const isLong = o.side !== '空';
    const sigCount = o.sigLabels?.length || 0;
    const submitAct = o.submitAct || 'buy';
    const levTxt = fmtLev(o.lev);
    const sigHtml = sigCount
      ? `<span class="qo-sig" title="${esc(o.sigLabels.join('、'))}">⚡ ${esc(o.sigLabels.join('、'))}</span>`
      : (o.requireSig ? '<span class="qo-sig qo-warn">未选信号</span>' : '<span class="qo-sig qo-sig-fast">快速开单</span>');
    return `
      ${o.topBannerHtml || ''}
      <div class="qo-row qo-dock-bar">
        ${o.symPillsHtml || ''}
        <div class="seg qo-side">
          <button type="button" data-${p}-side="多" class="${isLong ? 'active long' : ''}">做多 <kbd>B</kbd></button>
          <button type="button" data-${p}-side="空" class="${!isLong ? 'active short' : ''}">做空 <kbd>S</kbd></button>
        </div>
        ${o.stopControlHtml}
        ${o.riskBtnsHtml}
        <span class="qo-auto-lev tnum" title="以损定杠杆自动反算（不限倍数，数学保证永不先于止损爆仓）">杠杆 <b>${levTxt}</b></span>
        <span class="qo-sep"></span>
        <span class="qo-dock-meta tnum">
          <span class="qo-k">价</span><b class="qo-num">${o.entryTxt}</b>
          <span class="qo-k">损</span><b class="qo-num">${o.stopTxt}</b><span class="qo-dim qo-stop-pct">${o.stopPct}</span>
          <span class="qo-k">仓</span><b class="qo-num" title="${esc(o.marginTitle || '')}">${fmtCompactMargin(o.displayMargin)}</b>
          <span class="qo-risk">${o.riskTxt}</span>
        </span>
        ${sigHtml}
        <span class="qo-dock-end">
          <button type="button" class="btn qo-btn qo-more-toggle" data-${p}-act="toggle-min" title="${esc(o.moreBtnTitle || '展开全部信号/参数设置 (H)')}">⚙ 更多 <kbd>H</kbd></button>
          ${o.auxActionsHtml || ''}
          <button type="button" class="btn qo-btn" data-${p}-act="close" title="取消 (Esc)">取消</button>
          <button type="button" class="btn qo-btn qo-go ${isLong ? 'long' : 'short'}" data-${p}-act="${submitAct}">确认${isLong ? '开多' : '开空'} · ${levTxt} <kbd>Enter</kbd></button>
        </span>
      </div>
      <div class="qo-err" role="status">${esc(o.err || '')}</div>`;
  }

  function qoRenderDesktopFullDock(o) {
    const p = o.prefix || 'qo';
    const isLong = o.side !== '空';
    const submitAct = o.submitAct || 'buy';
    const levTxt = fmtLev(o.lev);
    const riskVal = o.riskPct != null && Number.isFinite(Number(o.riskPct)) ? String(o.riskPct) : '';
    return `
      ${o.topBannerHtml || ''}
      <div class="qo-row qo-top">
        ${o.symPillsHtml || ''}
        <div class="seg qo-side">
          <button type="button" data-${p}-side="多" class="${isLong ? 'active long' : ''}">多 <kbd>B</kbd></button>
          <button type="button" data-${p}-side="空" class="${!isLong ? 'active short' : ''}">空 <kbd>S</kbd></button>
        </div>
        ${o.expBtnsHtml}
        <span class="qo-sep"></span>
        <span class="qo-k">价</span>${o.entryControlHtml}
        <span class="qo-k">损</span>
        <input class="qo-inp qo-stop" type="number" step="${o.stopStep || 'any'}" value="${o.stop ?? ''}" ${o.stopInputExtra || ''}>
        <span class="qo-dim qo-stop-pct">${o.stopPct}</span>
        ${o.stopBtnsHtml}
        <span class="qo-sep"></span>
        <label class="qo-k" title="${esc(o.marginLabelTitle || '')}">本金<input class="qo-inp qo-margin" type="number" min="${o.marginMin ?? 1}" max="${o.marginMax ?? ''}" value="${o.margin}"></label>
        ${o.riskBtnsHtml}
        <label class="qo-k" title="自定义单笔止损占账户净值百分比">止损%<input class="qo-inp qo-risk-inp" type="number" step="0.5" min="0.1" max="100" value="${esc(riskVal)}" placeholder="10"></label>
        <span class="qo-auto-lev tnum" title="以损定杠杆自动反算（不限倍数，永不先于止损爆仓）">杠杆 <b>${levTxt}</b></span>
        ${o.topExtraControlsHtml || ''}
        <span class="qo-risk">${o.riskTxt}</span>
        <button type="button" class="qo-x qo-minbtn" data-${p}-act="toggle-min" title="收起为极简栏 (H)">▾ 精简 <kbd>H</kbd></button>
        <button type="button" class="qo-x" data-${p}-act="close" title="关闭 (Esc)">✕</button>
      </div>
      ${o.signalRowsHtml}
      <div class="qo-row"><span class="qo-k qo-lbl">模板</span>${o.templatesHtml}</div>
      <div class="qo-row qo-bottom">
        <input class="qo-inp qo-note" maxlength="${o.noteMaxLen || 300}" value="${esc(o.note || '')}" placeholder="${esc(o.notePlaceholder || '备注（可选）')}">
        <button type="button" class="btn qo-btn" data-${p}-act="close" title="取消 (Esc)">取消</button>
        ${o.bottomAuxActionsHtml || ''}
        <button type="button" class="btn qo-btn qo-go ${isLong ? 'long' : 'short'}" data-${p}-act="${submitAct}">确认${isLong ? '开多' : '开空'} · ${levTxt} <kbd>Enter</kbd></button>
      </div>
      <div class="qo-err" role="status">${esc(o.err || '')}</div>`;
  }

  function qoComputeStopFocusBounds(entry, selectedStop, candidateStops = []) {
    if (!Number.isFinite(entry) || entry <= 0) return null;
    const pts = [entry];
    if (Number.isFinite(selectedStop) && selectedStop > 0) pts.push(selectedStop);
    for (const s of (Array.isArray(candidateStops) ? candidateStops : [])) {
      if (Number.isFinite(s) && s > 0 && Math.abs(s - entry) / entry <= 0.30) pts.push(s);
    }
    if (pts.length < 2) return null;
    const mn = Math.min(...pts);
    const mx = Math.max(...pts);
    const span = Math.max(mx - mn, entry * 0.015);
    const pad = Math.max(span * 0.16, entry * 0.008);
    return { min: Math.max(1e-12, mn - pad), max: mx + pad };
  }

  function qoApplyPriceFocus(series, entry, selectedStop, candidateStops = []) {
    if (!series) return null;
    const bounds = entry == null ? null : qoComputeStopFocusBounds(entry, selectedStop, candidateStops);
    try {
      series.applyOptions({
        autoscaleInfoProvider: bounds
          ? (baseImpl) => {
              const base = typeof baseImpl === 'function' ? baseImpl() : null;
              if (!base || !base.priceRange) {
                return { priceRange: { minValue: bounds.min, maxValue: bounds.max } };
              }
              return {
                ...base,
                priceRange: {
                  minValue: Math.min(base.priceRange.minValue, bounds.min),
                  maxValue: Math.max(base.priceRange.maxValue, bounds.max),
                },
              };
            }
          : undefined,
      });
      if (bounds) series.priceScale().applyOptions({ autoScale: true });
    } catch {}
    return bounds;
  }

  function qoDrawPriceLines(series, L, opts = {}) {
    const out = { entryLine: null, lines: [], tpLine: null };
    if (!series || !L) return out;
    const { side = '多', entry = null, stops = {}, stop = null, stopMethod = 'bar', stopPicked = false, tp = null, researchOnly = false, sym = null } = opts;
    const SOLID = L.LineStyle.Solid;
    const DASHED = L.LineStyle.Dashed;
    const DOTTED = L.LineStyle.Dotted;

    if (Number.isFinite(entry) && entry > 0) {
      try {
        const line = series.createPriceLine({
          price: entry,
          color: side === '空' ? '#ef4452' : '#0d9f86',
          lineWidth: 1,
          lineStyle: DOTTED,
          axisLabelVisible: true,
          title: side === '空' ? '开空参考' : '开多参考',
        });
        out.entryLine = sym ? { sym, line } : line;
      } catch {}
    }

    const addLine = (key, price, color, lineStyle, lineWidth, title) => {
      if (!Number.isFinite(price) || price <= 0) return;
      try {
        const line = series.createPriceLine({ price, color, lineWidth, lineStyle, axisLabelVisible: true, title });
        out.lines.push(sym ? { sym, key, price, color, lineStyle, lineWidth, line } : { key, price, color, lineStyle, lineWidth, line });
      } catch {}
    };

    if (researchOnly) {
      if (stops.bar != null) addLine('bar', stops.bar, STOP_TIER_SPEC.bar.color, SOLID, 2, '✓ 止损·本根');
      return out;
    }

    // 先画未选中的候选虚线，再画选中的实线（两档重合时实线压在最上层）
    for (const m of STOP_TIER_ORDER) {
      const px = stops[m];
      if (px == null) continue;
      if (stopPicked && stopMethod === m) continue;
      const sp = STOP_TIER_SPEC[m];
      addLine(m, px, sp.color, DASHED, 1, `${sp.short}(${sp.key})`);
    }
    if (stopPicked && STOP_TIER_SPEC[stopMethod] && stops[stopMethod] != null) {
      const sp = STOP_TIER_SPEC[stopMethod];
      addLine(stopMethod, stops[stopMethod], sp.color, SOLID, 2, `↕ 止损·${sp.short}`);
    } else if (stopPicked && (stopMethod === 'chart' || stopMethod === 'manual') && stop != null) {
      addLine(stopMethod, stop, QO_CUSTOM_STOP_COLOR, SOLID, 2, `↕ 止损·${stopMethod === 'chart' ? '拖拽/点选' : '手动'}`);
    }

    if (Number.isFinite(tp) && tp > 0) {
      try {
        const line = series.createPriceLine({
          price: tp, color: '#10b981', lineWidth: 1, lineStyle: DASHED,
          axisLabelVisible: true, title: '目标止盈',
        });
        out.tpLine = sym ? { sym, line } : line;
      } catch {}
    }
    return out;
  }

  function qoHitStopLine(series, y, { stop = null, stops = {}, stopMethod = 'bar', stopPicked = false, tol = 9 } = {}) {
    if (!series || !Number.isFinite(y)) return null;
    let best = null;
    let bestD = tol + 0.0001;
    if (stop != null) {
      const py = series.priceToCoordinate(stop);
      if (py != null) {
        const d = Math.abs(py - y);
        if (d <= tol && d < bestD) {
          bestD = d;
          best = stopPicked ? stopMethod : 'bar';
        }
      }
    }
    for (const m of STOP_TIER_ORDER) {
      const px = stops[m];
      if (px == null) continue;
      const py = series.priceToCoordinate(px);
      if (py == null) continue;
      const d = Math.abs(py - y);
      if (d <= tol && d < bestD) { bestD = d; best = m; }
    }
    return best;
  }

  function qoBindSwipeDown(el, opts = {}) {
    if (!el) return;
    const selector = opts.dragSelector || '[data-qo-drag]';
    let drag = null;
    el.addEventListener('pointerdown', e => {
      if ((opts.isEnabled && !opts.isEnabled()) || !e.target.closest?.(selector)) return;
      drag = { id: e.pointerId, startY: e.clientY, startT: performance.now(), dy: 0 };
      el.classList.add('qo-dragging');
      try { el.setPointerCapture(e.pointerId); } catch {}
    });
    el.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const dy = Math.max(0, e.clientY - drag.startY);
      drag.dy = dy;
      el.style.transform = `translate3d(0, ${dy}px, 0)`;
    });
    const endDrag = e => {
      if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return;
      const dt = Math.max(1, performance.now() - drag.startT);
      const shouldDrop = drag.dy > 48 || (drag.dy / dt) > 0.42;
      el.classList.remove('qo-dragging');
      drag = null;
      el.style.transform = '';
      if (shouldDrop) {
        if (opts.isMoreOpen?.()) opts.onCollapseMore?.();
        else opts.onClose?.();
      }
    };
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  }

  function qoBindStopLineDrag(hostEl, chart, series, opts = {}) {
    if (!hostEl || !chart || !series) return;
    const dragClass = opts.dragClass || 'stop-dragging';
    let drag = null;

    hostEl.addEventListener('pointerdown', e => {
      if (opts.canDrag && !opts.canDrag(e)) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const rc = hostEl.getBoundingClientRect();
      const localY = e.clientY - rc.top;
      const tol = e.pointerType === 'touch' ? 16 : 10;
      const hit = opts.hitTest?.(localY, tol);
      if (!hit) return;
      const ctx = opts.getContext?.();
      if (!ctx || !(ctx.entry > 0)) return;
      e.preventDefault();
      e.stopPropagation();
      drag = {
        id: e.pointerId,
        hit,
        entry: ctx.entry,
        startY: e.clientY,
        moved: false,
        price: ctx.stop ?? ctx.stops?.[hit] ?? ctx.entry,
        liveLine: opts.findLiveLine?.(hit) || null,
      };
      hostEl.classList.add(dragClass);
      opts.onDragStart?.();
      try { chart.applyOptions({ handleScroll: false, handleScale: false }); } catch {}
      try { hostEl.setPointerCapture(e.pointerId); } catch {}
    }, true);

    const cancelDrag = () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      hostEl.classList.remove(dragClass);
      try { chart.applyOptions({ handleScroll: true, handleScale: true }); } catch {}
      const badge = opts.getBadge?.();
      if (badge) badge.hidden = true;
      opts.onCancel?.(d);
    };

    window.addEventListener('keydown', e => {
      if (drag && e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        cancelDrag();
      }
    }, true);

    const onMove = e => {
      if (!drag || e.pointerId !== drag.id) return;
      const rc = hostEl.getBoundingClientRect();
      const localY = Math.max(8, Math.min(rc.height - 8, e.clientY - rc.top));
      if (Math.abs(e.clientY - drag.startY) >= 4) drag.moved = true;
      const rawPx = series.coordinateToPrice(localY);
      if (!Number.isFinite(rawPx) || rawPx <= 0) return;
      drag.price = opts.snapPrice ? opts.snapPrice(rawPx) : +rawPx.toPrecision(8);
      const ctx = opts.getContext?.() || {};
      const side = ctx.side || '多';
      const valid = side === '空' ? drag.price > drag.entry : drag.price < drag.entry;
      try {
        if (!drag.liveLine) {
          drag.liveLine = series.createPriceLine({
            price: drag.price, color: QO_CUSTOM_STOP_COLOR, lineWidth: 2,
            lineStyle: 0, axisLabelVisible: true, title: '↕ 止损·拖拽',
          });
          opts.onCreateLiveLine?.(drag.price, drag.liveLine);
        } else {
          drag.liveLine.applyOptions({
            price: drag.price,
            color: valid ? QO_CUSTOM_STOP_COLOR : '#94a3b8',
            lineWidth: 2,
            lineStyle: 0,
            title: '↕ 止损·拖拽',
          });
        }
      } catch {}
      const badge = opts.getBadge?.();
      if (badge) {
        const pct = ((drag.price / drag.entry - 1) * 100);
        badge.textContent = opts.formatBadge
          ? opts.formatBadge({ price: drag.price, entry: drag.entry, valid, pct, side })
          : `↕ 止损 ${qoFmtPx(drag.price)}`;
        opts.styleBadge?.(badge, { rc, localY, valid });
        badge.style.top = `${Math.round(Math.max(8, Math.min(rc.height - 32, localY - 14)))}px`;
        badge.hidden = false;
      }
      opts.onDragMove?.({ price: drag.price, entry: drag.entry, valid, side });
    };

    const onEnd = e => {
      if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return;
      const d = drag;
      drag = null;
      hostEl.classList.remove(dragClass);
      try { chart.applyOptions({ handleScroll: true, handleScale: true }); } catch {}
      const badge = opts.getBadge?.();
      if (badge) badge.hidden = true;
      opts.setSuppressUntil?.(Date.now() + (d.moved ? 280 : 260));
      if (!d.moved) {
        opts.onTap?.(d.hit);
        return;
      }
      const ctx = opts.getContext?.() || {};
      const side = ctx.side || '多';
      const valid = side === '空' ? d.price > d.entry : d.price < d.entry;
      if (!valid) {
        opts.onInvalidDrop?.({ price: d.price, entry: d.entry, side });
        return;
      }
      opts.onCommit?.(d.price);
    };

    hostEl.addEventListener('pointermove', onMove);
    hostEl.addEventListener('pointerup', onEnd);
    hostEl.addEventListener('pointercancel', onEnd);
  }

  const QO = Object.freeze({
    TPL_KEY: QO_TPL_KEY,
    EXPECTS: QO_EXPECTS,
    EXP_CLS: QO_EXP_CLS,
    LEV_PRESETS: QO_LEV_PRESETS,
    CUSTOM_STOP_COLOR: QO_CUSTOM_STOP_COLOR,
    getEntryCatalog: qoGetEntryCatalog,
    getMaLevel: qoGetMaLevel,
    formatEntryLabel: qoFormatEntryLabel,
    loadTemplates: qoLoadTemplates,
    saveTemplates: qoSaveTemplates,
    resolveTemplateSelection: qoResolveTemplateSelection,
    deleteTemplateWithUndo: qoDeleteTemplateWithUndo,
    fmtPx: qoFmtPx,
    fmtLev,
    fmtRiskHtml: qoFmtRiskHtml,
    fmtMobRiskHtml: qoFmtMobRiskHtml,
    renderStopBtns: qoRenderStopBtns,
    renderLevBtns: qoRenderLevBtns,
    renderRiskBtns: qoRenderRiskBtns,
    renderExpectBtns: qoRenderExpectBtns,
    renderEntryItem: qoRenderEntryItem,
    renderCatRow: qoRenderCatRow,
    renderCustomCatRows: qoRenderCustomCatRows,
    renderMobileSignalsRow: qoRenderMobileSignalsRow,
    renderTemplatePills: qoRenderTemplatePills,
    renderMobileDock: qoRenderMobileDock,
    renderDesktopMinDock: qoRenderDesktopMinDock,
    renderDesktopFullDock: qoRenderDesktopFullDock,
    computeStopFocusBounds: qoComputeStopFocusBounds,
    applyPriceFocus: qoApplyPriceFocus,
    drawPriceLines: qoDrawPriceLines,
    hitStopLine: qoHitStopLine,
    bindSwipeDown: qoBindSwipeDown,
    bindStopLineDrag: qoBindStopLineDrag,
  });

  // ==================== 周末区间高亮提醒（北京时间 周六 10:00 – 周一 16:00） ====================
  const WK_STORAGE_KEY = 'chanlun.weekendHighlight.v1';
  const WK_START_SEC = 10 * 3600; // 周六 10:00 BJT (含)
  const WK_END_SEC = 16 * 3600;   // 周一 16:00 BJT (不含)
  const WK_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const WK_TF_MAP = Object.freeze({
    '1m': 60, '5m': 300, '15m': 900, '30m': 1800,
    '1H': 3600, '1h': 3600, '2H': 7200, '2h': 7200,
    '4H': 14400, '4h': 14400, '6H': 21600, '12H': 43200,
    '1D': 86400, '1d': 86400, '1W': 604800, '1w': 604800,
  });

  function wkTfToSec(tfOrSec) {
    if (typeof tfOrSec === 'number') return Number.isFinite(tfOrSec) && tfOrSec > 0 ? tfOrSec : 0;
    const key = String(tfOrSec || '').trim();
    return WK_TF_MAP[key] || WK_TF_MAP[key.toUpperCase()] || 0;
  }

  function wkGetBjtParts(tsSec) {
    const t = Math.floor(Number(tsSec));
    const bjt = t + BJT_OFFSET;
    const dayNum = Math.floor(bjt / DAY_SEC);
    const dow = ((dayNum + 4) % 7 + 7) % 7; // 0=日, 1=一, ..., 6=六 (1970-01-01 为周四)
    const secOfDay = bjt - dayNum * DAY_SEC;
    return {
      dow,
      secOfDay,
      hour: Math.floor(secOfDay / 3600),
      minute: Math.floor((secOfDay % 3600) / 60),
    };
  }

  function wkIsWeekendTs(tsSec) {
    if (!Number.isFinite(Number(tsSec))) return false;
    const { dow, secOfDay } = wkGetBjtParts(tsSec);
    return (dow === 6 && secOfDay >= WK_START_SEC) || dow === 0 || (dow === 1 && secOfDay < WK_END_SEC);
  }

  function wkIsWeekendBar(barTimeSec, tfSecOrStr, opts = {}) {
    const t = Number(barTimeSec);
    const tfSec = wkTfToSec(tfSecOrStr);
    if (!Number.isFinite(t) || !tfSec || tfSec > DAY_SEC) return false;
    if (opts && opts.forming && Number.isFinite(Number(opts.clockEndSec))) {
      return wkIsWeekendTs(Number(opts.clockEndSec) - 1);
    }
    return wkIsWeekendTs(t + Math.floor(tfSec / 2));
  }

  function wkComputeBands(bars, tfSecOrStr, opts = {}) {
    if (!Array.isArray(bars) || !bars.length) return [];
    const tfSec = wkTfToSec(tfSecOrStr);
    if (!tfSec || tfSec > DAY_SEC) return [];
    const start = Math.max(0, Number(opts.start) || 0);
    const end = Math.min(bars.length, Number.isFinite(Number(opts.end)) ? Number(opts.end) : bars.length);
    if (end <= start) return [];
    const clockEndSec = Number.isFinite(Number(opts.clockEndSec)) ? Number(opts.clockEndSec) : null;
    const bands = [];
    let openBand = null;
    for (let i = start; i < end; i++) {
      const b = bars[i];
      if (!b) continue;
      const t = Array.isArray(b) ? Number(b[0]) : Number(b.time);
      const forming = !Array.isArray(b) && !!b.forming;
      const inWk = wkIsWeekendBar(t, tfSec, forming && clockEndSec != null ? { forming: true, clockEndSec } : null);
      const localIdx = i - start;
      if (inWk) {
        if (!openBand) {
          openBand = { startIdx: localIdx, endIdx: localIdx, startTime: t, endTime: t, count: 1 };
        } else {
          openBand.endIdx = localIdx;
          openBand.endTime = t;
          openBand.count++;
        }
      } else if (openBand) {
        bands.push(openBand);
        openBand = null;
      }
    }
    if (openBand) bands.push(openBand);
    return bands;
  }

  function wkFormatReminder(tsSec, tfSecOrStr, opts = {}) {
    const t = Number(tsSec);
    const tfSec = wkTfToSec(tfSecOrStr);
    if (!wkIsWeekendBar(t, tfSec, opts)) return null;
    const isDaily = tfSec >= DAY_SEC;
    let p;
    let hhmm = '';
    if (isDaily) {
      p = wkGetBjtParts(t + Math.floor(tfSec / 2));
    } else if (opts && opts.forming && Number.isFinite(Number(opts.clockEndSec))) {
      p = wkGetBjtParts(Number(opts.clockEndSec) - 1);
      hhmm = `${p2(p.hour)}:${p2(p.minute)}`;
    } else {
      p = wkGetBjtParts(t);
      if (p.dow === 6 && p.secOfDay < WK_START_SEC) {
        hhmm = '10:00';
      } else {
        hhmm = `${p2(p.hour)}:${p2(p.minute)}`;
      }
    }
    const weekday = WK_NAMES[p.dow] || '周末';
    const label = hhmm ? `${weekday} ${hhmm}` : weekday;
    return {
      active: true,
      dow: p.dow,
      weekday,
      hhmm,
      label,
      text: `🌙 周末区间 · ${label}`,
      shortText: `🌙 周末 · ${label}`,
      compactText: '🌙 周末',
      title: '周末低流动性区间提醒（北京时间 周六 10:00 – 周一 16:00）：盘面常有缩量震荡、假突破或周一欧盘前扫损，注意控制仓位与过滤信号',
    };
  }

  let _wkEnabledCache = null;
  function wkIsEnabled() {
    if (_wkEnabledCache !== null) return _wkEnabledCache;
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(WK_STORAGE_KEY) : null;
      _wkEnabledCache = raw === null ? true : !(raw === '0' || raw === 'false');
    } catch {
      _wkEnabledCache = true;
    }
    return _wkEnabledCache;
  }

  function wkSetEnabled(flag) {
    const next = !!flag;
    _wkEnabledCache = next;
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(WK_STORAGE_KEY, next ? '1' : '0');
    } catch {}
    try {
      if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
        window.dispatchEvent(new CustomEvent('chanlun:weekend-highlight-changed', { detail: { enabled: next } }));
      }
    } catch {}
    return next;
  }

  function wkCreateBandPrimitive(chart, series, opts = {}) {
    if (!chart || !series || typeof series.attachPrimitive !== 'function') return null;
    let reqUpdate = null;
    let cacheKey = '';
    let cachedBands = [];

    const readSource = () => {
      const raw = typeof opts.getBars === 'function' ? opts.getBars() : null;
      if (!raw) return { bars: null, start: 0, end: 0 };
      if (Array.isArray(raw)) return { bars: raw, start: 0, end: raw.length };
      return {
        bars: Array.isArray(raw.bars) ? raw.bars : null,
        start: Math.max(0, Number(raw.start) || 0),
        end: Number.isFinite(Number(raw.end)) ? Number(raw.end) : (raw.bars?.length || 0),
      };
    };

    const resolveBands = () => {
      const active = typeof opts.isEnabled === 'function' ? !!opts.isEnabled() : wkIsEnabled();
      if (!active) return null;
      const tfSec = wkTfToSec(typeof opts.getTfSec === 'function' ? opts.getTfSec() : 0);
      if (!tfSec || tfSec > DAY_SEC) return null;
      const { bars, start, end } = readSource();
      if (!bars || end <= start) return null;
      const last = bars[end - 1];
      const lastTime = Array.isArray(last) ? last[0] : last?.time;
      const lastForming = !Array.isArray(last) && !!last?.forming;
      const clockEndSec = typeof opts.getClockEndSec === 'function' ? opts.getClockEndSec() : null;
      const clockKey = lastForming && Number.isFinite(Number(clockEndSec)) ? Math.floor(Number(clockEndSec) / 60) : 0;
      const key = `${start}:${end}:${lastTime}:${lastForming ? 1 : 0}:${tfSec}:${clockKey}`;
      if (key !== cacheKey) {
        cacheKey = key;
        cachedBands = wkComputeBands(bars, tfSec, { start, end, clockEndSec });
      }
      return { bands: cachedBands, totalLen: end - start };
    };

    const renderer = {
      draw(target) {
        const res = resolveBands();
        if (!res || !res.bands.length) return;
        const ts = chart.timeScale?.();
        if (!ts) return;
        const vis = ts.getVisibleLogicalRange?.();
        if (!vis || !Number.isFinite(vis.from) || !Number.isFinite(vis.to)) return;
        const light = isLightTheme();
        const fillCol = light ? 'rgba(217, 119, 6, 0.085)' : 'rgba(245, 158, 11, 0.085)';
        const topCol = light ? 'rgba(217, 119, 6, 0.54)' : 'rgba(245, 158, 11, 0.52)';
        const edgeCol = light ? 'rgba(217, 119, 6, 0.30)' : 'rgba(245, 158, 11, 0.28)';
        const pillBg = light ? 'rgba(255, 251, 235, 0.90)' : 'rgba(17, 24, 39, 0.78)';
        const pillBorder = light ? 'rgba(217, 119, 6, 0.38)' : 'rgba(245, 158, 11, 0.42)';
        const pillTxt = light ? '#b45309' : '#fbbf24';

        target.useMediaCoordinateSpace(scope => {
          const ctx = scope.context;
          const w = scope.mediaSize.width;
          const h = scope.mediaSize.height;
          if (!w || !h) return;
          const barSpacing = Number(ts.options?.()?.barSpacing) || (w / Math.max(10, vis.to - vis.from));
          const half = Math.max(2, barSpacing * 0.5);
          const visFrom = Math.floor(vis.from) - 2;
          const visTo = Math.ceil(vis.to) + 2;

          ctx.save();
          for (const band of res.bands) {
            if (band.endIdx < visFrom || band.startIdx > visTo) continue;
            let xS = ts.timeToCoordinate?.(band.startTime);
            if (xS == null) xS = ts.logicalToCoordinate?.(band.startIdx);
            let xE = ts.timeToCoordinate?.(band.endTime);
            if (xE == null) xE = ts.logicalToCoordinate?.(band.endIdx);
            const rawL = xS != null ? (xS - half) : (band.startIdx < vis.from ? -2 : w + 2);
            const rawR = xE != null ? (xE + half) : (band.endIdx > vis.to ? w + 2 : -2);
            const clL = Math.max(0, rawL);
            const clR = Math.min(w, rawR);
            const bw = clR - clL;
            if (bw <= 0.5) continue;

            // 1) 柔和垂直高亮底色
            ctx.fillStyle = fillCol;
            ctx.fillRect(clL, 0, bw, h);

            // 2) 顶部 2.5px 琥珀强调条（缩得很远也能一眼识别）
            ctx.fillStyle = topCol;
            ctx.fillRect(clL, 0, bw, 2.5);

            // 3) 起止边界虚线
            ctx.strokeStyle = edgeCol;
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            if (rawL >= 0 && rawL <= w) {
              const sx = Math.round(rawL) + 0.5;
              ctx.beginPath();
              ctx.moveTo(sx, 2.5);
              ctx.lineTo(sx, h);
              ctx.stroke();
            }
            if (rawR >= 0 && rawR <= w) {
              const ex = Math.round(rawR) + 0.5;
              ctx.beginPath();
              ctx.moveTo(ex, 2.5);
              ctx.lineTo(ex, h);
              ctx.stroke();
            }
            ctx.setLineDash([]);

            // 4) 底部贴轴小角标（避开左上 HUD 与中部 K 线）
            if (bw >= 34 && h >= 80) {
              const txt = bw >= 84 ? '周末区间' : '周末';
              ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif';
              const tw = ctx.measureText(txt).width;
              const pw = tw + 10;
              const ph = 16;
              const px = Math.min(clR - pw - 4, Math.max(clL + 4, clL + (bw - pw) * 0.5));
              const py = h - ph - 5;
              if (px >= clL + 1 && px + pw <= clR - 1) {
                ctx.fillStyle = pillBg;
                ctx.strokeStyle = pillBorder;
                ctx.lineWidth = 1;
                ctx.beginPath();
                if (typeof ctx.roundRect === 'function') ctx.roundRect(px, py, pw, ph, 4);
                else ctx.rect(px, py, pw, ph);
                ctx.fill();
                ctx.stroke();
                ctx.fillStyle = pillTxt;
                ctx.textBaseline = 'middle';
                ctx.fillText(txt, px + 5, py + ph * 0.5 + 0.5);
              }
            }
          }
          ctx.restore();
        });
      },
    };

    const view = {
      zOrder() { return 'bottom'; },
      update() {},
      renderer() { return renderer; },
    };

    const primitive = {
      attached(param) { reqUpdate = param?.requestUpdate || null; },
      detached() { reqUpdate = null; },
      updateAllViews() {},
      paneViews() { return [view]; },
    };

    series.attachPrimitive(primitive);

    return {
      primitive,
      invalidate() { cacheKey = ''; },
      refresh() {
        cacheKey = '';
        try { reqUpdate?.(); } catch {}
      },
      detach() {
        try { series.detachPrimitive?.(primitive); } catch {}
        reqUpdate = null;
      },
    };
  }

  const Weekend = Object.freeze({
    STORAGE_KEY: WK_STORAGE_KEY,
    START_SEC: WK_START_SEC,
    END_SEC: WK_END_SEC,
    tfToSec: wkTfToSec,
    getBjtParts: wkGetBjtParts,
    isWeekendTs: wkIsWeekendTs,
    isWeekendBar: wkIsWeekendBar,
    computeBands: wkComputeBands,
    formatReminder: wkFormatReminder,
    isEnabled: wkIsEnabled,
    setEnabled: wkSetEnabled,
    createBandPrimitive: wkCreateBandPrimitive,
  });

  // ==================== 高显眼 Canvas 交易买卖/加仓点与轨迹渲染原语（主图 + 加密复盘共用） ====================

  // ==================== 交易买卖点标注显隐模式管理（淡 / 隐 / 显） ====================
  // subtle (默认): 交易一结束在练习中即自动缩为极淡微点（不挡 K 线）；揭示后以半透明小胶囊展示，悬停单笔即刻提亮；进入盲视重审焦点单 100% 高亮
  // hidden:       除盲视重审焦点单外，已结束交易完全隐藏，纯看 K 线
  // full:         所有已结束交易始终高亮展示
  const TRADE_MARKS_KEY = 'chanlun.tradeMarks.mode.v1';
  const TRADE_MARKS_MODES = Object.freeze([
    { id: 'subtle', short: '淡', label: '智能防遮挡', desc: '平仓后自动退淡不挡 K 线；揭示后半透明展示，悬停/重审时自动提亮' },
    { id: 'hidden', short: '隐', label: '已平隐藏', desc: '平仓结束的交易自动隐藏（仅在「逐笔盲视重审」聚焦该笔时显示）' },
    { id: 'full',   short: '显', label: '始终高亮', desc: '所有开平仓胶囊始终高对比度显示' },
  ]);
  const _tmModeSet = new Set(TRADE_MARKS_MODES.map(m => m.id));
  let _tmModeCache = null;

  const TradeMarks = {
    MODES: TRADE_MARKS_MODES,
    getMode() {
      if (_tmModeCache) return _tmModeCache;
      let val = 'subtle';
      try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(TRADE_MARKS_KEY) : null;
        if (raw && _tmModeSet.has(raw)) val = raw;
      } catch {}
      _tmModeCache = val;
      return val;
    },
    setMode(mode) {
      const next = _tmModeSet.has(mode) ? mode : 'subtle';
      _tmModeCache = next;
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(TRADE_MARKS_KEY, next);
      } catch {}
      try {
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent('chanlun:trade-marks-changed', { detail: { mode: next } }));
        }
      } catch {}
      return next;
    },
    cycleMode() {
      const cur = TradeMarks.getMode();
      const idx = TRADE_MARKS_MODES.findIndex(m => m.id === cur);
      const next = TRADE_MARKS_MODES[(idx + 1) % TRADE_MARKS_MODES.length].id;
      return TradeMarks.setMode(next);
    },
    meta(mode) {
      const id = _tmModeSet.has(mode) ? mode : TradeMarks.getMode();
      return TRADE_MARKS_MODES.find(m => m.id === id) || TRADE_MARKS_MODES[0];
    },
  };

  function createTradeVisualPrimitive(chart, series, opts = {}) {
    if (!chart || !series || typeof series.attachPrimitive !== 'function') return null;
    const getState = typeof opts.getState === 'function' ? opts.getState : () => ({});
    const mapTime = typeof opts.mapTime === 'function'
      ? opts.mapTime
      : (ts, clockEndSec) => (Number.isFinite(ts) ? ts : null);
    let reqUpdate = null;
    let hitBoxes = [];
    let hoveredPosKey = null;

    function drawRoundRect(ctx, x, y, w, h, r) {
      const rad = Math.min(r, w * 0.5, h * 0.5);
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, w, h, rad);
      } else {
        ctx.moveTo(x + rad, y);
        ctx.lineTo(x + w - rad, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
        ctx.lineTo(x + w, y + h - rad);
        ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
        ctx.lineTo(x + rad, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
        ctx.lineTo(x, y + rad);
        ctx.quadraticCurveTo(x, y, x + rad, y);
        ctx.closePath();
      }
    }

    function fmtBadgeVal(tl) {
      if (Number.isFinite(tl?.rFinal)) return `${tl.rFinal >= 0 ? '+' : ''}${tl.rFinal.toFixed(1)}R`;
      const u = Number(tl?.pnlU);
      if (!Number.isFinite(u)) return '';
      const abs = Math.abs(u);
      const s = abs >= 1000 ? `${(abs / 1000).toFixed(1)}k` : `${Math.round(abs)}`;
      return `${u >= 0 ? '+' : '-'}${s}U`;
    }

    function resolveNodeX(timeScale, ts, clk, bars) {
      const mapped = mapTime(ts, clk, bars);
      if (mapped == null) return null;
      const x = timeScale.timeToCoordinate(mapped);
      return Number.isFinite(x) ? x : null;
    }

    function computePalette(light) {
      return {
        longBg: light ? '#047857' : '#059669',
        longBorder: light ? '#065f46' : '#34d399',
        shortBg: light ? '#be123c' : '#e11d48',
        shortBorder: light ? '#9f1239' : '#fb7185',
        addBg: light ? '#1d4ed8' : '#2563eb',
        addBorder: light ? '#1e40af' : '#60a5fa',
        partBg: light ? '#b45309' : '#d97706',
        partBorder: light ? '#92400e' : '#fbbf24',
        beBg: light ? '#0e7490' : '#0891b2',
        beBorder: light ? '#155e75' : '#22d3ee',
        winLine: light ? '#059669' : '#34d399',
        lossLine: light ? '#e11d48' : '#fb7185',
        halo: light ? 'rgba(255,255,255,0.92)' : 'rgba(11,16,24,0.92)',
        stopLine: light ? 'rgba(225,29,72,0.72)' : 'rgba(251,113,133,0.78)',
        stopFill: light ? 'rgba(225,29,72,0.08)' : 'rgba(244,63,94,0.12)',
        bandFill: light ? 'rgba(37,99,235,0.06)' : 'rgba(59,130,246,0.09)',
        bandEdge: light ? 'rgba(37,99,235,0.22)' : 'rgba(96,165,250,0.28)',
        mfeBg: light ? '#fffbeb' : '#1e293b',
        mfeBorder: light ? '#d97706' : '#fbbf24',
        mfeTxt: light ? '#92400e' : '#fde68a',
        missBg: light ? '#6d28d9' : '#7c3aed',
        missBorder: light ? '#5b21b6' : '#c4b5fd',
        skipBg: light ? '#0f766e' : '#0d9488',
        skipBorder: light ? '#115e59' : '#5eead4',
        beacon: light ? 'rgba(245,158,11,0.55)' : 'rgba(251,191,36,0.65)',
        text: '#ffffff',
      };
    }

    function isBeforeCutoff(ts, clk, cutoffSec) {
      if (!Number.isFinite(cutoffSec)) return true;
      if (Number.isFinite(clk)) return clk <= cutoffSec + 1;
      if (Number.isFinite(ts)) return ts <= cutoffSec;
      return true;
    }

    const bgRenderer = {
      draw(target) {
        const st = getState() || {};
        const timelines = Array.isArray(st.timelines) ? st.timelines : [];
        const focusedKey = st.focusedPosKey || null;
        if (!timelines.length || !focusedKey) return;
        const focusTl = timelines.find(t => t.posKey === focusedKey);
        if (!focusTl) return;

        const timeScale = chart.timeScale();
        const bars = st.bars || null;
        const cutoffSec = Number.isFinite(st.visibleEndSec) ? st.visibleEndSec : null;
        const pal = computePalette(!!st.light);

        target.useMediaCoordinateSpace(scope => {
          const ctx = scope.context;
          const W = scope.mediaSize.width;
          const H = scope.mediaSize.height;
          if (!(W > 0 && H > 0)) return;

          const e0 = focusTl.entryLegs?.[0];
          if (!e0 || !isBeforeCutoff(e0.ts, e0.clockEndSec, cutoffSec)) return;
          const x0 = resolveNodeX(timeScale, e0.ts, e0.clockEndSec, bars);
          const yEntry = series.priceToCoordinate(focusTl.entryPrice);
          const lastEx = focusTl.exitLegs?.[focusTl.exitLegs.length - 1];
          const showExit = lastEx && isBeforeCutoff(lastEx.ts, lastEx.clockEndSec, cutoffSec);
          const x1 = showExit ? resolveNodeX(timeScale, lastEx.ts, lastEx.clockEndSec, bars) : null;

          ctx.save();
          // 1) 聚焦交易垂直光带
          if (x0 != null && x1 != null && x1 >= x0) {
            const left = Math.max(0, Math.min(x0, x1) - 6);
            const right = Math.min(W, Math.max(x0, x1) + 6);
            if (right > left) {
              ctx.fillStyle = pal.bandFill;
              ctx.fillRect(left, 0, right - left, H);
              ctx.strokeStyle = pal.bandEdge;
              ctx.lineWidth = 1;
              ctx.setLineDash([4, 4]);
              ctx.beginPath();
              ctx.moveTo(x0, 0); ctx.lineTo(x0, H);
              ctx.moveTo(x1, 0); ctx.lineTo(x1, H);
              ctx.stroke();
              ctx.setLineDash([]);
            }
          } else if (x0 != null) {
            // 盲视重审中：单点垂直引导光柱
            ctx.strokeStyle = pal.bandEdge;
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(x0, 0); ctx.lineTo(x0, H);
            ctx.stroke();
            ctx.setLineDash([]);
          }

          // 2) 初始 1R 止损风险带（聚焦单专属）
          if (Number.isFinite(focusTl.initialStop) && focusTl.initialStop > 0 && yEntry != null && x0 != null) {
            const yStop = series.priceToCoordinate(focusTl.initialStop);
            if (yStop != null) {
              const rx0 = Math.max(0, x0 - 4);
              const rx1 = x1 != null ? Math.min(W, Math.max(x0 + 24, x1 + 4)) : Math.min(W, x0 + 110);
              const top = Math.min(yEntry, yStop);
              const height = Math.abs(yStop - yEntry);
              if (rx1 > rx0 && height >= 1) {
                ctx.fillStyle = pal.stopFill;
                ctx.fillRect(rx0, top, rx1 - rx0, height);
              }
              ctx.strokeStyle = pal.stopLine;
              ctx.lineWidth = 1.25;
              ctx.setLineDash([5, 3]);
              ctx.beginPath();
              ctx.moveTo(rx0, yStop);
              ctx.lineTo(rx1, yStop);
              ctx.stroke();
              ctx.setLineDash([]);
            }
          }
          ctx.restore();
        });
      },
    };

    const fgRenderer = {
      draw(target) {
        const st = getState() || {};
        const timelines = Array.isArray(st.timelines) ? st.timelines : [];
        const openPos = Array.isArray(st.openPositions) ? st.openPositions : [];
        const missedSpots = Array.isArray(st.missedSpots) ? st.missedSpots : [];
        if (!timelines.length && !openPos.length && !missedSpots.length) {
          hitBoxes = [];
          return;
        }

        const timeScale = chart.timeScale();
        const bars = st.bars || null;
        const focusedKey = st.focusedPosKey || null;
        const focusedSpotId = st.focusedSpotId || null;
        const activeStepKey = st.activeStepKey || null;
        const cutoffSec = Number.isFinite(st.visibleEndSec) ? st.visibleEndSec : null;
        const pal = computePalette(!!st.light);
        const dimOthers = !!(focusedKey || focusedSpotId);
        const revealed = st.revealed !== false;
        const closedMode = st.closedMode || TradeMarks.getMode();

        target.useMediaCoordinateSpace(scope => {
          const ctx = scope.context;
          const W = scope.mediaSize.width;
          const H = scope.mediaSize.height;
          if (!(W > 0 && H > 0)) return;

          const placed = [];
          const nextHitBoxes = [];
          ctx.save();
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';

          const placePill = (cx, anchorY, preferAbove, text, style, meta) => {
            const compact = !!style.compact;
            ctx.font = compact
              ? '600 10px ui-sans-serif, system-ui, -apple-system, "PingFang SC", sans-serif'
              : '700 11px ui-sans-serif, system-ui, -apple-system, "PingFang SC", sans-serif';
            const padX = compact ? 5 : 7;
            const ph = compact ? 16 : 19;
            const tw = ctx.measureText(text).width;
            const pw = Math.ceil(tw + padX * 2);
            let px = Math.round(cx - pw * 0.5);
            px = Math.max(4, Math.min(W - pw - 4, px));
            const stemGap = compact ? 22 : 20;
            let py = preferAbove ? Math.round(anchorY - stemGap - ph) : Math.round(anchorY + stemGap);

            const collides = (x1, y1, w1, h1) => placed.some(b =>
              x1 < b.x + b.w + 3 && x1 + w1 + 3 > b.x && y1 < b.y + b.h + 3 && y1 + h1 + 3 > b.y
            );

            let tries = 0;
            const dir = preferAbove ? -1 : 1;
            while (tries < 6 && collides(px, py, pw, ph)) {
              py += dir * (ph + 4);
              tries++;
            }
            if (py < 6) {
              py = Math.min(H - ph - 6, Math.round(anchorY + stemGap));
              let t2 = 0;
              while (t2 < 4 && collides(px, py, pw, ph)) { py += ph + 4; t2++; }
            } else if (py > H - ph - 6) {
              py = Math.max(6, Math.round(anchorY - stemGap - ph));
              let t2 = 0;
              while (t2 < 4 && collides(px, py, pw, ph)) { py -= ph + 4; t2++; }
            }
            py = Math.max(4, Math.min(H - ph - 4, py));
            placed.push({ x: px, y: py, w: pw, h: ph });

            // 引导茎（连接锚点与胶囊）
            const stemY = py + ph < anchorY ? py + ph : (py > anchorY ? py : anchorY);
            ctx.save();
            ctx.strokeStyle = style.border;
            ctx.lineWidth = meta?.isFocusNode ? 2 : (compact ? 1 : 1.3);
            ctx.globalAlpha = style.alpha ?? 1;
            ctx.beginPath();
            ctx.moveTo(cx, anchorY);
            ctx.lineTo(Math.max(px + 6, Math.min(px + pw - 6, cx)), stemY);
            ctx.stroke();

            // 胶囊底色 + 边框 + 文字
            ctx.fillStyle = style.bg;
            drawRoundRect(ctx, px, py, pw, ph, compact ? 5 : 6);
            ctx.fill();
            ctx.lineWidth = meta?.isFocusNode ? 2 : 1;
            ctx.strokeStyle = meta?.isFocusNode ? '#fbbf24' : style.border;
            ctx.stroke();

            ctx.fillStyle = style.txt || pal.text;
            ctx.fillText(text, px + padX, py + ph * 0.5 + 0.5);
            ctx.restore();

            if (meta) {
              nextHitBoxes.push({ x: px - 2, y: py - 2, w: pw + 4, h: ph + 4, ...meta });
            }
          };

          const drawAnchor = (x, y, shape, fill, alpha, highlightRing, mini = false) => {
            ctx.save();
            ctx.globalAlpha = alpha;
            if (highlightRing) {
              ctx.strokeStyle = pal.beacon;
              ctx.lineWidth = 2.5;
              ctx.beginPath();
              ctx.arc(x, y, 10, 0, Math.PI * 2);
              ctx.stroke();
            }
            ctx.fillStyle = fill;
            ctx.strokeStyle = pal.halo;
            ctx.lineWidth = mini ? 1 : 1.5;
            if (shape === 'diamond') {
              const s = highlightRing ? 6.5 : (mini ? 3.2 : 4.5);
              ctx.beginPath();
              ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y);
              ctx.closePath();
              ctx.fill(); ctx.stroke();
            } else if (shape === 'square') {
              const s = highlightRing ? 5.2 : (mini ? 2.6 : 3.8);
              ctx.fillRect(x - s, y - s, s * 2, s * 2);
              ctx.strokeRect(x - s, y - s, s * 2, s * 2);
            } else {
              const r = highlightRing ? 5.8 : (mini ? 2.8 : 4.2);
              ctx.beginPath();
              ctx.arc(x, y, r, 0, Math.PI * 2);
              ctx.fill(); ctx.stroke();
            }
            ctx.restore();
          };

          // 先画非聚焦交易，再画悬停交易，最后画聚焦交易置顶
          const ordered = timelines.slice().sort((a, b) => {
            const ar = a.posKey === focusedKey ? 2 : (a.posKey === hoveredPosKey ? 1 : 0);
            const br = b.posKey === focusedKey ? 2 : (b.posKey === hoveredPosKey ? 1 : 0);
            return ar - br;
          });

          for (const tl of ordered) {
            const isFocus = tl.posKey === focusedKey;
            const isHover = !isFocus && hoveredPosKey === tl.posKey;

            // 「隐」模式：非盲视重审焦点单彻底隐藏，纯看 K 线
            if (!isFocus && closedMode === 'hidden') continue;

            // 视觉降噪分级：
            // 1) 聚焦/悬停单：100% 高亮全胶囊
            // 2) 盲视重审期间的其他非焦点单：仅极淡微点（无胶囊不挡图）
            // 3) 「淡」模式 + 练习推进中（尚未揭晓）：已平仓单自动缩为极淡微点（不挡 K 线），悬停可临时提亮查看
            // 4) 「淡」模式 + 揭示后：半透明紧凑胶囊（alpha 0.44），不糊住 K 线，悬停瞬间提亮至 100%
            // 5) 「显」模式：清晰展示（alpha 0.88）
            const dotsOnly = !isFocus && !isHover && (
              dimOthers || (closedMode === 'subtle' && !revealed)
            );
            const compactPill = !isFocus && !isHover && closedMode === 'subtle';
            const alpha = (isFocus || isHover)
              ? 1
              : (dimOthers ? 0.16 : (dotsOnly ? 0.28 : (closedMode === 'subtle' ? 0.44 : 0.88)));
            const lineAlpha = (isFocus || isHover)
              ? 0.92
              : (dimOthers ? 0.10 : (dotsOnly ? 0.16 : (closedMode === 'subtle' ? 0.30 : 0.68)));

            const isLong = tl.dir !== -1;
            const isWin = (tl.pnlU || 0) >= 0;
            const lineCol = isWin ? pal.winLine : pal.lossLine;

            // 收集可见时间线节点
            const pts = [];
            for (const e of (tl.entryLegs || [])) {
              if (!isBeforeCutoff(e.ts, e.clockEndSec, cutoffSec)) continue;
              const x = resolveNodeX(timeScale, e.ts, e.clockEndSec, bars);
              const y = series.priceToCoordinate(e.price);
              if (x == null || y == null) continue;
              pts.push({
                kind: e.legIdx === 0 ? 'entry' : 'add',
                stepKey: e.legIdx === 0 ? 'entry' : `add:${e.legIdx}`,
                legIdx: e.legIdx,
                x, y, price: e.price,
              });
            }
            for (const ex of (tl.exitLegs || [])) {
              if (!isBeforeCutoff(ex.ts, ex.clockEndSec, cutoffSec)) continue;
              const x = resolveNodeX(timeScale, ex.ts, ex.clockEndSec, bars);
              const y = series.priceToCoordinate(ex.price);
              if (x == null || y == null) continue;
              pts.push({
                kind: ex.partial ? 'partial' : 'exit',
                stepKey: `exit:${ex.legIdx}`,
                legIdx: ex.legIdx,
                x, y, price: ex.price, ex,
              });
            }
            if (!pts.length) continue;

            // 1) 开→加→平连线
            if (pts.length >= 2) {
              ctx.save();
              ctx.globalAlpha = lineAlpha;
              if (isFocus || isHover || closedMode === 'full') {
                // 聚焦/高亮时叠加衬光描边增强辨识度
                ctx.strokeStyle = pal.halo;
                ctx.lineWidth = (isFocus || isHover) ? 4.2 : 2.6;
                ctx.lineCap = 'round';
                ctx.lineJoin = 'round';
                ctx.beginPath();
                pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
                ctx.stroke();
              }

              ctx.strokeStyle = lineCol;
              ctx.lineWidth = (isFocus || isHover) ? 2.4 : (dotsOnly ? 1.1 : 1.4);
              const finalEx = pts[pts.length - 1]?.ex;
              if (dotsOnly || (finalEx?.isStopLike && !isWin)) ctx.setLineDash([4, 4]);
              ctx.beginPath();
              pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.restore();
            }

            // 2) 各节点锚点与胶囊徽标
            for (const pt of pts) {
              if (pt.x < -30 || pt.x > W + 30) continue;
              const isFocusNode = isFocus && activeStepKey === pt.stepKey;
              const meta = { kind: 'trade', posKey: tl.posKey, stepKey: pt.stepKey, isFocusNode };

              // 锚点本身也注册热区，方便微点态悬停提亮或点击直达重审
              nextHitBoxes.push({ x: pt.x - 9, y: pt.y - 9, w: 18, h: 18, ...meta });

              if (pt.kind === 'entry') {
                const bg = isLong ? pal.longBg : pal.shortBg;
                const border = isLong ? pal.longBorder : pal.shortBorder;
                drawAnchor(pt.x, pt.y, 'circle', bg, alpha, isFocusNode, dotsOnly);
                if (!dotsOnly) {
                  const lbl = `${isLong ? '▲ 多' : '▼ 空'}#${tl.posNum}`;
                  placePill(pt.x, pt.y, !isLong, lbl, { bg, border, alpha, compact: compactPill }, meta);
                }
              } else if (pt.kind === 'add') {
                drawAnchor(pt.x, pt.y, 'diamond', pal.addBg, alpha, isFocusNode, dotsOnly);
                if (!dotsOnly) {
                  placePill(pt.x, pt.y, !isLong, `+加${pt.legIdx}`, { bg: pal.addBg, border: pal.addBorder, alpha, compact: compactPill }, meta);
                }
              } else if (pt.kind === 'partial') {
                drawAnchor(pt.x, pt.y, 'diamond', pal.partBg, alpha, isFocusNode, dotsOnly);
                if (!dotsOnly) {
                  const pct = Math.round((pt.ex?.ratio || 0.5) * 100);
                  const pTxt = pct === 33 ? '减1/3' : (pct === 50 ? '减半' : `减${pct}%`);
                  placePill(pt.x, pt.y, isLong, pTxt, { bg: pal.partBg, border: pal.partBorder, alpha, compact: compactPill }, meta);
                }
              } else {
                const ex = pt.ex;
                const isBe = ex?.isStopLike && Math.abs(tl.pnlU || 0) < Math.max(5, (tl.r0 || 100) * 0.15);
                const bg = isBe ? pal.beBg : (isWin ? pal.longBg : pal.shortBg);
                const border = isBe ? pal.beBorder : (isWin ? pal.longBorder : pal.shortBorder);
                drawAnchor(pt.x, pt.y, 'square', bg, alpha, isFocusNode, dotsOnly);
                if (!dotsOnly) {
                  const prefix = isBe ? '保' : (ex?.isStopLike && !isWin ? '损' : '平');
                  const valTxt = fmtBadgeVal(tl);
                  placePill(pt.x, pt.y, isLong, `${prefix}${valTxt ? ' ' + valTxt : ''}`, { bg, border, alpha, compact: compactPill }, meta);
                }
              }
            }

            // 3) 聚焦单全貌时的 MFE 峰值菱形（盲视遮蔽期间不绘制，防泄露）
            if (isFocus && cutoffSec == null && tl.mfeR != null && tl.mfeR >= 0.4 && Number.isFinite(tl.mfeTs) && Number.isFinite(tl.mfePx)) {
              const mx = resolveNodeX(timeScale, tl.mfeTs, null, bars);
              const my = series.priceToCoordinate(tl.mfePx);
              if (mx != null && my != null && mx >= 0 && mx <= W) {
                drawAnchor(mx, my, 'diamond', pal.mfeBorder, 0.98, false);
                placePill(mx, my, isLong, `★峰值 +${tl.mfeR.toFixed(1)}R`, {
                  bg: pal.mfeBg, border: pal.mfeBorder, txt: pal.mfeTxt, alpha: 0.96,
                }, null);
              }
            }
          }

          // 4) 在仓活跃持仓开仓/加仓标记（紧凑半透明，提示仓位但不遮挡 K 线）
          const openAlpha = closedMode === 'hidden' ? 0.55 : (closedMode === 'full' ? 0.90 : 0.72);
          for (const p of openPos) {
            const isLong = p.side !== '空';
            const entries = Array.isArray(p.entries) ? p.entries : [];
            const pts = [];
            entries.forEach((e, idx) => {
              const x = resolveNodeX(timeScale, e.t, e.clockEndSec, bars);
              const y = series.priceToCoordinate(e.price);
              if (x == null || y == null) return;
              pts.push({ x, y, idx });
              const bg = idx === 0 ? (isLong ? pal.longBg : pal.shortBg) : pal.addBg;
              const border = idx === 0 ? (isLong ? pal.longBorder : pal.shortBorder) : pal.addBorder;
              drawAnchor(x, y, idx === 0 ? 'circle' : 'diamond', bg, openAlpha, false, false);
              if (x >= -30 && x <= W + 30) {
                placePill(x, y, !isLong, idx === 0 ? `${isLong ? '▲ 多' : '▼ 空'}#${p.id}` : `+加${idx}`, {
                  bg, border, alpha: openAlpha, compact: true,
                }, null);
              }
            });
            if (pts.length >= 2) {
              ctx.save();
              ctx.globalAlpha = openAlpha * 0.7;
              ctx.strokeStyle = pal.addBorder;
              ctx.lineWidth = 1.4;
              ctx.setLineDash([4, 3]);
              ctx.beginPath();
              pts.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
              ctx.stroke();
              ctx.restore();
            }
          }

          // 5) 补标的「踏空漏单 / 精彩忍手」点位（盲视遮蔽期间仅展示已发生点；「隐」模式仅重审时展示）
          if (closedMode !== 'hidden' || focusedKey || focusedSpotId) {
            const baseSpotAlpha = dimOthers ? 0.45 : (closedMode === 'subtle' ? 0.68 : 0.94);
            for (const sp of missedSpots) {
              if (!isBeforeCutoff(sp.ts, null, cutoffSec)) continue;
              const x = resolveNodeX(timeScale, sp.ts, null, bars);
              const y = series.priceToCoordinate(sp.price);
              if (x == null || y == null || x < -30 || x > W + 30) continue;
              const isSkip = sp.kind === 'good_skip';
              const isSpotFocus = !!(focusedSpotId && sp.id === focusedSpotId);
              const spotAlpha = isSpotFocus ? 1 : baseSpotAlpha;
              const bg = isSkip ? pal.skipBg : pal.missBg;
              const border = isSkip ? pal.skipBorder : pal.missBorder;
              drawAnchor(x, y, 'diamond', bg, spotAlpha, isSpotFocus, isSpotFocus);
              const lbl = isSkip ? '🛡 忍手' : `★ 漏${sp.side || '单'}`;
              placePill(x, y, sp.side === '空', lbl, { bg, border, alpha: spotAlpha, compact: !isSpotFocus }, { kind: 'missed', spotId: sp.id });
            }
          }

          ctx.restore();
          hitBoxes = nextHitBoxes;
        });
      },
    };

    const bgView = { zOrder() { return 'bottom'; }, update() {}, renderer() { return bgRenderer; } };
    const fgView = { zOrder() { return 'top'; }, update() {}, renderer() { return fgRenderer; } };

    const primitive = {
      attached(param) { reqUpdate = param?.requestUpdate || null; },
      detached() { reqUpdate = null; hitBoxes = []; hoveredPosKey = null; },
      updateAllViews() {},
      paneViews() { return [bgView, fgView]; },
    };

    series.attachPrimitive(primitive);

    function hitTest(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      for (let i = hitBoxes.length - 1; i >= 0; i--) {
        const b = hitBoxes[i];
        if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return b;
      }
      return null;
    }

    return {
      primitive,
      refresh() { try { reqUpdate?.(); } catch {} },
      hitTest,
      setHoverPoint(x, y) {
        const hit = (Number.isFinite(x) && Number.isFinite(y)) ? hitTest(x, y) : null;
        const nextKey = hit?.kind === 'trade' ? (hit.posKey || null) : null;
        if (nextKey !== hoveredPosKey) {
          hoveredPosKey = nextKey;
          try { reqUpdate?.(); } catch {}
        }
        return hit;
      },
      clearHover() {
        if (hoveredPosKey != null) {
          hoveredPosKey = null;
          try { reqUpdate?.(); } catch {}
        }
      },
      detach() {
        try { series.detachPrimitive?.(primitive); } catch {}
        reqUpdate = null;
        hitBoxes = [];
        hoveredPosKey = null;
      },
    };
  }

  // ==================== 苹果风 1.5px 单色矢量图标库 ====================
  const ICON_PATHS = {
    bolt: '<path d="M9.2 1.8 3.6 9.2h4.2L6.8 14.2l5.6-7.4H8.2l1-5Z"/>',
    target: '<circle cx="8" cy="8" r="5.8"/><circle cx="8" cy="8" r="2.7"/><circle cx="8" cy="8" r=".8" fill="currentColor"/>',
    compass: '<circle cx="8" cy="8" r="5.8"/><path d="m10.6 5.4-1.5 3.7-3.7 1.5 1.5-3.7 3.7-1.5Z"/>',
    book: '<path d="M2.6 3.2h4a2 2 0 0 1 1.4.6 2 2 0 0 1 1.4-.6h4v9.6h-4a2 2 0 0 0-1.4.6 2 2 0 0 0-1.4-.6h-4V3.2Z"/><path d="M8 3.8v9.6"/>',
    calendar: '<rect x="2.2" y="3.2" width="11.6" height="10.6" rx="2"/><path d="M2.4 6.6h11.2M5.4 2v2.2M10.6 2v2.2"/>',
    sliders: '<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/><circle cx="5.5" cy="4.5" r="1.4" fill="var(--surface, #111)"/><circle cx="10.5" cy="8" r="1.4" fill="var(--surface, #111)"/><circle cx="6.8" cy="11.5" r="1.4" fill="var(--surface, #111)"/>',
    eye: '<path d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8Z"/><circle cx="8" cy="8" r="1.9"/>',
    lock: '<rect x="3.2" y="7" width="9.6" height="6.8" rx="1.8"/><path d="M5.4 7V5.2a2.6 2.6 0 0 1 5.2 0V7"/>',
    pen: '<path d="M11.6 2.4a1.4 1.4 0 0 1 2 2L5.5 12.5 2.5 13.5l1-3 8.1-8.1Z"/>',
    layers: '<path d="m8 2.4 5.8 3.1L8 8.6 2.2 5.5 8 2.4Z"/><path d="m2.2 8.2 5.8 3.1 5.8-3.1"/><path d="m2.2 10.8 5.8 3.1 5.8-3.1"/>',
    chart: '<path d="M2.4 12.6h11.2"/><path d="m3.4 9.8 3-3 2.4 2.2 3.8-4.4"/>',
    stats: '<path d="M3.2 12.8V8.4M8 12.8V4.2M12.8 12.8V6.4"/>',
    refresh: '<path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.6"/><path d="M13.4 2.8v2.6h-2.6"/>',
    tag: '<path d="M2.4 8.2V3.6A1.2 1.2 0 0 1 3.6 2.4h4.6l5.4 5.4-5.4 5.4-5.8-5Z"/><circle cx="5.4" cy="5.4" r=".9" fill="currentColor"/>',
    search: '<circle cx="7.2" cy="7.2" r="4.5"/><path d="m10.7 10.7 2.8 2.8"/>',
    filter: '<path d="M2.4 3.4h11.2L9.4 8.2v4l-2.8 1.2V8.2L2.4 3.4Z"/>',
    gear: '<circle cx="8" cy="8" r="2.2"/><path d="M8 2.1v1.5M8 12.4v1.5M2.1 8h1.5M12.4 8h1.5M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1"/>',
    briefcase: '<rect x="2.2" y="4.8" width="11.6" height="8.6" rx="1.8"/><path d="M5.6 4.8V3.5A1.3 1.3 0 0 1 6.9 2.2h2.2a1.3 1.3 0 0 1 1.3 1.3v1.3"/>',
    play: '<path d="M5 3.6 12.4 8 5 12.4V3.6Z" fill="currentColor" stroke="none"/>',
    shield: '<path d="M8 2.2 13 4.2v3.6c0 3.1-2.1 5.2-5 6.1-2.9-.9-5-3-5-6.1V4.2L8 2.2Z"/>',
    star: '<path d="m8 2.2 1.8 3.6 4 .6-2.9 2.8.7 4L8 11.3 4.4 13.2l.7-4-2.9-2.8 4-.6L8 2.2Z"/>',
    flag: '<path d="M3.6 13.8V2.8h7.6l-1.4 3 1.4 3H3.6"/>',
    trash: '<path d="M3.2 4.6h9.6M5.8 4.6V3.2h4.4v1.4M4.6 4.6l.6 8.4h5.6l.6-8.4"/>',
    spark: '<path d="M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6 8 2.2Z"/>',
    grid: '<rect x="2.4" y="2.4" width="4.6" height="4.6" rx="1.2"/><rect x="9" y="2.4" width="4.6" height="4.6" rx="1.2"/><rect x="2.4" y="9" width="4.6" height="4.6" rx="1.2"/><rect x="9" y="9" width="4.6" height="4.6" rx="1.2"/>',
    map: '<path d="M2.2 4.2 6 2.8l4 1.4 3.8-1.4v9L10 13.2 6 11.8l-3.8 1.4v-9Z"/><path d="M6 2.8v9M10 4.2v9"/>',
    film: '<rect x="2.2" y="3.2" width="11.6" height="9.6" rx="1.8"/><path d="m6.6 6 3.8 2-3.8 2V6Z" fill="currentColor" stroke="none"/>',
    inbox: '<path d="M2.4 9.2 4 3.4h8l1.6 5.8v3.4a1.2 1.2 0 0 1-1.2 1.2H3.6a1.2 1.2 0 0 1-1.2-1.2V9.2Z"/><path d="M2.4 9.2h3.2l1 1.6h2.8l1-1.6h3.2"/>',
    chevronDown: '<path d="m4.5 6.4 3.5 3.5 3.5-3.5"/>',
    expand: '<path d="M9.6 2.6h3.8v3.8M6.4 13.4H2.6V9.6M13.4 2.6 9.2 6.8M2.6 13.4l4.2-4.2"/>',
  };
  function ico(name, cls = '') {
    const body = ICON_PATHS[name];
    if (!body) return '';
    return `<svg class="ms-ico${cls ? ' ' + cls : ''}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  return {
    DAY_SEC, BJT_OFFSET,
    esc, p2, dayOpenOf,
    ICON: ICON_PATHS, ico,
    fastFmtNum, calcPrecision, fmtPx, fmtInt, fmtU, fmtPct, fmtDur, fmtDurZh,
    ymdUtc, fmtBjt, fmtBjtAxis, toBjtInput, parseBjtInput,
    parseMaPeriods, fnv1aHex, copyText, downloadText, injectStyleOnce, mapPool,
    mergeBars, parseOhlcvRows, parseCsvKlines, inflateRaw, unzipAllEntries, unzipFirstText,
    fetchBinanceRest, fetchOkxCandles, fetchBinanceUmArchive, normBar, sanitizeBars,
    computeSma, computeMacd, computeAtr, foldTailIntoBuckets,
    findBarByTime, findBarIndexByTime, findBarAtOrBefore, findBarInBucket, findActiveBarIdx,
    createIdbKv,
    isLightTheme, chartPalette, createMacdBundle, applyMacdLayout,
    createStandardChart, applyStandardChartTheme, clearPriceLines,
    DRAW_TOOL_KIND, DRAW_KIND_TOOL, DRAW_TOOL_LABEL, createDrawingManager,
    ensureDistNodes, hideDistTag, updateDistTag,
    STOP_TIER_ORDER, STOP_TIER_SPEC, computeThreeTierStops, riskAt,
    posMarginOf, posAvgEntryOf, posNotionalOf, posPnlAt, posBaseOnlyPnlAt,
    ensurePosRisk, posRAt, posBeState, addBudgetOf, maxDrawdownPct,
    QO, Weekend, TradeMarks, createTradeVisualPrimitive,
    STOP_RISK_PRESETS, STOP_RISK_STORAGE_KEY, fmtLev, loadStopRiskPct, saveStopRiskPct, calcStopRiskSizing, fmtCompactMargin, formatStopRiskToast,
    niceAxisTicks, analyzeEquityCurve,
    WORKSPACE_BACKUP_FORMAT, WORKSPACE_SAFE_KEYS, isSafeBackupStorageKey, validateWorkspaceBackup, mergeStorageValue, mergeSessionFields,
  };
});
