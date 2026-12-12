/*
 * Liquid Gradient — animated four-color mesh gradient with a liquid domain warp
 * and optional animated film grain. WebGL1, single full-screen triangle.
 *
 * The animation clock wraps every T_WRAP seconds; all motion in the shader uses
 * integer harmonics of 2*pi/T_WRAP, so the wrap is seamless.
 */
(function () {
  'use strict';

  var T_WRAP = 600;
  var MAX_DPR = 3; // full sharpness on 4K laptop panels at up to 300% scaling
  var MAX_PIXELS = 3840 * 2400; // 4K (and 16:10 4K panels) at full resolution; bigger canvases scale down

  // Defaults (must match project.json).
  var settings = {
    colors: [
      [0.07, 0.09, 0.32],
      [0.47, 0.22, 0.78],
      [0.96, 0.42, 0.6],
      [1.0, 0.74, 0.5]
    ],
    speed: 1,
    scale: 1,
    grain: 0.3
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

  // ---------------------------------------------------------------- shaders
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
uniform float uScale;
uniform float uGrain;
uniform float uSeed;
uniform vec3 uC0;
uniform vec3 uC1;
uniform vec3 uC2;
uniform vec3 uC3;

const float T = ${T_WRAP.toFixed(1)};
const float TAU = 6.28318530718;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float weight(vec2 q, vec2 a) {
  vec2 d = q - a;
  return 1.0 / (pow(dot(d, d), 1.2) + 0.0002);
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 uv = frag / uRes;
  float m = min(uRes.x, uRes.y);
  vec2 p = (frag - 0.5 * uRes) / m;
  vec2 hs = 0.5 * uRes / m;            // half extents of the screen in p units
  float ph = uTime * (TAU / T);

  // liquid domain warp (feature size controlled by uScale)
  float s = 1.5 / uScale;
  vec2 q = p * s;
  for (int i = 1; i < 5; i++) {
    float fi = float(i);
    q.x += (0.85 / fi) * sin(fi * 1.5 * q.y + ph * (9.0 + 4.0 * fi) + fi * 1.3);
    q.y += (0.75 / fi) * cos(fi * 1.3 * q.x + ph * (7.0 + 5.0 * fi) + fi * 2.7);
  }
  q /= s;

  // four drifting color anchors spread over the screen
  vec2 a0 = vec2(-0.6 * hs.x, 0.5 * hs.y) + vec2(0.3 * hs.x * sin(ph * 11.0 + 0.4), 0.35 * hs.y * cos(ph * 9.0 + 1.1));
  vec2 a1 = vec2(0.6 * hs.x, 0.55 * hs.y) + vec2(0.3 * hs.x * cos(ph * 8.0 + 2.0), 0.35 * hs.y * sin(ph * 12.0 + 0.3));
  vec2 a2 = vec2(-0.5 * hs.x, -0.55 * hs.y) + vec2(0.3 * hs.x * cos(ph * 10.0 + 4.0), 0.35 * hs.y * sin(ph * 7.0 + 2.2));
  vec2 a3 = vec2(0.55 * hs.x, -0.5 * hs.y) + vec2(0.3 * hs.x * sin(ph * 9.0 + 5.1), 0.35 * hs.y * cos(ph * 11.0 + 3.3));

  float w0 = weight(q, a0);
  float w1 = weight(q, a1);
  float w2 = weight(q, a2);
  float w3 = weight(q, a3);

  // blend in (approximately) linear light, then back to display space
  vec3 col = (uC0 * uC0 * w0 + uC1 * uC1 * w1 + uC2 * uC2 * w2 + uC3 * uC3 * w3) / (w0 + w1 + w2 + w3);
  col = sqrt(col);

  // silky sheen following the flow
  float sh = 0.5 + 0.5 * sin(dot(q * s, vec2(1.7, -1.3)) + ph * 13.0);
  col *= 0.92 + 0.14 * sh * sh;

  // soft vignette
  vec2 vc = uv - 0.5;
  col *= 1.0 - 0.28 * dot(vc, vc);

  // animated film grain + dither
  float g = hash12(frag + uSeed * vec2(97.13, 61.71));
  col += (g - 0.5) * (uGrain * 0.14);
  col += (hash12(frag * 1.37 + 3.1) - 0.5) / 255.0;

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

  // ---------------------------------------------------------------- WebGL
  var canvas = document.getElementById('c');
  var gl = null, prog = null, vbo = null, U = {};
  var glReady = false;
  var sizeDirty = true;

  function compileShader(type, src, label) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      console.error('[gradient] ' + label + ' shader compile error:\n' + gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function fallbackBackground() {
    var c = settings.colors;
    function css(x) { return 'rgb(' + Math.round(x[0] * 255) + ',' + Math.round(x[1] * 255) + ',' + Math.round(x[2] * 255) + ')'; }
    document.body.style.background = 'linear-gradient(135deg, ' + css(c[0]) + ', ' + css(c[1]) + ', ' + css(c[2]) + ', ' + css(c[3]) + ')';
  }

  function initGL() {
    glReady = false;
    if (!gl) {
      var opts = { alpha: false, antialias: false, depth: false, stencil: false,
        premultipliedAlpha: false, preserveDrawingBuffer: false };
      gl = canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
      if (!gl) {
        console.error('[gradient] WebGL is not available.');
        fallbackBackground();
        return false;
      }
    }
    var vs = compileShader(gl.VERTEX_SHADER, VERT, 'vertex');
    var fs = compileShader(gl.FRAGMENT_SHADER, FRAG, 'fragment');
    if (!vs || !fs) { fallbackBackground(); return false; }
    prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) {
      console.error('[gradient] program link error:\n' + gl.getProgramInfoLog(prog));
      fallbackBackground();
      return false;
    }
    gl.useProgram(prog);

    U.res = gl.getUniformLocation(prog, 'uRes');
    U.time = gl.getUniformLocation(prog, 'uTime');
    U.scale = gl.getUniformLocation(prog, 'uScale');
    U.grain = gl.getUniformLocation(prog, 'uGrain');
    U.seed = gl.getUniformLocation(prog, 'uSeed');
    U.c = [
      gl.getUniformLocation(prog, 'uC0'),
      gl.getUniformLocation(prog, 'uC1'),
      gl.getUniformLocation(prog, 'uC2'),
      gl.getUniformLocation(prog, 'uC3')
    ];

    vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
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
    gl.viewport(0, 0, w, h);
  }

  window.addEventListener('resize', function () { sizeDirty = true; });

  // ---------------------------------------------------------------- render
  var animTime = 40;

  function render(dt) {
    if (!glReady) return;
    if (sizeDirty) resize();
    animTime += dt * settings.speed;
    while (animTime >= T_WRAP) animTime -= T_WRAP;

    gl.uniform2f(U.res, canvas.width, canvas.height);
    gl.uniform1f(U.time, animTime);
    gl.uniform1f(U.scale, settings.scale);
    gl.uniform1f(U.grain, settings.grain);
    gl.uniform1f(U.seed, Math.random() * 100);
    for (var i = 0; i < 4; i++) {
      var c = settings.colors[i];
      gl.uniform3f(U.c[i], c[0], c[1], c[2]);
    }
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
  var COLOR_KEYS = ['color1', 'color2', 'color3', 'color4'];

  window.wallpaperPropertyListener = {
    applyUserProperties: function (props) {
      if (!props) return;
      for (var i = 0; i < 4; i++) {
        var k = COLOR_KEYS[i];
        if (props[k]) settings.colors[i] = toColor(props[k].value, settings.colors[i]);
      }
      if (props.speed) settings.speed = clamp(toNumber(props.speed.value, settings.speed), 0, 10);
      if (props.scale) settings.scale = clamp(toNumber(props.scale.value, settings.scale), 0.1, 10);
      if (props.grain) settings.grain = clamp(toNumber(props.grain.value, settings.grain), 0, 1);
      if (!glReady) fallbackBackground();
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
