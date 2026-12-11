'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fweAudio', {
  send: (data) => ipcRenderer.send('audio:data', data),
  status: (s) => ipcRenderer.send('audio:status', s),
});
