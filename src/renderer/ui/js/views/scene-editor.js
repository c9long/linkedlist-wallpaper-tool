/* Scene editor (Create view, "Scene" mode): compose layered scene wallpapers from images, text and
 * clocks, gradients, particles and audio bars; add effects (optionally limited to a painted mask),
 * mouse parallax and motion. The preview is the same renderer the wallpaper uses. */
(function () {
  'use strict';
  var U = window.U;
  var h = U.h;
  var App = window.App;
  var I = window.I;

  var S = App.S.sceneEd || (App.S.sceneEd = {
    session: null, // { sceneId, baseUrl, itemId, scene, dirty, selected, undo: [], redo: [], masks: {} }
    ui: { playing: true, parallax: false, brush: { size: 60, softness: 0.6, strength: 1, mode: 'paint' } },
  });

  var FS = function () { return window.FweScene; };
  var els = {};
  var closedFx = {}; // effect id → collapsed in the properties panel
  var engine = null;
  var drag = null; // gizmo drag in progress
  var paint = null; // mask painting session
  var resizeObs = null;
  var redrawQueued = false;
  var IMAGE_RE = /\.(png|jpe?g|jfif|gif|webp|avif|bmp|svg|apng)$/i;

  var FONTS = ['Segoe UI Variable Display', 'Segoe UI', 'Bahnschrift', 'Cascadia Code', 'Consolas', 'Georgia', 'Cambria',
    'Constantia', 'Palatino Linotype', 'Times New Roman', 'Arial', 'Arial Black', 'Verdana', 'Trebuchet MS', 'Tahoma',
    'Impact', 'Candara', 'Corbel', 'Segoe Script', 'Segoe Print', 'Ink Free', 'Gabriola', 'Comic Sans MS', 'Courier New'];

  var SIZES = [
    { value: '1920x1080', label: '1920 × 1080 (Full HD)' },
    { value: '2560x1440', label: '2560 × 1440 (QHD)' },
    { value: '3840x2160', label: '3840 × 2160 (4K)' },
    { value: '2560x1080', label: '2560 × 1080 (ultrawide)' },
    { value: '3440x1440', label: '3440 × 1440 (ultrawide)' },
    { value: '5120x1440', label: '5120 × 1440 (super ultrawide)' },
    { value: '1080x1920', label: '1080 × 1920 (vertical Full HD)' },
    { value: '1440x2560', label: '1440 × 2560 (vertical QHD)' },
    { value: '2160x3840', label: '2160 × 3840 (vertical 4K)' },
  ];

  var TYPE_ICONS = { image: 'image', text: 'text', fill: 'fill', particles: 'particles', audio: 'audio' };

  function sess() { return S.session; }
  function scene() { return S.session && S.session.scene; }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function uid() { return Math.random().toString(36).slice(2, 8) + Math.floor(Math.random() * 1296).toString(36); }
  function W() { return num(scene().width, 1920); }
  function H() { return num(scene().height, 1080); }

  function layerById(id) {
    var sc = scene();
    if (!sc) return null;
    for (var i = 0; i < sc.layers.length; i++) if (sc.layers[i].id === id) return sc.layers[i];
    return null;
  }

  function selectedLayer() {
    var s = sess();
    return s && s.selected && s.selected !== 'scene' ? layerById(s.selected) : null;
  }

  function assetUrl(src) {
    try { return new URL(src, sess().baseUrl).href; } catch (e) { return ''; }
  }

  function imageSize(url) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () { resolve({ w: img.naturalWidth || 512, h: img.naturalHeight || 512 }); };
      img.onerror = function () { resolve({ w: 512, h: 512 }); };
      img.src = url;
    });
  }

  // ---------------------------------------------------------------------------- layer factories

  function baseLayer(type, name, extra) {
    return Object.assign({
      id: uid(), type: type, name: name, visible: true,
      x: W() / 2, y: H() / 2, scale: 1, rotation: 0, opacity: 1, blend: 'normal', depth: 0,
      effects: [], motion: { type: 'none' },
    }, extra || {});
  }

  function fillLayer(name, extra) {
    return baseLayer('fill', name, Object.assign({ fill: 'linear', color: '0.08 0.1 0.22', color2: '0.02 0.02 0.05', angle: 180, w: W(), h: H() }, extra || {}));
  }

  function textLayer(name, text, extra) {
    return baseLayer('text', name, Object.assign({
      text: text, font: 'Segoe UI Variable Display', size: Math.round(H() * 0.09), weight: 600, color: '1 1 1',
      shadow: 0.45, align: 'center', clock24: false, letterSpacing: 0,
    }, extra || {}));
  }

  function particleLayer(preset, extra) {
    var p = FS().PARTICLES[preset];
    return baseLayer('particles', p.label, Object.assign({
      preset: preset, count: p.count, size: p.size, speed: p.speed, wind: p.wind, color: p.color, opacity: p.opacity, blend: p.blend,
      area: null,
    }, extra || {}));
  }

  function audioLayer(extra) {
    return baseLayer('audio', 'Audio visualizer', Object.assign({
      style: 'bars', bars: 48, w: Math.round(W() * 0.6), h: Math.round(H() * 0.16), gap: 0.35,
      color: '0.55 0.5 1', color2: '0.25 0.85 0.8', sensitivity: 1, smoothing: 0.6,
      y: Math.round(H() * 0.85),
    }, extra || {}));
  }

  function newEffect(type) {
    var e = { id: uid(), type: type, on: true, mask: null };
    var params = FS().EFFECTS[type].params;
    for (var k in params) e[k] = params[k].value;
    return e;
  }

  function imageLayerFrom(img, size) {
    var w = size.w;
    var hh = size.h;
    // Big pictures become the background; smaller ones are placed at their own size.
    var cover = w >= W() * 0.5 && hh >= H() * 0.5;
    var scale = cover ? Math.max(W() / w, H() / hh) : Math.min(1, (W() * 0.8) / w, (H() * 0.8) / hh);
    return baseLayer('image', img.name || 'Image', { src: img.src, w: w, h: hh, scale: +scale.toFixed(4) });
  }

  // ---------------------------------------------------------------------------- templates

  var TEMPLATES = [
    {
      id: 'night', title: 'Starry night', desc: 'Twinkling stars and a clock',
      build: function () {
        return { background: '0.02 0.02 0.06', vignette: 0.35, layers: [
          fillLayer('Sky', { color: '0.02 0.03 0.1', color2: '0.17 0.09 0.27', angle: 180 }),
          particleLayer('stars', { name: 'Stars', depth: 0.15 }),
          textLayer('Clock', '{time}', { y: H() * 0.43, size: Math.round(H() * 0.14), weight: 300, depth: 0.4 }),
          textLayer('Date', '{date}', { y: H() * 0.55, size: Math.round(H() * 0.035), weight: 400, color: '0.8 0.82 0.95', depth: 0.4 }),
        ] };
      },
    },
    {
      id: 'snow', title: 'Snowfall', desc: 'Two depths of snow over a cold sky',
      build: function () {
        return { background: '0.05 0.07 0.12', vignette: 0.3, layers: [
          fillLayer('Sky', { color: '0.05 0.07 0.13', color2: '0.24 0.29 0.4', angle: 180 }),
          particleLayer('snow', { name: 'Far snow', count: 700, size: 4, speed: 0.6, opacity: 0.6, depth: 0.2 }),
          textLayer('Clock', '{time}', { y: H() * 0.45, size: Math.round(H() * 0.12), weight: 300, depth: 0.5 }),
          particleLayer('snow', { name: 'Near snow', count: 140, size: 11, speed: 1.2, depth: 1 }),
        ] };
      },
    },
    {
      id: 'rain', title: 'Rainy evening', desc: 'Falling rain and a quiet clock',
      build: function () {
        return { background: '0.03 0.04 0.06', vignette: 0.45, layers: [
          fillLayer('Sky', { color: '0.06 0.08 0.11', color2: '0.13 0.16 0.22', angle: 180 }),
          particleLayer('rain', { name: 'Rain', depth: 0.6 }),
          textLayer('Clock', '{time}', { y: H() * 0.5, size: Math.round(H() * 0.11), weight: 300, color: '0.85 0.9 1', depth: 0.3 }),
        ] };
      },
    },
    {
      id: 'embers', title: 'Ember glow', desc: 'Rising embers over a warm glow',
      build: function () {
        return { background: '0.02 0.01 0.01', vignette: 0.5, layers: [
          fillLayer('Glow', { fill: 'radial', color: '0.4 0.1 0.03', color2: '0.02 0.01 0.01' }),
          particleLayer('dust', { name: 'Haze', color: '1 0.7 0.5', depth: 0.3 }),
          particleLayer('embers', { name: 'Embers', count: 180, depth: 0.8 }),
        ] };
      },
    },
    {
      id: 'music', title: 'Music visualizer', desc: 'Bars and a ring that follow your audio',
      build: function () {
        var r = Math.round(H() * 0.22);
        return { background: '0.03 0.03 0.06', vignette: 0.35, layers: [
          fillLayer('Background', { color: '0.06 0.05 0.14', color2: '0.02 0.02 0.04', angle: 160 }),
          audioLayer({ name: 'Ring', style: 'circle', bars: 64, w: r * 2, h: Math.round(H() * 0.12), y: H() * 0.45, gap: 0.45, depth: 0.3 }),
          textLayer('Clock', '{time}', { y: H() * 0.45, size: Math.round(H() * 0.07), weight: 500, depth: 0.3 }),
          audioLayer({ name: 'Bars', y: H() * 0.9, h: Math.round(H() * 0.12), opacity: 0.7 }),
        ] };
      },
    },
  ];

  // ---------------------------------------------------------------------------- session

  function confirmDiscard() {
    var s = sess();
    if (!s || !s.dirty) return Promise.resolve(true);
    return U.confirm('Discard unsaved changes?', '"' + (s.scene.title || 'This scene') + '" has changes that are not saved yet.', 'Discard', true);
  }

  function startSession(res, itemId) {
    S.session = {
      sceneId: res.sceneId,
      baseUrl: res.baseUrl,
      itemId: itemId || null,
      scene: res.scene,
      dirty: false,
      selected: 'scene',
      undo: [],
      redo: [],
      masks: {},
    };
    sess().undo.push(JSON.stringify(scene()));
    paint = null;
    mountSession();
  }

  function newScene(template) {
    return confirmDiscard().then(function (ok) {
      if (!ok) return null;
      return App.call('scene:new').then(function (res) {
        if (!res) return null;
        S.session = null;
        res.scene.title = template ? template.title : 'My scene';
        startSession(res, null);
        if (template) {
          var t = template.build();
          Object.assign(scene(), { background: t.background, vignette: t.vignette });
          scene().layers = t.layers;
          sess().undo = [JSON.stringify(scene())];
          sess().dirty = true;
          sess().selected = 'scene';
          engine && engine.load(scene(), sess().baseUrl);
          renderAll();
        }
        return res;
      });
    });
  }

  function openItem(id) {
    if (sess() && sess().itemId === id) return;
    confirmDiscard().then(function (ok) {
      if (!ok) return;
      App.call('scene:open', id).then(function (res) {
        if (res) startSession(res, res.itemId);
      });
    });
  }

  function fromLibraryImage(itemId) {
    newScene(null).then(function (res) {
      if (!res) return;
      var item = App.item(itemId);
      if (item) scene().title = item.title;
      App.call('scene:imageFromLibrary', sess().sceneId, itemId).then(function (img) {
        if (img) addImages([img]).then(function () { sess().undo = [JSON.stringify(scene())]; renderTopbar(); });
      });
    });
  }

  // ---------------------------------------------------------------------------- change tracking

  var commitSoon = U.debounce(function () { commit(); }, 450);

  function commit() {
    var s = sess();
    if (!s) return;
    var snap = JSON.stringify(s.scene);
    if (s.undo[s.undo.length - 1] === snap) return;
    s.undo.push(snap);
    if (s.undo.length > 150) s.undo.shift();
    s.redo = [];
    renderUndo();
  }

  /** After any edit. opts: { commit, layers, props, assets, topbar } */
  function changed(opts) {
    opts = opts || {};
    var s = sess();
    if (!s) return;
    s.dirty = true;
    if (opts.assets && engine) engine.refresh();
    if (opts.layers) renderLayers();
    if (opts.props) renderProps();
    if (opts.topbar) renderTopbar();
    else updateDirty();
    if (opts.commit) commit();
    else commitSoon();
    redraw();
  }

  function restore(snap) {
    var s = sess();
    s.scene = JSON.parse(snap);
    if (s.selected !== 'scene' && !layerById(s.selected)) s.selected = 'scene';
    s.dirty = true;
    if (paint) stopPaint(true);
    if (engine) engine.load(s.scene, s.baseUrl);
    renderAll();
    redraw();
  }

  function undo() {
    var s = sess();
    if (!s || s.undo.length < 2) return;
    commit();
    if (s.undo.length < 2) return;
    s.redo.push(s.undo.pop());
    restore(s.undo[s.undo.length - 1]);
  }

  function redo() {
    var s = sess();
    if (!s || !s.redo.length) return;
    var snap = s.redo.pop();
    s.undo.push(snap);
    restore(snap);
  }

  function redraw() {
    if (!engine || engine.running || redrawQueued) { updateGizmo(); return; }
    redrawQueued = true;
    requestAnimationFrame(function () {
      redrawQueued = false;
      if (engine && !engine.running) engine.draw(0);
      updateGizmo();
    });
  }

  // ---------------------------------------------------------------------------- saving

  function maskName(layerId, effectId) {
    return 'masks/' + layerId + '-' + effectId + '-' + Math.random().toString(36).slice(2, 7) + '.png';
  }

  function save(asNew, andApply) {
    var s = sess();
    if (!s) return Promise.resolve();
    if (paint) stopPaint();
    commit();
    var masks = {};
    Object.keys(s.masks).forEach(function (key) {
      var m = s.masks[key];
      if (!m.dirty) return;
      var parts = key.split('/');
      var l = layerById(parts[0]);
      var e = l && (l.effects || []).find(function (x) { return x.id === parts[1]; });
      if (!e) return;
      var name = maskName(l.id, e.id);
      e.mask = name;
      masks[name] = m.canvas.toDataURL('image/png');
      m.pendingSave = true;
    });
    s.scene.title = (s.scene.title || '').trim() || 'My scene';
    var payload = { sceneId: s.sceneId, itemId: s.itemId, scene: s.scene, masks: masks, asNew: !!asNew };
    els.saving = true;
    renderTopbar();
    return App.call('scene:save', payload).then(function (res) {
      els.saving = false;
      if (!res) { renderTopbar(); return; }
      Object.keys(s.masks).forEach(function (k) { if (s.masks[k].pendingSave) { s.masks[k].dirty = false; delete s.masks[k].pendingSave; } });
      var moved = res.baseUrl !== s.baseUrl;
      s.itemId = res.itemId;
      s.sceneId = res.sceneId;
      s.baseUrl = res.baseUrl;
      s.dirty = false;
      if (moved && engine) engine.load(s.scene, s.baseUrl);
      renderTopbar();
      U.toast(asNew ? 'Saved as a new scene' : 'Scene saved', s.scene.title, 'ok');
      if (andApply) App.apply({ kind: 'item', id: res.itemId });
    });
  }

  // ---------------------------------------------------------------------------- layer operations

  function select(id) {
    var s = sess();
    if (!s) return;
    if (paint && paint.layer.id !== id) stopPaint();
    s.selected = id || 'scene';
    renderLayers();
    renderProps();
    updateGizmo();
  }

  function addLayer(l, opts) {
    scene().layers.push(l);
    select(l.id);
    changed({ commit: true, assets: true, layers: true });
    if (opts && opts.focusText) setTimeout(function () { var t = els.props && els.props.querySelector('textarea'); if (t) { t.focus(); t.select(); } }, 30);
  }

  function addImages(list) {
    var s = sess();
    return Promise.all(list.map(function (img) {
      return imageSize(assetUrl(img.src)).then(function (size) { return imageLayerFrom(img, size); });
    })).then(function (layers) {
      if (!layers.length || sess() !== s) return;
      layers.forEach(function (l) { scene().layers.push(l); });
      select(layers[layers.length - 1].id);
      changed({ commit: true, assets: true, layers: true });
    });
  }

  function pickImages() {
    var s = sess();
    App.call('scene:pickImages', s.sceneId, { multi: true }).then(function (list) {
      if (list && list.length) addImages(list);
    });
  }

  function pickLibraryImage() {
    var images = App.S.library.filter(function (i) { return i.type === 'image' && !i.missing; });
    if (!images.length) { U.toast('No images in your library', 'Add some from the Library first, or choose a file.', 'info'); return; }
    var dlg;
    var grid = h('div', { class: 'picker-grid' }, images.map(function (it) {
      return h('div', { class: 'pick', title: it.title, onClick: function () {
        dlg.close();
        App.call('scene:imageFromLibrary', sess().sceneId, it.id).then(function (img) { if (img) addImages([img]); });
      } },
        h('div', { class: 'thumb' }, it.thumbUrl ? h('img', { src: it.thumbUrl, alt: '' }) : h('div', { class: 'placeholder', html: I('image', 24) })),
        h('div', { class: 'card-meta' }, h('div', { class: 'card-title' }, it.title)));
    }));
    dlg = U.modal({ title: 'Add an image from your library', wide: true, body: grid, buttons: [{ label: 'Cancel', ghost: true }] });
  }

  function removeLayer(id) {
    var sc = scene();
    var i = sc.layers.findIndex(function (l) { return l.id === id; });
    if (i < 0) return;
    if (paint && paint.layer.id === id) stopPaint(true);
    sc.layers.splice(i, 1);
    var next = sc.layers[Math.min(i, sc.layers.length - 1)];
    sess().selected = next ? next.id : 'scene';
    changed({ commit: true, assets: true, layers: true, props: true });
  }

  function duplicateLayer(id) {
    var sc = scene();
    var i = sc.layers.findIndex(function (l) { return l.id === id; });
    if (i < 0) return;
    var copy = JSON.parse(JSON.stringify(sc.layers[i]));
    var oldId = copy.id;
    copy.id = uid();
    copy.name = (copy.name || 'Layer') + ' copy';
    copy.x = num(copy.x, W() / 2) + 24;
    copy.y = num(copy.y, H() / 2) + 24;
    (copy.effects || []).forEach(function (e) {
      var oldFx = e.id;
      e.id = uid(); // effects get their own ids so the copy's masks and panels stay separate
      var live = sess().masks[oldId + '/' + oldFx];
      if (live) {
        var c = document.createElement('canvas');
        c.width = live.canvas.width;
        c.height = live.canvas.height;
        c.getContext('2d', { willReadFrequently: true }).drawImage(live.canvas, 0, 0);
        sess().masks[copy.id + '/' + e.id] = { canvas: c, dirty: true };
        if (engine) engine.setLiveMask(copy.id, e.id, c);
      }
    });
    sc.layers.splice(i + 1, 0, copy);
    select(copy.id);
    changed({ commit: true, assets: true, layers: true });
  }

  function moveLayer(id, to) {
    var sc = scene();
    var i = sc.layers.findIndex(function (l) { return l.id === id; });
    if (i < 0) return;
    var j = to === 'top' ? sc.layers.length - 1 : to === 'bottom' ? 0 : Math.max(0, Math.min(sc.layers.length - 1, i + to));
    if (i === j) return;
    var l = sc.layers.splice(i, 1)[0];
    sc.layers.splice(j, 0, l);
    changed({ commit: true, layers: true });
  }

  function addMenu(anchor) {
    var F = FS();
    var items = [
      { header: 'Pictures and text' },
      { label: 'Image from a file…', icon: 'image', onClick: pickImages },
      { label: 'Image from your library…', icon: 'library', onClick: pickLibraryImage },
      { label: 'Text', icon: 'text', onClick: function () { addLayer(textLayer('Text', 'Your text'), { focusText: true }); } },
      { label: 'Clock', icon: 'clock', onClick: function () { addLayer(textLayer('Clock', '{time}', { size: Math.round(H() * 0.13), weight: 300 })); } },
      { label: 'Date', icon: 'clock', onClick: function () { addLayer(textLayer('Date', '{date}', { size: Math.round(H() * 0.04), weight: 400, y: H() * 0.62 })); } },
      { label: 'Color or gradient', icon: 'fill', onClick: function () { var l = fillLayer('Gradient'); scene().layers.unshift(l); select(l.id); changed({ commit: true, layers: true }); } },
      { label: 'Audio visualizer', icon: 'audio', onClick: function () { addLayer(audioLayer()); } },
      { header: 'Particles' },
    ];
    Object.keys(F.PARTICLES).forEach(function (k) {
      items.push({ label: F.PARTICLES[k].label, icon: 'particles', onClick: function () { addLayer(particleLayer(k)); } });
    });
    U.menu(anchor, items);
  }

  // ---------------------------------------------------------------------------- layers panel

  function layerSub(l) {
    var F = FS();
    if (l.type === 'image') return 'Image';
    if (l.type === 'text') return /\{[a-z:]+\}/i.test(l.text || '') ? 'Clock / text' : 'Text';
    if (l.type === 'fill') return l.fill === 'solid' ? 'Color' : 'Gradient';
    if (l.type === 'particles') return (F.PARTICLES[l.preset] || {}).label || 'Particles';
    if (l.type === 'audio') return 'Audio';
    return '';
  }

  function renderLayers() {
    var box = els.layerList;
    if (!box || !sess()) return;
    U.clear(box);
    var s = sess();
    var layers = scene().layers.slice().reverse();
    if (!layers.length) {
      box.appendChild(h('div', { class: 'se-empty-layers' }, 'No layers yet. Add an image, text, particles or a gradient.'));
    }
    var dragId = null;
    layers.forEach(function (l) {
      var fx = (l.effects || []).filter(function (e) { return e.on !== false; }).length;
      var eye = h('button', {
        class: 'se-eye' + (l.visible === false ? ' off' : ''),
        title: l.visible === false ? 'Show layer' : 'Hide layer',
        html: I(l.visible === false ? 'eyeOff' : 'eye', 15),
        onClick: function (e) { e.stopPropagation(); l.visible = l.visible === false; changed({ commit: true, layers: true }); },
      });
      var row = h('div', {
        class: 'se-layer' + (s.selected === l.id ? ' selected' : '') + (l.visible === false ? ' hidden-layer' : ''),
        draggable: 'true',
        dataset: { id: l.id },
        onClick: function () { select(l.id); },
      },
        eye,
        h('span', { class: 'se-layer-icon', html: I(TYPE_ICONS[l.type] || 'layers', 15) }),
        h('div', { class: 'se-layer-text' }, h('div', { class: 'se-layer-name' }, l.name || 'Layer'), h('div', { class: 'se-layer-sub' }, layerSub(l))),
        fx ? h('span', { class: 'se-fx', title: U.plural(fx, 'effect') }, h('span', { html: I('wand', 12) }), String(fx)) : null,
        l.exposed ? h('span', { class: 'se-fx', title: 'Users can hide this layer' }, h('span', { html: I('settings', 12) })) : null);
      row.addEventListener('dragstart', function (e) { dragId = l.id; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', l.id); });
      row.addEventListener('dragend', function () { row.classList.remove('dragging'); box.querySelectorAll('.drop-above,.drop-below').forEach(function (r) { r.classList.remove('drop-above', 'drop-below'); }); });
      row.addEventListener('dragover', function (e) {
        if (!dragId || dragId === l.id) return;
        e.preventDefault();
        var r = row.getBoundingClientRect();
        var above = e.clientY < r.top + r.height / 2;
        row.classList.toggle('drop-above', above);
        row.classList.toggle('drop-below', !above);
      });
      row.addEventListener('dragleave', function () { row.classList.remove('drop-above', 'drop-below'); });
      row.addEventListener('drop', function (e) {
        e.preventDefault();
        if (!dragId || dragId === l.id) return;
        var r = row.getBoundingClientRect();
        var above = e.clientY < r.top + r.height / 2; // the list is drawn top layer first
        var sc = scene();
        var from = sc.layers.findIndex(function (x) { return x.id === dragId; });
        var moving = sc.layers.splice(from, 1)[0];
        var target = sc.layers.findIndex(function (x) { return x.id === l.id; });
        sc.layers.splice(above ? target + 1 : target, 0, moving);
        dragId = null;
        changed({ commit: true, layers: true });
      });
      box.appendChild(row);
    });
    if (els.sceneRow) els.sceneRow.classList.toggle('selected', s.selected === 'scene');
  }

  // ---------------------------------------------------------------------------- property controls

  function fmt(v, step, unit) { return U.fmtNumber(v, step) + (unit || ''); }

  function slider(label, value, o, onInput) {
    var out = h('span', { class: 'prop-value' }, fmt(value, o.step, o.unit));
    var input = h('input', { type: 'range', min: o.min, max: o.max, step: o.step || 1, value: value });
    U.rangeFill(input);
    input.addEventListener('input', function () {
      var n = parseFloat(input.value);
      out.textContent = fmt(n, o.step, o.unit);
      U.rangeFill(input);
      onInput(n);
    });
    input.addEventListener('change', function () { commit(); });
    input.addEventListener('dblclick', function () {
      if (o.def == null) return;
      input.value = o.def;
      input.dispatchEvent(new Event('input'));
      commit();
    });
    var el = h('div', { class: 'prop', title: o.def != null ? 'Double-click to reset' : null },
      h('div', { class: 'prop-label' }, h('span', null, label), out), h('div', { class: 'row' }, input));
    el.setValue = function (v) { input.value = v; out.textContent = fmt(v, o.step, o.unit); U.rangeFill(input); };
    return el;
  }

  function colorRow(label, value, onInput) {
    var c = h('input', { type: 'color', value: U.weToHex(value) });
    c.addEventListener('input', function () { onInput(U.hexToWe(c.value)); });
    c.addEventListener('change', function () { commit(); });
    return h('div', { class: 'prop inline' }, h('div', { class: 'prop-label' }, label), c);
  }

  function selectRow(label, options, value, onChange) {
    return h('div', { class: 'prop' }, h('div', { class: 'prop-label' }, label), U.select(options, value, onChange));
  }

  function toggleRow(label, value, onChange, hint) {
    return h('div', { class: 'prop inline', title: hint || null }, h('div', { class: 'prop-label' }, label), U.toggle(value, onChange));
  }

  /** The short side at which the scene's big pictures show 1:1 (mirrors effectiveShort in main/scenes.js). */
  function pictureShort(sc) {
    var W = num(sc.width, 1920);
    var H = num(sc.height, 1080);
    var density = 0;
    (sc.layers || []).forEach(function (l) {
      if (l.type !== 'image') return;
      var s = Math.abs(num(l.scale, 1)) || 1;
      if (num(l.w, 0) * s * num(l.h, 0) * s >= 0.25 * W * H) density = Math.max(density, 1 / s);
    });
    return Math.round(Math.min(W, H) * Math.min(4, Math.max(0.25, density || 1)));
  }

  function sharpnessNote(sc) {
    var short = pictureShort(sc);
    var name = short >= 2100 ? '4K' : short >= 1400 ? '2K' : null;
    var copies = short >= 1600 ? '2K and 1080p copies' : short >= 1200 ? 'a 1080p copy' : null;
    var tip = 'For 4K screens, use pictures twice the canvas size placed at half scale.';
    if (!copies) return 'Use pictures at least as big as the canvas for the sharpest result. ' + tip;
    return (name ? 'Your pictures are sharp up to ' + name + '. ' : '') + 'Saving also makes ' + copies + ' of them, so smaller screens load lighter files.' + (short < 2100 ? ' ' + tip : '');
  }

  function numberInput(value, onChange, o) {
    o = o || {};
    var input = h('input', { class: 'input num', type: 'number', value: Math.round(num(value, 0) * 100) / 100, step: o.step || 1 });
    input.addEventListener('input', function () { var n = parseFloat(input.value); if (isFinite(n)) onChange(n); });
    input.addEventListener('change', function () { commit(); });
    input.setValue = function (v) { if (document.activeElement !== input) input.value = Math.round(num(v, 0) * 100) / 100; };
    return input;
  }

  function section(title, children, extra) {
    return h('div', { class: 'se-section' }, h('div', { class: 'se-section-head' }, h('div', { class: 'group-title' }, title), extra || null), children);
  }

  // Transform fields that gizmo drags keep in sync.
  var tf = {};
  function syncTransformFields() {
    var l = selectedLayer();
    if (!l) return;
    if (tf.x) tf.x.setValue(l.x);
    if (tf.y) tf.y.setValue(l.y);
    if (tf.scale) tf.scale.setValue(num(l.scale, 1));
    if (tf.rotation) tf.rotation.setValue(num(l.rotation, 0));
    if (tf.w) tf.w.setValue(l.type === 'particles' && l.area ? l.area.w : l.w);
    if (tf.h) tf.h.setValue(l.type === 'particles' && l.area ? l.area.h : l.h);
  }

  // ---------------------------------------------------------------------------- properties panel

  function renderProps() {
    var box = els.props;
    if (!box) return;
    var keep = box.scrollTop;
    U.clear(box);
    tf = {};
    var s = sess();
    if (!s) return;
    var l = selectedLayer();
    if (!l) renderSceneProps(box);
    else renderLayerProps(box, l);
    box.scrollTop = keep;
  }

  function renderSceneProps(box) {
    var sc = scene();
    var key = sc.width + 'x' + sc.height;
    var known = SIZES.some(function (z) { return z.value === key; });
    var primary = App.displays().find(function (d) { return d.primary; });
    var opts = SIZES.slice();
    if (primary) {
      var pk = primary.rect.width + 'x' + primary.rect.height;
      if (!opts.some(function (z) { return z.value === pk; })) opts.unshift({ value: pk, label: primary.rect.width + ' × ' + primary.rect.height + ' (your main display)' });
      else opts = opts.map(function (z) { return z.value === pk ? { value: z.value, label: z.label + ' · your main display' } : z; });
    }
    if (!known && !opts.some(function (z) { return z.value === key; })) opts.push({ value: key, label: sc.width + ' × ' + sc.height });
    opts.push({ value: 'custom', label: 'Custom size…' });
    var wIn = numberInput(sc.width, function () {}, {});
    var hIn = numberInput(sc.height, function () {}, {});
    var applyCustom = h('button', { class: 'btn sm', onClick: function () { resizeCanvas(Math.round(num(wIn.value, sc.width)), Math.round(num(hIn.value, sc.height))); } }, 'Apply');
    var custom = h('div', { class: 'prop hidden' }, h('div', { class: 'row' }, wIn, h('span', { class: 'hint' }, '×'), hIn, applyCustom));
    box.appendChild(h('div', { class: 'se-props-head' }, h('span', { class: 'se-layer-icon', html: I('settings', 16) }), h('div', { class: 'se-props-title' }, 'Scene settings')));
    box.appendChild(section('Canvas', [
      h('div', { class: 'prop' }, h('div', { class: 'prop-label' }, 'Size'), U.select(opts, key, function (v) {
        if (v === 'custom') { custom.classList.remove('hidden'); return; }
        var p = v.split('x');
        resizeCanvas(+p[0], +p[1]);
      })),
      custom,
      h('div', { class: 'prop-text' }, 'On each screen the canvas is scaled to cover it, like a background picture; edges may be cropped on screens with another shape. Changing the size rescales your layers.'),
      h('div', { class: 'prop-text' }, sharpnessNote(sc)),
      colorRow('Background color', sc.background || '0 0 0', function (v) { sc.background = v; changed(); }),
    ]));
    box.appendChild(section('Atmosphere', [
      slider('Mouse parallax', num(sc.parallax, 1), { min: 0, max: 2, step: 0.05, def: 1 }, function (v) { sc.parallax = v; changed(); }),
      h('div', { class: 'prop-text' }, 'How far layers move with the mouse. Each layer\'s "mouse depth" decides how much it takes part. Turn on "Preview parallax" under the canvas to try it.'),
      slider('Vignette', num(sc.vignette, 0), { min: 0, max: 1, step: 0.01, def: 0 }, function (v) { sc.vignette = v; changed(); }),
    ]));
    var stats = sc.layers.length ? U.plural(sc.layers.length, 'layer') + ' · ' + U.plural(sc.layers.reduce(function (n, l) { return n + (l.effects || []).length; }, 0), 'effect') : 'Empty scene';
    box.appendChild(h('div', { class: 'prop-text', style: { marginTop: '10px' } }, stats));
  }

  function resizeCanvas(w2, h2) {
    var sc = scene();
    if (!(w2 >= 64 && h2 >= 64 && w2 <= 16384 && h2 <= 16384)) { U.toast('Invalid size', 'Use 64 to 16384 pixels on each side.', 'error'); return; }
    var kx = w2 / sc.width;
    var ky = h2 / sc.height;
    var k = Math.min(kx, ky);
    sc.layers.forEach(function (l) {
      l.x = num(l.x, sc.width / 2) * kx;
      l.y = num(l.y, sc.height / 2) * ky;
      if (l.type === 'fill') { l.w = num(l.w, sc.width) * kx; l.h = num(l.h, sc.height) * ky; } else if (l.type === 'particles') {
        if (l.area) { l.area.w *= kx; l.area.h *= ky; }
      } else if (l.type === 'text') l.size = Math.round(num(l.size, 96) * k);
      else if (l.type === 'audio') { l.w = Math.round(num(l.w, 1200) * kx); l.h = Math.round(num(l.h, 220) * k); } else l.scale = num(l.scale, 1) * k;
    });
    sc.width = w2;
    sc.height = h2;
    layoutCanvas();
    changed({ commit: true, props: true });
  }

  function renderLayerProps(box, l) {
    var F = FS();
    var name = h('input', { class: 'input se-name', value: l.name || '', spellcheck: false, placeholder: 'Layer name' });
    name.addEventListener('input', function () { l.name = name.value; renderLayers(); changed(); });
    name.addEventListener('change', commit);
    var menuBtn = h('button', { class: 'btn icon sm', title: 'Layer actions', html: I('more', 15), onClick: function (e) {
      U.menu(e.currentTarget, [
        { label: 'Duplicate', icon: 'copy', onClick: function () { duplicateLayer(l.id); } },
        { label: 'Bring to front', icon: 'toTop', onClick: function () { moveLayer(l.id, 'top'); } },
        { label: 'Move up', icon: 'up', onClick: function () { moveLayer(l.id, 1); } },
        { label: 'Move down', icon: 'down', onClick: function () { moveLayer(l.id, -1); } },
        { label: 'Send to back', icon: 'toBottom', onClick: function () { moveLayer(l.id, 'bottom'); } },
        'sep',
        { label: 'Delete layer', icon: 'trash', danger: true, onClick: function () { removeLayer(l.id); } },
      ], { alignRight: true });
    } });
    box.appendChild(h('div', { class: 'se-props-head' }, h('span', { class: 'se-layer-icon', html: I(TYPE_ICONS[l.type] || 'layers', 16) }), name, menuBtn));

    // Type-specific content first: it is what people came to change.
    if (l.type === 'image') box.appendChild(imageSection(l));
    if (l.type === 'text') box.appendChild(textSection(l));
    if (l.type === 'fill') box.appendChild(fillSection(l));
    if (l.type === 'particles') box.appendChild(particleSection(l));
    if (l.type === 'audio') box.appendChild(audioSection(l));

    if (l.type === 'image' || l.type === 'text' || l.type === 'fill') box.appendChild(effectsSection(l));

    // Placement
    var placement = [];
    if (!(l.type === 'particles' && !l.area)) {
      tf.x = numberInput(l.x, function (v) { l.x = v; changed(); });
      tf.y = numberInput(l.y, function (v) { l.y = v; changed(); });
      placement.push(h('div', { class: 'prop' }, h('div', { class: 'prop-label' }, 'Position'),
        h('div', { class: 'row' }, h('span', { class: 'axis' }, 'X'), tf.x, h('span', { class: 'axis' }, 'Y'), tf.y,
          h('button', { class: 'btn icon sm', title: 'Center on the canvas', html: I('target', 15), onClick: function () { l.x = W() / 2; l.y = H() / 2; syncTransformFields(); changed({ commit: true }); } }))));
      if (l.type !== 'particles') {
        tf.scale = slider('Scale', num(l.scale, 1), { min: 0.02, max: 4, step: 0.01, def: 1 }, function (v) { l.scale = v; changed(); });
        tf.rotation = slider('Rotation', num(l.rotation, 0), { min: -180, max: 180, step: 0.5, def: 0, unit: '°' }, function (v) { l.rotation = v; changed(); });
        placement.push(tf.scale, tf.rotation);
      }
    }
    placement.push(slider('Opacity', num(l.opacity, 1), { min: 0, max: 1, step: 0.01, def: 1 }, function (v) { l.opacity = v; changed(); }));
    placement.push(selectRow('Blend', [
      { value: 'normal', label: 'Normal' }, { value: 'add', label: 'Add (glow)' }, { value: 'screen', label: 'Screen (lighten)' }, { value: 'multiply', label: 'Multiply (darken)' },
    ], l.blend || 'normal', function (v) { l.blend = v; changed({ commit: true }); }));
    placement.push(slider('Mouse depth', num(l.depth, 0), { min: -1, max: 2, step: 0.05, def: 0 }, function (v) { l.depth = v; changed(); }));
    if (l.type === 'image' || l.type === 'text') placement.push(toggleRow('Mirror horizontally', !!l.flip, function (v) { l.flip = v; changed({ commit: true }); }));
    box.appendChild(section('Layer', placement));

    if (!(l.type === 'particles' && !l.area)) box.appendChild(motionSection(l));

    box.appendChild(section('In the library', [
      toggleRow('Let users hide this layer', !!l.exposed, function (v) { l.exposed = v; changed({ commit: true, layers: true }); },
        'Adds a "Show ' + (l.name || 'layer') + '" switch to this wallpaper\'s settings in the library.'),
    ]));
  }

  function imageSection(l) {
    var t = engine && engine.textures[engine._url(l.src)];
    var broken = t && t.failed;
    var cover = function (fitInside) {
      var w = num(l.w, 512);
      var hh = num(l.h, 512);
      l.scale = fitInside ? Math.min(W() / w, H() / hh) : Math.max(W() / w, H() / hh);
      l.x = W() / 2; l.y = H() / 2; l.rotation = 0;
      syncTransformFields();
      changed({ commit: true });
    };
    return section('Image', [
      h('div', { class: 'se-image-row' },
        h('div', { class: 'se-image-thumb', style: { backgroundImage: broken ? null : 'url("' + assetUrl(l.src) + '")' } }, broken ? h('span', { html: I('alert', 18) }) : null),
        h('div', { class: 'se-image-info' },
          h('div', null, num(l.w, 0) + ' × ' + num(l.h, 0)),
          broken ? h('div', { class: 'hint', style: { color: 'var(--danger)' } }, 'Image could not be loaded') : null,
          h('button', { class: 'btn sm', onClick: function () { replaceImage(l); } }, 'Replace…'))),
      h('div', { class: 'row se-btn-row' },
        h('button', { class: 'btn sm', title: 'Scale to cover the whole canvas', onClick: function () { cover(false); } }, h('span', { html: I('expand', 14) }), 'Cover'),
        h('button', { class: 'btn sm', title: 'Scale to fit inside the canvas', onClick: function () { cover(true); } }, 'Fit'),
        h('button', { class: 'btn sm', title: 'Original pixel size', onClick: function () { l.scale = 1; syncTransformFields(); changed({ commit: true }); } }, '1:1')),
    ]);
  }

  function replaceImage(l) {
    App.call('scene:pickImages', sess().sceneId, { multi: false }).then(function (list) {
      if (!list || !list.length) return;
      var img = list[0];
      imageSize(assetUrl(img.src)).then(function (size) {
        var shownW = num(l.w, size.w) * num(l.scale, 1);
        l.src = img.src;
        l.w = size.w;
        l.h = size.h;
        l.scale = shownW / size.w;
        if (!l.name || l.name === 'Image') l.name = img.name;
        changed({ commit: true, assets: true, props: true, layers: true });
      });
    });
  }

  function textSection(l) {
    var ta = h('textarea', { class: 'input se-textarea', rows: 2, spellcheck: false }, '');
    ta.value = l.text || '';
    ta.addEventListener('input', function () { l.text = ta.value; changed({ layers: false }); renderLayersSoon(); });
    ta.addEventListener('change', commit);
    var insert = function (token) {
      var s0 = ta.selectionStart;
      var e0 = ta.selectionEnd;
      ta.setRangeText(token, s0, e0, 'end');
      ta.dispatchEvent(new Event('input'));
      ta.focus();
      commit();
    };
    var tokens = [['{time}', 'Time'], ['{time:s}', 'With seconds'], ['{date}', 'Date'], ['{weekday}', 'Weekday'], ['{shortdate}', 'Short date'], ['{year}', 'Year']];
    return section('Text', [
      h('div', { class: 'prop' }, ta,
        h('div', { class: 'se-tokens' }, h('span', { class: 'hint' }, 'Insert:'), tokens.map(function (t) {
          return h('button', { class: 'chip-btn', title: t[0], onClick: function () { insert(t[0]); } }, t[1]);
        }))),
      selectRow('Font', FONTS.map(function (f) { return { value: f, label: f }; }).concat(FONTS.indexOf(l.font) < 0 && l.font ? [{ value: l.font, label: l.font }] : []), l.font || FONTS[0], function (v) { l.font = v; changed({ commit: true }); }),
      slider('Size', num(l.size, 96), { min: 8, max: 600, step: 1, def: 96 }, function (v) { l.size = v; changed(); }),
      selectRow('Weight', [
        { value: 200, label: 'Thin' }, { value: 300, label: 'Light' }, { value: 400, label: 'Regular' }, { value: 600, label: 'Semibold' }, { value: 700, label: 'Bold' }, { value: 900, label: 'Black' },
      ], num(l.weight, 600), function (v) { l.weight = +v; changed({ commit: true }); }),
      colorRow('Color', l.color || '1 1 1', function (v) { l.color = v; changed(); }),
      slider('Shadow', num(l.shadow, 0.4), { min: 0, max: 1, step: 0.01, def: 0.4 }, function (v) { l.shadow = v; changed(); }),
      slider('Letter spacing', num(l.letterSpacing, 0), { min: -20, max: 60, step: 0.5, def: 0 }, function (v) { l.letterSpacing = v; changed(); }),
      h('div', { class: 'prop' }, h('div', { class: 'prop-label' }, 'Alignment'), U.segmented([
        { value: 'left', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'right', label: 'Right' },
      ], l.align || 'center', function (v) { l.align = v; changed({ commit: true, props: true }); })),
      toggleRow('24-hour clock', !!l.clock24, function (v) { l.clock24 = v; changed({ commit: true }); }),
      toggleRow('Italic', !!l.italic, function (v) { l.italic = v; changed({ commit: true }); }),
    ]);
  }

  var renderLayersSoon = U.debounce(function () { renderLayers(); }, 250);

  function fillSection(l) {
    var mode = l.fill || 'linear';
    var rows = [
      h('div', { class: 'prop' }, U.segmented([
        { value: 'solid', label: 'Solid' }, { value: 'linear', label: 'Linear' }, { value: 'radial', label: 'Radial' },
      ], mode, function (v) { l.fill = v; changed({ commit: true, props: true, layers: true }); })),
      colorRow(mode === 'solid' ? 'Color' : 'From', l.color || '0.08 0.1 0.22', function (v) { l.color = v; changed(); }),
    ];
    if (mode !== 'solid') rows.push(colorRow('To', l.color2 || '0.02 0.02 0.05', function (v) { l.color2 = v; changed(); }));
    if (mode === 'linear') rows.push(slider('Angle', num(l.angle, 180), { min: 0, max: 360, step: 1, def: 180, unit: '°' }, function (v) { l.angle = v; changed(); }));
    tf.w = numberInput(l.w, function (v) { l.w = Math.max(1, v); changed(); });
    tf.h = numberInput(l.h, function (v) { l.h = Math.max(1, v); changed(); });
    rows.push(h('div', { class: 'prop' }, h('div', { class: 'prop-label' }, 'Size'),
      h('div', { class: 'row' }, h('span', { class: 'axis' }, 'W'), tf.w, h('span', { class: 'axis' }, 'H'), tf.h,
        h('button', { class: 'btn icon sm', title: 'Cover the whole canvas', html: I('expand', 15), onClick: function () {
          l.w = W(); l.h = H(); l.x = W() / 2; l.y = H() / 2; l.scale = 1; l.rotation = 0; syncTransformFields(); changed({ commit: true });
        } }))));
    return section(mode === 'solid' ? 'Color' : 'Gradient', rows);
  }

  function particleSection(l) {
    var F = FS();
    var def = F.PARTICLES[l.preset] || F.PARTICLES.snow;
    var rows = [
      selectRow('Kind', Object.keys(F.PARTICLES).map(function (k) { return { value: k, label: F.PARTICLES[k].label }; }), l.preset, function (v) {
        var p = F.PARTICLES[v];
        var wasDefaultName = !l.name || Object.keys(F.PARTICLES).some(function (k) { return F.PARTICLES[k].label === l.name; });
        Object.assign(l, { preset: v, count: p.count, size: p.size, speed: p.speed, wind: p.wind, color: p.color, opacity: p.opacity, blend: p.blend });
        if (wasDefaultName) l.name = p.label;
        changed({ commit: true, props: true, layers: true });
      }),
      slider('Amount', num(l.count, def.count), { min: 0, max: 4000, step: 10, def: def.count }, function (v) { l.count = v; changed(); }),
      slider('Size', num(l.size, def.size), { min: 0.5, max: 80, step: 0.5, def: def.size }, function (v) { l.size = v; changed(); }),
      slider('Speed', num(l.speed, def.speed), { min: 0, max: 5, step: 0.05, def: def.speed }, function (v) { l.speed = v; changed(); }),
      slider('Wind', num(l.wind, def.wind), { min: -300, max: 300, step: 1, def: def.wind }, function (v) { l.wind = v; changed(); }),
      colorRow('Color', l.color || def.color, function (v) { l.color = v; changed(); }),
      toggleRow('Only inside a box', !!l.area, function (v) {
        if (v) { l.area = { w: Math.round(W() / 2), h: Math.round(H() / 2) }; l.x = W() / 2; l.y = H() / 2; } else l.area = null;
        changed({ commit: true, props: true });
      }, 'Keep the particles inside a box you can move and resize on the canvas.'),
    ];
    if (l.area) {
      tf.w = numberInput(l.area.w, function (v) { l.area.w = Math.max(10, v); changed(); });
      tf.h = numberInput(l.area.h, function (v) { l.area.h = Math.max(10, v); changed(); });
      rows.push(h('div', { class: 'prop' }, h('div', { class: 'prop-label' }, 'Box size'),
        h('div', { class: 'row' }, h('span', { class: 'axis' }, 'W'), tf.w, h('span', { class: 'axis' }, 'H'), tf.h)));
    }
    return section('Particles', rows);
  }

  function audioSection(l) {
    var rows = [
      h('div', { class: 'prop' }, U.segmented([
        { value: 'bars', label: 'Bars' }, { value: 'mirror', label: 'Mirrored' }, { value: 'circle', label: 'Ring' },
      ], l.style || 'bars', function (v) { l.style = v; changed({ commit: true, props: true }); })),
      slider('Bars', num(l.bars, 48), { min: 4, max: 64, step: 1, def: 48 }, function (v) { l.bars = v; changed(); }),
    ];
    tf.w = numberInput(l.w, function (v) { l.w = Math.max(10, v); changed(); });
    tf.h = numberInput(l.h, function (v) { l.h = Math.max(4, v); changed(); });
    rows.push(h('div', { class: 'prop' }, h('div', { class: 'prop-label' }, l.style === 'circle' ? 'Ring size and bar length' : 'Width and bar height'),
      h('div', { class: 'row' }, h('span', { class: 'axis' }, 'W'), tf.w, h('span', { class: 'axis' }, 'H'), tf.h)));
    rows.push(
      slider('Gap', num(l.gap, 0.35), { min: 0, max: 0.9, step: 0.01, def: 0.35 }, function (v) { l.gap = v; changed(); }),
      colorRow('Color', l.color || '0.55 0.5 1', function (v) { l.color = v; changed(); }),
      colorRow('Peak color', l.color2 || l.color || '0.25 0.85 0.8', function (v) { l.color2 = v; changed(); }),
      slider('Sensitivity', num(l.sensitivity, 1), { min: 0.1, max: 4, step: 0.05, def: 1 }, function (v) { l.sensitivity = v; changed(); }),
      slider('Smoothing', num(l.smoothing, 0.6), { min: 0, max: 0.95, step: 0.01, def: 0.6 }, function (v) { l.smoothing = v; changed(); }),
      h('div', { class: 'prop-text' }, 'Follows whatever your PC is playing. The preview here uses a made-up beat.'));
    return section('Audio visualizer', rows);
  }

  function motionSection(l) {
    var F = FS();
    var mo = l.motion || (l.motion = { type: 'none' });
    var def = F.MOTIONS[mo.type] || F.MOTIONS.none;
    var rows = [selectRow('Animation', Object.keys(F.MOTIONS).map(function (k) { return { value: k, label: F.MOTIONS[k].label }; }), mo.type || 'none', function (v) {
      var d = F.MOTIONS[v];
      l.motion = { type: v };
      if (d.amount) l.motion.amount = d.amount.value;
      if (d.speed) l.motion.speed = d.speed.value;
      changed({ commit: true, props: true });
    })];
    if (def.amount) rows.push(slider(def.amount.label, num(mo.amount, def.amount.value), { min: def.amount.min, max: def.amount.max, step: def.amount.step, def: def.amount.value }, function (v) { mo.amount = v; changed(); }));
    if (def.speed) rows.push(slider(def.speed.label, num(mo.speed, def.speed.value), { min: def.speed.min, max: def.speed.max, step: def.speed.step, def: def.speed.value }, function (v) { mo.speed = v; changed(); }));
    return section('Motion', rows);
  }

  // ---------------------------------------------------------------------------- effects

  function hasMask(l, e) {
    return !!(sess().masks[l.id + '/' + e.id] || e.mask);
  }

  function effectsSection(l) {
    var F = FS();
    var list = h('div', { class: 'se-effects' });
    (l.effects || []).forEach(function (e, i) {
      var def = F.EFFECTS[e.type];
      if (!def) return;
      var open = !closedFx[e.id];
      var masked = hasMask(l, e);
      var painting = paint && paint.layer.id === l.id && paint.effect.id === e.id;
      var body = h('div', { class: 'se-effect-body' + (open ? '' : ' hidden') });
      Object.keys(def.params).forEach(function (k) {
        var p = def.params[k];
        var v = FS().effectParam(e, k);
        if (p.type === 'combo') body.appendChild(selectRow(p.label, p.options, v, function (val) { e[k] = val; changed({ commit: true }); }));
        else if (p.type === 'color') body.appendChild(colorRow(p.label, v, function (val) { e[k] = val; changed(); }));
        else body.appendChild(slider(p.label, num(v, p.value), { min: p.min, max: p.max, step: p.step, def: p.value, unit: p.unit }, function (val) { e[k] = val; changed(); }));
      });
      body.appendChild(h('div', { class: 'se-mask-row' },
        h('div', { class: 'se-mask-state' }, h('span', { html: I('brush', 13) }), masked ? 'Painted area only' : 'Whole layer'),
        h('button', { class: 'btn sm' + (painting ? ' on' : ''), onClick: function () { if (painting) stopPaint(); else startPaint(l, e); } }, painting ? 'Done painting' : masked ? 'Edit mask' : 'Paint mask'),
        masked && !painting ? h('button', { class: 'btn ghost sm', title: 'Remove the mask: the effect applies to the whole layer', onClick: function () { clearMask(l, e); } }, 'Clear') : null));
      body.appendChild(h('div', { class: 'prop-text' }, def.help));
      var toggle = U.toggle(e.on !== false, function (v) { e.on = v; changed({ commit: true, layers: true }); });
      var head = h('div', { class: 'se-effect-head', onClick: function (ev) {
        if (ev.target.closest('.toggle') || ev.target.closest('button')) return;
        closedFx[e.id] = open;
        renderProps();
      } },
        h('span', { class: 'se-caret' + (open ? ' open' : ''), html: I('chevron', 14) }),
        h('div', { class: 'se-effect-title' }, def.label, masked ? h('span', { class: 'se-mask-dot', title: 'Uses a painted mask' }) : null),
        toggle,
        h('button', { class: 'btn icon sm ghost', title: 'Effect actions', html: I('more', 14), onClick: function (ev) {
          U.menu(ev.currentTarget, [
            { label: 'Move up', icon: 'up', disabled: i === 0, onClick: function () { var a = l.effects; a.splice(i - 1, 0, a.splice(i, 1)[0]); changed({ commit: true, props: true }); } },
            { label: 'Move down', icon: 'down', disabled: i === l.effects.length - 1, onClick: function () { var a = l.effects; a.splice(i + 1, 0, a.splice(i, 1)[0]); changed({ commit: true, props: true }); } },
            'sep',
            { label: 'Remove effect', icon: 'trash', danger: true, onClick: function () {
              if (paint && paint.effect.id === e.id) stopPaint(true);
              l.effects.splice(i, 1);
              changed({ commit: true, props: true, layers: true });
            } },
          ], { alignRight: true });
        } }));
      list.appendChild(h('div', { class: 'se-effect' + (e.on === false ? ' off' : '') + (painting ? ' painting' : '') }, head, body));
    });
    var full = (l.effects || []).length >= F.MAX_EFFECTS;
    var addBtn = h('button', { class: 'btn sm', disabled: full, title: full ? 'A layer can have up to ' + F.MAX_EFFECTS + ' effects' : null, onClick: function (ev) {
      var items = [];
      Object.keys(F.EFFECTS).forEach(function (k) {
        items.push({ label: F.EFFECTS[k].label, icon: 'wand', onClick: function () {
          var e = newEffect(k);
          (l.effects || (l.effects = [])).push(e);
          changed({ commit: true, props: true, layers: true });
        } });
      });
      U.menu(ev.currentTarget, items, { alignRight: true });
    } }, h('span', { html: I('plus', 14) }), 'Add effect');
    if (!(l.effects || []).length) list.appendChild(h('div', { class: 'prop-text' }, 'Bring the picture to life: ripple water, sway trees, scroll clouds, make lights flicker or pulse to music.'));
    return section('Effects', [list], addBtn);
  }

  // ---------------------------------------------------------------------------- mask painting

  function maskSizeFor(l) {
    var sz = engine.layerSize(l);
    var k = Math.min(1, 1024 / Math.max(sz.w, sz.h));
    return { w: Math.max(8, Math.round(sz.w * k)), h: Math.max(8, Math.round(sz.h * k)) };
  }

  function ensureMaskCanvas(l, e) {
    var key = l.id + '/' + e.id;
    var m = sess().masks[key];
    if (m) return Promise.resolve(m);
    var size = maskSizeFor(l);
    var c = document.createElement('canvas');
    c.width = size.w;
    c.height = size.h;
    var g = c.getContext('2d', { willReadFrequently: true }); // undo snapshots read it back
    g.fillStyle = '#000';
    g.fillRect(0, 0, size.w, size.h);
    m = { canvas: c, dirty: false };
    sess().masks[key] = m;
    if (!e.mask) return Promise.resolve(m);
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () { g.drawImage(img, 0, 0, size.w, size.h); resolve(m); };
      img.onerror = function () { resolve(m); };
      img.src = assetUrl(e.mask);
    });
  }

  function startPaint(l, e) {
    if (paint) stopPaint();
    ensureMaskCanvas(l, e).then(function (m) {
      engine.setLiveMask(l.id, e.id, m.canvas);
      engine.maskOverlay = { layerId: l.id, effectId: e.id };
      paint = { layer: l, effect: e, mask: m, g: m.canvas.getContext('2d'), undo: [], stroke: null };
      if (sess().selected !== l.id) select(l.id);
      renderProps();
      renderPaintBar();
      els.viewport.classList.add('painting');
      redraw();
    });
  }

  function stopPaint(silent) {
    if (!paint) return;
    paint = null;
    if (engine) engine.maskOverlay = null;
    if (els.viewport) els.viewport.classList.remove('painting');
    if (els.paintBar) els.paintBar.classList.add('hidden');
    if (els.brush) els.brush.style.display = 'none';
    if (!silent) renderProps();
    redraw();
  }

  function clearMask(l, e) {
    var key = l.id + '/' + e.id;
    delete sess().masks[key];
    if (engine) engine.setLiveMask(l.id, e.id, null);
    e.mask = null;
    changed({ commit: true, props: true });
  }

  function maskEdited() {
    paint.mask.dirty = true;
    engine.updateLiveMask(paint.layer.id, paint.effect.id);
    sess().dirty = true;
    updateDirty();
    redraw();
  }

  function pushMaskUndo() {
    var c = paint.mask.canvas;
    paint.undo.push(paint.g.getImageData(0, 0, c.width, c.height));
    if (paint.undo.length > 25) paint.undo.shift();
  }

  function maskOp(op) {
    if (!paint) return;
    var c = paint.mask.canvas;
    var g = paint.g;
    if (op === 'undo') {
      var img = paint.undo.pop();
      if (img) { g.putImageData(img, 0, 0); maskEdited(); }
      return;
    }
    pushMaskUndo();
    if (op === 'fill' || op === 'clear') {
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
      g.fillStyle = op === 'fill' ? '#fff' : '#000';
      g.fillRect(0, 0, c.width, c.height);
    } else if (op === 'invert') {
      var d = g.getImageData(0, 0, c.width, c.height);
      for (var i = 0; i < d.data.length; i += 4) { d.data[i] = 255 - d.data[i]; d.data[i + 1] = 255 - d.data[i + 1]; d.data[i + 2] = 255 - d.data[i + 2]; }
      g.putImageData(d, 0, 0);
    }
    maskEdited();
  }

  /** CSS point over the canvas → mask pixel. */
  function maskPoint(x, y) {
    var l = paint.layer;
    var d = engine.viewToDesign(x, y);
    var g = engine.geom(l);
    var dx = d.x - g.cx;
    var dy = d.y - g.cy;
    var c = Math.cos(-g.rot);
    var s = Math.sin(-g.rot);
    var lx = dx * c - dy * s;
    var ly = dx * s + dy * c;
    if (g.flip) lx = -lx;
    var cv = paint.mask.canvas;
    return { x: (lx / Math.abs(g.w) + 0.5) * cv.width, y: (ly / Math.abs(g.h) + 0.5) * cv.height, k: cv.width / (Math.abs(g.w) * engine.viewScale()) };
  }

  function dab(p, erase) {
    var b = S.ui.brush;
    var g = paint.g;
    var r = Math.max(0.5, (b.size / 2) * p.k);
    var inner = r * (1 - b.softness);
    var col = erase ? '0,0,0' : '255,255,255';
    var grad = g.createRadialGradient(p.x, p.y, Math.min(inner, r - 0.01), p.x, p.y, r);
    grad.addColorStop(0, 'rgba(' + col + ',1)');
    grad.addColorStop(1, 'rgba(' + col + ',0)');
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = b.strength * (b.softness > 0.5 ? 0.6 : 1);
    g.fillStyle = grad;
    g.beginPath();
    g.arc(p.x, p.y, r, 0, Math.PI * 2);
    g.fill();
    g.globalAlpha = 1;
  }

  function paintTo(x, y) {
    var st = paint.stroke;
    var p = maskPoint(x, y);
    if (!st.last) { dab(p, st.erase); st.last = p; return; }
    var dx = p.x - st.last.x;
    var dy = p.y - st.last.y;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var step = Math.max(0.5, (S.ui.brush.size / 2) * p.k * 0.3);
    if (dist < step) return;
    var n = Math.ceil(dist / step);
    for (var i = 1; i <= n; i++) dab({ x: st.last.x + dx * i / n, y: st.last.y + dy * i / n, k: p.k }, st.erase);
    st.last = p;
  }

  function renderPaintBar() {
    var bar = els.paintBar;
    if (!bar || !paint) return;
    U.clear(bar);
    bar.classList.remove('hidden');
    var b = S.ui.brush;
    var mini = function (label, value, o, on) {
      var out = h('span', { class: 'prop-value' }, fmt(value, o.step));
      var input = h('input', { type: 'range', min: o.min, max: o.max, step: o.step, value: value });
      U.rangeFill(input);
      input.addEventListener('input', function () { var n = parseFloat(input.value); out.textContent = fmt(n, o.step); U.rangeFill(input); on(n); });
      return h('label', { class: 'pb-slider' }, h('span', { class: 'pb-label' }, label), input, out);
    };
    var def = FS().EFFECTS[paint.effect.type];
    U.add(bar,
      h('div', { class: 'pb-title' }, h('span', { html: I('brush', 15) }), h('span', null, 'Mask: ' + def.label), h('span', { class: 'hint' }, 'on ' + (paint.layer.name || 'layer'))),
      U.segmented([
        { value: 'paint', label: 'Paint', icon: 'brush', title: 'Paint where the effect applies' },
        { value: 'erase', label: 'Erase', icon: 'eraser', title: 'Remove the effect (or hold right mouse button / Alt)' },
      ], b.mode, function (v) { b.mode = v; renderPaintBar(); }),
      mini('Size', b.size, { min: 4, max: 400, step: 1 }, function (v) { b.size = v; updateBrushCursor(); }),
      mini('Softness', b.softness, { min: 0, max: 1, step: 0.05 }, function (v) { b.softness = v; }),
      mini('Strength', b.strength, { min: 0.05, max: 1, step: 0.05 }, function (v) { b.strength = v; }),
      h('div', { class: 'pb-actions' },
        h('button', { class: 'btn sm', title: 'Effect everywhere', onClick: function () { maskOp('fill'); } }, 'Fill'),
        h('button', { class: 'btn sm', title: 'Effect nowhere', onClick: function () { maskOp('clear'); } }, 'Clear'),
        h('button', { class: 'btn sm', title: 'Swap painted and unpainted', onClick: function () { maskOp('invert'); } }, 'Invert'),
        h('button', { class: 'btn icon sm', title: 'Undo stroke (Ctrl+Z)', html: I('undo', 15), onClick: function () { maskOp('undo'); } }),
        h('button', { class: 'btn primary sm', onClick: function () { stopPaint(); } }, 'Done')));
  }

  function updateBrushCursor(x, y) {
    var c = els.brush;
    if (!c) return;
    var size = S.ui.brush.size;
    c.style.width = c.style.height = size + 'px';
    if (x != null) { c.style.left = (x - size / 2) + 'px'; c.style.top = (y - size / 2) + 'px'; }
  }

  // ---------------------------------------------------------------------------- canvas, gizmo, pointer

  function layoutCanvas() {
    var vp = els.viewport;
    var wrap = els.canvasWrap;
    if (!vp || !wrap || !scene()) return;
    var r = vp.getBoundingClientRect();
    var pad = 28;
    var aw = Math.max(50, r.width - pad * 2);
    var ah = Math.max(50, r.height - pad * 2);
    var ar = W() / H();
    var w = aw;
    var hh = w / ar;
    if (hh > ah) { hh = ah; w = hh * ar; }
    wrap.style.width = Math.round(w) + 'px';
    wrap.style.height = Math.round(hh) + 'px';
    redraw();
  }

  function sizable(l) {
    return l.type === 'fill' || l.type === 'audio' || (l.type === 'particles' && l.area);
  }

  function updateGizmo() {
    var gz = els.gizmo;
    if (!gz || !engine || !scene()) return;
    var l = selectedLayer();
    if (!l || !engine.layerVisible(l) || (l.type === 'particles' && !l.area) || paint) { gz.style.display = 'none'; return; }
    var g = engine.geom(l);
    var c = engine.designToView(g.cx, g.cy);
    var vs = engine.viewScale();
    var w = Math.abs(g.w) * vs;
    var hh = Math.abs(g.h) * vs;
    gz.style.display = 'block';
    gz.style.width = w + 'px';
    gz.style.height = hh + 'px';
    gz.style.transform = 'translate(' + (c.x - w / 2) + 'px,' + (c.y - hh / 2) + 'px) rotate(' + g.rot + 'rad)';
    gz.classList.toggle('sizable', sizable(l));
    gz.classList.toggle('no-rotate', l.type === 'particles');
  }

  function localPoint(e) {
    var r = els.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onPointerDown(e) {
    if (!engine || !scene()) return;
    var p = localPoint(e);
    if (paint) {
      e.preventDefault();
      els.hit.setPointerCapture(e.pointerId);
      pushMaskUndo();
      paint.stroke = { erase: e.button === 2 || e.altKey || S.ui.brush.mode === 'erase', last: null };
      paintTo(p.x, p.y);
      maskEdited();
      return;
    }
    if (e.button !== 0) return;
    var handle = e.target.closest && e.target.closest('[data-h]');
    var l = selectedLayer();
    var d = engine.viewToDesign(p.x, p.y);
    if (handle && l) {
      startDrag(e, l, handle.dataset.h, d);
      return;
    }
    var hit = engine.hitTest(d.x, d.y);
    if (!hit) { select('scene'); return; }
    if (!l || l.id !== hit.id) select(hit.id);
    startDrag(e, hit, 'move', d);
  }

  function startDrag(e, l, kind, d) {
    e.preventDefault();
    els.hit.setPointerCapture(e.pointerId);
    var g = engine.geom(l);
    var area = l.type === 'particles' ? l.area : null;
    drag = {
      kind: kind, layer: l, start: d, g: g,
      x: num(l.x, W() / 2), y: num(l.y, H() / 2), scale: num(l.scale, 1), rotation: num(l.rotation, 0),
      w: area ? area.w : num(l.w, 0), h: area ? area.h : num(l.h, 0),
      dist: Math.max(1, Math.hypot(d.x - g.cx, d.y - g.cy)),
      angle: Math.atan2(d.y - g.cy, d.x - g.cx),
      moved: false,
    };
  }

  function snapAxis(v, targets, tol) {
    for (var i = 0; i < targets.length; i++) if (Math.abs(v - targets[i]) <= tol) return targets[i];
    return null;
  }

  function onPointerMove(e) {
    if (!engine || !scene()) return;
    var p = localPoint(e);
    if (S.ui.parallax && !drag && !paint) {
      var r = els.canvas.getBoundingClientRect();
      engine.setMouse(p.x / r.width * 2 - 1, p.y / r.height * 2 - 1);
    }
    if (paint) {
      els.brush.style.display = 'block';
      updateBrushCursor(p.x, p.y);
      if (paint.stroke) { paintTo(p.x, p.y); maskEdited(); }
      return;
    }
    if (!drag) {
      var d0 = engine.viewToDesign(p.x, p.y);
      els.hit.style.cursor = engine.hitTest(d0.x, d0.y) ? 'move' : 'default';
      return;
    }
    var d = engine.viewToDesign(p.x, p.y);
    var l = drag.layer;
    var g = drag.g;
    drag.moved = true;
    var tol = 6 / engine.viewScale();
    if (drag.kind === 'move') {
      var nx = drag.x + (d.x - drag.start.x);
      var ny = drag.y + (d.y - drag.start.y);
      var sx = e.shiftKey ? null : snapAxis(nx, [W() / 2, 0, W()], tol);
      var sy = e.shiftKey ? null : snapAxis(ny, [H() / 2, 0, H()], tol);
      l.x = Math.round((sx != null ? sx : nx) * 10) / 10;
      l.y = Math.round((sy != null ? sy : ny) * 10) / 10;
      showGuides(sx, sy);
    } else if (drag.kind === 'rot') {
      var a = Math.atan2(d.y - g.cy, d.x - g.cx);
      var deg = drag.rotation + (a - drag.angle) * 180 / Math.PI;
      deg = ((deg + 180) % 360 + 360) % 360 - 180;
      if (e.shiftKey) deg = Math.round(deg / 15) * 15;
      l.rotation = Math.round(deg * 10) / 10;
    } else if (/^(n|s|e|w)$/.test(drag.kind) && sizable(l)) {
      var c = Math.cos(-g.rot);
      var s = Math.sin(-g.rot);
      var dx = d.x - drag.start.x;
      var dy = d.y - drag.start.y;
      var lx = dx * c - dy * s;
      var ly = dx * s + dy * c;
      var sc = num(l.scale, 1) || 1;
      var horizontal = drag.kind === 'e' || drag.kind === 'w';
      var delta = (horizontal ? lx * (drag.kind === 'e' ? 1 : -1) : ly * (drag.kind === 's' ? 1 : -1)) * 2 / sc;
      var target = l.type === 'particles' ? l.area : l;
      if (horizontal) target.w = Math.max(10, Math.round(drag.w + delta));
      else {
        var factor = l.type === 'audio' && l.style === 'mirror' ? 0.5 : 1;
        target.h = Math.max(4, Math.round(drag.h + delta * factor));
      }
    } else {
      var dist = Math.max(1, Math.hypot(d.x - g.cx, d.y - g.cy));
      var ns = drag.scale * dist / drag.dist;
      if (e.shiftKey) ns = Math.round(ns * 20) / 20;
      l.scale = Math.max(0.01, Math.round(ns * 1000) / 1000);
    }
    syncTransformFields();
    redraw();
  }

  function onPointerUp(e) {
    if (paint && paint.stroke) {
      paint.stroke = null;
      try { els.hit.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      return;
    }
    if (!drag) return;
    var moved = drag.moved;
    drag = null;
    showGuides(null, null);
    try { els.hit.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    if (moved) changed({ commit: true });
  }

  function showGuides(sx, sy) {
    if (!els.guideV) return;
    if (sx != null) { var a = engine.designToView(sx, 0); els.guideV.style.display = 'block'; els.guideV.style.left = a.x + 'px'; } else els.guideV.style.display = 'none';
    if (sy != null) { var b = engine.designToView(0, sy); els.guideH.style.display = 'block'; els.guideH.style.top = b.y + 'px'; } else els.guideH.style.display = 'none';
  }

  function onWheel(e) {
    if (!paint) return;
    e.preventDefault();
    var b = S.ui.brush;
    b.size = Math.max(4, Math.min(400, Math.round(b.size * (e.deltaY < 0 ? 1.12 : 0.89))));
    var p = localPoint(e);
    updateBrushCursor(p.x, p.y);
    renderPaintBar();
  }

  // Synthetic beat for audio layers while editing.
  var fakeAudio = new Array(128).fill(0);
  var t0 = performance.now();
  function feedFakeAudio() {
    var t = (performance.now() - t0) / 1000;
    var beat = Math.pow(Math.max(0, Math.sin(t * Math.PI * 2 * 1.8)), 8);
    for (var i = 0; i < 64; i++) {
      var f = i / 64;
      var v = (1 - f) * 0.6 * beat + 0.22 * (0.5 + 0.5 * Math.sin(t * 3 + i * 0.45)) * (1 - f * 0.5) + 0.05;
      fakeAudio[i] = fakeAudio[64 + i] = v;
    }
    engine.setAudio(fakeAudio);
  }

  // ---------------------------------------------------------------------------- top bar & chrome

  function renderUndo() {
    if (!els.undoBtn) return;
    var s = sess();
    els.undoBtn.disabled = !s || s.undo.length < 2;
    els.redoBtn.disabled = !s || !s.redo.length;
  }

  function newMenu(anchor) {
    var items = [
      { label: 'Blank scene', icon: 'file', onClick: function () { newScene(null); } },
      { label: 'From an image…', icon: 'image', onClick: function () {
        newScene(null).then(function (res) { if (res) pickImages(); });
      } },
      { header: 'Templates' },
    ];
    TEMPLATES.forEach(function (t) { items.push({ label: t.title, icon: 'sparkle', onClick: function () { newScene(t); } }); });
    U.menu(anchor, items);
  }

  function renderTopbar() {
    var bar = els.topbar;
    if (!bar) return;
    U.clear(bar);
    var s = sess();
    bar.appendChild(h('h1', null, 'Create'));
    bar.appendChild(window.CreateView.modeSwitch('scene'));
    if (!s) {
      bar.appendChild(h('div', { class: 'spacer' }));
      return;
    }
    var title = h('input', { class: 'input', value: s.scene.title || '', spellcheck: false, style: { flex: '0 1 220px', minWidth: '150px' }, title: 'Wallpaper name', placeholder: 'Scene name' });
    title.addEventListener('input', function () { s.scene.title = title.value; s.dirty = true; updateDirty(); });
    title.addEventListener('change', commit);
    els.undoBtn = h('button', { class: 'btn icon', title: 'Undo (Ctrl+Z)', html: I('undo', 16), onClick: undo });
    els.redoBtn = h('button', { class: 'btn icon', title: 'Redo (Ctrl+Y)', html: I('redo', 16), onClick: redo });
    els.dirtyHint = h('span', { class: 'hint' + (s.dirty ? '' : ' hidden'), title: 'This scene has changes that are not saved yet' }, 'Unsaved');
    U.add(bar,
      title,
      h('button', { class: 'btn', onClick: function (e) { newMenu(e.currentTarget); } }, h('span', { html: I('plus', 15) }), 'New'),
      h('div', { class: 'spacer' }),
      els.undoBtn, els.redoBtn,
      els.dirtyHint,
      s.itemId ? h('button', { class: 'btn', disabled: !!els.saving, onClick: function () { save(true, false); } }, 'Save as new') : null,
      h('button', { class: 'btn', disabled: !!els.saving, onClick: function () { save(false, true); } }, h('span', { html: I('play', 13) }), 'Save & apply'),
      h('button', { class: 'btn primary', disabled: !!els.saving, title: 'Ctrl+S', onClick: function () { save(false, false); } }, h('span', { html: I('save', 15) }), s.itemId ? 'Save' : 'Save to library'));
    renderUndo();
  }

  function updateDirty() {
    var s = sess();
    if (els.dirtyHint) els.dirtyHint.classList.toggle('hidden', !(s && s.dirty));
  }

  function renderStatus() {
    var bar = els.status;
    if (!bar || !engine) return;
    U.clear(bar);
    var ui = S.ui;
    U.add(bar,
      h('button', { class: 'btn sm' + (ui.playing ? '' : ' on'), title: ui.playing ? 'Pause the animation' : 'Play the animation', onClick: function () {
        ui.playing = !ui.playing;
        if (ui.playing) engine.start(); else engine.stop();
        renderStatus();
        redraw();
      } }, h('span', { html: I(ui.playing ? 'pause' : 'play', 12) }), ui.playing ? 'Pause' : 'Play'),
      h('button', { class: 'btn sm' + (ui.parallax ? ' on' : ''), title: 'Move the mouse over the canvas to see how layers follow it on your desktop', onClick: function () {
        ui.parallax = !ui.parallax;
        engine.parallaxEnabled = ui.parallax;
        if (!ui.parallax) { engine.setMouse(0, 0); engine.mouse.x = engine.mouse.y = 0; }
        renderStatus();
        redraw();
      } }, h('span', { html: I('mouse', 13) }), 'Preview parallax'),
      h('div', { class: 'spacer' }),
      h('span', { class: 'hint' }, scene().width + ' × ' + scene().height),
      els.fps = h('span', { class: 'hint se-fps' }, ''));
  }

  function renderAll() {
    renderTopbar();
    renderLayers();
    renderProps();
    renderStatus();
    layoutCanvas();
  }

  // ---------------------------------------------------------------------------- start screen

  function renderStart(content) {
    var cards = TEMPLATES.map(function (t) {
      return h('button', { class: 'se-start-card', onClick: function () { newScene(t); } },
        h('span', { class: 'se-start-icon', html: I('sparkle', 20) }),
        h('div', null, h('div', { class: 'se-start-title' }, t.title), h('div', { class: 'se-start-sub' }, t.desc)));
    });
    var mine = App.S.library.filter(function (i) { return i.type === 'scene' && i.origin !== 'builtin'; });
    content.appendChild(h('div', { class: 'se-start' }, h('div', { class: 'se-start-inner' },
      h('div', { class: 'big-icon', html: I('layers', 30) }),
      h('h2', null, 'Make your own scene wallpaper'),
      h('p', null, 'Stack images, text, clocks and gradients, then bring them to life with water ripples, swaying, scrolling clouds, flickering lights, snow, rain, fireflies, audio bars and mouse parallax.'),
      h('div', { class: 'se-start-actions' },
        h('button', { class: 'btn primary', onClick: function () { newScene(null).then(function (res) { if (res) pickImages(); }); } }, h('span', { html: I('image', 16) }), 'Start from an image'),
        h('button', { class: 'btn', onClick: function () { newScene(null); } }, h('span', { html: I('file', 16) }), 'Blank scene')),
      h('div', { class: 'group-title', style: { textAlign: 'left', marginTop: '28px' } }, 'Or start from a template'),
      h('div', { class: 'se-start-grid' }, cards),
      mine.length ? h('div', { class: 'group-title', style: { textAlign: 'left', marginTop: '24px' } }, 'Your scenes') : null,
      mine.length ? h('div', { class: 'se-start-grid' }, mine.map(function (it) {
        return h('button', { class: 'se-start-card', onClick: function () { openItem(it.id); } },
          h('span', { class: 'se-start-thumb', style: it.thumbUrl ? { backgroundImage: 'url("' + it.thumbUrl + '")' } : null }),
          h('div', null, h('div', { class: 'se-start-title' }, it.title), h('div', { class: 'se-start-sub' }, 'Edit')));
      })) : null)));
  }

  // ---------------------------------------------------------------------------- mount

  function mountSession() {
    var content = els.content;
    if (!content) return;
    if (engine) { engine.destroy(); engine = null; }
    if (resizeObs) { resizeObs.disconnect(); resizeObs = null; }
    U.clear(content);
    var s = sess();
    if (!s) {
      renderTopbar();
      renderStart(content);
      return;
    }
    els.layerList = h('div', { class: 'se-layer-list' });
    els.sceneRow = h('div', { class: 'se-layer se-scene-row', onClick: function () { select('scene'); } },
      h('span', { class: 'se-layer-icon', html: I('settings', 15) }), h('div', { class: 'se-layer-text' }, h('div', { class: 'se-layer-name' }, 'Scene settings'), h('div', { class: 'se-layer-sub' }, 'Canvas, background, parallax')));
    var layersPane = h('aside', { class: 'se-layers' },
      h('div', { class: 'se-pane-head' }, h('div', { class: 'group-title' }, 'Layers'),
        h('button', { class: 'btn sm primary', onClick: function (e) { addMenu(e.currentTarget); } }, h('span', { html: I('plus', 14) }), 'Add')),
      els.layerList,
      els.sceneRow);

    els.canvas = h('canvas', { class: 'se-canvas' });
    els.gizmo = h('div', { class: 'se-gizmo' },
      ['nw', 'ne', 'sw', 'se'].map(function (k) { return h('div', { class: 'gz-h gz-' + k, dataset: { h: k } }); }),
      ['n', 's', 'e', 'w'].map(function (k) { return h('div', { class: 'gz-h gz-edge gz-' + k, dataset: { h: k } }); }),
      h('div', { class: 'gz-rot-line' }),
      h('div', { class: 'gz-h gz-rot', dataset: { h: 'rot' }, title: 'Rotate (Shift snaps to 15°)' }));
    els.guideV = h('div', { class: 'se-guide v' });
    els.guideH = h('div', { class: 'se-guide h' });
    els.brush = h('div', { class: 'se-brush' });
    els.hit = h('div', { class: 'se-hit' }, els.gizmo);
    els.canvasWrap = h('div', { class: 'se-canvas-wrap' }, els.canvas, els.guideV, els.guideH, els.hit, els.brush);
    els.paintBar = h('div', { class: 'se-paintbar hidden' });
    els.viewport = h('div', { class: 'se-viewport' }, els.canvasWrap, els.paintBar);
    els.status = h('div', { class: 'se-status' });
    var stage = h('div', { class: 'se-stage' }, els.viewport, els.status);
    els.props = h('aside', { class: 'se-props' });
    content.appendChild(h('div', { class: 'scene-ed' }, layersPane, stage, els.props));

    els.hit.addEventListener('pointerdown', onPointerDown);
    els.hit.addEventListener('pointermove', onPointerMove);
    els.hit.addEventListener('pointerup', onPointerUp);
    els.hit.addEventListener('pointercancel', onPointerUp);
    els.hit.addEventListener('pointerleave', function () {
      if (els.brush) els.brush.style.display = 'none';
      if (S.ui.parallax && engine) engine.setMouse(0, 0);
    });
    els.hit.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    els.hit.addEventListener('wheel', onWheel, { passive: false });
    els.hit.addEventListener('dblclick', function () {
      var l = selectedLayer();
      if (l && l.type === 'text') { var t = els.props.querySelector('textarea'); if (t) { t.focus(); t.select(); } }
    });

    try {
      engine = new window.FweScene(els.canvas, { fit: 'contain', maxDpr: 1.5, parallax: S.ui.parallax, variants: false });
    } catch (err) {
      content.appendChild(h('div', { class: 'notice' }, err.message));
      return;
    }
    engine.parallaxEnabled = S.ui.parallax;
    Object.keys(s.masks).forEach(function (key) {
      var parts = key.split('/');
      engine.setLiveMask(parts[0], parts[1], s.masks[key].canvas);
    });
    var frames = 0;
    engine.onFrame = function (eng) {
      if (eng.usesAudio()) feedFakeAudio();
      updateGizmo();
      if (++frames % 30 === 0 && els.fps) els.fps.textContent = Math.round(eng.measuredFps) + ' fps';
    };
    engine.load(s.scene, s.baseUrl).then(function () {
      if (sess() === s) { renderProps(); redraw(); }
    });
    if (S.ui.playing) engine.start();
    resizeObs = new ResizeObserver(function () { layoutCanvas(); });
    resizeObs.observe(els.viewport);
    renderAll();
    if (paint) { var p = paint; paint = null; startPaint(p.layer, p.effect); }
  }

  window.SceneEditor = {
    mount: function (content, topbar, opts) {
      opts = opts || {};
      els = { content: content, topbar: topbar };
      if (opts.itemId) { mountSession(); if (!sess() || sess().itemId !== opts.itemId) openItem(opts.itemId); return; }
      if (opts.sceneFromImage) { mountSession(); fromLibraryImage(opts.sceneFromImage); return; }
      if (opts.newScene && !sess()) { mountSession(); newScene(null); return; }
      mountSession();
    },
    unmount: function () {
      if (engine) engine.destroy();
      engine = null;
      if (resizeObs) resizeObs.disconnect();
      resizeObs = null;
      drag = null;
      if (paint) { paint.stroke = null; }
      els = {};
    },
    onLibrary: function () {
      if (!sess() && els.content) mountSession();
    },
    dropText: function () {
      return sess() ? { title: 'Drop images to add them as layers', sub: 'Videos, folders and other files still go to your library' } : null;
    },
    onDropFiles: function (paths) {
      var s = sess();
      if (!s) return false;
      // Only a drop of images becomes layers; anything else goes to the library as usual.
      var imgs = paths.filter(function (p) { return IMAGE_RE.test(p); });
      if (!imgs.length || imgs.length !== paths.length) return false;
      App.call('scene:addImagePaths', s.sceneId, imgs).then(function (list) { if (list && list.length) addImages(list); });
      return true;
    },
    onKey: function (e) {
      var s = sess();
      if (!s || !els.content) return;
      if (document.querySelector('#layer .backdrop')) return; // a dialog is open
      var key = e.key.toLowerCase();
      var ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && key === 's') { e.preventDefault(); save(false, false); return; }
      var tag = (e.target.tagName || '').toLowerCase();
      var typing = tag === 'input' || tag === 'textarea' || tag === 'select';
      if (typing) return;
      if (ctrl && key === 'z' && !e.shiftKey) { e.preventDefault(); if (paint) maskOp('undo'); else undo(); return; }
      if (ctrl && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
      if (key === 'escape') { if (paint) stopPaint(); else select('scene'); return; }
      if (paint) {
        if (key === '[') { S.ui.brush.size = Math.max(4, Math.round(S.ui.brush.size * 0.85)); renderPaintBar(); updateBrushCursor(); }
        if (key === ']') { S.ui.brush.size = Math.min(400, Math.round(S.ui.brush.size * 1.18)); renderPaintBar(); updateBrushCursor(); }
        if (key === 'x') { S.ui.brush.mode = S.ui.brush.mode === 'paint' ? 'erase' : 'paint'; renderPaintBar(); }
        return;
      }
      var l = selectedLayer();
      if (!l) return;
      if (key === 'delete' || key === 'backspace') { e.preventDefault(); removeLayer(l.id); return; }
      if (ctrl && key === 'd') { e.preventDefault(); duplicateLayer(l.id); return; }
      var step = e.shiftKey ? 10 : 1;
      var moves = { arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] };
      if (moves[key] && !(l.type === 'particles' && !l.area)) {
        e.preventDefault();
        l.x = num(l.x, W() / 2) + moves[key][0];
        l.y = num(l.y, H() / 2) + moves[key][1];
        syncTransformFields();
        changed();
      }
    },
  };
})();
