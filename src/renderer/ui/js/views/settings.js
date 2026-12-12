/* Settings view. */
(function () {
  'use strict';
  var U = window.U;
  var h = U.h;
  var App = window.App;
  var I = window.I;

  var els = {};

  function set(patch) {
    return App.call('settings:set', patch);
  }

  function row(title, desc, control) {
    return h('div', { class: 'set-row' }, h('div', { class: 'set-text' }, h('div', { class: 'set-title' }, title), desc ? h('div', { class: 'set-desc' }, desc) : null), control);
  }

  function section(icon, title, rows) {
    return h('div', { class: 'set-section' }, h('h2', null, h('span', { html: I(icon, 17) }), title), rows);
  }

  var ACTIONS_FOCUS = [
    { value: 'run', label: 'Keep running' },
    { value: 'mute', label: 'Mute' },
    { value: 'pause', label: 'Pause' },
  ];
  var ACTIONS_FULL = ACTIONS_FOCUS.concat([{ value: 'stop', label: 'Stop (free memory)' }]);
  var ACTIONS_BATTERY = [
    { value: 'run', label: 'Keep running' },
    { value: 'pause', label: 'Pause' },
    { value: 'stop', label: 'Stop (free memory)' },
  ];

  function rangeControl(value, min, max, step, onChange, fmt) {
    var out = h('span', { class: 'prop-value' }, fmt ? fmt(value) : String(value));
    var input = h('input', { type: 'range', min: min, max: max, step: step, value: value });
    U.rangeFill(input);
    var send = U.debounce(onChange, 120);
    input.addEventListener('input', function () {
      U.rangeFill(input);
      out.textContent = fmt ? fmt(+input.value) : input.value;
      send(+input.value);
    });
    return h('div', { class: 'range-wrap' }, input, out);
  }

  function showTree() {
    App.call('desktop:diagnose').then(function (res) {
      if (!res) return;
      U.modal({ title: 'Desktop window tree', wide: true, body: h('pre', { class: 'diag-pre' }, res.text), buttons: [{ label: 'Close', primary: true }] });
    });
  }

  function runProbe(btn) {
    btn.disabled = true;
    var old = btn.textContent;
    btn.textContent = 'Testing…';
    U.toast('Testing desktop embedding', 'Keep part of your desktop visible for a few seconds. A magenta test pattern will flash behind your icons.', 'info');
    App.call('desktop:probe').then(function (res) {
      btn.disabled = false;
      btn.textContent = old;
      if (!res) return;
      var methods = App.S.info.methods || {};
      var table = h('table', { class: 'probe-table' },
        h('tr', null, h('th', null, 'Method'), h('th', null, 'Attached'), h('th', null, 'Visible'), h('th', null, 'Coverage')),
        res.results.map(function (r) {
          return h('tr', null,
            h('td', null, (methods[r.method] || {}).label || r.method),
            h('td', null, r.attached ? 'Yes' : 'No'),
            h('td', { style: { color: r.visible ? 'var(--ok)' : 'var(--text-3)' } }, r.visible ? 'Yes' : 'No'),
            h('td', null, ((r.fraction || 0) * 100).toFixed(1) + '%'));
        }));
      U.modal({
        title: res.chosen ? 'Embedding works' : 'Could not verify embedding',
        wide: true,
        body: h('div', null,
          h('p', null, 'Shell layout: ' + res.layout + '. ' + (res.chosen
            ? 'Using "' + ((methods[res.chosen] || {}).label || res.chosen) + '" when the method is set to Automatic.'
            : 'No method produced visible pixels. Make sure some of the desktop is not covered by windows and try again.')),
          table),
        buttons: [{ label: 'Close', primary: true }],
      });
    });
  }

  function render() {
    var pane = els.pane;
    if (!pane) return;
    var s = App.S.settings;
    var scroll = pane.scrollTop;
    U.clear(pane);
    var info = App.S.info || {};
    var desk = App.S.status.desktop || {};
    var methods = info.methods || {};
    var wrap = h('div', { class: 'settings' });

    wrap.appendChild(section('power', 'General', [
      row('Start with Windows', 'Launch quietly in the tray when you sign in.', U.toggle(s.general.startWithWindows, function (v) { set({ general: { startWithWindows: v } }); })),
      row('Start hidden', 'When launched at sign-in, don\'t open this window.', U.toggle(s.general.startHidden, function (v) { set({ general: { startHidden: v } }); })),
      row('Keep running when closed', 'Closing this window keeps wallpapers running from the tray. Turn off to quit instead.', U.toggle(s.general.closeToTray, function (v) { set({ general: { closeToTray: v } }); })),
      row('Match the Windows background', 'Sets your Windows background to a still of each monitor\'s wallpaper, so your old background doesn\'t flash while this app starts. Turning this off puts your original background back.', U.toggle(s.general.matchWindowsBackground, function (v) { set({ general: { matchWindowsBackground: v } }); })),
    ]));

    wrap.appendChild(section('bolt', 'Performance', [
      row('When another app is focused', null, U.select(ACTIONS_FOCUS, s.performance.otherFocused, function (v) { set({ performance: { otherFocused: v } }); })),
      row('When another app is maximized', null, U.select(ACTIONS_FULL, s.performance.otherMaximized, function (v) { set({ performance: { otherMaximized: v } }); })),
      row('When an app is fullscreen', 'Games, videos and presentations.', U.select(ACTIONS_FULL, s.performance.otherFullscreen, function (v) { set({ performance: { otherFullscreen: v } }); })),
      row('On battery power', null, U.select(ACTIONS_BATTERY, s.performance.onBattery, function (v) { set({ performance: { onBattery: v } }); })),
      row('Apply rules', 'Per display only affects the display the app is on. A spanned wallpaper keeps running while any of its displays is visible.', U.select([
        { value: 'monitor', label: 'Per display' },
        { value: 'all', label: 'To all displays' },
      ], s.performance.scope, function (v) { set({ performance: { scope: v } }); })),
      row('Frame rate limit', 'For shader and web wallpapers. Lower values save power.', U.select([
        { value: 0, label: 'Unlimited' },
        { value: 144, label: '144 fps' },
        { value: 120, label: '120 fps' },
        { value: 60, label: '60 fps' },
        { value: 30, label: '30 fps' },
        { value: 24, label: '24 fps' },
        { value: 15, label: '15 fps' },
      ], s.performance.fps, function (v) { set({ performance: { fps: Number(v) } }); })),
      row('Pause when locked', 'Pause wallpapers while the lock screen is showing.', U.toggle(s.performance.pauseOnLock, function (v) { set({ performance: { pauseOnLock: v } }); })),
    ]));

    wrap.appendChild(section('volume', 'Audio', [
      row('Wallpaper volume', 'Master volume for video wallpapers.', rangeControl(s.audio.volume, 0, 100, 1, function (v) { set({ audio: { volume: v } }); })),
      row('Mute all wallpapers', null, U.toggle(s.audio.muted, function (v) { set({ audio: { muted: v } }); })),
      row('Audio visualization', 'Let audio-reactive wallpapers see what is playing on your PC (system audio loopback, processed locally).', U.toggle(s.audio.visualizer, function (v) { set({ audio: { visualizer: v } }); })),
    ]));

    wrap.appendChild(section('mouse', 'Interaction', [
      row('Mouse movement', 'Forward the cursor to interactive wallpapers while it is over the desktop.', U.toggle(s.input.mouse, function (v) { set({ input: { mouse: v } }); })),
      row('Mouse clicks', 'Also forward left clicks on the desktop.', U.toggle(s.input.clicks, function (v) { set({ input: { clicks: v } }); })),
    ]));

    var methodOptions = [{ value: 'auto', label: 'Automatic' + (s.desktop.verifiedMethod ? ' (' + ((methods[s.desktop.verifiedMethod] || {}).label || s.desktop.verifiedMethod) + ')' : '') }]
      .concat(Object.keys(methods).map(function (k) { return { value: k, label: methods[k].label }; }));
    var probeBtn = h('button', { class: 'btn', onClick: function () { runProbe(probeBtn); } }, 'Run test');
    wrap.appendChild(section('wrench', 'Desktop integration', [
      row('Embedding method', 'How wallpapers are placed behind the desktop icons. Automatic works for nearly everyone.', U.select(methodOptions, s.desktop.method, function (v) { set({ desktop: { method: v } }); })),
      row('Steady refresh rate', 'On FreeSync and G-Sync monitors, stops wallpapers from pulling the desktop down to their own frame rate, so the pointer and windows stay at your monitor\'s full refresh rate. Games still use variable refresh. Takes effect after the app restarts.', U.toggle(s.desktop.steadyRefresh !== false, function (v) {
        set({ desktop: { steadyRefresh: v } });
        U.toast('Restart the app to apply this', 'Quit from the tray icon, then open the app again.', 'info');
      })),
      row('Visibility test', 'Shell layout: ' + (desk.layout || 'unknown') + ' · active method: ' + ((methods[desk.method] || {}).label || desk.method || '—'), probeBtn),
      row('Re-attach wallpapers', 'Use this if wallpapers disappear (for example after Explorer restarts).', h('button', { class: 'btn', onClick: function () {
        App.call('desktop:reattach').then(function (ok) { if (ok) U.toast('Wallpapers re-attached', null, 'ok'); });
      } }, 'Re-attach')),
      row('Desktop window tree', 'Technical details for troubleshooting.', h('button', { class: 'btn', onClick: showTree }, 'Show')),
    ]));

    wrap.appendChild(section('library', 'Library', [
      row('Data folder', info.dataPath || '', h('button', { class: 'btn', onClick: function () { App.call('app:openDataFolder'); } }, h('span', { html: I('folder', 15) }), 'Open')),
      row('Thumbnails', 'Re-render every thumbnail.', h('button', { class: 'btn', onClick: function () {
        App.call('library:regenerateThumb', 'all').then(function () { U.toast('Regenerating thumbnails', 'This runs in the background.', 'info'); });
      } }, 'Regenerate')),
      row('Built-in wallpapers', 'Bring back any included wallpapers you removed.', h('button', { class: 'btn', onClick: function () {
        App.call('library:restoreBuiltins').then(function () { U.toast('Built-in wallpapers restored', null, 'ok'); });
      } }, 'Restore')),
    ]));

    wrap.appendChild(section('info', 'About', [
      row("LinkedList's Wallpaper Tool " + (info.version || ''), 'Electron ' + (info.electron || '') + ' · Chromium ' + (info.chrome || '') + ' · Windows ' + (info.os || ''), h('button', { class: 'btn danger', onClick: function () { App.call('app:quit'); } }, 'Quit app')),
    ]));

    pane.appendChild(wrap);
    pane.scrollTop = scroll;
  }

  window.SettingsView = {
    mount: function (content, topbar) {
      U.add(topbar, h('h1', null, 'Settings'), h('div', { class: 'spacer' }));
      els.pane = h('div', { class: 'scroll' });
      content.appendChild(els.pane);
      render();
    },
    unmount: function () { els = {}; },
    onSettings: function () {
      // Avoid re-rendering while a control is being used (would steal focus / interrupt drags).
      var a = document.activeElement;
      if (a && els.pane && els.pane.contains(a) && a.type === 'range') return;
      render();
    },
    onStatus: function () {},
  };
})();
