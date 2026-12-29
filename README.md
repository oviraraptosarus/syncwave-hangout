# SyncWave

**Listen to YouTube and Spotify together in sync while on Google Meet—without screen-sharing conflicts or microphone volume ducking.**

- **Live App:** https://syncwave-tawny-six.vercel.app
- **Chrome / Edge Extension (.zip):** https://syncwave-tawny-six.vercel.app/syncwave-extension.zip

---

## Why SyncWave?

When you try to listen to music together during a Google Meet call:
1. Turning on your mic in Meet triggers **Bluetooth Hands-Free (HFP)** mode and **Windows 80% call ducking**, crushing background music quality.
2. Sharing a tab in Meet interrupts or competes with your existing screen share.

SyncWave solves both with two zero-conflict modes running in a peer-to-peer WebRTC room.

---

## Features

- **YouTube & Spotify Sync (Zero Screen Share):** Search YouTube or paste any YouTube/Spotify track, album, or playlist link. Both listeners play the track natively in sync with shared queue controls.
- **Live Tab Audio & Video Bridge (Chrome Extension):** Stream your own logged-in YouTube, YouTube Music, or Spotify Web Player tab directly to your friend (adaptive 160kbps stereo Opus + optional 720p video) without opening a screen-share picker or touching your Google Meet screen share.
- **Reload-Safe Rooms:** Room state and URL (`/?room=XXXXXX`) persist across page reloads.
- **Mobile-First & Installable PWA:** Dedicated bottom navigation (`Stage`, `Queue`, `Chat`) on mobile viewports, installable via **Add to Home Screen** on iOS and Android.
- **Hangout Chat & Reactions:** Real-time peer-to-peer chat and quick emoji reactions.
- **Built-In Meet Audio Fix Guide:** Step-by-step instructions inside the app to disable Windows call ducking (`mmsys.cpl`) and Bluetooth HFP mic switching.

---

## Quick Start (Using the App)

1. Open **https://syncwave-tawny-six.vercel.app**.
2. Enter your display name and click **Create Listening Room**.
3. Click **Invite Friend** to copy the room link (`/?room=XXXXXX`) and send it to your friend.
4. Choose how you want to listen:
   - **YouTube & Spotify Sync:** Search a song or paste any YouTube/Spotify URL.
   - **Live Stream Stage (via Extension):**
     1. Download and unzip [syncwave-extension.zip](https://syncwave-tawny-six.vercel.app/syncwave-extension.zip).
     2. Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and select the unzipped folder.
     3. Open your logged-in YouTube / Spotify tab, click the **SyncWave Audio Bridge** icon, and click **Stream This Tab to SyncWave**.

---

## Fixing Google Meet Audio Ducking (Windows)

If Google Meet still lowers your music when you unmute:
1. **Bluetooth Mic Fix:** In Google Meet **Settings → Audio → Microphone**, select your **Laptop / Built-in Mic** instead of your Bluetooth headset mic (keep Bluetooth headphones as Speaker only).
2. **Windows Call Ducking:** Press `Win + R` → run `mmsys.cpl` → **Communications** tab → select **Do nothing** → **Apply**.

---

## Self-Hosting / Local Development

```bash
npm install
npm run dev
```

Deploy to Vercel:

```bash
npm run build
vercel --prod
```

---

## License

[MIT](./LICENSE)
