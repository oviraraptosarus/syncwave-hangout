let capturedStream = null;
let pc = null;
let localAudioCtx = null;
let localSource = null;
let pendingCandidates = [];

function stopStreamOnly() {
  if (localSource) {
    localSource.disconnect();
    localSource = null;
  }
  if (capturedStream) {
    capturedStream.getTracks().forEach((t) => t.stop());
    capturedStream = null;
  }
}

function stopAll() {
  stopStreamOnly();
  pendingCandidates = [];
  if (pc) {
    pc.close();
    pc = null;
  }
  if (localAudioCtx) {
    localAudioCtx.close().catch(() => {});
    localAudioCtx = null;
  }
}

function forceStereoMusicOpus(sdp) {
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

async function getTabMediaStream(streamId, includeVideo) {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId,
        googEchoCancellation: false,
        googAutoGainControl: false,
        googNoiseSuppression: false,
        googHighpassFilter: false,
      },
    },
    video: includeVideo
      ? {
          mandatory: {
            chromeMediaSource: 'tab',
            chromeMediaSourceId: streamId,
            maxWidth: 1280,
            maxHeight: 720,
            maxFrameRate: 30,
          },
        }
      : false,
  });
}

function attachLocalAudioAndWatcher(stream) {
  stopStreamOnly();
  capturedStream = stream;

  if (stream.getAudioTracks().length > 0) {
    if (!localAudioCtx || localAudioCtx.state === 'closed') {
      localAudioCtx = new AudioContext();
    }
    if (localAudioCtx.state === 'suspended') {
      localAudioCtx.resume().catch(() => {});
    }
    localSource = localAudioCtx.createMediaStreamSource(stream);
    localSource.connect(localAudioCtx.destination);
  }

  const primaryTrack = stream.getAudioTracks()[0] || stream.getVideoTracks()[0];
  if (primaryTrack) {
    primaryTrack.onended = () => {
      chrome.runtime.sendMessage({ type: 'OFFSCREEN_TRACK_ENDED' }).catch(() => {});
    };
  }
}

async function startCapture(streamId, tabTitle, includeVideo) {
  stopAll();
  const stream = await getTabMediaStream(streamId, includeVideo);
  attachLocalAudioAndWatcher(stream);

  pc = new RTCPeerConnection();
  stream.getTracks().forEach((track) => pc.addTrack(track, stream));

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      chrome.runtime.sendMessage({
        target: 'syncwave-tab',
        payload: { type: 'SYNCWAVE_EXT_ICE', candidate: e.candidate.toJSON() },
      });
    }
  };

  const offer = await pc.createOffer();
  offer.sdp = forceStereoMusicOpus(offer.sdp);
  await pc.setLocalDescription(offer);

  chrome.runtime.sendMessage({
    target: 'syncwave-tab',
    payload: {
      type: 'SYNCWAVE_EXT_OFFER',
      sdp: offer.sdp,
      tabTitle,
    },
  });
}

async function replaceStream(streamId, tabTitle, includeVideo) {
  if (!pc || pc.connectionState === 'closed' || pc.connectionState === 'failed') {
    return startCapture(streamId, tabTitle, includeVideo);
  }

  const stream = await getTabMediaStream(streamId, includeVideo);
  attachLocalAudioAndWatcher(stream);

  const newAudio = stream.getAudioTracks()[0];
  const newVideo = stream.getVideoTracks()[0];

  const audioSender = pc.getSenders().find((s) => s.track?.kind === 'audio');
  const videoSender = pc.getSenders().find((s) => s.track?.kind === 'video');

  if (audioSender && newAudio) {
    await audioSender.replaceTrack(newAudio);
  }
  if (videoSender && newVideo) {
    await videoSender.replaceTrack(newVideo);
  }
  if ((!audioSender && newAudio) || (!videoSender && newVideo)) {
    return startCapture(streamId, tabTitle, includeVideo);
  }
}

setInterval(() => {
  if (capturedStream) {
    chrome.runtime.sendMessage({ type: 'KEEPALIVE' }).catch(() => {});
  }
}, 20000);

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'offscreen') return;

  if (msg.type === 'OFFSCREEN_PING') {
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'OFFSCREEN_START') {
    startCapture(msg.streamId, msg.tabTitle, msg.includeVideo)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'OFFSCREEN_REPLACE_STREAM') {
    replaceStream(msg.streamId, msg.tabTitle, msg.includeVideo)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'OFFSCREEN_STOP') {
    stopAll();
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'SYNCWAVE_PAGE_ANSWER' && pc) {
    pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: msg.sdp }))
      .then(async () => {
        for (const cand of pendingCandidates) {
          await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        pendingCandidates = [];
      })
      .catch(() => {});
  } else if (msg.type === 'SYNCWAVE_PAGE_ICE' && msg.candidate) {
    if (pc && pc.remoteDescription) {
      pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
    } else {
      pendingCandidates.push(msg.candidate);
    }
  }
});
