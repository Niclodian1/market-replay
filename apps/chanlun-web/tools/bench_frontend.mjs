#!/usr/bin/env node
// Frontend micro-benchmarks: KBIN/CBIN decode, 1D->1W resample, MACD, trLabel, Cover67, MACD 3-seg, Drill picker, V8 Heap.
// Usage: node --expose-gc apps/chanlun-web/tools/bench_frontend.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '..');
const BIN = path.join(WEB, 'data-bin');

function loadInto(ctx, rel) {
  const code = fs.readFileSync(path.join(WEB, rel), 'utf8');
  vm.runInContext(code, ctx, { filename: rel });
}

function measure(label, fn, iters = 5) {
  fn(); // warm
  const times = [];
  let res;
  for (let i = 0; i < iters; i++) {
    const t0 = performance.now();
    res = fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const med = times[times.length >> 1];
  console.log(`  ${label.padEnd(40)} ${med.toFixed(3).padStart(8)} ms  (min=${times[0].toFixed(3)}ms)`);
  return { med, res };
}

const ctx = vm.createContext({
  console, Math, Date, Number, String, Array, Object, Map, Set, Proxy, WeakMap,
  Int8Array, Uint8Array, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, DataView, ArrayBuffer,
  URL, URLSearchParams, TextDecoder, TextEncoder, performance,
  window: {}, self: {}, document: { getElementById: () => null }, localStorage: { getItem: () => null, setItem: () => {} },
});
ctx.window = ctx;
ctx.globalThis = ctx;

loadInto(ctx, 'js/02-kbin-store.js');
loadInto(ctx, 'js/13-cover67.js');
loadInto(ctx, 'js/18-macd-3seg.js');

const btcBuf = fs.readFileSync(path.join(BIN, 'btc.kbin'));
const xomBuf = fs.readFileSync(path.join(BIN, 'xom.kbin'));
const ctxBuf = fs.readFileSync(path.join(BIN, 'context.cbin'));

const toAB = buf => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

console.log('=== Frontend Binary Decode & Core Math Benchmarks ===');
const KS = ctx.KbinCodec;
const { res: btcDec } = measure('decodeKbin(BTC 3.2K bars)', () => KS.decodeKbin(toAB(btcBuf)), 10);
const { res: xomDec } = measure('decodeKbin(XOM 16.3K bars)', () => KS.decodeKbin(toAB(xomBuf)), 10);
const { res: xomW } = measure('resample1DTo1W(XOM 16.3K -> 3.4K)', () => KS.resample1DTo1W(xomDec), 10);
measure('computeMacdTyped(XOM 16.3K)', () => KS.computeMacdTyped(xomDec.close), 10);
measure('decodeCbin(context.cbin)', () => KS.decodeCbin(toAB(ctxBuf)), 10);

// Build bar object arrays for indicator benchmarks
const xomBars = new Array(xomDec.n);
for (let i = 0; i < xomDec.n; i++) {
  xomBars[i] = {
    time: xomDec.times[i],
    open: xomDec.open[i],
    high: xomDec.high[i],
    low: xomDec.low[i],
    close: xomDec.close[i],
    volume: xomDec.volume[i],
  };
}
const btcBars = new Array(btcDec.n);
for (let i = 0; i < btcDec.n; i++) {
  btcBars[i] = {
    time: btcDec.times[i],
    open: btcDec.open[i],
    high: btcDec.high[i],
    low: btcDec.low[i],
    close: btcDec.close[i],
    volume: btcDec.volume[i],
  };
}

console.log('\n=== Frontend Indicator Hot-Path Benchmarks (XOM 16,333 bars) ===');
measure('Cover67.compute(XOM)', () => ctx.Cover67.compute(xomBars), 5);
measure('Cover67.compute(BTC 3.2K)', () => ctx.Cover67.compute(btcBars), 5);
measure('macd3segComputeJS(XOM)', () => ctx.macd3segComputeJS(xomBars, 'XOM', '1D'), 5);
measure('macd3segComputeJS(BTC 3.2K)', () => ctx.macd3segComputeJS(btcBars, 'BTC', '1D'), 5);

// trLabel binary search simulation (16K bars, 1000 lookups)
const timesArr = xomDec.times;
measure('locateTime binary search x1000 (XOM)', () => {
  let s = 0;
  for (let k = 0; k < 1000; k++) {
    const ts = timesArr[(k * 16) % timesArr.length];
    s += KS.locateTime(timesArr, ts);
  }
  return s;
}, 10);

// V8 heap footprint with 2 decoded symbols resident
if (global.gc) {
  global.gc();
  const h0 = process.memoryUsage().heapUsed;
  const keep = [KS.decodeKbin(toAB(btcBuf)), KS.decodeKbin(toAB(xomBuf)), KS.decodeCbin(toAB(ctxBuf))];
  global.gc();
  const h1 = process.memoryUsage().heapUsed;
  console.log(`\n=== V8 Heap Delta (BTC + XOM KBIN + Context CBIN resident) ===`);
  console.log(`  Heap delta: ${((h1 - h0) / 1048576).toFixed(2)} MB (keep=${keep.length} objects, total bars=${btcDec.n + xomDec.n}, weekly=${xomW.n})`);
}
