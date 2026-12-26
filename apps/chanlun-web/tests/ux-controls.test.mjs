// tests/ux-controls.test.mjs — 止损视口自动聚焦边界 / 移动端精简风控格式 / 复盘倍速计算单测
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function extractFn(filePath, fnName) {
  const src = fs.readFileSync(filePath, 'utf8');
  const start = src.indexOf(`function ${fnName}(`);
  assert.ok(start >= 0, `未找到函数 ${fnName} in ${filePath}`);
  let depth = 0, inStr = null, esc = false, end = -1;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  assert.ok(end > start, `未能解析函数体 ${fnName}`);
  return vm.runInNewContext(`(${src.slice(start, end)})`);
}

import MS from '../js/00-market-shared.js';

const computeStopFocusBounds = MS.QO.computeStopFocusBounds;
const qoFmtMobRisk = MS.QO.fmtMobRiskHtml;
const computePaneStretchFactors = (() => {
  const src = fs.readFileSync(new URL('../js/03-pane-layout.js', import.meta.url), 'utf8');
  const start = src.indexOf('function computePaneStretchFactors(');
  let depth = 0, end = -1;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  return vm.runInNewContext(`(() => { const PANE_STRETCH_DEFAULTS = { main: 3.0, volume: 0.42, macd: 0.58 }; return (${src.slice(start, end)}); })()`);
})();

test('computeStopFocusBounds: 框入入场价与合理三档止损并附带呼吸边距', () => {
  const b = computeStopFocusBounds(63724, 58927.5, [59005, 50521, 58927.5]);
  assert.ok(b && Number.isFinite(b.min) && Number.isFinite(b.max));
  assert.ok(b.min < 50521, `min ${b.min} 应低于波段止损 50521`);
  assert.ok(b.max > 63724, `max ${b.max} 应高于入场价 63724`);
});

test('computeStopFocusBounds: 过滤超过 ±30% 的极端候选止损避免压扁 K 线，但保留显式选中的止损', () => {
  const b = computeStopFocusBounds(100, 95, [95, 40]); // 40 距离 100 达 -60%，应过滤
  assert.ok(b.min > 85, `极端未选中候选应被过滤，实际 min=${b.min}`);
  assert.ok(b.min < 95 && b.max > 100);

  const bExplicit = computeStopFocusBounds(100, 60, [95, 60]); // 显式选中 60 必须框入
  assert.ok(bExplicit.min < 60, `显式选中止损 60 应框入，实际 min=${bExplicit.min}`);
});

test('computeStopFocusBounds: 无有效入场价或无止损时返回 null', () => {
  assert.equal(computeStopFocusBounds(null, 95, [95]), null);
  assert.equal(computeStopFocusBounds(100, null, []), null);
});

test('qoFmtMobRisk: 移动端精简风控格式清晰不溢出', () => {
  assert.equal(qoFmtMobRisk(-75270, 100000), '亏 <b class="qo-neg">75.3k</b>(75%)');
  assert.equal(qoFmtMobRisk(-1420, 100000), '亏 <b class="qo-neg">1420U</b>(1%)');
  assert.ok(qoFmtMobRisk(null, 100000).includes('无止损'));
});

test('computePaneStretchFactors: 默认首页副图合计与主图严格保持 1:3 比例', () => {
  const both = computePaneStretchFactors(true, true, null);
  assert.ok(Math.abs((both.volume + both.macd) / both.main - (1 / 3)) < 1e-6, '双副图合计:主图 应为 1:3');
  assert.ok(both.macd < both.main * 0.2, 'MACD 单独占比不应过大');

  const macdOnly = computePaneStretchFactors(false, true, null);
  assert.ok(Math.abs(macdOnly.macd / macdOnly.main - (1 / 3)) < 1e-6, '单 MACD:主图 应为 1:3');

  const none = computePaneStretchFactors(false, false, null);
  assert.equal(none.volume, 0);
  assert.equal(none.macd, 0);
});

test('MarketShared.ico: 渲染 1.5px 极简单色 SVG 图标并安全处理未知名称', () => {
  const svg = MS.ico('target', 'demo-cls');
  assert.ok(svg.startsWith('<svg ') && svg.includes('class="ms-ico demo-cls"'));
  assert.ok(svg.includes('stroke="currentColor"') && svg.includes('aria-hidden="true"'));
  assert.equal(MS.ico('nonexistent_icon_xyz'), '');
  assert.ok(Object.keys(MS.ICON).length >= 25);
});

test('formatStopRiskToast: 极简风控提示保留核心百分比/杠杆/本金信息', () => {
  const sz = MS.calcStopRiskSizing({ equity: 100000, availMargin: 100000, riskPct: 20, entry: 100, stop: 95, side: '多' });
  const txt = MS.formatStopRiskToast(sz);
  assert.match(txt, /20%/);
  assert.match(txt, /自动 4x/);
  assert.match(txt, /100,000U/);
  assert.ok(txt.length <= 42, `风控 toast 应精简，当前长度 ${txt.length}: ${txt}`);
});
