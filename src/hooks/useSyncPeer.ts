import { useCallback, useEffect, useRef, useState } from 'react';
import mqtt, { type MqttClient } from 'mqtt';
import type { SyncMessage } from '../types';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

interface RoomEnvelope {
  from: string;
  to?: string;
  kind: 'HELLO' | 'HEARTBEAT' | 'BYE' | 'APP' | 'RTC_OFFER' | 'RTC_ANSWER' | 'RTC_ICE';
  payload?: unknown;
  sentAt?: number;
}

interface UseSyncPeerOptions {
  roomCode: string | null;
  onMessage: (msg: SyncMessage, peerId: string) => void;
  onPeerConnected?: (peerId: string) => void;
}

function tuneOpusSdp(sdp: string): string {
  return sdp.replace(/a=fmtp:(\d+) (.*)\r?\n/g, (line, pt, params) => {
    if (!sdp.includes(`a=rtpmap:${pt} opus/48000`)) return line;
    const cleaned = params
      .replace(/;?usedtx=\d+/g, '')
      .replace(/;?stereo=\d+/g, '')
      .replace(/;?sprop-stereo=\d+/g, '')
      .replace(/;?maxaveragebitrate=\d+/g, '');
    return `a=fmtp:${pt} ${cleaned};stereo=1;sprop-stereo=1;maxaveragebitrate=160000;useinbandfec=1;minptime=20\r\n`;
  });
}

export function useSyncPeer({ roomCode, onMessage, onPeerConnected }: UseSyncPeerOptions) {
  const [status, setStatus] = useState<'idle' | 'connecting' | 'waiting' | 'connected' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [peerCount, setPeerCount] = useState(0);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [isBroadcasting, setIsBroadcasting] = useState(false);

  const selfIdRef = useRef<string>(
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 14)
  );
  const clientRef = useRef<MqttClient | null>(null);
  const topicRef = useRef<string | null>(null);
  const peersRef = useRef<Map<string, number>>(new Map());
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(null);

  const onMessageRef = useRef(onMessage);
  const onPeerConnectedRef = useRef(onPeerConnected);
  onMessageRef.current = onMessage;
  onPeerConnectedRef.current = onPeerConnected;

  const publish = useCallback((env: Omit<RoomEnvelope, 'from'>) => {
    const client = clientRef.current;
    const topic = topicRef.current;
    if (!client || !client.connected || !topic) return;
    client.publish(topic, JSON.stringify({ ...env, from: selfIdRef.current }), { qos: 0 });
  }, []);

  const sendMessage = useCallback(
    (msg: SyncMessage, targetPeerId?: string) => {
      publish({
        kind: 'APP',
        to: targetPeerId,
        payload: msg,
        sentAt: Date.now(),
      });
    },
    [publish]
  );

  const closePeerConnection = useCallback((peerId: string) => {
    const pc = pcsRef.current.get(peerId);
    if (pc) {
      pc.close();
      pcsRef.current.delete(peerId);
    }
    pendingIceRef.current.delete(peerId);
  }, []);

  const sendMediaOfferToPeer = useCallback(
    async (peerId: string, stream: MediaStream) => {
      closePeerConnection(peerId);
      const pc = new RTCPeerConnection(RTC_CONFIG);
      pcsRef.current.set(peerId, pc);

      stream.getTracks().forEach((track) => {
        const sender = pc.addTrack(track, stream);
        if (track.kind === 'audio') {
          const params = sender.getParameters();
          if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
          params.encodings[0].maxBitrate = 160000;
          sender.setParameters(params).catch(() => {});
        }
      });

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          publish({ kind: 'RTC_ICE', to: peerId, payload: e.candidate.toJSON() });
        }
      };

      const offer = await pc.createOffer();
      if (offer.sdp) offer.sdp = tuneOpusSdp(offer.sdp);
      await pc.setLocalDescription(offer);

      publish({
        kind: 'RTC_OFFER',
        to: peerId,
        payload: { sdp: offer.sdp },
      });
    },
    [closePeerConnection, publish]
  );

  useEffect(() => {
    if (!roomCode) {
      setStatus('idle');
      setPeerCount(0);
      setLatencyMs(null);
      setRemoteStream(null);
      setIsBroadcasting(false);
      return;
    }

    let cancelled = false;
    let brokerIndex = 0;
    const topic = `syncwave-v3/room/${roomCode.toLowerCase()}`;
    topicRef.current = topic;
    peersRef.current.clear();
    setStatus('connecting');
    setErrorMsg(null);

    const connectBroker = (url: string) => {
      const client = mqtt.connect(url, {
        clientId: `sw_${selfIdRef.current}_${Math.random().toString(16).slice(2, 6)}`,
        clean: true,
        keepalive: 25,
        reconnectPeriod: 2000,
        connectTimeout: 8000,
      });

      clientRef.current = client;

      client.on('connect', () => {
        if (cancelled) return;
        setErrorMsg(null);
        setStatus(peersRef.current.size > 0 ? 'connected' : 'waiting');
        client.subscribe(topic, { qos: 0 }, (err) => {
          if (!err && !cancelled) {
            publish({ kind: 'HELLO', sentAt: Date.now() });
          }
        });
      });

      client.on('error', () => {
        if (cancelled) return;
        if (brokerIndex + 1 < MQTT_BROKERS.length) {
          brokerIndex += 1;
          client.end(true);
          connectBroker(MQTT_BROKERS[brokerIndex]);
        } else {
          setStatus('error');
          setErrorMsg('Could not reach room relay. Check your internet connection.');
        }
      });

      client.on('message', async (_t, rawPayload) => {
        if (cancelled) return;
        let env: RoomEnvelope;
        try {
          env = JSON.parse(rawPayload.toString()) as RoomEnvelope;
        } catch {
          return;
        }

        if (!env.from || env.from === selfIdRef.current) return;
        if (env.to && env.to !== selfIdRef.current) return;

        // Track peer presence on any message
        const isNewPeer = !peersRef.current.has(env.from);
        peersRef.current.set(env.from, Date.now());

        if (isNewPeer && env.kind !== 'BYE') {
          setPeerCount(peersRef.current.size);
          setStatus('connected');
          onPeerConnectedRef.current?.(env.from);

          if (localStreamRef.current) {
            sendMediaOfferToPeer(env.from, localStreamRef.current).catch(() => {});
          }
        }

        if (env.kind === 'HELLO') {
          publish({ kind: 'HEARTBEAT', to: env.from, sentAt: env.sentAt });
          return;
        }

        if (env.kind === 'HEARTBEAT') {
          if (env.to === selfIdRef.current && env.sentAt) {
            setLatencyMs(Math.max(1, Math.round((Date.now() - env.sentAt) / 2)));
          }
          return;
        }

        if (env.kind === 'BYE') {
          peersRef.current.delete(env.from);
          closePeerConnection(env.from);
          const count = peersRef.current.size;
          setPeerCount(count);
          if (count === 0) {
            setStatus('waiting');
            setLatencyMs(null);
            setRemoteStream(null);
          }
          return;
        }

        if (env.kind === 'APP' && env.payload) {
          onMessageRef.current(env.payload as SyncMessage, env.from);
          return;
        }

        if (env.kind === 'RTC_OFFER') {
          const data = env.payload as { sdp?: string };
          if (!data?.sdp) return;

          closePeerConnection(env.from);
          const pc = new RTCPeerConnection(RTC_CONFIG);
          pcsRef.current.set(env.from, pc);
          const assembledStream = new MediaStream();

          pc.onicecandidate = (e) => {
            if (e.candidate) {
              publish({ kind: 'RTC_ICE', to: env.from, payload: e.candidate.toJSON() });
            }
          };

          pc.ontrack = (e) => {
            const stream = e.streams[0] || assembledStream;
            if (!e.streams[0]) {
              assembledStream.addTrack(e.track);
            }
            setRemoteStream(stream);
          };

          await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: data.sdp }));
          const queued = pendingIceRef.current.get(env.from) || [];
          for (const cand of queued) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
          pendingIceRef.current.delete(env.from);

          const answer = await pc.createAnswer();
          if (answer.sdp) answer.sdp = tuneOpusSdp(answer.sdp);
          await pc.setLocalDescription(answer);

          publish({ kind: 'RTC_ANSWER', to: env.from, payload: { sdp: answer.sdp } });
          return;
        }

        if (env.kind === 'RTC_ANSWER') {
          const data = env.payload as { sdp?: string };
          const pc = pcsRef.current.get(env.from);
          if (pc && data?.sdp) {
            await pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: data.sdp })).catch(() => {});
            const queued = pendingIceRef.current.get(env.from) || [];
            for (const cand of queued) {
              await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
            }
            pendingIceRef.current.delete(env.from);
          }
          return;
        }

        if (env.kind === 'RTC_ICE' && env.payload) {
          const cand = env.payload as RTCIceCandidateInit;
          const pc = pcsRef.current.get(env.from);
          if (pc && pc.remoteDescription) {
            pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          } else {
            const list = pendingIceRef.current.get(env.from) || [];
            list.push(cand);
            pendingIceRef.current.set(env.from, list);
          }
        }
      });
    };

    connectBroker(MQTT_BROKERS[0]);

    const heartbeatTimer = setInterval(() => {
      const now = Date.now();
      publish({ kind: 'HEARTBEAT', sentAt: now });

      let removed = false;
      for (const [peerId, lastSeen] of peersRef.current.entries()) {
        if (now - lastSeen > 15000) {
          peersRef.current.delete(peerId);
          closePeerConnection(peerId);
          removed = true;
        }
      }
      if (removed) {
        const count = peersRef.current.size;
        setPeerCount(count);
        if (count === 0) {
          setStatus('waiting');
          setLatencyMs(null);
          setRemoteStream(null);
        }
      }
    }, 4500);

    const handleBeforeUnload = () => {
      publish({ kind: 'BYE' });
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      cancelled = true;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      clearInterval(heartbeatTimer);
      publish({ kind: 'BYE' });

      for (const peerId of pcsRef.current.keys()) {
        closePeerConnection(peerId);
      }
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      clientRef.current?.end(true);
      clientRef.current = null;
      topicRef.current = null;
      peersRef.current.clear();
      setPeerCount(0);
      setLatencyMs(null);
      setLocalStream(null);
      setRemoteStream(null);
      setIsBroadcasting(false);
    };
  }, [roomCode, publish, closePeerConnection, sendMediaOfferToPeer]);

  const startMediaStream = useCallback(
    (stream: MediaStream, label?: string) => {
      if (localStreamRef.current === stream) return;
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      localStreamRef.current = stream;
      setLocalStream(stream);
      setIsBroadcasting(true);

      for (const peerId of peersRef.current.keys()) {
        sendMediaOfferToPeer(peerId, stream).catch(() => {});
      }
      sendMessage({ type: 'STREAM_STATUS', active: true, label });
    },
    [sendMediaOfferToPeer, sendMessage]
  );

  const stopMediaStream = useCallback(() => {
    for (const peerId of pcsRef.current.keys()) {
      closePeerConnection(peerId);
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    setLocalStream(null);
    setIsBroadcasting(false);
    sendMessage({ type: 'STREAM_STATUS', active: false });
  }, [closePeerConnection, sendMessage]);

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
