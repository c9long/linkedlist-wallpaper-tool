/* Create view: switches between the scene editor and the shader editor. */
(function () {
  'use strict';
  var U = window.U;
  var App = window.App;

  var current = null;
  var mode = null;
  var last = { content: null, topbar: null };

  function editorFor(m) {
    return m === 'shader' ? window.ShaderEditor : window.SceneEditor;
  }

  function show(m, opts) {
    if (current && current.unmount) current.unmount();
    U.clear(last.topbar);
    U.clear(last.content);
    mode = m;
    App.S.createMode = m;
    current = editorFor(m);
    current.mount(last.content, last.topbar, opts || {});
  }

  window.CreateView = {
    mount: function (content, topbar, opts) {
      opts = opts || {};
      last.content = content;
      last.topbar = topbar;
      var m = App.S.createMode || 'scene';
      if (opts.itemId) {
        var item = App.item(opts.itemId);
        m = item && item.type === 'shader' ? 'shader' : 'scene';
      } else if (opts.newShader) m = 'shader';
      else if (opts.newScene || opts.sceneFromImage) m = 'scene';
      if (opts.mode) m = opts.mode;
      show(m, opts);
    },
    unmount: function () {
      if (current && current.unmount) current.unmount();
      current = null;
    },
    onKey: function (e) { if (current && current.onKey) current.onKey(e); },
    onLibrary: function () { if (current && current.onLibrary) current.onLibrary(); },
    onSettings: function () { if (current && current.onSettings) current.onSettings(); },
    /** True when the current editor took the dropped files. */
    onDropFiles: function (paths) { return !!(current && current.onDropFiles && current.onDropFiles(paths)); },
    dropText: function () { return current && current.dropText ? current.dropText() : null; },
    /** The Scene / Shader switch shown in each editor's top bar. */
    modeSwitch: function (active) {
      return U.segmented([
        { value: 'scene', label: 'Scene', icon: 'layers', title: 'Layered scenes with effects, particles and parallax' },
        { value: 'shader', label: 'Shader', icon: 'shader', title: 'Write GLSL shader code' },
      ], active, function (v) { if (v !== mode) show(v, {}); });
    },
  };
})();
