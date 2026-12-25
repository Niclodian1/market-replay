// js/28-case-index.js — 统一 6 源案例索引层 + IndexedDB 持久化 + KBIN/本地加密域 B 冷启动扫描（UMD）
// 职责:
//   1. 将 6 路数据源编译为标准 DecisionSample：
//      (1) live_trade (chan_holding_library)
//      (2) practice_trade (PracticeStore 经典练习 + 加密复盘, 含 curated 与 pending 收件箱)
//      (3) practice_decision (PracticeStore research.decisions 的 wait/skip 反事实判断)
//      (4) replay_journal (chan_journal_v1 手动复盘交易)
//      (5) struct_annotation (chanlun.struct.v1 结构标注 + chanlun.ann.v1 买点标注)
//      (6) trader_replay (chan_trader_replay_db_v1 外部交易员回放 + 标注)
//   2. 派生可重建 IDB 缓存 chan_case_index_v1 (descriptors + ohlcv_slices + meta)，不修改任何旧存档；
//   3. 对 KBIN 1D/1W 品种按需零冗余重建 K 线切片；对云同步无 K 线会话消费 featureStub；
//   4. 轻量域 B scanMarketAnalogues：扫描 KBIN 1D/1W + 本地 chan_crypto_drill_db_v1 缓存分块（含 NMS 与防剧透）。
(function (root) {
  'use strict';

  const VERSION = 'case-index/1';
  const DB_NAME = 'chan_case_index_v1';
  const DB_VER = 1;

  const _reqCache = Object.create(null);
  function _tryReq(rel) {
    if (typeof require !== 'function') return null;
    if (rel in _reqCache) return _reqCache[rel];
    try { _reqCache[rel] = require(rel); } catch { _reqCache[rel] = null; }
    return _reqCache[rel];
  }
  const _ms = () => root.MarketShared || _tryReq('./00-market-shared.js');
  const _rc = () => root.RetrievalCore || _tryReq('./28-retrieval-core.js');
  const _hc = () => root.HoldingCore || _tryReq('./holding-core.js');
  const _qc = () => root.QBankCore || _tryReq('./qbank-core.js');
  const _reg = () => root.TagRegistry || _tryReq('./06-tag-registry.js');
  const _kbin = () => root.KbinStore || null;
  const _pstore = () => (typeof PracticeStore !== 'undefined' ? PracticeStore : root.PracticeStore) || null;

  let _idb = null;
  let _inited = false;
  let _samples = new Map();       // id -> DecisionSample
  let _memSlices = new Map();     // id -> bars[] (Node / 内存缓存)
  let _calibration = null;
  let _idfMap = null;
  let _lastBuiltAt = 0;

  function _getIdb() {
    if (_idb) return _idb;
    const MS = _ms();
    if (MS && typeof MS.createIdbKv === 'function' && typeof indexedDB !== 'undefined') {
      _idb = MS.createIdbKv(DB_NAME, DB_VER, [
        { name: 'descriptors', keyPath: 'id' },
        { name: 'ohlcv_slices', keyPath: 'id' },
        { name: 'meta', keyPath: 'key' },
      ]);
    }
    return _idb;
  }

  async function _readExternalIdbAll(dbName, storeName) {
    if (typeof indexedDB === 'undefined') return [];
    return new Promise(resolve => {
      try {
        const req = indexedDB.open(dbName);
        req.onupgradeneeded = () => {
          // 只读探测：不要破坏尚未创建的库结构
          try { req.transaction?.abort?.(); } catch {}
        };
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) {
            try { db.close(); } catch {}
            return resolve([]);
          }
          try {
            const tx = db.transaction(storeName, 'readonly');
            const getAll = tx.objectStore(storeName).getAll();
            getAll.onsuccess = () => {
              const out = Array.isArray(getAll.result) ? getAll.result : [];
              try { db.close(); } catch {}
              resolve(out);
            };
            getAll.onerror = () => { try { db.close(); } catch {} resolve([]); };
          } catch {
            try { db.close(); } catch {}
            resolve([]);
          }
        };
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  function _readJsonLS(key, fallback) {
    if (typeof localStorage === 'undefined') return fallback;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  // ==================== 辅助：规范化标签、止损、路径与切片 ====================

  function _normQuality(meta = {}, raw = {}) {
    const q = meta.quadrant || raw.quadrant || meta.quality || raw.quality || '';
    if (['rr', 'rl', 'wl', 'wr'].includes(q)) return q;
    const map = { good_win: 'rr', good_loss: 'rl', bad_loss: 'wl', bad_win: 'wr' };
    return map[q] || '';
  }

  function _normRating(meta = {}, raw = {}) {
    if (raw.rating === 'star' || raw.rating === 'normal' || raw.rating === 'noise') return raw.rating;
    if (raw.quality === 'A') return 'star';
    if (raw.quality === 'neg') return 'noise';
    const tag = meta.tag || raw.tag || '';
    if (tag === '高价值复盘' || tag === '典型行情' || tag === '典型错误') return 'star';
    const ex = [...(raw.exitTags || []), ...(raw.tags?.exit || [])];
    if (ex.some(x => String(x).includes('典型好机会') || String(x).includes('经典错题') || String(x).includes('买点完美'))) return 'star';
    if (ex.some(x => String(x).includes('噪音单'))) return 'noise';
    return 'normal';
  }

  function _extractTagRefs(rawRecord, meta = {}, autoRefs = [], pathInfo = null) {
    const reg = _reg();
    const RC = _rc();
    const rawList = [];
    const preStructured = [];

    if (reg && typeof reg.extractRecordRefs === 'function') {
      try {
        const extracted = reg.extractRecordRefs({ ...rawRecord, meta });
        if (Array.isArray(extracted)) preStructured.push(...extracted);
      } catch {}
    }

    if (Array.isArray(rawRecord.tagRefs)) preStructured.push(...rawRecord.tagRefs);
    for (const arr of [rawRecord.entryTags, rawRecord.tags?.entry, meta.signals, meta.logicTags, rawRecord.marketTags, rawRecord.tags?.market]) {
      if (Array.isArray(arr)) rawList.push(...arr);
    }
    for (const arr of [rawRecord.exitTags, rawRecord.tags?.exit, rawRecord.reasons]) {
      if (Array.isArray(arr)) rawList.push(...arr);
    }
    if (rawRecord.subtype) rawList.push(rawRecord.subtype);

    let normalized = [];
    if (reg && typeof reg.normalizeTags === 'function') {
      normalized = reg.normalizeTags(rawList, { tf: rawRecord.tf, sym: rawRecord.sym });
    } else {
      for (const s of rawList) {
        const str = String(s || '').trim();
        if (!str) continue;
        normalized.push({ id: `play:${str}`, facet: 'play', attrs: {}, label: str, tier: 'setup', source: 'manual' });
      }
    }

    // 客观路径/自动离场标签
    let autoExitRefs = [];
    if (reg && typeof reg.computeAutoExitRefs === 'function' && (rawRecord.closed || pathInfo)) {
      try { autoExitRefs = reg.computeAutoExitRefs(rawRecord, pathInfo) || []; } catch {}
    }

    // 违规清单标签
    const ruleRefs = [];
    const violated = new Set(Array.isArray(meta.violated) ? meta.violated : []);
    if (meta.checklist && typeof meta.checklist === 'object') {
      for (const [k, v] of Object.entries(meta.checklist)) {
        if (v === false) violated.add('cl:' + k);
      }
    }
    for (const rid of violated) {
      ruleRefs.push({ id: `rule:${rid}`, facet: 'rule', attrs: {}, label: String(rid), tier: 'review', source: 'auto' });
    }

    // 合并去重
    const combined = [...autoRefs, ...preStructured, ...normalized, ...autoExitRefs, ...ruleRefs];
    const seen = new Set();
    const tagRefs = [];
    const causalRefs = [];
    const postRefs = [];
    for (const r of combined) {
      if (!r || !r.id) continue;
      const k = r.attrs?.maLevel ? `${r.id}@${r.attrs.maLevel}` : r.id;
      if (seen.has(k)) continue;
      seen.add(k);
      tagRefs.push(r);
      if (RC.isCausalFacet(r.facet)) causalRefs.push(r);
      else postRefs.push(r);
    }
    return { tagRefs, causalRefs, postRefs };
  }

  function _findT0Index(bars, t0, isLive = false) {
    if (!Array.isArray(bars) || !bars.length || !Number.isFinite(t0)) return -1;
    if (isLive) {
      const bucket = Math.floor(t0 / 900) * 900;
      let idx = -1;
      for (let i = bars.length - 1; i >= 0; i--) {
        if (bars[i][0] < bucket) { idx = i; break; }
      }
      if (idx >= 3) return idx;
    }
    let lo = 0, hi = bars.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (bars[mid][0] <= t0) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function _normTupleBars(raw) {
    if (!Array.isArray(raw) || !raw.length) return [];
    const out = [];
    for (let i = 0; i < raw.length; i++) {
      const b = raw[i];
      if (!b) continue;
      if (Array.isArray(b)) {
        if (b.length < 5) continue;
        const t = Number(b[0]), o = Number(b[1]), h = Number(b[2]), l = Number(b[3]), c = Number(b[4]);
        const v = b.length >= 6 && b[5] != null ? Number(b[5]) : null;
        if (!(o > 0 && c > 0) || !Number.isFinite(t)) continue;
        out.push(Number.isFinite(v) && v >= 0 ? [t, o, Math.max(h, o, c, l), Math.min(l, o, c, h), c, v] : [t, o, Math.max(h, o, c, l), Math.min(l, o, c, h), c]);
      } else {
        const t = Number(b.time ?? b.t), o = Number(b.open ?? b.o), h = Number(b.high ?? b.h), l = Number(b.low ?? b.l), c = Number(b.close ?? b.c);
        const vr = b.volume ?? b.vol ?? b.v;
        const v = vr != null ? Number(vr) : null;
        if (!(o > 0 && c > 0) || !Number.isFinite(t)) continue;
        out.push(Number.isFinite(v) && v >= 0 ? [t, o, Math.max(h, o, c, l), Math.min(l, o, c, h), c, v] : [t, o, Math.max(h, o, c, l), Math.min(l, o, c, h), c]);
      }
    }
    return out;
  }

  function _extractKbinBars(kbinData, tf) {
    const lv = kbinData?.levels?.[tf] || kbinData?.levels?.['1D'];
    if (!lv) return [];
    if (lv._kbin) {
      const s = lv._kbin;
      const out = new Array(s.n);
      for (let i = 0; i < s.n; i++) {
        const v = s.volume ? s.volume[i] : null;
        out[i] = Number.isFinite(v) && v >= 0
          ? [s.times[i], s.open[i], s.high[i], s.low[i], s.close[i], v]
          : [s.times[i], s.open[i], s.high[i], s.low[i], s.close[i]];
      }
      return out;
    }
    if (Array.isArray(lv.candles)) {
      const vols = lv.volume;
      return lv.candles.map((b, i) => {
        const v = vols && Number.isFinite(vols[i]) && vols[i] >= 0 ? vols[i] : b[5];
        return Number.isFinite(v) && v >= 0 ? [b[0], b[1], b[2], b[3], b[4], v] : [b[0], b[1], b[2], b[3], b[4]];
      });
    }
    return [];
  }

  function _sliceAroundT0(fullBars, t0, preBars = 150, postBars = 65) {
    if (!fullBars.length) return { bars: [], t0Idx: -1 };
    const idx = _findT0Index(fullBars, t0, false);
    if (idx < 3) return { bars: [], t0Idx: -1 };
    const lo = Math.max(0, idx - preBars);
    const hi = Math.min(fullBars.length, idx + postBars + 1);
    return { bars: fullBars.slice(lo, hi), t0Idx: idx - lo };
  }

  function _buildSampleCommon({
    id, source, sym, tf, t0, closed = null, dir = 'both', choice = 'buy',
    curated = false, pending = false,
    sessionId = null, sessionStart = null, sessionEnd = null,
    rawRecord = {}, meta = {},
    bars = [], t0Idx = -1, featureStub = null,
    myOutcome = null, barRef = null, reflectionText = '',
  }) {
    const RC = _rc();
    const HC = _hc();
    const normTf = RC.tfNorm(tf || '1D');
    const dirNum = dir === 'long' || dir === 1 ? 1 : (dir === 'short' || dir === -1 ? -1 : 0);
    const dirStr = dirNum === 1 ? 'long' : (dirNum === -1 ? 'short' : 'both');

    let features = null;
    if (bars.length >= 4 && t0Idx >= 3) {
      features = RC.extractQueryDescriptor(bars, t0Idx, { tf: normTf, sym, dir: dirNum });
    } else if (featureStub) {
      features = RC.descriptorFromStub(featureStub, { tf: normTf, t0, dir: dirNum, entryPx: rawRecord.avg || rawRecord.entryPx });
    }

    // 统一市场客观演化（使用严格因果结构止损 swing / 1.5*ATR14，多空双算以供按方向查询）
    let marketOutcome = { long: null, short: null };
    if (bars.length >= 5 && t0Idx >= 3) {
      marketOutcome = {
        long: RC.computeMarketOutcome(bars, t0Idx, 1),
        short: RC.computeMarketOutcome(bars, t0Idx, -1),
      };
    }

    // 9 类 Regime 拆解
    const regRaw = rawRecord.regimeTag || meta.regimeTag || '';
    const regSplit = (_reg()?.splitRegime9 ? _reg().splitRegime9(regRaw) : HC?.splitRegime9?.(regRaw)) || null;
    const regimeTransition = regSplit ? regSplit.transition : '';
    const rgPreUser = rawRecord.regimePre || (regSplit ? regSplit.rgPre : null);
    const rgPost = rawRecord.regimePost || (regSplit ? regSplit.rgPost : null);
    const rgPreAuto = features?.rgPreAuto || null;

    const pathInfo = (_qc()?.pathMetrics && rawRecord.avg > 0 && rawRecord.exit > 0 && bars.length >= 4)
      ? _qc().pathMetrics({ ...rawRecord, bars })
      : null;

    const { tagRefs, causalRefs, postRefs } = _extractTagRefs(rawRecord, meta, features?.autoRefs || [], pathInfo);
    const quality = _normQuality(meta, rawRecord);
    const rating = _normRating(meta, rawRecord);
    const isMistake = Boolean(
      rawRecord.flagged || rawRecord.sessionFlag || quality === 'wl' || quality === 'wr'
      || meta.tag === '典型错误' || rawRecord.tag === '典型错误'
      || (rawRecord.exitTags || []).includes('经典错题')
    );

    const refTxt = reflectionText
      || meta.reflection?.nextAction
      || meta.reflection?.problem
      || meta.text
      || rawRecord.reviewNote
      || rawRecord.note
      || rawRecord.question
      || '';

    return {
      id: String(id),
      source,
      sym: String(sym || '').trim().toUpperCase(),
      tf: normTf,
      tfFamily: RC.tfFamilyOf(normTf),
      t0: Number.isFinite(t0) ? t0 : null,
      closed: Number.isFinite(closed) ? closed : null,
      dir: dirStr,
      choice,
      curated: Boolean(curated),
      pending: Boolean(pending),
      sessionId: sessionId ?? null,
      sessionStart: Number.isFinite(sessionStart) ? sessionStart : null,
      sessionEnd: Number.isFinite(sessionEnd) ? sessionEnd : null,
      marketGroup: RC.marketGroupOf(sym),
      tagRefs,
      causalRefs,
      postRefs,
      regimeTransition,
      rgPreAuto,
      rgPreUser,
      rgPost,
      quality,
      rating,
      isMistake,
      reflectionText: String(refTxt || '').slice(0, 300),
      features,
      marketOutcome,
      myOutcome,
      barRef: barRef || { kind: 'none', sym: String(sym || '').toUpperCase(), tf: normTf, t0 },
    };
  }

  // ==================== 6 路数据源适配器 ====================

  async function _buildAllSamples(opts = {}) {
    const HC = _hc();
    const QC = _qc();
    const RC = _rc();
    const injected = opts.sources || null;
    const kbinLoader = opts.kbinLoader || (async sym => {
      const ks = _kbin();
      if (!ks || typeof ks.loadSymbol !== 'function') return null;
      try { return await ks.loadSymbol(sym); } catch { return null; }
    });

    const kbinCache = new Map();
    const getKbinFullBars = async (sym, tf) => {
      const base = RC.normSymBase(sym);
      const tfN = RC.tfNorm(tf);
      if (!base || (tfN !== '1D' && tfN !== '1W')) return [];
      const key = `${base}|${tfN}`;
      if (kbinCache.has(key)) return kbinCache.get(key);
      const data = await kbinLoader(base);
      const arr = _extractKbinBars(data, tfN);
      kbinCache.set(key, arr);
      return arr;
    };

    const outMap = new Map();
    const slicesToCache = [];

    const progress = injected?.progress ?? _readJsonLS('chan.holding.progress.v1', { notes: {}, runs: [], curation: {} });
    const holdingCases = injected?.holdingCases ?? await _readExternalIdbAll('chan_holding_library', 'cases');
    let practiceSessions = injected?.practiceSessions;
    if (!practiceSessions) {
      const ps = _pstore();
      if (ps) {
        try {
          await ps.ready;
          practiceSessions = typeof ps.getAllFull === 'function' ? await ps.getAllFull() : ps.list(true);
        } catch { practiceSessions = []; }
      } else {
        practiceSessions = await _readExternalIdbAll('chan_practice_archive', 'sessions');
      }
    }
    const journal = injected?.journal ?? _readJsonLS('chan_journal_v1', []);
    const structRaw = injected?.structAnnotations ?? _readJsonLS('chanlun.struct.v1', null);
    const annRaw = injected?.buyAnnotations ?? _readJsonLS('chanlun.ann.v1', null);
    const traderDatasets = injected?.traderDatasets ?? await _readExternalIdbAll('chan_trader_replay_db_v1', 'datasets');
    const traderKlines = injected?.traderKlines ?? await _readExternalIdbAll('chan_trader_replay_db_v1', 'klines');
    const traderAnns = injected?.traderAnnotations ?? _readJsonLS('chan.trader_replay.annotations.v1', {});

    const seenTradeKeys = new Set();

    // ---- Adapter 1 & 2: holding_library (live + curated/cached practice) + PracticeStore sessions ----
    const mergedCases = new Map();
    for (const c of (holdingCases || [])) {
      if (c && c.id) mergedCases.set(c.id, c);
    }
    if (HC && typeof HC.fromSessions === 'function' && Array.isArray(practiceSessions)) {
      for (const pc of HC.fromSessions(practiceSessions)) {
        const prev = mergedCases.get(pc.id);
        if (!prev) mergedCases.set(pc.id, pc);
        else {
          mergedCases.set(pc.id, {
            ...pc,
            ...prev,
            // 保留最新标签/regimeTag/bars
            bars: (Array.isArray(prev.bars) && prev.bars.length >= 4) ? prev.bars : pc.bars,
            entryTags: prev.entryTags?.length ? prev.entryTags : pc.entryTags,
            exitTags: prev.exitTags?.length ? prev.exitTags : pc.exitTags,
            regimeTag: prev.regimeTag || pc.regimeTag,
            regimePre: prev.regimePre || pc.regimePre,
            regimePost: prev.regimePost || pc.regimePost,
            featureStub: prev.featureStub || pc.featureStub,
          });
        }
      }
    }

    const seenTraderIds = new Set();
    for (const c of mergedCases.values()) {
      const meta = progress?.notes?.[c.id] || {};
      const status = QC?.curationStatus ? QC.curationStatus(c, progress) : (c.source === 'live' || c.source === 'trader' ? 'approved' : 'pending');
      if (status === 'skipped' && !opts.includeSkipped) continue;

      const isLive = c.source === 'live';
      const isTrader = c.source === 'trader';
      const tf = (isLive || isTrader) ? (c.tf || '15m') : (c.tf || '1D');
      let bars = [];
      let barRef = { kind: 'none', sym: c.sym, tf, t0: c.opened };

      if (isLive || isTrader) {
        if (Array.isArray(c.minutes) && c.minutes.length && HC) bars = _normTupleBars(HC.group15(c.minutes));
        else if (Array.isArray(c.bars) && c.bars.length) bars = _normTupleBars(c.bars);
        if (bars.length) barRef = { kind: 'holding_idb', caseId: c.id, sym: c.sym, tf, t0: c.opened };
      } else {
        if (Array.isArray(c.bars) && c.bars.length >= 4) {
          bars = _normTupleBars(c.bars);
          barRef = { kind: 'slice_idb', sliceId: c.id, sym: c.sym, tf, t0: c.opened };
        } else if (tf === '1D' || tf === '1W') {
          const full = await getKbinFullBars(c.sym, tf);
          if (full.length) {
            const sl = _sliceAroundT0(full, c.opened);
            bars = sl.bars;
            barRef = { kind: 'kbin', sym: RC.normSymBase(c.sym), tf, t0: c.opened };
          }
        }
      }

      const t0Idx = bars.length ? _findT0Index(bars, c.opened, isLive || isTrader) : -1;
      const rFinal = QC?.caseR ? QC.caseR(c) : (Number.isFinite(c.rFinal) ? c.rFinal : null);
      const win = QC?.isWin ? QC.isWin(c) : (Number.isFinite(c.pnl) ? c.pnl > 0 : null);

      const sample = _buildSampleCommon({
        id: c.id,
        source: isLive ? 'live_trade' : (isTrader ? 'trader_replay' : 'practice_trade'),
        sym: c.sym,
        tf,
        t0: c.opened,
        closed: c.closed,
        dir: c.dir,
        choice: 'buy',
        curated: status === 'approved',
        pending: status === 'pending',
        sessionId: c.sessionId ?? null,
        sessionStart: c.sessionStart ?? null,
        sessionEnd: c.sessionEnd ?? null,
        rawRecord: c,
        meta,
        bars,
        t0Idx,
        featureStub: c.featureStub || null,
        myOutcome: {
          pnl: Number.isFinite(c.pnl) ? c.pnl : null,
          rFinal,
          maxR: Number.isFinite(c.maxR) ? c.maxR : null,
          win,
          stop: c.stop > 0 ? c.stop : null,
          avg: c.avg > 0 ? c.avg : null,
          exit: c.exit > 0 ? c.exit : null,
          trader: c.traderRef?.trader || '',
        },
        barRef,
      });

      outMap.set(sample.id, sample);
      if (bars.length && barRef.kind === 'slice_idb') {
        slicesToCache.push({ id: sample.id, sym: sample.sym, tf: sample.tf, t0: sample.t0, bars });
      }
      if (c.posKey) seenTradeKeys.add(c.posKey);
      if (c.traderRef?.tradeId) seenTraderIds.add(String(c.traderRef.tradeId));
      if (Array.isArray(c.tradeIds)) for (const tid of c.tradeIds) seenTradeKeys.add(String(tid));
    }

    // ---- Adapter 3: PracticeStore research.decisions (wait / skip 反事实决策) ----
    if (HC && typeof HC.fromSessionDecisions === 'function' && Array.isArray(practiceSessions)) {
      for (const dec of HC.fromSessionDecisions(practiceSessions)) {
        let bars = _normTupleBars(dec.bars);
        let barRef = bars.length
          ? { kind: 'slice_idb', sliceId: dec.id, sym: dec.sym, tf: dec.tf, t0: dec.t0 }
          : { kind: 'kbin', sym: RC.normSymBase(dec.sym), tf: dec.tf, t0: dec.t0 };
        if (!bars.length && (dec.tf === '1D' || dec.tf === '1W')) {
          const full = await getKbinFullBars(dec.sym, dec.tf);
          if (full.length) bars = _sliceAroundT0(full, dec.t0).bars;
        }
        const t0Idx = bars.length ? _findT0Index(bars, dec.t0, false) : -1;
        const sample = _buildSampleCommon({
          id: dec.id,
          source: 'practice_decision',
          sym: dec.sym,
          tf: dec.tf,
          t0: dec.t0,
          dir: dec.dir,
          choice: dec.choice,
          curated: false,
          pending: false,
          sessionId: dec.sessionId,
          sessionStart: dec.sessionStart,
          sessionEnd: dec.sessionEnd,
          rawRecord: dec,
          bars,
          t0Idx,
          featureStub: dec.featureStub || null,
          myOutcome: {
            choice: dec.choice,
            reason: dec.reason || '',
            stop: dec.stop,
          },
          barRef,
          reflectionText: dec.note,
        });
        outMap.set(sample.id, sample);
        if (bars.length && barRef.kind === 'slice_idb') {
          slicesToCache.push({ id: sample.id, sym: sample.sym, tf: sample.tf, t0: sample.t0, bars });
        }
      }
    }

    // ---- Adapter 4: chan_journal_v1 手动复盘交易 ----
    if (Array.isArray(journal) && journal.length) {
      const grouped = new Map();
      for (const r of journal) {
        if (!r || r.mode === 'trainer') continue;
        if (r.trade_id && seenTradeKeys.has(String(r.trade_id))) continue;
        const pk = r.pos_key || [r.pid ?? '', r.sym || r.symbol || '', r.tf || '1D', r.entry_ts || '', r.side || ''].join('|');
        if (seenTradeKeys.has(pk)) continue;
        if (!grouped.has(pk)) grouped.set(pk, []);
        grouped.get(pk).push(r);
      }
      for (const [pk, legs] of grouped.entries()) {
        legs.sort((a, b) => (Number(a.exit_ts) || 0) - (Number(b.exit_ts) || 0));
        const first = legs[0], last = legs[legs.length - 1];
        const sym = String(first.sym || String(first.symbol || '').split('/')[0] || '').trim();
        const tf = RC.tfNorm(first.tf || '1D');
        const t0 = Number(first.entry_ts);
        const closed = Number(last.exit_ts);
        if (!sym || !Number.isFinite(t0)) continue;
        const pnl = legs.reduce((a, x) => a + (Number(x.pnl_u) || 0), 0);
        const r0 = Number(first.r0) > 0 ? Number(first.r0) : null;
        const rFinal = r0 ? +(pnl / r0).toFixed(2) : (Number.isFinite(Number(last.r_final)) ? Number(last.r_final) : null);

        let bars = [];
        let barRef = { kind: 'kbin', sym: RC.normSymBase(sym), tf, t0 };
        if (tf === '1D' || tf === '1W') {
          const full = await getKbinFullBars(sym, tf);
          if (full.length) bars = _sliceAroundT0(full, t0).bars;
        }
        const t0Idx = bars.length ? _findT0Index(bars, t0, false) : -1;
        const id = `jr-${pk.replace(/[^A-Za-z0-9_-]/g, '_')}`;
        const sample = _buildSampleCommon({
          id,
          source: 'replay_journal',
          sym,
          tf,
          t0,
          closed: Number.isFinite(closed) ? closed : t0,
          dir: first.side === '空' ? -1 : 1,
          choice: 'buy',
          curated: true,
          pending: false,
          rawRecord: {
            ...last,
            sym, tf, opened: t0, closed,
            avg: Number(first.entry) || null,
            exit: Number(last.exit_price) || null,
            stop: Number(first.initial_stop || first.stop) || null,
            pnl,
            entryTags: Array.isArray(last.tags?.entry) ? last.tags.entry : (first.tags?.entry || []),
            exitTags: Array.isArray(last.tags?.exit) ? last.tags.exit : [],
            reviewNote: last.review?.note || first.logic || '',
          },
          bars,
          t0Idx,
          myOutcome: { pnl, rFinal, win: pnl > 0, stop: Number(first.initial_stop || first.stop) || null },
          barRef,
        });
        outMap.set(sample.id, sample);
      }
    }

    // ---- Adapter 5a: chanlun.struct.v1 结构标注 ----
    const structList = !structRaw ? [] : (Array.isArray(structRaw) ? structRaw : (Array.isArray(structRaw.records) ? structRaw.records : Object.values(structRaw)));
    for (const rec of structList) {
      if (!rec || typeof rec !== 'object' || !rec.sym || !Number.isFinite(Number(rec.endTime))) continue;
      const sym = String(rec.sym).trim();
      const tf = RC.tfNorm(rec.tf || '1D');
      const t0 = Number(rec.endTime);
      let bars = _normTupleBars(rec.localBars);
      let barRef = bars.length >= 4
        ? { kind: 'slice_idb', sliceId: `st-${rec.id}`, sym, tf, t0 }
        : { kind: 'kbin', sym: RC.normSymBase(sym), tf, t0 };
      if (bars.length < 24 && (tf === '1D' || tf === '1W')) {
        const full = await getKbinFullBars(sym, tf);
        if (full.length) {
          bars = _sliceAroundT0(full, t0).bars;
          barRef = { kind: 'kbin', sym: RC.normSymBase(sym), tf, t0 };
        }
      }
      const t0Idx = bars.length ? _findT0Index(bars, t0, false) : -1;
      const dir = rec.expectedDir === 1 ? 'long' : rec.expectedDir === -1 ? 'short' : 'both';
      const sample = _buildSampleCommon({
        id: `st-${rec.id}`,
        source: 'struct_annotation',
        sym,
        tf,
        t0,
        dir,
        choice: rec.quality === 'neg' ? 'skip' : 'note',
        curated: rec.quality === 'A' || rec.quality === 'B',
        pending: false,
        sessionId: rec.practiceSessionId || null,
        rawRecord: rec,
        bars,
        t0Idx,
        myOutcome: { quality: rec.quality || 'B', subtype: rec.subtype || rec.type || '' },
        barRef,
        reflectionText: rec.note || `${rec.type || ''}:${rec.subtype || ''}`,
      });
      outMap.set(sample.id, sample);
      if (bars.length && barRef.kind === 'slice_idb') {
        slicesToCache.push({ id: sample.id, sym: sample.sym, tf: sample.tf, t0: sample.t0, bars });
      }
    }

    // ---- Adapter 5b: chanlun.ann.v1 买点标注 ----
    if (annRaw && typeof annRaw === 'object' && !Array.isArray(annRaw)) {
      for (const [k, d] of Object.entries(annRaw)) {
        if (!d || typeof d !== 'object') continue;
        const parts = String(k).split('|');
        if (parts.length < 4) continue;
        const sym = parts[0], tf = RC.tfNorm(parts[1] || '1D'), t0 = Number(parts[3]);
        if (!sym || !Number.isFinite(t0)) continue;
        let bars = [];
        if (tf === '1D' || tf === '1W') {
          const full = await getKbinFullBars(sym, tf);
          if (full.length) bars = _sliceAroundT0(full, t0).bars;
        }
        const t0Idx = bars.length ? _findT0Index(bars, t0, false) : -1;
        const choice = d.d === 'buy' || d.d === '会做' ? 'buy' : (d.d === 'skip' || d.d === '不做' ? 'skip' : 'note');
        const sample = _buildSampleCommon({
          id: `ann-${k.replace(/[^A-Za-z0-9_-]/g, '_')}`,
          source: 'struct_annotation',
          sym,
          tf,
          t0,
          dir: 'long',
          choice,
          curated: choice === 'buy',
          pending: false,
          rawRecord: { ...d, sym, tf, entryTags: [d.tag, ...(d.reasons || [])].filter(Boolean) },
          bars,
          t0Idx,
          myOutcome: { choice, reasons: d.reasons || [] },
          barRef: { kind: 'kbin', sym: RC.normSymBase(sym), tf, t0 },
          reflectionText: [d.note, ...(d.reasons || [])].filter(Boolean).join(' · '),
        });
        outMap.set(sample.id, sample);
      }
    }

    // ---- Adapter 6: chan_trader_replay_db_v1 外部交易员案例 ----
    if (Array.isArray(traderDatasets) && traderDatasets.length) {
      const klineByTradeKey = new Map();
      for (const kl of (traderKlines || [])) {
        if (kl && kl.key && kl.bundle) klineByTradeKey.set(String(kl.key), kl.bundle);
      }
      for (const ds of traderDatasets) {
        const trades = Array.isArray(ds?.trades) ? ds.trades : [];
        for (const tr of trades) {
          if (!tr || !tr.id || !Number.isFinite(Number(tr.openSec))) continue;
          if (seenTraderIds.has(String(tr.id))) continue;
          const ann = traderAnns?.[tr.id] || {};
          // 优先索引已标注或已有 K 线缓存的外部交易员案例
          const bundle = klineByTradeKey.get(tr.id) || klineByTradeKey.get(`${tr.sym}|${tr.openSec}`) || null;
          const hasAnn = Boolean(ann.entryTags?.length || ann.exitTags?.length || ann.note || ann.rating);
          if (!bundle && !hasAnn && !opts.includeAllTraderTrades) continue;

          const prefTf = (ann.primaryTf && ['15m', '1H', '4H'].includes(ann.primaryTf)) ? ann.primaryTf : '15m';
          const rawB = prefTf === '4H' ? bundle?.bars4h : (prefTf === '1H' ? bundle?.bars1h : bundle?.bars15m);
          const bars = _normTupleBars(rawB || bundle?.bars15m || []);
          const t0 = Number(tr.openSec);
          const t0Idx = bars.length ? _findT0Index(bars, t0, prefTf === '15m') : -1;
          const sample = _buildSampleCommon({
            id: `trp-${String(tr.id).replace(/[^A-Za-z0-9_-]/g, '_')}`,
            source: 'trader_replay',
            sym: tr.sym,
            tf: prefTf,
            t0,
            closed: Number(tr.closeSec) || t0,
            dir: tr.side === -1 ? -1 : 1,
            choice: 'buy',
            curated: ann.rating === 'star',
            pending: false,
            rawRecord: {
              ...tr,
              tf: prefTf,
              opened: t0,
              closed: Number(tr.closeSec) || t0,
              avg: tr.openPx,
              exit: tr.closePx,
              stop: tr.initStop,
              rating: ann.rating || 'normal',
              entryTags: ann.entryTags || [],
              exitTags: ann.exitTags || [],
              note: [tr.trader ? `[${tr.trader}]` : '', ann.note || ''].filter(Boolean).join(' '),
            },
            bars,
            t0Idx,
            myOutcome: {
              pnl: Number.isFinite(tr.pnl) ? tr.pnl : null,
              win: Number.isFinite(tr.pnl) ? tr.pnl > 0 : null,
              trader: tr.trader || '',
            },
            barRef: bars.length
              ? { kind: 'slice_idb', sliceId: `trp-${String(tr.id).replace(/[^A-Za-z0-9_-]/g, '_')}`, sym: tr.sym, tf: prefTf, t0 }
              : { kind: 'trader_idb', tradeId: tr.id, sym: tr.sym, tf: prefTf, t0 },
          });
          outMap.set(sample.id, sample);
          if (bars.length) {
            slicesToCache.push({ id: sample.id, sym: sample.sym, tf: sample.tf, t0: sample.t0, bars });
          }
        }
      }
    }

    return { samples: outMap, slicesToCache };
  }

  // ==================== 索引生命周期：init / rebuild / getStats / getSamples / loadSampleBars ====================

  async function init(opts = {}) {
    if (_inited && !opts.force) return getStats();
    const idb = _getIdb();
    if (idb && !opts.sources) {
      try {
        const cached = await idb.all('descriptors');
        if (Array.isArray(cached) && cached.length) {
          _samples = new Map(cached.filter(x => x && x.id).map(x => [x.id, x]));
          const meta = await idb.get('meta', 'index_meta');
          _lastBuiltAt = Number(meta?.lastBuiltAt) || 0;
          _idfMap = _rc().buildIdfMap([..._samples.values()]);
          _calibration = _rc().calibrateBaseline([..._samples.values()], { idfMap: _idfMap });
          _inited = true;
          return getStats();
        }
      } catch {}
    }
    return rebuild(opts);
  }

  async function rebuild(opts = {}) {
    const { samples, slicesToCache } = await _buildAllSamples(opts);
    _samples = samples;
    _lastBuiltAt = Date.now();
    for (const sl of slicesToCache) {
      _memSlices.set(sl.id, sl.bars);
    }

    const list = [..._samples.values()];
    _idfMap = _rc().buildIdfMap(list);
    _calibration = _rc().calibrateBaseline(list, { idfMap: _idfMap });
    _inited = true;

    const idb = _getIdb();
    if (idb && !opts.skipPersist) {
      try {
        await idb.putMany('descriptors', list);
        if (slicesToCache.length) await idb.putMany('ohlcv_slices', slicesToCache);
        await idb.put('meta', { key: 'index_meta', version: VERSION, featureVersion: _rc().FEATURE_VERSION, lastBuiltAt: _lastBuiltAt, count: list.length });
      } catch {}
    }
    return getStats();
  }

  function getStats() {
    const bySource = {};
    let indexed = 0;
    for (const s of _samples.values()) {
      bySource[s.source] = (bySource[s.source] || 0) + 1;
      if (s.features) indexed++;
    }
    return {
      total: _samples.size,
      indexed,
      bySource,
      lastBuiltAt: _lastBuiltAt,
      calibration: _calibration,
    };
  }

  async function getSamples(opts = {}) {
    if (!_inited || opts.rebuild) await rebuild(opts);
    let arr = [..._samples.values()];
    if (Array.isArray(opts.sources) && opts.sources.length) {
      const set = new Set(opts.sources);
      arr = arr.filter(s => set.has(s.source));
    }
    if (opts.onlyIndexed) arr = arr.filter(s => !!s.features);
    if (opts.tf) {
      const want = _rc().tfNorm(opts.tf);
      arr = arr.filter(s => s.tf === want);
    }
    return arr;
  }

  async function loadSampleBars(sample, opts = {}) {
    if (!sample) return [];
    const RC = _rc();
    const HC = _hc();
    const ref = sample.barRef || {};

    // 1) 内存切片直出
    if (_memSlices.has(sample.id)) return _memSlices.get(sample.id);
    if (Array.isArray(sample._bars) && sample._bars.length) return sample._bars;

    // 2) IDB ohlcv_slices
    const idb = _getIdb();
    if (idb && (ref.kind === 'slice_idb' || ref.sliceId)) {
      const row = await idb.get('ohlcv_slices', ref.sliceId || sample.id);
      if (row && Array.isArray(row.bars) && row.bars.length) {
        _memSlices.set(sample.id, row.bars);
        return row.bars;
      }
    }

    // 3) KBIN 1D / 1W 无损切片重建
    if ((ref.kind === 'kbin' || sample.tf === '1D' || sample.tf === '1W') && Number.isFinite(sample.t0)) {
      const loader = opts.kbinLoader || (async sym => {
        const ks = _kbin();
        return ks && typeof ks.loadSymbol === 'function' ? ks.loadSymbol(sym).catch(() => null) : null;
      });
      const base = RC.normSymBase(ref.sym || sample.sym);
      const data = await loader(base);
      const full = _extractKbinBars(data, sample.tf);
      if (full.length) {
        const sl = _sliceAroundT0(full, sample.t0, 150, 65);
        if (sl.bars.length) {
          _memSlices.set(sample.id, sl.bars);
          return sl.bars;
        }
      }
    }

    // 4) holding_library IDB (实盘 15m/1m)
    if (ref.kind === 'holding_idb' && typeof indexedDB !== 'undefined') {
      const all = await _readExternalIdbAll('chan_holding_library', 'cases');
      const hit = all.find(c => c.id === (ref.caseId || sample.id));
      if (hit) {
        const bars = (Array.isArray(hit.minutes) && hit.minutes.length && HC)
          ? _normTupleBars(HC.group15(hit.minutes))
          : _normTupleBars(hit.bars || []);
        if (bars.length) {
          _memSlices.set(sample.id, bars);
          return bars;
        }
      }
    }

    // 5) 本地 chan_crypto_drill_db_v1 缓存分块查找
    if (sample.tfFamily === 'intraday' && Number.isFinite(sample.t0)) {
      const chunks = opts.cryptoChunks || await _readExternalIdbAll('chan_crypto_drill_db_v1', 'chunks');
      const base = RC.normSymBase(sample.sym);
      for (const ch of chunks) {
        const [cSym, cTf] = String(ch?.key || '').split('|');
        if (RC.normSymBase(cSym) !== base || RC.tfNorm(cTf) !== sample.tf) continue;
        const bars = _normTupleBars(ch.bars);
        if (bars.length && bars[0][0] <= sample.t0 && bars[bars.length - 1][0] >= sample.t0) {
          const sl = _sliceAroundT0(bars, sample.t0, 150, 65);
          if (sl.bars.length) {
            _memSlices.set(sample.id, sl.bars);
            return sl.bars;
          }
        }
      }
    }

    return [];
  }

  // ==================== 轻量域 B：KBIN 1D/1W + 本地加密缓存滑窗相似扫描 ====================

  function _quickWindowScore(qDesc, bars, endIdx, atrPct) {
    // O(24) 超轻量粗筛：24 根斜率-残差快速相关（毫秒级扫描万根 K 线）
    const win = 24;
    if (endIdx < win) return -1;
    const start = endIdx - win + 1;
    const c0 = bars[start][4];
    const scale = Math.max(atrPct || 0.015, 1e-4);
    const segs = 12;
    const paa = new Float64Array(segs);
    for (let s = 0; s < segs; s++) {
      const a = start + s * 2;
      paa[s] = (Math.log(bars[a][4] / c0) + Math.log(bars[a + 1][4] / c0)) * 0.5 / scale;
    }
    let sumY = 0, sumUY = 0, sumUU = 0;
    for (let s = 0; s < segs; s++) {
      const u = (2 * s) / (segs - 1) - 1;
      sumY += paa[s]; sumUY += u * paa[s]; sumUU += u * u;
    }
    const meanY = sumY / segs;
    const slopeRaw = sumUU > 1e-9 ? sumUY / sumUU : 0;
    const slope = Math.max(-3, Math.min(3, slopeRaw / Math.sqrt(win)));
    const slopeSim = Math.exp(-Math.abs(qDesc.meso.slope - slope) * 1.65);
    if (slopeSim < 0.35) return slopeSim * 0.4;

    let dot = 0, na = 0, nb = 0;
    const qr = qDesc.meso.resid;
    for (let s = 0; s < segs; s++) {
      const u = (2 * s) / (segs - 1) - 1;
      const r = paa[s] - (meanY + slopeRaw * u);
      dot += qr[s] * r;
      na += qr[s] * qr[s];
      nb += r * r;
    }
    const corr = (na > 1e-6 && nb > 1e-6) ? Math.max(0, dot / Math.sqrt(na * nb)) : (na < 1e-6 && nb < 1e-6 ? 1 : 0);
    return 0.48 * slopeSim + 0.52 * corr;
  }

  async function scanMarketAnalogues(queryCtx, opts = {}) {
    const RC = _rc();
    const qBars = Array.isArray(queryCtx?.bars) ? queryCtx.bars : [];
    const qIdx = Number.isInteger(queryCtx?.barIdx) ? queryCtx.barIdx : (qBars.length - 1);
    const qTf = RC.tfNorm(queryCtx?.tf || opts.tf || '1D');
    const qTfFam = RC.tfFamilyOf(qTf);
    const qSym = String(queryCtx?.sym || opts.sym || '').trim().toUpperCase();
    const qDesc = queryCtx?.descriptor || RC.extractQueryDescriptor(qBars, qIdx, { tf: qTf, sym: qSym, dir: queryCtx?.dir ?? 0 });
    if (!qDesc) {
      return { matches: [], stats: { total: 0, byDir: { long: null, short: null } }, scannedBars: 0, sourceLabel: '' };
    }

    const blind = Boolean(opts.blind || queryCtx?.blind);
    const revealed = Boolean(opts.revealed || queryCtx?.revealed);
    const decisionSubmitted = Boolean(opts.decisionSubmitted);
    const stride = Math.max(1, Number(opts.stride) || 2);
    const topK = Math.max(1, Number(opts.topK) || 10);
    const maxSymbols = Math.max(1, Number(opts.maxSymbols) || 8);

    // 收集待扫描序列 [{ sym, tf, bars, label }]
    const corpora = [];
    let sourceLabel = '';

    if (Array.isArray(opts.corpora) && opts.corpora.length) {
      for (const cp of opts.corpora) {
        const b = _normTupleBars(cp.bars);
        if (b.length >= 60) corpora.push({ sym: cp.sym, tf: RC.tfNorm(cp.tf || qTf), bars: b });
      }
      sourceLabel = opts.sourceLabel || '自定义历史库';
    } else if (qTfFam === 'swing') {
      // KBIN 1D / 1W 历史库
      const loader = opts.kbinLoader || (async sym => {
        const ks = _kbin();
        return ks && typeof ks.loadSymbol === 'function' ? ks.loadSymbol(sym).catch(() => null) : null;
      });
      const symList = Array.isArray(opts.symbols) && opts.symbols.length
        ? opts.symbols.slice(0, maxSymbols)
        : [RC.normSymBase(qSym) || 'BTC'];
      for (const s of symList) {
        const data = await loader(s);
        const bars = _extractKbinBars(data, qTf);
        if (bars.length >= 60) corpora.push({ sym: s, tf: qTf, bars });
      }
      sourceLabel = `KBIN 历史库 (${corpora.map(x => x.sym).join('/')} · ${qTf})`;
    } else {
      // 本地 chan_crypto_drill_db_v1 缓存分块（15m / 1H / 4H）
      const chunks = opts.cryptoChunks || await _readExternalIdbAll('chan_crypto_drill_db_v1', 'chunks');
      const bySymTf = new Map();
      for (const ch of chunks) {
        const [cSym, cTfRaw] = String(ch?.key || '').split('|');
        const cTf = RC.tfNorm(cTfRaw || '1H');
        if (RC.tfFamilyOf(cTf) !== 'intraday') continue;
        if (opts.tfMode !== 'family' && cTf !== qTf) continue;
        const bars = _normTupleBars(ch.bars);
        if (bars.length < 60) continue;
        const k = `${RC.normSymBase(cSym)}|${cTf}`;
        const prev = bySymTf.get(k) || [];
        bySymTf.set(k, prev.concat(bars));
      }
      for (const [k, raw] of bySymTf.entries()) {
        const [sym, tf] = k.split('|');
        const mapT = new Map();
        for (const b of raw) mapT.set(b[0], b);
        const merged = [...mapT.values()].sort((a, b) => a[0] - b[0]);
        if (merged.length >= 60) corpora.push({ sym, tf, bars: merged });
      }
      sourceLabel = corpora.length
        ? `本地加密缓存 (${corpora.map(x => `${x.sym} ${x.tf}`).slice(0, 4).join(' / ')})`
        : '本地暂无日内加密历史缓存（打开加密复盘后自动沉淀）';
    }

    let scannedBars = 0;
    const coarseHits = [];
    const qTs = qDesc.lastTs;
    const qSymBase = RC.normSymBase(qSym);
    const qGroup = RC.marketGroupOf(qSym);
    const qTfSec = RC.tfToSec(qTf);

    for (const cp of corpora) {
      const bars = cp.bars;
      const n = bars.length;
      scannedBars += n;
      const cTfSec = RC.tfToSec(cp.tf);
      const maxTf = Math.max(qTfSec, cTfSec);
      const sameSym = qSymBase && RC.normSymBase(cp.sym) === qSymBase;
      const sameGroup = qGroup !== 'other' && RC.marketGroupOf(cp.sym) === qGroup;

      // 预计算滚动 ATR60%
      const trPct = new Float64Array(n);
      let s60 = 0;
      const atr60Arr = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const b = bars[i];
        const tr = i === 0 ? (b[2] - b[3]) : Math.max(b[2] - b[3], Math.abs(b[2] - bars[i - 1][4]), Math.abs(b[3] - bars[i - 1][4]));
        trPct[i] = b[4] > 0 ? tr / b[4] : 0.02;
        s60 += trPct[i];
        if (i >= 60) s60 -= trPct[i - 60];
        atr60Arr[i] = Math.max(s60 / Math.min(i + 1, 60), 1e-4);
      }

      const startI = Math.min(40, Math.floor(n / 3));
      // 保留至少 10 根后续用于统计市场客观演化
      const endI = Math.max(startI, n - 11);
      for (let i = startI; i <= endI; i += stride) {
        const t = bars[i][0];
        // 防剧透硬过滤（同品种 ±60 根；盲测同组跨资产 ±15 根）
        if (Number.isFinite(qTs)) {
          if (sameSym && Math.abs(t - qTs) <= maxTf * 60) continue;
          if (blind && sameGroup && Math.abs(t - qTs) <= maxTf * 15) continue;
        }
        const qs = _quickWindowScore(qDesc, bars, i, atr60Arr[i]);
        if (qs >= 0.52) {
          coarseHits.push({ cp, idx: i, coarse: qs });
        }
      }
    }

    coarseHits.sort((a, b) => b.coarse - a.coarse);
    // 粗筛 NMS 后取 Top-60 进精排（含带状 DTW + 22 维结构）
    const nmsCoarse = [];
    for (const h of coarseHits) {
      if (nmsCoarse.length >= 60) break;
      const dup = nmsCoarse.some(x => x.cp.sym === h.cp.sym && x.cp.tf === h.cp.tf && Math.abs(x.idx - h.idx) < 20);
      if (!dup) nmsCoarse.push(h);
    }

    const candidates = [];
    for (const h of nmsCoarse) {
      const sliceLo = Math.max(0, h.idx - 150);
      const sliceHi = Math.min(h.cp.bars.length, h.idx + 65);
      const sliceBars = h.cp.bars.slice(sliceLo, sliceHi);
      const localT0 = h.idx - sliceLo;
      const sampleId = `mkt-${h.cp.sym}-${h.cp.tf}-${h.cp.bars[h.idx][0]}`;
      const sample = _buildSampleCommon({
        id: sampleId,
        source: 'market_scan',
        sym: h.cp.sym,
        tf: h.cp.tf,
        t0: h.cp.bars[h.idx][0],
        dir: 'both',
        choice: 'note',
        curated: false,
        pending: false,
        bars: sliceBars,
        t0Idx: localT0,
        barRef: { kind: 'slice_idb', sliceId: sampleId, sym: h.cp.sym, tf: h.cp.tf, t0: h.cp.bars[h.idx][0] },
      });
      sample._bars = sliceBars;
      _memSlices.set(sampleId, sliceBars);
      candidates.push(sample);
    }

    const res = RC.search(
      { ...queryCtx, descriptor: qDesc, bars: qBars, barIdx: qIdx, tf: qTf, sym: qSym, blind, revealed },
      candidates,
      {
        blind,
        revealed,
        decisionSubmitted,
        topK,
        tfMode: opts.tfMode || 'family',
        calibration: opts.calibration || _calibration || undefined,
        includeBelowP85: Boolean(opts.includeBelowP85),
        nmsGapBars: 20,
      }
    );

    return {
      matches: res.matches,
      stats: res.summary,
      calibration: res.calibration,
      scannedBars,
      sourceLabel,
    };
  }

  const api = {
    VERSION,
    DB_NAME,
    init,
    rebuild,
    getStats,
    getSamples,
    loadSampleBars,
    scanMarketAnalogues,
    getCalibration: () => _calibration,
    getIdfMap: () => _idfMap,
  };

  root.CaseIndex = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
