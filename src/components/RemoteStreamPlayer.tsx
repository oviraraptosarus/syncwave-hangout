import { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import type { MediaTransportState } from '../hooks/useSyncPeer';

interface RemoteStreamPlayerProps {
  stream: MediaStream | null;
  relayAudioUrl?: string | null;
  mediaTransport?: MediaTransportState;
  streamLabel?: string | null;
  volumePercent: number; // 0..200
  showVideoStage: boolean;
  isLocalPreview?: boolean;
}

export function RemoteStreamPlayer({
  stream,
  relayAudioUrl = null,
  mediaTransport = 'idle',
  streamLabel = null,
  volumePercent,
  showVideoStage,
  isLocalPreview = false,
}: RemoteStreamPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const relayAudioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);

  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [hasVideo, setHasVideo] = useState(false);

  // Play WSS Audio Relay fallback when WebRTC direct P2P is blocked by NAT
  useEffect(() => {
    const el = relayAudioRef.current;
    if (!el || isLocalPreview) return;
    if (!relayAudioUrl) {
      el.pause();
      el.removeAttribute('src');
      el.load();
      return;
    }

    el.src = relayAudioUrl;
    el.volume = Math.min(1, Math.max(0, volumePercent / 100));
    el.play().catch(() => {
      setAutoplayBlocked(true);
    });
  }, [relayAudioUrl, isLocalPreview]);

  // Play direct WebRTC stream (muted when relay fallback is active so it doesn't double-play)
  useEffect(() => {
    if (!stream) {
      setHasVideo(false);
      if (!relayAudioUrl) setAutoplayBlocked(false);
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
    if (!isLocalPreview && audioEl && stream.getAudioTracks().length > 0) {
      audioEl.srcObject = stream;
      audioEl.muted = Boolean(relayAudioUrl);
      audioEl.volume = Math.min(1, Math.max(0, volumePercent / 100));
      audioEl.play().catch(() => {
        setAutoplayBlocked(true);
      });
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
  }, [stream, isLocalPreview, relayAudioUrl]);

  useEffect(() => {
    if (isLocalPreview) return;
    const vol = Math.min(1, Math.max(0, volumePercent / 100));
    if (audioRef.current) audioRef.current.volume = vol;
    if (relayAudioRef.current) relayAudioRef.current.volume = vol;
  }, [volumePercent, isLocalPreview]);

  const handleUnlockAudio = async () => {
    setAutoplayBlocked(false);
    if (ctxRef.current?.state === 'suspended') {
      await ctxRef.current.resume().catch(() => {});
    }
    if (audioRef.current && audioRef.current.srcObject) {
      await audioRef.current.play().catch(() => {});
    }
    if (relayAudioRef.current && relayAudioRef.current.src) {
      await relayAudioRef.current.play().catch(() => {});
    }
    if (videoRef.current) {
      await videoRef.current.play().catch(() => {});
    }
  };

  const hasIncoming = Boolean(stream || relayAudioUrl);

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
      <audio ref={relayAudioRef} autoPlay playsInline className="hidden" />

      {autoplayBlocked && hasIncoming && !isLocalPreview && (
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
