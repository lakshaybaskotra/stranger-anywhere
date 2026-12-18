/* Stranger Anywhere service worker v2: static shell only.
   NEVER caches /api, websockets, messages or media — chats stay ephemeral.
   Hashed app assets + flags: cache-first (immutable). Page: network-first.
   v2 fix (Safari "Returned response is null"): respondWith must ALWAYS
   resolve to a real Response. v1's navigation fallback was
   caches.match('/'), which is undefined when the cache is empty, and
   Safari turned that into a hard error page. Every path below now ends
   in a Response, even fully offline with an empty cache. */
const CACHE = 'sa-c6e31ad034';
self.addEventListener('install', e => { e.waitUntil(self.skipWaiting()); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .catch(() => {})
    .then(() => self.clients.claim())
    .catch(() => {}));
});
self.addEventListener('message', e => {
  if (e.data === 'SKIP_WAITING') self.skipWaiting();
});
function offlinePage() {
  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Stranger Anywhere</title>' +
    '<body style="font-family:system-ui,sans-serif;text-align:center;padding:3rem 1rem">' +
    '<h1>Stranger Anywhere</h1><p>Connection hiccup — tap reload.</p>' +
    '<p><button onclick="location.reload()" style="font-size:1.1rem;padding:.7rem 1.6rem;border-radius:999px">Reload</button></p>' +
    '<script>setTimeout(()=>location.reload(),2500)</' + 'script></body>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
async function navigation(request) {
  try {
    const r = await fetch(request);
    if (r && r.ok) {
      try {
        const copy = r.clone();
        const c = await caches.open(CACHE);
        await c.put('/', copy);
      } catch (err) { /* caching is best-effort, never break navigation */ }
    }
    if (r) return r;
  } catch (err) { /* fall through to cache / offline page */ }
  try {
    const hit = await caches.match('/');
    if (hit) return hit;
  } catch (err) { /* fall through */ }
  return offlinePage();
}
async function cacheFirst(request) {
  try {
    const hit = await caches.match(request);
    if (hit) return hit;
  } catch (err) { /* fall through to network */ }
  try {
    const r = await fetch(request);
    if (r && r.ok) {
      try {
        const copy = r.clone();
        const c = await caches.open(CACHE);
        await c.put(request, copy);
      } catch (err) { /* best-effort */ }
    }
    if (r) return r;
  } catch (err) { /* fall through */ }
  return new Response('', { status: 504, statusText: 'Gateway Timeout' });
}
self.addEventListener('fetch', e => {
  let url;
  try { url = new URL(e.request.url); } catch (err) { return; }
  if (e.request.method !== 'GET' || url.origin !== location.origin ||
      url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(navigation(e.request));
    return;
  }
  if (/^\/app-[a-f0-9]+\.(js|css)$/.test(url.pathname) ||
      url.pathname.startsWith('/flags/') ||
      /^\/icon-.*\.png$/.test(url.pathname)) {
    e.respondWith(cacheFirst(e.request));
  }
});
