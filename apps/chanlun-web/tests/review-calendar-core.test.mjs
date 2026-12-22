import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Cal = require('../js/33-review-calendar-core.js');

// Fixed UTC+8 offset (+480 min) for deterministic calendar date tests regardless of host TZ
const TZ = 480;
const utc8Ms = (y, m, d, hh = 12, mm = 0) => Date.UTC(y, m - 1, d, hh - 8, mm, 0);

test('ReviewCalendarCore: aggregates all-symbols vs isolates single-symbol on multi-symbol crypto drill sessions', () => {
  const sessions = [
    // Dec 10: Single-symbol BTC trainer session (2 closed positions: +400, -100 => +300, 1W/2 = 50%)
    {
      id: 1001,
      ts: utc8Ms(2026, 12, 10, 10, 30),
      sym: 'BTC',
      tf: '1D',
      cond: '完成',
      pnl: 300,
      durSec: 180,
      trades: [
        { trade_id: 'tr-1', pid: 1, sym: 'BTC', tf: '1D', side: '多', entry_ts: 1, exit_ts: 2, capital: 10000, pnl_u: 400, ratio: 1 },
        { trade_id: 'tr-2', pid: 2, sym: 'BTC', tf: '1D', side: '空', entry_ts: 3, exit_ts: 4, capital: 10000, pnl_u: -100, ratio: 1 },
      ],
    },
    // Dec 10: Multi-symbol BTC+ETH+SOL crypto drill session (BTC +600 1W/1, ETH -300 0W/1, SOL 0 trades => total +300, 1W/2)
    {
      id: 1002,
      ts: utc8Ms(2026, 12, 10, 15, 15),
      mode: 'crypto_intraday',
      sym: 'BTC+ETH+SOL',
      symbols: ['BTC', 'ETH', 'SOL'],
      tf: '1H',
      cond: '完成',
      pnl: 300,
      durSec: 420,
      trades: [
        // Partial close + final close on BTC pid 10 => merged into 1 completed position (+200 + 400 = +600)
        { trade_id: 'tr-10a', pid: 10, sym: 'BTC', tf: '1H', side: '多', entry_ts: 10, exit_ts: 11, capital: 5000, pnl_u: 200, ratio: 0.5, partial: true },
        { trade_id: 'tr-10b', pid: 10, sym: 'BTC', tf: '1H', side: '多', entry_ts: 10, exit_ts: 12, capital: 5000, pnl_u: 400, ratio: 1, partial: false },
        { trade_id: 'tr-11', pid: 11, sym: 'ETH', tf: '1H', side: '空', entry_ts: 13, exit_ts: 14, capital: 8000, pnl_u: -300, ratio: 1, partial: false },
      ],
    },
    // Dec 10: Abandoned BTC session — must NOT pollute reviewCount/pnl/winRate, only abortedCount
    {
      id: 1003,
      ts: utc8Ms(2026, 12, 10, 19, 0),
      sym: 'BTC',
      tf: '1D',
      cond: '放弃',
      pnl: -9999,
      trades: [
        { trade_id: 'tr-ab', pid: 99, sym: 'BTC', tf: '1D', side: '多', entry_ts: 50, exit_ts: 51, capital: 10000, pnl_u: -9999, ratio: 1 },
      ],
    },
  ];

  // 1) All-symbols aggregate
  const dsAll = Cal.buildCalendarDataset(sessions, [], { symFilter: 'ALL', tzOffsetMin: TZ });
  const d10 = dsAll.daysByYmd['2026-12-10'];
  assert.equal(d10.reviewCount, 2);
  assert.equal(d10.abortedCount, 1);
  assert.equal(d10.totalPnl, 600);
  assert.equal(d10.avgSessionPnl, 300);
  assert.equal(d10.orders, 4);
  assert.equal(d10.wins, 2);
  assert.equal(d10.avgTradePnl, 150);
  assert.equal(d10.winRate, 50);

  // 2) Single-symbol BTC: sees both sessions, ONLY BTC trades (+300 + +600 = +900, 2W/3 = 66.7%)
  const dsBtc = Cal.buildCalendarDataset(sessions, [], { symFilter: 'BTC', tzOffsetMin: TZ });
  const d10Btc = dsBtc.daysByYmd['2026-12-10'];
  assert.equal(d10Btc.reviewCount, 2);
  assert.equal(d10Btc.totalPnl, 900);
  assert.equal(d10Btc.avgSessionPnl, 450);
  assert.equal(d10Btc.orders, 3);
  assert.equal(d10Btc.wins, 2);
  assert.equal(d10Btc.winRate, 66.7);

  // 3) Single-symbol ETH: sees only multi-symbol drill, ONLY ETH trade (-300, 0W/1 = 0%)
  const dsEth = Cal.buildCalendarDataset(sessions, [], { symFilter: 'ETH', tzOffsetMin: TZ });
  assert.equal(dsEth.allSymbolsReviewCount, 2);
  assert.equal(dsEth.totalReviewsAll, 1);
  const d10Eth = dsEth.daysByYmd['2026-12-10'];
  assert.equal(d10Eth.reviewCount, 1);
  assert.equal(d10Eth.totalPnl, -300);
  assert.equal(d10Eth.avgSessionPnl, -300);
  assert.equal(d10Eth.orders, 1);
  assert.equal(d10Eth.winRate, 0);

  // 4) Single-symbol SOL: participated in multi-symbol drill with 0 trades => reviewCount 1, pnl 0, winRate null
  const dsSol = Cal.buildCalendarDataset(sessions, [], { symFilter: 'SOL', tzOffsetMin: TZ });
  const d10Sol = dsSol.daysByYmd['2026-12-10'];
  assert.equal(d10Sol.reviewCount, 1);
  assert.equal(d10Sol.totalPnl, 0);
  assert.equal(d10Sol.orders, 0);
  assert.equal(d10Sol.winRate, null);
});

test('ReviewCalendarCore: integrates manual replay journal trades with deduplication & legacy trade_id wall-ms parsing', () => {
  const wall12 = utc8Ms(2026, 12, 12, 16, 40);
  const wall14 = utc8Ms(2026, 12, 14, 9, 20);
  const sessions = [
    {
      id: 2001,
      ts: wall12,
      sym: 'NVDA',
      tf: '1D',
      cond: '完成',
      pnl: 500,
      trades: [
        { trade_id: 'tr-dup-1', pid: 1, sym: 'NVDA', tf: '1D', side: '多', entry_ts: 1, exit_ts: 2, capital: 10000, pnl_u: 500, ratio: 1 },
      ],
    },
  ];
  const journal = [
    // Duplicate of PracticeStore trade — must be deduplicated!
    { trade_id: 'tr-dup-1', mode: 'replay', pid: 1, sym: 'NVDA', tf: '1D', side: '多', entry_ts: 1, exit_ts: 2, capital: 10000, pnl_u: 500, ratio: 1, closed_wall_ts: wall12 },
    // Pure manual replay trade with explicit closed_wall_ts
    { trade_id: 'tr-man-1', mode: 'replay', pid: 5, sym: 'AAPL', tf: '1D', side: '多', entry_ts: 10, exit_ts: 11, capital: 10000, pnl_u: 800, ratio: 1, closed_wall_ts: wall12 },
    // Legacy manual replay trade without closed_wall_ts (encoded in trade_id base36!)
    { trade_id: `tr-${wall14.toString(36)}-abcd`, mode: 'replay', pid: 6, sym: 'AAPL', tf: '1D', side: '空', entry_ts: 20, exit_ts: 21, capital: 10000, pnl_u: -200, ratio: 1 },
  ];

  const dsAll = Cal.buildCalendarDataset(sessions, journal, { tzOffsetMin: TZ });
  assert.equal(dsAll.daysByYmd['2026-12-12'].reviewCount, 2); // 1 NVDA trainer + 1 AAPL manual (dup excluded!)
  assert.equal(dsAll.daysByYmd['2026-12-12'].totalPnl, 1300);
  assert.equal(dsAll.daysByYmd['2026-12-14'].reviewCount, 1);
  assert.equal(dsAll.daysByYmd['2026-12-14'].totalPnl, -200);

  // Mode filter = manual only
  const dsMan = Cal.buildCalendarDataset(sessions, journal, { modeFilter: 'manual', tzOffsetMin: TZ });
  assert.equal(dsMan.daysByYmd['2026-12-12'].reviewCount, 1);
  assert.equal(dsMan.daysByYmd['2026-12-12'].totalPnl, 800);
  assert.equal(dsMan.daysByYmd['2026-12-14'].reviewCount, 1);
});

test('ReviewCalendarCore: builds Monday-first month grid, weekly summaries, streaks, best/worst days, and handles leap year Feb', () => {
  const sessions = [
    { id: 1, ts: utc8Ms(2026, 12, 1), sym: 'BTC', tf: '1D', cond: '完成', pnl: 500, trades: [{ pid: 1, sym: 'BTC', pnl_u: 500, ratio: 1 }] },
    { id: 2, ts: utc8Ms(2026, 12, 2), sym: 'BTC', tf: '1D', cond: '完成', pnl: -200, trades: [{ pid: 1, sym: 'BTC', pnl_u: -200, ratio: 1 }] },
    { id: 3, ts: utc8Ms(2026, 12, 3), sym: 'ETH', tf: '1D', cond: '完成', pnl: 1200, trades: [{ pid: 1, sym: 'ETH', pnl_u: 1200, ratio: 1 }] },
    { id: 4, ts: utc8Ms(2026, 12, 22), sym: 'BTC', tf: '1D', cond: '完成', pnl: 400, trades: [{ pid: 1, sym: 'BTC', pnl_u: 400, ratio: 1 }] },
    { id: 5, ts: utc8Ms(2026, 12, 21), sym: 'BTC', tf: '1D', cond: '完成', pnl: 300, trades: [{ pid: 1, sym: 'BTC', pnl_u: 300, ratio: 1 }] },
  ];

  const ds = Cal.buildCalendarDataset(sessions, [], { tzOffsetMin: TZ });
  const mv = Cal.buildMonthView(ds, 2026, 12, { todayYmd: '2026-12-22', pnlBasis: 'session', tzOffsetMin: TZ });

  // Dec 1, 2026 is Tuesday => leadOffset = 1 (Monday Nov 30 is padding)
  assert.equal(mv.daysInMonth, 31);
  assert.equal(mv.weeks.length, 5);
  assert.equal(mv.weeks[0].days[0].ymd, '2026-11-30');
  assert.equal(mv.weeks[0].days[0].inMonth, false);
  assert.equal(mv.weeks[0].days[1].ymd, '2026-12-01');
  assert.equal(mv.weeks[0].days[1].inMonth, true);

  // Week 1 summary: Dec 1 (+500) + Dec 2 (-200) + Dec 3 (+1200) = +1500 across 3 reviews => avgSessionPnl = +500, 2W/3 = 66.7%
  assert.equal(mv.weeks[0].summary.reviewCount, 3);
  assert.equal(mv.weeks[0].summary.totalPnl, 1500);
  assert.equal(mv.weeks[0].summary.avgSessionPnl, 500);
  assert.equal(mv.weeks[0].summary.winRate, 66.7);

  // Month summary
  assert.equal(mv.summary.reviewCount, 5);
  assert.equal(mv.summary.activeDays, 5);
  assert.equal(mv.summary.totalPnl, 2200);
  assert.equal(mv.summary.avgSessionPnl, 440);
  assert.equal(mv.summary.winRate, 80);
  assert.equal(mv.summary.profitDays, 4);
  assert.equal(mv.summary.lossDays, 1);
  assert.equal(mv.summary.maxStreak, 3); // Dec 1-2-3
  assert.equal(mv.summary.currentStreak, 2); // Dec 21-22
  assert.equal(mv.summary.bestDay.ymd, '2026-12-03');
  assert.equal(mv.summary.worstDay.ymd, '2026-12-02');

  // Leap year check: Feb 2024 has 29 days
  const mvLeap = Cal.buildMonthView(ds, 2024, 2, { todayYmd: '2024-02-29' });
  assert.equal(mvLeap.daysInMonth, 29);
  assert.ok(mvLeap.weeks.flatMap(w => w.days).some(d => d.ymd === '2024-02-29' && d.inMonth));
});
