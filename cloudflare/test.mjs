// Local end-to-end test: boots `wrangler dev` (miniflare/workerd, fully
// local — no Cloudflare account, nothing deployed) and drives two real
// WebSocket clients through the product rules.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const persistDir = mkdtempSync(join(tmpdir(), 'msa-wrangler-'));

const PORT = 8791;
const BASE = `http://127.0.0.1:${PORT}`;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ', name); }
  else { fail++; console.log('  FAIL', name, extra); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

const child = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', '--var', 'MSA_DEV_COUNTRY:1', '--persist-to', persistDir],
  { cwd: new URL('.', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let bootLog = '';
child.stdout.on('data', d => { bootLog += d; });
child.stderr.on('data', d => { bootLog += d; });

async function waitReady() {
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(BASE + '/api/stats'); if (r.ok) return true; } catch {}
    await sleep(500);
  }
  return false;
}

class Client {
  constructor() { this.events = []; this.waiters = []; this.seq = 0; this.pending = new Map(); }
  connect(devCountry) {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws` + (devCountry ? `?devCountry=${devCountry}` : ''));
      this.ws.onopen = () => res();
      this.ws.onerror = e => rej(new Error('ws error'));
      this.ws.onmessage = e => {
        if (e.data === 'pong') return;
        const m = JSON.parse(e.data);
        if (m.kind === 'ack') { const p = this.pending.get(m.id); if (p) { this.pending.delete(m.id); p(m.result); } return; }
        if (m.kind === 'event') {
          this.events.push(m);
          this.waiters = this.waiters.filter(w => !(w.type === m.type && (w.fn(m.data), true)));
        }
      };
    });
  }
  call(obj) {
    return new Promise(res => {
      const id = ++this.seq; this.pending.set(id, res);
      this.ws.send(JSON.stringify({ ...obj, id }));
      setTimeout(() => { if (this.pending.delete(id)) res({ ok: false, error: 'timeout' }); }, 8000);
    });
  }
  join(prefs, extra = {}) {
    return this.call({ kind: 'join', clientId: this.clientId || null, ageConfirmed: true, rulesAccepted: true, prefs, ...extra })
      .then(r => { if (r.clientId) this.clientId = r.clientId; return r; });
  }
  act(type, extra = {}) { return this.call({ kind: 'action', type, ...extra }); }
  waitEvent(type, ms = 8000) {
    const found = this.events.find(e => e.type === type);
    if (found) return Promise.resolve(found.data);
    return new Promise((res, rej) => {
      const w = { type, fn: res }; this.waiters.push(w);
      setTimeout(() => rej(new Error('timeout waiting ' + type)), ms);
    });
  }
  clear() { this.events = []; }
  close() { try { this.ws.close(); } catch {} }
}

try {
  ok('wrangler dev boots locally', await waitReady(), bootLog.slice(-500));

  const page = await fetch(BASE + '/');
  const html = await page.text();
  ok('page 200 + CSP nonce', page.status === 200 && /script-src 'nonce-/.test(page.headers.get('content-security-policy') || ''));
  ok('page is Stranger Anywhere, WS transport', html.includes('Stranger Anywhere') && html.includes('/api/ws') && !html.includes('EventSource'));
  ok('one-tap start: no 18+ checkbox, affirmation line present',
    !html.includes('id="gate"') && html.includes('By tapping Start you confirm you are 18+'));
  ok('turnstile widget + sitekey in page, CSP allows challenges',
    html.includes('challenges.cloudflare.com/turnstile') && html.includes('0x4AAAAAAG1fSWBpamldK6O7') &&
    (page.headers.get('content-security-policy') || '').includes('https://challenges.cloudflare.com'));

  const flag = await fetch(BASE + '/flags/jp.webp');
  ok('flag image jp.webp served', flag.status === 200 && (flag.headers.get('content-type') || '').includes('webp'));
  const badFlag = await fetch(BASE + '/flags/xx.webp');
  ok('unknown flag 404 (no invented flag)', badFlag.status === 404);
  const statsRes = await fetch(BASE + '/api/stats');
  const stats = await statsRes.json();
  ok('stats endpoint', typeof stats.online === 'number');
  ok('security headers on API response', !!statsRes.headers.get('content-security-policy') &&
    statsRes.headers.get('x-content-type-options') === 'nosniff');
  const icon = await fetch(BASE + '/icon-192.png');
  ok('security headers on static asset', icon.status === 200 &&
    icon.headers.get('x-content-type-options') === 'nosniff' &&
    icon.headers.get('x-frame-options') === 'DENY');
  const notFound = await fetch(BASE + '/definitely-not-here');
  ok('security headers on 404', notFound.status === 404 &&
    notFound.headers.get('x-content-type-options') === 'nosniff');

  // 18+ gate
  const minor = new Client(); await minor.connect();
  const minorJoin = await minor.call({ kind: 'join', ageConfirmed: false, rulesAccepted: true, prefs: {} });
  ok('18+ gate enforced server-side', minorJoin.ok === false && minorJoin.error === 'age_and_rules_required');
  minor.close();

  const a = new Client(), b = new Client();
  await a.connect('IN'); await b.connect('JP');
  const prefsA = { lang: 'English', vibe: 'Casual', tags: ['music'], country: 'IN', region: 'different-country', uiLang: 'en', tz: 330 };
  const prefsB = { lang: 'English', vibe: 'Casual', tags: ['music'], country: 'JP', region: 'different-country', uiLang: 'en', tz: 540 };
  ok('join A', (await a.join(prefsA)).ok === true);
  ok('join B', (await b.join(prefsB)).ok === true);
  await a.act('queue', { prefs: prefsA });
  await b.act('queue', { prefs: prefsB });
  const matchA = await a.waitEvent('matched');
  const matchB = await b.waitEvent('matched');
  ok('A sees partner country JP (flag image source)', matchA.partner.country === 'JP', JSON.stringify(matchA.partner));
  ok('B sees partner country IN', matchB.partner.country === 'IN');
  ok('icebreaker both sides', !!matchA.icebreaker && !!matchB.icebreaker);

  // free speech verbatim
  b.clear();
  const profane = 'damn, ye queue to bahut fast thi — gaali bhi chalegi?';
  const sent = await a.act('message', { text: profane });
  const got = await b.waitEvent('message');
  ok('message verbatim, no censor', sent.ok && got.text === profane);

  // typing
  b.clear(); await a.act('typing', { on: true });
  ok('typing relayed', (await b.waitEvent('typing')).on === true);

  // games consent
  const oneSided = await a.act('game_start', { game: 'wyr' });
  ok('one-sided game_start rejected', oneSided.ok === false && oneSided.error === 'consent_required');
  b.clear(); a.clear();
  await a.act('game_propose', { game: 'wyr' });
  ok('B gets proposal', (await b.waitEvent('game_proposed')).game === 'wyr');
  await b.act('game_accept');
  ok('game opens both sides after accept', !!(await a.waitEvent('game_started')) && !!(await b.waitEvent('game_started')));
  await a.act('game_pick', { game: 'wyr', choice: 0 });
  await b.act('game_pick', { game: 'wyr', choice: 0 });
  const result = await a.waitEvent('game_result');
  ok('game result revealed', result.same === true);

  // media: consent per send (photo/video/audio/file), chunked relay
  const jpegMeta = { mime: 'image/jpeg', name: 'pic.jpg', size: 400 };
  const jpegBuf = Buffer.alloc(400, 7); jpegBuf[0] = 0xff; jpegBuf[1] = 0xd8; jpegBuf[2] = 0xff;
  const chunk = jpegBuf.toString('base64');
  const mp4Buf = Buffer.alloc(400, 7); mp4Buf.write('ftyp', 4);
  const mp4Chunk = mp4Buf.toString('base64');
  const noConsent = await a.act('media_chunk', { seq: 0, total: 1, data: chunk });
  ok('media without consent rejected', noConsent.ok === false && noConsent.error === 'consent_required');
  const exe = await a.act('media_request', { mime: 'application/octet-stream', name: 'evil.exe', size: 100 });
  ok('executable blocked', exe.ok === false && exe.error === 'bad_media');
  const audio = await a.act('media_request', { mime: 'audio/mpeg', name: 'song.mp3', size: 100 });
  ok('audio blocked (photo/video only)', audio.ok === false && audio.error === 'bad_media');
  const doc = await a.act('media_request', { mime: 'application/pdf', name: 'doc.pdf', size: 100 });
  ok('documents blocked (photo/video only)', doc.ok === false && doc.error === 'bad_media');
  const tooBig = await a.act('media_request', { mime: 'video/mp4', name: 'big.mp4', size: 11 * 1024 * 1024 });
  ok('over 10MB blocked', tooBig.ok === false && tooBig.error === 'bad_media');
  a.clear(); b.clear();
  await a.act('media_request', jpegMeta);
  const req = await b.waitEvent('media_requested');
  ok('B gets media request with type+size', req.meta.kind === 'image' && req.meta.size === 400);
  await b.act('media_decline');
  const declined = await a.waitEvent('media_declined');
  ok('decline reaches A, chat continues', declined.reason === 'declined');
  const cool = await a.act('media_request', jpegMeta);
  ok('cooldown after decline', cool.ok === false && cool.error === 'cooldown');
  b.clear();
  await a.act('message', { text: 'chat still works' });
  ok('normal chat after decline', (await b.waitEvent('message')).text === 'chat still works');
  // B sends a video in 2 chunks after A accepts; second send needs fresh consent
  a.clear(); b.clear();
  await b.act('media_request', { mime: 'video/mp4', name: 'clip.mp4', size: 800 });
  const vreq = await a.waitEvent('media_requested');
  ok('video request kind', vreq.meta.kind === 'video');
  await a.act('media_accept');
  ok('B told accepted', !!(await b.waitEvent('media_accepted')));
  const badChunk = await b.act('media_chunk', { seq: 5, total: 2, data: chunk });
  ok('out-of-order chunk rejected', badChunk.ok === false && badChunk.error === 'bad_media');
  a.clear();
  await b.act('media_chunk', { seq: 0, total: 2, data: mp4Chunk });
  const c0 = await a.waitEvent('media_chunk');
  const sent2 = await b.act('media_chunk', { seq: 1, total: 2, data: mp4Chunk });
  ok('video chunks relayed', c0.seq === 0 && c0.meta.mime === 'video/mp4' && sent2.ok && sent2.done === true);
  const second = await b.act('media_chunk', { seq: 0, total: 1, data: chunk });
  ok('second media needs fresh consent', second.ok === false && second.error === 'consent_required');

  // skip + chat again (mutual)
  a.clear(); b.clear();
  await a.act('skip');
  ok('skip ends chat both sides', !!(await a.waitEvent('chat_ended')) && !!(await b.waitEvent('chat_ended')));
  a.clear(); b.clear();
  await a.act('chat_again');
  await b.act('chat_again');
  ok('mutual chat-again rematches', !!(await a.waitEvent('matched')) && !!(await b.waitEvent('matched')));

  // block ends + blocks rematch via chat_again
  await a.act('block');
  await sleep(300);
  const again = await a.act('chat_again');
  ok('chat-again unavailable after block', again.ok === false);
  a.close(); b.close();
  await sleep(500);

  // invite flow + unknown country honesty
  const host = new Client(), guest = new Client();
  await host.connect('XX'); await guest.connect('XX');
  await host.join({ lang: 'Any', country: 'XX', uiLang: 'en' });
  await guest.join({ lang: 'Any', country: 'ZZ', uiLang: 'en' }); // invented code -> XX
  const inv = await host.act('create_invite');
  ok('invite created', inv.ok && !!inv.code);
  host.clear(); guest.clear();
  const joined = await guest.act('join_invite', { code: inv.code, prefs: { lang: 'Any', country: 'ZZ', uiLang: 'en' } });
  const hostMatch = await host.waitEvent('matched');
  ok('invite match, unknown country stays XX', joined.ok && hostMatch.partner.country === 'XX');
  host.close(); guest.close();
} catch (e) {
  fail++; console.log('  FAIL exception', e.message);
} finally {
  try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
  await sleep(1000);
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
