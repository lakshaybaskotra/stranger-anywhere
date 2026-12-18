# Stranger Anywhere — Cloudflare deploy (free tier)

Deployable Worker version of the product in `../` (Node http+SSE). Same UI,
languages, local-only history, corner-ad slot (off), games-consent, free
speech, 18+ gate. Transport changed to one WebSocket per user into a single
global **Matchmaker Durable Object** (Hibernation API), because SSE would keep
the object awake and billing duration; WebSocket messages bill 20:1 and idle
connections hibernate free.

- `src/worker.js` — Worker (static page/flags + CSP nonce + `/api/*` routing,
  real edge country via `request.cf.country`) and the Matchmaker DO.
- `src/content.js` — icebreakers/games/regions extracted verbatim from `../server.js`.
- `public/` — page (built by `scripts/build-client.mjs` from `../public/index.html`,
  transport block only) + flag WebPs. Re-run the build script after UI edits.
- `test.mjs` — boots `wrangler dev` locally, two real WS clients, 23 checks.
  `npm test`. No account needed. Nothing here deploys anything by itself.

Privacy: message text is relayed live and never stored (not in DO storage,
not in logs). DO storage holds only session/room metadata so state survives
hibernation. History stays in each user's browser, as before.

## Owner steps (Lakshay, in the Cloudflare dashboard)

1. Create the free account at dash.cloudflare.com (email + password, verify
   email). No card needed for Workers Free. Skip domain onboarding — not
   required; the site will live at `stranger-anywhere.<your-subdomain>.workers.dev`.
2. First time only: Workers & Pages → it may ask you to pick your
   `workers.dev` subdomain. Pick something clean; it becomes part of the URL.
3. Create an API token for deployment: My Profile (top right) → API Tokens →
   Create Token → **"Edit Cloudflare Workers"** template → Account Resources:
   include your account → Continue → Create. That template grants Workers
   Scripts edit + account read, which is all `wrangler deploy` needs
   (Durable Objects and static assets ride along with the Worker script).
   Do NOT create a Global API Key.
4. Hand the token over only through Muse's secure credential flow (never
   paste it in chat). With it, deployment is:
   `cd cloudflare && CLOUDFLARE_API_TOKEN=… npx wrangler deploy`
   (plus `CLOUDFLARE_ACCOUNT_ID` from the dashboard sidebar if asked).
   The token can be revoked in the same API Tokens page any time after.
5. Optional later: buy the domain (owner pays, ~₹800–1,000/yr for .com),
   add it as a zone, then Workers → stranger-anywhere → Settings → Domains &
   Routes → Add custom domain. TLS is automatic and free.

Scale audit, load-test numbers, tier costs and the sharding plan: [SCALE.md](SCALE.md).

## Free-tier limits (checked 2026-12-18, verify before launch)

- Workers Free: 100,000 requests/day. Static assets are free/unmetered.
- Durable Objects (SQLite-backed only on Free): 100,000 requests/day
  (incoming WebSocket messages count 20:1, outgoing free; alarms count),
  13,000 GB-seconds/day duration (hibernating sockets don't accrue),
  storage rows written 100,000/day, 5 GB stored.
- Rough translation: thousands of text chats/day fit comfortably; a viral
  day (millions of messages) exceeds it and operations start failing until
  midnight UTC — Workers Paid (~US$5/mo) is the step up. No surprise bill on
  Free: it stops, it doesn't charge.

## Known gaps before public launch

- Android app speaks the old SSE protocol; it needs the WebSocket transport
  port (or keep it pointed at a Node server) before it can use this backend.
- Moderation/legal: report counts exist, but there is no human report queue,
  grievance contact, or CSAM reporting path yet. Do not market publicly
  until those exist (same caveat as the Node version).
- Rename to "Stranger Anywhere" (2026-12-18): worker name updated; page
  copy comes from `../public/index.html` — re-run `scripts/build-client.mjs`
  after the rename lands there.
- Ads: slot is off (`AD_CONFIG.provider='none'`). Turning AdSense on also
  requires the CSP additions documented in `../server.js`.

## 2026-12-18: one-tap start, Turnstile, photo/video consent
- No 18+ checkbox: tapping Start is the affirmation (line under button, 14
  languages); server still requires ageConfirmed+rulesAccepted.
- Turnstile managed widget "Stranger Anywhere join" (sitekey in page),
  secret is Worker secret TURNSTILE_SECRET, verified server-side before a
  session exists. Local dev without the secret skips verification.
- Media = photo (jpg/png/webp/gif, EXIF stripped via canvas re-encode,
  GIF included) and video (mp4/webm/mov, MP4/MOV udta/meta location boxes
  and WebM Info/Tags stripped client-side) ONLY, max 10 MB, chunked relay,
  consent per send (request shows type+size and a generic filename only —
  original filename never sent; decline/timeout = normal chat, 60s
  cooldown, max 5 requests/chat). Server enforces declared size, extension
  and magic bytes; never stores media (canary-tested).
  Android media pending (app still needs WebSocket port).
