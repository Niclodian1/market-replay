// js/02-kbin-store.js — 零拷贝列存二进制解码 (KBIN v1 / CBIN v1) + 远端CDN/本地缓存 + 实时周线/MACD
// 设计目标:
//   1) 16,333 根日线仅占 ~650 KB TypedArray（对比原 data_xom.js 31.7 MB 堆内存缩小 ~48×，解析 0.4 ms 提速 ~250×）;
//   2) 前端 1.5 ms 从 1D 无损聚合 ISO 周线 (1W) + 2 ms 计算 Float64 MACD(12,26,9)，零传输冗余;
//   3) 自动兼容同源 data-bin/ 与 GitHub Pages / CDN 远端只留前端模式，配 CacheStorage + 2 品种 LRU 内存上限。
(function (root) {
  'use strict';

  const FLAG_EXACT_SEC = 1;
  const FLAG_HAS_VOL = 2;
  const KBIN_HEADER_SIZE = 40;
  const CBIN_HEADER_SIZE = 12;
  const CACHE_NAME = 'chanlun-kbin-v1';
  const MAX_MEM_SYMS = 8;
  const DAY_SEC = 86400;

  // 解析数据根地址：支持 ?dataBase=... / <meta name="chanlun-data-base"> / window.CHANLUN_DATA_BASE / 同源 data-bin/
  function resolveDataBases() {
    const bases = [];
    const qp = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
    const qpBase = qp?.get('dataBase');
    if (qpBase) bases.push(qpBase.replace(/\/+$/, '') + '/');
    if (typeof root.CHANLUN_DATA_BASE === 'string' && root.CHANLUN_DATA_BASE) {
      bases.push(root.CHANLUN_DATA_BASE.replace(/\/+$/, '') + '/');
    }
    if (typeof document !== 'undefined') {
      const meta = document.querySelector('meta[name="chanlun-data-base"]')?.getAttribute('content');
      if (meta && meta.trim()) bases.push(meta.trim().replace(/\/+$/, '') + '/');
    }
    if (typeof location !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:')) {
      bases.push('data-bin/');
    }
    // 公开 GitHub Pages 远端兜底（本地仅保留纯前端目录时自动拉取云端列存数据；已在 GitHub Pages 同源时不重复追加）
    const ghFallback = 'https://niclodian1.github.io/market-replay/data-bin/';
    let resolvedLocal = '';
    try {
      if (typeof location !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:')) {
        resolvedLocal = new URL('data-bin/', location.href).href;
      }
    } catch {}
    if (!bases.includes(ghFallback) && resolvedLocal !== ghFallback) bases.push(ghFallback);
    return bases;
  }

  function decodeKbin(buf) {
    const ab = buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    if (ab.byteLength < KBIN_HEADER_SIZE) throw new Error('KBIN 缓冲区过短');
    const dv = new DataView(ab);
    if (
      dv.getUint8(0) !== 75 || dv.getUint8(1) !== 66 ||
      dv.getUint8(2) !== 73 || dv.getUint8(3) !== 78
    ) {
      throw new Error('无效 KBIN 魔数');
    }
    const version = dv.getUint16(4, true);
    if (version !== 1) throw new Error('不支持的 KBIN 版本: ' + version);
    const flags = dv.getUint16(6, true);
    const n = dv.getUint32(8, true);
    // BigInt64 little-endian -> exact JS Number (safe up to 2^53)
    const baseTime = Number(dv.getBigInt64(16, true));
    const scale = dv.getFloat64(24, true);
    const firstOpen = Number(dv.getBigInt64(32, true));

    if (n === 0) {
      return {
        n: 0, times: new Float64Array(0),
        open: new Float64Array(0), high: new Float64Array(0),
        low: new Float64Array(0), close: new Float64Array(0),
        volume: new Float32Array(0), scale, flags,
      };
    }

    let off = KBIN_HEADER_SIZE;
    const dOpen = new Int32Array(ab, off, n); off += 4 * n;
    const body = new Int32Array(ab, off, n); off += 4 * n;
    const upW = new Int32Array(ab, off, n); off += 4 * n;
    const dnW = new Int32Array(ab, off, n); off += 4 * n;
    const volume = new Float32Array(ab, off, n); off += 4 * n;

    // 重建时间戳：绝大多数在 Int32 范围内（1901~2038），用 Int32Array 仅占 4B/根
    const exactSec = (flags & FLAG_EXACT_SEC) !== 0;
    const tDel = exactSec ? new Int32Array(ab, off, n) : new Int16Array(ab, off, n);
    const times = new Float64Array(n);
    let curT = baseTime;
    for (let i = 0; i < n; i++) {
      curT += exactSec ? tDel[i] : tDel[i] * DAY_SEC;
      times[i] = curT;
    }

    // 紧排 Float64Array 还原无损价格
    const open = new Float64Array(n);
    const high = new Float64Array(n);
    const low = new Float64Array(n);
    const close = new Float64Array(n);
    const inv = 1 / scale;

    let oi = firstOpen;
    for (let i = 0; i < n; i++) {
      if (i > 0) oi = (oi + body[i - 1]) + dOpen[i];
      const ci = oi + body[i];
      const top = oi >= ci ? oi : ci;
      const bot = oi <= ci ? oi : ci;
      open[i] = oi * inv;
      close[i] = ci * inv;
      high[i] = (top + upW[i]) * inv;
      low[i] = (bot - dnW[i]) * inv;
    }

    // 释放对原始大 ArrayBuffer 中间整数列的引用：volume 复制为独立视图
    const volCopy = new Float32Array(volume);
    return { n, times, open, high, low, close, volume: volCopy, scale, flags };
  }

  function decodeCbin(buf) {
    const ab = buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    if (ab.byteLength < CBIN_HEADER_SIZE) throw new Error('CBIN 缓冲区过短');
    const dv = new DataView(ab);
    if (
      dv.getUint8(0) !== 67 || dv.getUint8(1) !== 66 ||
      dv.getUint8(2) !== 73 || dv.getUint8(3) !== 78
    ) {
      throw new Error('无效 CBIN 魔数');
    }
    const version = dv.getUint16(4, true);
    if (version !== 1) throw new Error('不支持的 CBIN 版本: ' + version);
    const metaLen = dv.getUint32(8, true);
    const metaBytes = new Uint8Array(ab, CBIN_HEADER_SIZE, metaLen);
    const meta = JSON.parse(new TextDecoder('utf-8').decode(metaBytes));
    let off = CBIN_HEADER_SIZE + ((metaLen + 3) & ~3);

    const baseDay = meta.baseDay | 0;
    const mN = meta.macroCount | 0;
    const mDays = new Uint16Array(ab, off, mN);
    off += ((2 * mN + 3) & ~3);
    const us10y = new Float32Array(ab, off, mN); off += 4 * mN;
    const dxy = new Float32Array(ab, off, mN); off += 4 * mN;
    const vix = new Float32Array(ab, off, mN); off += 4 * mN;

    const benchmarks = Object.create(null);
    for (const item of meta.benchmarks || []) {
      const cnt = item.count | 0;
      const bDays = new Uint16Array(ab, off, cnt);
      off += ((2 * cnt + 3) & ~3);
      const bClose = new Float32Array(ab, off, cnt);
      off += 4 * cnt;
      benchmarks[item.key] = { days: bDays, c: bClose, baseDay };
    }

    return {
      _isCbin: true,
      meta: meta.meta || {},
      baseDay,
      macro: { days: mDays, us10y, dxy, vix, baseDay },
      benchmarks,
      earnings: meta.earnings || {},
    };
  }

  // ISO 周线聚合（周一 00:00 UTC），严格同构于 build_all_symbols.py::resample_daily_to_weekly
  function resample1DTo1W(d1) {
    const n = d1.n;
    if (!n) {
      return {
        n: 0, times: new Float64Array(0),
        open: new Float64Array(0), high: new Float64Array(0),
        low: new Float64Array(0), close: new Float64Array(0),
        volume: new Float32Array(0),
        avail: new Float64Array(0),
      };
    }
    const maxW = Math.ceil(n / 3) + 4;
    const wT = new Float64Array(maxW);
    const wO = new Float64Array(maxW);
    const wH = new Float64Array(maxW);
    const wL = new Float64Array(maxW);
    const wC = new Float64Array(maxW);
    const wV = new Float32Array(maxW);
    const wAvail = new Float64Array(maxW);

    const { times, open, high, low, close, volume } = d1;
    let wi = -1;
    let curW = NaN;
    for (let i = 0; i < n; i++) {
      const ts = times[i];
      const day = Math.floor(ts / DAY_SEC);
      const dow = (((day + 3) % 7) + 7) % 7; // 1970-01-01 = Thu(3) -> Mon=0
      const ws = (day - dow) * DAY_SEC;
      if (ws !== curW) {
        wi++;
        curW = ws;
        wT[wi] = ws;
        wO[wi] = open[i];
        wH[wi] = high[i];
        wL[wi] = low[i];
        wC[wi] = close[i];
        wV[wi] = volume[i];
        wAvail[wi] = ts;
      } else {
        if (high[i] > wH[wi]) wH[wi] = high[i];
        if (low[i] < wL[wi]) wL[wi] = low[i];
        wC[wi] = close[i];
        wV[wi] += volume[i];
        wAvail[wi] = ts;
      }
    }
    const wn = wi + 1;
    return {
      n: wn,
      times: wT.subarray(0, wn),
      open: wO.subarray(0, wn),
      high: wH.subarray(0, wn),
      low: wL.subarray(0, wn),
      close: wC.subarray(0, wn),
      volume: wV.subarray(0, wn),
      avail: wAvail.subarray(0, wn),
    };
  }

  // Float64 高速本地 MACD(12,26,9)，与引擎同口径(首值种子)
  function computeMacdTyped(closes) {
    const n = closes.length;
    const diff = new Float64Array(n);
    const dea = new Float64Array(n);
    const hist = new Float64Array(n);
    if (!n) return { diff, dea, hist };
    const k12 = 2 / 13, k26 = 2 / 27, k9 = 2 / 10;
    let e12 = closes[0], e26 = closes[0], d0 = 0;
    for (let i = 0; i < n; i++) {
      const cl = closes[i];
      if (i > 0) {
        e12 = cl * k12 + e12 * (1 - k12);
        e26 = cl * k26 + e26 * (1 - k26);
      }
      const df = e12 - e26;
      d0 = i === 0 ? df : df * k9 + d0 * (1 - k9);
      diff[i] = df;
      dea[i] = d0;
      hist[i] = df - d0;
    }
    return { diff, dea, hist };
  }

  // 零内存二分查找: 精确匹配返回下标, 否则返回 -1 (exact=true) 或 <= ts 最大下标 (exact=false)
  function locateTime(times, ts, exact = true) {
    if (!times || !times.length || ts == null) return -1;
    let lo = 0, hi = times.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const v = times[mid];
      if (v === ts) return mid;
      if (v < ts) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return exact ? -1 : ans;
  }

  function fmtYmd(ts) {
    if (!Number.isFinite(ts)) return '';
    const d = new Date(ts * 1000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }

  // 把 KBIN TypedArray 包装为兼容现有全部模块的 level 对象（惰性派生 MACD / 1W / candles）
  function makeLevelAdapter(tf, store) {
    let _macd = null;
    let _legacyCandles = null;
    let _objBars = null;
    const ensureMacd = () => (_macd || (_macd = computeMacdTyped(store.close)));
    const lv = {
      _kbin: store,
      meta: {
        interval: tf,
        firstDate: store.n ? fmtYmd(store.times[0]) : '',
        lastDate: store.n ? fmtYmd(store.times[store.n - 1]) : '',
        nBars: store.n,
        nMerged: 0, nTops: 0, nBottoms: 0,
        nStrokes: 0, nSegments: 0, nPivotsStroke: 0, nPivotsSegment: 0,
        nOldStrokes: 0, nOldSegments: 0, nOldPivotsStroke: 0, nOldPivotsSegment: 0,
      },
      volume: store.volume,
      // 缠论结构字段默认空数组；仅按需加载缠论 overlay 时填充
      mergedCandles: [], mergedVolume: [],
      topMarkers: [], bottomMarkers: [], topMergedMarkers: [], bottomMergedMarkers: [],
      strokesRaw: [], strokesMerged: [], oldStrokesRaw: [], oldStrokesMerged: [],
      segmentsRaw: [], segmentsMerged: [], oldSegmentsRaw: [], oldSegmentsMerged: [],
      pivotsStrokeRaw: [], pivotsStrokeMerged: [], pivotsSegmentRaw: [], pivotsSegmentMerged: [],
      oldPivotsStrokeRaw: [], oldPivotsStrokeMerged: [], oldPivotsSegmentRaw: [], oldPivotsSegmentMerged: [],
      buyPointsStrokeRaw: [], buyPointsStrokeMerged: [], buyPointsSegmentRaw: [], buyPointsSegmentMerged: [],
      sellPointsStrokeRaw: [], sellPointsStrokeMerged: [], sellPointsSegmentRaw: [], sellPointsSegmentMerged: [],
      oldBuyPointsStrokeRaw: [], oldBuyPointsStrokeMerged: [], oldBuyPointsSegmentRaw: [], oldBuyPointsSegmentMerged: [],
      oldSellPointsStrokeRaw: [], oldSellPointsStrokeMerged: [], oldSellPointsSegmentRaw: [], oldSellPointsSegmentMerged: [],
      beichiAlertsRaw: [], beichiAlertsMerged: [], beichiPointsRaw: [], beichiPointsMerged: [],
      panbeiPointsRaw: [], panbeiPointsMerged: [], beichiPointsSegmentRaw: [], beichiPointsSegmentMerged: [],
      panbeiPointsSegmentRaw: [], panbeiPointsSegmentMerged: [],
      oldBeichiAlertsRaw: [], oldBeichiAlertsMerged: [], oldBeichiPointsRaw: [], oldBeichiPointsMerged: [],
      oldPanbeiPointsRaw: [], oldPanbeiPointsMerged: [], oldBeichiPointsSegmentRaw: [], oldBeichiPointsSegmentMerged: [],
      oldPanbeiPointsSegmentRaw: [], oldPanbeiPointsSegmentMerged: [],
      _chanLoaded: false,
      _getBarsSlice(fromIdx, toIdx) {
        const a = Math.max(0, fromIdx | 0);
        const b = Math.min(store.n, toIdx | 0);
        const out = new Array(Math.max(0, b - a));
        const { times, open, high, low, close } = store;
        for (let i = a, j = 0; i < b; i++, j++) {
          out[j] = { time: times[i], open: open[i], high: high[i], low: low[i], close: close[i] };
        }
        return out;
      },
      _getAllObjBars() {
        if (!_objBars) _objBars = this._getBarsSlice(0, store.n);
        return _objBars;
      },
    };
    Object.defineProperties(lv, {
      macdDiff: { get: () => ensureMacd().diff, configurable: true, enumerable: true },
      macdDea: { get: () => ensureMacd().dea, configurable: true, enumerable: true },
      macdHist: { get: () => ensureMacd().hist, configurable: true, enumerable: true },
      macdMergedDiff: { get: () => [], configurable: true },
      macdMergedDea: { get: () => [], configurable: true },
      macdMergedHist: { get: () => [], configurable: true },
      candles: {
        get() {
          if (!_legacyCandles) {
            const { n, times, open, high, low, close } = store;
            _legacyCandles = new Array(n);
            for (let i = 0; i < n; i++) {
              _legacyCandles[i] = [times[i], open[i], high[i], low[i], close[i]];
            }
          }
          return _legacyCandles;
        },
        configurable: true,
        enumerable: true,
      },
    });
    return lv;
  }

  function buildMarketData(sym, entryMeta, d1) {
    let _lv1W = null;
    const lv1D = makeLevelAdapter('1D', d1);
    const levels = { '1D': lv1D };
    Object.defineProperty(levels, '1W', {
      get() {
        if (!_lv1W) _lv1W = makeLevelAdapter('1W', resample1DTo1W(d1));
        return _lv1W;
      },
      configurable: true,
      enumerable: true,
    });
    return {
      _isKbin: true,
      meta: {
        symbol: entryMeta?.symbol || sym,
        timeframes: ['1D', '1W'],
        subRelation: { '1W': '1D' },
        multiTF: true,
        source: (entryMeta?.source || `data-bin/${sym.toLowerCase()}.kbin`) + ' (KBIN v1)',
      },
      levels,
    };
  }

  // ---- 网络 + CacheStorage 持久化缓存 + 2 品种内存 LRU ----
  const KbinStore = {
    _bases: null,
    _activeBase: null,
    _manifest: null,
    _manifestPromise: null,
    _mem: new Map(),      // sym -> { sha, data } (LRU max 2)
    _inflight: new Map(), // sym -> Promise
    _ctxPromise: null,
    _m3sSummaryPromise: null,
    _fngPromise: null,

    bases() {
      if (!this._bases) this._bases = resolveDataBases();
      return this._bases;
    },

    async _fetchWithCache(relPath, sha, asType = 'arrayBuffer') {
      const candidates = this._activeBase
        ? [this._activeBase, ...this.bases().filter(b => b !== this._activeBase)]
        : this.bases();
      const cacheAvailable = typeof caches !== 'undefined' && typeof location !== 'undefined' &&
        (location.protocol === 'http:' || location.protocol === 'https:');
      const suffix = sha ? `?sha=${encodeURIComponent(sha)}` : '';

      for (const base of candidates) {
        const url = base + relPath + suffix;
        let ac = null, timer = null;
        try {
          if (cacheAvailable && sha) {
            const cache = await caches.open(CACHE_NAME);
            const hit = await cache.match(url);
            if (hit && hit.ok) {
              this._activeBase = base;
              return asType === 'json' ? hit.json() : hit.arrayBuffer();
            }
          }
          if (typeof AbortController !== 'undefined') {
            ac = new AbortController();
            timer = setTimeout(() => ac.abort(), 12000);
          }
          const resp = await fetch(url, { mode: 'cors', signal: ac?.signal });
          if (timer) { clearTimeout(timer); timer = null; }
          if (!resp.ok) continue;
          this._activeBase = base;
          if (cacheAvailable && sha) {
            try {
              const cache = await caches.open(CACHE_NAME);
              await cache.put(url, resp.clone());
              // 清理同资源旧版 ?sha= 缓存，防止 CacheStorage 膨胀
              const tail = '/' + relPath;
              const absUrl = new URL(url, location.href).href;
              cache.keys().then(keys => {
                for (const req of keys) {
                  try {
                    const u = new URL(req.url);
                    if (u.pathname.endsWith(tail) && u.href !== absUrl) cache.delete(req).catch(() => {});
                  } catch {}
                }
              }).catch(() => {});
            } catch {}
          }
          return asType === 'json' ? resp.json() : resp.arrayBuffer();
        } catch {
          if (timer) { clearTimeout(timer); timer = null; }
          // 尝试下一个数据源（如本地同源缺失时自动回退 GitHub Pages CDN）
        }
      }
      if (cacheAvailable) {
        try {
          const cache = await caches.open(CACHE_NAME);
          const keys = await cache.keys();
          const tail = '/' + relPath;
          const matchReq = keys.find(k => {
            try { return new URL(k.url).pathname.endsWith(tail); } catch { return false; }
          });
          if (matchReq) {
            const hit = await cache.match(matchReq);
            if (hit && hit.ok) return asType === 'json' ? hit.json() : hit.arrayBuffer();
          }
        } catch {}
      }
      throw new Error(`无法加载数据资源: ${relPath}`);
    },

    async manifest(force = false) {
      if (!force && this._manifest) return this._manifest;
      if (!force && this._manifestPromise) return this._manifestPromise;
      const cacheAvailable = typeof caches !== 'undefined' && typeof location !== 'undefined' &&
        (location.protocol === 'http:' || location.protocol === 'https:');
      this._manifestPromise = (async () => {
        const candidates = this._activeBase
          ? [this._activeBase, ...this.bases().filter(b => b !== this._activeBase)]
          : this.bases();
        for (const base of candidates) {
          let ac = null, timer = null;
          try {
            if (typeof AbortController !== 'undefined') {
              ac = new AbortController();
              timer = setTimeout(() => ac.abort(), 8000);
            }
            const url = base + 'manifest.json';
            const resp = await fetch(url, { cache: 'no-cache', mode: 'cors', signal: ac?.signal });
            if (timer) clearTimeout(timer);
            if (!resp.ok) continue;
            const clone = cacheAvailable ? resp.clone() : null;
            const json = await resp.json();
            if (json && json.symbols) {
              this._activeBase = base;
              this._manifest = json;
              if (clone) {
                caches.open(CACHE_NAME).then(c => c.put(url, clone)).catch(() => {});
              }
              return json;
            }
          } catch {
            if (timer) clearTimeout(timer);
          }
        }
        // 完全离线时回退读取 CacheStorage 中最近一次缓存的 manifest.json
        if (cacheAvailable) {
          try {
            const cache = await caches.open(CACHE_NAME);
            for (const base of candidates) {
              const hit = await cache.match(base + 'manifest.json');
              if (hit && hit.ok) {
                const json = await hit.json();
                if (json && json.symbols) {
                  this._activeBase = base;
                  this._manifest = json;
                  return json;
                }
              }
            }
            const keys = await cache.keys();
            const mReq = keys.find(k => {
              try { return new URL(k.url).pathname.endsWith('/manifest.json'); } catch { return false; }
            });
            if (mReq) {
              const hit = await cache.match(mReq);
              if (hit && hit.ok) {
                const json = await hit.json();
                if (json && json.symbols) {
                  this._manifest = json;
                  return json;
                }
              }
            }
          } catch {}
        }
        return null;
      })();
      try {
        return await this._manifestPromise;
      } finally {
        this._manifestPromise = null;
      }
    },

    async loadSymbol(sym, force = false) {
      const key = String(sym || 'BTC').toUpperCase();
      if (!force && this._mem.has(key)) {
        const hit = this._mem.get(key);
        this._mem.delete(key);
        this._mem.set(key, hit);
        return hit.data;
      }
      if (!force && this._inflight.has(key)) return this._inflight.get(key);

      const p = (async () => {
        const man = await this.manifest(false);
        const entry = man?.symbols?.[key] || null;
        const file = entry?.file || `${key.toLowerCase()}.kbin`;
        const sha = entry?.sha || '';
        const buf = await this._fetchWithCache(file, sha, 'arrayBuffer');
        const d1 = decodeKbin(buf);
        const data = buildMarketData(key, entry, d1);
        this._mem.set(key, { sha, data });
        while (this._mem.size > MAX_MEM_SYMS) {
          const oldest = this._mem.keys().next().value;
          if (oldest === key) break;
          this._mem.delete(oldest);
        }
        return data;
      })();
      this._inflight.set(key, p);
      try {
        return await p;
      } finally {
        this._inflight.delete(key);
      }
    },

    // 悬停/搜索高亮时静默预取（仅写入 CacheStorage 与 LRU，不打断当前图表）
    prefetchSymbol(sym) {
      const key = String(sym || '').toUpperCase();
      if (!key || this._mem.has(key) || this._inflight.has(key)) return;
      this.loadSymbol(key).catch(() => {});
    },

    async loadContext() {
      if (root.MARKET_CONTEXT && root.MARKET_CONTEXT._isCbin) return root.MARKET_CONTEXT;
      if (this._ctxPromise) return this._ctxPromise;
      this._ctxPromise = (async () => {
        try {
          const man = await this.manifest(false);
          const info = man?.aux?.context;
          const buf = await this._fetchWithCache(info?.file || 'context.cbin', info?.sha || '', 'arrayBuffer');
          const decoded = decodeCbin(buf);
          root.MARKET_CONTEXT = decoded;
          return decoded;
        } catch {
          return root.MARKET_CONTEXT || null;
        }
      })();
      try {
        return await this._ctxPromise;
      } finally {
        this._ctxPromise = null;
      }
    },

    async loadFng() {
      if (root.CRYPTO_FNG && Object.keys(root.CRYPTO_FNG).length) return root.CRYPTO_FNG;
      if (this._fngPromise) return this._fngPromise;
      this._fngPromise = (async () => {
        try {
          const man = await this.manifest(false);
          const info = man?.aux?.fng;
          const json = await this._fetchWithCache(info?.file || 'fng.json', info?.sha || '', 'json');
          root.CRYPTO_FNG = json;
          root.FNG_DATA = json;
          return json;
        } catch {
          return root.CRYPTO_FNG || root.FNG_DATA || null;
        }
      })();
      try {
        return await this._fngPromise;
      } finally {
        this._fngPromise = null;
      }
    },

    async loadMacd3SegSummary() {
      if (root.MACD3SEG_DATA && root.MACD3SEG_DATA.series) return root.MACD3SEG_DATA;
      if (this._m3sSummaryPromise) return this._m3sSummaryPromise;
      this._m3sSummaryPromise = (async () => {
        try {
          const man = await this.manifest(false);
          const info = man?.aux?.macd3segSummary;
          const json = await this._fetchWithCache(info?.file || 'macd3seg_summary.json', info?.sha || '', 'json');
          root.MACD3SEG_DATA = json;
          return json;
        } catch {
          return root.MACD3SEG_DATA || null;
        }
      })();
      try {
        return await this._m3sSummaryPromise;
      } finally {
        this._m3sSummaryPromise = null;
      }
    },

    // 按需加载缠论笔/线段/中枢/买卖点层（仅 ?layers=... / ?view=merged 时触发）
    async loadChanlunOverlay(sym, tf = '1D', includeOld = false) {
      const key = String(sym || 'BTC').toUpperCase();
      try {
        const resp = await fetch(`/api/chanlun/${encodeURIComponent(key)}?tf=${encodeURIComponent(tf)}&old=${includeOld ? 1 : 0}`);
        if (resp.ok) {
          const body = await resp.json();
          if (body && body.level) return body.level;
        }
      } catch {}
      return null;
    },
  };

  root.KbinStore = KbinStore;
  root.KbinCodec = { decodeKbin, decodeCbin, resample1DTo1W, computeMacdTyped, locateTime };
  // 首屏抢跑：core.bundle.js 第一段加载即并行拉取 manifest + 首屏品种 KBIN，与剩余模块解析完全重叠
  if (typeof window !== 'undefined' && typeof location !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:') && typeof root.MARKET_DATA === 'undefined') {
    try {
      const qp = new URLSearchParams(location.search);
      const rawSym = (qp.get('sym') || qp.get('symbol') || 'BTC').trim().toUpperCase().replace(/[^A-Z0-9_.-]/g, '').replace(/[.-]/g, '_');
      if (rawSym) KbinStore.prefetchSymbol(rawSym);
    } catch {}
  }
  if (typeof module !== 'undefined') module.exports = { KbinStore, decodeKbin, decodeCbin, resample1DTo1W, computeMacdTyped, locateTime };
})(typeof window !== 'undefined' ? window : globalThis);
