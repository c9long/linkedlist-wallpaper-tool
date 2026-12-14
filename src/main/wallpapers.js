'use strict';
// Wallpaper windows: one "slot" per display (or one spanning slot), each showing a library item in a
// Chromium window embedded behind the desktop icons.

const fs = require('fs');
const path = require('path');
const { BrowserWindow, screen, session, ipcMain } = require('electron');
const { EventEmitter } = require('events');
const paths = require('./paths');
const w = require('./win32');
const desktop = require('./desktop');
const log = require('./log');
const { valuesFor, toWebProperties } = require('./props');

const HOST_TYPES = new Set(['video', 'image', 'shader', 'scene']);
const PARTITION = 'persist:fwe-wallpapers';
const SEVERITY = { run: 0, mute: 1, pause: 2, stop: 3 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------------------------------------
// Shared plumbing

let sessionReady = false;
function wallpaperSession() {
  const ses = session.fromPartition(PARTITION);
  if (!sessionReady) {
    sessionReady = true;
    // Wallpapers never get to prompt for camera, notifications, location, etc.
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
  }
  return ses;
}

/** webContents.id → handlers registered by WallpaperView / thumbnail loads. */
const hostHandlers = new Map();
let ipcReady = false;
function setupIpc() {
  if (ipcReady) return;
  ipcReady = true;
  const route = (name) => (e, ...args) => {
    const h = hostHandlers.get(e.sender.id);
    if (h && h[name]) h[name](...args);
  };
  ipcMain.on('host:ready', route('ready'));
  ipcMain.on('host:error', route('error'));
  ipcMain.on('wp:audio-subscribe', route('audioSubscribe'));
}

function wallpaperWebPreferences(extra = {}) {
  return {
    preload: paths.preload('wallpaper.js'),
    session: wallpaperSession(),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    backgroundThrottling: false,
    autoplayPolicy: 'no-user-gesture-required',
    spellcheck: false,
    navigateOnDragDrop: false,
    disableDialogs: true,
    ...extra,
  };
}

function harden(win, item) {
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e, url) => {
    // Local wallpapers stay local; URL wallpapers may navigate within the web.
    if (item.type !== 'url' && !url.startsWith('file:')) e.preventDefault();
  });
  wc.on('will-attach-webview', (e) => e.preventDefault());
}

function jsCall(listenerMethod, arg) {
  return `(function(a){try{var l=window.wallpaperPropertyListener;if(l&&typeof l.${listenerMethod}==='function')l.${listenerMethod}(a);}catch(e){console.error(e);}})(${JSON.stringify(arg)});`;
}

/**
 * Pause or resume a web page. Pages that implement wallpaperPropertyListener.setPaused handle it
 * themselves. Other pages (plain sites, URL wallpapers) get a soft pause: animation-frame callbacks
 * are held back and CSS/Web animations paused until resume. (CDP's Page.setWebLifecycleState
 * "frozen" is a no-op for a visible page, so it cannot be used here.) Media is paused either way.
 */
function webPauseScript(paused) {
  return `(function(paused){
  var l = window.wallpaperPropertyListener;
  var own = l && typeof l.setPaused === 'function';
  if (own) { try { l.setPaused(paused); } catch (e) { console.error(e); } }
  var soft = paused && !own; // resuming always releases a soft pause, whoever handles it now
  var s = window.__fwePause;
  if (soft && !s) {
    s = window.__fwePause = { paused: false, queue: [], next: 1, raf: window.requestAnimationFrame.bind(window), caf: window.cancelAnimationFrame.bind(window) };
    window.requestAnimationFrame = function (cb) {
      if (!s.paused) return s.raf(cb);
      var id = -(s.next++);
      s.queue.push({ id: id, cb: cb });
      return id;
    };
    window.cancelAnimationFrame = function (id) {
      if (id < 0) s.queue = s.queue.filter(function (q) { return q.id !== id; });
      else s.caf(id);
    };
  }
  if (s) {
    s.paused = soft;
    try {
      document.getAnimations().forEach(function (a) {
        if (soft && a.playState === 'running') { a.__fwePaused = true; a.pause(); }
        else if (!soft && a.__fwePaused) { delete a.__fwePaused; a.play(); }
      });
    } catch (e) { /* older pages */ }
    if (!soft) s.queue.splice(0).forEach(function (q) { s.raf(q.cb); });
  }
  if (paused) document.querySelectorAll('video,audio').forEach(function (m) { if (!m.paused) { m.dataset.fwePaused = '1'; m.pause(); } });
  else document.querySelectorAll('[data-fwe-paused]').forEach(function (m) { delete m.dataset.fwePaused; m.play().catch(function () {}); });
})(${paused ? 'true' : 'false'});`;
}

/**
 * Load a library item into a (live or offscreen) window.
 * Resolves when the content is ready to be shown. Rejects on hard failures.
 */
async function loadItem(win, item, { mode = 'live', general = {}, volume = 1, timeoutMs = 12000 } = {}) {
  setupIpc();
  const wc = win.webContents;
  const values = valuesFor(item);

  if (HOST_TYPES.has(item.type)) {
    let code = null;
    let scene = null;
    if (item.type === 'shader') code = await fs.promises.readFile(item.source, 'utf8');
    else if (item.type === 'scene') {
      try { scene = JSON.parse(await fs.promises.readFile(item.source, 'utf8')); } catch (err) {
        throw new Error(err.code === 'ENOENT' ? 'Scene not found: ' + item.source : 'Scene file is damaged: ' + err.message);
      }
    } else if (!fs.existsSync(item.source)) throw new Error('File not found: ' + item.source);
    const ready = new Promise((resolve, reject) => {
      const h = hostHandlers.get(wc.id) || {};
      h.ready = resolve;
      h.error = (msg) => reject(new Error(msg || 'Failed to load'));
      hostHandlers.set(wc.id, h);
    });
    await win.loadFile(paths.renderer('host', 'host.html'));
    wc.send('host:init', {
      mode,
      type: item.type,
      src: item.type === 'shader' || item.type === 'scene' ? null : paths.fileUrl(item.source),
      code,
      scene,
      baseUrl: item.type === 'scene' ? paths.fileUrl(path.dirname(item.source) + path.sep) : null,
      values,
      general,
      volume,
    });
    await withTimeout(ready, timeoutMs, mode === 'thumb');
    return values;
  }

  // Web page / URL
  if (item.type === 'web' && !fs.existsSync(item.source)) throw new Error('File not found: ' + item.source);
  const url = item.type === 'url' ? item.source : paths.fileUrl(item.source);
  try {
    await withTimeout(win.loadURL(url), timeoutMs, true);
  } catch (err) {
    // ERR_ABORTED (-3) happens on in-page redirects; not fatal.
    if (!/ERR_ABORTED|-3/.test(String(err && err.message))) throw err;
  }
  if (wc.isDestroyed()) throw new Error('Window closed');
  wc.setZoomFactor(Math.max(0.25, Math.min(3, (values.fwe_zoom || 100) / 100)));
  await wc.executeJavaScript(jsCall('applyUserProperties', toWebProperties(item, values)), true).catch(() => {});
  await wc.executeJavaScript(jsCall('applyGeneralProperties', general), true).catch(() => {});
  await sleep(mode === 'thumb' ? 2500 : 250);
  return values;
}

function withTimeout(promise, ms, resolveOnTimeout) {
  let t;
  return Promise.race([
    promise.finally(() => clearTimeout(t)),
    new Promise((resolve, reject) => {
      t = setTimeout(() => (resolveOnTimeout ? resolve() : reject(new Error('Timed out while loading'))), ms);
    }),
  ]);
}

// ------------------------------------------------------------------------------------------------
// A single embedded wallpaper window

class WallpaperView {
  constructor(item, target, ctx) {
    this.item = item;
    this.target = target;
    this.ctx = ctx; // { general, volume, onLost }
    this.win = null;
    this.hwnd = 0;
    this.att = null;
    this.values = null;
    this.paused = false;
    this.muted = false;
    this.webPaused = false; // last pause state actually applied to a web page
    this.pauseChain = Promise.resolve();
    this.audioSubscribed = false;
    this.destroyed = false;
    this.fallback = false;
  }

  get isHost() { return HOST_TYPES.has(this.item.type); }

  async open(desk, method) {
    const { dip } = this.target;
    const win = new BrowserWindow({
      x: dip.x, y: dip.y, width: dip.width, height: dip.height,
      show: false, frame: false, thickFrame: false, transparent: false,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, focusable: false, hasShadow: false, roundedCorners: false,
      enableLargerThanScreen: true, backgroundColor: '#000000', title: 'Wallpaper',
      webPreferences: wallpaperWebPreferences(),
    });
    this.win = win;
    this.wcId = win.webContents.id;
    harden(win, this.item);
    win.webContents.setAudioMuted(true); // unmuted once shown, with the right state applied
    hostHandlers.set(this.wcId, { audioSubscribe: () => { this.audioSubscribed = true; this.ctx.onAudioSubscribe && this.ctx.onAudioSubscribe(); } });
    win.on('closed', () => {
      hostHandlers.delete(this.wcId);
      if (!this.destroyed) {
        this.destroyed = true;
        this.ctx.onLost && this.ctx.onLost(this);
      }
    });
    win.webContents.on('render-process-gone', (_e, details) => {
      console.warn('[wallpaper] renderer gone', details.reason);
      if (!this.destroyed) this.ctx.onLost && this.ctx.onLost(this);
    });

    this.hwnd = w.hwndFromBuffer(win.getNativeWindowHandle());
    this.att = desktop.attach(this.hwnd, this.target.rect, desk, method);
    if (!this.att) {
      // Could not embed (Explorer missing?). Fall back to a bottom-most normal window so something shows.
      this.fallback = true;
    }
    this.values = await loadItem(win, this.item, { mode: 'live', general: this.ctx.general, volume: this.ctx.volume });
  }

  show() {
    if (this.destroyed) return;
    this.win.showInactive();
    if (this.att) desktop.show(this.att);
    else {
      const r = this.target.rect;
      const size = desktop.windowSize(r);
      w.fn.SetWindowPos(this.hwnd, w.C.HWND_BOTTOM, r.x, r.y, size.width, size.height, w.C.SWP_NOACTIVATE | w.C.SWP_SHOWWINDOW);
    }
  }

  reposition(target) {
    this.target = target;
    if (this.att) {
      this.att.rect = { ...target.rect };
      desktop.position(this.att);
    }
  }

  get wc() { return this.win && !this.win.isDestroyed() ? this.win.webContents : null; }

  applyAudio(muted) {
    const wc = this.wc;
    if (!wc) return;
    const v = this.values || {};
    const itemMuted = !this.isHost && v.fwe_audio === false;
    this.muted = muted;
    wc.setAudioMuted(muted || itemMuted);
  }

  setVolume(volume) {
    const wc = this.wc;
    if (wc && this.isHost) wc.send('host:volume', volume);
  }

  setGeneral(general) {
    const wc = this.wc;
    if (!wc) return;
    if (this.isHost) wc.send('host:general', general);
    else wc.executeJavaScript(jsCall('applyGeneralProperties', general), true).catch(() => {});
  }

  setPaused(paused) {
    if (paused === this.paused) return this.pauseChain;
    this.paused = paused;
    const wc = this.wc;
    if (!wc) return this.pauseChain;
    if (this.isHost) {
      wc.send('host:paused', paused);
      return this.pauseChain;
    }
    // Web pages: pausing and resuming both wait on the page. Run them strictly one after another,
    // each applying the latest wanted state, so a quick pause -> resume always ends in the last requested state.
    this.pauseChain = this.pauseChain.then(() => this._applyWebPaused()).catch(() => {});
    return this.pauseChain;
  }

  async _applyWebPaused() {
    const wc = this.wc;
    if (!wc) return;
    const paused = this.paused;
    if (paused === this.webPaused) return;
    this.webPaused = paused;
    await withTimeout(wc.executeJavaScript(webPauseScript(paused), true), 2000, true).catch(() => {});
  }

  /** Push changed property values to the running wallpaper. */
  updateValues(item) {
    const wc = this.wc;
    this.item = item;
    const next = valuesFor(item);
    const prev = this.values || {};
    this.values = next;
    if (!wc) return;
    if (this.isHost) {
      wc.send('host:values', next);
      return;
    }
    const changed = {};
    for (const [k, v] of Object.entries(next)) if (JSON.stringify(prev[k]) !== JSON.stringify(v)) changed[k] = v;
    if (!Object.keys(changed).length) return;
    if ('fwe_zoom' in changed) wc.setZoomFactor(Math.max(0.25, Math.min(3, (next.fwe_zoom || 100) / 100)));
    if ('fwe_audio' in changed) this.applyAudio(this.muted);
    const webProps = toWebProperties(item, changed);
    if (Object.keys(webProps).length) wc.executeJavaScript(jsCall('applyUserProperties', webProps), true).catch(() => {});
  }

  sendAudio(data) {
    const wc = this.wc;
    if (wc && this.audioSubscribed && !this.paused) wc.send('wp:audio', data);
  }

  destroy() {
    if (this.destroyed && (!this.win || this.win.isDestroyed())) return;
    this.destroyed = true;
    hostHandlers.delete(this.wcId);
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
  }
}

// ------------------------------------------------------------------------------------------------
// Slot: the wallpaper area of one display (or the spanned virtual screen)

class Slot {
  constructor(manager, target) {
    this.manager = manager;
    this.key = target.key;
    this.target = target;
    this.view = null;
    this.token = 0;
    this.itemId = null;
    this.state = 'empty';
    this.reason = '';
    this.error = null;
    this.action = 'run';
  }

  get stopped() { return this.action === 'stop'; }

  async setItem(item, { force = false } = {}) {
    const m = this.manager;
    if (!item) {
      this.token++;
      this.itemId = null;
      this._dropView();
      this.state = 'empty';
      this.error = null;
      m.emitStatus();
      return;
    }
    if (!force && this.itemId === item.id && (this.view || this.stopped || this.state === 'loading')) return;
    this.itemId = item.id;
    this.error = null;
    if (this.stopped) {
      this._dropView();
      this.state = 'stopped';
      m.emitStatus();
      return;
    }
    const token = ++this.token;
    this.state = 'loading';
    m.emitStatus();
    const view = new WallpaperView(item, this.target, {
      general: m.general(),
      volume: m.volume(),
      onLost: (v) => m.onViewLost(this, v),
      onAudioSubscribe: () => m.emit('audio-subscribers'),
    });
    try {
      await view.open(m.desk, m.method);
    } catch (err) {
      view.destroy();
      if (token === this.token) {
        this.state = 'error';
        this.error = err.message || String(err);
        console.warn('[wallpaper] load failed:', item.title, this.error);
        m.emitStatus();
      }
      return;
    }
    if (token !== this.token || view.destroyed) { view.destroy(); return; }
    await view.setPaused(m.pausedFor(this));
    view.applyAudio(m.mutedFor(this));
    view.show();
    const old = this.view;
    this.view = view;
    if (old) {
      old.ctx.onLost = null;
      setTimeout(() => old.destroy(), 700);
    }
    this.state = 'running';
    m.refreshViewState(this);
    m.emitStatus();
    m.emit('audio-subscribers');
  }

  _dropView() {
    if (this.view) {
      this.view.ctx.onLost = null;
      this.view.destroy();
      this.view = null;
    }
  }

  destroy() {
    this.token++;
    this._dropView();
  }
}

// ------------------------------------------------------------------------------------------------
// Manager

class WallpaperManager extends EventEmitter {
  constructor({ settings, library, playlists }) {
    super();
    this.settings = settings; // JsonStore
    this.library = library;
    this.playlists = playlists; // PlaylistScheduler
    this.slots = new Map();
    this.desk = { layout: 'none' };
    this.method = 'worker';
    this.policy = new Map(); // key → { action, reason }
    this.userPaused = false;
    this.sessionPaused = false; // lock screen / suspend
    this.queue = Promise.resolve();
    this.statusTimer = null;
    this.healthTimer = null;
    this.lost = false;
  }

  get cfg() { return this.settings.data; }

  start() {
    this.migrateDisplayKeys();
    this.detectDesktop(true);
    this.healthTimer = setInterval(() => this.health(), 3000);
    const onDisplays = () => {
      clearTimeout(this.displayTimer);
      this.displayTimer = setTimeout(() => this.sync({ reposition: true }), 800);
    };
    screen.on('display-added', onDisplays);
    screen.on('display-removed', onDisplays);
    screen.on('display-metrics-changed', onDisplays);
    return this.sync();
  }

  detectDesktop(force) {
    this.desk = desktop.detect(force);
    const configured = this.cfg.desktop.method;
    this.method = configured && configured !== 'auto' ? configured : (this.cfg.desktop.verifiedMethod || desktop.defaultMethod(this.desk));
    const hex = (h) => (h ? '0x' + (h >>> 0).toString(16) : '-');
    log.event('desktop', `layout ${this.desk.layout}, method ${this.method}, progman ${hex(this.desk.progman)}, worker ${hex(this.desk.worker)}`);
    return this.desk;
  }

  // ---------------------------------------------------------------- targets

  /**
   * The displays, each with a key that stays the same across restarts. Electron's display id is not stable on
   * Windows (it can change at sign-in), so a display is known by its monitor's name, numbered from left to
   * right when several share a name. Wallpaper choices and playlist positions are saved under this key.
   */
  displays() {
    const primary = screen.getPrimaryDisplay().id;
    const list = screen.getAllDisplays().map((d, i) => ({
      key: '',
      id: d.id,
      index: i,
      label: d.label || '', // "Display n" when Windows gives no name, set below
      name: (d.label || '').trim() || 'Display',
      primary: d.id === primary,
      dip: d.bounds,
      rect: screen.dipToScreenRect(null, d.bounds),
      scaleFactor: d.scaleFactor,
      rotation: d.rotation,
    }));
    const total = {};
    for (const d of list) total[d.name] = (total[d.name] || 0) + 1;
    const seen = {};
    for (const d of [...list].sort((a, b) => a.dip.x - b.dip.x || a.dip.y - b.dip.y)) {
      seen[d.name] = (seen[d.name] || 0) + 1;
      d.key = 'mon:' + d.name + (total[d.name] > 1 ? '#' + seen[d.name] : '');
    }
    // Shown as "Display n": the main display is 1, the others follow in Windows' order (\\.\DISPLAYn).
    // Only for showing: the keys above stay as they are, so saved choices are not affected.
    const osNum = (d) => {
      try {
        return w.displayNumberAt(d.rect.x + d.rect.width / 2, d.rect.y + d.rect.height / 2) || Infinity;
      } catch {
        return Infinity;
      }
    };
    for (const d of list) d.osNum = osNum(d);
    [...list]
      .sort((a, b) => b.primary - a.primary || a.osNum - b.osNum || a.dip.x - b.dip.x || a.dip.y - b.dip.y)
      .forEach((d, i) => {
        d.num = i + 1;
        if (!d.label) d.label = `Display ${d.num}`;
      });
    return list;
  }

  /**
   * Before 1.5.2, choices were saved under Electron's display id, which can change at sign-in. Move the ones
   * saved for the displays' current ids to their lasting keys, and drop the other old ones: they can no
   * longer be matched to a monitor.
   */
  migrateDisplayKeys() {
    const legacy = /^\d+$/;
    let changed = false;
    for (const map of [this.cfg.assignments, this.cfg.playlistState]) {
      if (!map || !Object.keys(map).some((k) => legacy.test(k))) continue;
      for (const d of this.displays()) {
        const old = String(d.id);
        if (map[old] && !map[d.key]) map[d.key] = map[old];
      }
      for (const k of Object.keys(map)) if (legacy.test(k)) delete map[k];
      changed = true;
    }
    if (changed) {
      log.event('app', 'wallpaper choices are now saved per monitor name');
      this.settings.save();
    }
    return changed;
  }

  targets() {
    const ds = this.displays();
    if (this.cfg.layout !== 'span' || ds.length < 2) return ds;
    const union = (rs) => {
      const x = Math.min(...rs.map((r) => r.x));
      const y = Math.min(...rs.map((r) => r.y));
      return { x, y, width: Math.max(...rs.map((r) => r.x + r.width)) - x, height: Math.max(...rs.map((r) => r.y + r.height)) - y };
    };
    // parts: the displays under the span, so the policy can tell which of them are still visible.
    const parts = ds.map((d) => ({ label: d.label, rect: d.rect }));
    return [{ key: 'span', label: 'All displays (spanned)', dip: union(ds.map((d) => d.dip)), rect: union(ds.map((d) => d.rect)), scaleFactor: ds[0].scaleFactor, span: true, parts }];
  }

  assignmentFor(key) {
    const a = this.cfg.assignments || {};
    if (a[key]) return a[key];
    if (key !== 'span' && a['*']) return a['*'];
    return null;
  }

  resolveItem(key) {
    const a = this.assignmentFor(key);
    if (!a) return null;
    if (a.kind === 'item') return this.library.get(a.id);
    if (a.kind === 'playlist') {
      const id = this.playlists.currentItemId(key, a.id);
      return id ? this.library.get(id) : null;
    }
    return null;
  }

  // ---------------------------------------------------------------- sync

  /** Reconcile slots with displays + assignments. Serialized. */
  sync(opts = {}) {
    this.queue = this.queue.then(() => this._sync(opts)).catch((err) => console.error('[manager] sync failed', err));
    return this.queue;
  }

  async _sync({ force = false, reposition = false, onlyKeys = null } = {}) {
    if (this.desk.layout === 'none' || (this.desk.progman && !w.fn.IsWindow(this.desk.progman))) this.detectDesktop(true);
    const targets = this.targets();
    const keys = new Set(targets.map((t) => t.key));
    for (const [key, slot] of this.slots) {
      if (!keys.has(key)) { slot.destroy(); this.slots.delete(key); }
    }
    const jobs = [];
    for (const t of targets) {
      let slot = this.slots.get(t.key);
      if (!slot) {
        slot = new Slot(this, t);
        slot.action = this.actionFor(slot); // a new slot starts under the current policy (e.g. stopped)
        this.slots.set(t.key, slot);
      } else if (reposition || JSON.stringify(slot.target.rect) !== JSON.stringify(t.rect)) {
        const dpiChanged = slot.target.scaleFactor !== t.scaleFactor;
        slot.target = t;
        if (slot.view) {
          if (dpiChanged) force = true;
          else slot.view.reposition(t);
        }
      }
      slot.target = t;
      if (onlyKeys && !onlyKeys.includes(t.key)) continue;
      jobs.push(slot.setItem(this.resolveItem(t.key), { force }));
    }
    await Promise.all(jobs);
    this.emitStatus();
  }

  /** Reload every slot showing one of these items (e.g. after a shader was edited). */
  reloadItems(ids) {
    const set = new Set(ids);
    const keys = [...this.slots.values()].filter((s) => set.has(s.itemId)).map((s) => s.key);
    if (keys.length) return this.sync({ force: true, onlyKeys: keys });
    return Promise.resolve();
  }

  /** Property values changed: push them live. */
  valuesChanged(ids) {
    for (const slot of this.slots.values()) {
      if (slot.view && (!ids || ids.includes(slot.view.item.id))) {
        const item = this.library.get(slot.view.item.id);
        if (item) slot.view.updateValues(item);
      }
    }
  }

  // ---------------------------------------------------------------- state

  general() {
    return { fps: this.cfg.performance.fps || 0 };
  }

  volume() {
    return Math.max(0, Math.min(1, (this.cfg.audio.volume ?? 50) / 100));
  }

  actionFor(slot) {
    const p = this.policy.get(slot.key);
    return p ? p.action : 'run';
  }

  pausedFor(slot) {
    return this.userPaused || this.sessionPaused || SEVERITY[this.actionFor(slot)] >= SEVERITY.pause;
  }

  mutedFor(slot) {
    return !!this.cfg.audio.muted || this.userPaused || SEVERITY[this.actionFor(slot)] >= SEVERITY.mute;
  }

  refreshViewState(slot) {
    if (!slot.view) return;
    slot.view.setPaused(this.pausedFor(slot));
    slot.view.applyAudio(this.mutedFor(slot));
  }

  /** Apply the result of the performance policy: Map key → { action, reason }. */
  applyPolicy(policy) {
    this.policy = policy;
    for (const slot of this.slots.values()) {
      const action = this.actionFor(slot);
      const wasStopped = slot.stopped;
      slot.action = action;
      if (action === 'stop' && !wasStopped) {
        slot.token++;
        slot._dropView();
        if (slot.itemId) slot.state = 'stopped';
        this.afterViewsRemoved();
      } else if (action !== 'stop' && wasStopped) {
        if (slot.itemId) {
          const item = this.resolveItem(slot.key);
          slot.itemId = null;
          slot.setItem(item);
        }
      } else {
        this.refreshViewState(slot);
      }
    }
    this.emitStatus();
  }

  setUserPaused(paused) {
    this.userPaused = !!paused;
    log.event('user', paused ? 'paused' : 'resumed');
    for (const slot of this.slots.values()) this.refreshViewState(slot);
    this.emitStatus();
  }

  setSessionPaused(paused) {
    this.sessionPaused = !!paused;
    for (const slot of this.slots.values()) this.refreshViewState(slot);
    this.emitStatus();
  }

  audioSettingsChanged() {
    const vol = this.volume();
    for (const slot of this.slots.values()) {
      if (!slot.view) continue;
      slot.view.setVolume(vol);
      slot.view.applyAudio(this.mutedFor(slot));
    }
    this.emitStatus();
  }

  generalChanged() {
    const g = this.general();
    for (const slot of this.slots.values()) if (slot.view) slot.view.setGeneral(g);
  }

  /** Views that want system audio data right now. */
  audioViews() {
    const out = [];
    for (const slot of this.slots.values()) if (slot.view && slot.view.audioSubscribed && !slot.view.paused) out.push(slot.view);
    return out;
  }

  views() {
    return [...this.slots.values()].map((s) => s.view).filter(Boolean);
  }

  // ---------------------------------------------------------------- health

  onViewLost(slot, view) {
    if (slot.view !== view) return;
    console.warn('[manager] wallpaper window lost; rebuilding');
    log.event('desktop', `wallpaper window lost on ${slot.target.label || slot.key}`);
    slot.view = null;
    this.lost = true;
  }

  /** Why the wallpapers are not (visibly) on the desktop any more, or '' if all is well. */
  diagnoseHealth() {
    if (this.lost) return 'a wallpaper window was lost';
    if (this.desk.progman && !w.fn.IsWindow(this.desk.progman)) return 'Explorer restarted';
    if (this.desk.layout === 'none') return [...this.slots.values()].some((s) => s.itemId) ? 'waiting for Explorer' : '';
    for (const slot of this.slots.values()) {
      const v = slot.view;
      if (!v || !v.att || slot.state !== 'running') continue;
      if (!desktop.isAttached(v.att)) return 'wallpaper window detached from the desktop';
      if (!w.fn.IsWindowVisible(v.hwnd)) {
        // Explorer can hide the layer we live in (e.g. while it changes its own wallpaper). Try
        // showing it again before rebuilding anything.
        if (!w.fn.IsWindowVisible(v.att.parent)) w.fn.ShowWindow(v.att.parent, w.C.SW_SHOWNA);
        if (!w.fn.IsWindowVisible(v.hwnd)) v.show();
        if (!w.fn.IsWindowVisible(v.hwnd)) return 'wallpaper layer hidden by Explorer';
        log.event('desktop', 'wallpaper layer was hidden; shown again');
      }
    }
    if (desktop.workerChanged(this.desk)) return 'Explorer replaced its wallpaper layer';
    return '';
  }

  health() {
    const broken = this.diagnoseHealth();
    if (!broken) {
      this.reattachStreak = 0;
      return;
    }
    // Give a rebuild time to settle, and back off if rebuilding does not fix it (8 s .. 2 min).
    const wait = Math.min(120000, 8000 * 2 ** Math.min(4, this.reattachStreak || 0));
    if (Date.now() - (this.lastReattach || 0) < wait) return;
    this.lastReattach = Date.now();
    this.reattachStreak = (this.reattachStreak || 0) + 1;
    this.lost = false;
    log.event('desktop', `re-attaching: ${broken}`);
    this.reattach();
  }

  /** Re-detect the desktop (e.g. Explorer restarted) and recreate all wallpaper windows. */
  reattach() {
    this.detectDesktop(true);
    if (this.desk.layout === 'none') return Promise.resolve(); // Explorer not back yet; health() will retry
    return this.sync({ force: true }).then(() => {
      setTimeout(() => desktop.refreshIconLayer(this.desk), 300);
    });
  }

  afterViewsRemoved() {
    // On the classic desktop the WorkerW can keep showing our last frame; repaint the real wallpaper.
    if (this.desk.layout === 'classic' && !this.views().length) desktop.refreshWallpaper();
  }

  // ---------------------------------------------------------------- status

  emitStatus() {
    clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => this.emit('status', this.status()), 50);
  }

  status() {
    const displays = this.displays();
    const slots = [...this.slots.values()].map((s) => {
      const p = this.policy.get(s.key);
      let state = s.state;
      let reason = '';
      if (state === 'running' && s.view) {
        if (this.userPaused) { state = 'paused'; reason = 'Paused by you'; }
        else if (this.sessionPaused) { state = 'paused'; reason = 'Screen locked'; }
        else if (p && p.action === 'pause') { state = 'paused'; reason = p.reason; }
        else if (p && p.action === 'mute') { reason = 'Muted: ' + p.reason; }
      } else if (state === 'stopped' && p) reason = p.reason;
      const a = this.assignmentFor(s.key);
      return {
        key: s.key,
        label: s.target.label,
        itemId: s.itemId,
        assignment: a,
        state,
        reason,
        error: s.error,
        fallback: !!(s.view && s.view.fallback),
      };
    });
    return {
      slots,
      displays: displays.map((d) => ({ key: d.key, num: d.num, label: d.label, primary: d.primary, rect: d.rect, dip: d.dip, scaleFactor: d.scaleFactor })),
      layout: this.cfg.layout,
      userPaused: this.userPaused,
      muted: !!this.cfg.audio.muted,
      desktop: { layout: this.desk.layout, method: this.method },
    };
  }

  destroyAll() {
    for (const slot of this.slots.values()) slot.destroy();
    this.slots.clear();
    clearInterval(this.healthTimer);
    if (this.desk.layout === 'classic') desktop.refreshWallpaper();
  }
}

module.exports = { WallpaperManager, WallpaperView, loadItem, wallpaperWebPreferences, harden, HOST_TYPES, SEVERITY };
