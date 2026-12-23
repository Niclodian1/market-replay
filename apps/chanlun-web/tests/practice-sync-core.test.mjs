// tests/practice-sync-core.test.mjs — GitHub Private Gist 练习云同步纯合并引擎与网络容错单测
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import MarketShared from '../js/00-market-shared.js';
import PracticeSyncCore from '../js/06-practice-sync-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SYNC_UI_SRC = fs.readFileSync(path.resolve(HERE, '../js/06-practice-sync.js'), 'utf8');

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

test('packSession: 兼容对象格式 K 线、容忍 null/0 收盘脏数据、截断高频 stub 上限且异常不崩溃', () => {
  const objBars = Array.from({ length: 30 }, (_, i) => ({
    time: 1700000000 + i * 86400,
    open: 100 + i,
    high: 102 + i,
    low: 99 + i,
    close: 101 + i,
    volume: 1000,
  }));
  const dirtyBars = [
    null,
    [1700000000, 100, 102, 99, 0], // 0 收盘价
    undefined,
    ...objBars.slice(3, 18),
    { time: 1700000000 + 20 * 86400, open: 120, high: 125, low: 118, close: 122 },
  ];

  // 对象 K 线 + 高频 60 笔交易 + 60 笔决策 → byTrade/byDecision 各封顶 40
  const manyTrades = Array.from({ length: 60 }, (_, i) => ({
    pid: i + 1,
    symbol: 'BTC',
    tf: '1D',
    side: '多',
    entry_ts: objBars[10 + (i % 15)].time,
    pnl_u: 10,
  }));
  const manyDecs = Array.from({ length: 60 }, (_, i) => ({
    id: `d-${i}`,
    choice: i % 2 ? 'wait' : 'skip',
    side: '多',
    barTime: objBars[10 + (i % 15)].time,
  }));
  const packedHighFreq = PracticeSyncCore.packSession(mkSession(T_DEC, {
    trades: manyTrades,
    research: { schema: 2, bars: objBars, decisions: manyDecs, events: [] },
  }));
  assert.deepEqual(packedHighFreq.research.bars, []);
  assert.equal(Object.keys(packedHighFreq.research.featureStub.byTrade).length, 40);
  assert.equal(Object.keys(packedHighFreq.research.featureStub.byDecision).length, 40);

  // 含 null / 0 收盘脏数据绝不抛错
  const packedDirty = PracticeSyncCore.packSession(mkSession(T_DEC + 1, {
    trades: [{ pid: 1, symbol: 'BTC', tf: '1D', side: '多', entry_ts: 1700000000 + 20 * 86400, pnl_u: 5 }],
    research: { schema: 2, bars: dirtyBars, decisions: [], events: [] },
  }));
  assert.deepEqual(packedDirty.research.bars, []);
  assert.ok(packedDirty.research.featureStub?.byTrade);

  // 即使 RetrievalCore.extractCompactFeatureStub 抛异常，packSession 仍安全降级且不阻断同步
  const prevRC = globalThis.RetrievalCore;
  globalThis.RetrievalCore = {
    extractCompactFeatureStub() { throw new Error('boom'); },
  };
  try {
    const packedErr = PracticeSyncCore.packSession(mkSession(T_DEC + 2, {
      trades: [{ pid: 1, symbol: 'BTC', tf: '1D', side: '多', entry_ts: objBars[15].time, pnl_u: 5 }],
      research: { schema: 2, bars: objBars, decisions: [], events: [] },
    }));
    assert.deepEqual(packedErr.research.bars, []);
    assert.ok(packedErr.research.featureStub?.byTrade, 'RetrievalCore 异常时应回退 _fallbackStub');
  } finally {
    if (prevRC === undefined) delete globalThis.RetrievalCore;
    else globalThis.RetrievalCore = prevRC;
  }
});

test('merge: 不对仅存在于 manifest 但远端 bucketContents 缺失的幽灵分片发 null 删除（避免 Gist 422）', () => {
  const sDec = mkSession(T_DEC, { savedAt: 1000 });
  const res = PracticeSyncCore.merge(
    { deviceId: 'dev-a', sessions: [sDec], tombstones: {} },
    {
      manifest: {
        format: PracticeSyncCore.FORMAT,
        schema: PracticeSyncCore.SCHEMA,
        buckets: {
          '2025-01': { count: 1, maxSavedAt: 500, hash: 'deadbeef' }, // 幽灵分片：远端文件实际已不存在
          '2026-12': { count: 1, maxSavedAt: 1000, hash: '00000000' },
        },
        tombstones: {},
      },
      sessions: [],
      bucketContents: {
        '2026-12': '[]', // 远端实际只有 2026-12
      },
      tombstones: {},
    },
    2000,
  );
  assert.equal('sessions_2025_01.json' in res.patchFiles, false, '不得向远端不存在的文件发 null');
  assert.ok(res.patchFiles['sessions_2026_12.json']?.content);
});

function createSyncHarness({ storedCfg, localSessions = [], fetchImpl, online = true }) {
  const ls = new Map();
  if (storedCfg) ls.set('chanlun.gist.sync.v1', JSON.stringify(storedCfg));
  const localStore = new Map(localSessions.map(s => [s.id, s]));
  const putCalls = [];
  const warnCalls = [];
  const toasts = [];
  const fetchCalls = [];

  const sandbox = {
    console: {
      warn: (...args) => warnCalls.push(args),
      error: (...args) => warnCalls.push(args),
      log: () => {},
    },
    URL,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    setTimeout,
    clearTimeout,
    navigator: { onLine: online },
    localStorage: {
      getItem: k => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => ls.set(k, String(v)),
      removeItem: k => ls.delete(k),
    },
    document: {
      getElementById: () => null,
      querySelector: () => null,
      addEventListener: () => {},
      visibilityState: 'visible',
    },
    PracticeStore: {
      ready: Promise.resolve(),
      getAllFull: async () => [...localStore.values()],
      list: () => [...localStore.values()],
      put: async (row, opts) => {
        putCalls.push({ row, opts });
        localStore.set(row.id, row);
      },
      remove: async id => { localStore.delete(id); },
      onChange: () => {},
    },
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      return fetchImpl(url, init);
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {};
  sandbox.PracticeSyncCore = PracticeSyncCore;
  sandbox.MarketShared = MarketShared;
  sandbox.showToast = (msg, tone) => toasts.push({ msg, tone });

  vm.runInNewContext(SYNC_UI_SRC, sandbox, { filename: '06-practice-sync.js' });
  return { PracticeSync: sandbox.PracticeSync, fetchCalls, putCalls, warnCalls, toasts, localStore };
}

test('06-practice-sync.js: truncated 大文件分片使用零预检简单 GET 拉取 raw_url，并保留本机 bars 与 barsBySym', async () => {
  const token = 'ghp_1234567890abcdefghijklmnopQRSTUV';
  const gistId = '0123456789abcdef0123456789abcdef';
  const rawUrl = 'https://gist.githubusercontent.com/alice/0123456789abcdef0123456789abcdef/raw/commitsha999/sessions_2026_12.json';

  const localCrypto = mkSession(T_DEC, {
    savedAt: 1000,
    mode: 'crypto_intraday',
    flag: false,
    research: {
      schema: 2,
      mode: 'crypto_intraday',
      bars: [[1700000000, 100, 105, 99, 104, 500]],
      barsBySym: {
        BTC: [[1700000000, 70000, 71000, 69500, 70800, 1200]],
        ETH: [[1700000000, 3500, 3580, 3480, 3550, 900]],
      },
      decisions: [],
      events: [],
    },
  });
  const remoteUpdated = PracticeSyncCore.packSession({ ...localCrypto, savedAt: 3000, flag: true });
  const remoteExtra = PracticeSyncCore.packSession(mkSession(T_DEC + 100, { savedAt: 3000, sym: 'SOL' }));
  const remoteBucketText = JSON.stringify([remoteExtra, remoteUpdated]);
  const manifest = {
    format: PracticeSyncCore.FORMAT,
    schema: PracticeSyncCore.SCHEMA,
    updatedAt: 3000,
    deviceId: 'dev-remote',
    buckets: { '2026-12': { count: 2, maxSavedAt: 3000, hash: PracticeSyncCore.fnv1aHex(remoteBucketText) } },
    tombstones: {},
    recent: { updatedAt: 0, items: [] },
    templates: { updatedAt: 0, items: [] },
    sizing: { updatedAt: 0, value: null },
  };

  const h = createSyncHarness({
    storedCfg: { token, gistId, deviceId: 'dev-local', dirty: false },
    localSessions: [localCrypto],
    fetchImpl: async (url) => {
      if (url === `https://api.github.com/gists/${gistId}`) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json', etag: '"e1"' }),
          json: async () => ({
            id: gistId,
            html_url: `https://gist.github.com/${gistId}`,
            files: {
              'manifest.json': { truncated: false, content: JSON.stringify(manifest) },
              'sessions_2026_12.json': {
                filename: 'sessions_2026_12.json',
                truncated: true,
                content: '[{"truncated":true',
                raw_url: rawUrl,
              },
            },
          }),
        };
      }
      if (url === rawUrl) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/plain; charset=utf-8' }),
          text: async () => remoteBucketText,
        };
      }
      throw new Error('Unexpected fetch url: ' + url);
    },
  });

  const res = await h.PracticeSync.syncNow({ force: true, silent: false });
  assert.equal(res.ok, true);
  assert.equal(res.stats.total, 2);
  assert.equal(res.stats.pulled, 2);

  // 严格校验 raw_url 请求绝无任何自定义头、绝无 Authorization、绝无 cache:'no-store'（彻底零 OPTIONS 预检）
  const rawCall = h.fetchCalls.find(c => c.url === rawUrl);
  assert.ok(rawCall, '应对 truncated 分片发起 raw_url 请求');
  assert.equal(rawCall.init.method, 'GET');
  assert.equal(rawCall.init.mode, 'cors');
  assert.equal(rawCall.init.credentials, 'omit');
  assert.equal(rawCall.init.headers, undefined, 'gist.githubusercontent.com 严禁附带任何 headers');
  assert.equal(rawCall.init.cache, undefined, 'raw_url 自带不可变 SHA，不得传 cache 选项');

  // 校验本机 research.bars 与加密多币 research.barsBySym 均被完整保留
  const writtenCrypto = h.localStore.get(T_DEC);
  assert.equal(writtenCrypto.flag, true, '应应用远端较新的 flag 更新');
  assert.equal(writtenCrypto.research.bars.length, 1, '应保留本机 research.bars');
  assert.ok(writtenCrypto.research.barsBySym?.BTC?.length === 1 && writtenCrypto.research.barsBySym?.ETH?.length === 1, '应保留本机加密复盘 research.barsBySym');
});

test('06-practice-sync.js: 非 ASCII Token 立即报错且不发请求，HTTP 403/422 透出真实错误且日志永不泄露 Token', async () => {
  const badToken = 'ghp_1234567890abcdefghij\u200B';
  const gistId = '0123456789abcdef0123456789abcdef';

  // 1) 非 ASCII 隐藏字符 Token → 不触发 fetch，直接返回明确提示
  const hBad = createSyncHarness({
    storedCfg: { token: badToken, gistId, deviceId: 'dev-a' },
    fetchImpl: async () => { throw new Error('should not be called'); },
  });
  const rBad = await hBad.PracticeSync.syncNow({ force: true, silent: false });
  assert.equal(hBad.fetchCalls.length, 0);
  assert.match(rBad.error.message, /无效空白或隐藏字符/);
  assert.throws(() => PracticeSyncCore.parseCredentialInput(badToken), /无效空白或隐藏字符/);

  // 2) HTTP 403 Fine-grained Token 缺权限 → 透出 GitHub message，console.warn 绝不含 token
  const secretToken = 'ghp_SUPERSECRETTOKENVALUE1234567890';
  const h403 = createSyncHarness({
    storedCfg: { token: secretToken, gistId, deviceId: 'dev-a' },
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      headers: new Headers({ 'content-type': 'application/json', 'x-ratelimit-remaining': '4999' }),
      json: async () => ({ message: 'Resource not accessible by personal access token' }),
    }),
  });
  const r403 = await h403.PracticeSync.syncNow({ force: true, silent: false });
  assert.match(r403.error.message, /Fine-grained Token/);
  assert.match(r403.error.message, /Resource not accessible/);
  assert.equal(JSON.stringify(h403.warnCalls).includes(secretToken), false, 'console.warn 绝不可泄露 Token');
});

