import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Q from '../js/qbank-core.js';
import H from '../js/holding-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const LIB = path.join(ROOT, 'trading-zzy/复盘案例.json');

// 15m 行情构造器：给定每根收盘价，自动生成 OHLC
function bars15(closes, t0 = 1760000400) {
  return closes.map((c, i) => {
    const o = i ? closes[i - 1] : c;
    return [t0 + i * 900, o, Math.max(o, c) * 1.001, Math.min(o, c) * 0.999, c];
  });
}
function liveCase({ closes, entryIdx, exitIdx, dir = 1, stop = null, pnl = 0, sym = 'SOLUSDT', t0 = 1760000400, qty = 10 }) {
  const bars = bars15(closes, t0);
  return H.normalize({
    source: 'live', sym, dir, qty, pnl, stop,
    opened: bars[entryIdx][0] + 60, closed: bars[exitIdx][0] + 60,
    avg: bars[entryIdx][4], exit: bars[exitIdx][4], bars,
  });
}

test('path type: big floating profit given back to ~0 is classified as giveback, not flat', () => {
  const pre = Array.from({ length: 40 }, (_, i) => 100 + Math.sin(i / 3) * 0.3);
  // 入场 100 → 冲到 104（+2R, 止损 98）→ 回到 100.2
  const hold = [100, 101, 102.5, 104, 103, 101.5, 100.2];
  const post = Array.from({ length: 25 }, () => 100.2);
  const c = liveCase({ closes: [...pre, ...hold, ...post], entryIdx: 40, exitIdx: 46, stop: 98, pnl: 2 });
  const m = Q.pathMetrics(c);
  assert.ok(m.mfeR >= 1.9, 'mfeR ≈ 2R');
  assert.ok(Math.abs(m.finalR) < 0.3, 'final ≈ 0');
  assert.ok(m.giveback > 0.85);
  assert.equal(Q.classifyPath(m).id, 'giveback');
  assert.equal(m.rEstimated, false);
});

test('path type: stopped-then-reversed, held drawdown, trend held, flat', () => {
  const pre = Array.from({ length: 40 }, () => 100);
  // 多单止损 98 → 离场后涨到 105
  const rev = liveCase({ closes: [...pre, 100, 99, 98, 99.5, 101, 103, 105, ...Array(15).fill(105)], entryIdx: 40, exitIdx: 42, stop: 98, pnl: -2 });
  assert.equal(Q.classifyPath(Q.pathMetrics(rev)).id, 'reversed');
  // 浮亏 -2R 后回到成本附近离场
  const held = liveCase({ closes: [...pre, 100, 98, 96.5, 97.5, 99, 100.1, ...Array(20).fill(100.1)], entryIdx: 40, exitIdx: 45, stop: 98.5, pnl: 0.1 });
  assert.equal(Q.classifyPath(Q.pathMetrics(held)).id, 'held_dd');
  // 一路上行 +3R 并基本拿住
  const trend = liveCase({ closes: [...pre, 100, 101, 102, 103, 104, 105.8, 106, ...Array(20).fill(106)], entryIdx: 40, exitIdx: 46, stop: 98, pnl: 6 });
  assert.equal(Q.classifyPath(Q.pathMetrics(trend)).id, 'trend');
  // 几乎不动
  const flat = liveCase({ closes: [...pre, 100, 100.2, 99.9, 100.1, ...Array(20).fill(100.1)], entryIdx: 40, exitIdx: 43, stop: 98, pnl: 0.1 });
  assert.equal(Q.classifyPath(Q.pathMetrics(flat)).id, 'flat');
  assert.equal(Q.inboxTier({ ...flat, source: 'practice' }, Q.pathMetrics(flat), {}), 'low');
  assert.equal(Q.inboxTier({ ...flat, source: 'practice' }, Q.pathMetrics(flat), { text: '有教训' }), 'pending');
});

test('decision points are causal: mutating bars after the decision does not change entry features', () => {
  const pre = Array.from({ length: 60 }, (_, i) => 100 + i * 0.05);
  const c = liveCase({ closes: [...pre, 103, 104, 106, 105, 103.5, ...Array(30).fill(103.5)], entryIdx: 60, exitIdx: 64, stop: 101, pnl: 5 });
  const m = Q.pathMetrics(c);
  const pts = Q.extractDecisionPoints(c, m, []);
  const hold = pts.find(p => p.kind === 'hold');
  assert.ok(hold && hold.ts > c.opened && hold.ts < c.closed, 'hold point at MFE bar inside the trade');
  const mutated = { ...c, bars: c.bars.map(b => b[0] >= Math.floor(c.opened / 900) * 900 ? [b[0], b[1] * 3, b[2] * 3, b[3] * 3, b[4] * 3] : b) };
  assert.deepEqual(Q.caseFeatures(c), Q.caseFeatures(mutated));
});

test('spaced repetition schedule and due ordering', () => {
  const now = 1_800_000_000_000;
  const q0 = { id: 'q1', reps: 0, lapses: 0, history: [], due: now };
  const r1 = Q.scheduleNext(q0, 'right', now);
  assert.equal(r1.interval, 7); assert.equal(r1.reps, 1);
  const r2 = Q.scheduleNext(r1, 'right', now);
  assert.equal(r2.interval, 21);
  const w = Q.scheduleNext(r2, 'wrong', now);
  assert.equal(w.interval, 1); assert.equal(w.reps, 0); assert.equal(w.lapses, 1);
  assert.equal(Q.scheduleNext(q0, 'partial', now).interval, 3);
  assert.equal(Q.masteryOf({ history: [{ grade: 'right' }, { grade: 'wrong' }, { grade: 'partial' }] }), 0.5);
  const due = Q.dueQuestions([
    { id: 'a', due: now - 10, ruleIds: [], lapses: 0 },
    { id: 'b', due: now - 5, ruleIds: ['cl:cooldown'], lapses: 0 },
    { id: 'c', due: now + 1e9, ruleIds: [], lapses: 0 },
  ], now, { priorityRuleIds: ['cl:cooldown'] });
  assert.deepEqual(due.map(q => q.id), ['b', 'a']);
});

test('legacy quality ids migrate to Logic Studio quadrants', () => {
  assert.equal(Q.quadrantOf({ quality: 'good_win' }), 'rr');
  assert.equal(Q.quadrantOf({ quality: 'bad_win' }), 'wr');
  assert.equal(Q.quadrantOf({ quality: 'bad_loss' }), 'wl');
  assert.equal(Q.quadrantOf({ quadrant: 'rl', quality: 'good_win' }), 'rl');
  assert.equal(Q.QUALITY_MAP.bad_loss.label, '逻辑错 + 亏钱');
});

test('rule evidence: violated vs followed, status inference, pattern application', () => {
  const mk = (id, pnl) => ({ id, pnl, source: 'live' });
  const trades = [mk('t1', -100), mk('t2', -50), mk('t3', 80), mk('t4', 120)];
  const notes = {
    t1: { quadrant: 'wl', violated: ['taboo-x'] },
    t2: { quadrant: 'wl', violated: ['taboo-x'] },
    t3: { quadrant: 'rr', patterns: ['pat-y'] },
    t4: { quadrant: 'rr' },
  };
  const ctx = { reviewOf: c => notes[c.id], flagsOf: () => [] };
  const s = Q.ruleEvidenceStats({ id: 'taboo-x', type: 'taboo' }, trades, ctx);
  assert.equal(s.violated.n, 2); assert.equal(s.violated.pnl, -150);
  assert.equal(s.followed.n, 2); assert.equal(s.followed.avg, 100);
  assert.equal(s.status, 'hypothesis');
  const p = Q.ruleEvidenceStats({ id: 'pat-y', type: 'pattern' }, trades, ctx);
  assert.equal(p.applied.n, 1); assert.equal(p.applied.winRate, 1);
});

test('local private ledger smoke check: auto flags, stats and daily summary (skipped if absent)', () => {
  if (!fs.existsSync(LIB)) return;
  const doc = JSON.parse(fs.readFileSync(LIB, 'utf8'));
  const live = doc.cases.map(H.normalize).sort((a, b) => a.opened - b.opened);
  assert.ok(live.length > 0);
  const pc = new Map();
  const pathOf = c => { if (!pc.has(c.id)) pc.set(c.id, Q.pathMetrics(c)); return pc.get(c.id); };
  const flagsOf = c => Q.detectAutoFlags(c, live, { path: pathOf(c), pathOf });

  const ctx = { reviewOf: () => ({}), flagsOf, pathOf, featOf: c => Q.caseFeatures(c) };
  const st = Q.liveLedgerStats(live, ctx);
  assert.equal(st.kpi.n, live.length);
  assert.ok(Number.isFinite(st.kpi.net));
  assert.ok(Array.isArray(st.insights));

  const days = Q.groupTradesByDay(live);
  assert.ok(days.length > 0);
  const sm = Q.dailySummary(days[0], ctx);
  assert.match(sm.markdown, /实盘复盘/);

  const q = Q.buildQuestion(live[0], 'reentry', {}, { path: pathOf(live[0]), flags: flagsOf(live[0]) });
  assert.ok(q && typeof q.prompt === 'string' && q.prompt.length > 0);
  assert.ok(!q.prompt.includes(live[0].sym), '题干不泄露品种');
  const md = Q.weeklyReport(live, { ...ctx, rules: Q.CHECKLIST_RULES, questions: [q] }, { from: live[0].opened - 1, to: live.at(-1).closed + 1 });
  assert.match(md, /交易周报/);
  assert.match(md, /下周唯一重点/);
});

test('binance trade CSV & position CSV: dedupe, flip crossing zero, timezone & metadata-only normalize', () => {
  const tradeCsv = [
    '用户ID,时间,代币名称/币种名称/币对,方向,价格,数量,金额,手续费,已实现利润,买家,做市商,交易 ID,订单编号',
    '1,2026-12-07 11:45:44,SOLUSDT,SELL,61.0,100,6100,2.0 USDT,0,false,true,101,1',
    '1,2026-12-07 11:45:44,SOLUSDT,SELL,62.0,50,3100,1.0 USDT,0,false,true,102,1',
    '1,2026-12-07 16:13:41,SOLUSDT,BUY,62.5,150,9375,3.5 USDT,-175,true,false,103,2',
    // 反手穿零：先开多 10，后单笔卖 15（平多 10 + 反手开空 5），再买 5 平空
    '1,2026-12-07 17:00:00,LDOBUSD,BUY,2.0,10,20,0.02 BUSD,0,true,true,201,3',
    '1,2026-12-07 17:30:00,LDOBUSD,SELL,2.2,15,33,0.03 BUSD,2.0,false,false,202,4',
    '1,2026-12-07 18:00:00,LDOBUSD,BUY,2.1,5,10.5,0.01 BUSD,0.5,true,false,203,5',
  ].join('\n');
  const posCsv = [
    '代币名称/币种名称/币对,保证金模式,持仓方向,入场价格,平均收盘价,最大未平仓合约,已平仓量,结算盈亏,已打开,已关闭,状态',
    'SOLUSDT,Cross,Short,61.3333,62.5,150,150,-175,2026-12-07 11:45:44,2026-12-07 16:13:41,Closed',
    'BTCUSDT,Cross,Long,70000,71000,0.1,0.1,100,2026-12-08 08:00:00,2026-12-08 10:00:00,Closed',
    'ETHUSDT,Cross,Long,2000,0,1,0,0,2026-12-09 08:00:00,,Open',
  ].join('\n');

  // 重复导入同一份 tradeCsv + posCsv：相同交易去重，且优先保留含手续费与 legs 的 tradeCsv
  const parsed = Q.parseBinanceCsvFiles([
    { name: 'Binance-合约交易历史记录-202612150822(UTC+8)-part1-of1.csv', text: tradeCsv },
    { name: 'Binance-合约交易历史记录-202612150822(UTC+8)-part1-of1.csv', text: tradeCsv },
    { name: 'Binance-合约仓位历史记录-202612150826(UTC+8)-part1-of1.csv', text: posCsv },
  ]);
  assert.equal(parsed.fillCount, 6);
  assert.equal(parsed.trades.length, 4); // SOL short + LDO long + LDO short + BTC long (Open ETH ignored)
  const sol = parsed.trades.find(t => t.sym === 'SOLUSDT');
  assert.equal(sol.dir, -1);
  assert.equal(sol.qty, 150);
  assert.equal(sol.pnl, -181.5); // -175 - (2+1+3.5)
  assert.equal(sol.legs.length, 2); // 同秒两笔开仓压缩为一条均价腿
  assert.ok(Math.abs(sol.avg - (61 * 100 + 62 * 50) / 150) < 1e-6);
  const ldos = parsed.trades.filter(t => t.sym === 'LDOBUSD');
  assert.equal(ldos.length, 2);
  assert.equal(ldos[0].dir, 1);
  assert.equal(ldos[1].dir, -1);

  // 所有解析结果均可通过 allowNoBars 规范化，并正确识别为待拉 K 线
  const norm = parsed.trades.map(t => H.normalize(t, { allowNoBars: true }));
  assert.equal(norm.every(c => !Q.hasCaseBars(c) && c.barsStatus === 'none'), true);
  assert.equal(Q.classifyPath(null, { hasBars: false }).id, 'pending');
  // buildAutoFlagsMap 与 liveLedgerStats 不把 no_stop 当作“最亏钱的习惯”
  const fMap = Q.buildAutoFlagsMap(norm);
  const st = Q.liveLedgerStats(norm, { reviewOf: () => ({}), featOf: () => null, pathOf: () => null, flagsOf: c => fMap.get(c.id) || [] });
  assert.equal(st.byPath[0].key, 'pending');
  assert.equal(st.bySignal[0].key, '__nobars');
  const worst = st.insights.find(x => x.kind === 'worst');
  if (worst) assert.doesNotMatch(worst.text, /未记录止损/);
});

test('fetchOnlineTradeBars scales 1000PEPEUSDT from spot PEPEUSDT and falls back LDOBUSD to LDOUSDT', async () => {
  const t0 = 1760000400;
  const mkSpot = (basePx) => Array.from({ length: 420 }, (_, i) => {
    const ts = (t0 - 205 * 900 + i * 900) * 1000;
    return [ts, String(basePx), String(basePx * 1.01), String(basePx * 0.99), String(basePx * 1.002), '100000'];
  });
  const seenUrls = [];
  const fetchFn = async (url) => {
    seenUrls.push(url);
    if (url.includes('symbol=PEPEUSDT')) return { ok: true, json: async () => mkSpot(0.012) };
    if (url.includes('symbol=LDOUSDT')) return { ok: true, json: async () => mkSpot(2.05) };
    return { ok: false, json: async () => ({}) };
  };
  const rPepe = await Q.fetchOnlineTradeBars('1000PEPEUSDT', t0, t0 + 3600, { fetchFn, refPrice: 12.0 });
  assert.ok(rPepe.bars.length > 200);
  assert.ok(Math.abs(rPepe.bars[0][1] - 12.0) < 0.5, 'PEPE spot 0.012 scaled x1000 to ~12.0');
  const rLdo = await Q.fetchOnlineTradeBars('LDOBUSD', t0, t0 + 3600, { fetchFn, refPrice: 2.05 });
  assert.ok(rLdo.bars.length > 200);
  assert.ok(seenUrls.some(u => u.includes('symbol=LDOUSDT')));
});

test('local Binance export zips unzip + parse cleanly (skipped unless QBANK_BINANCE_EXPORT_DIR is set)', async () => {
  const dir = process.env.QBANK_BINANCE_EXPORT_DIR || '';
  if (!dir || !fs.existsSync(dir)) return;
  const entries = [];
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.zip')).sort()) {
    entries.push(...await Q.unzipCsvEntries(fs.readFileSync(path.join(dir, f)), f));
  }
  const parsed = Q.parseBinanceCsvFiles(entries);
  assert.ok(parsed.trades.length > 0);
  assert.equal(parsed.skippedRows, 0);
  const norm = parsed.trades.map(t => H.normalize(t, { allowNoBars: true }));
  const fMap = Q.buildAutoFlagsMap(norm);
  const st = Q.liveLedgerStats(norm, { reviewOf: () => ({}), featOf: () => null, pathOf: () => null, flagsOf: c => fMap.get(c.id) || [] });
  assert.equal(st.kpi.n, parsed.trades.length);
  assert.ok(Number.isFinite(st.kpi.net));
});
