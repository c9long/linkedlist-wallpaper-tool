/* Global UI state + helpers. Exposes window.App */
(function () {
  'use strict';

  var listeners = {};

  var App = {
    S: {
      ready: false,
      library: [],
      playlists: [],
      settings: null,
      status: { slots: [], displays: [], layout: 'per-monitor' },
      typeSchemas: {},
      webExtra: {},
      info: {},
      view: 'library',
      lib: { search: '', selected: null, target: null },
      pl: { selected: null },
      disp: { selected: null },
    },

    on: function (evt, fn) {
      (listeners[evt] = listeners[evt] || []).push(fn);
    },

    emit: function (evt, data) {
      (listeners[evt] || []).forEach(function (fn) {
        try { fn(data); } catch (e) { console.error(e); }
      });
    },

    /** IPC call; errors become toasts and resolve to undefined. */
    call: function (channel) {
      var args = Array.prototype.slice.call(arguments, 1);
      return window.fwe.invoke.apply(null, [channel].concat(args)).catch(function (err) {
        var msg = String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        window.U.toast('Something went wrong', msg, 'error');
        return undefined;
      });
    },

    item: function (id) {
      for (var i = 0; i < App.S.library.length; i++) if (App.S.library[i].id === id) return App.S.library[i];
      return null;
    },

    playlist: function (id) {
      for (var i = 0; i < App.S.playlists.length; i++) if (App.S.playlists[i].id === id) return App.S.playlists[i];
      return null;
    },

    schemaFor: function (item) {
      if (!item) return {};
      if (item.type === 'scene') return Object.assign({}, App.S.typeSchemas.scene || {}, item.propDefs || {});
      var s = App.S.typeSchemas[item.type];
      if (s) return s;
      if (item.type === 'web' || item.type === 'url') return Object.assign({}, item.propDefs || {}, App.S.webExtra);
      return {};
    },

    valuesFor: function (item) {
      var schema = App.schemaFor(item);
      var out = {};
      for (var k in schema) {
        if (schema[k].type === 'text') continue;
        out[k] = item.values && k in item.values ? item.values[k] : schema[k].value;
      }
      return out;
    },

    /** Displays in Windows' order: the main display is 1, then the others as Windows numbers them. */
    displays: function () {
      var list = (App.S.status.displays || []).slice();
      list.sort(function (a, b) { return (a.num || 99) - (b.num || 99) || a.rect.x - b.rect.x || a.rect.y - b.rect.y; });
      return list.map(function (d, i) {
        return Object.assign({}, d, { num: i + 1, name: 'Display ' + (i + 1) });
      });
    },

    isSpan: function () {
      return App.S.settings && App.S.settings.layout === 'span' && (App.S.status.displays || []).length > 1;
    },

    targetName: function (key) {
      if (key === 'all' || key === '*') return 'all displays';
      if (key === 'span') return 'spanned displays';
      var d = App.displays().find(function (x) { return x.key === key; });
      return d ? d.name : 'display';
    },

    slot: function (key) {
      return (App.S.status.slots || []).find(function (s) { return s.key === key; }) || null;
    },

    /** itemId → [display numbers currently showing it] */
    liveMap: function () {
      var map = {};
      var nums = {};
      App.displays().forEach(function (d) { nums[d.key] = d.num; });
      (App.S.status.slots || []).forEach(function (s) {
        if (!s.itemId || s.state === 'empty' || s.state === 'error') return;
        (map[s.itemId] = map[s.itemId] || []).push(s.key === 'span' ? 'all' : nums[s.key]);
      });
      return map;
    },

    /** Effective apply target for the library. */
    target: function () {
      if (App.isSpan()) return 'span';
      var ds = App.displays();
      var t = App.S.lib.target;
      if (t === 'all') return 'all';
      if (t && ds.some(function (d) { return d.key === t; })) return t;
      return ds.length > 1 ? 'all' : (ds[0] ? ds[0].key : 'all');
    },

    apply: function (assignment, target) {
      var t = target || App.target();
      return App.call('apply', { target: t, assignment: assignment }).then(function (ok) {
        if (!ok) return;
        var what = assignment.kind === 'playlist'
          ? 'Playlist "' + ((App.playlist(assignment.id) || {}).name || '') + '"'
          : '"' + ((App.item(assignment.id) || {}).title || 'Wallpaper') + '"';
        window.U.toast(assignment.kind === 'none' ? 'Wallpaper cleared' : 'Applied', assignment.kind === 'none' ? null : what + ' on ' + App.targetName(t), 'ok');
      });
    },

    navigate: function (view, opts) {
      App.S.view = view;
      App.emit('navigate', opts || {});
    },
  };

  window.App = App;
})();
