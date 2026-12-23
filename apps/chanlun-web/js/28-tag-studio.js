// js/28-tag-studio.js — 宽屏「标签管理与统计工作台」（按需懒加载 feat-tags.bundle.js）
//   · Tab 1: 统计与单子（按标签聚合指标、多标签交集筛选、在仓持仓、历史逐腿明细、图表定位、一键补标）
//   · Tab 2: 标签管理（开仓前/平仓后自定义增删改、排序、改名级联历史、删除保留/清除、恢复默认、导入导出）
(function (root) {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const Core = () => root.TagCore;
  const Store = () => root.TagStore;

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
  const fmtNum = (v, d = 2, suffix = '') => {
    const n = Number(v);
    return Number.isFinite(n) ? `${n.toFixed(d)}${suffix}` : '—';
  };
  const fmtPct = (v, d = 1) => (Number.isFinite(Number(v)) ? `${Number(v).toFixed(d)}%` : '—');
  const isBlindNow = () => typeof trLocked === 'function' && trLocked();

  const ST = {
    open: false,
    overPtag: false,
    tab: 'stats',           // 'stats' | 'manage'
    managePhase: 'exit',    // 'entry' | 'exit'
    filters: {
      phase: 'all',         // 'all' | 'entry' | 'exit'
      source: 'all',        // 'all' | 'trainer' | 'replay'
      sym: '',
      side: '',
      query: '',
    },
    sortBy: 'count',
    granularity: 'position', // 'position' | 'exit'
    expandMa: false,
    includeAborted: false,
    onlyUsed: false,
    selectedKeys: [],       // ['entry:均线突破', 'exit:利润回吐']
    untaggedMode: null,     // 'exit' | 'entry' | null
    expandedUids: new Set(),
    detailLimit: 60,
    // 管理页表单状态
    createDraft: { label: '', group: '止盈止损', newGroup: '', tone: 'amber', desc: '', error: '' },
    editingId: null,
    editDraft: null,
    deletingId: null,
    deleteRemoveHistory: false,
    armedPurgeKey: null,
    rootEl: null,
    _cachedPositions: new Map(),
  };

  function defaultGroupFor(phase) {
    return phase === 'exit' ? '止盈止损' : '自定义';
  }
  function defaultToneFor(phase) {
    return phase === 'exit' ? 'amber' : 'blue';
  }

  function resetCreateDraft(phase) {
    ST.createDraft = {
      label: '',
      group: defaultGroupFor(phase),
      newGroup: '',
      tone: defaultToneFor(phase),
      desc: '',
      error: '',
    };
  }

  function ensureRoot() {
    if (ST.rootEl) return ST.rootEl;
    ST.rootEl = document.getElementById('tagStudioRoot');
    if (!ST.rootEl) {
      ST.rootEl = document.createElement('div');
      ST.rootEl.id = 'tagStudioRoot';
      ST.rootEl.hidden = true;
      document.body.appendChild(ST.rootEl);
    }
    ST.rootEl.addEventListener('pointerdown', e => {
      if (e.target === ST.rootEl) closeTagStudio();
    });
    ST.rootEl.addEventListener('click', onClick);
    ST.rootEl.addEventListener('change', onChange);
    ST.rootEl.addEventListener('input', onInput);
    ST.rootEl.addEventListener('keydown', onKeydown);
    return ST.rootEl;
  }

  function openTagStudio(opts = {}) {
    if (opts && typeof opts === 'object') {
      if (opts.tab === 'manage' || opts.tab === 'stats') ST.tab = opts.tab;
      if (opts.phase === 'entry' || opts.phase === 'exit' || opts.phase === 'all') {
        if (ST.tab === 'manage' && opts.phase !== 'all') {
          ST.managePhase = opts.phase;
          resetCreateDraft(opts.phase);
        } else {
          ST.filters.phase = opts.phase;
        }
      }
      if (opts.source === 'trainer' || opts.source === 'replay' || opts.source === 'all') {
        ST.filters.source = opts.source;
      }
      if (opts.untaggedMode === 'exit' || opts.untaggedMode === 'entry') {
        ST.untaggedMode = opts.untaggedMode;
        ST.selectedKeys = [];
      } else if (opts.untaggedMode === null) {
        ST.untaggedMode = null;
      }
      if (opts.tagKey) {
        ST.untaggedMode = null;
        ST.selectedKeys = [String(opts.tagKey)];
      }
    }
    ST.overPtag = !!window.isPostTradeTagOpen?.();
    ST.overCd = !!window.isCryptoDrillOpen?.();
    const qbsEl = document.getElementById('qbankStudioRoot');
    ST.overQbs = !!(qbsEl && !qbsEl.hidden);
    const wasOpen = ST.open;
    ST.open = true;
    const el = ensureRoot();
    el.classList.toggle('is-over-ptag', ST.overPtag);
    el.classList.toggle('is-over-cd', ST.overCd);
    el.classList.toggle('is-over-qbs', ST.overQbs);
    renderFull();
    document.getElementById('tagStudioBtn')?.classList.add('open');
    if (!wasOpen && window.uiMotion?.openOverlay) {
      window.uiMotion.openOverlay(el);
    } else {
      el.hidden = false;
      el.classList.remove('is-closing');
      el.classList.add('is-open');
    }
    if (document.activeElement && !el.contains(document.activeElement)) {
      document.activeElement.blur?.();
    }
  }

  function closeTagStudio() {
    ST.open = false;
    ST.overPtag = false;
    ST.overCd = false;
    ST.overQbs = false;
    ST.editingId = null;
    ST.editDraft = null;
    ST.deletingId = null;
    ST.armedPurgeKey = null;
    document.getElementById('tagStudioBtn')?.classList.remove('open');
    if (ST.rootEl) {
      ST.rootEl.classList.remove('is-over-ptag', 'is-over-cd', 'is-over-qbs');
      if (window.uiMotion?.closeOverlay) window.uiMotion.closeOverlay(ST.rootEl, { duration: 150 });
      else ST.rootEl.hidden = true;
    }
  }

  function toggleTagStudio() {
    if (ST.open) closeTagStudio();
    else openTagStudio({ tab: ST.tab || 'stats' });
  }

  function buildEquitySvg(curve, w = 240, h = 52) {
    const pts = Array.isArray(curve) && curve.length > 1 ? curve : [0, 0];
    let min = 0, max = 0;
    for (const v of pts) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const span = max - min || 1;
    const padX = 3, padY = 5;
    const iw = w - padX * 2, ih = h - padY * 2;
    const xOf = i => padX + (i / (pts.length - 1)) * iw;
    const yOf = v => padY + (1 - (v - min) / span) * ih;
    const poly = pts.map((v, i) => `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(' ');
    const last = pts[pts.length - 1];
    const col = last > 0 ? 'var(--up)' : (last < 0 ? 'var(--down)' : 'var(--muted)');
    const zeroY = yOf(0).toFixed(1);
    const area = `${padX},${zeroY} ${poly} ${(padX + iw).toFixed(1)},${zeroY}`;
    return `<svg class="tagst-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="累计盈亏曲线">
      <line x1="${padX}" y1="${zeroY}" x2="${padX + iw}" y2="${zeroY}" stroke="var(--border-strong)" stroke-dasharray="3 3" stroke-width="1"/>
      <polygon points="${area}" fill="${col}" fill-opacity="0.12"/>
      <polyline points="${poly}" fill="none" stroke="${col}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${xOf(pts.length - 1).toFixed(1)}" cy="${yOf(last).toFixed(1)}" r="2.6" fill="${col}"/>
    </svg>`;
  }

  function renderTonePicker(name, selected) {
    const c = Core();
    return `<div class="tagst-tones" role="radiogroup" aria-label="选择颜色">${c.TONES.map(t =>
      `<button type="button" class="tagst-tone${selected === t.key ? ' is-on' : ''}" data-ts="${name}" data-tone="${t.key}" title="${t.label}" aria-checked="${selected === t.key}" style="--sw:${t.swatch}"></button>`,
    ).join('')}</div>`;
  }

  function renderStatsContent(snap, catalog) {
    const c = Core();
    const st = Store();
    const blind = isBlindNow();
    const pool = ST.granularity === 'exit' ? snap.exitRows : snap.closedPositions;
    const stats = c.computeTagStats({
      positions: pool,
      openPositions: snap.openPositions,
      catalog,
      expandMaLevels: ST.expandMa,
      filters: ST.filters,
      sortBy: ST.sortBy,
      includeZero: !ST.onlyUsed,
    });

    const matchedClosed = c.filterPositionsByTags(pool, ST.selectedKeys, {
      expandMaLevels: ST.expandMa,
      catalog,
      filters: ST.filters,
      untaggedMode: ST.untaggedMode,
    });
    const matchedOpen = ST.untaggedMode === 'exit'
      ? []
      : c.filterPositionsByTags(snap.openPositions, ST.selectedKeys, {
        expandMaLevels: ST.expandMa,
        catalog,
        filters: { ...ST.filters, source: 'all' },
        untaggedMode: ST.untaggedMode,
      });

    ST._cachedPositions.clear();
    for (const p of matchedClosed) ST._cachedPositions.set(p.uid, p);

    const summary = c.computeSummaryMetrics(matchedClosed);
    const maxCount = stats.rows.reduce((m, r) => Math.max(m, r.count), 1);

    // 顶部已选筛选芯片条
    let activeBar = '';
    if (ST.untaggedMode === 'exit' || ST.untaggedMode === 'entry') {
      const lbl = ST.untaggedMode === 'exit' ? '未打平仓标签' : '未打开仓标签';
      activeBar = `<div class="tagst-active-bar">
        <span class="tagst-ab-lbl">当前筛选：</span>
        <span class="tg-pill tone-amber">${lbl} <button type="button" data-ts="clear-sel" aria-label="清除">×</button></span>
      </div>`;
    } else if (ST.selectedKeys.length) {
      activeBar = `<div class="tagst-active-bar">
        <span class="tagst-ab-lbl">${ST.selectedKeys.length > 1 ? '多标签交集（同时满足）：' : '当前标签：'}</span>
        ${ST.selectedKeys.map(k => {
          const sep = k.indexOf(':');
          const ph = k.slice(0, sep), lbl = k.slice(sep + 1);
          return `<span class="tg-pill tone-${esc(st.toneOf(ph, lbl))}"><i class="tg-ph">${ph === 'entry' ? '开' : '平'}</i>${esc(lbl)} <button type="button" data-ts="rm-key" data-key="${esc(k)}" aria-label="移除">×</button></span>`;
        }).join('')}
        <button type="button" class="btn tagst-mini" data-ts="clear-sel">清除筛选</button>
      </div>`;
    }

    // 左侧标签统计表
    const tableRows = stats.rows.length
      ? stats.rows.map(r => {
        const isSel = !ST.untaggedMode && ST.selectedKeys.includes(r.key);
        const barW = Math.round((r.count / maxCount) * 100);
        const pnlCls = r.totalPnl > 0 ? 'up' : (r.totalPnl < 0 ? 'down' : '');
        const wrCls = r.winRate != null ? (r.winRate >= 50 ? 'up' : 'down') : '';
        return `<tr class="tagst-row${isSel ? ' is-sel' : ''}${r.count === 0 && r.openCount === 0 ? ' is-zero' : ''}" data-ts="pick-tag" data-key="${esc(r.key)}" title="${esc((r.desc ? r.desc + ' · ' : '') + '点击筛选，按住 Ctrl/Cmd 或点 + 叠加交集')}">
          <td class="tagst-td-name">
            <div class="tagst-name-top">
              <i class="tagst-dot tone-${esc(r.tone)}"></i>
              <span class="tagst-lbl">${esc(r.label)}</span>
              <span class="tagst-ph ${r.phase}">${r.phase === 'entry' ? '开' : '平'}</span>
              ${r.removed ? '<span class="tagst-rm-tag">已移除</span>' : ''}
              ${r.openCount > 0 ? `<span class="tagst-open-tag tnum">仓${r.openCount}</span>` : ''}
              <button type="button" class="tagst-and-btn" data-ts="toggle-and" data-key="${esc(r.key)}" title="叠加/取消多标签交集筛选">${isSel ? '✓' : '+'}</button>
            </div>
            <div class="tagst-name-sub">
              <span>${esc(r.group)}</span>
              <span class="tagst-bar"><i style="width:${barW}%"></i></span>
            </div>
          </td>
          <td class="num tnum">${r.count}</td>
          <td class="num tnum ${wrCls}">${fmtPct(r.winRate, 0)}</td>
          <td class="num tnum ${pnlCls}">${r.count ? fmtSigned(r.totalPnl, 0) : '—'}</td>
          <td class="num tnum">${r.avgR != null ? fmtSigned(r.avgR, 2, 'R') : '—'}</td>
          <td class="num tnum">${r.payoffRatio != null ? r.payoffRatio.toFixed(2) : '—'}</td>
        </tr>`;
      }).join('')
      : `<tr><td colspan="6" class="tagst-empty-cell">当前筛选下暂无标签</td></tr>`;

    // 右侧标题
    let scopeTitle = '全部已平仓记录';
    if (ST.untaggedMode === 'exit') scopeTitle = '未打平仓标签的持仓';
    else if (ST.untaggedMode === 'entry') scopeTitle = '未打开仓标签的持仓';
    else if (ST.selectedKeys.length === 1) {
      const k = ST.selectedKeys[0];
      const sep = k.indexOf(':');
      scopeTitle = `${k.slice(0, sep) === 'entry' ? '开仓前' : '平仓后'} · ${k.slice(sep + 1)}`;
    } else if (ST.selectedKeys.length > 1) {
      scopeTitle = `交集筛选（${ST.selectedKeys.length} 个标签）`;
    }

    const kpi = (k, v, cls = '', tip = '') =>
      `<div class="tagst-kpi"${tip ? ` title="${esc(tip)}"` : ''}><span>${k}</span><b class="tnum ${cls}">${v}</b></div>`;

    const pnlCls = summary.totalPnl > 0 ? 'up' : (summary.totalPnl < 0 ? 'down' : '');
    const avgPnlCls = (summary.avgPnl ?? 0) > 0 ? 'up' : ((summary.avgPnl ?? 0) < 0 ? 'down' : '');
    const avgRCls = (summary.avgR ?? 0) > 0 ? 'up' : ((summary.avgR ?? 0) < 0 ? 'down' : '');
    const addCls = summary.totalAddPnl > 0 ? 'up' : (summary.totalAddPnl < 0 ? 'down' : '');

    // 当前在仓持仓区
    const openHtml = matchedOpen.length ? `
      <div class="tagst-subsec">
        <div class="tagst-subsec-head">
          <span>当前在仓持仓 <b class="tnum">${matchedOpen.length}</b></span>
          <small>实时浮动盈亏，不计入下方历史胜率</small>
        </div>
        <div class="tagst-open-list">
          ${matchedOpen.map(op => {
            const hide = op.isBlindActive && blind;
            const symTxt = hide ? '当前盲测' : `${op.sym || op.symbol} · ${op.tf}`;
            const isShort = op.side === '空';
            const cls = (op.currentPnlU ?? 0) >= 0 ? 'up' : 'down';
            return `<div class="tagst-open-card">
              <div class="tagst-oc-top">
                <span class="ptag-badge ${isShort ? 'short' : 'long'}">${op.side}${op.adds > 0 ? '+' + op.adds : ''}</span>
                <b>${esc(symTxt)} #${op.pid}</b>
                <span class="tagst-src-pill is-live">在仓</span>
                <span class="tnum">${fmtPx(op.entryAvg)}${op.stop != null ? ` · 损 ${fmtPx(op.stop)}` : ''} · 保证金 ${op.margin.toFixed(0)}U</span>
                <span class="tagst-oc-pnl tnum ${cls}">${op.currentPnlU != null ? fmtSigned(op.currentPnlU, 1, 'U') : '—'}${op.currentR != null ? ` (${fmtSigned(op.currentR, 2, 'R')})` : ''}</span>
              </div>
              <div class="tagst-oc-tags">
                ${op.entryTags.map(lbl => `<span class="tg-pill tone-${esc(st.toneOf('entry', lbl))}">${esc(lbl)}</span>`).join('') || '<span class="tagst-muted">未选入场标签</span>'}
              </div>
            </div>`;
          }).join('')}
        </div>
      </div>` : '';

    // 历史持仓明细列表
    const shown = matchedClosed.slice(0, ST.detailLimit);
    const closedHtml = shown.length ? shown.map(p => {
      const expanded = ST.expandedUids.has(p.uid);
      const hide = p.isBlindActive && blind;
      const symTxt = hide ? '当前盲测' : `${p.sym || p.symbol || '?'} ${p.tf}`;
      const timeTxt = hide
        ? `T+${p.entryStep ?? '?'}${p.holdBars != null ? ` → +${p.holdBars}根` : ''}`
        : `${p.entryTime || '—'} → ${p.exitTime || '—'}`;
      const isShort = p.side === '空';
      const pCls = p.pnlU > 0 ? 'up' : (p.pnlU < 0 ? 'down' : '');
      const srcLbl = p.source === 'trainer'
        ? (p.sessionCond && p.sessionCond !== '完成' ? `练习·${p.sessionCond}` : '练习')
        : '复盘';
      const gbBadge = (p.givebackR != null && p.givebackR >= 1.0 && p.maxR > 0)
        ? `<span class="tagst-gb-pill tnum" title="最大浮盈 ${fmtSigned(p.maxR, 2, 'R')} → 最终 ${fmtSigned(p.rFinal, 2, 'R')}">回吐 ${p.givebackR.toFixed(1)}R</span>`
        : '';

      const detailHtml = expanded ? `
        <div class="tagst-pos-detail">
          <div class="tagst-pd-meta tnum">
            <span>保证金 <b>${p.capital.toFixed(0)}U</b> · ${p.leverage}x</span>
            <span>初始止损 <b>${p.initialStop != null ? fmtPx(p.initialStop) : '未设'}</b></span>
            <span>最终止损 <b>${p.finalStop != null ? fmtPx(p.finalStop) : '未设'}</b></span>
            <span>R 基准 <b>${p.r0 != null ? p.r0.toFixed(1) + 'U' : '—'}</b></span>
            <span>最大/最小R <b>${p.maxR != null ? fmtSigned(p.maxR, 2, 'R') : '—'} / ${p.minR != null ? fmtSigned(p.minR, 2, 'R') : '—'}</b></span>
            ${p.adds > 0 ? `<span>加仓贡献 <b class="${p.addPnl >= 0 ? 'up' : 'down'}">${fmtSigned(p.addPnl, 1, 'U')}</b>（仅首仓 ${fmtSigned(p.noAddPnl, 1, 'U')}）</span>` : ''}
            <span>出场 <b>${esc(p.exitReason || '—')}</b></span>
          </div>
          ${p.logic ? `<div class="tagst-pd-line"><span>开仓逻辑：</span>${esc(p.logic)}</div>` : ''}
          ${p.reviewNote ? `<div class="tagst-pd-note"><span>复盘备注：</span>${esc(p.reviewNote)}</div>` : ''}
          <div class="tagst-legs-grid">
            <div>
              <div class="tagst-legs-title">开仓 / 加仓腿 (${p.entries.length})</div>
              <table class="j-table"><thead><tr><th>#</th><th>时间</th><th class="num">价格</th><th class="num">本金U</th><th class="num">杠杆</th><th>说明</th></tr></thead><tbody>
                ${p.entries.map((e, i) => `<tr>
                  <td>${i === 0 ? '开' : '加' + i}</td>
                  <td>${hide ? `T+${e.step ?? '?'}` : esc(e.t || '—')}</td>
                  <td class="num tnum">${fmtPx(e.price)}</td>
                  <td class="num tnum">${Number(e.capital || 0).toFixed(0)}</td>
                  <td class="num tnum">${e.leverage || p.leverage}x</td>
                  <td class="tagst-td-clip" title="${esc(e.logic || '')}">${esc(e.logic || '—')}</td>
                </tr>`).join('')}
              </tbody></table>
            </div>
            <div>
              <div class="tagst-legs-title">平仓明细腿 (${p.exits.length})</div>
              <table class="j-table"><thead><tr><th>#</th><th>时间</th><th class="num">价格</th><th class="num">比例</th><th class="num">盈亏U</th><th>原因</th></tr></thead><tbody>
                ${p.exits.map((x, i) => `<tr>
                  <td>${i + 1}</td>
                  <td>${hide ? '—' : esc(x.exitTime || '—')}</td>
                  <td class="num tnum">${fmtPx(x.exitPrice)}</td>
                  <td class="num tnum">${Math.round((x.ratio || 1) * 100)}%</td>
                  <td class="num tnum ${x.pnlU >= 0 ? 'up' : 'down'}">${fmtSigned(x.pnlU, 1)}</td>
                  <td class="tagst-td-clip" title="${esc(x.reason + (x.logic ? ' · ' + x.logic : ''))}">${esc(x.reason || '—')}</td>
                </tr>`).join('')}
              </tbody></table>
            </div>
          </div>
          <div class="tagst-pd-acts">
            <button type="button" class="btn btn-outline tagst-mini" data-ts="edit-pos" data-uid="${esc(p.uid)}">🏷 编辑标签与备注</button>
            <button type="button" class="btn btn-outline tagst-mini" data-ts="jump-pos" data-uid="${esc(p.uid)}"${blind ? ' disabled title="盲测进行中暂不支持跳转图表，以免中断练习或泄题"' : ' title="切到该品种并居中显示开仓至平仓区间"'}>📍 图表定位</button>
          </div>
        </div>` : '';

      return `<div class="tagst-pos-item${expanded ? ' is-open' : ''}">
        <div class="tagst-pos-head" data-ts="toggle-pos" data-uid="${esc(p.uid)}">
          <div class="tagst-ph-row1">
            <span class="tagst-chev" aria-hidden="true">${expanded ? '▾' : '▸'}</span>
            <span class="ptag-badge ${isShort ? 'short' : 'long'}">${p.side}${p.adds > 0 ? '+' + p.adds : ''}</span>
            <b class="tagst-pos-sym">${esc(symTxt)}${p.pid != null ? ` #${p.pid}` : ''}</b>
            <span class="tagst-src-pill">${esc(srcLbl)}</span>
            <span class="tagst-exp-pill">${esc(p.expect)}</span>
            <span class="tagst-pos-time tnum">${esc(timeTxt)}</span>
            ${p.holdBars != null && !hide ? `<span class="tagst-pos-hold tnum">${p.holdBars}根</span>` : ''}
            <span class="tagst-pos-px tnum">${fmtPx(p.entryAvg)} → ${fmtPx(p.exitAvg)}</span>
            <span class="tagst-pos-spacer"></span>
            ${gbBadge}
            ${p.rFinal != null ? `<span class="tagst-pos-r tnum" title="实现R / 最大收盘R">${fmtSigned(p.rFinal, 1, 'R')}${p.maxR != null ? `<small>/${fmtSigned(p.maxR, 1)}</small>` : ''}</span>` : ''}
            <b class="tagst-pos-pnl tnum ${pCls}">${fmtSigned(p.pnlU, 1, 'U')} <small>(${fmtSigned(p.pnlPct, 1, '%')})</small></b>
            <button type="button" class="btn tagst-edit-ico" data-ts="edit-pos" data-uid="${esc(p.uid)}" title="编辑标签与备注">🏷</button>
          </div>
          <div class="tagst-ph-row2">
            ${p.entryTags.map(lbl => `<span class="tg-pill tone-${esc(st.toneOf('entry', lbl))}"><i class="tg-ph">开</i>${esc(lbl)}</span>`).join('')}
            ${p.exitTags.map(lbl => `<span class="tg-pill tone-${esc(st.toneOf('exit', lbl))}"><i class="tg-ph">平</i>${esc(lbl)}</span>`).join('')}
            ${p.entryTags.length === 0 ? '<span class="tagst-miss-pill">无开仓标</span>' : ''}
            ${p.exitTags.length === 0 ? '<span class="tagst-miss-pill is-warn">待打平仓标</span>' : ''}
            ${p.reviewNote ? `<span class="tagst-note-prev" title="${esc(p.reviewNote)}">“${esc(p.reviewNote)}”</span>` : ''}
          </div>
        </div>
        ${detailHtml}
      </div>`;
    }).join('') : `<div class="tagst-empty">暂无符合条件的已平仓记录${ST.selectedKeys.length ? '（可点击「清除筛选」查看全部）' : '。完成练习或复盘平仓并打标后，这里会自动汇总统计。'}</div>`;

    return `
      ${activeBar}
      <div class="tagst-split">
        <div class="tagst-left">
          <div class="tagst-tbl-wrap">
            <table class="tagst-tbl">
              <thead>
                <tr>
                  <th>标签（<small>点 + 交集</small>）</th>
                  <th class="num">笔</th>
                  <th class="num">胜率</th>
                  <th class="num">净U</th>
                  <th class="num">均R</th>
                  <th class="num">盈亏比</th>
                </tr>
              </thead>
              <tbody>${tableRows}</tbody>
            </table>
          </div>
          <div class="tagst-left-foot">
            <button type="button" class="tagst-untag-btn${ST.untaggedMode === 'exit' ? ' is-sel' : ''}" data-ts="pick-untagged" data-mode="exit">
              <span>未打平仓标</span><b class="tnum">${stats.untaggedExit}</b>
            </button>
            <button type="button" class="tagst-untag-btn${ST.untaggedMode === 'entry' ? ' is-sel' : ''}" data-ts="pick-untagged" data-mode="entry">
              <span>未打开仓标</span><b class="tnum">${stats.untaggedEntry}</b>
            </button>
          </div>
        </div>

        <div class="tagst-right">
          <div class="tagst-detail-head">
            <div>
              <h3>${esc(scopeTitle)}</h3>
              <span class="tagst-muted tnum">命中 ${summary.count} 笔（${summary.wins} 盈 / ${summary.losses} 亏${summary.flats ? ` / ${summary.flats} 平` : ''}）</span>
            </div>
            ${(() => {
              if (summary.count <= 1 || !Array.isArray(summary.equityCurve) || summary.equityCurve.length < 2) {
                ST._lastEqSpec = null;
                return '';
              }
              ST._lastEqSpec = {
                title: `标签资金曲线 · ${scopeTitle}`,
                subtitle: `命中 ${summary.count} 笔（${summary.wins} 盈 / ${summary.losses} 亏）· 累计 ${fmtSigned(summary.totalPnl, 1, 'U')}`,
                mode: 'pnl',
                base: 0,
                xUnit: '笔',
                points: summary.equityCurve.map((v, i) => ({
                  x: i,
                  y: Number(v) || 0,
                  label: i === 0 ? '起点' : `第${i}笔`,
                })),
              };
              return `<button type="button" class="tagst-spark-btn" data-ts="zoom-eq" title="点击放大查看累计盈亏曲线">${buildEquitySvg(summary.equityCurve)}<span class="eq-zoom-ico" aria-hidden="true">⤢</span></button>`;
            })()}
          </div>
          <div class="tagst-kpis">
            ${kpi('胜率', fmtPct(summary.winRate, 1), summary.winRate != null ? (summary.winRate >= 50 ? 'up' : 'down') : '')}
            ${kpi('累计净利', summary.count ? fmtSigned(summary.totalPnl, 1, 'U') : '—', pnlCls)}
            ${kpi('平均盈亏', summary.avgPnl != null ? fmtSigned(summary.avgPnl, 1, 'U') : '—', avgPnlCls)}
            ${kpi('平均实现 R', summary.avgR != null ? fmtSigned(summary.avgR, 2, 'R') : '—', avgRCls)}
            ${kpi('均最大 / 回吐 R', summary.avgMaxR != null ? `${fmtSigned(summary.avgMaxR, 2)} / ${summary.avgGivebackR != null ? summary.avgGivebackR.toFixed(2) : '—'}` : '—', '', '平均持仓最大浮盈 R / 平均利润回吐 R')}
            ${kpi('盈亏比 / PF', `${fmtNum(summary.payoffRatio, 2)} / ${fmtNum(summary.profitFactor, 2)}`, '', '单笔均盈÷均亏 / 总盈利÷总亏损')}
            ${kpi('平均持仓', summary.avgHoldBars != null ? `${summary.avgHoldBars} 根` : '—')}
            ${kpi('加仓净贡献', summary.totalAddPnl !== 0 ? fmtSigned(summary.totalAddPnl, 1, 'U') : '—', addCls)}
          </div>
          ${openHtml}
          <div class="tagst-subsec">
            <div class="tagst-subsec-head">
              <span>历史${ST.granularity === 'exit' ? '逐次平仓' : '完整持仓'}明细 <b class="tnum">${matchedClosed.length}</b></span>
              <small>点击任意行展开开/加/平仓腿 · 🏷 修改标签</small>
            </div>
            <div class="tagst-pos-list">${closedHtml}</div>
            ${matchedClosed.length > ST.detailLimit ? `<button type="button" class="btn btn-outline tagst-more" data-ts="more-pos">查看更多（余 ${matchedClosed.length - ST.detailLimit} 笔）</button>` : ''}
          </div>
        </div>
      </div>`;
  }

  function renderStatsTab(snap, catalog) {
    const blind = isBlindNow();
    const symSet = new Set();
    for (const p of [...snap.closedPositions, ...snap.openPositions]) {
      if (p.isBlindActive && blind) continue;
      if (p.sym) symSet.add(p.sym);
    }
    const syms = [...symSet].sort();

    return `
      <div class="tagst-filters">
        <div class="seg">
          <button type="button" class="${ST.filters.phase === 'all' ? 'active' : ''}" data-ts="f-phase" data-val="all">全部</button>
          <button type="button" class="${ST.filters.phase === 'entry' ? 'active' : ''}" data-ts="f-phase" data-val="entry">开仓前</button>
          <button type="button" class="${ST.filters.phase === 'exit' ? 'active' : ''}" data-ts="f-phase" data-val="exit">平仓后</button>
        </div>
        <select class="tagst-sel" data-ts-ch="source" aria-label="数据来源">
          <option value="all"${ST.filters.source === 'all' ? ' selected' : ''}>全部来源</option>
          <option value="trainer"${ST.filters.source === 'trainer' ? ' selected' : ''}>仅盲测练习</option>
          <option value="replay"${ST.filters.source === 'replay' ? ' selected' : ''}>仅普通复盘</option>
        </select>
        <select class="tagst-sel" data-ts-ch="sym" aria-label="品种筛选">
          <option value="">全部品种</option>
          ${syms.map(s => `<option value="${esc(s)}"${ST.filters.sym === s ? ' selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
        <select class="tagst-sel" data-ts-ch="side" aria-label="方向筛选">
          <option value="">多 / 空</option>
          <option value="多"${ST.filters.side === '多' ? ' selected' : ''}>做多</option>
          <option value="空"${ST.filters.side === '空' ? ' selected' : ''}>做空</option>
        </select>
        <select class="tagst-sel" data-ts-ch="sortBy" aria-label="排序方式">
          <option value="count"${ST.sortBy === 'count' ? ' selected' : ''}>排序：笔数 ↓</option>
          <option value="winRate"${ST.sortBy === 'winRate' ? ' selected' : ''}>排序：胜率 ↓</option>
          <option value="totalPnl"${ST.sortBy === 'totalPnl' ? ' selected' : ''}>排序：累计盈亏 ↓</option>
          <option value="avgR"${ST.sortBy === 'avgR' ? ' selected' : ''}>排序：平均 R ↓</option>
          <option value="payoffRatio"${ST.sortBy === 'payoffRatio' ? ' selected' : ''}>排序：盈亏比 ↓</option>
          <option value="avgGivebackR"${ST.sortBy === 'avgGivebackR' ? ' selected' : ''}>排序：回吐 R ↓</option>
          <option value="name"${ST.sortBy === 'name' ? ' selected' : ''}>排序：名称</option>
        </select>
        <input id="tagstSearch" class="tagst-search" type="search" value="${esc(ST.filters.query)}" placeholder="搜索品种 / 标签 / 备注…">
        <div class="tagst-checks">
          <label class="chk" title="按完整持仓合并部分平仓 vs 按每次平仓明细统计"><input type="checkbox" data-ts-ch="granExit"${ST.granularity === 'exit' ? ' checked' : ''}> 逐次平仓</label>
          <label class="chk" title="将均线标签按 MA20 / MA60 / MA120 分别统计"><input type="checkbox" data-ts-ch="expandMa"${ST.expandMa ? ' checked' : ''}> 展开MA级别</label>
          <label class="chk" title="包含放弃或中断练习局中的已平仓交易"><input type="checkbox" data-ts-ch="includeAborted"${ST.includeAborted ? ' checked' : ''}> 含放弃局</label>
          <label class="chk"><input type="checkbox" data-ts-ch="onlyUsed"${ST.onlyUsed ? ' checked' : ''}> 仅看有记录</label>
        </div>
      </div>
      <div class="tagst-stats-content" id="tagstStatsContent">
        ${renderStatsContent(snap, catalog)}
      </div>`;
  }

  function renderManageTab(snap, catalog) {
    const c = Core();
    const phase = ST.managePhase;
    const allPos = snap.allPositions || snap.closedPositions;
    const usage = c.countUsage(catalog, allPos);
    const groups = c.listGroups(catalog, phase);
    const items = catalog.items
      .filter(it => it.phase === phase)
      .slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const entryCnt = catalog.items.filter(it => it.phase === 'entry').length;
    const exitCnt = catalog.items.filter(it => it.phase === 'exit').length;
    const cd = ST.createDraft;
    const useNewGrp = cd.group === '__new__';

    const byGroup = new Map();
    for (const it of items) {
      const g = it.group || '自定义';
      if (!byGroup.has(g)) byGroup.set(g, []);
      byGroup.get(g).push(it);
    }
    const groupOrder = [...byGroup.keys()];

    const orphans = usage.orphans.filter(o => o.phase === phase);

    return `
      <div class="tagst-manage">
        <div class="tagst-m-top">
          <div class="seg">
            <button type="button" class="${phase === 'entry' ? 'active' : ''}" data-ts="m-phase" data-val="entry">开仓前标签 · 信号/入场逻辑 (${entryCnt})</button>
            <button type="button" class="${phase === 'exit' ? 'active' : ''}" data-ts="m-phase" data-val="exit">平仓后标签 · 持仓/执行复盘 (${exitCnt})</button>
          </div>
          <div class="tagst-m-tools">
            <button type="button" class="btn btn-outline tagst-mini" data-ts="restore-def" title="仅补回缺失的默认预设标签，不会删除你的自定义标签">↺ 恢复默认预设</button>
            <button type="button" class="btn btn-outline tagst-mini" data-ts="exp-cat">导出配置</button>
            <label class="btn btn-outline tagst-mini">导入配置<input type="file" id="tagstImpFile" accept=".json,application/json" hidden></label>
          </div>
        </div>

        <div class="tagst-create-card">
          <div class="tagst-cc-title">新建${phase === 'entry' ? '开仓前' : '平仓后'}标签</div>
          <div class="tagst-cc-grid">
            <input id="tagstNewLabel" class="tagst-inp" maxlength="${c.MAX_LABEL_LEN}" value="${esc(cd.label)}" placeholder="标签名称（必填，≤${c.MAX_LABEL_LEN}字）">
            <select id="tagstNewGroup" class="tagst-sel" data-ts-ch="newGroupSel">
              ${groups.map(g => `<option value="${esc(g)}"${cd.group === g ? ' selected' : ''}>分组：${esc(g)}</option>`).join('')}
              <option value="__new__"${useNewGrp ? ' selected' : ''}>＋ 新建分组…</option>
            </select>
            ${useNewGrp ? `<input id="tagstNewGroupInp" class="tagst-inp" maxlength="${c.MAX_GROUP_LEN}" value="${esc(cd.newGroup)}" placeholder="输入新分组名">` : ''}
            <input id="tagstNewDesc" class="tagst-inp tagst-cc-desc" maxlength="${c.MAX_DESC_LEN}" value="${esc(cd.desc)}" placeholder="简短说明（可选，悬浮提示）">
            ${renderTonePicker('new-tone', cd.tone)}
            <button type="button" class="btn btn-primary" data-ts="create-tag">＋ 添加标签</button>
          </div>
          ${cd.error ? `<div class="tagst-err">${esc(cd.error)}</div>` : ''}
        </div>

        <div class="tagst-m-groups">
          ${groupOrder.length ? groupOrder.map(gName => {
            const list = byGroup.get(gName);
            return `<div class="tagst-mg">
              <div class="tagst-mg-head"><b>${esc(gName)}</b><span class="tnum">${list.length}</span></div>
              <div class="tagst-mg-list">
                ${list.map((it, idx) => {
                  const cnt = usage.byId[it.id] || 0;
                  if (ST.editingId === it.id && ST.editDraft) {
                    const ed = ST.editDraft;
                    const edNewGrp = ed.group === '__new__';
                    const isRenamed = ed.label.trim() && ed.label.trim() !== it.label;
                    return `<div class="tagst-mi is-editing">
                      <div class="tagst-cc-grid">
                        <input id="tagstEdLabel" class="tagst-inp" maxlength="${c.MAX_LABEL_LEN}" value="${esc(ed.label)}" placeholder="标签名称">
                        <select id="tagstEdGroup" class="tagst-sel" data-ts-ch="edGroupSel">
                          ${groups.map(g => `<option value="${esc(g)}"${ed.group === g ? ' selected' : ''}>${esc(g)}</option>`).join('')}
                          <option value="__new__"${edNewGrp ? ' selected' : ''}>＋ 新建分组…</option>
                        </select>
                        ${edNewGrp ? `<input id="tagstEdGroupInp" class="tagst-inp" maxlength="${c.MAX_GROUP_LEN}" value="${esc(ed.newGroup)}" placeholder="新分组名">` : ''}
                        <input id="tagstEdDesc" class="tagst-inp tagst-cc-desc" maxlength="${c.MAX_DESC_LEN}" value="${esc(ed.desc)}" placeholder="简短说明（可选）">
                        ${renderTonePicker('ed-tone', ed.tone)}
                      </div>
                      <div class="tagst-mi-edit-foot">
                        ${isRenamed ? `<label class="chk"><input type="checkbox" data-ts-ch="edCascade"${ed.cascade ? ' checked' : ''}> 同步更新历史 ${cnt} 笔持仓${phase === 'entry' ? '及下单模板' : ''}中的该标签名</label>` : '<span class="tagst-muted">改名时可选择是否同步历史交易</span>'}
                        ${ed.error ? `<span class="tagst-err">${esc(ed.error)}</span>` : ''}
                        <span class="tagst-pos-spacer"></span>
                        <button type="button" class="btn tagst-mini" data-ts="ed-cancel">取消</button>
                        <button type="button" class="btn btn-primary tagst-mini" data-ts="ed-save">保存修改</button>
                      </div>
                    </div>`;
                  }
                  if (ST.deletingId === it.id) {
                    return `<div class="tagst-mi is-deleting">
                      <div class="tagst-del-msg">确认删除标签 <b>「${esc(it.label)}」</b>？（当前关联 <b class="tnum">${cnt}</b> 笔历史持仓）${it.builtin ? ' 内置标签可随时通过「恢复默认预设」找回。' : ''}</div>
                      <div class="tagst-mi-edit-foot">
                        ${cnt > 0 ? `<label class="chk"><input type="checkbox" data-ts-ch="delHist"${ST.deleteRemoveHistory ? ' checked' : ''}> 同时从历史交易记录中清除该标签（不勾选则保留原文字）</label>` : '<span class="tagst-muted">暂无历史交易关联</span>'}
                        <span class="tagst-pos-spacer"></span>
                        <button type="button" class="btn tagst-mini" data-ts="del-cancel">取消</button>
                        <button type="button" class="btn btn-danger tagst-mini" data-ts="del-confirm">确认删除</button>
                      </div>
                    </div>`;
                  }
                  return `<div class="tagst-mi">
                    <i class="tagst-dot tone-${esc(it.tone)}"></i>
                    <span class="tagst-mi-name">${esc(it.label)}</span>
                    ${it.builtin ? '<span class="tagst-bi">内置</span>' : ''}
                    ${it.maLevels ? '<span class="tagst-bi is-ma" title="支持 MA 级别切换">MA</span>' : ''}
                    ${it.desc ? `<span class="tagst-mi-desc" title="${esc(it.desc)}">${esc(it.desc)}</span>` : ''}
                    <span class="tagst-pos-spacer"></span>
                    <button type="button" class="tagst-cnt-link tnum" data-ts="goto-tag" data-key="${esc(phase + ':' + it.label)}" title="查看该标签统计与单子">${cnt} 笔 ▸</button>
                    <button type="button" class="btn tagst-ico-btn" data-ts="move-up" data-id="${esc(it.id)}"${idx === 0 ? ' disabled' : ''} title="上移">↑</button>
                    <button type="button" class="btn tagst-ico-btn" data-ts="move-dn" data-id="${esc(it.id)}"${idx === list.length - 1 ? ' disabled' : ''} title="下移">↓</button>
                    <button type="button" class="btn tagst-mini" data-ts="ed-start" data-id="${esc(it.id)}">编辑</button>
                    <button type="button" class="btn btn-ghost btn-danger tagst-mini" data-ts="del-start" data-id="${esc(it.id)}">删除</button>
                  </div>`;
                }).join('')}
              </div>
            </div>`;
          }).join('') : '<div class="tagst-empty">该阶段暂无标签，可在上方新建或点击「恢复默认预设」。</div>'}
        </div>

        ${orphans.length ? `
          <div class="tagst-orphans">
            <div class="tagst-mg-head"><b>历史已移除 / 未收录标签</b><span class="tnum">${orphans.length}</span><small>仍保留在历史交易中</small></div>
            <div class="tagst-orphan-list">
              ${orphans.map(o => {
                const armed = ST.armedPurgeKey === o.key;
                return `<div class="tagst-mi">
                  <i class="tagst-dot tone-slate"></i>
                  <span class="tagst-mi-name">${esc(o.label)}</span>
                  <span class="tagst-pos-spacer"></span>
                  <button type="button" class="tagst-cnt-link tnum" data-ts="goto-tag" data-key="${esc(o.key)}">${o.count} 笔 ▸</button>
                  <button type="button" class="btn btn-outline tagst-mini" data-ts="adopt-orphan" data-phase="${esc(o.phase)}" data-label="${esc(o.label)}">＋ 收录回标签库</button>
                  <button type="button" class="btn btn-ghost btn-danger tagst-mini${armed ? ' is-armed' : ''}" data-ts="purge-orphan" data-phase="${esc(o.phase)}" data-label="${esc(o.label)}" data-key="${esc(o.key)}">${armed ? '确认清除历史？' : '从历史清除'}</button>
                </div>`;
              }).join('')}
            </div>
          </div>` : ''}
      </div>`;
  }

  function renderFull() {
    if (!ST.open) return;
    const el = ensureRoot();
    const st = Store();
    const catalog = st.getCatalog();
    const snap = st.collectSnapshot({ includeAborted: ST.includeAborted });
    const pending = snap.untaggedExitCount || 0;

    el.innerHTML = `
      <div class="tagst-modal" role="dialog" aria-modal="true" aria-label="标签管理与历史统计">
        <div class="tagst-head">
          <div class="tagst-title">
            <span class="tagst-ico">🏷</span>
            <b>标签管理与统计</b>
            <span class="tagst-sub tnum">${catalog.items.length} 个标签 · ${snap.closedPositions.length} 笔持仓${pending > 0 ? ` · ${pending} 待标` : ''}</span>
          </div>
          <div class="seg tagst-nav" role="tablist">
            <button type="button" role="tab" aria-selected="${ST.tab === 'stats'}" class="${ST.tab === 'stats' ? 'active' : ''}" data-ts="tab" data-val="stats">1. 统计与单子</button>
            <button type="button" role="tab" aria-selected="${ST.tab === 'manage'}" class="${ST.tab === 'manage' ? 'active' : ''}" data-ts="tab" data-val="manage">2. 标签管理</button>
          </div>
          <button type="button" class="btn tagst-close" data-ts="close" aria-label="关闭 (Esc)">✕</button>
        </div>
        <div class="tagst-body">
          ${ST.tab === 'stats' ? renderStatsTab(snap, catalog) : renderManageTab(snap, catalog)}
        </div>
      </div>`;
  }

  function renderStatsOnly() {
    const host = ST.rootEl?.querySelector('#tagstStatsContent');
    if (!host || !ST.open || ST.tab !== 'stats') return;
    const st = Store();
    const snap = st.collectSnapshot({ includeAborted: ST.includeAborted });
    host.innerHTML = renderStatsContent(snap, st.getCatalog());
  }

  function submitCreate() {
    const st = Store();
    const cd = ST.createDraft;
    const group = cd.group === '__new__' ? cd.newGroup.trim() : cd.group;
    const res = st.addTag({
      phase: ST.managePhase,
      label: cd.label,
      group: group || '自定义',
      tone: cd.tone,
      desc: cd.desc,
    });
    if (!res.ok) {
      ST.createDraft.error = res.error;
      renderFull();
      ST.rootEl?.querySelector('#tagstNewLabel')?.focus();
      return;
    }
    resetCreateDraft(ST.managePhase);
    renderFull();
    window.showToast?.(`✓ 已添加标签「${res.item.label}」`, 'ok', 1600);
  }

  async function submitEdit() {
    const st = Store();
    const ed = ST.editDraft;
    if (!ST.editingId || !ed) return;
    const group = ed.group === '__new__' ? ed.newGroup.trim() : ed.group;
    const res = await st.editTag(ST.editingId, {
      label: ed.label,
      group: group || '自定义',
      tone: ed.tone,
      desc: ed.desc,
    }, { cascadeHistory: !!ed.cascade });
    if (!res.ok) {
      ST.editDraft.error = res.error;
      renderFull();
      ST.rootEl?.querySelector('#tagstEdLabel')?.focus();
      return;
    }
    // 同步已选筛选 key
    if (res.renamed && ed.cascade) {
      const oldK = `${res.item.phase}:${res.oldLabel}`;
      const newK = `${res.item.phase}:${res.newLabel}`;
      ST.selectedKeys = ST.selectedKeys.map(k => (k === oldK ? newK : k));
    }
    ST.editingId = null;
    ST.editDraft = null;
    renderFull();
    const extra = res.cascaded && (res.cascaded.sessions || res.cascaded.journal || res.cascaded.templates)
      ? `（已同步 ${res.cascaded.sessions} 局练习 / ${res.cascaded.journal} 条日志）`
      : '';
    window.showToast?.(`✓ 已保存「${res.item.label}」${extra}`, 'ok', 2200);
  }

  async function onClick(e) {
    const andBtn = e.target.closest('[data-ts="toggle-and"]');
    if (andBtn) {
      e.stopPropagation();
      const k = andBtn.dataset.key;
      ST.untaggedMode = null;
      ST.detailLimit = 60;
      const i = ST.selectedKeys.indexOf(k);
      if (i >= 0) ST.selectedKeys.splice(i, 1);
      else ST.selectedKeys.push(k);
      renderStatsOnly();
      return;
    }
    const editIco = e.target.closest('[data-ts="edit-pos"]');
    if (editIco) {
      e.stopPropagation();
      const pos = ST._cachedPositions.get(editIco.dataset.uid);
      if (pos) window.PostTradeTagCard?.openForPosition(pos);
      return;
    }
    const el = e.target.closest('[data-ts]');
    if (!el) return;
    const act = el.dataset.ts;
    const st = Store();

    if (act === 'close') { closeTagStudio(); return; }
    if (act === 'tab') {
      ST.tab = el.dataset.val === 'manage' ? 'manage' : 'stats';
      ST.editingId = null; ST.deletingId = null; ST.armedPurgeKey = null;
      renderFull();
      return;
    }
    if (act === 'f-phase') {
      ST.filters.phase = el.dataset.val || 'all';
      ST.detailLimit = 60;
      renderFull();
      return;
    }
    if (act === 'pick-tag') {
      const k = el.dataset.key;
      ST.untaggedMode = null;
      ST.detailLimit = 60;
      if (e.metaKey || e.ctrlKey) {
        const i = ST.selectedKeys.indexOf(k);
        if (i >= 0) ST.selectedKeys.splice(i, 1);
        else ST.selectedKeys.push(k);
      } else {
        ST.selectedKeys = (ST.selectedKeys.length === 1 && ST.selectedKeys[0] === k) ? [] : [k];
      }
      renderStatsOnly();
      return;
    }
    if (act === 'pick-untagged') {
      const mode = el.dataset.mode;
      ST.selectedKeys = [];
      ST.detailLimit = 60;
      ST.untaggedMode = ST.untaggedMode === mode ? null : mode;
      renderStatsOnly();
      return;
    }
    if (act === 'rm-key') {
      ST.selectedKeys = ST.selectedKeys.filter(k => k !== el.dataset.key);
      renderStatsOnly();
      return;
    }
    if (act === 'clear-sel') {
      ST.selectedKeys = [];
      ST.untaggedMode = null;
      renderStatsOnly();
      return;
    }
    if (act === 'toggle-pos') {
      const uid = el.dataset.uid;
      if (ST.expandedUids.has(uid)) ST.expandedUids.delete(uid);
      else ST.expandedUids.add(uid);
      renderStatsOnly();
      return;
    }
    if (act === 'jump-pos') {
      const pos = ST._cachedPositions.get(el.dataset.uid);
      if (pos) st.jumpToPosition(pos);
      return;
    }
    if (act === 'zoom-eq') {
      if (ST._lastEqSpec) root.openEquityCurveModal?.(ST._lastEqSpec);
      return;
    }
    if (act === 'more-pos') {
      ST.detailLimit += 60;
      renderStatsOnly();
      return;
    }
    if (act === 'm-phase') {
      ST.managePhase = el.dataset.val === 'entry' ? 'entry' : 'exit';
      ST.editingId = null; ST.deletingId = null; ST.armedPurgeKey = null;
      resetCreateDraft(ST.managePhase);
      renderFull();
      return;
    }
    if (act === 'new-tone') {
      ST.createDraft.tone = el.dataset.tone;
      renderFull();
      return;
    }
    if (act === 'ed-tone' && ST.editDraft) {
      ST.editDraft.tone = el.dataset.tone;
      renderFull();
      return;
    }
    if (act === 'create-tag') { submitCreate(); return; }
    if (act === 'ed-start') {
      const it = st.getCatalog().items.find(x => x.id === el.dataset.id);
      if (!it) return;
      ST.deletingId = null;
      ST.editingId = it.id;
      ST.editDraft = { label: it.label, group: it.group || '自定义', newGroup: '', tone: it.tone || 'blue', desc: it.desc || '', cascade: true, error: '' };
      renderFull();
      ST.rootEl?.querySelector('#tagstEdLabel')?.focus();
      return;
    }
    if (act === 'ed-cancel') { ST.editingId = null; ST.editDraft = null; renderFull(); return; }
    if (act === 'ed-save') { await submitEdit(); return; }
    if (act === 'del-start') {
      ST.editingId = null;
      ST.deletingId = el.dataset.id;
      ST.deleteRemoveHistory = false;
      renderFull();
      return;
    }
    if (act === 'del-cancel') { ST.deletingId = null; renderFull(); return; }
    if (act === 'del-confirm' && ST.deletingId) {
      const id = ST.deletingId;
      const rmHist = !!ST.deleteRemoveHistory;
      ST.deletingId = null;
      const res = await st.removeTag(id, { removeFromHistory: rmHist });
      if (res.ok) {
        const extra = res.cascaded && (res.cascaded.sessions || res.cascaded.journal)
          ? `（已从 ${res.cascaded.sessions} 局练习 / ${res.cascaded.journal} 条日志清除）`
          : '（历史交易保留原文字）';
        window.showToast?.(`已删除「${res.removed.label}」${extra}`, 'info', 2200);
      }
      renderFull();
      return;
    }
    if (act === 'move-up') { st.moveTag(el.dataset.id, -1); renderFull(); return; }
    if (act === 'move-dn') { st.moveTag(el.dataset.id, 1); renderFull(); return; }
    if (act === 'goto-tag') {
      ST.tab = 'stats';
      ST.untaggedMode = null;
      ST.filters.phase = 'all';
      ST.selectedKeys = [el.dataset.key];
      ST.detailLimit = 60;
      renderFull();
      return;
    }
    if (act === 'adopt-orphan') {
      const res = st.adoptOrphanTag(el.dataset.phase, el.dataset.label);
      if (res.ok) window.showToast?.(`✓ 已将「${res.item.label}」收录回标签库`, 'ok', 1800);
      else window.showToast?.(res.error || '收录失败', 'warn', 2000);
      renderFull();
      return;
    }
    if (act === 'purge-orphan') {
      const k = el.dataset.key;
      if (ST.armedPurgeKey !== k) {
        ST.armedPurgeKey = k;
        renderFull();
        return;
      }
      ST.armedPurgeKey = null;
      const res = await st.purgeOrphanTag(el.dataset.phase, el.dataset.label);
      window.showToast?.(`已从历史清除（${res.sessions} 局练习 / ${res.journal} 条日志）`, 'info', 2200);
      renderFull();
      return;
    }
    if (act === 'restore-def') {
      const res = st.restoreDefaults();
      window.showToast?.(res.restored > 0 ? `✓ 已恢复 ${res.restored} 个默认预设标签` : '默认预设标签均已存在，无需恢复', 'info', 2000);
      renderFull();
      return;
    }
    if (act === 'exp-cat') { st.exportCatalogJson(); return; }
  }

  async function onChange(e) {
    const t = e.target;
    if (t.id === 'tagstImpFile') {
      const f = t.files?.[0];
      t.value = '';
      if (!f) return;
      try {
        const res = Store().importCatalogJson(await f.text());
        window.showToast?.(`✓ 已导入标签配置（新增 ${res.added} 个）`, 'ok', 2200);
        renderFull();
      } catch (err) {
        window.showToast?.(`导入失败：${err.message}`, 'warn', 2600);
      }
      return;
    }
    const ch = t.dataset.tsCh;
    if (!ch) return;
    if (ch === 'source') { ST.filters.source = t.value; ST.detailLimit = 60; renderStatsOnly(); }
    else if (ch === 'sym') { ST.filters.sym = t.value; ST.detailLimit = 60; renderStatsOnly(); }
    else if (ch === 'side') { ST.filters.side = t.value; ST.detailLimit = 60; renderStatsOnly(); }
    else if (ch === 'sortBy') { ST.sortBy = t.value; renderStatsOnly(); }
    else if (ch === 'granExit') { ST.granularity = t.checked ? 'exit' : 'position'; ST.detailLimit = 60; renderStatsOnly(); }
    else if (ch === 'expandMa') { ST.expandMa = t.checked; renderStatsOnly(); }
    else if (ch === 'includeAborted') { ST.includeAborted = t.checked; ST.detailLimit = 60; renderStatsOnly(); }
    else if (ch === 'onlyUsed') { ST.onlyUsed = t.checked; renderStatsOnly(); }
    else if (ch === 'newGroupSel') {
      ST.createDraft.group = t.value;
      renderFull();
      if (t.value === '__new__') ST.rootEl?.querySelector('#tagstNewGroupInp')?.focus();
    } else if (ch === 'edGroupSel' && ST.editDraft) {
      ST.editDraft.group = t.value;
      renderFull();
      if (t.value === '__new__') ST.rootEl?.querySelector('#tagstEdGroupInp')?.focus();
    } else if (ch === 'edCascade' && ST.editDraft) {
      ST.editDraft.cascade = t.checked;
    } else if (ch === 'delHist') {
      ST.deleteRemoveHistory = t.checked;
    }
  }

  function onInput(e) {
    const t = e.target;
    if (t.id === 'tagstSearch') {
      ST.filters.query = t.value;
      ST.detailLimit = 60;
      renderStatsOnly();
    } else if (t.id === 'tagstNewLabel') {
      ST.createDraft.label = t.value;
      ST.createDraft.error = '';
    } else if (t.id === 'tagstNewGroupInp') {
      ST.createDraft.newGroup = t.value;
    } else if (t.id === 'tagstNewDesc') {
      ST.createDraft.desc = t.value;
    } else if (t.id === 'tagstEdLabel' && ST.editDraft) {
      const prevRenamed = ST.editDraft.label.trim() !== (Store().getCatalog().items.find(x => x.id === ST.editingId)?.label || '');
      ST.editDraft.label = t.value;
      ST.editDraft.error = '';
      const nowRenamed = t.value.trim() && t.value.trim() !== (Store().getCatalog().items.find(x => x.id === ST.editingId)?.label || '');
      if (prevRenamed !== !!nowRenamed && !e.isComposing) {
        const pos = t.selectionStart;
        renderFull();
        const nextInp = ST.rootEl?.querySelector('#tagstEdLabel');
        if (nextInp) { nextInp.focus(); try { nextInp.setSelectionRange(pos, pos); } catch {} }
      }
    } else if (t.id === 'tagstEdGroupInp' && ST.editDraft) {
      ST.editDraft.newGroup = t.value;
    } else if (t.id === 'tagstEdDesc' && ST.editDraft) {
      ST.editDraft.desc = t.value;
    }
  }

  function onKeydown(e) {
    if (!ST.open) return;
    if (window.isPostTradeTagOpen?.() && !ST.overPtag) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (ST.editingId) { ST.editingId = null; ST.editDraft = null; renderFull(); return; }
      if (ST.deletingId) { ST.deletingId = null; renderFull(); return; }
      closeTagStudio();
      return;
    }
    if (e.key === 'Enter') {
      if (e.target.id === 'tagstNewLabel' || e.target.id === 'tagstNewDesc' || e.target.id === 'tagstNewGroupInp') {
        e.preventDefault();
        submitCreate();
      } else if (e.target.id === 'tagstEdLabel' || e.target.id === 'tagstEdDesc' || e.target.id === 'tagstEdGroupInp') {
        e.preventDefault();
        submitEdit();
      }
    }
  }

  window.openTagStudio = openTagStudio;
  window.closeTagStudio = closeTagStudio;
  window.toggleTagStudio = toggleTagStudio;
  window.isTagStudioOpen = () => ST.open;
  window.refreshTagStudio = () => { if (ST.open) renderFull(); };
  window.setupTagStudio = () => { ensureRoot(); };
})(typeof window !== 'undefined' ? window : globalThis);
