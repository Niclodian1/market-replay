// tests/review-audit.test.mjs — 200根行情评价、逐笔盲视重审、二刷对照、标签管理删除与同步兼容单元测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ReviewAuditCore = require('../js/36-review-audit-core.js');
const TagCore = require('../js/06-tag-core.js');
const TagRegistry = require('../js/06-tag-registry.js');
const CryptoDrillCore = require('../js/31-crypto-drill-core.js');
const PracticeSyncCore = require('../js/06-practice-sync-core.js');

function makeTrendBars(n = 200, startTs = 1700000000, stepSec = 3600) {
  const out = [];
  let px = 40000;
  for (let i = 0; i < n; i++) {
    const o = px;
    const c = px * (1 + 0.0022);
    const h = Math.max(o, c) * 1.0018;
    const l = Math.min(o, c) * 0.9988;
    out.push({ time: startTs + i * stepSec, open: o, high: h, low: l, close: c, volume: 100 });
    px = c;
  }
  return out;
}

function makeChoppyBars(n = 200, startTs = 1700000000, stepSec = 3600) {
  const out = [];
  const base = 40000;
  for (let i = 0; i < n; i++) {
    const wave = Math.sin(i * 0.7) * 2800;
    const prevWave = Math.sin((i - 1) * 0.7) * 2800;
    const o = base + prevWave;
    const c = base + wave;
    const h = Math.max(o, c) + (i % 11 === 0 ? 1800 : 350);
    const l = Math.min(o, c) - (i % 13 === 0 ? 1800 : 350);
    out.push({ time: startTs + i * stepSec, open: o, high: h, low: l, close: c, volume: 100 });
  }
  return out;
}

test('analyzeDrillWindow: 顺滑单边行情识别高效率与必刷推荐', () => {
  const bars = makeTrendBars(200);
  const st = ReviewAuditCore.analyzeDrillWindow(bars, { startIdx: 0, endIdx: 199, tfSec: 3600 });
  assert.ok(st);
  assert.ok(st.netPct > 30, `expected netPct > 30, got ${st.netPct}`);
  assert.ok(st.efficiency >= 0.45, `expected high efficiency, got ${st.efficiency}`);
  assert.ok(st.suggestedStructTags.includes('smooth_trend'));
  assert.equal(st.suggestedTier, 'core');
  assert.ok(st.reasons.length > 0);
});

test('analyzeDrillWindow: 宽幅拉锯插针行情识别低效率与洗盘标签', () => {
  const bars = makeChoppyBars(200);
  const st = ReviewAuditCore.analyzeDrillWindow(bars, { startIdx: 0, endIdx: 199, tfSec: 3600 });
  assert.ok(st);
  assert.ok(st.efficiency < 0.2, `expected low efficiency, got ${st.efficiency}`);
  assert.ok(st.rangePct > 15);
  assert.ok(
    st.suggestedStructTags.includes('whipsaw_chop') || st.suggestedStructTags.includes('spike_vrev'),
    `expected chop/spike tag, got ${st.suggestedStructTags.join(',')}`,
  );
});

test('buildPositionTimelines: 合并首仓/加仓/分批减仓/清仓为单条时间线并计算 MFE/MAE/卖飞R', () => {
  const startTs = 1700000000;
  const tfSec = 3600;
  const bars = [];
  for (let i = 0; i < 60; i++) {
    let close = 100;
    if (i < 10) close = 100;
    else if (i <= 25) close = 100 + (i - 10) * 0.8;
    else if (i <= 35) close = 112 - (i - 25) * 0.6;
    else close = 106 + (i - 35) * 0.45;
    bars.push({
      time: startTs + i * tfSec,
      open: close - 0.2,
      high: close + 0.5,
      low: close - 0.5,
      close,
    });
  }
  const tEntry = bars[10].time;
  const tAdd = bars[16].time;
  const tPartial = bars[25].time;
  const tFinal = bars[35].time;
  const session = {
    id: 1001,
    mode: 'crypto_intraday',
    sym: 'BTC',
    tf: '1H',
    trades: [
      {
        pid: 7,
        pos_key: '7|BTC|1H|' + tEntry + '|多',
        sym: 'BTC',
        side: '多',
        entry: 102,
        entry_ts: tEntry,
        entry_ts_list: [tEntry, tAdd],
        entry_prices: [100, 104.8],
        entries: [
          { t: tEntry, price: 100, capital: 1000, leverage: 5, step: 10, logic: '突破' },
          { t: tAdd, price: 104.8, capital: 500, leverage: 5, step: 16, logic: '浮盈加仓' },
        ],
        exit_ts: tPartial,
        exit_price: 112,
        ratio: 0.5,
        partial: true,
        pnl_u: 500,
        origin_stop: 96,
        initial_stop: 96,
        r0: 300,
        exit_reason: '分批止盈',
        tags: { entry: ['趋势突破'], exit: [] },
      },
      {
        pid: 7,
        pos_key: '7|BTC|1H|' + tEntry + '|多',
        sym: 'BTC',
        side: '多',
        entry: 102,
        entry_ts: tEntry,
        entry_ts_list: [tEntry, tAdd],
        entry_prices: [100, 104.8],
        entries: [
          { t: tEntry, price: 100, capital: 1000, leverage: 5, step: 10, logic: '突破' },
          { t: tAdd, price: 104.8, capital: 500, leverage: 5, step: 16, logic: '浮盈加仓' },
        ],
        exit_ts: tFinal,
        exit_price: 106,
        ratio: 1,
        partial: false,
        pnl_u: 200,
        origin_stop: 96,
        initial_stop: 96,
        final_stop: 100,
        r0: 300,
        exit_reason: '手动平仓',
        tags: { entry: ['趋势突破'], exit: ['结构破坏'] },
      },
    ],
  };

  const tls = ReviewAuditCore.buildPositionTimelines(session, { BTC: bars }, { tfSec });
  assert.equal(tls.length, 1);
  const tl = tls[0];
  assert.equal(tl.adds, 1);
  assert.equal(tl.entryLegs.length, 2);
  assert.equal(tl.exitLegs.length, 2);
  assert.deepEqual(
    tl.steps.map(s => s.kind),
    ['entry', 'add', 'exit', 'exit', 'summary'],
  );
  assert.equal(tl.pnlU, 700);
  assert.ok(tl.mfeR > 1.5, `expected mfeR > 1.5, got ${tl.mfeR}`);
  assert.ok(tl.givebackPct >= 0.3, `expected givebackPct >= 0.3, got ${tl.givebackPct}`);
  assert.ok(tl.postFavR > 1.0, `expected postFavR > 1.0, got ${tl.postFavR}`);
});

test('CryptoDrillCore: 推保本后 originStop 仍保留原始止损价，不覆盖 initial_stop', () => {
  const pf = CryptoDrillCore.createPortfolio({ capital0: 100000 });
  const op = pf.openPosition({
    sym: 'BTC',
    side: '多',
    price: 100,
    stop: 95,
    capital: 5000,
    leverage: 2,
    t: 1700000000,
    step: 0,
  });
  assert.equal(op.ok, true);
  assert.equal(op.pos.originStop, 95);
  const be = pf.pushBreakeven(op.pos.id, 110);
  assert.equal(be.ok, true);
  assert.equal(op.pos.stop, 100);
  assert.equal(op.pos.originStop, 95);
  const cl = pf.closePosition(op.pos.id, { price: 112, t: 1700003600, step: 1, ratio: 1, reason: '手动平仓' });
  assert.equal(cl.ok, true);
  const row = pf.closedTrades[0];
  assert.equal(row.origin_stop, 95);
  assert.equal(row.initial_stop, 95);
  assert.equal(row.final_stop, 100);
});

test('diagnoseAudit: 盈利但买点自评「不会买」自动识别为 ☠️ 毒药单 (wr)', () => {
  const tl = {
    posKey: '1|BTC|1H|1700000000|多',
    pnlU: 1500,
    rFinal: 1.8,
    mfeR: 2.0,
    maeR: 0.4,
    givebackPct: 0.1,
    postFavR: 0.2,
    entryLegs: [{ legIdx: 0, ts: 1700000000, isAdd: false }],
    exitLegs: [{ legIdx: 0, ts: 1700010800, partial: false, isStopLike: false }],
  };
  const audit = {
    entry: { verdict: 'skip', reasons: ['追高/偏离均线太远'], note: '当时太冲动' },
    adds: [],
    exits: [{ legIdx: 0, verdict: 'sell', reasons: [], note: '' }],
  };
  const diag = ReviewAuditCore.diagnoseAudit(tl, audit);
  assert.equal(diag.isPoison, true);
  assert.equal(diag.recommendedQuadrant, 'wr');
  assert.equal(diag.decidedSteps, 2);
  assert.equal(diag.okSteps, 1);
  assert.ok(diag.suggestedQBankKinds.includes('entry'));
});

test('aggregateAuditStats & listRepracticeCandidates & compareRepeatSessions: 失误画像与二刷闭环', () => {
  const s1 = {
    id: 1,
    ts: Date.now() - 86400_000 * 5,
    mode: 'crypto_intraday',
    sym: 'BTC',
    tf: '1H',
    cond: '完成',
    startTs: 1700000000,
    pnl: -800,
    regimeTag: '震荡转下跌',
    drillEval: {
      valueTier: 'mistake',
      structTags: ['fakeout_sweep'],
      focusTags: ['focus_fakeout'],
      note: '假突破追高被反杀',
    },
    trades: [
      { pid: 1, pos_key: 'p1', sym: 'BTC', side: '多', entry: 100, entry_ts: 1700000000, exit_ts: 1700007200, exit_price: 96, pnl_u: -800, ratio: 1, partial: false },
    ],
    tradeAudits: {
      p1: {
        posKey: 'p1',
        completed: true,
        quadrant: 'bb',
        entry: { verdict: 'skip', reasons: ['假突破未确认'] },
        adds: [],
        exits: [{ legIdx: 0, verdict: 'sell', reasons: [] }],
      },
    },
    missedSpots: [
      { id: 'ms1', sym: 'BTC', tf: '1H', ts: 1700010800, price: 95, kind: 'missed', side: '空', note: '反手空点位' },
      { id: 'ms2', sym: 'BTC', tf: '1H', ts: 1700014400, price: 94, kind: 'good_skip', side: '多', note: '忍住没抄底' },
    ],
  };
  const s2 = {
    id: 2,
    ts: Date.now(),
    mode: 'crypto_intraday',
    sym: 'BTC',
    tf: '1H',
    cond: '完成',
    startTs: 1700000000,
    repeatOfSessionId: 1,
    pnl: 1200,
    drillEval: { valueTier: 'core', structTags: ['fakeout_sweep'] },
    trades: [
      { pid: 1, pos_key: 'p2', sym: 'BTC', side: '空', entry: 99, entry_ts: 1700003600, exit_ts: 1700010800, exit_price: 93, pnl_u: 1200, ratio: 1, partial: false },
    ],
  };
  const sNoise = {
    id: 3,
    ts: Date.now() - 86400_000 * 10,
    mode: 'crypto_intraday',
    sym: 'BTC',
    tf: '1H',
    cond: '完成',
    startTs: 1700100000,
    pnl: 10,
    drillEval: { valueTier: 'noise' },
    trades: [],
  };

  const agg = ReviewAuditCore.aggregateAuditStats([s1, s2, sNoise]);
  assert.equal(agg.auditedPositions, 1);
  assert.equal(agg.stages.entry.ok, 0);
  assert.equal(agg.stages.entry.total, 1);
  assert.equal(agg.stages.exit.ok, 1);
  assert.equal(agg.missedSpotCount, 1);
  assert.equal(agg.goodSkipCount, 1);
  assert.equal(agg.valueCounts.mistake, 1);
  assert.equal(agg.valueCounts.core, 1);
  assert.equal(agg.valueCounts.noise, 1);
  assert.equal(agg.topReasons[0].reason, '假突破未确认');
  assert.equal(agg.weakRegimes[0].tag, '震荡转下跌');
  assert.equal(agg.weakStructs[0].tag, 'fakeout_sweep');

  const pool = ReviewAuditCore.listRepracticeCandidates([s1, s2, sNoise], { mode: 'crypto' });
  assert.equal(pool.length, 2);
  assert.ok(!pool.some(x => x.session.id === 3), 'noise session must be excluded from re-practice pool');
  assert.equal(pool[0].session.id, 1, 'older mistake session should rank first');

  const cmp = ReviewAuditCore.compareRepeatSessions(s1, s2);
  assert.equal(cmp.pnlDelta, 2000);
  assert.equal(cmp.improved, true);
  assert.equal(cmp.prevNote, '假突破追高被反杀');
});

test('TagCore: 200根练习题标签支持默认 10+9 项、标签管理内删除不复活、新增与恢复默认', () => {
  const cat0 = TagCore.createDefaultCatalog(100);
  const drill0 = TagCore.getDrillCatalog(cat0);
  assert.equal(drill0.struct.length, 10);
  assert.equal(drill0.focus.length, 9);
  assert.ok(drill0.struct.some(x => x.id === 'drill:key_level_cluster' && x.label === '围绕关键位连续给机会'));
  assert.ok(drill0.struct.some(x => x.id === 'drill:double_retest' && x.label === '二次测试确认'));
  assert.ok(drill0.focus.some(x => x.id === 'drill:focus_select' && x.label === '连续机会择优'));
  assert.ok(drill0.focus.some(x => x.id === 'drill:focus_mtf' && x.label === '大周期共振过滤'));
  assert.ok(drill0.focus.some(x => x.id === 'drill:focus_stop' && x.label === '止损定位与试错'));

  const target = drill0.struct.find(x => x.label === '假突破洗盘');
  assert.ok(target);
  const del = TagCore.deleteTag(cat0, target.id, 200);
  assert.equal(del.ok, true);
  assert.ok(del.catalog.removedBuiltins.includes(target.id));

  const norm = TagCore.normalizeCatalog(del.catalog, 300);
  assert.equal(TagCore.getDrillCatalog(norm).struct.length, 9);
  assert.ok(!TagCore.getDrillCatalog(norm).struct.some(x => x.label === '假突破洗盘'));

  const added = TagCore.createTag(norm, { phase: 'drill', group: '行情结构', label: '双顶诱多杀跌', tone: 'rose' }, 400);
  assert.equal(added.ok, true);
  assert.ok(TagCore.getDrillCatalog(added.catalog).struct.some(x => x.label === '双顶诱多杀跌'));

  const restored = TagCore.restoreDefaultTags(added.catalog, 'drill', 500);
  const finalStruct = TagCore.getDrillCatalog(restored.catalog).struct;
  assert.equal(finalStruct.length, 11);
  assert.ok(finalStruct.some(x => x.label === '假突破洗盘'));
  assert.ok(finalStruct.some(x => x.label === '双顶诱多杀跌'));
});

test('TagRegistry: 保持冻结契约 A 且新增 200 根标签为非因果复盘标签', () => {
  assert.equal(TagRegistry.FACETS.length, 18);
  assert.equal(TagRegistry.normalizeTag('假突破/扫流动性')[0]?.id, 'loc:ma_reclaim');
  assert.equal(TagRegistry.normalizeTag('假突破洗盘')[0]?.id, 'rg.post:fakeout_sweep');
  assert.equal(TagRegistry.isCausalFacet('rg.post'), false);
  assert.equal(TagRegistry.isCausalFacet('value'), false);
});

test('PracticeSyncCore: 完整保留 drillEval / tradeAudits / missedSpots / repeatOfSessionId', () => {
  const base = {
    id: 5001,
    ts: 1700000000000,
    savedAt: 1700000050000,
    sym: 'BTC',
    tf: '1H',
    cond: '完成',
    pnl: 300,
    trades: [],
  };
  const richer = {
    ...base,
    repeatOfSessionId: 4999,
    drillEval: { valueTier: 'core', structTags: ['smooth_trend'], focusTags: ['focus_hold'], note: '教科书' },
    tradeAudits: { p1: { posKey: 'p1', completed: true, entry: { verdict: 'buy' } } },
    missedSpots: [{ id: 'ms1', sym: 'BTC', ts: 1700003600, price: 42000, kind: 'missed', side: '多', note: '漏多' }],
  };
  const packed = PracticeSyncCore.packSession(richer);
  assert.equal(packed.drillEval.valueTier, 'core');
  assert.deepEqual(packed.drillEval.structTags, ['smooth_trend']);
  assert.equal(packed.tradeAudits.p1.entry.verdict, 'buy');
  assert.equal(packed.missedSpots.length, 1);
  assert.equal(packed.repeatOfSessionId, 4999);

  // 时间戳相同时优先保留复盘信息更丰富的版本
  const merged = PracticeSyncCore.merge(
    { sessions: [base], tombstones: {}, deletedJournal: {} },
    { sessions: [richer], tombstones: {}, deletedJournal: {} },
  );
  assert.equal(merged.toWriteLocal.length, 1);
  assert.equal(merged.toWriteLocal[0].drillEval?.valueTier, 'core');
  assert.equal(merged.toWriteLocal[0].missedSpots?.length, 1);
});

test('MarketShared.TradeMarks: 默认淡标防遮挡，支持 淡→隐→显 循环切换与非法值回退', () => {
  const { TradeMarks } = MarketShared;
  assert.ok(TradeMarks, 'MarketShared.TradeMarks should be exported');
  assert.equal(TradeMarks.getMode(), 'subtle');
  assert.equal(TradeMarks.meta().short, '淡');
  assert.equal(TradeMarks.cycleMode(), 'hidden');
  assert.equal(TradeMarks.meta().short, '隐');
  assert.equal(TradeMarks.cycleMode(), 'full');
  assert.equal(TradeMarks.meta().short, '显');
  assert.equal(TradeMarks.cycleMode(), 'subtle');
  assert.equal(TradeMarks.setMode('invalid_xyz'), 'subtle');
});

test('VERDICT_DEFS & reasonsForVerdict: 止损点第5键「该卖没卖」与手动卖点强化，归因芯片按态度严格隔离', () => {
  const stopVs = ReviewAuditCore.VERDICT_DEFS.exit_stop;
  assert.equal(stopVs.length, 5);
  assert.deepEqual(stopVs.map(v => v.key), ['1', '2', '3', '4', '5']);
  const missedTp = stopVs.find(v => v.id === 'missed_tp');
  assert.ok(missedTp);
  assert.equal(missedTp.label, '该卖没卖');
  assert.equal(missedTp.status, 'bad');

  const manVs = ReviewAuditCore.VERDICT_DEFS.exit_manual;
  assert.equal(manVs.length, 4);
  const earlier = manVs.find(v => v.id === 'earlier');
  assert.ok(earlier);
  assert.equal(earlier.label, '该卖没卖');
  assert.equal(earlier.status, 'bad');

  // 归因芯片隔离：选「该卖没卖」只出贪心/浮盈转亏类芯片，不再串台「拿不住早平 / 应分批留底仓」
  const stopMissedReasons = ReviewAuditCore.reasonsForVerdict('exit_stop', 'missed_tp');
  const manMissedReasons = ReviewAuditCore.reasonsForVerdict('exit_manual', 'earlier');
  assert.ok(stopMissedReasons.includes('贪心想吃更多'));
  assert.ok(stopMissedReasons.includes('浮盈转亏'));
  assert.ok(stopMissedReasons.includes('没识别出卖点'));
  assert.deepEqual(manMissedReasons, stopMissedReasons);
  assert.ok(!manMissedReasons.includes('拿不住早平'));
  assert.ok(!manMissedReasons.includes('应分批留底仓'));

  // 选「减仓留底」不混入「拿不住早平」或「贪心想吃更多」
  const trimReasons = ReviewAuditCore.reasonsForVerdict('exit_manual', 'trim');
  assert.ok(trimReasons.includes('应分批留底仓'));
  assert.ok(!trimReasons.includes('拿不住早平'));
  assert.ok(!trimReasons.includes('贪心想吃更多'));

  // 同族回退：即便 isStopLike 缺失，verdictInfo 与 reasonsForVerdict 仍可解析 missed_tp
  assert.equal(ReviewAuditCore.verdictInfo('exit_manual', 'missed_tp')?.label, '该卖没卖');
  assert.ok(ReviewAuditCore.reasonsForVerdict('exit_manual', 'missed_tp').includes('浮盈转亏'));
});

test('buildPositionTimelines: 卖点因果最高浮盈 mfeRBefore 严格零未来泄露，并准确标记浮盈转亏', () => {
  // 开多 @ 100，初损 95（1R = 5）；先涨到 104 (+0.8R) 减仓，后冲高到 112 (+2.4R)，最后跌回 95 止损
  const bars = [
    { time: 1000, open: 100, high: 101, low: 99,  close: 100 },
    { time: 2000, open: 100, high: 104, low: 99,  close: 103 }, // partial exit bar: max up to here = +0.8R
    { time: 3000, open: 103, high: 112, low: 102, close: 110 }, // later spike: +2.4R (future relative to exit:0!)
    { time: 4000, open: 110, high: 110, low: 94,  close: 95  }, // stop-loss bar
  ];
  const session = {
    id: 901,
    sym: 'BTC',
    tf: '1H',
    trades: [
      {
        pid: 1, sym: 'BTC', side: '多',
        entry: 100, entry_ts: 1000,
        origin_stop: 95, initial_stop: 95,
        exit_price: 103, exit_ts: 2000,
        ratio: 0.3, partial: true, pnl_u: 180, exit_reason: '手动减仓',
      },
      {
        pid: 1, sym: 'BTC', side: '多',
        entry: 100, entry_ts: 1000,
        origin_stop: 95, initial_stop: 95,
        exit_price: 95, exit_ts: 4000,
        ratio: 0.7, partial: false, pnl_u: -700, exit_reason: '触发止损',
      },
    ],
  };
  const tls = ReviewAuditCore.buildPositionTimelines(session, { BTC: bars }, { tfSec: 3600 });
  assert.equal(tls.length, 1);
  const exitSteps = tls[0].steps.filter(s => s.kind === 'exit');
  assert.equal(exitSteps.length, 2);

  // 第 1 个减仓点绝不可偷看到 t=3000 的 +2.4R
  assert.equal(exitSteps[0].mfeRBefore, 0.8);
  assert.equal(exitSteps[0].wasWinToLoss, false);

  // 第 2 个触损点已走过 t=3000，因果最高浮盈为 +2.4R 且本腿亏损 -> wasWinToLoss = true
  assert.equal(exitSteps[1].verdictKind, 'exit_stop');
  assert.equal(exitSteps[1].mfeRBefore, 2.4);
  assert.equal(exitSteps[1].wasWinToLoss, true);
});

test('diagnoseAudit & aggregateAuditStats: 买点对但「该卖没卖」拖回亏损纠偏为错单(wl)并计入失误统计', () => {
  const lossTl = { posKey: '1|BTC|1H|1000|多', pnlU: -600, rFinal: -1.0, mfeR: 2.2 };
  const winTl  = { posKey: '2|BTC|1H|2000|多', pnlU: 400,  rFinal: 0.6,  mfeR: 2.5 };

  // 1) 买点对 + 止损选「该卖没卖」+ 亏损 -> 纠偏为 wl 错单，非 rl 正常损耗
  const diagMissedStop = ReviewAuditCore.diagnoseAudit(lossTl, {
    entry: { verdict: 'buy', reasons: ['买点完美'] },
    adds: [],
    exits: [{ legIdx: 0, isStopLike: true, verdict: 'missed_tp', reasons: ['贪心想吃更多', '浮盈转亏'] }],
  });
  assert.equal(diagMissedStop.recommendedQuadrant, 'wl');
  assert.equal(diagMissedStop.hasMissedTp, true);
  assert.equal(diagMissedStop.isWinToLossMissedTp, true);
  assert.ok(diagMissedStop.suggestedQBankKinds.includes('exit'));
  assert.ok(diagMissedStop.mismatches.some(m => m.includes('该卖没卖') && m.includes('贪心想吃更多')));

  // 2) 买点对 + 手动清仓选「该卖没卖(earlier)」+ 亏损 -> 同样纠偏为 wl 错单
  const diagMissedManual = ReviewAuditCore.diagnoseAudit(lossTl, {
    entry: { verdict: 'buy', reasons: [] },
    adds: [],
    exits: [{ legIdx: 0, isStopLike: false, verdict: 'earlier', reasons: ['没识别出卖点'] }],
  });
  assert.equal(diagMissedManual.recommendedQuadrant, 'wl');
  assert.equal(diagMissedManual.isWinToLossMissedTp, true);

  // 3) 买点对 + 正常止损(ok_stop) + 亏损 -> 仍推荐 rl 正常损耗
  const diagOkStop = ReviewAuditCore.diagnoseAudit(lossTl, {
    entry: { verdict: 'buy', reasons: [] },
    adds: [],
    exits: [{ legIdx: 0, isStopLike: true, verdict: 'ok_stop', reasons: ['严格执行'] }],
  });
  assert.equal(diagOkStop.recommendedQuadrant, 'rl');
  assert.equal(diagOkStop.isWinToLossMissedTp, false);

  // 4) 买点对 + 最终仍盈利但回吐(earlier) -> 仍归为 rr 复利单，但记入 hasMissedTp 与卖点题推荐
  const diagWinGiveback = ReviewAuditCore.diagnoseAudit(winTl, {
    entry: { verdict: 'buy', reasons: [] },
    adds: [],
    exits: [{ legIdx: 0, isStopLike: false, verdict: 'earlier', reasons: ['贪心想吃更多'] }],
  });
  assert.equal(diagWinGiveback.recommendedQuadrant, 'rr');
  assert.equal(diagWinGiveback.hasMissedTp, true);
  assert.equal(diagWinGiveback.isWinToLossMissedTp, false);
  assert.ok(diagWinGiveback.suggestedQBankKinds.includes('exit'));

  // 5) 跨局聚合准确统计 missedTpCount、stages.exit.bad 与 topReasons
  const agg = ReviewAuditCore.aggregateAuditStats([
    {
      id: 1001, cond: '完成', mode: 'crypto_intraday', sym: 'BTC', tf: '1H',
      tradeAudits: {
        '1|BTC|1H|1000|多': {
          posKey: '1|BTC|1H|1000|多',
          entry: { verdict: 'buy', reasons: [] },
          exits: [{ legIdx: 0, isStopLike: true, verdict: 'missed_tp', reasons: ['贪心想吃更多', '浮盈转亏'] }],
        },
        '2|BTC|1H|2000|多': {
          posKey: '2|BTC|1H|2000|多',
          entry: { verdict: 'buy', reasons: [] },
          exits: [{ legIdx: 0, isStopLike: false, verdict: 'earlier', reasons: ['贪心想吃更多'] }],
        },
      },
    },
  ]);
  assert.equal(agg.missedTpCount, 2);
  assert.equal(agg.stages.exit.total, 2);
  assert.equal(agg.stages.exit.bad, 2);
  assert.equal(agg.stages.exit.ok, 0);
  assert.equal(agg.topReasons[0].stage, '卖点');
  assert.equal(agg.topReasons[0].reason, '贪心想吃更多');
  assert.equal(agg.topReasons[0].count, 2);
});

test('TRADE_CLASS_DEFS & applyTradeClassToAudit: 统一 6 选 1 归类单次点击双写 quadrant 与 sceneTags，兼容旧四象限存档', () => {
  assert.equal(ReviewAuditCore.TRADE_CLASS_DEFS.length, 6);
  const audit = { posKey: 'p1', entry: { verdict: 'buy' }, sceneTags: ['custom:my_scene'] };

  // 单击「复利 · 洗盘兑现」同时写入 quadrant='rr' 和 sceneTags=['scene:std_washout', 'custom:my_scene']
  const applied = ReviewAuditCore.applyTradeClassToAudit(audit, 'scene:std_washout', { manual: true });
  assert.equal(applied, 'scene:std_washout');
  assert.equal(audit.quadrant, 'rr');
  assert.equal(audit._quadManual, true);
  assert.equal(audit._classManual, true);
  assert.deepEqual(audit.sceneTags, ['scene:std_washout', 'custom:my_scene']);
  assert.equal(ReviewAuditCore.resolveTradeClassId(audit, {}), 'scene:std_washout');

  // 切换到「错单 · 买对做差」自动替换原有内置归类 scene，仍保留自定义场景
  ReviewAuditCore.applyTradeClassToAudit(audit, 'scene:exec_flaw', { manual: true });
  assert.equal(audit.quadrant, 'wl');
  assert.deepEqual(audit.sceneTags, ['scene:exec_flaw', 'custom:my_scene']);

  // 再次点击取消选中
  ReviewAuditCore.applyTradeClassToAudit(audit, '', { manual: true });
  assert.equal(audit.quadrant, '');
  assert.deepEqual(audit.sceneTags, ['custom:my_scene']);

  // 旧存档兼容：仅有 quadrant 无 sceneTags 时平滑映射
  assert.equal(ReviewAuditCore.resolveTradeClassId({ quadrant: 'rr' }, { maeR: 0.2 }), 'scene:std_smooth');
  assert.equal(ReviewAuditCore.resolveTradeClassId({ quadrant: 'rr' }, { maeR: 0.9 }), 'scene:std_washout');
  assert.equal(ReviewAuditCore.resolveTradeClassId({ quadrant: 'rl' }, {}), 'scene:std_failed');
  assert.equal(ReviewAuditCore.resolveTradeClassId({ quadrant: 'wr' }, {}), 'scene:nonstd_lucky');
  assert.equal(ReviewAuditCore.resolveTradeClassId({ quadrant: 'wl', entry: { verdict: 'buy' } }, {}), 'scene:exec_flaw');
  assert.equal(ReviewAuditCore.resolveTradeClassId({ quadrant: 'wl', entry: { verdict: 'skip' } }, {}), 'scene:nonstd_loss');

  // diagnoseAudit 同步输出 recommendedClassId
  const diagPoison = ReviewAuditCore.diagnoseAudit({ pnlU: 150, maeR: 0.3 }, { entry: { verdict: 'skip', reasons: [] }, adds: [], exits: [] });
  assert.equal(diagPoison.recommendedQuadrant, 'wr');
  assert.equal(diagPoison.recommendedClassId, 'scene:nonstd_lucky');

  const diagWash = ReviewAuditCore.diagnoseAudit({ pnlU: 300, maeR: 0.8 }, { entry: { verdict: 'buy', reasons: [] }, adds: [], exits: [{ legIdx: 0, verdict: 'sell', reasons: [] }] });
  assert.equal(diagWash.recommendedQuadrant, 'rr');
  assert.equal(diagWash.recommendedClassId, 'scene:std_washout');
});

test('4维练习题描述: 二刷价值 3 档、难度 3 档、围绕关键位连续给机会自动识别与多维筛选', () => {
  assert.deepEqual(ReviewAuditCore.REPRACTICE_TIERS.map(t => t.id), ['repeat', 'ref', 'noise']);
  assert.deepEqual(ReviewAuditCore.DRILL_DIFFICULTIES.map(d => d.id), ['easy', 'medium', 'hard']);

  // 兼容旧字段：starred=true / valueTier='core' -> repeat；valueTier='noise' -> noise
  assert.equal(ReviewAuditCore.repracticeTierOf({ drillEval: { starred: true } }), 'repeat');
  assert.equal(ReviewAuditCore.repracticeTierOf({ drillEval: { valueTier: 'core' } }), 'repeat');
  assert.equal(ReviewAuditCore.repracticeTierOf({ drillEval: { valueTier: 'noise' } }), 'noise');
  assert.equal(ReviewAuditCore.repracticeTierOf({ drillEval: { repracticeTier: 'ref' } }), 'ref');
  assert.equal(ReviewAuditCore.isSessionStarred({ drillEval: { repracticeTier: 'repeat' } }), true);
  assert.equal(ReviewAuditCore.isSessionStarred({ drillEval: { repracticeTier: 'ref' } }), false);

  // 构造围绕关键支撑/阻力位多次来回测试并给出连续机会的 120 根 K 线
  const clusterBars = [];
  for (let i = 0; i < 120; i++) {
    const phase = i % 20;
    const base = phase < 5 ? 100.1 : (phase < 10 ? 104.5 : (phase < 15 ? 100.2 : 103.8));
    clusterBars.push({
      time: 1700000000 + i * 3600,
      open: base,
      high: base + 0.9,
      low: phase < 5 || (phase >= 10 && phase < 15) ? 99.9 : base - 0.6,
      close: base + (phase % 2 === 0 ? 0.3 : -0.2),
    });
  }
  const st = ReviewAuditCore.analyzeDrillWindow(clusterBars);
  assert.ok(st.keyLevelCluster || st.suggestedTags.includes('key_level_cluster') || st.suggestedTags.includes('key_level'), 'oscillating near key level should detect key-level cluster or contention');
  assert.ok(['easy', 'medium', 'hard'].includes(st.suggestedDifficulty));
  assert.ok(Array.isArray(st.suggestedFocusTags));

  // listRepracticeCandidates 支持 tier='repeat'、'ALL' 哨兵值与 drill: 前缀归一化
  const sRepeat = {
    id: 901, ts: 1700000000000, startTs: 1700000000, cond: '完成', mode: 'crypto_intraday', sym: 'BTC', tf: '1H', pnl: -120,
    drillEval: { repracticeTier: 'repeat', difficulty: 'hard', structTags: ['drill:key_level_cluster'], focusTags: ['drill:focus_select'] },
  };
  const sRef = {
    id: 902, ts: 1700010000000, startTs: 1700010000, cond: '完成', mode: 'crypto_intraday', sym: 'BTC', tf: '1H', pnl: 260,
    drillEval: { repracticeTier: 'ref', difficulty: 'easy', structTags: ['smooth_trend'], focusTags: ['focus_hold'] },
  };
  const sNoise = {
    id: 903, ts: 1700020000000, startTs: 1700020000, cond: '完成', mode: 'crypto_intraday', sym: 'BTC', tf: '1H', pnl: -10,
    drillEval: { repracticeTier: 'noise', difficulty: 'medium', structTags: ['weekend_grind'], focusTags: ['focus_sit'] },
  };

  const allRep = ReviewAuditCore.listRepracticeCandidates([sRepeat, sRef, sNoise], {
    tier: 'repeat', mode: 'crypto', sym: 'BTC', tf: '1H', structTag: 'ALL', focusTag: 'ALL', difficulty: 'ALL',
  });
  assert.equal(allRep.length, 1);
  assert.equal(allRep[0].session.id, 901);

  const byFocus = ReviewAuditCore.listRepracticeCandidates([sRepeat, sRef, sNoise], {
    tier: 'repeat', mode: 'crypto', structTag: 'key_level_cluster', focusTag: 'focus_select', difficulty: 'hard',
  });
  assert.equal(byFocus.length, 1);
  assert.equal(byFocus[0].session.id, 901);

  const missFocus = ReviewAuditCore.listRepracticeCandidates([sRepeat, sRef, sNoise], {
    tier: 'repeat', mode: 'crypto', focusTag: 'focus_hold',
  });
  assert.equal(missFocus.length, 0);

  // PracticeSyncCore 保留 repracticeTier / difficulty / focusTags
  const localS = { id: 910, ts: 1700000000000, savedAt: 1700000050000, sym: 'BTC', tf: '1H', cond: '完成', pnl: 100, trades: [] };
  const remoteS = {
    ...localS,
    drillEval: { repracticeTier: 'repeat', difficulty: 'hard', structTags: ['key_level_cluster'], focusTags: ['focus_select'], note: '围绕前高连续三次机会' },
  };
  const merged = PracticeSyncCore.merge(
    { sessions: [localS], tombstones: {}, deletedJournal: {} },
    { sessions: [remoteS], tombstones: {}, deletedJournal: {} },
  );
  assert.equal(merged.toWriteLocal.length, 1);
  assert.equal(merged.toWriteLocal[0].drillEval?.repracticeTier, 'repeat');
  assert.equal(merged.toWriteLocal[0].drillEval?.difficulty, 'hard');
  assert.deepEqual(merged.toWriteLocal[0].drillEval?.focusTags, ['focus_select']);
});

test('盲视重审 & 修改标签高亮契约: 步骤条即时变色、未选降权、语义归因、悬停隔离与实心标签胶囊', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const dir = path.dirname(new URL(import.meta.url).pathname);
  const css = fs.readFileSync(path.join(dir, '../css/main.css'), 'utf8');
  const uiJs = fs.readFileSync(path.join(dir, '../js/36-review-audit-ui.js'), 'utf8');

  // 1. 顶部当前步骤条在已评时立即按 st-ok / st-warn / st-bad 变实心语义色（不再被 is-active 锁死琥珀色）
  assert.match(css, /\.ra-step-chip\.is-active\.st-ok\s*\{[^}]*background:\s*#059669/);
  assert.match(css, /\.ra-step-chip\.is-active\.st-warn\s*\{[^}]*background:\s*#d97706/);
  assert.match(css, /\.ra-step-chip\.is-active\.st-bad\s*\{[^}]*background:\s*#e11d48/);
  assert.match(css, /html\[data-theme="light"\]\s+\.ra-step-chip\.is-active\.st-bad/);

  // 2. 态度按钮与 6 选 1 归类卡支持 has-picked 未选降权、桌面悬停隔离 (:hover:not(.is-active/.is-on)) 及浅色主题覆盖
  assert.ok(uiJs.includes("pickedV ? ' has-picked' : ''"));
  assert.ok(uiJs.includes("activeClassId ? ' has-picked' : ''"));
  assert.ok(uiJs.includes('✓ 已选'));
  assert.match(css, /\.ra-verdicts\.has-picked\s*>\s*\.ra-v-btn:not\(\.is-active\)\s*\{[^}]*opacity:\s*0\.56/);
  assert.match(css, /\.ra-v-btn:hover:not\(\.is-active\)/);
  assert.match(css, /html\[data-theme="light"\]\s+\.ra-v-btn\.is-active\.st-ok/);
  assert.match(css, /html\[data-theme="light"\]\s+\.ra-v-btn\.is-active\.st-bad/);
  assert.match(css, /\.ra-quad-grid\.has-picked\s*>\s*\.ra-q-btn:not\(\.is-on\)\s*\{[^}]*opacity:\s*0\.58/);
  assert.match(css, /\.ra-q-btn:hover:not\(\.is-on\)/);
  assert.match(css, /html\[data-theme="light"\]\s+\.ra-q-btn\.is-on\.tone-cyan/);

  // 3. 归因标签随当前态度语义上色，悬停隔离不覆盖已选状态
  assert.ok(uiJs.includes('<div class="ra-reason-row${pickedStatusCls}">'));
  assert.match(css, /\.ra-r-chip:hover:not\(\.is-on\)/);
  assert.match(css, /\.ra-reason-row\.st-ok\s+\.ra-r-chip\.is-on\s*\{[^}]*background:\s*#059669/);
  assert.match(css, /\.ra-reason-row\.st-bad\s+\.ra-r-chip\.is-on\s*\{[^}]*background:\s*#e11d48/);

  // 4. 修改标签 (.tg-chip.is-on) 升级为高对比实心语义填充 + 白字，且 slate/amber 清晰可见
  assert.match(css, /\.tg-chip:hover:not\(\.is-on\)/);
  assert.match(css, /\.tg-chip\.is-on\s*\{[^}]*background:\s*var\(--tg\)[^}]*color:\s*#fff/);
  assert.match(css, /\.tg-chip\.is-on\.tone-slate\s*\{[^}]*background:\s*#475569/);
  assert.match(css, /\.tg-ma-wrap\.is-on\s+\.tg-ma-lv\s*\{[^}]*color:\s*#fff/);
});



