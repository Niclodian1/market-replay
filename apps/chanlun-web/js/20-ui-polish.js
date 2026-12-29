// js/20-ui-polish.js — 全站前端交互精修与统一动效层:
//   1) 统一 Apple 级状态变化动效原语 (window.uiMotion): 可打断弹层/浮层、滑动指示胶囊、FLIP、轻抖动、数值轻闪
//   2) 独立浮动 Toast 通知 (showToast): 支持 tone 与可点击「撤销 (Undo)」操作按钮
//   3) Cmd/Ctrl + K 品种分组模糊搜索切换器 (保持与 #symSelect 严格同步，自动区分 Mac/Win 快捷键)
//   4) 右侧边栏拖拽调宽分隔条 (#sideResizer, 拖拽 0ms 跟手，双击恢复默认)
//   5) 工具栏极简浮层管理 ([data-pop] 智能 fixed 定位防裁切) + 实时 --toolbar-h + 指标开启角标
//   6) 图表 Legend 加密恐惧贪婪指数 (FGI) 胶囊 + 市场上下文胶囊点击解读气泡
//   7) ? 快捷键速查弹窗 (可切换开关)
(function () {
  'use strict';

  const SIDE_W_KEY = 'chanlun.side.width.v1';
  const CRYPTO_SYMS = new Set(['BTC', 'ETH', 'SOL', 'PEPE', 'HYPE']);
  const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
  const MOD_KBD = IS_MAC ? '⌘K' : 'Ctrl K';
  const esc = s => window.MarketShared.esc(s);

  // ---- 0. 统一图标集（统一 1.35px-1.4px 线宽矢量图标，替代风格分裂的 emoji） ----
  const UI_ICONS = {
    draw: '<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M11.6 2.4a1.4 1.4 0 0 1 2 2L5.5 12.5 2.5 13.5l1-3 8.1-8.1Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
    themeDark: '<svg class="ui-ico ui-ico-spin" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/></svg>',
    themeLight: '<svg class="ui-ico ui-ico-spin" viewBox="0 0 16 16" aria-hidden="true"><path d="M12.8 9.8A5.2 5.2 0 1 1 6.2 3.2a4.3 4.3 0 0 0 6.6 6.6Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
    fsEnter: '<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2.5H2.5V6m7.5-3.5h3.5V6m0 4v3.5H10M6 13.5H2.5V10M2.8 2.8 6 6m7.2-3.2L10 6m3.2 7.2L10 10m-7.2 3.2L6 10" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    fsExit: '<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6H6V2.5M13.5 6H10V2.5M10 13.5V10h3.5M6 13.5V10H2.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    camera: '<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 5.2A1.2 1.2 0 0 1 3.7 4h1.6l.9-1.5h3.6l.9 1.5h1.6a1.2 1.2 0 0 1 1.2 1.2v6.6a1.2 1.2 0 0 1-1.2 1.2H3.7a1.2 1.2 0 0 1-1.2-1.2V5.2Z" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/><circle cx="8" cy="8.4" r="2.2" fill="none" stroke="currentColor" stroke-width="1.35"/></svg>',
    sideOpen: '<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.35"/><path d="M10 2.5v11" stroke="currentColor" stroke-width="1.35"/></svg>',
    sideClosed: '<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.35"/><path d="M10 2.5v11" stroke="currentColor" stroke-width="1.35" stroke-dasharray="2 1.8"/></svg>',
  };
  window.UI_ICONS = UI_ICONS;

  // ---- 0b. 统一动效原语 (window.uiMotion) ----
  const overlayTimers = new WeakMap();
  const overlayRafs = new WeakMap();
  const overlayReturnFocus = new WeakMap();
  const prefersReduced = () => {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
    catch { return false; }
  };

  function clearOverlayTimer(el) {
    const tid = overlayTimers.get(el);
    if (tid) { clearTimeout(tid); overlayTimers.delete(el); }
    const raf = overlayRafs.get(el);
    if (raf) { cancelAnimationFrame(raf); overlayRafs.delete(el); }
  }

  function openOverlay(el, onOpened) {
    if (!el) return;
    clearOverlayTimer(el);
    if (el.hidden && document.activeElement && !el.contains(document.activeElement)) {
      overlayReturnFocus.set(el, document.activeElement);
    }
    el.classList.remove('is-closing');
    el.hidden = false;
    if (prefersReduced()) {
      el.classList.add('is-open');
      onOpened?.();
      return;
    }
    el.classList.remove('is-open');
    // 强制下一帧触发过渡，并记录 rAF ID 保证中途关闭可立即取消
    const raf = requestAnimationFrame(() => {
      overlayRafs.delete(el);
      if (el.hidden || el.classList.contains('is-closing')) return;
      el.classList.add('is-open');
      onOpened?.();
    });
    overlayRafs.set(el, raf);
  }

  function closeOverlay(el, opts = {}) {
    if (!el) return;
    clearOverlayTimer(el);
    const restoreFocus = () => {
      if (opts.restoreFocus === false) return;
      const prev = overlayReturnFocus.get(el);
      overlayReturnFocus.delete(el);
      if (prev && prev.isConnected && typeof prev.focus === 'function' && (!document.activeElement || document.activeElement === document.body || el.contains(document.activeElement))) {
        try { prev.focus({ preventScroll: true }); } catch {}
      }
    };
    const dur = opts.duration ?? 150;
    if (el.hidden || prefersReduced() || opts.immediate) {
      el.classList.remove('is-open', 'is-closing');
      el.hidden = true;
      restoreFocus();
      opts.onClosed?.();
      return;
    }
    el.classList.remove('is-open');
    el.classList.add('is-closing');
    const done = () => {
      clearOverlayTimer(el);
      el.classList.remove('is-closing', 'is-open');
      el.hidden = true;
      restoreFocus();
      opts.onClosed?.();
    };
    overlayTimers.set(el, setTimeout(done, dur));
  }

  function syncTabIndicator(container, activeSelector = '.active', instant = false) {
    if (!container) return;
    if (container.id === 'sideTabs') {
      if (document.body.classList.contains('side-collapsed')) return;
      const isMob = window.MobileUX?.isMobile ? window.MobileUX.isMobile() : window.innerWidth <= 768;
      if (isMob && !document.body.classList.contains('mob-sheet-open')) return;
    }
    const ind = container.querySelector(':scope > .tab-indicator');
    const act = container.querySelector(activeSelector);
    if (!ind || !act) return;
    const x = act.offsetLeft;
    const w = act.offsetWidth;
    if (!w) return;
    if (instant || prefersReduced()) {
      ind.style.transition = 'none';
      ind.style.width = w + 'px';
      ind.style.transform = `translate3d(${x}px, 0, 0)`;
      ind.style.opacity = '1';
      requestAnimationFrame(() => { ind.style.transition = ''; });
    } else {
      ind.style.width = w + 'px';
      ind.style.transform = `translate3d(${x}px, 0, 0)`;
      ind.style.opacity = '1';
    }
  }

  function shake(el) {
    if (!el || prefersReduced()) return;
    el.classList.remove('ui-shake');
    requestAnimationFrame(() => {
      el.classList.add('ui-shake');
      el.addEventListener('animationend', () => el.classList.remove('ui-shake'), { once: true });
    });
  }

  function pulseNum(el, dir) {
    if (!el || prefersReduced()) return;
    const cls = dir === 'up' ? 'num-tick-up' : dir === 'down' ? 'num-tick-down' : 'num-tick';
    el.classList.remove('num-tick-up', 'num-tick-down', 'num-tick');
    requestAnimationFrame(() => el.classList.add(cls));
  }

  function popBadge(el) {
    if (!el || prefersReduced()) return;
    el.classList.remove('badge-pop');
    requestAnimationFrame(() => el.classList.add('badge-pop'));
  }

  function flipFrom(el, prevRect, dur = 240) {
    if (!el || !prevRect || prefersReduced()) return;
    const nextRect = el.getBoundingClientRect();
    const dx = prevRect.left - nextRect.left;
    const dy = prevRect.top - nextRect.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    el.style.transition = 'none';
    el.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
    requestAnimationFrame(() => {
      el.style.transition = `transform ${dur}ms var(--ease-spring)`;
      el.style.transform = 'translate3d(0, 0, 0)';
      const cleanup = () => {
        el.style.transition = '';
        el.style.transform = '';
      };
      el.addEventListener('transitionend', cleanup, { once: true });
      setTimeout(cleanup, dur + 60);
    });
  }

  function positionPopover(trigger, panel) {
    if (!trigger || !panel) return;
    const tr = trigger.getBoundingClientRect();
    const pad = 8;
    const panelW = Math.max(panel.offsetWidth || 180, 174);
    const panelH = Math.max(panel.offsetHeight || 60, 48);
    const alignRight = trigger.closest('[data-pop]')?.dataset?.popAlign === 'right';
    let left = alignRight ? (tr.right - panelW) : tr.left;
    if (left + panelW > window.innerWidth - pad) {
      left = Math.max(pad, window.innerWidth - panelW - pad);
    }
    if (left < pad) left = pad;
    let top = tr.bottom + 6;
    if (top + panelH > window.innerHeight - pad) {
      const above = tr.top - panelH - 6;
      top = above >= pad ? above : Math.max(pad, window.innerHeight - panelH - pad);
    }
    panel.style.transformOrigin = alignRight ? 'top right' : 'top left';
    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(top) + 'px';
  }

  function animateIconSwap(btn) {
    if (!btn || prefersReduced()) return;
    const ico = btn.querySelector('.ui-ico');
    if (!ico) return;
    ico.classList.remove('ico-swap');
    requestAnimationFrame(() => ico.classList.add('ico-swap'));
  }

  window.uiMotion = {
    IS_MAC, MOD_KBD, prefersReduced,
    openOverlay, closeOverlay,
    syncTabIndicator, shake, pulseNum, popBadge,
    flipFrom, positionPopover, animateIconSwap,
  };

  // ---- 0c. 统一 Apple 毛玻璃异步对话框 (window.uiDialog: 桌面居中毛玻璃 / 手机 iOS Action Sheet) ----
  const _dlgState = { open: false, el: null, resolver: null, keyHandler: null };

  function closeUiDialog(result = null) {
    if (!_dlgState.open) return;
    _dlgState.open = false;
    const resolve = _dlgState.resolver;
    _dlgState.resolver = null;
    if (_dlgState.keyHandler) {
      window.removeEventListener('keydown', _dlgState.keyHandler, true);
      _dlgState.keyHandler = null;
    }
    if (_dlgState.el) {
      closeOverlay(_dlgState.el, { duration: 150 });
    }
    if (typeof resolve === 'function') resolve(result);
  }

  function ensureUiDialogEl() {
    if (_dlgState.el && document.body.contains(_dlgState.el)) return _dlgState.el;
    const el = document.createElement('div');
    el.id = 'uiDialogBackdrop';
    el.className = 'ui-modal-backdrop uid-backdrop';
    el.hidden = true;
    document.body.appendChild(el);
    el.addEventListener('pointerdown', e => {
      if (e.target === el) closeUiDialog(el.dataset.cancelVal === 'false' ? false : null);
    });
    _dlgState.el = el;
    return el;
  }

  function openUiDialog({
    kind = 'confirm',
    title = '',
    body = '',
    message = '',
    confirmLabel = '',
    okText = '',
    cancelLabel = '',
    cancelText = '',
    tone = 'primary',
    label = '',
    placeholder = '',
    defaultValue = '',
    inputMode = '',
    presets = null,
    copyValue = '',
    masked = false,
    multiline = false,
  } = {}) {
    if (_dlgState.open) closeUiDialog(kind === 'confirm' ? false : null);
    const el = ensureUiDialogEl();
    const cancelVal = kind === 'confirm' ? false : null;
    el.dataset.cancelVal = kind === 'confirm' ? 'false' : 'null';

    const bodyText = body || message || '';
    const okLabel = confirmLabel || okText || '';
    const noLabel = cancelLabel || cancelText || '';
    const bodyHtml = bodyText
      ? `<div class="uid-body">${esc(bodyText).replace(/\n/g, '<br>')}</div>`
      : '';

    let fieldHtml = '';
    if (kind === 'prompt') {
      const normPresets = Array.isArray(presets) ? presets.map(p => (
        p && typeof p === 'object'
          ? { label: String(p.label ?? p.value ?? ''), value: String(p.value ?? p.label ?? '') }
          : { label: String(p), value: String(p) }
      )).filter(p => p.label.length > 0) : [];
      const presetsHtml = normPresets.length
        ? `<div class="uid-presets">${normPresets.map(p =>
            `<button type="button" class="uid-preset" data-uid-preset="${esc(p.value)}">${esc(p.label)}</button>`
          ).join('')}</div>`
        : '';
      fieldHtml = `
        <div class="uid-field">
          ${label ? `<label class="uid-label" for="uidInput">${esc(label)}</label>` : ''}
          ${presetsHtml}
          <input id="uidInput" class="uid-input" type="text" ${inputMode ? `inputmode="${esc(inputMode)}"` : ''} value="${esc(String(defaultValue ?? ''))}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false">
        </div>`;
    } else if (kind === 'copyBox') {
      fieldHtml = `
        <div class="uid-field">
          ${multiline
            ? `<pre class="uid-code-pre tnum">${esc(copyValue)}</pre>`
            : `<input id="uidCopyInput" class="uid-input uid-copy-inp tnum" type="${masked ? 'password' : 'text'}" readonly value="${esc(copyValue)}">`}
          ${masked ? `<button type="button" class="uid-reveal-btn" data-uid-act="toggle-mask">👁 显示完整内容</button>` : ''}
        </div>`;
    }

    const okCls = tone === 'danger' ? 'is-danger' : (tone === 'warn' ? 'is-warn' : 'is-primary');
    const actsHtml = kind === 'alert'
      ? `<button type="button" class="uid-btn ${okCls}" data-uid-act="ok">${esc(okLabel || '知道了')}</button>`
      : kind === 'copyBox'
        ? `<button type="button" class="uid-btn" data-uid-act="cancel">${esc(noLabel || '关闭')}</button>
           <button type="button" class="uid-btn is-primary" data-uid-act="copy">${esc(okLabel || '一键复制')}</button>`
        : `<button type="button" class="uid-btn" data-uid-act="cancel">${esc(noLabel || '取消')}</button>
           <button type="button" class="uid-btn ${okCls}" data-uid-act="ok">${esc(okLabel || '确定')}</button>`;

    el.innerHTML = `
      <div class="uid-card ui-dialog${multiline ? ' is-wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title || '确认操作')}">
        <div class="uid-sheet-grab" aria-hidden="true"><span></span></div>
        ${title ? `<div class="uid-title">${esc(title)}</div>` : ''}
        ${bodyHtml}
        ${fieldHtml}
        <div class="uid-actions">${actsHtml}</div>
      </div>`;

    return new Promise(resolve => {
      _dlgState.open = true;
      _dlgState.resolver = resolve;

      const submit = () => {
        if (kind === 'prompt') {
          const inp = el.querySelector('#uidInput');
          closeUiDialog(inp ? inp.value : '');
        } else if (kind === 'confirm') {
          closeUiDialog(true);
        } else {
          closeUiDialog(true);
        }
      };

      el.onclick = e => {
        const presetBtn = e.target.closest('[data-uid-preset]');
        if (presetBtn) {
          const inp = el.querySelector('#uidInput');
          if (inp) {
            inp.value = presetBtn.dataset.uidPreset || '';
            inp.focus();
            inp.select?.();
          }
          el.querySelectorAll('.uid-preset').forEach(b => b.classList.toggle('is-on', b === presetBtn));
          return;
        }
        const actBtn = e.target.closest('[data-uid-act]');
        if (!actBtn) return;
        const act = actBtn.dataset.uidAct;
        if (act === 'cancel') closeUiDialog(cancelVal);
        else if (act === 'ok') submit();
        else if (act === 'toggle-mask') {
          const inp = el.querySelector('#uidCopyInput');
          if (inp) {
            const nextShow = inp.type === 'password';
            inp.type = nextShow ? 'text' : 'password';
            actBtn.textContent = nextShow ? '🙈 隐藏内容' : '👁 显示完整内容';
            if (nextShow) { inp.focus(); inp.select?.(); }
          }
        } else if (act === 'copy') {
          const done = () => {
            showToast('✓ 已复制到剪贴板', 'ok', 2000);
            closeUiDialog(true);
          };
          if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(copyValue).then(done).catch(() => {
              const inp = el.querySelector('#uidCopyInput');
              if (inp) { inp.type = 'text'; inp.select(); try { document.execCommand('copy'); } catch {} }
              done();
            });
          } else {
            const inp = el.querySelector('#uidCopyInput');
            if (inp) { inp.type = 'text'; inp.select(); try { document.execCommand('copy'); } catch {} }
            done();
          }
        }
      };

      _dlgState.keyHandler = e => {
        if (!_dlgState.open) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          closeUiDialog(cancelVal);
        } else if (e.key === 'Enter' && !e.isComposing && kind !== 'copyBox') {
          const active = document.activeElement;
          if (active && active.dataset?.uidAct === 'cancel') return;
          e.preventDefault();
          e.stopImmediatePropagation();
          submit();
        }
      };
      window.addEventListener('keydown', _dlgState.keyHandler, true);

      openOverlay(el, () => {
        const inp = el.querySelector('#uidInput');
        if (inp) {
          inp.focus();
          inp.select?.();
        } else {
          const okBtn = el.querySelector('[data-uid-act="ok"], [data-uid-act="copy"]');
          okBtn?.focus?.({ preventScroll: true });
        }
      });
    });
  }

  window.uiDialog = {
    confirm: opts => openUiDialog({ kind: 'confirm', ...(typeof opts === 'string' ? { body: opts } : opts) }),
    prompt: opts => openUiDialog({ kind: 'prompt', ...(typeof opts === 'string' ? { title: opts } : opts) }),
    copyBox: opts => openUiDialog({ kind: 'copyBox', ...(opts || {}) }),
    alert: opts => openUiDialog({ kind: 'alert', ...(typeof opts === 'string' ? { body: opts } : opts) }),
    isOpen: () => _dlgState.open,
    close: () => closeUiDialog(false),
  };

  // ---- 1. 苹果风单例动态岛 Toast（普通提示原地平滑替换绝不叠层，Undo 操作优先保留） ----
  function showToast(msg, tone = 'info', msOrOpts = 1600) {
    const host = document.getElementById('toastHost');
    if (!host || !msg) return;
    const opts = (typeof msOrOpts === 'object' && msOrOpts !== null) ? msOrOpts : { ms: msOrOpts };
    const hasAction = !!(opts.action && typeof opts.action.onClick === 'function');
    const ms = Number.isFinite(opts.ms) ? (hasAction ? opts.ms : Math.min(opts.ms, 2400)) : (hasAction ? 4800 : 1600);
    let t = tone;
    if (t === 'info') {
      if (msg.startsWith('✓')) t = 'ok';
      else if (msg.startsWith('⚠')) t = 'warn';
      else if (msg.startsWith('✗') || msg.startsWith('💥') || msg.startsWith('🛑')) t = 'err';
    }

    // 同一时刻仅保留 1 条活跃普通 Toast：原地平滑替换内容并重置计时，杜绝双 Toast 叠罗汉
    if (!hasAction) {
      const existing = [...host.querySelectorAll('.toast-item:not(.has-action):not(.leaving)')].pop();
      if (existing && typeof existing._updateToast === 'function') {
        existing._updateToast(msg, t, ms, opts.tag);
        return existing._dismissToast;
      }
      host.querySelectorAll('.toast-item:not(.has-action)').forEach(el => el.remove());
    } else {
      host.querySelectorAll('.toast-item').forEach(el => el.remove());
    }

    const item = document.createElement('div');
    item.className = `toast-item toast-${t}${hasAction ? ' has-action' : ''}`;
    if (opts.tag) item.dataset.toastTag = String(opts.tag);
    const txtSpan = document.createElement('span');
    txtSpan.className = 'toast-msg';
    txtSpan.textContent = msg;
    item.appendChild(txtSpan);

    let dismissed = false;
    let timer = null;
    let curMs = ms;
    const dismiss = () => {
      if (dismissed) return;
      dismissed = true;
      clearTimeout(timer);
      item.classList.remove('show');
      item.classList.add('leaving');
      setTimeout(() => item.remove(), prefersReduced() ? 10 : 160);
    };

    if (hasAction) {
      const actBtn = document.createElement('button');
      actBtn.type = 'button';
      actBtn.className = 'toast-action';
      actBtn.textContent = opts.action.label || '撤销';
      actBtn.addEventListener('click', e => {
        e.stopPropagation();
        dismiss();
        opts.action.onClick();
      });
      item.appendChild(actBtn);
    }

    host.appendChild(item);
    while (host.children.length > 2) host.firstElementChild?.remove();
    requestAnimationFrame(() => item.classList.add('show'));

    const startTimer = () => { clearTimeout(timer); timer = setTimeout(dismiss, curMs); };
    const pauseTimer = () => clearTimeout(timer);
    startTimer();
    item.addEventListener('pointerenter', pauseTimer);
    item.addEventListener('pointerleave', () => { if (!item.contains(document.activeElement)) startTimer(); });
    item.addEventListener('focusin', pauseTimer);
    item.addEventListener('focusout', e => { if (!item.contains(e.relatedTarget)) startTimer(); });
    item._dismissToast = dismiss;
    item._updateToast = (nextMsg, nextTone, nextMs, nextTag) => {
      if (dismissed) return;
      txtSpan.textContent = nextMsg;
      item.className = `toast-item toast-${nextTone} show`;
      if (nextTag) item.dataset.toastTag = String(nextTag);
      else delete item.dataset.toastTag;
      curMs = nextMs;
      if (!prefersReduced()) {
        item.classList.remove('is-swap');
        void item.offsetWidth;
        item.classList.add('is-swap');
      }
      startTimer();
    };
    return dismiss;
  }
  window.showToast = showToast;
  window.dismissToastsByTag = function dismissToastsByTag(tag) {
    const host = document.getElementById('toastHost');
    if (!host || !tag) return;
    host.querySelectorAll('.toast-item').forEach(el => {
      if (el.dataset.toastTag === String(tag)) {
        if (typeof el._dismissToast === 'function') el._dismissToast();
        else el.remove();
      }
    });
  };

  // ---- 2. Legend 加密 FGI 情绪胶囊 ----
  function fngInfoForTs(ts) {
    if (ts == null) return null;
    if (typeof window.ReplayHud?.fngAt === 'function') {
      let useTs = ts;
      if (typeof activeTF !== 'undefined' && activeTF === '1W' && typeof barAvailTs === 'function') {
        useTs = barAvailTs(ts, '1W');
      }
      if (typeof inReplay === 'function' && inReplay() && typeof replayT === 'number' && replayT != null) {
        useTs = Math.min(useTs, replayT);
      }
      return window.ReplayHud.fngAt(useTs, window.CRYPTO_FNG || window.FNG_DATA);
    }
    if (typeof window.CRYPTO_FNG !== 'object' || !window.CRYPTO_FNG) return null;
    const d = new Date(ts * 1000);
    const ymd = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    const v = window.CRYPTO_FNG[ymd];
    if (v == null || !Number.isFinite(v)) return null;
    let label = '中性', cls = 'fgi-mid';
    if (v <= 24) { label = '极度恐慌'; cls = 'fgi-efear'; }
    else if (v <= 44) { label = '恐慌'; cls = 'fgi-fear'; }
    else if (v >= 75) { label = '极度贪婪'; cls = 'fgi-egreed'; }
    else if (v >= 56) { label = '贪婪'; cls = 'fgi-greed'; }
    return { value: v, label, cls, ymd };
  }
  window.fngInfoForTs = fngInfoForTs;

  function updateLegendFgi(ts) {
    const el = document.getElementById('legendFgi');
    if (!el) return;
    const locked = typeof trLocked === 'function' && trLocked();
    const sym = typeof currentSym !== 'undefined' ? currentSym : 'BTC';
    if (locked || !CRYPTO_SYMS.has(sym) || ts == null) {
      el.textContent = '';
      el.className = 'legend-fgi';
      el.hidden = true;
      return;
    }
    const info = fngInfoForTs(ts);
    if (!info) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.className = `legend-fgi ${info.cls}`;
    el.textContent = `FGI ${info.value} · ${info.label}`;
    el.title = `加密恐惧贪婪指数 (${info.ymd})：${info.value}/100`;
  }
  window.updateLegendFgi = updateLegendFgi;

  // ---- 3. 全局 Spotlight 命令与品种切换面板 (Cmd/Ctrl + K · 全场景可用 · 盲测零剧透) ----
  const SPOTLIGHT_RECENT_KEY = 'chanlun.spotlight.recent.v1';
  let paletteEl = null;
  let paletteOpen = false;
  let paletteItems = [];
  let paletteIdx = 0;
  let paletteScope = 'all';   // 'all' | 'cmd' | 'core' | 'sym'
  let _pfTimer = 0;

  function isSpotlightBlind() {
    if (typeof trLocked === 'function' && trLocked()) return true;
    const cd = window.CryptoDrillUI?.state;
    if (window.isCryptoDrillOpen?.() && cd?.mode === 'blind' && !cd?.revealed) return true;
    return false;
  }

  function loadSpotlightRecent() {
    try {
      const raw = JSON.parse(localStorage.getItem(SPOTLIGHT_RECENT_KEY) || '[]');
      return Array.isArray(raw) ? raw.slice(0, 6) : [];
    } catch { return []; }
  }

  function recordSpotlightRecent(key) {
    try {
      const prev = loadSpotlightRecent().filter(k => k !== key);
      prev.unshift(key);
      localStorage.setItem(SPOTLIGHT_RECENT_KEY, JSON.stringify(prev.slice(0, 6)));
    } catch {}
  }

  function readSymbolCatalog() {
    const sel = document.getElementById('symSelect');
    if (!sel) return [];
    const list = [];
    for (const child of sel.children) {
      if (child.tagName === 'OPTGROUP') {
        const group = child.label || '其他';
        for (const opt of child.children) {
          if (opt.tagName === 'OPTION') {
            const tier = window.MarketContext?.tierOf(opt.value) || 'B';
            const isCore = window.MarketContext ? window.MarketContext.isCore(opt.value) : true;
            list.push({ kind: 'sym', key: `sym:${opt.value}`, value: opt.value, text: opt.textContent.trim(), group, tier, isCore });
          }
        }
      } else if (child.tagName === 'OPTION') {
        const tier = window.MarketContext?.tierOf(child.value) || 'B';
        const isCore = window.MarketContext ? window.MarketContext.isCore(child.value) : true;
        list.push({ kind: 'sym', key: `sym:${child.value}`, value: child.value, text: child.textContent.trim(), group: '全部', tier, isCore });
      }
    }
    return list;
  }

  function buildCommandCatalog(inBlind) {
    const isHome = document.body.classList.contains('is-home');
    const inCrypto = !!window.isCryptoDrillOpen?.();
    const isLight = document.documentElement.dataset.theme === 'light';
    const cmds = [
      {
        id: 'today-goal', ico: '⚡', title: '今日一局 · 空白区盲测', sub: '直开目标品种高价值未覆盖盲测',
        keys: 'today goal jinri 盲测 今日一局', kbd: 'J', blindSafe: false,
        run: () => {
          const runGo = () => window.PracticeGoals?.startTodaySession?.();
          if (window.PracticeGoals?.startTodaySession) runGo();
          else window.LazyFeatures?.ensure('goals').then(runGo);
        },
      },
      {
        id: 'crypto-drill', ico: '₿', title: '加密复盘（4H / 1H / 15m）', sub: '多周期 / 多币联动盲测训练',
        keys: 'crypto btc eth sol 加密 复盘 盲测 15m 1h 4h', kbd: '1', blindSafe: false,
        run: () => {
          if (window.CryptoDrillUI?.open) window.CryptoDrillUI.open();
          else window.LazyFeatures?.ensure('cryptoDrill').then(() => window.CryptoDrillUI?.open?.());
        },
      },
      {
        id: 'daily-practice', ico: '🎯', title: '日线盲测练习', sub: '全市场随机 200 根隐藏未来练习',
        keys: 'daily practice trainer 日线 练习 盲测', kbd: '2', blindSafe: false,
        run: () => {
          if (isHome) window.HomeHub?.enterWorkspace?.({ action: 'trainer-quick' });
          else document.getElementById('trainerBtn')?.click();
        },
      },
      {
        id: 'manual-replay', ico: '▶', title: '手动历史复盘', sub: '自由选日逐根步进与模拟交易',
        keys: 'manual replay 手动 回放 复盘', kbd: '3', blindSafe: false,
        run: () => {
          if (isHome) window.HomeHub?.enterWorkspace?.({ action: 'replay' });
          else document.getElementById('replayBtn')?.click();
        },
      },
      {
        id: 'qbank', ico: '📚', title: '决策题库中心', sub: '间隔重复刷题 · 错题警示 · 实盘档案',
        keys: 'qbank question 题库 决策 错题 刷题', kbd: '', blindSafe: false,
        run: () => {
          if (window.QBankUI?.openStudio) window.QBankUI.openStudio();
          else window.LazyFeatures?.ensure('qbank').then(() => window.QBankUI?.openStudio?.());
        },
      },
      {
        id: 'calendar', ico: '📅', title: '复盘日历（月度总览）', sub: '按月查看每日复盘次数、盈亏与胜率',
        keys: 'calendar cal 日历 月度', kbd: 'C', blindSafe: false,
        run: () => {
          if (window.openReviewCalendar) window.openReviewCalendar();
          else window.LazyFeatures?.ensure('calendar').then(() => window.openReviewCalendar?.());
        },
      },
      {
        id: 'month-profile', ico: '🩺', title: '本月决策一致性与失误画像', sub: '直达复盘日历月度毒药单与贪婪未止盈分析',
        keys: 'profile audit 画像 失误 毒药 贪了 一致性', kbd: '', blindSafe: false,
        run: () => {
          if (window.openReviewCalendar) window.openReviewCalendar({ focusSummary: true });
          else window.LazyFeatures?.ensure('calendar').then(() => window.openReviewCalendar?.({ focusSummary: true }));
        },
      },
      {
        id: 'atlas', ico: '🗺', title: '历史复盘覆盖图谱', sub: '查看各品种历史盲测覆盖度与未刷空白区',
        keys: 'atlas coverage 覆盖 图谱 空白区', kbd: '', blindSafe: false,
        run: () => {
          if (window.CoverageAtlas?.open) window.CoverageAtlas.open();
          else window.LazyFeatures?.ensure('coverage').then(() => window.CoverageAtlas?.open?.());
        },
      },
      {
        id: 'tags', ico: '🏷', title: '标签管理与历史统计', sub: '多标签胜率统计、增删改标签与补标',
        keys: 'tag studio 标签 统计 补标', kbd: 'T', blindSafe: false,
        run: () => {
          if (window.openTagStudio) window.openTagStudio();
          else window.LazyFeatures?.ensure('tags').then(() => window.openTagStudio?.());
        },
      },
      {
        id: 'logic', ico: '🧭', title: '开单与复盘逻辑台', sub: '三层共振检查与个人交易系统',
        keys: 'logic studio 逻辑台 规则 检查', kbd: 'G', blindSafe: true,
        run: () => {
          if (window.toggleLogicStudio) window.toggleLogicStudio();
          else window.LazyFeatures?.ensure('logic').then(() => window.toggleLogicStudio?.());
        },
      },
      {
        id: 'mirror', ico: '🪞', title: '历史镜像（相似 K 线）', sub: '同屏检索历史相似形态与标签案例',
        keys: 'mirror rag similar 镜像 相似', kbd: '', blindSafe: true,
        run: () => {
          if (inCrypto) document.getElementById('cdMirrorBtn')?.click();
          else if (window.MirrorDrawer?.open) window.MirrorDrawer.open();
          else window.LazyFeatures?.ensure('qbank').then(() => window.MirrorDrawer?.open?.());
        },
      },
      {
        id: 'trader-replay', ico: '🎬', title: '交易员三周期回放', sub: '4H / 1H / 15m 实盘拆解工坊',
        keys: 'trader replay 交易员 三周期 回放', kbd: '', blindSafe: false,
        run: () => {
          if (window.openTraderReplay) window.openTraderReplay();
          else window.LazyFeatures?.ensure('trader').then(() => window.openTraderReplay?.());
        },
      },
      {
        id: 'pos-toggle', ico: '💼', title: '展开 / 收起悬浮仓位窗', sub: '快速查看与管理当前持仓',
        keys: 'pos position 仓位 持仓 浮窗', kbd: 'V', blindSafe: true,
        run: () => window.PosManager?.toggle?.(),
      },
      {
        id: 'push-be', ico: '🛡', title: '浮盈持仓一键推保本', sub: '将当前浮盈持仓止损推至开仓均价',
        keys: 'breakeven be 保本 推保本', kbd: 'E', blindSafe: true,
        run: () => {
          if (inCrypto) window.CryptoDrillUI?.pushBreakeven?.();
          else document.getElementById('trainerBeBtn')?.click() || document.getElementById('replayBeBtn')?.click();
        },
      },
      {
        id: 'focus-chart', ico: '▣', title: _focusChartOn ? '退出纯图专注模式' : '专注纯图模式', sub: '收起副图与侧栏最大化 K 线视野',
        keys: 'focus zen 纯图 专注 全屏', kbd: 'F', blindSafe: true,
        run: () => {
          if (isHome) window.HomeHub?.enterWorkspace?.({ action: 'chart' });
          else toggleFocusChart();
        },
      },
      {
        id: 'toggle-theme', ico: isLight ? '☾' : '☀', title: isLight ? '切换深色主题' : '切换浅色主题', sub: '全站与图表实时切换深浅色外观',
        keys: 'theme dark light 主题 深色 浅色 夜间 亮色', kbd: '', blindSafe: true,
        run: () => document.getElementById('themeBtn')?.click(),
      },
      {
        id: 'kbd-help', ico: '?', title: '键盘快捷键速查表', sub: '按当前所在工作台高亮常用快捷键',
        keys: 'shortcut kbd help 快捷键 帮助', kbd: '?', blindSafe: true,
        run: () => openKbdModal(),
      },
      {
        id: 'go-home', ico: '⌂', title: isHome ? '进入完整图表工作台' : '返回复盘首页', sub: isHome ? '打开主图、均线与复盘工具栏' : '回到复盘总览、目标与月历主页',
        keys: 'home chart 首页 主页 图表 返回', kbd: '', blindSafe: false,
        run: () => {
          if (isHome) window.HomeHub?.enterWorkspace?.({ action: 'chart' });
          else window.HomeHub?.showHome?.();
        },
      },
    ];
    return cmds
      .filter(c => !inBlind || c.blindSafe)
      .map(c => ({ ...c, kind: 'cmd', key: `cmd:${c.id}`, group: '快捷命令与工作台' }));
  }

  function syncSymTrigger() {
    const btn = document.getElementById('symTrigger');
    const sel = document.getElementById('symSelect');
    if (!btn || !sel) return;
    const opt = sel.options[sel.selectedIndex];
    const group = opt?.parentElement?.tagName === 'OPTGROUP' ? opt.parentElement.label : '';
    const txt = opt ? opt.textContent.trim() : (typeof currentSym !== 'undefined' ? currentSym : 'BTC');
    const parts = txt.split('·').map(s => s.trim());
    const code = parts[0] || txt;
    const name = parts[1] || '';
    btn.title = `Spotlight 命令与品种切换 (${MOD_KBD})`;
    btn.innerHTML =
      (group ? `<span class="sym-mkt">${esc(group)}</span>` : '') +
      `<b class="sym-code">${esc(code)}</b>` +
      (name ? `<span class="sym-name">${esc(name)}</span>` : '') +
      `<kbd class="sym-kbd">${esc(MOD_KBD)}</kbd>`;
  }
  window.syncSymTrigger = syncSymTrigger;

  function highlightPaletteIdx(nextIdx) {
    if (!paletteEl || !paletteItems.length) return;
    paletteIdx = (nextIdx + paletteItems.length) % paletteItems.length;
    const listEl = paletteEl.querySelector('.sp-list');
    if (!listEl) return;
    listEl.querySelector('.sp-item.active')?.classList.remove('active');
    const target = listEl.querySelector(`.sp-item[data-sp-idx="${paletteIdx}"]`);
    if (target) {
      target.classList.add('active');
      target.scrollIntoView({ block: 'nearest' });
      const it = paletteItems[paletteIdx];
      if (it?.kind === 'sym' && typeof KbinStore !== 'undefined') {
        clearTimeout(_pfTimer);
        _pfTimer = setTimeout(() => KbinStore.prefetchSymbol(it.value), 60);
      }
    }
  }

  function renderPaletteList(query) {
    if (!paletteEl) return;
    const q = (query || '').trim().toLowerCase();
    const inBlind = isSpotlightBlind();
    const allSyms = inBlind ? [] : readSymbolCatalog();
    const coreCount = allSyms.filter(it => it.isCore).length;
    const allCmds = buildCommandCatalog(inBlind);
    const effectiveScope = inBlind ? 'cmd' : paletteScope;

    const bar = paletteEl.querySelector('.sp-tier-bar');
    if (bar) {
      if (inBlind) {
        bar.innerHTML = `<span class="sp-blind-note">盲测保护中 · 仅展示快捷命令（隐藏品种防剧透）</span>`;
      } else {
        bar.innerHTML = `
          <button type="button" class="sp-scope-btn${effectiveScope === 'all' ? ' active' : ''}" data-sp-scope="all">全部</button>
          <button type="button" class="sp-scope-btn${effectiveScope === 'cmd' ? ' active' : ''}" data-sp-scope="cmd">命令 (${allCmds.length})</button>
          <button type="button" class="sp-scope-btn${effectiveScope === 'core' ? ' active' : ''}" data-sp-scope="core">核心品种 (${coreCount})</button>
          <button type="button" class="sp-scope-btn${effectiveScope === 'sym' ? ' active' : ''}" data-sp-scope="sym">全部品种 (${allSyms.length})</button>`;
      }
    }

    const matchCmd = c => !q || c.title.toLowerCase().includes(q) || c.sub.toLowerCase().includes(q) || c.keys.toLowerCase().includes(q);
    const matchSym = s => !q || s.value.toLowerCase().includes(q) || s.text.toLowerCase().includes(q) || s.group.toLowerCase().includes(q);

    const out = [];
    const recentKeys = !q && effectiveScope === 'all' ? loadSpotlightRecent() : [];
    if (recentKeys.length) {
      const cmdMap = new Map(allCmds.map(c => [c.key, c]));
      const symMap = new Map(allSyms.map(s => [s.key, s]));
      for (const rk of recentKeys) {
        const hit = cmdMap.get(rk) || symMap.get(rk);
        if (hit) out.push({ ...hit, displayGroup: '最近使用' });
      }
    }

    if (effectiveScope === 'all' || effectiveScope === 'cmd' || (q && !inBlind)) {
      const cmds = allCmds.filter(matchCmd);
      const shown = (!q && effectiveScope === 'all') ? cmds.slice(0, 8) : cmds;
      shown.forEach(c => out.push({ ...c, displayGroup: '快捷命令与工作台' }));
    }

    if (!inBlind && (effectiveScope === 'all' || effectiveScope === 'core' || effectiveScope === 'sym' || q)) {
      const symBase = q ? allSyms : (effectiveScope === 'sym' ? allSyms : allSyms.filter(s => s.isCore));
      const syms = symBase.filter(matchSym);
      syms.forEach(s => out.push({ ...s, displayGroup: s.group }));
    }

    paletteItems = out;
    if (paletteIdx >= paletteItems.length) paletteIdx = 0;

    const listEl = paletteEl.querySelector('.sp-list');
    if (!paletteItems.length) {
      listEl.innerHTML = `<div class="sp-empty">${inBlind ? '未找到匹配的快捷命令' : '未找到匹配命令或品种，试试输入 日历、题库、BTC、NVDA、黄金'}</div>`;
      return;
    }
    let html = '';
    let lastGroup = null;
    const cur = typeof currentSym !== 'undefined' ? currentSym : '';
    paletteItems.forEach((it, idx) => {
      const grp = it.displayGroup || it.group;
      if (grp !== lastGroup) {
        lastGroup = grp;
        html += `<div class="sp-group">${esc(grp)}</div>`;
      }
      const isActive = idx === paletteIdx;
      if (it.kind === 'cmd') {
        html += `<button type="button" class="sp-item${isActive ? ' active' : ''}" data-sp-idx="${idx}" data-sp-cmd="${esc(it.id)}">
          <span class="sp-item-main"><span class="sp-cmd-ico" aria-hidden="true">${esc(it.ico)}</span><b>${esc(it.title)}</b><span class="sp-item-name">${esc(it.sub)}</span></span>
          <span class="sp-item-right">${it.kbd ? `<kbd>${esc(it.kbd)}</kbd>` : '<span class="sp-item-tag">执行</span>'}</span>
        </button>`;
      } else {
        const isCur = it.value === cur;
        const [code, name] = it.text.split('·').map(s => s.trim());
        html += `<button type="button" class="sp-item${isActive ? ' active' : ''}${isCur ? ' current' : ''}" data-sp-idx="${idx}" data-sp-val="${esc(it.value)}">
          <span class="sp-item-main"><span class="sp-tier-pill tier-${it.tier}">${it.tier}</span><b class="tnum">${esc(code || it.value)}</b><span class="sp-item-name">${esc(name || '')}</span></span>
          <span class="sp-item-tag">${isCur ? '当前' : esc(it.group)}</span>
        </button>`;
      }
    });
    listEl.innerHTML = html;
    listEl.querySelector('.sp-item.active')?.scrollIntoView({ block: 'nearest' });
  }

  function closeSymPalette() {
    paletteOpen = false;
    if (paletteEl) closeOverlay(paletteEl, { duration: 140 });
  }

  function runPaletteItem(it) {
    if (!it) return;
    recordSpotlightRecent(it.key);
    if (it.kind === 'cmd') {
      closeSymPalette();
      try { it.run?.(); } catch {}
    } else {
      selectSymFromPalette(it.value);
    }
  }

  function openSymPalette(opts = {}) {
    if (opts && opts.scope) paletteScope = opts.scope;
    if (!paletteEl) {
      paletteEl = document.createElement('div');
      paletteEl.id = 'symPalette';
      paletteEl.className = 'ui-modal-backdrop';
      paletteEl.hidden = true;
      paletteEl.innerHTML = `
        <div class="sym-palette ui-dialog" role="dialog" aria-modal="true" aria-label="Spotlight 命令与品种搜索">
          <div class="sp-search-row">
            <span class="sp-icon" aria-hidden="true">⌕</span>
            <input type="text" class="sp-input" placeholder="搜索命令、工作台或品种（如 日历 / 题库 / 画像 / BTC / NVDA / 黄金）…" autocomplete="off" spellcheck="false">
            <kbd>Esc</kbd>
          </div>
          <div class="sp-tier-bar"></div>
          <div class="sp-list"></div>
          <div class="sp-foot">
            <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
            <span><kbd>Enter</kbd> 执行 / 切换</span>
            <span><kbd>Esc</kbd> 关闭</span>
          </div>
        </div>`;
      document.body.appendChild(paletteEl);
      paletteEl.addEventListener('pointerdown', e => {
        if (e.target === paletteEl) closeSymPalette();
      });
      const inp = paletteEl.querySelector('.sp-input');
      inp.addEventListener('input', () => {
        paletteIdx = 0;
        renderPaletteList(inp.value);
      });
      inp.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeSymPalette(); return; }
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          highlightPaletteIdx(paletteIdx + 1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          highlightPaletteIdx(paletteIdx - 1);
        } else if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          runPaletteItem(paletteItems[paletteIdx]);
        }
      });
      paletteEl.querySelector('.sp-tier-bar')?.addEventListener('click', e => {
        const b = e.target.closest('[data-sp-scope]');
        if (!b) return;
        paletteScope = b.dataset.spScope;
        paletteIdx = 0;
        renderPaletteList(inp.value);
        inp.focus();
      });
      paletteEl.querySelector('.sp-list').addEventListener('click', e => {
        const btn = e.target.closest('.sp-item[data-sp-idx]');
        if (!btn) return;
        const idx = Number(btn.dataset.spIdx);
        if (Number.isInteger(idx) && paletteItems[idx]) runPaletteItem(paletteItems[idx]);
      });
      // 悬停/预瞄品种时静默预取 40~180KB KBIN 到内存与 CacheStorage, 回车/点击切换 < 15ms 无闪烁
      paletteEl.querySelector('.sp-list').addEventListener('pointerover', e => {
        const btn = e.target.closest('[data-sp-val]');
        if (!btn || typeof KbinStore === 'undefined') return;
        const sym = btn.dataset.spVal;
        clearTimeout(_pfTimer);
        _pfTimer = setTimeout(() => KbinStore.prefetchSymbol(sym), 60);
      }, { passive: true });
    }
    paletteIdx = 0;
    const inp = paletteEl.querySelector('.sp-input');
    inp.value = '';
    inp.placeholder = isSpotlightBlind()
      ? '盲测保护中 · 搜索快捷命令（逻辑台 / 镜像 / 保本 / 主题 / 快捷键）…'
      : '搜索命令、工作台或品种（如 日历 / 题库 / 画像 / BTC / NVDA / 黄金）…';
    paletteOpen = true;
    renderPaletteList('');
    openOverlay(paletteEl, () => inp.focus());
  }
  window.openSymPalette = openSymPalette;
  window.closeSymPalette = closeSymPalette;
  window.toggleSymPalette = opts => (paletteOpen ? closeSymPalette() : openSymPalette(opts));

  function selectSymFromPalette(sym) {
    closeSymPalette();
    if (document.body.classList.contains('is-home')) {
      window.HomeHub?.enterWorkspace?.({ action: 'chart', sym });
      return;
    }
    const sel = document.getElementById('symSelect');
    if (sel) sel.value = sym;
    if (typeof switchSymbol === 'function') {
      Promise.resolve(switchSymbol(sym)).finally(() => syncSymTrigger());
    }
  }

  // ---- 4. 右侧边栏水平拖拽调宽 (#sideResizer) ----
  function setupSideResizer() {
    const handle = document.getElementById('sideResizer');
    const side = document.querySelector('.side');
    if (!handle || !side) return;
    const DEFAULT_W = 368;
    const MIN_W = 300;
    const MAX_W = 540;

    const applyWidth = w => {
      const clamped = Math.round(Math.max(MIN_W, Math.min(MAX_W, w)));
      document.documentElement.style.setProperty('--side-w', clamped + 'px');
      handle.setAttribute('aria-valuenow', String(clamped));
      if (typeof schedulePaneLayout === 'function') schedulePaneLayout();
      else if (typeof alignPanes === 'function') requestAnimationFrame(alignPanes);
      const sideTabs = document.getElementById('sideTabs');
      if (sideTabs) syncTabIndicator(sideTabs, '.side-tab.active', true);
      return clamped;
    };

    try {
      const saved = Number(localStorage.getItem(SIDE_W_KEY));
      if (Number.isFinite(saved) && saved >= MIN_W && saved <= MAX_W) applyWidth(saved);
    } catch {}

    let drag = null;
    const finish = () => {
      if (!drag) return;
      const curW = side.getBoundingClientRect().width;
      drag = null;
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing-side');
      try { localStorage.setItem(SIDE_W_KEY, String(Math.round(curW))); } catch {}
      if (typeof alignPanes === 'function') {
        requestAnimationFrame(alignPanes);
        setTimeout(alignPanes, 90);
      }
    };

    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 || document.body.classList.contains('side-collapsed')) return;
      e.preventDefault();
      drag = { id: e.pointerId, startX: e.clientX, startW: side.getBoundingClientRect().width };
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('dragging');
      document.body.classList.add('resizing-side');
    });
    handle.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const delta = drag.startX - e.clientX;
      applyWidth(drag.startW + delta);
    });
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    handle.addEventListener('lostpointercapture', finish);
    window.addEventListener('blur', finish);
    handle.addEventListener('dblclick', () => {
      const w = applyWidth(DEFAULT_W);
      try { localStorage.setItem(SIDE_W_KEY, String(w)); } catch {}
      showToast('右侧面板宽度已重置', 'info', 1400);
    });
  }

  // ---- 5. 工具栏极简浮层 & 画线工具激活态同步 (fixed 定位防滚动裁切) ----
  function setupToolbarPopovers() {
    const pops = [...document.querySelectorAll('[data-pop]')];
    const closePop = pop => {
      const panel = pop.querySelector('[data-pop-panel]');
      const btn = pop.querySelector('[data-pop-toggle]');
      if (panel && !panel.hidden) closeOverlay(panel, { duration: 120 });
      if (btn) { btn.setAttribute('aria-expanded', 'false'); btn.classList.remove('open'); }
    };
    const closeAll = except => pops.forEach(p => { if (p !== except) closePop(p); });
    window.closeToolbarPopovers = () => closeAll(null);

    pops.forEach(pop => {
      const btn = pop.querySelector('[data-pop-toggle]');
      const panel = pop.querySelector('[data-pop-panel]');
      if (!btn || !panel) return;
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const willOpen = panel.hidden || panel.classList.contains('is-closing');
        closeAll(pop);
        if (willOpen) {
          openOverlay(panel);
          positionPopover(btn, panel);
        } else {
          closePop(pop);
        }
        btn.setAttribute('aria-expanded', String(willOpen));
        btn.classList.toggle('open', willOpen);
      });
      // 画线 / 工坊 / 视图浮层选中操作后自动收起浮层，清爽不挡图
      if (pop.id === 'drawPop') {
        panel.addEventListener('click', e => {
          if (e.target.closest('#drawToggle button, #drawClear, #openStructStudioBtn')) {
            setTimeout(() => closePop(pop), 40);
          }
        });
      } else if (pop.id === 'workspacePop') {
        panel.addEventListener('click', e => {
          if (e.target.closest('.ws-item, #coveragePill, #practiceCount')) {
            setTimeout(() => closePop(pop), 30);
          }
        });
      } else if (pop.id === 'viewToolsPop') {
        panel.addEventListener('click', e => {
          if (e.target.closest('.vm-item')) {
            setTimeout(() => closePop(pop), 30);
          }
        });
      }
    });

    // 工坊触发器聚合状态点（低调提醒实盘题库/未打标待办，不让 99+ 橙标喧宾夺主）
    const wsDot = document.getElementById('workspacePopDot');
    const wsBtn = document.getElementById('workspacePopBtn');
    const syncWorkspaceDot = () => {
      if (!wsDot || !wsBtn) return;
      const qb = document.getElementById('qbankStudioBadge');
      const tg = document.getElementById('tagStudioBadge');
      const lg = document.getElementById('logicStudioBadge');
      const qbOn = !!(qb && qb.classList.contains('on') && qb.textContent.trim());
      const tgOn = !!(tg && tg.classList.contains('on') && tg.textContent.trim());
      const lgOn = !!(lg && lg.classList.contains('on') && lg.textContent.trim());
      wsDot.classList.toggle('on', qbOn || tgOn || lgOn);
      wsDot.classList.toggle('is-warn', qbOn || (tgOn && tg.classList.contains('is-warn')));
      const parts = [];
      if (qbOn) parts.push(`题库待审 ${qb.textContent.trim()}`);
      if (tgOn) parts.push(`待打标 ${tg.textContent.trim()}`);
      if (lgOn) parts.push(`逻辑台 ${lg.textContent.trim()}`);
      wsBtn.title = parts.length
        ? `复盘工坊（${parts.join(' · ')}）`
        : '复盘工坊：实盘/题库、标签统计、逻辑台、交易员回放、相似题与覆盖图谱';
    };
    const wsPanel = document.querySelector('#workspacePop [data-pop-panel]');
    if (wsPanel && typeof MutationObserver !== 'undefined') {
      new MutationObserver(syncWorkspaceDot).observe(wsPanel, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['class'],
      });
    }
    syncWorkspaceDot();

    // 双击顶栏 MA 开关 → 直接展开「⋯」并聚焦均线周期输入框
    const maBtn = document.querySelector('#overlayToggle button[data-ov="ma"]');
    if (maBtn) {
      maBtn.addEventListener('dblclick', e => {
        e.preventDefault();
        const vtPop = document.getElementById('viewToolsPop');
        const vtBtn = document.getElementById('viewToolsPopBtn');
        const vtPanel = vtPop?.querySelector('[data-pop-panel]');
        if (!vtPop || !vtBtn || !vtPanel) return;
        closeAll(vtPop);
        openOverlay(vtPanel);
        positionPopover(vtBtn, vtPanel);
        vtBtn.setAttribute('aria-expanded', 'true');
        vtBtn.classList.add('open');
        const inp = document.getElementById('maPeriods');
        if (inp && !inp.disabled) setTimeout(() => { inp.focus(); inp.select(); }, 40);
      });
    }

    document.addEventListener('pointerdown', e => {
      if (e.target.closest('.tb-pop')) return;
      closeAll(null);
    });
    window.addEventListener('resize', () => closeAll(null));

    // 工具栏高度写入 --toolbar-h（复用 ResizeObserver 且跳过与 CSS 默认值 46px 一致的根样式重算）
    const bar = document.querySelector('.toolbar');
    if (bar) {
      let lastH = 46;
      const applyH = h => {
        const next = Math.ceil(Number(h) || 0);
        if (next > 0 && Math.abs(next - lastH) >= 2) {
          lastH = next;
          document.documentElement.style.setProperty('--toolbar-h', next + 'px');
        }
      };
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(entries => {
          const ent = entries && entries[entries.length - 1];
          const b = ent?.borderBoxSize?.[0]?.blockSize ?? ent?.contentRect?.height;
          if (b) applyH(b);
        }).observe(bar);
      } else {
        requestAnimationFrame(() => applyH(bar.getBoundingClientRect().height));
      }
    }
  }

  function setupIndicatorCount() {
    const IND_TOGGLES = ['cover67IndicatorToggle', 'ma20StructureToggle', 'macd3segToggle'];
    const indBox = document.getElementById('indicatorToggle');
    const indCount = document.getElementById('indicatorCount');
    const setCount = (el, n) => {
      if (!el) return;
      el.textContent = n ? String(n) : '';
      el.classList.toggle('on', n > 0);
    };
    const refreshCounts = () => setCount(
      indCount,
      IND_TOGGLES.filter(id => document.getElementById(id)?.classList.contains('active')).length
    );
    if (indBox) {
      new MutationObserver(refreshCounts).observe(indBox, {
        subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-pressed'],
      });
    }
    refreshCounts();
  }

  function syncDrawPopLabel(tool) {
    const btn = document.getElementById('drawPopBtn');
    if (!btn) return;
    const names = { none: '画线', trend: '趋势线', sandr: '水平线', fib: '斐波那契', poly: '折线' };
    const isDrawing = tool && tool !== 'none';
    btn.classList.toggle('active', !!isDrawing);
    const lbl = btn.querySelector('.tb-lbl');
    if (lbl) lbl.textContent = names[tool] || '画线';
    else btn.innerHTML = `${UI_ICONS.draw}<span class="tb-lbl">${names[tool] || '画线'}</span><span class="pop-count" id="drawCountBadge"></span><i class="caret">▾</i>`;
  }
  window.syncDrawPopLabel = syncDrawPopLabel;

  // ---- 5b. 市场上下文胶囊点击中文解读气泡 (#ctxStrip .ctx-pill) ----
  let ctxTipEl = null;
  let ctxTipAnchor = null;
  function closeCtxTip() {
    ctxTipAnchor = null;
    if (ctxTipEl) closeOverlay(ctxTipEl, { duration: 120, restoreFocus: false });
  }
  window.closeCtxTip = closeCtxTip;
  function setupCtxStripPopover() {
    const strip = document.getElementById('ctxStrip');
    if (!strip) return;
    strip.addEventListener('click', e => {
      const pill = e.target.closest('.ctx-pill');
      if (!pill) return;
      e.stopPropagation();
      if (ctxTipAnchor === pill && ctxTipEl && !ctxTipEl.hidden && !ctxTipEl.classList.contains('is-closing')) {
        closeCtxTip();
        return;
      }
      if (!ctxTipEl) {
        ctxTipEl = document.createElement('div');
        ctxTipEl.className = 'ctx-explain-pop';
        ctxTipEl.setAttribute('role', 'tooltip');
        ctxTipEl.hidden = true;
        document.body.appendChild(ctxTipEl);
      }
      ctxTipAnchor = pill;
      const head = pill.dataset.ctxHead || pill.textContent.trim();
      const desc = pill.dataset.ctxDesc || pill.title || '';
      if (!desc) return;
      ctxTipEl.innerHTML = `<div class="cep-head">${esc(head)}</div><div class="cep-body">${esc(desc)}</div>`;
      openOverlay(ctxTipEl);
      positionPopover(pill, ctxTipEl);
    });
    document.addEventListener('pointerdown', e => {
      if (ctxTipEl && !ctxTipEl.hidden && !e.target.closest('.ctx-explain-pop, #ctxStrip')) closeCtxTip();
    });
    window.addEventListener('resize', () => { if (ctxTipEl && !ctxTipEl.hidden) closeCtxTip(); });
    window.addEventListener('scroll', () => { if (ctxTipEl && !ctxTipEl.hidden) closeCtxTip(); }, true);
  }

  // ---- 6. ? 键盘快捷键速查弹窗（可再按收回） ----
  let kbdModalEl = null;
  let kbdOpen = false;
  function closeKbdModal() {
    kbdOpen = false;
    if (kbdModalEl) closeOverlay(kbdModalEl, { duration: 140 });
  }
  function openKbdModal() {
    if (!kbdModalEl) {
      kbdModalEl = document.createElement('div');
      kbdModalEl.id = 'kbdModal';
      kbdModalEl.className = 'ui-modal-backdrop';
      kbdModalEl.hidden = true;
      const modKeyHtml = IS_MAC ? '<kbd>⌘</kbd> + <kbd>K</kbd>' : '<kbd>Ctrl</kbd> + <kbd>K</kbd>';
      kbdModalEl.innerHTML = `
        <div class="kbd-modal ui-dialog" role="dialog" aria-modal="true" aria-label="快捷键速查">
          <div class="km-head">
            <b>键盘快捷键速查</b>
            <button type="button" class="btn km-close" aria-label="关闭">✕</button>
          </div>
          <div class="km-grid">
            <div class="km-sec" data-km-sec="nav">
              <h4><span>主页、导航与工作台</span><span class="km-cur-pill" hidden>当前</span></h4>
              <div class="km-row"><span>全局 Spotlight 命令与品种搜索</span><span>${modKeyHtml}</span></div>
              <div class="km-row"><span>主页快捷入口：加密 / 日线 / 手动</span><span><kbd>1</kbd> / <kbd>2</kbd> / <kbd>3</kbd></span></div>
              <div class="km-row"><span>一键开启「今日一局」空白区盲测</span><span><kbd>J</kbd></span></div>
              <div class="km-row"><span>打开 / 关闭月度复盘日历</span><span><kbd>C</kbd></span></div>
              <div class="km-row"><span>打开 / 关闭逻辑复盘台 / 标签统计</span><span><kbd>G</kbd> / <kbd>T</kbd></span></div>
              <div class="km-row"><span>1D/1W 下钻找买点 / 手动入题库</span><span><kbd>D</kbd> / <kbd>M</kbd></span></div>
              <div class="km-row"><span>专注纯图模式 / 快捷键帮助</span><span><kbd>F</kbd> / <kbd>?</kbd></span></div>
              <div class="km-row"><span>题库切题 / 打开 / 聚焦搜索</span><span><kbd>↑</kbd><kbd>↓</kbd> <kbd>J</kbd><kbd>K</kbd> · <kbd>Enter</kbd> · <kbd>/</kbd></span></div>
              <div class="km-row"><span>逐层关闭弹层 / 取消画线</span><span><kbd>Esc</kbd></span></div>
            </div>
            <div class="km-sec" data-km-sec="trade">
              <h4><span>快速下单与持仓管理（复盘 / 练习）</span><span class="km-cur-pill" hidden>当前</span></h4>
              <div class="km-row"><span>快速做多 / 做空（再按收回）</span><span><kbd>B</kbd> / <kbd>S</kbd></span></div>
              <div class="km-row"><span>以损定杠杆（不限倍数 / 预设%）</span><span>下单条点击预设</span></div>
              <div class="km-row"><span>展开 / 收起悬浮仓位管理窗</span><span><kbd>V</kbd></span></div>
              <div class="km-row"><span>快捷平仓焦点：1/3 · 半仓 · 全平 · 保本</span><span><kbd>X</kbd> → <kbd>1</kbd>/<kbd>2</kbd>/<kbd>X</kbd>/<kbd>E</kbd></span></div>
              <div class="km-row"><span>一键将浮盈持仓推至保本</span><span><kbd>E</kbd></span></div>
              <div class="km-row"><span>切换止损：本根 / 波段 / ATR</span><span><kbd>L</kbd> / <kbd>P</kbd> / <kbd>A</kbd></span></div>
              <div class="km-row"><span>图上拖拽止损/止盈线调价</span><span>按住线拖动 · <kbd>Esc</kbd> 取消</span></div>
              <div class="km-row"><span>确认开仓 / 展开更多设置</span><span><kbd>Enter</kbd> / <kbd>H</kbd></span></div>
              <div class="km-row"><span>开仓条内练习记录：等待 / 放弃</span><span><kbd>W</kbd> / <kbd>X</kbd></span></div>
            </div>
            <div class="km-sec" data-km-sec="crypto">
              <h4><span>加密复盘与步进测距</span><span class="km-cur-pill" hidden>当前</span></h4>
              <div class="km-row"><span>步进 / 盲测下一根 / 快进 5 根</span><span><kbd>→</kbd> <kbd>Space</kbd> · <kbd>Shift</kbd>+<kbd>→</kbd></span></div>
              <div class="km-row"><span>多币切换焦点 / 放大单币 / 还原</span><span><kbd>1</kbd>–<kbd>3</kbd> · <kbd>F</kbd> · <kbd>0</kbd></span></div>
              <div class="km-row"><span>自动播放 / 提前揭示 / 下一题</span><span><kbd>P</kbd> · <kbd>R</kbd> · <kbd>N</kbd></span></div>
              <div class="km-row"><span>K 线标记（信号 / 观察）</span><span><kbd>Q</kbd> / <kbd>W</kbd></span></div>
              <div class="km-row"><span>水平线 / 趋势线 / 删画线</span><span><kbd>H</kbd> / <kbd>L</kbd> · <kbd>Delete</kbd></span></div>
              <div class="km-row"><span>两点测距 / 资金曲线缩放</span><span><kbd>Shift</kbd>+单击 · <kbd>+</kbd> <kbd>-</kbd> <kbd>0</kbd></span></div>
              <div class="km-row"><span>重置副图或侧栏尺寸</span><span>双击分隔条</span></div>
            </div>
            <div class="km-sec" data-km-sec="audit">
              <h4><span>盲视重审 & 决策题库</span><span class="km-cur-pill" hidden>当前</span></h4>
              <div class="km-row"><span>盲视重审评分（含 5 该卖没卖）</span><span><kbd>1</kbd> – <kbd>5</kbd></span></div>
              <div class="km-row"><span>上一步 / 下一步 / 切换持仓</span><span><kbd>←</kbd> / <kbd>→</kbd> <kbd>Space</kbd> · <kbd>Tab</kbd></span></div>
              <div class="km-row"><span>切换偷看全图 / 补标漏单 / 宽屏</span><span><kbd>E</kbd> / <kbd>M</kbd> / <kbd>W</kbd></span></div>
              <div class="km-row"><span>题库揭示自评：答对 / 部分 / 答错</span><span><kbd>1</kbd> / <kbd>2</kbd> / <kbd>3</kbd> · <kbd>V</kbd> 违规</span></div>
              <div class="km-row"><span>历史镜像对照：步进 / 回退 / 幕布</span><span><kbd>→</kbd> / <kbd>←</kbd> / <kbd>Space</kbd></span></div>
            </div>
          </div>
        </div>`;
      document.body.appendChild(kbdModalEl);
      kbdModalEl.addEventListener('pointerdown', e => {
        if (e.target === kbdModalEl || e.target.closest('.km-close')) closeKbdModal();
      });
    }
    const activeSec = (window.isReviewAuditExpanded?.() || (document.getElementById('qbankStudioRoot') && !document.getElementById('qbankStudioRoot').hidden))
      ? 'audit'
      : (window.isCryptoDrillOpen?.()
        ? 'crypto'
        : ((typeof trLocked === 'function' && trLocked()) || (typeof inReplay === 'function' && inReplay()) ? 'trade' : 'nav'));
    kbdModalEl.querySelectorAll('.km-sec').forEach(sec => {
      const hit = sec.dataset.kmSec === activeSec;
      sec.classList.toggle('is-active-sec', hit);
      const pill = sec.querySelector('.km-cur-pill');
      if (pill) pill.hidden = !hit;
    });
    kbdOpen = true;
    openOverlay(kbdModalEl);
  }
  window.openKbdModal = openKbdModal;
  window.closeKbdModal = closeKbdModal;
  window.toggleKbdModal = () => (kbdOpen ? closeKbdModal() : openKbdModal());
  window.isSymPaletteOpen = () => paletteOpen;
  window.isKbdModalOpen = () => kbdOpen;

  // ---- 7b. 一键「纯图专注模式」（隐藏副图 + 侧栏 + 次要浮层，最大化 K 线视野） ----
  let _focusChartOn = false;
  let _focusPrevSideCollapsed = null;
  function setFocusChart(on) {
    const next = !!on;
    if (next === _focusChartOn) return _focusChartOn;
    _focusChartOn = next;
    document.body.classList.toggle('focus-chart', next);
    const btn = document.getElementById('focusChartBtn');
    if (btn) {
      btn.classList.toggle('active', next);
      btn.setAttribute('aria-pressed', String(next));
    }
    const pill = document.getElementById('focusExitPill');
    if (pill) pill.hidden = !next;
    window.setSubPanePause?.('focus-chart', next);
    const isMob = window.MobileUX?.isMobile ? window.MobileUX.isMobile() : window.matchMedia?.('(max-width: 768px)')?.matches;
    if (!isMob && typeof setSideCollapsed === 'function' && typeof isSideCollapsed === 'function') {
      if (next) {
        _focusPrevSideCollapsed = isSideCollapsed();
        if (!_focusPrevSideCollapsed) setSideCollapsed(true);
      } else if (_focusPrevSideCollapsed === false) {
        setSideCollapsed(false);
        _focusPrevSideCollapsed = null;
      } else {
        _focusPrevSideCollapsed = null;
      }
    }
    if (next) window.MobileUX?.closeSheets?.();
    window.MobileUX?.sync?.();
    window.dispatchEvent(new Event('resize'));
    showToast(next ? '已进入纯图模式（按 F 或点右上角退出）' : '已退出纯图模式', 'info', 1500);
    return _focusChartOn;
  }
  function toggleFocusChart() { return setFocusChart(!_focusChartOn); }
  window.setFocusChart = setFocusChart;
  window.toggleFocusChart = toggleFocusChart;
  window.isFocusChartOn = () => _focusChartOn;

  // ---- 7c. 全站统一「资金曲线放大查看器」（支持悬停查值、回撤子图、金额/收益率切换、滚轮与框选缩放） ----
  let eqmBackdrop = null;
  let eqmOpen = false;
  let eqmRo = null;
  const eqm = {
    spec: null,
    data: null,
    unitMode: 'val', // 'val' | 'pct'
    showDd: true,
    showCf: true,
    showDdBand: true,
    viewStart: 0,
    viewEnd: 0,
    hoverIdx: null,
    drag: null,
    geom: null,
  };

  function eqmFmtSignedU(v, dec = 0) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const abs = Math.abs(n);
    const d = dec != null ? dec : (abs >= 1000 ? 0 : 1);
    const s = abs.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    return (n > 0 ? '+' : (n < 0 ? '-' : '')) + s + 'U';
  }
  function eqmFmtValU(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const d = Math.abs(n) >= 1000 ? 0 : 1;
    return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) + 'U';
  }
  function eqmFmtAxisVal(v, isPct, isPnl) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '';
    if (isPct) return `${n > 0 ? '+' : ''}${n.toFixed(Math.abs(n) >= 20 ? 0 : 1)}%`;
    const sign = isPnl && n > 0 ? '+' : (n < 0 ? '-' : '');
    const a = Math.abs(n);
    if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(2)}M`;
    if (a >= 1e4) return `${sign}${(a / 1e3).toFixed(a % 1000 === 0 ? 0 : 1)}k`;
    if (a >= 1e3) return `${sign}${(a / 1e3).toFixed(1)}k`;
    return `${sign}${a % 1 === 0 ? a.toFixed(0) : a.toFixed(1)}`;
  }

  function eqmOnKeyCapture(e) {
    if (!eqmOpen) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeEquityCurveModal();
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      eqmZoomBy(0.7);
    } else if (e.key === '-') {
      e.preventDefault();
      eqmZoomBy(1.4);
    } else if (e.key === '0') {
      e.preventDefault();
      eqmResetZoom();
    }
  }

  function eqmEnsureDom() {
    if (eqmBackdrop) return eqmBackdrop;
    eqmBackdrop = document.createElement('div');
    eqmBackdrop.id = 'eqModalBackdrop';
    eqmBackdrop.className = 'eqm-backdrop';
    eqmBackdrop.hidden = true;
    eqmBackdrop.innerHTML = `
      <div class="eqm-dialog" role="dialog" aria-modal="true" aria-labelledby="eqmTitle">
        <div class="eqm-head">
          <div class="eqm-head-l">
            <h2 id="eqmTitle" class="eqm-title">资金曲线</h2>
            <span id="eqmSub" class="eqm-sub"></span>
          </div>
          <button type="button" class="btn btn-ghost eqm-close" data-eqm="close" aria-label="关闭放大视图">✕ <kbd>Esc</kbd></button>
        </div>
        <div class="eqm-kpis tnum" id="eqmKpis"></div>
        <div class="eqm-bar">
          <div class="eqm-bar-l">
            <div class="eqm-seg" id="eqmUnitSeg">
              <button type="button" data-eqm-unit="val" class="is-on">金额 (U)</button>
              <button type="button" data-eqm-unit="pct">收益率 (%)</button>
            </div>
            <button type="button" class="eqm-tog is-on" data-eqm="toggle-dd" aria-pressed="true">回撤子图</button>
            <button type="button" class="eqm-tog is-on" data-eqm="toggle-dd-band" aria-pressed="true">最大回撤区</button>
            <button type="button" class="eqm-tog is-on" data-eqm="toggle-cf" aria-pressed="true" hidden>不加仓对照</button>
          </div>
          <div class="eqm-bar-r">
            <span class="eqm-range-lbl tnum" id="eqmRangeLbl"></span>
            <div class="eqm-zgrp">
              <button type="button" class="eqm-zbtn" data-eqm="pan-l" title="向左平移">◀</button>
              <button type="button" class="eqm-zbtn" data-eqm="zoom-in" title="放大区间 (+)">＋</button>
              <button type="button" class="eqm-zbtn" data-eqm="zoom-out" title="缩小区间 (-)">－</button>
              <button type="button" class="eqm-zbtn" data-eqm="pan-r" title="向右平移">▶</button>
              <button type="button" class="eqm-zbtn is-reset" data-eqm="reset-zoom" title="重置为全览 (0 / 双击图表)">全览</button>
            </div>
          </div>
        </div>
        <div class="eqm-readout tnum" id="eqmReadout"></div>
        <div class="eqm-stage" id="eqmStage">
          <svg class="eqm-svg" id="eqmSvg"></svg>
          <div class="eqm-tip tnum" id="eqmTip" hidden></div>
        </div>
        <div class="eqm-foot">
          <span>提示：鼠标悬停或手指滑动查看任意节点明细 · 滚轮缩放 · 水平拖动框选局部放大 · 双击图表还原全览</span>
        </div>
      </div>`;
    document.body.appendChild(eqmBackdrop);

    eqmBackdrop.addEventListener('click', e => {
      if (e.target === eqmBackdrop) { closeEquityCurveModal(); return; }
      const uBtn = e.target.closest('[data-eqm-unit]');
      if (uBtn) {
        const next = uBtn.dataset.eqmUnit === 'pct' ? 'pct' : 'val';
        if (next === 'pct' && !(eqm.data?.mode === 'equity' && eqm.data?.base > 0)) return;
        eqm.unitMode = next;
        eqmSyncControls();
        eqmRenderChart();
        return;
      }
      const act = e.target.closest('[data-eqm]')?.dataset.eqm;
      if (!act) return;
      if (act === 'close') closeEquityCurveModal();
      else if (act === 'toggle-dd') { eqm.showDd = !eqm.showDd; eqmSyncControls(); eqmRenderChart(); }
      else if (act === 'toggle-dd-band') { eqm.showDdBand = !eqm.showDdBand; eqmSyncControls(); eqmRenderChart(); }
      else if (act === 'toggle-cf') { eqm.showCf = !eqm.showCf; eqmSyncControls(); eqmRenderChart(); }
      else if (act === 'zoom-in') eqmZoomBy(0.62);
      else if (act === 'zoom-out') eqmZoomBy(1.55);
      else if (act === 'pan-l') eqmPan(-0.28);
      else if (act === 'pan-r') eqmPan(0.28);
      else if (act === 'reset-zoom') eqmResetZoom();
    });

    const stage = eqmBackdrop.querySelector('#eqmStage');
    const getIdxFromClientX = clientX => {
      const g = eqm.geom;
      if (!g || !eqm.data?.n) return null;
      const rc = stage.getBoundingClientRect();
      const x = clientX - rc.left;
      const frac = Math.max(0, Math.min(1, (x - g.padL) / Math.max(1, g.plotW)));
      return Math.round(eqm.viewStart + frac * (eqm.viewEnd - eqm.viewStart));
    };

    stage.addEventListener('wheel', e => {
      if (!eqmOpen || !eqm.data || eqm.data.n < 4) return;
      e.preventDefault();
      const anchor = getIdxFromClientX(e.clientX);
      eqmZoomBy(e.deltaY < 0 ? 0.72 : 1.38, anchor);
    }, { passive: false });

    stage.addEventListener('dblclick', () => {
      if (eqmOpen) eqmResetZoom();
    });

    const touchPts = new Map();
    let pinchLastDist = 0;

    stage.addEventListener('pointerdown', e => {
      if (!eqmOpen || !eqm.geom || !eqm.data || eqm.data.n < 3) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const rc = stage.getBoundingClientRect();
      const x = Math.max(eqm.geom.padL, Math.min(eqm.geom.padL + eqm.geom.plotW, e.clientX - rc.left));
      if (e.pointerType === 'touch') {
        try { stage.setPointerCapture(e.pointerId); } catch {}
        touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touchPts.size === 2) {
          const [a, b] = [...touchPts.values()];
          pinchLastDist = Math.hypot(b.x - a.x, b.y - a.y);
          eqm.drag = null;
          eqmDrawBrush();
        } else if (touchPts.size === 1) {
          pinchLastDist = 0;
          eqm.hoverIdx = getIdxFromClientX(e.clientX);
          eqmUpdateHover();
        }
        return;
      }
      eqm.drag = { id: e.pointerId, startX: x, curX: x };
      try { stage.setPointerCapture(e.pointerId); } catch {}
    });

    stage.addEventListener('pointermove', e => {
      if (!eqmOpen || !eqm.geom) return;
      if (e.pointerType === 'touch' && touchPts.has(e.pointerId)) {
        touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touchPts.size === 2) {
          const [a, b] = [...touchPts.values()];
          const dist = Math.hypot(b.x - a.x, b.y - a.y);
          if (pinchLastDist > 12 && dist > 12) {
            const ratio = pinchLastDist / dist;
            if (Math.abs(ratio - 1) > 0.04) {
              const midX = (a.x + b.x) / 2;
              eqmZoomBy(ratio, getIdxFromClientX(midX));
              pinchLastDist = dist;
            }
          } else {
            pinchLastDist = dist;
          }
          return;
        }
        if (touchPts.size === 1) {
          const idx = getIdxFromClientX(e.clientX);
          if (idx != null && idx !== eqm.hoverIdx) {
            eqm.hoverIdx = idx;
            eqmUpdateHover();
          }
          return;
        }
      }
      const rc = stage.getBoundingClientRect();
      if (eqm.drag && e.pointerId === eqm.drag.id) {
        eqm.drag.curX = Math.max(eqm.geom.padL, Math.min(eqm.geom.padL + eqm.geom.plotW, e.clientX - rc.left));
        eqmDrawBrush();
      }
      const idx = getIdxFromClientX(e.clientX);
      if (idx != null && idx !== eqm.hoverIdx) {
        eqm.hoverIdx = idx;
        eqmUpdateHover();
      }
    });

    const endDrag = e => {
      if (e.pointerType === 'touch' && touchPts.has(e.pointerId)) {
        touchPts.delete(e.pointerId);
        if (touchPts.size < 2) pinchLastDist = 0;
        return;
      }
      if (!eqm.drag || (e.pointerId != null && e.pointerId !== eqm.drag.id)) return;
      const d = eqm.drag;
      eqm.drag = null;
      eqmDrawBrush();
      const dx = Math.abs(d.curX - d.startX);
      if (dx >= 16 && eqm.geom) {
        const x1 = Math.min(d.startX, d.curX);
        const x2 = Math.max(d.startX, d.curX);
        const f1 = (x1 - eqm.geom.padL) / Math.max(1, eqm.geom.plotW);
        const f2 = (x2 - eqm.geom.padL) / Math.max(1, eqm.geom.plotW);
        const span = eqm.viewEnd - eqm.viewStart;
        let i1 = Math.floor(eqm.viewStart + f1 * span);
        let i2 = Math.ceil(eqm.viewStart + f2 * span);
        if (i2 - i1 < 3) {
          const mid = Math.round((i1 + i2) / 2);
          i1 = Math.max(0, mid - 2);
          i2 = Math.min(eqm.data.n - 1, i1 + 3);
        }
        eqm.viewStart = Math.max(0, i1);
        eqm.viewEnd = Math.min(eqm.data.n - 1, Math.max(eqm.viewStart + 1, i2));
        eqmSyncControls();
        eqmRenderChart();
      }
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('pointerleave', () => {
      if (!eqm.drag && touchPts.size === 0) {
        eqm.hoverIdx = null;
        eqmUpdateHover();
      }
    });

    if (typeof ResizeObserver !== 'undefined') {
      eqmRo = new ResizeObserver(() => {
        if (eqmOpen) eqmRenderChart();
      });
      eqmRo.observe(stage);
    }
    return eqmBackdrop;
  }

  function eqmResetZoom() {
    if (!eqm.data) return;
    eqm.viewStart = 0;
    eqm.viewEnd = Math.max(0, eqm.data.n - 1);
    eqmSyncControls();
    eqmRenderChart();
  }

  function eqmZoomBy(factor, anchorIdx = null) {
    if (!eqm.data || eqm.data.n < 3) return;
    const n = eqm.data.n;
    const curSpan = Math.max(1, eqm.viewEnd - eqm.viewStart);
    const minSpan = Math.min(n - 1, Math.max(3, Math.floor(n * 0.04)));
    const nextSpan = Math.max(minSpan, Math.min(n - 1, Math.round(curSpan * factor)));
    const center = anchorIdx != null ? Math.max(eqm.viewStart, Math.min(eqm.viewEnd, anchorIdx)) : Math.round((eqm.viewStart + eqm.viewEnd) / 2);
    const ratio = (center - eqm.viewStart) / curSpan;
    let s = Math.round(center - ratio * nextSpan);
    let e = s + nextSpan;
    if (s < 0) { s = 0; e = Math.min(n - 1, nextSpan); }
    if (e > n - 1) { e = n - 1; s = Math.max(0, e - nextSpan); }
    eqm.viewStart = s;
    eqm.viewEnd = Math.max(s + 1, e);
    eqmSyncControls();
    eqmRenderChart();
  }

  function eqmPan(deltaFrac) {
    if (!eqm.data || eqm.data.n < 3) return;
    const n = eqm.data.n;
    const span = eqm.viewEnd - eqm.viewStart;
    if (span >= n - 1) return;
    const shift = Math.round(span * deltaFrac) || (deltaFrac > 0 ? 1 : -1);
    let s = eqm.viewStart + shift;
    if (s < 0) s = 0;
    if (s + span > n - 1) s = n - 1 - span;
    eqm.viewStart = s;
    eqm.viewEnd = s + span;
    eqmSyncControls();
    eqmRenderChart();
  }

  function eqmSyncControls() {
    if (!eqmBackdrop || !eqm.data) return;
    const d = eqm.data;
    const canPct = d.mode === 'equity' && d.base > 0;
    if (!canPct && eqm.unitMode === 'pct') eqm.unitMode = 'val';
    const seg = eqmBackdrop.querySelector('#eqmUnitSeg');
    if (seg) {
      seg.hidden = !canPct;
      seg.querySelectorAll('[data-eqm-unit]').forEach(b => b.classList.toggle('is-on', b.dataset.eqmUnit === eqm.unitMode));
    }
    const setTog = (act, on, hide = false) => {
      const b = eqmBackdrop.querySelector(`[data-eqm="${act}"]`);
      if (!b) return;
      b.hidden = hide;
      b.classList.toggle('is-on', !!on);
      b.setAttribute('aria-pressed', String(!!on));
    };
    setTog('toggle-dd', eqm.showDd);
    setTog('toggle-dd-band', eqm.showDdBand, !(d.maxDdU > 0));
    setTog('toggle-cf', eqm.showCf, !d.hasCf);

    const zoomed = d.n > 2 && (eqm.viewStart > 0 || eqm.viewEnd < d.n - 1);
    const lbl = eqmBackdrop.querySelector('#eqmRangeLbl');
    if (lbl && d.n > 0) {
      const p0 = d.points[eqm.viewStart], p1 = d.points[eqm.viewEnd];
      lbl.textContent = zoomed
        ? `区间 ${p0?.label || ''} → ${p1?.label || ''} (${eqm.viewEnd - eqm.viewStart + 1}/${d.n})`
        : `全览 ${d.n} 个节点`;
    }
    const panL = eqmBackdrop.querySelector('[data-eqm="pan-l"]');
    const panR = eqmBackdrop.querySelector('[data-eqm="pan-r"]');
    const rst = eqmBackdrop.querySelector('[data-eqm="reset-zoom"]');
    if (panL) panL.disabled = eqm.viewStart <= 0;
    if (panR) panR.disabled = eqm.viewEnd >= d.n - 1;
    if (rst) rst.disabled = !zoomed;
  }

  function eqmRenderKpis() {
    const box = eqmBackdrop?.querySelector('#eqmKpis');
    const d = eqm.data;
    if (!box || !d) return;
    const isEq = d.mode === 'equity';
    const netCls = d.netU > 0 ? 'is-up' : (d.netU < 0 ? 'is-dn' : '');
    const mainVal = isEq ? eqmFmtValU(d.lastY) : eqmFmtSignedU(d.lastY);
    const mainSub = isEq
      ? `${eqmFmtSignedU(d.netU)}${d.netPct != null ? ` (${d.netPct >= 0 ? '+' : ''}${d.netPct.toFixed(2)}%)` : ''}`
      : `共 ${Math.max(0, d.n - (d.points[0]?.y === 0 ? 1 : 0))} 笔结算`;
    const peakPt = d.points[d.peakIdx];
    const troughPt = d.points[d.troughIdx];
    const ddMain = isEq && d.maxDdPct > 0
      ? `-${d.maxDdPct.toFixed(2)}%`
      : (d.maxDdU > 0 ? `-${eqmFmtValU(d.maxDdU)}` : '0');
    const ddSub = d.maxDdU > 0
      ? `${isEq ? `-${eqmFmtValU(d.maxDdU)} · ` : ''}${d.points[d.maxDdStartIdx]?.label || ''} → ${d.points[d.maxDdEndIdx]?.label || ''}`
      : '暂无回撤';
    const cfCard = d.hasCf && d.cfDiffU != null
      ? `<div class="eqm-kpi">
          <span class="eqm-kpi-k">加仓净贡献</span>
          <b class="eqm-kpi-v ${d.cfDiffU >= 0 ? 'is-up' : 'is-dn'}">${eqmFmtSignedU(d.cfDiffU)}</b>
          <span class="eqm-kpi-s">不加仓回撤 ${isEq ? d.cfMaxDdPct.toFixed(2) + '%' : eqmFmtValU(d.cfMaxDdU)}</span>
        </div>`
      : '';
    box.innerHTML = `
      <div class="eqm-kpi">
        <span class="eqm-kpi-k">${isEq ? '当前 / 终值净值' : '累计净盈亏'}</span>
        <b class="eqm-kpi-v ${netCls}">${mainVal}</b>
        <span class="eqm-kpi-s ${netCls}">${mainSub}</span>
      </div>
      <div class="eqm-kpi">
        <span class="eqm-kpi-k">区间最高点</span>
        <b class="eqm-kpi-v is-up">${isEq ? eqmFmtValU(d.peakY) : eqmFmtSignedU(d.peakY)}</b>
        <span class="eqm-kpi-s">${esc(peakPt?.label || '—')}${isEq && peakPt?.pct != null ? ` (${peakPt.pct >= 0 ? '+' : ''}${peakPt.pct.toFixed(1)}%)` : ''}</span>
      </div>
      <div class="eqm-kpi">
        <span class="eqm-kpi-k">区间最低点</span>
        <b class="eqm-kpi-v ${d.troughY < d.base ? 'is-dn' : ''}">${isEq ? eqmFmtValU(d.troughY) : eqmFmtSignedU(d.troughY)}</b>
        <span class="eqm-kpi-s">${esc(troughPt?.label || '—')}${isEq && troughPt?.pct != null ? ` (${troughPt.pct >= 0 ? '+' : ''}${troughPt.pct.toFixed(1)}%)` : ''}</span>
      </div>
      <div class="eqm-kpi">
        <span class="eqm-kpi-k">最大回撤</span>
        <b class="eqm-kpi-v ${d.maxDdU > 0 ? 'is-dn' : ''}">${ddMain}</b>
        <span class="eqm-kpi-s">${esc(ddSub)}</span>
      </div>
      ${cfCard}`;
  }

  function eqmRenderChart() {
    const stage = eqmBackdrop?.querySelector('#eqmStage');
    const svg = eqmBackdrop?.querySelector('#eqmSvg');
    const d = eqm.data;
    if (!stage || !svg || !d || d.n < 2) return;

    const W = Math.max(300, Math.round(stage.clientWidth || 920));
    const H = Math.max(260, Math.round(stage.clientHeight || 420));
    const isMob = W <= 560;
    const padL = isMob ? 54 : 72;
    const padR = 22;
    const padT = 18;
    const padB = 26;
    const ddGap = eqm.showDd ? 24 : 0;
    const usableH = Math.max(180, H - padT - padB - ddGap);
    const ddH = eqm.showDd ? Math.max(58, Math.min(110, Math.round(usableH * 0.25))) : 0;
    const mainH = Math.max(120, usableH - ddH);
    const totalH = padT + mainH + ddGap + ddH + padB;
    const plotW = Math.max(80, W - padL - padR);

    const sIdx = Math.max(0, Math.min(d.n - 2, eqm.viewStart));
    const eIdx = Math.max(sIdx + 1, Math.min(d.n - 1, eqm.viewEnd));
    const slice = d.points.slice(sIdx, eIdx + 1);
    const isPct = eqm.unitMode === 'pct' && d.mode === 'equity' && d.base > 0;
    const isPnl = d.mode === 'pnl';
    const valOf = p => (isPct ? (p.pct ?? 0) : p.y);
    const cfOf = p => (p.cf == null ? null : (isPct ? (p.cfPct ?? 0) : p.cf));
    const baseVal = isPct ? 0 : d.base;

    let minY = baseVal, maxY = baseVal;
    for (const p of slice) {
      const v = valOf(p);
      if (v < minY) minY = v;
      if (v > maxY) maxY = v;
      if (eqm.showCf && d.hasCf) {
        const cv = cfOf(p);
        if (cv != null) {
          if (cv < minY) minY = cv;
          if (cv > maxY) maxY = cv;
        }
      }
    }
    const nice = window.MarketShared.niceAxisTicks(minY, maxY, isMob ? 5 : 6);
    const ySpan = Math.max(1e-9, nice.max - nice.min);
    const xOfIdx = idx => padL + ((idx - sIdx) / Math.max(1, eIdx - sIdx)) * plotW;
    const yOfVal = v => padT + (1 - (v - nice.min) / ySpan) * mainH;

    const baseY = Math.max(padT, Math.min(padT + mainH, yOfVal(baseVal)));
    const lastV = valOf(slice[slice.length - 1]);
    const isUp = lastV >= baseVal;
    const mainCol = isUp ? 'var(--up)' : 'var(--down)';

    const mainPts = slice.map(p => `${xOfIdx(p.idx).toFixed(1)},${yOfVal(valOf(p)).toFixed(1)}`);
    const mainPath = 'M' + mainPts.join(' L');
    const areaPath = `M${xOfIdx(slice[0].idx).toFixed(1)},${baseY.toFixed(1)} L${mainPts.join(' L')} L${xOfIdx(slice[slice.length - 1].idx).toFixed(1)},${baseY.toFixed(1)} Z`;

    let cfPath = '';
    if (eqm.showCf && d.hasCf) {
      const cfPts = slice.filter(p => cfOf(p) != null).map(p => `${xOfIdx(p.idx).toFixed(1)},${yOfVal(cfOf(p)).toFixed(1)}`);
      if (cfPts.length > 1) cfPath = `<path d="M${cfPts.join(' L')}" fill="none" stroke="var(--muted)" stroke-width="1.6" stroke-dasharray="5 4" opacity="0.88"/>`;
    }

    // Y gridlines
    const yGrid = nice.ticks.map(tv => {
      const y = yOfVal(tv);
      if (y < padT - 2 || y > padT + mainH + 2) return '';
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="1" opacity="0.55"/>` +
        `<text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" class="eqm-ax">${esc(eqmFmtAxisVal(tv, isPct, isPnl))}</text>`;
    }).join('');

    // Max drawdown highlight band on main chart
    let ddBandHtml = '';
    if (eqm.showDdBand && d.maxDdU > 0 && d.maxDdEndIdx > d.maxDdStartIdx) {
      const b0 = Math.max(sIdx, d.maxDdStartIdx);
      const b1 = Math.min(eIdx, d.maxDdEndIdx);
      if (b1 > b0) {
        const bx = xOfIdx(b0), bw = Math.max(2, xOfIdx(b1) - bx);
        ddBandHtml = `<rect x="${bx.toFixed(1)}" y="${padT}" width="${bw.toFixed(1)}" height="${mainH}" fill="var(--down)" opacity="0.09"/>`;
      }
    }

    // Key markers: Peak, Trough, Flagged, Latest
    let markersHtml = '';
    let localPeak = slice[0], localTrough = slice[0];
    for (const p of slice) {
      if (valOf(p) > valOf(localPeak)) localPeak = p;
      if (valOf(p) < valOf(localTrough)) localTrough = p;
    }
    if (slice.length <= 80) {
      for (const p of slice) {
        if (!p.flagged) continue;
        markersHtml += `<circle cx="${xOfIdx(p.idx).toFixed(1)}" cy="${yOfVal(valOf(p)).toFixed(1)}" r="4.5" fill="var(--down)" stroke="var(--surface)" stroke-width="1.5"/>`;
      }
    }
    const drawBadgeDot = (p, color, tag, above) => {
      const cx = xOfIdx(p.idx), cy = yOfVal(valOf(p));
      const ty = above ? Math.max(padT + 11, cy - 10) : Math.min(padT + mainH - 5, cy + 16);
      const anchor = cx > padL + plotW - 76 ? 'end' : (cx < padL + 76 ? 'start' : 'middle');
      const tx = anchor === 'end' ? cx - 10 : (anchor === 'start' ? cx + 10 : cx);
      return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4" fill="${color}" stroke="var(--surface)" stroke-width="1.6"/>` +
        `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="${anchor}" class="eqm-pt-lbl" fill="${color}">${esc(tag)} ${esc(eqmFmtAxisVal(valOf(p), isPct, isPnl))}</text>`;
    };
    if (localPeak.idx !== localTrough.idx) {
      markersHtml += drawBadgeDot(localPeak, 'var(--up)', '高', true);
      markersHtml += drawBadgeDot(localTrough, 'var(--down)', '低', false);
    }
    const lastPt = slice[slice.length - 1];
    markersHtml += `<circle cx="${xOfIdx(lastPt.idx).toFixed(1)}" cy="${yOfVal(valOf(lastPt)).toFixed(1)}" r="4.5" fill="${mainCol}" stroke="var(--surface)" stroke-width="2"/>`;

    // X-axis ticks
    const xTop = eqm.showDd ? (padT + mainH + ddGap + ddH) : (padT + mainH);
    const xCount = isMob ? 4 : 6;
    const xTicks = [];
    for (let k = 0; k < xCount; k++) {
      const idx = Math.round(sIdx + (k / Math.max(1, xCount - 1)) * (eIdx - sIdx));
      if (!xTicks.length || xTicks[xTicks.length - 1] !== idx) xTicks.push(idx);
    }
    const xLabels = xTicks.map((idx, ki) => {
      const p = d.points[idx];
      const x = xOfIdx(idx);
      const anchor = ki === 0 ? 'start' : (ki === xTicks.length - 1 ? 'end' : 'middle');
      return `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${xTop}" stroke="var(--border)" stroke-width="1" opacity="0.28"/>` +
        `<text x="${x.toFixed(1)}" y="${(xTop + 16).toFixed(1)}" text-anchor="${anchor}" class="eqm-ax">${esc(p?.label || '')}</text>`;
    }).join('');

    // Underwater Drawdown sub-chart
    let ddHtml = '';
    const ddTop = padT + mainH + ddGap;
    let ddUsePct = d.mode === 'equity' && d.base > 0;
    let ddMin = 0;
    let yOfDd = () => ddTop;
    if (eqm.showDd) {
      const ddValOf = p => (ddUsePct ? (p.ddPct ?? 0) : p.ddU);
      let minD = 0;
      for (const p of slice) { const dv = ddValOf(p); if (dv < minD) minD = dv; }
      const ddNice = window.MarketShared.niceAxisTicks(Math.min(minD, ddUsePct ? -1 : -10), 0, 3);
      ddMin = ddNice.min;
      const ddSpan = Math.max(1e-9, 0 - ddMin);
      yOfDd = v => ddTop + ((0 - v) / ddSpan) * ddH;
      const ddPts = slice.map(p => `${xOfIdx(p.idx).toFixed(1)},${yOfDd(ddValOf(p)).toFixed(1)}`);
      const ddArea = `M${xOfIdx(slice[0].idx).toFixed(1)},${ddTop} L${ddPts.join(' L')} L${xOfIdx(slice[slice.length - 1].idx).toFixed(1)},${ddTop} Z`;
      const ddGrid = ddNice.ticks.map(tv => {
        const y = yOfDd(tv);
        if (y < ddTop - 2 || y > ddTop + ddH + 2) return '';
        const lbl = tv === 0 ? '0' : (ddUsePct ? `${tv.toFixed(Math.abs(tv) >= 10 ? 0 : 1)}%` : eqmFmtAxisVal(tv, false, false));
        return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="1" opacity="0.45"/>` +
          `<text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" class="eqm-ax">${esc(lbl)}</text>`;
      }).join('');
      ddHtml = `
        <text x="${padL}" y="${ddTop - 8}" class="eqm-sub-lbl">回撤深度 (${ddUsePct ? '%' : d.unit})</text>
        ${ddGrid}
        <path d="${ddArea}" fill="var(--down)" opacity="0.18"/>
        <path d="M${ddPts.join(' L')}" fill="none" stroke="var(--down)" stroke-width="1.5" stroke-linejoin="round"/>`;
    }

    svg.setAttribute('viewBox', `0 0 ${W} ${totalH}`);
    svg.style.height = totalH + 'px';
    svg.innerHTML = `
      <defs>
        <linearGradient id="eqmAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${mainCol}" stop-opacity="0.28"/>
          <stop offset="100%" stop-color="${mainCol}" stop-opacity="0.02"/>
        </linearGradient>
      </defs>
      ${yGrid}
      ${xLabels}
      ${ddBandHtml}
      <line x1="${padL}" y1="${baseY.toFixed(1)}" x2="${padL + plotW}" y2="${baseY.toFixed(1)}" stroke="var(--muted)" stroke-width="1.2" stroke-dasharray="4 4" opacity="0.72"/>
      <path d="${areaPath}" fill="url(#eqmAreaGrad)"/>
      ${cfPath}
      <path d="${mainPath}" fill="none" stroke="${mainCol}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
      ${markersHtml}
      ${ddHtml}
      <rect id="eqmBrush" x="0" y="${padT}" width="0" height="${mainH}" fill="var(--accent)" opacity="0.18" stroke="var(--accent)" stroke-width="1" hidden/>
      <g id="eqmCross" hidden>
        <line id="eqmCrossLine" x1="0" y1="${padT}" x2="0" y2="${xTop}" stroke="var(--muted)" stroke-width="1" stroke-dasharray="3 3"/>
        <circle id="eqmCrossDot" cx="0" cy="0" r="5" fill="${mainCol}" stroke="var(--surface)" stroke-width="2"/>
        <circle id="eqmCrossDdDot" cx="0" cy="0" r="3.8" fill="var(--down)" stroke="var(--surface)" stroke-width="1.5" hidden/>
      </g>`;

    eqm.geom = { W, totalH, padL, padR, padT, mainH, ddTop, ddH, plotW, sIdx, eIdx, xOfIdx, yOfVal, valOf, cfOf, yOfDd, ddUsePct, isPct, isPnl };
    eqmUpdateHover();
  }

  function eqmDrawBrush() {
    const brush = eqmBackdrop?.querySelector('#eqmBrush');
    if (!brush) return;
    if (!eqm.drag || Math.abs(eqm.drag.curX - eqm.drag.startX) < 6) {
      brush.setAttribute('hidden', '');
      return;
    }
    const x = Math.min(eqm.drag.startX, eqm.drag.curX);
    const w = Math.abs(eqm.drag.curX - eqm.drag.startX);
    brush.setAttribute('x', x.toFixed(1));
    brush.setAttribute('width', w.toFixed(1));
    brush.removeAttribute('hidden');
  }

  function eqmUpdateHover() {
    const d = eqm.data, g = eqm.geom;
    if (!d || !g || !eqmBackdrop) return;
    const readout = eqmBackdrop.querySelector('#eqmReadout');
    const cross = eqmBackdrop.querySelector('#eqmCross');
    const tip = eqmBackdrop.querySelector('#eqmTip');
    const activeIdx = eqm.hoverIdx != null ? Math.max(g.sIdx, Math.min(g.eIdx, eqm.hoverIdx)) : g.eIdx;
    const p = d.points[activeIdx];
    if (!p) return;

    const isEq = d.mode === 'equity';
    const valStr = isEq ? eqmFmtValU(p.y) : eqmFmtSignedU(p.y);
    const pctStr = isEq && p.pct != null ? ` (${p.pct >= 0 ? '+' : ''}${p.pct.toFixed(2)}%)` : '';
    const dCls = p.delta > 0 ? 'is-up' : (p.delta < 0 ? 'is-dn' : '');
    const deltaStr = p.idx > 0 || p.delta !== 0 ? `变动 <b class="${dCls}">${eqmFmtSignedU(p.delta, 1)}</b>` : '';
    const ddStr = p.ddU < -0.01
      ? `回撤 <b class="is-dn">${isEq && p.ddPct != null ? p.ddPct.toFixed(2) + '%' : eqmFmtSignedU(p.ddU, 1)}</b>`
      : '回撤 <b>0</b>';
    const cfStr = d.hasCf && eqm.showCf && p.cf != null
      ? ` · 不加仓 <b>${eqmFmtValU(p.cf)}</b> (差 <b class="${p.y - p.cf >= 0 ? 'is-up' : 'is-dn'}">${eqmFmtSignedU(p.y - p.cf, 1)}</b>)`
      : '';
    const metaStr = p.meta ? ` · <span class="eqm-meta">${esc(p.meta)}</span>` : '';

    if (readout) {
      readout.innerHTML =
        `<span class="eqm-ro-tag">${eqm.hoverIdx != null ? '当前节点' : '最新节点'} · <b>${esc(p.label)}</b></span>` +
        `<span>${isEq ? '净值' : '累计'} <b class="${p.y >= d.base ? 'is-up' : 'is-dn'}">${valStr}${pctStr}</b></span>` +
        (deltaStr ? `<span>${deltaStr}</span>` : '') +
        `<span>${ddStr}</span>${cfStr}${metaStr}`;
    }

    if (eqm.hoverIdx == null) {
      cross?.setAttribute('hidden', '');
      if (tip) tip.hidden = true;
      return;
    }

    const cx = g.xOfIdx(p.idx);
    const cy = g.yOfVal(g.valOf(p));
    cross?.removeAttribute('hidden');
    const line = eqmBackdrop.querySelector('#eqmCrossLine');
    const dot = eqmBackdrop.querySelector('#eqmCrossDot');
    const ddDot = eqmBackdrop.querySelector('#eqmCrossDdDot');
    if (line) { line.setAttribute('x1', cx.toFixed(1)); line.setAttribute('x2', cx.toFixed(1)); }
    if (dot) { dot.setAttribute('cx', cx.toFixed(1)); dot.setAttribute('cy', cy.toFixed(1)); }
    if (ddDot) {
      if (eqm.showDd) {
        const dv = g.ddUsePct ? (p.ddPct ?? 0) : p.ddU;
        ddDot.setAttribute('cx', cx.toFixed(1));
        ddDot.setAttribute('cy', g.yOfDd(dv).toFixed(1));
        ddDot.removeAttribute('hidden');
      } else {
        ddDot.setAttribute('hidden', '');
      }
    }
    if (tip) {
      if (g.W <= 560) {
        tip.hidden = true;
        return;
      }
      tip.innerHTML =
        `<div class="eqm-tip-h"><b>${esc(p.label)}</b>${p.flagged ? ' <span class="is-dn">● 标记</span>' : ''}</div>` +
        `<div class="eqm-tip-r"><span>${isEq ? '净值' : '累计盈亏'}</span><b class="${p.y >= d.base ? 'is-up' : 'is-dn'}">${valStr}${pctStr}</b></div>` +
        (deltaStr ? `<div class="eqm-tip-r"><span>${isEq ? '节点变动' : '本笔盈亏'}</span><b class="${dCls}">${eqmFmtSignedU(p.delta, 1)}</b></div>` : '') +
        `<div class="eqm-tip-r"><span>当前回撤</span><b class="${p.ddU < -0.01 ? 'is-dn' : ''}">${p.ddU < -0.01 ? (isEq && p.ddPct != null ? `${p.ddPct.toFixed(2)}% (${eqmFmtSignedU(p.ddU, 0)})` : eqmFmtSignedU(p.ddU, 1)) : '0'}</b></div>` +
        (d.hasCf && eqm.showCf && p.cf != null ? `<div class="eqm-tip-r"><span>不加仓对照</span><b>${eqmFmtValU(p.cf)}</b></div>` : '') +
        (p.meta ? `<div class="eqm-tip-m">${esc(p.meta)}</div>` : '');
      tip.hidden = false;
      const tipW = tip.offsetWidth || 190;
      const tipH = tip.offsetHeight || 96;
      const left = (cx + 14 + tipW > g.W - 8) ? Math.max(8, cx - tipW - 14) : (cx + 14);
      const top = Math.max(8, Math.min(g.padT + g.mainH - tipH - 6, cy - tipH * 0.5));
      tip.style.left = Math.round(left) + 'px';
      tip.style.top = Math.round(top) + 'px';
    }
  }

  function openEquityCurveModal(spec = {}) {
    const ms = window.MarketShared;
    if (!ms?.analyzeEquityCurve) return false;
    const data = ms.analyzeEquityCurve(spec);
    if (data.n < 2) {
      showToast('当前节点不足 2 个，暂无法绘制放大资金曲线', 'info', 1800);
      return false;
    }
    const el = eqmEnsureDom();
    eqm.spec = spec;
    eqm.data = data;
    eqm.unitMode = 'val';
    eqm.showDd = true;
    eqm.showCf = true;
    eqm.showDdBand = true;
    eqm.viewStart = 0;
    eqm.viewEnd = data.n - 1;
    eqm.hoverIdx = null;
    eqm.drag = null;

    const titleEl = el.querySelector('#eqmTitle');
    const subEl = el.querySelector('#eqmSub');
    if (titleEl) titleEl.textContent = spec.title || (data.mode === 'equity' ? '账户资金曲线' : '累计盈亏曲线');
    if (subEl) subEl.textContent = spec.subtitle || '';

    eqmOpen = true;
    window.addEventListener('keydown', eqmOnKeyCapture, true);
    openOverlay(el);
    eqmRenderKpis();
    eqmSyncControls();
    requestAnimationFrame(() => eqmRenderChart());
    return true;
  }

  function closeEquityCurveModal() {
    if (!eqmOpen) return;
    eqmOpen = false;
    eqm.drag = null;
    eqm.hoverIdx = null;
    window.removeEventListener('keydown', eqmOnKeyCapture, true);
    if (eqmBackdrop) closeOverlay(eqmBackdrop);
  }

  window.openEquityCurveModal = openEquityCurveModal;
  window.closeEquityCurveModal = closeEquityCurveModal;
  window.isEquityCurveModalOpen = () => eqmOpen;
  window.isTopModalBlocking = (opts = {}) => {
    const qbankOpen = !!(document.getElementById('qbankStudioRoot') && !document.getElementById('qbankStudioRoot').hidden);
    const base = _dlgState.open
      || eqmOpen
      || (typeof window.isTagStudioOpen === 'function' && window.isTagStudioOpen())
      || (typeof window.isPostTradeTagOpen === 'function' && window.isPostTradeTagOpen())
      || (typeof window.isReviewAuditExpanded === 'function' ? window.isReviewAuditExpanded() : (typeof window.isReviewAuditOpen === 'function' && window.isReviewAuditOpen()))
      || (typeof window.isDrillEntryOpen === 'function' && window.isDrillEntryOpen())
      || (typeof window.isTraderReplayOpen === 'function' && window.isTraderReplayOpen())
      || (typeof window.isCryptoDrillOpen === 'function' && window.isCryptoDrillOpen())
      || (typeof window.isCoverageAtlasOpen === 'function' && window.isCoverageAtlasOpen())
      || (typeof window.isReviewCalendarOpen === 'function' && window.isReviewCalendarOpen())
      || (typeof window.MirrorDrawer?.isOpen === 'function' && window.MirrorDrawer.isOpen())
      || qbankOpen
      || !!document.getElementById('qbankModalBackdrop');
    if (base || !opts?.includeOverlays) return base;
    return paletteOpen
      || kbdOpen
      || (typeof window.isLogicStudioOpen === 'function' && window.isLogicStudioOpen())
      || (typeof window.isTrainerConfigOpen === 'function' && window.isTrainerConfigOpen());
  };

  let _polishReady = false;
  function setupRuntimeErrorGuard() {
    const diag = window.__chanlunDiagnostics || (window.__chanlunDiagnostics = []);
    let lastToastAt = 0;
    const isBenign = msg => {
      const s = String(msg || '');
      return !s
        || s === 'Script error.'
        || s.includes('ResizeObserver loop')
        || s.includes('AbortError')
        || s.includes('The user aborted a request');
    };
    const record = (kind, msg, extra = {}) => {
      if (isBenign(msg)) return;
      const entry = {
        at: new Date().toISOString(),
        kind,
        message: String(msg).slice(0, 300),
        source: extra.source ? String(extra.source).split('/').pop() : '',
        line: extra.line || 0,
        col: extra.col || 0,
        stack: extra.stack ? String(extra.stack).slice(0, 800) : '',
      };
      diag.push(entry);
      if (diag.length > 20) diag.shift();
      const now = Date.now();
      if (now - lastToastAt < 15000) return;
      lastToastAt = now;
      window.showToast?.(`⚠ 脚本异常：${entry.message.slice(0, 56)}`, 'warn', {
        ms: 6000,
        action: {
          label: '复制诊断',
          onClick: () => {
            const payload = JSON.stringify({
              ua: navigator.userAgent,
              href: location.pathname,
              recentErrors: diag.slice(-5),
            }, null, 2);
            window.MarketShared?.copyText?.(payload);
            window.showToast?.('✓ 已复制错误诊断信息', 'ok', 1800);
          },
        },
      });
    };
    window.addEventListener('error', ev => {
      record('error', ev?.message || ev?.error?.message, {
        source: ev?.filename,
        line: ev?.lineno,
        col: ev?.colno,
        stack: ev?.error?.stack,
      });
    });
    window.addEventListener('unhandledrejection', ev => {
      const r = ev?.reason;
      const name = r?.name || '';
      if (name === 'AbortError') return;
      record('unhandledrejection', r?.message || String(r || ''), { stack: r?.stack });
    });
  }
  function setupUiPolish() {
    if (_polishReady) return;
    _polishReady = true;
    setupRuntimeErrorGuard();
    setupToolbarPopovers();
    setupIndicatorCount();
    setupSideResizer();
    setupCtxStripPopover();
    syncSymTrigger();
    window.syncThemeButton?.(document.documentElement.dataset.theme || 'dark');
    {
      const sideBtn = document.getElementById('sideToggleBtn');
      const collapsed = document.body.classList.contains('side-collapsed');
      if (sideBtn) {
        sideBtn.innerHTML = `${collapsed ? UI_ICONS.sideClosed : UI_ICONS.sideOpen}<span class="tb-side-lbl">${collapsed ? '展开' : '侧栏'}</span>`;
      }
    }

    document.getElementById('symTrigger')?.addEventListener('click', () => window.toggleSymPalette());
    document.getElementById('symSelect')?.addEventListener('change', () => setTimeout(syncSymTrigger, 20));
    document.getElementById('kbdHelpBtn')?.addEventListener('click', () => window.toggleKbdModal());
    document.getElementById('focusChartBtn')?.addEventListener('click', () => toggleFocusChart());
    document.getElementById('focusExitPill')?.addEventListener('click', () => setFocusChart(false));

    // 工具栏「已练 N 局」可直达战绩 Tab，收起侧栏时自动展开
    document.getElementById('practiceCount')?.addEventListener('click', () => {
      if (typeof isSideCollapsed === 'function' && isSideCollapsed() && typeof setSideCollapsed === 'function') {
        setSideCollapsed(false);
      }
      if (typeof setSideTab === 'function') setSideTab('practice');
    });

    // 侧栏 Tab 滑动胶囊首帧与窗口变化对齐
    const sideTabs = document.getElementById('sideTabs');
    if (sideTabs) {
      requestAnimationFrame(() => syncTabIndicator(sideTabs, '.side-tab.active', true));
      new ResizeObserver(entries => {
        const w = entries?.[entries.length - 1]?.contentRect?.width;
        if (w > 0) syncTabIndicator(sideTabs, '.side-tab.active', true);
      }).observe(sideTabs);
    }

    // 顶层 Spotlight (Cmd/Ctrl+K) 与 ? 快捷键速查（捕获阶段：穿透所有工作台，盲测自动脱敏，Esc 最优先关闭）
    window.addEventListener('keydown', e => {
      if (window.uiDialog?.isOpen?.()) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        if (eqmOpen) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        window.toggleSymPalette();
        return;
      }
      if (e.key === 'Escape') {
        if (paletteOpen) { e.preventDefault(); e.stopImmediatePropagation(); closeSymPalette(); return; }
        if (kbdOpen) { e.preventDefault(); e.stopImmediatePropagation(); closeKbdModal(); return; }
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key === '?') {
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
        if (paletteOpen || eqmOpen) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        window.toggleKbdModal();
      }
    }, true);

    // 全局热键: G 开关逻辑台 · T 标签 · C 复盘日历 · 逐层 Esc
    window.addEventListener('keydown', e => {
      if (window.uiDialog?.isOpen?.()) return;
      if (e.key === 'Escape') {
        if (eqmOpen) { e.preventDefault(); e.stopImmediatePropagation(); closeEquityCurveModal(); return; }
        const tagOpen = typeof window.isTagStudioOpen === 'function' && window.isTagStudioOpen();
        const ptagOpen = typeof window.isPostTradeTagOpen === 'function' && window.isPostTradeTagOpen();
        const tagOverPtag = tagOpen && !!document.getElementById('tagStudioRoot')?.classList.contains('is-over-ptag');
        if (tagOverPtag) {
          e.preventDefault(); e.stopImmediatePropagation(); window.closeTagStudio?.(); return;
        }
        if (ptagOpen) {
          e.preventDefault(); e.stopImmediatePropagation();
          if (typeof window.PostTradeTagCard?.handleEscape === 'function') window.PostTradeTagCard.handleEscape();
          else window.PostTradeTagCard?.close?.(false);
          return;
        }
        if (tagOpen) {
          e.preventDefault(); e.stopImmediatePropagation(); window.closeTagStudio?.(); return;
        }
        if (typeof window.MirrorDrawer?.isOpen === 'function' && window.MirrorDrawer.isOpen()) {
          e.preventDefault(); e.stopImmediatePropagation();
          if (typeof window.MirrorDrawer.handleEscape === 'function') window.MirrorDrawer.handleEscape();
          else window.MirrorDrawer.close?.();
          return;
        }
        if (typeof window.isReviewCalendarOpen === 'function' && window.isReviewCalendarOpen()) {
          e.preventDefault(); e.stopImmediatePropagation(); window.closeReviewCalendar?.(); return;
        }
        if (typeof window.isTraderReplayOpen === 'function' && window.isTraderReplayOpen()) {
          e.preventDefault(); e.stopImmediatePropagation(); window.closeTraderReplay?.(); return;
        }
        if (typeof window.isDrillEntryOpen === 'function' && window.isDrillEntryOpen()) {
          e.preventDefault(); e.stopImmediatePropagation(); window.requestCloseDrillEntry?.(); return;
        }
        if (paletteOpen) { e.preventDefault(); e.stopImmediatePropagation(); closeSymPalette(); return; }
        if (kbdOpen) { e.preventDefault(); e.stopImmediatePropagation(); closeKbdModal(); return; }
        if (typeof window.isLogicStudioOpen === 'function' && window.isLogicStudioOpen()) {
          e.preventDefault(); e.stopImmediatePropagation(); window.closeLogicStudio?.(); return;
        }
        if (typeof window.isTrainerConfigOpen === 'function' && window.isTrainerConfigOpen()) {
          e.preventDefault(); e.stopImmediatePropagation(); window.closeTrainerConfig?.(); return;
        }
        if (ctxTipEl && !ctxTipEl.hidden) { e.preventDefault(); closeCtxTip(); return; }
        if (typeof window.ReplayHud?.isPopOpen === 'function' && window.ReplayHud.isPopOpen()) {
          e.preventDefault(); window.ReplayHud.closePop(); return;
        }
        const openPop = document.querySelector('[data-pop-panel]:not([hidden]):not(.is-closing)');
        if (openPop) { e.preventDefault(); window.closeToolbarPopovers?.(); return; }
        if (typeof qoIsOpen === 'function' && qoIsOpen()) {
          e.preventDefault(); qoClose?.(); return;
        }
        if (typeof window.StructureAnnotator?.isPicking === 'function' && window.StructureAnnotator.isPicking()) {
          e.preventDefault(); window.StructureAnnotator.cancelTool(false); return;
        }
        if (typeof closePosPopup === 'function' && typeof posPopup !== 'undefined' && posPopup) {
          e.preventDefault(); closePosPopup(); return;
        }
        if (window.PosManager?.isOpen?.()) {
          e.preventDefault(); window.PosManager.toggle(false); return;
        }
        if (_focusChartOn) {
          e.preventDefault(); setFocusChart(false); return;
        }
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
      const isHomeView = document.body.classList.contains('is-home');
      const topModalOpen = typeof window.isTopModalBlocking === 'function'
        ? window.isTopModalBlocking()
        : (eqmOpen
          || (typeof window.isTagStudioOpen === 'function' && window.isTagStudioOpen())
          || (typeof window.isPostTradeTagOpen === 'function' && window.isPostTradeTagOpen())
          || (typeof window.isDrillEntryOpen === 'function' && window.isDrillEntryOpen())
          || (typeof window.isTraderReplayOpen === 'function' && window.isTraderReplayOpen())
          || (typeof window.isCryptoDrillOpen === 'function' && window.isCryptoDrillOpen())
          || (typeof window.isCoverageAtlasOpen === 'function' && window.isCoverageAtlasOpen())
          || (typeof window.isReviewCalendarOpen === 'function' && window.isReviewCalendarOpen())
          || (typeof window.MirrorDrawer?.isOpen === 'function' && window.MirrorDrawer.isOpen())
          || (document.getElementById('qbankStudioRoot') && !document.getElementById('qbankStudioRoot').hidden)
          || !!document.getElementById('qbankModalBackdrop'));
      const anyOverlayOpen = topModalOpen || paletteOpen || kbdOpen
        || (typeof window.isLogicStudioOpen === 'function' && window.isLogicStudioOpen())
        || (typeof window.isTrainerConfigOpen === 'function' && window.isTrainerConfigOpen());
      if (e.key.toLowerCase() === 'f') {
        if (anyOverlayOpen || isHomeView) return;
        e.preventDefault();
        toggleFocusChart();
      } else if (e.key.toLowerCase() === 'g') {
        if (topModalOpen || paletteOpen || kbdOpen || (typeof window.isTrainerConfigOpen === 'function' && window.isTrainerConfigOpen())) return;
        e.preventDefault();
        if (typeof window.toggleLogicStudio === 'function') window.toggleLogicStudio();
        else window.LazyFeatures?.ensure('logic').then(() => window.toggleLogicStudio?.());
      } else if (e.key.toLowerCase() === 'd') {
        if (anyOverlayOpen || isHomeView || (typeof qoIsOpen === 'function' && qoIsOpen())) return;
        const ctlId = (typeof trLocked === 'function' && trLocked()) ? 'trainerCtl' : 'replayCtl';
        const btnId = ctlId === 'trainerCtl' ? 'trainerDrillBtn' : 'replayDrillBtn';
        const ctl = document.getElementById(ctlId);
        const db = document.getElementById(btnId);
        if (ctl && ctl.style.display !== 'none' && db && db.style.display !== 'none' && !db.disabled) { e.preventDefault(); db.click(); }
      } else if (e.key.toLowerCase() === 'm') {
        if (anyOverlayOpen || isHomeView || (typeof qoIsOpen === 'function' && qoIsOpen())) return;
        if (typeof window.isManualReplayActive === 'function' && window.isManualReplayActive()) {
          e.preventDefault();
          window.openReplayCapture?.();
        }
      } else if (e.key.toLowerCase() === 't') {
        if (eqmOpen || (typeof window.isPostTradeTagOpen === 'function' && window.isPostTradeTagOpen())
          || (typeof window.isReviewAuditExpanded === 'function' ? window.isReviewAuditExpanded() : (typeof window.isReviewAuditOpen === 'function' && window.isReviewAuditOpen()))
          || (typeof window.isCryptoDrillOpen === 'function' && window.isCryptoDrillOpen())
          || (typeof window.isCoverageAtlasOpen === 'function' && window.isCoverageAtlasOpen())
          || (typeof window.isReviewCalendarOpen === 'function' && window.isReviewCalendarOpen())
          || (typeof window.isDrillEntryOpen === 'function' && window.isDrillEntryOpen())
          || (typeof window.isTraderReplayOpen === 'function' && window.isTraderReplayOpen())
          || (typeof window.MirrorDrawer?.isOpen === 'function' && window.MirrorDrawer.isOpen())
          || (document.getElementById('qbankStudioRoot') && !document.getElementById('qbankStudioRoot').hidden)
          || !!document.getElementById('qbankModalBackdrop')) return;
        if (typeof qoIsOpen === 'function' && qoIsOpen()) return;
        e.preventDefault();
        if (typeof window.toggleTagStudio === 'function') window.toggleTagStudio();
        else window.LazyFeatures?.ensure('tags').then(() => window.toggleTagStudio?.());
      } else if (e.key.toLowerCase() === 'c') {
        if (isHomeView) return;
        if (eqmOpen || (typeof window.isPostTradeTagOpen === 'function' && window.isPostTradeTagOpen())
          || (typeof window.isReviewAuditExpanded === 'function' ? window.isReviewAuditExpanded() : (typeof window.isReviewAuditOpen === 'function' && window.isReviewAuditOpen()))
          || (typeof window.isTagStudioOpen === 'function' && window.isTagStudioOpen())
          || (typeof window.isCryptoDrillOpen === 'function' && window.isCryptoDrillOpen())
          || (typeof window.isCoverageAtlasOpen === 'function' && window.isCoverageAtlasOpen())
          || (typeof window.isDrillEntryOpen === 'function' && window.isDrillEntryOpen())
          || (typeof window.isTraderReplayOpen === 'function' && window.isTraderReplayOpen())
          || (typeof window.MirrorDrawer?.isOpen === 'function' && window.MirrorDrawer.isOpen())
          || (document.getElementById('qbankStudioRoot') && !document.getElementById('qbankStudioRoot').hidden)
          || !!document.getElementById('qbankModalBackdrop')) return;
        if (typeof qoIsOpen === 'function' && qoIsOpen()) return;
        e.preventDefault();
        if (typeof window.toggleReviewCalendar === 'function') window.toggleReviewCalendar();
        else window.LazyFeatures?.ensure('calendar').then(() => window.toggleReviewCalendar?.());
      } else if (e.key.toLowerCase() === 'j') {
        if (isHomeView) return;
        if (anyOverlayOpen || eqmOpen
          || (typeof window.isPostTradeTagOpen === 'function' && window.isPostTradeTagOpen())
          || (typeof window.isReviewAuditExpanded === 'function' ? window.isReviewAuditExpanded() : (typeof window.isReviewAuditOpen === 'function' && window.isReviewAuditOpen()))
          || (typeof window.isTagStudioOpen === 'function' && window.isTagStudioOpen())
          || (typeof window.isReviewCalendarOpen === 'function' && window.isReviewCalendarOpen())
          || (typeof window.isCryptoDrillOpen === 'function' && window.isCryptoDrillOpen())
          || (typeof window.isCoverageAtlasOpen === 'function' && window.isCoverageAtlasOpen())
          || (typeof window.isDrillEntryOpen === 'function' && window.isDrillEntryOpen())
          || (typeof window.isTraderReplayOpen === 'function' && window.isTraderReplayOpen())
          || (document.getElementById('qbankStudioRoot') && !document.getElementById('qbankStudioRoot').hidden)
          || !!document.getElementById('qbankModalBackdrop')) return;
        if (typeof qoIsOpen === 'function' && qoIsOpen()) return;
        if (typeof trLocked === 'function' && trLocked()) return;
        e.preventDefault();
        if (typeof window.PracticeGoals?.startTodayDrill === 'function') window.PracticeGoals.startTodayDrill();
        else window.LazyFeatures?.ensure('goals').then(() => window.PracticeGoals?.startTodayDrill?.());
      } else if (e.key.toLowerCase() === 'v') {
        if (anyOverlayOpen || document.body.classList.contains('is-home')) return;
        if (typeof qoIsOpen === 'function' && qoIsOpen()) return;
        if (window.PosManager?.toggle?.() !== undefined) {
          e.preventDefault();
        }
      } else if (e.key.toLowerCase() === 'x') {
        if (anyOverlayOpen || document.body.classList.contains('is-home')) return;
        if (typeof qoIsOpen === 'function' && qoIsOpen()) return;
        if (typeof positions !== 'undefined' && Array.isArray(positions) && positions.length > 0 && window.PosManager?.openQuickClose) {
          e.preventDefault();
          window.PosManager.openQuickClose();
        }
      } else if (typeof inReplay === 'function' && inReplay() && !(typeof trLocked === 'function' && trLocked())) {
        // 普通复盘模式键盘控制：← / → 前后步进，Space 播放/暂停（无弹层打开时）
        if (anyOverlayOpen) return;
        if (typeof qoIsOpen === 'function' && qoIsOpen()) return;
        if (e.key === 'ArrowRight') { e.preventDefault(); stopPlay?.(); stepReplay?.(1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); stopPlay?.(); stepReplay?.(-1); }
        else if (e.key === ' ') { e.preventDefault(); togglePlay?.(); }
      }
    });
  }
  window.setupUiPolish = setupUiPolish;
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', setupUiPolish, { once: true });
  else setupUiPolish();
})();
