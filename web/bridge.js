// Host bridge shared by the renderer (index.html) and the settings page.
//  - Windows tray app: WebView2 (window.chrome.webview), JSON objects both ways.
//  - Linux tray app and the Plasma wallpaper: Qt WebChannel. The host injects qwebchannel.js before the
//    page's scripts and registers an object "host" with a signal toPage(string json) and a slot
//    fromPage(string json). Messages are the same JSON objects as on Windows.
// Only the top-level page talks to the host: the settings page's preview iframe stays a plain preview.
'use strict';

const HostBridge = (() => {
  const listeners = [];
  const deliver = (m) => { for (const f of listeners) f(m || {}); };
  const top = window.parent === window;
  const wv = window.chrome && window.chrome.webview;
  if (wv && top) {
    wv.addEventListener('message', (e) => deliver(e.data));
    return { present: true, kind: 'webview2', post: (m) => wv.postMessage(m), listen: (f) => listeners.push(f) };
  }
  if (top && window.qt && window.qt.webChannelTransport && typeof QWebChannel === 'function') {
    let send = null;
    const queue = [];
    new QWebChannel(window.qt.webChannelTransport, (channel) => {
      const host = channel.objects.host;
      host.toPage.connect((json) => {
        let m = null;
        try { m = JSON.parse(json); } catch (e) { console.warn('fractaldream: bad host message', e); }
        if (m) deliver(m);
      });
      send = (m) => host.fromPage(JSON.stringify(m));
      queue.splice(0).forEach(send);
    });
    return { present: true, kind: 'qt', post: (m) => (send ? send(m) : queue.push(m)), listen: (f) => listeners.push(f) };
  }
  return { present: false, kind: 'none', post() {}, listen() {} };
})();
