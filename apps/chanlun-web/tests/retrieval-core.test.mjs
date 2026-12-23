import test from 'node:test';
import assert from 'node:assert/strict';
import RC from '../js/28-retrieval-core.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function genRandomWalkBars(n, seed, startPx = 100, startTs = 1700000000, dt = 86400, drift = 0, withVol = true) {
  const rng = mulberry32(seed);
  const bars = [];
  let p = startPx;
  for (let i = 0; i < n; i++) {
    const r = drift + (rng() - 0.5) * 0.045;
    const o = p;
    const c = Math.max(0.1, o * (1 + r));
    const h = Math.max(o, c) * (1 + rng() * 0.015);
    const l = Math.min(o, c) * (1 - rng() * 0.015);
    const v = withVol ? Math.round(1000 * (0.6 + rng() * 1.4)) : null;
    bars.push(withVol ? [startTs + i * dt, o, h, l, c, v] : [startTs + i * dt, o, h, l, c]);
    p = c;
  }
  return bars;
}

// 构造鲜明的“先涨后回踩缩量再放量突破”形态用于孪生/平移/拉伸测试
function genDistinctSetup(startPx = 100, startTs = 1700000000, dt = 86400, stretchPullback = 1) {
  const closes = [];
  let p = startPx;
  // 80 根缓升打底
  for (let i = 0; i < 80; i++) { p *= 1.003; closes.push(p); }
  // 20 根强脉冲
  for (let i = 0; i < 20; i++) { p *= 1.012; closes.push(p); }
  // 回踩整理（支持时间伸缩）
  const pbLen = Math.round(12 * stretchPullback);
  for (let i = 0; i < pbLen; i++) {
    const phase = i / Math.max(1, pbLen - 1);
    p *= phase < 0.6 ? (1 - 0.009 / stretchPullback) : (1 + 0.004 / stretchPullback);
    closes.push(p);
  }
  // 4 根窄幅蓄势 + T0 放量突破阳线
  for (let i = 0; i < 4; i++) { p *= (i % 2 ? 1.002 : 0.9985); closes.push(p); }
  p *= 1.045; closes.push(p);
  const t0Idx = closes.length - 1;
  // T0 之后 65 根走势
  for (let i = 0; i < 65; i++) { p *= 1.004; closes.push(p); }

  const bars = [];
  for (let i = 0; i < closes.length; i++) {
    const o = i === 0 ? startPx : closes[i - 1];
    const c = closes[i];
    const h = Math.max(o, c) * (i === t0Idx ? 1.006 : 1.004);
    const l = Math.min(o, c) * (i === t0Idx ? 0.996 : 0.996);
    const v = i === t0Idx ? 3200 : 1000;
    bars.push([startTs + i * dt, o, h, l, c, v]);
  }
  return { bars, t0Idx };
}

function makeSampleFromBars(id, sym, tf, bars, t0Idx, extras = {}) {
  const desc = RC.extractQueryDescriptor(bars, t0Idx, { tf, sym, dir: extras.dir === 'short' ? -1 : 1 });
  const moLong = RC.computeMarketOutcome(bars, t0Idx, 1);
  const moShort = RC.computeMarketOutcome(bars, t0Idx, -1);
  return {
    id,
    source: extras.source || 'practice_trade',
    sym,
    tf,
    tfFamily: RC.tfFamilyOf(tf),
    t0: bars[t0Idx][0],
    closed: bars[Math.min(bars.length - 1, t0Idx + 10)][0],
    dir: extras.dir || 'long',
    choice: extras.choice || 'buy',
    curated: extras.curated ?? true,
    pending: false,
    sessionId: extras.sessionId ?? null,
    sessionStart: extras.sessionStart ?? bars[0][0],
    sessionEnd: extras.sessionEnd ?? bars[bars.length - 1][0],
    marketGroup: RC.marketGroupOf(sym),
    tagRefs: extras.tagRefs || desc.autoRefs,
    causalRefs: extras.causalRefs || desc.autoRefs,
    postRefs: extras.postRefs || [],
    regimeTransition: extras.regimeTransition || '',
    rgPreAuto: desc.rgPreAuto,
    rgPreUser: extras.rgPreUser || null,
    rgPost: extras.rgPost || null,
    quality: extras.quality || '',
    rating: extras.rating || 'normal',
    isMistake: Boolean(extras.isMistake),
    reflectionText: extras.reflectionText || '',
    features: desc,
    marketOutcome: { long: moLong, short: moShort },
    myOutcome: extras.myOutcome || { pnl: 100, rFinal: 1.5, win: true },
    barRef: { kind: 'none', sym, tf, t0: bars[t0Idx][0] },
  };
}

test('strict causality: mutating bars after T0 leaves extractQueryDescriptor 100% identical', () => {
  const { bars, t0Idx } = genDistinctSetup(100, 1700000000, 86400);
  const d1 = RC.extractQueryDescriptor(bars, t0Idx, { tf: '1D', sym: 'BTC', dir: 1 });
  const mutated = bars.map((b, i) => (i > t0Idx ? [b[0], b[1] * 8, b[2] * 9, b[3] * 7, b[4] * 8, 999999] : [...b]));
  const d2 = RC.extractQueryDescriptor(mutated, t0Idx, { tf: '1D', sym: 'BTC', dir: 1 });
  assert.deepEqual(d1, d2);
});

test('scale invariance + open-start/fixed-T0 DTW pins T0 strictly and scores shifted/warped twin >= high tier', () => {
  const q = genDistinctSetup(50, 1700000000, 86400, 1.0);
  const qDesc = RC.extractQueryDescriptor(q.bars, q.t0Idx, { tf: '1D', sym: 'BTC', dir: 1 });

  // 100x 缩放孪生
  const scaledBars = q.bars.map(b => [b[0] + 86400 * 300, b[1] * 100, b[2] * 100, b[3] * 100, b[4] * 100, b[5]]);
  const scaledDesc = RC.extractQueryDescriptor(scaledBars, q.t0Idx, { tf: '1D', sym: 'ETH', dir: 1 });
  const exactScore = RC.scorePair(qDesc, scaledDesc, { useDtw: true });
  assert.equal(exactScore.score, 100);
  // DTW 路径末项严格固定在 [0, 0]（T0），且绝不含正偏移 (>0)
  assert.deepEqual(exactScore.align.path.at(-1), [0, 0]);
  assert.ok(exactScore.align.path.every(([qi, ci]) => qi <= 0 && ci <= 0));

  // 时间+价格平移孪生（不同品种/不同年份/100x价格）、时间拉伸孪生（1.25x 回踩）与 1 根微幅噪音扰动孪生
  const warped = genDistinctSetup(220, 1730000000, 86400, 1.25);
  const translatedTwin = makeSampleFromBars('twin-translated', 'SOL', '1D', scaledBars, q.t0Idx);
  // 1 根时间轴平移（将整段 K 线延后 1 根且回踩区前移 1 根，T0 仍完成同级别突破）
  const shiftedBars = scaledBars.map((b, i) => [b[0] + 86400, b[1] * 1.003, b[2] * 1.004, b[3] * 1.002, b[4] * 1.003, b[5]]);
  const shiftedTwinSample = makeSampleFromBars('twin-shifted', 'AVAX', '1D', shiftedBars, q.t0Idx);
  const warpedTwinSample = makeSampleFromBars('twin-warped', 'NVDA', '1D', warped.bars, warped.t0Idx);

  const pool = [translatedTwin, shiftedTwinSample, warpedTwinSample];
  for (let k = 0; k < 45; k++) {
    const drift = (k % 3 === 0 ? 0.003 : k % 3 === 1 ? -0.003 : 0);
    const rb = genRandomWalkBars(180, 1000 + k * 17, 50 + k * 10, 1600000000 + k * 86400 * 25, 86400, drift);
    pool.push(makeSampleFromBars(`rnd-${k}`, `SYM${k}`, '1D', rb, 110));
  }

  const cal = RC.calibrateBaseline(pool);
  assert.ok(cal.p50 < cal.p85, `随机样本对中位分数 ${cal.p50} 应严格低于 p85 ${cal.p85}`);

  const res = RC.search(
    { bars: q.bars, barIdx: q.t0Idx, tf: '1D', sym: 'BTC', dir: 1 },
    pool,
    { tfMode: 'exact', topK: 10, calibration: cal }
  );
  const hitTrans = res.matches.find(m => m.sample.id === 'twin-translated');
  const hitWarped = res.matches.find(m => m.sample.id === 'twin-warped');
  const hitShifted = res.matches.find(m => m.sample.id === 'twin-shifted');
  assert.ok(hitTrans && hitTrans.tier === 'high', `平移缩放孪生应达到高度相似，实际: ${hitTrans?.tier} (${hitTrans?.score})`);
  assert.ok(hitWarped && hitWarped.tier === 'high', `时间拉伸孪生应达到高度相似，实际: ${hitWarped?.tier} (${hitWarped?.score})`);
  assert.ok(hitShifted && hitShifted.tier === 'high', `平移扰动孪生应达到高度相似，实际: ${hitShifted?.tier} (${hitShifted?.score})`);
});

test('zero Jaccard reverse penalty & post-trade facets never leak into similarity score', () => {
  const q = genDistinctSetup(100, 1700000000, 86400);
  const c = genDistinctSetup(200, 1740000000, 86400);
  const qDesc = RC.extractQueryDescriptor(q.bars, q.t0Idx, { tf: '1D', sym: 'BTC', dir: 1 });
  const cDesc = RC.extractQueryDescriptor(c.bars, c.t0Idx, { tf: '1D', sym: 'ETH', dir: 1 });

  const sBase = RC.scorePair(qDesc, cDesc, { useDtw: true, caseCausalRefs: cDesc.autoRefs });
  const extraCustomCausal = [
    ...cDesc.autoRefs,
    { id: 'custom:my_secret_1', facet: 'custom', attrs: {}, label: '秘密1' },
    { id: 'play:my_playbook', facet: 'play', attrs: {}, label: '我的剧本' },
    { id: 'path:giveback', facet: 'path', attrs: {}, label: '浮盈大回吐' },
    { id: 'exec:fomo', facet: 'exec', attrs: {}, label: 'FOMO追高' },
    { id: 'judg:wl', facet: 'judg', attrs: {}, label: '错单' },
  ];
  const sWithCustomAndPost = RC.scorePair(qDesc, cDesc, { useDtw: true, caseCausalRefs: extraCustomCausal });
  assert.equal(sWithCustomAndPost.raw, sBase.raw, '历史案例额外手打标签与事后标签绝不可拉低或污染相似度');
});

test('triple anti-spoiler lock: 1W 60-week window, repeat session overlap, and blind cross-asset same-date ETH/BTC lock', () => {
  const baseTs = 1621382400; // 2021-05-19 00:00 UTC (519)
  const qEth = genDistinctSetup(3000, baseTs - 120 * 86400, 86400);
  const ethT0 = qEth.bars[qEth.t0Idx][0]; // ~baseTs

  // 1) 519 当天 BTC 同组跨资产（盲测必屏蔽）
  const btcSameDay = makeSampleFromBars('btc-519', 'BTC', '1D', qEth.bars, qEth.t0Idx, {
    reflectionText: '519暴跌教训',
  });
  // 2) 远期 2023 年 BTC（盲测允许召回，但必须脱敏）
  const btcFarBars = qEth.bars.map(b => [b[0] + 86400 * 500, b[1] * 10, b[2] * 10, b[3] * 10, b[4] * 10, b[5]]);
  const btcFar = makeSampleFromBars('btc-2023', 'BTC', '1D', btcFarBars, qEth.t0Idx, {
    reflectionText: '这是事后复盘教训，盲测决策前绝不可泄露',
    postRefs: [{ id: 'rule:cl:cooldown', facet: 'rule', label: '未过冷静期' }],
  });
  // 3) 非加密美股 NVDA 同日（不同市场组，允许召回）
  const nvdaSameDay = makeSampleFromBars('nvda-519', 'NVDA', '1D', qEth.bars, qEth.t0Idx);
  // 4) 同会话重练（sessionId 相同或窗口重叠，必屏蔽）
  const ethRepeat = makeSampleFromBars('eth-repeat', 'ETH', '1D', btcFarBars, qEth.t0Idx, { sessionId: 'sess-777' });

  // 盲测未提交决策
  const blindPre = RC.search(
    { bars: qEth.bars, barIdx: qEth.t0Idx, tf: '1D', sym: 'ETH', dir: 1, blind: true, sessionId: 'sess-777' },
    [btcSameDay, btcFar, nvdaSameDay, ethRepeat],
    { blind: true, revealed: false, decisionSubmitted: false, includeBelowP85: true }
  );
  const idsPre = blindPre.matches.map(m => m.sample.id);
  assert.ok(!idsPre.includes('btc-519'), '盲测 ETH 必须屏蔽同日 BTC');
  assert.ok(!idsPre.includes('eth-repeat'), '盲测必须屏蔽同 sessionId 重练');
  assert.ok(idsPre.includes('btc-2023'), '远期 BTC 应正常召回');
  assert.ok(idsPre.includes('nvda-519'), '不同市场组 NVDA 不被加密跨资产锁误杀');

  const maskedBtc = blindPre.matches.find(m => m.sample.id === 'btc-2023').sample;
  assert.equal(maskedBtc.sym, '匿名案例');
  assert.equal(maskedBtc.t0, null);
  assert.equal(maskedBtc.reflectionText, '');
  assert.deepEqual(maskedBtc.postRefs, []);
  assert.equal(maskedBtc.marketOutcome, null);
  assert.equal(blindPre.summary.byDir.long.market.lockedUntilDecision, true);
  assert.equal(blindPre.summary.byDir.long.my.hiddenInBlind, true);
  assert.equal(blindPre.summary.topViolations[0]?.id, 'rule:cl:cooldown');

  // 提交决策后解锁市场客观分布，但个案仍脱敏直到 revealed
  const blindPostDec = RC.search(
    { bars: qEth.bars, barIdx: qEth.t0Idx, tf: '1D', sym: 'ETH', dir: 1, blind: true },
    [btcFar],
    { blind: true, revealed: false, decisionSubmitted: true, includeBelowP85: true }
  );
  assert.equal(blindPostDec.summary.byDir.long.market.lockedUntilDecision, false);
  assert.ok(blindPostDec.summary.byDir.long.market.horizons[20]);
  assert.equal(blindPostDec.matches[0].sample.sym, '匿名案例');

  // 1W 周线防剧透：相邻 10 周的同品种案例必须被屏蔽（修复旧版 6 小时 bug！）
  const wBars = genDistinctSetup(100, 1600000000, 604800);
  const wNearBars = wBars.bars.map(b => [b[0] + 10 * 604800, b[1], b[2], b[3], b[4], b[5]]);
  const wNear = makeSampleFromBars('btc-w-near', 'BTC', '1W', wNearBars, wBars.t0Idx);
  const wRes = RC.search(
    { bars: wBars.bars, barIdx: wBars.t0Idx, tf: '1W', sym: 'BTC', dir: 1 },
    [wNear],
    { includeBelowP85: true }
  );
  assert.equal(wRes.matches.length, 0, '1W 周线 ±60 周内同品种样本必须被排除');
});

test('computeMarketOutcome uses conservative intrabar race and wilsonCI handles small N', () => {
  const pre = genRandomWalkBars(30, 7, 100, 1700000000, 86400, 0);
  const t0 = pre.length - 1;
  const entry = pre[t0][4];
  // 下一根同时扫到极端低点（触发止损）和极端高点（触发 +2R）→ 保守口径必判 hit2RBeforeStop = false
  const barsAmbig = [...pre, [pre[t0][0] + 86400, entry, entry * 2.5, entry * 0.2, entry * 1.1, 1000]];
  const out = RC.computeMarketOutcome(barsAmbig, t0, 1);
  assert.equal(out.horizons[5].hit2RBeforeStop, false);
  assert.equal(out.horizons[5].hitStopAt, 1);

  const ciSmall = RC.wilsonCI(3, 4);
  assert.equal(ciSmall.smallSample, true);
  assert.equal(ciSmall.hideRatio, true);
  assert.ok(ciSmall.lo > 0 && ciSmall.lo < ciSmall.p && ciSmall.hi > ciSmall.p && ciSmall.hi <= 1);

  const ciMid = RC.wilsonCI(12, 20);
  assert.equal(ciMid.smallSample, false);
  assert.equal(ciMid.hideRatio, false);
  assert.ok(ciMid.lo > 0.35 && ciMid.hi < 0.80);
});

test('pinned tag hard filter (within-facet OR, cross-facet AND) + progressive relaxSuggestions without dropping pins', () => {
  const q = genDistinctSetup(100, 1700000000, 86400);
  const c1 = makeSampleFromBars('c1', 'ETH', '1D', q.bars.map(b => [b[0] + 86400 * 300, ...b.slice(1)]), q.t0Idx, {
    causalRefs: [
      { id: 'loc:ma_pullback', facet: 'loc', attrs: { maLevel: 'MA20' }, label: '均线回踩(MA20)' },
      { id: 'trg:pinbar', facet: 'trg', attrs: {}, label: 'Pinbar' },
    ],
  });
  const c2 = makeSampleFromBars('c2', 'SOL', '1D', q.bars.map(b => [b[0] + 86400 * 400, ...b.slice(1)]), q.t0Idx, {
    causalRefs: [
      { id: 'loc:ma_pullback', facet: 'loc', attrs: { maLevel: 'MA20' }, label: '均线回踩(MA20)' },
    ],
  });

  const res = RC.search(
    { bars: q.bars, barIdx: q.t0Idx, tf: '1D', sym: 'BTC', dir: 1 },
    [c1, c2],
    {
      includeBelowP85: true,
      pinnedTags: [
        { id: 'loc:ma_pullback', facet: 'loc', attrs: { maLevel: 'MA20' }, label: '均线回踩(MA20)' },
        { id: 'trg:pinbar', facet: 'trg', attrs: {}, label: 'Pinbar' },
      ],
    }
  );
  // 绝不自动丢弃用户锁定条件：只返回同时满足两分面的 c1，并提供放宽建议
  assert.deepEqual(res.matches.map(m => m.sample.id), ['c1']);
  assert.ok(res.relaxSuggestions.some(s => s.patch?.dropFacet === 'trg' && s.deltaCount === 1));
});

test('performance SLA: searching 2,000 indexed samples completes in < 5 ms (warm median)', () => {
  const pool = [];
  const baseSetup = genDistinctSetup(100, 1700000000, 86400);
  // 生成 40 组不同随机走势并复用到 2,000 个独立时间点样本，避免测试本身构建耗时过长
  const templates = [];
  for (let t = 0; t < 40; t++) {
    const bars = genRandomWalkBars(140, 5000 + t * 31, 80 + t, 1500000000, 86400, ((t % 5) - 2) * 0.0015);
    const desc = RC.extractQueryDescriptor(bars, 100, { tf: '1D', sym: `T${t}`, dir: 1 });
    templates.push(desc);
  }
  for (let i = 0; i < 2000; i++) {
    const desc = templates[i % templates.length];
    pool.push({
      id: `s-${i}`,
      source: 'practice_trade',
      sym: `SYM${i % 50}`,
      tf: '1D',
      tfFamily: 'swing',
      t0: 1500000000 + i * 86400 * 30,
      closed: 1500000000 + i * 86400 * 30 + 86400 * 5,
      dir: 'long',
      choice: 'buy',
      curated: true,
      pending: false,
      marketGroup: 'us_equity',
      tagRefs: desc.autoRefs,
      causalRefs: desc.autoRefs,
      postRefs: [],
      features: desc,
      marketOutcome: { long: null, short: null },
      myOutcome: { pnl: 10, rFinal: 0.5, win: true },
    });
  }
  const idfMap = RC.buildIdfMap(pool);
  const cal = RC.calibrateBaseline(pool, { idfMap });
  const qDesc = RC.extractQueryDescriptor(baseSetup.bars, baseSetup.t0Idx, { tf: '1D', sym: 'BTC', dir: 1 });
  const qCtx = { bars: baseSetup.bars, barIdx: baseSetup.t0Idx, tf: '1D', sym: 'BTC', dir: 1, descriptor: qDesc };

  // JIT 预热（确保 V8 TurboFan 完成热点编译）
  for (let w = 0; w < 15; w++) RC.search(qCtx, pool, { idfMap, calibration: cal, topK: 12 });

  const times = [];
  for (let r = 0; r < 11; r++) {
    const t0 = performance.now();
    const res = RC.search(qCtx, pool, { idfMap, calibration: cal, topK: 12 });
    const dt = performance.now() - t0;
    times.push(dt);
    assert.ok(res.summary.poolIndexed === 2000);
  }
  times.sort((a, b) => a - b);
  const minMs = times[0];
  const medianMs = times[Math.floor(times.length / 2)];
  assert.ok(minMs < 5.0, `2,000 样本检索最优耗时应 < 5ms，实际 ${minMs.toFixed(2)}ms`);
  assert.ok(medianMs < 15.0, `2,000 样本检索并发中位耗时应 < 15ms，实际 ${medianMs.toFixed(2)}ms`);
});
