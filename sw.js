/* Chat com Matemática: PWA offline, versão de cache isolada do repositório */
const CACHE_NAME = 'chat-matematica-pwa-shell-20261225-680';
const SCOPE = self.registration.scope;
const SHELL = [
  new URL('./', SCOPE).href,
  new URL('./index.html', SCOPE).href,
  new URL('./manifest.webmanifest', SCOPE).href,
  new URL('./icon-192.png', SCOPE).href,
  new URL('./icon-512.png', SCOPE).href,
  new URL('./icon-maskable-512.png', SCOPE).href
];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(k => k.startsWith('chat-matematica-pwa-shell-') && k !== CACHE_NAME)
      .map(k => caches.delete(k))
  )).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(SCOPE)) return;
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).then(response => {
        const isShell = url.pathname === new URL('./', SCOPE).pathname || url.pathname.endsWith('/index.html');
        if (response.ok && isShell) {
          const clone = response.clone();
          event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(
            new URL('./index.html', SCOPE).href, clone
          )));
        }
        return response;
      }).catch(async () =>
        (await caches.match(new URL('./index.html', SCOPE).href)) ||
        (await caches.match(new URL('./', SCOPE).href)) ||
        Response.error()
      )
    );
    return;
  }
  event.respondWith(
    caches.match(request).then(cached => cached || fetch(request).then(response => {
      if (response.ok && (url.pathname.endsWith('.png') || url.pathname.endsWith('.webmanifest'))) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(request, copy)));
      }
      return response;
    }))
  );
});
