#!/usr/bin/env node
// Headless Chrome: BTC 1D stroke 三买 @ 2017-12-22/26 must not show 2021 weekly
// pivot text while replay is on; full-history hover may show it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const origin = process.env.DESKTOP_TEST_URL || 'http://127.0.0.1:8765/apps/chanlun-web';
const cdpPort = process.env.CDP_PORT || '9342';
const BUY_T = 1513900800;       // 2017-12-22 三买
const REPLAY_T = 1514246400;    // 2017-12-26 confirmation
const LEAK = '2021-04-12';

const prof = mkdtempSync(join(tmpdir(), 'chanlun-hover-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${cdpPort}`,
  `--user-data-dir=${prof}`,
  '--window-size=1400,900',
  'about:blank',
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitTabs(timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const tabs = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      const page = tabs.find(t => t.type === 'page');
      if (page) return page;
    } catch {}
    await sleep(200);
  }
  throw new Error('Chrome CDP did not come up on ' + cdpPort);
}

let ws;
try {
  const page = await waitTabs();
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP websocket failed'));
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.reject(m.error) : p.resolve(m.result);
    }
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async expression => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
    return r.result.value;
  };
  const until = async (expression, timeout = 25000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await ev(expression)) return;
      await sleep(150);
    }
    throw new Error('Timed out: ' + expression);
  };

  await call('Runtime.enable');
  await call('Page.enable');
  const url = `${origin}/index.html?sym=BTC&tf=1D&pivot=stroke&layers=buys,sells`;
  await call('Page.navigate', { url });
  await until("window.__INIT_OK === true && typeof enterReplay === 'function' && DATA?.levels?.['1D']");

  const payload = await ev(`(() => {
    const b = DATA.levels['1D'].buyPointsStrokeRaw.find(p => p.t === ${BUY_T});
    return b && { k:b.k, t:b.t, confirmedT:b.confirmedT, upper:b.upper, upperT:b.upperT, sub:b.sub, subT:b.subT };
  })()`);
  assert.ok(payload, 'fixture 三买 missing from payload');
  assert.match(payload.upper, new RegExp(LEAK));

  await ev(`enterReplay(${REPLAY_T}); setPivotMode('stroke'); layers.buys = true; layers.sells = true; refreshAll();`);
  await until(`inReplay() && replayT === ${REPLAY_T} && detailMap[${BUY_T}]`);

  const during = await ev(`(() => {
    const ents = detailMap[${BUY_T}] || [];
    const rows = ents.flatMap(e => e.rows.map(r => r.join('=')));
    const html = (typeof pointCardEl !== 'undefined' && pointCardEl) ? pointCardEl.innerHTML : '';
    return { titles: ents.map(e => e.title), rows, html, replayT, activeTF, pivotMode };
  })()`);
  const duringText = JSON.stringify(during);
  assert.equal(during.pivotMode, 'stroke', duringText);
  assert.ok(during.titles.some(t => t.includes('三买')), '三买 not in detailMap during replay: ' + duringText);
  assert.doesNotMatch(duringText, new RegExp(LEAK), 'replay hover leaked 2021 weekly pivot: ' + duringText);
  assert.ok(!during.rows.some(r => r.startsWith('上级别=') && r.includes(LEAK)), duringText);

  await ev('exitReplay(); refreshAll();');
  await until(`!inReplay() && detailMap[${BUY_T}]`);
  const after = await ev(`(() => {
    const ents = detailMap[${BUY_T}] || [];
    const rows = ents.flatMap(e => e.rows.map(r => r.join('=')));
    return { titles: ents.map(e => e.title), rows };
  })()`);
  assert.ok(after.rows.some(r => r.includes(LEAK)), 'full-history hover should still show 2021 weekly range: ' + JSON.stringify(after));
  console.log('PASS replay hover hides 2021 weekly pivot; full history still shows it');
} finally {
  try { ws?.close(); } catch {}
  chrome.kill('SIGKILL');
  await sleep(400);
  rmSync(prof, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}
