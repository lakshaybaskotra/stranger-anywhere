// End-to-end simulation: spawns the server, connects scripted clients over
// real HTTP + SSE, and proves matching, chat, safety, games, chat-again,
// social-swap, block, preference matching and the anyone-fallback.
'use strict';
const { spawn } = require('child_process');

const PORT = 3199;
const BASE = `http://localhost:${PORT}`;
let passed = 0, failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ FAIL: ${name} ${extra}`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

let clientSeq = 0;
class Client {
  constructor(name) { this.name = name; this.events = []; this.waiters = [];
    this.deviceHash = (++clientSeq).toString(16).padStart(2, '0').repeat(32); }
  async join(prefs, headers = {}) {
    // Country is locked to the edge header (TRUST_PROXY test server), never
    // the self-declared picker; simulate the edge from prefs.country.
    const edge = prefs && prefs.country ? { 'cf-ipcountry': prefs.country } : {};
    const r = await fetch(BASE + '/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json', ...edge, ...headers },
      body: JSON.stringify({ ageConfirmed: true, rulesAccepted: true, prefs, deviceHash: this.deviceHash }) });
    const j = await r.json();
    this.id = j.clientId;
    this.ticket = j.sseTicket;
    const res = await fetch(`${BASE}/api/events?ticket=${this.ticket}`);
    this.reader = res.body.getReader();
    (async () => {
      const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { done, value } = await this.reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(chunk), da = /^data: (.+)$/m.exec(chunk);
          if (ev && da) this.push(ev[1], JSON.parse(da[1]));
        }
      }
    })().catch(() => {});
    await this.waitFor('hello');
    return this;
  }
  push(type, data) {
    if (type === 'message' && data && data.enc) {
      try { data = { ...data, text: JSON.parse(Buffer.from(data.enc.ct, 'base64').toString('utf8')).text }; } catch {}
    }
    const ev = { type, data, consumed: false };
    this.events.push(ev);
    this.waiters = this.waiters.filter(w => {
      if (w.type === type) { ev.consumed = true; w.resolve(data); return false; }
      return true;
    });
  }
  waitFor(type, timeout = 6000) {
    const existing = this.events.find(e => e.type === type && !e.consumed);
    if (existing) { existing.consumed = true; return Promise.resolve(existing.data); }
    return new Promise((resolve, reject) => {
      const w = { type, resolve: d => { clearTimeout(t); resolve(d); return true; } };
      const t = setTimeout(() => reject(new Error(`${this.name}: timeout waiting for ${type}`)), timeout);
      this.waiters.push(w);
    });
  }
  seen(type) { return this.events.some(e => e.type === type); }
  async reconnect() {
    const r = await fetch(BASE + '/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: this.id, ageConfirmed: true, rulesAccepted: true, prefs: {}, deviceHash: this.deviceHash }) });
    const j = await r.json();
    const res = await fetch(`${BASE}/api/events?ticket=${j.sseTicket}`);
    this.reader = res.body.getReader();
    (async () => {
      const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { done, value } = await this.reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(chunk), da = /^data: (.+)$/m.exec(chunk);
          if (ev && da) this.push(ev[1], JSON.parse(da[1]));
        }
      }
    })().catch(() => {});
    await this.waitFor('hello');
    const rotated = j.resumed === true && j.clientId !== this.id;
    this.id = j.clientId; this.ticket = j.sseTicket;
    return rotated;
  }
  async act(type, extra = {}) {
    if (type === 'message' && typeof extra.text === 'string') {
      const ct = Buffer.from(JSON.stringify({ text: extra.text }), 'utf8').toString('base64');
      extra = { enc: { iv: 'AAAAAAAAAAAAAAAA', ct } };
    }
    const r = await fetch(BASE + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: this.id, type, ...extra }) });
    return r.json();
  }
}

(async () => {
  const server = spawn('node', ['server.js'], { cwd: __dirname,
    env: { ...process.env, PORT: String(PORT),
      AJNABI_GAME_PROPOSAL_MS: '2500', AJNABI_GAME_COOLDOWN_MS: '1800',
      // rate limits themselves are covered by security-test.js; this suite
      // joins many clients, so lift the per-IP caps here.
      AJNABI_RATE_JOIN: '1000', AJNABI_RATE_ACTION: '100000', TRUST_PROXY: '1', // simulate Cloudflare edge country header
      AJNABI_IDLE_CLIENT_MS: '2500' } });
  let serverLog = '';
  server.stdout.on('data', d => { serverLog += d; process.stdout.write('[server] ' + d); });
  server.stderr.on('data', d => { serverLog += d; });
  await sleep(600);
  try {
    console.log('— age/rules gate —');
    const bad = await fetch(BASE + '/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefs: {} }) });
    check('join without 18+/rules is rejected (400)', bad.status === 400);

    console.log('— preference match + chat —');
    const prefsA = { lang: 'Hinglish', vibe: 'Funny', tags: ['cricket', 'memes'], country: 'IN' };
    const a = await new Client('A').join(prefsA);
    const b = await new Client('B').join({ lang: 'Hinglish', vibe: 'Funny', tags: ['cricket'], country: 'AE' });
    await a.act('queue', { prefs: prefsA });
    await b.act('queue', {});
    const [ma, mb] = await Promise.all([a.waitFor('matched'), b.waitFor('matched')]);
    check('A and B matched', !!ma && !!mb);
    check('match kind = preference', ma.kind === 'preference' && mb.kind === 'preference', JSON.stringify(ma.kind));
    check('shared tag cricket reported', ma.sharedTags.includes('cricket'));
    check('partner country from edge header (AE for A)', ma.partner.country === 'AE');
    check('both parties told the other\'s country on match (AE/IN)', ma.partner.country === 'AE' && mb.partner.country === 'IN');
    check('both see same icebreaker', ma.icebreaker === mb.icebreaker && ma.icebreaker.length > 5);

    await a.act('message', { text: 'Hello ajnabi!' });
    check('message A->B delivered', (await b.waitFor('message')).text === 'Hello ajnabi!');
    await b.act('message', { text: 'Hello hello, kya haal?' });
    check('message B->A delivered', (await a.waitFor('message')).text === 'Hello hello, kya haal?');

    await a.act('typing', { on: true });
    check('typing indicator A->B', (await b.waitFor('typing')).on === true);

    console.log('— free speech: no filter, no redaction, verbatim delivery —');
    const contactMsg = 'call me 98765 43210 or mail me at x@y.com see https://example.com/page';
    const r1 = await a.act('message', { text: contactMsg });
    const gotB = await b.waitFor('message');
    check('phone/email/link delivered exactly as written', gotB.text === contactMsg && r1.delivered === true, gotB.text);
    check('contact hint is client-side now (server sees ciphertext only)', !a.seen('notice'));
    const profane = 'yeh kya bakwaas hai, fuck this shit, gaali allowed hai yahan';
    await a.act('message', { text: profane });
    check('profane message delivered verbatim (no profanity filter)', (await b.waitFor('message')).text === profane);
    const longMsg = 'x'.repeat(5000);
    await b.act('message', { text: longMsg });
    check('long message (5000 chars) delivered whole', (await a.waitFor('message')).text === longMsg);

    console.log('— social-swap gate (locked early) —');
    const locked = await a.act('social_offer', { platform: 'Instagram', handle: '@too.early' });
    check('social swap locked before 10 messages / 1 game', locked.ok === false && locked.error === 'social_locked');
    check('partner not notified of locked offer', !b.seen('social_requested'));

    console.log('— icebreaker refresh —');
    await sleep(3100); // icebreaker cooldown is 3s from room creation window
    await b.act('icebreaker_new');
    const [ia, ib] = await Promise.all([a.waitFor('icebreaker'), b.waitFor('icebreaker')]);
    check('new icebreaker pushed to both, same text', ia.text === ib.text && ia.text !== ma.icebreaker);

    console.log('— games: mutual consent only —');
    const oneSided = await a.act('game_start', { game: 'wyr' });
    check('one-sided game_start rejected by server', oneSided.ok === false && oneSided.error === 'consent_required');
    const pickNoConsent = await a.act('game_pick', { game: 'wyr', choice: 0 });
    check('game_pick without consent rejected by server', pickNoConsent.ok === false && pickNoConsent.error === 'consent_required');
    check('no game opened for anyone without consent', !a.seen('game_started') && !b.seen('game_started'));

    const prop1 = await a.act('game_propose', { game: 'wyr' });
    const gp = await b.waitFor('game_proposed');
    check('proposal reaches partner, game not open yet', prop1.ok === true && gp.game === 'wyr' && !b.seen('game_started'));
    check('proposer told waiting for accept', (await a.waitFor('game_proposal_sent')).game === 'wyr');
    await a.act('message', { text: 'game kheloge? chat bhi chal rahi hai' });
    check('chat flows normally while proposal pending', (await b.waitFor('message')).text.includes('chat bhi'));
    const pickPending = await b.act('game_pick', { game: 'wyr', choice: 1 });
    check('pick during pending proposal still rejected', pickPending.ok === false && pickPending.error === 'consent_required');

    await b.act('game_decline');
    const dec = await a.waitFor('game_declined');
    check('decline closes proposal, proposer quietly told', dec.reason === 'declined' && !a.seen('game_started'));
    await b.act('message', { text: 'nahi, bas baat karte hain' });
    check('normal chat continues after decline', (await a.waitFor('message')).text.includes('baat karte'));
    const tooSoon = await a.act('game_propose', { game: 'wyr' });
    check('re-propose during cooldown rejected (server-enforced)', tooSoon.ok === false && tooSoon.error === 'cooldown');
    await sleep(2000); // cooldown (1.8s in test config) clears

    await a.act('game_propose', { game: 'wyr' });
    await b.waitFor('game_proposed');
    await a.waitFor('game_proposal_sent');
    await b.act('game_accept');
    const [gsa, gs] = await Promise.all([a.waitFor('game_started'), b.waitFor('game_started')]);
    check('accept opens WYR on BOTH sides with a question',
      Array.isArray(gs.question) && gs.question.length === 2 && gsa.round === gs.round);
    await a.act('game_pick', { game: 'wyr', choice: 0 });
    check('B told A picked (but not what)', !!(await b.waitFor('game_partner_picked')));
    check('no WYR result before both pick', !b.seen('game_result'));
    await b.act('game_pick', { game: 'wyr', choice: 1 });
    const [wra, wrb] = await Promise.all([a.waitFor('game_result'), b.waitFor('game_result')]);
    check('WYR revealed together, mirrored picks', wra.yourPick === 0 && wra.theirPick === 1 && wrb.yourPick === 1);

    const pickAfter = await a.act('game_pick', { game: 'wyr', choice: 0 });
    check('after round ends, pick needs fresh consent', pickAfter.ok === false && pickAfter.error === 'consent_required');
    await a.act('game_propose', { game: 'wyr' }); // play again = new proposal
    await b.waitFor('game_proposed');
    await a.waitFor('game_proposal_sent');
    const mutual = await b.act('game_propose', { game: 'wyr' }); // both asked = consent
    check('both proposing same game counts as mutual accept', mutual.ok === true && mutual.accepted === true);
    const [gs2a, gs2b] = await Promise.all([a.waitFor('game_started'), b.waitFor('game_started')]);
    check('play-again round opened on both sides', gs2a.round === 2 && gs2b.round === 2);
    await a.act('game_pick', { game: 'wyr', choice: 1 });
    await b.act('game_pick', { game: 'wyr', choice: 1 });
    await Promise.all([a.waitFor('game_result'), b.waitFor('game_result')]);

    await a.act('game_propose', { game: 'rps' });
    await b.waitFor('game_proposed');
    await a.waitFor('game_proposal_sent');
    await b.act('game_accept');
    await Promise.all([a.waitFor('game_started'), b.waitFor('game_started')]);
    await a.act('game_pick', { game: 'rps', choice: 'rock' });
    await b.act('game_pick', { game: 'rps', choice: 'scissors' });
    const rps = await a.waitFor('game_result');
    check('RPS rock beats scissors, score 1-0', rps.score.you === 1 && rps.score.them === 0, JSON.stringify(rps.score));

    await a.act('game_propose', { game: 'number' });
    await b.waitFor('game_proposed');
    await a.waitFor('game_proposal_sent');
    await b.act('game_accept');
    await Promise.all([a.waitFor('game_started'), b.waitFor('game_started')]);
    await a.act('game_pick', { game: 'number', choice: 5 });
    await b.act('game_pick', { game: 'number', choice: 5 });
    const num = await a.waitFor('game_result');
    check('Secret Number reveals target + draw on equal picks', num.target >= 1 && num.target <= 10 && num.same === true);

    console.log('— social swap (mutual only) —');
    await a.act('social_offer', { platform: 'Instagram', handle: '@alice.secret' });
    const sr = await b.waitFor('social_requested');
    check('B gets swap request without the handle', sr.platform === 'Instagram' && !JSON.stringify(sr).includes('alice'));
    check('nothing revealed to A yet', !a.seen('social_revealed'));
    await b.act('social_offer', { platform: 'Instagram', handle: '@bob.secret' });
    const [sa, sb] = await Promise.all([a.waitFor('social_revealed'), b.waitFor('social_revealed')]);
    check('both handles revealed only after mutual agreement',
      sa.handle === '@bob.secret' && sb.handle === '@alice.secret');

    console.log('— rate limit —');
    let limited = false;
    for (let i = 0; i < 35; i++) { const r = await a.act('message', { text: 'spam ' + i }); if (r.error === 'rate_limited') limited = true; }
    check('spam burst rate-limited', limited);
    await sleep(5200); // let the window clear

    console.log('— skip + mutual chat-again —');
    await a.act('skip');
    const [ea, eb] = await Promise.all([a.waitFor('chat_ended'), b.waitFor('chat_ended')]);
    check('skip ends chat for both', ea.reason === 'skipped' && eb.reason === 'skipped' && ea.byYou === true);
    await a.act('chat_again');
    check('B notified A wants chat-again', !!(await b.waitFor('chat_again_requested')));
    check('no rematch until both tap', !a.events.some(e => e.type === 'matched' && e.data.kind === 'again'));
    await b.act('chat_again');
    const [ra, rb] = await Promise.all([a.waitFor('matched'), b.waitFor('matched')]);
    check('mutual chat-again reconnects same pair', ra.kind === 'again' && rb.kind === 'again');
    check('chat-again re-tells both parties the other\'s country', ra.partner.country === 'AE' && rb.partner.country === 'IN');

    console.log('— block: never rematched —');
    await a.act('block');
    await Promise.all([a.waitFor('chat_ended'), b.waitFor('chat_ended')]);
    const c = await new Client('C').join({ lang: 'Hinglish', vibe: 'Funny', tags: ['cricket'], country: 'PK' });
    await a.act('queue', {}); await b.act('queue', {}); await c.act('queue', {});
    const mc = await c.waitFor('matched');
    check('C matched with someone (A or B)', !!mc);
    await sleep(700); // instant matching: blocked pair must still not match
    const stats = await (await fetch(BASE + '/api/stats')).json();
    check('blocked pair not rematched (1 room, 1 still queued)', stats.rooms === 1 && stats.inQueue === 1, JSON.stringify(stats));
    check('online count counts all 3 clients', stats.online === 3, JSON.stringify(stats));

    // clear leftovers from block test so the fallback pair is alone in queue
    await c.act('skip');
    await sleep(300);
    for (const x of [a, b, c]) await x.act('cancel_queue');
    await sleep(300);

    console.log('— instant random anyone-match (no wait) —');
    const d = await new Client('D').join({ lang: 'English', vibe: 'Deep talk', tags: ['books'], country: 'US' });
    const e = await new Client('E').join({ lang: 'Hindi', vibe: 'Advice', tags: ['fitness'], country: 'IN' });
    const t0 = Date.now();
    await d.act('queue', {}); await e.act('queue', {});
    const [md, me] = await Promise.all([d.waitFor('matched', 8000), e.waitFor('matched', 8000)]);
    check('incompatible pair matched instantly at random (anyone)', md.kind === 'anyone' && me.kind === 'anyone');
    check('anyone-match tells both parties the other\'s country (IN/US)', md.partner.country === 'IN' && me.partner.country === 'US');
    check('no preference wait: matched in <1s', Date.now() - t0 < 1000, String(Date.now() - t0));

    console.log('— block ends chat —');
    await d.act('block');
    const [ed, ee] = await Promise.all([d.waitFor('chat_ended'), e.waitFor('chat_ended')]);
    check('block ends chat for both', ed.reason === 'blocked' && ee.reason === 'blocked');

    console.log('— private invite link —');
    const f = await new Client('F').join({ lang: 'Hinglish', vibe: 'Casual', tags: [], country: 'IN' });
    const g = await new Client('G').join({ lang: 'English', vibe: 'Casual', tags: [], country: 'GB' });
    const inv = await f.act('create_invite');
    check('host creates invite code (48-bit)', inv.ok === true && /^[0-9A-F]{12}$/.test(inv.code), JSON.stringify(inv));
    check('host notified via SSE', (await f.waitFor('invite_created')).code === inv.code);
    const badJoin = await g.act('join_invite', { code: 'ZZZZZZ' });
    check('bogus invite code rejected', badJoin.ok === false);
    const joined = await g.act('join_invite', { code: inv.code });
    const [mf, mg] = await Promise.all([f.waitFor('matched'), g.waitFor('matched')]);
    check('guest joins via invite, kind=invite', joined.ok === true && mf.kind === 'invite' && mg.kind === 'invite');
    check('invite tells both parties the other\'s country (GB/IN)', mf.partner.country === 'GB' && mg.partner.country === 'IN');
    await g.act('message', { text: 'invite wala hello' });
    check('invite chat messages flow', (await f.waitFor('message')).text === 'invite wala hello');
    const reuse = await d.act('join_invite', { code: inv.code });
    check('invite code is single-use', reuse.ok === false);

    console.log('— games: proposal timeout + cancel —');
    await f.act('game_propose', { game: 'rps' });
    await g.waitFor('game_proposed');
    await f.waitFor('game_proposal_sent');
    const [tdec] = await Promise.all([f.waitFor('game_declined', 6000), g.waitFor('game_proposal_expired', 6000)]);
    check('ignored proposal times out, nothing opens', tdec.reason === 'timeout' && !f.seen('game_started') && !g.seen('game_started'));
    const fCool = await f.act('game_propose', { game: 'rps' });
    check('timeout also triggers proposer cooldown', fCool.ok === false && fCool.error === 'cooldown');
    await g.act('message', { text: 'game nahi, baat hi sahi' });
    check('chat normal after game timeout', (await f.waitFor('message')).text.includes('baat hi'));
    await g.act('game_propose', { game: 'wyr' });
    await f.waitFor('game_proposed');
    await g.waitFor('game_proposal_sent');
    await g.act('game_cancel');
    check('proposer can cancel; partner prompt closes', !!(await f.waitFor('game_proposal_cancelled')) && !g.seen('game_started'));


    console.log('— worldwide: UI languages & English-first face —');
    const html = await (await fetch(BASE + '/')).text();
    check('landing headline is professional English', html.includes('Say hello to someone new') && html.includes('Stranger Anywhere'));
    check('renamed everywhere: title, wordmark, OG, legal', html.includes('<title>Stranger Anywhere') && html.includes('<span>Stranger Anywhere</span>') && html.includes('og:site_name') && html.includes('Stranger Anywhere is 18+ only'));
    check('old working name gone from the page face', !html.includes('<span>Ajnabi</span>') && !html.includes('<title>Ajnabi'));
    check('no Hinglish in default face', !html.includes('Pasand chuno') && !html.includes('Do ajnabi'));
    check('UI languages present (es/pt/fr/ar/tr/ru/id/ms/zh/bn/ur/hi/hinglish)',
      ['Español','Português','Français','العربية','Türkçe','Русский','Bahasa Indonesia','Bahasa Melayu','中文','বাংলা','اردو','हिन्दी','Hinglish'].every(x => html.includes(x)));
    check('RTL handling for Arabic/Urdu present', html.includes("'ar','ur'") && html.includes("'rtl'"));
    check('chat languages + region options present', html.includes("'Korean'") && html.includes('same-region') && html.includes('different-country'));
    check('full country list grouped by region present', html.includes('Latin America') && html.includes('Oceania') && html.includes('South Asia'));

    // clear invite pair before worldwide matching tests
    await g.act('skip'); await sleep(250);
    for (const x of [f, g]) await x.act('cancel_queue');
    await sleep(250);

    console.log('— worldwide: Spanish-Spanish preference match —');
    const s1 = await new Client('S1').join({ lang: 'Spanish', vibe: 'Casual', tags: [], country: 'ES', region: 'anywhere', uiLang: 'es', tz: 60 });
    const s2 = await new Client('S2').join({ lang: 'Spanish', vibe: 'Casual', tags: [], country: 'MX', region: 'anywhere', uiLang: 'es', tz: -360 });
    await s1.act('queue', {}); await s2.act('queue', {});
    const [ms1, ms2] = await Promise.all([s1.waitFor('matched'), s2.waitFor('matched')]);
    check('Spanish-Spanish matched as preference', ms1.kind === 'preference' && ms2.kind === 'preference');
    check('partner country + region reported (MX / Latin America)', ms1.partner.country === 'MX' && ms1.partner.region === 'Latin America', JSON.stringify(ms1.partner));
    check('partner timezone offset reported for local time', ms1.partner.tz === -360);
    check('icebreaker served in Spanish to both', ms1.icebreaker.includes('¿') && ms1.icebreaker === ms2.icebreaker, ms1.icebreaker);
    await s1.act('skip'); await Promise.all([s1.waitFor('chat_ended'), s2.waitFor('chat_ended')]);

    console.log('— worldwide: Hindi-Urdu bridge —');
    const h1 = await new Client('H1').join({ lang: 'Hindi', vibe: 'Casual', tags: [], country: 'IN', uiLang: 'hi' });
    const u1 = await new Client('U1').join({ lang: 'Urdu', vibe: 'Casual', tags: [], country: 'PK', uiLang: 'ur' });
    await h1.act('queue', {}); await u1.act('queue', {});
    const [mh, mu] = await Promise.all([h1.waitFor('matched'), u1.waitFor('matched')]);
    check('Hindi-Urdu bridge matches as preference (not anyone)', mh.kind === 'preference' && mu.kind === 'preference', mh.kind);
    await h1.act('skip'); await Promise.all([h1.waitFor('chat_ended'), u1.waitFor('chat_ended')]);

    console.log('— worldwide: Indonesian-Malay bridge —');
    const i1 = await new Client('I1').join({ lang: 'Indonesian', vibe: 'Funny', tags: [], country: 'ID', uiLang: 'id' });
    const m1 = await new Client('M1').join({ lang: 'Malay', vibe: 'Funny', tags: [], country: 'MY', uiLang: 'ms' });
    await i1.act('queue', {}); await m1.act('queue', {});
    const mi = await i1.waitFor('matched');
    check('Indonesian-Malay bridge matches as preference', mi.kind === 'preference', mi.kind);
    check('Malay UI user gets Indonesian-bank icebreaker (shared language family)', (await m1.waitFor('matched')).icebreaker.length > 5);
    await i1.act('skip'); await sleep(250);

    console.log('— worldwide: same-region preference —');
    const rA = await new Client('RA').join({ lang: 'English', vibe: 'Casual', tags: [], country: 'IN', region: 'same-region', uiLang: 'en' });
    const rB = await new Client('RB').join({ lang: 'English', vibe: 'Casual', tags: [], country: 'US', region: 'anywhere', uiLang: 'en' });
    const rC = await new Client('RC').join({ lang: 'English', vibe: 'Casual', tags: [], country: 'PK', region: 'anywhere', uiLang: 'en' });
    const tR = Date.now();
    await rA.act('queue', {}); await rB.act('queue', {});
    const [mra, mrb] = await Promise.all([rA.waitFor('matched'), rB.waitFor('matched')]);
    check('region preference never delays: cross-region pair matched instantly as anyone',
      mra.kind === 'anyone' && mrb.kind === 'anyone' && Date.now() - tR < 1000, mra.kind + ' ' + (Date.now() - tR) + 'ms');
    await rA.act('skip'); await Promise.all([rA.waitFor('chat_ended'), rB.waitFor('chat_ended')]);
    await rC.act('queue', {}); await rA.act('queue', {}); // skip -> next random
    const [mra2, mrc] = await Promise.all([rA.waitFor('matched'), rC.waitFor('matched')]);
    check('after skip, same-region pair (IN-PK) matched as preference', mra2.kind === 'preference' && mra2.partner.country === 'PK' && mrc.partner.country === 'IN');
    await rA.act('skip'); await sleep(250); await rB.act('cancel_queue'); await rC.act('cancel_queue'); await sleep(250);

    console.log('— worldwide: different-country preference —');
    const dA = await new Client('DA').join({ lang: 'English', vibe: 'Casual', tags: [], country: 'IN', region: 'different-country', uiLang: 'en' });
    const dB = await new Client('DB').join({ lang: 'English', vibe: 'Casual', tags: [], country: 'IN', region: 'anywhere', uiLang: 'en' });
    const dC = await new Client('DC').join({ lang: 'English', vibe: 'Casual', tags: [], country: 'BR', region: 'anywhere', uiLang: 'pt' });
    await dA.act('queue', {}); await dB.act('queue', {});
    const mda = await dA.waitFor('matched');
    check('different-country preference never delays: same-country pair matched instantly as anyone',
      mda.kind === 'anyone' && mda.partner.country === 'IN', JSON.stringify(mda.partner));
    await dA.act('skip'); await Promise.all([dA.waitFor('chat_ended'), dB.waitFor('chat_ended')]);
    await dC.act('queue', {}); await dA.act('queue', {}); // skip -> next random
    const mda2 = await dA.waitFor('matched');
    check('after skip, different-country pair (IN-BR) matched as preference', mda2.kind === 'preference' && mda2.partner.country === 'BR', JSON.stringify(mda2.partner));
    await dA.act('skip'); await sleep(250); await dB.act('cancel_queue'); await dC.act('cancel_queue'); await sleep(250);

    console.log('— product principle: real humans only, no AI, no fake activity —');
    const page = require('fs').readFileSync(__dirname + '/public/index.html', 'utf8');
    const readme = require('fs').readFileSync(__dirname + '/README.md', 'utf8');
    check('page has no AI companion / AI chat offer', !/\bAI companion\b|\bAI chat\b|Chat with Stranger Anywhere AI/i.test(page));
    check('page has no fabricated chat preview', !/Stranger · Brazil|pão de queijo|class="card preview"/.test(page));
    check('page has no marquee / simulated activity', !/marquee|mtrack/.test(page));
    check('README monetisation has no AI credits path', !/AI credits|credit pack|LLM API/i.test(readme));
    check('README records the no-AI principle', /real humans only, no AI/i.test(readme));
    console.log('— simplicity everywhere —');
    check('landing is one screen: no marketing sections', !/id="(how|gamesSec|safety|faq|passportSec)"/.test(page) && !/class="block/.test(page));
    check('no bento / facts clutter (bottom nav is the app shell)', !/bento|class="facts"/.test(page));
    check('chat actions behind compact + sheet', page.includes('attach') || page.includes('plusBtn') || page.includes('sheet'));
    check('queue is spinner + finding + cancel only', page.includes('Finding someone') && !page.includes('id="qWait"'));
    console.log('— interaction polish, still light —');
    check('subtle transitions respect reduced motion', page.includes('@keyframes rise') && page.includes('prefers-reduced-motion'));
    check('visible keyboard focus states', page.includes(':focus-visible'));
    check('chat shows partner flag image + country as header', page.includes("flagTag(d.partner.country,'flag-avatar')") && page.includes('cName(d.partner.country)'));
    check('match shows country system line to each party', page.includes('addCountryMsg(d.partner.country)') && page.includes("You're talking to someone from {c}"));
    // Windows ships no flag glyphs, so flag emoji would read as "JP" letters.
    check('no flag emoji anywhere in the page', !/127397|flagEmoji/.test(page));
    check('flags are local images, one per listed country, no CDN',
      page.includes("'/flags/'") || page.includes('src="/flags/${code.toLowerCase()}.webp"'));
    check('a flag that fails to load hides itself, name still stands',
      page.includes("document.addEventListener('error'") && page.includes('t.hidden=true'));
    { const fs = require('fs'), path = require('path');
      const srv = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
      const block = srv.match(/const REGION_CODES = \{([\s\S]*?)\n\};/)[1];
      const codes = [...new Set([...block.matchAll(/'([A-Z ]+)'/g)]
        .flatMap(x => x[1].split(' ')).filter(c => /^[A-Z]{2}$/.test(c)))];
      check('every listed country has a local flag file (' + codes.length + ' codes)',
        codes.length > 180 && codes.every(c => {
          const file = path.join(__dirname, 'public', 'flags', c.toLowerCase() + '.webp');
          return fs.existsSync(file) && fs.statSync(file).size > 200 && fs.statSync(file).size < 12000;
        }));
      const jp = await fetch(BASE + '/flags/jp.webp');
      check('Japan flag serves locally as webp, cached hard',
        jp.status === 200 && /image\/webp/.test(jp.headers.get('content-type') || '') &&
        /immutable/.test(jp.headers.get('cache-control') || '') &&
        Buffer.from(await jp.arrayBuffer()).length < 8000);
      const badPaths = ['/flags/zz.webp', '/flags/xx.webp', '/flags/..%2fserver.js',
        '/flags/%2e%2e%2fserver.js', '/flags/jp.svg', '/flags/JP.webp',
        '/flags/jp.webp%00.js', '/flags/', '/flags/LICENSE-flag-icons'];
      const badStatuses = [];
      for (const bad of badPaths) badStatuses.push((await fetch(BASE + bad)).status);
      check('flag route refuses unknown, traversal and odd names',
        badStatuses.every(st => st === 404), badStatuses.join(','));
      check('server only accepts listed countries (no invented flag)',
        srv.includes("country: COUNTRY_REGION[country] ? country : 'XX'"));
    }
    check('unknown country is honest, never invented', page.includes('Country not shared') && !page.includes("return 'Earth'"));
    // Country name by default (2026-12-18): a normal user must never land
    // on "Country not shared" just because they never opened Preferences.
    check('country locked to edge, guess only for display line',
      page.includes('function guessCountry()') && page.includes('TZ_COUNTRY') &&
      page.includes("fetch('/api/me')"));
    check('saved country picker purged (edge-locked, no manual change)',
      page.includes('delete prefs.country'));
    check('landing shows flag + country name stranger will see, with Change',
      page.includes('id="fromLine"') && page.includes('Stranger sees you are from {c}') &&
      page.includes("Don't share my country"));
    { // Edge country (Cloudflare) overrides an XX picker, both sides named.
      const ea = await new Client('EA').join({ lang: 'English', vibe: 'Any', tags: [], country: 'IN' });
      const eb = await new Client('EB').join({ lang: 'English', vibe: 'Any', tags: [], country: 'XX' },
        { 'cf-ipcountry': 'JP' });
      await ea.act('queue', { prefs: { lang: 'English', vibe: 'Any', tags: [], country: 'IN' } });
      await eb.act('queue', { prefs: { lang: 'English', vibe: 'Any', tags: [], country: 'XX' } });
      const [ma, mb] = await Promise.all([ea.waitFor('matched'), eb.waitFor('matched')]);
      check('edge country overrides XX: India sees Japan, Japan sees India',
        ma.partner.country === 'JP' && mb.partner.country === 'IN',
        JSON.stringify([ma.partner, mb.partner]));
      await ea.act('leave'); await eb.act('leave');
    }
    check('no external requests except Turnstile anti-bot script',
      !/<link[^>]+stylesheet|@import|url\(https?:/i.test(page) &&
      [...page.matchAll(/<script[^>]+src="([^"]+)"/g)].every(m => m[1].startsWith('https://challenges.cloudflare.com/')));
    console.log('— games UI: consent prompt, no one-sided start —');
    check('page proposes games, never one-sided starts', page.includes("act('game_propose'") && !page.includes("act('game_start'"));
    check('inline consent prompt with Play / No thanks', page.includes('Stranger wants to play {g}') && page.includes('No thanks') && page.includes('id="gPrompt"'));
    check('proposer waiting state with cancel', page.includes('Waiting for them to accept {g}') && page.includes('cancelGame'));
    check('decline copy keeps it normal chat', page.includes('They passed — keep chatting.'));

    console.log('— local-only history + corner ads + server statelessness —');
    const serverSrc = require('fs').readFileSync(__dirname + '/server.js', 'utf8');
    check('server never writes files (no message persistence)',
      !/writeFile|appendFile|createWriteStream/.test(serverSrc));
    check('server does not log message content',
      !/console\.log\([^)]*(text|raw|body)/.test(serverSrc));
    check('server has no profanity filter / redaction code',
      !/function redact|\[hidden\]/.test(serverSrc));
    check('history is client-side IndexedDB with localStorage fallback',
      page.includes("indexedDB.open('msa-history'") && page.includes("localStorage.getItem('msa_history')"));
    check('history panel with export + delete-all + on/off toggle',
      page.includes('id="histPanel"') && page.includes('id="histExport"') && page.includes('id="histDeleteAll"') && page.includes('id="histOn"'));
    check('history privacy copy: auto-delete default, opt-in keep, other person own copy',
      page.includes('Chats delete themselves when they end') && page.includes('Keep chats on this device') &&
      page.includes('The other person may keep their own copy'));
    check('keeping chats is opt-in default OFF (auto-delete on device)',
      page.includes("localStorage.getItem('msa_history_on')==='1'") &&
      page.includes('if(!histEnabled())histClear()') && page.includes('id="histDelete"'));
    // Canary: unique message must exist nowhere server-side after chat ends
    {
      const CANARY = 'CANARY-' + Math.random().toString(36).slice(2) + '-never-store-me';
      const cx = await new Client('CX').join({ lang: 'English', country: 'IN' });
      const cy = await new Client('CY').join({ lang: 'English', country: 'JP' });
      await cx.act('queue', {}); await cy.act('queue', {});
      await Promise.all([cx.waitFor('matched'), cy.waitFor('matched')]);
      await cx.act('message', { text: CANARY });
      const got = await cy.waitFor('message');
      check('canary relayed live to partner', got.text === CANARY);
      await cx.act('block', { text: CANARY });
      await sleep(300);
      check('canary absent from server logs after block/end', !serverLog.includes(CANARY));
      check('room state holds no message text (source audit)',
        !/room\.(messages|texts|history)/.test(serverSrc) && serverSrc.includes('room.msgCount++'));
    }
    check('free-speech rules copy in UI (strong language allowed, Skip/Block)',
      page.includes('Adults can speak freely here, including strong language') && page.includes('no doxxing others'));
    check('ads OFF by default (only external script is Turnstile anti-bot)',
      page.includes("provider:'none'") && !/adsbygoogle\.js/.test(page.replace(/sc\.src='https:[^']*'/, '')) &&
      [...page.matchAll(/<script[^>]+src="([^"]+)"/g)].every(m => m[1].startsWith('https://challenges.cloudflare.com/')));
    check('ad slot labelled Ad with close button, outside message stream',
      page.includes('class="adlabel">Ad<') && page.includes('id="adClose"') && page.indexOf('id="adSlot"') > page.indexOf('id="msgs"'));
    check('ad close is per-session', page.includes("sessionStorage.setItem('msa_ad_closed'"));
    check('README documents ad revenue reality + consent',
      /AdSense/.test(readme) && /consent/i.test(readme) && /no personalised ads based on conversations/i.test(readme));

    console.log('— pentest regressions: prototype pollution, ReDoS, state escapes —');
    const rawPost = (path, body, headers = {}) => fetch(BASE + path, { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body) });
    const pairUp = async (prefs) => {
      const x = await new Client('X').join(prefs), y = await new Client('Y').join(prefs);
      await x.act('queue', {}); await y.act('queue', {});
      await Promise.all([x.waitFor('matched'), y.waitFor('matched')]);
      return [x, y];
    };
    const settle = async (...cs) => { for (const c of cs) { await c.act('skip'); await c.act('cancel_queue'); } await sleep(350); };
    const stdPrefs = { lang: 'English', vibe: 'Casual', tags: [], country: 'IN' };

    const [p1, p2] = await pairUp(stdPrefs);
    for (const evil of ['__proto__', 'constructor', 'toString']) {
      const r = await p1.act('game_propose', { game: evil });
      check(`game_propose '${evil}' rejected (no prototype pollution)`, r.ok === false, JSON.stringify(r));
    }
    const evilPick = await p1.act('game_pick', { game: '__proto__', choice: 0 });
    check("game_pick '__proto__' rejected, not a 500", evilPick.ok === false, JSON.stringify(evilPick));
    check('no game opened by pollution attempts', !p1.seen('game_started') && !p2.seen('game_proposed'));
    const tRe = Date.now();
    await p1.act('message', { text: 'a'.repeat(9990) + '!' });
    const reMs = Date.now() - tRe;
    check(`contact-regex ReDoS bounded (9991 chars in ${reMs}ms, was ~1400ms)`, reMs < 500, reMs + 'ms');
    await p2.waitFor('message');
    await p1.act('message', { text: 'mail me at real.person@example.com' });
    check('contact hint client-side (no server notice on ciphertext)', !p1.seen('notice'));
    await p2.waitFor('message');
    const sseInj = 'hi\n\nevent: matched\ndata: {"kind":"fake"}\n\nbye';
    const matchedBefore = p2.events.filter(e => e.type === 'matched').length;
    await p1.act('message', { text: sseInj });
    const injGot = await p2.waitFor('message');
    check('SSE injection text delivered verbatim as one message, no fake event',
      injGot.text === sseInj && p2.events.filter(e => e.type === 'matched').length === matchedBefore);
    // state escape: cancel_queue inside a chat must not enable a second room
    await p1.act('cancel_queue');
    const requeue = await p1.act('queue', {});
    check('queue while in chat rejected (no double room)', requeue.ok === false && requeue.error === 'in_chat', JSON.stringify(requeue));
    const typeBefore = p2.events.filter(e => e.type === 'typing').length;
    for (let i = 0; i < 20; i++) await p1.act('typing', { on: true });
    await sleep(250);
    const typeGot = p2.events.filter(e => e.type === 'typing').length - typeBefore;
    check(`typing flood throttled (20 sent, ${typeGot} forwarded)`, typeGot >= 1 && typeGot <= 5, String(typeGot));
    await settle(p1, p2);

    console.log('— pentest regressions: block finality, chat-again spam —');
    const [b1, b2] = await pairUp(stdPrefs);
    await b1.act('block');
    await Promise.all([b1.waitFor('chat_ended'), b2.waitFor('chat_ended')]);
    const again1 = await b1.act('chat_again'), again2 = await b2.act('chat_again');
    await sleep(250);
    check('chat-again after block rejected for both, pair not resurrected',
      again1.ok === false && again2.ok === false &&
      b1.events.filter(e => e.type === 'matched').length === 1, JSON.stringify([again1, again2]));
    await settle(b1, b2);
    const [c1, c2] = await pairUp(stdPrefs);
    await c1.act('skip');
    await Promise.all([c1.waitFor('chat_ended'), c2.waitFor('chat_ended')]);
    for (let i = 0; i < 5; i++) await c1.act('chat_again');
    await sleep(250);
    check('chat-again partner notified once, not per tap',
      c2.events.filter(e => e.type === 'chat_again_requested').length === 1);
    await settle(c1, c2);

    console.log('— pentest regressions: invite stacking / oracle / busy guest —');
    const host = await new Client('H').join(stdPrefs);
    const invA = await host.act('create_invite');
    const invB = await host.act('create_invite');
    const guest = await new Client('G').join(stdPrefs);
    const oldCode = await guest.act('join_invite', { code: invA.code });
    check('minting a new invite revokes the old code', oldCode.ok === false, JSON.stringify(oldCode));
    const noCode = await guest.act('join_invite', { code: 'DEADBEEFDEAD' });
    check('invite failures are uniform (no validity oracle)',
      oldCode.error === noCode.error && oldCode.error === 'invite_unavailable', JSON.stringify([oldCode, noCode]));
    const joinedB = await guest.act('join_invite', { code: invB.code });
    await Promise.all([host.waitFor('matched'), guest.waitFor('matched')]);
    check('current invite code still joins', joinedB.ok === true);
    const host2 = await new Client('H2').join(stdPrefs);
    const invC = await host2.act('create_invite');
    const busyGuest = await guest.act('join_invite', { code: invC.code });
    await sleep(250);
    check('join_invite while already in chat rejected (no double room)',
      busyGuest.ok === false && guest.events.filter(e => e.type === 'matched').length === 1, JSON.stringify(busyGuest));
    await host2.act('cancel_invite');
    await settle(host, guest, host2);

    console.log('— pentest regressions: social spam + reveal finality —');
    const [sA, sB] = await pairUp(stdPrefs);
    for (let i = 0; i < 10; i++) await sA.act('message', { text: 'hello ' + i });
    for (let i = 0; i < 5; i++) await sA.act('social_offer', { platform: 'Instagram', handle: '@a' });
    await sleep(250);
    check('social offer notifies partner once, not per tap',
      sB.events.filter(e => e.type === 'social_requested').length === 1);
    await sB.act('social_offer', { platform: 'Instagram', handle: '@b' });
    await Promise.all([sA.waitFor('social_revealed'), sB.waitFor('social_revealed')]);
    await sA.act('social_offer', { platform: 'X', handle: '@changed' });
    await sB.act('social_decline');
    await sleep(250);
    check('after reveal: re-offer does not re-notify, decline is a no-op',
      sB.events.filter(e => e.type === 'social_requested').length === 1 && !sA.seen('social_declined'));
    await settle(sA, sB);

    console.log('— pentest regressions: ghost clients, duplicate SSE, gate strictness —');
    const ghostJoin = await (await rawPost('/api/join',
      { ageConfirmed: true, rulesAccepted: true, prefs: stdPrefs })).json();
    const ghostQueue = await (await rawPost('/api/action',
      { clientId: ghostJoin.clientId, type: 'queue' })).json();
    check('ghost (no SSE) cannot queue and match real users',
      ghostQueue.ok === false && ghostQueue.error === 'not_connected', JSON.stringify(ghostQueue));
    await sleep(4200); // idle sweep (2.5s in test config) reaps the ghost
    const ghostAfter = await rawPost('/api/action', { clientId: ghostJoin.clientId, type: 'cancel_queue' });
    check('idle ghost session reaped', ghostAfter.status === 404, String(ghostAfter.status));

    const dup = await new Client('DUP').join(stdPrefs);
    const firstReader = dup.reader;
    const rejoin = await (await rawPost('/api/join',
      { clientId: dup.id, ageConfirmed: true, rulesAccepted: true, prefs: stdPrefs, deviceHash: dup.deviceHash })).json();
    check('resume-join rotates clientId (single-use token) + fresh SSE ticket',
      rejoin.resumed === true && rejoin.clientId !== dup.id && !!rejoin.sseTicket && rejoin.sseTicket !== dup.ticket);
    const second = await fetch(`${BASE}/api/events?ticket=${rejoin.sseTicket}`);
    check('displaced stream is told session_replaced (visible, no silent diversion)',
      !!(await dup.waitFor('session_replaced')));
    const secondReader = second.body.getReader(); secondReader.read().catch(() => {});
    try { await firstReader.cancel(); } catch {}
    await sleep(4600); // past disconnect grace: stale stream close must not kill session
    dup.id = rejoin.clientId; // adopt rotated token
    const dupAct = await dup.act('cancel_queue');
    check('closing a stale duplicate SSE does not kill the live session', dupAct.ok === true, JSON.stringify(dupAct));
    try { await secondReader.cancel(); } catch {}

    const strGate = await rawPost('/api/join', { ageConfirmed: 'false', rulesAccepted: 'no', prefs: {} });
    check('18+ gate rejects truthy strings', strGate.status === 400, String(strGate.status));
    const fixation = await (await rawPost('/api/join',
      { clientId: 'attacker-chosen-id', ageConfirmed: true, rulesAccepted: true, prefs: {} })).json();
    check('session fixation: supplied id never adopted',
      fixation.clientId !== 'attacker-chosen-id' && /^[0-9a-f-]{36}$/.test(fixation.clientId), JSON.stringify(fixation));
    check('null JSON body -> 400 (not 413)', (await rawPost('/api/action', 'null')).status === 400);
    check('array JSON body -> 400', (await rawPost('/api/action', '[]')).status === 400);
    const badOrigin = await rawPost('/api/join',
      { ageConfirmed: true, rulesAccepted: true, prefs: {} }, { Origin: 'https://evil.example' });
    check('cross-origin POST rejected (CSRF defence-in-depth)', badOrigin.status === 403, String(badOrigin.status));
    const badHost = await new Promise(resolve => {
      const rq = require('http').request({ host: '127.0.0.1', port: PORT, path: '/api/stats',
        headers: { Host: 'evil.example' } }, rs => { rs.resume(); rs.on('end', () => resolve(rs.statusCode)); });
      rq.on('error', () => resolve(0)); rq.end();
    });
    check('foreign Host on loopback rejected (DNS-rebinding guard)', badHost === 403, String(badHost));
    for (const p of ['/%2e%2e/server.js', '/..%2fserver.js', '/%00', '/.env', '/test.js']) {
      const rr = await fetch(BASE + p);
      check(`traversal/leak 404: ${p}`, rr.status === 404, String(rr.status));
    }
    const bidiPrefs = { ...stdPrefs, tags: ['\u202Eevil'] };
    const [t1, t2] = await pairUp(bidiPrefs);
    const tMatch = t1.events.find(e => e.type === 'matched');
    check('bidi override stripped from shared tags', JSON.stringify(tMatch.data.sharedTags) === '["evil"]',
      JSON.stringify(tMatch.data.sharedTags));
    await settle(t1, t2);
    console.log('— pentest round 2 regressions: social spam loop, broadcast amplification, queue clock —');
    const [soc1, soc2] = await pairUp(stdPrefs);
    for (let i = 0; i < 10; i++) await soc1.act('message', { text: 'unlock ' + i });
    for (let i = 0; i < 5; i++) {
      await soc1.act('social_offer', { platform: 'Instagram', handle: '@spam' });
      await soc1.act('social_decline'); // self-decline must not reset notify or notify partner
    }
    await sleep(300);
    check('social offer/self-decline cycle notifies partner at most once',
      soc2.events.filter(e => e.type === 'social_requested').length === 1 &&
      soc2.events.filter(e => e.type === 'social_declined').length === 0,
      JSON.stringify(soc2.events.filter(e => e.type.startsWith('social')).map(e => e.type)));
    await soc1.act('social_offer', { platform: 'Instagram', handle: '@real' });
    await soc2.act('social_decline'); // genuine decline of partner offer
    await sleep(250);
    check('genuine social decline still notifies the offerer once',
      soc1.events.filter(e => e.type === 'social_declined').length === 1);
    await soc1.act('social_offer', { platform: 'Instagram', handle: '@again' });
    await sleep(250);
    check('re-offer inside notify cooldown does not re-notify partner',
      soc2.events.filter(e => e.type === 'social_requested').length === 1);
    await settle(soc1, soc2);

    const watcher = await new Client('W').join(stdPrefs);
    const spammer = await new Client('SP').join(stdPrefs);
    await sleep(700);
    const statsBefore = watcher.events.filter(e => e.type === 'stats').length;
    for (let i = 0; i < 20; i++) await spammer.act('cancel_queue');
    await sleep(700);
    const statsDelta = watcher.events.filter(e => e.type === 'stats').length - statsBefore;
    check(`broadcast coalesced: 20 cancel_queue -> ${statsDelta} stats events at bystander (was 20)`,
      statsDelta <= 4, String(statsDelta));

    const qA = await new Client('QA').join({ lang: 'English', vibe: 'Deep talk', tags: ['books'], country: 'US' });
    const qB = await new Client('QB').join({ lang: 'Hindi', vibe: 'Advice', tags: ['fitness'], country: 'IN' });
    await qA.act('queue', {});
    const tQB = Date.now();
    await qB.act('queue', {});
    await qA.waitFor('matched', 6000);
    check('incompatible pair matches instantly, no fallback clock',
      Date.now() - tQB < 1000, String(Date.now() - tQB) + 'ms');
    await settle(qA, qB);

    const soloQ = await new Client('SQ').join(stdPrefs);
    await soloQ.act('queue', {});
    await sleep(250);
    const inQBefore = (await (await fetch(BASE + '/api/stats')).json()).inQueue;
    await soloQ.act('skip'); // skip while queued must actually leave the queue
    await sleep(250);
    const inQAfter = (await (await fetch(BASE + '/api/stats')).json()).inQueue;
    check('skip while queued leaves the queue (no ghost match later)',
      inQAfter === inQBefore - 1, `${inQBefore} -> ${inQAfter}`);

    console.log('— pentest round 3 regressions: disconnect grace desync, surrogate slice —');
    const ghostA = await new Client('GA').join(stdPrefs);
    await ghostA.act('queue', {});
    await ghostA.reader.cancel();
    await sleep(350); // SSE down, disconnect grace running
    const ghostB = await new Client('GB').join(stdPrefs);
    await ghostB.act('queue', {});
    await sleep(900);
    check('no match with a disconnected (grace) client', !ghostB.seen('matched'));
    check('grace reconnect resumes session with rotated token', await ghostA.reconnect());
    await Promise.all([ghostA.waitFor('matched'), ghostB.waitFor('matched')]);
    check('pair matches once both are connected', true);
    // ended-while-disconnected replay
    await ghostA.reader.cancel();
    await sleep(350);
    await ghostB.act('skip');
    await sleep(250);
    const endedBefore = ghostA.events.filter(e => e.type === 'chat_ended').length;
    await ghostA.reconnect();
    await sleep(350);
    check('chat_ended replayed on reconnect (UI resync)',
      ghostA.events.filter(e => e.type === 'chat_ended').length === endedBefore + 1);
    await settle(ghostA, ghostB);

    const [ca1, ca2] = await pairUp(stdPrefs);
    await ca1.act('skip');
    await Promise.all([ca1.waitFor('chat_ended'), ca2.waitFor('chat_ended')]);
    await ca1.act('chat_again');
    await ca2.reader.cancel();
    await sleep(350);
    await ca2.act('chat_again'); // tapped while disconnected: must not start yet
    await sleep(400);
    check('chat-again does not restart while a side is disconnected',
      ca1.events.filter(e => e.type === 'matched').length === 1);
    await ca2.reconnect();
    await ca2.act('chat_again');
    await Promise.all([ca1.waitFor('matched'), ca2.waitFor('matched')]);
    check('chat-again restarts after reconnect + tap', true);
    await ca1.act('message', { text: 'x'.repeat(9999) + '\u{1F600}tail' });
    const boundary = await ca2.waitFor('message');
    check('long message delivered whole inside E2EE envelope (cap is client-side)',
      boundary.text.length === 10005, String(boundary.text.length));
    await settle(ca1, ca2);
    check('invite code scrubbed from URL after reading', page.includes('history.replaceState'));

    check('zero dependencies (only node builtins required)',
      [...serverSrc.matchAll(/require\('([^']+)'\)/g)].every(m => ['http', 'fs', 'path', 'crypto'].includes(m[1])) &&
      !require('fs').existsSync(__dirname + '/package.json'));

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  } catch (err) {
    console.error('TEST ERROR:', err.message);
    process.exitCode = 1;
  } finally {
    server.kill();
  }
})();
