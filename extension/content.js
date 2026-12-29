window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data) return;
  if (event.data.type === 'SYNCWAVE_EXT_PING') {
    window.postMessage({ type: 'SYNCWAVE_EXT_PONG', version: '1.0.0' }, '*');
  }
});
