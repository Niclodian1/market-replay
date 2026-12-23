// js/34-practice-goals-ui.js — 顶栏每周目标进度环、周目标弹层、「今日一局」一键开练与过程分展示
(function (root) {
  'use strict';

  const Core = () => root.PracticeGoalsCore;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

  const ST = {
    booted: false,
    editing: false,
    goals: null,
    progress: null,
    refreshTimer: 0,
  };

  function getPracticeStore() {
    if (typeof PracticeStore !== 'undefined') return PracticeStore;
    return root.PracticeStore || null;
  }

  function readSessions() {
    const ps = getPracticeStore();
    return typeof ps?.list === 'function' ? ps.list() : [];
  }

  function todaySymOf(goals) {
    return ['BTC', 'ETH', 'SOL'].includes(goals?.focusSym) ? goals.focusSym : 'BTC';
  }

  function scoreClass(grade) {
    if (grade === 'A') return 'grade-a';
    if (grade === 'B') return 'grade-b';
    if (grade === 'C') return 'grade-c';
    if (grade === 'D') return 'grade-d';
    return 'is-watch';
  }

  // 可复用的过程分徽章 HTML（用于盲测揭示横幅、主图答案横幅、复盘日历日详情）
  function renderScoreBadgeHtml(session, opts = {}) {
    const C = Core();
    if (!C || !session) return '';
    const res = C.scoreSession(session);
    const compact = !!opts.compact;
    if (res.watchOnly) {
      if (opts.hideWatch) return '';
      return `<span class="pg-score-chip is-watch${compact ? ' is-compact' : ''}" title="${esc(res.summaryText)}">${compact ? '观望' : '过程分 · 观望局'}</span>`;
    }
    const tip = `过程分 ${res.score} / 100（${res.grade} 级，不看盈亏）\n${res.summaryText}`;
    const cls = `pg-score-chip ${scoreClass(res.grade)}${compact ? ' is-compact' : ''}`;
    if (compact) {
      return `<span class="${cls}" title="${esc(tip)}"><b>${res.score}</b>分·${res.grade}</span>`;
    }
    return `<span class="${cls}" title="${esc(tip)}"><span class="pg-sc-lbl">过程分</span><b>${res.score}</b><span class="pg-sc-g">${res.grade}</span></span>`;
  }

  function maybeCelebrate(prog) {
    const C = Core();
    if (!C || !prog || !prog.allMet || !prog.weekStartYmd) return;
    try {
      if (localStorage.getItem(C.CELEBRATE_KEY) === prog.weekStartYmd) return;
      localStorage.setItem(C.CELEBRATE_KEY, prog.weekStartYmd);
    } catch {}
    const scorePart = prog.avgScore != null ? ` · 均分 ${prog.avgScore}` : '';
    root.showToast?.(`🎉 本周练习目标全部达成！（${prog.validSessions} 局 · ${prog.activeDays} 天${scorePart}）`, 'ok', 4200);
  }

  function renderChip(prog) {
    const chip = document.getElementById('goalChip');
    const txt = document.getElementById('goalChipTxt');
    if (!chip || !prog) return;
    const fg = chip.querySelector('.gr-fg');
    const ringPct = prog.allMet ? 100 : Math.max(0, Math.min(100, prog.pct.sessions));
    if (fg) fg.setAttribute('stroke-dasharray', `${ringPct} 100`);
    if (txt) {
      txt.textContent = prog.allMet
        ? `${prog.validSessions}/${prog.goals.sessions} ✓`
        : `${prog.validSessions}/${prog.goals.sessions}`;
    }
    chip.classList.toggle('is-met', !!prog.allMet);
    chip.classList.toggle('is-todo', !prog.todayDone && !prog.allMet);
    const scopeLbl = prog.goals.focusSym === 'ALL' ? '全品种' : prog.goals.focusSym;
    const scoreStr = prog.avgScore != null ? `${prog.avgScore}分 (${prog.avgGrade})` : '暂无评分';
    chip.title = `本周目标（${scopeLbl}）：有效局 ${prog.validSessions}/${prog.goals.sessions} · 活跃 ${prog.activeDays}/${prog.goals.days} 天 · 过程分 ${scoreStr} · 快捷键 J 今日一局`;
  }

  function renderPanel(prog) {
    const panel = document.getElementById('goalPopPanel');
    if (!panel || !prog) return;
    const g = prog.goals;
    const scopeLbl = g.focusSym === 'ALL' ? '全品种' : g.focusSym;
    const tSym = todaySymOf(g);

    if (ST.editing) {
      const C = Core();
      panel.innerHTML = `
        <div class="pg-head">
          <div class="pg-title"><b>⚙ 目标与今日一局设置</b></div>
          <button type="button" class="pg-ico-btn" data-pg-act="cancel-edit" title="返回进度" aria-label="返回进度">✕</button>
        </div>
        <div class="pg-form">
          <div class="pg-field">
            <label>专注统计品种</label>
            <div class="seg pg-seg" data-pg-group="focusSym">
              ${C.VALID_FOCUS_SYMS.map(s => `<button type="button" data-pg-opt="focusSym" data-val="${s}" class="${g.focusSym === s ? 'active' : ''}">${s === 'ALL' ? '全部' : s}</button>`).join('')}
            </div>
          </div>
          <div class="pg-field">
            <label>今日一局周期</label>
            <div class="seg pg-seg" data-pg-group="tf">
              ${C.VALID_TFS.map(t => `<button type="button" data-pg-opt="tf" data-val="${t}" class="${g.tf === t ? 'active' : ''}">${t}</button>`).join('')}
            </div>
          </div>
          <div class="pg-field">
            <label>今日一局步数</label>
            <div class="seg pg-seg" data-pg-group="forward">
              ${C.VALID_FORWARDS.map(f => `<button type="button" data-pg-opt="forward" data-val="${f}" class="${g.forward === f ? 'active' : ''}">${f}根</button>`).join('')}
            </div>
          </div>
          <div class="pg-num-grid">
            <label class="pg-num-item">
              <span>每周有效局</span>
              <input type="number" id="pgInpSessions" min="1" max="200" step="1" value="${g.sessions}">
            </label>
            <label class="pg-num-item">
              <span>每周活跃天</span>
              <input type="number" id="pgInpDays" min="1" max="7" step="1" value="${g.days}">
            </label>
            <label class="pg-num-item">
              <span>过程分目标</span>
              <input type="number" id="pgInpScore" min="0" max="100" step="5" value="${g.minScore}">
            </label>
          </div>
          <div class="pg-form-hint">有效局口径：结束状态为「完成 / 爆仓」且步数 ≥ ${C.MIN_VALID_STEPS} 步；专注「全部」时今日一局默认抽 BTC。</div>
          <div class="pg-form-acts">
            <button type="button" class="btn btn-primary pg-save-btn" data-pg-act="save-edit">保存设置</button>
            <button type="button" class="btn btn-ghost" data-pg-act="cancel-edit">取消</button>
          </div>
        </div>`;
    } else {
      const scoreVal = prog.avgScore != null ? `${prog.avgScore}分 · ${prog.avgGrade}` : '待成交';
      const scoreSub = g.minScore > 0 ? `目标 ≥ ${g.minScore}` : '不设下限';
      const scoreCls = prog.met.score && prog.avgScore != null ? 'is-met' : (prog.avgScore != null && prog.avgScore < g.minScore ? 'is-warn' : '');
      const streakHtml = prog.streak >= 1
        ? `<span class="pg-streak">🔥 连刷 ${prog.streak} 天</span>`
        : `<span class="pg-streak is-muted">本周 ${prog.steps} 步</span>`;

      panel.innerHTML = `
        <div class="pg-head">
          <div class="pg-title">
            <b>本周练习目标</b>
            <span class="pg-scope-tag">${esc(scopeLbl)}</span>
          </div>
          <button type="button" class="pg-ico-btn" data-pg-act="edit" title="修改目标与今日一局参数" aria-label="目标设置">⚙</button>
        </div>
        <div class="pg-status-row">
          <span class="pg-today-pill ${prog.todayDone ? 'is-done' : 'is-todo'}">${prog.todayDone ? '✅ 今日已练' : '⏳ 今日待开练'}</span>
          ${streakHtml}
        </div>
        <div class="pg-bars">
          <div class="pg-bar-item${prog.met.sessions ? ' is-met' : ''}">
            <div class="pg-bar-top">
              <span>有效局数 <small>≥30步</small></span>
              <b class="tnum">${prog.validSessions} / ${g.sessions}</b>
            </div>
            <div class="pg-bar-track"><i style="width:${prog.pct.sessions}%"></i></div>
          </div>
          <div class="pg-bar-item${prog.met.days ? ' is-met' : ''}">
            <div class="pg-bar-top">
              <span>活跃天数</span>
              <b class="tnum">${prog.activeDays} / ${g.days} 天</b>
            </div>
            <div class="pg-bar-track"><i style="width:${prog.pct.days}%"></i></div>
          </div>
          <div class="pg-bar-item ${scoreCls}">
            <div class="pg-bar-top">
              <span>平均过程分 <small>${esc(scoreSub)}</small></span>
              <b class="tnum">${esc(scoreVal)}</b>
            </div>
            <div class="pg-bar-track"><i style="width:${prog.pct.score}%"></i></div>
          </div>
        </div>
        <button type="button" class="btn btn-primary pg-today-btn" id="pgStartTodayBtn" data-pg-act="start-today">
          <span class="pg-tb-main">▶ 今日一局 · ${esc(tSym)} ${esc(g.tf)} · ${g.forward} 根</span>
          <span class="pg-tb-sub">从未覆盖空白区随机抽段盲测 · 快捷键 J</span>
        </button>
        <div class="pg-foot">
          <button type="button" class="pg-link-btn" data-pg-act="open-calendar">📅 复盘日历</button>
          <button type="button" class="pg-link-btn" data-pg-act="open-atlas">◷ 覆盖图谱</button>
        </div>`;
    }

    if (!panel.hidden) {
      const btn = document.getElementById('goalChip');
      root.uiMotion?.positionPopover?.(btn, panel);
    }
  }

  function refresh(opts = {}) {
    const C = Core();
    if (!C) return null;
    ST.goals = C.loadGoals();
    ST.progress = C.weeklyProgress(readSessions(), ST.goals);
    renderChip(ST.progress);
    renderPanel(ST.progress);
    if (opts.celebrate) maybeCelebrate(ST.progress);
    return ST.progress;
  }

  function scheduleRefresh(opts = {}) {
    if (ST.refreshTimer) clearTimeout(ST.refreshTimer);
    ST.refreshTimer = setTimeout(() => {
      ST.refreshTimer = 0;
      refresh(opts);
    }, 260);
  }

  async function startTodayDrill() {
    const C = Core();
    if (!C) return;
    root.closeToolbarPopovers?.();

    if (typeof TR !== 'undefined' && TR.active && !TR.revealed) {
      root.showToast?.('⚠ 当前有进行中的主图练习，请先结束再开启今日一局', 'warn', 2400);
      return;
    }
    if (typeof positions !== 'undefined' && Array.isArray(positions) && positions.length) {
      root.showToast?.('⚠ 当前有未平仓持仓，请先平仓再开始练习', 'warn', 2400);
      return;
    }

    try {
      if (!root.CryptoDrillUI && root.LazyFeatures?.ensure) {
        await root.LazyFeatures.ensure('cryptoDrill');
      }
    } catch (err) {
      root.showToast?.('⚠ 加密复盘模块加载失败：' + (err?.message || err), 'warn', 2600);
      return;
    }
    if (!root.CryptoDrillUI?.open) {
      root.showToast?.('⚠ 加密复盘模块尚未就绪', 'warn', 2200);
      return;
    }

    // 若存在未揭示的进行中加密盲测局或本地中断草稿，先让用户确认继续还是开新局
    const cdSt = root.CryptoDrillUI.state;
    const hasInMem = !!(cdSt && cdSt.drill && !cdSt.revealed && cdSt.mode === 'blind' && !cdSt.replayReviewSession);
    const savedDraft = !hasInMem ? root.CryptoDrillUI.getPendingDraft?.() : null;
    if (hasInMem || savedDraft) {
      const startFresh = confirm(
        '检测到未完成的加密盲测局。\n\n• 确定：将旧局归档为「中断」并开启新的「今日一局」\n• 取消：直接打开并继续上一局'
      );
      if (!startFresh) {
        root.CryptoDrillUI.open();
        return;
      }
      if (hasInMem) root.CryptoDrillUI.archiveActiveAsInterrupted?.();
      else if (savedDraft) root.CryptoDrillUI.archivePendingDraft?.();
    }

    const goals = C.loadGoals();
    ST.goals = goals;
    const sym = todaySymOf(goals);
    const tf = goals.tf;
    const tfSec = C.TF_SEC[tf] || 900;
    const forward = goals.forward;
    const sessions = readSessions();
    const manualStore = root.ReplayCoverage?.getStore?.() || null;

    let sc = null;
    let gaps = [];
    if (root.CoverageCore?.aggregateCryptoCoverage) {
      try {
        const cry = root.CoverageCore.aggregateCryptoCoverage({
          symbols: [sym],
          tfs: [tf],
          sessions,
          manualStore,
        });
        sc = cry?.matrix?.[tf]?.bySymbol?.[sym] || null;
        if (sc && root.CoverageCore.findUncoveredGaps) {
          gaps = root.CoverageCore.findUncoveredGaps(sc, { limit: 12 }) || [];
        }
      } catch (e) {
        console.warn('[PracticeGoals] coverage gap calc failed:', e);
      }
    }

    const pick = C.pickTodayWindow({
      coverage: sc,
      gaps,
      tfSec,
      forward,
      pre: 340,
      tail: 60,
    });

    root.CryptoDrillUI.open({
      fresh: true,
      symbols: [sym],
      tf,
      mode: 'blind',
      forward,
      targetStartSec: pick.targetStartSec,
      topic: 'today',
    });

    root.showToast?.(
      `🎯 今日一局已就绪：${sym} · ${tf} · ${forward} 根${pick.fromGap ? '（未覆盖空白区）' : ''}`,
      'ok',
      2600
    );
  }

  function wirePanelEvents() {
    const panel = document.getElementById('goalPopPanel');
    const chip = document.getElementById('goalChip');
    if (!panel) return;

    // 每次点击顶栏目标环展开前刷新最新进度（并退出编辑态）
    chip?.addEventListener('click', () => {
      if (ST.editing) ST.editing = false;
      refresh();
    });

    panel.addEventListener('click', async e => {
      const optBtn = e.target.closest('[data-pg-opt]');
      if (optBtn) {
        const group = optBtn.dataset.pgOpt;
        panel.querySelectorAll(`[data-pg-opt="${group}"]`).forEach(b => {
          b.classList.toggle('active', b === optBtn);
        });
        return;
      }

      const actBtn = e.target.closest('[data-pg-act]');
      if (!actBtn) return;
      const act = actBtn.dataset.pgAct;
      if (act === 'edit') {
        ST.editing = true;
        renderPanel(ST.progress || refresh());
      } else if (act === 'cancel-edit') {
        ST.editing = false;
        renderPanel(ST.progress || refresh());
      } else if (act === 'save-edit') {
        const activeVal = group => panel.querySelector(`[data-pg-opt="${group}"].active`)?.dataset.val;
        const next = Core().saveGoals({
          focusSym: activeVal('focusSym') || ST.goals?.focusSym,
          tf: activeVal('tf') || ST.goals?.tf,
          forward: Number(activeVal('forward')) || ST.goals?.forward,
          sessions: Number(document.getElementById('pgInpSessions')?.value),
          days: Number(document.getElementById('pgInpDays')?.value),
          minScore: Number(document.getElementById('pgInpScore')?.value),
        });
        ST.goals = next;
        ST.editing = false;
        refresh();
        root.showToast?.(`✓ 目标已保存：${next.focusSym === 'ALL' ? '全品种' : next.focusSym} · 周 ${next.sessions} 局 / ${next.days} 天 · 今日一局 ${next.tf} ${next.forward} 根`, 'ok', 2400);
      } else if (act === 'start-today') {
        await startTodayDrill();
      } else if (act === 'open-calendar') {
        root.closeToolbarPopovers?.();
        if (root.LazyFeatures?.ensure) await root.LazyFeatures.ensure('calendar');
        root.openReviewCalendar?.();
      } else if (act === 'open-atlas') {
        root.closeToolbarPopovers?.();
        const sym = todaySymOf(ST.goals || Core().loadGoals());
        const tf = (ST.goals || Core().loadGoals()).tf;
        root.CoverageUI?.openAtlas?.({ tab: 'crypto', cryptoSym: sym, cryptoTf: tf });
      }
    });
  }

  function setupPracticeGoals() {
    if (ST.booted) return;
    ST.booted = true;
    wirePanelEvents();
    refresh();

    const ps = getPracticeStore();
    if (typeof ps?.onChange === 'function') {
      ps.onChange(ev => {
        scheduleRefresh({ celebrate: ev?.type === 'put' && !ev?.silent });
      });
    }
    if (ps?.ready && typeof ps.ready.then === 'function') {
      ps.ready.then(() => refresh()).catch(() => {});
    }
  }

  root.setupPracticeGoals = setupPracticeGoals;
  root.PracticeGoals = {
    setup: setupPracticeGoals,
    refresh,
    score: s => Core()?.scoreSession(s) || null,
    renderScoreBadgeHtml,
    startTodayDrill,
    getProgress: () => ST.progress || refresh(),
    getGoals: () => ST.goals || Core()?.loadGoals(),
  };
})(typeof window !== 'undefined' ? window : globalThis);
