// Auto-delete + report-removal regressions (2026-12-18).
// Every end path: canary message exists nowhere server-side afterwards,
// both sides get chat_ended (client wipes DOM/media/draft on that signal),
// and the report system is gone (no UI, no action, no admin endpoint).
import { readFileSync } from 'node:fs';
import { Matchmaker } from './src/worker.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? (pass++, console.log('  ok  ', name)) : (fail++, console.log('  FAIL', name, extra)); };

const puts = [], store = new Map();
const ctx = {
  storage: {
    async get(k) { return Array.isArray(k) ? new Map(k.map(x => [x, store.get(x)])) : store.get(k); },
    async put(entries) { puts.push(JSON.stringify(entries)); for (const [k, v] of Object.entries(entries)) store.set(k, v); },
    async delete(keys) { for (const k of [].concat(keys)) store.delete(k); },
    async setAlarm() {}, async getAlarm() { return null; },
  },
  blockConcurrencyWhile: fn => fn(),
  setWebSocketAutoResponse() {}, getWebSockets: () => [], acceptWebSocket() {},
};
globalThis.WebSocketRequestResponsePair = class { constructor(a, b) { this.a = a; this.b = b; } };
const m = new Matchmaker(ctx, {});
await new Promise(r => setTimeout(r, 10));
// legacy stored report queue/bans must be purged on load
ok('no reports/bans in state', !('reports' in m.state) && !('bans' in m.state));

let ipN = 0;
function fakeWs(country) {
  const ws = { att: { clientId: null, ip: '10.0.0.' + (++ipN), country }, sent: [],
    serializeAttachment(a) { this.att = a; }, deserializeAttachment() { return this.att; },
    send(s) { this.sent.push(JSON.parse(s)); }, close() {} };
  return ws;
}
const send = (ws, msg) => m.webSocketMessage(ws, JSON.stringify(msg));
const ackOf = (ws, id) => ws.sent.filter(x => x.kind === 'ack' && x.id === id).at(-1)?.result;
const evOf = (ws, type) => ws.sent.filter(x => x.kind === 'event' && x.type === type).at(-1)?.data;
async function pair() {
  const a = fakeWs('IN'), b = fakeWs('JP');
  await send(a, { kind: 'join', id: 1, ageConfirmed: true, rulesAccepted: true, prefs: { lang: 'English', country: 'IN' } });
  await send(b, { kind: 'join', id: 1, ageConfirmed: true, rulesAccepted: true, prefs: { lang: 'English', country: 'JP' } });
  await send(a, { kind: 'action', id: 2, type: 'queue' });
  await send(b, { kind: 'action', id: 2, type: 'queue' });
  return [a, b];
}
async function pathTest(name, endFn, reason) {
  const [a, b] = await pair();
  const CANARY = 'AUTODEL-' + name + '-' + Math.random().toString(36).slice(2);
  await send(a, { kind: 'action', id: 3, type: 'message', enc: {iv:'AAAAAAAAAAAAAAAA',ct:'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'} });
  const relayed = !!evOf(b, 'message')?.enc?.ct && !JSON.stringify(evOf(b,'message')).includes(CANARY);
  await endFn(a, b);
  await m.flushSave();
  const endedA = evOf(a, 'chat_ended'), endedB = evOf(b, 'chat_ended');
  ok(name + ': canary relayed, both got chat_ended(' + reason + ')',
    relayed && endedA?.reason === reason && endedB?.reason === reason,
    JSON.stringify([endedA, endedB]));
  ok(name + ': canary nowhere server-side after end',
    !JSON.stringify(m.state).includes(CANARY) && !puts.join('').includes(CANARY) &&
    !JSON.stringify([...store.values()]).includes(CANARY));
  return [a, b];
}
await pathTest('skip', a => send(a, { kind: 'action', id: 4, type: 'skip' }), 'skipped');
await pathTest('block', a => send(a, { kind: 'action', id: 4, type: 'block' }), 'blocked');
await pathTest('partner-left', async (a, b) => {
  const c = m.client(b.att.clientId); m.dropClient(c); // disconnect grace expiry path
}, 'left');
// chat-again decline/timeout: room tombstone expires via alarm, canary absent
{
  const [a, b] = await pathTest('again-window', a => send(a, { kind: 'action', id: 4, type: 'skip' }), 'skipped');
  for (const room of Object.values(m.state.rooms)) if (room.ended) room.endedAt = Date.now() - 26000;
  await m.alarm();
  ok('chat-again timeout: ended room tombstone deleted',
    !Object.values(m.state.rooms).some(r => r.ended));
}
// report system gone
{
  const [a, b] = await pair();
  await send(a, { kind: 'action', id: 9, type: 'report', reason: 'spam' });
  ok('report action rejected as unknown', ackOf(a, 9)?.error === 'unknown_action', JSON.stringify(ackOf(a, 9)));
  ok('report attempt did not end chat', !evOf(a, 'chat_ended') && !evOf(b, 'chat_ended'));
  const admin = await m.fetch(new Request('http://x/api/admin/reports', { headers: { 'x-msa-ip': '9.9.9.9' } }));
  ok('admin report endpoint gone (426 ws-only, no queue)', admin.status === 426, String(admin.status));
}
// client source: instant wipe wiring + no report UI/copy
{
  const shell = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
  const { readdirSync } = await import('node:fs');
  const bundle = readdirSync(new URL('./public/', import.meta.url))
    .filter(f => /^app-[a-f0-9]+\.js$/.test(f))
    .map(f => readFileSync(new URL('./public/' + f, import.meta.url), 'utf8')).join('');
  const html = shell + bundle;
  const canon = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  ok('chat_ended wipes before modal/next', canon.includes('histEnd();clearChat();if(skipping)') && canon.includes('else showEnded') && html.includes('clearChat'));
  ok('wipe revokes media blob urls + clears draft/icebreaker/handle',
    canon.includes('mediaUrls.splice(0).forEach(u=>URL.revokeObjectURL(u))') &&
    canon.includes("$('mInput').value=''") && canon.includes("$('iceText').textContent=''") &&
    canon.includes("$('socHandle').value=''") && html.includes('revokeObjectURL'));
  ok('pagehide + bfcache pageshow wipe', canon.includes("addEventListener('pagehide'") && canon.includes('e.persisted') && html.includes('pagehide'));
  ok('no report UI/picker/action in client',
    !html.includes('reportBtn') && !html.includes('repModal') && !html.includes("act('report'") &&
    !canon.includes('reportBtn'));
  ok('history opt-in default off (auto-delete default)',
    canon.includes("localStorage.getItem('msa_history_on')==='1'") && canon.includes('if(!histEnabled())histClear()') && html.includes('msa_history_on'));
  ok('Skip + Block still present', html.includes('id="nextBtn"') && html.includes('id="blockBtn"'));
  // Start-button regression (2026-12-18): removed 18+ checkbox left $('gate')
  // refs; hideNotice() threw on Start tap, nothing happened. Every $('id')
  // reference must exist in the page.
  for (const [label, src, idSrc] of [['cloudflare', bundle, shell], ['canonical', canon, canon]]) {
    const ids = new Set([...idSrc.matchAll(/id="([^"]+)"/g)].map(x => x[1]));
    const missing = [...new Set([...src.matchAll(/\$\('([A-Za-z0-9_-]+)'\)/g)].map(x => x[1]))]
      .filter(id => !ids.has(id));
    ok(label + ' client: no missing element refs (Start tap cannot throw)', missing.length === 0, missing.join(','));
  }
}
console.log(`\nautodelete: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
