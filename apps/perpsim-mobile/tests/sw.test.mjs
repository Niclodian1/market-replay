// apps/perpsim-mobile/tests/sw.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sw = require('../sw.js');

const ORIGIN = 'https://niclodian1.github.io';
const SCOPE = '/perpsim/';

console.log('Running sw.test.mjs...');

// 1) 同源静态壳资源应放行缓存
assert.equal(sw.shouldHandleRequest('https://niclodian1.github.io/perpsim/index.html', 'GET', ORIGIN, SCOPE), true);
assert.equal(sw.shouldHandleRequest('https://niclodian1.github.io/perpsim/js/sim-core.js', 'GET', ORIGIN, SCOPE), true);
assert.equal(sw.shouldHandleRequest('https://niclodian1.github.io/perpsim/css/app.css', 'GET', ORIGIN, SCOPE), true);

// 2) 非 GET 请求与跨域交易所 API 必须绝不拦截
assert.equal(sw.shouldHandleRequest('https://api.hyperliquid.xyz/info', 'POST', ORIGIN, SCOPE), false);
assert.equal(sw.shouldHandleRequest('https://www.okx.com/api/v5/market/tickers?instType=SWAP', 'GET', ORIGIN, SCOPE), false);
assert.equal(sw.shouldHandleRequest('https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT', 'GET', ORIGIN, SCOPE), false);

// 3) 即使同源的代理/API 路径也必须绝不缓存
assert.equal(sw.shouldHandleRequest('https://niclodian1.github.io/perpsim/?url=https%3A%2F%2Ffapi.binance.com', 'GET', ORIGIN, SCOPE), false);
assert.equal(sw.shouldHandleRequest('https://niclodian1.github.io/perpsim/?target=https%3A%2F%2Ffapi.binance.com', 'GET', ORIGIN, SCOPE), false);
assert.equal(sw.shouldHandleRequest('https://niclodian1.github.io/perpsim/api/v5/market/candles', 'GET', ORIGIN, SCOPE), false);
assert.equal(sw.shouldHandleRequest('https://niclodian1.github.io/perpsim/fapi/v1/klines', 'GET', ORIGIN, SCOPE), false);
assert.equal(sw.shouldHandleRequest('https://niclodian1.github.io/perpsim/info', 'GET', ORIGIN, SCOPE), false);
assert.equal(sw.shouldHandleRequest('https://niclodian1.github.io/perpsim/index.html', 'POST', ORIGIN, SCOPE), false);

// 4) [P2-6] 缓存名包含 scope 与构建版本；激活清理仅删当前 scope 的旧版本，绝不误删同源其他安装副本
const c1 = sw.cacheNameForScope('/perpsim/', '20261130-2');
const cOld = sw.cacheNameForScope('/perpsim/', '20261129-1');
const cSiblingOld = sw.cacheNameForScope('/perpsim-staging/', '20261129-1');
const doomed = sw.cachesToDeleteForScope([c1, cOld, cSiblingOld, 'kpractice-v34'], '/perpsim/', '20261130-2');
assert.deepEqual(doomed, [cOld], 'must only delete older caches belonging to current scope');

// 5) SHELL_ASSETS 应包含所有核心静态文件
for (const asset of ['./index.html', './css/app.css', './js/sim-core.js', './js/exchanges.js', './js/persist.js', './js/motion.js', './js/chart.js', './js/app.js']) {
  assert.ok(sw.SHELL_ASSETS.includes(asset), `missing ${asset} in SHELL_ASSETS`);
}

console.log('All sw tests passed.');
