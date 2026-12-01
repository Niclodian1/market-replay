#!/usr/bin/env node
// Headless Chrome: 指标菜单可开结构V3/三段背离；练习盲测中箱体可用且 HUD 不泄题。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const origin = process.env.DESKTOP_TEST_URL || 'http://127.0.0.1:8765/apps/chanlun-web';
const cdpPort = process.env.CDP_PORT || '9344';

const prof = mkdtempSync(join(tmpdir(), 'chanlun-ind-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${cdpPort}`,
  `--user-data-dir=${prof}`,
  '--window-size=1440,1000',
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
  const errors = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.reject(m.error) : p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    }
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async expression => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
    return r.result.value;
  };
  const until = async (expression, timeout = 30000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await ev(expression)) return;
      await sleep(150);
    }
    throw new Error('Timed out: ' + expression);
  };

  await call('Runtime.enable');
  await call('Page.enable');
  await call('Network.enable');
  await call('Network.setCacheDisabled', { cacheDisabled: true });
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url: `${origin}/index.html?sym=BTC&tf=1D` });
  await until('window.__INIT_OK===true && typeof ma20StructureRefresh==="function" && typeof macd3segEnable==="function" && typeof ShelfDetector!=="undefined"');
  assert.deepEqual(errors, [], 'init exceptions: ' + errors.join('\n'));

  assert.equal(await ev('!!document.getElementById("indicatorPop")'), true, '指标 pop');
  assert.equal(await ev('!!document.getElementById("ma20StructureToggle")'), true, '结构V3');
  assert.equal(await ev('!!document.getElementById("macd3segToggle")'), true, '三段背离');
  assert.equal(await ev('!!document.getElementById("cover67IndicatorToggle")'), true, 'MA突破');

  await ev('document.getElementById("indicatorPopBtn").click()');
  assert.equal(await ev('!document.querySelector("#indicatorPop [data-pop-panel]").hidden'), true, '指标菜单可打开');

  await ev('document.getElementById("ma20StructureToggle").click()');
  assert.equal(await ev('MA20_V3.on'), true, '结构V3 可开启');
  assert.ok(await ev('ma20StructureMarkers(activeView).length>0'), '结构V3 有标记');

  await ev('macd3segEnable(true)');
  assert.equal(await ev('MACD3SEG.on'), true, '三段背离 可开启');
  assert.ok(await ev('macd3segMarkers(activeView).length>0'), '三段背离 有标记');

  await ev('ShelfDetector.setOn(true)');
  const liveShelf = await ev(`(() => {
    const btn = document.querySelector('#overlayToggle button[data-ov="shelf"]');
    return { hidden: !!btn.hidden, pressed: btn.getAttribute('aria-pressed'), items: ShelfDetector.state().items.length };
  })()`);
  assert.equal(liveShelf.hidden, false, '实盘箱体按钮可见');
  assert.equal(liveShelf.pressed, 'true');
  assert.ok(liveShelf.items > 0, '实盘检出箱体');

  const startTs = await ev('DATA.levels["1D"].candles[250][0]');
  await ev(`enterTrainer({ repeat: { sym: "BTC", tf: "1D", startTs: ${startTs}, steps: 40 } })`);
  await until('TR.active===true && trLocked()===true && document.body.classList.contains("trainer-blind")', 25000);

  const practice = await ev(`(() => {
    const btn = document.querySelector('#overlayToggle button[data-ov="shelf"]');
    const hud = document.getElementById("shelfHud");
    const ind = document.getElementById("indicatorPop");
    const cs = getComputedStyle(btn);
    const hudCs = hud ? getComputedStyle(hud) : null;
    const indCs = ind ? getComputedStyle(ind) : null;
    const text = hud && !hud.hidden ? hud.innerText : "";
    return {
      locked: trLocked(),
      v3: MA20_V3.on,
      m3s: MACD3SEG.on,
      cover: COVER67_INDICATOR.on,
      shelfOn: ShelfDetector.isOn(),
      btnHidden: !!btn.hidden,
      btnDisplay: cs.display,
      hudHidden: !hud || !!hud.hidden,
      hudDisplay: hudCs ? hudCs.display : "none",
      hudBlind: hud?.dataset.blind || "",
      hudText: text,
      hasBTC: /BTC/i.test(text),
      hasISO: /20\\d{2}-\\d{2}-\\d{2}/.test(text),
      hasExport: text.includes("导出 JSON") || text.includes("清本品种"),
      indDisplay: indCs ? indCs.display : "none",
      boxCount: ShelfDetector.state().items.length,
    };
  })()`);

  assert.equal(practice.locked, true);
  assert.equal(practice.v3, false, '盲测关闭结构V3');
  assert.equal(practice.m3s, false, '盲测关闭三段背离');
  assert.equal(practice.cover, false, '盲测关闭 MA突破');
  assert.equal(practice.shelfOn, true, '盲测保持箱体');
  assert.equal(practice.btnHidden, false, '练习中箱体按钮未 hidden');
  assert.notEqual(practice.btnDisplay, 'none', '练习中箱体按钮未 display:none');
  assert.equal(practice.hudHidden, false, '练习中箱体 HUD 可见');
  assert.notEqual(practice.hudDisplay, 'none');
  assert.equal(practice.hudBlind, '1');
  assert.ok(practice.hudText.includes('练习'), 'HUD 标题走练习脱敏');
  assert.equal(practice.hasBTC, false, 'HUD 不含品种代码');
  assert.equal(practice.hasISO, false, 'HUD 不含绝对日期');
  assert.equal(practice.hasExport, false, 'HUD 不含导出/清本品种');
  assert.equal(practice.indDisplay, 'none', '练习中收起指标菜单');
  assert.ok(practice.boxCount >= 0, '练习窗口可扫描箱体');

  await ev('endTrainer()');
  await until('TR.active===false', 10000);
  assert.equal(await ev('MA20_V3.on'), true, '退出练习后恢复结构V3');
  assert.equal(await ev('MACD3SEG.on'), true, '退出练习后恢复三段背离');

  assert.deepEqual(errors, [], 'page exceptions: ' + errors.join('\n'));
  console.log('PASS practice-shelf-indicators: 指标菜单 + 练习箱体脱敏');
} finally {
  try { ws?.close(); } catch {}
  chrome.kill('SIGKILL');
  await sleep(400);
  rmSync(prof, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}
