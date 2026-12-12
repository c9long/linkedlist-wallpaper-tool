/*
 * Code Rain — columns of falling glyphs with bright heads and fading trails.
 *
 * WebGL2: glyphs are pre-rendered once into an atlas texture (system fonts,
 * exact device-pixel cell size so sampling is 1:1 and crisp). The CPU only
 * advances two "drops" per column and uploads them as a tiny float texture
 * (cols x 2). The fragment shader resolves glyph, trail fade, head highlight and
 * head glow per pixel, so the cost is independent of how many glyphs are lit.
 *
 * If WebGL2 is unavailable, a simple Canvas 2D fallback is used.
 */
(function () {
  'use strict';

  var MAX_DPR = 3; // full sharpness on 4K laptop panels at up to 300% scaling
  var DROPS = 2;            // drops per column
  var ATLAS_COLS = 16;
  var GLYPH_WRAP = 1000;

  // Defaults (must match project.json).
  var settings = {
    color: [0.3, 1.0, 0.5],
    background: [0.0, 0.02, 0.01],
    speed: 1,
    fontSize: 18,
    density: 0.6,
    headGlow: true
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

  // Half-width katakana, digits and a few latin letters / symbols.
  var GLYPHS = (function () {
    var list = [];
    for (var cp = 0xFF66; cp <= 0xFF9D; cp++) list.push(String.fromCharCode(cp));
    var extra = '0123456789ABCDEFHKLMNPRTXZ=+-*<>:';
    for (var i = 0; i < extra.length; i++) list.push(extra.charAt(i));
    return list;
  })();

  var JP_FONT = '"MS Gothic", "Yu Gothic", "Meiryo", "Noto Sans Mono CJK JP", "Noto Sans JP", monospace';
  var LATIN_FONT = 'Consolas, "Cascadia Mono", "Courier New", monospace';

  // ---------------------------------------------------------------- shaders
  var VERT = [
    '#version 300 es',
    'in vec2 aPos;',
    'void main() { gl_Position = vec4(aPos, 0.0, 1.0); }'
  ].join('\n');

  var FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uAtlas;
uniform sampler2D uDrops;
uniform vec2 uRes;
uniform vec2 uCell;
uniform vec2 uGrid;
uniform float uGlyphCount;
uniform float uTime;
uniform vec3 uColor;
uniform vec3 uBg;
uniform float uGlow;
uniform int uCols;

out vec4 outColor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);   // top-left origin
  vec2 cell = floor(fc / uCell);
  vec2 local = (fc - cell * uCell) / uCell;
  int cx = int(cell.x);
  float row = cell.y;
  float cy = fc.y / uCell.y;

  float lit = 0.0;
  float head = 0.0;
  float haze = 0.0;
  float glow = 0.0;

  for (int dc = -1; dc <= 1; dc++) {
    int c = cx + dc;
    if (c < 0 || c >= uCols) continue;
    for (int k = 0; k < 2; k++) {
      vec4 d = texelFetch(uDrops, ivec2(c, k), 0);   // head row, trail length, brightness, active
      if (d.w < 0.5) continue;
      float hr = floor(d.x);
      if (dc == 0) {
        float behind = hr - row;
        if (behind >= 0.0 && behind < d.y) {
          lit = max(lit, pow(1.0 - behind / d.y, 1.4) * d.z);
          if (behind < 0.5) head = max(head, d.z);
        }
        float bc = d.x - cy;
        if (bc > 0.0 && bc < d.y) haze = max(haze, (1.0 - bc / d.y) * d.z);
      }
      if (uGlow > 0.5) {
        vec2 hp = vec2((float(c) + 0.5) * uCell.x, (hr + 0.5) * uCell.y);
        vec2 dv = (fc - hp) / uCell.y;
        dv.y *= 0.75;
        glow += exp(-dot(dv, dv) * 1.6) * d.z;
      }
    }
  }

  // glyph choice: most cells change rarely, heads flicker quickly
  float rnd = hash12(cell + 0.37);
  float rate = head > 0.0 ? 9.0 : 0.06 + 1.8 * pow(hash12(cell * 1.31 + 5.7), 6.0);
  float stepT = floor(uTime * rate + rnd * 17.0);
  float gi = floor(hash12(cell * vec2(0.71, 1.37) + stepT * vec2(3.17, 1.91) + 0.5) * uGlyphCount);
  gi = min(gi, uGlyphCount - 1.0);
  vec2 ag = vec2(mod(gi, uGrid.x), floor(gi / uGrid.x + 0.001));
  float a = texture(uAtlas, (ag + local) / uGrid).a;

  float flick = 0.82 + 0.18 * hash12(cell + stepT * 0.13 + 7.0);
  float inten = max(lit * flick, head);
  vec3 gcol = mix(uColor, vec3(1.0), clamp(0.8 * head + 0.25 * smoothstep(0.8, 1.0, lit), 0.0, 1.0));

  vec3 col = uBg;
  float ex = 2.0 * local.x - 1.0;
  col += uColor * (haze * (1.0 - ex * ex) * 0.07);
  col = mix(col, gcol, clamp(a * inten, 0.0, 1.0));
  col += (uColor * 0.6 + vec3(0.12)) * (glow * 0.3);
  col += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  outColor = vec4(col, 1.0);
}
`;

  // ---------------------------------------------------------------- state
  var canvas = document.getElementById('c');
  var gl = null, prog = null, vbo = null, atlasTex = null, dropTex = null, U = {};
  var glReady = false;
  var ctx2d = null;          // fallback renderer

  var atlasCanvas = document.createElement('canvas');
  var atlasCtx = atlasCanvas.getContext('2d');
  var dpr = 0, fontPx = 18, cellW = 8, cellH = 8, cols = 0, rows = 0, atlasRows = 1;
  var drops = new Float32Array(0);    // per texel: head row, trail, brightness, active
  var speeds = new Float32Array(0);
  var lastRow = new Int32Array(0);    // fallback only
  var layoutDirty = true, atlasDirty = true, atlasUpload = true, dropAlloc = true;
  var glyphTime = 0;

  // ---------------------------------------------------------------- atlas / layout
  function buildAtlas() {
    atlasDirty = false;
    fontPx = Math.max(6, Math.round(settings.fontSize * dpr));
    cellW = Math.max(4, Math.round(fontPx * 0.8));
    cellH = Math.max(6, Math.round(fontPx * 1.12));
    atlasRows = Math.ceil(GLYPHS.length / ATLAS_COLS);
    atlasCanvas.width = ATLAS_COLS * cellW;
    atlasCanvas.height = atlasRows * cellH;
    var c = atlasCtx;
    c.clearRect(0, 0, atlasCanvas.width, atlasCanvas.height);
    c.fillStyle = '#fff';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    var jp = fontPx + 'px ' + JP_FONT;
    var latin = fontPx + 'px ' + LATIN_FONT;
    for (var i = 0; i < GLYPHS.length; i++) {
      var ch = GLYPHS[i];
      c.font = ch.charCodeAt(0) > 0xFF00 ? jp : latin;
      var gx = (i % ATLAS_COLS) * cellW + cellW / 2;
      var gy = Math.floor(i / ATLAS_COLS) * cellH + cellH / 2;
      c.fillText(ch, gx, gy + fontPx * 0.04);
    }
    atlasUpload = true;
  }

  function spawn(i, initial) {
    var o = i * 4;
    var trail = Math.max(6, Math.round(rows * (0.2 + 0.65 * Math.random())));
    drops[o + 1] = trail;
    drops[o + 2] = 0.4 + 0.6 * Math.sqrt(Math.random());
    drops[o + 3] = Math.random() < settings.density ? 1 : 0;
    speeds[i] = 0.55 + 0.9 * Math.random();
    drops[o] = initial ? Math.random() * (rows + trail) * 1.3 - rows * 0.3 : -Math.random() * rows * 0.6;
    if (lastRow.length > i) lastRow[i] = -9999;
  }

  function initDrops() {
    var n = cols * DROPS;
    drops = new Float32Array(n * 4);
    speeds = new Float32Array(n);
    lastRow = new Int32Array(n);
    for (var i = 0; i < n; i++) spawn(i, true);
    dropAlloc = true;
  }

  function layout() {
    layoutDirty = false;
    var ndpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    if (ndpr !== dpr) { dpr = ndpr; atlasDirty = true; }
    var w = Math.max(1, Math.round(window.innerWidth * dpr));
    var h = Math.max(1, Math.round(window.innerHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      if (ctx2d) clear2D();
    }
    if (atlasDirty) buildAtlas();
    var nc = Math.ceil(w / cellW), nr = Math.ceil(h / cellH);
    if (nc !== cols || nr !== rows || drops.length !== nc * DROPS * 4) {
      cols = nc;
      rows = nr;
      initDrops();
      if (ctx2d) clear2D();
    }
  }

  function updateDrops(dt) {
    var adv = (240 / settings.fontSize) * settings.speed * dt;   // rows per frame
    for (var i = 0, n = cols * DROPS; i < n; i++) {
      var o = i * 4;
      drops[o] += adv * speeds[i];
      if (drops[o] - drops[o + 1] > rows) spawn(i, false);
    }
  }

  function applyDensity() {
    // re-roll drops that have not entered the screen yet; the rest follow on respawn
    for (var i = 0, n = cols * DROPS; i < n; i++) {
      var o = i * 4;
      if (drops[o] < 0) drops[o + 3] = Math.random() < settings.density ? 1 : 0;
    }
  }

  // ---------------------------------------------------------------- WebGL
  function compileShader(type, src, label) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      console.error('[coderain] ' + label + ' shader compile error:\n' + gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function initGL() {
    glReady = false;
    if (!gl) {
      gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false,
        premultipliedAlpha: false, preserveDrawingBuffer: false });
      if (!gl) {
        console.warn('[coderain] WebGL2 not available, using Canvas 2D fallback.');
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
      console.error('[coderain] program link error:\n' + gl.getProgramInfoLog(prog));
      return false;
    }
    gl.useProgram(prog);
    var names = ['uAtlas', 'uDrops', 'uRes', 'uCell', 'uGrid', 'uGlyphCount', 'uTime', 'uColor', 'uBg', 'uGlow', 'uCols'];
    for (var i = 0; i < names.length; i++) U[names[i]] = gl.getUniformLocation(prog, names[i]);
    gl.uniform1i(U.uAtlas, 0);
    gl.uniform1i(U.uDrops, 1);

    vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    atlasTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, atlasTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    dropTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, dropTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    atlasUpload = true;
    dropAlloc = true;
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

  function renderGL() {
    if (atlasUpload) {
      atlasUpload = false;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlasCanvas);
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, dropTex);
    if (dropAlloc) {
      dropAlloc = false;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, cols, DROPS, 0, gl.RGBA, gl.FLOAT, drops);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cols, DROPS, gl.RGBA, gl.FLOAT, drops);
    }

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(U.uRes, canvas.width, canvas.height);
    gl.uniform2f(U.uCell, cellW, cellH);
    gl.uniform2f(U.uGrid, ATLAS_COLS, atlasRows);
    gl.uniform1f(U.uGlyphCount, GLYPHS.length);
    gl.uniform1f(U.uTime, glyphTime);
    var c = settings.color, b = settings.background;
    gl.uniform3f(U.uColor, c[0], c[1], c[2]);
    gl.uniform3f(U.uBg, b[0], b[1], b[2]);
    gl.uniform1f(U.uGlow, settings.headGlow ? 1 : 0);
    gl.uniform1i(U.uCols, cols);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ---------------------------------------------------------------- Canvas 2D fallback
  function clear2D() {
    ctx2d.fillStyle = cssRgba(settings.background, 1);
    ctx2d.fillRect(0, 0, canvas.width, canvas.height);
  }

  function render2D(dt) {
    var c = ctx2d;
    c.fillStyle = cssRgba(settings.background, clamp(dt * 5, 0.02, 0.5));
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    var jp = fontPx + 'px ' + JP_FONT;
    c.font = jp;
    var col = cssRgba(settings.color, 1);
    var bg = cssRgba(settings.background, 1);
    for (var i = 0, n = cols * DROPS; i < n; i++) {
      var o = i * 4;
      if (drops[o + 3] < 0.5) continue;
      var hr = Math.floor(drops[o]);
      if (hr === lastRow[i] || hr < 0 || hr >= rows) continue;
      var x0 = (i % cols) * cellW, x = x0 + cellW / 2;
      var prev = lastRow[i];
      c.globalAlpha = 1;
      c.fillStyle = bg;
      if (prev >= 0 && prev < rows) c.fillRect(x0, prev * cellH, cellW, cellH);
      c.fillRect(x0, hr * cellH, cellW, cellH);
      c.globalAlpha = drops[o + 2];
      if (prev >= 0 && prev < rows) {
        c.fillStyle = col;
        c.fillText(GLYPHS[(Math.random() * GLYPHS.length) | 0], x, prev * cellH + cellH / 2);
      }
      c.fillStyle = '#eafff0';
      c.fillText(GLYPHS[(Math.random() * GLYPHS.length) | 0], x, hr * cellH + cellH / 2);
      lastRow[i] = hr;
    }
    c.globalAlpha = 1;
  }

  // ---------------------------------------------------------------- render
  function render(dt) {
    if (layoutDirty) layout();
    glyphTime += dt * (0.4 + 0.6 * settings.speed);
    while (glyphTime >= GLYPH_WRAP) glyphTime -= GLYPH_WRAP;
    updateDrops(dt);
    if (ctx2d) render2D(dt);
    else if (glReady) renderGL();
  }

  window.addEventListener('resize', function () { layoutDirty = true; });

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
      if (props.glyphcolor) settings.color = toColor(props.glyphcolor.value, settings.color);
      if (props.backgroundcolor) {
        settings.background = toColor(props.backgroundcolor.value, settings.background);
        if (ctx2d) clear2D();
      }
      if (props.speed) settings.speed = clamp(toNumber(props.speed.value, settings.speed), 0, 10);
      if (props.fontsize) {
        var fs = clamp(Math.round(toNumber(props.fontsize.value, settings.fontSize)), 6, 120);
        if (fs !== settings.fontSize) {
          settings.fontSize = fs;
          atlasDirty = true;
          layoutDirty = true;
        }
      }
      if (props.density) {
        settings.density = clamp(toNumber(props.density.value, settings.density), 0, 1);
        applyDensity();
      }
      if (props.headglow) settings.headGlow = toBool(props.headglow.value);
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
      else if (glReady || ctx2d) startLoop();
    }
  };

  if (!initGL()) {
    if (!gl) ctx2d = canvas.getContext('2d', { alpha: false });
  }
  layout();
  if (ctx2d) clear2D();
  if (glReady || ctx2d) startLoop();
})();
