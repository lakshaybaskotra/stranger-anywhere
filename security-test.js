// Security regression tests (ARTEX follow-up, 2026-12-13): headers + CSP
// nonce, bind host, CORS absence, traversal/leak 404s, /api/stats shape,
// invite brute-force limit, join rate limit, oversized/malformed payloads,
// XSS payload delivered as inert text (client renders via textContent/esc).
// Run: node security-test.js   (spawns its own server on 127.0.0.1:3198)
'use strict';
const { spawn } = require('child_process');
const PORT = 3198, BASE = `http://127.0.0.1:${PORT}`;
let passed = 0, failed = 0;
const check = (n, c, x = '') => { c ? (passed++, console.log('  ✓ ' + n)) : (failed++, console.log('  ✗ FAIL: ' + n + ' ' + x)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const post = (path, body, headers) => fetch(BASE + path, { method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(headers || {}) },
  body: typeof body === 'string' ? body : JSON.stringify(body) });

let joinSeq = 0;
async function joinClient() {
  const deviceHash = (++joinSeq).toString(16).padStart(2, '0').repeat(32);
  const r = await post('/api/join', { ageConfirmed: true, rulesAccepted: true, prefs: {}, deviceHash });
  const j = await r.json();
  const res = await fetch(`${BASE}/api/events?ticket=${j.sseTicket}`);
  const events = []; const waiters = [];
  const reader = res.body.getReader();
  (async () => { const dec = new TextDecoder(); let buf = '';
    try { for (;;) { const { done, value } = await reader.read();
      if (done) break; buf += dec.decode(value, { stream: true }); let i;
      while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.+)$/m.exec(chunk), da = /^data: (.+)$/m.exec(chunk);
        if (ev && da) { const e = { type: ev[1], data: JSON.parse(da[1]) }; events.push(e);
          waiters.splice(0).forEach(w => w(e)); } } } } catch {}
  })();
  return { id: j.clientId, ticket: j.sseTicket, deviceHash, events,
    act: async (type, extra = {}) => (await post('/api/action', { clientId: j.clientId, type, ...extra })).json(),
    waitFor: (type, ms = 4000) => new Promise((res2, rej) => {
      const hit = events.find(e => e.type === type); if (hit) return res2(hit.data);
      const to = setTimeout(() => rej(new Error('timeout ' + type)), ms);
      const w = e => { if (e.type === type) { clearTimeout(to); res2(e.data); } else waiters.push(w); };
      waiters.push(w); }) };
}

(async () => {
  const server = spawn('node', ['server.js'], { cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), AJNABI_FALLBACK_MS: '800', AJNABI_SSE_TICKET_MS: '1500', AJNABI_HEADER_TIMEOUT_MS: '800', AJNABI_BODY_TIMEOUT_MS: '800',
           AJNABI_RATE_JOIN: '25', AJNABI_RATE_INVITE_FAIL: '5' } });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/stats'); break; } catch { await sleep(100); } }

    console.log('— headers / CSP / bind —');
    const home = await fetch(BASE + '/');
    const html = await home.text();
    const csp = home.headers.get('content-security-policy') || '';
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
    check('CSP present with script nonce', !!nonce, csp);
    check('nonce injected into script+style tags',
      html.includes(`<script nonce="${nonce}">`) && html.includes(`<style nonce="${nonce}">`));
    check('no unsafe-inline in script-src', !/script-src[^;]*unsafe-inline/.test(csp));
    check('frame-ancestors none + X-Frame-Options DENY',
      csp.includes("frame-ancestors 'none'") && home.headers.get('x-frame-options') === 'DENY');
    check('nosniff', home.headers.get('x-content-type-options') === 'nosniff');
    check('Referrer-Policy no-referrer (invite code in URL)', home.headers.get('referrer-policy') === 'no-referrer');
    check('Permissions-Policy present', (home.headers.get('permissions-policy') || '').includes('camera=(self)'));
    check('no inline event handlers in page (CSP-safe)', !/ on(click|load|error|submit|change|input)=/.test(html));
    const head = await fetch(BASE + '/', { method: 'HEAD' });
    check('HEAD / works (200, headers)', head.status === 200 && !!head.headers.get('content-security-policy'));
    // bind: reachable on both loopbacks, and the process binds loopback only
    const v6 = await fetch(`http://[::1]:${PORT}/api/stats`).then(r => r.status).catch(() => 0);
    check('reachable via ::1 loopback too (localhost two-tab)', v6 === 200, String(v6));

    console.log('— CORS / leaks / traversal —');
    const cors = await fetch(BASE + '/api/stats', { headers: { Origin: 'https://evil.example' } });
    check('no Access-Control-Allow-Origin (same-origin only)', !cors.headers.get('access-control-allow-origin'));
    const pre = await fetch(BASE + '/api/join', { method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
    check('CORS preflight not granted', !pre.headers.get('access-control-allow-origin'));
    for (const p of ['/.env', '/.git/config', '/server.js', '/test.js', '/../server.js',
                     '/%2e%2e/server.js', '/public/index.html', '/api/../server.js']) {
      const r = await fetch(BASE + p);
      check(`leak/traversal 404: ${p}`, r.status === 404, String(r.status));
    }

    console.log('— stats shape —');
    const stats = await (await fetch(BASE + '/api/stats')).json();
    check('/api/stats aggregate-only keys', JSON.stringify(Object.keys(stats).sort()) === '["inQueue","online","rooms"]',
      JSON.stringify(stats));

    console.log('— payload abuse —');
    const big = await post('/api/join', '{"ageConfirmed":true,"rulesAccepted":true,"x":"' + 'A'.repeat(2000000) + '"}');
    check('oversized body -> 413', big.status === 413, String(big.status));
    const bad = await post('/api/join', '{not json');
    check('malformed JSON -> 400', bad.status === 400, String(bad.status));
    const ct = await fetch(BASE + '/api/join', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    check('non-JSON content-type -> 415', ct.status === 415, String(ct.status));

    console.log('— XSS payload stays inert text —');
    const a = await joinClient(), b = await joinClient();
    await a.act('queue', { prefs: {} }); await b.act('queue', { prefs: {} });
    await a.waitFor('matched'); await b.waitFor('matched');
    const payload = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const plain = await a.act('message', { text: payload });
    check('plaintext (XSS payload) refused: E2EE only', plain.ok === false && plain.error === 'e2ee_required', JSON.stringify(plain));
    await a.act('message', { enc: { iv: 'AAAAAAAAAAAAAAAA', ct: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } });
    const got = await b.waitFor('message');
    check('ciphertext relayed opaque (no payload text on wire)', !!got.enc && !JSON.stringify(got).includes('onerror'));
    const src = require('fs').readFileSync(__dirname + '/public/index.html', 'utf8');
    check('client renders messages via textContent', src.includes('createTextNode(text)'));
    check('history/social renders escape via esc()', src.includes('esc(c.id)') && src.includes('esc(d.platform)'));

    console.log('— SSE ticket flow (clientId never in URL) —');
    const byClientId = await fetch(`${BASE}/api/events?clientId=${a.id}`);
    check('events?clientId= rejected 401 (bearer token not accepted in URL)', byClientId.status === 401, String(byClientId.status));
    const reuseTicket = await fetch(`${BASE}/api/events?ticket=${a.ticket}`);
    check('SSE ticket is single-use (reuse -> 401)', reuseTicket.status === 401, String(reuseTicket.status));
    const bogusTicket = await fetch(`${BASE}/api/events?ticket=${'A'.repeat(43)}`);
    const bogusBody = await bogusTicket.json();
    check('bogus ticket -> uniform 401 invalid_ticket', bogusTicket.status === 401 && bogusBody.error === 'invalid_ticket');
    const expJoin = await (await post('/api/join', { ageConfirmed: true, rulesAccepted: true, prefs: {} })).json();
    await sleep(1700); // ticket TTL is 1500ms in this suite
    const expiredTicket = await fetch(`${BASE}/api/events?ticket=${expJoin.sseTicket}`);
    check('expired SSE ticket -> 401', expiredTicket.status === 401, String(expiredTicket.status));
    const resume = await (await post('/api/join', { clientId: a.id, ageConfirmed: true, rulesAccepted: true, prefs: {}, deviceHash: a.deviceHash })).json();
    const freshStream = await fetch(`${BASE}/api/events?ticket=${resume.sseTicket}`);
    check('resume-join rotates clientId, fresh ticket reconnects session (200)',
      resume.resumed === true && resume.clientId !== a.id && freshStream.status === 200, String(freshStream.status));
    await freshStream.body.cancel().catch(() => {});
    a.id = resume.clientId; // adopt rotated token
    check('page connects with ticket, never clientId in events URL',
      src.includes('/api/events?ticket=') && !src.includes('/api/events?clientId='));
    check('page auto-reconnects for a fresh ticket (onerror + backoff)',
      src.includes('scheduleReconnect') && src.includes('session_replaced'));

    console.log('— upload flood drain cap —');
    const drain = await new Promise(resolve => {
      const http = require('http');
      let sent = 0, settled = false;
      const done = v => { if (!settled) { settled = true; resolve(v); } };
      const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/join', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(20 * 1024 * 1024) } },
        res => { res.resume(); res.on('end', () => done('response ' + res.statusCode + ' after ' + sent)); });
      const chunk = Buffer.alloc(65536, 'A');
      const iv = setInterval(() => {
        try { req.write(chunk); sent += chunk.length; } catch { clearInterval(iv); done('write error after ' + sent); }
        if (sent >= 4 * 1024 * 1024) { clearInterval(iv); req.destroy(); done('still accepting at ' + sent); }
      }, 5);
      req.on('error', () => { clearInterval(iv); done('cut after ' + sent); });
      setTimeout(() => { clearInterval(iv); try { req.destroy(); } catch {} done('timeout at ' + sent); }, 6000);
    });
    check('oversized upload cut after bounded drain (not absorbed unboundedly)',
      !drain.startsWith('still accepting') && !drain.startsWith('timeout'), drain);
    const afterDrain = await fetch(BASE + '/api/stats');
    check('server responsive after upload flood cut', afterDrain.status === 200);

    console.log('— content-type strictness + slowloris deadlines —');
    const jsonx = await fetch(BASE + '/api/join', { method: 'POST',
      headers: { 'Content-Type': 'application/jsonx' }, body: '{"ageConfirmed":true,"rulesAccepted":true}' });
    check('application/jsonx -> 415 (strict content-type)', jsonx.status === 415, String(jsonx.status));
    const upperCt = await fetch(BASE + '/api/join', { method: 'POST',
      headers: { 'Content-Type': 'Application/JSON; charset=utf-8' }, body: '{"ageConfirmed":true,"rulesAccepted":true}' });
    check('Application/JSON; charset=utf-8 accepted', upperCt.status === 200, String(upperCt.status));
    const slowCut = (payload) => new Promise(resolve => {
      const net = require('net'); const t0 = Date.now();
      const sock = net.connect(PORT, '127.0.0.1', () => sock.write(payload));
      const done = v => resolve(v + ' ' + (Date.now() - t0) + 'ms');
      sock.on('close', () => done('closed'));
      sock.on('error', () => done('error'));
      setTimeout(() => { sock.destroy(); done('still-open'); }, 4000);
    });
    const hdrCut = await slowCut(`GET /api/stats HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nX-Slow: `);
    check('partial-headers slowloris cut by header deadline', !hdrCut.startsWith('still-open'), hdrCut);
    const bodyCut = await slowCut(`POST /api/join HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"ageConfirmed":true`);
    check('partial-body drip cut by body deadline', !bodyCut.startsWith('still-open'), bodyCut);
    const afterSlow = await fetch(BASE + '/api/stats');
    check('server responsive after slowloris cuts', afterSlow.status === 200);
    const keepAliveCut = await new Promise(resolve => {
      const net = require('net'); const t0 = Date.now();
      const sock = net.connect(PORT, '127.0.0.1', () =>
        sock.write(`GET /api/stats HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nConnection: keep-alive\r\n\r\n`));
      let buf = '', sentSecond = false;
      const done = v => resolve(v + ' ' + (Date.now() - t0) + 'ms');
      sock.on('data', d => { buf += d;
        if (!sentSecond && buf.includes('\r\n\r\n')) { sentSecond = true;
          sock.write(`GET /api/stats HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nX-Slow: `); } });
      sock.on('close', () => done(sentSecond ? 'closed' : 'closed-early'));
      sock.on('error', () => done('error'));
      setTimeout(() => { sock.destroy(); done('still-open'); }, 5000);
    });
    check('keep-alive second-request header drip also cut', keepAliveCut.startsWith('closed '), keepAliveCut);

    console.log('— invite brute-force + join rate limit —');
    let limited = false;
    for (let i = 0; i < 8; i++) {
      const r = await post('/api/action', { clientId: a.id, type: 'join_invite', code: 'DEADBEEF' });
      if (r.status === 429) { limited = true; break; }
    }
    check('failed invite joins rate-limited (429)', limited);
    let joinLimited = false;
    for (let i = 0; i < 30; i++) {
      const r = await post('/api/join', { ageConfirmed: true, rulesAccepted: true, prefs: {} });
      if (r.status === 429) { joinLimited = true; break; }
    }
    check('join flood rate-limited (429)', joinLimited);

    console.log('— rate-bucket churn (IP rotation) stays bounded —');
    const srv2 = spawn('node', ['server.js'], { cwd: __dirname,
      env: { ...process.env, PORT: '3197', TRUST_PROXY: '1',
             AJNABI_RATE_BUCKETS_MAX: '50', AJNABI_RATE_JOIN: '3', AJNABI_RATE_ACTION: '100000' } });
    try {
      const B2 = 'http://127.0.0.1:3197';
      for (let i = 0; i < 50; i++) { try { await fetch(B2 + '/api/stats'); break; } catch { await sleep(100); } }
      let churnOk = 0;
      for (let i = 0; i < 200; i++) {
        const r = await fetch(B2 + '/api/action', { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.0.${i}.1` },
          body: JSON.stringify({ clientId: 'nope', type: 'cancel_queue' }) });
        if (r.status === 404) churnOk++;
        await r.text();
      }
      check('200 distinct-IP actions handled under bucket churn', churnOk === 200, String(churnOk));
      let join429 = false;
      for (let i = 0; i < 6; i++) {
        const r = await fetch(B2 + '/api/join', { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.99.99.99' },
          body: JSON.stringify({ ageConfirmed: true, rulesAccepted: true, prefs: {} }) });
        if (r.status === 429) join429 = true;
        await r.text();
      }
      check('join rate limit still enforced after bucket churn', join429);
      const badXff = await fetch(B2 + '/api/join', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': 'not-an-ip; evil' },
        body: JSON.stringify({ ageConfirmed: true, rulesAccepted: true, prefs: {} }) });
      check('non-IP forwarded header ignored (falls back to socket IP)', badXff.status === 200, String(badXff.status));
    } finally { srv2.kill(); }

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  } finally { server.kill(); }
})().catch(e => { console.error('TEST ERROR', e); process.exitCode = 1; });
