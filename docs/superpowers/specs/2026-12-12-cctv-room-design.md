# cool-CCTV — Design

Date: 2026-12-12 · Status: draft, awaiting approval

## Intent

Turn any spare phone or laptop into a CCTV camera using only a browser link, so the
owner can watch it live from another device while away. No app installs, no accounts.

## User story

1. On the camera device, open the site and tap **Start camera** → a room is created.
2. The page shows a **room code** and an **invite link** containing a random password.
3. The owner opens the invite link on another device and sees the live camera.
4. Works as long as the camera device stays on that page.

## Goals

- Live video + audio from camera device to one watcher.
- Exactly **one watcher per room**; a second watcher is turned away while one is connected.
- Invite link is unguessable (random password) and keeps working if the server restarts.
- Free hosting on Render.

## Non-goals (v1)

- Recording / playback, motion alerts, two-way talk, multiple watchers, user accounts.

## Anti-goals

- Hidden/covert recording — the browser's camera indicator stays visible; we don't try to hide it.
- Video passing through our server (it must go device-to-device).

## Constraints

- Browsers only allow camera access over **https** (Render provides this).
- Phones stop the camera if the screen locks or the tab is backgrounded. We keep the screen
  awake (Wake Lock API) and tell the user to keep the device plugged in with the page open.
- Render free tier: ~750 instance-hours/month per workspace, shared with the user's other
  free app; service sleeps after ~15 min without traffic. The camera page keeps a WebSocket
  open with a heartbeat so the service stays awake while a camera is live.
- Some networks (strict mobile carriers/corporate NAT) block direct peer connections and
  need a TURN relay. v1 uses public STUN only; TURN is optional via env vars.

## Approaches considered

- **A. Single Node app on Render (chosen).** Serves the pages and does WebRTC signaling over
  WebSocket. One place to enforce one-watcher and password; no third-party dependency.
  Trade-off: free instance can sleep/restart — handled by heartbeat + camera auto-resume.
- **B. Static site + public PeerJS cloud signaling.** Static site never sleeps, but relies on a
  public service we don't control and makes the one-watcher/password rules hard to enforce.
- (Firebase/Supabase realtime as signaling was dropped: extra account and setup for no gain.)

## Design

**Stack:** Node 20, `ws` for WebSocket, plain Node `http` serving static files from
`public/`. Vanilla HTML/CSS/JS on the client — no build step. Tests with `node:test`.

**Pages**

- `/` — home. "Start camera" button. After start: live preview, room code, invite link with
  Copy / Share buttons, status ("Waiting for watcher" / "Watcher connected"), switch-camera
  button, stop button.
- `/w/<CODE>#k=<PASSWORD>` — watcher. Password lives in the URL fragment so it never appears
  in server/access logs; the client sends it over the WebSocket. Shows video, status,
  Unmute (audio starts muted), Fullscreen. Auto-retries if the camera is offline.

**Rooms (in server memory)**

- Code: 6 chars from an unambiguous alphabet (no 0/O/1/I). Password: 128-bit random, base64url.
- Server stores `{ code, passwordHash, cameraSocket, watcherSocket }`. Password checked with a
  constant-time compare. 10 wrong passwords from one IP on a room → that IP is blocked for that
  room for 15 minutes.
- **Resume:** the camera page keeps code + password in `localStorage`. If its WebSocket drops
  (network blip, Render restart), it reconnects and re-registers the same code + password, so
  the invite link stays valid. "Stop" clears them and ends the room.
- Room is deleted 60 s after the camera disconnects without resuming.

**Signaling (WebSocket JSON messages)**

`create` / `resume` (camera) → `created`; `join` (watcher, with code + password) →
`joined` | `error: bad-password | room-busy | no-camera`; then `offer` / `answer` / `ice`
relayed between the pair; `peer-left` when the other side leaves. Heartbeat ping every 25 s.

**WebRTC:** camera creates the offer when a watcher joins. ICE servers come from `/config`:
Google public STUN by default, plus TURN if `TURN_URL`/`TURN_USERNAME`/`TURN_CREDENTIAL` are set.
Camera uses the back camera by default (`facingMode: environment`).

**Deploy:** `render.yaml` blueprint (free web service, `npm start`, health check `/healthz`).
README with steps: push to GitHub → Render "New Blueprint" → pick repo. Existing Render app is
left alone unless free hours run out.

**Testing:** unit tests for room logic (create, join, wrong password, room busy, resume,
cleanup, lockout). Manual end-to-end check: two browser tabs locally, then phone + laptop on
the deployed URL.

## Left to the builder

File layout, UI styling, exact retry timings, message field names.
