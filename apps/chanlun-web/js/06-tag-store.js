// js/06-tag-store.js — 标签目录持久化、跨存档原子更新、表单 DOM 同步 & 平仓后快捷打标卡
(function (root) {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const Core = () => root.TagCore;
  const J_KEY = 'chan_journal_v1';
  const TPL_KEY = 'chanlun.quick.templates.v1';

  const esc = s => window.MarketShared.esc(s);

  const fmtPx = v => {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const a = Math.abs(n);
    const d = a >= 1000 ? 1 : a >= 1 ? 2 : a >= 0.01 ? 4 : 6;
    return n.toLocaleString('en-US', { maximumFractionDigits: d });
  };
  const fmtSigned = (v, d = 1, suffix = '') => {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return `${n >= 0 ? '+' : ''}${n.toFixed(d)}${suffix}`;
  };

  let _catalog = null;

  function loadCatalogFromLS() {
    const c = Core();
    if (!c) return null;
    try {
      const raw = localStorage.getItem(c.STORAGE_KEY);
      if (!raw) return c.createDefaultCatalog(0);
      return c.normalizeCatalog(JSON.parse(raw));
    } catch {
      return c.createDefaultCatalog(0);
    }
  }

  function getCatalog() {
    if (!_catalog) _catalog = loadCatalogFromLS();
    return _catalog;
  }

  function getStoredCatalogForSync() {
    const c = Core();
    if (!c) return null;
    try {
      const raw = localStorage.getItem(c.STORAGE_KEY);
      if (!raw) return null;
      return c.normalizeCatalog(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  function emitChanged(reason) {
    try {
      window.dispatchEvent(new CustomEvent('chanlun:tags-changed', { detail: { reason: reason || 'update' } }));
    } catch {}
  }

  function refreshAllViews() {
    const safe = fn => { try { fn(); } catch (e) { console.warn('[TagStore.refreshAllViews]', e); } };
    if (typeof renderJournal === 'function') safe(() => renderJournal());
    if (typeof renderTrainerSessions === 'function') safe(() => renderTrainerSessions());
    if (typeof qoIsOpen === 'function' && qoIsOpen() && typeof qoRender === 'function') safe(() => qoRender(false));
    if (typeof prDraft !== 'undefined' && prDraft && typeof prRenderSignals === 'function') safe(() => prRenderSignals());
    if (typeof window.refreshTagStudio === 'function' && window.isTagStudioOpen?.()) safe(() => window.refreshTagStudio());
    if (PostTradeTagCard.isOpen()) safe(() => PostTradeTagCard.refreshCatalog());
    safe(() => refreshTagBadges());
    safe(() => window.MobileUX?.sync?.());
  }

  function saveCatalog(next, opts = {}) {
    const c = Core();
    if (!c) return false;
    _catalog = c.normalizeCatalog(next);
    try {
      localStorage.setItem(c.STORAGE_KEY, JSON.stringify(_catalog));
    } catch {
      window.showToast?.('⚠ 标签配置保存失败（存储空间不足）', 'warn', 2600);
      return false;
    }
    if (!opts.silentSync) {
      window.PracticeSync?.markPrefsDirty?.('tags');
    }
    syncEntryTagDom();
    emitChanged(opts.reason || 'save');
    refreshAllViews();
    return true;
  }

  function applyRemoteCatalog(raw) {
    const c = Core();
    if (!c || !raw || typeof raw !== 'object') return false;
    return saveCatalog(raw, { silentSync: true, reason: 'sync' });
  }

  function mergeImportedCatalog(raw) {
    const c = Core();
    if (!c || !raw || typeof raw !== 'object') return { added: 0 };
    const res = c.mergeImportedCatalog(getCatalog(), raw, Date.now());
    if (res.added > 0) saveCatalog(res.catalog, { reason: 'import' });
    return { added: res.added };
  }

  function getEntryCatalog() {
    const c = Core();
    if (!c) return root.QuickCore?.SIGNAL_CATALOG || [];
    return c.getEntryCatalogForQuickOrder(getCatalog());
  }

  function findItem(phase, idOrLabel) {
    const c = Core();
    return c ? c.findItem(getCatalog(), phase, idOrLabel) : null;
  }

  function resolveEntryId(rawOrId) {
    const c = Core();
    const cat = getCatalog();
    if (!c || !cat) return String(rawOrId || '');
    const p = c.parseEntryLabel(rawOrId, cat);
    const hit = p.item || c.findItem(cat, 'entry', rawOrId);
    return hit ? hit.id : p.base;
  }

  function formatEntry(idOrLabel, level) {
    const c = Core();
    const cat = getCatalog();
    if (!c || !cat) return level ? `${idOrLabel}(${level})` : String(idOrLabel || '');
    const hit = c.findItem(cat, 'entry', idOrLabel);
    if (hit) return c.formatEntryLabel(hit, level);
    return level ? `${idOrLabel}(${level})` : String(idOrLabel || '');
  }

  function toneOf(phase, rawLabel) {
    const c = Core();
    const cat = getCatalog();
    if (!c || !cat) return phase === 'exit' ? 'amber' : 'blue';
    const base = phase === 'entry' ? c.parseEntryLabel(rawLabel, cat).base : String(rawLabel || '').trim();
    const exact = cat.items.find(it => it.phase === phase && (it.label === base || it.id === base));
    return exact ? exact.tone : 'slate';
  }

  function syncEntryTagDom() {
    const panel = document.querySelector('#jLogicTags .lt-panel[data-panel="entry"]');
    if (!panel) return;
    const prevActive = new Set();
    const prevLevels = {};
    panel.querySelectorAll('.logic-tag').forEach(b => {
      if (b.classList.contains('active')) prevActive.add(b.dataset.val);
      if (b.dataset.level) prevLevels[b.dataset.val] = b.dataset.level;
    });
    const groups = getEntryCatalog();
    panel.innerHTML = groups.map(g => {
      const btns = g.items.map(it => {
        const active = prevActive.has(it.id) ? ' active' : '';
        const lv = it.maLevels ? (prevLevels[it.id] || it.defaultLevel || it.maLevels[0]) : '';
        const lvAttr = lv ? ` data-level="${esc(lv)}"` : '';
        const lvSpan = lv ? `<span class="lt-ma-lv" title="点击切换均线级别">${esc(lv)}</span>` : '';
        return `<button type="button" class="logic-tag${active}" data-cat="entry" data-group="${esc(g.key)}" data-group-label="${esc(g.label)}" data-val="${esc(it.id)}" data-label="${esc(it.label)}"${lvAttr}${it.desc ? ` title="${esc(it.desc)}"` : ''}>${esc(it.short || it.label)}${lvSpan}</button>`;
      }).join('');
      return `<div class="lt-group" data-group-key="${esc(g.key)}" data-group-label="${esc(g.label)}"><span class="lt-glabel">${esc(g.label)}</span>${btns}</div>`;
    }).join('');
    if (typeof updateLtCounts === 'function') updateLtCounts();
  }

  function readJournal() {
    if (typeof jLoad === 'function') return jLoad();
    try { return JSON.parse(localStorage.getItem(J_KEY)) || []; } catch { return []; }
  }
  function writeJournal(arr) {
    if (typeof jSave === 'function') jSave(arr);
    else { try { localStorage.setItem(J_KEY, JSON.stringify(arr)); } catch {} }
  }

  function readTemplates() {
    try { return JSON.parse(localStorage.getItem(TPL_KEY)) || []; } catch { return []; }
  }
  function writeTemplates(arr) {
    try { localStorage.setItem(TPL_KEY, JSON.stringify(arr)); } catch {}
    window.PracticeSync?.markPrefsDirty?.('templates');
  }

  async function cascadeTransformHistory({ phase, oldLabel, newLabel }) {
    const c = Core();
    if (!c) return { sessions: 0, journal: 0, templates: 0 };
    const cat = getCatalog();
    let sessionsChanged = 0;
    let journalChanged = 0;
    let templatesChanged = 0;

    // 1. 当前内存持仓
    if (typeof positions !== 'undefined' && Array.isArray(positions)) {
      for (const pos of positions) {
        if (!pos?.tags) continue;
        const res = c.renameTagInRecords([{ tags: pos.tags }], { phase, oldLabel, newLabel, catalog: cat });
        if (res.changedCount > 0) pos.tags = res.records[0].tags;
      }
    }

    // 2. 当前进行中 / 刚揭示的练习会话 TR.session
    let activeChanged = false;
    if (typeof TR !== 'undefined' && Array.isArray(TR.session) && TR.session.length) {
      const res = c.renameTagInRecords(TR.session, { phase, oldLabel, newLabel, catalog: cat });
      if (res.changedCount > 0) {
        TR.session = res.records;
        activeChanged = true;
      }
    }
    if (activeChanged && typeof trLocked === 'function' && trLocked() && typeof prCheckpoint === 'function') {
      prCheckpoint();
    }

    // 3. IndexedDB PracticeStore 全部存档（用 getFull 读取，避免丢失 market.candles 原始快照）
    if (typeof PracticeStore !== 'undefined') {
      await PracticeStore.ready;
      const list = PracticeStore.list(true);
      const activeId = (typeof TR !== 'undefined' && TR.active && !TR.revealed) ? TR.archiveId : null;
      for (const item of list) {
        if (!item || item.id === activeId || !Array.isArray(item.trades) || !item.trades.length) continue;
        const probe = c.renameTagInRecords(item.trades, { phase, oldLabel, newLabel, catalog: cat });
        if (!probe.changedCount) continue;
        const full = typeof PracticeStore.getFull === 'function' ? await PracticeStore.getFull(item.id) : item;
        if (!full || !Array.isArray(full.trades)) continue;
        const applied = c.renameTagInRecords(full.trades, { phase, oldLabel, newLabel, catalog: cat });
        if (applied.changedCount > 0) {
          await PracticeStore.put({ ...full, trades: applied.records });
          sessionsChanged++;
        }
      }
    }

    // 4. localStorage 交易日志 chan_journal_v1
    const jArr = readJournal();
    if (jArr.length) {
      const jRes = c.renameTagInRecords(jArr, { phase, oldLabel, newLabel, catalog: cat });
      if (jRes.changedCount > 0) {
        writeJournal(jRes.records);
        journalChanged = jRes.changedCount;
      }
    }

    // 5. 快速下单模板（仅开仓前标签）
    if (phase === 'entry') {
      const tpls = readTemplates();
      if (tpls.length) {
        const tRes = c.renameTagInTemplates(tpls, oldLabel, newLabel, cat);
        if (tRes.changedCount > 0) {
          writeTemplates(tRes.templates);
          templatesChanged = tRes.changedCount;
        }
      }
    }

    refreshAllViews();
    return { sessions: sessionsChanged, journal: journalChanged, templates: templatesChanged };
  }

  function addTag(input) {
    const c = Core();
    if (!c) return { ok: false, error: 'TagCore 未加载' };
    const res = c.createTag(getCatalog(), input, Date.now());
    if (!res.ok) return res;
    saveCatalog(res.catalog, { reason: 'create' });
    return res;
  }

  async function editTag(id, patch, { cascadeHistory = true } = {}) {
    const c = Core();
    if (!c) return { ok: false, error: 'TagCore 未加载' };
    const res = c.updateTag(getCatalog(), id, patch, Date.now());
    if (!res.ok) return res;
    saveCatalog(res.catalog, { reason: 'update' });
    if (res.renamed && cascadeHistory) {
      res.cascaded = await cascadeTransformHistory({
        phase: res.item.phase,
        oldLabel: res.oldLabel,
        newLabel: res.newLabel,
      });
    }
    return res;
  }

  async function removeTag(id, { removeFromHistory = false } = {}) {
    const c = Core();
    if (!c) return { ok: false, error: 'TagCore 未加载' };
    const res = c.deleteTag(getCatalog(), id, Date.now());
    if (!res.ok) return res;
    saveCatalog(res.catalog, { reason: 'delete' });
    if (removeFromHistory && res.removed) {
      res.cascaded = await cascadeTransformHistory({
        phase: res.removed.phase,
        oldLabel: res.removed.label,
        newLabel: null,
      });
    }
    return res;
  }

  async function purgeOrphanTag(phase, label) {
    return cascadeTransformHistory({ phase, oldLabel: label, newLabel: null });
  }

  function moveTag(id, dir) {
    const c = Core();
    if (!c) return false;
    const res = c.moveTag(getCatalog(), id, dir, Date.now());
    if (res.ok) saveCatalog(res.catalog, { reason: 'reorder' });
    return res.ok;
  }

  function restoreDefaults() {
    const c = Core();
    if (!c) return { restored: 0 };
    const res = c.restoreDefaultTags(getCatalog(), Date.now());
    saveCatalog(res.catalog, { reason: 'restore' });
    return { restored: res.restored };
  }

  function adoptOrphanTag(phase, label, extra = {}) {
    return addTag({ phase, label, group: extra.group || '自定义', tone: extra.tone || (phase === 'exit' ? 'amber' : 'blue'), desc: extra.desc || '' });
  }

  function buildActiveSessionView() {
    if (typeof TR === 'undefined' || !TR.active || TR.revealed) return null;
    return {
      id: TR.archiveId,
      sym: TR.sym || '',
      tf: TR.tf || '',
      cond: '进行中',
      isBlind: typeof trLocked === 'function' ? trLocked() : false,
      trades: Array.isArray(TR.session) ? TR.session : [],
    };
  }

  function buildLiveOpenPositions() {
    if (typeof positions === 'undefined' || !Array.isArray(positions) || !positions.length) return [];
    const bar = typeof curBar === 'function' ? curBar() : null;
    return positions.map(pos => {
      const ok = typeof posLayoutOk === 'function' ? posLayoutOk(pos) : true;
      const pnlU = (ok && bar && typeof pnlOf === 'function') ? pnlOf(pos, bar.close) : null;
      const curR = (ok && bar && typeof rNow === 'function') ? rNow(pos, bar.close) : null;
      return {
        ...pos,
        symbol: (ok && typeof DATA !== 'undefined' && DATA?.meta?.symbol) ? DATA.meta.symbol : pos.sym,
        currentPnlU: pnlU,
        currentR: curR,
      };
    });
  }

  function collectSnapshot({ includeAborted = false } = {}) {
    const c = Core();
    if (!c) return { closedPositions: [], allPositions: [], exitRows: [], openPositions: [], untaggedExitCount: 0, untaggedEntryCount: 0 };
    const sessions = (typeof PracticeStore !== 'undefined' && typeof PracticeStore.list === 'function')
      ? PracticeStore.list(true)
      : [];
    const journal = readJournal();
    const activeSession = buildActiveSessionView();
    const openPositions = buildLiveOpenPositions();
    return c.collectPositions({ sessions, journal, activeSession, openPositions, includeAborted });
  }

  function matchesTarget(r, target, scopedToSession) {
    const c = Core();
    if (!r || !c || !target) return false;
    if (Array.isArray(target.tradeIds) && target.tradeIds.length && r.trade_id && target.tradeIds.includes(String(r.trade_id))) {
      return true;
    }
    if (target.posKey && c.posKeyOf(r) === target.posKey) {
      if (scopedToSession) return true;
      if (target.sessionId == null || r.session_id == null || r.session_id === target.sessionId) return true;
    }
    if (Array.isArray(target.recKeys) && target.recKeys.length && target.recKeys.includes(c.recKeyOf(r))) {
      if (scopedToSession) return true;
      if (target.sessionId == null || r.session_id == null || r.session_id === target.sessionId) return true;
    }
    return false;
  }

  async function updatePositionTags({
    sessionId = null,
    posKey = '',
    recKeys = [],
    tradeIds = [],
    entryTags,
    exitTags,
    reviewNote = '',
    skipped = false,
  }) {
    const c = Core();
    if (!c) return false;
    const cat = getCatalog();
    const target = { sessionId, posKey, recKeys, tradeIds };
    const now = Date.now();
    const patchRec = r => {
      const nextTags = entryTags !== undefined
        ? c.rebuildEntryTagBuckets(entryTags, r.tags, cat)
        : { ...(r.tags || {}) };
      if (exitTags !== undefined) {
        nextTags.exit = c.dedupeStrings(exitTags);
      }
      const nextReview = {
        note: String(reviewNote ?? '').trim().slice(0, 240),
        updatedAt: now,
        skipped: !!skipped,
      };
      return { ...r, tags: nextTags, review: nextReview };
    };

    let updatedAny = false;
    let activeChanged = false;

    // 1. 当前 TR.session（练习进行中或刚揭示）
    if (typeof TR !== 'undefined' && TR.active && Array.isArray(TR.session) && (sessionId == null || sessionId === TR.archiveId)) {
      TR.session = TR.session.map(r => {
        if (!matchesTarget(r, target, true)) return r;
        activeChanged = true;
        updatedAny = true;
        return patchRec(r);
      });
      if (activeChanged && typeof trLocked === 'function' && trLocked() && typeof prCheckpoint === 'function') {
        prCheckpoint();
      }
    }

    // 2. PracticeStore 已归档会话（用 getFull 保全 market.candles）
    if (typeof PracticeStore !== 'undefined') {
      await PracticeStore.ready;
      const isLiveActive = typeof TR !== 'undefined' && TR.active && !TR.revealed && String(sessionId) === String(TR.archiveId);
      if (sessionId != null && !isLiveActive) {
        let full = typeof PracticeStore.getFull === 'function' ? await PracticeStore.getFull(sessionId) : null;
        if (!full) {
          const hit = PracticeStore.list(true).find(s => String(s.id) === String(sessionId));
          if (hit) {
            full = typeof PracticeStore.getFull === 'function' ? await PracticeStore.getFull(hit.id) : hit;
          }
        }
        if (full && Array.isArray(full.trades)) {
          let changed = false;
          const nextTrades = full.trades.map(r => {
            if (!matchesTarget(r, target, true)) return r;
            changed = true;
            updatedAny = true;
            return patchRec(r);
          });
          if (changed) await PracticeStore.put({ ...full, trades: nextTrades });
        }
      } else if (sessionId == null && (posKey || recKeys.length || tradeIds.length)) {
        // 兜底：从旧版 journal 打开时，若恰好对应某练习存档也一并同步
        const list = PracticeStore.list(true);
        for (const s of list) {
          if (!Array.isArray(s.trades)) continue;
          if (!s.trades.some(r => matchesTarget(r, target, false))) continue;
          const full = typeof PracticeStore.getFull === 'function' ? await PracticeStore.getFull(s.id) : s;
          if (!full || !Array.isArray(full.trades)) continue;
          let changed = false;
          const nextTrades = full.trades.map(r => {
            if (!matchesTarget(r, target, false)) return r;
            changed = true;
            updatedAny = true;
            return patchRec(r);
          });
          if (changed) await PracticeStore.put({ ...full, trades: nextTrades });
        }
      }
    }

    // 3. localStorage chan_journal_v1
    const jArr = readJournal();
    if (jArr.length) {
      let jChanged = false;
      const nextJ = jArr.map(r => {
        if (!matchesTarget(r, target, false)) return r;
        jChanged = true;
        updatedAny = true;
        return patchRec(r);
      });
      if (jChanged) writeJournal(nextJ);
    }

    emitChanged('position-tags');
    refreshAllViews();
    return updatedAny;
  }

  function refreshTagBadges() {
    const snap = collectSnapshot({ includeAborted: false });
    const pending = snap.untaggedExitCount || 0;
    const badge = document.getElementById('tagStudioBadge');
    if (badge) {
      badge.textContent = pending > 0 ? String(pending > 99 ? '99+' : pending) : '';
      badge.classList.toggle('on', pending > 0);
      badge.classList.toggle('is-warn', pending > 0);
    }
    const bar = document.getElementById('trTagEntryBar');
    if (bar) {
      const cat = getCatalog();
      const totalTags = cat ? cat.items.length : 0;
      bar.innerHTML = `
        <button type="button" class="btn tr-tag-entry-btn" data-tr-tag-open="stats">
          <span>🏷 标签管理与统计</span>
          <span class="tr-tag-entry-meta tnum">${totalTags} 个标签</span>
        </button>
        ${pending > 0 ? `<button type="button" class="btn tr-tag-pending-btn" data-tr-tag-open="untagged-exit" title="查看并补标尚未打平仓标签的练习持仓">待标 <b>${pending}</b></button>` : ''}`;
    }
  }

  async function jumpToPosition(pos) {
    if (!pos) return;
    if (typeof trLocked === 'function' && trLocked()) {
      window.showToast?.('⚠ 盲测练习进行中暂不支持跳转图表，以免中断练习或泄题', 'warn', 2600);
      return;
    }
    const targetSym = pos.sym || String(pos.symbol || '').split('/')[0];
    if (!targetSym) {
      window.showToast?.('⚠ 该记录缺少品种标识，无法定位图表', 'warn', 2200);
      return;
    }
    window.closeTagStudio?.();
    try {
      if (typeof currentSym !== 'undefined' && currentSym !== targetSym && typeof switchSymbol === 'function') {
        const hasOpt = !!document.querySelector(`#symSelect option[value="${CSS.escape(targetSym)}"]`);
        if (!hasOpt) {
          window.showToast?.(`⚠ 当前图表未包含品种 ${targetSym}`, 'warn', 2400);
          return;
        }
        await switchSymbol(targetSym);
      }
      if (pos.tf && typeof activeTF !== 'undefined' && activeTF !== pos.tf && typeof setTF === 'function') {
        setTF(pos.tf);
      }
      const ts = pos.entryTs ?? pos.exitTs;
      const idxA = (ts != null && typeof locateIdx === 'function') ? locateIdx(ts) : null;
      const idxB = (pos.exitTs != null && typeof locateIdx === 'function') ? locateIdx(pos.exitTs) : idxA;
      if (idxA != null && typeof chart !== 'undefined') {
        const from = Math.max(0, Math.min(idxA, idxB ?? idxA) - 18);
        const to = Math.max(idxA, idxB ?? idxA) + 22;
        if (typeof setVisibleAbsLogicalRange === 'function') setVisibleAbsLogicalRange(from, to);
        else chart.timeScale().setVisibleLogicalRange({ from, to });
        window.showToast?.(`📍 已定位至 ${targetSym} · ${pos.entryTime || ''} → ${pos.exitTime || ''}`, 'info', 2600);
      } else {
        window.showToast?.(`已切至 ${targetSym}（未找到精确 K 线时间戳）`, 'info', 2200);
      }
    } catch (e) {
      console.warn('[TagStore.jumpToPosition]', e);
      window.showToast?.('⚠ 图表定位失败，请稍后重试', 'warn', 2200);
    }
  }

  function exportCatalogJson() {
    const payload = { format: 'chanlun-tag-catalog-v1', exportedAt: new Date().toISOString(), tagCatalog: getCatalog() };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `tag-catalog-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    window.showToast?.('✓ 已导出标签配置 JSON', 'ok', 1800);
  }

  function importCatalogJson(text) {
    const doc = JSON.parse(text);
    const raw = doc?.tagCatalog || (Array.isArray(doc?.items) ? doc : null);
    if (!raw) throw new Error('无效的标签配置 JSON');
    return mergeImportedCatalog(raw);
  }

  function openStudio(opts) {
    if (typeof window.openTagStudio === 'function') {
      window.openTagStudio(opts);
    } else if (window.LazyFeatures?.ensure) {
      window.LazyFeatures.ensure('tags').then(() => window.openTagStudio?.(opts)).catch(() => {});
    }
  }

  // =========================================================================
  // 平仓后快捷打标卡 (PostTradeTagCard)
  // =========================================================================
  const PostTradeTagCard = (() => {
    let queue = [];
    let current = null;       // { pos, suggested, manual }
    let draft = null;         // { entryMap: Map<label, level|null>, exitSet: Set<label>, note: string }
    let deferred = false;
    let entryExpanded = false;
    let quickAddOpen = false;
    let quickAddPhase = 'exit';
    let rootEl = null;
    let onAfterClose = null;
    let onSaved = null;

    const isOpen = () => !!current;

    function ensureRoot() {
      if (rootEl) return rootEl;
      rootEl = document.getElementById('postTradeTagRoot');
      if (!rootEl) {
        rootEl = document.createElement('div');
        rootEl.id = 'postTradeTagRoot';
        rootEl.hidden = true;
        document.body.appendChild(rootEl);
      }
      rootEl.addEventListener('click', onClick);
      rootEl.addEventListener('input', e => {
        if (e.target.id === 'ptagNote' && draft) draft.note = e.target.value;
      });
      rootEl.addEventListener('change', e => {
        if (e.target.id === 'ptagQaPhase') {
          quickAddPhase = e.target.value === 'entry' ? 'entry' : 'exit';
          render();
          rootEl.querySelector('#ptagQaName')?.focus();
        }
      });
      rootEl.addEventListener('keydown', e => {
        if (!current) return;
        if (window.isTagStudioOpen?.() && document.getElementById('tagStudioRoot')?.classList.contains('is-over-ptag')) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (quickAddOpen) { quickAddOpen = false; render(); return; }
          close(false);
          return;
        }
        if (e.target.id === 'ptagQaName' && e.key === 'Enter') {
          e.preventDefault();
          submitQuickAdd();
          return;
        }
        if (e.target.id === 'ptagNote') {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            saveCurrent();
          }
          return;
        }
        if (e.key === 'Enter' && e.target.tagName !== 'BUTTON' && e.target.tagName !== 'SELECT') {
          e.preventDefault();
          saveCurrent();
        }
      });
      return rootEl;
    }

    function buildDraft(pos) {
      const c = Core();
      const cat = getCatalog();
      const entryMap = new Map();
      for (const raw of (pos.entryTags || [])) {
        const p = c.parseEntryLabel(raw, cat);
        if (!p.base) continue;
        const hit = p.item || c.findItem(cat, 'entry', p.base);
        const lv = p.level || (hit?.maLevels ? (hit.defaultLevel || hit.maLevels[0]) : null);
        entryMap.set(p.base, lv);
      }
      return {
        entryMap,
        exitSet: new Set(pos.exitTags || []),
        note: pos.reviewNote || '',
      };
    }

    function serializeEntryDraft() {
      const c = Core();
      const cat = getCatalog();
      const out = [];
      for (const [base, lv] of draft.entryMap.entries()) {
        const hit = c.findItem(cat, 'entry', base);
        if (hit && hit.maLevels && hit.maLevels.length) {
          out.push(c.formatEntryLabel({ ...hit, label: base }, lv));
        } else if (lv && c.ALL_MA_LEVELS.has(lv)) {
          out.push(`${base}(${lv})`);
        } else {
          out.push(base);
        }
      }
      return out;
    }

    function showNext(entry) {
      const c = Core();
      const cat = getCatalog();
      current = entry;
      draft = buildDraft(entry.pos);
      current.suggested = new Set(c.suggestExitTags(entry.pos, cat));
      entryExpanded = entry.expandEntry ? true : (draft.entryMap.size === 0);
      quickAddOpen = false;
      quickAddPhase = entry.entryFirst ? 'entry' : 'exit';
      window.MobileUX?.stopHoldRepeat?.();
      if (typeof stopPlay === 'function') stopPlay();
      render();
      const el = ensureRoot();
      const qbsEl = document.getElementById('qbankStudioRoot');
      el.classList.toggle('is-over-qbs', !!(qbsEl && !qbsEl.hidden));
      el.classList.toggle('is-over-cd', !!window.isCryptoDrillOpen?.());
      el.hidden = false;
      el.classList.remove('is-closing');
      el.classList.add('is-open');
      document.body.classList.add('ptag-open');
      if (document.activeElement && !el.contains(document.activeElement)) {
        document.activeElement.blur?.();
      }
    }

    function pump() {
      if (deferred || current || !queue.length) return;
      showNext(queue.shift());
    }

    function enqueueClosed(posSummary) {
      if (!posSummary) return;
      // 防止同一笔持仓重复入队
      const dup = (current && current.pos.uid === posSummary.uid) || queue.some(x => x.pos.uid === posSummary.uid);
      if (dup) return;
      queue.push({ pos: posSummary, manual: false });
      pump();
    }

    function openForPosition(posSummary, opts = {}) {
      if (!posSummary) return;
      onAfterClose = typeof opts.onAfterClose === 'function' ? opts.onAfterClose : null;
      onSaved = typeof opts.onSaved === 'function' ? opts.onSaved : null;
      showNext({
        pos: posSummary,
        manual: true,
        expandEntry: !!opts.expandEntry,
        entryFirst: !!opts.entryFirst,
        badgeText: opts.badgeText || '',
      });
    }

    function openForSessionPos(sessionId, posKey) {
      const snap = collectSnapshot({ includeAborted: true });
      const hit = snap.allPositions.find(p => String(p.sessionId) === String(sessionId) && p.posKey === posKey)
        || snap.closedPositions.find(p => String(p.sessionId) === String(sessionId) && p.posKey === posKey);
      if (!hit) { window.showToast?.('未找到该笔持仓记录', 'warn', 1800); return; }
      openForPosition(hit);
    }

    function openForJournalRec(rec) {
      const c = Core();
      if (!rec || !c) return;
      const snap = collectSnapshot({ includeAborted: true });
      const pk = c.posKeyOf(rec);
      const rk = c.recKeyOf(rec);
      const hit = snap.allPositions.find(p =>
        (rec.trade_id && p.tradeIds.includes(String(rec.trade_id))) ||
        (rec.session_id != null && p.sessionId === rec.session_id && p.posKey === pk) ||
        p.recKeys.includes(rk) ||
        p.posKey === pk,
      );
      if (hit) {
        openForPosition(hit);
      } else {
        openForPosition(c.summarizeLegs([rec], { sessionId: rec.session_id ?? null, source: rec.mode === 'trainer' ? 'trainer' : 'replay' }));
      }
    }

    function setDeferred(flag) {
      deferred = !!flag;
      if (!deferred && !current && queue.length) {
        setTimeout(pump, 60);
      }
    }

    function finishHide() {
      current = null;
      draft = null;
      quickAddOpen = false;
      onSaved = null;
      document.body.classList.remove('ptag-open');
      if (rootEl) {
        rootEl.classList.remove('is-open', 'is-over-qbs', 'is-over-cd');
        rootEl.hidden = true;
      }
      const cb = onAfterClose;
      onAfterClose = null;
      if (cb) cb();
    }

    async function close(skipAll = false) {
      if (!current) return;
      const wasManual = current.manual;
      const pos = current.pos;
      const hadNoReview = !wasManual && !pos.reviewUpdatedAt && draft.exitSet.size === 0 && !draft.note.trim();
      if (hadNoReview) {
        // 标记为 skipped 仅用于保留记录时间戳，待补标统计仍以 exitTags.length === 0 为准便于随时补标
        await updatePositionTags({
          sessionId: pos.sessionId,
          posKey: pos.posKey,
          recKeys: pos.recKeys,
          tradeIds: pos.tradeIds,
          entryTags: pos.entryTags,
          exitTags: pos.exitTags,
          reviewNote: pos.reviewNote,
          skipped: true,
        });
      }
      if (skipAll) queue = [];
      if (!wasManual && queue.length) {
        showNext(queue.shift());
      } else {
        finishHide();
        if (!wasManual && hadNoReview) {
          window.showToast?.('已跳过，稍后可在「战绩」或「🏷 标签」中补标', 'info', 2000);
        }
      }
    }

    async function saveCurrent() {
      if (!current || !draft) return;
      const pos = current.pos;
      const wasManual = current.manual;
      const savedCb = onSaved;
      const entryTags = serializeEntryDraft();
      const exitTags = [...draft.exitSet];
      const reviewNote = String(draft.note || '').trim();
      await updatePositionTags({
        sessionId: pos.sessionId,
        posKey: pos.posKey,
        recKeys: pos.recKeys,
        tradeIds: pos.tradeIds,
        entryTags,
        exitTags,
        reviewNote,
        skipped: false,
      });
      if (savedCb) {
        try { await savedCb({ entryTags, exitTags, reviewNote, pos }); } catch {}
      }
      if (!wasManual && queue.length) {
        showNext(queue.shift());
        window.showToast?.('✓ 已保存，继续下一笔', 'ok', 1400);
      } else {
        finishHide();
        window.showToast?.(`✓ 已保存标签（开仓 ${entryTags.length} · 平仓 ${exitTags.length}）`, 'ok', 1800);
      }
    }

    function submitQuickAdd() {
      const nameInp = rootEl?.querySelector('#ptagQaName');
      const grpSel = rootEl?.querySelector('#ptagQaGroup');
      const errEl = rootEl?.querySelector('#ptagQaErr');
      const label = nameInp?.value.trim() || '';
      const group = grpSel?.value || '自定义';
      const res = addTag({ phase: quickAddPhase, label, group });
      if (!res.ok) {
        if (errEl) errEl.textContent = res.error;
        nameInp?.focus();
        return;
      }
      if (quickAddPhase === 'exit') draft.exitSet.add(res.item.label);
      else {
        draft.entryMap.set(res.item.label, null);
        entryExpanded = true;
      }
      quickAddOpen = false;
      render();
      window.showToast?.(`✓ 已新增并选中「${res.item.label}」`, 'ok', 1600);
    }

    function onClick(e) {
      if (!current || !draft) return;
      if (e.target === rootEl) { close(false); return; }
      const el = e.target.closest('[data-pt]');
      if (!el) return;
      const act = el.dataset.pt;
      if (act === 'close' || act === 'skip') { close(false); return; }
      if (act === 'skip-all') { close(true); return; }
      if (act === 'save') { saveCurrent(); return; }
      if (act === 'toggle-entry') { entryExpanded = !entryExpanded; render(); return; }
      if (act === 'toggle-qa') {
        quickAddOpen = !quickAddOpen;
        render();
        if (quickAddOpen) rootEl.querySelector('#ptagQaName')?.focus();
        return;
      }
      if (act === 'qa-add') { submitQuickAdd(); return; }
      if (act === 'open-studio') {
        openStudio({ tab: 'manage' });
        return;
      }
      if (act === 'exit') {
        const lbl = el.dataset.val;
        if (draft.exitSet.has(lbl)) draft.exitSet.delete(lbl);
        else draft.exitSet.add(lbl);
        render();
        return;
      }
      if (act === 'entry') {
        const lbl = el.dataset.val;
        const c = Core();
        const cat = getCatalog();
        const hit = c.findItem(cat, 'entry', lbl);
        if (draft.entryMap.has(lbl)) draft.entryMap.delete(lbl);
        else draft.entryMap.set(lbl, hit?.maLevels ? (hit.defaultLevel || hit.maLevels[0]) : null);
        render();
        return;
      }
      if (act === 'entry-lv') {
        const lbl = el.dataset.val;
        const c = Core();
        const cat = getCatalog();
        const hit = c.findItem(cat, 'entry', lbl);
        if (hit && hit.maLevels && hit.maLevels.length) {
          const curLv = draft.entryMap.get(lbl) || hit.defaultLevel || hit.maLevels[0];
          const idx = hit.maLevels.indexOf(curLv);
          const nextLv = hit.maLevels[(idx + 1) % hit.maLevels.length];
          draft.entryMap.set(lbl, nextLv);
          render();
        }
        return;
      }
    }

    function renderExitGroups() {
      const cat = getCatalog();
      const groups = new Map();
      for (const it of cat.items.filter(x => x.phase === 'exit').sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
        const g = it.group || '自定义';
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(it);
      }
      // 兜底显示历史已选但不在当前目录的平仓标签
      const known = new Set(cat.items.filter(x => x.phase === 'exit').map(x => x.label));
      const orphans = [...draft.exitSet].filter(x => !known.has(x));
      if (orphans.length) {
        groups.set('历史/已移除', orphans.map(lbl => ({ label: lbl, tone: 'slate', desc: '已从标签库移除的历史标签' })));
      }
      let html = '';
      for (const [gName, items] of groups.entries()) {
        html += `<div class="ptag-grp"><span class="ptag-glbl">${esc(gName)}</span><div class="ptag-chips">`;
        for (const it of items) {
          const on = draft.exitSet.has(it.label);
          const sug = !on && current.suggested?.has(it.label);
          html += `<button type="button" class="tg-chip tone-${esc(it.tone || 'amber')}${on ? ' is-on' : ''}${sug ? ' is-sug' : ''}" data-pt="exit" data-val="${esc(it.label)}" title="${esc(sug ? '客观提示：与本笔盈亏/回吐匹配 · ' + (it.desc || '') : (it.desc || ''))}">${sug ? '<i>✦</i>' : ''}${esc(it.label)}</button>`;
        }
        html += `</div></div>`;
      }
      return html;
    }

    function renderEntryGroups() {
      const groups = getEntryCatalog();
      const cat = getCatalog();
      const known = new Set(cat.items.filter(x => x.phase === 'entry').map(x => x.label));
      const orphans = [...draft.entryMap.keys()].filter(x => !known.has(x));
      let html = '';
      for (const g of groups) {
        html += `<div class="ptag-grp"><span class="ptag-glbl">${esc(g.label)}</span><div class="ptag-chips">`;
        for (const it of g.items) {
          const on = draft.entryMap.has(it.label);
          const lv = draft.entryMap.get(it.label) || it.defaultLevel || (it.maLevels ? it.maLevels[0] : null);
          if (it.maLevels && it.maLevels.length) {
            html += `<span class="tg-ma-wrap tone-${esc(it.tone || 'blue')}${on ? ' is-on' : ''}">` +
              `<button type="button" class="tg-chip tone-${esc(it.tone || 'blue')}${on ? ' is-on' : ''}" data-pt="entry" data-val="${esc(it.label)}">${esc(it.label)}</button>` +
              `<button type="button" class="tg-ma-lv" data-pt="entry-lv" data-val="${esc(it.label)}" title="切换均线级别">${esc(lv)}</button>` +
              `</span>`;
          } else {
            html += `<button type="button" class="tg-chip tone-${esc(it.tone || 'blue')}${on ? ' is-on' : ''}" data-pt="entry" data-val="${esc(it.label)}"${it.desc ? ` title="${esc(it.desc)}"` : ''}>${esc(it.label)}</button>`;
          }
        }
        html += `</div></div>`;
      }
      if (orphans.length) {
        html += `<div class="ptag-grp"><span class="ptag-glbl">历史/已移除</span><div class="ptag-chips">`;
        for (const lbl of orphans) {
          html += `<button type="button" class="tg-chip tone-slate is-on" data-pt="entry" data-val="${esc(lbl)}">${esc(lbl)}</button>`;
        }
        html += `</div></div>`;
      }
      return html;
    }

    function render() {
      if (!current || !draft) return;
      const el = ensureRoot();
      const c = Core();
      const pos = current.pos;
      const isBlind = pos.isBlindActive && typeof trLocked === 'function' && trLocked();
      const isWin = pos.pnlU >= 0;
      const isShort = pos.side === '空';
      const symTxt = isBlind ? '当前盲测' : `${pos.sym || pos.symbol || '?'} · ${pos.tf || '1D'}`;
      const rTxt = pos.rFinal != null
        ? `${fmtSigned(pos.rFinal, 2, 'R')}${pos.maxR != null ? ` <small>最大 ${fmtSigned(pos.maxR, 2, 'R')}</small>` : ''}`
        : '';
      const gbPill = (pos.givebackR != null && pos.givebackR >= 1.0 && pos.maxR > 0)
        ? `<span class="ptag-pill is-warn tnum">回吐 ${pos.givebackR.toFixed(1)}R (${Math.round(pos.givebackPct)}%)</span>`
        : '';
      const holdTxt = pos.holdBars != null ? `持仓 ${pos.holdBars} 根` : '';
      const qTxt = queue.length > 0 ? `<span class="ptag-pill is-info tnum">还有 ${queue.length} 笔待标</span>` : '';
      const modePill = current.badgeText ? `<span class="ptag-pill is-info">${esc(current.badgeText)}</span>` : '';
      const entrySelected = serializeEntryDraft();
      const qaGroups = c.listGroups(getCatalog(), quickAddPhase);
      const qaBoxHtml = quickAddOpen ? `
        <div class="ptag-qa">
          <select id="ptagQaPhase" class="ptag-inp">
            <option value="exit"${quickAddPhase === 'exit' ? ' selected' : ''}>平仓后</option>
            <option value="entry"${quickAddPhase === 'entry' ? ' selected' : ''}>开仓前</option>
          </select>
          <select id="ptagQaGroup" class="ptag-inp">
            ${qaGroups.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}
          </select>
          <input id="ptagQaName" class="ptag-inp ptag-qa-name" maxlength="${c.MAX_LABEL_LEN}" placeholder="输入新标签名（回车添加）">
          <button type="button" class="btn btn-primary ptag-mini" data-pt="qa-add">添加</button>
          <span id="ptagQaErr" class="ptag-qa-err"></span>
        </div>` : '';
      const secActsHtml = `
        <div class="ptag-sec-acts">
          <button type="button" class="btn ptag-mini${quickAddOpen ? ' active' : ''}" data-pt="toggle-qa">＋ 新标签</button>
          <button type="button" class="btn ptag-mini" data-pt="open-studio">管理标签 ↗</button>
        </div>`;

      const bodySectionsHtml = current.entryFirst
        ? `
            <section class="ptag-sec">
              <div class="ptag-sec-head">
                <h4>开仓前标签 <small>信号 / 入场逻辑 · 可点均线级别切换 MA20/60/120</small></h4>
                ${secActsHtml}
              </div>
              ${qaBoxHtml}
              ${renderEntryGroups()}
            </section>
            <section class="ptag-sec ptag-sec-divider">
              <div class="ptag-sec-head">
                <h4>平仓后标签 <small>持仓与执行复盘 · 虚线为客观提示</small></h4>
              </div>
              ${renderExitGroups()}
            </section>`
        : `
            <section class="ptag-sec">
              <div class="ptag-sec-head">
                <h4>平仓后标签 <small>持仓与执行复盘 · 虚线为客观提示</small></h4>
                ${secActsHtml}
              </div>
              ${qaBoxHtml}
              ${renderExitGroups()}
            </section>

            <section class="ptag-sec ptag-sec-entry">
              <button type="button" class="ptag-entry-toggle" data-pt="toggle-entry" aria-expanded="${entryExpanded}">
                <span class="ptag-et-title">开仓前标签 <small>信号 / 入场逻辑</small></span>
                <span class="ptag-et-preview">
                  ${entrySelected.length
                    ? entrySelected.map(lbl => `<span class="tg-pill tone-${esc(toneOf('entry', lbl))}">${esc(lbl)}</span>`).join('')
                    : '<span class="ptag-et-empty">未选入场信号，可在此补标</span>'}
                </span>
                <span class="ptag-et-act">${entryExpanded ? '收起 ▴' : '修改 ▾'}</span>
              </button>
              ${entryExpanded ? `<div class="ptag-entry-body">${renderEntryGroups()}</div>` : ''}
            </section>`;

      el.innerHTML = `
        <div class="ptag-card" role="dialog" aria-modal="true" aria-label="交易复盘打标">
          <div class="ptag-handle" aria-hidden="true"><span></span></div>
          <div class="ptag-head">
            <div class="ptag-head-main">
              <span class="ptag-badge ${isShort ? 'short' : 'long'}">${isShort ? '空' : '多'}${pos.adds > 0 ? '+' + pos.adds : ''}</span>
              <b class="ptag-sym">${esc(symTxt)}${pos.pid != null ? ` #${pos.pid}` : ''}</b>
              <span class="ptag-pnl tnum ${isWin ? 'up' : 'down'}">${fmtSigned(pos.pnlU, 1, 'U')} <small>(${fmtSigned(pos.pnlPct, 1, '%')})</small></span>
              ${rTxt ? `<span class="ptag-r tnum">${rTxt}</span>` : ''}
              ${modePill}
            </div>
            <div class="ptag-head-sub tnum">
              <span>${fmtPx(pos.entryAvg)} → ${fmtPx(pos.exitAvg)}</span>
              ${pos.exits && pos.exits.length > 1 ? `<span>分 ${pos.exits.length} 次平仓</span>` : ''}
              ${holdTxt ? `<span>${esc(holdTxt)}</span>` : ''}
              ${pos.exitReason ? `<span class="ptag-reason">${esc(pos.exitReason)}</span>` : ''}
              ${gbPill}
              ${qTxt}
            </div>
            <button type="button" class="btn ptag-x" data-pt="close" aria-label="跳过关闭 (Esc)">✕</button>
          </div>
          <div class="ptag-body">
            ${bodySectionsHtml}
            <section class="ptag-sec">
              <textarea id="ptagNote" class="ptag-note" rows="2" maxlength="240" placeholder="复盘一句话备注（可选，Ctrl/Cmd+Enter 保存）">${esc(draft.note)}</textarea>
            </section>
          </div>
          <div class="ptag-foot">
            <button type="button" class="btn" data-pt="skip">${current.manual ? '取消' : '跳过'} <kbd>Esc</kbd></button>
            ${!current.manual && queue.length > 0 ? `<button type="button" class="btn btn-ghost" data-pt="skip-all">跳过全部 (${queue.length + 1})</button>` : ''}
            <span class="ptag-foot-spacer"></span>
            <span class="ptag-foot-cnt tnum">${current.entryFirst ? `已选：开仓 <b>${entrySelected.length}</b> · 平仓 <b>${draft.exitSet.size}</b>` : `已选：平仓 <b>${draft.exitSet.size}</b> · 开仓 <b>${entrySelected.length}</b>`}</span>
            <button type="button" class="btn btn-primary ptag-save" data-pt="save">保存标签 <kbd>Enter</kbd></button>
          </div>
        </div>`;
    }

    // 全局捕获 Enter（当卡片打开且焦点不在输入框/按钮上时）
    window.addEventListener('keydown', e => {
      if (!current) return;
      if (window.isTagStudioOpen?.() && document.getElementById('tagStudioRoot')?.classList.contains('is-over-ptag')) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        saveCurrent();
      }
    }, true);

    return {
      isOpen,
      enqueueClosed,
      openForPosition,
      openForSessionPos,
      openForJournalRec,
      setDeferred,
      close,
      refreshCatalog: () => { if (current) render(); },
    };
  })();

  window.onTradeClosedForTagging = function (rec, pos, ctx = {}) {
    const c = Core();
    if (!c || !rec) return;
    const pk = c.posKeyOf(rec);
    const sessionTrades = Array.isArray(ctx.sessionTrades) ? ctx.sessionTrades : [];
    const legs = sessionTrades.filter(r => c.posKeyOf(r) === pk);
    if (!legs.includes(rec)) legs.push(rec);
    const summary = c.summarizeLegs(legs, {
      sessionId: ctx.sessionId ?? (rec.session_id ?? null),
      source: 'trainer',
      sessionCond: ctx.sessionCond || '进行中',
      isBlindActive: !!ctx.isBlind,
      sym: pos?.sym || rec.sym || (typeof currentSym !== 'undefined' ? currentSym : ''),
      tf: pos?.tf || rec.tf || (typeof activeTF !== 'undefined' ? activeTF : '1D'),
    });
    if (summary) PostTradeTagCard.enqueueClosed(summary);
  };

  function setup() {
    syncEntryTagDom();
    refreshTagBadges();
    const bar = document.getElementById('trTagEntryBar');
    if (bar && !bar.dataset.wired) {
      bar.dataset.wired = '1';
      bar.addEventListener('click', e => {
        const btn = e.target.closest('[data-tr-tag-open]');
        if (!btn) return;
        const mode = btn.dataset.trTagOpen;
        if (mode === 'untagged-exit') openStudio({ tab: 'stats', untaggedMode: 'exit', source: 'trainer' });
        else openStudio({ tab: 'stats' });
      });
    }
  }

  root.TagStore = {
    getCatalog,
    getStoredCatalogForSync,
    saveCatalog,
    applyRemoteCatalog,
    mergeImportedCatalog,
    getEntryCatalog,
    findItem,
    resolveEntryId,
    formatEntry,
    toneOf,
    syncEntryTagDom,
    addTag,
    editTag,
    removeTag,
    purgeOrphanTag,
    moveTag,
    restoreDefaults,
    adoptOrphanTag,
    collectSnapshot,
    updatePositionTags,
    refreshTagBadges,
    jumpToPosition,
    exportCatalogJson,
    importCatalogJson,
    openStudio,
    setup,
  };
  root.PostTradeTagCard = PostTradeTagCard;
  root.isPostTradeTagOpen = () => PostTradeTagCard.isOpen();
})(typeof window !== 'undefined' ? window : globalThis);
