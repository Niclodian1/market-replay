// tests/tag-core.test.mjs — TagCore 纯计算单元测试（目录 CRUD / 改名删除级联 / 去重聚合 / 统计 / 辅助提示）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TagCore = require('../js/06-tag-core.js');

function mkRec(overrides = {}) {
  return {
    trade_id: overrides.trade_id || undefined,
    pos_key: overrides.pos_key || undefined,
    session_id: overrides.session_id ?? null,
    sym: 'BTC',
    symbol: 'BTC/USD',
    tf: '1D',
    mode: 'trainer',
    pid: 1,
    side: '多',
    expect: '中线',
    leverage: 10,
    capital: 1000,
    entry_ts: 1700000000,
    exit_ts: 1700086400,
    hold_bars: 5,
    entry_time: '2023-11-15',
    exit_time: '2023-11-16',
    entry: 30000,
    exit_price: 33000,
    stop: 29000,
    initial_stop: 29000,
    adds: 0,
    ratio: 1,
    partial: false,
    entries: [{ t: '2023-11-15', price: 30000, capital: 1000, leverage: 10, logic: '突破' }],
    exit_logic: '止盈',
    exit_reason: '手动平仓',
    logic: '均线: 均线突破(MA20)',
    tags: { market: [], entry: ['均线突破(MA20)'], ma: ['均线突破(MA20)'], kline: [], struct: [], mom: [], custom: [], pattern: [], exit: [] },
    review: null,
    pnl_u: 1000,
    pnl_pct_capital: 100,
    no_add_pnl: 1000,
    add_pnl: 0,
    r0: 500,
    r_final: 2.0,
    max_r: 2.5,
    min_r: -0.3,
    ...overrides,
  };
}

test('createDefaultCatalog / normalizeCatalog: 包含15项入场与预设平仓标签，且 removedBuiltins 不复活', () => {
  const def = TagCore.createDefaultCatalog(100);
  const entry = def.items.filter(i => i.phase === 'entry');
  const exit = def.items.filter(i => i.phase === 'exit');
  assert.equal(entry.length, 15);
  assert.ok(exit.length >= 15);
  assert.ok(exit.some(i => i.label === '提前止盈'));
  assert.ok(exit.some(i => i.label === '利润回吐'));
  assert.ok(exit.some(i => i.label === '典型好机会'));
  assert.ok(exit.some(i => i.label === '值得复盘'));

  const del = TagCore.deleteTag(def, 'Pinbar', 200);
  assert.equal(del.ok, true);
  assert.ok(del.catalog.removedBuiltins.includes('Pinbar'));

  const reNorm = TagCore.normalizeCatalog(del.catalog);
  assert.equal(reNorm.items.some(i => i.id === 'Pinbar'), false);

  const rest = TagCore.restoreDefaultTags(reNorm, 300);
  assert.equal(rest.restored, 1);
  assert.equal(rest.catalog.items.some(i => i.id === 'Pinbar'), true);
});

test('createTag / updateTag / deleteTag: 校验空名、防重名、保留自定义标签括号', () => {
  const base = TagCore.createDefaultCatalog(100);
  assert.equal(TagCore.createTag(base, { phase: 'entry', label: '   ' }).ok, false);
  assert.equal(TagCore.createTag(base, { phase: 'entry', label: 'a|b' }).ok, false);
  assert.equal(TagCore.createTag(base, { phase: 'entry', label: 'Pinbar' }).ok, false);

  // 同名允许跨阶段存在（开仓前 vs 平仓后）
  const c1 = TagCore.createTag(base, { phase: 'exit', label: 'Pinbar', group: '自定义', tone: 'violet' }, 101);
  assert.equal(c1.ok, true);

  // 带非 MA 括号的自定义标签不被误拆
  const c2 = TagCore.createTag(c1.catalog, { phase: 'entry', label: '二买(强)', group: '缠论', tone: 'teal' }, 102);
  assert.equal(c2.ok, true);
  const parsed = TagCore.parseEntryLabel('二买(强)', c2.catalog);
  assert.equal(parsed.base, '二买(强)');
  assert.equal(parsed.level, null);

  const parsedMa = TagCore.parseEntryLabel('均线突破(MA60)', c2.catalog);
  assert.equal(parsedMa.base, '均线突破');
  assert.equal(parsedMa.level, 'MA60');

  const upd = TagCore.updateTag(c2.catalog, c2.item.id, { label: '二买强', group: '结构' }, 103);
  assert.equal(upd.ok, true);
  assert.equal(upd.renamed, true);
  assert.equal(upd.oldLabel, '二买(强)');
  assert.equal(upd.newLabel, '二买强');
});

test('renameTagInRecords / removeTagFromRecords / renameTagInTemplates: 保留 MA 级别并同步模板', () => {
  const cat = TagCore.createDefaultCatalog(100);
  const upd = TagCore.updateTag(cat, '均线突破', { label: '站上均线' }, 200);
  const recs = [
    mkRec({ tags: { entry: ['均线突破(MA20)', 'Pinbar'], exit: ['利润回吐'] } }),
    mkRec({ tags: { entry: ['均线突破(MA120)'], exit: ['提前止盈'] } }),
    mkRec({ tags: { entry: ['Pinbar'], exit: [] } }),
  ];
  const rRes = TagCore.renameTagInRecords(recs, { phase: 'entry', oldLabel: '均线突破', newLabel: '站上均线', catalog: upd.catalog });
  assert.equal(rRes.changedCount, 2);
  assert.deepEqual(rRes.records[0].tags.entry, ['站上均线(MA20)', 'Pinbar']);
  assert.deepEqual(rRes.records[1].tags.entry, ['站上均线(MA120)']);
  // 不修改入参原对象
  assert.deepEqual(recs[0].tags.entry, ['均线突破(MA20)', 'Pinbar']);

  const tRes = TagCore.renameTagInTemplates(
    [{ id: 't1', name: '常用', entry: ['均线突破(MA20)', 'Pinbar'] }],
    '均线突破', '站上均线', upd.catalog,
  );
  assert.equal(tRes.changedCount, 1);
  assert.deepEqual(tRes.templates[0].entry, ['站上均线(MA20)', 'Pinbar']);

  const rmRes = TagCore.removeTagFromRecords(rRes.records, { phase: 'exit', label: '利润回吐', catalog: upd.catalog });
  assert.equal(rmRes.changedCount, 1);
  assert.deepEqual(rmRes.records[0].tags.exit, []);
});

test('collectPositions: PracticeStore 与 journal 去重、跳过放弃局且不经 journal 回流、同区间重练隔离、部分平仓合并', () => {
  const rPart = mkRec({ trade_id: 't-p1', pid: 1, session_id: 10, partial: true, ratio: 0.5, capital: 500, pnl_u: 400, r0: 500, r_final: 0.8, max_r: 2.0, exit_ts: 100 });
  const rFull = mkRec({ trade_id: 't-p2', pid: 1, session_id: 10, partial: false, ratio: 1, capital: 500, pnl_u: 100, r0: 500, r_final: 0.2, max_r: 3.0, exit_ts: 200, hold_bars: 10, tags: { entry: ['均线突破(MA20)'], exit: ['利润回吐'] }, review: { note: '回吐一半', updatedAt: 999 } });
  // 同区间重练：pid/entry_ts 完全相同但 session_id=11
  const rRepeat = mkRec({ trade_id: 't-rep', pid: 1, session_id: 11, pnl_u: -500, r0: 500, r_final: -1.0, max_r: 0.2, exit_ts: 250, tags: { entry: ['均线突破(MA60)'], exit: [] } });
  // 放弃局交易（同时存在于 journal）
  const rAbort = mkRec({ trade_id: 't-ab', pid: 2, session_id: 12, pnl_u: 999, exit_ts: 300 });
  // 普通复盘交易
  const rReplay = mkRec({ trade_id: 't-rp', pid: 1, mode: 'replay', session_id: null, sym: 'ETH', symbol: 'ETH/USD', pnl_u: 600, r0: 300, r_final: 2.0, max_r: 2.2, exit_ts: 400, tags: { entry: ['Pinbar'], exit: ['典型好机会'] } });

  const sessions = [
    { id: 10, sym: 'BTC', tf: '1D', cond: '完成', trades: [rPart, rFull] },
    { id: 11, sym: 'BTC', tf: '1D', cond: '完成', trades: [rRepeat] },
    { id: 12, sym: 'BTC', tf: '1D', cond: '放弃', trades: [rAbort] },
  ];
  const journal = [rPart, rFull, rRepeat, rAbort, rReplay];

  const snap = TagCore.collectPositions({ sessions, journal, includeAborted: false });
  assert.equal(snap.closedPositions.length, 3); // session10(合并) + session11 + replay
  assert.equal(snap.exitRows.length, 4);        // rPart + rFull + rRepeat + rReplay
  assert.equal(snap.untaggedExitCount, 1);      // 仅 session11 是未打平仓标的练习单

  const s10 = snap.closedPositions.find(p => p.sessionId === 10);
  assert.equal(s10.pnlU, 500);
  assert.equal(s10.capital, 1000);
  assert.equal(s10.rFinal, 1.0);
  assert.equal(s10.maxR, 3.0);
  assert.equal(s10.givebackR, 2.0);
  assert.equal(s10.exits.length, 2);
  assert.deepEqual(s10.exitTags, ['利润回吐']);
  assert.equal(s10.reviewNote, '回吐一半');

  const withAbort = TagCore.collectPositions({ sessions, journal, includeAborted: true });
  assert.equal(withAbort.closedPositions.length, 4);
});

test('computeTagStats & filterPositionsByTags: 聚合指标、展开 MA 级别、多标签交集与未打标过滤', () => {
  const cat = TagCore.createDefaultCatalog(100);
  const snap = TagCore.collectPositions({
    journal: [
      mkRec({ trade_id: '1', pid: 1, mode: 'replay', pnl_u: 1000, r0: 500, r_final: 2, max_r: 3, tags: { entry: ['均线突破(MA20)', 'Pinbar'], exit: ['利润回吐'] } }),
      mkRec({ trade_id: '2', pid: 2, mode: 'replay', entry_ts: 2, exit_ts: 3, pnl_u: -500, r0: 500, r_final: -1, max_r: 0, tags: { entry: ['均线突破(MA60)'], exit: ['严格执行'] } }),
      mkRec({ trade_id: '3', pid: 3, mode: 'replay', entry_ts: 4, exit_ts: 5, pnl_u: 250, r0: 500, r_final: 0.5, max_r: 0.8, tags: { entry: [], exit: [] } }),
    ],
    openPositions: [{ id: 9, sym: 'BTC', tf: '1D', side: '多', entries: [{ price: 30000, capital: 500, leverage: 5 }], tags: { entry: ['均线突破(MA20)'] }, currentPnlU: 120, currentR: 0.6 }],
  });

  const stats = TagCore.computeTagStats({ positions: snap.closedPositions, openPositions: snap.openPositions, catalog: cat, includeZero: false });
  const ma = stats.rows.find(r => r.key === 'entry:均线突破');
  assert.ok(ma);
  assert.equal(ma.count, 2);
  assert.equal(ma.wins, 1);
  assert.equal(ma.winRate, 50);
  assert.equal(ma.totalPnl, 500);
  assert.equal(ma.payoffRatio, 2);
  assert.equal(ma.profitFactor, 2);
  assert.equal(ma.openCount, 1);
  assert.equal(stats.untaggedExit, 1);
  assert.equal(stats.untaggedEntry, 1);

  const exp = TagCore.computeTagStats({ positions: snap.closedPositions, catalog: cat, expandMaLevels: true, includeZero: false });
  assert.equal(exp.rows.find(r => r.key === 'entry:均线突破(MA20)')?.count, 1);
  assert.equal(exp.rows.find(r => r.key === 'entry:均线突破(MA60)')?.count, 1);

  const inter = TagCore.filterPositionsByTags(snap.closedPositions, ['entry:均线突破', 'exit:利润回吐'], { catalog: cat });
  assert.equal(inter.length, 1);
  assert.equal(inter[0].pnlU, 1000);

  const untagged = TagCore.filterPositionsByTags(snap.closedPositions, [], { catalog: cat, untaggedMode: 'exit' });
  assert.equal(untagged.length, 1);
  assert.equal(untagged[0].pnlU, 250);
});

test('suggestExitTags: 客观辅助提示（浮盈转亏 / 利润回吐 / 大幅回吐 / 推保本被打 / 加仓）', () => {
  const cat = TagCore.createDefaultCatalog(100);
  assert.deepEqual(TagCore.suggestExitTags({ maxR: 2.0, rFinal: -0.5, side: '多', entryAvg: 100, finalStop: 95, exitReason: '触发止损' }, cat), ['浮盈转亏']);
  const gb = TagCore.suggestExitTags({ maxR: 4.0, rFinal: 1.0, side: '多', adds: 1, addPnl: 120 }, cat);
  assert.ok(gb.includes('利润回吐'));
  assert.ok(gb.includes('大幅回吐'));
  assert.ok(gb.includes('加仓成功'));
  const be = TagCore.suggestExitTags({ maxR: 0.8, rFinal: 0.0, side: '多', entryAvg: 100, finalStop: 100, exitReason: '触发止损' }, cat);
  assert.ok(be.includes('推保本被打'));
});
