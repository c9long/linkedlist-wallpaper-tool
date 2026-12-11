/* Library view: browse, filter, customize and apply wallpapers. */
(function () {
  'use strict';
  var U = window.U;
  var h = U.h;
  var App = window.App;
  var I = window.I;

  var els = {};
  var detailsSig = '';
  var hoverTimer = null;

  function ui() { return App.S.settings.ui; }

  function saveUi(patch) {
    Object.assign(App.S.settings.ui, patch);
    App.call('settings:set', { ui: patch });
  }

  function typeMatches(item, filter) {
    if (filter === 'all') return true;
    if (filter === 'web') return item.type === 'web' || item.type === 'url';
    return item.type === filter;
  }

  var LIVE_RES = ['4K', '2K', '1080p'];

  /** Which screen resolutions a wallpaper is sharp at, and why: { names, why } or null when unknown. */
  function resolutionInfo(item) {
    if (item.type === 'shader' || (item.type === 'web' && item.origin === 'builtin')) {
      return { names: LIVE_RES, why: 'Drawn live at your screen\'s own resolution, up to 4K' };
    }
    if (item.type === 'scene' && Array.isArray(item.size)) {
      var r = item.resolutions || [];
      var canvas = 'canvas ' + item.size[0] + ' × ' + item.size[1];
      if (!r.length) return { names: [item.size[0] + ' × ' + item.size[1]], why: 'Made on a ' + canvas };
      return {
        names: r,
        why: 'Pictures sharp up to ' + r[0] + (r.length > 1 ? ', with ' + r.slice(1).join(' and ') + ' copies for smaller screens' : '') + ' (' + canvas + ')',
      };
    }
    return null;
  }

  function filtered() {
    var q = App.S.lib.search.trim().toLowerCase();
    var f = ui().filter || 'all';
    var favs = !!ui().favoritesOnly;
    var list = App.S.library.filter(function (i) {
      if (!typeMatches(i, f)) return false;
      if (favs && !i.favorite) return false;
      if (q) {
        var tall = Array.isArray(i.size) && i.size[1] > i.size[0] ? ' vertical portrait' : '';
        var hay = (i.title + ' ' + (i.tags || []).join(' ') + ' ' + (i.description || '') + ' ' + (window.TYPE_LABEL[i.type] || '') + ' ' + ((resolutionInfo(i) || {}).names || []).join(' ') + tall).toLowerCase();
        return q.split(/\s+/).every(function (w) { return hay.indexOf(w) >= 0; });
      }
      return true;
    });
    var sort = ui().sort || 'added';
    list.sort(function (a, b) {
      if (sort === 'name') return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
      if (sort === 'type') return a.type.localeCompare(b.type) || a.title.localeCompare(b.title);
      return (b.addedAt || 0) - (a.addedAt || 0);
    });
    return list;
  }

  // ------------------------------------------------------------------------------ actions

  function importResult(res) {
    if (!res) return;
    var n = res.added.length;
    var skipped = res.skippedCount || 0;
    var reasons = (res.skipped || []).slice(0, 4).map(function (s) { return '• ' + s.path.split(/[\\/]/).pop() + ': ' + s.reason; }).join('\n');
    if (n) {
      U.toast('Added ' + U.plural(n, 'wallpaper'), skipped ? U.plural(skipped, 'file') + ' skipped\n' + reasons : null, 'ok');
      App.S.lib.selected = res.added[0];
    } else {
      U.toast('Nothing was added', reasons || 'No supported files were found.', skipped ? 'error' : 'info');
    }
  }

  function addUrlDialog() {
    var url = h('input', { class: 'input', placeholder: 'https://…' });
    var title = h('input', { class: 'input', placeholder: 'Optional' });
    U.modal({
      title: 'Add a web page',
      body: h('div', null,
        h('div', { class: 'field' }, h('label', null, 'Address'), url,
          h('div', { class: 'hint' }, 'Any website works. YouTube links are turned into a muted, looping, chrome-less player automatically.')),
        h('div', { class: 'field' }, h('label', null, 'Title'), title)),
      buttons: [
        { label: 'Cancel', ghost: true },
        { label: 'Add', primary: true, onClick: function () {
          if (!url.value.trim()) { url.focus(); return false; }
          return App.call('library:addUrl', { url: url.value, title: title.value }).then(function (id) {
            if (!id) return false;
            App.S.lib.selected = id;
            U.toast('Added web page', null, 'ok');
          });
        } },
      ],
    });
  }

  function addMenu(anchor) {
    U.menu(anchor, [
      { label: 'Add files…', icon: 'file', onClick: function () { App.call('library:pickFiles').then(importResult); } },
      { label: 'Import a folder…', icon: 'folder', onClick: function () { App.call('library:pickFolder').then(importResult); } },
      { label: 'Add a web page…', icon: 'link', onClick: addUrlDialog },
      'sep',
      { label: 'Create a scene…', icon: 'layers', onClick: function () { App.navigate('create', { newScene: true }); } },
      { label: 'Write a shader…', icon: 'create', onClick: function () { App.navigate('create', { newShader: true }); } },
    ], { alignRight: true });
  }

  function newPlaylistWith(ids) {
    var name = h('input', { class: 'input', value: 'New playlist' });
    U.modal({
      title: 'New playlist',
      body: h('div', { class: 'field' }, h('label', null, 'Name'), name),
      buttons: [
        { label: 'Cancel', ghost: true },
        { label: 'Create', primary: true, onClick: function () {
          return App.call('playlists:create', { name: name.value.trim() || 'New playlist', items: ids }).then(function (pl) {
            if (pl) U.toast('Playlist created', pl.name, 'ok');
          });
        } },
      ],
    });
  }

  function playlistMenu(anchor, item) {
    var items = [{ header: 'Add to playlist' }];
    App.S.playlists.forEach(function (pl) {
      var has = pl.items.indexOf(item.id) >= 0;
      items.push({
        label: pl.name + (has ? '  ✓' : ''),
        icon: 'playlist',
        disabled: has,
        onClick: function () {
          App.call('playlists:addItems', pl.id, [item.id]).then(function (r) { if (r) U.toast('Added to playlist', pl.name, 'ok'); });
        },
      });
    });
    if (App.S.playlists.length) items.push('sep');
    items.push({ label: 'New playlist…', icon: 'plus', onClick: function () { newPlaylistWith([item.id]); } });
    U.menu(anchor, items);
  }

  function removeItems(ids) {
    var names = ids.map(function (id) { return (App.item(id) || {}).title; });
    var builtin = ids.some(function (id) { return (App.item(id) || {}).origin === 'builtin'; });
    U.confirm('Remove from library?',
      (ids.length === 1 ? '"' + names[0] + '"' : U.plural(ids.length, 'wallpaper')) + ' will be removed from your library. ' +
      (builtin ? 'Built-in wallpapers can be restored from Settings. ' : '') + 'Your original files are not deleted.',
      'Remove', true).then(function (ok) {
      if (!ok) return;
      App.call('library:remove', ids).then(function () {
        if (ids.indexOf(App.S.lib.selected) >= 0) App.S.lib.selected = null;
        renderDetails(true);
      });
    });
  }

  function moreMenu(anchor, item) {
    var list = [];
    if (item.type === 'shader') list.push({ label: item.origin === 'created' ? 'Edit shader' : 'Edit a copy of this shader', icon: 'edit', onClick: function () { App.navigate('create', { itemId: item.id }); } });
    if (item.type === 'scene') {
      list.push({ label: item.origin === 'builtin' ? 'Edit a copy of this scene' : 'Edit scene', icon: 'edit', onClick: function () { App.navigate('create', { itemId: item.id }); } });
      list.push({ label: 'Export scene…', icon: 'upload', onClick: function () {
        App.call('scene:export', item.id).then(function (dest) { if (dest) U.toast('Scene exported', dest, 'ok'); });
      } });
    }
    if (item.type === 'image' && !item.missing) list.push({ label: 'Make a scene from this image', icon: 'layers', onClick: function () { App.navigate('create', { sceneFromImage: item.id }); } });
    list.push({ label: 'Add to playlist…', icon: 'playlist', onClick: function () { playlistMenu(anchor, item); } });
    list.push({ label: 'Regenerate thumbnail', icon: 'refresh', onClick: function () { App.call('library:regenerateThumb', [item.id]); } });
    if (item.origin !== 'builtin') list.push({ label: item.type === 'url' ? 'Open in browser' : 'Show in folder', icon: 'external', onClick: function () { App.call('library:showInFolder', item.id); } });
    list.push('sep');
    list.push({ label: 'Remove from library', icon: 'trash', danger: true, onClick: function () { removeItems([item.id]); } });
    U.menu(anchor, list, { alignRight: true });
  }

  // ------------------------------------------------------------------------------ toolbar

  function renderToolbar(bar) {
    U.clear(bar);
    var search = h('input', { class: 'input', placeholder: 'Search wallpapers', value: App.S.lib.search, spellcheck: false });
    search.addEventListener('input', U.debounce(function () { App.S.lib.search = search.value; renderGrid(); }, 120));
    search.addEventListener('keydown', function (e) { if (e.key === 'Escape') { search.value = ''; App.S.lib.search = ''; renderGrid(); } });
    els.search = search;
    U.add(bar, 
      h('h1', null, 'Library'),
      h('div', { class: 'search' }, h('span', { html: I('search', 15) }), search),
      U.segmented([
        { value: 'all', label: 'All' },
        { value: 'video', label: 'Videos' },
        { value: 'image', label: 'Images' },
        { value: 'web', label: 'Web' },
        { value: 'shader', label: 'Shaders' },
        { value: 'scene', label: 'Scenes' },
      ], ui().filter || 'all', function (v) { saveUi({ filter: v }); renderToolbar(bar); renderGrid(); }),
      h('button', {
        class: 'btn icon' + (ui().favoritesOnly ? ' on' : ''),
        title: 'Show favorites only',
        html: I('star', 16),
        onClick: function () { saveUi({ favoritesOnly: !ui().favoritesOnly }); renderToolbar(bar); renderGrid(); },
      }),
      U.select([
        { value: 'added', label: 'Recently added' },
        { value: 'name', label: 'Name' },
        { value: 'type', label: 'Type' },
      ], ui().sort || 'added', function (v) { saveUi({ sort: v }); renderGrid(); }, { title: 'Sort by', style: { width: '150px' } }),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn primary', onClick: function (e) { addMenu(e.currentTarget); } }, h('span', { html: I('plus', 16) }), 'Add'));
  }

  // ------------------------------------------------------------------------------ target bar

  function renderTargetBar() {
    var bar = els.targetBar;
    if (!bar) return;
    U.clear(bar);
    var target = App.target();
    var ds = App.displays();
    bar.appendChild(h('span', { class: 'target-label' }, 'Apply to'));
    if (App.isSpan()) {
      bar.appendChild(h('button', { class: 'chip active plain' }, h('span', { html: I('span', 15) }), 'All displays (spanned)'));
    } else {
      if (ds.length > 1) {
        bar.appendChild(h('button', { class: 'chip plain' + (target === 'all' ? ' active' : ''), onClick: function () { App.S.lib.target = 'all'; renderTargetBar(); renderDetails(true); } },
          h('span', { html: I('display', 15) }), 'All displays'));
      }
      ds.forEach(function (d) {
        var slot = App.slot(d.key);
        var it = slot && slot.itemId ? App.item(slot.itemId) : null;
        bar.appendChild(h('button', {
          class: 'chip' + (target === d.key ? ' active' : ''),
          title: (d.label || d.name) + ' · ' + d.rect.width + '×' + d.rect.height + (it ? ' · showing ' + it.title : ''),
          onClick: function () { App.S.lib.target = d.key; renderTargetBar(); renderDetails(true); },
        }, h('span', { class: 'chip-thumb', style: it && it.thumbUrl ? { backgroundImage: 'url("' + it.thumbUrl + '")' } : null }), d.name + (d.primary ? ' (main)' : '')));
      });
    }
    var hint = h('span', { class: 'target-label', style: { marginLeft: 'auto' } }, 'Double-click a wallpaper to apply it');
    bar.appendChild(hint);
  }

  // ------------------------------------------------------------------------------ grid

  function card(item, live) {
    var thumb = h('div', { class: 'thumb' });
    if (item.thumbUrl) thumb.appendChild(h('img', { src: item.thumbUrl, loading: 'lazy', draggable: 'false', alt: '' }));
    else thumb.appendChild(h('div', { class: 'placeholder', html: I(window.TYPE_ICON[item.type] || 'image', 30) }));
    thumb.appendChild(h('span', { class: 'badge type', html: I(window.TYPE_ICON[item.type], 12) + '<span>' + window.TYPE_LABEL[item.type] + '</span>' }));
    if (live && live.length) thumb.appendChild(h('span', { class: 'badge live' }, live[0] === 'all' ? 'On all' : 'On ' + live.join(', ')));
    if (item.missing) thumb.appendChild(h('span', { class: 'badge missing', html: I('alert', 12) + '<span>Missing</span>' }));
    var fav = h('button', {
      class: 'fav-btn' + (item.favorite ? ' on' : ''),
      title: item.favorite ? 'Remove from favorites' : 'Add to favorites',
      html: I('star', 15),
      onClick: function (e) {
        e.stopPropagation();
        App.call('library:update', item.id, { favorite: !item.favorite });
      },
    });
    thumb.appendChild(fav);

    var el = h('div', {
      class: 'card' + (App.S.lib.selected === item.id ? ' selected' : ''),
      dataset: { id: item.id },
      onClick: function () { select(item.id); },
      onDblclick: function () { App.apply({ kind: 'item', id: item.id }); },
    }, thumb, h('div', { class: 'card-meta' },
      h('div', { class: 'card-title', title: item.title }, item.title),
      h('div', { class: 'card-sub' }, subtitle(item))));

    if (item.type === 'video' && item.sourceUrl && !item.missing) {
      el.addEventListener('mouseenter', function () {
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(function () {
          if (thumb.querySelector('video')) return;
          var v = h('video', { src: item.sourceUrl, muted: true, autoplay: true, loop: true, playsinline: true });
          v.muted = true;
          v.style.opacity = '0';
          v.style.transition = 'opacity .25s';
          v.addEventListener('playing', function () { v.style.opacity = '1'; });
          thumb.insertBefore(v, thumb.children[1] || null);
        }, 350);
      });
      el.addEventListener('mouseleave', function () {
        clearTimeout(hoverTimer);
        var v = thumb.querySelector('video');
        if (v) { v.pause(); v.removeAttribute('src'); v.load(); v.remove(); }
      });
    }
    return el;
  }

  function subtitle(item) {
    if (item.origin === 'builtin') return 'Built-in · ' + (item.tags || []).filter(function (t) { return t !== 'Shader' && t !== 'Scene'; }).slice(0, 2).join(', ');
    if (item.type === 'url') { try { return new URL(item.source).hostname.replace(/^www\./, ''); } catch (e) { return 'Web page'; } }
    if (item.origin === 'created') return item.type === 'scene' ? 'Your scene' : 'Your shader';
    if (item.origin === 'project') return 'Project · ' + (item.tags || []).slice(0, 2).join(', ');
    var name = (item.source || '').split(/[\\/]/).pop();
    return name;
  }

  function renderGrid() {
    var wrap = els.gridWrap;
    if (!wrap) return;
    var scroll = wrap.scrollTop;
    U.clear(wrap);
    var list = filtered();
    var live = App.liveMap();
    var mine = list.filter(function (i) { return i.origin !== 'builtin'; });
    var builtin = list.filter(function (i) { return i.origin === 'builtin'; });
    var searching = !!App.S.lib.search.trim() || ui().favoritesOnly || (ui().filter || 'all') !== 'all';

    if (!list.length && searching) {
      wrap.appendChild(h('div', { class: 'empty' }, h('div', null,
        h('div', { class: 'big-icon', html: I('search', 28) }),
        h('h3', null, 'No matches'),
        h('p', null, 'Try a different search or filter.'))));
      return;
    }

    if (mine.length || !searching) {
      wrap.appendChild(h('div', { class: 'section-label' }, 'My wallpapers' + (mine.length ? ' · ' + mine.length : '')));
      if (mine.length) {
        wrap.appendChild(h('div', { class: 'grid' }, mine.map(function (i) { return card(i, live[i.id]); })));
      } else {
        wrap.appendChild(h('div', { class: 'empty', style: { padding: '28px 20px 36px' } }, h('div', null,
          h('div', { class: 'big-icon', html: I('upload', 28) }),
          h('h3', null, 'Bring your own wallpapers'),
          h('p', null, 'Drop videos, images, web pages or whole folders anywhere in this window, or add them from disk. Folders with project.json files (video and web types) are imported too. You can also make your own in Create.'),
          h('div', { class: 'row' },
            h('button', { class: 'btn primary', onClick: function () { App.call('library:pickFiles').then(importResult); } }, h('span', { html: I('file', 16) }), 'Add files'),
            h('button', { class: 'btn', onClick: function () { App.call('library:pickFolder').then(importResult); } }, h('span', { html: I('folder', 16) }), 'Import folder'),
            h('button', { class: 'btn', onClick: addUrlDialog }, h('span', { html: I('link', 16) }), 'Web page'),
            h('button', { class: 'btn', onClick: function () { App.navigate('create', { newScene: true }); } }, h('span', { html: I('layers', 16) }), 'Create a scene')))));
      }
    }
    if (builtin.length) {
      wrap.appendChild(h('div', { class: 'section-label', style: { marginTop: mine.length || !searching ? '28px' : '4px' } }, 'Included · ' + builtin.length));
      wrap.appendChild(h('div', { class: 'grid' }, builtin.map(function (i) { return card(i, live[i.id]); })));
    }
    wrap.scrollTop = scroll;
  }

  function select(id) {
    App.S.lib.selected = id;
    els.gridWrap.querySelectorAll('.card.selected').forEach(function (c) { c.classList.remove('selected'); });
    var el = els.gridWrap.querySelector('.card[data-id="' + id + '"]');
    if (el) el.classList.add('selected');
    renderDetails();
  }

  // ------------------------------------------------------------------------------ details

  function renderDetails(force) {
    var panel = els.details;
    if (!panel) return;
    var item = App.item(App.S.lib.selected);
    var slotErrors = (App.S.status.slots || []).filter(function (s) { return item && s.itemId === item.id && s.state === 'error'; });
    var sig = item ? [item.id, item.title, item.favorite, item.thumbUrl, item.missing, JSON.stringify(item.propDefs || {}).length, App.target(), slotErrors.map(function (s) { return s.error; }).join('|'), App.S.playlists.length].join('§') : 'none§' + App.S.library.length;
    if (!force && sig === detailsSig) return;
    detailsSig = sig;
    var keepScroll = panel.scrollTop;
    U.clear(panel);

    if (!item) {
      panel.appendChild(h('div', { class: 'empty', style: { height: '100%' } }, h('div', null,
        h('div', { class: 'big-icon', html: I('sparkle', 28) }),
        h('h3', null, 'Pick a wallpaper'),
        h('p', null, 'Select one to preview and customize it. Double-click to put it on your desktop.'),
        h('p', { class: 'hint' }, h('span', { class: 'kbd' }, 'Ctrl'), ' + ', h('span', { class: 'kbd' }, 'F'), ' search  ·  ', h('span', { class: 'kbd' }, 'Enter'), ' apply  ·  ', h('span', { class: 'kbd' }, 'Del'), ' remove'))));
      return;
    }

    var preview = h('div', { class: 'details-preview' });
    if (item.type === 'video' && item.sourceUrl && !item.missing) {
      var v = h('video', { src: item.sourceUrl, poster: item.thumbUrl || '', muted: true, autoplay: true, loop: true, playsinline: true });
      v.muted = true;
      preview.appendChild(v);
    } else if (item.type === 'image' && item.sourceUrl && !item.missing) {
      preview.appendChild(h('img', { src: item.sourceUrl, alt: '' }));
    } else if (item.thumbUrl) {
      preview.appendChild(h('img', { src: item.thumbUrl, alt: '' }));
    } else {
      preview.appendChild(h('div', { class: 'thumb', style: { position: 'absolute', inset: '0' } }, h('div', { class: 'placeholder', html: I(window.TYPE_ICON[item.type], 40) })));
    }

    var title = h('input', { class: 'title-input', value: item.title, spellcheck: false, title: 'Rename' });
    var commit = function () {
      var t = title.value.trim();
      if (t && t !== item.title) App.call('library:update', item.id, { title: t });
      else title.value = item.title;
    };
    title.addEventListener('keydown', function (e) { if (e.key === 'Enter') title.blur(); if (e.key === 'Escape') { title.value = item.title; title.blur(); } });
    title.addEventListener('blur', commit);

    var res = resolutionInfo(item);
    var meta = h('div', { class: 'meta-row' },
      h('span', { class: 'pill', html: I(window.TYPE_ICON[item.type], 12) + '<span>' + window.TYPE_LABEL[item.type] + '</span>' }),
      item.origin === 'builtin' ? h('span', { class: 'pill' }, 'Built-in') : null,
      item.origin === 'project' ? h('span', { class: 'pill' }, 'project.json') : null,
      res ? h('span', { class: 'pill', title: res.why }, res.names.join(' · ')) : null,
      (item.tags || []).filter(function (t) { return t !== 'Shader' && t !== 'Scene'; }).slice(0, 3).map(function (t) { return h('span', { class: 'pill' }, t); }));

    var target = App.target();
    var applyBtn = h('button', { class: 'btn primary', disabled: !!item.missing, onClick: function () { App.apply({ kind: 'item', id: item.id }); } },
      h('span', { html: I('play', 14) }), 'Apply to ' + App.targetName(target));
    var favBtn = h('button', {
      class: 'btn icon' + (item.favorite ? ' on' : ''),
      title: item.favorite ? 'Remove from favorites' : 'Add to favorites',
      html: I('star', 16),
      onClick: function () { App.call('library:update', item.id, { favorite: !item.favorite }); },
    });
    var plBtn = h('button', { class: 'btn icon', title: 'Add to playlist', html: I('playlist', 16), onClick: function (e) { playlistMenu(e.currentTarget, item); } });
    var moreBtn = h('button', { class: 'btn icon', title: 'More', html: I('more', 16), onClick: function (e) { moreMenu(e.currentTarget, item); } });

    var body = h('div', { class: 'details-body' },
      title,
      meta,
      item.description ? h('p', { class: 'desc' }, item.description) : null,
      item.origin !== 'builtin' && item.source ? h('span', { class: 'path-link', title: item.source, onClick: function () { App.call('library:showInFolder', item.id); } }, '‎' + item.source + '‎') : null,
      item.missing ? h('div', { class: 'notice' }, h('span', { html: I('alert', 16) }), h('div', null, 'The file for this wallpaper can no longer be found. It may have been moved or deleted.')) : null,
      slotErrors.length ? h('div', { class: 'notice' }, h('span', { html: I('alert', 16) }), h('div', null, slotErrors[0].error)) : null,
      h('div', { class: 'actions' }, applyBtn, favBtn, plBtn, moreBtn),
      item.type === 'shader' ? h('button', { class: 'btn ghost sm', style: { marginBottom: '4px' }, onClick: function () { App.navigate('create', { itemId: item.id }); } },
        h('span', { html: I('edit', 14) }), item.origin === 'created' ? 'Edit shader code' : 'Edit a copy in the shader editor') : null,
      item.type === 'scene' ? h('button', { class: 'btn ghost sm', style: { marginBottom: '4px' }, onClick: function () { App.navigate('create', { itemId: item.id }); } },
        h('span', { html: I('edit', 14) }), item.origin === 'builtin' ? 'Edit a copy in the scene editor' : 'Edit in the scene editor') : null,
      item.type === 'image' && !item.missing ? h('button', { class: 'btn ghost sm', style: { marginBottom: '4px' }, onClick: function () { App.navigate('create', { sceneFromImage: item.id }); } },
        h('span', { html: I('layers', 14) }), 'Make a scene from this image') : null,
      window.PropsForm(item, { onReset: function () { setTimeout(function () { renderDetails(true); }, 120); } }));

    panel.append(preview, body);
    panel.scrollTop = keepScroll;
  }

  // ------------------------------------------------------------------------------ view api

  window.LibraryView = {
    mount: function (content, topbar) {
      renderToolbar(topbar);
      els.targetBar = h('div', { class: 'target-bar' });
      els.gridWrap = h('div', { class: 'grid-wrap' });
      els.details = h('aside', { class: 'details' });
      content.appendChild(h('div', { class: 'lib' }, h('div', { class: 'lib-main' }, els.targetBar, els.gridWrap), els.details));
      detailsSig = '';
      renderTargetBar();
      renderGrid();
      renderDetails(true);
      var sel = App.S.lib.selected && els.gridWrap.querySelector('.card[data-id="' + App.S.lib.selected + '"]');
      if (sel) sel.scrollIntoView({ block: 'center' });
    },
    unmount: function () {
      els = {};
    },
    onLibrary: function () {
      renderGrid();
      renderDetails();
      renderTargetBar();
    },
    onStatus: function () {
      renderTargetBar();
      var sig = JSON.stringify(App.liveMap());
      if (sig !== els.liveSig) { els.liveSig = sig; renderGrid(); }
      renderDetails();
    },
    onPlaylists: function () { renderDetails(); },
    onKey: function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); if (els.search) els.search.focus(); return; }
      var tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      var id = App.S.lib.selected;
      if (!id) return;
      if (e.key === 'Delete') removeItems([id]);
      if (e.key === 'Enter') App.apply({ kind: 'item', id: id });
    },
    importResult: importResult,
    addUrlDialog: addUrlDialog,
  };
})();
