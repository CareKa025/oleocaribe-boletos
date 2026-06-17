/* ═══════════════════════════════════════════════════════════
   OLEOCARIBE — Service Worker
   Estrategia: Cache-First para assets locales,
               Network-First con fallback a caché para CDN.
═══════════════════════════════════════════════════════════ */

const CACHE_NAME = 'oleocaribe-v3';

const LOCAL_ASSETS = [
  './',
  './index.html',
  './app.js',
  './styles.css',
  './manifest.json',
  './icon.svg',
  './icon-maskable.svg',
  './qrcode.min.js',
  './icon-192.png',
  './icon-512.png',
  './icon-180.png',
];

const CDN_ASSETS = [
  'https://cdn.tailwindcss.com',
];

/* ── Install: cachear todo lo posible ── */
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      // Assets locales — obligatorio
      await cache.addAll(LOCAL_ASSETS);

      // CDN — best-effort (puede fallar si no hay internet)
      await Promise.allSettled(
        CDN_ASSETS.map(url =>
          fetch(url, { mode: 'no-cors' })
            .then(res => { if (res) cache.put(url, res); })
            .catch(() => { /* silenciar error de red */ })
        )
      );
    })
  );
  self.skipWaiting();
});

/* ── Activate: limpiar cachés antiguas ── */
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(k => k !== CACHE_NAME)
          .map(k => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

/* ── Fetch: cache-first ── */
self.addEventListener('fetch', event => {
  // Solo interceptar GET
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // Para navegación (HTML), usar network-first con fallback a index.html
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Para todo lo demás: cache-first
  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;

      // No está en caché → intentar red y guardar
      return fetch(event.request)
        .then(res => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then(c => c.put(event.request, clone));
          }
          return res;
        })
        .catch(() => {
          // Sin red ni caché — devolver 503 vacío para no romper la app
          return new Response('', { status: 503, statusText: 'Offline' });
        });
    })
  );
});

/* ── Mensaje de depuración ── */
self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
