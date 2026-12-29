// js/06-trainer.js — 盘感练习器: 随机盲测 / 步进 / 揭示 / 战绩与历史存档
// ---- 盘感练习器: 随机品种 × 随机周期 × 随机起点, 盲测逐步回放 ----
// 复用复盘模式的因果截断(before)与 journal 开单流程; 增量能力:
//   ① 视口锁定过去 LOOKBACK 根(handleScroll/Scale 禁用 + 每次刷新后拉回窗口)
//   ② 时间打码: fmtTime → trLabel 相对根序号(T-87 过去 / T+12 起点后第12根)
//   ③ 固定步数走满强制揭示; 揭示展开完整未来 + 本局交易复盘横幅
//   ④ 战绩 localStorage 持久化(trainer_stats_v1), 只计已平仓单
// 战绩 localStorage 持久化(trainer_stats_v1), 只计已平仓单
const TRKEY = 'chan_trainer_stats_v1';
// 练习局历史存档: 每局独立本金 + 独立交易明细, 可回溯查看
const tsLoad = () => PracticeStore.list();
const TR_EMPTY = () => ({ sessions:0, orders:0, wins:0, grossWin:0, grossLoss:0, pnlSum:0, pnlPctSum:0, perSymbol:Object.create(null) });
const randInt = n => Math.floor(Math.random() * n);

// ================= 净值曲线 / 加仓对照 / 专项选题 =================
// 不加仓对照净值 = 实际净值 − 已实现加仓贡献 − 未平仓加仓的浮盈（加仓保证金未计入净值）。
// 口径: 每笔只保留首仓, 出场时点/比例与实操完全一致(即"不加仓、保持原退出时点")。
function cfEquity(){
  let eq = acctEquity() - (TR.addPnlRealized || 0);
  const bar = curBar();
  for (const p of positions){
    if (!posLayoutOk(p) || p.entries.length < 2) continue;
    const firstOnly = { ...p, entries: [p.entries[0]] };
    eq -= (bar ? pnlOf(p, bar.close) - pnlOf(firstOnly, bar.close) : 0);
  }
  return eq;
}
// 记录本局净值点(同一 step 覆盖, 避免开/平仓产生重复点)
function recordEquity(){
  if (!TR.active) return;
  let eq, cf;
  if (!positions.length){
    eq = cf = +acctBal().toFixed(2);
  } else {
    eq = +acctEquity().toFixed(2);
    cf = +cfEquity().toFixed(2);
  }
  const last = TR.curve[TR.curve.length - 1];
  if (last && last.step === TR.step){ last.eq = eq; last.cf = cf; }
  else TR.curve.push({ step: TR.step, eq, cf });
  renderLiveCurve();
}
// 净值曲线 sparkline: 实线=实际净值; 灰虚线=不加仓对照(两者有差异时才画); base=本金基准线
function equitySparkSvg(pts, w = 168, h = 34, base){
  if (!pts || pts.length < 2) return '<span style="opacity:.5">—</span>';
  const baseV = base ?? (TR.capital0 || INIT_CAPITAL);
  const eqs = pts.map(p => p.eq), cfs = pts.map(p => p.cf ?? p.eq);
  const min = Math.min(...eqs, ...cfs), max = Math.max(...eqs, ...cfs);
  const span = Math.max(max - min, Math.max(Math.abs(max), 1) * 1e-4);
  const X = i => 1 + i / (pts.length - 1) * (w - 2);
  const Y = v => 1 + (max - v) / span * (h - 2);
  const line = arr => arr.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
  const up = eqs[eqs.length - 1] >= eqs[0];
  const y0 = Math.min(h - 1, Math.max(1, Y(baseV)));
  const diff = cfs.some((v, i) => Math.abs(v - eqs[i]) > 0.01);
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="vertical-align:middle;">` +
    `<line x1="0" y1="${y0.toFixed(1)}" x2="${w}" y2="${y0.toFixed(1)}" stroke="var(--muted)" stroke-width="1" stroke-dasharray="3 3" opacity=".45"/>` +
    (diff ? `<path d="${line(cfs)}" fill="none" stroke="var(--muted)" stroke-width="1.2" stroke-dasharray="3 3" opacity=".9"/>` : '') +
    `<path d="${line(eqs)}" fill="none" stroke="${up ? 'var(--up)' : 'var(--down)'}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
}
function maxDrawdown(pts, key = 'eq'){
  return window.MarketShared?.maxDrawdownPct?.(pts, key) ?? 0;
}
let _lastLiveCurveSig = '';
function renderLiveCurve(){
  const el = document.getElementById('trCurveLive');
  if (!el) return;
  const on = TR.active && TR.curve.length >= 2;
  const disp = on ? 'inline-flex' : 'none';
  if (el.style.display !== disp) el.style.display = disp;
  if (!on){ _lastLiveCurveSig = ''; return; }
  const c = TR.curve;
  const last = c[c.length - 1];
  const prev = c[c.length - 2];
  // When flat (no open positions / unchanged equity across steps), SVG line is visually identical
  const sig = `${c.length}|${last?.eq}|${last?.cf}|${prev?.eq}|${TR.session.length}|${positions.length}`;
  if (positions.length === 0 && last?.eq === prev?.eq && last?.cf === prev?.cf && _lastLiveCurveSig.startsWith('flat:' + last?.eq + ':' + TR.session.length)) return;
  if (_lastLiveCurveSig === sig) return;
  _lastLiveCurveSig = (positions.length === 0 && last?.eq === prev?.eq && last?.cf === prev?.cf)
    ? `flat:${last?.eq}:${TR.session.length}` : sig;
  el.innerHTML = `${equitySparkSvg(c, 120, 22)}<span class="eq-zoom-ico" aria-hidden="true">⤢</span>`;
  el.setAttribute('role', 'button');
  el.setAttribute('tabindex', '0');
  el.title = '点击放大查看本局资金曲线（支持悬停查值、回撤子图与区间缩放）';
}
function openTrainerCurveModal({ curve, base, title, subtitle } = {}){
  if (!Array.isArray(curve) || curve.length < 2) return;
  const cap0 = Number(base) > 0 ? Number(base) : (TR.capital0 || INIT_CAPITAL);
  window.openEquityCurveModal?.({
    title: title || '本局资金曲线',
    subtitle: subtitle || `初始本金 ${cap0.toLocaleString('en-US')}U · ${curve.length} 个步进节点`,
    mode: 'equity',
    base: cap0,
    xUnit: '步',
    points: curve.map((pt, i) => ({
      x: pt.step ?? i,
      y: pt.eq,
      cf: pt.cf ?? pt.eq,
      label: `T+${pt.step ?? i}`,
    })),
  });
}
// 最近练过的区间(避开相邻窗口; 支持同一区间隔一段时间再盲练)
const TRRECENT = 'chan_trainer_recent_v1';
const trRecentLoad = () => { try { return JSON.parse(localStorage.getItem(TRRECENT)) || []; } catch { return []; } };
function trRecentPush(sym, tf, ts){
  const arr = trRecentLoad().filter(r => !(r.sym === sym && r.tf === tf && Math.abs(r.ts - ts) < 1));
  arr.unshift({ sym, tf, ts });
  localStorage.setItem(TRRECENT, JSON.stringify(arr.slice(0, 60)));
  window.PracticeSync?.markPrefsDirty?.('recent');
}
function recentHit(cs, i, recent){
  if (!recent || !recent.length || i + 1 >= cs.length) return false;
  const sec = cs[i + 1].time - cs[i].time;
  return recent.some(r => Math.abs(r.ts - cs[i].time) <= 30 * sec);
}
// 专项选题: O(N) 前缀和 + 单调队列零切片打分 (XOM 16,333 根从 743ms 降至 < 4ms, 提速 ~200×)
function drillScore(cs, i, n, drill){
  if (i < 60 || i + n > cs.length) return -Infinity;
  let preHi = -Infinity, preLo = Infinity, prePath = 0;
  for (let k = i - 60; k < i; k++){
    const c = cs[k];
    if (c.high > preHi) preHi = c.high;
    if (c.low < preLo) preLo = c.low;
    if (k > i - 60) prePath += Math.abs(c.close - cs[k - 1].close);
  }
  let hlSum = 0, path = 0;
  const first = cs[i].close, last = cs[i + n - 1].close;
  for (let k = i; k < i + n; k++){
    const c = cs[k];
    hlSum += (c.high - c.low);
    if (k > i) path += Math.abs(c.close - cs[k - 1].close);
  }
  const atr = hlSum / n || 1e-9;
  const eff = Math.abs(last - first) / Math.max(path, 1e-9);
  const netAtr = Math.abs(last - first) / atr;
  if (drill === '趋势持有') return eff * netAtr;
  if (drill === '震荡反复止损'){
    let cross = 0;
    for (let k = i + 1; k < i + n; k++)
      if ((cs[k].close - first) * (cs[k - 1].close - first) < 0) cross++;
    return cross * 2 - netAtr * 0.6;
  }
  if (drill === '突破失败'){
    const preEff = Math.abs(cs[i - 1].close - cs[i - 60].close) / Math.max(prePath, 1e-9);
    if (preEff > 0.35) return -Infinity;
    let hi = -Infinity, lo = Infinity;
    for (let k = i; k < i + n; k++){
      if (cs[k].high > hi) hi = cs[k].high;
      if (cs[k].low < lo) lo = cs[k].low;
    }
    const failUp = hi > preHi * 1.0005 && last < preHi;
    const failDn = lo < preLo * 0.9995 && last > preLo;
    if (!failUp && !failDn) return -Infinity;
    return failUp ? (hi - preHi) / atr + (hi - last) / atr : (preLo - lo) / atr + (last - lo) / atr;
  }
  if (drill === '加仓后回撤'){
    const mid = Math.floor(n / 2);
    const c0 = first, c1 = cs[i + mid - 1].close;
    const move1 = Math.abs(c1 - c0) / atr;
    if (move1 < 2) return -Infinity;
    const up = c1 > c0;
    let ext = up ? -Infinity : Infinity, extRel = -1;
    for (let k = 0; k < n; k++){
      const v = up ? cs[i + k].high : cs[i + k].low;
      if (up ? (v > ext) : (v < ext)){ ext = v; extRel = k; }
    }
    if (extRel < mid * 0.6 || extRel >= n - 1) return -Infinity;
    let afterExt = up ? Infinity : -Infinity;
    for (let k = extRel + 1; k < n; k++){
      const v = up ? cs[i + k].low : cs[i + k].high;
      if (up ? (v < afterExt) : (v > afterExt)) afterExt = v;
    }
    const pull = up ? ext - afterExt : afterExt - ext;
    const retr = pull / Math.max(Math.abs(ext - c0), 1e-9);
    if (retr < 0.35) return -Infinity;
    return move1 * Math.min(retr, 1);
  }
  return 0;
}
function isDrawableWindow(cs, startIdx, lookback, steps){
  const a = Math.max(0, startIdx - lookback), b = Math.min(cs.length - 1, startIdx + steps);
  const total = b - a + 1;
  if (total < 20) return false;
  let flat = 0, run = 0;
  for (let k = a; k <= b; k++){
    const c = cs[k];
    if (c.high <= c.low){
      flat++;
      if (++run >= 10) return false;
    } else {
      run = 0;
    }
    if (k > a && c.time - cs[k - 1].time > 86400 * 45) return false;
  }
  return flat / total <= 0.12;
}
function firstRealOhlcIdx(cs){
  for (let i = 0; i < cs.length; i++){
    if (cs[i].high > cs[i].low) return i;
  }
  return 0;
}
// 预计算前缀表 + 单调队列, 将全历史专项扫描从 O(N*W) 降维到 O(N) (< 4ms)
function _buildDrillAccel(cs, n){
  const N = cs.length;
  const flatPref = new Int32Array(N + 1);
  const runBadPref = new Int32Array(N + 1);
  const gapPref = new Int32Array(N + 1);
  const hlPref = new Float64Array(N + 1);
  const absDiffPref = new Float64Array(N + 1);
  let run = 0;
  for (let k = 0; k < N; k++){
    const c = cs[k];
    const isFlat = c.high <= c.low ? 1 : 0;
    run = isFlat ? run + 1 : 0;
    flatPref[k + 1] = flatPref[k] + isFlat;
    runBadPref[k + 1] = runBadPref[k] + (run >= 10 ? 1 : 0);
    gapPref[k + 1] = gapPref[k] + (k > 0 && (c.time - cs[k - 1].time > 86400 * 45) ? 1 : 0);
    hlPref[k + 1] = hlPref[k] + (c.high - c.low);
    absDiffPref[k + 1] = absDiffPref[k] + (k > 0 ? Math.abs(c.close - cs[k - 1].close) : 0);
  }
  const rollExt = (isHigh, w) => {
    const out = new Float64Array(N);
    const dq = new Int32Array(N);
    let h = 0, t = 0;
    for (let k = 0; k < N; k++){
      const v = isHigh ? cs[k].high : cs[k].low;
      while (t > h){
        const bv = isHigh ? cs[dq[t - 1]].high : cs[dq[t - 1]].low;
        if (isHigh ? (bv <= v) : (bv >= v)) t--; else break;
      }
      dq[t++] = k;
      if (k >= w && dq[h] <= k - w) h++;
      out[k] = isHigh ? cs[dq[h]].high : cs[dq[h]].low;
    }
    return out;
  };
  return {
    flatPref, runBadPref, gapPref, hlPref, absDiffPref,
    preHi60: rollExt(true, 60), preLo60: rollExt(false, 60),
    winHi: rollExt(true, n), winLo: rollExt(false, n),
  };
}
function pickStartByDrill(cs, lo, hi, n, drill, recent){
  const real0 = firstRealOhlcIdx(cs);
  if (real0 + TR.LOOKBACK <= hi) lo = Math.max(lo, real0 + TR.LOOKBACK);
  hi = Math.max(lo, hi);
  if (!drill){
    for (let t = 0; t < 80; t++){
      const i = lo + randInt(hi - lo + 1);
      if (!recentHit(cs, i, recent) && isDrawableWindow(cs, i, TR.LOOKBACK, n)) return i;
    }
    for (let t = 0; t < 40; t++){
      const i = lo + randInt(hi - lo + 1);
      if (isDrawableWindow(cs, i, TR.LOOKBACK, n)) return i;
    }
    return lo + randInt(hi - lo + 1);
  }
  const acc = _buildDrillAccel(cs, n);
  const N = cs.length;
  const lb = TR.LOOKBACK;
  const drawableFast = i => {
    const a = Math.max(0, i - lb), b = Math.min(N - 1, i + n);
    const total = b - a + 1;
    if (total < 20) return false;
    if (acc.gapPref[b + 1] - acc.gapPref[a + 1] > 0) return false;
    if (acc.flatPref[b + 1] - acc.flatPref[a] > total * 0.12) return false;
    // runBadPref checks runs >= 10 ending inside [a+9..b]
    if (a + 9 <= b && acc.runBadPref[b + 1] - acc.runBadPref[a + 9] > 0) return false;
    return true;
  };
  const mid = Math.floor(n / 2);
  const scoreFast = i => {
    if (i < 60 || i + n > N) return -Infinity;
    const atr = (acc.hlPref[i + n] - acc.hlPref[i]) / n || 1e-9;
    const first = cs[i].close, last = cs[i + n - 1].close;
    const netAtr = Math.abs(last - first) / atr;
    if (drill === '趋势持有'){
      const path = acc.absDiffPref[i + n] - acc.absDiffPref[i + 1];
      return (Math.abs(last - first) / Math.max(path, 1e-9)) * netAtr;
    }
    if (drill === '突破失败'){
      const prePath = acc.absDiffPref[i] - acc.absDiffPref[i - 59];
      const preEff = Math.abs(cs[i - 1].close - cs[i - 60].close) / Math.max(prePath, 1e-9);
      if (preEff > 0.35) return -Infinity;
      const preHi = acc.preHi60[i - 1], preLo = acc.preLo60[i - 1];
      const hiV = acc.winHi[i + n - 1], loV = acc.winLo[i + n - 1];
      const failUp = hiV > preHi * 1.0005 && last < preHi;
      const failDn = loV < preLo * 0.9995 && last > preLo;
      if (!failUp && !failDn) return -Infinity;
      return failUp ? (hiV - preHi) / atr + (hiV - last) / atr : (preLo - loV) / atr + (last - loV) / atr;
    }
    if (drill === '加仓后回撤'){
      const c1 = cs[i + mid - 1].close;
      const move1 = Math.abs(c1 - first) / atr;
      if (move1 < 2) return -Infinity;
      const up = c1 > first;
      const ext = up ? acc.winHi[i + n - 1] : acc.winLo[i + n - 1];
      let extRel = -1;
      for (let k = 0; k < n; k++){
        if ((up ? cs[i + k].high : cs[i + k].low) === ext){ extRel = k; break; }
      }
      if (extRel < mid * 0.6 || extRel >= n - 1) return -Infinity;
      let afterExt = up ? Infinity : -Infinity;
      for (let k = extRel + 1; k < n; k++){
        const v = up ? cs[i + k].low : cs[i + k].high;
        if (up ? (v < afterExt) : (v > afterExt)) afterExt = v;
      }
      const pull = up ? ext - afterExt : afterExt - ext;
      const retr = pull / Math.max(Math.abs(ext - first), 1e-9);
      if (retr < 0.35) return -Infinity;
      return move1 * Math.min(retr, 1);
    }
    return drillScore(cs, i, n, drill);
  };
  const scan = useRecent => {
    const out = [];
    for (let i = lo; i <= hi; i++){
      if (useRecent && recentHit(cs, i, recent)) continue;
      if (!drawableFast(i)) continue;
      const s = scoreFast(i);
      if (s > -Infinity) out.push([s, i]);
    }
    return out;
  };
  let scored = scan(true);
  if (!scored.length) scored = scan(false);
  if (!scored.length) return lo + randInt(hi - lo + 1);
  scored.sort((a,b) => b[0] - a[0]);
  const top = scored.slice(0, Math.min(12, scored.length));
  return top[randInt(top.length)][1];
}
// 在 [t,o,h,l,c] 数组上按时间戳二分定位(重练定位用)
function idxOfTsArr(arr, ts){
  let lo = 0, hi = arr.length - 1, ans = null;
  while (lo <= hi){ const m = (lo + hi) >> 1; if (arr[m][0] <= ts){ ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}

// ---- 题目描述 / 趋势转换 / 用时 / 信号K标记 ----
// 揭示后按本局实际走过的窗口生成题目描述(强趋势/筑底/高位震荡...)与趋势转换
function describeWindow(cs, i, n){
  const win = cs.slice(i, Math.min(i + n, cs.length));
  if (win.length < 10) return { desc:'', transition:'' };
  const atr = win.reduce((a,c) => a + (c.high - c.low), 0) / win.length || 1e-9;
  const first = win[0].close, last = win[win.length - 1].close;
  const hi = Math.max(...win.map(c => c.high)), lo = Math.min(...win.map(c => c.low));
  let path = 0; for (let k = 1; k < win.length; k++) path += Math.abs(win[k].close - win[k-1].close);
  const net = (last - first) / first, eff = Math.abs(last - first) / Math.max(path, 1e-9);
  const netAtr = Math.abs(last - first) / atr;
  const pos = (last - lo) / Math.max(hi - lo, 1e-9);
  let desc;
  if (eff >= 0.45 && netAtr >= 5) desc = net > 0 ? '强趋势上涨' : '强趋势下跌';
  else if (eff >= 0.25 && netAtr >= 2.5) desc = net > 0 ? '趋势上涨' : '趋势下跌';
  else {
    const loIdx = win.findIndex(c => c.low === lo), hiIdx = win.findIndex(c => c.high === hi);
    if (netAtr >= 2 && loIdx <= win.length * 0.6 && pos >= 0.55) desc = '筑底反转';
    else if (netAtr >= 2 && hiIdx <= win.length * 0.6 && pos <= 0.45) desc = '筑顶反转';
    else if (pos >= 0.7) desc = '高位震荡';
    else if (pos <= 0.3) desc = '低位震荡';
    else desc = '中位震荡';
  }
  // 趋势转换: 前后两半方向翻转(ATR 计)
  const mid = win.length >> 1;
  const h1 = win.slice(0, mid), h2 = win.slice(mid);
  const m1 = (h1[h1.length-1].close - h1[0].close) / atr;
  const m2 = (h2[h2.length-1].close - h2[0].close) / atr;
  let transition = '';
  if (m1 <= -2 && m2 >= 2) transition = '下跌 → 上涨';
  else if (m1 >= 2 && m2 <= -2) transition = '上涨 → 下跌';
  else if (m1 <= -2 && m2 >= 1 && desc === '筑底反转') transition = '下跌 → 筑底';
  else if (m1 >= 2 && m2 <= -1 && desc === '筑顶反转') transition = '上涨 → 筑顶';
  return { desc, transition };
}
function fmtDur(sec){
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  const p2 = n => String(n).padStart(2, '0');
  return h ? `${h}:${p2(m)}:${p2(s)}` : `${p2(m)}:${p2(s)}`;
}
let _trTimer = null;
function renderElapsed(){
  const el = document.getElementById('trainerElapsed');
  if (!el) return;
  el.textContent = TR.active && TR.startWallTs ? fmtDur((Date.now() - TR.startWallTs) / 1000) : '00:00';
}
function startTrainerTimer(){
  stopTrainerTimer();
  renderElapsed();
  _trTimer = setInterval(renderElapsed, 1000);
}
function stopTrainerTimer(){
  if (_trTimer){ clearInterval(_trTimer); _trTimer = null; }
}
// 结算本局元信息: 用时 + 题目描述/趋势转换(在 replayT 清空前调用)
function finishSessionMeta(){
  stopTrainerTimer();
  TR.durSec = Math.max(1, Math.round((Date.now() - (TR.startWallTs || Date.now())) / 1000));
  renderElapsed();
  const idx0 = locateIdx(TR.startTs);
  if (idx0 != null && TR.step >= 10){
    const dw = describeWindow(candlesFor('raw'), idx0, TR.step);
    TR.desc = dw.desc; TR.transition = dw.transition;
  }
}
// 信号K / 观察标记: 对当前K线切换(两类互斥), 上图并刷新按钮态
function toggleTrainerMark(kind){
  if (!trLocked()) return;
  const bar = curBar();
  if (!bar) return;
  const idx = TR.marks.findIndex(m => m.t === bar.time);
  if (idx >= 0 && TR.marks[idx].kind === kind) TR.marks.splice(idx, 1);
  else if (idx >= 0) TR.marks[idx] = { t: bar.time, kind, step: TR.step };
  else TR.marks.push({ t: bar.time, kind, step: TR.step });
  prCheckpoint();
  refreshAll({ light: true });
  updateTrainerUI();
}
// 信号K对交易的影响: 标记后 10 根内是否开仓; 有信号 vs 无信号开仓的平均盈亏
function markImpact(s){
  const marks = s.marks || [], trades = s.trades || [];
  const entryStep = t => (t.entries && t.entries[0] && t.entries[0].step != null) ? t.entries[0].step : null;
  const rows = marks.map(m => ({
    m, tr: trades.find(t => { const st = entryStep(t); return st != null && st >= m.step && st <= m.step + 10; }) || null,
  }));
  const followed = new Set(rows.filter(r => r.tr).map(r => r.tr));
  const withSig = trades.filter(t => followed.has(t));
  const withoutSig = trades.filter(t => !followed.has(t));
  const avg = arr => arr.length ? arr.reduce((a,t) => a + (t.pnl_u || 0), 0) / arr.length : null;
  return {
    rows,
    sigCount: marks.filter(m => m.kind === 'signal').length,
    watchCount: marks.filter(m => m.kind === 'watch').length,
    sigFollow: rows.filter(r => r.m.kind === 'signal' && r.tr).length,
    sigMiss: rows.filter(r => r.m.kind === 'signal' && !r.tr).length,
    watchFollow: rows.filter(r => r.m.kind === 'watch' && r.tr).length,
    watchMiss: rows.filter(r => r.m.kind === 'watch' && !r.tr).length,
    avgWith: avg(withSig), nWith: withSig.length,
    avgWithout: avg(withoutSig), nWithout: withoutSig.length,
  };
}

function applyBlind(on){
  document.body.classList.toggle('trainer-blind', on);
  document.querySelector('.legend-symbol').textContent = on ? '???' : DATA.meta.symbol;
  document.getElementById('symbolBadge').textContent =
    on ? `盲测中 · ${activeTF}` : `${DATA.meta.symbol} · ${activeTF}`;
  document.title = on ? '盘感练习 · 盲测中' : DATA.meta.symbol + ' · 行情复盘与逻辑工坊';
  document.getElementById('replayCtl').style.display = 'none';   // 练习中禁用普通复盘控件(防跳步作弊)
  if (typeof window.onBlindModeChange === 'function') window.onBlindModeChange(on);
  else if (typeof window.renderLogicSidebar === 'function') window.renderLogicSidebar();
  // 盲测态临时隐藏算法买点图层(不篡改 localStorage 偏好), 揭示/退出后恢复
  let algoChanged = false;
  if (on){
    if (!TR._blindAlgoSnap){
      TR._blindAlgoSnap = {
        macd3seg: typeof MACD3SEG !== 'undefined' && !!MACD3SEG.on,
        cover67: typeof COVER67_INDICATOR !== 'undefined' && !!COVER67_INDICATOR.on,
        v3: typeof MA20_V3 !== 'undefined' && !!MA20_V3.on,
      };
      if (TR._blindAlgoSnap.macd3seg && typeof MACD3SEG !== 'undefined'){
        MACD3SEG.on = false; MACD3SEG.open = false; MACD3SEG.pinned = false;
        if (MACD3SEG.popup) MACD3SEG.popup.hidden = true;
        if (typeof macd3segRefresh === 'function') macd3segRefresh();
        algoChanged = true;
      }
      if (TR._blindAlgoSnap.cover67 && typeof COVER67_INDICATOR !== 'undefined'){
        COVER67_INDICATOR.on = false; COVER67_INDICATOR.open = false;
        if (typeof cover67VolumeClose === 'function') cover67VolumeClose();
        if (typeof cover67IndicatorRefresh === 'function') cover67IndicatorRefresh();
        algoChanged = true;
      }
      if (TR._blindAlgoSnap.v3 && typeof MA20_V3 !== 'undefined'){
        MA20_V3.on = false; MA20_V3.open = false;
        if (typeof ma20StructureRefresh === 'function') ma20StructureRefresh();
        algoChanged = true;
      }
    }
  } else if (TR._blindAlgoSnap){
    const snap = TR._blindAlgoSnap; TR._blindAlgoSnap = null;
    if (snap.macd3seg && typeof MACD3SEG !== 'undefined'){
      MACD3SEG.on = true;
      if (typeof macd3segRefresh === 'function') macd3segRefresh();
      algoChanged = true;
    }
    if (snap.cover67 && typeof COVER67_INDICATOR !== 'undefined'){
      COVER67_INDICATOR.on = true;
      if (typeof cover67IndicatorRefresh === 'function') cover67IndicatorRefresh();
      algoChanged = true;
    }
    if (snap.v3 && typeof MA20_V3 !== 'undefined'){
      MA20_V3.on = true;
      if (typeof ma20StructureRefresh === 'function') ma20StructureRefresh();
      algoChanged = true;
    }
  }
  if (typeof shelfDetectorRefresh === 'function') shelfDetectorRefresh();
  if (typeof structureAnnotatorRefresh === 'function') structureAnnotatorRefresh();
  if (algoChanged && typeof candleSeries !== 'undefined' && typeof buildMarkers === 'function'){
    candleSeries.setMarkers(buildMarkers(activeView));
  }
  updateModeBadge();
}

function defaultTimeTickFormatter(ts, tickMarkType){
  const sec = typeof ts === 'number'
    ? ts
    : (ts && typeof ts === 'object' ? Date.UTC(ts.year, (ts.month || 1) - 1, ts.day || 1) / 1000 : null);
  if (!Number.isFinite(sec)) return '';
  const d = new Date(sec * 1000);
  const p2 = n => String(n).padStart(2, '0');
  const monNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  if (tickMarkType === 0) return String(d.getUTCFullYear());
  if (tickMarkType === 1) return monNames[d.getUTCMonth()];
  if (tickMarkType === 2) return String(d.getUTCDate());
  if (tickMarkType === 3) return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
  if (tickMarkType === 4) return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`;
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
}
// 练习态时间轴刻度打码 + 窗口内安全自由缩放(双指捏合/滚轮/坐标轴拖拽; 因切片已截断, 零未来/零超界历史泄露)
function trainerChartLock(on){
  const o = on
    ? {
        handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
        handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: true },
      }
    : { handleScroll: true, handleScale: true };
  chart.applyOptions(o); volumeChart.applyOptions(o); macdChart.applyOptions(o);
  chart.timeScale().applyOptions({
    tickMarkFormatter: on
      ? (ts => trLabel(typeof ts === 'object' && ts != null ? (ts.time ?? ts) : ts))
      : defaultTimeTickFormatter,
  });
}

// 视口锚定: 右缘锚定当前K线, 保留用户缩放倍率(双指捏合或 +/- 按钮), 严格限制在练习窗口内
// RIGHT_PAD: 最新K线与右缘价格轴的留白(根) —— 给持仓线轴标/弹层留出空间, 不遮挡最新走势
const RIGHT_PAD = 10;
const TR_MIN_SPAN = 18;
let _lvLocking = false;
let _trUserSpan = null;
function _visLen(v){
  return typeof visibleFrameInfo === 'function' ? visibleFrameInfo(v).len : candlesFor(v).length;
}
const _trMobMq = (typeof window !== 'undefined' && typeof window.matchMedia === 'function')
  ? window.matchMedia('(max-width: 768px)') : null;
let _trIsMobNarrow = _trMobMq ? _trMobMq.matches : false;
if (_trMobMq){
  const onMq = e => { _trIsMobNarrow = e.matches; };
  if (_trMobMq.addEventListener) _trMobMq.addEventListener('change', onMq);
  else if (_trMobMq.addListener) _trMobMq.addListener(onMq);
}
function lockViewport(resetZoom = false){
  if (!trLocked()) return;
  if (resetZoom === true) _trUserSpan = null;
  const winOff = typeof chartWinOffset === 'function' ? chartWinOffset() : 0;
  const n = Math.max(0, _visLen(activeView) - winOff);
  if (!n) return;
  const left = practiceWindowStart();
  const right = n + RIGHT_PAD;
  const maxSpan = Math.max(TR_MIN_SPAN, right - left);
  const mobileDefault = _trIsMobNarrow ? 80 : (TR.LOOKBACK + RIGHT_PAD + 5);
  const defaultSpan = Math.min(maxSpan, mobileDefault);
  const span = _trUserSpan != null ? Math.min(maxSpan, Math.max(TR_MIN_SPAN, _trUserSpan)) : defaultSpan;
  _lvLocking = true;
  chart.timeScale().setVisibleLogicalRange({ from: Math.max(left, right - span), to: right });
  requestAnimationFrame(() => { _lvLocking = false; });
}

// 练习窗口左边界(逻辑下标): 相对当前喂入图表的窗口偏移计算
function practiceWindowStart(){
  const winOff = typeof chartWinOffset === 'function' ? chartWinOffset() : 0;
  return Math.max(0, (TR.startIdx - TR.LOOKBACK) - winOff);
}
function enforcePracticeBounds(r){
  if (!trLocked() || !r || _lvLocking || (typeof _applyingSeries !== 'undefined' && _applyingSeries) || !TR.sym) return;   // TR.sym=未进入有效局时不修正
  const winOff = typeof chartWinOffset === 'function' ? chartWinOffset() : 0;
  const left = practiceWindowStart();
  const right = Math.max(0, _visLen('raw') - winOff) + RIGHT_PAD;
  const maxSpan = Math.max(TR_MIN_SPAN, right - left);
  const curSpan = r.to - r.from;
  if (!Number.isFinite(curSpan) || curSpan <= 0) return;
  const span = Math.min(maxSpan, Math.max(TR_MIN_SPAN, curSpan));
  let from = r.from;
  let to = r.to;
  if (Math.abs(span - curSpan) > 0.25){
    if (to >= right - 3){ to = right; from = right - span; }
    else { const mid = (from + to) / 2; from = mid - span / 2; to = mid + span / 2; }
  }
  if (from < left){ from = left; to = Math.min(right, from + span); }
  if (to > right){ to = right; from = Math.max(left, to - span); }
  _trUserSpan = to - from;
  if (Math.abs(from - r.from) > 0.5 || Math.abs(to - r.to) > 0.5){
    _lvLocking = true;
    chart.timeScale().setVisibleLogicalRange({ from, to });
    requestAnimationFrame(() => { _lvLocking = false; });
  }
}
chart.timeScale().subscribeVisibleLogicalRangeChange(enforcePracticeBounds);

// 供手机端单手快捷按钮或脚本调用的平滑缩放: factor<1 放大K线, factor>1 缩小看全局, factor=0 复位默认视野
window.trainerZoomBy = function(factor){
  const ts = chart.timeScale();
  if (factor === 0){
    if (trLocked()) lockViewport(true);
    else if (typeof setDefaultReadableRange === 'function') setDefaultReadableRange();
    return;
  }
  const r = ts.getVisibleLogicalRange();
  if (!r || !Number.isFinite(r.from) || !Number.isFinite(r.to)) return;
  const winOff = typeof chartWinOffset === 'function' ? chartWinOffset() : 0;
  const n = Math.max(0, _visLen(activeView) - winOff);
  const curSpan = Math.max(TR_MIN_SPAN, r.to - r.from);
  if (trLocked()){
    const left = practiceWindowStart();
    const right = n + RIGHT_PAD;
    const maxSpan = Math.max(TR_MIN_SPAN, right - left);
    const nextSpan = Math.min(maxSpan, Math.max(TR_MIN_SPAN, curSpan * factor));
    const to = Math.min(right, Math.max(left + nextSpan, r.to));
    const from = Math.max(left, to - nextSpan);
    _trUserSpan = to - from;
    _lvLocking = true;
    ts.setVisibleLogicalRange({ from, to });
    requestAnimationFrame(() => { _lvLocking = false; });
  } else {
    const maxSpan = Math.max(TR_MIN_SPAN, n + RIGHT_PAD);
    const nextSpan = Math.min(maxSpan, Math.max(TR_MIN_SPAN, curSpan * factor));
    const to = Math.min(n + RIGHT_PAD, Math.max(nextSpan, r.to));
    ts.setVisibleLogicalRange({ from: Math.max(0, to - nextSpan), to });
  }
};

function trainerFit(tf, nBars, userSteps){
  const steps = Math.min(500, Math.max(20, Number(userSteps) || 200));
  if (tf === '1W'){
    if (nBars < 45) return null;
    const lookback = Math.min(52, Math.max(20, Math.floor(nBars * 0.4)));
    const maxStep = Math.min(steps, 80, nBars - lookback - 5);
    if (maxStep < 20) return null;
    return { lookback, maxStep };
  }
  const lookback = 200;
  if (nBars < lookback + steps + 5) return null;
  return { lookback, maxStep: steps };
}

async function enterTrainer(opts = {}){
  window._ensureTrainerDeferredSetup?.();
  const rep = opts.repeat || null;   // 错题重练: 固定品种/级别/起点/步数
  const rangeHint = rep ? null : (opts.rangeHint || null);   // 历史时光图谱盲区补刷: 限定品种/周期/起止时间窗口
  const drill = (rep || rangeHint) ? '' : (document.getElementById('trDrillSel')?.value || '');
  const avoid = !rep && !rangeHint && !!document.getElementById('trAvoidRecent')?.checked;
  const capInput = +document.getElementById('trCapitalInput')?.value || INIT_CAPITAL;
  const cap0 = rep ? (+rep.capital0 || INIT_CAPITAL) : Math.min(1e9, Math.max(1000, capInput));
  if (rep && rep.steps) TR.maxStep = Math.min(500, Math.max(20, +rep.steps || TR.maxStep));
  const notifyErr = msg => (typeof window.showToast === 'function' ? window.showToast('⚠ ' + msg, 'warn', 3200) : window.uiDialog?.alert({ title: '提示', body: msg, tone: 'warn' }));
  if (positions.length){ notifyErr('当前有未平仓持仓，请先平仓再开始练习'); return; }
  let deferredRender = false;
  if (inReplay()){ exitReplay({ deferRender: true }); deferredRender = true; }
  stopPlay();
  const btn = document.getElementById('trainerBtn');
  btn.disabled = true; btn.textContent = rep ? '重练定位中…' : '随机定位中…';
  try {
    await PracticeStore.ready;
    const syms = [...document.querySelectorAll('#symSelect option')].map(o => o.value);
    const userSteps = rep && rep.steps
      ? Math.min(500, Math.max(20, +rep.steps || 200))
      : Math.min(500, Math.max(20, +(rangeHint?.steps) || +document.getElementById('trStepsInput')?.value || 200));
    const symSel = rep ? rep.sym : (rangeHint?.sym || document.getElementById('trSymSel')?.value || '');
    const mktSel = (rep || rangeHint) ? '' : (document.getElementById('trMktSel')?.value || '');
    const tfSel = rep ? rep.tf : (rangeHint?.tf || document.getElementById('trTfSel')?.value || '');
    if (rep && (typeof RETIRED_TFS !== 'undefined' ? RETIRED_TFS.has(rep.tf) : !['1D', '1W'].includes(rep.tf))){
      notifyErr(`该练习记录是 ${rep.tf} 周期，系统已改为日线/周线，无法重练原局。记录仍保留，可导出。`);
      if (deferredRender) refreshAll();
      updateTrainerUI();
      return;
    }
    if (tfSel && ((typeof RETIRED_TFS !== 'undefined' && RETIRED_TFS.has(tfSel))
        || (typeof SYSTEM_TFS !== 'undefined' && SYSTEM_TFS.length && !SYSTEM_TFS.includes(tfSel)))){
      notifyErr(`${tfSel} 已从系统周期移除，请改用日线或周线。记录仍保留，可导出。`);
      if (deferredRender) refreshAll();
      updateTrainerUI();
      return;
    }
    // 清除上一局残留的定位状态(否则边界修正会用旧 startIdx 算出非法视口 → 库断言崩溃)
    TR.startIdx = 0; TR.startTs = null; TR.endTs = null; TR.endReason = '';
    // 品种指定优先(与市场互斥); 未指定品种时按市场过滤; 都不选且勾「仅核心主池」= S+A 30 个高流动核心池
    const coreOnly = !rep && !!document.getElementById('trCoreOnly')?.checked;
    const drillOnly = !rep && !!document.getElementById('trDrillOnly')?.checked;
    let pool = symSel ? [symSel]
      : (mktSel ? (MARKET_GROUPS[mktSel] || []).filter(s => syms.includes(s))
        : (coreOnly && window.MarketContext?.CORE_SYMBOLS?.length
          ? syms.filter(s => window.MarketContext.isCore(s)) : syms));
    if (drillOnly && (!tfSel || tfSel === '1D' || tfSel === '1W')){
      const dSyms = Object.keys(DRILL_INCEPTION);
      pool = pool.filter(s => dSyms.includes(s));
      if (!pool.length && !symSel) pool = dSyms.filter(s => syms.includes(s));
    }
    if (!pool.length){
      notifyErr(symSel
        ? `${symSel} 没有可用的${tfSel ? ' ' + tfSel + ' ' : ' '}练习数据`
        : '该「市场 × 级别」组合暂无可用数据');
      if (deferredRender) refreshAll();
      updateTrainerUI();
      return;
    }
    let drillShortMsg = '';
    let drillClampMsg = '';
    for (let tries = 0; tries < 30; tries++){
      drillClampMsg = '';
      const sym = rep ? rep.sym : pool[randInt(pool.length)];
      await switchSymbol(sym, true, { deferRender: true });
      deferredRender = true;
      if (currentSym !== sym) continue;   // 加载失败(switchSymbol 内部已 alert), 重抽
      let tfs = (DATA.meta.timeframes && DATA.meta.timeframes.length) ? [...DATA.meta.timeframes] : ['1D'];
      if (tfSel && !tfs.includes(tfSel)) continue;   // 该品种没有所选级别, 换一个
      const fitFor = tf => {
        if (tfSel && tf !== tfSel) return null;
        const n = DATA.levels[tf]?.candles?.length || 0;
        const req = (drillOnly && (tf === '1D' || tf === '1W') && DRILL_INCEPTION[sym])
          ? Math.min(userSteps, Math.max(DRILL_MIN_STEPS, n - (tf === '1W' ? 25 : 205)))
          : userSteps;
        return trainerFit(tf, n, req);
      };
      const ok = tfs.filter(tf => !!fitFor(tf));
      if (!ok.length) continue;
      const tf = tfSel || ok[randInt(ok.length)];
      const fit = fitFor(tf);
      if (!fit) continue;
      if (window.ReviewAuditUI?.isActiveFor?.('main')) window.ReviewAuditUI.closeAuditDock();
      window._mainReviewSession = null;
      TR.LOOKBACK = fit.lookback;
      TR.maxStep = fit.maxStep;
      TR.step = 0; TR.session = []; TR.revealed = false; TR.active = true;
      TR.research = null; TR.archiveId = null; TR.archivedRow = null; prCloseDecision();
      TR.repeatOfSessionId = rep?.id ?? null;
      TR.autoStats = null;
      TR.auditVisual = null;
      TR.spotPickCb = null;
      window._mainSpotPickActive = false;
      TR.startWallTs = Date.now();
      TR.endCapital = cap0;
      TR.drill = drill;
      TR.capital0 = cap0;
      TR.marks = []; TR.desc = ''; TR.transition = ''; TR.durSec = 0;
      TR.curve = []; TR.addPnlRealized = 0; TR.hadAdds = false;
      acctResetTo(cap0);   // 每局独立初始本金(可在练习设置里配置, 默认10万U)
      await setTF(tf, { deferRender: true });
      const arr = DATA.levels[activeTF].candles;
        const len = arr.length;
        let startIdx;
        if (rep){
          const idx = idxOfTsArr(arr, rep.startTs);
          if (idx == null || idx < TR.LOOKBACK || idx + TR.maxStep > len - 1) continue;
          startIdx = idx;
        } else {
          const cs = arr.map(c => ({ time:c[0], open:c[1], high:c[2], low:c[3], close:c[4] }));
          let minLo = TR.LOOKBACK;
          if (drillOnly && (activeTF === '1D' || activeTF === '1W') && DRILL_INCEPTION[sym]){
            const isWk = activeTF === '1W';
            const availTimes = cs.map(c => (isWk && typeof barAvailTs === 'function') ? barAvailTs(c.time, '1W') : c.time);
            const plan = fitDrillWindow(availTimes, minLo, TR.maxStep, DRILL_INCEPTION[sym]);
            const unitTxt = isWk ? '周' : '个交易日';
            const tfName = isWk ? '周线' : '日线';
            if (!plan || !plan.ok){
              const avail = plan ? plan.avail : 0;
              drillShortMsg = symSel
                ? `${sym} 可下钻区间约 ${avail} ${unitTxt}（起点 ${_drillYmd(DRILL_INCEPTION[sym])}），不足最低 ${DRILL_MIN_STEPS} 步；请改用「进入复盘」`
                : `所选范围内可下钻区间不足最低 ${DRILL_MIN_STEPS} 步；请调整筛选条件或改用「进入复盘」`;
              if (symSel) break;
              continue;
            }
            minLo = plan.minLo;
            TR.maxStep = plan.steps;
            if (TR.maxStep < userSteps){
              const reason = plan.clamped
                ? (symSel ? `${sym} 可下钻区间约 ${plan.avail} ${unitTxt}（起点 ${_drillYmd(DRILL_INCEPTION[sym])}）` : `当前区间可下钻长度不足 ${userSteps} 步`)
                : (symSel ? `${sym} ${tfName}历史可用步数不足 ${userSteps} 步` : `当前标的${tfName}历史不足 ${userSteps} 步`);
              drillClampMsg = `${reason}，本局步数已自动调为 ${TR.maxStep} 步${plan.usedMinBg ? '（小周期背景已缩减）' : ''}`;
            }
          }
          let maxHi = len - TR.maxStep - 2;
          if (rangeHint && Number.isFinite(rangeHint.minTs)) {
            let hiIdx = maxHi;
            let loIdx = minLo;
            for (let k = minLo; k <= maxHi; k++) {
              if (cs[k].time >= rangeHint.minTs) { loIdx = k; break; }
            }
            if (Number.isFinite(rangeHint.maxTs)) {
              let foundHi = loIdx;
              for (let k = loIdx; k <= maxHi; k++) {
                if (cs[k].time <= rangeHint.maxTs) foundHi = k;
                else break;
              }
              hiIdx = Math.max(loIdx, foundHi);
            }
            minLo = loIdx;
            maxHi = Math.max(loIdx, hiIdx);
          }
          startIdx = pickStartByDrill(cs, minLo, maxHi,
            TR.maxStep, drill, avoid ? trRecentLoad() : null);
        }
        TR.sym = sym; TR.tf = activeTF;
        TR.startIdx = startIdx;
        TR.startTs = arr[startIdx][0];
        enterReplay(arr[startIdx][0]);
      deferredRender = false;
      applyBlind(true);
      trainerChartLock(true);
      document.getElementById('trainerBanner').style.display = 'none';
      trRecentPush(sym, TR.tf, TR.startTs);
      recordEquity();
      prBegin(rep, drill, avoid);
      if (typeof structureAnnotatorRefresh === 'function') structureAnnotatorRefresh();
      startTrainerTimer();
      updateTrainerUI();
      lockViewport(true);
      if (typeof alignPanes === 'function') alignPanes();
      if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
      if (typeof setSideTab === 'function') setSideTab('trade');
      if (typeof window.syncSBgHud === 'function') window.syncSBgHud();
      requestAnimationFrame(() => {
        window.CoverageUI?.refresh?.();
        if (typeof window.renderLogicSidebar === 'function') window.renderLogicSidebar();
      });
      if (drillClampMsg){
        window.showToast?.('ℹ ' + drillClampMsg, 'info', 4200);
      } else {
        try {
          if (!localStorage.getItem('chanlun.trainer.hinted')) {
            localStorage.setItem('chanlun.trainer.hinted', '1');
            window.showToast?.('盲测开始 · → 步进 · B/S 下单', 'info', 1800);
          }
        } catch {}
      }
      return;
    }
    notifyErr(rep
      ? '重练定位失败：该区间已不在当前数据范围内'
      : (drillShortMsg || '随机定位失败，请调整筛选范围后重试'));
    TR.active = false;   // 失败路径恢复按钮态(避免卡在"练习中")
    if (deferredRender) refreshAll();
    if (typeof shelfDetectorRefresh === 'function') shelfDetectorRefresh();
    if (typeof structureAnnotatorRefresh === 'function') structureAnnotatorRefresh();
    updateTrainerUI();
  } catch (e){
    TR.active=false; applyBlind(false); trainerChartLock(false);
    if (deferredRender) try { refreshAll(); } catch {}
    notifyErr('练习器启动失败：' + e.message);
    console.error(e);
    updateTrainerUI();
  }
}

function updateTrainerStepUI(){
  const progEl = document.getElementById('trainerProgress');
  if (progEl) {
    progEl.textContent = `${TR.step}/${TR.maxStep} · 判断 ${TR.research?.decisions.length||0} · 平仓 ${TR.session.length} 次`;
    progEl.style.setProperty('--prog', String(Math.min(1, TR.step / Math.max(1, TR.maxStep))));
  }
  const ffBtn = document.getElementById('trainerFastCp');
  if (ffBtn && TR.qbCheckpoints && TR.qbCheckpoints.length){
    const hasCp = TR.qbCheckpoints.some(cp => !cp.shown);
    ffBtn.style.display = hasCp ? '' : 'none';
    ffBtn.disabled = !hasCp;
  }
  if (TR.marks && TR.marks.length){
    const bar = curBar();
    const curMark = TR.marks.find(m => bar && m.t === bar.time);
    const sigBtn = document.getElementById('trainerSignal');
    const watBtn = document.getElementById('trainerWatch');
    if (sigBtn && watBtn){
      sigBtn.classList.toggle('active', !!curMark && curMark.kind === 'signal');
      watBtn.classList.toggle('active', !!curMark && curMark.kind === 'watch');
    }
  }
}

function trainerStep(){
  if (!trLocked()) return;
  if (window.isTopModalBlocking?.({ includeOverlays: true })
    || window.isPostTradeTagOpen?.() || window.isTagStudioOpen?.() || window.isDrillEntryOpen?.()
    || window.isTraderReplayOpen?.() || window.isEquityCurveModalOpen?.()) return;
  if(prDraft){
    const hint=prPick?prEl('practicePickHint'):prEl('prDecisionError');
    hint.textContent='请先完成选点并保存判断，或关闭判断面板。';
    return;
  }
  closePosPopup();
  hideQbankPrompt();
  stopPlay();
  TR.step++;
  stepReplay(1, { fromTrainerStep: true });
  if(!trLocked())return;
  recordEquity();
  prCheckpoint({ throttle: true });
  qbCheckCheckpoint();
  if (TR.step >= TR.maxStep){ revealTrainer(true); return; }
  updateTrainerStepUI();
  lockViewport();
}

function trainerStepMany(count = 5){
  const n = Math.max(1, Math.min(20, Number(count) || 5));
  if (!trLocked()) return 0;
  let moved = 0;
  for (let i = 0; i < n; i++){
    if (!trLocked() || prDraft) break;
    if (window.isTopModalBlocking?.({ includeOverlays: true })
      || window.isPostTradeTagOpen?.() || window.isTagStudioOpen?.() || window.isDrillEntryOpen?.()
      || window.isTraderReplayOpen?.() || window.isEquityCurveModalOpen?.()) break;
    const prevTrades = TR.session.length;
    const prevPos = positions.length;
    const prevStep = TR.step;
    trainerStep();
    if (TR.step === prevStep && trLocked()) break;
    moved++;
    if (!trLocked()) break;
    if (TR.session.length > prevTrades || positions.length !== prevPos){
      window.showToast?.(`⏩ 快进 ${moved} 根，遇止损/平仓事件已自动暂停`, 'info', 2200);
      break;
    }
    if (!document.getElementById('qbankPromptBox')?.hidden){
      window.showToast?.(`⏩ 快进 ${moved} 根，已到达决策点`, 'info', 2000);
      break;
    }
    if (window.isPostTradeTagOpen?.()) break;
  }
  return moved;
}
window.trainerStepMany = trainerStepMany;

function revealTrainer(auto, note){
  if (!TR.active || TR.revealed) return;
  if (typeof prFlushCheckpoint === 'function') prFlushCheckpoint();
  window.closeDrillEntry?.({ force: true });
  hideQbankPrompt();
  prCloseDecision();
  window.PostTradeTagCard?.setDeferred?.(true);
  while (positions.length) closePosObj(positions[0], 1, auto ? '步数走满，按收盘结算' : '主动揭示，按收盘结算', '练习结束结算', true);
  prFinish();
  recordEquity();                  // 全部平仓后的终值点
  const endCapital = acctBal();   // 全部平仓后 = 本局最终净值(revealed 置位前抓取, 模式仍为 trainer)
  TR.addGain = +(TR.addPnlRealized || 0).toFixed(2);
  TR.ddActual = +maxDrawdown(TR.curve, 'eq').toFixed(2);
  TR.ddCf = +maxDrawdown(TR.curve, 'cf').toFixed(2);
  // 结束原因: 三条揭示路径各自标注, 存档与横幅可见, 避免争议
  TR.endReason = (note && String(note).includes('爆仓')) ? '账户爆仓'
    : (auto ? '步数走满' : '手动揭示');
  TR.revealed = true;
  const _cbReveal = typeof curBar === 'function' ? curBar() : null;
  TR.endTs = (_cbReveal && Number.isFinite(_cbReveal.time) && _cbReveal.time >= (TR.startTs || 0)) ? _cbReveal.time : TR.startTs;
  finishSessionMeta();   // 用时 + 题目描述/趋势转换(replayT 清空前结算)
  stopPlay();
  // 展开完整数据(笔/段/中枢/买卖点随 before() 自动补全未来段), 但保持练习会话直到再来一局/退出
  replayT = null;
  document.getElementById('replayCtl').style.display = 'none';
  document.getElementById('replayInfo').textContent = '';
  document.getElementById('replayBtn').textContent = '进入复盘';
  document.getElementById('replayBtn').classList.remove('active');
  trainerChartLock(false);
  _trUserSpan = null;
  applyBlind(false);
  TR.endCapital = endCapital;
  try {
    const rawBars = typeof candlesFor === 'function' ? candlesFor('raw') : [];
    if (rawBars.length && window.ReviewAuditCore?.analyzeDrillWindow) {
      const sIdx = Math.max(0, Number(TR.startIdx) || 0);
      const walked = Number(TR.step) || 0;
      const span = walked >= 12 ? walked : Math.max(walked, Number(TR.maxStep) || 20);
      const eIdx = Math.min(rawBars.length - 1, sIdx + Math.max(12, span));
      const winBars = rawBars.slice(sIdx, eIdx + 1);
      const tfSec = TR.tf === '1W' ? 604800 : 86400;
      TR.autoStats = window.ReviewAuditCore.analyzeDrillWindow(winBars, {
        tfSec,
        isCrypto: false,
        trades: TR.session || [],
        cond: TR.endReason === '账户爆仓' ? '爆仓' : '完成',
        liquidated: TR.endReason === '账户爆仓',
      });
    }
  } catch {}
  archiveSession(TR.endReason === '账户爆仓' ? '爆仓' : '完成');
  if (TR.caseRef && typeof window.QBankUI?.recordMainTrainerRun === 'function'){
    window.QBankUI.recordMainTrainerRun(TR.caseRef.id, {
      pnl: endCapital - (TR.capital0 || INIT_CAPITAL),
      pct: (endCapital - (TR.capital0 || INIT_CAPITAL)) / (TR.capital0 || INIT_CAPITAL),
      steps: TR.step,
      seconds: TR.durSec,
    });
  }
  if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
  // 先完成所有 DOM 结构显隐（答案横幅/顶部栏/侧栏 Tab），再一次性更新图表与 fitContent，避免双次 ResizeObserver 重绘
  showAnswerBanner();
  updateTrainerUI();
  if (typeof setSideTab === 'function') setSideTab('practice');
  window.PosManager?.toggle?.(false);
  if (window.isPostTradeTagOpen?.()) window.PostTradeTagCard?.close?.(false);
  renderJournal();
  refreshAll();
  if (typeof window.syncCasePriceLines === 'function') window.syncCasePriceLines();
  if (typeof window.StructureAnnotator?.onTrainerReveal === 'function') window.StructureAnnotator.onTrainerReveal(TR.archiveId);
  chart.timeScale().fitContent();
  window.PostTradeTagCard?.setDeferred?.(false);
}

function endTrainer(){
  if (typeof prFlushCheckpoint === 'function') prFlushCheckpoint();
  window.closeDrillEntry?.({ force: true });
  if (window.ReviewAuditUI?.isActiveFor?.('main')) window.ReviewAuditUI.closeAuditDock();
  window._mainReviewSession = null;
  TR.auditVisual = null;
  TR.spotPickCb = null;
  window._mainSpotPickActive = false;
  const wasCaseDataset = !!DATA?._isCaseDataset;
  prCloseDecision();
  PracticeStore.active(null);
  TR.active = false; TR.revealed = false; TR.session = []; TR.startTs = null; TR.endTs = null; TR.caseRef = null; TR.casePool = null; TR.qbQuestion = null; TR.qbCheckpoints = null;
  TR.archivedRow = null; TR.autoStats = null; TR.repeatOfSessionId = null;
  hideQbankPrompt();
  stopTrainerTimer();
  TR.marks = [];   // 清掉信号K/观察标记, 避免结束后残留到复盘图表
  trainerChartLock(false);
  applyBlind(false);
  if (inReplay()) exitReplay({ deferRender: true });
  document.getElementById('trainerBanner').style.display = 'none';
  if (wasCaseDataset && typeof window.exitCaseDataset === 'function'){
    window.exitCaseDataset();
  } else {
    if (typeof window.clearMainChartCaseOverlay === 'function') window.clearMainChartCaseOverlay();
    renderJournal();
    refreshAll();
    if (typeof setSideTab === 'function') setSideTab('logic');
    if (typeof setDefaultReadableRange === 'function') setDefaultReadableRange();
    else chart.timeScale().fitContent();
  }
  updateTrainerUI();
}

// ==================== 题库真题直接进入主图真实盲测练习模式 ====================
async function enterCaseTrainer(c, opts = {}){
  if (!c) return;
  if (TR.active){
    if (TR.revealed) endTrainer();
    else { window.showToast?.('⚠ 当前有进行中的练习，请先结束或放弃后再练新题', 'warn', 2600); return; }
  }
  if (positions.length){
    window.showToast?.('⚠ 当前有未平仓持仓，请先平仓再开始练习', 'warn', 2600);
    return;
  }
  try {
    await window.loadCaseDatasetOnMainChart(c, { silent: true, hideOverlay: true });
    const arr = L()?.candles || [];
    if (arr.length < 12) throw Error('该真题 K 线数量不足，无法进入主图练习');
    // 严格定位到入场前的最后一根已完成 K 线（零未来函数），让用户亲手在原开仓决策点附近操作
    let startIdx;
    if (c.source === 'live'){
      const openBucket = Math.floor(c.opened / 900) * 900;
      startIdx = arr.findLastIndex(b => b[0] < openBucket);
      if (startIdx < 5) startIdx = arr.findLastIndex(b => b[0] <= c.opened);
    } else {
      startIdx = arr.findLastIndex(b => b[0] <= c.opened);
    }
    if (startIdx < 5) startIdx = Math.min(20, Math.floor(arr.length / 3));
    const fwdAvail = arr.length - 1 - startIdx;
    if (fwdAvail < 2) throw Error('该真题入场后缺少可供练习的后续 K 线');

    const cap0 = Math.max(1000, +(document.getElementById('trCapitalInput')?.value) || INIT_CAPITAL);
    const q = opts.question || null;
    let maxStep = Math.min(fwdAvail, c.source === 'live' ? 96 : 60);
    const checkpoints = [];
    if (q && (q.kind === 'hold' || q.kind === 'exit') && Number.isFinite(q.ts)){
      const cpIdx = arr.findLastIndex(b => b[0] <= q.ts);
      if (cpIdx > startIdx){
        checkpoints.push({ ts: arr[cpIdx][0], kind: q.kind, prompt: q.prompt });
        maxStep = Math.min(fwdAvail, Math.max(maxStep, cpIdx - startIdx + 16));
      }
    }
    TR.LOOKBACK = Math.min(200, Math.max(20, startIdx));
    TR.maxStep = maxStep;
    TR.step = 0; TR.session = []; TR.revealed = false; TR.active = true;
    TR.research = null; TR.archiveId = null; prCloseDecision();
    TR.startWallTs = Date.now();
    TR.endCapital = cap0;
    TR.drill = c.source === 'live' ? '实盘真题' : '精选题库';
    TR.capital0 = cap0;
    TR.marks = []; TR.desc = ''; TR.transition = ''; TR.durSec = 0;
    TR.curve = []; TR.addPnlRealized = 0; TR.hadAdds = false;
    TR.caseRef = c;
    TR.casePool = opts.pool || null;
    TR.qbQuestion = q;
    TR.qbCheckpoints = checkpoints;
    TR.qbGraded = false;
    TR.sym = c.sym;
    TR.tf = activeTF;
    TR.startIdx = startIdx;
    TR.startTs = arr[startIdx][0];

    acctResetTo(cap0);
    window._qbankCaseOverlay = c;
    if (typeof window.syncCasePriceLines === 'function') window.syncCasePriceLines();
    if (typeof window.renderCaseBanner === 'function') window.renderCaseBanner(null);

    enterReplay(TR.startTs);
    applyBlind(true);
    trainerChartLock(true);
    document.getElementById('trainerBanner').style.display = 'none';
    recordEquity();
    prBegin(null, TR.drill, false);
    if (typeof structureAnnotatorRefresh === 'function') structureAnnotatorRefresh();
    startTrainerTimer();
    updateTrainerUI();
    lockViewport(true);
    if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
    if (typeof setSideTab === 'function') setSideTab('trade');
    if (q){
      const kindLabel = { entry: '开仓', reentry: '再入场', hold: '持有/兑现', exit: '离场' }[q.kind] || '开仓';
      const cpBars = checkpoints.length ? arr.findLastIndex(b => b[0] <= checkpoints[0].ts) - startIdx : 0;
      if (q.kind === 'entry' || q.kind === 'reentry') showQbankPrompt(kindLabel, q.prompt, 'B / S 下单 · → 步进');
      else showQbankPrompt(kindLabel, `${kindLabel}${cpBars > 0 ? `（约 ${cpBars} 根后到决策点）` : ''}`, 'B / S 下单 · → 步进 · 可点顶栏直达决策点', { canFastFwd: cpBars > 0 });
    } else {
      window.showToast?.('已载入真题 · → 步进 · B/S 下单', 'ok', 1800);
    }
  } catch (e) {
    window.showToast?.('✗ ' + (e?.message || e), 'err', 3400);
  }
}
window.enterCaseTrainer = enterCaseTrainer;

// ==================== 题库决策点提示与自评 ====================
function showQbankPrompt(kindLabel, text, hint, opts = {}){
  const el = document.getElementById('qbankPromptBox');
  if (!el) return;
  const qs = window.QBankUI?.getQueueStatus?.();
  const qBadge = qs?.active
    ? `<span class="qbp-queue tnum">队列 ${qs.pos}/${qs.total}</span>`
    : '';
  const qBar = qs?.active
    ? `<div class="qbp-prog"><i style="width:${Math.round((qs.pos / Math.max(1, qs.total)) * 100)}%"></i></div>`
    : '';
  el.hidden = false;
  el.innerHTML = `<div class="qbp-head"><span class="qbp-tag">🧩 题目 · ${prEscape(kindLabel)}${qBadge}</span><span style="display:flex;gap:6px">${opts.canFastFwd ? '<button type="button" class="btn btn-primary qbp-close" id="qbpFastFwd">⏩ 到决策点</button>' : ''}<button type="button" class="btn qbp-close" id="qbpClose">知道了，继续</button></span></div>
    ${qBar}<div class="qbp-text">${prEscape(text)}</div>${hint ? `<div class="qbp-hint">${prEscape(hint)}</div>` : ''}`;
  document.getElementById('qbpClose').onclick = hideQbankPrompt;
  document.getElementById('qbpFastFwd')?.addEventListener('click', qbFastForwardToCheckpoint);
}
function hideQbankPrompt(){
  const el = document.getElementById('qbankPromptBox');
  if (el){ el.hidden = true; el.innerHTML = ''; }
}
function qbCheckCheckpoint(){
  if (!TR.qbCheckpoints?.length || replayT == null) return false;
  const due = TR.qbCheckpoints.filter(cp => !cp.shown && replayT >= cp.ts);
  if (!due.length) return false;
  for (const cp of due) cp.shown = true;
  stopPlay();
  const cp = due[due.length - 1];
  const kindLabel = cp.kind === 'hold' ? '持有/兑现' : '离场';
  showQbankPrompt(kindLabel, cp.prompt, positions.length ? '按你的规则处理当前持仓后再继续步进' : '你当前空仓：如果此刻持有同方向仓位，你会怎么做？想好后继续');
  return true;
}
function qbFastForwardToCheckpoint(){
  if (!trLocked() || !TR.qbCheckpoints?.length) return;
  const nextCp = TR.qbCheckpoints.find(cp => !cp.shown);
  if (!nextCp) return;
  hideQbankPrompt();
  closePosPopup();
  stopPlay();
  let guard = 0;
  while (trLocked() && replayT != null && replayT < nextCp.ts && TR.step < TR.maxStep && guard++ < 600){
    TR.step++;
    stepReplay(1);
    if (!trLocked()) return;
    recordEquity();
  }
  qbCheckCheckpoint();
  if (TR.step >= TR.maxStep){ revealTrainer(true); return; }
  updateTrainerUI();
  lockViewport();
}

async function quitTrainer(){
  if (!TR.active) return;
  window.closeDrillEntry?.({ force: true });
  if (TR.revealed){ endTrainer(); return; }
  const ok = await window.uiDialog?.confirm({
    title: '放弃本次练习？',
    body: '未平仓仓位将退还保证金，本局将标记为「放弃」存档。',
    confirmLabel: '确认放弃',
    tone: 'danger',
  });
  if (!ok || !TR.active || TR.revealed) return;
  for (const p of positions) acctAdj(posMargin(p));   // 弃局退还未平仓保证金(不计盈亏; 浮盈加仓部分本就不是余额划出)
  positions = [];
  TR.endCapital = acctBal();   // 已平仓单盈亏已结算进余额
  finishSessionMeta();
  archiveSession('放弃');
  endTrainer();
  const b = document.getElementById('trainerBanner');
  b.innerHTML = '<span>已放弃本次练习（未计入统计）</span>';
  b.style.display = 'flex';
  setTimeout(() => { if (!TR.active) b.style.display = 'none'; }, 2500);
}

function showAnswerBanner(extra){
  const el = document.getElementById('trainerBanner');
  const n = PracticeCore.positions(TR.session).filter(p=>p.closed).length;
  const tot = TR.session.reduce((a,r) => a + r.pnl_u, 0);
  // 净盈亏率 = 对本局初始本金的净盈亏(而不是逐笔保证金收益率的加总)
  const pct = tot / (TR.capital0 || INIT_CAPITAL) * 100;
  const sigN = (TR.marks || []).filter(m => m.kind === 'signal').length;
  const watN = (TR.marks || []).filter(m => m.kind === 'watch').length;
  const origCase = TR.caseRef || null;
  const qbq = TR.qbQuestion || null;
  const qsNow = qbq ? window.QBankUI?.getQueueStatus?.() : null;
  const qBadgeHtml = qsNow?.active ? `<span class="qbp-queue tnum">队列 ${qsNow.pos}/${qsNow.total}</span>` : '';
  const gradeHtml = qbq
    ? `<span class="tb-item qb-grade-box" style="display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap;border:1px solid var(--accent-border);background:var(--surface-2);padding:3px 9px;border-radius:8px">
        ${qBadgeHtml}<b>自评：</b>
        <button class="btn btn-outline" data-qb-grade="right">✅ 答对 <kbd>1</kbd></button>
        <button class="btn btn-outline" data-qb-grade="partial">🟡 部分对 <kbd>2</kbd></button>
        <button class="btn btn-outline" data-qb-grade="wrong">❌ 答错 <kbd>3</kbd></button>
        <label style="font-size:12px;display:inline-flex;align-items:center;gap:4px"><input type="checkbox" id="qbGradeViolated"> 违纪 <kbd>V</kbd></label>
        <span id="qbGradeMsg" style="font-size:12px"></span>
      </span>
      <span class="tb-item" style="font-size:12px;max-width:520px">参考答案：${prEscape(qbq.answer || '—')}</span>`
    : '';
  const ico = name => (window.MarketShared?.ico ? window.MarketShared.ico(name) : '');
  const origHtml = origCase
    ? (origCase.replaySpot
      ? `<span class="tb-item" style="border:1px solid var(--border);padding:2px 8px;border-radius:6px">★ 点位：<b>${prEscape(origCase.sym)} ${origCase.dir === 1 ? '多' : '空'}</b> · 参考 ${origCase.avg}${origCase.stop > 0 ? ` · 损 ${origCase.stop}` : ''}</span>`
      : `<span class="tb-item" style="border:1px solid var(--border);padding:2px 8px;border-radius:6px">原${origCase.source === 'live' ? '实盘' : '精选'}：<b>${prEscape(origCase.sym)} ${origCase.dir === 1 ? '多' : '空'}</b> · ${origCase.avg} → ${origCase.exit} · <b style="color:${origCase.pnl >= 0 ? 'var(--up)' : 'var(--down)'}">${Number.isFinite(origCase.pnl) ? (origCase.pnl >= 0 ? '+' : '') + origCase.pnl.toFixed(2) + 'U' : '未知'}</b></span>`) +
      `<span><button class="btn btn-outline" id="trOpenCaseCardBtn">复盘卡</button></span>`
    : '';
  const scoreRow = (TR.archiveId && typeof PracticeStore !== 'undefined' ? PracticeStore.list(true).find(s => s.id === TR.archiveId) : null)
    || TR.archivedRow
    || { id: TR.archiveId, cond: TR.endReason === '账户爆仓' ? '爆仓' : '完成', steps: TR.step, maxSteps: TR.maxStep, sym: TR.sym || DATA?.meta?.symbol, tf: TR.tf, trades: TR.session, drillEval: TR.autoStats ? { autoStats: TR.autoStats } : null, repeatOfSessionId: TR.repeatOfSessionId || null };
  const scoreBadgeHtml = window.PracticeGoals?.renderScoreBadgeHtml
    ? window.PracticeGoals.renderScoreBadgeHtml(scoreRow)
    : '';
  const tls = window.ReviewAuditCore?.buildPositionTimelines ? window.ReviewAuditCore.buildPositionTimelines(scoreRow) : [];
  const auditDone = tls.filter(t => scoreRow?.tradeAudits?.[t.posKey]?.completed || scoreRow?.tradeAudits?.[t.posKey]?.entry?.verdict).length;
  const auditBtnHtml = tls.length
    ? `<span><button type="button" class="btn tr-audit-cta" id="trStartAuditBtn" title="隐藏未来K线，逐笔复核买卖点决策">${ico('target')} 盲视重审 (${auditDone}/${tls.length})</button></span>`
    : '';
  const missedCnt = Array.isArray(scoreRow?.missedSpots) ? scoreRow.missedSpots.length : 0;
  const spotBtnHtml = TR.archiveId
    ? `<span><button type="button" class="btn btn-outline" id="trSpotPickBtn" title="${missedCnt ? '管理本局漏单与忍手，支持继续图上补标' : '在图上点击K线补标漏单或忍手'}">★ ${missedCnt ? `漏单/忍手 (${missedCnt})` : '补标漏单'}</button></span>`
    : '';
  const prevRepeatId = scoreRow?.repeatOfSessionId || TR.repeatOfSessionId || null;
  const prevRepeatRow = prevRepeatId && typeof PracticeStore !== 'undefined'
    ? PracticeStore.list(true).find(s => String(s?.id) === String(prevRepeatId))
    : null;
  const repeatCmpHtml = prevRepeatRow && window.ReviewAuditUI?.renderRepeatCompareHtml
    ? window.ReviewAuditUI.renderRepeatCompareHtml(prevRepeatRow, scoreRow)
    : '';
  el.innerHTML =
    `<b class="tb-title">${DATA.meta.symbol} · ${TR.tf}</b>` +
    `<span id="trBannerScoreSlot">${scoreBadgeHtml}</span>` +
    `<span class="tb-item">${fmtTimeReal(TR.startTs)} · ${TR.step}根</span>` +
    (TR.endReason ? `<span class="tb-item"><b>${TR.endReason}</b></span>` : '') +
    (TR.desc ? `<span class="tb-item"><b>${TR.desc}</b>${TR.transition ? ` · ${TR.transition}` : ''}</span>` : '') +
    `<span class="tb-item">${fmtDur(TR.durSec)}</span>` +
    `<span class="tb-item"><b>${n}笔</b> · <b class="tnum" style="color:${tot >= 0 ? 'var(--up)' : 'var(--down)'}">${tot >= 0 ? '+' : ''}${tot.toFixed(1)}U (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)</b></span>` +
    origHtml +
    gradeHtml +
    (TR.drill ? `<span class="ts-badge" title="本局专项">${TR.drill}</span>` : '') +
    ((sigN || watN) ? `<span class="tb-item">信号<b>${sigN}</b> · 观察<b>${watN}</b></span>` : '') +
    `<button type="button" class="eq-zoom-wrap" id="trBannerCurveBtn" title="点击放大查看本局资金曲线">净值 ${equitySparkSvg(TR.curve, 168, 34, TR.capital0)}<span class="eq-zoom-ico" aria-hidden="true">⤢</span></button>` +
    (TR.hadAdds ? `<span class="tb-item" title="对照口径: 仅首仓、出场时点/比例与实际一致">加仓 <b class="tnum" style="color:${(TR.addGain || 0) >= 0 ? 'var(--up)' : 'var(--down)'}">${(TR.addGain || 0) >= 0 ? '+' : ''}${(TR.addGain || 0).toFixed(1)}U</b> · 回撤 ${(TR.ddActual || 0).toFixed(1)}% vs ${(TR.ddCf || 0).toFixed(1)}%</span>` : '') +
    auditBtnHtml +
    spotBtnHtml +
    (TR.research ? `<span><button class="btn btn-outline" id="trReviewBtn">复盘</button></span>` : '') +
    `<span><button class="btn btn-outline" id="trJumpBtn" title="跳回本局练习的K线区间">${ico('compass')} 起点</button></span>` +
    (Number.isFinite(Number(TR.startTs)) ? `<span><button class="btn btn-outline" id="trRetryBtn" title="用同一品种/级别/起点再盲练一局（揭晓后自动对照战绩）">${ico('refresh')} 二刷</button></span>` : '') +
    (extra ? `<span class="tb-item" style="color:var(--down); font-weight:700;">${extra}</span>` : '') +
    `<button type="button" class="btn tr-banner-close" id="trBannerClose" title="收起横幅，方便看图（可随时再展开）" aria-label="收起答案横幅">收起 ▴</button>` +
    `<button type="button" class="btn tr-banner-expand" id="trBannerExpand" title="展开完整揭晓横幅（含盲视重审、趋势打标与二刷）">揭晓摘要 · 展开 ▾</button>` +
    repeatCmpHtml +
    (TR.archiveId ? `<div class="pg-regime-slot" id="trBannerRegimeSlot"></div>` : '');
  const mountTrRegime = () => {
    const regSlot = document.getElementById('trBannerRegimeSlot');
    if (!regSlot || !TR.archiveId) return;
    if (window.ReviewAuditUI?.mountDrillEvalBar && window.PracticeGoalsCore) {
      window.ReviewAuditUI.mountDrillEvalBar(regSlot, scoreRow, {
        sessionId: TR.archiveId,
        onChange: (_reg, ev) => {
          if (TR.archivedRow && String(TR.archivedRow.id) === String(TR.archiveId)) {
            TR.archivedRow.regimeTag = _reg;
            TR.archivedRow.drillEval = { ...(TR.archivedRow.drillEval || {}), ...ev };
          }
        },
      });
    } else if (window.PracticeGoals?.mountRegimeConfirm) {
      window.PracticeGoals.mountRegimeConfirm(regSlot, scoreRow, { sessionId: TR.archiveId });
    }
  };
  if (window.PracticeGoalsCore && (window.ReviewAuditUI?.mountDrillEvalBar || window.PracticeGoals?.mountRegimeConfirm)) {
    mountTrRegime();
  } else if (window.LazyFeatures?.ensure) {
    const aid = TR.archiveId;
    window.LazyFeatures.ensure('goals').then(() => {
      if (TR.archiveId !== aid || !TR.revealed) return;
      const slot = document.getElementById('trBannerScoreSlot');
      if (slot && !scoreBadgeHtml && window.PracticeGoals?.renderScoreBadgeHtml) {
        slot.innerHTML = window.PracticeGoals.renderScoreBadgeHtml(scoreRow);
      }
      mountTrRegime();
    }).catch(() => {});
  }
  el.style.display = 'flex';
  el.classList.remove('banner-in', 'is-collapsed');
  requestAnimationFrame(() => el.classList.add('banner-in'));
  document.getElementById('trBannerClose')?.addEventListener('click', () => { el.classList.add('is-collapsed'); });
  document.getElementById('trBannerExpand')?.addEventListener('click', () => { el.classList.remove('is-collapsed'); });
  document.getElementById('trRetryBtn')?.addEventListener('click', () => {
    if (TR.active && !TR.revealed) { window.showToast?.('⚠ 当前有进行中的练习，请先结束再重练', 'warn'); return; }
    if (positions.length) { window.showToast?.('⚠ 当前有未平仓持仓，请先平仓再开始练习', 'warn'); return; }
    const steps = TR.maxStep || TR.step || 200;
    const repeat = {
      sym: TR.sym || DATA?.meta?.symbol,
      tf: TR.tf,
      startTs: TR.startTs,
      steps,
      capital0: TR.capital0,
      id: TR.archiveId,
      mode: TR.research?.mode,
      rule: TR.research?.rule,
    };
    window.ReviewAuditUI?.closeAuditDock?.();
    TR.maxStep = Math.min(500, Math.max(20, +steps || 200));
    enterTrainer({ repeat });
  });
  document.getElementById('trStartAuditBtn')?.addEventListener('click', () => {
    registerMainAuditAdapter();
    window.ReviewAuditUI?.openAuditDock?.('main', { session: getActiveMainAuditSession() });
  });
  document.getElementById('trSpotPickBtn')?.addEventListener('click', () => {
    registerMainAuditAdapter();
    const s = getActiveMainAuditSession();
    const hasSpots = Array.isArray(s?.missedSpots) && s.missedSpots.length > 0;
    window.ReviewAuditUI?.openAuditDock?.('main', hasSpots ? { session: s, openSpots: true } : { session: s, startSpotPick: true });
  });
  document.getElementById('trBannerCurveBtn')?.addEventListener('click', () => {
    openTrainerCurveModal({
      curve: TR.curve,
      base: TR.capital0,
      title: `本局资金曲线 · ${DATA.meta.symbol} ${TR.tf}`,
      subtitle: `起点 ${fmtTimeReal(TR.startTs)} · 走了 ${TR.step} 根 · 初始本金 ${(TR.capital0 || INIT_CAPITAL).toLocaleString('en-US')}U`,
    });
  });
  const review = document.getElementById('trReviewBtn');
  if (review) review.onclick = () => {
    if (typeof setSideTab === 'function') setSideTab('practice');
    const item = document.querySelector(`#trHistory [data-tsid="${TR.archiveId}"]`);
    const detail = item?.querySelector('.ts-detail');
    if (detail){detail.style.display='block';item.classList.add('is-expanded');detail.querySelector('.pr-review')?.setAttribute('open','');item.scrollIntoView({block:'nearest'});}
  };
  const openCardBtn = document.getElementById('trOpenCaseCardBtn');
  if (openCardBtn && origCase) openCardBtn.onclick = () => {
    if (typeof LazyFeatures !== 'undefined') LazyFeatures.ensure('qbank').then(() => window.QBankUI?.openStudio({ caseId: origCase.id }));
    else window.QBankUI?.openStudio({ caseId: origCase.id });
  };
  if (qbq) {
    const applyQbGrade = grade => {
      TR.qbGraded = grade;
      const violated = !!document.getElementById('qbGradeViolated')?.checked;
      const res = window.QBankUI?.gradeQuestion?.(qbq.id, grade, { violated, myPnl: tot });
      el.querySelectorAll('[data-qb-grade]').forEach(x => {
        x.classList.toggle('btn-primary', x.dataset.qbGrade === grade);
      });
      const msg = document.getElementById('qbGradeMsg');
      if (msg) {
        const nextBtn = res?.hasNext
          ? ' · <button class="btn btn-primary" id="qbNextQ">下一题 <kbd>Space</kbd></button>'
          : (res?.queue?.total > 0 ? ' · <button class="btn btn-primary" id="qbNextQ">完成本轮 <kbd>Space</kbd></button>' : '');
        msg.innerHTML = res?.nextLabel ? `已记录 · 下次 ${prEscape(res.nextLabel)}${nextBtn}` : '已记录';
      }
      document.getElementById('qbNextQ')?.addEventListener('click', () => { endTrainer(); window.QBankUI?.nextInQueue?.(); });
    };
    el.querySelectorAll('[data-qb-grade]').forEach(b => b.onclick = () => applyQbGrade(b.dataset.qbGrade));
    const violChk = document.getElementById('qbGradeViolated');
    if (violChk) violChk.onchange = () => { if (TR.qbGraded) applyQbGrade(TR.qbGraded); };
    window._applyActiveQbGrade = applyQbGrade;
  } else {
    window._applyActiveQbGrade = null;
  }
  if (!window.__qbRevealKbdBound) {
    window.__qbRevealKbdBound = true;
    document.addEventListener('keydown', e => {
      if (!TR.active || !TR.revealed || !TR.qbQuestion || typeof window._applyActiveQbGrade !== 'function') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable)) return;
      if (window.uiDialog?.isOpen?.() || window.isSymPaletteOpen?.() || window.isKbdModalOpen?.()
          || window.isCryptoDrillOpen?.() || window.isTagStudioOpen?.() || window.isPostTradeTagOpen?.()
          || (window.isReviewAuditExpanded ? window.isReviewAuditExpanded() : window.isReviewAuditOpen?.())) return;
      const k = String(e.key || '').toLowerCase();
      if (k === '1') { e.preventDefault(); e.stopImmediatePropagation(); window._applyActiveQbGrade('right'); }
      else if (k === '2') { e.preventDefault(); e.stopImmediatePropagation(); window._applyActiveQbGrade('partial'); }
      else if (k === '3') { e.preventDefault(); e.stopImmediatePropagation(); window._applyActiveQbGrade('wrong'); }
      else if (k === 'v') {
        const chk = document.getElementById('qbGradeViolated');
        if (chk) { e.preventDefault(); e.stopImmediatePropagation(); chk.checked = !chk.checked; chk.dispatchEvent(new Event('change')); }
      } else if ((e.key === ' ' || e.key === 'Enter') && TR.qbGraded) {
        const nextBtn = document.getElementById('qbNextQ');
        if (nextBtn) { e.preventDefault(); e.stopImmediatePropagation(); nextBtn.click(); }
      }
    }, true);
  }
  const jb = document.getElementById('trJumpBtn');
  if (jb) jb.onclick = () => {
    if (currentSym !== TR.sym || activeTF !== TR.tf){
      window.showToast?.(`⚠ 当前为 ${DATA.meta.symbol}·${activeTF}，请先切回 ${TR.sym} 再定位`, 'warn', 2600);
      return;
    }
    const pos = locateIdx(TR.startTs);
    if (pos == null){ window.showToast?.('⚠ 定位失败：起点不在当前数据中', 'warn'); return; }
    if (typeof setVisibleAbsLogicalRange === 'function'){
      setVisibleAbsLogicalRange(Math.max(0, pos - TR.LOOKBACK), pos + TR.step + 15);
    } else {
      const winOff = typeof chartWinOffset === 'function' ? chartWinOffset() : 0;
      const localPos = Math.max(0, pos - winOff);
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, localPos - TR.LOOKBACK),
        to: localPos + TR.step + 15,
      });
    }
  };
}

function updateTrainerUI(){
  document.getElementById('trainerCtl').style.display = TR.active ? 'flex' : 'none';
  const inRun = trLocked();
  const progEl = document.getElementById('trainerProgress');
  if (progEl) {
    progEl.textContent = `${TR.step}/${TR.maxStep} · 判断 ${TR.research?.decisions.length||0} · 平仓 ${TR.session.length} 次`;
    progEl.style.setProperty('--prog', String(Math.min(1, TR.step / Math.max(1, TR.maxStep))));
  }
  document.getElementById('trainerNext').disabled = !inRun;
  const n5Btn = document.getElementById('trainerNext5');
  if (n5Btn){ n5Btn.disabled = !inRun; n5Btn.style.display = inRun ? '' : 'none'; }
  const drillBtn = document.getElementById('trainerDrillBtn');
  if (drillBtn){
    const ds = getTrainerDrillState();
    drillBtn.style.display = ds.visible ? '' : 'none';
    drillBtn.disabled = !ds.enabled;
    drillBtn.title = ds.title;
  }
  const ffBtn = document.getElementById('trainerFastCp');
  if (ffBtn){
    const hasCp = inRun && !!(TR.qbCheckpoints || []).some(cp => !cp.shown);
    ffBtn.style.display = hasCp ? '' : 'none';
    ffBtn.disabled = !hasCp;
  }
  if (prEl('trainerDecision')) {
    const showDec = inRun && TR.research?.mode === 'research';
    prEl('trainerDecision').style.display = showDec ? '' : 'none';
    prEl('trainerDecision').disabled = !showDec;
  }
  if (prEl('jOpen')) prEl('jOpen').title = inRun && TR.research?.mode==='research' ? '规则研究：按当前原始 K 线收盘入场、以本根极值止损' : '';
  if(!inRun)prCloseDecision();
  document.getElementById('trainerReveal').style.display = inRun ? '' : 'none';
  document.getElementById('trainerQuit').style.display = inRun ? '' : 'none';
  document.getElementById('trainerEnd').style.display = (TR.active && TR.revealed) ? '' : 'none';
  document.getElementById('trainerAgain').style.display = (TR.active && TR.revealed) ? '' : 'none';
  const btn = document.getElementById('trainerBtn');
  btn.disabled = TR.active;
  btn.textContent = !TR.active ? '开始练习' : (TR.revealed ? '练习完成' : '练习中…');
  btn.classList.toggle('active', TR.active);
  updateModeBadge();
  // 信号K/观察按钮: 高亮当前K线标记, 练习中可点
  const bar = curBar();
  const curMark = (TR.marks || []).find(m => bar && m.t === bar.time);
  const sigBtn = document.getElementById('trainerSignal');
  const watBtn = document.getElementById('trainerWatch');
  if (sigBtn && watBtn){
    sigBtn.classList.toggle('active', !!curMark && curMark.kind === 'signal');
    watBtn.classList.toggle('active', !!curMark && curMark.kind === 'watch');
    sigBtn.disabled = watBtn.disabled = !inRun;
  }
  renderLiveCurve();
  window.refreshWeekendOverlay?.();
  if (typeof window.renderLegendBar === 'function') window.renderLegendBar();
  window.PosManager?.sync?.();
  if (window.MirrorDrawer?.isOpen?.() && typeof window.getVisibleRightBar === 'function'){
    const ctx = window.getVisibleRightBar(220);
    if (ctx) window.MirrorDrawer.refresh(ctx);
  }
}

(function wireWeekendHighlightToggle(){
  const syncBtn = () => {
    const Wk = window.MarketShared?.Weekend;
    const on = Wk ? Wk.isEnabled() : true;
    const btn = document.getElementById('weekendHighlightBtn');
    const st = document.getElementById('weekendHighlightState');
    if (btn) btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (st) { st.textContent = on ? '开' : '关'; st.classList.toggle('is-on', on); }
  };
  document.getElementById('weekendHighlightBtn')?.addEventListener('click', () => {
    const Wk = window.MarketShared?.Weekend;
    if (!Wk) return;
    const next = Wk.setEnabled(!Wk.isEnabled());
    syncBtn();
    window.showToast?.(next ? '🌙 已开启周末区间高亮提醒（周六10:00–周一16:00 BJT）' : '已关闭周末区间高亮提醒', 'info', 2000);
  });
  window.addEventListener('chanlun:weekend-highlight-changed', () => {
    syncBtn();
    if (typeof window.renderLegendBar === 'function') window.renderLegendBar();
  });
  syncBtn();
})();

(function wireTradeMarksToggle(){
  const syncBtn = () => {
    const TM = window.MarketShared?.TradeMarks;
    const m = TM ? TM.meta() : { id: 'subtle', short: '淡', label: '智能防遮挡', desc: '' };
    const btn = document.getElementById('tradeMarksBtn');
    const st = document.getElementById('tradeMarksState');
    if (btn) btn.title = `已平仓交易标注：${m.label}（${m.desc}）· 点击切换 淡/隐/显`;
    if (st) { st.textContent = m.short; st.classList.toggle('is-on', m.id !== 'hidden'); }
  };
  document.getElementById('tradeMarksBtn')?.addEventListener('click', () => {
    const TM = window.MarketShared?.TradeMarks;
    if (!TM) return;
    const next = TM.cycleMode();
    const m = TM.meta(next);
    syncBtn();
    window.refreshMainTradeVisuals?.();
    window.showToast?.(`已平交易标注：${m.label}（${m.desc}）`, 'info', 2200);
  });
  window.addEventListener('chanlun:trade-marks-changed', () => {
    syncBtn();
    window.refreshMainTradeVisuals?.();
  });
  syncBtn();
})();

// Display completed positions, not individual exit operations.
function currentPracticeStats(){
  const st=TR_EMPTY();
  st.exits=0;
  for(const s of tsLoad()){
    if(s.cond!=='完成'&&s.cond!=='爆仓')continue;
    st.sessions++;
    st.exits+=s.trades.length;
    for(const p of PracticeCore.positions(s.trades).filter(p=>p.closed)){
      st.orders++;
      if(p.pnl>0)st.wins++;
      if(p.pnl>=0)st.grossWin+=p.pnl;else st.grossLoss+=p.pnl;
      st.pnlSum+=p.pnl;
      st.pnlPctSum+=p.capital>0?p.pnl/p.capital*100:0;
      const ps=st.perSymbol[p.symbol]||(st.perSymbol[p.symbol]={orders:0,wins:0,pnl:0,grossWin:0,grossLoss:0});
      ps.orders++;if(p.pnl>0)ps.wins++;ps.pnl+=p.pnl;
      if(p.pnl>=0)ps.grossWin+=p.pnl;else ps.grossLoss+=p.pnl;
    }
  }
  return st;
}
function trSessionRow(cond){
  const cap0=TR.capital0||INIT_CAPITAL;
  const isLive = cond === '进行中';
  const endCapital=isLive?acctEquity():(TR.endCapital??acctBal());
  const cb=typeof curBar==='function'?curBar():null;
  const liveEnd=(cb&&Number.isFinite(cb.time)&&cb.time>=(TR.startTs||0))?cb.time:TR.startTs;
  const endTs=(!isLive&&Number.isFinite(TR.endTs)&&TR.endTs>=(TR.startTs||0))?TR.endTs:liveEnd;
  const liveDur = isLive ? Math.max(0, Math.round((Date.now() - (TR.startWallTs || Date.now())) / 1000)) : (TR.durSec || 0);
  const existingEval = TR.archivedRow?.drillEval || null;
  const drillEval = (!isLive && (TR.autoStats || existingEval))
    ? {
        valueTier: existingEval?.valueTier || '',
        structTags: Array.isArray(existingEval?.structTags) ? existingEval.structTags : [],
        focusTags: Array.isArray(existingEval?.focusTags) ? existingEval.focusTags : [],
        note: existingEval?.note || '',
        autoStats: TR.autoStats || existingEval?.autoStats || null,
        updatedAt: Date.now(),
      }
    : undefined;
  return { id:TR.archiveId??Date.now(), ts:TR.startWallTs||Date.now(),
    sym:TR.sym, tf:TR.tf, startTs:TR.startTs, endTs, steps:TR.step, maxSteps:TR.maxStep,
    capital:cap0, capital0:cap0, endCapital:+endCapital.toFixed(2), pnl:+(endCapital-cap0).toFixed(2),
    cond, endReason:TR.endReason, drill:TR.drill||'', desc:TR.desc||'', transition:TR.transition||'',
    durSec:liveDur, marks:(TR.marks||[]).slice(), curve:(TR.curve||[]).slice(),
    addGain:TR.addGain||0, ddActual:TR.ddActual||0, ddCf:TR.ddCf||0, hadAdds:!!TR.hadAdds,
    flag:false, trades:TR.session.slice(), research:TR.research||null,
    ...(TR.repeatOfSessionId ? { repeatOfSessionId: TR.repeatOfSessionId } : {}),
    ...(drillEval ? { drillEval } : {}),
    openPositions:isLive?positions:[],
    ...(isLive ? {
      availBal: +acctBal().toFixed(6),
      addPnlRealized: +(TR.addPnlRealized || 0).toFixed(6),
      lookback: TR.LOOKBACK,
      curBarTs: liveEnd,
    } : {}),
  };
}

let _dismissedResumeId = null;
function latestInterruptedPractice(){
  return tsLoad().find(s => s && s.cond === '中断' && s.mode !== 'crypto_intraday' && s.sym && Number.isFinite(s.startTs)) || null;
}
function renderTrainerResumeBanner(){
  const host = document.getElementById('trResumeBanner');
  if (!host) return;
  const s = latestInterruptedPractice();
  if (!s || s.id === _dismissedResumeId || TR.active){
    host.hidden = true;
    host.innerHTML = '';
    return;
  }
  const openN = Array.isArray(s.openPositions) ? s.openPositions.length : 0;
  const closedN = Array.isArray(s.trades) ? s.trades.length : 0;
  const maxS = Math.max(20, Number(s.maxSteps) || 200);
  const curS = Math.max(0, Number(s.steps) || 0);
  const dt = s.ts ? new Date(s.ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  host.hidden = false;
  host.innerHTML = `
    <div class="tr-rb-body">
      <b>↩ 检测到上次中断的盲测练习</b>
      <span>进度 ${curS}/${maxS} 步${openN ? ` · ${openN} 笔在仓持仓` : ''}${closedN ? ` · ${closedN} 次平仓` : ''}${dt ? ` · ${dt}` : ''}（继续仍保持盲测打码）</span>
    </div>
    <div class="tr-rb-acts">
      <button type="button" class="btn btn-primary" data-tr-resume="${s.id}">▶ 继续本局</button>
      <button type="button" class="btn btn-ghost" data-tr-resume-dismiss="${s.id}" title="暂时收起（仍可在历史战绩中继续）">稍后</button>
    </div>`;
  host.querySelector('[data-tr-resume]')?.addEventListener('click', () => {
    closeTrainerConfig(true);
    resumeInterruptedTrainer(s.id);
  });
  host.querySelector('[data-tr-resume-dismiss]')?.addEventListener('click', () => {
    _dismissedResumeId = s.id;
    host.hidden = true;
  });
}

async function resumeInterruptedTrainer(sessionId){
  window._ensureTrainerDeferredSetup?.();
  const notifyErr = msg => (typeof window.showToast === 'function' ? window.showToast('⚠ ' + msg, 'warn', 3200) : window.uiDialog?.alert({ title: '提示', body: msg, tone: 'warn' }));
  if (TR.active){ notifyErr('当前有进行中的练习，请先结束或放弃后再恢复'); return false; }
  if (positions.length){ notifyErr('当前有未平仓持仓，请先平仓再恢复中断练习'); return false; }
  await PracticeStore.ready;
  const full = typeof PracticeStore.getFull === 'function'
    ? (await PracticeStore.getFull(sessionId))
    : PracticeStore.list(true).find(x => x && x.id === sessionId);
  if (!full || full.mode === 'crypto_intraday' || !full.sym || !Number.isFinite(full.startTs)){
    notifyErr('该中断记录不完整，无法恢复');
    return false;
  }
  const tf = full.tf || '1D';
  if (typeof RETIRED_TFS !== 'undefined' ? RETIRED_TFS.has(tf) : !['1D', '1W'].includes(tf)){
    notifyErr(`该中断局为已退役周期 ${tf}，无法继续`);
    return false;
  }
  let deferredRender = false;
  if (inReplay()){ exitReplay({ deferRender: true }); deferredRender = true; }
  stopPlay();
  const btn = document.getElementById('trainerBtn');
  if (btn){ btn.disabled = true; btn.textContent = '恢复中断局…'; }
  try {
    await switchSymbol(full.sym, true, { deferRender: true });
    deferredRender = true;
    if (currentSym !== full.sym) throw new Error('标的加载失败');
    await setTF(tf, { deferRender: true });
    const arr = DATA.levels[activeTF]?.candles || [];
    const startIdx = idxOfTsArr(arr, full.startTs);
    if (startIdx == null || startIdx < 5) throw new Error('原题起点已超出当前数据范围');
    const maxStep = Math.min(500, Math.max(20, Number(full.maxSteps) || 200));
    const lookback = Number.isFinite(Number(full.lookback)) && Number(full.lookback) >= 20
      ? Math.min(startIdx, Number(full.lookback))
      : Math.min(startIdx, activeTF === '1W' ? 52 : 200);
    const targetTs = Number.isFinite(full.curBarTs) ? full.curBarTs : full.endTs;
    let curIdx = Number.isFinite(targetTs) ? idxOfTsArr(arr, targetTs) : null;
    if (curIdx == null || curIdx < startIdx) curIdx = startIdx + Math.max(0, Number(full.steps) || 0);
    curIdx = Math.min(arr.length - 1, startIdx + maxStep - 1, Math.max(startIdx, curIdx));
    const step = Math.max(0, curIdx - startIdx);
    const cap0 = Number(full.capital0 || full.capital) || INIT_CAPITAL;
    const restoredPos = PracticeCore.sanitizeResumePositions(full.openPositions).map(p => structuredClone(p));
    const availBal = PracticeCore.deriveResumeBalance(full, cap0);

    TR.LOOKBACK = lookback;
    TR.maxStep = maxStep;
    TR.step = step;
    TR.sym = full.sym;
    TR.tf = activeTF;
    TR.startIdx = startIdx;
    TR.startTs = arr[startIdx][0];
    TR.endTs = null;
    TR.active = true;
    TR.revealed = false;
    TR.archiveId = full.id;
    TR.capital0 = cap0;
    TR.endCapital = cap0;
    TR.startWallTs = Date.now() - Math.max(0, Number(full.durSec) || 0) * 1000;
    TR.durSec = Math.max(0, Number(full.durSec) || 0);
    TR.drill = full.drill || '';
    TR.desc = '';
    TR.transition = '';
    TR.endReason = '';
    TR.session = Array.isArray(full.trades) ? structuredClone(full.trades) : [];
    TR.marks = Array.isArray(full.marks) ? structuredClone(full.marks) : [];
    TR.curve = Array.isArray(full.curve) ? structuredClone(full.curve) : [];
    TR.hadAdds = !!full.hadAdds;
    TR.addPnlRealized = Number(full.addPnlRealized) || 0;
    TR.repeatOfSessionId = full.repeatOfSessionId ?? null;
    TR.research = full.research ? structuredClone(full.research) : null;
    TR.caseRef = null; TR.casePool = null; TR.qbQuestion = null; TR.qbCheckpoints = null;
    prCloseDecision();

    positions = restoredPos;
    const maxPid = restoredPos.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0);
    if (maxPid >= posSeq) posSeq = maxPid + 1;
    acctResetTo(availBal);

    enterReplay(arr[curIdx][0]);
    deferredRender = false;
    applyBlind(true);
    trainerChartLock(true);
    document.getElementById('trainerBanner').style.display = 'none';
    PracticeStore.active(TR.archiveId);
    if (!TR.research && typeof prBars === 'function'){
      const vis = prBars(-Infinity, replayT, { byAvail: true, tailLimit: TR.LOOKBACK + TR.step + 2 });
      TR.research = {
        schema: 2, mode: 'classic', cohort: 'random', repeatOf: null, rule: 'MA20-v1',
        selection: { drill: TR.drill || null, avoidRecent: true, candidateSource: 'resumed' },
        market: Object.entries(MARKET_GROUPS).find(([, ss]) => ss.includes(TR.sym))?.[0] || null,
        data: { symbol: DATA.meta?.symbol || TR.sym, timestampBasis: 'UTC epoch seconds' },
        visibleFrom: vis[0]?.[0] ?? TR.startTs, visibleThrough: replayT, bars: vis, decisions: [], events: [],
      };
    } else if (TR.research && !Array.isArray(TR.research.bars) && typeof prBars === 'function'){
      TR.research.bars = prBars(-Infinity, replayT, { byAvail: true, tailLimit: TR.LOOKBACK + TR.step + 2 });
      TR.research.visibleThrough = replayT;
    }
    recordEquity();
    prCheckpoint();
    if (typeof structureAnnotatorRefresh === 'function') structureAnnotatorRefresh();
    startTrainerTimer();
    updateTrainerUI();
    lockViewport(true);
    if (typeof alignPanes === 'function') alignPanes();
    if (typeof syncCapitalToAvailMargin === 'function') syncCapitalToAvailMargin();
    if (typeof setSideTab === 'function') setSideTab('trade');
    if (typeof window.syncSBgHud === 'function') window.syncSBgHud();
    renderJournal();
    renderTrainerSessions();
    requestAnimationFrame(() => {
      window.CoverageUI?.refresh?.();
      if (typeof window.renderLogicSidebar === 'function') window.renderLogicSidebar();
    });
    window.showToast?.(`↩ 已恢复中断盲测：进度 T+${TR.step}/${TR.maxStep}${positions.length ? ` · ${positions.length} 笔在仓持仓` : ''}`, 'ok', 3200);
    return true;
  } catch (e){
    TR.active = false; TR.revealed = false; positions = [];
    PracticeStore.active(null);
    applyBlind(false); trainerChartLock(false);
    if (deferredRender) try { refreshAll(); } catch {}
    notifyErr('恢复中断局失败：' + (e?.message || e));
    console.error(e);
    updateTrainerUI();
    return false;
  }
}
window.resumeInterruptedTrainer = resumeInterruptedTrainer;
let _archiveUiTimer = 0, _archiveUiRaf = 0;
function archiveSession(cond){
  if(!TR.sym)return;
  const row = trSessionRow(cond);
  TR.archiveId = row.id;
  TR.archivedRow = row;
  PracticeStore.put(row);
  if (_archiveUiRaf){ cancelAnimationFrame(_archiveUiRaf); _archiveUiRaf = 0; }
  if (_archiveUiTimer){ clearTimeout(_archiveUiTimer); _archiveUiTimer = 0; }
  _archiveUiRaf = requestAnimationFrame(() => {
    _archiveUiRaf = 0;
    _archiveUiTimer = setTimeout(() => {
      _archiveUiTimer = 0;
      renderTrainerSessions();
      renderTrainerStats();
    }, 0);
  });
}

// 工具栏"已练 N 局": 统计全部存档(含放弃), tooltip 展示完成/爆仓/放弃明细, 点击直达战绩 Tab
function updatePracticeCount(){
  const arr = tsLoad();
  const n = c => arr.filter(s => s.cond === c).length;
  const el = document.getElementById('practiceCount');
  if (el){
    el.innerHTML = `已练 <b>${arr.length}</b> 局`;
    el.classList.toggle('is-zero', arr.length === 0);
    el.title = `已练习局数(含放弃): 完成 ${n('完成')} · 爆仓 ${n('爆仓')} · 放弃 ${n('放弃')} · 中断 ${n('中断')} · 点击查看战绩`;
  }
  const badge = document.getElementById('sideTabPracBadge');
  if (badge){
    const prev = badge.textContent;
    badge.textContent = arr.length ? String(arr.length) : '';
    badge.classList.toggle('on', arr.length > 0);
    if (arr.length > 0 && String(arr.length) !== prev) window.uiMotion?.popBadge?.(badge);
  }
  const clrBtn = document.getElementById('trStatsClear');
  if (clrBtn) clrBtn.disabled = arr.length === 0;
  const expBtn = document.getElementById('prExport');
  if (expBtn) expBtn.disabled = arr.length === 0;
  window.CoverageUI?.scheduleRefresh?.();
}
let prHistoryLimit=40;
let trHistCondFilter = 'all';
let trHistQuery = '';
function filterTrainerHistoryBySym(sym){
  trHistCondFilter = 'all';
  trHistQuery = String(sym || '').trim();
  const inp = document.getElementById('trHistSearch');
  if (inp) inp.value = trHistQuery;
  const onlyChk = document.getElementById('trOnlyFlagged');
  if (onlyChk) onlyChk.checked = false;
  document.querySelectorAll('#trHistCondPills [data-tr-cond]').forEach(b => b.classList.toggle('is-on', b.dataset.trCond === 'all'));
  prHistoryLimit = 40;
  renderTrainerSessions();
  document.getElementById('trHistToolbar')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
}
window.filterTrainerHistoryBySym = filterTrainerHistoryBySym;
function renderTrainerSessions(){
  updatePracticeCount();
  window.TagStore?.refreshTagBadges?.();
  const box = document.getElementById('trHistory');
  if (!box) return;
  const prevExpanded = new Set([...box.querySelectorAll('.ts-item.is-expanded')].map(el => el.dataset.tsid));
  if(prEl('practiceBatch')?.open&&!trLocked())prRenderBatch();
  const only = !!document.getElementById('trOnlyFlagged')?.checked;
  const allArr = tsLoad();
  const cntDone = allArr.filter(s => s.cond === '完成' || s.cond === '爆仓').length;
  const cntInt = allArr.filter(s => s.cond === '中断').length;
  const cntAb = allArr.filter(s => s.cond === '放弃').length;
  const cntUnfinished = cntInt + cntAb;
  const pillCounts = { all: allArr.length, done: cntDone, interrupted: cntInt, abandoned: cntAb };
  document.querySelectorAll('#trHistCondPills [data-tr-cond]').forEach(b => {
    const k = b.dataset.trCond;
    const baseLbl = { all: '全部', done: '完成', interrupted: '中断', abandoned: '放弃' }[k] || k;
    const c = pillCounts[k] || 0;
    b.textContent = c > 0 ? `${baseLbl} ${c}` : baseLbl;
    b.classList.toggle('is-on', k === trHistCondFilter);
  });
  const cleanBtn = document.getElementById('trCleanAbortedBtn');
  if (cleanBtn) {
    cleanBtn.hidden = cntUnfinished === 0;
    if (cleanBtn.dataset.armed !== '1') {
      cleanBtn.textContent = `清理中断/放弃 (${cntUnfinished})`;
    }
  }
  const q = trHistQuery.trim().toLowerCase();
  let arr = allArr;
  if (only) arr = arr.filter(s => s.flag);
  if (trHistCondFilter === 'done') arr = arr.filter(s => s.cond === '完成' || s.cond === '爆仓');
  else if (trHistCondFilter === 'interrupted') arr = arr.filter(s => s.cond === '中断');
  else if (trHistCondFilter === 'abandoned') arr = arr.filter(s => s.cond === '放弃');
  if (q) arr = arr.filter(s => {
    const de = s.drillEval || {};
    const hay = [
      s.sym, s.tf, s.drill, s.regimeTag, de.note, de.difficulty, de.repracticeTier,
      ...(Array.isArray(de.structTags) ? de.structTags : []),
      ...(Array.isArray(de.focusTags) ? de.focusTags : []),
    ].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(q);
  });
  if (!arr.length){
    const hasFilter = only || trHistCondFilter !== 'all' || !!q;
    box.innerHTML = hasFilter && allArr.length
      ? `<div class="ts-empty">当前筛选条件下暂无匹配记录。<div class="ts-empty-cta"><button type="button" class="btn btn-outline ts-mini" data-hist-reset-filter>重置筛选</button></div></div>`
      : (only
        ? '<div class="ts-empty">暂无错题。在任意已完成的练习局中点「标记错题」即可归档。</div>'
        : '<div class="ts-empty">暂无历史练习局。<div class="ts-empty-cta"><button type="button" class="btn btn-outline ts-mini" data-start-trainer>▶ 开始第一局盲测</button></div></div>');
    return;
  }
  box.innerHTML = arr.slice(0,prHistoryLimit).map(s => {
    const condCls = s.cond === '爆仓' ? 'ts-cond-bad' : (s.cond === '放弃' || s.cond === '中断') ? 'ts-cond-muted' : 'ts-cond-ok';
    const condTag = `<span class="ts-cond ${condCls}">${prEscape(s.cond)}</span>`;
    const col = s.pnl >= 0 ? 'var(--up)' : 'var(--down)';
    const drillTag = s.drill ? `<span class="ts-badge">${prEscape(s.drill)}</span>` : '';
    const flagTag = s.flag ? '<span class="ts-flag" title="已标记错题"> ⭐</span>' : '';
    const addTag = s.hadAdds ? `<span class="ts-badge" title="加仓贡献 vs 不加仓对照(同出场时点)">加仓 ${(s.addGain || 0) >= 0 ? '+' : ''}${(s.addGain || 0).toFixed(0)}U</span>` : '';
    const ddTxt = (s.curve && s.curve.length > 1) ? ` · 最大回撤 ${(s.ddActual || 0).toFixed(1)}%` : '';
    const curveRow = (s.curve && s.curve.length > 1)
      ? `<div class="ts-curve-row is-zoomable" data-act="zoom-curve" role="button" tabindex="0" title="点击放大查看本局资金曲线">
           ${equitySparkSvg(s.curve, 180, 34, s.capital)}
           <span class="ts-curve-lbl">净值曲线${s.hadAdds ? '<br>灰虚线=不加仓对照' : ''}</span>
           <span class="eq-zoom-cta">⤢ 放大</span>
         </div>` : '';
    const addRow = s.hadAdds
      ? `<div class="ts-meta-line">加仓效果：贡献 <b class="tnum" style="color:${(s.addGain || 0) >= 0 ? 'var(--up)' : 'var(--down)'}">${(s.addGain || 0) >= 0 ? '+' : ''}${(s.addGain || 0).toFixed(2)}U</b>（实际 vs 仅首仓·同出场时点） · 最大回撤 实际 <b>${(s.ddActual || 0).toFixed(1)}%</b> vs 不加仓 <b>${(s.ddCf || 0).toFixed(1)}%</b></div>`
      : '';
    const hasR = s.trades.some(t => t.max_r != null);
    const colSpan = 5 + (s.hadAdds ? 1 : 0) + (hasR ? 1 : 0);
    const seenPosTag = new Set();
    const table = s.trades.length
      ? '<div class="ts-table-wrap"><table class="j-table"><thead><tr><th>时间</th><th>方向</th><th>入场→出场</th><th>比例</th><th class="num">盈亏U</th>' + (s.hadAdds ? '<th class="num">加仓</th>' : '') + (hasR ? '<th class="num">R/最大收盘</th>' : '') + '</tr></thead><tbody>' +
        s.trades.map(t => {
          const isFinal = t.partial !== true && !(Number(t.ratio) > 0 && Number(t.ratio) < 1);
          const pk = window.TagCore?.posKeyOf ? window.TagCore.posKeyOf(t) : '';
          let tagRow = '';
          if (isFinal && pk && !seenPosTag.has(pk)) {
            seenPosTag.add(pk);
            const eTags = Array.isArray(t.tags?.entry) ? t.tags.entry : [];
            const xTags = Array.isArray(t.tags?.exit) ? t.tags.exit : [];
            const note = t.review?.note ? `<span class="ts-tag-note" title="${prEscape(t.review.note)}">“${prEscape(t.review.note)}”</span>` : '';
            const pills = [
              ...eTags.map(lbl => `<span class="tg-pill tone-${prEscape(window.TagStore?.toneOf?.('entry', lbl) || 'blue')}"><i class="tg-ph">开</i>${prEscape(lbl)}</span>`),
              ...xTags.map(lbl => `<span class="tg-pill tone-${prEscape(window.TagStore?.toneOf?.('exit', lbl) || 'amber')}"><i class="tg-ph">平</i>${prEscape(lbl)}</span>`),
            ].join('');
            tagRow = `<tr class="ts-tag-subrow"><td colspan="${colSpan}"><div class="ts-tag-line">${pills || ''}<button type="button" class="ts-tag-btn${xTags.length ? '' : ' is-pend'}" data-act="edit-tag" data-pk="${prEscape(pk)}">${xTags.length ? '🏷 改标' : '＋ 补平仓标'}</button>${note}</div></td></tr>`;
          }
          return `<tr><td>${prEscape(t.exit_time)}</td><td>${prEscape(t.side)}${t.adds > 0 ? '+'+t.adds : ''}</td><td class="tnum">${t.entry}→${t.exit_price}</td><td class="tnum">${t.partial ? (t.ratio*100)+'%' : '100%'}</td><td class="num tnum" style="color:${t.pnl_u >= 0 ? 'var(--up)' : 'var(--down)'}">${t.pnl_u >= 0 ? '+' : ''}${(+t.pnl_u).toFixed(1)}</td>` +
            (s.hadAdds ? `<td class="num tnum" style="color:${(t.add_pnl || 0) >= 0 ? 'var(--up)' : 'var(--down)'}">${(t.add_pnl || 0) >= 0 ? '+' : ''}${(+t.add_pnl || 0).toFixed(1)}</td>` : '') +
            (hasR ? `<td class="num tnum" style="color:${(t.r_final ?? 0) >= 0 ? 'var(--up)' : 'var(--down)'}">${t.r_final != null ? (t.r_final >= 0 ? '+' : '') + t.r_final.toFixed(1) : '—'} / ${t.max_r != null ? (t.max_r >= 0 ? '+' : '') + t.max_r.toFixed(1) : '—'}</td>` : '') + '</tr>' + tagRow;
        }).join('') + '</tbody></table></div>'
      : '<div class="ts-muted">本局未开单。</div>';
    const descRow = `<div class="ts-meta-line">题目: <b>${prEscape(s.desc || '—')}</b>${s.transition ? ` · 趋势转换: <b>${prEscape(s.transition)}</b>` : (s.desc ? ' · 无趋势转换' : '')} · 用时 <b>${fmtDur(s.durSec)}</b></div>`;
    const im = markImpact(s);
    const avgTxt = (v, n) => n ? `平均 <b class="tnum" style="color:${v >= 0 ? 'var(--up)' : 'var(--down)'}">${v >= 0 ? '+' : ''}${v.toFixed(1)}U</b>(${n}笔)` : '—';
    const markRow = (im.sigCount || im.watchCount)
      ? `<div class="ts-meta-line">信号K <b>${im.sigCount}</b> 个（${im.sigFollow} 个 10 根内开仓 / ${im.sigMiss} 未开仓） · 观察 <b>${im.watchCount}</b> 个（${im.watchFollow} 开仓 / ${im.watchMiss} 未开仓）</div>
         <div class="ts-meta-line">信号后开仓 ${avgTxt(im.avgWith, im.nWith)} vs 无信号开仓 ${avgTxt(im.avgWithout, im.nWithout)}</div>
         <div class="ts-muted">${im.rows.map(r => `T+${r.m.step} ${r.m.kind === 'signal' ? '⚡' : '👁'} → ${r.tr ? `T+${prEscape(r.tr.entries?.[0]?.step ?? '?')} 开仓 ${prEscape(r.tr.side)} ${r.tr.pnl_u >= 0 ? '+' : ''}${(+r.tr.pnl_u).toFixed(1)}U` : '未开仓'}`).join(' · ')}</div>`
      : '';
    const regimeBadge = window.PracticeGoals?.renderRegimeBadgeHtml
      ? window.PracticeGoals.renderRegimeBadgeHtml(s, { compact: true })
      : '';
    const valBadge = window.ReviewAuditUI?.renderValueBadgeHtml
      ? window.ReviewAuditUI.renderValueBadgeHtml(s, { compact: true })
      : '';
    const progBadge = window.ReviewAuditUI?.renderAuditProgressBadgeHtml
      ? window.ReviewAuditUI.renderAuditProgressBadgeHtml(s)
      : '';
    const dTagsHtml = window.ReviewAuditUI?.renderDrillTagsHtml
      ? window.ReviewAuditUI.renderDrillTagsHtml(s, { max: 5, includeFocus: true, includeDifficulty: true })
      : '';
    const evalNoteHtml = s.drillEval?.note
      ? `<div class="ts-eval-note">📝 ${prEscape(s.drillEval.note)}</div>`
      : '';
    const dt = s.ts ? new Date(s.ts).toLocaleString('zh-CN', {hour12:false, month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit'}) : '—';
    const nPos = PracticeCore.positions(s.trades || []).filter(p=>p.closed).length;
    const cap = Number.isFinite(Number(s.capital)) && Number(s.capital) > 0 ? Number(s.capital) : INIT_CAPITAL;
    const pnlVal = Number.isFinite(Number(s.pnl)) ? Number(s.pnl) : 0;
    const endCap = Number.isFinite(Number(s.endCapital)) ? Number(s.endCapital) : +(cap + pnlVal).toFixed(2);
    const stepsVal = Number.isFinite(Number(s.steps)) ? Number(s.steps) : 0;
    return `<div class="ts-item" data-tsid="${s.id}">
      <div class="ts-head" data-toggle="1">
        <div class="ts-head-top">
          <span class="ts-sym"><span class="ts-chev" aria-hidden="true">▸</span>${dt} · <b>${prEscape(s.sym || '?')}</b> ${prEscape(s.tf)}${drillTag}${valBadge ? ' ' + valBadge : ''}${regimeBadge ? ' ' + regimeBadge : ''}${progBadge ? ' ' + progBadge : ''}${!valBadge ? flagTag : ''}</span>
          <span>${addTag}${condTag}</span>
        </div>
        ${dTagsHtml ? `<div class="ts-head-tags">${dTagsHtml}</div>` : ''}
        <div class="ts-head-sub">
          <span class="ts-muted">${nPos} 个完整持仓 / ${(s.trades || []).length} 次平仓 · 回撤 ${(Number(s.ddActual) || 0).toFixed(1)}%</span>
          <b class="tnum ts-pnl" style="color:${col}">${pnlVal >= 0 ? '+' : ''}${pnlVal.toFixed(1)}U (${pnlVal >= 0 ? '+' : ''}${(pnlVal / Math.max(cap, 1) * 100).toFixed(1)}%)</b>
        </div>
      </div>
      <div class="ts-detail" style="display:none;">
        <div class="ts-muted">本金 ${cap.toLocaleString()}U → 终值 <b>${endCap.toLocaleString()}U</b> · ${pnlVal >= 0 ? '+' : ''}${pnlVal.toFixed(1)}U (${pnlVal >= 0 ? '+' : ''}${(pnlVal / Math.max(cap, 1) * 100).toFixed(2)}%) · 步数 ${stepsVal}${ddTxt}</div>
        ${evalNoteHtml}
        ${descRow}
        ${curveRow}
        ${addRow}
        ${markRow}
        ${prSessionReview(s)}
        ${table}
        <div class="ts-actions">
          ${s.cond === '中断' && s.mode !== 'crypto_intraday' ? '<button class="btn btn-primary ts-mini" data-act="resume" title="从上次中断的进度与在仓持仓无缝继续本局盲测">▶ 继续本局</button>' : ''}
          ${(s.cond === '完成' || s.cond === '爆仓') && (s.trades || []).length > 0 ? '<button class="btn ts-mini ts-audit-mini" data-act="audit" title="回到原图并隐藏未来K线，逐笔盲视复核买/加/卖决策">🎯 盲视重审</button>' : ''}
          <button class="btn ts-mini" data-act="retry" title="用同一品种/级别/起点再盲练一局（揭晓后自动对照本次战绩）">🔄 同区间二刷</button>
          <button class="btn ts-mini" data-act="flag">${s.flag ? '☆ 取消错题' : '⭐ 标记错题'}</button>
          ${nPos > 0 ? `<button class="btn ts-mini" data-act="curate" title="挑选本局有价值的交易，经人工核对收入题库">📥 核对入题库</button>` : ''}
          <button class="btn ts-mini ts-del-btn" data-act="delete" title="删除本局记录（支持 6 秒内撤销）">🗑 删除</button>
        </div>
      </div>
    </div>`;
  }).join('')+(arr.length>prHistoryLimit?'<button class="btn btn-outline ts-more" data-history-more>查看更多历史</button>':'');
  if (prevExpanded.size){
    prevExpanded.forEach(sid => {
      const it = box.querySelector(`.ts-item[data-tsid="${CSS.escape(sid)}"]`);
      if (it){
        it.classList.add('is-expanded');
        const det = it.querySelector('.ts-detail');
        if (det) det.style.display = '';
      }
    });
  }
}

function renderTrainerStats(){
  const g = document.getElementById('trStatsGrid');
  if (!g) return;
  const st = currentPracticeStats();
  document.getElementById('trStatMode').textContent = `共 ${st.sessions} 局`;
  if (!st.orders){
    g.innerHTML = '<div class="ts-empty ts-empty-span">暂无已平仓数据，开始第一次盲测吧</div>';
    return;
  }
  const avgU = st.pnlSum / st.orders;
  const avgPct = st.pnlPctSum / st.orders;
  const losses = st.orders - st.wins;
  const avgWin = st.wins > 0 ? st.grossWin / st.wins : 0;
  const avgLoss = losses > 0 ? Math.abs(st.grossLoss) / losses : 0;
  const payoffRatio = (avgWin > 0 && avgLoss > 0) ? (avgWin / avgLoss).toFixed(2) : '—';
  const pf = st.grossLoss < 0 ? (st.grossWin / Math.abs(st.grossLoss)).toFixed(2) : '—';
  const cell = (k,v,tip) => `<div class="kpi-cell"${tip ? ` title="${tip}"` : ''}><span class="k">${k}</span><span class="v tnum">${v}</span></div>`;
  const completed = tsLoad().filter(s => s && (s.cond === '完成' || s.cond === '爆仓')).slice().reverse();
  let cum = 0;
  const totalPts = [{ x: 0, y: 0, delta: 0, label: '起点', meta: '' }];
  for (let i = 0; i < completed.length; i++){
    const s = completed[i];
    const p = Number(s.pnl) || 0;
    cum = +(cum + p).toFixed(2);
    const dt = s.ts ? new Date(s.ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : `#${i + 1}`;
    totalPts.push({
      x: i + 1,
      y: cum,
      delta: p,
      label: `第${i + 1}局`,
      meta: `${dt} · ${s.sym || '?'} ${s.tf || ''} · ${s.cond || ''}`,
      flagged: !!s.flag,
    });
  }
  const sparkPts = totalPts.map(p => ({ eq: p.y, cf: p.y }));
  const totalCurveBtn = totalPts.length > 1
    ? `<button type="button" class="tr-total-curve-card" id="trTotalCurveBtn" title="点击放大查看全部练习累计资金曲线">
         <div class="tr-total-curve-meta">
           <b>练习累计资金曲线 ⤢</b>
           <span>${completed.length} 局累计 ${cum >= 0 ? '+' : ''}${cum.toFixed(0)}U · 点击放大</span>
         </div>
         ${equitySparkSvg(sparkPts, 132, 30, 0)}
       </button>`
    : '';
  const symRows = PracticeCore.rankPerSymbolStats(st.perSymbol);
  const symBoardHtml = symRows.length
    ? `<details class="tr-sym-board" id="trSymBoard"${symRows.length <= 6 ? ' open' : ''}>
         <summary>
           <span>分品种表现榜（${symRows.length} 个品种）</span>
           <span class="tr-sb-hint">点击筛选历史</span>
         </summary>
         <div class="tr-sb-list">
           ${symRows.map(r => `<button type="button" class="tr-sb-row" data-sb-sym="${prEscape(r.sym)}" title="点击按 ${prEscape(r.sym)} 筛选下方历史练习 · 均盈 ${r.avgPnl >= 0 ? '+' : ''}${r.avgPnl.toFixed(0)}U${r.pf != null ? ` · PF ${r.pf}` : ''}">
             <span class="tr-sb-sym">${prEscape(r.sym)}</span>
             <span class="tr-sb-bar-wrap"><span class="tr-sb-bar ${r.pnl >= 0 ? 'is-up' : 'is-dn'}" style="width:${r.barPct}%"></span></span>
             <span class="tr-sb-meta tnum">${r.orders}单 · ${r.winRate.toFixed(0)}%</span>
             <b class="tr-sb-pnl tnum" style="color:${r.pnl >= 0 ? 'var(--up)' : 'var(--down)'}">${r.pnl >= 0 ? '+' : ''}${r.pnl.toFixed(0)}U</b>
           </button>`).join('')}
         </div>
       </details>`
    : '';
  const regimeBoardHtml = window.PracticeGoals?.renderRegimeStatsHtml
    ? window.PracticeGoals.renderRegimeStatsHtml(tsLoad(), { collapsible: true, title: '分行情表现统计' })
    : '';
  const auditProfileHtml = window.ReviewAuditUI?.renderAuditProfileHtml
    ? window.ReviewAuditUI.renderAuditProfileHtml(tsLoad(), { title: '三阶段决策失误画像' })
    : '';
  g.innerHTML =
    cell('完整持仓', `<strong>${st.orders}</strong> · ${st.exits}次`) +
    cell('胜率', `<strong>${(st.wins/st.orders*100).toFixed(1)}%</strong>`) +
    cell('平均盈亏', `<strong style="color:${avgU >= 0 ? 'var(--up)' : 'var(--down)'}">${avgU >= 0 ? '+' : ''}${avgU.toFixed(1)}U</strong>`) +
    cell('平均收益', `<strong>${avgPct >= 0 ? '+' : ''}${avgPct.toFixed(2)}%</strong>`) +
    cell('累计净利', `<strong style="color:${st.pnlSum >= 0 ? 'var(--up)' : 'var(--down)'}">${st.pnlSum >= 0 ? '+' : ''}${st.pnlSum.toFixed(0)}U</strong>`) +
    cell('盈亏比', `<strong>${payoffRatio}</strong>`, '单笔平均盈利 ÷ 单笔平均亏损') +
    cell('盈利因子PF', `<strong>${pf}</strong>`, '总盈利 ÷ 总亏损') +
    cell('总盈/总亏', `<strong>${st.grossWin.toFixed(0)} / ${st.grossLoss.toFixed(0)}</strong>`) +
    totalCurveBtn +
    symBoardHtml +
    regimeBoardHtml +
    auditProfileHtml;
  document.getElementById('trTotalCurveBtn')?.addEventListener('click', () => {
    window.openEquityCurveModal?.({
      title: '练习战绩 · 累计资金曲线',
      subtitle: `共 ${completed.length} 局 · ${st.orders} 个完整持仓 · 胜率 ${(st.wins / st.orders * 100).toFixed(1)}%`,
      mode: 'pnl',
      base: 0,
      xUnit: '局',
      points: totalPts,
    });
  });
  document.getElementById('trSymBoard')?.addEventListener('click', e => {
    const row = e.target.closest('[data-sb-sym]');
    if (!row) return;
    filterTrainerHistoryBySym(row.dataset.sbSym);
  });
}

let _trCfgOpen = false;
let _trCfgRaf = 0;
function isTrainerConfigOpen(){ return _trCfgOpen; }
function syncTrainerConfigUI(){
  const symSel = document.getElementById('trSymSel');
  const mktSel = document.getElementById('trMktSel');
  const tfSel = document.getElementById('trTfSel');
  const tfLbl = document.getElementById('trTfLabel');
  const tfHint = document.getElementById('trTfHint');
  const coreChk = document.getElementById('trCoreOnly');
  const coreWrap = document.getElementById('trCoreOnlyWrap');
  const stepsInp = document.getElementById('trStepsInput');
  const drillSel = document.getElementById('trDrillSel');
  const preview = document.getElementById('trScopePreview');
  const sym = symSel?.value || '';
  const mkt = mktSel?.value || '';
  if (mktSel) mktSel.disabled = !!sym;
  const coreApplies = !sym && !mkt;
  if (coreChk) coreChk.disabled = !coreApplies;
  if (coreWrap) coreWrap.classList.toggle('is-disabled', !coreApplies);

  if (tfSel) {
    for (const opt of tfSel.options) opt.disabled = false;
    tfSel.classList.remove('cfg-tf-single');
    if (tfLbl) tfLbl.classList.remove('cfg-tf-single');
    if (tfHint) tfHint.classList.remove('cfg-tf-single');
  }
  if (preview){
    const steps = Math.min(500, Math.max(20, +(stepsInp?.value) || 200));
    const tfTxt = tfSel?.value || '1D';
    const drillChk = document.getElementById('trDrillOnly');
    const drillWrap = document.getElementById('trDrillOnlyWrap');
    const drillCan = (tfTxt === '1D' || tfTxt === '1W') && (!sym || !!DRILL_INCEPTION[sym]) && (!mkt || ['加密', '美股', '贵金属'].includes(mkt));
    if (drillChk){ if (!drillCan) drillChk.checked = false; drillChk.disabled = !drillCan; }
    if (drillWrap) drillWrap.classList.toggle('is-disabled', !drillCan);
    const drillOnlyOn = !!(drillCan && drillChk?.checked);
    const allSyms = [...document.querySelectorAll('#symSelect option')].map(o => o.value);
    const drillPool = arr => {
      const f = arr.filter(s => !!DRILL_INCEPTION[s]);
      return f.length ? f : Object.keys(DRILL_INCEPTION).filter(s => allSyms.includes(s));
    };
    let scopeTxt = '';
    let poolForHint = [];
    if (sym){
      const label = symSel.options[symSel.selectedIndex]?.textContent || sym;
      scopeTxt = `固定练习 ${label}`;
      poolForHint = [sym];
    } else if (mkt){
      const base = (MARKET_GROUPS[mkt] || []).filter(s => allSyms.includes(s));
      const eff = drillOnlyOn ? drillPool(base) : base;
      scopeTxt = `从「${mkt}」${eff.length} 个${drillOnlyOn ? '可下钻' : ''}品种中随机抽取`;
      poolForHint = eff;
    } else if (coreChk?.checked){
      const hasCore = !!window.MarketContext?.CORE_SYMBOLS?.length;
      const base = hasCore ? allSyms.filter(s => window.MarketContext.isCore(s)) : allSyms;
      const eff = drillOnlyOn ? drillPool(base) : base;
      scopeTxt = drillOnlyOn
        ? `从 ${eff.length} 个可下钻品种中随机抽取`
        : `从 ${hasCore ? window.MarketContext.CORE_SYMBOLS.length : 42} 个 S/A 核心主池中随机抽取`;
      poolForHint = eff;
    } else {
      const eff = drillOnlyOn ? drillPool(allSyms) : allSyms;
      scopeTxt = drillOnlyOn
        ? `从 ${eff.length} 个可下钻品种中随机抽取`
        : `从全市场 ${Math.max(0, (symSel?.options?.length || 1) - 1)} 个品种中随机抽取`;
      poolForHint = eff;
    }
    const shortHint = drillOnlyOn && poolForHint.some(s => _estDrillDays(s, Date.now() / 1000, tfTxt) < steps)
      ? (sym ? '（区间较短，开局自动收缩步数）' : '（短区间标的自动收缩步数）')
      : '';
    const drillOnlyTxt = drillOnlyOn ? ` · 仅可下钻区间${shortHint}` : '';
    const drillTxt = (drillSel?.value ? ` · 专项「${drillSel.value}」` : '') + drillOnlyTxt;
    preview.textContent = `${scopeTxt} · ${tfTxt} ${steps} 步${drillTxt}`;
  }
}
let _trSymOptsPopulated = false;
function ensureTrainerSymOptions(){
  if (_trSymOptsPopulated) return;
  _trSymOptsPopulated = true;
  const symSel = document.getElementById('trSymSel');
  if (symSel){
    symSel.innerHTML = '<option value="">随机</option>' +
      [...document.querySelectorAll('#symSelect option')]
        .map(o => `<option value="${o.value}">${o.textContent}</option>`).join('');
  }
}
function openTrainerConfig(){
  if (TR.active) return;
  window._ensureTrainerDeferredSetup?.();
  ensureTrainerSymOptions();
  const cfg = document.getElementById('trainerConfig');
  const bd = document.getElementById('trainerCfgBackdrop');
  if (!cfg) return;
  if (_trCfgRaf){ cancelAnimationFrame(_trCfgRaf); _trCfgRaf = 0; }
  _trCfgOpen = true;
  syncTrainerConfigUI();
  renderTrainerResumeBanner();
  if (typeof LazyFeatures !== 'undefined') LazyFeatures.ensure('qbank').then(() => window.QBankUI?.syncStore?.()).catch(() => {});
  if (bd) window.uiMotion ? window.uiMotion.openOverlay(bd) : (bd.hidden = false);
  cfg.style.display = 'flex';
  cfg.classList.remove('is-closing');
  _trCfgRaf = requestAnimationFrame(() => {
    _trCfgRaf = 0;
    if (!_trCfgOpen || cfg.classList.contains('is-closing')) return;
    cfg.classList.add('is-open');
    document.getElementById('trCfgStart')?.focus();
  });
  document.getElementById('trainerBtn')?.classList.add('open');
}
function closeTrainerConfig(immediate = false){
  _trCfgOpen = false;
  if (_trCfgRaf){ cancelAnimationFrame(_trCfgRaf); _trCfgRaf = 0; }
  const cfg = document.getElementById('trainerConfig');
  const bd = document.getElementById('trainerCfgBackdrop');
  document.getElementById('trainerBtn')?.classList.remove('open');
  if (bd) window.uiMotion ? window.uiMotion.closeOverlay(bd, { duration: 140, immediate, restoreFocus: false }) : (bd.hidden = true);
  if (!cfg) return;
  if (immediate || window.uiMotion?.prefersReduced?.()){
    cfg.classList.remove('is-open', 'is-closing');
    cfg.style.display = 'none';
    if (!immediate) document.getElementById('trainerBtn')?.focus?.();
    return;
  }
  cfg.classList.remove('is-open');
  cfg.classList.add('is-closing');
  setTimeout(() => {
    if (_trCfgOpen) return;
    cfg.classList.remove('is-closing');
    cfg.style.display = 'none';
    document.getElementById('trainerBtn')?.focus?.();
  }, 150);
}
window.openTrainerConfig = openTrainerConfig;
window.closeTrainerConfig = closeTrainerConfig;
window.isTrainerConfigOpen = isTrainerConfigOpen;
window.startDailyQuickDrill = function startDailyQuickDrill(){
  window._ensureTrainerDeferredSetup?.();
  if (TR.active) return;
  closeTrainerConfig(true);
  const stepsEl = document.getElementById('trStepsInput');
  const steps = Math.min(500, Math.max(20, +(stepsEl?.value) || 200));
  TR.maxStep = steps;
  enterTrainer();
};

function setupTrainer(){
  document.getElementById('trainerBtn').addEventListener('click', () => {
    if (TR.active) return;
    if (_trCfgOpen) closeTrainerConfig();
    else openTrainerConfig();
  });
  document.getElementById('trainerCfgBackdrop')?.addEventListener('pointerdown', () => closeTrainerConfig());
  document.getElementById('trCfgClose')?.addEventListener('click', () => closeTrainerConfig());
  document.getElementById('trainerConfig')?.addEventListener('keydown', e => {
    if (e.key === 'Escape'){ e.preventDefault(); closeTrainerConfig(); }
    else if (e.key === 'Enter' && document.activeElement?.tagName !== 'BUTTON'){
      e.preventDefault();
      document.getElementById('trCfgStart')?.click();
    }
  });
  // 品种下拉延后至首次打开配置或首帧后填充，避免首屏同步克隆 58 个 option
  document.getElementById('trSymSel')?.addEventListener('change', syncTrainerConfigUI);
  ['trMktSel', 'trTfSel', 'trCoreOnly', 'trDrillOnly', 'trStepsInput', 'trDrillSel'].forEach(id =>
    document.getElementById(id)?.addEventListener('change', syncTrainerConfigUI));
  document.getElementById('trStepsInput')?.addEventListener('input', syncTrainerConfigUI);
  // 顶部实时净值曲线点击放大
  const liveCurveEl = document.getElementById('trCurveLive');
  const openLiveCurve = () => {
    if (!TR.active || !TR.curve || TR.curve.length < 2) return;
    openTrainerCurveModal({
      curve: TR.curve,
      base: TR.capital0,
      title: trLocked() ? '本局盲测资金曲线' : `本局资金曲线 · ${DATA.meta.symbol} ${TR.tf}`,
      subtitle: `步数 ${TR.step}/${TR.maxStep} · 初始本金 ${(TR.capital0 || INIT_CAPITAL).toLocaleString('en-US')}U`,
    });
  };
  liveCurveEl?.addEventListener('click', openLiveCurve);
  liveCurveEl?.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openLiveCurve(); }
  });
  // 历史练习明细: 点击行展开/收起; 行内按钮=放大曲线 / 标记错题 / 同区间重练(委托挂在静态父容器上)
  const trHistoryHost = document.getElementById('trHistory');
  trHistoryHost?.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const zoomBtn = e.target.closest?.('[data-act="zoom-curve"]');
    if (!zoomBtn) return;
    e.preventDefault();
    zoomBtn.click();
  });
  trHistoryHost?.addEventListener('click', async e => {
    if (e.target.closest('[data-start-trainer]')){ openTrainerConfig(); return; }
    if(e.target.closest('[data-history-more]')){prHistoryLimit+=40;renderTrainerSessions();return;}
    if(e.target.closest('[data-hist-reset-filter]')){filterTrainerHistoryBySym('');return;}
    const act = e.target.closest('[data-act]');
    if (act){
      const item = act.closest('.ts-item');
      const arr = tsLoad();
      const s = arr.find(x => x.id === +item?.dataset.tsid);
      if (!s) return;
      if (act.dataset.act === 'zoom-curve'){
        e.stopPropagation();
        const dt = new Date(s.ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
        openTrainerCurveModal({
          curve: s.curve,
          base: s.capital,
          title: `历史练习资金曲线 · ${s.sym || '?'} ${s.tf || ''}`,
          subtitle: `${dt} · ${s.cond || ''} · 本金 ${(s.capital || INIT_CAPITAL).toLocaleString('en-US')}U · ${s.steps || 0} 步`,
        });
        return;
      }
      if (act.dataset.act === 'edit-tag'){
        e.stopPropagation();
        window.PostTradeTagCard?.openForSessionPos?.(s.id, act.dataset.pk || '');
        return;
      }
      if (act.dataset.act === 'delete'){
        e.stopPropagation();
        if (act.dataset.armed !== '1'){
          act.dataset.armed = '1';
          act.dataset.origTxt = act.textContent;
          act.textContent = '确认删除?';
          act.classList.add('ts-del-armed');
          clearTimeout(act._armTimer);
          act._armTimer = setTimeout(() => {
            if (!act.isConnected) return;
            act.dataset.armed = '0';
            act.textContent = act.dataset.origTxt || '🗑 删除';
            act.classList.remove('ts-del-armed');
          }, 3500);
          return;
        }
        clearTimeout(act._armTimer);
        const full = typeof PracticeStore.getFull === 'function' ? ((await PracticeStore.getFull(s.id)) || s) : s;
        await PracticeStore.remove(s.id);
        renderTrainerStats();
        renderTrainerSessions();
        window.showToast?.(`🗑 已删除 ${s.sym || ''} ${s.tf || ''}（${s.cond || ''}）`, 'info', {
          ms: 6000,
          action: {
            label: '撤销',
            onClick: async () => {
              await PracticeStore.put(full);
              renderTrainerStats();
              renderTrainerSessions();
              window.showToast?.('✓ 已撤销删除', 'ok', 1800);
            },
          },
        });
        return;
      }
      if (act.dataset.act === 'flag'){
        const full = typeof PracticeStore.getFull === 'function' ? (await PracticeStore.getFull(s.id)) || s : s;
        await PracticeStore.put({...full, flag: !full.flag});
        renderTrainerSessions();
      } else if (act.dataset.act === 'audit'){
        const full = typeof PracticeStore.getFull === 'function' ? ((await PracticeStore.getFull(s.id)) || s) : s;
        if (full.mode === 'crypto_intraday') {
          if (typeof LazyFeatures !== 'undefined') LazyFeatures.ensure('cryptoDrill').then(() => window.CryptoDrillUI?.openReviewSession?.(full, { openAudit: true }));
          else window.CryptoDrillUI?.openReviewSession?.(full, { openAudit: true });
        } else {
          openMainReviewSession(full, { openAudit: true });
        }
      } else if (act.dataset.act === 'curate'){
        if (typeof LazyFeatures !== 'undefined') LazyFeatures.ensure('qbank').then(() => window.QBankUI?.curateSession(s.id));
        else window.QBankUI?.curateSession(s.id);
      } else if (act.dataset.act === 'resume'){
        resumeInterruptedTrainer(s.id);
      } else if (act.dataset.act === 'retry'){
        const full = typeof PracticeStore.getFull === 'function' ? ((await PracticeStore.getFull(s.id)) || s) : s;
        if (full.mode === 'crypto_intraday') {
          if (typeof LazyFeatures !== 'undefined') LazyFeatures.ensure('cryptoDrill').then(() => window.CryptoDrillUI?.openReviewSession?.(full, { repractice: true }));
          else window.CryptoDrillUI?.openReviewSession?.(full, { repractice: true });
          return;
        }
        if (TR.active && !TR.revealed){ window.showToast?.('⚠ 当前有进行中的练习，请先结束再重练', 'warn'); return; }
        if (positions.length){ window.showToast?.('⚠ 当前有未平仓持仓，请先平仓再开始练习', 'warn'); return; }
        window.ReviewAuditUI?.closeAuditDock?.();
        const steps = full.maxSteps || full.steps;
        TR.maxStep = Math.min(500, Math.max(20, +steps || 200));
        enterTrainer({ repeat: { sym: full.sym, tf: full.tf, startTs: full.startTs, steps, capital0: full.capital0 || full.capital, id: full.id, mode: full.research?.mode, rule: full.research?.rule } });
      }
      return;
    }
    const head = e.target.closest('.ts-head');
    if (!head) return;
    const item = head.parentElement;
    const d = item.querySelector('.ts-detail');
    if (d){
      const open = d.style.display === 'none';
      d.style.display = open ? '' : 'none';
      item.classList.toggle('is-expanded', open);
    }
  });
  document.getElementById('trOnlyFlagged')?.addEventListener('change', renderTrainerSessions);
  document.getElementById('trHistCondPills')?.addEventListener('click', e => {
    const b = e.target.closest('[data-tr-cond]');
    if (!b) return;
    trHistCondFilter = b.dataset.trCond || 'all';
    prHistoryLimit = 40;
    renderTrainerSessions();
  });
  document.getElementById('trHistSearch')?.addEventListener('input', e => {
    trHistQuery = e.target.value || '';
    prHistoryLimit = 40;
    renderTrainerSessions();
  });
  {
    let cleanArmTimer = 0;
    const cleanBtn = document.getElementById('trCleanAbortedBtn');
    cleanBtn?.addEventListener('click', async () => {
      if (trLocked()) return;
      const targets = tsLoad().filter(s => s && (s.cond === '中断' || s.cond === '放弃'));
      if (!targets.length) return;
      if (cleanBtn.dataset.armed !== '1'){
        cleanBtn.dataset.armed = '1';
        cleanBtn.classList.add('is-armed');
        cleanBtn.textContent = `确认清理 ${targets.length} 局?`;
        clearTimeout(cleanArmTimer);
        cleanArmTimer = setTimeout(() => {
          cleanBtn.dataset.armed = '';
          cleanBtn.classList.remove('is-armed');
          renderTrainerSessions();
        }, 3500);
        return;
      }
      clearTimeout(cleanArmTimer);
      cleanBtn.dataset.armed = '';
      cleanBtn.classList.remove('is-armed');
      const backups = [];
      for (const s of targets){
        const full = typeof PracticeStore.getFull === 'function' ? ((await PracticeStore.getFull(s.id)) || s) : s;
        backups.push(full);
        await PracticeStore.remove(s.id);
      }
      renderTrainerStats();
      renderTrainerSessions();
      window.showToast?.(`🧹 已清理 ${backups.length} 局中断/放弃记录`, 'info', {
        ms: 6000,
        action: {
          label: '撤销',
          onClick: async () => {
            for (const row of backups) await PracticeStore.put(row);
            renderTrainerStats();
            renderTrainerSessions();
            window.showToast?.(`✓ 已恢复 ${backups.length} 局记录`, 'ok', 1800);
          },
        },
      });
    });
  }
  // 练习模式切换：随机行情盲测 vs 题库真题盲练（含实盘真题）
  let trSrcMode = 'random';
  const syncTrSourceMode = mode => {
    trSrcMode = mode === 'bank' ? 'bank' : 'random';
    document.querySelectorAll('#trSourceMode [data-tr-mode]').forEach(b => b.classList.toggle('active', b.dataset.trMode === trSrcMode));
    const bankBody = document.getElementById('trBankBody');
    const randBody = document.getElementById('trRandBody');
    const startBtn = document.getElementById('trCfgStart');
    if (bankBody) bankBody.hidden = trSrcMode !== 'bank';
    if (randBody) randBody.hidden = trSrcMode === 'bank';
    if (startBtn) startBtn.textContent = trSrcMode === 'bank' ? '🎯 开始真题盲练' : '▶ 开始练习';
    if (trSrcMode === 'bank' && typeof LazyFeatures !== 'undefined') {
      LazyFeatures.ensure('qbank').then(() => window.QBankUI?.syncStore?.()).catch(() => {});
    }
  };
  document.getElementById('trSourceMode')?.addEventListener('click', e => {
    const b = e.target.closest('[data-tr-mode]');
    if (b) syncTrSourceMode(b.dataset.trMode);
  });
  document.getElementById('trOpenBankManage')?.addEventListener('click', () => {
    closeTrainerConfig(true);
    if (typeof LazyFeatures !== 'undefined') LazyFeatures.ensure('qbank').then(() => window.QBankUI?.openStudio({ tab: 'train' }));
    else window.QBankUI?.openStudio({ tab: 'train' });
  });
  document.getElementById('trCfgStart').addEventListener('click', () => {
    if (trSrcMode === 'bank') {
      const pool = document.getElementById('trBankPool')?.value || 'all';
      closeTrainerConfig(true);
      if (typeof LazyFeatures !== 'undefined') LazyFeatures.ensure('qbank').then(() => window.QBankUI?.startBankDrill(pool));
      else window.QBankUI?.startBankDrill(pool);
      return;
    }
    const steps = Math.min(500, Math.max(20, +document.getElementById('trStepsInput').value || 200));
    TR.maxStep = steps;
    closeTrainerConfig(true);
    enterTrainer();
  });
  document.getElementById('trCfgCancel').addEventListener('click', () => {
    closeTrainerConfig();
  });
  document.getElementById('trainerNext').addEventListener('click', trainerStep);
  document.getElementById('trainerNext5')?.addEventListener('click', () => trainerStepMany(5));
  document.getElementById('trainerFastCp')?.addEventListener('click', qbFastForwardToCheckpoint);
  document.getElementById('trainerSignal').addEventListener('click', () => toggleTrainerMark('signal'));
  document.getElementById('trainerWatch').addEventListener('click', () => toggleTrainerMark('watch'));
  document.getElementById('trainerReveal').addEventListener('click', () => revealTrainer(false));
  document.getElementById('trainerQuit').addEventListener('click', quitTrainer);
  document.getElementById('trainerEnd').addEventListener('click', () => {
    document.getElementById('trainerBanner').style.display = 'none';
    endTrainer();
  });
  document.getElementById('trainerAgain').addEventListener('click', () => {
    document.getElementById('trainerBanner').style.display = 'none';
    if (TR.caseRef){
      if (TR.qbQuestion && window.QBankUI?.hasNextInQueue?.()){
        endTrainer();
        window.QBankUI.nextInQueue();
        return;
      }
      const pool = TR.casePool || (TR.caseRef.source === 'live' ? 'live' : 'all');
      const prevId = TR.caseRef.id;
      endTrainer();
      if (typeof LazyFeatures !== 'undefined') LazyFeatures.ensure('qbank').then(() => window.QBankUI?.startBankDrill(pool, { excludeId: prevId }));
      else window.QBankUI?.startBankDrill(pool, { excludeId: prevId });
      return;
    }
    enterTrainer();
  });
  {
    let clearArmTimer = null;
    const clrBtn = document.getElementById('trStatsClear');
    clrBtn?.addEventListener('click', async () => {
      if (trLocked()) return;
      const prevSessions = JSON.parse(JSON.stringify(
        (typeof PracticeStore.getAllFull === 'function' ? await PracticeStore.getAllFull() : PracticeStore.list(true)) || []
      ));
      const prevStatsRaw = localStorage.getItem(TRKEY);
      if (!prevSessions.length && !prevStatsRaw) return;
      if (clrBtn.dataset.armed !== '1') {
        clrBtn.dataset.armed = '1';
        clrBtn.classList.add('is-armed');
        clrBtn.textContent = `确认清零 (${prevSessions.length}局)?`;
        clearTimeout(clearArmTimer);
        clearArmTimer = setTimeout(() => {
          clrBtn.dataset.armed = '';
          clrBtn.classList.remove('is-armed');
          clrBtn.textContent = '清零战绩';
        }, 3500);
        return;
      }
      clearTimeout(clearArmTimer);
      clrBtn.dataset.armed = '';
      clrBtn.classList.remove('is-armed');
      clrBtn.textContent = '清零战绩';
      localStorage.removeItem(TRKEY);
      await PracticeStore.clear();
      renderTrainerStats();
      renderTrainerSessions();
      window.showToast?.(`已清零 ${prevSessions.length} 局练习战绩`, 'info', {
        ms: 5500,
        action: {
          label: '撤销',
          onClick: async () => {
            if (prevStatsRaw && !localStorage.getItem(TRKEY)) localStorage.setItem(TRKEY, prevStatsRaw);
            const curIds = new Set((PracticeStore.list(true) || []).map(s => s.id));
            for (const s of prevSessions) {
              if (!curIds.has(s.id)) await PracticeStore.put(s);
            }
            renderTrainerStats();
            renderTrainerSessions();
            window.showToast?.(`✓ 已恢复 ${prevSessions.length} 局练习战绩`, 'ok', 1800);
          },
        },
      });
    });
  }
  // 步进快捷键: → 或空格(输入框聚焦或工作台打开时不触发, 避免打断填写/收件箱快捷键)
  window.addEventListener('keydown', e => {
    if (!document.getElementById('qbankStudioRoot')?.hidden) return;
    if (e.key === 'Escape' && !document.getElementById('qbankPromptBox')?.hidden){
      hideQbankPrompt();
      return;
    }
    if (!trLocked()||prDraft) return;
    if (window.isTopModalBlocking?.({ includeOverlays: true })
      || (typeof qoIsOpen === 'function' && qoIsOpen())
      || window.isPostTradeTagOpen?.() || window.isTagStudioOpen?.() || window.isDrillEntryOpen?.()
      || window.isTraderReplayOpen?.() || window.isEquityCurveModalOpen?.()) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'ArrowRight' && e.shiftKey){ e.preventDefault(); trainerStepMany(5); }
    else if (e.key === 'ArrowRight' || e.key === ' '){ e.preventDefault(); trainerStep(); }
  });
  window.addEventListener('beforeunload', e => {
    if (trLocked()){ e.preventDefault(); e.returnValue = ''; }   // 防误关丢失本局
  });
  window.refreshPracticeUI = () => { renderTrainerStats(); renderTrainerSessions(); window.TagStore?.refreshTagBadges?.(); };
  let _trainerDeferredDone = false;
  const ensureTrainerDeferredSetup = () => {
    if (_trainerDeferredDone) return;
    _trainerDeferredDone = true;
    ensureTrainerSymOptions();
    setupPracticeResearch();
    window.TagStore?.setup?.();
    window.PracticeSync?.setup?.();
    renderTrainerStats();
    renderTrainerSessions();
  };
  window._ensureTrainerDeferredSetup = ensureTrainerDeferredSetup;
  setTimeout(ensureTrainerDeferredSetup, 240);
  PracticeStore.ready.then(()=>{
    if (_trainerDeferredDone){
      renderTrainerStats();
      renderTrainerSessions();
      window.TagStore?.refreshTagBadges?.();
    }
  });
}

// ---- 1D 复盘/练习下钻小周期（4H / 1H / 15m）状态、上下文与同步提交 ----
const _dUtc = (y, m, d) => Date.UTC(y, m - 1, d) / 1000;
const DRILL_INCEPTION = {
  BTC: _dUtc(2017, 8, 17), ETH: _dUtc(2017, 8, 17), SOL: _dUtc(2020, 8, 11),
  XAUUSD: _dUtc(2025, 4, 9), XAGUSD: _dUtc(2026, 1, 7),
  AAPL: _dUtc(2026, 3, 4), AMD: _dUtc(2026, 3, 11), AMZN: _dUtc(2026, 2, 9),
  ANET: _dUtc(2026, 9, 18), ASML: _dUtc(2026, 6, 3), AVGO: _dUtc(2026, 4, 20),
  BRK_B: _dUtc(2026, 5, 18), CAT: _dUtc(2026, 7, 2), COIN: _dUtc(2026, 2, 9),
  COST: _dUtc(2026, 4, 27), CRWD: _dUtc(2026, 5, 26), GOOGL: _dUtc(2026, 3, 4),
  GS: _dUtc(2026, 7, 29), INTC: _dUtc(2026, 2, 2), IWM: _dUtc(2026, 4, 10),
  JPM: _dUtc(2026, 5, 18), LLY: _dUtc(2026, 4, 27), META: _dUtc(2026, 3, 4),
  MSFT: _dUtc(2026, 3, 4), MSTR: _dUtc(2026, 2, 9), MU: _dUtc(2026, 3, 4),
  NFLX: _dUtc(2026, 3, 11), NVDA: _dUtc(2026, 3, 4), ORCL: _dUtc(2026, 3, 11),
  PLTR: _dUtc(2026, 2, 9), SHOP: _dUtc(2026, 8, 6), SNDK: _dUtc(2026, 3, 4),
  TSLA: _dUtc(2026, 1, 28), TSM: _dUtc(2026, 3, 11), UNH: _dUtc(2026, 7, 6),
  WMT: _dUtc(2026, 5, 18), XBI: _dUtc(2026, 7, 9), XOM: _dUtc(2026, 9, 10),
};
const DRILL_MIN_BG_SEC = 2 * 86400;
const DRILL_PICK_BG_SEC = 25 * 86400;
const DRILL_MIN_STEPS = 20;
function fitDrillWindow(times, lookback, reqSteps, inceptionSec, minBgSec = DRILL_MIN_BG_SEC, pickBgSec = DRILL_PICK_BG_SEC){
  const len = Array.isArray(times) ? times.length : 0;
  if (!len || !Number.isFinite(inceptionSec)) return null;
  const findLo = bgSec => {
    const need = inceptionSec + bgSec;
    let fi = -1;
    for (let i = 0; i < len; i++){ if (times[i] >= need){ fi = i; break; } }
    return fi < 0 ? -1 : Math.max(lookback, fi);
  };
  let minLo = findLo(pickBgSec);
  let usedMinBg = false;
  let avail = minLo >= 0 ? Math.max(0, len - 2 - minLo) : 0;
  if (avail < DRILL_MIN_STEPS && minBgSec < pickBgSec){
    const fbLo = findLo(minBgSec);
    const fbAvail = fbLo >= 0 ? Math.max(0, len - 2 - fbLo) : 0;
    if (fbAvail > avail){ minLo = fbLo; avail = fbAvail; usedMinBg = true; }
  }
  if (avail < DRILL_MIN_STEPS) return { ok: false, minLo, avail, steps: 0, clamped: false, usedMinBg };
  if (avail >= reqSteps) return { ok: true, minLo, avail, steps: reqSteps, clamped: false, usedMinBg };
  // 预留约 25% 给随机起点，避免每次固定落在同一天开局，向下取整到 5 步
  const target = Math.floor((avail * 0.75) / 5) * 5;
  const steps = Math.max(DRILL_MIN_STEPS, Math.min(reqSteps, avail, target));
  return { ok: true, minLo, avail, steps, clamped: true, usedMinBg };
}
function _estDrillDays(sym, nowSec = Date.now() / 1000, tf = '1D'){
  const inc = DRILL_INCEPTION[sym];
  if (!inc) return 0;
  const spanDays = Math.max(0, (nowSec - (inc + DRILL_PICK_BG_SEC)) / 86400 - 2);
  if (tf === '1W') return Math.floor(spanDays / 7);
  const ratio = (sym === 'BTC' || sym === 'ETH' || sym === 'SOL') ? 1 : 0.68;
  return Math.floor(spanDays * ratio);
}
function _drillYmd(tsSec){
  const d = new Date(tsSec * 1000);
  const p = n => (n < 10 ? '0' + n : '' + n);
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}
function _drillDailyBars(d0Sec, endAvailSec){
  const dLv = DATA?.levels?.['1D'];
  const arr = dLv?.candles;
  if (!Array.isArray(arr) || !arr.length) return [];
  const vols = dLv?.volume;
  const minT = d0Sec - 420 * 86400; // 约 260–420 根日线背景，供 MA120 / MACD 预热
  const maxT = endAvailSec + 8 * 86400;
  const out = [];
  for (let i = 0; i < arr.length; i++){
    const c = arr[i];
    const t = Math.floor(c[0] / 86400) * 86400;
    if (t < minT) continue;
    if (t > maxT) break;
    const rawV = vols && vols[i] != null ? vols[i] : c[5];
    const volume = Array.isArray(rawV) ? (Number(rawV[1]) || 0) : (Number(rawV) || 0);
    out.push({ time: t, open: c[1], high: c[2], low: c[3], close: c[4], volume });
  }
  return out;
}

function getDrillState(targetMode = null){
  const inTr = !!trLocked();
  const inRp = !!(typeof inReplay === 'function' && inReplay() && !TR.active);
  const mode = targetMode || (inTr ? 'trainer' : (inRp ? 'replay' : null));
  const active = mode === 'trainer' ? inTr : (mode === 'replay' ? inRp : false);
  const isWeekly = activeTF === '1W';
  const visible = !!(active && (activeTF === '1D' || isWeekly) && !DATA?._isCaseDataset && !(mode === 'trainer' && TR.qbQuestion));
  if (!visible) return { visible: false, enabled: false, mode, blind: mode === 'trainer', reason: 'hidden', title: '' };
  const blind = mode === 'trainer';
  const tfWord = isWeekly ? '周线' : '日线';
  if (blind && TR.research?.mode === 'research'){
    return { visible: true, enabled: false, mode, blind, reason: 'research_mode', title: `规则研究模式固定按${tfWord}收盘决策，请切至自由交易练习使用下钻` };
  }
  const sym = blind ? (TR.sym || currentSym) : currentSym;
  const inc = DRILL_INCEPTION[sym];
  if (!inc){
    return {
      visible: true, enabled: false, mode, blind, reason: 'unsupported_sym',
      title: blind
        ? '当前品种暂不支持小周期下钻（支持 BTC/ETH/SOL、金银及 33 只美股/ETF）'
        : `${sym} 暂不支持小周期下钻（目前支持 BTC/ETH/SOL、XAU/XAG 及 33 只美股/ETF，不含 PEPE/HYPE/FCX）`,
    };
  }
  const bar = curBar();
  const wall = bar ? (typeof barAvailTs === 'function' ? barAvailTs(bar.time, activeTF) : bar.time) : 0;
  const times = typeof allTimes === 'function' ? allTimes() : [];
  let remain = 0;
  if (blind){
    remain = Math.max(0, (TR.maxStep || 0) - (TR.step || 0));
  } else if (bar && times.length){
    const curIdx = typeof replayPos === 'function' ? replayPos(times, wall) : times.indexOf(bar.time);
    remain = curIdx >= 0 ? Math.max(0, times.length - 1 - curIdx) : 0;
  }
  if (remain < 1){
    return { visible: true, enabled: false, mode, blind, reason: 'no_future', title: blind ? `已达本局步数上限，无剩余${tfWord}可下钻` : `已到最新${tfWord}，无后续${isWeekly ? '周线' : '交易日'}可下钻` };
  }
  const d0 = bar ? Math.floor(wall / 86400) * 86400 : 0;
  if (!bar || d0 < inc + DRILL_MIN_BG_SEC){
    const srcWord = (sym === 'BTC' || sym === 'ETH' || sym === 'SOL') ? '现货历史起点' : '永续合约历史起点';
    return {
      visible: true, enabled: false, mode, blind, reason: 'before_inception',
      title: blind
        ? '当前时段早于公开 15m/4H 历史起点，暂无法下钻'
        : `${sym} 仅支持 ${_drillYmd(inc + DRILL_MIN_BG_SEC)} 之后下钻（${srcWord} ${_drillYmd(inc)}）`,
    };
  }
  const subLabel = isWeekly ? '1D / 4H' : '4H / 1H / 15m';
  return {
    visible: true, enabled: true, mode, blind, reason: '',
    title: blind
      ? `从${isWeekly ? '本周' : ''}收盘基准起按 ${subLabel} 步进寻找窄止损买点（零未来函数，快捷键 D）`
      : `从 ${_drillYmd(d0)} ${isWeekly ? '周' : ''}收盘起按 ${subLabel} 下钻寻找窄止损买点（快捷键 D）`,
  };
}
function getTrainerDrillState(){ return getDrillState('trainer'); }

function updateReplayDrillUI(){
  const btn = document.getElementById('replayDrillBtn');
  if (!btn) return;
  const ds = getDrillState('replay');
  btn.style.display = ds.visible ? '' : 'none';
  btn.disabled = !ds.enabled;
  btn.title = ds.title;
}

function getDrillContext(targetMode = null){
  const st = getDrillState(targetMode);
  if (!st.enabled) return null;
  const bar = curBar();
  if (!bar) return null;
  const isWeekly = activeTF === '1W';
  const wall = typeof barAvailTs === 'function' ? barAvailTs(bar.time, activeTF) : bar.time;
  const d0 = Math.floor(wall / 86400) * 86400;
  const times = typeof allTimes === 'function' ? allTimes() : [];
  const curIdx = times.length
    ? (typeof replayPos === 'function' ? replayPos(times, wall) : times.indexOf(bar.time))
    : -1;
  const maxAvail = curIdx >= 0 ? Math.max(0, times.length - 1 - curIdx) : 0;
  const remainSteps = st.blind ? Math.min(Math.max(0, (TR.maxStep || 0) - (TR.step || 0)), maxAvail || 9999) : maxAvail;
  if (remainSteps < 1) return null;
  const sym = st.blind ? (TR.sym || currentSym) : currentSym;
  let futureDayOpens = null;
  let futureWeeks = null;
  let dailyBars = null;
  let maxDayEndSec;
  if (isWeekly){
    const slice = curIdx >= 0 ? times.slice(curIdx + 1, curIdx + 1 + Math.min(remainSteps, 160)) : [];
    futureWeeks = slice.map(t => {
      const av = typeof barAvailTs === 'function' ? barAvailTs(t, '1W') : t;
      return {
        weekOpenSec: Math.floor(t / 86400) * 86400,
        availDayOpenSec: Math.floor(av / 86400) * 86400,
      };
    });
    const lastAvail = futureWeeks.length
      ? futureWeeks[futureWeeks.length - 1].availDayOpenSec
      : (d0 + remainSteps * 7 * 86400);
    dailyBars = _drillDailyBars(d0, lastAvail);
    maxDayEndSec = lastAvail + 86400;
  } else {
    futureDayOpens = curIdx >= 0
      ? times.slice(curIdx + 1, curIdx + 1 + Math.min(remainSteps, 600)).map(t => Math.floor(t / 86400) * 86400)
      : null;
    const lastDayOpen = futureDayOpens && futureDayOpens.length
      ? futureDayOpens[futureDayOpens.length - 1]
      : (d0 + remainSteps * 86400);
    maxDayEndSec = lastDayOpen + 86400;
  }
  return {
    mode: st.mode,
    blind: st.blind,
    parentTf: isWeekly ? '1W' : '1D',
    sym,
    label: st.blind ? '盲测' : (DATA?.meta?.symbol || sym),
    baseWeekOpenSec: isWeekly ? Math.floor(bar.time / 86400) * 86400 : null,
    dayOpenSec: d0,
    refDayClose: bar.close,
    step: st.blind ? TR.step : Math.max(0, curIdx),
    maxStep: st.blind ? TR.maxStep : Math.max(0, times.length - 1),
    remainSteps,
    futureDayOpens,
    futureWeeks,
    dailyBars,
    maxDayEndSec,
    archiveId: st.blind ? (TR.archiveId ?? null) : null,
    defaultMargin: +(document.getElementById('jCapital')?.value || 10000) || 10000,
    defaultLeverage: Math.min(50, Math.max(1, +(document.getElementById('jLeverage')?.value || 5) || 5)),
  };
}
function getTrainerDrillContext(){ return getDrillContext(); }

function commitDrillAdvance(daysAdvanced, targetDayEnd){
  const n = Math.max(0, Math.floor(Number(daysAdvanced) || 0));
  const inTr = !!trLocked();
  const inRp = !!(typeof inReplay === 'function' && inReplay() && !TR.active);
  if (!inTr && !inRp) return;
  if (Number.isFinite(targetDayEnd)){
    for (const pos of positions){
      if (posLayoutOk(pos)) pos.drillSettledUntil = Math.max(pos.drillSettledUntil ?? 0, targetDayEnd);
    }
  }
  if (n > 0){
    window._drillAdvancingDaily = true;
    try {
      for (let i = 0; i < n; i++){
        if (inTr) TR.step++;
        stepReplay(1);
        if (inTr) recordEquity();
      }
    } finally {
      window._drillAdvancingDaily = false;
    }
  } else if (inTr){
    recordEquity();
  }
  if (inTr){
    prCheckpoint();
    qbCheckCheckpoint();
  }
  renderJournal();
  refreshAll({ light: true });
  if (inTr){
    updateTrainerUI();
    lockViewport();
  } else {
    updateReplayDrillUI();
  }
  window.MobileUX?.sync?.();
  if (checkAccountBlowup()) return;
  if (inTr && TR.step >= TR.maxStep) revealTrainer(true);
}
window.getDrillState = getDrillState;
window.getDrillContext = getDrillContext;
window.commitDrillAdvance = commitDrillAdvance;
window.updateReplayDrillUI = updateReplayDrillUI;
window.getTrainerDrillState = getTrainerDrillState;
window.getTrainerDrillContext = getTrainerDrillContext;
window.commitTrainerDrillAdvance = commitDrillAdvance;

// ==================== 主图高可视买卖点 Canvas Primitive & 逐笔盲视重审适配器 ('main') ====================

let _mainTlCacheKey = '';
let _mainTlCacheVal = [];

function getActiveMainAuditSession() {
  if (window._mainReviewSession) return window._mainReviewSession;
  if (TR.archiveId && typeof PracticeStore !== 'undefined') {
    const found = PracticeStore.list(true).find(s => String(s?.id) === String(TR.archiveId));
    if (found) return found;
  }
  if (TR.archivedRow) return TR.archivedRow;
  if (!TR.active) return null;
  return {
    id: TR.archiveId,
    sym: TR.sym || currentSym,
    tf: TR.tf || activeTF,
    startTs: TR.startTs,
    endTs: TR.endTs,
    steps: TR.step,
    maxSteps: TR.maxStep,
    trades: TR.session || [],
    missedSpots: [],
  };
}

function getMainBarsObjArray() {
  const arr = L()?.candles || [];
  if (!arr.length) return [];
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    const c = arr[i];
    out[i] = { time: c[0], open: c[1], high: c[2], low: c[3], close: c[4] };
  }
  return out;
}

function getCachedMainTimelines(session) {
  const core = window.ReviewAuditCore;
  if (!core || !session) return [];
  const trades = session.trades || [];
  const key = `${session.id ?? 'live'}|${currentSym}|${activeTF}|${trades.length}|${trades[trades.length - 1]?.exit_ts || 0}|${TR.revealed ? 1 : 0}`;
  if (_mainTlCacheKey === key) return _mainTlCacheVal;
  const tfSec = activeTF === '1W' ? 604800 : 86400;
  const bars = getMainBarsObjArray();
  const barsBySym = bars.length ? { [session.sym || currentSym]: bars, [currentSym]: bars } : null;
  _mainTlCacheVal = core.buildPositionTimelines(session, barsBySym, { tfSec });
  _mainTlCacheKey = key;
  return _mainTlCacheVal;
}

let _mainTradePrim = null;
if (typeof window !== 'undefined' && window.MarketShared?.createTradeVisualPrimitive && typeof candleSeries !== 'undefined' && typeof chart !== 'undefined') {
  _mainTradePrim = window.MarketShared.createTradeVisualPrimitive(chart, candleSeries, {
    getState: () => {
      const reviewSes = window._mainReviewSession;
      const inMatchTrainer = !!(TR.active && currentSym === TR.sym && activeTF === TR.tf);
      const inMatchReview = !!(reviewSes && currentSym === reviewSes.sym && activeTF === reviewSes.tf);
      if (!inMatchTrainer && !inMatchReview) return {};
      const ses = getActiveMainAuditSession();
      if (!ses) return {};
      const vis = TR.auditVisual || window.ReviewAuditUI?.getVisualState?.('main') || {};
      const tfSec = activeTF === '1W' ? 604800 : 86400;
      const isAuditBlind = Number.isFinite(vis.visibleEndSec);
      const openPos = inMatchTrainer && !TR.revealed
        ? positions.filter(p => posLayoutOk(p)).map(p => ({
            id: p.id,
            sym: currentSym,
            side: p.side,
            stop: p.stop,
            entries: (p.entries || []).map(e => ({ t: e.t, price: e.price, capital: e.capital, leverage: e.leverage })),
          }))
        : [];
      const curBars = typeof candlesFor === 'function' ? candlesFor(activeView) : [];
      return {
        bars: curBars,
        tfSec,
        revealed: isAuditBlind ? false : (!!TR.revealed || inMatchReview),
        closedMode: window.MarketShared?.TradeMarks?.getMode?.() || 'subtle',
        visibleEndSec: vis.visibleEndSec ?? (typeof replayT === 'number' ? replayT : null),
        timelines: getCachedMainTimelines(ses),
        openPositions: openPos,
        missedSpots: Array.isArray(ses.missedSpots) ? ses.missedSpots : [],
        focusedPosKey: vis.focusedPosKey || null,
        focusedSpotId: vis.focusedSpotId || null,
        activeStepKey: vis.activeStepKey || null,
        light: document.documentElement.getAttribute('data-theme') === 'light',
      };
    },
  });
  if (_mainTradePrim && typeof chart.subscribeCrosshairMove === 'function') {
    chart.subscribeCrosshairMove(param => {
      if (param?.point && (param.paneIndex == null || param.paneIndex === 0)) {
        _mainTradePrim.setHoverPoint?.(param.point.x, param.point.y);
      } else {
        _mainTradePrim.clearHover?.();
      }
    });
  }
}

window.refreshMainTradeVisuals = function refreshMainTradeVisuals() {
  _mainTlCacheKey = '';
  _mainTradePrim?.refresh?.();
};

if (typeof chart !== 'undefined' && typeof chart.subscribeClick === 'function') {
  chart.subscribeClick(param => {
    if (typeof TR.spotPickCb === 'function') {
      const bars = typeof candlesFor === 'function' ? candlesFor(activeView) : [];
      if (!bars.length) return;
      let hitBar = null;
      if (typeof param?.time === 'number') {
        hitBar = bars.find(b => b.time === param.time) || null;
      }
      if (!hitBar && param?.point) {
        const logical = chart.timeScale().coordinateToLogical(param.point.x);
        if (logical != null) {
          const idx = Math.max(0, Math.min(bars.length - 1, Math.round(logical)));
          hitBar = bars[idx];
        }
      }
      if (hitBar) {
        const cb = TR.spotPickCb;
        TR.spotPickCb = null;
        window._mainSpotPickActive = false;
        const chartEl = document.getElementById('chart');
        if (chartEl) chartEl.style.cursor = '';
        cb({ sym: currentSym, tf: activeTF, ts: hitBar.time, price: hitBar.close });
      }
      return;
    }
    if (!param?.point || !_mainTradePrim?.hitTest) return;
    if (typeof qoIsOpen === 'function' && qoIsOpen()) return;
    if (typeof trLocked === 'function' && trLocked()) return;
    const canAudit = !!(TR.revealed || window._mainReviewSession);
    if (!canAudit) return;
    const hit = _mainTradePrim.hitTest(param.point.x, param.point.y);
    if (hit?.kind === 'missed' && hit.spotId && window.ReviewAuditUI?.openAuditDock) {
      registerMainAuditAdapter();
      window.ReviewAuditUI.openAuditDock('main', {
        session: getActiveMainAuditSession(),
        openSpots: true,
        spotId: hit.spotId,
      });
      return;
    }
    if (hit && hit.posKey && window.ReviewAuditUI?.openAuditDock) {
      registerMainAuditAdapter();
      window.ReviewAuditUI.openAuditDock('main', {
        session: getActiveMainAuditSession(),
        posKey: hit.posKey,
        stepKey: hit.stepKey || null,
      });
    }
  });
}

function focusMainTradeWindow(tl) {
  if (!tl || typeof chart === 'undefined') return;
  const bars = typeof candlesFor === 'function' ? candlesFor(activeView) : [];
  if (!bars.length) return;
  const findIdx = ts => {
    if (!Number.isFinite(ts)) return 0;
    let lo = 0, hi = bars.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time <= ts) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  };
  const i0 = findIdx(tl.entryTs);
  const i1 = findIdx(tl.exitTs || tl.entryTs);
  const span = Math.max(20, i1 - i0);
  const padL = Math.max(12, Math.round(span * 0.45));
  const padR = Math.max(20, Math.round(span * 0.65));
  const winOff = typeof chartWinOffset === 'function' ? chartWinOffset() : 0;
  const from = Math.max(0, i0 - padL - winOff);
  const to = Math.min(bars.length - winOff + 6, i1 + padR - winOff);
  try { chart.timeScale().setVisibleLogicalRange({ from, to }); } catch {}
}

let _mainAuditRegistered = false;
function registerMainAuditAdapter() {
  if (_mainAuditRegistered || typeof window.ReviewAuditUI?.registerAdapter !== 'function') return;
  _mainAuditRegistered = true;
  window.ReviewAuditUI.registerAdapter('main', {
    isActive: () => !!(TR.revealed || window._mainReviewSession),
    isOverCrypto: () => false,
    getContainerRect: () => {
      const el = document.getElementById('chartWrap') || document.getElementById('chart');
      return el ? el.getBoundingClientRect() : { left: 0, top: 56, width: window.innerWidth, height: window.innerHeight - 56 };
    },
    getSession: () => getActiveMainAuditSession(),
    getBarsBySym: () => {
      const bars = getMainBarsObjArray();
      const ses = getActiveMainAuditSession();
      const map = {};
      if (currentSym) map[currentSym] = bars;
      if (ses?.sym) map[ses.sym] = bars;
      return map;
    },
    setBlindCursor: (step, tl, { cutoffSec } = {}) => {
      const cut = Number.isFinite(step?.ts) ? step.ts : (Number.isFinite(cutoffSec) ? cutoffSec : null);
      if (cut == null) return;
      replayT = cut;
      refreshAll();
      const winOff = typeof chartWinOffset === 'function' ? chartWinOffset() : 0;
      const len = Math.max(0, (typeof visibleFrameInfo === 'function' ? visibleFrameInfo(activeView).len : candlesFor(activeView).length) - winOff);
      const span = window.innerWidth <= 768 ? 50 : 75;
      try { chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, len - span), to: len + 10 }); } catch {}
    },
    restoreFullReveal: (tl, { keepRange = false, focusTrade = false } = {}) => {
      const wasBlind = replayT != null;
      replayT = null;
      if (wasBlind || !keepRange) refreshAll();
      if (focusTrade && tl) {
        focusMainTradeWindow(tl);
      } else if (!keepRange) {
        const ses = getActiveMainAuditSession();
        if (ses?.startTs != null && typeof locateIdx === 'function') {
          const pos = locateIdx(ses.startTs);
          if (pos != null) {
            const steps = Math.max(30, Number(ses.steps || ses.maxSteps) || 120);
            if (typeof setVisibleAbsLogicalRange === 'function') {
              setVisibleAbsLogicalRange(Math.max(0, pos - 40), pos + steps + 20);
            }
          }
        }
      }
    },
    focusSpot: spot => {
      if (!spot || !Number.isFinite(Number(spot.ts))) return;
      if (replayT != null) { replayT = null; refreshAll(); }
      focusMainTradeWindow({ entryTs: Number(spot.ts), exitTs: Number(spot.ts) });
    },
    refreshVisuals: vis => {
      TR.auditVisual = vis || { focusedPosKey: null, focusedSpotId: null, activeStepKey: null, visibleEndSec: null };
      window.refreshMainTradeVisuals?.();
    },
    onSessionUpdated: updated => {
      if (!updated) return;
      if (TR.archivedRow && String(TR.archivedRow.id) === String(updated.id)) TR.archivedRow = updated;
      if (window._mainReviewSession && String(window._mainReviewSession.id) === String(updated.id)) {
        window._mainReviewSession = updated;
      }
      window.refreshMainTradeVisuals?.();
      if (TR.active && TR.revealed) showAnswerBanner();
      renderTrainerSessions();
      renderTrainerStats();
    },
    startSpotPick: cb => {
      TR.spotPickCb = cb;
      window._mainSpotPickActive = true;
      const chartEl = document.getElementById('chart');
      if (chartEl) chartEl.style.cursor = 'crosshair';
    },
    cancelSpotPick: () => {
      TR.spotPickCb = null;
      window._mainSpotPickActive = false;
      const chartEl = document.getElementById('chart');
      if (chartEl) chartEl.style.cursor = '';
    },
  });
}

async function openMainReviewSession(row, opts = {}) {
  if (!row || !row.sym || !Number.isFinite(Number(row.startTs))) {
    window.showToast?.('该练习记录缺少标的或起点信息，无法定位回看', 'warn', 2400);
    return false;
  }
  if (TR.active && !TR.revealed) {
    window.showToast?.('⚠ 当前有进行中的盲测，请先结束或揭示后再回看历史局', 'warn', 2600);
    return false;
  }
  if (TR.active && TR.revealed) endTrainer();
  if (typeof window.HomeHub?.isHome === 'function' && window.HomeHub.isHome()) {
    await window.HomeHub.enterWorkspace?.();
  }
  if (typeof window.closeReviewCalendar === 'function' && window.isReviewCalendarOpen?.()) {
    window.closeReviewCalendar();
  }
  if (typeof window.QBankUI?.closeStudio === 'function') {
    const qbRoot = document.getElementById('qbankStudioRoot');
    if (qbRoot && !qbRoot.hidden) window.QBankUI.closeStudio();
  }
  try {
    if (currentSym !== row.sym) await switchSymbol(row.sym, true, { deferRender: true });
    const tf = (row.tf === '1W' || row.tf === '1D') ? row.tf : '1D';
    if (activeTF !== tf) await setTF(tf, { deferRender: true });
    window._mainReviewSession = row;
    replayT = null;
    refreshAll();
    const pos = typeof locateIdx === 'function' ? locateIdx(row.startTs) : null;
    if (pos != null && typeof setVisibleAbsLogicalRange === 'function') {
      setVisibleAbsLogicalRange(Math.max(0, pos - 40), pos + Math.max(40, Number(row.steps || row.maxSteps) || 120) + 20);
    }
    const el = document.getElementById('trainerBanner');
    if (el) {
      const tls = window.ReviewAuditCore?.buildPositionTimelines ? window.ReviewAuditCore.buildPositionTimelines(row) : [];
      const done = tls.filter(t => row?.tradeAudits?.[t.posKey]?.completed || row?.tradeAudits?.[t.posKey]?.entry?.verdict).length;
      const missedCnt = Array.isArray(row?.missedSpots) ? row.missedSpots.length : 0;
      el.innerHTML =
        `<b class="tb-title">📼 历史局复盘：${prEscape(row.sym)} · ${prEscape(tf)}</b>` +
        `<span class="tb-item">起点 <b>${fmtTimeReal(row.startTs)}</b> · 步数 ${row.steps || 0}</span>` +
        `<span class="tb-item">净盈亏 <b class="tnum" style="color:${(row.pnl || 0) >= 0 ? 'var(--up)' : 'var(--down)'}">${(row.pnl || 0) >= 0 ? '+' : ''}${(Number(row.pnl) || 0).toFixed(1)}U</b></span>` +
        (tls.length ? `<span><button type="button" class="btn tr-audit-cta" id="trStartAuditBtn">🎯 逐笔盲视重审 (${done}/${tls.length})</button></span>` : '') +
        `<span><button type="button" class="btn btn-outline" id="trSpotPickBtn">★ ${missedCnt ? `漏单/忍手 (${missedCnt})` : '补标漏单/忍手'}</button></span>` +
        `<button type="button" class="btn tr-banner-close" id="trBannerClose" aria-label="关闭历史复盘">✕</button>` +
        `<div class="pg-regime-slot" id="trBannerRegimeSlot"></div>`;
      el.style.display = 'flex';
      const mountEval = () => {
        const slot = document.getElementById('trBannerRegimeSlot');
        if (slot && window.ReviewAuditUI?.mountDrillEvalBar && window.PracticeGoalsCore) {
          window.ReviewAuditUI.mountDrillEvalBar(slot, row, { sessionId: row.id });
        }
      };
      if (window.PracticeGoalsCore) mountEval();
      else window.LazyFeatures?.ensure?.('goals').then(mountEval).catch(() => {});
      document.getElementById('trBannerClose')?.addEventListener('click', () => {
        if (window.ReviewAuditUI?.isActiveFor?.('main')) window.ReviewAuditUI.closeAuditDock();
        window._mainReviewSession = null;
        el.style.display = 'none';
        window.refreshMainTradeVisuals?.();
      });
      document.getElementById('trStartAuditBtn')?.addEventListener('click', () => {
        registerMainAuditAdapter();
        window.ReviewAuditUI?.openAuditDock?.('main', { session: window._mainReviewSession });
      });
      document.getElementById('trSpotPickBtn')?.addEventListener('click', () => {
        registerMainAuditAdapter();
        const s = window._mainReviewSession;
        const hasSpots = Array.isArray(s?.missedSpots) && s.missedSpots.length > 0;
        window.ReviewAuditUI?.openAuditDock?.('main', hasSpots ? { session: s, openSpots: true } : { session: s, startSpotPick: true });
      });
    }
    window.refreshMainTradeVisuals?.();
    registerMainAuditAdapter();
    if (opts.openAudit && window.ReviewAuditUI?.openAuditDock) {
      requestAnimationFrame(() => window.ReviewAuditUI.openAuditDock('main', {
        session: row,
        posKey: opts.auditPosKey || null,
        openSpots: !!opts.openSpots,
        spotId: opts.spotId || null,
      }));
    }
    return true;
  } catch (err) {
    window.showToast?.(`⚠ 载入历史复盘失败：${err?.message || err}`, 'warn', 2600);
    return false;
  }
}
window.openMainReviewSession = openMainReviewSession;
registerMainAuditAdapter();
