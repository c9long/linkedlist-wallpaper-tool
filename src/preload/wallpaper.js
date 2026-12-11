'use strict';
// Preload for wallpaper windows (both our own renderer host and user web wallpapers).
// Exposes the de-facto standard web wallpaper API so existing web wallpapers work unchanged.
const { contextBridge, ipcRenderer } = require('electron');

const audioListeners = [];
let subscribed = false;

ipcRenderer.on('wp:audio', (_e, data) => {
  for (const cb of audioListeners) {
    try { cb(data); } catch { /* a broken listener must not stop the others */ }
  }
});

function wallpaperRegisterAudioListener(cb) {
  if (typeof cb !== 'function') return;
  audioListeners.push(cb);
  if (!subscribed) {
    subscribed = true;
    ipcRenderer.send('wp:audio-subscribe');
  }
}

const noop = () => {};
contextBridge.exposeInMainWorld('wallpaperRegisterAudioListener', wallpaperRegisterAudioListener);
for (const name of [
  'wallpaperRegisterMediaStatusListener',
  'wallpaperRegisterMediaPropertiesListener',
  'wallpaperRegisterMediaThumbnailListener',
  'wallpaperRegisterMediaPlaybackListener',
  'wallpaperRegisterMediaTimelineListener',
  'wallpaperRequestRandomFileForProperty',
]) {
  contextBridge.exposeInMainWorld(name, noop);
}

// Private channel for the built-in renderer host page only.
if (location.protocol === 'file:' && /\/renderer\/host\/host\.html$/i.test(decodeURIComponent(location.pathname))) {
  const CHANNELS = new Set(['host:init', 'host:values', 'host:paused', 'host:volume', 'host:general']);
  contextBridge.exposeInMainWorld('fweHost', {
    on(channel, cb) {
      if (CHANNELS.has(channel) && typeof cb === 'function') ipcRenderer.on(channel, (_e, d) => cb(d));
    },
    ready() { ipcRenderer.send('host:ready'); },
    error(msg) { ipcRenderer.send('host:error', String(msg)); },
  });
}
