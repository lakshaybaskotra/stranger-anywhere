// Integration test: drives the real server.js exactly the way the native
// Android app does — plain HTTP POSTs with a JSON body, no Origin header
// (a native client has no origin; Node's fetch doesn't invent one either),
// no cookies, and the SSE stream opened with the single-use ticket.
//
//   node tests/integration.js
//
// No dependencies. Spawns its own server on a free loopback port, kills it
// at the end, exits non-zero on any failure. Rate limits stay at their
// production defaults on purpose: if the app's normal flow ever trips one,
// this test should be the thing that says so.
'use strict';
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');

const SERVER = path.resolve(__dirname, '..', '..', 'server.js');
let BASE = '';
let passed = 0, failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}   ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

// The only header the app sets on a POST is the content type. Keep it that
// way here, so a server change that starts demanding browser headers fails.
async function post(pathname, body, headers) {
  const r = await fetch(BASE + pathname, {
    method: 'POST',
    headers: headers || { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let json = null;
  try { json = await r.json(); } catch { /* non-JSON: leave null */ }
  return { status: r.status, json };
}

class Client {
  constructor(name) {
    this.name = name; this.events = []; this.waiters = [];
    this.id = null; this.ticket = null; this.controller = null;
  }
  async join(prefs) {
    const { status, json } = await post('/api/join',
      { ageConfirmed: true, rulesAccepted: true, prefs });
    if (status !== 200) throw new Error(`${this.name}: join ${status} ${JSON.stringify(json)}`);
    this.id = json.clientId;
    this.joinResponse = json;
    await this.connect(json.sseTicket);
    await this.waitFor('hello');
    return this;
  }
  async connect(ticket) {
    this.ticket = ticket;
    this.controller = new AbortController();
    const res = await fetch(`${BASE}/api/events?ticket=${encodeURIComponent(ticket)}`,
      { headers: { Accept: 'text/event-stream' }, signal: this.controller.signal });
    if (res.status !== 200) throw new Error(`${this.name}: events ${res.status}`);
    this.eventsContentType = res.headers.get('content-type');
    (async () => {
      const dec = new TextDecoder(); let buf = '';
      try {
        for await (const chunk of res.body) {
          buf += dec.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            let type = null; const dataLines = [];
            for (const line of block.split('\n')) {
              if (line.startsWith(':')) continue;              // ': ping' heartbeat
              if (line.startsWith('event:')) type = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (type) this.push(type, dataLines.length ? JSON.parse(dataLines.join('\n')) : {});
          }
        }
      } catch { /* aborted on purpose, or server gone at teardown */ }
    })();
  }
  push(type, data) {
    const ev = { type, data, consumed: false };
    this.events.push(ev);
    this.waiters = this.waiters.filter(w => {
      if (w.type === type) { ev.consumed = true; w.resolve(data); return false; }
      return true;
    });
  }
  waitFor(type, timeout = 6000) {
    const hit = this.events.find(e => e.type === type && !e.consumed);
    if (hit) { hit.consumed = true; return Promise.resolve(hit.data); }
    return new Promise((resolve, reject) => {
      const w = { type, resolve: d => { clearTimeout(t); resolve(d); } };
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter(x => x !== w);
        reject(new Error(`${this.name}: timeout waiting for '${type}' (saw: ${this.events.map(e => e.type).join(',')})`));
      }, timeout);
      this.waiters.push(w);
    });
  }
  count(type) { return this.events.filter(e => e.type === type).length; }
  drain(type) { for (const e of this.events) if (e.type === type) e.consumed = true; }
  drop() { if (this.controller) this.controller.abort(); this.controller = null; }
  // Reconnect the way Api.java must: re-join with the clientId for a fresh
  // ticket. Prefs are deliberately OMITTED — the server re-sanitizes any
  // prefs object it is handed, so sending {} here would wipe the user's
  // country and preferences mid-chat.
  async reconnect() {
    const { status, json } = await post('/api/join',
      { clientId: this.id, ageConfirmed: true, rulesAccepted: true });
    if (status !== 200) throw new Error(`${this.name}: rejoin ${status}`);
    this.rejoinResponse = json;
    await this.connect(json.sseTicket);
    return json;
  }
  async act(type, extra = {}) {
    const { json } = await post('/api/action', { clientId: this.id, type, ...extra });
    return json;
  }
}

(async () => {
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  const server = spawn('node', [SERVER], {
    cwd: path.dirname(SERVER),
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), AJNABI_FALLBACK_MS: '700' },
  });
  let serverLog = '';
  server.stdout.on('data', d => { serverLog += d; });
  server.stderr.on('data', d => { serverLog += d; });
  const clients = [];
  try {
    for (let i = 0; ; i++) {
      try { await fetch(BASE + '/api/stats'); break; }
      catch { if (i > 50) throw new Error('server never came up:\n' + serverLog); await sleep(100); }
    }
    console.log(`server on ${BASE} (fallback 700ms, default rate limits)\n`);

    console.log('-- join gate, as a native client hits it --');
    let r = await post('/api/join', { prefs: {} });
    check('no 18+/rules -> 400 age_and_rules_required',
      r.status === 400 && r.json.error === 'age_and_rules_required', r);
    r = await post('/api/join', { ageConfirmed: 'true', rulesAccepted: 'true', prefs: {} });
    check('string "true" does not pass the gate (strict booleans)', r.status === 400, r);
    r = await post('/api/join', { ageConfirmed: true, rulesAccepted: true }, { 'Content-Type': 'text/plain' });
    check('non-JSON content type -> 415 json_required', r.status === 415, r);
    r = await post('/api/action', { clientId: 'nobody', type: 'queue' });
    check('action for an unknown client -> 404 unknown_client',
      r.status === 404 && r.json.error === 'unknown_client', r);

    console.log('-- two clients join and match --');
    const a = new Client('A'), b = new Client('B');
    clients.push(a, b);
    const prefsA = { lang: 'English', uiLang: 'en', vibe: 'Funny', tags: ['Cricket', 'memes'],
                     country: 'IN', region: 'anywhere', tz: 330 };
    await a.join(prefsA);
    check('join returns clientId + sseTicket + online',
      !!a.joinResponse.clientId && !!a.joinResponse.sseTicket
        && typeof a.joinResponse.online === 'number', a.joinResponse);
    check('SSE stream is text/event-stream', (a.eventsContentType || '').includes('text/event-stream'),
      a.eventsContentType);
    const reuse = await fetch(`${BASE}/api/events?ticket=${encodeURIComponent(a.ticket)}`);
    check('SSE ticket is single-use (reuse -> 401 invalid_ticket)',
      reuse.status === 401 && (await reuse.json()).error === 'invalid_ticket');
    const byId = await fetch(`${BASE}/api/events?ticket=${encodeURIComponent(a.id)}`);
    check('clientId is never accepted in the URL', byId.status === 401);
    await byId.text();

    await b.join({ lang: 'English', uiLang: 'en', vibe: 'Funny', tags: ['cricket'],
                   country: 'AE', region: 'anywhere', tz: 240 });
    check('queue action accepted', (await a.act('queue', { prefs: prefsA })).ok === true);
    const queuedA = await a.waitFor('queued');
    check('queued carries position/online/fallbackMs',
      queuedA.position === 1 && typeof queuedA.online === 'number' && queuedA.fallbackMs === 700, queuedA);
    check('second queue accepted', (await b.act('queue')).ok === true);
    const [ma, mb] = await Promise.all([a.waitFor('matched'), b.waitFor('matched')]);
    check('both matched, kind=preference', ma.kind === 'preference' && mb.kind === 'preference', ma);
    check('A sees partner country AE, B sees IN (both directions)',
      ma.partner.country === 'AE' && mb.partner.country === 'IN', { a: ma.partner, b: mb.partner });
    check('partner region resolved server-side',
      ma.partner.region === 'Middle East' && mb.partner.region === 'South Asia',
      { a: ma.partner.region, b: mb.partner.region });
    check('partner tz arrives for the local-time line',
      ma.partner.tz === 240 && mb.partner.tz === 330);
    check('partner lang/vibe/tags present, tags lowercased',
      ma.partner.lang === 'English' && ma.partner.vibe === 'Funny'
        && mb.partner.tags.includes('cricket') && mb.partner.tags.includes('memes'), mb.partner);
    check('sharedTags reports cricket', ma.sharedTags.includes('cricket'), ma.sharedTags);
    check('you block describes yourself', ma.you.country === 'IN' && mb.you.country === 'AE', ma.you);
    check('same icebreaker on both sides',
      ma.icebreaker === mb.icebreaker && ma.icebreaker.length > 5, ma.icebreaker);
    r = await a.act('queue');
    check('queueing from inside a chat is refused (in_chat)',
      r.ok === false && r.error === 'in_chat', r);

    console.log('-- messages, verbatim both ways --');
    const textA = '  arre fuck yeah 😀🇮🇳 dekho https://example.com/x?y=1&z=2\nsecond line, हिन्दी bhi — verbatim?  ';
    r = await a.act('message', { text: textA });
    check('message response echoes what was delivered',
      r.ok === true && r.delivered === textA, r);
    const gotB = await b.waitFor('message');
    check('B gets emoji + strong language + URL + newline + edge spaces, unedited',
      gotB.text === textA, JSON.stringify(gotB.text));
    check('message carries a server timestamp', typeof gotB.at === 'number' && gotB.at > 0, gotB);
    const notice = await a.waitFor('notice');
    check('sender gets a one-time safety notice for the link, message still sent',
      notice.code === 'safety' && typeof notice.text === 'string', notice);
    const textB = 'bhai ye to total bakwaas hai 😂 fuck it, www.example.org/path?q=hello%20world 🤝🏽';
    r = await b.act('message', { text: textB });
    check('reply accepted', r.ok === true, r);
    check('A gets the reply verbatim too', (await a.waitFor('message')).text === textB);
    r = await a.act('message', { text: '   ' });
    check('whitespace-only message refused (empty)', r.ok === false && r.error === 'empty', r);
    check('sender never receives their own message back',
      !a.events.some(e => e.type === 'message' && e.data.text === textA));

    console.log('-- typing and icebreaker --');
    await a.act('typing', { on: true });
    check('typing on reaches the partner', (await b.waitFor('typing')).on === true);
    // The server forwards typing at most every 400ms per client, and it
    // drops rather than queues: an "off" sent straight after "on" is lost.
    await a.act('typing', { on: false });
    await sleep(250);
    check('typing off inside 400ms is dropped by the server (app must time out its own indicator)',
      b.count('typing') === 1, b.events.filter(e => e.type === 'typing').map(e => e.data));
    await sleep(300);
    await a.act('typing', { on: false });
    check('typing off after the throttle window arrives', (await b.waitFor('typing')).on === false);

    r = await a.act('icebreaker_new');
    check('icebreaker_new accepted', r.ok === true, r);
    const [iceA, iceB] = await Promise.all([a.waitFor('icebreaker'), b.waitFor('icebreaker')]);
    check('new icebreaker on both sides, byYou only for the tapper',
      iceA.text === iceB.text && iceA.byYou === true && iceB.byYou === false, { iceA, iceB });
    check('it really is a different question', iceA.text !== ma.icebreaker);
    r = await b.act('icebreaker_new');
    check('immediate second icebreaker hits the 3s cooldown',
      r.ok === false && r.error === 'cooldown', r);

    console.log('-- game consent (rps) --');
    r = await a.act('game_pick', { game: 'rps', choice: 'rock' });
    check('pick with no proposal at all -> consent_required',
      r.ok === false && r.error === 'consent_required', r);
    r = await a.act('game_start', { game: 'rps' });
    check('legacy one-sided game_start -> consent_required',
      r.ok === false && r.error === 'consent_required', r);
    r = await a.act('game_propose', { game: 'rps' });
    check('propose accepted', r.ok === true, r);
    const sent = await a.waitFor('game_proposal_sent');
    check('proposer gets game_proposal_sent with the accept window',
      sent.game === 'rps' && sent.expiresMs === 30000, sent);
    const proposed = await b.waitFor('game_proposed');
    check('partner gets game_proposed', proposed.game === 'rps' && proposed.expiresMs === 30000, proposed);
    r = await a.act('game_pick', { game: 'rps', choice: 'rock' });
    check('pick while the proposal is still unanswered -> consent_required',
      r.ok === false && r.error === 'consent_required', r);
    r = await a.act('game_accept');
    check('proposer cannot accept their own proposal', r.ok === false && r.error === 'no_proposal', r);
    r = await b.act('game_accept');
    check('partner accepts', r.ok === true, r);
    const [gsA, gsB] = await Promise.all([a.waitFor('game_started'), b.waitFor('game_started')]);
    check('game_started on both sides (round 1, no question for rps)',
      gsA.game === 'rps' && gsB.game === 'rps' && gsA.round === 1 && gsA.question === null, gsA);
    check('chat keeps working during a game',
      (await a.act('message', { text: 'rock incoming' })).ok === true
        && (await b.waitFor('message')).text === 'rock incoming');
    r = await a.act('game_pick', { game: 'rps', choice: 'rock' });
    check('first pick accepted', r.ok === true, r);
    check('picker gets game_pick_locked', (await a.waitFor('game_pick_locked')).game === 'rps');
    check('partner only learns a pick happened, not what it was',
      (await b.waitFor('game_partner_picked')).choice === undefined);
    r = await a.act('game_pick', { game: 'rps', choice: 'paper' });
    check('second pick in the same round refused (already_picked)',
      r.ok === false && r.error === 'already_picked', r);
    r = await b.act('game_pick', { game: 'rps', choice: 'banana' });
    check('nonsense choice refused (bad_choice)', r.ok === false && r.error === 'bad_choice', r);
    await b.act('game_pick', { game: 'rps', choice: 'scissors' });
    const [resA, resB] = await Promise.all([a.waitFor('game_result'), b.waitFor('game_result')]);
    check('game_result is from each side\'s own point of view',
      resA.yourPick === 'rock' && resA.theirPick === 'scissors'
        && resB.yourPick === 'scissors' && resB.theirPick === 'rock', { resA, resB });
    check('rock beats scissors, score kept per side',
      resA.score.you === 1 && resA.score.them === 0 && resA.score.draws === 0
        && resB.score.you === 0 && resB.score.them === 1, { a: resA.score, b: resB.score });
    check('result carries round/same/target/question',
      resA.round === 1 && resA.same === false && resA.target === null && resA.question === null, resA);
    r = await a.act('game_pick', { game: 'rps', choice: 'rock' });
    check('next round needs fresh consent (no auto-rematch)',
      r.ok === false && r.error === 'consent_required', r);

    console.log('-- reconnect inside the 4s grace --');
    const oldTicketB = b.ticket;
    b.drop();
    await sleep(300); // let the server notice the stream is gone
    const lostText = 'sent while you were offline — this one is gone forever';
    r = await a.act('message', { text: lostText });
    check('message to an offline partner still answers ok (server stores nothing)',
      r.ok === true && r.delivered === lostText, r);
    r = await a.act('game_propose', { game: 'wyr' });
    check('proposal to an offline partner is held', r.ok === true, r);
    await a.waitFor('game_proposal_sent');
    const matchedBefore = b.count('matched');
    const rejoin = await b.reconnect();
    check('rejoin keeps the same clientId', rejoin.clientId === b.id, rejoin);
    check('rejoin mints a new ticket', !!rejoin.sseTicket && rejoin.sseTicket !== oldTicketB);
    check('hello again on the new stream', typeof (await b.waitFor('hello')).online === 'number');
    const replayed = await b.waitFor('game_proposed');
    check('state replay: the pending proposal is re-sent',
      replayed.game === 'wyr' && replayed.expiresMs === 30000, replayed);
    await sleep(250);
    check('messages are NOT replayed (never stored)',
      !b.events.some(e => e.type === 'message' && e.data.text === lostText));
    check('matched is NOT replayed for a live chat (app must keep its own partner state)',
      b.count('matched') === matchedBefore);
    check('chat survived the drop',
      (await b.act('message', { text: 'back again' })).ok === true
        && (await a.waitFor('message')).text === 'back again');
    r = await b.act('game_decline');
    check('declining the replayed proposal works', r.ok === true, r);
    const declined = await a.waitFor('game_declined');
    check('proposer told, reason=declined',
      declined.game === 'wyr' && declined.reason === 'declined', declined);
    r = await a.act('game_propose', { game: 'wyr' });
    check('decline puts the proposer on cooldown',
      r.ok === false && r.error === 'cooldown' && r.retryAfterMs > 0, r);

    console.log('-- skip, then chat again --');
    check('skip accepted', (await a.act('skip')).ok === true);
    const [endA, endB] = await Promise.all([a.waitFor('chat_ended'), b.waitFor('chat_ended')]);
    check('chat_ended reason=skipped, byYou only for the skipper',
      endA.reason === 'skipped' && endA.byYou === true
        && endB.reason === 'skipped' && endB.byYou === false, { endA, endB });
    check('chat-again window is 25s', endA.chatAgainMs === 25000, endA);
    r = await a.act('message', { text: 'anyone there?' });
    check('messages after the end -> no_chat', r.ok === false && r.error === 'no_chat', r);
    check('first chat_again tap accepted', (await a.act('chat_again')).ok === true);
    check('partner gets chat_again_requested', !!(await b.waitFor('chat_again_requested')));
    await a.act('chat_again');
    await sleep(200);
    check('repeat taps do not re-notify the partner', b.count('chat_again_requested') === 1);
    check('second side taps too', (await b.act('chat_again')).ok === true);
    const [againA, againB] = await Promise.all([a.waitFor('matched'), b.waitFor('matched')]);
    check('matched again, kind=again, same partner country',
      againA.kind === 'again' && againB.kind === 'again'
        && againA.partner.country === 'AE' && againB.partner.country === 'IN', againA);
    check('the new room has its own icebreaker', typeof againA.icebreaker === 'string' && againA.icebreaker.length > 5);
    check('chat works in the new room',
      (await a.act('message', { text: 'round two' })).ok === true
        && (await b.waitFor('message')).text === 'round two');

    console.log('-- block is final --');
    check('block accepted', (await a.act('block')).ok === true);
    const [blkA, blkB] = await Promise.all([a.waitFor('chat_ended'), b.waitFor('chat_ended')]);
    check('chat_ended reason=blocked on both sides',
      blkA.reason === 'blocked' && blkA.byYou === true
        && blkB.reason === 'blocked' && blkB.byYou === false, { blkA, blkB });
    r = await a.act('chat_again');
    check('blocker cannot chat_again (unavailable)', r.ok === false && r.error === 'unavailable', r);
    r = await b.act('chat_again');
    check('blocked side cannot chat_again either', r.ok === false && r.error === 'unavailable', r);
    const matchedA = a.count('matched'), matchedB = b.count('matched');
    await a.act('queue', { prefs: prefsA });
    await a.waitFor('queued');
    // Leaving the ended screen kills the tombstone for the partner too.
    check('partner is told chat_again_unavailable when the other moves on',
      !!(await b.waitFor('chat_again_unavailable')));
    await b.act('queue');
    await b.waitFor('queued');
    await sleep(2600); // well past the 700ms anyone-fallback plus the 1s match tick
    check('blocked pair never rematches, even as the only two in the queue',
      a.count('matched') === matchedA && b.count('matched') === matchedB,
      { a: a.count('matched'), b: b.count('matched') });
    await a.act('cancel_queue');
    await b.act('cancel_queue');

    console.log('-- private invite --');
    const c = new Client('C'), d = new Client('D'), e = new Client('E');
    clients.push(c, d, e);
    await c.join({ lang: 'English', uiLang: 'en', country: 'IN', tz: 330 });
    await d.join({ lang: 'Spanish', uiLang: 'es', country: 'MX', tz: -360 });
    await e.join({ lang: 'English', uiLang: 'en', country: 'BR', tz: -180 });
    r = await e.act('join_invite', { code: 'DEADBEEFDEAD' });
    check('unknown invite code -> uniform invite_unavailable',
      r.ok === false && r.error === 'invite_unavailable', r);
    r = await c.act('create_invite');
    check('create_invite returns the code in the response too', r.ok === true && !!r.code, r);
    const inv = await c.waitFor('invite_created');
    check('invite_created matches, 12 uppercase hex chars, 30 minutes',
      inv.code === r.code && /^[0-9A-F]{12}$/.test(inv.code) && inv.expiresMs === 1800000, inv);
    r = await c.act('join_invite', { code: inv.code });
    check('host cannot join their own invite', r.ok === false && r.error === 'invite_unavailable', r);
    r = await d.act('join_invite', { code: '  ' + inv.code.toLowerCase() + ' ' });
    check('lowercase code with stray spaces still joins (server normalizes)', r.ok === true, r);
    const [invC, invD] = await Promise.all([c.waitFor('matched'), d.waitFor('matched')]);
    check('invite match, kind=invite, countries both ways',
      invC.kind === 'invite' && invD.kind === 'invite'
        && invC.partner.country === 'MX' && invD.partner.country === 'IN', { invC, invD });
    check('icebreaker follows each side\'s UI language',
      invC.icebreaker !== invD.icebreaker && invD.icebreaker.length > 5,
      { en: invC.icebreaker, es: invD.icebreaker });
    check('private chat carries messages',
      (await d.act('message', { text: 'hola 👋' })).ok === true
        && (await c.waitFor('message')).text === 'hola 👋');
    r = await e.act('join_invite', { code: inv.code });
    check('a used invite code is dead', r.ok === false && r.error === 'invite_unavailable', r);

    console.log('-- queue replay and stats --');
    await e.act('queue');
    const q1 = await e.waitFor('queued');
    check('lone client queues at position 1', q1.position === 1, q1);
    e.drop();
    await sleep(250);
    await e.reconnect();
    await e.waitFor('hello');
    const q2 = await e.waitFor('queued');
    check('state replay: queued is re-sent after reconnect',
      q2.position === 1 && q2.fallbackMs === 700, q2);
    e.drain('stats');
    const statsEv = await e.waitFor('stats', 4000);
    check('SSE stats carries online/inQueue and your own position',
      statsEv.online === 5 && statsEv.inQueue === 1 && statsEv.position === 1, statsEv);
    c.drain('stats');
    const statsC = await c.waitFor('stats', 4000);
    check('position is null when you are not queued', statsC.position === null, statsC);
    const stats = await (await fetch(BASE + '/api/stats')).json();
    check('GET /api/stats is aggregates only',
      stats.online === 5 && stats.inQueue === 1 && stats.rooms === 1
        && Object.keys(stats).length === 3, stats);
  } catch (err) {
    failed++;
    console.log('\nFAIL  suite threw: ' + (err && err.stack || err));
    if (serverLog.trim()) console.log('[server]\n' + serverLog);
  } finally {
    for (const c of clients) c.drop();
    server.kill('SIGTERM');
  }
  console.log(`\nintegration: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
