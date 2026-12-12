/* App shell: navigation, live state wiring, drag & drop, now-playing panel. */
(function () {
  'use strict';
  var U = window.U;
  var h = U.h;
  var App = window.App;
  var I = window.I;
  var S = App.S;

  var VIEWS = {
    library: window.LibraryView,
    playlists: window.PlaylistsView,
    displays: window.DisplaysView,
    create: window.CreateView,
    settings: window.SettingsView,
  };
  var NAV = [
    { id: 'library', label: 'Library', icon: 'library' },
    { id: 'playlists', label: 'Playlists', icon: 'playlist' },
    { id: 'displays', label: 'Displays', icon: 'display' },
    { id: 'create', label: 'Create', icon: 'create' },
    { id: 'settings', label: 'Settings', icon: 'settings' },
  ];

  var current = null;
  var topbar = document.getElementById('topbar');
  var content = document.getElementById('content');

  function call(view, method, arg) {
    if (view && typeof view[method] === 'function') view[method](arg);
  }

  function renderNav() {
    var nav = document.getElementById('nav');
    U.clear(nav);
    NAV.forEach(function (n) {
      var count = n.id === 'library' ? S.library.length : n.id === 'playlists' ? S.playlists.length : null;
      nav.appendChild(h('button', { class: 'nav-item' + (S.view === n.id ? ' active' : ''), onClick: function () { App.navigate(n.id); } },
        h('span', { html: I(n.icon, 18) }), n.label, count ? h('span', { class: 'count' }, String(count)) : null));
    });
  }

  function renderNow() {
    var box = document.getElementById('now');
    if (!S.settings) return;
    U.clear(box);
    var nums = {};
    App.displays().forEach(function (d) { nums[d.key] = d; });
    var order = function (s) { return nums[s.key] ? nums[s.key].num : 0; };
    var slots = (S.status.slots || []).slice().sort(function (a, b) { return order(a) - order(b); });
    var list = h('div', { class: 'now-list' });
    slots.forEach(function (s) {
      var it = s.itemId ? App.item(s.itemId) : null;
      var d = nums[s.key];
      var name = s.key === 'span' ? 'All displays' : d ? d.name : 'Display';
      var sub = it ? it.title : 'Windows wallpaper';
      if (s.state === 'paused' && s.reason) sub = 'Paused · ' + s.reason.toLowerCase();
      if (s.state === 'error') sub = 'Error · ' + (s.error || 'failed to load');
      if (s.state === 'stopped') sub = 'Stopped' + (s.reason ? ' · ' + s.reason.toLowerCase() : '');
      list.appendChild(h('div', { class: 'now-row', title: s.error || (it ? it.title : ''), onClick: function () {
        if (it) { S.lib.selected = it.id; App.navigate('library'); } else App.navigate('displays');
      } },
        h('div', { class: 'now-thumb', style: it && it.thumbUrl ? { backgroundImage: 'url("' + it.thumbUrl + '")' } : null }, h('span', { class: 'dot st-' + s.state })),
        h('div', { class: 'now-text' }, h('div', { class: 'now-name' }, name), h('div', { class: 'now-sub' }, sub))));
    });
    var paused = !!S.status.userPaused;
    var muted = !!S.settings.audio.muted;
    U.add(box, 
      h('div', { class: 'now-title' }, h('span', null, 'On your desktop')),
      list,
      h('div', { class: 'now-controls' },
        h('button', { class: 'btn sm' + (paused ? ' on' : ''), title: paused ? 'Resume wallpapers' : 'Pause wallpapers', onClick: function () { App.call('control:pause'); } },
          h('span', { html: I(paused ? 'play' : 'pause', 13) }), paused ? 'Resume' : 'Pause'),
        h('button', { class: 'btn sm' + (muted ? ' on' : ''), title: muted ? 'Unmute' : 'Mute', onClick: function () { App.call('control:mute'); } },
          h('span', { html: I(muted ? 'mute' : 'volume', 14) }), muted ? 'Muted' : 'Sound')));
  }

  function mount(opts) {
    U.closeMenu();
    if (current) call(current, 'unmount');
    U.clear(topbar);
    U.clear(content);
    var view = VIEWS[S.view] ? S.view : 'library';
    S.view = view;
    current = VIEWS[view];
    current.mount(content, topbar, opts || {});
    renderNav();
  }

  App.on('navigate', mount);

  // ---------------------------------------------------------------------------- live state

  window.fwe.on('library', function (lib) {
    S.library = lib;
    call(current, 'onLibrary');
    renderNav();
    renderNow();
  });
  window.fwe.on('playlists', function (pls) {
    S.playlists = pls;
    call(current, 'onPlaylists');
    renderNav();
  });
  window.fwe.on('status', function (st) {
    S.status = st;
    call(current, 'onStatus');
    renderNow();
  });
  window.fwe.on('settings', function (s) {
    S.settings = s;
    call(current, 'onSettings');
    renderNow();
  });
  window.fwe.on('navigate', function (view) { App.navigate(view); });

  document.addEventListener('keydown', function (e) { call(current, 'onKey', e); });

  // ---------------------------------------------------------------------------- drag & drop import

  var overlay = document.getElementById('drop-overlay');
  overlay.querySelector('.drop-icon').innerHTML = I('upload', 40);
  var depth = 0;
  var hasFiles = function (e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0; };
  window.addEventListener('dragenter', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (!depth) {
      // A view can take dropped files itself (the scene editor adds images as layers).
      var custom = current && typeof current.dropText === 'function' ? current.dropText() : null;
      overlay.querySelector('.drop-title').textContent = custom ? custom.title : 'Drop to add to your library';
      overlay.querySelector('.drop-sub').textContent = custom ? custom.sub : 'Videos, images, web pages, shaders, or whole folders';
    }
    depth++;
    overlay.classList.add('show');
  });
  window.addEventListener('dragleave', function (e) {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) overlay.classList.remove('show');
  });
  window.addEventListener('dragover', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('drop', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    overlay.classList.remove('show');
    var paths = Array.prototype.map.call(e.dataTransfer.files, function (f) { return window.fwe.pathForFile(f); }).filter(Boolean);
    if (!paths.length) return;
    if (current && typeof current.onDropFiles === 'function' && current.onDropFiles(paths)) return;
    App.call('library:addPaths', paths).then(function (res) {
      if (S.view !== 'library') App.navigate('library');
      window.LibraryView.importResult(res);
      setTimeout(function () { App.emit('navigate'); }, 0);
    });
  });

  // ---------------------------------------------------------------------------- boot

  window.fwe.invoke('state').then(function (st) {
    S.library = st.library;
    S.playlists = st.playlists;
    S.settings = st.settings;
    S.status = st.status;
    S.typeSchemas = st.typeSchemas;
    S.webExtra = st.webExtra;
    S.info = st.info;
    S.ready = true;
    var hash = (location.hash || '').replace('#', '');
    S.view = VIEWS[hash] ? hash : 'library';
    mount();
    renderNow();
  });
})();
