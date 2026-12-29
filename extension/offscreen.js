let capturedStream = null;
let pc = null;
let localAudioCtx = null;
let localSource = null;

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
  if (pc) {
    pc.close();
    pc = null;
  }
  if (localAudioCtx) {
    localAudioCtx.close().catch(() => {});
    localAudioCtx = null;
  }
}

async function getTabMediaStream(streamId) {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });
}

function attachLocalAudioAndWatcher(stream) {
  stopStreamOnly();
  capturedStream = stream;

  if (!localAudioCtx || localAudioCtx.state === 'closed') {
    localAudioCtx = new AudioContext();
  }
  localSource = localAudioCtx.createMediaStreamSource(stream);
  localSource.connect(localAudioCtx.destination);

  const track = stream.getAudioTracks()[0];
  if (track) {
    track.onended = () => {
      chrome.runtime.sendMessage({ type: 'OFFSCREEN_TRACK_ENDED' }).catch(() => {});
    };
  }
}

async function startCapture(streamId, tabTitle) {
  stopAll();
  const stream = await getTabMediaStream(streamId);
  attachLocalAudioAndWatcher(stream);

  pc = new RTCPeerConnection();
  stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      chrome.runtime.sendMessage({
        target: 'syncwave-tab',
        payload: { type: 'SYNCWAVE_EXT_ICE', candidate: e.candidate.toJSON() },
      });
    }
  };

  const offer = await pc.createOffer();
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

async function replaceStream(streamId, tabTitle) {
  if (!pc || pc.connectionState === 'closed' || pc.connectionState === 'failed') {
    return startCapture(streamId, tabTitle);
  }

  const stream = await getTabMediaStream(streamId);
  attachLocalAudioAndWatcher(stream);

  const newTrack = stream.getAudioTracks()[0];
  const sender = pc.getSenders().find((s) => s.track?.kind === 'audio' || !s.track);
  if (sender && newTrack) {
    await sender.replaceTrack(newTrack);
  } else {
    return startCapture(streamId, tabTitle);
  }
}

// Keep MV3 service worker warm while streaming
setInterval(() => {
  if (capturedStream) {
    chrome.runtime.sendMessage({ type: 'KEEPALIVE' }).catch(() => {});
  }
}, 20000);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== 'offscreen') return;

  if (msg.type === 'OFFSCREEN_START') {
    startCapture(msg.streamId, msg.tabTitle).catch((err) => {
      console.error('Offscreen capture error:', err);
    });
  } else if (msg.type === 'OFFSCREEN_REPLACE_STREAM') {
    replaceStream(msg.streamId, msg.tabTitle).catch((err) => {
      console.error('Offscreen replace error:', err);
    });
  } else if (msg.type === 'OFFSCREEN_STOP') {
    stopAll();
  } else if (msg.type === 'SYNCWAVE_PAGE_ANSWER' && pc) {
    pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: msg.sdp })).catch(() => {});
  } else if (msg.type === 'SYNCWAVE_PAGE_ICE' && pc && msg.candidate) {
    pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
  }
});
