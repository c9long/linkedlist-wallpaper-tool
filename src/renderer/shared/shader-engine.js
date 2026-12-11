/* Shared WebGL2 shader runner (used by the wallpaper host and the editor preview).
 * Shadertoy-style: user code defines `void mainImage(out vec4 fragColor, in vec2 fragCoord)`.
 * Uniforms: iResolution, iTime, iTimeDelta, iFrameRate, iFrame, iMouse, iDate, iSampleRate,
 * iChannel0 (64×2 audio spectrum texture; sample .r at y = 0.25), iChannelResolution, iChannelTime.
 * A plain `void main()` using gl_FragColor is accepted too.
 */
(function (global) {
  'use strict';

  var HEADER = [
    '#version 300 es',
    'precision highp float;',
    'precision highp int;',
    'uniform vec3 iResolution;',
    'uniform float iTime;',
    'uniform float iTimeDelta;',
    'uniform float iFrameRate;',
    'uniform int iFrame;',
    'uniform vec4 iMouse;',
    'uniform vec4 iDate;',
    'uniform float iSampleRate;',
    'uniform sampler2D iChannel0;',
    'uniform vec3 iChannelResolution[4];',
    'uniform float iChannelTime[4];',
    'out vec4 fwe_FragColor;',
    '#define texture2D texture',
    '#define gl_FragColor fwe_FragColor',
    '',
  ].join('\n');
  var HEADER_LINES = HEADER.split('\n').length - 1;
  var FOOTER = [
    '',
    'void main() {',
    '  vec4 fwe_c = vec4(0.0, 0.0, 0.0, 1.0);',
    '  mainImage(fwe_c, gl_FragCoord.xy);',
    '  fwe_FragColor = vec4(fwe_c.rgb, 1.0);',
    '}',
  ].join('\n');
  var VERT = '#version 300 es\nin vec2 p;\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }';

  function FweShader(canvas, opts) {
    opts = opts || {};
    this.canvas = canvas;
    this.opts = opts;
    this.scale = 1;
    this.speed = 1;
    this.fps = 0;
    this.maxDpr = opts.maxDpr || 3; // full sharpness on 4K laptop panels at up to 300% scaling
    this.time = opts.startTime || 0;
    this.frame = 0;
    this.mouse = [0, 0, 0, 0];
    this.running = false;
    this.program = null;
    this.code = null;
    this.audio = new Uint8Array(64 * 2);
    this.audioDirty = true;
    this.lastNow = 0;
    this.lastDraw = 0;
    this.measuredFps = 60;
    this._loop = this._loop.bind(this);
    this.lost = false;
    var self = this;
    canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); self.lost = true; });
    canvas.addEventListener('webglcontextrestored', function () {
      self.lost = false;
      self._initGL();
      if (self.code) self.compile(self.code);
    });
    this._initGL();
  }

  FweShader.prototype._initGL = function () {
    var gl = this.canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: !!this.opts.preserveDrawingBuffer,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL 2 is not available on this system');
    this.gl = gl;
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 64, 2, 0, gl.RED, gl.UNSIGNED_BYTE, this.audio);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };

  function parseLog(log, offset) {
    var errors = [];
    String(log || '').split('\n').forEach(function (line) {
      var m = /^(?:ERROR|WARNING):\s*\d+:(\d+):\s*(.*)$/.exec(line.trim());
      if (m) errors.push({ line: Math.max(1, parseInt(m[1], 10) - offset), message: m[2] });
      else if (line.trim()) errors.push({ line: 0, message: line.trim() });
    });
    return errors;
  }

  function compileShader(gl, type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      var log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      return { error: log };
    }
    return { shader: sh };
  }

  /** Compile user code. Returns { ok, errors: [{ line, message }] }. Keeps the old program on failure. */
  FweShader.prototype.compile = function (code) {
    var gl = this.gl;
    if (this.lost) return { ok: false, errors: [{ line: 0, message: 'WebGL context lost' }] };
    var body = String(code).replace(/^\s*#version[^\n]*\n/m, '').replace(/^\s*precision\s+\w+\s+float\s*;\s*$/m, '');
    var hasMainImage = /\bmainImage\s*\(/.test(body);
    var hasMain = /\bvoid\s+main\s*\(/.test(body);
    if (!hasMainImage && !hasMain) {
      return { ok: false, errors: [{ line: 0, message: 'Define void mainImage(out vec4 fragColor, in vec2 fragCoord).' }] };
    }
    var src = HEADER + body + (hasMainImage && !hasMain ? FOOTER : '');
    var userLines = body.split('\n').length;
    var clampLines = function (errs) {
      // Errors inside our generated footer usually mean an unclosed block at the end of the user's code.
      errs.forEach(function (e) {
        if (e.line > userLines) { e.line = userLines; e.message += ' (check for a missing } or ; near the end)'; }
      });
      return errs;
    };
    var vs = compileShader(gl, gl.VERTEX_SHADER, VERT);
    var fs = compileShader(gl, gl.FRAGMENT_SHADER, src);
    if (fs.error) return { ok: false, errors: clampLines(parseLog(fs.error, HEADER_LINES)) };
    if (vs.error) return { ok: false, errors: parseLog(vs.error, 0) };
    var prog = gl.createProgram();
    gl.attachShader(prog, vs.shader);
    gl.attachShader(prog, fs.shader);
    gl.bindAttribLocation(prog, 0, 'p');
    gl.linkProgram(prog);
    gl.deleteShader(vs.shader);
    gl.deleteShader(fs.shader);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      var log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      return { ok: false, errors: parseLog(log, HEADER_LINES) };
    }
    if (this.program) gl.deleteProgram(this.program);
    this.program = prog;
    this.code = code;
    var names = ['iResolution', 'iTime', 'iTimeDelta', 'iFrameRate', 'iFrame', 'iMouse', 'iDate', 'iSampleRate', 'iChannel0', 'iChannelResolution', 'iChannelTime'];
    this.u = {};
    for (var i = 0; i < names.length; i++) this.u[names[i]] = gl.getUniformLocation(prog, names[i]);
    this.usesAudio = /iChannel0/.test(body);
    this.usesMouse = /iMouse/.test(body);
    return { ok: true, errors: [] };
  };

  FweShader.prototype.resize = function () {
    var dpr = Math.min(global.devicePixelRatio || 1, this.maxDpr);
    var w = Math.max(1, Math.round(this.canvas.clientWidth * dpr * this.scale));
    var h = Math.max(1, Math.round(this.canvas.clientHeight * dpr * this.scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  };

  /** 128 values: [0..63] left, [64..127] right, ~0..1. */
  FweShader.prototype.setAudio = function (arr) {
    if (!arr || arr.length < 128) return;
    for (var i = 0; i < 64; i++) {
      var v = Math.max(0, Math.min(1, (arr[i] + arr[i + 64]) * 0.5));
      this.audio[i] = Math.round(v * 255);
      this.audio[64 + i] = Math.round(Math.max(0, Math.min(1, arr[i])) * 255);
    }
    this.audioDirty = true;
  };

  /** Mouse in CSS pixels relative to the canvas (top-left origin). */
  FweShader.prototype.setMouse = function (x, y, down) {
    var r = this.canvas.width / Math.max(1, this.canvas.clientWidth);
    var px = x * r;
    var py = this.canvas.height - y * r;
    this.mouse[0] = px;
    this.mouse[1] = py;
    if (down && this.mouse[2] <= 0) { this.mouse[2] = px; this.mouse[3] = py; }
    if (!down && this.mouse[2] > 0) { this.mouse[2] = -this.mouse[2]; this.mouse[3] = -this.mouse[3]; }
  };

  FweShader.prototype.draw = function (dt) {
    var gl = this.gl;
    if (!this.program || this.lost) return;
    this.resize();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (this.audioDirty) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, 2, gl.RED, gl.UNSIGNED_BYTE, this.audio);
      this.audioDirty = false;
    }
    var u = this.u;
    var d = new Date();
    gl.uniform3f(u.iResolution, this.canvas.width, this.canvas.height, 1);
    gl.uniform1f(u.iTime, this.time);
    gl.uniform1f(u.iTimeDelta, dt);
    gl.uniform1f(u.iFrameRate, this.measuredFps);
    gl.uniform1i(u.iFrame, this.frame);
    gl.uniform4f(u.iMouse, this.mouse[0], this.mouse[1], this.mouse[2], this.mouse[3]);
    gl.uniform4f(u.iDate, d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000);
    gl.uniform1f(u.iSampleRate, 44100);
    gl.uniform1i(u.iChannel0, 0);
    if (u.iChannelResolution) gl.uniform3fv(u.iChannelResolution, [64, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.frame++;
  };

  FweShader.prototype._loop = function (now) {
    if (!this.running) return;
    this.raf = global.requestAnimationFrame(this._loop);
    if (this.fps > 0 && this.lastDraw && now - this.lastDraw < 1000 / this.fps - 2) return;
    var dt = this.lastNow ? Math.min(0.1, (now - this.lastNow) / 1000) : 0;
    this.lastNow = now;
    this.lastDraw = now;
    if (dt > 0) this.measuredFps = this.measuredFps * 0.9 + (1 / dt) * 0.1;
    this.time += dt * this.speed;
    this.draw(dt);
    if (this.onFrame) this.onFrame(this);
  };

  FweShader.prototype.start = function () {
    if (this.running) return;
    this.running = true;
    this.lastNow = 0;
    this.lastDraw = 0;
    this.raf = global.requestAnimationFrame(this._loop);
  };

  FweShader.prototype.stop = function () {
    this.running = false;
    if (this.raf) global.cancelAnimationFrame(this.raf);
    this.raf = 0;
  };

  FweShader.prototype.destroy = function () {
    this.stop();
    var gl = this.gl;
    if (gl && !this.lost) {
      if (this.program) gl.deleteProgram(this.program);
      gl.deleteBuffer(this.vbo);
      gl.deleteTexture(this.tex);
      var ext = gl.getExtension('WEBGL_lose_context');
      if (ext) ext.loseContext();
    }
  };

  global.FweShader = FweShader;
})(window);
