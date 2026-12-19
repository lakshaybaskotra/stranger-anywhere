// Match-latency regression: join->matched and skip->rematch are single
// round-trips server-side; instant pair must not flash 'queued' first.
// Local wrangler dev only; timings are local (no network/Turnstile).
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const PORT = 8797, BASE = `http://127.0.0.1:${PORT}`;
const persistDir = mkdtempSync(join(tmpdir(), 'msa-lat-'));
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : x); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const child = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', '--persist-to', persistDir],
  { cwd: new URL('.', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
for (let i = 0; i < 120; i++) { try { const r = await fetch(BASE + '/api/stats'); if (r.ok) break; } catch {} await sleep(500); }
class C {
  constructor() { this.seq = 0; this.pending = new Map(); this.waiters = []; this.events = [];
    this.dev = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join(''); }
  connect() { return new Promise((res, rej) => {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws`);
    this.ws.onopen = () => res(); this.ws.onerror = () => rej(new Error('ws'));
    this.ws.onmessage = e => { if (e.data === 'pong') return; const m = JSON.parse(e.data);
      if (m.kind === 'ack') { const p = this.pending.get(m.id); if (p) { this.pending.delete(m.id); p(m.result); } return; }
      if (m.kind === 'event') { m.at = performance.now(); this.events.push(m);
        this.waiters = this.waiters.filter(w => !(w.type === m.type && (w.fn(m), true))); } };
  }); }
  call(o) { return new Promise(res => { const id = ++this.seq; this.pending.set(id, res);
    this.ws.send(JSON.stringify({ ...o, id }));
    setTimeout(() => { if (this.pending.delete(id)) res({ ok: false, error: 'timeout' }); }, 8000); }); }
  join(extra = {}) { return this.call({ kind: 'join', clientId: this.clientId || null, ageConfirmed: true,
    rulesAccepted: true, deviceHash: this.dev, prefs: { lang: 'English', vibe: 'Casual', tags: [], region: 'anywhere', country: 'IN' }, ...extra })
    .then(r => { if (r.clientId) this.clientId = r.clientId; return r; }); }
  act(t, extra = {}) { return this.call({ kind: 'action', type: t, ...extra }); }
  wait(type) { const f = this.events.find(e => e.type === type); if (f) return Promise.resolve(f);
    return new Promise((res, rej) => { this.waiters.push({ type, fn: res });
      setTimeout(() => rej(new Error('timeout ' + type)), 8000); }); }
}
try {
  const a = new C(), b = new C(), c = new C();
  await a.connect(); await a.join({ then: 'queue' });
  const qa = await a.wait('queued');
  ok('lone waiter gets queued + position', qa.data.position === 1);
  await b.connect();
  const t0 = performance.now(); const bmP = b.wait('matched');
  await b.join({ then: 'queue' });
  const bm = await bmP, joinMs = bm.at - t0;
  ok('join->matched local < 1000ms', joinMs < 1000, joinMs.toFixed(1) + 'ms');
  ok('instant pair: no queued flash before matched',
    !b.events.some(e => e.type === 'queued' && e.at < bm.at));
  await a.wait('matched');
  await c.connect(); await c.join({ then: 'queue' }); await c.wait('queued');
  a.events = [];
  const t1 = performance.now(); const rmP = a.wait('matched');
  const ack = await a.act('skip', { then: 'queue' });
  const rm = await rmP, skipMs = rm.at - t1;
  ok('skip then:queue ack ok', ack.ok === true, JSON.stringify(ack));
  ok('skip->rematch single round-trip local < 1000ms', skipMs < 1000, skipMs.toFixed(1) + 'ms');
  console.log(`  join->matched ${joinMs.toFixed(1)}ms, skip->rematch ${skipMs.toFixed(1)}ms (local)`);
  a.ws.close(); b.ws.close(); c.ws.close();
} catch (e) { ok('suite completes', false, e.message); }
console.log(`match-latency: ${pass} pass, ${fail} fail`);
try { process.kill(-child.pid, 'SIGKILL'); } catch {}
process.exit(fail ? 1 : 0);
