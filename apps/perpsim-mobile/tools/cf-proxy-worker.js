// apps/perpsim-mobile/tools/cf-proxy-worker.js
// 可选免费 Cloudflare Worker CORS 代理（当所在地区直连 Binance fapi.binance.com 返回 HTTP 451 时部署）
// 严格路由白名单：仅允许 Hyperliquid / OKX / Binance 指定的公开永续合约只读接口，禁止任意路径、非标准端口与重定向逃逸

const ALLOWED_HL_TYPES = new Set(['metaAndAssetCtxs', 'candleSnapshot', 'fundingHistory']);

const ALLOWED_OKX_HOSTS = new Set(['www.okx.com', 'www.okx.ac', 'www.okx.cab']);
const ALLOWED_OKX_PATHS = new Set([
  '/api/v5/market/tickers',
  '/api/v5/market/ticker',
  '/api/v5/market/candles',
  '/api/v5/market/history-candles',
  '/api/v5/market/mark-price-candles',
  '/api/v5/market/history-mark-price-candles',
  '/api/v5/public/instruments',
  '/api/v5/public/funding-rate',
  '/api/v5/public/funding-rate-history',
]);

const ALLOWED_BINANCE_HOSTS = new Set(['www.binance.com', 'www.binance.info', 'fapi.binance.com']);
const ALLOWED_BINANCE_PATHS = new Set([
  '/fapi/v1/ticker/24hr',
  '/fapi/v1/ticker/price',
  '/fapi/v1/premiumIndex',
  '/fapi/v1/exchangeInfo',
  '/fapi/v1/klines',
  '/fapi/v1/markPriceKlines',
  '/fapi/v1/fundingRate',
]);

export function validateUpstreamRequest(targetRaw, method, rawBodyText = '') {
  let target;
  try {
    target = new URL(targetRaw);
  } catch {
    return { ok: false, status: 400, error: 'invalid target url' };
  }

  if (target.protocol !== 'https:' || target.port !== '' || target.username !== '' || target.password !== '') {
    return { ok: false, status: 403, error: 'origin/port not allowed' };
  }

  const m = String(method || 'GET').toUpperCase();
  const host = target.hostname.toLowerCase();
  const pathname = target.pathname;

  if (host === 'api.hyperliquid.xyz') {
    if (m !== 'POST' || pathname !== '/info') {
      return { ok: false, status: 403, error: 'hyperliquid route/method not allowed' };
    }
    let parsed;
    try {
      parsed = JSON.parse(String(rawBodyText || ''));
    } catch {
      return { ok: false, status: 400, error: 'invalid hyperliquid json body' };
    }
    if (!parsed || typeof parsed !== 'object' || !ALLOWED_HL_TYPES.has(parsed.type)) {
      return { ok: false, status: 403, error: 'hyperliquid info type not allowed' };
    }
    return { ok: true, target, method: 'POST', body: JSON.stringify(parsed) };
  }

  if (ALLOWED_OKX_HOSTS.has(host)) {
    if (m !== 'GET' || !ALLOWED_OKX_PATHS.has(pathname)) {
      return { ok: false, status: 403, error: 'okx route/method not allowed' };
    }
    return { ok: true, target, method: 'GET', body: null };
  }

  if (ALLOWED_BINANCE_HOSTS.has(host)) {
    if (m !== 'GET' || !ALLOWED_BINANCE_PATHS.has(pathname)) {
      return { ok: false, status: 403, error: 'binance route/method not allowed' };
    }
    return { ok: true, target, method: 'GET', body: null };
  }

  return { ok: false, status: 403, error: 'host not allowed' };
}

export default {
  async fetch(request) {
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    if (request.method !== 'GET' && request.method !== 'POST') {
      return new Response(JSON.stringify({ error: 'method not allowed' }), {
        status: 405,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const url = new URL(request.url);
    const targetRaw = url.searchParams.get('url') || url.searchParams.get('target');
    if (!targetRaw) {
      return new Response(JSON.stringify({ error: 'missing ?url= parameter' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const bodyText = request.method === 'POST' ? await request.text() : '';
    const check = validateUpstreamRequest(targetRaw, request.method, bodyText);
    if (!check.ok) {
      return new Response(JSON.stringify({ error: check.error }), {
        status: check.status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const init = {
      method: check.method,
      redirect: 'manual',
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'PerpSim-Proxy/1.0',
      },
    };
    if (check.method === 'POST') {
      init.headers['Content-Type'] = 'application/json';
      init.body = check.body;
    }

    const upstream = await fetch(check.target.toString(), init);
    if (upstream.status >= 300 && upstream.status < 400) {
      return new Response(JSON.stringify({ error: 'upstream redirect blocked' }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const respHeaders = new Headers(corsHeaders);
    respHeaders.set('Content-Type', upstream.headers.get('Content-Type') || 'application/json');
    respHeaders.set('Cache-Control', 'no-store');

    return new Response(upstream.body, {
      status: upstream.status,
      headers: respHeaders,
    });
  },
};
