import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PG = require('../js/34-practice-goals-core.js');

const utc = (y, m, d, h = 0, mi = 0) => Math.floor(Date.UTC(y, m - 1, d, h, mi) / 1000);
const bjtMs = (y, m, d, h = 12, mi = 0) => Date.UTC(y, m - 1, d, h - 8, mi);

test('DEFAULT_GOALS and normalizeGoals enforce user defaults and clamp invalid values', () => {
  assert.deepEqual(PG.DEFAULT_GOALS, {
    focusSym: 'BTC',
    tf: '15m',
    forward: 200,
    sessions: 35,
    days: 5,
    minScore: 70,
  });

  const norm = PG.normalizeGoals({ focusSym: 'eth', tf: '4H', forward: 100, sessions: 999, days: 0, minScore: -5 });
  assert.equal(norm.focusSym, 'ETH');
  assert.equal(norm.tf, '4H');
  assert.equal(norm.forward, 100);
  assert.equal(norm.sessions, 35); // out of range -> default
  assert.equal(norm.days, 5);
  assert.equal(norm.minScore, 70);

  const mem = new Map();
  const mockStorage = {
    getItem: k => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
  };
  PG.saveGoals({ focusSym: 'ALL', tf: '1H', forward: 300, sessions: 12, days: 6, minScore: 80 }, mockStorage);
  assert.deepEqual(PG.loadGoals(mockStorage), {
    focusSym: 'ALL',
    tf: '1H',
    forward: 300,
    sessions: 12,
    days: 6,
    minScore: 80,
  });
});

test('scoreSession gives 100 (A) for disciplined losing session and ignores PnL', () => {
  const s = {
    cond: '完成',
    steps: 180,
    maxSteps: 200,
    symbols: ['BTC'],
    trades: [
      {
        pid: 1, symbol: 'BTC', entry_ts: utc(2024, 1, 1, 1), exit_ts: utc(2024, 1, 1, 4),
        initial_stop: 42000, r0: 1000, r_final: -1.0, pnl_u: -1000,
        tags: { entry: ['均线回踩(MA20)'], exit: ['触发止损'] },
      },
      {
        pid: 2, symbol: 'BTC', entry_ts: utc(2024, 1, 1, 8), exit_ts: utc(2024, 1, 1, 12),
        initial_stop: 41800, r0: 1000, r_final: -1.2, pnl_u: -1200,
        logic: '前低收回测试',
        tags: { entry: [], exit: ['触发止损'] },
      },
    ],
  };
  const res = PG.scoreSession(s);
  assert.equal(res.watchOnly, false);
  assert.equal(res.nPos, 2);
  assert.equal(res.score, 100);
  assert.equal(res.grade, 'A');
  assert.equal(res.parts.risk.applicable, true);
});

test('scoreSession penalizes missing stops, holding past stop, missing tags, tilt, and quitting', () => {
  // 1) No initial stop -> stop=0, risk not applicable -> 45/75 = 60 (C)
  const noStop = PG.scoreSession({
    cond: '完成',
    steps: 200,
    maxSteps: 200,
    trades: [{ pid: 1, symbol: 'BTC', initial_stop: null, r0: null, r_final: null, pnl_u: 500, tags: { entry: ['突破'], exit: ['目标位止盈'] } }],
  });
  assert.equal(noStop.parts.stop.ratio, 0);
  assert.equal(noStop.parts.risk.applicable, false);
  assert.equal(noStop.score, 60);
  assert.equal(noStop.grade, 'C');

  // 2) Held past stop (-2.5R) -> loses risk weight (25)
  const badRisk = PG.scoreSession({
    cond: '完成',
    steps: 200,
    maxSteps: 200,
    trades: [{ pid: 1, symbol: 'BTC', initial_stop: 40000, r0: 1000, r_final: -2.5, pnl_u: -2500, tags: { entry: ['突破'], exit: ['触发止损'] } }],
  });
  assert.equal(badRisk.parts.risk.ratio, 0);
  assert.equal(badRisk.score, 75);
  assert.equal(badRisk.grade, 'B');

  // 3) Auto-filled exit tag alone does NOT count as entry record
  const exitTagOnly = PG.scoreSession({
    cond: '完成',
    steps: 200,
    maxSteps: 200,
    trades: [{ pid: 1, symbol: 'BTC', initial_stop: 40000, r0: 1000, r_final: 1.5, pnl_u: 1500, tags: { entry: [], exit: ['手动平仓'] } }],
  });
  assert.equal(exitTagOnly.parts.record.ratio, 0);

  // 4) Tilt after 3 consecutive losses (4th entry -> calm 0.5; 5th entry -> calm 0)
  const mkLoss = (pid, h) => ({
    pid, symbol: 'BTC',
    entry_ts: utc(2024, 2, 1, h), exit_ts: utc(2024, 2, 1, h + 1),
    initial_stop: 40000, r0: 500, r_final: -1, pnl_u: -500,
    tags: { entry: ['试单'], exit: ['触发止损'] },
  });
  const tilt1 = PG.scoreSession({
    cond: '完成', steps: 200, maxSteps: 200,
    trades: [mkLoss(1, 1), mkLoss(2, 3), mkLoss(3, 5), mkLoss(4, 7)],
  });
  assert.equal(tilt1.tiltCount, 1);
  assert.equal(tilt1.parts.calm.ratio, 0.5);
  assert.equal(tilt1.score, 95);

  const tilt2 = PG.scoreSession({
    cond: '完成', steps: 200, maxSteps: 200,
    trades: [mkLoss(1, 1), mkLoss(2, 3), mkLoss(3, 5), mkLoss(4, 7), mkLoss(5, 9)],
  });
  assert.equal(tilt2.tiltCount, 2);
  assert.equal(tilt2.parts.calm.ratio, 0);
  assert.equal(tilt2.score, 90);

  // 5) Quit session -> completion 0; early reveal -> proportional
  const quit = PG.scoreSession({
    cond: '放弃', steps: 50, maxSteps: 200,
    trades: [{ pid: 1, symbol: 'BTC', initial_stop: 40000, r0: 500, r_final: 1, pnl_u: 500, tags: { entry: ['突破'] } }],
  });
  assert.equal(quit.parts.completion.ratio, 0);
  assert.equal(quit.score, 80); // 60/75

  const early = PG.scoreSession({
    cond: '完成', steps: 80, maxSteps: 200,
    trades: [{ pid: 1, symbol: 'BTC', initial_stop: 40000, r0: 500, r_final: 1, pnl_u: 500, tags: { entry: ['突破'] } }],
  });
  assert.equal(early.parts.completion.ratio, 0.4);

  // 6) Partial close legs merge into 1 position
  const partial = PG.scoreSession({
    cond: '完成', steps: 200, maxSteps: 200,
    trades: [
      { pid: 7, symbol: 'BTC', entry_ts: utc(2024, 3, 1, 1), exit_ts: utc(2024, 3, 1, 2), partial: true, initial_stop: 40000, r0: 1000, r_final: 1.0, pnl_u: 500, tags: { entry: ['突破'] } },
      { pid: 7, symbol: 'BTC', entry_ts: utc(2024, 3, 1, 1), exit_ts: utc(2024, 3, 1, 4), partial: false, initial_stop: 40000, r0: 500, r_final: 2.0, pnl_u: 1000, tags: { entry: ['突破'] } },
    ],
  });
  assert.equal(partial.nPos, 1);
  assert.equal(partial.score, 100);

  // 7) Watch-only session (0 trades)
  const watch = PG.scoreSession({ cond: '完成', steps: 200, maxSteps: 200, trades: [] });
  assert.equal(watch.watchOnly, true);
  assert.equal(watch.score, null);
  assert.equal(watch.grade, null);
});

test('weeklyProgress respects week boundary, BTC focus filter, valid steps, watch-only, and streak', () => {
  // Reference "now": Wed 2026-12-23 15:00 BJT (Monday of this week is 2026-12-21)
  const nowMs = bjtMs(2026, 12, 23, 15, 0);
  const goodTrade = { pid: 1, symbol: 'BTC', initial_stop: 60000, r0: 500, r_final: 1.2, pnl_u: 600, tags: { entry: ['突破'] } };
  const weakTrade = { pid: 1, symbol: 'BTC', initial_stop: null, r0: null, r_final: null, pnl_u: 100, tags: { entry: [] } }; // stop=0, record=0 -> 25/75 = 33

  const sessions = [
    // Previous week Sunday 23:55 BJT -> NOT in this week, DOES contribute to streak (Sun->Mon->Tue->Wed = 4 days)
    { id: 1, ts: bjtMs(2026, 12, 20, 23, 55), mode: 'crypto_intraday', symbols: ['BTC'], tf: '15m', cond: '完成', steps: 100, maxSteps: 200, trades: [goodTrade] },
    // Monday 00:05 BJT -> IN this week (BTC, score 100)
    { id: 2, ts: bjtMs(2026, 12, 21, 0, 5), mode: 'crypto_intraday', symbols: ['BTC'], tf: '15m', cond: '完成', steps: 200, maxSteps: 200, trades: [goodTrade] },
    // Tuesday BJT -> multi-coin including BTC (counts!), watch-only (counts as session/day, not avgScore)
    { id: 3, ts: bjtMs(2026, 12, 22, 10, 0), mode: 'crypto_intraday', symbols: ['BTC', 'ETH'], tf: '15m', cond: '完成', steps: 60, maxSteps: 200, trades: [] },
    // Wednesday BJT -> BTC score 33
    { id: 4, ts: bjtMs(2026, 12, 23, 9, 0), mode: 'crypto_intraday', symbols: ['BTC'], tf: '15m', cond: '完成', steps: 200, maxSteps: 200, trades: [weakTrade] },
    // ETH-only -> excluded when focusSym === 'BTC'
    { id: 5, ts: bjtMs(2026, 12, 23, 11, 0), mode: 'crypto_intraday', symbols: ['ETH'], tf: '15m', cond: '完成', steps: 200, maxSteps: 200, trades: [goodTrade] },
    // Too few steps (<30) -> excluded
    { id: 6, ts: bjtMs(2026, 12, 23, 12, 0), mode: 'crypto_intraday', symbols: ['BTC'], tf: '15m', cond: '完成', steps: 20, maxSteps: 200, trades: [goodTrade] },
    // Quit session -> excluded
    { id: 7, ts: bjtMs(2026, 12, 23, 13, 0), mode: 'crypto_intraday', symbols: ['BTC'], tf: '15m', cond: '放弃', steps: 100, maxSteps: 200, trades: [goodTrade] },
  ];

  const btcProg = PG.weeklyProgress(sessions, { focusSym: 'BTC', sessions: 3, days: 3, minScore: 60 }, nowMs, { tzOffsetMin: 480 });
  assert.equal(btcProg.weekStartYmd, '2026-12-21');
  assert.equal(btcProg.validSessions, 3);
  assert.equal(btcProg.activeDays, 3);
  assert.equal(btcProg.todayDone, true);
  assert.equal(btcProg.streak, 4); // Sun 20 + Mon 21 + Tue 22 + Wed 23
  assert.equal(btcProg.scoredCount, 2); // watch-only excluded from score average
  assert.equal(btcProg.avgScore, Math.round((100 + 33) / 2)); // 67
  assert.equal(btcProg.allMet, true);

  const allProg = PG.weeklyProgress(sessions, { focusSym: 'ALL', sessions: 35, days: 5, minScore: 70 }, nowMs, { tzOffsetMin: 480 });
  assert.equal(allProg.validSessions, 4); // includes ETH-only session
  assert.equal(allProg.allMet, false);
});

test('pickTodayWindow chooses deterministically inside eligible gap and falls back when gaps are too short', () => {
  const tfSec = 900;
  const domainStart = utc(2020, 1, 1);
  const nowSec = utc(2025, 1, 1);
  const g1 = { startTs: utc(2021, 1, 1), endTs: utc(2021, 6, 1) };
  const g2 = { startTs: utc(2023, 1, 1), endTs: utc(2024, 1, 1) };

  // rng returns 0.9 -> picks larger later gap g2, slot near 90% of usable span
  const seq = [0.9, 0.5];
  let idx = 0;
  const pick = PG.pickTodayWindow({
    coverage: { domainStart, domainEnd: nowSec },
    gaps: [g1, g2],
    tfSec,
    forward: 200,
    pre: 340,
    tail: 60,
    nowSec,
    rng: () => seq[idx++ % seq.length],
  });
  assert.equal(pick.fromGap, true);
  assert.equal(pick.targetStartSec % tfSec, 0);
  assert.ok(pick.targetStartSec >= g2.startTs);
  assert.ok(pick.targetStartSec + 200 * tfSec <= g2.endTs);

  // Empty gaps -> fallback within domain margins
  const fb = PG.pickTodayWindow({
    coverage: { domainStart, domainEnd: nowSec },
    gaps: [],
    tfSec,
    forward: 200,
    pre: 340,
    tail: 60,
    nowSec,
    rng: () => 0.25,
  });
  assert.equal(fb.fromGap, false);
  assert.equal(fb.targetStartSec % tfSec, 0);
  assert.ok(fb.targetStartSec >= domainStart + 356 * tfSec);
  assert.ok(fb.targetStartSec <= nowSec - 276 * tfSec);
});

test('REGIME_TAGS, normalizeRegimeTag, and regimeInfo handle all 9 regimes and 振荡趋势 alias', () => {
  assert.equal(PG.REGIME_TAGS.length, 9);
  assert.deepEqual(PG.REGIME_TAGS.map(r => r.id), [
    '上涨趋势', '上涨转震荡', '上涨转下跌',
    '震荡趋势', '震荡转上涨', '震荡转下跌',
    '下跌趋势', '下跌转震荡', '下跌转上涨',
  ]);
  assert.equal(PG.normalizeRegimeTag('振荡趋势'), '震荡趋势');
  assert.equal(PG.normalizeRegimeTag('  上涨转震荡  '), '上涨转震荡');
  assert.equal(PG.normalizeRegimeTag('未知行情'), '');
  assert.equal(PG.normalizeRegimeTag(''), '');
  assert.equal(PG.normalizeRegimeTag(null), '');

  const info = PG.regimeInfo('振荡趋势');
  assert.equal(info?.id, '震荡趋势');
  assert.equal(info?.group, 'flat');
  assert.equal(PG.regimeInfo('上涨趋势')?.group, 'up');
  assert.equal(PG.regimeInfo('下跌转上涨')?.group, 'down');
  assert.equal(PG.regimeInfo('invalid'), null);
});

test('computeRegimeStats aggregates 9-regime metrics with sym/mode filtering and multi-coin trade isolation', () => {
  const mkTrade = (pid, symbol, pnl_u, r_final) => ({
    pid, symbol,
    entry_ts: utc(2026, 12, 1, pid), exit_ts: utc(2026, 12, 1, pid + 1),
    initial_stop: 60000, r0: 500, r_final, pnl_u,
    tags: { entry: ['均线回踩(MA20)'], exit: ['手动平仓'] },
  });

  const sessions = [
    // Valid crypto BTC session: 上涨趋势 (+1200, 100% WR, +2.4R)
    {
      id: 101, mode: 'crypto_intraday', symbols: ['BTC'], tf: '15m', cond: '完成', steps: 200, maxSteps: 200,
      regimeTag: '上涨趋势', startCapital: 10000, endCapital: 11200,
      trades: [mkTrade(1, 'BTC', 1200, 2.4)],
    },
    // Multi-coin BTC+ETH session with alias '振荡趋势' -> normalized to '震荡趋势'
    {
      id: 102, mode: 'crypto_intraday', symbols: ['BTC', 'ETH'], tf: '15m', cond: '完成', steps: 120, maxSteps: 200,
      regimeTag: '振荡趋势', startCapital: 10000, endCapital: 9800,
      trades: [mkTrade(1, 'BTC', 400, 0.8), mkTrade(2, 'ETH', -600, -1.2)],
    },
    // Practice mode BTC session: 上涨趋势 (-500, 0% WR, -1.0R)
    {
      id: 103, mode: 'standard', symbol: 'BTC', tf: '1D', cond: '完成', steps: 60, maxSteps: 60,
      regimeTag: '上涨趋势', startCapital: 10000, endCapital: 9500,
      trades: [mkTrade(1, 'BTC', -500, -1.0)],
    },
    // Valid unconfirmed session
    {
      id: 104, mode: 'crypto_intraday', symbols: ['BTC'], tf: '15m', cond: '完成', steps: 100, maxSteps: 200,
      startCapital: 10000, endCapital: 10300,
      trades: [mkTrade(1, 'BTC', 300, 0.6)],
    },
    // Aborted session -> excluded from stats
    {
      id: 105, mode: 'crypto_intraday', symbols: ['BTC'], tf: '15m', cond: '放弃', steps: 150, maxSteps: 200,
      regimeTag: '下跌趋势', startCapital: 10000, endCapital: 9000,
      trades: [mkTrade(1, 'BTC', -1000, -2.0)],
    },
  ];

  const rowOf = (stats, tag) => stats.rows.find(r => r.tag === tag);

  const allStats = PG.computeRegimeStats(sessions);
  assert.equal(allStats.totalSessions, 4);
  assert.equal(allStats.confirmedSessions, 3);
  assert.equal(allStats.unconfirmedCount, 1);
  assert.equal(allStats.confirmedPct, 75);

  const upRow = rowOf(allStats, '上涨趋势');
  assert.equal(upRow.sessions, 2);
  assert.equal(upRow.orders, 2);
  assert.equal(upRow.wins, 1);
  assert.equal(upRow.winRate, 50);
  assert.equal(upRow.avgSessionPnl, 350); // (+1200 + -500) / 2
  assert.equal(upRow.avgR, 0.7); // (2.4 - 1.0) / 2
  assert.ok(upRow.avgScore >= 90);

  const rangeRow = rowOf(allStats, '震荡趋势');
  assert.equal(rangeRow.sessions, 1);
  assert.equal(rangeRow.orders, 2); // both BTC & ETH in ALL mode
  assert.equal(rowOf(allStats, '下跌趋势'), undefined); // aborted excluded

  // Filter by symFilter='BTC' -> multi-coin session 102 should ONLY include BTC's +400 trade, not ETH's -600!
  const btcStats = PG.computeRegimeStats(sessions, { symFilter: 'BTC' });
  const btcRange = rowOf(btcStats, '震荡趋势');
  assert.equal(btcRange.sessions, 1);
  assert.equal(btcRange.orders, 1);
  assert.equal(btcRange.winRate, 100);
  assert.equal(btcRange.avgSessionPnl, 400);

  // Filter by modeFilter='crypto'
  const cryptoOnly = PG.computeRegimeStats(sessions, { modeFilter: 'crypto' });
  assert.equal(cryptoOnly.totalSessions, 3);
  assert.equal(rowOf(cryptoOnly, '上涨趋势').sessions, 1);
  assert.equal(rowOf(cryptoOnly, '上涨趋势').winRate, 100);
});

