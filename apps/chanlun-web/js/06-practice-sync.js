// js/06-practice-sync.js — 基于 GitHub Private Gist 的纯前端多设备练习数据同步
// Token 仅存于当前浏览器 localStorage，仅直连 https://api.github.com，永不写入 Gist 或外泄。
(function () {
  'use strict';

  const API_BASE = 'https://api.github.com';
  const CFG_KEY = 'chanlun.gist.sync.v1';
  const RECENT_KEY = 'chan_trainer_recent_v1';
  const TPL_KEY = 'chanlun.quick.templates.v1';
  const SIZE_KEY = 'chanlun.journal.sizing.v1';
  const GOALS_KEY = 'mr_practice_goals_v1';
  const TOKEN_CREATE_URL = 'https://github.com/settings/tokens/new?scopes=gist&description=chanlun-practice-sync';

  const Core = () => window.PracticeSyncCore;
  const esc = s => window.MarketShared.esc(s);

  function genDeviceId() {
    return 'dev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function loadCfg() {
    try {
      const raw = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        return {
          token: String(raw.token || ''),
          gistId: String(raw.gistId || ''),
          htmlUrl: String(raw.htmlUrl || ''),
          lastSyncAt: Number(raw.lastSyncAt) || 0,
          lastEtag: String(raw.lastEtag || ''),
          dirty: !!raw.dirty,
          deviceId: String(raw.deviceId || genDeviceId()),
          tombstones: (raw.tombstones && typeof raw.tombstones === 'object') ? { ...raw.tombstones } : {},
          prefsUpdatedAt: {
            recent: Number(raw.prefsUpdatedAt?.recent) || 0,
            templates: Number(raw.prefsUpdatedAt?.templates) || 0,
            sizing: Number(raw.prefsUpdatedAt?.sizing) || 0,
            tags: Number(raw.prefsUpdatedAt?.tags) || 0,
            coverage: Number(raw.prefsUpdatedAt?.coverage) || 0,
            goals: Number(raw.prefsUpdatedAt?.goals) || 0,
            qbank: Number(raw.prefsUpdatedAt?.qbank) || 0,
            trader: Number(raw.prefsUpdatedAt?.trader) || 0,
          },
        };
      }
    } catch {}
    return {
      token: '', gistId: '', htmlUrl: '', lastSyncAt: 0, lastEtag: '',
      dirty: false, deviceId: genDeviceId(), tombstones: {},
      prefsUpdatedAt: { recent: 0, templates: 0, sizing: 0, tags: 0, coverage: 0, goals: 0, qbank: 0, trader: 0 },
    };
  }

  let cfg = loadCfg();
  let panelOpen = false;
  let showSecret = false;
  let status = cfg.token && cfg.gistId ? (cfg.dirty ? 'dirty' : 'ok') : 'idle'; // idle | syncing | ok | dirty | error
  let statusMsg = '';
  let lastStats = null;
  let syncInFlight = null;
  let syncPending = false;
  let debounceTimer = null;
  let initialized = false;
  let mutationSeq = 0;
  const LOCK_KEY = 'chanlun.gist.sync.lock.v1';

  function mergeCfgMaps(dst, src) {
    const out = { ...(dst || {}) };
    if (src && typeof src === 'object') {
      for (const [k, v] of Object.entries(src)) {
        const ts = Number(v) || 0;
        if (ts > (Number(out[k]) || 0)) out[k] = ts;
      }
    }
    return out;
  }

  function saveCfg(opts = {}) {
    try {
      if (!opts.replaceAuth) {
        const diskRaw = localStorage.getItem(CFG_KEY);
        if (diskRaw) {
          const disk = JSON.parse(diskRaw);
          if (disk && typeof disk === 'object' && disk.token === cfg.token && disk.gistId === cfg.gistId) {
            cfg.prefsUpdatedAt = mergeCfgMaps(cfg.prefsUpdatedAt, disk.prefsUpdatedAt);
            if (!opts.clearedTombstoneKey) {
              cfg.tombstones = mergeCfgMaps(cfg.tombstones, disk.tombstones);
            } else {
              const mergedTb = mergeCfgMaps(cfg.tombstones, disk.tombstones);
              delete mergedTb[opts.clearedTombstoneKey];
              cfg.tombstones = mergedTb;
            }
          }
        }
      }
      localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    } catch {}
  }

  async function withCrossTabSyncLock(fn) {
    if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
      let ran = false;
      const out = await navigator.locks.request('chanlun-practice-sync', { ifAvailable: true }, async lock => {
        if (!lock) return { locked: true };
        ran = true;
        return await fn();
      });
      return ran ? out : { locked: true };
    }
    const now = Date.now();
    const myLease = `${cfg.deviceId}:${now}:${Math.random().toString(36).slice(2, 6)}`;
    try {
      const existing = JSON.parse(localStorage.getItem(LOCK_KEY) || 'null');
      if (existing && existing.exp > now && existing.owner !== myLease) {
        return { locked: true };
      }
      localStorage.setItem(LOCK_KEY, JSON.stringify({ owner: myLease, exp: now + 45_000 }));
    } catch {}
    try {
      return await fn();
    } finally {
      try {
        const cur = JSON.parse(localStorage.getItem(LOCK_KEY) || 'null');
        if (cur && cur.owner === myLease) localStorage.removeItem(LOCK_KEY);
      } catch {}
    }
  }

  function isConnected() {
    return !!(cfg.token && cfg.gistId);
  }

  function readJsonLS(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key) || 'null');
      return v == null ? fallback : v;
    } catch { return fallback; }
  }

  function fmtRelTime(ts) {
    if (!ts) return '尚未同步';
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 20) return '刚刚';
    if (diff < 60) return `${diff}秒前`;
    if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
    const d = new Date(ts);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function _safePathForLog(pathname) {
    try {
      if (pathname.startsWith('https://')) {
        const u = new URL(pathname);
        return u.host + u.pathname;
      }
    } catch {}
    return String(pathname || '').split('?')[0];
  }

  function _summarizeGhErrors(j) {
    if (!j || typeof j !== 'object') return '';
    const parts = [];
    if (typeof j.message === 'string' && j.message.trim()) parts.push(j.message.trim());
    if (Array.isArray(j.errors) && j.errors.length) {
      const errs = j.errors.slice(0, 3).map(e => {
        if (typeof e === 'string') return e;
        if (!e || typeof e !== 'object') return '';
        return [e.resource, e.field, e.code, e.message].filter(Boolean).join(':');
      }).filter(Boolean);
      if (errs.length) parts.push(errs.join('; '));
    }
    return parts.join(' — ').slice(0, 180);
  }

  function friendlyHttpError(code, { detail = '', rateLimited = false, stageDesc = '云同步请求' } = {}) {
    const suffix = detail ? `（${detail}）` : '';
    if (code === 401) return `Token 无效或已过期，请重新粘贴${suffix}`;
    if (code === 403) {
      if (rateLimited || /rate limit/i.test(detail)) {
        return `触发 GitHub 限流，请稍后再试${suffix}`;
      }
      return `权限不足（Classic Token 需勾 gist；Fine-grained Token 需授 Gists 读写权限）${suffix}`;
    }
    if (code === 404) return `未找到云端 Gist（可能已在 GitHub 删除）${suffix}`;
    if (code === 422) return `Gist 写入被拒绝${suffix || '（请检查分片内容或稍后重试）'}`;
    return `${stageDesc}失败 (HTTP ${code}${detail ? '：' + detail : ''})`;
  }

  async function ghFetch(pathname, { method = 'GET', token, body, etag, stage } = {}) {
    const tokStr = String(token ?? '');
    if (!tokStr || /[^\x21-\x7E]/.test(tokStr)) {
      throw new Error('Token 包含无效空白或隐藏字符，请重新粘贴');
    }
    const payloadStr = body !== undefined ? JSON.stringify(body) : undefined;
    const payloadKb = payloadStr ? Math.max(1, Math.round(payloadStr.length / 1024)) : 0;
    const baseStage = stage || (method === 'PATCH' ? '上传云端分片' : method === 'POST' ? '创建私密 Gist' : '读取云端 Gist');
    const stageDesc = payloadKb ? `${baseStage} (${payloadKb} KB)` : baseStage;

    const headers = {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${tokStr}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (payloadStr !== undefined) headers['Content-Type'] = 'application/json';
    if (etag) headers['If-None-Match'] = etag;
    const url = pathname.startsWith('https://') ? pathname : `${API_BASE}${pathname}`;
    const safePath = _safePathForLog(pathname);
    let resp;
    try {
      resp = await fetch(url, {
        method,
        headers,
        body: payloadStr,
        cache: 'no-store',
      });
    } catch (err) {
      console.warn('[PracticeSync]', { stage: stageDesc, method, path: safePath, err });
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (offline) throw new Error(`${stageDesc}失败：当前离线，数据已保存在本机`);
      const reason = err?.message ? `（${String(err.message).slice(0, 80)}）` : '';
      throw new Error(`${stageDesc}失败：网络中断或被跨域/代理/扩展拦截${reason}，数据已保存在本机`);
    }
    if (resp.status === 304) return { notModified: true, etag: resp.headers.get('etag') || etag };
    if (!resp.ok) {
      let detail = '';
      try { detail = _summarizeGhErrors(await resp.json()); } catch {}
      const rateLimited = resp.headers?.get?.('x-ratelimit-remaining') === '0';
      console.warn('[PracticeSync]', { stage: stageDesc, method, path: safePath, status: resp.status, detail });
      const err = new Error(friendlyHttpError(resp.status, { detail, rateLimited, stageDesc }));
      err.status = resp.status;
      throw err;
    }
    const isJson = (resp.headers.get('content-type') || '').includes('json');
    const data = isJson ? await resp.json() : await resp.text();
    return { notModified: false, data, etag: resp.headers.get('etag') || '' };
  }

  async function readGistFileText(file, _token, fname) {
    if (!file) return '';
    if (!file.truncated && typeof file.content === 'string') return file.content;
    const label = fname || file.filename || '分片';
    if (typeof file.raw_url === 'string' && file.raw_url.startsWith('https://gist.githubusercontent.com/')) {
      // 严禁向 gist.githubusercontent.com 发送 Authorization/X-GitHub-Api-Version/Accept 或 cache:'no-store'：
      // 该域名拒绝带自定义头的 OPTIONS 预检（HTTP 403），而 raw_url 自带不可变 commit SHA，使用纯简单 GET 即可零预检直达。
      let resp;
      try {
        resp = await fetch(file.raw_url, {
          method: 'GET',
          mode: 'cors',
          credentials: 'omit',
        });
      } catch (err) {
        console.warn('[PracticeSync]', { stage: '读取大文件分片', method: 'GET', file: label, err });
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        const why = offline
          ? '当前离线'
          : `网络中断或被跨域/代理/扩展拦截${err?.message ? `（${String(err.message).slice(0, 80)}）` : ''}`;
        throw new Error(`读取大文件分片（${label}）失败：${why}，数据已保存在本机`);
      }
      if (!resp.ok) {
        console.warn('[PracticeSync]', { stage: '读取大文件分片', method: 'GET', file: label, status: resp.status });
        const err = new Error(`读取大文件分片（${label}）失败 (HTTP ${resp.status})`);
        err.status = resp.status;
        throw err;
      }
      return await resp.text();
    }
    if (file.truncated) {
      throw new Error(`读取大文件分片（${label}）失败：云端文件已截断且缺少合法 raw_url`);
    }
    return typeof file.content === 'string' ? file.content : '';
  }

  // 轻量直读/直写 IndexedDB 兜底（即使 feat-qbank / feat-trader 尚未懒加载也能完整同步）
  function _readIdbAllDirect(dbName, storeName) {
    if (typeof indexedDB === 'undefined') return Promise.resolve([]);
    return new Promise(resolve => {
      try {
        const req = indexedDB.open(dbName);
        req.onupgradeneeded = () => { try { req.transaction?.abort?.(); } catch {} };
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) { try { db.close(); } catch {} return resolve([]); }
          try {
            const tx = db.transaction(storeName, 'readonly');
            const g = tx.objectStore(storeName).getAll();
            g.onsuccess = () => { const r = Array.isArray(g.result) ? g.result : []; try { db.close(); } catch {} resolve(r); };
            g.onerror = () => { try { db.close(); } catch {} resolve([]); };
          } catch { try { db.close(); } catch {} resolve([]); }
        };
        req.onerror = () => resolve([]);
      } catch { resolve([]); }
    });
  }

  async function _collectQBankDirect() {
    const c = Core();
    const rawCases = await _readIdbAllDirect('chan_holding_library', 'cases');
    const slimCases = rawCases.map(x => c.stripHeavyCase(x)).filter(Boolean);
    const prog = readJsonLS('chan.holding.progress.v1', {}) || {};
    const qs = readJsonLS('chan.qbank.questions.v1', []);
    const lt = readJsonLS('chan.qbank.logicTags.v1', []);
    return {
      cases: slimCases,
      state: {
        notes: prog.notes && typeof prog.notes === 'object' ? prog.notes : {},
        curation: prog.curation && typeof prog.curation === 'object' ? prog.curation : {},
        curationUpdatedAt: prog.curationUpdatedAt && typeof prog.curationUpdatedAt === 'object' ? prog.curationUpdatedAt : {},
        runs: Array.isArray(prog.runs) ? prog.runs : [],
        triage: prog.triage && typeof prog.triage === 'object' ? prog.triage : {},
        tombstones: {
          cases: prog.tombstones?.cases && typeof prog.tombstones.cases === 'object' ? prog.tombstones.cases : {},
          questions: prog.tombstones?.questions && typeof prog.tombstones.questions === 'object' ? prog.tombstones.questions : {},
        },
        questions: Array.isArray(qs) ? qs : [],
        logicTags: Array.isArray(lt) ? lt : [],
      },
    };
  }

  async function _applyQBankDirect(merged) {
    if (!merged || typeof merged !== 'object') return;
    const MS = window.MarketShared;
    if (Array.isArray(merged.cases) && MS?.createIdbKv) {
      const existing = await _readIdbAllDirect('chan_holding_library', 'cases');
      const byId = new Map(existing.filter(x => x && x.id).map(x => [x.id, x]));
      const toPut = merged.cases.map(raw => {
        const loc = byId.get(raw.id);
        if (loc && (loc.bars?.length || loc.minutes?.length) && !(raw.bars?.length || raw.minutes?.length)) {
          return { ...raw, bars: loc.bars, minutes: loc.minutes, barsStatus: loc.barsStatus || 'ready', dataSource: loc.dataSource || raw.dataSource };
        }
        return raw;
      });
      const kv = MS.createIdbKv('chan_holding_library', 1, [{ name: 'cases', keyPath: 'id' }]);
      if (toPut.length) await kv.putMany('cases', toPut).catch(() => {});
      const keepSet = new Set(merged.cases.map(x => x.id));
      const caseTb = merged.state?.tombstones?.cases || {};
      for (const id of byId.keys()) {
        if (!keepSet.has(id) && caseTb[id]) await kv.del('cases', id).catch(() => {});
      }
    }
    if (merged.state && typeof merged.state === 'object') {
      const st = merged.state;
      try {
        localStorage.setItem('chan.holding.progress.v1', JSON.stringify({
          notes: st.notes || {},
          runs: Array.isArray(st.runs) ? st.runs : [],
          curation: st.curation || {},
          curationUpdatedAt: st.curationUpdatedAt || {},
          triage: st.triage || {},
          tombstones: st.tombstones || { cases: {}, questions: {} },
        }));
      } catch {}
      try { localStorage.setItem('chan.qbank.questions.v1', JSON.stringify(Array.isArray(st.questions) ? st.questions : [])); } catch {}
      try { localStorage.setItem('chan.qbank.logicTags.v1', JSON.stringify(Array.isArray(st.logicTags) ? st.logicTags : [])); } catch {}
    }
    try { window.dispatchEvent(new CustomEvent('chanlun:qbank-changed')); } catch {}
  }

  async function _collectTraderDirect() {
    const anns = { ...(readJsonLS('chan.trader_replay.annotations.v1', {}) || {}) };
    const idbRows = await _readIdbAllDirect('chan_trader_replay_db_v1', 'annotations');
    for (const r of idbRows) {
      if (r && r.id) {
        const cur = anns[r.id];
        if (!cur || (Number(r.updatedAt) || 0) >= (Number(cur.updatedAt) || 0)) anns[r.id] = r;
      }
    }
    const customEntryTags = readJsonLS('chan.trader_replay.custom_tags.v1', []);
    return { schema: 'trader-ann/1', annotations: anns, customEntryTags: Array.isArray(customEntryTags) ? customEntryTags : [] };
  }

  async function _applyTraderDirect(merged) {
    if (!merged || typeof merged !== 'object') return;
    if (merged.annotations && typeof merged.annotations === 'object') {
      try { localStorage.setItem('chan.trader_replay.annotations.v1', JSON.stringify(merged.annotations)); } catch {}
      const MS = window.MarketShared;
      const rows = Object.entries(merged.annotations).map(([k, v]) => ({ ...v, id: k }));
      if (rows.length && MS?.createIdbKv) {
        try {
          const kv = MS.createIdbKv('chan_trader_replay_db_v1', 1, [
            { name: 'klines', keyPath: 'key' },
            { name: 'datasets', keyPath: 'id' },
            { name: 'annotations', keyPath: 'id' },
          ]);
          await kv.putMany('annotations', rows).catch(() => {});
        } catch {}
      }
    }
    if (Array.isArray(merged.customEntryTags)) {
      try { localStorage.setItem('chan.trader_replay.custom_tags.v1', JSON.stringify(merged.customEntryTags)); } catch {}
    }
  }

  function parseRemoteJsonStrict(text, fname, expectType) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return null;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`云端分片 ${fname} 损坏或下载不完整，已中止同步以保护远端数据`);
    }
    const okType = expectType === 'array'
      ? Array.isArray(parsed)
      : (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed));
    if (!okType) {
      throw new Error(`云端分片 ${fname} 结构异常，已中止同步以保护远端数据`);
    }
    return parsed;
  }

  async function parseRemoteGist(gist, token) {
    const c = Core();
    const files = gist?.files || {};
    let manifest = null;
    if (files[c.MANIFEST_FILE]) {
      const mText = await readGistFileText(files[c.MANIFEST_FILE], token, c.MANIFEST_FILE);
      manifest = parseRemoteJsonStrict(mText, c.MANIFEST_FILE, 'object');
    }
    const bucketNames = new Set(Object.keys(manifest?.buckets || {}));
    for (const fname of Object.keys(files)) {
      const m = /^sessions_(.+)\.json$/.exec(fname);
      if (m) bucketNames.add(m[1].replace(/_/g, '-'));
    }
    const sessions = [];
    const bucketContents = {};
    for (const b of bucketNames) {
      const fname = c.bucketFileName(b);
      const f = files[fname];
      if (!f) continue;
      const text = await readGistFileText(f, token, fname);
      bucketContents[b] = text;
      const arr = parseRemoteJsonStrict(text, fname, 'array');
      if (arr) sessions.push(...arr);
    }
    const extraContents = {};
    let qbankCases = null, qbankState = null, traderAnnotations = null;
    if (files[c.QBANK_CASES_FILE]) {
      const txt = await readGistFileText(files[c.QBANK_CASES_FILE], token, c.QBANK_CASES_FILE);
      extraContents[c.QBANK_CASES_FILE] = txt;
      qbankCases = parseRemoteJsonStrict(txt, c.QBANK_CASES_FILE, 'array');
    }
    if (files[c.QBANK_STATE_FILE]) {
      const txt = await readGistFileText(files[c.QBANK_STATE_FILE], token, c.QBANK_STATE_FILE);
      extraContents[c.QBANK_STATE_FILE] = txt;
      qbankState = parseRemoteJsonStrict(txt, c.QBANK_STATE_FILE, 'object');
    }
    if (files[c.TRADER_ANN_FILE]) {
      const txt = await readGistFileText(files[c.TRADER_ANN_FILE], token, c.TRADER_ANN_FILE);
      extraContents[c.TRADER_ANN_FILE] = txt;
      traderAnnotations = parseRemoteJsonStrict(txt, c.TRADER_ANN_FILE, 'object');
    }
    return {
      manifest,
      sessions,
      bucketContents,
      extraContents,
      qbankCases,
      qbankState,
      traderAnnotations,
      tombstones: manifest?.tombstones || {},
      recent: manifest?.recent || { updatedAt: 0, items: [] },
      templates: manifest?.templates || { updatedAt: 0, items: [] },
      sizing: manifest?.sizing || { updatedAt: 0, value: null },
      tags: manifest?.tags || { updatedAt: 0, value: null },
      goals: manifest?.goals || { updatedAt: 0, value: null },
      coverage: manifest?.coverage || { updatedAt: 0, value: null },
    };
  }

  async function findExistingGist(token) {
    const c = Core();
    const res = await ghFetch('/gists?per_page=50', { token, stage: '查找云端 Gist' });
    const list = Array.isArray(res.data) ? res.data : [];
    const matches = list.filter(g =>
      typeof g?.description === 'string' && g.description.includes(c.GIST_MARKER) && g?.files?.[c.MANIFEST_FILE],
    );
    if (!matches.length) return null;
    matches.sort((a, b) => Number(!!a.public) - Number(!!b.public) || String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
    return matches[0];
  }

  async function collectLocalSnapshot() {
    await PracticeStore.ready;
    const allFull = typeof PracticeStore.getAllFull === 'function'
      ? await PracticeStore.getAllFull()
      : PracticeStore.list(true);
    const recentItems = readJsonLS(RECENT_KEY, []);
    const tplItems = readJsonLS(TPL_KEY, []);
    const sizingVal = readJsonLS(SIZE_KEY, null);
    const goalsVal = readJsonLS(GOALS_KEY, null);
    const tagsVal = window.TagStore?.getStoredCatalogForSync?.() || null;
    const covVal = window.ReplayCoverage?.getRawForSync?.() || null;
    const qbSnap = typeof window.QBankUI?.getSyncSnapshot === 'function'
      ? await window.QBankUI.getSyncSnapshot({ includeBars: false }).catch(() => _collectQBankDirect())
      : await _collectQBankDirect();
    const trSnap = typeof window.TraderReplaySync?.getSyncSnapshot === 'function'
      ? await window.TraderReplaySync.getSyncSnapshot().catch(() => _collectTraderDirect())
      : await _collectTraderDirect();
    return {
      allFull,
      deviceId: cfg.deviceId,
      sessions: allFull,
      tombstones: { ...cfg.tombstones },
      recent: { updatedAt: cfg.prefsUpdatedAt.recent || 0, items: Array.isArray(recentItems) ? recentItems : [] },
      templates: { updatedAt: cfg.prefsUpdatedAt.templates || 0, items: Array.isArray(tplItems) ? tplItems : [] },
      sizing: { updatedAt: cfg.prefsUpdatedAt.sizing || 0, value: sizingVal },
      tags: { updatedAt: Math.max(cfg.prefsUpdatedAt.tags || 0, Number(tagsVal?.updatedAt) || 0), value: tagsVal },
      goals: { updatedAt: cfg.prefsUpdatedAt.goals || 0, value: goalsVal },
      coverage: { updatedAt: Math.max(cfg.prefsUpdatedAt.coverage || 0, Number(covVal?.updatedAt) || 0), value: covVal },
      qbankCases: qbSnap?.cases || [],
      qbankState: qbSnap?.state || null,
      traderAnnotations: trSnap || null,
    };
  }

  async function applyLocalUpdates(res, localById) {
    let changedSessions = false;
    for (const s of res.toWriteLocal) {
      const prev = localById.get(s.id);
      let row = s;
      // 保留本机已有的完整 K 线快照（含单币 research.bars 与加密复盘多币 research.barsBySym）与中断持仓
      if (prev?.research && row?.research) {
        const keepBars = !!(prev.research.bars?.length && (!row.research.bars || !row.research.bars.length));
        const prevBbs = prev.research.barsBySym;
        const rowBbs = row.research.barsBySym;
        const hasPrevBbs = !!(prevBbs && typeof prevBbs === 'object' && Object.keys(prevBbs).length > 0);
        const hasRowBbs = !!(rowBbs && typeof rowBbs === 'object' && Object.keys(rowBbs).length > 0);
        const keepBbs = hasPrevBbs && !hasRowBbs;
        if (keepBars || keepBbs) {
          row = {
            ...row,
            research: {
              ...row.research,
              ...(keepBars ? { bars: prev.research.bars } : {}),
              ...(keepBbs ? { barsBySym: prevBbs } : {}),
            },
          };
        }
      }
      if (row.cond === '中断' && !(row.openPositions?.length) && prev?.openPositions?.length) {
        row = { ...row, openPositions: prev.openPositions };
      }
      await PracticeStore.put(row, { preserveSavedAt: true, silent: true });
      changedSessions = true;
    }
    for (const id of res.toDeleteLocal) {
      if (typeof PracticeStore.remove === 'function') {
        await PracticeStore.remove(id, { silent: true });
        changedSessions = true;
      }
    }
    const upd = res.localPrefsUpdates || {};
    if (upd.recent) {
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(upd.recent.items)); } catch {}
      cfg.prefsUpdatedAt.recent = upd.recent.updatedAt || Date.now();
    }
    if (upd.templates) {
      try { localStorage.setItem(TPL_KEY, JSON.stringify(upd.templates.items.slice(0, 9))); } catch {}
      cfg.prefsUpdatedAt.templates = upd.templates.updatedAt || Date.now();
    }
    if (upd.sizing) {
      try {
        if (upd.sizing.value) localStorage.setItem(SIZE_KEY, JSON.stringify(upd.sizing.value));
      } catch {}
      cfg.prefsUpdatedAt.sizing = upd.sizing.updatedAt || Date.now();
      const levEl = document.getElementById('jLeverage');
      if (levEl && upd.sizing.value?.leverage >= 1 && !(typeof trLocked === 'function' && trLocked())) {
        levEl.value = String(upd.sizing.value.leverage);
      }
      const expEl = document.getElementById('jExpect');
      if (expEl && upd.sizing.value?.expect) expEl.value = upd.sizing.value.expect;
      window.syncQuickOrderPrefs?.(upd.sizing.value);
    }
    if (upd.tags && upd.tags.value) {
      cfg.prefsUpdatedAt.tags = upd.tags.updatedAt || Date.now();
      window.TagStore?.applyRemoteCatalog?.(upd.tags.value);
    }
    if (upd.goals && upd.goals.value) {
      cfg.prefsUpdatedAt.goals = upd.goals.updatedAt || Date.now();
      try { localStorage.setItem(GOALS_KEY, JSON.stringify(upd.goals.value)); } catch {}
      window.PracticeGoals?.refresh?.();
      window.HomeHub?.refresh?.();
    }
    if (upd.coverage && upd.coverage.value) {
      cfg.prefsUpdatedAt.coverage = upd.coverage.updatedAt || Date.now();
      window.ReplayCoverage?.applyRemoteSync?.(upd.coverage.value);
    }
    if (res.qbankMerged?.changedLocal) {
      cfg.prefsUpdatedAt.qbank = Date.now();
      if (typeof window.QBankUI?.applySyncSnapshot === 'function') {
        await window.QBankUI.applySyncSnapshot(res.qbankMerged).catch(() => _applyQBankDirect(res.qbankMerged));
      } else {
        await _applyQBankDirect(res.qbankMerged);
      }
    }
    if (res.traderMerged?.changedLocal) {
      cfg.prefsUpdatedAt.trader = Date.now();
      if (typeof window.TraderReplaySync?.applySyncSnapshot === 'function') {
        await window.TraderReplaySync.applySyncSnapshot(res.traderMerged).catch(() => _applyTraderDirect(res.traderMerged));
      } else {
        await _applyTraderDirect(res.traderMerged);
      }
    }
    // 合并并保留同步期间新增的本机删除墓碑，防止被旧快照覆盖
    const mergedTb = { ...(res.tombstones || {}) };
    if (cfg.tombstones && typeof cfg.tombstones === 'object') {
      for (const [k, v] of Object.entries(cfg.tombstones)) {
        const ts = Number(v) || 0;
        if (ts > (Number(mergedTb[k]) || 0)) mergedTb[k] = ts;
      }
    }
    cfg.tombstones = mergedTb;
    if (changedSessions || upd.coverage || upd.goals || res.qbankMerged?.changedLocal) {
      window.refreshPracticeUI?.();
      window.TagStore?.refreshTagBadges?.();
      window.CoverageUI?.refresh?.();
      window.PracticeGoals?.refresh?.();
      window.HomeHub?.refresh?.();
    }
  }

  async function runSyncOnce({ force = false, silent = true, suppressPullToast = false } = {}) {
    if (!isConnected()) return { skipped: true };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      status = cfg.dirty ? 'dirty' : 'error';
      statusMsg = '离线中，联网后自动同步';
      render();
      if (!silent) window.showToast?.('⚠ 当前离线，数据已保存在本机', 'warn');
      return { offline: true };
    }
    const c = Core();
    if (!c) return { skipped: true };

    const lockRes = await withCrossTabSyncLock(async () => {
      status = 'syncing';
      statusMsg = '同步中…';
      render();

      const seqBefore = mutationSeq;
      const useEtag = !force && !cfg.dirty && cfg.lastEtag ? cfg.lastEtag : '';
      try {
        const got = await ghFetch(`/gists/${encodeURIComponent(cfg.gistId)}`, { token: cfg.token, etag: useEtag, stage: '读取云端 Gist' });
        if (got.notModified) {
          cfg.lastSyncAt = Date.now();
          const mutatedDuring = mutationSeq !== seqBefore;
          if (!mutatedDuring) {
            cfg.dirty = false;
            saveCfg();
            status = 'ok';
            statusMsg = `已同步 · ${fmtRelTime(cfg.lastSyncAt)}`;
            render();
            if (!silent) window.showToast?.('✓ 云端已是最新，无需更新', 'ok', 1800);
            return { unchanged: true };
          }
          // 同步请求期间发生了新写入：保留 dirty 并触发无 ETag 的新一轮同步
          cfg.dirty = true;
          saveCfg();
          status = 'dirty';
          statusMsg = '待同步…';
          render();
          syncPending = true;
          return { deferred: true };
        }

        const gist = got.data;
        if (gist?.html_url) cfg.htmlUrl = gist.html_url;
        const remote = await parseRemoteGist(gist, cfg.token);
        const seqSnap = mutationSeq;
        const local = await collectLocalSnapshot();
        const localById = new Map(local.allFull.map(s => [s.id, s]));
        const merged = c.merge(local, remote, Date.now());

        await applyLocalUpdates(merged, localById);

        let nextEtag = got.etag || '';
        if (merged.needsPush) {
          const patched = await ghFetch(`/gists/${encodeURIComponent(cfg.gistId)}`, {
            method: 'PATCH',
            token: cfg.token,
            stage: '上传云端分片',
            body: { description: c.GIST_DESC, files: merged.patchFiles },
          });
          nextEtag = patched.etag || '';
          if (patched.data?.html_url) cfg.htmlUrl = patched.data.html_url;
        }

        cfg.lastSyncAt = Date.now();
        cfg.lastEtag = nextEtag;
        const mutatedAfterSnap = mutationSeq !== seqSnap;
        cfg.dirty = mutatedAfterSnap;
        saveCfg();

        lastStats = merged.stats;
        if (mutatedAfterSnap) {
          status = 'dirty';
          statusMsg = '待同步…';
          syncPending = true;
        } else {
          status = 'ok';
          statusMsg = `已同步 ${merged.stats.total} 局 · ${fmtRelTime(cfg.lastSyncAt)}`;
        }
        render();

        if (!silent) {
          const parts = [];
          if (merged.stats.pulled) parts.push(`拉取 ${merged.stats.pulled} 局`);
          if (merged.stats.pushed) parts.push(`上传 ${merged.stats.pushed} 局`);
          if (merged.stats.deletedLocal) parts.push(`同步删除 ${merged.stats.deletedLocal} 局`);
          window.showToast?.(`✓ 云同步完成${parts.length ? '（' + parts.join('，') + '）' : '（已是最新）'}`, 'ok', 2400);
        } else if (!suppressPullToast && merged.stats.pulled > 0) {
          window.showToast?.(`☁ 已从云端同步 ${merged.stats.pulled} 局练习记录`, 'ok', 2600);
        }
        return { ok: true, stats: merged.stats };
      } catch (err) {
        status = 'error';
        statusMsg = err?.message || '同步失败';
        render();
        if (!silent) window.showToast?.(`⚠ 云同步失败：${statusMsg}`, 'err', 3600);
        return { error: err };
      }
    });

    if (lockRes?.locked) {
      if (cfg.dirty) scheduleSync(1800);
      return { locked: true };
    }
    return lockRes;
  }

  function syncNow(opts = {}) {
    if (syncInFlight) {
      syncPending = true;
      return syncInFlight;
    }
    syncInFlight = (async () => {
      try {
        return await runSyncOnce(opts);
      } finally {
        syncInFlight = null;
        if (syncPending) {
          syncPending = false;
          scheduleSync(600);
        }
      }
    })();
    return syncInFlight;
  }

  function scheduleSync(delayMs = 1500) {
    if (!isConnected()) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      syncNow({ force: false, silent: true });
    }, delayMs);
  }

  async function connect(rawInput) {
    const c = Core();
    if (!c) return;
    let cred;
    try {
      cred = c.parseCredentialInput(rawInput);
    } catch (err) {
      status = 'error';
      statusMsg = err.message;
      render();
      window.showToast?.(`⚠ ${err.message}`, 'warn', 3000);
      return;
    }

    status = 'syncing';
    statusMsg = cred.fromPairing ? '正在验证配对码…' : '正在连接 GitHub…';
    render();

    try {
      let gistId = cred.gistId || '';
      let htmlUrl = '';
      let created = false;
      if (gistId) {
        const check = await ghFetch(`/gists/${encodeURIComponent(gistId)}`, { token: cred.token, stage: '验证配对 Gist' });
        htmlUrl = check.data?.html_url || '';
      } else {
        const found = await findExistingGist(cred.token);
        if (found) {
          gistId = found.id;
          htmlUrl = found.html_url || '';
        } else {
          const initManifest = {
            format: c.FORMAT, schema: c.SCHEMA, updatedAt: Date.now(), deviceId: cfg.deviceId,
            buckets: {}, tombstones: {},
            recent: { updatedAt: 0, items: [] },
            templates: { updatedAt: 0, items: [] },
            sizing: { updatedAt: 0, value: null },
          };
          const made = await ghFetch('/gists', {
            method: 'POST',
            token: cred.token,
            stage: '创建私密 Gist',
            body: {
              description: c.GIST_DESC,
              public: false,
              files: { [c.MANIFEST_FILE]: { content: JSON.stringify(initManifest) } },
            },
          });
          gistId = made.data?.id || '';
          htmlUrl = made.data?.html_url || '';
          created = true;
        }
      }
      if (!gistId) throw new Error('未能获取云端 Gist ID');
      cfg.token = cred.token;
      cfg.gistId = gistId;
      cfg.htmlUrl = htmlUrl;
      cfg.lastEtag = '';
      cfg.dirty = true;
      mutationSeq++;
      saveCfg({ replaceAuth: true });
      panelOpen = false;
      const res = await syncNow({ force: true, silent: true, suppressPullToast: true });
      if (res?.ok || res?.unchanged) {
        const st = res.stats;
        const detail = created ? '已创建私密 Gist 并上传本机记录'
          : (st?.pulled ? `已连接并合并云端 ${st.pulled} 局` : '已连接并完成双向合并');
        window.showToast?.(`☁ ${detail}`, 'ok', 3000);
      }
    } catch (err) {
      status = 'error';
      statusMsg = err?.message || '连接失败';
      render();
      window.showToast?.(`⚠ ${statusMsg}`, 'err', 3600);
    }
  }

  function disconnect() {
    clearTimeout(debounceTimer);
    cfg.token = '';
    cfg.gistId = '';
    cfg.htmlUrl = '';
    cfg.lastSyncAt = 0;
    cfg.lastEtag = '';
    cfg.dirty = false;
    cfg.tombstones = {};
    mutationSeq++;
    saveCfg({ replaceAuth: true });
    status = 'idle';
    statusMsg = '';
    lastStats = null;
    panelOpen = false;
    render();
    window.showToast?.('已断开云同步（本机与云端数据均保留）', 'info', 2400);
  }

  async function copyPairingCode() {
    const c = Core();
    if (!c || !isConnected()) return;
    const code = c.encodePairingCode(cfg.token, cfg.gistId);
    try {
      await navigator.clipboard.writeText(code);
      window.showToast?.('✓ 已复制配对码（含 Token，请仅发给自己并勿公开）', 'ok', 3400);
    } catch {
      window.uiDialog?.copyBox({
        title: '复制多端同步配对码',
        body: '含 GitHub Token，请仅发给自己并在另一台设备粘贴，切勿公开分享。',
        value: code,
        masked: true,
        confirmLabel: '复制配对码',
        cancelLabel: '关闭',
      });
    }
  }

  function markPrefsDirty(kind) {
    if (!kind || !(kind in cfg.prefsUpdatedAt)) return;
    cfg.prefsUpdatedAt[kind] = Date.now();
    cfg.dirty = true;
    mutationSeq++;
    saveCfg();
    if (isConnected()) {
      if (status !== 'syncing') { status = 'dirty'; statusMsg = '待同步…'; render(); }
      scheduleSync(2500);
    }
  }

  function markDirty(kind = 'qbank') {
    if (kind && (kind in cfg.prefsUpdatedAt)) {
      cfg.prefsUpdatedAt[kind] = Date.now();
    }
    cfg.dirty = true;
    mutationSeq++;
    saveCfg();
    if (isConnected()) {
      if (status !== 'syncing') { status = 'dirty'; statusMsg = '待同步…'; render(); }
      scheduleSync(2200);
    }
  }

  function handleStoreChange(ev) {
    if (!ev || ev.silent) return;
    const now = Date.now();
    if (ev.type === 'put') {
      if (ev.session?.cond === '进行中') return;
      const key = String(ev.id);
      const hadTb = !!cfg.tombstones[key];
      if (hadTb) delete cfg.tombstones[key];
      cfg.dirty = true;
      mutationSeq++;
      saveCfg(hadTb ? { clearedTombstoneKey: key } : {});
      if (isConnected()) {
        if (status !== 'syncing') { status = 'dirty'; statusMsg = '待同步…'; render(); }
        scheduleSync(1500);
      }
    } else if (ev.type === 'remove') {
      cfg.tombstones[String(ev.id)] = now;
      cfg.dirty = true;
      mutationSeq++;
      saveCfg();
      if (isConnected()) {
        if (status !== 'syncing') { status = 'dirty'; statusMsg = '待同步…'; render(); }
        scheduleSync(1500);
      }
    } else if (ev.type === 'clear') {
      for (const id of (ev.ids || [])) cfg.tombstones[String(id)] = now;
      cfg.dirty = true;
      mutationSeq++;
      saveCfg();
      if (isConnected()) {
        if (status !== 'syncing') { status = 'dirty'; statusMsg = '待同步（稍后上传清零）'; render(); }
        // 留出 6.5 秒窗口，若用户点「撤销清零」则不会上传删除标记
        scheduleSync(6500);
      }
    }
  }

  function getStatusObj() {
    const connected = isConnected();
    return {
      connected,
      status,
      statusMsg,
      lastSyncAt: cfg.lastSyncAt,
      relTime: fmtRelTime(cfg.lastSyncAt),
      dirty: cfg.dirty,
      gistId: cfg.gistId,
      htmlUrl: cfg.htmlUrl || (connected ? `https://gist.github.com/${encodeURIComponent(cfg.gistId)}` : ''),
      lastStats,
    };
  }

  function emitSyncStatus() {
    try {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('chanlun:sync-status', { detail: getStatusObj() }));
      }
    } catch {}
  }

  function render() {
    const host = document.getElementById('practiceSyncCard');
    if (!host) { emitSyncStatus(); return; }
    const connected = isConnected();
    const dotCls = status === 'syncing' ? 'is-syncing'
      : status === 'ok' ? 'is-ok'
      : status === 'dirty' ? 'is-dirty'
      : status === 'error' ? 'is-err' : 'is-idle';
    const sub = status === 'syncing' ? (statusMsg || '同步中…')
      : status === 'error' ? (statusMsg || '同步失败')
      : connected
        ? (cfg.dirty ? '有本地变更待同步' : `已同步${lastStats ? ` ${lastStats.total} 局` : ''} · ${fmtRelTime(cfg.lastSyncAt)}`)
        : '未连接 · 仅保存在本机';
    const shortGist = connected ? cfg.gistId.slice(0, 8) + '…' : '';
    const gistHref = cfg.htmlUrl || (connected ? `https://gist.github.com/${encodeURIComponent(cfg.gistId)}` : '');

    host.innerHTML = `
      <div class="ps-head">
        <span class="ps-dot ${dotCls}" aria-hidden="true"></span>
        <div class="ps-title-wrap">
          <b class="ps-title">多端云同步</b>
          <span class="ps-sub" title="${esc(sub)}">${esc(sub)}</span>
        </div>
        <div class="ps-acts">
          ${connected ? `<button type="button" class="btn btn-ghost ps-btn" data-ps-act="sync" ${status === 'syncing' ? 'disabled' : ''}>${status === 'syncing' ? '同步中' : '立即同步'}</button>` : ''}
          <button type="button" class="btn btn-ghost ps-btn${panelOpen ? ' active' : ''}" data-ps-act="toggle">${panelOpen ? '收起' : (connected ? '设置' : '开启同步')}</button>
        </div>
      </div>
      ${panelOpen ? `
        <div class="ps-body">
          ${connected ? `
            <div class="ps-meta">私密 Gist：<code class="tnum">${esc(shortGist)}</code> · 仅本人可见</div>
            <div class="ps-btn-row">
              <button type="button" class="btn ps-btn ps-btn-accent" data-ps-act="pair">复制配对码</button>
              <a class="btn btn-ghost ps-btn" href="${esc(gistHref)}" target="_blank" rel="noopener noreferrer">查看 Gist ↗</a>
              <button type="button" class="btn btn-ghost btn-danger ps-btn" data-ps-act="disconnect">断开</button>
            </div>
            <div class="ps-divider"></div>
          ` : ''}
          <label class="ps-field">
            <span>${connected ? '更换 Token 或配对码' : 'GitHub Token（gist 权限）或配对码'}</span>
            <div class="ps-inp-wrap">
              <input type="${showSecret ? 'text' : 'password'}" class="ps-inp" data-ps-input autocomplete="off" spellcheck="false" placeholder="${connected ? '留空不变；粘贴新 Token / CLSYNC1:...' : '粘贴 ghp_... / github_pat_... 或 CLSYNC1:...'}">
              <button type="button" class="btn btn-ghost ps-eye" data-ps-act="eye" title="${showSecret ? '隐藏' : '显示'}">${showSecret ? '隐' : '显'}</button>
            </div>
          </label>
          <div class="ps-btn-row">
            <button type="button" class="btn ps-btn ps-btn-primary" data-ps-act="connect" ${status === 'syncing' ? 'disabled' : ''}>${connected ? '更新并同步' : '连接并同步'}</button>
            <a class="ps-link" href="${TOKEN_CREATE_URL}" target="_blank" rel="noopener noreferrer">去 GitHub 生成 Token ↗</a>
          </div>
          <p class="ps-hint">纯前端直连你自己的私密 GitHub Gist（0 服务器）。Token 仅存本机浏览器；配对码含 Token，仅限发给自己用于快速绑定手机/电脑。自动同步：200 根复盘局、决策题库与实盘档案、交易员回放标注、自定义标签/场景、复盘覆盖进度与下单模板。</p>
        </div>
      ` : ''}
    `;
    emitSyncStatus();
  }

  function onHostClick(e) {
    const btn = e.target.closest('[data-ps-act]');
    if (!btn) return;
    const act = btn.dataset.psAct;
    if (act === 'toggle') {
      panelOpen = !panelOpen;
      render();
      if (panelOpen) document.querySelector('#practiceSyncCard [data-ps-input]')?.focus();
    } else if (act === 'eye') {
      const inp = document.querySelector('#practiceSyncCard [data-ps-input]');
      const cur = inp ? inp.value : '';
      showSecret = !showSecret;
      render();
      const next = document.querySelector('#practiceSyncCard [data-ps-input]');
      if (next) { next.value = cur; next.focus(); }
    } else if (act === 'sync') {
      syncNow({ force: true, silent: false });
    } else if (act === 'pair') {
      copyPairingCode();
    } else if (act === 'disconnect') {
      window.uiDialog?.confirm({
        title: '断开多端云同步？',
        body: '本机与 GitHub Gist 上的已有记录都不会被删除，随时可重新连接。',
        confirmLabel: '断开连接',
        tone: 'danger',
      }).then(ok => { if (ok) disconnect(); });
    } else if (act === 'connect') {
      const val = document.querySelector('#practiceSyncCard [data-ps-input]')?.value || '';
      connect(val);
    }
  }

  function setup() {
    if (initialized) { render(); return; }
    initialized = true;
    const host = document.getElementById('practiceSyncCard');
    if (host) {
      host.addEventListener('click', onHostClick);
      host.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.matches('[data-ps-input]')) {
          e.preventDefault();
          connect(e.target.value);
        }
      });
    }
    if (typeof PracticeStore !== 'undefined' && typeof PracticeStore.onChange === 'function') {
      PracticeStore.onChange(handleStoreChange);
    }
    window.addEventListener('storage', e => {
      if (!e || !e.key) return;
      if (e.key === CFG_KEY) {
        const next = loadCfg();
        const sameTarget = next.token === cfg.token && next.gistId === cfg.gistId;
        if (!sameTarget) {
          cfg = next;
          status = isConnected() ? (cfg.dirty ? 'dirty' : 'ok') : 'idle';
          statusMsg = isConnected() ? (cfg.dirty ? '待同步…' : `已同步 · ${fmtRelTime(cfg.lastSyncAt)}`) : '';
          render();
          return;
        }
        cfg.tombstones = mergeCfgMaps(cfg.tombstones, next.tombstones);
        cfg.prefsUpdatedAt = mergeCfgMaps(cfg.prefsUpdatedAt, next.prefsUpdatedAt);
        if ((next.lastSyncAt || 0) > (cfg.lastSyncAt || 0)) {
          cfg.lastSyncAt = next.lastSyncAt;
          if (next.lastEtag) cfg.lastEtag = next.lastEtag;
        }
        if (next.dirty) {
          cfg.dirty = true;
          mutationSeq++;
          if (status !== 'syncing') { status = 'dirty'; statusMsg = '待同步…'; }
        } else if ((next.lastSyncAt || 0) >= (cfg.lastSyncAt || 0) && status !== 'syncing') {
          cfg.dirty = false;
          status = 'ok';
          statusMsg = `已同步 · ${fmtRelTime(cfg.lastSyncAt)}`;
        }
        render();
      } else if (e.key === 'chan.holding.progress.v1' && isConnected()) {
        cfg.prefsUpdatedAt.qbank = Math.max(cfg.prefsUpdatedAt.qbank || 0, Date.now());
        cfg.dirty = true;
        mutationSeq++;
        if (status !== 'syncing') { status = 'dirty'; statusMsg = '待同步…'; render(); }
        scheduleSync(2000);
      }
    });
    window.addEventListener('online', () => {
      if (isConnected()) scheduleSync(800);
    });
    document.addEventListener('visibilitychange', () => {
      if (!isConnected()) return;
      if (document.visibilityState === 'hidden' && cfg.dirty) {
        syncNow({ force: false, silent: true });
      } else if (document.visibilityState === 'visible') {
        const stale = Date.now() - (cfg.lastSyncAt || 0) > 60_000;
        if (cfg.dirty || stale) scheduleSync(500);
      }
    });
    render();
    if (isConnected()) {
      PracticeStore.ready.then(() => scheduleSync(400));
    }
  }

  window.PracticeSync = {
    setup,
    syncNow,
    connect,
    disconnect,
    copyPairingCode,
    markPrefsDirty,
    markDirty,
    isConnected,
    getStatus: getStatusObj,
  };
})();
