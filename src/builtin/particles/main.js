/*
 * Constellation — drifting particles linked by lines when close, reacting to
 * the mouse cursor (repel / attract / none). Canvas 2D.
 *
 * Performance notes: particle state lives in preallocated typed arrays, links
 * are batched into a handful of alpha buckets (one stroke() per bucket) and the
 * glowing dots are blitted from a pre-rendered sprite. No per-frame allocation.
 */
(function () {
  'use strict';

  var CAP = 400;            // slider max
  var BUCKETS = 10;         // line alpha buckets
  var MAX_DPR = 3; // full sharpness on 4K laptop panels at up to 300% scaling
  var SPRITE_R = 16;        // sprite radius in CSS px (before scaling)
  var MOUSE_IDLE_FADE = 4;  // seconds without movement before the cursor influence fades out

  // Defaults (must match project.json).
  var settings = {
    count: 120,
    particleColor: [0.6, 0.85, 1.0],
    lineColor: [0.45, 0.65, 1.0],
    linkDistance: 140,
    speed: 1,
    background: [0.02, 0.03, 0.07],
    mouseMode: 'repel'
  };

  // ---------------------------------------------------------------- helpers
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function toNumber(v, fallback) { var n = Number(v); return isFinite(n) ? n : fallback; }
  function toColor(v, fallback) {
    if (typeof v !== 'string') return fallback;
    var c = v.trim().split(/\s+/).map(Number);
    if (c.length < 3 || !isFinite(c[0]) || !isFinite(c[1]) || !isFinite(c[2])) return fallback;
    return [clamp(c[0], 0, 1), clamp(c[1], 0, 1), clamp(c[2], 0, 1)];
  }
  function cssRgb(c, scale, add) {
    scale = scale === undefined ? 1 : scale;
    add = add || 0;
    return 'rgb(' + Math.round(clamp(c[0] * scale + add, 0, 1) * 255) + ',' +
      Math.round(clamp(c[1] * scale + add, 0, 1) * 255) + ',' +
      Math.round(clamp(c[2] * scale + add, 0, 1) * 255) + ')';
  }
  function cssRgba(c, a) {
    return 'rgba(' + Math.round(c[0] * 255) + ',' + Math.round(c[1] * 255) + ',' + Math.round(c[2] * 255) + ',' + a + ')';
  }

  // ---------------------------------------------------------------- state
  var canvas = document.getElementById('c');
  var ctx = canvas.getContext('2d', { alpha: true });
  var W = 0, H = 0, dpr = 1;
  var sizeDirty = true;

  var px = new Float32Array(CAP), py = new Float32Array(CAP);
  var bvx = new Float32Array(CAP), bvy = new Float32Array(CAP);   // base drift velocity
  var ex = new Float32Array(CAP), ey = new Float32Array(CAP);     // extra velocity from the mouse
  var rad = new Float32Array(CAP), twk = new Float32Array(CAP), phs = new Float32Array(CAP);
  var count = 0;

  var segCap = 4096;
  var seg = new Float32Array(segCap * 4);
  var segBucket = new Uint8Array(segCap);
  var segCount = 0;
  var bucketCount = new Uint32Array(BUCKETS);
  var bucketAlpha = new Float32Array(BUCKETS);
  for (var b = 0; b < BUCKETS; b++) bucketAlpha[b] = 0.9 * Math.pow((b + 0.5) / BUCKETS, 1.15);

  var mouseX = 0, mouseY = 0, mouseInside = false, mouseIdle = 999, mousePresence = 0;
  var time = 0;

  var sprite = document.createElement('canvas');
  var spriteCtx = sprite.getContext('2d');
  var spriteDirty = true;
  var lineStyle = cssRgb(settings.lineColor);

  // ---------------------------------------------------------------- particles
  function spawn(i, x, y) {
    px[i] = x;
    py[i] = y;
    var ang = Math.random() * Math.PI * 2;
    var sp = 8 + Math.random() * 24;
    bvx[i] = Math.cos(ang) * sp;
    bvy[i] = Math.sin(ang) * sp;
    ex[i] = 0;
    ey[i] = 0;
    var r = Math.random();
    rad[i] = 0.8 + 1.6 * r * r;
    twk[i] = 0.4 + Math.random() * 1.6;
    phs[i] = Math.random() * Math.PI * 2;
  }

  function setCount(n) {
    n = clamp(Math.round(n), 0, CAP);
    for (var i = count; i < n; i++) spawn(i, Math.random() * (W || window.innerWidth), Math.random() * (H || window.innerHeight));
    count = n;
  }

  function buildSprite() {
    spriteDirty = false;
    var s = Math.max(8, Math.ceil(SPRITE_R * 2 * dpr));
    if (sprite.width !== s) { sprite.width = s; sprite.height = s; }
    var c = settings.particleColor;
    var core = [c[0] * 0.5 + 0.5, c[1] * 0.5 + 0.5, c[2] * 0.5 + 0.5];
    var half = s / 2;
    var g = spriteCtx.createRadialGradient(half, half, 0, half, half, half);
    g.addColorStop(0, cssRgba(core, 1));
    g.addColorStop(0.1, cssRgba(c, 1));
    g.addColorStop(0.2, cssRgba(c, 0.45));
    g.addColorStop(0.45, cssRgba(c, 0.1));
    g.addColorStop(1, cssRgba(c, 0));
    spriteCtx.clearRect(0, 0, s, s);
    spriteCtx.fillStyle = g;
    spriteCtx.fillRect(0, 0, s, s);
  }

  function applyBackground() {
    var bg = settings.background;
    document.body.style.background =
      'radial-gradient(ellipse 120% 100% at 50% 40%, ' + cssRgb(bg, 1, 0.045) + ' 0%, ' +
      cssRgb(bg) + ' 55%, ' + cssRgb(bg, 0.6) + ' 100%)';
  }

  function resize() {
    sizeDirty = false;
    var nw = Math.max(1, window.innerWidth), nh = Math.max(1, window.innerHeight);
    var ndpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    if (W > 0 && H > 0 && (nw !== W || nh !== H)) {
      var sx = nw / W, sy = nh / H;
      for (var i = 0; i < count; i++) { px[i] *= sx; py[i] *= sy; }
    }
    if (ndpr !== dpr) spriteDirty = true;
    W = nw; H = nh; dpr = ndpr;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }

  // ---------------------------------------------------------------- simulation
  function update(dt) {
    var sp = settings.speed;
    var mode = settings.mouseMode;
    var influence = mouseInside ? mousePresence : 0;
    var R = Math.max(120, settings.linkDistance * 1.4);
    var R2 = R * R;
    var ring = R * 0.38;
    var damp = Math.exp(-dt * 2.2);
    var margin = 24;

    for (var i = 0; i < count; i++) {
      var x = px[i], y = py[i];
      if (influence > 0.001 && mode !== 'none') {
        var dx = x - mouseX, dy = y - mouseY;
        var d2 = dx * dx + dy * dy;
        if (d2 < R2 && d2 > 0.0001) {
          var d = Math.sqrt(d2);
          var nx = dx / d, ny = dy / d;
          var f = 1 - d / R;
          var ax, ay;
          if (mode === 'attract') {
            // pull towards a ring around the cursor, with a gentle swirl
            var pull = -1100 * f * (d - ring) / R;
            ax = nx * pull - ny * 260 * f;
            ay = ny * pull + nx * 260 * f;
          } else {
            var push = 1500 * f * f;
            ax = nx * push;
            ay = ny * push;
          }
          ex[i] += ax * influence * dt;
          ey[i] += ay * influence * dt;
        }
      }
      var evx = ex[i] * damp, evy = ey[i] * damp;
      var m2 = evx * evx + evy * evy;
      if (m2 > 360000) { var k = 600 / Math.sqrt(m2); evx *= k; evy *= k; }
      ex[i] = evx; ey[i] = evy;

      x += (bvx[i] * sp + evx) * dt;
      y += (bvy[i] * sp + evy) * dt;
      if (x < -margin) x += W + margin * 2; else if (x > W + margin) x -= W + margin * 2;
      if (y < -margin) y += H + margin * 2; else if (y > H + margin) y -= H + margin * 2;
      px[i] = x; py[i] = y;
    }
  }

  function addSeg(x1, y1, x2, y2, b) {
    if (segCount >= segCap) {
      var ncap = segCap * 2;
      var nseg = new Float32Array(ncap * 4); nseg.set(seg); seg = nseg;
      var nb = new Uint8Array(ncap); nb.set(segBucket); segBucket = nb;
      segCap = ncap;
    }
    var o = segCount * 4;
    seg[o] = x1; seg[o + 1] = y1; seg[o + 2] = x2; seg[o + 3] = y2;
    segBucket[segCount] = b;
    bucketCount[b]++;
    segCount++;
  }

  function buildLinks() {
    segCount = 0;
    for (var b = 0; b < BUCKETS; b++) bucketCount[b] = 0;
    var L = settings.linkDistance, L2 = L * L;
    for (var i = 0; i < count; i++) {
      var xi = px[i], yi = py[i];
      for (var j = i + 1; j < count; j++) {
        var dx = px[j] - xi;
        if (dx > L || dx < -L) continue;
        var dy = py[j] - yi;
        if (dy > L || dy < -L) continue;
        var d2 = dx * dx + dy * dy;
        if (d2 < L2) {
          var a = 1 - Math.sqrt(d2) / L;
          var bk = (a * BUCKETS) | 0;
          if (bk >= BUCKETS) bk = BUCKETS - 1;
          addSeg(xi, yi, px[j], py[j], bk);
        }
      }
    }
    // links to the cursor
    if (mouseInside && mousePresence > 0.05 && settings.mouseMode !== 'none') {
      var ML = L * 1.25, ML2 = ML * ML;
      for (var m = 0; m < count; m++) {
        var mx = px[m] - mouseX, my = py[m] - mouseY;
        var md2 = mx * mx + my * my;
        if (md2 < ML2) {
          var ma = (1 - Math.sqrt(md2) / ML) * mousePresence;
          var mb = (ma * BUCKETS) | 0;
          if (mb >= BUCKETS) mb = BUCKETS - 1;
          addSeg(mouseX, mouseY, px[m], py[m], mb);
        }
      }
    }
  }

  // ---------------------------------------------------------------- drawing
  function draw() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // links
    ctx.lineWidth = 1;
    ctx.lineCap = 'round';
    ctx.strokeStyle = lineStyle;
    for (var b = 0; b < BUCKETS; b++) {
      if (!bucketCount[b]) continue;
      ctx.globalAlpha = bucketAlpha[b];
      ctx.beginPath();
      for (var s = 0; s < segCount; s++) {
        if (segBucket[s] !== b) continue;
        var o = s * 4;
        ctx.moveTo(seg[o], seg[o + 1]);
        ctx.lineTo(seg[o + 2], seg[o + 3]);
      }
      ctx.stroke();
    }

    // particles
    for (var i = 0; i < count; i++) {
      var r = rad[i] * 7;
      ctx.globalAlpha = 0.68 + 0.32 * Math.sin(time * twk[i] + phs[i]);
      ctx.drawImage(sprite, px[i] - r, py[i] - r, r * 2, r * 2);
    }
    ctx.globalAlpha = 1;
  }

  function render(dt) {
    if (sizeDirty) resize();
    if (spriteDirty) buildSprite();
    time += dt;
    if (time > 1e6) time = 0;

    mouseIdle += dt;
    var targetPresence = mouseInside && mouseIdle < MOUSE_IDLE_FADE ? 1 : 0;
    mousePresence += (targetPresence - mousePresence) * (1 - Math.exp(-dt * (targetPresence ? 6 : 1.2)));

    update(dt);
    buildLinks();
    draw();
  }

  // ---------------------------------------------------------------- input
  window.addEventListener('mousemove', function (e) {
    mouseX = e.clientX;
    mouseY = e.clientY;
    mouseInside = true;
    mouseIdle = 0;
  });
  window.addEventListener('mousedown', function (e) {
    mouseX = e.clientX;
    mouseY = e.clientY;
    mouseInside = true;
    mouseIdle = 0;
  });
  window.addEventListener('mouseout', function (e) { if (!e.relatedTarget) mouseInside = false; });
  window.addEventListener('blur', function () { mouseIdle = MOUSE_IDLE_FADE; });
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
    render(dt);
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
      if (props.count) setCount(toNumber(props.count.value, settings.count));
      if (props.particlecolor) {
        settings.particleColor = toColor(props.particlecolor.value, settings.particleColor);
        spriteDirty = true;
      }
      if (props.linecolor) {
        settings.lineColor = toColor(props.linecolor.value, settings.lineColor);
        lineStyle = cssRgb(settings.lineColor);
      }
      if (props.linkdistance) settings.linkDistance = clamp(toNumber(props.linkdistance.value, settings.linkDistance), 10, 1000);
      if (props.speed) settings.speed = clamp(toNumber(props.speed.value, settings.speed), 0, 10);
      if (props.backgroundcolor) {
        settings.background = toColor(props.backgroundcolor.value, settings.background);
        applyBackground();
      }
      if (props.mousemode) {
        var m = String(props.mousemode.value);
        settings.mouseMode = (m === 'attract' || m === 'none') ? m : 'repel';
      }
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
  applyBackground();
  buildSprite();
  startLoop();
})();
