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

  // ==================== 统一止损定仓 / 开仓保证金反算引擎 ====================
  // 主图快速下单条、加密演练、下钻开单三端共用单一真理：
  // 1) 目标止损额 = 账户净值 * (riskPct / 100)，名义仓位 = 目标止损额 / 止损距离
  // 2) 当前杠杆够用（所需保证金 <= 可用保证金且不先于止损爆仓）时保持当前杠杆，仅反算保证金
  // 3) 当前杠杆不够用时自动提高杠杆至刚好够用（最高不超过 maxLeverage 与防先爆仓上限 safeMaxLev）
  // 4) 若当前杠杆过高会在触及止损前先爆仓（stopDist * lev >= 1），自动压低至安全杠杆
  const STOP_RISK_PRESETS = Object.freeze([10, 20, 25]);

  function calcStopRiskSizing({
    equity,
    availMargin = null,
    riskPct,
    entry,
    stop,
    side = '多',
    currentLeverage = 5,
    maxLeverage = 50,
    minMargin = 1,
    marginDecimals = 0,
  } = {}) {
    const eq = Number(equity);
    const rp = Number(riskPct);
    const en = Number(entry);
    const st = Number(stop);
    const maxLev = Math.max(1, Math.floor(Number(maxLeverage) || 50));
    const curLev = Math.max(1, Math.min(maxLev, Math.round(Number(currentLeverage) || 1)));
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
      return { valid: false, error: '请先选择有效止损位再按止损比例算保证金' };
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

    // 逐仓保护：杠杆须满足 stopDist * lev < 1，防止保证金先于止损爆仓
    const safeMaxLev = Math.min(maxLev, Math.max(1, Math.floor((1 - 1e-6) / stopDist)));
    let lev = Math.min(curLev, safeMaxLev);
    const levLoweredForSafety = lev < curLev;

    let rawMargin = notionalU / lev;
    let levRaised = false;
    if (rawMargin > avail + 1e-6) {
      const neededLev = Math.ceil(notionalU / avail - 1e-9);
      const nextLev = Math.min(safeMaxLev, Math.max(lev, neededLev));
      if (nextLev > lev) {
        lev = nextLev;
        levRaised = true;
        rawMargin = notionalU / lev;
      }
    }

    const cappedByAvail = rawMargin > avail + Math.max(0.5 / pow, 1e-6);
    let margin = cappedByAvail ? avail : roundM(rawMargin);
    if (margin > avail) margin = avail;
    if (margin < minM) margin = Math.min(avail, minM);

    const actualNotionalU = margin * lev;
    const actualLossU = actualNotionalU * stopDist;
    const actualRiskPct = eq > 0 ? (actualLossU / eq) * 100 : 0;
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
      levRaised,
      levLoweredForSafety,
      levAdjusted: lev !== curLev,
      cappedByAvail,
      liqBeforeStop,
      safeMaxLev,
    };
  }

  function fmtCompactMargin(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '0U';
    if (n >= 1000) return `${(n / 1000).toFixed(1)}kU`;
    return `${Math.round(n)}U`;
  }

  function formatStopRiskToast(sz, extra = '') {
    if (!sz || !sz.valid) return sz?.error || '无法按止损比例算仓';
    const mTxt = `${sz.margin.toLocaleString('en-US')}U`;
    const lossTxt = `${Math.round(sz.actualLossU).toLocaleString('en-US')}U (${sz.actualRiskPct.toFixed(1)}%)`;
    const suffix = extra ? ` · ${extra}` : '';
    if (sz.cappedByAvail) {
      return `⚠ 止损 ${sz.riskPct}% 联动：可用保证金封顶 ${mTxt} · ${sz.leverage}x，实际触损约 ${lossTxt}${suffix}`;
    }
    const levNote = sz.levRaised
      ? `自动提至 ${sz.leverage}x`
      : (sz.levLoweredForSafety ? `防先爆仓调至 ${sz.leverage}x` : `${sz.leverage}x`);
    return `✓ 止损 ${sz.riskPct}% 联动：保证金 ${mTxt} · ${levNote}（触损约亏 ${lossTxt}）${suffix}`;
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
    'chan.holding.progress.v1',
    'chan.qbank.questions.v1',
    'chan.qbank.logicTags.v1',
    'chanlun.logic.cards.v1',
    'chanlun.logic.patterns.v1',
    'chanlun.logic.taboos.v1',
    'chanlun.logic.sbg.v1',
    'chanlun.struct.v1',
    'chanlun.ann.v1',
    'chan.crypto_drill.prefs.v1',
    'chan.trader_replay.annotations.v1',
    'chan.trader_replay.custom_tags.v1',
    'chan_drawings_v2',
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
    return { ok: true, sessions, storage, tagCatalog };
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
      if (key === 'chanlun.quick.templates.v1' || key === 'chan.qbank.questions.v1') {
        const a = JSON.parse(localRaw), b = JSON.parse(incomingRaw);
        if (!Array.isArray(a) || !Array.isArray(b)) return { changed: false, value: localRaw };
        const idOf = x => x?.id || x?.name || JSON.stringify(x);
        const seen = new Set(a.map(idOf));
        const merged = a.slice();
        let added = 0;
        for (const item of b) {
          const k = idOf(item);
          if (!seen.has(k)) { seen.add(k); merged.push(item); added++; }
        }
        return added ? { changed: true, value: JSON.stringify(merged), added } : { changed: false, value: localRaw };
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
    } catch {
      return { changed: false, value: localRaw };
    }
    // 非数组配置类键：保留本机非空配置，不做破坏性覆盖
    return { changed: false, value: localRaw };
  }

  return {
    DAY_SEC, BJT_OFFSET,
    esc, p2, dayOpenOf,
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
    ensureDistNodes, hideDistTag, updateDistTag,
    STOP_RISK_PRESETS, calcStopRiskSizing, fmtCompactMargin, formatStopRiskToast,
    niceAxisTicks, analyzeEquityCurve,
    WORKSPACE_BACKUP_FORMAT, WORKSPACE_SAFE_KEYS, isSafeBackupStorageKey, validateWorkspaceBackup, mergeStorageValue,
  };
});
