// 版本号由 web/version.json 同步；执行 web-https/bump-version.mjs 会自动更新这里。
const VERSION = '1.0.0';
const CACHE = 'xiaoman-web-' + VERSION;
const FILES = ['./', './index.html', './style.css', './app.js', './harness.js', './manifest.webmanifest', './icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  // 版本清单必须实时读取，不能命中缓存，否则“检查更新”永远看不到新版本。
  if (url.pathname.endsWith('/version.json') || url.port === '4111' || url.pathname.includes('/api/')) return;
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
      if (response.ok && url.origin === self.location.origin) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
      }
      return response;
    }).catch(() => caches.match('./index.html')))
  );
});
