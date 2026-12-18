// Canary proof: message content is relayed live and stored NOWHERE
// server-side — not in Durable Object storage, not in logs, not in room
// state after the chat ends. Drives the real Matchmaker class with a fake
// ctx whose storage records every put.
import { Matchmaker } from './src/worker.js';

let pass = 0, fail = 0;
const ok = (name, cond) => { cond ? (pass++, console.log('  ok  ', name)) : (fail++, console.log('  FAIL', name)); };

const puts = [];
const store = new Map();
const ctx = {
  storage: {
    async get(k) {
      if (Array.isArray(k)) return new Map(k.map(x => [x, store.get(x)]));
      return store.get(k);
    },
    async put(entries) { puts.push(JSON.stringify(entries)); for (const [k, v] of Object.entries(entries)) store.set(k, v); },
    async delete(keys) { for (const k of [].concat(keys)) store.delete(k); },
    async setAlarm() {}, async getAlarm() { return null; },
  },
  blockConcurrencyWhile: fn => fn(),
  setWebSocketAutoResponse() {},
  getWebSockets: () => [],
  acceptWebSocket() {},
};
globalThis.WebSocketRequestResponsePair = class { constructor(a, b) { this.a = a; this.b = b; } };

const logs = [];
const origLog = console.log;
console.log = (...a) => logs.push(a.join(' '));

const m = new Matchmaker(ctx, {});
await new Promise(r => setTimeout(r, 10));

function fakeWs(ip, country) {
  const ws = { att: { clientId: null, ip, country }, sent: [],
    serializeAttachment(a) { this.att = a; },
    deserializeAttachment() { return this.att; },
    send(s) { this.sent.push(JSON.parse(s)); },
    close() {} };
  return ws;
}
const send = (ws, msg) => m.webSocketMessage(ws, JSON.stringify(msg));
const a = fakeWs('1.1.1.1', 'IN'), b = fakeWs('2.2.2.2', 'JP');
await send(a, { kind: 'join', id: 1, ageConfirmed: true, rulesAccepted: true, prefs: { lang: 'English', country: 'IN' } });
await send(b, { kind: 'join', id: 1, ageConfirmed: true, rulesAccepted: true, prefs: { lang: 'English', country: 'JP' } });
await send(a, { kind: 'action', id: 2, type: 'queue' });
await send(b, { kind: 'action', id: 2, type: 'queue' });

const CANARY = 'CANARY-' + Math.random().toString(36).slice(2) + '-never-store-me';
const plainAck = await send(a, { kind: 'action', id: 30, type: 'message', text: CANARY });
const plainRejected = a.sent.some(e => e.kind === 'ack' && e.id === 30 && e.result?.error === 'e2ee_required');
await send(a, { kind: 'action', id: 3, type: 'message', enc: {iv:'AAAAAAAAAAAAAAAA',ct:'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'} });
const relayed = b.sent.some(e => e.type === 'message' && e.data.enc?.ct && !JSON.stringify(e.data).includes(CANARY));
// media consent + chunk relay; canary embedded in the base64 payload
await send(a, { kind: 'action', id: 40, type: 'media_request', mime: 'video/mp4', name: 'clip.mp4', size: 500 });
await send(b, { kind: 'action', id: 41, type: 'media_accept' });
const mp4 = Buffer.alloc(500, 7);
mp4.write('ftyp', 4); mp4.write(CANARY, 16);
const photoData = mp4.toString('base64');
await send(a, { kind: 'action', id: 42, type: 'media_chunk', seq: 0, total: 1, data: photoData });
const photoRelayed = b.sent.some(e => e.type === 'media_chunk' && e.data.data === photoData);
await send(a, { kind: 'action', id: 4, type: 'block', text: CANARY });
await m.flushSave(); // force any pending metadata write out
const stateAfterEnd = JSON.stringify(m.state);
const roomsLeft = Object.values(m.state.rooms).filter(r => !r.ended).length;
console.log = origLog;

ok('plaintext message rejected (e2ee_required)', plainRejected);
ok('ciphertext relayed live, canary not on wire', relayed);
ok('media chunk relayed live after consent', photoRelayed);
ok('media bytes absent from DO storage puts', !puts.join('').includes(photoData.slice(0, 60)));
ok('canary absent from every DO storage put', !puts.join('').includes(CANARY));
ok('canary absent from persisted DO storage', !JSON.stringify([...store.values()]).includes(CANARY));
ok('canary absent from server logs', !logs.join('').includes(CANARY));
ok('canary absent from room/client state after chat ended', !stateAfterEnd.includes(CANARY));
ok('no live room remains after block/end', roomsLeft === 0);
console.log(`\ncanary: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
