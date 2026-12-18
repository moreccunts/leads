/* Service worker de Prospectos.
   Cache-first para los archivos propios: la app abre sin conexión.
   IMPORTANTE: cada vez que cambies cualquier archivo, subí CACHE_VERSION.
   Así el navegador detecta un sw.js distinto, baja todo de nuevo y borra el cache viejo. */

const CACHE_VERSION = 'v1';
const CACHE_NAME = `prospectos-${CACHE_VERSION}`;

// Rutas relativas a la ubicación de sw.js (funciona en GitHub Pages bajo /<repo>/).
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    // cache: 'reload' evita que el cache HTTP del navegador nos dé archivos viejos
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(ASSETS.map(url => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k.startsWith('prospectos-') && k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(cached => {
      if (cached) return cached;
      return fetch(req).catch(() => {
        // Sin conexión y sin cache: para navegaciones devolvemos la app igual.
        if (req.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      });
    })
  );
});
