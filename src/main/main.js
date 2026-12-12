'use strict';
const path = require('path');
const { app, BrowserWindow, Menu, nativeTheme, powerMonitor, shell } = require('electron');

// Wallpaper windows live behind the desktop icons, where Chromium would consider them occluded
// and stop painting. Keep everything rendering.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const DEV = process.argv.includes('--dev');
const STARTED_HIDDEN = process.argv.includes('--hidden');

if (process.env.FWE_USER_DATA) app.setPath('userData', path.resolve(process.env.FWE_USER_DATA));

// Variable refresh rate (FreeSync, G-Sync): with DirectComposition, Windows lets a wallpaper that fills a monitor set that
// monitor's refresh rate the way a borderless game does, so the pointer and every window move at the wallpaper's ~60 fps.
// Without it, wallpapers are composited like ordinary windows and the desktop keeps the monitor's full refresh rate.
// Chromium reads the switch only at startup, so the setting is read here, before the settings store exists.
if (earlySetting((s) => s.desktop && s.desktop.steadyRefresh) !== false) app.commandLine.appendSwitch('disable-direct-composition');

function earlySetting(pick) {
  try {
    return pick(JSON.parse(require('fs').readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8')));
  } catch {
    return undefined;
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  boot();
}

function boot() {
  const paths = require('./paths');
  const { JsonStore } = require('./store');
  const { DEFAULT_SETTINGS } = require('./defaults');
  const { Library } = require('./library');
  const { Playlists } = require('./playlists');
  const { WallpaperManager } = require('./wallpapers');
  const { Policy } = require('./policy');
  const { MouseForwarder } = require('./mouse');
  const { AudioService } = require('./audio');
  const { Thumbnailer } = require('./thumbnails');
  const { createTray } = require('./tray');
  const { registerIpc, applyLoginItem } = require('./ipc');
  const { probe } = require('./probe');
  const log = require('./log');

  app.setAppUserModelId('com.linkedlist.wallpaper-tool');

  const ctx = { dev: DEV, quitting: false, ui: null };

  function showUi(view) {
    if (ctx.ui && !ctx.ui.isDestroyed()) {
      if (ctx.ui.isMinimized()) ctx.ui.restore();
      ctx.ui.show();
      ctx.ui.focus();
      if (view) ctx.ui.webContents.send('fwe:navigate', view);
      return ctx.ui;
    }
    const testShots = !!process.env.FWE_TEST_SHOTS;
    const ui = new BrowserWindow({
      width: 1320,
      height: 840,
      minWidth: 1000,
      minHeight: 640,
      show: false,
      paintWhenInitiallyHidden: true,
      title: "LinkedList's Wallpaper Tool",
      backgroundColor: '#0d0e12',
      icon: paths.assets('icon.png'),
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#0d0e12', symbolColor: '#a9adb8', height: 38 },
      webPreferences: {
        preload: paths.preload('ui.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        devTools: true,
        offscreen: testShots,
      },
    });
    ctx.ui = ui;
    ui.loadFile(paths.renderer('ui', 'index.html'), view ? { hash: view } : undefined);
    ui.once('ready-to-show', () => {
      if (!testShots) ui.show();
    });
    ui.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    ui.webContents.on('will-navigate', (e) => e.preventDefault());
    ui.on('close', () => {
      // The UI is disposable: wallpapers keep running in the tray. Closing frees its memory.
      if (!ctx.quitting && !ctx.settings.data.general.closeToTray) app.quit();
    });
    ui.on('closed', () => { if (ctx.ui === ui) ctx.ui = null; });
    if (DEV) ui.webContents.openDevTools({ mode: 'detach' });
    return ui;
  }

  ctx.showUi = showUi;

  app.on('second-instance', () => showUi());
  app.on('window-all-closed', () => { /* keep running in the tray */ });

  app.on('before-quit', () => {
    ctx.quitting = true;
    try { ctx.manager && ctx.manager.destroyAll(); } catch (err) { console.error(err); }
    for (const s of [ctx.settings, ctx.libraryStore, ctx.playlistStore]) if (s) s.flush();
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    nativeTheme.themeSource = 'dark';

    let moved = null;
    try { moved = require('./migrate').fromOldName(app); } catch (err) { console.warn('[migrate] failed', err.message); }
    const data = paths.data();
    log.init(data);
    log.event('app', `start v${app.getVersion()}${STARTED_HIDDEN ? ' (hidden)' : ''}`);
    if (moved) log.event('app', `copied ${moved.copied.join(', ')} from the "${require('./migrate').OLD_NAME}" data folder`);
    ctx.settings = new JsonStore(path.join(data, 'settings.json'), DEFAULT_SETTINGS);
    ctx.libraryStore = new JsonStore(path.join(data, 'library.json'), { items: [], hiddenBuiltins: [] });
    ctx.playlistStore = new JsonStore(path.join(data, 'playlists.json'), { playlists: [] });

    ctx.library = new Library(ctx.libraryStore);
    ctx.library.repairPaths();
    ctx.library.syncBuiltins();
    try {
      const removed = require('./scenes').cleanupDrafts(ctx.library.items.filter((i) => i.type === 'scene').map((i) => i.sceneId));
      if (removed) log.event('scene', `removed ${removed} unsaved scene draft(s)`);
    } catch (err) { console.warn('[scenes] cleanup failed', err.message); }
    ctx.playlists = new Playlists(ctx.playlistStore, ctx.settings, ctx.library);
    ctx.manager = new WallpaperManager({ settings: ctx.settings, library: ctx.library, playlists: ctx.playlists });
    ctx.thumbs = new Thumbnailer(ctx.library);
    ctx.policy = new Policy({ settings: ctx.settings, manager: ctx.manager });
    ctx.mouse = new MouseForwarder({ settings: ctx.settings, manager: ctx.manager });
    ctx.audio = new AudioService({ settings: ctx.settings, manager: ctx.manager });
    ctx.probe = probe;

    registerIpc(ctx);
    ctx.tray = createTray(ctx);

    // First launch on a machine: verify which embedding method Explorer actually composites.
    const d = ctx.settings.data.desktop;
    if (d.method === 'auto' && !d.verifiedMethod && !process.env.FWE_SKIP_PROBE) {
      try {
        const res = await probe();
        if (res.chosen) {
          d.verifiedMethod = res.chosen;
          d.probedLayout = res.layout;
          ctx.settings.save();
        }
        console.log('[probe]', res.layout, res.chosen || 'inconclusive', res.results.map((r) => `${r.method}:${(r.fraction * 100 || 0).toFixed(1)}%`).join(' '));
      } catch (err) {
        console.warn('[probe] failed', err.message);
      }
    }

    await ctx.manager.start();
    ctx.policy.start();
    ctx.mouse.start();
    ctx.audio.start();
    ctx.playlists.start(() => [...ctx.manager.slots.keys()], (keys) => ctx.manager.sync({ onlyKeys: keys }));
    ctx.thumbs.fillMissing();
    ctx.background = new (require('./background').BackgroundMatcher)({ settings: ctx.settings, manager: ctx.manager, library: ctx.library });
    ctx.background.start();
    applyLoginItem(ctx.settings.data.general.startWithWindows);

    // Locked and asleep are tracked separately: waking up while still on the lock screen keeps
    // wallpapers paused until the unlock.
    const session = { locked: false, asleep: false };
    const applySession = (why) => {
      log.event('session', why);
      ctx.manager.setSessionPaused(session.locked || session.asleep);
    };
    powerMonitor.on('lock-screen', () => { session.locked = !!ctx.settings.data.performance.pauseOnLock; applySession('locked'); });
    powerMonitor.on('unlock-screen', () => { session.locked = false; applySession('unlocked'); });
    powerMonitor.on('suspend', () => { session.asleep = true; applySession('suspend'); });
    powerMonitor.on('resume', () => {
      session.asleep = false;
      applySession('resume');
      setTimeout(() => ctx.manager.health(), 2000);
    });

    const firstRun = ctx.settings.data.firstRun;
    if (firstRun) {
      ctx.settings.data.firstRun = false;
      ctx.settings.save();
    }
    if (process.env.FWE_TEST_SHOTS) {
      require('./testhooks').run(ctx);
      return;
    }
    const hidden = STARTED_HIDDEN && ctx.settings.data.general.startHidden;
    if (!hidden || firstRun) showUi();
  });
}
