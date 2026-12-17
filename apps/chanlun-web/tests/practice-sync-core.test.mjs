// tests/practice-sync-core.test.mjs — GitHub Private Gist 练习云同步纯合并引擎单测
import { test } from 'node:test';
import assert from 'node:assert/strict';
import PracticeSyncCore from '../js/06-practice-sync-core.js';

const mkSession = (id, overrides = {}) => ({
  id,
  ts: overrides.ts ?? id,
  savedAt: overrides.savedAt ?? id,
  sym: 'BTC',
  tf: '1D',
  cond: '完成',
  pnl: 120,
  flag: false,
  trades: [{ side: '多', pnl_u: 120 }],
  marks: [],
  curve: [{ step: 0, eq: 100000 }, { step: 5, eq: 100120 }],
  research: { schema: 2, mode: 'classic', bars: [[1700000000, 1, 2, 0.5, 1.5, 10]], decisions: [], events: [] },
  ...overrides,
});

const T_DEC = Date.UTC(2026, 11, 10, 8, 0, 0);
const T_NOV = Date.UTC(2026, 10, 5, 8, 0, 0);

test('packSession: 剥离 market 缓存与 research.bars，保留研究结构与交易明细', () => {
  const s = mkSession(T_DEC, { market: { symbol: 'BTC', candles: [[1, 2, 3, 4, 5]] }, openPositions: [{ id: 1 }] });
  const packed = PracticeSyncCore.packSession(s);
  assert.equal('market' in packed, false);
  assert.equal('openPositions' in packed, false);
  assert.deepEqual(packed.research.bars, []);
  assert.equal(packed.research.schema, 2);
  assert.equal(packed.trades.length, 1);
  assert.equal(PracticeSyncCore.bucketOf(packed), '2026-12');
});

test('merge: 跳过进行中会话，双端互不重叠局自动取并集并按月分片', () => {
  const local = {
    deviceId: 'dev-a',
    sessions: [mkSession(T_DEC), mkSession(T_DEC + 1, { cond: '进行中' })],
    tombstones: {},
    recent: { updatedAt: 200, items: [{ sym: 'BTC', tf: '1D', ts: 100 }] },
    templates: { updatedAt: 200, items: [{ id: 't1', name: '突破', entry: ['均线突破(MA20)'], pattern: [] }] },
    sizing: { updatedAt: 200, value: { leverage: 5, expect: '短线' } },
  };
  const remote = {
    manifest: null,
    sessions: [mkSession(T_NOV, { sym: 'ETH' })],
    bucketContents: {},
    tombstones: {},
    recent: { updatedAt: 100, items: [{ sym: 'ETH', tf: '1D', ts: 200 }, { sym: 'BTC', tf: '1D', ts: 100 }] },
    templates: { updatedAt: 0, items: [] },
    sizing: { updatedAt: 0, value: null },
  };
  const res = PracticeSyncCore.merge(local, remote, 1000);
  assert.equal(res.stats.total, 2);
  assert.equal(res.stats.pulled, 1);
  assert.equal(res.stats.pushed, 1);
  assert.equal(res.toWriteLocal.length, 1);
  assert.equal(res.toWriteLocal[0].sym, 'ETH');
  assert.ok(res.patchFiles['sessions_2026_11.json']?.content);
  assert.ok(res.patchFiles['sessions_2026_12.json']?.content);
  assert.ok(res.patchFiles['manifest.json']?.content);
  // recent 合并去重且较新在前
  assert.deepEqual(res.manifest.recent.items.map(x => x.sym), ['BTC', 'ETH']);
  assert.equal(res.localPrefsUpdates.recent.items.length, 2);
  assert.equal(res.localPrefsUpdates.templates, undefined);
  assert.equal(res.manifest.templates.items[0].name, '突破');
  assert.equal(res.manifest.sizing.value.expect, '短线');
});

test('merge: 同局冲突以 savedAt 较新为准（例如另一端标星错题），完全一致时 0 PATCH', () => {
  const sOld = mkSession(T_DEC, { savedAt: 1000, flag: false });
  const sNew = mkSession(T_DEC, { savedAt: 2000, flag: true });
  const init = PracticeSyncCore.merge(
    { deviceId: 'dev-b', sessions: [sNew], tombstones: {} },
    { manifest: null, sessions: [], bucketContents: {}, tombstones: {} },
    2000,
  );
  const remote = {
    manifest: init.manifest,
    sessions: [sNew],
    bucketContents: init.bucketFiles,
    tombstones: init.tombstones,
    recent: init.manifest.recent,
    templates: init.manifest.templates,
    sizing: init.manifest.sizing,
  };
  // dev-a 持旧版 → 拉取标星新版，且无需再 PATCH 远端
  const resA = PracticeSyncCore.merge({ deviceId: 'dev-a', sessions: [sOld], tombstones: {} }, remote, 3000);
  assert.equal(resA.toWriteLocal.length, 1);
  assert.equal(resA.toWriteLocal[0].flag, true);
  assert.equal(resA.needsPush, false);
  assert.equal(Object.keys(resA.patchFiles).length, 0);
});

test('merge: 删除墓碑阻止已清零局复活，撤销清零（新 savedAt）则正确恢复，空分片自动删除', () => {
  const s1 = mkSession(T_DEC, { savedAt: 1000 });
  const s2 = mkSession(T_DEC + 50, { savedAt: 1000 });
  const init = PracticeSyncCore.merge(
    { deviceId: 'dev-a', sessions: [s1, s2], tombstones: {} },
    { manifest: null, sessions: [], bucketContents: {}, tombstones: {} },
    1000,
  );
  // dev-a 在 t=5000 清零两局
  const cleared = PracticeSyncCore.merge(
    { deviceId: 'dev-a', sessions: [], tombstones: { [s1.id]: 5000, [s2.id]: 5000 } },
    { manifest: init.manifest, sessions: [s1, s2], bucketContents: init.bucketFiles, tombstones: {} },
    5000,
  );
  assert.equal(cleared.stats.total, 0);
  assert.equal(cleared.patchFiles['sessions_2026_12.json'], null, '清空的月度分片应传 null 以在 Gist 中删除');

  // dev-b 离线持有 s1/s2（savedAt=1000），同步后被远端墓碑删除，不会复活
  const syncB = PracticeSyncCore.merge(
    { deviceId: 'dev-b', sessions: [s1, s2], tombstones: {} },
    { manifest: cleared.manifest, sessions: [], bucketContents: {}, tombstones: cleared.tombstones },
    6000,
  );
  assert.deepEqual(syncB.toDeleteLocal.sort(), [s1.id, s2.id].sort());
  assert.equal(syncB.stats.total, 0);

  // dev-a 在 t=7000 撤销清零恢复 s1（savedAt=7000 > 5000）→ s1 复活并清除墓碑
  const revived = PracticeSyncCore.merge(
    { deviceId: 'dev-a', sessions: [{ ...s1, savedAt: 7000 }], tombstones: { [s1.id]: 5000, [s2.id]: 5000 } },
    { manifest: cleared.manifest, sessions: [], bucketContents: {}, tombstones: cleared.tombstones },
    7000,
  );
  assert.equal(revived.stats.total, 1);
  assert.equal(revived.tombstones[String(s1.id)], undefined);
  assert.equal(revived.tombstones[String(s2.id)], 5000);
});

test('merge: 仅修改当月分片，历史月份分片哈希不变时不重复上传', () => {
  const sNov = mkSession(T_NOV, { savedAt: 100 });
  const sDec = mkSession(T_DEC, { savedAt: 200 });
  const init = PracticeSyncCore.merge(
    { deviceId: 'dev-a', sessions: [sNov], tombstones: {} },
    { manifest: null, sessions: [], bucketContents: {}, tombstones: {} },
    100,
  );
  const next = PracticeSyncCore.merge(
    { deviceId: 'dev-a', sessions: [sNov, sDec], tombstones: {} },
    { manifest: init.manifest, sessions: [sNov], bucketContents: init.bucketFiles, tombstones: {} },
    200,
  );
  assert.equal(next.patchFiles['sessions_2026_11.json'], undefined);
  assert.ok(next.patchFiles['sessions_2026_12.json']?.content);
  assert.ok(next.patchFiles['manifest.json']?.content);
});

test('encodePairingCode / parseCredentialInput: 往返与异常校验', () => {
  const tok = 'ghp_1234567890abcdefghijklmnopQRSTUV';
  const gid = '0123456789abcdef0123456789abcdef';
  const code = PracticeSyncCore.encodePairingCode(tok, gid);
  assert.ok(code.startsWith('CLSYNC1:'));
  const parsed = PracticeSyncCore.parseCredentialInput(code);
  assert.deepEqual(parsed, { token: tok, gistId: gid, fromPairing: true });

  const bare = PracticeSyncCore.parseCredentialInput(tok);
  assert.deepEqual(bare, { token: tok, gistId: null, fromPairing: false });

  assert.throws(() => PracticeSyncCore.parseCredentialInput(''));
  assert.throws(() => PracticeSyncCore.parseCredentialInput('short'));
  assert.throws(() => PracticeSyncCore.parseCredentialInput('CLSYNC1:!!!broken!!!'));
  assert.throws(() => PracticeSyncCore.encodePairingCode(tok, ''));
});

test('merge: 可选 tags 标签目录按 LWW 合并且双方缺失时不触发多余 manifest 变更', () => {
  const init = PracticeSyncCore.merge(
    { deviceId: 'dev-a', sessions: [], tombstones: {} },
    { manifest: null, sessions: [], bucketContents: {}, tombstones: {} },
    100,
  );
  assert.equal(init.manifest.tags, undefined);

  const noop = PracticeSyncCore.merge(
    { deviceId: 'dev-a', sessions: [], tombstones: {}, tags: { updatedAt: 0, value: null } },
    { manifest: init.manifest, sessions: [], bucketContents: {}, tombstones: {} },
    200,
  );
  assert.equal(noop.needsPush, false);
  assert.equal(noop.localPrefsUpdates.tags, undefined);

  const localCat = { schema: 1, updatedAt: 300, items: [{ id: 'x1', phase: 'exit', label: '自定义A' }], removedBuiltins: [] };
  const push = PracticeSyncCore.merge(
    { deviceId: 'dev-a', sessions: [], tombstones: {}, tags: { updatedAt: 300, value: localCat } },
    { manifest: init.manifest, sessions: [], bucketContents: {}, tombstones: {} },
    300,
  );
  assert.equal(push.needsPush, true);
  assert.equal(push.manifest.tags.updatedAt, 300);

  const remoteCat = { schema: 1, updatedAt: 500, items: [{ id: 'x1', phase: 'exit', label: '自定义A' }, { id: 'x2', phase: 'entry', label: '自定义B' }], removedBuiltins: [] };
  const pull = PracticeSyncCore.merge(
    { deviceId: 'dev-a', sessions: [], tombstones: {}, tags: { updatedAt: 300, value: localCat } },
    { manifest: { ...push.manifest, tags: { updatedAt: 500, value: remoteCat } }, sessions: [], bucketContents: {}, tombstones: {}, tags: { updatedAt: 500, value: remoteCat } },
    600,
  );
  assert.equal(pull.localPrefsUpdates.tags.updatedAt, 500);
  assert.equal(pull.localPrefsUpdates.tags.value.items.length, 2);
});
