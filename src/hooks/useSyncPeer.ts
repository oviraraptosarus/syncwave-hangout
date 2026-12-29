import { useCallback, useEffect, useRef, useState } from 'react';
import { joinRoom } from 'trystero';
import type { Room } from 'trystero';
import type { SyncMessage } from '../types';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
  ],
};

interface UseSyncPeerOptions {
  roomCode: string | null;
  onMessage: (msg: SyncMessage, peerId: string) => void;
  onPeerConnected?: (peerId: string) => void;
}

export function useSyncPeer({ roomCode, onMessage, onPeerConnected }: UseSyncPeerOptions) {
  const [status, setStatus] = useState<'idle' | 'connecting' | 'waiting' | 'connected' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [peerCount, setPeerCount] = useState(0);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [isBroadcasting, setIsBroadcasting] = useState(false);

  const roomRef = useRef<Room | null>(null);
  const sendActionRef = useRef<((data: SyncMessage, targetPeerId?: string) => void) | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef<Set<string>>(new Set());

  const onMessageRef = useRef(onMessage);
  const onPeerConnectedRef = useRef(onPeerConnected);
  onMessageRef.current = onMessage;
  onPeerConnectedRef.current = onPeerConnected;

  const sendMessage = useCallback((msg: SyncMessage, targetPeerId?: string) => {
    if (!sendActionRef.current) return;
    try {
      sendActionRef.current(msg, targetPeerId);
    } catch {
      // Ignore transient send errors during disconnect
    }
  }, []);

  useEffect(() => {
    if (!roomCode) {
      setStatus('idle');
      setPeerCount(0);
      setLatencyMs(null);
      setRemoteStream(null);
      setIsBroadcasting(false);
      return;
    }

    setStatus('waiting');
    setErrorMsg(null);
    peersRef.current.clear();

    let room: Room;
    try {
      room = joinRoom(
        {
          appId: 'syncwave-hangout-v2',
          rtcConfig: RTC_CONFIG,
        },
        `room-${roomCode.toLowerCase()}`
      );
    } catch (err) {
      setStatus('error');
      setErrorMsg(err instanceof Error ? err.message : 'Could not join P2P room');
      return;
    }

    roomRef.current = room;

    const syncAction = room.makeAction<SyncMessage>('sync');
    sendActionRef.current = (data, targetPeerId) => {
      syncAction.send(data, targetPeerId ? { target: targetPeerId } : undefined).catch(() => {});
    };

    syncAction.onMessage((msg, { peerId }) => {
      if (msg.type === 'PING') {
        syncAction.send({ type: 'PONG', sentAt: msg.sentAt }, { target: peerId }).catch(() => {});
        return;
      }
      if (msg.type === 'PONG') {
        setLatencyMs(Math.max(1, Math.round((Date.now() - msg.sentAt) / 2)));
        return;
      }
      onMessageRef.current(msg, peerId);
    });

    room.onPeerJoin(({ peerId }) => {
      peersRef.current.add(peerId);
      setPeerCount(peersRef.current.size);
      setStatus('connected');
      setErrorMsg(null);
      onPeerConnectedRef.current?.(peerId);

      if (localStreamRef.current) {
        try {
          room.addStream(localStreamRef.current, { target: peerId });
        } catch {
          // Stream may already be attached
        }
      }
    });

    room.onPeerLeave(({ peerId }) => {
      peersRef.current.delete(peerId);
      const count = peersRef.current.size;
      setPeerCount(count);
      if (count === 0) {
        setStatus('waiting');
        setLatencyMs(null);
        setRemoteStream(null);
      }
    });

    room.onPeerStream((stream) => {
      setRemoteStream(stream);
    });

    const pingInterval = setInterval(() => {
      if (peersRef.current.size > 0) {
        syncAction.send({ type: 'PING', sentAt: Date.now() }).catch(() => {});
      }
    }, 4000);

    return () => {
      clearInterval(pingInterval);
      if (localStreamRef.current) {
        try {
          room.removeStream(localStreamRef.current);
        } catch {
          // ignore
        }
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      room.leave();
      roomRef.current = null;
      sendActionRef.current = null;
      peersRef.current.clear();
      setPeerCount(0);
      setLatencyMs(null);
      setRemoteStream(null);
      setIsBroadcasting(false);
    };
  }, [roomCode]);

  const startMediaStream = useCallback(
    (stream: MediaStream, label?: string) => {
      if (localStreamRef.current === stream) {
        return;
      }
      if (roomRef.current && localStreamRef.current) {
        try {
          roomRef.current.removeStream(localStreamRef.current);
        } catch {
          // ignore
        }
        localStreamRef.current.getTracks().forEach((t) => t.stop());
      }

      localStreamRef.current = stream;
      setLocalStream(stream);
      setIsBroadcasting(true);

      if (roomRef.current) {
        roomRef.current.addStream(stream);
        // Boost WebRTC audio sender bitrate to 320kbps stereo music quality
        setTimeout(() => {
          if (!roomRef.current) return;
          const peers = roomRef.current.getPeers();
          for (const info of Object.values(peers)) {
            const pc = info.connection;
            if (!pc) continue;
            for (const sender of pc.getSenders()) {
              if (sender.track?.kind === 'audio') {
                const params = sender.getParameters();
                if (!params.encodings || params.encodings.length === 0) {
                  params.encodings = [{}];
                }
                params.encodings[0].maxBitrate = 160000;
                sender.setParameters(params).catch(() => {});
              }
            }
          }
        }, 300);
      }
      sendMessage({ type: 'STREAM_STATUS', active: true, label });
    },
    [sendMessage]
  );

  const stopMediaStream = useCallback(() => {
    if (roomRef.current && localStreamRef.current) {
      try {
        roomRef.current.removeStream(localStreamRef.current);
      } catch {
        // ignore
      }
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    setLocalStream(null);
    setIsBroadcasting(false);
    sendMessage({ type: 'STREAM_STATUS', active: false });
  }, [sendMessage]);

  return {
    status,
    errorMsg,
    latencyMs,
    peerCount,
    localStream,
    remoteStream,
    isBroadcasting,
    sendMessage,
    startMediaStream,
    stopMediaStream,
  };
}
