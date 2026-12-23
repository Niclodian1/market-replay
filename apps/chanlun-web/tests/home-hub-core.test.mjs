import test from 'node:test';
import assert from 'node:assert/strict';
import HomeHubCore from '../js/35-home-hub-core.js';
import CoverageCore from '../js/32-coverage-core.js';

const BJT = 480; // UTC+8
// 基准时间：2026-12-23 周三 12:00 BJT（本周一为 2026-12-21，本周日为 2026-12-27）
const NOW_MS = Date.UTC(2026, 11, 23, 4, 0, 0);
const bjtMs = (y, m, d, hh = 10, mm = 0) => Date.UTC(y, m - 1, d, hh - 8, mm, 0);

test('normalizeTf & classifyTfBucket: 精确映射三档周期及异常兜底', () => {
  assert.equal(HomeHubCore.VERSION, 1);
  assert.equal(HomeHubCore.normalizeTf('1d'), '1D');
  assert.equal(HomeHubCore.normalizeTf('1w'), '1W');
  assert.equal(HomeHubCore.normalizeTf('4h'), '4H');
  assert.equal(HomeHubCore.normalizeTf('1h'), '1H');
  assert.equal(HomeHubCore.normalizeTf('15M'), '15m');
  assert.equal(HomeHubCore.normalizeTf(''), '1D');

  assert.equal(HomeHubCore.classifyTfBucket('1D'), 'daily');
  assert.equal(HomeHubCore.classifyTfBucket('1W'), 'daily');
  assert.equal(HomeHubCore.classifyTfBucket('4H'), 'hourly');
  assert.equal(HomeHubCore.classifyTfBucket('1H'), 'hourly');
  assert.equal(HomeHubCore.classifyTfBucket('2h'), 'hourly');
  assert.equal(HomeHubCore.classifyTfBucket('15m'), 'minute');
  assert.equal(HomeHubCore.classifyTfBucket('5m'), 'minute');
  assert.equal(HomeHubCore.classifyTfBucket('30m'), 'minute');
  assert.equal(HomeHubCore.classifyTfBucket('unknown'), 'daily');
});

test('computeHomeOverview: 历史/本周统计、东八区周一边界、多币不重计、BTC 细拆与覆盖率集成', () => {
  const sessions = [
    // 1) 上周日 23:30 BJT (2026-12-20) — 经典 BTC 1D 完成（不计入本周，但计入历史与连刷！）
    {
      id: bjtMs(2026, 12, 20, 23, 30),
      ts: bjtMs(2026, 12, 20, 23, 30),
      sym: 'BTC',
      tf: '1D',
      cond: '完成',
      steps: 80,
      startTs: 1704067200,
      endTs: 1704067200 + 80 * 86400,
      pnl: 150,
      trades: [{ pid: 1, sym: 'BTC', tf: '1D', side: '多', pnl_u: 150, ratio: 1, trade_id: 'tr-dup-1' }],
    },
    // 2) 本周一 00:15 BJT (2026-12-21) — 多币加密 BTC+ETH+SOL 15m 完成（全局计 1 次、BTC 计 1 次）
    {
      id: bjtMs(2026, 12, 21, 0, 15),
      ts: bjtMs(2026, 12, 21, 0, 15),
      mode: 'crypto_intraday',
      sym: 'BTC+ETH+SOL',
      symbols: ['BTC', 'ETH', 'SOL'],
      tf: '15m',
      cond: '完成',
      steps: 120,
      startTs: 1730000000,
      endTs: 1730000000 + 120 * 900,
      pnl: -300,
      trades: [
        { pid: 1, sym: 'BTC', tf: '15m', side: '多', pnl_u: 200, ratio: 1 },
        { pid: 2, sym: 'ETH', tf: '15m', side: '空', pnl_u: -500, ratio: 1 },
      ],
    },
    // 3) 本周二 (2026-12-22) — BTC 4H 爆仓（爆仓属于有效复盘局）
    {
      id: bjtMs(2026, 12, 22, 14, 0),
      ts: bjtMs(2026, 12, 22, 14, 0),
      mode: 'crypto_intraday',
      sym: 'BTC',
      symbols: ['BTC'],
      tf: '4H',
      cond: '爆仓',
      steps: 50,
      startTs: 1720000000,
      endTs: 1720000000 + 50 * 14400,
      pnl: -400,
      trades: [{ pid: 1, sym: 'BTC', tf: '4H', side: '多', pnl_u: -400, ratio: 1 }],
    },
    // 4) 本周三今天 (2026-12-23) — BTC 1H 完成
    {
      id: bjtMs(2026, 12, 23, 9, 0),
      ts: bjtMs(2026, 12, 23, 9, 0),
      mode: 'crypto_intraday',
      sym: 'BTC',
      symbols: ['BTC'],
      tf: '1H',
      cond: '完成',
      steps: 60,
      startTs: 1725000000,
      endTs: 1725000000 + 60 * 3600,
      pnl: 320,
      trades: [{ pid: 1, sym: 'BTC', tf: '1H', side: '多', pnl_u: 320, ratio: 1 }],
    },
    // 5) 本周三今天 (2026-12-23) — ETH+SOL 4H 完成（不含 BTC！）
    {
      id: bjtMs(2026, 12, 23, 10, 0),
      ts: bjtMs(2026, 12, 23, 10, 0),
      mode: 'crypto_intraday',
      sym: 'ETH+SOL',
      symbols: ['ETH', 'SOL'],
      tf: '4H',
      cond: '完成',
      steps: 45,
      startTs: 1726000000,
      endTs: 1726000000 + 45 * 14400,
      pnl: 110,
      trades: [{ pid: 1, sym: 'ETH', tf: '4H', side: '多', pnl_u: 110, ratio: 1 }],
    },
    // 6) 本周三 — NVDA 1W 完成（归入日线级 daily，byTf['1W']=1）
    {
      id: bjtMs(2026, 12, 23, 11, 0),
      ts: bjtMs(2026, 12, 23, 11, 0),
      sym: 'NVDA',
      tf: '1W',
      cond: '完成',
      steps: 40,
      pnl: 80,
      trades: [{ pid: 1, sym: 'NVDA', tf: '1W', side: '多', pnl_u: 80, ratio: 1 }],
    },
    // 7) 放弃局 & 中断局 & 进行中局（均不计入有效统计；中断局应出现在 resumable.trainerInterrupted）
    {
      id: bjtMs(2026, 12, 23, 11, 10),
      ts: bjtMs(2026, 12, 23, 11, 10),
      sym: 'BTC',
      tf: '1D',
      cond: '放弃',
      steps: 10,
      pnl: -20,
      trades: [],
    },
    {
      id: 999888,
      ts: bjtMs(2026, 12, 23, 11, 20),
      sym: 'AAPL',
      tf: '1D',
      cond: '中断',
      steps: 35,
      maxStep: 180,
      pnl: 0,
      trades: [],
    },
    {
      id: 999999,
      ts: bjtMs(2026, 12, 23, 11, 30),
      sym: 'BTC',
      tf: '1D',
      cond: '进行中',
      steps: 5,
      trades: [],
    },
  ];

  // 手动复盘日志：包含 1 条已在 sessions 出现过的重复单 + 同日同品种同级 2 笔手动平仓（应去重合为 1 次） + 1 笔未完结 partial（不计）
  const journal = [
    { mode: 'replay', sym: 'BTC', tf: '1D', pid: 1, side: '多', pnl_u: 150, ratio: 1, trade_id: 'tr-dup-1', closed_wall_ts: bjtMs(2026, 12, 20, 23, 30) },
    { mode: 'replay', sym: 'BTC', tf: '1D', pid: 10, side: '多', pnl_u: 90, ratio: 1, closed_wall_ts: bjtMs(2026, 12, 23, 8, 10) },
    { mode: 'replay', sym: 'BTC', tf: '1D', pid: 11, side: '空', pnl_u: -30, ratio: 1, closed_wall_ts: bjtMs(2026, 12, 23, 8, 40) },
    { mode: 'replay', sym: 'ETH', tf: '1D', pid: 12, side: '多', pnl_u: 50, partial: true, ratio: 0.5, closed_wall_ts: bjtMs(2026, 12, 23, 8, 50) },
    { mode: 'trainer', sym: 'BTC', tf: '1D', pid: 13, side: '多', pnl_u: 40, ratio: 1, closed_wall_ts: bjtMs(2026, 12, 23, 8, 55) },
  ];

  const ovAll = HomeHubCore.computeHomeOverview(sessions, journal, {
    nowMs: NOW_MS,
    tzOffsetMin: BJT,
    calSymFilter: 'ALL',
    goals: { focusSym: 'BTC', sessions: 10, days: 5, tf: '15m', forward: 200 },
    coverageCore: CoverageCore,
    cryptoDraft: { symbols: ['BTC', 'ETH'], tf: '15m', step: 42, forward: 200, savedAt: NOW_MS - 1000 },
  });

  // 历史总计：6 有效练习局 + 1 手动复盘去重场次 = 7
  assert.equal(ovAll.history.total, 7);
  assert.equal(ovAll.history.daily, 3, '1D(BTC上周) + 1W(NVDA) + 1D(BTC手动)');
  assert.equal(ovAll.history.hourly, 3, '4H(BTC) + 1H(BTC) + 4H(ETH+SOL)');
  assert.equal(ovAll.history.minute, 1, '15m(BTC+ETH+SOL 只计 1 次)');
  assert.equal(ovAll.history.byTf['1W'], 1);
  assert.equal(ovAll.history.byTf['1D'], 2);
  assert.equal(ovAll.history.byTf['4H'], 2);
  assert.equal(ovAll.history.byTf['1H'], 1);
  assert.equal(ovAll.history.byTf['15m'], 1);

  // 本周（12-21 周一 ~ 12-27 周日）：排除 12-20 23:30 BJT 的上周日局 → 共 6 次
  assert.equal(ovAll.week.weekStartYmd, '2026-12-21');
  assert.equal(ovAll.week.weekEndYmd, '2026-12-27');
  assert.equal(ovAll.week.todayYmd, '2026-12-23');
  assert.equal(ovAll.week.total, 6);
  assert.equal(ovAll.week.daily, 2);
  assert.equal(ovAll.week.hourly, 3);
  assert.equal(ovAll.week.minute, 1);
  assert.equal(ovAll.week.activeDays, 3, '周一/周二/周三共 3 天');
  assert.equal(ovAll.week.todayCount, 4, '周三：BTC 1H + ETH/SOL 4H + NVDA 1W + BTC 手动 1D');
  assert.equal(ovAll.week.todayDone, true);
  assert.equal(ovAll.week.streak, 4, '跨周连续 4 天：12-20 ~ 12-23');
  assert.equal(ovAll.week.goal.focusSym, 'BTC');
  assert.equal(ovAll.week.goal.validSessions, 3, '本周 BTC 有效局 >=30步：15m(120) + 4H(50) + 1H(60)');
  assert.equal(ovAll.week.goal.pctSessions, 30);

  // BTC 专项（排除 ETH+SOL 4H 与 NVDA 1W）：总计 5 次（1D*2 + 4H*1 + 1H*1 + 15m*1）
  assert.equal(ovAll.btc.total, 5);
  assert.equal(ovAll.btc.daily, 2);
  assert.equal(ovAll.btc.hourly, 2);
  assert.equal(ovAll.btc.minute, 1);
  assert.equal(ovAll.btc.byTf['1D'], 2);
  assert.equal(ovAll.btc.byTf['4H'], 1);
  assert.equal(ovAll.btc.byTf['1H'], 1);
  assert.equal(ovAll.btc.byTf['15m'], 1);
  assert.equal(ovAll.btc.weekTotal, 4);
  assert.equal(ovAll.btc.weekDaily, 1);
  assert.equal(ovAll.btc.weekHourly, 2);
  assert.equal(ovAll.btc.weekMinute, 1);

  // BTC 四级覆盖率均由 CoverageCore 计算出 >0 值
  for (const tf of ['1D', '4H', '1H', '15m']) {
    assert.ok(ovAll.btc.coverage[tf].coveredBars > 0, `BTC ${tf} 覆盖柱数应 > 0`);
    assert.ok(ovAll.btc.coverage[tf].totalBars > 0, `BTC ${tf} 总柱数应 > 0`);
    assert.ok(ovAll.btc.coverage[tf].pct > 0, `BTC ${tf} 覆盖率应 > 0`);
  }

  // 续刷状态检测
  assert.deepEqual(ovAll.resumable.cryptoDraft, {
    symLabel: 'BTC+ETH', tf: '15m', step: 42, forward: 200, savedAt: NOW_MS - 1000,
  });
  assert.equal(ovAll.resumable.trainerInterrupted.id, 999888);
  assert.equal(ovAll.resumable.trainerInterrupted.sym, 'AAPL');
  assert.equal(ovAll.resumable.trainerInterrupted.steps, 35);
  assert.equal(ovAll.resumable.trainerInterrupted.maxSteps, 180);

  // 迷你日历 ALL vs BTC 投影（重点校验 12-21 多币局 BTC +200U / ETH -500U 隔离）
  const d21All = ovAll.miniCalendar.cells.find(c => c.ymd === '2026-12-21');
  assert.equal(d21All.reviewCount, 1);
  assert.equal(d21All.totalPnl, -300);
  assert.equal(d21All.pnlSign, 'down');
  assert.ok(d21All.heatLevel >= 1 && d21All.heatLevel <= 4);

  const ovBtc = HomeHubCore.computeHomeOverview(sessions, journal, {
    nowMs: NOW_MS,
    tzOffsetMin: BJT,
    calSymFilter: 'BTC',
    coverageCore: CoverageCore,
  });
  assert.equal(ovBtc.miniCalendar.symFilter, 'BTC');
  assert.equal(ovBtc.miniCalendar.monthReviews, 5);
  const d21Btc = ovBtc.miniCalendar.cells.find(c => c.ymd === '2026-12-21');
  assert.equal(d21Btc.reviewCount, 1);
  assert.equal(d21Btc.totalPnl, 200, 'BTC 投影绝不混入同局 ETH 的 -500U');
  assert.equal(d21Btc.pnlSign, 'up');
  assert.equal(ovBtc.miniCalendar.cells.length % 7, 0);
  assert.equal(ovBtc.miniCalendar.cells.find(c => c.ymd === '2026-12-23').isToday, true);
});

test('computeHomeOverview: 空数据冷启动与跨月日历切换安全兜底', () => {
  const ov = HomeHubCore.computeHomeOverview([], [], {
    nowMs: NOW_MS,
    tzOffsetMin: BJT,
    monthYear: 2026,
    monthNum: 11,
  });
  assert.equal(ov.history.total, 0);
  assert.equal(ov.history.winRate, null);
  assert.equal(ov.week.total, 0);
  assert.equal(ov.week.activeDays, 0);
  assert.equal(ov.week.streak, 0);
  assert.equal(ov.week.todayDone, false);
  assert.equal(ov.btc.total, 0);
  assert.equal(ov.btc.coverage['1D'].pct, 0);
  assert.equal(ov.miniCalendar.year, 2026);
  assert.equal(ov.miniCalendar.month, 11);
  assert.equal(ov.miniCalendar.monthReviews, 0);
  assert.equal(ov.miniCalendar.cells.filter(c => c.inMonth).length, 30);
  assert.equal(ov.resumable.cryptoDraft, null);
  assert.equal(ov.resumable.trainerInterrupted, null);
});
