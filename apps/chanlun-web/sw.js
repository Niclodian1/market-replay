// sw.js — chanlun-web 离线秒开 Service Worker (Cache-First 静态与不可变 KBIN + 超时回退缓存的 Network-First HTML/manifest)
const SHELL_CACHE = 'chanlun-shell-20261222t14';
const DATA_CACHE = 'chanlun-kbin-v1';
const NET_FIRST_TIMEOUT_MS = 3500;

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon-192.png',
  './dist/main.min.css?v=20261222t14',
  './lightweight-charts-v5.standalone.production.js',
  './dist/core.bundle.js?v=20261222t14',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(cache => cache.addAll(SHELL_ASSETS).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k.startsWith('chanlun-shell-') && k !== SHELL_CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

async function matchShellFallback(req, isManifest) {
  const hit = await caches.match(req);
  if (hit) return hit;
  if (!isManifest) {
    const idx = await caches.match('./index.html') || await caches.match('./');
    if (idx) return idx;
  }
  return null;
}

function networkFirstWithTimeout(req, isManifest) {
  const netPromise = fetch(req).then(resp => {
    if (resp && resp.ok) {
      const copy = resp.clone();
      caches.open(SHELL_CACHE).then(c => c.put(req, copy)).catch(() => {});
    }
    return resp;
  });

  return matchShellFallback(req, isManifest).then(cached => {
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

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 跨域请求（如 GitHub Gist API）与本地 API 请求永远直连网络
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // manifest.json / index.html: 带 3.5s 超时回退的 Network-First（网络抖动时不卡白屏，后台仍刷新缓存）
  const isManifest = url.pathname.endsWith('/manifest.json');
  if (isManifest || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')) {
    event.respondWith(networkFirstWithTimeout(req, isManifest));
    return;
  }

  // 带 sha 的二进制数据 (.kbin / .cbin) 与带版本号的 dist/*: Cache-First 永久命中
  if ((url.pathname.includes('/data-bin/') && url.searchParams.has('sha')) ||
      url.pathname.includes('/dist/') ||
      url.pathname.includes('lightweight-charts')) {
    const cacheName = url.pathname.includes('/data-bin/') ? DATA_CACHE : SHELL_CACHE;
    event.respondWith(
      caches.open(cacheName).then(cache =>
        cache.match(req).then(hit => hit || fetch(req).then(resp => {
          if (resp && resp.ok) cache.put(req, resp.clone()).catch(() => {});
          return resp;
        }))
      )
    );
  }
});
