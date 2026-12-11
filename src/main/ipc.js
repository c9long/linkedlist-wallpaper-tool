'use strict';
// IPC surface for the control UI. All channels are prefixed "fwe:".

const fs = require('fs');
const path = require('path');
const { app, ipcMain, dialog, shell, screen } = require('electron');
const paths = require('./paths');
const desktop = require('./desktop');
const { deepMerge } = require('./store');
const { schemaFor, TYPE_SCHEMAS, WEB_EXTRA } = require('./props');
const { VIDEO_EXT, IMAGE_EXT } = require('./library');
const scenes = require('./scenes');

function applyLoginItem(enabled) {
  try {
    const args = app.isPackaged ? ['--hidden'] : [path.resolve(app.getAppPath()), '--hidden'];
    app.setLoginItemSettings({ openAtLogin: !!enabled, path: process.execPath, args });
  } catch (err) {
    console.warn('[ipc] login item failed', err.message);
  }
}

function registerIpc(ctx) {
  const { settings, library, playlists, manager, thumbs } = ctx;

  const send = (channel, data) => {
    const ui = ctx.ui;
    if (ui && !ui.isDestroyed()) ui.webContents.send('fwe:' + channel, data);
  };

  let libTimer = null;
  library.on('changed', () => {
    clearTimeout(libTimer);
    libTimer = setTimeout(() => send('library', library.snapshot()), 60);
  });
  playlists.on('changed', () => send('playlists', playlists.list()));
  manager.on('status', (s) => send('status', s));
  const pushSettings = () => send('settings', settings.data);

  const handle = (name, fn) => ipcMain.handle('fwe:' + name, async (e, ...args) => {
    if (!ctx.ui || e.sender !== ctx.ui.webContents) throw new Error('Unauthorized');
    return fn(...args);
  });

  const importResult = (res) => {
    if (res.added.length) thumbs.enqueue(res.added.map((i) => i.id));
    return { added: res.added.map((i) => i.id), skipped: res.skipped.slice(0, 50), skippedCount: res.skipped.length };
  };

  // ------------------------------------------------------------------ state

  handle('state', () => ({
    library: library.snapshot(),
    playlists: playlists.list(),
    settings: settings.data,
    status: manager.status(),
    typeSchemas: TYPE_SCHEMAS,
    webExtra: WEB_EXTRA,
    info: {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      os: require('os').release(),
      dataPath: paths.data(),
      methods: desktop.METHODS,
    },
  }));

  handle('schema', (id) => {
    const item = library.get(id);
    return item ? schemaFor(item) : {};
  });

  // ------------------------------------------------------------------ library

  const mediaFilters = [
    { name: 'Wallpapers', extensions: [...VIDEO_EXT, ...IMAGE_EXT, '.html', '.htm', '.glsl', '.frag', '.json'].map((e) => e.replace('.', '')) },
    { name: 'Videos', extensions: [...VIDEO_EXT].map((e) => e.slice(1)) },
    { name: 'Images', extensions: [...IMAGE_EXT].map((e) => e.slice(1)) },
    { name: 'Web pages', extensions: ['html', 'htm'] },
    { name: 'All files', extensions: ['*'] },
  ];

  handle('library:pickFiles', async () => {
    const r = await dialog.showOpenDialog(ctx.ui, { title: 'Add wallpapers', properties: ['openFile', 'multiSelections'], filters: mediaFilters });
    if (r.canceled || !r.filePaths.length) return null;
    return importResult(library.importPaths(r.filePaths));
  });

  handle('library:pickFolder', async () => {
    const r = await dialog.showOpenDialog(ctx.ui, { title: 'Import a folder of wallpapers', properties: ['openDirectory', 'multiSelections'] });
    if (r.canceled || !r.filePaths.length) return null;
    return importResult(library.importPaths(r.filePaths));
  });

  handle('library:addPaths', (list) => {
    if (!Array.isArray(list)) throw new Error('Expected a list of paths');
    return importResult(library.importPaths(list.filter((p) => typeof p === 'string' && p)));
  });

  handle('library:addUrl', ({ url, title }) => {
    const item = library.addUrl(String(url || ''), String(title || ''));
    thumbs.enqueue([item.id]);
    return item.id;
  });

  handle('library:update', (id, patch) => { library.update(id, patch || {}); return true; });

  handle('library:setValues', (id, values) => {
    library.setValues(id, values || {});
    manager.valuesChanged([id]);
    return true;
  });

  handle('library:resetValues', (id) => {
    library.resetValues(id);
    manager.valuesChanged([id]);
    return true;
  });

  handle('library:remove', (ids) => {
    const removed = library.remove(ids);
    const set = new Set(ids);
    playlists.pruneItems(ids);
    const a = settings.data.assignments;
    for (const [k, v] of Object.entries(a)) if (v && v.kind === 'item' && set.has(v.id)) delete a[k];
    settings.save();
    pushSettings();
    manager.sync();
    return removed.length;
  });

  handle('library:regenerateThumb', (ids) => { thumbs.enqueue(ids === 'all' ? library.items.map((i) => i.id) : ids, { force: true }); return true; });

  handle('library:showInFolder', (id) => {
    const item = library.get(id);
    if (!item) return false;
    if (item.type === 'url') { shell.openExternal(item.source); return true; }
    if (fs.existsSync(item.source)) shell.showItemInFolder(item.source);
    return true;
  });

  handle('library:restoreBuiltins', () => {
    library.restoreBuiltins();
    thumbs.fillMissing();
    return true;
  });

  // ------------------------------------------------------------------ assignments

  handle('apply', ({ target, assignment }) => {
    const a = settings.data.assignments;
    const value = assignment && assignment.kind && assignment.kind !== 'none' ? { kind: assignment.kind, id: assignment.id } : { kind: 'none' };
    if (settings.data.layout === 'span') {
      a.span = value;
    } else if (target === 'all' || target === '*') {
      for (const k of Object.keys(a)) if (k !== 'span') delete a[k];
      if (value.kind !== 'none') a['*'] = value;
    } else {
      a[String(target)] = value;
    }
    // Restart playlists from the beginning when they are (re)assigned.
    if (value.kind === 'playlist') {
      for (const [k, st] of Object.entries(settings.data.playlistState)) if (st.playlistId === value.id && (target === 'all' || k === target || k === 'span')) delete settings.data.playlistState[k];
    }
    settings.save();
    pushSettings();
    return manager.sync().then(() => true);
  });

  // ------------------------------------------------------------------ playlists

  handle('playlists:create', (data) => playlists.create(data || {}));
  handle('playlists:update', (id, patch) => {
    const pl = playlists.update(id, patch || {});
    manager.sync();
    return pl;
  });
  handle('playlists:remove', (id) => { playlists.remove(id); pushSettings(); manager.sync(); return true; });
  handle('playlists:addItems', (id, itemIds) => { const pl = playlists.addItems(id, itemIds || []); manager.sync(); return pl; });
  handle('playlists:next', (key) => nextWallpaper(ctx, key));

  // ------------------------------------------------------------------ settings & control

  handle('settings:set', (patch) => {
    const before = JSON.parse(JSON.stringify(settings.data));
    deepMerge(settings.data, patch || {});
    settings.save();
    const s = settings.data;
    if (s.general.startWithWindows !== before.general.startWithWindows) applyLoginItem(s.general.startWithWindows);
    if (s.general.matchWindowsBackground !== before.general.matchWindowsBackground && ctx.background) {
      ctx.background.setEnabled(s.general.matchWindowsBackground).catch((err) => console.warn('[background]', err.message));
    }
    if (s.layout !== before.layout) manager.sync();
    if (s.performance.fps !== before.performance.fps) manager.generalChanged();
    if (JSON.stringify(s.performance) !== JSON.stringify(before.performance)) { ctx.policy.last = ''; ctx.policy.tick(); }
    if (s.audio.volume !== before.audio.volume || s.audio.muted !== before.audio.muted) manager.audioSettingsChanged();
    if (s.audio.visualizer !== before.audio.visualizer) ctx.audio.update();
    if (s.desktop.method !== before.desktop.method) manager.reattach();
    pushSettings();
    ctx.tray && ctx.tray.refresh();
    return s;
  });

  handle('control:pause', (paused) => {
    manager.setUserPaused(typeof paused === 'boolean' ? paused : !manager.userPaused);
    ctx.tray && ctx.tray.refresh();
    return manager.userPaused;
  });

  handle('control:mute', (muted) => {
    settings.data.audio.muted = typeof muted === 'boolean' ? muted : !settings.data.audio.muted;
    settings.save();
    manager.audioSettingsChanged();
    pushSettings();
    ctx.tray && ctx.tray.refresh();
    return settings.data.audio.muted;
  });

  // ------------------------------------------------------------------ shaders

  handle('shader:read', (id) => library.readShader(id));

  handle('shader:templates', () => {
    try {
      const list = JSON.parse(fs.readFileSync(path.join(paths.shaders, 'index.json'), 'utf8'));
      return list.map((s) => ({ id: s.id, title: s.title, code: fs.readFileSync(path.join(paths.shaders, s.file), 'utf8') }));
    } catch {
      return [];
    }
  });

  handle('shader:save', async (data) => {
    const item = library.saveShader(data || {});
    thumbs.enqueue([item.id], { force: true });
    await manager.reloadItems([item.id]);
    return item.id;
  });

  // ------------------------------------------------------------------ scenes

  const imageName = (f) => path.basename(f, path.extname(f)).replace(/[_]+/g, ' ').trim() || 'Image';
  const sceneItem = (id) => {
    const item = library.get(id);
    if (!item || item.type !== 'scene' || !(item.sceneId || item.root)) throw new Error('That is not a scene');
    return item;
  };

  handle('scene:new', () => {
    const d = scenes.createDraft();
    const r = screen.dipToScreenRect(null, screen.getPrimaryDisplay().bounds);
    return { sceneId: d.sceneId, baseUrl: d.baseUrl, scene: scenes.emptyScene({ width: r.width, height: r.height }) };
  });

  handle('scene:open', (id) => {
    const item = sceneItem(id);
    if (item.sceneId) return { itemId: item.id, sceneId: item.sceneId, baseUrl: scenes.baseUrl(item.sceneId), scene: scenes.read(item.sceneId) };
    // Built-in scenes are read-only: editing one starts from a copy in the scenes folder.
    const { sceneId, scene } = scenes.importFolder(item.root);
    scene.title = item.title + ' copy';
    return { itemId: null, sceneId, baseUrl: scenes.baseUrl(sceneId), scene };
  });

  handle('scene:pickImages', async (sceneId, { multi = true } = {}) => {
    scenes.dirOf(sceneId);
    const r = await dialog.showOpenDialog(ctx.ui, {
      title: multi ? 'Add images to the scene' : 'Choose an image',
      properties: multi ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [{ name: 'Images', extensions: [...scenes.IMAGE_EXT].map((e) => e.slice(1)) }],
    });
    if (r.canceled) return [];
    return r.filePaths.map((f) => ({ src: scenes.addImage(sceneId, f), name: imageName(f) }));
  });

  handle('scene:addImagePaths', (sceneId, list) => {
    if (!Array.isArray(list)) throw new Error('Expected a list of paths');
    const out = [];
    for (const f of list) {
      if (typeof f !== 'string' || !scenes.IMAGE_EXT.has(path.extname(f).toLowerCase())) continue;
      try { out.push({ src: scenes.addImage(sceneId, f), name: imageName(f) }); } catch (err) { console.warn('[scene] image skipped', err.message); }
    }
    return out;
  });

  handle('scene:imageFromLibrary', (sceneId, itemId) => {
    const item = library.get(itemId);
    if (!item || item.type !== 'image') throw new Error('That is not an image');
    return { src: scenes.addImage(sceneId, item.source), name: item.title };
  });

  handle('scene:save', async ({ sceneId, itemId, scene, masks, asNew } = {}) => {
    scenes.dirOf(sceneId);
    let item = itemId ? library.get(itemId) : null;
    if (item && (item.type !== 'scene' || item.sceneId !== sceneId)) item = null;
    let id = sceneId;
    if (asNew && item) id = scenes.duplicate(sceneId);
    let clean = scenes.save(id, scene, masks || {});
    try { clean = await scenes.buildVariants(scenes.dirOf(id)); } catch (err) { console.warn('[scene] smaller copies not made:', err.message); }
    if (item && !asNew) library.updateScene(item.id, clean);
    else item = library.addScene(id, clean, { values: item ? item.values : undefined });
    thumbs.enqueue([item.id], { force: true });
    await manager.reloadItems([item.id]);
    return { itemId: item.id, sceneId: id, baseUrl: scenes.baseUrl(id), scene: clean };
  });

  handle('scene:export', async (id) => {
    const item = sceneItem(id);
    const r = await dialog.showOpenDialog(ctx.ui, { title: 'Export the scene into a folder', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths.length) return null;
    const dest = scenes.exportTo(item.sceneId || item.root, r.filePaths[0], item.title);
    shell.showItemInFolder(path.join(dest, 'scene.json'));
    return dest;
  });

  // ------------------------------------------------------------------ desktop / diagnostics

  handle('desktop:diagnose', () => desktop.diagnose());

  handle('desktop:probe', async () => {
    const res = await ctx.probe(desktop.METHOD_ORDER, { stopAtFirst: false });
    if (res.chosen) {
      settings.data.desktop.verifiedMethod = res.chosen;
      settings.data.desktop.probedLayout = res.layout;
      settings.save();
      pushSettings();
      if (settings.data.desktop.method === 'auto') manager.reattach();
    }
    return res;
  });

  handle('desktop:reattach', () => manager.reattach().then(() => true));

  handle('dialog:pickPath', async ({ kind = 'file' } = {}) => {
    const r = await dialog.showOpenDialog(ctx.ui, { properties: [kind === 'directory' ? 'openDirectory' : 'openFile'] });
    if (r.canceled || !r.filePaths.length) return null;
    return r.filePaths[0].replace(/\\/g, '/');
  });

  handle('app:openDataFolder', () => shell.openPath(paths.data()));
  handle('app:gpu', () => app.getGPUFeatureStatus());
  handle('app:quit', () => app.quit());
}

function nextWallpaper(ctx, key) {
  const keys = key ? [key] : [...ctx.manager.slots.keys()];
  const changed = keys.filter((k) => ctx.playlists.advance(k));
  if (changed.length) ctx.manager.sync({ onlyKeys: changed });
  return changed.length > 0;
}

module.exports = { registerIpc, applyLoginItem, nextWallpaper };
