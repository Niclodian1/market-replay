// js/28-qbank-rag.js — 实盘档案 · 收件箱 · 题库训练 · 经验库（与逻辑台共用规则）+ 右侧「题库」Tab + 光标 RAG
// 所有看图 / 练习都直达主图；本模块只负责复盘、筛题、排期、沉淀与统计。纯前端，数据只存在本机浏览器。
(function (root) {
  'use strict';

  const PROGRESS_KEY = 'chan.holding.progress.v1';
  const QUESTIONS_KEY = 'chan.qbank.questions.v1';
  const LOGIC_TAGS_KEY = 'chan.qbank.logicTags.v1';
  const DB_NAME = 'chan_holding_library';
  const LOCAL = typeof location !== 'undefined' && ['localhost', '127.0.0.1'].includes(location.hostname) && location.protocol === 'http:';
  const HEADERS = { 'X-Holding-Library': '1' };
  const DAILY_TRAIN = 5;
  const DAILY_TRIAGE = 20;

  const MS = root.MarketShared;
  const esc = MS.esc;
  const fmt = (x, n = 2) => Number.isFinite(x) ? x.toLocaleString('en-US', { maximumFractionDigits: n, minimumFractionDigits: n }) : '—';
  const px = x => Number.isFinite(x) ? +x.toPrecision(8) : '—';
  const signed = (x, n = 2) => Number.isFinite(x) ? (x > 0 ? '+' : '') + fmt(x, n) : '—';
  const pct = x => Number.isFinite(x) ? (x * 100).toFixed(0) + '%' : '—';
  const clr = x => x > 0 ? 'qb-up' : x < 0 ? 'qb-down' : '';
  const dt = (t, day = false) => new Date((t + 8 * 3600) * 1000).toISOString().slice(0, day ? 10 : 16).replace('T', ' ');
  const hm = t => new Date((t + 8 * 3600) * 1000).toISOString().slice(11, 16);
  const toLocalInput = MS.toBjtInput;
  const parseBjtInput = MS.parseBjtInput;
  const durTxt = MS.fmtDurZh;
  const sideStr = d => d === 1 ? '多' : '空';
  const todayKey = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const kpi = (name, val, cls = '') => `<div><small>${name}</small><b class="${cls}">${val}</b></div>`;
  const Qc = () => root.QBankCore;
  const Hc = () => root.HoldingCore;

  // ==================== 存储 ====================
  let _db = null, _seeded = false;
  const cases = new Map();
  const featCache = new Map(), pathCache = new Map(), flagsCache = new Map();
  let progress = { notes: {}, runs: [], curation: {}, triage: {} };
  let questions = new Map();
  let logicTags = [];

  function loadProgress() {
    try {
      const p = JSON.parse(localStorage.getItem(PROGRESS_KEY));
      if (p && typeof p === 'object') progress = { notes: p.notes || {}, runs: p.runs || [], curation: p.curation || {}, triage: p.triage || {} };
    } catch {}
    // 旧版字段迁移：quality → quadrant；清单「✕」→ violated
    const Q = Qc();
    for (const meta of Object.values(progress.notes)) {
      if (!meta || typeof meta !== 'object') continue;
      if (!meta.quadrant && meta.quality && Q.LEGACY_QUALITY[meta.quality]) meta.quadrant = Q.LEGACY_QUALITY[meta.quality];
      if (meta.checklist && !meta._clMigrated) {
        const v = new Set(meta.violated || []);
        for (const [k, val] of Object.entries(meta.checklist)) if (val === false) v.add('cl:' + k);
        meta.violated = [...v];
        meta._clMigrated = true;
      }
    }
    try { const qs = JSON.parse(localStorage.getItem(QUESTIONS_KEY)); questions = new Map((Array.isArray(qs) ? qs : []).map(q => [q.id, q])); } catch { questions = new Map(); }
    try { const lt = JSON.parse(localStorage.getItem(LOGIC_TAGS_KEY)); logicTags = Array.isArray(lt) ? lt : null; } catch { logicTags = null; }
  }
  const saveProgress = () => { try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress)); return true; } catch { return false; } };
  const saveQuestions = () => { try { localStorage.setItem(QUESTIONS_KEY, JSON.stringify([...questions.values()])); } catch {} };
  const saveLogicTags = () => { try { localStorage.setItem(LOGIC_TAGS_KEY, JSON.stringify(logicTags)); } catch {} };

  const noteOf = c => progress.notes[c.id] || {};
  const setNote = (id, patch) => { progress.notes[id] = { ...(progress.notes[id] || {}), ...patch, updatedAt: Date.now() }; saveProgress(); };
  const statusOf = c => Qc().curationStatus(c, progress);
  const featOf = c => {
    if (!c) return null;
    if (!featCache.has(c.id)) { const f = Qc().caseFeatures(c, noteOf(c)); if (f) featCache.set(c.id, f); }
    return featCache.get(c.id) || null;
  };
  const pathOf = c => {
    if (!c) return null;
    if (!pathCache.has(c.id)) pathCache.set(c.id, Qc().pathMetrics(c));
    return pathCache.get(c.id);
  };
  const liveList = () => [...cases.values()].filter(c => c.source === 'live').sort((a, b) => a.opened - b.opened);
  const hasBars = c => Qc().hasCaseBars(c);
  let _flagsBuilt = false;
  function ensureFlagsCache() {
    if (_flagsBuilt) return;
    _flagsBuilt = true;
    flagsCache.clear();
    const map = Qc().buildAutoFlagsMap(liveList(), { pathOf });
    for (const [k, v] of map) flagsCache.set(k, v);
  }
  const flagsOf = c => {
    if (!c || c.source !== 'live') return [];
    ensureFlagsCache();
    return flagsCache.get(c.id) || [];
  };
  const activeFlags = c => flagsOf(c).filter(f => !(noteOf(c).dismissedFlags || []).includes(f.id));
  const stageOf = c => Qc().reviewStage(noteOf(c));
  const questionsOf = c => [...questions.values()].filter(q => q.caseId === c.id);
  const invalidateCaches = () => { featCache.clear(); pathCache.clear(); flagsCache.clear(); _flagsBuilt = false; };

  const _idb = MS.createIdbKv(DB_NAME, 1, [{ name: 'cases', keyPath: 'id' }]);
  const dbAll = () => _idb.all('cases');
  const dbPut = items => _idb.putMany('cases', items);

  function mergePracticeMeta(prev, fresh) {
    if (!prev) return fresh;
    const merged = (!hasBars(prev) && hasBars(fresh))
      ? { ...prev, ...fresh }
      : { ...fresh, bars: prev.bars, barsStatus: prev.barsStatus, dataSource: prev.dataSource ?? fresh.dataSource };
    if (prev._editedAt) merged._editedAt = prev._editedAt;
    return merged;
  }

  async function syncStore(force = false) {
    const H = Hc();
    loadProgress();
    if (!H) return [];
    const before = cases.size;
    if ((!_seeded || force) && LOCAL) {
      _seeded = true;
      try {
        const res = await fetch('/api/holding-library', { headers: HEADERS, cache: 'no-store' });
        if (res.ok) {
          const doc = await res.json();
          for (const c of [...(doc.cases || []).map(H.normalize), ...H.fromSessions(doc.sessions || [])]) cases.set(c.id, c);
        }
      } catch {}
    }
    const fromPractice = new Set();
    if (typeof PracticeStore !== 'undefined') {
      try {
        await PracticeStore.ready;
        for (const c of H.fromSessions(PracticeStore.list())) {
          fromPractice.add(c.id);
          cases.set(c.id, mergePracticeMeta(cases.get(c.id), c));
        }
      } catch {}
    }
    try {
      const stored = await dbAll();
      for (const c of stored) {
        if (!cases.has(c.id)) {
          cases.set(c.id, c);
        } else if (fromPractice.has(c.id)) {
          const cur = cases.get(c.id);
          if (!hasBars(cur) && hasBars(c)) {
            cases.set(c.id, { ...cur, bars: c.bars, barsStatus: c.barsStatus, dataSource: c.dataSource ?? cur.dataSource });
          }
        } else if (c._editedAt) {
          cases.set(c.id, c);
        }
      }
      if (cases.size !== before) await dbPut([...cases.values()]).catch(() => {});
    } catch {}
    if (cases.size !== before) invalidateCaches();
    if (logicTags === null) {
      const fromNotes = new Set();
      for (const c of liveList()) for (const t of Qc().suggestLogicTags(c.note || '')) fromNotes.add(t);
      logicTags = [...new Set([...fromNotes, ...Qc().LOGIC_TAG_CANDIDATES.map(x => x.label)])];
      saveLogicTags();
    }
    ensureAutoQuestions();
    updateGlobalBadges();
    return [...cases.values()];
  }

  // 已入库且已有 K 线的交易自动出题（当实盘总数 > 30 时仅对近 45 天自动出题，避免导入多年历史刷爆今日队列）
  function ensureAutoQuestions() {
    let changed = false;
    const liveAll = liveList();
    const recentCut = Date.now() / 1000 - 45 * 86400;
    const limitRecent = liveAll.length > 30;
    for (const c of cases.values()) {
      if (statusOf(c) !== 'approved' || !hasBars(c) || questionsOf(c).length) continue;
      if (c.source === 'live' && limitRecent && c.closed < recentCut) continue;
      const kinds = c.source === 'live' ? Qc().suggestedKinds(c, pathOf(c), activeFlags(c)) : ['entry'];
      for (const k of kinds) { const q = Qc().buildQuestion(c, k, noteOf(c), { path: pathOf(c), flags: activeFlags(c) }); questions.set(q.id, q); changed = true; }
    }
    if (changed) saveQuestions();
  }
  function refreshQuestionsFor(c) {
    let changed = false;
    for (const q of questionsOf(c)) {
      const fresh = Qc().buildQuestion(c, q.kind, noteOf(c), { path: pathOf(c), flags: activeFlags(c) });
      questions.set(q.id, { ...q, answer: fresh.answer, ruleIds: fresh.ruleIds, prompt: fresh.prompt, pathType: fresh.pathType });
      changed = true;
    }
    if (changed) saveQuestions();
  }
  function addQuestions(c, kinds) {
    let n = 0;
    for (const k of kinds) {
      const q = Qc().buildQuestion(c, k, noteOf(c), { path: pathOf(c), flags: activeFlags(c) });
      if (!questions.has(q.id)) { questions.set(q.id, q); n++; }
    }
    saveQuestions();
    return n;
  }

  // ==================== 规则（与逻辑台共用） ====================
  async function ensureLogic() {
    if (root.LogicLibrary) return true;
    try { await root.LazyFeatures?.ensure('logic'); } catch {}
    return !!root.LogicLibrary;
  }
  function rulesAll() {
    const lib = root.LogicLibrary?.list?.() || { taboos: [], patterns: [] };
    return [...Qc().CHECKLIST_RULES, ...lib.taboos, ...lib.patterns];
  }
  const ruleLabel = id => rulesAll().find(r => r.id === id)?.title || id;
  const ctxAll = () => ({ reviewOf: noteOf, flagsOf, pathOf, featOf, questions: [...questions.values()], rules: rulesAll() });

  function getCounts() {
    const all = [...cases.values()];
    const live = all.filter(c => c.source === 'live');
    const bank = all.filter(c => statusOf(c) === 'approved');
    const inboxAll = all.filter(c => c.source === 'practice' && statusOf(c) === 'pending');
    const tierOf = c => Qc().inboxTier(c, pathOf(c), noteOf(c));
    const recommended = inboxAll.filter(c => tierOf(c) === 'recommended');
    const skipped = all.filter(c => c.source === 'practice' && statusOf(c) === 'skipped');
    const toReview = live.filter(c => stageOf(c) < 1);
    const due = Qc().dueQuestions([...questions.values()], Date.now());
    return { all, live, bank, inboxAll, recommended, skipped, toReview, due, tierOf };
  }

  function updateGlobalBadges() {
    if (!Qc()) return;
    const ct = getCounts();
    const tasks = ct.toReview.length + Math.min(ct.due.length, DAILY_TRAIN);
    const taskTxt = tasks > 99 ? '99+' : (tasks ? String(tasks) : '');
    const sideBadge = document.getElementById('sideTabQbankBadge');
    if (sideBadge) sideBadge.textContent = taskTxt;
    const tbBadge = document.getElementById('qbankStudioBadge');
    if (tbBadge) tbBadge.textContent = taskTxt;
    const trBadge = document.getElementById('trBankPoolInfo');
    if (trBadge) trBadge.textContent = `题库共 ${questions.size} 题 · 今日待练 ${ct.due.length} 题 · 实盘真题 ${ct.live.length} 笔`;
  }

  // ==================== 主图动作 ====================
  function primaryQuestion(c) {
    const qs = questionsOf(c);
    const order = { entry: 0, reentry: 1, hold: 2, exit: 3 };
    return qs.sort((a, b) => (a.due || 0) - (b.due || 0) || order[a.kind] - order[b.kind])[0] || null;
  }
  async function launchMainPractice(c, opts = {}) {
    if (!c) return;
    if (!hasBars(c)) {
      root.showToast?.(`☁ 正在拉取 ${c.sym} 历史 K 线…`, 'info', 2200);
      try { c = await hydrateCaseBars(c); }
      catch (e) { root.showToast?.('⚠ ' + e.message, 'warn', 3200); return; }
    }
    closeModal(); closeStudio();
    if (root.isCryptoDrillOpen?.()) root.CryptoDrillUI?.close?.();
    const question = opts.question !== undefined ? opts.question : primaryQuestion(c);
    if (typeof root.enterCaseTrainer === 'function') await root.enterCaseTrainer(c, { ...opts, question });
  }
  async function launchMainReplay(c, opts = {}) {
    if (!c) return;
    if (!hasBars(c)) {
      root.showToast?.(`☁ 正在拉取 ${c.sym} 历史 K 线…`, 'info', 2200);
      try { c = await hydrateCaseBars(c); }
      catch (e) { root.showToast?.('⚠ ' + e.message, 'warn', 3200); return; }
    }
    closeModal(); closeStudio();
    if (root.isCryptoDrillOpen?.()) root.CryptoDrillUI?.close?.();
    if (typeof root.openCaseOnMainChart === 'function') await root.openCaseOnMainChart(c, opts);
  }
  function recordMainTrainerRun(caseId, info = {}) {
    if (!caseId) return;
    loadProgress();
    progress.runs.unshift({ id: caseId, at: Date.now(), via: 'main-trainer', pass: false, pnl: info.pnl ?? 0, pct: info.pct ?? 0, steps: info.steps || 0, seconds: info.seconds || 0 });
    saveProgress();
    updateGlobalBadges();
  }

  // 训练队列
  const TQ = { ids: [], pos: -1 };
  function launchQuestion(q) {
    const c = q && cases.get(q.caseId);
    if (!c) { root.showToast?.('⚠ 题目对应的交易不存在', 'warn'); return; }
    launchMainPractice(c, { question: q, pool: 'queue' });
  }
  async function startTraining(list) {
    await syncStore();
    const arr = (list || Qc().dueQuestions([...questions.values()], Date.now(), { priorityRuleIds: recentViolatedRules(), limit: DAILY_TRAIN })).filter(q => cases.has(q.caseId));
    if (!arr.length) { root.showToast?.('✓ 今日没有待练题目', 'ok', 2200); return; }
    TQ.ids = arr.map(q => q.id); TQ.pos = 0;
    launchQuestion(questions.get(TQ.ids[0]));
  }
  const hasNextInQueue = () => TQ.pos >= 0 && TQ.pos < TQ.ids.length - 1;
  function nextInQueue() {
    if (!hasNextInQueue()) { TQ.pos = -1; root.showToast?.('🎉 本轮训练完成', 'ok', 2400); return; }
    TQ.pos++;
    launchQuestion(questions.get(TQ.ids[TQ.pos]));
  }
  function gradeQuestion(qid, grade, extra = {}) {
    loadProgress();
    const q = questions.get(qid);
    if (!q) return null;
    const next = Qc().scheduleNext(q, grade, Date.now(), { violated: !!extra.violated, myPnl: extra.myPnl ?? null });
    questions.set(qid, next); saveQuestions(); updateGlobalBadges();
    return { nextLabel: dt(Math.floor(next.due / 1000), true), hasNext: hasNextInQueue() };
  }
  function recentViolatedRules() {
    const since = Date.now() / 1000 - 14 * 86400;
    const set = new Set();
    for (const c of liveList()) if (c.closed >= since) for (const r of Qc().violatedSet(noteOf(c), flagsOf(c))) set.add(r);
    return [...set];
  }

  async function startBankDrill(pool = 'all', opts = {}) {
    await syncStore();
    let arr = [...questions.values()].filter(q => cases.has(q.caseId));
    if (pool === 'live') arr = arr.filter(q => cases.get(q.caseId).source === 'live');
    else if (pool === 'unseen') arr = arr.filter(q => !(q.history || []).length);
    else if (pool === 'error') arr = arr.filter(q => (q.lapses || 0) > 0);
    if (opts.excludeId && arr.length > 1) arr = arr.filter(q => q.caseId !== opts.excludeId);
    if (!arr.length) { root.showToast?.('⚠ 题库暂无题目，请先在「实盘档案」复盘或在「收件箱」收入练习', 'warn', 3200); openStudio({ tab: 'ledger' }); return; }
    const due = Qc().dueQuestions(arr, Date.now());
    const pick = due[0] || arr[Math.floor(Math.random() * arr.length)];
    TQ.ids = [pick.id]; TQ.pos = 0;
    launchQuestion(pick);
  }

  // ==================== 行情拉取（线上 ±200 根）与导入导出 ====================
  async function fetchLiveCandles(sym, opened, closed, onStatus, opts = {}) {
    if (LOCAL && !opts.preferOnline && /^[A-Z0-9]{2,24}USDT$/.test(sym)) {
      try {
        onStatus?.(`本地核对 ${sym} 分钟线…`);
        const res = await fetch('/api/holding-market', { method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' }, body: JSON.stringify({ sym, opened, closed }) });
        if (res.ok) return { minutes: await res.json(), dataSource: 'local-binance-1m' };
      } catch {}
    }
    onStatus?.(`在线拉取 ${sym} 前后 200 根 15m 行情…`);
    try {
      const online = await Qc().fetchOnlineTradeBars(sym, opened, closed, { padBars: 200, refPrice: opts.refPrice });
      return { bars: online.bars, dataSource: online.dataSource };
    } catch (err) {
      if (LOCAL && opts.preferOnline && /^[A-Z0-9]{2,24}USDT$/.test(sym)) {
        try {
          onStatus?.(`回退本地核对 ${sym} 分钟线…`);
          const res = await fetch('/api/holding-market', { method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' }, body: JSON.stringify({ sym, opened, closed }) });
          if (res.ok) return { minutes: await res.json(), dataSource: 'local-binance-1m' };
        } catch {}
      }
      throw err;
    }
  }

  async function hydrateCaseBars(c, opts = {}) {
    if (!c || hasBars(c)) return c;
    try {
      let mk;
      if (c.source === 'practice' && (c.cryptoDrill || ['15m', '1H', '4H'].includes(c.tf))) {
        const cdCore = root.CryptoDrillCore;
        const baseSym = String(c.sym || '').replace(/(USDT|BUSD|USDC)$/i, '').toUpperCase();
        const tfSec = cdCore?.TF_SEC?.[c.tf] || 3600;
        if (cdCore?.SYMBOLS?.[baseSym] && typeof cdCore.fetchSymbolRange === 'function') {
          opts.onStatus?.(`在线补拉 ${baseSym} ${c.tf || '1H'} K 线…`);
          const res = await cdCore.fetchSymbolRange(baseSym, c.tf || '1H', c.opened - 140 * tfSec, c.closed + 40 * tfSec);
          const arr = (res?.bars || [])
            .filter(b => b && Number.isFinite(b.time) && b.open > 0 && b.high > 0 && b.low > 0 && b.close > 0)
            .map(b => [Math.round(b.time), +b.open, Math.max(+b.high, +b.open, +b.close, +b.low), Math.min(+b.low, +b.open, +b.close, +b.high), +b.close]);
          if (arr.length > 1) mk = { bars: arr, dataSource: res?.source || 'crypto-online' };
        }
        if (!mk) {
          const fetchSym = /^[A-Z0-9]{2,24}(USDT|BUSD|USDC)$/.test(c.sym) ? c.sym : `${baseSym}USDT`;
          mk = await fetchLiveCandles(fetchSym, c.opened, c.closed, opts.onStatus, { preferOnline: true, refPrice: c.avg });
        }
        const bars = mk.bars || [];
        if (bars.length > 1) {
          const snap = ts => {
            let best = bars[0][0], bestD = Math.abs(best - ts);
            for (const b of bars) {
              if (b[0] === ts) return ts;
              const d = Math.abs(b[0] - ts);
              if (d < bestD) { bestD = d; best = b[0]; }
            }
            return best;
          };
          const opened = snap(c.opened);
          const closed = Math.max(opened, snap(c.closed));
          const legs = Array.isArray(c.legs) ? c.legs.map(l => ({ ...l, t: Math.min(closed, Math.max(opened, l.t)) })) : c.legs;
          mk = { ...mk, opened, closed, legs };
        }
      } else {
        mk = await fetchLiveCandles(c.sym, c.opened, c.closed, opts.onStatus, { preferOnline: true, refPrice: c.avg });
      }
      const updated = Hc().normalize({ ...c, ...mk, barsStatus: 'ready', _editedAt: Date.now() });
      cases.set(updated.id, updated);
      await dbPut([updated]).catch(() => {});
      invalidateCaches();
      if (opts.genQuestions && !questionsOf(updated).length) {
        addQuestions(updated, Qc().suggestedKinds(updated, pathOf(updated), activeFlags(updated)));
      }
      updateGlobalBadges();
      return updated;
    } catch (err) {
      const failed = { ...c, barsError: err?.message || '拉取失败', _editedAt: Date.now() };
      cases.set(failed.id, failed);
      await dbPut([failed]).catch(() => {});
      throw err;
    }
  }

  async function handleImportFiles(fileList) {
    const files = [...(fileList || [])];
    if (!files.length) return;
    if (files.length === 1 && files[0].name.toLowerCase().endsWith('.json')) {
      const r = await importJsonFile(files[0], m => root.showToast?.(m, 'info', 1500));
      root.showToast?.(`✓ 新增 ${r.additions} 笔，更新 ${r.updated} 笔${r.skipped.length ? `，跳过 ${r.skipped.length}` : ''}`, 'ok', 3000);
      renderStudio();
      return;
    }
    const entries = [];
    let jsonCount = 0;
    for (const f of files) {
      const lo = f.name.toLowerCase();
      if (lo.endsWith('.zip')) {
        const buf = await f.arrayBuffer();
        const unzipped = await Qc().unzipCsvEntries(buf, f.name);
        entries.push(...unzipped);
      } else if (lo.endsWith('.csv')) {
        entries.push({ name: f.name, text: await f.text() });
      } else if (lo.endsWith('.json')) {
        await importJsonFile(f, m => root.showToast?.(m, 'info', 1500));
        jsonCount++;
      }
    }
    if (!entries.length) {
      if (jsonCount) { renderStudio(); return; }
      throw Error('请选择币安导出的 .zip / .csv，或本工具导出的 .json 备份文件');
    }
    const parsed = Qc().parseBinanceCsvFiles(entries);
    if (!parsed.trades.length) throw Error('未在 CSV 中识别出已平仓的合约交易（请确认导出的是「交易历史」或「仓位历史」）');
    openBinanceImportModal(parsed, files.length);
  }

  async function importJsonFile(file, onStatus) {
    const H = Hc();
    const doc = JSON.parse(await file.text());
    const skipped = [];
    const hydrateRows = async rows => {
      const out = [];
      for (let i = 0; i < rows.length; i++) {
        const row = { ...rows[i] };
        for (const k of ['opened', 'closed']) if (typeof row[k] === 'string') { const ts = Date.parse(row[k]); if (!Number.isFinite(ts)) throw Error('成交时间格式无效：' + row[k]); row[k] = Math.floor(ts / 1000); }
        const known = cases.get(`live-${row.sym}-${row.opened}-${row.dir}`);
        let patch = null;
        if (known && known.closed === row.closed && (known.minutes?.length || known.bars?.length)) patch = known.minutes ? { minutes: known.minutes } : { bars: known.bars, dataSource: known.dataSource };
        else {
          try { patch = await fetchLiveCandles(row.sym, row.opened, row.closed, m => onStatus?.(`${m} (${i + 1}/${rows.length})`)); }
          catch { skipped.push(`${row.sym} ${dt(row.opened, true)}`); continue; }
        }
        out.push(H.normalize({ ...row, source: 'live', ...patch }));
      }
      return out;
    };
    let items;
    if (Array.isArray(doc)) items = await hydrateRows(doc);
    else if (doc.format === 'opportunity-practice-v2') items = H.fromSessions(doc.sessions || []);
    else if (doc.format === 'holding-library-v1' || doc.format === 'holding-library-v2') items = [...(doc.cases || []).map(H.normalize), ...H.fromSessions(doc.sessions || [])];
    else if (doc.format === 'holding-live-v1') items = await hydrateRows(doc.cases || []);
    else throw Error('支持导入：复盘案例.json、备份 JSON、实盘 /live 导出、成交卡数组或练习导出');
    if (!items.length) throw Error(skipped.length ? `跳过 ${skipped.length} 题，暂无可导入的完整案例` : '文件中没有带行情的完整案例');
    const additions = items.filter(c => !cases.has(c.id)).length;
    const prev = (doc.format === 'holding-library-v1' || doc.format === 'holding-library-v2') ? doc.progress : null;
    await dbPut(items).catch(() => {});
    for (const c of items) cases.set(c.id, c);
    invalidateCaches();
    if (prev) {
      progress.notes = { ...prev.notes, ...progress.notes };
      progress.curation = { ...prev.curation, ...progress.curation };
      const known = new Set(progress.runs.map(r => r.id + '|' + r.at));
      progress.runs = progress.runs.concat((prev.runs || []).filter(r => !known.has(r.id + '|' + r.at))).sort((a, b) => b.at - a.at);
    }
    if (Array.isArray(doc.questions)) for (const q of doc.questions) if (!questions.has(q.id)) questions.set(q.id, q);
    saveProgress(); saveQuestions();
    ensureAutoQuestions(); updateGlobalBadges();
    return { items, additions, updated: items.length - additions, skipped };
  }

  function exportBackupJson() {
    const data = { format: 'holding-library-v2', exportedAt: new Date().toISOString(), cases: [...cases.values()], progress, questions: [...questions.values()], logicTags };
    downloadText(JSON.stringify(data), 'holding-backup-' + Date.now() + '.json', 'application/json');
    root.showToast?.(`已导出完整备份（${cases.size} 笔交易 · ${questions.size} 道题）`, 'ok', 2200);
  }
  const downloadText = (text, name, type = 'text/markdown') => MS.downloadText(name, text, type);
  async function copyText(text, msg) { await MS.copyText(text); root.showToast?.(msg, 'ok', 2000); }
  function getCurrentQueryBars(opts = {}) {
    const tailLimit = Number(opts.tailLimit) || 220;
    if (Array.isArray(opts.bars) && opts.bars.length) {
      const idx = Number.isInteger(opts.barIdx) ? Math.min(opts.barIdx, opts.bars.length - 1) : opts.bars.length - 1;
      const last = opts.bars[idx];
      const t = Array.isArray(last) ? last[0] : (last?.time ?? last?.t);
      return { bars: opts.bars, bar: last ? (Array.isArray(last) ? { time: t, close: last[4] } : last) : null, barIdx: idx, t0: opts.t0 ?? t };
    }
    if (typeof root.getVisibleRightBar === 'function') {
      try {
        const vis = root.getVisibleRightBar(tailLimit);
        if (vis && Array.isArray(vis.bars) && vis.bars.length) {
          return {
            bars: vis.bars,
            bar: vis.bar || vis.bars[vis.bars.length - 1],
            barIdx: Number.isInteger(vis.barIdx) ? vis.barIdx : (vis.bars.length - 1),
            t0: vis.t0 ?? vis.bar?.time ?? null,
            sym: vis.sym,
            tf: vis.tf,
          };
        }
      } catch {}
    }
    if (typeof curBar !== 'function' || typeof prBars !== 'function') return { bars: [], bar: null, barIdx: -1, t0: null };
    const bar = curBar();
    if (!bar) return { bars: [], bar: null, barIdx: -1, t0: null };
    const bars = prBars(-Infinity, bar.time, { tailLimit });
    return { bars, bar, barIdx: bars.length - 1, t0: bar.time };
  }

  // ==================== 小图：走势缩略图 / 权益曲线 ====================
  function caseBars15(c) {
    if (c.source === 'live' && Array.isArray(c.minutes) && c.minutes.length) return Hc().group15(c.minutes);
    return Array.isArray(c.bars) ? c.bars : [];
  }
  function thumbSvg(c, path, h = 110) {
    const bars = caseBars15(c);
    if (bars.length < 3) return '';
    const ia = Math.max(0, bars.findLastIndex(b => b[0] <= c.opened));
    const iz = Math.max(ia, bars.findLastIndex(b => b[0] <= c.closed));
    let seg = bars.slice(Math.max(0, ia - 20), Math.min(bars.length, iz + 21));
    const off = Math.max(0, ia - 20);
    const step = Math.max(1, Math.ceil(seg.length / 240));
    const pts = [];
    for (let i = 0; i < seg.length; i += step) pts.push({ i, b: seg[i] });
    if (pts[pts.length - 1].i !== seg.length - 1) pts.push({ i: seg.length - 1, b: seg[seg.length - 1] });
    const lo = Math.min(...seg.map(b => b[3]), c.avg, c.exit), hi = Math.max(...seg.map(b => b[2]), c.avg, c.exit);
    const W = 840, pad = 8, span = hi - lo || 1;
    const X = i => pad + (W - pad * 2) * (i / Math.max(1, seg.length - 1));
    const Y = p => pad + (h - pad * 2) * (1 - (p - lo) / span);
    const xa = X(ia - off), xz = X(iz - off);
    const line = pts.map(p => `${X(p.i).toFixed(1)},${Y(p.b[4]).toFixed(1)}`).join(' ');
    const im = path ? bars.findLastIndex(b => b[0] <= path.mfeTs) - off : -1;
    const win = c.pnl >= 0;
    return `<svg viewBox="0 0 ${W} ${h}" class="qbs-thumb" role="img" aria-label="走势缩略图">
      <rect x="${xa.toFixed(1)}" y="0" width="${Math.max(2, xz - xa).toFixed(1)}" height="${h}" fill="${win ? 'var(--qb-svg-win-fill,rgba(73,214,173,.10))' : 'var(--qb-svg-loss-fill,rgba(255,135,148,.10))'}"/>
      <line x1="0" x2="${W}" y1="${Y(c.avg).toFixed(1)}" y2="${Y(c.avg).toFixed(1)}" stroke="var(--qb-sky,#88bbff)" stroke-dasharray="4 4" stroke-width="1"/>
      <line x1="0" x2="${W}" y1="${Y(c.exit).toFixed(1)}" y2="${Y(c.exit).toFixed(1)}" stroke="var(--qb-warn,#efbb6b)" stroke-dasharray="4 4" stroke-width="1"/>
      <polyline points="${line}" fill="none" stroke="var(--qb-svg-line,#c9d6e6)" stroke-width="1.4"/>
      <circle cx="${xa.toFixed(1)}" cy="${Y(c.avg).toFixed(1)}" r="4.5" fill="var(--qb-sky,#88bbff)"/>
      <circle cx="${xz.toFixed(1)}" cy="${Y(c.exit).toFixed(1)}" r="4.5" fill="var(--qb-warn,#efbb6b)"/>
      ${im >= 0 && path?.mfeR > 0.3 ? `<circle cx="${X(im).toFixed(1)}" cy="${Y(path.mfePx).toFixed(1)}" r="4" fill="none" stroke="var(--qb-up,#49d6ad)" stroke-width="2"/>` : ''}
    </svg>`;
  }
  function equitySvg(points, h = 128) {
    if (!points.length) return '';
    const vals = [0, ...points.map(p => p.cum)];
    const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1, W = 1120, pad = 12;
    const X = i => pad + (W - pad * 2) * (i / Math.max(1, points.length));
    const Y = v => pad + (h - pad * 2) * (1 - (v - lo) / span);
    const step = Math.max(1, Math.ceil(points.length / 260));
    const linePts = [`${X(0).toFixed(1)},${Y(0).toFixed(1)}`];
    let peakI = 0, troughI = 0;
    for (let i = 0; i < points.length; i++) {
      if (points[i].cum > points[peakI].cum) peakI = i;
      if (points[i].cum < points[troughI].cum) troughI = i;
      if (i % step === 0 || i === points.length - 1) linePts.push(`${X(i + 1).toFixed(1)},${Y(points[i].cum).toFixed(1)}`);
    }
    let dots = '';
    if (points.length <= 60) {
      dots = points.map((p, i) => `<circle cx="${X(i + 1).toFixed(1)}" cy="${Y(p.cum).toFixed(1)}" r="${p.flagged ? 5.5 : 4}" fill="${p.flagged ? 'var(--qb-down,#ff8794)' : (p.pnl >= 0 ? 'var(--qb-up,#49d6ad)' : 'var(--qb-muted,#97a8be)')}"><title>${dt(p.t)} ${signed(p.pnl)}U${p.flagged ? ' · 有违规' : ''}</title></circle>`).join('');
    } else {
      const keyIdx = [...new Set([peakI, troughI, points.length - 1])];
      dots = keyIdx.map(i => {
        const p = points[i];
        const fill = i === peakI ? 'var(--qb-up,#49d6ad)' : i === troughI ? 'var(--qb-down,#ff8794)' : 'var(--qb-sky,#88bbff)';
        return `<circle cx="${X(i + 1).toFixed(1)}" cy="${Y(p.cum).toFixed(1)}" r="4.5" fill="${fill}"><title>${dt(p.t)} 累计 ${signed(p.cum)}U</title></circle>`;
      }).join('');
    }
    return `<svg viewBox="0 0 ${W} ${h}" class="qbs-equity">
      <line x1="0" x2="${W}" y1="${Y(0).toFixed(1)}" y2="${Y(0).toFixed(1)}" stroke="var(--qb-svg-zero,#3a4a5e)" stroke-dasharray="3 4"/>
      <polyline points="${linePts.join(' ')}" fill="none" stroke="var(--qb-sky,#88bbff)" stroke-width="2.2"/>
      ${dots}
    </svg>`;
  }
  const pathBadge = c => {
    if (c?.replaySpot) return `<span class="qb-pill accent" title="手动复盘点选的典型点位/经验">⭐ 典型点位</span>`;
    const t = Qc().classifyPath(pathOf(c), { hasBars: hasBars(c) });
    return `<span class="qb-pill ${t.tone}" title="${esc(t.problem)}">${t.icon} ${esc(t.label)}</span>`;
  };
  const stageDot = c => ['<span class="qb-stage s0" title="未复盘">○</span>', '<span class="qb-stage s1" title="已定性">◐</span>', '<span class="qb-stage s2" title="已提炼">●</span>'][Math.min(2, stageOf(c))];

  // ==================== 样式 ====================
  function ensureStyles() {
    if (document.getElementById('qbankUnifiedStyle')) return;
    const st = document.createElement('style');
    st.id = 'qbankUnifiedStyle';
    st.textContent = `
      :root{--qb-up:#49d6ad;--qb-down:#ff8794;--qb-warn:#efbb6b;--qb-sky:#88bbff;--qb-muted:#97a8be;--qb-well:#0c121a;--qb-well2:#0e1520;--qb-track:#1a2534;--qb-line:#223042;--qb-line-dash:#263547;--qb-svg-line:#c9d6e6;--qb-svg-zero:#3a4a5e;--qb-svg-win-fill:rgba(73,214,173,.10);--qb-svg-loss-fill:rgba(255,135,148,.10)}
      .qb-up{color:var(--up,#49d6ad)}.qb-down{color:var(--down,#ff8794)}.qb-warn{color:var(--qb-warn)}.qb-accent{color:var(--qb-sky)}.qb-dim{color:var(--muted,#97a8be);font-size:12px}
      .qb-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.qb-between{justify-content:space-between}
      .qb-pill{font-size:11px;font-weight:500;padding:1px 7px;border-radius:4px;background:rgba(136,187,255,.14);color:#88bbff;white-space:nowrap}
      .qb-pill.live{background:rgba(196,165,255,.16);color:#c4a5ff}.qb-pill.up{background:rgba(73,214,173,.15);color:#49d6ad}
      .qb-pill.down{background:rgba(255,135,148,.16);color:#ff8794}.qb-pill.warn{background:rgba(239,187,107,.16);color:#efbb6b}
      .qb-pill.dim{background:rgba(148,163,184,.12);color:var(--muted,#97a8be)}.qb-pill.accent{background:rgba(136,187,255,.14);color:#88bbff}
      .qb-seg{display:inline-flex;background:#0b1119;border:1px solid #253447;border-radius:7px;padding:2px;gap:2px;flex-wrap:wrap}
      .qb-seg button{background:transparent;border:none;color:#97a8be;padding:4px 9px;border-radius:5px;cursor:pointer;font-size:12px}
      .qb-seg button.active{background:rgba(136,187,255,.2);color:#e3ebf5;font-weight:600}
      .qb-btn{background:#192434;color:#e3ebf5;border:1px solid #2e4056;border-radius:7px;padding:5px 10px;cursor:pointer;font-size:12.5px;display:inline-flex;align-items:center;gap:4px;font-family:inherit}
      .qb-btn:hover{border-color:#5387c2;background:#1d314a;color:#cbe2ff}.qb-btn:disabled{opacity:.45;cursor:default}
      .qb-btn.primary{background:#88bbff;color:#081827;border-color:transparent;font-weight:650}.qb-btn.primary:hover{background:#b5d6ff;color:#081827}
      .qb-btn.ok{background:#153c33;border-color:#2b7a66;color:#7ef0cd;font-weight:600}.qb-btn.ok:hover{background:#1b4f43}
      .qb-btn.wide{width:100%;justify-content:center;padding:8px 10px}.qb-btn.sm{padding:3px 8px;font-size:11.5px}
      .qb-input{background:#0c121a;color:#e3ebf5;border:1px solid #2a394b;border-radius:6px;padding:5px 8px;font-size:12.5px;font-family:inherit;min-width:0}
      .qb-alert{padding:8px 11px;background:rgba(239,187,107,.11);border:1px solid rgba(239,187,107,.35);border-radius:8px;color:#efbb6b;font-size:12px;line-height:1.5}
      .qb-chip{background:#121b27;border:1px solid #2a394b;color:#c4d0de;border-radius:999px;padding:3px 10px;font-size:12px;cursor:pointer;font-family:inherit}
      .qb-chip:hover{border-color:#5387c2}.qb-chip.on{background:#1b3352;border-color:#5b8fd0;color:#e3f0ff;font-weight:600}
      .qb-chip.bad.on{background:#3a1820;border-color:#c45566;color:#ffd3d9}.qb-chip.sug{border-style:dashed;border-color:#efbb6b}
      .qb-stage{font-size:13px}.qb-stage.s0{color:#6b7c92}.qb-stage.s1{color:#efbb6b}.qb-stage.s2{color:#49d6ad}
      .qb-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(112px,1fr));gap:8px;background:#0e1520;border:1px solid #223042;border-radius:10px;padding:10px 12px}
      .qb-stats div{display:grid;gap:2px}.qb-stats small{font-size:11px;color:#97a8be}.qb-stats b{font-size:16px}
      .qbs-thumb{width:100%;height:auto;max-height:132px;display:block;background:#0c121a;border:1px solid #1f2b3a;border-radius:8px}
      .qbs-equity{width:100%;height:auto;max-height:140px;display:block;background:#0c121a;border:1px solid #1f2b3a;border-radius:8px}

      .qbs-side{display:flex;flex-direction:column;gap:10px;font-variant-numeric:tabular-nums}
      .qbs-side-box{background:rgba(15,23,34,.65);border:1px solid #253140;border-radius:10px;padding:10px 11px;display:flex;flex-direction:column;gap:8px}
      .qbs-tasks{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
      .qbs-tasks button{background:#0e1520;border:1px solid #243243;border-radius:8px;padding:7px 4px;cursor:pointer;color:#e3ebf5;display:grid;gap:2px;text-align:center}
      .qbs-tasks button:hover{border-color:#4a7ab0}.qbs-tasks small{font-size:10.5px;color:#97a8be}.qbs-tasks b{font-size:16px}
      .qbs-side-item{background:#0e1520;border:1px solid #223042;border-radius:8px;padding:8px 9px;display:flex;flex-direction:column;gap:5px}

      .qb-backdrop{position:fixed;inset:0;background:rgba(4,8,14,.74);z-index:1200;display:flex;align-items:center;justify-content:center;padding:calc(14px + env(safe-area-inset-top,0px)) calc(14px + env(safe-area-inset-right,0px)) calc(14px + env(safe-area-inset-bottom,0px)) calc(14px + env(safe-area-inset-left,0px))}
      .qb-modal{background:#121923;color:#e3ebf5;border:1px solid #2b3a4d;border-radius:14px;width:min(880px,96vw);max-height:88dvh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 64px rgba(0,0,0,.55)}
      .qb-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-bottom:1px solid #223042;background:#0e1520}
      .qb-head h3{margin:0;font-size:15.5px;display:flex;align-items:center;gap:8px}
      .qb-body{padding:14px 16px;overflow:auto;display:flex;flex-direction:column;gap:11px}
      .qb-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:10px}
      .qb-card{background:#16202e;border:1px solid #253345;border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:6px}
      .qb-score{font-size:16px;font-weight:750;color:#88bbff}

      #qbankStudioRoot{--qbs-sat:env(safe-area-inset-top,0px);--qbs-sab:env(safe-area-inset-bottom,0px);--qbs-sal:env(safe-area-inset-left,0px);--qbs-sar:env(safe-area-inset-right,0px);position:fixed;inset:0;height:100dvh;z-index:1080;background:#0c1016;color:#e3ebf5;display:flex;flex-direction:column;font-variant-numeric:tabular-nums;overflow:hidden;overscroll-behavior:contain}
      #qbankStudioRoot[hidden]{display:none}
      .qbs-top{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:calc(9px + var(--qbs-sat)) calc(18px + var(--qbs-sar)) 9px calc(18px + var(--qbs-sal));border-bottom:1px solid #253140;background:#0f1621;flex-shrink:0}
      .qbs-nav{display:flex;gap:4px;background:#0b1018;border:1px solid #253140;border-radius:9px;padding:3px}
      .qbs-nav button{background:transparent;border:1px solid transparent;border-radius:6px;padding:5px 12px;font-size:13px;color:#97a8be;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
      .qbs-nav button:hover{color:#e3ebf5;background:#172233}.qbs-nav button.active{background:#1b2e48;color:#d6e9ff;border-color:#3b6394;font-weight:600}
      .qbs-badge{font-size:11px;padding:0 6px;border-radius:999px;background:#24354c;color:#88bbff;font-weight:600}.qbs-badge.hot{background:#473116;color:#efbb6b}
      .qbs-sub{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 18px;border-bottom:1px solid #1e2938;background:#0d131c;flex-shrink:0;flex-wrap:wrap}
      .qbs-main{flex:1;min-height:0;display:grid;grid-template-columns:330px minmax(0,1fr);overflow:hidden}
      .qbs-main.single{display:block;overflow:auto}
      .qbs-aside{border-right:1px solid #223042;padding:12px 14px calc(12px + var(--qbs-sab));display:flex;flex-direction:column;gap:9px;overflow:auto;background:#0e141e}
      .qbs-work{padding:16px 22px calc(40px + var(--qbs-sab));overflow:auto;min-width:0}
      .qbs-main.single .qbs-work{max-width:1240px;margin:0 auto}
      .qbs-panel{background:#121923;border:1px solid #253140;border-radius:12px;padding:13px 16px;margin-bottom:13px}
      .qbs-panel h3{margin:0 0 8px;font-size:14.5px}
      .qbs-panel.step{border-left:3px solid #3b6394}.qbs-panel.step.done{border-left-color:#49d6ad}
      .qbs-item{display:block;width:100%;text-align:left;padding:9px 10px;border-radius:8px;background:transparent;border:1px solid transparent;border-bottom-color:#1f2a38;color:#e3ebf5;cursor:pointer;font-family:inherit}
      .qbs-item:hover{background:#141e2b}.qbs-item.active{background:#17273b;border-color:#3c6596}
      .qbs-grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
      .qbs-field{display:grid;gap:4px;flex:1;min-width:118px;font-size:12px;color:#97a8be}
      .qbs-field input,.qbs-field select,.qbs-field textarea{width:100%;background:#0c121a;color:#e3ebf5;border:1px solid #2a394b;border-radius:6px;padding:6px 8px;font-size:13px;font-family:inherit}
      .qbs-qrow{display:grid;grid-template-columns:repeat(4,1fr);gap:7px;margin:6px 0}
      .qbs-qbtn{padding:7px 6px;border-radius:7px;background:#141d29;border:1px solid #263547;color:#e3ebf5;cursor:pointer;font-size:12px;font-family:inherit}
      .qbs-qbtn.active.up{background:#12372c;border-color:#49d6ad}.qbs-qbtn.active.accent{background:#162f4d;border-color:#88bbff}
      .qbs-qbtn.active.warn{background:#3e2d12;border-color:#efbb6b}.qbs-qbtn.active.down{background:#401a22;border-color:#ff8794}
      .qbs-flag{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:7px 10px;border-radius:8px;background:#1a1414;border:1px solid #4a2a2f;margin-top:6px}
      .qbs-flag.info{background:#121a24;border-color:#24364b}.qbs-flag.dismissed{opacity:.5}
      table.qbs-tbl{width:100%;border-collapse:collapse;font-size:12.5px}
      table.qbs-tbl th,table.qbs-tbl td{padding:7px 10px;border-bottom:1px solid #1e2938;text-align:left;white-space:nowrap}
      table.qbs-tbl th{color:#97a8be;background:#0f1620;font-size:11.5px}
      table.qbs-tbl td.num,table.qbs-tbl th.num{text-align:right}
      table.qbs-tbl tr.clickable{cursor:pointer}table.qbs-tbl tr.clickable:hover{background:#19283c}table.qbs-tbl tr.sel{background:#1b2e48}
      .qbs-day{background:#121923;border:1px solid #253140;border-radius:12px;margin-bottom:14px;overflow:hidden}
      .qbs-day-head{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 14px;background:#0f1722;border-bottom:1px solid #1e2938;flex-wrap:wrap}
      .qbs-trow{display:grid;grid-template-columns:22px 92px 1fr auto;gap:10px;align-items:center;padding:9px 14px;cursor:pointer}
      .qbs-trow:hover{background:#16212f}
      .qbs-link{padding:2px 14px 2px 46px;font-size:11.5px;color:#efbb6b;border-left:2px dashed #4a3a1f;margin-left:24px}
      .qbs-link.calm{color:#6b7c92;border-left-color:#26323f}
      .qbs-insight{background:#0e1520;border:1px solid #223042;border-radius:10px;padding:10px 12px;cursor:pointer}
      .qbs-insight:hover{border-color:#4a7ab0}
      .qbs-kbd{font-size:10.5px;padding:0 5px;border:1px solid #3a4a5e;border-radius:4px;color:#97a8be;margin-left:3px}
      .qbs-ib-tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px;align-items:center}
      .qbs-ib-tags .tg-pill{font-size:10px;padding:0 5px;line-height:1.45}
      .qbs-ib-tag-miss{font-size:10px;padding:0 5px;line-height:1.45;border-radius:4px;border:1px dashed #6b4e24;color:#efbb6b;background:rgba(239,187,107,.08)}
      .qbs-ib-tag-more{font-size:10px;color:#8ea1b8}
      .qbs-tag-box{display:flex;flex-direction:column;gap:8px;margin-top:8px;padding:10px 12px;border-radius:9px;background:#0e1520;border:1px solid #223042;cursor:pointer;transition:border-color .14s ease,background-color .14s ease}
      .qbs-tag-box:hover{border-color:#3c6596;background:#111a28}
      .qbs-tag-row{display:flex;align-items:flex-start;gap:9px;font-size:12.5px}
      .qbs-tag-lbl{flex:0 0 42px;font-size:11.5px;font-weight:600;color:#8ea1b8;padding-top:2px}
      .qbs-tag-pills{flex:1;min-width:0;display:flex;flex-wrap:wrap;gap:5px;align-items:center}
      .qbs-tag-pills .tg-pill{font-size:11.5px;padding:2px 8px}
      .qbs-tag-empty{font-size:11.5px;color:#7e92a9;border:1px dashed #324357;border-radius:5px;padding:1px 8px}
      .qbs-tag-empty.warn{color:#efbb6b;border-color:#6b4e24;background:rgba(239,187,107,.08)}
      .qbs-tag-note{font-size:12px;color:#c3d1e2;line-height:1.45;word-break:break-word}

      :root[data-theme="light"]{--qb-up:#089981;--qb-down:#e11d48;--qb-warn:#b45309;--qb-sky:#2563eb;--qb-muted:#64748b;--qb-well:#f8fafc;--qb-well2:#f1f5f9;--qb-track:#e2e8f0;--qb-line:#e2e8f0;--qb-line-dash:#cbd5e1;--qb-svg-line:#334155;--qb-svg-zero:#cbd5e1;--qb-svg-win-fill:rgba(8,153,129,.12);--qb-svg-loss-fill:rgba(225,29,72,.10)}
      :root[data-theme="light"] .qb-pill,:root[data-theme="light"] .qb-pill.accent{background:#dbeafe;color:#1d4ed8}
      :root[data-theme="light"] .qb-pill.live{background:#ede9fe;color:#6d28d9}
      :root[data-theme="light"] .qb-pill.up{background:#d1fae5;color:#047857}
      :root[data-theme="light"] .qb-pill.down{background:#ffe4e6;color:#be123c}
      :root[data-theme="light"] .qb-pill.warn{background:#fef3c7;color:#b45309}
      :root[data-theme="light"] .qb-pill.dim{background:#e2e8f0;color:#475569}
      :root[data-theme="light"] .qb-seg{background:#eef2f7;border-color:#cbd5e1}
      :root[data-theme="light"] .qb-seg button{color:#475569}
      :root[data-theme="light"] .qb-seg button.active{background:#ffffff;color:#1d4ed8;box-shadow:0 1px 2px rgba(15,23,42,.08)}
      :root[data-theme="light"] .qb-btn{background:#ffffff;color:#0f172a;border-color:#cbd5e1}
      :root[data-theme="light"] .qb-btn:hover{border-color:#2563eb;background:#eff6ff;color:#1d4ed8}
      :root[data-theme="light"] .qb-btn.primary{background:#2563eb;color:#ffffff;border-color:transparent}
      :root[data-theme="light"] .qb-btn.primary:hover{background:#1d4ed8;color:#ffffff}
      :root[data-theme="light"] .qb-btn.ok{background:#ecfdf5;border-color:#6ee7b7;color:#047857}
      :root[data-theme="light"] .qb-btn.ok:hover{background:#d1fae5}
      :root[data-theme="light"] .qb-input{background:#ffffff;color:#0f172a;border-color:#cbd5e1}
      :root[data-theme="light"] .qb-alert{background:#fffbeb;border-color:#fde68a;color:#92400e}
      :root[data-theme="light"] .qb-chip{background:#f8fafc;border-color:#cbd5e1;color:#334155}
      :root[data-theme="light"] .qb-chip:hover{border-color:#2563eb}
      :root[data-theme="light"] .qb-chip.on{background:#dbeafe;border-color:#2563eb;color:#1e40af}
      :root[data-theme="light"] .qb-chip.bad.on{background:#ffe4e6;border-color:#e11d48;color:#9f1239}
      :root[data-theme="light"] .qb-chip.sug{border-color:#d97706}
      :root[data-theme="light"] .qb-stage.s0{color:#94a3b8}
      :root[data-theme="light"] .qb-stage.s1{color:#d97706}
      :root[data-theme="light"] .qb-stage.s2{color:#089981}
      :root[data-theme="light"] .qb-stats{background:#f8fafc;border-color:#e2e8f0}
      :root[data-theme="light"] .qb-stats small{color:#64748b}
      :root[data-theme="light"] .qbs-thumb,:root[data-theme="light"] .qbs-equity{background:#f8fafc;border-color:#e2e8f0}
      :root[data-theme="light"] .qbs-side-box{background:#ffffff;border-color:#e2e8f0}
      :root[data-theme="light"] .qbs-tasks button{background:#f8fafc;border-color:#e2e8f0;color:#0f172a}
      :root[data-theme="light"] .qbs-tasks button:hover{border-color:#2563eb;background:#eff6ff}
      :root[data-theme="light"] .qbs-tasks small{color:#64748b}
      :root[data-theme="light"] .qbs-side-item{background:#f8fafc;border-color:#e2e8f0}
      :root[data-theme="light"] .qb-backdrop{background:rgba(15,23,42,.38)}
      :root[data-theme="light"] .qb-modal{background:#ffffff;color:#0f172a;border-color:#cbd5e1;box-shadow:0 24px 64px rgba(15,23,42,.2)}
      :root[data-theme="light"] .qb-head{background:#f8fafc;border-bottom-color:#e2e8f0}
      :root[data-theme="light"] .qb-card{background:#f8fafc;border-color:#e2e8f0}
      :root[data-theme="light"] .qb-score{color:#2563eb}
      :root[data-theme="light"] #qbankStudioRoot{background:#f8fafc;color:#0f172a}
      :root[data-theme="light"] .qbs-top{background:#ffffff;border-bottom-color:#e2e8f0}
      :root[data-theme="light"] .qbs-nav{background:#eef2f7;border-color:#cbd5e1}
      :root[data-theme="light"] .qbs-nav button{color:#475569}
      :root[data-theme="light"] .qbs-nav button:hover{color:#0f172a;background:#e2e8f0}
      :root[data-theme="light"] .qbs-nav button.active{background:#ffffff;color:#1d4ed8;border-color:#93c5fd;box-shadow:0 1px 2px rgba(15,23,42,.06)}
      :root[data-theme="light"] .qbs-badge{background:#dbeafe;color:#1d4ed8}
      :root[data-theme="light"] .qbs-badge.hot{background:#fef3c7;color:#b45309}
      :root[data-theme="light"] .qbs-sub{background:#f1f5f9;border-bottom-color:#e2e8f0}
      :root[data-theme="light"] .qbs-aside{background:#ffffff;border-right-color:#e2e8f0}
      :root[data-theme="light"] .qbs-panel{background:#ffffff;border-color:#e2e8f0;box-shadow:0 1px 3px rgba(15,23,42,.04)}
      :root[data-theme="light"] .qbs-panel.step{border-left-color:#2563eb}
      :root[data-theme="light"] .qbs-panel.step.done{border-left-color:#089981}
      :root[data-theme="light"] .qbs-item{color:#0f172a;border-bottom-color:#e2e8f0}
      :root[data-theme="light"] .qbs-item:hover{background:#f1f5f9}
      :root[data-theme="light"] .qbs-item.active{background:#eff6ff;border-color:#93c5fd}
      :root[data-theme="light"] .qbs-field{color:#475569}
      :root[data-theme="light"] .qbs-field input,:root[data-theme="light"] .qbs-field select,:root[data-theme="light"] .qbs-field textarea{background:#ffffff;color:#0f172a;border-color:#cbd5e1}
      :root[data-theme="light"] .qbs-qbtn{background:#f8fafc;border-color:#cbd5e1;color:#0f172a}
      :root[data-theme="light"] .qbs-qbtn.active.up{background:#d1fae5;border-color:#089981;color:#065f46}
      :root[data-theme="light"] .qbs-qbtn.active.accent{background:#dbeafe;border-color:#2563eb;color:#1e40af}
      :root[data-theme="light"] .qbs-qbtn.active.warn{background:#fef3c7;border-color:#d97706;color:#92400e}
      :root[data-theme="light"] .qbs-qbtn.active.down{background:#ffe4e6;border-color:#e11d48;color:#9f1239}
      :root[data-theme="light"] .qbs-flag{background:#fff1f2;border-color:#fecdd3}
      :root[data-theme="light"] .qbs-flag.info{background:#f1f5f9;border-color:#cbd5e1}
      :root[data-theme="light"] table.qbs-tbl th,:root[data-theme="light"] table.qbs-tbl td{border-bottom-color:#e2e8f0}
      :root[data-theme="light"] table.qbs-tbl th{background:#f1f5f9;color:#475569}
      :root[data-theme="light"] table.qbs-tbl tr.clickable:hover{background:#eff6ff}
      :root[data-theme="light"] table.qbs-tbl tr.sel{background:#dbeafe}
      :root[data-theme="light"] .qbs-day{background:#ffffff;border-color:#e2e8f0}
      :root[data-theme="light"] .qbs-day-head{background:#f8fafc;border-bottom-color:#e2e8f0}
      :root[data-theme="light"] .qbs-trow:hover{background:#f1f5f9}
      :root[data-theme="light"] .qbs-link{color:#b45309;border-left-color:#fcd34d}
      :root[data-theme="light"] .qbs-link.calm{color:#64748b;border-left-color:#cbd5e1}
      :root[data-theme="light"] .qbs-insight{background:#f8fafc;border-color:#e2e8f0}
      :root[data-theme="light"] .qbs-insight:hover{border-color:#2563eb}
      :root[data-theme="light"] .qbs-kbd{border-color:#cbd5e1;color:#64748b;background:#f8fafc}
      .qb-btn.primary .qbs-kbd,:root[data-theme="light"] .qb-btn.primary .qbs-kbd{color:inherit;border-color:color-mix(in srgb,currentColor 45%,transparent);background:color-mix(in srgb,currentColor 10%,transparent)}
      :root[data-theme="light"] .qbs-ib-tag-miss{border-color:#d97706;color:#b45309;background:#fffbeb}
      :root[data-theme="light"] .qbs-ib-tag-more{color:#64748b}
      :root[data-theme="light"] .qbs-tag-box{background:#f8fafc;border-color:#e2e8f0}
      :root[data-theme="light"] .qbs-tag-box:hover{border-color:#2563eb;background:#eff6ff}
      :root[data-theme="light"] .qbs-tag-lbl{color:#475569}
      :root[data-theme="light"] .qbs-tag-empty{color:#64748b;border-color:#cbd5e1}
      :root[data-theme="light"] .qbs-tag-empty.warn{color:#b45309;border-color:#f59e0b;background:#fffbeb}
      :root[data-theme="light"] .qbs-tag-note{color:#334155}
      @media(max-width:960px){.qbs-main{grid-template-columns:1fr;overflow:auto}.qbs-aside{border-right:none;border-bottom:1px solid var(--qb-line);max-height:300px}.qbs-grid2{grid-template-columns:1fr}.qbs-qrow{grid-template-columns:repeat(2,1fr)}}
    `;
    document.head.appendChild(st);
  }

  // ==================== 一、右侧栏「题库」Tab：今日任务 + RAG ====================
  let _sideRagDir = 0, _sideRagRes = null;
  async function renderSideTab() {
    ensureStyles();
    const host = document.getElementById('qbankSideHost');
    if (!host) return;
    await syncStore();
    await ensureLogic();
    const ct = getCounts();
    const rag = _sideRagRes;
    const rel = rag ? relatedRules(rag.matches) : [];
    host.innerHTML = `<div class="qbs-side">
      <div class="qbs-tasks">
        <button type="button" data-go="ledger"><small>待复盘实盘</small><b class="${ct.toReview.length ? 'qb-warn' : ''}">${ct.toReview.length}</b></button>
        <button type="button" data-go="train"><small>今日待练</small><b class="qb-accent">${ct.due.length}</b></button>
        <button type="button" data-go="inbox"><small>收件箱推荐</small><b>${ct.recommended.length}</b></button>
      </div>
      <div class="qb-row">
        <button type="button" class="qb-btn primary" style="flex:1;justify-content:center" id="qbsSideTrain" ${ct.due.length ? '' : 'disabled'}>🎯 开始今日训练（${Math.min(ct.due.length, DAILY_TRAIN)} 题）</button>
        <button type="button" class="qb-btn" id="qbsSideOpen">实盘档案</button>
      </div>
      ${reminderHtml()}
      ${!ct.live.length ? `<div class="qb-alert">个人实盘只存在本机浏览器，定期导入币安 CSV/ZIP 会自动去重合并。<div class="qb-row" style="margin-top:6px"><label class="qb-btn sm primary">📥 导入币安 CSV/ZIP<input type="file" id="qbsSideImport" accept=".json,.csv,.zip" multiple hidden></label><button type="button" class="qb-btn sm" id="qbsSideAdd">+ 录入实盘</button></div></div>` : ''}
      <div class="qbs-side-box">
        <div class="qb-row qb-between"><b style="font-size:13px">🪞 历史镜像（相似 K 线）</b>
          <div class="qb-seg" id="qbsSideDir">${[[0, '双向'], [1, '多'], [-1, '空']].map(([d, l]) => `<button type="button" data-d="${d}" class="${_sideRagDir === d ? 'active' : ''}">${l}</button>`).join('')}</div></div>
        <div class="qb-row" style="gap:6px">
          <button type="button" class="qb-btn wide" id="qbsSideMatch">⚡ 匹配当前主图 K 线</button>
          <button type="button" class="qb-btn primary" id="qbsSideMirrorOpen" title="展开右侧历史镜像抽屉同屏对照">同屏 ↗</button>
        </div>
        <div id="qbsSideMirrorHost">
          ${!rag ? '<div class="qb-dim">停在主图任意 K 线上点击匹配，查看相似历史盘面的客观演化分布与同屏对照。</div>'
            : !rag.matches.length ? `<div class="qb-dim">题库 ${rag.poolSize} 题中暂无相似度 ≥25% 的题目。</div>`
            : `<div class="qb-row qb-between" style="background:var(--qb-well);padding:7px 9px;border-radius:7px;border:1px solid var(--qb-line)">
                <span>参考比例 <b class="${rag.summary.winRate >= 0.5 ? 'qb-up' : 'qb-down'}">${pct(rag.summary.winRate)}</b>（${rag.summary.wins}盈/${rag.summary.losses}亏）</span>
                <span>平均 <b class="${clr(rag.summary.avgR)}">${rag.summary.avgR != null ? signed(rag.summary.avgR) + 'R' : '—'}</b></span></div>
              ${rel.length ? `<div class="qb-alert">📏 相关规则：${rel.slice(0, 3).map(r => `<b>${esc(r.label)}</b>（相似题中违反 ${r.n} 次）`).join('；')}</div>` : ''}
              ${rag.matches.slice(0, 5).map((m, i) => `<div class="qbs-side-item">
                <div class="qb-row qb-between"><span><b>${esc(m.case.sym)}</b> <span class="${m.case.dir === 1 ? 'qb-up' : 'qb-down'}">${sideStr(m.case.dir)}</span> ${pathBadge(m.case)}</span><b class="qb-accent">${m.score}%</b></div>
                <div class="qb-dim">${dt(m.case.opened, m.case.tf === '1D')} · <b class="${clr(m.case.pnl)}">${signed(m.case.pnl)}${m.case.source === 'live' ? 'U' : ''}</b></div>
                <div class="qb-row" style="gap:5px"><button type="button" class="qb-btn sm primary" data-rd="${i}">🎯 主图盲练</button><button type="button" class="qb-btn sm" data-rr="${i}">📊 主图复盘</button></div>
              </div>`).join('')}`}
        </div>
      </div>
    </div>`;
    host.querySelectorAll('[data-go]').forEach(b => b.onclick = () => openStudio({ tab: b.dataset.go }));
    document.getElementById('qbsSideTrain').onclick = () => startTraining();
    document.getElementById('qbsSideOpen').onclick = () => openStudio({ tab: 'ledger' });
    document.getElementById('qbsSideAdd')?.addEventListener('click', () => openLiveFormModal(null));
    document.getElementById('qbsSideImport')?.addEventListener('change', async e => {
      if (!e.target.files?.length) return;
      try { await handleImportFiles(e.target.files); }
      catch (err) { root.showToast?.('⚠ ' + err.message, 'warn', 3500); }
      e.target.value = '';
    });
    host.querySelectorAll('#qbsSideDir button').forEach(b => b.onclick = () => { _sideRagDir = Number(b.dataset.d); runSideRag(); });
    document.getElementById('qbsSideMatch').onclick = runSideRag;
    document.getElementById('qbsSideMirrorOpen')?.addEventListener('click', () => openRag({ dir: _sideRagDir }));
    host.querySelectorAll('[data-rd]').forEach(b => b.onclick = () => launchMainPractice(rag.matches[+b.dataset.rd].case));
    host.querySelectorAll('[data-rr]').forEach(b => b.onclick = () => launchMainReplay(rag.matches[+b.dataset.rr].case));
  }
  async function runSideRag() {
    const q = getCurrentQueryBars();
    if (!q.bar || q.bars.length < 6) { root.showToast?.('⚠ 当前图表 K 线不足', 'warn'); return; }
    const mirrorHost = document.getElementById('qbsSideMirrorHost');
    if (root.MirrorDrawer?.renderInlinePanel && mirrorHost) {
      const blind = typeof trLocked === 'function' && trLocked();
      const revealed = typeof TR !== 'undefined' && TR.active && !!TR.revealed;
      await root.MirrorDrawer.renderInlinePanel(mirrorHost, {
        mode: (typeof TR !== 'undefined' && TR.active) ? 'practice' : 'main',
        sym: q.sym || (typeof currentSym !== 'undefined' ? currentSym : ''),
        tf: q.tf || (typeof activeTF !== 'undefined' ? activeTF : '1D'),
        bars: q.bars,
        barIdx: q.barIdx,
        t0: q.t0,
        dir: _sideRagDir,
        blind,
        revealed,
        sessionId: (typeof TR !== 'undefined' && TR.active) ? (TR.archiveId ?? null) : null,
        topK: 4,
      });
      return;
    }
    _sideRagRes = Qc().searchSimilar(q.bars, [...cases.values()], { dir: _sideRagDir, topK: 6, minScore: 25, progress, excludeSym: typeof currentSym !== 'undefined' ? currentSym : null, excludeTs: q.bar.time, featureCache: featCache, onlyApproved: true });
    renderSideTab();
  }
  function relatedRules(matches = []) {
    const cnt = new Map();
    for (const m of matches) for (const r of Qc().violatedSet(noteOf(m.case), flagsOf(m.case))) cnt.set(r, (cnt.get(r) || 0) + 1);
    return [...cnt.entries()].map(([id, n]) => ({ id, n, label: ruleLabel(id) })).sort((a, b) => b.n - a.n);
  }
  // 开仓前提醒：基于最近一笔实盘的真实时间
  function reminderHtml() {
    const live = liveList();
    if (!live.length) return '';
    const last = live.slice().sort((a, b) => b.closed - a.closed)[0];
    const nowSec = Date.now() / 1000, gapMin = (nowSec - last.closed) / 60;
    const msgs = [];
    if (last.pnl < 0 && gapMin < 60) msgs.push(`上一笔 ${last.sym} 亏损平仓仅 ${Math.round(gapMin)} 分钟 → 冷却期未过`);
    if (gapMin < 1440 && Qc().classifyPath(pathOf(last)).id === 'giveback') msgs.push(`上一笔 ${last.sym} 浮盈大回吐平仓不到 24 小时 → 处于强制冷静期`);
    return msgs.length ? `<div class="qb-alert">⏰ 开仓前提醒：${msgs.map(esc).join('；')}</div>` : '';
  }

  // ==================== 二、工作台壳 ====================
  const S = {
    open: false, tab: 'ledger', ledgerView: 'overview', period: 'all', dim: 'bySignal', ledgerFilter: null, tradeId: null,
    tradeSearch: '', tradeFilter: 'all', tradeLimit: 80, overviewLimit: 60, timelineLimit: 15,
    inboxMode: 'recommended', inboxCursor: null, inboxSession: null, inboxKinds: {}, trainFilter: 'due', ruleId: null,
  };
  function closeStudio() {
    if (!S.open) return;
    S.open = false;
    const el = document.getElementById('qbankStudioRoot');
    if (el) { el.hidden = true; el.innerHTML = ''; }
    renderSideTab();
  }
  async function openStudio(opts = {}) {
    ensureStyles(); closeModal();
    await syncStore();
    await ensureLogic();
    S.open = true;
    const tabAlias = { workbench: 'ledger', bank: 'train', stats: 'ledger' };
    if (opts.tab) {
      S.tab = tabAlias[opts.tab] || opts.tab;
      if (opts.tab === 'stats') S.ledgerView = 'overview';
    }
    if (opts.caseId && cases.has(opts.caseId)) {
      const c = cases.get(opts.caseId);
      if (c.source === 'live') { S.tab = 'ledger'; S.ledgerView = 'trade'; S.tradeId = c.id; }
      else if (statusOf(c) === 'approved') { S.tab = 'train'; }
      else { S.tab = 'inbox'; S.inboxCursor = c.id; S.inboxSession = c.sessionId ?? null; }
    }
    if (opts.sessionId != null) { S.tab = 'inbox'; S.inboxSession = opts.sessionId; S.inboxCursor = null; }
    if (opts.drill && opts.caseId) { launchMainPractice(cases.get(opts.caseId)); return; }
    const mount = document.getElementById('qbankStudioRoot');
    if (!mount) return;
    mount.hidden = false;
    renderStudio();
  }
  function renderStudio() {
    const mount = document.getElementById('qbankStudioRoot');
    if (!mount || !S.open) return;
    const ct = getCounts();
    const nav = [
      ['ledger', '实盘档案', ct.toReview.length ? `${ct.toReview.length} 待复盘` : ct.live.length, ct.toReview.length > 0],
      ['inbox', '收件箱', ct.recommended.length, false],
      ['train', '题库训练', ct.due.length ? `${ct.due.length} 待练` : questions.size, ct.due.length > 0],
      ['lessons', '经验库', '', false],
    ];
    mount.innerHTML = `
      <div class="qbs-top">
        <div class="qb-row" style="gap:12px">
          <button type="button" class="qb-btn" id="qbsBack">← 返回主图 <span class="qbs-kbd">Esc</span></button>
          <div class="qbs-nav">${nav.map(([id, l, b, hot]) => `<button type="button" class="${S.tab === id ? 'active' : ''}" data-tab="${id}">${l}${b !== '' ? `<span class="qbs-badge ${hot ? 'hot' : ''}">${b}</span>` : ''}</button>`).join('')}</div>
        </div>
        <div class="qb-row">
          <button type="button" class="qb-btn primary" id="qbsAdd">+ 录入实盘</button>
          <label class="qb-btn" title="支持多选导入币安合约交易历史/仓位历史 .zip / .csv，或本工具 .json 备份">📥 导入 CSV/ZIP<input type="file" id="qbsFile" accept=".json,.csv,.zip" multiple hidden></label>
          <button type="button" class="qb-btn" id="qbsExport">备份</button>
          <button type="button" class="qb-btn" id="qbsTheme" title="切换浅色/深色主题" aria-label="切换深浅色主题">${document.documentElement.dataset.theme === 'light' ? '☾ 暗色' : '☀ 亮色'}</button>
        </div>
      </div>
      <div id="qbsBody" style="flex:1;min-height:0;display:flex;flex-direction:column"></div>`;
    document.getElementById('qbsBack').onclick = closeStudio;
    mount.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { S.tab = b.dataset.tab; renderStudio(); });
    document.getElementById('qbsAdd').onclick = () => openLiveFormModal(null);
    document.getElementById('qbsExport').onclick = exportBackupJson;
    document.getElementById('qbsTheme').onclick = () => {
      const mainBtn = document.getElementById('themeBtn');
      if (mainBtn) { mainBtn.click(); return; }
      const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('chanlun.theme.v1', next); } catch {}
      syncStudioThemeBtn();
    };
    document.getElementById('qbsFile').addEventListener('change', async e => {
      if (!e.target.files?.length) return;
      try { await handleImportFiles(e.target.files); }
      catch (err) { root.showToast?.('⚠ ' + err.message, 'warn', 3600); }
      e.target.value = '';
    });
    if (S.tab === 'ledger') renderLedger();
    else if (S.tab === 'inbox') renderInbox();
    else if (S.tab === 'train') renderTrain();
    else renderLessons();
  }
  const body = () => document.getElementById('qbsBody');

  // ==================== 三、实盘档案 ====================
  const DIMS = [
    ['bySignal', '入场信号'], ['byLogic', '入场逻辑'], ['byPath', '走势类型'], ['byFlag', '自动标记'],
    ['byQuadrant', '定性'], ['bySym', '品种'], ['byDir', '方向'], ['byHold', '持仓时长'], ['byHour', '开仓时段'],
  ];
  function periodLiveList() {
    const all = liveList();
    if (!S.period || S.period === 'all') return all;
    const now = Date.now() / 1000;
    if (S.period === '30d') return all.filter(c => c.closed >= now - 30 * 86400);
    if (S.period === '90d') return all.filter(c => c.closed >= now - 90 * 86400);
    if (S.period === '365d') return all.filter(c => c.closed >= now - 365 * 86400);
    if (/^\d{4}$/.test(S.period)) return all.filter(c => Qc().dayKey(c.opened).startsWith(S.period));
    return all;
  }
  function renderLedger() {
    const allLive = liveList();
    const years = [...new Set(allLive.map(c => Qc().dayKey(c.opened).slice(0, 4)))].sort((a, b) => b.localeCompare(a));
    if (S.period !== 'all' && !['30d', '90d', '365d'].includes(S.period) && !years.includes(S.period)) S.period = 'all';
    const live = periodLiveList();
    const readyN = live.filter(hasBars).length;
    const missingN = live.length - readyN;
    const periodOpts = [['all', `全部 ${allLive.length}`], ['30d', '近30天'], ['90d', '近90天'], ...years.map(y => [y, y + '年'])];
    body().innerHTML = `
      <div class="qbs-sub">
        <div class="qb-row">
          <div class="qb-seg">${[['overview', '📊 总览'], ['timeline', '🗓 时间线'], ['trade', '📄 逐笔档案']].map(([v, l]) => `<button type="button" data-lv="${v}" class="${S.ledgerView === v ? 'active' : ''}">${l}</button>`).join('')}</div>
          ${allLive.length > 8 ? `<div class="qb-seg">${periodOpts.map(([k, l]) => `<button type="button" data-per="${k}" class="${S.period === k ? 'active' : ''}">${l}</button>`).join('')}</div>` : ''}
        </div>
        <div class="qb-row">
          <span class="qb-dim">当前 ${live.length} 笔 · K线 ${readyN}/${live.length} · 已复盘 ${live.filter(c => stageOf(c) >= 1).length}</span>
          ${missingN > 0 ? `<button type="button" class="qb-btn sm primary" id="qbsBatchBars">☁ 批量补 K 线 / 出题（缺 ${missingN}）</button>` : ''}
        </div>
      </div>
      <div class="qbs-main ${S.ledgerView === 'trade' ? '' : 'single'}" id="qbsLedgerMain"></div>`;
    body().querySelectorAll('[data-lv]').forEach(b => b.onclick = () => { S.ledgerView = b.dataset.lv; renderLedger(); });
    body().querySelectorAll('[data-per]').forEach(b => b.onclick = () => { S.period = b.dataset.per; S.ledgerFilter = null; S.overviewLimit = 60; S.timelineLimit = 15; S.tradeLimit = 80; renderLedger(); });
    document.getElementById('qbsBatchBars')?.addEventListener('click', () => openBatchHydrateModal(live));
    if (!allLive.length) {
      document.getElementById('qbsLedgerMain').innerHTML = `<div class="qbs-work"><div class="qbs-panel" style="text-align:center;padding:36px"><h3>还没有实盘记录</h3><p class="qb-dim">点右上角「📥 导入 CSV/ZIP」可直接多选拖入币安导出的合约交易历史或仓位历史（支持 .zip / .csv，自动去重合并），或点「+ 录入实盘」。</p></div></div>`;
      return;
    }
    if (!live.length) {
      document.getElementById('qbsLedgerMain').innerHTML = `<div class="qbs-work"><div class="qbs-panel" style="text-align:center;padding:28px"><div class="qb-dim">该时间范围内暂无实盘交易，请切换其他年份或「全部」。</div></div></div>`;
      return;
    }
    if (S.ledgerView === 'overview') renderLedgerOverview();
    else if (S.ledgerView === 'timeline') renderLedgerTimeline();
    else renderLedgerTrade();
  }

  function tradeRowsTable(list) {
    return `<table class="qbs-tbl"><thead><tr><th></th><th>开仓</th><th>品种</th><th>方向</th><th class="num">盈亏 U</th><th>走势类型</th><th>信号 / 逻辑</th><th>自动标记</th></tr></thead><tbody>
      ${list.map(c => {
        const meta = noteOf(c), f = featOf(c);
        const sig = (meta.signals?.length ? meta.signals : f?.allLabels || []).slice(0, 2).join('、');
        const lg = (meta.logicTags || []).slice(0, 2).join('、');
        return `<tr class="clickable" data-open="${esc(c.id)}"><td>${stageDot(c)}</td><td>${dt(c.opened)}</td><td><b>${esc(c.sym)}</b></td><td class="${c.dir === 1 ? 'qb-up' : 'qb-down'}">${sideStr(c.dir)}</td>
          <td class="num ${clr(c.pnl)}">${signed(c.pnl)}</td><td>${pathBadge(c)}</td><td class="qb-dim">${esc([sig, lg].filter(Boolean).join(' · ') || '—')}</td>
          <td>${activeFlags(c).filter(x => x.ruleId).map(x => `<span class="qb-pill down">${esc(x.label)}</span>`).join(' ') || '<span class="qb-dim">—</span>'}</td></tr>`;
      }).join('')}</tbody></table>`;
  }
  function bindOpenTrade(scope) {
    scope.querySelectorAll('[data-open]').forEach(el => el.onclick = () => { S.tradeId = el.dataset.open; S.ledgerView = 'trade'; renderLedger(); });
  }

  function renderLedgerOverview() {
    const main = document.getElementById('qbsLedgerMain');
    const live = periodLiveList();
    const st = Qc().liveLedgerStats(live, ctxAll());
    const k = st.kpi;
    const rows = st[S.dim] || [];
    const filtered = S.ledgerFilter ? live.filter(c => S.ledgerFilter.ids.includes(c.id)).slice().reverse() : live.slice().reverse();
    const shown = filtered.slice(0, S.overviewLimit);
    main.innerHTML = `<div class="qbs-work">
      <div class="qbs-panel">
        <div class="qb-stats">
          ${kpi('笔数', `${k.n}（${k.wins}胜 ${k.losses}负）`)}
          ${kpi('胜率', pct(k.winRate), k.winRate >= 0.5 ? 'qb-up' : 'qb-down')}
          ${kpi('净盈亏', signed(k.net) + ' U', clr(k.net))}
          ${kpi('平均盈 / 平均亏', `${fmt(k.avgWin, 0)} / ${fmt(k.avgLoss, 0)}`)}
          ${kpi('盈亏比', k.payoff != null ? k.payoff.toFixed(2) : '—')}
          ${kpi('最大连亏', `${k.maxStreak} 笔`)}
          ${kpi('最大回撤', fmt(k.maxDd, 0) + ' U', 'qb-down')}
          ${kpi('平均持仓', durTxt(k.avgHoldSec))}
          ${kpi('合规率（已复盘）', k.reviewed ? `${pct(k.complianceRate)}（${k.compliant}/${k.reviewed}）` : '待复盘')}
        </div>
        <div style="margin-top:10px">
          <div class="qb-row qb-between" style="margin-bottom:4px">
            <span class="qb-dim">${st.equity.length <= 60 ? '按平仓顺序累计盈亏 · <span class="qb-down">●</span> 有违规或自动标记的交易' : `按平仓顺序累计盈亏（共 ${st.equity.length} 笔，绿点最高 / 红点最低 / 蓝点最新）`}</span>
            ${st.equity.length > 1 ? '<button type="button" class="qb-btn sm" id="qbsEqZoomBtn" title="放大查看资金曲线与回撤子图">⤢ 放大查看</button>' : ''}
          </div>
          <div id="qbsEqZoomWrap" style="${st.equity.length > 1 ? 'cursor:zoom-in;' : ''}" title="${st.equity.length > 1 ? '点击放大查看资金曲线' : ''}">${equitySvg(st.equity)}</div>
        </div>
      </div>
      ${st.insights.length ? `<div class="qbs-grid2" style="margin-bottom:13px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))">
        ${st.insights.map((x, i) => `<div class="qbs-insight" data-ins="${i}"><div class="qb-dim">${esc(x.title)}</div><div style="margin-top:4px;font-size:13.5px">${esc(x.text)}</div></div>`).join('')}</div>` : ''}
      <div class="qbs-panel">
        <div class="qb-row qb-between"><h3 style="margin:0">分组统计 <small class="qb-dim">点击一行筛选下方逐笔列表</small></h3>
          <div class="qb-seg">${DIMS.map(([id, l]) => `<button type="button" data-dim="${id}" class="${S.dim === id ? 'active' : ''}">${l}</button>`).join('')}</div></div>
        <div style="max-height:360px;overflow:auto;margin-top:8px"><table class="qbs-tbl"><thead><tr><th>${esc(DIMS.find(d => d[0] === S.dim)?.[1] || '')}</th><th class="num">笔数</th><th class="num">胜 / 负</th><th class="num">胜率</th><th class="num">合计 U</th><th class="num">平均 U</th></tr></thead><tbody>
          ${rows.map((g, i) => `<tr class="clickable ${S.ledgerFilter?.key === S.dim + ':' + g.key ? 'sel' : ''}" data-g="${i}"><td><b>${esc(g.label)}</b></td><td class="num">${g.n}</td><td class="num"><span class="qb-up">${g.wins}</span> / <span class="qb-down">${g.losses}</span></td><td class="num">${pct(g.winRate)}</td><td class="num ${clr(g.pnl)}">${signed(g.pnl)}</td><td class="num ${clr(g.avg)}">${signed(g.avg)}</td></tr>`).join('') || '<tr><td colspan="6" class="qb-dim">暂无</td></tr>'}
        </tbody></table></div>
        ${S.dim === 'byLogic' && rows.length === 1 && rows[0].key === '__none' ? '<div class="qb-dim" style="margin-top:6px">还没有给实盘打「入场逻辑」标签，去逐笔档案里点选即可按逻辑统计胜率。</div>' : ''}
      </div>
      <div class="qbs-panel">
        <div class="qb-row qb-between"><h3 style="margin:0">逐笔（${filtered.length} 笔）${S.ledgerFilter ? `· 筛选：${esc(S.ledgerFilter.label)}` : '（最新在前）'}</h3>${S.ledgerFilter ? '<button type="button" class="qb-btn sm" id="qbsClrF">✕ 清除筛选</button>' : ''}</div>
        <div style="overflow:auto;margin-top:8px">${tradeRowsTable(shown)}</div>
        ${filtered.length > shown.length ? `<div style="text-align:center;margin-top:10px"><button type="button" class="qb-btn sm" id="qbsOvMore">显示更多（还有 ${filtered.length - shown.length} 笔）</button></div>` : ''}
      </div>
    </div>`;
    const openQbEq = () => {
      if (st.equity.length < 2) return;
      window.openEquityCurveModal?.({
        title: '实盘累计资金曲线',
        subtitle: `共 ${k.n} 笔 · 胜率 ${pct(k.winRate)} · 净盈亏 ${signed(k.net)}U`,
        mode: 'pnl',
        base: 0,
        xUnit: '笔',
        points: [
          { x: 0, y: 0, delta: 0, label: '起点' },
          ...st.equity.map((p, i) => ({
            x: i + 1,
            y: Number(p.cum) || 0,
            delta: Number(p.pnl) || 0,
            label: p.t ? dt(p.t) : `第${i + 1}笔`,
            meta: `第 ${i + 1} 笔 · 单笔 ${signed(p.pnl)}U${p.flagged ? ' · 有违规/标记' : ''}`,
            flagged: !!p.flagged,
          })),
        ],
      });
    };
    document.getElementById('qbsEqZoomBtn')?.addEventListener('click', openQbEq);
    document.getElementById('qbsEqZoomWrap')?.addEventListener('click', openQbEq);
    main.querySelectorAll('[data-dim]').forEach(b => b.onclick = () => { S.dim = b.dataset.dim; renderLedgerOverview(); });
    main.querySelectorAll('[data-g]').forEach(tr => tr.onclick = () => {
      const g = rows[+tr.dataset.g], key = S.dim + ':' + g.key;
      S.ledgerFilter = S.ledgerFilter?.key === key ? null : { key, label: `${DIMS.find(d => d[0] === S.dim)[1]} = ${g.label}`, ids: g.ids };
      S.overviewLimit = 60;
      renderLedgerOverview();
    });
    main.querySelectorAll('[data-ins]').forEach(el => el.onclick = () => {
      const x = st.insights[+el.dataset.ins];
      if (!x.group) return;
      S.dim = x.group;
      const g = (st[x.group] || []).find(r => r.key === x.key);
      if (g) S.ledgerFilter = { key: x.group + ':' + g.key, label: `${DIMS.find(d => d[0] === x.group)[1]} = ${g.label}`, ids: g.ids };
      S.overviewLimit = 60;
      renderLedgerOverview();
    });
    document.getElementById('qbsClrF')?.addEventListener('click', () => { S.ledgerFilter = null; renderLedgerOverview(); });
    document.getElementById('qbsOvMore')?.addEventListener('click', () => { S.overviewLimit += 100; renderLedgerOverview(); });
    bindOpenTrade(main);
  }

  function renderLedgerTimeline() {
    const main = document.getElementById('qbsLedgerMain');
    const days = Qc().groupTradesByDay(periodLiveList());
    const shownDays = days.slice(0, S.timelineLimit);
    const ctx = ctxAll();
    main.innerHTML = `<div class="qbs-work">${shownDays.map((d, di) => {
      const sm = Qc().dailySummary(d, ctx);
      return `<div class="qbs-day">
        <div class="qbs-day-head">
          <div class="qb-row"><b style="font-size:15px">${d.date}</b><span class="qb-dim">${sm.n} 笔 · ${sm.wins} 胜 ${sm.losses} 负</span><b class="${clr(sm.pnl)}">${signed(sm.pnl)} U</b>
            ${sm.worst ? `<span class="qb-pill down">最大扣分：${esc(sm.worst[0])}</span>` : ''}${sm.reviewed < sm.n ? `<span class="qb-pill warn">待复盘 ${sm.n - sm.reviewed}</span>` : '<span class="qb-pill up">已全部复盘</span>'}</div>
          <button type="button" class="qb-btn sm" data-md="${di}">复制当日总结 Markdown</button>
        </div>
        ${d.rows.map((r, i) => {
          const c = r.c;
          let link = '';
          if (i > 0 || r.prevClosed) {
            const parts = [];
            if (r.gapSec != null && r.prevClosed) parts.push(`距 ${esc(r.prevClosed.sym)} ${sideStr(r.prevClosed.dir)}单平仓 ${durTxt(r.gapSec)}${r.prevClosed.pnl < 0 ? '（亏损）' : ''}${r.prevClosed.dir !== c.dir ? ' · 反手' : ''}`);
            if (r.overlaps.length) parts.push(`开仓时仍持有 ${r.overlaps.map(x => esc(x.sym) + sideStr(x.dir)).join('、')}`);
            const hot = activeFlags(c).some(f => f.ruleId);
            if (parts.length) link = `<div class="qbs-link ${hot ? '' : 'calm'}">${parts.join(' · ')}</div>`;
          }
          return `${link}<div class="qbs-trow" data-open="${esc(c.id)}">
            <span>${stageDot(c)}</span><span class="qb-dim">${hm(c.opened)} → ${hm(c.closed)}</span>
            <span class="qb-row"><b>${esc(c.sym)}</b><span class="${c.dir === 1 ? 'qb-up' : 'qb-down'}">${sideStr(c.dir)}</span>${pathBadge(c)}${activeFlags(c).filter(f => f.ruleId).map(f => `<span class="qb-pill down">${esc(f.label)}</span>`).join('')}</span>
            <b class="${clr(c.pnl)}">${signed(c.pnl)} U</b>
          </div>`;
        }).join('')}
      </div>`;
    }).join('')}${days.length > shownDays.length ? `<div style="text-align:center;margin:12px 0"><button type="button" class="qb-btn" id="qbsTlMore">加载更多天数（还有 ${days.length - shownDays.length} 个交易日）</button></div>` : ''}</div>`;
    main.querySelectorAll('[data-md]').forEach(b => b.onclick = () => copyText(Qc().dailySummary(shownDays[+b.dataset.md], ctx).markdown, '已复制当日总结'));
    document.getElementById('qbsTlMore')?.addEventListener('click', () => { S.timelineLimit += 20; renderLedgerTimeline(); });
    bindOpenTrade(main);
  }

  function renderLedgerTrade() {
    const main = document.getElementById('qbsLedgerMain');
    const base = periodLiveList();
    const q = (S.tradeSearch || '').trim().toUpperCase();
    let list = base.filter(c => {
      if (q && !c.sym.includes(q) && !dt(c.opened, true).includes(q)) return false;
      if (S.tradeFilter === 'unrev') return stageOf(c) < 1;
      if (S.tradeFilter === 'big') return Math.abs(c.pnl || 0) >= 100;
      if (S.tradeFilter === 'bars') return hasBars(c);
      if (S.tradeFilter === 'nobars') return !hasBars(c);
      return true;
    });
    // 大量历史交易时最新在前更易找；少量（<=20 笔）保持开仓正序方便串复盘
    if (base.length > 20) list = list.slice().reverse();
    if (!S.tradeId || !cases.has(S.tradeId) || (list.length && !list.some(c => c.id === S.tradeId))) {
      S.tradeId = (list.find(c => stageOf(c) < 1) || list[0] || base[base.length - 1])?.id || null;
    }
    const shown = list.slice(0, S.tradeLimit);
    main.innerHTML = `<aside class="qbs-aside">
        ${base.length > 12 ? `<input class="qb-input" id="trAsideSearch" placeholder="搜品种或日期（如 SOL / 2026-12）" value="${esc(S.tradeSearch)}">
        <div class="qb-row" style="gap:4px">${[['all', '全部'], ['unrev', '待复盘'], ['big', '|盈亏|≥100'], ['bars', '有K线'], ['nobars', '待拉']].map(([k, l]) => `<button type="button" class="qb-chip ${S.tradeFilter === k ? 'on' : ''}" data-tf="${k}" style="font-size:11px;padding:2px 7px">${l}</button>`).join('')}</div>` : ''}
        <div class="qb-dim">${base.length > 20 ? `最新在前 · 共 ${list.length} 笔` : '按开仓时间正序'} · ○ 未复盘 ◐ 已定性 ● 已提炼</div>
        ${shown.map((c, i) => `<button type="button" class="qbs-item ${c.id === S.tradeId ? 'active' : ''}" data-open="${esc(c.id)}">
          <div class="qb-row qb-between"><span>${stageDot(c)} <span class="qb-dim">#${i + 1}</span> <b>${esc(c.sym)}</b> <span class="${c.dir === 1 ? 'qb-up' : 'qb-down'}">${sideStr(c.dir)}</span>${!hasBars(c) ? ' <span class="qb-dim" title="待拉K线">☁</span>' : ''}</span><b class="${clr(c.pnl)}">${signed(c.pnl)}</b></div>
          <div class="qb-row qb-between qb-dim" style="margin-top:3px"><span>${dt(c.opened)}</span>${activeFlags(c).filter(f => f.ruleId).length ? `<span class="qb-down">⚑ ${activeFlags(c).filter(f => f.ruleId).length}</span>` : ''}</div>
        </button>`).join('') || '<div class="qb-dim" style="padding:8px">没有符合筛选的交易</div>'}
        ${list.length > shown.length ? `<button type="button" class="qb-btn sm wide" id="trAsideMore">加载更多（还有 ${list.length - shown.length} 笔）</button>` : ''}
      </aside><section class="qbs-work" id="qbsDossier"></section>`;
    const inp = document.getElementById('trAsideSearch');
    if (inp) inp.oninput = e => { S.tradeSearch = e.target.value; S.tradeLimit = 80; renderLedgerTrade(); const el = document.getElementById('trAsideSearch'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } };
    main.querySelectorAll('[data-tf]').forEach(b => b.onclick = () => { S.tradeFilter = b.dataset.tf; S.tradeLimit = 80; renderLedgerTrade(); });
    document.getElementById('trAsideMore')?.addEventListener('click', () => { S.tradeLimit += 100; renderLedgerTrade(); });
    bindOpenTrade(main.querySelector('aside'));
    renderDossier(cases.get(S.tradeId));
  }

  function renderDossier(c) {
    const box = document.getElementById('qbsDossier');
    if (!box || !c) return;
    const Q = Qc();
    const meta = noteOf(c), p = pathOf(c), hasB = hasBars(c), pt = Q.classifyPath(p, { hasBars: hasB }), f = featOf(c), flags = flagsOf(c);
    const dismissed = new Set(meta.dismissedFlags || []);
    const vset = Q.violatedSet(meta, flags);
    const stage = stageOf(c);
    const lib = root.LogicLibrary?.list?.() || { taboos: [], patterns: [] };
    const ruleOpts = [...Q.CHECKLIST_RULES, ...lib.taboos];
    const autoSigs = f?.allLabels || [];
    const sigSel = Array.isArray(meta.signals) ? meta.signals : autoSigs;
    const allSigs = [...new Set([...autoSigs, ...sigSel, ...(root.QuickCore?.SIGNAL_CATALOG || []).flatMap(cat => cat.items.map(it => it.id))])];
    const suggestedTags = Q.suggestLogicTags(c.note || '');
    const tags = meta.logicTags || [];
    const qs = questionsOf(c);
    const sugKinds = Q.suggestedKinds(c, p, activeFlags(c));
    const of = meta.orderflow || {};
    const ref = meta.reflection || {};
    const rU = p ? (c.plan > 0 ? 'plan' : p.rSource) : '';
    const OF = [['oi', 'OI', ['上升', '走平', '下降']], ['spotCvd', '现货CVD', ['上升', '走平', '下降', '背离']], ['delta', '信号K Δ', ['买多', '卖多', '均衡']], ['mood', '心态', ['1', '2', '3', '4', '5']]];

    box.innerHTML = `
      <div class="qbs-panel">
        <div class="qb-row qb-between">
          <div>
            <div class="qb-row"><b style="font-size:19px">${esc(c.sym)} <span class="${c.dir === 1 ? 'qb-up' : 'qb-down'}">${sideStr(c.dir)}单</span></b>${pathBadge(c)}${stageDot(c)}<span class="qb-dim">${['未复盘', '已定性', '已提炼'][Math.min(2, stage)]}</span></div>
            <div class="qb-dim" style="margin-top:3px">${dt(c.opened)} → ${dt(c.closed)} · 持仓 ${durTxt(c.closed - c.opened)}${c.fee > 0 ? ` · 手续费 ${fmt(c.fee, 2)}U` : ''}${c.fillsCount > 1 ? ` · ${c.fillsCount} 笔成交` : ''} · 北京时间</div>
          </div>
          <div class="qb-row">
            <button type="button" class="qb-btn primary" id="dDrill">🎯 主图盲练</button>
            <button type="button" class="qb-btn" id="dReplay">📊 主图复盘</button>
            <button type="button" class="qb-btn" id="dEdit">编辑成交</button>
            <button type="button" class="qb-btn" id="dMd">复制 Markdown</button>
            <button type="button" class="qb-btn" id="dAi">AI 指令</button>
          </div>
        </div>
        <div class="qb-stats" style="margin-top:10px">
          ${kpi('开 → 平', `${px(c.avg)} → ${px(c.exit)}`)}
          ${kpi('最大数量', px(c.qty))}
          ${kpi('盈亏', signed(c.pnl) + ' U', clr(c.pnl))}
          ${kpi('最终 R' + (p?.rEstimated ? '（估算）' : ''), p ? signed(p.finalR) + 'R' : '—', clr(p?.finalR))}
          ${kpi('最大浮盈', p ? `${signed(p.mfeR, 1)}R${p.mfeU != null ? ` · ≈${fmt(p.mfeU, 0)}U` : ''}` : '—', 'qb-up')}
          ${kpi('最大浮亏', p ? `-${fmt(p.maeR, 1)}R` : '—', 'qb-down')}
          ${kpi('浮盈回吐', p && p.mfeR > 0.3 ? pct(Math.min(1, p.giveback)) : '—', p?.giveback >= 0.3 ? 'qb-warn' : '')}
          ${kpi('离场后同向再走', p?.postBars ? `${fmt(p.postFavR, 1)}R` : '—')}
        </div>
        ${hasB
          ? `<div style="margin-top:10px">${thumbSvg(c, p)}</div>
             <div class="qb-dim" style="margin-top:4px">15m 收盘线 · <span class="qb-accent">●</span> 开仓 <span class="qb-warn">●</span> 平仓 <span class="qb-up">○</span> 最大浮盈 · ${esc(pt.problem)}${p?.rEstimated ? ` · R 按 ${rU === 'atr' ? '1.5×入场前 ATR' : '1% 价格'} 估算（未记录止损），数量按最大数量估算` : ''}</div>`
          : `<div class="qb-alert" style="margin-top:10px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
               <div><b>☁ 尚未拉取该笔前后 200 根 15m K 线</b><div class="qb-dim" style="margin-top:2px">${c.barsError ? `上次尝试失败：${esc(c.barsError)}` : '拉取后即可自动计算最大浮盈/回吐/走势类型、提取入场信号、进入主图盲练与生成题目（只拉该笔区间前后 200 根）。'}</div></div>
               <button type="button" class="qb-btn primary" id="dFetchBars">⚡ 立即拉取 K 线（±200 根）</button>
             </div>`}
      </div>

      ${flags.length ? `<div class="qbs-panel"><h3>⚑ 自动标记 <small class="qb-dim">由成交时间与行情自动算出，确认后计入违规统计</small></h3>
        ${flags.map(fl => `<div class="qbs-flag ${fl.ruleId ? '' : 'info'} ${dismissed.has(fl.id) ? 'dismissed' : ''}">
          <div><b>${esc(fl.label)}</b>${fl.ruleId ? ` <span class="qb-pill dim">${esc(ruleLabel(fl.ruleId))}</span>` : ''}<div class="qb-dim">${esc(fl.detail)}</div></div>
          ${fl.ruleId ? `<button type="button" class="qb-btn sm" data-flag="${fl.id}">${dismissed.has(fl.id) ? '恢复' : '驳回'}</button>` : ''}
        </div>`).join('')}</div>` : ''}

      <div class="qbs-panel">
        <h3>入场信号与逻辑</h3>
        <div class="qb-dim">技术信号（自动识别已预选，可点选修正）</div>
        <div class="qb-row" style="margin:6px 0 10px">${allSigs.slice(0, 18).map(s => `<button type="button" class="qb-chip ${sigSel.includes(s) ? 'on' : ''}" data-sig="${esc(s)}">${esc(s)}</button>`).join('')}</div>
        <div class="qb-dim">入场逻辑（你自己的分类，用于按逻辑统计胜率；虚线框为根据备注推荐）</div>
        <div class="qb-row" style="margin-top:6px">${logicTags.map(t => `<button type="button" class="qb-chip ${tags.includes(t) ? 'on' : ''} ${!tags.includes(t) && suggestedTags.includes(t) ? 'sug' : ''}" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}
          <input class="qb-input" id="dNewTag" placeholder="+ 新逻辑标签，回车添加" style="width:170px"></div>
        <div class="qb-dim" style="margin-top:10px">原始备注：${esc(c.note || '无')}${c.question ? ` · <span class="qb-accent">${esc(c.question)}</span>` : ''}</div>
      </div>

      <div class="qbs-panel step ${stage >= 1 ? 'done' : ''}">
        <h3>① 定性</h3>
        <div class="qbs-qrow">${Q.QUALITY_OPTIONS.map(o => `<button type="button" class="qbs-qbtn ${o.tone} ${Q.quadrantOf(meta) === o.id ? 'active' : ''}" data-quad="${o.id}"><b>${esc(o.short)}</b><br><small>${esc(o.label)}</small></button>`).join('')}</div>
        <div class="qb-dim" style="margin-top:6px">违反的规则（自动标记已预选）</div>
        <div class="qb-row" style="margin-top:6px">${ruleOpts.map(r => `<button type="button" class="qb-chip bad ${vset.has(r.id) ? 'on' : ''}" data-rule="${esc(r.id)}" title="${esc(r.rule || '')}">${esc(r.title)}</button>`).join('')}</div>
        <details style="margin-top:8px" ${Object.values(of).some(Boolean) ? 'open' : ''}><summary class="qb-dim" style="cursor:pointer">订单流快照（选填，点选即可，用于统计「CVD 背离时开仓」等胜率）</summary>
          ${OF.map(([key, label, opts]) => `<div class="qb-row" style="margin-top:6px"><span class="qb-dim" style="width:64px">${label}</span>${opts.map(o => `<button type="button" class="qb-chip ${String(of[key] ?? '') === o ? 'on' : ''}" data-of="${key}" data-ov="${o}">${o}</button>`).join('')}</div>`).join('')}
        </details>
      </div>

      <div class="qbs-panel step ${ref.nextAction ? 'done' : ''}">
        <h3>② 反思</h3>
        <div class="qbs-grid2">
          <label class="qbs-field">做得好的 1 点<input id="dGood" value="${esc(ref.good || '')}" placeholder="值得保留的执行习惯"></label>
          <label class="qbs-field">核心问题<input id="dProb" value="${esc(ref.problem || '')}" placeholder="例如：BTC 回吐后 2 分钟就反手"></label>
        </div>
        <label class="qbs-field" style="margin-top:8px">下次如果……就……（会作为题目的参考答案）<input id="dNext" value="${esc(ref.nextAction || '')}" placeholder="如果大仓位回吐平仓，就 24 小时内不开新仓"></label>
        <label class="qbs-field" style="margin-top:8px">自由笔记<textarea id="dMemo" rows="2">${esc(meta.text || '')}</textarea></label>
      </div>

      <div class="qbs-panel step ${stage >= 2 ? 'done' : ''}">
        <h3>③ 提炼</h3>
        <div class="qb-dim">生成题目（虚线框为按走势类型推荐的决策点）</div>
        <div class="qb-row" style="margin-top:6px">${['entry', 'reentry', 'hold', 'exit'].map(k => {
          const has = qs.some(q => q.kind === k), kd = Q.DECISION_KINDS[k];
          return `<button type="button" class="qb-chip ${has ? 'on' : ''} ${!has && sugKinds.includes(k) ? 'sug' : ''}" data-kind="${k}" ${has ? 'disabled' : ''}>${kd.icon} ${kd.label}${has ? ' ✓' : ''}</button>`;
        }).join('')}<button type="button" class="qb-btn sm" id="dGenQ">生成所选题目</button></div>
        <div class="qb-dim" style="margin-top:10px">沉淀为规则（写入逻辑台「禁忌铁律 / 模式卡片」）</div>
        <div class="qb-row" style="margin-top:6px">
          <select class="qb-input" id="dRuleType"><option value="taboo">禁忌</option><option value="pattern">模式</option></select>
          <input class="qb-input" id="dRuleTitle" style="flex:1;min-width:200px" value="${esc(ref.nextAction || '')}" placeholder="规则标题">
          <button type="button" class="qb-btn sm" id="dRuleAdd">新建规则</button>
          <select class="qb-input" id="dRuleLink"><option value="">或关联已有规则…</option>${[...lib.taboos, ...lib.patterns].map(r => `<option value="${esc(r.id)}">${r.type === 'taboo' ? '禁忌' : '模式'} · ${esc(r.title)}</option>`).join('')}</select>
        </div>
        <div class="qb-row qb-between" style="margin-top:12px">
          <span class="qb-dim" id="dSaved">自动保存</span>
          <button type="button" class="qb-btn ok" id="dDone">✓ 标记已复盘，下一笔</button>
        </div>
      </div>
      <div id="dSim"></div>`;

    const save = (patch, rerender = false) => {
      setNote(c.id, patch);
      refreshQuestionsFor(c);
      const s = document.getElementById('dSaved'); if (s) s.textContent = '已保存 ' + new Date().toLocaleTimeString();
      updateGlobalBadges();
      if (rerender) renderLedgerTrade();
    };
    document.getElementById('dFetchBars')?.addEventListener('click', async e => {
      const btn = e.currentTarget; btn.disabled = true; btn.textContent = '正在拉取前后 200 根 15m K 线…';
      try {
        await hydrateCaseBars(c);
        root.showToast?.(`✓ 已拉取 ${c.sym} 前后 200 根 15m K 线`, 'ok', 2000);
        renderLedger();
      } catch (err) {
        root.showToast?.('⚠ ' + err.message, 'warn', 3500);
        renderLedgerTrade();
      }
    });
    document.getElementById('dDrill').onclick = () => launchMainPractice(c);
    document.getElementById('dReplay').onclick = () => launchMainReplay(c);
    document.getElementById('dEdit').onclick = () => openLiveFormModal(c);
    const mdExtra = { path: p, flags: activeFlags(c), ruleLabel };
    document.getElementById('dMd').onclick = () => copyText(Q.buildLiveMarkdown(c, noteOf(c), f, mdExtra), '已复制 Markdown');
    document.getElementById('dAi').onclick = () => copyText(Q.buildAiReviewPrompt(c, noteOf(c), f).replace(Q.buildLiveMarkdown(c, noteOf(c), f), Q.buildLiveMarkdown(c, noteOf(c), f, mdExtra)), '已复制 AI 复盘指令');
    box.querySelectorAll('[data-flag]').forEach(b => b.onclick = () => {
      const d = new Set(noteOf(c).dismissedFlags || []);
      d.has(b.dataset.flag) ? d.delete(b.dataset.flag) : d.add(b.dataset.flag);
      const fl = flags.find(x => x.id === b.dataset.flag);
      const v = new Set(noteOf(c).violated || []);
      if (fl?.ruleId && d.has(fl.id)) v.delete(fl.ruleId);
      save({ dismissedFlags: [...d], violated: [...v] }, true);
    });
    box.querySelectorAll('[data-sig]').forEach(b => b.onclick = () => {
      const cur = new Set(Array.isArray(noteOf(c).signals) ? noteOf(c).signals : autoSigs);
      cur.has(b.dataset.sig) ? cur.delete(b.dataset.sig) : cur.add(b.dataset.sig);
      b.classList.toggle('on'); save({ signals: [...cur] });
    });
    box.querySelectorAll('[data-tag]').forEach(b => b.onclick = () => {
      const cur = new Set(noteOf(c).logicTags || []);
      cur.has(b.dataset.tag) ? cur.delete(b.dataset.tag) : cur.add(b.dataset.tag);
      b.classList.toggle('on'); b.classList.remove('sug'); save({ logicTags: [...cur] });
    });
    document.getElementById('dNewTag').onkeydown = e => {
      if (e.key !== 'Enter') return;
      const t = e.target.value.trim(); if (!t) return;
      if (!logicTags.includes(t)) { logicTags.push(t); saveLogicTags(); }
      save({ logicTags: [...new Set([...(noteOf(c).logicTags || []), t])] }, true);
    };
    box.querySelectorAll('[data-quad]').forEach(b => b.onclick = () => {
      const q = Q.quadrantOf(noteOf(c)) === b.dataset.quad ? '' : b.dataset.quad;
      const stg = Math.max(q ? 1 : 0, stageOf(c) >= 2 ? 2 : 0);
      save({ quadrant: q, quality: undefined, stage: stg }, true);
    });
    box.querySelectorAll('[data-rule]').forEach(b => b.onclick = () => {
      const id = b.dataset.rule;
      const cur = new Set(noteOf(c).violated || []);
      const d = new Set(noteOf(c).dismissedFlags || []);
      const fromFlag = flags.find(x => x.ruleId === id);
      if (Q.violatedSet(noteOf(c), flags).has(id)) { cur.delete(id); if (fromFlag) d.add(fromFlag.id); }
      else { cur.add(id); if (fromFlag) d.delete(fromFlag.id); }
      save({ violated: [...cur], dismissedFlags: [...d] }, true);
    });
    box.querySelectorAll('[data-of]').forEach(b => b.onclick = () => {
      const cur = { ...(noteOf(c).orderflow || {}) };
      cur[b.dataset.of] = cur[b.dataset.of] === b.dataset.ov ? '' : b.dataset.ov;
      box.querySelectorAll(`[data-of="${b.dataset.of}"]`).forEach(x => x.classList.toggle('on', x.dataset.ov === cur[b.dataset.of]));
      save({ orderflow: cur });
    });
    const saveRef = () => save({ text: document.getElementById('dMemo').value, reflection: { good: document.getElementById('dGood').value, problem: document.getElementById('dProb').value, nextAction: document.getElementById('dNext').value } });
    ['dGood', 'dProb', 'dNext', 'dMemo'].forEach(id => { document.getElementById(id).oninput = saveRef; });
    const pickKinds = new Set(sugKinds.filter(k => !qs.some(q => q.kind === k)));
    box.querySelectorAll('[data-kind]:not([disabled])').forEach(b => {
      b.classList.toggle('on', pickKinds.has(b.dataset.kind));
      b.onclick = () => { pickKinds.has(b.dataset.kind) ? pickKinds.delete(b.dataset.kind) : pickKinds.add(b.dataset.kind); b.classList.toggle('on'); };
    });
    document.getElementById('dGenQ').onclick = async e => {
      if (!pickKinds.size) { root.showToast?.('请先选择决策点', 'warn'); return; }
      let target = c;
      if (!hasBars(target)) {
        const btn = e.currentTarget; btn.disabled = true; btn.textContent = '先拉取前后 200 根 K 线…';
        try { target = await hydrateCaseBars(target); }
        catch (err) { root.showToast?.('⚠ ' + err.message, 'warn', 3500); btn.disabled = false; btn.textContent = '生成所选题目'; return; }
      }
      const n = addQuestions(target, [...pickKinds]);
      if (stageOf(target) >= 1) setNote(target.id, { stage: 2 });
      root.showToast?.(`✓ 已生成 ${n} 道题，今日即可在「题库训练」练习`, 'ok', 2400);
      renderLedger();
    };
    document.getElementById('dRuleAdd').onclick = async () => {
      const title = document.getElementById('dRuleTitle').value.trim();
      if (!title) { root.showToast?.('请填写规则标题', 'warn'); return; }
      if (!(await ensureLogic())) { root.showToast?.('⚠ 逻辑台未就绪', 'warn'); return; }
      const type = document.getElementById('dRuleType').value;
      const rid = type === 'taboo'
        ? root.LogicLibrary.addTaboo({ title, rule: noteOf(c).reflection?.problem || title, source: `${c.sym} ${dt(c.opened, true)}`, evidence: [c.id] })
        : root.LogicLibrary.addPattern({ name: title, trigger: (featOf(c)?.allLabels || []).join(' + ') || title, evidence: [c.id] });
      if (type === 'taboo' && rid && Q.quadrantOf(noteOf(c)) !== 'rr') save({ violated: [...new Set([...(noteOf(c).violated || []), rid])] });
      if (type === 'pattern' && rid) save({ patterns: [...new Set([...(noteOf(c).patterns || []), rid])] });
      setNote(c.id, { stage: Math.max(2, stageOf(c)) });
      root.showToast?.('✓ 已写入逻辑台规则库，可在「经验库」查看证据统计', 'ok', 2600);
      renderLedgerTrade();
    };
    document.getElementById('dRuleLink').onchange = e => {
      const rid = e.target.value; if (!rid) return;
      root.LogicLibrary?.addEvidence(rid, c.id);
      const r = rulesAll().find(x => x.id === rid);
      if (r?.type === 'pattern') save({ patterns: [...new Set([...(noteOf(c).patterns || []), rid])] }, true);
      else save({ violated: [...new Set([...(noteOf(c).violated || []), rid])] }, true);
      root.showToast?.('✓ 已关联规则', 'ok', 1600);
    };
    document.getElementById('dDone').onclick = () => {
      if (!Q.quadrantOf(noteOf(c))) { root.showToast?.('请先在 ① 定性 中选择四象限', 'warn', 2200); return; }
      const hasLesson = !!noteOf(c).reflection?.nextAction;
      setNote(c.id, { stage: hasLesson || questionsOf(c).length ? 2 : 1 });
      if (!questionsOf(c).length) addQuestions(c, sugKinds);
      const live = liveList();
      const next = live.find(x => x.id !== c.id && stageOf(x) < 1);
      if (next) S.tradeId = next.id;
      root.showToast?.(next ? '✓ 已复盘，跳到下一笔未复盘' : '✓ 全部实盘已复盘', 'ok', 2000);
      renderLedger();
    };

    // 入场前历史镜像对照（统一走 MirrorDrawer.renderInlinePanel / RetrievalCore）
    const sim = document.getElementById('dSim');
    if (sim) {
      const entryBars = Q.extractEntryBars(c);
      if (root.MirrorDrawer?.renderInlinePanel && entryBars.length >= 6) {
        sim.innerHTML = '<div class="qbs-panel" id="dSimMirrorHost"></div>';
        root.MirrorDrawer.renderInlinePanel(sim.querySelector('#dSimMirrorHost'), {
          mode: 'holding',
          sym: c.sym,
          tf: c.tf || '1D',
          bars: entryBars,
          t0: c.opened,
          dir: c.dir,
          excludeId: c.id,
          blind: false,
          revealed: true,
          topK: 4,
        });
      } else {
        const res = Q.searchSimilar(entryBars, [...cases.values()], { dir: c.dir, topK: 4, minScore: 25, progress, excludeId: c.id, featureCache: featCache, onlyApproved: true });
        if (res.matches.length) {
          sim.innerHTML = `<div class="qbs-panel"><h3>入场前相似的历史题 <small class="qb-dim">只比较入场前盘面</small></h3>
            <div class="qb-cards">${res.matches.map((m, i) => `<div class="qb-card">
              <div class="qb-row qb-between"><span><b>${esc(m.case.sym)}</b> <span class="${m.case.dir === 1 ? 'qb-up' : 'qb-down'}">${sideStr(m.case.dir)}</span> ${pathBadge(m.case)}</span><b class="qb-score">${m.score}%</b></div>
              <div class="qb-dim">${dt(m.case.opened, m.case.tf === '1D')} · <b class="${clr(m.case.pnl)}">${signed(m.case.pnl)}</b></div>
              <div class="qb-row" style="gap:5px">${m.reasons.slice(0, 3).map(x => `<span class="qb-pill dim">${esc(x)}</span>`).join('')}</div>
              <div class="qb-row"><button type="button" class="qb-btn sm primary" data-sd="${i}">🎯 主图盲练</button><button type="button" class="qb-btn sm" data-sr="${i}">📊 主图复盘</button></div>
            </div>`).join('')}</div></div>`;
          sim.querySelectorAll('[data-sd]').forEach(b => b.onclick = () => launchMainPractice(res.matches[+b.dataset.sd].case));
          sim.querySelectorAll('[data-sr]').forEach(b => b.onclick = () => launchMainReplay(res.matches[+b.dataset.sr].case));
        }
      }
    }
  }

  // ==================== 四、收件箱 ====================
  function toneForTag(phase, lbl) {
    return root.TagStore?.toneOf?.(phase, lbl) || (phase === 'exit' ? 'amber' : 'blue');
  }
  function renderInboxItemTags(c) {
    const en = Array.isArray(c.entryTags) ? c.entryTags.filter(Boolean) : [];
    const ex = Array.isArray(c.exitTags) ? c.exitTags.filter(Boolean) : [];
    const chips = [];
    for (const lbl of en.slice(0, 2)) {
      chips.push(`<span class="tg-pill tone-${esc(toneForTag('entry', lbl))}"><i class="tg-ph">开</i>${esc(lbl)}</span>`);
    }
    if (en.length > 2) chips.push(`<span class="qbs-ib-tag-more">+${en.length - 2}</span>`);
    for (const lbl of ex.slice(0, 2)) {
      chips.push(`<span class="tg-pill tone-${esc(toneForTag('exit', lbl))}"><i class="tg-ph">平</i>${esc(lbl)}</span>`);
    }
    if (ex.length > 2) chips.push(`<span class="qbs-ib-tag-more">+${ex.length - 2}</span>`);
    if (!en.length && !ex.length) {
      chips.push('<span class="qbs-ib-tag-miss">未打标签</span>');
    } else if (!ex.length) {
      chips.push('<span class="qbs-ib-tag-miss">待补平仓标</span>');
    }
    return `<div class="qbs-ib-tags">${chips.join('')}</div>`;
  }
  function resolveInboxPositionSummary(c) {
    if (!c) return null;
    const TS = root.TagStore;
    const TC = root.TagCore;
    if (TS && typeof TS.collectSnapshot === 'function') {
      const snap = TS.collectSnapshot({ includeAborted: true });
      const list = snap?.allPositions || [];
      const sid = c.sessionId != null ? String(c.sessionId) : null;
      const hit =
        (c.posKey ? list.find(p => (sid == null || String(p.sessionId) === sid) && p.posKey === c.posKey) : null) ||
        (Array.isArray(c.tradeIds) && c.tradeIds.length
          ? list.find(p => Array.isArray(p.tradeIds) && p.tradeIds.some(id => c.tradeIds.includes(String(id))))
          : null) ||
        (sid != null
          ? list.find(p => {
              if (String(p.sessionId) !== sid) return false;
              const pDir = p.side === '空' ? -1 : 1;
              if (pDir !== c.dir) return false;
              if (c.pid != null && p.pid != null && String(p.pid) !== String(c.pid)) return false;
              const pSym = String(p.symbol || p.sym || '').trim();
              if (pSym && c.sym && pSym !== c.sym && pSym.split('/')[0] !== c.sym.split('/')[0]) return false;
              const refOpen = Number.isFinite(c.rawOpened) ? c.rawOpened : c.opened;
              if (Number.isFinite(p.entryTs) && Number.isFinite(refOpen) && Math.abs(p.entryTs - refOpen) <= 86400) return true;
              return c.pid != null && p.pid != null && String(p.pid) === String(c.pid);
            })
          : null);
      if (hit) return hit;
    }
    const p = pathOf(c);
    const rFinal = Number.isFinite(c.rFinal) ? c.rFinal : (Number.isFinite(p?.finalR) ? p.finalR : null);
    const maxR = Number.isFinite(c.maxR) ? c.maxR : (Number.isFinite(p?.mfeR) ? p.mfeR : null);
    const gb = TC?.computeGiveback ? TC.computeGiveback(maxR, rFinal) : { givebackR: null, givebackPct: null };
    return {
      uid: `qb:${c.id}`,
      posKey: c.posKey || '',
      recKeys: [],
      tradeIds: Array.isArray(c.tradeIds) ? c.tradeIds : [],
      sessionId: c.sessionId ?? null,
      source: 'trainer',
      isBlindActive: false,
      sym: c.sym || '',
      symbol: c.sym || '',
      tf: c.tf || '1D',
      pid: c.pid ?? null,
      side: c.dir === -1 ? '空' : '多',
      adds: Array.isArray(c.legs) ? Math.max(0, c.legs.filter(l => l.role === '加').length) : 0,
      closed: true,
      entryTs: c.rawOpened ?? c.opened ?? null,
      exitTs: c.closed ?? null,
      entryAvg: Number(c.avg) || 0,
      exitAvg: Number(c.exit) || 0,
      pnlU: Number(c.pnl) || 0,
      pnlPct: 0,
      r0: c.plan ?? null,
      rFinal,
      maxR,
      givebackR: gb.givebackR,
      givebackPct: gb.givebackPct,
      initialStop: c.stop ?? null,
      finalStop: c.stop ?? null,
      exitReason: c.exitReason || '',
      entryTags: Array.isArray(c.entryTags) ? c.entryTags.slice() : [],
      exitTags: Array.isArray(c.exitTags) ? c.exitTags.slice() : [],
      reviewNote: c.reviewNote || '',
      reviewUpdatedAt: Number(c.reviewUpdatedAt) || 0,
      exits: Array.isArray(c.legs) ? c.legs.filter(l => l.role === '平' || l.role === '减') : [],
    };
  }
  function openInboxRetag(c) {
    if (!c) return;
    if (typeof root.PostTradeTagCard?.openForPosition !== 'function') {
      root.showToast?.('⚠ 标签模块尚未就绪，请稍后再试', 'warn', 2000);
      return;
    }
    const posSummary = resolveInboxPositionSummary(c);
    if (!posSummary) return;
    root.PostTradeTagCard.openForPosition(posSummary, {
      expandEntry: true,
      entryFirst: true,
      badgeText: '开平仓重打标',
      onSaved: async ({ entryTags, exitTags, reviewNote }) => {
        const cur = cases.get(c.id) || c;
        const cleanEntry = Array.isArray(entryTags) ? entryTags.filter(Boolean) : [];
        const cleanExit = Array.isArray(exitTags) ? exitTags.filter(Boolean) : [];
        const cleanNote = String(reviewNote || '').trim();
        const combinedNote = [...new Set([cleanNote, cleanEntry.join('、'), cleanExit.join('、'), cur.exitReason].filter(Boolean))].join(' · ');
        const updated = {
          ...cur,
          entryTags: cleanEntry,
          exitTags: cleanExit,
          reviewNote: cleanNote,
          reviewUpdatedAt: Date.now(),
          note: combinedNote,
          _editedAt: Date.now(),
        };
        cases.set(cur.id, updated);
        await dbPut([updated]).catch(() => {});
        invalidateCaches();
        refreshQuestionsFor(updated);
        if (S.open && S.tab === 'inbox') renderInbox();
        updateGlobalBadges();
      },
    });
  }
  function inboxItems() {
    const ct = getCounts();
    let arr;
    if (S.inboxSession != null) arr = [...cases.values()].filter(c => c.source === 'practice' && String(c.sessionId) === String(S.inboxSession) && statusOf(c) !== 'approved');
    else if (S.inboxMode === 'skipped') arr = ct.skipped;
    else arr = ct.inboxAll.filter(c => ct.tierOf(c) === S.inboxMode);
    const score = c => Qc().scorePracticeCandidate(c).score + (Qc().classifyPath(pathOf(c)).value === 'high' ? 40 : 0);
    const groups = new Map();
    for (const c of arr) { const k = String(c.sessionId ?? c.id); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); }
    const list = [...groups.entries()].map(([k, items]) => ({ k, items: items.sort((a, b) => score(b) - score(a)), best: Math.max(...items.map(score)) })).sort((a, b) => b.best - a.best);
    return { groups: list, flat: list.flatMap(g => g.items) };
  }
  function renderInbox() {
    const ct = getCounts();
    const { groups, flat } = inboxItems();
    if (!S.inboxCursor || !flat.some(c => c.id === S.inboxCursor)) S.inboxCursor = flat[0]?.id || null;
    const done = progress.triage?.[todayKey()] || 0;
    const tierCount = t => ct.inboxAll.filter(c => ct.tierOf(c) === t).length;
    body().innerHTML = `
      <div class="qbs-sub">
        <div class="qb-row">
          ${S.inboxSession != null ? `<span class="qb-pill accent">只看练习局 #${esc(S.inboxSession)}</span><button type="button" class="qb-btn sm" id="ibAll">查看全部</button>` :
          `<div class="qb-seg">${[['recommended', '推荐', tierCount('recommended')], ['pending', '待定', tierCount('pending')], ['low', '低价值', tierCount('low')], ['skipped', '已跳过', ct.skipped.length]].map(([m, l, n]) => `<button type="button" data-im="${m}" class="${S.inboxMode === m ? 'active' : ''}">${l} ${n}</button>`).join('')}</div>`}
          <span class="qb-dim">推荐 = 浮盈大回吐 / 止损后反转 / 扛单回本 / 顺势拿住 / 错题局；低价值 = 走势平淡且无备注</span>
        </div>
        <div class="qb-row"><span class="qb-dim">今日已分拣 <b class="${done >= DAILY_TRIAGE ? 'qb-up' : ''}">${done}</b> / 建议 ${DAILY_TRIAGE}</span>
          <span class="qb-dim">快捷键 <span class="qbs-kbd">T</span>重打标签 <span class="qbs-kbd">A</span>收入 <span class="qbs-kbd">S</span>跳过 <span class="qbs-kbd">Space</span>主图预览 <span class="qbs-kbd">↑↓</span>切换 <span class="qbs-kbd">⇧A</span>本局推荐全收</span></div>
      </div>
      <div class="qbs-main">
        <aside class="qbs-aside" id="ibList">${groups.length ? groups.map(g => {
          const s0 = g.items[0];
          return `<div style="margin-bottom:6px"><div class="qb-dim" style="padding:2px 4px">练习局 · ${esc(s0.sym)} ${esc(s0.tf)} · ${g.items.length} 笔</div>
            ${g.items.map(c => `<button type="button" class="qbs-item ${c.id === S.inboxCursor ? 'active' : ''}" data-ib="${esc(c.id)}">
              <div class="qb-row qb-between"><span><b>${esc(c.sym)}</b> <span class="${c.dir === 1 ? 'qb-up' : 'qb-down'}">${sideStr(c.dir)}</span> ${pathBadge(c)}</span><b class="${clr(pathOf(c)?.finalR)}">${pathOf(c) ? signed(pathOf(c).finalR, 1) + 'R' : ''}</b></div>
              <div class="qb-dim" style="margin-top:2px">${dt(c.opened, true)}${c.flagged ? ' · ⭐ 错题局' : ''}</div>
              ${renderInboxItemTags(c)}
            </button>`).join('')}</div>`;
        }).join('') : '<p class="qb-dim">这一栏已清空 🎉</p>'}</aside>
        <section class="qbs-work" id="ibDetail"></section>
      </div>`;
    body().querySelectorAll('[data-im]').forEach(b => b.onclick = () => { S.inboxMode = b.dataset.im; S.inboxCursor = null; renderInbox(); });
    document.getElementById('ibAll')?.addEventListener('click', () => { S.inboxSession = null; renderInbox(); });
    body().querySelectorAll('[data-ib]').forEach(b => b.onclick = () => { S.inboxCursor = b.dataset.ib; renderInbox(); });
    renderInboxDetail(cases.get(S.inboxCursor));
    document.querySelector('#ibList .qbs-item.active')?.scrollIntoView({ block: 'nearest' });
  }
  function renderInboxDetail(c) {
    const box = document.getElementById('ibDetail');
    if (!box) return;
    if (!c) { box.innerHTML = '<div class="qbs-panel qb-dim">没有待处理的练习。完成新的盲测练习后会自动出现在这里。</div>'; return; }
    const Q = Qc(), hasB = hasBars(c), p = pathOf(c), pt = Q.classifyPath(p, { hasBars: hasB }), f = featOf(c), meta = noteOf(c);
    const entryTags = Array.isArray(c.entryTags) ? c.entryTags.filter(Boolean) : [];
    const exitTags = Array.isArray(c.exitTags) ? c.exitTags.filter(Boolean) : [];
    if (!S.inboxKinds[c.id]) S.inboxKinds[c.id] = new Set(Q.suggestedKinds(c, p, []).filter(k => k !== 'reentry'));
    const kinds = S.inboxKinds[c.id];
    // 相似提示：只比入场前盘面；相似 ≥85% 且走势类型相同才标「可能重复」
    const res = hasB ? Q.searchSimilar(Q.extractEntryBars(c), [...cases.values()], { dir: c.dir, topK: 1, minScore: 60, progress, excludeId: c.id, featureCache: featCache, onlyApproved: true }) : { matches: [] };
    const top = res.matches[0];
    const dup = top && Q.isLikelyDuplicate(top.score, pt.id, Q.classifyPath(pathOf(top.case)).id);
    box.innerHTML = `
      <div class="qbs-panel">
        <div class="qb-row qb-between">
          <div class="qb-row"><b style="font-size:18px">${esc(c.sym)} <span class="${c.dir === 1 ? 'qb-up' : 'qb-down'}">${sideStr(c.dir)}单</span></b>${pathBadge(c)}<span class="qb-pill dim">${esc(c.tf)}</span>${c.flagged ? '<span class="qb-pill warn">⭐ 错题局</span>' : ''}</div>
          <span class="qb-dim">${dt(c.opened, c.tf === '1D')} → ${dt(c.closed, c.tf === '1D')}</span>
        </div>
        <div class="qb-stats" style="margin-top:10px">
          ${kpi('最终', p ? signed(p.finalR) + 'R' : '—', clr(p?.finalR))}
          ${kpi('最大浮盈', p ? signed(p.mfeR, 1) + 'R' : '—', 'qb-up')}
          ${kpi('最大浮亏', p ? '-' + fmt(p.maeR, 1) + 'R' : '—', 'qb-down')}
          ${kpi('浮盈回吐', p && p.mfeR > 0.3 ? pct(Math.min(1, p.giveback)) : '—', p?.giveback >= 0.3 ? 'qb-warn' : '')}
          ${kpi('离场后同向', p?.postBars ? fmt(p.postFavR, 1) + 'R' : '—')}
        </div>
        <div style="margin-top:10px">${hasBars(c) ? thumbSvg(c, p) : `<div class="qb-alert" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap"><span>☁ 旧版加密盲测记录未附带 K 线快照，可补拉 K 线以查看走势缩略图并生成训练题。</span><button type="button" class="qb-btn sm primary" id="ibHydrate">☁ 补拉 K 线</button></div>`}</div>
        <div class="qb-dim" style="margin-top:5px">${esc(pt.problem)} · 入场前：${esc(f?.envKey || '—')}${f?.allLabels?.length ? ' · ' + f.allLabels.map(esc).join('、') : ''}</div>
        ${top ? `<div class="${dup ? 'qb-alert' : 'qb-dim'}" style="margin-top:8px">${dup ? '⚠ 可能重复：' : '题库已有相似题：'}${esc(top.case.sym)} ${sideStr(top.case.dir)} ${dt(top.case.opened, true)} · ${esc(Q.classifyPath(pathOf(top.case)).label)}</div>` : ''}
        <div id="ibMirrorHost" style="margin-top:10px"></div>
      </div>
      <div class="qbs-panel">
        <div class="qb-row qb-between">
          <h3 style="margin:0">🏷 开平仓标签</h3>
          <button type="button" class="qb-btn sm primary" id="ibRetag">🏷 重新打标 <span class="qbs-kbd">T</span></button>
        </div>
        <div class="qbs-tag-box" id="ibTagBox" role="button" tabindex="0" title="点击修改本笔开仓与平仓标签">
          <div class="qbs-tag-row">
            <span class="qbs-tag-lbl">开仓</span>
            <div class="qbs-tag-pills">
              ${entryTags.length
                ? entryTags.map(lbl => `<span class="tg-pill tone-${esc(toneForTag('entry', lbl))}">${esc(lbl)}</span>`).join('')
                : '<span class="qbs-tag-empty">未打开仓标签 · 点击补充</span>'}
            </div>
          </div>
          <div class="qbs-tag-row">
            <span class="qbs-tag-lbl">平仓</span>
            <div class="qbs-tag-pills">
              ${exitTags.length
                ? exitTags.map(lbl => `<span class="tg-pill tone-${esc(toneForTag('exit', lbl))}">${esc(lbl)}</span>`).join('')
                : '<span class="qbs-tag-empty warn">未打平仓标签 · 点击补充</span>'}
            </div>
          </div>
          ${c.reviewNote ? `<div class="qbs-tag-row"><span class="qbs-tag-lbl">备注</span><div class="qbs-tag-note">${esc(c.reviewNote)}</div></div>` : ''}
        </div>
      </div>
      <div class="qbs-panel">
        <h3>收入题库</h3>
        <div class="qb-dim">生成哪些决策点的题目（按走势类型推荐）</div>
        <div class="qb-row" style="margin:6px 0 10px">${['entry', 'hold', 'exit'].map(k => `<button type="button" class="qb-chip ${kinds.has(k) ? 'on' : ''}" data-ik="${k}">${Q.DECISION_KINDS[k].icon} ${Q.DECISION_KINDS[k].label}</button>`).join('')}</div>
        <div class="qb-row">
          <select class="qb-input" id="ibTag">${Q.DEFAULT_TAGS.map(t => `<option ${(meta.tag || (pt.value === 'high' ? '高价值复盘' : '精选练习')) === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
          <input class="qb-input" id="ibNote" style="flex:1;min-width:220px" value="${esc(meta.text || '')}" placeholder="一句话教训（会作为参考答案），可留空">
        </div>
        <div class="qb-row qb-between" style="margin-top:12px">
          <div class="qb-row"><button type="button" class="qb-btn" id="ibPreview">📊 主图预览 <span class="qbs-kbd">Space</span></button>${c.source === 'practice' && c.sessionId != null ? '<button type="button" class="qb-btn" id="ibBlindAudit" title="回到原图隐藏未来K线，逐点盲视重审本笔交易">🎯 图上盲视重审</button>' : ''}<span class="qb-dim">原备注：${esc(c.note || '无')}</span></div>
          <div class="qb-row">
            ${statusOf(c) === 'skipped' ? '<button type="button" class="qb-btn" id="ibRestore">退回待处理</button>' : '<button type="button" class="qb-btn" id="ibSkip">跳过 <span class="qbs-kbd">S</span></button>'}
            <button type="button" class="qb-btn ok" id="ibOk">✓ 收入 <span class="qbs-kbd">A</span></button>
          </div>
        </div>
      </div>`;
    box.querySelectorAll('[data-ik]').forEach(b => b.onclick = () => { kinds.has(b.dataset.ik) ? kinds.delete(b.dataset.ik) : kinds.add(b.dataset.ik); b.classList.toggle('on'); });
    const ibMirrorHost = document.getElementById('ibMirrorHost');
    if (ibMirrorHost && hasB && root.MirrorDrawer?.renderInlinePanel) {
      root.MirrorDrawer.renderInlinePanel(ibMirrorHost, {
        mode: 'inbox',
        sym: c.sym,
        tf: c.tf || '1D',
        bars: Q.extractEntryBars(c),
        t0: c.opened,
        dir: c.dir,
        excludeId: c.id,
        sessionId: c.sessionId ?? null,
        blind: false,
        revealed: true,
        topK: 2,
      });
    }
    document.getElementById('ibRetag')?.addEventListener('click', () => openInboxRetag(c));
    const tagBox = document.getElementById('ibTagBox');
    tagBox?.addEventListener('click', () => openInboxRetag(c));
    tagBox?.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openInboxRetag(c); }
    });
    document.getElementById('ibHydrate')?.addEventListener('click', async e => {
      const btn = e.currentTarget;
      btn.disabled = true; btn.textContent = '拉取中…';
      try {
        await hydrateCaseBars(c);
        renderInbox();
        root.showToast?.(`✓ 已补拉 ${c.sym} K 线`, 'ok', 1800);
      } catch (err) {
        btn.disabled = false; btn.textContent = '☁ 补拉 K 线';
        root.showToast?.('⚠ ' + (err?.message || 'K 线拉取失败'), 'warn', 2800);
      }
    });
    document.getElementById('ibPreview').onclick = () => launchMainReplay(c);
    document.getElementById('ibBlindAudit')?.addEventListener('click', async () => {
      const ps = typeof PracticeStore !== 'undefined' ? PracticeStore : root.PracticeStore;
      if (!ps) return;
      const full = typeof ps.getFull === 'function'
        ? ((await ps.getFull(c.sessionId)) || ps.list(true).find(s => String(s?.id) === String(c.sessionId)))
        : ps.list(true).find(s => String(s?.id) === String(c.sessionId));
      if (!full) { root.showToast?.('未找到原练习局记录', 'warn', 2000); return; }
      closeStudio();
      if (full.mode === 'crypto_intraday') {
        if (root.CryptoDrillUI?.openReviewSession) root.CryptoDrillUI.openReviewSession(full, { openAudit: true, auditPosKey: c.posKey || null });
        else root.LazyFeatures?.ensure?.('cryptoDrill').then(() => root.CryptoDrillUI?.openReviewSession?.(full, { openAudit: true, auditPosKey: c.posKey || null }));
      } else {
        root.openMainReviewSession?.(full, { openAudit: true, auditPosKey: c.posKey || null });
      }
    });
    document.getElementById('ibOk').onclick = () => inboxApprove(c);
    document.getElementById('ibSkip')?.addEventListener('click', () => inboxSkip(c));
    document.getElementById('ibRestore')?.addEventListener('click', () => { progress.curation[c.id] = 'pending'; saveProgress(); renderInbox(); });
  }
  function bumpTriage() { const k = todayKey(); progress.triage = progress.triage || {}; progress.triage[k] = (progress.triage[k] || 0) + 1; }
  function moveCursorAfter(c) {
    const { flat } = inboxItems();
    const i = flat.findIndex(x => x.id === c.id);
    return flat[i + 1]?.id || flat[i - 1]?.id || null;
  }
  async function inboxApprove(c, opts = {}) {
    const nextId = opts.silent ? null : moveCursorAfter(c);
    if (!hasBars(c)) {
      try { c = await hydrateCaseBars(c); } catch {}
    }
    await dbPut([c]).catch(() => {});
    const kinds = [...(S.inboxKinds[c.id] || ['entry'])];
    progress.curation[c.id] = 'approved';
    setNote(c.id, { tag: document.getElementById('ibTag')?.value || noteOf(c).tag || '精选练习', text: opts.silent ? noteOf(c).text : (document.getElementById('ibNote')?.value.trim() ?? '') });
    bumpTriage(); saveProgress();
    const n = hasBars(c) ? addQuestions(c, kinds.length ? kinds : ['entry']) : 0;
    if (!opts.silent) {
      const env = featOf(c)?.envKey || '';
      const same = [...questions.values()].filter(q => { const cc = cases.get(q.caseId); return cc && featOf(cc)?.envKey === env; }).length;
      root.showToast?.(n > 0 ? `✓ 已收入 ${n} 道题 ·「${env}」类题目现有 ${same} 道` : '✓ 已收入题库档案（联网后点预览可自动补齐 K 线出题）', 'ok', 2400);
      S.inboxCursor = nextId; renderInbox(); updateGlobalBadges();
    }
  }
  function inboxSkip(c) {
    const nextId = moveCursorAfter(c);
    dbPut([c]).catch(() => {});
    progress.curation[c.id] = 'skipped';
    const t = document.getElementById('ibNote')?.value.trim();
    if (t) progress.notes[c.id] = { ...noteOf(c), text: t };
    bumpTriage(); saveProgress();
    S.inboxCursor = nextId; renderInbox(); updateGlobalBadges();
  }
  async function inboxApproveGroup(c) {
    const { groups } = inboxItems();
    const g = groups.find(x => x.items.some(i => i.id === c.id));
    if (!g) return;
    const recs = g.items.filter(i => Qc().inboxTier(i, pathOf(i), noteOf(i)) === 'recommended');
    for (const i of recs) { if (!S.inboxKinds[i.id]) S.inboxKinds[i.id] = new Set(Qc().suggestedKinds(i, pathOf(i), []).filter(k => k !== 'reentry')); await inboxApprove(i, { silent: true }); }
    root.showToast?.(`✓ 本局 ${recs.length} 笔推荐已全部收入`, 'ok', 2200);
    S.inboxCursor = null; renderInbox(); updateGlobalBadges();
  }

  // ==================== 五、题库训练 ====================
  function renderTrain() {
    const Q = Qc();
    const all = [...questions.values()].filter(q => cases.has(q.caseId));
    const now = Date.now();
    const due = Q.dueQuestions(all, now, { priorityRuleIds: recentViolatedRules() });
    const wrong = all.filter(q => (q.lapses || 0) > 0 && (q.history || []).slice(-1)[0]?.grade !== 'right');
    const mastered = all.filter(q => (Q.masteryOf(q) ?? 0) >= 0.8 && (q.reps || 0) >= 2);
    const list = S.trainFilter === 'due' ? due : S.trainFilter === 'wrong' ? wrong : all.slice().sort((a, b) => (a.due || 0) - (b.due || 0));
    body().innerHTML = `<div class="qbs-main single"><div class="qbs-work">
      <div class="qbs-panel">
        <div class="qb-row qb-between">
          <div class="qb-stats" style="flex:1;min-width:420px">
            ${kpi('今日待练', due.length + ' 题', due.length ? 'qb-accent' : '')}
            ${kpi('题库总数', all.length + ' 题')}
            ${kpi('已掌握', mastered.length + ' 题', 'qb-up')}
            ${kpi('错题', wrong.length + ' 题', wrong.length ? 'qb-down' : '')}
            ${kpi('累计作答', all.reduce((a, q) => a + (q.history || []).length, 0) + ' 次')}
          </div>
          <div style="display:grid;gap:6px;min-width:230px">
            <button type="button" class="qb-btn primary wide" id="trStart" ${due.length ? '' : 'disabled'}>🎯 开始今日训练（${Math.min(due.length, DAILY_TRAIN)} 题）</button>
            <span class="qb-dim">在主图盲测作答，你自己下单；到持有 / 离场决策点会自动暂停出题，揭示后自评，系统自动排下次复习。</span>
          </div>
        </div>
      </div>
      <div class="qbs-panel">
        <div class="qb-row qb-between"><div class="qb-seg">${[['due', `今日待练 ${due.length}`], ['wrong', `错题 ${wrong.length}`], ['all', `全部 ${all.length}`]].map(([f, l]) => `<button type="button" data-tf="${f}" class="${S.trainFilter === f ? 'active' : ''}">${l}</button>`).join('')}</div>
          <span class="qb-dim">复习间隔：答错 1 天 · 部分对 3 天 · 答对 7 → 21 → 60 → 120 天</span></div>
        <table class="qbs-tbl" style="margin-top:8px"><thead><tr><th>决策点</th><th>题干</th><th>来源</th><th>走势类型</th><th>关联规则</th><th class="num">掌握度</th><th>下次</th><th></th></tr></thead><tbody>
          ${list.map(q => {
            const c = cases.get(q.caseId), kd = Q.DECISION_KINDS[q.kind] || Q.DECISION_KINDS.entry, m = Q.masteryOf(q);
            return `<tr><td>${kd.icon} ${kd.label}</td><td style="white-space:normal;max-width:380px">${esc(q.prompt)}</td>
              <td><span class="qb-pill ${c.source === 'live' ? 'live' : ''}">${c.source === 'live' ? '实盘' : (c.replayOrigin ? '复盘' : '练习')}</span> ${esc(c.sym)} ${sideStr(c.dir)}</td>
              <td>${pathBadge(c)}</td><td class="qb-dim" style="white-space:normal;max-width:180px">${(q.ruleIds || []).map(r => esc(ruleLabel(r))).join('、') || '—'}</td>
              <td class="num">${m == null ? '<span class="qb-dim">未练</span>' : `<b class="${m >= 0.8 ? 'qb-up' : m < 0.5 ? 'qb-down' : 'qb-warn'}">${pct(m)}</b>`}</td>
              <td class="qb-dim">${(q.due || 0) <= now ? '<b class="qb-accent">今天</b>' : dt(Math.floor(q.due / 1000), true)}</td>
              <td><button type="button" class="qb-btn sm primary" data-tq="${esc(q.id)}">练这题</button> <button type="button" class="qb-btn sm" data-tdel="${esc(q.id)}" title="删除这道题">×</button></td></tr>`;
          }).join('') || `<tr><td colspan="8" class="qb-dim">${S.trainFilter === 'due' ? '今日没有待练题目 🎉 可以去「收件箱」收入更多练习，或在「实盘档案」为实盘生成题目。' : '暂无题目'}</td></tr>`}
        </tbody></table>
      </div></div></div>`;
    document.getElementById('trStart').onclick = () => startTraining();
    body().querySelectorAll('[data-tf]').forEach(b => b.onclick = () => { S.trainFilter = b.dataset.tf; renderTrain(); });
    body().querySelectorAll('[data-tq]').forEach(b => b.onclick = () => { const q = questions.get(b.dataset.tq); TQ.ids = [q.id]; TQ.pos = 0; launchQuestion(q); });
    body().querySelectorAll('[data-tdel]').forEach(b => b.onclick = () => { if (!confirm('删除这道题？作答记录一并删除。')) return; questions.delete(b.dataset.tdel); saveQuestions(); renderTrain(); updateGlobalBadges(); });
  }

  // ==================== 六、经验库（规则与逻辑台共用） ====================
  function renderLessons() {
    const Q = Qc();
    const live = liveList();
    const ctx = ctxAll();
    const rules = rulesAll();
    const rows = rules.map(r => ({ r, s: Q.ruleEvidenceStats(r, live, ctx) }));
    // 把证据统计回写到逻辑台规则卡上（只在变化时写）
    for (const { r, s } of rows) {
      if (r.type !== 'taboo' && r.type !== 'pattern') continue;
      const summary = r.type === 'pattern' ? `应用 ${s.applied.n} 次 · 胜率 ${pct(s.applied.winRate)}` : `违反 ${s.violated.n} 次 · 合计 ${signed(s.violated.pnl)}U`;
      const cache = { evidence: s.evidenceCount, summary, statusLabel: Q.RULE_STATUS[s.status] };
      if (JSON.stringify(cache) !== JSON.stringify(r.statsCache || null)) root.LogicLibrary?.update(r.id, { statsCache: cache });
    }
    if (!S.ruleId || !rules.some(r => r.id === S.ruleId)) S.ruleId = (rows.filter(x => x.s.violated.n || x.s.applied.n).sort((a, b) => a.s.violated.pnl - b.s.violated.pnl)[0] || rows[0])?.r.id;
    const st = Q.liveLedgerStats(live, ctx);
    const group = (title, type) => {
      const g = rows.filter(x => x.r.type === type);
      return `<div class="qb-dim" style="margin:8px 4px 2px">${title} · ${g.length}</div>${g.map(({ r, s }) => `<button type="button" class="qbs-item ${r.id === S.ruleId ? 'active' : ''}" data-rule="${esc(r.id)}">
        <div class="qb-row qb-between"><b style="font-size:13px">${esc(r.title)}</b><span class="qb-pill ${s.status === 'solid' ? 'up' : s.status === 'testing' ? 'warn' : 'dim'}">${Q.RULE_STATUS[s.status]}</span></div>
        <div class="qb-dim" style="margin-top:2px">${type === 'pattern' ? `应用 ${s.applied.n} 次 · 胜率 ${pct(s.applied.winRate)}` : `违反 ${s.violated.n} 次${s.violated.n ? ` · <span class="qb-down">${signed(s.violated.pnl)}U</span>` : ''}`}${s.questions ? ` · ${s.questions} 题` : ''}</div>
      </button>`).join('') || '<div class="qb-dim" style="padding:4px">暂无</div>'}`;
    };
    body().innerHTML = `
      <div class="qbs-sub">
        <div class="qb-row">${st.insights.map(x => `<span class="qb-pill ${x.kind === 'worst' ? 'down' : x.kind === 'best' ? 'up' : 'accent'}" style="font-size:12px;padding:3px 9px">${esc(x.title)}：${esc(x.text)}</span>`).join('')}</div>
        <div class="qb-row"><button type="button" class="qb-btn" id="lsNew">+ 新建规则</button><button type="button" class="qb-btn primary" id="lsWeekly">📄 导出本周周报</button></div>
      </div>
      <div class="qbs-main">
        <aside class="qbs-aside">${group('禁忌铁律（逻辑台）', 'taboo')}${group('模式卡片（逻辑台）', 'pattern')}${group('开仓清单（内置）', 'checklist')}</aside>
        <section class="qbs-work" id="lsDetail"></section>
      </div>`;
    body().querySelectorAll('[data-rule]').forEach(b => b.onclick = () => { S.ruleId = b.dataset.rule; renderLessons(); });
    document.getElementById('lsWeekly').onclick = () => {
      const md = Q.weeklyReport(live, ctx);
      copyText(md, '已复制本周周报（同时下载 .md 文件）');
      downloadText(md, `交易周报-${todayKey()}.md`);
    };
    document.getElementById('lsNew').onclick = () => openRuleModal();
    const cur = rows.find(x => x.r.id === S.ruleId);
    renderRuleDetail(cur?.r, cur?.s);
  }
  function renderRuleDetail(r, s) {
    const box = document.getElementById('lsDetail');
    if (!box || !r) return;
    const Q = Qc();
    const editable = r.type === 'taboo' || r.type === 'pattern';
    const evid = s.violated.ids.concat(s.applied.ids).map(id => cases.get(id)).filter(Boolean);
    const qs = [...questions.values()].filter(q => (q.ruleIds || []).includes(r.id) && cases.has(q.caseId));
    box.innerHTML = `
      <div class="qbs-panel">
        <div class="qb-row qb-between">
          <div class="qb-row"><span class="qb-pill ${r.type === 'pattern' ? 'up' : r.type === 'taboo' ? 'down' : 'dim'}">${r.type === 'pattern' ? '模式' : r.type === 'taboo' ? '禁忌' : '开仓清单'}</span><b style="font-size:17px">${esc(r.title)}</b></div>
          <div class="qb-row"><span class="qb-dim">状态</span><select class="qb-input" id="rsStatus" ${editable ? '' : 'disabled'}>
            <option value="">自动（${Q.RULE_STATUS[s.status]}）</option>${Object.entries(Q.RULE_STATUS).map(([k, l]) => `<option value="${k}" ${r.statusManual && r.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        </div>
        ${editable ? `<label class="qbs-field" style="margin-top:10px">规则内容<textarea id="rsRule" rows="2">${esc(r.rule || '')}</textarea></label>` : `<p class="qb-dim" style="margin-top:8px">${esc(r.rule || '')}</p>`}
        <div class="qb-stats" style="margin-top:10px">
          ${r.type === 'pattern'
            ? `${kpi('应用次数', s.applied.n)}${kpi('胜率', pct(s.applied.winRate), s.applied.winRate >= 0.5 ? 'qb-up' : 'qb-down')}${kpi('合计盈亏', signed(s.applied.pnl) + ' U', clr(s.applied.pnl))}`
            : `${kpi('违反次数', s.violated.n, s.violated.n ? 'qb-down' : '')}${kpi('违反时合计', signed(s.violated.pnl) + ' U', clr(s.violated.pnl))}${kpi('违反时平均', signed(s.violated.avg) + ' U', clr(s.violated.avg))}${kpi('遵守时平均', s.followed.n ? signed(s.followed.avg) + ' U' : '—', clr(s.followed.avg))}`}
          ${kpi('关联题目', s.questions + ' 题')}
          ${kpi('训练掌握度', s.mastery == null ? '未练' : pct(s.mastery), s.mastery >= 0.8 ? 'qb-up' : '')}
        </div>
        <div class="qb-dim" style="margin-top:6px">状态规则：证据 < 3 为「假设」，3–7 为「验证中」，≥ 8 且遵守组明显更好（模式：胜率 ≥ 50%）为「已固化」。「遵守」只统计已复盘的实盘。</div>
        <div class="qb-row" style="margin-top:10px">
          <button type="button" class="qb-btn primary" id="rsTrain" ${qs.length ? '' : 'disabled'}>🎯 练这条规则的 ${qs.length} 道题</button>
          ${editable ? '<button type="button" class="qb-btn" id="rsOpenLogic">在逻辑台查看</button>' : ''}
        </div>
      </div>
      <div class="qbs-panel"><h3>证据（${evid.length} 笔实盘）</h3>
        ${evid.length ? `<div style="overflow:auto">${tradeRowsTable(evid)}</div>` : '<p class="qb-dim">还没有关联的实盘。在实盘档案的 ① 定性 中勾选违反的规则，或在 ③ 提炼 中关联。</p>'}
      </div>`;
    box.querySelectorAll('[data-open]').forEach(el => el.onclick = () => { S.tab = 'ledger'; S.ledgerView = 'trade'; S.tradeId = el.dataset.open; renderStudio(); });
    document.getElementById('rsStatus').onchange = e => { const v = e.target.value; root.LogicLibrary?.update(r.id, v ? { status: v, statusManual: true } : { status: undefined, statusManual: false }); renderLessons(); };
    document.getElementById('rsRule')?.addEventListener('change', e => { root.LogicLibrary?.update(r.id, { rule: e.target.value }); root.showToast?.('✓ 已同步到逻辑台', 'ok', 1500); });
    document.getElementById('rsTrain').onclick = () => startTraining(qs);
    document.getElementById('rsOpenLogic')?.addEventListener('click', () => { closeStudio(); root.openLogicStudio?.('ref'); });
  }
  function openRuleModal() {
    mountModal('+ 新建规则（写入逻辑台）', `
      <div class="qb-row"><select class="qb-input" id="nrType"><option value="taboo">禁忌铁律</option><option value="pattern">模式卡片</option></select>
        <input class="qb-input" id="nrTitle" style="flex:1" placeholder="例如：止损后 60 分钟内不开新仓"></div>
      <label class="qbs-field">规则内容 / 触发条件<textarea id="nrRule" rows="3"></textarea></label>
      <div class="qb-row" style="justify-content:flex-end"><button type="button" class="qb-btn" id="nrCancel">取消</button><button type="button" class="qb-btn primary" id="nrOk">保存</button></div>`);
    document.getElementById('nrCancel').onclick = closeModal;
    document.getElementById('nrOk').onclick = async () => {
      const title = document.getElementById('nrTitle').value.trim(), rule = document.getElementById('nrRule').value.trim();
      if (!title) return;
      await ensureLogic();
      const id = document.getElementById('nrType').value === 'taboo' ? root.LogicLibrary?.addTaboo({ title, rule: rule || title }) : root.LogicLibrary?.addPattern({ name: title, trigger: rule || title });
      closeModal(); S.ruleId = id; S.tab = 'lessons'; if (S.open) renderStudio();
    };
  }

  // ==================== 弹窗：录入实盘 / 光标 RAG ====================
  function closeModal() { document.getElementById('qbankModalBackdrop')?.remove(); }
  function mountModal(titleHtml, bodyHtml) {
    ensureStyles(); closeModal();
    const wrap = document.createElement('div');
    wrap.id = 'qbankModalBackdrop'; wrap.className = 'qb-backdrop';
    wrap.innerHTML = `<div class="qb-modal" role="dialog" aria-modal="true"><div class="qb-head"><h3>${titleHtml}</h3><button type="button" class="qb-btn sm" id="qbCloseBtn">✕ 关闭</button></div><div class="qb-body" id="qbBody">${bodyHtml}</div></div>`;
    wrap.addEventListener('click', e => { if (e.target === wrap) closeModal(); });
    document.body.appendChild(wrap);
    document.getElementById('qbCloseBtn').onclick = closeModal;
  }
  function _sanitizeOhlc5(b) {
    const t = Math.trunc(Number(b[0]));
    const o = Number(b[1]), c = Number(b[4]);
    const h = Math.max(Number(b[2]), o, c);
    const l = Math.min(Number(b[3]), o, c);
    return [t, o, h, l, c];
  }
  async function openReplayCaptureModal(opts = {}) {
    const H = Hc(), Q = Qc();
    if (!H || !Q) { root.showToast?.('⚠ 题库核心未加载', 'warn'); return; }
    await syncStore();
    const trade = opts.trade && typeof opts.trade === 'object' ? opts.trade : null;
    const sym = String(opts.sym || trade?.sym || '').trim();
    const tf = String(opts.tf || trade?.tf || '1D').trim();
    const rawCandles = Array.isArray(opts.candles) ? opts.candles : [];
    if (!sym || rawCandles.length < 2) {
      root.showToast?.(`⚠ 缺少 ${sym || '当前品种'} ${tf} K 线数据，暂无法收入题库`, 'warn', 2600);
      return;
    }

    let openIdx = -1, closeIdx = -1;
    let initDir = 1, avg = NaN, exitPx = NaN, initStop = '';
    let initTag = trade ? '高价值复盘' : '典型行情';
    let initNote = '', initEntryTags = [], legs = null, tradePnl = null, tradeRFinal = null, tradeMaxR = null, tradePlan = null;
    let fwdAvail = 0;

    if (trade) {
      const eTs = Number(trade.entry_ts), xTs = Number(trade.exit_ts);
      openIdx = rawCandles.findIndex(b => b[0] === eTs);
      if (openIdx < 0) openIdx = rawCandles.findLastIndex(b => b[0] <= eTs);
      closeIdx = rawCandles.findIndex(b => b[0] === xTs);
      if (closeIdx < 0) closeIdx = rawCandles.findLastIndex(b => b[0] <= xTs);
      if (openIdx < 0 || closeIdx < openIdx) {
        root.showToast?.('⚠ 未在当前历史行情中匹配到该笔交易区间', 'warn', 2600);
        return;
      }
      initDir = trade.side === '空' ? -1 : 1;
      avg = Number(trade.entry_prices?.[0] > 0 ? trade.entry_prices[0] : trade.entry);
      exitPx = Number(trade.exit_price);
      if (!(avg > 0)) avg = Number(rawCandles[openIdx][4]);
      if (!(exitPx > 0)) exitPx = Number(rawCandles[closeIdx][4]);
      const stp = Number(trade.initial_stop || trade.stop);
      if (Number.isFinite(stp) && stp > 0) initStop = String(stp);
      tradePnl = Number.isFinite(Number(trade.pnl_u)) ? Number(trade.pnl_u) : null;
      tradeRFinal = Number.isFinite(Number(trade.r_final)) ? Number(trade.r_final) : null;
      tradeMaxR = Number.isFinite(Number(trade.max_r)) ? Number(trade.max_r) : null;
      tradePlan = (Number(trade.r0) > 0) ? Number(trade.r0) : null;
      initEntryTags = Array.isArray(trade.tags?.entry) ? trade.tags.entry.filter(Boolean) : [];
      const exitTags = Array.isArray(trade.tags?.exit) ? trade.tags.exit.filter(Boolean) : [];
      initNote = [trade.review?.note, initEntryTags.join('、'), exitTags.join('、'), trade.exit_logic].filter(Boolean).join(' · ');
      const opT = Math.trunc(rawCandles[openIdx][0]), clT = Math.trunc(rawCandles[closeIdx][0]);
      legs = [];
      if (Array.isArray(trade.entry_ts_list) && trade.entry_ts_list.length) {
        trade.entry_ts_list.forEach((lt, k) => {
          const tVal = Math.max(opT, Math.min(clT, Math.trunc(Number(lt) || opT)));
          const pVal = Number(trade.entry_prices?.[k] || avg);
          if (pVal > 0) legs.push({ t: tVal, price: pVal, role: k ? '加' : '开' });
        });
      }
      if (!legs.length) legs.push({ t: opT, price: avg, role: '开' });
      legs.push({ t: clT, price: exitPx, role: '平' });
      fwdAvail = rawCandles.length - 1 - openIdx;
    } else {
      const bar = opts.bar;
      if (!bar || !Number.isFinite(Number(bar.time))) {
        root.showToast?.('⚠ 未获取到当前复盘 K 线', 'warn', 2200);
        return;
      }
      openIdx = rawCandles.findIndex(b => b[0] === bar.time);
      if (openIdx < 0) openIdx = rawCandles.findLastIndex(b => b[0] <= bar.time);
      if (openIdx < 0) {
        root.showToast?.('⚠ 当前 K 线不在行情序列中', 'warn', 2200);
        return;
      }
      closeIdx = openIdx;
      avg = Number(bar.close > 0 ? bar.close : rawCandles[openIdx][4]);
      exitPx = avg;
      if (opts.openPos && ['多', '空'].includes(opts.openPos.side)) {
        initDir = opts.openPos.side === '空' ? -1 : 1;
        if (Number(opts.openPos.stop) > 0) initStop = String(opts.openPos.stop);
      }
      fwdAvail = rawCandles.length - 1 - openIdx;
    }

    const sliceLo = Math.max(0, openIdx - 130);
    const sliceHi = Math.min(rawCandles.length, Math.max(openIdx + 61, closeIdx + 8));
    const bars = [];
    for (let k = sliceLo; k < sliceHi; k++) {
      const nb = _sanitizeOhlc5(rawCandles[k]);
      if (bars.length && nb[0] <= bars[bars.length - 1][0]) continue;
      bars.push(nb);
    }
    const opened = Math.trunc(rawCandles[openIdx][0]);
    const closed = Math.trunc(rawCandles[closeIdx][0]);
    const localOpen = bars.findIndex(b => b[0] === opened);
    const localClose = bars.findIndex(b => b[0] === closed);
    if (bars.length < 2 || localOpen < 0 || localClose < 0) {
      root.showToast?.('⚠ K 线窗口不足或时间序列异常，暂无法收入题库', 'warn', 2600);
      return;
    }
    const preBarsOnly = bars.slice(0, localOpen + 1);
    const isDay = tf === '1D' || tf === '1W';
    const idForDir = d => trade
      ? 'pr-rp-tr-' + String(trade.trade_id || `${sym}-${tf}-${opened}-${closed}-${d}`).replace(/[^A-Za-z0-9_-]/g, '')
      : `pr-rp-${sym.replace(/[^A-Za-z0-9_-]/g, '_')}-${tf}-${opened}-${d}`;

    const entryTagCatalog = (root.TagStore?.getCatalog?.()?.items || [])
      .filter(it => it && it.phase === 'entry' && it.label)
      .slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    let curDir = initDir;
    const initExisting = cases.get(idForDir(curDir)) || null;
    const initMeta = initExisting ? noteOf(initExisting) : {};
    let curTag = initMeta.tag || initTag;
    const selEntryTags = new Set(initExisting?.entryTags?.length ? initExisting.entryTags : initEntryTags);
    const selKinds = new Set(trade ? ['entry'] : ['entry']);
    if (trade) {
      const tmp = { source: 'practice', sym, tf, opened, closed, avg, exit: exitPx, dir: curDir, stop: Number(initStop) || null, bars };
      for (const k of Q.suggestedKinds(tmp, Q.pathMetrics(tmp), []).filter(x => x !== 'reentry')) selKinds.add(k);
    }
    const existingEntryQ = initExisting ? questions.get(`q-${initExisting.id}-entry`) : null;
    const defaultPrompt = `${tf} 周期，此刻你会开仓吗？方向、止损放在哪、敢用多少风险？`;

    mountModal(
      trade ? `⭐ 手动复盘交易入题库 · ${esc(sym)} ${esc(tf)}` : `⭐ 收藏典型经验入题库 · ${esc(sym)} ${esc(tf)}`,
      `<form id="qbRpCapForm" style="display:grid;gap:10px">
        <div class="qb-row qb-between" style="font-size:12.5px">
          <span>${trade
            ? `<b>${esc(sym)}</b> · ${dt(opened, isDay)} → ${dt(closed, isDay)} · ${px(avg)} → ${px(exitPx)}${tradePnl != null ? ` · <b class="${clr(tradePnl)}">${signed(tradePnl)}U</b>` : ''}`
            : `<b>${esc(sym)}</b> · 断点 <b>${dt(opened, isDay)}</b> · 收盘参考价 <b>${px(avg)}</b>`}</span>
          <span class="qb-dim">${trade ? '手动复盘交易' : '典型点位（零剧透采集）'}</span>
        </div>
        <div id="qbRpCapNotice"></div>
        ${fwdAvail < 2 ? `<div class="qb-dim" style="color:#eab308">ℹ 当前距最新 K 线仅剩 ${fwdAvail} 根，保存归档后待行情更新即可转主图盲练。</div>` : ''}
        <div class="qb-row" style="gap:10px;flex-wrap:wrap">
          ${trade ? '' : `<div style="display:grid;gap:4px"><small class="qb-dim">方向</small><div class="qb-row" id="qbRpDirRow">
            <button type="button" class="qb-chip ${curDir === 1 ? 'on' : ''}" data-rdir="1">做多</button>
            <button type="button" class="qb-chip ${curDir === -1 ? 'on' : ''}" data-rdir="-1">做空</button>
          </div></div>`}
          <div style="display:grid;gap:4px;flex:1;min-width:150px"><small class="qb-dim">参考止损价（可选）</small>
            <input class="qb-input" id="qbRpStop" type="number" step="any" value="${esc(initExisting?.stop > 0 ? String(initExisting.stop) : initStop)}" placeholder="${curDir === 1 ? `低于 ${px(avg)}` : `高于 ${px(avg)}`}">
          </div>
          <div style="display:grid;gap:4px"><small class="qb-dim">题库分类</small><div class="qb-row" id="qbRpTagRow">
            ${Q.DEFAULT_TAGS.map(t => `<button type="button" class="qb-chip ${curTag === t ? 'on' : ''}" data-rtag="${esc(t)}">${esc(t)}</button>`).join('')}
          </div></div>
        </div>
        ${trade ? `<div style="display:grid;gap:4px"><small class="qb-dim">生成哪些决策点题目</small><div class="qb-row" id="qbRpKindRow">
          ${['entry', 'hold', 'exit'].map(k => `<button type="button" class="qb-chip ${selKinds.has(k) ? 'on' : ''}" data-rkind="${k}">${Q.DECISION_KINDS[k].icon} ${Q.DECISION_KINDS[k].label}</button>`).join('')}
        </div></div>` : ''}
        ${entryTagCatalog.length ? `<div style="display:grid;gap:4px"><small class="qb-dim">入场信号标签（可选，来自标签管理）</small><div class="qb-row" id="qbRpEntryTags" style="flex-wrap:wrap;max-height:92px;overflow-y:auto">
          ${entryTagCatalog.map(it => `<button type="button" class="qb-chip ${selEntryTags.has(it.label) ? 'on' : ''}" data-retag="${esc(it.label)}">${esc(it.label)}</button>`).join('')}
        </div></div>` : ''}
        <label style="display:grid;gap:4px"><small class="qb-dim">一句话经验 / 复盘要点（练题揭示时作为参考答案）</small>
          <textarea class="qb-input" id="qbRpNote" rows="2" maxlength="400" placeholder="例：MA20 走平缩量回踩箱体下沿，长下影止跌，紧止损 1% 以内">${esc(initMeta.text ?? initExisting?.note ?? initNote)}</textarea>
        </label>
        <label style="display:grid;gap:4px"><small class="qb-dim">题干（可选，留空使用默认提问）</small>
          <input class="qb-input" id="qbRpPrompt" maxlength="160" value="${esc(existingEntryQ && existingEntryQ.prompt !== defaultPrompt ? existingEntryQ.prompt : '')}" placeholder="${esc(defaultPrompt)}">
        </label>
        <div id="qbRpErr" style="color:#f87171;font-size:12px"></div>
        <div class="qb-row qb-between" style="margin-top:2px;flex-wrap:wrap;gap:8px">
          <button type="button" class="qb-btn" id="qbRpInbox">仅存收件箱稍后整理</button>
          <div class="qb-row">
            <button type="button" class="qb-btn" id="qbRpCancel">取消</button>
            <button type="submit" class="qb-btn primary" id="qbRpSave">✓ 直接收入题库</button>
          </div>
        </div>
      </form>`
    );
    const modal = document.querySelector('#qbankModalBackdrop .qb-modal');
    if (modal) modal.style.width = 'min(620px, 96vw)';

    const updateNotice = () => {
      const box = document.getElementById('qbRpCapNotice');
      if (!box) return;
      const cid = idForDir(curDir);
      const ex = cases.get(cid);
      const parts = [];
      if (ex) parts.push('<div class="qb-alert" style="font-size:12px">ℹ 该点位/交易已在题库中，本次保存将更新其分类、标签与参考答案。</div>');
      try {
        // 严格因果：仅用入场前 preBarsOnly 做相似去重，绝不读取未来 K 线
        const res = Q.searchSimilar(Q.extractEntryBars({ source: 'practice', bars: preBarsOnly, opened, closed: opened, dir: curDir, avg, exit: avg }),
          [...cases.values()], { dir: curDir, topK: 1, minScore: 85, progress, excludeId: cid, featureCache: featCache, onlyApproved: true });
        const top = res.matches[0];
        if (top) parts.push(`<div class="qb-dim" style="font-size:12px;color:#eab308">⚠ 题库已有高相似题：${esc(top.case.sym)} ${sideStr(top.case.dir)} ${dt(top.case.opened, true)}（入场前相似 ${top.score}%）</div>`);
      } catch {}
      box.innerHTML = parts.join('');
    };
    updateNotice();

    document.getElementById('qbRpDirRow')?.addEventListener('click', e => {
      const b = e.target.closest('[data-rdir]');
      if (!b) return;
      curDir = Number(b.dataset.rdir) === -1 ? -1 : 1;
      document.querySelectorAll('#qbRpDirRow [data-rdir]').forEach(x => x.classList.toggle('on', Number(x.dataset.rdir) === curDir));
      const si = document.getElementById('qbRpStop');
      if (si) si.placeholder = curDir === 1 ? `低于 ${px(avg)}` : `高于 ${px(avg)}`;
      updateNotice();
    });
    document.getElementById('qbRpTagRow')?.addEventListener('click', e => {
      const b = e.target.closest('[data-rtag]');
      if (!b) return;
      curTag = b.dataset.rtag;
      document.querySelectorAll('#qbRpTagRow [data-rtag]').forEach(x => x.classList.toggle('on', x.dataset.rtag === curTag));
    });
    document.getElementById('qbRpKindRow')?.addEventListener('click', e => {
      const b = e.target.closest('[data-rkind]');
      if (!b) return;
      const k = b.dataset.rkind;
      if (selKinds.has(k) && selKinds.size > 1) selKinds.delete(k);
      else selKinds.add(k);
      b.classList.toggle('on', selKinds.has(k));
    });
    document.getElementById('qbRpEntryTags')?.addEventListener('click', e => {
      const b = e.target.closest('[data-retag]');
      if (!b) return;
      const lbl = b.dataset.retag;
      if (selEntryTags.has(lbl)) selEntryTags.delete(lbl);
      else selEntryTags.add(lbl);
      b.classList.toggle('on', selEntryTags.has(lbl));
    });
    document.getElementById('qbRpCancel').onclick = closeModal;

    const commit = async (mode) => {
      const errEl = document.getElementById('qbRpErr');
      if (errEl) errEl.textContent = '';
      const stopRaw = (document.getElementById('qbRpStop')?.value || '').trim();
      let stopVal = null;
      if (stopRaw) {
        stopVal = Number(stopRaw);
        if (!Number.isFinite(stopVal) || stopVal <= 0 || (curDir === 1 ? stopVal >= avg : stopVal <= avg)) {
          if (errEl) errEl.textContent = curDir === 1 ? `做多参考止损须低于 ${px(avg)}` : `做空参考止损须高于 ${px(avg)}`;
          return;
        }
      }
      const noteTxt = (document.getElementById('qbRpNote')?.value || '').trim();
      const customPrompt = (document.getElementById('qbRpPrompt')?.value || '').trim();
      const entryTagsArr = [...selEntryTags];
      const cid = idForDir(curDir);
      const wasExisting = cases.has(cid);
      try {
        const c = H.normalize({
          source: 'practice',
          id: cid,
          sym,
          tf,
          opened,
          closed,
          avg,
          exit: exitPx,
          dir: curDir,
          stop: stopVal,
          plan: tradePlan,
          pnl: tradePnl,
          rFinal: tradeRFinal,
          maxR: tradeMaxR,
          legs: legs || undefined,
          entryTags: entryTagsArr,
          tag: curTag,
          note: noteTxt || (entryTagsArr.length ? entryTagsArr.join('、') : ''),
          replaySpot: !trade,
          replayOrigin: trade ? 'manual-trade' : 'manual-spot',
          _editedAt: Date.now(),
          bars,
        });
        cases.set(c.id, c);
        featCache.delete(c.id);
        pathCache.delete(c.id);
        await dbPut([c]);
        progress.curation[c.id] = mode === 'approve' ? 'approved' : 'pending';
        const fallbackNote = !trade ? `${curTag}（${curDir === 1 ? '看多' : '看空'}）` : '';
        const finalNote = noteTxt || entryTagsArr.join('、') || fallbackNote;
        setNote(c.id, { tag: curTag, text: finalNote });
        let addedN = 0;
        if (mode === 'approve') {
          const kinds = trade ? [...selKinds] : ['entry'];
          addedN = addQuestions(c, kinds.length ? kinds : ['entry']);
          refreshQuestionsFor(c);
          if (customPrompt) {
            const q = questions.get(`q-${c.id}-entry`);
            if (q) { questions.set(q.id, { ...q, prompt: customPrompt }); saveQuestions(); }
          }
        }
        updateGlobalBadges();
        if (S.open) renderStudio();
        else if (document.getElementById('qbankSideHost')) renderSideTab();
        closeModal();
        const label = mode === 'approve'
          ? (wasExisting && !addedN ? '已更新题库经验' : `已收入题库（+${addedN} 题）`)
          : (wasExisting ? '已更新收件箱条目' : '已放入收件箱');
        root.showToast?.(`✓ ${label} · ${sym} ${tf} ${dt(opened, isDay)}`, 'ok', 2400);
      } catch (e) {
        if (errEl) errEl.textContent = e?.message || String(e);
      }
    };

    document.getElementById('qbRpInbox').onclick = () => commit('inbox');
    document.getElementById('qbRpCapForm').onsubmit = e => { e.preventDefault(); commit('approve'); };
    setTimeout(() => document.getElementById('qbRpNote')?.focus(), 30);
  }

  function openLiveFormModal(editCase = null) {
    const H = Hc(), e = editCase;
    mountModal(e ? `编辑成交 · ${esc(e.sym)}` : '+ 录入实盘交易', `<form id="qblf" style="display:grid;gap:8px">
      <p class="qb-dim">按成交卡片填写（北京时间）。线上版只拉取该交易<b>开仓前 200 根至平仓后 200 根</b> 15m K 线，数据仅存本机浏览器。</p>
      <div class="qb-row">
        <label class="qbs-field">合约<input id="fSym" required value="${esc(e?.sym || 'SOLUSDT')}" ${e ? 'disabled' : ''}></label>
        <label class="qbs-field">方向<select id="fDir" ${e ? 'disabled' : ''}><option value="1" ${e?.dir === 1 ? 'selected' : ''}>做多</option><option value="-1" ${e?.dir === -1 ? 'selected' : ''}>做空</option></select></label>
        <label class="qbs-field">开仓时间<input id="fOpen" type="datetime-local" step="1" required value="${e ? toLocalInput(e.opened) : ''}" ${e ? 'disabled' : ''}></label>
        <label class="qbs-field">平仓时间<input id="fClose" type="datetime-local" step="1" required value="${e ? toLocalInput(e.closed) : ''}" ${e ? 'disabled' : ''}></label>
      </div>
      <div class="qb-row">
        <label class="qbs-field">开仓均价<input id="fAvg" type="number" step="any" required value="${e?.avg ?? ''}"></label>
        <label class="qbs-field">平仓均价<input id="fExit" type="number" step="any" required value="${e?.exit ?? ''}"></label>
        <label class="qbs-field">最大数量<input id="fQty" type="number" step="any" required value="${e?.qty ?? ''}"></label>
        <label class="qbs-field">已实现盈亏 U<input id="fPnl" type="number" step="any" value="${Number.isFinite(e?.pnl) ? e.pnl : ''}"></label>
      </div>
      <div class="qb-row">
        <label class="qbs-field">结构止损价（建议填，用于算真实 R）<input id="fStop" type="number" step="any" value="${e?.stop > 0 ? e.stop : ''}"></label>
        <label class="qbs-field">计划风险 1R (U)<input id="fPlan" type="number" step="any" value="${e?.plan > 0 ? e.plan : ''}"></label>
      </div>
      <label class="qbs-field">当时的入场逻辑 / 备注<textarea id="fNote" rows="2">${esc(e?.note || '')}</textarea></label>
      <div id="fErr" class="qb-warn" style="font-size:12.5px"></div>
      <div class="qb-row" style="justify-content:flex-end"><button type="button" class="qb-btn" id="fCancel">取消</button><button type="submit" class="qb-btn primary" id="fSubmit">${e ? '保存' : '拉取前后 200 根并保存'}</button></div>
    </form>`);
    document.getElementById('fCancel').onclick = closeModal;
    document.getElementById('qblf').onsubmit = async ev => {
      ev.preventDefault();
      const err = document.getElementById('fErr'), btn = document.getElementById('fSubmit');
      const num = id => document.getElementById(id).value === '' ? null : Number(document.getElementById(id).value);
      const patch = { avg: num('fAvg'), exit: num('fExit'), qty: num('fQty'), pnl: num('fPnl'), stop: num('fStop'), plan: num('fPlan'), note: document.getElementById('fNote').value.trim() };
      try {
        let item;
        if (e) item = H.normalize({ ...e, ...patch, _editedAt: Date.now() }, { allowNoBars: !hasBars(e) });
        else {
          const sym = document.getElementById('fSym').value.trim().toUpperCase(), dir = Number(document.getElementById('fDir').value);
          const opened = parseBjtInput(document.getElementById('fOpen').value), closed = parseBjtInput(document.getElementById('fClose').value);
          if (!Number.isFinite(opened) || !Number.isFinite(closed) || closed < opened) throw Error('请检查开仓与平仓时间');
          btn.disabled = true;
          const mk = await fetchLiveCandles(sym, opened, closed, m => { btn.textContent = m; });
          item = H.normalize({ source: 'live', sym, dir, opened, closed, ...patch, ...mk });
        }
        await dbPut([item]).catch(() => {});
        cases.set(item.id, item); invalidateCaches();
        progress.curation[item.id] = 'approved'; saveProgress();
        ensureAutoQuestions(); refreshQuestionsFor(item); updateGlobalBadges();
        closeModal();
        root.showToast?.(e ? '✓ 已更新成交' : `✓ 已录入 ${item.sym}（${item.dataSource}），去复盘吧`, 'ok', 2400);
        S.tab = 'ledger'; S.ledgerView = 'trade'; S.tradeId = item.id;
        if (S.open) renderStudio(); else openStudio({ caseId: item.id });
      } catch (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = e ? '保存' : '拉取前后 200 根并保存'; }
    };
  }

  function openBinanceImportModal(parsed, fileCount = 1) {
    const H = Hc();
    const all = parsed.trades;
    const isNew = t => !cases.has(t.id);
    const newAll = all.filter(isNew);
    const existN = all.length - newAll.length;
    const nowSec = Date.now() / 1000;
    const scopeList = scope => {
      if (scope === '365d') return newAll.filter(t => t.closed >= nowSec - 365 * 86400);
      if (scope === '90d') return newAll.filter(t => t.closed >= nowSec - 90 * 86400);
      if (scope === 'big') return newAll.filter(t => Math.abs(t.pnl || 0) >= 100);
      return newAll;
    };
    const netAll = all.reduce((a, t) => a + (Number.isFinite(t.pnl) ? t.pnl : 0), 0);
    const wins = all.filter(t => t.pnl > 0).length;
    const rangeTxt = parsed.dateRange ? `${dt(parsed.dateRange[0], true)} ~ ${dt(parsed.dateRange[1], true)}` : '—';
    let stopFlag = false;

    mountModal(`📥 导入币安合约历史（${fileCount} 个文件）`, `
      <div class="qb-stats">
        ${kpi('解析已平仓', all.length + ' 笔')}
        ${kpi('新增 / 已有跳过', `${newAll.length} / ${existN}`, newAll.length ? 'qb-up' : '')}
        ${kpi('胜率', pct(all.length ? wins / all.length : null))}
        ${kpi('合计净盈亏', signed(netAll) + ' U', clr(netAll))}
        ${kpi('时间跨度', rangeTxt)}
      </div>
      <div class="qb-dim">原始成交 ${parsed.fillCount.toLocaleString()} 条${parsed.posFiles ? ` + 仓位表 ${parsed.posFiles} 份` : ''} · 已存在的 ${existN} 笔将完整保留原有复盘、标签与 K 线，绝不重复。</div>
      ${newAll.length ? `
      <div class="qbs-panel" style="margin:4px 0">
        <label class="qbs-field">导入范围
          <select id="impScope">
            <option value="all" selected>全部新增（${newAll.length} 笔 · 推荐，总览看全历史）</option>
            <option value="365d">仅近 1 年新增（${scopeList('365d').length} 笔）</option>
            <option value="90d">仅近 90 天新增（${scopeList('90d').length} 笔）</option>
            <option value="big">仅重点大额 |盈亏| ≥ 100U（${scopeList('big').length} 笔）</option>
          </select>
        </label>
        <label class="qb-row" style="margin-top:10px;font-size:13px;cursor:pointer">
          <input type="checkbox" id="impAutoHydrate" checked>
          <span>导入后自动为<b>最近 30 天内（最多 15 笔）</b>新增交易拉取前后 200 根 15m K 线并生成训练题</span>
        </label>
        <div class="qb-dim" style="margin-top:4px">其余历史单会瞬间入库（总览、年份统计、冷却期/连亏自动标记立刻可用），随时点开单笔自动拉 K 线，或在「实盘档案」点「☁ 批量补 K 线 / 出题」。</div>
      </div>
      <div id="impProgWrap" hidden style="display:grid;gap:6px">
        <div class="qb-dim" id="impProgTxt">准备导入…</div>
        <div style="height:6px;background:var(--qb-track);border-radius:999px;overflow:hidden"><div id="impBar" style="height:100%;width:0;background:var(--qb-sky);transition:width .15s"></div></div>
      </div>
      <div class="qb-row" style="justify-content:flex-end">
        <button type="button" class="qb-btn" id="impCancel">取消</button>
        <button type="button" class="qb-btn primary" id="impGo">确认导入 ${newAll.length} 笔新增</button>
      </div>` : `
      <div class="qb-alert">这批文件里的 ${all.length} 笔交易均已在本地库中，无需重复导入。</div>
      <div class="qb-row" style="justify-content:flex-end"><button type="button" class="qb-btn primary" id="impCancel">关闭</button></div>`}
    `);

    const cancelBtn = document.getElementById('impCancel');
    cancelBtn.onclick = () => { stopFlag = true; closeModal(); };
    const scopeSel = document.getElementById('impScope');
    const goBtn = document.getElementById('impGo');
    if (scopeSel && goBtn) {
      scopeSel.onchange = () => { goBtn.textContent = `确认导入 ${scopeList(scopeSel.value).length} 笔新增`; };
      goBtn.onclick = async () => {
        const picked = scopeList(scopeSel.value);
        if (!picked.length) { root.showToast?.('当前范围没有新增交易', 'warn'); return; }
        goBtn.disabled = true; scopeSel.disabled = true;
        const autoHydrate = !!document.getElementById('impAutoHydrate')?.checked;
        const normItems = [];
        for (const t of picked) {
          try { normItems.push(H.normalize(t, { allowNoBars: true })); } catch {}
        }
        await dbPut(normItems).catch(() => {});
        for (const c of normItems) {
          cases.set(c.id, c);
          progress.curation[c.id] = 'approved';
        }
        invalidateCaches(); saveProgress(); updateGlobalBadges();

        // 若勾选自动拉取，只对最近 30 天（或如果本身只导了 <=15 笔则全部）逐笔拉取 ±200 根 15m K 线并出题
        const recent = normItems.filter(c => c.closed >= nowSec - 30 * 86400).sort((a, b) => b.opened - a.opened);
        const toHydrate = autoHydrate ? (normItems.length <= 15 ? normItems.slice().sort((a, b) => b.opened - a.opened) : recent.slice(0, 15)) : [];
        if (toHydrate.length) {
          const wrap = document.getElementById('impProgWrap');
          const txt = document.getElementById('impProgTxt');
          const bar = document.getElementById('impBar');
          wrap.hidden = false;
          cancelBtn.textContent = '⏹ 停止拉取（已导入数据保留）';
          let ok = 0, fail = 0;
          for (let i = 0; i < toHydrate.length; i++) {
            if (stopFlag) break;
            const c = toHydrate[i];
            txt.textContent = `已入库 ${normItems.length} 笔 · 正在拉取 ${c.sym} (${dt(c.opened, true)}) 前后 200 根 K 线 (${i + 1}/${toHydrate.length})… 成功 ${ok}${fail ? ` · 跳过 ${fail}` : ''}`;
            bar.style.width = `${Math.round((i / toHydrate.length) * 100)}%`;
            try { await hydrateCaseBars(c, { genQuestions: true }); ok++; }
            catch { fail++; }
            await new Promise(r => setTimeout(r, 120));
          }
          bar.style.width = '100%';
          root.showToast?.(`✓ 已导入 ${normItems.length} 笔实盘，补齐 ${ok} 笔 K 线并生成训练题`, 'ok', 3200);
        } else {
          root.showToast?.(`✓ 已秒级导入 ${normItems.length} 笔实盘（总览与自动风控统计已就绪）`, 'ok', 3000);
        }
        closeModal();
        S.tab = 'ledger'; S.ledgerView = 'overview'; S.period = 'all'; S.ledgerFilter = null;
        if (S.open) renderStudio(); else openStudio({ tab: 'ledger' });
      };
    }
  }

  function openBatchHydrateModal(scopeTrades = []) {
    const missing = scopeTrades.filter(c => !hasBars(c));
    if (!missing.length) { root.showToast?.('当前范围全部交易都已有 K 线', 'ok'); return; }
    const pickPreset = mode => {
      if (mode === 'recent20') return missing.slice().sort((a, b) => b.opened - a.opened).slice(0, 20);
      if (mode === 'big30') return missing.slice().sort((a, b) => Math.abs(b.pnl || 0) - Math.abs(a.pnl || 0)).slice(0, 30);
      if (mode === 'loss20') return missing.filter(c => (c.pnl || 0) < 0).sort((a, b) => (a.pnl || 0) - (b.pnl || 0)).slice(0, 20);
      return missing.slice().sort((a, b) => b.opened - a.opened).slice(0, 100);
    };
    let stopFlag = false;
    mountModal(`☁ 批量补齐 K 线与出题（当前范围缺 ${missing.length} 笔）`, `
      <div class="qb-dim">每笔严格只拉取交易区间<b>前后 200 根 15m K 线</b>，结果永久缓存在本机浏览器 IndexedDB；已下架品种会自动跳过并保留成交数据。</div>
      <label class="qbs-field">选择批次
        <select id="bhMode">
          <option value="recent20">最近 20 笔未拉 K 线的交易（${pickPreset('recent20').length} 笔）</option>
          <option value="big30">按 |盈亏| 最大优先前 30 笔重点实盘（${pickPreset('big30').length} 笔）</option>
          <option value="loss20">按亏损最大优先前 20 笔专攻错题（${pickPreset('loss20').length} 笔）</option>
          <option value="all100">当前范围最多 100 笔（${pickPreset('all100').length} 笔）</option>
        </select>
      </label>
      <label class="qb-row" style="font-size:13px;cursor:pointer">
        <input type="checkbox" id="bhGenQ" checked>
        <span>拉取成功后自动按走势类型生成决策点训练题（浮盈大回吐 → 持有/兑现，违规 → 再入场等）</span>
      </label>
      <div id="bhProgWrap" hidden style="display:grid;gap:6px">
        <div class="qb-dim" id="bhProgTxt">准备中…</div>
        <div style="height:6px;background:var(--qb-track);border-radius:999px;overflow:hidden"><div id="bhBar" style="height:100%;width:0;background:var(--qb-up);transition:width .15s"></div></div>
      </div>
      <div class="qb-row" style="justify-content:flex-end">
        <button type="button" class="qb-btn" id="bhCancel">关闭</button>
        <button type="button" class="qb-btn primary" id="bhGo">开始批量拉取</button>
      </div>
    `);
    const cancelBtn = document.getElementById('bhCancel');
    const goBtn = document.getElementById('bhGo');
    const modeSel = document.getElementById('bhMode');
    cancelBtn.onclick = () => { stopFlag = true; closeModal(); if (S.open) renderStudio(); };
    goBtn.onclick = async () => {
      const list = pickPreset(modeSel.value);
      if (!list.length) { root.showToast?.('该批次没有待拉取的交易', 'warn'); return; }
      goBtn.disabled = true; modeSel.disabled = true;
      const genQuestions = !!document.getElementById('bhGenQ')?.checked;
      document.getElementById('bhProgWrap').hidden = false;
      cancelBtn.textContent = '⏹ 停止';
      const txt = document.getElementById('bhProgTxt'), bar = document.getElementById('bhBar');
      let ok = 0, fail = 0;
      for (let i = 0; i < list.length; i++) {
        if (stopFlag) break;
        const c = list[i];
        txt.textContent = `正在拉取 ${c.sym} (${dt(c.opened, true)}) · ${i + 1}/${list.length} · 成功 ${ok}${fail ? ` · 跳过 ${fail}` : ''}`;
        bar.style.width = `${Math.round((i / list.length) * 100)}%`;
        try { await hydrateCaseBars(c, { genQuestions }); ok++; }
        catch { fail++; }
        await new Promise(r => setTimeout(r, 150));
      }
      bar.style.width = '100%';
      txt.textContent = `${stopFlag ? '已停止' : '已完成'}：成功补齐 ${ok} 笔${fail ? `，跳过 ${fail} 笔（可能已下架）` : ''}`;
      cancelBtn.textContent = '完成';
      root.showToast?.(`✓ 批量补齐 ${ok} 笔 K 线${genQuestions ? '并生成题目' : ''}`, 'ok', 2800);
      if (S.open) renderStudio();
    };
  }

  let _ragState = { dir: 0, source: 'all' };
  async function openRag(opts = {}) {
    const Q = Qc();
    if (opts.dir != null) _ragState.dir = opts.dir;
    else if (typeof QO !== 'undefined' && QO.open) _ragState.dir = QO.side === '空' ? -1 : 1;

    const q = getCurrentQueryBars(opts);
    const blind = opts.blind !== undefined ? !!opts.blind : (typeof trLocked === 'function' && trLocked());
    const revealed = opts.revealed !== undefined ? !!opts.revealed : (typeof TR !== 'undefined' && TR.active && !!TR.revealed);

    // 优先委托统一「历史镜像」同屏对照抽屉（零主图破坏、6 源索引、盲测门禁与单实例 LWC 对照）
    if (root.MirrorDrawer?.open) {
      await syncStore();
      await ensureLogic();
      return root.MirrorDrawer.open({
        mode: opts.mode || ((typeof TR !== 'undefined' && TR.active) ? 'practice' : 'main'),
        sym: opts.sym || q.sym || (typeof currentSym !== 'undefined' ? currentSym : ''),
        tf: opts.tf || q.tf || (typeof activeTF !== 'undefined' ? activeTF : '1D'),
        bars: q.bars,
        barIdx: q.barIdx,
        t0: q.t0,
        dir: _ragState.dir,
        blind,
        revealed,
        decisionCommitted: opts.decisionCommitted,
        sessionId: opts.sessionId ?? ((typeof TR !== 'undefined' && TR.active) ? (TR.archiveId ?? null) : null),
        lockedTags: opts.lockedTags,
        tagRefs: opts.tagRefs,
        autoRun: opts.autoRun !== false,
      });
    }

    const { bars, bar } = q;
    if (!bar || bars.length < 6) { root.showToast?.('⚠ 当前图表 K 线不足（至少 6 根）', 'warn'); return; }
    const symName = blind ? '盲测当前盘面' : (typeof DATA !== 'undefined' ? `${DATA.meta.symbol} · ${typeof activeTF !== 'undefined' ? activeTF : ''}` : '当前图表');
    mountModal(`🪞 历史镜像 <span class="qb-pill">${esc(symName)}</span>`, '<div class="qb-dim">匹配中…</div>');
    await syncStore(); await ensureLogic();
    const render = () => {
      const res = Q.searchSimilar(bars, [...cases.values()], { dir: _ragState.dir, source: _ragState.source, topK: 8, minScore: 25, progress, excludeSym: typeof currentSym !== 'undefined' ? currentSym : null, excludeTs: bar.time, featureCache: featCache, onlyApproved: true });
      const qf = res.queryFeat, s = res.summary, rel = relatedRules(res.matches);
      const b = document.getElementById('qbBody'); if (!b) return;
      b.innerHTML = `
        <div class="qb-row qb-between">
          <div class="qb-row"><div class="qb-seg" id="rgDir">${[[0, '双向'], [1, '做多'], [-1, '做空']].map(([d, l]) => `<button type="button" data-d="${d}" class="${_ragState.dir === d ? 'active' : ''}">${l}</button>`).join('')}</div>
            <div class="qb-seg" id="rgSrc">${[['all', '全部'], ['live', '仅实盘'], ['practice', '仅练习']].map(([v, l]) => `<button type="button" data-s="${v}" class="${_ragState.source === v ? 'active' : ''}">${l}</button>`).join('')}</div></div>
          <button type="button" class="qb-btn sm primary" id="rgStudio">实盘档案</button>
        </div>
        ${blind ? '' : reminderHtml()}
        ${qf ? `<div class="qb-row" style="background:var(--qb-well2);border:1px solid var(--qb-line);border-radius:9px;padding:8px 11px"><span class="qb-dim">当前盘面：</span><span class="qb-pill">${esc(qf.envKey)}</span>${qf.structTags.map(t => `<span class="qb-pill dim">${esc(t)}</span>`).join('')}${qf.allLabels.map(t => `<span class="qb-pill up">${esc(t)}</span>`).join('')}</div>` : ''}
        ${res.matches.length ? `
          <div class="qb-stats">${kpi('匹配 / 题库', `${s.total} / ${res.poolSize}`)}${kpi('参考比例', pct(s.winRate), s.winRate >= 0.5 ? 'qb-up' : 'qb-down')}${kpi('盈 / 亏', `${s.wins} / ${s.losses}`)}${kpi('平均 R', s.avgR != null ? signed(s.avgR) + 'R' : '—', clr(s.avgR))}</div>
          ${rel.length ? `<div class="qb-alert">📏 相关规则：${rel.slice(0, 4).map(r => `<b>${esc(r.label)}</b>（相似题中违反 ${r.n} 次）`).join('；')}</div>` : ''}
          <div class="qb-cards">${res.matches.map((m, i) => {
            const c = m.case, meta = noteOf(c), lsn = meta.reflection?.nextAction || meta.text || c.question || '';
            return `<div class="qb-card">
              <div class="qb-row qb-between"><span><b>${esc(c.sym)}</b> <span class="${c.dir === 1 ? 'qb-up' : 'qb-down'}">${sideStr(c.dir)}</span> <span class="qb-pill ${c.source === 'live' ? 'live' : ''}">${c.source === 'live' ? '实盘' : '练习'}</span> ${pathBadge(c)}</span><span class="qb-score">${m.score}%</span></div>
              <div class="qb-dim">${dt(c.opened, c.tf === '1D')} · ${esc(c.tf)} · <b class="${clr(c.pnl)}">${signed(c.pnl)}</b></div>
              <div class="qb-row" style="gap:4px">${m.reasons.map(x => `<span class="qb-pill dim">${esc(x)}</span>`).join('')}</div>
              ${lsn ? `<div style="font-size:12.5px">${esc(String(lsn).slice(0, 90))}</div>` : ''}
              <div class="qb-row"><button type="button" class="qb-btn sm primary" data-md="${i}">🎯 主图盲练</button><button type="button" class="qb-btn sm" data-mr="${i}">📊 主图复盘</button></div>
            </div>`;
          }).join('')}</div>` : `<div class="qb-dim" style="padding:20px;text-align:center;border:1px dashed var(--qb-line-dash);border-radius:10px">题库 ${res.poolSize} 题中暂无相似度 ≥25% 的题目。</div>`}`;
      b.querySelectorAll('#rgDir button').forEach(x => x.onclick = () => { _ragState.dir = +x.dataset.d; render(); });
      b.querySelectorAll('#rgSrc button').forEach(x => x.onclick = () => { _ragState.source = x.dataset.s; render(); });
      document.getElementById('rgStudio').onclick = () => openStudio({ tab: 'ledger' });
      b.querySelectorAll('[data-md]').forEach(x => x.onclick = () => launchMainPractice(res.matches[+x.dataset.md].case));
      b.querySelectorAll('[data-mr]').forEach(x => x.onclick = () => launchMainReplay(res.matches[+x.dataset.mr].case));
    };
    render();
  }

  // 练习结算横幅「📥 核对入题库」→ 收件箱聚焦该局
  async function curateSession(sessionId) { await openStudio({ tab: 'inbox', sessionId }); }

  // ==================== 键盘 ====================
  document.addEventListener('keydown', e => {
    if (root.isPostTradeTagOpen?.() || root.isTagStudioOpen?.() || root.MirrorDrawer?.isOpen?.()) return;
    if (e.key === 'Escape') {
      if (document.getElementById('qbankModalBackdrop')) { closeModal(); e.stopPropagation(); return; }
      if (S.open) { closeStudio(); e.stopPropagation(); }
      return;
    }
    if (!S.open || S.tab !== 'inbox' || document.getElementById('qbankModalBackdrop')) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const c = cases.get(S.inboxCursor);
    const { flat } = inboxItems();
    const i = flat.findIndex(x => x.id === S.inboxCursor);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = flat[Math.max(0, Math.min(flat.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (n) { S.inboxCursor = n.id; renderInbox(); }
    } else if (!c) return;
    else if (e.key === 't' || e.key === 'T') { e.preventDefault(); openInboxRetag(c); }
    else if ((e.key === 'a' || e.key === 'A') && e.shiftKey) { e.preventDefault(); inboxApproveGroup(c); }
    else if (e.key === 'a' || e.key === 'A') { e.preventDefault(); inboxApprove(c); }
    else if (e.key === 's' || e.key === 'S') { e.preventDefault(); if (statusOf(c) !== 'skipped') inboxSkip(c); }
    else if (e.key === ' ') { e.preventDefault(); launchMainReplay(c); }
  }, true);

  function syncStudioThemeBtn() {
    const btn = document.getElementById('qbsTheme');
    if (!btn) return;
    const light = document.documentElement.dataset.theme === 'light';
    btn.textContent = light ? '☾ 暗色' : '☀ 亮色';
    btn.title = light ? '切换深色主题' : '切换浅色主题';
  }
  window.addEventListener('chanlun:theme-changed', syncStudioThemeBtn);
  window.addEventListener('chanlun:tags-changed', () => {
    if (!S.open || S.tab !== 'inbox') return;
    syncStore().then(() => { if (S.open && S.tab === 'inbox') renderInbox(); }).catch(() => {});
  });

  async function importExternalCase(payload) {
    await syncStore();
    const H = Hc();
    const item = H.normalize(payload, { allowNoBars: !(payload?.bars?.length || payload?.minutes?.length) });
    await dbPut([item]).catch(() => {});
    cases.set(item.id, item);
    invalidateCaches();
    progress.curation[item.id] = 'approved';
    saveProgress();
    ensureAutoQuestions();
    refreshQuestionsFor(item);
    updateGlobalBadges();
    root.CaseIndex?.rebuild?.().catch?.(() => {});
    return item;
  }

  function _toTupleBars(bars, anchorStart, anchorEnd) {
    if (!Array.isArray(bars) || !bars.length) return [];
    const tuples = [];
    for (const b of bars) {
      if (Array.isArray(b) && b.length >= 5) {
        tuples.push([Number(b[0]), Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4]), Number(b[5] || 0)]);
      } else if (b && Number.isFinite(Number(b.time))) {
        tuples.push([Number(b.time), Number(b.open), Number(b.high), Number(b.low), Number(b.close), Number(b.volume || 0)]);
      }
    }
    if (!tuples.length) return [];
    if (!Number.isFinite(anchorStart)) return tuples.slice(-180);
    let i0 = 0;
    for (let i = 0; i < tuples.length; i++) {
      if (tuples[i][0] <= anchorStart) i0 = i;
      else break;
    }
    let i1 = i0;
    const endRef = Number.isFinite(anchorEnd) ? anchorEnd : anchorStart;
    for (let i = i0; i < tuples.length; i++) {
      if (tuples[i][0] <= endRef) i1 = i;
      else break;
    }
    const lo = Math.max(0, i0 - 80);
    const hi = Math.min(tuples.length, i1 + 50);
    return tuples.slice(lo, hi);
  }

  function _snapToBarTs(tuples, rawTs) {
    const t = Math.round(Number(rawTs) || 0);
    if (!Array.isArray(tuples) || !tuples.length) return t;
    let best = tuples[0][0];
    let bestDiff = Math.abs(best - t);
    for (let i = 1; i < tuples.length; i++) {
      const bt = tuples[i][0];
      const d = Math.abs(bt - t);
      if (d < bestDiff) { bestDiff = d; best = bt; }
      if (bt > t && d > bestDiff) break;
    }
    return Math.round(best);
  }

  async function approveFromAudit(session, tl, audit, diag, bars) {
    if (!session || !tl) return { ok: false, error: 'missing timeline' };
    await syncStore();
    const sym = String(tl.sym || session.sym || 'BTC').split('+')[0].toUpperCase();
    const tf = tl.tf || session.tf || '1H';
    const dir = tl.side === '空' ? -1 : 1;
    const barTuples = _toTupleBars(bars, tl.entryTs, tl.exitTs);
    const openedRaw = _snapToBarTs(barTuples, tl.entryTs);
    const closedRaw = _snapToBarTs(barTuples, tl.exitTs || tl.entryTs);
    const opened = Math.min(openedRaw, closedRaw);
    const closed = Math.max(openedRaw, closedRaw);
    const clampT = ts => Math.max(opened, Math.min(closed, _snapToBarTs(barTuples, ts)));
    const legs = [];
    for (const e of (tl.entryLegs || [])) {
      const px = Number(e.price);
      if (Number.isFinite(e.ts) && px > 0) {
        legs.push({ t: clampT(e.ts), price: px, role: e.isAdd ? '加' : '开' });
      }
    }
    if (!legs.length && Number.isFinite(opened) && Number(tl.avgEntry) > 0) {
      legs.push({ t: opened, price: Number(tl.avgEntry), role: '开' });
    }
    for (const x of (tl.exitLegs || [])) {
      const px = Number(x.price);
      if (Number.isFinite(x.ts) && px > 0) {
        legs.push({ t: clampT(x.ts), price: px, role: x.partial ? '减' : '平' });
      }
    }
    const qId = audit?.quadrant || diag?.recommendedQuadrant || '';
    const quadLbl = {
      gg: '教科书好单',
      gb: '好决策坏运气',
      wr: '毒药单（警惕）',
      bb: '典型错题',
    }[qId] || '高价值复盘';
    const noteParts = [];
    if (audit?.lesson) noteParts.push(audit.lesson);
    if (diag?.suggestedAnswerText) noteParts.push(diag.suggestedAnswerText);
    const stopVal = Number(tl.initialStop ?? tl.finalStop);
    const payload = {
      id: `pr-audit-${session.id || Date.now()}-${String(tl.posKey || tl.pid).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 28)}`,
      source: 'practice',
      sessionId: session.id ?? null,
      posKey: tl.posKey || '',
      sym,
      tf,
      dir,
      opened,
      closed,
      avg: Number(tl.avgEntry),
      exit: Number(tl.exitPrice || tl.avgEntry),
      stop: Number.isFinite(stopVal) && stopVal > 0 ? stopVal : null,
      pnl: Number(tl.pnlU) || 0,
      legs,
      bars: barTuples,
      entryTags: Array.isArray(tl.entryTags) ? tl.entryTags.slice() : [],
      exitTags: Array.isArray(tl.exitTags) ? tl.exitTags.slice() : [],
      reviewNote: noteParts.join(' · ') || tl.reviewNote || '',
      note: `[${quadLbl}] ${noteParts.join(' · ') || '盲视重审收录'}`.trim(),
      flagged: qId === 'bb' || qId === 'wr',
    };
    const item = await importExternalCase(payload);
    setNote(item.id, {
      tag: quadLbl,
      text: noteParts.join(' · ') || noteOf(item)?.text || '',
    });
    const qs = questionsOf(item);
    return { ok: true, id: item.id, qCount: qs.length || 1 };
  }

  async function importMissedSpot(session, spot, bars) {
    if (!session || !spot || !Number.isFinite(Number(spot.ts))) return { ok: false, error: 'missing spot' };
    await syncStore();
    const sym = String(spot.sym || session.sym || 'BTC').split('+')[0].toUpperCase();
    const tf = spot.tf || session.tf || '1H';
    const dir = spot.side === '空' ? -1 : 1;
    const barTuples = _toTupleBars(bars, spot.ts, spot.ts);
    const spotTs = _snapToBarTs(barTuples, spot.ts);
    const spotPx = Number(spot.price);
    if (!(spotPx > 0)) return { ok: false, error: '无效价格' };
    const kindLbl = spot.kind === 'good_skip' ? '精彩忍手' : '踏空漏单';
    const payload = {
      id: `pr-spot-${session.id || Date.now()}-${String(spot.id || spotTs).replace(/[^a-zA-Z0-9_-]/g, '')}`,
      source: 'practice',
      sessionId: session.id ?? null,
      replaySpot: true,
      sym,
      tf,
      dir,
      opened: spotTs,
      closed: spotTs,
      avg: spotPx,
      exit: spotPx,
      stop: null,
      pnl: 0,
      legs: [{ t: spotTs, price: spotPx, role: spot.kind === 'good_skip' ? '忍手' : '漏单' }],
      bars: barTuples,
      entryTags: [],
      exitTags: [],
      reviewNote: spot.note || '',
      note: `[${kindLbl}] ${spot.note || `${sym} ${tf} ${spot.side}机会点`}`,
      flagged: spot.kind !== 'good_skip',
    };
    const item = await importExternalCase(payload);
    setNote(item.id, {
      tag: kindLbl,
      text: spot.note || `${kindLbl}（${spot.side} · ${spotPx}）`,
    });
    return { ok: true, id: item.id };
  }

  root.QBankUI = {
    setup: () => { ensureStyles(); return renderSideTab(); },
    renderSideTab, openStudio, closeStudio, openRag, curateSession, openReplayCaptureModal,
    startBankDrill, startTraining, launchMainPractice, launchMainReplay,
    recordMainTrainerRun, gradeQuestion, hasNextInQueue, nextInQueue, syncStore,
    importExternalCase, openInboxRetag, approveFromAudit, importMissedSpot,
  };
})(typeof window !== 'undefined' ? window : globalThis);
