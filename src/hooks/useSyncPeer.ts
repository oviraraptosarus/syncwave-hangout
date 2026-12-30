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
  kind:
    | 'HELLO'
    | 'HEARTBEAT'
    | 'BYE'
    | 'APP'
    | 'RTC_OFFER'
    | 'RTC_ANSWER'
    | 'RTC_ICE'
    | 'AUDIO_RELAY_START'
    | 'AUDIO_RELAY_CHUNK'
    | 'AUDIO_RELAY_STOP';
  payload?: unknown;
  sentAt?: number;
}

export type MediaTransportState = 'idle' | 'connecting' | 'p2p' | 'relay';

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

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function useSyncPeer({ roomCode, onMessage, onPeerConnected }: UseSyncPeerOptions) {
  const [status, setStatus] = useState<'idle' | 'connecting' | 'waiting' | 'connected' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [peerCount, setPeerCount] = useState(0);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const [mediaTransport, setMediaTransport] = useState<MediaTransportState>('idle');
  const [relayAudioUrl, setRelayAudioUrl] = useState<string | null>(null);
  const [activeStreamLabel, setActiveStreamLabel] = useState<string | null>(null);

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
  const relayRecorderRef = useRef<MediaRecorder | null>(null);
  const iceFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Receiver MediaSource state for WSS audio relay fallback
  const mediaSourceRef = useRef<MediaSource | null>(null);
  const sourceBufferRef = useRef<SourceBuffer | null>(null);
  const chunkQueueRef = useRef<Uint8Array[]>([]);
  const relayUrlRef = useRef<string | null>(null);

  const pumpRelayQueue = useCallback(() => {
    const sb = sourceBufferRef.current;
    const ms = mediaSourceRef.current;
    if (!sb || !ms || ms.readyState !== 'open' || sb.updating) return;
    const next = chunkQueueRef.current.shift();
    if (next) {
      try {
        sb.appendBuffer(next as unknown as BufferSource);
      } catch {
        // Drop malformed/stale chunk and continue pumping
        setTimeout(pumpRelayQueue, 20);
      }
    }
  }, []);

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

  const stopRelaySender = useCallback(() => {
    if (iceFallbackTimerRef.current) {
      clearTimeout(iceFallbackTimerRef.current);
      iceFallbackTimerRef.current = null;
    }
    if (relayRecorderRef.current) {
      try {
        if (relayRecorderRef.current.state !== 'inactive') {
          relayRecorderRef.current.stop();
        }
      } catch {
        // ignore
      }
      relayRecorderRef.current = null;
    }
  }, []);

  const startRelaySender = useCallback(
    (stream: MediaStream) => {
      stopRelaySender();
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) return;
      if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
        return;
      }

      const audioOnly = new MediaStream(audioTracks);
      const recorder = new MediaRecorder(audioOnly, {
        mimeType: 'audio/webm;codecs=opus',
        audioBitsPerSecond: 96000,
      });
      relayRecorderRef.current = recorder;
      setMediaTransport('relay');
      publish({ kind: 'AUDIO_RELAY_START' });

      recorder.ondataavailable = async (e) => {
        if (!e.data || e.data.size === 0) return;
        const buf = await e.data.arrayBuffer();
        publish({ kind: 'AUDIO_RELAY_CHUNK', payload: arrayBufferToBase64(buf) });
      };

      recorder.start(250);
    },
    [publish, stopRelaySender]
  );

  const cleanupRelayReceiver = useCallback(() => {
    chunkQueueRef.current = [];
    sourceBufferRef.current = null;
    if (mediaSourceRef.current && mediaSourceRef.current.readyState === 'open') {
      try {
        mediaSourceRef.current.endOfStream();
      } catch {
        // ignore
      }
    }
    mediaSourceRef.current = null;
    if (relayUrlRef.current) {
      URL.revokeObjectURL(relayUrlRef.current);
      relayUrlRef.current = null;
    }
    setRelayAudioUrl(null);
  }, []);

  const initRelayReceiver = useCallback(() => {
    cleanupRelayReceiver();
    if (typeof MediaSource === 'undefined' || !MediaSource.isTypeSupported('audio/webm;codecs=opus')) {
      return;
    }

    const ms = new MediaSource();
    mediaSourceRef.current = ms;
    const url = URL.createObjectURL(ms);
    relayUrlRef.current = url;
    setRelayAudioUrl(url);
    setMediaTransport('relay');

    ms.addEventListener('sourceopen', () => {
      try {
        const sb = ms.addSourceBuffer('audio/webm;codecs=opus');
        sourceBufferRef.current = sb;
        sb.mode = 'sequence';
        sb.addEventListener('updateend', pumpRelayQueue);
        pumpRelayQueue();
      } catch {
        // ignore
      }
    });
  }, [cleanupRelayReceiver, pumpRelayQueue]);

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
      setMediaTransport('connecting');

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

      pc.oniceconnectionstatechange = () => {
        const state = pc.iceConnectionState;
        if (state === 'connected' || state === 'completed') {
          if (iceFallbackTimerRef.current) {
            clearTimeout(iceFallbackTimerRef.current);
            iceFallbackTimerRef.current = null;
          }
          setMediaTransport('p2p');
        } else if (state === 'failed') {
          if (localStreamRef.current && !relayRecorderRef.current) {
            startRelaySender(localStreamRef.current);
          }
        }
      };

      // If direct P2P doesn't connect within 4.5s (symmetric NAT/CGNAT), automatically enable WSS audio relay
      if (iceFallbackTimerRef.current) clearTimeout(iceFallbackTimerRef.current);
      iceFallbackTimerRef.current = setTimeout(() => {
        if (
          localStreamRef.current &&
          pc.iceConnectionState !== 'connected' &&
          pc.iceConnectionState !== 'completed' &&
          !relayRecorderRef.current
        ) {
          startRelaySender(localStreamRef.current);
        }
      }, 4500);

      const offer = await pc.createOffer();
      if (offer.sdp) offer.sdp = tuneOpusSdp(offer.sdp);
      await pc.setLocalDescription(offer);

      publish({
        kind: 'RTC_OFFER',
        to: peerId,
        payload: { sdp: offer.sdp },
      });
    },
    [closePeerConnection, publish, startRelaySender]
  );

  useEffect(() => {
    if (!roomCode) {
      setStatus('idle');
      setPeerCount(0);
      setLatencyMs(null);
      setRemoteStream(null);
      setIsBroadcasting(false);
      setMediaTransport('idle');
      cleanupRelayReceiver();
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

        const isNewPeer = !peersRef.current.has(env.from);
        peersRef.current.set(env.from, Date.now());

        if (isNewPeer && env.kind !== 'BYE') {
          setPeerCount(peersRef.current.size);
          setStatus('connected');
          onPeerConnectedRef.current?.(env.from);

          if (localStreamRef.current) {
            sendMediaOfferToPeer(env.from, localStreamRef.current).catch(() => {});
            sendMessage({ type: 'STREAM_STATUS', active: true, label: activeStreamLabel || 'Live Stream' }, env.from);
            if (relayRecorderRef.current) {
              // Restart relay recorder so the newly joined peer receives chunk #0 (WebM header)
              startRelaySender(localStreamRef.current);
            }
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
            cleanupRelayReceiver();
            setMediaTransport(localStreamRef.current ? 'connecting' : 'idle');
          }
          return;
        }

        if (env.kind === 'APP' && env.payload) {
          const msg = env.payload as SyncMessage;
          if (msg.type === 'STREAM_STATUS') {
            if (msg.active) {
              setActiveStreamLabel(msg.label || 'Live Stream');
            } else {
              setActiveStreamLabel(null);
              setRemoteStream(null);
              cleanupRelayReceiver();
              closePeerConnection(env.from);
              setMediaTransport('idle');
            }
          }
          onMessageRef.current(msg, env.from);
          return;
        }

        if (env.kind === 'AUDIO_RELAY_START') {
          initRelayReceiver();
          return;
        }

        if (env.kind === 'AUDIO_RELAY_STOP') {
          cleanupRelayReceiver();
          return;
        }

        if (env.kind === 'AUDIO_RELAY_CHUNK' && typeof env.payload === 'string') {
          if (!mediaSourceRef.current) {
            initRelayReceiver();
          }
          const bytes = base64ToUint8Array(env.payload);
          chunkQueueRef.current.push(bytes);
          pumpRelayQueue();
          return;
        }

        if (env.kind === 'RTC_OFFER') {
          const data = env.payload as { sdp?: string };
          if (!data?.sdp) return;

          closePeerConnection(env.from);
          setMediaTransport('connecting');
          const pc = new RTCPeerConnection(RTC_CONFIG);
          pcsRef.current.set(env.from, pc);
          const assembledStream = new MediaStream();

          pc.onicecandidate = (e) => {
            if (e.candidate) {
              publish({ kind: 'RTC_ICE', to: env.from, payload: e.candidate.toJSON() });
            }
          };

          pc.oniceconnectionstatechange = () => {
            if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
              setMediaTransport('p2p');
            }
          };

          pc.ontrack = (e) => {
            if (!assembledStream.getTracks().some((t) => t.id === e.track.id)) {
              assembledStream.addTrack(e.track);
            }
            if (e.streams[0]) {
              for (const t of e.streams[0].getTracks()) {
                if (!assembledStream.getTracks().some((existing) => existing.id === t.id)) {
                  assembledStream.addTrack(t);
                }
              }
            }
            // Always pass a fresh MediaStream reference so React updates when audio+video arrive sequentially
            setRemoteStream(new MediaStream(assembledStream.getTracks()));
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
          cleanupRelayReceiver();
          setMediaTransport(localStreamRef.current ? 'connecting' : 'idle');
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
      stopRelaySender();
      cleanupRelayReceiver();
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
      setMediaTransport('idle');
    };
  }, [roomCode, publish, closePeerConnection, sendMediaOfferToPeer, stopRelaySender, cleanupRelayReceiver, initRelayReceiver]);

  const startMediaStream = useCallback(
    (stream: MediaStream, label?: string) => {
      if (localStreamRef.current === stream) return;
      stopRelaySender();
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      localStreamRef.current = stream;
      setLocalStream(stream);
      setIsBroadcasting(true);
      setActiveStreamLabel(label || 'Live Stream');
      setMediaTransport(peersRef.current.size > 0 ? 'connecting' : 'idle');

      for (const peerId of peersRef.current.keys()) {
        sendMediaOfferToPeer(peerId, stream).catch(() => {});
      }
      sendMessage({ type: 'STREAM_STATUS', active: true, label });
    },
    [sendMediaOfferToPeer, sendMessage, stopRelaySender]
  );

  const stopMediaStream = useCallback(() => {
    stopRelaySender();
    publish({ kind: 'AUDIO_RELAY_STOP' });
    for (const peerId of pcsRef.current.keys()) {
      closePeerConnection(peerId);
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    setLocalStream(null);
    setIsBroadcasting(false);
    setActiveStreamLabel(null);
    setMediaTransport('idle');
    sendMessage({ type: 'STREAM_STATUS', active: false });
  }, [closePeerConnection, publish, sendMessage, stopRelaySender]);

  return {
    status,
    errorMsg,
    latencyMs,
    peerCount,
    localStream,
    remoteStream,
    relayAudioUrl,
    mediaTransport,
    activeStreamLabel,
    isBroadcasting,
    sendMessage,
    startMediaStream,
    stopMediaStream,
  };
}
