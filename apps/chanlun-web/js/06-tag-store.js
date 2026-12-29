// js/06-tag-store.js — 标签目录持久化、跨存档原子更新、表单 DOM 同步 & 平仓后快捷打标卡
(function (root) {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const Core = () => root.TagCore;
  const Reg = () => root.TagRegistry;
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
    if (typeof root.ReviewAuditUI?.refreshCatalog === 'function') safe(() => root.ReviewAuditUI.refreshCatalog());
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

  function getDrillCatalog() {
    const c = Core();
    if (!c || typeof c.getDrillCatalog !== 'function') return { struct: [], focus: [], all: [] };
    return c.getDrillCatalog(getCatalog());
  }

  function getSceneCatalog() {
    const c = Core();
    if (!c || typeof c.getSceneCatalog !== 'function') return { groups: [], all: [] };
    return c.getSceneCatalog(getCatalog());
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
    const exact = c.findItem(cat, phase, base);
    if (exact) return exact.tone;
    const reg = Reg();
    if (reg) {
      const ref = reg.normalizeTag(rawLabel, { phase })[0];
      const entry = ref ? reg.getEntry(ref.id) : null;
      if (entry?.tone) return entry.tone;
    }
    return 'slate';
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

  // 仅同步快速下单模板中的展示名（不再原地破坏性改写历史练习/日志存档，改由别名表读时无损映射）
  function syncTemplateLabel({ oldLabel, newLabel }) {
    const c = Core();
    if (!c) return 0;
    const tpls = readTemplates();
    if (!tpls.length) return 0;
    const tRes = c.renameTagInTemplates(tpls, oldLabel, newLabel, getCatalog());
    if (tRes.changedCount > 0) writeTemplates(tRes.templates);
    return tRes.changedCount;
  }

  function addTag(input) {
    const c = Core();
    if (!c) return { ok: false, error: 'TagCore 未加载' };
    const res = c.createTag(getCatalog(), input, Date.now());
    if (!res.ok) return res;
    saveCatalog(res.catalog, { reason: 'create' });
    return res;
  }

  async function editTag(id, patch) {
    const c = Core();
    if (!c) return { ok: false, error: 'TagCore 未加载' };
    const res = c.updateTag(getCatalog(), id, patch, Date.now());
    if (!res.ok) return res;
    if (res.renamed) {
      // 读时无损别名映射：不原地改写历史记录，避免破坏旧存档与同步一致性
      const reg = Reg();
      if (reg && res.item.canonicalId && reg.getEntry(res.item.canonicalId)) {
        reg.setCustomAlias(res.oldLabel, res.item.canonicalId);
      }
      const templates = res.item.phase === 'entry'
        ? syncTemplateLabel({ oldLabel: res.oldLabel, newLabel: res.newLabel })
        : 0;
      res.aliased = true;
      res.cascaded = { sessions: 0, journal: 0, templates };
    }
    saveCatalog(res.catalog, { reason: 'update' });
    return res;
  }

  async function removeTag(id) {
    const c = Core();
    if (!c) return { ok: false, error: 'TagCore 未加载' };
    const res = c.deleteTag(getCatalog(), id, Date.now());
    if (!res.ok) return res;
    saveCatalog(res.catalog, { reason: 'delete' });
    return res;
  }

  // 未归类自定义标签（custom:*）一键归并至规范 Canonical ID（纯别名映射，不破坏历史存档）
  function mergeCustomTag(rawLabelOrId, targetCanonicalId, extraRawLabel = '') {
    const reg = Reg();
    if (!reg) return { ok: false, error: 'TagRegistry 未加载' };
    if (!reg.getEntry(targetCanonicalId)) return { ok: false, error: '无效的目标规范标签' };
    const ok1 = reg.setCustomAlias(rawLabelOrId, targetCanonicalId);
    const ok2 = extraRawLabel ? reg.setCustomAlias(extraRawLabel, targetCanonicalId) : false;
    if (!ok1 && !ok2) return { ok: false, error: '归并失败' };
    emitChanged('custom-merge');
    refreshAllViews();
    return { ok: true, target: reg.getEntry(targetCanonicalId) };
  }

  async function purgeOrphanTag() {
    // 为保证历史存档不可变与无损兼容，已停用破坏性历史清除；请使用「收录」或「归并至规范标签」
    return { sessions: 0, journal: 0, templates: 0, deprecated: true };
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
    dismissedAutoExit,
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
      const nextDismissed = dismissedAutoExit !== undefined
        ? c.dedupeStrings(dismissedAutoExit)
        : (Array.isArray(r.review?.dismissedAutoExit) ? r.review.dismissedAutoExit : []);
      const nextReview = {
        note: String(reviewNote ?? '').trim().slice(0, 240),
        updatedAt: now,
        skipped: !!skipped,
        ...(nextDismissed.length ? { dismissedAutoExit: nextDismissed } : {}),
      };
      // 双写规范 tagRefs[]（保留旧 tags 字段 100% 兼容，客观路径/离场标签自动生效）
      const nextTagRefs = c.buildDualWriteTagRefs(
        { ...r, tags: nextTags, review: nextReview },
        {
          entryTags: nextTags.entry,
          exitTags: nextTags.exit,
          dismissedAutoExit: nextDismissed,
        },
      );
      return { ...r, tags: nextTags, tagRefs: nextTagRefs, review: nextReview };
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
    // 加密复盘持仓直达加密复盘回看（避免向日线主图传入 BTC+ETH+SOL 或 15m 失效）
    if (pos.sessionId != null && (pos.source === 'crypto' || ['15m', '1H', '4H'].includes(pos.tf))) {
      try {
        const ps = typeof PracticeStore !== 'undefined' ? PracticeStore : window.PracticeStore;
        const full = ps && (typeof ps.getFull === 'function'
          ? ((await ps.getFull(pos.sessionId)) || ps.list(true).find(s => String(s?.id) === String(pos.sessionId)))
          : ps.list(true).find(s => String(s?.id) === String(pos.sessionId)));
        if (full && full.mode === 'crypto_intraday') {
          if (!window.CryptoDrillUI?.openReviewSession && window.LazyFeatures?.ensure) {
            await window.LazyFeatures.ensure('cryptoDrill');
          }
          if (typeof window.CryptoDrillUI?.openReviewSession === 'function') {
            window.CryptoDrillUI.openReviewSession(full, { openAudit: false });
            return;
          }
        }
      } catch (e) {
        console.warn('[TagStore.jumpToPosition:crypto]', e);
      }
    }
    if (window.HomeHub?.isHome?.()) {
      await window.HomeHub.enterWorkspace?.();
    }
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
    const MOB_BP = 768;
    let queue = [];
    let current = null;       // { pos, suggested, manual }
    let draft = null;         // { entryMap: Map<label, level|null>, exitSet: Set<label>, note: string }
    let deferred = false;
    let entryExpanded = false;
    let quickAddOpen = false;
    let quickAddPhase = 'exit';
    let mobStep = 0;          // 移动端 3 步选项卡: 0=开仓信号, 1=执行复盘, 2=归类与备注
    let peeking = false;      // 收起看 K 线模式（隐藏遮罩，底部留悬浮胶囊，草稿保留）
    let lastIsMob = false;
    let rootEl = null;
    let onAfterClose = null;
    let onSaved = null;

    const isOpen = () => !!current;
    const isMobView = () => (typeof window !== 'undefined' ? window.innerWidth <= MOB_BP : false);
    const ptIco = name => (root.MarketShared?.ico ? root.MarketShared.ico(name) : '');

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
      // 移动端下拉顶栏/手柄快捷收起看 K 线
      let touchStartY = 0;
      let touchTracking = false;
      rootEl.addEventListener('touchstart', e => {
        if (!current || peeking || !isMobView()) return;
        const t = e.target.closest('.ptag-handle, .ptag-head');
        if (!t || e.target.closest('button, input, select, textarea')) return;
        touchStartY = e.touches?.[0]?.clientY || 0;
        touchTracking = true;
      }, { passive: true });
      rootEl.addEventListener('touchend', e => {
        if (!touchTracking) return;
        touchTracking = false;
        const endY = e.changedTouches?.[0]?.clientY || 0;
        if (endY - touchStartY > 44 && !rootEl.classList.contains('is-over-qbs')) {
          setPeeking(true);
        }
      }, { passive: true });

      let escArmedUntil = 0;
      const isDraftDirty = () => {
        if (!current || !draft) return false;
        const init = buildDraft(current.pos);
        if ((draft.note || '').trim() !== (init.note || '').trim()) return true;
        if (draft.exitSet.size !== init.exitSet.size) return true;
        for (const v of draft.exitSet) if (!init.exitSet.has(v)) return true;
        if (draft.entryMap.size !== init.entryMap.size) return true;
        for (const [k, v] of draft.entryMap.entries()) if (init.entryMap.get(k) !== v) return true;
        return false;
      };
      rootEl._handleEscape = () => {
        if (!current) return;
        if (peeking) { setPeeking(false); return; }
        if (quickAddOpen) { quickAddOpen = false; render(); return; }
        if (isDraftDirty()) {
          const now = Date.now();
          if (now > escArmedUntil) {
            escArmedUntil = now + 2600;
            window.showToast?.('标签草稿尚未保存，再按一次 Esc 放弃修改', 'warn', 2500);
            return;
          }
          escArmedUntil = 0;
        }
        close(false);
      };
      rootEl.tabIndex = -1;
      rootEl.addEventListener('keydown', e => {
        if (!current) return;
        if (window.isTagStudioOpen?.() && document.getElementById('tagStudioRoot')?.classList.contains('is-over-ptag')) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          rootEl._handleEscape();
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

    function handleEscape() {
      if (rootEl?._handleEscape) rootEl._handleEscape();
      else close(false);
    }

    function setPeeking(flag) {
      peeking = !!flag;
      if (rootEl) rootEl.classList.toggle('is-peeking', peeking);
      document.body.classList.toggle('ptag-peeking', peeking);
      render();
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
        dismissedAuto: new Set(pos.dismissedAutoExit || []),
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
      const reg = Reg();
      const cat = getCatalog();
      current = entry;
      draft = buildDraft(entry.pos);
      current.autoExitRefs = reg ? reg.computeAutoExitRefs(entry.pos) : [];
      current.suggested = new Set(c.suggestExitTags(entry.pos, cat));
      entryExpanded = entry.expandEntry ? true : (draft.entryMap.size === 0);
      quickAddOpen = false;
      quickAddPhase = entry.entryFirst ? 'entry' : 'exit';
      peeking = false;
      // 移动端 3 页起点：若指定先看开仓或尚未选开仓信号则从第 1 页「开仓」起步，否则直达第 2 页「执行」
      mobStep = (entry.entryFirst || draft.entryMap.size === 0) ? 0 : 1;
      lastIsMob = isMobView();
      window.MobileUX?.stopHoldRepeat?.();
      if (typeof stopPlay === 'function') stopPlay();
      const el = ensureRoot();
      const qbsEl = document.getElementById('qbankStudioRoot');
      const tagstEl = document.getElementById('tagStudioRoot');
      el.classList.toggle('is-over-qbs', !!(qbsEl && !qbsEl.hidden));
      el.classList.toggle('is-over-cd', !!window.isCryptoDrillOpen?.());
      el.classList.toggle('is-over-tagst', !!(window.isTagStudioOpen?.() && !tagstEl?.classList.contains('is-over-ptag')));
      el.classList.toggle('is-over-mirror', !!window.MirrorDrawer?.isOpen?.());
      el.classList.remove('is-closing', 'is-peeking');
      document.body.classList.remove('ptag-peeking');
      render();
      el.hidden = false;
      el.classList.add('is-open');
      document.body.classList.add('ptag-open');
      try { el.focus({ preventScroll: true }); } catch {}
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
      peeking = false;
      onSaved = null;
      document.body.classList.remove('ptag-open', 'ptag-peeking');
      if (rootEl) {
        rootEl.classList.remove('is-open', 'is-over-qbs', 'is-over-cd', 'is-over-tagst', 'is-over-mirror', 'is-peeking');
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
        // 即使跳过主观复盘，客观路径/离场标签也会通过 tagRefs 自动生效
        await updatePositionTags({
          sessionId: pos.sessionId,
          posKey: pos.posKey,
          recKeys: pos.recKeys,
          tradeIds: pos.tradeIds,
          entryTags: pos.entryTags,
          exitTags: pos.exitTags,
          dismissedAutoExit: [...draft.dismissedAuto],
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
          const autoN = (current?.autoExitRefs?.length || pos.autoExitRefs?.length || 0);
          window.showToast?.(autoN > 0 ? `已跳过（${autoN} 项客观标签已生效）` : '已跳过，可随时在战绩中补标', 'info', 1800);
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
      const dismissedAutoExit = [...draft.dismissedAuto];
      const reviewNote = String(draft.note || '').trim();
      await updatePositionTags({
        sessionId: pos.sessionId,
        posKey: pos.posKey,
        recKeys: pos.recKeys,
        tradeIds: pos.tradeIds,
        entryTags,
        exitTags,
        dismissedAutoExit,
        reviewNote,
        skipped: false,
      });
      if (savedCb) {
        try { await savedCb({ entryTags, exitTags, dismissedAutoExit, reviewNote, pos }); } catch {}
      }
      const activeAutoCnt = (current.autoExitRefs || []).filter(r => !draft.dismissedAuto.has(r.id)).length;
      if (!wasManual && queue.length) {
        showNext(queue.shift());
        window.showToast?.('✓ 已保存，继续下一笔', 'ok', 1400);
      } else {
        finishHide();
        window.showToast?.(`✓ 已保存（主观 ${exitTags.length}${activeAutoCnt ? ` · 自动 ${activeAutoCnt}` : ''} · 开仓 ${entryTags.length}）`, 'ok', 1700);
      }
    }

    function submitQuickAdd() {
      const nameInp = rootEl?.querySelector('#ptagQaName');
      const grpSel = rootEl?.querySelector('#ptagQaGroup');
      const errEl = rootEl?.querySelector('#ptagQaErr');
      const label = nameInp?.value.trim() || '';
      const group = grpSel?.value || (quickAddPhase === 'exit' ? '主观执行' : '自定义');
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
      window.showToast?.(`✓ 已新增并选中「${res.item.label}」`, 'ok', 1500);
    }

    function onClick(e) {
      if (!current || !draft) return;
      if (e.target === rootEl) {
        // 移动端点击卡片上方空白处直接「收起看K线」保留草稿，不再误关丢失！
        if (isMobView() && !rootEl.classList.contains('is-over-qbs')) {
          setPeeking(true);
        } else {
          close(false);
        }
        return;
      }
      const el = e.target.closest('[data-pt]');
      if (!el) return;
      const act = el.dataset.pt;
      if (act === 'close' || act === 'skip') { close(false); return; }
      if (act === 'skip-all') { close(true); return; }
      if (act === 'save') { saveCurrent(); return; }
      if (act === 'peek-chart') { setPeeking(true); return; }
      if (act === 'unpeek') { setPeeking(false); return; }
      if (act === 'tab') {
        const idx = Number(el.dataset.step);
        if (Number.isInteger(idx) && idx >= 0 && idx <= 2) {
          mobStep = idx;
          quickAddOpen = false;
          render();
          rootEl?.querySelector('.ptag-body')?.scrollTo?.(0, 0);
        }
        return;
      }
      if (act === 'step-prev') {
        mobStep = Math.max(0, mobStep - 1);
        quickAddOpen = false;
        render();
        rootEl?.querySelector('.ptag-body')?.scrollTo?.(0, 0);
        return;
      }
      if (act === 'step-next') {
        mobStep = Math.min(2, mobStep + 1);
        quickAddOpen = false;
        render();
        rootEl?.querySelector('.ptag-body')?.scrollTo?.(0, 0);
        return;
      }
      if (act === 'toggle-entry') { entryExpanded = !entryExpanded; render(); return; }
      if (act === 'toggle-qa') {
        quickAddOpen = !quickAddOpen;
        if (quickAddOpen && isMobView()) quickAddPhase = mobStep === 0 ? 'entry' : 'exit';
        render();
        if (quickAddOpen) rootEl.querySelector('#ptagQaName')?.focus();
        return;
      }
      if (act === 'qa-add') { submitQuickAdd(); return; }
      if (act === 'open-studio') {
        openStudio({ tab: 'manage' });
        return;
      }
      if (act === 'toggle-auto') {
        const rid = el.dataset.id;
        if (!rid) return;
        if (draft.dismissedAuto.has(rid)) draft.dismissedAuto.delete(rid);
        else draft.dismissedAuto.add(rid);
        render();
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

    function renderAutoObjectiveRow() {
      const autoRefs = current.autoExitRefs || [];
      const reg = Reg();
      if (!autoRefs.length) {
        return `<div class="ptag-grp"><span class="ptag-glbl">自动客观</span><div class="ptag-chips"><span class="ptag-empty-note">无特殊客观路径</span></div></div>`;
      }
      const chips = autoRefs.map(r => {
        const dismissed = draft.dismissedAuto.has(r.id) || draft.dismissedAuto.has(r.label);
        const entry = reg?.getEntry?.(r.id);
        const tone = entry?.tone || 'cyan';
        const tip = dismissed
          ? `已纠错忽略「${r.label}」· 点击恢复自动生效`
          : `系统自动生效（${entry?.desc || '客观路径/机械离场'}）· 点击可纠错忽略`;
        return `<button type="button" class="tg-chip tone-${esc(tone)}${dismissed ? '' : ' is-on'}" style="${dismissed ? 'opacity:.48;text-decoration:line-through;border-style:dashed' : 'border-style:dashed'}" data-pt="toggle-auto" data-id="${esc(r.id)}" title="${esc(tip)}">${dismissed ? '✕ ' : '✦ '}${esc(r.label)}</button>`;
      }).join('');
      return `<div class="ptag-grp"><span class="ptag-glbl" title="系统根据盈亏/回吐/止损位置自动推导并生效，免手打">自动客观</span><div class="ptag-chips">${chips}</div></div>`;
    }

    function partitionExitItems() {
      const cat = getCatalog();
      const allExit = cat.items.filter(x => x.phase === 'exit').sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const subjectiveItems = [];
      const customGroups = new Map();
      const valueItems = [];
      const legacySelected = [];

      for (const it of allExit) {
        if (it.autoObjective) {
          if (draft.exitSet.has(it.label)) legacySelected.push(it);
          continue;
        }
        if (it.valueTag) {
          if (it.id === 'exit:值得复盘' && !draft.exitSet.has(it.label)) continue;
          valueItems.push(it);
          continue;
        }
        if (it.builtin || it.group === '主观执行' || it.group === '止盈止损') {
          subjectiveItems.push(it);
        } else {
          const g = it.group || '自定义';
          if (!customGroups.has(g)) customGroups.set(g, []);
          customGroups.get(g).push(it);
        }
      }
      const known = new Set(allExit.map(x => x.label));
      const orphans = [...draft.exitSet].filter(x => !known.has(x));
      return { subjectiveItems, customGroups, valueItems, legacySelected, orphans };
    }

    function renderExitGroups(opts = {}) {
      const includeValue = opts.includeValue !== false;
      const { subjectiveItems, customGroups, valueItems, legacySelected, orphans } = partitionExitItems();

      const renderChip = it => {
        const on = draft.exitSet.has(it.label);
        return `<button type="button" class="tg-chip tone-${esc(it.tone || 'amber')}${on ? ' is-on' : ''}" data-pt="exit" data-val="${esc(it.label)}" title="${esc(it.desc || '')}">${esc(it.label)}</button>`;
      };

      let html = renderAutoObjectiveRow();
      if (subjectiveItems.length) {
        html += `<div class="ptag-grp"><span class="ptag-glbl">主观执行</span><div class="ptag-chips">${subjectiveItems.map(renderChip).join('')}</div></div>`;
      }
      if (includeValue && valueItems.length) {
        html += `<div class="ptag-grp"><span class="ptag-glbl">样本价值</span><div class="ptag-chips">${valueItems.map(renderChip).join('')}</div></div>`;
      }
      for (const [gName, items] of customGroups.entries()) {
        html += `<div class="ptag-grp"><span class="ptag-glbl">${esc(gName)}</span><div class="ptag-chips">${items.map(renderChip).join('')}</div></div>`;
      }
      if (legacySelected.length || orphans.length) {
        const extras = [
          ...legacySelected,
          ...orphans.map(lbl => ({ label: lbl, tone: 'slate', desc: '历史旧标签（保留兼容，点击可取消）' })),
        ];
        html += `<div class="ptag-grp"><span class="ptag-glbl">历史已选</span><div class="ptag-chips">${extras.map(renderChip).join('')}</div></div>`;
      }
      return html;
    }

    function renderValueCardsHtml() {
      const { valueItems } = partitionExitItems();
      const iconFor = it => {
        if (it.id === 'exit:典型好机会' || it.tone === 'blue') return '★';
        if (it.id === 'exit:经典错题' || it.tone === 'rose') return '⚑';
        if (it.id === 'exit:噪音单' || it.tone === 'slate') return '✕';
        return '◆';
      };
      const shortDesc = it => {
        if (it.id === 'exit:典型好机会') return '符合系统的高质量标准机会';
        if (it.id === 'exit:经典错题') return '典型误判或违纪，重点警示';
        if (it.id === 'exit:噪音单') return '形态模糊的边缘单，归档降噪';
        return String(it.desc || '').replace(/（已归并.*?）/g, '');
      };
      return `<div class="ptag-val-grid">
        ${valueItems.map(it => {
          const on = draft.exitSet.has(it.label);
          return `<button type="button" class="ptag-val-card tone-${esc(it.tone || 'blue')}${on ? ' is-on' : ''}" data-pt="exit" data-val="${esc(it.label)}" aria-pressed="${on}">
            <div class="ptag-vc-top">
              <span class="ptag-vc-ico">${iconFor(it)}</span>
              <b>${esc(it.label)}</b>
              ${on ? '<span class="ptag-vc-chk">✓</span>' : ''}
            </div>
            <div class="ptag-vc-desc">${esc(shortDesc(it))}</div>
          </button>`;
        }).join('')}
      </div>`;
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
      const isMob = isMobView();
      const overQbs = el.classList.contains('is-over-qbs');
      const canPeek = !overQbs;
      const isBlind = pos.isBlindActive && typeof trLocked === 'function' && trLocked();
      const isWin = pos.pnlU >= 0;
      const isShort = pos.side === '空';
      const symTxt = isBlind ? '当前盲测' : `${pos.sym || pos.symbol || '?'} · ${pos.tf || '1D'}`;

      // 收起看K线胶囊态：完全让出图表区，支持手势缩放与平移，随时一键恢复打标且保留草稿
      if (peeking && canPeek) {
        const entryN = draft.entryMap.size;
        const exitN = draft.exitSet.size;
        const pickedN = entryN + exitN;
        el.innerHTML = `
          <div class="ptag-peek-pill" role="region" aria-label="收起看K线状态条">
            <span class="ptag-badge ${isShort ? 'short' : 'long'}">${isShort ? '空' : '多'}</span>
            <b class="ptag-peek-sym">${esc(symTxt)}</b>
            <span class="ptag-peek-pnl tnum ${isWin ? 'up' : 'down'}">${fmtSigned(pos.pnlU, 0, 'U')}</span>
            ${pickedN > 0 ? `<span class="ptag-peek-cnt tnum">已选 ${pickedN}</span>` : ''}
            <button type="button" class="btn btn-primary ptag-peek-open" data-pt="unpeek">继续打标 ▴</button>
            <button type="button" class="btn ptag-peek-x" data-pt="close" aria-label="关闭打标">✕</button>
          </div>`;
        return;
      }

      const rTxt = pos.rFinal != null
        ? `${fmtSigned(pos.rFinal, 2, 'R')}${pos.maxR != null ? ` <small>最大 ${fmtSigned(pos.maxR, 2, 'R')}</small>` : ''}`
        : '';
      const gbPill = (pos.givebackR != null && pos.givebackR >= 1.0 && pos.maxR > 0)
        ? `<span class="ptag-pill is-warn tnum">回吐 ${pos.givebackR.toFixed(1)}R (${Math.round(pos.givebackPct)}%)</span>`
        : '';
      const holdTxt = pos.holdBars != null ? `持仓 ${pos.holdBars} 根` : '';
      const qTxt = queue.length > 0 ? `<span class="ptag-pill is-info tnum">还有 ${queue.length} 笔</span>` : '';
      const modePill = current.badgeText ? `<span class="ptag-pill is-info">${esc(current.badgeText)}</span>` : '';
      const entrySelected = serializeEntryDraft();
      const activeAutoCnt = (current.autoExitRefs || []).filter(r => !draft.dismissedAuto.has(r.id) && !draft.dismissedAuto.has(r.label)).length;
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
          <button type="button" class="btn ptag-mini" data-pt="open-studio">管理 ↗</button>
        </div>`;

      const peekBtnHtml = canPeek
        ? `<button type="button" class="btn ptag-peek-btn" data-pt="peek-chart" title="收起卡片查看 K 线走势（草稿自动保留）">${ptIco('eye')}<span>看K线</span></button>`
        : '';

      if (isMob) {
        // 移动端：3 页选项卡向导（1 开仓 → 2 执行 → 3 归类），大号清晰字号 + 顶部随时切 Tab + 底部连续翻页
        const part = partitionExitItems();
        const valSet = new Set(part.valueItems.map(x => x.label));
        const valCnt = [...draft.exitSet].filter(l => valSet.has(l)).length;
        const execCnt = [...draft.exitSet].filter(l => !valSet.has(l)).length;
        const tabMeta = [
          { idx: 0, label: '开仓', cnt: entrySelected.length },
          { idx: 1, label: '执行', cnt: execCnt + activeAutoCnt },
          { idx: 2, label: '归类', cnt: valCnt + (draft.note.trim() ? 1 : 0) },
        ];
        const tabsHtml = `
          <div class="ptag-mob-tabs" role="tablist" aria-label="交易打标步骤">
            ${tabMeta.map(t => `
              <button type="button" role="tab" aria-selected="${mobStep === t.idx}" class="ptag-mob-tab${mobStep === t.idx ? ' is-active' : ''}${t.cnt > 0 ? ' has-val' : ''}" data-pt="tab" data-step="${t.idx}">
                <span class="ptag-mt-num">${t.idx + 1}</span>
                <span>${t.label}</span>
                ${t.cnt > 0 ? `<em class="ptag-mt-cnt tnum">${t.cnt}</em>` : ''}
              </button>`).join('')}
          </div>`;

        const mobPanesHtml = `
          <section class="ptag-sec ptag-mob-pane" data-pt-pane="0"${mobStep === 0 ? '' : ' hidden'}>
            <div class="ptag-sec-head">
              <h4>开仓信号 <small>点均线芯片右侧可切级别</small></h4>
              ${secActsHtml}
            </div>
            ${mobStep === 0 ? qaBoxHtml : ''}
            ${renderEntryGroups()}
          </section>
          <section class="ptag-sec ptag-mob-pane" data-pt-pane="1"${mobStep === 1 ? '' : ' hidden'}>
            <div class="ptag-sec-head">
              <h4>平仓执行 <small>自动客观可点纠错</small></h4>
              ${secActsHtml}
            </div>
            ${mobStep === 1 ? qaBoxHtml : ''}
            ${renderExitGroups({ includeValue: false })}
          </section>
          <section class="ptag-sec ptag-mob-pane" data-pt-pane="2"${mobStep === 2 ? '' : ' hidden'}>
            <div class="ptag-sec-head">
              <h4>机会 / 错题归类</h4>
              ${secActsHtml}
            </div>
            ${mobStep === 2 ? qaBoxHtml : ''}
            ${renderValueCardsHtml()}
            <textarea id="ptagNote" class="ptag-note" rows="2" maxlength="240" placeholder="复盘一句话备注（可选）">${esc(draft.note)}</textarea>
          </section>`;

        const nextLabel = mobStep === 0 ? '下一页 · 执行 →' : '下一页 · 归类 →';
        const mobFootHtml = `
          <div class="ptag-foot is-mob-foot">
            ${mobStep === 0
              ? `<button type="button" class="btn ptag-mob-sec-btn" data-pt="skip">${current.manual ? '取消' : '跳过'}</button>`
              : `<button type="button" class="btn ptag-mob-sec-btn" data-pt="step-prev">← 上一页</button>`}
            ${mobStep < 2
              ? `<button type="button" class="btn ptag-mob-sec-btn" data-pt="save">保存</button>
                 <button type="button" class="btn btn-primary ptag-mob-pri-btn" data-pt="step-next">${nextLabel}</button>`
              : `<button type="button" class="btn btn-primary ptag-mob-pri-btn" data-pt="save">✓ 保存标签</button>`}
          </div>`;

        el.innerHTML = `
          <div class="ptag-card is-mob-wizard" role="dialog" aria-modal="true" aria-label="交易复盘打标">
            <div class="ptag-handle" data-pt="${canPeek ? 'peek-chart' : 'close'}" title="${canPeek ? '点击或下滑收起看 K 线' : '关闭'}"><span></span></div>
            <div class="ptag-head">
              <div class="ptag-head-top">
                <div class="ptag-head-main">
                  <span class="ptag-badge ${isShort ? 'short' : 'long'}">${isShort ? '空' : '多'}${pos.adds > 0 ? '+' + pos.adds : ''}</span>
                  <b class="ptag-sym">${esc(symTxt)}${pos.pid != null ? ` #${pos.pid}` : ''}</b>
                  <span class="ptag-pnl tnum ${isWin ? 'up' : 'down'}">${fmtSigned(pos.pnlU, 0, 'U')}</span>
                  ${qTxt}
                </div>
                <div class="ptag-head-acts">
                  ${peekBtnHtml}
                  <button type="button" class="btn ptag-x-inline" data-pt="close" aria-label="关闭">✕</button>
                </div>
              </div>
              <div class="ptag-head-sub tnum">
                <span>${fmtPx(pos.entryAvg)} → ${fmtPx(pos.exitAvg)}</span>
                ${rTxt ? `<span class="ptag-r">${rTxt}</span>` : ''}
                ${holdTxt ? `<span>${esc(holdTxt)}</span>` : ''}
                ${pos.exitReason ? `<span class="ptag-reason">${esc(pos.exitReason)}</span>` : ''}
                ${gbPill}
                ${!current.manual && queue.length > 0 ? `<button type="button" class="ptag-skipall-lnk" data-pt="skip-all">跳过全部(${queue.length + 1})</button>` : ''}
              </div>
            </div>
            ${tabsHtml}
            <div class="ptag-body">${mobPanesHtml}</div>
            ${mobFootHtml}
          </div>`;
        return;
      }

      const bodySectionsHtml = current.entryFirst
        ? `
            <section class="ptag-sec">
              <div class="ptag-sec-head">
                <h4>开仓前标签 <small>Setup 位置与触发 · 可点均线级别切换 MA20/60/120</small></h4>
                ${secActsHtml}
              </div>
              ${qaBoxHtml}
              ${renderEntryGroups()}
            </section>
            <section class="ptag-sec ptag-sec-divider">
              <div class="ptag-sec-head">
                <h4>平仓复盘 <small>客观标签已自动生效 · 仅需点选主观执行/心态</small></h4>
              </div>
              ${renderExitGroups()}
            </section>`
        : `
            <section class="ptag-sec">
              <div class="ptag-sec-head">
                <h4>平仓复盘 <small>客观路径/离场已自动生效（可点纠错）· 只需点选主观执行</small></h4>
                ${secActsHtml}
              </div>
              ${qaBoxHtml}
              ${renderExitGroups()}
            </section>

            <section class="ptag-sec ptag-sec-entry">
              <button type="button" class="ptag-entry-toggle" data-pt="toggle-entry" aria-expanded="${entryExpanded}">
                <span class="ptag-et-title">开仓前标签 <small>Setup 信号与位置</small></span>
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
            <div class="ptag-head-top">
              <div class="ptag-head-main">
                <span class="ptag-badge ${isShort ? 'short' : 'long'}">${isShort ? '空' : '多'}${pos.adds > 0 ? '+' + pos.adds : ''}</span>
                <b class="ptag-sym">${esc(symTxt)}${pos.pid != null ? ` #${pos.pid}` : ''}</b>
                <span class="ptag-pnl tnum ${isWin ? 'up' : 'down'}">${fmtSigned(pos.pnlU, 1, 'U')} <small>(${fmtSigned(pos.pnlPct, 1, '%')})</small></span>
                ${rTxt ? `<span class="ptag-r tnum">${rTxt}</span>` : ''}
                ${modePill}
              </div>
              <div class="ptag-head-acts">
                ${peekBtnHtml}
                <button type="button" class="btn ptag-x-inline" data-pt="close" aria-label="跳过关闭 (Esc)">✕</button>
              </div>
            </div>
            <div class="ptag-head-sub tnum">
              <span>${fmtPx(pos.entryAvg)} → ${fmtPx(pos.exitAvg)}</span>
              ${pos.exits && pos.exits.length > 1 ? `<span>分 ${pos.exits.length} 次平仓</span>` : ''}
              ${holdTxt ? `<span>${esc(holdTxt)}</span>` : ''}
              ${pos.exitReason ? `<span class="ptag-reason">${esc(pos.exitReason)}</span>` : ''}
              ${gbPill}
              ${qTxt}
            </div>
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
            <span class="ptag-foot-cnt tnum">${current.entryFirst ? `开仓 <b>${entrySelected.length}</b> · 主观 <b>${draft.exitSet.size}</b> · 自动 <b>${activeAutoCnt}</b>` : `自动 <b>${activeAutoCnt}</b> · 主观 <b>${draft.exitSet.size}</b> · 开仓 <b>${entrySelected.length}</b>`}</span>
            <button type="button" class="btn btn-primary ptag-save" data-pt="save">保存标签 <kbd>Enter</kbd></button>
          </div>
        </div>`;
    }

    // 响应视口切换（桌面 ↔ 移动端动态重排）
    window.addEventListener('resize', () => {
      if (!current) return;
      const nowMob = isMobView();
      if (nowMob !== lastIsMob) {
        lastIsMob = nowMob;
        render();
      }
    });

    // 全局捕获 Enter（当卡片打开且焦点不在输入框/按钮上时）
    window.addEventListener('keydown', e => {
      if (!current || peeking) return;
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
      setPeeking,
      handleEscape,
      close,
      refreshCatalog: () => { if (current) render(); },
    };
  })();

  window.onTradeClosedForTagging = function (rec, pos, ctx = {}) {
    const c = Core();
    if (!c || !rec) return;
    // 平仓瞬间即双写客观自动 tagRefs（不依赖用户是否点击保存）
    if (!Array.isArray(rec.tagRefs)) {
      rec.tagRefs = c.buildDualWriteTagRefs(rec);
    }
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
    getDrillCatalog,
    getSceneCatalog,
    findItem,
    resolveEntryId,
    formatEntry,
    toneOf,
    syncEntryTagDom,
    addTag,
    editTag,
    removeTag,
    mergeCustomTag,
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
