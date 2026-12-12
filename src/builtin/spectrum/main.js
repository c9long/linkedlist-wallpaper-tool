/*
 * Audio Spectrum — audio visualizer (bars / circle / wave / mirror). Canvas 2D.
 *
 * - Audio arrives ~30x per second; bars are eased every frame (fast attack,
 *   configurable release) so motion is fluid at any refresh rate.
 * - When no audio arrives (plain browser, host not sending, or silence) the
 *   visualizer cross-fades into a slow "breathing" idle wave.
 * - Glow: the frame is downsampled into a 1/4-size canvas with a blur filter and
 *   added back with 'lighter' — far cheaper than shadowBlur on every shape.
 * - The canvas is transparent; the background is a CSS gradient on <body>.
 */
(function () {
  'use strict';

  var MAXB = 128;
  var MAX_DPR = 3; // full sharpness on 4K laptop panels at up to 300% scaling
  var TAU = Math.PI * 2;

  // Defaults (must match project.json).
  var settings = {
    style: 'bars',
    primary: [0.2, 0.85, 1.0],
    secondary: [0.85, 0.3, 1.0],
    sensitivity: 1,
    smoothing: 0.65,
    barCount: 64,
    background: [0.02, 0.02, 0.05],
    glow: true
  };

  // ---------------------------------------------------------------- helpers
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function toNumber(v, fallback) { var n = Number(v); return isFinite(n) ? n : fallback; }
  function toBool(v) { return v === true || v === 1 || v === 'true' || v === '1'; }
  function toColor(v, fallback) {
    if (typeof v !== 'string') return fallback;
    var c = v.trim().split(/\s+/).map(Number);
    if (c.length < 3 || !isFinite(c[0]) || !isFinite(c[1]) || !isFinite(c[2])) return fallback;
    return [clamp(c[0], 0, 1), clamp(c[1], 0, 1), clamp(c[2], 0, 1)];
  }
  function rgba(c, a, lift) {
    lift = lift || 0;
    return 'rgba(' + Math.round(clamp(c[0] + lift, 0, 1) * 255) + ',' + Math.round(clamp(c[1] + lift, 0, 1) * 255) + ',' +
      Math.round(clamp(c[2] + lift, 0, 1) * 255) + ',' + a + ')';
  }
  function rgbScaled(c, s, add) {
    return 'rgb(' + Math.round(clamp(c[0] * s + add, 0, 1) * 255) + ',' + Math.round(clamp(c[1] * s + add, 0, 1) * 255) + ',' +
      Math.round(clamp(c[2] * s + add, 0, 1) * 255) + ')';
  }

  // ---------------------------------------------------------------- state
  var canvas = document.getElementById('c');
  var ctx = canvas.getContext('2d', { alpha: true });
  var glowCanvas = document.createElement('canvas');
  var gctx = glowCanvas.getContext('2d', { alpha: true });
  var glowFilter = 'blur(4px)';

  var W = 0, H = 0, dpr = 1;
  var sizeDirty = true, stylesDirty = true;

  var raw = new Float32Array(128);
  var lastAudioAt = -1e9;
  var loudAt = -1e9;

  var target = new Float32Array(MAXB);
  var level = new Float32Array(MAXB);
  var val = new Float32Array(MAXB);
  var peak = new Float32Array(MAXB);
  var hold = new Float32Array(MAXB);
  var idleMix = 1;
  var time = 0;

  // cached styles
  var gradBars = null, gradBarsRefl = null, gradMirror = null, gradWave = null, gradConic = null, gradDisc = null;
  var primaryStr = '', secondaryStr = '', capStr = '', ringStr = '', lineStr = '';

  // circle trig tables / wave tables
  var sinT = new Float32Array(MAXB), cosT = new Float32Array(MAXB), trigN = 0;
  var envT = new Float32Array(MAXB * 2), envN = 0;
  var wx = new Float32Array(MAXB * 2), wyU = new Float32Array(MAXB * 2), wyL = new Float32Array(MAXB * 2);

  // ---------------------------------------------------------------- audio
  function onAudio(arr) {
    if (!arr) return;
    var n = Math.min(arr.length | 0, 128);
    var mx = 0;
    for (var i = 0; i < n; i++) {
      var v = +arr[i];
      if (!(v > 0)) v = 0;
      raw[i] = v;
      if (v > mx) mx = v;
    }
    if (n <= 64) for (var k = 64; k < 128; k++) raw[k] = raw[k - 64];  // mono input
    var t = performance.now();
    lastAudioAt = t;
    if (mx > 0.01) loudAt = t;
  }

  var audioRegistered = false;
  function registerAudio() {
    if (audioRegistered) return;
    if (typeof window.wallpaperRegisterAudioListener === 'function') {
      window.wallpaperRegisterAudioListener(onAudio);
      audioRegistered = true;
    }
  }
  registerAudio();
  window.addEventListener('load', registerAudio);

  function mono(i) { return (raw[i] + raw[i + 64]) * 0.5; }

  function computeTargets(N) {
    var span = 64 / N;
    var sens = settings.sensitivity;
    for (var j = 0; j < N; j++) {
      var v;
      if (span <= 1) {
        var pos = (j + 0.5) * span - 0.5;
        if (pos < 0) pos = 0;
        var i0 = pos | 0, fr = pos - i0, i1 = i0 < 63 ? i0 + 1 : 63;
        v = mono(i0) * (1 - fr) + mono(i1) * fr;
      } else {
        var a = Math.floor(j * span), b = Math.floor((j + 1) * span);
        if (b <= a) b = a + 1;
        if (b > 64) b = 64;
        var s = 0, m = 0;
        for (var i = a; i < b; i++) { var x = mono(i); s += x; if (x > m) m = x; }
        v = 0.5 * (s / (b - a)) + 0.5 * m;
      }
      v *= sens * (0.8 + 0.9 * j / N);   // gentle high-frequency lift
      v = v > 0 ? Math.pow(v, 0.8) : 0;
      target[j] = v > 1.15 ? 1.15 : v;
    }
  }

  function process(dt, now) {
    var N = settings.barCount;
    var j;
    if (now - lastAudioAt > 400) {             // host stopped sending: let values fall
      var k = Math.exp(-dt * 6);
      for (var i = 0; i < 128; i++) raw[i] *= k;
    }
    computeTargets(N);

    var sm = settings.smoothing;
    var up = 1 - Math.pow(sm * 0.5, dt * 60);
    var down = 1 - Math.pow(sm, dt * 60);
    for (j = 0; j < N; j++) {
      var t = target[j], l = level[j];
      level[j] = l + (t - l) * (t > l ? up : down);
    }

    var idleTarget = (now - loudAt > 1500) ? 1 : 0;
    idleMix += (idleTarget - idleMix) * (1 - Math.exp(-dt * (idleTarget ? 1.2 : 4)));
    var breath = 0.55 + 0.45 * Math.sin(time * 0.5 + 1.0);
    for (j = 0; j < N; j++) {
      var x = j / N;
      var idle = 0.05 + (0.09 * (0.5 + 0.5 * Math.sin(time * 1.3 - x * 7.0)) +
        0.03 * (0.5 + 0.5 * Math.sin(time * 0.7 + x * 13.0))) * breath;
      val[j] = level[j] * (1 - idleMix) + idle * idleMix;

      if (val[j] >= peak[j]) { peak[j] = val[j]; hold[j] = 0.35; }
      else if (hold[j] > 0) hold[j] -= dt;
      else peak[j] = Math.max(val[j], peak[j] - dt * 0.45);
    }
  }

  // ---------------------------------------------------------------- layout / styles
  function resize() {
    sizeDirty = false;
    dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    W = Math.max(1, window.innerWidth);
    H = Math.max(1, window.innerHeight);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    glowCanvas.width = Math.max(1, Math.round(canvas.width / 4));
    glowCanvas.height = Math.max(1, Math.round(canvas.height / 4));
    glowFilter = 'blur(' + Math.max(2, Math.round(glowCanvas.height / 40)) + 'px)';
    stylesDirty = true;
  }

  function buildStyles() {
    stylesDirty = false;
    var p = settings.primary, s = settings.secondary;
    primaryStr = rgba(p, 1);
    secondaryStr = rgba(s, 1);
    capStr = rgba(s, 0.95, 0.15);
    ringStr = rgba(p, 0.45, 0.1);
    lineStr = rgba(p, 0.18);

    // bars
    var base = H * 0.78, maxH = H * 0.46;
    gradBars = ctx.createLinearGradient(0, base, 0, base - maxH);
    gradBars.addColorStop(0, primaryStr);
    gradBars.addColorStop(1, secondaryStr);
    gradBarsRefl = ctx.createLinearGradient(0, base, 0, base - maxH * 0.6);
    gradBarsRefl.addColorStop(0, rgba(p, 0.32));
    gradBarsRefl.addColorStop(1, rgba(s, 0));

    // mirror
    var cy = H / 2, mh = H * 0.3;
    gradMirror = ctx.createLinearGradient(0, cy - mh, 0, cy + mh);
    gradMirror.addColorStop(0, secondaryStr);
    gradMirror.addColorStop(0.5, primaryStr);
    gradMirror.addColorStop(1, secondaryStr);

    // wave
    gradWave = ctx.createLinearGradient(0, 0, W, 0);
    gradWave.addColorStop(0, secondaryStr);
    gradWave.addColorStop(0.5, primaryStr);
    gradWave.addColorStop(1, secondaryStr);

    // circle
    if (typeof ctx.createConicGradient === 'function') {
      gradConic = ctx.createConicGradient(-Math.PI / 2, W / 2, H / 2);
      gradConic.addColorStop(0, primaryStr);
      gradConic.addColorStop(0.5, secondaryStr);
      gradConic.addColorStop(1, primaryStr);
    } else {
      gradConic = null;
    }
    gradDisc = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradDisc.addColorStop(0, rgba(p, 0.22));
    gradDisc.addColorStop(0.7, rgba(s, 0.08));
    gradDisc.addColorStop(1, rgba(s, 0));
  }

  function applyBackground() {
    var bg = settings.background;
    document.body.style.background =
      'radial-gradient(ellipse 110% 90% at 50% 50%, ' + rgbScaled(bg, 1, 0.04) + ' 0%, ' +
      rgbScaled(bg, 1, 0) + ' 60%, ' + rgbScaled(bg, 0.55, 0) + ' 100%)';
  }

  // ---------------------------------------------------------------- shapes
  function roundTop(x, y, w, h, r) {
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
  }

  function pill(x, y, w, h) {
    var r = Math.min(w * 0.5, h * 0.5);
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  // ---------------------------------------------------------------- styles
  function barsPath(N, left, slot, bw, off, base, maxH, r) {
    ctx.beginPath();
    for (var j = 0; j < N; j++) {
      var h = Math.max(2, val[j] * maxH);
      roundTop(left + j * slot + off, base - h, bw, h, Math.min(r, h * 0.5));
    }
  }

  function drawBars(N) {
    var left = W * 0.08, slot = (W * 0.84) / N;
    var bw = Math.max(1, slot * 0.62), off = (slot - bw) / 2;
    var base = H * 0.78, maxH = H * 0.46;
    var r = Math.min(bw * 0.5, 6);

    // floor reflection: y' = base + 4 + (base - y) * 0.32
    ctx.setTransform(dpr, 0, 0, -dpr * 0.32, 0, dpr * (base * 1.32 + 4));
    ctx.fillStyle = gradBarsRefl;
    barsPath(N, left, slot, bw, off, base, maxH, r);
    ctx.fill();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = gradBars;
    barsPath(N, left, slot, bw, off, base, maxH, r);
    ctx.fill();

    // falling peak caps
    ctx.fillStyle = capStr;
    ctx.beginPath();
    var capH = Math.max(2, H * 0.0025);
    for (var j = 0; j < N; j++) {
      var y = base - Math.max(2, peak[j] * maxH) - capH - 4;
      ctx.rect(left + j * slot + off, y, bw, capH);
    }
    ctx.fill();

    // baseline
    ctx.fillStyle = lineStr;
    ctx.fillRect(left, base + 1, W * 0.84, 1);
  }

  function drawMirror(N) {
    var cx = W / 2, cy = H / 2;
    var slot = (W * 0.44) / N;
    var bw = Math.max(1, slot * 0.6), off = (slot - bw) / 2;
    var maxH = H * 0.3;

    ctx.fillStyle = lineStr;
    ctx.fillRect(W * 0.04, cy - 0.5, W * 0.92, 1);

    ctx.fillStyle = gradMirror;
    ctx.beginPath();
    for (var j = 0; j < N; j++) {
      var h = Math.max(1.5, val[j] * maxH);
      pill(cx + j * slot + off, cy - h, bw, h * 2);
      pill(cx - (j + 1) * slot + off, cy - h, bw, h * 2);
    }
    ctx.fill();
  }

  function buildTrig(N) {
    trigN = N;
    for (var j = 0; j < N; j++) {
      var a = (j + 0.5) * Math.PI / N;
      sinT[j] = Math.sin(a);
      cosT[j] = Math.cos(a);
    }
  }

  function drawCircle(N) {
    if (trigN !== N) buildTrig(N);
    var cx = W / 2, cy = H / 2, m = Math.min(W, H);
    var nb = Math.max(2, (N / 8) | 0), bass = 0;
    for (var b = 0; b < nb; b++) bass += val[b];
    bass /= nb;
    var R = m * 0.16 * (1 + Math.min(bass, 1.2) * 0.12);
    var maxL = m * 0.2;
    var lw = Math.max(1.2, (Math.PI * R / N) * 0.5);

    // inner disc + ring
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(R, R);
    ctx.globalAlpha = clamp(0.45 + bass * 0.6, 0, 1);
    ctx.fillStyle = gradDisc;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, TAU);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = ringStr;
    ctx.lineWidth = Math.max(1, m * 0.0016);
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.93, 0, TAU);
    ctx.stroke();

    // radial bars, mirrored left/right
    ctx.strokeStyle = gradConic || primaryStr;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.beginPath();
    var r0 = R + lw;
    for (var j = 0; j < N; j++) {
      var L = Math.max(0.5, val[j] * maxL);
      var s = sinT[j], c = cosT[j], r1 = r0 + L;
      ctx.moveTo(cx + s * r0, cy - c * r0);
      ctx.lineTo(cx + s * r1, cy - c * r1);
      ctx.moveTo(cx - s * r0, cy - c * r0);
      ctx.lineTo(cx - s * r1, cy - c * r1);
    }
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  function buildEnv(N) {
    envN = N;
    var M = 2 * N - 1;
    for (var p = 0; p < M; p++) envT[p] = Math.pow(Math.sin(Math.PI * (p + 0.5) / M), 0.6);
  }

  var WAVE_LAYERS = [
    { scale: 1.0, fill: 0.14, stroke: 0.35 },
    { scale: 0.62, fill: 0.2, stroke: 0.6 },
    { scale: 0.3, fill: 0.32, stroke: 1.0 }
  ];

  function traceForward(M, ys) {
    ctx.moveTo(wx[0], ys[0]);
    for (var p = 1; p < M - 1; p++) {
      ctx.quadraticCurveTo(wx[p], ys[p], (wx[p] + wx[p + 1]) * 0.5, (ys[p] + ys[p + 1]) * 0.5);
    }
    ctx.lineTo(wx[M - 1], ys[M - 1]);
  }

  function traceBackward(M, ys) {
    ctx.lineTo(wx[M - 1], ys[M - 1]);
    for (var p = M - 2; p > 0; p--) {
      ctx.quadraticCurveTo(wx[p], ys[p], (wx[p] + wx[p - 1]) * 0.5, (ys[p] + ys[p - 1]) * 0.5);
    }
    ctx.lineTo(wx[0], ys[0]);
  }

  function drawWave(N) {
    if (envN !== N) buildEnv(N);
    var M = 2 * N - 1;
    var cy = H / 2, A = H * 0.3;
    var p;
    for (p = 0; p < M; p++) wx[p] = W * p / (M - 1);

    ctx.lineWidth = Math.max(1.2, H * 0.0014);
    ctx.lineJoin = 'round';
    for (var li = 0; li < WAVE_LAYERS.length; li++) {
      var layer = WAVE_LAYERS[li];
      for (p = 0; p < M; p++) {
        var j = p < N ? N - 1 - p : p - (N - 1);
        var a = val[j] * A * layer.scale * envT[p] + 0.75;
        wyU[p] = cy - a;
        wyL[p] = cy + a;
      }
      ctx.fillStyle = gradWave;
      ctx.globalAlpha = layer.fill;
      ctx.beginPath();
      traceForward(M, wyU);
      traceBackward(M, wyL);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = gradWave;
      ctx.globalAlpha = layer.stroke;
      ctx.beginPath();
      traceForward(M, wyU);
      traceForward(M, wyL);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function glowPass() {
    var gw = glowCanvas.width, gh = glowCanvas.height;
    gctx.setTransform(1, 0, 0, 1, 0, 0);
    gctx.globalCompositeOperation = 'source-over';
    gctx.clearRect(0, 0, gw, gh);
    gctx.filter = glowFilter;
    gctx.drawImage(canvas, 0, 0, gw, gh);
    gctx.filter = 'none';

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.85;
    ctx.drawImage(glowCanvas, 0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  // ---------------------------------------------------------------- render
  function render(dt, now) {
    if (sizeDirty) resize();
    if (stylesDirty) buildStyles();
    time += dt;
    if (time > 1e5) time -= 1e5;
    process(dt, now);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    var N = settings.barCount;
    switch (settings.style) {
      case 'circle': drawCircle(N); break;
      case 'wave': drawWave(N); break;
      case 'mirror': drawMirror(N); break;
      default: drawBars(N); break;
    }

    if (settings.glow) glowPass();
  }

  window.addEventListener('resize', function () { sizeDirty = true; });

  // ---------------------------------------------------------------- loop
  var paused = false;
  var rafId = 0;
  var fpsLimit = 0;
  var lastDrawAt = 0;
  var lastTime = 0;

  function frame(now) {
    rafId = requestAnimationFrame(frame);
    if (fpsLimit > 0) {
      // Wait for the first refresh after a whole interval since the last frame drawn: frames stay evenly
      // spaced (every 3rd refresh at 165 Hz for 60 fps). A fixed 60 fps schedule mixes 2- and 3-refresh frames and stutters.
      if (lastDrawAt && now - lastDrawAt < 1000 / fpsLimit - 2) return;
      lastDrawAt = now;
    }
    var dt = lastTime ? (now - lastTime) / 1000 : 0;
    lastTime = now;
    if (dt > 0.1) dt = 0.1;
    if (dt < 0) dt = 0;
    render(dt, now);
  }

  function startLoop() {
    if (rafId) return;
    lastTime = 0;
    lastDrawAt = 0;
    rafId = requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  // ---------------------------------------------------------------- host API
  window.wallpaperPropertyListener = {
    applyUserProperties: function (props) {
      if (!props) return;
      if (props.style) {
        var st = String(props.style.value);
        settings.style = (st === 'circle' || st === 'wave' || st === 'mirror') ? st : 'bars';
      }
      if (props.primarycolor) { settings.primary = toColor(props.primarycolor.value, settings.primary); stylesDirty = true; }
      if (props.secondarycolor) { settings.secondary = toColor(props.secondarycolor.value, settings.secondary); stylesDirty = true; }
      if (props.sensitivity) settings.sensitivity = clamp(toNumber(props.sensitivity.value, settings.sensitivity), 0, 10);
      if (props.smoothing) settings.smoothing = clamp(toNumber(props.smoothing.value, settings.smoothing), 0, 0.98);
      if (props.barcount) {
        var n = clamp(Math.round(toNumber(props.barcount.value, settings.barCount)), 4, MAXB);
        if (n !== settings.barCount) {
          settings.barCount = n;
          for (var i = 0; i < MAXB; i++) { level[i] = 0; peak[i] = 0; hold[i] = 0; }
        }
      }
      if (props.backgroundcolor) { settings.background = toColor(props.backgroundcolor.value, settings.background); applyBackground(); }
      if (props.showglow) settings.glow = toBool(props.showglow.value);
    },
    applyGeneralProperties: function (props) {
      if (props && props.fps !== undefined) {
        var f = Number(props.fps);
        fpsLimit = isFinite(f) && f > 0 ? f : 0;
        lastDrawAt = 0;
      }
    },
    setPaused: function (isPaused) {
      paused = !!isPaused;
      if (paused) stopLoop();
      else startLoop();
    }
  };

  applyBackground();
  startLoop();
})();
