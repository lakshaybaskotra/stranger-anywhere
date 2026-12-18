// Exact online count: 1/2/3 browsers joining/leaving, tab+queue dedupe,
// leave beacon, stale expiry. Local wrangler dev only.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const persistDir = mkdtempSync(join(tmpdir(), 'msa-presence-'));
const PORT = 8797, BASE = `http://127.0.0.1:${PORT}`;
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : x); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const child = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', '--persist-to', persistDir],
  { cwd: new URL('.', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = ''; child.stdout.on('data', d => log += d); child.stderr.on('data', d => log += d);
const presence = async (tab, leave) => (await (await fetch(BASE + '/api/presence', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ tab, leave: !!leave }) })).json()).online;
const stats = async () => (await (await fetch(BASE + '/api/stats')).json()).online;
function joinWs(tab) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws`);
    ws.onerror = rej;
    ws.onopen = () => ws.send(JSON.stringify({ kind: 'join', id: 1, clientId: null,
      ageConfirmed: true, rulesAccepted: true, prefs: {}, tab, then: 'queue' }));
    ws.onmessage = e => { const m = JSON.parse(e.data);
      if (m.kind === 'ack') res({ ws, result: m.result }); };
  });
}
try {
  for (let i = 0; i < 120 && !(await fetch(BASE + '/api/stats').then(r => r.ok).catch(() => false)); i++) await sleep(500);
  const A = crypto.randomUUID(), B = crypto.randomUUID(), C = crypto.randomUUID();
  ok('0 online at start', await stats() === 0);
  ok('1 browser landing = 1', await presence(A) === 1);
  ok('same browser second tab (same presence id) still 1', await presence(A) === 1);
  ok('2 browsers = 2', await presence(B) === 2);
  ok('3 browsers = 3', await presence(C) === 3);
  ok('leave beacon drops instantly to 2', await presence(C, true) === 2);
  // A joins queue: landing heartbeat + socket must count once, not twice
  const a = await joinWs(A);
  ok('join A ok', a.result.ok === true, JSON.stringify(a.result));
  ok('A queued + B landing = exactly 2 (no tab+queue double)', await stats() === 2, 'got ' + await stats());
  const b = await joinWs(B);
  ok('both queued/matched = exactly 2', await stats() === 2, 'got ' + await stats());
  ok('C landing again = 3', await presence(C) === 3);
  a.ws.close(); b.ws.close();
  await sleep(700);
  // sockets gone; A/B heartbeats still fresh (their tabs are "open"), C fresh
  ok('after socket close, fresh heartbeats = 3', await stats() === 3, 'got ' + await stats());
  await presence(A, true); await presence(B, true);
  ok('A+B leave = 1 (only C)', await stats() === 1, 'got ' + await stats());
  await presence(C, true);
  ok('all leave = 0', await stats() === 0);
} finally {
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  console.log(`presence: ${pass} pass, ${fail} fail`);
  if (fail) console.log(log.slice(-800));
  process.exit(fail ? 1 : 0);
}
