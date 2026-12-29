export interface Track {
  id: string;
  videoId: string;
  title: string;
  author: string;
  duration: string;
  seconds: number;
  thumbnail: string;
  source: 'youtube' | 'spotify';
  spotifyUrl?: string;
  addedBy?: string;
}

export interface PlaybackState {
  currentTrack: Track | null;
  isPlaying: boolean;
  currentTime: number;
  updatedAt: number;
}

export interface ChatMessage {
  id: string;
  sender: string;
  text: string;
  timestamp: number;
  type: 'chat' | 'system' | 'reaction';
}

export type SyncMessage =
  | { type: 'SYNC_STATE'; playback: PlaybackState; queue: Track[] }
  | { type: 'PLAY'; currentTime: number; updatedAt: number }
  | { type: 'PAUSE'; currentTime: number; updatedAt: number }
  | { type: 'SEEK'; currentTime: number; updatedAt: number }
  | { type: 'SET_TRACK'; track: Track; updatedAt: number }
  | { type: 'QUEUE_UPDATE'; queue: Track[] }
  | { type: 'CHAT'; message: ChatMessage }
  | { type: 'STREAM_STATUS'; active: boolean; label?: string }
  | { type: 'PING'; sentAt: number }
  | { type: 'PONG'; sentAt: number };
