'use strict';
// The personal wallpaper library: everything the user has added (files, folders, web pages, URLs,
// Wallpaper Engine project folders, shader and scene creations) plus the bundled built-in wallpapers.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const paths = require('./paths');
const { normalizeProjectProps, cleanLabel } = require('./props');
const scenes = require('./scenes');

const VIDEO_EXT = new Set(['.mp4', '.m4v', '.webm', '.mov', '.mkv', '.ogv']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.jfif', '.pjpeg', '.png', '.apng', '.gif', '.webp', '.avif', '.bmp', '.svg']);
const WEB_EXT = new Set(['.html', '.htm']);
const SHADER_EXT = new Set(['.glsl', '.frag', '.fs']);

const MAX_SCAN_FILES = 5000;
const MAX_SCAN_DEPTH = 6;

function newId() {
  return crypto.randomBytes(6).toString('hex');
}

function readJson(file) {
  let s = fs.readFileSync(file, 'utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  return JSON.parse(s);
}

function titleFromPath(p) {
  return path.basename(p, path.extname(p)).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || path.basename(p);
}

function normKey(p) {
  return /^[a-z]+:\/\//i.test(p) ? p : path.resolve(p).toLowerCase();
}

function typeForFile(file) {
  const ext = path.extname(file).toLowerCase();
  if (VIDEO_EXT.has(ext)) return 'video';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (WEB_EXT.has(ext)) return 'web';
  if (SHADER_EXT.has(ext)) return 'shader';
  return null;
}

/** Normalizes YouTube links to an embeddable, autoplaying, looping, chrome-less player URL. */
function normalizeUrl(raw) {
  let url;
  try { url = new URL(raw.trim()); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.replace(/^www\.|^m\./, '');
  let vid = null;
  if (host === 'youtube.com' && url.pathname === '/watch') vid = url.searchParams.get('v');
  else if (host === 'youtu.be') vid = url.pathname.slice(1);
  else if (host === 'youtube.com' && url.pathname.startsWith('/shorts/')) vid = url.pathname.split('/')[2];
  if (vid && /^[\w-]{6,}$/.test(vid)) {
    return `https://www.youtube.com/embed/${vid}?autoplay=1&mute=1&loop=1&playlist=${vid}&controls=0&modestbranding=1&playsinline=1&rel=0`;
  }
  return url.href;
}

class Library extends EventEmitter {
  /** @param {import('./store').JsonStore} store data: { items: [], hiddenBuiltins: [] } */
  constructor(store) {
    super();
    this.store = store;
    this.items = store.data.items;
  }

  get(id) {
    return this.items.find((i) => i.id === id) || null;
  }

  /**
   * Scenes and shaders made in the app live in the data folder, and the library saves their full paths.
   * If the data folder moved (it was renamed in 1.5.0), point them at the same files in the current one.
   */
  repairPaths() {
    let changed = false;
    for (const i of this.items) {
      if (i.origin !== 'created' || typeof i.source !== 'string') continue;
      let source = null;
      try {
        if (i.type === 'scene' && i.sceneId) source = path.join(scenes.dirOf(i.sceneId), 'scene.json');
        else if (i.type === 'shader') source = path.join(paths.creations(), path.basename(i.source));
      } catch { continue; }
      if (!source || source === i.source || !fs.existsSync(source)) continue;
      i.source = source;
      if (i.type === 'scene') i.root = path.dirname(source);
      changed = true;
    }
    if (changed) this.store.save();
    return changed;
  }

  changed(ids) {
    this.store.save();
    this.emit('changed', ids || null);
  }

  /** Items as sent to the UI (adds computed fields). */
  snapshot() {
    const thumbDir = paths.thumbs();
    return this.items.map((i) => ({
      ...i,
      missing: i.type !== 'url' && !!i.source && !fs.existsSync(i.source),
      thumbUrl: i.thumb ? paths.fileUrl(path.join(thumbDir, i.thumb)) + '?r=' + (i.thumbRev || 0) : null,
      sourceUrl: i.type === 'url' ? i.source : i.source ? paths.fileUrl(i.source) : null,
    }));
  }

  _push(item) {
    const full = {
      id: newId(),
      title: 'Untitled',
      tags: [],
      favorite: false,
      values: {},
      addedAt: Date.now(),
      thumb: null,
      thumbRev: 0,
      ...item,
    };
    this.items.push(full);
    return full;
  }

  _findBySource(source) {
    const key = normKey(source);
    return this.items.find((i) => i.source && normKey(i.source) === key) || null;
  }

  // ---------------------------------------------------------------- built-ins

  /** Make sure bundled wallpapers exist in the library and point at the current install path. */
  syncBuiltins() {
    const hidden = new Set(this.store.data.hiddenBuiltins || []);
    const found = [];
    let dirs = [];
    try { dirs = fs.readdirSync(paths.builtin, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { /* none */ }
    for (const d of dirs) {
      const dir = path.join(paths.builtin, d.name);
      try {
        const pj = readJson(path.join(dir, 'project.json'));
        found.push({
          builtinId: 'web:' + d.name,
          type: 'web',
          title: pj.title || d.name,
          description: pj.description || '',
          source: path.join(dir, pj.file || 'index.html'),
          root: dir,
          propDefs: normalizeProjectProps(pj.general && pj.general.properties),
          tags: Array.isArray(pj.tags) ? pj.tags : [],
        });
      } catch (err) {
        console.warn('[library] bad builtin', d.name, err.message);
      }
    }
    let shaders = [];
    try { shaders = readJson(path.join(paths.shaders, 'index.json')); } catch { /* none */ }
    for (const s of shaders) {
      found.push({
        builtinId: 'shader:' + s.id,
        type: 'shader',
        title: s.title,
        description: s.description || '',
        source: path.join(paths.shaders, s.file),
        tags: s.tags || ['Shader'],
      });
    }
    let builtinScenes = [];
    try { builtinScenes = readJson(path.join(paths.builtinScenes, 'index.json')); } catch { /* none */ }
    for (const s of builtinScenes) {
      const dir = path.join(paths.builtinScenes, s.dir || s.id);
      try {
        const scene = scenes.sanitize(readJson(path.join(dir, 'scene.json')));
        found.push({
          builtinId: 'scene:' + s.id,
          type: 'scene',
          title: s.title || scene.title,
          description: s.description || '',
          source: path.join(dir, 'scene.json'),
          root: dir,
          propDefs: scenes.propDefsFor(scene),
          tags: ['Scene', ...(s.tags || [])],
          size: [scene.width, scene.height],
          resolutions: scenes.resolutionNames(scene),
        });
      } catch (err) {
        console.warn('[library] bad builtin scene', s.id, err.message);
      }
    }

    let changed = false;
    for (const b of found) {
      if (hidden.has(b.builtinId)) continue;
      const existing = this.items.find((i) => i.builtinId === b.builtinId);
      if (existing) {
        // Refresh install-dependent fields, keep the user's own values/favorite/title edits.
        if (existing.source !== b.source || JSON.stringify(existing.propDefs) !== JSON.stringify(b.propDefs) || existing.root !== b.root ||
          JSON.stringify(existing.size) !== JSON.stringify(b.size) || JSON.stringify(existing.resolutions) !== JSON.stringify(b.resolutions)) {
          Object.assign(existing, { source: b.source, root: b.root, propDefs: b.propDefs, size: b.size, resolutions: b.resolutions });
          changed = true;
        }
      } else {
        this._push({ ...b, origin: 'builtin', addedAt: 0 });
        changed = true;
      }
    }
    if (changed) this.changed();
    return changed;
  }

  restoreBuiltins() {
    this.store.data.hiddenBuiltins = [];
    this.syncBuiltins();
    this.changed();
  }

  // ---------------------------------------------------------------- imports

  /** Import any mix of files and folders. Returns { added: Item[], skipped: [{path, reason}] }. */
  importPaths(list) {
    const result = { added: [], skipped: [] };
    const state = { count: 0 };
    for (const p of list) {
      let st;
      try { st = fs.statSync(p); } catch { result.skipped.push({ path: p, reason: 'Not found' }); continue; }
      if (st.isDirectory()) this._scanDir(p, 0, result, state);
      else this._importFile(p, result);
    }
    if (result.added.length) this.changed(result.added.map((i) => i.id));
    return result;
  }

  _scanDir(dir, depth, result, state) {
    if (scenes.isSceneFolder(dir)) {
      this._importScene(dir, result);
      return;
    }
    if (fs.existsSync(path.join(dir, 'project.json'))) {
      this._importProject(dir, result);
      return;
    }
    if (depth > MAX_SCAN_DEPTH) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) {
      result.skipped.push({ path: dir, reason: err.code === 'EPERM' || err.code === 'EACCES' ? 'Access denied' : err.message });
      return;
    }
    const hasIndex = entries.some((e) => e.isFile() && /^index\.html?$/i.test(e.name));
    if (hasIndex && depth > 0) {
      // A folder that is a self-contained web page: import it as one web wallpaper.
      const idx = entries.find((e) => e.isFile() && /^index\.html?$/i.test(e.name));
      this._importFile(path.join(dir, idx.name), result, path.basename(dir));
      return;
    }
    for (const e of entries) {
      if (state.count >= MAX_SCAN_FILES) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        this._scanDir(full, depth + 1, result, state);
      } else if (e.isFile()) {
        const type = typeForFile(full);
        // When scanning folders, loose .html files are usually not wallpapers; only take media + shaders.
        if (!type || (type === 'web' && depth > 0)) continue;
        state.count++;
        this._importFile(full, result);
      }
    }
  }

  _importFile(file, result, titleOverride) {
    if (path.basename(file).toLowerCase() === 'scene.json' && scenes.isSceneFolder(path.dirname(file))) {
      this._importScene(path.dirname(file), result);
      return;
    }
    if (path.basename(file).toLowerCase() === 'project.json') {
      this._importProject(path.dirname(file), result);
      return;
    }
    const type = typeForFile(file);
    if (!type) { result.skipped.push({ path: file, reason: 'Unsupported file type' }); return; }
    if (type === 'web' && fs.existsSync(path.join(path.dirname(file), 'project.json'))) {
      this._importProject(path.dirname(file), result);
      return;
    }
    if (this._findBySource(file)) { result.skipped.push({ path: file, reason: 'Already in library' }); return; }
    const item = this._push({
      type,
      title: titleOverride || titleFromPath(file),
      source: file,
      root: type === 'web' ? path.dirname(file) : undefined,
      origin: 'file',
      propDefs: type === 'web' ? {} : undefined,
    });
    result.added.push(item);
  }

  _importProject(dir, result) {
    let pj;
    try { pj = readJson(path.join(dir, 'project.json')); } catch (err) {
      result.skipped.push({ path: dir, reason: 'Unreadable project.json' });
      return;
    }
    const type = String(pj.type || '').toLowerCase();
    if (type !== 'video' && type !== 'web') {
      result.skipped.push({ path: dir, reason: `"${type || 'unknown'}" projects are not supported (video and web only)` });
      return;
    }
    const file = pj.file ? path.join(dir, pj.file) : null;
    if (!file || !fs.existsSync(file)) { result.skipped.push({ path: dir, reason: 'Wallpaper file missing' }); return; }
    if (this._findBySource(file)) { result.skipped.push({ path: dir, reason: 'Already in library' }); return; }
    const preview = pj.preview ? path.join(dir, pj.preview) : null;
    const item = this._push({
      type,
      title: cleanLabel(pj.title, path.basename(dir)),
      description: typeof pj.description === 'string' ? pj.description.slice(0, 2000) : '',
      source: file,
      root: dir,
      origin: 'project',
      propDefs: type === 'web' ? normalizeProjectProps(pj.general && pj.general.properties) : undefined,
      tags: Array.isArray(pj.tags) ? pj.tags.map(String).slice(0, 12) : [],
      preview: preview && fs.existsSync(preview) ? preview : null,
    });
    result.added.push(item);
  }

  /** A scene folder made by this app (an export, or one of ours whose library entry was lost). */
  _importScene(dir, result) {
    const own = path.resolve(dir).toLowerCase().startsWith(path.resolve(scenes.root()).toLowerCase() + path.sep);
    if (own) {
      if (this.items.some((i) => i.type === 'scene' && i.root && path.resolve(i.root).toLowerCase() === path.resolve(dir).toLowerCase())) {
        result.skipped.push({ path: dir, reason: 'Already in library' });
        return;
      }
      const sceneId = path.basename(dir);
      try {
        result.added.push(this.addScene(sceneId, scenes.sanitize(scenes.read(sceneId)), { silent: true }));
      } catch (err) {
        result.skipped.push({ path: dir, reason: err.message });
      }
      return;
    }
    // A folder we already copied in once is not copied again (as long as that copy is still in the library).
    const from = normKey(path.resolve(dir));
    if (this.items.some((i) => i.type === 'scene' && i.importedFrom && normKey(i.importedFrom) === from)) {
      result.skipped.push({ path: dir, reason: 'Already in library' });
      return;
    }
    try {
      const { sceneId, scene } = scenes.importFolder(dir);
      const item = this.addScene(sceneId, scene, { silent: true });
      item.importedFrom = path.resolve(dir);
      result.added.push(item);
    } catch (err) {
      result.skipped.push({ path: dir, reason: 'Could not import scene: ' + err.message });
    }
  }

  // ---------------------------------------------------------------- scenes

  addScene(sceneId, scene, { silent = false, values } = {}) {
    const dir = scenes.dirOf(sceneId);
    const item = this._push({
      type: 'scene',
      title: String(scene.title || 'My scene').slice(0, 200),
      source: path.join(dir, 'scene.json'),
      root: dir,
      sceneId,
      origin: 'created',
      propDefs: scenes.propDefsFor(scene),
      tags: ['Scene'],
      size: [scene.width, scene.height],
      resolutions: scenes.resolutionNames(scene),
      values: values ? { ...values } : {},
    });
    if (!silent) this.changed([item.id]);
    return item;
  }

  updateScene(id, scene) {
    const item = this.get(id);
    if (!item || item.type !== 'scene') throw new Error('Not a scene');
    item.title = String(scene.title || item.title).slice(0, 200);
    item.propDefs = scenes.propDefsFor(scene);
    item.size = [scene.width, scene.height];
    item.resolutions = scenes.resolutionNames(scene);
    // Drop saved toggles for layers that are no longer exposed.
    if (item.values) for (const k of Object.keys(item.values)) if (k.startsWith('layer_') && !(k in item.propDefs)) delete item.values[k];
    this.changed([item.id]);
    return item;
  }

  addUrl(rawUrl, title) {
    const url = normalizeUrl(rawUrl || '');
    if (!url) throw new Error('That does not look like a valid http(s) URL.');
    if (this._findBySource(url)) throw new Error('That URL is already in your library.');
    let t = title && title.trim();
    if (!t) { try { t = new URL(rawUrl).hostname.replace(/^www\./, ''); } catch { t = 'Web page'; } }
    const item = this._push({ type: 'url', title: t, source: url, origin: 'url', propDefs: {} });
    this.changed([item.id]);
    return item;
  }

  // ---------------------------------------------------------------- edits

  update(id, patch) {
    const item = this.get(id);
    if (!item) throw new Error('Item not found');
    const allowed = ['title', 'favorite', 'tags', 'description'];
    for (const k of allowed) if (k in patch) item[k] = patch[k];
    if (typeof item.title === 'string') item.title = item.title.slice(0, 200);
    this.changed([id]);
    return item;
  }

  setValues(id, values) {
    const item = this.get(id);
    if (!item) throw new Error('Item not found');
    item.values = { ...(item.values || {}), ...values };
    this.changed([id]);
    return item;
  }

  resetValues(id) {
    const item = this.get(id);
    if (!item) throw new Error('Item not found');
    item.values = {};
    this.changed([id]);
    return item;
  }

  remove(ids) {
    const set = new Set(ids);
    const hidden = new Set(this.store.data.hiddenBuiltins || []);
    const removed = [];
    this.store.data.items = this.items = this.items.filter((i) => {
      if (!set.has(i.id)) return true;
      if (i.builtinId) hidden.add(i.builtinId);
      removed.push(i);
      return false;
    });
    this.store.data.hiddenBuiltins = [...hidden];
    for (const i of removed) {
      if (i.thumb) fs.rm(path.join(paths.thumbs(), i.thumb), { force: true }, () => {});
      // Shaders and scenes created inside the app live in our data folder; delete them with the item.
      if (i.origin === 'created' && i.type === 'shader' && i.source && i.source.startsWith(paths.creations())) fs.rm(i.source, { force: true }, () => {});
      if (i.origin === 'created' && i.type === 'scene' && i.sceneId) {
        try { scenes.remove(i.sceneId); } catch (err) { console.warn('[library] scene folder not removed', err.message); }
      }
    }
    this.changed(ids);
    return removed;
  }

  setThumb(id, fileName) {
    const item = this.get(id);
    if (!item) return;
    item.thumb = fileName;
    item.thumbRev = (item.thumbRev || 0) + 1;
    this.changed([id]);
  }

  // ---------------------------------------------------------------- shaders

  readShader(id) {
    const item = this.get(id);
    if (!item || item.type !== 'shader') throw new Error('Not a shader');
    return fs.readFileSync(item.source, 'utf8');
  }

  /** Save shader code. Built-in or external shaders are never overwritten: a copy is created instead. */
  saveShader({ id, title, code, asNew }) {
    const existing = id ? this.get(id) : null;
    const editable = existing && existing.origin === 'created' && !asNew;
    if (editable) {
      fs.writeFileSync(existing.source, code, 'utf8');
      if (title) existing.title = title.slice(0, 200);
      existing.thumbRev = (existing.thumbRev || 0); // thumbnail regenerated by caller
      this.changed([existing.id]);
      return existing;
    }
    const fileId = newId();
    const file = path.join(paths.creations(), fileId + '.glsl');
    fs.writeFileSync(file, code, 'utf8');
    const item = this._push({
      type: 'shader',
      title: (title || (existing ? existing.title + ' (copy)' : 'My shader')).slice(0, 200),
      source: file,
      origin: 'created',
      tags: ['Shader'],
      values: existing ? { ...(existing.values || {}) } : {},
    });
    this.changed([item.id]);
    return item;
  }
}

module.exports = { Library, typeForFile, normalizeUrl, VIDEO_EXT, IMAGE_EXT };
