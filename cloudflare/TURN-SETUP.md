# TURN relay setup (owner, one-time) — fixes calls on strict mobile NATs

Why: some mobile networks (CGNAT / symmetric NAT) block direct
peer-to-peer audio/video. STUN cannot fix that; a TURN relay forwards the
media. Without TURN those calls fail with an honest message in chat.

Cloudflare Realtime TURN: first 1,000 GB/month free, then $0.05/GB.
A voice call uses ~30 MB/hour relayed, video ~300-600 MB/hour, so the free
tier covers roughly 1,600+ video hours/month. Watch usage in the dashboard;
there is no hard stop at the free tier, so check before it can bill.

Steps (owner only, in your Cloudflare account):
1. Dashboard -> Realtime -> TURN -> create a TURN key
   (or CLI: npx cf realtime turn keys create --name stranger-anywhere).
   It returns a key ID (uid) and secret. Treat the secret like a password.
2. Add both as Worker secrets (never in code/chat):
   - TURN_KEY_ID = the uid
   - TURN_KEY_API_TOKEN = the secret
   Via dashboard: Workers -> stranger-anywhere -> Settings -> Variables and
   Secrets -> Add secret. (Deploy via connector keeps existing secrets:
   keep_bindings secret_text is already set.)
3. Done — no redeploy needed for the code: /api/ice starts minting
   short-lived (10 min) relay credentials automatically, and calls use
   relay only when direct connection cannot pass.

Verify: open https://stranger-anywhere.anywhere-chat.workers.dev/api/ice
— "relay": true means TURN is live. Until then it honestly says false.
