#!/usr/bin/env node
// Unified CDP performance benchmark & budget gate for chanlun-web.
// Supports --url=<http://127.0.0.1:8770> --mode=mobile4x|desktop1x --suites=all|phase1|phase2|phase3|phase4 --check --out=<json>
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUDGETS = JSON.parse(readFileSync(path.join(HERE, 'perf-budget.json'), 'utf8'));

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const clean = a.replace(/^--/, '');
    const idx = clean.indexOf('=');
    return idx >= 0 ? [clean.slice(0, idx), clean.slice(idx + 1)] : [clean, 'true'];
  })
);

const BASE_URL = (args.url || 'http://127.0.0.1:8770').replace(/\/$/, '');
const MODE = args.mode === 'desktop1x' ? 'desktop1x' : 'mobile4x';
const CPU = MODE === 'mobile4x' ? 4 : 1;
const W = MODE === 'mobile4x' ? 390 : 1440;
const H = MODE === 'mobile4x' ? 844 : 900;
const SUITES = new Set((args.suites || 'all').split(',').map(s => s.trim()).filter(Boolean));
const CHECK = args.check === 'true';
const OUT_PATH = args.out || '';

const runSuite = name => SUITES.has('all') || SUITES.has(name);

const cdpPort = String(9600 + Math.floor(Math.random() * 350));
const chrome = spawn('/usr/bin/google-chrome', [
  '--headless=new',
  '--no-sandbox',
  '--enable-unsafe-swiftshader',
  `--remote-debugging-port=${cdpPort}`,
  `--user-data-dir=${mkdtempSync(joinPath(tmpdir(), 'cl-perf-'))}`,
  `--window-size=${W},${H}`,
  'about:blank',
], { stdio: 'ignore' });

function joinPath(...p) { return path.join(...p); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

let page;
for (let i = 0; i < 100 && !page; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    page = list.find(t => t.type === 'page');
  } catch {}
  if (!page) await sleep(150);
}
if (!page) {
  chrome.kill('SIGKILL');
  throw new Error('Chrome CDP failed to start');
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => { ws.onopen = r; });
let id = 0;
const pending = new Map();
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
  }
};
const call = (method, params = {}) => new Promise((resolve, reject) => {
  const n = ++id;
  pending.set(n, { resolve, reject });
  ws.send(JSON.stringify({ id: n, method, params }));
});
const ev = async expression => {
  const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails).slice(0, 600));
  }
  return r.result.value;
};
const until = async (expr, timeout = 90000) => {
  const s = Date.now();
  while (Date.now() - s < timeout) {
    try { if (await ev(expr)) return Date.now() - s; } catch {}
    await sleep(60);
  }
  throw new Error('Timeout waiting for: ' + expr);
};

async function getCdpNodes() {
  const { metrics } = await call('Performance.getMetrics');
  const map = Object.fromEntries(metrics.map(m => [m.name, m.value]));
  return { nodes: map.Nodes || 0, heapMB: +((map.JSHeapUsedSize || 0) / 1048576).toFixed(2) };
}

const metrics = {};
const details = {};

try {
  await call('Runtime.enable');
  await call('Page.enable');
  await call('Performance.enable');
  if (MODE === 'mobile4x') {
    await call('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true });
  }
  if (CPU > 1) await call('Emulation.setCPUThrottlingRate', { rate: CPU });

  // Always measure cold load when navigating initially
  await call('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__PERF_NAV_T0 = performance.now();`,
  });
  const navStart = Date.now();
  await call('Page.navigate', { url: `${BASE_URL}/index.html?sym=BTC&tf=1D` });
  await until("window.__INIT_OK === true && DATA?.levels?.['1D']", 90000);
  const initWall = Date.now() - navStart;
  const navPerf = await ev(`(() => {
    const n = performance.getEntriesByType('navigation')[0];
    const paints = Object.fromEntries(performance.getEntriesByType('paint').map(p => [p.name, +p.startTime.toFixed(1)]));
    const res = performance.getEntriesByType('resource');
    const transferKB = +(res.reduce((s, r) => s + (r.transferSize || 0), 0) / 1024).toFixed(1);
    return {
      initOk: +(window.__INIT_OK_MS || (performance.now() - (window.__PERF_NAV_T0 || 0))).toFixed(1),
      dcl: n ? +n.domContentLoadedEventEnd.toFixed(1) : 0,
      fcp: paints['first-contentful-paint'] || 0,
      transferKB,
    };
  })()`);
  metrics.coldLoad_initOk_ms = +(Math.min(initWall, navPerf.initOk)).toFixed(1);
  details.coldLoad = { ...navPerf, initWall };
  await sleep(800);

  // Ensure XOM is available if any phase1/2/3 runs
  if (runSuite('phase1') || runSuite('phase2') || runSuite('phase3')) {
    // Phase 3: switchSymbol XOM (first) + setTF 1D + themeToggle
    const swXom = await ev(`(async () => {
      const t = performance.now();
      await switchSymbol('XOM', true);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return +(performance.now() - t).toFixed(1);
    })()`);
    details.switchSymbol_XOM_first_ms = swXom;
    if (runSuite('phase3')) {
      metrics.switchSymbol_XOM_ms = swXom;
      const tf1w = await ev(`(async () => {
        const t = performance.now();
        await setTF('1W');
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return +(performance.now() - t).toFixed(1);
      })()`);
      const tf1d = await ev(`(async () => {
        const t = performance.now();
        await setTF('1D');
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return +(performance.now() - t).toFixed(1);
      })()`);
      details.setTF_1W_ms = tf1w;
      metrics.setTF_1D_ms = tf1d;

      const themeMs = await ev(`(async () => {
        const btn = document.getElementById('themeBtn');
        if (!btn) return 0;
        const t = performance.now();
        btn.click();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const ms = +(performance.now() - t).toFixed(1);
        btn.click();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return ms;
      })()`);
      metrics.themeToggle_ms = themeMs;
    }
  }

  // Phase 1: "开始练习" (cached XOM) + "加密演练" (step + cached TF switch)
  if (runSuite('phase1')) {
    const startPr = await ev(`(async () => {
      if (TR.active) endTrainer();
      if (inReplay()) exitReplay();
      const ts = DATA.levels['1D'].candles[5000][0];
      const t = performance.now();
      await enterTrainer({ repeat: { sym: 'XOM', tf: '1D', startTs: ts, steps: 100 } });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const ms = +(performance.now() - t).toFixed(1);
      return ms;
    })()`);
    metrics.startPractice_cached_ms = startPr;
    await ev(`(() => { if (TR.active) endTrainer(); })()`);
    await sleep(300);

    // Crypto drill
    const cdOpenT0 = Date.now();
    await ev(`(async () => { await LazyFeatures.ensure('cryptoDrill'); CryptoDrillUI.open(); return 1; })()`);
    const cdReadyMs = await until(`CryptoDrillUI.state.drill && !CryptoDrillUI.state.loading && document.getElementById('cdNextBtn')`, 90000);
    details.cryptoOpen = { readyMs: cdReadyMs, wallMs: Date.now() - cdOpenT0 };
    await sleep(600);

    const cdStep = await ev(`(async () => {
      const btn = document.getElementById('cdNextBtn');
      const sync = [], frame = [];
      for (let i = 0; i < 20; i++) {
        const t = performance.now();
        btn.click();
        const t1 = performance.now();
        await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
        sync.push(t1 - t);
        frame.push(performance.now() - t);
      }
      const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return +s[Math.floor(p * (s.length - 1))].toFixed(2); };
      return { syncP50: q(sync, .5), syncP95: q(sync, .95), frameP50: q(frame, .5), frameP95: q(frame, .95) };
    })()`);
    metrics.cryptoStep_syncP50_ms = cdStep.syncP50;
    metrics.cryptoStep_frameP50_ms = cdStep.frameP50;
    details.cryptoStep = cdStep;

    // Crypto TF switches: 1H -> 15m -> 4H -> 15m (cached)
    const cdTf = {};
    for (const [label, targetTf] of [['15m_first', '15m'], ['4H_first', '4H'], ['15m_cached', '15m']]) {
      cdTf[label] = await ev(`(async () => {
        const b = document.querySelector('#cryptoDrillModal [data-cd-tf="${targetTf}"]');
        if (!b) return null;
        const t = performance.now();
        b.click();
        for (let i = 0; i < 400 && (CryptoDrillUI.state.tfSwitching || CryptoDrillUI.state.tf !== '${targetTf}'); i++) {
          await new Promise(r => setTimeout(r, 20));
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return +(performance.now() - t).toFixed(1);
      })()`);
      await sleep(250);
    }
    details.cryptoTf = cdTf;
    if (cdTf['15m_cached'] != null) metrics.cryptoTfCached_ms = cdTf['15m_cached'];

    await ev(`(() => { CryptoDrillUI.close?.(); })()`);
    await sleep(300);
  }

  // Phase 2: Trainer step + reveal + end, Manual replay step
  if (runSuite('phase2')) {
    await ev(`(async () => {
      if (TR.active) endTrainer();
      if (inReplay()) exitReplay();
      if (currentSym !== 'XOM') await switchSymbol('XOM', true);
      if (activeTF !== '1D') await setTF('1D');
      const ts = DATA.levels['1D'].candles[5000][0];
      await enterTrainer({ repeat: { sym: 'XOM', tf: '1D', startTs: ts, steps: 120 } });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);
    await sleep(300);

    const trStep = await ev(`(async () => {
      const btn = document.getElementById('trainerNext');
      const sync = [], frame = [];
      for (let i = 0; i < 40; i++) {
        const t = performance.now();
        btn.click();
        const t1 = performance.now();
        await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
        sync.push(t1 - t);
        frame.push(performance.now() - t);
      }
      const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return +s[Math.floor(p * (s.length - 1))].toFixed(2); };
      return { syncP50: q(sync, .5), syncP95: q(sync, .95), frameP50: q(frame, .5), frameP95: q(frame, .95) };
    })()`);
    metrics.trainerStep_syncP50_ms = trStep.syncP50;
    metrics.trainerStep_frameP50_ms = trStep.frameP50;
    details.trainerStep = trStep;

    const revEnd = await ev(`(async () => {
      const t0 = performance.now();
      revealTrainer();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const reveal = +(performance.now() - t0).toFixed(1);
      const t1 = performance.now();
      endTrainer();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const end = +(performance.now() - t1).toFixed(1);
      return { reveal, end };
    })()`);
    metrics.trainerReveal_ms = revEnd.reveal;
    metrics.trainerEnd_ms = revEnd.end;
    await sleep(300);

    // Manual replay XOM 1D (~8200 bars)
    const manStep = await ev(`(async () => {
      if (TR.active) endTrainer();
      if (inReplay()) exitReplay();
      const ts = DATA.levels['1D'].candles[8200][0];
      enterReplay(ts);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const sync = [], frame = [];
      for (let i = 0; i < 40; i++) {
        const t = performance.now();
        stepReplay(1);
        const t1 = performance.now();
        await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
        sync.push(t1 - t);
        frame.push(performance.now() - t);
      }
      const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return +s[Math.floor(p * (s.length - 1))].toFixed(2); };
      exitReplay();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return { syncP50: q(sync, .5), syncP95: q(sync, .95), frameP50: q(frame, .5), frameP95: q(frame, .95) };
    })()`);
    metrics.replayStep_syncP50_ms = manStep.syncP50;
    metrics.replayStep_frameP50_ms = manStep.frameP50;
    details.replayStep = manStep;
  }

  // Phase 4: Coverage Atlas (复盘覆盖弹窗) with 400 synthetic sessions + 10-cycle DOM node stability
  if (runSuite('phase4')) {
    await ev(`(async () => {
      await PracticeStore.ready;
      const syms = ['BTC','ETH','SOL','XOM','NVDA','AAPL','MSFT','TSLA'];
      const base = 1700000000;
      const rows = [];
      for (let i = 0; i < 400; i++) {
        const sym = syms[i % syms.length];
        const s0 = base - (i * 86400 * 5);
        const s1 = s0 + 86400 * 60;
        const win = i % 2 === 0;
        rows.push({
          id: 900000 + i,
          sym, tf: i % 3 === 0 ? '1W' : '1D',
          startTs: s0, endTs: s1,
          steps: 60, cond: '完成', capital: 100000,
          pnl: win ? 3200 : -1800,
          trades: [{
            id: i * 2 + 1, posId: 'p-' + i, symbol: sym, side: '多',
            entryTime: s0 + 86400 * 5, exitTime: s0 + 86400 * 20,
            entryPrice: 100, exitPrice: win ? 108 : 96,
            pnl: win ? 3200 : -1800, closed: true, exitReason: win ? '止盈' : '止损',
          }],
        });
      }
      for (const r of rows) PracticeStore.put(r);
      return rows.length;
    })()`);
    await sleep(300);

    // Warm 1 cycle to establish post-first-open baseline, then measure open + 10 open/close cycles
    const covOpen = async () => ev(`(async () => {
      const t = performance.now();
      if (window.LazyFeatures?.ensure) await LazyFeatures.ensure('coverage');
      window.CoverageUI?.openAtlas?.();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return +(performance.now() - t).toFixed(1);
    })()`);
    const covClose = async () => ev(`(async () => {
      window.CoverageUI?.closeAtlas?.();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);

    const open1 = await covOpen();
    await covClose();
    await call('HeapProfiler.collectGarbage').catch(() => {});
    await sleep(150);
    const before = await getCdpNodes();

    const openTimes = [];
    for (let i = 0; i < 10; i++) {
      openTimes.push(await covOpen());
      await covClose();
    }
    await call('HeapProfiler.collectGarbage').catch(() => {});
    await sleep(150);
    const after = await getCdpNodes();
    const sorted = [...openTimes].sort((a, b) => a - b);
    metrics.coverageOverview_ms = sorted[Math.floor(sorted.length / 2)];
    const driftPct = before.nodes > 0 ? +(((after.nodes - before.nodes) / before.nodes) * 100).toFixed(1) : 0;
    metrics.coverageNodesDriftPct = driftPct;
    details.coverage = { open1, openTimes, before, after, driftPct };
  }

  // Evaluate against budgets
  const budgetTable = BUDGETS[MODE];
  const results = [];
  let failed = 0;
  for (const [k, val] of Object.entries(metrics)) {
    const limit = budgetTable[k];
    const pass = limit == null ? true : val <= limit;
    if (!pass) failed++;
    results.push({ metric: k, value: val, budget: limit ?? null, pass });
  }

  const report = { mode: MODE, cpu: CPU, viewport: `${W}x${H}`, url: BASE_URL, metrics, results, details, failed };
  if (OUT_PATH) writeFileSync(OUT_PATH, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (CHECK && failed > 0) {
    console.error(`\nPERF GATE FAILED (${MODE}): ${failed} metric(s) exceeded budget.`);
    process.exitCode = 1;
  }
} catch (err) {
  console.error('BENCH ERROR:', err);
  process.exitCode = 2;
} finally {
  chrome.kill('SIGKILL');
  process.exit(process.exitCode || 0);
}
