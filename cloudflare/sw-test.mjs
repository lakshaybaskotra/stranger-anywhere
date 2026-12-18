// Service worker regression test (Safari "Returned response is null").
// Mocks self/caches/fetch and asserts respondWith ALWAYS resolves to a
// real Response — navigation offline + empty cache included.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert';

const src = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
  .replace('__CACHE__', 'sa-test');

function harness({ fetchImpl, cacheHit = null }) {
  const listeners = {};
  const store = new Map();
  if (cacheHit) store.set('/', cacheHit);
  const sandbox = {
    console, URL, Response, Promise,
    location: { origin: 'https://example.test' },
    fetch: fetchImpl,
    caches: {
      open: async () => ({ put: async (k, v) => store.set(typeof k === 'string' ? k : k.url, v) }),
      match: async k => store.get(typeof k === 'string' ? k : k.url),
      keys: async () => [...store.keys()],
      delete: async k => store.delete(k),
    },
  };
  sandbox.self = sandbox;
  sandbox.addEventListener = (type, fn) => { listeners[type] = fn; };
  sandbox.skipWaiting = async () => {};
  sandbox.clients = { claim: async () => {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return listeners;
}
function fireFetch(listeners, request) {
  let responded = null;
  listeners.fetch({ request, respondWith: p => { responded = p; } });
  return responded;
}
const navReq = { method: 'GET', mode: 'navigate', url: 'https://example.test/' };
let n = 0;
const ok = (name, cond) => { assert(cond, name); console.log('ok -', name); n++; };

// 1. Navigation, network OK -> network response
{
  const l = harness({ fetchImpl: async () => new Response('<html>live</html>', { status: 200 }) });
  const r = await fireFetch(l, navReq);
  ok('nav network ok returns 200 Response', r instanceof Response && r.status === 200);
}
// 2. THE BUG: navigation, network fails, cache EMPTY -> must not be null/undefined
{
  const l = harness({ fetchImpl: async () => { throw new Error('offline'); } });
  const r = await fireFetch(l, navReq);
  ok('nav offline + empty cache returns real Response (not null)', r instanceof Response);
  ok('nav offline fallback is 503 reload page', r.status === 503 && (await r.text()).includes('Reload'));
}
// 3. Navigation, network fails, cache has shell -> cached shell
{
  const l = harness({
    fetchImpl: async () => { throw new Error('offline'); },
    cacheHit: new Response('<html>cached</html>', { status: 200 }),
  });
  const r = await fireFetch(l, navReq);
  ok('nav offline serves cached shell', r instanceof Response && (await r.text()).includes('cached'));
}
// 4. Navigation, fetch resolves undefined (weird Safari path) -> still a Response
{
  const l = harness({ fetchImpl: async () => undefined });
  const r = await fireFetch(l, navReq);
  ok('nav fetch undefined still returns Response', r instanceof Response);
}
// 5. Asset, network fails, no cache -> 504 Response, not null
{
  const l = harness({ fetchImpl: async () => { throw new Error('offline'); } });
  const r = await fireFetch(l, { method: 'GET', mode: 'cors', url: 'https://example.test/app-abc123.js' });
  ok('asset offline returns 504 Response', r instanceof Response && r.status === 504);
}
// 6. API requests are never intercepted
{
  const l = harness({ fetchImpl: async () => new Response('{}') });
  const r = fireFetch(l, { method: 'GET', mode: 'cors', url: 'https://example.test/api/me' });
  ok('/api not intercepted', r === null);
}
// 7. Non-GET never intercepted
{
  const l = harness({ fetchImpl: async () => new Response('{}') });
  const r = fireFetch(l, { method: 'POST', mode: 'cors', url: 'https://example.test/' });
  ok('POST not intercepted', r === null);
}
console.log(`sw-test: ${n}/${n} pass`);
