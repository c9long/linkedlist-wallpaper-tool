'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const EVENTS = new Set(['library', 'playlists', 'status', 'settings', 'navigate']);

contextBridge.exposeInMainWorld('fwe', {
  invoke: (channel, ...args) => ipcRenderer.invoke('fwe:' + channel, ...args),
  on(event, cb) {
    if (!EVENTS.has(event) || typeof cb !== 'function') return () => {};
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('fwe:' + event, listener);
    return () => ipcRenderer.removeListener('fwe:' + event, listener);
  },
  pathForFile(file) {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },
});
