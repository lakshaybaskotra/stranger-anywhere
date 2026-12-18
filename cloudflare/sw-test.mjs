// Kill-switch service worker test (2026-12-18).
// v1 broke Safari navigation and stuck clients never loaded the fix.
// /sw.js must now: skipWaiting on install; on activate delete ALL caches,
// unregister itself, reload window clients; and NEVER intercept fetch.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert';

const src = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

function harness() {
  const listeners = {};
  const calls = { skipWaiting: 0, unregister: 0, deleted: [], navigated: [] };
  const sandbox = {
    console, URL, Response, Promise,
    location: { origin: 'https://example.test' },
    caches: {
      keys: async () => ['sa-old1', 'sa-old2'],
      delete: async k => { calls.deleted.push(k); return true; },
    },
  };
  sandbox.self = sandbox;
  sandbox.addEventListener = (type, fn) => { listeners[type] = fn; };
  sandbox.skipWaiting = async () => { calls.skipWaiting++; };
  sandbox.registration = { unregister: async () => { calls.unregister++; return true; } };
  sandbox.clients = {
    matchAll: async () => [
      { url: 'https://example.test/', navigate: async u => { calls.navigated.push(u); } },
      { url: 'https://example.test/?x=1', navigate: async u => { calls.navigated.push(u); } },
    ],
    claim: async () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { listeners, calls };
}

let n = 0;
const ok = (name, cond) => { assert(cond, name); console.log('ok -', name); n++; };

const { listeners, calls } = harness();
ok('no fetch handler (nothing intercepted, Safari null bug impossible)', !listeners.fetch);

let waited;
listeners.install({ waitUntil: p => { waited = p; } });
await waited;
ok('install calls skipWaiting', calls.skipWaiting === 1);

listeners.activate({ waitUntil: p => { waited = p; } });
await waited;
ok('activate deletes every cache', calls.deleted.join(',') === 'sa-old1,sa-old2');
ok('activate unregisters itself', calls.unregister === 1);
ok('activate reloads all window clients', calls.navigated.length === 2);

ok('page no longer registers a service worker', !page.includes('serviceWorker.register'));
ok('page cleans up old registrations', page.includes('getRegistrations'));

console.log(`sw-test: ${n}/${n} pass`);
