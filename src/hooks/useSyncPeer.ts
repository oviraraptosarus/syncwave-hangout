import { useCallback, useEffect, useRef, useState } from 'react';
import Peer from 'peerjs';
import type { DataConnection, MediaConnection } from 'peerjs';
import type { SyncMessage } from '../types';

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

interface UseSyncPeerOptions {
  roomCode: string | null;
  isHost: boolean;
  onMessage: (msg: SyncMessage, peerId: string) => void;
  onPeerConnected?: (peerId: string) => void;
}

export function useSyncPeer({ roomCode, isHost, onMessage, onPeerConnected }: UseSyncPeerOptions) {
  const [status, setStatus] = useState<'idle' | 'connecting' | 'waiting' | 'connected' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [peerCount, setPeerCount] = useState(0);
  const [remoteAudioStream, setRemoteAudioStream] = useState<MediaStream | null>(null);
  const [isBroadcastingAudio, setIsBroadcastingAudio] = useState(false);

  const peerRef = useRef<Peer | null>(null);
  const connsRef = useRef<Map<string, DataConnection>>(new Map());
  const mediaCallsRef = useRef<Map<string, MediaConnection>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(null);
  const onMessageRef = useRef(onMessage);
  const onPeerConnectedRef = useRef(onPeerConnected);

  onMessageRef.current = onMessage;
  onPeerConnectedRef.current = onPeerConnected;

  const sendMessage = useCallback((msg: SyncMessage) => {
    for (const conn of connsRef.current.values()) {
      if (conn.open) {
        conn.send(msg);
      }
    }
  }, []);

  const attachDataConnection = useCallback((conn: DataConnection) => {
    conn.on('open', () => {
      connsRef.current.set(conn.peer, conn);
      setPeerCount(connsRef.current.size);
      setStatus('connected');
      setErrorMsg(null);
      onPeerConnectedRef.current?.(conn.peer);

      // If we are currently broadcasting audio, call the newly joined peer too
      if (localStreamRef.current && peerRef.current) {
        const call = peerRef.current.call(conn.peer, localStreamRef.current);
        if (call) {
          mediaCallsRef.current.set(conn.peer, call);
        }
      }
    });

    conn.on('data', (raw) => {
      const msg = raw as SyncMessage;
      if (msg.type === 'PING') {
        if (conn.open) conn.send({ type: 'PONG', sentAt: msg.sentAt } satisfies SyncMessage);
        return;
      }
      if (msg.type === 'PONG') {
        setLatencyMs(Math.max(1, Math.round((Date.now() - msg.sentAt) / 2)));
        return;
      }
      onMessageRef.current(msg, conn.peer);
    });

    const handleDisconnect = () => {
      connsRef.current.delete(conn.peer);
      setPeerCount(connsRef.current.size);
      if (connsRef.current.size === 0) {
        setStatus('waiting');
        setLatencyMs(null);
      }
    };

    conn.on('close', handleDisconnect);
    conn.on('error', handleDisconnect);
  }, []);

  useEffect(() => {
    if (!roomCode) {
      setStatus('idle');
      return;
    }

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const hostPeerId = `syncwave-room-${roomCode.toLowerCase()}`;

    setStatus('connecting');
    setErrorMsg(null);

    const peer = isHost
      ? new Peer(hostPeerId, { config: { iceServers: ICE_SERVERS } })
      : new Peer({ config: { iceServers: ICE_SERVERS } });

    peerRef.current = peer;

    peer.on('open', () => {
      if (cancelled) return;
      if (isHost) {
        setStatus('waiting');
      } else {
        const conn = peer.connect(hostPeerId, { reliable: true });
        attachDataConnection(conn);
      }
    });

    peer.on('connection', (conn) => {
      if (cancelled) return;
      attachDataConnection(conn);
    });

    peer.on('call', (call) => {
      if (cancelled) return;
      call.answer(); // Receive-only for listener
      call.on('stream', (stream) => {
        setRemoteAudioStream(stream);
      });
      call.on('close', () => {
        setRemoteAudioStream(null);
      });
    });

    peer.on('error', (err) => {
      if (cancelled) return;
      if (!isHost && err.type === 'peer-unavailable') {
        setStatus('connecting');
        setErrorMsg('Waiting for host room to come online...');
        retryTimer = setTimeout(() => {
          if (!cancelled && peerRef.current && !peerRef.current.destroyed) {
            const conn = peerRef.current.connect(hostPeerId, { reliable: true });
            attachDataConnection(conn);
          }
        }, 2000);
        return;
      }
      if (err.type === 'unavailable-id') {
        setErrorMsg('Room code already active. Try joining instead or create a new code.');
      } else {
        setErrorMsg(err.message || 'Connection error');
      }
      setStatus('error');
    });

    const pingInterval = setInterval(() => {
      if (connsRef.current.size > 0) {
        sendMessage({ type: 'PING', sentAt: Date.now() });
      }
    }, 4000);

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      clearInterval(pingInterval);
      for (const call of mediaCallsRef.current.values()) call.close();
      mediaCallsRef.current.clear();
      for (const conn of connsRef.current.values()) conn.close();
      connsRef.current.clear();
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      peer.destroy();
      peerRef.current = null;
      setPeerCount(0);
      setLatencyMs(null);
      setRemoteAudioStream(null);
      setIsBroadcastingAudio(false);
    };
  }, [roomCode, isHost, attachDataConnection, sendMessage]);

  const startAudioStream = useCallback((stream: MediaStream, label?: string) => {
    localStreamRef.current = stream;
    setIsBroadcastingAudio(true);
    if (peerRef.current) {
      for (const peerId of connsRef.current.keys()) {
        const existing = mediaCallsRef.current.get(peerId);
        if (existing) existing.close();
        const call = peerRef.current.call(peerId, stream);
        if (call) mediaCallsRef.current.set(peerId, call);
      }
    }
    sendMessage({ type: 'STREAM_STATUS', active: true, label });
  }, [sendMessage]);

  const stopAudioStream = useCallback(() => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    for (const call of mediaCallsRef.current.values()) {
      call.close();
    }
    mediaCallsRef.current.clear();
    setIsBroadcastingAudio(false);
    sendMessage({ type: 'STREAM_STATUS', active: false });
  }, [sendMessage]);

  return {
    status,
    errorMsg,
    latencyMs,
    peerCount,
    remoteAudioStream,
    isBroadcastingAudio,
    sendMessage,
    startAudioStream,
    stopAudioStream,
  };
}
