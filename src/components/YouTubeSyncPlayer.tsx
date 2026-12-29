import { useEffect, useRef } from 'react';
import type { PlaybackState } from '../types';

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: {
          height?: string | number;
          width?: string | number;
          videoId?: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: (event: { target: YTPlayer }) => void;
            onStateChange?: (event: { data: number; target: YTPlayer }) => void;
          };
        }
      ) => YTPlayer;
      PlayerState?: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface YTPlayer {
  loadVideoById: (videoId: string, startSeconds?: number) => void;
  cueVideoById: (videoId: string, startSeconds?: number) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  getCurrentTime: () => number;
  getPlayerState: () => number;
  setVolume: (volume: number) => void;
  destroy: () => void;
}

interface YouTubeSyncPlayerProps {
  playback: PlaybackState;
  volume: number; // 0-100
  onLocalPlay: (currentTime: number) => void;
  onLocalPause: (currentTime: number) => void;
  onTrackEnded: () => void;
}

let ytApiPromise: Promise<void> | null = null;

function loadYouTubeAPI(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise((resolve) => {
    const existing = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    window.onYouTubeIframeAPIReady = () => resolve();
    if (!existing) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(tag);
    }
  });
  return ytApiPromise;
}

export function YouTubeSyncPlayer({
  playback,
  volume,
  onLocalPlay,
  onLocalPause,
  onTrackEnded,
}: YouTubeSyncPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayer | null>(null);
  const readyRef = useRef(false);
  const currentVideoIdRef = useRef<string | null>(null);
  const ignoreEventsUntilRef = useRef<number>(0);

  const callbacksRef = useRef({ onLocalPlay, onLocalPause, onTrackEnded });
  callbacksRef.current = { onLocalPlay, onLocalPause, onTrackEnded };

  // Initialize YT Player once
  useEffect(() => {
    let mounted = true;

    loadYouTubeAPI().then(() => {
      if (!mounted || !containerRef.current || !window.YT?.Player) return;

      playerRef.current = new window.YT.Player(containerRef.current, {
        width: '100%',
        height: '100%',
        videoId: playback.currentTrack?.videoId || '',
        playerVars: {
          autoplay: 0,
          controls: 1,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
        },
        events: {
          onReady: (e) => {
            readyRef.current = true;
            e.target.setVolume(Math.min(100, Math.max(0, volume)));
            if (playback.currentTrack?.videoId) {
              currentVideoIdRef.current = playback.currentTrack.videoId;
              const elapsed = playback.isPlaying ? (Date.now() - playback.updatedAt) / 1000 : 0;
              const targetTime = Math.max(0, playback.currentTime + elapsed);
              ignoreEventsUntilRef.current = Date.now() + 900;
              if (playback.isPlaying) {
                e.target.loadVideoById(playback.currentTrack.videoId, targetTime);
              } else {
                e.target.cueVideoById(playback.currentTrack.videoId, targetTime);
              }
            }
          },
          onStateChange: (e) => {
            const state = e.data;
            if (state === 0) {
              callbacksRef.current.onTrackEnded();
              return;
            }
            if (Date.now() < ignoreEventsUntilRef.current) return;

            const time = e.target.getCurrentTime();
            if (state === 1) {
              callbacksRef.current.onLocalPlay(time);
            } else if (state === 2) {
              callbacksRef.current.onLocalPause(time);
            }
          },
        },
      });
    });

    return () => {
      mounted = false;
      readyRef.current = false;
      playerRef.current?.destroy();
      playerRef.current = null;
    };
  }, []);

  // Apply volume updates immediately
  useEffect(() => {
    if (readyRef.current && playerRef.current) {
      playerRef.current.setVolume(Math.min(100, Math.max(0, volume)));
    }
  }, [volume]);

  // Apply remote playback state changes
  useEffect(() => {
    const player = playerRef.current;
    if (!readyRef.current || !player || !playback.currentTrack) return;

    const elapsed = playback.isPlaying ? (Date.now() - playback.updatedAt) / 1000 : 0;
    const expectedTime = Math.max(0, playback.currentTime + elapsed);

    ignoreEventsUntilRef.current = Date.now() + 900;

    if (currentVideoIdRef.current !== playback.currentTrack.videoId) {
      currentVideoIdRef.current = playback.currentTrack.videoId;
      if (playback.isPlaying) {
        player.loadVideoById(playback.currentTrack.videoId, expectedTime);
      } else {
        player.cueVideoById(playback.currentTrack.videoId, expectedTime);
      }
      return;
    }

    const localTime = player.getCurrentTime();
    if (Math.abs(localTime - expectedTime) > 0.75) {
      player.seekTo(expectedTime, true);
    }

    const ytState = player.getPlayerState();
    if (playback.isPlaying && ytState !== 1 && ytState !== 3) {
      player.playVideo();
    } else if (!playback.isPlaying && ytState === 1) {
      player.pauseVideo();
    }
  }, [playback]);

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-zinc-800 bg-black shadow-2xl">
      <div ref={containerRef} className="h-full w-full" />
      {!playback.currentTrack && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-zinc-950/90 p-6 text-center">
          <p className="text-base font-medium text-zinc-200">No track playing yet</p>
          <p className="mt-1 text-xs text-zinc-400">
            Search YouTube or paste a YouTube / Spotify link below to start listening together.
          </p>
        </div>
      )}
    </div>
  );
}
