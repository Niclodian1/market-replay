// sw.js — chanlun-web 离线秒开 Service Worker (Cache-First 静态与不可变 KBIN + Network-First manifest)
const SHELL_CACHE = 'chanlun-shell-20261220t15';
const DATA_CACHE = 'chanlun-kbin-v1';

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon-192.png',
  './dist/main.min.css?v=20261220t15',
  './lightweight-charts-v5.standalone.production.js',
  './dist/core.bundle.js?v=20261220t15',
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

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 跨域请求（如 GitHub Gist API）与本地 API 请求永远直连网络
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // manifest.json / index.html: Network-First (离线回退缓存)
  if (url.pathname.endsWith('/manifest.json') || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')) {
    event.respondWith(
      fetch(req).then(resp => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(SHELL_CACHE).then(c => c.put(req, copy)).catch(() => {});
        }
        return resp;
      }).catch(() => caches.match(req))
    );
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
