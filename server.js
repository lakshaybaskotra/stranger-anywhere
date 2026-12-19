// Stranger Anywhere — anonymous 1-on-1 text chat with a random stranger.
// Zero-dependency Node.js: plain http + Server-Sent Events (server -> client)
// and POST /api/action (client -> server). Everything lives in memory only:
// messages are never written to disk and rooms are deleted when a chat ends.
// Chat history lives only in each user's own browser (client-side IndexedDB).
// Free speech for adults: no profanity filter, no content redaction — messages
// are delivered exactly as written. Only technical caps (size, flood rate).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
// Bind host: loopback by default (safe local dev, two-tab testing works).
// Production behind Cloudflare / a reverse proxy: set HOST=0.0.0.0 and let
// the proxy terminate TLS; never expose this port directly to the internet.
const HOST = process.env.HOST || '127.0.0.1';
// Matching is instant + random: preferences only break ties among
// people already waiting; they never delay a match.
const CHAT_AGAIN_MS = 25000;
const DISCONNECT_GRACE_MS = 4000;
const GAME_PROPOSAL_MS = Number(process.env.AJNABI_GAME_PROPOSAL_MS || 30000); // accept window
const GAME_COOLDOWN_MS = Number(process.env.AJNABI_GAME_COOLDOWN_MS || 60000); // after a decline/timeout
const GAME_MAX_PROPOSALS = 5; // per person, per chat — anti-spam

// ---------------------------------------------------------------- content banks
const ICEBREAKERS_EN = [
  "What's a small thing that made you smile this week?",
  "If you could teleport anywhere for one hour, where would you go?",
  "What's the best meal you've ever had, and who were you with?",
  "Which song have you had on repeat lately?",
  "What's a skill you wish you'd learned as a kid?",
  "Beach sunrise or mountain sunset — and why?",
  "What's the weirdest compliment you've ever received?",
  "If your life had a movie title today, what would it be?",
  "What's one thing you're quietly proud of?",
  "Tea, coffee, or something else entirely?",
  "What's a place in your city that tourists never find?",
  "If you won a free weekend anywhere, who would you take?",
  "What's the last thing you learned from a stranger?",
  "Which fictional world would you live in for a month?",
  "What's your most-used emoji, honestly?",
  "What's a childhood snack you still crave?",
  "If you could ask your future self one question, what would it be?",
  "What's the kindest thing someone did for you recently?",
  "Morning person or night owl — and has it changed over time?",
  "What's a hobby you'd try if money and time didn't matter?",
  "Which language do you dream in?",
  "What's one unpopular opinion you'll defend?",
];
const ICEBREAKERS_HINGLISH = [
  "Aaj ka din kaisa gaya, sach me?",
  "Chai ya coffee — aur din me kitni baar?",
  "Tumhare sheher ki sabse best jagah kaunsi hai jo bahar walo ko nahi pata?",
  "Last time kab bina wajah hasse the?",
  "Agar ek din ke liye kahin bhi ja sakte, kahan jaate?",
  "Ghar ka khana ya bahar ka — aur favourite dish?",
  "Kaunsa gaana aajkal loop par chal raha hai?",
  "Bachpan ki kaunsi cheez sabse zyada miss karte ho?",
  "Agar lottery lag jaye to pehli cheez kya kharidoge?",
  "Tumhari life par film bane to title kya hoga?",
  "Subah jaldi uthne wale ho ya raat ke ullu?",
  "Ek aisi skill jo seekhna chahte ho par time nahi milta?",
  "Sabse ajeeb compliment jo kabhi mila ho?",
  "Pahad ya samundar — dil kahan khichta hai?",
  "Aakhri baar kisi ajnabi ne tumhari madad kab ki thi?",
  "Tumhara sabse zyada use hone wala emoji kaunsa hai?",
  "Agar ek superpower mile to kaunsi loge?",
  "School ke din ya college ke — kaun se better the?",
  "Ek chhoti si cheez jo tumhe khush kar deti hai?",
  "Barish me bheegna ya khidki se dekhna?",
  "Apne future self se ek sawal pooch sakte to kya poochte?",
  "Koi aisi baat jo tumne kabhi kisi ko nahi batayi — halki si wali?",
];

const ICEBREAKERS_ES = [
  "¿Qué cosa pequeña te hizo sonreír esta semana?",
  "Si pudieras teletransportarte a cualquier lugar por una hora, ¿a dónde irías?",
  "¿Cuál es la mejor comida que has probado y con quién estabas?",
  "¿Qué canción tienes en repetición últimamente?",
  "¿Amanecer en la playa o atardecer en la montaña? ¿Por qué?",
  "¿Té, café u otra cosa?",
  "¿Qué dulce de tu infancia todavía se te antoja?",
  "Si tuvieras un superpoder, ¿cuál elegirías?",
];
const ICEBREAKERS_AR = [
  "ما الشيء الصغير الذي جعلك تبتسم هذا الأسبوع؟",
  "إذا استطعت الانتقال فوراً إلى أي مكان لساعة واحدة، إلى أين ستذهب؟",
  "ما ألذ وجبة تناولتها في حياتك، ومع من كنت؟",
  "ما الأغنية التي تكرر سماعها هذه الأيام؟",
  "شروق الشمس على الشاطئ أم غروبها في الجبال؟ ولماذا؟",
  "شاي أم قهوة أم شيء آخر تماماً؟",
  "ما حلوى طفولتك التي ما زلت تشتهيها؟",
  "لو حصلت على قوة خارقة، ماذا ستختار؟",
];
const ICEBREAKERS_TR = [
  "Bu hafta seni gülümseten küçük şey neydi?",
  "Bir saatliğine istediğin yere ışınlanabilsen nereye giderdin?",
  "Yediğin en güzel yemek neydi ve kiminleydin?",
  "Son zamanlarda hangi şarkıyı tekrar tekrar dinliyorsun?",
  "Sahilde gün doğumu mu, dağda gün batımı mı? Neden?",
  "Çay mı, kahve mi, yoksa bambaşka bir şey mi?",
  "Çocukluğundan hâlâ canının çektiği atıştırmalık nedir?",
  "Bir süper gücün olsa hangisini seçerdin?",
];
const ICEBREAKERS_ID = [
  "Hal kecil apa yang membuatmu tersenyum minggu ini?",
  "Kalau bisa teleportasi ke mana saja selama satu jam, kamu mau ke mana?",
  "Makanan terenak yang pernah kamu coba apa, dan bersama siapa?",
  "Lagu apa yang lagi kamu putar berulang-ulang?",
  "Sunrise di pantai atau sunset di gunung? Kenapa?",
  "Teh, kopi, atau yang lain?",
  "Jajanan masa kecil apa yang masih kamu kangenin?",
  "Kalau dapat satu kekuatan super, kamu pilih apa?",
];
const ICEBREAKERS_HI = [
  "इस हफ़्ते किस छोटी-सी बात ने तुम्हें मुस्कुराया?",
  "एक घंटे के लिए कहीं भी जा सको तो कहाँ जाओगे?",
  "सबसे स्वादिष्ट खाना कौन-सा खाया है, और किसके साथ थे?",
  "आजकल कौन-सा गाना बार-बार सुन रहे हो?",
  "समुद्र किनारे सुबह या पहाड़ों में शाम? क्यों?",
  "चाय, कॉफ़ी, या कुछ और?",
  "बचपन की कौन-सी चीज़ आज भी खाने का मन करता है?",
  "एक सुपरपावर मिले तो कौन-सी चुनोगे?",
];
const ICE_BANKS = { English: ICEBREAKERS_EN, Hinglish: ICEBREAKERS_HINGLISH, Hindi: ICEBREAKERS_HI,
  Spanish: ICEBREAKERS_ES, Arabic: ICEBREAKERS_AR, Turkish: ICEBREAKERS_TR, Indonesian: ICEBREAKERS_ID };
const UI_TO_BANK = { en:'English', hi:'Hindi', hinglish:'Hinglish', es:'Spanish', ar:'Arabic', tr:'Turkish', id:'Indonesian', ms:'Indonesian' };
function iceBankFor(client) {
  const byUi = UI_TO_BANK[client.prefs.uiLang];
  if (byUi) return ICE_BANKS[byUi];
  return ICE_BANKS[client.prefs.lang] || ICEBREAKERS_EN;
}
const WYR = [
  ["Always speak in rhymes", "Always sing instead of speaking"],
  ["Live without music for a month", "Live without movies/shows for a month"],
  ["Know every language", "Play every instrument"],
  ["Travel to the past once", "Travel to the future once"],
  ["Always be 10 minutes early", "Always be exactly on time"],
  ["Have unlimited chai/coffee", "Have unlimited snacks"],
  ["Fly like a bird", "Swim like a fish"],
  ["Live in the mountains", "Live by the sea"],
  ["Always whisper", "Always speak loudly"],
  ["Give up your phone for a week", "Give up TV/streaming for a month"],
  ["Know how every magic trick works", "Never be fooled by a lie"],
  ["Eat the same favourite meal daily", "Never eat the same meal twice"],
  ["Be able to pause time", "Be able to rewind 10 seconds"],
  ["Always know the time", "Always know the way"],
  ["Have a personal chef", "Have a personal driver"],
  ["Read minds for a day", "Be invisible for a day"],
  ["Live without internet for a month", "Live without AC/fan for a month"],
  ["Only whisper your secrets", "Only shout your opinions"],
  ["Travel every country slowly", "Visit one favourite place every year"],
  ["Always win at games", "Always win at arguments"],
];


// ---------------------------------------------------------------- regions (worldwide)
const REGION_CODES = {
  'South Asia': 'AF BD BT IN MV NP PK LK',
  'Southeast Asia': 'BN KH ID LA MM MY PH SG TH TL VN',
  'East Asia': 'CN HK JP KP KR MN MO TW',
  'Middle East': 'AE BH CY IL IQ IR JO KW LB OM PS QA SA SY TR YE',
  'Europe': 'AD AL AM AT AZ BA BE BG BY CH CZ DE DK EE ES FI FR GB GE GR HR HU IE IS IT LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SK SM UA VA XK',
  'North America': 'CA US',
  'Latin America': 'AG AR BB BO BR BS BZ CL CO CR CU DM DO EC GD GT GY HN HT JM KN LC MX NI PA PE PY SR SV TT UY VC VE',
  'Africa': 'AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RW SC SD SL SN SO SS ST SZ TD TG TN TZ UG ZA ZM ZW',
  'Oceania': 'AU FJ KI MH FM NR NZ PG PW SB TO TV VU WS',
};
const COUNTRY_REGION = {};
for (const [region, codes] of Object.entries(REGION_CODES))
  for (const c of codes.split(' ')) COUNTRY_REGION[c] = region;
const CHAT_LANGS = ['Any','English','Hindi','Hinglish','Spanish','Portuguese','French','Arabic','Turkish','Russian','Indonesian','Malay','Chinese','Bengali','Urdu','German','Japanese','Korean'];
const UI_LANGS = ['en','hi','hinglish','es','pt','fr','ar','tr','ru','id','ms','zh','bn','ur'];

// ---------------------------------------------------------------- state (memory only)
const clients = new Map(); // id -> client
const queue = [];          // client ids waiting, FIFO
const rooms = new Map();   // roomId -> room (live or ended-tombstone)
const invites = new Map(); // code -> {hostId, expires} private invite rooms
const sha256hex = str => crypto.createHash('sha256').update(str).digest('hex');
function renameClient(c, newId) {
  const oldId = c.id; if (oldId === newId) return;
  clients.delete(oldId); c.id = newId; clients.set(newId, c);
  for (let i = 0; i < queue.length; i++) if (queue[i] === oldId) queue[i] = newId;
  for (const inv of invites.values()) if (inv.hostId === oldId) inv.hostId = newId;
  for (const o of clients.values()) if (o.blocked?.has(oldId)) { o.blocked.delete(oldId); o.blocked.add(newId); }
  for (const e of sseTickets.values()) if (e.clientId === oldId) e.clientId = newId;
  const rekey = obj => { if (obj && Object.hasOwn(obj, oldId)) { obj[newId] = obj[oldId]; delete obj[oldId]; } };
  for (const room of rooms.values()) {
    if (room.a === oldId) room.a = newId;
    if (room.b === oldId) room.b = newId;
    if (room.endedBy === oldId) room.endedBy = newId;
    if (room.gameProposal?.from === oldId) room.gameProposal.from = newId;
    if (room.mediaProposal?.from === oldId) room.mediaProposal.from = newId;
    if (room.mediaGrant?.for === oldId) room.mediaGrant.for = newId;
    for (const k of ['mediaCooldownUntil','mediaProposalCount','gameCooldownUntil',
      'gameProposalCount','chatAgain','social','socialNotifiedAt']) rekey(room[k]);
    for (const g of Object.values(room.games || {})) { rekey(g.picks); rekey(g.score); }
  }
}
// SSE tickets: EventSource cannot set headers, so the stream URL carries a
// credential — it must NOT be the long-lived clientId bearer token (URLs land
// in proxy/server logs). /api/join mints a short-lived, single-use ticket;
// only its SHA-256 hash is kept server-side. Reconnect = re-join for a fresh
// ticket (client does this automatically with backoff).
const sseTickets = new Map(); // sha256(ticket) hex -> {clientId, expires}
const SSE_TICKET_MS = Number(process.env.AJNABI_SSE_TICKET_MS || 30000);
const SSE_TICKETS_PER_CLIENT = 4;
function mintSseTicket(client) {
  const ticket = crypto.randomBytes(32).toString('base64url');
  const hash = crypto.createHash('sha256').update(ticket).digest('hex');
  client.ticketHashes = client.ticketHashes || [];
  client.ticketHashes.push(hash);
  while (client.ticketHashes.length > SSE_TICKETS_PER_CLIENT)
    sseTickets.delete(client.ticketHashes.shift()); // bound outstanding tickets
  sseTickets.set(hash, { clientId: client.id, expires: now() + SSE_TICKET_MS });
  return ticket;
}
function consumeSseTicket(ticket) {
  if (typeof ticket !== 'string' || !ticket || ticket.length > 128) return null;
  const hash = crypto.createHash('sha256').update(ticket).digest('hex');
  const entry = sseTickets.get(hash);
  if (!entry) return null;
  sseTickets.delete(hash); // single-use, even if expired
  const client = clients.get(entry.clientId);
  if (client && client.ticketHashes)
    client.ticketHashes = client.ticketHashes.filter(h => h !== hash);
  if (entry.expires < now()) return null;
  return client || null;
}

function uid() { return crypto.randomUUID(); }
function now() { return Date.now(); }

function send(client, type, data) {
  if (!client || !client.res || client.res.writableEnded) return;
  // Slow-consumer guard: never buffer unboundedly for a client that stopped
  // reading its SSE stream — drop that connection instead of eating memory.
  if (client.res.writableLength > 1000000) { client.res.destroy(); return; }
  client.res.write(`event: ${type}\ndata: ${JSON.stringify(data || {})}\n\n`);
}
function partnerOf(client) {
  if (!client.roomId) return null;
  const room = rooms.get(client.roomId);
  if (!room) return null;
  return clients.get(room.a === client.id ? room.b : room.a) || null;
}
function onlineCount() {
  let n = 0;
  for (const c of clients.values()) if (c.res) n++;
  return n;
}
let lastStatsAt = 0, statsTimer = null;
function broadcastStats() {
  // Coalesce to at most ~2/s with a trailing send. Uncoalesced, any cheap
  // action (cancel_queue, SSE reconnect churn) fanned one stats write out to
  // EVERY connected client per request — a 1-to-N amplification DoS lever.
  // The 1s interval tick still guarantees freshness.
  const t = now(), wait = 500 - (t - lastStatsAt);
  if (wait > 0) {
    if (!statsTimer) statsTimer = setTimeout(() => { statsTimer = null; broadcastStats(); }, wait);
    return;
  }
  lastStatsAt = t;
  const data = { online: onlineCount(), inQueue: queue.length };
  const pos = new Map(queue.map((id, i) => [id, i + 1])); // O(n), not O(n*q)
  for (const c of clients.values()) {
    send(c, 'stats', { ...data, position: pos.get(c.id) || null });
  }
}

// ---------------------------------------------------------------- free speech
// Adults may talk however they want: profanity included, nothing censored or
// altered. This detector NEVER blocks or edits a message; it only triggers a
// one-time gentle hint to the sender that they are sharing contact details.
// Bounded quantifiers are load-bearing: the unbounded email pattern was
// quadratic on a 10k-char message (~1.4s of blocked event loop per message).
const CONTACT_RE = /[\w.+-]{1,64}@[\w-]{1,63}\.[\w.]{2,24}|https?:\/\/\S{1,200}|\bwww\.\S{1,200}|(\+?\d[\s-]?){10,15}/i;
const MSG_MAX_CHARS = 10000;      // generous technical cap only
const MSG_RATE_MAX = 30;          // technical flood guard, per window below
const MSG_RATE_WINDOW_MS = 5000;

// ---------------------------------------------------------------- matching
const LANG_BRIDGES = [ // mutually intelligible / commonly mixed pairs
  ['Hinglish','Hindi'], ['Hinglish','English'], ['Hindi','Urdu'],
  ['Indonesian','Malay'], ['Spanish','Portuguese'],
];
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
function samePerson(a, b) {
  // One human, several sessions (second tab / reconnect ghost): match on
  // device, not session, or a lone user matches themselves (online=1).
  if (!a || !b) return false;
  if (a.id === b.id) return true;
  if (a.deviceHash && b.deviceHash && a.deviceHash === b.deviceHash) return true;
  if (a.blockKey && b.blockKey && a.blockKey === b.blockKey) return true;
  return false;
}
function blockedPair(a, b) {
  if (samePerson(a, b)) return true;
  if (a.blocked.has(b.id) || b.blocked.has(a.id)) return true;
  if (b.blockKey && (a.blockedKeys || []).includes(b.blockKey)) return true;
  if (a.blockKey && (b.blockedKeys || []).includes(a.blockKey)) return true;
  return false;
}

const QUEUE_SCAN_MAX = 200; // bound the O(q^2) pair scan; longest-waiting first
function tryMatch() {
  // Pass 1: best preference-compatible pair (score >= 4 => language fits + vibe/tag fit)
  let best = null;
  const qn = Math.min(queue.length, QUEUE_SCAN_MAX);
  for (let i = 0; i < qn; i++) {
    for (let j = i + 1; j < qn; j++) {
      const a = clients.get(queue[i]), b = clients.get(queue[j]);
      if (!a || !b || !a.res || !b.res || blockedPair(a, b)) continue;
      const { score, shared, prefOk } = compatScore(a, b);
      if (prefOk && (!best || score > best.score)) best = { a, b, score, shared, kind: 'preference' };
    }
  }
  // Pass 2: no preference pair waiting -> match ANY waiting strangers
  // right now, random pair among the eligible. No fallback wait.
  if (!best) {
    const pairs = [];
    for (let i = 0; i < qn; i++) {
      for (let j = i + 1; j < qn; j++) {
        const a = clients.get(queue[i]), b = clients.get(queue[j]);
        if (!a || !b || !a.res || !b.res || blockedPair(a, b)) continue;
        pairs.push([a, b]);
      }
    }
    if (pairs.length) {
      const [a, b] = pairs[Math.floor(Math.random() * pairs.length)];
      const { score, shared } = compatScore(a, b);
      best = { a, b, score, shared, kind: 'anyone' };
    }
  }
  if (!best) return false;
  startRoom(best.a, best.b, best.kind, best.shared);
  return true;
}
const IDLE_CLIENT_MS = Number(process.env.AJNABI_IDLE_CLIENT_MS || 120000);
function dropClient(client) {
  const i = queue.indexOf(client.id);
  if (i >= 0) queue.splice(i, 1);
  if (client.inviteCode) { invites.delete(client.inviteCode); client.inviteCode = null; }
  for (const h of client.ticketHashes || []) sseTickets.delete(h);
  client.ticketHashes = [];
  if (client.roomId) leaveRoom(client, 'left');
  clients.delete(client.id);
}
setInterval(() => {
  while (tryMatch()) {}
  const t = now();
  for (const [code, inv] of invites) if (inv.expires < t) invites.delete(code);
  for (const [hash, tk] of sseTickets) if (tk.expires < t) sseTickets.delete(hash);
  // Reap ghosts: joined but never opened SSE (or long gone) must not pile up
  // in memory or sit in the queue matching real users with nobody.
  for (const c of [...clients.values()])
    if (!c.res && t - (c.lastSeen || 0) > IDLE_CLIENT_MS) dropClient(c);
  // Connected-but-AFK queue ghosts expire (20 min), same as the Worker.
  for (const id of [...queue]) {
    const c = clients.get(id);
    if (c && c.queueSince && t - c.queueSince > 20 * 60 * 1000) {
      queue.splice(queue.indexOf(id), 1); c.state = 'idle'; c.queueSince = 0;
      send(c, 'queue_expired', {});
    }
  }
  broadcastStats();
}, 1000);

function pickIcebreakerIdx(a, b, excludeIdx) {
  // Small banks (ES/AR/TR/ID/HI) have 8 aligned questions; stay in that range
  // when either side uses one so both see the same question in their language.
  const small = [a, b].some(c => iceBankFor(c).length <= 8);
  const n = small ? 8 : 22;
  let i;
  do { i = crypto.randomInt(n); } while (i === excludeIdx && n > 1);
  return i;
}
function icebreakerFor(client, idx) {
  const bank = iceBankFor(client);
  return bank[idx % bank.length];
}

function startRoom(a, b, kind, shared) {
  if (!a || !b || samePerson(a, b)) return false; // never your own stranger
  for (const c of [a, b]) {
    const qi = queue.indexOf(c.id);
    if (qi >= 0) queue.splice(qi, 1);
    c.state = 'chat';
  }
  const room = {
    id: uid(), a: a.id, b: b.id, ended: false, endReason: null,
    icebreakerIdx: pickIcebreakerIdx(a, b, -1), icebreakerAt: 0,
    games: {
      wyr: { round: 0, question: null, picks: {}, active: false },
      rps: { round: 0, picks: {}, active: false, score: { [a.id]: 0, [b.id]: 0 }, draws: 0 },
      number: { round: 0, picks: {}, active: false, target: null, score: { [a.id]: 0, [b.id]: 0 }, draws: 0 },
    },
    // Games open only with BOTH parties' consent (Lakshay, 2026-12-13):
    // one proposes, the other accepts — otherwise it stays normal chat.
    gameProposal: null, // { game, from, timer }
    activeGame: null,
    gameCooldownUntil: {}, gameProposalCount: {},
    mediaProposal: null, mediaGrant: null, mediaCooldownUntil: {}, mediaProposalCount: {},
    callProposal: null, callActive: null, callCooldownUntil: {}, callProposalCount: {},
    chatAgain: {}, social: {}, socialDeclined: false, socialRevealed: false,
    socialNotifiedAt: {}, msgCount: 0, gamesFinished: 0,
  };
  rooms.set(room.id, room);
  a.roomId = room.id; b.roomId = room.id;
  const describe = (me, other) => ({
    kind, sharedTags: shared || [],
    partner: { blockKey: other.blockKey || null, country: other.prefs.country, region: COUNTRY_REGION[other.prefs.country] || null,
               lang: other.prefs.lang, vibe: other.prefs.vibe, tags: other.prefs.tags,
               tz: other.prefs.tz },
    you: { country: me.prefs.country, lang: me.prefs.lang, vibe: me.prefs.vibe },
    icebreaker: icebreakerFor(me, room.icebreakerIdx),
  });
  send(a, 'matched', describe(a, b));
  send(b, 'matched', describe(b, a));
  broadcastStats();
  return true;
}

function endRoom(room, reason, byId) {
  if (!room || room.ended) return;
  room.ended = true; room.endReason = reason; room.endedAt = now(); room.endedBy = byId;
  room.chatAgain = {}; room.social = {};
  if (room.gameProposal) { clearTimeout(room.gameProposal.timer); room.gameProposal = null; }
  if (room.mediaProposal) { clearTimeout(room.mediaProposal.timer); room.mediaProposal = null; }
  if (room.callProposal) { clearTimeout(room.callProposal.timer); room.callProposal = null; }
  room.callActive = null;
  room.mediaGrant = null;
  room.activeGame = null;
  for (const id of [room.a, room.b]) {
    const c = clients.get(id);
    if (!c) continue;
    c.state = 'ended'; // tombstone window for mutual "chat again"
    send(c, 'chat_ended', { reason, byYou: id === byId, chatAgainMs: CHAT_AGAIN_MS });
  }
  room.expireTimer = setTimeout(() => {
    rooms.delete(room.id);
    for (const id of [room.a, room.b]) {
      const c = clients.get(id);
      if (c && c.roomId === room.id && c.state === 'ended') {
        c.roomId = null; c.state = 'idle';
        send(c, 'chat_again_expired', {});
      }
    }
  }, CHAT_AGAIN_MS);
  broadcastStats();
}

function leaveRoom(client, reason) {
  const room = rooms.get(client.roomId);
  if (room && !room.ended) endRoom(room, reason, client.id);
  else if (room && room.ended) {
    // leaving the ended screen kills the chat-again window for the partner too
    const other = partnerOf(client);
    if (other && other.state === 'ended') send(other, 'chat_again_unavailable', {});
    clearTimeout(room.expireTimer);
    rooms.delete(room.id);
    if (other && other.roomId === room.id) { other.roomId = null; other.state = 'idle'; }
    client.roomId = null;
  }
}

function joinQueue(client) {
  if (client.state === 'chat') return;
  // One queue slot per device: evict same-device entries (ghost/second
  // tab), newest wins; disconnected ghosts are dropped outright.
  for (const other of [...clients.values()]) {
    if (other.id === client.id || !samePerson(client, other) || other.state === 'chat') continue;
    if (!other.res) { dropClient(other); continue; }
    const qi = queue.indexOf(other.id);
    if (qi >= 0) { queue.splice(qi, 1); other.state = 'idle'; send(other, 'session_replaced', {}); }
  }
  // Re-queueing while already queued (e.g. prefs tweak) must not reset the
  // fallback clock — that delayed the anyone-match indefinitely (fairness).
  if (!queue.includes(client.id)) { queue.push(client.id); client.queueSince = now(); }
  client.state = 'queue';
  while (tryMatch()) {} // match first: instant pair never flashes a queue screen
  if (client.state === 'queue')
    send(client, 'queued', { position: queue.indexOf(client.id) + 1, online: onlineCount(), fallbackMs: 0 });
  broadcastStats();
}

// ---------------------------------------------------------------- games
// Mutual consent only: a game opens on both sides solely after one party
// proposes it and the other accepts. One-sided start/pick is rejected here
// on the server, not just hidden in the UI. Normal chat always continues.
// Allowlist, never index room.games with raw input: '__proto__'/'constructor'/
// 'toString' resolve through the prototype chain and would pollute
// Object.prototype (round/picks/active) or crash the request.
const GAME_NAMES = new Set(['wyr', 'rps', 'number']);
function startGameRound(room, game) {
  if (!GAME_NAMES.has(game)) return;
  const g = room.games[game];
  g.round++; g.picks = {}; g.active = true;
  room.activeGame = game;
  if (game === 'wyr') g.question = WYR[crypto.randomInt(WYR.length)];
  if (game === 'number') g.target = 1 + crypto.randomInt(10); // crypto: Math.random state is recoverable from outputs
  const payload = { game, round: g.round, question: g.question || null };
  send(clients.get(room.a), 'game_started', payload);
  send(clients.get(room.b), 'game_started', payload);
}
function clearProposal(room) {
  if (room.gameProposal) { clearTimeout(room.gameProposal.timer); room.gameProposal = null; }
}
function gamePropose(client, game) {
  const room = rooms.get(client.roomId);
  const partner = partnerOf(client);
  if (!room || room.ended || !partner || !GAME_NAMES.has(game)) return { ok: false, error: 'no_chat' };
  if (room.activeGame) return { ok: false, error: 'game_in_progress' };
  const pending = room.gameProposal;
  if (pending) {
    if (pending.from === client.id) return { ok: false, error: 'proposal_pending' };
    // Both asked at once: same game = mutual consent, open it. Different
    // game = the first proposal wins; answer that one first.
    if (pending.game === game) { clearProposal(room); startGameRound(room, game); return { ok: true, accepted: true }; }
    return { ok: false, error: 'proposal_pending' };
  }
  const until = room.gameCooldownUntil[client.id] || 0;
  if (now() < until) return { ok: false, error: 'cooldown', retryAfterMs: until - now() };
  const count = room.gameProposalCount[client.id] || 0;
  if (count >= GAME_MAX_PROPOSALS) return { ok: false, error: 'too_many_proposals' };
  room.gameProposalCount[client.id] = count + 1;
  const proposal = { game, from: client.id, timer: null };
  proposal.timer = setTimeout(() => {
    if (room.gameProposal !== proposal || room.ended) return;
    room.gameProposal = null;
    room.gameCooldownUntil[client.id] = now() + GAME_COOLDOWN_MS;
    send(client, 'game_declined', { game, reason: 'timeout' });
    send(partnerOf(client), 'game_proposal_expired', { game });
  }, GAME_PROPOSAL_MS);
  room.gameProposal = proposal;
  send(client, 'game_proposal_sent', { game, expiresMs: GAME_PROPOSAL_MS });
  send(partner, 'game_proposed', { game, expiresMs: GAME_PROPOSAL_MS });
  return { ok: true };
}
function gameAccept(client) {
  const room = rooms.get(client.roomId);
  const pending = room && room.gameProposal;
  if (!room || room.ended || !pending || pending.from === client.id)
    return { ok: false, error: 'no_proposal' };
  const game = pending.game;
  clearProposal(room);
  startGameRound(room, game);
  return { ok: true };
}
function gameDecline(client) {
  const room = rooms.get(client.roomId);
  const pending = room && room.gameProposal;
  if (!room || room.ended || !pending || pending.from === client.id)
    return { ok: false, error: 'no_proposal' };
  const { game, from } = pending;
  clearProposal(room);
  room.gameCooldownUntil[from] = now() + GAME_COOLDOWN_MS;
  send(clients.get(from), 'game_declined', { game, reason: 'declined' });
  return { ok: true };
}
function gameCancel(client) {
  const room = rooms.get(client.roomId);
  const pending = room && room.gameProposal;
  if (!room || room.ended || !pending || pending.from !== client.id)
    return { ok: false, error: 'no_proposal' };
  const { game } = pending;
  clearProposal(room);
  send(partnerOf(client), 'game_proposal_cancelled', { game });
  return { ok: true };
}
function gamePick(client, game, choice) {
  const room = rooms.get(client.roomId);
  if (!room || room.ended || !GAME_NAMES.has(game)) return { ok: false, error: 'no_chat' };
  const g = room.games[game];
  // No consent, no pick: only the mutually-agreed active round accepts picks.
  if (room.activeGame !== game || !g.active) return { ok: false, error: 'consent_required' };
  if (g.picks[client.id] !== undefined) return { ok: false, error: 'already_picked' };
  const valid = { wyr: [0, 1], rps: ['rock', 'paper', 'scissors'], number: [1,2,3,4,5,6,7,8,9,10] }[game];
  if (!valid.includes(choice)) return { ok: false, error: 'bad_choice' };
  g.picks[client.id] = choice;
  send(client, 'game_pick_locked', { game, round: g.round });
  send(partnerOf(client), 'game_partner_picked', { game, round: g.round });
  if (Object.keys(g.picks).length < 2) return { ok: true };
  room.gamesFinished++;
  g.active = false; room.activeGame = null; // round over: next one needs fresh consent
  // both in -> reveal
  const other = partnerOf(client);
  let result = { game, round: g.round, question: g.question || null, target: g.target || null };
  const mine = g.picks[client.id], theirs = g.picks[other.id];
  if (game === 'rps') {
    const beats = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
    if (mine === theirs) g.draws++;
    else if (beats[mine] === theirs) g.score[client.id]++;
    else g.score[other.id]++;
  }
  if (game === 'number') {
    const dm = Math.abs(mine - g.target), dt = Math.abs(theirs - g.target);
    if (dm === dt) g.draws++;
    else if (dm < dt) g.score[client.id]++;
    else g.score[other.id]++;
  }
  for (const [me, them] of [[client, other], [other, client]]) {
    send(me, 'game_result', {
      ...result,
      yourPick: g.picks[me.id], theirPick: g.picks[them.id],
      same: g.picks[me.id] === g.picks[them.id],
      score: g.score ? { you: g.score[me.id], them: g.score[them.id], draws: g.draws } : null,
    });
  }
  return { ok: true };
}

// ---------------------------------------------------------------- actions

// Media: consent per send, relay only, never stored (mirror of worker.js).
const MEDIA_PROPOSAL_MS = 30000, MEDIA_COOLDOWN_MS = 60000,
      MEDIA_MAX_PROPOSALS = 5, MEDIA_GRANT_MS = 120000, MEDIA_MAX_BYTES = 10 * 1024 * 1024, MEDIA_CHUNK_B64 = 400000;
const MEDIA_MIMES = new Set(['image/jpeg','image/png','image/webp','image/gif',
  'video/mp4','video/webm','video/quicktime']); // photo + video only
const MEDIA_EXTS = {
  'image/jpeg': ['.jpg', '.jpeg'], 'image/png': ['.png'],
  'image/webp': ['.webp'], 'image/gif': ['.gif'],
  'video/mp4': ['.mp4', '.m4v'], 'video/webm': ['.webm'],
  'video/quicktime': ['.mov'],
};
function sanitizeMediaMeta(body) {
  const mime = String(body.mime || '').slice(0, 60).toLowerCase();
  const name = safeSlice(stripCtl(String(body.name || 'file').slice(0, 200)), 80)
    .replace(/[\\/]/g, '_') || 'file';
  const size = Number(body.size);
  if (!MEDIA_MIMES.has(mime)) return null;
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
function mediaMagicOk(mime, b64) {
  let bin;
  try { bin = Buffer.from(b64.slice(0, 64), 'base64'); } catch { return false; }
  const ascii = (from, str) => bin.subarray(from, from + str.length).toString('latin1') === str;
  switch (mime) {
    case 'image/jpeg': return bin[0] === 0xff && bin[1] === 0xd8 && bin[2] === 0xff;
    case 'image/png': return bin[0] === 0x89 && ascii(1, 'PNG');
    case 'image/webp': return ascii(0, 'RIFF') && ascii(8, 'WEBP');
    case 'image/gif': return ascii(0, 'GIF87a') || ascii(0, 'GIF89a');
    case 'video/webm': return bin[0] === 0x1a && bin[1] === 0x45 && bin[2] === 0xdf && bin[3] === 0xa3;
    case 'video/mp4':
    case 'video/quicktime': return ascii(4, 'ftyp');
    default: return false;
  }
}

function mediaRequest(client, body) {
  const room = rooms.get(client.roomId), partner = partnerOf(client);
  if (!room || room.ended || !partner) return { ok: false, error: 'no_chat' };
  if (room.mediaProposal) return { ok: false, error: 'proposal_pending' };
  if (room.mediaGrant && room.mediaGrant.expiresAt > now())
    return { ok: false, error: 'already_accepted' };
  const until = room.mediaCooldownUntil[client.id] || 0;
  if (now() < until) return { ok: false, error: 'cooldown', retryAfterMs: until - now() };
  const count = room.mediaProposalCount[client.id] || 0;
  if (count >= MEDIA_MAX_PROPOSALS) return { ok: false, error: 'too_many_proposals' };
  const meta = sanitizeMediaMeta(body || {});
  if (!meta) return { ok: false, error: 'bad_media' };
  room.mediaProposalCount[client.id] = count + 1;
  const timer = setTimeout(() => {
    if (!room.mediaProposal || room.mediaProposal.from !== client.id) return;
    room.mediaProposal = null;
    room.mediaCooldownUntil[client.id] = now() + MEDIA_COOLDOWN_MS;
    send(client, 'media_declined', { reason: 'timeout' });
    const p = partnerOf(client); if (p) send(p, 'media_request_expired', {});
  }, MEDIA_PROPOSAL_MS);
  if (timer.unref) timer.unref();
  room.mediaProposal = { from: client.id, timer, meta };
  send(client, 'media_request_sent', { expiresMs: MEDIA_PROPOSAL_MS, meta });
  send(partner, 'media_requested', { expiresMs: MEDIA_PROPOSAL_MS, meta });
  return { ok: true };
}
function mediaAccept(client) {
  const room = rooms.get(client.roomId), pending = room && room.mediaProposal;
  if (!room || room.ended || !pending || pending.from === client.id) return { ok: false, error: 'no_proposal' };
  clearTimeout(pending.timer); room.mediaProposal = null;
  room.mediaGrant = { for: pending.from, expiresAt: now() + MEDIA_GRANT_MS, meta: pending.meta, sentBytes: 0, nextSeq: 0 };
  const from = clients.get(pending.from);
  if (from) send(from, 'media_accepted', { expiresMs: MEDIA_GRANT_MS });
  return { ok: true };
}
function mediaDecline(client) {
  const room = rooms.get(client.roomId), pending = room && room.mediaProposal;
  if (!room || room.ended || !pending || pending.from === client.id) return { ok: false, error: 'no_proposal' };
  clearTimeout(pending.timer); room.mediaProposal = null;
  room.mediaCooldownUntil[pending.from] = now() + MEDIA_COOLDOWN_MS;
  const from = clients.get(pending.from);
  if (from) send(from, 'media_declined', { reason: 'declined' });
  return { ok: true };
}
function mediaCancel(client) {
  const room = rooms.get(client.roomId), pending = room && room.mediaProposal;
  if (!room || room.ended || !pending || pending.from !== client.id) return { ok: false, error: 'no_proposal' };
  clearTimeout(pending.timer); room.mediaProposal = null;
  const partner = partnerOf(client);
  if (partner) send(partner, 'media_request_cancelled', {});
  return { ok: true };
}
function mediaChunk(client, body) {
  const room = rooms.get(client.roomId), partner = partnerOf(client);
  if (!room || room.ended || !partner) return { ok: false, error: 'no_chat' };
  const grant = room.mediaGrant;
  if (!grant || grant.for !== client.id || grant.expiresAt <= now())
    return { ok: false, error: 'consent_required' };
  const data = typeof body.data === 'string' ? body.data : '';
  const seq = Number(body.seq), total = Number(body.total);
  if (!Number.isInteger(seq) || !Number.isInteger(total) || total < 1 || total > 64 ||
      seq !== grant.nextSeq || seq >= total ||
      data.length < 4 || data.length > MEDIA_CHUNK_B64 || data.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
    return { ok: false, error: 'bad_media' };
  // E2EE ciphertext: receiver magic-checks after decrypt (client-side).
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  grant.sentBytes += data.length * 3 / 4 - padding;
  if (grant.sentBytes > grant.meta.size || grant.sentBytes > MEDIA_MAX_BYTES) {
    room.mediaGrant = null; return { ok: false, error: 'too_large' };
  }
  if (seq === total - 1 && grant.sentBytes !== grant.meta.size) {
    room.mediaGrant = null; return { ok: false, error: 'bad_media' };
  }
  grant.nextSeq++;
  const done = seq === total - 1;
  send(partner, 'media_chunk', { seq, total, data, meta: seq === 0 ? grant.meta : undefined, done });
  if (done) { room.mediaGrant = null; room.msgCount++; }
  return { ok: true, done };
}
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
function sanitizeEnc(enc, maxCt) {
  if (!enc || typeof enc !== 'object' || Array.isArray(enc)) return null;
  const iv = typeof enc.iv === 'string' ? enc.iv : '', ct = typeof enc.ct === 'string' ? enc.ct : '';
  if (iv.length !== 16 || !B64_RE.test(iv)) return null;
  if (ct.length < 24 || ct.length > maxCt || ct.length % 4 !== 0 || !B64_RE.test(ct)) return null;
  return { iv, ct };
}
const CALL_PROPOSAL_MS = 30000, CALL_COOLDOWN_MS = 60000, CALL_MAX_PROPOSALS = 5;
function callRequest(client, body) {
  const kind = body && body.callKind === 'video' ? 'video' : 'voice';
  const room = rooms.get(client.roomId), partner = partnerOf(client);
  if (!room || room.ended || !partner) return { ok: false, error: 'no_chat' };
  if (room.callActive) return { ok: false, error: 'already_in_call' };
  if (room.callProposal) return { ok: false, error: 'proposal_pending' };
  const until = room.callCooldownUntil[client.id] || 0;
  if (now() < until) return { ok: false, error: 'cooldown', retryAfterMs: until - now() };
  const count = room.callProposalCount[client.id] || 0;
  if (count >= CALL_MAX_PROPOSALS) return { ok: false, error: 'too_many_proposals' };
  room.callProposalCount[client.id] = count + 1;
  const timer = setTimeout(() => {
    if (!room.callProposal || room.callProposal.from !== client.id) return;
    room.callProposal = null; room.callCooldownUntil[client.id] = now() + CALL_COOLDOWN_MS;
    send(client, 'call_declined', { reason: 'timeout' });
    const p = partnerOf(client); if (p) send(p, 'call_request_expired', {});
  }, CALL_PROPOSAL_MS); if (timer.unref) timer.unref();
  room.callProposal = { from: client.id, kind, timer };
  send(client, 'call_request_sent', { expiresMs: CALL_PROPOSAL_MS });
  send(partner, 'call_requested', { expiresMs: CALL_PROPOSAL_MS, callKind: kind });
  return { ok: true };
}
function callAccept(client) {
  const room = rooms.get(client.roomId), pending = room && room.callProposal;
  if (!room || room.ended || !pending || pending.from === client.id) return { ok: false, error: 'no_proposal' };
  clearTimeout(pending.timer); room.callProposal = null;
  room.callActive = { from: pending.from, kind: pending.kind || 'voice', startedAt: now() };
  const from = clients.get(pending.from); if (from) send(from, 'call_accepted', {});
  return { ok: true };
}
function callDecline(client) {
  const room = rooms.get(client.roomId), pending = room && room.callProposal;
  if (!room || room.ended || !pending || pending.from === client.id) return { ok: false, error: 'no_proposal' };
  clearTimeout(pending.timer); room.callProposal = null;
  room.callCooldownUntil[pending.from] = now() + CALL_COOLDOWN_MS;
  const from = clients.get(pending.from); if (from) send(from, 'call_declined', { reason: 'declined' });
  return { ok: true };
}
function callCancel(client) {
  const room = rooms.get(client.roomId), pending = room && room.callProposal;
  if (!room || room.ended || !pending || pending.from !== client.id) return { ok: false, error: 'no_proposal' };
  clearTimeout(pending.timer); room.callProposal = null;
  const partner = partnerOf(client); if (partner) send(partner, 'call_request_cancelled', {});
  return { ok: true };
}
function callEnd(client) {
  const room = rooms.get(client.roomId), partner = partnerOf(client);
  if (!room || room.ended) return { ok: false, error: 'no_chat' };
  if (room.callProposal && room.callProposal.from === client.id) return callCancel(client);
  if (!room.callActive) return { ok: false, error: 'no_call' };
  room.callActive = null; if (partner) send(partner, 'call_ended', {});
  return { ok: true };
}
function callSignal(client, body) {
  const room = rooms.get(client.roomId), partner = partnerOf(client);
  if (!room || room.ended || !partner || !room.callActive) return { ok: false, error: 'consent_required' };
  if (!['offer', 'answer', 'ice'].includes(body.signalKind)) return { ok: false, error: 'bad_signal' };
  const enc = sanitizeEnc(body.enc, 60000);
  if (!enc) return { ok: false, error: 'e2ee_required' };
  send(partner, 'call_signal', { signalKind: body.signalKind, enc });
  return { ok: true };
}
function handleAction(client, body) {
  client.lastSeen = now();
  const room = rooms.get(client.roomId);
  const partner = partnerOf(client);
  switch (body.type) {
    case 'queue': {
      // No queueing from inside a chat (double-room escape), and no ghost
      // queueing without a live SSE stream to actually receive the match.
      if (client.state === 'chat') return { ok: false, error: 'in_chat' };
      if (!client.res) return { ok: false, error: 'not_connected' };
      if (client.state === 'ended') leaveRoom(client, 'next');
      if (client.state === 'invite_wait') { // switching to random chat kills the invite
        if (client.inviteCode) invites.delete(client.inviteCode);
        client.inviteCode = null; client.state = 'idle';
      }
      if (body.prefs) client.prefs = sanitizePrefs(body.prefs, client.edgeCountry);
      joinQueue(client);
      return { ok: true };
    }
    case 'cancel_queue': {
      // Only a queued client goes idle. Resetting state unconditionally let
      // a chatting user re-queue / create invites into a second room.
      const i = queue.indexOf(client.id);
      if (i >= 0) queue.splice(i, 1);
      if (client.state === 'queue') client.state = 'idle';
      broadcastStats();
      return { ok: true };
    }
    case 'message': {
      if (!room || room.ended || !partner) return { ok: false, error: 'no_chat' };
      if (typeof body.text === 'string' && body.text) return { ok: false, error: 'e2ee_required' };
      const enc = sanitizeEnc(body.enc, 40000);
      if (!enc) return { ok: false, error: 'e2ee_required' };
      const t = now();
      client.msgTimes = client.msgTimes.filter(x => t - x < MSG_RATE_WINDOW_MS);
      if (client.msgTimes.length >= MSG_RATE_MAX) {
        send(client, 'notice', { code: 'rate', text: 'Slow down a little — too many messages too fast.' });
        return { ok: false, error: 'rate_limited' };
      }
      client.msgTimes.push(t); room.msgCount++;
      send(partner, 'message', { enc, at: t });
      return { ok: true, delivered: true };
    }
    case 'reaction': {
      if (!room || room.ended || !partner) return { ok: false, error: 'no_chat' };
      if (typeof body.emoji === 'string' && body.emoji) return { ok: false, error: 'e2ee_required' };
      const enc = sanitizeEnc(body.enc, 2000);
      if (!enc) return { ok: false, error: 'e2ee_required' };
      const t = now();
      client.rxnTimes = (client.rxnTimes || []).filter(x => t - x < 60000);
      if (client.rxnTimes.length >= 60) return { ok: false, error: 'rate_limited' };
      client.rxnTimes.push(t);
      send(partner, 'reaction', { enc });
      return { ok: true };
    }
    case 'e2ee_key': {
      if (!room || room.ended || !partner) return { ok: false, error: 'no_chat' };
      const pub = body.pub;
      if (!pub || typeof pub !== 'object' || pub.kty !== 'EC' || pub.crv !== 'P-256' ||
          !/^[A-Za-z0-9_-]{40,50}$/.test(String(pub.x || '')) ||
          !/^[A-Za-z0-9_-]{40,50}$/.test(String(pub.y || ''))) return { ok: false, error: 'bad_key' };
      send(partner, 'e2ee_key', { pub: { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y } });
      return { ok: true };
    }
    case 'typing': {
      // UI sends at most ~1/s; forward at most ~2.5/s so typing can't flood.
      const t = now();
      if (room && !room.ended && partner && (!body.on || t - (client.lastTypingAt || 0) >= 400)) { /* off always relayed */
        client.lastTypingAt = t;
        send(partner, 'typing', { on: !!body.on });
      }
      return { ok: true };
    }
    case 'icebreaker_new': {
      if (!room || room.ended || !partner) return { ok: false };
      if (now() - room.icebreakerAt < 3000) return { ok: false, error: 'cooldown' };
      room.icebreakerAt = now();
      room.icebreakerIdx = pickIcebreakerIdx(client, partner, room.icebreakerIdx);
      send(client, 'icebreaker', { text: icebreakerFor(client, room.icebreakerIdx), byYou: true });
      send(partner, 'icebreaker', { text: icebreakerFor(partner, room.icebreakerIdx), byYou: false });
      return { ok: true };
    }
    case 'game_propose': return gamePropose(client, body.game);
    case 'game_accept': return gameAccept(client);
    case 'game_decline': return gameDecline(client);
    case 'game_cancel': return gameCancel(client);
    // Legacy one-sided start: always rejected — consent first, via proposal.
    case 'game_start': return { ok: false, error: 'consent_required' };
    case 'game_pick': return gamePick(client, body.game, body.choice);
    case 'media_request': return mediaRequest(client, body);
    case 'media_accept': return mediaAccept(client);
    case 'media_decline': return mediaDecline(client);
    case 'media_cancel': return mediaCancel(client);
    case 'media_chunk': return mediaChunk(client, body);
    case 'call_request': return callRequest(client, body);
    case 'call_accept': return callAccept(client);
    case 'call_decline': return callDecline(client);
    case 'call_cancel': return callCancel(client);
    case 'call_end': return callEnd(client);
    case 'call_signal': return callSignal(client, body);
    case 'skip': {
      if (room && !room.ended) endRoom(room, 'skipped', client.id);
      else if (client.state === 'queue') {
        const i = queue.indexOf(client.id);
        if (i >= 0) queue.splice(i, 1);
        client.state = 'idle';
        broadcastStats();
      } else if (client.state === 'invite_wait') {
        if (client.inviteCode) invites.delete(client.inviteCode);
        client.inviteCode = null; client.state = 'idle';
      }
      if (body.then === 'queue') { // skip -> next stranger, one round-trip
        if (client.state === 'ended') leaveRoom(client, 'next');
        if (body.prefs) client.prefs = sanitizePrefs(body.prefs, client.edgeCountry);
        joinQueue(client);
      }
      return { ok: true };
    }
    case 'block': {
      if (partner && room) {
        client.blocked.add(partner.id);
        partner.blocked.add(client.id); // pair never rematched this session
      }
      if (room && !room.ended) endRoom(room, 'blocked', client.id);
      return { ok: true };
    }
    case 'chat_again': {
      if (!room || !room.ended || !partner) return { ok: false };
      // A block is final: chat-again must not resurrect that pair.
      if (blockedPair(client, partner) || room.endReason === 'blocked')
        return { ok: false, error: 'unavailable' };
      const firstTap = !room.chatAgain[client.id];
      room.chatAgain[client.id] = true;
      if (firstTap) send(partner, 'chat_again_requested', {}); // notify once, not per tap
      // Both tapped but one is mid-disconnect: hold the restart until they
      // reconnect and tap again — starting now would lose their 'matched'.
      if (room.chatAgain[room.a] && room.chatAgain[room.b] && (!client.res || !partner.res))
        return { ok: true, waiting: true };
      if (room.chatAgain[room.a] && room.chatAgain[room.b]) {
        clearTimeout(room.expireTimer);
        rooms.delete(room.id);
        const a = clients.get(room.a), b = clients.get(room.b);
        if (!a || !b) return { ok: false, error: 'unavailable' };
        a.roomId = null; b.roomId = null;
        startRoom(a, b, 'again', compatScore(a, b).shared);
      }
      return { ok: true };
    }
    case 'social_offer': {
      if (!room || room.ended || !partner) return { ok: false };
      if (room.socialRevealed) return { ok: true }; // already swapped; no re-notify spam
      if (room.msgCount < 10 && room.gamesFinished < 1) {
        send(client, 'notice', { code: 'social_locked', text: `Social Swap unlocks after 10 messages or 1 finished game (so far: ${room.msgCount} messages, ${room.gamesFinished} games).` });
        return { ok: false, error: 'social_locked', msgCount: room.msgCount, gamesFinished: room.gamesFinished };
      }
      const handle = safeSlice(stripCtl(String(body.handle || '').slice(0, 200)), 60).trim();
      const platform = safeSlice(stripCtl(String(body.platform || 'Instagram').slice(0, 100)), 30);
      if (!handle) return { ok: false, error: 'empty_handle' };
      room.social[client.id] = { platform, handle };
      // Notify at most once per cooldown per person. (Once-per-round was
      // bypassable: offer -> self-decline reset the flag -> offer again
      // re-notified the partner every cycle, unbounded popup spam.)
      const notifyMs = Number(process.env.AJNABI_SOCIAL_NOTIFY_MS || 30000);
      if (now() - (room.socialNotifiedAt[client.id] || 0) >= notifyMs) {
        room.socialNotifiedAt[client.id] = now();
        send(partner, 'social_requested', { platform });
      }
      if (room.social[room.a] && room.social[room.b]) {
        // both agreed -> only now are handles revealed, to each other
        room.socialRevealed = true;
        send(clients.get(room.a), 'social_revealed', room.social[room.b]);
        send(clients.get(room.b), 'social_revealed', room.social[room.a]);
      } else {
        send(client, 'social_waiting', {});
      }
      return { ok: true };
    }
    case 'social_decline': {
      if (!room || room.ended || room.socialRevealed) return { ok: false };
      // Declining the PARTNER's offer notifies them; withdrawing your OWN
      // offer is silent. (Notifying on self-decline let offer->decline
      // cycles spam the partner with 'social_declined' popups too.)
      const partnerOffered = !!(partner && room.social[partner.id]);
      room.social = {};
      if (partner && partnerOffered) send(partner, 'social_declined', {});
      return { ok: true };
    }
    case 'create_invite': {
      if (client.state === 'chat') return { ok: false, error: 'in_chat' };
      if (!client.res) return { ok: false, error: 'not_connected' };
      if (client.state === 'ended') leaveRoom(client, 'next');
      const qi = queue.indexOf(client.id);
      if (qi >= 0) queue.splice(qi, 1);
      // One live code per host: minting a new one revokes the old (stacked
      // codes all stayed joinable and bloated the invite map).
      if (client.inviteCode) invites.delete(client.inviteCode);
      let code;
      do { code = crypto.randomBytes(6).toString('hex').toUpperCase(); } while (invites.has(code)); // 48-bit
      invites.set(code, { hostId: client.id, expires: now() + 30 * 60 * 1000 });
      client.state = 'invite_wait'; client.inviteCode = code;
      send(client, 'invite_created', { code, expiresMs: 30 * 60 * 1000 });
      broadcastStats();
      return { ok: true, code };
    }
    case 'join_invite': {
      // One uniform failure for every reason (unknown / expired / host gone /
      // blocked / you're busy): distinct errors were a code-validity oracle.
      const fail = { ok: false, error: 'invite_unavailable' };
      if (client.state === 'chat' || client.state === 'invite_wait' || !client.res) return fail;
      const code = String(body.code || '').slice(0, 32).toUpperCase().trim();
      if (!/^[0-9A-F]{12}$/.test(code)) return fail;
      const inv = invites.get(code);
      if (!inv || inv.expires < now()) { invites.delete(code); return fail; }
      const host = clients.get(inv.hostId);
      if (!host || host.id === client.id || host.state !== 'invite_wait' || !host.res) return fail;
      if (blockedPair(host, client)) return fail;
      if (client.state === 'ended') leaveRoom(client, 'next');
      if (body.prefs) client.prefs = sanitizePrefs(body.prefs, client.edgeCountry);
      invites.delete(code);
      host.inviteCode = null;
      startRoom(host, client, 'invite', compatScore(host, client).shared);
      return { ok: true };
    }
    case 'cancel_invite': {
      if (client.inviteCode) invites.delete(client.inviteCode);
      client.inviteCode = null;
      if (client.state === 'invite_wait') client.state = 'idle';
      return { ok: true };
    }
    default: return { ok: false, error: 'unknown_action' };
  }
}

// Strip C0/C1 controls + bidi overrides from short identity-ish fields
// (tags, platform, handle) so they can't spoof the partner's UI. Chat
// message text is NEVER passed through this — verbatim delivery stands.
const stripCtl = s => s.replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, '');
// Slice without splitting a surrogate pair (a trailing lone high surrogate
// is invalid text for the partner's client/history).
const safeSlice = (s, n) => { const out = s.slice(0, n);
  return /[\uD800-\uDBFF]$/.test(out) ? out.slice(0, -1) : out; };
function sanitizePrefs(p, edgeCountry) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) p = {};
  const pick = (v, list, dflt) => list.includes(v) ? v : dflt;
  // Live behind Cloudflare, the edge country (CF-IPCountry) is the real one
  // and overrides the self-declared/auto-detected picker. Spoofing the
  // header off-Cloudflare only changes your own displayed country, exactly
  // like the picker does.
  // Country LOCKED to edge (CF-IPCountry behind trusted proxy). Client-sent
  // country ignored; unknown = XX ("Country not shared"), never a guess.
  const edge = String(edgeCountry || '').slice(0, 2).toUpperCase();
  const country = COUNTRY_REGION[edge] ? edge : 'XX';
  const tz = Number(p.tz);
  return {
    lang: pick(p.lang, CHAT_LANGS, 'Any'),
    uiLang: pick(p.uiLang, UI_LANGS, 'en'),
    vibe: pick(p.vibe, ['Any', 'Casual', 'Deep talk', 'Funny', 'Advice', 'Language practice'], 'Any'),
    tags: Array.isArray(p.tags) ? [...new Set(p.tags.slice(0, 12).map(t => safeSlice(stripCtl(String(t).slice(0, 64)).toLowerCase(), 24)).filter(Boolean))].slice(0, 3) : [],
    // Only a country we actually list (and have a flag for). Any other pair
    // of letters is not a place, so it becomes XX = "Country not shared"
    // rather than a made-up flag on the partner's screen.
    country: COUNTRY_REGION[country] ? country : 'XX',
    region: pick(p.region, ['anywhere', 'same-region', 'different-country'], 'anywhere'),
    // self-declared timezone offset, minutes east of UTC (production: derive at edge)
    tz: Number.isFinite(tz) ? Math.max(-720, Math.min(840, Math.round(tz))) : null,
  };
}

// ---------------------------------------------------------------- http
// Security headers on EVERY response. The page gets a per-response CSP nonce
// (inline script/style only run with that nonce; inline event handlers are
// banned in the markup). API/SSE responses get a deny-all CSP. No CORS
// headers are ever sent: the API is same-origin only by design.
//
// WHEN ADS TURN ON (AD_CONFIG.provider='adsense' in public/index.html), the
// page CSP below must additionally allow, or ads will be blocked:
//   script-src  https://pagead2.googlesyndication.com https://*.googlesyndication.com https://*.google.com
//   frame-src   https://googleads.g.doubleclick.net https://*.googlesyndication.com https://*.google.com
//   img-src     https: data:
//   connect-src https://pagead2.googlesyndication.com https://*.googlesyndication.com https://*.google.com https://*.doubleclick.net
//   style-src   'unsafe-inline'   (AdSense injects inline styles)
// Add those only together with the ad launch, not before.
function securityHeaders(req, csp) {
  const h = {
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    // no-referrer: invite codes live in the URL query, never leak them.
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store',
  };
  // HSTS only when actually served over HTTPS (direct TLS or trusted proxy;
  // a spoofed x-forwarded-proto from a direct client must not trigger it).
  if (req.socket.encrypted || (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-proto'] === 'https'))
    h['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  return h;
}
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
function pageCsp(nonce) {
  return [
    "default-src 'self'",
    `script-src 'nonce-${nonce}' https://challenges.cloudflare.com`,
    `style-src 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self' https://challenges.cloudflare.com stun: turn: turns:",
    "frame-src https://challenges.cloudflare.com",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

// Rate limiting (per IP, in-memory; production edge/WAF is the outer layer).
// Generous for real humans, hard stop for invite-code brute force and floods.
const RATE = {
  join:       { max: Number(process.env.AJNABI_RATE_JOIN || 60),       windowMs: 60000 },
  action:     { max: Number(process.env.AJNABI_RATE_ACTION || 600),    windowMs: 60000 },
  inviteFail: { max: Number(process.env.AJNABI_RATE_INVITE_FAIL || 15), windowMs: 600000 },
  stats:      { max: Number(process.env.AJNABI_RATE_STATS || 600),    windowMs: 60000 },
  ice:        { max: Number(process.env.AJNABI_RATE_ICE || 20),       windowMs: 60000 },
};
const rateBuckets = new Map(); // `${kind}:${ip}` -> [timestamps]
const RATE_BUCKETS_MAX = Number(process.env.AJNABI_RATE_BUCKETS_MAX || 10000);
let lastBucketCleanup = 0;
function rateLimited(kind, ip) {
  const { max, windowMs } = RATE[kind];
  const key = kind + ':' + ip, t = now();
  const arr = (rateBuckets.get(key) || []).filter(x => t - x < windowMs);
  if (arr.length >= max) { rateBuckets.set(key, arr); return true; }
  arr.push(t); rateBuckets.set(key, arr);
  // Bound memory under IP churn, amortised: scanning every bucket on every
  // request once past the cap turned the limiter itself into an O(n)-per-
  // request amplifier. Sweep expired at most every 10s; if still over the
  // hard cap, evict oldest buckets (edge/WAF is the outer layer anyway).
  if (rateBuckets.size > RATE_BUCKETS_MAX && t - lastBucketCleanup > 10000) {
    lastBucketCleanup = t;
    for (const [k, v] of rateBuckets) if (!v.length || t - v[v.length - 1] > 600000) rateBuckets.delete(k);
    while (rateBuckets.size > RATE_BUCKETS_MAX) rateBuckets.delete(rateBuckets.keys().next().value);
  }
  return false;
}
function clientIp(req) {
  // Behind Cloudflare/proxy the socket IP is the proxy; trust the forwarded
  // header only when explicitly deployed that way (TRUST_PROXY=1).
  if (process.env.TRUST_PROXY === '1') {
    const fwd = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    // Only IP-shaped values may key a bucket — never arbitrary header text.
    if (/^[0-9a-fA-F:.]{1,64}$/.test(fwd)) return fwd.replace(/^::ffff:/i, '');
  }
  // Normalise IPv4-mapped IPv6 so one client can't split rate buckets
  // across ::ffff:1.2.3.4 and 1.2.3.4.
  return String(req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}

const BODY_MAX_BYTES = 450000; // one 300KB media chunk as base64 + JSON overhead
const BODY_TOO_LARGE = Symbol('too_large'), BODY_BAD_JSON = Symbol('bad_json'),
      BODY_ABORTED = Symbol('aborted');
const BODY_TIMEOUT_MS = Number(process.env.AJNABI_BODY_TIMEOUT_MS || 10000);
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []; let size = 0, done = false;
    // Total body deadline: a drip-fed body must not hold the socket
    // indefinitely (Node's requestTimeout did not cut a partial body in
    // testing — held >36s). 64KB within 10s is generous for real clients.
    const deadline = setTimeout(() => { req.destroy(); finish(BODY_ABORTED); }, BODY_TIMEOUT_MS);
    const finish = (v) => { if (!done) { done = true; clearTimeout(deadline); resolve(v); } };
    req.on('data', c => {
      size += c.length;
      if (size > BODY_MAX_BYTES + 3145728) { // drain margin: 413 must reach honest clients
        // Drain only a bounded margin past the cap so a 413 can be sent;
        // beyond that, cut the connection instead of absorbing an
        // unbounded upload for the full request timeout.
        req.destroy();
        return finish(BODY_ABORTED);
      }
      if (size > BODY_MAX_BYTES) { chunks.length = 0; return; } // discard, keep draining so 413 can be sent
      chunks.push(c);
    });
    req.on('end', () => {
      if (size > BODY_MAX_BYTES) return finish(BODY_TOO_LARGE);
      try { finish(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { finish(BODY_BAD_JSON); }
    });
    req.on('error', () => finish(BODY_BAD_JSON));
  });
}
function json(req, res, code, obj, extra) {
  res.writeHead(code, { ...securityHeaders(req, API_CSP), 'Content-Type': 'application/json', ...(extra || {}) });
  res.end(JSON.stringify(obj));
}

const MAX_CLIENTS = Number(process.env.AJNABI_MAX_CLIENTS || 10000);
let pageCache = null;
const flagCache = new Map(); // code -> Buffer, at most one entry per listed country
const handler = async (req, res) => {
  req.socket._ajnabiReq = true;
  if (req.socket._ajnabiTimer) { clearTimeout(req.socket._ajnabiTimer); req.socket._ajnabiTimer = null; }
  // Re-arm the header deadline for the NEXT request on this keep-alive
  // connection (a drip-fed second request is the same slowloris). SSE
  // responses never finish while live, and are exempt via _ajnabiSse.
  res.on('finish', () => { if (!req.socket._ajnabiSse) armSocketDeadline(req.socket); });
  const ip = clientIp(req);
  try {
    const url = new URL(req.url, 'http://localhost');
    // DNS-rebinding guard for the loopback deployment: a rebound foreign
    // hostname must not reach the local API. Behind a proxy (HOST set to a
    // non-loopback bind) the proxy owns Host validation.
    if (HOST === '127.0.0.1' || HOST === '::1' || HOST === 'localhost') {
      const host = String(req.headers.host || '').toLowerCase();
      if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host))
        return json(req, res, 403, { error: 'bad_host' });
    }
    // CSRF defence-in-depth: browsers always send Origin on POST; if present
    // it must be same-host. (JSON content-type already forces a preflight
    // cross-origin, which gets no CORS grant.)
    if (req.method === 'POST' && req.headers.origin) {
      let originHost = null;
      try { originHost = new URL(req.headers.origin).host.toLowerCase(); } catch {}
      if (!originHost || originHost !== String(req.headers.host || '').toLowerCase())
        return json(req, res, 403, { error: 'bad_origin' });
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && (url.pathname === '/' || url.pathname === '/index.html')) {
      const nonce = crypto.randomBytes(16).toString('base64');
      // Cache the page (103KB sync read per request blocked the loop under
      // a GET / flood); mtime check keeps local edits live without restart.
      const pagePath = path.join(__dirname, 'public', 'index.html');
      const mtime = fs.statSync(pagePath).mtimeMs;
      if (!pageCache || pageCache.mtime !== mtime)
        pageCache = { mtime, html: fs.readFileSync(pagePath, 'utf8') };
      const html = pageCache.html
        .replace('<script>', `<script nonce="${nonce}">`)
        .replace('<style>', `<style nonce="${nonce}">`);
      res.writeHead(200, { ...securityHeaders(req, pageCsp(nonce)), 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(req.method === 'HEAD' ? undefined : html);
    }
    // Local flag images (Windows has no flag emoji). The code comes from a
    // strict pattern AND the country whitelist, so nothing here can reach
    // outside public/flags/ — no user-supplied path is ever joined raw.
    // Flags never change under a name, so they cache hard; a browser only
    // ever asks for the one flag it was matched with.
    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/flags/')) {
      const m = /^\/flags\/([a-z]{2})\.webp$/.exec(url.pathname);
      const code = m ? m[1].toUpperCase() : null;
      if (!code || !COUNTRY_REGION[code]) return json(req, res, 404, { error: 'not_found' });
      let buf = flagCache.get(code);
      if (!buf) {
        try { buf = fs.readFileSync(path.join(__dirname, 'public', 'flags', code.toLowerCase() + '.webp')); }
        catch { return json(req, res, 404, { error: 'not_found' }); }
        flagCache.set(code, buf);
      }
      res.writeHead(200, { ...securityHeaders(req, API_CSP), 'Content-Type': 'image/webp',
        'Content-Length': buf.length, 'Cache-Control': 'public, max-age=31536000, immutable' });
      return res.end(req.method === 'HEAD' ? undefined : buf);
    }
    // Logo assets (option 1 Two Rings): fixed whitelist, no user path joined.
    const LOGO_FILES={'/og.png':['og.png','image/png'],'/icon-192.png':['icon-192.png','image/png'],'/icon-512.png':['icon-512.png','image/png'],'/icon-maskable-512.png':['icon-maskable-512.png','image/png'],'/manifest.webmanifest':['manifest.webmanifest','application/manifest+json']};
    if ((req.method==='GET'||req.method==='HEAD') && LOGO_FILES[url.pathname]) {
      const [file,type]=LOGO_FILES[url.pathname];
      try { const buf=fs.readFileSync(path.join(__dirname,'public',file));
        res.writeHead(200,{...securityHeaders(req,API_CSP),'Content-Type':type,'Content-Length':buf.length,'Cache-Control':'public, max-age=86400'});
        return res.end(req.method==='HEAD'?undefined:buf);
      } catch { return json(req,res,404,{error:'not_found'}); }
    }
    if (req.method === 'GET' && url.pathname === '/api/me') {
      const raw = String(process.env.TRUST_PROXY === '1' ? (req.headers['cf-ipcountry'] || '') : '')
        .slice(0, 2).toUpperCase();
      return json(req, res, 200, { country: COUNTRY_REGION[raw] ? raw : 'XX' });
    }
    if (req.method === 'GET' && url.pathname === '/api/ice') {
      // TURN credentials are served here: throttle unauthenticated minting.
      if (rateLimited('ice', ip)) return json(req, res, 429, { error: 'rate_limited' }, { 'Retry-After': '60' });
      const iceServers = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302'] }];
      let relay = false;
      if (process.env.TURN_URL && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
        iceServers.push({ urls: process.env.TURN_URL, username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
        relay = true;
      }
      return json(req, res, 200, { iceServers, relay });
    }
    if (req.method === 'GET' && url.pathname === '/api/stats') {
      if (rateLimited('stats', ip)) return json(req, res, 429, { error: 'rate_limited' });
      // Aggregate counts only — never per-user data.
      return json(req, res, 200, { online: onlineCount(), inQueue: queue.length, rooms: [...rooms.values()].filter(r => !r.ended).length });
    }
    if (req.method === 'POST' && (url.pathname === '/api/join' || url.pathname === '/api/action')) {
      if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] || '')))
        return json(req, res, 415, { error: 'json_required' });
      const kind = url.pathname === '/api/join' ? 'join' : 'action';
      if (rateLimited(kind, ip)) return json(req, res, 429, { error: 'rate_limited' }, { 'Retry-After': '60' });
      const body = await readBody(req);
      if (body === BODY_ABORTED) return; // socket already cut (upload flood)
      if (body === BODY_TOO_LARGE) return json(req, res, 413, { error: 'payload_too_large' });
      if (body === BODY_BAD_JSON || !body || typeof body !== 'object' || Array.isArray(body))
        return json(req, res, 400, { error: 'invalid_json' });
      if (url.pathname === '/api/join') {
        // Strict booleans: the string "false" must not pass the 18+ gate.
        if (body.ageConfirmed !== true || body.rulesAccepted !== true)
          return json(req, res, 400, { error: 'age_and_rules_required' });
        // Turnstile anti-bot (only when TURNSTILE_SECRET is configured;
        // production is the Cloudflare Worker, which always verifies).
        if (process.env.TURNSTILE_SECRET) {
          const token = typeof body.turnstileToken === 'string' ? body.turnstileToken : '';
          if (!token) return json(req, res, 403, { error: 'turnstile_required' });
          let verified = false;
          try {
            const form = new FormData();
            form.append('secret', process.env.TURNSTILE_SECRET);
            form.append('response', token);
            form.append('remoteip', ip);
            const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',
              { method: 'POST', body: form });
            verified = !!(await r.json()).success;
          } catch {}
          if (!verified) return json(req, res, 403, { error: 'turnstile_failed' });
        }
        // A client-supplied id is only ever a resume token for an existing
        // session; unknown ids are never adopted (no session fixation).
        const deviceHash = typeof body.deviceHash === 'string' && /^[0-9a-f]{64}$/.test(body.deviceHash)
          ? body.deviceHash : null;
        const blockKey = deviceHash ? sha256hex(deviceHash + ':block').slice(0, 32) : null;
        const blockedKeys = Array.isArray(body.blockedKeys)
          ? [...new Set(body.blockedKeys.slice(0, 200).filter(k => typeof k === 'string' && /^[0-9a-f]{32}$/.test(k)))] : [];
        let client = typeof body.clientId === 'string' ? clients.get(body.clientId) : null;
        let resumed = false;
        if (client && client.tokenExpiresAt && client.tokenExpiresAt <= now()) client = null;
        if (client && !(client.deviceHash && deviceHash === client.deviceHash)) client = null; // resume is device-bound; leaked id alone resumes nothing
        if (!client) {
          if (clients.size >= MAX_CLIENTS) return json(req, res, 503, { error: 'server_full' });
          client = { id: uid(), res: null, state: 'idle', roomId: null, queueSince: 0,
                     blocked: new Set(), msgTimes: [], lastSeen: now(),
                     deviceHash, blockKey, blockedKeys,
                     tokenExpiresAt: now() + 12*3600*1000,
                     edgeCountry: process.env.TRUST_PROXY === '1' ? (req.headers['cf-ipcountry'] || '') : '',
                     prefs: sanitizePrefs(body.prefs || {}, process.env.TRUST_PROXY === '1' ? req.headers['cf-ipcountry'] : '') };
          clients.set(client.id, client);
        } else {
          resumed = true;
          client.lastSeen = now();
          client.edgeCountry = (process.env.TRUST_PROXY === '1' ? req.headers['cf-ipcountry'] : '') || client.edgeCountry || '';
          if (body.prefs) client.prefs = sanitizePrefs(body.prefs, client.edgeCountry);
          if (deviceHash) { client.deviceHash = deviceHash; client.blockKey = blockKey; }
          client.blockedKeys = [...new Set([...(client.blockedKeys || []), ...blockedKeys])].slice(-200);
          renameClient(client, uid()); // presented token is single-use
          client.tokenExpiresAt = now() + 12*3600*1000;
        }
        // clientId stays in POST bodies only; the SSE stream gets a
        // short-lived single-use ticket (see sseTickets above).
        return json(req, res, 200, { clientId: client.id, resumed, sseTicket: mintSseTicket(client), online: onlineCount() });
      }
      const client = clients.get(body.clientId);
      if (!client) return json(req, res, 404, { error: 'unknown_client' });
      // Invite-code guessing: failed joins burn a strict per-IP budget.
      if (body.type === 'join_invite') {
        const probe = invites.get(String(body.code || '').toUpperCase().trim());
        if (!probe && rateLimited('inviteFail', ip))
          return json(req, res, 429, { error: 'rate_limited' }, { 'Retry-After': '600' });
      }
      return json(req, res, 200, handleAction(client, body));
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      // Ticket only — the clientId bearer token is never accepted in a URL.
      // Uniform 401 for unknown/expired/reused tickets (no validity oracle).
      const client = consumeSseTicket(url.searchParams.get('ticket'));
      if (!client) return json(req, res, 401, { error: 'invalid_ticket' });
      req.socket._ajnabiSse = true;
      res.writeHead(200, { ...securityHeaders(req, API_CSP), 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      // A second stream for the same session replaces (and visibly ends) the
      // first — never silently divert a victim's messages to a new socket.
      // The displaced tab is told explicitly so it does not steal it back.
      if (client.res && client.res !== res && !client.res.writableEnded) {
        try { client.res.write('event: session_replaced\ndata: {}\n\n'); } catch {}
        client.res.end();
      }
      client.res = res;
      client.lastSeen = now();
      if (client.disconnectTimer) { clearTimeout(client.disconnectTimer); client.disconnectTimer = null; }
      send(client, 'hello', { online: onlineCount() });
      // Replay current state: events fired while this client was
      // disconnected (grace window) were lost, and the UI must resync —
      // e.g. partner skipped while you were briefly offline. Messages are
      // NOT replayed (never stored); only state the server still holds.
      {
        const room = rooms.get(client.roomId);
        if (client.state === 'queue')
          send(client, 'queued', { position: queue.indexOf(client.id) + 1, online: onlineCount(), fallbackMs: 0 });
        else if (client.state === 'invite_wait' && client.inviteCode)
          send(client, 'invite_created', { code: client.inviteCode, expiresMs: 30 * 60 * 1000 });
        else if (client.state === 'ended' && room && room.ended)
          send(client, 'chat_ended', { reason: room.endReason, byYou: room.endedBy === client.id,
            chatAgainMs: Math.max(0, CHAT_AGAIN_MS - (now() - (room.endedAt || now()))) });
        if (room && !room.ended) {
          if (room.gameProposal)
            send(client, room.gameProposal.from === client.id ? 'game_proposal_sent' : 'game_proposed',
              { game: room.gameProposal.game, expiresMs: GAME_PROPOSAL_MS });
          if (room.mediaProposal)
            send(client, room.mediaProposal.from === client.id ? 'media_request_sent' : 'media_requested',
              { expiresMs: MEDIA_PROPOSAL_MS });
          const partner = partnerOf(client);
          if (partner && room.social[partner.id] && !room.socialRevealed)
            send(client, 'social_requested', { platform: room.social[partner.id].platform });
        }
      }
      broadcastStats();
      const ping = setInterval(() => {
        if (!res.writableEnded && res.writableLength <= 1000000) res.write(': ping\n\n');
      }, 25000);
      req.on('close', () => {
        clearInterval(ping);
        req.socket._ajnabiSse = false;
        armSocketDeadline(req.socket); // held socket must still produce a request promptly
        // Only the CURRENT stream's close starts the disconnect grace. A
        // stale/duplicate stream closing must not kill a live session.
        if (client.res !== res) return;
        client.res = null;
        client.lastSeen = now();
        client.disconnectTimer = setTimeout(() => {
          if (client.res) return; // reconnected during grace
          dropClient(client);
          broadcastStats();
        }, DISCONNECT_GRACE_MS);
        broadcastStats();
      });
      return;
    }
    json(req, res, 404, { error: 'not_found' });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(req, res, 500, { error: 'server_error' });
  }
};
const server = http.createServer(handler);
server.headersTimeout = 10000;
server.requestTimeout = 30000;
// Own first-request header deadline: Node's headersTimeout did not cut a
// partial-headers slowloris in testing (held until the 30s requestTimeout).
// A connection that produces no complete request within the deadline is cut;
// keep-alive idle after a response is Node's keepAliveTimeout, and SSE
// sockets have already produced their request, so neither is affected.
const HEADER_TIMEOUT_MS = Number(process.env.AJNABI_HEADER_TIMEOUT_MS || 15000);
function armSocketDeadline(socket) {
  if (socket._ajnabiTimer) clearTimeout(socket._ajnabiTimer);
  socket._ajnabiReq = false;
  socket._ajnabiTimer = setTimeout(() => { if (!socket._ajnabiReq) socket.destroy(); }, HEADER_TIMEOUT_MS);
  if (socket._ajnabiTimer.unref) socket._ajnabiTimer.unref();
}
function armHeaderDeadline(srv) {
  srv.on('connection', socket => {
    armSocketDeadline(socket);
    socket.on('close', () => { if (socket._ajnabiTimer) clearTimeout(socket._ajnabiTimer); });
  });
}
armHeaderDeadline(server);
// Default loopback bind covers BOTH 127.0.0.1 and ::1 so http://localhost
// works however the OS/browser resolves it (two-tab local testing).
let server6 = null;
if (HOST === '127.0.0.1') {
  server6 = http.createServer(handler);
  server6.headersTimeout = 10000;
  server6.requestTimeout = 30000;
  armHeaderDeadline(server6);
  server6.on('error', () => {}); // no IPv6 on this box: IPv4 loopback still serves
}

server.listen(PORT, HOST, () => console.log(`Stranger Anywhere running at http://${HOST}:${PORT} (instant random matching)`));
if (server6) server6.listen(PORT, '::1');
