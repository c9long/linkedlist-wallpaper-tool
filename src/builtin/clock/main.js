/*
 * Minimal Clock — large clock + date (DOM text, crisp at any resolution) over a
 * slowly drifting soft gradient (WebGL1 at the screen's resolution up to 4K, capped
 * at 30 fps, since the background is extremely soft and slow). Text updates once per
 * second, aligned to the wall-clock second boundary.
 */
(function () {
  'use strict';

  var T_WRAP = 180;        // background animation period (seamless)
  var MAX_DPR = 3;         // full sharpness on 4K laptop panels at up to 300% scaling
  var MAX_PIXELS = 3840 * 2400; // 4K (and 16:10 4K panels) at full resolution; bigger canvases scale down
  var BG_MAX_FPS = 30;

  // Defaults (must match project.json).
  var settings = {
    use24h: true,
    showSeconds: false,
    showDate: true,
    textColor: [1, 1, 1],
    colorA: [0.12, 0.15, 0.38],
    colorB: [0.66, 0.33, 0.52],
    fontWeight: 'light',
    size: 1,
    position: 'center'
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
  function cssRgb(c) {
    return 'rgb(' + Math.round(c[0] * 255) + ',' + Math.round(c[1] * 255) + ',' + Math.round(c[2] * 255) + ')';
  }
  function pad(n) { return n < 10 ? '0' + n : String(n); }

  // ---------------------------------------------------------------- DOM / clock
  var wrap = document.getElementById('wrap');
  var block = document.getElementById('block');
  var hmEl = document.getElementById('hm');
  var secEl = document.getElementById('sec');
  var ampmEl = document.getElementById('ampm');
  var dateEl = document.getElementById('date');

  var lastHM = null, lastSec = null, lastAP = null, lastDate = null;
  var dateFmt = null;
  var clockTimer = 0;

  function getDateFormat() {
    if (!dateFmt && typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
      try {
        dateFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
      } catch (e) {
        dateFmt = null;
      }
    }
    return dateFmt;
  }

  function updateClock() {
    var d = new Date();
    var h = d.getHours(), m = d.getMinutes(), s = d.getSeconds();
    var hm, ap = '';
    if (settings.use24h) {
      hm = pad(h) + ':' + pad(m);
    } else {
      ap = h < 12 ? 'AM' : 'PM';
      hm = (h % 12 || 12) + ':' + pad(m);
    }
    var sec = settings.showSeconds ? ':' + pad(s) : '';
    if (hm !== lastHM) { hmEl.textContent = hm; lastHM = hm; }
    if (sec !== lastSec) { secEl.textContent = sec; lastSec = sec; }
    if (ap !== lastAP) { ampmEl.textContent = ap; lastAP = ap; }
    if (settings.showDate) {
      var fmt = getDateFormat();
      var ds = fmt ? fmt.format(d) : d.toDateString();
      if (ds !== lastDate) { dateEl.textContent = ds; lastDate = ds; }
    }
  }

  function tick() {
    clockTimer = 0;
    updateClock();
    if (!paused) clockTimer = setTimeout(tick, 1000 - (Date.now() % 1000) + 15);
  }

  function applyLayout() {
    wrap.className = 'pos-' + settings.position + ' w-' + settings.fontWeight;
    wrap.style.setProperty('--size', String(settings.size));
    wrap.style.color = cssRgb(settings.textColor);
    dateEl.style.display = settings.showDate ? '' : 'none';
    lastHM = lastSec = lastAP = lastDate = null;
    updateClock();
  }

  // ---------------------------------------------------------------- background (WebGL)
  var VERT = [
    'attribute vec2 aPos;',
    'void main() { gl_Position = vec4(aPos, 0.0, 1.0); }'
  ].join('\n');

  var FRAG = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 uRes;
uniform float uTime;
uniform vec3 uA;
uniform vec3 uB;

const float T = ${T_WRAP.toFixed(1)};
const float TAU = 6.28318530718;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float asp = uRes.x / uRes.y;
  vec2 p = vec2(uv.x * asp, uv.y);
  float ph = uTime * (TAU / T);
  vec3 A = uA * uA;
  vec3 B = uB * uB;

  // slowly turning diagonal base gradient
  float ang = 0.75 + 0.35 * sin(ph);
  vec2 dir = vec2(cos(ang), sin(ang));
  float g = dot(uv - 0.5, dir) + 0.5;

  // drifting soft blobs
  vec2 b1 = vec2((0.28 + 0.14 * sin(ph * 2.0 + 1.0)) * asp, 0.68 + 0.14 * cos(ph * 3.0));
  vec2 b2 = vec2((0.72 + 0.16 * cos(ph * 2.0 + 0.5)) * asp, 0.32 + 0.16 * sin(ph + 2.0));
  vec2 b3 = vec2((0.5 + 0.28 * sin(ph + 4.0)) * asp, 0.5 + 0.22 * sin(ph * 2.0 + 0.7));
  float w1 = exp(-dot(p - b1, p - b1) * 3.5);
  float w2 = exp(-dot(p - b2, p - b2) * 3.5);
  float w3 = exp(-dot(p - b3, p - b3) * 2.5);

  g = clamp(g + 0.4 * w2 - 0.4 * w1, 0.0, 1.0);
  vec3 col = mix(A, B, smoothstep(0.0, 1.0, g));
  col += (A + B) * (0.22 * w3);

  vec2 vc = uv - 0.5;
  col *= 1.0 - 0.45 * dot(vc, vc);
  col = sqrt(col);
  col += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}
`;

  var canvas = document.getElementById('bg');
  var gl = null, prog = null, vbo = null, U = {};
  var glReady = false;
  var sizeDirty = true;

  function cssFallback() {
    canvas.style.display = 'none';
    document.body.style.background = 'linear-gradient(135deg, ' + cssRgb(settings.colorA) + ', ' + cssRgb(settings.colorB) + ')';
  }

  function compileShader(type, src, label) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      console.error('[clock] ' + label + ' shader compile error:\n' + gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function initGL() {
    glReady = false;
    if (!gl) {
      var opts = { alpha: false, antialias: false, depth: false, stencil: false,
        premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'low-power' };
      gl = canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
      if (!gl) {
        console.error('[clock] WebGL is not available, using a CSS gradient.');
        return false;
      }
    }
    var vs = compileShader(gl.VERTEX_SHADER, VERT, 'vertex');
    var fs = compileShader(gl.FRAGMENT_SHADER, FRAG, 'fragment');
    if (!vs || !fs) return false;
    prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) {
      console.error('[clock] program link error:\n' + gl.getProgramInfoLog(prog));
      return false;
    }
    gl.useProgram(prog);
    U.res = gl.getUniformLocation(prog, 'uRes');
    U.time = gl.getUniformLocation(prog, 'uTime');
    U.a = gl.getUniformLocation(prog, 'uA');
    U.b = gl.getUniformLocation(prog, 'uB');

    vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    canvas.style.display = '';
    document.body.style.background = '#000';
    sizeDirty = true;
    glReady = true;
    return true;
  }

  canvas.addEventListener('webglcontextlost', function (e) {
    e.preventDefault();
    glReady = false;
    stopLoop();
    cssFallback();
  }, false);

  canvas.addEventListener('webglcontextrestored', function () {
    if (initGL() && !paused) startLoop();
  }, false);

  function resize() {
    sizeDirty = false;
    var dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    var w = Math.max(1, Math.round(window.innerWidth * dpr));
    var h = Math.max(1, Math.round(window.innerHeight * dpr));
    if (w * h > MAX_PIXELS) {
      var s = Math.sqrt(MAX_PIXELS / (w * h));
      w = Math.max(1, Math.floor(w * s));
      h = Math.max(1, Math.floor(h * s));
    }
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
  }

  window.addEventListener('resize', function () { sizeDirty = true; });

  var animTime = 20;

  function render(dt) {
    if (!glReady) return;
    if (sizeDirty) resize();
    animTime += dt;
    while (animTime >= T_WRAP) animTime -= T_WRAP;
    var a = settings.colorA, b = settings.colorB;
    gl.uniform2f(U.res, canvas.width, canvas.height);
    gl.uniform1f(U.time, animTime);
    gl.uniform3f(U.a, a[0], a[1], a[2]);
    gl.uniform3f(U.b, b[0], b[1], b[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ---------------------------------------------------------------- loop
  var paused = false;
  var rafId = 0;
  var fpsLimit = 0;
  var lastDrawAt = 0;
  var lastTime = 0;

  function frame(now) {
    rafId = requestAnimationFrame(frame);
    var fps = fpsLimit > 0 ? Math.min(fpsLimit, BG_MAX_FPS) : BG_MAX_FPS;
    // Wait for the first refresh after a whole interval since the last frame drawn: frames stay evenly
    // spaced (every 3rd refresh at 165 Hz for 60 fps). A fixed 60 fps schedule mixes 2- and 3-refresh frames and stutters.
    if (lastDrawAt && now - lastDrawAt < 1000 / fps - 2) return;
    lastDrawAt = now;
    var dt = lastTime ? (now - lastTime) / 1000 : 0;
    lastTime = now;
    if (dt > 0.25) dt = 0.25;
    if (dt < 0) dt = 0;
    render(dt);
  }

  function startLoop() {
    if (rafId || !glReady) return;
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
      if (props.use24h) settings.use24h = toBool(props.use24h.value);
      if (props.showseconds) settings.showSeconds = toBool(props.showseconds.value);
      if (props.showdate) settings.showDate = toBool(props.showdate.value);
      if (props.textcolor) settings.textColor = toColor(props.textcolor.value, settings.textColor);
      if (props.gradienta) settings.colorA = toColor(props.gradienta.value, settings.colorA);
      if (props.gradientb) settings.colorB = toColor(props.gradientb.value, settings.colorB);
      if (props.fontweight) {
        var w = String(props.fontweight.value);
        settings.fontWeight = (w === 'regular' || w === 'bold') ? w : 'light';
      }
      if (props.clocksize) settings.size = clamp(toNumber(props.clocksize.value, settings.size), 0.2, 4);
      if (props.position) {
        var p = String(props.position.value);
        settings.position = (p === 'bottomleft' || p === 'bottomright' || p === 'topleft') ? p : 'center';
      }
      applyLayout();
      if (!glReady) cssFallback();
    },
    applyGeneralProperties: function (props) {
      if (props && props.fps !== undefined) {
        var f = Number(props.fps);
        fpsLimit = isFinite(f) && f > 0 ? f : 0;
        lastDrawAt = 0;
      }
    },
    setPaused: function (isPaused) {
      var was = paused;
      paused = !!isPaused;
      if (paused) {
        stopLoop();
        if (clockTimer) { clearTimeout(clockTimer); clockTimer = 0; }
      } else if (was) {
        startLoop();
        tick();
      }
    }
  };

  // ---------------------------------------------------------------- start
  applyLayout();
  if (initGL()) startLoop();
  else cssFallback();
  tick();
  requestAnimationFrame(function () { block.className = 'ready'; });
})();
