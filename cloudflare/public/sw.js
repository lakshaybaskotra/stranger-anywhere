/* Stranger Anywhere service worker: static shell only.
   NEVER caches /api, websockets, messages or media — chats stay ephemeral.
   Hashed app assets + flags: cache-first (immutable). Page: network-first. */
const CACHE = 'sa-a8ee6f8cbb';
self.addEventListener('install', e => { self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin ||
      url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then(r => {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put('/', copy)).catch(() => {});
      return r;
    }).catch(() => caches.match('/')));
    return;
  }
  if (/^\/app-[a-f0-9]+\.(js|css)$/.test(url.pathname) ||
      url.pathname.startsWith('/flags/') ||
      /^\/icon-.*\.png$/.test(url.pathname)) {
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {}); }
      return r;
    })));
  }
});
