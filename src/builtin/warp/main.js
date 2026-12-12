/*
 * Starfield Warp — 3D starfield flying toward the viewer with motion streaks.
 * The mouse gently steers the vanishing point; optionally the bass boosts speed.
 * Canvas 2D: stars live in preallocated typed arrays and are drawn as streaks
 * batched into depth buckets (one stroke() per bucket), no per-frame allocation.
 */
(function () {
  'use strict';

  var CAP = 3000;           // slider max
  var NB = 10;              // depth buckets
  var MAX_DPR = 3; // full sharpness on 4K laptop panels at up to 300% scaling
  var Z_NEAR = 0.012;
  var STEER = 0.22;         // how far the vanishing point follows the cursor (fraction of offset)

  // Defaults (must match project.json).
  var settings = {
    speed: 1,
    count: 900,
    color: [0.85, 0.92, 1.0],
    streak: 1,
    background: [0.01, 0.01, 0.03],
    audio: false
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
  function cssRgba(c, a) {
    return 'rgba(' + Math.round(c[0] * 255) + ',' + Math.round(c[1] * 255) + ',' + Math.round(c[2] * 255) + ',' + a + ')';
  }

  // ---------------------------------------------------------------- state
  var canvas = document.getElementById('c');
  var ctx = canvas.getContext('2d', { alpha: false });
  var W = 1, H = 1, dpr = 1, fov = 1;
  var sizeDirty = true, stylesDirty = true;

  var sx = new Float32Array(CAP), sy = new Float32Array(CAP), sz = new Float32Array(CAP);
  var mag = new Float32Array(CAP);
  var hx = new Float32Array(CAP), hy = new Float32Array(CAP), tx = new Float32Array(CAP), ty = new Float32Array(CAP);
  var bk = new Int8Array(CAP);
  var count = 0;

  var bucketCount = new Uint32Array(NB);
  var bucketAlpha = new Float32Array(NB);
  var bucketWidth = new Float32Array(NB);
  for (var b = 0; b < NB; b++) {
    var t = (b + 0.5) / NB;
    bucketAlpha[b] = clamp(0.12 + 1.15 * Math.pow(t, 1.5), 0, 1);
    bucketWidth[b] = 0.6 + 2.2 * t * t * t;
  }

  var cx = 0, cy = 0;
  var mouseX = -1, mouseY = -1, mouseInside = false;

  var raw = new Float32Array(128);
  var lastAudioAt = -1e9;
  var bass = 0, boost = 1;

  var bgStyle = '#000', starStyle = '#fff', glowGrad = null;

  // ---------------------------------------------------------------- stars
  function spawn(i, z) {
    // uniformly over a far-plane rectangle slightly larger than the view
    var ex = 0.68 * W / fov, ey = 0.68 * H / fov;
    var x, y;
    do {
      x = (Math.random() * 2 - 1) * ex;
      y = (Math.random() * 2 - 1) * ey;
    } while (x * x + y * y < 0.0006);
    sx[i] = x;
    sy[i] = y;
    sz[i] = z;
    mag[i] = 0.55 + 0.45 * Math.random();
    bk[i] = -1;
  }

  function setCount(n) {
    n = clamp(Math.round(n), 1, CAP);
    for (var i = count; i < n; i++) spawn(i, Z_NEAR + Math.random() * (1 - Z_NEAR));
    count = n;
  }

  // ---------------------------------------------------------------- layout / styles
  function resize() {
    sizeDirty = false;
    dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    W = Math.max(1, window.innerWidth);
    H = Math.max(1, window.innerHeight);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    fov = 0.55 * Math.max(W, H);
    if (!cx && !cy) { cx = W / 2; cy = H / 2; }
    stylesDirty = true;
  }

  function buildStyles() {
    stylesDirty = false;
    var bg = settings.background, c = settings.color;
    bgStyle = cssRgba(bg, 1);
    starStyle = cssRgba(c, 1);
    var R = 0.75 * Math.max(W, H);
    glowGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, R);
    glowGrad.addColorStop(0, cssRgba(c, 0.07));
    glowGrad.addColorStop(0.18, cssRgba(c, 0.025));
    glowGrad.addColorStop(0.5, cssRgba(c, 0.006));
    glowGrad.addColorStop(1, cssRgba(c, 0));
  }

  // ---------------------------------------------------------------- audio
  function onAudio(arr) {
    if (!arr) return;
    var n = Math.min(arr.length | 0, 128);
    for (var i = 0; i < n; i++) {
      var v = +arr[i];
      raw[i] = v > 0 ? v : 0;
    }
    if (n <= 64) for (var k = 64; k < 128; k++) raw[k] = raw[k - 64];
    lastAudioAt = performance.now();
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

  function updateAudio(dt, now) {
    var target = 0;
    if (settings.audio) {
      if (now - lastAudioAt > 400) {
        var d = Math.exp(-dt * 6);
        for (var i = 0; i < 128; i++) raw[i] *= d;
      }
      var s = 0;
      for (var j = 0; j < 6; j++) s += raw[j] + raw[64 + j];
      target = s / 12;
    }
    var k = target > bass ? 1 - Math.exp(-dt * 14) : 1 - Math.exp(-dt * 2.5);
    bass += (target - bass) * k;
    boost = 1 + Math.min(bass, 1.2) * 2.2;
  }

  // ---------------------------------------------------------------- simulation
  function update(dt) {
    // vanishing point eases toward the (scaled) cursor offset
    var tcx = W / 2, tcy = H / 2;
    if (mouseInside) {
      tcx += (mouseX - W / 2) * STEER;
      tcy += (mouseY - H / 2) * STEER;
    }
    var e = 1 - Math.exp(-dt * 1.8);
    cx += (tcx - cx) * e;
    cy += (tcy - cy) * e;

    var v = settings.speed * 0.28 * boost;
    var tail = v * settings.streak * 0.11;
    for (var b = 0; b < NB; b++) bucketCount[b] = 0;

    for (var i = 0; i < count; i++) {
      var z = sz[i] - v * dt;
      if (z <= Z_NEAR) {
        spawn(i, 0.9 + Math.random() * 0.1);
        continue;
      }
      sz[i] = z;
      var k = fov / z;
      var X = cx + sx[i] * k, Y = cy + sy[i] * k;
      if (X < -60 || X > W + 60 || Y < -60 || Y > H + 60) {
        spawn(i, 0.9 + Math.random() * 0.1);
        continue;
      }
      var tz = z + tail;
      if (tz > 1) tz = 1;
      if (tz < z) tz = z;
      var kt = fov / tz;
      var TX = cx + sx[i] * kt, TY = cy + sy[i] * kt;
      var ddx = X - TX, ddy = Y - TY;
      if (ddx * ddx + ddy * ddy < 0.09) {
        // keep a tiny segment so round caps render a dot
        var len = Math.sqrt(sx[i] * sx[i] + sy[i] * sy[i]) || 1;
        TX = X - (sx[i] / len) * 0.3;
        TY = Y - (sy[i] / len) * 0.3;
      }
      hx[i] = X; hy[i] = Y; tx[i] = TX; ty[i] = TY;
      var bi = ((1 - z) * mag[i] * NB) | 0;
      if (bi >= NB) bi = NB - 1;
      if (bi < 0) bi = 0;
      bk[i] = bi;
      bucketCount[bi]++;
    }
  }

  // ---------------------------------------------------------------- drawing
  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = bgStyle;
    ctx.fillRect(0, 0, W, H);

    // soft glow around the vanishing point, brighter with boost
    ctx.translate(cx, cy);
    ctx.globalAlpha = clamp(0.6 + (boost - 1) * 0.25, 0, 1);
    ctx.fillStyle = glowGrad;
    ctx.fillRect(-cx, -cy, W, H);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.lineCap = 'round';
    ctx.strokeStyle = starStyle;
    for (var b = 0; b < NB; b++) {
      if (!bucketCount[b]) continue;
      ctx.globalAlpha = bucketAlpha[b];
      ctx.lineWidth = bucketWidth[b];
      ctx.beginPath();
      for (var i = 0; i < count; i++) {
        if (bk[i] !== b) continue;
        ctx.moveTo(tx[i], ty[i]);
        ctx.lineTo(hx[i], hy[i]);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function render(dt, now) {
    if (sizeDirty) resize();
    if (stylesDirty) buildStyles();
    updateAudio(dt, now);
    update(dt);
    draw();
  }

  // ---------------------------------------------------------------- input
  window.addEventListener('mousemove', function (e) {
    mouseX = e.clientX;
    mouseY = e.clientY;
    mouseInside = true;
  });
  window.addEventListener('mouseout', function (e) { if (!e.relatedTarget) mouseInside = false; });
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
      if (props.speed) settings.speed = clamp(toNumber(props.speed.value, settings.speed), 0, 20);
      if (props.starcount) {
        settings.count = clamp(Math.round(toNumber(props.starcount.value, settings.count)), 1, CAP);
        setCount(settings.count);
      }
      if (props.starcolor) { settings.color = toColor(props.starcolor.value, settings.color); stylesDirty = true; }
      if (props.streaklength) settings.streak = clamp(toNumber(props.streaklength.value, settings.streak), 0, 20);
      if (props.backgroundcolor) {
        settings.background = toColor(props.backgroundcolor.value, settings.background);
        stylesDirty = true;
        document.body.style.background = cssRgba(settings.background, 1);
      }
      if (props.audioreactive) settings.audio = toBool(props.audioreactive.value);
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

  resize();
  setCount(settings.count);
  startLoop();
})();
