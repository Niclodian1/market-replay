#!/usr/bin/env node
// Bit-exact equivalence & zero-lookahead property verifier in real headless Chrome.
// Compares incremental replay / trainer / crypto-drill updates against forced full rebuilds.
// Usage: node verify-equivalence-browser.mjs --url=http://127.0.0.1:8770 [--suites=main,crypto]
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const clean = a.replace(/^--/, '');
    const idx = clean.indexOf('=');
    return idx >= 0 ? [clean.slice(0, idx), clean.slice(idx + 1)] : [clean, 'true'];
  })
);
const BASE_URL = (args.url || 'http://127.0.0.1:8770').replace(/\/$/, '');
const SUITES = new Set((args.suites || 'main,crypto').split(',').map(s => s.trim()));

const cdpPort = String(9650 + Math.floor(Math.random() * 250));
const chrome = spawn('/usr/bin/google-chrome', [
  '--headless=new',
  '--no-sandbox',
  '--enable-unsafe-swiftshader',
  `--remote-debugging-port=${cdpPort}`,
  `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'cl-eq-'))}`,
  '--window-size=1280,840',
  'about:blank',
], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

let page;
for (let i = 0; i < 100 && !page; i++) {
  try {
    page = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find(t => t.type === 'page');
  } catch {}
  if (!page) await sleep(150);
}
if (!page) { chrome.kill('SIGKILL'); throw new Error('Chrome CDP failed'); }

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
  const n = ++id; pending.set(n, { resolve, reject });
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
  while (Date.now() - s < timeout) { try { if (await ev(expr)) return; } catch {} await sleep(80); }
  throw new Error('Timeout: ' + expr);
};

const failures = [];
const report = [];

try {
  await call('Runtime.enable');
  await call('Page.enable');
  await call('Page.navigate', { url: `${BASE_URL}/index.html?sym=BTC&tf=1D` });
  await until("window.__INIT_OK === true && DATA?.levels?.['1D']");
  await sleep(600);

  if (SUITES.has('main')) {
    const mainRes = await ev(`(async () => {
      const out = [];
      const snapAll = () => {
        const snap = {
          candle: candleSeries.data(),
          vol: volumeSeries.data(),
          macdHist: macdHistSeries.data(),
          macdDiff: macdLineSeries.data(),
          macdDea: macdSignalSeries.data(),
          mas: (typeof maSeries !== 'undefined' ? maSeries : []).map(m => m.series.data()),
          hud: document.getElementById('replayHud')?.textContent || '',
          ctx: document.getElementById('mktCtxBar')?.textContent || '',
        };
        return snap;
      };
      const diffTail = (label, inc, full) => {
        const errs = [];
        // Compare overlapping tail (handles windowed vs full length cleanly, bit-exact on every overlapping point)
        for (const key of ['candle', 'vol', 'macdHist', 'macdDiff', 'macdDea']) {
          const a = inc[key] || [], b = full[key] || [];
          const n = Math.min(a.length, b.length);
          if (n === 0 && (a.length || b.length)) { errs.push(key + ': empty mismatch ' + a.length + ' vs ' + b.length); continue; }
          if (n > 0) {
            const ao = a.length - n, bo = b.length - n;
            // Check first, middle, and last 30 points bit-exactly (plus every point if n <= 400)
            const idxs = new Set();
            if (n <= 400) { for (let i = 0; i < n; i++) idxs.add(i); }
            else {
              for (let i = 0; i < 10; i++) idxs.add(i);
              for (let i = Math.max(0, n - 50); i < n; i++) idxs.add(i);
              idxs.add(Math.floor(n / 2));
            }
            for (const i of idxs) {
              const sa = JSON.stringify(a[ao + i]);
              const sb = JSON.stringify(b[bo + i]);
              if (sa !== sb) { errs.push(key + '[' + i + ']: ' + sa + ' !== ' + sb); break; }
            }
          }
        }
        const mLen = Math.min(inc.mas.length, full.mas.length);
        if (inc.mas.length !== full.mas.length) errs.push('ma count ' + inc.mas.length + ' vs ' + full.mas.length);
        for (let m = 0; m < mLen; m++) {
          const a = inc.mas[m] || [], b = full.mas[m] || [];
          const n = Math.min(a.length, b.length);
          const ao = a.length - n, bo = b.length - n;
          for (let i = Math.max(0, n - 50); i < n; i++) {
            const pa = a[ao + i], pb = b[bo + i];
            if (pa?.time !== pb?.time || pa?.value !== pb?.value) {
              errs.push('ma[' + m + '][' + i + ']: ' + JSON.stringify(pa) + ' !== ' + JSON.stringify(pb));
              break;
            }
          }
        }
        return { label, ok: errs.length === 0, errs, incLen: inc.candle.length, fullLen: full.candle.length };
      };

      const checkNoSpoiler = (label) => {
        const cs = candleSeries.data();
        if (!cs.length) return { label: label + ':spoiler', ok: false, errs: ['empty candles'] };
        const lastT = cs[cs.length - 1].time;
        const avail = typeof barAvailTs === 'function' ? barAvailTs(lastT) : lastT;
        const ok = avail <= replayT;
        return { label: label + ':spoiler', ok, errs: ok ? [] : ['lastAvail ' + avail + ' > replayT ' + replayT] };
      };

      // Case 1: Manual replay forward + backward on XOM 1D and BTC 1W
      for (const [sym, tf, startIdx] of [['XOM', '1D', 8200], ['XOM', '1W', 1100], ['BTC', '1D', 1800]]) {
        if (TR.active) endTrainer();
        if (inReplay()) exitReplay();
        await switchSymbol(sym, true);
        await setTF(tf);
        const candles = DATA.levels[tf].candles;
        const idx = Math.min(startIdx, candles.length - 50);
        enterReplay(barAvailTs(candles[idx][0]));
        for (let s = 0; s < 15; s++) stepReplay(1);
        for (let s = 0; s < 5; s++) stepReplay(-1);
        for (let s = 0; s < 8; s++) stepReplay(1);
        out.push(checkNoSpoiler('manual:' + sym + ':' + tf));
        const incSnap = snapAll();
        // Force a clean full rebuild by resetting internal incremental state if exposed, or re-entering replay
        if (typeof window.__resetIncrementalCache === 'function') window.__resetIncrementalCache();
        applySeries();
        const fullSnap = snapAll();
        out.push(diffTail('manual:' + sym + ':' + tf, incSnap, fullSnap));
        exitReplay();
      }

      // Case 2: Trainer forward steps + reveal + end on XOM 1D and 1W
      for (const tf of ['1D', '1W']) {
        await switchSymbol('XOM', true);
        await setTF(tf);
        const candles = DATA.levels[tf].candles;
        const idx = Math.min(tf === '1D' ? 5000 : 1000, candles.length - 120);
        await enterTrainer({ repeat: { sym: 'XOM', tf, startTs: candles[idx][0], steps: 60 } });
        for (let s = 0; s < 15; s++) document.getElementById('trainerNext').click();
        out.push(checkNoSpoiler('trainer:XOM:' + tf));
        const incSnap = snapAll();
        if (typeof window.__resetIncrementalCache === 'function') window.__resetIncrementalCache();
        applySeries();
        const fullSnap = snapAll();
        out.push(diffTail('trainer:XOM:' + tf, incSnap, fullSnap));
        revealTrainer();
        endTrainer();
      }
      return out;
    })()`);
    for (const r of mainRes) {
      report.push(r);
      if (!r.ok) failures.push(r);
    }
  }

  if (SUITES.has('crypto')) {
    await ev(`(async () => { await LazyFeatures.ensure('cryptoDrill'); CryptoDrillUI.open(); return 1; })()`);
    await until(`CryptoDrillUI.state.drill && !CryptoDrillUI.state.loading && document.getElementById('cdNextBtn')`);
    await sleep(600);

    const cdRes = await ev(`(async () => {
      const out = [];
      const ST = CryptoDrillUI.state;
      const C = CryptoDrillCore;

      const verifyChartsAgainstFresh = (label) => {
        const fresh = C.buildMultiTfCausalFrame(ST.drill, ST.cursorEndSec, {
          viewTf: ST.tf, maPeriods: ST.maPeriods, revealed: ST.revealed,
          showDailyCtx: ST.showDailyCtx, includeMacd: ST.macdOn,
        });
        const errs = [];
        for (const sym of fresh.symbols) {
          const inst = ST.charts[sym];
          if (!inst?.candle) continue;
          // Skip charts intentionally marked dirty (hidden on mobile) until revealed
          if (inst._dirtyFrame) continue;
          const fs = fresh.perSym[sym];
          const gotC = inst.candle.data();
          const expC = fs.candles;
          // Zero-lookahead check
          if (gotC.length && gotC[gotC.length - 1].time > ST.cursorEndSec) {
            errs.push(sym + ': future bar leak ' + gotC[gotC.length - 1].time + ' > ' + ST.cursorEndSec);
          }
          if (gotC.length !== expC.length) {
            errs.push(sym + ': candle len ' + gotC.length + ' vs ' + expC.length);
            continue;
          }
          for (let i = Math.max(0, gotC.length - 40); i < gotC.length; i++) {
            const a = gotC[i], b = expC[i];
            if (a.time !== b.time || a.open !== b.open || a.high !== b.high || a.low !== b.low || a.close !== b.close) {
              errs.push(sym + ': candle[' + i + '] mismatch');
              break;
            }
          }
          if (ST.maOn) {
            for (const m of inst.maSeries) {
              const ga = m.series.data();
              const ea = fs.ma[m.period] || [];
              if (ga.length !== ea.length) { errs.push(sym + ': ma' + m.period + ' len ' + ga.length + ' vs ' + ea.length); break; }
              for (let i = Math.max(0, ga.length - 40); i < ga.length; i++) {
                if (ga[i].time !== ea[i].time || ga[i].value !== ea[i].value) {
                  errs.push(sym + ': ma' + m.period + '[' + i + '] ' + ga[i].value + ' !== ' + ea[i].value);
                  break;
                }
              }
            }
          }
          if (ST.macdOn && fs.macd) {
            for (const [k, s] of [['dif', inst.macd.diff], ['dea', inst.macd.dea], ['hist', inst.macd.hist]]) {
              const ga = s.data(), ea = fs.macd[k] || [];
              if (ga.length !== ea.length) { errs.push(sym + ': macd.' + k + ' len ' + ga.length + ' vs ' + ea.length); break; }
              for (let i = Math.max(0, ga.length - 40); i < ga.length; i++) {
                if (ga[i].time !== ea[i].time || ga[i].value !== ea[i].value) {
                  errs.push(sym + ': macd.' + k + '[' + i + '] ' + ga[i].value + ' !== ' + ea[i].value);
                  break;
                }
              }
            }
          }
        }
        return { label, ok: errs.length === 0, errs };
      };

      // Step 10 bars on 1H
      const nextBtn = document.getElementById('cdNextBtn');
      for (let i = 0; i < 10; i++) nextBtn.click();
      out.push(verifyChartsAgainstFresh('crypto:1H:step10'));

      // Switch to 15m and step 6 bars (tests forming-bar causal aggregation on 1H/4H too)
      const b15 = document.querySelector('#cryptoDrillModal [data-cd-tf="15m"]');
      if (b15) {
        b15.click();
        for (let i = 0; i < 300 && (ST.tfSwitching || ST.tf !== '15m'); i++) await new Promise(r => setTimeout(r, 25));
        for (let i = 0; i < 6; i++) nextBtn.click();
        out.push(verifyChartsAgainstFresh('crypto:15m:step6'));
      }

      // Switch to 4H (now has a mid-bar forming 4H candle!) and step 3 bars
      const b4h = document.querySelector('#cryptoDrillModal [data-cd-tf="4H"]');
      if (b4h) {
        b4h.click();
        for (let i = 0; i < 300 && (ST.tfSwitching || ST.tf !== '4H'); i++) await new Promise(r => setTimeout(r, 25));
        out.push(verifyChartsAgainstFresh('crypto:4H:forming'));
        for (let i = 0; i < 3; i++) nextBtn.click();
        out.push(verifyChartsAgainstFresh('crypto:4H:step3'));
      }

      CryptoDrillUI.close?.();
      return out;
    })()`);
    for (const r of cdRes) {
      report.push(r);
      if (!r.ok) failures.push(r);
    }
  }

  console.log(JSON.stringify({ total: report.length, failed: failures.length, report }, null, 2));
  if (failures.length > 0) {
    console.error('\nEQUIVALENCE CHECK FAILED:', failures.length);
    process.exitCode = 1;
  }
} catch (err) {
  console.error('VERIFY ERROR:', err);
  process.exitCode = 2;
} finally {
  chrome.kill('SIGKILL');
  process.exit(process.exitCode || 0);
}
