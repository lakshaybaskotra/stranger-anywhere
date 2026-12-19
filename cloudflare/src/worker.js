// Stranger Anywhere — Cloudflare Workers + Durable Objects port.
//
// Architecture (launch scale, deliberately simple):
//   Worker  : serves the static page/flags (Workers Static Assets), injects a
//             per-response CSP nonce into the page, routes /api/* to the DO,
//             and passes the real edge country (CF-IPCountry / request.cf)
//             and client IP to the DO over internal headers.
//   Matchmaker Durable Object (ONE global instance): queue, rooms, invites,
//             games — the same state machine as ../server.js, over WebSockets
//             with the Hibernation API so idle connections cost no duration.
//             Per-room DOs were rejected for launch: chat-again, block pairs,
//             invites and stats all cross room boundaries, and one DO handles
//             thousands of text users. Shard by language later if needed.
//
// Privacy invariants (same as the Node version):
//   - Message text is relayed live and NEVER stored: not in DO storage, not
//     in logs. Chat history lives only in each user's browser.
//   - DO storage holds only session/room METADATA (prefs, queue position,
//     game picks, invite codes) so state survives hibernation/eviction.
//   - Free speech for adults: no profanity filter, no redaction. Only
//     technical caps (size, flood rate). 18+ gate enforced server-side.
//   - Country comes from the Cloudflare edge when available (overrides the
//     self-declared picker); unknown stays "Country not shared" (XX).
import { ICE_BANKS, iceBankFor, WYR, COUNTRY_REGION, CHAT_LANGS, UI_LANGS } from './content.js';

// Matching is instant + random (Lakshay 2026-12-18): preferences only
// break ties among people already waiting; they never delay a match.
const CHAT_AGAIN_MS = 25000;
const DISCONNECT_GRACE_MS = 4000;
const GAME_PROPOSAL_MS = 30000;
const GAME_COOLDOWN_MS = 60000;
const GAME_MAX_PROPOSALS = 5;
const IDLE_CLIENT_MS = 120000;
const MAX_CLIENTS_DEFAULT = 10000; // env MAX_CLIENTS raises it on Paid (DO WS ceiling ~32,768)
const MAX_PER_IP_DEFAULT = 25;   // concurrent sessions per IP (abuse cap; NAT-friendly)
const SAVE_COALESCE_MS = 10000; // 10s: at most ~8.6k flushes/day, rows-written safe   // structural saves coalesce; messages never save
const STATS_MIN_MS = 1000; // fresher queue position; broadcast is internal sends only
const MSG_MAX_CHARS = 10000;
const MSG_RATE_MAX = 30;
const MSG_RATE_WINDOW_MS = 5000;
const QUEUE_SCAN_MAX = 120; // O(n^2) preference scan cap; oldest-first fairness
const INVITE_TTL_MS = 30 * 60 * 1000;
const MEDIA_PROPOSAL_MS = 30000;
const MEDIA_COOLDOWN_MS = 60000;
const MEDIA_MAX_PROPOSALS = 5;
const MEDIA_GRANT_MS = 120000;
const CALL_PROPOSAL_MS = 30000;
const CALL_COOLDOWN_MS = 60000;
const CALL_MAX_PROPOSALS = 5;
const QUEUE_SWEEP_MS = 1500;
const QUEUE_TTL_MS = 20 * 60 * 1000; // connected-but-AFK queue ghosts expire; client returns home with a notice // watchdog rematch: missed-match waiters recover in <=1.5s, not 5s
const MEDIA_MAX_BYTES = 10 * 1024 * 1024; // 10 MB hard cap, chunked relay
const MEDIA_CHUNK_B64 = 400000; // ~300 KB per chunk
const MEDIA_MIMES = new Set(['image/jpeg','image/png','image/webp','image/gif',
  'video/mp4','video/webm','video/quicktime']); // photo + video only
const MEDIA_EXTS = {
  'image/jpeg': ['.jpg', '.jpeg'], 'image/png': ['.png'],
  'image/webp': ['.webp'], 'image/gif': ['.gif'],
  'video/mp4': ['.mp4', '.m4v'], 'video/webm': ['.webm'],
  'video/quicktime': ['.mov'],
};
const MAX_WS_FRAME = 430000; // one 300KB media chunk as base64 + JSON overhead
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVITE_CODE_RE = /^[0-9A-F]{12}$/;
const SESSION_TOKEN_MS = 12 * 3600 * 1000; // clientId rotates on every new-socket join; hard expiry 12h
const HEX64_RE = /^[0-9a-f]{64}$/;
const BLOCKKEY_RE = /^[0-9a-f]{32}$/;
async function sha256hex(str) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join('');
}
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const B64URL_RE = /^[A-Za-z0-9_-]{40,50}$/;
// E2EE envelope: server sees only {iv, ct} base64. Keys are ECDH P-256
// generated per chat on each device and never sent anywhere; only the
// public half is relayed. Plaintext message bodies are rejected outright.
function sanitizeEnc(enc, maxCtChars) {
  if (!enc || typeof enc !== 'object' || Array.isArray(enc)) return null;
  const iv = typeof enc.iv === 'string' ? enc.iv : '';
  const ct = typeof enc.ct === 'string' ? enc.ct : '';
  if (iv.length !== 16 || !B64_RE.test(iv)) return null; // 12-byte AES-GCM IV
  if (ct.length < 24 || ct.length > maxCtChars || ct.length % 4 !== 0 || !B64_RE.test(ct)) return null;
  return { iv, ct };
}
function timingSafeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !a.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function sanitizeMediaMeta(body) {
  const mime = String(body.mime || '').slice(0, 60).toLowerCase();
  const name = safeSlice(stripCtl(String(body.name || 'file').slice(0, 200)), 80)
    .replace(/[\\/]/g, '_') || 'file';
  const size = Number(body.size);
  if (!MEDIA_MIMES.has(mime)) return null;
  // Extension must agree with the declared type: "photo.jpg" consent must
  // never deliver something the receiver's OS treats as another file type.
  if (!MEDIA_EXTS[mime].some(ext => name.toLowerCase().endsWith(ext))) return null;
  if (!Number.isInteger(size) || size <= 0 || size > MEDIA_MAX_BYTES) return null;
  const kind = mime.startsWith('image/') ? 'image' : 'video';
  // Original filenames can leak identity/location ("IMG_2026_home.jpg") and
  // showed on the accept screen: only a generic name ever reaches the peer.
  const generic = { 'image/jpeg': 'photo.jpg', 'image/png': 'photo.png',
    'image/webp': 'photo.webp', 'image/gif': 'photo.gif',
    'video/mp4': 'video.mp4', 'video/webm': 'video.webm',
    'video/quicktime': 'video.mov' }[mime];
  return { mime, name: generic, size, kind };
}
// First-chunk magic bytes must match the declared type, so consent for a
// photo/video cannot be used to smuggle an executable/HTML payload that a
// receiver might save and open. (Declared MIME alone is attacker-controlled.)
function mediaMagicOk(mime, b64) {
  let bin;
  try { bin = atob(b64.slice(0, 64)); } catch { return false; }
  const b = i => bin.charCodeAt(i);
  const ascii = (from, str) => [...str].every((ch, i) => bin[from + i] === ch);
  switch (mime) {
    case 'image/jpeg': return b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff;
    case 'image/png': return b(0) === 0x89 && ascii(1, 'PNG') && b(4) === 0x0d && b(5) === 0x0a;
    case 'image/webp': return ascii(0, 'RIFF') && ascii(8, 'WEBP');
    case 'image/gif': return ascii(0, 'GIF87a') || ascii(0, 'GIF89a');
    case 'video/webm': return b(0) === 0x1a && b(1) === 0x45 && b(2) === 0xdf && b(3) === 0xa3;
    case 'video/mp4':
    case 'video/quicktime': return ascii(4, 'ftyp');
    default: return false;
  }
}


const now = () => Date.now();
const uid = () => crypto.randomUUID();
const stripCtl = s => s.replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, '');
const safeSlice = (s, n) => { const out = s.slice(0, n); return /[\uD800-\uDBFF]$/.test(out) ? out.slice(0, -1) : out; };
// Contact detector: never blocks/edits, only triggers a one-time sender hint.
const CONTACT_RE = /[\w.+-]{1,64}@[\w-]{1,63}\.[\w.]{2,24}|https?:\/\/\S{1,200}|\bwww\.\S{1,200}|(\+?\d[\s-]?){10,15}/i;
const GAME_NAMES = new Set(['wyr', 'rps', 'number']);
const LANG_BRIDGES = [['Hinglish','Hindi'],['Hinglish','English'],['Hindi','Urdu'],['Indonesian','Malay'],['Spanish','Portuguese']];

function sanitizePrefs(p, edgeCountry) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) p = {};
  const pick = (v, list, dflt) => list.includes(v) ? v : dflt;
  // Edge country (real, from Cloudflare) wins over the self-declared picker.
  // Country is LOCKED to the Cloudflare edge value. Client-sent country
  // is ignored entirely (spoof-proof); unknown edge = XX, never a guess.
  const raw = String(edgeCountry || 'XX').slice(0, 2).toUpperCase();
  const tz = Number(p.tz);
  return {
    lang: pick(p.lang, CHAT_LANGS, 'Any'),
    uiLang: pick(p.uiLang, UI_LANGS, 'en'),
    vibe: pick(p.vibe, ['Any', 'Casual', 'Deep talk', 'Funny', 'Advice', 'Language practice'], 'Any'),
    tags: Array.isArray(p.tags) ? [...new Set(p.tags.slice(0, 12).map(t => safeSlice(stripCtl(String(t).slice(0, 64)).toLowerCase(), 24)).filter(Boolean))].slice(0, 3) : [],
    country: COUNTRY_REGION[raw] ? raw : 'XX',
    region: pick(p.region, ['anywhere', 'same-region', 'different-country'], 'anywhere'),
    tz: Number.isFinite(tz) ? Math.max(-720, Math.min(840, Math.round(tz))) : null,
  };
}
function langScore(a, b) {
  // Exact specific language beats a bridge pair, which beats "Any":
  // choosing a language must actually prefer people who chose it too.
  if (a !== 'Any' && a === b) return 4;
  if (a !== 'Any' && b !== 'Any' &&
      LANG_BRIDGES.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) return 3;
  if (a === 'Any' || b === 'Any') return 1;
  return 0;
}
// One side's region wish: 'anywhere' (no wish), 'met', 'unmet', or
// 'unknown' (a country is XX, so the wish cannot be verified either way).
function regionStateFor(me, other) {
  const pref = me.prefs.region || 'anywhere';
  if (pref === 'anywhere') return 'anywhere';
  const myC = me.prefs.country, theirC = other.prefs.country;
  if (!myC || !theirC || myC === 'XX' || theirC === 'XX') return 'unknown';
  if (pref === 'different-country') return myC !== theirC ? 'met' : 'unmet';
  if (pref === 'same-region') {
    const r1 = COUNTRY_REGION[myC], r2 = COUNTRY_REGION[theirC];
    if (!r1 || !r2) return 'unknown';
    return r1 === r2 ? 'met' : 'unmet';
  }
  return 'anywhere';
}
function compatScore(a, b) {
  const ls = langScore(a.prefs.lang, b.prefs.lang);
  let s = ls;
  // Exact vibe beats one-sided Any beats both-Any; a vibe mismatch earns 0.
  // (Before, Any scored the same as an exact match, so picking a vibe did
  // not actually prefer people who picked the same one.)
  const vibeExact = a.prefs.vibe !== 'Any' && a.prefs.vibe === b.prefs.vibe;
  if (vibeExact) s += 3;
  else if ((a.prefs.vibe === 'Any') !== (b.prefs.vibe === 'Any')) s += 1;
  const shared = a.prefs.tags.filter(t => b.prefs.tags.includes(t));
  s += shared.length * 2;
  const rA = regionStateFor(a, b), rB = regionStateFor(b, a);
  const regionMet = rA === 'met' || rB === 'met';
  const regionUnmet = rA === 'unmet' || rB === 'unmet';
  if (regionMet && !regionUnmet) s += 2;
  // "Preference match" is only claimed when a specific wish was really met
  // (same/bridge language, same vibe, a shared interest, or a verified
  // region wish) — two all-Any users are an honest anyone match.
  const specificMet = ls >= 3 || vibeExact || shared.length > 0 || (regionMet && !regionUnmet);
  return { score: s, shared, langOk: ls > 0, regionOk: !regionUnmet,
           prefOk: ls > 0 && !regionUnmet && specificMet && s >= 3 };
}
const randInt = n => crypto.getRandomValues(new Uint32Array(1))[0] % n;

// ------------------------------------------------------------------ the DO
export class Matchmaker {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sockets = new Map();      // clientId -> WebSocket (live only)
    this.rateBuckets = new Map();  // kind:ip -> [timestamps] (live only)
    this.lastStatsAt = 0;
    this.statsPending = false;
    this.dirty = false;          // structural state changed since last flush
    this.saveDueAt = 0;
    this.nextAlarmAt = 0;        // avoid redundant setAlarm storage writes
    this.lastAlarmScanAt = 0;
    this.ipSessions = new Map(); // ip -> live session count (abuse cap)
    this.ipConns = new Map();    // ip -> live socket count incl. unjoined
    this.presence = new Map();   // browser presence id -> {exp, ip} (in-memory only, never persisted)
    this.presenceByIp = new Map(); // ip -> Set(tab): bounds fake-online inflation per IP
    this.socketPresence = new Map(); // clientId -> presence id, so queue+landing count once
    this.maxClients = Number(env.MAX_CLIENTS) || MAX_CLIENTS_DEFAULT;
    this.maxPerIp = Number(env.MAX_PER_IP) || MAX_PER_IP_DEFAULT;
    // Auto ping/pong without waking the DO from hibernation.
    try { this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); } catch {}
    this.state = { clients: {}, queue: [], rooms: {}, invites: {} };
    this.ctx.blockConcurrencyWhile(async () => {
      // Chunked state (state:meta + state:0..n): a single value caps at
      // 2 MiB, which the whole-state blob would hit around ~2-3k clients.
      const meta = await this.ctx.storage.get('state:meta');
      if (meta && meta.chunks) {
        const parts = await this.ctx.storage.get(
          Array.from({ length: meta.chunks }, (_, i) => 'state:' + i));
        try { this.state = JSON.parse([...parts.values()].join('')); } catch {}
      } else {
        const saved = await this.ctx.storage.get('state'); // pre-scale format
        if (saved) this.state = saved;
      }
      // State maps must never resolve through Object.prototype: a crafted
      // clientId like "__proto__"/"constructor" previously matched the
      // prototype itself and mutated it. Null-prototype maps + UUID checks.
      for (const k of ['clients', 'rooms', 'invites'])
        this.state[k] = Object.assign(Object.create(null), this.state[k] || {});
      delete this.state.reports; delete this.state.bans; /* report system removed: purge any stored queue/bans */
      if (!Array.isArray(this.state.queue)) this.state.queue = [];
      // Rebuild live socket registry from hibernated sockets' attachments.
      for (const ws of this.ctx.getWebSockets()) {
        const att = ws.deserializeAttachment();
        if (att && att.ip) this.ipConns.set(att.ip, (this.ipConns.get(att.ip) || 0) + 1);
        if (att && att.countedIp)
          this.ipSessions.set(att.countedIp, (this.ipSessions.get(att.countedIp) || 0) + 1);
        if (att && att.clientId && this.client(att.clientId)) {
          this.sockets.set(att.clientId, ws);
          if (att.presenceId) this.socketPresence.set(att.clientId, att.presenceId);
          this.state.clients[att.clientId].disconnectedAt = null;
        }
      }
    });
  }

  // ---- persistence: metadata only, never message text.
  // save() only marks dirty; flushSave() (from alarm, coalesced) writes.
  // Chat messages/typing never mark dirty, so a busy chat costs zero
  // storage writes. Worst case on eviction: last ~2s of metadata, which
  // degrades to re-queue, never to lost messages (none are stored).
  save() {
    if (!this.dirty) { this.dirty = true; this.saveDueAt = now() + SAVE_COALESCE_MS; }
  }
  async flushSave() {
    if (!this.dirty) return;
    this.dirty = false;
    // Social handles + media filenames are private/ephemeral: never persist
    // them in DO storage, even though the live room state holds them.
    const json = JSON.stringify(this.state, (k, v) =>
      k === 'social' ? {} : (k === 'handle' || k === 'deviceHash' || k === 'presenceId') ? undefined : k === 'name' && typeof v === 'string' ? 'file' : v);
    const CHUNK = 400000;
    const chunks = Math.max(1, Math.ceil(json.length / CHUNK));
    const entries = { 'state:meta': { chunks, at: now() } };
    for (let i = 0; i < chunks; i++) entries['state:' + i] = json.slice(i * CHUNK, (i + 1) * CHUNK);
    await this.ctx.storage.put(entries);
    const prev = this.savedChunks || 0;
    if (prev > chunks)
      await this.ctx.storage.delete(Array.from({ length: prev - chunks }, (_, i) => 'state:' + (chunks + i)));
    this.savedChunks = chunks;
  }
  client(id) { return typeof id === 'string' && UUID_RE.test(id) && Object.hasOwn(this.state.clients, id) ? this.state.clients[id] : null; }
  connected(c) { return !!(c && this.sockets.has(c.id)); }
  onlineCount() {
    // Exact people: union of fresh landing heartbeats and joined sockets,
    // keyed by the same per-browser presence id. The old max(sockets,
    // presence) over-counted whenever a stale heartbeat (45s, no leave
    // signal) or an extra tab lingered: 2 people showed as 3.
    const t = now();
    for (const [id, rec] of this.presence) if (rec.exp <= t) this.dropPresence(id);
    const people = new Set(this.presence.keys());
    for (const id of this.sockets.keys()) people.add(this.socketPresence.get(id) || ('sock:' + id));
    return people.size;
  }
  dropPresence(tab) {
    const rec = this.presence.get(tab);
    if (!rec) return;
    this.presence.delete(tab);
    const set = this.presenceByIp.get(rec.ip);
    if (set) { set.delete(tab); if (!set.size) this.presenceByIp.delete(rec.ip); }
  }
  partnerOf(c) {
    if (!c || !c.roomId) return null;
    const room = this.state.rooms[c.roomId];
    if (!room) return null;
    return this.client(room.a === c.id ? room.b : room.a);
  }
  send(c, type, data) {
    if (!c) return;
    const ws = this.sockets.get(c.id);
    if (!ws) return;
    try { ws.send(JSON.stringify({ kind: 'event', type, data: data || {} })); } catch {}
  }
  broadcastStats() {
    // Only queue/idle clients render stats (online count, queue position);
    // people mid-chat never see it, so don't pay O(all sockets) per change.
    const t = now(), wait = STATS_MIN_MS - (t - this.lastStatsAt);
    if (wait > 0) { this.statsPending = true; return; } // alarm flushes
    this.lastStatsAt = t; this.statsPending = false;
    const pos = new Map(this.state.queue.map((id, i) => [id, i + 1]));
    const online = this.onlineCount();
    for (const id of this.sockets.keys()) {
      const c = this.client(id);
      if (c && c.state !== 'chat')
        this.send(c, 'stats', { online, inQueue: this.state.queue.length, position: pos.get(id) || null });
    }
  }
  rateLimited(kind, ip) {
    const conf = { join: [Number(this.env.JOIN_PER_MIN) || 600, 60000], joinDevice: [30, 60000], action: [300, 60000], inviteFail: [15, 600000], typing: [180, 60000], message: [420, 60000], stats: [120, 60000], callSignal: [600, 60000], ice: [20, 60000] }[kind];
    const key = kind + ':' + ip, t = now();
    const arr = (this.rateBuckets.get(key) || []).filter(x => t - x < conf[1]);
    if (arr.length >= conf[0]) { this.rateBuckets.set(key, arr); return true; }
    arr.push(t); this.rateBuckets.set(key, arr);
    if (this.rateBuckets.size > 10000) this.rateBuckets.delete(this.rateBuckets.keys().next().value);
    return false;
  }

  // ---- alarm: all timers from the Node version become deadlines here
  async scheduleAlarm() {
    const t = now();
    // Full deadline scan is O(clients+rooms+sockets); actions arrive in
    // bursts, so coalesce scans to 2/s. Deadlines slip by <500ms at most.
    if (t - this.lastAlarmScanAt < 500 && this.nextAlarmAt > t) return;
    this.lastAlarmScanAt = t;
    let next = Infinity;
    const consider = ts => { if (ts && ts > t && ts < next) next = ts; };
    for (const room of Object.values(this.state.rooms)) {
      if (room.gameProposal) consider(room.gameProposal.expiresAt);
      if (room.mediaProposal) consider(room.mediaProposal.expiresAt);
      if (room.callProposal) consider(room.callProposal.expiresAt);
      if (room.ended) consider(room.endedAt + CHAT_AGAIN_MS);
    }
    for (const inv of Object.values(this.state.invites)) consider(inv.expires);
    for (const c of Object.values(this.state.clients)) {
      if (c.disconnectedAt) consider(c.disconnectedAt + DISCONNECT_GRACE_MS);
      else if (!this.connected(c)) consider((c.lastSeen || 0) + IDLE_CLIENT_MS);
    }
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment();
      if (att && !att.clientId && att.connectedAt) consider(att.connectedAt + 30000);
    }
    for (const id of this.state.queue) { const c = this.client(id); if (c && c.queueSince) consider(c.queueSince + QUEUE_TTL_MS); }
    if (this.state.queue.length >= 2) consider(t + QUEUE_SWEEP_MS); // watchdog: eligible waiters must never spinner forever
    if (this.statsPending) consider(t + STATS_MIN_MS);
    if (this.dirty) consider(Math.max(this.saveDueAt, t + 250));
    if (next !== Infinity && next !== this.nextAlarmAt) {
      this.nextAlarmAt = next;
      await this.ctx.storage.setAlarm(next);
    }
  }
  async alarm() {
    this.nextAlarmAt = 0; this.lastAlarmScanAt = 0;
    const t = now();
    if (this.dirty && this.saveDueAt <= t) await this.flushSave();
    let mutated = false;
    // game + photo proposal timeouts
    for (const room of Object.values(this.state.rooms)) {
      const pp = room.mediaProposal;
      if (pp && !room.ended && pp.expiresAt <= t) {
        mutated = true;
        room.mediaProposal = null;
        room.mediaCooldownUntil[pp.from] = t + MEDIA_COOLDOWN_MS;
        this.send(this.client(pp.from), 'media_declined', { reason: 'timeout' });
        const from = this.client(pp.from);
        this.send(this.partnerOf(from), 'media_request_expired', {});
      }
      const cp = room.callProposal;
      if (cp && !room.ended && cp.expiresAt <= t) {
        mutated = true; room.callProposal = null;
        room.callCooldownUntil = room.callCooldownUntil || {};
        room.callCooldownUntil[cp.from] = t + CALL_COOLDOWN_MS;
        this.send(this.client(cp.from), 'call_declined', { reason: 'timeout' });
        this.send(this.partnerOf(this.client(cp.from)), 'call_request_expired', {});
      }
      const p = room.gameProposal;
      if (p && !room.ended && p.expiresAt <= t) {
        mutated = true;
        room.gameProposal = null;
        room.gameCooldownUntil[p.from] = t + GAME_COOLDOWN_MS;
        this.send(this.client(p.from), 'game_declined', { game: p.game, reason: 'timeout' });
        const from = this.client(p.from);
        this.send(this.partnerOf(from), 'game_proposal_expired', { game: p.game });
      }
      if (room.ended && room.endedAt + CHAT_AGAIN_MS <= t) {
        mutated = true;
        delete this.state.rooms[room.id];
        for (const id of [room.a, room.b]) {
          const c = this.client(id);
          if (c && c.roomId === room.id && c.state === 'ended') {
            c.roomId = null; c.state = 'idle';
            this.send(c, 'chat_again_expired', {});
          }
        }
      }
    }
    for (const [code, inv] of Object.entries(this.state.invites))
      if (inv.expires <= t) { mutated = true; delete this.state.invites[code]; }
    // disconnect grace + ghost reaping
    for (const c of Object.values(this.state.clients)) {
      if (c.disconnectedAt && !this.connected(c) && c.disconnectedAt + DISCONNECT_GRACE_MS <= t) { mutated = true; this.dropClient(c); }
      else if (!this.connected(c) && !c.disconnectedAt && t - (c.lastSeen || 0) > IDLE_CLIENT_MS) { mutated = true; this.dropClient(c); }
    }
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment();
      if (att && !att.clientId && att.connectedAt && att.connectedAt + 30000 <= t) {
        try { ws.close(4002, 'join_timeout'); } catch {}
      }
    }
    for (const id of [...this.state.queue]) {
      const c = this.client(id);
      if (c && c.queueSince && t - c.queueSince > QUEUE_TTL_MS) {
        mutated = true;
        this.state.queue = this.state.queue.filter(x => x !== id);
        c.state = 'idle'; c.queueSince = 0;
        this.send(c, 'queue_expired', {});
      }
    }
    if (this.matchWaiting()) mutated = true;
    this.broadcastStats();
    if (mutated) this.save();
    await this.scheduleAlarm();
  }

  // ---- matching (same logic as server.js)
  samePerson(a, b) {
    // One human can hold several sessions (second tab, in-app browser +
    // Safari, reconnect ghost): presence id is per-browser so online
    // counts them once, but each tab mints its own clientId. Matching
    // must therefore compare the DEVICE, not just the session — else a
    // lone user (online=1) gets matched with themselves.
    if (!a || !b) return false;
    if (a.id === b.id) return true;
    if (a.deviceHash && b.deviceHash && a.deviceHash === b.deviceHash) return true;
    if (a.blockKey && b.blockKey && a.blockKey === b.blockKey) return true;
    if (a.presenceId && b.presenceId && a.presenceId === b.presenceId) return true;
    return false;
  }
  blockedPair(a, b) {
    if (this.samePerson(a, b)) return true;
    if (a.blocked.includes(b.id) || b.blocked.includes(a.id)) return true;
    // Persistent device-local blocks: each client presents hashes of the
    // blockKeys it stored on its device; server matches against the
    // partner's blockKey (hash of their device hash). No raw device id,
    // no identity: clearing storage / a new device evades it (anonymous
    // design limit, stated in privacy copy).
    if (b.blockKey && (a.blockedKeys || []).includes(b.blockKey)) return true;
    if (a.blockKey && (b.blockedKeys || []).includes(a.blockKey)) return true;
    return false;
  }
  renameClient(c, newId) {
    // Session-token rotation: migrate every reference, old id dies here.
    const oldId = c.id;
    if (oldId === newId) return;
    delete this.state.clients[oldId];
    c.id = newId;
    this.state.clients[newId] = c;
    this.state.queue = this.state.queue.map(id => id === oldId ? newId : id);
    for (const inv of Object.values(this.state.invites))
      if (inv.hostId === oldId) inv.hostId = newId;
    for (const other of Object.values(this.state.clients))
      if (other.blocked) other.blocked = other.blocked.map(id => id === oldId ? newId : id);
    const rekey = obj => { if (obj && Object.hasOwn(obj, oldId)) { obj[newId] = obj[oldId]; delete obj[oldId]; } };
    for (const room of Object.values(this.state.rooms)) {
      if (room.a === oldId) room.a = newId;
      if (room.b === oldId) room.b = newId;
      if (room.endedBy === oldId) room.endedBy = newId;
      if (room.gameProposal?.from === oldId) room.gameProposal.from = newId;
      if (room.mediaProposal?.from === oldId) room.mediaProposal.from = newId;
      if (room.callProposal?.from === oldId) room.callProposal.from = newId;
      if (room.callActive?.from === oldId) room.callActive.from = newId;
      if (room.mediaGrant?.for === oldId) room.mediaGrant.for = newId;
      for (const k of ['mediaCooldownUntil','mediaProposalCount','callCooldownUntil','callProposalCount','gameCooldownUntil',
        'gameProposalCount','chatAgain','social','socialNotifiedAt']) rekey(room[k]);
      for (const g of Object.values(room.games || {})) { rekey(g.picks); rekey(g.score); }
    }
    this.sockets.delete(oldId); this.socketPresence.delete(oldId);
  }
  repairQueue() {
    // Self-heal the queue on every sweep: drop duplicates/ghosts/ended,
    // restore state for anyone listed. A missed match (partner briefly
    // disconnected at join time, DO eviction, skip/leave races) must not
    // strand eligible waiters on a spinner forever.
    const seen = new Set(), q = [];
    // One queue slot per device: keep the LAST (newest) entry per
    // deviceHash, evict older same-device entries (ghost/second tab)
    // back home. Without this a lone user occupies two slots and
    // matches themselves while online honestly shows 1.
    const lastByDevice = new Map();
    this.state.queue.forEach((id, i) => {
      const c = this.client(id);
      const key = c && (c.deviceHash || c.blockKey || c.presenceId);
      if (key) lastByDevice.set(key, i);
    });
    this.state.queue.forEach((id, i) => {
      if (seen.has(id)) return; seen.add(id);
      const c = this.client(id);
      if (!c || c.state === 'chat' || c.state === 'ended' || c.state === 'invite_wait') return;
      const key = c.deviceHash || c.blockKey || c.presenceId;
      if (key && lastByDevice.get(key) !== i) {
        c.state = 'idle';
        this.send(c, 'session_replaced', {});
        return;
      }
      c.state = 'queue'; q.push(id);
    });
    const changed = q.length !== this.state.queue.length || q.some((id, i) => id !== this.state.queue[i]);
    this.state.queue = q;
    return changed;
  }
  matchWaiting() {
    let any = this.repairQueue();
    while (this.tryMatch()) any = true;
    return any;
  }
  tryMatch() {
    const { queue } = this.state;
    let best = null;
    const qn = Math.min(queue.length, QUEUE_SCAN_MAX);
    for (let i = 0; i < qn; i++) for (let j = i + 1; j < qn; j++) {
      const a = this.client(queue[i]), b = this.client(queue[j]);
      if (!a || !b || !this.connected(a) || !this.connected(b) || this.blockedPair(a, b)) continue;
      const { score, shared, prefOk } = compatScore(a, b);
      if (prefOk && (!best || score > best.score)) { best = { a, b, score, shared, kind: 'preference' }; }
    }
    if (!best) {
      // No preference pair waiting: match ANY waiting strangers right now,
      // random pair among the eligible. No fallback wait — skip is the
      // user's control if they don't like the match.
      // Random-start scan for the first eligible pair: no O(n^2) pairs
      // array allocation on every join (match latency under load).
      const start = qn > 1 ? randInt(qn) : 0;
      outer:
      for (let ii = 0; ii < qn; ii++) {
        const i = (start + ii) % qn;
        for (let jj = 1; jj < qn; jj++) {
          const j = (i + jj) % qn;
          if (j === i) continue;
          const a = this.client(queue[i]), b = this.client(queue[j]);
          if (!a || !b || !this.connected(a) || !this.connected(b) || this.blockedPair(a, b)) continue;
          const { score, shared } = compatScore(a, b);
          best = { a, b, score, shared, kind: 'anyone' };
          break outer;
        }
      }
    }
    if (!best) return false;
    this.startRoom(best.a, best.b, best.kind, best.shared);
    return true;
  }
  pickIcebreakerIdx(a, b, excludeIdx) {
    const small = [a, b].some(c => iceBankFor(c).length <= 8);
    const n = small ? 8 : 22;
    let i; do { i = randInt(n); } while (i === excludeIdx && n > 1);
    return i;
  }
  icebreakerFor(c, idx) { const bank = iceBankFor(c); return bank[idx % bank.length]; }
  startRoom(a, b, kind, shared) {
    // Hard guard for every path (queue, invite, chat-again): a person
    // is never their own stranger, whatever session ids they hold.
    if (!a || !b || this.samePerson(a, b)) return false;
    for (const c of [a, b]) {
      const qi = this.state.queue.indexOf(c.id);
      if (qi >= 0) this.state.queue.splice(qi, 1);
      c.state = 'chat';
    }
    const room = {
      id: uid(), a: a.id, b: b.id, ended: false, endReason: null, endedAt: 0, endedBy: null,
      icebreakerIdx: this.pickIcebreakerIdx(a, b, -1), icebreakerAt: 0,
      games: {
        wyr: { round: 0, question: null, picks: {}, active: false },
        rps: { round: 0, picks: {}, active: false, score: { [a.id]: 0, [b.id]: 0 }, draws: 0 },
        number: { round: 0, picks: {}, active: false, target: null, score: { [a.id]: 0, [b.id]: 0 }, draws: 0 },
      },
      gameProposal: null, activeGame: null,
      mediaProposal: null, mediaGrant: null, mediaCooldownUntil: {}, mediaProposalCount: {},
      callProposal: null, callActive: null, callCooldownUntil: {}, callProposalCount: {},
      gameCooldownUntil: {}, gameProposalCount: {},
      chatAgain: {}, social: {}, socialRevealed: false, socialNotifiedAt: {},
      msgCount: 0, gamesFinished: 0,
    };
    this.state.rooms[room.id] = room;
    a.roomId = room.id; b.roomId = room.id;
    const describe = (me, other) => ({
      kind, sharedTags: shared || [],
      partner: { blockKey: other.blockKey || null, country: other.prefs.country, region: COUNTRY_REGION[other.prefs.country] || null,
                 lang: other.prefs.lang, vibe: other.prefs.vibe, tags: other.prefs.tags, tz: other.prefs.tz },
      you: { country: me.prefs.country, lang: me.prefs.lang, vibe: me.prefs.vibe },
      icebreaker: this.icebreakerFor(me, room.icebreakerIdx),
    });
    this.send(a, 'matched', describe(a, b));
    this.send(b, 'matched', describe(b, a));
    this.broadcastStats();
    return true;
  }
  endRoom(room, reason, byId) {
    if (!room || room.ended) return;
    room.ended = true; room.endReason = reason; room.endedAt = now(); room.endedBy = byId;
    room.chatAgain = {}; room.social = {}; room.gameProposal = null; room.activeGame = null;
    room.mediaProposal = null; room.mediaGrant = null;
    room.callProposal = null; room.callActive = null;
    for (const id of [room.a, room.b]) {
      const c = this.client(id);
      if (!c) continue;
      c.state = 'ended';
      this.send(c, 'chat_ended', { reason, byYou: id === byId, chatAgainMs: CHAT_AGAIN_MS });
    }
    this.matchWaiting(); // waiting strangers pair up even while others chat/skip
    this.broadcastStats();
  }
  leaveRoom(c, reason) {
    const room = this.state.rooms[c.roomId];
    if (room && !room.ended) this.endRoom(room, reason, c.id);
    else if (room && room.ended) {
      const other = this.partnerOf(c);
      if (other && other.state === 'ended') this.send(other, 'chat_again_unavailable', {});
      delete this.state.rooms[room.id];
      if (other && other.roomId === room.id) { other.roomId = null; other.state = 'idle'; }
      c.roomId = null;
    }
  }
  dropClient(c) {
    const i = this.state.queue.indexOf(c.id);
    if (i >= 0) this.state.queue.splice(i, 1);
    if (c.inviteCode) { delete this.state.invites[c.inviteCode]; c.inviteCode = null; }
    if (c.roomId) this.leaveRoom(c, 'left');
    delete this.state.clients[c.id];
    this.sockets.delete(c.id); this.socketPresence.delete(c.id);
    this.matchWaiting();
  }
  joinQueue(c) {
    if (c.state === 'chat') return;
    // Ghost cleanup: disconnected same-device sessions (old tab/reconnect
    // leftovers) are dropped outright; a still-connected same-device
    // queue entry is evicted by repairQueue (newest tab wins).
    for (const other of Object.values(this.state.clients))
      if (other.id !== c.id && this.samePerson(c, other) && !this.connected(other) && other.state !== 'chat')
        this.dropClient(other);
    if (!this.state.queue.includes(c.id)) { this.state.queue.push(c.id); c.queueSince = now(); }
    c.state = 'queue';
    this.matchWaiting(); // match first: instant pair never flashes a queue screen
    if (c.state === 'queue')
      this.send(c, 'queued', { position: this.state.queue.indexOf(c.id) + 1, online: this.onlineCount(), fallbackMs: 0 });
    this.broadcastStats();
  }

  // ---- games: mutual consent only (same as server.js)
  startGameRound(room, game) {
    if (!GAME_NAMES.has(game)) return;
    const g = room.games[game];
    g.round++; g.picks = {}; g.active = true;
    room.activeGame = game;
    if (game === 'wyr') g.question = WYR[randInt(WYR.length)];
    if (game === 'number') g.target = 1 + randInt(10);
    const payload = { game, round: g.round, question: g.question || null };
    this.send(this.client(room.a), 'game_started', payload);
    this.send(this.client(room.b), 'game_started', payload);
  }
  gamePropose(c, game) {
    const room = this.state.rooms[c.roomId], partner = this.partnerOf(c);
    if (!room || room.ended || !partner || !GAME_NAMES.has(game)) return { ok: false, error: 'no_chat' };
    if (room.activeGame) return { ok: false, error: 'game_in_progress' };
    const pending = room.gameProposal;
    if (pending) {
      if (pending.from === c.id) return { ok: false, error: 'proposal_pending' };
      if (pending.game === game) { room.gameProposal = null; this.startGameRound(room, game); return { ok: true, accepted: true }; }
      return { ok: false, error: 'proposal_pending' };
    }
    const until = room.gameCooldownUntil[c.id] || 0;
    if (now() < until) return { ok: false, error: 'cooldown', retryAfterMs: until - now() };
    const count = room.gameProposalCount[c.id] || 0;
    if (count >= GAME_MAX_PROPOSALS) return { ok: false, error: 'too_many_proposals' };
    room.gameProposalCount[c.id] = count + 1;
    room.gameProposal = { game, from: c.id, expiresAt: now() + GAME_PROPOSAL_MS };
    this.send(c, 'game_proposal_sent', { game, expiresMs: GAME_PROPOSAL_MS });
    this.send(partner, 'game_proposed', { game, expiresMs: GAME_PROPOSAL_MS });
    return { ok: true };
  }
  gameAccept(c) {
    const room = this.state.rooms[c.roomId], pending = room && room.gameProposal;
    if (!room || room.ended || !pending || pending.from === c.id) return { ok: false, error: 'no_proposal' };
    const game = pending.game; room.gameProposal = null;
    this.startGameRound(room, game);
    return { ok: true };
  }
  gameDecline(c) {
    const room = this.state.rooms[c.roomId], pending = room && room.gameProposal;
    if (!room || room.ended || !pending || pending.from === c.id) return { ok: false, error: 'no_proposal' };
    room.gameProposal = null;
    room.gameCooldownUntil[pending.from] = now() + GAME_COOLDOWN_MS;
    this.send(this.client(pending.from), 'game_declined', { game: pending.game, reason: 'declined' });
    return { ok: true };
  }
  gameCancel(c) {
    const room = this.state.rooms[c.roomId], pending = room && room.gameProposal;
    if (!room || room.ended || !pending || pending.from !== c.id) return { ok: false, error: 'no_proposal' };
    room.gameProposal = null;
    this.send(this.partnerOf(c), 'game_proposal_cancelled', { game: pending.game });
    return { ok: true };
  }
  gamePick(c, game, choice) {
    const room = this.state.rooms[c.roomId];
    if (!room || room.ended || !GAME_NAMES.has(game)) return { ok: false, error: 'no_chat' };
    const g = room.games[game];
    if (room.activeGame !== game || !g.active) return { ok: false, error: 'consent_required' };
    if (g.picks[c.id] !== undefined) return { ok: false, error: 'already_picked' };
    const valid = { wyr: [0, 1], rps: ['rock', 'paper', 'scissors'], number: [1,2,3,4,5,6,7,8,9,10] }[game];
    if (!valid.includes(choice)) return { ok: false, error: 'bad_choice' };
    g.picks[c.id] = choice;
    this.send(c, 'game_pick_locked', { game, round: g.round });
    this.send(this.partnerOf(c), 'game_partner_picked', { game, round: g.round });
    if (Object.keys(g.picks).length < 2) return { ok: true };
    room.gamesFinished++;
    g.active = false; room.activeGame = null;
    const other = this.partnerOf(c);
    const mine = g.picks[c.id], theirs = g.picks[other.id];
    if (game === 'rps') {
      const beats = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
      if (mine === theirs) g.draws++;
      else if (beats[mine] === theirs) g.score[c.id]++;
      else g.score[other.id]++;
    }
    if (game === 'number') {
      const dm = Math.abs(mine - g.target), dt = Math.abs(theirs - g.target);
      if (dm === dt) g.draws++;
      else if (dm < dt) g.score[c.id]++;
      else g.score[other.id]++;
    }
    for (const [me, them] of [[c, other], [other, c]]) {
      this.send(me, 'game_result', {
        game, round: g.round, question: g.question || null, target: g.target || null,
        yourPick: g.picks[me.id], theirPick: g.picks[them.id],
        same: g.picks[me.id] === g.picks[them.id],
        score: g.score ? { you: g.score[me.id], them: g.score[them.id], draws: g.draws } : null,
      });
    }
    return { ok: true };
  }

  // ---- media: consent per send, relay only, never stored
  mediaRequest(c, body) {
    const room = this.state.rooms[c.roomId], partner = this.partnerOf(c);
    if (!room || room.ended || !partner) return { ok: false, error: 'no_chat' };
    if (room.mediaProposal) return { ok: false, error: 'proposal_pending' };
    if (room.mediaGrant && room.mediaGrant.expiresAt > now())
      return { ok: false, error: 'already_accepted' }; // one transfer at a time, either direction
    const until = room.mediaCooldownUntil[c.id] || 0;
    if (now() < until) return { ok: false, error: 'cooldown', retryAfterMs: until - now() };
    const count = room.mediaProposalCount[c.id] || 0;
    if (count >= MEDIA_MAX_PROPOSALS) return { ok: false, error: 'too_many_proposals' };
    const meta = sanitizeMediaMeta(body || {});
    if (!meta) return { ok: false, error: 'bad_media' };
    room.mediaProposalCount[c.id] = count + 1;
    room.mediaProposal = { from: c.id, expiresAt: now() + MEDIA_PROPOSAL_MS, meta };
    this.send(c, 'media_request_sent', { expiresMs: MEDIA_PROPOSAL_MS, meta });
    this.send(partner, 'media_requested', { expiresMs: MEDIA_PROPOSAL_MS, meta });
    return { ok: true };
  }
  mediaAccept(c) {
    const room = this.state.rooms[c.roomId], pending = room && room.mediaProposal;
    if (!room || room.ended || !pending || pending.from === c.id) return { ok: false, error: 'no_proposal' };
    room.mediaProposal = null;
    room.mediaGrant = { for: pending.from, expiresAt: now() + MEDIA_GRANT_MS, meta: pending.meta, sentBytes: 0, nextSeq: 0 };
    this.send(this.client(pending.from), 'media_accepted', { expiresMs: MEDIA_GRANT_MS });
    return { ok: true };
  }
  mediaDecline(c) {
    const room = this.state.rooms[c.roomId], pending = room && room.mediaProposal;
    if (!room || room.ended || !pending || pending.from === c.id) return { ok: false, error: 'no_proposal' };
    room.mediaProposal = null;
    room.mediaCooldownUntil[pending.from] = now() + MEDIA_COOLDOWN_MS;
    this.send(this.client(pending.from), 'media_declined', { reason: 'declined' });
    return { ok: true };
  }
  mediaCancel(c) {
    const room = this.state.rooms[c.roomId], pending = room && room.mediaProposal;
    if (!room || room.ended || !pending || pending.from !== c.id) return { ok: false, error: 'no_proposal' };
    room.mediaProposal = null;
    this.send(this.partnerOf(c), 'media_request_cancelled', {});
    return { ok: true };
  }
  mediaChunk(c, body) {
    const room = this.state.rooms[c.roomId], partner = this.partnerOf(c);
    if (!room || room.ended || !partner) return { ok: false, error: 'no_chat' };
    const grant = room.mediaGrant;
    if (!grant || grant.for !== c.id || grant.expiresAt <= now())
      return { ok: false, error: 'consent_required' };
    const data = typeof body.data === 'string' ? body.data : '';
    const seq = Number(body.seq), total = Number(body.total);
    if (!Number.isInteger(seq) || !Number.isInteger(total) || total < 1 || total > 64 ||
        seq !== grant.nextSeq || seq >= total ||
        data.length < 4 || data.length > MEDIA_CHUNK_B64 || data.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
      return { ok: false, error: 'bad_media' };
    // Chunks are AES-GCM ciphertext (E2EE): server cannot magic-check them.
    // Receiver magic-checks the decrypted bytes against the consented type
    // before display, so consent for a photo still cannot deliver an exe.
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    grant.sentBytes += data.length * 3 / 4 - padding;
    // Consent was for the declared size: never deliver more than was agreed.
    if (grant.sentBytes > grant.meta.size || grant.sentBytes > MEDIA_MAX_BYTES) {
      room.mediaGrant = null; return { ok: false, error: 'too_large' };
    }
    if (seq === total - 1 && grant.sentBytes !== grant.meta.size) {
      room.mediaGrant = null; return { ok: false, error: 'bad_media' };
    }
    grant.nextSeq++;
    const done = seq === total - 1;
    // Relayed live chunk by chunk, never stored, never logged.
    this.send(partner, 'media_chunk', { seq, total, data, meta: seq === 0 ? grant.meta : undefined, done });
    if (done) { room.mediaGrant = null; room.msgCount++; } // one consent = one media
    return { ok: true, done };
  }

  // ---- voice call: consent both sides, WebRTC peer-to-peer.
  // Server relays only the request + SDP/ICE signaling, stores none of it,
  // never sees/records audio. STUN-only (free): some strict NATs will fail
  // without a TURN relay — client says so honestly on failure.
  callRequest(c, body) {
    const kind = body && body.callKind === 'video' ? 'video' : 'voice';
    const room = this.state.rooms[c.roomId], partner = this.partnerOf(c);
    if (!room || room.ended || !partner) return { ok: false, error: 'no_chat' };
    room.callCooldownUntil = room.callCooldownUntil || {};
    room.callProposalCount = room.callProposalCount || {};
    if (room.callActive) return { ok: false, error: 'already_in_call' };
    if (room.callProposal) return { ok: false, error: 'proposal_pending' };
    const until = room.callCooldownUntil[c.id] || 0;
    if (now() < until) return { ok: false, error: 'cooldown', retryAfterMs: until - now() };
    const count = room.callProposalCount[c.id] || 0;
    if (count >= CALL_MAX_PROPOSALS) return { ok: false, error: 'too_many_proposals' };
    room.callProposalCount[c.id] = count + 1;
    room.callProposal = { from: c.id, kind, expiresAt: now() + CALL_PROPOSAL_MS };
    this.send(c, 'call_request_sent', { expiresMs: CALL_PROPOSAL_MS });
    this.send(partner, 'call_requested', { expiresMs: CALL_PROPOSAL_MS, callKind: kind });
    return { ok: true };
  }
  callAccept(c) {
    const room = this.state.rooms[c.roomId], pending = room && room.callProposal;
    if (!room || room.ended || !pending || pending.from === c.id) return { ok: false, error: 'no_proposal' };
    room.callProposal = null;
    room.callActive = { from: pending.from, kind: pending.kind || 'voice', startedAt: now() };
    this.send(this.client(pending.from), 'call_accepted', {}); // requester makes the offer
    return { ok: true };
  }
  callDecline(c) {
    const room = this.state.rooms[c.roomId], pending = room && room.callProposal;
    if (!room || room.ended || !pending || pending.from === c.id) return { ok: false, error: 'no_proposal' };
    room.callProposal = null;
    room.callCooldownUntil = room.callCooldownUntil || {};
    room.callCooldownUntil[pending.from] = now() + CALL_COOLDOWN_MS;
    this.send(this.client(pending.from), 'call_declined', { reason: 'declined' });
    return { ok: true };
  }
  callCancel(c) {
    const room = this.state.rooms[c.roomId], pending = room && room.callProposal;
    if (!room || room.ended || !pending || pending.from !== c.id) return { ok: false, error: 'no_proposal' };
    room.callProposal = null;
    this.send(this.partnerOf(c), 'call_request_cancelled', {});
    return { ok: true };
  }
  callEnd(c) {
    const room = this.state.rooms[c.roomId], partner = this.partnerOf(c);
    if (!room || room.ended) return { ok: false, error: 'no_chat' };
    if (room.callProposal && room.callProposal.from === c.id) return this.callCancel(c);
    if (!room.callActive) return { ok: false, error: 'no_call' };
    room.callActive = null;
    if (partner) this.send(partner, 'call_ended', {});
    return { ok: true };
  }
  callSignal(c, body) {
    const room = this.state.rooms[c.roomId], partner = this.partnerOf(c);
    if (!room || room.ended || !partner || !room.callActive)
      return { ok: false, error: 'consent_required' };
    const kind = body.signalKind;
    if (!['offer', 'answer', 'ice'].includes(kind)) return { ok: false, error: 'bad_signal' };
    // SDP/ICE travel inside the chat E2EE envelope: server relays ciphertext.
    const enc = sanitizeEnc(body.enc, 60000);
    if (!enc) return { ok: false, error: 'e2ee_required' };
    this.send(partner, 'call_signal', { signalKind: kind, enc });
    return { ok: true };
  }
  clearCallFor(c, notifyPartner) {
    const room = this.state.rooms[c.roomId];
    if (!room || room.ended) return;
    const had = !!(room.callProposal || room.callActive);
    room.callProposal = null; room.callActive = null;
    if (had && notifyPartner) this.send(this.partnerOf(c), 'call_ended', {});
  }

  // ---- actions (same surface as server.js handleAction)
  handleAction(c, body, edgeCountry) {
    c.lastSeen = now();
    const room = this.state.rooms[c.roomId];
    const partner = this.partnerOf(c);
    switch (body.type) {
      case 'queue': {
        if (c.state === 'chat') return { ok: false, error: 'in_chat' };
        if (!this.connected(c)) return { ok: false, error: 'not_connected' };
        if (c.state === 'ended') this.leaveRoom(c, 'next');
        if (c.state === 'invite_wait') {
          if (c.inviteCode) delete this.state.invites[c.inviteCode];
          c.inviteCode = null; c.state = 'idle';
        }
        if (body.prefs) c.prefs = sanitizePrefs(body.prefs, edgeCountry);
        this.joinQueue(c);
        return { ok: true };
      }
      case 'cancel_queue': {
        const i = this.state.queue.indexOf(c.id);
        if (i >= 0) this.state.queue.splice(i, 1);
        if (c.state === 'queue') c.state = 'idle';
        this.matchWaiting(); this.broadcastStats();
        return { ok: true };
      }
      case 'message': {
        if (!room || room.ended || !partner) return { ok: false, error: 'no_chat' };
        // E2EE only: plaintext is refused, never relayed or stored.
        if (typeof body.text === 'string' && body.text) return { ok: false, error: 'e2ee_required' };
        const enc = sanitizeEnc(body.enc, 40000);
        if (!enc) return { ok: false, error: 'e2ee_required' };
        const t = now();
        c.msgTimes = (c.msgTimes || []).filter(x => t - x < MSG_RATE_WINDOW_MS);
        if (c.msgTimes.length >= MSG_RATE_MAX) {
          this.send(c, 'notice', { code: 'rate', text: 'Slow down a little — too many messages too fast.' });
          return { ok: false, error: 'rate_limited' };
        }
        c.msgTimes.push(t);
        room.msgCount++;
        this.send(partner, 'message', { enc, at: t }); // ciphertext only
        return { ok: true, delivered: true };
      }
      case 'reaction': {
        if (!room || room.ended || !partner) return { ok: false, error: 'no_chat' };
        // Emoji reaction rides the E2EE envelope: ciphertext relay only,
        // never stored, does not count toward social-swap message total.
        if (typeof body.emoji === 'string' && body.emoji) return { ok: false, error: 'e2ee_required' };
        const enc = sanitizeEnc(body.enc, 2000);
        if (!enc) return { ok: false, error: 'e2ee_required' };
        const t = now();
        c.rxnTimes = (c.rxnTimes || []).filter(x => t - x < 60000);
        if (c.rxnTimes.length >= 60) return { ok: false, error: 'rate_limited' };
        c.rxnTimes.push(t);
        this.send(partner, 'reaction', { enc });
        return { ok: true };
      }
      case 'e2ee_key': {
        if (!room || room.ended || !partner) return { ok: false, error: 'no_chat' };
        const pub = body.pub;
        if (!pub || typeof pub !== 'object' || pub.kty !== 'EC' || pub.crv !== 'P-256' ||
            !B64URL_RE.test(String(pub.x || '')) || !B64URL_RE.test(String(pub.y || '')))
          return { ok: false, error: 'bad_key' };
        this.send(partner, 'e2ee_key', { pub: { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y } });
        return { ok: true };
      }
      case 'typing': {
        const t = now();
        if (room && !room.ended && partner && (!body.on || t - (c.lastTypingAt || 0) >= 400)) { /* off always relayed: a dropped off left 'typing' stuck */
          c.lastTypingAt = t;
          this.send(partner, 'typing', { on: !!body.on });
        }
        return { ok: true };
      }
      case 'icebreaker_new': {
        if (!room || room.ended || !partner) return { ok: false };
        if (now() - room.icebreakerAt < 3000) return { ok: false, error: 'cooldown' };
        room.icebreakerAt = now();
        room.icebreakerIdx = this.pickIcebreakerIdx(c, partner, room.icebreakerIdx);
        this.send(c, 'icebreaker', { text: this.icebreakerFor(c, room.icebreakerIdx), byYou: true });
        this.send(partner, 'icebreaker', { text: this.icebreakerFor(partner, room.icebreakerIdx), byYou: false });
        return { ok: true };
      }
      case 'game_propose': return this.gamePropose(c, body.game);
      case 'game_accept': return this.gameAccept(c);
      case 'game_decline': return this.gameDecline(c);
      case 'game_cancel': return this.gameCancel(c);
      case 'game_start': return { ok: false, error: 'consent_required' };
      case 'media_request': return this.mediaRequest(c, body);
      case 'media_accept': return this.mediaAccept(c);
      case 'media_decline': return this.mediaDecline(c);
      case 'media_cancel': return this.mediaCancel(c);
      case 'media_chunk': return this.mediaChunk(c, body);
      case 'call_request': return this.callRequest(c, body);
      case 'call_accept': return this.callAccept(c);
      case 'call_decline': return this.callDecline(c);
      case 'call_cancel': return this.callCancel(c);
      case 'call_end': return this.callEnd(c);
      case 'call_signal': return this.callSignal(c, body);
      case 'game_pick': return this.gamePick(c, body.game, body.choice);
      case 'skip': {
        if (room && !room.ended) this.endRoom(room, 'skipped', c.id);
        else if (c.state === 'queue') {
          const i = this.state.queue.indexOf(c.id);
          if (i >= 0) this.state.queue.splice(i, 1);
          c.state = 'idle'; this.matchWaiting(); this.broadcastStats();
        } else if (c.state === 'invite_wait') {
          if (c.inviteCode) delete this.state.invites[c.inviteCode];
          c.inviteCode = null; c.state = 'idle';
        }
        // Skip -> next stranger in ONE round-trip (was skip ack, then a
        // second queue action): requeue + rematch server-side right here.
        if (body.then === 'queue' && this.connected(c)) {
          if (c.state === 'ended') this.leaveRoom(c, 'next');
          if (body.prefs) c.prefs = sanitizePrefs(body.prefs, edgeCountry);
          this.joinQueue(c);
        }
        return { ok: true };
      }
      case 'block': {
        if (partner && room) {
          if (!c.blocked.includes(partner.id)) c.blocked.push(partner.id);
          if (!partner.blocked.includes(c.id)) partner.blocked.push(c.id);
        }
        if (room && !room.ended) this.endRoom(room, 'blocked', c.id);
        return { ok: true };
      }
      case 'chat_again': {
        if (!room || !room.ended || !partner) return { ok: false };
        if (this.blockedPair(c, partner) || room.endReason === 'blocked')
          return { ok: false, error: 'unavailable' };
        const firstTap = !room.chatAgain[c.id];
        room.chatAgain[c.id] = true;
        if (firstTap) this.send(partner, 'chat_again_requested', {});
        if (room.chatAgain[room.a] && room.chatAgain[room.b] && (!this.connected(c) || !this.connected(partner)))
          return { ok: true, waiting: true };
        if (room.chatAgain[room.a] && room.chatAgain[room.b]) {
          delete this.state.rooms[room.id];
          const a = this.client(room.a), b = this.client(room.b);
          if (!a || !b) return { ok: false, error: 'unavailable' };
          a.roomId = null; b.roomId = null;
          this.startRoom(a, b, 'again', compatScore(a, b).shared);
        }
        return { ok: true };
      }
      case 'social_offer': {
        if (!room || room.ended || !partner) return { ok: false };
        if (room.socialRevealed) return { ok: true };
        if (room.msgCount < 10 && room.gamesFinished < 1) {
          this.send(c, 'notice', { code: 'social_locked', text: `Social Swap unlocks after 10 messages or 1 finished game (so far: ${room.msgCount} messages, ${room.gamesFinished} games).` });
          return { ok: false, error: 'social_locked', msgCount: room.msgCount, gamesFinished: room.gamesFinished };
        }
        const handle = safeSlice(stripCtl(String(body.handle || '').slice(0, 200)), 60).trim();
        const platform = safeSlice(stripCtl(String(body.platform || 'Instagram').slice(0, 100)), 30);
        if (!handle) return { ok: false, error: 'empty_handle' };
        room.social[c.id] = { platform, handle };
        if (now() - (room.socialNotifiedAt[c.id] || 0) >= 30000) {
          room.socialNotifiedAt[c.id] = now();
          this.send(partner, 'social_requested', { platform });
        }
        if (room.social[room.a] && room.social[room.b]) {
          room.socialRevealed = true;
          this.send(this.client(room.a), 'social_revealed', room.social[room.b]);
          this.send(this.client(room.b), 'social_revealed', room.social[room.a]);
        } else this.send(c, 'social_waiting', {});
        return { ok: true };
      }
      case 'social_decline': {
        if (!room || room.ended || room.socialRevealed) return { ok: false };
        const partnerOffered = !!(partner && room.social[partner.id]);
        room.social = {};
        if (partner && partnerOffered) this.send(partner, 'social_declined', {});
        return { ok: true };
      }
      case 'create_invite': {
        if (c.state === 'chat') return { ok: false, error: 'in_chat' };
        if (!this.connected(c)) return { ok: false, error: 'not_connected' };
        if (c.state === 'ended') this.leaveRoom(c, 'next');
        const qi = this.state.queue.indexOf(c.id);
        if (qi >= 0) this.state.queue.splice(qi, 1);
        if (c.inviteCode) delete this.state.invites[c.inviteCode];
        let code;
        do { code = [...crypto.getRandomValues(new Uint8Array(6))].map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase(); }
        while (this.state.invites[code]);
        this.state.invites[code] = { hostId: c.id, expires: now() + INVITE_TTL_MS };
        c.state = 'invite_wait'; c.inviteCode = code;
        this.send(c, 'invite_created', { code, expiresMs: INVITE_TTL_MS });
        this.broadcastStats();
        return { ok: true, code };
      }
      case 'join_invite': {
        const fail = { ok: false, error: 'invite_unavailable' };
        if (c.state === 'chat' || c.state === 'invite_wait' || !this.connected(c)) return fail;
        const code = String(body.code || '').slice(0, 32).toUpperCase().trim();
        if (!INVITE_CODE_RE.test(code)) return fail;
        const inv = Object.hasOwn(this.state.invites, code) ? this.state.invites[code] : null;
        if (!inv || inv.expires < now()) { delete this.state.invites[code]; return fail; }
        const host = this.client(inv.hostId);
        if (!host || host.id === c.id || host.state !== 'invite_wait' || !this.connected(host)) return fail;
        if (this.blockedPair(host, c)) return fail;
        if (c.state === 'ended') this.leaveRoom(c, 'next');
        if (body.prefs) c.prefs = sanitizePrefs(body.prefs, edgeCountry);
        delete this.state.invites[code];
        host.inviteCode = null;
        this.startRoom(host, c, 'invite', compatScore(host, c).shared);
        return { ok: true };
      }
      case 'cancel_invite': {
        if (c.inviteCode) delete this.state.invites[c.inviteCode];
        c.inviteCode = null;
        if (c.state === 'invite_wait') c.state = 'idle';
        return { ok: true };
      }
      default: return { ok: false, error: 'unknown_action' };
    }
  }

  replayState(c) {
    const room = this.state.rooms[c.roomId];
    if (c.state === 'queue')
      this.send(c, 'queued', { position: this.state.queue.indexOf(c.id) + 1, online: this.onlineCount(), fallbackMs: 0 });
    else if (c.state === 'invite_wait' && c.inviteCode)
      this.send(c, 'invite_created', { code: c.inviteCode, expiresMs: INVITE_TTL_MS });
    else if (c.state === 'ended' && room && room.ended)
      this.send(c, 'chat_ended', { reason: room.endReason, byYou: room.endedBy === c.id,
        chatAgainMs: Math.max(0, CHAT_AGAIN_MS - (now() - (room.endedAt || now()))) });
    if (room && !room.ended) {
      if (room.gameProposal)
        this.send(c, room.gameProposal.from === c.id ? 'game_proposal_sent' : 'game_proposed',
          { game: room.gameProposal.game, expiresMs: GAME_PROPOSAL_MS });
      if (room.mediaProposal)
        this.send(c, room.mediaProposal.from === c.id ? 'media_request_sent' : 'media_requested',
          { expiresMs: MEDIA_PROPOSAL_MS });
      if (room.callProposal)
        this.send(c, room.callProposal.from === c.id ? 'call_request_sent' : 'call_requested',
          { expiresMs: CALL_PROPOSAL_MS });
      const partner = this.partnerOf(c);
      if (partner && room.social[partner.id] && !room.socialRevealed)
        this.send(c, 'social_requested', { platform: room.social[partner.id].platform });
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/api/presence' && request.method === 'POST') {
      if (this.rateLimited('stats', request.headers.get('x-msa-ip') || 'unknown'))
        return Response.json({ error: 'rate_limited' }, { status: 429 });
      let tab = '', leave = false;
      try { const b = await request.json(); tab = String(b.tab || ''); leave = b.leave === true; } catch {}
      if (!UUID_RE.test(tab)) return Response.json({ error: 'bad_tab' }, { status: 400 });
      // Leave beacon on pagehide removes instantly; 25s expiry (10s poll)
      // is only the backstop for a killed tab that never got to say bye.
      // Per-IP cap (same as session cap): presence ids are unauthenticated,
      // so without it one IP could mint fake "online" people unboundedly.
      const pip = request.headers.get('x-msa-ip') || 'unknown';
      if (leave) this.dropPresence(tab);
      else if (this.presence.has(tab)) { const rec = this.presence.get(tab); rec.exp = now() + 25000; }
      else if (this.presence.size < 50000 &&
               (this.presenceByIp.get(pip)?.size || 0) < this.maxPerIp) {
        this.presence.set(tab, { exp: now() + 25000, ip: pip });
        if (!this.presenceByIp.has(pip)) this.presenceByIp.set(pip, new Set());
        this.presenceByIp.get(pip).add(tab);
      }
      return Response.json({ online: this.onlineCount(), inQueue: this.state.queue.length });
    }
    if (url.pathname === '/api/ice') {
      // Internal rate check for the Worker's TURN-credential minting:
      // unauthenticated + unthrottled would let anyone burn relay quota.
      if (this.rateLimited('ice', request.headers.get('x-msa-ip') || 'unknown'))
        return Response.json({ error: 'rate_limited' }, { status: 429 });
      return Response.json({ ok: true });
    }
    if (url.pathname === '/api/stats') {
      if (this.rateLimited('stats', request.headers.get('x-msa-ip') || 'unknown'))
        return Response.json({ error: 'rate_limited' }, { status: 429 });
      return Response.json({ online: this.onlineCount(), inQueue: this.state.queue.length,
        rooms: Object.values(this.state.rooms).filter(r => !r.ended).length });
    }
    if (request.headers.get('Upgrade') !== 'websocket')
      return new Response('expected websocket', { status: 426 });
    const connIp = request.headers.get('x-msa-ip') || 'unknown';
    // Bound raw sockets too, not just joined sessions: unjoined sockets
    // previously accumulated forever (no cap, no timeout, invisible to stats).
    if ((this.ipConns.get(connIp) || 0) >= Math.max(50, this.maxPerIp * 2) ||
        this.ctx.getWebSockets().length >= this.maxClients + 500)
      return new Response('too many connections', { status: 429 });
    const pair = new WebSocketPair();
    const [clientWs, serverWs] = Object.values(pair);
    const att = {
      clientId: null,
      ip: connIp,
      country: request.headers.get('x-msa-country') || '',
      connectedAt: now(),
      countedIp: null,
    };
    this.ctx.acceptWebSocket(serverWs);
    serverWs.serializeAttachment(att);
    this.ipConns.set(connIp, (this.ipConns.get(connIp) || 0) + 1);
    await this.scheduleAlarm(); // unjoined-socket deadline
    return new Response(null, { status: 101, webSocket: clientWs });
  }

  async webSocketMessage(ws, raw) {
    const att = ws.deserializeAttachment() || {};
    if (typeof raw !== 'string' || raw.length > MAX_WS_FRAME) {
      try { ws.send(JSON.stringify({ kind: 'ack', id: null, result: { ok: false, error: 'payload_too_large' } })); } catch {}
      return;
    }
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    const ack = result => { try { ws.send(JSON.stringify({ kind: 'ack', id: msg.id, result })); } catch {} };

    if (msg.kind === 'join') {
      const devKey = typeof msg.deviceHash === 'string' && HEX64_RE.test(msg.deviceHash) ? msg.deviceHash : 'nodev';
      if (this.rateLimited('join', att.ip) || this.rateLimited('joinDevice', att.ip + ':' + devKey))
        return ack({ ok: false, error: 'rate_limited', retryAfterMs: 60000 });
      // 18+ gate, strict booleans, server-enforced (same as Node version).
      if (msg.ageConfirmed !== true || msg.rulesAccepted !== true)
        return ack({ ok: false, error: 'age_and_rules_required' });
      // Turnstile anti-bot: verified before a NEW session/queue slot
      // exists. Resuming an existing, unexpired, device-bound session
      // (already captcha-verified when created, token rotates every
      // join) does not re-challenge — otherwise a mid-chat reconnect
      // would need a captcha the user cannot see. Secret is a Worker
      // secret (never in code). Local dev without it skips verification.
      const devHashEarly = typeof msg.deviceHash === 'string' && HEX64_RE.test(msg.deviceHash) ? msg.deviceHash : null;
      const blockKeyEarly = devHashEarly ? (await sha256hex(devHashEarly + ':block')).slice(0, 32) : null;
      const existingEarly = typeof msg.clientId === 'string' ? this.client(msg.clientId) : null;
      // Resume (captcha-free) only for a session BOUND to this device:
      // deviceHash in memory, or blockKey after a DO restart (deviceHash
      // itself is never persisted). A leaked clientId alone resumes nothing.
      const boundToDevice = c => !!(c && ((c.deviceHash && devHashEarly === c.deviceHash) ||
        (c.blockKey && blockKeyEarly && blockKeyEarly === c.blockKey)));
      const isResume = !!(existingEarly && !(existingEarly.tokenExpiresAt && existingEarly.tokenExpiresAt <= now())
        && boundToDevice(existingEarly));
      if (this.env.TURNSTILE_SECRET && !isResume) {
        const token = typeof msg.turnstileToken === 'string' ? msg.turnstileToken : '';
        if (!token) return ack({ ok: false, error: 'turnstile_required' });
        let verified = false;
        try {
          const form = new FormData();
          form.append('secret', this.env.TURNSTILE_SECRET);
          form.append('response', token);
          if (att.ip && att.ip !== 'unknown') form.append('remoteip', att.ip);
          const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',
            { method: 'POST', body: form });
          verified = !!(await r.json()).success;
        } catch {}
        if (!verified) return ack({ ok: false, error: 'turnstile_failed' });
      }
      // One socket = one session. A second join on the same socket must not
      // mint ghost sessions / leak per-IP counts.
      if (att.clientId && this.client(att.clientId)) {
        const existing = this.client(att.clientId);
        existing.lastSeen = now();
        ack({ ok: true, clientId: existing.id, online: this.onlineCount() });
        if (msg.then === 'queue' && existing.state !== 'chat') this.joinQueue(existing); else this.matchWaiting();
        this.save(); await this.scheduleAlarm();
        return;
      }
      // Device hash only (from a random on-device id the client hashes
      // itself): used so blocks persist across sessions. Raw IP and raw
      // device id are never stored.
      const deviceHash = typeof msg.deviceHash === 'string' && HEX64_RE.test(msg.deviceHash)
        ? msg.deviceHash : null;
      const blockKey = blockKeyEarly;
      const blockedKeys = Array.isArray(msg.blockedKeys)
        ? [...new Set(msg.blockedKeys.slice(0, 200).filter(k => typeof k === 'string' && BLOCKKEY_RE.test(k)))]
        : [];
      let c = typeof msg.clientId === 'string' ? this.client(msg.clientId) : null;
      let resumed = false;
      if (c && c.tokenExpiresAt && c.tokenExpiresAt <= now()) { this.dropClient(c); c = null; }
      // Session is bound to its device: a leaked clientId presented from a
      // different (or no) device does not resume the session (fresh one
      // instead, owner's session untouched).
      if (c && !boundToDevice(c)) c = null;
      if (!c) {
        if (Object.keys(this.state.clients).length >= this.maxClients)
          return ack({ ok: false, error: 'server_full', retryAfterMs: 30000 });
        if ((this.ipSessions.get(att.ip) || 0) >= this.maxPerIp)
          return ack({ ok: false, error: 'too_many_sessions', retryAfterMs: 60000 });
        c = { id: uid(), state: 'idle', roomId: null, queueSince: 0, blocked: [], msgTimes: [],
              lastSeen: now(), inviteCode: null, contactHintShown: false,
              disconnectedAt: null, prefs: sanitizePrefs(msg.prefs || {}, att.country),
              deviceHash, blockKey, blockedKeys,
              tokenExpiresAt: now() + SESSION_TOKEN_MS };
        this.state.clients[c.id] = c;
      } else {
        resumed = true;
        c.lastSeen = now();
        if (msg.prefs) c.prefs = sanitizePrefs(msg.prefs, att.country);
        if (deviceHash) { c.deviceHash = deviceHash; c.blockKey = blockKey; }
        c.blockedKeys = [...new Set([...(c.blockedKeys || []), ...blockedKeys])].slice(-200);
        // A second live socket for the same session replaces the first, visibly.
        const old = this.sockets.get(c.id);
        if (old && old !== ws) {
          const oldAtt = old.deserializeAttachment() || {};
          if (oldAtt.countedIp) { // transfer the per-IP count to this socket
            const n = (this.ipSessions.get(oldAtt.countedIp) || 1) - 1;
            if (n <= 0) this.ipSessions.delete(oldAtt.countedIp);
            else this.ipSessions.set(oldAtt.countedIp, n);
            oldAtt.countedIp = null;
            try { old.serializeAttachment(oldAtt); } catch {}
          }
          try { old.send(JSON.stringify({ kind: 'event', type: 'session_replaced', data: {} })); old.close(4001, 'replaced'); } catch {}
        }
        // Rotate the session token on every new-socket join: the presented
        // clientId is single-use, a leaked copy is dead after this join.
        this.renameClient(c, uid());
        c.tokenExpiresAt = now() + SESSION_TOKEN_MS;
      }
      att.clientId = c.id;
      if (typeof msg.tab === 'string' && UUID_RE.test(msg.tab)) { att.presenceId = msg.tab; c.presenceId = msg.tab; this.socketPresence.set(c.id, msg.tab); }
      att.countedIp = att.ip;
      ws.serializeAttachment(att);
      this.ipSessions.set(att.ip, (this.ipSessions.get(att.ip) || 0) + 1);
      this.sockets.set(c.id, ws);
      c.disconnectedAt = null;
      ack({ ok: true, clientId: c.id, resumed, online: this.onlineCount() });
      if (msg.then === 'queue' && c.state !== 'chat') this.joinQueue(c); // one round-trip Start
      this.send(c, 'hello', { online: this.onlineCount() });
      this.replayState(c);
      this.matchWaiting(); // reconnected waiter pairs immediately, no spinner-forever
      this.broadcastStats();
      this.save();
      await this.scheduleAlarm();
      return;
    }

    const c = att.clientId ? this.client(att.clientId) : null;
    if (!c) return ack({ ok: false, error: 'not_joined' });
    if (msg.kind !== 'action') return ack({ ok: false, error: 'unknown_kind' });
    if (msg.type === 'typing' && this.rateLimited('typing', c.id)) return ack({ ok: false, error: 'rate_limited' });
    if (msg.type === 'message' && this.rateLimited('message', c.id)) return ack({ ok: false, error: 'rate_limited' });
    if (msg.type === 'call_signal' && this.rateLimited('callSignal', c.id)) return ack({ ok: false, error: 'rate_limited' });
    if (msg.type !== 'message' && msg.type !== 'typing' && msg.type !== 'call_signal' && this.rateLimited('action', c.id)) return ack({ ok: false, error: 'rate_limited' });
    if (msg.type === 'join_invite') {
      const code = String(msg.code || '').slice(0, 32).toUpperCase().trim();
      const probe = INVITE_CODE_RE.test(code) && Object.hasOwn(this.state.invites, code);
      if (!probe && this.rateLimited('inviteFail', att.ip)) return ack({ ok: false, error: 'rate_limited' });
    }
    const result = this.handleAction(c, msg, att.country);
    ack(result);
    // Message/typing are ephemeral: relayed live, never persisted, and they
    // must not trigger storage writes or alarm rescans at scale.
    if (msg.type !== 'typing' && msg.type !== 'message' && msg.type !== 'reaction' && msg.type !== 'media_chunk' && msg.type !== 'call_signal') { this.save(); await this.scheduleAlarm(); }
  }

  async webSocketClose(ws) {
    const att = ws.deserializeAttachment() || {};
    if (att.ip) {
      const n = (this.ipConns.get(att.ip) || 1) - 1;
      if (n <= 0) this.ipConns.delete(att.ip); else this.ipConns.set(att.ip, n);
      att.ip = null;
      try { ws.serializeAttachment(att); } catch {} // close+error must not double-count
    }
    // Per-IP session count is released exactly once per counted socket,
    // even if the session was already dropped/renamed (else the count
    // leaks and the IP's session cap shrinks until DO eviction).
    if (att.countedIp) {
      const n = (this.ipSessions.get(att.countedIp) || 1) - 1;
      if (n <= 0) this.ipSessions.delete(att.countedIp); else this.ipSessions.set(att.countedIp, n);
      att.countedIp = null;
      try { ws.serializeAttachment(att); } catch {}
    }
    const c = att.clientId ? this.client(att.clientId) : null;
    if (!c) return;
    if (this.sockets.get(c.id) !== ws) return; // stale socket; live one remains
    this.sockets.delete(c.id); this.socketPresence.delete(c.id);
    c.lastSeen = now();
    c.disconnectedAt = now(); // grace window; alarm drops the session after it
    this.clearCallFor(c, true);
    this.matchWaiting();
    this.broadcastStats();
    this.save();
    await this.scheduleAlarm();
  }
  async webSocketError(ws) { return this.webSocketClose(ws); }
}

// ------------------------------------------------------------------ Worker
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
function pageCsp() {
  // JS/CSS are external hashed assets now: 'self' only, no inline script,
  // so the shell is cacheable/revalidatable instead of no-store + nonce.
  return ["default-src 'self'", "script-src 'self' https://challenges.cloudflare.com",
    "style-src 'self'", "worker-src 'self'",
    "style-src-attr 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self'",
    "connect-src 'self' https://challenges.cloudflare.com stun: turn: turns:", "media-src 'self' blob:",
    "frame-src https://challenges.cloudflare.com",
    "object-src 'none'", "base-uri 'none'", "form-action 'self'",
    "frame-ancestors 'none'"].join('; ');
  // NOTE: when ads turn on (AD_CONFIG in the page), extend CSP exactly as
  // documented in ../server.js securityHeaders() — only together with launch.
}
function securityHeaders(csp, extra) {
  return {
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    ...(extra || {}),
  };
}

const SAFETY_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Safety — Stranger Anywhere</title>
<style>body{font-family:system-ui,sans-serif;background:#faf7f1;color:#1d1a16;max-width:42rem;margin:0 auto;padding:2rem 1.25rem;line-height:1.55}h1{font-size:1.6rem}.box{background:#fff;border:1px solid #e5ddd0;border-radius:12px;padding:1rem 1.25rem;margin:1rem 0}a{color:#b23c10}</style></head>
<body><h1>Safety</h1>
<p>Stranger Anywhere is 18+ only. Adults may speak freely, including strong
language. Hard lines: no minors, nothing illegal, no threats of violence,
no doxxing other people.</p>
<div class="box"><h2>If someone is in danger right now</h2>
<p>Contact your local emergency number first. In India: <b>112</b>.</p></div>
<div class="box"><h2>Child safety / illegal content</h2>
<p>If a stranger sends or asks for anything involving a minor, or anything
illegal: <b>do not download it, do not forward it</b>. Tap <b>Block</b> to
end the chat instantly, then report it to the authorities —
they can act, we cannot see your chat content:</p>
<ul>
<li>India: <a href="https://cybercrime.gov.in">cybercrime.gov.in</a> (National Cyber Crime Reporting Portal)</li>
<li>International: <a href="https://report.cybertip.org">NCMEC CyberTipline</a></li>
<li>Your local police station / emergency number</li>
</ul>
<p>Chats are never stored on our server, so we cannot review or retrieve
what was said. Block ends the chat and that person will not be matched
with you again on this device.</p></div>
<p><a href="/">Back to Stranger Anywhere</a></p>
</body></html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/safety') {
      return new Response(request.method === 'HEAD' ? null : SAFETY_HTML, {
        headers: securityHeaders("default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
          { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' }),
      });
    }
    if (url.pathname === '/api/me') {
      // Own country, locked to the Cloudflare edge value in real time.
      const dev = String(env.MSA_DEV_COUNTRY) === '1' ? url.searchParams.get('devCountry') : null;
      const raw = String(dev || (request.cf && request.cf.country) ||
        request.headers.get('CF-IPCountry') || '').slice(0, 2).toUpperCase();
      return Response.json({ country: COUNTRY_REGION[raw] ? raw : 'XX' },
        { headers: securityHeaders(API_CSP, { 'Cache-Control': 'no-store' }) });
    }
    if (url.pathname === '/api/ice') {
      const origin = request.headers.get('Origin');
      if (origin) {
        let oh = null; try { oh = new URL(origin).host.toLowerCase(); } catch {}
        if (!oh || oh !== url.host.toLowerCase())
          return Response.json({ error: 'bad_origin' }, { status: 403, headers: securityHeaders(API_CSP) });
      }
      if (env.MATCHMAKER) {
        const stub = env.MATCHMAKER.get(env.MATCHMAKER.idFromName('global-apac'), { locationHint: 'apac' });
        const chk = await stub.fetch(new Request('http://do/api/ice',
          { headers: { 'x-msa-ip': request.headers.get('CF-Connecting-IP') || 'unknown' } }));
        if (chk.status === 429)
          return Response.json({ error: 'rate_limited' }, { status: 429, headers: securityHeaders(API_CSP) });
      }
      // ICE servers for voice/video calls. STUN is free/unlimited. TURN
      // relay (needed on strict mobile NATs where direct P2P cannot pass)
      // activates only when the owner sets TURN_KEY_ID + TURN_KEY_API_TOKEN
      // secrets (Cloudflare Realtime TURN, 1,000 GB/month free tier, then
      // $0.05/GB — see cloudflare/TURN-SETUP.md). Short-lived credentials
      // are minted server-side; the key itself never reaches the browser.
      const stun = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302'] }];
      let iceServers = stun, relay = false;
      if (env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN) {
        try {
          const r = await fetch(
            `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
            { method: 'POST',
              headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
                'Content-Type': 'application/json' },
              body: JSON.stringify({ ttl: 600 }) });
          if (r.ok) {
            const d = await r.json();
            const list = Array.isArray(d.iceServers) ? d.iceServers : [d.iceServers];
            const turn = list.filter(x => x && x.urls &&
              JSON.stringify(x.urls).includes('turn:'));
            if (turn.length) { iceServers = [...stun, ...turn]; relay = true; }
          }
        } catch { /* STUN-only fallback; call failure message stays honest */ }
      }
      return Response.json({ iceServers, relay },
        { headers: securityHeaders(API_CSP, { 'Cache-Control': 'no-store' }) });
    }
    if (url.pathname.startsWith('/api/')) {
      // CSRF defence-in-depth: browsers send Origin on WS upgrades/fetches.
      const origin = request.headers.get('Origin');
      if (origin) {
        let originHost = null;
        try { originHost = new URL(origin).host.toLowerCase(); } catch {}
        if (!originHost || originHost !== url.host.toLowerCase())
          return Response.json({ error: 'bad_origin' }, { status: 403, headers: securityHeaders(API_CSP) });
      }
      // Sharding readiness (SCALE.md): feature-flagged OFF by default.
      // SHARDING unset/'off' = one global DO exactly as launched. When the
      // owner sets SHARDING=on, WS joins may pass ?shard=<group> (allowlist)
      // and land on that shard DO; stats always reads the global DO
      // (documented partial-stats trade-off). Do not enable before the
      // ~3k-concurrent trigger; invites/blocks are shard-local then.
      const SHARDS = new Set(['en', 'hi', 'es-pt', 'ar-tr', 'id-ms', 'any']);
      let doName = 'global-apac';
      if (String(env.SHARDING) === 'on' && url.pathname === '/api/ws') {
        const shard = url.searchParams.get('shard');
        if (shard && SHARDS.has(shard)) doName = 'shard:' + shard;
      }
      const stub = env.MATCHMAKER.get(env.MATCHMAKER.idFromName(doName), { locationHint: 'apac' }); // APAC placement: closest to India/Asia users, biggest latency win
      const headers = new Headers(request.headers);
      headers.set('x-msa-ip', request.headers.get('CF-Connecting-IP') || 'unknown');
      // Real country from the edge; XX/unknown stays unknown downstream.
      // Local-dev only: wrangler dev reports a fixed cf.country, so tests may
      // pass ?devCountry=JP when MSA_DEV_COUNTRY=1. Never set that var in prod.
      const devCountry = String(env.MSA_DEV_COUNTRY) === '1' ? url.searchParams.get('devCountry') : null;
      headers.set('x-msa-country', devCountry || (request.cf && request.cf.country) || request.headers.get('CF-IPCountry') || '');
      const apiRes = await stub.fetch(new Request(request, { headers }));
      if (apiRes.status === 101) return apiRes; // WebSocket upgrade
      const apiHeaders = new Headers(apiRes.headers);
      for (const [k, v] of Object.entries(securityHeaders(API_CSP))) apiHeaders.set(k, v);
      return new Response(apiRes.body, { status: apiRes.status, headers: apiHeaders });
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const asset = await env.ASSETS.fetch(new Request(new URL('/index.html', url), request));
      if (!asset.ok) return asset;
      const etag = asset.headers.get('etag');
      const cache = 'public, max-age=0, must-revalidate';
      if (etag && request.headers.get('if-none-match') === etag)
        return new Response(null, { status: 304,
          headers: securityHeaders(pageCsp(), { ETag: etag, 'Cache-Control': cache }) });
      return new Response(request.method === 'HEAD' ? null : asset.body, {
        headers: securityHeaders(pageCsp(), {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': cache,
          ...(etag ? { ETag: etag } : {}),
        }),
      });
    }
    if (url.pathname.startsWith('/flags/')) {
      const m = /^\/flags\/([a-z]{2})\.webp$/.exec(url.pathname);
      const code = m ? m[1].toUpperCase() : null;
      if (!code || !COUNTRY_REGION[code])
        return Response.json({ error: 'not_found' }, { status: 404, headers: securityHeaders(API_CSP) });
      const asset = await env.ASSETS.fetch(request);
      if (!asset.ok) return asset;
      const headers = new Headers(asset.headers);
      for (const [k, v] of Object.entries(securityHeaders(API_CSP))) headers.set(k, v);
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      return new Response(asset.body, { status: asset.status, headers });
    }
    const asset = await env.ASSETS.fetch(request);
    const headers = new Headers(asset.headers);
    for (const [k, v] of Object.entries(securityHeaders(API_CSP))) headers.set(k, v);
    // Cache policy: hashed app assets immutable; SW must revalidate so new
    // builds take over; icons/og/manifest a day (names are stable).
    if (/^\/app-[a-f0-9]+\.(js|css)$/.test(url.pathname)) {
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      headers.set('Content-Type', url.pathname.endsWith('.js')
        ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8');
    } else if (url.pathname === '/sw.js') {
      // SW must never be HTTP-cached, or a broken SW (Safari null-response
      // bug, 2026-12-18) can never be replaced on stuck clients.
      headers.set('Content-Type', 'text/javascript; charset=utf-8');
      headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
    else if (/^\/(icon-.*\.png|og\.png|manifest\.webmanifest)$/.test(url.pathname))
      headers.set('Cache-Control', 'public, max-age=86400');
    return new Response(request.method === 'HEAD' ? null : asset.body,
      { status: asset.status, headers });
  },
};
