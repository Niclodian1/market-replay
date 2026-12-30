// js/36-review-audit-ui.js — 双轨局后复盘统一工作台（加密复盘 + 日线练习共享）
//   1. 增强版 200 根行情评价条（9类趋势 + 4档价值评级 + 可在标签管理增删的结构/训练焦点 + 客观指纹）
//   2. 逐笔盲视决策重审驾驶舱（买点 → 加仓点 → 卖点 → 全貌体检 + 快捷键 1-5 / ←→ / Space / Tab / M / E）
//   3. 图上点击 K 线补标「踏空漏单 / 精彩忍手」并支持一键入题库
//   4. 可复用的「三阶段决策失误画像」卡片与「二刷前后战绩对照」横幅
(function (root) {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const Core = () => root.ReviewAuditCore;
  const PG = () => root.PracticeGoalsCore;
  const MS = () => root.MarketShared;
  const esc = s => (MS()?.esc ? MS().esc(s) : String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])));

  const POS_KEY = 'chanlun.auditDock.pos.v1';
  const SIZE_KEY = 'chanlun.auditDock.size.v1';
  const AUTO_NEXT_KEY = 'chanlun.auditDock.autoNext.v1';
  const DEFAULT_W = 560;
  const WIDE_W = 680;
  const MIN_W = 460;
  const MAX_W = 840;
  const MOBILE_BP = 768;

  function loadAutoNext() {
    try { return localStorage.getItem(AUTO_NEXT_KEY) === '1'; } catch { return false; }
  }
  function saveAutoNext(on) {
    try {
      if (on) localStorage.setItem(AUTO_NEXT_KEY, '1');
      else localStorage.removeItem(AUTO_NEXT_KEY);
    } catch {}
  }

  const adapters = Object.create(null);
  const mountedEvalBars = new Set();

  const ST = {
    open: false,
    collapsed: false,
    viewMode: 'trade',    // 'trade' | 'spots'
    spotFilter: 'all',    // 'all' | 'missed' | 'good_skip'
    focusedSpotId: null,
    deletingSpotId: null,
    adapterKey: null,
    session: null,
    timelines: [],
    posIdx: 0,
    stepIdx: 0,
    peekFull: false,
    hideOrigTags: false,
    autoNext: loadAutoNext(),
    autoNextTimer: 0,
    spotPickActive: false,
    spotDraft: null,      // { editId?, sym, tf, ts, price, kind, side, qbPriority, sceneTags, note }
    pos: null,            // { left, top }
    dockWidth: null,      // custom width px or null
    wideMode: false,
    mobExpanded: false,
    mobSumTab: 0,         // mobile summary 3-tab wizard: 0=定性, 1=题库, 2=教训
    mobSpotTab: 0,        // mobile spot form 3-tab wizard: 0=类型, 1=场景, 2=备注
    lastIsMob: false,
    dragging: false,
    resizing: false,
    rootEl: null,
    spotHintEl: null,
    saveTimer: 0,
  };

  function getPracticeStore() {
    if (typeof PracticeStore !== 'undefined') return PracticeStore;
    return root.PracticeStore || null;
  }

  function isMobile() {
    return window.innerWidth <= MOBILE_BP;
  }

  function fmtPx(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const a = Math.abs(n);
    const d = a >= 1000 ? 1 : a >= 1 ? 2 : a >= 0.01 ? 4 : 6;
    return n.toLocaleString('en-US', { maximumFractionDigits: d });
  }

  function fmtU(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const abs = Math.abs(n);
    const body = abs >= 10000 ? `${(abs / 1000).toFixed(1)}kU` : `${Math.round(abs).toLocaleString('en-US')}U`;
    return `${n >= 0 ? '+' : '-'}${body}`;
  }

  function fmtR(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return `${n >= 0 ? '+' : ''}${n.toFixed(2)}R`;
  }

  function fmtSpotTime(ts, tf) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '—';
    const d = new Date(n * 1000);
    const pad = x => String(x).padStart(2, '0');
    const isDay = /^(1D|1W|D|W)$/i.test(String(tf || ''));
    return isDay
      ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
      : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function getDrillCatalogSafe() {
    const cat = root.TagStore?.getDrillCatalog?.();
    if (cat && (cat.struct?.length || cat.focus?.length)) return cat;
    const c = Core();
    return {
      struct: c ? c.FALLBACK_DRILL_STRUCT : [],
      focus: c ? c.FALLBACK_DRILL_FOCUS : [],
      all: c ? [...c.FALLBACK_DRILL_STRUCT, ...c.FALLBACK_DRILL_FOCUS] : [],
    };
  }

  function resolveDrillTagLabel(token) {
    const cat = getDrillCatalogSafe();
    const hit = cat.all.find(x => x.key === token || x.id === token || x.label === token);
    if (hit) return hit.label;
    return String(token || '').replace(/^drill:/, '');
  }

  function resolveDrillTagTone(token) {
    const cat = getDrillCatalogSafe();
    const hit = cat.all.find(x => x.key === token || x.id === token || x.label === token);
    return hit?.tone || 'slate';
  }

  async function persistSessionPatch(sessionId, patchFn, fallbackRow = null) {
    const ps = getPracticeStore();
    if (!ps || sessionId == null) return null;
    let base = null;
    if (typeof ps.getFull === 'function') {
      try { base = await ps.getFull(sessionId); } catch {}
    }
    if (!base && typeof ps.list === 'function') {
      base = ps.list(true).find(s => String(s?.id) === String(sessionId)) || null;
    }
    if (!base && fallbackRow && typeof fallbackRow === 'object') base = { ...fallbackRow };
    if (!base) return null;
    const updated = patchFn({ ...base });
    updated.savedAt = Date.now();
    await ps.put(updated);
    try {
      if (typeof root.renderTrainerSessions === 'function') root.renderTrainerSessions();
      if (typeof root.renderTrainerStats === 'function') root.renderTrainerStats();
    } catch {}
    return updated;
  }

  // ==================== 1. 公共徽标 / 失误画像 / 二刷对照渲染 ====================

  function renderValueBadgeHtml(sessionOrTier, opts = {}) {
    const c = Core();
    if (!c) return '';
    const compact = !!opts.compact;
    if (typeof sessionOrTier === 'string') {
      const repInfo = c.repracticeTierInfo?.(sessionOrTier);
      if (repInfo) {
        const lbl = compact ? `${repInfo.icon}${repInfo.short}` : `${repInfo.icon} ${repInfo.label}`;
        return `<span class="ra-val-badge tone-${esc(repInfo.tone)}${compact ? ' is-compact' : ''}" title="${esc(repInfo.desc)}">${esc(lbl)}</span>`;
      }
      const info = c.valueTierInfo(sessionOrTier);
      if (!info) return '';
      const lbl = compact ? `${info.icon}${info.short}` : `${info.icon} ${info.label}`;
      return `<span class="ra-val-badge tone-${esc(info.tone)}${compact ? ' is-compact' : ''}">${esc(lbl)}</span>`;
    }
    const repId = c.repracticeTierOf ? c.repracticeTierOf(sessionOrTier) : (c.isSessionStarred?.(sessionOrTier) ? 'repeat' : '');
    const repInfo = repId ? c.repracticeTierInfo?.(repId) : null;
    if (!repInfo) return '';
    const lbl = compact ? `${repInfo.icon}${repInfo.short}` : `${repInfo.icon} ${repInfo.label}`;
    return `<span class="ra-val-badge tone-${esc(repInfo.tone)}${compact ? ' is-compact' : ''}" title="${esc(repInfo.desc)}">${esc(lbl)}</span>`;
  }

  function renderDrillTagsHtml(session, opts = {}) {
    const ev = session?.drillEval;
    if (!ev) return '';
    const c = Core();
    const max = opts.max ?? 4;
    const includeFocus = opts.includeFocus !== false;
    const includeDiff = opts.includeDifficulty !== false;
    const pills = [];
    if (includeDiff && ev.difficulty) {
      const di = c?.difficultyInfo?.(ev.difficulty);
      if (di) {
        pills.push(`<span class="ra-dtag is-diff tone-${esc(di.tone)}" title="难度：${esc(di.label)} · ${esc(di.desc)}">${esc(di.icon)} ${esc(di.short)}</span>`);
      }
    }
    const structs = Array.isArray(ev.structTags) ? ev.structTags : [];
    const focuses = includeFocus && Array.isArray(ev.focusTags) ? ev.focusTags : [];
    const all = [...structs, ...focuses];
    const slotsLeft = Math.max(0, max - pills.length);
    const shown = all.slice(0, slotsLeft);
    const extra = Math.max(0, all.length - shown.length);
    for (const k of shown) {
      pills.push(`<span class="ra-dtag tone-${esc(resolveDrillTagTone(k))}">${esc(resolveDrillTagLabel(k))}</span>`);
    }
    if (!pills.length) return '';
    return `<span class="ra-dtag-row">${pills.join('')}${extra > 0 ? `<span class="ra-dtag is-more">+${extra}</span>` : ''}</span>`;
  }

  function renderAuditProgressBadgeHtml(session) {
    const c = Core();
    if (!c || !session) return '';
    const tls = c.buildPositionTimelines(session);
    if (!tls.length) return '';
    const audits = session.tradeAudits || {};
    const done = tls.filter(t => audits[t.posKey]?.completed || audits[t.posKey]?.entry?.verdict).length;
    const cls = done === tls.length ? 'is-done' : (done > 0 ? 'is-part' : '');
    return `<span class="ra-prog-badge ${cls}" title="逐笔决策重审进度：已完成 ${done}/${tls.length} 笔">审 ${done}/${tls.length}</span>`;
  }

  function renderRepeatCompareHtml(prevSession, curSession) {
    const c = Core();
    if (!c || !prevSession || !curSession) return '';
    const cmp = c.compareRepeatSessions(prevSession, curSession);
    if (!cmp) return '';
    const pnlCls = cmp.pnlDelta >= 0 ? 'is-up' : 'is-dn';
    const scPart = cmp.prevScore != null && cmp.curScore != null
      ? `<span class="ra-rc-item">过程分 <b>${cmp.prevScore}</b> → <b class="${cmp.scoreDelta >= 0 ? 'is-up' : 'is-dn'}">${cmp.curScore}</b> (${cmp.scoreDelta >= 0 ? '+' : ''}${cmp.scoreDelta})</span>`
      : '';
    const wrPart = cmp.prevWinRate != null && cmp.curWinRate != null
      ? `<span class="ra-rc-item">胜率 <b>${cmp.prevWinRate}%</b> → <b>${cmp.curWinRate}%</b></span>`
      : '';
    return `
      <div class="ra-repeat-cmp ${cmp.improved ? 'is-better' : ''}">
        <span class="ra-rc-badge">🔄 二刷对照</span>
        <span class="ra-rc-item">盈亏 <b class="tnum">${fmtU(cmp.prevPnl)}</b> → <b class="tnum ${pnlCls}">${fmtU(cmp.curPnl)}</b>（变化 <b class="${pnlCls}">${fmtU(cmp.pnlDelta)}</b>）</span>
        ${wrPart}
        ${scPart}
        ${cmp.prevNote ? `<span class="ra-rc-note" title="上次留下的行情看点">上次看点：${esc(cmp.prevNote)}</span>` : ''}
      </div>`;
  }

  function renderAuditProfileHtml(sessions, opts = {}) {
    const c = Core();
    if (!c) return '';
    const stats = c.aggregateAuditStats(sessions, opts);
    const repeatCnt = stats.repracticeCounts?.repeat || 0;
    const refCnt = stats.repracticeCounts?.ref || 0;
    if (stats.auditedPositions === 0 && stats.missedSpotCount === 0 && stats.goodSkipCount === 0 && repeatCnt === 0 && refCnt === 0) {
      return '';
    }
    const title = opts.title || '决策一致性与失误画像';
    const bar = (label, st) => {
      const pct = st.okPct;
      const cls = pct == null ? '' : (pct >= 75 ? 'is-ok' : (pct >= 50 ? 'is-warn' : 'is-bad'));
      return `<div class="ra-prof-bar ${cls}" title="${label}决策一致率：重审时仍坚持同样操作 ${st.ok}/${st.total}">
        <div class="ra-pb-top"><span>${label}</span><b class="tnum">${pct != null ? `${pct}%` : '—'} <small>${st.ok}/${st.total}</small></b></div>
        <div class="ra-pb-track"><i style="width:${pct ?? 0}%"></i></div>
      </div>`;
    };
    const reasonsHtml = stats.topReasons.length
      ? `<div class="ra-prof-reasons">${stats.topReasons.slice(0, 5).map(r => `<span class="ra-pr-chip"><em>${esc(r.stage)}</em>${esc(r.reason)} <b>×${r.count}</b></span>`).join('')}</div>`
      : '';
    const weakHtml = (stats.weakRegimes.length || stats.weakStructs.length)
      ? `<div class="ra-prof-weak">薄弱场景：${[
          ...stats.weakRegimes.slice(0, 2).map(w => `${esc(w.tag)}(错${w.errors})`),
          ...stats.weakStructs.slice(0, 2).map(w => `${esc(resolveDrillTagLabel(w.tag))}(错${w.errors})`),
        ].join(' · ')}</div>`
      : '';
    return `
      <div class="ra-profile-card">
        <div class="ra-prof-head">
          <b>🎯 ${esc(title)}</b>
          <span class="ra-prof-sub tnum">已重审 ${stats.auditedPositions} 笔${stats.poisonCount ? ` · <em class="is-warn">☠️ 毒药单 ${stats.poisonCount}</em>` : ''}${stats.missedTpCount ? ` · <em class="is-bad">该卖没卖 ${stats.missedTpCount}</em>` : ''}${(stats.missedSpotCount || stats.goodSkipCount) ? ` · 漏单 ${stats.missedSpotCount} / 忍手 ${stats.goodSkipCount}` : ''}</span>
        </div>
        ${stats.auditedPositions > 0 ? `
          <div class="ra-prof-bars">
            ${bar('买点', stats.stages.entry)}
            ${bar('加仓', stats.stages.add)}
            ${bar('卖点', stats.stages.exit)}
          </div>` : ''}
        ${reasonsHtml}
        ${weakHtml}
        ${(repeatCnt || refCnt) ? `
          <div class="ra-prof-pool">
            <span>整局题库：</span>
            ${repeatCnt ? `<span class="ra-val-badge tone-blue is-compact">🔁 值得反复练 ${repeatCnt} 局</span>` : ''}
            ${refCnt ? `<span class="ra-val-badge tone-teal is-compact">📌 典型参考 ${refCnt} 局</span>` : ''}
          </div>` : ''}
      </div>`;
  }

  // ==================== 2. Track 1：200 根练习题 4 维定性条（二刷价值 + 趋势演变 + 结构形态 + 训练焦点与难度） ====================

  function mountDrillEvalBar(hostEl, sessionRow, opts = {}) {
    const c = Core();
    const pg = PG();
    if (!c || !pg || !hostEl) return null;

    const sid = opts.sessionId ?? sessionRow?.id ?? null;
    const initRepTier = c.repracticeTierOf ? c.repracticeTierOf(sessionRow) : (sessionRow?.drillEval?.starred ? 'repeat' : '');
    const state = {
      hostEl,
      sid,
      sessionRow,
      opts,
      curRegime: pg.normalizeRegimeTag(sessionRow?.regimeTag),
      evalData: {
        repracticeTier: initRepTier,
        starred: initRepTier === 'repeat',
        valueTier: c.normalizeValueTier(sessionRow?.drillEval?.valueTier) || (initRepTier === 'repeat' ? 'core' : (initRepTier === 'noise' ? 'noise' : (initRepTier === 'ref' ? 'normal' : ''))),
        difficulty: c.normalizeDifficulty ? c.normalizeDifficulty(sessionRow?.drillEval?.difficulty) : '',
        structTags: Array.isArray(sessionRow?.drillEval?.structTags) ? [...sessionRow.drillEval.structTags] : [],
        focusTags: Array.isArray(sessionRow?.drillEval?.focusTags) ? [...sessionRow.drillEval.focusTags] : [],
        note: String(sessionRow?.drillEval?.note || ''),
        autoStats: sessionRow?.drillEval?.autoStats || null,
      },
      detailOpen: !!opts.expandDetail,
      noteTimer: 0,
    };

    // 若缺少自动指纹且传入了窗口 K 线，立刻计算一次客观指纹
    if (!state.evalData.autoStats && Array.isArray(opts.windowBars) && opts.windowBars.length >= 12) {
      state.evalData.autoStats = c.analyzeDrillWindow(opts.windowBars, {
        tfSec: opts.tfSec,
        isCrypto: opts.isCrypto !== false,
        trades: sessionRow?.trades || [],
        cond: sessionRow?.cond,
        liquidated: sessionRow?.cond === '爆仓',
      });
      if (sessionRow && typeof sessionRow === 'object') {
        sessionRow.drillEval = { ...(sessionRow.drillEval || {}), ...state.evalData };
      }
    }

    // 与最新存储记录同步一次
    if (sid != null) {
      const live = getPracticeStore()?.list?.(true)?.find(s => String(s?.id) === String(sid));
      if (live) {
        if (!state.curRegime && live.regimeTag) state.curRegime = pg.normalizeRegimeTag(live.regimeTag);
        if (live.drillEval) {
          const liveRep = c.repracticeTierOf ? c.repracticeTierOf(live) : state.evalData.repracticeTier;
          state.evalData = {
            repracticeTier: liveRep,
            starred: liveRep === 'repeat',
            valueTier: c.normalizeValueTier(live.drillEval.valueTier) || state.evalData.valueTier,
            difficulty: c.normalizeDifficulty ? (c.normalizeDifficulty(live.drillEval.difficulty) || state.evalData.difficulty) : state.evalData.difficulty,
            structTags: Array.isArray(live.drillEval.structTags) ? [...live.drillEval.structTags] : state.evalData.structTags,
            focusTags: Array.isArray(live.drillEval.focusTags) ? [...live.drillEval.focusTags] : state.evalData.focusTags,
            note: live.drillEval.note ?? state.evalData.note,
            autoStats: live.drillEval.autoStats || state.evalData.autoStats,
          };
        }
      }
    }

    const groups = [
      { key: 'up', items: pg.REGIME_TAGS.filter(r => r.group === 'up') },
      { key: 'flat', items: pg.REGIME_TAGS.filter(r => r.group === 'flat') },
      { key: 'down', items: pg.REGIME_TAGS.filter(r => r.group === 'down') },
    ];

    async function saveAll(toastMsg = '') {
      const rep = c.normalizeRepracticeTier ? c.normalizeRepracticeTier(state.evalData.repracticeTier) : (state.evalData.repracticeTier || '');
      const mappedValTier = rep === 'repeat' ? 'core' : (rep === 'noise' ? 'noise' : (rep === 'ref' ? 'normal' : ''));
      const payload = {
        repracticeTier: rep,
        starred: rep === 'repeat',
        valueTier: mappedValTier,
        difficulty: c.normalizeDifficulty ? c.normalizeDifficulty(state.evalData.difficulty) : (state.evalData.difficulty || ''),
        structTags: [...state.evalData.structTags],
        focusTags: [...state.evalData.focusTags],
        note: String(state.evalData.note || '').trim(),
        autoStats: state.evalData.autoStats || null,
        updatedAt: Date.now(),
      };
      if (state.sessionRow && typeof state.sessionRow === 'object') {
        state.sessionRow.regimeTag = state.curRegime;
        state.sessionRow.regimeConfirmedAt = state.curRegime ? Date.now() : null;
        state.sessionRow.drillEval = payload;
      }
      if (state.sid != null) {
        const updated = await persistSessionPatch(state.sid, base => ({
          ...base,
          regimeTag: state.curRegime,
          regimeConfirmedAt: state.curRegime ? Date.now() : null,
          drillEval: payload,
        }), state.sessionRow);
        if (updated) state.opts.onUpdated?.(updated);
      }
      state.opts.onChange?.(state.curRegime, payload);
      if (toastMsg) root.showToast?.(toastMsg, 'ok', 1400);
    }

    function render() {
      if (!document.body.contains(hostEl)) {
        mountedEvalBars.delete(ctrl);
        return;
      }
      const cat = getDrillCatalogSafe();
      const auto = state.evalData.autoStats;
      const sugStructSet = new Set(auto?.suggestedStructTags || []);
      const sugFocusSet = new Set(auto?.suggestedFocusTags || []);
      const sugRepTier = auto?.suggestedRepracticeTier || '';
      const sugDiff = auto?.suggestedDifficulty || '';
      const regInfo = pg.regimeInfo(state.curRegime);
      const ico = name => (MS()?.ico ? MS().ico(name) : '');

      const autoTip = auto
        ? `客观 200 根行情指纹：\n• 区间振幅 ${auto.rangePct}% · 净涨跌 ${auto.netPct >= 0 ? '+' : ''}${auto.netPct}%\n• 趋势效率 ${Math.round(auto.efficiency * 100)}% · 最大单向波段 ${auto.maxSwingPct}%\n• 假突破/扫损 ${auto.fakeouts} 次 · 脉冲棒 ${auto.spikeBars} 根 · 周末占 ${auto.weekendPct}%${auto.keyLevelCluster ? '\n• 检测到围绕关键位连续测试给机会' : ''}`
        : '';

      const autoPillHtml = auto
        ? `<span class="ra-auto-fp tnum" title="${esc(autoTip)}">振幅 ${auto.rangePct.toFixed(1)}% · 效率 ${Math.round(auto.efficiency * 100)}%${auto.keyLevelCluster ? ' · 关键位密集' : (auto.fakeouts ? ` · ${auto.fakeouts}假破` : '')}</span>`
        : '';

      const repTiers = c.REPRACTICE_TIERS || [];
      const diffDefs = c.DRILL_DIFFICULTIES || [];
      const descCnt = state.evalData.structTags.length + state.evalData.focusTags.length + (state.evalData.difficulty ? 1 : 0);

      hostEl.innerHTML = `
        <div class="ra-eval-wrap${regInfo ? ' is-complete' : ''}">
          <div class="pg-regime-bar${regInfo ? ' is-confirmed' : ''}" role="group" aria-label="200根行情趋势方向">
            ${regInfo
              ? `<span class="pg-rc-status is-done is-${regInfo.group}">✓ 趋势 <b>${esc(regInfo.label)}</b></span>`
              : `<span class="pg-rc-status is-todo">趋势</span>`}
            <div class="pg-rg-groups">
              ${groups.map(g => `
                <span class="pg-rg-grp is-${g.key}">
                  ${g.items.map(it => `<button type="button" class="pg-rg-btn is-${it.group}${state.curRegime === it.id ? ' is-active' : ''}" data-pg-regime="${esc(it.id)}" aria-pressed="${state.curRegime === it.id}">${esc(it.label)}</button>`).join('')}
                </span>`).join('')}
            </div>
          </div>

          <div class="ra-eval-row1">
            <div class="ra-eval-val" role="group" aria-label="二刷价值分级">
              <span class="ra-sec-k">二刷</span>
              ${repTiers.map(t => {
                const active = state.evalData.repracticeTier === t.id;
                const sug = !state.evalData.repracticeTier && sugRepTier === t.id;
                return `<button type="button" class="ra-val-btn tone-${esc(t.tone)}${active ? ' is-active' : ''}${sug ? ' is-sug' : ''}" data-ra-reptier="${esc(t.id)}" title="${esc(t.desc)}${sug ? '（系统推荐）' : ''}" aria-pressed="${active}">${esc(t.icon)} ${esc(t.label)}</button>`;
              }).join('')}
            </div>
            ${autoPillHtml}
            <div class="ra-eval-tools">
              <button type="button" class="ra-toggle-det${state.detailOpen ? ' is-open' : ''}" data-ra-act="toggle-det" aria-expanded="${state.detailOpen}" title="展开或收起行情结构、训练焦点、难度与看点">
                ${ico('layers')} 题目描述${descCnt ? ` (${descCnt})` : ''} ${state.detailOpen ? '▴' : '▾'}
              </button>
              <button type="button" class="ra-manage-btn" data-ra-act="manage-drill-tags" title="管理 200 根练习题的结构与焦点标签">${ico('tag')} 管理</button>
            </div>
          </div>

          ${state.detailOpen ? `
            <div class="ra-eval-detail">
              <div class="ra-tag-line">
                <span class="ra-sec-k">结构</span>
                <div class="ra-chip-pool">
                  ${cat.struct.map(it => {
                    const key = it.key || it.id;
                    const on = state.evalData.structTags.includes(key) || state.evalData.structTags.includes(it.label);
                    const sug = !on && sugStructSet.has(key);
                    return `<button type="button" class="ra-chip tone-${esc(it.tone)}${on ? ' is-on' : ''}${sug ? ' is-sug' : ''}" data-ra-struct="${esc(key)}" title="${esc(it.desc || it.label)}${sug ? '（系统检测命中）' : ''}" aria-pressed="${on}">${esc(it.label)}</button>`;
                  }).join('')}
                  ${!cat.struct.length ? '<span class="ra-empty-hint">暂无标签，点「管理」新增</span>' : ''}
                </div>
              </div>
              <div class="ra-tag-line">
                <span class="ra-sec-k">焦点</span>
                <div class="ra-chip-pool">
                  ${(cat.focus || []).map(it => {
                    const key = it.key || it.id;
                    const on = state.evalData.focusTags.includes(key) || state.evalData.focusTags.includes(it.label);
                    const sug = !on && sugFocusSet.has(key);
                    return `<button type="button" class="ra-chip tone-${esc(it.tone)}${on ? ' is-on' : ''}${sug ? ' is-sug' : ''}" data-ra-focus="${esc(key)}" title="${esc(it.desc || it.label)}${sug ? '（系统推荐焦点）' : ''}" aria-pressed="${on}">${esc(it.label)}</button>`;
                  }).join('')}
                </div>
              </div>
              <div class="ra-tag-line">
                <span class="ra-sec-k">难度</span>
                <div class="ra-chip-pool">
                  ${diffDefs.map(d => {
                    const on = state.evalData.difficulty === d.id;
                    const sug = !state.evalData.difficulty && sugDiff === d.id;
                    return `<button type="button" class="ra-chip tone-${esc(d.tone)}${on ? ' is-on' : ''}${sug ? ' is-sug' : ''}" data-ra-diff="${esc(d.id)}" title="${esc(d.desc)}${sug ? '（系统预估）' : ''}" aria-pressed="${on}">${esc(d.icon)} ${esc(d.label)}</button>`;
                  }).join('')}
                </div>
              </div>
              <div class="ra-note-line">
                <span class="ra-sec-k">看点</span>
                <input type="text" class="ra-note-inp" maxlength="200" value="${esc(state.evalData.note)}" placeholder="这道题的核心看点或二刷要验证的方案（可选，二刷揭示时对照）">
              </div>
            </div>` : ''}
        </div>`;
      requestAnimationFrame(() => root.PosManager?.sync?.());
    }

    hostEl.onclick = async e => {
      const regBtn = e.target.closest('[data-pg-regime]');
      if (regBtn) {
        const picked = regBtn.dataset.pgRegime || '';
        state.curRegime = state.curRegime === picked ? '' : picked;
        render();
        await saveAll(state.curRegime ? `✓ ${state.curRegime}` : '已取消趋势');
        return;
      }
      const repBtn = e.target.closest('[data-ra-reptier]');
      if (repBtn) {
        const picked = repBtn.dataset.raReptier || '';
        const next = state.evalData.repracticeTier === picked ? '' : picked;
        state.evalData.repracticeTier = next;
        state.evalData.starred = next === 'repeat';
        const info = next ? c.repracticeTierInfo?.(next) : null;
        render();
        await saveAll(info ? `${info.icon} 已标为「${info.label}」` : '已取消二刷分级');
        return;
      }
      const stBtn = e.target.closest('[data-ra-struct]');
      if (stBtn) {
        const key = stBtn.dataset.raStruct;
        const i = state.evalData.structTags.indexOf(key);
        if (i >= 0) state.evalData.structTags.splice(i, 1);
        else state.evalData.structTags.push(key);
        render();
        await saveAll();
        return;
      }
      const fcBtn = e.target.closest('[data-ra-focus]');
      if (fcBtn) {
        const key = fcBtn.dataset.raFocus;
        const i = state.evalData.focusTags.indexOf(key);
        if (i >= 0) state.evalData.focusTags.splice(i, 1);
        else state.evalData.focusTags.push(key);
        render();
        await saveAll();
        return;
      }
      const dfBtn = e.target.closest('[data-ra-diff]');
      if (dfBtn) {
        const key = dfBtn.dataset.raDiff || '';
        state.evalData.difficulty = state.evalData.difficulty === key ? '' : key;
        render();
        await saveAll();
        return;
      }
      const actBtn = e.target.closest('[data-ra-act]');
      if (actBtn) {
        const act = actBtn.dataset.raAct;
        if (act === 'toggle-det') {
          state.detailOpen = !state.detailOpen;
          render();
        } else if (act === 'manage-drill-tags') {
          const openIt = () => root.openTagStudio?.({ tab: 'manage', phase: 'drill' });
          if (typeof root.openTagStudio === 'function') openIt();
          else root.LazyFeatures?.ensure?.('tags').then(openIt).catch(() => {});
        }
      }
    };

    hostEl.oninput = e => {
      if (e.target.classList.contains('ra-note-inp')) {
        state.evalData.note = e.target.value;
        if (state.noteTimer) clearTimeout(state.noteTimer);
        state.noteTimer = setTimeout(() => { state.noteTimer = 0; saveAll(); }, 550);
      }
    };
    hostEl.onchange = e => {
      if (e.target.classList.contains('ra-note-inp')) {
        state.evalData.note = e.target.value;
        if (state.noteTimer) { clearTimeout(state.noteTimer); state.noteTimer = 0; }
        saveAll('✓ 本题看点已保存');
      }
    };

    const ctrl = { render, hostEl, state };
    mountedEvalBars.add(ctrl);
    render();
    opts.onChange?.(state.curRegime, state.evalData);
    return ctrl;
  }

  function refreshCatalog() {
    for (const ctrl of [...mountedEvalBars]) {
      if (!document.body.contains(ctrl.hostEl)) mountedEvalBars.delete(ctrl);
      else ctrl.render();
    }
    if (ST.open) renderDock();
  }

  // ==================== 3. Track 2：逐笔盲视决策重审驾驶舱 ====================

  function loadSavedPos() {
    try {
      const raw = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
      if (raw && Number.isFinite(raw.left) && Number.isFinite(raw.top)) return raw;
    } catch {}
    return null;
  }

  function savePos(pos) {
    try {
      if (pos) localStorage.setItem(POS_KEY, JSON.stringify({ left: Math.round(pos.left), top: Math.round(pos.top) }));
      else localStorage.removeItem(POS_KEY);
    } catch {}
  }

  function loadSavedSize() {
    try {
      const raw = JSON.parse(localStorage.getItem(SIZE_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        const w = Number(raw.width);
        return {
          width: Number.isFinite(w) && w >= MIN_W && w <= MAX_W ? Math.round(w) : null,
          wideMode: !!raw.wideMode,
        };
      }
    } catch {}
    return { width: null, wideMode: false };
  }

  function saveSize(width, wideMode) {
    try {
      if (width == null && !wideMode) localStorage.removeItem(SIZE_KEY);
      else localStorage.setItem(SIZE_KEY, JSON.stringify({ width: width ? Math.round(width) : null, wideMode: !!wideMode }));
    } catch {}
  }

  function effectiveDockWidth() {
    const base = Number.isFinite(ST.dockWidth) ? ST.dockWidth : (ST.wideMode ? WIDE_W : DEFAULT_W);
    const maxAvail = Math.max(360, window.innerWidth - 32);
    return Math.min(maxAvail, Math.max(MIN_W, Math.min(MAX_W, Math.round(base))));
  }

  function curAdapter() {
    return ST.adapterKey ? adapters[ST.adapterKey] : null;
  }

  function curTimeline() {
    return ST.timelines[ST.posIdx] || null;
  }

  function curStep() {
    const tl = curTimeline();
    return tl?.steps?.[ST.stepIdx] || null;
  }

  function spotCaseIdOf(session, spot) {
    if (!session || !spot) return '';
    if (spot.importedCaseId) return String(spot.importedCaseId);
    const clean = String(spot.id || spot.ts || '').replace(/[^a-zA-Z0-9_-]/g, '');
    return `pr-spot-${session.id ?? ''}-${clean}`;
  }

  function isSpotImportedToQBank(session, spot) {
    if (!spot) return false;
    if (spot.importedToQBank) return true;
    try {
      const cid = spotCaseIdOf(session, spot);
      if (!cid) return false;
      const prog = JSON.parse(localStorage.getItem('chan.holding.progress.v1') || 'null');
      return prog?.curation?.[cid] === 'approved';
    } catch { return false; }
  }

  function ensureAuditFor(posKey) {
    if (!ST.session) return {};
    if (!ST.session.tradeAudits || typeof ST.session.tradeAudits !== 'object') {
      ST.session.tradeAudits = {};
    }
    if (!ST.session.tradeAudits[posKey]) {
      ST.session.tradeAudits[posKey] = {
        posKey,
        entry: null,
        adds: [],
        exits: [],
        quadrant: '',
        lesson: '',
        completed: false,
        updatedAt: Date.now(),
      };
    }
    return ST.session.tradeAudits[posKey];
  }

  function getStepAuditRecord(audit, step) {
    if (!audit || !step) return null;
    if (step.kind === 'entry') return audit.entry || null;
    if (step.kind === 'add') return (audit.adds || []).find(a => a.legIdx === step.legIdx) || null;
    if (step.kind === 'exit') return (audit.exits || []).find(x => x.legIdx === step.legIdx) || null;
    return null;
  }

  function setStepAuditRecord(audit, step, patch) {
    if (!audit || !step) return;
    if (step.kind === 'entry') {
      audit.entry = { ...(audit.entry || { verdict: '', reasons: [], note: '' }), ...patch };
    } else if (step.kind === 'add') {
      if (!Array.isArray(audit.adds)) audit.adds = [];
      let rec = audit.adds.find(a => a.legIdx === step.legIdx);
      if (!rec) { rec = { legIdx: step.legIdx, ts: step.ts, verdict: '', reasons: [], note: '' }; audit.adds.push(rec); }
      Object.assign(rec, patch);
    } else if (step.kind === 'exit') {
      if (!Array.isArray(audit.exits)) audit.exits = [];
      let rec = audit.exits.find(x => x.legIdx === step.legIdx);
      if (!rec) { rec = { legIdx: step.legIdx, ts: step.ts, isStopLike: !!step.isStopLike, verdict: '', reasons: [], note: '' }; audit.exits.push(rec); }
      else rec.isStopLike = !!step.isStopLike;
      Object.assign(rec, patch);
    }
    audit.updatedAt = Date.now();
  }

  function schedulePersistAudit(toastMsg = '') {
    const s = ST.session;
    if (!s || s.id == null) return;
    const seq = (ST._saveSeq = (ST._saveSeq || 0) + 1);
    const targetSid = s.id;
    const snapAudits = JSON.parse(JSON.stringify(s.tradeAudits || {}));
    const snapMissed = JSON.parse(JSON.stringify(s.missedSpots || []));
    const snapDeletedSpots = JSON.parse(JSON.stringify(s.deletedSpotIds || {}));
    const ad = curAdapter();
    const run = async () => {
      const updated = await persistSessionPatch(targetSid, base => ({
        ...base,
        tradeAudits: snapAudits,
        missedSpots: snapMissed,
        ...(Object.keys(snapDeletedSpots).length ? { deletedSpotIds: snapDeletedSpots } : {}),
      }), s);
      if (updated) {
        if (seq === ST._saveSeq && ST.session?.id === targetSid) {
          ST.session.tradeAudits = updated.tradeAudits;
          ST.session.missedSpots = updated.missedSpots;
          if (updated.deletedSpotIds) ST.session.deletedSpotIds = updated.deletedSpotIds;
        }
        ad?.onSessionUpdated?.(updated);
      }
      if (toastMsg) root.showToast?.(toastMsg, 'ok', 1500);
    };
    if (ST.saveTimer) clearTimeout(ST.saveTimer);
    if (toastMsg) { ST.saveTimer = 0; run(); }
    else { ST.saveTimer = setTimeout(() => { ST.saveTimer = 0; run(); }, 220); }
  }

  function syncChartToCurrentStep() {
    const ad = curAdapter();
    if (!ad) return;
    if (!ST.open) {
      ad.restoreFullReveal?.(null, { keepRange: true });
      ad.refreshVisuals?.({ focusedPosKey: null, focusedSpotId: null, activeStepKey: null, visibleEndSec: null });
      return;
    }
    if (ST.viewMode === 'spots' || ST.spotDraft) {
      ad.restoreFullReveal?.(null, { keepRange: true });
      if (ST.focusedSpotId) {
        const sp = (ST.session?.missedSpots || []).find(x => x.id === ST.focusedSpotId);
        if (sp) ad.focusSpot?.(sp);
      }
      ad.refreshVisuals?.({
        focusedPosKey: null,
        focusedSpotId: ST.focusedSpotId || null,
        activeStepKey: null,
        visibleEndSec: null,
      });
      return;
    }
    const tl = curTimeline();
    const step = curStep();
    if (!tl || !step) {
      ad.restoreFullReveal?.(null, { keepRange: true });
      ad.refreshVisuals?.({ focusedPosKey: null, focusedSpotId: null, activeStepKey: null, visibleEndSec: null });
      return;
    }
    const isSummary = step.kind === 'summary' || ST.peekFull;
    if (isSummary) {
      ad.restoreFullReveal?.(tl, { focusTrade: true });
      ad.refreshVisuals?.({
        focusedPosKey: tl.posKey,
        focusedSpotId: null,
        activeStepKey: step.kind === 'summary' ? null : step.stepKey,
        visibleEndSec: null,
      });
    } else {
      const cutoff = Number.isFinite(step.clockEndSec) ? step.clockEndSec : step.ts;
      ad.setBlindCursor?.(step, tl, { cutoffSec: cutoff });
      ad.refreshVisuals?.({
        focusedPosKey: tl.posKey,
        focusedSpotId: null,
        activeStepKey: step.stepKey,
        visibleEndSec: cutoff,
      });
    }
  }

  function ensureRoot() {
    if (ST.rootEl && document.body.contains(ST.rootEl)) return ST.rootEl;
    let el = document.getElementById('reviewAuditRoot');
    if (!el) {
      el = document.createElement('div');
      el.id = 'reviewAuditRoot';
      el.hidden = true;
      document.body.appendChild(el);
    }
    ST.rootEl = el;
    if (!el.dataset.raWired) {
      el.dataset.raWired = '1';
      el.addEventListener('click', onDockClick);
      el.addEventListener('input', onDockInput);
      el.addEventListener('pointerdown', onDockPointerDown);
      el.addEventListener('dblclick', onDockDblClick);
      let swY0 = null, swX0 = null;
      el.addEventListener('touchstart', e => {
        if (!isMobile() || ST.collapsed || e.touches?.length !== 1) return;
        const t = e.target;
        if (!t?.closest?.('.ra-mob-handle, .ra-dock-head') || t.closest('button, input, select, textarea')) return;
        swY0 = e.touches[0].clientY;
        swX0 = e.touches[0].clientX;
      }, { passive: true });
      el.addEventListener('touchmove', e => {
        if (swY0 == null || e.touches?.length !== 1) return;
        const dy = e.touches[0].clientY - swY0;
        const dx = Math.abs(e.touches[0].clientX - swX0);
        if (dy > 44 && dy > dx * 1.25) {
          swY0 = null;
          clearAutoNextTimer();
          ST.collapsed = true;
          renderDock();
        }
      }, { passive: true });
      el.addEventListener('touchend', () => { swY0 = null; }, { passive: true });
      el.addEventListener('touchcancel', () => { swY0 = null; }, { passive: true });
    }
    return el;
  }

  function applyDockPosition() {
    const el = ST.rootEl;
    const ad = curAdapter();
    if (!el || !ST.open) return;
    const mob = isMobile();
    const overCrypto = !!ad?.isOverCrypto?.();
    el.classList.toggle('is-mobile', mob);
    el.classList.toggle('is-over-crypto', overCrypto);
    el.classList.toggle('is-collapsed', ST.collapsed);
    el.classList.toggle('is-mob-exp', mob && ST.mobExpanded);

    const card = el.querySelector('.ra-dock-card');
    if (mob) {
      if (card) {
        card.style.width = '';
        card.style.maxHeight = '';
      }
      el.style.left = '';
      el.style.top = '';
      el.style.right = '';
      el.style.bottom = '';
      return;
    }

    const effW = effectiveDockWidth();
    const maxDeskH = Math.max(360, Math.min(780, window.innerHeight - 68));
    if (card && !ST.collapsed) {
      card.style.width = `${effW}px`;
      card.style.maxHeight = `${maxDeskH}px`;
    }

    const rect = ad?.getContainerRect?.() || { left: 0, top: 48, width: window.innerWidth, height: window.innerHeight - 48 };
    const cardW = el.offsetWidth || (ST.collapsed ? 280 : effW);
    const cardH = el.offsetHeight || (ST.collapsed ? 42 : 420);
    const vpMinT = Math.min(56, Math.max(8, rect.top + 8));
    const vpMaxT = Math.max(12, window.innerHeight - cardH - 12);
    let left, top;
    if (ST.pos && Number.isFinite(ST.pos.left) && Number.isFinite(ST.pos.top)) {
      left = ST.pos.left;
      top = ST.pos.top;
    } else {
      // 默认停靠图表右下角；若上方揭晓横幅压缩图表高度，自动上浮确保整张卡片与底部按钮完整可见
      left = rect.left + rect.width - cardW - 16;
      const fitsInChart = cardH <= (rect.height - 20);
      top = fitsInChart
        ? (rect.top + rect.height - cardH - 14)
        : Math.max(vpMinT, window.innerHeight - cardH - 14);
    }
    const minL = 8;
    const maxL = Math.max(minL, window.innerWidth - cardW - 8);
    const minT = Math.min(vpMinT, vpMaxT);
    const maxT = vpMaxT;
    left = Math.max(minL, Math.min(maxL, left));
    top = Math.max(minT, Math.min(maxT, top));
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
  }

  function showSpotPickBanner(active) {
    if (!active) {
      if (ST.spotHintEl) ST.spotHintEl.hidden = true;
      return;
    }
    if (!ST.spotHintEl || !document.body.contains(ST.spotHintEl)) {
      const h = document.createElement('div');
      h.id = 'raSpotPickHint';
      h.className = 'ra-spot-hint';
      document.body.appendChild(h);
      ST.spotHintEl = h;
    }
    ST.spotHintEl.classList.toggle('is-over-crypto', !!curAdapter()?.isOverCrypto?.());
    ST.spotHintEl.innerHTML = `<span>🎯 点击图上任意 K 线补标「★ 踏空漏单」或「🛡 精彩忍手」</span><button type="button" class="ra-mini-btn" id="raCancelSpotPick">取消 (Esc)</button>`;
    ST.spotHintEl.hidden = false;
    ST.spotHintEl.querySelector('#raCancelSpotPick')?.addEventListener('click', cancelSpotPick);
  }

  function startSpotPick() {
    const ad = curAdapter();
    if (!ad?.startSpotPick) {
      root.showToast?.('当前模式暂不支持图上点选补标', 'info', 1800);
      return;
    }
    // 补标需要在全貌视口进行
    ST.peekFull = true;
    ST.spotPickActive = true;
    ST.spotDraft = null;
    ST.deletingSpotId = null;
    syncChartToCurrentStep();
    showSpotPickBanner(true);
    if (ST.open) renderDock();
    ad.startSpotPick(picked => {
      ST.spotPickActive = false;
      showSpotPickBanner(false);
      if (!picked || !Number.isFinite(picked.ts)) return;
      ST.viewMode = 'spots';
      ST.mobSpotTab = 0;
      ST.spotDraft = {
        editId: null,
        sym: picked.sym || ST.session?.symbols?.[0] || ST.session?.sym || 'BTC',
        tf: picked.tf || ST.session?.tf || '15m',
        ts: picked.ts,
        price: picked.price,
        kind: 'missed',
        side: '多',
        qbPriority: '',
        sceneTags: [],
        note: '',
      };
      ST.collapsed = false;
      if (!ST.open) {
        ST.open = true;
        ensureRoot().hidden = false;
      }
      renderDock();
    });
  }

  function cancelSpotPick() {
    ST.spotPickActive = false;
    showSpotPickBanner(false);
    curAdapter()?.cancelSpotPick?.();
    if (ST.open) renderDock();
  }

  function getDecisionSceneCatalogSafe() {
    if (root.QBankCore?.getDecisionSceneCatalog) return root.QBankCore.getDecisionSceneCatalog();
    if (root.TagStore?.getSceneCatalog) return root.TagStore.getSceneCatalog();
    return {
      groups: [
        { label: '标准买点', items: [
          { id: 'scene:std_smooth', icon: '🎯', label: '标准顺滑兑现', tone: 'emerald' },
          { id: 'scene:std_washout', icon: '🌊', label: '标准洗盘兑现', tone: 'cyan' },
          { id: 'scene:std_failed', icon: '🛡', label: '标准买点失效', tone: 'blue' },
        ] },
        { label: '非标入场', items: [
          { id: 'scene:nonstd_lucky', icon: '☠️', label: '非标侥幸盈利', tone: 'amber' },
          { id: 'scene:nonstd_loss', icon: '❌', label: '非标违规亏损', tone: 'rose' },
        ] },
        { label: '执行与漏单', items: [
          { id: 'scene:exec_flaw', icon: '✂️', label: '买对执行失误', tone: 'violet' },
          { id: 'scene:missed_std', icon: '💎', label: '漏掉标准买点', tone: 'teal' },
        ] },
      ],
      all: [],
    };
  }

  function resolveSceneMeta(token) {
    const cat = getDecisionSceneCatalogSafe();
    const all = (cat.groups || []).flatMap(g => g.items || []);
    return all.find(x => x.id === token || x.label === token) || { id: token, icon: '🏷', label: String(token || '').replace(/^scene:/, ''), tone: 'blue' };
  }

  function renderDecisionTagPickerHtml(priority, sceneTags, scopePrefix, opts = {}) {
    const pri = (priority === 'core' || priority === 'mistake') ? priority : '';
    const picked = new Set(Array.isArray(sceneTags) ? sceneTags : []);
    const mode = opts.mode || (scopePrefix === 'spot' ? 'spot' : 'trade');
    const spotKind = opts.spotKind || 'missed';
    const cat = getDecisionSceneCatalogSafe();
    const allScenes = (cat.groups || []).flatMap(g => g.items || []);
    const coreTradeIds = Core()?.TRADE_CLASS_IDS || new Set([
      'scene:std_smooth', 'scene:std_washout', 'scene:std_failed',
      'scene:exec_flaw', 'scene:nonstd_loss', 'scene:nonstd_lucky',
    ]);
    let visibleScenes = [];
    if (mode === 'trade') {
      // 已成交单据的主归类已合并进上方「6 选 1 统一归类卡片」，这里仅在用户自建额外场景标签时展示「补充场景」
      visibleScenes = allScenes.filter(sc => !coreTradeIds.has(sc.id) && sc.id !== 'scene:missed_std');
    } else if (mode === 'spot') {
      // 补标漏单/忍手：过滤掉已成交单据专属标签，避免无关干扰
      visibleScenes = allScenes.filter(sc => {
        if (coreTradeIds.has(sc.id)) return false;
        if (sc.id === 'scene:missed_std') return spotKind !== 'good_skip';
        return true;
      });
    } else {
      visibleScenes = allScenes;
    }
    const sceneRowTitle = mode === 'trade' ? '补充场景<small>自定义</small>' : '漏单场景<small>可叠选</small>';
    return `
      <div class="ra-qb-tags-box">
        <div class="ra-qb-row">
          <span class="ra-rr-k">题库分级<small>纯手动</small></span>
          <div class="ra-qb-pri-group">
            <button type="button" class="ra-chip tone-amber${pri === 'core' ? ' is-on' : ''}" data-ra-${scopePrefix}-pri="core" title="手动标为必刷精选（再次点击取消）">★ 必刷精选</button>
            <button type="button" class="ra-chip tone-rose${pri === 'mistake' ? ' is-on' : ''}" data-ra-${scopePrefix}-pri="mistake" title="手动标为错题警示（再次点击取消）">⚑ 错题警示</button>
          </div>
        </div>
        ${visibleScenes.length ? `
          <div class="ra-qb-row">
            <span class="ra-rr-k">${sceneRowTitle}</span>
            <div class="ra-chip-pool">
              ${visibleScenes.map(sc => {
                const on = picked.has(sc.id) || picked.has(sc.label);
                return `<button type="button" class="ra-chip tone-${esc(sc.tone || 'blue')}${on ? ' is-on' : ''}" data-ra-${scopePrefix}-scene="${esc(sc.id)}" title="${esc(sc.desc || sc.label)}">${esc(sc.icon || '🏷')} ${esc(sc.label)}</button>`;
              }).join('')}
            </div>
          </div>` : ''}
      </div>`;
  }

  function renderSpotFormHtml() {
    const d = ST.spotDraft;
    if (!d) return '';
    const isMiss = d.kind !== 'good_skip';
    const isEdit = !!d.editId;
    const isMob = isMobile();
    const alreadyInQb = isEdit && isSpotImportedToQBank(ST.session, { id: d.editId, ts: d.ts, importedToQBank: d.importedToQBank, importedCaseId: d.importedCaseId });
    if (isMob) {
      const tab = Math.max(0, Math.min(2, Number(ST.mobSpotTab) || 0));
      const sceneCnt = (d.qbPriority ? 1 : 0) + (Array.isArray(d.sceneTags) ? d.sceneTags.length : 0);
      const hasNote = !!String(d.note || '').trim();
      const tabsHtml = `
        <div class="ra-mob-tabs" role="tablist" aria-label="补标步骤">
          <button type="button" role="tab" aria-selected="${tab === 0}" class="ra-mob-tab${tab === 0 ? ' is-active' : ''} has-val" data-ra-spottab="0">
            <span class="ra-mt-num">1</span><span>类型</span><em class="ra-mt-cnt">${isMiss ? '漏' : '忍'}</em>
          </button>
          <button type="button" role="tab" aria-selected="${tab === 1}" class="ra-mob-tab${tab === 1 ? ' is-active' : ''}${sceneCnt > 0 ? ' has-val' : ''}" data-ra-spottab="1">
            <span class="ra-mt-num">2</span><span>分级</span>${sceneCnt > 0 ? `<em class="ra-mt-cnt tnum">${sceneCnt}</em>` : ''}
          </button>
          <button type="button" role="tab" aria-selected="${tab === 2}" class="ra-mob-tab${tab === 2 ? ' is-active' : ''}${hasNote ? ' has-val' : ''}" data-ra-spottab="2">
            <span class="ra-mt-num">3</span><span>备注</span>${hasNote ? '<em class="ra-mt-cnt">✓</em>' : ''}
          </button>
        </div>`;
      const mobFootHtml = tab < 2
        ? `<div class="ra-sc-acts is-mob-foot">
            ${tab === 0
              ? `<button type="button" class="ra-mini-btn ra-mob-sec-btn" data-ra-dock="spot-cancel">取消</button>`
              : `<button type="button" class="ra-mini-btn ra-mob-sec-btn" data-ra-dock="spot-prev">← 上一页</button>`}
            <button type="button" class="ra-foot-btn is-next ra-mob-pri-btn" data-ra-dock="spot-next">${tab === 0 ? '下一页 · 分级 →' : '下一页 · 备注 →'}</button>
          </div>`
        : `<div class="ra-sc-acts is-mob-foot">
            <button type="button" class="ra-mini-btn ra-mob-sec-btn" data-ra-dock="spot-prev">← 上一页</button>
            <button type="button" class="ra-mini-btn ra-mob-sec-btn" data-ra-dock="spot-save">仅标图上</button>
            <button type="button" class="ra-foot-btn is-qbank ra-mob-pri-btn" data-ra-dock="spot-save-qbank">${alreadyInQb ? '同步题库' : '保存并入题库'}</button>
          </div>`;
      return `
        <div class="ra-spot-card is-mob-wizard">
          <div class="ra-sc-head">
            <b>${isEdit ? '✎ ' : ''}${isMiss ? '★ 踏空漏单' : '🛡 精彩忍手'}</b>
            <span class="ra-sc-meta tnum">${esc(d.sym)} ${esc(d.tf)} @ <b>${fmtPx(d.price)}</b></span>
            <button type="button" class="ra-ico-btn" data-ra-dock="spot-cancel" title="取消">✕</button>
          </div>
          ${tabsHtml}
          <div class="ra-mob-pane" data-ra-spotpane="0"${tab === 0 ? '' : ' hidden'}>
            <div class="ra-spot-kind-grid">
              <button type="button" class="ra-sk-card is-miss${isMiss ? ' is-on' : ''}" data-ra-dock="spot-kind" data-val="missed">
                <div class="ra-sk-top"><b>★ 踏空漏单</b>${isMiss ? '<span class="ra-v-picked">✓</span>' : ''}</div>
                <span class="ra-sk-sub">符合系统标准但没下手</span>
              </button>
              <button type="button" class="ra-sk-card is-skip${!isMiss ? ' is-on' : ''}" data-ra-dock="spot-kind" data-val="good_skip">
                <div class="ra-sk-top"><b>🛡 精彩忍手</b>${!isMiss ? '<span class="ra-v-picked">✓</span>' : ''}</div>
                <span class="ra-sk-sub">识破陷阱或杂乱行情成功避坑</span>
              </button>
            </div>
            <div class="ra-spot-side-row">
              <span class="ra-rr-k">预判方向</span>
              <div class="seg ra-mob-seg">
                <button type="button" class="${d.side !== '空' ? 'active' : ''}" data-ra-dock="spot-side" data-val="多">看多</button>
                <button type="button" class="${d.side === '空' ? 'active' : ''}" data-ra-dock="spot-side" data-val="空">看空</button>
              </div>
            </div>
          </div>
          <div class="ra-mob-pane" data-ra-spotpane="1"${tab === 1 ? '' : ' hidden'}>
            ${renderDecisionTagPickerHtml(d.qbPriority || '', d.sceneTags || [], 'spot', { mode: 'spot', spotKind: d.kind })}
          </div>
          <div class="ra-mob-pane" data-ra-spotpane="2"${tab === 2 ? '' : ' hidden'}>
            <span class="ra-rr-k">复盘备注（可选）</span>
            <textarea class="ra-inp ra-spot-note" rows="3" maxlength="160" placeholder="${isMiss ? '为什么当时没敢下手？（例：二买缩量回踩犹豫了）' : '为什么成功忍住了？（例：前高长上影假突破，等待未追）'}">${esc(d.note)}</textarea>
          </div>
          ${mobFootHtml}
        </div>`;
    }
    return `
      <div class="ra-spot-card">
        <div class="ra-sc-head">
          <b>${isEdit ? '✎ 编辑' : ''}${isMiss ? '★ 踏空漏单' : '🛡 精彩忍手'}</b>
          <span class="ra-sc-meta tnum">${esc(d.sym)} ${esc(d.tf)} · ${esc(fmtSpotTime(d.ts, d.tf))} @ <b>${fmtPx(d.price)}</b></span>
          <button type="button" class="ra-ico-btn" data-ra-dock="spot-cancel" title="取消">✕</button>
        </div>
        <div class="ra-sc-row">
          <div class="seg">
            <button type="button" class="${isMiss ? 'active' : ''}" data-ra-dock="spot-kind" data-val="missed">★ 踏空漏单（该买没买）</button>
            <button type="button" class="${!isMiss ? 'active' : ''}" data-ra-dock="spot-kind" data-val="good_skip">🛡 精彩忍手（成功避坑）</button>
          </div>
          <div class="seg">
            <button type="button" class="${d.side !== '空' ? 'active' : ''}" data-ra-dock="spot-side" data-val="多">看多</button>
            <button type="button" class="${d.side === '空' ? 'active' : ''}" data-ra-dock="spot-side" data-val="空">看空</button>
          </div>
        </div>
        ${renderDecisionTagPickerHtml(d.qbPriority || '', d.sceneTags || [], 'spot', { mode: 'spot', spotKind: d.kind })}
        <input type="text" class="ra-inp ra-spot-note" maxlength="160" value="${esc(d.note)}" placeholder="${isMiss ? '为什么当时没敢下手？（例：二买缩量回踩犹豫了）' : '为什么成功忍住了？（例：前高长上影假突破，等待未追）'}">
        <div class="ra-sc-acts">
          <button type="button" class="ra-mini-btn" data-ra-dock="spot-cancel">取消</button>
          <button type="button" class="ra-mini-btn" data-ra-dock="spot-save">✓ ${isEdit ? '仅保存修改' : '仅标记到图上'}</button>
          <button type="button" class="ra-foot-btn is-qbank" data-ra-dock="spot-save-qbank">📥 ${alreadyInQb ? '保存并同步题库' : '保存并收入决策题库'}</button>
        </div>
      </div>`;
  }

  function renderSpotsManagerHtml() {
    const allSpots = (Array.isArray(ST.session?.missedSpots) ? ST.session.missedSpots : [])
      .slice()
      .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
    const missCnt = allSpots.filter(sp => sp.kind !== 'good_skip').length;
    const skipCnt = allSpots.length - missCnt;
    const list = allSpots.filter(sp => {
      if (ST.spotFilter === 'missed') return sp.kind !== 'good_skip';
      if (ST.spotFilter === 'good_skip') return sp.kind === 'good_skip';
      return true;
    });

    const toolbarHtml = `
      <div class="ra-spots-toolbar">
        <div class="ra-spots-filters">
          <button type="button" class="ra-sf-btn${ST.spotFilter === 'all' ? ' is-on' : ''}" data-ra-spot-filter="all">全部 <b class="tnum">${allSpots.length}</b></button>
          <button type="button" class="ra-sf-btn${ST.spotFilter === 'missed' ? ' is-on' : ''}" data-ra-spot-filter="missed">★ 踏空漏单 <b class="tnum">${missCnt}</b></button>
          <button type="button" class="ra-sf-btn${ST.spotFilter === 'good_skip' ? ' is-on' : ''}" data-ra-spot-filter="good_skip">🛡 精彩忍手 <b class="tnum">${skipCnt}</b></button>
        </div>
        <div class="ra-spots-ctas">
          <button type="button" class="ra-mini-btn is-pri-soft${ST.spotPickActive ? ' is-on' : ''}" data-ra-dock="pick-spot" title="点击图上任意K线补标 (M)">+ 图上点选K线 <kbd>M</kbd></button>
          <button type="button" class="ra-mini-btn" data-ra-dock="open-qbank-spots" title="打开决策题库并直接筛选「点位/漏单」">📚 题库漏单 ↗</button>
        </div>
      </div>`;

    const draftHtml = ST.spotDraft ? renderSpotFormHtml() : '';
    if (isMobile() && ST.spotDraft) {
      return draftHtml;
    }

    if (!allSpots.length && !ST.spotDraft) {
      return `
        ${toolbarHtml}
        <div class="ra-empty ra-spots-empty">
          <div class="ra-empty-ico">★</div>
          <b>本局还没有补标「踏空漏单」或「精彩忍手」</b>
          <div class="ra-empty-hint">点击上方「+ 图上点选K线」在图表点击任意 K 线即可记录；可仅标记到图上归档，也可一键收入「🎯 决策题库 → 点位/漏单」反复盲测训练。</div>
          <button type="button" class="ra-foot-btn is-qbank" data-ra-dock="pick-spot">🎯 立即在图上点选 K 线补标</button>
        </div>`;
    }

    const itemsHtml = list.length ? `<div class="ra-spot-list">${list.map(sp => {
      const isSkip = sp.kind === 'good_skip';
      const isLong = sp.side !== '空';
      const inQb = isSpotImportedToQBank(ST.session, sp);
      const isFocus = ST.focusedSpotId === sp.id;
      const isDel = ST.deletingSpotId === sp.id;
      const pri = (sp.qbPriority === 'core' || sp.qbPriority === 'mistake') ? sp.qbPriority : '';
      const scenes = Array.isArray(sp.sceneTags) ? sp.sceneTags : [];
      return `
        <div class="ra-spot-item${isFocus ? ' is-focused' : ''}${isSkip ? ' is-skip' : ' is-miss'}" data-spot-id="${esc(sp.id)}">
          <div class="ra-si-top">
            <span class="ra-si-kind ${isSkip ? 'is-skip' : 'is-miss'}">${isSkip ? '🛡 精彩忍手' : '★ 踏空漏单'}</span>
            <span class="ra-si-side ${isLong ? 'is-up' : 'is-dn'}">看${isLong ? '多' : '空'}</span>
            <span class="ra-si-loc tnum"><b>${esc(sp.sym || ST.session?.sym || '')}</b> ${esc(sp.tf || '')} · ${esc(fmtSpotTime(sp.ts, sp.tf))} @ <b>${fmtPx(sp.price)}</b></span>
            ${inQb ? '<span class="ra-si-qb-badge">✓ 已入题库</span>' : '<span class="ra-si-qb-badge is-local">仅图上</span>'}
          </div>
          ${(pri || scenes.length || sp.note) ? `
            <div class="ra-si-mid">
              ${pri === 'core' ? '<span class="ra-si-pill is-core">★ 必刷精选</span>' : (pri === 'mistake' ? '<span class="ra-si-pill is-mistake">⚑ 错题警示</span>' : '')}
              ${scenes.map(t => {
                const m = resolveSceneMeta(t);
                return `<span class="ra-si-pill tone-${esc(m.tone || 'blue')}">${esc(m.icon)} ${esc(m.label)}</span>`;
              }).join('')}
              ${sp.note ? `<div class="ra-si-note">${esc(sp.note)}</div>` : ''}
            </div>` : ''}
          <div class="ra-si-acts">
            <button type="button" class="ra-mini-btn${isFocus ? ' is-on' : ''}" data-ra-spot-act="focus" data-id="${esc(sp.id)}" title="在图表上居中定位并高亮此 K 线">🎯 定位</button>
            <button type="button" class="ra-mini-btn" data-ra-spot-act="edit" data-id="${esc(sp.id)}" title="修改类型、方向、分级、场景标签与备注">✎ 编辑</button>
            ${inQb
              ? `<button type="button" class="ra-mini-btn is-done" data-ra-spot-act="open-qb" data-id="${esc(sp.id)}" title="在决策题库中查看或刷题">🎯 题库查看 ↗</button>`
              : `<button type="button" class="ra-mini-btn is-qb" data-ra-spot-act="to-qb" data-id="${esc(sp.id)}" title="一键收入「🎯 决策题库 → 点位/漏单」">📥 收入题库</button>`}
            <span class="ra-si-spacer"></span>
            ${isDel
              ? `<button type="button" class="ra-mini-btn is-danger" data-ra-spot-act="del-confirm" data-id="${esc(sp.id)}">确认删除</button>
                 <button type="button" class="ra-mini-btn" data-ra-spot-act="del-cancel" data-id="${esc(sp.id)}">取消</button>`
              : `<button type="button" class="ra-mini-btn is-ghost-danger" data-ra-spot-act="del-ask" data-id="${esc(sp.id)}" title="删除此条漏单/忍手标记">🗑</button>`}
          </div>
        </div>`;
    }).join('')}</div>` : '<div class="ra-empty"><span class="ra-empty-hint">当前筛选下暂无点位记录</span></div>';

    return `${toolbarHtml}${draftHtml}${itemsHtml}`;
  }

  function clearAutoNextTimer() {
    if (ST.autoNextTimer) {
      clearTimeout(ST.autoNextTimer);
      ST.autoNextTimer = 0;
    }
  }

  function scheduleAutoNext(verdictStatus = 'ok') {
    clearAutoNextTimer();
    if (!ST.autoNext) return;
    // 仅在「认可/ok」判定时自动顺滑切步；选错/犹豫/贪了等需停留供用户点选归因标签
    if (verdictStatus && verdictStatus !== 'ok') return;
    ST.autoNextTimer = setTimeout(() => {
      ST.autoNextTimer = 0;
      if (ST.open && !ST.collapsed && ST.viewMode === 'trade' && !ST.spotDraft) {
        advanceStep(1);
      }
    }, 260);
  }

  function syncBodyAuditClass() {
    const want = Boolean(ST.open && !ST.collapsed);
    const wantCrypto = Boolean(want && curAdapter()?.isOverCrypto?.());
    const prev = document.body.classList.contains('ra-audit-open');
    const cdModal = document.getElementById('cryptoDrillModal');
    const prevCrypto = cdModal ? cdModal.classList.contains('is-audit-open') : false;
    if (prev !== want) {
      document.body.classList.toggle('ra-audit-open', want);
    }
    if (cdModal && prevCrypto !== wantCrypto) {
      cdModal.classList.toggle('is-audit-open', wantCrypto);
    }
    if ((prev !== want && isMobile()) || (prevCrypto !== wantCrypto)) {
      requestAnimationFrame(() => {
        try { window.dispatchEvent(new Event('resize')); } catch {}
      });
    }
  }

  function renderDock() {
    const el = ensureRoot();
    syncBodyAuditClass();
    if (!ST.open) { el.hidden = true; return; }
    const c = Core();
    const tl = curTimeline();
    const step = curStep();
    const audit = tl ? ensureAuditFor(tl.posKey) : null;
    const isMob = isMobile();
    el.classList.toggle('is-mobile', isMob);
    el.classList.toggle('is-collapsed', ST.collapsed);
    el.classList.toggle('is-mob-exp', isMob && ST.mobExpanded);
    const missedList = Array.isArray(ST.session?.missedSpots) ? ST.session.missedSpots : [];
    const inSpots = ST.viewMode === 'spots' || !tl || !step;
    const isWide = !isMob && effectiveDockWidth() >= WIDE_W - 20;
    const ico = name => (MS()?.ico ? MS().ico(name) : '');

    if (ST.collapsed) {
      const doneCnt = ST.timelines.filter(t => ST.session?.tradeAudits?.[t.posKey]?.completed || ST.session?.tradeAudits?.[t.posKey]?.entry?.verdict).length;
      const stepTxt = inSpots
        ? `漏单 (${missedList.length})`
        : (tl && step ? `#${tl.posNum} ${tl.sym} · ${step.shortLabel}` : '漏单补标');
      const expandLbl = isMob ? (inSpots || ST.spotDraft ? '继续补标 ▴' : '继续重审 ▴') : '展开 ▴';
      el.innerHTML = `
        <div class="ra-pill-bar" data-ra-drag>
          <span class="ra-pill-mode">${inSpots ? '★' : (ST.peekFull || step?.kind === 'summary' ? ico('eye') : ico('lock'))}</span>
          <b class="ra-pill-title">${isMob ? '看K线中 · ' : (inSpots ? '漏单管理 ' : '逐笔重审 ')}${esc(stepTxt)}</b>
          ${!isMob && ST.timelines.length ? `<span class="ra-pill-prog tnum">${doneCnt}/${ST.timelines.length}</span>` : ''}
          <button type="button" class="ra-mini-btn is-pri" data-ra-dock="expand">${expandLbl}</button>
          <button type="button" class="ra-ico-btn" data-ra-dock="close" title="退出重审并恢复全貌">✕</button>
        </div>`;
      el.hidden = false;
      requestAnimationFrame(applyDockPosition);
      return;
    }

    // 统一顶部切换条（所有成交持仓 + 专用「★ 漏单/忍手 (N)」管理标签页）
    const posPillsHtml = ST.timelines.map((t, i) => {
      const au = ST.session?.tradeAudits?.[t.posKey];
      const done = !!(au?.completed || au?.entry?.verdict);
      const pnlCls = t.pnlU >= 0 ? 'is-up' : 'is-dn';
      const valTxt = Number.isFinite(t.rFinal) ? `${t.rFinal >= 0 ? '+' : ''}${t.rFinal.toFixed(1)}R` : fmtU(t.pnlU);
      const active = !inSpots && i === ST.posIdx;
      return `<button type="button" class="ra-pos-pill${active ? ' is-active' : ''}${done ? ' is-done' : ''}" data-ra-pos="${i}" title="${esc(t.sym)} #${t.posNum} ${t.side} · ${valTxt}">
        <span>#${t.posNum} ${esc(t.sym)}</span>
        <em class="${t.dir === 1 ? 'is-up' : 'is-dn'}">${t.side}</em>
        <b class="tnum ${pnlCls}">${valTxt}</b>
        ${done ? '<i class="ra-check">✓</i>' : ''}
      </button>`;
    }).join('');
    const spotsTabHtml = `<button type="button" class="ra-pos-pill is-spots-tab${inSpots ? ' is-active' : ''}" data-ra-dock="tab-spots" title="查看、定位、编辑、删除本局漏单与精彩忍手，或一键收入决策题库">
      <span>★ 漏单/忍手</span>
      <b class="tnum">${missedList.length}</b>
    </button>`;

    const sizeToggleBtn = isMob
      ? ''
      : `<button type="button" class="ra-ico-btn${isWide ? ' is-on' : ''}" data-ra-dock="toggle-wide" title="${isWide ? '切换标准宽度 560px (W)' : '切换宽屏视图 680px (W)'}">${isWide ? '⤡' : '⤢'}</button>`;
    const collapseBtnHtml = isMob
      ? `<button type="button" class="ra-mini-btn is-peek" data-ra-dock="collapse" title="收起卡片查看 K 线走势">${ico('eye')} 看K线</button>`
      : `<button type="button" class="ra-ico-btn" data-ra-dock="collapse" title="收起为胶囊">−</button>`;

    // 模式 A：漏单与忍手管理工作台
    if (inSpots) {
      el.innerHTML = `
        <div class="ra-dock-card mode-spots">
          ${isMob ? '<div class="ra-mob-handle" data-ra-dock="toggle-mob-exp" title="点按切换高度 · 下滑收起看 K 线"><span></span></div>' : '<div class="ra-resize-edge" data-ra-resize="w" title="拖动左边缘自由调整卡片宽度"></div>'}
          <div class="ra-dock-head" data-ra-drag>
            <div class="ra-dh-left">
              ${isMob ? '' : '<span class="ra-grip" title="拖动悬浮窗 · 双击复位大小和位置">⋮⋮</span>'}
              <span class="ra-mode-pill is-spots">${isMob ? '★ 漏单' : '★ 漏单管理'}</span>
              <b class="ra-dh-title">${isMob ? '' : '漏单与忍手 '}<span class="ra-dh-sub tnum">(${missedList.length})</span></b>
            </div>
            <div class="ra-dh-right">
              ${sizeToggleBtn}
              ${collapseBtnHtml}
              <button type="button" class="ra-ico-btn" data-ra-dock="close" title="退出复盘并恢复全貌 (Esc)">✕</button>
            </div>
          </div>
          <div class="ra-pos-strip">${posPillsHtml}${spotsTabHtml}</div>
          <div class="ra-dock-body">${renderSpotsManagerHtml()}</div>
        </div>`;
      el.hidden = false;
      requestAnimationFrame(applyDockPosition);
      return;
    }

    // 模式 B：逐笔盲视重审 & 全貌体检
    const isBlind = step.kind !== 'summary' && !ST.peekFull;
    const isLong = tl.dir !== -1;
    const diag = c.diagnoseAudit(tl, audit);

    // 步骤进度条（买点 → 加仓 → 减仓/卖点 → 全貌）
    const stepsHtml = tl.steps.map((s, i) => {
      const rec = getStepAuditRecord(audit, s);
      const info = rec?.verdict ? c.verdictInfo(s.verdictKind, rec.verdict) : null;
      const stCls = info ? `st-${info.status}` : (s.kind === 'summary' && audit.completed ? 'st-ok' : '');
      return `<button type="button" class="ra-step-chip${i === ST.stepIdx ? ' is-active' : ''} ${stCls}" data-ra-step="${i}">
        <span class="ra-st-num">${i + 1}</span>
        <span>${esc(s.shortLabel)}</span>
        ${info ? `<i>${info.icon}</i>` : ''}
      </button>`;
    }).join('');
    const progPct = tl.steps.length ? Math.round(((ST.stepIdx + 1) / tl.steps.length) * 100) : 100;

    let mainBodyHtml = '';
    let mobSumTabsHtml = '';
    const isMobSummary = isMob && step.kind === 'summary' && !ST.spotDraft;
    const sumTab = isMobSummary ? Math.max(0, Math.min(1, Number(ST.mobSumTab) || 0)) : 0;

    if (ST.spotDraft) {
      mainBodyHtml = renderSpotFormHtml();
    } else if (step.kind !== 'summary') {
      const rec = getStepAuditRecord(audit, step) || { verdict: '', reasons: [], note: '' };
      const vList = c.VERDICT_DEFS[step.verdictKind] || [];
      const pickedV = rec.verdict ? c.verdictInfo(step.verdictKind, rec.verdict) : null;
      const reasonPool = pickedV
        ? (typeof c.reasonsForVerdict === 'function'
            ? c.reasonsForVerdict(step.verdictKind, pickedV.id)
            : (c.REASONS_BY_STAGE[step.verdictKind]?.[pickedV.status] || []))
        : [];

      let questionTxt = '';
      let ctxLineHtml = '';
      if (step.kind === 'entry') {
        questionTxt = `再来一次，你会在这里「开${tl.side}」吗？`;
        const tagsTxt = (!ST.hideOrigTags && step.entryTags?.length)
          ? `<div class="ra-ctx-tags"><span class="ra-rr-k">当时标签</span>${step.entryTags.map(x => `<em>${esc(x)}</em>`).join('')}</div>`
          : '';
        ctxLineHtml = `
          <div class="ra-ctx-bar tnum">
            <span>开${tl.side} @ <b>${fmtPx(step.price)}</b></span>
            ${step.stop ? `<span>初损 <b>${fmtPx(step.stop)}</b></span>` : '<span>未设止损</span>'}
            <span>杠杆 <b>${MS()?.fmtLev ? MS().fmtLev(step.leverage) : step.leverage + 'x'}</b></span>
            <button type="button" class="ra-ctx-toggle" data-ra-dock="toggle-orig-tags">${ST.hideOrigTags ? '显示当时标签' : '隐藏标签'}</button>
          </div>
          ${tagsTxt}`;
      } else if (step.kind === 'add') {
        const rTxt = step.rAtPoint != null ? `浮盈 <b class="${step.rAtPoint >= 0 ? 'is-up' : 'is-dn'}">${fmtR(step.rAtPoint)}</b>` : `浮盈 <b>${fmtU(step.pnlAtPointU)}</b>`;
        questionTxt = `当前 ${step.rAtPoint != null ? fmtR(step.rAtPoint) : fmtU(step.pnlAtPointU)}，再来一次会在这里加仓吗？`;
        ctxLineHtml = `
          <div class="ra-ctx-bar tnum">
            <span>加仓 @ <b>${fmtPx(step.price)}</b></span>
            <span>原均价 <b>${fmtPx(step.prevAvgEntry)}</b></span>
            <span>${rTxt}</span>
          </div>`;
      } else {
        const isStop = !!step.isStopLike;
        const peakTxt = (step.mfeRBefore != null && step.mfeRBefore >= 0.5)
          ? `+${step.mfeRBefore.toFixed(1)}R`
          : ((step.mfeRBefore == null && step.mfePctBefore != null && step.mfePctBefore >= 1.0)
              ? `+${step.mfePctBefore.toFixed(1)}%`
              : '');
        const peakHtml = peakTxt ? `<span>曾浮盈 <b class="is-up">${peakTxt}</b></span>` : '';
        const wtlHtml = step.wasWinToLoss ? `<span class="ra-ctx-warn-pill">浮盈转亏</span>` : '';
        questionTxt = isStop
          ? (step.wasWinToLoss && peakTxt
              ? `曾浮盈 ${peakTxt} 却「${step.reason}」，再来一次怎么处理？`
              : `此处「${step.reason}」，再来一次你的止损/保本合理吗？`)
          : (step.partial
              ? `再来一次，你会在这里「减仓 ${Math.round((step.ratio || 0.5) * 100)}%」吗？`
              : (step.wasWinToLoss && peakTxt
                  ? `曾浮盈 ${peakTxt} 却拖到亏损清仓，再来一次会怎么卖？`
                  : `再来一次，你会在这里「清仓卖出」吗？`));
        ctxLineHtml = `
          <div class="ra-ctx-bar tnum">
            <span>${step.partial ? '减仓' : '离场'} @ <b>${fmtPx(step.price)}</b></span>
            <span>本腿 <b class="${step.pnlU >= 0 ? 'is-up' : 'is-dn'}">${fmtU(step.pnlU)}</b></span>
            ${peakHtml}
            ${wtlHtml}
            <span>理由 <b>${esc(step.reason)}</b></span>
            <span class="ra-blind-tip">后续已遮蔽</span>
          </div>`;
      }

      const oddTailCls = (vList.length >= 3 && vList.length % 2 === 1) ? ' has-odd-last' : '';
      const pickedStatusCls = pickedV ? ` st-${pickedV.status}` : '';
      mainBodyHtml = `
        ${ctxLineHtml}
        <div class="ra-question">${esc(questionTxt)}</div>
        <div class="ra-verdicts${oddTailCls}${pickedV ? ' has-picked' : ''}">
          ${vList.map(v => {
            const active = rec.verdict === v.id;
            const hint = !rec.verdict && !!step.wasWinToLoss && !!c.isMissedTpVerdict?.(v.id);
            return `<button type="button" class="ra-v-btn st-${v.status}${active ? ' is-active' : ''}${hint ? ' is-hint' : ''}" data-ra-verdict="${v.id}" aria-pressed="${active}" title="${esc(v.desc)}">
              <span class="ra-v-top"><i>${v.icon}</i><b>${esc(v.label)}</b>${active ? '<span class="ra-v-picked">✓ 已选</span>' : ''}<kbd>${v.key}</kbd></span>
              <span class="ra-v-desc">${esc(v.desc)}</span>
            </button>`;
          }).join('')}
        </div>
        ${reasonPool.length ? `
          <div class="ra-reason-row${pickedStatusCls}">
            <span class="ra-rr-k">归因</span>
            <div class="ra-rr-chips">
              ${reasonPool.map(r => {
                const on = (rec.reasons || []).includes(r);
                return `<button type="button" class="ra-r-chip${on ? ' is-on' : ''}" data-ra-reason="${esc(r)}" aria-pressed="${on}">${on ? '✓ ' : ''}${esc(r)}</button>`;
              }).join('')}
            </div>
          </div>` : ''}
        <div class="ra-step-note-row">
          <input type="text" class="ra-inp ra-step-note" maxlength="160" value="${esc(rec.note || '')}" placeholder="随记（可选）">
        </div>`;
    } else {
      // 全貌体检与定性阶段：统一 6 选 1 机会归类（一次点击同时写入四象限 + 决策场景）
      const activeClassId = typeof c.resolveTradeClassId === 'function' ? c.resolveTradeClassId(audit, tl) : '';
      const recClassId = diag.recommendedClassId || '';
      const entryTags = tl.entryTags || [];
      const exitTags = tl.exitTags || [];
      const classDefs = Array.isArray(c.TRADE_CLASS_DEFS) ? c.TRADE_CLASS_DEFS : [];
      const classGridHtml = `
        <div class="ra-quad-row">
          <span class="ra-rr-k">机会归类（选 1 项 · 自动同步题库场景）</span>
          <div class="ra-quad-grid is-3col${activeClassId ? ' has-picked' : ''}">
            ${classDefs.map(tc => {
              const on = activeClassId === tc.id;
              const sug = !activeClassId && recClassId === tc.id;
              return `<button type="button" class="ra-q-btn tone-${tc.tone}${on ? ' is-on' : ''}${sug ? ' is-sug' : ''}" data-ra-tclass="${tc.id}" aria-pressed="${on}" title="${esc(tc.desc)}${sug ? '（系统推荐）' : ''}">
                <div class="ra-q-head"><b>${tc.icon} ${esc(tc.label)}</b>${on ? '<span class="ra-v-picked">✓</span>' : (sug ? '<em class="ra-q-sug-tag">推荐</em>' : '')}</div>
                <span class="ra-q-sub">${esc(tc.desc)}</span>
              </button>`;
            }).join('')}
          </div>
        </div>`;
      const kpiHtml = `
        <div class="ra-kpi-grid tnum">
          <div class="ra-kpi"><span>最终收益</span><b class="${tl.pnlU >= 0 ? 'is-up' : 'is-dn'}">${tl.rFinal != null ? fmtR(tl.rFinal) : fmtU(tl.pnlU)}</b><small>${fmtU(tl.pnlU)}</small></div>
          <div class="ra-kpi"><span>峰值 MFE</span><b class="is-up">${tl.mfeR != null ? fmtR(tl.mfeR) : '—'}</b><small>${tl.holdBars ? `${tl.holdBars} 根` : ''}</small></div>
          <div class="ra-kpi"><span>最大浮亏</span><b class="is-dn">${tl.maeR != null ? `-${tl.maeR.toFixed(2)}R` : '—'}</b><small>${tl.adds ? `加仓 ${tl.adds}次` : '单仓'}</small></div>
          <div class="ra-kpi"><span>浮盈回吐</span><b class="${(tl.givebackPct ?? 0) >= 40 ? 'is-warn' : ''}">${tl.givebackPct != null ? `${tl.givebackPct}%` : '—'}</b><small>${tl.adds ? `加仓 ${fmtU(tl.addGain)}` : ''}</small></div>
          <div class="ra-kpi"><span>离场延伸</span><b class="${(tl.postFavR ?? 0) >= 1.5 ? 'is-warn' : ''}">${tl.postFavR != null ? `+${tl.postFavR.toFixed(1)}R` : '—'}</b><small>${tl.postBars ? `后${tl.postBars}根` : ''}</small></div>
        </div>`;
      const diffHtml = `
        <div class="ra-diff-strip">
          <span class="ra-df-k">重审链路</span>
          ${diag.badges.length
            ? diag.badges.map(b => `<span class="ra-df-pill st-${b.status}"><em>${esc(b.stage)}</em> ${esc(b.text)}</span>`).join('<span class="ra-df-arr">→</span>')
            : '<span class="ra-df-empty">尚未逐点打分（点上方「1买点」进入盲视重审）</span>'}
        </div>`;
      // mode:'trade' 仅渲染人工「题库分级（必刷精选/错题警示）」及用户额外自定义场景，彻底消除与上方 6 选 1 卡片的重复归类
      const qbPickerHtml = renderDecisionTagPickerHtml(audit.qbPriority || '', audit.sceneTags || [], 'qb', { mode: 'trade' });
      const tagsInlineHtml = `
        <div class="ra-tags-inline">
          <div class="ra-ti-list">
            <span class="ra-rr-k">开平标签</span>
            ${entryTags.map(t => `<span class="ra-ti-pill is-en">开:${esc(t)}</span>`).join('')}
            ${exitTags.map(t => `<span class="ra-ti-pill is-ex">平:${esc(t)}</span>`).join('')}
            ${(!entryTags.length && !exitTags.length) ? '<span class="ra-df-empty">暂无标签</span>' : ''}
          </div>
          <button type="button" class="ra-mini-btn" data-ra-dock="retag-trade">${ico('tag')} 修改标签</button>
        </div>`;
      const missedTpWarnHtml = diag.isWinToLossMissedTp
        ? `<div class="ra-missedtp-warn"><b>浮盈转亏（该卖没卖）</b>：曾有浮盈却拖回亏损离场，已建议归为「错单 · 买对做差」并生成卖点题</div>`
        : '';

      if (isMobSummary) {
        const clsCnt = (activeClassId ? 1 : 0) + (audit.qbPriority ? 1 : 0);
        const lessonCnt = (entryTags.length + exitTags.length) + (String(audit.lesson || '').trim() ? 1 : 0);
        mobSumTabsHtml = `
          <div class="ra-mob-tabs is-2col is-pinned" role="tablist" aria-label="全貌体检步骤">
            <button type="button" role="tab" aria-selected="${sumTab === 0}" class="ra-mob-tab${sumTab === 0 ? ' is-active' : ''}${clsCnt > 0 ? ' has-val' : ''}" data-ra-sumtab="0">
              <span class="ra-mt-num">1</span><span>归类与题库</span>${clsCnt > 0 ? `<em class="ra-mt-cnt tnum">${clsCnt}</em>` : ''}
            </button>
            <button type="button" role="tab" aria-selected="${sumTab === 1}" class="ra-mob-tab${sumTab === 1 ? ' is-active' : ''}${lessonCnt > 0 ? ' has-val' : ''}" data-ra-sumtab="1">
              <span class="ra-mt-num">2</span><span>教训与入库</span>${lessonCnt > 0 ? `<em class="ra-mt-cnt tnum">${lessonCnt}</em>` : ''}
            </button>
          </div>`;
        mainBodyHtml = `
          <div class="ra-mob-pane" data-ra-sumpane="0"${sumTab === 0 ? '' : ' hidden'}>
            ${diag.isPoison ? `<div class="ra-poison-warn"><b>高危毒药单</b>：入场不成立但侥幸盈利，警惕强化坏习惯</div>` : ''}
            ${missedTpWarnHtml}
            ${classGridHtml}
            ${qbPickerHtml}
            ${kpiHtml}
            ${diffHtml}
          </div>
          <div class="ra-mob-pane" data-ra-sumpane="1"${sumTab === 1 ? '' : ' hidden'}>
            ${tagsInlineHtml}
            <div class="ra-step-note-row is-col">
              <span class="ra-rr-k">教训总结（入库即作参考答案）</span>
              <textarea class="ra-inp ra-lesson-inp" rows="3" maxlength="200" placeholder="写下下次遇到同形态时的执行铁律...">${esc(audit.lesson || '')}</textarea>
            </div>
          </div>`;
      } else {
        mainBodyHtml = `
          ${diag.isPoison ? `<div class="ra-poison-warn"><b>高危毒药单</b>：入场不成立但侥幸盈利，警惕强化坏习惯</div>` : ''}
          ${missedTpWarnHtml}
          ${diffHtml}
          ${kpiHtml}
          ${classGridHtml}
          ${qbPickerHtml}
          ${tagsInlineHtml}
          <div class="ra-step-note-row">
            <input type="text" class="ra-inp ra-lesson-inp" maxlength="200" value="${esc(audit.lesson || '')}" placeholder="教训总结（入库即作参考答案）">
          </div>`;
      }
    }

    const isLastStep = ST.stepIdx >= tl.steps.length - 1;
    const isLastPos = ST.posIdx >= ST.timelines.length - 1;
    const nextLbl = !isLastStep
      ? (ST.stepIdx === tl.steps.length - 2 ? '揭示全貌 →' : `下一步 (${tl.steps[ST.stepIdx + 1]?.shortLabel}) →`)
      : (!isLastPos ? `下一笔 (#${ST.timelines[ST.posIdx + 1]?.posNum}) →` : '✓ 完成复盘');

    const maxVerdictKey = (step.kind !== 'summary' && c.VERDICT_DEFS[step.verdictKind]?.length) || 5;
    const kbdHintHtml = isMob ? '' : `<div class="ra-kbd-hint"><kbd>1-${maxVerdictKey}</kbd> 评分 · <kbd>Space</kbd> 下一步 · <kbd>E</kbd> 偷看 · <kbd>M</kbd> 补标 · <kbd>W</kbd> 宽屏</div>`;
    const blindTip = curAdapter()?.isOverCrypto?.()
      ? '未来K线已严格遮蔽 · 可直接切顶部 15m / 1H / 4H 核对大周期'
      : '未来K线已严格遮蔽';

    let footBtnsHtml = '';
    if (isMobSummary) {
      if (sumTab === 0) {
        footBtnsHtml = `
          <button type="button" class="ra-foot-btn" data-ra-dock="prev" ${ST.stepIdx === 0 && ST.posIdx === 0 ? 'disabled' : ''}>← 上一步</button>
          <button type="button" class="ra-foot-btn is-next" data-ra-dock="sum-next">下一页 · 教训与入库 →</button>`;
      } else {
        footBtnsHtml = `
          <button type="button" class="ra-foot-btn" data-ra-dock="sum-prev">← 上一页</button>
          ${audit.importedToQBank
            ? (audit._qbankDirty
                ? `<button type="button" class="ra-foot-btn is-qbank" data-ra-dock="sync-qbank" title="把最新改动同步回决策题库">↻ 同步题库</button>`
                : `<button type="button" class="ra-foot-btn is-qbank is-done" data-ra-dock="open-qbank" title="打开决策题库查看">✓ 已入题库 ↗</button>`)
            : `<button type="button" class="ra-foot-btn is-qbank" data-ra-dock="to-qbank" title="收入决策题库">${ico('inbox')} 收入题库</button>`}
          <button type="button" class="ra-foot-btn is-next" data-ra-dock="next">${esc(!isLastPos ? `下一笔 →` : '✓ 完成')}</button>`;
      }
    } else {
      footBtnsHtml = `
        <button type="button" class="ra-foot-btn" data-ra-dock="prev" ${ST.stepIdx === 0 && ST.posIdx === 0 ? 'disabled' : ''}>← 上一步</button>
        ${step.kind === 'summary'
          ? (audit.importedToQBank
              ? (audit._qbankDirty
                  ? `<button type="button" class="ra-foot-btn is-qbank" data-ra-dock="sync-qbank" title="把最新分级/场景/教训同步更新至决策题库">↻ 同步题库</button>`
                  : `<button type="button" class="ra-foot-btn is-qbank is-done" data-ra-dock="open-qbank" title="打开决策题库查看">✓ 已入决策题库 ↗</button>`)
              : `<button type="button" class="ra-foot-btn is-qbank" data-ra-dock="to-qbank" title="收入决策题库">${ico('inbox')} 收入决策题库</button>`)
          : `<button type="button" class="ra-mini-btn ra-autonext-btn${ST.autoNext ? ' is-on' : ''}" data-ra-dock="toggle-autonext" title="评分后自动跳至下一步">自动步进${ST.autoNext ? ' ✓' : ''}</button>`}
        <button type="button" class="ra-foot-btn is-next" data-ra-dock="next">${esc(nextLbl)} <kbd>Space</kbd></button>`;
    }

    el.innerHTML = `
      <div class="ra-dock-card ${isBlind ? 'mode-blind' : 'mode-full'}${isMobSummary ? ' is-mob-wizard' : ''}">
        ${isMob ? '<div class="ra-mob-handle" data-ra-dock="toggle-mob-exp" title="点按切换高度 · 下滑收起看 K 线"><span></span></div>' : '<div class="ra-resize-edge" data-ra-resize="w" title="拖动左边缘自由调整卡片宽度"></div>'}
        <div class="ra-dock-head" data-ra-drag>
          <div class="ra-dh-left">
            ${isMob ? '' : '<span class="ra-grip" title="拖动悬浮窗 · 双击复位大小和位置">⋮⋮</span>'}
            <span class="ra-mode-pill ${isBlind ? 'is-blind' : 'is-full'}" title="${isBlind ? blindTip : '完整走势体检'}">${isBlind ? `${ico('lock')} ${isMob ? '盲视' : '盲视重审'}` : `${ico('eye')} ${isMob ? '全貌' : '全貌体检'}`}</span>
            <b class="ra-dh-title">${esc(tl.sym)} #${tl.posNum} <span class="${isLong ? 'is-up' : 'is-dn'}">${tl.side}${isMob ? '' : '单'}</span></b>
          </div>
          <div class="ra-dh-right">
            ${step.kind !== 'summary' ? `<button type="button" class="ra-mini-btn${ST.peekFull ? ' is-on' : ''}" data-ra-dock="toggle-peek" title="临时切换全貌对照 (E)">${ST.peekFull ? `${ico('lock')} 遮蔽` : `${ico('eye')} 偷看`}</button>` : ''}
            ${(!isMob || step.kind === 'summary') ? `<button type="button" class="ra-mini-btn${ST.spotPickActive ? ' is-on' : ''}" data-ra-dock="pick-spot" title="点击图上任意K线补标漏单/忍手 (M)">+ 补标</button>` : ''}
            ${sizeToggleBtn}
            ${collapseBtnHtml}
            <button type="button" class="ra-ico-btn" data-ra-dock="close" title="退出复盘并恢复全貌 (Esc)">✕</button>
          </div>
        </div>
        <div class="ra-pos-strip">${posPillsHtml}${spotsTabHtml}</div>
        <div class="ra-step-strip">
          <div class="ra-step-chips">${stepsHtml}</div>
          <span class="ra-step-prog tnum">${ST.stepIdx + 1}/${tl.steps.length}</span>
        </div>
        <div class="ra-prog-track"><div class="ra-prog-fill ${isBlind ? 'is-blind' : 'is-full'}" style="width:${progPct}%"></div></div>
        ${mobSumTabsHtml}
        <div class="ra-dock-body">${mainBodyHtml}</div>
        ${!ST.spotDraft ? `
          <div class="ra-dock-foot-wrap">
            <div class="ra-dock-foot${isMobSummary ? ' is-mob-foot' : ''}">
              ${footBtnsHtml}
            </div>
            ${kbdHintHtml}
          </div>` : ''}
      </div>`;

    el.hidden = false;
    requestAnimationFrame(applyDockPosition);
  }

  function syncAuditAutoQuadAndDirty(tl, audit, opts = {}) {
    if (!tl || !audit) return;
    if (audit.importedToQBank) audit._qbankDirty = true;
    audit.updatedAt = Date.now();
    if (!audit._quadManual && !audit._classManual && (opts.forceAutoQuad || audit.completed || !audit.quadrant)) {
      const diag = Core()?.diagnoseAudit?.(tl, audit);
      if (diag?.recommendedClassId && typeof Core()?.applyTradeClassToAudit === 'function') {
        Core().applyTradeClassToAudit(audit, diag.recommendedClassId, { manual: false });
      } else if (diag?.recommendedQuadrant) {
        audit.quadrant = diag.recommendedQuadrant;
      }
    }
  }

  function advanceStep(delta) {
    clearAutoNextTimer();
    const tl = curTimeline();
    if (!tl) return;
    ST.viewMode = 'trade';
    ST.peekFull = false;
    ST.spotDraft = null;
    ST.mobSumTab = 0;
    if (delta > 0) {
      if (ST.stepIdx < tl.steps.length - 1) {
        ST.stepIdx++;
        if (tl.steps[ST.stepIdx]?.kind === 'summary') {
          const audit = ensureAuditFor(tl.posKey);
          audit.completed = true;
          if ((!audit.quadrant && !Core()?.resolveTradeClassId?.(audit, tl)) || (!audit._quadManual && !audit._classManual)) {
            const diag = Core().diagnoseAudit(tl, audit);
            if (diag.recommendedClassId && typeof Core().applyTradeClassToAudit === 'function') {
              Core().applyTradeClassToAudit(audit, diag.recommendedClassId, { manual: false });
            } else if (diag.recommendedQuadrant) {
              audit.quadrant = diag.recommendedQuadrant;
            }
          }
          schedulePersistAudit();
        }
      } else if (ST.posIdx < ST.timelines.length - 1) {
        ST.posIdx++;
        ST.stepIdx = 0;
      } else {
        const audit = ensureAuditFor(tl.posKey);
        audit.completed = true;
        schedulePersistAudit('✓ 本局复盘完成');
        closeAuditDock();
        return;
      }
    } else if (delta < 0) {
      if (ST.stepIdx > 0) {
        ST.stepIdx--;
      } else if (ST.posIdx > 0) {
        ST.posIdx--;
        const prevTl = curTimeline();
        ST.stepIdx = Math.max(0, (prevTl?.steps?.length || 1) - 1);
      }
    }
    syncChartToCurrentStep();
    renderDock();
  }

  async function promoteSpotToQBank(spot) {
    if (!spot || !ST.session) return false;
    try {
      if (!root.QBankUI && root.LazyFeatures?.ensure) await root.LazyFeatures.ensure('qbank');
      const barsBySym = curAdapter()?.getBarsBySym?.() || {};
      const bars = barsBySym[spot.sym] || Object.values(barsBySym)[0] || [];
      const qbPriority = (spot.qbPriority === 'core' || spot.qbPriority === 'mistake') ? spot.qbPriority : '';
      const sceneTags = Array.isArray(spot.sceneTags) ? [...spot.sceneTags] : [];
      const res = await root.QBankUI?.importMissedSpot?.(ST.session, spot, bars, { valueTier: qbPriority, sceneTags });
      if (res?.ok) {
        spot.importedToQBank = true;
        spot.importedCaseId = res.id || spotCaseIdOf(ST.session, spot);
        schedulePersistAudit();
        renderDock();
        root.showToast?.('✓ 已直入「🎯 决策题库 → 漏单/点位」', 'ok', 2200);
        return true;
      }
      root.showToast?.('⚠ 收入题库失败：' + (res?.error || '未知错误'), 'warn', 2400);
      return false;
    } catch (err) {
      root.showToast?.('⚠ 收入题库失败：' + (err?.message || err), 'warn', 2400);
      return false;
    }
  }

  async function saveSpotDraft(alsoQBank = false) {
    const d = ST.spotDraft;
    if (!d || !ST.session) return;
    if (!Array.isArray(ST.session.missedSpots)) ST.session.missedSpots = [];
    const qbPriority = (d.qbPriority === 'core' || d.qbPriority === 'mistake') ? d.qbPriority : '';
    const sceneTags = Array.isArray(d.sceneTags) ? [...d.sceneTags] : [];
    let spot = null;
    if (d.editId) {
      spot = ST.session.missedSpots.find(x => x.id === d.editId) || null;
      if (spot) {
        spot.kind = d.kind === 'good_skip' ? 'good_skip' : 'missed';
        spot.side = d.side === '空' ? '空' : '多';
        spot.note = String(d.note || '').trim();
        spot.qbPriority = qbPriority;
        spot.sceneTags = sceneTags;
        spot.updatedAt = Date.now();
      }
    }
    if (!spot) {
      spot = {
        id: `ms-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        sym: d.sym,
        tf: d.tf,
        ts: d.ts,
        price: d.price,
        kind: d.kind === 'good_skip' ? 'good_skip' : 'missed',
        side: d.side === '空' ? '空' : '多',
        note: String(d.note || '').trim(),
        qbPriority,
        sceneTags,
        createdAt: Date.now(),
      };
      ST.session.missedSpots.push(spot);
    }
    ST.spotDraft = null;
    ST.focusedSpotId = spot.id;
    ST.viewMode = 'spots';
    schedulePersistAudit(d.editId
      ? '✓ 已更新漏单/忍手标记'
      : (spot.kind === 'good_skip' ? '✓ 已记录「🛡 精彩忍手」点位' : '✓ 已记录「★ 踏空漏单」点位'));
    curAdapter()?.refreshVisuals?.({
      focusedPosKey: null,
      focusedSpotId: spot.id,
      activeStepKey: null,
      visibleEndSec: null,
    });
    renderDock();

    if (alsoQBank) {
      await promoteSpotToQBank(spot);
    }
  }

  function deleteSpotById(spotId) {
    if (!ST.session || !Array.isArray(ST.session.missedSpots)) return;
    const idx = ST.session.missedSpots.findIndex(x => x.id === spotId);
    if (idx < 0) return;
    const removed = ST.session.missedSpots[idx];
    ST.session.missedSpots.splice(idx, 1);
    ST.session.deletedSpotIds = { ...(ST.session.deletedSpotIds || {}), [spotId]: Date.now() };
    if (ST.focusedSpotId === spotId) ST.focusedSpotId = null;
    if (ST.deletingSpotId === spotId) ST.deletingSpotId = null;
    // 若该漏单/忍手已收入决策题库，同步清理对应题库档案与题目（并写墓碑防止云端回流）
    if (removed && (removed.importedToQBank || removed.importedCaseId)) {
      const caseId = removed.importedCaseId || spotCaseIdOf(ST.session, removed);
      if (caseId) {
        const cleanFn = () => root.QBankUI?.removeCaseById?.(caseId).catch?.(() => {});
        if (typeof root.QBankUI?.removeCaseById === 'function') cleanFn();
        else root.LazyFeatures?.ensure?.('qbank').then(cleanFn).catch(() => {});
      }
    }
    schedulePersistAudit('✓ 已删除该条漏单/忍手标记');
    curAdapter()?.refreshVisuals?.({
      focusedPosKey: null,
      focusedSpotId: ST.focusedSpotId,
      activeStepKey: null,
      visibleEndSec: null,
    });
    renderDock();
  }

  async function approveCurrentToQBank(opts = {}) {
    const tl = curTimeline();
    if (!tl || !ST.session) return;
    const audit = ensureAuditFor(tl.posKey);
    const diag = Core().diagnoseAudit(tl, audit);
    const qbPriority = (audit.qbPriority === 'core' || audit.qbPriority === 'mistake') ? audit.qbPriority : '';
    const sceneTags = Array.isArray(audit.sceneTags) ? [...audit.sceneTags] : [];
    try {
      if (!root.QBankUI && root.LazyFeatures?.ensure) await root.LazyFeatures.ensure('qbank');
      if (typeof root.QBankUI?.approveFromAudit === 'function') {
        const barsBySym = curAdapter()?.getBarsBySym?.() || {};
        const bars = barsBySym[tl.sym] || barsBySym[tl.rawSym] || Object.values(barsBySym)[0] || [];
        const res = await root.QBankUI.approveFromAudit(ST.session, tl, audit, diag, bars, { valueTier: qbPriority, sceneTags });
        if (res?.ok) {
          audit.importedToQBank = true;
          audit.importedCaseId = res.id || null;
          delete audit._qbankDirty;
          schedulePersistAudit();
          renderDock();
          root.showToast?.(opts.isResync
            ? `✓ 已同步最新改动至决策题库（共 ${res.qCount || 1} 道题）`
            : `✓ 已直入「🎯 决策题库」（生成 ${res.qCount || 1} 道决策题）`, 'ok', 2400);
          return;
        }
      }
      root.showToast?.('⚠ 决策题库尚未就绪，请稍后重试', 'warn', 2200);
    } catch (err) {
      root.showToast?.('⚠ 收入题库失败：' + (err?.message || err), 'warn', 2400);
    }
  }

  function openQBankStudio(opts = {}) {
    const run = () => root.QBankUI?.openStudio?.(opts);
    if (typeof root.QBankUI?.openStudio === 'function') run();
    else root.LazyFeatures?.ensure?.('qbank').then(run).catch(() => {});
  }

  function openInlineRetag() {
    const tl = curTimeline();
    if (!tl || !ST.session) return;
    if (typeof root.PostTradeTagCard?.openForPosition !== 'function') {
      root.showToast?.('⚠ 标签模块尚未就绪', 'warn', 1800);
      return;
    }
    const snap = root.TagStore?.collectSnapshot?.({ includeAborted: true });
    const hit = snap?.allPositions?.find(p => String(p.sessionId) === String(ST.session.id) && p.posKey === tl.posKey);
    const summary = hit || {
      uid: `ra:${ST.session.id}:${tl.posKey}`,
      posKey: tl.posKey,
      recKeys: [],
      tradeIds: [],
      sessionId: ST.session.id,
      source: ST.session.mode === 'crypto_intraday' ? 'crypto' : 'trainer',
      sym: tl.sym,
      symbol: tl.rawSym,
      tf: tl.tf,
      pid: tl.pid,
      side: tl.side,
      adds: tl.adds,
      closed: true,
      entryTs: tl.entryTs,
      exitTs: tl.exitTs,
      entryAvg: tl.avgEntry,
      exitAvg: tl.exitPrice,
      pnlU: tl.pnlU,
      r0: tl.r0,
      rFinal: tl.rFinal,
      maxR: tl.mfeR,
      initialStop: tl.initialStop,
      exitReason: tl.exitLegs[tl.exitLegs.length - 1]?.reason || '',
      entryTags: tl.entryTags.slice(),
      exitTags: tl.exitTags.slice(),
      reviewNote: tl.reviewNote,
    };
    root.PostTradeTagCard.openForPosition(summary, {
      expandEntry: true,
      badgeText: '开平仓补标',
      onSaved: ({ entryTags, exitTags, reviewNote }) => {
        tl.entryTags = Array.isArray(entryTags) ? entryTags.slice() : tl.entryTags;
        tl.exitTags = Array.isArray(exitTags) ? exitTags.slice() : tl.exitTags;
        tl.reviewNote = String(reviewNote || '');
        const audit = ensureAuditFor(tl.posKey);
        if (audit.importedToQBank) {
          audit._qbankDirty = true;
          audit.updatedAt = Date.now();
          schedulePersistAudit();
        }
        if (ST.open) renderDock();
      },
    });
  }

  function toggleWideMode() {
    if (isMobile()) return;
    const isCurrentlyWide = effectiveDockWidth() >= WIDE_W - 20;
    ST.wideMode = !isCurrentlyWide;
    ST.dockWidth = ST.wideMode ? WIDE_W : DEFAULT_W;
    saveSize(ST.dockWidth, ST.wideMode);
    renderDock();
  }

  function onDockClick(e) {
    const posBtn = e.target.closest('[data-ra-pos]');
    if (posBtn) {
      const idx = Number(posBtn.dataset.raPos);
      if (Number.isInteger(idx) && idx >= 0 && idx < ST.timelines.length) {
        clearAutoNextTimer();
        ST.viewMode = 'trade';
        ST.focusedSpotId = null;
        ST.deletingSpotId = null;
        ST.posIdx = idx;
        ST.stepIdx = 0;
        ST.mobSumTab = 0;
        ST.peekFull = false;
        ST.spotDraft = null;
        syncChartToCurrentStep();
        renderDock();
      }
      return;
    }

    const stepBtn = e.target.closest('[data-ra-step]');
    if (stepBtn) {
      const idx = Number(stepBtn.dataset.raStep);
      const tl = curTimeline();
      if (tl && Number.isInteger(idx) && idx >= 0 && idx < tl.steps.length) {
        clearAutoNextTimer();
        ST.viewMode = 'trade';
        ST.stepIdx = idx;
        ST.mobSumTab = 0;
        ST.peekFull = false;
        ST.spotDraft = null;
        syncChartToCurrentStep();
        renderDock();
      }
      return;
    }

    const sumTabBtn = e.target.closest('[data-ra-sumtab]');
    if (sumTabBtn) {
      const idx = Number(sumTabBtn.dataset.raSumtab);
      if (Number.isInteger(idx) && idx >= 0 && idx <= 1) {
        ST.mobSumTab = idx;
        renderDock();
        ST.rootEl?.querySelector('.ra-dock-body')?.scrollTo?.(0, 0);
      }
      return;
    }

    const spotTabBtn = e.target.closest('[data-ra-spottab]');
    if (spotTabBtn) {
      const idx = Number(spotTabBtn.dataset.raSpottab);
      if (Number.isInteger(idx) && idx >= 0 && idx <= 2) {
        ST.mobSpotTab = idx;
        renderDock();
        ST.rootEl?.querySelector('.ra-dock-body')?.scrollTo?.(0, 0);
      }
      return;
    }

    const sfBtn = e.target.closest('[data-ra-spot-filter]');
    if (sfBtn) {
      ST.spotFilter = sfBtn.dataset.raSpotFilter || 'all';
      renderDock();
      return;
    }

    const spActBtn = e.target.closest('[data-ra-spot-act]');
    if (spActBtn) {
      const act = spActBtn.dataset.raSpotAct;
      const sid = spActBtn.dataset.id;
      const sp = (ST.session?.missedSpots || []).find(x => x.id === sid);
      if (act === 'focus' && sp) {
        ST.focusedSpotId = sp.id;
        ST.deletingSpotId = null;
        syncChartToCurrentStep();
        renderDock();
      } else if (act === 'edit' && sp) {
        ST.focusedSpotId = sp.id;
        ST.deletingSpotId = null;
        ST.mobSpotTab = 0;
        ST.spotDraft = {
          editId: sp.id,
          sym: sp.sym || ST.session?.sym || 'BTC',
          tf: sp.tf || ST.session?.tf || '1H',
          ts: sp.ts,
          price: sp.price,
          kind: sp.kind === 'good_skip' ? 'good_skip' : 'missed',
          side: sp.side === '空' ? '空' : '多',
          qbPriority: sp.qbPriority || '',
          sceneTags: Array.isArray(sp.sceneTags) ? [...sp.sceneTags] : [],
          note: sp.note || '',
          importedToQBank: !!sp.importedToQBank,
          importedCaseId: sp.importedCaseId || null,
        };
        syncChartToCurrentStep();
        renderDock();
      } else if (act === 'to-qb' && sp) {
        promoteSpotToQBank(sp);
      } else if (act === 'open-qb') {
        openQBankStudio({ tab: 'train', source: 'spot' });
      } else if (act === 'del-ask') {
        ST.deletingSpotId = sid;
        renderDock();
      } else if (act === 'del-cancel') {
        ST.deletingSpotId = null;
        renderDock();
      } else if (act === 'del-confirm') {
        deleteSpotById(sid);
      }
      return;
    }

    const vBtn = e.target.closest('[data-ra-verdict]');
    if (vBtn) {
      const tl = curTimeline();
      const step = curStep();
      if (!tl || !step) return;
      const audit = ensureAuditFor(tl.posKey);
      const cur = getStepAuditRecord(audit, step);
      const nextV = vBtn.dataset.raVerdict;
      const nextReasons = cur?.verdict === nextV ? (cur.reasons || []) : [];
      setStepAuditRecord(audit, step, { verdict: nextV, reasons: nextReasons });
      syncAuditAutoQuadAndDirty(tl, audit);
      schedulePersistAudit();
      renderDock();
      const vInfo = Core()?.verdictInfo?.(step.verdictKind, nextV);
      if (ST.autoNext && step.kind !== 'summary') scheduleAutoNext(vInfo?.status || 'ok');
      return;
    }

    const rBtn = e.target.closest('[data-ra-reason]');
    if (rBtn) {
      clearAutoNextTimer();
      const tl = curTimeline();
      const step = curStep();
      if (!tl || !step) return;
      const audit = ensureAuditFor(tl.posKey);
      const cur = getStepAuditRecord(audit, step) || { verdict: '', reasons: [], note: '' };
      const list = Array.isArray(cur.reasons) ? [...cur.reasons] : [];
      const val = rBtn.dataset.raReason;
      const i = list.indexOf(val);
      if (i >= 0) list.splice(i, 1);
      else list.push(val);
      setStepAuditRecord(audit, step, { reasons: list });
      syncAuditAutoQuadAndDirty(tl, audit);
      schedulePersistAudit();
      renderDock();
      return;
    }

    const tcBtn = e.target.closest('[data-ra-tclass]');
    if (tcBtn) {
      const tl = curTimeline();
      if (!tl) return;
      const audit = ensureAuditFor(tl.posKey);
      const picked = tcBtn.dataset.raTclass || '';
      const curCls = typeof Core()?.resolveTradeClassId === 'function' ? Core().resolveTradeClassId(audit, tl) : '';
      const nextCls = curCls === picked ? '' : picked;
      if (typeof Core()?.applyTradeClassToAudit === 'function') {
        Core().applyTradeClassToAudit(audit, nextCls, { manual: true });
      }
      audit.completed = true;
      if (audit.importedToQBank) audit._qbankDirty = true;
      audit.updatedAt = Date.now();
      schedulePersistAudit();
      renderDock();
      return;
    }

    const qBtn = e.target.closest('[data-ra-quad]');
    if (qBtn) {
      const tl = curTimeline();
      if (!tl) return;
      const audit = ensureAuditFor(tl.posKey);
      const picked = qBtn.dataset.raQuad;
      audit.quadrant = audit.quadrant === picked ? '' : picked;
      audit._quadManual = !!audit.quadrant;
      audit.completed = true;
      if (audit.importedToQBank) audit._qbankDirty = true;
      audit.updatedAt = Date.now();
      schedulePersistAudit();
      renderDock();
      return;
    }

    const qbPriBtn = e.target.closest('[data-ra-qb-pri]');
    if (qbPriBtn) {
      const tl = curTimeline();
      if (!tl) return;
      const audit = ensureAuditFor(tl.posKey);
      const val = qbPriBtn.dataset.raQbPri || '';
      audit.qbPriority = audit.qbPriority === val ? '' : val;
      if (audit.importedToQBank) audit._qbankDirty = true;
      audit.updatedAt = Date.now();
      schedulePersistAudit();
      renderDock();
      return;
    }

    const qbSceneBtn = e.target.closest('[data-ra-qb-scene]');
    if (qbSceneBtn) {
      const tl = curTimeline();
      if (!tl) return;
      const audit = ensureAuditFor(tl.posKey);
      const scId = qbSceneBtn.dataset.raQbScene || '';
      const arr = Array.isArray(audit.sceneTags) ? [...audit.sceneTags] : [];
      const i = arr.indexOf(scId);
      if (i >= 0) arr.splice(i, 1);
      else arr.push(scId);
      audit.sceneTags = arr;
      if (audit.importedToQBank) audit._qbankDirty = true;
      audit.updatedAt = Date.now();
      schedulePersistAudit();
      renderDock();
      return;
    }

    const spPriBtn = e.target.closest('[data-ra-spot-pri]');
    if (spPriBtn && ST.spotDraft) {
      const val = spPriBtn.dataset.raSpotPri || '';
      ST.spotDraft.qbPriority = ST.spotDraft.qbPriority === val ? '' : val;
      renderDock();
      return;
    }

    const spSceneBtn = e.target.closest('[data-ra-spot-scene]');
    if (spSceneBtn && ST.spotDraft) {
      const scId = spSceneBtn.dataset.raSpotScene || '';
      const arr = Array.isArray(ST.spotDraft.sceneTags) ? [...ST.spotDraft.sceneTags] : [];
      const i = arr.indexOf(scId);
      if (i >= 0) arr.splice(i, 1);
      else arr.push(scId);
      ST.spotDraft.sceneTags = arr;
      renderDock();
      return;
    }

    const actBtn = e.target.closest('[data-ra-dock]');
    if (!actBtn) return;
    const act = actBtn.dataset.raDock;
    if (act === 'close') closeAuditDock();
    else if (act === 'collapse') { clearAutoNextTimer(); ST.collapsed = true; renderDock(); }
    else if (act === 'expand') { ST.collapsed = false; renderDock(); }
    else if (act === 'toggle-wide') toggleWideMode();
    else if (act === 'toggle-mob-exp') { ST.mobExpanded = !ST.mobExpanded; renderDock(); }
    else if (act === 'sum-prev') {
      ST.mobSumTab = Math.max(0, (Number(ST.mobSumTab) || 0) - 1);
      renderDock();
      ST.rootEl?.querySelector('.ra-dock-body')?.scrollTo?.(0, 0);
    } else if (act === 'sum-next') {
      ST.mobSumTab = Math.min(1, (Number(ST.mobSumTab) || 0) + 1);
      renderDock();
      ST.rootEl?.querySelector('.ra-dock-body')?.scrollTo?.(0, 0);
    } else if (act === 'spot-prev') {
      ST.mobSpotTab = Math.max(0, (Number(ST.mobSpotTab) || 0) - 1);
      renderDock();
      ST.rootEl?.querySelector('.ra-dock-body')?.scrollTo?.(0, 0);
    } else if (act === 'spot-next') {
      ST.mobSpotTab = Math.min(2, (Number(ST.mobSpotTab) || 0) + 1);
      renderDock();
      ST.rootEl?.querySelector('.ra-dock-body')?.scrollTo?.(0, 0);
    } else if (act === 'toggle-autonext') {
      clearAutoNextTimer();
      ST.autoNext = !ST.autoNext;
      saveAutoNext(ST.autoNext);
      renderDock();
      root.showToast?.(ST.autoNext ? '已开启自动步进' : '已关闭自动步进', 'info', 1300);
    } else if (act === 'tab-spots') {
      clearAutoNextTimer();
      ST.viewMode = 'spots';
      ST.spotDraft = null;
      ST.deletingSpotId = null;
      ST.peekFull = true;
      syncChartToCurrentStep();
      renderDock();
    } else if (act === 'prev') advanceStep(-1);
    else if (act === 'next') advanceStep(1);
    else if (act === 'toggle-peek') {
      clearAutoNextTimer();
      ST.peekFull = !ST.peekFull;
      syncChartToCurrentStep();
      renderDock();
    } else if (act === 'toggle-orig-tags') {
      ST.hideOrigTags = !ST.hideOrigTags;
      renderDock();
    } else if (act === 'pick-spot') {
      clearAutoNextTimer();
      if (ST.spotPickActive) cancelSpotPick();
      else startSpotPick();
    } else if (act === 'spot-cancel') {
      ST.spotDraft = null;
      ST.mobSpotTab = 0;
      renderDock();
    } else if (act === 'spot-kind' && ST.spotDraft) {
      ST.spotDraft.kind = actBtn.dataset.val === 'good_skip' ? 'good_skip' : 'missed';
      renderDock();
    } else if (act === 'spot-side' && ST.spotDraft) {
      ST.spotDraft.side = actBtn.dataset.val === '空' ? '空' : '多';
      renderDock();
    } else if (act === 'spot-save') {
      saveSpotDraft(false);
    } else if (act === 'spot-save-qbank') {
      saveSpotDraft(true);
    } else if (act === 'to-qbank') {
      approveCurrentToQBank();
    } else if (act === 'sync-qbank') {
      approveCurrentToQBank({ isResync: true });
    } else if (act === 'open-qbank') {
      openQBankStudio({ tab: 'train' });
    } else if (act === 'open-qbank-spots') {
      openQBankStudio({ tab: 'train', source: 'spot' });
    } else if (act === 'retag-trade') {
      openInlineRetag();
    }
  }

  function onDockInput(e) {
    const t = e.target;
    if (t.classList.contains('ra-step-note')) {
      const tl = curTimeline();
      const step = curStep();
      if (!tl || !step) return;
      const audit = ensureAuditFor(tl.posKey);
      setStepAuditRecord(audit, step, { note: t.value });
      if (audit.importedToQBank && !audit._qbankDirty) {
        audit._qbankDirty = true;
        audit.updatedAt = Date.now();
      }
      schedulePersistAudit();
    } else if (t.classList.contains('ra-lesson-inp')) {
      const tl = curTimeline();
      if (!tl) return;
      const audit = ensureAuditFor(tl.posKey);
      audit.lesson = t.value;
      if (audit.importedToQBank && !audit._qbankDirty) {
        audit._qbankDirty = true;
        const btn = ST.rootEl?.querySelector('[data-ra-dock="open-qbank"]');
        if (btn) {
          btn.dataset.raDock = 'sync-qbank';
          btn.classList.remove('is-done');
          btn.textContent = '↻ 同步题库';
          btn.title = '把最新教训同步回决策题库';
        }
      }
      audit.updatedAt = Date.now();
      schedulePersistAudit();
    } else if (t.classList.contains('ra-spot-note') && ST.spotDraft) {
      ST.spotDraft.note = t.value;
    }
  }

  function onDockDblClick(e) {
    if (isMobile()) return;
    if (e.target.closest('[data-ra-drag]') && !e.target.closest('button')) {
      ST.pos = null;
      ST.dockWidth = null;
      ST.wideMode = false;
      savePos(null);
      saveSize(null, false);
      renderDock();
    }
  }

  function onDockPointerDown(e) {
    if (isMobile() || e.button !== 0) return;
    const el = ST.rootEl;
    if (!el) return;

    // 1) 左边缘拖拽自由缩放宽度（右边界锚定不动）
    const resizer = e.target.closest('[data-ra-resize]');
    if (resizer) {
      e.preventDefault();
      const startX = e.clientX;
      const rect0 = el.getBoundingClientRect();
      const rightEdge = rect0.right;
      try { resizer.setPointerCapture(e.pointerId); } catch {}
      ST.resizing = true;
      el.classList.add('is-dragging');
      const onMove = ev => {
        const dx = startX - ev.clientX;
        const maxAvail = Math.max(MIN_W, Math.min(MAX_W, window.innerWidth - 32));
        const nextW = Math.max(MIN_W, Math.min(maxAvail, Math.round(rect0.width + dx)));
        ST.dockWidth = nextW;
        ST.wideMode = nextW >= WIDE_W - 20;
        ST.pos = { left: Math.max(8, rightEdge - nextW), top: rect0.top };
        applyDockPosition();
      };
      const onUp = ev => {
        ST.resizing = false;
        el.classList.remove('is-dragging');
        try { resizer.releasePointerCapture(ev.pointerId); } catch {}
        resizer.removeEventListener('pointermove', onMove);
        resizer.removeEventListener('pointerup', onUp);
        resizer.removeEventListener('pointercancel', onUp);
        const curRect = el.getBoundingClientRect();
        ST.pos = { left: curRect.left, top: curRect.top };
        savePos(ST.pos);
        saveSize(ST.dockWidth, ST.wideMode);
      };
      resizer.addEventListener('pointermove', onMove);
      resizer.addEventListener('pointerup', onUp);
      resizer.addEventListener('pointercancel', onUp);
      return;
    }

    // 2) 顶栏拖拽移动位置
    const handle = e.target.closest('[data-ra-drag]');
    if (!handle || e.target.closest('button, input, select')) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const rect0 = el.getBoundingClientRect();
    let moved = false;
    try { handle.setPointerCapture(e.pointerId); } catch {}
    ST.dragging = true;
    el.classList.add('is-dragging');

    const onMove = ev => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      ST.pos = { left: rect0.left + dx, top: rect0.top + dy };
      applyDockPosition();
    };
    const onUp = ev => {
      ST.dragging = false;
      el.classList.remove('is-dragging');
      try { handle.releasePointerCapture(ev.pointerId); } catch {}
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      if (moved) {
        const curRect = el.getBoundingClientRect();
        ST.pos = { left: curRect.left, top: curRect.top };
        savePos(ST.pos);
      }
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }

  function onKeyDown(e) {
    if (!ST.open && !ST.spotPickActive) return;
    if (ST.spotPickActive && e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      cancelSpotPick();
      return;
    }
    if (!ST.open) return;
    if (root.uiDialog?.isOpen?.() || root.isTagStudioOpen?.() || root.isPostTradeTagOpen?.()
      || root.isEquityCurveModalOpen?.() || root.isCoverageAtlasOpen?.()
      || root.isReviewCalendarOpen?.() || root.MirrorDrawer?.isOpen?.()
      || root.isLogicStudioOpen?.() || root.isKbdModalOpen?.()
      || root.isSymPaletteOpen?.()
      || (document.getElementById('qbankStudioRoot') && !document.getElementById('qbankStudioRoot').hidden)
      || !!document.getElementById('qbankModalBackdrop')) return;
    if (ST.collapsed) {
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tg = document.activeElement?.tagName;
        if (tg !== 'INPUT' && tg !== 'TEXTAREA' && tg !== 'SELECT') {
          e.preventDefault();
          e.stopImmediatePropagation();
          ST.collapsed = false;
          renderDock();
        }
      }
      return;
    }
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      if (e.key === 'Escape') document.activeElement.blur?.();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const k = e.key;
    if (k === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (ST.spotDraft) { ST.spotDraft = null; renderDock(); }
      else closeAuditDock();
      return;
    }
    if (k === 'm' || k === 'M') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (ST.spotPickActive) cancelSpotPick();
      else startSpotPick();
      return;
    }
    if ((k === 'w' || k === 'W') && !isMobile()) {
      e.preventDefault(); e.stopImmediatePropagation();
      toggleWideMode();
      return;
    }
    if (ST.viewMode === 'spots' || ST.spotDraft) return;

    const tl = curTimeline();
    const step = curStep();
    if (!tl || !step) return;

    if (k === 'ArrowRight' || k === ' ' || k === 'Enter') {
      e.preventDefault(); e.stopImmediatePropagation();
      advanceStep(1);
    } else if (k === 'ArrowLeft') {
      e.preventDefault(); e.stopImmediatePropagation();
      advanceStep(-1);
    } else if (k === 'Tab') {
      if (ST.timelines.length > 1) {
        e.preventDefault(); e.stopImmediatePropagation();
        clearAutoNextTimer();
        ST.posIdx = (ST.posIdx + (e.shiftKey ? ST.timelines.length - 1 : 1)) % ST.timelines.length;
        ST.stepIdx = 0;
        ST.peekFull = false;
        syncChartToCurrentStep();
        renderDock();
      }
    } else if ((k === 'e' || k === 'E') && step.kind !== 'summary') {
      e.preventDefault(); e.stopImmediatePropagation();
      clearAutoNextTimer();
      ST.peekFull = !ST.peekFull;
      syncChartToCurrentStep();
      renderDock();
    } else if (step.kind !== 'summary' && ['1', '2', '3', '4', '5'].includes(k)) {
      const vList = Core()?.VERDICT_DEFS?.[step.verdictKind] || [];
      const hit = vList.find(v => v.key === k);
      if (hit) {
        e.preventDefault(); e.stopImmediatePropagation();
        const audit = ensureAuditFor(tl.posKey);
        const cur = getStepAuditRecord(audit, step);
        const nextReasons = cur?.verdict === hit.id ? (cur.reasons || []) : [];
        setStepAuditRecord(audit, step, { verdict: hit.id, reasons: nextReasons });
        syncAuditAutoQuadAndDirty(tl, audit);
        schedulePersistAudit();
        renderDock();
        if (ST.autoNext) scheduleAutoNext(hit.status || 'ok');
      }
    }
  }

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('resize', () => {
    if (!ST.open) return;
    const mob = isMobile();
    if (mob !== ST.lastIsMob) {
      ST.lastIsMob = mob;
      renderDock();
    } else {
      applyDockPosition();
    }
  });

  function registerAdapter(key, adapter) {
    if (!key || !adapter) return;
    adapters[key] = adapter;
  }

  function openAuditDock(adapterKey, opts = {}) {
    const ad = adapters[adapterKey];
    const c = Core();
    if (!ad || !c) return false;
    const session = opts.session || ad.getSession?.();
    if (!session) {
      root.showToast?.('当前无可复盘的局记录', 'info', 1800);
      return false;
    }
    const barsBySym = ad.getBarsBySym?.() || null;
    const timelines = c.buildPositionTimelines(session, barsBySym, { tfSec: opts.tfSec });
    const sz = loadSavedSize();

    clearAutoNextTimer();
    ST.adapterKey = adapterKey;
    ST.session = session;
    ST.timelines = timelines;
    ST.collapsed = false;
    ST.peekFull = !!opts.startFull || !!opts.openSpots;
    ST.spotDraft = null;
    ST.spotPickActive = false;
    ST.deletingSpotId = null;
    ST.focusedSpotId = opts.spotId || null;
    ST.viewMode = (opts.openSpots || !timelines.length) ? 'spots' : 'trade';
    ST.mobSumTab = 0;
    ST.mobSpotTab = 0;
    ST.lastIsMob = isMobile();
    ST.pos = loadSavedPos();
    ST.dockWidth = sz.width;
    ST.wideMode = sz.wideMode;

    let targetPosIdx = 0;
    if (opts.posKey) {
      const hitIdx = timelines.findIndex(t => t.posKey === opts.posKey);
      if (hitIdx >= 0) targetPosIdx = hitIdx;
    } else if (timelines.length) {
      // 默认自动定位到第一笔尚未完成重审的持仓
      const firstTodo = timelines.findIndex(t => !session.tradeAudits?.[t.posKey]?.completed);
      if (firstTodo >= 0) targetPosIdx = firstTodo;
    }
    ST.posIdx = targetPosIdx;
    let targetStepIdx = 0;
    if (opts.stepKey && timelines[targetPosIdx]) {
      const si = timelines[targetPosIdx].steps.findIndex(s => s.stepKey === opts.stepKey);
      if (si >= 0) targetStepIdx = si;
    }
    ST.stepIdx = targetStepIdx;
    ST.open = true;
    root.PosManager?.toggle?.(false);
    if (root.isPostTradeTagOpen?.()) root.PostTradeTagCard?.close?.(false);

    ensureRoot();
    syncChartToCurrentStep();
    renderDock();

    if (opts.startSpotPick) {
      startSpotPick();
    }
    return true;
  }

  function closeAuditDock() {
    if (!ST.open && !ST.spotPickActive) return;
    clearAutoNextTimer();
    const ad = curAdapter();
    cancelSpotPick();
    ST.open = false;
    ST.collapsed = false;
    ST.peekFull = false;
    ST.spotDraft = null;
    ST.mobSumTab = 0;
    ST.mobSpotTab = 0;
    ST.focusedSpotId = null;
    ST.deletingSpotId = null;
    ST.viewMode = 'trade';
    syncBodyAuditClass();
    if (ST.rootEl) ST.rootEl.hidden = true;
    ad?.restoreFullReveal?.(null, { keepRange: false });
    ad?.refreshVisuals?.({ focusedPosKey: null, focusedSpotId: null, activeStepKey: null, visibleEndSec: null });
  }

  function getVisualState(adapterKey) {
    if (!ST.open || ST.adapterKey !== adapterKey) {
      return { focusedPosKey: null, focusedSpotId: null, activeStepKey: null, visibleEndSec: null };
    }
    if (ST.viewMode === 'spots' || ST.spotDraft) {
      return {
        focusedPosKey: null,
        focusedSpotId: ST.focusedSpotId || null,
        activeStepKey: null,
        visibleEndSec: null,
      };
    }
    const tl = curTimeline();
    const step = curStep();
    if (!tl || !step) return { focusedPosKey: null, focusedSpotId: null, activeStepKey: null, visibleEndSec: null };
    const isFull = step.kind === 'summary' || ST.peekFull;
    return {
      focusedPosKey: tl.posKey,
      focusedSpotId: null,
      activeStepKey: step.kind === 'summary' ? null : step.stepKey,
      visibleEndSec: isFull ? null : (Number.isFinite(step.clockEndSec) ? step.clockEndSec : step.ts),
    };
  }

  root.ReviewAuditUI = {
    registerAdapter,
    mountDrillEvalBar,
    refreshCatalog,
    openAuditDock,
    closeAuditDock,
    startSpotPick,
    cancelSpotPick,
    getVisualState,
    isOpen: () => ST.open,
    isExpanded: () => !!(ST.open && !ST.collapsed),
    isActiveFor: key => ST.open && ST.adapterKey === key,
    renderValueBadgeHtml,
    renderDrillTagsHtml,
    renderAuditProgressBadgeHtml,
    renderRepeatCompareHtml,
    renderAuditProfileHtml,
  };
  root.isReviewAuditOpen = () => ST.open;
  root.isReviewAuditExpanded = () => !!(ST.open && !ST.collapsed);
})(typeof window !== 'undefined' ? window : globalThis);
