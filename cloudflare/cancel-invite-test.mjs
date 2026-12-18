// Queue Cancel + invite copy regression (2026-12-18).
// Bug: Cancel awaited two server acks before show('home'); on a dead
// socket each ack waits out its 10s timeout, so the button looked dead.
// Fix: home first, cleanup fire-and-forget, reconnect intent cleared,
// offline cancel replayed on hello. Invite: visible link + copy icon,
// one-click copy with execCommand fallback.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const persistDir = mkdtempSync(join(tmpdir(), 'msa-cancel-'));
const PORT = 8801, BASE = `http://127.0.0.1:${PORT}`;
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : x); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---- static checks on canonical + built client ---- */
const canon = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const pubDir = new URL('./public/', import.meta.url).pathname;
const jsFile = readdirSync(pubDir).find(f => f.startsWith('app-') && f.endsWith('.js'));
const built = readFileSync(join(pubDir, jsFile), 'utf8');
const shell = readFileSync(join(pubDir, 'index.html'), 'utf8');

const cancelFn = canon.slice(canon.indexOf('function cancelQueueNow'), canon.indexOf("$('cancelQ').onclick"));
ok('cancel goes home before server cleanup',
  cancelFn.indexOf("show('home',true)") > -1 &&
  cancelFn.indexOf("show('home',true)") < cancelFn.indexOf("act('cancel_queue')"), cancelFn);
ok('cancel does not await acks', !/await act\('cancel_/.test(cancelFn));
ok('cancel fires on pointerdown, not click release', canon.includes("addEventListener('pointerdown'") && canon.includes('cancelTapAt'));
ok('cancel home has no rise animation', canon.includes('body.instant .screen.on{animation:none}') && canon.includes("show('home',true)"));
ok('server cleanup deferred past paint', /show\('home',true\);[\s\S]{0,300}setTimeout\(\(\)=>\{Promise\.allSettled/.test(canon));
ok('cancel clears reconnect queue intent', canon.includes('__clearQueueIntent') && built.includes('__clearQueueIntent'));
ok('offline cancel replayed on hello', /hello:d=>\{[^}]*cancelPending/.test(canon));
ok('matched after cancel does not drag user into chat',
  canon.includes("if(!queueWanted&&document.body.dataset.screen==='home'){act('skip');return}"));
ok('invite link input visible in queue row', shell.includes('id="invLink"') && shell.includes('id="invRow"'));
ok('copy icon button present', shell.includes('id="cpInv"') && /cpInv[\s\S]{0,400}<svg/.test(shell));
ok('one-click copy: clipboard + execCommand fallback',
  canon.includes('navigator.clipboard.writeText') && canon.includes("document.execCommand('copy')"));
ok('tapping the link itself copies', canon.includes("$('invLink').onclick=copyInvite"));
ok('copied feedback shown', canon.includes("'Copied ✓'"));

/* ---- live server behaviour ---- */
const child = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', '--persist-to', persistDir],
  { cwd: new URL('.', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = ''; child.stdout.on('data', d => log += d); child.stderr.on('data', d => log += d);

class Client {
  constructor(name) { this.name = name; this.events = []; this.waiters = []; this.seq = 0; this.pending = new Map(); }
  connect() { return new Promise((res, rej) => {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws`);
    this.ws.onopen = () => res(); this.ws.onerror = rej;
    this.ws.onmessage = e => { if (e.data === 'pong') return; const m = JSON.parse(e.data);
      if (m.kind === 'ack') { const p = this.pending.get(m.id); if (p) { this.pending.delete(m.id); p(m.result); } return; }
      if (m.kind === 'event') { this.events.push(m);
        this.waiters = this.waiters.filter(w => !(w.type === m.type && (w.fn(m.data), true))); } };
  }); }
  call(obj) { return new Promise(res => { const id = ++this.seq; this.pending.set(id, res);
    this.ws.send(JSON.stringify({ ...obj, id }));
    setTimeout(() => { if (this.pending.delete(id)) res({ ok: false, error: 'timeout' }); }, 8000); }); }
  async join(then) { const r = await this.call({ kind: 'join', clientId: this.clientId || null,
    ageConfirmed: true, rulesAccepted: true, prefs: { lang: 'Any', uiLang: 'en' }, then: then || null });
    if (r.clientId) this.clientId = r.clientId; return r; }
  act(type, extra = {}) { return this.call({ kind: 'action', type, ...extra }); }
  waitEvent(type, ms = 8000) { const f = this.events.find(e => e.type === type);
    if (f) return Promise.resolve(f.data);
    return new Promise((res, rej) => { this.waiters.push({ type, fn: res });
      setTimeout(() => rej(new Error(this.name + ' timeout ' + type)), ms); }); }
  close() { try { this.ws.close(); } catch {} }
}
async function newClient(name) { const c = new Client(name); await c.connect(); await c.join(); return c; }

try {
  for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/'); if (r.ok) break; } catch {} await sleep(500); }

  // A queues alone, then cancels (what the fixed button sends).
  const a = await newClient('A');
  await a.act('queue', { prefs: { lang: 'Any', uiLang: 'en' } });
  const qa = await a.waitEvent('queued');
  ok('A queued at position 1', qa.position === 1, JSON.stringify(qa));
  const t0 = Date.now();
  const [cq, ci] = await Promise.all([a.act('cancel_queue'), a.act('cancel_invite')]);
  ok('cancel_queue + cancel_invite ack ok', cq.ok && ci.ok, JSON.stringify([cq, ci]));
  ok('cancel acks fast (<2s)', Date.now() - t0 < 2000, (Date.now() - t0) + 'ms');

  // B and C queue: they must match EACH OTHER, not the cancelled A.
  const b = await newClient('B'); const c = await newClient('C');
  await b.act('queue', { prefs: { lang: 'Any', uiLang: 'en' } });
  await c.act('queue', { prefs: { lang: 'Any', uiLang: 'en' } });
  const [mb, mc] = await Promise.all([b.waitEvent('matched'), c.waitEvent('matched')]);
  ok('B and C matched after A cancelled', !!mb && !!mc);
  await sleep(600);
  ok('cancelled A was NOT matched', !a.events.some(e => e.type === 'matched'));

  // Invite: create, cancel, join must fail.
  const host = await newClient('host');
  await host.act('create_invite');
  const inv = await host.waitEvent('invite_created');
  ok('invite code created', /^[0-9A-F]{12}$/.test(inv.code || ''), JSON.stringify(inv));
  const guest = await newClient('guest');
  await host.act('cancel_invite');
  const joinDead = await guest.act('join_invite', { code: inv.code, prefs: { lang: 'Any', uiLang: 'en' } });
  ok('cancelled invite cannot be joined', joinDead.ok === false, JSON.stringify(joinDead));

  // Fresh invite still works end to end.
  host.events = [];
  await host.act('create_invite');
  const inv2 = await host.waitEvent('invite_created');
  const joinOk = await guest.act('join_invite', { code: inv2.code, prefs: { lang: 'Any', uiLang: 'en' } });
  ok('fresh invite joins', joinOk.ok === true, JSON.stringify(joinOk));
  await host.waitEvent('matched');
  ok('host matched via invite', true);

  [a, b, c, host, guest].forEach(x => x.close());
} catch (e) {
  fail++; console.log('  FAIL exception', e.message); console.log(log.slice(-2000));
} finally {
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
}
console.log(`\ncancel-invite: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
