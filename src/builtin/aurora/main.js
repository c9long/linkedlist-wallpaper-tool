/*
 * Aurora Night — flowing aurora curtains over a starry night sky.
 *
 * WebGL1, two passes per frame:
 *   1) A tiny "params" pass renders into a 1024x5 RGBA8 texture everything that
 *      only depends on the horizontal position: curtain height, brightness
 *      patches and the vertical ray pattern for 4 layers, plus both mountain
 *      ridgelines. All of the expensive noise work lives here.
 *   2) A full-screen pass shades sky, stars, aurora and mountains by sampling
 *      that texture. It is cheap per pixel, so it runs at native resolution and
 *      the stars stay crisp even at 4K.
 *
 * The animation clock wraps every T_WRAP seconds; every time-dependent noise in
 * the shader is periodic in T_WRAP, so the wrap is seamless and float precision
 * never degrades no matter how long the wallpaper runs.
 */
(function () {
  'use strict';

  var T_WRAP = 1000;
  var TWINKLE_WRAP = 100;
  var PARAM_W = 1024;
  var PARAM_H = 5;
  var MAX_DPR = 3; // full sharpness on 4K laptop panels at up to 300% scaling
  var MAX_PIXELS = 3840 * 2400; // 4K (and 16:10 4K panels) at full resolution; bigger canvases scale down

  // Defaults (must match project.json).
  var settings = {
    primary: [0.2, 1.0, 0.6],
    secondary: [0.55, 0.3, 1.0],
    speed: 1,
    intensity: 1,
    showStars: true,
    starDensity: 0.5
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

  // ---------------------------------------------------------------- shaders
  var PRECISION = [
    '#ifdef GL_FRAGMENT_PRECISION_HIGH',
    'precision highp float;',
    '#else',
    'precision mediump float;',
    '#endif',
    ''
  ].join('\n');

  var VERT = [
    'attribute vec2 aPos;',
    'void main() { gl_Position = vec4(aPos, 0.0, 1.0); }'
  ].join('\n');

  var HASH = `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
`;

  // Pass 1: per-column parameters.
  // Rows 0..3: aurora layers  -> (height hi, height lo, patch, rays)
  // Row  4   : mountains      -> (far hi, far lo, near hi, near lo)
  var FRAG_PARAMS = PRECISION + `
uniform float uTime;
uniform float uAspect;
uniform vec2 uSize;

const float T = ${T_WRAP.toFixed(1)};
const float TAU = 6.28318530718;
` + HASH + `
// Value noise, periodic along y with integer period 'per'.
float vnoise(vec2 p, float per) {
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  float y0 = mod(i.y, per);
  float y1 = mod(i.y + 1.0, per);
  float a = hash12(vec2(i.x, y0));
  float b = hash12(vec2(i.x + 1.0, y0));
  float c = hash12(vec2(i.x, y1));
  float d = hash12(vec2(i.x + 1.0, y1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// fbm over x that evolves with time; seamless when uTime wraps at T
// (requires rate * T to be an integer).
float fbmT(float x, float rate, float seed) {
  float s = 0.0;
  float amp = 0.5;
  float per = floor(rate * T + 0.5);
  float ty = uTime * rate + seed;
  for (int k = 0; k < 4; k++) {
    s += amp * vnoise(vec2(x, ty), per);
    x = x * 2.03 + 11.7;
    ty *= 2.0;
    per *= 2.0;
    amp *= 0.5;
  }
  return s / 0.9375;
}

// Static 1D fbm / ridged fbm for the mountains.
float fbmS(float x, float seed) {
  float s = 0.0;
  float amp = 0.5;
  for (int k = 0; k < 5; k++) {
    s += amp * vnoise(vec2(x, seed + float(k) * 7.0), 4096.0);
    x = x * 2.07 + 5.3;
    amp *= 0.5;
  }
  return s / 0.96875;
}

float ridgeS(float x, float seed) {
  float s = 0.0;
  float amp = 0.55;
  for (int k = 0; k < 5; k++) {
    float n = vnoise(vec2(x, seed + float(k) * 7.0), 4096.0);
    n = 1.0 - abs(n * 2.0 - 1.0);
    s += amp * n * n;
    x = x * 2.1 + 3.1;
    amp *= 0.48;
  }
  return s;
}

// Encode v in [0,1] into two 8-bit channels. Decoding (hi + lo / 255) is linear,
// so hardware bilinear filtering of the pair stays correct.
vec2 enc16(float v) {
  v = clamp(v, 0.0, 1.0) * 255.0;
  float hi = floor(v);
  return vec2(hi / 255.0, v - hi);
}

void main() {
  float u = gl_FragCoord.x / uSize.x;
  float row = floor(gl_FragCoord.y);
  float px = (u - 0.5) * uAspect;
  float ph = uTime * (TAU / T);

  if (row < 3.5) {
    float fi = row;
    float x = px * (0.62 + 0.1 * fi) + fi * 3.71;
    float h = 0.36 + 0.08 * fi + 0.6 * (fbmT(x * 0.85, 0.02, 3.0 + fi * 11.0) - 0.5);
    h += 0.035 * sin(px * (2.5 + fi) - ph * (40.0 + 10.0 * fi) + fi * 1.7);
    float patchy = smoothstep(0.42, 0.6, fbmT(x * 0.55 + 40.0, 0.03, 7.0 + fi * 5.0));
    float sway = fbmT(x * 1.7 + 9.0, 0.05, 1.0 + fi * 7.0);
    float rx = x * 26.0 + sway * 9.0;
    float r1 = vnoise(vec2(rx, uTime * 0.22 + fi * 9.0), 220.0);
    float r2 = vnoise(vec2(rx * 2.7 + 3.0, uTime * 0.4 + fi * 4.0), 400.0);
    float rays = 0.12 + 1.45 * r1 * r1 * r1 + 0.5 * r2 * r2;
    gl_FragColor = vec4(enc16((h - 0.05) / 0.9), patchy, rays / 2.1);
  } else {
    float m1 = 0.11 + 0.2 * ridgeS(px * 1.15 + 4.0, 3.0);
    float m2 = 0.055 + 0.1 * fbmS(px * 1.8 + 21.0, 41.0);
    gl_FragColor = vec4(enc16(m1 / 0.5), enc16(m2 / 0.5));
  }
}
`;

  // Pass 2: full-screen shading.
  var FRAG_MAIN = PRECISION + `
uniform sampler2D uParams;
uniform vec2 uRes;
uniform float uTwinkle;
uniform vec3 uC1;
uniform vec3 uC2;
uniform float uIntensity;
uniform float uStars;
uniform float uDensity;
` + HASH + `
float dec16(vec2 v) { return v.x + v.y / 255.0; }

vec3 starField(vec2 frag) {
  float cell = max(uRes.y / 115.0, 3.0);
  vec2 g = frag / cell;
  vec2 id = floor(g);
  float h = hash12(id + 71.3);
  if (h > uDensity * 0.3) return vec3(0.0);
  vec2 pos = 0.5 + (vec2(hash12(id + 13.1), hash12(id + 29.7)) - 0.5) * 0.6;
  vec2 dv = (g - id - pos) * cell;
  float mag = hash12(id + 47.9);
  float scale = max(uRes.y / 1080.0, 0.6);
  float r = (0.55 + 1.3 * mag * mag * mag) * scale;
  float core = exp(-dot(dv, dv) / (r * r));
  float bright = 0.22 + 0.9 * pow(mag, 5.0);
  float n = floor(6.0 + 20.0 * hash12(id + 5.5));
  float tw = 0.72 + 0.28 * sin(uTwinkle * n + h * 61.0);
  vec3 tint = mix(vec3(0.72, 0.82, 1.0), vec3(1.0, 0.9, 0.78), hash12(id + 91.1));
  return tint * (core * bright * tw);
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 uv = frag / uRes;

  // night sky
  vec3 col = mix(vec3(0.018, 0.04, 0.085), vec3(0.003, 0.006, 0.022), smoothstep(0.05, 0.95, uv.y));
  col += mix(uC1, uC2, 0.25) * (0.03 * uIntensity) * exp(-max(uv.y - 0.12, 0.0) * 7.0);
  col += mix(uC1, uC2, uv.y) * (0.018 * uIntensity) * smoothstep(0.15, 0.6, uv.y);

  // aurora curtains
  vec3 aur = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    vec4 L = texture2D(uParams, vec2(uv.x, (fi + 0.5) / 5.0));
    float h = 0.05 + 0.9 * dec16(L.rg);
    float d = uv.y - h;
    float rays = L.a * 2.1;
    rays = mix(rays, 0.5, smoothstep(0.1, 0.5, d) * 0.25);
    float edge = exp(min(d, 0.0) * 60.0);
    float up = exp(-max(d, 0.0) * (3.8 - fi * 0.5));
    float core = exp(-abs(d) * 38.0);
    float a = edge * (up * 0.45 + core * 0.95) * rays * L.b;
    vec3 c = mix(uC1, uC2, smoothstep(0.02, 0.24, d));
    c += vec3(0.35) * core * core;
    aur += c * a * (1.0 - fi * 0.14);
  }
  aur *= smoothstep(0.06, 0.3, uv.y) * (0.85 * uIntensity);

  // stars (dimmed near the horizon and behind bright aurora)
  if (uStars > 0.5 && uDensity > 0.001) {
    vec3 s = starField(frag);
    float al = dot(aur, vec3(0.3, 0.5, 0.2));
    s *= smoothstep(0.1, 0.42, uv.y) * (1.0 - clamp(al * 1.6, 0.0, 0.85));
    col += s;
  }
  col += aur;

  // mountains
  float px = 1.0 / uRes.y;
  vec4 M = texture2D(uParams, vec2(uv.x, 4.5 / 5.0));
  float m1 = dec16(M.rg) * 0.5;
  float m2 = dec16(M.ba) * 0.5;

  float far = 1.0 - smoothstep(m1 - px, m1 + px, uv.y);
  vec3 farCol = vec3(0.008, 0.015, 0.032) + mix(uC1, uC2, 0.3) * (0.015 * uIntensity);
  farCol = mix(farCol, vec3(0.016, 0.032, 0.058), smoothstep(m1, 0.0, uv.y) * 0.5);
  col = mix(col, farCol, far);
  float rim = exp(-max(m1 - uv.y, 0.0) * 90.0) * far;
  col += uC1 * (rim * 0.05 * uIntensity);

  float nearM = 1.0 - smoothstep(m2 - px, m2 + px, uv.y);
  col = mix(col, vec3(0.002, 0.004, 0.009), nearM);

  // soft tonemap + dither against banding in the dark gradients
  col = 1.0 - exp(-col * 1.25);
  col += (hash12(frag + 0.5) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}
`;

  // ---------------------------------------------------------------- WebGL
  var canvas = document.getElementById('c');
  var gl = null;
  var progParams = null, progMain = null;
  var vbo = null, paramTex = null, fbo = null;
  var uP = {}, uM = {};
  var glReady = false;
  var sizeDirty = true;

  function compileShader(type, src, label) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      console.error('[aurora] ' + label + ' shader compile error:\n' + gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function createProgram(fsSrc, label) {
    var vs = compileShader(gl.VERTEX_SHADER, VERT, label + ' vertex');
    var fs = compileShader(gl.FRAGMENT_SHADER, fsSrc, label + ' fragment');
    if (!vs || !fs) return null;
    var p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
      console.error('[aurora] ' + label + ' program link error:\n' + gl.getProgramInfoLog(p));
      gl.deleteProgram(p);
      return null;
    }
    return p;
  }

  function fallbackBackground() {
    document.body.style.background = 'linear-gradient(to top, #050b16 0%, #0b2a2a 35%, #02040c 100%)';
  }

  function initGL() {
    glReady = false;
    if (!gl) {
      var opts = { alpha: false, antialias: false, depth: false, stencil: false,
        premultipliedAlpha: false, preserveDrawingBuffer: false };
      gl = canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
      if (!gl) {
        console.error('[aurora] WebGL is not available.');
        fallbackBackground();
        return false;
      }
    }

    progParams = createProgram(FRAG_PARAMS, 'params');
    progMain = createProgram(FRAG_MAIN, 'main');
    if (!progParams || !progMain) { fallbackBackground(); return false; }

    uP.time = gl.getUniformLocation(progParams, 'uTime');
    uP.aspect = gl.getUniformLocation(progParams, 'uAspect');
    uP.size = gl.getUniformLocation(progParams, 'uSize');

    uM.params = gl.getUniformLocation(progMain, 'uParams');
    uM.res = gl.getUniformLocation(progMain, 'uRes');
    uM.twinkle = gl.getUniformLocation(progMain, 'uTwinkle');
    uM.c1 = gl.getUniformLocation(progMain, 'uC1');
    uM.c2 = gl.getUniformLocation(progMain, 'uC2');
    uM.intensity = gl.getUniformLocation(progMain, 'uIntensity');
    uM.stars = gl.getUniformLocation(progMain, 'uStars');
    uM.density = gl.getUniformLocation(progMain, 'uDensity');

    // single full-screen triangle
    vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // params render target
    paramTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, paramTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, PARAM_W, PARAM_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, paramTex, 0);
    var status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) {
      console.error('[aurora] framebuffer incomplete: 0x' + status.toString(16));
      fallbackBackground();
      return false;
    }

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    document.body.style.background = '#000';
    sizeDirty = true;
    glReady = true;
    return true;
  }

  canvas.addEventListener('webglcontextlost', function (e) {
    e.preventDefault();
    glReady = false;
    stopLoop();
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
  }

  window.addEventListener('resize', function () { sizeDirty = true; });

  // ---------------------------------------------------------------- render
  var animTime = 137;      // start a little into the animation
  var twinkleTime = 0;

  function render(dt) {
    if (!glReady) return;
    if (sizeDirty) resize();

    animTime += dt * settings.speed;
    while (animTime >= T_WRAP) animTime -= T_WRAP;
    twinkleTime += dt;
    while (twinkleTime >= TWINKLE_WRAP) twinkleTime -= TWINKLE_WRAP;

    // pass 1: params
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, PARAM_W, PARAM_H);
    gl.useProgram(progParams);
    gl.uniform1f(uP.time, animTime);
    gl.uniform1f(uP.aspect, canvas.width / canvas.height);
    gl.uniform2f(uP.size, PARAM_W, PARAM_H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // pass 2: screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(progMain);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, paramTex);
    gl.uniform1i(uM.params, 0);
    gl.uniform2f(uM.res, canvas.width, canvas.height);
    gl.uniform1f(uM.twinkle, twinkleTime / TWINKLE_WRAP * 6.283185307179586);
    var a = settings.primary, b = settings.secondary;
    gl.uniform3f(uM.c1, a[0], a[1], a[2]);
    gl.uniform3f(uM.c2, b[0], b[1], b[2]);
    gl.uniform1f(uM.intensity, settings.intensity);
    gl.uniform1f(uM.stars, settings.showStars ? 1 : 0);
    gl.uniform1f(uM.density, settings.starDensity);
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
    if (fpsLimit > 0) {
      // Wait for the first refresh after a whole interval since the last frame drawn: frames stay evenly
      // spaced (every 3rd refresh at 165 Hz for 60 fps). A fixed 60 fps schedule mixes 2- and 3-refresh frames and stutters.
      if (lastDrawAt && now - lastDrawAt < 1000 / fpsLimit - 2) return;
      lastDrawAt = now;
    }
    var dt = lastTime ? (now - lastTime) / 1000 : 0;
    lastTime = now;
    if (dt > 0.25) dt = 0.25;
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
      if (props.primarycolor) settings.primary = toColor(props.primarycolor.value, settings.primary);
      if (props.secondarycolor) settings.secondary = toColor(props.secondarycolor.value, settings.secondary);
      if (props.speed) settings.speed = clamp(toNumber(props.speed.value, settings.speed), 0, 10);
      if (props.intensity) settings.intensity = clamp(toNumber(props.intensity.value, settings.intensity), 0, 5);
      if (props.showstars) settings.showStars = toBool(props.showstars.value);
      if (props.stardensity) settings.starDensity = clamp(toNumber(props.stardensity.value, settings.starDensity), 0, 1);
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
      else if (glReady) startLoop();
    }
  };

  if (initGL()) startLoop();
})();
