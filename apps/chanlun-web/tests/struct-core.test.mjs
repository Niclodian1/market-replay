import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const StructCore = require('../js/25-struct-core.js');

function makeSyntheticTrendAndBox() {
  const bars = [];
  let t = 1700000000;
  let px = 100;
  // 0..59: 稳定上涨前置趋势（用于提供 ATR60 & MA20/60 上升背景）
  for (let i = 0; i < 60; i++) {
    const o = px;
    const c = px + (i % 3 === 2 ? -0.4 : 0.9);
    bars.push({
      time: t, open: o, high: Math.max(o, c) + 0.6, low: Math.min(o, c) - 0.6, close: c, volume: 120 + (i % 5) * 10,
    });
    px = c; t += 86400;
  }
  // 60..71: 12 根紧凑箱体/蓄势整理
  const base = px;
  const offs = [0.2, -0.3, 0.1, -0.2, 0.25, -0.15, 0.1, -0.1, 0.2, 0.0, 0.25, 0.3];
  for (let i = 0; i < 12; i++) {
    const o = bars[bars.length - 1].close;
    const c = base + offs[i];
    const hr = i < 6 ? 0.5 : 0.25; // 后半段波动收窄
    bars.push({
      time: t, open: o, high: Math.max(o, c) + hr, low: Math.min(o, c) - hr, close: c,
      volume: i < 6 ? 110 : 65, // 后半段缩量
    });
    t += 86400;
  }
  // 72..92: 箱体向上突破后连续走出完整 20 根强上升趋势（含突破根共 21 根）
  for (let i = 0; i < 21; i++) {
    const o = bars[bars.length - 1].close;
    const c = o + (i === 0 ? 3.2 : (i % 5 === 4 ? -0.2 : 1.1));
    bars.push({
      time: t, open: o, high: Math.max(o, c) + 0.3, low: Math.min(o, c) - 0.2, close: c, volume: i === 0 ? 280 : 160,
    });
    t += 86400;
  }
  return bars;
}

test('StructCore: 4类结构标注构造、自动分类、特征提取与严格前缀因果性', () => {
  const bars = makeSyntheticTrendAndBox();
  const ind = StructCore.computeIndicators(bars);

  // 1. 趋势线（上升支撑）
  const p1 = StructCore.snapAnchor(bars, 20, bars[20].low, 'auto_extreme');
  const p2 = StructCore.snapAnchor(bars, 50, bars[50].low, 'auto_extreme');
  assert.equal(p1.snap, 'low');
  const tl = StructCore.buildAnnotation({
    sym: 'btc', tf: '1D', type: 'trendline',
    anchors: { p1, p2 }, rawBars: bars,
  });
  assert.equal(tl.symbol, 'BTC');
  assert.equal(tl.subtype, 'up_support');
  assert.equal(tl.features.spanBars, 30);
  assert.ok(tl.features.slopeAtrPerBar > 0);
  assert.ok(tl.localBars.length > 0 && tl.localBars.at(-1)[0] === p2.time);

  // 严格因果：对 0..50 前缀提取的特征与完整 92 根提取的特征必须 100% 一致
  const tlPre = StructCore.buildAnnotation({
    sym: 'btc', tf: '1D', type: 'trendline',
    anchors: { p1, p2 }, rawBars: bars.slice(0, 51),
  });
  assert.deepEqual(tlPre.features, tl.features, '趋势线特征严禁泄露未来 K 线');

  // 2. 区间结构（蓄势 / 箱体 / 上涨中继）
  const zone = StructCore.buildAnnotation({
    sym: 'NVDA', tf: '1D', type: 'zone', subtype: 'buildup',
    anchors: { startTime: bars[60].time, endTime: bars[71].time }, rawBars: bars,
  });
  assert.equal(zone.subtype, 'buildup');
  assert.equal(zone.features.bars, 12);
  assert.ok(zone.features.trSecondHalfRatio < 1, '后半段波动收窄应 < 1');
  assert.ok(zone.features.volSecondHalfRatio < 1, '后半段缩量应 < 1');
  assert.equal(zone.outcome.breakoutDir, 1, '第 72 根应识别为向上突破');
  assert.equal(zone.outcome.fakeout, false);
  assert.equal(zone.outcome.moveClass, '连续上涨', '突破后持续上行应归类为连续上涨');
  assert.ok(zone.outcome.runMetrics.maxConsecUpBars >= 4);
  assert.ok(zone.outcome.horizons[10].dirRetPct > 5);

  const zonePre = StructCore.buildAnnotation({
    sym: 'NVDA', tf: '1D', type: 'zone', subtype: 'buildup',
    anchors: { startTime: bars[60].time, endTime: bars[71].time }, rawBars: bars.slice(0, 72),
  });
  assert.deepEqual(zonePre.features, zone.features, '区间特征严禁泄露未来 K 线');

  // 3. 三角形（上沿走平 + 下沿抬高 → 自动识别上升三角）
  const triBars = bars.map(b => ({ ...b }));
  const u0 = { time: triBars[60].time, price: triBars[60].high + 2.0, snap: 'high' };
  const u1 = { time: triBars[71].time, price: triBars[60].high + 2.0, snap: 'high' };
  const l0 = { time: triBars[60].time, price: triBars[60].low - 2.0, snap: 'low' };
  const l1 = { time: triBars[71].time, price: triBars[60].low - 0.3, snap: 'low' };
  const tri = StructCore.buildAnnotation({
    sym: 'AAPL', tf: '1D', type: 'triangle',
    anchors: { upper: [l0, l1], lower: [u0, u1] }, // 故意颠倒上下沿传入，验证自动归一
    rawBars: triBars,
  });
  assert.equal(tri.subtype, 'ascending');
  assert.equal(tri.features.converging, true);
  assert.ok(tri.features.compressionRatio < 1);
  assert.ok(tri.anchors.upper[0].price > tri.anchors.lower[0].price, '上下沿必须自动归一化');
  assert.ok(tri.features.barsToApex > 0);
  assert.equal(tri.outcome.breakoutDir, 1);

  // 4. 裸K（光头光脚阳线 / 光头光脚阴线 / 看涨 Pinbar / 看跌 Pinbar）
  const klBars = bars.slice(0, 75).map(b => ({ ...b }));
  // 构造典型光头光脚阳线 (index 64) + 后 2 根连续收涨
  klBars[64] = { ...klBars[64], open: 100, low: 99.9, close: 104.9, high: 105.0, volume: 300 };
  klBars[65] = { ...klBars[65], open: 104.9, low: 104.5, close: 107.2, high: 107.6, volume: 220 };
  klBars[66] = { ...klBars[66], open: 107.2, low: 107.0, close: 109.5, high: 110.0, volume: 210 };
  const maruBull = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'kline', anchors: { time: klBars[64].time }, rawBars: klBars,
  });
  assert.equal(maruBull.subtype, 'marubozu_bull');
  assert.equal(maruBull.outcome.kind, 'kline');
  assert.equal(maruBull.outcome.horizons[1].sameDir, true);
  assert.equal(maruBull.outcome.horizons[2].twoBarConsecSameDir, true);
  assert.equal(maruBull.outcome.horizons[1].brokeSignalExtreme, true);
  assert.ok(maruBull.outcome.consecSameDirBars >= 2);

  // 构造典型看涨 Pinbar（长下影线，向下扫过前低后收回）
  klBars[62] = { ...klBars[62], open: 102, high: 102.5, low: 96.0, close: 102.2, volume: 260 };
  const pinBull = StructCore.classifyKline(klBars, 62, ind);
  assert.equal(pinBull.subtype, 'pinbar_bull');

  // 构造典型光头光脚阴线与看跌 Pinbar
  klBars[61] = { ...klBars[61], open: 105, high: 105.1, low: 100.0, close: 100.1, volume: 250 };
  assert.equal(StructCore.classifyKline(klBars, 61, ind).subtype, 'marubozu_bear');
  klBars[60] = { ...klBars[60], open: 100, high: 106.5, low: 99.6, close: 99.8, volume: 250 };
  assert.equal(StructCore.classifyKline(klBars, 60, ind).subtype, 'pinbar_bear');
});

test('StructCore: 盲测模式绝对零泄露、复盘截断与假突破/歧义判定', () => {
  const bars = makeSyntheticTrendAndBox();

  // 1. 盲测模式：即使传入完整 bars，blind=true 绝不返回任何未来统计
  const blindZone = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'zone', subtype: 'box',
    anchors: { startTime: bars[60].time, endTime: bars[71].time },
    rawBars: bars,
    collectionMode: 'practice_blind',
    cutoffTime: bars[71].time,
    practiceSessionId: 'sess_101',
    blind: true,
  });
  assert.equal(blindZone.outcome.status, 'blind_pending');
  assert.equal(blindZone.outcome.revealed, false);
  assert.equal(blindZone.outcome.breakoutDir, undefined);

  // 揭示答案后调用 evaluateOutcome(blind=false) 即可无缝结算
  const revealedOutcome = StructCore.evaluateOutcome(bars, blindZone, { blind: false });
  assert.equal(revealedOutcome.breakoutDir, 1);
  assert.equal(revealedOutcome.moveClass, '连续上涨');

  // 2. 复盘截断：cutoffTime 在第 73 根时，仅统计 1 根突破后的局部结果，不泄露第 74~91 根，且未满 20 根不污染 20 根均收益
  const replayOutcome = StructCore.evaluateOutcome(bars, blindZone, { blind: false, cutoffTime: bars[73].time });
  assert.equal(replayOutcome.breakoutDir, 1);
  assert.equal(replayOutcome.observedBars, 1);
  assert.equal(replayOutcome.status, 'partial');
  assert.equal(replayOutcome.horizons[20].observed, 1);
  assert.equal(replayOutcome.horizons[20].resolved, false);
  const partialAgg = StructCore.aggregateStats([{ ...blindZone, outcome: replayOutcome }]);
  assert.equal(partialAgg.structure.avgRet20DirPct, null, '未满 20 根的复盘局部样本不得污染 20 根均收益');

  // 3. 假突破检测：第 72 根突破上沿后，第 73/74 根以合法 OHLC 跌回箱体内
  const fakeBars = bars.slice(0, 82).map(b => ({ ...b }));
  const c73 = fakeBars[60].close;
  fakeBars[73] = {
    ...fakeBars[73],
    open: fakeBars[72].close,
    close: c73,
    high: Math.max(fakeBars[72].close, c73) + 0.2,
    low: Math.min(fakeBars[72].close, c73) - 0.3,
  };
  const c74 = fakeBars[60].close - 0.6;
  fakeBars[74] = {
    ...fakeBars[74],
    open: c73,
    close: c74,
    high: Math.max(c73, c74) + 0.2,
    low: Math.min(c73, c74) - 0.3,
  };
  const fakeZone = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'zone', subtype: 'box',
    anchors: { startTime: fakeBars[60].time, endTime: fakeBars[71].time },
    rawBars: fakeBars,
  });
  assert.equal(fakeZone.outcome.breakoutDir, 1);
  assert.equal(fakeZone.outcome.fakeout, true);
  assert.equal(fakeZone.outcome.moveClass, '假突破回落');

  // 4. 裸K 同根 K 线同时触及止损与 1R 目标：严格标为 ambiguous，不虚报先达目标
  const ambBars = bars.slice(0, 70).map(b => ({ ...b }));
  ambBars[64] = { ...ambBars[64], open: 100, low: 98, close: 102, high: 102.2 }; // risk = 4 (102-98)
  ambBars[65] = { ...ambBars[65], open: 102, high: 107, low: 97.5, close: 101 }; // 同根既破 98 止损又摸 106 (1R)
  const ambRec = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'kline', subtype: 'marubozu_bull',
    anchors: { time: ambBars[64].time }, rawBars: ambBars,
  });
  assert.equal(ambRec.outcome.riskRace5.stopBar, 1);
  assert.equal(ambRec.outcome.riskRace5.hit1RBeforeStop, false);
  assert.equal(ambRec.outcome.riskRace5.ambiguous1R, true);
});

test('StructCore: 聚合统计、反例过滤、导入消毒（防原型污染/超上限）与 AI 研究包导出', () => {
  const bars = makeSyntheticTrendAndBox();
  const z1 = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'zone', subtype: 'box', quality: 'A',
    anchors: { startTime: bars[60].time, endTime: bars[71].time }, rawBars: bars,
  });
  const zNeg = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'zone', subtype: 'box', quality: 'neg', note: '反例：波动太乱',
    anchors: { startTime: bars[58].time, endTime: bars[69].time }, rawBars: bars,
  });
  const k1 = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'kline', subtype: 'marubozu_bull', quality: 'A',
    collectionMode: 'replay_causal', cutoffTime: bars[72].time,
    anchors: { time: bars[72].time }, rawBars: bars,
  });
  // 复盘结束后用完整历史结算 k1
  k1.outcome = StructCore.evaluateOutcome(bars, k1, { blind: false });

  const stats = StructCore.aggregateStats([z1, zNeg, k1], { excludeNeg: true });
  assert.equal(stats.totalAll, 3);
  assert.equal(stats.positiveTotal, 2);
  assert.equal(stats.negCount, 1);
  assert.equal(stats.structure.total, 1);
  assert.equal(stats.structure.sustainedUpRate, 100);
  assert.equal(stats.kline.total, 1);
  assert.equal(stats.bySubtype.length, 2);

  // 仅统计因果采集模式（排除 normal_hindsight）
  const causalOnly = StructCore.aggregateStats([z1, k1], { collectionMode: 'causal_only' });
  assert.equal(causalOnly.positiveTotal, 1);
  assert.equal(causalOnly.kline.total, 1);
  assert.equal(causalOnly.structure.total, 0);

  // 导入消毒与原型污染防御
  const dirtyStore = StructCore.sanitizeStoreMap({
    records: [
      z1,
      { id: '__proto__', symbol: 'BTC', type: 'kline', startTime: 1, endTime: 1, anchors: { time: 1, open: 1, high: 2, low: 1, close: 1.5 } },
      { id: 'bad_type', symbol: 'BTC', type: 'evil', startTime: 1, endTime: 2, anchors: {} },
      { id: 'bad_order', symbol: 'BTC', type: 'zone', startTime: 200, endTime: 100, anchors: { startTime: 200, endTime: 100, hBox: 10, lBox: 5 } },
    ],
  });
  assert.equal(Object.getPrototypeOf(dirtyStore), null);
  assert.equal(Object.keys(dirtyStore).length, 1);
  assert.ok(dirtyStore[z1.id]);

  // AI 研究导出包结构完整性
  const exp = StructCore.buildAiResearchExport([z1, zNeg, k1], { activeSym: 'BTC' });
  assert.equal(exp.schemaVersion, StructCore.SCHEMA_VERSION);
  assert.ok(exp.guideForAi && exp.summary && exp.records.length === 3);
});

test('StructCore: GPT-6.2sol 审查整改回归（XSS消毒/锚点派生/完备窗口/跳空风控/三角形几何校验）', () => {
  const bars = makeSyntheticTrendAndBox();

  // 1. P1-1 & P1-7: 导入 XSS 注入字符串被剔除；startTime/endTime 严格由锚点派生；Infinity 与未来 localBars 被拒
  const hostile = StructCore.sanitizeAnnotation({
    id: 'xss_1', symbol: 'BTC', tf: '1D', type: 'kline', subtype: 'marubozu_bull',
    startTime: 100, endTime: 100, // 伪造提前的 endTime
    anchors: { time: bars[64].time, open: 100, high: 105, low: 98, close: 104 },
    features: { bodyAtr14: '<img src=x onerror=alert(1)>', volRatio20: 1.8, sweepPrev5Low: true },
    localBars: [[bars[64].time, 100, 105, 98, 104, 10], [bars[65].time, 104, 108, 103, 107, 12]],
    outcome: {
      status: 'resolved', kind: 'kline', moveClass: '<script>evil()</script>',
      consecSameDirBars: '<b>99</b>',
      horizons: { 1: { observed: 1, resolved: true, dirRetPct: 1.5, mfePct: '<svg onload=1>', maePct: 0.2 } },
    },
  });
  assert.ok(hostile);
  assert.equal(hostile.startTime, bars[64].time, 'startTime 必须严格由锚点派生');
  assert.equal(hostile.endTime, bars[64].time, 'endTime 必须严格由锚点派生');
  assert.equal(hostile.localBars.length, 1, '超过 endTime 的 localBars 必须剔除');
  assert.equal(hostile.features.bodyAtr14, undefined, '非数值字符串不得进入 features');
  assert.equal(hostile.features.volRatio20, 1.8);
  assert.equal(hostile.outcome.moveClass, '待观察', '非法 moveClass 必须回退白名单');
  assert.equal(hostile.outcome.horizons[1].mfePct, null, '非法 mfePct 必须消毒为 null');

  // Infinity OHLC 必须直接拒绝
  assert.equal(StructCore.sanitizeAnnotation({
    id: 'inf_1', symbol: 'BTC', tf: '1D', type: 'kline', subtype: 'marubozu_bull',
    anchors: { time: bars[64].time, open: 100, high: Infinity, low: 98, close: 104 },
  }), null);

  // 2. P1-5 & P1-6: 10 根未突破不得冻结为 fullySettled；最新一根刚突破计入突破分母但不计入未完结假突破分母
  const flatExtend = bars.slice(0, 72).map(b => ({ ...b }));
  const baseC = flatExtend[71].close;
  for (let i = 0; i < 16; i++) {
    const t = flatExtend[flatExtend.length - 1].time + 86400;
    const isBrk = i === 13; // +14 根才突破
    const o = flatExtend[flatExtend.length - 1].close;
    const c = isBrk ? baseC + 4 : baseC + (i % 2 ? 0.1 : -0.1);
    flatExtend.push({ time: t, open: o, high: Math.max(o, c) + 0.2, low: Math.min(o, c) - 0.2, close: c, volume: 100 });
  }
  const z10 = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'zone', subtype: 'box',
    anchors: { startTime: flatExtend[60].time, endTime: flatExtend[71].time },
    rawBars: flatExtend.slice(0, 82), // 仅 10 根后续（未突破）
  });
  assert.equal(z10.outcome.fullySettled, false, '10 根未突破不得冻结 fullySettled');
  assert.equal(z10.outcome.status, 'partial');
  const z14 = StructCore.evaluateOutcome(flatExtend.slice(0, 86), z10, { blind: false }); // 第 14 根刚突破（最后 1 根）
  assert.equal(z14.breakoutDir, 1);
  assert.equal(z14.breakoutWindowComplete, true);
  assert.equal(z14.fakeoutResolved, false);
  assert.equal(z14.trendWindowComplete, false);
  const aggAtBreak = StructCore.aggregateStats([{ ...z10, outcome: z14 }]);
  assert.equal(aggAtBreak.structure.breakoutEligibleCount, 1, '最新一根刚突破应计入突破检出分母');
  assert.equal(aggAtBreak.structure.upCount, 1);
  assert.equal(aggAtBreak.structure.fakeoutEligibleCount, 0, '3根假突破窗口未闭合不得进入假突破分母');
  assert.equal(aggAtBreak.structure.trendEligibleCount, 0, '未满20根不得进入连续趋势分母');

  // 3. P2-1: 裸K 预设方向优先 + 跳空高开先达 1R/2R 再回落不误判歧义 + 零风险 K 线不进入 1R 分母
  const presetDirRec = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'kline', subtype: 'pinbar_bear',
    anchors: { time: bars[72].time }, // 第 72 根是阳线，但用户显式选了看跌 Pinbar
    rawBars: bars,
  });
  assert.equal(presetDirRec.expectedDir, -1, '显式预设看跌子类型应优先决定预期方向');

  const gapBars = bars.slice(0, 72).map(b => ({ ...b }));
  gapBars[64] = { ...gapBars[64], open: 9.5, low: 9, high: 10.1, close: 10 }; // risk = 1
  gapBars[65] = { ...gapBars[65], open: 12, high: 12.2, low: 8.5, close: 9.2 }; // 开盘即 12 (+2R)，随后跌破 9 止损
  const gapRec = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'kline', subtype: 'marubozu_bull',
    anchors: { time: gapBars[64].time }, rawBars: gapBars,
  });
  assert.equal(gapRec.outcome.riskRace5.hit1RBeforeStop, true, '开盘跳空已达 1R 不应判歧义');
  assert.equal(gapRec.outcome.riskRace5.hit2RBeforeStop, true, '开盘跳空已达 2R 不应判歧义');
  assert.equal(gapRec.outcome.riskRace5.ambiguous1R, false);
  assert.equal(gapRec.outcome.riskRace5.ambiguous2R, false);

  const zeroRiskBars = bars.slice(0, 72).map(b => ({ ...b }));
  zeroRiskBars[64] = { ...zeroRiskBars[64], open: 100, high: 105, low: 100, close: 100 }; // close===low => risk=0
  const zeroRiskRec = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'kline', subtype: 'pinbar_bull',
    anchors: { time: zeroRiskBars[64].time }, rawBars: zeroRiskBars,
  });
  assert.equal(zeroRiskRec.outcome.riskRace5.eligible, false);
  const zeroAgg = StructCore.aggregateStats([zeroRiskRec]);
  assert.equal(zeroAgg.kline.raceEligibleCount, 0);
  assert.equal(zeroAgg.kline.hit1RRate, null, '零风险 K 线不得作为失败样本计入 1R 胜率');

  // 4. P2-2: 三角形拒绝已交叉几何；扩张形态归类为 expanding 而非 symmetrical
  const crossed = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'triangle',
    anchors: {
      upper: [{ time: bars[50].time, price: 140, snap: 'free' }, { time: bars[65].time, price: 110, snap: 'free' }],
      lower: [{ time: bars[50].time, price: 120, snap: 'free' }, { time: bars[65].time, price: 125, snap: 'free' }],
    },
    rawBars: bars,
  });
  assert.equal(crossed, null, '区间内已交叉的三角形必须被拒绝');

  const expanding = StructCore.buildAnnotation({
    sym: 'BTC', tf: '1D', type: 'triangle',
    anchors: {
      upper: [{ time: bars[50].time, price: 125, snap: 'free' }, { time: bars[65].time, price: 145, snap: 'free' }],
      lower: [{ time: bars[50].time, price: 120, snap: 'free' }, { time: bars[65].time, price: 110, snap: 'free' }],
    },
    rawBars: bars,
  });
  assert.ok(expanding);
  assert.equal(expanding.subtype, 'expanding', '扩张边线应归类为 expanding 而非 symmetrical');
  assert.equal(expanding.features.barsToApex, null, '扩张形态无前向交点');
});

test('StructCore: 多市场真实数据（CWD 无关、BTC/AAPL/NVDA/PEPE 1D & 1W）特征与效果统计无异常', t => {
  const kbinCtx = { window: {}, TextDecoder, DataView, ArrayBuffer, Uint8Array, Uint16Array, Int16Array, Int32Array, Float32Array, Float64Array };
  vm.runInNewContext(fs.readFileSync(new URL('../js/02-kbin-store.js', import.meta.url), 'utf8'), kbinCtx);
  const KbinCodec = kbinCtx.window.KbinCodec;
  const toLv = d => {
    const candles = new Array(d.n);
    for (let i = 0; i < d.n; i++) candles[i] = [d.times[i], d.open[i], d.high[i], d.low[i], d.close[i]];
    return { candles, volume: Array.from(d.volume) };
  };
  const load = (sym, rel) => {
    const binUrl = new URL(`../data-bin/${sym.toLowerCase()}.kbin`, import.meta.url);
    if (fs.existsSync(binUrl)) {
      const b = fs.readFileSync(binUrl);
      const d1 = KbinCodec.decodeKbin(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
      const w1 = KbinCodec.resample1DTo1W(d1);
      return { levels: { '1D': toLv(d1), '1W': toLv(w1) } };
    }
    const u = new URL(rel, import.meta.url);
    if (!fs.existsSync(u)) return null;
    const ctx = { window: {} };
    vm.runInNewContext(fs.readFileSync(u, 'utf8'), ctx);
    return ctx.DATA || ctx.window.DATA || Object.values(ctx.window).find(v => v && v.levels);
  };
  let ran = 0;
  for (const [sym, rel] of [
    ['BTC', '../data-view/data.js'],
    ['AAPL', '../data-view/data_aapl.js'],
    ['NVDA', '../data-view/data_nvda.js'],
    ['PEPE', '../data-view/data_pepe.js'],
  ]) {
    const d = load(sym, rel);
    if (!d) continue;
    ran++;
    const lv = d.levels['1D'];
    const rawBars = lv.candles;
    const rawVols = lv.volume;
    const bars = StructCore.sanitizeBars(rawBars, rawVols);
    assert.ok(bars.length > 100);
    const mid = Math.floor(bars.length * 0.65);

    const z = StructCore.buildAnnotation({
      sym, tf: '1D', type: 'zone', subtype: 'box',
      anchors: { startTime: bars[mid].time, endTime: bars[mid + 12].time },
      rawBars, rawVols,
    });
    assert.ok(z && Number.isFinite(z.features.boxPct) && z.outcome && z.outcome.observedBars > 0, `${sym} zone 失败`);

    const k = StructCore.buildAnnotation({
      sym, tf: '1D', type: 'kline',
      anchors: { time: bars[mid + 15].time },
      rawBars, rawVols,
    });
    assert.ok(k && Number.isFinite(k.features.bodyToRange) && k.outcome.horizons[1], `${sym} kline 失败`);

    // 若包含 1W 周线数据，验证周线结构标注与统计同样成立
    if (d.levels['1W']?.candles?.length > 80) {
      const wBars = StructCore.sanitizeBars(d.levels['1W'].candles, d.levels['1W'].volume);
      const wi = Math.floor(wBars.length * 0.6);
      const wz = StructCore.buildAnnotation({
        sym, tf: '1W', type: 'zone', subtype: 'uptrend_relay',
        anchors: { startTime: wBars[wi].time, endTime: wBars[wi + 8].time },
        rawBars: d.levels['1W'].candles, rawVols: d.levels['1W'].volume,
      });
      assert.ok(wz && wz.tf === '1W' && wz.outcome.observedBars > 0, `${sym} 1W zone 失败`);
    }
  }
  if (!ran) t.skip('未构建 data-bin/ 或 data-view/ 夹具，跳过真实行情测试');
});
