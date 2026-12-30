import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Disc3,
  Headphones,
  Link2,
  ListMusic,
  LogOut,
  MessageSquare,
  Music2,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  SkipForward,
  Sparkles,
  Trash2,
  Users,
  Volume2,
  Wrench,
} from 'lucide-react';
import { AudioFixModal } from './components/AudioFixModal';
import { LiveAudioBridge } from './components/LiveAudioBridge';
import { RemoteStreamPlayer } from './components/RemoteStreamPlayer';
import { YouTubeSyncPlayer } from './components/YouTubeSyncPlayer';
import { useSyncPeer } from './hooks/useSyncPeer';
import type { ChatMessage, PlaybackState, SyncMessage, Track } from './types';

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

const INITIAL_PLAYBACK: PlaybackState = {
  currentTrack: null,
  isPlaying: false,
  currentTime: 0,
  updatedAt: Date.now(),
};

interface SavedSession {
  roomCode: string;
  playback?: PlaybackState;
  queue?: Track[];
  mode?: 'sync' | 'bridge';
}

function loadInitialRoom(): SavedSession | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get('room')?.trim().toUpperCase();
    const raw = sessionStorage.getItem('syncwave_session');
    const saved = raw ? (JSON.parse(raw) as SavedSession) : null;

    if (urlRoom) {
      if (saved && saved.roomCode === urlRoom) return saved;
      return { roomCode: urlRoom };
    }
    if (saved?.roomCode) {
      window.history.replaceState(null, '', `/?room=${saved.roomCode}`);
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function App() {
  const initialSession = useRef<SavedSession | null>(loadInitialRoom()).current;

  const [displayName, setDisplayName] = useState(() => localStorage.getItem('syncwave_name') || '');
  const [roomCode, setRoomCode] = useState<string | null>(() => initialSession?.roomCode ?? null);
  const [joinInput, setJoinInput] = useState('');

  const [mode, setMode] = useState<'sync' | 'bridge'>(() => initialSession?.mode ?? 'sync');
  const [mobileTab, setMobileTab] = useState<'stage' | 'queue' | 'chat'>('stage');
  const [playback, setPlayback] = useState<PlaybackState>(() => initialSession?.playback ?? INITIAL_PLAYBACK);
  const [queue, setQueue] = useState<Track[]>(() => initialSession?.queue ?? []);
  const [volume, setVolume] = useState(85);
  const [bridgeBoost, setBridgeBoost] = useState(100);

  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<Track[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [copied, setCopied] = useState(false);
  const [fixModalOpen, setFixModalOpen] = useState(false);

  const playbackRef = useRef(playback);
  const queueRef = useRef(queue);
  playbackRef.current = playback;
  queueRef.current = queue;

  // Persist room session across page reloads
  useEffect(() => {
    if (roomCode) {
      const url = `/?room=${roomCode}`;
      if (window.location.search !== `?room=${roomCode}`) {
        window.history.replaceState(null, '', url);
      }
      sessionStorage.setItem(
        'syncwave_session',
        JSON.stringify({ roomCode, playback, queue, mode })
      );
    }
  }, [roomCode, playback, queue, mode]);

  useEffect(() => {
    if (displayName) localStorage.setItem('syncwave_name', displayName);
  }, [displayName]);

  const appendSystemMsg = useCallback((text: string) => {
    setMessages((prev) => [
      ...prev.slice(-80),
      { id: crypto.randomUUID(), sender: 'System', text, timestamp: Date.now(), type: 'system' },
    ]);
  }, []);

  const handlePeerMessage = useCallback(
    (msg: SyncMessage) => {
      switch (msg.type) {
        case 'SYNC_STATE':
          // Only adopt incoming state if it's newer or we don't have a track yet
          if (msg.playback.currentTrack || msg.queue.length > 0) {
            setPlayback((prev) => {
              if (!prev.currentTrack || msg.playback.updatedAt >= prev.updatedAt) {
                return msg.playback;
              }
              return prev;
            });
            setQueue((prev) => (prev.length === 0 ? msg.queue : msg.queue));
          }
          break;
        case 'PLAY':
          setPlayback((prev) => ({
            ...prev,
            isPlaying: true,
            currentTime: msg.currentTime,
            updatedAt: msg.updatedAt,
          }));
          break;
        case 'PAUSE':
          setPlayback((prev) => ({
            ...prev,
            isPlaying: false,
            currentTime: msg.currentTime,
            updatedAt: msg.updatedAt,
          }));
          break;
        case 'SEEK':
          setPlayback((prev) => ({
            ...prev,
            currentTime: msg.currentTime,
            updatedAt: msg.updatedAt,
          }));
          break;
        case 'SET_TRACK':
          setPlayback({
            currentTrack: msg.track,
            isPlaying: true,
            currentTime: 0,
            updatedAt: msg.updatedAt,
          });
          break;
        case 'QUEUE_UPDATE':
          setQueue(msg.queue);
          break;
        case 'CHAT':
          setMessages((prev) => [...prev.slice(-80), msg.message]);
          break;
        case 'STREAM_STATUS':
          appendSystemMsg(msg.active ? `Live stream started (${msg.label || 'Audio'})` : 'Live stream ended');
          setMode(msg.active ? 'bridge' : 'sync');
          break;
      }
    },
    [appendSystemMsg]
  );

  const sendStateRef = useRef<(msg: SyncMessage, targetPeerId?: string) => void>(() => {});

  const handlePeerConnected = useCallback(
    (peerId: string) => {
      appendSystemMsg('Friend connected via P2P!');
      if (playbackRef.current.currentTrack || queueRef.current.length > 0) {
        sendStateRef.current(
          {
            type: 'SYNC_STATE',
            playback: playbackRef.current,
            queue: queueRef.current,
          },
          peerId
        );
      }
    },
    [appendSystemMsg]
  );

  const {
    status,
    errorMsg,
    latencyMs,
    peerCount,
    localStream,
    remoteStream,
    relayActive,
    relayBlocked,
    mediaTransport,
    activeStreamLabel,
    isBroadcasting,
    sendMessage,
    startMediaStream,
    stopMediaStream,
    unlockRelayAudio,
    setRelayVolume,
  } = useSyncPeer({
    roomCode,
    onMessage: handlePeerMessage,
    onPeerConnected: handlePeerConnected,
  });

  sendStateRef.current = sendMessage;

  // Receive live tab audio & video from the SyncWave Chrome Extension
  useEffect(() => {
    let extPc: RTCPeerConnection | null = null;
    let pendingCandidates: RTCIceCandidateInit[] = [];
    let announced = false;

    const onMessage = async (event: MessageEvent) => {
      if (event.source !== window || !event.data) return;
      const data = event.data;

      if (data.type === 'SYNCWAVE_EXT_OFFER' && data.sdp) {
        if (extPc) extPc.close();
        pendingCandidates = [];
        announced = false;
        extPc = new RTCPeerConnection();
        const fallbackStream = new MediaStream();

        extPc.onicecandidate = (e) => {
          if (e.candidate) {
            window.postMessage({ type: 'SYNCWAVE_PAGE_ICE', candidate: e.candidate.toJSON() }, '*');
          }
        };

        extPc.ontrack = (e) => {
          const stream = e.streams[0] || fallbackStream;
          if (!e.streams[0]) {
            fallbackStream.addTrack(e.track);
          }
          if (!announced) {
            announced = true;
            setMode('bridge');
            // Brief delay so both audio & video tracks attach before Trystero calls addStream
            setTimeout(() => {
              startMediaStream(stream, data.tabTitle || 'Chrome Tab Stream');
              appendSystemMsg(`Streaming "${data.tabTitle || 'Music Tab'}" live via Chrome Extension!`);
            }, 60);
          }
        };

        await extPc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: data.sdp }));
        for (const cand of pendingCandidates) {
          await extPc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        pendingCandidates = [];

        const answer = await extPc.createAnswer();
        if (answer.sdp) {
          answer.sdp = answer.sdp.replace(/a=fmtp:(\d+) (.*)\r?\n/g, (line, pt, params) => {
            if (!answer.sdp?.includes(`a=rtpmap:${pt} opus/48000`)) return line;
            const cleaned = params
              .replace(/;?usedtx=\d+/g, '')
              .replace(/;?stereo=\d+/g, '')
              .replace(/;?sprop-stereo=\d+/g, '')
              .replace(/;?maxaveragebitrate=\d+/g, '');
            return `a=fmtp:${pt} ${cleaned};stereo=1;sprop-stereo=1;maxaveragebitrate=160000;useinbandfec=1;minptime=20\r\n`;
          });
        }
        await extPc.setLocalDescription(answer);
        window.postMessage({ type: 'SYNCWAVE_PAGE_ANSWER', sdp: answer.sdp }, '*');
      } else if (data.type === 'SYNCWAVE_EXT_ICE' && data.candidate) {
        if (extPc && extPc.remoteDescription) {
          extPc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => {});
        } else {
          pendingCandidates.push(data.candidate);
        }
      } else if (data.type === 'SYNCWAVE_EXT_STOPPED') {
        pendingCandidates = [];
        if (extPc) {
          extPc.close();
          extPc = null;
        }
        stopMediaStream();
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      if (extPc) extPc.close();
    };
  }, [startMediaStream, stopMediaStream, appendSystemMsg]);

  const createRoom = () => {
    const code = generateRoomCode();
    setRoomCode(code);
    setMessages([]);
    appendSystemMsg(`Room ${code} ready. Share the invite link with your friend!`);
  };

  const joinRoom = () => {
    const clean = joinInput.trim().toUpperCase();
    if (!clean) return;
    setRoomCode(clean);
    setMessages([]);
    appendSystemMsg(`Connecting to room ${clean}...`);
  };

  const leaveRoom = () => {
    stopMediaStream();
    sessionStorage.removeItem('syncwave_session');
    window.history.replaceState(null, '', '/');
    setRoomCode(null);
    setPlayback(INITIAL_PLAYBACK);
    setQueue([]);
    setMessages([]);
  };

  const copyInviteLink = () => {
    if (!roomCode) return;
    const url = `${window.location.origin}/?room=${roomCode}`;
    navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const playTrackNow = (track: Track) => {
    const now = Date.now();
    const tagged = { ...track, addedBy: displayName || 'Friend' };
    setPlayback({
      currentTrack: tagged,
      isPlaying: true,
      currentTime: 0,
      updatedAt: now,
    });
    sendMessage({ type: 'SET_TRACK', track: tagged, updatedAt: now });
  };

  const addToQueue = (track: Track) => {
    const tagged = { ...track, id: crypto.randomUUID(), addedBy: displayName || 'Friend' };
    const nextQueue = [...queue, tagged];
    setQueue(nextQueue);
    sendMessage({ type: 'QUEUE_UPDATE', queue: nextQueue });

    if (!playback.currentTrack) {
      playTrackNow(tagged);
    }
  };

  const removeFromQueue = (id: string) => {
    const nextQueue = queue.filter((t) => t.id !== id);
    setQueue(nextQueue);
    sendMessage({ type: 'QUEUE_UPDATE', queue: nextQueue });
  };

  const playNextInQueue = () => {
    if (queue.length === 0) return;
    const [next, ...rest] = queue;
    setQueue(rest);
    sendMessage({ type: 'QUEUE_UPDATE', queue: rest });
    playTrackNow(next);
  };

  const handleLocalPlay = (currentTime: number) => {
    const now = Date.now();
    setPlayback((prev) => ({ ...prev, isPlaying: true, currentTime, updatedAt: now }));
    sendMessage({ type: 'PLAY', currentTime, updatedAt: now });
  };

  const handleLocalPause = (currentTime: number) => {
    const now = Date.now();
    setPlayback((prev) => ({ ...prev, isPlaying: false, currentTime, updatedAt: now }));
    sendMessage({ type: 'PAUSE', currentTime, updatedAt: now });
  };

  const handleForceResync = () => {
    sendMessage({
      type: 'SYNC_STATE',
      playback: playbackRef.current,
      queue: queueRef.current,
    });
    appendSystemMsg('Synced playback state with room.');
  };

  const handleSearchOrPaste = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;

    setSearching(true);
    setSearchError(null);
    setSearchResults([]);

    try {
      const isSpotify = q.includes('open.spotify.com/');
      const endpoint = isSpotify
        ? `/api/spotify-resolve?url=${encodeURIComponent(q)}`
        : `/api/yt-search?q=${encodeURIComponent(q)}`;

      const resp = await fetch(endpoint);
      const data = (await resp.json()) as { results?: Array<Omit<Track, 'id'>>; error?: string };

      if (!resp.ok || !data.results) {
        throw new Error(data.error || 'Could not resolve tracks');
      }

      const mapped: Track[] = data.results.map((item) => ({
        ...item,
        id: crypto.randomUUID(),
      }));

      setSearchResults(mapped);
      if (isSpotify && mapped.length > 1) {
        const nextQueue = [...queue, ...mapped.slice(1)];
        setQueue(nextQueue);
        sendMessage({ type: 'QUEUE_UPDATE', queue: nextQueue });
        playTrackNow(mapped[0]);
        appendSystemMsg(`Queued ${mapped.length} tracks from Spotify.`);
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setSearching(false);
    }
  };

  const sendChat = (text: string, type: 'chat' | 'reaction' = 'chat') => {
    const clean = text.trim();
    if (!clean) return;
    const msg: ChatMessage = {
      id: crypto.randomUUID(),
      sender: displayName || 'Friend',
      text: clean,
      timestamp: Date.now(),
      type,
    };
    setMessages((prev) => [...prev.slice(-80), msg]);
    sendMessage({ type: 'CHAT', message: msg });
    if (type === 'chat') setChatInput('');
  };

  // ---------------- LOBBY VIEW ----------------
  if (!roomCode) {
    return (
      <div className="relative min-h-screen flex flex-col items-center justify-center p-4 overflow-hidden">
        <div className="studio-swirl" />

        <div className="glass-panel relative z-10 w-full max-w-md rounded-3xl p-7 space-y-6">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl cta-violet text-white">
              <Disc3 className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-white">SyncWave</h1>
              <p className="text-xs text-zinc-400">Private stereo listening room alongside Google Meet</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 text-[11px]">
            <span className="glass-pill rounded-full px-3 py-1 text-emerald-300">
              Meet-Safe Audio
            </span>
            <span className="glass-pill rounded-full px-3 py-1 text-violet-300">
              YouTube + Spotify
            </span>
            <span className="glass-pill rounded-full px-3 py-1 text-zinc-300">
              Reload-Safe Rooms
            </span>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-zinc-400">Display Name</label>
            <input
              type="text"
              placeholder="e.g., Alex"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-black/40 px-3.5 py-2.5 text-sm text-zinc-100 outline-none focus:border-violet-500"
            />
          </div>

          <button
            onClick={createRoom}
            className="cta-violet flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-semibold text-white transition"
          >
            <Sparkles className="h-4 w-4" />
            Create Listening Room
          </button>

          <div className="relative flex items-center py-1">
            <div className="flex-grow border-t border-white/10" />
            <span className="mx-3 text-[11px] uppercase tracking-wider text-zinc-500">or join with code</span>
            <div className="flex-grow border-t border-white/10" />
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              placeholder="Room Code (e.g. A7K9P2)"
              value={joinInput}
              onChange={(e) => setJoinInput(e.target.value.toUpperCase())}
              className="flex-1 rounded-xl border border-white/10 bg-black/40 px-3.5 py-2.5 text-sm uppercase tracking-wider text-zinc-100 outline-none focus:border-violet-500"
            />
            <button
              onClick={joinRoom}
              disabled={!joinInput.trim()}
              className="rounded-xl border border-white/15 bg-white/5 px-5 py-2.5 text-sm font-medium text-zinc-100 hover:bg-white/10 disabled:opacity-40"
            >
              Join
            </button>
          </div>

          <button
            onClick={() => setFixModalOpen(true)}
            className="flex w-full items-center justify-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-200 pt-1"
          >
            <Wrench className="h-3.5 w-3.5" />
            Why does Google Meet lower my music volume? (Fix Guide)
          </button>
        </div>

        <AudioFixModal open={fixModalOpen} onClose={() => setFixModalOpen(false)} />
      </div>
    );
  }

  // ---------------- ROOM VIEW ----------------
  return (
    <div className="relative min-h-screen text-zinc-100 flex flex-col">
      <div className="studio-swirl" />

      {/* Floating Liquid-Glass Topbar */}
      <header className="sticky top-3 z-30 mx-auto w-[95%] max-w-7xl">
        <div className="glass-pill flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl cta-violet text-white">
              <Disc3 className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-bold tracking-tight text-white">SyncWave</span>
                <span className="rounded-lg border border-white/10 bg-white/5 px-2 py-0.5 font-mono text-xs text-violet-300">
                  {roomCode}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-zinc-400">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${
                    status === 'connected'
                      ? 'bg-emerald-400'
                      : status === 'error'
                      ? 'bg-rose-400'
                      : 'bg-amber-400 animate-pulse'
                  }`}
                />
                <span>
                  {status === 'connected'
                    ? `P2P Live · ${peerCount + 1} in room${latencyMs ? ` · ${latencyMs}ms` : ''}`
                    : status === 'waiting'
                    ? 'Room ready · Waiting for friend'
                    : errorMsg || 'Connecting...'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={copyInviteLink}
              className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-white/10"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied!' : 'Invite Friend'}
            </button>

            <button
              onClick={() => setFixModalOpen(true)}
              className="flex items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
            >
              <Wrench className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Fix Meet Audio</span>
            </button>

            <button
              onClick={leaveRoom}
              className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/15"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Leave</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Bento Grid */}
      <main className="relative z-10 mx-auto mt-4 grid w-full max-w-7xl flex-1 grid-cols-1 gap-5 px-4 pb-24 lg:pb-8 lg:grid-cols-12">
        {/* Left Stage (8 cols) */}
        <div className={`space-y-5 lg:col-span-8 ${mobileTab === 'stage' ? 'block' : 'hidden lg:block'}`}>
          {/* Always-mounted remote audio player so incoming streams play on ANY tab */}
          {mode !== 'bridge' && (
            <RemoteStreamPlayer
              stream={remoteStream}
              relayActive={relayActive}
              relayBlocked={relayBlocked}
              mediaTransport={mediaTransport}
              streamLabel={activeStreamLabel}
              volumePercent={bridgeBoost}
              showVideoStage={false}
              onUnlockRelay={unlockRelayAudio}
              onRelayVolumeChange={setRelayVolume}
            />
          )}

          {/* Segmented Mode Pill */}
          <div className="glass-pill flex items-center gap-1.5 rounded-2xl p-1.5">
            <button
              onClick={() => setMode('sync')}
              className={`flex flex-1 items-center justify-center gap-2 rounded-xl py-2 text-xs font-semibold transition ${
                mode === 'sync' ? 'cta-violet text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Music2 className="h-4 w-4" />
              YouTube &amp; Spotify Sync
            </button>
            <button
              onClick={() => setMode('bridge')}
              className={`flex flex-1 items-center justify-center gap-2 rounded-xl py-2 text-xs font-semibold transition ${
                mode === 'bridge' ? 'cta-violet text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Radio className="h-4 w-4" />
              Live Stream Stage {remoteStream ? '●' : ''}
            </button>
          </div>

          {mode === 'sync' ? (
            <>
              <YouTubeSyncPlayer
                playback={playback}
                volume={volume}
                onLocalPlay={handleLocalPlay}
                onLocalPause={handleLocalPause}
                onTrackEnded={playNextInQueue}
              />

              {/* Playback & Volume Bar */}
              <div className="glass-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-zinc-100">
                    {playback.currentTrack ? playback.currentTrack.title : 'Ready to play'}
                  </p>
                  <p className="truncate text-xs text-zinc-400">
                    {playback.currentTrack
                      ? `${playback.currentTrack.author} · ${
                          playback.currentTrack.source === 'spotify' ? 'Matched from Spotify' : 'YouTube'
                        }`
                      : 'Search a song or paste a YouTube / Spotify URL'}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-2">
                    <Volume2 className="h-4 w-4 text-zinc-400" />
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={volume}
                      onChange={(e) => setVolume(Number(e.target.value))}
                      className="w-24 accent-violet-500"
                    />
                  </div>

                  <button
                    onClick={handleForceResync}
                    title="Force re-sync with friend"
                    className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/10"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Sync
                  </button>

                  <button
                    onClick={playNextInQueue}
                    disabled={queue.length === 0}
                    className="flex items-center gap-1.5 rounded-xl cta-violet px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
                  >
                    <SkipForward className="h-3.5 w-3.5" />
                    Next
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <LiveAudioBridge
                localStream={localStream}
                remoteStream={remoteStream}
                relayActive={relayActive}
                relayBlocked={relayBlocked}
                mediaTransport={mediaTransport}
                streamLabel={activeStreamLabel}
                isBroadcasting={isBroadcasting}
                volumeBoost={bridgeBoost}
                onStartStream={startMediaStream}
                onStopStream={stopMediaStream}
                onUnlockRelay={unlockRelayAudio}
                onRelayVolumeChange={setRelayVolume}
              />
              <div className="glass-panel flex items-center justify-between rounded-2xl px-4 py-3">
                <span className="flex items-center gap-2 text-xs font-medium text-zinc-300">
                  <Headphones className="h-4 w-4 text-violet-400" />
                  Listener Volume Boost (0% – 200%)
                </span>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={0}
                    max={200}
                    value={bridgeBoost}
                    onChange={(e) => setBridgeBoost(Number(e.target.value))}
                    className="w-36 accent-violet-500"
                  />
                  <span className="w-10 text-right font-mono text-xs text-zinc-300">{bridgeBoost}%</span>
                </div>
              </div>
            </div>
          )}

          {/* Unified Search / Link Bar */}
          <div className="glass-panel rounded-3xl p-4 space-y-4">
            <form onSubmit={handleSearchOrPaste} className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search YouTube, or paste a YouTube / Spotify track or playlist link..."
                  className="w-full rounded-xl border border-white/10 bg-black/40 py-2.5 pl-10 pr-3 text-sm text-zinc-100 outline-none focus:border-violet-500"
                />
              </div>
              <button
                type="submit"
                disabled={searching || !searchQuery.trim()}
                className="flex items-center gap-1.5 rounded-xl cta-violet px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
              >
                <Link2 className="h-4 w-4" />
                {searching ? 'Loading...' : 'Add / Search'}
              </button>
            </form>

            {searchError && (
              <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {searchError}
              </p>
            )}

            {searchResults.length > 0 && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {searchResults.map((track) => (
                  <div
                    key={track.id}
                    className="flex items-center gap-3 rounded-2xl border border-white/10 bg-black/35 p-2.5 hover:border-white/20"
                  >
                    <img
                      src={track.thumbnail}
                      alt={track.title}
                      className="h-12 w-16 shrink-0 rounded-xl object-cover bg-zinc-900"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-zinc-100">{track.title}</p>
                      <p className="truncate text-[11px] text-zinc-400">
                        {track.author} · {track.duration}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <button
                        onClick={() => playTrackNow(track)}
                        title="Play now"
                        className="rounded-lg bg-violet-600/25 p-1.5 text-violet-300 hover:bg-violet-600 hover:text-white"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                      </button>
                      <button
                        onClick={() => addToQueue(track)}
                        title="Add to queue"
                        className="rounded-lg bg-white/5 p-1.5 text-zinc-300 hover:bg-white/15"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Sidebar: Shared Queue + Chat (4 cols) */}
        <div className={`flex flex-col gap-5 lg:col-span-4 ${mobileTab === 'stage' ? 'hidden lg:flex' : 'flex'}`}>
          {/* Shared Queue */}
          <div className={`glass-panel rounded-3xl p-4 flex flex-col max-h-[65vh] lg:max-h-80 ${mobileTab === 'queue' ? 'flex' : 'hidden lg:flex'}`}>
            <div className="flex items-center justify-between mb-3">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                <ListMusic className="h-4 w-4 text-violet-400" />
                Shared Queue
              </h2>
              <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] text-zinc-300">{queue.length}</span>
            </div>

            {queue.length === 0 ? (
              <p className="py-6 text-center text-xs text-zinc-500">Queue is empty. Add songs from the search bar.</p>
            ) : (
              <div className="space-y-2 overflow-y-auto pr-1">
                {queue.map((t, idx) => (
                  <div
                    key={t.id}
                    className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-black/35 p-2"
                  >
                    <span className="w-4 text-center font-mono text-[11px] text-zinc-500">{idx + 1}</span>
                    <img src={t.thumbnail} alt="" className="h-9 w-12 shrink-0 rounded-lg object-cover" />
                    <div className="min-w-0 flex-1 cursor-pointer" onClick={() => playTrackNow(t)}>
                      <p className="truncate text-xs font-medium text-zinc-200 hover:text-violet-300">{t.title}</p>
                      <p className="truncate text-[10px] text-zinc-500">
                        {t.duration} · {t.addedBy || 'Friend'}
                      </p>
                    </div>
                    <button
                      onClick={() => removeFromQueue(t.id)}
                      className="rounded p-1 text-zinc-500 hover:bg-white/10 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Hangout Chat */}
          <div className={`glass-panel flex flex-1 flex-col rounded-3xl p-4 min-h-[300px] ${mobileTab === 'chat' ? 'flex' : 'hidden lg:flex'}`}>
            <div className="flex items-center justify-between mb-3">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                <MessageSquare className="h-4 w-4 text-emerald-400" />
                Hangout Chat
              </h2>
              <span className="flex items-center gap-1 text-[11px] text-zinc-400">
                <Users className="h-3.5 w-3.5" />
                {peerCount + 1}
              </span>
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto pr-1 text-xs max-h-64">
              {messages.map((m) => (
                <div key={m.id} className={m.type === 'system' ? 'text-center text-[11px] text-zinc-500 py-0.5' : ''}>
                  {m.type === 'system' ? (
                    <span>{m.text}</span>
                  ) : (
                    <div className="rounded-xl border border-white/5 bg-black/35 px-3 py-2">
                      <span className="font-semibold text-violet-300">{m.sender}: </span>
                      <span className="text-zinc-200">{m.text}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Quick Reactions */}
            <div className="my-2.5 flex gap-1.5">
              {['🔥', '🎧', '💜', '⚡', '🎶'].map((emoji) => (
                <button
                  key={emoji}
                  onClick={() => sendChat(emoji, 'reaction')}
                  className="flex-1 rounded-xl border border-white/10 bg-black/35 py-1 text-sm hover:bg-white/10"
                >
                  {emoji}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendChat(chatInput);
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Message friend..."
                className="flex-1 rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-violet-500"
              />
              <button
                type="submit"
                disabled={!chatInput.trim()}
                className="rounded-xl cta-violet px-3 py-2 text-white disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>
        </div>
      </main>

      {/* Mobile Liquid-Glass Bottom Navigation */}
      <nav className="glass-pill fixed bottom-3 inset-x-3 z-40 flex items-center gap-1 rounded-2xl p-1.5 lg:hidden">
        <button
          onClick={() => setMobileTab('stage')}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-semibold transition ${
            mobileTab === 'stage' ? 'cta-violet text-white' : 'text-zinc-400'
          }`}
        >
          <Music2 className="h-4 w-4" />
          Stage
        </button>
        <button
          onClick={() => setMobileTab('queue')}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-semibold transition ${
            mobileTab === 'queue' ? 'cta-violet text-white' : 'text-zinc-400'
          }`}
        >
          <ListMusic className="h-4 w-4" />
          Queue ({queue.length})
        </button>
        <button
          onClick={() => setMobileTab('chat')}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-semibold transition ${
            mobileTab === 'chat' ? 'cta-violet text-white' : 'text-zinc-400'
          }`}
        >
          <MessageSquare className="h-4 w-4" />
          Chat ({peerCount + 1})
        </button>
      </nav>

      <AudioFixModal open={fixModalOpen} onClose={() => setFixModalOpen(false)} />
    </div>
  );
}

export default App;
