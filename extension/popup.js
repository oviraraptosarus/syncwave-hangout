const statusEl = document.getElementById('status');
const videoToggle = document.getElementById('videoToggle');

chrome.runtime.sendMessage({ type: 'GET_STREAM_STATUS' }, (state) => {
  if (state?.isStreaming) {
    statusEl.style.color = '#6ee7b7';
    statusEl.textContent = `Currently streaming "${(state.capturedTabTitle || 'Tab').slice(0, 28)}"`;
  }
  if (typeof state?.includeVideo === 'boolean') {
    videoToggle.checked = state.includeVideo;
  }
});

document.getElementById('startBtn').addEventListener('click', async () => {
  statusEl.style.color = '#a1a1aa';
  statusEl.textContent = 'Starting capture...';

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    statusEl.style.color = '#fca5a5';
    statusEl.textContent = 'No active tab found.';
    return;
  }

  chrome.runtime.sendMessage(
    {
      type: 'START_TAB_CAPTURE',
      tabId: tab.id,
      tabTitle: tab.title,
      includeVideo: videoToggle.checked,
    },
    (resp) => {
      if (resp?.ok) {
        statusEl.style.color = '#6ee7b7';
        statusEl.textContent = `Streaming "${tab.title?.slice(0, 28) || 'Tab'}" to SyncWave!`;
      } else {
        statusEl.style.color = '#fca5a5';
        statusEl.textContent = resp?.error || 'Failed to start capture.';
      }
    }
  );
});

document.getElementById('stopBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'STOP_TAB_CAPTURE' }, () => {
    statusEl.style.color = '#a1a1aa';
    statusEl.textContent = 'Stopped streaming.';
  });
});
