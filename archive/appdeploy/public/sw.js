// Entre nous — service worker minimal (lot UX3).
// Coquille offline + mise en cache des assets statiques.
// REGLE DURE : l'API (/api, dont l'authentification) n'est JAMAIS mise en
// cache et n'est jamais servie depuis le cache — requetes reseau uniquement,
// pour ne jamais servir une reponse perimee ni un etat d'authentification
// obsolete. Les navigations tombent sur la coquille (index.html) hors-ligne.
const CACHE = 'entre-nous-v1';
const SHELL = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // /api : reseau uniquement, jamais de cache (ni lecture, ni ecriture).
  if (url.pathname.startsWith('/api/')) return;
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    // Navigation : reseau d'abord, coquille en cache en repli hors-ligne.
    event.respondWith(
      fetch(request).then((response) => {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put('./index.html', copy)).catch(() => undefined);
        return response;
      }).catch(() => caches.match('./index.html')),
    );
    return;
  }

  // Assets statiques (JS/CSS/images/audio versionnes) : cache-first,
  // mise en cache au fil des visites.
  event.respondWith(
    caches.match(request).then((cached) => cached || fetch(request).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
      }
      return response;
    })),
  );
});
