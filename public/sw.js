const CACHE_NAME = 'ot-tracker-v4';
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './privacy.html',
  './icon-192.png',
  './icon-512.png'
];

function isValidResponseForPath(pathname, res) {
  if (!res || res.status !== 200 || res.type !== 'basic') return false;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const lower = pathname.toLowerCase();

  // Never allow an HTML fallback/error page to poison cached JS, CSS, JSON, or WASM assets
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) {
    return ct.includes('javascript') || ct.includes('ecmascript');
  }
  if (lower.endsWith('.css')) {
    return ct.includes('text/css');
  }
  if (lower.endsWith('.json')) {
    return ct.includes('json');
  }
  if (lower.endsWith('.wasm')) {
    return ct.includes('wasm') || ct.includes('octet-stream');
  }
  if (lower.startsWith('/assets/') || lower.includes('/assets/')) {
    return !ct.includes('text/html');
  }
  return true;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_ASSETS.map((asset) =>
            fetch(asset, { cache: 'no-store' })
              .then((res) => {
                if (res && res.ok) return cache.put(asset, res);
              })
              .catch(() => {})
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames.map((name) => (name !== CACHE_NAME ? caches.delete(name) : null))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never intercept cross-origin requests (Google OAuth, Drive API, fonts)
  if (url.origin !== self.location.origin) return;

  // Never intercept local desktop server origins or internal API endpoints
  const host = url.hostname.toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost' || host.includes('tauri.localhost')) return;
  if (
    url.pathname.includes('/__db__') ||
    url.pathname.includes('/__ota__') ||
    url.pathname.includes('/__exit__') ||
    url.pathname.includes('/__ping__') ||
    url.pathname.includes('/ota/') ||
    url.searchParams.has('_ota') ||
    url.searchParams.has('_ot_recover')
  ) {
    return;
  }

  const isHtmlOrManifest =
    req.mode === 'navigate' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('manifest.json');

  // Network-First with cache: 'no-store' so GitHub Pages max-age=600 never serves stale index.html after an update
  if (isHtmlOrManifest) {
    event.respondWith(
      fetch(req, { cache: 'no-store' })
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return networkRes;
        })
        .catch(() =>
          caches.match(req).then((cached) => cached || caches.match('./index.html'))
        )
    );
    return;
  }

  // Cache-First for Vite content-hashed assets & icons, with strict MIME validation against cache poisoning
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached && isValidResponseForPath(url.pathname, cached)) {
        return cached;
      }
      if (cached) {
        caches.open(CACHE_NAME).then((cache) => cache.delete(req)).catch(() => {});
      }
      return fetch(req)
        .then((networkRes) => {
          if (isValidResponseForPath(url.pathname, networkRes)) {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return networkRes;
        })
        .catch(() => new Response('Offline asset unavailable', { status: 503, statusText: 'Service Unavailable' }));
    })
  );
});
