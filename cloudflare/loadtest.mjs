// Local load test: N concurrent WS clients join, queue, match, exchange
// messages against `wrangler dev` (miniflare/workerd on this machine).
// LOCAL numbers only — a laptop/VM is not Cloudflare's edge. Use to find
// code bottlenecks (quadratic scans, per-message storage writes), not to
// claim production capacity.
// Usage: node loadtest.mjs [clients=400] [msgsPerClient=5]
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const N = Number(process.argv[2] || 400);
const MSGS = Number(process.argv[3] || 5);
const PORT = 8791;
const langs = ['English', 'Hindi', 'Spanish', 'Any'];
const countries = ['IN', 'JP', 'BR', 'US', 'DE', 'ID'];

const proc = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--var', 'MSA_DEV_COUNTRY:1', '--var', 'MAX_PER_IP:100000', '--var', 'JOIN_PER_MIN:100000', '--persist-to', '/tmp/msa-loadtest-' + Date.now()],
  { cwd: new URL('.', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'pipe'] });
let bootLog = '';
proc.stdout.on('data', d => { bootLog += d; });
proc.stderr.on('data', d => { bootLog += d; });

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitBoot() {
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/stats`); if (r.ok) return; } catch {}
    await sleep(500);
  }
  throw new Error('wrangler dev did not boot:\n' + bootLog.slice(-2000));
}

function client(i) {
  return new Promise(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws?devCountry=${countries[i % countries.length]}`);
    const c = { i, ws, seq: 0, pending: new Map(), matchedAt: 0, received: 0, errors: 0, queueAt: 0 };
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.kind === 'ack') { const r = c.pending.get(m.id); if (r) { c.pending.delete(m.id); r(m.result || {}); } }
      else if (m.kind === 'event' && m.type === 'matched') c.matchedAt = Date.now();
      else if (m.kind === 'event' && m.type === 'message') c.received++;
    });
    ws.on('error', () => { c.errors++; });
    c.call = obj => new Promise(r => {
      const id = ++c.seq; c.pending.set(id, r);
      ws.send(JSON.stringify({ ...obj, id }));
      setTimeout(() => { if (c.pending.delete(id)) r({ ok: false, error: 'timeout' }); }, 15000);
    });
    ws.on('open', () => resolve(c));
    ws.on('error', () => resolve(c));
  });
}

const pct = (arr, q) => arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * q))] : null;

try {
  await waitBoot();
  const t0 = Date.now();
  const clients = [];
  for (let i = 0; i < N; i += 100) {
    clients.push(...await Promise.all(Array.from({ length: Math.min(100, N - i) }, (_, k) => client(i + k))));
  }
  const connectMs = Date.now() - t0;

  const joinResults = await Promise.all(clients.map(c => c.call({
    kind: 'join', ageConfirmed: true, rulesAccepted: true,
    prefs: { lang: langs[c.i % langs.length], vibe: 'Any', tags: ['music'], region: 'anywhere' },
  })));
  const joined = joinResults.filter(r => r.ok).length;

  const tq = Date.now();
  clients.forEach(c => { c.queueAt = tq; });
  await Promise.all(clients.map(c => c.call({ kind: 'action', type: 'queue' })));
  // wait for matches to settle
  for (let i = 0; i < 40 && clients.filter(c => c.matchedAt).length < N - 1; i++) await sleep(250);
  const matched = clients.filter(c => c.matchedAt);
  const lat = matched.map(c => c.matchedAt - tq).sort((a, b) => a - b);

  const tm = Date.now();
  let sendOk = 0, sendErr = 0;
  await Promise.all(clients.map(async c => {
    for (let k = 0; k < MSGS; k++) {
      const r = await c.call({ kind: 'action', type: 'message', text: `hello from ${c.i} #${k}` });
      if (r.ok) sendOk++; else sendErr++;
    }
  }));
  const msgMs = Date.now() - tm;
  await sleep(500);
  const received = clients.reduce((a, c) => a + c.received, 0);
  const stats = await (await fetch(`http://127.0.0.1:${PORT}/api/stats`)).json();

  console.log(JSON.stringify({
    label: 'LOCAL wrangler dev (miniflare/workerd), not Cloudflare edge',
    clients: N, connectMs, joined, matched: matched.length,
    matchLatencyMs: { p50: pct(lat, 0.5), p95: pct(lat, 0.95), max: lat[lat.length - 1] || null },
    messagesSentOk: sendOk, messagesSendErrors: sendErr, messagesReceived: received,
    messagePhaseMs: msgMs,
    ackedMessagesPerSec: Math.round(sendOk / (msgMs / 1000)),
    stats,
  }, null, 2));
  clients.forEach(c => { try { c.ws.close(); } catch {} });
} finally {
  proc.kill('SIGTERM');
  setTimeout(() => process.exit(0), 500);
}
