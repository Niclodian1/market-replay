// sw.js — chanlun-web 离线秒开 Service Worker (Cache-First 静态与不可变 KBIN + 超时回退缓存的 Network-First HTML/manifest)
const CACHE_V = '20261229r3';
const SHELL_CACHE = `chanlun-shell-${CACHE_V}`;
const DATA_CACHE = 'chanlun-kbin-v1';
const NET_FIRST_TIMEOUT_MS = 3500;

const CRITICAL_SHELL_ASSETS = [
  './',
  './index.html',
  `./dist/main.min.css?v=${CACHE_V}`,
  './lightweight-charts-v5.standalone.production.js',
  `./dist/core.bundle.js?v=${CACHE_V}`,
];
const OPTIONAL_SHELL_ASSETS = [
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
];

async function cacheOne(cache, assetUrl) {
  const resp = await fetch(assetUrl, { cache: 'reload' });
  if (!resp || !resp.ok) throw new Error(`SW precache failed (${resp?.status}): ${assetUrl}`);
  await cache.put(assetUrl, resp);
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const critResults = await Promise.allSettled(CRITICAL_SHELL_ASSETS.map(u => cacheOne(cache, u)));
    const allCriticalOk = critResults.every(r => r.status === 'fulfilled');
    await Promise.allSettled(OPTIONAL_SHELL_ASSETS.map(u => cacheOne(cache, u)));
    if (!allCriticalOk) {
      // 关键壳资源未完整缓存时拒绝本次安装，保留旧版可用 SW 与旧壳缓存
      throw new Error('Critical shell precache incomplete');
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k.startsWith('chanlun-shell-') && k !== SHELL_CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

async function matchShellFallback(req, isManifest, cacheName) {
  const targetCache = await caches.open(cacheName);
  const direct = await targetCache.match(req) || await caches.match(req);
  if (direct) return direct;
  if (!isManifest) {
    const idx = await targetCache.match('./index.html')
      || await targetCache.match('./')
      || await caches.match('./index.html')
      || await caches.match('./');
    if (idx) return idx;
  }
  return null;
}

function networkFirstWithTimeout(req, isManifest) {
  const cacheName = isManifest ? DATA_CACHE : SHELL_CACHE;
  const cacheKey = isManifest ? req : './index.html';
  const netPromise = fetch(req).then(resp => {
    if (resp && resp.ok) {
      const copy = resp.clone();
      caches.open(cacheName).then(c => c.put(cacheKey, copy)).catch(() => {});
    }
    return resp;
  });

  return matchShellFallback(req, isManifest, cacheName).then(cached => {
    if (!cached) {
      return netPromise.catch(() => new Response('Network unavailable', { status: 503, statusText: 'Service Unavailable' }));
    }
    return new Promise(resolve => {
      let settled = false;
      const done = resp => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(resp);
      };
      const timer = setTimeout(() => done(cached), NET_FIRST_TIMEOUT_MS);
      netPromise.then(resp => {
        if (resp && resp.ok) done(resp);
        else done(cached);
      }).catch(() => done(cached));
    });
  });
}

async function pruneOlderKbinVariants(cache, currentUrl) {
  try {
    const keys = await cache.keys();
    const targetPath = `${currentUrl.origin}${currentUrl.pathname}`;
    const currentHref = currentUrl.href;
    await Promise.all(
      keys
        .filter(k => {
          try {
            const u = new URL(k.url);
            return `${u.origin}${u.pathname}` === targetPath && u.href !== currentHref;
          } catch {
            return false;
          }
        })
        .map(k => cache.delete(k))
    );
  } catch {}
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 本地 API 永远直连网络
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) return;

  // 带 sha 的不可变二进制数据 (.kbin / .cbin)，支持同源与独立数据 CDN/R2 跨域缓存，并清理旧 sha 副本
  const isImmutableBin = url.pathname.includes('/data-bin/') && url.searchParams.has('sha');
  if (isImmutableBin) {
    event.respondWith(
      caches.open(DATA_CACHE).then(async cache => {
        const hit = await cache.match(req);
        if (hit) return hit;
        try {
          const resp = await fetch(req);
          if (resp && resp.ok) {
            cache.put(req, resp.clone()).then(() => pruneOlderKbinVariants(cache, url)).catch(() => {});
          }
          return resp;
        } catch {
          return new Response('Offline data unavailable', { status: 503, statusText: 'Service Unavailable' });
        }
      })
    );
    return;
  }

  // data-bin/manifest.json（支持同源或配置的数据源）: 存入 DATA_CACHE，避免壳版本升级清除离线清单
  const isDataManifest = url.pathname.includes('/data-bin/') && url.pathname.endsWith('/manifest.json');
  if (isDataManifest) {
    event.respondWith(networkFirstWithTimeout(req, true));
    return;
  }

  // 其他跨域请求（如 GitHub Gist API）永远直连网络
  if (url.origin !== self.location.origin) return;

  // index.html / 根路径导航: 3.5s 超时回退缓存的 Network-First（去掉查询参数统一缓存到 ./index.html）
  const isRootDoc = url.pathname.endsWith('/') || url.pathname.endsWith('/index.html');
  if (isRootDoc) {
    event.respondWith(networkFirstWithTimeout(req, false));
    return;
  }

  // 静态壳资产 (dist/*, lightweight-charts, manifest.webmanifest, icon-*.png): Cache-First + 离线容错
  const isStaticShell = url.pathname.includes('/dist/')
    || url.pathname.includes('lightweight-charts')
    || url.pathname.endsWith('/manifest.webmanifest')
    || /\/icon-\d+\.png$/i.test(url.pathname);
  if (isStaticShell) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async cache => {
        const hit = await cache.match(req);
        if (hit) return hit;
        try {
          const resp = await fetch(req);
          if (resp && resp.ok) cache.put(req, resp.clone()).catch(() => {});
          return resp;
        } catch {
          return new Response('Offline asset unavailable', { status: 503, statusText: 'Service Unavailable' });
        }
      })
    );
  }
});
