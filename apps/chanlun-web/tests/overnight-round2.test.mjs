import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MarketShared = require('../js/00-market-shared.js');
const PracticeSyncCore = require('../js/06-practice-sync-core.js');
const CryptoDrillCore = require('../js/31-crypto-drill-core.js');
const HomeHubCore = require('../js/35-home-hub-core.js');
const ReviewAuditCore = require('../js/36-review-audit-core.js');
const TagCore = require('../js/06-tag-core.js');

test('MarketShared.mergeSessionFields merges drillEval, tradeAudits, deletedSpotIds & missedSpots cleanly', () => {
  const local = {
    id: 101,
    ts: 1700000100000,
    savedAt: 1700000200000,
    sym: 'BTC',
    regimeTag: '上涨趋势',
    regimeConfirmedAt: 1700000200000,
    drillEval: {
      valueTier: 'core',
      structTags: ['趋势清晰'],
      note: '本地笔记',
      updatedAt: 1700000200000,
    },
    tradeAudits: {
      '1|BTC|1700000000|多': { updatedAt: 1700000250000, completed: true, entry: { verdict: 'good' } },
    },
    missedSpots: [{ id: 'sp-keep', sym: 'BTC', tf: '1H', ts: 1700001000, updatedAt: 1700000200000 }],
    deletedSpotIds: { 'sp-del': 1700000260000 },
    trades: [
      { id: 't1', sym: 'BTC', side: '多', entry_tags: ['均线回踩'], exit_tags: ['止盈'], review_updated_at: 1700000200000 },
    ],
  };
  const remote = {
    id: 101,
    ts: 1700000100000,
    savedAt: 1700000300000,
    sym: 'BTC',
    tradeAudits: {
      '2|ETH|1700000500|空': { updatedAt: 1700000300000, completed: true, entry: { verdict: 'mistake' } },
    },
    missedSpots: [
      { id: 'sp-del', sym: 'BTC', tf: '1H', ts: 1700001200, updatedAt: 1700000180000 },
      { id: 'sp-remote', sym: 'ETH', tf: '1H', ts: 1700001400, updatedAt: 1700000280000 },
    ],
    trades: [
      { id: 't1', sym: 'BTC', side: '多', entry_tags: ['均线回踩'], exit_tags: ['移动止损'], review_updated_at: 1700000150000 },
    ],
  };

  const merged = MarketShared.mergeSessionFields(local, remote);
  assert.equal(merged.regimeTag, '上涨趋势');
  assert.equal(merged.drillEval.valueTier, 'core');
  assert.ok(merged.tradeAudits['1|BTC|1700000000|多']);
  assert.ok(merged.tradeAudits['2|ETH|1700000500|空']);
  const spotIds = merged.missedSpots.map(s => s.id).sort();
  assert.deepEqual(spotIds, ['sp-keep', 'sp-remote'], 'deletedSpotIds tombstone must suppress revived spot');
});

test('MarketShared.mergeStorageValue deep-merges QBank, Coverage & Journal non-destructively', () => {
  const localCov = JSON.stringify({
    updatedAt: 1000,
    buckets: { 'BTC|1H': { runs: [[100, 200]] } },
  });
  const remoteCov = JSON.stringify({
    updatedAt: 2000,
    buckets: { 'BTC|1H': { runs: [[300, 400]] }, 'ETH|1H': { runs: [[100, 150]] } },
  });
  const covRes = MarketShared.mergeStorageValue('chan_replay_coverage_v1', localCov, remoteCov);
  assert.equal(covRes.changed, true);
  const mergedCov = JSON.parse(covRes.value);
  assert.ok(mergedCov.buckets['BTC|1H'] && mergedCov.buckets['ETH|1H']);

  const localProg = JSON.stringify({
    runs: [{ id: 'a1', at: 100, via: 'train' }],
    tombstones: { cases: { c_old: 500 } },
    curation: { c1: 'approved' },
    curationUpdatedAt: { c1: 1000 },
  });
  const remoteProg = JSON.stringify({
    runs: [{ id: 'a2', at: 200, via: 'train' }],
    tombstones: { cases: { c_old: 500 } },
    curation: { c1: 'rejected', c2: 'approved' },
    curationUpdatedAt: { c1: 2000, c2: 1500 },
  });
  const progRes = MarketShared.mergeStorageValue('chan.holding.progress.v1', localProg, remoteProg);
  assert.equal(progRes.changed, true);
  const mergedProg = JSON.parse(progRes.value);
  assert.equal(mergedProg.runs.length, 2);
  assert.equal(mergedProg.curation.c1, 'rejected');
  assert.equal(mergedProg.curation.c2, 'approved');
});

test('PracticeSyncCore preserves interrupted openPositions, merges tag tombstones, goals & curationUpdatedAt', () => {
  const interrupted = {
    id: 501,
    ts: 1700000000000,
    mode: 'trainer',
    sym: 'BTC',
    tf: '1D',
    cond: '中断',
    openPositions: [{ id: 1, side: '多', stop: 95, entries: [{ price: 100, capital: 10000, leverage: 5 }], heavyBlob: 'x'.repeat(200) }],
  };
  const packed = PracticeSyncCore.packSession(interrupted);
  assert.ok(Array.isArray(packed.openPositions) && packed.openPositions.length === 1);
  assert.equal(packed.openPositions[0].stop, 95);

  const mergedTagsBox = PracticeSyncCore.mergeTagsCatalog(
    {
      updatedAt: 2000,
      value: {
        v: 2,
        updatedAt: 2000,
        items: [{ id: 'u1', phase: 'exit', label: '冲动追高', updatedAt: 1500 }],
        deletedIds: { u2: 1800 },
        removedBuiltins: ['builtin_old'],
      },
    },
    {
      updatedAt: 1900,
      value: {
        v: 2,
        updatedAt: 1900,
        items: [
          { id: 'u1', phase: 'exit', label: '冲动追高-旧', updatedAt: 1200 },
          { id: 'u2', phase: 'exit', label: '已删标签', updatedAt: 1600 },
          { id: 'u3', phase: 'entry', label: '新远程标签', updatedAt: 1700 },
        ],
        deletedIds: {},
        removedBuiltins: [],
      },
    },
  );
  const ids = mergedTagsBox.value.items.map(i => i.id).sort();
  assert.deepEqual(ids, ['u1', 'u3']);
  assert.equal(mergedTagsBox.value.items.find(i => i.id === 'u1').label, '冲动追高');
  assert.ok(mergedTagsBox.value.removedBuiltins.includes('builtin_old'));

  const syncMerged = PracticeSyncCore.merge(
    {
      sessions: [],
      deleted: {},
      goals: { updatedAt: 1000, value: { focusSym: 'BTC', tf: '1H', forward: 200, sessions: 35, days: 5, minScore: 0 } },
      qbankState: {
        curation: { c1: 'approved' },
        curationUpdatedAt: { c1: 1000 },
        triage: { c1: { priority: 'must', updatedAt: 1000 } },
      },
    },
    {
      sessions: [],
      deleted: {},
      goals: { updatedAt: 2500, value: { focusSym: 'BTC', tf: '15m', forward: 200, sessions: 40, days: 5, minScore: 60 } },
      qbankState: {
        curation: { c1: 'dismissed' },
        curationUpdatedAt: { c1: 2200 },
        triage: { c1: { priority: 'mistake', updatedAt: 2200 } },
      },
    },
  );
  assert.equal(syncMerged.localPrefsUpdates.goals.value.tf, '15m');
  assert.equal(syncMerged.localPrefsUpdates.goals.value.sessions, 40);
  assert.equal(syncMerged.qbankMerged.state.curation.c1, 'dismissed');
  assert.equal(syncMerged.qbankMerged.state.curationUpdatedAt.c1, 2200);
});

test('CryptoDrillCore.updateStopTp validates numeric/directional safety and partial closes preserve initialR0', () => {
  const pf = CryptoDrillCore.createPortfolio({ capital0: 100000 });
  const openRes = pf.openPosition({
    sym: 'BTC', tf: '1H', side: '多', price: 100, t: 1700000000, step: 1,
    capital: 10000, leverage: 5, stop: 95, tp: 120,
  });
  assert.equal(openRes.ok, true);
  const posId = openRes.pos.id;

  // Reject invalid NaN / <= 0 / wrong-side TP / stop above market refPrice
  assert.equal(pf.updateStopTp(posId, { stop: -5, refPrice: 102 }).ok, false);
  assert.equal(pf.updateStopTp(posId, { stop: Number.NaN, refPrice: 102 }).ok, false);
  assert.equal(pf.updateStopTp(posId, { tp: 90, refPrice: 102 }).ok, false);
  assert.equal(pf.updateStopTp(posId, { stop: 105, refPrice: 102 }).ok, false);
  // Valid trailing stop below current refPrice and TP above entry succeeds
  assert.equal(pf.updateStopTp(posId, { stop: 100, tp: 130, refPrice: 104 }).ok, true);

  const c1 = pf.closePosition(posId, { price: 110, t: 1700003600, step: 2, ratio: 0.5, reason: '减仓' });
  assert.equal(c1.ok, true);
  const c2 = pf.closePosition(posId, { price: 120, t: 1700007200, step: 3, ratio: 1, reason: '止盈' });
  assert.equal(c2.ok, true);
  assert.equal(pf.closedTrades.length, 2);
  for (const tr of pf.closedTrades) {
    assert.ok(Number.isFinite(tr.initial_r0) && tr.initial_r0 > 0, `expected positive initial_r0 on leg, got ${tr.initial_r0}`);
  }
});

test('HomeHubCore.computeReviewLoopSummary tracks unaudited queue & 3-stage audit consistency', () => {
  const now = Date.now();
  const sessions = [
    {
      id: 1,
      ts: now - 3600_000,
      startTs: 1700000000,
      mode: 'crypto_intraday',
      sym: 'BTC',
      tf: '1H',
      cond: '完成',
      trades: [
        { pid: 1, symbol: 'BTC', side: '多', entry_ts: 1700000000, exit_ts: 1700003600, pnl_u: 500 },
      ],
    },
    {
      id: 2,
      ts: now - 7200_000,
      startTs: 1700010000,
      mode: 'crypto_intraday',
      sym: 'BTC',
      tf: '15m',
      cond: '完成',
      trades: [
        { pid: 1, symbol: 'BTC', side: '空', entry_ts: 1700010000, exit_ts: 1700013600, pnl_u: 800 },
      ],
      tradeAudits: {
        '1|BTC|1700010000|空': {
          updatedAt: now - 1000,
          completed: true,
          quadrant: 'wr',
          entry: { verdict: 'buy' },
          exits: [{ verdict: 'sell' }],
        },
      },
    },
  ];

  const summary = HomeHubCore.computeReviewLoopSummary(sessions);
  assert.equal(summary.unauditedSessions, 1);
  assert.equal(summary.unauditedPositions, 1);
  assert.equal(summary.latestUnaudited?.id, 1);
  assert.ok(summary.auditProfile && summary.auditProfile.auditedPositions >= 1);
  assert.equal(summary.auditProfile.entryOkPct, 100);
  assert.equal(summary.auditProfile.poisonCount, 1);
});

test('ReviewAuditCore.aggregateAuditStats parses pid-prefixed posKey for symFilter', () => {
  const sessions = [
    {
      id: 9,
      ts: 1700000000000,
      mode: 'crypto_intraday',
      sym: 'BTC+ETH',
      symbols: ['BTC', 'ETH'],
      tf: '1H',
      cond: '完成',
      trades: [
        { pid: 1, sym: 'BTC', side: '多', open_t: 1700000000, exit_t: 1700003600, pnl_u: 600 },
        { pid: 2, sym: 'ETH', side: '空', open_t: 1700001000, exit_t: 1700004600, pnl_u: -300 },
      ],
      tradeAudits: {
        '1|BTC|1700000000|多': {
          posKey: '1|BTC|1700000000|多',
          completed: true,
          entry: { verdict: 'buy' },
        },
        '2|ETH|1700001000|空': {
          posKey: '2|ETH|1700001000|空',
          completed: true,
          entry: { verdict: 'skip' },
        },
      },
    },
  ];
  const btcStats = ReviewAuditCore.aggregateAuditStats(sessions, { symFilter: 'BTC' });
  const ethStats = ReviewAuditCore.aggregateAuditStats(sessions, { symFilter: 'ETH' });
  assert.equal(btcStats.auditedPositions, 1);
  assert.equal(ethStats.auditedPositions, 1);
  assert.equal(btcStats.stages.entry.ok, 1);
  assert.equal(ethStats.stages.entry.bad, 1);
});

test('TagCore.collectPositions attributes multi-symbol crypto_intraday trades to per-trade sym and source=crypto', () => {
  const res = TagCore.collectPositions({
    sessions: [
      {
        id: 77,
        ts: 1700000000000,
        mode: 'crypto_intraday',
        sym: 'BTC+ETH+SOL',
        tf: '15m',
        cond: '完成',
        trades: [
          { pid: 1, sym: 'ETH', side: '多', open_t: 1700000000, exit_t: 1700000900, open_p: 3000, exit_p: 3060, pnl_u: 400, entry_tags: ['突破'] },
          { pid: 2, sym: 'SOL', side: '空', open_t: 1700001000, exit_t: 1700001900, open_p: 150, exit_p: 145, pnl_u: 250, entry_tags: ['均线反压'] },
        ],
      },
    ],
    journal: [],
  });
  const syms = res.closedPositions.map(p => p.sym).sort();
  assert.deepEqual(syms, ['ETH', 'SOL']);
  for (const p of res.closedPositions) {
    assert.equal(p.source, 'crypto');
  }
});

test('build_frontend_bundle CSS minifier preserves descendant combinator space after :is(...)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../tools/build_frontend_bundle.mjs'), 'utf8');
  assert.match(src, /minifyCss/, 'minifyCss should exist in build_frontend_bundle.mjs');
  const minCssPath = path.resolve(__dirname, '../dist/main.min.css');
  if (fs.existsSync(minCssPath)) {
    const css = fs.readFileSync(minCssPath, 'utf8');
    assert.doesNotMatch(css, /:is\([^)]+\)\.[a-zA-Z_-]/, 'minifier must not eat descendant space after :is(...)');
  }
});
