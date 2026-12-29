async function getState() {
  const data = await chrome.storage.session.get([
    'syncwaveTabId',
    'capturedTabId',
    'capturedTabTitle',
    'isStreaming',
  ]);
  return {
    syncwaveTabId: data.syncwaveTabId ?? null,
    capturedTabId: data.capturedTabId ?? null,
    capturedTabTitle: data.capturedTabTitle ?? 'Music Tab',
    isStreaming: Boolean(data.isStreaming),
  };
}

async function setState(patch) {
  await chrome.storage.session.set(patch);
}

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
  });
  if (existing.length > 0) return;

  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK', 'WEB_RTC'],
    justification: 'Capture active music tab audio and stream to SyncWave room via WebRTC.',
  });
}

async function findSyncWaveTab() {
  const tabs = await chrome.tabs.query({});
  const match = tabs.find(
    (t) =>
      t.url &&
      (t.url.includes('syncwave') || t.url.includes('localhost:5173') || t.url.includes('localhost:4173'))
  );
  return match?.id ?? null;
}

async function startOrRefreshCapture(tabId, tabTitle, isRefresh = false) {
  const state = await getState();
  const targetSyncTab = state.syncwaveTabId ?? (await findSyncWaveTab());
  if (!targetSyncTab) {
    throw new Error('Open your SyncWave room tab first!');
  }

  await setState({
    syncwaveTabId: targetSyncTab,
    capturedTabId: tabId,
    capturedTabTitle: tabTitle || 'Music Tab',
    isStreaming: true,
  });

  await ensureOffscreen();
  const streamId = await chrome.tabCapture.getMediaStreamId({
    targetTabId: tabId,
  });

  chrome.runtime.sendMessage({
    target: 'offscreen',
    type: isRefresh ? 'OFFSCREEN_REPLACE_STREAM' : 'OFFSCREEN_START',
    streamId,
    tabTitle: tabTitle || 'Music Tab',
  });
}

// Auto-recover if the captured tab navigates to a new video/page and drops the track
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const state = await getState();
  if (!state.isStreaming || state.capturedTabId !== tabId) return;

  if (changeInfo.title) {
    await setState({ capturedTabTitle: changeInfo.title });
  }

  // If the tab did a full page reload/process swap, refresh the capture automatically
  if (changeInfo.status === 'complete') {
    startOrRefreshCapture(tabId, tab.title || state.capturedTabTitle, true).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const state = await getState();
  if (state.capturedTabId === tabId && state.isStreaming) {
    await setState({ isStreaming: false, capturedTabId: null });
    chrome.runtime.sendMessage({ target: 'offscreen', type: 'OFFSCREEN_STOP' }).catch(() => {});
    if (state.syncwaveTabId) {
      chrome.tabs.sendMessage(state.syncwaveTabId, { type: 'SYNCWAVE_EXT_STOPPED' }).catch(() => {});
    }
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'REGISTER_SYNCWAVE_TAB' && sender.tab?.id) {
    setState({ syncwaveTabId: sender.tab.id }).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'GET_STREAM_STATUS') {
    getState().then((state) => sendResponse(state));
    return true;
  }

  if (msg.type === 'START_TAB_CAPTURE') {
    startOrRefreshCapture(msg.tabId, msg.tabTitle, false)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'OFFSCREEN_TRACK_ENDED') {
    (async () => {
      const state = await getState();
      if (state.isStreaming && state.capturedTabId) {
        try {
          const tab = await chrome.tabs.get(state.capturedTabId);
          await startOrRefreshCapture(state.capturedTabId, tab.title || state.capturedTabTitle, true);
        } catch {
          await setState({ isStreaming: false, capturedTabId: null });
        }
      }
    })();
    return;
  }

  if (msg.type === 'STOP_TAB_CAPTURE') {
    (async () => {
      const state = await getState();
      await setState({ isStreaming: false, capturedTabId: null });
      chrome.runtime.sendMessage({ target: 'offscreen', type: 'OFFSCREEN_STOP' }).catch(() => {});
      if (state.syncwaveTabId) {
        chrome.tabs.sendMessage(state.syncwaveTabId, { type: 'SYNCWAVE_EXT_STOPPED' }).catch(() => {});
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'KEEPALIVE') {
    sendResponse({ ok: true });
    return;
  }

  // Relay WebRTC signaling between offscreen.js and SyncWave tab
  if (msg.target === 'syncwave-tab') {
    getState().then((state) => {
      if (state.syncwaveTabId) {
        chrome.tabs.sendMessage(state.syncwaveTabId, msg.payload).catch(() => {});
      }
    });
    return;
  }

  if (msg.target === 'offscreen-relay') {
    chrome.runtime.sendMessage({ target: 'offscreen', ...msg.payload }).catch(() => {});
  }
});
