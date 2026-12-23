import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '..');

test('perf-budget.json defines valid mobile4x and desktop1x gates for phases 1..4', () => {
  const budgetPath = path.join(WEB, 'tools/perf/perf-budget.json');
  const data = JSON.parse(fs.readFileSync(budgetPath, 'utf8'));
  assert.ok(data.mobile4x && data.desktop1x && data.phases);
  for (const ph of ['phase1', 'phase2', 'phase3', 'phase4']) {
    assert.ok(Array.isArray(data.phases[ph]) && data.phases[ph].length > 0, `missing ${ph}`);
    for (const key of data.phases[ph]) {
      assert.equal(typeof data.mobile4x[key], 'number', `mobile4x.${key} must be number`);
      assert.equal(typeof data.desktop1x[key], 'number', `desktop1x.${key} must be number`);
      assert.ok(data.mobile4x[key] >= data.desktop1x[key], `mobile4x.${key} should be >= desktop1x.${key}`);
    }
  }
});

test('CryptoDrillCore: computeCausalSMA & computeCausalMACD remain strictly prefix-causal across random step slices', async () => {
  const sharedSrc = fs.readFileSync(path.join(WEB, 'js/00-market-shared.js'), 'utf8');
  const coreSrc = fs.readFileSync(path.join(WEB, 'js/31-crypto-drill-core.js'), 'utf8');
  const win = {};
  new Function('window', 'globalThis', sharedSrc)(win, win);
  new Function('window', 'globalThis', coreSrc)(win, win);
  const C = win.CryptoDrillCore;
  assert.ok(C && typeof C.computeCausalSMA === 'function' && typeof C.computeCausalMACD === 'function');

  // Generate 300 deterministic OHLCV bars
  const bars = [];
  let px = 50000;
  for (let i = 0; i < 300; i++) {
    const delta = Math.sin(i * 0.27) * 420 + Math.cos(i * 0.11) * 190;
    const o = px;
    const c = Math.max(100, o + delta);
    const h = Math.max(o, c) + 80;
    const l = Math.min(o, c) - 80;
    bars.push({ time: 1700000000 + i * 3600, open: o, high: h, low: l, close: c, volume: 100 + (i % 50) });
    px = c;
  }

  // Full precomputation
  const fullMa20 = C.computeCausalSMA(bars, bars.length - 1, 0, 20);
  const fullMacd = C.computeCausalMACD(bars, bars.length - 1, 0);

  // Prefix slices at multiple cutoffs must match full precomputation bit-exactly!
  for (const cut of [25, 60, 120, 199, 250, 300]) {
    const pref = bars.slice(0, cut);
    const pMa = C.computeCausalSMA(pref, cut - 1, 0, 20);
    const pMacd = C.computeCausalMACD(pref, cut - 1, 0);
    assert.equal(pMa.length, cut - 19);
    for (let i = 0; i < pMa.length; i++) {
      assert.equal(pMa[i].time, fullMa20[i].time);
      assert.equal(pMa[i].value, fullMa20[i].value, `MA20 drift at cut=${cut} i=${i}`);
    }
    assert.equal(pMacd.dif.length, cut);
    for (let i = 0; i < cut; i++) {
      assert.equal(pMacd.dif[i].value, fullMacd.dif[i].value, `MACD dif drift at cut=${cut} i=${i}`);
      assert.equal(pMacd.dea[i].value, fullMacd.dea[i].value, `MACD dea drift at cut=${cut} i=${i}`);
      assert.equal(pMacd.hist[i].value, fullMacd.hist[i].value, `MACD hist drift at cut=${cut} i=${i}`);
    }
  }
});

test('CoverageCore: empty-intervals fast path matches zero-coverage structure', () => {
  const coreSrc = fs.readFileSync(path.join(WEB, 'js/32-coverage-core.js'), 'utf8');
  const win = {};
  new Function('window', 'globalThis', coreSrc)(win, win);
  const CC = win.CoverageCore;

  const times = new Float64Array(100);
  for (let i = 0; i < 100; i++) times[i] = 1700000000 + i * 86400;
  const covExact = CC.computeSymbolCoverage({ sym: 'BTC', tf: '1D', times, intervals: [] });
  assert.equal(covExact.exactMode, true);
  assert.equal(covExact.totalBars, 100);
  assert.equal(covExact.coveredBars, 0);
  assert.equal(covExact.pct, 0);
  assert.equal(covExact.maxDepth, 0);
  assert.deepEqual(covExact.depthHist, { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
  assert.equal(covExact.barCounts.length, 100);
  assert.equal(covExact.barCounts[0], 0);

  const covEst = CC.computeSymbolCoverage({
    sym: 'XOM', tf: '1D',
    manifestEntry: { nBars: 16352, firstTs: 100000000, lastTs: 1700000000 },
    intervals: [],
  });
  assert.equal(covEst.exactMode, false);
  assert.equal(covEst.totalBars, 16352);
  assert.equal(covEst.coveredBars, 0);
  assert.equal(covEst.barCounts, null);
  assert.ok(covEst.yearsTotal > 40);
});

test('CoverageCore: createAnalyticsIndex matches computeSymbolReplayAnalytics bit-exactly at 400/2000/10000 sessions', () => {
  const coreSrc = fs.readFileSync(path.join(WEB, 'js/32-coverage-core.js'), 'utf8');
  const win = {};
  new Function('window', 'globalThis', coreSrc)(win, win);
  const CC = win.CoverageCore;
  assert.equal(typeof CC.createAnalyticsIndex, 'function');

  const syms = ['BTC', 'ETH', 'SOL', 'XOM', 'NVDA', 'AAPL', 'MSFT', 'TSLA', 'AMD', 'META'];
  const buildDataset = (nSessions) => {
    const sessions = [];
    const journal = [];
    const base = 1700000000;
    for (let i = 0; i < nSessions; i++) {
      const isMulti = i % 7 === 0;
      const sym = syms[i % syms.length];
      const tf = isMulti ? (i % 2 === 0 ? '1H' : '4H') : (i % 3 === 0 ? '1W' : '1D');
      const s0 = base - i * 86400;
      const cond = i % 19 === 0 ? '放弃' : (i % 23 === 0 ? '进行中' : '完成');
      const winFlag = i % 2 === 0;
      const trades = isMulti
        ? [
            { trade_id: `t-${i}-a`, sym: 'BTC', tf, pid: i * 10 + 1, side: '多', entry_ts: s0 + 3600, exit_ts: s0 + 7200, entry: 60000, exit_price: winFlag ? 62000 : 58500, capital: 10000, pnl_u: winFlag ? 333.33 : -250, ratio: 1, r0: 250 },
            { trade_id: `t-${i}-b`, sym: 'ETH', tf, pid: i * 10 + 2, side: '空', entry_ts: s0 + 3600, exit_ts: s0 + 10800, entry: 3000, exit_price: winFlag ? 2900 : 3120, capital: 10000, pnl_u: winFlag ? 333.33 : -400, ratio: 1, r0: 250 },
          ]
        : [
            { trade_id: `t-${i}-1`, sym, tf, pid: i * 10 + 1, side: i % 4 === 0 ? '空' : '多', entry_ts: s0 + 86400, exit_ts: s0 + 86400 * 3, entry: 100, exit_price: 104, capital: 5000, pnl_u: 200, ratio: 0.5, partial: true, r0: 200 },
            { trade_id: `t-${i}-2`, sym, tf, pid: i * 10 + 1, side: i % 4 === 0 ? '空' : '多', entry_ts: s0 + 86400, exit_ts: s0 + 86400 * 8, entry: 100, exit_price: winFlag ? 108 : 95, capital: 5000, pnl_u: winFlag ? 400 : -250, ratio: 1, r0: 200 },
          ];
      sessions.push({
        id: 10000 + i,
        ts: 1710000000000 + i * 1000,
        mode: isMulti ? 'crypto_intraday' : 'trainer',
        sym: isMulti ? 'BTC+ETH' : sym,
        symbols: isMulti ? ['BTC', 'ETH'] : undefined,
        tf, startTs: s0, endTs: s0 + 86400 * 20, steps: 20, cond,
        trades,
      });
      if (i % 5 === 0) {
        // Duplicate of session trade (must dedup identically) + standalone manual trade
        journal.push({ ...trades[0], session_id: 10000 + i, mode: 'trainer' });
        journal.push({
          trade_id: `j-${i}`, sym, tf: '1D', pid: 900000 + i, mode: 'manual',
          side: '多', entry_ts: s0 + 86400 * 2, exit_ts: s0 + 86400 * 9,
          entry: 50, exit_price: winFlag ? 55 : 47, capital: 4000, pnl_u: winFlag ? 400 : -240, ratio: 1,
        });
      }
    }
    return { sessions, journal };
  };

  // Exhaustive parity check at 400 sessions across multiple symbols, TFs, and sourceFilters
  const ds400 = buildDataset(400);
  const idx400 = CC.createAnalyticsIndex(ds400.sessions, ds400.journal);
  for (const sym of ['BTC', 'ETH', 'NVDA', 'XOM', 'UNKNOWN']) {
    for (const tfFilter of ['ALL', '1D', '1W', '1H', '4H']) {
      for (const sourceFilter of ['all', 'trainer', 'manual']) {
        const direct = CC.computeSymbolReplayAnalytics({
          sym, sessions: ds400.sessions, journal: ds400.journal, tfFilter, sourceFilter,
        });
        const indexed = idx400.get(sym, { tfFilter, sourceFilter });
        assert.deepStrictEqual(indexed, direct, `parity mismatch for ${sym}|${tfFilter}|${sourceFilter}`);
      }
    }
  }

  // Parity + performance check at 2000 and 10000 sessions
  for (const n of [2000, 10000]) {
    const ds = buildDataset(n);
    const idx = CC.createAnalyticsIndex(ds.sessions, ds.journal);
    for (const sym of ['BTC', 'NVDA']) {
      const direct = CC.computeSymbolReplayAnalytics({ sym, sessions: ds.sessions, journal: ds.journal, tfFilter: '1D', sourceFilter: 'all' });
      const indexed = idx.get(sym, { tfFilter: '1D', sourceFilter: 'all' });
      assert.deepStrictEqual(indexed, direct, `parity mismatch at n=${n} sym=${sym}`);
    }
    // Warm 1 lookup, then 100 cached repeat queries must be O(1) (< 5ms total)
    idx.get('BTC', { tfFilter: 'ALL', sourceFilter: 'all' });
    const t0 = performance.now();
    for (let k = 0; k < 100; k++) idx.get('BTC', { tfFilter: 'ALL', sourceFilter: 'all' });
    const dt = performance.now() - t0;
    assert.ok(dt < 5, `100 cached analytics lookups at n=${n} took ${dt.toFixed(2)}ms`);
  }
});
