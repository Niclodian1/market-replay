import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HoldingCore = require('../js/holding-core.js');
const QBankCore = require('../js/qbank-core.js');

function loadReplayHelpers() {
  const src = fs.readFileSync(new URL('../js/04-panels.js', import.meta.url), 'utf8');
  const m = src.match(/const REPLAY_SPEEDS = \[[\s\S]*?const ReplayProgress = \(\(\) => \{[\s\S]*?\}\)\(\);/);
  assert.ok(m, '未找到 ReplayProgress 源码段');
  const store = new Map();
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  };
  const win = {};
  let now = 1_700_000_000_000;
  const FakeDate = class extends Date {
    static now() { return now; }
  };
  const fn = Function(
    'localStorage', 'window', 'Date', 'p2', 'inReplay', 'allTimes', 'replayPos',
    'setTimeout', 'clearTimeout',
    `${m[0]}; return { normalizeReplayState, ReplayProgress, _fmtBpDate };`
  );
  const api = fn(
    localStorage, win, FakeDate,
    n => (n < 10 ? '0' + n : '' + n),
    () => false, () => [], () => -1,
    cb => { cb(); return 1; }, () => {}
  );
  return { ...api, store, advanceNow: ms => { now += ms; } };
}

test('normalizeReplayState sanitizes corrupt input, speed, cursors and deduplicates bookmarks', () => {
  const { normalizeReplayState } = loadReplayHelpers();
  assert.deepEqual(normalizeReplayState(null), { v: 1, speed: 1, cursors: {}, bookmarks: [] });
  const res = normalizeReplayState({
    speed: 99,
    cursors: {
      BTC: {
        '1D': { ts: 1710028800, barIdx: 120.7, total: 500, updatedAt: 10 },
        bad: { ts: -5 },
      },
    },
    bookmarks: [
      { sym: 'BTC', tf: '1D', ts: 1710028800, label: '  突破回踩  ', updatedAt: 100 },
      { sym: 'BTC', tf: '1D', ts: 1710028800, label: '重复应被去重', updatedAt: 50 },
      { sym: 'ETH', tf: '1D', ts: 1710115200, label: 'x'.repeat(80), updatedAt: 200 },
      { sym: '', tf: '1D', ts: 1710115200 },
    ],
  });
  assert.equal(res.speed, 1);
  assert.deepEqual(res.cursors, { BTC: { '1D': { ts: 1710028800, barIdx: 120, total: 500, updatedAt: 10 } } });
  assert.equal(res.bookmarks.length, 2);
  assert.equal(res.bookmarks[0].sym, 'ETH');
  assert.equal(res.bookmarks[0].label.length, 60);
  assert.equal(res.bookmarks[1].label, '突破回踩');
});

test('ReplayProgress persists cursors, updates duplicate bookmarks, enforces cap and speed', () => {
  const { ReplayProgress, store, advanceNow } = loadReplayHelpers();
  ReplayProgress.setSpeed(2);
  assert.equal(ReplayProgress.getSpeed(), 2);
  ReplayProgress.setSpeed(3);
  assert.equal(ReplayProgress.getSpeed(), 2);

  ReplayProgress.setCursor('BTC', '1D', 1710028800, 100, 300, true);
  advanceNow(1000);
  ReplayProgress.setCursor('TSLA', '1D', 1796342400, 2000, 4000, true);
  const cursors = ReplayProgress.listCursors();
  assert.deepEqual(cursors.map(c => c.sym), ['TSLA', 'BTC']);

  const r1 = ReplayProgress.addBookmark('BTC', '1D', 1710028800, '首次断点');
  assert.equal(r1.updated, false);
  advanceNow(1000);
  const r2 = ReplayProgress.addBookmark('BTC', '1D', 1710028800, '更新备注');
  assert.equal(r2.updated, true);
  assert.equal(ReplayProgress.listBookmarks('BTC', '1D').length, 1);
  assert.equal(ReplayProgress.listBookmarks('BTC', '1D')[0].label, '更新备注');

  // 重新从 localStorage 读回，校验持久化完整
  ReplayProgress.resetCache();
  assert.equal(ReplayProgress.getSpeed(), 2);
  assert.equal(ReplayProgress.getCursor('BTC', '1D').barIdx, 100);
  assert.equal(ReplayProgress.listBookmarks('BTC', '1D')[0].label, '更新备注');

  assert.equal(ReplayProgress.removeBookmark(r1.item.id), true);
  assert.equal(ReplayProgress.clearCursor('BTC', '1D'), true);
  assert.equal(ReplayProgress.getCursor('BTC', '1D'), null);
  assert.ok(store.has('chan_replay_state_v1'));

  // 上限 200 条
  for (let i = 0; i < 210; i++) {
    advanceNow(10);
    ReplayProgress.addBookmark('AAPL', '1D', 1700000000 + i * 86400, `bp-${i}`);
  }
  assert.equal(ReplayProgress.listBookmarks('AAPL', '1D').length, 200);
  assert.equal(ReplayProgress.listBookmarks('AAPL', '1D')[0].label, 'bp-209');
});

test('HoldingCore & QBankCore accept manual replay spot (opened === closed) and trade cases', () => {
  const DAY = 86400;
  const t0 = Date.UTC(2024, 0, 1) / 1000;
  const bars = Array.from({ length: 180 }, (_, i) => {
    const px = 100 + i * 0.5;
    return [t0 + i * DAY, px, px + 2, px - 1.5, px + 0.4];
  });
  const openIdx = 120;
  const opened = bars[openIdx][0];
  const avg = bars[openIdx][4];
  const spot = HoldingCore.normalize({
    source: 'practice',
    id: `pr-rp-AAPL-1D-${opened}-1`,
    sym: 'AAPL',
    tf: '1D',
    opened,
    closed: opened,
    avg,
    exit: avg,
    dir: 1,
    stop: avg - 3,
    pnl: null,
    entryTags: ['回踩均线'],
    tag: '典型行情',
    note: '缩量回踩 MA20 止跌',
    replaySpot: true,
    replayOrigin: 'manual-spot',
    bars,
  });
  const ex = HoldingCore.exercise(spot);
  assert.equal(ex.past.length, openIdx + 1);
  assert.ok(ex.future.length >= 50);
  const pm = QBankCore.pathMetrics(spot);
  const q = QBankCore.buildQuestion(spot, 'entry', { tag: '典型行情', text: spot.note }, { path: pm });
  assert.equal(q.caseId, spot.id);
  assert.equal(q.answer, '缩量回踩 MA20 止跌');
  const next = QBankCore.scheduleNext(q, 'right');
  assert.equal(next.interval, 7);
});
