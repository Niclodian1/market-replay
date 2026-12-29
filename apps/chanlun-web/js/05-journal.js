// js/05-journal.js — 账户制交易日志(v2): 多笔持仓 / 比例平仓 / 爆仓 / CSV
// ---- 复盘开单 + 交易日志(localStorage 持久化, CSV 导出) ----
// 支持盈利加仓(只能用本笔订单浮盈: 还可加 = 浮盈 − 已投用加仓本金) + 一键加满 + 平仓逻辑必填;
// 练习(盲测)模式加仓理由可留空, 自动记为「浮盈加仓」; 复盘模式仍必填, 保持规则沉淀。
// 浮动盈亏随回放逐根K线实时刷新(updateLivePnl 由 refreshAll 驱动)。
// v2 账户制: 每模式独立本金(初始100,000U), 开仓占用保证金、平仓结算盈亏;
// 支持多笔同时持仓与按比例部分平仓; 单笔亏损≥其保证金自动离场,
// 账户净值≤0 视为爆仓(练习强制结束, 复盘重置本金)。盈利加仓仍限本笔浮盈。
const JKEY = 'chan_journal_v1';
const ACCT_KEY = 'chan_account_v2';
const INIT_CAPITAL = 100000;
const jLoad = () => { try { return JSON.parse(localStorage.getItem(JKEY)) || []; } catch { return []; } };
function jSave(arr){
  try{localStorage.setItem(JKEY,JSON.stringify(arr));}
  catch(error){
    if(!trLocked()||!TR.research)throw error;
    console.warn('交易日志写入失败；练习操作仍会写入练习存档。',error);
  }
}
const acctLoad = () => { try { return JSON.parse(localStorage.getItem(ACCT_KEY)) || {}; } catch { return {}; } };
const acctSave = o => localStorage.setItem(ACCT_KEY, JSON.stringify(o));
const curModeKey = () => (TR.active && !TR.revealed) ? 'trainer' : 'replay';
const acctBal = () => {
  const a = acctLoad(), m = curModeKey();
  return typeof a[m] === 'number' ? a[m] : INIT_CAPITAL;
};
function syncCapitalToAvailMargin(){
  const el = document.getElementById('jCapital');
  if (!el) return;
  const bal = Math.max(0, acctBal());
  const avail = Math.floor(bal * 100) / 100;
  el.value = avail > 0 ? String(Number(avail.toFixed(2))) : '0';
  el.max = String(avail);
}
window.syncCapitalToAvailMargin = syncCapitalToAvailMargin;
const acctAdj = d => {
  const a = acctLoad(), m = curModeKey();
  const base = typeof a[m] === 'number' ? a[m] : INIT_CAPITAL;
  a[m] = +(base + d).toFixed(6);
  acctSave(a);
  syncCapitalToAvailMargin();
};
const acctResetTo = v => {
  const a = acctLoad();
  a[curModeKey()] = v;
  acctSave(a);
  syncCapitalToAvailMargin();
};
const acctReset = () => acctResetTo(INIT_CAPITAL);

const RPOS_KEY = 'chan_replay_positions_v1';
let positions = [];      // 多笔持仓 [{id, sym, tf, side, stop, entries:[{t,price,capital,leverage,logic}]}]
let posSeq = 1;
function saveReplayPositions(){
  if (typeof TR !== 'undefined' && TR.active) return;
  try {
    if (positions.length) localStorage.setItem(RPOS_KEY, JSON.stringify(positions));
    else localStorage.removeItem(RPOS_KEY);
  } catch {}
}
function restoreReplayPositions(){
  if (typeof TR !== 'undefined' && TR.active) return;
  try {
    const raw = JSON.parse(localStorage.getItem(RPOS_KEY) || 'null');
    if (!Array.isArray(raw)) return;
    const valid = raw.filter(p => p && typeof p === 'object' && p.sym && p.tf && Array.isArray(p.entries) && p.entries.length > 0 && ['多', '空'].includes(p.side));
    if (!valid.length) return;
    positions = valid;
    const maxId = valid.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0);
    if (maxId >= posSeq) posSeq = maxId + 1;
  } catch {}
}
const posById = id => positions.find(p => p.id === id);
// 持仓绑定开仓时的品种+周期: 结算/浮盈/止损只在匹配的布局下执行,
// 否则切品种后 curBar 取到别品种价格 → 入场/出场价混源(天文数字盈亏 bug 的根源)
const posLayoutOk = pos => (pos.sym === currentSym || pos.sym === DATA.meta.symbol) && pos.tf === activeTF;

function curBar(){
  const v = trLocked() ? 'raw' : activeView;
  if (typeof visibleFrameInfo === 'function'){
    const vf = visibleFrameInfo(v);
    return vf.len ? vf.bars[vf.len - 1] : null;
  }
  const cs = candlesFor(v);
  return cs.length ? cs[cs.length-1] : null;
}

// 获取当前主图有效查询锚点：回放/盲测严格取 replayT 因果末根；普通看图取当前视口最右侧可见 K 线（修复永远查 10 年最末一根的旧缺陷）
window.getVisibleRightBar = function getVisibleRightBar(tailLimit = 220){
  const lim = Math.max(20, Number(tailLimit) || 220);
  const inTr = typeof TR !== 'undefined' && !!TR.active;
  const inRep = typeof inReplay === 'function' && inReplay();
  const vf = typeof visibleFrameInfo === 'function' ? visibleFrameInfo('raw') : null;
  const rawBars = vf ? vf.bars : (typeof candlesFor === 'function' ? candlesFor('raw') : []);
  const rawLen = vf ? vf.len : rawBars.length;
  if (!rawLen) return null;

  let idx = rawLen - 1;
  if (!inTr && !inRep && typeof chart !== 'undefined' && chart?.timeScale){
    try {
      const range = chart.timeScale().getVisibleLogicalRange();
      if (range && Number.isFinite(range.to)){
        const winOff = typeof chartWinOffset === 'function' ? chartWinOffset() : 0;
        idx = Math.max(0, Math.min(rawLen - 1, Math.floor(range.to) + winOff));
      }
    } catch {}
  }
  const bar = rawBars[idx];
  if (!bar) return null;
  const bars = typeof prBars === 'function'
    ? prBars(-Infinity, bar.time, { tailLimit: lim })
    : rawBars.slice(Math.max(0, idx - lim + 1), idx + 1).map(b => [b.time, b.open, b.high, b.low, b.close, b.volume ?? 0]);
  return {
    mode: inTr ? 'practice' : 'main',
    sym: typeof currentSym !== 'undefined' ? currentSym : '',
    tf: typeof activeTF !== 'undefined' ? activeTF : '1D',
    bar,
    bars,
    barIdx: Math.max(0, bars.length - 1),
    t0: bar.time,
    blind: typeof trLocked === 'function' ? trLocked() : false,
    revealed: inTr ? !!TR.revealed : true,
    sessionId: inTr ? (TR.archiveId || TR.startWallTs || null) : null,
    sessionStart: inTr && Number.isFinite(TR.startTs) ? TR.startTs : null,
    decisionCommitted: inTr
      ? (positions.length > 0 || (TR.session?.length || 0) > 0 || (TR.research?.decisions?.length || 0) > 0)
      : false,
  };
};
const _JMS = () => (typeof window !== 'undefined' && window.MarketShared) || globalThis.MarketShared;
const posCapital = pos => pos.entries.reduce((a,e) => a + e.capital, 0);
// 账户实际占用的保证金 / 均价 / 盈亏 / 1R / 推保本均委托给 MarketShared 统一实现，与加密复盘单一事实来源对齐
const posMargin = pos => _JMS().posMarginOf(pos);
const posAvgEntry = pos => _JMS().posAvgEntryOf(pos);
const pnlOf = (pos, price) => _JMS().posPnlAt(pos, price);
function posValue(pos, price){
  // 当前持仓金额(名义价值) = Σ 数量(币) × 现价; 数量 = 本金×杠杆/入场价, 多空同理
  return pos.entries.reduce((a,e) => a + e.capital * e.leverage / e.price, 0) * price;
}
const ensureRisk = pos => _JMS().ensurePosRisk(pos);
const rNow = (pos, price) => _JMS().posRAt(pos, price);
const fmtR = r => (r == null || !Number.isFinite(r) ? '—' : (r >= 0 ? '+' : '') + r.toFixed(2) + 'R');
function posBeState(pos, bar){
  if (!pos || !posLayoutOk(pos) || !bar) return { avg: 0, ok: false, protected: false, canBe: false, ready: false, r: null };
  return _JMS().posBeState(pos, bar.close);
}
function applyCardBeBtn(beBtn, st){
  if (!beBtn) return;
  beBtn.classList.remove('is-protected', 'is-be-ready', 'is-muted');
  if (st.protected){
    beBtn.disabled = true;
    beBtn.classList.add('is-protected');
    beBtn.textContent = '✓ 已保本';
    beBtn.title = '止损已位于均价保本/盈利保护位';
  } else if (st.canBe){
    beBtn.disabled = false;
    if (st.ready) beBtn.classList.add('is-be-ready');
    beBtn.textContent = st.ready ? '🛡 推保本' : '🛡 保本';
    beBtn.title = st.ready
      ? `浮盈已达 ${fmtR(st.r)}，建议一键将止损推至均价 ${st.avg} (快捷键 E)`
      : `一键将止损推至当前持仓均价 ${st.avg} (快捷键 E)`;
  } else {
    beBtn.disabled = true;
    beBtn.classList.add('is-muted');
    beBtn.textContent = '🛡 保本';
    beBtn.title = '浮盈脱离成本后可用';
  }
}
function syncTopBeButtons(){
  const bar = curBar();
  const activeMode = typeof inReplay === 'function' && inReplay() && !(typeof TR !== 'undefined' && TR.active && TR.revealed);
  const mine = activeMode ? positions.filter(p => posLayoutOk(p)) : [];
  const states = mine.map(p => ({ pos: p, st: posBeState(p, bar) }));
  const canList = states.filter(x => x.st.canBe);
  const readyList = states.filter(x => x.st.ready);
  const allProt = states.length > 0 && states.every(x => x.st.protected);
  const show = activeMode && mine.length > 0;
  for (const id of ['replayBeBtn', 'trainerBeBtn']){
    const btn = document.getElementById(id);
    if (!btn) continue;
    btn.style.display = show ? '' : 'none';
    if (!show) continue;
    btn.classList.remove('is-protected', 'is-be-ready', 'is-muted');
    if (canList.length > 0){
      btn.disabled = false;
      if (readyList.length > 0) btn.classList.add('is-be-ready');
      const cnt = canList.length > 1 ? `(${canList.length})` : '';
      btn.innerHTML = `🛡 推保本${cnt} <kbd>E</kbd>`;
      btn.title = readyList.length > 0
        ? `有 ${readyList.length} 笔浮盈 ≥+1.5R 未保本，点击或按 E 一键推至均价`
        : `一键将 ${canList.length} 笔浮盈持仓止损推至各自均价 (快捷键 E)`;
    } else if (allProt){
      btn.disabled = true;
      btn.classList.add('is-protected');
      btn.innerHTML = '✓ 已保本';
      btn.title = '全部持仓已处于保本或盈利保护位';
    } else {
      btn.disabled = true;
      btn.classList.add('is-muted');
      btn.innerHTML = '🛡 推保本 <kbd>E</kbd>';
      btn.title = '持仓浮盈脱离成本后可一键推保本';
    }
  }
  const posActBtn = document.getElementById('replayPosActBtn');
  if (posActBtn){
    posActBtn.style.display = show ? '' : 'none';
    if (show){
      const sumPnl = bar ? mine.reduce((a, p) => a + pnlOf(p, bar.close), 0) : 0;
      posActBtn.classList.toggle('is-up', sumPnl >= 0);
      posActBtn.classList.toggle('is-dn', sumPnl < 0);
      posActBtn.textContent = `⚡ 减仓/全平(${mine.length})`;
    } else if (typeof closeQuickPosPop === 'function'){
      closeQuickPosPop();
    }
  }
  window.PosManager?.sync?.();
}
function pushPosBreakeven(pos){
  if (!pos || !posLayoutOk(pos)) return false;
  const st = posBeState(pos, curBar());
  if (st.protected){
    window.showToast?.(`✓ #${pos.id} 已处于保本保护位`, 'info', 1600);
    return false;
  }
  if (!st.canBe){
    window.showToast?.('⚠ 当前未脱离成本，暂无法直接推至保本', 'warn', 2200);
    return false;
  }
  updatePositionStop(pos, st.avg, '一键推保本');
  ensureRisk(pos);
  prCheckpoint();
  renderJournal();
  window.showToast?.(`🛡 #${pos.id} 止损已推至保本 ${st.avg}`, 'ok', 1800);
  return true;
}
function pushAllBreakeven(){
  const activeMode = typeof inReplay === 'function' && inReplay() && !(typeof TR !== 'undefined' && TR.active && TR.revealed);
  if (!activeMode) return 0;
  const bar = curBar();
  const mine = positions.filter(p => posLayoutOk(p));
  if (!mine.length){
    window.showToast?.('当前没有可推保本的持仓', 'info', 1600);
    return 0;
  }
  const states = mine.map(p => ({ pos: p, st: posBeState(p, bar) }));
  const targets = states.filter(x => x.st.canBe);
  if (!targets.length){
    const allProt = states.every(x => x.st.protected);
    window.showToast?.(allProt ? '✓ 全部持仓已处于保本保护位' : '⚠ 当前持仓尚未脱离成本，暂无法推保本', allProt ? 'info' : 'warn', 2000);
    return 0;
  }
  for (const { pos, st } of targets){
    updatePositionStop(pos, st.avg, '一键推保本');
    ensureRisk(pos);
  }
  prCheckpoint();
  renderJournal();
  if (targets.length === 1){
    const { pos, st } = targets[0];
    window.showToast?.(`🛡 #${pos.id} 止损已推至保本 ${st.avg}`, 'ok', 1800);
  } else {
    window.showToast?.(`🛡 已一键推保本 ${targets.length} 笔浮盈持仓`, 'ok', 2000);
  }
  return targets.length;
}
// 盈利加仓预算: 只能用本笔订单浮盈加仓。
// 还可加 = 当前浮动盈亏 − 已投用的加仓本金(首笔开仓本金不计入消耗);
// 浮盈回吐时余额随之收缩, 保底为 0(浮亏状态禁止加仓)。
function addBudget(pos){
  if (!pos || !posLayoutOk(pos)) return { u:0, used:0, avail:0 };
  const bar = curBar();
  return bar ? _JMS().addBudgetOf(pos, bar.close) : { u:0, used:0, avail:0 };
}
// 账户净值 = 可用余额 + 全部在仓占用保证金 + 当前布局持仓浮动盈亏
// (跨品种持仓的保证金同样已从可用余额扣除, 切换品种时不能漏加否则净值虚减甚至误判爆仓)
const acctEquity = () => {
  const bar = curBar();
  const cur = positions.filter(p => posLayoutOk(p));
  const used = positions.reduce((a,p) => a + posMargin(p), 0);
  const floatPnl = bar ? cur.reduce((a,p) => a + pnlOf(p, bar.close), 0) : 0;
  return acctBal() + used + floatPnl;
};
const posColorById = pid => POS_COLORS[(pid - 1) % POS_COLORS.length];
const POS_EXPECTS = ['短线', '中线', '长线'];
const POS_EXP_CLS = { '短线': 'exp-short', '中线': 'exp-mid', '长线': 'exp-long' };
const EXIT_PRESETS = [
  { val: '保本', cls: 'preset-be' },
  { val: '止盈', cls: 'preset-tp' },
  { val: '保护利润', cls: 'preset-lock' },
];
const ADD_PRESETS = ['突破', '回踩', '顺势'];

// ---- 乖离档位行(持仓卡): 精简单行, 详释放悬浮 tooltip ----
const BIAS_TIP = '乖离档位: MA20乖离=收盘对MA20的偏离%。'
  + '一档 ≥+20% 或滚动分位≥P97 → 减1/3(MA60乖离≥+30%可减半); '
  + '二档 ≥+30% 或≥P99 → 再减1/3; 恐慌回补 ≤-20% 或≤P2 → 减仓现金分批买回; 尾仓 收盘破MA20离场。'
  + '分位=当前乖离在该品种自身约1年窗口中的位置(低波动品种以分位档为准); 空头反向参考。';
function biasRowInner(pos, b){
  b = b !== undefined ? b : biasSnapshot();
  if (!b) return '';
  const c = BIAS_CFG;
  const sgn = v => (v >= 0 ? '+' : '') + v.toFixed(1);
  const hit2 = b.b20 >= c.l2 || (b.p20 != null && b.p20 >= c.p2);
  const hit1 = !hit2 && (b.b20 >= c.l1 || (b.p20 != null && b.p20 >= c.p1));
  const panic = b.b20 <= c.rb || (b.p20 != null && b.p20 <= c.pr);
  const pTxt = b.p20 != null ? `P${Math.round(b.p20 * 100)}` : '—';
  let badge = '';
  if (hit2) badge = '<span class="bias-pill down">⚡ 二档减1/3</span>';
  else if (hit1) badge = `<span class="bias-pill warn">⚡ 一档${b.b60 >= c.b60Confirm ? '减半' : '减1/3'}</span>`;
  else if (panic) badge = '<span class="bias-pill up">❄ 恐慌回补</span>';
  else if (b.b20 < 0) badge = '<span class="bias-pill muted">破MA20</span>';
  return `<span>MA20 <b>${sgn(b.b20)}%</b> <small>(${pTxt})</small> · MA60 ${sgn(b.b60)}%</span>${badge}`;
}
function budgetBarInner(b){
  const frac = b.u > 0 ? Math.max(0, Math.min(1, b.avail / b.u)) : 0;
  return `<div class="pos-budget-top tnum">
      <span>可加浮盈 <b data-b-avail style="color:${b.avail > 0 ? 'var(--up)' : 'var(--muted)'}">${b.avail.toFixed(1)}U</b></span>
      <span class="pos-budget-sub" data-b-sub>已加 ${b.used.toFixed(0)} / 浮盈 ${b.u >= 0 ? '+' : ''}${b.u.toFixed(0)}U</span>
    </div>
    <div class="pos-budget-bar"><i data-b-fill style="transform:scaleX(${frac.toFixed(3)})"></i></div>`;
}
function patchBudgetBar(bdEl, b){
  const availEl = bdEl.querySelector('[data-b-avail]');
  const subEl = bdEl.querySelector('[data-b-sub]');
  const fillEl = bdEl.querySelector('[data-b-fill]');
  if (!availEl || !subEl || !fillEl){ bdEl.innerHTML = budgetBarInner(b); return; }
  availEl.textContent = `${b.avail.toFixed(1)}U`;
  availEl.style.color = b.avail > 0 ? 'var(--up)' : 'var(--muted)';
  subEl.textContent = `已加 ${b.used.toFixed(0)} / 浮盈 ${b.u >= 0 ? '+' : ''}${b.u.toFixed(0)}U`;
  const frac = b.u > 0 ? Math.max(0, Math.min(1, b.avail / b.u)) : 0;
  fillEl.style.transform = `scaleX(${frac.toFixed(3)})`;
}
function showGiveback(bar, eq){
  const el = document.getElementById('jGiveback');
  if (!el) return;
  if (!bar || !positions.length || !inReplay()){ el.textContent = ''; return; }
  const loss = positions.every(posLayoutOk) ? QuickCore.giveback(positions, bar.close) : null;
  if (loss == null){
    el.textContent = '保护位风险未知';
    return;
  }
  const peak = trLocked() ? (TR.curve || []).reduce((x,p)=>Math.max(x,p.eq),eq) : null;
  el.textContent = '保护位合计 ' + loss.toFixed(0) + 'U' +
    (peak == null ? '' : ' · 距峰 ' + (peak - eq + loss).toFixed(0) + 'U');
}
function renderJournal(){
  if (typeof _resetLivePnlCache === 'function') _resetLivePnlCache();
  const posBadge = document.getElementById('sideTabPosBadge');
  if (posBadge){
    const prev = posBadge.textContent;
    posBadge.textContent = positions.length ? String(positions.length) : '';
    posBadge.classList.toggle('on', positions.length > 0);
    if (positions.length > 0 && String(positions.length) !== prev) window.uiMotion?.popBadge?.(posBadge);
  }
  const box = document.getElementById('jPositions');
  if (!box) return;
  document.getElementById('journalMode').textContent =
    inReplay() ? `· ${activeTF} @ ${fmtTime(replayT)}` : '';
  document.getElementById('jOpen').disabled = !inReplay();
  const bar = curBar();
  let html = '';
  if (!inReplay()){
    html += `<div class="journal-idle-tip">
      <span>进入复盘或盲测练习后，按 <kbd>B</kbd> / <kbd>S</kbd> 即可快速模拟开平仓</span>
      <div class="jit-btns">
        <button type="button" class="btn btn-outline" data-idle-act="replay">进入复盘</button>
        <button type="button" class="btn btn-outline" data-idle-act="trainer">开始练习</button>
      </div>
    </div>`;
  }
  // 账户卡: 净值 / 浮盈 / 可用 / 占用 / 杠杆
  const floatSum = bar ? positions.filter(p => posLayoutOk(p)).reduce((a,p) => a + pnlOf(p, bar.close), 0) : 0;
  const used = positions.reduce((a,p) => a + posMargin(p), 0);
  const eq = acctBal() + used + floatSum;
  const notional = bar ? positions.filter(p => posLayoutOk(p)).reduce((a,p) => a + posValue(p, bar.close), 0) : 0;
  showGiveback(bar, eq);
  const levTotal = eq > 0 ? notional / eq : 0;
  const eqBase = (TR.active && TR.capital0) ? TR.capital0 : INIT_CAPITAL;
  const eqCol = eq > eqBase ? 'var(--up)' : (eq < eqBase ? 'var(--down)' : 'var(--ink)');
  const resetDisabled = positions.length > 0 || Math.abs(acctBal() - INIT_CAPITAL) < 0.01;
  const resetTitle = positions.length > 0 ? '请先平掉当前持仓后再重置本金' : (Math.abs(acctBal() - INIT_CAPITAL) < 0.01 ? '当前已是初始本金' : '重置账户本金为 100,000U');
  html += `<div class="acct-card" data-acct>
    <div class="acct-main">
      <div class="acct-kpi"><span class="acct-k">净值</span><b class="acct-eq tnum" data-aeq style="color:${eqCol}">${eq.toFixed(0)}U</b></div>
      <div class="acct-kpi"><span class="acct-k">浮盈</span><span class="acct-flt tnum" data-fsum style="color:${floatSum >= 0 ? 'var(--up)' : 'var(--down)'}">${floatSum >= 0 ? '+' : ''}${floatSum.toFixed(1)}U</span></div>
      <button type="button" class="btn btn-ghost acct-reset" id="jResetAcct" title="${resetTitle}"${resetDisabled ? ' disabled' : ''}>重置</button>
    </div>
    <div class="acct-sub tnum">
      <span>可用 <b data-abal>${acctBal().toFixed(0)}U</b></span>
      <span>占用 <b data-aused>${used.toFixed(0)}</b>U</span>
      <span>杠杆 <b data-alev title="总持仓名义价值 ÷ 账户净值">${notional > 0 ? levTotal.toFixed(2) + 'x' : '—'}</b></span>
    </div>
  </div>`;
  if (positions.length){
    const mineOpen = positions.filter(p => posLayoutOk(p));
    const rs = typeof QuickCore !== 'undefined' && QuickCore.computeOpenRiskSummary
      ? QuickCore.computeOpenRiskSummary(mineOpen, eq)
      : null;
    const beEligible = mineOpen.filter(p => posBeState(p, bar).canBe).length;
    if (rs && mineOpen.length){
      const riskTxt = rs.totalStopRiskU > 0
        ? `止损敞口 <b>-${rs.totalStopRiskU.toFixed(0)}U</b> <small>(${rs.riskPct.toFixed(1)}%)</small>`
        : (rs.unprotectedCount === 0
          ? `<b>✓ 零风险敞口</b>${rs.lockedProfitU > 0.5 ? ` <small>锁盈 +${rs.lockedProfitU.toFixed(0)}U</small>` : ' <small>已全保本</small>'}`
          : '止损敞口 <b>未限定</b>');
      const warnTag = rs.unprotectedCount > 0
        ? `<span class="prb-warn">⚠ ${rs.unprotectedCount} 笔未设止损</span>`
        : (rs.riskPct >= 25 ? '<span class="prb-warn">⚠ 总风险 ≥25%</span>' : '');
      html += `<div class="pos-risk-bar is-${rs.level} tnum" id="jPosRiskBar" title="按当前全部止损价触发时的合计最大亏损（占账户净值比例）">
        <span class="prb-main">${riskTxt}</span>
        ${warnTag}
      </div>`;
    }
    html += `<div class="pos-bulk-row">
      <button type="button" class="btn btn-be-all${beEligible ? ' is-ready' : ''}" id="jBeAll" title="一键将所有浮盈持仓的止损推至保本均价 (快捷键 E)"${beEligible ? '' : ' disabled'}>🛡 浮盈全保本${beEligible ? ` (${beEligible})` : ''}</button>
      <button type="button" class="btn btn-close-all" id="jCloseAll" title="按当前收盘价一键平掉当前布局全部持仓">⚡ 一键全平 (${positions.length})</button>
    </div>`;
  }
  const biasSnap = positions.length ? biasSnapshot() : null;
  for (const pos of positions){
    const ok = posLayoutOk(pos);
    const cap = posCapital(pos);
    const u = ok && bar ? pnlOf(pos, bar.close) : 0;
    const pct = cap ? u / cap * 100 : 0;
    const col = u >= 0 ? 'var(--up)' : 'var(--down)';
    const pv = ok && bar ? posValue(pos, bar.close) : cap;
    const lastLev = pos.entries[pos.entries.length-1].leverage;
    const bdInit = addBudget(pos);
    const rv = ok && bar ? rNow(pos, bar.close) : null;
    if (rv != null && !window.isDrillEntryOpen?.() && !window._drillAdvancingDaily) {
      pos.maxR = Math.max(pos.maxR ?? rv, rv);
      pos.minR = Math.min(pos.minR ?? rv, rv);
    }
    const exp = pos.expect || '中线';
    const expCls = POS_EXP_CLS[exp] || 'exp-mid';
    const avgPx = posAvgEntry(pos);
    const beSt = posBeState(pos, bar);
    const beCls = beSt.protected ? ' is-protected' : (beSt.ready ? ' is-be-ready' : (beSt.canBe ? '' : ' is-muted'));
    const beText = beSt.protected ? '✓ 已保本' : (beSt.ready ? '🛡 推保本' : '🛡 保本');
    const beTitle = beSt.protected ? '止损已位于均价保本/盈利保护位'
      : (beSt.ready ? `浮盈已达 ${fmtR(beSt.r)}，建议一键将止损推至均价 ${beSt.avg} (快捷键 E)`
        : (beSt.canBe ? `一键将止损推至当前持仓均价 ${beSt.avg} (快捷键 E)` : '浮盈脱离成本后可用'));
    const rBadge = pos.stop != null
      ? `<span data-r="${pos.id}" class="pos-r tnum" style="color:${rv != null ? (rv >= 0 ? 'var(--up)' : 'var(--down)') : 'var(--muted)'}" title="${pos.maxR != null ? '最大收盘 ' + fmtR(pos.maxR) : ''}">${rv != null ? `R ${fmtR(rv)} <small>最大 ${fmtR(pos.maxR)}</small>` : '—'}</span>`
      : '<span class="pos-r pos-r-empty">无止损</span>';
    const biasRow = ok
      ? `<div data-bias="${pos.id}" title="${BIAS_TIP}" class="pos-bias tnum">${biasRowInner(pos, biasSnap)}</div>`
      : '';
    const isShort = pos.side === '空';
    const lCard = typeof window.logicCardForPos === 'function' ? window.logicCardForPos(pos) : null;
    const logicPill = lCard
      ? `<button type="button" class="pos-logic-pill linked" data-act="logic-card" data-pid="${pos.id}" title="打开关联时间胶囊 / 记节点">🧭 已锁</button>`
      : `<button type="button" class="pos-logic-pill" data-act="logic-card" data-pid="${pos.id}" title="补建逻辑复盘卡">＋卡</button>`;
    const legsHtml = pos.entries.length > 1
      ? `<div class="pos-legs">${pos.entries.map((e,i) =>
          `<div class="pos-leg tnum" title="${(e.logic || '').replace(/"/g,'&quot;')}"><i class="leg-k">${i ? '加' : '开'}</i><b>${e.price}</b><span>${e.leverage}x · ${e.capital.toFixed(0)}U</span></div>`
        ).join('')}</div>`
      : '';
    html += `<div class="pos-card ${isShort ? 'pos-short' : 'pos-long'}" data-pid="${pos.id}">
      <div class="pos-head">
        <span class="pos-title">
          <b class="pos-id">#${pos.id}</b>
          <span class="pos-side-tag ${isShort ? 'short' : 'long'}">${pos.side}</span>
          ${pos.entry_tf ? `<span class="drill-tf-pill" title="小周期下钻入场">${pos.entry_tf}</span>` : ''}
          <button type="button" class="pos-exp-tag ${expCls}" data-act="cycle-expect" data-pid="${pos.id}" title="点击切换预期：短线 / 中线 / 长线">${exp}</button>
          ${pos.entries.length > 1 ? `<span class="pos-legs-cnt tnum">×${pos.entries.length}</span>` : ''}
        </span>
        ${logicPill}
      </div>
      ${ok ? '' : `<div class="pos-warn"><span>⚠ 绑定 ${pos.sym} ${pos.tf}</span><button type="button" class="btn ts-mini" data-act="switch-sym" data-sym="${pos.sym}" data-pid="${pos.id}">切回 ${pos.sym}</button></div>`}
      <div class="pos-pnl-row">
        <span data-float="${pos.id}" class="pos-float tnum" style="color:${col}">${u >= 0 ? '+' : ''}${u.toFixed(1)}U <em class="pos-pct ${u >= 0 ? 'up' : 'down'}">${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%</em></span>
        ${rBadge}
      </div>
      <div class="pos-kpi3 tnum">
        <div><span>均价</span><b>${fmt(avgPx)}</b></div>
        <div><span>止损</span><button type="button" class="pos-kpi-btn" data-act="stop-toggle" data-pid="${pos.id}" title="点击调整止损 / 一键移至保本">${pos.stop ?? '未设'}<i>✎</i></button></div>
        <div><span>仓位</span><b>${pv.toFixed(0)}U</b><small data-plev="${pos.id}">${ok && eq > 0 ? ' ' + (pv/eq).toFixed(2) + 'x' : ''}</small></div>
      </div>
      ${biasRow}
      ${legsHtml}
      <div class="pos-btns">
        <button type="button" class="btn btn-outline pos-act-btn pos-be-btn${beCls}" data-act="stop-be" data-pid="${pos.id}" title="${beTitle}"${beSt.canBe ? '' : ' disabled'}>${beText}</button>
        <button type="button" class="btn btn-outline pos-act-btn${bdInit.avail <= 0 ? ' is-muted' : ''}" data-act="add-toggle" data-pid="${pos.id}" title="${bdInit.avail > 0 ? '用浮盈加仓' : '需有可用浮盈才可加仓'}">＋ 加仓</button>
        <button type="button" class="btn btn-outline pos-act-btn" data-act="stop-toggle" data-pid="${pos.id}">移止损</button>
        <button type="button" class="btn btn-outline pos-act-btn pos-act-exit" data-act="close-toggle" data-pid="${pos.id}">平仓</button>
      </div>
      ${canCancelOpenPos(pos) ? `<button type="button" class="btn pos-cancel-open" data-act="cancel-open" data-pid="${pos.id}" title="当前仍在开仓同一根 K 线，可无痕取消开仓并退回保证金">↩ 取消开仓（未步进可撤回）</button>` : ''}
      <div class="sec-stop pos-subform" style="display:none;">
        <div class="pos-stop-row">
          <input type="number" class="inp-stop-quick" step="any" value="${pos.stop ?? ''}" placeholder="止损价 (留空取消)">
          <button type="button" class="btn btn-primary ts-mini" data-act="stop-save" data-pid="${pos.id}">保存</button>
        </div>
      </div>
      <div class="sec-add pos-subform" style="display:none;">
        <div data-budget="${pos.id}" class="pos-budget">${budgetBarInner(bdInit)}</div>
        <div class="pos-pct-row">
          ${[25, 50, 75, 100].map(p => `<button type="button" class="pos-chip" data-act="add-pct" data-val="${p}">${p === 100 ? '全额' : p + '%'}</button>`).join('')}
        </div>
        <div class="pos-form-grid2">
          <label class="field">本金 U<input type="number" class="inp-add-cap" min="0" step="0.01" placeholder="≤${bdInit.avail.toFixed(0)}"></label>
          <label class="field">杠杆<input type="number" class="inp-add-lev" value="${lastLev}" min="0.01" step="any"></label>
          <label class="field">加仓价<input type="number" class="inp-add-price" placeholder="收盘"></label>
          <label class="field">新止损<input type="number" class="inp-add-stop" placeholder="${pos.stop ?? '不变'}"></label>
        </div>
        <div class="pos-chips-row">
          ${ADD_PRESETS.map(x => `<button type="button" class="pos-chip" data-act="add-chip" data-val="${x}">${x}</button>`).join('')}
          ${trLocked() ? '<span class="pos-sub-hint">留空=浮盈加仓</span>' : ''}
        </div>
        <input type="text" class="pos-inline-inp inp-add-logic" maxlength="120" placeholder="${trLocked() ? '留空=浮盈加仓' : '加仓理由（点上方标签或输入）'}">
        <div class="pos-sub-actions">
          <button type="button" class="btn btn-primary" data-act="add-ok" data-pid="${pos.id}">确认加仓</button>
          <button type="button" class="btn btn-outline pos-full-btn" data-act="add-full" data-pid="${pos.id}" title="用全部可加浮盈一键加满">⚡ 加满 <span data-full="${pos.id}">${bdInit.avail > 0 ? bdInit.avail.toFixed(1) + 'U' : ''}</span></button>
        </div>
      </div>
      <div class="sec-exit pos-subform" style="display:none;">
        <div class="pos-exit-ratio-row">
          <div class="pos-ratio-seg">
            ${[25, 50, 75, 100].map(x => `<button type="button" class="pos-rbtn${x === 100 ? ' active' : ''}" data-act="ratio-chip" data-val="${x}">${x}%</button>`).join('')}
          </div>
          <label class="pos-ratio-custom"><input type="number" class="inp-exit-ratio" value="100" min="1" max="100" step="1"><span>%</span></label>
        </div>
        <div class="pos-exit-presets">
          ${EXIT_PRESETS.map(p => `<button type="button" class="pos-epreset ${p.cls}" data-act="exit-chip" data-val="${p.val}">${p.val}</button>`).join('')}
        </div>
        <input type="text" class="pos-inline-inp inp-exit-logic" maxlength="120" placeholder="平仓备注（点上方预设或自填）">
        <button type="button" class="btn pos-close-go ${u >= 0 ? 'is-profit' : 'is-loss'}" data-act="close-ok" data-pid="${pos.id}">
          <span>确认平仓 · <b data-exit-btn-r="${pos.id}">100%</b></span>
          <span class="tnum pos-exit-est" data-exit-est="${pos.id}">${u >= 0 ? '+' : ''}${u.toFixed(1)}U</span>
        </button>
      </div>
    </div>`;
  }
  if (!positions.length){
    html += `<p class="note pos-empty-note">暂无持仓</p>`;
  }
  const hist = jLoad().slice(-8).reverse();
  if (hist.length){
    html += `<div class="j-hist-title">最近平仓</div>
      <table class="j-table"><thead><tr><th>时间</th><th>单子</th><th>入→出</th><th class="num">盈亏U</th><th class="num">操作</th></tr></thead><tbody>` +
      hist.map((t, hi) => {
        const col = t.pnl_u >= 0 ? 'var(--up)' : 'var(--down)';
        const tip = `${t.expect ? '[' + t.expect + '] ' : ''}${t.exit_reason || ''}${t.exit_logic ? ' · ' + t.exit_logic : ''}`.replace(/"/g,'&quot;');
        const wFirst = candlesFor('raw')[0]?.time;
        const tLbl = (trLocked() && t.exit_ts != null && wFirst != null &&
                      t.exit_ts >= wFirst && t.exit_ts <= (replayT ?? Infinity))
          ? trLabel(t.exit_ts) : t.exit_time;
        const expTag = t.expect ? `<span class="j-exp-dot ${POS_EXP_CLS[t.expect] || ''}">${t.expect[0]}</span>` : '';
        const xCnt = Array.isArray(t.tags?.exit) ? t.tags.exit.length : 0;
        const eCnt = Array.isArray(t.tags?.entry) ? t.tags.entry.length : 0;
        const tagTitle = (xCnt || eCnt)
          ? `开仓：${(t.tags?.entry || []).join('、') || '无'} | 平仓：${(t.tags?.exit || []).join('、') || '无'}${t.review?.note ? ' | ' + t.review.note : ''}`.replace(/"/g, '&quot;')
          : '点击打标 / 补写复盘备注';
        const tagBtn = `<button type="button" class="j-tag-btn${xCnt ? ' has-exit' : ''}" data-jtag-idx="${hi}" title="${tagTitle}">${xCnt ? `🏷${xCnt}` : '＋'}</button>`;
        const qbBtn = (t.mode === 'replay' && !trLocked())
          ? `<button type="button" class="j-tag-btn j-qb-btn" data-jqb-idx="${hi}" title="将这笔手动复盘交易收入题库">⭐</button>` : '';
        const dtf = t.entry_tf ? `<span class="drill-tf-pill is-xs" title="小周期下钻入场">${t.entry_tf}</span>` : '';
        return `<tr title="${tip}"><td>${tLbl}</td><td>${t.side}${t.adds > 0 ? '+'+t.adds : ''}${expTag}${dtf}</td><td class="tnum">${t.entry}→${t.exit_price}</td>
          <td class="num tnum" style="color:${col}">${t.pnl_u >= 0 ? '+' : ''}${(+t.pnl_u).toFixed(1)}</td><td class="num"><span class="j-act-pair">${tagBtn}${qbBtn}</span></td></tr>`;
      }).join('') + '</tbody></table>';
  }
  box.innerHTML = html;
  saveReplayPositions();
  const closed = jLoad();
  const sumEl = document.getElementById('jSummary');
  const expBtn = document.getElementById('jExport');
  const clrBtn = document.getElementById('jClear');
  if (expBtn) expBtn.disabled = closed.length === 0;
  if (clrBtn) clrBtn.disabled = closed.length === 0;
  if (closed.length){
    const tot = closed.reduce((a,t) => a + t.pnl_u, 0);
    const win = closed.filter(t => t.pnl_u > 0).length;
    sumEl.textContent = `${closed.length}笔 · 胜率${(win/closed.length*100).toFixed(0)}% · ${tot >= 0 ? '+' : ''}${tot.toFixed(0)}U`;
  } else sumEl.textContent = '';
  refreshPositionLines();
  syncTopBeButtons();
  if (typeof window.ReplayHud?.render === 'function') window.ReplayHud.render();
}
function updateExitEstimate(card, pos){
  if (!card || !pos) return;
  const bar = curBar();
  const u = posLayoutOk(pos) && bar ? pnlOf(pos, bar.close) : 0;
  const inp = card.querySelector('.inp-exit-ratio');
  const raw = inp ? parseFloat(inp.value) : 100;
  const pct = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 100;
  const est = u * (pct / 100);
  const estEl = card.querySelector(`[data-exit-est="${pos.id}"]`);
  if (estEl) estEl.textContent = `${est >= 0 ? '+' : ''}${est.toFixed(1)}U`;
  const rLbl = card.querySelector(`[data-exit-btn-r="${pos.id}"]`);
  if (rLbl) rLbl.textContent = `${Math.round(pct)}%`;
  const goBtn = card.querySelector('.pos-close-go');
  if (goBtn){
    goBtn.classList.toggle('is-profit', est >= 0);
    goBtn.classList.toggle('is-loss', est < 0);
  }
}
let _lastLivePnlFlatKey = null;
let _lastJournalModeTxt = null;
let _lastBeHidden = false;
function _resetLivePnlCache(){ _lastLivePnlFlatKey = null; _lastBeHidden = false; }
// 浮动盈亏实时刷新: 回放每根K线/切视图时由 refreshAll 驱动, 只改文本不重建表单(避免打断输入)
function updateLivePnl(){
  const jm = document.getElementById('journalMode');
  if (jm){
    const nextJm = inReplay() ? `· ${activeTF} @ ${fmtTime(replayT)}` : '';
    if (_lastJournalModeTxt !== nextJm){
      _lastJournalModeTxt = nextJm;
      jm.textContent = nextJm;
    }
  }
  const bar = curBar();
  if (!bar) return;
  if (!positions.length){
    const bal = acctBal();
    const base = (TR.active && TR.capital0) ? TR.capital0 : INIT_CAPITAL;
    const flatKey = `${bal}|${base}|${posPopup ? 1 : 0}`;
    if (_lastLivePnlFlatKey !== flatKey || !_lastBeHidden){
      _lastLivePnlFlatKey = flatKey;
      const balEl = document.querySelector('[data-abal]');
      if (balEl){
        const fsEl = document.querySelector('[data-fsum]');
        const eqEl = document.querySelector('[data-aeq]');
        const usEl = document.querySelector('[data-aused]');
        balEl.textContent = bal.toFixed(0) + 'U';
        if (usEl) usEl.textContent = '0';
        if (fsEl){ fsEl.textContent = '+0.0U'; fsEl.style.color = 'var(--up)'; }
        if (eqEl){
          eqEl.textContent = bal.toFixed(0) + 'U';
          eqEl.style.color = bal > base ? 'var(--up)' : (bal < base ? 'var(--down)' : '');
        }
        const levEl = document.querySelector('[data-alev]');
        if (levEl) levEl.textContent = '—';
      }
      const gbEl = document.getElementById('jGiveback');
      if (gbEl && gbEl.textContent) gbEl.textContent = '';
      if (!_lastBeHidden){
        syncTopBeButtons();
        _lastBeHidden = true;
      }
      window.MobileUX?.sync?.();
    }
    if (document.getElementById('jStop')?.value) updateStopLossEstimate();
    if (typeof qoSyncBar === 'function') qoSyncBar();
    return;
  }
  _lastLivePnlFlatKey = null;
  _lastBeHidden = false;
  // 账户行
  const balEl = document.querySelector('[data-abal]');
  if (balEl){
    const mine = positions.filter(p => posLayoutOk(p));
    const floatSum = mine.reduce((a,p) => a + pnlOf(p, bar.close), 0);
    const used = positions.reduce((a,p) => a + posMargin(p), 0);
    const eq = acctBal() + used + floatSum;
    const fsEl = document.querySelector('[data-fsum]');
    const eqEl = document.querySelector('[data-aeq]');
    const usEl = document.querySelector('[data-aused]');
    balEl.textContent = acctBal().toFixed(0) + 'U';
    if (usEl) usEl.textContent = used.toFixed(0);
    if (fsEl){
      const nextTxt = (floatSum >= 0 ? '+' : '') + floatSum.toFixed(1) + 'U';
      const prevTxt = fsEl.textContent;
      fsEl.textContent = nextTxt;
      fsEl.style.color = floatSum >= 0 ? 'var(--up)' : 'var(--down)';
      if (prevTxt && prevTxt !== nextTxt && mine.length) window.uiMotion?.pulseNum?.(fsEl, floatSum >= 0 ? 'up' : 'down');
    }
    if (eqEl){
      const nextEq = eq.toFixed(0) + 'U';
      const prevEq = eqEl.textContent;
      eqEl.textContent = nextEq;
      const base = (TR.active && TR.capital0) ? TR.capital0 : INIT_CAPITAL;
      eqEl.style.color = eq > base ? 'var(--up)' : (eq < base ? 'var(--down)' : '');
      if (prevEq && prevEq !== nextEq && mine.length) window.uiMotion?.pulseNum?.(eqEl, eq >= base ? 'up' : 'down');
    }
    const notional = mine.reduce((a,p) => a + posValue(p, bar.close), 0);
    const levEl = document.querySelector('[data-alev]');
    if (levEl) levEl.textContent = notional > 0 && eq > 0 ? (notional / eq).toFixed(2) + 'x' : '—';
  }
  // 各持仓卡: 浮盈 + R 倍数 + 对净值杠杆 + 加仓预算 + 预计平仓盈亏
  const mineNow = positions.filter(p => posLayoutOk(p));
  const eqNow = acctBal() + positions.reduce((a,p) => a + posMargin(p), 0) + mineNow.reduce((a,p) => a + pnlOf(p, bar.close), 0);
  showGiveback(bar, eqNow);
  const riskBarEl = document.getElementById('jPosRiskBar');
  if (riskBarEl && mineNow.length && typeof QuickCore !== 'undefined' && QuickCore.computeOpenRiskSummary){
    const rs = QuickCore.computeOpenRiskSummary(mineNow, eqNow);
    riskBarEl.className = `pos-risk-bar is-${rs.level} tnum`;
    const riskTxt = rs.totalStopRiskU > 0
      ? `止损敞口 <b>-${rs.totalStopRiskU.toFixed(0)}U</b> <small>(${rs.riskPct.toFixed(1)}%)</small>`
      : (rs.unprotectedCount === 0
        ? `<b>✓ 零风险敞口</b>${rs.lockedProfitU > 0.5 ? ` <small>锁盈 +${rs.lockedProfitU.toFixed(0)}U</small>` : ' <small>已全保本</small>'}`
        : '止损敞口 <b>未限定</b>');
    const warnTag = rs.unprotectedCount > 0
      ? `<span class="prb-warn">⚠ ${rs.unprotectedCount} 笔未设止损</span>`
      : (rs.riskPct >= 25 ? '<span class="prb-warn">⚠ 总风险 ≥25%</span>' : '');
    riskBarEl.innerHTML = `<span class="prb-main">${riskTxt}</span>${warnTag}`;
  }
  const beAllBtn = document.getElementById('jBeAll');
  if (beAllBtn){
    const beCnt = mineNow.filter(p => posBeState(p, bar).canBe).length;
    beAllBtn.disabled = beCnt === 0;
    beAllBtn.classList.toggle('is-ready', beCnt > 0);
    beAllBtn.textContent = `🛡 浮盈全保本${beCnt ? ` (${beCnt})` : ''}`;
  }
  const biasSnap = positions.length ? biasSnapshot() : null;
  for (const pos of positions){
    if (!posLayoutOk(pos)){
      const bEl0 = document.querySelector(`[data-bias="${pos.id}"]`);
      if (bEl0) bEl0.innerHTML = `<span style="opacity:.55">切回 ${pos.sym} ${pos.tf} 查看</span>`;
      continue;
    }
    const u = pnlOf(pos, bar.close);
    const cap = posCapital(pos);
    const pct = cap ? u / cap * 100 : 0;
    const f = document.querySelector(`[data-float="${pos.id}"]`);
    if (f){
      f.innerHTML = `${u >= 0 ? '+' : ''}${u.toFixed(1)}U <em class="pos-pct ${u >= 0 ? 'up' : 'down'}">${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%</em>`;
      f.style.color = u >= 0 ? 'var(--up)' : 'var(--down)';
    }
    const levP = document.querySelector(`[data-plev="${pos.id}"]`);
    if (levP) levP.textContent = eqNow > 0 ? ' ' + (posValue(pos, bar.close) / eqNow).toFixed(2) + 'x' : '';
    const rEl = document.querySelector(`[data-r="${pos.id}"]`);
    const r = rNow(pos, bar.close);
    if (r != null && !window.isDrillEntryOpen?.() && !window._drillAdvancingDaily) {
      pos.maxR = Math.max(pos.maxR ?? r, r);
      pos.minR = Math.min(pos.minR ?? r, r);
    }
    if (rEl){
      rEl.innerHTML = r != null ? `R ${fmtR(r)} <small>最大 ${fmtR(pos.maxR)}</small>` : '—';
      rEl.style.color = r != null ? (r >= 0 ? 'var(--up)' : 'var(--down)') : 'var(--muted)';
    }
    const bd = document.querySelector(`[data-budget="${pos.id}"]`);
    const b = addBudget(pos);
    if (bd){
      patchBudgetBar(bd, b);
      const fullEl = document.querySelector(`[data-full="${pos.id}"]`);
      if (fullEl) fullEl.textContent = b.avail > 0 ? b.avail.toFixed(1) + 'U' : '';
    }
    const biasEl = document.querySelector(`[data-bias="${pos.id}"]`);
    if (biasEl) biasEl.innerHTML = biasRowInner(pos, biasSnap);
    const card = document.querySelector(`.pos-card[data-pid="${pos.id}"]`);
    if (card){
      updateExitEstimate(card, pos);
      const addToggle = card.querySelector('[data-act="add-toggle"]');
      if (addToggle) addToggle.classList.toggle('is-muted', b.avail <= 0);
      const beBtn = card.querySelector('[data-act="stop-be"]');
      if (beBtn) applyCardBeBtn(beBtn, posBeState(pos, bar));
      const cancelBtn = card.querySelector('[data-act="cancel-open"]');
      if (cancelBtn) cancelBtn.hidden = !canCancelOpenPos(pos);
    }
  }
  syncTopBeButtons();
  window.MobileUX?.sync?.();
  // 图上快捷弹层(若打开): 浮盈随K线刷新
  if (posPopup){
    const p = posById(posPopup.pid);
    const fEl = posPopupEl.querySelector('[data-pp-float]');
    if (p && fEl){
      const u2 = bar ? pnlOf(p, bar.close) : 0;
      const cap2 = posCapital(p);
      fEl.textContent = `浮动 ${u2 >= 0 ? '+' : ''}${u2.toFixed(1)}U (${cap2 ? (u2/cap2*100 >= 0 ? '+' : '') + (u2/cap2*100).toFixed(1) : '0.0'}%)`;
      fEl.style.color = u2 >= 0 ? 'var(--up)' : 'var(--down)';
    }
  }
  updateStopLossEstimate();   // 开仓价留空=当前收盘, 随K线刷新止损预估
  if (typeof qoSyncBar === 'function') qoSyncBar();
}
// 止损预估: 输入止损价实时展示预计亏损金额(按表单保证金/杠杆/方向; 开仓价留空=当前收盘)
function updateStopLossEstimate(){
  const el = document.getElementById('jStopLoss');
  if (!el) return;
  const stopRaw = document.getElementById('jStop').value.trim();
  const stop = +stopRaw;
  if (!stopRaw || !isFinite(stop)){
    el.textContent = '输入止损价可预估亏损金额';
    el.style.color = 'var(--muted)';
    return;
  }
  const bar = curBar();
  const entryRaw = document.getElementById('jEntry').value.trim();
  const entry = entryRaw ? +entryRaw : (bar ? bar.close : null);
  if (entry == null || !isFinite(entry) || !entry){ el.textContent = ''; return; }
  const cap = +document.getElementById('jCapital').value || 0;
  const lev = Math.max(0.01, +document.getElementById('jLeverage').value || 1);
  const side = document.getElementById('jSide').value;
  const dir = side === '多' ? 1 : -1;
  const pnl = (stop - entry) / entry * dir * lev * cap;   // 止损触发时盈亏(应为负)
  const pxTxt = stop.toLocaleString('en-US', { maximumFractionDigits: Math.abs(stop) >= 1 ? 2 : 8 });
  if (pnl >= 0){
    el.textContent = `⚠ 止损价在${side === '多' ? '开仓价上方' : '开仓价下方'}，${side}单不会触发止损`;
    el.style.color = 'var(--down)';
    return;
  }
  const pct = cap > 0 ? Math.abs(pnl / cap * 100) : 0;
  el.innerHTML = `止损预计亏损 <b style="color:var(--down)">${pnl.toFixed(2)}U</b>` +
    `（占保证金 ${pct.toFixed(1)}% · 触发价 ${pxTxt}）`;
  el.style.color = 'var(--ink-2)';
}
// 加仓执行(「确认加仓」与「一键加满」共用): fillMax=true 时忽略本金输入, 用全部可加浮盈。
// 练习模式(盲测中)加仓理由留空默认「浮盈加仓」; 复盘模式仍必填, 保持规则沉淀。
function addPosFromCard(pos, card, fillMax){
  const jWarn = msg => (window.showToast ? window.showToast('⚠ ' + msg, 'warn', 2800) : window.uiDialog?.alert({ title: '无法操作', body: msg, tone: 'warn' }));
  if (!inReplay()){ jWarn('仅复盘模式可加仓'); return false; }
  if (!posLayoutOk(pos)){ jWarn(`该持仓绑定 ${pos.sym} ${pos.tf}, 请切回原品种与周期再加仓`); return false; }
  const q = sel => card.querySelector(sel);
  const logic = q('.inp-add-logic').value.trim() || (trLocked() ? '浮盈加仓' : '');
  if (!logic){ jWarn('请点选或填写加仓理由（必填）'); window.uiMotion?.shake?.(q('.inp-add-logic')); return false; }
  const bar = curBar(); if (!bar) return false;
  const bd = addBudget(pos);
  let wantCap = fillMax ? bd.avail : (+q('.inp-add-cap').value || 0);
  if (wantCap <= 0){
    jWarn(fillMax ? '本笔订单暂无可加浮盈（浮亏状态或浮盈已全部投用于加仓）' : '请填写加仓本金');
    return false;
  }
  if (wantCap > bd.avail + 0.01){
    jWarn(`只能用本笔订单浮盈加仓：浮盈 ${bd.u.toFixed(2)}U − 已加 ${bd.used.toFixed(2)}U = 还可加 ${bd.avail.toFixed(2)}U`);
    return false;
  }
  if (wantCap > bd.avail) wantCap = +bd.avail.toFixed(6);
  pos.entries.push({
    t: bar.time,
    price: trLocked() ? bar.close : (+q('.inp-add-price').value || bar.close),
    capital: fillMax ? +bd.avail.toFixed(6) : wantCap,
    leverage: Math.max(0.01, +q('.inp-add-lev').value || pos.entries[pos.entries.length-1].leverage || 1),
    logic,
    step: TR.active && !TR.revealed ? TR.step : null,
  });
  const ns = q('.inp-add-stop').value;
  if (ns && Number.isFinite(+ns) && +ns > 0) updatePositionStop(pos,+ns,logic);
  ensureRisk(pos);   // 若此前无止损/无 R, 此时锁定; 已有 R 则移动止损不改基准
  if (TR.active && !TR.revealed){   // 练习局: 标记发生过加仓并刷新净值曲线
    TR.hadAdds = true;
    const leg=pos.entries.at(-1);
    prEvent('add',pos,{price:leg.price,capital:leg.capital,leverage:leg.leverage,reason:logic});
    if (typeof recordEquity === 'function') recordEquity();
  }
  renderJournal();
  prCheckpoint();
  refreshAll({ light: true });   // 立即在图上标记加仓位置
  flashBtn('snapshotBtn', `${fillMax ? '✓ 一键加满 ' + wantCap.toFixed(2) + 'U · ' : '✓ '}新成本 ${posAvgEntry(pos).toPrecision(6)}`);
  return true;
}
// 平掉指定比例(r∈[0.01,1]): 释放对应保证金并结算盈亏; r=1 整笔移除, 否则剩余仓位等比缩水
// force=true 用于练习揭示/爆仓等程序性强平(此时必为同布局)
function closePosObj(pos, r, exitLogic, reason = '手动平仓', force = false){
  const jWarn = msg => (window.showToast ? window.showToast('⚠ ' + msg, 'warn', 2800) : window.uiDialog?.alert({ title: '无法操作', body: msg, tone: 'warn' }));
  if (!force && !posLayoutOk(pos)){
    jWarn(`该持仓绑定在 ${pos.sym} ${pos.tf}，请先切回原品种与周期再结算（防止跨品种价格混源）`);
    return false;
  }
  const bar = curBar();
  if (!bar) return false;
  if (!force && bar.time < pos.entries[0].t){
    jWarn('当前 K 线早于该持仓的开仓时间（复盘已回退），请前进到开仓之后再平仓');
    return false;
  }
  const wasTrainer = !!(TR.active && !TR.revealed);
  const pnl = pnlOf(pos, bar.close) * r;
  const rec = makeRec(pos, r, bar.close, bar.time, pnl, exitLogic, reason);
  const arr = jLoad(); arr.push(rec); jSave(arr);
  if (r >= 1 && typeof window.onLogicTradeClosed === 'function') window.onLogicTradeClosed(rec, pos);
  if (wasTrainer){   // 练习局: 记入本局战绩, 揭示时统一入账; 同步累计加仓贡献
    TR.session.push(rec);
    prEvent('exit',pos,{price:rec.exit_price,fraction:r,pnl:rec.pnl_u,exitType:reason,reason:exitLogic});
    TR.addPnlRealized = (TR.addPnlRealized || 0) + (rec.add_pnl || 0);
    if (rec.adds > 0) TR.hadAdds = true;
  }
  acctAdj(posMargin(pos) * r + pnl);
  if (r >= 1) positions = positions.filter(p => p !== pos);
  else {
    if (pos.initialR0 == null && pos.r0 > 0) pos.initialR0 = pos.r0;
    pos.entries.forEach(e => { e.capital = +(e.capital * (1 - r)).toFixed(6); });
    if (pos.r0 != null && pos.r0 > 0) pos.r0 = +(pos.r0 * (1 - r)).toFixed(6);
  }
  if (wasTrainer && typeof recordEquity === 'function') recordEquity();
  prCheckpoint();
  renderJournal();
  refreshAll({ light: true });   // 出场标记立即上图(练习局)
  if (wasTrainer && r >= 1 && typeof window.onTradeClosedForTagging === 'function'){
    window.onTradeClosedForTagging(rec, pos, {
      source: reason,
      sessionId: TR.archiveId,
      sessionTrades: TR.session,
      isBlind: trLocked(),
      step: TR.step,
    });
  }
  window.TagStore?.refreshTagBadges?.();
  return true;
}
function calcHoldBars(pos, exitTs, stepOverride = null){
  const eStep = pos?.entries?.[0]?.step;
  const curStep = Number.isFinite(Number(stepOverride)) ? Number(stepOverride) : (Number.isFinite(Number(TR.step)) ? Number(TR.step) : null);
  if (TR.active && !TR.revealed && Number.isFinite(Number(eStep)) && curStep != null){
    return Math.max(0, curStep - Number(eStep));
  }
  if (typeof idxOfTime === 'function' && pos?.entries?.[0]?.t != null && exitTs != null){
    const i0 = idxOfTime(pos.entries[0].t);
    const i1 = idxOfTime(exitTs);
    if (Number.isFinite(i0) && Number.isFinite(i1) && i1 >= i0) return i1 - i0;
  }
  return null;
}
function roundJournalPrice(v){
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return 0;
  const a = Math.abs(n);
  const dec = a >= 1000 ? 2 : (a >= 10 ? 3 : (a >= 1 ? 4 : (a >= 0.01 ? 6 : 8)));
  return +n.toFixed(dec);
}
function makeRec(pos, r, exitPrice, exitTs, pnl, exitLogic, reason, extra = null){
  if (pos.initialR0 == null && pos.r0 > 0) pos.initialR0 = pos.r0;
  const capClosed = posCapital(pos) * r;
  // 加仓效果对照: 仅首仓、同一出场价/比例下的盈亏; 与实际之差 = 加仓贡献
  const noAddPnl = pnlOf({ ...pos, entries: [pos.entries[0]] }, exitPrice) * r;
  const isTrainer = !!(TR.active && !TR.revealed);
  const symbolDisp = DATA.meta.symbol;
  const entryTs0 = pos.entries[0].t;
  const posKey = `${pos.id}|${symbolDisp}|${activeTF}|${entryTs0}|${pos.side}`;
  const tradeId = `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const baseTags = pos.tags
    ? { ...pos.tags, exit: Array.isArray(pos.tags.exit) ? [...pos.tags.exit] : [] }
    : { market: [], entry: [], ma: [], kline: [], struct: [], mom: [], custom: [], pattern: [], exit: [] };
  const legRBase = pos.r0 > 0 ? pos.r0 * r : null;
  return {
    trade_id: tradeId,
    closed_wall_ts: Date.now(),
    pos_key: posKey,
    session_id: isTrainer ? (TR.archiveId ?? null) : null,
    sym: pos.sym || currentSym,
    symbol: symbolDisp, tf: activeTF,
    mode: isTrainer ? 'trainer' : 'replay',
    pid: pos.id,
    side: pos.side, expect: pos.expect || '中线', leverage: pos.entries[0].leverage, capital: +capClosed.toFixed(2),
    entry_ts: entryTs0, exit_ts: exitTs,
    hold_bars: calcHoldBars(pos, exitTs, extra?.stepOverride),
    entry_tf: pos.entry_tf || null,
    exit_tf: extra?.exit_tf || null,
    exact_entry_t: pos.entries?.[0]?.exact_t ?? null,
    exact_exit_t: extra?.exact_exit_t ?? null,
    entry_ts_list: pos.entries.map(e => e.t), entry_prices: pos.entries.map(e => e.price),
    entry_time: fmtTimeReal(entryTs0), entry: roundJournalPrice(posAvgEntry(pos)),
    exit_time: fmtTimeReal(exitTs), exit_price: exitPrice,
    stop: pos.stop ?? '', initial_stop: pos.initialStop ?? null, opportunity_id: pos.opportunityId ?? null, logic_card_id: pos.logicCardId ?? null, logic: pos.entries[0].logic,
    adds: pos.entries.length - 1, ratio: +r.toFixed(2), partial: r < 1,
    entries: pos.entries.map(e => ({t: fmtTimeReal(e.t), price: e.price, capital: e.capital, leverage: e.leverage, logic: e.logic, step: e.step ?? null, entry_tf: e.entry_tf || null, exact_t: e.exact_t ?? null })),
    exit_logic: exitLogic,
    tags: baseTags,
    review: null,
    quick: pos.quick ?? null,
    pnl_u: +pnl.toFixed(2), pnl_pct_capital: +(pnl/Math.max(capClosed,1e-9)*100).toFixed(2),
    no_add_pnl: +noAddPnl.toFixed(2),
    add_pnl: +(pnl - noAddPnl).toFixed(2),
    // R 倍数: initial_r0=整仓初始1R风险, r0=平仓前剩余1R风险, r_final=本腿离场价格对应R倍数
    initial_r0: pos.initialR0 ?? pos.r0 ?? null,
    r0: pos.r0 ?? null,
    r_final: legRBase ? +(pnl / legRBase).toFixed(2) : null,
    max_r: pos.maxR != null ? +pos.maxR.toFixed(2) : null,
    min_r: pos.minR != null ? +pos.minR.toFixed(2) : null,
    result: pnl > 0 ? '盈' : (pnl < 0 ? '亏' : '平'),
    exit_reason: reason + (r < 1 ? ` ${Math.round(r*100)}%` : ''),
  };
}
// 逐根检查: 单笔止损/单笔爆仓(亏损≥其保证金) → 整笔离场; 仅检查当前布局匹配的持仓
function checkStopAndLiquidate(){
  if (window._drillAdvancingDaily || window.isDrillEntryOpen?.()) return;
  const bar = curBar();
  const mine = positions.filter(p => posLayoutOk(p));
  if (!bar || !mine.length) return;
  let changed = false;
  const closedForTag = [];
  for (const pos of mine){
    // 开仓当根及之前的K线不检查(含复盘回退到开仓前): 持仓在那时尚不存在
    if (bar.time <= pos.entries[0].t) continue;
    // 已在下钻子模式按逐根小周期结清过的日线/周线不再重复判定（防开仓前影线误止损）
    if (pos.drillSettledUntil != null && (activeTF === '1D' || activeTF === '1W') && bar.time < pos.drillSettledUntil) continue;
    const margin = posMargin(pos);
    const long = pos.side === '多';
    const hitStop = pos.stop != null && (long ? bar.low <= pos.stop : bar.high >= pos.stop);
    // 单笔爆仓按盘中最不利价判定(旧版只看收盘, 影线穿透爆仓价仍存活)
    const worst = long ? bar.low : bar.high;
    const liq = pnlOf(pos, worst) <= -margin;
    if (!hitStop && !liq) continue;
    // 止损成交价: 跳空越过止损按开盘价成交(复盘与练习一致)
    const stopPx = hitStop ? (long ? Math.min(bar.open, pos.stop) : Math.max(bar.open, pos.stop)) : null;
    const stopFirst = hitStop && pnlOf(pos, stopPx) > -margin;
    const px = stopFirst ? stopPx : (hitStop ? stopPx : worst);
    const pnl = Math.max(stopFirst ? pnlOf(pos, px) : -margin, -margin);
    const wasTrainer = !!(TR.active && !TR.revealed);
    const rec = makeRec(pos, 1, px, bar.time, pnl, '', stopFirst ? '触发止损' : '单笔爆仓');
    const arr = jLoad(); arr.push(rec); jSave(arr);
    if (typeof window.onLogicTradeClosed === 'function') window.onLogicTradeClosed(rec, pos);
    if (wasTrainer){
      TR.session.push(rec);
      prEvent('exit',pos,{price:px,fraction:1,pnl:rec.pnl_u,exitType:rec.exit_reason});
      TR.addPnlRealized = (TR.addPnlRealized || 0) + (rec.add_pnl || 0);
      if (rec.adds > 0) TR.hadAdds = true;
      closedForTag.push({ rec, pos, sessionId: TR.archiveId, isBlind: trLocked(), step: TR.step });
    }
    acctAdj(margin + pnl);
    positions = positions.filter(p => p !== pos);
    if (wasTrainer && typeof recordEquity === 'function') recordEquity();
    changed = true;
  }
  if (changed){
    renderJournal();
    for (const item of closedForTag){
      window.onTradeClosedForTagging?.(item.rec, item.pos, {
        source: item.rec.exit_reason,
        sessionId: item.sessionId,
        sessionTrades: TR.session,
        isBlind: item.isBlind,
        step: item.step,
      });
    }
    window.TagStore?.refreshTagBadges?.();
  }
}
// 账户级爆仓: 净值≤0 → 强平全部; 练习直接强制揭示, 复盘提示后重置本金
function checkAccountBlowup(){
  if (window._drillAdvancingDaily || window.isDrillEntryOpen?.()) return false;
  if (!inReplay()) return false;
  // 以净值为准(不设持仓数前置条件): 单笔满仓亏光后余额归零同样判定爆仓
  if (acctEquity() > 0) return false;
  window.PostTradeTagCard?.setDeferred?.(true);
  try {
    for (const pos of [...positions].filter(p => posLayoutOk(p)))
      closePosObj(pos, 1, '账户净值归零, 全部强平', '账户爆仓', true);
    acctSave({...acctLoad(), [curModeKey()]: 0});
    if (TR.active && !TR.revealed){
      revealTrainer(true, '💥 账户爆仓, 练习强制结束');
    } else {
      window.showToast?.('💥 账户净值 ≤ 0，已全部强平并重置本金为 100,000U', 'err', 4200);
      acctReset();
      renderJournal();
    }
  } finally {
    window.PostTradeTagCard?.setDeferred?.(false);
  }
  return true;
}
// ---- 两级入场标签: 市场环境(自动) + 四大类入场信号(均线含20/60/120级别 / 裸K / 结构 / 动能) ----
function ltTagLabel(b){
  if (!b) return '';
  const val = b.dataset.val || '';
  const lbl = b.dataset.label || val;
  if (b.dataset.level) return `${lbl}(${b.dataset.level})`;
  return lbl;
}
function ltSelected(cat, group){
  const sel = group
    ? `#jLogicTags .logic-tag.active[data-cat="${cat}"][data-group="${group}"]`
    : `#jLogicTags .logic-tag.active[data-cat="${cat}"]`;
  return [...document.querySelectorAll(sel)].map(ltTagLabel);
}
function ltMissing(){
  const miss = [];
  if (!ltSelected('entry').length) miss.push('入场信号');
  return miss;
}
function selectedLogicTags(){
  const parts = [];
  const market = ltSelected('market');
  if (market.length) parts.push('市场: ' + market.join('·'));
  const seen = new Set();
  const groupEls = document.querySelectorAll('#jLogicTags .lt-panel[data-panel="entry"] .lt-group');
  if (groupEls.length){
    groupEls.forEach(ge => {
      const first = ge.querySelector('.logic-tag');
      const g = ge.dataset.groupKey || first?.dataset.group || '';
      if (!g || seen.has(g)) return;
      seen.add(g);
      const lbl = ge.dataset.groupLabel || ge.querySelector('.lt-glabel')?.textContent?.trim() || g;
      const arr = ltSelected('entry', g);
      if (arr.length) parts.push(`${lbl}: ${arr.join('、')}`);
    });
  } else {
    for (const [g, lbl] of [['ma', '均线'], ['kline', '裸K'], ['struct', '结构'], ['mom', '动能']]){
      const arr = ltSelected('entry', g);
      if (arr.length) parts.push(`${lbl}: ${arr.join('、')}`);
    }
  }
  return parts.join(' | ');
}
function updateLtCounts(){
  for (const cat of ['market', 'entry']){
    const n = ltSelected(cat).length;
    const el = document.querySelector(`#jLogicTags [data-count="${cat}"]`);
    if (el){ el.textContent = n; el.classList.toggle('on', n > 0); }
  }
}
function combineEntryLogic(tags, text){
  return [tags, (text || '').trim()].filter(Boolean).join(' · ');
}
// 一键全平: 平掉当前布局全部持仓(异布局持仓需切回后处理, 防跨品种价格混源)
async function closeAllPositions(){
  const mine = positions.filter(p => posLayoutOk(p));
  const others = positions.length - mine.length;
  if (!mine.length){ window.showToast?.('⚠ 当前品种/周期下没有可平持仓' + (others ? `（另有 ${others} 笔绑定其他布局）` : ''), 'warn', 2600); return; }
  const ok = await window.uiDialog?.confirm({
    title: `一键全平 ${mine.length} 笔持仓？`,
    body: '离场依据将统一记录为「一键全部平仓」。',
    confirmLabel: '确认全平',
    tone: 'danger',
  });
  if (!ok) return;
  for (const pos of [...mine]) closePosObj(pos, 1, '一键全部平仓', '一键全部平仓');
  if (others) flashBtn('snapshotBtn', `⚠ 另有 ${others} 笔异布局持仓未平`);
}
function canCancelOpenPos(pos){
  if (!pos || !inReplay() || (TR.active && TR.revealed)) return false;
  if (!positions.includes(pos)) return false;
  if (!posLayoutOk(pos)) return false;
  if (!Array.isArray(pos.entries) || pos.entries.length !== 1) return false;
  const bar = curBar();
  return !!(bar && bar.time === pos.entries[0].t);
}
function latestCancellableOpenPos(){
  for (let i = positions.length - 1; i >= 0; i--){
    if (canCancelOpenPos(positions[i])) return positions[i];
  }
  return null;
}
function dismissOpenUndoToasts(){
  const host = document.getElementById('toastHost');
  if (!host) return;
  host.querySelectorAll('.toast-item[data-toast-tag^="pos-open-"]').forEach(el => {
    if (typeof el._dismissToast === 'function') el._dismissToast();
    else el.remove();
  });
}
function cancelOpenPosition(posOrId){
  const pos = typeof posOrId === 'object' && posOrId ? posOrId : posById(Number(posOrId));
  if (!pos || !canCancelOpenPos(pos)){
    window.showToast?.('已推进新 K 线，无法撤销开仓，请使用平仓', 'warn', 2200);
    return false;
  }
  const margin = posMargin(pos);
  acctAdj(margin);
  positions = positions.filter(p => p !== pos);
  if (typeof TR !== 'undefined' && TR.active && !TR.revealed && TR.research){
    if (Array.isArray(TR.research.decisions)){
      TR.research.decisions = TR.research.decisions.filter(d => d.positionId !== pos.id);
    }
    if (Array.isArray(TR.research.events)){
      TR.research.events = TR.research.events.filter(ev => ev.positionId !== pos.id);
    }
    if (typeof recordEquity === 'function') recordEquity();
  }
  if (posPopup && posPopup.pid === pos.id) closePosPopup();
  if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
  prCheckpoint();
  renderJournal();
  refreshAll({ light: true });
  if (typeof updateTrainerUI === 'function') updateTrainerUI();
  window.MobileUX?.sync?.();
  window.dismissToastsByTag?.('pos-open-' + pos.id);
  window.showToast?.(`↩ 已取消${pos.side === '空' ? '开空' : '开多'}，保证金 ${margin.toFixed(0)}U 已退回`, 'info', 2000);
  return true;
}
window.canCancelOpenPos = canCancelOpenPos;
window.latestCancellableOpenPos = latestCancellableOpenPos;
window.cancelOpenPosition = cancelOpenPosition;
window.dismissOpenUndoToasts = dismissOpenUndoToasts;

// ---- 快捷持仓减仓 / 保本 / 全平弹层（桌面复盘条 & 手机拇指栏共用，无缝衔接 MA 偏离率减仓建议） ----
let quickPosPopEl = null;
let quickPosPopAnchor = null;
function activeLayoutPositions(){
  return positions.filter(p => posLayoutOk(p));
}
function quickReducePosition(posOrId, ratio, reason){
  const pos = typeof posOrId === 'object' && posOrId ? posOrId : posById(Number(posOrId));
  if (!pos || !posLayoutOk(pos)){
    window.showToast?.('⚠ 当前品种/周期下没有可操作的持仓', 'warn', 2000);
    return false;
  }
  const r = Math.min(1, Math.max(0.01, Number(ratio) || 1));
  const lbl = reason || (r >= 0.999 ? '快捷全平' : (Math.abs(r - 1/3) < 0.02 ? '快捷减1/3' : (Math.abs(r - 0.5) < 0.02 ? '快捷减半' : `快捷减仓${Math.round(r * 100)}%`)));
  closePosObj(pos, r, lbl);
  closeQuickPosPop();
  return true;
}
function closeQuickPosPop(){
  if (quickPosPopEl){
    quickPosPopEl.hidden = true;
    quickPosPopEl.classList.remove('is-open');
  }
  quickPosPopAnchor = null;
}
function openQuickPosPop(anchorEl){
  const list = activeLayoutPositions();
  if (!list.length){
    closeQuickPosPop();
    window.showToast?.('当前暂无持仓', 'info', 1600);
    return;
  }
  if (!quickPosPopEl){
    quickPosPopEl = document.createElement('div');
    quickPosPopEl.id = 'quickPosPop';
    quickPosPopEl.className = 'quick-pos-pop';
    quickPosPopEl.hidden = true;
    document.body.appendChild(quickPosPopEl);
    quickPosPopEl.addEventListener('click', e => {
      const btn = e.target.closest('[data-qpp]');
      if (!btn) return;
      const act = btn.dataset.qpp;
      const pid = Number(btn.dataset.pid);
      const pos = posById(pid) || activeLayoutPositions().at(-1);
      if (act === 'close'){ closeQuickPosPop(); return; }
      if (act === 'detail'){
        closeQuickPosPop();
        if (window.MobileUX?.isMobile?.()) window.MobileUX.openSheet('trade');
        else {
          if (typeof setSideCollapsed === 'function') setSideCollapsed(false);
          if (typeof setSideTab === 'function') setSideTab('trade');
        }
        return;
      }
      if (!pos) { closeQuickPosPop(); return; }
      if (act === 'be'){ pushPosBreakeven(pos); closeQuickPosPop(); }
      else if (act === 'cancel'){ cancelOpenPosition(pos); closeQuickPosPop(); }
      else if (act === 'r33'){ quickReducePosition(pos, 1 / 3, '快捷减1/3'); }
      else if (act === 'r50'){ quickReducePosition(pos, 0.5, '快捷减半'); }
      else if (act === 'r100'){ quickReducePosition(pos, 1, '快捷全平'); }
    });
    document.addEventListener('pointerdown', e => {
      if (!quickPosPopEl || quickPosPopEl.hidden) return;
      if (quickPosPopEl.contains(e.target) || (quickPosPopAnchor && quickPosPopAnchor.contains(e.target))) return;
      closeQuickPosPop();
    });
  }
  if (!quickPosPopEl.hidden && quickPosPopAnchor === anchorEl){
    closeQuickPosPop();
    return;
  }
  quickPosPopAnchor = anchorEl || null;
  const bar = curBar();
  const rows = list.slice().reverse().map(pos => {
    const u = bar ? pnlOf(pos, bar.close) : 0;
    const r = bar ? rNow(pos, bar.close) : null;
    const beSt = posBeState(pos, bar);
    const canCancel = canCancelOpenPos(pos);
    const rStr = r != null ? ` · ${fmtR(r)}` : '';
    return `<div class="qpp-item">
      <div class="qpp-head">
        <span class="qpp-id" style="color:${posColor(pos)}">#${pos.id} ${pos.side === '空' ? '空' : '多'}</span>
        <span class="qpp-pnl tnum ${u >= 0 ? 'up' : 'down'}">${u >= 0 ? '+' : ''}${u.toFixed(1)}U${rStr}</span>
        ${pos.stop != null ? `<span class="qpp-stop tnum">损 ${fmt(pos.stop)}</span>` : ''}
      </div>
      <div class="qpp-btns">
        ${canCancel ? `<button type="button" class="btn qpp-btn is-undo" data-qpp="cancel" data-pid="${pos.id}">↩ 撤单</button>` : ''}
        ${!beSt.protected && beSt.canBe ? `<button type="button" class="btn qpp-btn is-be${beSt.ready ? ' is-be-ready' : ''}" data-qpp="be" data-pid="${pos.id}">🛡 保本</button>` : ''}
        <button type="button" class="btn qpp-btn" data-qpp="r33" data-pid="${pos.id}">减 1/3</button>
        <button type="button" class="btn qpp-btn" data-qpp="r50" data-pid="${pos.id}">减半</button>
        <button type="button" class="btn qpp-btn is-all" data-qpp="r100" data-pid="${pos.id}">全平</button>
      </div>
    </div>`;
  }).join('');
  quickPosPopEl.innerHTML = `
    <div class="qpp-top">
      <b>快捷仓位操作</b>
      <button type="button" class="qpp-link" data-qpp="detail">展开明细 ▸</button>
      <button type="button" class="qpp-x" data-qpp="close" aria-label="关闭">✕</button>
    </div>
    ${rows}`;
  quickPosPopEl.hidden = false;
  quickPosPopEl.classList.add('is-open');
  // 智能定位：锚点在下半屏时向上弹出，在上半屏时向下弹出
  const popW = Math.min(340, window.innerWidth - 16);
  quickPosPopEl.style.width = popW + 'px';
  const popH = quickPosPopEl.offsetHeight || 130;
  if (anchorEl && anchorEl.getBoundingClientRect){
    const rc = anchorEl.getBoundingClientRect();
    let left = rc.left + rc.width / 2 - popW / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - popW - 8));
    let top = rc.top > window.innerHeight * 0.5
      ? Math.max(8, rc.top - popH - 8)
      : Math.min(window.innerHeight - popH - 8, rc.bottom + 8);
    quickPosPopEl.style.left = Math.round(left) + 'px';
    quickPosPopEl.style.top = Math.round(top) + 'px';
  } else {
    quickPosPopEl.style.left = Math.round((window.innerWidth - popW) / 2) + 'px';
    quickPosPopEl.style.top = Math.max(56, window.innerHeight - popH - 108) + 'px';
  }
}
window.quickReducePosition = quickReducePosition;
window.openQuickPosPop = openQuickPosPop;
window.closeQuickPosPop = closeQuickPosPop;
window.activeLayoutPositions = activeLayoutPositions;

function openJournalPosition(opts = {}){
  let fail = message => { (opts.onError || alert)(message); return false; };
  if (!inReplay()) return fail('请先进入复盘模式');
  if (!opts.logicCardId && typeof window.logicStrictGateCheck === 'function'){
    const gate = window.logicStrictGateCheck(opts.side ?? document.getElementById('jSide').value);
    if (gate && !gate.ok){
      if (typeof window.openLogicStudio === 'function') window.openLogicStudio('gate', { side: opts.side ?? document.getElementById('jSide').value });
      return fail(gate.message);
    }
  }
  const researchMode = trLocked() && TR.research?.mode === 'research';
  const allowNoSignal = !!opts.allowNoSignal && !researchMode;
  // 市场环境没选时按当根数据自动判定(MA120方向/价格位置); 极速下单在非规则研究模式下可免选信号直接开单
  if (!allowNoSignal && !ltSelected('entry').length) return fail('请至少选 1 个入场信号');
  const autoMarket = typeof qoAutoFillMarket === 'function' ? qoAutoFillMarket() : [];
  // 自动补的环境标签只用于本单: 开仓后(或失败返回时)撤掉, 下一单按新K线重新判定
  const clearAuto = () => autoMarket.forEach(v => document.querySelector(`#jLogicTags .logic-tag[data-cat="market"][data-val="${v}"]`)?.classList.remove('active'));
  const fail0 = fail;
  fail = m => { clearAuto(); if (typeof updateLtCounts === 'function') updateLtCounts(); return fail0(m); };
  const miss = ltMissing();
  if (!opts.details && !allowNoSignal && miss.length) return fail('还缺: ' + miss.join('、') + '（数据不足以自动判定时需手选）');
  const rawLogic = opts.logic ?? combineEntryLogic(selectedLogicTags(), document.getElementById('jLogic').value);
  const logic = rawLogic || (allowNoSignal ? '快速开单' : '');
  if (!logic) return fail('请记录开仓理由');
  const bar = curBar();
  if (!bar) return fail('当前没有可用 K 线');
  const side = opts.side ?? document.getElementById('jSide').value;
  const research = trLocked() && TR.research?.mode === 'research';
  let margin = opts.margin != null ? +opts.margin : +(document.getElementById('jCapital').value || 100000);
  if (!Number.isFinite(margin) || margin <= 0) return fail('保证金须大于 0');
  if (margin > acctBal()) return fail(`余额不足：当前可用本金 ${acctBal().toFixed(2)}U。可在右侧开仓表单调整保证金。`);
  // 练习中一律按当前收盘成交: 自填更优价格等于事后挂单, 会污染练习结果
  const price = opts.entry ?? (trLocked() ? bar.close : (+document.getElementById('jEntry').value || bar.close));
  const input = document.getElementById('jStop').value.trim();
  const stop = opts.stop ?? (research ? prDefaultStop(bar,side,price) : input ? +input : null);
  if (!Number.isFinite(price) || price <= 0) return fail('开仓价须大于 0');
  if (research && stop == null) return fail('此 K 线没有有效的初始止损距离。');
  if (stop != null && (!Number.isFinite(stop)||stop<=0||(side==='多'?stop>=price:stop<=price)))
    return fail('初始止损必须在开仓价的不利方向。');
  const capPct = Number(document.getElementById('jRiskCap')?.value || 0);
  if (capPct){
    if (!stop || !positions.every(posLayoutOk)) return fail('风险限额模式需要有效止损和同图权益');
    const lev = Math.max(0.01, opts.leverage != null ? +opts.leverage : (+document.getElementById('jLeverage').value || 1));
    if (Math.abs(price-stop)*lev >= price) return fail('以当前杠杆，保证金可能先于止损耗尽，请降低杠杆。');
    const eqRef = window.isDrillEntryOpen?.() ? window.DrillJournalBridge.getEquity(price) : acctEquity();
    margin = QuickCore.capMargin(margin, lev, price, stop, eqRef, capPct);
    if (!(margin > 0)) return fail('风险预算不足，无法按此止损开仓。');
    if (opts.quick) opts.quick.sizing = {...opts.quick.sizing, margin, capPct};
  }
  const expectRaw = opts.expect || document.getElementById('jExpect')?.value || '中线';
  const expect = POS_EXPECTS.includes(expectRaw) ? expectRaw : '中线';
  const entryDayT = opts.barTime != null ? opts.barTime : bar.time;
  const entryLev = Math.max(0.01, opts.leverage != null ? +opts.leverage : (+document.getElementById('jLeverage').value || 1));
  const entryStep = opts.stepOverride != null ? opts.stepOverride : (trLocked() ? TR.step : null);
  const entryTagList = Array.isArray(opts.entryTags) ? opts.entryTags : ltSelected('entry');
  const np = {
    id: posSeq++, sym: currentSym, tf: activeTF, entry_tf: opts.entryTf || null, side, expect, stop, initialStop:stop, r0:null, maxR:null, minR:null,
    exactEntryEnd: opts.exactEntryEnd ?? null,
    drillSettledUntil: opts.drillSettledUntil ?? null,
    logicCardId: opts.logicCardId ?? null,
    entries:[{t:entryDayT, exact_t:opts.exactEntryT ?? null, entry_tf:opts.entryTf || null, price, capital:margin, leverage:entryLev,
      logic, step:entryStep}],
    tags: (window.TagCore && window.TagStore)
      ? window.TagCore.rebuildEntryTagBuckets(entryTagList, { market: ltSelected('market'), pattern: [], exit: [] }, window.TagStore.getCatalog())
      : {
        market: ltSelected('market'),
        entry: ltSelected('entry'),
        ma: ltSelected('entry', 'ma'),
        kline: ltSelected('entry', 'kline'),
        struct: ltSelected('entry', 'struct'),
        mom: ltSelected('entry', 'mom'),
        custom: [],
        pattern: [],
        exit: [],
      },
    quick: opts.quick ?? (autoMarket.length ? { version:'quick-order/1', via:'form',
      tagSource:Object.fromEntries(autoMarket.map(v => [v, 'auto'])) } : null),
  };
  const prevDecLen = (typeof TR !== 'undefined' && TR.research?.decisions) ? TR.research.decisions.length : 0;
  const prevEvtLen = (typeof TR !== 'undefined' && TR.research?.events) ? TR.research.events.length : 0;
  let balDeducted = false;
  let posPushed = false;
  try {
    acctAdj(-margin);
    balDeducted = true;
    positions.push(np);
    posPushed = true;
    ensureRisk(np);
    prRecordOrder(np, opts.barTime != null ? { ...bar, time: entryDayT, close: price } : bar, opts.details ?? (research?{reason:logic,basis:'signal_close_and_extreme',invalid:side==='空'?'价格触及当前 K 线高点':'价格触及当前 K 线低点'}:null),logic);
    prCheckpoint();
  } catch (err) {
    if (posPushed){
      const idx = positions.indexOf(np);
      if (idx >= 0) positions.splice(idx, 1);
    }
    if (typeof TR !== 'undefined' && TR.research){
      if (Array.isArray(TR.research.decisions) && TR.research.decisions.length > prevDecLen) TR.research.decisions.length = prevDecLen;
      if (Array.isArray(TR.research.events) && TR.research.events.length > prevEvtLen) TR.research.events.length = prevEvtLen;
    }
    if (balDeducted) acctAdj(margin);
    console.error('[openJournalPosition] 开仓异常已回滚保证金:', err);
    return fail('开仓失败（保证金已自动退回）：' + (err?.message || '未知错误'));
  }
  clearAuto(); if (typeof updateLtCounts === 'function') updateLtCounts();
  renderJournal();
  if (!opts.skipRefresh) refreshAll({ light: true });
  window.MobileUX?.sync?.();
  try {
    window.MirrorDrawer?.notifyDecisionCommit?.({
      decision: side === '空' ? 'short' : 'long',
      sym: currentSym,
      tf: activeTF,
      t0: entryDayT,
      mode: (typeof TR !== 'undefined' && TR.active) ? 'practice' : 'main',
    });
  } catch {}
  if (!opts.silentToast){
    const pid = np.id;
    window.showToast?.(`✓ 已${side === '空' ? '开空' : '开多'} · ${expect}`, 'ok', {
      ms: 6000,
      tag: 'pos-open-' + pid,
      action: {
        label: '取消开仓',
        onClick: () => cancelOpenPosition(pid),
      },
    });
  }
  return true;
}
function updatePositionStop(pos, next, reason){
  const old=pos.stop;
  if(old===next)return;
  pos.stop=next;
  prEvent('stop_change',pos,{from:old,to:next,reason});
}
function setupJournal(){
  restoreReplayPositions();
  document.getElementById('jLogicTags').addEventListener('click', e => {
    const catBtn = e.target.closest('.lt-cat');
    if (catBtn){
      const cat = catBtn.dataset.cat;
      const panel = document.querySelector(`#jLogicTags .lt-panel[data-panel="${cat}"]`);
      const wasOpen = panel && panel.style.display !== 'none';
      document.querySelectorAll('#jLogicTags .lt-panel').forEach(p => p.style.display = 'none');
      document.querySelectorAll('#jLogicTags .lt-cat').forEach(b => b.classList.remove('active'));
      if (panel && !wasOpen){ panel.style.display = 'flex'; catBtn.classList.add('active'); }
      return;
    }
    const lvSpan = e.target.closest('.lt-ma-lv');
    if (lvSpan){
      const btn = lvSpan.closest('.logic-tag');
      if (btn && typeof QuickCore !== 'undefined' && QuickCore.nextMaLevel){
        const next = QuickCore.nextMaLevel(btn.dataset.val, btn.dataset.level);
        if (next){
          btn.dataset.level = next;
          lvSpan.textContent = next;
          btn.classList.add('active');
          updateLtCounts();
        }
      }
      return;
    }
    const b = e.target.closest('.logic-tag');
    if (!b) return;
    if (b.dataset.group === 'ma120dir' || b.dataset.group === 'pricepos'){
      const was = b.classList.contains('active');   // 市场环境两组: 同组单选, 再点取消
      document.querySelectorAll(`#jLogicTags .logic-tag[data-group="${b.dataset.group}"]`)
        .forEach(x => x.classList.toggle('active', x === b ? !was : false));
    } else {
      b.classList.toggle('active');
    }
    updateLtCounts();
  });
  // 顶部复盘/练习控制条「一键推保本」按钮 + 全局快捷键 E
  document.getElementById('replayBeBtn')?.addEventListener('click', () => pushAllBreakeven());
  document.getElementById('trainerBeBtn')?.addEventListener('click', () => pushAllBreakeven());
  window.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== 'e') return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
    if (typeof qoIsOpen === 'function' && qoIsOpen()) return;
    if (document.getElementById('symPalette') && !document.getElementById('symPalette').hidden) return;
    const lsRoot = document.getElementById('logicStudioRoot');
    if (lsRoot && !lsRoot.hidden) return;
    if (window.isTopModalBlocking?.({ includeOverlays: true })
      || window.isTagStudioOpen?.() || window.isPostTradeTagOpen?.() || (window.isReviewAuditExpanded ? window.isReviewAuditExpanded() : window.isReviewAuditOpen?.()) || window.isDrillEntryOpen?.() || window.isTraderReplayOpen?.()
      || window.isEquityCurveModalOpen?.() || window.isCryptoDrillOpen?.() || window.isCoverageAtlasOpen?.() || window.isReviewCalendarOpen?.()) return;
    if (!(typeof inReplay === 'function' && inReplay()) || (typeof TR !== 'undefined' && TR.active && TR.revealed)) return;
    if (!positions.some(p => posLayoutOk(p))) return;
    e.preventDefault();
    pushAllBreakeven();
  });
  // 止损预估: 保证金/杠杆/方向/开仓价/止损价变化时实时刷新
  ['jStop', 'jEntry', 'jCapital', 'jLeverage', 'jSide'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', updateStopLossEstimate);
    el.addEventListener('change', updateStopLossEstimate);
  });
  document.getElementById('jOpen').addEventListener('click', () => openJournalPosition());
  document.getElementById('replayPosActBtn')?.addEventListener('click', e => {
    e.stopPropagation();
    if (window.PosManager?.openQuickClose?.()) return;
    openQuickPosPop(e.currentTarget);
  });
  registerMainPosManagerAdapter();
  // 持仓卡事件委托: 加仓/平仓表单切换 + 确认动作 + 重置本金 + 空闲快捷入口
  document.getElementById('jPositions').addEventListener('click', e => {
    const jTagBtn = e.target.closest('[data-jtag-idx]');
    if (jTagBtn){
      e.stopPropagation();
      const idx = +jTagBtn.dataset.jtagIdx;
      const rec = jLoad().slice(-8).reverse()[idx];
      if (rec) window.PostTradeTagCard?.openForJournalRec?.(rec);
      return;
    }
    const jQbBtn = e.target.closest('[data-jqb-idx]');
    if (jQbBtn){
      e.stopPropagation();
      const idx = +jQbBtn.dataset.jqbIdx;
      const rec = jLoad().slice(-8).reverse()[idx];
      if (rec){
        const sym = rec.sym || currentSym;
        const tf = rec.tf || activeTF || '1D';
        const candles = (sym === currentSym && DATA?.levels?.[tf]?.candles) ? DATA.levels[tf].candles : null;
        window.openReplayCapture?.({ trade: rec, sym, tf, candles });
      }
      return;
    }
    const idleBtn = e.target.closest('[data-idle-act]');
    if (idleBtn){
      document.getElementById(idleBtn.dataset.idleAct === 'trainer' ? 'trainerBtn' : 'replayBtn')?.click();
      return;
    }
    if (e.target.id === 'jResetAcct'){
      if (positions.length){ window.showToast?.('⚠ 有未平仓位，请先平仓再重置本金', 'warn', 2600); return; }
      const m = curModeKey() === 'trainer' ? '练习' : '复盘';
      window.uiDialog?.confirm({
        title: `重置${m}本金？`,
        body: `将把${m}本金重置为 ${INIT_CAPITAL.toLocaleString()}U（清零该模式累计盈亏）。`,
        confirmLabel: '确认重置',
        tone: 'danger',
      }).then(ok => {
        if (!ok) return;
        acctReset(); renderJournal(); flashBtn('snapshotBtn', '✓ 本金已重置');
      });
      return;
    }

    if (e.target.id === 'jBeAll'){
      pushAllBreakeven();
      return;
    }
    if (e.target.id === 'jCloseAll'){
      closeAllPositions();
      return;
    }
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    // 注意: 按钮自身也带 data-pid, 必须向上找 .pos-card 容器(含加仓/平仓表单)
    const card = b.closest('.pos-card');
    const pos = card ? posById(+card.dataset.pid) : null;
    if (!pos) return;
    const q = sel => card.querySelector(sel);
    const showOnly = (secName, actBtnName) => {
      for (const s of card.querySelectorAll('.sec-add,.sec-exit,.sec-stop')) s.style.display = 'none';
      card.querySelectorAll('.pos-act-btn').forEach(btn => btn.classList.remove('is-open'));
      if (secName){
        const el = q(secName);
        if (el) el.style.display = 'flex';
        if (actBtnName) card.querySelector(`.pos-act-btn[data-act="${actBtnName}"]`)?.classList.add('is-open');
      }
    };
    switch (b.dataset.act){
      case 'switch-sym': {
        const targetSym = b.dataset.sym;
        if (targetSym && typeof switchSymbol === 'function') switchSymbol(targetSym);
        break;
      }
      case 'cancel-open': {
        cancelOpenPosition(pos);
        break;
      }
      case 'cycle-expect': {
        const cur = POS_EXPECTS.indexOf(pos.expect || '中线');
        pos.expect = POS_EXPECTS[(cur + 1) % POS_EXPECTS.length];
        prCheckpoint();
        renderJournal();
        window.showToast?.(`#${pos.id} 预期已切换为「${pos.expect}」`, 'info', 1400);
        break;
      }
      case 'logic-card': {
        const lCard = typeof window.logicCardForPos === 'function' ? window.logicCardForPos(pos) : null;
        if (lCard && typeof window.openLogicStudio === 'function'){
          window.openLogicStudio('review');
          document.querySelector(`[data-a-sel="${lCard.id}"]`)?.click();
        } else if (typeof window.openLogicStudio === 'function'){
          window.openLogicStudio('gate', { side: pos.side, horizon: pos.expect || '中线', entryPrice: posAvgEntry(pos), stopPrice: pos.stop });
        }
        break;
      }
      case 'stop-toggle': {
        if (!posLayoutOk(pos)){ window.showToast?.(`⚠ 该持仓绑定 ${pos.sym} ${pos.tf}，请先切回后再调止损`, 'warn', 2600); return; }
        const open = q('.sec-stop')?.style.display === 'none';
        showOnly(open ? '.sec-stop' : null, open ? 'stop-toggle' : null);
        if (open) q('.inp-stop-quick')?.focus();
        break;
      }
      case 'stop-be': {
        pushPosBreakeven(pos);
        break;
      }
      case 'stop-save': {
        if (!posLayoutOk(pos)) return;
        const v = parseFloat(q('.inp-stop-quick')?.value);
        const nowBar = curBar();
        const applyStop = () => {
          updatePositionStop(pos, (isNaN(v) || v <= 0) ? null : v, '卡片调损');
          ensureRisk(pos);
          prCheckpoint();
          renderJournal();
          window.showToast?.(isNaN(v) || v <= 0 ? `#${pos.id} 已取消止损` : `✓ #${pos.id} 止损更新为 ${v}`, 'ok', 1600);
        };
        if (!isNaN(v) && v > 0 && nowBar && (pos.side === '多' ? v >= nowBar.close : v <= nowBar.close)) {
          window.uiDialog?.confirm({
            title: '止损位于不利侧',
            body: `止损 ${v} 已在当前收盘价 ${nowBar.close} 不利侧，下根开盘将立即触发离场，确定保存？`,
            confirmLabel: '仍要保存',
            tone: 'warn',
          }).then(ok => { if (ok) applyStop(); });
          return;
        }
        applyStop();
        break;
      }
      case 'add-toggle': {
        const bd = addBudget(pos);
        if (bd.avail <= 0){
          window.showToast?.(bd.u <= 0
            ? '本笔订单暂无浮盈，盈利后即可用浮盈加仓'
            : `可加浮盈已用完（已加 ${bd.used.toFixed(1)}U）`, 'info', 2200);
          window.uiMotion?.shake?.(b);
          return;
        }
        const open = q('.sec-add').style.display === 'none';
        showOnly(open ? '.sec-add' : null, open ? 'add-toggle' : null);
        if (open) q('.inp-add-cap')?.focus();
        break;
      }
      case 'add-pct': {
        const bd = addBudget(pos);
        const pct = +b.dataset.val || 100;
        const amt = Math.floor(bd.avail * pct) / 100;
        const capInp = q('.inp-add-cap');
        if (capInp) capInp.value = amt > 0 ? amt.toFixed(2) : '';
        card.querySelectorAll('[data-act="add-pct"]').forEach(x => x.classList.toggle('active', x === b));
        break;
      }
      case 'add-chip': {
        const inp = q('.inp-add-logic');
        const parts = inp.value.split(/[,，、·]\s*/).map(x => x.trim()).filter(Boolean);
        const v = b.dataset.val, i = parts.indexOf(v);
        if (i >= 0) parts.splice(i, 1); else parts.push(v);
        inp.value = parts.join('、');
        b.classList.toggle('active', i < 0);
        break;
      }
      case 'close-toggle': {
        if (!posLayoutOk(pos)){ window.showToast?.(`⚠ 该持仓绑定 ${pos.sym} ${pos.tf}，请先切回后再平仓`, 'warn', 2600); return; }
        const open = q('.sec-exit').style.display === 'none';
        showOnly(open ? '.sec-exit' : null, open ? 'close-toggle' : null);
        if (open){ updateExitEstimate(card, pos); q('.inp-exit-logic')?.focus(); }
        break;
      }
      case 'add-ok':
        if (!addPosFromCard(pos, card, false)) window.uiMotion?.shake?.(q('.sec-add') || card);
        break;
      case 'add-full':
        if (!addPosFromCard(pos, card, true)) window.uiMotion?.shake?.(q('.sec-add') || card);
        break;
      case 'exit-chip': {
        const ta = q('.inp-exit-logic');
        const parts = ta.value.split(/[,，、·]\s*/).map(x => x.trim()).filter(Boolean);
        const v = b.dataset.val, i = parts.indexOf(v);
        if (i >= 0) parts.splice(i, 1); else parts.push(v);
        ta.value = parts.join('、');
        b.classList.toggle('active', i < 0);
        break;
      }
      case 'ratio-chip':
        q('.inp-exit-ratio').value = b.dataset.val;
        card.querySelectorAll('[data-act="ratio-chip"]').forEach(x => x.classList.toggle('active', x === b));
        updateExitEstimate(card, pos);
        break;
      case 'close-ok': {
        const logic = q('.inp-exit-logic').value.trim();
        if (!logic){
          window.uiMotion?.shake?.(q('.sec-exit') || card);
          q('.inp-exit-logic')?.focus();
          window.showToast?.('请选择平仓预设（保本 / 止盈 / 保护利润）或填写备注', 'warn', 2400);
          return;
        }
        const rawRatio = q('.inp-exit-ratio').value.trim();
        let ratio = rawRatio === '' ? 1 : +rawRatio / 100;
        if (!Number.isFinite(ratio) || ratio <= 0){
          window.uiMotion?.shake?.(q('.inp-exit-ratio') || card);
          window.showToast?.('⚠ 平仓比例须在 1%~100% 之间', 'warn', 2400);
          return;
        }
        ratio = Math.min(1, Math.max(0.01, ratio));
        closePosObj(pos, ratio, logic);
        break;
      }
    }
  });
  document.getElementById('jPositions').addEventListener('input', e => {
    if (!e.target.classList.contains('inp-exit-ratio')) return;
    const card = e.target.closest('.pos-card');
    const pos = card ? posById(+card.dataset.pid) : null;
    if (!pos) return;
    const v = e.target.value.trim();
    card.querySelectorAll('[data-act="ratio-chip"]').forEach(x => x.classList.toggle('active', x.dataset.val === v));
    updateExitEstimate(card, pos);
  });
  document.getElementById('jPositions').addEventListener('keydown', e => {
    const card = e.target.closest('.pos-card');
    if (!card) return;
    if (e.key === 'Escape'){
      e.preventDefault();
      for (const s of card.querySelectorAll('.sec-add,.sec-exit,.sec-stop')) s.style.display = 'none';
      card.querySelectorAll('.pos-act-btn').forEach(btn => btn.classList.remove('is-open'));
      return;
    }
    if (e.key !== 'Enter') return;
    if (e.target.classList.contains('inp-stop-quick')){ e.preventDefault(); card.querySelector('[data-act="stop-save"]')?.click(); }
    else if (e.target.classList.contains('inp-add-logic')){ e.preventDefault(); card.querySelector('[data-act="add-ok"]')?.click(); }
    else if (e.target.classList.contains('inp-exit-logic')){ e.preventDefault(); card.querySelector('[data-act="close-ok"]')?.click(); }
  });
  document.getElementById('jExport').addEventListener('click', () => {
    const arr = jLoad();
    if (!arr.length){ window.showToast?.('暂无交易历史记录可导出', 'info', 2000); return; }
    const cols = ['symbol','tf','side','expect','leverage','capital','entry_time','entry','exit_time','exit_price','hold_bars','stop','initial_stop','opportunity_id','adds','exit_logic','pnl_u','pnl_pct_capital','result','exit_reason','logic','entry_tags','exit_tags','review_note','r0','r_final','max_r','min_r'];
    const esc = v => '"' + String(v ?? '').replace(/"/g,'""') + '"';
    const valOf = (r, c) => {
      if (c === 'entry_tags') return (r.tags?.entry || []).join(' | ');
      if (c === 'exit_tags') return (r.tags?.exit || []).join(' | ');
      if (c === 'review_note') return r.review?.note || '';
      return r[c];
    };
    const csv = '\ufeff' + cols.join(',') + '\n' +
      arr.map(r => cols.map(c => esc(valOf(r, c))).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `trade_journal_${new Date().toISOString().slice(0,10)}.csv`;
    a.click();
    window.showToast?.(`✓ 已导出 ${arr.length} 笔交易 CSV`, 'ok', 2000);
  });
  document.getElementById('jClear').addEventListener('click', async () => {
    const prev = jLoad();
    if (!prev.length) return;
    const ok = await window.uiDialog?.confirm({
      title: `清空全部 ${prev.length} 笔交易历史？`,
      body: '清空后 5.5 秒内仍可通过底部提示一键撤销。',
      confirmLabel: '清空历史',
      tone: 'danger',
    });
    if (!ok) return;
    jSave([]); renderJournal();
    const recKey = r => `${r.symbol}|${r.pid}|${r.entry_ts}|${r.exit_ts}|${r.ratio}|${r.pnl_u}`;
    window.showToast?.(`已清空 ${prev.length} 笔交易记录`, 'info', {
      ms: 5500,
      action: {
        label: '撤销',
        onClick: () => {
          const newer = jLoad();
          const seen = new Set(newer.map(recKey));
          const merged = [...prev.filter(r => !seen.has(recKey(r))), ...newer];
          jSave(merged);
          renderJournal();
          window.showToast?.(`✓ 已恢复 ${prev.length} 笔交易记录`, 'ok', 1800);
        },
      },
    });
  });
}

// ---- 持仓图表侧展示: 每笔持仓一条彩色虚线(入场均价), 有止损另画红细虚线;
//      点击虚线弹快捷面板(加仓/改止损), 不同持仓不同颜色 ----
const POS_COLORS = ['#2962ff', '#ff9800', '#00bcd4', '#9c27b0', '#e91e63', '#26a69a'];
const posColor = pos => POS_COLORS[(pos.id - 1) % POS_COLORS.length];
let posPriceLines = [];   // {pid, kind:'entry'|'stop', line}
let posPopup = null;      // {pid}
const posPopupEl = document.createElement('div');
posPopupEl.className = 'pos-popup';
posPopupEl.style.display = 'none';
document.body.appendChild(posPopupEl);

function refreshPositionLines(){
  for (const l of posPriceLines){
    try { candleSeries.removePriceLine(l.line); } catch {}
  }
  posPriceLines = [];
  if (!inReplay() || !positions.length) { closePosPopup(); return; }
  const bar = curBar();
  for (const pos of positions){
    const color = posColor(pos);
    const entry = posAvgEntry(pos);
    // 标题只留编号(方向/价格看卡片与轴标): 长文字会压在最新K线区域影响读图
    posPriceLines.push({ pid: pos.id, kind: 'entry', line: candleSeries.createPriceLine({
      price: entry, color, lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true, title: `#${pos.id} 成本`,
    })});
    if (pos.stop != null){
      const eps = Math.max(1e-9, Math.abs(entry) * 1e-6);
      const isLong = pos.side !== '空';
      const isProt = isLong ? pos.stop >= entry - eps : pos.stop <= entry + eps;
      const isLock = isLong ? pos.stop > entry + eps : pos.stop < entry - eps;
      posPriceLines.push({ pid: pos.id, kind: 'stop', line: candleSeries.createPriceLine({
        price: pos.stop, color: isProt ? t().up : t().down, lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed,
        axisLabelVisible: true, title: isLock ? `${pos.id}锁利` : (isProt ? `${pos.id}保本` : `${pos.id}损`),
      })});
    }
  }
}

function closePosPopup(){
  posPopupEl.style.display = 'none';
  posPopup = null;
}

function openPosPopup(pos, point){
  posPopup = { pid: pos.id };
  const bar = curBar();
  const u = bar ? pnlOf(pos, bar.close) : 0;
  const cap = posCapital(pos);
  const beSt = posBeState(pos, bar);
  posPopupEl.innerHTML = `
    <div class="pp-head" style="color:${posColor(pos)}">#${pos.id} ${pos.side} · ${pos.expect || '中线'}</div>
    <div class="pp-row tnum">均价 ${fmt(posAvgEntry(pos))} · 本金 ${posMargin(pos).toFixed(0)}U</div>
    <div class="pp-row tnum" data-pp-float style="font-weight:700;color:${u >= 0 ? 'var(--up)' : 'var(--down)'}">${u >= 0 ? '+' : ''}${u.toFixed(1)}U (${cap ? (u/cap*100 >= 0 ? '+' : '') + (u/cap*100).toFixed(1) : '0.0'}%)</div>
    <div class="pp-actions">
      ${beSt.canBe ? `<button class="btn pos-be-btn${beSt.ready ? ' is-be-ready' : ''}" data-pp="be">🛡保本</button>` : ''}
      <button class="btn" data-pp="add">加仓</button>
      <button class="btn" data-pp="exit">平仓</button>
      <button class="btn" data-pp="stop">止损</button>
      <button class="btn" data-pp="close-pop">✕</button>
    </div>
    <div class="pp-stop" style="display:none;">
      <input type="number" class="pp-stop-inp" step="any" value="${pos.stop ?? ''}" placeholder="止损价"><input class="pp-stop-reason" type="text" maxlength="200" placeholder="理由(可选)">
      <button class="btn btn-primary" data-pp="stop-save">保存</button>
    </div>`;
  posPopupEl.style.display = 'flex';
  // 定位: 弹层放在点击点【左侧】—— 最新K线在图表右缘, 右侧展开会挡住最新走势
  const rc = document.getElementById('chart').getBoundingClientRect();
  const POP_W = 200;
  let px = rc.left + point.x - 16 - POP_W;
  if (px < rc.left + 8) px = rc.left + point.x + 16;   // 左侧放不下再回右侧
  let py = rc.top + point.y - 12;
  px = Math.max(rc.left + 8, Math.min(px, rc.right - POP_W - 8));
  py = Math.max(8, Math.min(py, window.innerHeight - 200));
  posPopupEl.style.left = px + 'px';
  posPopupEl.style.top = py + 'px';
}

let _posDragSuppressClickUntil = 0;

// 点击命中检测: 视口 y 与各持仓入场/止损线的像素距离 <7px 视为点击该线；历史镜像打开且处于普通看图时点击 K 线钉住 T0
chart.subscribeClick(param => {
  if (Date.now() < _posDragSuppressClickUntil) return;
  if (window._mainSpotPickActive) return;
  if (prChartPicking()) return;
  if (typeof qoIsOpen === 'function' && qoIsOpen()) return;   // 快速下单条打开时, 点图 = 设止损
  if (window.MirrorDrawer?.isOpen?.() && !inReplay() && !(typeof TR !== 'undefined' && TR.active) && param?.time != null){
    const clickTs = typeof param.time === 'number' ? param.time : null;
    if (clickTs != null && typeof prBars === 'function'){
      const bars = prBars(-Infinity, clickTs, { tailLimit: 220 });
      if (bars.length >= 4){
        window.MirrorDrawer.setAnchor({
          mode: 'main',
          sym: currentSym,
          tf: activeTF,
          bars,
          barIdx: bars.length - 1,
          t0: bars[bars.length - 1][0],
          pinned: true,
        });
      }
    }
  }
  if (posPopup && posPopupEl.style.display !== 'none'){
    // 点击已有弹层时交给弹层按钮处理(弹层是 body 子元素, 不在 chart 上)
  }
  if (!param.point || !positions.length || !inReplay()){ if (posPopup) closePosPopup(); return; }
  let hit = null, best = 1e9;
  for (const l of posPriceLines){
    const pos = posById(l.pid);
    if (!pos) continue;
    const price = l.kind === 'entry' ? posAvgEntry(pos) : pos.stop;
    if (price == null) continue;
    const py = candleSeries.priceToCoordinate(price);
    if (py == null) continue;
    const d = Math.abs(py - param.point.y);
    if (d < 7 && d < best){ best = d; hit = pos; }
  }
  if (!hit){ if (posPopup) closePosPopup(); return; }
  openPosPopup(hit, param.point);
});

// ---- 持仓止损线图上直接拖拽调整（鼠标 + 触屏通用，规则研究模式跳过） ----
(function setupPositionStopDrag(){
  const chartEl = document.getElementById('chart');
  if (!chartEl) return;
  let badgeEl = null;
  const ensureBadge = () => {
    if (!badgeEl){
      badgeEl = document.getElementById('stopDragBadge');
      if (!badgeEl){
        badgeEl = document.createElement('div');
        badgeEl.id = 'stopDragBadge';
        badgeEl.className = 'stop-drag-badge tnum';
        badgeEl.hidden = true;
        document.querySelector('.chart-box')?.appendChild(badgeEl);
      }
    }
    return badgeEl;
  };
  const drawToolActive = () => {
    const tool = document.querySelector('#drawToggle button.active')?.dataset.tool;
    return !!(tool && tool !== 'none');
  };
  const hitPosStop = (localY, tol) => {
    if (!inReplay() || !positions.length) return null;
    if (typeof qoIsOpen === 'function' && qoIsOpen()) return null;
    if (trLocked() && TR.research?.mode === 'research') return null;
    if (prChartPicking() || drawToolActive()) return null;
    let best = null, bestD = tol + 0.001;
    for (const l of posPriceLines){
      if (l.kind !== 'stop') continue;
      const pos = posById(l.pid);
      if (!pos || !posLayoutOk(pos) || pos.stop == null) continue;
      const py = candleSeries.priceToCoordinate(pos.stop);
      if (py == null) continue;
      const d = Math.abs(py - localY);
      if (d < bestD){ bestD = d; best = { pos, lineObj: l }; }
    }
    return best;
  };

  let drag = null;
  chartEl.addEventListener('pointermove', e => {
    if (drag) return;
    if (e.pointerType === 'touch') return;
    const rc = chartEl.getBoundingClientRect();
    const hit = hitPosStop(e.clientY - rc.top, 9);
    chartEl.classList.toggle('pos-stop-hover', !!hit);
  });
  chartEl.addEventListener('pointerleave', () => {
    if (!drag) chartEl.classList.remove('pos-stop-hover');
  });

  chartEl.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const rc = chartEl.getBoundingClientRect();
    const localY = e.clientY - rc.top;
    const tol = e.pointerType === 'touch' ? 16 : 10;
    const hit = hitPosStop(localY, tol);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    closePosPopup();
    drag = {
      id: e.pointerId,
      pos: hit.pos,
      lineObj: hit.lineObj,
      startY: e.clientY,
      moved: false,
      price: hit.pos.stop,
    };
    chartEl.classList.add('stop-dragging');
    try { chart.applyOptions({ handleScroll: false, handleScale: false }); } catch {}
    try { chartEl.setPointerCapture(e.pointerId); } catch {}
  }, true);

  const onMove = e => {
    if (!drag || e.pointerId !== drag.id) return;
    const rc = chartEl.getBoundingClientRect();
    const localY = Math.max(8, Math.min(rc.height - 8, e.clientY - rc.top));
    if (Math.abs(e.clientY - drag.startY) >= 4) drag.moved = true;
    const px = candleSeries.coordinateToPrice(localY);
    if (!Number.isFinite(px) || px <= 0) return;
    drag.price = +px.toPrecision(8);
    const pos = drag.pos;
    const avg = posAvgEntry(pos);
    const estPnl = pnlOf(pos, drag.price);
    const isLong = pos.side !== '空';
    const isProt = isLong ? drag.price >= avg : drag.price <= avg;
    try {
      drag.lineObj.line.applyOptions({
        price: drag.price,
        color: isProt ? t().up : t().down,
        lineWidth: 2,
        lineStyle: LightweightCharts.LineStyle.Solid,
      });
    } catch {}
    const b = ensureBadge();
    const pct = avg > 0 ? ((drag.price / avg - 1) * 100) : 0;
    b.textContent = `↕ #${pos.id} 止损 ${fmt(drag.price)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% · ${estPnl >= 0 ? '+' : ''}${estPnl.toFixed(0)}U)`;
    b.classList.toggle('is-up', estPnl >= 0);
    b.classList.toggle('is-dn', estPnl < 0);
    b.style.top = Math.round(Math.max(8, Math.min(rc.height - 32, localY - 14))) + 'px';
    b.hidden = false;
  };

  const endDrag = e => {
    if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return;
    const d = drag;
    drag = null;
    chartEl.classList.remove('stop-dragging', 'pos-stop-hover');
    try { chart.applyOptions({ handleScroll: true, handleScale: true }); } catch {}
    if (badgeEl) badgeEl.hidden = true;
    if (!d.moved) return;
    _posDragSuppressClickUntil = Date.now() + 260;
    const nowBar = curBar();
    const pos = d.pos;
    if (nowBar && (pos.side === '多' ? d.price >= nowBar.close : d.price <= nowBar.close)){
      window.showToast?.(`⚠ 止损须在现价 ${fmt(nowBar.close)} ${pos.side === '多' ? '下方' : '上方'}，已恢复原止损`, 'warn', 2200);
      refreshPositionLines();
      return;
    }
    updatePositionStop(pos, d.price, '图上拖拽');
    ensureRisk(pos);
    prCheckpoint();
    renderJournal();
    window.showToast?.(`✓ #${pos.id} 止损已拖至 ${fmt(d.price)}`, 'ok', 1800);
  };

  chartEl.addEventListener('pointermove', onMove);
  chartEl.addEventListener('pointerup', endDrag);
  chartEl.addEventListener('pointercancel', endDrag);
})();

posPopupEl.addEventListener('click', e => {
  const b = e.target.closest('button[data-pp]');
  if (!b || !posPopup) return;
  const pos = posById(posPopup.pid);
  if (!pos){ closePosPopup(); return; }
  switch (b.dataset.pp){
    case 'be': {
      pushPosBreakeven(pos);
      closePosPopup();
      break;
    }
    case 'add': {
      closePosPopup();
      if (typeof setSideTab === 'function') setSideTab('trade');
      const card = document.querySelector(`.pos-card[data-pid="${pos.id}"]`);
      if (!card){ window.showToast?.('未找到该持仓卡片，请在右侧「交易」面板操作', 'warn', 2200); return; }
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      for (const s of card.querySelectorAll('.sec-add,.sec-exit,.sec-stop')) s.style.display = 'none';
      card.querySelectorAll('.pos-act-btn').forEach(btn => btn.classList.remove('is-open'));
      const f = card.querySelector('.sec-add');
      if (f){
        f.style.display = 'flex';
        card.querySelector('.pos-act-btn[data-act="add-toggle"]')?.classList.add('is-open');
        const bd = addBudget(pos);
        const cap = f.querySelector('.inp-add-cap');
        if (cap){ cap.value = bd.avail > 0 ? bd.avail.toFixed(2) : ''; cap.focus(); }
      }
      break;
    }
    case 'exit': {
      closePosPopup();
      if (typeof setSideTab === 'function') setSideTab('trade');
      const card = document.querySelector(`.pos-card[data-pid="${pos.id}"]`);
      if (!card) return;
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      for (const s of card.querySelectorAll('.sec-add,.sec-exit,.sec-stop')) s.style.display = 'none';
      card.querySelectorAll('.pos-act-btn').forEach(btn => btn.classList.remove('is-open'));
      const f = card.querySelector('.sec-exit');
      if (f){
        f.style.display = 'flex';
        card.querySelector('.pos-act-btn[data-act="close-toggle"]')?.classList.add('is-open');
        updateExitEstimate(card, pos);
      }
      break;
    }
    case 'stop': {
      const st = posPopupEl.querySelector('.pp-stop');
      st.style.display = st.style.display === 'none' ? 'flex' : 'none';
      break;
    }
    case 'stop-save': {
      const v = parseFloat(posPopupEl.querySelector('.pp-stop-inp').value);
      const reason = posPopupEl.querySelector('.pp-stop-reason')?.value.trim()||'';
      if(trLocked()&&TR.research?.mode==='research'&&!reason){window.showToast?.('⚠ 请填写调整止损的理由', 'warn', 2400);return;}
      const nowBar = curBar();
      const applyPopStop = () => {
        updatePositionStop(pos,(isNaN(v) || v <= 0) ? null : v,reason);
        prCheckpoint();
        ensureRisk(pos);   // 首次设置止损时锁定 R 基准
        renderJournal();   // 同步卡片显示 + 重画持仓线
        closePosPopup();
      };
      if (!isNaN(v) && v > 0 && nowBar && (pos.side === '多' ? v >= nowBar.close : v <= nowBar.close)) {
        window.uiDialog?.confirm({
          title: '止损位于不利侧',
          body: `止损 ${v} 已在当前收盘价 ${nowBar.close} 的${pos.side === '多' ? '上方' : '下方'}，下一根 K 线开盘就会触发离场，确定保存？`,
          confirmLabel: '仍要保存',
          tone: 'warn',
        }).then(ok => { if (ok) applyPopStop(); });
        return;
      }
      applyPopStop();
      break;
    }
    case 'close-pop': closePosPopup(); break;
  }
});

// ---- 小周期下钻子模式桥接 (4H / 1H / 15m -> 复用主站账本/标签/PracticeStore) ----
window.DrillJournalBridge = {
  getPositions: () => positions.filter(p => posLayoutOk(p)),
  getBalance: () => acctBal(),
  getEquity: (curPrice) => {
    const used = positions.reduce((a, p) => a + posMargin(p), 0);
    const mine = positions.filter(p => posLayoutOk(p));
    const fl = Number.isFinite(curPrice) ? mine.reduce((a, p) => a + pnlOf(p, curPrice), 0) : 0;
    return acctBal() + used + fl;
  },
  pnlOf,
  posCapital,
  posMargin,
  posAvgEntry,
  ensureRisk,
  addBudget(pos, curPrice) {
    if (!pos || !posLayoutOk(pos)) return { u: 0, used: 0, avail: 0 };
    const px = Number(curPrice);
    const u = Number.isFinite(px) && px > 0 ? pnlOf(pos, px) : 0;
    const used = pos.entries.slice(1).reduce((a, e) => a + e.capital, 0);
    return { u, used, avail: Math.max(0, u - used) };
  },
  add(pos, opts = {}) {
    if (!pos || !positions.includes(pos) || !posLayoutOk(pos)) {
      return { ok: false, msg: "持仓无效或与当前品种/周期不匹配" };
    }
    const px = Number(opts.price);
    if (!Number.isFinite(px) || px <= 0) return { ok: false, msg: "加仓价格无效" };
    const bd = this.addBudget(pos, px);
    const wantCap = opts.fillMax ? bd.avail : Number(opts.capital);
    if (!Number.isFinite(wantCap) || wantCap <= 0) {
      return { ok: false, msg: "本笔订单暂无可加浮盈（或浮盈已全部投用）" };
    }
    if (wantCap > bd.avail + 0.01) {
      return { ok: false, msg: `只能用本笔浮盈加仓：当前还可加 ${bd.avail.toFixed(2)}U` };
    }
    if (opts.stop != null && opts.stop !== "") {
      const ns = Number(opts.stop);
      if (!Number.isFinite(ns) || ns <= 0 || (pos.side === "多" ? ns >= px : ns <= px)) {
        return { ok: false, msg: "新止损必须位于现价不利一侧" };
      }
    }
    const cap = +(Math.min(wantCap, bd.avail)).toFixed(6);
    const lastLev = pos.entries[pos.entries.length - 1]?.leverage || 1;
    const lev = Math.max(0.01, Number(opts.leverage) || lastLev);
    const entryTf = opts.entryTf || null;
    const logic = String(opts.logic || (entryTf ? `下钻 ${entryTf} 浮盈加仓` : "下钻浮盈加仓")).trim();
    const wasTrainer = !!(TR.active && !TR.revealed);
    const stepVal = opts.stepOverride != null ? opts.stepOverride : (wasTrainer ? TR.step : null);
    const barTime = opts.barTime != null ? opts.barTime : (curBar()?.time ?? pos.entries[0].t);
    const leg = {
      t: barTime,
      exact_t: opts.exactT ?? null,
      entry_tf: entryTf,
      price: px,
      capital: cap,
      leverage: lev,
      logic,
      step: stepVal,
    };
    pos.entries.push(leg);
    if (opts.exactEntryEnd != null && Number.isFinite(Number(opts.exactEntryEnd))) {
      pos.exactEntryEnd = Math.max(pos.exactEntryEnd ?? 0, Number(opts.exactEntryEnd));
    }
    if (opts.stop != null && opts.stop !== "") {
      const ns = Number(opts.stop);
      if (Number.isFinite(ns) && ns > 0) updatePositionStop(pos, ns, logic);
    }
    ensureRisk(pos); // 已有 r0 保持不变；无 r0 且新设止损时锁定
    if (wasTrainer) {
      TR.hadAdds = true;
      prEvent("add", pos, { price: leg.price, capital: leg.capital, leverage: leg.leverage, reason: logic });
      if (typeof recordEquity === "function") recordEquity();
    }
    prCheckpoint();
    renderJournal();
    return { ok: true, pos, leg, avg: posAvgEntry(pos) };
  },
  open(opts) {
    const before = positions.length;
    const ok = openJournalPosition({ ...opts, allowNoSignal: true, skipRefresh: true, silentToast: true });
    if (!ok || positions.length <= before) return null;
    return positions[positions.length - 1];
  },
  close(pos, ratio, execPrice, dayOpenSec, exactExitT, exitTf, reason, stepOverride, exitLogic = "") {
    if (!pos || !positions.includes(pos)) return null;
    const r = Math.min(1, Math.max(0.01, Number(ratio) || 1));
    const wasTrainer = !!(TR.active && !TR.revealed);
    const pnl = pnlOf(pos, execPrice) * r;
    const rec = makeRec(pos, r, execPrice, dayOpenSec, pnl, exitLogic, reason || "下钻平仓", {
      exit_tf: exitTf, exact_exit_t: exactExitT, stepOverride,
    });
    const arr = jLoad(); arr.push(rec); jSave(arr);
    if (r >= 1 && typeof window.onLogicTradeClosed === "function") window.onLogicTradeClosed(rec, pos);
    if (wasTrainer) {
      TR.session.push(rec);
      prEvent("exit", pos, { price: rec.exit_price, fraction: r, pnl: rec.pnl_u, exitType: rec.exit_reason, reason: exitLogic });
      TR.addPnlRealized = (TR.addPnlRealized || 0) + (rec.add_pnl || 0);
      if (rec.adds > 0) TR.hadAdds = true;
    }
    acctAdj(posMargin(pos) * r + pnl);
    if (r >= 1) positions = positions.filter(p => p !== pos);
    else {
      if (pos.initialR0 == null && pos.r0 > 0) pos.initialR0 = pos.r0;
      pos.entries.forEach(e => { e.capital = +(e.capital * (1 - r)).toFixed(6); });
      if (pos.r0 != null && pos.r0 > 0) pos.r0 = +(pos.r0 * (1 - r)).toFixed(6);
    }
    prCheckpoint();
    renderJournal();
    if (wasTrainer && r >= 1 && typeof window.onTradeClosedForTagging === "function") {
      window.onTradeClosedForTagging(rec, pos, {
        source: rec.exit_reason,
        sessionId: TR.archiveId,
        sessionTrades: TR.session,
        isBlind: trLocked(),
        step: stepOverride ?? TR.step,
      });
    }
    window.TagStore?.refreshTagBadges?.();
    return { rec, pos };
  },
  stopOut(pos, execPrice, pnl, dayOpenSec, exactExitT, exitTf, reason, stepOverride) {
    if (!pos || !positions.includes(pos)) return null;
    const margin = posMargin(pos);
    const safePnl = Math.max(pnl, -margin);
    const wasTrainer = !!(TR.active && !TR.revealed);
    const rec = makeRec(pos, 1, execPrice, dayOpenSec, safePnl, "", reason || "触发止损", {
      exit_tf: exitTf, exact_exit_t: exactExitT, stepOverride,
    });
    const arr = jLoad(); arr.push(rec); jSave(arr);
    if (typeof window.onLogicTradeClosed === "function") window.onLogicTradeClosed(rec, pos);
    if (wasTrainer) {
      TR.session.push(rec);
      prEvent("exit", pos, { price: execPrice, fraction: 1, pnl: rec.pnl_u, exitType: rec.exit_reason });
      TR.addPnlRealized = (TR.addPnlRealized || 0) + (rec.add_pnl || 0);
      if (rec.adds > 0) TR.hadAdds = true;
    }
    acctAdj(margin + safePnl);
    positions = positions.filter(p => p !== pos);
    prCheckpoint();
    renderJournal();
    if (wasTrainer && typeof window.onTradeClosedForTagging === "function") {
      window.onTradeClosedForTagging(rec, pos, {
        source: rec.exit_reason,
        sessionId: TR.archiveId,
        sessionTrades: TR.session,
        isBlind: trLocked(),
        step: stepOverride ?? TR.step,
      });
    }
    window.TagStore?.refreshTagBadges?.();
    return { rec, pos };
  },
  updateStop(pos, nextStop, reason = "下钻调损") {
    if (!pos || !positions.includes(pos)) return false;
    updatePositionStop(pos, (nextStop != null && nextStop > 0) ? nextStop : null, reason);
    ensureRisk(pos);
    prCheckpoint();
    renderJournal();
    return true;
  },
  pushBreakeven(pos, curPrice) {
    if (!pos || !positions.includes(pos) || !Number.isFinite(curPrice)) return { ok: false, msg: "持仓无效" };
    const avg = +posAvgEntry(pos).toPrecision(7);
    const long = pos.side === "多";
    if (long ? curPrice <= avg : curPrice >= avg) return { ok: false, msg: "当前未脱离成本，暂无法推保本" };
    if (pos.stop != null && (long ? pos.stop >= avg : pos.stop <= avg)) return { ok: false, msg: "已在保本/锁利位" };
    updatePositionStop(pos, avg, "下钻推保本");
    ensureRisk(pos);
    prCheckpoint();
    renderJournal();
    return { ok: true, avg };
  },
};

// ---- 注册全模式统一悬浮仓位窗 'main' 适配器（日线练习 + 手动复盘） ----
function registerMainPosManagerAdapter(){
  if (!window.PosManager?.registerAdapter) return;
  const findPos = pid => positions.find(p => String(p.id) === String(pid) && posLayoutOk(p)) || null;
  const weightedLev = pos => {
    const m = posMargin(pos);
    if (!(m > 0)) return Number(pos.entries?.[0]?.leverage) || 1;
    return +(pos.entries.reduce((a, e) => a + (Number(e.capital) || 0) * (Number(e.leverage) || 1), 0) / m).toFixed(2);
  };
  window.PosManager.registerAdapter('main', {
    isActive() {
      return typeof inReplay === 'function' && inReplay()
        && !(typeof TR !== 'undefined' && TR.active && TR.revealed)
        && !window.isCryptoDrillOpen?.();
    },
    getBoundsEl() {
      return document.getElementById('chartWrap') || document.getElementById('chart') || document.querySelector('.chart-area') || document.body;
    },
    isOverCrypto() { return false; },
    getAccount() {
      const trOn = typeof TR !== 'undefined' && TR.active;
      return {
        equity: acctEquity(),
        avail: acctBal(),
        capital0: INIT_CAPITAL,
        label: trOn ? '日线盲测持仓' : '手动复盘持仓',
      };
    },
    getPositions() {
      const bar = curBar();
      const px = bar?.close;
      const blind = typeof trLocked === 'function' && trLocked();
      return positions.filter(p => posLayoutOk(p)).map(p => {
        const avg = posAvgEntry(p);
        const margin = posMargin(p);
        const pnlU = Number.isFinite(px) ? pnlOf(p, px) : 0;
        const pnlPct = margin > 0 ? (pnlU / margin) * 100 : 0;
        const rVal = Number.isFinite(px) ? rNow(p, px) : null;
        const st = posBeState(p, bar);
        const prec = Math.abs(avg) >= 1000 ? 1 : Math.abs(avg) >= 1 ? 2 : Math.abs(avg) >= 0.01 ? 4 : 6;
        return {
          id: p.id,
          sym: p.sym,
          symLabel: blind ? `盲测 #${p.id}` : `${p.sym} #${p.id}`,
          side: p.side,
          leverage: weightedLev(p),
          margin,
          avgEntry: avg,
          curPrice: px,
          prec,
          pnlU,
          pnlPct,
          rVal,
          stop: p.stop ?? null,
          tp: null,
          supportsTp: false,
          canBe: st.canBe,
          beReady: st.ready,
          beProtected: st.protected,
          canCancel: canCancelOpenPos(p),
          addBudget: addBudget(p),
          adds: Math.max(0, (p.entries?.length || 1) - 1),
          expect: p.expect || '中线',
          entries: p.entries || [],
        };
      });
    },
    getClosedTrades() {
      const blind = typeof trLocked === 'function' && trLocked();
      const list = (typeof TR !== 'undefined' && TR.active)
        ? (TR.session || [])
        : jLoad().filter(r => r.mode !== 'trainer' && (!currentSym || r.sym === currentSym)).slice(-20);
      return list.map(r => ({
        sym: r.sym || '',
        symLabel: blind ? '盲测' : (r.sym || ''),
        side: r.side,
        entry: r.entry,
        exitPrice: r.exit_price,
        ratio: r.ratio ?? 1,
        partial: !!r.partial,
        pnlU: r.pnl_u,
        rFinal: r.r_final,
        exitReason: r.exit_reason || r.exit_logic || '',
        exitTime: r.exit_time || '',
      }));
    },
    actions: {
      pushBe(posId) {
        const pos = findPos(posId);
        return pos ? pushPosBreakeven(pos) : false;
      },
      pushBeAll() {
        return pushAllBreakeven();
      },
      cancel(posId) {
        return cancelOpenPosition(Number(posId));
      },
      reduce(posId, ratio, reason) {
        const pos = findPos(posId);
        if (!pos) return false;
        const frac = Math.min(1, Math.max(0.01, Number(ratio) || 1));
        const rsn = reason || (frac >= 0.999 ? '手动平仓' : `减仓 ${Math.round(frac * 100)}%`);
        return closePosObj(pos, frac, rsn, frac >= 0.999 ? '手动平仓' : '部分平仓');
      },
      add(posId, { capital, logic }) {
        const pos = findPos(posId);
        const bar = curBar();
        if (!pos || !bar) return false;
        const bd = addBudget(pos);
        const wantCap = Number(capital);
        if (!Number.isFinite(wantCap) || wantCap <= 0){
          window.showToast?.('⚠ 请输入有效的加仓本金', 'warn', 2000);
          return false;
        }
        if (wantCap > bd.avail + 0.01){
          window.showToast?.(`⚠ 浮盈可加预算仅剩 ${bd.avail.toFixed(1)}U`, 'warn', 2400);
          return false;
        }
        const cap = +Math.min(wantCap, bd.avail).toFixed(6);
        const useLogic = String(logic || '').trim() || '浮盈加仓';
        const lastLev = Math.max(0.01, Number(pos.entries[pos.entries.length - 1]?.leverage) || 1);
        pos.entries.push({
          t: bar.time,
          price: bar.close,
          capital: cap,
          leverage: lastLev,
          logic: useLogic,
          step: TR.active && !TR.revealed ? TR.step : null,
        });
        ensureRisk(pos);
        if (TR.active && !TR.revealed){
          TR.hadAdds = true;
          prEvent('add', pos, { price: bar.close, capital: cap, leverage: lastLev, reason: useLogic });
          if (typeof recordEquity === 'function') recordEquity();
        }
        prCheckpoint();
        renderJournal();
        refreshAll({ light: true });
        window.showToast?.(`✓ 已浮盈加仓 ${cap.toFixed(1)}U · 新均价 ${posAvgEntry(pos).toPrecision(6)}`, 'ok', 2000);
        return true;
      },
      updateStopTp(posId, { stop, reason }) {
        const pos = findPos(posId);
        const bar = curBar();
        if (!pos || !bar) return false;
        if (stop != null){
          if (!Number.isFinite(stop) || stop <= 0 || (pos.side === '多' ? stop >= bar.close : stop <= bar.close)){
            window.showToast?.(`⚠ 止损须在现价${pos.side === '多' ? '下方' : '上方'}`, 'warn', 2200);
            return false;
          }
        }
        updatePositionStop(pos, stop, reason || '悬浮窗调损');
        ensureRisk(pos);
        prCheckpoint();
        renderJournal();
        refreshAll({ light: true });
        window.showToast?.(stop != null ? `✓ 止损已更新为 ${stop}` : '✓ 已清除止损', 'ok', 1800);
        return true;
      },
      openHistory() {
        if (typeof setSideTab === 'function') setSideTab('trade');
      },
    },
  });
}
