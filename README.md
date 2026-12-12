# cool-CCTV

Turn a spare phone or laptop into a live CCTV camera using only a browser link. Watch it from another device anywhere. No app, no account.

## How to use

1. On the device you want to use as the camera, open the site and tap **Start camera**. Allow camera and microphone.
2. A **room code** and an **invite link** appear. Tap **Copy** or **Share** and send the link to the device you'll watch from.
3. Open the invite link on the other device. The live video shows up. Sound starts muted; tap **Unmute** to hear it.

Keep the camera device **plugged in, with the page open and on screen**. Phones stop the camera when the screen locks or you switch apps. The page keeps the screen awake while it's running.

- Only **one watcher** at a time. Anyone else who opens the link sees "Someone else is already watching" and gets in when the first watcher leaves.
- The invite link keeps working if the camera reloads or loses its connection briefly. **Stop** ends the room, and the old link stops working.
- The password is the part of the link after `#k=`. Anyone with the full link can watch, so share it carefully.

## Run locally

```bash
npm install
npm start        # http://localhost:3000
npm test
```

Browsers allow camera access on `localhost`. Any other address needs **https**, which Render provides.

## Deploy to Render (free)

1. Push this repo to GitHub.
2. In the Render dashboard: **New → Blueprint**, pick this repo, then **Apply**. Render reads `render.yaml` and creates a free web service called `cool-cctv`.
3. Open the `https://cool-cctv-xxxx.onrender.com` URL on your camera device.

Free plan notes:

- A free service sleeps after about 15 minutes with no traffic, and the first visit after that takes up to a minute. While a camera is running, its page keeps the service awake.
- Free hours (about 750 a month) are shared across all free services in your workspace. One camera running 24/7 uses about 744. If you run out, suspend or delete other free services.

### Optional: relay (TURN) for strict networks

Video goes straight between the two devices. Some mobile carriers and office networks block that, and the watcher keeps showing "Couldn't connect directly". To fix it, get a TURN relay (for example from Metered or Twilio) and set these environment variables on the Render service:

| Variable | Example |
|---|---|
| `TURN_URL` | `turn:global.relay.metered.ca:80` |
| `TURN_USERNAME` | `…` |
| `TURN_CREDENTIAL` | `…` |

No code change is needed. The server sends the relay details only to the camera and to a watcher who has the right password, never to the public. Anyone with the invite link can still read them, so prefer a relay with per-user limits or short-lived credentials.

## Limitations

No recording, no motion alerts, no two-way talk, one watcher per room. Rooms are kept in memory; if the server restarts, the camera re-creates its room automatically with the same link.
