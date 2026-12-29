import test from 'node:test';
import assert from 'node:assert/strict';
import Q from '../js/06-quick-core.js';

// 生成平稳上涨序列: 收盘 = base + k*step, 振幅 ±1
const ramp = (n, base = 100, step = 0.5) =>
  Array.from({ length: n }, (_, k) => { const c = base + k * step; return [k, c - 0.2, c + 1, c - 1, c, 1000]; });

test('市场环境: 稳步上涨 → MA120向上 + 价格在MA120以上; 数据不足返回 null', () => {
  const m = Q.market(ramp(130));
  assert.equal(m.ma120dir, 'MA120向上');
  assert.equal(m.pricepos, '价格在MA120以上');
  const short = Q.market(ramp(60));
  assert.equal(short.ma120dir, null);
  assert.equal(short.pricepos, null);
});

test('市场环境: 横盘 → MA120走平; 下跌 → MA120向下 + 价格在下', () => {
  const flat = Array.from({ length: 130 }, (_, k) => [k, 100, 101, 99, 100 + (k % 2 ? 0.1 : -0.1), 1]);
  assert.equal(Q.market(flat).ma120dir, 'MA120走平');
  const down = ramp(130, 300, -1);
  const m = Q.market(down);
  assert.equal(m.ma120dir, 'MA120向下');
  assert.equal(m.pricepos, '价格在MA120以下');
});

test('信号目录: 四大类共 15 项 + 均线级别格式化/解析/循环切换', () => {
  assert.deepEqual(Q.SIGNAL_CATALOG.map(c => c.key), ['ma', 'kline', 'struct', 'mom']);
  const total = Q.SIGNAL_CATALOG.reduce((a, c) => a + c.items.length, 0);
  assert.equal(total, 15);
  assert.equal(Q.formatSignal('均线突破', 'MA60'), '均线突破(MA60)');
  assert.equal(Q.formatSignal('双均线突破', '20/60'), '双均线突破(20/60)');
  assert.equal(Q.formatSignal('Pinbar'), 'Pinbar');
  assert.deepEqual(Q.parseSignal('均线回踩(MA120)'), { id: '均线回踩', level: 'MA120', cat: 'ma' });
  assert.equal(Q.nextMaLevel('均线突破', 'MA20'), 'MA60');
  assert.equal(Q.nextMaLevel('均线突破', 'MA120'), 'MA20');
  assert.equal(Q.nextMaLevel('双均线突破', '20/60'), '60/120');
});

test('均线信号: 单均线突破(MA20) vs 假突破收回(MA20) vs 双均线突破(20/60 智能去重)', () => {
  // 1) 持续在 MA20 下方超过 4 根后再上穿 → 均线突破(MA20)
  const cs = Array.from({ length: 30 }, (_, k) => {
    const c = k < 24 ? 105 : 95;
    return [k, c, c + 1, c - 1, c, 1000];
  });
  cs[29] = [29, 95, 106, 94.8, 105.5, 1000];
  const s1 = Q.signals(cs, '多');
  assert.ok(s1.includes('均线突破(MA20)'), '持续下方上穿应识别均线突破(MA20): ' + s1);
  assert.ok(!s1.includes('假突破收回(MA20)'));

  // 2) 原在 MA20 上方，仅 1~2 根跌破后立刻收回 → 假突破收回(MA20)
  const rec = Array.from({ length: 30 }, (_, k) => [k, 102, 103, 101, 102, 1000]);
  rec[27] = [27, 102, 102.5, 98, 98.5, 1000];
  rec[28] = [28, 98.5, 99.5, 97.8, 98.8, 1000];
  rec[29] = [29, 98.8, 103.5, 98.5, 103, 1000];
  const s2 = Q.signals(rec, '多');
  assert.ok(s2.includes('假突破收回(MA20)'), '短跌破迅速收回实战应识别假突破收回(MA20): ' + s2);
  assert.ok(!s2.includes('均线突破(MA20)'), '假突破收回不应重复亮普通均线突破');

  // 3) 同时上穿 MA20 与 MA60 → 智能去重归并到 双均线突破(20/60)
  const dual = Array.from({ length: 70 }, (_, k) => {
    const c = k < 60 ? 105 : 98;
    return [k, c, c + 1, c - 1, c, 1000];
  });
  dual[69] = [69, 98, 108, 97.5, 107.5, 1000];
  const s3 = Q.signals(dual, '多');
  assert.ok(s3.includes('双均线突破(20/60)'), '同根穿两均线应归并双均线突破(20/60): ' + s3);
  assert.ok(!s3.some(x => x.startsWith('均线突破(')), '双均线突破应智能去重，不再重复亮单均线突破: ' + s3);
});

test('均线信号: 粘合后突破(20/60) 与 均线回踩(MA20)', () => {
  // 粘合后突破: 65 根极窄横盘使 MA20/MA60 完全粘合于 100，末根放量突破
  const cl = Array.from({ length: 66 }, (_, k) => [k, 100, 100.6, 99.4, 100 + (k % 2 ? 0.1 : -0.1), 1000]);
  cl[65] = [65, 100.1, 104.5, 99.9, 104.0, 2200];
  const sCl = Q.signals(cl, '多');
  assert.ok(sCl.includes('粘合后突破(20/60)'), '均线粘合突破应识别粘合后突破(20/60): ' + sCl);

  // 均线回踩: 价格运行在 MA20 上方，末根下探触及 MA20 后收盘企稳上方
  const pb = ramp(30, 100, 0.4); // 稳步上涨，MA20 在当前价下方约 4 点
  const last = pb[29];
  const ma20Approx = pb.slice(10, 30).reduce((a, x) => a + x[4], 0) / 20;
  pb[29] = [29, last[4] - 0.5, last[4] + 0.8, ma20Approx + 0.1, last[4] + 0.4, 1000];
  const sPb = Q.signals(pb, '多');
  assert.ok(sPb.includes('均线回踩(MA20)'), '触及 MA20 收盘站稳应识别均线回踩(MA20): ' + sPb);
});

test('裸K信号: Pinbar / 吞没 / 大阳线 / 大阴线', () => {
  const base = Array.from({ length: 30 }, (_, k) => [k, 100, 101, 99, 100, 1000]);
  // Pinbar (多: 长下影 ≥ 50%, 实体小)
  const pin = base.slice();
  pin[29] = [29, 100, 100.4, 96, 100.3, 1000];
  assert.ok(Q.signals(pin, '多').includes('Pinbar'));

  // 吞没 (多: 反包前阴线)
  const eng = base.slice();
  eng[28] = [28, 101, 101.2, 99.4, 99.5, 1000];
  eng[29] = [29, 99.4, 102.2, 99.2, 101.8, 1000];
  assert.ok(Q.signals(eng, '多').includes('吞没'));

  // 大阳线 / 大阴线 方向镜像
  const bull = base.slice();
  bull[29] = [29, 100, 106.5, 99.8, 106, 1000];
  assert.ok(Q.signals(bull, '多').includes('大阳线'));
  assert.ok(!Q.signals(bull, '空').includes('大阴线'));

  const bear = base.slice();
  bear[29] = [29, 100, 100.2, 93.5, 94, 1000];
  assert.ok(Q.signals(bear, '空').includes('大阴线'));
  assert.ok(!Q.signals(bear, '多').includes('大阳线'));
});

test('结构与动能信号: 收敛突破 / 区间反转 / 趋势线前高突破 / 背离 / 放量启动', () => {
  // 1) 区间反转（箱体下沿拒绝 / 上沿拒绝）
  const box = Array.from({ length: 24 }, (_, k) => {
    const c = k % 2 ? 102 : 98;
    return [k, c, 104, 96, c, 1000];
  });
  const revUp = box.slice();
  revUp[23] = [23, 97.5, 99.8, 95.8, 99.5, 1000];
  assert.ok(Q.signals(revUp, '多').includes('区间反转'));

  const revDn = box.slice();
  revDn[23] = [23, 102.5, 104.3, 100.2, 100.5, 1000];
  assert.ok(Q.signals(revDn, '空').includes('区间反转'));

  // 2) 收敛突破 + 趋势线/前高突破 + 放量启动
  const sq = Array.from({ length: 26 }, (_, k) => {
    const amp = k < 18 ? 3.0 : 0.8;
    return [k, 100, 100 + amp, 100 - amp, 100 + (k % 2 ? 0.2 : -0.2), 1000];
  });
  sq[25] = [25, 100.2, 104.2, 100.0, 104.0, 2500];
  const sSq = Q.signals(sq, '多');
  assert.ok(sSq.includes('收敛突破'), '波动收窄后向上破出应识别收敛突破: ' + sSq);
  assert.ok(sSq.includes('趋势线/前高突破'), '首破20日高点应识别趋势线/前高突破: ' + sSq);
  assert.ok(sSq.includes('放量启动'), '2.5x均量收阳应识别放量启动: ' + sSq);

  // 3) 外部 MACD 背离
  assert.ok(Q.signals(ramp(40), '多', { macdDivergence: true }).includes('背离'));

  // 4) 无量品种(如外汇 volume=0)不应误报放量启动
  const fx = sq.map(x => [x[0], x[1], x[2], x[3], x[4], 0]);
  assert.ok(!Q.signals(fx, '多').includes('放量启动'));
});

test('止损: 本根极值 / ATR / 波段, 且必须在不利方向', () => {
  const cs = ramp(40);
  const last = cs.at(-1);
  assert.equal(Q.stop(cs, '多', 'bar'), last[3]);
  assert.equal(Q.stop(cs, '空', 'bar'), last[2]);
  const a = Q.stop(cs, '多', 'atr');
  assert.ok(a < last[4]);
  const sw = Q.stop(cs, '多', 'swing');
  assert.ok(sw != null && sw < last[4]);
  const bad = [[0, 10, 10, 10, 10, 1]];
  assert.equal(Q.stop(bad, '多', 'bar'), null);
});

test('波段止损: 取最近一个左右各2根确认的低点', () => {
  const cs = [
    [0, 10, 11, 9, 10], [1, 10, 11, 8.5, 10], [2, 10, 11, 7, 10],
    [3, 10, 11, 8, 10], [4, 10, 11, 8.6, 10], [5, 10, 11, 9, 10.5],
  ];
  assert.equal(Q.stop(cs, '多', 'swing'), 7);
});

test('stops: 批量返回三档止损, 自定义开仓价同时作用于 ATR 与方向校验', () => {
  const cs = ramp(40);
  const last = cs.at(-1);
  const sDefault = Q.stops(cs, '多');
  assert.equal(sDefault.bar, last[3]);
  assert.equal(sDefault.swing, Q.stop(cs, '多', 'swing'));
  assert.equal(sDefault.atr, Q.stop(cs, '多', 'atr'));
  const limit = last[3] - 2;
  const sLimit = Q.stops(cs, '多', limit);
  assert.equal(sLimit.bar, null);
  assert.ok(sLimit.atr < limit && sLimit.atr < sDefault.atr);
});

test('止损亏损估算: 保证金×杠杆×价差', () => {
  assert.equal(Q.riskAt(100, 98, '多', 1000, 10), -200);
  assert.equal(Q.riskAt(100, 102, '空', 1000, 10), -200);
});

test('MarketShared 统一交易数学与快速下单 UI 引擎一致性校验', async () => {
  const { default: MS } = await import('../js/00-market-shared.js');
  // 1) 三档止损在对象 K 线与元组 K 线间完全一致
  const tuples = ramp(40);
  const objs = tuples.map(b => ({ time: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] }));
  const sTuple = MS.computeThreeTierStops(tuples, tuples.length - 1, '多', null, { round: false });
  const sObj = MS.computeThreeTierStops(objs, objs.length - 1, '多', null, { round: false });
  assert.deepEqual(sTuple, sObj);
  assert.deepEqual(sTuple, Q.stops(tuples, '多'));

  // 2) 持仓均价/名义/盈亏/保本/加仓预算/最大回撤单一来源
  const pos = {
    side: '多',
    stop: 98,
    entries: [{ capital: 1000, leverage: 10, price: 100 }, { capital: 500, leverage: 10, price: 103 }],
  };
  assert.equal(MS.posMarginOf(pos), 1000);
  assert.equal(MS.posNotionalOf(pos), 15000);
  const expectedAvg = 15000 / (10000 / 100 + 5000 / 103);
  assert.ok(Math.abs(MS.posAvgEntryOf(pos) - expectedAvg) < 1e-9);
  assert.ok(Math.abs(MS.posPnlAt(pos, MS.posAvgEntryOf(pos))) < 1e-9, 'long pyramid breakeven must have exact 0 PnL');
  const shortPyr = {
    side: '空',
    stop: 105000,
    entries: [{ capital: 5000, leverage: 10, price: 100000 }, { capital: 5000, leverage: 10, price: 60000 }],
  };
  assert.ok(Math.abs(MS.posAvgEntryOf(shortPyr) - 75000) < 1e-6, 'short pyramid harmonic mean must be 75000, not 80000');
  assert.ok(Math.abs(MS.posPnlAt(shortPyr, MS.posAvgEntryOf(shortPyr))) < 1e-6, 'short pyramid breakeven must have exact 0 PnL');
  assert.ok(Math.abs(MS.posPnlAt(pos, 105) - (500 + 500 * 10 * (2 / 103))) < 1e-6);
  assert.equal(MS.posBaseOnlyPnlAt(pos, 105), 500);
  const be = MS.posBeState(pos, 108);
  assert.equal(be.ok, true);
  assert.equal(be.protected, false);
  assert.equal(be.canBe, true);
  assert.ok(be.r > 1.5 && be.ready);
  const budget = MS.addBudgetOf(pos, 110);
  assert.equal(budget.used, 500);
  assert.ok(budget.avail > 800);
  assert.equal(MS.maxDrawdownPct([10000, 12000, 9000, 11000]), 25);

  // 3) 共享画线工具映射 & Quick Order UI 纯渲染/聚焦助手
  assert.equal(MS.DRAW_TOOL_KIND.trend, 'trend-line');
  assert.equal(MS.DRAW_TOOL_KIND.fib, 'fib-retracement');
  assert.equal(MS.DRAW_TOOL_KIND.poly, 'polyline');
  const bounds = MS.QO.computeStopFocusBounds(100, 95, [97, 94, 40]);
  assert.ok(bounds && bounds.min < 94 && bounds.max > 100);
  const stopHtml = MS.QO.renderStopBtns({ prefix: 'cdqo', stops: { bar: 99, swing: 97, atr: 95 }, stopMethod: 'bar', stopPicked: true, entry: 100, compact: true });
  assert.ok(stopHtml.includes('data-cdqo-stop="bar"') && stopHtml.includes('class="active"'));
  assert.ok(MS.QO.fmtRiskHtml(-250, 10000).includes('250U') && MS.QO.fmtMobRiskHtml(-12500, 100000).includes('12.5k'));
});

