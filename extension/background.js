async function getState() {
  const data = await chrome.storage.session.get([
    'syncwaveTabId',
    'capturedTabId',
    'capturedTabTitle',
    'includeVideo',
    'isStreaming',
  ]);
  return {
    syncwaveTabId: data.syncwaveTabId ?? null,
    capturedTabId: data.capturedTabId ?? null,
    capturedTabTitle: data.capturedTabTitle ?? 'Music Tab',
    includeVideo: data.includeVideo ?? true,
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
    justification: 'Capture active music tab audio & video and stream to SyncWave room via WebRTC.',
  });

  // Wait briefly for offscreen.js listener to initialize
  for (let i = 0; i < 15; i++) {
    try {
      const res = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'OFFSCREEN_PING' });
      if (res?.ok) return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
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

async function ensureContentScript(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: 'PING_CONTENT' });
    if (res?.ok) return;
  } catch {
    // Content script not yet injected (e.g. tab was open before extension reload)
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content.js'],
  });
}

async function startOrRefreshCapture(tabId, tabTitle, includeVideo, isRefresh = false) {
  const state = await getState();
  let targetSyncTab = state.syncwaveTabId;
  if (targetSyncTab) {
    try {
      await chrome.tabs.get(targetSyncTab);
    } catch {
      targetSyncTab = null;
    }
  }
  if (!targetSyncTab) {
    targetSyncTab = await findSyncWaveTab();
  }
  if (!targetSyncTab) {
    throw new Error('Open your SyncWave room tab first!');
  }

  await ensureContentScript(targetSyncTab);

  await setState({
    syncwaveTabId: targetSyncTab,
    capturedTabId: tabId,
    capturedTabTitle: tabTitle || 'Music Tab',
    includeVideo: Boolean(includeVideo),
    isStreaming: true,
  });

  await ensureOffscreen();
  const streamId = await chrome.tabCapture.getMediaStreamId({
    targetTabId: tabId,
  });

  const resp = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: isRefresh ? 'OFFSCREEN_REPLACE_STREAM' : 'OFFSCREEN_START',
    streamId,
    tabTitle: tabTitle || 'Music Tab',
    includeVideo: Boolean(includeVideo),
  });

  if (resp && !resp.ok) {
    throw new Error(resp.error || 'Offscreen capture failed');
  }
}

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const state = await getState();
  if (!state.isStreaming || state.capturedTabId !== tabId) return;

  if (changeInfo.title) {
    await setState({ capturedTabTitle: changeInfo.title });
  }

  if (changeInfo.status === 'complete') {
    startOrRefreshCapture(tabId, tab.title || state.capturedTabTitle, state.includeVideo, true).catch(() => {});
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
    startOrRefreshCapture(msg.tabId, msg.tabTitle, msg.includeVideo ?? true, false)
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
          await startOrRefreshCapture(
            state.capturedTabId,
            tab.title || state.capturedTabTitle,
            state.includeVideo,
            true
          );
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
