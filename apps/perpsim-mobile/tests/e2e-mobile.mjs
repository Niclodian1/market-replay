// apps/perpsim-mobile/tests/e2e-mobile.mjs
// 零依赖 Headless Chrome CDP 全流程交互、动效、手势与帧率性能测试
// 覆盖 390x844 / 320x568 / 844x390 / 1280x800，深浅双主题与 prefers-reduced-motion
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
function resolveChromeBin() {
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
}
const CHROME_BIN = resolveChromeBin();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function startStaticServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const full = path.resolve(APP_DIR, rel);
      if (!full.startsWith(APP_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(full);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function launchChrome() {
  return new Promise((resolve, reject) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perpsim-e2e-'));
    const proc = spawn(CHROME_BIN, [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-background-networking',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Chrome startup timeout: ' + stderr)), 15000);
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, browserWsUrl: m[1], userDataDir });
      }
    });
    proc.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}): ${stderr}`));
    });
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      } else if (msg.method) {
        const list = this.listeners.get(msg.method) || [];
        for (const fn of list) fn(msg.params);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method, fn) {
    const list = this.listeners.get(method) || [];
    list.push(fn);
    this.listeners.set(method, list);
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error(`JS exception: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description || ''}`);
    }
    return r.result?.value;
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

function makeHlCandles(baseClose = 100000, count = 150, intervalMs = 3600_000, nowMs = Date.now()) {
  const start = Math.floor((nowMs - count * intervalMs) / intervalMs) * intervalMs;
  return Array.from({ length: count }, (_, i) => {
    const c = baseClose - (count - 1 - i) * 120;
    return {
      t: start + i * intervalMs,
      T: start + (i + 1) * intervalMs - 1,
      s: 'BTC',
      i: intervalMs === 60_000 ? '1m' : '1h',
      o: String(c - 20),
      h: String(c + 40),
      l: String(c - 40),
      c: String(c),
      v: String(120 + i),
      n: 100,
    };
  });
}

async function run() {
  const { server, baseUrl } = await startStaticServer();
  const { proc, browserWsUrl, userDataDir } = await launchChrome();
  const port = new URL(browserWsUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pageTarget = targets.find(t => t.type === 'page');
  assert.ok(pageTarget, 'missing Chrome page target');

  const cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;

  const consoleErrors = [];
  const pageErrors = [];
  let offlineReconcileMode = false;
  let holdFundingResolve = null;
  let holdFundingActive = false;
  let holdOkxTickers = false;
  let releaseOkxTickers = null;
  let failOkxInstruments = false;

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      window.WebSocket = class MockWS {
        constructor(url) {
          this.url = url;
          this.readyState = 1;
          setTimeout(() => {
            if (this.onopen) this.onopen({});
            if (this.onmessage) {
              const ack = url.includes('okx')
                ? JSON.stringify({ event: 'subscribe', arg: { channel: 'tickers' } })
                : JSON.stringify({ channel: 'subscriptionResponse', data: {} });
              this.onmessage({ data: ack });
            }
          }, 15);
        }
        send() {}
        close() { this.readyState = 3; }
      };
      window.WebSocket.OPEN = 1;
    `,
  });
  await cdp.send('Fetch.enable', {
    patterns: [
      { urlPattern: 'https://api.hyperliquid.xyz/*' },
      { urlPattern: 'https://www.okx.com/*' },
      { urlPattern: 'https://www.okx.ac/*' },
      { urlPattern: 'https://www.okx.cab/*' },
      { urlPattern: 'https://www.binance.com/*' },
      { urlPattern: 'https://www.binance.info/*' },
      { urlPattern: 'https://fapi.binance.com/*' },
    ],
  });

  cdp.on('Runtime.consoleAPICalled', p => {
    if (p.type === 'error') consoleErrors.push(p.args.map(a => a.value || a.description).join(' '));
  });
  cdp.on('Runtime.exceptionThrown', p => {
    pageErrors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
  });

  cdp.on('Fetch.requestPaused', async p => {
    const url = p.request.url;
    if (p.request.method === 'OPTIONS') {
      await cdp.send('Fetch.fulfillRequest', {
        requestId: p.requestId,
        responseCode: 204,
        responseHeaders: [
          { name: 'Access-Control-Allow-Origin', value: '*' },
          { name: 'Access-Control-Allow-Methods', value: 'GET, POST, OPTIONS' },
          { name: 'Access-Control-Allow-Headers', value: 'Content-Type' },
        ],
      });
      return;
    }
    const respondJson = async (status, obj) => {
      const body = Buffer.from(JSON.stringify(obj)).toString('base64');
      await cdp.send('Fetch.fulfillRequest', {
        requestId: p.requestId,
        responseCode: status,
        responseHeaders: [
          { name: 'Content-Type', value: 'application/json' },
          { name: 'Access-Control-Allow-Origin', value: '*' },
        ],
        body,
      });
    };

    try {
      if (url.startsWith('https://api.hyperliquid.xyz/info')) {
        const payload = JSON.parse(p.request.postData || '{}');
        if (payload.type === 'metaAndAssetCtxs') {
          if (payload.dex === 'xyz') {
            await respondJson(200, [
              { universe: [{ name: 'xyz:NVDA', maxLeverage: 10 }, { name: 'xyz:GOLD', maxLeverage: 25 }] },
              [
                { markPx: '151.5', midPx: '151.5', prevDayPx: '150.0', funding: '0.00001', dayNtlVlm: '130000000' },
                { markPx: '3665', midPx: '3665', prevDayPx: '3650', funding: '0.00001', dayNtlVlm: '65000000' },
              ],
            ]);
            return;
          }
          await respondJson(200, [
            { universe: [{ name: 'BTC', maxLeverage: 50 }, { name: 'ETH', maxLeverage: 50 }, { name: 'HYPE', maxLeverage: 10 }] },
            [
              { markPx: '100000', midPx: '100000', prevDayPx: '98000', funding: '0.00002', dayNtlVlm: '2100000000' },
              { markPx: '3200', midPx: '3200', prevDayPx: '3100', funding: '0.00001', dayNtlVlm: '950000000' },
              { markPx: '25.5', midPx: '25.5', prevDayPx: '24.0', funding: '0.00004', dayNtlVlm: '320000000' },
            ],
          ]);
          return;
        }
        if (payload.type === 'candleSnapshot') {
          if (payload.req?.interval === '1m' && offlineReconcileMode) {
            const startMs = Math.floor((Date.now() - 240_000) / 60_000) * 60_000;
            await respondJson(200, [
              { t: startMs, o: '103000', h: '103500', l: '102800', c: '103100', v: '12' },
              { t: startMs + 60_000, o: '101000', h: '101200', l: '99800', c: '99900', v: '20' },
            ]);
            return;
          }
          await respondJson(200, makeHlCandles(100000, 150, 3600_000));
          return;
        }
        if (payload.type === 'fundingHistory') {
          if (holdFundingActive) {
            await new Promise(res => { holdFundingResolve = res; });
            holdFundingActive = false;
            await respondJson(200, []);
            return;
          }
          if (offlineReconcileMode) {
            const startMs = Math.floor((Date.now() - 240_000) / 60_000) * 60_000;
            await respondJson(200, [{ coin: 'BTC', fundingRate: '0.0001', time: startMs }]);
            return;
          }
          await respondJson(200, []);
          return;
        }
      }
      if (url.startsWith('https://www.okx.com/') || url.startsWith('https://www.okx.ac/') || url.startsWith('https://www.okx.cab/')) {
        if (url.includes('/public/instruments')) {
          if (failOkxInstruments) {
            await respondJson(503, { code: '50001', msg: 'busy' });
            return;
          }
          await respondJson(200, {
            code: '0',
            data: [
              { instId: 'BTC-USDT-SWAP', instCategory: '1', lever: '100', state: 'live' },
              { instId: 'NVDA-USDT-SWAP', instCategory: '3', lever: '50', state: 'live' },
            ],
          });
          return;
        }
        if (url.includes('/market/tickers')) {
          if (holdOkxTickers) {
            await new Promise(r => { releaseOkxTickers = r; });
          }
          // 返回 2 个加密 + 25 只知名美股，验证默认只渲染成交额前 20 且下滑动态追加 +20
          const stockCoins = [
            'NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'META', 'GOOGL', 'QQQ', 'SPY', 'SOXL',
            'AMD', 'MSTR', 'COIN', 'PLTR', 'MU', 'INTC', 'AVGO', 'NFLX', 'BABA', 'ORCL',
            'CRM', 'COST', 'UBER', 'ARM', 'SNOW',
          ];
          const okxRows = [
            { instId: 'BTC-USDT-SWAP', last: '100050', open24h: '98500', volCcy24h: '12000' },
            { instId: 'ETH-USDT-SWAP', last: '3250', open24h: '3200', volCcy24h: '80000' },
            ...stockCoins.map((c, idx) => ({
              instId: `${c}-USDT-SWAP`,
              last: String(100 + idx),
              open24h: String(99 + idx),
              volCcy24h: String((stockCoins.length - idx) * 50000),
            })),
          ];
          await respondJson(200, { code: '0', data: okxRows });
          return;
        }
        await respondJson(200, { code: '0', data: [] });
        return;
      }
      if (url.startsWith('https://www.binance.com/') || url.startsWith('https://www.binance.info/') || url.startsWith('https://fapi.binance.com/')) {
        await respondJson(451, { msg: 'Service unavailable from a restricted location' });
        return;
      }
      await cdp.send('Fetch.continueRequest', { requestId: p.requestId });
    } catch {
      try { await cdp.send('Fetch.continueRequest', { requestId: p.requestId }); } catch {}
    }
  });

  const setViewport = async (w, h, mobile = true) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile,
    });
  };
  const wait = ms => new Promise(r => setTimeout(r, ms));

  try {
    console.log('Running Headless Chrome UX, Motion & Frame-Rate E2E...');
    await setViewport(390, 844, true);
    await cdp.send('Page.navigate', { url: baseUrl });
    await wait(900);

    // 1) 首屏检查：实时报价、WS 指示灯、空仓时隐藏保本列且按钮不拉伸变形(V-1)、人话均线偏离、无 bps 黑话
    const initial = await cdp.eval(`({
      px: document.getElementById('tradeLastPx').textContent,
      ws: document.getElementById('wsDot').dataset.state,
      hasPos: document.getElementById('tradeDock').dataset.hasPos,
      dockH: document.getElementById('btnOpenLong').getBoundingClientRect().height,
      bias: document.getElementById('tradeBiasPill').textContent,
      bodyText: document.getElementById('tab-trade').textContent,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1
    })`);
    assert.ok(initial.px.includes('100,000'), `expected initial BTC price 100,000, got ${initial.px}`);
    assert.equal(initial.ws, 'open');
    assert.equal(initial.hasPos, 'false', 'dock BE slot should collapse when flat');
    assert.ok(initial.dockH <= 56, `[V-1] flat dock buttons must stay ~46px tall, got ${initial.dockH}px`);
    assert.ok(initial.bias.includes('偏离均线'), `expected human bias copy, got ${initial.bias}`);
    assert.ok(!initial.bodyText.includes('bps'), 'should not expose bps jargon on trade header');
    assert.equal(initial.overflow, false);

    // 1b) 图表光标移动至最新价上方/下方 -> 右侧价格栏显示精准百分比徽标（并随离场隐藏）
    const chartBox = await cdp.eval(`(() => { const r = document.getElementById('chartMain').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: chartBox.x + 120, y: chartBox.y + 35 });
    await wait(120);
    const axisUp = await cdp.eval(`(() => { const el = document.querySelector('#chartMain .chart-axis-pct'); return { show: el?.dataset.show, dir: el?.dataset.dir, text: el?.textContent }; })()`);
    assert.equal(axisUp.show, 'true', 'right-axis crosshair percentage badge must appear on chart hover');
    assert.match(axisUp.text, /^[+-]?\d+\.\d+%$/, `expected formatted percent on right price axis, got ${axisUp.text}`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: chartBox.x + 120, y: chartBox.y + chartBox.h - 40 });
    await wait(120);
    const axisDn = await cdp.eval(`(() => { const el = document.querySelector('#chartMain .chart-axis-pct'); return { show: el?.dataset.show, dir: el?.dataset.dir, text: el?.textContent }; })()`);
    assert.equal(axisDn.show, 'true');
    assert.equal(axisDn.dir, 'down', `cursor below latest price should show negative delta, got ${JSON.stringify(axisDn)}`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await wait(120);
    assert.equal(await cdp.eval(`document.querySelector('#chartMain .chart-axis-pct')?.dataset.show`), 'false', 'axis pct badge must hide when cursor leaves chart');

    // 1c) 单主图实例（成交量叠加）+ MACD 按需懒创建/销毁（关闭时零 Canvas 显存）
    const chartCanvasDefault = await cdp.eval(`({
      main: document.querySelectorAll('#chartMain canvas').length,
      vol: document.querySelectorAll('#chartVol canvas').length,
      macd: document.querySelectorAll('#chartMacd canvas').length,
    })`);
    assert.ok(chartCanvasDefault.main > 0, 'main chart must render canvases');
    assert.equal(chartCanvasDefault.vol, 0, 'volume must render inside main chart without separate volChart canvases');
    assert.equal(chartCanvasDefault.macd, 0, 'MACD must NOT allocate canvases while toggled off');
    await cdp.eval(`document.querySelector('.ov-btn[data-ov="macd"]').click()`);
    await wait(120);
    assert.ok(await cdp.eval(`document.querySelectorAll('#chartMacd canvas').length`) > 0, 'toggling MACD on must lazy-create macdChart');
    await cdp.eval(`document.querySelector('.ov-btn[data-ov="macd"]').click()`);
    await wait(120);
    assert.equal(await cdp.eval(`document.querySelectorAll('#chartMacd canvas').length`), 0, 'toggling MACD off must destroy macdChart and release canvases');

    // 2) 行情 Tab：OKX 加载骨架屏不被「没有匹配的永续合约」覆写 + instruments 失败仍靠内置兜底识别美股 + Binance 451 一键切到 Hyperliquid
    await cdp.eval(`document.querySelector('[data-tab="markets"]').click()`);
    await wait(300);

    holdOkxTickers = true;
    failOkxInstruments = true;
    await cdp.eval(`document.querySelector('#marketExSeg [data-ex="okx"]').click()`);
    await wait(120);
    const okxLoadingState = await cdp.eval(`({
      hasSkel: document.querySelectorAll('#marketList .skeleton-row').length > 0,
      text: document.getElementById('marketList').textContent,
    })`);
    assert.equal(okxLoadingState.hasSkel, true, 'switching to OKX while loading must keep loading skeleton visible');
    assert.ok(!okxLoadingState.text.includes('没有匹配的永续合约'), 'must NOT flash empty state while markets are loading');
    holdOkxTickers = false;
    if (releaseOkxTickers) { releaseOkxTickers(); releaseOkxTickers = null; }
    await wait(300);
    // 验证动态分页：默认只渲染成交额前 20 条（总共 27 条）
    const okxPage1 = await cdp.eval(`({
      rows: document.querySelectorAll('#marketList .market-row').length,
      foot: document.getElementById('marketLoadSentinel')?.textContent.trim(),
    })`);
    assert.equal(okxPage1.rows, 20, `market list must render top 20 initially, got ${okxPage1.rows}`);
    assert.ok(okxPage1.foot.includes('20 / 27'), `expected pagination footer 20 / 27, got ${okxPage1.foot}`);

    // 滚动触底自动加载剩余 7 条（且前 20 条 DOM 不销毁不跳屏）
    const okxScrollMore = await cdp.eval(`(async () => {
      const box = document.getElementById('marketList');
      const firstRowRef = box.querySelector('.market-row');
      box.scrollTop = box.scrollHeight;
      box.dispatchEvent(new Event('scroll'));
      await new Promise(r => setTimeout(r, 120));
      return {
        rows: box.querySelectorAll('.market-row').length,
        sameFirstRow: box.querySelector('.market-row') === firstRowRef,
        foot: document.getElementById('marketLoadSentinel')?.textContent.trim(),
      };
    })()`);
    assert.equal(okxScrollMore.rows, 27, `scrolling down must load remaining rows to 27, got ${okxScrollMore.rows}`);
    assert.equal(okxScrollMore.sameFirstRow, true, 'appending +20 must NOT destroy existing rows');
    assert.ok(okxScrollMore.foot.includes('全部 27'), `expected done footer, got ${okxScrollMore.foot}`);

    // 切「美股」分类：重置回成交额前 20（共 25 只），再点按钮加载剩余 5 只
    await cdp.eval(`document.querySelector('#marketCatChips [data-cat="stock"]').click()`);
    await wait(100);
    const okxFallbackStock = await cdp.eval(`({
      chip: document.querySelector('#marketCatChips [data-cat="stock"]').textContent,
      rows: document.querySelectorAll('#marketList .market-row').length,
      sym: document.querySelector('#marketList .market-row')?.dataset.pickSym,
    })`);
    assert.equal(okxFallbackStock.sym, 'NVDA-USDT-SWAP', 'OKX US stock must still load even if /instruments fails');
    assert.equal(okxFallbackStock.rows, 20, 'switching to 美股 must reset dynamic pagination to top 20');
    assert.ok(okxFallbackStock.chip.includes('美股 25'), `expected 美股 25 chip, got ${okxFallbackStock.chip}`);
    await cdp.eval(`document.querySelector('[data-load-more-markets]')?.click()`);
    await wait(60);
    assert.equal(await cdp.eval(`document.querySelectorAll('#marketList .market-row').length`), 25, 'clicking load more must append remaining 5 stocks');
    failOkxInstruments = false;
    await cdp.eval(`document.querySelector('#marketCatChips [data-cat="all"]').click()`);
    await wait(80);

    await cdp.eval(`document.querySelector('#marketExSeg [data-ex="binance"]').click()`);
    await wait(300);
    const bnAlert = await cdp.eval(`document.getElementById('marketAlert').textContent`);
    assert.ok(bnAlert.includes('451') && bnAlert.includes('切到 Hyperliquid'), `unexpected 451 alert: ${bnAlert}`);
    await cdp.eval(`document.querySelector('#marketAlert [data-switch-ex="hyperliquid"]').click()`);
    await wait(250);
    assert.equal(await cdp.eval(`document.querySelectorAll('#marketList .market-row').length`), 5, 'HL catalog should include 3 crypto + 2 HIP-3 (NVDA stock + GOLD commodity)');

    // 验证美股分类筛选 + 中文搜「英伟达」精确命中 xyz:NVDA
    await cdp.eval(`document.querySelector('#marketCatChips [data-cat="stock"]').click()`);
    await wait(100);
    assert.equal(await cdp.eval(`document.querySelectorAll('#marketList .market-row').length`), 1);
    assert.equal(await cdp.eval(`document.querySelector('#marketList .market-row').dataset.pickSym`), 'xyz:NVDA');
    await cdp.eval(`document.querySelector('#marketCatChips [data-cat="all"]').click()`);
    await wait(80);
    await cdp.eval(`(() => { const s = document.getElementById('marketSearch'); s.value = '英伟达'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await wait(80);
    assert.equal(await cdp.eval(`document.querySelector('#marketList .market-row')?.dataset.pickSym`), 'xyz:NVDA');
    await cdp.eval(`document.getElementById('btnClearSearch').click()`);
    await wait(80);

    await cdp.eval(`document.querySelector('[data-pick-sym="BTC"]').click()`);
    await wait(450);

    // 3) 非遮挡底部停靠开单条 (#quickOrderDock)：主图零遮挡 + 自动收起副图 + 三线止损直点直拖 + 更多抽屉 + 强平预警稳定引用(P2-3/P2-4) + badInput(P1-7) + R止盈切模式清空(P2-5) + 方向镜像 + 开多
    await cdp.eval(`document.getElementById('btnOpenLong').click()`);
    await wait(280);
    const dockCheck = await cdp.eval(`(() => {
      const dock = document.getElementById('quickOrderDock');
      const chart = document.getElementById('chartWrap');
      const cr = chart.getBoundingClientRect();
      const dr = dock.getBoundingClientRect();
      const ctrl = window.PerpSimApp.getChartController();
      return {
        open: dock.dataset.open,
        appInert: document.getElementById('app').hasAttribute('inert'),
        chartH: Math.round(cr.height),
        noOverlap: cr.bottom <= dr.top + 2,
        subPaused: !!ctrl._subPanePaused,
        draggable: !!ctrl.draftStopState?.draggable,
        tierCount: document.querySelectorAll('#ordStopTiers [data-stop-tier]').length,
        allEnabled: [...document.querySelectorAll('#ordStopTiers [data-stop-tier]')].every(b => !b.disabled),
        chartKeys: ctrl.draftStopLines.map(l => l.key),
      };
    })()`);
    assert.equal(dockCheck.open, 'true', '#quickOrderDock must open on btnOpenLong click');
    assert.equal(dockCheck.appInert, false, 'non-blocking quickOrderDock must NOT set #app inert');
    assert.ok(dockCheck.chartH >= 180, `chart must remain >= 180px tall while quickOrderDock is open, got ${dockCheck.chartH}`);
    assert.equal(dockCheck.noOverlap, true, 'quickOrderDock must not overlap #chartWrap');
    assert.equal(dockCheck.subPaused, true, 'sub-panes (VOL/MACD) must pause while quickOrderDock is open');
    assert.equal(dockCheck.draggable, true, 'draft stop line must be immediately draggable on chart when quickOrderDock opens');
    assert.equal(dockCheck.tierCount, 3, 'quickOrderDock must render 3-tier stop buttons');
    assert.equal(dockCheck.allEnabled, true, 'all 3 stop tiers must be enabled on 150-bar chart');
    assert.ok(dockCheck.chartKeys.includes('bar') && dockCheck.chartKeys.includes('swing') && dockCheck.chartKeys.includes('atr'), 'chart must draw 3-tier stop lines while quickOrderDock is open');

    // 直接切换「波段」止损档位（零弹窗遮挡）
    await cdp.eval(`document.querySelector('#ordStopTiers [data-stop-tier="swing"]').click()`);
    await wait(120);
    assert.equal(await cdp.eval(`document.querySelector('#ordStopTiers [data-stop-tier="swing"]').classList.contains('active')`), true);

    // 展开「更多 ▾」抽屉验证高级参数 + MA120 摘要 + 强平保护与输入校验
    await cdp.eval(`document.getElementById('btnQoMore').click()`);
    await wait(160);
    assert.equal(await cdp.eval(`document.getElementById('quickOrderDock').dataset.more`), 'true');

    // 验证 MA120 自动识别摘要展示在折叠标题中
    const tagSummary = await cdp.eval(`document.getElementById('ordTagsSummary').textContent`);
    assert.ok(tagSummary.includes('MA120向上'), `expected MA120 summary, got: ${tagSummary}`);

    // 拉高杠杆至 50x + 5% 止损 -> 触发强平早于止损，下单按钮禁用并给出「一键降至 Xx」；跳价期间按钮节点绝不销毁(P2-3)
    await cdp.eval(`(() => {
      const lev = document.getElementById('ordLevInput');
      lev.value = '50'; lev.dispatchEvent(new Event('input', { bubbles: true }));
      const st = document.getElementById('ordStopInput');
      st.value = '95000'; st.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait(120);
    const liqGuard = await cdp.eval(`(async () => {
      const btnRef = document.getElementById('btnQoSafeLev');
      window.PerpSimApp.injectTickForTest('hyperliquid', 'ETH', { lastPx: 3250, markPx: 3250, ts: Date.now() });
      window.PerpSimApp.injectTickForTest('hyperliquid', 'BTC', { lastPx: 100010, markPx: 100010, ts: Date.now() + 10 });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      window.PerpSimApp.injectTickForTest('hyperliquid', 'BTC', { lastPx: 100000, markPx: 100000, ts: Date.now() + 20 });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return {
        disabled: document.getElementById('btnConfirmOrder').disabled,
        hasFixBtn: !!btnRef && !btnRef.classList.contains('hidden'),
        sameRef: document.getElementById('btnQoSafeLev') === btnRef,
      };
    })()`);
    assert.deepEqual(liqGuard, { disabled: true, hasFixBtn: true, sameRef: true }, '[P2-3] must block order, offer 1-tap safe leverage, and keep button node attached across ticks');

    // 点「一键降至 Xx」自动恢复安全杠杆并解锁提交按钮
    await cdp.eval(`document.getElementById('btnQoSafeLev').click()`);
    await wait(120);
    assert.equal(await cdp.eval(`document.getElementById('btnConfirmOrder').disabled`), false);

    // [P2-4] 空单 1x 止损设为 250000（即使 1x 也强平早于止损）-> 不给无效降杠杆，而提供一键收窄止损并真正解锁
    await cdp.eval(`(() => {
      document.getElementById('ordSideShort').click();
      const lev = document.getElementById('ordLevInput');
      lev.value = '1'; lev.dispatchEvent(new Event('input', { bubbles: true }));
      const st = document.getElementById('ordStopInput');
      st.value = '250000'; st.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait(100);
    const extremeLiq = await cdp.eval(`({
      levBtnHidden: document.getElementById('btnQoSafeLev').classList.contains('hidden'),
      stopBtnShown: !document.getElementById('btnQoSafeStop').classList.contains('hidden'),
      disabled: document.getElementById('btnConfirmOrder').disabled
    })`);
    assert.deepEqual(extremeLiq, { levBtnHidden: true, stopBtnShown: true, disabled: true }, '[P2-4] 1x liq-before-stop must offer safe-stop fix instead of fake 1x leverage');
    await cdp.eval(`document.getElementById('btnQoSafeStop').click()`);
    await wait(100);
    assert.equal(await cdp.eval(`document.getElementById('btnConfirmOrder').disabled`), false, '[P2-4] applying safe stop must unlock order');
    await cdp.eval(`document.getElementById('ordSideLong').click()`);
    await wait(80);

    // [P2-5] 风险模式选 2R 止盈 -> 切换到保证金模式（止损留空）-> 止盈必须自动清空回「暂不设」而非保留陈旧止盈
    await cdp.eval(`(() => {
      document.querySelector('#ordLevChips [data-lev="5"]').click();
      const st = document.getElementById('ordStopInput');
      st.value = '98000'; st.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#ordTpRRChips [data-rr="2"]').click();
    })()`);
    await wait(80);
    assert.ok(Number(await cdp.eval(`document.getElementById('ordTpInput').value`)) > 100000);
    await cdp.eval(`document.getElementById('ordModeMargin').click()`);
    await wait(80);
    assert.equal(await cdp.eval(`document.getElementById('ordTpInput').value`), '', '[P2-5] switching to margin mode with empty stop must clear stale R-preset TP');
    assert.equal(await cdp.eval(`document.querySelector('#ordTpRRChips [data-rr="none"]').classList.contains('active')`), true);
    await cdp.eval(`document.getElementById('ordModeRisk').click()`);
    await wait(80);

    // [P1-7] 自定义止盈输入畸形字符 "1e"（badInput）和舍入撞平现价 100000.01 均必须阻止提交
    await cdp.eval(`document.querySelector('#ordTpRRChips [data-rr="custom"]').click()`);
    await wait(80);
    await cdp.eval(`(() => {
      const tp = document.getElementById('ordTpInput');
      tp.focus();
      tp.value = '100000.01';
      tp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait(80);
    assert.equal(await cdp.eval(`document.getElementById('btnConfirmOrder').disabled`), true, '[P1-7] rounded TP=100000.01 at 100000 must disable order');
    await cdp.eval(`document.getElementById('ordTpInput').value = ''; document.getElementById('ordTpInput').focus();`);
    await cdp.send('Input.insertText', { text: '1e' });
    await wait(80);
    assert.equal(await cdp.eval(`document.getElementById('btnConfirmOrder').disabled`), true, '[P1-7] badInput "1e" in TP must disable order');
    await cdp.eval(`document.querySelector('#ordTpRRChips [data-rr="none"]').click()`);
    await wait(80);

    // 切 5x 杠杆 + 止损 98000 + 点 2R 止盈 -> 翻转做空 -> 验证止损/止盈镜像 -> 再翻回做多
    await cdp.eval(`(() => {
      document.querySelector('#ordLevChips [data-lev="5"]').click();
      const st = document.getElementById('ordStopInput');
      st.value = '98000'; st.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#ordTpRRChips [data-rr="2"]').click();
    })()`);
    await wait(100);
    await cdp.eval(`document.getElementById('ordSideShort').click()`);
    await wait(100);
    const mirroredShort = await cdp.eval(`({
      stop: Number(document.getElementById('ordStopInput').value),
      tp: Number(document.getElementById('ordTpInput').value)
    })`);
    assert.ok(mirroredShort.stop > 100000 && mirroredShort.tp < 100000, `direction flip must mirror stop & TP: ${JSON.stringify(mirroredShort)}`);

    await cdp.eval(`document.getElementById('ordSideLong').click()`);
    await wait(100);
    await cdp.eval(`(() => {
      document.querySelector('#ordTpRRChips [data-rr="none"]').click();
      document.getElementById('btnToggleOrdTags').click();
      const tag = [...document.querySelectorAll('#ordEntryTags .tag-btn')].find(el => el.textContent === '箱体突破');
      tag.click();
    })()`);
    await wait(150);
    await cdp.eval(`document.getElementById('btnConfirmOrder').click()`);
    await wait(320);

    assert.equal(await cdp.eval(`window.PerpSimApp.getState().positions.length`), 1);
    assert.equal(await cdp.eval(`document.getElementById('quickOrderDock').dataset.open`), 'false', 'quickOrderDock must close after order submit');
    assert.equal(await cdp.eval(`window.PerpSimApp.getChartController()._subPanePaused`), false, 'sub-panes must restore after closing quickOrderDock');
    assert.equal(await cdp.eval(`document.getElementById('tradeDock').dataset.hasPos`), 'true', 'dock quick-pos / BE slot should expand when holding');

    // 3b) 验证主图持仓止损线垂直拖拽改价 + Toast 撤销还原！
    const posDragRes = await cdp.eval(`(() => {
      const ctrl = window.PerpSimApp.getChartController();
      const pos = window.PerpSimApp.getState().positions[0];
      const origStop = pos.stop;
      const y = ctrl.candleSeries.priceToCoordinate(origStop);
      const rc = ctrl.mainEl.getBoundingClientRect();
      if (y == null) return { skipped: true };
      const clientX = rc.left + 80;
      const startY = rc.top + y;
      const endY = startY + 18; // drag lower for long (still below live 100000)
      ctrl.mainEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX, clientY: startY, pointerId: 31, pointerType: 'mouse', button: 0 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, clientX, clientY: endY, pointerId: 31, pointerType: 'mouse' }));
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX, clientY: endY, pointerId: 31, pointerType: 'mouse' }));
      return {
        origStop,
        newStop: window.PerpSimApp.getState().positions[0].stop,
        hasUndo: !document.getElementById('toastUndo').classList.contains('hidden'),
      };
    })()`);
    assert.ok(!posDragRes.skipped, 'position stop line must be visible on chart for vertical drag');
    assert.ok(posDragRes.newStop < posDragRes.origStop, `dragging long stop down must lower stop: ${JSON.stringify(posDragRes)}`);
    assert.equal(posDragRes.hasUndo, true, 'dragging position stop must offer Undo toast');
    await cdp.eval(`document.getElementById('toastUndo').click()`);
    await wait(140);
    assert.equal(await cdp.eval(`window.PerpSimApp.getState().positions[0].stop`), posDragRes.origStop, 'Undo must restore original position stop');

    // 4) 切到持仓 Tab -> 验证高频 20 次跳价下 Keyed DOM 零销毁 + 实测 rAF 帧率平滑度！
    await cdp.eval(`document.querySelector('[data-tab="positions"]').click()`);
    await wait(250);
    const perfResult = await cdp.eval(`(async () => {
      const cardRef = document.querySelector('[data-pos-card]');
      const beBtnRef = document.querySelector('[data-act-be]');
      const deltas = [];
      let last = performance.now();
      for (let i = 0; i < 20; i++) {
        const px = 100500 + i * 150;
        window.PerpSimApp.injectTickForTest('hyperliquid', 'BTC', { lastPx: px, markPx: px, ts: Date.now() + i * 16 });
        await new Promise(r => requestAnimationFrame(t => { deltas.push(t - last); last = t; r(); }));
      }
      const sameCard = document.querySelector('[data-pos-card]') === cardRef;
      const sameBtn = document.querySelector('[data-act-be]') === beBtnRef;
      const sorted = [...deltas].sort((a, b) => a - b);
      const avg = deltas.reduce((a, b) => a + b, 0) / deltas.length;
      const p95 = sorted[Math.floor(sorted.length * 0.95)];
      return { sameCard, sameBtn, avgMs: +avg.toFixed(2), p95Ms: +p95.toFixed(2) };
    })()`);
    assert.equal(perfResult.sameCard, true, 'Keyed pos-card DOM element MUST NOT be destroyed on ticks');
    assert.equal(perfResult.sameBtn, true, 'Action buttons MUST NOT be destroyed on ticks');
    console.log(`  ✓ Keyed DOM preserved across 20 rapid ticks (avg=${perfResult.avgMs}ms, p95=${perfResult.p95Ms}ms)`);

    // 5) [P1-3] 浮盈加仓在跳价回撤令浮盈清零时，绝不静默切换为余额加仓，而是保持浮盈模式并禁用提交
    await cdp.eval(`window.PerpSimApp.injectTickForTest('hyperliquid', 'BTC', { lastPx: 103200, markPx: 103200, ts: Date.now() })`);
    await wait(120);
    await cdp.eval(`document.querySelector('[data-act-add]').click()`);
    await wait(280);
    assert.equal(await cdp.eval(`document.getElementById('app').hasAttribute('inert')`), true, '[P2-2] #app must be inert while modal sheet is open');
    assert.equal(await cdp.eval(`document.getElementById('addModeFloat').classList.contains('active')`), true);
    await cdp.eval(`window.PerpSimApp.injectTickForTest('hyperliquid', 'BTC', { lastPx: 99900, markPx: 99900, ts: Date.now() })`);
    await wait(120);
    const floatAddGuard = await cdp.eval(`({
      sheetOpen: document.getElementById('sheetAdd').dataset.open,
      stillFloat: document.getElementById('addModeFloat').classList.contains('active'),
      switchVisible: !document.getElementById('addModeSwitch').classList.contains('hidden'),
      disabled: document.getElementById('btnConfirmAdd').disabled
    })`);
    assert.deepEqual(floatAddGuard, { sheetOpen: 'true', stillFloat: true, switchVisible: true, disabled: true }, '[P1-3] float add must NOT silently flip to cash on quote drop');
    await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await wait(260);

    // 5b) 推保本 + 验证持仓盈利时复盘资金曲线实时抬升至初始本金上方（不滞留在开仓手续费低点！）+ 点击 Toast「撤销」恢复原止损 98000 -> 再次推保本生效
    await cdp.eval(`window.PerpSimApp.injectTickForTest('hyperliquid', 'BTC', { lastPx: 103200, markPx: 103200, ts: Date.now() })`);
    await wait(120);
    await cdp.eval(`document.querySelector('[data-tab="review"]').click()`);
    await wait(160);
    const liveEqCurve = await cdp.eval(`(() => {
      const w = document.querySelector('.eq-chart-wrap');
      const path = document.querySelector('.eq-svg path:last-of-type');
      return {
        cur: Number(w?.dataset.eqCur),
        top: Number(w?.dataset.eqTop),
        bot: Number(w?.dataset.eqBot),
        stroke: path?.getAttribute('stroke'),
      };
    })()`);
    assert.ok(liveEqCurve.cur > 5000, `equity curve tail must reflect live +PnL > 5000, got ${JSON.stringify(liveEqCurve)}`);
    assert.equal(liveEqCurve.stroke, 'var(--up)', 'profitable live equity curve must render in green (var(--up))');
    assert.ok(liveEqCurve.top - liveEqCurve.bot >= 50, 'Y-axis must enforce >=1% minimum visual range floor');
    await cdp.eval(`document.querySelector('[data-tab="positions"]').click()`);
    await wait(140);
    assert.equal(await cdp.eval(`document.querySelector('[data-act-be]').classList.contains('be-ready')`), true);
    await cdp.eval(`document.querySelector('[data-act-be]').click()`);
    await wait(160);
    const stopPushed = await cdp.eval(`window.PerpSimApp.getState().positions[0].stop`);
    assert.ok(stopPushed > 100000);
    assert.equal(await cdp.eval(`document.getElementById('toastUndo').classList.contains('hidden')`), false, 'BE toast must offer Undo button');
    await cdp.eval(`document.getElementById('toastUndo').click()`);
    await wait(150);
    assert.equal(await cdp.eval(`window.PerpSimApp.getState().positions[0].stop`), 98000, 'Undo must restore original stop 98000');

    // 重新推至保本位
    await cdp.eval(`document.querySelector('[data-act-be]').click()`);
    await wait(150);
    assert.ok(await cdp.eval(`window.PerpSimApp.getState().positions[0].stop > 100000`));

    // 6) 测试抽屉下拉关闭手势、pointercancel 回弹(P2-1)、中断重开 + 分批平仓 50%
    await cdp.eval(`document.querySelector('[data-act-close]').click()`);
    await wait(340);
    assert.equal(await cdp.eval(`document.getElementById('sheetClose').dataset.open`), 'true');

    // [P2-1] 拖拽过程触发 pointercancel 必须回弹保活，绝不能误关闭抽屉！
    await cdp.eval(`(() => {
      const sheet = document.getElementById('sheetClose');
      const handle = sheet.querySelector('.sheet-handle');
      const rect = handle.getBoundingClientRect();
      handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: rect.left + 10, clientY: rect.top + 2, pointerId: 9, button: 0 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, clientX: rect.left + 10, clientY: rect.top + 190, pointerId: 9 }));
      window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, clientX: rect.left + 10, clientY: rect.top + 190, pointerId: 9 }));
    })()`);
    await wait(80);
    assert.equal(await cdp.eval(`document.getElementById('sheetClose').dataset.open`), 'true', '[P2-1] pointercancel MUST snap back and NOT dismiss sheet');

    // 模拟在 sheet-handle 上向下拖 180px 正常松手关闭
    await cdp.eval(`(() => {
      const sheet = document.getElementById('sheetClose');
      const handle = sheet.querySelector('.sheet-handle');
      const rect = handle.getBoundingClientRect();
      handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: rect.left + 10, clientY: rect.top + 2, pointerId: 1, button: 0 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, clientX: rect.left + 10, clientY: rect.top + 90, pointerId: 1 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, clientX: rect.left + 10, clientY: rect.top + 190, pointerId: 1 }));
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: rect.left + 10, clientY: rect.top + 190, pointerId: 1 }));
    })()`);
    await wait(40);
    assert.equal(await cdp.eval(`document.getElementById('sheetClose').dataset.open`), 'false', 'swipe-down gesture must close sheet');

    // 中途打断动画立即重新打开，验证不卡死在 hidden / inert
    await cdp.eval(`document.querySelector('[data-act-close]').click()`);
    await wait(340);
    const interruptedOpen = await cdp.eval(`({
      open: document.getElementById('sheetClose').dataset.open,
      hidden: document.getElementById('sheetClose').classList.contains('hidden'),
      inert: document.getElementById('sheetClose').hasAttribute('inert'),
      cta: document.getElementById('btnConfirmClose').textContent
    })`);
    assert.equal(interruptedOpen.open, 'true');
    assert.equal(interruptedOpen.hidden, false);
    assert.equal(interruptedOpen.inert, false);
    assert.ok(interruptedOpen.cta.includes('预计'), `close CTA should show expected PnL: ${interruptedOpen.cta}`);

    await cdp.eval(`document.querySelector('#closeRatioChips [data-ratio="0.5"]').click()`);
    await cdp.eval(`document.getElementById('btnConfirmClose').click()`);
    await wait(320);
    assert.deepEqual(
      await cdp.eval(`({ pos: window.PerpSimApp.getState().positions.length, trades: window.PerpSimApp.getState().trades.length })`),
      { pos: 1, trades: 1 }
    );

    // 7) 离线行情同步（同时打开平仓面板验证自动关闭）
    await cdp.eval(`document.querySelector('[data-act-close]').click()`);
    await wait(250);
    offlineReconcileMode = true;
    await cdp.eval(`(() => {
      const st = window.PerpSimApp.getState();
      const baseMs = Math.floor((Date.now() - 240_000) / 60_000) * 60_000;
      st.positions[0].openedAt = baseMs - 60_000;
      st.positions[0].reconciledThroughTs = baseMs;
      st.positions[0].lastFundedTs = baseMs - 60_000;
      return window.PerpSimApp.reconcileNow(true);
    })()`);
    await wait(320);
    assert.equal(await cdp.eval(`document.getElementById('sheetClose').dataset.open`), 'false');
    assert.equal(await cdp.eval(`document.getElementById('reconcileBanner').dataset.expanded`), 'true');

    // 8) 设置页：无需“保存设置”按钮，切换开关自动即时保存 + 刷新后依然保留
    await cdp.eval(`document.querySelector('[data-tab="review"]').click()`);
    await wait(200);
    await cdp.eval(`document.querySelector('#reviewSubtabs [data-sub="settings"]').click()`);
    await wait(200);
    assert.equal(await cdp.eval(`document.getElementById('btnSaveSettings')`), null, 'manual Save button should be removed in favor of auto-save');
    await cdp.eval(`document.getElementById('setBeCoverFees').click()`);
    await wait(150);
    await cdp.send('Page.reload');
    await wait(900);
    assert.equal(await cdp.eval(`window.PerpSimApp.getState().cfg.beCoverFees`), false, 'auto-saved setting must persist after reload');

    // 9) Codex 回归全覆盖：
    //   - [P1-1] 武装重置后导入新账本 -> 新渲染的重置按钮单点绝不能立刻清空导入持仓
    //   - [P1-4] 导入前修改费率触发防抖自动保存 -> 导入后防抖定时器不得覆写导入账本费率
    //   - [P1-5] 导入复用了 id=1 的 ETH 空单 -> 持仓卡片不得沿用旧 BTC 多单标题
    //   - [P1-2] 异步资金费延迟期间切到另一持仓平仓面板 -> A 仍按 50% 平且绝不关闭 B 的面板
    //   - [P1-6 & P2-7] 迷你条一键保本仅推当前品种 + 切品种不保留旧币名
    //   - [P2-8] pagehide 立即冲刷未落盘的防抖设置
    await cdp.eval(`document.querySelector('[data-tab="review"]').click()`);
    await wait(150);
    await cdp.eval(`document.querySelector('#reviewSubtabs [data-sub="settings"]').click()`);
    await wait(150);

    // 先展开高级设置，修改费率触发 280ms 防抖，同时武装重置按钮，然后立即导入含 2 笔 BTC 多 + 1 笔 ETH 空（其中 id=1 为 ETH 空）的备份！
    await cdp.eval(`document.getElementById('btnToggleAdvSettings').click()`);
    await wait(80);
    await cdp.eval(`(() => {
      const fee = document.getElementById('setGlobalFee');
      fee.value = '0.99';
      fee.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btnResetAccount').click();
    })()`);
    assert.equal(await cdp.eval(`document.getElementById('btnResetAccount').classList.contains('armed')`), true);

    await cdp.eval(`(() => {
      const now = Date.now();
      const backup = {
        schemaVersion: 2,
        cashBalance: 12000,
        posSeq: 10,
        cfg: { initialCapital: 12000, useGlobalFeeSlip: true, globalFeeSlipBps: 5, fundingEnabled: true, beCoverFees: true, maPeriods: '20,60,120' },
        positions: [
          {
            id: 1, uid: 'pos_imp_eth1', exchange: 'hyperliquid', symbol: 'ETH', coin: 'ETH', tf: '1H',
            side: '空', leverage: 5, qty: 2, avgEntry: 3400, cashMargin: 1360, floatAddMargin: 0,
            openFeePaid: 3.4, fundingPnl: 0, feeSlipBps: 5, stop: 3550, tp: null,
            rEntry: 3400, rStop: 3550, openedAt: now - 7200_000, lastFundedTs: now - 7200_000,
            reconciledThroughTs: now, lastPrice: 3200, liqPrice: 4050, entries: [{ ts: now - 7200_000, price: 3400, qty: 2, margin: 1360, leverage: 5, openFee: 3.4 }]
          },
          {
            id: 2, uid: 'pos_imp_btc1', exchange: 'hyperliquid', symbol: 'BTC', coin: 'BTC', tf: '1H',
            side: '多', leverage: 5, qty: 0.05, avgEntry: 98000, cashMargin: 980, floatAddMargin: 0,
            openFeePaid: 2.45, fundingPnl: 0, feeSlipBps: 5, stop: 96000, tp: null,
            rEntry: 98000, rStop: 96000, openedAt: now - 7200_000, lastFundedTs: now - 7200_000,
            reconciledThroughTs: now, lastPrice: 103200, liqPrice: 80000, entries: [{ ts: now - 7200_000, price: 98000, qty: 0.05, margin: 980, leverage: 5, openFee: 2.45 }]
          },
          {
            id: 3, uid: 'pos_imp_btc2', exchange: 'hyperliquid', symbol: 'BTC', coin: 'BTC', tf: '1H',
            side: '多', leverage: 5, qty: 0.05, avgEntry: 99000, cashMargin: 990, floatAddMargin: 0,
            openFeePaid: 2.47, fundingPnl: 0, feeSlipBps: 5, stop: 97000, tp: null,
            rEntry: 99000, rStop: 97000, openedAt: now - 300_000, lastFundedTs: now - 300_000,
            reconciledThroughTs: now, lastPrice: 103200, liqPrice: 81000, entries: [{ ts: now - 300_000, price: 99000, qty: 0.05, margin: 990, leverage: 5, openFee: 2.47 }]
          }
        ],
        trades: [],
        fundingLedger: [],
        pendingFunding: [],
        equityCurve: [{ ts: now - 1000, equity: 12000 }],
        watchlist: [{ exchange: 'hyperliquid', symbol: 'BTC' }, { exchange: 'hyperliquid', symbol: 'ETH' }]
      };
      const file = new File([JSON.stringify(backup)], 'backup.json', { type: 'application/json' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const inp = document.getElementById('importJsonInput');
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait(240);
    assert.equal(await cdp.eval(`document.getElementById('sheetImport').dataset.open`), 'true');
    await cdp.eval(`document.getElementById('btnConfirmImport').click()`);
    await wait(380); // 超过 280ms 防抖窗口，检验旧 autosave 未覆写！

    const afterImport = await cdp.eval(`({
      posCount: window.PerpSimApp.getState().positions.length,
      bps: window.PerpSimApp.getState().cfg.globalFeeSlipBps,
      armedClass: document.getElementById('btnResetAccount').classList.contains('armed')
    })`);
    assert.deepEqual(afterImport, { posCount: 3, bps: 5, armedClass: false }, '[P1-4] imported cfg must survive old debounced autosave');

    // [P1-1] 单点新渲染的重置按钮：只能进入武装态，绝不能立刻清空导入的 3 笔持仓！
    await cdp.eval(`document.getElementById('btnResetAccount').click()`);
    await wait(100);
    assert.equal(await cdp.eval(`window.PerpSimApp.getState().positions.length`), 3, '[P1-1] first click on reset after import MUST only arm, NOT wipe restored ledger');
    assert.equal(await cdp.eval(`document.getElementById('btnResetAccount').classList.contains('armed')`), true);

    // [P1-5] 切到持仓页，检查 id=1 卡片确实是 ETH 空（不是旧 BTC 多）
    await cdp.eval(`document.querySelector('[data-tab="positions"]').click()`);
    await wait(160);
    const firstCard = await cdp.eval(`(() => {
      const c = document.querySelector('[data-pos-uid="pos_imp_eth1"]');
      return { coin: c?.querySelector('[data-f="coin"]')?.textContent, side: c?.querySelector('[data-f="side"]')?.textContent };
    })()`);
    assert.deepEqual(firstCard, { coin: 'ETH', side: '空' }, '[P1-5] imported position reusing id=1 must show its own symbol & side');

    // [P1-6] 切到交易页（当前为 BTC，有 2 笔盈利 BTC 持仓 + 1 笔盈利 ETH 持仓）-> 点迷你条「一键保本」仅推 BTC，不动 ETH！
    await cdp.eval(`document.querySelector('[data-tab="trade"]').click()`);
    await wait(160);
    await cdp.eval(`window.PerpSimApp.injectTickForTest('hyperliquid', 'ETH', { lastPx: 3200, markPx: 3200, ts: Date.now() })`);
    await cdp.eval(`window.PerpSimApp.injectTickForTest('hyperliquid', 'BTC', { lastPx: 103200, markPx: 103200, ts: Date.now() })`);
    await wait(160);
    assert.ok(await cdp.eval(`document.getElementById('symPosMini').textContent.includes('BTC 2仓')`), 'mini bar must show compact BTC 2仓 summary');
    await cdp.eval(`document.querySelector('#symPosMini [data-mini-be-all]').click()`);
    await wait(160);
    const beScoped = await cdp.eval(`(() => {
      const ps = window.PerpSimApp.getState().positions;
      return {
        ethStop: ps.find(p => p.uid === 'pos_imp_eth1').stop,
        btc1Stop: ps.find(p => p.uid === 'pos_imp_btc1').stop,
        btc2Stop: ps.find(p => p.uid === 'pos_imp_btc2').stop,
      };
    })()`);
    assert.equal(beScoped.ethStop, 3550, '[P1-6] BTC mini-bar BE must NOT push ETH stop');
    assert.ok(beScoped.btc1Stop > 98000 && beScoped.btc2Stop > 99000, '[P1-6] BTC mini-bar BE must push both BTC positions');

    // 9b) 快捷仓位浮层 (#quickPosPop)：单击「减/平」弹出不遮主图 -> 一键「减 1/3」立即生效 -> 一键「全平」立即全平 + Toast「🏷 打标」-> 复盘标签落库与统计归因
    await cdp.eval(`document.querySelector('#symPosMini [data-open-quick-pos]').click()`);
    await wait(160);
    const qppOpen = await cdp.eval(`({
      visible: !document.getElementById('quickPosPop').classList.contains('hidden'),
      rows: document.querySelectorAll('#quickPosPop .qpp-row').length,
      appInert: document.getElementById('app').hasAttribute('inert'),
    })`);
    assert.deepEqual(qppOpen, { visible: true, rows: 2, appInert: false }, '#quickPosPop must open with 2 BTC rows without making #app inert');

    // 1-tap 减 1/3 on BTC #3 (qty 0.05 -> ~0.033335)
    await cdp.eval(`document.querySelector('#quickPosPop [data-qpp-reduce="3"][data-ratio="0.3333"]').click()`);
    await wait(240);
    const afterOneThird = await cdp.eval(`window.PerpSimApp.getState().positions.find(p => p.uid === 'pos_imp_btc2')?.qty`);
    assert.ok(afterOneThird > 0.03 && afterOneThird < 0.035, `1-tap 减 1/3 must reduce qty from 0.05 to ~0.0333, got ${afterOneThird}`);

    // 1-tap 全平 on BTC #3 -> closes full remaining qty and offers 🏷 打标 in toast
    await cdp.eval(`document.querySelector('#quickPosPop [data-qpp-reduce="3"][data-ratio="1"]').click()`);
    await wait(260);
    const afterFullClose = await cdp.eval(`({
      btc2Gone: !window.PerpSimApp.getState().positions.some(p => p.uid === 'pos_imp_btc2'),
      toastUndoShown: !document.getElementById('toastUndo').classList.contains('hidden'),
      toastUndoLabel: document.getElementById('toastUndo').textContent.trim(),
    })`);
    assert.equal(afterFullClose.btc2Gone, true, '1-tap 全平 must close BTC #3 immediately');
    assert.equal(afterFullClose.toastUndoShown, true, 'full close must show post-tag toast action');
    assert.ok(afterFullClose.toastUndoLabel.includes('打标'), `expected 打标 button, got ${afterFullClose.toastUndoLabel}`);

    // 点 Toast「🏷 打标」打开复盘打标卡，选标签 + 写总结 -> 保存并校验落库与复盘归因
    await cdp.eval(`document.getElementById('toastUndo').click()`);
    await wait(260);
    assert.equal(await cdp.eval(`document.getElementById('sheetPostTag').dataset.open`), 'true');
    await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('#postTagGroups .tag-btn')].find(b => b.dataset.ptag === '严格执行');
      btn?.click();
      const inp = document.getElementById('postTagNoteInput');
      inp.value = '顺势分批落袋';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait(80);
    await cdp.eval(`document.getElementById('btnPostTagSave').click()`);
    await wait(240);
    const savedTagCheck = await cdp.eval(`(() => {
      const tr = window.PerpSimApp.getState().trades[0];
      return { exitTags: tr?.exitTags, reviewNote: tr?.reviewNote };
    })()`);
    assert.deepEqual(savedTagCheck, { exitTags: ['严格执行'], reviewNote: '顺势分批落袋' }, 'post-trade tag sheet must persist exitTags & reviewNote');

    // 验证复盘页统计归因（byExitTag）与成交明细标签显示
    await cdp.eval(`document.querySelector('[data-tab="review"]').click()`);
    await wait(160);
    await cdp.eval(`document.querySelector('#reviewSubtabs [data-sub="stats"]').click()`);
    await wait(160);
    const statsHtml = await cdp.eval(`document.getElementById('review-stats').textContent`);
    assert.ok(statsHtml.includes('按平仓执行标签归因') && statsHtml.includes('严格执行'), 'Review Stats must show byExitTag attribution');
    await cdp.eval(`document.querySelector('#reviewSubtabs [data-sub="trades"]').click()`);
    await wait(160);
    const tradeTagCheck = await cdp.eval(`({
      hasExitChip: !!document.querySelector('#review-trades .trade-exit-tags .exit-tag'),
      hasEditBtn: !!document.querySelector('#review-trades [data-edit-trade-tag]'),
      hasNote: document.getElementById('review-trades').textContent.includes('顺势分批落袋'),
    })`);
    assert.deepEqual(tradeTagCheck, { hasExitChip: true, hasEditBtn: true, hasNote: true }, 'Review Trades must display exit tags, note, and edit button');

    // [P1-2] 异步资金费挂起期间：对 ETH(id=1) 确认 50% 平仓 -> Escape -> 打开 BTC(id=2) 平仓抽屉（默认 100%）-> 放行 ETH 资金费 -> ETH 仅平 50% 且 BTC 面板不被误关！
    await cdp.eval(`document.querySelector('[data-tab="positions"]').click()`);
    await wait(150);
    holdFundingActive = true;
    await cdp.eval(`document.querySelector('[data-act-close="1"]').click()`);
    await wait(240);
    await cdp.eval(`document.querySelector('#closeRatioChips [data-ratio="0.5"]').click()`);
    await cdp.eval(`document.getElementById('btnConfirmClose').click()`);
    await wait(150);
    // 此时 ETH 平仓正在等待 fundingHistory，按 Escape 并打开 BTC(id=2) 平仓面板
    await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await wait(240);
    await cdp.eval(`document.querySelector('[data-act-close="2"]').click()`);
    await wait(240);
    assert.equal(await cdp.eval(`document.getElementById('sheetClose').dataset.open`), 'true');
    assert.equal(await cdp.eval(`document.getElementById('btnConfirmClose').disabled`), false, '[P1-2] opening position B close sheet must not be stuck disabled');
    if (holdFundingResolve) holdFundingResolve();
    await wait(280);
    const asyncCloseRes = await cdp.eval(`({
      ethRemainingQty: window.PerpSimApp.getState().positions.find(p => p.uid === 'pos_imp_eth1')?.qty,
      sheetBStillOpen: document.getElementById('sheetClose').dataset.open,
      sheetBEnabled: !document.getElementById('btnConfirmClose').disabled
    })`);
    assert.equal(asyncCloseRes.ethRemainingQty, 1, '[P1-2] delayed 50% close on A MUST close 50% (qty 2 -> 1), NOT 100%');
    assert.equal(asyncCloseRes.sheetBStillOpen, 'true', '[P1-2] A completion MUST NOT dismiss B close sheet');
    assert.equal(asyncCloseRes.sheetBEnabled, true);
    await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await wait(240);

    // [P2-8] 修改防抖设置后立即触发 pagehide -> 验证已同步冲刷进 localStorage
    await cdp.eval(`document.querySelector('[data-tab="review"]').click()`);
    await wait(150);
    await cdp.eval(`document.querySelector('#reviewSubtabs [data-sub="settings"]').click()`);
    await wait(150);
    await cdp.eval(`(() => {
      const fee = document.getElementById('setGlobalFee');
      fee.value = '0.12';
      fee.dispatchEvent(new Event('input', { bubbles: true }));
      window.dispatchEvent(new Event('pagehide'));
    })()`);
    await wait(50);
    const savedBpsOnHide = await cdp.eval(`JSON.parse(localStorage.getItem('perpsim_state_v1')).cfg.globalFeeSlipBps`);
    assert.equal(savedBpsOnHide, 12, '[P2-8] pagehide must immediately flush debounced setting edit');

    // 二段重置账本（改金额自动解除武装）+ 明暗双主题 + 减少动态效果 + 4 断点零溢出
    await cdp.eval(`(() => {
      const el = document.getElementById('setInitCap');
      el.value = '10000'; el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await cdp.eval(`document.getElementById('btnResetAccount').click()`);
    await wait(80);
    assert.equal(await cdp.eval(`document.getElementById('btnResetAccount').classList.contains('armed')`), true);
    await cdp.eval(`document.getElementById('btnResetAccount').click()`);
    await wait(200);
    assert.equal(await cdp.eval(`window.PerpSimApp.getState().cashBalance`), 10000);

    // 切浅色主题
    await cdp.eval(`document.getElementById('btnThemeToggle').click()`);
    await wait(150);
    assert.equal(await cdp.eval(`document.documentElement.getAttribute('data-theme')`), 'light');

    // 4 断点零横向溢出验证（320x568 / 390x844 / 844x390 横屏 / 1280x800 桌面宽屏，含展开 #quickOrderDock）
    for (const [w, h, mob] of [[320, 568, true], [844, 390, true], [1280, 800, false]]) {
      await setViewport(w, h, mob);
      await wait(180);
      for (const tab of ['markets', 'trade', 'positions', 'review']) {
        await cdp.eval(`document.querySelector('[data-tab="${tab}"]').click()`);
        await wait(120);
        const ok = await cdp.eval(`document.documentElement.scrollWidth <= window.innerWidth + 1`);
        assert.equal(ok, true, `horizontal overflow on tab=${tab} at ${w}x${h}`);
        if (tab === 'trade') {
          await cdp.eval(`document.getElementById('btnOpenLong').click()`);
          await wait(160);
          const dockOk = await cdp.eval(`document.documentElement.scrollWidth <= window.innerWidth + 1`);
          assert.equal(dockOk, true, `horizontal overflow with quickOrderDock open at ${w}x${h}`);
          await cdp.eval(`document.getElementById('btnQoCancel').click()`);
          await wait(140);
        }
      }
      if (w === 1280) {
        const shellW = await cdp.eval(`document.getElementById('app').getBoundingClientRect().width`);
        assert.ok(shellW <= 760, `desktop shell should be centered frame <= 760px, got ${shellW}`);
      }
    }

    // 模拟 prefers-reduced-motion: reduce 验证动效变量与实际计算样式过渡时长收束为 1ms (P2-2)
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await wait(100);
    const reducedCheck = await cdp.eval(`({
      durSlow: getComputedStyle(document.documentElement).getPropertyValue('--dur-slow').trim(),
      sheetDur: getComputedStyle(document.getElementById('sheetClose')).transitionDuration
    })`);
    assert.equal(reducedCheck.durSlow, '1ms', `expected --dur-slow=1ms under reduced motion, got ${reducedCheck.durSlow}`);
    assert.ok(reducedCheck.sheetDur.includes('0.001s'), `[P2-2] sheet transition-duration must collapse to 1ms under reduced motion, got ${reducedCheck.sheetDur}`);

    assert.equal(consoleErrors.length, 0, `unexpected console errors: ${consoleErrors.join(' | ')}`);
    assert.equal(pageErrors.length, 0, `unexpected page exceptions: ${pageErrors.join(' | ')}`);
    console.log('  ✓ All UX, gesture, undo, keyed-DOM, 4-viewport & reduced-motion E2E assertions passed with 0 errors and 0 overflow!');
  } finally {
    cdp.close();
    proc.kill('SIGKILL');
    server.close();
    server.closeAllConnections?.();
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

run().catch(err => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
