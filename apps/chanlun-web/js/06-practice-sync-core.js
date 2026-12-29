// js/06-practice-sync-core.js — 练习模式多端云同步纯逻辑（打包瘦身 / 月度分片 / 配对码 / 双向无损合并）
// 零 DOM / 网络依赖，供浏览器端 06-practice-sync.js 与 Node 单测共同复用。
(function (root) {
  'use strict';

  const FORMAT = 'chanlun-practice-sync-v1';
  const SCHEMA = 1;
  const GIST_MARKER = '[chanlun-practice-sync-v1]';
  const GIST_DESC = `chanlun-web 练习模式云同步 ${GIST_MARKER}`;
  const MANIFEST_FILE = 'manifest.json';
  const QBANK_CASES_FILE = 'qbank_cases.json';
  const QBANK_STATE_FILE = 'qbank_state.json';
  const TRADER_ANN_FILE = 'trader_annotations.json';
  const PAIR_PREFIX = 'CLSYNC1:';
  const RECENT_LIMIT = 60;
  const TOMBSTONE_TTL_MS = 180 * 86400 * 1000;
  const TOMBSTONE_SOFT_CAP = 500;

  const _ms = () => root.MarketShared || (typeof MarketShared !== 'undefined' ? MarketShared : null) || (typeof require === 'function' ? require('./00-market-shared.js') : null);
  const fnv1aHex = str => _ms().fnv1aHex(str);

  function bucketOf(session) {
    const t = Number.isFinite(session?.ts) ? session.ts : (Number.isFinite(session?.id) ? session.id : 0);
    if (t > 0 && t < 8.64e15) {
      const d = new Date(t);
      if (!Number.isNaN(d.getTime())) {
        const y = d.getUTCFullYear();
        const m = String(d.getUTCMonth() + 1).padStart(2, '0');
        return `${y}-${m}`;
      }
    }
    return 'legacy';
  }

  function bucketFileName(bucket) {
    return `sessions_${String(bucket).replace(/[^0-9a-zA-Z_]/g, '_')}.json`;
  }

  function isSyncableSession(s) {
    return !!(s && typeof s === 'object' && Number.isSafeInteger(s.id) && Number.isFinite(s.ts)
      && Array.isArray(s.trades) && s.cond !== '进行中');
  }

  function _getRetrievalCore() {
    if (root.RetrievalCore && typeof root.RetrievalCore.extractCompactFeatureStub === 'function') return root.RetrievalCore;
    if (typeof require === 'function') {
      try {
        const mod = require('./28-retrieval-core.js');
        if (mod && typeof mod.extractCompactFeatureStub === 'function') return mod;
      } catch {}
    }
    return null;
  }

  const MAX_STUB_TRADES = 40;
  const MAX_STUB_DECISIONS = 40;

  function _barTime(b) {
    if (!b) return NaN;
    if (Array.isArray(b)) return Number(b[0]);
    if (typeof b === 'object') return Number(b.time ?? b.t);
    return NaN;
  }

  function _readOhlc(b) {
    if (!b) return null;
    let t, o, h, l, c;
    if (Array.isArray(b)) {
      if (b.length < 5) return null;
      t = Number(b[0]); o = Number(b[1]); h = Number(b[2]); l = Number(b[3]); c = Number(b[4]);
    } else if (typeof b === 'object') {
      t = Number(b.time ?? b.t);
      o = Number(b.open ?? b.o);
      h = Number(b.high ?? b.h);
      l = Number(b.low ?? b.l);
      c = Number(b.close ?? b.c);
    } else {
      return null;
    }
    if (!Number.isFinite(t) || !(o > 0 && h > 0 && l > 0 && c > 0)) return null;
    return [t, o, Math.max(h, o, c, l), Math.min(l, o, c, h), c];
  }

  function _fallbackStub(bars, t0Idx, tf) {
    if (!Array.isArray(bars) || t0Idx < 3) return null;
    const end = Math.min(bars.length - 1, t0Idx);
    const start = Math.max(0, end - 23);
    const slice = [];
    for (let i = start; i <= end; i++) {
      const nb = _readOhlc(bars[i]);
      if (nb) slice.push(nb);
    }
    const m = slice.length;
    if (m < 4) return null;
    const c0 = slice[0][4], cLast = slice[m - 1][4];
    if (!(c0 > 0 && cLast > 0)) return null;
    let trSum = 0;
    for (let i = 1; i < m; i++) {
      const b = slice[i], pc = slice[i - 1][4];
      trSum += Math.max(b[2] - b[3], Math.abs(b[2] - pc), Math.abs(b[3] - pc)) / b[4];
    }
    const atrPct = Math.max(trSum / Math.max(1, m - 1), 1e-4);
    const segs = 12;
    const mr = new Array(segs).fill(0);
    const vals = new Float64Array(segs);
    for (let s = 0; s < segs; s++) {
      const a = Math.floor((s / segs) * m);
      const b = Math.min(m, Math.max(a + 1, Math.ceil(((s + 1) / segs) * m)));
      let sum = 0;
      for (let k = a; k < b; k++) sum += Math.log(slice[k][4] / c0) / atrPct;
      vals[s] = sum / Math.max(1, b - a);
    }
    let sumY = 0, sumUY = 0, sumUU = 0;
    for (let s = 0; s < segs; s++) {
      const u = (2 * s) / (segs - 1) - 1;
      sumY += vals[s]; sumUY += u * vals[s]; sumUU += u * u;
    }
    const meanY = sumY / segs;
    const slope = sumUU > 1e-9 ? sumUY / sumUU : 0;
    let sq = 0;
    const raw = new Float64Array(segs);
    for (let s = 0; s < segs; s++) {
      const u = (2 * s) / (segs - 1) - 1;
      raw[s] = vals[s] - (meanY + slope * u);
      sq += raw[s] * raw[s];
    }
    const norm = Math.sqrt(sq);
    for (let s = 0; s < segs; s++) {
      const v = norm > 1e-5 ? raw[s] / norm : 0;
      mr[s] = Math.round(Math.max(-1, Math.min(1, v)) * 100);
    }
    const ms = Math.round(Math.max(-3, Math.min(3, slope / Math.sqrt(m))) * 100);
    const mm = Math.round(Math.max(0, Math.min(3, Math.sqrt(sq / segs) / Math.sqrt(m))) * 100);
    const ret = (cLast - c0) / (c0 * atrPct * Math.sqrt(m));
    const rg = ret >= 0.55 ? 'up' : ret <= -0.55 ? 'down' : 'flat';
    return { v: 2, rg, tf: tf || '1D', ms, mm, mr, sv: [], ar: [`rg.pre:${rg}`] };
  }

  function _findBarIdxLe(bars, ts) {
    if (!Array.isArray(bars) || !bars.length || !Number.isFinite(ts)) return -1;
    let lo = 0, hi = bars.length - 1, ans = -1;
    let dirty = false;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const t = _barTime(bars[mid]);
      if (!Number.isFinite(t)) { dirty = true; break; }
      if (t <= ts) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (!dirty) return ans;
    // 脏数组降级线性扫描，永不抛异常
    let best = -1;
    for (let i = 0; i < bars.length; i++) {
      const t = _barTime(bars[i]);
      if (Number.isFinite(t) && t <= ts) best = i;
    }
    return best;
  }

  function _buildSessionFeatureStub(s) {
    const r = s?.research;
    if (!r || typeof r !== 'object') return null;
    try {
      const hasBars = Array.isArray(r.bars) && r.bars.length >= 4;
      const bbs = (r.barsBySym && typeof r.barsBySym === 'object') ? r.barsBySym : null;
      const hasBbs = !!(bbs && Object.values(bbs).some(arr => Array.isArray(arr) && arr.length >= 4));
      if (!hasBars && !hasBbs) return r.featureStub || null;

      const RC = _getRetrievalCore();
      const extract = (bars, idx, tf, sym, dir) => {
        try {
          if (RC) {
            const st = RC.extractCompactFeatureStub(bars, idx, { tf, sym, dir });
            if (st) return st;
          }
        } catch {}
        return _fallbackStub(bars, idx, tf);
      };

      const tradeCandidates = [];
      const seenKeys = new Set();
      for (const t of (Array.isArray(s.trades) ? s.trades : [])) {
        if (!t || t.pid == null) continue;
        const posKey = t.pos_key
          ? String(t.pos_key)
          : [t.pid, t.symbol ?? '', t.tf ?? '', t.entry_ts ?? t.entry_time ?? '', t.side ?? ''].join('|');
        if (seenKeys.has(posKey)) continue;
        seenKeys.add(posKey);
        tradeCandidates.push({ t, posKey });
      }
      // 控制单局体积上限：最多保留最近 MAX_STUB_TRADES 笔交易摘要
      const cappedTrades = tradeCandidates.length > MAX_STUB_TRADES
        ? tradeCandidates.slice(-MAX_STUB_TRADES)
        : tradeCandidates;

      const byTrade = {};
      for (const { t, posKey } of cappedTrades) {
        const sym = String(t.symbol || s.sym || '').trim();
        const tf = String(t.tf || s.tf || '1D').trim();
        const src = (bbs && Array.isArray(bbs[sym]) && bbs[sym].length >= 4) ? bbs[sym] : (hasBars ? r.bars : null);
        if (!src) continue;
        const idx = _findBarIdxLe(src, Number(t.entry_ts));
        if (idx < 3) continue;
        const dir = t.side === '空' ? -1 : 1;
        const stub = extract(src, idx, tf, sym, dir);
        if (stub) byTrade[posKey] = stub;
      }

      const byDecision = {};
      if (hasBars && Array.isArray(r.decisions)) {
        const decCandidates = r.decisions.filter(d => d && ['wait', 'skip', 'unsure'].includes(d.choice) && Number.isFinite(d.barTime));
        const cappedDecs = decCandidates.length > MAX_STUB_DECISIONS
          ? decCandidates.slice(-MAX_STUB_DECISIONS)
          : decCandidates;
        for (const d of cappedDecs) {
          const idx = _findBarIdxLe(r.bars, d.barTime);
          if (idx < 3) continue;
          const stub = extract(r.bars, idx, s.tf || '1D', s.sym || '', d.side === '空' ? -1 : 1);
          if (stub) byDecision[String(d.id || d.barTime)] = stub;
        }
      }

      const out = { v: 2 };
      if (Object.keys(byTrade).length) out.byTrade = byTrade;
      if (Object.keys(byDecision).length) out.byDecision = byDecision;
      if (!out.byTrade && !out.byDecision && hasBars) {
        const sesStub = extract(r.bars, r.bars.length - 1, s.tf || '1D', s.sym || '', 0);
        if (sesStub) out.session = sesStub;
      }
      return (out.byTrade || out.byDecision || out.session) ? out : (r.featureStub || null);
    } catch {
      return r.featureStub || null;
    }
  }

  // 同步前瘦身：剥离可重建的大体积 K 线缓存与内存延迟占位字段，保留 100% 交易/标注/曲线/研究结论及紧凑 featureStub，兼容 prReadImport
  // 注意：若为「中断」局且尚有未平持仓，保留精简 openPositions，避免换设备继续做题时已扣保证金凭空蒸发
  function packSession(s) {
    const { market, openPositions, ...rest } = s;
    const out = { ...rest, savedAt: Number.isFinite(s.savedAt) ? s.savedAt : (Number.isFinite(s.ts) ? s.ts : Date.now()) };
    if (s.cond === '中断' && Array.isArray(openPositions) && openPositions.length) {
      out.openPositions = openPositions.map(p => {
        if (!p || typeof p !== 'object') return p;
        const { bars: _b, market: _m, ...pRest } = p;
        return pRest;
      });
    }
    if (out.research && typeof out.research === 'object') {
      const stub = _buildSessionFeatureStub(s);
      const { barsBySym: _dropBbs, ...rRest } = out.research;
      out.research = stub ? { ...rRest, bars: [], featureStub: stub } : { ...rRest, bars: [] };
    }
    return out;
  }

  function pickNewerSession(local, remote) {
    if (!local) return { winner: remote, source: 'remote' };
    if (!remote) return { winner: local, source: 'local' };
    const lt = Number.isFinite(local.savedAt) ? local.savedAt : 0;
    const rt = Number.isFinite(remote.savedAt) ? remote.savedAt : 0;
    if (rt > lt) return { winner: remote, source: 'remote' };
    if (lt > rt) return { winner: local, source: 'local' };
    const lTrades = Array.isArray(local.trades) ? local.trades.length : 0;
    const rTrades = Array.isArray(remote.trades) ? remote.trades.length : 0;
    if (rTrades > lTrades) return { winner: remote, source: 'remote' };
    if (lTrades > rTrades) return { winner: local, source: 'local' };
    if (remote.flag && !local.flag) return { winner: remote, source: 'remote' };
    const reviewRichness = s =>
      (s?.drillEval?.starred ? 2 : 0) +
      (s?.drillEval?.repracticeTier ? 2 : 0) +
      (s?.drillEval?.valueTier ? 2 : 0) +
      (s?.drillEval?.difficulty ? 1 : 0) +
      (s?.drillEval?.structTags?.length || 0) +
      (s?.drillEval?.focusTags?.length || 0) +
      (s?.tradeAudits ? Object.keys(s.tradeAudits).length * 3 : 0) +
      (s?.missedSpots?.length || 0) +
      (s?.regimeTag ? 1 : 0);
    const lRich = reviewRichness(local);
    const rRich = reviewRichness(remote);
    if (rRich > lRich) return { winner: remote, source: 'remote' };
    return { winner: local, source: 'local' };
  }

  function _mergeSessionFallback(local, remote) {
    const { winner, source } = pickNewerSession(local, remote);
    const other = source === 'remote' ? local : remote;
    if (!winner || !other) return winner || other;
    const out = { ...winner };
    out.savedAt = Math.max(Number(local?.savedAt) || 0, Number(remote?.savedAt) || 0);
    // 1. tradeAudits 按 posKey 合并
    if ((local.tradeAudits && typeof local.tradeAudits === 'object') || (remote.tradeAudits && typeof remote.tradeAudits === 'object')) {
      const lA = (local.tradeAudits && typeof local.tradeAudits === 'object') ? local.tradeAudits : {};
      const rA = (remote.tradeAudits && typeof remote.tradeAudits === 'object') ? remote.tradeAudits : {};
      const mergedA = {};
      for (const k of new Set([...Object.keys(lA), ...Object.keys(rA)])) {
        const la = lA[k], ra = rA[k];
        if (!la) mergedA[k] = { ...ra };
        else if (!ra) mergedA[k] = { ...la };
        else {
          const lt = Number(la.auditedAt || la.updatedAt || 0);
          const rt = Number(ra.auditedAt || ra.updatedAt || 0);
          const pick = rt > lt ? ra : (lt > rt ? la : ((ra.lesson?.length || 0) + (ra.sceneTags?.length || 0) > (la.lesson?.length || 0) + (la.sceneTags?.length || 0) ? ra : la));
          const alt = pick === ra ? la : ra;
          mergedA[k] = { ...pick, importedToQBank: !!(pick.importedToQBank || alt.importedToQBank) };
        }
      }
      out.tradeAudits = mergedA;
    }
    // 2. missedSpots + deletedSpotIds 按 id 合并
    const delSpots = {};
    for (const src of [local.deletedSpotIds, remote.deletedSpotIds]) {
      if (!src || typeof src !== 'object') continue;
      for (const [id, ts] of Object.entries(src)) {
        const n = Number(ts);
        if (Number.isFinite(n) && n > (delSpots[id] || 0)) delSpots[id] = n;
      }
    }
    if (Object.keys(delSpots).length) out.deletedSpotIds = delSpots;
    if (Array.isArray(local.missedSpots) || Array.isArray(remote.missedSpots)) {
      const spMap = new Map();
      for (const arr of [local.missedSpots, remote.missedSpots]) {
        if (!Array.isArray(arr)) continue;
        for (const sp of arr) {
          if (!sp) continue;
          const id = String(sp.id || `${sp.ts}|${sp.side}|${sp.price}`);
          const spAt = Number(sp.updatedAt || sp.createdAt || 0);
          if ((delSpots[id] || 0) > spAt) continue;
          const prev = spMap.get(id);
          const prevAt = Number(prev?.updatedAt || prev?.createdAt || 0);
          if (!prev || spAt > prevAt) spMap.set(id, { ...sp });
        }
      }
      out.missedSpots = [...spMap.values()].sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
    }
    // 3. drillEval / regimeTag / repeatOfSessionId 互补保留
    if (local.drillEval || remote.drillEval) {
      const ld = local.drillEval, rd = remote.drillEval;
      if (!ld) out.drillEval = { ...rd };
      else if (!rd) out.drillEval = { ...ld };
      else {
        const lt = Number(ld.updatedAt || 0), rt = Number(rd.updatedAt || 0);
        const newer = rt >= lt ? rd : ld, older = rt >= lt ? ld : rd;
        const newerWins = (rt !== lt);
        out.drillEval = {
          ...older, ...newer,
          structTags: [...new Set([...(newer.structTags || []), ...(older.structTags || [])])],
          focusTags: [...new Set([...(newer.focusTags || []), ...(older.focusTags || [])])],
          note: (newer.note && newer.note.trim()) ? newer.note : (older.note || ''),
          valueTier: newer.valueTier || older.valueTier || '',
          repracticeTier: (newerWins && Object.prototype.hasOwnProperty.call(newer, 'repracticeTier'))
            ? (newer.repracticeTier || '')
            : (newer.repracticeTier || older.repracticeTier || ''),
          difficulty: (newerWins && Object.prototype.hasOwnProperty.call(newer, 'difficulty'))
            ? (newer.difficulty || '')
            : (newer.difficulty || older.difficulty || ''),
        };
      }
    }
    if (!out.regimeTag && other.regimeTag) out.regimeTag = other.regimeTag;
    if (!out.repeatOfSessionId && other.repeatOfSessionId) out.repeatOfSessionId = other.repeatOfSessionId;
    if (out.cond === '中断' && !(out.openPositions?.length) && other.openPositions?.length) {
      out.openPositions = other.openPositions;
    }
    return out;
  }

  function mergeSessionPair(local, remote) {
    if (!local) return { merged: remote, source: 'remote' };
    if (!remote) return { merged: local, source: 'local' };
    const { source } = pickNewerSession(local, remote);
    const fn = root.MarketShared?.mergeSessionFields;
    const rawMerged = typeof fn === 'function' ? fn(local, remote) : _mergeSessionFallback(local, remote);
    // 确保同步输出仍遵循 packSession 规则（例如完成局不带 openPositions）
    const merged = packSession(rawMerged);
    return { merged, source };
  }

  function mergeRecent(localRecent, remoteRecent) {
    const seen = new Set();
    const merged = [];
    const lItems = Array.isArray(localRecent?.items) ? localRecent.items : [];
    const rItems = Array.isArray(remoteRecent?.items) ? remoteRecent.items : [];
    const lt = Number.isFinite(localRecent?.updatedAt) ? localRecent.updatedAt : 0;
    const rt = Number.isFinite(remoteRecent?.updatedAt) ? remoteRecent.updatedAt : 0;
    const first = lt >= rt ? lItems : rItems;
    const second = lt >= rt ? rItems : lItems;
    for (const list of [first, second]) {
      for (const it of list) {
        if (!it || typeof it.sym !== 'string' || typeof it.tf !== 'string' || !Number.isFinite(it.ts)) continue;
        const key = `${it.sym}|${it.tf}|${Math.round(it.ts)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push({ sym: it.sym, tf: it.tf, ts: it.ts });
        if (merged.length >= RECENT_LIMIT) return { updatedAt: Math.max(lt, rt), items: merged };
      }
    }
    return { updatedAt: Math.max(lt, rt), items: merged };
  }

  function mergeLwwValue(localBox, remoteBox, isNonEmpty) {
    const lt = Number.isFinite(localBox?.updatedAt) ? localBox.updatedAt : 0;
    const rt = Number.isFinite(remoteBox?.updatedAt) ? remoteBox.updatedAt : 0;
    const lv = localBox?.value;
    const rv = remoteBox?.value;
    if (rt > lt) return { updatedAt: rt, value: rv, from: 'remote' };
    if (lt > rt) return { updatedAt: lt, value: lv, from: 'local' };
    if (!isNonEmpty(lv) && isNonEmpty(rv)) return { updatedAt: rt, value: rv, from: 'remote' };
    return { updatedAt: lt, value: lv, from: 'local' };
  }

  function buildBuckets(sessions) {
    const groups = new Map();
    for (const s of sessions) {
      const b = bucketOf(s);
      if (!groups.has(b)) groups.set(b, []);
      groups.get(b).push(s);
    }
    const meta = {};
    const files = {};
    const keys = [...groups.keys()].sort();
    for (const b of keys) {
      const list = groups.get(b).sort((a, b2) => (b2.ts - a.ts) || (b2.id - a.id));
      const content = JSON.stringify(list);
      let maxSavedAt = 0;
      for (const s of list) if ((s.savedAt || 0) > maxSavedAt) maxSavedAt = s.savedAt || 0;
      meta[b] = { count: list.length, maxSavedAt, hash: fnv1aHex(content) };
      files[b] = content;
    }
    return { meta, files };
  }

  function pruneTombstones(map, now) {
    const entries = Object.entries(map || {})
      .filter(([, ts]) => Number.isFinite(ts) && ts > 0)
      .sort((a, b) => b[1] - a[1]);
    const out = {};
    for (let i = 0; i < entries.length; i++) {
      const [id, ts] = entries[i];
      if (i >= TOMBSTONE_SOFT_CAP && now - ts > TOMBSTONE_TTL_MS) continue;
      out[id] = ts;
    }
    return out;
  }

  // ==================== 决策题库 / 实盘档案 / 交易员标注 轻量双向合并 ====================
  function stripHeavyCase(c) {
    if (!c || typeof c !== 'object') return null;
    const out = { ...c };
    delete out.bars;
    delete out.minutes;
    out.barsStatus = 'none';
    return out;
  }

  function _mergeTombMap(a, b, now) {
    const raw = {};
    for (const src of [a, b]) {
      if (!src || typeof src !== 'object') continue;
      for (const [k, v] of Object.entries(src)) {
        const ts = Number(v);
        if (Number.isFinite(ts) && ts > (raw[String(k)] || 0)) raw[String(k)] = ts;
      }
    }
    return pruneTombstones(raw, now);
  }

  function _caseTimestamp(c) {
    if (!c || typeof c !== 'object') return 0;
    const ed = Number(c._editedAt || c.updatedAt || 0);
    if (ed > 0) return ed;
    const cl = Number(c.closed || c.opened || 0);
    return cl > 0 ? cl * 1000 : 0;
  }

  function _caseRichness(c) {
    if (!c || typeof c !== 'object') return 0;
    return (c.note ? 2 : 0) + (c.reviewNote ? 2 : 0) + (c.entryTags?.length || 0) + (c.exitTags?.length || 0)
      + (c.legs?.length || 0) + (c.traderRef ? 2 : 0) + (c.stop > 0 ? 1 : 0);
  }

  function mergeQBankCases(localCases, remoteCases, localCaseTombs, remoteCaseTombs, now = Date.now()) {
    const tombstones = _mergeTombMap(localCaseTombs, remoteCaseTombs, now);
    const lMap = new Map();
    for (const c of (Array.isArray(localCases) ? localCases : [])) {
      if (c && c.id) lMap.set(String(c.id), c);
    }
    const rMap = new Map();
    for (const c of (Array.isArray(remoteCases) ? remoteCases : [])) {
      if (c && c.id) rMap.set(String(c.id), c);
    }
    const merged = [];
    for (const id of new Set([...lMap.keys(), ...rMap.keys()])) {
      const lc = lMap.get(id) || null;
      const rc = rMap.get(id) || null;
      const lt = _caseTimestamp(lc);
      const rt = _caseTimestamp(rc);
      let winner = lc;
      if (!lc) winner = rc;
      else if (rc) {
        if (rt > lt) winner = rc;
        else if (lt > rt) winner = lc;
        else winner = _caseRichness(rc) > _caseRichness(lc) ? rc : lc;
      }
      const winAt = _caseTimestamp(winner);
      const delAt = tombstones[id] || 0;
      if (!winner || (delAt > 0 && delAt >= winAt)) continue;
      if (delAt > 0) delete tombstones[id];
      const slim = stripHeavyCase(winner);
      if (slim) merged.push(slim);
    }
    merged.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    return { cases: merged, tombstones };
  }

  function _noteRichness(n) {
    if (!n || typeof n !== 'object') return 0;
    return (n.valueTier ? 4 : 0) + (Array.isArray(n.sceneTags) ? n.sceneTags.length * 2 : 0)
      + (n.quadrant ? 2 : 0) + (n.text ? 2 : 0) + (n.reflection?.nextAction ? 3 : 0)
      + (Array.isArray(n.logicTags) ? n.logicTags.length : 0);
  }

  function _questionTimestamp(q) {
    if (!q || typeof q !== 'object') return 0;
    const u = Number(q.updatedAt) || 0;
    const lastHist = Array.isArray(q.history) && q.history.length
      ? (Number(q.history[q.history.length - 1]?.at) || 0)
      : 0;
    return Math.max(u, lastHist);
  }

  function mergeQBankState(localState, remoteState, now = Date.now()) {
    const ls = (localState && typeof localState === 'object') ? localState : {};
    const rs = (remoteState && typeof remoteState === 'object') ? remoteState : {};

    // 1. notes（按 updatedAt 决胜，平手按内容丰富度并保留双方标签互补）
    const lNotes = (ls.notes && typeof ls.notes === 'object') ? ls.notes : {};
    const rNotes = (rs.notes && typeof rs.notes === 'object') ? rs.notes : {};
    const notes = {};
    for (const id of new Set([...Object.keys(lNotes), ...Object.keys(rNotes)])) {
      const ln = lNotes[id], rn = rNotes[id];
      if (!ln) { notes[id] = { ...rn }; continue; }
      if (!rn) { notes[id] = { ...ln }; continue; }
      const lt = Number(ln.updatedAt) || 0;
      const rt = Number(rn.updatedAt) || 0;
      if (rt > lt) notes[id] = { ...rn };
      else if (lt > rt) notes[id] = { ...ln };
      else {
        const pick = _noteRichness(rn) > _noteRichness(ln) ? rn : ln;
        const alt = pick === rn ? ln : rn;
        const mergedNote = { ...alt, ...pick };
        if (!mergedNote.valueTier && alt.valueTier) mergedNote.valueTier = alt.valueTier;
        if (Array.isArray(ln.sceneTags) || Array.isArray(rn.sceneTags)) {
          mergedNote.sceneTags = [...new Set([...(pick.sceneTags || []), ...(alt.sceneTags || [])])];
        }
        if (Array.isArray(ln.logicTags) || Array.isArray(rn.logicTags)) {
          mergedNote.logicTags = [...new Set([...(pick.logicTags || []), ...(alt.logicTags || [])])];
        }
        if (Array.isArray(ln.dismissedFlags) || Array.isArray(rn.dismissedFlags)) {
          mergedNote.dismissedFlags = [...new Set([...(pick.dismissedFlags || []), ...(alt.dismissedFlags || [])])];
        }
        notes[id] = mergedNote;
      }
    }

    // 2. curation（优先按 curationUpdatedAt 显式时间戳决胜，防止另一端「跳过/恢复待审」被旧 approved 覆写）
    const lCur = (ls.curation && typeof ls.curation === 'object') ? ls.curation : {};
    const rCur = (rs.curation && typeof rs.curation === 'object') ? rs.curation : {};
    const lCurAt = (ls.curationUpdatedAt && typeof ls.curationUpdatedAt === 'object') ? ls.curationUpdatedAt : {};
    const rCurAt = (rs.curationUpdatedAt && typeof rs.curationUpdatedAt === 'object') ? rs.curationUpdatedAt : {};
    const curation = {};
    const curationUpdatedAt = {};
    for (const id of new Set([...Object.keys(lCur), ...Object.keys(rCur)])) {
      const lv = lCur[id], rv = rCur[id];
      const lts = Number(lCurAt[id]) || 0;
      const rts = Number(rCurAt[id]) || 0;
      if (!lv) {
        curation[id] = rv;
        if (rts > 0) curationUpdatedAt[id] = rts;
      } else if (!rv || lv === rv) {
        curation[id] = lv;
        const mx = Math.max(lts, rts);
        if (mx > 0) curationUpdatedAt[id] = mx;
      } else if ((lts > 0 || rts > 0) && lts !== rts) {
        curation[id] = rts > lts ? rv : lv;
        curationUpdatedAt[id] = Math.max(lts, rts);
      } else if (lv === 'approved' && rv === 'pending') {
        curation[id] = 'approved';
        if (Math.max(lts, rts) > 0) curationUpdatedAt[id] = Math.max(lts, rts);
      } else if (rv === 'approved' && lv === 'pending') {
        curation[id] = 'approved';
        if (Math.max(lts, rts) > 0) curationUpdatedAt[id] = Math.max(lts, rts);
      } else {
        const lt = Math.max(lts, Number(lNotes[id]?.updatedAt) || 0);
        const rt = Math.max(rts, Number(rNotes[id]?.updatedAt) || 0);
        curation[id] = rt > lt ? rv : (lt > rt ? lv : (lv === 'approved' || rv === 'approved' ? 'approved' : lv));
        if (Math.max(lts, rts) > 0) curationUpdatedAt[id] = Math.max(lts, rts);
      }
    }

    // 3. runs（去重并集，按时间倒序保留最近 500 条）
    const runSeen = new Set();
    const runs = [];
    for (const arr of [ls.runs, rs.runs]) {
      if (!Array.isArray(arr)) continue;
      for (const r of arr) {
        if (!r || !r.id) continue;
        const k = `${r.id}|${r.at || 0}`;
        if (runSeen.has(k)) continue;
        runSeen.add(k);
        runs.push(r);
      }
    }
    runs.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
    if (runs.length > 500) runs.length = 500;

    // 4. triage（按日期取最大值）
    const triage = {};
    for (const src of [ls.triage, rs.triage]) {
      if (!src || typeof src !== 'object') continue;
      for (const [d, v] of Object.entries(src)) {
        const n = Number(v) || 0;
        if (n > (triage[d] || 0)) triage[d] = n;
      }
    }

    // 5. tombstones
    const caseTombs = _mergeTombMap(ls.tombstones?.cases, rs.tombstones?.cases, now);
    const qTombs = _mergeTombMap(ls.tombstones?.questions, rs.tombstones?.questions, now);

    // 6. questions（按 updatedAt / 最后作答时间 + 墓碑）
    const lQMap = new Map();
    for (const q of (Array.isArray(ls.questions) ? ls.questions : [])) {
      if (q && q.id) lQMap.set(String(q.id), q);
    }
    const rQMap = new Map();
    for (const q of (Array.isArray(rs.questions) ? rs.questions : [])) {
      if (q && q.id) rQMap.set(String(q.id), q);
    }
    const questions = [];
    for (const qid of new Set([...lQMap.keys(), ...rQMap.keys()])) {
      const lq = lQMap.get(qid) || null;
      const rq = rQMap.get(qid) || null;
      let winner = lq;
      if (!lq) winner = rq;
      else if (rq) {
        const lt = _questionTimestamp(lq);
        const rt = _questionTimestamp(rq);
        if (rt > lt) winner = rq;
        else if (lt > rt) winner = lq;
        else {
          const lh = Array.isArray(lq.history) ? lq.history.length : 0;
          const rh = Array.isArray(rq.history) ? rq.history.length : 0;
          winner = rh > lh ? rq : lq;
        }
      }
      const winAt = _questionTimestamp(winner);
      const delAt = qTombs[qid] || 0;
      if (!winner || (delAt > 0 && delAt >= winAt)) continue;
      if (delAt > 0) delete qTombs[qid];
      questions.push(winner);
    }
    questions.sort((a, b) => String(a.id).localeCompare(String(b.id)));

    // 7. logicTags（保序去重并集）
    const tagSet = new Set();
    const logicTags = [];
    for (const arr of [ls.logicTags, rs.logicTags]) {
      if (!Array.isArray(arr)) continue;
      for (const t of arr) {
        const s = String(t || '').trim();
        if (s && !tagSet.has(s)) { tagSet.add(s); logicTags.push(s); }
      }
    }

    return {
      notes,
      curation,
      ...(Object.keys(curationUpdatedAt).length ? { curationUpdatedAt } : {}),
      runs,
      triage,
      tombstones: { cases: caseTombs, questions: qTombs },
      questions,
      logicTags,
    };
  }

  function _traderAnnRichness(a) {
    if (!a || typeof a !== 'object') return 0;
    return (a.qbPriority ? 3 : 0) + (Array.isArray(a.sceneTags) ? a.sceneTags.length * 2 : 0)
      + (a.note ? 2 : 0) + (a.rating ? 1 : 0)
      + (Array.isArray(a.entryTags) ? a.entryTags.length : 0)
      + (Array.isArray(a.exitTags) ? a.exitTags.length : 0)
      + (a.primaryTf ? 1 : 0);
  }

  function mergeTraderAnnotations(localData, remoteData) {
    const lAnn = (localData?.annotations && typeof localData.annotations === 'object') ? localData.annotations : {};
    const rAnn = (remoteData?.annotations && typeof remoteData.annotations === 'object') ? remoteData.annotations : {};
    const annotations = {};
    const ids = [...new Set([...Object.keys(lAnn), ...Object.keys(rAnn)])].sort();
    for (const id of ids) {
      const la = lAnn[id], ra = rAnn[id];
      if (!la) { annotations[id] = { ...ra, id }; continue; }
      if (!ra) { annotations[id] = { ...la, id }; continue; }
      const lt = Number(la.updatedAt) || 0;
      const rt = Number(ra.updatedAt) || 0;
      if (rt > lt) annotations[id] = { ...ra, id };
      else if (lt > rt) annotations[id] = { ...la, id };
      else annotations[id] = _traderAnnRichness(ra) > _traderAnnRichness(la) ? { ...ra, id } : { ...la, id };
    }
    const tagSet = new Set();
    const customEntryTags = [];
    for (const arr of [localData?.customEntryTags, remoteData?.customEntryTags]) {
      if (!Array.isArray(arr)) continue;
      for (const t of arr) {
        const s = String(t || '').trim();
        if (s && !tagSet.has(s)) { tagSet.add(s); customEntryTags.push(s); }
      }
    }
    return { schema: 'trader-ann/1', annotations, customEntryTags };
  }

  // 非破坏性标签目录合并：以较新目录为基础，保留双方新增自定义标签并尊重 deletedIds 墓碑
  function mergeTagsCatalog(localBox, remoteBox) {
    const lt = Math.max(Number(localBox?.updatedAt) || 0, Number(localBox?.value?.updatedAt) || 0);
    const rt = Math.max(Number(remoteBox?.updatedAt) || 0, Number(remoteBox?.value?.updatedAt) || 0);
    const lv = (localBox?.value && typeof localBox.value === 'object' && Array.isArray(localBox.value.items)) ? localBox.value : null;
    const rv = (remoteBox?.value && typeof remoteBox.value === 'object' && Array.isArray(remoteBox.value.items)) ? remoteBox.value : null;
    if (!lv && !rv) return { updatedAt: Math.max(lt, rt), value: null, from: 'local' };
    if (!lv) return { updatedAt: rt, value: rv, from: 'remote' };
    if (!rv) return { updatedAt: lt, value: lv, from: 'local' };

    const remoteNewer = rt > lt || (rt === lt && rv.items.length > lv.items.length);
    const primary = remoteNewer ? rv : lv;
    const secondary = remoteNewer ? lv : rv;

    const deletedIds = {};
    for (const src of [lv.deletedIds, rv.deletedIds]) {
      if (!src || typeof src !== 'object') continue;
      for (const [id, ts] of Object.entries(src)) {
        const n = Number(ts);
        if (Number.isFinite(n) && n > (deletedIds[id] || 0)) deletedIds[id] = n;
      }
    }
    const removedSet = new Set(Array.isArray(primary.removedBuiltins) ? primary.removedBuiltins : []);
    const mergedItems = [];
    const seenIds = new Set();
    for (const it of primary.items) {
      if (!it || !it.id) continue;
      const itTs = Number(it.updatedAt || it.createdAt || 0);
      if (!it.builtin && (deletedIds[it.id] || 0) > itTs) continue;
      mergedItems.push(it);
      seenIds.add(it.id);
    }
    for (const it of secondary.items) {
      if (!it || !it.id || seenIds.has(it.id)) continue;
      if (it.builtin && removedSet.has(it.id)) continue;
      if (!it.builtin) {
        const itTs = Number(it.updatedAt || it.createdAt || 0);
        if ((deletedIds[it.id] || 0) >= itTs && (deletedIds[it.id] || 0) > 0) continue;
        mergedItems.push(it);
        seenIds.add(it.id);
      }
    }
    const maxAt = Math.max(lt, rt);
    const value = {
      ...primary,
      updatedAt: maxAt,
      items: mergedItems,
      removedBuiltins: [...removedSet],
      ...(Object.keys(deletedIds).length ? { deletedIds } : {}),
    };
    return { updatedAt: maxAt, value, from: remoteNewer ? 'remote' : 'local' };
  }

  function _hasQBankStateData(st) {
    if (!st || typeof st !== 'object') return false;
    return (st.notes && Object.keys(st.notes).length > 0)
      || (st.curation && Object.keys(st.curation).length > 0)
      || (st.curationUpdatedAt && Object.keys(st.curationUpdatedAt).length > 0)
      || (st.triage && Object.keys(st.triage).length > 0)
      || (Array.isArray(st.logicTags) && st.logicTags.length > 0)
      || (Array.isArray(st.questions) && st.questions.length > 0)
      || (Array.isArray(st.runs) && st.runs.length > 0)
      || (st.tombstones?.cases && Object.keys(st.tombstones.cases).length > 0)
      || (st.tombstones?.questions && Object.keys(st.tombstones.questions).length > 0);
  }

  function _hasTraderData(td) {
    if (!td || typeof td !== 'object') return false;
    return (td.annotations && Object.keys(td.annotations).length > 0)
      || (Array.isArray(td.customEntryTags) && td.customEntryTags.length > 0);
  }

  // 双向合并：返回 { manifest, bucketFiles, toWriteLocal, toDeleteLocal, localPrefsUpdates, qbankMerged, traderMerged, patchFiles, stats }
  function merge(local, remote, now = Date.now()) {
    const localMap = new Map();
    for (const s of (local?.sessions || [])) {
      if (isSyncableSession(s)) localMap.set(s.id, packSession(s));
    }
    const remoteMap = new Map();
    for (const s of (remote?.sessions || [])) {
      if (isSyncableSession(s)) remoteMap.set(s.id, packSession(s));
    }

    const rawTombs = {};
    for (const [k, v] of Object.entries(local?.tombstones || {})) {
      if (Number.isFinite(v) && v > 0) rawTombs[String(k)] = v;
    }
    for (const [k, v] of Object.entries(remote?.tombstones || {})) {
      if (Number.isFinite(v) && v > (rawTombs[String(k)] || 0)) rawTombs[String(k)] = v;
    }
    const tombstones = pruneTombstones(rawTombs, now);

    const allIds = new Set([...localMap.keys(), ...remoteMap.keys()]);
    const mergedSessions = [];
    const toWriteLocal = [];
    const toDeleteLocal = [];
    let pulledCount = 0;
    let pushedCount = 0;

    for (const id of allIds) {
      const key = String(id);
      const delAt = tombstones[key] || 0;
      const ls = localMap.get(id) || null;
      const rs = remoteMap.get(id) || null;
      const { merged: winner } = mergeSessionPair(ls, rs);
      const winAt = winner ? (winner.savedAt || 0) : 0;

      if (!winner || delAt >= winAt) {
        if (ls) toDeleteLocal.push(id);
        continue;
      }
      // 存在比删除标记更新的会话（例如用户点击了「撤销清零」），清除墓碑
      if (delAt > 0) delete tombstones[key];
      mergedSessions.push(winner);

      const winJson = JSON.stringify(winner);
      const diffLocal = !ls || winJson !== JSON.stringify(ls);
      const diffRemote = !rs || winJson !== JSON.stringify(rs);
      if (diffLocal) {
        toWriteLocal.push(winner);
        pulledCount++;
      }
      if (diffRemote) {
        pushedCount++;
      }
    }

    const recent = mergeRecent(local?.recent, remote?.recent);
    const tplRes = mergeLwwValue(
      { updatedAt: local?.templates?.updatedAt || 0, value: Array.isArray(local?.templates?.items) ? local.templates.items : [] },
      { updatedAt: remote?.templates?.updatedAt || 0, value: Array.isArray(remote?.templates?.items) ? remote.templates.items : [] },
      v => Array.isArray(v) && v.length > 0,
    );
    const sizingRes = mergeLwwValue(
      { updatedAt: local?.sizing?.updatedAt || 0, value: local?.sizing?.value || null },
      { updatedAt: remote?.sizing?.updatedAt || 0, value: remote?.sizing?.value || null },
      v => !!(v && typeof v === 'object' && (v.leverage >= 1 || v.expect)),
    );
    const hasLocalTags = !!(local?.tags && (local.tags.updatedAt > 0 || (local.tags.value && Array.isArray(local.tags.value.items))));
    const hasRemoteTags = !!(remote?.tags && (remote.tags.updatedAt > 0 || (remote.tags.value && Array.isArray(remote.tags.value.items))));
    const tagsRes = mergeTagsCatalog(
      { updatedAt: local?.tags?.updatedAt || 0, value: local?.tags?.value || null },
      { updatedAt: remote?.tags?.updatedAt || 0, value: remote?.tags?.value || null },
    );
    const goalsHasData = v => !!(v && typeof v === 'object' && (typeof v.focusSym === 'string' || Number.isFinite(Number(v.sessions))));
    const hasLocalGoals = !!(local?.goals && ((local.goals.updatedAt || 0) > 0 || goalsHasData(local.goals.value)));
    const hasRemoteGoals = !!(remote?.goals && ((remote.goals.updatedAt || 0) > 0 || goalsHasData(remote.goals.value)));
    const goalsRes = mergeLwwValue(
      { updatedAt: local?.goals?.updatedAt || 0, value: local?.goals?.value || null },
      { updatedAt: remote?.goals?.updatedAt || 0, value: remote?.goals?.value || null },
      goalsHasData,
    );
    const covHasData = v => !!(v && typeof v === 'object' && ((v.passes && Object.keys(v.passes).length > 0) || (v.deleted && Object.keys(v.deleted).length > 0)));
    const hasLocalCov = covHasData(local?.coverage?.value) || (local?.coverage?.updatedAt || 0) > 0;
    const hasRemoteCov = covHasData(remote?.coverage?.value) || (remote?.coverage?.updatedAt || 0) > 0;
    let mergedCov = null;
    if (hasLocalCov || hasRemoteCov || remote?.manifest?.coverage) {
      if (root.CoverageCore && typeof root.CoverageCore.mergeCoverageStores === 'function') {
        mergedCov = root.CoverageCore.mergeCoverageStores(local?.coverage?.value, remote?.coverage?.value, now);
      } else {
        // 无 CoverageCore 时的同构兜底并集合并
        const dl = {};
        for (const srcD of [local?.coverage?.value?.deleted, remote?.coverage?.value?.deleted]) {
          for (const [id, ts] of Object.entries(srcD || {})) {
            if (Number.isFinite(ts) && ts > (dl[id] || 0)) dl[id] = ts;
          }
        }
        const ps = {};
        const lP = local?.coverage?.value?.passes || {};
        const rP = remote?.coverage?.value?.passes || {};
        let maxU = Math.max(local?.coverage?.value?.updatedAt || 0, remote?.coverage?.value?.updatedAt || 0);
        for (const k of new Set([...Object.keys(lP), ...Object.keys(rP)])) {
          const byId = new Map();
          for (const arr of [lP[k] || [], rP[k] || []]) {
            for (const p of arr) {
              if (!p || !p.id || (dl[p.id] || 0) >= (p.u || 0)) continue;
              const prev = byId.get(p.id);
              byId.set(p.id, prev ? {
                id: p.id, s: Math.min(prev.s, p.s), e: Math.max(prev.e, p.e),
                src: (p.u || 0) >= (prev.u || 0) ? p.src : prev.src,
                w: Math.max(prev.w || 1, p.w || 1), u: Math.max(prev.u || 0, p.u || 0),
              } : { ...p });
              if ((p.u || 0) > maxU) maxU = p.u || 0;
            }
          }
          const sorted = [...byId.values()].sort((a, b) => a.s - b.s || a.e - b.e);
          if (sorted.length) ps[k] = sorted;
        }
        mergedCov = { v: 1, updatedAt: maxU, passes: ps, deleted: dl };
      }
    }

    const localPrefsUpdates = {};
    if (JSON.stringify(recent.items) !== JSON.stringify(local?.recent?.items || [])) {
      localPrefsUpdates.recent = recent;
    }
    if (tplRes.from === 'remote' && JSON.stringify(tplRes.value) !== JSON.stringify(local?.templates?.items || [])) {
      localPrefsUpdates.templates = { updatedAt: tplRes.updatedAt, items: tplRes.value };
    }
    if (sizingRes.from === 'remote' && JSON.stringify(sizingRes.value) !== JSON.stringify(local?.sizing?.value || null)) {
      localPrefsUpdates.sizing = { updatedAt: sizingRes.updatedAt, value: sizingRes.value };
    }
    if ((hasLocalTags || hasRemoteTags) && tagsRes.value
      && JSON.stringify(tagsRes.value) !== JSON.stringify(local?.tags?.value || null)) {
      localPrefsUpdates.tags = { updatedAt: tagsRes.updatedAt, value: tagsRes.value };
    }
    if ((hasLocalGoals || hasRemoteGoals) && goalsRes.from === 'remote' && goalsRes.value
      && JSON.stringify(goalsRes.value) !== JSON.stringify(local?.goals?.value || null)) {
      localPrefsUpdates.goals = { updatedAt: goalsRes.updatedAt, value: goalsRes.value };
    }
    if (mergedCov && JSON.stringify(mergedCov) !== JSON.stringify(local?.coverage?.value || null)) {
      localPrefsUpdates.coverage = { updatedAt: mergedCov.updatedAt || now, value: mergedCov };
    }

    const { meta: bucketMeta, files: bucketFiles } = buildBuckets(mergedSessions);
    const remoteBucketMeta = remote?.manifest?.buckets || {};
    const patchFiles = {};

    for (const [b, content] of Object.entries(bucketFiles)) {
      const prevHash = remoteBucketMeta[b]?.hash;
      const prevRaw = remote?.bucketContents?.[b];
      if (prevHash !== bucketMeta[b].hash || (typeof prevRaw === 'string' && prevRaw !== content)) {
        patchFiles[bucketFileName(b)] = { content };
      }
    }
    const remoteContents = (remote?.bucketContents && typeof remote.bucketContents === 'object') ? remote.bucketContents : {};
    for (const b of Object.keys(remoteContents)) {
      if (!bucketMeta[b]) {
        patchFiles[bucketFileName(b)] = null; // 仅删除真实存在于远端 Gist 的已清空旧月度分片，避免 422
      }
    }

    // 额外轻分片：决策题库/实盘档案 (qbank_cases.json + qbank_state.json) 与 交易员标注 (trader_annotations.json)
    const remoteExtraMeta = remote?.manifest?.extraShards || {};
    const remoteExtraContents = (remote?.extraContents && typeof remote.extraContents === 'object') ? remote.extraContents : {};
    const extraShardsMeta = {};

    let qbankMerged = null;
    const hasQBank = (Array.isArray(local?.qbankCases) && local.qbankCases.length > 0)
      || (Array.isArray(remote?.qbankCases) && remote.qbankCases.length > 0)
      || _hasQBankStateData(local?.qbankState)
      || _hasQBankStateData(remote?.qbankState)
      || typeof remoteExtraContents[QBANK_CASES_FILE] === 'string'
      || typeof remoteExtraContents[QBANK_STATE_FILE] === 'string';
    if (hasQBank) {
      const mState = mergeQBankState(local?.qbankState, remote?.qbankState, now);
      const mCases = mergeQBankCases(
        local?.qbankCases,
        remote?.qbankCases,
        local?.qbankState?.tombstones?.cases,
        remote?.qbankState?.tombstones?.cases,
        now,
      );
      mState.tombstones.cases = mCases.tombstones;
      const casesJson = JSON.stringify(mCases.cases);
      const stateJson = JSON.stringify(mState);
      const casesHash = fnv1aHex(casesJson);
      const stateHash = fnv1aHex(stateJson);
      extraShardsMeta[QBANK_CASES_FILE] = { hash: casesHash, count: mCases.cases.length };
      extraShardsMeta[QBANK_STATE_FILE] = { hash: stateHash, count: mState.questions.length };
      if (remoteExtraMeta[QBANK_CASES_FILE]?.hash !== casesHash || remoteExtraContents[QBANK_CASES_FILE] !== casesJson) {
        patchFiles[QBANK_CASES_FILE] = { content: casesJson };
      }
      if (remoteExtraMeta[QBANK_STATE_FILE]?.hash !== stateHash || remoteExtraContents[QBANK_STATE_FILE] !== stateJson) {
        patchFiles[QBANK_STATE_FILE] = { content: stateJson };
      }
      const localSlimSorted = (Array.isArray(local?.qbankCases) ? local.qbankCases : [])
        .map(stripHeavyCase).filter(Boolean).sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const localStateNorm = mergeQBankState(local?.qbankState, null, now);
      const changedLocal = (casesJson !== JSON.stringify(localSlimSorted)) || (stateJson !== JSON.stringify(localStateNorm));
      qbankMerged = { cases: mCases.cases, state: mState, changedLocal };
    }

    let traderMerged = null;
    const hasTrader = _hasTraderData(local?.traderAnnotations)
      || _hasTraderData(remote?.traderAnnotations)
      || typeof remoteExtraContents[TRADER_ANN_FILE] === 'string';
    if (hasTrader) {
      const mTrader = mergeTraderAnnotations(local?.traderAnnotations, remote?.traderAnnotations);
      const trJson = JSON.stringify(mTrader);
      const trHash = fnv1aHex(trJson);
      extraShardsMeta[TRADER_ANN_FILE] = { hash: trHash, count: Object.keys(mTrader.annotations).length };
      if (remoteExtraMeta[TRADER_ANN_FILE]?.hash !== trHash || remoteExtraContents[TRADER_ANN_FILE] !== trJson) {
        patchFiles[TRADER_ANN_FILE] = { content: trJson };
      }
      const localTrNorm = mergeTraderAnnotations(local?.traderAnnotations, null);
      traderMerged = { ...mTrader, changedLocal: trJson !== JSON.stringify(localTrNorm) };
    }

    const hasExtraShards = Object.keys(extraShardsMeta).length > 0 || Object.keys(remoteExtraMeta).length > 0;
    const manifestCore = {
      format: FORMAT,
      schema: SCHEMA,
      buckets: bucketMeta,
      tombstones,
      recent,
      templates: { updatedAt: tplRes.updatedAt, items: tplRes.value },
      sizing: { updatedAt: sizingRes.updatedAt, value: sizingRes.value },
      ...((hasLocalTags || hasRemoteTags || remote?.manifest?.tags)
        ? { tags: { updatedAt: tagsRes.updatedAt, value: tagsRes.value } }
        : {}),
      ...((hasLocalGoals || hasRemoteGoals || remote?.manifest?.goals)
        ? { goals: { updatedAt: goalsRes.updatedAt, value: goalsRes.value } }
        : {}),
      ...(mergedCov
        ? { coverage: { updatedAt: mergedCov.updatedAt || 0, value: mergedCov } }
        : {}),
      ...(hasExtraShards ? { extraShards: extraShardsMeta } : {}),
    };
    const prevManifestCore = remote?.manifest ? {
      format: remote.manifest.format,
      schema: remote.manifest.schema,
      buckets: remote.manifest.buckets || {},
      tombstones: remote.manifest.tombstones || {},
      recent: remote.manifest.recent || { updatedAt: 0, items: [] },
      templates: remote.manifest.templates || { updatedAt: 0, items: [] },
      sizing: remote.manifest.sizing || { updatedAt: 0, value: null },
      ...((hasLocalTags || hasRemoteTags || remote.manifest.tags)
        ? { tags: remote.manifest.tags || { updatedAt: 0, value: null } }
        : {}),
      ...((hasLocalGoals || hasRemoteGoals || remote.manifest.goals)
        ? { goals: remote.manifest.goals || { updatedAt: 0, value: null } }
        : {}),
      ...(mergedCov
        ? { coverage: remote.manifest.coverage || { updatedAt: 0, value: null } }
        : {}),
      ...(hasExtraShards ? { extraShards: remote.manifest.extraShards || {} } : {}),
    } : null;

    const manifestChanged = !prevManifestCore
      || JSON.stringify(manifestCore) !== JSON.stringify(prevManifestCore)
      || Object.keys(patchFiles).length > 0;

    const manifest = {
      ...manifestCore,
      updatedAt: manifestChanged ? now : (remote?.manifest?.updatedAt || now),
      deviceId: local?.deviceId || remote?.manifest?.deviceId || '',
    };
    if (manifestChanged) {
      patchFiles[MANIFEST_FILE] = { content: JSON.stringify(manifest) };
    }

    return {
      manifest,
      bucketFiles,
      tombstones,
      toWriteLocal,
      toDeleteLocal,
      localPrefsUpdates,
      qbankMerged,
      traderMerged,
      patchFiles,
      needsPush: Object.keys(patchFiles).length > 0,
      stats: {
        total: mergedSessions.length,
        pulled: pulledCount,
        pushed: pushedCount,
        deletedLocal: toDeleteLocal.length,
        bucketsChanged: Object.keys(patchFiles).filter(k => k !== MANIFEST_FILE).length,
        qbankCases: qbankMerged ? qbankMerged.cases.length : 0,
        qbankQuestions: qbankMerged ? qbankMerged.state.questions.length : 0,
        traderAnnotations: traderMerged ? Object.keys(traderMerged.annotations).length : 0,
      },
    };
  }

  function toBase64Url(str) {
    let b64;
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      b64 = Buffer.from(str, 'utf8').toString('base64');
    } else {
      const bytes = new TextEncoder().encode(str);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      b64 = btoa(bin);
    }
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(b64u) {
    const pad = b64u.length % 4 === 0 ? '' : '='.repeat(4 - (b64u.length % 4));
    const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/') + pad;
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      return Buffer.from(b64, 'base64').toString('utf8');
    }
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function encodePairingCode(token, gistId) {
    const t = String(token || '').trim();
    const g = String(gistId || '').trim();
    if (!t || !g) throw new Error('缺少 Token 或 Gist ID');
    return PAIR_PREFIX + toBase64Url(JSON.stringify({ v: 1, t, g }));
  }

  function parseCredentialInput(raw) {
    const s = String(raw || '').trim();
    if (!s) throw new Error('请输入 GitHub Token 或配对码');
    if (s.startsWith(PAIR_PREFIX)) {
      let obj;
      try {
        obj = JSON.parse(fromBase64Url(s.slice(PAIR_PREFIX.length)));
      } catch {
        throw new Error('配对码格式无效，请完整复制后重试');
      }
      const token = String(obj?.t || '').trim();
      const gistId = String(obj?.g || '').trim();
      if (!token || !gistId || !/^[0-9a-fA-F]{16,64}$/.test(gistId)) {
        throw new Error('配对码内容不完整或已损坏');
      }
      if (/[^\x21-\x7E]/.test(token)) {
        throw new Error('Token 包含无效空白或隐藏字符，请重新粘贴');
      }
      return { token, gistId, fromPairing: true };
    }
    if (/[^\x21-\x7E]/.test(s)) {
      throw new Error('Token 包含无效空白或隐藏字符，请重新粘贴');
    }
    if (s.length < 20) {
      throw new Error('Token 格式不正确（应为 GitHub PAT 或 CLSYNC1: 开头的配对码）');
    }
    return { token: s, gistId: null, fromPairing: false };
  }

  const api = {
    FORMAT, SCHEMA, GIST_MARKER, GIST_DESC, MANIFEST_FILE,
    QBANK_CASES_FILE, QBANK_STATE_FILE, TRADER_ANN_FILE, PAIR_PREFIX,
    fnv1aHex, bucketOf, bucketFileName, isSyncableSession, packSession,
    mergeSessionPair, mergeTagsCatalog,
    stripHeavyCase, mergeQBankCases, mergeQBankState, mergeTraderAnnotations,
    merge, encodePairingCode, parseCredentialInput,
  };

  root.PracticeSyncCore = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
