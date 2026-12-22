// js/06-quick-order.js — 「快速下单条」(复盘与练习共用, 取代右侧旧开仓表单)
//  B/S 打开(做多/做空) → 自动判定市场环境、预选入场信号、默认本根极值止损 → Enter 开仓。
//  · 保证金/杠杆沿用右侧表单(双向同步并记住上次值), 随时可改;
//  · 至少 1 个入场信号才能开仓; 理由是可选补充;
//  · W 记为「等待」(需写等待条件), X 记为「放弃」;
//  · 数字 1-9 套用下单模板; L/P/A 切换止损(本根/波段/ATR), 或直接在图上点价位;
//  · 每一单记录 quick 元数据: 标签来源(自动/确认/推翻/手动)、模板、止损方式、用时、操作次数。
// 原右侧开仓表单与「记录判断」弹窗全部保留, 快速下单条只是一个更快的入口。
const QO_TPL_KEY = 'chanlun.quick.templates.v1';
const QO_SIZE_KEY = 'chanlun.journal.sizing.v1';
const QO_MIN_KEY = 'chanlun.quick.min.v1';
const QO_STOP_LABEL = { bar:'本根极值', swing:'前波段', atr:'1.5×ATR', chart:'图上点选', manual:'手动' };
const QO_STOP_SPEC = {
  bar:   { key:'L', label:'本根极值', short:'本根', color:'#f59e0b' }, // 琥珀橙
  swing: { key:'P', label:'前波段',   short:'波段', color:'#0ea5e9' }, // 天青蓝
  atr:   { key:'A', label:'1.5×ATR',  short:'ATR',  color:'#a855f7' }, // 紫罗兰
};
const QO_STOP_ORDER = ['bar', 'swing', 'atr'];
const QO_CUSTOM_STOP_COLOR = '#f23645';
const QO_EXPECTS = ['短线', '中线', '长线'];
const QO_EXP_CLS = { '短线': 'exp-short', '中线': 'exp-mid', '长线': 'exp-long' };
const QO_LEV_PRESETS = [1, 3, 5, 10];
const QO_STOP_RISK_PRESETS = () => window.MarketShared?.STOP_RISK_PRESETS || [10, 20, 25];
const QO = {
  open:false, side:'多', expect:'中线', barTime:null, stop:null, stopMethod:'bar', stopPicked:false,
  stops:{ bar:null, swing:null, atr:null }, presetId:null,
  auto:{ market:{}, entry:new Set(), pattern:new Set() },
  sel:{ market:{}, entry:new Set(), pattern:new Set() },
  maLevels:{}, autoMaLevels:{}, touchedMaLevels:new Set(),
  touchedMarket:new Set(), keys:0, barSeenAt:Date.now(), lastBar:null, lines:[], entryLine:null, el:null,
  min:true, entry:null, mobMore:false,   // min=桌面极简停靠模式(默认开启); entry=自定开仓价; mobMore=移动端展开更多参数
  riskPct:null, riskBaseLev:null,        // 选中的账户净值止损联动档位 (10 / 20 / 25) 及用户基准杠杆
};
const qoIsMobile = () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 768px)')?.matches;
const qoIsOpen = () => QO.open;
// 快速下单可用: 复盘中, 或练习进行中(揭示答案后不可再下单)
const qoAvailable = () => typeof inReplay === 'function' && inReplay() && !(TR.active && TR.revealed);
const qoPractice = () => trLocked() && !!TR.research;
const qoEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const qoTemplates = () => { try { return JSON.parse(localStorage.getItem(QO_TPL_KEY)) || []; } catch { return []; } };
const qoSaveTemplates = arr => { try { localStorage.setItem(QO_TPL_KEY, JSON.stringify(arr.slice(0, 9))); } catch {} window.PracticeSync?.markPrefsDirty?.('templates'); };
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
function qoEntryCatalog(){
  return (window.TagStore && typeof window.TagStore.getEntryCatalog === 'function')
    ? window.TagStore.getEntryCatalog()
    : (QuickCore.SIGNAL_CATALOG || []);
}
function qoMaLevelOf(id){
  const item = window.TagStore?.findItem?.('entry', id);
  const meta = item || QuickCore.SIGNAL_META?.[id];
  if (!meta || !meta.maLevels) return null;
  return QO.maLevels[id] || QO.autoMaLevels[id] || meta.defaultLevel || meta.maLevels[0];
}
function qoFmtEntry(id){
  const lv = qoMaLevelOf(id);
  if (window.TagStore && typeof window.TagStore.formatEntry === 'function') {
    return window.TagStore.formatEntry(id, lv);
  }
  return lv ? QuickCore.formatSignal(id, lv) : id;
}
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
  if (QO.riskPct == null) return null;
  const MS = window.MarketShared;
  if (!MS?.calcStopRiskSizing) return null;
  const bar = curBar();
  const entry = bar ? qoEntry(bar) : null;
  const eq = typeof acctEquity === 'function' ? acctEquity() : 0;
  const bal = typeof acctBal === 'function' ? acctBal() : eq;
  const capEl = document.getElementById('jCapital');
  const levEl = document.getElementById('jLeverage');
  const curLev = QO.riskBaseLev ?? (Number(levEl?.value) || 1);
  const sz = MS.calcStopRiskSizing({
    equity: eq, availMargin: bal, riskPct: QO.riskPct,
    entry, stop: QO.stop, side: QO.side,
    currentLeverage: curLev, maxLeverage: 125, minMargin: 1, marginDecimals: 0,
  });
  if (!sz.valid){
    if (notify) qoError(sz.error);
    return sz;
  }
  let extra = '';
  const riskCapEl = document.getElementById('jRiskCap');
  if (riskCapEl && Number(riskCapEl.value) > 0 && Number(riskCapEl.value) < QO.riskPct){
    riskCapEl.value = '0';
    extra = '已切为手动首仓上限';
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
  if (QO.riskPct != null) qoApplyLinkedRiskSizing();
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
    // 开仓本金默认始终与当前可用保证金一致
    if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
  } else {
    // 同一根重开时保留手填金额，但若超出当前可用保证金或无效则自动对齐
    const capEl = document.getElementById('jCapital');
    if (capEl && typeof acctBal === 'function'){
      const avail = Math.max(0, Math.floor(acctBal() * 100) / 100);
      const curVal = +capEl.value;
      if (!Number.isFinite(curVal) || curVal <= 0 || curVal > avail){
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
  const SOLID = LightweightCharts.LineStyle.Solid;
  const DASHED = LightweightCharts.LineStyle.Dashed;
  const DOTTED = LightweightCharts.LineStyle.Dotted;
  const research = trLocked() && TR.research?.mode === 'research';
  if (Number.isFinite(entry) && entry > 0){
    try {
      QO.entryLine = candleSeries.createPriceLine({
        price: entry,
        color: QO.side === '空' ? '#ef4452' : '#0d9f86',
        lineWidth: 1,
        lineStyle: DOTTED,
        axisLabelVisible: true,
        title: QO.side === '空' ? '开空参考' : '开多参考',
      });
    } catch {}
  }
  const addLine = (key, price, color, lineStyle, lineWidth, title) => {
    try {
      const line = candleSeries.createPriceLine({
        price, color, lineWidth, lineStyle, axisLabelVisible: true, title,
      });
      QO.lines.push({ key, price, color, lineStyle, lineWidth, line });
    } catch {}
  };
  if (research){
    if (QO.stops.bar != null) addLine('bar', QO.stops.bar, QO_STOP_SPEC.bar.color, SOLID, 2, '✓ 止损·本根');
    window.setQuickOrderPriceFocus?.(entry, QO.stops.bar, [QO.stops.bar]);
    return;
  }
  // 先画所有未选中的候选虚线, 再画选中的实线(两档重合时实线压在最上层)
  for (const m of QO_STOP_ORDER){
    const price = QO.stops[m];
    if (price == null) continue;
    if (QO.stopPicked && QO.stopMethod === m) continue;
    const spec = QO_STOP_SPEC[m];
    addLine(m, price, spec.color, DASHED, 1, `${spec.short}(${spec.key})`);
  }
  if (QO.stopPicked && QO_STOP_SPEC[QO.stopMethod] && QO.stops[QO.stopMethod] != null){
    const spec = QO_STOP_SPEC[QO.stopMethod];
    addLine(QO.stopMethod, QO.stops[QO.stopMethod], spec.color, SOLID, 2, `↕ 止损·${spec.short}`);
  } else if (QO.stopPicked && (QO.stopMethod === 'chart' || QO.stopMethod === 'manual') && QO.stop != null){
    addLine(QO.stopMethod, QO.stop, QO_CUSTOM_STOP_COLOR, SOLID, 2, `↕ 止损·${QO.stopMethod === 'chart' ? '拖拽/点选' : '手动'}`);
  }
  window.setQuickOrderPriceFocus?.(entry, QO.stop, Object.values(QO.stops));
}
function qoHitStopLine(y, tol = 9){
  if (!Number.isFinite(y)) return null;
  let best = null, bestD = tol + 0.0001;
  // 优先检测当前已选止损线（含 chart/manual 自定义止损）
  if (QO.stop != null){
    const py = candleSeries.priceToCoordinate(QO.stop);
    if (py != null){
      const d = Math.abs(py - y);
      if (d <= tol && d < bestD){
        bestD = d;
        best = QO.stopPicked ? QO.stopMethod : 'bar';
      }
    }
  }
  for (const m of QO_STOP_ORDER){
    const px = QO.stops[m];
    if (px == null) continue;
    const py = candleSeries.priceToCoordinate(px);
    if (py == null) continue;
    const d = Math.abs(py - y);
    if (d <= tol && d < bestD){ bestD = d; best = m; }
  }
  return best;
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
function qoStopBtns(compact, entryPx){
  const entry = Number.isFinite(entryPx) && entryPx > 0 ? entryPx : (curBar() ? qoEntry(curBar()) : null);
  return `<div class="seg qo-stopm${compact ? ' qo-stopm-min' : ''}">` + QO_STOP_ORDER.map(m => {
    const spec = QO_STOP_SPEC[m];
    const px = QO.stops[m];
    const avail = px != null;
    const on = QO.stopPicked && QO.stopMethod === m;
    const pct = (avail && entry > 0) ? ((px / entry - 1) * 100) : null;
    const pctTxt = pct != null ? `<em class="qo-spct">${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%</em>` : '';
    const title = avail ? `${spec.label} (${prNumber(px, 4)}) · 快捷键 ${spec.key} · 可直接在图上拖动止损线` : `${spec.label}在当前 K 线不可用`;
    const lbl = compact
      ? `${spec.short}${pctTxt}<kbd>${spec.key}</kbd>`
      : `${spec.short}${pctTxt} <kbd>${spec.key}</kbd>`;
    return `<button type="button" data-qo-stop="${m}" style="--stop-col:${spec.color}" class="${on ? 'active' : ''}" ${avail ? '' : 'disabled'} title="${title}"><i class="qo-sdot"></i>${lbl}</button>`;
  }).join('') + '</div>';
}
function qoLevBtns(lev){
  return `<div class="seg qo-lev-pills" aria-label="快捷杠杆">` +
    QO_LEV_PRESETS.map(v => `<button type="button" data-qo-lev="${v}" class="${Math.round(lev) === v ? 'active' : ''}">${v}x</button>`).join('') +
    `</div>`;
}
function qoRiskBtns(){
  const presets = QO_STOP_RISK_PRESETS();
  return `<div class="seg qo-risk-pills" role="group" aria-label="按账户净值止损比例反算开仓保证金" title="选中后按账户净值止损比例反算开仓保证金（拖止损线/切三档/换杠杆实时联动；再点或手改本金退出）">` +
    presets.map((p, idx) => {
      const on = QO.riskPct === p;
      return `<button type="button" data-qo-stop-risk="${p}" class="${on ? 'active' : ''}" aria-pressed="${on}">${idx === 0 ? `损${p}%` : `${p}%`}</button>`;
    }).join('') + `</div>`;
}
function qoFmtMarginCompact(v){
  return window.MarketShared?.fmtCompactMargin ? window.MarketShared.fmtCompactMargin(v) : `${Math.round(Number(v) || 0)}U`;
}
// ---- 渲染 ----
function qoChip(cat, val, group, shortLabel){
  const on = cat === 'market' ? QO.sel.market[group] === val : QO.sel[cat].has(val);
  const auto = cat === 'market' ? QO.auto.market[group] === val : QO.auto[cat].has(val);
  return `<button type="button" class="qo-chip${on ? ' on' : ''}${auto ? ' auto' : ''}" data-qo-cat="${cat}" data-qo-group="${group}" data-qo-val="${qoEsc(val)}"
    title="${auto ? '系统自动判定/预选' : ''}">${qoEsc(shortLabel || val)}</button>`;
}
function qoMaChip(it){
  const on = QO.sel.entry.has(it.id);
  const auto = QO.auto.entry.has(it.id);
  const lv = qoMaLevelOf(it.id);
  const lvAuto = auto && QO.autoMaLevels[it.id] === lv;
  return `<span class="qo-ma-wrap${on ? ' on' : ''}${auto ? ' auto' : ''}">` +
    `<button type="button" class="qo-chip qo-ma-btn${on ? ' on' : ''}${auto ? ' auto' : ''}" data-qo-cat="entry" data-qo-group="ma" data-qo-val="${qoEsc(it.id)}" title="${auto ? '系统自动识别 ' + qoEsc(lv) : '点击选择 ' + qoEsc(it.id)}">${qoEsc(it.short)}</button>` +
    `<button type="button" class="qo-ma-lv${lvAuto ? ' is-auto' : ''}" data-qo-malv="${qoEsc(it.id)}" title="点击切换均线级别 (${it.maLevels.join(' / ')})">${qoEsc(lv)}</button>` +
    `</span>`;
}
function qoCatRow(key){
  const cat = qoEntryCatalog().find(c => c.key === key);
  if (!cat) return '';
  return cat.items.map(it => it.maLevels ? qoMaChip(it) : qoChip('entry', it.id, key, it.short || it.label)).join('');
}
function qoCustomCatRows(){
  const coreKeys = new Set(['ma', 'kline', 'struct', 'mom']);
  return qoEntryCatalog()
    .filter(c => !coreKeys.has(c.key) && c.items && c.items.length)
    .map(c => `<div class="qo-row"><span class="qo-k qo-lbl">${qoEsc(c.label)}</span>${c.items.map(it => it.maLevels ? qoMaChip(it) : qoChip('entry', it.id, c.key, it.short || it.label)).join('')}</div>`)
    .join('');
}
function qoMobileSignalsRow(){
  const cats = qoEntryCatalog();
  const all = [];
  for (const c of cats){
    for (const it of c.items) all.push({ catKey: c.key, it });
  }
  const rank = ({ it }) => {
    if (QO.sel.entry.has(it.id)) return 0;
    if (QO.auto.entry.has(it.id)) return 1;
    if (QO.side === '多' && it.id === '大阳线') return 2;
    if (QO.side === '空' && it.id === '大阴线') return 2;
    if (QO.side === '多' && it.id === '大阴线') return 9;
    if (QO.side === '空' && it.id === '大阳线') return 9;
    if (!it.builtin) return 3;
    if (it.id === '均线突破' || it.id === '均线回踩' || it.id === 'Pinbar' || it.id === '吞没') return 4;
    return 5;
  };
  all.sort((a, b) => rank(a) - rank(b));
  return all.map(({ catKey, it }) => (it.maLevels ? qoMaChip(it) : qoChip('entry', it.id, catKey, it.short || it.label))).join('');
}
function qoFmtPx(v){
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const d = Math.abs(n) >= 1000 ? 1 : Math.abs(n) >= 1 ? 2 : Math.abs(n) >= 0.01 ? 4 : 8;
  return n.toLocaleString('en-US', { maximumFractionDigits: d });
}
function qoFmtMobRisk(risk, eq){
  if (risk == null) return '<span class="qo-warn">无止损</span>';
  const abs = Math.abs(risk);
  const amt = abs >= 10000 ? `${(abs / 1000).toFixed(1)}k` : `${Math.round(abs)}U`;
  const pct = eq > 0 ? `(${Math.round(abs / eq * 100)}%)` : '';
  return `亏 <b class="qo-neg">${amt}</b>${pct}`;
}
function qoRenderMobile(animateEnter, ctx){
  const { bar, research, practice, entry, margin, sized, lev, risk, eq, expBtns, sbg, counterSbg, riskPctAuto, tpls } = ctx;
  const sigCount = QO.sel.entry.size;
  const sigList = [...QO.sel.entry].map(qoFmtEntry);
  const stopPxTxt = QO.stop != null ? qoFmtPx(QO.stop) : '未设';
  const stopPctShort = QO.stop != null && entry > 0 ? `${((QO.stop / entry - 1) * 100).toFixed(1)}%` : '—';
  const mobRiskTxt = (sized < margin ? '缩至 '+sized+'U · ' : '') + qoFmtMobRisk(risk, eq);
  const moreOpen = !!QO.mobMore;
  QO.el.classList.add('qo-mobile');
  QO.el.classList.toggle('qo-mob-more-open', moreOpen);
  QO.el.classList.remove('qo-min');
  QO.el.innerHTML = `
    <div class="qo-mob-handle" data-qo-drag aria-label="下滑取消开仓" title="下滑收起或取消"><span></span></div>
    ${counterSbg ? `<div class="qo-sbg-warn qo-mob-warn">⚠ 逆 S 级${sbg.bias === 'bear' ? '看空' : '看多'}开${QO.side}，建议控仓</div>` : ''}
    <div class="qo-mob-head">
      <div class="seg qo-side">
        <button type="button" data-qo-side="多" class="${QO.side === '多' ? 'active long' : ''}">做多</button>
        <button type="button" data-qo-side="空" class="${QO.side === '空' ? 'active short' : ''}">做空</button>
      </div>
      ${research ? '<span class="qo-mob-pill">本根止损</span>' : qoStopBtns(false, entry)}
      <button type="button" class="btn qo-mob-more-btn${moreOpen ? ' active' : ''}" data-qo-act="toggle-mob-more" aria-expanded="${moreOpen}">${moreOpen ? '收起 ▴' : '更多 ▾'}</button>
    </div>
    <div class="qo-mob-strip">
      ${qoLevBtns(lev)}
      <button type="button" class="qo-mob-sig-pill${sigCount ? ' has-sig' : (research ? ' is-req' : ' is-empty')}" data-qo-act="toggle-mob-more" title="${sigCount ? '已选入场信号：' + qoEsc(sigList.join('、')) : '点击选择入场标签'}">
        ${sigCount || research ? '<span class="qo-mob-sig-dot" aria-hidden="true"></span>' : ''}
        <span class="qo-mob-sig-txt">${sigCount ? qoEsc(sigList[0]) : (research ? '选入场信号' : '+ 入场标签')}</span>
        ${sigCount > 1 ? `<span class="qo-mob-sig-cnt">+${sigCount - 1}</span>` : ''}
      </button>
    </div>
    <div class="qo-mob-risk-row">
      ${qoRiskBtns()}
      <span class="qo-mob-margin-val tnum">保证金 <b>${qoFmtMarginCompact(sized)}</b></span>
    </div>
    <div class="qo-mob-meta tnum">
      <span class="qo-mob-stop-info"><span class="qo-mob-meta-k">止损</span><b>${stopPxTxt}</b><em class="qo-dim">${stopPctShort}</em></span>
      <span class="qo-risk">${mobRiskTxt}</span>
    </div>
    ${moreOpen ? `
      <div class="qo-mob-drawer">
        <div class="qo-mob-sigs${research && sigCount === 0 ? ' needs-sig' : ''}">
          <span class="qo-mob-sig-tag">${sigCount ? `已选${sigCount}` : (research ? '选信号(必填)' : '信号(可选)')}</span>
          ${qoMobileSignalsRow()}
        </div>
        <div class="qo-mob-exp-row">${expBtns}</div>
        <div class="qo-mob-grid">
          <label class="qo-mob-field"><span>本金 U</span><input class="qo-inp qo-margin" type="number" min="1" max="${typeof acctBal === 'function' ? Math.max(1, Math.floor(acctBal() * 100) / 100) : ''}" value="${margin}"></label>
          <label class="qo-mob-field"><span>杠杆 x</span><input class="qo-inp qo-lev" type="number" min="1" max="125" value="${lev}"></label>
          ${practice
            ? `<div class="qo-mob-field"><span>开仓价</span><b class="qo-num">${prNumber(bar.close, 4)}</b></div>`
            : `<label class="qo-mob-field"><span>开仓价</span><input class="qo-inp qo-entry" type="number" step="any" value="${QO.entry ?? ''}" placeholder="${prNumber(bar.close, 4)}"></label>`}
          <label class="qo-mob-field"><span>止损价（可在图上拖动）</span><input class="qo-inp qo-stop" type="number" step="any" value="${QO.stop ?? ''}" ${research ? 'disabled' : ''}></label>
        </div>
        <div class="qo-mob-tools-row">
          <button type="button" class="btn qo-risk-btn${counterSbg ? ' warn' : ''}" data-qo-act="size-by-risk" data-qo-rp="${riskPctAuto}">🎯 ${riskPctAuto}%算仓</button>
          <button type="button" class="btn qo-risk-btn" data-qo-act="to-logic-gate">🧭 开仓卡</button>
          <button type="button" class="btn qo-risk-btn" data-qo-act="manage-tags">🏷 管理标签</button>
        </div>
        ${tpls.length ? `<div class="qo-mob-subrow"><span class="qo-k">模板</span>${tpls.map((t, i) => `<span class="qo-tpl${QO.presetId === t.id ? ' on' : ''}"><button type="button" data-qo-tpl="${i}">${qoEsc(t.name)}</button><button type="button" class="qo-tpl-del" data-qo-tpl-del="${i}" title="删除模板">×</button></span>`).join('')}</div>` : ''}
        <input class="qo-inp qo-note qo-mob-note" maxlength="300" value="${qoEsc(QO.note || '')}" placeholder="${practice ? '备注 / 等待条件（点等待时必填）' : '开单备注（可选）'}">
      </div>` : ''}
    <div class="qo-err" role="status"></div>
    <div class="qo-mob-actions">
      <button type="button" class="btn qo-mob-cancel" data-qo-act="close">取消</button>
      ${practice ? `<button type="button" class="btn qo-mob-aux" data-qo-act="wait">等待</button><button type="button" class="btn qo-mob-aux" data-qo-act="skip">放弃</button>` : ''}
      <button type="button" class="btn qo-mob-submit qo-go ${QO.side === '空' ? 'short' : 'long'}" data-qo-act="buy">确认${QO.side === '空' ? '开空' : '开多'} · ${lev}x</button>
    </div>`;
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
  const lev = Math.min(125, Math.max(1, +document.getElementById('jLeverage').value || 1));
  const eq = typeof acctEquity === 'function' ? acctEquity() : null;
  const capPct = Number(document.getElementById('jRiskCap')?.value || 0);
  const sized = QuickCore.capMargin(margin,lev,entry,QO.stop,eq,capPct);
  const risk = QuickCore.riskAt(entry, QO.stop, QO.side, sized, lev);
  const riskTxt = risk == null ? '<span class="qo-warn">无止损</span>'
    : `${sized<margin ? "首仓缩至 "+sized+"U · " : ""}亏 <b class="qo-neg">${risk.toFixed(0)}U</b>${eq > 0 ? ` (${(Math.abs(risk) / eq * 100).toFixed(1)}%)` : ''}`;
  const stopPct = QO.stop != null ? ((QO.stop / entry - 1) * 100).toFixed(2) + '%' : '—';
  const expBtns = `<div class="seg qo-exp">${QO_EXPECTS.map(x => `<button type="button" data-qo-expect="${x}" class="${QO.expect === x ? 'active ' + QO_EXP_CLS[x] : ''}">${x}</button>`).join('')}</div>`;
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

  QO.el.classList.remove('qo-mobile', 'qo-mob-more-open');
  QO.el.classList.toggle('qo-min', QO.min);
  document.body.classList.add('qo-open');
  if (QO.min){
    const sig = [...QO.sel.entry].map(qoFmtEntry);
    const sigHtml = sig.length
      ? `<span class="qo-sig" title="${qoEsc(sig.join('、'))}">⚡ ${qoEsc(sig.join('、'))}</span>`
      : (research ? '<span class="qo-sig qo-warn">未选信号</span>' : '<span class="qo-sig qo-sig-fast">快速开单</span>');
    QO.el.innerHTML = `
      ${counterSbg ? `<div class="qo-sbg-warn">⚠ 逆 S 级${sbg.bias === 'bear' ? '看空' : '看多'}开${QO.side}，建议减仓至 0.5% 风险</div>` : ''}
      <div class="qo-row qo-dock-bar">
        <div class="seg qo-side">
          <button type="button" data-qo-side="多" class="${QO.side === '多' ? 'active long' : ''}">做多 <kbd>B</kbd></button>
          <button type="button" data-qo-side="空" class="${QO.side === '空' ? 'active short' : ''}">做空 <kbd>S</kbd></button>
        </div>
        ${research ? '<span class="qo-mob-pill">本根止损</span>' : qoStopBtns(true, entry)}
        ${qoLevBtns(lev)}
        ${qoRiskBtns()}
        <button type="button" class="btn qo-risk-btn${counterSbg ? ' warn' : ''}" data-qo-act="size-by-risk" data-qo-rp="${riskPctAuto}" title="按账户净值 ${riskPctAuto}% 风险算仓">🎯 ${riskPctAuto}%</button>
        <span class="qo-sep"></span>
        <span class="qo-dock-meta tnum">
          <span class="qo-k">价</span><b class="qo-num">${qoFmtPx(entry)}</b>
          <span class="qo-k">损</span><b class="qo-num">${QO.stop != null ? qoFmtPx(QO.stop) : '—'}</b><span class="qo-dim">${stopPct}</span>
          <span class="qo-k">仓</span><b class="qo-num" title="开仓保证金 ${Math.round(sized).toLocaleString('en-US')}U">${qoFmtMarginCompact(sized)}</b>
          <span class="qo-risk">${riskTxt}</span>
        </span>
        ${sigHtml}
        <span class="qo-dock-end">
          <button type="button" class="btn qo-btn qo-more-toggle" data-qo-act="toggle-min" title="展开全部信号/参数设置 (H)">⚙ 更多 <kbd>H</kbd></button>
          ${practice ? `<button type="button" class="btn qo-btn" data-qo-act="wait" title="记为等待 (W)">等待</button><button type="button" class="btn qo-btn" data-qo-act="skip" title="记为放弃 (X)">放弃</button>` : ''}
          <button type="button" class="btn qo-btn" data-qo-act="close" title="取消 (Esc)">取消</button>
          <button type="button" class="btn qo-btn qo-go ${QO.side === '空' ? 'short' : 'long'}" data-qo-act="buy">确认${QO.side === '空' ? '开空' : '开多'} · ${lev}x <kbd>Enter</kbd></button>
        </span>
      </div>
      <div class="qo-err" role="status"></div>`;
    QO.el.hidden = false;
    QO.el.classList.remove('is-closing');
    QO.el.classList.add('is-open');
    qoDrawLines();
    return;
  }
  QO.el.innerHTML = `
    ${counterSbg ? `<div class="qo-sbg-warn">⚠ 逆 S 级${sbg.bias === 'bear' ? '红框(看空)' : '绿框(看多)'}开${QO.side}：建议技术验证并减半至 <b>0.5%</b>（${qoEsc(sbg.headline || '大背景相反')}）</div>` : ''}
    <div class="qo-row qo-top">
      <div class="seg qo-side">
        <button type="button" data-qo-side="多" class="${QO.side === '多' ? 'active long' : ''}">多 <kbd>B</kbd></button>
        <button type="button" data-qo-side="空" class="${QO.side === '空' ? 'active short' : ''}">空 <kbd>S</kbd></button>
      </div>
      ${expBtns}
      <span class="qo-sep"></span>
      <span class="qo-k">价</span>${practice
        ? `<b class="qo-num">${prNumber(bar.close, 4)}</b>`
        : `<input class="qo-inp qo-entry" type="number" step="any" value="${QO.entry ?? ''}" placeholder="${prNumber(bar.close, 4)}" title="留空 = 当前收盘价">`}
      <span class="qo-k">损</span>
      <input class="qo-inp qo-stop" type="number" step="any" value="${QO.stop ?? ''}" ${research ? 'disabled title="规则研究固定本根极值止损"' : ''}>
      <span class="qo-dim">${stopPct}</span>
      ${research ? '' : qoStopBtns(false, entry)}
      <span class="qo-sep"></span>
      <label class="qo-k" title="默认与当前可用保证金保持一致">本金<input class="qo-inp qo-margin" type="number" min="1" max="${typeof acctBal === 'function' ? Math.max(1, Math.floor(acctBal() * 100) / 100) : ''}" value="${margin}"></label>
      <label class="qo-k">杠杆<input class="qo-inp qo-lev" type="number" min="1" max="125" value="${lev}"></label>
      ${qoLevBtns(lev)}
      ${qoRiskBtns()}
      <button type="button" class="btn qo-risk-btn${counterSbg ? ' warn' : ''}" data-qo-act="size-by-risk" data-qo-rp="${riskPctAuto}" title="按账户净值 ${riskPctAuto}% 风险算仓">🎯 ${riskPctAuto}%</button>
      <button type="button" class="btn qo-risk-btn" data-qo-act="to-logic-gate" title="带入 30 秒开仓卡">🧭 开仓卡</button>
      <span class="qo-risk">${riskTxt}</span>
      <button type="button" class="qo-x qo-minbtn" data-qo-act="toggle-min" title="收起为极简栏 (H)">▾ 精简 <kbd>H</kbd></button>
      <button type="button" class="qo-x" data-qo-act="close" title="关闭 (Esc)">✕</button>
    </div>
    <div class="qo-row"><span class="qo-k qo-lbl">均线${research ? '<b class="qo-req">≥1</b>' : '<b class="qo-opt">可选</b>'}</span>${qoCatRow('ma')}
      <span class="qo-dim qo-hint">虚线框=系统预选 · 可直接在图上拖拽止损线</span>
      <button type="button" class="qo-addtpl" data-qo-act="manage-tags" title="自定义增删改开仓/平仓标签">🏷 管理标签</button></div>
    <div class="qo-row"><span class="qo-k qo-lbl">裸K</span>${qoCatRow('kline')}<span class="qo-gap"></span><span class="qo-k qo-lbl qo-lbl-sm">动能</span>${qoCatRow('mom')}</div>
    <div class="qo-row"><span class="qo-k qo-lbl">结构</span>${qoCatRow('struct')}</div>
    ${qoCustomCatRows()}
    <div class="qo-row"><span class="qo-k qo-lbl">模板</span>
      ${tpls.length ? tpls.map((t, i) => `<span class="qo-tpl${QO.presetId === t.id ? ' on' : ''}"><button type="button" data-qo-tpl="${i}" title="${qoEsc([...t.entry, ...t.pattern].join(' + '))}"><kbd>${i + 1}</kbd> ${qoEsc(t.name)}</button><button type="button" class="qo-tpl-del" data-qo-tpl-del="${i}" title="删除模板">×</button></span>`).join('')
        : '<span class="qo-dim">暂无模板</span>'}
      ${tpls.length < 9 ? '<button type="button" class="qo-addtpl" data-qo-act="save-tpl">＋ 存模板</button>' : ''}
    </div>
    <div class="qo-row qo-bottom">
      <input class="qo-inp qo-note" maxlength="300" value="${qoEsc(QO.note || '')}" placeholder="${practice ? '备注 / 等待条件（按 W 等待时必填）' : '备注（可选）'}">
      <button type="button" class="btn qo-btn" data-qo-act="close" title="取消 (Esc)">取消</button>
      ${practice ? `<button type="button" class="btn qo-btn" data-qo-act="skip" title="记为放弃">放弃 <kbd>X</kbd></button>
      <button type="button" class="btn qo-btn" data-qo-act="wait" title="记为等待">等待 <kbd>W</kbd></button>` : ''}
      <button type="button" class="btn qo-btn qo-go ${QO.side === '空' ? 'short' : 'long'}" data-qo-act="buy">确认${QO.side === '空' ? '开空' : '开多'} · ${lev}x <kbd>Enter</kbd></button>
    </div>
    <div class="qo-err" role="status"></div>`;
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
    qoSyncForm();
    const logic = combineEntryLogic(selectedLogicTags(), note) || '快速开单';
    const reason = note || qoSignalSummary() || '快速开单';
    const ok = openJournalPosition({
      side: QO.side, expect: QO.expect, entry, stop: QO.stop, logic, quick: meta, onError: qoError,
      allowNoSignal: !research,
      details: { reason, reasonTag: null, note: note || null, basis: 'quick_order', quick: meta, expect: QO.expect,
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
  const validEntry = new Set(qoEntryCatalog().flatMap(c => (c.items || []).map(it => it.id)));
  const nextEntry = [];
  for (const raw of [...(t.entry || []), ...(t.pattern || [])]){
    const p = window.TagCore?.parseEntryLabel
      ? window.TagCore.parseEntryLabel(raw, window.TagStore?.getCatalog?.())
      : (QuickCore.parseSignal ? QuickCore.parseSignal(raw) : { id: raw, base: raw, level: null });
    const resolved = window.TagStore?.resolveEntryId ? window.TagStore.resolveEntryId(raw) : (p.id || p.base);
    if (!validEntry.has(resolved)) continue;
    nextEntry.push(resolved);
    if (p.level){
      QO.maLevels[resolved] = p.level;
      QO.touchedMaLevels.add(resolved);
    }
  }
  QO.sel.entry = new Set(nextEntry); QO.sel.pattern = new Set();
  QO._manual = { entry:new Set(nextEntry.filter(v => !QO.auto.entry.has(v))), pattern:new Set() };
  QO._rejected = { entry:new Set([...QO.auto.entry].filter(v => !QO.sel.entry.has(v))), pattern:new Set() };
  QO.presetId = t.id; QO.keys++;
  qoRender();
}
function qoSaveTemplate(){
  if (!QO.sel.entry.size){ qoError('先选至少 1 个入场信号再存模板'); return; }
  const def = qoSignalSummary();
  const name = prompt('模板名称', def.slice(0, 16));
  if (!name) return;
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
  const levB = t.closest('[data-qo-lev]');
  if (levB){
    const nextLev = Math.min(125, Math.max(1, Number(levB.dataset.qoLev) || 1));
    const levEl = document.getElementById('jLeverage');
    if (levEl){
      levEl.value = String(nextLev);
      levEl.dispatchEvent(new Event('change'));
    }
    if (QO.riskPct != null){
      QO.riskBaseLev = nextLev;
      qoApplyLinkedRiskSizing({ notify: true });
    }
    QO.keys++;
    qoRender(false);
    return;
  }
  const srB = t.closest('[data-qo-stop-risk]');
  if (srB){
    const pct = Number(srB.dataset.qoStopRisk);
    if (Number.isFinite(pct) && pct > 0){
      QO.keys++;
      if (QO.riskPct === pct){
        QO.riskPct = null;
        QO.riskBaseLev = null;
        qoRender(false);
        window.showToast?.(`已关闭 ${pct}% 止损比例联动（保持当前保证金）`, 'info', 1600);
      } else {
        if (QO.riskBaseLev == null) QO.riskBaseLev = Number(document.getElementById('jLeverage')?.value) || 1;
        QO.riskPct = pct;
        const sz = qoApplyLinkedRiskSizing({ notify: true });
        if (sz && !sz.valid){ QO.riskPct = null; QO.riskBaseLev = null; }
        qoRender(false);
      }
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
    const idx = +del.dataset.qoTplDel;
    const arr = qoTemplates(); const [gone] = arr.splice(idx, 1);
    if (gone){
      const prevPreset = QO.presetId;
      qoSaveTemplates(arr);
      if (QO.presetId === gone.id) QO.presetId = null;
      qoRender();
      window.showToast?.(`已删除模板「${gone.name}」`, 'info', {
        ms: 5000,
        action: {
          label: '撤销',
          onClick: () => {
            const cur = qoTemplates();
            cur.splice(Math.min(idx, cur.length), 0, gone);
            qoSaveTemplates(cur);
            if (prevPreset === gone.id) QO.presetId = gone.id;
            if (QO.open) qoRender();
            window.showToast?.(`✓ 已恢复模板「${gone.name}」`, 'ok', 1600);
          },
        },
      });
    }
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
    QO.riskPct = null;
    QO.riskBaseLev = null;
    const bar = curBar();
    const entry = bar ? qoEntry(bar) : null;
    const eq = typeof acctEquity === 'function' ? acctEquity() : 100000;
    const rp = Number(actBtn?.dataset.qoRp) || 1.5;
    if (!bar || !(QO.stop > 0)){ qoError('请先选择有效止损位再按风险算仓'); return; }
    const bal = typeof acctBal === 'function' ? acctBal() : eq;
    const capEl = document.getElementById('jCapital');
    const levEl = document.getElementById('jLeverage');
    if (typeof LogicCore !== 'undefined'){
      const sz = LogicCore.calcRiskSizing({ equity: eq, riskPct: rp, entry, stop: QO.stop, side: QO.side, maxLeverage: 10 });
      if (!sz.valid){ qoError(sz.error); return; }
      const useM = Math.min(bal, Math.max(1, Math.round(sz.suggestedMargin)));
      if (capEl){ capEl.value = String(useM); capEl.dispatchEvent(new Event('change')); }
      if (levEl){ levEl.value = String(sz.suggestedLev); levEl.dispatchEvent(new Event('change')); }
      qoRender();
      window.showToast?.(`✓ 以损定仓 (${rp}% ≈ ${sz.maxLossU}U): ${useM.toLocaleString()}U · ${sz.suggestedLev}x`, 'ok');
    } else if (window.MarketShared?.calcStopRiskSizing){
      const sz = window.MarketShared.calcStopRiskSizing({ equity: eq, availMargin: bal, riskPct: rp, entry, stop: QO.stop, side: QO.side, currentLeverage: Number(levEl?.value) || 1, maxLeverage: 10 });
      if (!sz.valid){ qoError(sz.error); return; }
      if (capEl){ capEl.value = String(sz.margin); capEl.dispatchEvent(new Event('change')); }
      if (levEl){ levEl.value = String(sz.leverage); levEl.dispatchEvent(new Event('change')); }
      qoRender();
      window.showToast?.(`✓ 以损定仓 (${rp}% ≈ ${Math.round(sz.actualLossU)}U): ${sz.margin.toLocaleString()}U · ${sz.leverage}x`, 'ok');
    } else {
      qoError('请先选择有效止损位再按风险算仓');
    }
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
function qoOnInput(e){
  const t = e.target;
  if (t.classList.contains('qo-note')){ QO.note = t.value; return; }
  if (t.classList.contains('qo-entry')){
    const v = +t.value;
    QO.entry = t.value.trim() && Number.isFinite(v) && v > 0 ? v : null;
    const bar = curBar();
    if (bar){
      QO.stops = QuickCore.stops(qoBars(), QO.side, qoEntry(bar));
      if (QO_STOP_SPEC[QO.stopMethod] && QO.stops[QO.stopMethod] != null) QO.stop = QO.stops[QO.stopMethod];
    }
    if (QO.riskPct != null){
      const sz = qoApplyLinkedRiskSizing();
      if (sz?.valid){
        const mInp = QO.el?.querySelector('.qo-margin');
        const lInp = QO.el?.querySelector('.qo-lev');
        if (mInp) mInp.value = String(sz.margin);
        if (lInp) lInp.value = String(sz.leverage);
      }
    }
    qoDrawLines();
    return;
  }
  if (t.classList.contains('qo-stop')){
    const v = +t.value;
    QO.stop = t.value.trim() && Number.isFinite(v) && v > 0 ? v : null;
    QO.stopMethod = 'manual';
    QO.stopPicked = QO.stop != null;
    if (QO.riskPct != null){
      const sz = qoApplyLinkedRiskSizing();
      if (sz?.valid){
        const mInp = QO.el?.querySelector('.qo-margin');
        const lInp = QO.el?.querySelector('.qo-lev');
        if (mInp) mInp.value = String(sz.margin);
        if (lInp) lInp.value = String(sz.leverage);
      }
    }
    qoDrawLines();
  } else if (t.classList.contains('qo-margin')){
    if (QO.riskPct != null){
      QO.riskPct = null;
      QO.riskBaseLev = null;
      QO.el?.querySelectorAll('.qo-risk-pills button.active').forEach(b => { b.classList.remove('active'); b.setAttribute('aria-pressed', 'false'); });
    }
    const el = document.getElementById('jCapital');
    el.value = t.value; el.dispatchEvent(new Event('change'));
  } else if (t.classList.contains('qo-lev')){
    const el = document.getElementById('jLeverage');
    el.value = t.value; el.dispatchEvent(new Event('change'));
    if (QO.riskPct != null){
      const lv = Number(t.value);
      if (Number.isFinite(lv) && lv >= 1){
        QO.riskBaseLev = Math.min(125, Math.max(1, Math.round(lv)));
        const sz = qoApplyLinkedRiskSizing();
        if (sz?.valid){
          const mInp = QO.el?.querySelector('.qo-margin');
          if (mInp) mInp.value = String(sz.margin);
        }
      }
    }
  }
}
function qoOnChange(e){
  // 输入完成(失焦/回车)后再重算回退并重绘, 避免打字中途误切止损档位
  if (e.target.classList.contains('qo-entry')){ qoResetStop(); qoRender(); return; }
  if (e.target.matches('.qo-stop, .qo-lev')){
    if (QO.riskPct != null) qoApplyLinkedRiskSizing({ notify: e.target.classList.contains('qo-lev') });
    qoRender();
    return;
  }
  if (e.target.classList.contains('qo-margin')) qoRender();
}
function qoTopModalOpen(){
  return !!(
    window.isSymPaletteOpen?.() ||
    window.isKbdModalOpen?.() ||
    window.isLogicStudioOpen?.() ||
    window.isTrainerConfigOpen?.() ||
    window.isTagStudioOpen?.() ||
    window.isPostTradeTagOpen?.() ||
    window.isDrillEntryOpen?.() ||
    window.isTraderReplayOpen?.() ||
    window.isCryptoDrillOpen?.() ||
    window.isCoverageAtlasOpen?.() ||
    window.isReviewCalendarOpen?.() ||
    window.isEquityCurveModalOpen?.()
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
  let mobDrag = null;
  QO.el.addEventListener('pointerdown', e => {
    if (!qoIsMobile() || !e.target.closest?.('[data-qo-drag]')) return;
    mobDrag = { id: e.pointerId, startY: e.clientY, startT: performance.now(), dy: 0 };
    QO.el.classList.add('qo-dragging');
    try { QO.el.setPointerCapture(e.pointerId); } catch {}
  });
  QO.el.addEventListener('pointermove', e => {
    if (!mobDrag || e.pointerId !== mobDrag.id) return;
    const dy = Math.max(0, e.clientY - mobDrag.startY);
    mobDrag.dy = dy;
    QO.el.style.transform = `translate3d(0, ${dy}px, 0)`;
  });
  const endMobDrag = e => {
    if (!mobDrag || (e.pointerId != null && e.pointerId !== mobDrag.id)) return;
    const dt = Math.max(1, performance.now() - mobDrag.startT);
    const shouldDrop = mobDrag.dy > 48 || (mobDrag.dy / dt) > 0.42;
    QO.el.classList.remove('qo-dragging');
    mobDrag = null;
    if (shouldDrop){
      QO.el.style.transform = '';
      if (QO.mobMore){ QO.mobMore = false; qoRender(false); }
      else qoClose();
    } else {
      QO.el.style.transform = '';
    }
  };
  QO.el.addEventListener('pointerup', endMobDrag);
  QO.el.addEventListener('pointercancel', endMobDrag);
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
    let qoDrag = null;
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
    chartEl.addEventListener('pointerdown', e => {
      if (!QO.open || TR.research?.mode === 'research' || isDrawActive()) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const rc = chartEl.getBoundingClientRect();
      const localY = e.clientY - rc.top;
      const tol = e.pointerType === 'touch' ? 16 : 10;
      const hit = qoHitStopLine(localY, tol);
      if (!hit) return;
      const bar = curBar();
      const entry = bar ? qoEntry(bar) : null;
      if (!(entry > 0)) return;
      e.preventDefault();
      e.stopPropagation();
      let liveLine = QO.lines.find(l => l.key === hit)?.line || null;
      qoDrag = {
        id: e.pointerId,
        hit,
        entry,
        startY: e.clientY,
        moved: false,
        price: QO.stop ?? QO.stops[hit] ?? entry,
        liveLine,
      };
      chartEl.classList.add('stop-dragging');
      try { chart.applyOptions({ handleScroll: false, handleScale: false }); } catch {}
      try { chartEl.setPointerCapture(e.pointerId); } catch {}
    }, true);

    const onDragMove = e => {
      if (!qoDrag || e.pointerId !== qoDrag.id) return;
      const rc = chartEl.getBoundingClientRect();
      const localY = Math.max(8, Math.min(rc.height - 8, e.clientY - rc.top));
      if (Math.abs(e.clientY - qoDrag.startY) >= 4) qoDrag.moved = true;
      const px = candleSeries.coordinateToPrice(localY);
      if (!Number.isFinite(px) || px <= 0) return;
      qoDrag.price = +px.toPrecision(8);
      const valid = QO.side === '空' ? qoDrag.price > qoDrag.entry : qoDrag.price < qoDrag.entry;
      try {
        if (!qoDrag.liveLine){
          qoDrag.liveLine = candleSeries.createPriceLine({
            price: qoDrag.price, color: QO_CUSTOM_STOP_COLOR, lineWidth: 2,
            lineStyle: LightweightCharts.LineStyle.Solid, axisLabelVisible: true, title: '↕ 止损·拖拽',
          });
          QO.lines.push({ key: 'chart', price: qoDrag.price, color: QO_CUSTOM_STOP_COLOR, lineStyle: 0, lineWidth: 2, line: qoDrag.liveLine });
        } else {
          qoDrag.liveLine.applyOptions({
            price: qoDrag.price,
            color: valid ? QO_CUSTOM_STOP_COLOR : '#94a3b8',
            lineWidth: 2,
            lineStyle: LightweightCharts.LineStyle.Solid,
            title: '↕ 止损·拖拽',
          });
        }
      } catch {}
      const pct = ((qoDrag.price / qoDrag.entry - 1) * 100);
      const b = ensureDragBadge();
      if (!valid){
        b.textContent = `⚠ 止损须在${QO.side === '空' ? '上方' : '下方'}`;
      } else if (QO.riskPct != null && window.MarketShared?.calcStopRiskSizing){
        const curLev = QO.riskBaseLev ?? (Number(document.getElementById('jLeverage')?.value) || 1);
        const eq = typeof acctEquity === 'function' ? acctEquity() : 0;
        const bal = typeof acctBal === 'function' ? acctBal() : eq;
        const sz = window.MarketShared.calcStopRiskSizing({
          equity: eq, availMargin: bal, riskPct: QO.riskPct,
          entry: qoDrag.entry, stop: qoDrag.price, side: QO.side,
          currentLeverage: curLev, maxLeverage: 125, minMargin: 1, marginDecimals: 0,
        });
        b.textContent = sz.valid
          ? `↕ 止损 ${qoFmtPx(qoDrag.price)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% · 仓 ${qoFmtMarginCompact(sz.margin)} · ${sz.leverage}x · 亏 ${Math.round(sz.actualLossU)}U)`
          : `↕ 止损 ${qoFmtPx(qoDrag.price)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      } else {
        const margin = +document.getElementById('jCapital').value || 0;
        const lev = Math.min(125, Math.max(1, +document.getElementById('jLeverage').value || 1));
        const capPct = Number(document.getElementById('jRiskCap')?.value || 0);
        const sized = capPct ? QuickCore.capMargin(margin,lev,qoDrag.entry,qoDrag.price,acctEquity(),capPct) : margin;
        const risk = QuickCore.riskAt(qoDrag.entry, qoDrag.price, QO.side, sized, lev);
        b.textContent = `↕ 止损 ${qoFmtPx(qoDrag.price)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%${risk != null ? ` · 亏 ${risk.toFixed(0)}U` : ''})`;
      }
      b.classList.toggle('is-dn', true);
      b.classList.remove('is-up');
      b.style.top = Math.round(Math.max(8, Math.min(rc.height - 32, localY - 14))) + 'px';
      b.hidden = false;
    };

    const onDragEnd = e => {
      if (!qoDrag || (e.pointerId != null && e.pointerId !== qoDrag.id)) return;
      const d = qoDrag;
      qoDrag = null;
      chartEl.classList.remove('stop-dragging');
      try { chart.applyOptions({ handleScroll: true, handleScale: true }); } catch {}
      if (badgeEl) badgeEl.hidden = true;
      if (!d.moved){
        // 未拖动视为点选该候选止损档位
        if (QO_STOP_SPEC[d.hit]) qoSelectStopMethod(d.hit);
        _qoDragSuppressClickUntil = Date.now() + 260;
        return;
      }
      _qoDragSuppressClickUntil = Date.now() + 280;
      const valid = QO.side === '空' ? d.price > d.entry : d.price < d.entry;
      if (!valid){
        qoError(`止损须在开仓价不利方向: 多单拖至 ${qoFmtPx(d.entry)} 下方, 空单拖至上方`);
        qoDrawLines();
        return;
      }
      QO.stop = d.price;
      QO.stopMethod = 'chart';
      QO.stopPicked = true;
      QO.keys++;
      if (QO.riskPct != null) qoApplyLinkedRiskSizing();
      qoRender(false);
    };

    chartEl.addEventListener('pointermove', onDragMove);
    chartEl.addEventListener('pointerup', onDragEnd);
    chartEl.addEventListener('pointercancel', onDragEnd);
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
    if (QO.riskPct != null) qoApplyLinkedRiskSizing();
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
  setInterval(qoSyncBar, 200);
}
function qoSyncBar(){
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
