/* Stranger Anywhere service worker KILL SWITCH (v3, 2026-12-18).
   v1 broke Safari navigation ("FetchEvent.respondWith ... Returned
   response is null") and the broken worker stayed in control of stuck
   clients, so they never loaded the fixed page or the v2 worker.
   This worker does one job: take over, delete every cache, unregister
   itself, and reload open pages so they come back clean with no service
   worker at all. The page no longer registers a service worker (hashed
   assets are immutable HTTP-cached anyway), so this cannot loop.
   Do NOT add a fetch handler here. If a service worker is ever wanted
   again, ship it under a NEW filename and test Safari navigation first. */
self.addEventListener('install', e => {
  e.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    } catch (err) { /* cache cleanup is best-effort */ }
    try { await self.registration.unregister(); } catch (err) { /* ignore */ }
    try {
      const clients = await self.clients.matchAll({ type: 'window' });
      await Promise.all(clients.map(c => {
        try { return c.navigate(c.url); } catch (err) { return null; }
      }));
    } catch (err) { /* ignore */ }
  })());
});
/* No fetch handler on purpose: nothing is intercepted, ever. */
