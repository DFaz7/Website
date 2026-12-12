# Let Me Know - design

A phone/iPad web app (PWA) showing SMU, TabGod and AnyPhone status on each of the user's PCs, with push alerts when
the user is needed. Served by GitHub Pages at `https://dmftrading.co.uk/letmeknow/`. The PC side is specified in
`PROTOCOL.md`.

## Requirements

- Installable on iPhone/iPad (iOS 16.4+) from Safari: Share -> Add to Home Screen. No App Store. Listed on the
  Downloads page next to the Vault app. Updates itself; nothing to reinstall.
- One card per PC (Office PC, Farm PC, ...): SMU and TabGod on one PC share its id and name from pairing, so each card
  is one machine, with its state (Needs you, Stopped answering, Running, Not paired, Checking, Idle, Offline).
  Inside, each app (SMU or TabGod badge, each in its own colour) lists its tasks that run or need the user: task
  name, time left with the finish time (or "learning the form"), a done / failed / left bar and counts, and when it
  needs the user, the reason and what to do. An app with nothing running says so ("Nothing running · 12 left").
  Cards: needs you first, then stopped answering, then running by least time left, then problems, then checking,
  then idle, then offline; ties by name. Two columns on a wide iPad.
- A PC or app that doesn't answer is normal (off, asleep, on another network): its line says "Offline · last seen
  3 min ago" in grey, with no warning colour and no old tasks; tapping the line shows why it can't be reached
  (Decision 10). A PC paired in the last 10 minutes says why openly, as during setup.
- A warning only when an app stops answering in the middle of a run: its last answer had a running task, one
  waiting for the user, or `device.active`. The card turns amber ("Stopped answering"), the app's line says "Stopped
  answering mid-run · last seen 3 min ago" with why under it, and its last known tasks stay, greyed. A cross on the
  card clears it; with more than one, "Clear all" above the cards clears them all. A cleared warning is kept on this
  device (`lmk.v1.cleared`: the app and the time of its last answer), so it stays cleared while that PC stays off,
  and the next drop, after the PC has answered again, shows again.
- Tapping a row opens its detail view: "What's wrong" (the full reason, the step and page it's stuck on, how long
  it has waited), "What to do" in plain words (the PC's own sentence, else one for the app and the kind of wait),
  progress (done / failed / left, time left, finish, per person) and the last few problems. Works with today's
  /v1/status and fills in more when a PC sends the optional `detail` (PROTOCOL.md).
- Answering from the phone: when SMU stops on a wait the phone can answer, its alert carries buttons (Skip this
  person, I'll do it, and Retry where it fits) on Android and desktop, and the task's "What to do" card shows the
  same buttons everywhere (iPhone/iPad alerts have no buttons). A tap sends the answer once (`POST /v1/answer`), and
  the card says what came of it: "Skipped", "SMU is waiting for you at the PC", or the PC's plain reason why not.
- Each PC's last answer is kept, so the list shows at once on open (as "Checking…" until the PC answers).
- Push alerts whenever an app needs the user (both AIs couldn't do a step, a question, a stuck profile, It Wasn't
  Me's own problems via SMU), and when a run finishes or stops or a PC goes quiet mid-run. Alerts turn on as a phone pairs:
  the pair tap asks for permission. While they are off the home screen shows one full-width step saying exactly what
  to do (on an iPhone/iPad Safari tab: Share, Add to Home Screen, then open it and tap Turn on alerts), with a big
  "Turn on alerts" button. Tapping an alert opens the app on that PC and task.
- PCs are named in their apps' Settings (SMU: "Which device this is"; TabGod gets the same; one name per PC, shared
  by the apps on it; on a PC that also runs It Wasn't Me, it follows the hardware-scan host list that app uses, with a
  choice when the scan matches more than one PC).
- Private: the app alone shows nothing. It is paired with each PC by a QR code (one-time code) shown in SMU/TabGod
  Settings, scanned inside the installed app (typed code as fallback); each pairing gives that device its own token.
  Many devices per PC (iPhone, iPad, ...), each removable without affecting the others; one device can pair many
  PCs. Only paired devices get alerts. Reached only over the user's own Tailscale network. Only counts, task names
  (labels the user chose) and device names leave the PC, never a person's details or passwords.
- Name "Let Me Know"; icon "alert pulse, classic" (red gradient tile #FF5F5F -> #D3141C, two soft white rings,
  white disc, red "!"); clean UI, even spacing, no big gaps. Dark by default; Settings, Look switches to light.

## Decisions

1. **Transport: `tailscale serve` on each PC, phone on Tailscale.** An HTTPS page cannot fetch `http://100.x...`
   (mixed content is blocked: MDN "Mixed content"). `tailscale serve` gives each PC a real HTTPS certificate on its
   MagicDNS name (`https://my-pc.tail1234.ts.net`), reachable only inside the tailnet (not Funnel), and proxies to a
   plain local port (Tailscale KB 1312 "serve", KB 1153 "Enabling HTTPS"). SMU: `127.0.0.1:8791` on HTTPS 443;
   TabGod: `127.0.0.1:8792` on HTTPS 8443. Rejected: the PC terminating TLS itself with `tailscale cert` (renewal
   every 90 days, more code); relaying status through the Cloudflare worker (status would leave the tailnet).
   Certificate names go into public Certificate Transparency logs (KB 1153): machine names and the tailnet's
   random name become public, no person data; keep machine names neutral.
2. **A separate phone listener, not SMU's link to It Wasn't Me** (which refuses browser requests on purpose). Only the
   endpoints in PROTOCOL.md, CORS for the site origin only.
3. **Push: Web Push straight from each PC to Apple, VAPID, one key pair per PC shared by its apps.** iOS 16.4+
   home-screen web apps get standard Web Push (RFC 8030/8291/8292); no Apple developer account; permission only
   from a user tap; every push must show a notification (WebKit blog 13878; Apple "Sending web push notifications
   in web apps and browsers"). A service worker registration holds one push subscription bound to one
   `applicationServerKey`; `subscribe()` with another key rejects with `InvalidStateError` (W3C Push API). So one
   phone paired with several PCs gets alerts only from those that sign with the same key (where the key file
   lives: PROTOCOL.md, Push; never committed or printed). The phone learns the public key at pairing, and again from
   `/v1/status` when a PC sends it (1.2); a PC with a different key shows its status, and the phone says in plain
   words that its alerts can't reach it and which PCs' alerts do.
4. **Pairing:** QR text `{"lmk":1,"app","url","pc","name","code"}`; 8-character one-use code (10 min, 5 tries);
   `POST /v1/pair` gives a per-device token (the PC stores only its hash). Camera via `getUserMedia` (works in iOS
   home-screen apps). Safari has no `BarcodeDetector`, so on iPhone/iPad the scanner needs `vendor/jsqr.js`
   (jsQR 1.4.0, Apache-2.0); without it the app shows the typed-code form.
5. **Storage:** `localStorage` key `lmk.v1`. Home-screen apps keep their own storage, separate from Safari, and are
   not subject to Safari's 7-day script-storage cap (WebKit blogs 10218, 14403); the app also asks
   `navigator.storage.persist()`. If iOS clears it (app removed, website data cleared), re-pair each PC and remove
   the old entry in the PC's Settings (PCs also drop devices unseen for 30 days with a dead subscription).
6. **Privacy:** nothing is fetched or shown until paired; a stranger's install is an empty app. Rendering uses
   `textContent` only; a Content-Security-Policy limits connections to `*.ts.net` (and localhost for testing).
7. **Self-update:** `sw.js` carries `VERSION`, caches `lmk-<VERSION>`; on open (and every 30 min) the app calls
   `registration.update()`; a waiting worker shows "A new version is ready - Update". `updateViaCache: "none"`.
8. **Refresh:** every 10 s while visible, pull to refresh, 1 s countdown from `eta_at` between refreshes.
9. **Badge:** `navigator.setAppBadge(n)` = tasks that need the user.
10. **First run and "can't reach":** an empty app shows three steps (Tailscale on the PC and the phone, the same
    Tailscale account on both with HTTPS Certificates on, then pair), a Get Tailscale button and one Setup help link
    to the shared guide (`lib/setup.mjs` holds its address). When a PC gives no answer the app asks each failed PC's
    `GET /v1/hello` and compares with the PCs that did answer, to say which of these it is: no network on the phone,
    Tailscale off on the phone, that PC (or its app) off, or the app slow to answer. Adding a PC says it at once;
    the list says it under a PC that stopped answering mid-run or was just paired, and otherwise only when the
    person taps a PC's "Offline" line.
11. **One pairing adds the rest (1.3, `lib/network.mjs`):** the phone keeps one random id (`phoneId`, 16 hex) and
    sends it with each pairing. After a pairing, on open and every 10 minutes it asks each paired app for
    `GET /v1/network` (every Let Me Know app on the PCs of the same Tailscale account) and pairs the ones it lacks with
    `POST /v1/pair {"own":true}`, which an app allows only for a device of its own Tailscale login (from Tailscale
    Serve's login header, never from what the phone says). Removing an app on the phone hides it (Settings, Hidden
    apps, Show again); an entry refused with 401 is never re-paired by itself, so a phone removed on a PC stays
    removed. When the PCs of one account move to one shared alert key, the phone subscribes again with it (on
    iPhone: "Alerts need turning on again", Turn on). PROTOCOL.md, The owner's apps, has the wire format.

12. **Every alert has its own page, kept on the phone.** A tap used to open the task on its PC, which showed
    nothing once the run had ended (it drops out of `/v1/status`) or the PC was off. The service worker now keeps each
    alert in IndexedDB (`lmk-alerts`, newest 200) before showing it, and a tap opens `./?alert=<id>`: the alert in full,
    what to do, the task's live page when the PC still shows it, the sender's own `url`, and Recent alerts (the bell on
    the list). Rejected: the PC keeping the history (the phone would need the PC up to read an alert about it being
    down); localStorage (a service worker can't reach it).

## One-time setup

1. Tailscale admin console -> DNS: MagicDNS on, **HTTPS Certificates: Enable** (only the owner of the Tailscale
   network can).
2. Each PC: Tailscale signed in. The apps run `tailscale serve --bg` themselves.
3. iPhone and iPad: Tailscale app, signed in with the same account, VPN on (On Demand is fine). iOS runs one VPN at
   a time.
4. iPhone/iPad: Safari -> `https://dmftrading.co.uk/letmeknow/` -> Share -> Add to Home Screen; open it from the
   Home Screen; pair each PC (the pair tap turns alerts on). Android: Chrome menu -> Add to Home screen.
5. Each PC makes its own alert key (PROTOCOL.md, Push). A phone gets alerts from the PCs that share one key; a PC
   with another key still shows its status, and the phone says its alerts can't reach it.
6. Vendor jsQR once (`letmeknow/vendor/jsqr.js` from npm `jsqr@1.4.0`, the `dist/jsQR.js` file) for the camera
   scanner on iPhone/iPad.

## Sources

- MDN, Mixed content: https://developer.mozilla.org/en-US/docs/Web/Security/Mixed_content
- Tailscale serve: https://tailscale.com/kb/1312/serve ; HTTPS: https://tailscale.com/kb/1153/enabling-https
- WebKit, Web Push for Web Apps on iOS and iPadOS: https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
- Apple, Sending web push notifications: https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers
- W3C Push API, subscribe(): https://www.w3.org/TR/push-api/#subscribe-method
- RFC 8030, RFC 8291, RFC 8292
- WebKit storage: https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/ ,
  https://webkit.org/blog/14403/updates-to-storage-policy/
