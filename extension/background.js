let syncwaveTabId = null;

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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'REGISTER_SYNCWAVE_TAB' && sender.tab?.id) {
    syncwaveTabId = sender.tab.id;
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'START_TAB_CAPTURE') {
    (async () => {
      try {
        const targetTabId = syncwaveTabId ?? (await findSyncWaveTab());
        if (!targetTabId) {
          sendResponse({ ok: false, error: 'Open your SyncWave room tab first!' });
          return;
        }
        syncwaveTabId = targetTabId;

        await ensureOffscreen();
        const streamId = await chrome.tabCapture.getMediaStreamId({
          targetTabId: msg.tabId,
        });

        chrome.runtime.sendMessage({
          target: 'offscreen',
          type: 'OFFSCREEN_START',
          streamId,
          tabTitle: msg.tabTitle || 'Music Tab',
        });

        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'STOP_TAB_CAPTURE') {
    chrome.runtime.sendMessage({ target: 'offscreen', type: 'OFFSCREEN_STOP' });
    if (syncwaveTabId) {
      chrome.tabs.sendMessage(syncwaveTabId, { type: 'SYNCWAVE_EXT_STOPPED' }).catch(() => {});
    }
    sendResponse({ ok: true });
    return;
  }

  // Relay WebRTC signaling between offscreen.js and SyncWave tab
  if (msg.target === 'syncwave-tab' && syncwaveTabId) {
    chrome.tabs.sendMessage(syncwaveTabId, msg.payload).catch(() => {});
    return;
  }

  if (msg.target === 'offscreen-relay') {
    chrome.runtime.sendMessage({ target: 'offscreen', ...msg.payload }).catch(() => {});
  }
});
