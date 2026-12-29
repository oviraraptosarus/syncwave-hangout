if (!window.__syncwaveContentInjected) {
  window.__syncwaveContentInjected = true;

  chrome.runtime.sendMessage({ type: 'REGISTER_SYNCWAVE_TAB' }).catch(() => {});

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data) return;

    if (event.data.type === 'SYNCWAVE_EXT_PING') {
      chrome.runtime.sendMessage({ type: 'REGISTER_SYNCWAVE_TAB' }).catch(() => {});
      window.postMessage({ type: 'SYNCWAVE_EXT_PONG', version: '1.3.0' }, '*');
      return;
    }

    if (event.data.type === 'SYNCWAVE_PAGE_ANSWER' || event.data.type === 'SYNCWAVE_PAGE_ICE') {
      chrome.runtime.sendMessage({
        target: 'offscreen-relay',
        payload: event.data,
      }).catch(() => {});
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'PING_CONTENT') {
      sendResponse({ ok: true });
      return;
    }
    if (
      msg.type === 'SYNCWAVE_EXT_OFFER' ||
      msg.type === 'SYNCWAVE_EXT_ICE' ||
      msg.type === 'SYNCWAVE_EXT_STOPPED'
    ) {
      window.postMessage(msg, '*');
    }
  });
}
