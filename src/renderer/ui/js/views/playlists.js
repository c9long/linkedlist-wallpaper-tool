/* Playlists view: rotations of wallpapers on a timer. */
(function () {
  'use strict';
  var U = window.U;
  var h = U.h;
  var App = window.App;
  var I = window.I;

  var els = {};
  var dragFrom = -1;

  var INTERVALS = [
    { value: 0, label: 'Manually (tray → Next)' },
    { value: 1, label: 'Every minute' },
    { value: 5, label: 'Every 5 minutes' },
    { value: 10, label: 'Every 10 minutes' },
    { value: 15, label: 'Every 15 minutes' },
    { value: 30, label: 'Every 30 minutes' },
    { value: 60, label: 'Every hour' },
    { value: 120, label: 'Every 2 hours' },
    { value: 360, label: 'Every 6 hours' },
    { value: 720, label: 'Every 12 hours' },
    { value: 1440, label: 'Every day' },
  ];

  function intervalLabel(min) {
    var f = INTERVALS.find(function (x) { return x.value === min; });
    if (f) return f.label.replace(' (tray → Next)', '');
    return 'Every ' + min + ' min';
  }

  function current() {
    var pl = App.playlist(App.S.pl.selected);
    if (!pl && App.S.playlists.length) {
      pl = App.S.playlists[0];
      App.S.pl.selected = pl.id;
    }
    return pl;
  }

  function create() {
    App.call('playlists:create', { name: 'Playlist ' + (App.S.playlists.length + 1) }).then(function (pl) {
      if (pl) { App.S.pl.selected = pl.id; }
    });
  }

  function update(pl, patch) {
    return App.call('playlists:update', pl.id, patch);
  }

  /** Modal: pick library items to add. */
  function picker(pl) {
    var chosen = new Set();
    var q = '';
    var grid = h('div', { class: 'picker-grid' });
    var count = h('span', { class: 'hint' }, 'None selected');
    var render = function () {
      U.clear(grid);
      App.S.library.filter(function (i) {
        return !i.missing && (!q || i.title.toLowerCase().indexOf(q) >= 0);
      }).forEach(function (i) {
        var inPl = pl.items.indexOf(i.id) >= 0;
        var el = h('div', { class: 'pick' + (chosen.has(i.id) ? ' on' : ''), title: inPl ? 'Already in this playlist' : i.title, style: inPl ? { opacity: '0.45' } : null, onClick: function () {
          if (inPl) return;
          if (chosen.has(i.id)) chosen.delete(i.id); else chosen.add(i.id);
          el.classList.toggle('on');
          count.textContent = chosen.size ? U.plural(chosen.size, 'wallpaper') + ' selected' : 'None selected';
        } },
        h('div', { class: 'thumb' }, i.thumbUrl ? h('img', { src: i.thumbUrl, loading: 'lazy' }) : h('div', { class: 'placeholder', html: I(window.TYPE_ICON[i.type], 24) })),
        h('span', { class: 'check', html: I('check', 13) }),
        h('div', { class: 'card-meta' }, h('div', { class: 'card-title' }, i.title)));
        grid.appendChild(el);
      });
    };
    var search = h('input', { class: 'input', placeholder: 'Search', style: { flex: '1' } });
    search.addEventListener('input', function () { q = search.value.trim().toLowerCase(); render(); });
    render();
    U.modal({
      title: 'Add wallpapers to "' + pl.name + '"',
      wide: true,
      enterSubmits: false,
      body: h('div', null, h('div', { style: { display: 'flex', gap: '12px', alignItems: 'center', marginBottom: '12px' } }, search, count), grid),
      buttons: [
        { label: 'Cancel', ghost: true },
        { label: 'Add selected', primary: true, onClick: function () {
          if (!chosen.size) return;
          return App.call('playlists:addItems', pl.id, Array.from(chosen));
        } },
      ],
    });
  }

  function applyMenu(anchor, pl) {
    var items = [{ header: 'Play this playlist on' }];
    if (App.isSpan()) {
      items.push({ label: 'All displays (spanned)', icon: 'span', onClick: function () { App.apply({ kind: 'playlist', id: pl.id }, 'span'); } });
    } else {
      var ds = App.displays();
      if (ds.length > 1) items.push({ label: 'All displays', icon: 'display', onClick: function () { App.apply({ kind: 'playlist', id: pl.id }, 'all'); } });
      ds.forEach(function (d) {
        items.push({ label: d.name + (d.primary ? ' (main)' : ''), icon: 'display', onClick: function () { App.apply({ kind: 'playlist', id: pl.id }, d.key); } });
      });
    }
    U.menu(anchor, items);
  }

  function renderList() {
    var pane = els.list;
    if (!pane) return;
    U.clear(pane);
    var sel = current();
    pane.appendChild(h('button', { class: 'btn', style: { width: '100%', justifyContent: 'center', marginBottom: '12px' }, onClick: create },
      h('span', { html: I('plus', 16) }), 'New playlist'));
    if (!App.S.playlists.length) {
      pane.appendChild(h('p', { class: 'hint', style: { padding: '8px' } }, 'Playlists rotate through a set of wallpapers on a timer. Each display can run its own playlist.'));
    }
    var active = {};
    (App.S.status.slots || []).forEach(function (s) { if (s.assignment && s.assignment.kind === 'playlist') active[s.assignment.id] = true; });
    App.S.playlists.forEach(function (pl) {
      var first = App.item(pl.items[0]);
      pane.appendChild(h('div', { class: 'list-item' + (sel && sel.id === pl.id ? ' active' : ''), onClick: function () { App.S.pl.selected = pl.id; renderList(); renderEditor(); } },
        h('div', { class: 'stack-thumb', style: first && first.thumbUrl ? { backgroundImage: 'url("' + first.thumbUrl + '")' } : null }),
        h('div', { class: 'li-text' },
          h('div', { class: 'li-name' }, pl.name),
          h('div', { class: 'li-sub' }, U.plural(pl.items.length, 'wallpaper') + ' · ' + (pl.order === 'shuffle' ? 'Shuffle' : 'In order') + (active[pl.id] ? ' · Playing' : '')))));
    });
  }

  function renderEditor() {
    var pane = els.editor;
    if (!pane) return;
    var scroll = pane.scrollTop;
    U.clear(pane);
    var pl = current();
    if (!pl) {
      pane.appendChild(h('div', { class: 'empty', style: { height: '100%' } }, h('div', null,
        h('div', { class: 'big-icon', html: I('playlist', 28) }),
        h('h3', null, 'No playlists yet'),
        h('p', null, 'Create a playlist to cycle through wallpapers automatically, in order or shuffled.'),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onClick: create }, h('span', { html: I('plus', 16) }), 'New playlist')))));
      return;
    }

    var name = h('input', { class: 'input title-input name-input', value: pl.name, spellcheck: false });
    name.addEventListener('change', function () { update(pl, { name: name.value.trim() || pl.name }); });
    name.addEventListener('keydown', function (e) { if (e.key === 'Enter') name.blur(); });

    var playingOn = (App.S.status.slots || []).filter(function (s) { return s.assignment && s.assignment.kind === 'playlist' && s.assignment.id === pl.id; });
    var nowIds = playingOn.map(function (s) { return s.itemId; });
    var dnames = {};
    App.displays().forEach(function (d) { dnames[d.key] = d.name; });

    pane.appendChild(h('div', { class: 'pane-head' },
      name,
      h('button', { class: 'btn primary', disabled: !pl.items.length, onClick: function (e) { applyMenu(e.currentTarget, pl); } }, h('span', { html: I('play', 14) }), 'Play on…'),
      playingOn.length ? h('button', { class: 'btn', title: 'Skip to the next wallpaper', onClick: function () {
        playingOn.forEach(function (s) { App.call('playlists:next', s.key); });
      } }, h('span', { html: I('next', 14) }), 'Next') : null,
      h('button', { class: 'btn icon danger', title: 'Delete playlist', html: I('trash', 16), onClick: function () {
        U.confirm('Delete playlist?', '"' + pl.name + '" will be deleted. The wallpapers stay in your library.', 'Delete', true).then(function (ok) {
          if (ok) App.call('playlists:remove', pl.id).then(function () { App.S.pl.selected = null; });
        });
      } })));

    pane.appendChild(h('div', { class: 'toolbar-row' },
      h('span', { html: I('refresh', 16), style: { color: 'var(--text-3)' } }),
      h('span', { class: 'lbl' }, 'Change'),
      U.select(INTERVALS, pl.interval, function (v) { update(pl, { interval: Number(v) }); }, { style: { width: '220px' } }),
      h('div', { class: 'sep' }),
      U.segmented([
        { value: 'sequence', label: 'In order', icon: 'order' },
        { value: 'shuffle', label: 'Shuffle', icon: 'shuffle' },
      ], pl.order, function (v) { update(pl, { order: v }); }),
      h('div', { style: { flex: '1' } }),
      playingOn.length ? h('span', { class: 'lbl' }, 'Playing on ' + playingOn.map(function (s) { return s.key === 'span' ? 'all displays' : dnames[s.key] || 'a display'; }).join(', ')) : h('span', { class: 'lbl' }, 'Not playing')));

    var grid = h('div', { class: 'pl-grid' });
    pl.items.forEach(function (id, idx) {
      var it = App.item(id);
      if (!it) return;
      var el = h('div', { class: 'pl-card' + (nowIds.indexOf(id) >= 0 ? ' current' : ''), draggable: 'true', title: it.title },
        h('div', { class: 'thumb' }, it.thumbUrl ? h('img', { src: it.thumbUrl, loading: 'lazy', draggable: 'false' }) : h('div', { class: 'placeholder', html: I(window.TYPE_ICON[it.type], 24) })),
        h('span', { class: 'num' }, String(idx + 1)),
        h('button', { class: 'btn sm icon remove', title: 'Remove from playlist', html: I('x', 14), onClick: function (e) {
          e.stopPropagation();
          update(pl, { items: pl.items.filter(function (x) { return x !== id; }) });
        } }),
        h('div', { class: 'card-meta' }, h('div', { class: 'card-title' }, it.title), h('div', { class: 'card-sub' }, nowIds.indexOf(id) >= 0 ? 'Now showing' : window.TYPE_LABEL[it.type])));
      el.addEventListener('dragstart', function (e) { dragFrom = idx; el.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-fwe-pl', String(idx)); });
      el.addEventListener('dragend', function () { el.classList.remove('dragging'); grid.querySelectorAll('.drop-before').forEach(function (x) { x.classList.remove('drop-before'); }); });
      el.addEventListener('dragover', function (e) {
        if (dragFrom < 0) return;
        e.preventDefault();
        e.stopPropagation();
        grid.querySelectorAll('.drop-before').forEach(function (x) { x.classList.remove('drop-before'); });
        el.classList.add('drop-before');
      });
      el.addEventListener('drop', function (e) {
        if (dragFrom < 0) return;
        e.preventDefault();
        e.stopPropagation();
        var items = pl.items.slice();
        var moved = items.splice(dragFrom, 1)[0];
        var to = idx > dragFrom ? idx - 1 : idx;
        items.splice(to, 0, moved);
        dragFrom = -1;
        update(pl, { items: items });
      });
      grid.appendChild(el);
    });
    var addCard = h('div', { class: 'pl-card', style: { display: 'grid', placeItems: 'center', minHeight: '150px', borderStyle: 'dashed', cursor: 'pointer' }, onClick: function () { picker(pl); } },
      h('div', { style: { textAlign: 'center', color: 'var(--text-3)' } }, h('div', { html: I('plus', 26), style: { display: 'grid', placeItems: 'center', marginBottom: '6px' } }), 'Add wallpapers'));
    grid.appendChild(addCard);
    pane.appendChild(grid);
    if (pl.items.length > 1) pane.appendChild(h('p', { class: 'hint', style: { marginTop: '14px' } }, 'Drag cards to reorder.'));
    pane.scrollTop = scroll;
  }

  window.PlaylistsView = {
    mount: function (content, topbar) {
      U.add(topbar, h('h1', null, 'Playlists'), h('div', { class: 'spacer' }));
      els.list = h('div', { class: 'list-pane' });
      els.editor = h('div', { class: 'pane' });
      content.appendChild(h('div', { class: 'split' }, els.list, els.editor));
      renderList();
      renderEditor();
    },
    unmount: function () { els = {}; },
    onPlaylists: function () { renderList(); renderEditor(); },
    onLibrary: function () { renderList(); renderEditor(); },
    onStatus: function () { renderList(); renderEditor(); },
  };
})();
