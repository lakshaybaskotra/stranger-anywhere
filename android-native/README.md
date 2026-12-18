# Stranger Anywhere — native Android

Renamed **Stranger Anywhere** 2026-12-18 (formerly Meet a Stranger Anywhere); package name unchanged so it still replaces earlier builds.

A real native client. The whole interface lives on the phone; only matching
and chat traffic go to the server. The earlier WebView build is still in
`../android/`, untouched.

- APK: `stranger-anywhere-native-debug.apk` — signed debug build, minSdk 26
  (Android 8+), targetSdk 35, same package as the WebView one, so installing
  this replaces it.
- **About the size, honestly:** v0.3 is ~604 KB (was 116 KB). The growth is
  all real assets, no padding: 194 bundled flag images (~332 KB, flag-icons
  MIT, same set as the web product — flags now render offline and identically
  on every phone), a subset Noto Serif SemiBold display font (~37 KB in-APK,
  OFL, licence in assets/fonts/), launcher icons at every density plus
  adaptive + round icons (~88 KB), three original synthesized sounds
  (~12 KB), onboarding/empty-state vector illustrations, and the app's own
  code + 14-language strings. Still no AndroidX/Compose/media engines —
  big chat apps carry calling stacks and sticker packs; text chat doesn't
  need them, and padding the APK would be theatre.
- **v0.3 additions:** splash screen, 3-page welcome onboarding (Two Dots Hello logo,
  identity, replayable in Settings), flag images in chat header, system
  line, passport stamps and history, animated typing dots, bubble/screen/
  game-card transitions, sounds + haptics (both toggleable), background
  notifications for match/message arrival (permission flow in onboarding +
  Settings; notification never contains message content), settings toggles
  for notifications/sounds/vibration.

## Stack, and why

Java with native Views, built directly with `aapt2`, `javac`, `d8`,
`zipalign` and `apksigner`. This VM has JDK 17 and Android SDK 35, but no
Kotlin compiler, no Gradle and no route to Maven, so a Compose project here
would have been source code nobody could build. This one builds, here, with
`./build-apk.sh`.

The app speaks the server's real protocol: `POST /api/join`,
`GET /api/events?ticket=` (SSE with the single-use ticket), `POST /api/action`.
It sends no `Origin` header because it isn't a browser, and the server's CSRF
check only applies to requests that carry one — so **no server change was
needed and none was made.**

## What's in it

- **First launch:** server address only while the backend is undeployed
  (`DEFAULT_SERVER` in `MainActivity.java` hides it for good once deployed),
  then the 18+ gate with the site's own rules text.
- **Home:** one Start, preferences tucked behind one row (chat language
  including Hinglish, vibe, up to 3 interests, your country, region), the real
  online count from `/api/stats` or nothing at all. No invented activity.
- **Searching:** honest queue position, an honest "nobody else is waiting"
  when that's true, cancel.
- **Chat:** grouped bubbles with tails only on the first of a group, date
  separators, timestamps, typing indicator, multiline composer that the
  keyboard doesn't cover, country header with flag, country, language and
  their local time ("Country not shared" when withheld), shared icebreaker,
  Skip, Report, Block, Social Swap, links opening in the real browser.
- **Send states that are true.** Clock while sending, one tick when the server
  accepts, red and tappable when it doesn't. There is no delivered or read
  tick anywhere in this app, because the server never confirms either.
- **Games only by consent:** propose, Play / No thanks, waiting, decline and
  timeout handled, Would You Rather, Rock Paper Scissors and Secret Number all
  native, next round asks again.
- **Invite links:** create, share, copy, join by code or by tapping a link.
- **History:** chats auto-delete from the phone when they end. Keeping them is
  explicit opt-in ("Keep chats on this device" in Settings, **default off**;
  turning it off wipes stored history, legacy saves are purged). When kept:
  chat list with flags and previews, full transcript in real bubbles, passport
  stamps, export `.txt` through the system file picker (no storage
  permission), delete one or all. Private storage, `allowBackup` off.
- **Reconnection:** fast first retries to beat the server's 4-second grace,
  then backoff, a visible offline bar, and an honest "this chat ended" if the
  session really was dropped. Failed messages stay in place.
- Dark mode, font scaling, 48dp+ touch targets, content descriptions, RTL for
  Arabic and Urdu.
- **14 languages**, extracted from `public/index.html` into
  `assets/strings.json`, not retranslated. Strings that exist only in the app
  (offline, retry, server setup) are in English, Hindi and Hinglish; the rest
  fall back to English for those few lines.

## Try it on a phone

```bash
# On a computer on the same Wi-Fi (plain `node server.js` binds loopback only):
cd ~/workspace/ajnabi-chat
HOST=0.0.0.0 node server.js
```

Install the APK (allow installs from that source), enter the computer's
address like `192.168.1.5:3000`, confirm 18+, start. You need a second person
or a second device/browser tab on the same server, because there is no demo
chat and there never will be.

## Tests

```bash
cd android-native && tests/run-tests.sh      # pure logic + two-client integration
```

The integration test starts the real server and drives two clients exactly as
this app does, through matching, verbatim messages, typing, game consent and
rejection without it, skip, chat again, block, invites and reconnect.

## Not verified, and what's missing

- **Never run on a device or emulator.** This VM has no `/dev/kvm`. The APK
  builds, signs and verifies, the protocol is integration-tested, and the
  logic is unit-tested, but the first real look at the layout is on a phone.
  No screenshots here, because making them up would be worse than none.
- Notifications fire while the app process is alive in the background; there
  is still no foreground service, so if Android kills the process the stream
  dies and the server's 4-second grace ends the chat. A foreground service
  (with its permanent notification) is the next step if this goes further.
- No voice notes, images or calls. The product is anonymous text chat, and the
  server has no media pipeline — adding one is a moderation decision first.
- Play Store: nothing submitted, nothing bought. The moderation reality in
  `../android/README.md` still stands, and a deployed backend comes before
  any store talk.
