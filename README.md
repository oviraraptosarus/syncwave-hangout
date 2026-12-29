# SyncWave — Zero-Interruption Music Hangout

Listen to YouTube and Spotify together in sync while on Google Meet—without screen-sharing conflicts and without Meet's microphone ducking ruining your music.

## Features
- **Zero Screen-Share Conflict:** Uses peer-to-peer WebRTC DataChannels + synced YouTube IFrame playback so your Google Meet screen share is never interrupted.
- **Spotify Link Auto-Bridge:** Paste any Spotify track, album, or playlist URL—SyncWave automatically resolves the tracks and plays them in sync for both listeners.
- **Live Audio Bridge (48kHz Stereo):** Stream directly from a Virtual Audio Cable / Stereo Mix input (no screen share) with up to **200% Gain Boost** and a live visualizer.
- **P2P Hangout Chat & Reactions:** Real-time chat, emoji reactions, and live round-trip latency readout.
- **Built-in Meet Audio Fix Guide:** Step-by-step fix for Windows 80% call ducking (`mmsys.cpl`) and Bluetooth Hands-Free (HFP) muffling.

## Local Development
```bash
npm install
npm run dev
```

## Deploy to Vercel
```bash
vercel --prod
```
