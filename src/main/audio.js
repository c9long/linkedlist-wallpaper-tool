'use strict';
// System-audio capture for audio-reactive wallpapers. A hidden window captures the default output
// device via WASAPI loopback (getDisplayMedia + audio: 'loopback'), runs an FFT and streams 128
// values (64 left + 64 right) ~30 times per second. Capture only runs while some visible wallpaper
// has registered an audio listener.

const { BrowserWindow, session, desktopCapturer, ipcMain } = require('electron');
const paths = require('./paths');
const log = require('./log');

const PARTITION = 'fwe-audio';

class AudioService {
  constructor({ settings, manager }) {
    this.settings = settings;
    this.manager = manager;
    this.win = null;
    this.stopTimer = null;
    this.error = null;
    this.running = false;
    this.lastData = 0;
  }

  start() {
    const ses = session.fromPartition(PARTITION);
    ses.setDisplayMediaRequestHandler((_req, callback) => {
      desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).then((sources) => {
        if (!sources.length) return callback({});
        callback({ video: sources[0], audio: 'loopback' });
      }).catch(() => callback({}));
    });
    ses.setPermissionCheckHandler((_wc, perm) => perm === 'media' || perm === 'display-capture');
    ses.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media' || perm === 'display-capture'));

    ipcMain.on('audio:data', (e, data) => {
      if (!this.win || e.sender !== this.win.webContents) return;
      this.lastData = Date.now();
      for (const v of this.manager.audioViews()) v.sendAudio(data);
    });
    ipcMain.on('audio:status', (e, status) => {
      if (!this.win || e.sender !== this.win.webContents) return;
      const error = status && status.error ? status.error : null;
      if (error && error !== this.error) {
        console.warn('[audio] capture error:', error);
        log.event('audio', `capture failed, retrying: ${error}`);
      }
      this.error = error;
      this.running = !!(status && status.running);
      // The capture page restarts itself when its capture dies; routine restarts during silence come marked quiet.
      if (status && status.restart && !status.quiet) log.event('audio', `capture restarted: ${status.restart}`);
    });

    this.manager.on('audio-subscribers', () => this.update());
    this.manager.on('status', () => this.update());
    this.update();
  }

  update() {
    const wanted = this.settings.data.audio.visualizer && this.manager.audioViews().length > 0;
    if (wanted) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
      if (!this.win) this.open();
    } else if (this.win && !this.stopTimer) {
      this.stopTimer = setTimeout(() => this.close(), 4000);
    }
  }

  open() {
    this.win = new BrowserWindow({
      show: false,
      width: 200,
      height: 100,
      skipTaskbar: true,
      webPreferences: {
        preload: paths.preload('audio.js'),
        partition: PARTITION,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    this.win.webContents.setAudioMuted(true);
    this.win.on('closed', () => { this.win = null; this.running = false; });
    this.win.loadFile(paths.renderer('audio', 'audio.html'));
  }

  close() {
    this.stopTimer = null;
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
    this.running = false;
  }

  status() {
    return { running: this.running, error: this.error };
  }
}

module.exports = { AudioService };
