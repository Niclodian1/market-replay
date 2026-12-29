// js/05-pos-manager.js — 全模式统一持仓管理窗（桌面端图表可拖动悬浮窗 + 移动端底部停靠条/半屏 Sheet）
// 实现冻结契约 F2：window.PosManager = { registerAdapter, setActiveMode, sync, toggle, openQuickClose, openTab, isOpen, resetPosition }
(function (root) {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const POS_STORE_KEY = 'chanlun.posWidget.pos.v2';
  const MS = () => root.MarketShared;
  const esc = s => (MS()?.esc ? MS().esc(s) : String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const isMobile = () => !!window.matchMedia?.('(max-width: 768px)')?.matches;

  function fmtLev(lev) {
    if (MS()?.fmtLev) return MS().fmtLev(lev);
    const n = Number(lev);
    if (!Number.isFinite(n) || n <= 0) return '1x';
    if (n >= 100) return `${Math.round(n)}x`;
    const s = n >= 10 ? n.toFixed(1) : n.toFixed(2);
    return `${s.replace(/\.?0+$/, '')}x`;
  }

  function fmtPx(v, prec) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const d = Number.isInteger(prec) ? prec : (Math.abs(n) >= 1000 ? 1 : Math.abs(n) >= 1 ? 2 : Math.abs(n) >= 0.01 ? 4 : 6);
    return n.toLocaleString('en-US', { maximumFractionDigits: d });
  }

  function fmtSignedU(v, d = 1) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const abs = Math.abs(n);
    const txt = abs >= 10000
      ? `${(abs / 1000).toFixed(1)}k`
      : abs.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    return `${n >= 0 ? '+' : '-'}${txt}U`;
  }

  function fmtCompactU(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    if (Math.abs(n) >= 10000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}kU`;
    return `${Math.round(n).toLocaleString('en-US')}U`;
  }

  function fmtR(r) {
    const n = Number(r);
    if (!Number.isFinite(n)) return '';
    return `${n >= 0 ? '+' : ''}${n.toFixed(2)}R`;
  }

  function loadSavedPos() {
    try {
      const raw = JSON.parse(localStorage.getItem(POS_STORE_KEY) || 'null');
      if (raw && Number.isFinite(raw.left) && Number.isFinite(raw.top)) {
        return { left: raw.left, top: raw.top };
      }
    } catch {}
    return null;
  }

  function savePos(pos) {
    try {
      if (!pos) localStorage.removeItem(POS_STORE_KEY);
      else localStorage.setItem(POS_STORE_KEY, JSON.stringify({ left: Math.round(pos.left), top: Math.round(pos.top) }));
    } catch {}
  }

  const ST = {
    adapters: new Map(),      // 'main' | 'crypto' -> adapter
    activeMode: 'main',       // 'main' | 'crypto' | null
    expanded: false,          // 桌面展开态 / 移动端 Sheet 展开态
    userCollapsed: false,     // 桌面用户手动收起标记（空仓清零）
    prevPosCount: 0,
    tab: 'positions',         // 'positions' | 'closed'
    openFormPosId: null,      // 当前展开「管理」内联表单的 posId
    openFormTab: 'sltp',      // 'sltp' | 'add' | 'close'
    quickFocusPosId: null,    // 快捷键 X 高亮的焦点仓位
    quickFocusTimer: null,
    drafts: new Map(),        // posId -> { stop, tp, slReason, addCap, addLogic, closePct, closeReason }
    savedPos: loadSavedPos(), // { left, top } 相对 boundsEl 左上角
    drag: null,
    sheetDrag: null,
    rootEl: null,
    lastStructSig: '',
    resizeWired: false,
  };

  function getAdapter() {
    if (!ST.activeMode) return null;
    return ST.adapters.get(ST.activeMode) || null;
  }

  function ensureRoot() {
    if (ST.rootEl && document.body.contains(ST.rootEl)) return ST.rootEl;
    ST.rootEl = document.getElementById('posManagerRoot');
    if (!ST.rootEl) {
      ST.rootEl = document.createElement('div');
      ST.rootEl.id = 'posManagerRoot';
      ST.rootEl.hidden = true;
      document.body.appendChild(ST.rootEl);
    }
    if (!ST.rootEl.dataset.pmWired) {
      ST.rootEl.dataset.pmWired = '1';
      ST.rootEl.addEventListener('click', onClick);
      ST.rootEl.addEventListener('input', onInput);
      ST.rootEl.addEventListener('keydown', onKeydown);
      ST.rootEl.addEventListener('pointerdown', onPointerDown);
      ST.rootEl.addEventListener('dblclick', onDblClick);
    }
    if (!ST.resizeWired) {
      ST.resizeWired = true;
      window.addEventListener('resize', () => {
        if (!ST.rootEl || ST.rootEl.hidden) return;
        if (isMobile()) renderFull();
        else applyDesktopPosition();
      });
    }
    return ST.rootEl;
  }

  function getDraft(pos) {
    const k = String(pos.id);
    if (!ST.drafts.has(k)) {
      ST.drafts.set(k, {
        stop: pos.stop != null ? String(pos.stop) : '',
        tp: pos.tp != null ? String(pos.tp) : '',
        slReason: '',
        addCap: pos.addBudget?.avail > 0 ? String(Math.floor(pos.addBudget.avail)) : '',
        addLogic: '',
        closePct: '50',
        closeReason: '',
      });
    }
    return ST.drafts.get(k);
  }

  function getBoundsRect(adapter) {
    const el = adapter?.getBoundsEl?.();
    if (el && typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      if (r.width >= 200 && r.height >= 160) return r;
    }
    return { left: 0, top: 48, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth, height: Math.max(200, window.innerHeight - 48) };
  }

  function clampToBounds(left, top, boxW, boxH, bounds) {
    const pad = 10;
    const maxL = Math.max(pad, bounds.width - boxW - pad);
    const maxT = Math.max(pad, bounds.height - boxH - pad);
    return {
      left: Math.max(pad, Math.min(maxL, left)),
      top: Math.max(pad, Math.min(maxT, top)),
    };
  }

  function isAdapterAllowed(adapter) {
    if (!adapter || !adapter.isActive?.()) return false;
    if (adapter.isOverCrypto?.()) return true;
    return !document.body.classList.contains('is-home');
  }

  function applyDesktopPosition() {
    if (isMobile()) return;
    const adapter = getAdapter();
    const box = ST.rootEl?.querySelector('.pm-float');
    if (!adapter || !box) return;
    const bounds = getBoundsRect(adapter);
    const boxRect = box.getBoundingClientRect();
    const boxW = boxRect.width || (ST.expanded ? 344 : 184);
    const boxH = boxRect.height || (ST.expanded ? 220 : 36);
    // 默认停靠图表右上角（避开右侧价格轴、顶部状态栏/图例及手动复盘定调卡，展开向左延展、收起贴齐右上角）
    const overCrypto = !!adapter.isOverCrypto?.();
    const rightPad = overCrypto ? 74 : 78;
    let defaultTop = overCrypto ? 60 : 48;
    if (!overCrypto) {
      const sbg = document.getElementById('sBgFloat');
      if (sbg && !sbg.hidden) {
        const sr = sbg.getBoundingClientRect();
        if (sr.height > 10 && sr.right > bounds.left + bounds.width * 0.5 && sr.top < bounds.top + 80) {
          defaultTop = Math.max(defaultTop, Math.min(bounds.height - boxH - 12, Math.round(sr.bottom - bounds.top + 8)));
        }
      }
    }
    const raw = ST.savedPos || { left: Math.max(10, bounds.width - boxW - rightPad), top: defaultTop };
    const cl = clampToBounds(raw.left, raw.top, boxW, boxH, bounds);
    const absL = Math.max(8, Math.min(Math.max(8, window.innerWidth - boxW - 8), bounds.left + cl.left));
    const absT = Math.max(8, Math.min(Math.max(8, window.innerHeight - boxH - 8), bounds.top + cl.top));
    box.style.left = `${Math.round(absL)}px`;
    box.style.top = `${Math.round(absT)}px`;
  }

  // ==================== 拖拽（桌面 Pointer Capture + 移动端 Sheet 下滑关闭） ====================
  function onPointerDown(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    // 移动端 Sheet 顶部把手下滑关闭
    const mobHandle = e.target.closest('[data-pm-sheet-drag]');
    if (mobHandle && isMobile()) {
      const sheet = ST.rootEl?.querySelector('.pm-mob-sheet');
      if (!sheet) return;
      const startY = e.clientY;
      mobHandle.setPointerCapture?.(e.pointerId);
      const onMove = ev => {
        const dy = Math.max(0, ev.clientY - startY);
        sheet.style.transform = `translateY(${dy}px)`;
      };
      const onEnd = ev => {
        mobHandle.removeEventListener('pointermove', onMove);
        mobHandle.removeEventListener('pointerup', onEnd);
        mobHandle.removeEventListener('pointercancel', onEnd);
        const dy = Math.max(0, ev.clientY - startY);
        sheet.style.transform = '';
        if (dy > 72) {
          ST.expanded = false;
          renderFull();
        }
      };
      mobHandle.addEventListener('pointermove', onMove);
      mobHandle.addEventListener('pointerup', onEnd);
      mobHandle.addEventListener('pointercancel', onEnd);
      return;
    }

    // 桌面端按住标题栏 / 胶囊拖拽
    if (isMobile()) return;
    const dragZone = e.target.closest('[data-pm-drag]');
    if (!dragZone || e.target.closest('button, input, select, textarea, a')) return;
    const box = ST.rootEl?.querySelector('.pm-float');
    const adapter = getAdapter();
    if (!box || !adapter) return;

    const bounds = getBoundsRect(adapter);
    const boxRect = box.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const baseL = boxRect.left - bounds.left;
    const baseT = boxRect.top - bounds.top;
    let moved = false;

    dragZone.setPointerCapture?.(e.pointerId);
    box.classList.add('is-dragging');

    const onMove = ev => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      const curRect = box.getBoundingClientRect();
      const cl = clampToBounds(baseL + dx, baseT + dy, curRect.width, curRect.height, bounds);
      ST.savedPos = cl;
      box.style.left = `${Math.round(bounds.left + cl.left)}px`;
      box.style.top = `${Math.round(bounds.top + cl.top)}px`;
    };

    const onUp = () => {
      dragZone.removeEventListener('pointermove', onMove);
      dragZone.removeEventListener('pointerup', onUp);
      dragZone.removeEventListener('pointercancel', onUp);
      box.classList.remove('is-dragging');
      if (moved) {
        savePos(ST.savedPos);
        // 阻止拖拽抬起紧接着触发胶囊点击展开
        box.dataset.pmJustDragged = String(Date.now());
      }
    };

    dragZone.addEventListener('pointermove', onMove);
    dragZone.addEventListener('pointerup', onUp);
    dragZone.addEventListener('pointercancel', onUp);
  }

  function onDblClick(e) {
    if (isMobile()) return;
    const dragZone = e.target.closest('[data-pm-drag]');
    if (!dragZone || e.target.closest('button')) return;
    resetPosition();
    root.showToast?.('✓ 仓位窗已复位至默认位置', 'info', 1500);
  }

  // ==================== 渲染持仓卡与内联表单 ====================
  function renderInlineForm(p) {
    const pid = String(p.id);
    if (String(ST.openFormPosId) !== pid) return '';
    const d = getDraft(p);
    const tab = ST.openFormTab || 'sltp';
    const availAdd = Math.max(0, Number(p.addBudget?.avail) || 0);
    const uAdd = Number(p.addBudget?.u) || 0;

    let bodyHtml = '';
    if (tab === 'sltp') {
      bodyHtml = `
        <div class="pm-f-grid">
          <label class="pm-field"><span>止损价</span>
            <input class="pm-inp tnum" type="number" step="any" data-pm-in="stop" data-pid="${esc(pid)}" value="${esc(d.stop)}" placeholder="留空清除">
          </label>
          ${p.supportsTp ? `<label class="pm-field"><span>止盈价 (TP)</span>
            <input class="pm-inp tnum" type="number" step="any" data-pm-in="tp" data-pid="${esc(pid)}" value="${esc(d.tp)}" placeholder="可选">
          </label>` : `<label class="pm-field"><span>改损理由（可选）</span>
            <input class="pm-inp" type="text" maxlength="80" data-pm-in="slReason" data-pid="${esc(pid)}" value="${esc(d.slReason)}" placeholder="如 移损锁利">
          </label>`}
        </div>
        <div class="pm-f-acts">
          ${p.canBe ? `<button type="button" class="pm-mini" data-pm="fill-be" data-pid="${esc(pid)}" data-val="${esc(p.avgEntry)}">填均价保本</button>` : ''}
          <span class="pm-spacer"></span>
          <button type="button" class="pm-mini" data-pm="close-form">收起</button>
          <button type="button" class="pm-mini is-primary" data-pm="submit-sltp" data-pid="${esc(pid)}">确认修改</button>
        </div>`;
    } else if (tab === 'add') {
      bodyHtml = `
        <div class="pm-f-hint tnum" data-pm-f="addHint:${esc(pid)}">当前浮盈 <b>${fmtSignedU(uAdd, 0)}</b> · 可加预算 <b class="${availAdd > 0 ? 'is-up' : ''}">${fmtCompactU(availAdd)}</b></div>
        <div class="pm-f-grid">
          <label class="pm-field"><span>加仓本金 U</span>
            <input class="pm-inp tnum" type="number" step="any" min="1" data-pm-in="addCap" data-pm-f="addCapInp:${esc(pid)}" data-pid="${esc(pid)}" value="${esc(d.addCap)}" placeholder="${availAdd > 0 ? Math.floor(availAdd) : '暂无可加浮盈'}">
          </label>
          <label class="pm-field"><span>加仓理由</span>
            <input class="pm-inp" type="text" maxlength="80" data-pm-in="addLogic" data-pid="${esc(pid)}" value="${esc(d.addLogic)}" placeholder="突破加仓 / 回踩加仓">
          </label>
        </div>
        <div class="pm-f-chips">
          ${availAdd > 0 ? `<button type="button" class="pm-chip" data-pm="fill-add" data-pm-f="addHalf:${esc(pid)}" data-pid="${esc(pid)}" data-val="${Math.max(1, Math.floor(availAdd * 0.5))}">加 50%</button>
            <button type="button" class="pm-chip" data-pm="fill-add" data-pm-f="addFull:${esc(pid)}" data-pid="${esc(pid)}" data-val="${Math.max(1, Math.floor(availAdd))}">加满</button>` : ''}
          ${['突破加仓', '回踩加仓', '顺势加仓'].map(r => `<button type="button" class="pm-chip" data-pm="fill-add-logic" data-pid="${esc(pid)}" data-val="${r}">${r}</button>`).join('')}
        </div>
        <div class="pm-f-acts">
          <span class="pm-spacer"></span>
          <button type="button" class="pm-mini" data-pm="close-form">收起</button>
          <button type="button" class="pm-mini is-primary" data-pm="submit-add" data-pid="${esc(pid)}"${availAdd <= 0 ? ' disabled' : ''}>确认加仓</button>
        </div>`;
    } else {
      bodyHtml = `
        <div class="pm-f-chips">
          ${[25, 33, 50, 100].map(pct => `<button type="button" class="pm-chip${String(d.closePct) === String(pct) ? ' is-on' : ''}" data-pm="fill-cpct" data-pid="${esc(pid)}" data-val="${pct}">${pct === 100 ? '全平 100%' : pct + '%'}</button>`).join('')}
        </div>
        <div class="pm-f-grid">
          <label class="pm-field"><span>平仓比例 %</span>
            <input class="pm-inp tnum" type="number" min="1" max="100" step="1" data-pm-in="closePct" data-pid="${esc(pid)}" value="${esc(d.closePct)}">
          </label>
          <label class="pm-field"><span>平仓理由（可选）</span>
            <input class="pm-inp" type="text" maxlength="80" data-pm-in="closeReason" data-pid="${esc(pid)}" value="${esc(d.closeReason)}" placeholder="目标止盈 / 结构破位">
          </label>
        </div>
        <div class="pm-f-chips">
          ${['目标止盈', '结构破位', '动能衰减', '减仓降风险'].map(r => `<button type="button" class="pm-chip" data-pm="fill-creason" data-pid="${esc(pid)}" data-val="${r}">${r}</button>`).join('')}
        </div>
        <div class="pm-f-acts">
          <span class="pm-spacer"></span>
          <button type="button" class="pm-mini" data-pm="close-form">收起</button>
          <button type="button" class="pm-mini is-danger" data-pm="submit-close" data-pid="${esc(pid)}">确认平仓</button>
        </div>`;
    }

    return `<div class="pm-form" data-pm-form="${esc(pid)}">
      <div class="pm-f-tabs" role="tablist">
        <button type="button" class="${tab === 'sltp' ? 'active' : ''}" data-pm="ftab" data-pid="${esc(pid)}" data-tab="sltp">${p.supportsTp ? '改损 / TP' : '改止损'}</button>
        <button type="button" class="${tab === 'add' ? 'active' : ''}" data-pm="ftab" data-pid="${esc(pid)}" data-tab="add">浮盈加仓${availAdd > 0 ? ' ●' : ''}</button>
        <button type="button" class="${tab === 'close' ? 'active' : ''}" data-pm="ftab" data-pid="${esc(pid)}" data-tab="close">理由平仓</button>
      </div>
      <div class="pm-f-body">${bodyHtml}</div>
    </div>`;
  }

  function renderPosCard(p, adapter) {
    const pid = String(p.id);
    const isShort = p.side === '空';
    const isUp = Number(p.pnlU) >= 0;
    const rTxt = fmtR(p.rVal);
    const formOpen = String(ST.openFormPosId) === pid;
    const isQuick = String(ST.quickFocusPosId) === pid;
    const canFocus = typeof adapter?.actions?.focusSym === 'function' && !!p.sym;
    const symStyle = p.symColor ? ` style="--pm-sym:${esc(p.symColor)}"` : '';
    const beCls = p.beProtected ? 'is-protected' : (p.beReady ? 'is-ready' : (!p.canBe ? 'is-muted' : ''));
    const beTxt = p.beProtected ? '✓ 已保本' : (p.beReady ? '🛡 推保本' : '🛡 保本');

    return `<article class="pm-card${isQuick ? ' is-quick-focus' : ''}${formOpen ? ' is-managing' : ''}" data-pm-card="${esc(pid)}">
      <div class="pm-c-top">
        <div class="pm-c-id">
          ${canFocus
            ? `<button type="button" class="pm-sym-btn"${symStyle} data-pm="focus-sym" data-sym="${esc(p.sym)}" title="切换聚焦 ${esc(p.symLabel || p.sym)}">${esc(p.symLabel || p.sym)}</button>`
            : `<b class="pm-sym-txt"${symStyle}>${esc(p.symLabel || p.sym || '当前')}</b>`}
          <span class="pm-side ${isShort ? 'is-short' : 'is-long'}">${isShort ? '空' : '多'}${p.adds > 0 ? '+' + p.adds : ''}</span>
          <span class="pm-lev tnum" title="以损定杠杆自动计算">${esc(fmtLev(p.leverage))}</span>
          <span class="pm-margin tnum" data-pm-f="margin:${esc(pid)}">${fmtCompactU(p.margin)}</span>
        </div>
        <div class="pm-c-pnl tnum ${isUp ? 'is-up' : 'is-down'}" data-pm-f="pnl:${esc(pid)}">
          <b>${fmtSignedU(p.pnlU, 1)}</b>${rTxt ? `<small>${esc(rTxt)}</small>` : ''}
        </div>
      </div>
      <div class="pm-c-meta tnum">
        <span data-pm-f="px:${esc(pid)}">${fmtPx(p.avgEntry, p.prec)} → ${fmtPx(p.curPrice, p.prec)}</span>
        <span class="pm-sltp" data-pm-f="sltp:${esc(pid)}">SL ${p.stop != null ? fmtPx(p.stop, p.prec) : '未设'}${p.supportsTp && p.tp != null ? ` · TP ${fmtPx(p.tp, p.prec)}` : ''}</span>
      </div>
      <div class="pm-c-acts">
        ${p.canCancel ? `<button type="button" class="pm-act is-cancel" data-pm="cancel" data-pid="${esc(pid)}" title="开仓当根撤单，退回保证金">↩ 撤单</button>` : ''}
        <button type="button" class="pm-act is-be ${beCls}" data-pm="be" data-pid="${esc(pid)}" data-pm-f="be:${esc(pid)}"${p.beProtected || !p.canBe ? ' disabled' : ''}>${beTxt}${isQuick && !p.beProtected && p.canBe ? ' <kbd>E</kbd>' : ''}</button>
        <button type="button" class="pm-act" data-pm="reduce" data-pid="${esc(pid)}" data-ratio="0.3333333">减1/3${isQuick ? ' <kbd>1</kbd>' : ''}</button>
        <button type="button" class="pm-act" data-pm="reduce" data-pid="${esc(pid)}" data-ratio="0.5">减半${isQuick ? ' <kbd>2</kbd>' : ''}</button>
        <button type="button" class="pm-act is-close" data-pm="reduce" data-pid="${esc(pid)}" data-ratio="1">全平${isQuick ? ' <kbd>X</kbd>' : ''}</button>
        <button type="button" class="pm-act is-more${formOpen ? ' active' : ''}" data-pm="toggle-form" data-pid="${esc(pid)}">管理 ${formOpen ? '▴' : '▾'}</button>
      </div>
      ${renderInlineForm(p)}
    </article>`;
  }

  function renderClosedList(trades, adapter) {
    if (!trades.length) {
      return `<div class="pm-empty">本局暂无已平仓成交</div>`;
    }
    const rows = trades.slice().reverse().slice(0, 40).map(tr => {
      const isShort = tr.side === '空';
      const isUp = Number(tr.pnlU) >= 0;
      const rTxt = fmtR(tr.rFinal);
      const ratioTxt = tr.partial && tr.ratio < 0.99 ? ` ${Math.round(tr.ratio * 100)}%` : '';
      return `<div class="pm-tr-row">
        <div class="pm-tr-l">
          <span class="pm-side ${isShort ? 'is-short' : 'is-long'}">${isShort ? '空' : '多'}</span>
          <b>${esc(tr.symLabel || tr.sym || '')}</b>
          <span class="pm-tr-px tnum">${fmtPx(tr.entry)} → ${fmtPx(tr.exitPrice)}${ratioTxt}</span>
        </div>
        <div class="pm-tr-r tnum">
          <b class="${isUp ? 'is-up' : 'is-down'}">${fmtSignedU(tr.pnlU, 1)}${rTxt ? ` (${rTxt})` : ''}</b>
          ${tr.exitReason ? `<small>${esc(tr.exitReason)}</small>` : ''}
        </div>
      </div>`;
    }).join('');
    const histBtn = typeof adapter?.actions?.openHistory === 'function'
      ? `<button type="button" class="pm-hist-link" data-pm="open-history">查看完整战绩与明细 ↗</button>`
      : '';
    return `<div class="pm-tr-list">${rows}</div>${histBtn}`;
  }

  function buildBodyHtml(adapter, acct, posList, closedList) {
    const canBeAny = posList.some(p => p.canBe && !p.beProtected);
    const totalPnl = posList.reduce((a, p) => a + (Number(p.pnlU) || 0), 0);
    const totalPnlCls = totalPnl >= 0 ? 'is-up' : 'is-down';

    const tabsHtml = `
      <div class="pm-tabs">
        <div class="pm-seg" role="tablist">
          <button type="button" class="${ST.tab === 'positions' ? 'active' : ''}" data-pm="tab" data-val="positions">持仓 <b class="tnum">${posList.length}</b></button>
          <button type="button" class="${ST.tab === 'closed' ? 'active' : ''}" data-pm="tab" data-val="closed">本局成交 <b class="tnum">${closedList.length}</b></button>
        </div>
        <div class="pm-acct tnum" data-pm-f="acct">
          <span>净值 <b>${fmtCompactU(acct.equity)}</b></span>
          <span>可用 <b>${fmtCompactU(acct.avail)}</b></span>
        </div>
      </div>`;

    if (ST.tab === 'closed') {
      return `${tabsHtml}<div class="pm-body">${renderClosedList(closedList, adapter)}</div>`;
    }

    const bulkBar = posList.length > 1
      ? `<div class="pm-bulk">
           <span class="tnum">合计浮盈 <b class="${totalPnlCls}" data-pm-f="sumPnl">${fmtSignedU(totalPnl, 1)}</b></span>
           <button type="button" class="pm-mini${canBeAny ? ' is-be-ready' : ''}" data-pm="be-all"${canBeAny ? '' : ' disabled'}>🛡 全部保本</button>
         </div>`
      : '';

    const cardsHtml = posList.length
      ? posList.map(p => renderPosCard(p, adapter)).join('')
      : `<div class="pm-empty">当前空仓 · 按 <kbd>B</kbd> 做多 / <kbd>S</kbd> 做空（以损定杠杆自动算仓）</div>`;

    return `${tabsHtml}<div class="pm-body">${bulkBar}<div class="pm-cards">${cardsHtml}</div></div>`;
  }

  function structSignature(adapter, posList, closedList) {
    const mob = isMobile() ? 'M' : 'D';
    const overC = adapter.isOverCrypto?.() ? 'C' : 'N';
    const pSig = posList.map(p => `${p.id}:${p.side}:${p.adds}:${p.canCancel ? 1 : 0}:${p.supportsTp ? 1 : 0}:${p.beProtected ? 2 : (p.canBe ? 1 : 0)}:${p.beReady ? 1 : 0}:${(p.addBudget?.avail || 0) > 0 ? 1 : 0}`).join(',');
    return `${mob}|${overC}|${ST.activeMode}|${ST.expanded ? 1 : 0}|${ST.tab}|${ST.openFormPosId ?? ''}|${ST.openFormTab}|${ST.quickFocusPosId ?? ''}|${closedList.length}|${pSig}`;
  }

  const _prevPnlMap = new Map();
  let _prevTotalPnl = null;

  function patchLiveMetrics(acct, posList) {
    const rootEl = ST.rootEl;
    if (!rootEl) return;
    const totalPnl = posList.reduce((a, p) => a + (Number(p.pnlU) || 0), 0);
    const totalPnlCls = totalPnl >= 0 ? 'is-up' : 'is-down';
    const totalDelta = _prevTotalPnl != null ? totalPnl - _prevTotalPnl : 0;
    _prevTotalPnl = posList.length ? totalPnl : null;

    // 桌面折叠胶囊或标题栏数字
    const pillSummary = rootEl.querySelector('[data-pm-f="pillSummary"]');
    if (pillSummary) {
      if (posList.length) {
        const firstR = posList.length === 1 ? fmtR(posList[0].rVal) : '';
        pillSummary.className = `pm-pill-pnl tnum ${totalPnlCls}`;
        pillSummary.textContent = `${fmtSignedU(totalPnl, 0)}${firstR ? ` (${firstR})` : ''}`;
        if (Math.abs(totalDelta) >= 0.5) root.uiMotion?.pulseNum?.(pillSummary, totalDelta > 0 ? 'up' : 'down');
      } else {
        pillSummary.className = 'pm-pill-pnl tnum';
        pillSummary.textContent = fmtCompactU(acct.equity);
      }
    }

    const acctEl = rootEl.querySelector('[data-pm-f="acct"]');
    if (acctEl) {
      acctEl.innerHTML = `<span>净值 <b>${fmtCompactU(acct.equity)}</b></span><span>可用 <b>${fmtCompactU(acct.avail)}</b></span>`;
    }

    const sumPnlEl = rootEl.querySelector('[data-pm-f="sumPnl"]');
    if (sumPnlEl) {
      sumPnlEl.className = totalPnlCls;
      sumPnlEl.textContent = fmtSignedU(totalPnl, 1);
      if (Math.abs(totalDelta) >= 0.5) root.uiMotion?.pulseNum?.(sumPnlEl, totalDelta > 0 ? 'up' : 'down');
    }

    // 移动端停靠条实时刷新
    const mobSummary = rootEl.querySelector('[data-pm-f="mobSummary"]');
    if (mobSummary && posList.length) {
      const p0 = posList[0];
      const rTxt = fmtR(p0.rVal);
      const shortSym = String(p0.symLabel || p0.sym || '持仓').replace(/\s*#\d+$/, '');
      mobSummary.innerHTML = posList.length === 1
        ? `<b>${esc(shortSym)}</b> <span class="pm-side ${p0.side === '空' ? 'is-short' : 'is-long'}">${p0.side}</span> <span class="pm-lev tnum">${esc(fmtLev(p0.leverage))}</span> <b class="tnum ${Number(p0.pnlU) >= 0 ? 'is-up' : 'is-down'}">${fmtSignedU(p0.pnlU, 0)}${rTxt ? ` (${rTxt})` : ''}</b>`
        : `<b>${posList.length} 笔持仓</b> · <b class="tnum ${totalPnlCls}">${fmtSignedU(totalPnl, 0)}</b>`;
    }

    for (const p of posList) {
      const pid = String(p.id);
      const curPnl = Number(p.pnlU) || 0;
      const prevPnl = _prevPnlMap.get(pid);
      _prevPnlMap.set(pid, curPnl);
      const isUp = curPnl >= 0;
      const pnlEl = rootEl.querySelector(`[data-pm-f="pnl:${CSS.escape(pid)}"]`);
      if (pnlEl) {
        const rTxt = fmtR(p.rVal);
        pnlEl.className = `pm-c-pnl tnum ${isUp ? 'is-up' : 'is-down'}`;
        pnlEl.innerHTML = `<b>${fmtSignedU(curPnl, 1)}</b>${rTxt ? `<small>${esc(rTxt)}</small>` : ''}`;
        if (prevPnl != null && Math.abs(curPnl - prevPnl) >= 0.5) {
          root.uiMotion?.pulseNum?.(pnlEl, curPnl > prevPnl ? 'up' : 'down');
        }
      }
      const pxEl = rootEl.querySelector(`[data-pm-f="px:${CSS.escape(pid)}"]`);
      if (pxEl) pxEl.textContent = `${fmtPx(p.avgEntry, p.prec)} → ${fmtPx(p.curPrice, p.prec)}`;
      const slEl = rootEl.querySelector(`[data-pm-f="sltp:${CSS.escape(pid)}"]`);
      if (slEl) slEl.textContent = `SL ${p.stop != null ? fmtPx(p.stop, p.prec) : '未设'}${p.supportsTp && p.tp != null ? ` · TP ${fmtPx(p.tp, p.prec)}` : ''}`;
      const mEl = rootEl.querySelector(`[data-pm-f="margin:${CSS.escape(pid)}"]`);
      if (mEl) mEl.textContent = fmtCompactU(p.margin);
      if (String(ST.openFormPosId) === pid && ST.openFormTab === 'add') {
        const availAdd = Math.max(0, Number(p.addBudget?.avail) || 0);
        const uAdd = Number(p.addBudget?.u ?? p.pnlU) || 0;
        const hintEl = rootEl.querySelector(`[data-pm-f="addHint:${CSS.escape(pid)}"]`);
        if (hintEl) {
          hintEl.innerHTML = `当前浮盈 <b>${fmtSignedU(uAdd, 0)}</b> · 可加预算 <b class="${availAdd > 0 ? 'is-up' : ''}">${fmtCompactU(availAdd)}</b>`;
        }
        const halfBtn = rootEl.querySelector(`[data-pm-f="addHalf:${CSS.escape(pid)}"]`);
        if (halfBtn) halfBtn.dataset.val = String(Math.max(1, Math.floor(availAdd * 0.5)));
        const fullBtn = rootEl.querySelector(`[data-pm-f="addFull:${CSS.escape(pid)}"]`);
        if (fullBtn) fullBtn.dataset.val = String(Math.max(1, Math.floor(availAdd)));
        const capInp = rootEl.querySelector(`[data-pm-f="addCapInp:${CSS.escape(pid)}"]`);
        if (capInp) capInp.placeholder = availAdd > 0 ? String(Math.floor(availAdd)) : '暂无可加浮盈';
      }
    }
  }

  function renderFull(force = false) {
    const rootEl = ensureRoot();
    const adapter = getAdapter();
    const active = isAdapterAllowed(adapter);

    if (!active) {
      rootEl.hidden = true;
      rootEl.innerHTML = '';
      ST.lastStructSig = '';
      document.body.classList.remove('pm-mob-strip-on', 'pm-mob-sheet-open');
      return;
    }

    const acct = adapter.getAccount?.() || { equity: 0, avail: 0, capital0: 100000, label: '持仓管理' };
    const posList = adapter.getPositions?.() || [];
    const closedList = adapter.getClosedTrades?.() || [];
    const overCrypto = !!adapter.isOverCrypto?.();

    // 清理已平仓的表单与草稿
    const liveIds = new Set(posList.map(p => String(p.id)));
    if (ST.openFormPosId != null && !liveIds.has(String(ST.openFormPosId))) {
      ST.openFormPosId = null;
    }
    for (const k of ST.drafts.keys()) {
      if (!liveIds.has(k)) ST.drafts.delete(k);
    }

    // 桌面端：0 -> >0 新开仓自动展开悬浮窗；回到空仓时重置 userCollapsed
    if (!isMobile()) {
      if (posList.length > 0 && ST.prevPosCount === 0 && !ST.userCollapsed) {
        ST.expanded = true;
      } else if (posList.length === 0) {
        ST.userCollapsed = false;
      }
    } else if (posList.length === 0 && ST.prevPosCount > 0 && ST.tab === 'positions') {
      ST.expanded = false;
    }
    ST.prevPosCount = posList.length;

    rootEl.hidden = false;
    rootEl.classList.toggle('is-over-crypto', overCrypto);
    rootEl.classList.toggle('is-mobile', isMobile());

    const sig = structSignature(adapter, posList, closedList);
    if (!force && sig === ST.lastStructSig && rootEl.firstElementChild) {
      patchLiveMetrics(acct, posList);
      if (!isMobile()) applyDesktopPosition();
      return;
    }
    ST.lastStructSig = sig;

    const totalPnl = posList.reduce((a, p) => a + (Number(p.pnlU) || 0), 0);
    const totalPnlCls = totalPnl >= 0 ? 'is-up' : 'is-down';

    if (isMobile()) {
      // 移动端两段式：无阻挡悬浮窗；有持仓停靠底部 42px 条，点击拉起半屏 Sheet
      const showStrip = posList.length > 0 && !ST.expanded;
      document.body.classList.toggle('pm-mob-strip-on', showStrip && !overCrypto);
      document.body.classList.toggle('pm-mob-sheet-open', ST.expanded);

      const p0 = posList[0];
      const canBe0 = posList.some(p => p.canBe && !p.beProtected);
      const rTxt0 = p0 ? fmtR(p0.rVal) : '';
      const shortSym0 = p0 ? String(p0.symLabel || p0.sym || '持仓').replace(/\s*#\d+$/, '') : '持仓';
      const stripSummary = posList.length === 1
        ? `<b>${esc(shortSym0)}</b> <span class="pm-side ${p0.side === '空' ? 'is-short' : 'is-long'}">${p0.side}</span> <span class="pm-lev tnum">${esc(fmtLev(p0.leverage))}</span> <b class="tnum ${Number(p0.pnlU) >= 0 ? 'is-up' : 'is-down'}">${fmtSignedU(p0.pnlU, 0)}${rTxt0 ? ` (${rTxt0})` : ''}</b>`
        : `<b>${posList.length} 笔持仓</b> · <b class="tnum ${totalPnlCls}">${fmtSignedU(totalPnl, 0)}</b>`;

      const stripHtml = showStrip
        ? `<div class="pm-mob-strip${overCrypto ? ' is-crypto' : ''}" data-pm="expand-mob">
             <div class="pm-ms-left" data-pm-f="mobSummary">${stripSummary}</div>
             <div class="pm-ms-acts">
               ${canBe0 ? `<button type="button" class="pm-mini is-be-ready" data-pm="be-all">保本</button>` : ''}
               <button type="button" class="pm-mini is-primary" data-pm="expand-mob">平仓 ▴</button>
             </div>
           </div>`
        : '';

      const icoBag = MS()?.ico ? MS().ico('briefcase') : '';
      const sheetHtml = ST.expanded
        ? `<div class="pm-mob-backdrop" data-pm="collapse"></div>
           <section class="pm-mob-sheet" role="dialog" aria-label="持仓管理">
             <div class="pm-sheet-handle" data-pm-sheet-drag aria-label="下滑收起"><span></span></div>
             <div class="pm-head">
               <div class="pm-h-left"><b>${icoBag} ${esc(acct.label || '持仓管理')}</b></div>
               <button type="button" class="pm-icon" data-pm="collapse" aria-label="收起">✕</button>
             </div>
             ${buildBodyHtml(adapter, acct, posList, closedList)}
           </section>`
        : '';

      rootEl.innerHTML = stripHtml + sheetHtml;
      return;
    }

    // 桌面端：图表可拖动悬浮仓位窗 / 紧凑胶囊
    document.body.classList.remove('pm-mob-strip-on', 'pm-mob-sheet-open');
    const icoBag = MS()?.ico ? MS().ico('briefcase') : '';

    if (!ST.expanded) {
      const firstR = posList.length === 1 ? fmtR(posList[0].rVal) : '';
      const labelTxt = posList.length ? `${icoBag} ${posList.length}仓` : `${icoBag} 空仓`;
      const valTxt = posList.length
        ? `${fmtSignedU(totalPnl, 0)}${firstR ? ` (${firstR})` : ''}`
        : fmtCompactU(acct.equity);
      rootEl.innerHTML = `
        <div class="pm-float pm-pill${posList.length ? ' has-pos' : ''}" data-pm-drag title="拖动 · 单击展开 (V) · 双击复位">
          <button type="button" class="pm-pill-btn" data-pm="expand">
            <span class="pm-pill-lbl">${labelTxt}</span>
            <span class="pm-pill-pnl tnum ${posList.length ? totalPnlCls : ''}" data-pm-f="pillSummary">${valTxt}</span>
            <span class="pm-pill-kbd">V</span>
          </button>
        </div>`;
      applyDesktopPosition();
      return;
    }

    rootEl.innerHTML = `
      <section class="pm-float pm-panel" role="dialog" aria-label="悬浮持仓管理窗">
        <header class="pm-head" data-pm-drag title="拖动 · 双击复位">
          <div class="pm-h-left">
            <span class="pm-drag-dots" aria-hidden="true">⋮⋮</span>
            <b>${icoBag} ${esc(acct.label || '持仓管理')}</b>
            <kbd class="pm-kbd">V</kbd>
          </div>
          <div class="pm-h-acts">
            <button type="button" class="pm-icon" data-pm="reset-pos" title="复位位置">⌖</button>
            <button type="button" class="pm-icon" data-pm="collapse" title="收起 (V)">−</button>
          </div>
        </header>
        ${buildBodyHtml(adapter, acct, posList, closedList)}
      </section>`;
    applyDesktopPosition();
  }

  // ==================== 交互处理 ====================
  function onInput(e) {
    const el = e.target;
    const field = el?.dataset?.pmIn;
    const pid = el?.dataset?.pid;
    if (!field || !pid) return;
    const d = ST.drafts.get(pid) || {};
    d[field] = el.value;
    ST.drafts.set(pid, d);
  }

  function onKeydown(e) {
    const form = e.target.closest?.('[data-pm-form]');
    if (!form) return;
    const pid = form.dataset.pmForm;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      ST.openFormPosId = null;
      renderFull();
      return;
    }
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      if (ST.openFormTab === 'sltp') submitSltp(pid);
      else if (ST.openFormTab === 'add') submitAdd(pid);
      else if (ST.openFormTab === 'close') submitClose(pid);
    }
  }

  function submitSltp(pid) {
    const adapter = getAdapter();
    if (!adapter?.actions?.updateStopTp) return;
    const d = ST.drafts.get(String(pid)) || {};
    const stopRaw = String(d.stop ?? '').trim();
    const tpRaw = String(d.tp ?? '').trim();
    const stop = stopRaw === '' ? null : Number(stopRaw);
    const tp = tpRaw === '' ? null : Number(tpRaw);
    const ok = adapter.actions.updateStopTp(pid, { stop, tp, reason: String(d.slReason || '').trim() });
    if (ok !== false) {
      ST.openFormPosId = null;
      ST.drafts.delete(String(pid));
      renderFull();
    }
  }

  function submitAdd(pid) {
    const adapter = getAdapter();
    if (!adapter?.actions?.add) return;
    const d = ST.drafts.get(String(pid)) || {};
    const cap = Number(d.addCap);
    const ok = adapter.actions.add(pid, { capital: cap, logic: String(d.addLogic || '').trim() });
    if (ok !== false) {
      ST.openFormPosId = null;
      ST.drafts.delete(String(pid));
      renderFull();
    }
  }

  function submitClose(pid) {
    const adapter = getAdapter();
    if (!adapter?.actions?.reduce) return;
    const d = ST.drafts.get(String(pid)) || {};
    const pct = Math.max(1, Math.min(100, Number(d.closePct) || 100));
    const ratio = pct >= 99.5 ? 1 : +(pct / 100).toFixed(4);
    const ok = adapter.actions.reduce(pid, ratio, String(d.closeReason || '').trim() || undefined);
    if (ok !== false) {
      ST.openFormPosId = null;
      ST.drafts.delete(String(pid));
      renderFull();
    }
  }

  function onClick(e) {
    const adapter = getAdapter();
    if (!adapter) return;
    const el = e.target.closest('[data-pm]');
    if (!el) return;
    const act = el.dataset.pm;
    const pid = el.dataset.pid;

    // 阻止拖拽刚结束误触胶囊展开
    const floatEl = ST.rootEl?.querySelector('.pm-float');
    if (act === 'expand' && floatEl?.dataset.pmJustDragged && Date.now() - Number(floatEl.dataset.pmJustDragged) < 220) {
      return;
    }

    if (act === 'expand' || act === 'expand-mob') {
      ST.expanded = true;
      ST.userCollapsed = false;
      renderFull();
      return;
    }
    if (act === 'collapse') {
      ST.expanded = false;
      ST.userCollapsed = true;
      ST.openFormPosId = null;
      renderFull();
      return;
    }
    if (act === 'reset-pos') {
      resetPosition();
      root.showToast?.('✓ 仓位窗已复位', 'info', 1400);
      return;
    }
    if (act === 'tab') {
      ST.tab = el.dataset.val === 'closed' ? 'closed' : 'positions';
      renderFull();
      return;
    }
    if (act === 'focus-sym') {
      adapter.actions?.focusSym?.(el.dataset.sym);
      return;
    }
    if (act === 'open-history') {
      adapter.actions?.openHistory?.();
      return;
    }
    if (act === 'be-all') {
      e.stopPropagation();
      adapter.actions?.pushBeAll?.();
      sync();
      return;
    }
    if (act === 'be' && pid != null) {
      adapter.actions?.pushBe?.(pid);
      sync();
      return;
    }
    if (act === 'cancel' && pid != null) {
      adapter.actions?.cancel?.(pid);
      sync();
      return;
    }
    if (act === 'reduce' && pid != null) {
      const ratio = Number(el.dataset.ratio) || 1;
      adapter.actions?.reduce?.(pid, ratio);
      sync();
      return;
    }
    if (act === 'toggle-form' && pid != null) {
      if (String(ST.openFormPosId) === String(pid)) {
        ST.openFormPosId = null;
      } else {
        ST.openFormPosId = pid;
        ST.openFormTab = 'sltp';
        const pos = (adapter.getPositions?.() || []).find(p => String(p.id) === String(pid));
        if (pos) {
          ST.drafts.delete(String(pid));
          getDraft(pos);
        }
      }
      renderFull();
      return;
    }
    if (act === 'close-form') {
      ST.openFormPosId = null;
      renderFull();
      return;
    }
    if (act === 'ftab' && pid != null) {
      ST.openFormPosId = pid;
      ST.openFormTab = el.dataset.tab || 'sltp';
      renderFull();
      return;
    }
    if (act === 'fill-be' && pid != null) {
      const d = ST.drafts.get(String(pid)) || {};
      d.stop = el.dataset.val || '';
      d.slReason = '一键推保本';
      ST.drafts.set(String(pid), d);
      renderFull(true);
      return;
    }
    if (act === 'fill-add' && pid != null) {
      const d = ST.drafts.get(String(pid)) || {};
      d.addCap = el.dataset.val || '';
      ST.drafts.set(String(pid), d);
      renderFull(true);
      return;
    }
    if (act === 'fill-add-logic' && pid != null) {
      const d = ST.drafts.get(String(pid)) || {};
      d.addLogic = el.dataset.val || '';
      ST.drafts.set(String(pid), d);
      renderFull(true);
      return;
    }
    if (act === 'fill-cpct' && pid != null) {
      const d = ST.drafts.get(String(pid)) || {};
      d.closePct = el.dataset.val || '50';
      ST.drafts.set(String(pid), d);
      renderFull(true);
      return;
    }
    if (act === 'fill-creason' && pid != null) {
      const d = ST.drafts.get(String(pid)) || {};
      d.closeReason = el.dataset.val || '';
      ST.drafts.set(String(pid), d);
      renderFull(true);
      return;
    }
    if (act === 'submit-sltp' && pid != null) { submitSltp(pid); return; }
    if (act === 'submit-add' && pid != null) { submitAdd(pid); return; }
    if (act === 'submit-close' && pid != null) { submitClose(pid); return; }
  }

  // ==================== 契约 F2 公开 API ====================
  function registerAdapter(modeKey, adapter) {
    if (!modeKey || !adapter) return;
    ST.adapters.set(String(modeKey), adapter);
    if (ST.activeMode === String(modeKey)) sync();
  }

  function setActiveMode(modeKey) {
    const next = modeKey ? String(modeKey) : null;
    if (ST.activeMode !== next) {
      ST.activeMode = next;
      ST.openFormPosId = null;
      ST.quickFocusPosId = null;
      ST.lastStructSig = '';
      ST.prevPosCount = 0;
      ST.userCollapsed = false;
      ST.expanded = false;
    }
    sync();
  }

  function sync() {
    renderFull();
  }

  function toggle(forceOpen) {
    const adapter = getAdapter();
    if (!isAdapterAllowed(adapter)) return false;
    const next = typeof forceOpen === 'boolean' ? forceOpen : !ST.expanded;
    ST.expanded = next;
    ST.userCollapsed = !next;
    if (!next) ST.openFormPosId = null;
    renderFull();
    return ST.expanded;
  }

  function clearQuickFocus(rerender = true) {
    clearTimeout(ST.quickFocusTimer);
    if (ST.quickFocusPosId == null) return;
    ST.quickFocusPosId = null;
    if (rerender) renderFull();
    else ST.rootEl?.querySelectorAll('.pm-card.is-quick-focus').forEach(c => c.classList.remove('is-quick-focus'));
  }

  function armQuickFocusTimer() {
    clearTimeout(ST.quickFocusTimer);
    ST.quickFocusTimer = setTimeout(() => {
      clearQuickFocus(true);
    }, 4500);
  }

  function openQuickClose(opts = {}) {
    const adapter = getAdapter();
    if (!isAdapterAllowed(adapter)) return false;
    const posList = adapter.getPositions?.() || [];
    if (!posList.length) {
      root.showToast?.('当前无持仓可平', 'info', 1400);
      return false;
    }
    const preferredSym = opts && typeof opts === 'object' ? opts.preferredSym : null;
    const target = (preferredSym && posList.find(p => String(p.sym) === String(preferredSym))) || posList[0];
    ST.expanded = true;
    ST.userCollapsed = false;
    ST.tab = 'positions';
    ST.quickFocusPosId = target.id;
    armQuickFocusTimer();
    renderFull();
    const card = ST.rootEl?.querySelector(`[data-pm-card="${CSS.escape(String(target.id))}"]`);
    card?.scrollIntoView?.({ block: 'nearest' });
    return true;
  }

  if (typeof document !== 'undefined' && !root.__pmQuickKeyBound) {
    root.__pmQuickKeyBound = true;
    document.addEventListener('keydown', e => {
      if (ST.quickFocusPosId == null || !isOpen()) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable)) return;
      if (root.uiDialog?.isOpen?.() || root.isSymPaletteOpen?.() || root.isKbdModalOpen?.()) return;
      const adapter = getAdapter();
      if (!isAdapterAllowed(adapter)) { clearQuickFocus(false); return; }
      const posList = adapter.getPositions?.() || [];
      if (!posList.length) { clearQuickFocus(false); return; }
      const idx = posList.findIndex(p => String(p.id) === String(ST.quickFocusPosId));
      const cur = idx >= 0 ? posList[idx] : posList[0];
      const k = String(e.key || '').toLowerCase();

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        clearQuickFocus(true);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (posList.length > 1) {
          e.preventDefault();
          e.stopImmediatePropagation();
          const nextIdx = (Math.max(0, idx) + (e.key === 'ArrowDown' ? 1 : -1) + posList.length) % posList.length;
          ST.quickFocusPosId = posList[nextIdx].id;
          armQuickFocusTimer();
          renderFull();
          ST.rootEl?.querySelector(`[data-pm-card="${CSS.escape(String(ST.quickFocusPosId))}"]`)?.scrollIntoView?.({ block: 'nearest' });
        }
        return;
      }
      if (k === '1' || k === '2' || k === 'x' || e.key === 'Enter' || k === 'e') {
        e.preventDefault();
        e.stopImmediatePropagation();
        const pid = cur.id;
        if (k === 'e') {
          if (!cur.beProtected && cur.canBe) adapter.actions?.pushBe?.(pid);
          armQuickFocusTimer();
          sync();
          return;
        }
        const ratio = k === '1' ? (1 / 3) : (k === '2' ? 0.5 : 1);
        adapter.actions?.reduce?.(pid, ratio);
        if (ratio >= 1) clearQuickFocus(false);
        else armQuickFocusTimer();
        sync();
      }
    }, true);
  }

  function openTab(tab) {
    const adapter = getAdapter();
    if (!isAdapterAllowed(adapter)) return false;
    ST.tab = tab === 'closed' ? 'closed' : 'positions';
    ST.expanded = true;
    ST.userCollapsed = false;
    renderFull();
    return true;
  }

  function isOpen() {
    return !!(ST.expanded && ST.rootEl && !ST.rootEl.hidden);
  }

  function resetPosition() {
    ST.savedPos = null;
    savePos(null);
    applyDesktopPosition();
  }

  root.PosManager = {
    registerAdapter,
    setActiveMode,
    sync,
    toggle,
    openQuickClose,
    openTab,
    isOpen,
    resetPosition,
  };
})(typeof window !== 'undefined' ? window : globalThis);
