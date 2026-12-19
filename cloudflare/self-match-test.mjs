// Self-match regression: a lone user (online=1) must never be matched
// with themselves via a second tab/session/ghost on the same device.
// Local wrangler dev only.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const PORT = 8798, BASE = `http://127.0.0.1:${PORT}`;
const persistDir = mkdtempSync(join(tmpdir(), 'msa-self-'));
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : x); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const child = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', '--persist-to', persistDir],
  { cwd: new URL('.', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
for (let i = 0; i < 120; i++) { try { const r = await fetch(BASE + '/api/stats'); if (r.ok) break; } catch {} await sleep(500); }
const stats = async () => (await fetch(BASE + '/api/stats')).json();
class C {
  constructor(dev, tab) { this.seq = 0; this.pending = new Map(); this.events = [];
    this.dev = dev || [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join('');
    this.tab = tab || crypto.randomUUID(); }
  connect() { return new Promise((res, rej) => {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws`);
    this.ws.onopen = () => res(); this.ws.onerror = () => rej(new Error('ws'));
    this.ws.onmessage = e => { if (e.data === 'pong') return; const m = JSON.parse(e.data);
      if (m.kind === 'ack') { const p = this.pending.get(m.id); if (p) { this.pending.delete(m.id); p(m.result); } return; }
      if (m.kind === 'event') this.events.push(m); };
  }); }
  call(o) { return new Promise(res => { const id = ++this.seq; this.pending.set(id, res);
    this.ws.send(JSON.stringify({ ...o, id }));
    setTimeout(() => { if (this.pending.delete(id)) res({ ok: false, error: 'timeout' }); }, 8000); }); }
  join(extra = {}) { return this.call({ kind: 'join', clientId: this.clientId || null, ageConfirmed: true,
    rulesAccepted: true, deviceHash: this.dev, tab: this.tab,
    prefs: { lang: 'English', vibe: 'Casual', tags: [], region: 'anywhere', country: 'IN' }, ...extra })
    .then(r => { if (r.clientId) this.clientId = r.clientId; return r; }); }
  act(t, extra = {}) { return this.call({ kind: 'action', type: t, ...extra }); }
  has(type) { return this.events.some(e => e.type === type); }
}
try {
  // 1. Single user queues: stays Finding, never matched.
  const a = new C(); await a.connect(); await a.join({ then: 'queue' });
  await sleep(2000);
  ok('lone user queued, not matched', a.has('queued') && !a.has('matched'));
  let s = await stats();
  ok('lone user stats online=1 queue=1 rooms=0', s.online === 1 && s.inQueue === 1 && s.rooms === 0, JSON.stringify(s));

  // 2. Second tab, same device + same presence id, new session: no self-match.
  const b = new C(a.dev, a.tab); await b.connect(); await b.join({ then: 'queue' });
  await sleep(2000);
  ok('same-device second tab: neither matched', !a.has('matched') && !b.has('matched'));
  ok('older tab evicted home (session_replaced)', a.has('session_replaced'));
  ok('newest tab queued', b.has('queued'));
  s = await stats();
  ok('after dedupe online=1 queue=1 rooms=0', s.online === 1 && s.inQueue === 1 && s.rooms === 0, JSON.stringify(s));

  // 3. A real different device matches the waiting newest tab.
  const c = new C(); await c.connect(); await c.join({ then: 'queue' });
  await sleep(1000);
  ok('different device matches waiting tab', b.has('matched') && c.has('matched'));
  ok('evicted tab still unmatched', !a.has('matched'));

  // 4. Skip -> requeue cannot land back on own ghost/other tab.
  const b2 = new C(b.dev, b.tab); await b2.connect(); await b2.join({ then: 'queue' });
  await sleep(1500);
  ok('same-device tab during chat: no self-match', !b2.has('matched'));

  // 5. Invite: same device cannot join own invite; different device can.
  const e = new C(); await e.connect(); await e.join();
  const inv = await e.act('create_invite');
  ok('invite created', inv.ok === true && !!inv.code, JSON.stringify(inv));
  const f = new C(e.dev, e.tab); await f.connect(); await f.join();
  const selfJoin = await f.act('join_invite', { code: inv.code });
  await sleep(500);
  ok('same-device invite join refused', selfJoin.ok === false && !e.has('matched') && !f.has('matched'), JSON.stringify(selfJoin));
  const g = new C(); await g.connect(); await g.join();
  const realJoin = await g.act('join_invite', { code: inv.code });
  await sleep(500);
  ok('different-device invite join works', realJoin.ok === true && e.has('matched') && g.has('matched'), JSON.stringify(realJoin));

  for (const x of [a, b, b2, c, e, f, g]) try { x.ws.close(); } catch {}
} catch (e) { ok('suite completes', false, e.message); }
console.log(`self-match: ${pass} pass, ${fail} fail`);
try { process.kill(-child.pid, 'SIGKILL'); } catch {}
process.exit(fail ? 1 : 0);
