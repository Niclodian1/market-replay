(() => {
'use strict';
const H = window.HoldingCore, Q = window.QBankCore, MS = window.MarketShared, $ = id => document.getElementById(id);
const escape = MS.esc;
const fmt = (x, n = 2) => Number.isFinite(x) ? x.toLocaleString('en-US', {maximumFractionDigits: n, minimumFractionDigits: n}) : '未知';
const px = x => Number.isFinite(x) ? +x.toPrecision(8) : '未知';
const signed = (x, n = 2) => Number.isFinite(x) ? (x > 0 ? '+' : '') + fmt(x, n) : '未知';
const pct = x => Number.isFinite(x) ? (x * 100).toFixed(1) + '%' : '—';
const color = x => x > 0 ? 'up' : x < 0 ? 'down' : '';
const dt = (t, day = false) => new Date((t + 8 * 3600) * 1000).toISOString().slice(0, day ? 10 : 19).replace('T', ' ');
const toLocalInput = MS.toBjtInput;
const parseBjtInput = MS.parseBjtInput;
const durTxt = MS.fmtDurZh;
const side = c => c.dir === 1 ? '多' : '空';
const stat = (name, value, cls = '') => `<div><small>${name}</small><b class="${cls}">${value}</b></div>`;
const button = (id, label, cls = '') => `<button type="button" id="${id}" class="${cls}">${label}</button>`;

const cases = new Map();
const featCache = new Map();
const headers = {'X-Holding-Library': '1'};
const local = ['localhost', '127.0.0.1'].includes(location.hostname) && location.protocol === 'http:';
const key = 'chan.holding.progress.v1';

let progress = {notes: {}, runs: [], curation: {}};
let tab = 'workbench';           // 'workbench' | 'bank' | 'inbox' | 'stats'
let bankSource = 'all';          // 'all' | 'live' | 'practice'
let inboxMode = 'pending';       // 'pending' | 'recommended' | 'skipped'
let wbAsc = true;                // 实盘工作台默认按真实开仓时间正序排列（复盘模板纪律）
let statsFilter = {source: 'all', dir: 0, tf: ''};
let drilldown = null;            // 从胜率统计下钻时的附加过滤 {label, fn}
let simDirMode = 'same';         // 'same' | 'any'
let simSourceMode = 'all';       // 'all' | 'live' | 'practice'
let current = null, drill = null, chart = null, chartSeries = null, resolution = null, db = null;
const THEME_KEY = 'chanlun.theme.v1';
const isLight = () => document.documentElement.dataset.theme === 'light';
const holdingChartTheme = () => isLight()
  ? {bg: '#ffffff', ink: '#475569', grid: '#edf1f7', border: '#d2d6de', up: '#047857', down: '#be123c'}
  : {bg: '#11141b', ink: '#8b97ad', grid: 'rgba(255,255,255,0.05)', border: 'rgba(255,255,255,0.12)', up: '#10b981', down: '#f43f5e'};
const HOLDING_SVG_MOON = '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.5 12.2A6.8 6.8 0 0 1 7.8 3.5a6.8 6.8 0 1 0 8.7 8.7Z"/></svg>';
const HOLDING_SVG_SUN = '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="3.6"/><path d="M10 2.4v1.8M10 15.8v1.8M2.4 10h1.8M15.8 10h1.8M4.6 4.6l1.3 1.3M14.1 14.1l1.3 1.3M15.4 4.6l-1.3 1.3M5.9 14.1l-1.3 1.3"/></svg>';
function applyHoldingTheme(theme, persist = false) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  if (persist) { try { localStorage.setItem(THEME_KEY, next); } catch {} }
  const btn = $('themeBtn');
  if (btn) {
    btn.innerHTML = next === 'light' ? HOLDING_SVG_MOON : HOLDING_SVG_SUN;
    btn.title = next === 'light' ? '切换深色主题' : '切换浅色主题';
  }
  const tc = $('themeColorMeta');
  if (tc) tc.setAttribute('content', next === 'light' ? '#f5f5f7' : '#090b0f');
  const ct = holdingChartTheme();
  if (chart) {
    chart.applyOptions({
      layout: {background: {color: ct.bg}, textColor: ct.ink},
      grid: {vertLines: {color: ct.grid}, horzLines: {color: ct.grid}},
      timeScale: {borderColor: ct.border},
      rightPriceScale: {borderColor: ct.border},
    });
  }
  if (chartSeries) {
    chartSeries.applyOptions({upColor: ct.up, downColor: ct.down, wickUpColor: ct.up, wickDownColor: ct.down});
  }
}
if ($('themeBtn')) $('themeBtn').onclick = () => applyHoldingTheme(isLight() ? 'dark' : 'light', true);
function setMobListOpen(open) {
  document.body.classList.toggle('mob-list-open', !!open);
  const btn = $('mobListToggle');
  if (btn) {
    btn.setAttribute('aria-expanded', String(!!open));
    btn.textContent = open ? '📋 收起案例列表 ▴' : '📋 展开案例列表 ▾';
  }
}
if ($('mobListToggle')) {
  $('mobListToggle').onclick = () => setMobListOpen(!document.body.classList.contains('mob-list-open'));
}
window.addEventListener('storage', e => {
  if (e.key === THEME_KEY && (e.newValue === 'light' || e.newValue === 'dark')) applyHoldingTheme(e.newValue, false);
});
try {
  const savedTheme = localStorage.getItem(THEME_KEY);
  applyHoldingTheme(savedTheme === 'light' ? 'light' : (document.documentElement.dataset.theme || 'dark'), false);
} catch { applyHoldingTheme('dark', false); }

try {
  const saved = JSON.parse(localStorage.getItem(key));
  if (saved && typeof saved === 'object') {
    progress = {
      ...saved,
      notes: saved.notes || {},
      runs: saved.runs || [],
      curation: saved.curation || {},
      curationUpdatedAt: saved.curationUpdatedAt || {},
    };
  }
} catch {}

function touchQBankSyncDirty() {
  try {
    const raw = localStorage.getItem('chanlun.gist.sync.v1');
    if (!raw) return;
    const cfg = JSON.parse(raw);
    if (!cfg || !cfg.token || !cfg.gistId) return;
    const now = Date.now();
    cfg.dirty = true;
    cfg.prefsUpdatedAt = { ...(cfg.prefsUpdatedAt || {}), qbank: Math.max(Number(cfg.prefsUpdatedAt?.qbank) || 0, now) };
    localStorage.setItem('chanlun.gist.sync.v1', JSON.stringify(cfg));
  } catch {}
}

function save() {
  try {
    localStorage.setItem(key, JSON.stringify(progress));
    touchQBankSyncDirty();
    return true;
  } catch {
    $('status').textContent = '浏览器无法保存记录，请在离开前备份。';
    return false;
  }
}

const note = c => progress.notes[c.id] || {};
const tag = c => note(c).tag || c.tag || '未分类';
const runs = c => progress.runs.filter(r => r.id === c.id);
const statusOf = c => Q.curationStatus(c, progress);
const featOf = c => {
  if (!c) return null;
  if (!featCache.has(c.id)) {
    const f = Q.caseFeatures(c, note(c));
    if (f) featCache.set(c.id, f);
  }
  return featCache.get(c.id) || null;
};

function setCuration(id, status) {
  progress.curation = progress.curation || {};
  progress.curationUpdatedAt = progress.curationUpdatedAt || {};
  progress.curation[id] = status;
  progress.curationUpdatedAt[id] = Date.now();
}

function setNote(id, patch) {
  progress.notes[id] = {...(progress.notes[id] || {}), ...patch, updatedAt: Date.now()};
  save();
}

function archive() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('chan_holding_library', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('cases', {keyPath: 'id'});
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function store(items) {
  return new Promise((resolve, reject) => {
    if (!db) return reject(Error('无法连接本地数据库'));
    const tx = db.transaction('cases', items ? 'readwrite' : 'readonly');
    const table = tx.objectStore('cases');
    const read = items ? null : table.getAll();
    if (items) for (const c of items) table.put(c);
    tx.oncomplete = () => resolve(read?.result);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

// ==================== 视图导航与筛选 ====================
function counts() {
  const all = [...cases.values()];
  const live = all.filter(c => c.source === 'live');
  const bank = all.filter(c => statusOf(c) === 'approved');
  const pending = all.filter(c => c.source === 'practice' && statusOf(c) === 'pending');
  const recommended = pending.filter(c => Q.scorePracticeCandidate(c).recommended);
  const skipped = all.filter(c => c.source === 'practice' && statusOf(c) === 'skipped');
  return {all, live, bank, pending, recommended, skipped};
}

function renderNav() {
  const ct = counts();
  const defs = [
    {id: 'workbench', label: '实盘工作台', badge: ct.live.length},
    {id: 'bank',      label: '精选题库',   badge: ct.bank.length},
    {id: 'inbox',     label: '待核对队列', badge: ct.pending.length, hot: ct.recommended.length > 0},
    {id: 'stats',     label: '胜率统计',   badge: ''},
  ];
  $('navTabs').innerHTML = defs.map(d =>
    `<button type="button" class="nav-tab ${tab === d.id ? 'active' : ''}" role="tab" aria-selected="${tab === d.id}" data-nav="${d.id}">${d.label}${d.badge !== '' ? `<span class="nav-badge ${d.hot ? 'hot' : ''}">${d.badge}</span>` : ''}</button>`
  ).join('');
  $('navTabs').querySelectorAll('[data-nav]').forEach(b => b.onclick = () => switchTab(b.dataset.nav));
}

function syncFilterOptions() {
  const sel = $('filter');
  const prev = sel.value;
  let opts = [];
  if (tab === 'workbench') {
    opts = [
      ['', '全部实盘'], ['unrated', '未定性复盘'],
      ...Q.QUALITY_OPTIONS.map(q => ['q:' + q.id, q.label]),
      ['高价值复盘', '高价值复盘'], ['典型行情', '典型行情'], ['典型错误', '典型错误'], ['未练过', '未盲练过'],
    ];
  } else if (tab === 'bank') {
    opts = [
      ['', '全部分类'], ['高价值复盘', '高价值复盘'], ['典型行情', '典型行情'],
      ['典型错误', '典型错误'], ['精选练习', '精选练习'],
      ['dir:1', '仅做多'], ['dir:-1', '仅做空'], ['未练过', '未盲练过'],
    ];
  } else {
    opts = [
      ['', '全部方向'], ['dir:1', '仅做多'], ['dir:-1', '仅做空'],
      ['win', '仅盈利'], ['loss', '仅亏损'], ['flagged', '⭐ 错题局'],
    ];
  }
  sel.innerHTML = opts.map(([v, l]) => `<option value="${escape(v)}">${escape(l)}</option>`).join('');
  if (opts.some(([v]) => v === prev)) sel.value = prev;
}

function visible() {
  const keyword = $('search').value.trim().toLowerCase();
  const f = $('filter').value;
  let arr = [...cases.values()];

  if (tab === 'workbench') {
    arr = arr.filter(c => c.source === 'live');
  } else if (tab === 'bank') {
    arr = arr.filter(c => statusOf(c) === 'approved');
    if (bankSource !== 'all') arr = arr.filter(c => c.source === bankSource);
    if (drilldown?.fn) arr = arr.filter(drilldown.fn);
  } else if (tab === 'inbox') {
    if (inboxMode === 'skipped') arr = arr.filter(c => c.source === 'practice' && statusOf(c) === 'skipped');
    else {
      arr = arr.filter(c => c.source === 'practice' && statusOf(c) === 'pending');
      if (inboxMode === 'recommended') arr = arr.filter(c => Q.scorePracticeCandidate(c).recommended);
    }
  }

  arr = arr.filter(c => {
    const m = note(c);
    if (f) {
      if (f === '未练过' && runs(c).length) return false;
      else if (f === 'unrated' && Q.quadrantOf(m)) return false;
      else if (f.startsWith('q:') && Q.quadrantOf(m) !== f.slice(2)) return false;
      else if (f.startsWith('dir:') && c.dir !== Number(f.slice(4))) return false;
      else if (f === 'win' && Q.isWin(c) !== true) return false;
      else if (f === 'loss' && Q.isWin(c) !== false) return false;
      else if (f === 'flagged' && !c.flagged) return false;
      else if (!['未练过', 'unrated', 'win', 'loss', 'flagged'].includes(f) && !f.startsWith('q:') && !f.startsWith('dir:') && tag(c) !== f) return false;
    }
    if (!keyword) return true;
    const feat = featOf(c);
    const hay = [
      c.sym, dt(c.opened), c.tf, side(c), c.note, m.text, c.question, tag(c),
      m.reflection?.good, m.reflection?.problem, m.reflection?.nextAction,
      ...(feat?.allLabels || []), feat?.envKey || '',
    ].join(' ').toLowerCase();
    return hay.includes(keyword);
  });

  if (tab === 'workbench') {
    arr.sort((a, b) => wbAsc ? a.opened - b.opened : b.opened - a.opened);
  } else if (tab === 'inbox') {
    arr.sort((a, b) => Q.scorePracticeCandidate(b).score - Q.scorePracticeCandidate(a).score || b.opened - a.opened);
  } else {
    arr.sort((a, b) => (b.source === 'live') - (a.source === 'live') || b.opened - a.opened);
  }
  return arr;
}

function renderSidebar() {
  renderNav();
  const ct = counts();
  const subset = visible();

  // 顶部摘要条
  if (tab === 'workbench') {
    const st = Q.computeStats(ct.live, progress, {source: 'live'}, featCache);
    const o = st.overall;
    $('sideSummary').innerHTML = `<div class="mini-kpis">
      <div><small>实盘笔数 / 胜率</small><b>${o.total} 笔 · ${pct(o.winRate)}</b></div>
      <div><small>实盘净盈亏</small><b class="${color(o.livePnl)}">${signed(o.livePnl)} U</b></div>
      <div><small>清单合规率</small><b>${st.liveCheckedCount ? `${st.liveCompliantCount}/${st.liveCheckedCount} (${pct(st.complianceRate)})` : '待填写'}</b></div>
      <div><small>已定性复盘</small><b>${ct.live.filter(c => Q.quadrantOf(note(c))).length} / ${ct.live.length}</b></div>
    </div>`;
    $('sources').innerHTML = '';
    $('filterSub').innerHTML = `<span class="dim">时间顺序</span><button type="button" id="wbSortBtn">${wbAsc ? '↑ 开仓正序（推荐）' : '↓ 最新优先'}</button>`;
    $('wbSortBtn').onclick = () => { wbAsc = !wbAsc; renderSidebar(); };
  } else if (tab === 'bank') {
    $('sideSummary').innerHTML = '';
    $('sources').innerHTML = [
      ['all', `全部 ${ct.bank.length}`],
      ['live', `实盘真题 ${ct.live.length}`],
      ['practice', `练习精选 ${ct.bank.length - ct.live.length}`],
    ].map(([k, l]) => button('src-' + k, l, bankSource === k ? 'active' : '')).join('');
    for (const k of ['all', 'live', 'practice']) {
      $('src-' + k).onclick = () => { bankSource = k; drilldown = null; renderSidebar(); review(visible()[0]); };
    }
    $('filterSub').innerHTML = ct.pending.length
      ? `<span class="dim">另有 ${ct.pending.length} 道练习待核对</span><button type="button" id="goInbox">去核对 →</button>`
      : '<span class="dim">已全部核对完毕</span>';
    if ($('goInbox')) $('goInbox').onclick = () => switchTab('inbox');
  } else if (tab === 'inbox') {
    $('sideSummary').innerHTML = `<div class="mini-kpis">
      <div><small>待核对练习</small><b>${ct.pending.length} 题</b></div>
      <div><small>高价值推荐置顶</small><b class="warn">${ct.recommended.length} 题</b></div>
      <div><small>已收入精选</small><b class="up">${ct.bank.length - ct.live.length} 题</b></div>
      <div><small>已跳过</small><b class="dim">${ct.skipped.length} 题</b></div>
    </div>`;
    $('sources').innerHTML = [
      ['pending', `待核对 ${ct.pending.length}`],
      ['recommended', `高价值 ${ct.recommended.length}`],
      ['skipped', `已跳过 ${ct.skipped.length}`],
    ].map(([k, l]) => button('inb-' + k, l, inboxMode === k ? 'active' : '')).join('');
    for (const k of ['pending', 'recommended', 'skipped']) {
      $('inb-' + k).onclick = () => { inboxMode = k; renderSidebar(); review(visible()[0]); };
    }
    $('filterSub').innerHTML = '<span class="dim">高价值候选（错题/大盈亏/大回吐）已自动置顶</span>';
  }

  // 下钻提示条
  if (tab === 'bank' && drilldown) {
    $('drilldownBar').hidden = false;
    $('drilldownBar').innerHTML = `<span>统计下钻：<b>${escape(drilldown.label)}</b></span><button type="button" id="clearDrilldown">✕ 清除</button>`;
    $('clearDrilldown').onclick = () => { drilldown = null; renderSidebar(); review(visible()[0]); };
  } else {
    $('drilldownBar').hidden = true;
  }

  $('random').hidden = tab === 'inbox';
  $('random').disabled = !subset.length;
  $('random').textContent = (tab === 'workbench' ? '随机盲练实盘 · ' : '随机盲练题库 · ') + subset.length + ' 题';

  $('list').innerHTML = subset.map((c, i) => {
    const m = note(c);
    const qKey = Q.quadrantOf(m);
    const qInfo = qKey ? Q.QUALITY_MAP[qKey] : null;
    const r = Q.caseR(c);
    const rec = tab === 'inbox' ? Q.scorePracticeCandidate(c) : null;
    const srcPill = tab === 'bank'
      ? `<span class="pill ${c.source === 'live' ? 'purple' : 'accent'}">${c.source === 'live' ? '真题' : '精选'}</span>`
      : qInfo
        ? `<span class="pill ${qInfo.tone}">${qInfo.short}</span>`
        : rec?.recommended
          ? `<span class="pill warn">推荐 ${rec.score}</span>`
          : `<span class="pill">${escape(tag(c))}</span>`;
    const pnlTxt = Number.isFinite(c.pnl)
      ? `<span class="${color(c.pnl)}">${c.source === 'live' ? signed(c.pnl) + 'U' : (r != null ? signed(r, 1) + 'R' : signed(c.pnl, 0) + 'U')}</span>`
      : '';
    const idxPrefix = tab === 'workbench' ? `<span class="dim">#${wbAsc ? i + 1 : subset.length - i}</span> ` : '';
    const badgeLine = rec?.badges?.length
      ? `<small class="warn">${rec.badges.slice(0, 2).map(b => escape(b.text)).join(' · ')}</small>`
      : '';
    return `<button type="button" class="item ${c === current ? 'active' : ''} ${rec?.recommended ? 'recommended' : ''}" data-index="${i}">
      <span class="row between"><b>${idxPrefix}${escape(c.sym)} <span class="${color(c.dir)}">${side(c)}</span></b>${srcPill}</span>
      <small class="row between"><span>${dt(c.opened, c.tf === '1D').slice(0, 16)} · ${escape(c.tf)}</span>${pnlTxt}</small>
      ${badgeLine}
    </button>`;
  }).join('') || `<p class="dim">${tab === 'inbox' ? '没有待核对练习。完成新练习或导入练习 JSON 后会出现在这里。' : '没有匹配案例。可清空筛选、录入实盘或导入 JSON。'}</p>`;

  $('list').querySelectorAll('button.item').forEach(b => b.onclick = () => {
    setMobListOpen(false);
    review(subset[b.dataset.index]);
  });
}

function switchTab(nextTab, targetCase = null) {
  drill = null;
  document.body.classList.remove('blind');
  tab = nextTab;
  document.body.classList.toggle('stats-view', tab === 'stats');
  if (tab === 'stats') {
    renderNav();
    renderStatsView();
    return;
  }
  syncFilterOptions();
  renderSidebar();
  const subset = visible();
  const pick = targetCase && subset.includes(targetCase) ? targetCase : subset[0];
  review(pick);
}

// ==================== 图表与形态指纹 ====================
function resetChart() {
  if (chart) chart.remove();
  chart = null;
  chartSeries = null;
  $('quotes').textContent = '';
  $('fingerprint').innerHTML = '';
}

function plot(bars, c, marks, levels, blind = false, focus = null) {
  resetChart();
  if (!Array.isArray(bars) || !bars.length) return;
  const L = window.LightweightCharts, daily = c.tf === '1D', ct = holdingChartTheme();
  const stamp = t => blind ? '第 ' + (t / 86400 - 10000) + ' 根' : dt(t, daily).slice(0, 16);
  const at = i => blind ? (10000 + i - drill.path.past.length + 1) * 86400 : bars[i][0];
  chart = L.createChart($('chart'), {
    autoSize: true,
    layout: {background: {color: ct.bg}, textColor: ct.ink, fontSize: 11},
    grid: {vertLines: {color: ct.grid}, horzLines: {color: ct.grid}},
    timeScale: {
      timeVisible: !daily, secondsVisible: false, rightOffset: 3, borderColor: ct.border,
      tickMarkFormatter: t => blind ? 'T' + (t / 86400 - 10000) : daily ? dt(t, true) : dt(t).slice(5, 16),
    },
    localization: {timeFormatter: stamp},
    rightPriceScale: {borderColor: ct.border},
  });
  const price = bars.at(-1)[4], precision = Math.min(10, Math.max(2, 4 - Math.floor(Math.log10(price))));
  const series = chartSeries = chart.addSeries(L.CandlestickSeries, {
    upColor: ct.up, downColor: ct.down, borderVisible: false,
    wickUpColor: ct.up, wickDownColor: ct.down,
    priceFormat: {type: 'price', precision, minMove: 10 ** (-precision)},
  });
  const data = bars.map((b, i) => ({time: at(i), open: b[1], high: b[2], low: b[3], close: b[4]}));
  series.setData(data);
  for (const [period, shade] of [[20, '#dbaa5a'], [60, '#779ce8'], [120, '#c4a5ff']]) {
    if (data.length < period) continue;
    const line = chart.addSeries(L.LineSeries, {color: shade, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false});
    let sum = 0;
    const pts = [];
    for (let i = 0; i < data.length; i++) {
      sum += data[i].close;
      if (i >= period) sum -= data[i - period].close;
      if (i >= period - 1) pts.push({time: data[i].time, value: sum / period});
    }
    line.setData(pts);
  }
  for (const [value, title, shade] of levels) if (value > 0)
    series.createPriceLine({price: value, title, color: shade, lineWidth: 1, lineStyle: 2, axisLabelVisible: true});
  if (marks.length) L.createSeriesMarkers(series, marks);
  const update = b => { $('quotes').textContent = stamp(b.time) + '　开 ' + px(b.open) + '　高 ' + px(b.high) + '　低 ' + px(b.low) + '　收 ' + px(b.close); };
  const fallback = focus ? data[Math.min(data.length - 1, Math.max(0, focus.to))] : data.at(-1);
  if (fallback) update(fallback);
  chart.subscribeCrosshairMove(p => update(p.seriesData.get(series) || fallback));
  if (focus) chart.timeScale().setVisibleLogicalRange(focus);
  else chart.timeScale().setVisibleLogicalRange({from: Math.max(0, bars.length - 100), to: bars.length + 4});
}

function renderFingerprint(c) {
  const f = featOf(c);
  if (!f) { $('fingerprint').innerHTML = ''; return; }
  const pills = [
    `<span class="dim">入场前因果特征：</span>`,
    `<span class="pill accent">${escape(f.envKey)}</span>`,
    ...f.structTags.map(t => `<span class="pill dim">${escape(t)}</span>`),
    ...(f.allLabels.length
      ? f.allLabels.map(s => `<span class="pill up">${escape(s)}</span>`)
      : ['<span class="pill dim">无自动触发信号</span>']),
    `<span class="dim">区间分位 ${(f.pos20 * 100).toFixed(0)}% · 效率 ${(f.efficiency20 * 100).toFixed(0)}% · 波动比 ${f.volRatio.toFixed(2)}</span>`,
  ];
  $('fingerprint').innerHTML = pills.join('');
}

// ==================== 待核对队列操作条 ====================
function renderCurationBar(c) {
  if (tab !== 'inbox' || !c) { $('curationBar').innerHTML = ''; return; }
  const rec = Q.scorePracticeCandidate(c);
  const st = statusOf(c);
  const m = note(c);
  const r = Q.caseR(c);
  $('curationBar').innerHTML = `<div class="panel curation-box">
    <div class="row between">
      <div class="row">
        <b>人工核对入库</b>
        ${rec.badges.length
          ? rec.badges.map(b => `<span class="pill ${b.tone}">${escape(b.text)}</span>`).join('')
          : '<span class="pill dim">常规练习样本</span>'}
        ${r != null ? `<span class="pill ${color(r)}">${signed(r, 2)}R</span>` : ''}
      </div>
      <span class="dim">推荐分 ${rec.score} · 入库后将参与实盘 RAG 匹配与胜率统计</span>
    </div>
    <div class="fields gap" style="margin-bottom:6px">
      <label class="field" style="max-width:155px">入库分类
        <select id="curTag">${Q.DEFAULT_TAGS.map(t => `<option ${(m.tag || (rec.recommended ? '高价值复盘' : '精选练习')) === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
      </label>
      <label class="field" style="max-width:180px">质量定性（选填）
        <select id="curQuality"><option value="">暂不定性</option>${Q.QUALITY_OPTIONS.map(q => `<option value="${q.id}" ${Q.quadrantOf(m) === q.id ? 'selected' : ''}>${q.label}</option>`).join('')}</select>
      </label>
      <label class="field">入库理由 / 核心教训（供下次 RAG 提醒）
        <input id="curNote" value="${escape(m.text || '')}" placeholder="例如：突破前高未站稳就追单，回吐全部利润…">
      </label>
    </div>
    <div class="row between">
      <small class="dim">原练习备注：${escape(c.note || '无')}</small>
      <div class="row">
        ${st === 'skipped' ? button('curRestore', '退回待核对') : button('curSkip', '✕ 跳过（下一题）')}
        ${button('curApprove', '✓ 收入题库（下一题）', 'ok')}
      </div>
    </div>
  </div>`;

  const advanceNext = (targetId) => {
    const before = visible();
    const pos = before.findIndex(x => x.id === targetId);
    renderSidebar();
    const after = visible();
    review(after[Math.min(pos, after.length - 1)] || after[0] || null);
  };

  $('curApprove').onclick = () => {
    setCuration(c.id, 'approved');
    setNote(c.id, {tag: $('curTag').value, quadrant: $('curQuality').value, quality: $('curQuality').value, text: $('curNote').value.trim()});
    $('status').textContent = `已将 ${c.sym} (${dt(c.opened, c.tf === '1D').slice(0, 10)}) 收入精选题库。`;
    advanceNext(c.id);
  };
  if ($('curSkip')) {
    $('curSkip').onclick = () => {
      setCuration(c.id, 'skipped');
      if ($('curNote').value.trim()) setNote(c.id, {text: $('curNote').value.trim()});
      else save();
      $('status').textContent = `已跳过 ${c.sym}，随时可在「已跳过」中恢复。`;
      advanceNext(c.id);
    };
  }
  if ($('curRestore')) {
    $('curRestore').onclick = () => {
      setCuration(c.id, 'pending');
      save();
      advanceNext(c.id);
    };
  }
}

// ==================== 案例复盘主界面 ====================
function review(c, summary = '') {
  drill = null;
  current = c;
  $('decision').oninput = null;
  document.body.classList.remove('blind');
  $('decision').innerHTML = summary;
  renderSidebar();

  if (!c) {
    resetChart();
    $('headline').innerHTML = '<h2>选择案例、录入实盘或导入本地记录</h2>';
    for (const id of ['curationBar', 'review', 'controls', 'caption', 'similarPanel']) $(id).innerHTML = '';
    return;
  }

  const live = c.source === 'live', daily = c.tf === '1D';
  resolution = live ? '15m' : c.tf;
  const st = statusOf(c);

  const actionBtns = [
    live ? button('editLiveBtn', '编辑成交') : '',
    live ? button('copyMdBtn', '复制 Markdown') : '',
    live ? button('copyAiBtn', '复制 AI 指令') : '',
    (!live && st === 'approved') ? button('demoteBtn', '移回待核对') : '',
    button('train', '重练这笔', 'primary'),
  ].filter(Boolean).join('');

  $('headline').innerHTML = `<div class="row between">
    <div>
      <h2>${escape(c.sym)} <span class="${color(c.dir)}">${side(c)}单</span>
        <span class="pill ${live ? 'purple' : 'accent'}">${live ? '实盘真题' : (st === 'approved' ? '练习精选' : '待核对练习')}</span>
        ${c.flagged ? '<span class="pill warn">⭐ 错题局</span>' : ''}
      </h2>
      <div class="dim">${dt(c.opened, daily)} → ${dt(c.closed, daily)} · 持仓 ${durTxt(c.closed - c.opened)} · 北京时间</div>
    </div>
    <div class="row">${actionBtns}</div>
  </div>`;

  $('train').onclick = () => start(c);
  if ($('editLiveBtn')) $('editLiveBtn').onclick = () => openLiveModal(c);
  if ($('copyMdBtn')) $('copyMdBtn').onclick = () => copyText(Q.buildLiveMarkdown(c, note(c), featOf(c)), '已复制 Markdown 复盘卡到剪贴板');
  if ($('copyAiBtn')) $('copyAiBtn').onclick = () => copyText(Q.buildAiReviewPrompt(c, note(c), featOf(c)), '已复制 AI 深度复盘指令到剪贴板');
  if ($('demoteBtn')) $('demoteBtn').onclick = () => {
    setCuration(c.id, 'pending');
    save();
    $('status').textContent = `已将 ${c.sym} 移回待核对队列。`;
    renderSidebar();
    review(visible()[0] || null);
  };

  renderCurationBar(c);

  $('controls').innerHTML = `<div class="row">
    ${live ? `${c.minutes?.length ? button('m1', '1 分钟') : ''}${button('m15', '15 分钟')}${button('h1', '1 小时')}` : `<span class="pill">${escape(c.tf)}</span>`}
    <small><span class="warn">MA20</span>　<span class="accent">MA60</span>　<span style="color:var(--purple)">MA120</span></small>
  </div>
  <div class="row">${button('entry', '开仓')}${button('exit', '平仓')}${button('whole', '全程')}</div>`;

  function show(where) {
    const has1m = live && Array.isArray(c.minutes) && c.minutes.length > 0;
    const bars = live
      ? (resolution === '1m' && has1m ? c.minutes : resolution === '1h' ? H.groupBars(has1m ? c.minutes : c.bars, 3600) : (has1m ? H.group15(c.minutes) : c.bars))
      : c.bars;
    if (live) {
      for (const [id, tfVal] of [['m1', '1m'], ['m15', '15m'], ['h1', '1h']]) {
        $(id)?.classList.toggle('active', resolution === tfVal);
      }
    }
    const idx = t => bars.findLastIndex(b => b[0] <= t);
    const a = idx(c.opened), z = idx(c.closed), margin = live ? 18 : 8;
    const legs = c.legs?.length ? c.legs : [{t: c.opened, role: '开'}, {t: c.closed, role: '平'}];
    const seen = new Set(), markers = [];
    for (const leg of legs) {
      const i = idx(leg.t), role = String(leg.role), k = i + role;
      if (i < 0 || seen.has(k)) continue;
      seen.add(k);
      const buy = (role === '开' || role === '加') === (c.dir === 1);
      markers.push({time: bars[i][0], color: buy ? '#49d6ad' : '#ff8794', position: buy ? 'belowBar' : 'aboveBar', shape: buy ? 'arrowUp' : 'arrowDown', text: role});
    }
    const range = where === 'all'
      ? {from: Math.max(0, a - 36), to: Math.max(z + margin, a + 48)}
      : {from: Math.max(0, (where === 'entry' ? a : z) - 68), to: (where === 'entry' ? a : z) + 24};
    const lvls = [[c.avg, live ? '开均' : '首开', '#8dbbfd'], [c.exit, '平', '#eeb366']];
    if (c.stop > 0) lvls.push([c.stop, '止损', '#ff8794']);
    plot(bars, c, markers.sort((x, y) => x.time - y.time), lvls, false, range);
    renderFingerprint(c);
    $('caption').textContent = live
      ? '币安 USDⓈ-M 成交价 K 线 · 北京时间 · 箭头按成交时刻定位，水平线标均价。' + (c.legs?.length ? '同根同类成交合并标记。' : '成交卡没有逐笔路径。')
      : '练习原始 K 线 · 箭头标开、加、减、平，水平线标首开和末次退出。';
  }

  if (live) {
    if ($('m1')) $('m1').onclick = () => { resolution = '1m'; show(c.closed - c.opened > 10800 ? 'entry' : 'all'); };
    $('m15').onclick = () => { resolution = '15m'; show('all'); };
    $('h1').onclick = () => { resolution = '1h'; show('all'); };
  }
  for (const id of ['entry', 'exit', 'whole']) $(id).onclick = () => show(id === 'whole' ? 'all' : id);
  show('all');

  renderReviewSection(c, live, daily);
  renderSimilarPanel(c);
  if ($('again')) $('again').onclick = () => start(c);
}

function renderReviewSection(c, live, daily) {
  const m = note(c);
  const r = Q.caseR(c);
  const cl = m.checklist || {};
  const of = m.orderflow || {};
  const ref = m.reflection || {};
  const options = ['高价值复盘', '典型行情', '典型错误', '精选练习', '历史练习'];

  const passN = Q.CHECKLIST_ITEMS.filter(i => cl[i.id] === true).length;
  const failN = Q.CHECKLIST_ITEMS.filter(i => cl[i.id] === false).length;

  const qualityBlock = `<div class="panel">
    <div class="row between">
      <h3>交易概览与质量定性</h3>
      <div class="row">
        <small class="dim">分类</small>
        <select id="category" aria-label="修改分类">${options.map(k => `<option ${tag(c) === k ? 'selected' : ''}>${k}</option>`).join('')}</select>
      </div>
    </div>
    <div class="stats">
      ${stat(live ? '开仓均价' : '首笔价格', px(c.avg))}
      ${stat(live ? '平仓均价' : '末次退出', px(c.exit))}
      ${live ? stat('最大数量', px(c.qty)) : stat('原始止损', px(c.stop))}
      ${stat(live ? '记录盈亏 · U' : '模拟毛盈亏', signed(c.pnl), color(c.pnl))}
      ${stat('原计划风险 1R', c.plan > 0 ? fmt(c.plan) : '未知')}
      ${stat('盈亏 / 风险', r != null ? signed(r, 2) + 'R' : '未知', color(r))}
    </div>
    <div class="quality-row" id="qualityRow">
      ${Q.QUALITY_OPTIONS.map(q => `<button type="button" class="q-btn ${q.tone} ${Q.quadrantOf(m) === q.id ? 'active' : ''}" data-q="${q.id}">${q.label}</button>`).join('')}
    </div>
  </div>`;

  const liveChecklistBlock = live ? `<div class="panel">
    <div class="row between">
      <h3>开仓前四关检查清单（点击切换：未评 → ✓合规 → ✕跳过/违规）</h3>
      <span class="pill ${failN ? 'down' : passN ? 'up' : 'dim'}" id="clSummary">合规 ${passN}/${Q.CHECKLIST_ITEMS.length} · 违规 ${failN}</span>
    </div>
    <div class="checklist-grid" id="checklistGrid">
      ${Q.CHECKLIST_ITEMS.map(item => {
        const v = cl[item.id];
        const cls = v === true ? 'pass' : v === false ? 'fail' : '';
        const stTxt = v === true ? '✓ 合规' : v === false ? '✕ 违规/跳过' : '○ 未评';
        return `<button type="button" class="cl-item ${cls}" data-cl="${item.id}">
          <span><small class="dim">${item.gate}</small><br>${escape(item.label)}</span>
          <span class="cl-state">${stTxt}</span>
        </button>`;
      }).join('')}
    </div>
    <details class="gap" ${Object.values(of).some(Boolean) ? 'open' : ''}>
      <summary>CoinGlass 订单流与心态快照（选填）</summary>
      <div class="of-grid">
        <label class="field">开仓前心态 (1–5)
          <select id="ofMood">${['', '1', '2', '3', '4', '5'].map(v => `<option value="${v}" ${String(of.mood || '') === v ? 'selected' : ''}>${v ? v + ' / 5' : '未填'}</option>`).join('')}</select>
        </label>
        <label class="field">聚合持仓 OI
          <select id="ofOi">${['', '上升', '走平', '下降'].map(v => `<option value="${v}" ${(of.oi || '') === v ? 'selected' : ''}>${v || '未填'}</option>`).join('')}</select>
        </label>
        <label class="field">聚合现货 CVD
          <select id="ofSpotCvd">${['', '上升', '走平', '下降', '背离'].map(v => `<option value="${v}" ${(of.spotCvd || '') === v ? 'selected' : ''}>${v || '未填'}</option>`).join('')}</select>
        </label>
        <label class="field">聚合合约 CVD
          <select id="ofPerpCvd">${['', '上升', '走平', '下降'].map(v => `<option value="${v}" ${(of.perpCvd || '') === v ? 'selected' : ''}>${v || '未填'}</option>`).join('')}</select>
        </label>
        <label class="field">信号 K 主动 Δ
          <select id="ofDelta">${['', '买多(Δ>0)', '卖多(Δ<0)', '均衡'].map(v => `<option value="${v}" ${(of.delta || '') === v ? 'selected' : ''}>${v || '未填'}</option>`).join('')}</select>
        </label>
        <label class="field">多空人数比 / 备注
          <input id="ofLs" value="${escape(of.lsRatio || '')}" placeholder="如 1.85">
        </label>
      </div>
    </details>
  </div>` : '';

  const notesBlock = `<div class="grid">
    <div class="panel">
      <h3>当时的判断与关键问题</h3>
      <p>${escape(c.note) || '暂无原始备注。'}</p>
      <p class="accent">${escape(c.question || '当时持有或离场的依据是什么？')}</p>
      ${live ? '<small>无法从最大数量和价格高点推算实际账户回吐。</small>' : ''}
      ${c.legs?.length ? `<details class="gap"><summary>成交明细 · ${c.legs.length}</summary>${c.legs.map(l => `<p>${dt(l.t, daily)}　${escape(l.role)}　${px(l.price)}${l.qty ? ' × ' + px(l.qty) : ''}</p>`).join('')}</details>` : ''}
    </div>
    <div class="panel">
      <div class="row between"><h3>结构化复盘（下次 RAG 检索优先展示）</h3><small id="saved">自动保存 · 已盲练 ${runs(c).length} 次</small></div>
      <label class="field">做得好的 1 个点<input id="refGood" value="${escape(ref.good || '')}" placeholder="值得固化的执行习惯…"></label>
      <label class="field gap">最核心的 1–2 个问题（对应清单）<input id="refProblem" value="${escape(ref.problem || '')}" placeholder="例如：跳过冷却期、阻力位贴脸追多…"></label>
      <label class="field gap">下次遇到相同盘面的明确动作<input id="refNext" value="${escape(ref.nextAction || '')}" placeholder="如果……，就……"></label>
      <label class="field gap">自由复盘笔记<textarea id="memo" rows="2" placeholder="触发点、继续持有的证据、盘面细节…">${escape(m.text || '')}</textarea></label>
    </div>
  </div>`;

  $('review').innerHTML = qualityBlock + liveChecklistBlock + notesBlock;
  if (live) showEquity(c);

  // 绑定所有复盘自动保存事件
  const markSaved = () => {
    $('saved').textContent = save() ? '已保存到本机 · 已盲练 ' + runs(c).length + ' 次' : '暂存中，请备份';
    renderSidebar();
  };

  $('category').onchange = () => { progress.notes[c.id] = {...note(c), tag: $('category').value}; markSaved(); };

  $('qualityRow').querySelectorAll('[data-q]').forEach(b => b.onclick = () => {
    const nextQ = Q.quadrantOf(note(c)) === b.dataset.q ? '' : b.dataset.q;
    progress.notes[c.id] = {...note(c), quadrant: nextQ, quality: nextQ};
    $('qualityRow').querySelectorAll('[data-q]').forEach(x => x.classList.toggle('active', x.dataset.q === nextQ));
    markSaved();
  });

  if (live && $('checklistGrid')) {
    $('checklistGrid').querySelectorAll('[data-cl]').forEach(b => b.onclick = () => {
      const id = b.dataset.cl;
      const curCl = {...(note(c).checklist || {})};
      const curV = curCl[id];
      if (curV === undefined) curCl[id] = true;
      else if (curV === true) curCl[id] = false;
      else delete curCl[id];
      progress.notes[c.id] = {...note(c), checklist: curCl};
      const v = curCl[id];
      b.classList.toggle('pass', v === true);
      b.classList.toggle('fail', v === false);
      b.querySelector('.cl-state').textContent = v === true ? '✓ 合规' : v === false ? '✕ 违规/跳过' : '○ 未评';
      const pN = Q.CHECKLIST_ITEMS.filter(i => curCl[i.id] === true).length;
      const fN = Q.CHECKLIST_ITEMS.filter(i => curCl[i.id] === false).length;
      const sumEl = $('clSummary');
      sumEl.textContent = `合规 ${pN}/${Q.CHECKLIST_ITEMS.length} · 违规 ${fN}`;
      sumEl.className = 'pill ' + (fN ? 'down' : pN ? 'up' : 'dim');
      markSaved();
    });

    const saveOf = () => {
      progress.notes[c.id] = {
        ...note(c),
        orderflow: {
          mood: $('ofMood').value ? Number($('ofMood').value) : '',
          oi: $('ofOi').value,
          spotCvd: $('ofSpotCvd').value,
          perpCvd: $('ofPerpCvd').value,
          delta: $('ofDelta').value,
          lsRatio: $('ofLs').value.trim(),
        },
      };
      markSaved();
    };
    for (const id of ['ofMood', 'ofOi', 'ofSpotCvd', 'ofPerpCvd', 'ofDelta', 'ofLs']) $(id).oninput = $(id).onchange = saveOf;
  }

  const saveRef = () => {
    progress.notes[c.id] = {
      ...note(c),
      text: $('memo').value,
      reflection: {good: $('refGood').value, problem: $('refProblem').value, nextAction: $('refNext').value},
    };
    markSaved();
  };
  for (const id of ['refGood', 'refProblem', 'refNext', 'memo']) $(id).oninput = saveRef;
}

// ==================== 历史相似题（历史镜像统一引擎联动面板） ====================
function renderSimilarPanel(c) {
  const host = $('similarPanel');
  if (!host) return;
  if (!c || tab === 'inbox') { host.innerHTML = ''; return; }
  const entryBars = Q.extractEntryBars(c);
  if (entryBars.length < 4) { host.innerHTML = ''; return; }
  const tf = c.source === 'live' ? '15m' : (c.tf || '1D');

  if (typeof window.MirrorDrawer?.renderInlinePanel === 'function') {
    window.MirrorDrawer.renderInlinePanel(host, {
      mode: 'holding',
      sym: c.sym,
      tf,
      tfMode: c.source === 'live' ? 'family' : 'exact',
      bars: entryBars,
      barIdx: entryBars.length - 1,
      t0: c.opened,
      dir: simDirMode === 'same' ? c.dir : 0,
      excludeId: c.id,
      blind: false,
      revealed: true,
      autoRun: true,
      onOpenCase: targetId => {
        const target = cases.get(targetId);
        if (target) switchTab(target.source === 'live' && tab === 'workbench' ? 'workbench' : 'bank', target);
      },
      onDrillCase: targetId => {
        const target = cases.get(targetId);
        if (!target) return;
        current = target;
        tab = target.source === 'live' ? 'workbench' : 'bank';
        if (typeof start === 'function') start(target);
        else if (typeof switchTab === 'function') switchTab(tab, target);
      },
    });
    return;
  }

  // 无 MirrorDrawer 时的优雅回退（仍通过 QBankCore → RetrievalCore 统一打分，移除旧“胜率”误导口径）
  const res = Q.searchSimilar(entryBars, [...cases.values()], {
    dir: simDirMode === 'same' ? c.dir : 0,
    source: simSourceMode,
    queryTf: tf,
    tfMode: 'family',
    topK: 6,
    minScore: 45,
    progress,
    excludeId: c.id,
    manualTags: c.entryTags || [],
    featureCache: featCache,
    onlyApproved: false,
  });

  host.innerHTML = `<div class="panel">
    <div class="row between">
      <div>
        <h3>历史镜像（K 线形态 + 结构相似对照）</h3>
        <small class="dim">从同级周期族的 ${res.poolSize} 笔有效案例中，按入场前严格因果特征匹配</small>
      </div>
      <div class="row">
        <button type="button" id="simDirBtn">${simDirMode === 'same' ? '仅同方向(' + side(c) + ')' : '双向匹配'}</button>
        <select id="simSrcSel" aria-label="相似案例范围">
          <option value="all" ${simSourceMode === 'all' ? 'selected' : ''}>全部案例</option>
          <option value="live" ${simSourceMode === 'live' ? 'selected' : ''}>仅实盘</option>
          <option value="practice" ${simSourceMode === 'practice' ? 'selected' : ''}>仅练习</option>
        </select>
      </div>
    </div>
    ${res.matches.length ? `
      <div class="sim-grid" style="margin-top:10px">
        ${res.matches.map((m, idx) => {
          const mc = m.case, mm = note(mc), mr = Q.caseR(mc);
          const mq = Q.quadrantOf(mm);
          const qInfo = mq ? Q.QUALITY_MAP[mq] : null;
          const lesson = mm.reflection?.nextAction || mm.reflection?.problem || mm.text || mc.question || mc.note || '';
          const tierLbl = m.score >= 82 ? '高度相似' : (m.score >= 68 ? '相似' : '弱相似');
          return `<div class="sim-card">
            <div class="row between">
              <span><b>${escape(mc.sym)}</b> <span class="${color(mc.dir)}">${side(mc)}</span> <span class="pill ${mc.source === 'live' ? 'purple' : 'accent'}">${mc.source === 'live' ? '实盘' : '练习'}</span></span>
              <span class="sim-score">${tierLbl}</span>
            </div>
            <small>${dt(mc.opened, mc.tf === '1D').slice(0, 16)} · ${escape(mc.tf)} · ${Number.isFinite(mc.pnl) ? `<b class="${color(mc.pnl)}">${mc.source === 'live' ? signed(mc.pnl) + 'U' : (mr != null ? signed(mr, 2) + 'R' : signed(mc.pnl, 0) + 'U')}</b>` : '未知'} ${qInfo ? `<span class="pill ${qInfo.tone}">${qInfo.short}</span>` : ''}</small>
            <div class="row" style="gap:4px">${(m.reasons || []).map(r => `<span class="pill dim">${escape(r)}</span>`).join('')}</div>
            ${lesson ? `<small style="color:var(--ink)">${escape(String(lesson).slice(0, 88))}</small>` : ''}
            <div class="row" style="margin-top:auto;padding-top:4px">
              <button type="button" data-sim-open="${idx}">查看复盘</button>
              <button type="button" class="primary" data-sim-drill="${idx}">盲练此题</button>
            </div>
          </div>`;
        }).join('')}
      </div>` : `<p class="dim gap">同级周期族中暂无高相似历史案例。</p>`}
  </div>`;

  $('simDirBtn').onclick = () => { simDirMode = simDirMode === 'same' ? 'any' : 'same'; renderSimilarPanel(c); };
  $('simSrcSel').onchange = () => { simSourceMode = $('simSrcSel').value; renderSimilarPanel(c); };
  host.querySelectorAll('[data-sim-open]').forEach(b => b.onclick = () => {
    const target = res.matches[b.dataset.simOpen].case;
    switchTab(target.source === 'live' && tab === 'workbench' ? 'workbench' : 'bank', target);
  });
  host.querySelectorAll('[data-sim-drill]').forEach(b => b.onclick = () => {
    const target = res.matches[b.dataset.simDrill].case;
    start(target);
  });
}

// ==================== 胜率统计仪表板 ====================
function renderStatsView() {
  const ct = counts();
  const st = Q.computeStats([...cases.values()], progress, statsFilter, featCache);
  const o = st.overall;

  const tfs = [...new Set(ct.bank.map(c => c.tf).filter(Boolean))].sort();
  const meter = wr => wr == null ? '—' : `<span class="bar-meter"><i class="${wr < 0.5 ? 'low' : ''}" style="width:${Math.round(wr * 100)}%"></i></span><b>${pct(wr)}</b>`;

  const makeTable = (title, rows, emptyMsg = '暂无样本') => {
    if (!rows.length) return `<div class="panel"><h3>${title}</h3><p class="dim">${emptyMsg}</p></div>`;
    return `<div class="panel">
      <h3>${title} <small class="dim">（点击行可下钻到精选题库）</small></h3>
      <div class="table-wrap"><table class="stat-tbl">
        <thead><tr><th>维度</th><th class="num">题数</th><th class="num">胜 / 负</th><th>胜率</th><th class="num">平均 R</th><th class="num">盈亏比 R</th><th class="num">实盘 U</th></tr></thead>
        <tbody>${rows.map((row, idx) => `<tr class="clickable" data-tbl="${escape(title)}" data-row="${idx}">
          <td><b>${escape(row.label)}</b></td>
          <td class="num">${row.total}</td>
          <td class="num"><span class="up">${row.wins}</span> / <span class="down">${row.losses}</span></td>
          <td>${meter(row.winRate)}</td>
          <td class="num ${color(row.avgR)}">${row.avgR != null ? signed(row.avgR, 2) + 'R' : '—'}</td>
          <td class="num">${row.payoffR != null ? row.payoffR.toFixed(2) : '—'}</td>
          <td class="num ${color(row.livePnl)}">${row.liveCount ? signed(row.livePnl) : '—'}</td>
        </tr>`).join('')}</tbody>
      </table></div>
    </div>`;
  };

  // 盲练首次作答进步统计
  const seen = new Set();
  const firstRuns = progress.runs.slice().reverse().filter(r => {
    if (!cases.has(r.id) || seen.has(r.id)) return false;
    seen.add(r.id);
    return !r.pass;
  });
  const drillAvgMe = firstRuns.length ? firstRuns.reduce((a, r) => a + r.me, 0) / firstRuns.length : null;
  const drillAvgFx = firstRuns.length ? firstRuns.reduce((a, r) => a + r.fixed, 0) / firstRuns.length : null;

  $('statsView').innerHTML = `
    <div class="panel">
      <div class="row between">
        <div>
          <h2>题库基础胜率与自我复盘统计</h2>
          <small class="dim">仅统计已正式入库的题目（实盘真题 + 人工核对入库的练习精选）。实盘资金与模拟练习分口径展示。</small>
        </div>
        <div class="row">
          <select id="stSrc">
            <option value="all" ${statsFilter.source === 'all' ? 'selected' : ''}>全部题库 (${ct.bank.length})</option>
            <option value="live" ${statsFilter.source === 'live' ? 'selected' : ''}>仅实盘真题 (${ct.live.length})</option>
            <option value="practice" ${statsFilter.source === 'practice' ? 'selected' : ''}>仅练习精选 (${ct.bank.length - ct.live.length})</option>
          </select>
          <select id="stDir">
            <option value="0" ${statsFilter.dir === 0 ? 'selected' : ''}>多空全部</option>
            <option value="1" ${statsFilter.dir === 1 ? 'selected' : ''}>仅做多</option>
            <option value="-1" ${statsFilter.dir === -1 ? 'selected' : ''}>仅做空</option>
          </select>
          <select id="stTf">
            <option value="">全部周期</option>
            ${tfs.map(t => `<option value="${escape(t)}" ${statsFilter.tf === t ? 'selected' : ''}>${escape(t)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="stats gap">
        ${stat('题库总样本', `${o.total} 题`, 'accent')}
        ${stat('综合胜率', pct(o.winRate), o.winRate != null ? (o.winRate >= 0.5 ? 'up' : 'down') : '')}
        ${stat('胜 / 负', `${o.wins} 胜 / ${o.losses} 负`)}
        ${stat('平均 R（有1R样本）', o.avgR != null ? signed(o.avgR, 2) + 'R' : '—', color(o.avgR))}
        ${stat('盈亏比 / PF (R)', `${o.payoffR != null ? o.payoffR.toFixed(2) : '—'} / ${o.profitFactorR != null ? o.profitFactorR.toFixed(2) : '—'}`)}
        ${stat('实盘净盈亏（独立口径）', o.liveCount ? signed(o.livePnl) + ' U' : '—', color(o.livePnl))}
        ${stat('实盘清单合规率', st.liveCheckedCount ? `${pct(st.complianceRate)} (${st.liveCompliantCount}/${st.liveCheckedCount})` : '待自评')}
        ${stat('盲练首次平均 R', drillAvgMe != null ? `${signed(drillAvgMe, 2)}R (固定 ${signed(drillAvgFx, 2)}R)` : '尚未盲练')}
      </div>
      ${ct.pending.length ? `<div class="row between gap" style="padding-top:8px;border-top:1px solid var(--line)">
        <small class="warn">待核对队列中还有 <b>${ct.pending.length}</b> 道练习（其中 <b>${ct.recommended.length}</b> 道高价值推荐），人工核对入库后可让胜率统计和 RAG 匹配更完整。</small>
        <button type="button" class="primary" id="stGoInbox">前往人工核对入库 →</button>
      </div>` : ''}
    </div>

    <div class="stats-grid-2">
      ${makeTable('按来源统计', st.bySource)}
      ${makeTable('按方向统计', st.byDir)}
      ${makeTable('按市场环境（MA120 因果自动提取）', st.byEnv)}
      ${makeTable('按交易质量四象限', st.byQuality)}
      ${makeTable('按入场形态 / 信号（自动 + 手工）', st.bySignal)}
      ${makeTable('按周期与分类标签', [...st.byTf, ...st.byTag])}
    </div>
    ${makeTable('实盘开仓清单违规归因（在实盘工作台勾选「✕ 违规/跳过」后自动统计）', st.byChecklistViolation, '尚未在实盘工作台标记任何清单违规项。去「实盘工作台」逐笔勾选四关清单即可自动归因最亏钱的违规动作。')}
  `;

  $('stSrc').onchange = () => { statsFilter.source = $('stSrc').value; renderStatsView(); };
  $('stDir').onchange = () => { statsFilter.dir = Number($('stDir').value); renderStatsView(); };
  $('stTf').onchange = () => { statsFilter.tf = $('stTf').value; renderStatsView(); };
  if ($('stGoInbox')) $('stGoInbox').onclick = () => switchTab('inbox');

  const tableMap = {
    '按来源统计': st.bySource,
    '按方向统计': st.byDir,
    '按市场环境（MA120 因果自动提取）': st.byEnv,
    '按交易质量四象限': st.byQuality,
    '按入场形态 / 信号（自动 + 手工）': st.bySignal,
    '按周期与分类标签': [...st.byTf, ...st.byTag],
    '实盘开仓清单违规归因（在实盘工作台勾选「✕ 违规/跳过」后自动统计）': st.byChecklistViolation,
  };

  $('statsView').querySelectorAll('tr.clickable').forEach(tr => tr.onclick = () => {
    const row = tableMap[tr.dataset.tbl]?.[Number(tr.dataset.row)];
    if (!row) return;
    const flt = row.filter || {};
    bankSource = flt.source || statsFilter.source || 'all';
    drilldown = {
      label: row.label,
      fn: c => {
        const m = note(c), f = featOf(c);
        if (flt.dir && c.dir !== flt.dir) return false;
        if (flt.tf && c.tf !== flt.tf) return false;
        if (flt.tag && tag(c) !== flt.tag) return false;
        if (flt.quality) {
          const mq = Q.quadrantOf(m);
          if (flt.quality === 'unrated' ? !!mq : mq !== flt.quality) return false;
        }
        if (flt.env && f?.envKey !== flt.env) return false;
        if (flt.signal) {
          if (flt.signal === '无明显信号') { if (f?.signalIds?.length) return false; }
          else if (!f?.signalIds?.includes(flt.signal)) return false;
        }
        if (flt.violation && m.checklist?.[flt.violation] !== false) return false;
        return true;
      },
    };
    switchTab('bank');
  });
}

// ==================== 账户回吐拆解 ====================
function showEquity(c) {
  const fields = ['起始权益', '持仓期峰值', '全部平仓时', '观察截止时'];
  $('review').insertAdjacentHTML('beforeend', `<details class="panel"><summary>拆开账户回吐 · 填写同一轮的权益快照</summary>
    <p>用含浮盈亏的同一账户权益。无出入金、同一计价单位，重叠持仓合成一轮，只在一张卡记录。观察截止点预先固定，记在笔记里。缺失值留空。</p>
    <div class="fields">${fields.map((name, i) => `<label class="field">${name}<input class="snapshot" type="number" step="any" value="${escape(note(c).snap?.[i])}"></label>`).join('')}</div>
    <p class="accent" id="split"></p></details>`);
  const inputs = [...document.querySelectorAll('.snapshot')];
  const display = () => {
    const [start, top, flat, end] = inputs.map(i => i.value === '' ? null : i.valueAsNumber);
    if (top != null && ((start != null && top < start) || (flat != null && top < flat))) {
      $('split').textContent = '峰值低于起始或平仓权益，请核对时间与口径。'; return;
    }
    $('split').textContent = '持仓期从峰值回落 ' + (top != null && flat != null ? fmt(top - flat) : '未知') +
      ' · 平仓后净变化 ' + (flat != null && end != null ? signed(end - flat) : '未知') +
      ' · 截止收益率 ' + (start > 0 && end != null ? signed((end / start - 1) * 100) + '%' : '未知');
  };
  for (const input of inputs) input.oninput = () => {
    progress.notes[c.id] = {...note(c), snap: inputs.map(i => i.value)}; save(); display();
  };
  display();
}

// ==================== 持仓盲练 ====================
function start(c) {
  try {
    const path = H.exercise(c);
    drill = {path, c, impulse: null, started: Date.now()};
    document.body.classList.remove('stats-view');
    setMobListOpen(false);
    document.body.classList.add('blind');
    $('headline').innerHTML = `<div class="row between"><h2>持仓盲练 <span class="pill">${escape(c.tf)}</span> <span class="${color(c.dir)}">${side(c)}单</span></h2>${button('quit', '中止并返回')}</div>`;
    let quitArmTimer = null;
    $('quit').onclick = () => {
      const qBtn = $('quit');
      if (!drill?.s || !qBtn) {
        if (quitArmTimer) { clearTimeout(quitArmTimer); quitArmTimer = null; }
        review(c);
        return;
      }
      if (qBtn.classList.contains('is-armed')) {
        if (quitArmTimer) { clearTimeout(quitArmTimer); quitArmTimer = null; }
        review(c);
        return;
      }
      qBtn.classList.add('is-armed');
      qBtn.textContent = '确认中止？再点一次';
      if (quitArmTimer) clearTimeout(quitArmTimer);
      quitArmTimer = setTimeout(() => {
        quitArmTimer = null;
        if (qBtn.isConnected) {
          qBtn.classList.remove('is-armed');
          qBtn.textContent = '中止并返回';
        }
      }, 3500);
    };
    $('controls').innerHTML = '<b>模拟入场 ' + px(path.entry) + '</b><small>隐藏品种、日期、原始结果与后续走势</small>';
    $('caption').textContent = c.source === 'live' ? '按成交后下一完整分钟的开盘价重新入场，首根可能不足 15 分钟。观察 96 根。' : '按原判断 K 线收盘重新入场，最多观察 60 根。';
    plot(path.past, c, [], [[path.entry, '入场', '#8dbbfd']], true);
    const prior = c.source === 'live' ? [...cases.values()].filter(x => x.source === 'live' && x.closed < c.opened).sort((a, b) => b.closed - a.closed)[0] : null;
    const recent = prior && c.opened - prior.closed <= 86400;
    const open = c.source === 'live' ? [...cases.values()].filter(x => x.source === 'live' && x.opened < c.opened && x.closed > c.opened).length : 0;
    const defaultStop = c.stop > 0 ? px(c.stop) : '';
    const prev = runs(c).find(r => !r.pass);
    const showMoney = prev ? !prev.money : new Set(progress.runs.filter(r => cases.get(r.id)?.tf === c.tf && !r.pass).map(r => r.id)).size % 2 === 1;
    const field = (id, label, value) => `<label class="field">${label}<input id="${id}" type="number" step="any" value="${value}"></label>`;
    $('decision').innerHTML = `<div class="panel"><h3>这笔机会值得用多少风险？</h3>
      ${recent || open ? `<p class="warn">已收录案例中，${recent ? '距最近一次平仓 ' + Math.floor((c.opened - prior.closed) / 60) + ' 分 ' + ((c.opened - prior.closed) % 60) + ' 秒。' : ''}${open ? '另有 ' + open + ' 笔持仓未平。' : ''} 请先判断是否需要冷静期。</p>` : ''}
      <div class="fields">${field('equity', '模拟本金', 10000)}${field('pct', '首仓风险 %', 1)}${field('stop', '结构止损价', defaultStop)}${field('level', '关键位（选填）', '')}${field('fee', '双边成本 %', .1)}${field('limit', '峰值回吐预算 R', 2)}</div>
      <div id="preview" class="dim"></div>
      <div class="row gap"><label><input id="money" type="checkbox" ${showMoney ? 'checked' : ''}> 显示模拟金额</label>
      ${button('begin', '锁定并开始', 'primary')}${button('pass', '本次不参与')}</div>
      <p class="dim">入场前选定失效位置。金额显示默认交替，可手动切换。1R 为首仓计划损失，含按入场名义价值一次预留的双边成本。训练参数可改，原始成交不变。</p></div>`;
    const makePlan = () => H.plan(path, {
      equity: +$('equity').value, pct: +$('pct').value, stop: +$('stop').value,
      key: $('level').value ? +$('level').value : null, fee: $('fee').value === '' ? NaN : +$('fee').value, limit: +$('limit').value,
    });
    const preview = () => {
      try {
        const p = makePlan();
        $('preview').textContent = '1R = ' + fmt(p.risk) + ' · 数量 ' + px(p.qty) + ' · 名义敞口 / 本金 ' + fmt(p.qty * p.entry / p.equity) + ' 倍';
        $('begin').disabled = false;
      } catch (e) { $('preview').textContent = e.message; $('begin').disabled = true; }
    };
    $('decision').oninput = preview; preview();
    $('pass').onclick = () => finish('放弃');
    $('begin').onclick = () => {
      drill.s = H.begin(makePlan()); drill.money = $('money').checked; drill.started = Date.now();
      $('decision').oninput = null; renderStep();
    };
    window.scrollTo(0, 0);
  } catch (e) { $('status').textContent = e.message; }
}

function renderStep() {
  const {c, path, s, money, impulse} = drill, p = s.p, m = H.metrics(s);
  const amount = x => fmt(x / p.risk) + 'R' + (money ? ' / ' + fmt(x) : '');
  const vis = path.past.concat(path.future.slice(0, s.i));
  $('controls').innerHTML = `<b>第 ${s.i} / ${path.future.length} 根　·　剩余 ${px(s.left * 100)}%</b><small>入场 ${px(p.entry)}　保护 ${px(s.stop)}　${money ? '金额可见' : '只看 R'}</small>`;
  plot(vis, c, [], [[p.entry, '入场', '#8dbbfd'], [s.stop, '保护', '#ff8794'], [p.key, '关键位', '#efbb6b']], true);
  const hit = (p.key && p.dir * (s.price - p.key) >= 0) || m.pnl >= 1.5 * p.risk;
  $('decision').innerHTML = `<div class="panel">
    <div class="stats">${stat('模拟净盈亏', amount(m.pnl), color(m.pnl))}${stat('收盘峰值已回吐', amount(m.back))}
      ${stat('现价到保护位', amount(m.toStop))}${stat('峰值到保护位合计', amount(m.projected), m.over ? 'warn' : '')}</div>
    ${m.over ? `<p class="alert">预计超出回吐预算 ${p.limit}R。先处理剩余风险，再考虑继续持有的理由。</p>` : hit ? '<p class="accent">已到关键位或 +1.5R。下一段凭什么继续持有？</p>' : ''}
    <div class="row">${button('hold', '持有 · 下一根 →', 'primary')}${button('half', '减半并步进')}${button('exitNext', '退出并结算', 'danger')}
      <input type="number" step="any" id="newStop" aria-label="新保护价" style="width:115px" placeholder="新保护价">${button('protect', '收紧保护')}</div>
    <div id="feedback" class="warn"></div>
    <div class="tags"><small>${impulse ? '首次想动 · 第 ' + impulse.i + ' 根 · ' + escape(impulse.why) : '第一次想动仓？'}</small>
    ${impulse ? '' : ['价格', '金额', '风险', '时间'].map(k => `<button type="button" data-why="${k}">${k}</button>`).join('')}</div>
    <div class="tags"><small>当前心理压力</small>${['无', '轻', '明显', '很强'].map((k, i) => `<button type="button" data-stress="${i}" class="${i === drill.stress ? 'active' : ''}">${k}</button>`).join('')}</div>
    <p class="dim">主动减仓按下一根开盘执行，已有保护优先，跳空按更差开盘成交。每次只前进一步（支持方向键 →）。</p></div>`;
  const advance = action => {
    drill.stress = null; H.step(s, path, action);
    if (!s.left) finish('完成'); else renderStep();
  };
  $('hold').onclick = () => advance('hold');
  $('half').onclick = () => advance('half');
  $('exitNext').onclick = () => advance('exit');
  $('protect').onclick = () => {
    try { H.tighten(s, +$('newStop').value); renderStep(); } catch (e) { $('feedback').textContent = e.message; }
  };
  $('decision').querySelectorAll('[data-stress]').forEach(b => b.onclick = () => {
    drill.stress = Number(b.dataset.stress);
    (drill.pressure ??= []).push({i: s.i, score: drill.stress, pnlR: m.pnl / p.risk, backR: m.back / p.risk});
    $('decision').querySelectorAll('[data-stress]').forEach(x => x.classList.toggle('active', x === b));
  });
  $('decision').querySelectorAll('[data-why]').forEach(b => b.onclick = () => {
    drill.impulse = {i: s.i, why: b.dataset.why, pnlR: m.pnl / p.risk}; renderStep();
  });
}

function resultLine(r) {
  if (r.pass) return '选择不参与 · 未计入退出对照';
  return '自主 ' + signed(r.me) + 'R　固定 ' + signed(r.fixed) + 'R　差值 ' + signed(r.me - r.fixed) + 'R';
}

function eventLine(events) {
  return (events || []).map(e => '第 ' + Number(e.i) + ' 根 ' + escape(e.action) + ' @ ' + px(e.price)).join(' → ');
}

function finish(reason) {
  const {s, c, path, money, impulse, started} = drill;
  $('decision').oninput = null;
  const run = {id: c.id, at: Date.now(), pass: reason === '放弃', seconds: Math.round((Date.now() - started) / 1000)};
  if (s) {
    const fixed = H.benchmark(s.p, path);
    Object.assign(run, {
      money, impulse, pressure: drill.pressure || [],
      me: H.metrics(s).pnl / s.p.risk, fixed: H.metrics(fixed).pnl / s.p.risk,
      peak: s.peak / s.p.risk, breaches: s.breaches, plan: s.p, events: s.events, rule: fixed.events, steps: s.i,
    });
  }
  progress.runs.unshift(run); save();
  review(c, `<div class="panel"><div class="row between"><h3>${resultLine(run)}</h3>${button('again', '再练一次')}</div>
    ${s ? `<p>自主峰值 ${signed(run.peak)}R · 至结算回吐 ${fmt(run.peak - run.me)}R · ${s.breaches} 根收盘时预计超预算 · ${impulse ? '第一次想动在第 ' + impulse.i + ' 根，原因是' + impulse.why : '未标记冲动'}</p>
    <div class="dim">自主　${eventLine(run.events)}<br>固定　${eventLine(run.rule)}</div>` : '<p>本题按空仓记录。复核当时是否符合冷静期和风险预算。</p>'}
    <label class="field gap">第一次执行偏差<select id="deviation"><option>未评估</option><option>按规则</option><option>提前动仓</option><option>触发后拖延</option><option>风险超预算</option><option>无独立再入场信号</option></select></label>
  </div>`);
  $('deviation').onchange = () => { run.deviation = $('deviation').value; save(); };
  $('decision').scrollIntoView({block: 'center'});
}

// ==================== 手工录入 / 编辑实盘交易 ====================
function openLiveModal(editCase = null) {
  $('lfErr').textContent = '';
  $('liveModalTitle').textContent = editCase ? `编辑实盘交易 · ${editCase.sym}` : '录入实盘交易';
  $('lfEditId').value = editCase ? editCase.id : '';
  $('lfSym').value = editCase ? editCase.sym : 'SOLUSDT';
  $('lfSym').disabled = !!editCase;
  $('lfDir').value = editCase ? String(editCase.dir) : '1';
  $('lfDir').disabled = !!editCase;
  $('lfTag').value = editCase ? tag(editCase) : '高价值复盘';
  $('lfOpened').value = editCase ? toLocalInput(editCase.opened) : '';
  $('lfOpened').disabled = !!editCase;
  $('lfClosed').value = editCase ? toLocalInput(editCase.closed) : '';
  $('lfClosed').disabled = !!editCase;
  $('lfAvg').value = editCase ? editCase.avg : '';
  $('lfExit').value = editCase ? editCase.exit : '';
  $('lfQty').value = editCase ? editCase.qty : '';
  $('lfPnl').value = editCase && Number.isFinite(editCase.pnl) ? editCase.pnl : '';
  $('lfPlan').value = editCase && editCase.plan > 0 ? editCase.plan : '';
  $('lfStop').value = editCase && editCase.stop > 0 ? editCase.stop : '';
  $('lfNote').value = editCase?.note || '';
  $('lfQuestion').value = editCase?.question || '';
  $('lfSubmit').textContent = editCase ? '保存修改' : '拉取行情并保存';
  $('liveModal').showModal();
}

$('addLive').onclick = () => openLiveModal(null);
$('liveCancel').onclick = $('lfCloseBtn').onclick = () => $('liveModal').close();

$('liveForm').onsubmit = async e => {
  e.preventDefault();
  $('lfErr').textContent = '';
  const editId = $('lfEditId').value;
  const sym = $('lfSym').value.trim().toUpperCase();
  const dir = Number($('lfDir').value);
  const avg = Number($('lfAvg').value), exit = Number($('lfExit').value), qty = Number($('lfQty').value);
  const pnl = $('lfPnl').value === '' ? null : Number($('lfPnl').value);
  const plan = $('lfPlan').value === '' ? null : Number($('lfPlan').value);
  const stop = $('lfStop').value === '' ? null : Number($('lfStop').value);
  const cTag = $('lfTag').value, cNote = $('lfNote').value.trim(), cQuestion = $('lfQuestion').value.trim();

  try {
    if (editId && cases.has(editId)) {
      const updated = H.normalize({...cases.get(editId), avg, exit, qty, pnl, plan, stop, tag: cTag, note: cNote, question: cQuestion, _editedAt: Date.now()});
      await store([updated]);
      cases.set(updated.id, updated);
      featCache.delete(updated.id);
      setNote(updated.id, {tag: cTag});
      $('liveModal').close();
      $('status').textContent = `已更新 ${updated.sym} 成交信息。`;
      review(updated);
      return;
    }
    const opened = parseBjtInput($('lfOpened').value);
    const closed = parseBjtInput($('lfClosed').value);
    if (!Number.isFinite(opened) || !Number.isFinite(closed) || closed < opened) throw Error('请检查开仓和平仓时间');
    $('lfSubmit').disabled = true;
    let marketPatch = null;
    if (local) {
      try {
        $('lfSubmit').textContent = '本地核对分钟线…';
        const res = await fetch('/api/holding-market', {
          method: 'POST', headers: {...headers, 'Content-Type': 'application/json'},
          body: JSON.stringify({sym, opened, closed}),
        });
        if (res.ok) marketPatch = {minutes: await res.json(), dataSource: 'local-binance-1m'};
      } catch {}
    }
    if (!marketPatch) {
      $('lfSubmit').textContent = '在线拉取前后 200 根 15m…';
      const online = await Q.fetchOnlineTradeBars(sym, opened, closed, {padBars: 200});
      marketPatch = {bars: online.bars, dataSource: online.dataSource};
    }
    const item = H.normalize({source: 'live', sym, dir, opened, closed, avg, exit, qty, pnl, plan, stop, tag: cTag, note: cNote, question: cQuestion, ...marketPatch});
    await store([item]);
    cases.set(item.id, item);
    featCache.delete(item.id);
    setCuration(item.id, 'approved');
    save();
    $('liveModal').close();
    $('status').textContent = `已录入实盘真题：${item.sym} ${side(item)}单，并同步进入题库。`;
    switchTab('workbench', item);
  } catch (err) {
    $('lfErr').textContent = err.message;
  } finally {
    $('lfSubmit').disabled = false;
    $('lfSubmit').textContent = editId ? '保存修改' : '拉取行情并保存';
  }
};

// ==================== 工具栏：盲练记录 / 导入 / 备份 / 复制 ====================
async function copyText(text, okMsg) { await MS.copyText(text); $('status').textContent = okMsg; }

$('history').onclick = () => {
  const attempts = progress.runs.filter(r => cases.has(r.id));
  const unique = new Set();
  const results = attempts.slice().reverse().filter(r => {
    if (unique.has(r.id)) return false;
    unique.add(r.id);
    return !r.pass;
  });
  const groups = [...new Set(results.map(r => cases.get(r.id).tf))].map(tf => {
    const sub = results.filter(r => cases.get(r.id).tf === tf);
    const mean = fn => fmt(sub.reduce((a, r) => a + fn(r), 0) / sub.length);
    return `<p>${escape(tf)} · ${sub.length} 题　平均自主 ${mean(r => r.me)}R，固定 ${mean(r => r.fixed)}R，差值 ${mean(r => r.me - r.fixed)}R。出现超预算提醒 ${sub.filter(r => r.breaches).length} 题。</p>`;
  });
  const pressureStats = [false, true].map(m => {
    const group = results.filter(r => r.money === m);
    if (!group.length) return '';
    const scored = group.filter(r => r.pressure?.length);
    return `<p class="dim">${m ? '显示金额' : '只看 R'} · ${group.length} 题，标记冲动 ${group.filter(r => r.impulse).length} 题，有压力记录 ${scored.length} 题，其中 ${scored.filter(r => r.pressure.some(p => p.score >= 2)).length} 题有明显压力。</p>`;
  }).join('');
  $('log').innerHTML = `<p class="dim">累计盲练 ${attempts.length} 次，覆盖 ${unique.size} 个不同案例。汇总每题首次作答，放弃不计收益。</p>${groups.join('')}${pressureStats}
    ${attempts.map((r, i) => `<article><div class="row between"><b>${escape(cases.get(r.id).sym)} · ${dt(r.at / 1000)}</b><button type="button" data-log="${i}">打开原题</button></div>
      <p>${resultLine(r)}</p><small>${escape(r.deviation || '未评估')} · ${r.seconds * 1} 秒 ${r.pass ? '' : (r.money ? '· 金额可见' : '· 只看 R') + ' · ' + escape(r.impulse?.why || '未标记冲动') + ' · 超预算 ' + Number(r.breaches) + ' 根'}</small>
      ${r.pass ? '' : `<details><summary>参数和执行记录</summary>入场 ${px(r.plan.entry)} · 止损 ${px(r.plan.stop)} · 数量 ${px(r.plan.qty)} · 1R = ${fmt(r.plan.risk)} · 成本 ${fmt(r.plan.fee)}%<p>自主　${eventLine(r.events)}</p><p>固定　${eventLine(r.rule)}</p></details>`}</article>`).join('')}`;
  $('log').querySelectorAll('[data-log]').forEach(b => b.onclick = () => {
    $('records').close();
    const target = cases.get(attempts[b.dataset.log].id);
    switchTab(target.source === 'live' ? 'workbench' : (statusOf(target) === 'approved' ? 'bank' : 'inbox'), target);
  });
  $('records').showModal();
};
$('dismiss').onclick = () => $('records').close();

$('random').onclick = () => {
  const all = visible(), fresh = all.filter(c => !runs(c).length), pool = fresh.length ? fresh : all;
  if (pool.length) start(pool[Math.floor(Math.random() * pool.length)]);
};

$('search').oninput = $('filter').onchange = () => {
  renderSidebar();
  const subset = visible();
  if (!subset.includes(current)) review(subset[0]);
};

document.addEventListener('keydown', e => {
  if (drill?.s && e.key === 'ArrowRight' && !e.repeat && e.target.tagName !== 'INPUT') { e.preventDefault(); $('hold').click(); }
});

$('export').onclick = () => {
  const data = {format: 'holding-library-v2', exportedAt: new Date().toISOString(), cases: [...cases.values()], progress};
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], {type: 'application/json'}));
  a.download = 'holding-backup-' + Date.now() + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  $('status').textContent = `已导出完整备份（含 ${cases.size} 个案例、实盘复盘、人工核对状态与盲练记录）。`;
};

async function hydrateLiveRows(rows, skipped) {
  const out = [];
  for (const rawRow of rows) {
    const row = {...rawRow};
    for (const k of ['opened', 'closed']) {
      if (typeof row[k] === 'string') {
        const ts = Date.parse(row[k]);
        if (!Number.isFinite(ts)) throw Error('成交时间格式无效：' + row[k]);
        row[k] = Math.floor(ts / 1000);
      }
    }
    const {sym, opened, closed, dir} = row;
    $('status').textContent = '正在获取 ' + sym + ' 交易区间前后 200 根行情 · ' + (out.length + 1) + ' / ' + rows.length;
    const known = cases.get('live-' + sym + '-' + opened + '-' + dir);
    let marketPatch = null;
    if (known?.closed === closed && (known.minutes?.length || known.bars?.length)) {
      marketPatch = known.minutes ? {minutes: known.minutes} : {bars: known.bars, dataSource: known.dataSource};
    }
    if (!marketPatch && local) {
      try {
        const res = await fetch('/api/holding-market', {method: 'POST', headers: {...headers, 'Content-Type': 'application/json'}, body: JSON.stringify({sym, opened, closed})});
        if (res.ok) marketPatch = {minutes: await res.json(), dataSource: 'local-binance-1m'};
      } catch {}
    }
    if (!marketPatch) {
      try {
        const online = await Q.fetchOnlineTradeBars(sym, opened, closed, {padBars: 200});
        marketPatch = {bars: online.bars, dataSource: online.dataSource};
      } catch {
        skipped.push(sym + ' ' + dt(opened, true));
        continue;
      }
    }
    out.push(H.normalize({...row, source: 'live', ...marketPatch}));
  }
  return out;
}

async function decode(doc, skipped = []) {
  if (Array.isArray(doc)) return hydrateLiveRows(doc, skipped);
  if (doc.format === 'opportunity-practice-v2') return H.fromSessions(doc.sessions);
  if (doc.format === 'holding-library-v1' || doc.format === 'holding-library-v2') {
    return [...(doc.cases || []).map(H.normalize), ...H.fromSessions(doc.sessions || [])];
  }
  if (doc.format === 'holding-live-v1') return hydrateLiveRows(doc.cases || [], skipped);
  throw Error('请选择练习导出、持仓备份、实盘 /live 导出或成交卡 JSON。');
}

$('file').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const skipped = [];
    const doc = JSON.parse(await file.text()), items = await decode(doc, skipped);
    const warning = skipped.length ? ' 跳过 ' + skipped.length + ' 题（' + skipped.slice(0, 4).join('、') + '）。' : '';
    if (!items.length && warning) throw Error(warning);
    if (!items.length) throw Error('文件中没有带行情的完整案例。');
    const additions = items.filter(c => !cases.has(c.id)).length;
    const previous = (doc.format === 'holding-library-v1' || doc.format === 'holding-library-v2') ? doc.progress : null;
    const known = new Set(progress.runs.map(r => r.id + '|' + r.at));
    const extra = (previous?.runs || []).filter(r => typeof r.id === 'string' && Number.isFinite(r.at) &&
      (r.pass || (r.plan && Number.isFinite(r.me) && Number.isFinite(r.fixed) && Array.isArray(r.events) && Array.isArray(r.rule))) &&
      !known.has(r.id + '|' + r.at));
    await store(items);
    items.forEach(c => { cases.set(c.id, c); featCache.delete(c.id); });
    progress.notes = {...previous?.notes, ...progress.notes};
    progress.curation = {...previous?.curation, ...progress.curation};
    progress.runs = progress.runs.concat(extra).sort((a, b) => b.at - a.at);
    save();
    const hasLive = items.some(c => c.source === 'live');
    $('status').textContent = `新增 ${additions} 题，更新 ${items.length - additions} 题，合并 ${extra.length} 次训练。` +
      (hasLive ? '实盘真题已入库。' : '新练习已进入「待核对队列」供人工审核入库。') + warning;
    switchTab(hasLive ? 'workbench' : 'inbox', items[0]);
  } catch (err) { $('status').textContent = err.message; }
  e.target.value = '';
};

// ==================== 初始化与 URL 路由 ====================
async function init() {
  const seed = $('seed');
  $('status').textContent = '';
  try {
    const response = !seed && local ? await fetch('/api/holding-library', {headers, cache: 'no-store'}) : null;
    const doc = seed ? JSON.parse(seed.textContent) : response?.ok ? await response.json() : null;
    if (doc) (await decode(doc)).forEach(c => cases.set(c.id, c));
  } catch (e) { $('status').textContent = '本地案例加载失败 · ' + e.message; }

  try {
    if (location.protocol !== 'file:') {
      await PracticeStore.ready;
      H.fromSessions(PracticeStore.list()).forEach(c => { if (!cases.has(c.id)) cases.set(c.id, c); });
    }
    db = await archive();
    const stored = await store();
    if (stored) {
      for (const c of stored) {
        if (!cases.has(c.id) || c._editedAt) cases.set(c.id, c);
      }
    }
    // 将从 trading-zzy/复盘案例.json 预装的实盘真题和练习同步写入 IndexedDB，确保主站 index.html RAG 可直接读取
    if (cases.size) await store([...cases.values()]);
  } catch { $('status').textContent = '本机存档不可用，请备份训练结果。'; }

  const params = new URLSearchParams(location.search);
  const reqCaseId = params.get('case');
  const reqDrill = params.get('drill') === '1';
  const reqTab = params.get('tab');
  const reqSession = params.get('session');

  if (reqCaseId && cases.has(reqCaseId)) {
    const target = cases.get(reqCaseId);
    const targetTab = reqTab || (target.source === 'live' ? 'workbench' : (statusOf(target) === 'approved' ? 'bank' : 'inbox'));
    switchTab(targetTab, target);
    if (reqDrill) start(target);
    return;
  }
  if (reqTab && ['workbench', 'bank', 'inbox', 'stats'].includes(reqTab)) {
    if (reqSession && reqTab === 'inbox') {
      const target = [...cases.values()].find(c => String(c.sessionId) === reqSession);
      switchTab('inbox', target || null);
      return;
    }
    switchTab(reqTab);
    return;
  }

  const ct = counts();
  if (ct.live.length) switchTab('workbench');
  else if (ct.pending.length) switchTab('inbox');
  else switchTab('bank');

  if (!cases.size) $('status').textContent = '尚无本地案例。可点击「+ 录入实盘」或导入复盘案例.json / 练习导出。';
}

init();
})();
