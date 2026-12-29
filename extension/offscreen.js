let capturedStream = null;
let pc = null;
let localAudioCtx = null;

function stopAll() {
  if (pc) {
    pc.close();
    pc = null;
  }
  if (capturedStream) {
    capturedStream.getTracks().forEach((t) => t.stop());
    capturedStream = null;
  }
  if (localAudioCtx) {
    localAudioCtx.close().catch(() => {});
    localAudioCtx = null;
  }
}

async function startCapture(streamId, tabTitle) {
  stopAll();

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });

  capturedStream = stream;

  // Keep audio audible locally for the host!
  localAudioCtx = new AudioContext();
  const source = localAudioCtx.createMediaStreamSource(stream);
  source.connect(localAudioCtx.destination);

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

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== 'offscreen') return;

  if (msg.type === 'OFFSCREEN_START') {
    startCapture(msg.streamId, msg.tabTitle).catch((err) => {
      console.error('Offscreen capture error:', err);
    });
  } else if (msg.type === 'OFFSCREEN_STOP') {
    stopAll();
  } else if (msg.type === 'SYNCWAVE_PAGE_ANSWER' && pc) {
    pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: msg.sdp })).catch(() => {});
  } else if (msg.type === 'SYNCWAVE_PAGE_ICE' && pc && msg.candidate) {
    pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
  }
});
