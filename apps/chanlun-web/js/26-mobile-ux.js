// js/26-mobile-ux.js — 移动端原生 PWA 交互壳（<=768px 激活，桌面端零侵入）
// · 底部 5-Tab Dock（图表 / 逻辑 / 交易 / 战绩 / 结构）驱动 .side 原生 iOS Bottom Sheet + 下滑关闭手势
// · 盲测 / 复盘激活态自动切为「单手拇指操控坞」：48px 做多/做空/保本/下一根 + 长按连续步进 + 实时浮盈 R 条
// · 顶栏「⋯ 更多」控制中心抽屉：单一数据源镜像真实按钮，无重复状态
(function (root) {
  'use strict';
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  const MQ = window.matchMedia('(max-width: 768px), (max-height: 500px) and (orientation: landscape) and (max-width: 960px)');
  const isMobile = () => MQ.matches;

  const DOCK_TABS = [
    {
      id: 'chart', label: '图表',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 14V9M5 7V5M10 15v-3M10 6V4M15 13V8M15 6V3"/><rect x="3.5" y="7" width="3" height="4" rx=".6" fill="currentColor" stroke="none"/><rect x="8.5" y="6" width="3" height="6" rx=".6" fill="currentColor" stroke="none"/><rect x="13.5" y="6" width="3" height="4.5" rx=".6" fill="currentColor" stroke="none"/></svg>',
    },
    {
      id: 'logic', label: '逻辑', badgeFrom: 'sideTabLogicBadge',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="10" cy="10" r="7"/><path d="m13.2 6.8-2 5-5 2 2-5 5-2Z" fill="currentColor" stroke="none"/></svg>',
    },
    {
      id: 'trade', label: '交易', badgeFrom: 'sideTabPosBadge',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 14.5 7.8 9.8l3.2 3.2L17 6.5"/><path d="M13 6.5h4v4"/></svg>',
    },
    {
      id: 'practice', label: '战绩', badgeFrom: 'sideTabPracBadge',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4h8v4.5a4 4 0 0 1-8 0V4Z"/><path d="M6 6H4a1.5 1.5 0 0 0 0 3h2M14 6h2a1.5 1.5 0 0 1 0 3h-2M10 12.5V16M7 16h6"/></svg>',
    },
    {
      id: 'qbank', label: '题库', badgeFrom: 'sideTabQbankBadge',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4" width="13" height="12" rx="2"/><path d="M7 8h6M7 12h4"/></svg>',
    },
  ];

  const state = {
    sheetOpen: false,
    moreOpen: false,
    activeTab: 'chart',
    holdTimer: null,
    holdInterval: null,
    holdDidRepeat: false,
    holdEndedAt: 0,
    syncScheduled: false,
  };

  const esc = s => window.MarketShared.esc(s);

  function triggerResizeChart() {
    if (typeof alignPanes === 'function') requestAnimationFrame(() => alignPanes());
    window.dispatchEvent(new Event('resize'));
  }

  function closeMoreSheet() {
    if (!state.moreOpen) return;
    state.moreOpen = false;
    document.body.classList.remove('mob-more-open');
    document.getElementById('mobMoreBtn')?.setAttribute('aria-expanded', 'false');
    const sheet = document.getElementById('mobMoreSheet');
    setTimeout(() => {
      if (!state.moreOpen && sheet) sheet.hidden = true;
      syncBackdrop();
    }, 240);
  }

  function closeSideSheet() {
    if (!state.sheetOpen) return;
    state.sheetOpen = false;
    state.activeTab = 'chart';
    document.body.classList.remove('mob-sheet-open');
    const side = document.getElementById('sidePanel');
    if (side) side.style.transform = '';
    syncDockActive();
    setTimeout(syncBackdrop, 240);
  }

  function closeAllSheets() {
    closeMoreSheet();
    closeSideSheet();
  }

  function syncBackdrop() {
    const bd = document.getElementById('mobBackdrop');
    if (!bd) return;
    bd.hidden = !(state.sheetOpen || state.moreOpen);
  }

  function openSideSheet(tab) {
    if (!isMobile()) return;
    if (state.moreOpen) closeMoreSheet();
    const target = ['logic', 'trade', 'practice', 'qbank', 'struct'].includes(tab) ? tab : 'logic';
    if (state.sheetOpen && state.activeTab === target) {
      closeSideSheet();
      return;
    }
    if (target === 'struct') window.LazyFeatures?.ensure('struct').catch(() => {});
    if (target === 'logic') window.LazyFeatures?.ensure('logic').catch(() => {});
    if (target === 'qbank') window.LazyFeatures?.ensure('qbank').then(() => window.QBankUI?.renderSideTab?.()).catch(() => {});
    if (typeof setSideTab === 'function') setSideTab(target);
    state.sheetOpen = true;
    state.activeTab = target;
    const bd = document.getElementById('mobBackdrop');
    if (bd) bd.hidden = false;
    const side = document.getElementById('sidePanel');
    if (side) side.style.transform = '';
    requestAnimationFrame(() => document.body.classList.add('mob-sheet-open'));
    syncDockActive();
  }

  function openMoreSheet() {
    if (!isMobile()) return;
    if (state.sheetOpen) closeSideSheet();
    if (state.moreOpen) { closeMoreSheet(); return; }
    renderMoreSheet();
    const sheet = document.getElementById('mobMoreSheet');
    const bd = document.getElementById('mobBackdrop');
    if (!sheet) return;
    state.moreOpen = true;
    sheet.hidden = false;
    if (bd) bd.hidden = false;
    document.getElementById('mobMoreBtn')?.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => document.body.classList.add('mob-more-open'));
  }

  // ---- 1. 底部主导航 Dock ----
  function renderDock() {
    const dock = document.getElementById('mobDock');
    if (!dock) return;
    dock.innerHTML = DOCK_TABS.map(t => `
      <button type="button" class="mob-dock-btn${t.id === state.activeTab ? ' active' : ''}" data-mob-tab="${t.id}" aria-label="${t.label}">
        ${t.svg}
        <span>${t.label}</span>
        ${t.badgeFrom ? `<span class="mob-dock-badge" data-mob-badge="${t.badgeFrom}"></span>` : ''}
      </button>
    `).join('');
    dock.addEventListener('click', e => {
      const btn = e.target.closest('[data-mob-tab]');
      if (!btn) return;
      const tab = btn.dataset.mobTab;
      if (tab === 'chart') closeAllSheets();
      else openSideSheet(tab);
    });
  }

  function syncDockActive() {
    const dock = document.getElementById('mobDock');
    if (!dock) return;
    const active = state.sheetOpen ? state.activeTab : 'chart';
    dock.querySelectorAll('[data-mob-tab]').forEach(b => {
      b.classList.toggle('active', b.dataset.mobTab === active);
    });
    dock.querySelectorAll('[data-mob-badge]').forEach(el => {
      const src = document.getElementById(el.dataset.mobBadge);
      el.textContent = src ? src.textContent.trim() : '';
    });
  }

  // ---- 2. 通用底部抽屉下滑关闭手势（支持抓手与标题区，随滑动动态淡出遮罩） ----
  function attachSheetDismissDrag(sheetEl, handleTargets, onClose, opts = {}) {
    if (!sheetEl || sheetEl._mobSwipeBound) return;
    sheetEl._mobSwipeBound = true;
    const isEnabled = opts.isEnabled || (() => isMobile());
    const getBackdrop = opts.getBackdrop || (() => document.getElementById('mobBackdrop'));
    const resolveHandles = () => {
      if (typeof handleTargets === 'string') return [...sheetEl.querySelectorAll(handleTargets)];
      if (Array.isArray(handleTargets)) return handleTargets.filter(Boolean);
      return handleTargets ? [handleTargets] : [];
    };
    let drag = null;
    sheetEl.addEventListener('pointerdown', e => {
      if (!isEnabled()) return;
      if (e.target.closest('button, input, select, textarea, a, [data-no-sheet-drag]')) return;
      const handles = resolveHandles();
      if (!handles.some(h => h && (h === e.target || h.contains(e.target)))) return;
      drag = { id: e.pointerId, startY: e.clientY, startT: performance.now(), dy: 0 };
      sheetEl.classList.add('mob-dragging');
      try { sheetEl.setPointerCapture(e.pointerId); } catch {}
    });
    sheetEl.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const dy = Math.max(0, e.clientY - drag.startY);
      drag.dy = dy;
      sheetEl.style.transform = `translate3d(0, ${dy}px, 0)`;
      const bd = getBackdrop();
      if (bd) {
        const ratio = Math.max(0.18, 1 - dy / Math.max(220, sheetEl.offsetHeight || 320));
        bd.style.opacity = String(ratio);
      }
    });
    const endDrag = e => {
      if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return;
      const dt = Math.max(1, performance.now() - drag.startT);
      const vel = drag.dy / dt;
      const shouldClose = drag.dy > 68 || vel > 0.45;
      sheetEl.classList.remove('mob-dragging');
      const bd = getBackdrop();
      if (bd) bd.style.opacity = '';
      drag = null;
      if (shouldClose) {
        sheetEl.style.transform = '';
        onClose?.();
      } else {
        sheetEl.style.transform = '';
      }
    };
    sheetEl.addEventListener('pointerup', endDrag);
    sheetEl.addEventListener('pointercancel', endDrag);
  }

  function setupSheetSwipe() {
    const side = document.getElementById('sidePanel');
    if (side) {
      attachSheetDismissDrag(side, '#mobSheetHandle, .side-header', () => closeSideSheet(), {
        isEnabled: () => state.sheetOpen && isMobile() && !window.matchMedia('(max-height: 500px) and (orientation: landscape) and (max-width: 960px)').matches,
      });
    }
    const more = document.getElementById('mobMoreSheet');
    if (more) {
      attachSheetDismissDrag(more, '.mob-sheet-handle, .mms-head', () => closeMoreSheet(), {
        isEnabled: () => state.moreOpen && isMobile(),
      });
    }
    // 同步 Home Hub 底部弹出面板 (.hh-sheet) 下滑关闭手势
    document.addEventListener('pointerdown', e => {
      if (!isMobile()) return;
      const sheet = e.target.closest?.('.hh-sheet');
      if (sheet && !sheet._mobSwipeBound) {
        attachSheetDismissDrag(sheet, '.hh-sheet-handle, .hh-sheet-head', () => {
          sheet.querySelector('[data-hh="close-pop"]')?.click();
        }, {
          isEnabled: () => isMobile() && !!sheet.isConnected,
          getBackdrop: () => sheet.parentElement?.querySelector('.hh-backdrop') || null,
        });
      }
    }, true);
  }

  // ---- 3. 盲测 / 复盘单手拇指操控坞 ----
  function stopHoldRepeat() {
    if (state.holdTimer) { clearTimeout(state.holdTimer); state.holdTimer = null; }
    if (state.holdInterval) { clearInterval(state.holdInterval); state.holdInterval = null; }
    if (state.holdDidRepeat) {
      state.holdEndedAt = Date.now();
      state.holdDidRepeat = false;
    }
  }

  function isTrainerActiveMode() {
    const el = document.getElementById('trainerCtl');
    return !!(el && el.style.display !== 'none');
  }
  function isReplayActiveMode() {
    const el = document.getElementById('replayCtl');
    return !!(el && el.style.display !== 'none');
  }

  function liveOpenPnlSummary() {
    try {
      if (typeof positions === 'undefined' || !Array.isArray(positions) || !positions.length) return null;
      const bar = typeof curBar === 'function' ? curBar() : null;
      if (!bar) return null;
      let matched = 0, pnl = 0, riskSum = 0;
      for (const p of positions) {
        if (typeof posLayoutOk === 'function' && !posLayoutOk(p)) continue;
        matched++;
        if (typeof pnlOf === 'function') pnl += pnlOf(p, bar.close);
        if (typeof ensureRisk === 'function') {
          const r0 = ensureRisk(p);
          if (r0 && r0 > 0) riskSum += r0;
        }
      }
      if (!matched) return null;
      const rTxt = riskSum > 0 ? `${pnl >= 0 ? '+' : ''}${(pnl / riskSum).toFixed(2)}R` : `${pnl >= 0 ? '+' : ''}${Math.round(pnl)}U`;
      return { count: matched, pnl, text: `${matched}仓 ${rTxt}` };
    } catch { return null; }
  }

  const thumbMarkup = new WeakMap();
  function syncThumbMarkup(el, html) {
    if (thumbMarkup.get(el) === html) return;
    el.innerHTML = html;
    thumbMarkup.set(el, html);
  }

  function syncThumbContents(bar, mode, statusHtml, actionsHtml, positionHtml = '') {
    // 状态刷新时保留步进按钮，避免按下与松开命中不同节点。
    if (bar.dataset.mode !== mode) {
      stopHoldRepeat();
      bar.dataset.mode = mode;
      bar.innerHTML = `<div class="mtb-status"></div><div class="mtb-actions">${actionsHtml}</div>`;
    }
    syncThumbMarkup(bar.firstElementChild, statusHtml);
    const slot = bar.querySelector('.mtb-position-action');
    if (slot) syncThumbMarkup(slot, positionHtml);
  }

  function syncThumbBar() {
    const bar = document.getElementById('mobThumbBar');
    const dock = document.getElementById('mobDock');
    const inHome = document.body.classList.contains('is-home');
    if (dock) dock.hidden = inHome;
    if (!bar) return;
    if (!isMobile() || inHome) {
      const wasActive = document.body.classList.contains('mob-active-mode');
      if (wasActive) document.body.classList.remove('mob-active-mode');
      bar.hidden = true;
      stopHoldRepeat();
      if (inHome && (state.sheetOpen || state.moreOpen)) closeAllSheets();
      if (wasActive) window.PosManager?.sync?.();
      return;
    }
    const trOn = isTrainerActiveMode();
    const rpOn = isReplayActiveMode();
    const active = trOn || rpOn;
    const prevActive = document.body.classList.contains('mob-active-mode');
    document.body.classList.toggle('mob-active-mode', active);
    bar.hidden = !active;
    if (prevActive !== active) {
      triggerResizeChart();
      window.PosManager?.sync?.();
    }
    if (!active) { stopHoldRepeat(); return; }

    // Fast path during stepping when no open positions exist and thumb bar buttons are unchanged
    const hasPos = typeof positions !== 'undefined' && Array.isArray(positions) && positions.length > 0;
    if (!hasPos && trOn) {
      const revealed0 = document.getElementById('trainerAgain')?.style.display !== 'none';
      const decOn0 = document.getElementById('trainerDecision')?.style.display !== 'none';
      const drillEl0 = document.getElementById('trainerDrillBtn');
      const drillOn0 = !!(drillEl0 && drillEl0.style.display !== 'none' && !drillEl0.disabled);
      const fastMode = revealed0 ? 'revealed' : 'trainer';
      const btnSig = `t|${revealed0?1:0}|${decOn0?1:0}|${drillOn0?1:0}`;
      if (bar.dataset.mode === fastMode && bar._mtbFlatReady && bar._mtbBtnSig === btnSig) {
        const progRaw = document.getElementById('trainerProgress')?.textContent?.trim() || '0/200';
        const progShort = progRaw.split('·')[0].trim();
        const elapsed = document.getElementById('trainerElapsed')?.textContent?.trim() || '00:00';
        const progEl = bar._mtbProgEl?.isConnected ? bar._mtbProgEl : (bar._mtbProgEl = bar.querySelector('[data-mtb-prog]'));
        const progTxt = revealed0 ? `已揭示 · ${progShort}` : progShort;
        if (progEl && progEl.textContent !== progTxt) progEl.textContent = progTxt;
        const elapsedEl = bar._mtbElapsedEl?.isConnected ? bar._mtbElapsedEl : (bar._mtbElapsedEl = bar.querySelector('[data-mtb-elapsed]'));
        if (elapsedEl && elapsedEl.textContent !== elapsed) elapsedEl.textContent = elapsed;
        return;
      }
      bar._mtbBtnSig = btnSig;
    } else if (!hasPos && rpOn) {
      const isPlaying0 = (document.getElementById('replayPlay')?.textContent || '').includes('暂停');
      const spd0 = typeof window.getReplaySpeed === 'function' ? window.getReplaySpeed() : 1;
      const rpDrillEl0 = document.getElementById('replayDrillBtn');
      const rpDrillOn0 = !!(rpDrillEl0 && rpDrillEl0.style.display !== 'none' && !rpDrillEl0.disabled);
      const btnSig = `r|${isPlaying0?1:0}|${spd0}|${rpDrillOn0?1:0}`;
      if (bar.dataset.mode === 'replay' && bar._mtbFlatReady && bar._mtbBtnSig === btnSig) {
        const dateVal = document.getElementById('replayDate')?.value || '';
        const dateShort = dateVal ? dateVal.slice(2, 10) : '选日期';
        const dTxt = bar._mtbDateTxtEl?.isConnected ? bar._mtbDateTxtEl : (bar._mtbDateTxtEl = bar.querySelector('[data-mtb-date-txt]'));
        const nextDateTxt = `📅 ${dateShort}`;
        if (dTxt && dTxt.textContent !== nextDateTxt) dTxt.textContent = nextDateTxt;
        const dInp = bar._mtbDateInpEl?.isConnected ? bar._mtbDateInpEl : (bar._mtbDateInpEl = bar.querySelector('[data-mtb-date]'));
        const nextDateVal = dateVal.slice(0, 10);
        if (dInp && dInp.value !== nextDateVal) dInp.value = nextDateVal;
        return;
      }
      bar._mtbBtnSig = btnSig;
    } else {
      bar._mtbBtnSig = '';
    }

    const pnlInfo = liveOpenPnlSummary();
    const cancelPos = typeof window.latestCancellableOpenPos === 'function' ? window.latestCancellableOpenPos() : null;
    bar._mtbFlatReady = !hasPos && !pnlInfo && !cancelPos;
    const pnlHtml = pnlInfo
      ? `<button type="button" class="mtb-pill ${pnlInfo.pnl >= 0 ? 'is-up' : 'is-dn'}" data-mtb="pos-pop" title="点击快捷减仓 / 保本 / 全平">${esc(pnlInfo.text.replace(' · ', ' '))}</button>`
      : '';
    const beOn = document.getElementById(trOn ? 'trainerBeBtn' : 'replayBeBtn')?.style.display !== 'none';
    const positionHtml = cancelPos
      ? '<button type="button" class="mtb-btn is-undo" data-mtb="cancel-open" title="当前仍在开仓同根 K 线，可无痕取消开仓">↩ 取消开仓</button>'
      : (beOn
        ? `<button type="button" class="mtb-btn is-be" data-mtb="${trOn ? 'tr-be' : 'rp-be'}">🛡 保本</button>`
        : (pnlInfo ? `<button type="button" class="mtb-btn is-pos" data-mtb="pos-pop">减/平(${pnlInfo.count})</button>` : ''));
    const tradeButtons = `
      <button type="button" class="mtb-btn is-long" data-mtb="long">做多</button>
      <button type="button" class="mtb-btn is-short" data-mtb="short">做空</button>
      <span class="mtb-position-action"></span>`;

    if (trOn) {
      const revealed = document.getElementById('trainerAgain')?.style.display !== 'none';
      const progRaw = document.getElementById('trainerProgress')?.textContent?.trim() || '0/200';
      const progShort = progRaw.split('·')[0].trim();
      const elapsed = document.getElementById('trainerElapsed')?.textContent?.trim() || '00:00';
      const decOn = document.getElementById('trainerDecision')?.style.display !== 'none';
      const drillEl = document.getElementById('trainerDrillBtn');
      const drillOn = !!(drillEl && drillEl.style.display !== 'none' && !drillEl.disabled);
      const statusHtml = revealed
        ? `<span class="mtb-pill" data-mtb-prog></span>
            <span class="mtb-pill" data-mtb-elapsed></span>
            <span class="mtb-spacer"></span>
            <button type="button" class="mtb-mini" data-mtb="practice">战绩</button>
            <button type="button" class="mtb-mini" data-mtb="trade">复盘明细</button>`
        : `<span class="mtb-pill" data-mtb-prog></span>
            ${pnlHtml || '<span class="mtb-pill" data-mtb-elapsed></span>'}
            <span class="mtb-zoom-grp" aria-label="缩放K线">
              <button type="button" class="mtb-zbtn" data-mtb="zoom-out" title="缩小K线">−</button>
              <button type="button" class="mtb-zbtn" data-mtb="zoom-in" title="放大K线">＋</button>
            </span>
            <span class="mtb-spacer"></span>
            ${drillOn ? '<button type="button" class="mtb-mini" data-mtb="tr-drill" title="下钻小周期找买点">🔬下钻</button>' : ''}
            ${decOn ? '<button type="button" class="mtb-mini" data-mtb="tr-dec">判断</button>' : ''}
            <button type="button" class="mtb-mini" data-mtb="tr-sig">⚡K</button>
            <button type="button" class="mtb-mini is-warn" data-mtb="tr-reveal">揭示</button>
            <button type="button" class="mtb-mini" data-mtb="tr-quit">弃</button>`;
      const actionsHtml = revealed
        ? `<button type="button" class="mtb-btn" data-mtb="tr-end">✕ 结束练习</button>
           <button type="button" class="mtb-btn is-next" data-mtb="tr-again">🔄 再来一局</button>`
        : `${tradeButtons}
           <button type="button" class="mtb-btn is-next" data-mtb="tr-next" title="点按前进 1 根，长按连续推进">▶ 下一根</button>`;
      syncThumbContents(bar, revealed ? 'revealed' : 'trainer', statusHtml, actionsHtml, positionHtml);
      const progEl = bar.querySelector('[data-mtb-prog]');
      const progTxt = revealed ? `已揭示 · ${progShort}` : progShort;
      if (progEl && progEl.textContent !== progTxt) progEl.textContent = progTxt;
      const elapsedEl = bar.querySelector('[data-mtb-elapsed]');
      if (elapsedEl && elapsedEl.textContent !== elapsed) elapsedEl.textContent = elapsed;
    } else {
      const dateVal = document.getElementById('replayDate')?.value || '';
      const infoRaw = document.getElementById('replayInfo')?.textContent?.trim() || '复盘中';
      const dateShort = dateVal
        ? dateVal.slice(2, 10)
        : infoRaw.split('·')[0].trim().slice(2, 10) || '选日期';
      const isPlaying = (document.getElementById('replayPlay')?.textContent || '').includes('暂停');
      const spd = typeof window.getReplaySpeed === 'function' ? window.getReplaySpeed() : 1;
      const rpDrillEl = document.getElementById('replayDrillBtn');
      const rpDrillOn = !!(rpDrillEl && rpDrillEl.style.display !== 'none' && !rpDrillEl.disabled);
      const statusHtml = `<label class="mtb-pill is-btn mtb-date-pill" title="点击跳转到任意历史日期">
            <span data-mtb-date-txt></span>
            <input type="date" class="mtb-date-inp" data-mtb-date aria-label="选择复盘日期">
          </label>
          ${pnlHtml}
          <span class="mtb-zoom-grp" aria-label="缩放K线">
            <button type="button" class="mtb-zbtn" data-mtb="zoom-out" title="缩小K线">−</button>
            <button type="button" class="mtb-zbtn" data-mtb="zoom-in" title="放大K线">＋</button>
          </span>
          <span class="mtb-spacer"></span>
          ${rpDrillOn ? '<button type="button" class="mtb-mini" data-mtb="rp-drill" title="下钻小周期找买点">🔬下钻</button>' : ''}
          <button type="button" class="mtb-mini" data-mtb="rp-play" title="${isPlaying ? '暂停播放' : '自动播放'}">${isPlaying ? '⏸' : '▶'}</button>
          <button type="button" class="mtb-mini mtb-spd" data-mtb="rp-speed" title="切换播放倍速">${spd}x</button>
          ${pnlInfo ? '' : '<button type="button" class="mtb-mini" data-mtb="trade">账本</button>'}
          <button type="button" class="mtb-mini is-warn" data-mtb="rp-exit">退出</button>`;
      syncThumbContents(bar, 'replay', statusHtml, `${tradeButtons}
        <button type="button" class="mtb-btn is-step" data-mtb="rp-prev" aria-label="上一根">◀</button>
        <button type="button" class="mtb-btn is-next" data-mtb="rp-next" title="点按前进 1 根，长按连续推进">▶ 下一根</button>`, positionHtml);
      const dTxt = bar.querySelector('[data-mtb-date-txt]');
      const nextDateTxt = `📅 ${dateShort}`;
      if (dTxt && dTxt.textContent !== nextDateTxt) dTxt.textContent = nextDateTxt;
      const dInp = bar.querySelector('[data-mtb-date]');
      const nextDateVal = dateVal.slice(0, 10);
      if (dInp && dInp.value !== nextDateVal) dInp.value = nextDateVal;
    }
  }

  function wireThumbBar() {
    const bar = document.getElementById('mobThumbBar');
    if (!bar) return;

    // 长按「▶ 下一根」连续顺滑推进（360ms 起步，每 140ms 前进 1 根）
    bar.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0) return;
      stopHoldRepeat();
      state.holdDidRepeat = false;
      const nextBtn = e.target.closest('[data-mtb="tr-next"], [data-mtb="rp-next"]');
      if (!nextBtn) return;
      const targetId = nextBtn.dataset.mtb === 'tr-next' ? 'trainerNext' : 'replayNext';
      const repeat = () => {
        const real = document.getElementById(targetId);
        if (!real || real.disabled || (targetId === 'trainerNext' && !isTrainerActiveMode())) {
          stopHoldRepeat();
          return false;
        }
        state.holdDidRepeat = true;
        real.click();
        return true;
      };
      state.holdTimer = setTimeout(() => {
        state.holdTimer = null;
        if (repeat()) state.holdInterval = setInterval(repeat, 140);
      }, 360);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => {
      bar.addEventListener(ev, stopHoldRepeat);
    });

    bar.addEventListener('change', e => {
      const inp = e.target.closest?.('[data-mtb-date]');
      if (!inp || !inp.value) return;
      if (typeof window.jumpReplayToYmd === 'function') window.jumpReplayToYmd(inp.value);
    });

    bar.addEventListener('click', e => {
      const btn = e.target.closest('[data-mtb]');
      if (!btn) return;
      const act = btn.dataset.mtb;
      if (e.detail > 0 && (state.holdDidRepeat || (Date.now() - state.holdEndedAt) < 120)) {
        state.holdDidRepeat = false;
        state.holdEndedAt = 0;
        return;
      }
      if (act === 'long') { closeAllSheets(); if (typeof qoOpen === 'function') qoOpen('多'); }
      else if (act === 'short') { closeAllSheets(); if (typeof qoOpen === 'function') qoOpen('空'); }
      else if (act === 'pos-pop') { e.stopPropagation(); if (!window.PosManager?.openQuickClose?.()) window.openQuickPosPop?.(btn); }
      else if (act === 'cancel-open') { const p = window.latestCancellableOpenPos?.(); if (p) window.cancelOpenPosition?.(p.id); }
      else if (act === 'zoom-in') window.trainerZoomBy?.(0.72);
      else if (act === 'zoom-out') window.trainerZoomBy?.(1.38);
      else if (act === 'tr-next') document.getElementById('trainerNext')?.click();
      else if (act === 'tr-be') document.getElementById('trainerBeBtn')?.click();
      else if (act === 'tr-drill') document.getElementById('trainerDrillBtn')?.click();
      else if (act === 'tr-sig') document.getElementById('trainerSignal')?.click();
      else if (act === 'tr-dec') document.getElementById('trainerDecision')?.click();
      else if (act === 'tr-reveal') document.getElementById('trainerReveal')?.click();
      else if (act === 'tr-quit') document.getElementById('trainerQuit')?.click();
      else if (act === 'tr-end') document.getElementById('trainerEnd')?.click();
      else if (act === 'tr-again') document.getElementById('trainerAgain')?.click();
      else if (act === 'rp-next') document.getElementById('replayNext')?.click();
      else if (act === 'rp-prev') document.getElementById('replayPrev')?.click();
      else if (act === 'rp-play') document.getElementById('replayPlay')?.click();
      else if (act === 'rp-speed') window.cycleReplaySpeed?.();
      else if (act === 'rp-be') document.getElementById('replayBeBtn')?.click();
      else if (act === 'rp-drill') document.getElementById('replayDrillBtn')?.click();
      else if (act === 'rp-exit') document.getElementById('replayExit')?.click();
      else if (act === 'trade' || act === 'practice') openSideSheet(act);
    });
  }

  // ---- 4. 「⋯ 更多」移动端控制中心抽屉 ----
  function ovActive(ov) {
    return !!document.querySelector(`#overlayToggle button[data-ov="${ov}"]`)?.classList.contains('active');
  }
  function ovVisible(ov) {
    const el = document.querySelector(`#overlayToggle button[data-ov="${ov}"]`);
    return !!(el && !el.hidden && el.style.display !== 'none');
  }

  function renderMoreSheet() {
    const sheet = document.getElementById('mobMoreSheet');
    if (!sheet) return;
    const isDark = (document.documentElement.dataset.theme || 'dark') === 'dark';
    const maVal = document.getElementById('maPeriods')?.value || '20,60,120';
    const rpOn = isReplayActiveMode();
    const trOn = isTrainerActiveMode();
    const indCount = document.getElementById('indicatorCount')?.textContent?.trim() || '';
    const drawCount = document.getElementById('drawCountBadge')?.textContent?.trim() || '';
    const pracCnt = document.querySelector('#practiceCount b')?.textContent?.trim() || '0';
    const covLbl = window.CoverageUI?.getSummaryLabel?.() || '历史覆盖';

    const tile = (act, ico, lbl, on = false) =>
      `<button type="button" class="mms-tile${on ? ' active' : ''}" data-mms="${act}"><span class="mms-ico">${ico}</span><span>${esc(lbl)}</span></button>`;

    sheet.innerHTML = `
      <div class="mob-sheet-handle" data-mms="close"><span></span></div>
      <div class="mms-head">
        <b>图表与模式工具</b>
        <button type="button" class="btn" data-mms="close">完成</button>
      </div>
      <div class="mms-sec">面板抽屉</div>
      <div class="mms-grid mms-grid-4">
        ${tile('side:trade', '📈', '交易', state.sheetOpen && state.activeTab === 'trade')}
        ${tile('side:practice', '🏆', '战绩', state.sheetOpen && state.activeTab === 'practice')}
        ${tile('side:logic', '🧭', '逻辑', state.sheetOpen && state.activeTab === 'logic')}
        ${tile('side:qbank', '📚', '题库', state.sheetOpen && state.activeTab === 'qbank')}
      </div>
      <div class="mms-sec">模式与工作台</div>
      <div class="mms-grid">
        ${tile('back-home', '🏠', '返回复盘首页', false)}
        ${tile('today-drill', '🎯', (() => { const p = window.PracticeGoals?.getProgress?.(); return p ? `今日一局 (${p.validSessions}/${p.goals.sessions})` : '今日一局'; })(), false)}
        ${tile('replay', '⏪', rpOn ? '退出复盘' : '进入复盘', rpOn)}
        ${tile('trainer', '🧭', trOn ? '练习进行中' : `盲测练习 (${pracCnt})`, trOn)}
        ${tile('crypto-drill', '🪙', '加密复盘', !!window.isCryptoDrillOpen?.())}
        ${tile('coverage', '◷', covLbl, false)}
        ${tile('review-calendar', '📅', '复盘日历', !!window.isReviewCalendarOpen?.())}
        ${tile('logic-studio', '📐', '逻辑工坊', false)}
        ${tile('tag-studio', '🏷', (() => { const b = document.getElementById('tagStudioBadge')?.textContent?.trim(); return b ? `标签管理 (${b})` : '标签管理'; })(), false)}
      </div>
      <div class="mms-sec">图表叠加层</div>
      <div class="mms-grid">
        ${tile('ov:ma', '〰', 'MA 均线', ovActive('ma'))}
        ${tile('ov:vol', '📊', '成交量', ovActive('vol'))}
        ${tile('ov:macd', '📉', 'MACD', ovActive('macd'))}
        ${ovVisible('earn') ? tile('ov:earn', '📅', '财报标记', ovActive('earn')) : ''}
        ${tile('ov:shelf', '▭', '极窄箱体', ovActive('shelf'))}
      </div>
      <div class="mms-ma-row">
        <span>均线周期</span>
        <input id="mobMaInput" type="text" inputmode="text" value="${esc(maVal)}" placeholder="20,60,120">
        <button type="button" class="btn" data-mms="ma-apply">应用</button>
      </div>
      <div class="mms-sec">专业工具与外观</div>
      <div class="mms-grid">
        ${tile('focus-chart', '🔍', window.isFocusChartOn?.() ? '退出纯图' : '纯图模式', !!window.isFocusChartOn?.())}
        ${tile('indicators', '📈', indCount ? `技术指标 (${indCount})` : '技术指标', !!indCount)}
        ${tile('draw', '✏️', drawCount ? `图表画线 (${drawCount})` : '图表画线', !!drawCount)}
        ${tile('fit', '⛶', '适应全图', false)}
        ${tile('theme', isDark ? '☀️' : '🌙', isDark ? '切换浅色' : '切换深色', false)}
        ${tile('snapshot', '📷', '图表快照', false)}
        ${tile('qbank-studio', '📚', (() => { const b = document.getElementById('qbankTopBadge')?.textContent?.trim(); return b ? `决策题库 (${b})` : '决策题库'; })(), false)}
        ${tile('trader-replay', '👥', '交易员回放', false)}
      </div>
      ${rpOn ? `<div class="mms-ma-row">
        <button type="button" class="btn" style="flex:1" data-mms="rp-save-qb">⭐ 典型入题库</button>
        <button type="button" class="btn" style="flex:1" data-mms="rp-save-bp">📌 保存断点</button>
      </div>
      <div class="mms-ma-row">
        <span>复盘跳日</span>
        <input id="mobReplayDateJump" type="date" value="${esc((document.getElementById('replayDate')?.value || '').slice(0, 10))}">
        <button type="button" class="btn" data-mms="rp-date-go">定位</button>
      </div>` : ''}
    `;
  }

  function ensureLandscapeSideBtn() {
    const moreBtn = document.getElementById('mobMoreBtn');
    if (!moreBtn || document.getElementById('mobLandSideBtn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'mobLandSideBtn';
    btn.className = 'btn mob-land-side-btn';
    btn.textContent = '侧栏';
    btn.title = '打开侧边抽屉（交易 / 战绩 / 逻辑 / 题库）';
    btn.setAttribute('aria-label', '打开侧边抽屉');
    btn.addEventListener('click', e => {
      e.stopPropagation();
      if (state.sheetOpen) closeSideSheet();
      else openSideSheet(state.activeTab && state.activeTab !== 'chart' ? state.activeTab : 'trade');
    });
    moreBtn.parentNode?.insertBefore(btn, moreBtn);
  }

  function wireMoreSheet() {
    ensureLandscapeSideBtn();
    document.getElementById('mobMoreBtn')?.addEventListener('click', e => {
      e.stopPropagation();
      openMoreSheet();
    });
    const sheet = document.getElementById('mobMoreSheet');
    if (!sheet) return;
    sheet.addEventListener('click', async e => {
      const btn = e.target.closest('[data-mms]');
      if (!btn) return;
      const act = btn.dataset.mms;
      if (act === 'close') { closeMoreSheet(); return; }
      if (act.startsWith('side:')) {
        const tab = act.slice(5);
        closeMoreSheet();
        setTimeout(() => openSideSheet(tab), 40);
        return;
      }
      if (act.startsWith('ov:')) {
        const ov = act.slice(3);
        const real = document.querySelector(`#overlayToggle button[data-ov="${ov}"]`);
        if (ov === 'shelf' && !window.LazyFeatures?.isLoaded('shelf')) {
          await window.LazyFeatures?.ensure('shelf');
        }
        real?.click();
        setTimeout(() => { if (state.moreOpen) renderMoreSheet(); }, 40);
        return;
      }
      if (act === 'ma-apply') {
        const mobInp = document.getElementById('mobMaInput');
        const realInp = document.getElementById('maPeriods');
        if (mobInp && realInp) {
          realInp.value = mobInp.value.trim().replace(/[，。.\s;/]+/g, ',').replace(/^,+|,+$/g, '');
          realInp.dispatchEvent(new Event('change', { bubbles: true }));
        }
        closeMoreSheet();
        return;
      }
      if (act === 'rp-save-qb') {
        closeMoreSheet();
        window.openReplayCapture?.();
        return;
      }
      if (act === 'rp-save-bp') {
        const res = window.ReplayProgress?.saveCurrentBookmark?.('');
        closeMoreSheet();
        if (res) window.showToast?.(`📌 ${res.updated ? '已更新' : '已保存'}断点：${res.item.label}`, 'ok', 1800);
        return;
      }
      if (act === 'rp-date-go') {
        const inp = document.getElementById('mobReplayDateJump');
        if (inp && inp.value) window.jumpReplayToYmd?.(inp.value);
        closeMoreSheet();
        return;
      }
      closeMoreSheet();
      if (act === 'back-home') {
        window.HomeHub?.showHome?.();
      } else if (act === 'today-drill') {
        await window.LazyFeatures?.ensure('goals');
        await window.PracticeGoals?.startTodayDrill?.();
      } else if (act === 'focus-chart') {
        window.toggleFocusChart?.();
      } else if (act === 'replay') {
        document.getElementById(isReplayActiveMode() ? 'replayExit' : 'replayBtn')?.click();
      } else if (act === 'trainer') {
        document.getElementById('trainerBtn')?.click();
      } else if (act === 'crypto-drill') {
        await window.LazyFeatures?.ensure('cryptoDrill');
        window.openCryptoDrill?.();
      } else if (act === 'coverage') {
        window.CoverageUI?.openAtlas?.({ tab: 'market' });
      } else if (act === 'review-calendar') {
        await window.LazyFeatures?.ensure('calendar');
        window.openReviewCalendar?.();
      } else if (act === 'logic-studio') {
        await window.LazyFeatures?.ensure('logic');
        window.openLogicStudio?.();
      } else if (act === 'tag-studio') {
        await window.LazyFeatures?.ensure('tags');
        window.openTagStudio?.({ tab: 'stats' });
      } else if (act === 'qbank-studio') {
        await window.LazyFeatures?.ensure('qbank');
        window.QBankUI?.openStudio?.({ tab: 'train' });
      } else if (act === 'trader-replay') {
        await window.LazyFeatures?.ensure('traderReplay');
        window.openTraderReplay?.();
      } else if (act === 'indicators') {
        await window.LazyFeatures?.ensure('indicators');
        setTimeout(() => document.getElementById('indicatorPopBtn')?.click(), 30);
      } else if (act === 'draw') {
        await window.LazyFeatures?.ensure('draw');
        setTimeout(() => document.getElementById('drawPopBtn')?.click(), 30);
      } else if (act === 'fit') {
        document.getElementById('fitBtn')?.click();
      } else if (act === 'theme') {
        document.getElementById('themeBtn')?.click();
      } else if (act === 'snapshot') {
        document.getElementById('snapshotBtn')?.click();
      }
    });
  }

  // ---- 5. 紧凑宏观折叠开关 ----
  function syncCtxToggle() {
    const strip = document.getElementById('ctxStrip');
    const tog = document.getElementById('mobCtxToggle');
    if (!strip || !tog) return;
    const hasCtx = !strip.hidden && strip.children.length > 0 && !(typeof trLocked === 'function' && trLocked());
    tog.hidden = !hasCtx;
    const open = document.body.classList.contains('mob-ctx-open');
    tog.setAttribute('aria-expanded', String(open));
    tog.textContent = open ? '收起宏观 ▴' : '宏观 ▾';
  }

  function wireCtxToggle() {
    const tog = document.getElementById('mobCtxToggle');
    if (!tog) return;
    tog.addEventListener('click', e => {
      e.stopPropagation();
      document.body.classList.toggle('mob-ctx-open');
      syncCtxToggle();
    });
  }

  // ---- 6. 统一轻量事件驱动同步（零轮询定时器） ----
  function scheduleSync() {
    if (state.syncScheduled) return;
    state.syncScheduled = true;
    requestAnimationFrame(() => {
      state.syncScheduled = false;
      syncDockActive();
      syncThumbBar();
      syncCtxToggle();
    });
  }

  function syncShellClass() {
    document.documentElement.classList.toggle('is-mobile-shell', isMobile());
  }

  function setupObservers() {
    const mo = new MutationObserver(scheduleSync);
    const OBS_IDS = ['trainerCtl', 'replayCtl', 'sideTabs', 'ctxStrip', 'jPositions'];
    let moAttached = false;
    const syncMoBinding = () => {
      const want = isMobile();
      syncShellClass();
      if (want && !moAttached) {
        for (const id of OBS_IDS) {
          const el = document.getElementById(id);
          if (el) mo.observe(el, { attributes: true, childList: true, subtree: true, characterData: true });
        }
        moAttached = true;
      } else if (!want && moAttached) {
        mo.disconnect();
        moAttached = false;
      }
    };
    syncMoBinding();

    // 监听桌面侧栏 tab 切换（例如点击「逻辑台」或「查看战绩」时自动同步移动端高亮）
    document.getElementById('sideTabs')?.addEventListener('click', e => {
      const tab = e.target.closest('[data-side-tab]')?.dataset.sideTab;
      if (tab && state.sheetOpen) {
        state.activeTab = tab;
        syncDockActive();
      }
    });

    document.getElementById('mobBackdrop')?.addEventListener('click', closeAllSheets);
    window.addEventListener('keydown', e => {
      if (window.isTopModalBlocking?.()
        || window.MirrorDrawer?.isOpen?.()
        || window.isTagStudioOpen?.() || window.isPostTradeTagOpen?.() || window.isDrillEntryOpen?.() || window.isTraderReplayOpen?.()
        || window.isEquityCurveModalOpen?.() || window.isCryptoDrillOpen?.() || window.isCoverageAtlasOpen?.()) return;
      if (e.key === 'Escape' && (state.sheetOpen || state.moreOpen)) closeAllSheets();
    });

    // 视口跨断点切换（桌面↔手机/旋转横竖屏）
    const onMq = () => {
      syncMoBinding();
      if (!isMobile()) closeAllSheets();
      scheduleSync();
      triggerResizeChart();
    };
    if (MQ.addEventListener) MQ.addEventListener('change', onMq);
    else if (MQ.addListener) MQ.addListener(onMq);
    window.addEventListener('orientationchange', () => setTimeout(onMq, 180));
  }

  function init() {
    syncShellClass();
    renderDock();
    setupSheetSwipe();
    wireThumbBar();
    wireMoreSheet();
    wireCtxToggle();
    setupObservers();
    scheduleSync();
  }

  root.MobileUX = {
    openSheet: openSideSheet,
    closeSheets: closeAllSheets,
    openMore: openMoreSheet,
    attachSheetDismissDrag,
    stopHoldRepeat,
    sync: scheduleSync,
    isMobile,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})(typeof window !== 'undefined' ? window : globalThis);
