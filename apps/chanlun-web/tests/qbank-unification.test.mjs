import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MarketShared = require('../js/00-market-shared.js');
globalThis.MarketShared = MarketShared;
const TagRegistry = require('../js/06-tag-registry.js');
globalThis.TagRegistry = TagRegistry;
const TagCore = require('../js/06-tag-core.js');
globalThis.TagCore = TagCore;
const HoldingCore = require('../js/holding-core.js');
globalThis.HoldingCore = HoldingCore;
const QBankCore = require('../js/qbank-core.js');
globalThis.QBankCore = QBankCore;
const ReviewAuditCore = require('../js/36-review-audit-core.js');
globalThis.ReviewAuditCore = ReviewAuditCore;
const PracticeSyncCore = require('../js/06-practice-sync-core.js');
globalThis.PracticeSyncCore = PracticeSyncCore;

test('TagCore: 7 builtin decision scene tags CRUD + restoreDefaultTags', () => {
  const cat = TagCore.createDefaultCatalog();
  const sc = TagCore.getSceneCatalog(cat);
  assert.equal(sc.all.length, 7);
  assert.equal(sc.groups.length, 3);
  assert.deepEqual(sc.groups.map(g => g.label), ['标准买点', '非标入场', '执行与漏单']);

  // Create custom scene tag
  const created = TagCore.createTag(cat, {
    phase: 'scene',
    label: '关键位假破收回',
    group: '标准买点',
    tone: 'cyan',
    desc: '前低扫损收回标准买点',
  });
  assert.equal(created.ok, true);
  assert.equal(TagCore.getSceneCatalog(created.catalog).all.length, 8);

  // Delete a builtin scene tag and verify restoreDefaultTags brings it back
  const delRes = TagCore.deleteTag(created.catalog, 'scene:std_smooth');
  assert.equal(delRes.ok, true);
  assert.equal(TagCore.getSceneCatalog(delRes.catalog).all.some(x => x.id === 'scene:std_smooth'), false);

  const restored = TagCore.restoreDefaultTags(delRes.catalog);
  assert.equal(restored.restored >= 1, true);
  assert.equal(TagCore.getSceneCatalog(restored.catalog).all.some(x => x.id === 'scene:std_smooth'), true);
});

test('HoldingCore & QBankCore: source=trader normalization, manual-only priority, mistake due boost', () => {
  const trCase = HoldingCore.normalize({
    id: 'tr-aoying_1',
    source: 'trader',
    sym: 'BTCUSDT',
    dir: 1,
    opened: 1700000000,
    closed: 1700003600,
    avg: 36500,
    exit: 37200,
    pnl: 700,
    tf: '15m',
    barsStatus: 'none',
    traderRef: { datasetId: 'aoying_2026', trader: '熬鹰', tradeId: 'aoying_1', symbol: 'BTC-USDT-SWAP', tf: '15m' },
  }, { allowNoBars: true });
  assert.equal(trCase.source, 'trader');
  assert.equal(trCase.traderRef.trader, '熬鹰');
  assert.equal(trCase.traderRef.tradeId, 'aoying_1');
  assert.equal(QBankCore.curationStatus(trCase, {}), 'approved');

  // Manual priority strictly accepts only 'core' | 'mistake', never auto-guesses
  assert.equal(QBankCore.normalizeDecisionPriority('core'), 'core');
  assert.equal(QBankCore.normalizeDecisionPriority('mistake'), 'mistake');
  assert.equal(QBankCore.normalizeDecisionPriority('noise'), '');
  assert.equal(QBankCore.normalizeDecisionPriority(''), '');
  assert.equal(QBankCore.normalizeDecisionPriority(null), '');

  // Scene tag normalization & resolution
  const scenes = QBankCore.normalizeSceneTags(['scene:std_smooth', '标准顺滑兑现', 'scene:exec_flaw']);
  assert.ok(scenes.includes('scene:std_smooth'));
  assert.ok(scenes.includes('scene:exec_flaw'));
  const meta = QBankCore.resolveSceneTagMeta('scene:std_washout');
  assert.equal(meta.label, '标准洗盘兑现');

  // dueQuestions puts manual mistake ahead of neutral/core when both due
  const now = Date.now();
  const qNormal = { id: 'q-1', caseId: 'c-1', due: now - 1000, ruleIds: [], history: [], lapses: 0 };
  const qMistake = { id: 'q-2', caseId: 'c-2', due: now - 500, ruleIds: [], history: [], lapses: 0 };
  const ordered = QBankCore.dueQuestions([qNormal, qMistake], now, {
    priorityOf: q => (q.caseId === 'c-2' ? 'mistake' : ''),
  });
  assert.equal(ordered[0].id, 'q-2');

  // scheduleNext records updatedAt
  const graded = QBankCore.scheduleNext(qMistake, 'right', now);
  assert.equal(graded.updatedAt, now);
  assert.equal(graded.reps, 1);
});

test('ReviewAuditCore: objective 200-bar starred helper & backward compatibility with legacy core', () => {
  const s1 = { id: 1, mode: 'crypto_intraday', cond: '完成', startTs: 1700000000, drillEval: { starred: true } };
  const s2 = { id: 2, mode: 'crypto_intraday', cond: '完成', startTs: 1700050000, drillEval: { valueTier: 'core' } };
  const s3 = { id: 3, mode: 'crypto_intraday', cond: '完成', startTs: 1700100000, drillEval: { valueTier: 'mistake' } };
  assert.equal(ReviewAuditCore.isSessionStarred(s1), true);
  assert.equal(ReviewAuditCore.isSessionStarred(s2), true);
  assert.equal(ReviewAuditCore.isSessionStarred(s3), false);

  const starredOnly = ReviewAuditCore.listRepracticeCandidates([s1, s2, s3], { tier: 'starred' });
  assert.deepEqual(starredOnly.map(x => x.session.id).sort(), [1, 2]);
});

test('PracticeSyncCore: 4-module lossless merge (qbank_cases, qbank_state, trader_annotations) + tombstones + idempotency', () => {
  const now = 1766600000000;

  // 1. stripHeavyCase drops heavy arrays
  const slim = PracticeSyncCore.stripHeavyCase({
    id: 'tr-1',
    source: 'trader',
    sym: 'BTCUSDT',
    bars: [[1, 2, 3, 1, 2]],
    minutes: [[1, 2, 3, 1, 2]],
  });
  assert.equal('bars' in slim, false);
  assert.equal('minutes' in slim, false);
  assert.equal(slim.barsStatus, 'none');

  // 2. First-time merge across two devices with distinct cases, edits, tombstones, and trader annotations
  const local = {
    deviceId: 'dev-a',
    sessions: [],
    tombstones: {},
    recent: { updatedAt: 0, items: [] },
    templates: { updatedAt: 0, items: [] },
    sizing: { updatedAt: 0, value: null },
    qbankCases: [
      { id: 'c-live-1', source: 'live', sym: 'BTCUSDT', dir: 1, opened: 1700000000, closed: 1700003600, _editedAt: 1000, bars: [[1, 2, 3, 1, 2]] },
      { id: 'c-del-1', source: 'practice', sym: 'ETHUSDT', dir: -1, opened: 1700000000, closed: 1700003600, _editedAt: 1000 },
    ],
    qbankState: {
      notes: {
        'c-live-1': { valueTier: 'core', sceneTags: ['scene:std_smooth'], text: 'local newer', updatedAt: 5000 },
      },
      curation: { 'c-live-1': 'approved' },
      runs: [{ id: 'c-live-1', at: 100 }],
      triage: { '2026-12-25': 3 },
      tombstones: { cases: {}, questions: { 'q-del': 9000 } },
      questions: [
        { id: 'q-1', caseId: 'c-live-1', kind: 'entry', due: now, reps: 1, history: [{ at: 2000, grade: 'right' }], updatedAt: 2000 },
      ],
      logicTags: ['回踩MA20'],
    },
    traderAnnotations: {
      annotations: {
        'aoying_1': { id: 'aoying_1', qbPriority: 'core', sceneTags: ['scene:std_washout'], note: 'local A', updatedAt: 4000 },
      },
      customEntryTags: ['缩量回踩'],
    },
  };

  const remote = {
    manifest: null,
    sessions: [],
    bucketContents: {},
    extraContents: {},
    tombstones: {},
    recent: { updatedAt: 0, items: [] },
    templates: { updatedAt: 0, items: [] },
    sizing: { updatedAt: 0, value: null },
    qbankCases: [
      { id: 'c-live-1', source: 'live', sym: 'BTCUSDT', dir: 1, opened: 1700000000, closed: 1700003600, _editedAt: 800 },
      { id: 'tr-aoying_1', source: 'trader', sym: 'SOLUSDT', dir: 1, opened: 1700001000, closed: 1700005000, _editedAt: 3000, traderRef: { datasetId: 'aoying_2026', trader: '熬鹰', tradeId: 'aoying_1' } },
    ],
    qbankState: {
      notes: {
        'c-live-1': { valueTier: '', sceneTags: [], text: 'older remote', updatedAt: 1000 },
        'tr-aoying_1': { valueTier: 'mistake', sceneTags: ['scene:nonstd_loss'], text: 'remote mistake', updatedAt: 6000 },
      },
      curation: { 'tr-aoying_1': 'approved' },
      runs: [{ id: 'tr-aoying_1', at: 200 }],
      triage: { '2026-12-25': 5 },
      tombstones: { cases: { 'c-del-1': 5000 }, questions: {} },
      questions: [
        { id: 'q-1', caseId: 'c-live-1', kind: 'entry', due: now + 86400000, reps: 2, history: [{ at: 2000, grade: 'right' }, { at: 7000, grade: 'right' }], updatedAt: 7000 },
        { id: 'q-del', caseId: 'c-live-1', kind: 'exit', due: now, reps: 0, history: [], updatedAt: 3000 },
        { id: 'q-tr-1', caseId: 'tr-aoying_1', kind: 'entry', due: now, reps: 0, history: [], updatedAt: 6000 },
      ],
      logicTags: ['破位反抽'],
    },
    traderAnnotations: {
      annotations: {
        'aoying_1': { id: 'aoying_1', qbPriority: '', sceneTags: [], note: 'older remote', updatedAt: 1000 },
        'aoying_2': { id: 'aoying_2', qbPriority: 'mistake', sceneTags: ['scene:exec_flaw'], note: 'remote B', updatedAt: 5000 },
      },
      customEntryTags: ['趋势线突破'],
    },
  };

  const res = PracticeSyncCore.merge(local, remote, now);
  assert.equal(res.needsPush, true);
  assert.ok(res.patchFiles[PracticeSyncCore.QBANK_CASES_FILE]);
  assert.ok(res.patchFiles[PracticeSyncCore.QBANK_STATE_FILE]);
  assert.ok(res.patchFiles[PracticeSyncCore.TRADER_ANN_FILE]);

  // Deleted case c-del-1 dropped by remote tombstone; c-live-1 & tr-aoying_1 both preserved without bars
  assert.deepEqual(res.qbankMerged.cases.map(c => c.id), ['c-live-1', 'tr-aoying_1']);
  assert.equal('bars' in res.qbankMerged.cases[0], false);

  // Notes merged per-id by updatedAt
  assert.equal(res.qbankMerged.state.notes['c-live-1'].valueTier, 'core');
  assert.equal(res.qbankMerged.state.notes['tr-aoying_1'].valueTier, 'mistake');

  // Questions: q-1 took newer remote (reps=2), q-del tombstoned by local (9000 >= 3000), q-tr-1 kept
  assert.deepEqual(res.qbankMerged.state.questions.map(q => q.id), ['q-1', 'q-tr-1']);
  assert.equal(res.qbankMerged.state.questions[0].reps, 2);
  assert.equal(res.qbankMerged.state.triage['2026-12-25'], 5);
  assert.deepEqual(res.qbankMerged.state.logicTags, ['回踩MA20', '破位反抽']);

  // Trader annotations merged per-id by updatedAt
  assert.equal(res.traderMerged.annotations['aoying_1'].qbPriority, 'core');
  assert.equal(res.traderMerged.annotations['aoying_2'].qbPriority, 'mistake');
  assert.deepEqual(res.traderMerged.customEntryTags, ['缩量回踩', '趋势线突破']);

  // 3. Idempotent second sync produces zero patchFiles!
  const syncedRemote = {
    manifest: res.manifest,
    sessions: [],
    bucketContents: {},
    extraContents: {
      [PracticeSyncCore.QBANK_CASES_FILE]: res.patchFiles[PracticeSyncCore.QBANK_CASES_FILE].content,
      [PracticeSyncCore.QBANK_STATE_FILE]: res.patchFiles[PracticeSyncCore.QBANK_STATE_FILE].content,
      [PracticeSyncCore.TRADER_ANN_FILE]: res.patchFiles[PracticeSyncCore.TRADER_ANN_FILE].content,
    },
    qbankCases: res.qbankMerged.cases,
    qbankState: res.qbankMerged.state,
    traderAnnotations: { annotations: res.traderMerged.annotations, customEntryTags: res.traderMerged.customEntryTags },
    tombstones: res.tombstones,
    recent: res.manifest.recent,
    templates: res.manifest.templates,
    sizing: res.manifest.sizing,
  };
  const syncedLocal = {
    ...local,
    qbankCases: res.qbankMerged.cases,
    qbankState: res.qbankMerged.state,
    traderAnnotations: { annotations: res.traderMerged.annotations, customEntryTags: res.traderMerged.customEntryTags },
  };
  const res2 = PracticeSyncCore.merge(syncedLocal, syncedRemote, now + 1000);
  assert.equal(res2.needsPush, false);
  assert.equal(res2.qbankMerged.changedLocal, false);
  assert.equal(res2.traderMerged.changedLocal, false);

  // 4. Backward compatibility: legacy merge with no QBank/Trader omits extraShards cleanly
  const legacyRes = PracticeSyncCore.merge({ sessions: [] }, { sessions: [] }, now);
  assert.equal('extraShards' in legacyRes.manifest, false);
  assert.equal(legacyRes.qbankMerged, null);
  assert.equal(legacyRes.traderMerged, null);
});

test('HoldingCore.fromSessions: harvests session.missedSpots with deterministic dedupe IDs & spotKind', () => {
  const baseTs = 1760000000;
  const bars = [];
  for (let i = 0; i < 40; i++) {
    const p = 60000 + i * 100;
    bars.push([baseTs + i * 3600, p, p + 80, p - 60, p + 40, 100]);
  }
  const ses = {
    id: 7788,
    cond: '完成',
    mode: 'crypto_intraday',
    sym: 'BTC',
    tf: '1H',
    trades: [],
    missedSpots: [
      { id: 'ms-abc1', sym: 'BTC', tf: '1H', ts: bars[20][0], price: bars[20][4], kind: 'missed', side: '多', note: '二买缩量回踩犹豫漏单' },
      { id: 'ms-xyz2', sym: 'ETH', tf: '1H', ts: bars[25][0], price: 3250, kind: 'good_skip', side: '空', note: '前高插针成功忍手' },
    ],
    research: { barsBySym: { BTC: bars } },
  };
  const harvested = HoldingCore.fromSessions([ses]);
  assert.equal(harvested.length, 2);

  const miss = harvested.find(c => c.id === 'pr-spot-7788-ms-abc1');
  assert.ok(miss, 'missed spot uses deterministic pr-spot-{sessionId}-{spotId} id');
  assert.equal(miss.replaySpot, true);
  assert.equal(miss.spotKind, 'missed');
  assert.equal(miss.dir, 1);
  assert.equal(miss.barsStatus, 'ready');
  assert.ok(miss.bars.length >= 20);
  assert.match(miss.note, /^\[踏空漏单\]/);

  const skip = harvested.find(c => c.id === 'pr-spot-7788-ms-xyz2');
  assert.ok(skip, 'good_skip without cached bars falls back cleanly to allowNoBars');
  assert.equal(skip.replaySpot, true);
  assert.equal(skip.spotKind, 'good_skip');
  assert.equal(skip.dir, -1);
  assert.equal(skip.barsStatus, 'none');
  assert.match(skip.note, /^\[精彩忍手\]/);
});

