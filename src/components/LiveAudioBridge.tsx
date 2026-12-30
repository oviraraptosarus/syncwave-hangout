import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Download, Mic, MonitorPlay, Radio, Square } from 'lucide-react';
import type { MediaTransportState } from '../hooks/useSyncPeer';
import { RemoteStreamPlayer } from './RemoteStreamPlayer';

interface LiveAudioBridgeProps {
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  relayActive: boolean;
  relayBlocked: boolean;
  mediaTransport: MediaTransportState;
  streamLabel: string | null;
  isBroadcasting: boolean;
  volumeBoost: number;
  onStartStream: (stream: MediaStream, label: string) => void;
  onStopStream: () => void;
  onUnlockRelay: () => void;
  onRelayVolumeChange: (vol0to2: number) => void;
}

export function LiveAudioBridge({
  localStream,
  remoteStream,
  relayActive,
  relayBlocked,
  mediaTransport,
  streamLabel,
  isBroadcasting,
  volumeBoost,
  onStartStream,
  onStopStream,
  onUnlockRelay,
  onRelayVolumeChange,
}: LiveAudioBridgeProps) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [extDetected, setExtDetected] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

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
    <div className="glass-panel rounded-3xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-base font-semibold text-white">
            <Radio className="h-4 w-4 text-emerald-400" />
            Live Stream Stage
          </h3>
          <p className="mt-0.5 text-xs text-zinc-400">
            Stream your logged-in YouTube or Spotify tab directly—no extra login needed.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {isBroadcasting ? (
            <button
              onClick={onStopStream}
              className="flex items-center gap-1.5 rounded-xl bg-rose-500/20 border border-rose-500/30 px-3.5 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/30"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Stop Stream
            </button>
          ) : (
            <button
              onClick={startTabVideoAndAudio}
              className="flex items-center gap-1.5 rounded-xl cta-violet px-4 py-2 text-xs font-semibold text-white"
            >
              <MonitorPlay className="h-3.5 w-3.5" />
              Stream Any Tab (No Extension)
            </button>
          )}
        </div>
      </div>

      {/* Incoming Video + Audio Visualizer (or Local Host Broadcast Preview) */}
      <RemoteStreamPlayer
        stream={localStream || remoteStream}
        relayActive={localStream ? false : relayActive}
        relayBlocked={localStream ? false : relayBlocked}
        mediaTransport={mediaTransport}
        streamLabel={streamLabel}
        volumePercent={volumeBoost}
        showVideoStage={true}
        isLocalPreview={Boolean(localStream)}
        onUnlockRelay={onUnlockRelay}
        onRelayVolumeChange={onRelayVolumeChange}
      />

      {/* Compact Extension / Advanced Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-zinc-400">
        <div className="flex items-center gap-2">
          <span
            className={`inline-block h-2 w-2 rounded-full ${
              extDetected ? 'bg-emerald-400' : 'bg-zinc-600'
            }`}
          />
          <span>
            {extDetected
              ? 'Extension ready — click its icon on any YouTube/Spotify tab'
              : 'Optional: Use extension to stream without screen-share picker'}
          </span>
          {!extDetected && (
            <a
              href="/syncwave-extension.zip"
              download
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] font-medium text-violet-300 hover:bg-white/10"
            >
              <Download className="h-3 w-3" />
              Get .zip
            </a>
          )}
        </div>

        <button
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200"
        >
          <Mic className="h-3 w-3" />
          Audio Device
          {showAdvanced ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
      </div>

      {showAdvanced && (
        <div className="rounded-2xl border border-white/10 bg-black/35 p-3.5 space-y-2.5">
          <p className="text-[11px] text-zinc-400">
            Route a Virtual Audio Cable or Stereo Mix input directly (zero screen share):
          </p>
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
              className="rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-white hover:bg-white/10 disabled:opacity-50"
            >
              Stream Input
            </button>
          </div>
        </div>
      )}

      {bridgeError && (
        <p className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
          {bridgeError}
        </p>
      )}
    </div>
  );
}
