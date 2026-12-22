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
  const coreSrc = fs.readFileSync(path.join(WEB, 'js/31-crypto-drill-core.js'), 'utf8');
  const win = {};
  const fn = new Function('window', 'globalThis', coreSrc);
  fn(win, win);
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
