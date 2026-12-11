/* Displays view: monitor arrangement, per-display wallpaper/playlist, layout mode. */
(function () {
  'use strict';
  var U = window.U;
  var h = U.h;
  var App = window.App;
  var I = window.I;

  var els = {};

  var STATE_TEXT = { running: 'Running', paused: 'Paused', loading: 'Loading…', error: 'Error', stopped: 'Stopped', empty: 'Windows wallpaper' };

  function slotInfo(key) {
    var slot = App.slot(key);
    var a = slot && slot.assignment;
    var item = slot && slot.itemId ? App.item(slot.itemId) : null;
    var pl = a && a.kind === 'playlist' ? App.playlist(a.id) : null;
    return { slot: slot, assignment: a, item: item, playlist: pl };
  }

  function chooseMenu(anchor, key) {
    var list = [
      { header: 'Show on ' + App.targetName(key) },
      { label: 'Pick from library…', icon: 'library', onClick: function () { App.S.lib.target = key === 'span' ? null : key; App.navigate('library'); } },
    ];
    if (App.S.playlists.length) {
      list.push('sep', { header: 'Playlists' });
      App.S.playlists.forEach(function (pl) {
        list.push({ label: pl.name, icon: 'playlist', disabled: !pl.items.length, onClick: function () { App.apply({ kind: 'playlist', id: pl.id }, key); } });
      });
    }
    U.menu(anchor, list);
  }

  function arrangement(ds, span) {
    var box = h('div', { class: 'arrangement' });
    if (!ds.length) return box;
    var minX = Math.min.apply(null, ds.map(function (d) { return d.rect.x; }));
    var minY = Math.min.apply(null, ds.map(function (d) { return d.rect.y; }));
    var maxX = Math.max.apply(null, ds.map(function (d) { return d.rect.x + d.rect.width; }));
    var maxY = Math.max.apply(null, ds.map(function (d) { return d.rect.y + d.rect.height; }));
    requestAnimationFrame(function () {
      var W = box.clientWidth - 48;
      var H = box.clientHeight - 48;
      var s = Math.min(W / (maxX - minX), H / (maxY - minY));
      var offX = 24 + (W - (maxX - minX) * s) / 2;
      var offY = 24 + (H - (maxY - minY) * s) / 2;
      ds.forEach(function (d) {
        var info = slotInfo(span ? 'span' : d.key);
        var thumb = info.item && info.item.thumbUrl;
        var mon = h('div', {
          class: 'monitor' + (App.S.disp.selected === d.key && !span ? ' active' : '') + (span ? ' span-hint' : ''),
          title: (d.label || d.name) + ' · ' + d.rect.width + '×' + d.rect.height,
          style: {
            left: offX + (d.rect.x - minX) * s + 3 + 'px',
            top: offY + (d.rect.y - minY) * s + 3 + 'px',
            width: d.rect.width * s - 6 + 'px',
            height: d.rect.height * s - 6 + 'px',
            backgroundImage: thumb ? 'url("' + thumb + '")' : null,
            backgroundSize: span ? 'auto' : 'cover',
          },
          onClick: function () { App.S.disp.selected = d.key; render(); },
        }, h('div', { class: 'mon-label' }, h('span', { class: 'mon-num' }, String(d.num)), h('span', { class: 'mon-res' }, d.rect.width + '×' + d.rect.height + (d.primary ? ' · main' : ''))));
        box.appendChild(mon);
      });
    });
    return box;
  }

  function displayCard(key, title, sub, num) {
    var info = slotInfo(key);
    var slot = info.slot;
    var state = slot ? slot.state : 'empty';
    var what;
    if (info.playlist) what = 'Playlist: ' + info.playlist.name;
    else if (info.item) what = info.item.title;
    else what = 'Nothing assigned';
    var nowTitle = info.playlist && info.item ? 'Now: ' + info.item.title : (info.item ? window.TYPE_LABEL[info.item.type] : 'Your normal Windows wallpaper shows here.');
    var stateText = STATE_TEXT[state] || state;
    if (slot && slot.reason) stateText += ' · ' + slot.reason;
    var card = h('div', { class: 'dcard' + (App.S.disp.selected === key ? ' active' : '') },
      h('div', { class: 'dcard-head' },
        h('span', { class: 'mon-num' }, num != null ? String(num) : h('span', { html: I('span', 16) })),
        h('div', null, h('div', { class: 'dcard-title' }, title), h('div', { class: 'dcard-sub' }, sub))),
      h('div', { class: 'dcard-now' },
        h('div', { class: 'now-thumb', style: info.item && info.item.thumbUrl ? { backgroundImage: 'url("' + info.item.thumbUrl + '")' } : null }),
        h('div', { style: { minWidth: '0' } },
          h('div', { class: 'now-name', style: { fontWeight: '600' } }, what),
          h('div', { class: 'now-sub' }, nowTitle),
          h('div', { class: 'status-line' }, h('span', { class: 'dot st-' + state }), stateText))),
      slot && slot.error ? h('div', { class: 'notice' }, h('span', { html: I('alert', 16) }), h('div', null, slot.error)) : null,
      slot && slot.fallback ? h('div', { class: 'notice info' }, h('span', { html: I('info', 16) }), h('div', null, 'Could not attach behind the desktop icons; showing in fallback mode. See Settings → Desktop integration.')) : null,
      h('div', { class: 'dcard-actions' },
        h('button', { class: 'btn primary sm', onClick: function (e) { chooseMenu(e.currentTarget, key); } }, h('span', { html: I('library', 14) }), 'Choose…'),
        info.playlist ? h('button', { class: 'btn sm', onClick: function () { App.call('playlists:next', key); } }, h('span', { html: I('next', 14) }), 'Next') : null,
        info.item && !info.playlist ? h('button', { class: 'btn sm', onClick: function () { App.S.lib.selected = info.item.id; App.navigate('library'); } }, h('span', { html: I('edit', 14) }), 'Customize') : null,
        info.assignment && info.assignment.kind !== 'none' ? h('button', { class: 'btn sm ghost', onClick: function () { App.apply({ kind: 'none' }, key); } }, h('span', { html: I('x', 14) }), 'Clear') : null));
    card.addEventListener('mousedown', function () {
      if (key !== 'span' && App.S.disp.selected !== key) { App.S.disp.selected = key; setTimeout(render, 0); }
    });
    return card;
  }

  function render() {
    var pane = els.pane;
    if (!pane) return;
    var scroll = pane.scrollTop;
    U.clear(pane);
    var ds = App.displays();
    var span = App.isSpan();
    var multi = ds.length > 1;

    pane.appendChild(arrangement(ds, span));

    if (span) {
      pane.appendChild(h('div', { class: 'section-label' }, 'Spanned wallpaper'));
      pane.appendChild(h('div', { class: 'display-cards' }, displayCard('span', 'All displays', 'One wallpaper stretched across ' + ds.length + ' displays', null)));
    } else {
      pane.appendChild(h('div', { class: 'section-label' }, multi ? 'Displays' : 'Display'));
      pane.appendChild(h('div', { class: 'display-cards' }, ds.map(function (d) {
        return displayCard(d.key, d.name + (d.primary ? ' (main)' : ''), (d.label ? d.label + ' · ' : '') + d.rect.width + '×' + d.rect.height + (d.scaleFactor !== 1 ? ' · ' + Math.round(d.scaleFactor * 100) + '% scale' : ''), d.num);
      })));
    }
    pane.scrollTop = scroll;
  }

  window.DisplaysView = {
    mount: function (content, topbar) {
      var multi = App.displays().length > 1;
      U.add(topbar, 
        h('h1', null, 'Displays'),
        multi ? U.segmented([
          { value: 'per-monitor', label: 'Per display', icon: 'display' },
          { value: 'span', label: 'Span across displays', icon: 'span' },
        ], App.S.settings.layout, function (v) {
          App.call('settings:set', { layout: v }).then(function () { App.navigate('displays'); });
        }) : null,
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', title: 'Recreate all wallpaper windows', onClick: function () {
          App.call('desktop:reattach').then(function (ok) { if (ok) U.toast('Wallpapers re-attached', null, 'ok'); });
        } }, h('span', { html: I('refresh', 15) }), 'Re-attach'));
      els.pane = h('div', { class: 'displays-pane' });
      content.appendChild(els.pane);
      render();
    },
    unmount: function () { els = {}; },
    onStatus: render,
    onLibrary: render,
    onPlaylists: render,
  };
})();
