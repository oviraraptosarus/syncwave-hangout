import { useEffect, useState } from 'react';
import { Mic, MonitorPlay, MonitorSpeaker, Radio, Square } from 'lucide-react';
import type { MediaTransportState } from '../hooks/useSyncPeer';
import { RemoteStreamPlayer } from './RemoteStreamPlayer';

interface LiveAudioBridgeProps {
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  relayAudioUrl: string | null;
  mediaTransport: MediaTransportState;
  isBroadcasting: boolean;
  volumeBoost: number; // 0 to 200
  onStartStream: (stream: MediaStream, label: string) => void;
  onStopStream: () => void;
}

export function LiveAudioBridge({
  localStream,
  remoteStream,
  relayAudioUrl,
  mediaTransport,
  isBroadcasting,
  volumeBoost,
  onStartStream,
  onStopStream,
}: LiveAudioBridgeProps) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [extDetected, setExtDetected] = useState(false);

  useEffect(() => {
    navigator.mediaDevices
      ?.enumerateDevices?.()
      .then((list) => {
        const inputs = list.filter((d) => d.kind === 'audioinput');
        setDevices(inputs);
        if (inputs.length > 0 && !selectedDeviceId) {
          setSelectedDeviceId(inputs[0].deviceId);
        }
      })
      .catch(() => {});
  }, [selectedDeviceId]);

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

  const startTabVideoAndAudio = async () => {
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
      if (stream.getAudioTracks().length === 0 && stream.getVideoTracks().length === 0) {
        setBridgeError('No audio or video track was shared.');
        return;
      }
      stream.getTracks().forEach((t) => {
        t.onended = () => onStopStream();
      });
      onStartStream(stream, 'Tab Video + Audio Stream');
    } catch (err) {
      setBridgeError(err instanceof Error ? err.message : 'Tab capture cancelled');
    }
  };

  return (
    <div className="glass-panel rounded-3xl p-5 space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="flex items-center gap-2 text-base font-semibold text-white">
            <Radio className="h-4 w-4 text-emerald-400" />
            Live Stream Stage (48kHz Stereo + Video)
          </h3>
          <p className="mt-1 text-xs text-zinc-400">
            Stream directly from your Chrome extension, an audio input device, or a browser tab.
          </p>
        </div>
        {isBroadcasting && (
          <button
            onClick={onStopStream}
            className="flex items-center gap-1.5 rounded-xl bg-rose-500/20 border border-rose-500/30 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/30"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
            Stop Stream
          </button>
        )}
      </div>

      {/* Incoming Video + Audio Visualizer (or Local Host Broadcast Preview) */}
      <RemoteStreamPlayer
        stream={localStream || remoteStream}
        relayAudioUrl={localStream ? null : relayAudioUrl}
        mediaTransport={mediaTransport}
        volumePercent={volumeBoost}
        showVideoStage={true}
        isLocalPreview={Boolean(localStream)}
      />

      {/* Virtual Audio Cable / Stereo Mix (Zero Screen Share) */}
      <div className="rounded-2xl border border-white/10 bg-black/35 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
            <Mic className="h-3.5 w-3.5 text-violet-400" />
            Audio Input / Virtual Cable (No Screen Share)
          </span>
          <span className="rounded-full bg-emerald-500/15 border border-emerald-500/25 px-2.5 py-0.5 text-[10px] font-medium text-emerald-300">
            Meet-Safe
          </span>
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <select
            value={selectedDeviceId}
            onChange={(e) => setSelectedDeviceId(e.target.value)}
            className="flex-1 rounded-xl border border-white/10 bg-zinc-950/80 px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-500"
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
            disabled={isBroadcasting}
            className="rounded-xl cta-violet px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
          >
            Stream Audio Input
          </button>
        </div>
      </div>

      {/* Chrome Extension & Direct Tab Stream */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-2xl border border-white/10 bg-black/35 p-4">
        <div className="text-xs">
          <p className="font-medium text-zinc-200 flex items-center gap-1.5">
            <MonitorSpeaker className="h-3.5 w-3.5 text-amber-400" />
            Chrome Extension: {extDetected ? 'Connected' : 'Not Detected'}
          </p>
          <p className="text-zinc-400 mt-0.5">
            Click the SyncWave extension icon on your YouTube or Spotify tab to stream audio silently without touching Meet.
          </p>
        </div>
        <button
          onClick={startTabVideoAndAudio}
          disabled={isBroadcasting}
          className="flex shrink-0 items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-50"
        >
          <MonitorPlay className="h-3.5 w-3.5" />
          Share Tab Video+Audio
        </button>
      </div>

      {bridgeError && (
        <p className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
          {bridgeError}
        </p>
      )}
    </div>
  );
}
