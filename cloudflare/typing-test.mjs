// Typing indicator: clearly visible text+dots in 14 languages, fixed-height
// bar (no layout jump), instant relay, off on stop, signal carries no content.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const persistDir = mkdtempSync(join(tmpdir(), 'msa-typing-'));
const PORT = 8807, BASE = `http://127.0.0.1:${PORT}`;
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : x); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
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
  async join() { const r = await this.call({ kind: 'join', clientId: null, ageConfirmed: true,
    rulesAccepted: true, prefs: { lang: 'Any', uiLang: 'en' } });
    if (r.clientId) this.clientId = r.clientId; return r; }
  act(type, extra = {}) { return this.call({ kind: 'action', type, ...extra }); }
  waitEvent(type, ms = 8000) { const f = this.events.find(e => e.type === type);
    if (f) return Promise.resolve(f.data);
    return new Promise((res, rej) => { this.waiters.push({ type, fn: res });
      setTimeout(() => rej(new Error(this.name + ' timeout ' + type)), ms); }); }
  clear() { this.events = []; }
  close() { try { this.ws.close(); } catch {} }
}
try {
  // Source-level: 14 languages + fixed bar + auto-expire + clear on message
  const src = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const dict = src.match(/const TYPING_STR=\{([^}]+)\}/)[1];
  ok('typing text in 14 languages', (dict.match(/:/g) || []).length === 14, dict);
  ok('visible text + animated dots in markup', src.includes('id="typingText"') && src.includes('class="tdots"'));
  ok('fixed-height bar, visibility toggle (no layout jump)',
    /\.typingbar\{flex:none;height:36px/.test(src) && src.includes('.typing.on{visibility:visible'));
  ok('auto-expires if off never arrives', src.includes('_typingOff=setTimeout'));
  ok('clears on incoming message', /message:async d=>\{clearTimeout\(window\._typingOff\);\$\('typing'\)\.classList\.remove\('on'\)/.test(src));
  ok('sender clears instantly when input emptied', src.includes("if(!$('mInput').value.trim())"));
  ok('queue: animated Two Dots + bouncing dots', src.includes('class="qdot"') && src.includes('class="qdots"') && src.includes('@keyframes qbob'));
  ok('queue: Global pill with real online count', src.includes('Global · <span class="onlineN">'));
  ok('queue: tappable prefs pill', src.includes('id="qPrefs"') && src.includes("$('qPrefs').onclick"));
  ok('queue: drifting flags/stamps + progress pulse', src.includes('class="qbg"') && src.includes('qstamp') && src.includes('class="qprogress"') && src.includes('@keyframes qdrift'));
  ok('queue: alive eyes/smile animation', src.includes('@keyframes qalive') && src.includes('class="qsmile"'));
  ok('queue: position + elapsed + cancel present', src.includes('id="qPos"') && src.includes('id="qElapsed"') && src.includes('id="cancelQ"'));

  for (let i = 0; i < 120; i++) { try { const r = await fetch(BASE + '/api/stats'); if (r.ok) break; } catch {} await sleep(500); }
  const shell = await (await fetch(BASE + '/')).text();
  const jsPath = (shell.match(/src="(\/app-[a-f0-9]+\.js)"/) || [])[1];
  const js = jsPath ? await (await fetch(BASE + jsPath)).text() : '';
  ok('live bundle ships typing text', js.includes('Stranger is typing') && js.includes('Ajnabi likh raha hai'));

  const a = new Client('a'), b = new Client('b');
  await a.connect(); await a.join(); await a.act('queue', { prefs: { lang: 'Any', uiLang: 'en' } });
  await b.connect(); await b.join(); await b.act('queue', { prefs: { lang: 'Any', uiLang: 'en' } });
  await Promise.all([a.waitEvent('matched'), b.waitEvent('matched')]);
  b.clear();
  const t0 = Date.now();
  const onP = b.waitEvent('typing');
  await a.act('typing', { on: true });
  const on = await onP;
  ok('typing-on relayed instantly (<1s local)', on.on === true && Date.now() - t0 < 1000, String(Date.now() - t0));
  ok('typing signal carries no content', Object.keys(on).length === 1 && 'on' in on, JSON.stringify(on));
  b.clear();
  const offP = b.waitEvent('typing');
  await a.act('typing', { on: false });
  ok('typing-off relayed on stop', (await offP).on === false);
  a.close(); b.close();
} catch (e) { fail++; console.log('  FAIL exception', e.message, log.slice(-400)); }
finally { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
console.log(`typing-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
