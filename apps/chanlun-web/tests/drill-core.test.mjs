import test from 'node:test';
import assert from 'node:assert/strict';
import DrillCore from '../js/06-drill-core.js';

const { DAY_SEC, M15_SEC, H1_SEC, H4_SEC } = DrillCore;
const D0 = Date.UTC(2024, 2, 10) / 1000; // 2024-03-10 00:00 UTC
const D1 = D0 + DAY_SEC;

function makeBars15(startSec, count, basePx = 100) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const o = basePx + i * 0.2;
    out.push({
      time: startSec + i * M15_SEC,
      open: o,
      high: o + 1.5,
      low: o - 1.2,
      close: o + 0.3,
      volume: 100 + i,
    });
  }
  return out;
}

import fs from 'node:fs';
import zlib from 'node:zlib';

test('canDrill: 仅允许 38 个支持品种（3 加密 + 2 贵金属 + 33 美股/ETF，不含 PEPE/HYPE/FCX/指数）', () => {
  assert.equal(DrillCore.SUPPORTED_LIST.length, 38);
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '1D', dayOpenSec: D0, remainSteps: 10 }).ok, true);
  assert.equal(DrillCore.canDrill({ sym: 'ETHUSDT', tf: '1D', dayOpenSec: D0, remainSteps: 1 }).ok, true);
  assert.equal(DrillCore.canDrill({ sym: 'SOL', tf: '1D', dayOpenSec: D0, remainSteps: 5 }).ok, true);
  assert.equal(DrillCore.canDrill({ sym: 'XAU', tf: '1D', dayOpenSec: Date.UTC(2025, 4, 1) / 1000, remainSteps: 5 }).ok, true);
  assert.equal(DrillCore.canDrill({ sym: 'BRK.B', tf: '1D', dayOpenSec: Date.UTC(2026, 6, 1) / 1000, remainSteps: 5 }).ok, true);
  assert.equal(DrillCore.canDrill({ sym: 'AAPL', tf: '1D', dayOpenSec: Date.UTC(2026, 6, 1) / 1000, remainSteps: 5 }).ok, true);
  for (const sym of ['IWM', 'XBI', 'MSTR', 'CAT', 'ANET', 'CRWD', 'SHOP', 'COST', 'UNH', 'ASML', 'GS', 'ORCL']) {
    assert.equal(DrillCore.canDrill({ sym, tf: '1D', dayOpenSec: Date.UTC(2026, 10, 1) / 1000, remainSteps: 5 }).ok, true, `${sym} 应支持下钻`);
  }
  assert.equal(DrillCore.getSymbolMeta('CAT').okx, null);
  assert.equal(DrillCore.getSymbolMeta('ANET').okx, null);

  for (const bad of ['PEPE', '1000PEPEUSDT', 'HYPE', 'FCX', 'SPX', 'SPXUSDT', 'NDX', '0700_HK', '9988_HK', '600519_SS', 'TLT', 'USDJPY']) {
    assert.equal(DrillCore.canDrill({ sym: bad, tf: '1D', dayOpenSec: Date.UTC(2026, 10, 1) / 1000, remainSteps: 5 }).reason, 'unsupported_sym', `${bad} 应被拒绝`);
  }
  assert.equal(DrillCore.canDrill({ sym: 'AAPL', tf: '1D', dayOpenSec: D0, remainSteps: 5 }).reason, 'before_inception');
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '1W', dayOpenSec: D0, remainSteps: 5 }).ok, true);
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '4H', dayOpenSec: D0, remainSteps: 5 }).reason, 'unsupported_tf');
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '1D', dayOpenSec: D0, remainSteps: 0 }).reason, 'no_future');
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '1D', dayOpenSec: D0, remainSteps: 5, researchMode: true }).reason, 'research_mode');
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '1D', dayOpenSec: D0, remainSteps: 5, isCaseDataset: true }).reason, 'case_dataset');
  assert.equal(DrillCore.canDrill({ sym: 'BTC', tf: '1D', dayOpenSec: Date.UTC(2016, 0, 1) / 1000, remainSteps: 5 }).reason, 'before_inception');
  assert.equal(DrillCore.canDrill({ sym: 'SOL', tf: '1D', dayOpenSec: Date.UTC(2019, 5, 1) / 1000, remainSteps: 5 }).reason, 'before_inception');
  assert.equal(DrillCore.canDrill({ sym: 'XAUUSD', tf: '1D', dayOpenSec: Date.UTC(2025, 3, 1) / 1000, remainSteps: 5 }).reason, 'before_inception');
});

test('buildVisibleSeries: 严格前缀因果（篡改未来 15m 柱对 15m/1H/4H 零影响）', () => {
  const bars15m = makeBars15(D0, 192, 50000); // D0 + D1
  const bars4hBg = DrillCore.aggregateBars(bars15m.slice(0, 96), H4_SEC, D1);
  const cursor = D1 + 3 * M15_SEC; // D+1 00:45 (3 根已揭示 15m)

  const tampered = bars15m.map(b => (b.time + M15_SEC > cursor
    ? { ...b, open: 999999, high: 999999, low: 1, close: 1, volume: 9999999 }
    : b));

  for (const tf of ['15m', '1H', '4H']) {
    const clean = DrillCore.buildVisibleSeries({ bars15m, bars4hBg, baseDayEnd: D1, cursorEndSec: cursor, tf });
    const dirty = DrillCore.buildVisibleSeries({ bars15m: tampered, bars4hBg, baseDayEnd: D1, cursorEndSec: cursor, tf });
    assert.deepEqual(dirty, clean, `tf=${tf} 泄露了未来数据`);
  }

  // 聚合与 forming 状态校验
  const s15 = DrillCore.buildVisibleSeries({ bars15m, bars4hBg, baseDayEnd: D1, cursorEndSec: cursor, tf: '15m' });
  assert.equal(s15.length, 99);
  const s1h = DrillCore.buildVisibleSeries({ bars15m, bars4hBg, baseDayEnd: D1, cursorEndSec: cursor, tf: '1H' });
  assert.equal(s1h.length, 25);
  assert.equal(s1h[24].forming, true);
  assert.equal(s1h[24].close, bars15m[98].close);
  assert.equal(s1h[24].open, bars15m[96].open);

  const s1hClosed = DrillCore.buildVisibleSeries({ bars15m, bars4hBg, baseDayEnd: D1, cursorEndSec: D1 + H1_SEC, tf: '1H' });
  assert.equal(s1hClosed[24].forming, false);
  const s4hStillForming = DrillCore.buildVisibleSeries({ bars15m, bars4hBg, baseDayEnd: D1, cursorEndSec: D1 + H1_SEC, tf: '4H' });
  assert.equal(s4hStillForming.length, 7);
  assert.equal(s4hStillForming[6].forming, true);
});

test('nextCursorEnd & nextDayEnd & computeReturnPlan: 对齐未收盘柱与返日结算天数', () => {
  const maxEnd = D1 + 5 * DAY_SEC;
  assert.equal(DrillCore.nextCursorEnd(D1, '15m', maxEnd), D1 + M15_SEC);
  // 停在 00:15 时按 1H 步进应先补齐 01:00，再按一次才到 02:00
  assert.equal(DrillCore.nextCursorEnd(D1 + M15_SEC, '1H', maxEnd), D1 + H1_SEC);
  assert.equal(DrillCore.nextCursorEnd(D1 + H1_SEC, '1H', maxEnd), D1 + 2 * H1_SEC);
  assert.equal(DrillCore.nextCursorEnd(D1 + H1_SEC, '4H', maxEnd), D1 + H4_SEC);
  assert.equal(DrillCore.nextCursorEnd(maxEnd - M15_SEC, '4H', maxEnd), maxEnd);

  assert.equal(DrillCore.nextDayEnd(D1, maxEnd), D1 + DAY_SEC);
  assert.equal(DrillCore.nextDayEnd(D1 + 3 * H1_SEC, maxEnd), D1 + DAY_SEC);

  assert.deepEqual(DrillCore.computeReturnPlan(D1, D1), {
    daysAdvanced: 0, targetDayEnd: D1, needFinishPartialDay: false, remainM15: 0, remainSteps: 0,
  });
  assert.deepEqual(DrillCore.computeReturnPlan(D1, D1 + 4 * H1_SEC + M15_SEC), {
    daysAdvanced: 1, targetDayEnd: D1 + DAY_SEC, needFinishPartialDay: true, remainM15: 79, remainSteps: 79,
  });
  assert.deepEqual(DrillCore.computeReturnPlan(D1, D1 + DAY_SEC), {
    daysAdvanced: 1, targetDayEnd: D1 + DAY_SEC, needFinishPartialDay: false, remainM15: 0, remainSteps: 0,
  });
});

test('evaluateBarRisk: 跳过开仓当根与已结清区间、支持跳空按开盘止损与 R 极值', () => {
  const pnlOf = (p, px) => (px - p.entry) / p.entry * (p.side === '多' ? 1 : -1) * p.lev * p.margin;
  const marginOf = p => p.margin;
  const pos = { side: '多', entry: 100, stop: 99, lev: 10, margin: 1000, r0: 100, exactEntryEnd: D1 + H1_SEC };

  // 开仓前与开仓当根不检查
  const rBefore = DrillCore.evaluateBarRisk(pos, { time: D1, open: 100, high: 100, low: 50, close: 100 }, pnlOf, marginOf);
  assert.equal(rBefore.triggered, false);

  // 未触止损但刷新 maxR / minR
  const rSafe = DrillCore.evaluateBarRisk(pos, { time: D1 + H1_SEC, open: 100, high: 102, low: 99.5, close: 101 }, pnlOf, marginOf);
  assert.equal(rSafe.triggered, false);
  assert.ok(Math.abs(rSafe.maxR - 2) < 1e-6);
  assert.ok(Math.abs(rSafe.minR - (-0.5)) < 1e-6);

  // 正常盘中触及止损
  const rStop = DrillCore.evaluateBarRisk(pos, { time: D1 + H1_SEC + M15_SEC, open: 100.2, high: 100.3, low: 98.4, close: 99.8 }, pnlOf, marginOf);
  assert.equal(rStop.triggered, true);
  assert.equal(rStop.reason, '触发止损');
  assert.equal(rStop.execPx, 99);

  // 向下跳空越过止损按开盘价成交
  const rGap = DrillCore.evaluateBarRisk(pos, { time: D1 + H1_SEC + M15_SEC, open: 97.5, high: 98, low: 97, close: 97.5 }, pnlOf, marginOf);
  assert.equal(rGap.triggered, true);
  assert.equal(rGap.execPx, 97.5);
});

test('formatBlindLabel / checkBasis / estimateFriction', () => {
  const lbl = DrillCore.formatBlindLabel(D1 + 3 * H1_SEC + M15_SEC, D0);
  assert.equal(lbl, 'D+1 03:15');
  assert.ok(!/2024/.test(lbl));
  assert.equal(DrillCore.formatBlindLabel(D0, D0, true), 'D0');

  const b = makeBars15(D0, 96, 100);
  const lastClose = b[95].close;
  assert.equal(DrillCore.checkBasis(b, D1, lastClose * 0.998).ok, true);
  assert.equal(DrillCore.checkBasis(b, D1, lastClose * 0.5).ok, false);

  const fr = DrillCore.estimateFriction(40000, 200, 0.0005);
  assert.equal(fr.costU, 40);
  assert.equal(fr.costR, 0.2);
  assert.equal(fr.high, true);
});

test('loadInitialWindow: 币安主源命中缓存，失败自动回退 OKX', async () => {
  DrillCore.clearCache();
  let calls = 0;
  const mockFetch = async url => {
    calls++;
    const u = new URL(url);
    if (u.hostname.includes('binance')) {
      const interval = u.searchParams.get('interval');
      const step = interval === '4h' ? H4_SEC : M15_SEC;
      const s = Math.floor(Number(u.searchParams.get('startTime')) / 1000);
      const e = Math.floor(Number(u.searchParams.get('endTime')) / 1000);
      const rows = [];
      for (let t = s; t <= e && rows.length < 1000; t += step) {
        rows.push([t * 1000, '100', '101', '99', '100', '50']);
      }
      return { ok: true, json: async () => rows };
    }
    throw new Error('unexpected host');
  };

  const st1 = await DrillCore.loadInitialWindow('BTC', D0, {
    refDayClose: 100,
    maxDayEndSec: D1 + 30 * DAY_SEC,
    nowSec: D1 + 60 * DAY_SEC,
    fetchFn: mockFetch,
  });
  assert.equal(st1.source, 'binance-15m');
  assert.equal(st1.bars15m.length, 960);
  assert.equal(st1.bars4hBg.length, 726);
  const callsAfterFirst = calls;
  assert.equal(callsAfterFirst, 2); // 1 次 15m + 1 次 4h

  // 第二次同区间命中内存缓存，0 新请求
  const st2 = await DrillCore.loadInitialWindow('BTC', D0, {
    refDayClose: 100,
    maxDayEndSec: D1 + 30 * DAY_SEC,
    nowSec: D1 + 60 * DAY_SEC,
    fetchFn: mockFetch,
  });
  assert.equal(st2.source, 'cache');
  assert.equal(calls, callsAfterFirst);

  // OKX 回退校验
  DrillCore.clearCache();
  const okxFetch = async url => {
    const u = new URL(url);
    if (u.hostname.includes('binance')) return { ok: false, status: 451 };
    const bar = u.searchParams.get('bar');
    const step = bar === '4H' ? H4_SEC : M15_SEC;
    const after = Math.floor(Number(u.searchParams.get('after')) / 1000);
    const rows = [];
    for (let i = 1; i <= 100; i++) {
      const t = after - i * step;
      rows.push([String(t * 1000), '200', '202', '198', '200', '10']);
    }
    return { ok: true, json: async () => ({ code: '0', data: rows }) };
  };
  const st3 = await DrillCore.loadInitialWindow('SOL', D0, {
    refDayClose: 200,
    maxDayEndSec: D1 + 2 * DAY_SEC,
    nowSec: D1 + 10 * DAY_SEC,
    fetchFn: okxFetch,
  });
  assert.equal(st3.source, 'okx-15m');
  assert.ok(st3.bars15m.some(b => b.time >= D1));
});

function buildSingleFileZip(filename, text, compress = true) {
  const nameBuf = Buffer.from(filename, 'utf8');
  const rawBuf = Buffer.from(text, 'utf8');
  const dataBuf = compress ? zlib.deflateRawSync(rawBuf) : rawBuf;
  const method = compress ? 8 : 0;
  const lfh = Buffer.alloc(30);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(method, 8);
  lfh.writeUInt32LE(dataBuf.length, 18);
  lfh.writeUInt32LE(rawBuf.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  const cdOff = lfh.length + nameBuf.length + dataBuf.length;
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(method, 10);
  cd.writeUInt32LE(dataBuf.length, 20);
  cd.writeUInt32LE(rawBuf.length, 24);
  cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt32LE(0, 42);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length + nameBuf.length, 12);
  eocd.writeUInt32LE(cdOff, 16);
  return Buffer.concat([lfh, nameBuf, dataBuf, cd, nameBuf, eocd]);
}

test('美股 ET 夏/冬令时收盘与跨周末交易日会话映射', () => {
  const summer = Date.UTC(2026, 6, 1) / 1000; // EDT -> 20:00 UTC
  const winter = Date.UTC(2026, 11, 1) / 1000; // EST -> 21:00 UTC
  assert.equal(DrillCore.isUsEdt(summer), true);
  assert.equal(DrillCore.isUsEdt(winter), false);
  assert.equal(DrillCore.sessionCloseOf(summer, 'us_et'), summer + 20 * H1_SEC);
  assert.equal(DrillCore.sessionCloseOf(winter, 'us_et'), winter + 21 * H1_SEC);

  const fri = Date.UTC(2026, 11, 4) / 1000;
  const mon = Date.UTC(2026, 11, 7) / 1000;
  const tue = Date.UTC(2026, 11, 8) / 1000;
  const sessions = DrillCore.buildSessions(fri, [mon, tue], 'us_et', Date.UTC(2026, 11, 20) / 1000);
  assert.equal(sessions.length, 3);
  assert.equal(sessions[0].closeSec, fri + 21 * H1_SEC);
  assert.equal(sessions[1].closeSec, mon + 21 * H1_SEC);

  // 周六 12:00 UTC 归属周一交易日（仅推进 1 根日线）
  const satNoon = Date.UTC(2026, 11, 5, 12, 0) / 1000;
  const plan = DrillCore.computeReturnPlan(sessions[0].closeSec, satNoon, sessions);
  assert.equal(plan.daysAdvanced, 1);
  assert.equal(plan.targetDayEnd, mon + 21 * H1_SEC);
  assert.equal(plan.needFinishPartialDay, true);
  assert.equal(plan.remainM15, (mon + 21 * H1_SEC - satNoon) / M15_SEC);

  const mapped = DrillCore.sessionForBarTime(satNoon, sessions, fri, sessions[0].closeSec);
  assert.equal(mapped.step, 1);
  assert.equal(mapped.dayOpenSec, mon);

  assert.equal(DrillCore.nextDayEnd(sessions[0].closeSec, sessions[2].closeSec, sessions), mon + 21 * H1_SEC);

  // 复盘真实标签 vs 盲测中性标签
  const realSt = DrillCore.formatCursorStatus(sessions[0].closeSec, fri, sessions[0].closeSec, { blind: false, session: 'us_et', sessions });
  assert.ok(realSt.includes('2026-12-04') && realSt.includes('16:00 ET'));
  const blindClosed = DrillCore.formatCursorStatus(sessions[1].closeSec, fri, sessions[0].closeSec, { blind: true, session: 'us_et', sessions });
  assert.equal(blindClosed, 'D+1 收盘');
});

test('TradFi 拉取链：ZIP 归档解压、OKX 覆盖早期/近期、06-trainer.js DRILL_INCEPTION 严格一致', async () => {
  DrillCore.clearCache();
  const d0 = Date.UTC(2026, 11, 1) / 1000;
  const csvLines = ['open_time,open,high,low,close,volume'];
  for (let i = 0; i < 96; i++) {
    csvLines.push(`${(d0 + i * M15_SEC) * 1000},420,425,418,422,100`);
  }
  const zipBuf = buildSingleFileZip('TSLAUSDT-15m-2026-12-01.zip', csvLines.join('\n'), true);
  const txt = await DrillCore.unzipFirstText(zipBuf);
  assert.equal(DrillCore.parseCsvKlines(txt, M15_SEC).length, 96);

  const seenHosts = [];
  const mockZipFetch = async url => {
    const u = new URL(url);
    seenHosts.push(u.hostname + u.pathname);
    if (u.hostname === 'data.binance.vision') {
      return { ok: true, arrayBuffer: async () => zipBuf };
    }
    return { ok: false, status: 404 };
  };
  const r1 = await DrillCore.fetchKlinesRange('TSLA', '15m', d0, d0 + DAY_SEC, {
    nowSec: Date.UTC(2026, 11, 17) / 1000,
    fetchFn: mockZipFetch,
  });
  assert.equal(r1.source, 'binance-um-15m');
  assert.equal(r1.bars.length, 96);
  assert.ok(seenHosts.every(h => h.startsWith('data.binance.vision')));

  // XAUUSD 在 2025-05 早于币安上线，直接走 OKX
  DrillCore.clearCache();
  const may1 = Date.UTC(2025, 4, 1) / 1000;
  const okxOnlyFetch = async url => {
    const u = new URL(url);
    assert.equal(u.hostname, 'www.okx.com');
    const after = Math.floor(Number(u.searchParams.get('after')) / 1000);
    const rows = [];
    for (let i = 1; i <= 100; i++) rows.push([String((after - i * M15_SEC) * 1000), '3200', '3210', '3190', '3205', '5']);
    return { ok: true, json: async () => ({ code: '0', data: rows }) };
  };
  const r2 = await DrillCore.fetchKlinesRange('XAUUSD', '15m', may1, may1 + DAY_SEC, {
    nowSec: Date.UTC(2026, 11, 17) / 1000,
    fetchFn: okxOnlyFetch,
  });
  assert.equal(r2.source, 'okx-15m');
  assert.equal(r2.bars.length, 96);

  // 校验 06-trainer.js 中 DRILL_INCEPTION 与 DrillCore.SUPPORTED_SYMBOLS 完全同步
  const trSrc = fs.readFileSync(new URL('../js/06-trainer.js', import.meta.url), 'utf8');
  const m = trSrc.match(/const DRILL_INCEPTION = \{([\s\S]*?)\};/);
  assert.ok(m, '未找到 DRILL_INCEPTION');
  const _dUtc = (y, mo, d) => Date.UTC(y, mo - 1, d) / 1000;
  const map = Function('_dUtc', `return {${m[1]}};`)(_dUtc);
  assert.deepEqual(Object.keys(map).sort(), [...DrillCore.SUPPORTED_LIST].sort());
  for (const sym of DrillCore.SUPPORTED_LIST) {
    assert.equal(map[sym], DrillCore.SUPPORTED_SYMBOLS[sym].inceptionSec, `${sym} inceptionSec 不一致`);
  }
});

test('computeMacd: 与 02-data.js macdLocal 严格同口径且前缀因果', () => {
  assert.deepEqual(DrillCore.computeMacd([]), { diff: [], dea: [], hist: [] });
  const dataSrc = fs.readFileSync(new URL('../js/02-data.js', import.meta.url), 'utf8');
  const m = dataSrc.match(/function macdLocal\(closes\)\{[\s\S]*?\n\}/);
  assert.ok(m, '未找到 macdLocal');
  const macdLocal = Function(`${m[0]}; return macdLocal;`)();

  const closes = Array.from({ length: 80 }, (_, i) => 50000 + Math.sin(i / 5) * 1800 + i * 45);
  const bars = closes.map((c, i) => ({ time: D0 + i * H4_SEC, open: c, high: c + 50, low: c - 50, close: c, volume: 10 }));
  const got = DrillCore.computeMacd(bars);
  const ref = macdLocal(closes);
  for (let i = 0; i < closes.length; i++) {
    assert.equal(got.diff[i].time, bars[i].time);
    assert.ok(Math.abs(got.diff[i].value - ref.diff[i]) < 1e-9);
    assert.ok(Math.abs(got.dea[i].value - ref.dea[i]) < 1e-9);
    assert.ok(Math.abs(got.hist[i].value - ref.hist[i]) < 1e-9);
  }
});

test('4H-only 模式: 120天 4H 背景、零 15m 请求、extendForward 仅拉 4H、ensure15mAround 按需切回', async () => {
  assert.equal(DrillCore.INIT_H4_BG_DAYS, 120);
  assert.equal(DrillCore.INIT_H4_FWD_DAYS, 30);
  assert.equal(DrillCore.EXTEND_H4_DAYS, 60);
  assert.deepEqual(DrillCore.TIMEFRAMES_1W, ['1D', '4H']);

  DrillCore.clearCache();
  const base = Date.UTC(2024, 5, 1) / 1000;
  const baseEnd = base + DAY_SEC;
  const maxEnd = baseEnd + 120 * DAY_SEC;
  const requested = [];
  const mockFetch = async url => {
    const u = new URL(url);
    const interval = u.searchParams.get('interval');
    const st = Math.floor(Number(u.searchParams.get('startTime')) / 1000);
    const en = Math.floor(Number(u.searchParams.get('endTime')) / 1000);
    const step = interval === '4h' ? H4_SEC : M15_SEC;
    requested.push({ interval, st, en });
    const rows = [];
    for (let t = st, k = 0; t <= en && k < 1000; t += step, k++) {
      const px = 60000 + Math.floor((t - base) / DAY_SEC) * 10;
      rows.push([t * 1000, String(px), String(px + 20), String(px - 20), String(px), '12']);
    }
    return { ok: true, json: async () => rows };
  };

  const state = await DrillCore.loadInitialWindow('BTC', base, {
    h4Only: true,
    refDayClose: 60000,
    maxDayEndSec: maxEnd,
    nowSec: Date.UTC(2026, 11, 17) / 1000,
    fetchFn: mockFetch,
  });
  assert.equal(state.h4Only, true);
  assert.equal(state.bars15m.length, 0);
  assert.equal(requested.filter(r => r.interval === '15m').length, 0, '纯 4H 初始加载不应请求 15m');
  assert.ok(state.bars4hBg.length >= 120 * 6, `4H 应包含 120 天背景+前瞻，实际 ${state.bars4hBg.length}`);
  assert.equal(state.bars4hBg[0].time, base - 120 * DAY_SEC);

  // 推进 25 天并续载，仍零 15m 请求
  state.cursorEndSec = baseEnd + 25 * DAY_SEC;
  await DrillCore.extendForward(state, { fetchFn: mockFetch });
  assert.equal(requested.filter(r => r.interval === '15m').length, 0, '纯 4H 续载不应请求 15m');
  assert.ok(state.loaded4hEndSec >= baseEnd + 60 * DAY_SEC);

  // 切回 15m：按需拉取 cursorEndSec 附近窗口
  const up = await DrillCore.ensure15mAround(state, state.cursorEndSec, { fetchFn: mockFetch });
  assert.equal(up.fetched, true);
  assert.equal(state.h4Only, false);
  assert.ok(state.bars15m.length >= 6 * 96);
  assert.ok(requested.filter(r => r.interval === '15m').length >= 1);

  // 4H 序列在切回 15m 且处于盘中 00:30 时包含已收盘 4H + 1 根 forming 4H
  const midCursor = state.cursorEndSec + 2 * M15_SEC;
  const vis4h = DrillCore.buildVisibleSeries({
    bars15m: state.bars15m, bars4hBg: state.bars4hBg, baseDayEnd: baseEnd, cursorEndSec: midCursor, tf: '4H',
  });
  assert.equal(vis4h[vis4h.length - 1].forming, true);
  assert.equal(vis4h[vis4h.length - 2].forming, false);
});

test('1W 周线下钻: buildWeeklySessions、严格因果 1D forming 柱、周步进结算与 4H 风控', async () => {
  const mon0 = Date.UTC(2026, 5, 8) / 1000;  // 2026-06-08 Mon
  const fri0 = Date.UTC(2026, 5, 12) / 1000; // 2026-06-12 Fri (EDT -> 20:00 UTC)
  const mon1 = Date.UTC(2026, 5, 15) / 1000; // 2026-06-15 Mon
  const fri1 = Date.UTC(2026, 5, 19) / 1000; // 2026-06-19 Fri
  const mon2 = Date.UTC(2026, 5, 22) / 1000; // 2026-06-22 Mon
  const fri2 = Date.UTC(2026, 5, 26) / 1000; // 2026-06-26 Fri

  const ws = DrillCore.buildWeeklySessions(mon0, fri0, [
    { weekOpenSec: mon1, availDayOpenSec: fri1 },
    { weekOpenSec: mon2, availDayOpenSec: fri2 },
  ], 'us_et');
  assert.equal(ws.length, 3);
  assert.equal(ws[0].dayOpenSec, mon0);
  assert.equal(ws[0].availDayOpenSec, fri0);
  assert.equal(ws[0].closeSec, fri0 + 20 * 3600);
  assert.equal(ws[1].dayOpenSec, mon1);
  assert.equal(ws[1].closeSec, fri1 + 20 * 3600);

  // 周中返回计划（周一 12:00 UTC 停在 W+1 内）
  const midW1 = mon1 + 12 * 3600;
  const plan = DrillCore.computeReturnPlan(ws[0].closeSec, midW1, ws, H4_SEC);
  assert.equal(plan.daysAdvanced, 1);
  assert.equal(plan.targetDayEnd, ws[1].closeSec);
  assert.equal(plan.needFinishPartialDay, true);
  assert.equal(plan.remainSteps, Math.ceil((ws[1].closeSec - midW1) / H4_SEC));

  // 状态文案
  assert.match(DrillCore.formatCursorStatus(ws[0].closeSec, fri0, ws[0].closeSec, { blind: true, sessions: ws, parentTf: '1W' }), /^W0 周收盘/);
  assert.match(DrillCore.formatCursorStatus(ws[1].closeSec, fri0, ws[0].closeSec, { blind: true, sessions: ws, parentTf: '1W' }), /^W\+1 周收盘/);
  assert.match(DrillCore.formatCursorStatus(ws[1].closeSec, fri0, ws[0].closeSec, { blind: false, session: 'us_et', sessions: ws, parentTf: '1W' }), /2026-06-19 周收盘/);

  // 严格因果 1D forming 柱：篡改周一未收盘 1D OHLCV 绝不泄露
  const bars1d = [
    { time: fri0, open: 200, high: 205, low: 198, close: 202, volume: 100 },
    { time: mon1, open: 99999, high: 99999, low: 1, close: 1, volume: 999999 },
  ];
  const bars4hBg = [
    { time: mon1, open: 202, high: 206, low: 201, close: 204, volume: 10 },
    { time: mon1 + 4 * 3600, open: 204, high: 208, low: 203, close: 207, volume: 15 },
    { time: mon1 + 8 * 3600, open: 207, high: 209, low: 206, close: 208, volume: 12 },
    { time: mon1 + 12 * 3600, open: 208, high: 9999, low: 1, close: 1, volume: 999 }, // 未来未收盘
  ];
  const vis1d = DrillCore.buildVisibleSeries({
    bars15m: [], bars4hBg, bars1d, session: 'us_et', baseDayEnd: ws[0].closeSec, cursorEndSec: midW1, tf: '1D',
  });
  assert.equal(vis1d.length, 2);
  assert.equal(vis1d[0].forming, false);
  assert.equal(vis1d[1].time, mon1);
  assert.equal(vis1d[1].forming, true);
  assert.equal(vis1d[1].open, 202);
  assert.equal(vis1d[1].high, 209);
  assert.equal(vis1d[1].low, 201);
  assert.equal(vis1d[1].close, 208);

  // 4H 风控：EST 21:00 UTC 非 4H 对齐边界也能命中 20:00-24:00 柱
  const friEst = Date.UTC(2026, 11, 4) / 1000;
  const fromEst = friEst + 21 * 3600;
  const toEst = friEst + 24 * 3600;
  const mockState = {
    h4Only: true,
    bars15m: [],
    bars4hBg: [{ time: friEst + 20 * 3600, open: 350, high: 352, low: 340, close: 345, volume: 5 }],
  };
  const rb = DrillCore.getRiskBarsBetween(mockState, fromEst, toEst);
  assert.equal(rb.tfLabel, '4H');
  assert.equal(rb.bars.length, 1);
  const ev = DrillCore.evaluateBarRisk(
    { side: '多', stop: 342, r0: 100, exactEntryEnd: fromEst },
    rb.bars[0],
    (p, px) => (px - 350) * 10,
    () => 1000,
    rb.stepSec,
  );
  assert.equal(ev.triggered, true);
  assert.equal(ev.reason, '触发止损');
  assert.equal(ev.execPx, 342);
});

