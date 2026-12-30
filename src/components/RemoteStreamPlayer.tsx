import { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import type { MediaTransportState } from '../hooks/useSyncPeer';

interface RemoteStreamPlayerProps {
  stream: MediaStream | null;
  relayActive?: boolean;
  relayBlocked?: boolean;
  mediaTransport?: MediaTransportState;
  streamLabel?: string | null;
  volumePercent: number; // 0..200
  showVideoStage: boolean;
  isLocalPreview?: boolean;
  onUnlockRelay?: () => void;
  onRelayVolumeChange?: (vol0to2: number) => void;
}

export function RemoteStreamPlayer({
  stream,
  relayActive = false,
  relayBlocked = false,
  mediaTransport = 'idle',
  streamLabel = null,
  volumePercent,
  showVideoStage,
  isLocalPreview = false,
  onUnlockRelay,
  onRelayVolumeChange,
}: RemoteStreamPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);

  const [webrtcBlocked, setWebrtcBlocked] = useState(false);
  const [hasVideo, setHasVideo] = useState(false);

  // Sync PCM relay volume
  useEffect(() => {
    if (!isLocalPreview && onRelayVolumeChange) {
      onRelayVolumeChange(Math.min(2, Math.max(0, volumePercent / 100)));
    }
  }, [volumePercent, isLocalPreview, onRelayVolumeChange]);

  // Play direct WebRTC stream (muted when PCM relay is active so it never double-plays)
  useEffect(() => {
    if (!stream) {
      setHasVideo(false);
      setWebrtcBlocked(false);
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.srcObject = null;
      }
      if (videoRef.current) videoRef.current.srcObject = null;
      ctxRef.current?.close().catch(() => {});
      ctxRef.current = null;
      return;
    }

    const syncVideoElement = () => {
      const videoTracks = stream.getVideoTracks();
      const videoPresent = videoTracks.length > 0;
      setHasVideo(videoPresent);
      if (videoRef.current && videoPresent) {
        if (videoRef.current.srcObject !== stream) {
          videoRef.current.srcObject = stream;
        }
        videoRef.current.play().catch(() => {});
      }
    };

    syncVideoElement();
    stream.addEventListener('addtrack', syncVideoElement);

    const audioEl = audioRef.current;
    if (!isLocalPreview && audioEl && stream.getAudioTracks().length > 0 && !relayActive) {
      audioEl.srcObject = stream;
      audioEl.muted = false;
      audioEl.volume = Math.min(1, Math.max(0, volumePercent / 100));
      audioEl.play().catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          setWebrtcBlocked(true);
        }
      });
    } else if (audioEl && relayActive) {
      audioEl.muted = true;
    }

    let animId = 0;
    let ctx: AudioContext | null = null;
    if (stream.getAudioTracks().length > 0) {
      ctx = new AudioContext();
      ctxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      const draw = () => {
        animId = requestAnimationFrame(draw);
        const canvas = canvasRef.current;
        if (!canvas) return;
        const c = canvas.getContext('2d');
        if (!c) return;
        analyser.getByteFrequencyData(data);
        c.clearRect(0, 0, canvas.width, canvas.height);
        const barW = canvas.width / data.length;
        for (let i = 0; i < data.length; i++) {
          const h = (data[i] / 255) * canvas.height;
          const grad = c.createLinearGradient(0, canvas.height, 0, 0);
          grad.addColorStop(0, isLocalPreview ? '#10b981' : '#6d28d9');
          grad.addColorStop(1, isLocalPreview ? '#6ee7b7' : '#a78bfa');
          c.fillStyle = grad;
          c.fillRect(i * barW + 1, canvas.height - h, barW - 2, Math.max(2, h));
        }
      };
      draw();
    }

    return () => {
      stream.removeEventListener('addtrack', syncVideoElement);
      cancelAnimationFrame(animId);
      ctx?.close().catch(() => {});
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.srcObject = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
  }, [stream, isLocalPreview, relayActive]);

  useEffect(() => {
    if (isLocalPreview || !audioRef.current) return;
    audioRef.current.volume = Math.min(1, Math.max(0, volumePercent / 100));
  }, [volumePercent, isLocalPreview]);

  const handleUnlockAudio = async () => {
    setWebrtcBlocked(false);
    if (onUnlockRelay) await onUnlockRelay();
    if (ctxRef.current?.state === 'suspended') {
      await ctxRef.current.resume().catch(() => {});
    }
    if (audioRef.current && audioRef.current.srcObject && !relayActive) {
      await audioRef.current.play().catch(() => {});
    }
    if (videoRef.current) {
      await videoRef.current.play().catch(() => {});
    }
  };

  const hasIncoming = Boolean(stream || relayActive);
  const showUnmuteBtn = !isLocalPreview && hasIncoming && (webrtcBlocked || relayBlocked);

  const statusLabel = !hasIncoming
    ? 'Waiting for incoming stream...'
    : isLocalPreview
    ? `${streamLabel ? `Streaming: ${streamLabel}` : 'Broadcasting Live'} · ${
        mediaTransport === 'relay'
          ? 'Relay Mode'
          : mediaTransport === 'p2p'
          ? 'Direct P2P'
          : 'Waiting for listener'
      }`
    : `${streamLabel ? `Listening: ${streamLabel}` : 'Friend Stream'} · ${
        mediaTransport === 'relay'
          ? 'Relay Audio'
          : mediaTransport === 'p2p'
          ? 'Direct P2P'
          : 'Connecting...'
      }`;

  return (
    <>
      <audio ref={audioRef} autoPlay playsInline className="hidden" />

      {showUnmuteBtn && (
        <button
          onClick={handleUnlockAudio}
          className="flex w-full items-center justify-center gap-2 rounded-2xl cta-violet px-4 py-3 text-sm font-semibold text-white transition"
        >
          <VolumeX className="h-4 w-4" />
          Browser paused incoming audio — Tap here to unmute friend&apos;s stream
        </button>
      )}

      {showVideoStage && (
        <div className="space-y-3">
          {hasVideo && (
            <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl">
              <video ref={videoRef} autoPlay playsInline muted className="h-full w-full object-contain" />
            </div>
          )}

          <div className="rounded-2xl border border-white/10 bg-black/40 p-4">
            <div className="mb-2 flex items-center justify-between text-xs text-zinc-400">
              <span className="flex items-center gap-1.5">
                <Volume2 className={`h-3.5 w-3.5 ${isLocalPreview ? 'text-emerald-400' : 'text-violet-400'}`} />
                {statusLabel}
              </span>
              <span className="font-mono text-zinc-300">{volumePercent}%</span>
            </div>
            <canvas ref={canvasRef} width={560} height={60} className="h-14 w-full rounded-xl bg-zinc-950/60" />
          </div>
        </div>
      )}
    </>
  );
}
