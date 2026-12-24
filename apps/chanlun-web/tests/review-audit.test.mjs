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

test('TagCore: 200根行情标签支持默认 8+6 项、标签管理内删除不复活、新增与恢复默认', () => {
  const cat0 = TagCore.createDefaultCatalog(100);
  const drill0 = TagCore.getDrillCatalog(cat0);
  assert.equal(drill0.struct.length, 8);
  assert.equal(drill0.focus.length, 6);

  const target = drill0.struct.find(x => x.label === '假突破洗盘');
  assert.ok(target);
  const del = TagCore.deleteTag(cat0, target.id, 200);
  assert.equal(del.ok, true);
  assert.ok(del.catalog.removedBuiltins.includes(target.id));

  const norm = TagCore.normalizeCatalog(del.catalog, 300);
  assert.equal(TagCore.getDrillCatalog(norm).struct.length, 7);
  assert.ok(!TagCore.getDrillCatalog(norm).struct.some(x => x.label === '假突破洗盘'));

  const added = TagCore.createTag(norm, { phase: 'drill', group: '行情结构', label: '双顶诱多杀跌', tone: 'rose' }, 400);
  assert.equal(added.ok, true);
  assert.ok(TagCore.getDrillCatalog(added.catalog).struct.some(x => x.label === '双顶诱多杀跌'));

  const restored = TagCore.restoreDefaultTags(added.catalog, 'drill', 500);
  const finalStruct = TagCore.getDrillCatalog(restored.catalog).struct;
  assert.equal(finalStruct.length, 9);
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

