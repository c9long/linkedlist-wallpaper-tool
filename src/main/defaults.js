'use strict';

const DEFAULT_SETTINGS = {
  version: 1,
  firstRun: true,
  general: {
    startWithWindows: false,
    startHidden: true,
    closeToTray: true,
    matchWindowsBackground: false, // keep Windows' own background set to a still of the wallpapers
  },
  layout: 'per-monitor', // 'per-monitor' | 'span'
  // key (display id, '*' for every display, 'span') → { kind: 'item'|'playlist'|'none', id }
  assignments: {},
  playlistState: {},
  performance: {
    otherFocused: 'run', // run | mute | pause
    otherMaximized: 'pause', // run | mute | pause | stop
    otherFullscreen: 'pause', // run | mute | pause | stop
    onBattery: 'pause', // run | pause | stop
    scope: 'monitor', // monitor | all
    fps: 60, // 0 = unlimited
    pauseOnLock: true,
  },
  audio: {
    volume: 50,
    muted: false,
    visualizer: true,
  },
  input: {
    mouse: true,
    clicks: true,
  },
  desktop: {
    method: 'auto', // auto | worker | progman | progman-layered | worker-layered
    verifiedMethod: null,
    probedLayout: null,
    steadyRefresh: true, // keep variable refresh rate off the desktop (applied at startup, see main.js)
  },
  ui: {
    sort: 'added',
    filter: 'all',
    favoritesOnly: false,
  },
};

module.exports = { DEFAULT_SETTINGS };
