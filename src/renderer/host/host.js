/* Built-in renderer for video, image, shader and scene wallpapers. Driven by the main process via fweHost. */
(function () {
  'use strict';

  var host = window.fweHost;
  var stage = document.getElementById('stage');
  var state = { type: null, mode: 'live', values: {}, general: { fps: 0 }, volume: 1, paused: false };
  var layer = null; // wrapper (motion)
  var el = null; // video / img / canvas
  var shader = null;
  var scene = null;
  var readySent = false;
  var parallax = { x: 0, y: 0, tx: 0, ty: 0, raf: 0 };

  if (!host) return;

  function ready() {
    if (readySent) return;
    readySent = true;
    host.ready();
  }

  function fail(msg) {
    host.error(msg);
  }

  function num(v, d) {
    var n = Number(v);
    return isFinite(n) ? n : d;
  }

  function rgb(str) {
    var p = String(str || '0 0 0').trim().split(/\s+/).map(Number);
    var c = function (x) { return Math.round(Math.max(0, Math.min(1, isFinite(x) ? x : 0)) * 255); };
    return 'rgb(' + c(p[0]) + ',' + c(p[1]) + ',' + c(p[2]) + ')';
  }

  function filterCss(v) {
    var parts = [];
    if (num(v.brightness, 100) !== 100) parts.push('brightness(' + num(v.brightness, 100) + '%)');
    if (num(v.contrast, 100) !== 100) parts.push('contrast(' + num(v.contrast, 100) + '%)');
    if (num(v.saturation, 100) !== 100) parts.push('saturate(' + num(v.saturation, 100) + '%)');
    if (num(v.hue, 0) !== 0) parts.push('hue-rotate(' + num(v.hue, 0) + 'deg)');
    if (num(v.blur, 0) > 0) parts.push('blur(' + num(v.blur, 0) + 'px)');
    return parts.join(' ');
  }

  var POSITIONS = { center: 'center', top: 'center top', bottom: 'center bottom', left: 'left center', right: 'right center' };

  function mediaError(err) {
    if (!err) return 'Could not play this file';
    switch (err.code) {
      case 1: return 'Playback was aborted';
      case 2: return 'Could not read the file';
      case 3: return 'The video could not be decoded (file may be corrupt)';
      case 4: return 'This video format or codec is not supported. Try MP4 (H.264) or WebM (VP9/AV1).';
      default: return err.message || 'Could not play this file';
    }
  }

  // ------------------------------------------------------------------------------------ apply

  function applyValues() {
    var v = state.values || {};
    document.body.style.background = rgb(v.bgcolor);
    if (!el) return;
    if (state.type === 'video' || state.type === 'image') {
      el.style.objectFit = v.fit || 'cover';
      el.style.objectPosition = POSITIONS[v.align] || 'center';
      var blur = num(v.blur, 0);
      var transforms = [];
      if (v.mirror) transforms.push('scaleX(-1)');
      if (blur > 0) transforms.push('scale(' + (1 + blur / 120) + ')'); // hide soft blurred edges
      el.style.transform = transforms.join(' ');
      el.style.filter = filterCss(v);
    }
    if (state.type === 'video') {
      el.playbackRate = Math.max(0.1, num(v.rate, 1));
      applyVolume();
    }
    if (state.type === 'image') applyMotion();
    if (state.type === 'shader' && shader) {
      shader.speed = num(v.speed, 1);
      shader.scale = Math.max(0.1, Math.min(1, num(v.renderscale, 1)));
      el.style.filter = filterCss({ brightness: v.brightness, saturation: v.saturation, hue: v.hue });
    }
    if (state.type === 'scene' && scene) {
      scene.setValues(v);
      scene.scale = Math.max(0.1, Math.min(1, num(v.renderscale, 1)));
      el.style.filter = filterCss({ brightness: v.brightness, saturation: v.saturation, hue: v.hue });
      if (!scene.running) scene.draw(0);
    }
  }

  function applyVolume() {
    if (state.type !== 'video' || !el) return;
    var v = state.values || {};
    el.muted = v.audio === false || state.mode === 'thumb';
    el.volume = Math.max(0, Math.min(1, (num(v.volume, 70) / 100) * num(state.volume, 1)));
  }

  function applyPaused() {
    if (!el) return;
    if (state.type === 'video') {
      if (state.paused) el.pause();
      else el.play().catch(function () {});
    } else if (state.type === 'image') {
      layer.style.animationPlayState = state.paused ? 'paused' : 'running';
    } else if (state.type === 'shader' && shader) {
      if (state.paused) shader.stop();
      else shader.start();
    } else if (state.type === 'scene' && scene) {
      if (state.paused) scene.stop();
      else scene.start();
    }
  }

  function applyMotion() {
    var v = state.values || {};
    var motion = v.motion || 'none';
    layer.classList.toggle('motion-zoom', motion === 'zoom');
    layer.classList.toggle('motion-pan', motion === 'pan');
    var speed = Math.max(0.05, num(v.motionspeed, 1));
    layer.style.setProperty('--motion-duration', (motion === 'pan' ? 60 : 40) / speed + 's');
    if (motion === 'parallax') {
      if (!parallax.raf) parallax.raf = requestAnimationFrame(parallaxStep);
    } else {
      if (parallax.raf) cancelAnimationFrame(parallax.raf);
      parallax.raf = 0;
      if (motion === 'none') layer.style.transform = '';
      else layer.style.transform = '';
    }
  }

  function parallaxStep() {
    parallax.raf = requestAnimationFrame(parallaxStep);
    if (state.paused) return;
    var strength = num((state.values || {}).parallax, 30);
    parallax.x += (parallax.tx - parallax.x) * 0.06;
    parallax.y += (parallax.ty - parallax.y) * 0.06;
    var s = 1 + strength / 400;
    var maxShift = (s - 1) / 2 * 100; // percent of size available on each side
    layer.style.transform = 'scale(' + s + ') translate(' + (-parallax.x * maxShift / s).toFixed(3) + '%,' + (-parallax.y * maxShift / s).toFixed(3) + '%)';
  }

  window.addEventListener('mousemove', function (e) {
    parallax.tx = (e.clientX / Math.max(1, innerWidth)) * 2 - 1;
    parallax.ty = (e.clientY / Math.max(1, innerHeight)) * 2 - 1;
    if (shader && (state.values || {}).mouse !== false) shader.setMouse(e.clientX, e.clientY, e.buttons & 1);
    if (scene) scene.setMouse(parallax.tx, parallax.ty);
  });
  window.addEventListener('mousedown', function (e) {
    if (shader && (state.values || {}).mouse !== false) shader.setMouse(e.clientX, e.clientY, true);
  });
  window.addEventListener('mouseup', function (e) {
    if (shader && (state.values || {}).mouse !== false) shader.setMouse(e.clientX, e.clientY, false);
  });

  // ------------------------------------------------------------------------------------ init

  function makeLayer() {
    layer = document.createElement('div');
    layer.className = 'layer';
    stage.appendChild(layer);
    return layer;
  }

  function initVideo(src) {
    makeLayer();
    var v = document.createElement('video');
    v.className = 'media';
    v.loop = true;
    v.playsInline = true;
    v.disablePictureInPicture = true;
    v.preload = 'auto';
    el = v;
    applyValues();
    v.addEventListener('error', function () { fail(mediaError(v.error)); });
    if (state.mode === 'thumb') {
      v.muted = true;
      v.addEventListener('loadedmetadata', function () {
        var d = isFinite(v.duration) ? v.duration : 0;
        v.currentTime = d ? Math.min(d * 0.15, 20) : 0;
      }, { once: true });
      v.addEventListener('seeked', function () {
        requestAnimationFrame(function () { requestAnimationFrame(ready); });
      }, { once: true });
    } else {
      v.autoplay = true;
      v.addEventListener('playing', function () { requestAnimationFrame(ready); }, { once: true });
      v.addEventListener('loadeddata', function () { setTimeout(ready, 1500); }, { once: true });
    }
    v.src = src;
    layer.appendChild(v);
    if (state.mode !== 'thumb') {
      v.play().catch(function () {
        // Should not happen (autoplay is allowed), but fall back to muted playback.
        v.muted = true;
        v.play().catch(function (e) { if (!v.error) fail(e && e.message ? e.message : 'Playback failed'); });
      });
    }
  }

  function initImage(src) {
    makeLayer();
    var img = new Image();
    img.className = 'media';
    img.decoding = 'async';
    img.draggable = false;
    el = img;
    applyValues();
    img.onload = function () {
      (img.decode ? img.decode() : Promise.resolve()).catch(function () {}).then(function () {
        requestAnimationFrame(function () { requestAnimationFrame(ready); });
      });
    };
    img.onerror = function () { fail('Could not load this image (unsupported or corrupt file)'); };
    img.src = src;
    layer.appendChild(img);
  }

  function initShader(code) {
    makeLayer();
    var canvas = document.createElement('canvas');
    canvas.className = 'media';
    layer.appendChild(canvas);
    el = canvas;
    try {
      shader = new window.FweShader(canvas, { startTime: state.mode === 'thumb' ? 4 : 0 });
    } catch (e) {
      fail(e.message);
      return;
    }
    var res = shader.compile(code);
    if (!res.ok) {
      var first = res.errors[0] || { line: 0, message: 'Unknown error' };
      fail('Shader error' + (first.line ? ' on line ' + first.line : '') + ': ' + first.message);
      return;
    }
    shader.fps = num(state.general.fps, 0);
    applyValues();
    if (shader.usesAudio && window.wallpaperRegisterAudioListener) {
      window.wallpaperRegisterAudioListener(function (arr) { if (shader) shader.setAudio(arr); });
    }
    var frames = 0;
    shader.onFrame = function () {
      if (++frames === 3) ready();
    };
    if (!state.paused) shader.start();
    else { shader.draw(0); ready(); }
  }

  function initScene(data, baseUrl) {
    makeLayer();
    var canvas = document.createElement('canvas');
    canvas.className = 'media';
    layer.appendChild(canvas);
    el = canvas;
    if (!data || data.format !== 'fwe-scene' || !Array.isArray(data.layers)) {
      fail('This is not a scene file');
      return;
    }
    try {
      scene = new window.FweScene(canvas, { fit: 'cover', startTime: state.mode === 'thumb' ? 6 : 0 });
    } catch (e) {
      fail(e.message);
      return;
    }
    scene.fps = num(state.general.fps, 0);
    applyValues();
    scene.load(data, baseUrl).then(function () {
      var missing = scene.failedImages();
      if (missing.length) console.warn('[scene] missing images:', missing.map(function (l) { return l.src; }).join(', '));
      if (scene.usesAudio() && window.wallpaperRegisterAudioListener) {
        window.wallpaperRegisterAudioListener(function (arr) { if (scene) scene.setAudio(arr); });
      }
      var frames = 0;
      scene.onFrame = function () { if (++frames === 3) ready(); };
      if (!state.paused) scene.start();
      else { scene.draw(0); ready(); }
    });
  }

  host.on('host:init', function (p) {
    state.type = p.type;
    state.mode = p.mode || 'live';
    state.values = p.values || {};
    state.general = p.general || { fps: 0 };
    state.volume = num(p.volume, 1);
    try {
      if (p.type === 'video') initVideo(p.src);
      else if (p.type === 'image') initImage(p.src);
      else if (p.type === 'shader') initShader(p.code || '');
      else if (p.type === 'scene') initScene(p.scene, p.baseUrl || '');
      else fail('Unsupported wallpaper type: ' + p.type);
    } catch (e) {
      fail(e && e.message ? e.message : String(e));
    }
  });

  host.on('host:values', function (v) {
    state.values = v || {};
    applyValues();
  });

  host.on('host:paused', function (p) {
    state.paused = !!p;
    applyPaused();
  });

  host.on('host:volume', function (v) {
    state.volume = num(v, 1);
    applyVolume();
  });

  host.on('host:general', function (g) {
    state.general = g || {};
    if (shader) shader.fps = num(state.general.fps, 0);
    if (scene) scene.fps = num(state.general.fps, 0);
  });
})();
