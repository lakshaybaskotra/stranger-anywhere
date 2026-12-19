# Stranger Anywhere

Anonymous 1-on-1 chat with a stranger, anywhere in the world. No sign-up, chats auto-delete, real people only.

**Live:** https://stranger-anywhere.anywhere-chat.workers.dev

Anonymous 1-on-1 text chat with one real person, somewhere in the world. No sign-up, no AI companion, no crypto token. 18+ only.

## How it works

- One-tap Start, instant random match — language, vibe, interests and region preferences are free and only break ties, never delay a match. Don't like them? Skip straight to the next stranger
- Both sides see each other's country name and flag
- Shared icebreaker, mini-games only when both agree
- Photo/video sharing only with the other person's consent, one item at a time; metadata and original filenames are stripped
- **Chats auto-delete the moment they end** — messages are relayed, never stored on the server, and wiped from the screen/device at chat end by default
- Skip or Block anytime; anyone can match with anyone
- 14 interface languages, including Hindi and Hinglish

## Architecture

- `cloudflare/` — production: one Cloudflare Worker (static assets + API) and one Matchmaker Durable Object, WebSocket hibernation, Turnstile anti-bot check before joining
- `public/` + `server.js` — canonical client and Node reference server
- `android-native/` — native Android app source (Java, no WebView)

Note: matching and relay currently run through Cloudflare. A peer-to-peer mode is planned but not live, so this is not described as decentralised.

Binary assets (flag images, icons, APK, screenshots) are not in this snapshot; flag images are from the MIT-licensed flag-icons set (licence file included under `public/flags/`).

## Development

Every update to this project is committed to this repository after tests and deployment. See `CONTRIBUTING.md`.

## Licence

No licence is granted yet. All rights reserved by the owner, except third-party components under their own licences (see included licence files).
