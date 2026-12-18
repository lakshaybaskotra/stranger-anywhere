// Queue (5+ clients, odd counts, skip/reconnect rematch), swipe-reply quote
// payload, consent media, consent voice-call signaling, and E2EE
// (ECDH P-256 + AES-GCM) — ciphertext only on the wire. Local wrangler dev.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const persistDir = mkdtempSync(join(tmpdir(), 'msa-queue-'));
const PORT = 8799, BASE = `http://127.0.0.1:${PORT}`;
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
  async join(then) { const r = await this.call({ kind: 'join', clientId: this.clientId || null,
    ageConfirmed: true, rulesAccepted: true, prefs: { lang: 'Any', uiLang: 'en' }, then: then || null });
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
async function newClient(name, queue = true) {
  const c = new Client(name); await c.connect(); await c.join();
  if (queue) await c.act('queue', { prefs: { lang: 'Any', uiLang: 'en' } });
  return c;
}

try {
  for (let i = 0; i < 120; i++) { try { const r = await fetch(BASE + '/api/stats'); if (r.ok) break; } catch {} await sleep(500); }
  const page = await fetch(BASE + '/'); const shell = await page.text();
  const jsPath = (shell.match(/src="(\/app-[a-f0-9]+\.js)"/) || [])[1];
  const cssPath = (shell.match(/href="(\/app-[a-f0-9]+\.css)"/) || [])[1];
  const html = shell + (jsPath ? await (await fetch(BASE + jsPath)).text() : '')
    + (cssPath ? await (await fetch(BASE + cssPath)).text() : '');
  ok('page has swipe-reply + voice call + E2EE', html.includes('attachSwipe') && html.includes('callBtn') && html.includes('End-to-end encrypted'));
  ok('voice call button visible in chat header, not buried in menu', html.indexOf('class="callbtn" id="callBtn"') > html.indexOf('class="topbar"') && html.indexOf('class="callbtn" id="callBtn"') < html.indexOf('id="attachSheet"') && html.includes('callBtnLabel'));
  ok('compact composer: + attach sheet, no bottom Menu, e2ee lock label, home', html.includes('id="attachBtn"') && html.includes('id="attachSheet"') && html.includes('id="photoBtn"') && html.includes('id="videoBtn"') && html.includes('id="sheetCallBtn"') && html.includes('id="e2eeLabel"') && html.includes('id="homeBtn"') && html.includes('id="homeSheetBtn"') && !html.includes('id="menuBtn"') && !html.includes('>Menu<'));
  ok('app-shell: bottom nav Home/Passport only (no duplicate Chat tab), Start is sole primary, online under name, queue icon+elapsed', html.includes('class="bottomnav"') && html.includes('id="navHome"') && !html.includes('id="navChat"') && html.includes('id="startBtn"') && html.includes('id="navPassport"') && html.includes('logotxt') && html.includes('qicon') && html.includes('id="qElapsed"'));
  ok('chat shell redesign: flag avatar, Stranger from, connected pill, More, Skip in composer', html.includes('id="pAvatar"') && html.includes('Stranger from ') && html.includes('id="connPill"') && html.includes('id="moreBtn"') && html.includes('bavatar') && html.indexOf('id="nextBtn"') > html.indexOf('id="composer"'));
  ok('microphone+camera allowed for self only', (page.headers.get('permissions-policy') || '').includes('microphone=(self)') && (page.headers.get('permissions-policy') || '').includes('camera=(self)'));
  ok('video call in header + sheet + stage, share/trust hooks', html.includes('id="videoCallBtn"') && html.includes('id="sheetVideoCallBtn"') && html.includes('id="vStage"') && html.includes('id="shareQ"') && html.includes('End-to-end encrypted</span>'));
  const ice = await (await fetch(BASE + '/api/ice')).json();
  ok('/api/ice returns STUN list + honest relay flag', Array.isArray(ice.iceServers) && JSON.stringify(ice.iceServers).includes('stun:') && ice.relay === false, JSON.stringify(ice));

  // 5 clients: two rooms + one waiting (odd count is honest, not stuck pairs)
  const cs = [];
  for (let i = 0; i < 5; i++) cs.push(await newClient('c' + i));
  await sleep(600);
  let stats = await (await fetch(BASE + '/api/stats')).json();
  ok('5 clients = 2 rooms + 1 waiting', stats.rooms === 2 && stats.inQueue === 1, JSON.stringify(stats));
  const matchedCount = cs.filter(c => c.events.some(e => e.type === 'matched')).length;
  ok('exactly 4 of 5 matched, 1 waiting', matchedCount === 4, 'matched=' + matchedCount);
  const waiter = cs.find(c => !c.events.some(e => e.type === 'matched'));
  const inChat = cs.filter(c => c.events.some(e => e.type === 'matched'));

  // 6th joins -> pairs with waiter immediately
  const sixth = await newClient('c5');
  await waiter.waitEvent('matched'); await sixth.waitEvent('matched');
  stats = await (await fetch(BASE + '/api/stats')).json();
  ok('6th client pairs with waiter (3 rooms, 0 queue)', stats.rooms === 3 && stats.inQueue === 0, JSON.stringify(stats));

  // Skip + requeue rematches with a waiting stranger while other chats run
  const seventh = await newClient('c6'); await sleep(400);
  stats = await (await fetch(BASE + '/api/stats')).json();
  ok('7th waits while 3 chats run', stats.inQueue === 1 && stats.rooms === 3, JSON.stringify(stats));
  const skipper = inChat[0]; skipper.clear(); seventh.clear();
  await skipper.act('skip');
  await skipper.act('queue', { prefs: { lang: 'Any', uiLang: 'en' } });
  await skipper.waitEvent('matched'); await seventh.waitEvent('matched');
  ok('skipper requeue rematches waiting stranger', true);

  // E2EE + quote + media + call on a fresh pair
  for (const c of [...cs, sixth, seventh]) c.close();
  await sleep(6000); // disconnect grace reaps old sessions/queue
  const a = await newClient('A'), b = await newClient('B');
  await a.waitEvent('matched'); await b.waitEvent('matched');
  await Promise.all([a.e2eeStart(), b.e2eeStart()]);
  ok('E2EE key exchange both sides', !!a.key && !!b.key);

  const plain = await a.act('message', { text: 'plaintext canary' });
  ok('plaintext message rejected by server', plain.ok === false && plain.error === 'e2ee_required', JSON.stringify(plain));

  b.clear();
  const secret = 'secret hello — server must not read this';
  const enc = await a.encJSON({ text: secret, quote: { text: 'quoted secret', mine: false } });
  const sent = await a.act('message', { enc });
  const wire = await b.waitEvent('message');
  ok('wire carries ciphertext only', sent.ok && !!wire.enc?.ct && !JSON.stringify(wire).includes('secret'));
  const dec = await b.decJSON(wire.enc);
  ok('partner decrypts text + quote-reply', dec.text === secret && dec.quote.text === 'quoted secret');

  // consent media, encrypted bytes
  const jpeg = Buffer.alloc(400, 7); jpeg[0] = 0xff; jpeg[1] = 0xd8; jpeg[2] = 0xff;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = Buffer.from(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, a.key, jpeg));
  const cipher = Buffer.concat([Buffer.from(iv), ct]);
  const noConsent = await a.act('media_chunk', { seq: 0, total: 1, data: cipher.toString('base64') });
  ok('media without consent rejected', noConsent.ok === false && noConsent.error === 'consent_required');
  b.clear();
  await a.act('media_request', { mime: 'image/jpeg', name: 'photo.jpg', size: cipher.length });
  const mreq = await b.waitEvent('media_requested');
  ok('media request shows kind+size only', mreq.meta.kind === 'image' && mreq.meta.size === cipher.length);
  await b.act('media_decline'); await a.waitEvent('media_declined');
  await sleep(100);
  // B sends encrypted video after A accepts (fresh direction avoids cooldown)
  const mp4 = Buffer.alloc(400, 7); mp4.write('ftyp', 4);
  const iv2 = crypto.getRandomValues(new Uint8Array(12));
  const ct2 = Buffer.from(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv2 }, b.key, mp4));
  const cipher2 = Buffer.concat([Buffer.from(iv2), ct2]);
  a.clear(); b.clear();
  await b.act('media_request', { mime: 'video/mp4', name: 'video.mp4', size: cipher2.length });
  await a.waitEvent('media_requested'); await a.act('media_accept'); await b.waitEvent('media_accepted');
  await b.act('media_chunk', { seq: 0, total: 1, data: cipher2.toString('base64') });
  const chunkEv = await a.waitEvent('media_chunk');
  const gotCipher = Buffer.from(chunkEv.data, 'base64');
  const plainVideo = Buffer.from(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: gotCipher.subarray(0, 12) }, a.key, gotCipher.subarray(12)));
  ok('encrypted video decrypts + magic ok', plainVideo.subarray(4, 8).toString() === 'ftyp');

  // many messages: 25 encrypted in a burst, order preserved, fast
  b.clear(); const t0 = Date.now();
  for (let i = 0; i < 25; i++) await a.act('message', { enc: await a.encJSON({ text: 'burst-' + i, quote: null }) });
  await sleep(500);
  const burst = b.events.filter(e => e.type === 'message');
  let ordered = burst.length === 25;
  for (let i = 0; i < burst.length && ordered; i++)
    ordered = (await b.decJSON(burst[i].data.enc)).text === 'burst-' + i;
  ok('25-message burst ordered + fast (' + (Date.now() - t0) + 'ms)', ordered && Date.now() - t0 < 5000,
    'got ' + burst.length);
  ok('page has fixed-height chat scroller + batched autoscroll',
    html.includes('100dvh') && html.includes('.msgs{') && html.includes('scrollMsgs'));

  // voice call consent + encrypted signaling
  const sigNoConsent = await a.act('call_signal', { signalKind: 'offer', enc: await a.encJSON({ type: 'offer', sdp: 'x'.repeat(50) }) });
  ok('call signal without consent rejected', sigNoConsent.ok === false && sigNoConsent.error === 'consent_required');
  a.clear(); b.clear();
  await a.act('call_request');
  ok('B gets call request', !!(await b.waitEvent('call_requested')));
  await b.act('call_decline');
  ok('decline reaches A', (await a.waitEvent('call_declined')).reason === 'declined');
  const cool = await a.act('call_request');
  ok('call cooldown after decline', cool.ok === false && cool.error === 'cooldown');
  a.clear(); b.clear();
  await b.act('call_request'); await a.waitEvent('call_requested');
  await a.act('call_accept'); await b.waitEvent('call_accepted');
  const offer = { type: 'offer', sdp: 'v=0 fake-sdp-for-signaling-test '.repeat(4) };
  await b.act('call_signal', { signalKind: 'offer', enc: await b.encJSON(offer) });
  const sigWire = await a.waitEvent('call_signal');
  ok('call signaling ciphertext only on wire', !!sigWire.enc?.ct && !JSON.stringify(sigWire).includes('fake-sdp'));
  ok('partner decrypts offer', (await a.decJSON(sigWire.enc)).sdp === offer.sdp);
  await a.act('call_signal', { signalKind: 'ice', enc: await a.encJSON({ candidate: 'candidate:1 udp 1 1.2.3.4 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 }) });
  const iceWire = await b.waitEvent('call_signal');
  ok('ICE relayed encrypted', (await b.decJSON(iceWire.enc)).candidate.includes('candidate:'));
  b.clear();
  await a.act('call_end');
  ok('call end reaches partner', !!(await b.waitEvent('call_ended')));

  // video call: kind travels with consent request, signaling still E2EE
  a.clear(); b.clear();
  await b.act('call_request', { callKind: 'video' });
  const vReq = await a.waitEvent('call_requested');
  ok('video call request carries kind=video', vReq.callKind === 'video', JSON.stringify(vReq));
  await a.act('call_accept'); await b.waitEvent('call_accepted');
  await b.act('call_signal', { signalKind: 'offer', enc: await b.encJSON({ type: 'offer', sdp: 'v=0 video-sdp '.repeat(4) }) });
  const vWire = await a.waitEvent('call_signal');
  ok('video signaling ciphertext only', !!vWire.enc?.ct && !JSON.stringify(vWire).includes('video-sdp'));
  await a.act('call_end'); await b.waitEvent('call_ended');
  ok('video call end reaches partner', true);

  // reconnecting waiter rematches (no spinner forever)
  a.close(); b.close(); await sleep(6000);
  const w = await newClient('W'); await sleep(300);
  const wid = w.clientId; w.close(); await sleep(800);
  const w2 = new Client('W2'); w2.clientId = wid; await w2.connect(); await w2.join('queue');
  const z = await newClient('Z');
  await w2.waitEvent('matched'); await z.waitEvent('matched');
  ok('reconnected waiter pairs with next stranger', true);
  w2.close(); z.close();
} catch (e) {
  fail++; console.log('  FAIL exception', e.message, log.slice(-600));
} finally {
  try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
  await sleep(800);
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
}
console.log(`\nqueue-call-e2ee: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
