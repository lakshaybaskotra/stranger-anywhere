# Stranger Anywhere — scale audit & plan (2026-12-18)

Plain numbers first: **launch on Free, $5 Paid covers far more than launch
needs, and the first real wall is one Durable Object's single thread at
roughly 5–10k sustained concurrent — not money.** Sharding is planned
below with exact triggers; it is deliberately not built yet.

## What was fixed in this audit (code, already in)

1. **Per-message storage write (the killer).** Every chat message used to
   `storage.put` the *entire* state blob. That alone capped Free at
   ~100k actions/day and made each message O(all users). Now messages and
   typing are ephemeral (relayed, never persisted — same privacy rule),
   and structural changes coalesce into one flush per 10 s.
2. **2 MiB value cap.** The whole-state blob would have exceeded the DO
   storage single-value limit around ~2–3k clients and every save would
   throw. State is now chunked (`state:meta` + `state:0..n`, 400 KB each).
3. **Stats broadcast O(everyone).** Online-count/position updates went to
   every socket every 500 ms. Now only queue/idle clients (the only ones
   who render it), at most every 2 s.
4. **Alarm rescans + redundant `setAlarm`** on every action. Messages no
   longer trigger them; alarm writes are deduped.
5. **Match scan** capped at oldest 120 queued (was 200, O(n²) per join),
   early-exit on a perfect score. Oldest-first = queue fairness.
6. **Per-IP action budget** would have made a whole campus/NAT share
   600 actions/min. Actions are now limited per session; joins stay
   per-IP (300/min) plus max 25 concurrent sessions/IP (env-tunable).
7. **Graceful busy:** at capacity, join returns `server_full` with a
   retry hint and the page shows an honest "very busy, still trying"
   note with 30–60 s backoff instead of a silent reconnect loop.
   `MAX_CLIENTS` is an env var (default 10,000).

## Load test (local only — this VM, not Cloudflare's edge)

`node loadtest.mjs [clients] [msgs]` boots `wrangler dev` and drives real
WebSocket clients: join → queue → match → message.

- **200 clients:** all joined, all matched, match latency p50 604 ms /
  p95 612 ms (includes connect+join of the whole cohort), 1,000/1,000
  messages delivered, **832 acked messages/sec**.
- **1,000 clients:** local VM saturates on connect/join acks (only ~300
  joins completed inside timeouts); the matched subset chatted cleanly.
  This is the test machine (shared 1.5 CPU) plus miniflare, **not** a
  production capacity claim. Re-run against a deployed staging Worker
  before quoting concurrent numbers publicly.

## The maths (assumptions stated)

Per chat (2 users, ~20 messages + typing + join/queue/skip ≈ 50 incoming
WS messages): DO billed requests ≈ 50/20 + 2 connects ≈ **4.5**;
Worker requests ≈ **4** (page + WS upgrade per user; static assets and
flags are unmetered). Duration: one always-awake DO = 0.125 GB × 86,400 s
= **10,800 GB-s/day** (hibernation makes idle time free; sustained
traffic keeps it awake). Storage rows written after the fix: ≤8,640
flushes/day × chunks (1 chunk ≈ 1–2k clients of metadata).

| Tier | What breaks / limits | Capacity (est.) | Cost/mo |
|---|---|---|---|
| **Launch (Free)** | DO 100k billed req/day; Worker 100k req/day; duration 13k GB-s/day (one DO always-on fits); rows written 100k/day | **~20–30k chats/day**, ~500–1k concurrent at peak. Over limit = operations fail till 00:00 UTC, **no bill** | $0 |
| **Growing ($5 Paid)** | Included: 10M Worker req, 1M DO req, 400k GB-s (≈ one DO always-on for a month), 50M rows written. Overage is cheap: DO req $0.15/M, Worker req $0.30/M | 30k chats/day ≈ $5 flat. Even **300k chats/day** ≈ $5 + ~$7 overage | **$5–15** |
| **1k concurrent** | Nothing structural. Watch DO CPU in dashboard; raise `MAX_CLIENTS` if needed | ~50–100k chats/day | $5–20 |
| **10k concurrent** | **Single DO thread**: ~10k users × 1 msg/15 s + typing ≈ 1.3k actions/s into one object; queue scans and stats get heavy. `MAX_CLIENTS=10000` cap hits | Shard trigger (below) | $20–50 |
| **20k concurrent (viral)** | DO WebSocket ceiling ~32,768/object; single-thread CPU; join storm rate limits. Money is *not* the problem | 4–8 shards (below); ~500k chats/day ≈ $55–80/mo all-in | **$55–80** |

TwoStrangers claimed 20k concurrent: on this architecture that needs
sharding + Paid, and then costs roughly **₹5–7k/month**, not a fortune.
What breaks first at that number is CPU in one object and the client
cap — both planned, neither is a rewrite.

## Sharding plan (build when triggered, not before)

Trigger: sustained >3k concurrent, or DO CPU/latency alerts, or queue
match p95 > 2 s in production metrics.

- Shard the Matchmaker by **language group** (e.g. en / hi-hinglish-ur /
  es-pt / ar-tr / id-ms / rest-any): Worker routes `/api/ws` to
  `idFromName('shard:' + group)` from a `?lang=` hint, defaulting to a
  shared `any` shard. Cross-language "Any" users go to `any`, which is
  also the overflow valve. Bridges (Hindi↔Urdu etc.) stay inside groups.
- Known trade-off: a user in a small shard waits longer for a preference
  match; the 15 s anyone-fallback only sees their shard. Mitigate by
  merging small groups and keeping `any` large.
- Invites/chat-again/block pairs are shard-local by construction (both
  parties arrive through the same shard key for invites: put the shard
  in the invite code prefix).
- Duration cost note: every always-awake shard adds ~324k GB-s/month
  (~$4/mo overage each beyond included). 8 shards ≈ $27/mo duration.
  Don't shard early — idle shards that hibernate are free, busy ones
  are not.

## Cost guardrails

- **Free tier cannot bill.** Over limit = errors until midnight UTC.
  The busy notice covers the user-facing side.
- On Paid, set **spending limits** (Billing → Spend limits, separate
  Workers and Durable Objects limits exist since Nov 2026) at e.g.
  $20/mo each before marketing pushes. Alerts at 50/80/100%.
- Abuse at scale: per-session message rate (30/5 s), per-session action
  rate (600/min), join 300/min/IP, 25 sessions/IP, 10k-char cap,
  invite-guess limit. A flood costs the attacker connections, not us
  storage writes (messages never persist).

## Node version (brief)

Single Node process + SSE: fine to ~1–2k concurrent on a small VPS,
then event-loop/broadcast O(N) and one-machine memory are the wall;
no hibernation equivalent, so idle connections cost RAM/fds. It stays
the local/dev and Android-protocol version. Cloudflare is the scale path.

## Before quoting numbers publicly

Deploy to a staging `workers.dev` URL, re-run `loadtest.mjs` against it
(point it at the staging host), and read real DO CPU/duration from the
dashboard. Local numbers above find code bottlenecks; they are not
production capacity.

## Update 2026-12-18 — shard flag + stats decision

- **Sharding readiness is in, feature-flagged OFF.** Worker routing checks
  `SHARDING` env: unset/`off` (production default) = one global DO
  (`global-apac`), byte-for-byte the launched behaviour. `SHARDING=on`
  allows WS joins with `?shard=en|hi|es-pt|ar-tr|id-ms|any` to land on
  `shard:<group>` DOs. Stats/admin always read the global DO (so with
  sharding on, stats are partial — known trade-off). The client does not
  send a shard hint yet; enabling is an owner decision at the ~3k
  concurrent trigger above, together with client hint + invite-prefix
  work. Do not enable early: busy shards cost duration, and small shards
  mean longer preference waits.
- **Stats endpoint: kept public, tightened.** `/api/stats` returns only
  aggregate counts (online / inQueue / rooms), no ids, and the landing
  page needs it for the honest online counter. Rate limit tightened
  600 → 120/min/IP. Decision: public aggregate is a product feature
  (real counter, no fake numbers); abuse cost is bounded by the limit.
