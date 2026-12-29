// js/06-quick-order.js — 「快速下单条」(复盘与练习共用, 取代右侧旧开仓表单)
//  B/S 打开(做多/做空) → 自动判定市场环境、预选入场信号、默认本根极值止损 → Enter 开仓。
//  · 保证金/杠杆沿用右侧表单(双向同步并记住上次值), 随时可改;
//  · 至少 1 个入场信号才能开仓; 理由是可选补充;
//  · W 记为「等待」(需写等待条件), X 记为「放弃」;
//  · 数字 1-9 套用下单模板; L/P/A 切换止损(本根/波段/ATR), 或直接在图上点价位;
//  · 每一单记录 quick 元数据: 标签来源(自动/确认/推翻/手动)、模板、止损方式、用时、操作次数。
// 原右侧开仓表单与「记录判断」弹窗全部保留, 快速下单条只是一个更快的入口。
const _MS = () => window.MarketShared;
const _MSQO = () => window.MarketShared.QO;
const QO_TPL_KEY = _MSQO().TPL_KEY;
const QO_SIZE_KEY = 'chanlun.journal.sizing.v1';
const QO_MIN_KEY = 'chanlun.quick.min.v1';
const QO_STOP_LABEL = { bar:'本根极值', swing:'前波段', atr:'1.5×ATR', chart:'图上点选', manual:'手动' };
const QO_STOP_SPEC = _MS().STOP_TIER_SPEC;
const QO_STOP_ORDER = _MS().STOP_TIER_ORDER;
const QO_CUSTOM_STOP_COLOR = _MSQO().CUSTOM_STOP_COLOR;
const QO_EXPECTS = _MSQO().EXPECTS;
const QO_EXP_CLS = _MSQO().EXP_CLS;
const QO_RISK_PCT_KEY = 'chanlun.qo.riskPct.v1';
const QO_STOP_RISK_PRESETS = () => _MS().STOP_RISK_PRESETS || [2, 5, 10, 20, 25];
const qoFmtLev = v => (_MS()?.fmtLev ? _MS().fmtLev(v) : `${+Number(v || 1).toFixed(2)}x`);
function qoLoadRiskPct(){
  try {
    const raw = Number(localStorage.getItem(QO_RISK_PCT_KEY));
    if (Number.isFinite(raw) && raw >= 0.1 && raw <= 100) return raw;
  } catch {}
  return 10;
}
function qoSaveRiskPct(v){
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0.1 || n > 100) return;
  try { localStorage.setItem(QO_RISK_PCT_KEY, String(n)); } catch {}
}
const QO = {
  open:false, side:'多', expect:'中线', barTime:null, stop:null, stopMethod:'bar', stopPicked:false,
  stops:{ bar:null, swing:null, atr:null }, presetId:null,
  auto:{ market:{}, entry:new Set(), pattern:new Set() },
  sel:{ market:{}, entry:new Set(), pattern:new Set() },
  maLevels:{}, autoMaLevels:{}, touchedMaLevels:new Set(),
  touchedMarket:new Set(), keys:0, barSeenAt:Date.now(), lastBar:null, lines:[], entryLine:null, el:null,
  min:true, entry:null, mobMore:false,   // min=桌面极简停靠模式(默认开启); entry=自定开仓价; mobMore=移动端展开更多参数
  riskPct:qoLoadRiskPct(), targetMargin:null, // 默认开启无限倍数「以损定杠杆」；targetMargin=null 时使用可用保证金
};
const qoIsMobile = () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 768px)')?.matches;
const qoIsOpen = () => QO.open;
// 快速下单可用: 复盘中, 或练习进行中(揭示答案后不可再下单)
const qoAvailable = () => typeof inReplay === 'function' && inReplay() && !(TR.active && TR.revealed);
const qoPractice = () => trLocked() && !!TR.research;
const qoEsc = s => _MS().esc(s);
const qoTemplates = () => _MSQO().loadTemplates(false);
const qoSaveTemplates = arr => _MSQO().saveTemplates(arr, 9);
function qoBars(){
  const bar = curBar();
  if (!bar || typeof prBars !== 'function') return [];
  return prBars(-Infinity, bar.time);
}
function qoMacdDivergence(side, t){
  try {
    if (typeof MACD3SEG === 'undefined' || !MACD3SEG.on || typeof macd3segSeries !== 'function') return false;
    const s = macd3segSeries();
    const trades = (s && s.trades) || [];
    return trades.some(tr => tr.entry_time === t && ((tr.side === 'long') === (side !== '空')));
  } catch { return false; }
}
// ---- 信号格式化与自动判定 ----
const qoEntryCatalog = () => _MSQO().getEntryCatalog();
const qoMaLevelOf = id => _MSQO().getMaLevel(id, QO.maLevels, QO.autoMaLevels);
const qoFmtEntry = id => _MSQO().formatEntryLabel(id, QO.maLevels, QO.autoMaLevels);
function qoComputeAuto(){
  const cs = qoBars();
  const bar = curBar();
  const m = QuickCore.market(cs);
  QO.auto.market = { ma120dir:m.ma120dir, pricepos:m.pricepos };
  const det = QuickCore.detectSignals
    ? QuickCore.detectSignals(cs, QO.side, { macdDivergence: bar && qoMacdDivergence(QO.side, bar.time) })
    : { items: [], levels: {} };
  const activeIds = new Set(qoEntryCatalog().flatMap(c => (c.items || []).map(x => x.id)));
  QO.auto.entry = new Set(det.items.map(x => x.id).filter(id => !activeIds.size || activeIds.has(id)));
  QO.autoMaLevels = { ...(det.levels || {}) };
  QO.auto.pattern = new Set();
  return cs;
}
function qoApplyLinkedRiskSizing({ notify = false } = {}){
  const rp = Number(QO.riskPct);
  if (!Number.isFinite(rp) || rp <= 0) return null;
  const MS = window.MarketShared;
  if (!MS?.calcStopRiskSizing) return null;
  const bar = curBar();
  const entry = bar ? qoEntry(bar) : null;
  const eq = typeof acctEquity === 'function' ? acctEquity() : 0;
  const bal = typeof acctBal === 'function' ? acctBal() : eq;
  const capEl = document.getElementById('jCapital');
  const levEl = document.getElementById('jLeverage');
  const sz = MS.calcStopRiskSizing({
    equity: eq,
    availMargin: bal,
    targetMargin: QO.targetMargin,
    riskPct: rp,
    entry,
    stop: QO.stop,
    side: QO.side,
    maxLeverage: Infinity,
    minMargin: 1,
    marginDecimals: 0,
  });
  if (!sz.valid){
    if (notify) qoError(sz.error);
    return sz;
  }
  let extra = '';
  const riskCapEl = document.getElementById('jRiskCap');
  if (riskCapEl && Number(riskCapEl.value) > 0 && Number(riskCapEl.value) < rp){
    riskCapEl.value = '0';
    extra = '已切为以损定杠杆';
  }
  if (capEl) capEl.value = String(sz.margin);
  if (levEl) levEl.value = String(sz.leverage);
  if (typeof updateStopLossEstimate === 'function') updateStopLossEstimate();
  qoError('');
  if (notify) window.showToast?.(MS.formatStopRiskToast(sz, extra), sz.cappedByAvail ? 'warn' : 'ok', 2400);
  return sz;
}
function qoResetStop(cs){
  const bar = curBar();
  const entry = bar ? qoEntry(bar) : null;
  const research = trLocked() && TR.research?.mode === 'research';
  QO.stops = QuickCore.stops(cs || qoBars(), QO.side, entry);
  if (research){
    QO.stopMethod = 'bar';
    QO.stopPicked = true;
    QO.stop = QO.stops.bar;
  } else if (QO.stopMethod === 'chart' || QO.stopMethod === 'manual'){
    const ok = QO.stop != null && entry > 0 && (QO.side === '空' ? QO.stop > entry : QO.stop < entry);
    if (!ok){
      QO.stopMethod = 'bar';
      QO.stopPicked = false;
      QO.stop = QO.stops.bar ?? null;
    }
  } else if (QO.stops[QO.stopMethod] != null){
    QO.stop = QO.stops[QO.stopMethod];
  } else {
    const fallback = QO_STOP_ORDER.find(m => QO.stops[m] != null) || 'bar';
    QO.stopMethod = fallback;
    QO.stop = QO.stops[fallback] ?? null;
    QO.stopPicked = false;
  }
  qoApplyLinkedRiskSizing();
}
// 打开 / 刷新(换K线或换方向时重算自动部分, 保留你手动加的标签)
function qoOpen(side){
  window._ensureTrainerDeferredSetup?.();
  if (!qoAvailable()){ flashBtn('snapshotBtn', '先进入复盘或开始练习，再按 B / S 下单'); return; }
  if (typeof prDraft !== 'undefined' && prDraft) return;   // 「记录判断」弹窗打开时不抢焦点
  const bar = curBar(); if (!bar) return;
  // 按下去有回应，再按能收回：已在当前同方向打开时再次按 B/S 直接收起
  if (QO.open && side && side === QO.side && QO.barTime === bar.time){
    qoClose();
    return;
  }
  // 同一根K线上关掉再打开, 保留刚才的选择(Esc 不会丢掉已选信号)
  const reopen = QO.barTime === bar.time && QO._manual != null;
  if (!reopen){
    QO.entry = null; QO.note = '';
    QO.keys = 0; QO.presetId = null; QO.touchedMarket = new Set();
    QO.sel = { market:{}, entry:new Set(), pattern:new Set() };
    QO.maLevels = {}; QO.touchedMaLevels = new Set();
    QO.stopMethod = 'bar';
    QO.stopPicked = false;
    QO.targetMargin = null;
    QO.riskPct = qoLoadRiskPct();
    // 开仓本金默认始终与当前可用保证金一致
    if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
  } else {
    // 同一根重开时保留手填金额，但若超出当前可用保证金或无效则自动对齐
    const capEl = document.getElementById('jCapital');
    if (capEl && typeof acctBal === 'function'){
      const avail = Math.max(0, Math.floor(acctBal() * 100) / 100);
      const curVal = +capEl.value;
      if (!Number.isFinite(curVal) || curVal <= 0 || curVal > avail){
        QO.targetMargin = null;
        if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
      }
    }
    if (side && side !== QO.side){
      if (QO.stopMethod === 'chart' || QO.stopMethod === 'manual'){
        QO.stopMethod = 'bar';
        QO.stopPicked = false;
      }
    }
  }
  const wasClosed = !QO.open;
  if (wasClosed) QO.mobMore = false;
  QO.side = side || QO.side;
  QO.barTime = bar.time;
  QO.open = true;
  if (typeof window.closeQuickPosPop === 'function') window.closeQuickPosPop();
  // 开仓期间临时收起成交量/MACD 副图，释放全部主图空间看 K 线与止损位
  window.setQuickOrderSubPanePause?.(true);
  qoRecalc(!reopen);
  QO.keys++;
  qoRender(wasClosed);
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}
function qoRecalc(fresh){
  const prevAuto = { entry:new Set(QO.auto.entry), pattern:new Set(QO.auto.pattern) };
  const cs = qoComputeAuto();
  // 市场环境: 后台自动计算指标，始终跟随当前K线计算结果
  for (const g of ['ma120dir', 'pricepos'])
    QO.sel.market[g] = QO.auto.market[g] || null;
  // 信号: 去掉上一次自动预选但你没动过的, 换成新的自动预选
  for (const cat of ['entry', 'pattern']){
    if (fresh) QO.sel[cat] = new Set(QO.auto[cat]);
    else {
      for (const v of prevAuto[cat]) if (!QO.auto[cat].has(v) && !QO._manual?.[cat]?.has(v)) QO.sel[cat].delete(v);
      for (const v of QO.auto[cat]) if (!QO._rejected?.[cat]?.has(v)) QO.sel[cat].add(v);
    }
  }
  // 均线级别: 未被手动点改的自动跟随本根匹配级别
  const maCat = QuickCore.SIGNAL_CATALOG?.find(c => c.key === 'ma');
  if (maCat){
    for (const it of maCat.items){
      if (fresh || !QO.touchedMaLevels.has(it.id)){
        QO.maLevels[it.id] = QO.autoMaLevels[it.id] || it.defaultLevel;
      }
    }
  }
  if (fresh){ QO._manual = { entry:new Set(), pattern:new Set() }; QO._rejected = { entry:new Set(), pattern:new Set() }; }
  qoResetStop(cs);
}
function qoClose(immediate = false){
  QO.open = false;
  QO.mobMore = false;
  document.body.classList.remove('qo-open');
  qoClearLines();
  window.setQuickOrderPriceFocus?.(null);
  window.setQuickOrderSubPanePause?.(false);
  if (QO.el){
    QO.el.style.transform = '';
    QO.el.classList.remove('is-open', 'is-closing');
    QO.el.hidden = true;
  }
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}
function qoClearLines(){
  for (const it of QO.lines){
    try { candleSeries.removePriceLine(it.line); } catch {}
  }
  QO.lines = [];
  if (QO.entryLine){
    try { candleSeries.removePriceLine(QO.entryLine); } catch {}
    QO.entryLine = null;
  }
  document.getElementById('chart')?.classList.remove('qo-line-hover');
}
function qoDrawLines(){
  qoClearLines();
  if (!QO.open) return;
  const bar = curBar();
  const entry = bar ? qoEntry(bar) : null;
  const research = trLocked() && TR.research?.mode === 'research';
  const drawn = _MSQO().drawPriceLines(candleSeries, LightweightCharts, {
    side: QO.side, entry, stops: QO.stops, stop: QO.stop,
    stopMethod: QO.stopMethod, stopPicked: QO.stopPicked, researchOnly: research,
  });
  QO.entryLine = drawn.entryLine;
  QO.lines = drawn.lines;
  window.setQuickOrderPriceFocus?.(entry, research ? QO.stops.bar : QO.stop, research ? [QO.stops.bar] : Object.values(QO.stops));
}
function qoHitStopLine(y, tol = 9){
  return _MSQO().hitStopLine(candleSeries, y, {
    stop: QO.stop, stops: QO.stops, stopMethod: QO.stopMethod, stopPicked: QO.stopPicked, tol,
  });
}
function qoSelectStopMethod(m){
  const spec = QO_STOP_SPEC[m];
  if (!spec) return false;
  if (QO.stops[m] == null){
    qoError(`${spec.label}止损在当前 K 线不可用`);
    return false;
  }
  QO.stopMethod = m;
  QO.stopPicked = true;
  QO.keys++;
  qoResetStop();
  qoRender();
  return true;
}
function qoSigOpts(){
  return { prefix: 'qo', selEntry: QO.sel.entry, autoEntry: QO.auto.entry, maLevels: QO.maLevels, autoMaLevels: QO.autoMaLevels };
}
function qoStopBtns(compact, entryPx){
  const entry = Number.isFinite(entryPx) && entryPx > 0 ? entryPx : (curBar() ? qoEntry(curBar()) : null);
  return _MSQO().renderStopBtns({
    prefix: 'qo', stops: QO.stops, stopMethod: QO.stopMethod, stopPicked: QO.stopPicked,
    entry, compact, fmtPrice: px => prNumber(px, 4),
  });
}
const qoRiskBtns = () => _MSQO().renderRiskBtns({ prefix: 'qo', riskPct: QO.riskPct, presets: QO_STOP_RISK_PRESETS() });
const qoFmtMarginCompact = v => _MS().fmtCompactMargin(v);
const qoCatRow = key => _MSQO().renderCatRow(key, qoSigOpts());
const qoCustomCatRows = () => _MSQO().renderCustomCatRows(qoSigOpts());
const qoMobileSignalsRow = () => _MSQO().renderMobileSignalsRow({ ...qoSigOpts(), side: QO.side });
const qoFmtPx = v => _MSQO().fmtPx(v);
const qoFmtMobRisk = (risk, eq) => _MSQO().fmtMobRiskHtml(risk, eq);

function qoRenderMobile(animateEnter, ctx){
  const { bar, research, practice, entry, margin, sized, lev, risk, eq, expBtns, sbg, counterSbg, riskPctAuto, tpls } = ctx;
  const sigLabels = [...QO.sel.entry].map(qoFmtEntry);
  const stopPxTxt = QO.stop != null ? qoFmtPx(QO.stop) : '未设';
  const stopPctShort = QO.stop != null && entry > 0 ? `${((QO.stop / entry - 1) * 100).toFixed(1)}%` : '—';
  const mobRiskTxt = _MSQO().fmtMobRiskHtml(risk, eq, { sized, margin });
  const moreOpen = !!QO.mobMore;
  QO.el.classList.add('qo-mobile');
  QO.el.classList.toggle('qo-mob-more-open', moreOpen);
  QO.el.classList.remove('qo-min');
  QO.el.innerHTML = _MSQO().renderMobileDock({
    prefix: 'qo', side: QO.side, moreOpen, sigLabels, requireSig: research, submitAct: 'buy',
    topBannerHtml: counterSbg ? `<div class="qo-sbg-warn qo-mob-warn">⚠ 逆 S 级${sbg.bias === 'bear' ? '看空' : '看多'}开${QO.side}，建议控仓</div>` : '',
    stopControlHtml: research ? '<span class="qo-mob-pill">本根止损</span>' : qoStopBtns(false, entry),
    riskBtnsHtml: qoRiskBtns(),
    riskPct: QO.riskPct,
    displayMargin: sized,
    stopPxTxt, stopPctShort, mobRiskTxt,
    mobSignalsHtml: qoMobileSignalsRow(),
    expBtnsHtml: expBtns,
    marginMin: 1, marginMax: typeof acctBal === 'function' ? Math.max(1, Math.floor(acctBal() * 100) / 100) : '',
    margin, lev,
    entryFieldHtml: practice
      ? `<div class="qo-mob-field"><span>开仓价</span><b class="qo-num">${prNumber(bar.close, 4)}</b></div>`
      : `<label class="qo-mob-field"><span>开仓价</span><input class="qo-inp qo-entry" type="number" step="any" value="${QO.entry ?? ''}" placeholder="${prNumber(bar.close, 4)}"></label>`,
    stop: QO.stop, stopStep: 'any', stopDisabled: research,
    mobToolsHtml: `
      <button type="button" class="btn qo-risk-btn${counterSbg ? ' warn' : ''}" data-qo-act="size-by-risk" data-qo-rp="${riskPctAuto}">🎯 损${riskPctAuto}%</button>
      <button type="button" class="btn qo-risk-btn" data-qo-act="to-logic-gate">🧭 开仓卡</button>
      <button type="button" class="btn qo-risk-btn" data-qo-act="manage-tags">🏷 管理标签</button>`,
    mobTemplatesHtml: tpls.length
      ? `<div class="qo-mob-subrow"><span class="qo-k">模板</span>${_MSQO().renderTemplatePills({ prefix: 'qo', tpls, presetId: QO.presetId, showKbd: false, showAddBtn: false, emptyText: '' })}</div>`
      : '',
    note: QO.note, noteMaxLen: 300,
    notePlaceholder: practice ? '备注 / 等待条件（点等待时必填）' : '开单备注（可选）',
    mobAuxActionsHtml: practice ? '<button type="button" class="btn qo-mob-aux" data-qo-act="wait">等待</button><button type="button" class="btn qo-mob-aux" data-qo-act="skip">放弃</button>' : '',
  });
  document.body.classList.add('qo-open');
  QO.el.hidden = false;
  QO.el.classList.remove('is-closing');
  QO.el.classList.add('is-open');
  qoDrawLines();
}
function qoRender(animateEnter = false){
  if (!QO.el) return;
  const bar = curBar();
  if (!QO.open || !bar){ document.body.classList.remove('qo-open'); QO.el.hidden = true; return; }
  const research = trLocked() && TR.research?.mode === 'research';
  const practice = qoPractice();
  const entry = qoEntry(bar);
  const margin = +document.getElementById('jCapital').value || 0;
  const lev = Math.max(0.01, +document.getElementById('jLeverage').value || 1);
  const eq = typeof acctEquity === 'function' ? acctEquity() : null;
  const capPct = Number(document.getElementById('jRiskCap')?.value || 0);
  const sized = QuickCore.capMargin(margin,lev,entry,QO.stop,eq,capPct);
  const risk = QuickCore.riskAt(entry, QO.stop, QO.side, sized, lev);
  const riskTxt = _MSQO().fmtRiskHtml(risk, eq, { sized, margin });
  const stopPct = QO.stop != null ? ((QO.stop / entry - 1) * 100).toFixed(2) + '%' : '—';
  const expBtns = _MSQO().renderExpectBtns({ attrName: 'data-qo-expect', expect: QO.expect });
  QO.el.classList.toggle('qo-is-long', QO.side !== '空');
  QO.el.classList.toggle('qo-is-short', QO.side === '空');
  const tpls = qoTemplates();
  const sbg = !trLocked() && typeof window.getCurrentSBg === 'function' ? window.getCurrentSBg() : null;
  const counterSbg = sbg && ((sbg.bias === 'bear' && QO.side === '多') || (sbg.bias === 'bull' && QO.side === '空'));
  const riskPctAuto = counterSbg ? 0.5 : 1.5;

  if (qoIsMobile()){
    qoRenderMobile(animateEnter, { bar, research, practice, entry, margin, sized, lev, risk, eq, riskTxt, stopPct, expBtns, sbg, counterSbg, riskPctAuto, tpls });
    return;
  }

  const sigLabels = [...QO.sel.entry].map(qoFmtEntry);
  const sizeRiskBtnHtml = `<button type="button" class="btn qo-risk-btn${counterSbg ? ' warn' : ''}" data-qo-act="size-by-risk" data-qo-rp="${riskPctAuto}" title="按账户净值 ${riskPctAuto}% 风险定杠杆">🎯 ${riskPctAuto}%</button>`;
  QO.el.classList.remove('qo-mobile', 'qo-mob-more-open');
  QO.el.classList.toggle('qo-min', QO.min);
  document.body.classList.add('qo-open');
  if (QO.min){
    QO.el.innerHTML = _MSQO().renderDesktopMinDock({
      prefix: 'qo', side: QO.side, sigLabels, requireSig: research, submitAct: 'buy', lev,
      topBannerHtml: counterSbg ? `<div class="qo-sbg-warn">⚠ 逆 S 级${sbg.bias === 'bear' ? '看空' : '看多'}开${QO.side}，建议减仓至 0.5% 风险</div>` : '',
      stopControlHtml: research ? '<span class="qo-mob-pill">本根止损</span>' : qoStopBtns(true, entry),
      riskBtnsHtml: qoRiskBtns(),
      riskPct: QO.riskPct,
      sizeRiskBtnHtml,
      entryTxt: qoFmtPx(entry),
      stopTxt: QO.stop != null ? qoFmtPx(QO.stop) : '—',
      stopPct,
      displayMargin: sized,
      marginTitle: `开仓保证金 ${Math.round(sized).toLocaleString('en-US')}U`,
      riskTxt,
      auxActionsHtml: practice ? '<button type="button" class="btn qo-btn" data-qo-act="wait" title="记为等待 (W)">等待</button><button type="button" class="btn qo-btn" data-qo-act="skip" title="记为放弃 (X)">放弃</button>' : '',
    });
    QO.el.hidden = false;
    QO.el.classList.remove('is-closing');
    QO.el.classList.add('is-open');
    qoDrawLines();
    return;
  }
  QO.el.innerHTML = _MSQO().renderDesktopFullDock({
    prefix: 'qo', side: QO.side, submitAct: 'buy', lev,
    topBannerHtml: counterSbg ? `<div class="qo-sbg-warn">⚠ 逆 S 级${sbg.bias === 'bear' ? '红框(看空)' : '绿框(看多)'}开${QO.side}：建议技术验证并减半至 <b>0.5%</b>（${qoEsc(sbg.headline || '大背景相反')}）</div>` : '',
    expBtnsHtml: expBtns,
    entryControlHtml: practice
      ? `<b class="qo-num">${prNumber(bar.close, 4)}</b>`
      : `<input class="qo-inp qo-entry" type="number" step="any" value="${QO.entry ?? ''}" placeholder="${prNumber(bar.close, 4)}" title="留空 = 当前收盘价">`,
    stop: QO.stop, stopStep: 'any', stopInputExtra: research ? 'disabled title="规则研究固定本根极值止损"' : '',
    stopPct, stopBtnsHtml: research ? '' : qoStopBtns(false, entry),
    margin, marginMin: 1, marginMax: typeof acctBal === 'function' ? Math.max(1, Math.floor(acctBal() * 100) / 100) : '',
    marginLabelTitle: '默认与当前可用保证金保持一致',
    riskBtnsHtml: qoRiskBtns(),
    riskPct: QO.riskPct,
    sizeRiskBtnHtml,
    topExtraControlsHtml: '<button type="button" class="btn qo-risk-btn" data-qo-act="to-logic-gate" title="带入 30 秒开仓卡">🧭 开仓卡</button>',
    riskTxt,
    signalRowsHtml: `
      <div class="qo-row"><span class="qo-k qo-lbl">均线${research ? '<b class="qo-req">≥1</b>' : ''}</span>${qoCatRow('ma')}
        <button type="button" class="qo-addtpl" data-qo-act="manage-tags" title="管理开平仓标签" style="margin-left:auto">管理标签</button></div>
      <div class="qo-row"><span class="qo-k qo-lbl">裸K</span>${qoCatRow('kline')}<span class="qo-gap"></span><span class="qo-k qo-lbl qo-lbl-sm">动能</span>${qoCatRow('mom')}</div>
      <div class="qo-row"><span class="qo-k qo-lbl">结构</span>${qoCatRow('struct')}</div>
      ${qoCustomCatRows()}`,
    templatesHtml: _MSQO().renderTemplatePills({ prefix: 'qo', tpls, presetId: QO.presetId, showKbd: true, showAddBtn: true, emptyText: '' }),
    note: QO.note, noteMaxLen: 300,
    notePlaceholder: practice ? '备注 / 等待条件' : '备注',
    bottomAuxActionsHtml: practice ? '<button type="button" class="btn qo-btn" data-qo-act="skip" title="记为放弃">放弃 <kbd>X</kbd></button><button type="button" class="btn qo-btn" data-qo-act="wait" title="记为等待">等待 <kbd>W</kbd></button>' : '',
  });
  QO.el.hidden = false;
  QO.el.classList.remove('is-closing');
  QO.el.classList.add('is-open');
  qoDrawLines();
}
function qoEntry(bar){
  if (qoPractice() || QO.entry == null) return bar.close;   // 练习一律按收盘
  return QO.entry;
}
function qoToggleMin(){
  QO.min = !QO.min; QO.keys++;
  try { localStorage.setItem(QO_MIN_KEY, QO.min ? '1' : '0'); } catch {}
  qoRender(false);
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}
function qoError(msg){
  const e = QO.el?.querySelector('.qo-err');
  if (e) e.textContent = msg || '';
  if (msg && QO.el) window.uiMotion?.shake?.(QO.el);
}
// ---- 采集元数据 ----
function qoMeta(){
  const tagSource = {};
  for (const g of ['ma120dir', 'pricepos']){
    const v = QO.sel.market[g]; if (!v) continue;
    tagSource[v] = QO.touchedMarket.has(g) ? (QO.auto.market[g] === v ? 'auto-confirmed' : 'manual') : 'auto';
  }
  const maLevels = {};
  for (const v of QO.sel.entry){
    const lbl = qoFmtEntry(v);
    const lv = qoMaLevelOf(v);
    if (lv) maLevels[v] = lv;
    const isAutoHit = QO.auto.entry.has(v) && (!lv || QO.autoMaLevels[v] === lv);
    tagSource[lbl] = isAutoHit ? 'auto-confirmed' : 'manual';
  }
  for (const v of QO.auto.entry){
    if (!QO.sel.entry.has(v)){
      const lbl = QuickCore.formatSignal(v, QO.autoMaLevels[v]);
      tagSource[lbl] = 'auto-rejected';
    }
  }
  return {
    version: QuickCore.VERSION, via: 'quick', presetId: QO.presetId, expect: QO.expect,
    tagSource, maLevels, autoMarket: { ...QO.auto.market },
    stopMethod: QO.stopMethod,
    stopPicked: QO.stopPicked,
    sizing: { mode: QO.riskPct != null ? 'stop-risk-pct' : 'margin-leverage', riskPct: QO.riskPct,
      margin: +document.getElementById('jCapital').value || null,
      leverage: +document.getElementById('jLeverage').value || null },
    decisionMs: Math.max(0, Date.now() - QO.barSeenAt), keystrokes: QO.keys,
  };
}
// 把快速条的选择同步到右侧表单: 开仓逻辑、ltSelected(练习存档 tags)都从表单读取
function qoSyncForm(){
  document.getElementById('jSide').value = QO.side;
  const expEl = document.getElementById('jExpect');
  if (expEl) expEl.value = QO.expect;
  document.querySelectorAll('#jLogicTags .logic-tag').forEach(b => {
    const { cat, group, val } = b.dataset;
    const on = cat === 'market' ? QO.sel.market[group] === val : QO.sel[cat]?.has(val);
    b.classList.toggle('active', !!on);
    if (cat === 'entry' && (group === 'ma' || b.dataset.level || b.querySelector('.lt-ma-lv'))){
      const lv = qoMaLevelOf(val);
      if (lv){
        b.dataset.level = lv;
        const lvEl = b.querySelector('.lt-ma-lv');
        if (lvEl) lvEl.textContent = lv;
      }
    }
  });
  if (typeof updateLtCounts === 'function') updateLtCounts();
}
function qoSignalSummary(){
  return [...QO.sel.entry].map(qoFmtEntry).join('、');
}
function qoSubmit(choice){
  if (!QO.open) return;
  QO.keys++;
  const bar = curBar();
  if (!bar || bar.time !== QO.barTime){ qoOpen(); return; }
  const note = (QO.el.querySelector('.qo-note')?.value ?? QO.note ?? '').trim();
  const meta = qoMeta();
  const entry = qoEntry(bar);
  if (choice === 'buy'){
    const research = trLocked() && TR.research?.mode === 'research';
    if (research && !QO.sel.entry.size) return qoError('规则研究模式下至少选 1 个入场信号');
    if (!(entry > 0)) return qoError('开仓价须大于 0');
    if (QO.stop == null || (QO.side === '空' ? QO.stop <= entry : QO.stop >= entry))
      return qoError('没有有效止损: 多单止损须低于开仓价, 空单须高于开仓价');
    const szNow = qoApplyLinkedRiskSizing({ notify: false });
    if (szNow && !szNow.valid) return qoError(szNow.error);
    const metaNow = qoMeta();
    qoSyncForm();
    const logic = combineEntryLogic(selectedLogicTags(), note) || '快速开单';
    const reason = note || qoSignalSummary() || '快速开单';
    const ok = openJournalPosition({
      side: QO.side, expect: QO.expect, entry, stop: QO.stop, logic, quick: metaNow, onError: qoError,
      allowNoSignal: !research,
      details: { reason, reasonTag: null, note: note || null, basis: 'quick_order', quick: metaNow, expect: QO.expect,
        invalid: '价格触及止损 ' + prNumber(QO.stop, 4) },
    });
    if (!ok) return;
  } else {
    if (!qoPractice()) return qoError('等待/放弃只在练习中记录');
    if (choice === 'wait' && !note){
      if (qoIsMobile() && !QO.mobMore){
        QO.mobMore = true;
        qoRender(false);
        QO.el.querySelector('.qo-note')?.focus();
      }
      return qoError('等待请在备注里写等待条件（例如: 收盘站上箱体上沿）');
    }
    qoSyncForm();
    const reason = choice === 'wait' ? (qoSignalSummary() ? qoSignalSummary() + ' · ' : '') + '等待: ' + note
      : (note || qoSignalSummary() || '放弃');
    prAddDecision(choice, { reason, note: note || null, condition: choice === 'wait' ? note : null, quick: meta },
      bar, QO.side, bar.close, QO.stop);
    prCheckpoint();
    flashBtn('snapshotBtn', choice === 'wait' ? '✓ 已记为等待' : '✓ 已记为放弃');
  }
  QO.note = ''; QO._manual = null;   // 已提交: 下次打开重新开始
  qoClose();
  if (typeof updateTrainerUI === 'function') updateTrainerUI();
}
function qoApplyTemplate(i){
  const t = qoTemplates()[i]; if (!t) return;
  const { entryIds: nextEntry, maLevels } = _MSQO().resolveTemplateSelection(t);
  for (const [id, lv] of Object.entries(maLevels)){
    QO.maLevels[id] = lv;
    QO.touchedMaLevels.add(id);
  }
  QO.sel.entry = new Set(nextEntry); QO.sel.pattern = new Set();
  QO._manual = { entry:new Set(nextEntry.filter(v => !QO.auto.entry.has(v))), pattern:new Set() };
  QO._rejected = { entry:new Set([...QO.auto.entry].filter(v => !QO.sel.entry.has(v))), pattern:new Set() };
  QO.presetId = t.id; QO.keys++;
  qoRender();
}
async function qoSaveTemplate(){
  if (!QO.sel.entry.size){ qoError('先选至少 1 个入场信号再存模板'); return; }
  const def = qoSignalSummary();
  const name = await window.uiDialog?.prompt({
    title: '保存开单模板',
    label: '模板名称',
    defaultValue: def.slice(0, 16),
    placeholder: '如：突破回踩 · MA20',
    confirmLabel: '保存模板',
  });
  if (!name || !name.trim()) return;
  const arr = qoTemplates();
  arr.push({ id: 'tpl-' + Date.now().toString(36), name: name.slice(0, 20), entry: [...QO.sel.entry].map(qoFmtEntry), pattern: [] });
  qoSaveTemplates(arr);
  QO.presetId = arr.at(-1).id;
  qoRender();
}
// ---- 事件 ----
function qoOnClick(e){
  const t = e.target;
  const side = t.closest('[data-qo-side]');
  if (side){
    const nextSide = side.dataset.qoSide;
    if (nextSide !== QO.side && (QO.stopMethod === 'chart' || QO.stopMethod === 'manual')){
      QO.stopMethod = 'bar';
      QO.stopPicked = false;
    }
    QO.side = nextSide; QO.keys++; qoRecalc(false); qoRender(); return;
  }
  const expBtn = t.closest('[data-qo-expect]');
  if (expBtn){
    QO.expect = expBtn.dataset.qoExpect;
    QO.keys++;
    try {
      const s = JSON.parse(localStorage.getItem(QO_SIZE_KEY) || '{}');
      localStorage.setItem(QO_SIZE_KEY, JSON.stringify({ ...s, expect: QO.expect }));
    } catch {}
    window.PracticeSync?.markPrefsDirty?.('sizing');
    qoRender(); return;
  }
  const stopB = t.closest('[data-qo-stop]');
  if (stopB){ qoSelectStopMethod(stopB.dataset.qoStop); return; }
  const srB = t.closest('[data-qo-stop-risk]');
  if (srB){
    const pct = Number(srB.dataset.qoStopRisk);
    if (Number.isFinite(pct) && pct > 0){
      QO.keys++;
      QO.riskPct = pct;
      qoSaveRiskPct(pct);
      qoApplyLinkedRiskSizing({ notify: true });
      qoRender(false);
    }
    return;
  }
  const maLvBtn = t.closest('[data-qo-malv]');
  if (maLvBtn){
    const id = maLvBtn.dataset.qoMalv;
    const cur = qoMaLevelOf(id);
    const next = QuickCore.nextMaLevel ? QuickCore.nextMaLevel(id, cur) : null;
    if (next){
      QO.maLevels[id] = next;
      QO.touchedMaLevels.add(id);
      QO.sel.entry.add(id);
      QO._rejected.entry.delete(id);
      if (!QO.auto.entry.has(id)) QO._manual.entry.add(id);
      QO.presetId = null;
      QO.keys++;
      qoRender();
    }
    return;
  }
  const chip = t.closest('[data-qo-cat]');
  if (chip){
    const { qoCat:cat, qoGroup:group, qoVal:val } = chip.dataset;
    QO.keys++;
    if (cat === 'market'){
      QO.touchedMarket.add(group);
      QO.sel.market[group] = QO.sel.market[group] === val ? null : val;
    } else {
      const s = QO.sel[cat];
      if (s.has(val)){ s.delete(val); QO._manual[cat].delete(val); if (QO.auto[cat].has(val)) QO._rejected[cat].add(val); }
      else { s.add(val); QO._rejected[cat].delete(val); if (!QO.auto[cat].has(val)) QO._manual[cat].add(val); }
      QO.presetId = null;
    }
    qoRender(); return;
  }
  const tpl = t.closest('[data-qo-tpl]');
  if (tpl){ qoApplyTemplate(+tpl.dataset.qoTpl); return; }
  const del = t.closest('[data-qo-tpl-del]');
  if (del){
    _MSQO().deleteTemplateWithUndo(+del.dataset.qoTplDel, {
      load: qoTemplates, save: qoSaveTemplates,
      getPresetId: () => QO.presetId, setPresetId: v => { QO.presetId = v; },
      isOpen: () => QO.open, onRender: () => qoRender(),
    });
    return;
  }
  const actBtn = t.closest('[data-qo-act]');
  const act = actBtn?.dataset.qoAct;
  if (act === 'close') qoClose();
  else if (act === 'toggle-min') qoToggleMin();
  else if (act === 'toggle-mob-more'){ QO.mobMore = !QO.mobMore; QO.keys++; qoRender(false); requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))); }
  else if (act === 'save-tpl') qoSaveTemplate();
  else if (act === 'manage-tags') window.TagStore?.openStudio?.({ tab: 'manage', phase: 'entry' });
  else if (act === 'size-by-risk'){
    const bar = curBar();
    const rp = Number(actBtn?.dataset.qoRp) || 1.5;
    if (!bar || !(QO.stop > 0)){ qoError('请先选择有效止损位再按风险定杠杆'); return; }
    QO.riskPct = rp;
    qoSaveRiskPct(rp);
    qoApplyLinkedRiskSizing({ notify: true });
    qoRender(false);
  } else if (act === 'to-logic-gate'){
    const bar = curBar();
    const entry = bar ? qoEntry(bar) : null;
    if (typeof window.openLogicStudio === 'function'){
      window.openLogicStudio('gate', {
        side: QO.side,
        horizon: QO.expect,
        entryPrice: entry,
        stopPrice: QO.stop,
        techEntry: qoSignalSummary(),
      });
    }
  } else if (act === 'buy' || act === 'wait' || act === 'skip') qoSubmit(act);
}
function qoSyncAutoLevLiveDom(sz){
  if (!sz?.valid || !QO.el) return;
  const levTxt = qoFmtLev(sz.leverage);
  QO.el.querySelectorAll('.qo-auto-lev b, .qo-live-lev').forEach(el => { el.textContent = levTxt; });
  const goBtn = QO.el.querySelector('.qo-go');
  if (goBtn){
    const isLong = QO.side !== '空';
    const kbd = goBtn.querySelector('kbd');
    goBtn.innerHTML = `确认${isLong ? '开多' : '开空'} · ${levTxt}${kbd ? ` ${kbd.outerHTML}` : ''}`;
  }
  const bar = typeof curBar === 'function' ? curBar() : null;
  const entry = bar ? qoEntry(bar) : QO.entry;
  const isMob = QO.el.classList.contains('qo-mobile');
  if (Number.isFinite(entry) && entry > 0){
    const pctEl = QO.el.querySelector('.qo-stop-pct');
    if (pctEl){
      pctEl.textContent = QO.stop != null
        ? ((QO.stop / entry - 1) * 100).toFixed(isMob ? 1 : 2) + '%'
        : '—';
    }
    const mobStopPx = QO.el.querySelector('.qo-mob-stop-px');
    if (mobStopPx) mobStopPx.textContent = QO.stop != null ? qoFmtPx(QO.stop) : '未设';
    const eq = typeof acctEquity === 'function' ? acctEquity() : null;
    const capPct = Number(document.getElementById('jRiskCap')?.value || 0);
    const sized = QuickCore.capMargin(sz.margin, sz.leverage, entry, QO.stop, eq, capPct);
    const risk = QuickCore.riskAt(entry, QO.stop, QO.side, sized, sz.leverage);
    const riskEl = QO.el.querySelector('.qo-risk');
    if (riskEl){
      riskEl.innerHTML = isMob
        ? (risk ? `亏 <b>${Math.round(risk.loss).toLocaleString('en-US')}U</b>${eq > 0 ? ` (${(risk.loss / eq * 100).toFixed(1)}%)` : ''}` : '无止损')
        : _MSQO().fmtRiskHtml(risk, eq, { sized, margin: sz.margin });
    }
    const mobMarginEl = QO.el.querySelector('.qo-mob-margin-val b');
    if (mobMarginEl) mobMarginEl.textContent = _MSQO().fmtCompactMargin(sized);
  }
}
function qoOnInput(e){
  const t = e.target;
  if (t.classList.contains('qo-note')){ QO.note = t.value; return; }
  if (t.classList.contains('qo-risk-inp')){
    const v = Number(t.value);
    if (Number.isFinite(v) && v >= 0.1 && v <= 100){
      QO.riskPct = v;
      qoSaveRiskPct(v);
      const sz = qoApplyLinkedRiskSizing();
      if (sz?.valid){
        const mInp = QO.el?.querySelector('.qo-margin');
        if (mInp) mInp.value = String(sz.margin);
        qoSyncAutoLevLiveDom(sz);
      }
      QO.el?.querySelectorAll('.qo-risk-pills button').forEach(b => {
        const on = Number(b.dataset.qoStopRisk) === v;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    }
    return;
  }
  if (t.classList.contains('qo-entry')){
    const v = +t.value;
    QO.entry = t.value.trim() && Number.isFinite(v) && v > 0 ? v : null;
    const bar = curBar();
    if (bar){
      QO.stops = QuickCore.stops(qoBars(), QO.side, qoEntry(bar));
      if (QO_STOP_SPEC[QO.stopMethod] && QO.stops[QO.stopMethod] != null) QO.stop = QO.stops[QO.stopMethod];
    }
    const sz = qoApplyLinkedRiskSizing();
    if (sz?.valid){
      const mInp = QO.el?.querySelector('.qo-margin');
      if (mInp) mInp.value = String(sz.margin);
      qoSyncAutoLevLiveDom(sz);
    }
    qoDrawLines();
    return;
  }
  if (t.classList.contains('qo-stop')){
    const v = +t.value;
    QO.stop = t.value.trim() && Number.isFinite(v) && v > 0 ? v : null;
    QO.stopMethod = 'manual';
    QO.stopPicked = QO.stop != null;
    const sz = qoApplyLinkedRiskSizing();
    if (sz?.valid){
      const mInp = QO.el?.querySelector('.qo-margin');
      if (mInp) mInp.value = String(sz.margin);
      qoSyncAutoLevLiveDom(sz);
    }
    qoDrawLines();
  } else if (t.classList.contains('qo-margin')){
    const v = Number(t.value);
    QO.targetMargin = (t.value.trim() && Number.isFinite(v) && v > 0) ? v : null;
    const sz = qoApplyLinkedRiskSizing();
    if (sz?.valid){
      qoSyncAutoLevLiveDom(sz);
    } else {
      const el = document.getElementById('jCapital');
      if (el){ el.value = t.value; el.dispatchEvent(new Event('change')); }
    }
  }
}
function qoOnChange(e){
  // 输入完成(失焦/回车)后再重算回退并重绘, 避免打字中途误切止损档位
  if (e.target.classList.contains('qo-entry')){ qoResetStop(); qoRender(); return; }
  if (e.target.matches('.qo-stop, .qo-risk-inp, .qo-margin')){
    qoApplyLinkedRiskSizing();
    qoRender();
    return;
  }
}
function qoTopModalOpen(){
  return !!(
    window.isSymPaletteOpen?.() ||
    window.isKbdModalOpen?.() ||
    window.isLogicStudioOpen?.() ||
    window.isTrainerConfigOpen?.() ||
    window.isTagStudioOpen?.() ||
    window.isPostTradeTagOpen?.() ||
    (window.isReviewAuditExpanded ? window.isReviewAuditExpanded() : window.isReviewAuditOpen?.()) ||
    window.isDrillEntryOpen?.() ||
    window.isTraderReplayOpen?.() ||
    window.isCryptoDrillOpen?.() ||
    window.isCoverageAtlasOpen?.() ||
    window.isReviewCalendarOpen?.() ||
    window.isEquityCurveModalOpen?.() ||
    window.MirrorDrawer?.isOpen?.() ||
    (document.getElementById('qbankStudioRoot') && !document.getElementById('qbankStudioRoot').hidden) ||
    document.getElementById('qbankModalBackdrop')
  );
}
function qoOnKey(e){
  if (!qoAvailable()) return;
  if (qoTopModalOpen()) return;
  if (typeof prDraft !== 'undefined' && prDraft) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = document.activeElement?.tagName;
  const inQo = QO.el && QO.el.contains(document.activeElement);
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  if (typing && !inQo) return;
  if (inQo && typing){
    if (e.key === 'Enter'){ e.preventDefault(); document.activeElement.blur(); qoSubmit('buy'); }
    else if (e.key === 'Escape'){ e.preventDefault(); document.activeElement.blur(); qoClose(); }
    return;
  }
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === 'b' || k === 's'){ e.preventDefault(); qoOpen(k === 'b' ? '多' : '空'); return; }
  if (!QO.open) return;
  // 下单条打开时独占这些按键(避免和标注模式的 1/2/3 等快捷键同时触发)
  const own = ['Enter', 'Escape', 'h', 'w', 'x', 'l', 'p', 'a'].includes(k) || /^[1-9]$/.test(k);
  if (own) e.stopImmediatePropagation();
  if (k === 'h'){ e.preventDefault(); qoToggleMin(); return; }
  if (k === 'Enter'){ e.preventDefault(); qoSubmit('buy'); }
  else if (k === 'Escape'){ qoClose(); }
  else if (k === 'w' && qoPractice()){ e.preventDefault(); if (QO.min && !(QO.note || '').trim()){ QO.min = false; qoRender(); } const n = QO.el.querySelector('.qo-note'); if (n && !n.value.trim()){ n.focus(); qoError('写下等待条件后再按 W 或点「等待」'); n.dataset.pending = 'wait'; } else qoSubmit('wait'); }
  else if (k === 'x' && qoPractice()){ e.preventDefault(); qoSubmit('skip'); }
  else if (k === 'l' || k === 'p' || k === 'a'){
    if (TR.research?.mode === 'research') return;
    e.preventDefault(); qoSelectStopMethod({ l:'bar', p:'swing', a:'atr' }[k]);
  } else if (/^[1-9]$/.test(k)){ e.preventDefault(); qoApplyTemplate(+k - 1); }
}
// 市场环境: 右侧表单开仓时若没选, 自动补上(记录哪些是自动补的)
function qoAutoFillMarket(){
  const filled = [];
  if (typeof QuickCore === 'undefined') return filled;
  const m = QuickCore.market(qoBars());
  for (const g of ['ma120dir', 'pricepos']){
    if (ltSelected('market', g).length || !m[g]) continue;
    const b = document.querySelector(`#jLogicTags .logic-tag[data-group="${g}"][data-val="${m[g]}"]`);
    if (b){ b.classList.add('active'); filled.push(m[g]); }
  }
  if (filled.length && typeof updateLtCounts === 'function') updateLtCounts();
  return filled;
}
function setupQuickOrder(){
  // 杠杆/预期记住上次值；开仓本金始终与当前可用保证金保持一致
  try {
    const s = JSON.parse(localStorage.getItem(QO_SIZE_KEY) || '{}');
    if (s.leverage >= 1) document.getElementById('jLeverage').value = s.leverage;
    if (QO_EXPECTS.includes(s.expect)){ QO.expect = s.expect; const e = document.getElementById('jExpect'); if (e) e.value = s.expect; }
  } catch {}
  if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
  window.syncQuickOrderPrefs = v => { if (v && QO_EXPECTS.includes(v.expect)) QO.expect = v.expect; };
  const saveSize = () => {
    try {
      const prev = localStorage.getItem(QO_SIZE_KEY);
      const next = JSON.stringify({ leverage:+document.getElementById('jLeverage').value || null, expect: QO.expect });
      localStorage.setItem(QO_SIZE_KEY, next);
      if (prev !== next) window.PracticeSync?.markPrefsDirty?.('sizing');
    } catch {}
  };
  document.getElementById('jRiskCap')?.addEventListener('change', () => qoRender(false));
  ['jCapital', 'jLeverage'].forEach(id => document.getElementById(id)?.addEventListener('change', saveSize));

  const pane = document.querySelector('.chart-pane') || document.querySelector('.chart-box');
  QO.el = document.createElement('section');
  QO.el.id = 'quickOrder'; QO.el.className = 'qo'; QO.el.hidden = true;
  QO.el.setAttribute('aria-label', '快速下单');
  pane.appendChild(QO.el);
  QO.el.addEventListener('click', qoOnClick);
  QO.el.addEventListener('input', qoOnInput);
  QO.el.addEventListener('change', qoOnChange);
  // 移动端顶栏把手下滑手势：展开更多时先收起为精简栏，精简栏下滑直接取消开仓
  _MSQO().bindSwipeDown(QO.el, {
    dragSelector: '[data-qo-drag]',
    isEnabled: () => qoIsMobile(),
    isMoreOpen: () => QO.mobMore,
    onCollapseMore: () => { QO.mobMore = false; qoRender(false); },
    onClose: () => qoClose(),
  });
  const mqMob = window.matchMedia?.('(max-width: 768px)');
  const onMobMq = () => { if (QO.open) qoRender(false); };
  if (mqMob?.addEventListener) mqMob.addEventListener('change', onMobMq);
  else if (mqMob?.addListener) mqMob.addListener(onMobMq);
  QO.el.addEventListener('keydown', e => {
    if (e.target.classList?.contains('qo-note') && e.key === 'Enter' && e.target.dataset.pending === 'wait'){
      e.preventDefault(); e.stopPropagation(); delete e.target.dataset.pending; e.target.blur(); qoSubmit('wait');
    }
  }, true);
  try {
    const savedMin = localStorage.getItem(QO_MIN_KEY);
    QO.min = savedMin === null ? true : savedMin === '1';
  } catch { QO.min = true; }
  window.addEventListener('keydown', qoOnKey);
  document.getElementById('trainerQuick')?.addEventListener('click', () => QO.open ? qoClose() : qoOpen());
  document.getElementById('quickOpenLong')?.addEventListener('click', () => qoOpen('多'));
  document.getElementById('quickOpenShort')?.addEventListener('click', () => qoOpen('空'));
  // 旧版开仓表单: 默认隐藏(与快速下单条重复), 需要时可临时展开
  const LEGACY_KEY = 'chanlun.journal.legacyForm.v1';
  const setLegacy = on => {
    document.body.classList.toggle('legacy-form', on);
    const b = document.getElementById('jLegacyToggle');
    if (b) b.textContent = on ? '收起旧版表单' : '旧版开仓表单';
    try { localStorage.setItem(LEGACY_KEY, on ? '1' : '0'); } catch {}
  };
  let legacyOn = false; try { legacyOn = localStorage.getItem(LEGACY_KEY) === '1'; } catch {}
  setLegacy(legacyOn);
  document.getElementById('jLegacyToggle')?.addEventListener('click', () => setLegacy(!document.body.classList.contains('legacy-form')));

  // ---- 图上直接拖拽止损线（开仓预览态，鼠标 + 触屏，松手即更新止损与风险） ----
  let _qoDragSuppressClickUntil = 0;
  const chartEl = document.getElementById('chart');
  if (chartEl){
    let badgeEl = null;
    const ensureDragBadge = () => {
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
    const isDrawActive = () => {
      const tool = document.querySelector('#drawToggle button.active')?.dataset.tool;
      return !!(tool && tool !== 'none');
    };
    _MSQO().bindStopLineDrag(chartEl, chart, candleSeries, {
      dragClass: 'stop-dragging',
      canDrag: () => QO.open && TR.research?.mode !== 'research' && !isDrawActive(),
      hitTest: (localY, tol) => qoHitStopLine(localY, tol),
      getContext: () => {
        const bar = curBar();
        return { side: QO.side, entry: bar ? qoEntry(bar) : null, stop: QO.stop, stops: QO.stops };
      },
      findLiveLine: hit => QO.lines.find(l => l.key === hit)?.line || null,
      onCreateLiveLine: (price, line) => {
        QO.lines.push({ key: 'chart', price, color: QO_CUSTOM_STOP_COLOR, lineStyle: 0, lineWidth: 2, line });
      },
      getBadge: ensureDragBadge,
      styleBadge: b => { b.classList.toggle('is-dn', true); b.classList.remove('is-up'); },
      formatBadge: ({ price, entry, valid, pct, side }) => {
        if (!valid) return `⚠ 止损须在${side === '空' ? '上方' : '下方'}`;
        if (QO.riskPct != null && _MS()?.calcStopRiskSizing){
          const eq = typeof acctEquity === 'function' ? acctEquity() : 0;
          const bal = typeof acctBal === 'function' ? acctBal() : eq;
          const sz = _MS().calcStopRiskSizing({
            equity: eq, availMargin: bal, targetMargin: QO.targetMargin, riskPct: QO.riskPct,
            entry, stop: price, side,
            maxLeverage: Infinity, minMargin: 1, marginDecimals: 0,
          });
          return sz.valid
            ? `↕ 止损 ${qoFmtPx(price)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% · 仓 ${qoFmtMarginCompact(sz.margin)} · ${qoFmtLev(sz.leverage)} · 亏 ${Math.round(sz.actualLossU)}U)`
            : `↕ 止损 ${qoFmtPx(price)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
        }
        const margin = +document.getElementById('jCapital').value || 0;
        const lev = Math.max(0.01, +document.getElementById('jLeverage').value || 1);
        const capPct = Number(document.getElementById('jRiskCap')?.value || 0);
        const sized = capPct ? QuickCore.capMargin(margin, lev, entry, price, acctEquity(), capPct) : margin;
        const risk = QuickCore.riskAt(entry, price, side, sized, lev);
        return `↕ 止损 ${qoFmtPx(price)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%${risk != null ? ` · 亏 ${risk.toFixed(0)}U` : ''})`;
      },
      setSuppressUntil: ts => { _qoDragSuppressClickUntil = ts; },
      onTap: hit => { if (QO_STOP_SPEC[hit]) qoSelectStopMethod(hit); },
      onDragStart: () => {
        QO._dragBackup = { stop: QO.stop, stopMethod: QO.stopMethod, stopPicked: QO.stopPicked };
      },
      onInvalidDrop: ({ entry }) => {
        if (QO._dragBackup) {
          QO.stop = QO._dragBackup.stop;
          QO.stopMethod = QO._dragBackup.stopMethod;
          QO.stopPicked = QO._dragBackup.stopPicked;
          QO._dragBackup = null;
        }
        qoError(`止损须在开仓价不利方向: 多单拖至 ${qoFmtPx(entry)} 下方, 空单拖至上方`);
        qoDrawLines();
        qoRender(false);
      },
      onDragMove: ({ price, valid }) => {
        if (!valid) return;
        QO.stop = price; QO.stopMethod = 'chart'; QO.stopPicked = true;
        const stopInp = QO.el?.querySelector('.qo-stop');
        if (stopInp) stopInp.value = String(price);
        const sz = qoApplyLinkedRiskSizing();
        if (sz?.valid) {
          const mInp = QO.el?.querySelector('.qo-margin');
          if (mInp) mInp.value = String(sz.margin);
          qoSyncAutoLevLiveDom(sz);
        }
      },
      onCancel: () => {
        if (QO._dragBackup) {
          QO.stop = QO._dragBackup.stop;
          QO.stopMethod = QO._dragBackup.stopMethod;
          QO.stopPicked = QO._dragBackup.stopPicked;
          QO._dragBackup = null;
        }
        qoApplyLinkedRiskSizing();
        qoDrawLines();
        qoRender(false);
      },
      onCommit: price => {
        QO._dragBackup = null;
        QO.stop = price; QO.stopMethod = 'chart'; QO.stopPicked = true; QO.keys++;
        qoApplyLinkedRiskSizing();
        qoRender(false);
      },
    });
  }

  // 图上点价位设止损(优先吸附三条候选虚线; 画线工具未启用时; 兼容 500ms 内快速连点被路由到 dblclick)
  const onChartClick = param => {
    if (Date.now() < _qoDragSuppressClickUntil) return;
    if (!QO.open || !param.point) return;
    if (TR.research?.mode === 'research') return;
    const tool = document.querySelector('#drawToggle button.active')?.dataset.tool;
    if (tool && tool !== 'none') return;
    const hit = qoHitStopLine(param.point.y);
    if (hit && QO_STOP_SPEC[hit]){
      qoSelectStopMethod(hit);
      return;
    }
    const price = candleSeries.coordinateToPrice(param.point.y);
    const bar = curBar();
    if (!Number.isFinite(price) || price <= 0 || !bar) return;
    const entry = qoEntry(bar);
    if (QO.side === '空' ? price <= entry : price >= entry){
      qoError(`止损须在开仓价不利方向: 多单点在 ${prNumber(entry, 4)} 下方, 空单点在上方`);
      return;
    }
    QO.stop = +price.toPrecision(8); QO.stopMethod = 'chart'; QO.stopPicked = true; QO.keys++;
    qoApplyLinkedRiskSizing();
    qoRender();
  };
  chart.subscribeClick(onChartClick);
  chart.subscribeDblClick(onChartClick);
  chart.subscribeCrosshairMove(param => {
    const chartEl = document.getElementById('chart');
    if (!chartEl) return;
    if (!QO.open || !param.point || TR.research?.mode === 'research'){
      chartEl.classList.remove('qo-line-hover');
      return;
    }
    const tool = document.querySelector('#drawToggle button.active')?.dataset.tool;
    if (tool && tool !== 'none'){
      chartEl.classList.remove('qo-line-hover');
      return;
    }
    chartEl.classList.toggle('qo-line-hover', qoHitStopLine(param.point.y) != null);
  });
  let _qoIdleTick = 0;
  setInterval(() => {
    if (document.hidden || document.body.classList.contains('is-home')) return;
    if (!QO.open && (++_qoIdleTick % 5) !== 0) return;
    qoSyncBar();
  }, 200);
}
function qoSyncBar(){
  if (document.hidden) return;
  const avail = qoAvailable();
  for (const id of ['quickOpenLong', 'quickOpenShort']){
    const b = document.getElementById(id);
    if (b && b.disabled === avail) b.disabled = !avail;
  }
  if (!avail){ if (QO.open) qoClose(); QO.lastBar = null; return; }
  const bar = curBar(); const t = bar?.time ?? null;
  if (t !== QO.lastBar){
    QO.lastBar = t; QO.barSeenAt = Date.now();
    if (QO.open){
      QO.barTime = t; QO.entry = null; qoRecalc(false); qoRender();
    }
  }
}
