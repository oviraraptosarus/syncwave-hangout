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

const PCM_SAMPLE_RATE = 22050;
const PCM_BUFFER_SIZE = 8192; // ~371ms per chunk (~2.7 msgs/sec) for smooth, low-jitter relay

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
    | 'PCM_RELAY_CHUNK'
    | 'PCM_RELAY_STOP';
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

function int16ToBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToInt16(b64: string): Int16Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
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
  const [activeStreamLabel, setActiveStreamLabel] = useState<string | null>(null);
  const [relayBlocked, setRelayBlocked] = useState(false);
  const [relayActive, setRelayActive] = useState(false);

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
  const activeLabelRef = useRef<string | null>(null);
  const iceFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // PCM Relay Sender refs
  const senderCtxRef = useRef<AudioContext | null>(null);
  const senderProcRef = useRef<ScriptProcessorNode | null>(null);
  const senderSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const isRelayingRef = useRef(false);

  // PCM Relay Receiver refs
  const recvCtxRef = useRef<AudioContext | null>(null);
  const recvGainRef = useRef<GainNode | null>(null);
  const recvNextTimeRef = useRef<number>(0);
  const recvVolumeRef = useRef<number>(1);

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
    isRelayingRef.current = false;
    if (iceFallbackTimerRef.current) {
      clearTimeout(iceFallbackTimerRef.current);
      iceFallbackTimerRef.current = null;
    }
    if (senderProcRef.current) {
      senderProcRef.current.disconnect();
      senderProcRef.current.onaudioprocess = null;
      senderProcRef.current = null;
    }
    if (senderSourceRef.current) {
      senderSourceRef.current.disconnect();
      senderSourceRef.current = null;
    }
    if (senderCtxRef.current) {
      senderCtxRef.current.close().catch(() => {});
      senderCtxRef.current = null;
    }
  }, []);

  const startRelaySender = useCallback(
    (stream: MediaStream) => {
      stopRelaySender();
      if (stream.getAudioTracks().length === 0) return;

      const ctx = new AudioContext({ sampleRate: PCM_SAMPLE_RATE });
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      const source = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(PCM_BUFFER_SIZE, 1, 1);

      // Keep ScriptProcessor active without outputting to speakers on host
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      source.connect(proc);
      proc.connect(silentGain);
      silentGain.connect(ctx.destination);

      senderCtxRef.current = ctx;
      senderSourceRef.current = source;
      senderProcRef.current = proc;
      isRelayingRef.current = true;
      setMediaTransport('relay');

      proc.onaudioprocess = (e) => {
        if (!isRelayingRef.current) return;
        const input = e.inputBuffer.getChannelData(0);
        const int16 = new Int16Array(input.length);
        for (let i = 0; i < input.length; i++) {
          const s = Math.max(-1, Math.min(1, input[i]));
          int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
        publish({ kind: 'PCM_RELAY_CHUNK', payload: int16ToBase64(int16) });
      };
    },
    [publish, stopRelaySender]
  );

  const stopRelayReceiver = useCallback(() => {
    setRelayActive(false);
    setRelayBlocked(false);
    recvNextTimeRef.current = 0;
    if (recvCtxRef.current) {
      recvCtxRef.current.close().catch(() => {});
      recvCtxRef.current = null;
    }
    recvGainRef.current = null;
  }, []);

  const playPcmChunk = useCallback((b64: string) => {
    if (!recvCtxRef.current) {
      const ctx = new AudioContext({ sampleRate: PCM_SAMPLE_RATE });
      const gain = ctx.createGain();
      gain.gain.value = recvVolumeRef.current;
      gain.connect(ctx.destination);
      recvCtxRef.current = ctx;
      recvGainRef.current = gain;
      recvNextTimeRef.current = ctx.currentTime + 0.35;
      setRelayActive(true);
      setMediaTransport('relay');
    }

    const ctx = recvCtxRef.current;
    const gain = recvGainRef.current;
    if (!ctx || !gain) return;

    if (ctx.state === 'suspended') {
      setRelayBlocked(true);
      ctx.resume().then(() => setRelayBlocked(false)).catch(() => {});
      return;
    }
    setRelayBlocked(false);

    const int16 = base64ToInt16(b64);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / 32768;
    }

    const buffer = ctx.createBuffer(1, float32.length, PCM_SAMPLE_RATE);
    buffer.getChannelData(0).set(float32);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(gain);

    const now = ctx.currentTime;
    if (recvNextTimeRef.current < now + 0.02 || recvNextTimeRef.current > now + 1.2) {
      recvNextTimeRef.current = now + 0.35;
    }
    src.start(recvNextTimeRef.current);
    recvNextTimeRef.current += buffer.duration;
  }, []);

  const unlockRelayAudio = useCallback(async () => {
    if (recvCtxRef.current && recvCtxRef.current.state === 'suspended') {
      await recvCtxRef.current.resume().catch(() => {});
    }
    setRelayBlocked(false);
  }, []);

  const setRelayVolume = useCallback((vol0to2: number) => {
    recvVolumeRef.current = vol0to2;
    if (recvGainRef.current) {
      recvGainRef.current.gain.value = vol0to2;
    }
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
      if (!isRelayingRef.current) setMediaTransport('connecting');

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
          stopRelaySender();
          setMediaTransport('p2p');
        } else if (state === 'failed') {
          if (localStreamRef.current && !isRelayingRef.current) {
            startRelaySender(localStreamRef.current);
          }
        }
      };

      if (iceFallbackTimerRef.current) clearTimeout(iceFallbackTimerRef.current);
      iceFallbackTimerRef.current = setTimeout(() => {
        if (
          localStreamRef.current &&
          pc.iceConnectionState !== 'connected' &&
          pc.iceConnectionState !== 'completed' &&
          !isRelayingRef.current
        ) {
          startRelaySender(localStreamRef.current);
        }
      }, 3500);

      const offer = await pc.createOffer();
      if (offer.sdp) offer.sdp = tuneOpusSdp(offer.sdp);
      await pc.setLocalDescription(offer);

      publish({
        kind: 'RTC_OFFER',
        to: peerId,
        payload: { sdp: offer.sdp },
      });
    },
    [closePeerConnection, publish, startRelaySender, stopRelaySender]
  );

  useEffect(() => {
    if (!roomCode) {
      setStatus('idle');
      setPeerCount(0);
      setLatencyMs(null);
      setRemoteStream(null);
      setIsBroadcasting(false);
      setMediaTransport('idle');
      stopRelayReceiver();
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
            sendMessage({ type: 'STREAM_STATUS', active: true, label: activeLabelRef.current || 'Live Stream' }, env.from);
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
            stopRelayReceiver();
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
              stopRelayReceiver();
              closePeerConnection(env.from);
              setMediaTransport('idle');
            }
          }
          onMessageRef.current(msg, env.from);
          return;
        }

        if (env.kind === 'PCM_RELAY_STOP') {
          stopRelayReceiver();
          return;
        }

        if (env.kind === 'PCM_RELAY_CHUNK' && typeof env.payload === 'string') {
          playPcmChunk(env.payload);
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
              stopRelayReceiver();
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
          stopRelayReceiver();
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
      stopRelayReceiver();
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
  }, [roomCode, publish, closePeerConnection, sendMediaOfferToPeer, stopRelaySender, stopRelayReceiver, playPcmChunk, sendMessage]);

  const startMediaStream = useCallback(
    (stream: MediaStream, label?: string) => {
      if (localStreamRef.current === stream) return;
      stopRelaySender();
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      localStreamRef.current = stream;
      activeLabelRef.current = label || 'Live Stream';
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
    publish({ kind: 'PCM_RELAY_STOP' });
    for (const peerId of pcsRef.current.keys()) {
      closePeerConnection(peerId);
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    activeLabelRef.current = null;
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
    relayActive,
    relayBlocked,
    mediaTransport,
    activeStreamLabel,
    isBroadcasting,
    sendMessage,
    startMediaStream,
    stopMediaStream,
    unlockRelayAudio,
    setRelayVolume,
  };
}
