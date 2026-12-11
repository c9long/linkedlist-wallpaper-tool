'use strict';
// "Match the Windows background": keeps Windows' own desktop background, per monitor, set to a still of the animated
// wallpaper on that monitor. Windows shows its background before this app has started, so with a matching still there
// is no flash of the old picture at sign-in. The original background is saved first and put back when turned off.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const paths = require('./paths');
const log = require('./log');

const SETTLE_MS = 3000; // let a new wallpaper load and fade in before taking its still
const RETRY_MS = 4000;
const MAX_TRIES = 4;

const hash = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 10);
const sameRect = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch { return false; } };
const samePath = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

class BackgroundMatcher {
  constructor({ settings, manager, library }) {
    this.settings = settings;
    this.manager = manager;
    this.library = library;
    this.timer = null;
    this.busy = false;
    this.again = false;
    this.seen = new Map(); // slot key → { sig, view } applied this session
    this.tries = new Map(); // slot key → failed captures of the current view
    this.dwModule = null;
    this.gen = 0; // bumped on every on/off, so a pass still capturing when it is turned off changes nothing
  }

  get enabled() { return !!this.settings.data.general.matchWindowsBackground; }
  get dir() { return paths.ensureDir(path.join(paths.data(), 'background')); }
  get stateFile() { return path.join(this.dir, 'state.json'); }

  dw(fn) {
    if (!this.dwModule) this.dwModule = require('./desktop-wallpaper');
    return this.dwModule.withDesktopWallpaper(fn);
  }

  start() {
    this.manager.on('status', () => this.schedule());
    this.library.on('changed', () => this.schedule());
    if (this.enabled) this.schedule(SETTLE_MS);
  }

  async setEnabled(on) {
    this.gen++;
    clearTimeout(this.timer);
    this.seen.clear();
    this.tries.clear();
    try {
      if (on) {
        this.saveOriginals();
        log.event('background', 'matching the Windows background to the wallpapers');
        this.schedule(500);
      } else {
        this.restore();
        log.event('background', 'Windows background restored');
      }
    } catch (err) {
      log.event('background', 'failed: ' + err.message);
      throw err;
    }
  }

  schedule(ms = SETTLE_MS) {
    if (!this.enabled) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.run(), ms);
  }

  async run() {
    if (!this.enabled) return;
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    try {
      const retry = await this.update();
      if (retry) this.schedule(RETRY_MS);
    } catch (err) {
      console.warn('[background]', err);
      log.event('background', 'update failed: ' + err.message);
    } finally {
      this.busy = false;
      if (this.again) { this.again = false; this.schedule(500); }
    }
  }

  // ---------------------------------------------------------------- state on disk

  readState() {
    try { return JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch { return null; }
  }

  writeState(state) {
    const tmp = this.stateFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, this.stateFile);
  }

  isOurs(p) { return !!p && samePath(path.dirname(p), this.dir); }

  /** Keep a copy of a monitor's original picture, in case the file is moved or deleted before it is restored. */
  backupEntry(id, file) {
    const entry = { path: file || '', copy: '' };
    if (exists(file)) {
      const copy = path.join(this.dir, 'original-' + hash(id) + path.extname(file).toLowerCase());
      try { fs.copyFileSync(file, copy); entry.copy = copy; } catch (err) { console.warn('[background] backup copy failed', err.message); }
    }
    return entry;
  }

  /** Save Windows' current background (once: a later enable keeps the first backup). */
  saveOriginals() {
    const old = this.readState();
    if (old && old.original) return old;
    const state = this.dw((dw) => {
      const original = { position: dw.position(), color: dw.color(), slideshow: dw.slideshow(), monitors: {} };
      for (const m of dw.monitors()) {
        const file = dw.get(m.id);
        if (!this.isOurs(file)) original.monitors[m.id] = this.backupEntry(m.id, file);
      }
      return { original, applied: {} };
    });
    this.writeState(state);
    return state;
  }

  /** Put the saved background back and delete the stills. */
  restore() {
    const state = this.readState();
    if (state && state.original) {
      const o = state.original;
      this.dw((dw) => {
        if (o.slideshow) {
          try { dw.setSlideshow(o.slideshow); } catch (err) { console.warn('[background] slideshow not restored', err.message); }
        }
        if (!o.slideshow) {
          for (const m of dw.monitors()) {
            // Only replace our own stills: a picture chosen in Windows Settings since then stays.
            if (!this.isOurs(dw.get(m.id))) continue;
            const file = this.restorableFile(o.monitors[m.id] || Object.values(o.monitors)[0]);
            if (file !== null) dw.set(m.id, file);
          }
        }
        if (typeof o.color === 'number') try { dw.setColor(o.color); } catch { /* keep going */ }
        if (typeof o.position === 'number') dw.setPosition(o.position);
      });
    }
    // Windows has read the files it shows now: ours can go (the restored originals keep their copies only if needed).
    const keep = new Set();
    if (state && state.original) {
      for (const e of Object.values(state.original.monitors)) if (e.copy && !exists(e.path)) keep.add(path.resolve(e.copy).toLowerCase());
    }
    for (const f of fs.readdirSync(this.dir)) {
      const full = path.join(this.dir, f);
      if (keep.has(path.resolve(full).toLowerCase())) continue;
      try { fs.unlinkSync(full); } catch { /* in use, try next time */ }
    }
  }

  /** The file to put back for a backup entry: the original, its copy, '' for a solid color, or null to leave as is. */
  restorableFile(e) {
    if (!e) return null;
    if (exists(e.path)) return e.path;
    if (exists(e.copy)) return e.copy;
    return e.path === '' ? '' : null;
  }

  // ---------------------------------------------------------------- matching

  signature(slot) {
    const item = this.library.get(slot.itemId);
    return JSON.stringify({ item: slot.itemId, values: item ? item.values || {} : null, rect: slot.target.rect, span: !!slot.target.span });
  }

  /** Which slots need a new still (or their original back), without asking Windows anything. */
  dirtySlots() {
    const out = [];
    for (const slot of this.manager.slots.values()) {
      if (!slot.target) continue;
      const sig = slot.state === 'empty' ? 'empty:' + JSON.stringify(slot.target.rect) : this.signature(slot);
      const view = slot.state === 'empty' ? null : slot.view;
      if (slot.state !== 'empty' && (slot.state !== 'running' || !view || !view.wc)) continue;
      const seen = this.seen.get(slot.key);
      if (!seen || seen.sig !== sig || seen.view !== view) out.push(slot);
    }
    return out;
  }

  /** One pass: set a still for every display whose wallpaper changed. Returns true to try again soon. */
  async update() {
    const gen = this.gen;
    const loading = [...this.manager.slots.values()].some((s) => s.state === 'loading');
    const dirty = this.dirtySlots();
    if (!dirty.length) return loading;
    let state = this.readState();
    if (!state || !state.original) state = this.saveOriginals();
    const monitors = this.dw((dw) => dw.monitors().map((m) => ({ ...m, current: dw.get(m.id) })));
    let changed = false;

    // Monitors added since the backup, or a background picked in Windows Settings while this was on: that picture
    // becomes the one to restore, and the monitor gets its still again.
    const first = Object.values(state.original.monitors)[0];
    const redo = new Set();
    for (const m of monitors) {
      const e = state.original.monitors[m.id];
      if (!e || (!state.original.slideshow && m.current && !this.isOurs(m.current) && !samePath(m.current, e.path))) {
        state.original.monitors[m.id] = this.backupEntry(m.id, this.isOurs(m.current) ? (first ? first.path : '') : m.current);
        if (state.applied[m.id]) delete state.applied[m.id];
        if (e) redo.add(m.id);
        changed = true;
      }
    }
    if (redo.size) {
      for (const slot of this.manager.slots.values()) {
        if (dirty.includes(slot) || slot.state !== 'running' || !slot.view || !slot.view.wc) continue;
        if (monitors.some((m) => redo.has(m.id) && overlap(m.rect, slot.target.rect) > 0)) { this.seen.delete(slot.key); dirty.push(slot); }
      }
    }

    const wanted = new Map(); // monitor id → { slot, sig, monitor }
    const restoreIds = new Set();
    let retry = loading;
    for (const slot of dirty) {
      const covered = monitors.filter((m) => (slot.target.span ? overlap(m.rect, slot.target.rect) > 0 : sameRect(m.rect, slot.target.rect)));
      const mons = covered.length || slot.target.span ? covered : monitors.filter((m) => overlap(m.rect, slot.target.rect) > (m.rect.width * m.rect.height) / 2);
      if (slot.state === 'empty') {
        mons.forEach((m) => restoreIds.add(m.id));
        this.seen.set(slot.key, { sig: 'empty:' + JSON.stringify(slot.target.rect), view: null });
        continue;
      }
      const sig = this.signature(slot);
      const seen = this.seen.get(slot.key);
      // First look this session: the still from last time is still right if nothing about the wallpaper changed.
      if (!seen && mons.length && mons.every((m) => {
        const a = state.applied[m.id];
        return a && a.sig === sig && samePath(a.file, m.current) && exists(a.file);
      })) { this.seen.set(slot.key, { sig, view: slot.view }); continue; }
      for (const m of mons) wanted.set(m.id, { slot, sig, monitor: m });
      if (!mons.length) this.seen.set(slot.key, { sig, view: slot.view });
    }

    // Take one capture per slot, then cut it per monitor.
    const bySlot = new Map();
    for (const w of wanted.values()) {
      if (!bySlot.has(w.slot)) bySlot.set(w.slot, []);
      bySlot.get(w.slot).push(w);
    }
    const sets = [];
    for (const [slot, list] of bySlot) {
      const view = slot.view;
      let img = null;
      try { img = await view.wc.capturePage(); } catch (err) { console.warn('[background] capture failed', err.message); }
      if (slot.view !== view) { retry = true; continue; } // replaced while capturing
      if (!img || img.isEmpty() || this.blank(img)) {
        const n = (this.tries.get(slot.key) || 0) + 1;
        this.tries.set(slot.key, n);
        if (n < MAX_TRIES) retry = true;
        else { this.seen.set(slot.key, { sig: list[0].sig, view }); this.tries.delete(slot.key); log.event('background', `no still for ${slot.target.label}: the wallpaper showed nothing to capture`); }
        continue;
      }
      this.tries.delete(slot.key);
      const size = img.getSize();
      const tr = slot.target.rect;
      for (const w of list) {
        const m = w.monitor;
        let part = img;
        if (!sameRect(m.rect, tr)) {
          const sx = size.width / tr.width;
          const sy = size.height / tr.height;
          const x = Math.max(0, Math.round((m.rect.x - tr.x) * sx));
          const y = Math.max(0, Math.round((m.rect.y - tr.y) * sy));
          part = img.crop({ x, y, width: Math.min(size.width - x, Math.round(m.rect.width * sx)), height: Math.min(size.height - y, Math.round(m.rect.height * sy)) });
        }
        const ps = part.getSize();
        if (ps.width !== m.rect.width || ps.height !== m.rect.height) part = part.resize({ width: m.rect.width, height: m.rect.height, quality: 'best' });
        const file = path.join(this.dir, 'still-' + hash(m.id) + '-' + Date.now().toString(36) + '.jpg');
        fs.writeFileSync(file, part.toJPEG(92));
        sets.push({ id: m.id, file, sig: w.sig });
      }
      this.seen.set(slot.key, { sig: list[0].sig, view });
    }

    if (gen !== this.gen || !this.enabled) {
      for (const s of sets) try { fs.unlinkSync(s.file); } catch { /* gone */ }
      return false;
    }
    const t0 = Date.now();
    if (sets.length || restoreIds.size) {
      this.dw((dw) => {
        if (sets.length && dw.position() !== this.dwModule.POSITION.fill) dw.setPosition(this.dwModule.POSITION.fill);
        for (const s of sets) {
          dw.set(s.id, s.file);
          const old = state.applied[s.id];
          state.applied[s.id] = { sig: s.sig, file: s.file };
          if (old && old.file && !samePath(old.file, s.file)) try { fs.unlinkSync(old.file); } catch { /* gone */ }
          changed = true;
        }
        for (const id of restoreIds) {
          const file = this.restorableFile(state.original.monitors[id]);
          const m = monitors.find((x) => x.id === id);
          if (file === null || (m && samePath(m.current, file)) || (m && file === '' && !m.current)) continue;
          dw.set(id, file);
          const old = state.applied[id];
          delete state.applied[id];
          if (old && old.file) try { fs.unlinkSync(old.file); } catch { /* gone */ }
          changed = true;
        }
      });
    }
    if (sets.length) log.event('background', `Windows background set to a still of the wallpaper on ${sets.length} monitor${sets.length === 1 ? '' : 's'} (${Date.now() - t0} ms)`);
    if (changed) this.writeState(state);
    return retry;
  }

  /** True when a capture is all black (the page has not painted yet). */
  blank(img) {
    const small = img.resize({ width: 48, height: 27 });
    const px = small.toBitmap();
    for (let i = 0; i < px.length; i += 4) if (px[i] > 10 || px[i + 1] > 10 || px[i + 2] > 10) return false;
    return true;
  }
}

module.exports = { BackgroundMatcher };
