/* Shader editor (Create view, "Shader" mode): a live GLSL editor that saves shaders as wallpapers. */
(function () {
  'use strict';
  var U = window.U;
  var h = U.h;
  var App = window.App;
  var I = window.I;

  var STARTER = [
    '// A Shadertoy-style shader. fragCoord is in pixels, iResolution.xy is the screen size.',
    '// Uniforms: iTime, iTimeDelta, iFrame, iMouse, iDate,',
    '//           iChannel0 = audio spectrum: texture(iChannel0, vec2(freq01, 0.25)).r',
    'void mainImage(out vec4 fragColor, in vec2 fragCoord) {',
    '  vec2 uv = fragCoord / iResolution.xy;',
    '  vec3 col = 0.5 + 0.5 * cos(iTime + uv.xyx + vec3(0.0, 2.0, 4.0));',
    '  fragColor = vec4(col, 1.0);',
    '}',
    '',
  ].join('\n');

  var C = (App.S.create = { itemId: null, title: 'My shader', code: STARTER, dirty: false, editable: false });
  var els = {};
  var shader = null;
  var errors = [];
  var templates = null;
  var fakeAudio = new Array(128).fill(0);

  function loadTemplates() {
    if (templates) return Promise.resolve(templates);
    return App.call('shader:templates').then(function (t) { templates = t || []; return templates; });
  }

  function openItem(id) {
    var item = App.item(id);
    if (!item) return;
    App.call('shader:read', id).then(function (code) {
      if (code == null) return;
      C.code = code;
      C.itemId = item.origin === 'created' ? item.id : null;
      C.sourceId = item.id;
      C.title = item.origin === 'created' ? item.title : item.title + ' (my copy)';
      C.dirty = false;
      refreshAll();
    });
  }

  function save(asNew, andApply) {
    var payload = { id: asNew ? null : C.itemId, title: C.title.trim() || 'My shader', code: C.code, asNew: !!asNew };
    if (!C.itemId && C.sourceId) payload.id = C.sourceId; // copy values from the original
    return App.call('shader:save', payload).then(function (id) {
      if (!id) return;
      C.itemId = id;
      C.sourceId = id;
      C.dirty = false;
      renderToolbar();
      U.toast(asNew || !payload.id || payload.id !== id ? 'Shader saved to your library' : 'Shader saved', C.title, 'ok');
      if (andApply) App.apply({ kind: 'item', id: id });
    });
  }

  // ---------------------------------------------------------------------------- editor

  function updateGutter() {
    var lines = C.code.split('\n').length;
    var bad = {};
    errors.forEach(function (e) { if (e.line) bad[e.line] = true; });
    var html = '';
    for (var i = 1; i <= lines; i++) html += '<div' + (bad[i] ? ' class="err"' : '') + '>' + i + '</div>';
    els.gutter.innerHTML = html;
    els.gutter.scrollTop = els.code.scrollTop;
  }

  var compile = U.debounce(function () {
    if (!shader) return;
    var res = shader.compile(C.code);
    errors = res.errors;
    renderErrors(res.ok);
    updateGutter();
  }, 300);

  function renderErrors(ok) {
    var box = els.errors;
    if (!box) return;
    U.clear(box);
    if (ok) {
      box.appendChild(h('div', { class: 'ok-row' }, h('span', { html: I('check', 16) }), 'Compiled successfully'));
      return;
    }
    errors.slice(0, 8).forEach(function (e) {
      box.appendChild(h('div', { class: 'err-row', title: 'Go to line', onClick: function () { gotoLine(e.line); } }, (e.line ? 'Line ' + e.line + ': ' : '') + e.message));
    });
  }

  function gotoLine(line) {
    if (!line) return;
    var ta = els.code;
    var lines = C.code.split('\n');
    var pos = 0;
    for (var i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
    ta.focus();
    ta.setSelectionRange(pos, pos + (lines[line - 1] || '').length);
    ta.scrollTop = Math.max(0, (line - 5) * 20);
  }

  function onKeyDown(e) {
    var ta = els.code;
    if (e.key === 'Tab') {
      e.preventDefault();
      var s = ta.selectionStart;
      var en = ta.selectionEnd;
      if (s === en && !e.shiftKey) {
        ta.setRangeText('  ', s, en, 'end');
      } else {
        // indent / outdent selected lines
        var start = C.code.lastIndexOf('\n', s - 1) + 1;
        var block = C.code.slice(start, en);
        var replaced = e.shiftKey ? block.replace(/^ {1,2}/gm, '') : block.replace(/^/gm, '  ');
        ta.setRangeText(replaced, start, en, 'select');
      }
      ta.dispatchEvent(new Event('input'));
    } else if (e.key === 'Enter' && !e.ctrlKey) {
      e.preventDefault();
      var p = ta.selectionStart;
      var lineStart = C.code.lastIndexOf('\n', p - 1) + 1;
      var indent = /^\s*/.exec(C.code.slice(lineStart, p))[0];
      if (/\{\s*$/.test(C.code.slice(lineStart, p))) indent += '  ';
      ta.setRangeText('\n' + indent, p, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input'));
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      save(false, false);
    }
  }

  // ---------------------------------------------------------------------------- layout

  function renderToolbar() {
    var bar = els.topbar;
    if (!bar) return;
    U.clear(bar);
    var title = h('input', { class: 'input', value: C.title, spellcheck: false, style: { width: '240px' }, title: 'Wallpaper name' });
    title.addEventListener('input', function () { C.title = title.value; });
    var tpl = h('button', { class: 'btn', onClick: function (e) {
      var anchor = e.currentTarget;
      loadTemplates().then(function (list) {
        var items = [{ header: 'Start from' }, { label: 'Blank starter', icon: 'file', onClick: function () { setCode(STARTER, 'My shader'); } }];
        list.forEach(function (t) { items.push({ label: t.title, icon: 'shader', onClick: function () { setCode(t.code, t.title + ' (my copy)'); } }); });
        U.menu(anchor, items);
      });
    } }, h('span', { html: I('sparkle', 15) }), 'Templates');
    U.add(bar, 
      h('h1', null, 'Create'),
      window.CreateView.modeSwitch('shader'),
      title,
      tpl,
      h('div', { class: 'spacer' }),
      C.dirty ? h('span', { class: 'hint' }, 'Unsaved changes') : null,
      C.itemId ? h('button', { class: 'btn', onClick: function () { save(true, false); } }, 'Save as new') : null,
      h('button', { class: 'btn', onClick: function () { save(false, true); } }, h('span', { html: I('play', 13) }), 'Save & apply'),
      h('button', { class: 'btn primary', title: 'Ctrl+S', onClick: function () { save(false, false); } }, h('span', { html: I('save', 15) }), C.itemId ? 'Save' : 'Save to library'));
  }

  function setCode(code, title) {
    C.code = code;
    C.title = title;
    C.itemId = null;
    C.sourceId = null;
    C.dirty = true;
    refreshAll();
  }

  function refreshAll() {
    if (!els.code) return;
    els.code.value = C.code;
    renderToolbar();
    updateGutter();
    compile();
  }

  function mountPreview(box) {
    var canvas = h('canvas');
    var fps = h('span', { class: 'fps' }, '');
    box.append(canvas, fps);
    try {
      shader = new window.FweShader(canvas, { maxDpr: 1.5 });
    } catch (e) {
      box.appendChild(h('div', { class: 'empty' }, e.message));
      return;
    }
    var t0 = performance.now();
    var frames = 0;
    shader.onFrame = function (s) {
      // Synthetic spectrum so audio-reactive shaders show movement in the editor.
      var t = (performance.now() - t0) / 1000;
      var beat = Math.pow(Math.max(0, Math.sin(t * Math.PI * 2 * 2)), 8);
      for (var i = 0; i < 64; i++) {
        var f = i / 64;
        var v = (1 - f) * 0.55 * beat + 0.25 * (0.5 + 0.5 * Math.sin(t * 3 + i * 0.4)) * (1 - f * 0.6);
        fakeAudio[i] = fakeAudio[64 + i] = v;
      }
      if (s.usesAudio) s.setAudio(fakeAudio);
      if (++frames % 30 === 0) fps.textContent = Math.round(s.measuredFps) + ' fps';
    };
    canvas.addEventListener('mousemove', function (e) { var r = canvas.getBoundingClientRect(); shader.setMouse(e.clientX - r.left, e.clientY - r.top, e.buttons & 1); });
    canvas.addEventListener('mousedown', function (e) { var r = canvas.getBoundingClientRect(); shader.setMouse(e.clientX - r.left, e.clientY - r.top, true); });
    canvas.addEventListener('mouseup', function (e) { var r = canvas.getBoundingClientRect(); shader.setMouse(e.clientX - r.left, e.clientY - r.top, false); });
    shader.start();
  }

  window.ShaderEditor = {
    mount: function (content, topbar, opts) {
      els.topbar = topbar;
      els.gutter = h('div', { class: 'gutter' });
      els.code = h('textarea', { class: 'code', spellcheck: false, wrap: 'off', autocomplete: 'off', autocapitalize: 'off' });
      els.code.value = C.code;
      els.code.addEventListener('input', function () {
        C.code = els.code.value;
        if (!C.dirty) { C.dirty = true; renderToolbar(); }
        updateGutter();
        compile();
      });
      els.code.addEventListener('scroll', function () { els.gutter.scrollTop = els.code.scrollTop; });
      els.code.addEventListener('keydown', onKeyDown);
      els.errors = h('div', { class: 'errors' });
      var previewBox = h('div', { class: 'preview-box' });
      content.appendChild(h('div', { class: 'editor' },
        h('div', { class: 'code-pane' }, els.gutter, els.code),
        h('div', { class: 'preview-pane' },
          previewBox,
          els.errors,
          h('div', { class: 'help' },
            h('div', { class: 'group-title', style: { marginTop: '4px' } }, 'How it works'),
            'Write ', h('code', null, 'mainImage(out vec4 fragColor, in vec2 fragCoord)'), ' like on Shadertoy. ',
            'Available: ', h('code', null, 'iResolution'), ' ', h('code', null, 'iTime'), ' ', h('code', null, 'iTimeDelta'), ' ', h('code', null, 'iFrame'), ' ',
            h('code', null, 'iMouse'), ' ', h('code', null, 'iDate'), ' and ', h('code', null, 'iChannel0'),
            ' (live system audio spectrum, 64 bands; the preview uses a synthetic beat). ',
            'Saved shaders appear in your library with speed, resolution and color controls. ',
            h('span', { class: 'kbd' }, 'Ctrl'), '+', h('span', { class: 'kbd' }, 'S'), ' saves.'))));
      mountPreview(previewBox);
      renderToolbar();
      updateGutter();
      compile();
      if (opts && opts.itemId) openItem(opts.itemId);
      else if (opts && opts.newShader && !C.dirty) setCode(STARTER, 'My shader');
      setTimeout(function () { els.code && els.code.focus(); }, 50);
    },
    unmount: function () {
      if (shader) shader.destroy();
      shader = null;
      els = {};
    },
    onKey: function () {},
  };
})();
