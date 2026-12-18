// Emoji reactions: E2EE envelope relay, plaintext refused, toggle-remove,
// no server storage (canary emoji/mid absent from persisted state files).
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const persistDir = mkdtempSync(join(tmpdir(), 'msa-rxn-'));
const PORT = 8801, BASE = `http://127.0.0.1:${PORT}`;
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : x); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const child = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', '--persist-to', persistDir],
  { cwd: new URL('.', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = ''; child.stdout.on('data', d => log += d); child.stderr.on('data', d => log += d);
const b64 = buf => Buffer.from(buf).toString('base64');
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
  async e2eeStart() {
    const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']);
    this.priv = kp.privateKey;
    const jwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
    await this.act('e2ee_key', { pub: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } });
    const partner = await this.waitEvent('e2ee_key');
    const pub = await crypto.subtle.importKey('jwk', partner.pub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    this.key = await crypto.subtle.deriveKey({ name: 'ECDH', public: pub }, this.priv,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async encJSON(obj) { const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key,
      new TextEncoder().encode(JSON.stringify(obj)));
    return { iv: b64(iv), ct: b64(ct) }; }
  async decJSON(enc) { const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Buffer.from(enc.iv, 'base64') }, this.key, Buffer.from(enc.ct, 'base64'));
    return JSON.parse(new TextDecoder().decode(pt)); }
}
try {
  for (let i = 0; i < 120; i++) { try { const r = await fetch(BASE + '/api/stats'); if (r.ok) break; } catch {} await sleep(500); }
  const shell = await (await fetch(BASE + '/')).text();
  const jsPath = (shell.match(/src="(\/app-[a-f0-9]+\.js)"/) || [])[1];
  const js = jsPath ? await (await fetch(BASE + jsPath)).text() : '';
  ok('client ships reaction picker + long-press', js.includes('rxpick') && js.includes('❤️') && js.includes('🔥'));
  const a = new Client('a'), b = new Client('b');
  await a.connect(); await a.join(); await a.act('queue', { prefs: { lang: 'Any', uiLang: 'en' } });
  await b.connect(); await b.join(); await b.act('queue', { prefs: { lang: 'Any', uiLang: 'en' } });
  await Promise.all([a.waitEvent('matched'), b.waitEvent('matched')]);
  await Promise.all([a.e2eeStart(), b.e2eeStart()]);
  const mid = 'canary-mid-' + Math.random().toString(36).slice(2);
  await a.act('message', { enc: await a.encJSON({ text: 'hello', quote: null, mid }) });
  const got = await b.waitEvent('message');
  ok('message carries mid inside ciphertext', (await b.decJSON(got.enc)).mid === mid);
  ok('wire message has no plaintext mid', !JSON.stringify(got).includes(mid));
  b.clear();
  const r1 = await b.act('reaction', { enc: await b.encJSON({ mid, emoji: '🔥' }) });
  const ev = await a.waitEvent('reaction');
  const dec = await a.decJSON(ev.enc);
  ok('reaction relayed encrypted, decrypts to mid+emoji', r1.ok && dec.mid === mid && dec.emoji === '🔥');
  ok('wire reaction has no plaintext emoji/mid', !JSON.stringify(ev).includes('🔥') && !JSON.stringify(ev).includes(mid));
  a.clear();
  await b.act('reaction', { enc: await b.encJSON({ mid, emoji: null }) });
  const ev2 = await a.waitEvent('reaction');
  ok('toggle-remove relayed (emoji null)', (await a.decJSON(ev2.enc)).emoji === null);
  const plain = await b.act('reaction', { emoji: '❤️' });
  ok('plaintext reaction refused', plain.ok === false && plain.error === 'e2ee_required', JSON.stringify(plain));
  const noenc = await b.act('reaction', {});
  ok('reaction without enc refused', noenc.ok === false);
  await sleep(1200); // let any (buggy) persistence flush
  let stored = '';
  const walk = d => { for (const f of readdirSync(d)) { const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (statSync(p).size < 5e6) stored += readFileSync(p).toString('latin1'); } };
  try { walk(persistDir); } catch {}
  ok('canary mid/emoji absent from persisted state', !stored.includes(mid));
  a.close(); b.close();
} catch (e) { fail++; console.log('  FAIL exception', e.message); }
finally { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
console.log(`reaction-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
