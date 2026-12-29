// js/00-lazy-loader.js — 重型功能模块按需动态加载器 (首屏 0 KB / 0 解析耗时 / 0 内存)
// 支持两种模式:
//   - 生产打包模式 (默认): 加载 dist/feat-<name>.bundle.js (单个 .br 压缩包)
//   - 开发源码模式 (?dev=1): 逐个加载原始 js/*.js 便于断点调试
(function (root) {
  'use strict';

  const BUNDLE_V = '20261229r2';
  const DEV_MODE = typeof location !== 'undefined' && new URLSearchParams(location.search).get('dev') === '1';

  const FEATURES = {
    coverage: {
      bundle: `dist/feat-coverage.bundle.js?v=${BUNDLE_V}`,
      devFiles: ['js/32-coverage-atlas.js'],
      onReady() {},
    },
    calendar: {
      bundle: `dist/feat-calendar.bundle.js?v=${BUNDLE_V}`,
      devFiles: ['js/33-review-calendar-core.js', 'js/33-review-calendar-ui.js'],
      onReady() {
        if (typeof window.setupReviewCalendar === 'function' && !window._reviewCalBooted) {
          window._reviewCalBooted = true;
          try { window.setupReviewCalendar(); } catch (e) { console.warn('[lazy:calendar]', e); }
        }
      },
    },
    goals: {
      bundle: `dist/feat-goals.bundle.js?v=${BUNDLE_V}`,
      devFiles: ['js/34-practice-goals-ui.js'],
      onReady() {
        if (typeof window.setupPracticeGoals === 'function' && !window._practiceGoalsBooted) {
          window._practiceGoalsBooted = true;
          try { window.setupPracticeGoals(); } catch (e) { console.warn('[lazy:goals]', e); }
        }
      },
    },
    cryptoDrill: {
      bundle: `dist/feat-crypto-drill.bundle.js?v=${BUNDLE_V}`,
      devFiles: ['js/31-crypto-drill-core.js', 'js/31-crypto-drill-ui.js'],
      onReady() {
        if (typeof window.setupCryptoDrill === 'function' && !window._cryptoDrillBooted) {
          window._cryptoDrillBooted = true;
          try { window.setupCryptoDrill(); } catch (e) { console.warn('[lazy:cryptoDrill]', e); }
        }
      },
    },
    traderReplay: {
      bundle: `dist/feat-trader.bundle.js?v=${BUNDLE_V}`,
      devFiles: ['js/30-trader-replay-core.js', 'js/30-trader-replay-ui.js'],
      onReady() {
        if (typeof window.setupTraderReplay === 'function' && !window._traderReplayBooted) {
          window._traderReplayBooted = true;
          try { window.setupTraderReplay(); } catch (e) { console.warn('[lazy:traderReplay]', e); }
        }
      },
    },
    drill: {
      bundle: `dist/feat-drill.bundle.js?v=${BUNDLE_V}`,
      devFiles: ['js/06-drill-core.js', 'js/29-drill-entry.js'],
      onReady() {
        if (typeof window.setupDrillEntry === 'function' && !window._drillBooted) {
          window._drillBooted = true;
          try { window.setupDrillEntry(); } catch (e) { console.warn('[lazy:drill]', e); }
        }
      },
    },
    tags: {
      bundle: `dist/feat-tags.bundle.js?v=${BUNDLE_V}`,
      devFiles: ['js/28-tag-studio.js'],
      onReady() {
        if (typeof window.setupTagStudio === 'function' && !window._tagsBooted) {
          window._tagsBooted = true;
          try { window.setupTagStudio(); } catch (e) { console.warn('[lazy:tags]', e); }
        }
      },
    },
    draw: {
      bundle: `dist/feat-draw.bundle.js?v=${BUNDLE_V}`,
      devFiles: ['lightweight-charts-drawing.standalone.production.js', 'js/08-draw.js'],
      onReady() {
        if (typeof setupDrawings === 'function' && !window._drawingsBooted) {
          window._drawingsBooted = true;
          try { setupDrawings(); } catch (e) { console.warn('[lazy:draw]', e); }
        }
      },
    },
    logic: {
      bundle: `dist/feat-logic.bundle.js?v=${BUNDLE_V}`,
      devFiles: ['js/21-logic-core.js', 'js/22-logic-studio.js'],
      onReady() {
        if (typeof window.setupLogicStudio === 'function' && !window._logicBooted) {
          window._logicBooted = true;
          try { window.setupLogicStudio(); } catch (e) { console.warn('[lazy:logic]', e); }
        }
      },
    },
    struct: {
      bundle: `dist/feat-struct.bundle.js?v=${BUNDLE_V}`,
      devFiles: ['js/25-struct-core.js', 'js/25-struct-ui.js'],
      onReady() {
        if (typeof window.StructureAnnotator?.setup === 'function' && !window._structBooted) {
          window._structBooted = true;
          try { window.StructureAnnotator.setup(); } catch (e) { console.warn('[lazy:struct]', e); }
        }
      },
    },
    shelf: {
      bundle: `dist/feat-shelf.bundle.js?v=${BUNDLE_V}`,
      devFiles: ['js/24-shelf-core.js', 'js/24-shelf-overlay.js'],
      onReady() {
        if (typeof window.ShelfDetector?.setup === 'function' && !window._shelfBooted) {
          window._shelfBooted = true;
          try { window.ShelfDetector.setup(); } catch (e) { console.warn('[lazy:shelf]', e); }
        }
      },
    },
    qbank: {
      bundle: `dist/feat-qbank.bundle.js?v=${BUNDLE_V}`,
      devFiles: ['js/holding-core.js', 'js/28-case-index.js', 'js/28-retrieval-core.js', 'js/qbank-core.js', 'js/28-mirror-drawer.js', 'js/28-qbank-rag.js'],
      onReady() {
        if (typeof window.QBankUI?.setup === 'function' && !window._qbankBooted) {
          window._qbankBooted = true;
          try { window.QBankUI.setup(); } catch (e) { console.warn('[lazy:qbank]', e); }
        }
      },
    },
    indicators: {
      bundle: `dist/feat-indicators.bundle.js?v=${BUNDLE_V}`,
      devFiles: [
        'js/12-ma-dual.js', 'js/13-cover67.js', 'js/13-annotation-signals.js',
        'js/13-annotation-form.js', 'js/13-manual-evidence.js', 'js/13-manual.js',
        'js/13-ma20-structure.js', 'js/13-annotate.js', 'js/14-cover67-indicator.js',
        'js/15-ma20-structure.js', 'js/18-macd-3seg.js',
      ],
      onReady() {
        if (typeof applySeries === 'function' && typeof _hasInitialData !== 'undefined' && _hasInitialData) {
          try {
            if (typeof cover67IndicatorRefresh === 'function') cover67IndicatorRefresh();
            if (typeof ma20StructureRefresh === 'function') ma20StructureRefresh();
            if (typeof macd3segRefresh === 'function') macd3segRefresh();
            if (typeof candleSeries !== 'undefined' && typeof buildMarkers === 'function') {
              candleSeries.setMarkers(buildMarkers(activeView));
            }
          } catch (e) { console.warn('[lazy:indicators]', e); }
        }
      },
    },
  };

  const _loaded = new Set();
  const _pending = new Map();

  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = false;
      s.onload = () => res();
      s.onerror = () => rej(new Error('加载模块失败: ' + src));
      document.head.appendChild(s);
    });
  }

  async function ensure(name) {
    if (_loaded.has(name)) return true;
    if (_pending.has(name)) return _pending.get(name);
    const spec = FEATURES[name];
    if (!spec) return false;

    const p = (async () => {
      if (DEV_MODE) {
        for (const f of spec.devFiles) await loadScript(f);
      } else {
        try {
          await loadScript(spec.bundle);
        } catch {
          // 若本地未构建 dist/ bundle, 自动回退逐文件加载源码
          for (const f of spec.devFiles) await loadScript(f);
        }
      }
      _loaded.add(name);
      spec.onReady?.();
      return true;
    })();
    _pending.set(name, p);
    try {
      return await p;
    } finally {
      _pending.delete(name);
    }
  }

  function wireLazyTriggers() {
    const runLazy = async (name, after, label = '功能模块') => {
      try {
        await ensure(name);
        if (typeof after === 'function') after();
      } catch (e) {
        console.warn(`[lazy:${name}]`, e);
        window.showToast?.(`⚠ ${label}加载失败，请检查网络或刷新重试`, 'warn', 2600);
      }
    };

    // 1. 画线菜单
    document.getElementById('drawPopBtn')?.addEventListener('pointerenter', () => { ensure('draw').catch(() => {}); }, { once: true, passive: true });
    document.getElementById('drawPopBtn')?.addEventListener('click', () => { ensure('draw').catch(() => {}); }, { capture: true, once: true });
    document.getElementById('drawToggle')?.addEventListener('click', e => {
      if (_loaded.has('draw')) return;
      const btn = e.target.closest('button[data-tool]');
      if (!btn) return;
      e.stopImmediatePropagation();
      runLazy('draw', () => btn.click(), '画线模块');
    }, true);

    // 2. 指标菜单（MA突破 / 结构V3 / 三段背离）
    document.getElementById('indicatorPopBtn')?.addEventListener('pointerenter', () => { ensure('indicators').catch(() => {}); }, { once: true, passive: true });
    document.getElementById('indicatorPopBtn')?.addEventListener('click', () => { ensure('indicators').catch(() => {}); }, { capture: true, once: true });
    document.getElementById('indicatorToggle')?.addEventListener('click', e => {
      if (_loaded.has('indicators')) return;
      const btn = e.target.closest('button');
      if (!btn) return;
      e.stopImmediatePropagation();
      runLazy('indicators', () => btn.click(), '指标模块');
    }, true);
    ['annBtn', 'manualAddToolbar'].forEach(id => {
      document.getElementById(id)?.addEventListener('click', e => {
        if (_loaded.has('indicators')) return;
        const btn = e.currentTarget;
        e.stopImmediatePropagation();
        runLazy('indicators', () => btn.click(), '标注模块');
      }, true);
    });

    // 3. 逻辑台按钮与快捷键 G
    document.getElementById('logicStudioBtn')?.addEventListener('click', e => {
      if (_loaded.has('logic')) return;
      e.stopImmediatePropagation();
      runLazy('logic', () => window.openLogicStudio?.(), '逻辑台模块');
    }, true);

    // 3b. 标签管理按钮与快捷键 T
    ['trainerDrillBtn', 'replayDrillBtn'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('pointerenter', () => { ensure('drill').catch(() => {}); }, { once: true, passive: true });
      el.addEventListener('click', () => {
        runLazy('drill', () => window.openDrillEntry?.(id === 'replayDrillBtn' ? 'replay' : 'trainer'), '下钻模块');
      });
    });
    document.getElementById('tagStudioBtn')?.addEventListener('pointerenter', () => { ensure('tags').catch(() => {}); }, { once: true, passive: true });
    document.getElementById('tagStudioBtn')?.addEventListener('click', e => {
      e.preventDefault();
      if (_loaded.has('tags')) { window.toggleTagStudio?.(); return; }
      runLazy('tags', () => window.toggleTagStudio?.(), '标签管理模块');
    });
    ['reviewCalendarBtn', 'prOpenCalendarBtn'].forEach(id => {
      const btn = document.getElementById(id);
      if (!btn) return;
      btn.addEventListener('pointerenter', () => { ensure('calendar').catch(() => {}); }, { once: true, passive: true });
      btn.addEventListener('click', e => {
        e.preventDefault();
        runLazy('calendar', () => {
          if (id === 'reviewCalendarBtn') window.toggleReviewCalendar?.();
          else window.openReviewCalendar?.();
        }, '复盘日历模块');
      });
    });
    try {
      const wantCal = location.hash === '#review-calendar' || new URLSearchParams(location.search).get('view') === 'review-calendar';
      if (wantCal) {
        ensure('calendar').then(() => window.openReviewCalendar?.()).catch(() => {});
      }
    } catch {}

    // 4. 结构工作台与「结构」Tab
    document.querySelector('[data-side-tab="struct"]')?.addEventListener('click', () => { ensure('struct').catch(() => {}); }, { once: true });
    document.getElementById('openStructStudioBtn')?.addEventListener('click', e => {
      if (_loaded.has('struct')) return;
      e.stopImmediatePropagation();
      runLazy('struct', () => document.getElementById('openStructStudioBtn')?.click(), '结构标注模块');
    }, true);

    // 5. 箱体按钮
    document.querySelector('#overlayToggle button[data-ov="shelf"]')?.addEventListener('click', e => {
      if (_loaded.has('shelf')) return;
      const btn = e.currentTarget;
      e.stopImmediatePropagation();
      runLazy('shelf', () => btn.click(), '箱体模块');
    }, true);

    // 5b. 题库顶栏一级按钮、侧栏 Tab、实盘档案与历史镜像按钮
    const syncQBankBadgeFast = () => {
      try {
        if (window.QBankUI?.getSummaryCounts) {
          const s = window.QBankUI.getSummaryCounts();
          const txt = s.due > 99 ? '99+' : (s.due ? String(s.due) : '');
          const tb = document.getElementById('qbankTopBadge');
          if (tb) { tb.textContent = txt; tb.hidden = !txt; }
          const sb = document.getElementById('sideTabQbankBadge');
          if (sb) sb.textContent = txt;
          return;
        }
        const qs = JSON.parse(localStorage.getItem('chan.qbank.questions.v1') || '[]');
        const prog = JSON.parse(localStorage.getItem('chan.holding.progress.v1') || '{}') || {};
        const qTb = prog.tombstones?.questions || {};
        const cTb = prog.tombstones?.cases || {};
        const now = Date.now();
        const dueN = Array.isArray(qs)
          ? qs.filter(q => q && q.id && !qTb[q.id] && !(q.caseId && cTb[q.caseId]) && (Number(q.due) || 0) <= now).length
          : 0;
        const txt = dueN > 99 ? '99+' : (dueN ? String(dueN) : '');
        const tb = document.getElementById('qbankTopBadge');
        if (tb) { tb.textContent = txt; tb.hidden = !txt; }
        const sb = document.getElementById('sideTabQbankBadge');
        if (sb) sb.textContent = txt;
      } catch {}
    };
    syncQBankBadgeFast();
    window.addEventListener('chanlun:qbank-changed', syncQBankBadgeFast);

    const qbankTopBtn = document.getElementById('qbankTopBtn');
    if (qbankTopBtn) {
      qbankTopBtn.addEventListener('pointerenter', () => { ensure('qbank').catch(() => {}); }, { once: true, passive: true });
      qbankTopBtn.addEventListener('click', () => {
        runLazy('qbank', () => window.QBankUI?.openStudio({ tab: 'train' }), '题库模块');
      });
    }
    document.querySelector('[data-side-tab="qbank"]')?.addEventListener('click', () => {
      ensure('qbank').then(() => window.QBankUI?.renderSideTab?.()).catch(() => {});
    });
    ['qbankRagBtn', 'jRagBtn'].forEach(id => {
      document.getElementById(id)?.addEventListener('click', () => {
        runLazy('qbank', () => {
          const ctx = typeof window.getVisibleRightBar === 'function' ? window.getVisibleRightBar(220) : null;
          if (typeof window.MirrorDrawer?.open === 'function') window.MirrorDrawer.open(ctx || {});
          else window.QBankUI?.openRag?.();
        }, '历史镜像模块');
      });
    });
    document.getElementById('jWorkbenchBtn')?.addEventListener('click', () => {
      runLazy('qbank', () => window.QBankUI?.openStudio({ tab: 'ledger' }), '题库工作台');
    });

    // 5c. 交易员实盘三周期逐根回放工坊按钮与深链接 (#trader-replay / ?view=trader-replay)
    const trpBtn = document.getElementById('traderReplayBtn');
    if (trpBtn) {
      trpBtn.addEventListener('pointerenter', () => { ensure('traderReplay').catch(() => {}); }, { once: true, passive: true });
      trpBtn.addEventListener('click', () => {
        runLazy('traderReplay', () => window.openTraderReplay?.(), '交易员回放模块');
      });
    }
    try {
      const wantTrp = location.hash === '#trader-replay' || new URLSearchParams(location.search).get('view') === 'trader-replay';
      if (wantTrp) {
        ensure('traderReplay').then(() => window.openTraderReplay?.()).catch(() => {});
      }
    } catch {}

    // 5d. 加密货币专属复盘与多币联动练习工坊按钮与深链接 (#crypto-drill / ?view=crypto-drill)
    const cdBtn = document.getElementById('cryptoDrillBtn');
    if (cdBtn) {
      cdBtn.addEventListener('pointerenter', () => { ensure('cryptoDrill').catch(() => {}); }, { once: true, passive: true });
      cdBtn.addEventListener('click', () => {
        runLazy('cryptoDrill', () => window.openCryptoDrill?.(), '加密货币复盘模块');
      });
    }
    try {
      const wantCd = location.hash === '#crypto-drill' || new URLSearchParams(location.search).get('view') === 'crypto-drill';
      if (wantCd) {
        ensure('cryptoDrill').then(() => window.openCryptoDrill?.()).catch(() => {});
      }
    } catch {}

    // 5e. 顶栏周目标进度环与「今日一局」按需/空闲挂载
    const goalChip = document.getElementById('goalChip');
    if (goalChip) {
      goalChip.addEventListener('pointerenter', () => { ensure('goals').catch(() => {}); }, { once: true, passive: true });
      goalChip.addEventListener('click', () => {
        if (!_loaded.has('goals')) {
          runLazy('goals', () => {
            window.PracticeGoals?.refresh?.();
            const panel = document.getElementById('goalPopPanel');
            if (panel && !panel.hidden) window.uiMotion?.positionPopover?.(goalChip, panel);
          }, '目标进度模块');
        }
      });
    }

    // 6. 首屏出图后的空闲预热: 首页概览态跳过重型工作台预热，进入工作台后再悄悄挂载
    const idle = root.requestIdleCallback || (fn => setTimeout(fn, 180));
    let _preheatStarted = false;
    const scheduleWorkspacePreheat = () => {
      if (_preheatStarted) return;
      _preheatStarted = true;
      idle(() => {
        // 默认工作台显示「逻辑」Tab, 空闲时悄然挂载侧栏内容与顶栏周目标环
        ensure('logic').catch(() => {});
        ensure('goals').catch(() => {});
        try {
          if (localStorage.getItem('chanlun.cover67.indicator.v1') === 'on' ||
              localStorage.getItem('chanlun.macd3seg.v3') === 'on' ||
              new URLSearchParams(location.search).get('cover67')) {
            ensure('indicators').catch(() => {});
          }
          if (localStorage.getItem('chanlun.shelf.on.v1') === '1') {
            ensure('shelf').catch(() => {});
          }
          if (localStorage.getItem('chan_drawings_v2') || localStorage.getItem('chan_drawings_v2:BTC')) {
            ensure('draw').catch(() => {});
          }
        } catch {}
      });
    };
    if (!document.body.classList.contains('is-home')) {
      scheduleWorkspacePreheat();
    } else if (typeof MutationObserver === 'function') {
      const mo = new MutationObserver(() => {
        if (!document.body.classList.contains('is-home')) {
          mo.disconnect();
          scheduleWorkspacePreheat();
        }
      });
      mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }
  }

  root.LazyFeatures = { ensure, isLoaded: n => _loaded.has(n), wireLazyTriggers };
  root.LazyFeat = root.LazyFeatures;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wireLazyTriggers, { once: true });
    else wireLazyTriggers();
  }
})(typeof window !== 'undefined' ? window : globalThis);
