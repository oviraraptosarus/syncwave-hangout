import { useEffect, useRef, useState } from 'react';
import { Headphones, Mic, MonitorSpeaker, Radio, Square, Volume2 } from 'lucide-react';

interface LiveAudioBridgeProps {
  remoteAudioStream: MediaStream | null;
  isBroadcastingAudio: boolean;
  volumeBoost: number; // 0 to 200
  onStartStream: (stream: MediaStream, label: string) => void;
  onStopStream: () => void;
}

export function LiveAudioBridge({
  remoteAudioStream,
  isBroadcastingAudio,
  volumeBoost,
  onStartStream,
  onStopStream,
}: LiveAudioBridgeProps) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [extDetected, setExtDetected] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  // Load audio input devices (e.g., VB-Cable / Voicemeeter / Stereo Mix)
  useEffect(() => {
    navigator.mediaDevices?.enumerateDevices?.().then((list) => {
      const inputs = list.filter((d) => d.kind === 'audioinput');
      setDevices(inputs);
      if (inputs.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(inputs[0].deviceId);
      }
    }).catch(() => {});
  }, [selectedDeviceId]);

  // Listen for companion Chrome Extension ("SyncWave Tab Audio Bridge")
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.source !== window || !event.data) return;
      if (event.data.type === 'SYNCWAVE_EXT_PONG') {
        setExtDetected(true);
      }
    };
    window.addEventListener('message', handler);
    window.postMessage({ type: 'SYNCWAVE_EXT_PING' }, '*');
    return () => window.removeEventListener('message', handler);
  }, []);

  // Play incoming WebRTC audio stream with GainNode (up to 200% boost) + Visualizer
  useEffect(() => {
    if (!remoteAudioStream) {
      audioCtxRef.current?.close().catch(() => {});
      audioCtxRef.current = null;
      gainNodeRef.current = null;
      return;
    }

    const ctx = new AudioContext();
    audioCtxRef.current = ctx;

    const source = ctx.createMediaStreamSource(remoteAudioStream);
    const gain = ctx.createGain();
    gain.gain.value = volumeBoost / 100;
    gainNodeRef.current = gain;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 64;

    source.connect(gain);
    gain.connect(analyser);
    analyser.connect(ctx.destination);

    // Also attach hidden audio element to ensure Chrome plays WebRTC remote stream
    const audioEl = new Audio();
    audioEl.srcObject = remoteAudioStream;
    audioEl.muted = true; // Web Audio API handles output + gain boost
    audioEl.play().catch(() => {});

    let animId = 0;
    const dataArray = new Uint8Array(analyser.frequencyBinCount);

    const draw = () => {
      animId = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const c = canvas.getContext('2d');
      if (!c) return;

      analyser.getByteFrequencyData(dataArray);
      c.clearRect(0, 0, canvas.width, canvas.height);

      const barW = canvas.width / dataArray.length;
      dataArray.forEach((val, i) => {
        const h = (val / 255) * canvas.height;
        c.fillStyle = '#8b5cf6';
        c.fillRect(i * barW + 1, canvas.height - h, barW - 2, h);
      });
    };
    draw();

    return () => {
      cancelAnimationFrame(animId);
      audioEl.srcObject = null;
      ctx.close().catch(() => {});
    };
  }, [remoteAudioStream]);

  // Live gain update
  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = volumeBoost / 100;
    }
  }, [volumeBoost]);

  const startVirtualCableStream = async () => {
    setBridgeError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: selectedDeviceId ? { exact: selectedDeviceId } : undefined,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 2,
          sampleRate: 48000,
        },
        video: false,
      });
      onStartStream(stream, 'Live Audio Input (48kHz Stereo)');
    } catch (err) {
      setBridgeError(err instanceof Error ? err.message : 'Could not access audio device');
    }
  };

  const startOptionalTabAudio = async () => {
    setBridgeError(null);
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      // Strip video track immediately so only audio is streamed
      stream.getVideoTracks().forEach((t) => t.stop());
      if (stream.getAudioTracks().length === 0) {
        setBridgeError('No audio track was shared. Make sure "Also share tab audio" is checked.');
        return;
      }
      onStartStream(stream, 'Tab Audio Stream');
    } catch (err) {
      setBridgeError(err instanceof Error ? err.message : 'Tab capture cancelled');
    }
  };

  return (
    <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="flex items-center gap-2 text-base font-semibold text-zinc-100">
            <Radio className="h-4 w-4 text-emerald-400" />
            Live Audio Bridge (Raw 48kHz Stereo)
          </h3>
          <p className="mt-1 text-xs text-zinc-400">
            Stream your own logged-in YouTube or Spotify audio directly to your friend without Meet mic-ducking.
          </p>
        </div>
        {isBroadcastingAudio && (
          <button
            onClick={onStopStream}
            className="flex items-center gap-1.5 rounded-lg bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/30"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
            Stop Stream
          </button>
        )}
      </div>

      {/* Incoming Audio Visualizer */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4">
        <div className="flex items-center justify-between text-xs text-zinc-400 mb-2">
          <span className="flex items-center gap-1.5">
            <Headphones className="h-3.5 w-3.5 text-violet-400" />
            {remoteAudioStream ? 'Receiving Live Friend Audio' : 'Waiting for live audio stream...'}
          </span>
          <span className="flex items-center gap-1 text-zinc-300">
            <Volume2 className="h-3.5 w-3.5" />
            Boost: {volumeBoost}%
          </span>
        </div>
        <canvas ref={canvasRef} width={520} height={56} className="w-full h-14 rounded-lg bg-zinc-900/50" />
      </div>

      {/* Method A: Virtual Audio Cable / Stereo Mix (Zero Screen Share!) */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
            <Mic className="h-3.5 w-3.5 text-violet-400" />
            Audio Device / Virtual Cable (No Screen Share)
          </span>
          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
            Meet-Safe
          </span>
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <select
            value={selectedDeviceId}
            onChange={(e) => setSelectedDeviceId(e.target.value)}
            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-500"
          >
            {devices.length === 0 && <option value="">Default Audio Input</option>}
            {devices.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `Audio Input (${d.deviceId.slice(0, 6)})`}
              </option>
            ))}
          </select>
          <button
            onClick={startVirtualCableStream}
            disabled={isBroadcastingAudio}
            className="rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
          >
            Stream Audio Input
          </button>
        </div>
      </div>

      {/* Method B: Tab Audio Fallback / Extension Status */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
        <div className="text-xs">
          <p className="font-medium text-zinc-200 flex items-center gap-1.5">
            <MonitorSpeaker className="h-3.5 w-3.5 text-amber-400" />
            Companion Chrome Extension: {extDetected ? 'Detected' : 'Not Loaded (Optional)'}
          </p>
          <p className="text-zinc-400 mt-0.5">
            Load the <code className="text-zinc-300">extension/</code> folder in Chrome to capture YouTube/Spotify tab audio silently without interrupting Meet screen share.
          </p>
        </div>
        <button
          onClick={startOptionalTabAudio}
          disabled={isBroadcastingAudio}
          className="shrink-0 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
        >
          Tab Picker Fallback
        </button>
      </div>

      {bridgeError && (
        <p className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
          {bridgeError}
        </p>
      )}
    </div>
  );
}
