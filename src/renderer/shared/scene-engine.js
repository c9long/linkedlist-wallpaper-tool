/* Scene wallpaper renderer (WebGL 2). Shared by the wallpaper host and the scene editor preview.
 *
 * A scene is plain JSON: a design canvas (width × height, in "design pixels") and a stack of layers,
 * bottom first. Layer types: image, text (with clock tokens), fill (solid / gradient), particles and
 * audio (visualizer bars). Image, text and fill layers can carry effects (water ripple, waves, sway,
 * scroll, pulse, color adjust, blur); each effect can be limited to a painted grayscale mask. Every
 * layer can follow the mouse (parallax depth) and animate (motion). Particles are stateless: each
 * one's position is a function of time and its index, so any number of them costs no CPU.
 *
 * On a wallpaper the design canvas is scaled to cover the screen (like a background image).
 * A scene can list smaller copies of its images (scene.variants: [{ name, dir, scale }], made on save);
 * for each image the renderer loads the smallest copy that is still sharp at the size it is drawn
 * on the current screen.
 */
(function (global) {
  'use strict';

  var TAU = Math.PI * 2;

  // ------------------------------------------------------------------ catalogs (shared with the editor UI)

  var EFFECTS = {
    ripple: {
      label: 'Water ripple', group: 'distort',
      help: 'Shimmering water. Paint a mask over the water so only it moves.',
      params: {
        strength: { label: 'Strength', min: 0, max: 40, step: 0.5, value: 5 },
        scale: { label: 'Ripple size', min: 4, max: 240, step: 1, value: 36 },
        speed: { label: 'Speed', min: 0, max: 4, step: 0.05, value: 0.8 },
      },
    },
    waves: {
      label: 'Waves', group: 'distort',
      help: 'Rolling distortion: flags, heat haze, sea swell.',
      params: {
        strength: { label: 'Strength', min: 0, max: 60, step: 0.5, value: 6 },
        wavelength: { label: 'Wavelength', min: 10, max: 800, step: 1, value: 140 },
        speed: { label: 'Speed', min: 0, max: 4, step: 0.05, value: 0.5 },
        angle: { label: 'Direction', min: 0, max: 360, step: 1, value: 90, unit: '°' },
      },
    },
    sway: {
      label: 'Sway', group: 'distort',
      help: 'Gentle back-and-forth for trees, grass, hair and curtains. Paint a soft mask that is strongest at the tips.',
      params: {
        strength: { label: 'Strength', min: 0, max: 80, step: 0.5, value: 8 },
        speed: { label: 'Speed', min: 0, max: 4, step: 0.05, value: 0.4 },
        angle: { label: 'Direction', min: 0, max: 360, step: 1, value: 0, unit: '°' },
        variation: { label: 'Variation', min: 0, max: 12, step: 0.1, value: 3 },
      },
    },
    scroll: {
      label: 'Scroll', group: 'distort',
      help: 'Moves the picture continuously and wraps around. Best on seamless clouds, fog or starfields.',
      params: {
        speedX: { label: 'Horizontal speed', min: -400, max: 400, step: 1, value: 20 },
        speedY: { label: 'Vertical speed', min: -400, max: 400, step: 1, value: 0 },
      },
    },
    pulse: {
      label: 'Pulse & flicker', group: 'color',
      help: 'Makes lights breathe, flicker like candles and neon, or beat with your music.',
      params: {
        mode: { label: 'Style', type: 'combo', value: 'smooth', options: [
          { value: 'smooth', label: 'Smooth pulse' },
          { value: 'flicker', label: 'Flicker' },
          { value: 'audio', label: 'Beat with music' },
        ] },
        target: { label: 'Changes', type: 'combo', value: 'brightness', options: [
          { value: 'brightness', label: 'Brightness' },
          { value: 'opacity', label: 'Opacity' },
        ] },
        amount: { label: 'Amount', min: 0, max: 1, step: 0.01, value: 0.4 },
        speed: { label: 'Speed', min: 0, max: 10, step: 0.05, value: 0.5 },
      },
    },
    color: {
      label: 'Color adjust', group: 'color',
      help: 'Brightness, contrast, saturation, hue and a color tint.',
      params: {
        brightness: { label: 'Brightness', min: 0, max: 2, step: 0.01, value: 1 },
        contrast: { label: 'Contrast', min: 0, max: 2, step: 0.01, value: 1 },
        saturation: { label: 'Saturation', min: 0, max: 2, step: 0.01, value: 1 },
        hue: { label: 'Hue shift', min: -180, max: 180, step: 1, value: 0, unit: '°' },
        tint: { label: 'Tint color', type: 'color', value: '1 0.6 0.3' },
        tintAmount: { label: 'Tint strength', min: 0, max: 1, step: 0.01, value: 0 },
      },
    },
    blur: {
      label: 'Blur', group: 'sample',
      help: 'Softens the picture or, with a mask, only part of it (depth of field).',
      params: {
        radius: { label: 'Radius', min: 0, max: 40, step: 0.5, value: 6 },
      },
    },
  };

  var MOTIONS = {
    none: { label: 'None' },
    float: { label: 'Float up and down', amount: { label: 'Distance', min: 0, max: 200, step: 1, value: 12 }, speed: { label: 'Speed', min: 0, max: 2, step: 0.01, value: 0.15 } },
    drift: { label: 'Drift across', speed: { label: 'Speed (pixels per second)', min: -300, max: 300, step: 1, value: 15 } },
    rotate: { label: 'Spin', speed: { label: 'Degrees per second', min: -180, max: 180, step: 1, value: 6 } },
    rock: { label: 'Rock', amount: { label: 'Angle', min: 0, max: 45, step: 0.5, value: 3 }, speed: { label: 'Speed', min: 0, max: 2, step: 0.01, value: 0.2 } },
    breathe: { label: 'Breathe', amount: { label: 'Size change (%)', min: 0, max: 50, step: 0.5, value: 4 }, speed: { label: 'Speed', min: 0, max: 2, step: 0.01, value: 0.12 } },
  };

  var PARTICLES = {
    snow: { label: 'Snow', count: 500, size: 7, speed: 1, wind: 12, color: '1 1 1', blend: 'normal', opacity: 0.9 },
    rain: { label: 'Rain', count: 900, size: 2.2, speed: 1, wind: -60, color: '0.75 0.82 0.95', blend: 'add', opacity: 0.45 },
    dust: { label: 'Dust motes', count: 160, size: 4, speed: 1, wind: 4, color: '1 0.95 0.85', blend: 'add', opacity: 0.6 },
    fireflies: { label: 'Fireflies', count: 60, size: 16, speed: 1, wind: 0, color: '1 0.85 0.35', blend: 'add', opacity: 0.9 },
    embers: { label: 'Embers', count: 140, size: 7, speed: 1, wind: 20, color: '1 0.55 0.2', blend: 'add', opacity: 0.9 },
    bubbles: { label: 'Bubbles', count: 70, size: 24, speed: 1, wind: 0, color: '0.8 0.95 1', blend: 'normal', opacity: 0.6 },
    stars: { label: 'Twinkling stars', count: 350, size: 6, speed: 1, wind: 0, color: '1 1 1', blend: 'add', opacity: 1 },
    petals: { label: 'Petals & leaves', count: 90, size: 16, speed: 1, wind: 25, color: '1 0.72 0.82', blend: 'normal', opacity: 0.95 },
  };
  var PARTICLE_KIND = { snow: 0, rain: 1, dust: 2, fireflies: 3, embers: 4, bubbles: 5, stars: 6, petals: 7 };

  var AUDIO_STYLES = { bars: 0, mirror: 1, circle: 2 };
  var BLENDS = ['normal', 'add', 'screen', 'multiply'];
  var MAX_EFFECTS = 8;

  // ------------------------------------------------------------------ helpers

  function num(v, d) {
    var n = Number(v);
    return isFinite(n) ? n : d;
  }

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  function rgb(str, d) {
    var p = String(str == null ? (d || '1 1 1') : str).trim().split(/\s+/).map(Number);
    return [clamp(num(p[0], 1), 0, 1), clamp(num(p[1], 1), 0, 1), clamp(num(p[2], 1), 0, 1)];
  }

  function cssColor(str, alpha) {
    var c = rgb(str);
    return 'rgba(' + Math.round(c[0] * 255) + ',' + Math.round(c[1] * 255) + ',' + Math.round(c[2] * 255) + ',' + (alpha == null ? 1 : alpha) + ')';
  }

  function hashSeed(id) {
    var h = 2166136261;
    var s = String(id || '');
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 100000) / 100;
  }

  function param(e, key) {
    var def = EFFECTS[e.type] && EFFECTS[e.type].params[key];
    var v = e[key];
    if (v == null && def) v = def.value;
    return v;
  }

  /** Text with clock tokens: {time} {time:s} {hour} {minute} {second} {ampm} {date} {shortdate} {weekday} {day} {month} {year} */
  function formatText(text, clock24, now) {
    var d = now || new Date();
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var h24 = d.getHours();
    var h = clock24 ? h24 : (h24 % 12 || 12);
    var hh = clock24 ? pad(h) : String(h);
    var map = {
      time: hh + ':' + pad(d.getMinutes()),
      'time:s': hh + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()),
      hour: hh,
      minute: pad(d.getMinutes()),
      second: pad(d.getSeconds()),
      ampm: clock24 ? '' : (h24 < 12 ? 'AM' : 'PM'),
      date: d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }),
      shortdate: d.toLocaleDateString(),
      weekday: d.toLocaleDateString(undefined, { weekday: 'long' }),
      day: String(d.getDate()),
      month: d.toLocaleDateString(undefined, { month: 'long' }),
      year: String(d.getFullYear()),
    };
    return String(text == null ? '' : text).replace(/\{([a-z:]+)\}/gi, function (m, k) {
      var v = map[k.toLowerCase()];
      return v == null ? m : v;
    });
  }

  // ------------------------------------------------------------------ GLSL

  var QUAD_VS = [
    '#version 300 es',
    'in vec2 aPos;',
    'uniform mat3 uM;',
    'out vec2 vUv;',
    'void main() { vUv = aPos + 0.5; vec3 p = uM * vec3(aPos, 1.0); gl_Position = vec4(p.xy, 0.0, 1.0); }',
  ].join('\n');

  var FS_COMMON = [
    '#version 300 es',
    'precision highp float;',
    'precision highp int;',
    '#define TAU 6.28318530718',
    'float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }',
    'float vnoise(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);',
    '  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y); }',
    'float noise1(float x) { float i = floor(x); float f = fract(x); float u = f * f * (3.0 - 2.0 * f); return mix(hash12(vec2(i, 0.37)), hash12(vec2(i + 1.0, 0.37)), u); }',
    'vec3 hueRotate(vec3 c, float a) { const vec3 k = vec3(0.57735); float ca = cos(a); return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca); }',
    '',
  ].join('\n');

  var LAYER_FS_HEAD = [
    'in vec2 vUv;',
    'out vec4 o;',
    'uniform sampler2D uTex;',
    'uniform float uOpacity;',
    'uniform float uTime;',
    'uniform float uBass;',
    'uniform vec2 uSize;', // layer size in its own pixels: effect strengths are in these units
    'uniform vec2 uTexRes;', // texture resolution
    'vec2 fxRipple(vec2 uv, vec4 a) {',
    '  vec2 p = uv * uSize / max(a.y, 1.0); float t = uTime * a.z;',
    '  vec2 d = vec2(sin(p.y * 1.7 + t * 1.3 + sin(p.x * 0.9 - t) * 1.2), cos(p.x * 1.9 - t * 1.1 + sin(p.y * 0.8 + t * 0.7) * 1.3));',
    '  d += 0.5 * vec2(sin(p.x * 3.1 + p.y * 2.3 + t * 2.1), cos(p.y * 3.3 - p.x * 1.7 - t * 1.9));',
    '  return d * (a.x / 1.5) / uSize;',
    '}',
    'vec2 fxWaves(vec2 uv, vec4 a) {',
    '  vec2 dir = vec2(cos(a.w), sin(a.w));',
    '  float ph = dot(uv * uSize, dir) / max(a.y, 1.0) * TAU - uTime * a.z * TAU;',
    '  return vec2(-dir.y, dir.x) * sin(ph) * a.x / uSize;',
    '}',
    'vec2 fxSway(vec2 uv, vec4 a) {',
    '  vec2 dir = vec2(cos(a.z), sin(a.z));',
    '  float ph = uTime * a.y * TAU + vnoise(uv * a.w + 3.1) * TAU;',
    '  float s = sin(ph) * 0.75 + sin(ph * 2.3 + 1.7) * 0.25;',
    '  return dir * s * a.x / uSize;',
    '}',
    'float fxWave01(vec4 a) {',
    '  if (a.z < 0.5) return 0.5 + 0.5 * sin(uTime * a.y * TAU);',
    '  if (a.z < 1.5) { float t = uTime * a.y * 4.0; return clamp(noise1(t) * 0.65 + noise1(t * 3.7 + 11.0) * 0.35, 0.0, 1.0); }',
    '  return clamp(uBass, 0.0, 1.0);',
    '}',
    'vec4 fxPulse(vec4 c, vec4 a, float m) {',
    '  float f = fxWave01(a);',
    '  if (a.w < 0.5) { float b = a.z > 1.5 ? 1.0 + a.x * 2.0 * f : 1.0 + a.x * (2.0 * f - 1.0); c.rgb *= mix(1.0, max(b, 0.0), m); }',
    '  else { float k = a.z > 1.5 ? mix(1.0 - a.x, 1.0, f) : 1.0 - a.x * (1.0 - f); c *= mix(1.0, clamp(k, 0.0, 1.0), m); }',
    '  return c;',
    '}',
    'vec4 fxColor(vec4 c, vec4 a, vec4 b, float m) {',
    '  if (c.a <= 0.0001) return c;',
    '  vec3 x = c.rgb / c.a;',
    '  x = (x - 0.5) * a.y + 0.5;',
    '  x *= a.x;',
    '  float l = dot(x, vec3(0.2126, 0.7152, 0.0722));',
    '  x = mix(vec3(l), x, a.z);',
    '  x = hueRotate(x, a.w);',
    '  vec3 tinted = b.rgb * (l / max(dot(b.rgb, vec3(0.2126, 0.7152, 0.0722)), 0.05));',
    '  x = mix(x, tinted, b.a);',
    '  x = clamp(x, 0.0, 1.0);',
    '  return vec4(mix(c.rgb, x * c.a, m), c.a);',
    '}',
    'vec4 fxBlur(vec2 uv, float rpx) {',
    '  vec2 r = vec2(rpx) / uSize;',
    '  float lod = log2(max(1.0, rpx * (uTexRes.x / uSize.x) / 3.0));',
    '  vec4 acc = vec4(0.0);',
    '  for (int i = 0; i < 16; i++) {',
    '    float fi = float(i); float rr = sqrt((fi + 0.5) / 16.0); float th = fi * 2.39996323;',
    '    acc += textureLod(uTex, uv + vec2(cos(th), sin(th)) * rr * r, lod);',
    '  }',
    '  return acc / 16.0;',
    '}',
    '',
  ].join('\n');

  /** Fragment shader specialized for one layer's list of effects. */
  function buildLayerFS(effects) {
    var decl = [];
    var distort = [];
    var post = [];
    var blurs = [];
    effects.forEach(function (e, i) {
      decl.push('uniform vec4 uA' + i + ';', 'uniform vec4 uB' + i + ';');
      if (e.mask) decl.push('uniform sampler2D uM' + i + ';');
      var m = e.mask ? 'texture(uM' + i + ', vUv).r' : '1.0';
      var A = 'uA' + i;
      var B = 'uB' + i;
      switch (e.type) {
        case 'ripple': distort.push('  d += (' + m + ') * fxRipple(vUv, ' + A + ');'); break;
        case 'waves': distort.push('  d += (' + m + ') * fxWaves(vUv, ' + A + ');'); break;
        case 'sway': distort.push('  d += (' + m + ') * fxSway(vUv, ' + A + ');'); break;
        case 'scroll': distort.push('  d -= (' + m + ') * ' + A + '.xy * uTime / uSize;'); break;
        case 'blur': blurs.push('  c = mix(c, fxBlur(suv, ' + A + '.x), ' + m + ');'); break;
        case 'pulse': post.push('  c = fxPulse(c, ' + A + ', ' + m + ');'); break;
        case 'color': post.push('  c = fxColor(c, ' + A + ', ' + B + ', ' + m + ');'); break;
        default: break;
      }
    });
    return FS_COMMON + decl.join('\n') + '\n' + LAYER_FS_HEAD + [
      'void main() {',
      '  vec2 d = vec2(0.0);',
      distort.join('\n'),
      '  vec2 suv = vUv + d;',
      '  vec4 c = texture(uTex, suv);',
      blurs.join('\n'),
      post.join('\n'),
      '  o = c * uOpacity;',
      '}',
    ].join('\n');
  }

  var MASK_FS = FS_COMMON + [
    'in vec2 vUv; out vec4 o; uniform sampler2D uMask; uniform float uHas;',
    'void main() {',
    '  float m = uHas > 0.5 ? texture(uMask, vUv).r : 0.0;',
    '  vec2 g = abs(fract(vUv * 24.0) - 0.5);',
    '  float edge = step(0.48, max(g.x, g.y)) * 0.05;',
    '  o = vec4(vec3(1.0, 0.22, 0.38) * 0.55 * m, 0.55 * m) + vec4(vec3(edge), edge);',
    '}',
  ].join('\n');

  var VIGNETTE_FS = FS_COMMON + [
    'in vec2 vUv; out vec4 o; uniform float uAmt; uniform vec2 uAspect;',
    'void main() {',
    '  vec2 p = (vUv - 0.5) * uAspect;',
    '  float a = smoothstep(0.3, 1.05, length(p) * 1.2) * uAmt;',
    '  o = vec4(0.0, 0.0, 0.0, a);',
    '}',
  ].join('\n');

  var PARTICLE_VS = [
    '#version 300 es',
    'precision highp float;',
    '#define TAU 6.28318530718',
    'in vec2 aPos;',
    'uniform mat3 uCam; uniform vec4 uArea; uniform vec2 uOffset;',
    'uniform float uTime; uniform float uSize; uniform float uSpeed; uniform float uWind; uniform float uSeed;',
    'uniform int uKind;',
    'out vec2 vQ; out float vA; out float vT;',
    'float h1(float n) { return fract(sin(n * 12.9898 + uSeed * 4.1414) * 43758.5453); }',
    'vec2 rot(vec2 v, float a) { float c = cos(a); float s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }',
    'void main() {',
    '  float id = float(gl_InstanceID);',
    '  float r1 = h1(id + 0.13); float r2 = h1(id + 1.71); float r3 = h1(id + 3.37); float r4 = h1(id + 5.93); float r5 = h1(id + 8.11);',
    '  float t = uTime;',
    '  vec2 p = vec2(r1 * uArea.z, r2 * uArea.w);',
    '  float size = uSize; float alpha = 1.0; float ang = 0.0; vec2 stretch = vec2(1.0);',
    '  if (uKind == 0) {', // snow
    '    float z = 0.35 + 0.65 * r3;',
    '    p += vec2(uWind * z * t + sin(t * (0.4 + r5 * 0.8) + r4 * TAU) * 22.0 * z, uSpeed * 70.0 * z * (0.75 + 0.5 * r4) * t);',
    '    size *= 0.3 + z; alpha = 0.45 + 0.55 * z;',
    '  } else if (uKind == 1) {', // rain
    '    float z = 0.4 + 0.6 * r3;',
    '    vec2 v = vec2(uWind * 2.0, uSpeed * 900.0) * z * (0.85 + 0.3 * r4);',
    '    p += v * t;',
    '    ang = atan(-v.x, v.y);',
    '    stretch = vec2(1.0, 6.0 + 10.0 * z * clamp(uSpeed, 0.2, 3.0));',
    '    size *= 0.6 + 0.6 * z; alpha = 0.35 + 0.65 * z;',
    '  } else if (uKind == 2) {', // dust
    '    p += vec2(sin(t * 0.13 * (0.5 + r3) * uSpeed + r4 * TAU) * 70.0 + uWind * t * 0.5, cos(t * 0.11 * (0.5 + r5) * uSpeed + r1 * TAU) * 55.0 + uSpeed * 6.0 * t * (r3 - 0.5));',
    '    size *= 0.4 + r5; alpha = 0.25 + 0.75 * pow(0.5 + 0.5 * sin(t * (0.6 + r4) * uSpeed + r2 * TAU), 2.0);',
    '  } else if (uKind == 3) {', // fireflies
    '    float s = uSpeed * (0.25 + 0.35 * r3);',
    '    p += vec2(sin(t * s + r4 * TAU) + sin(t * s * 1.7 + r5 * 9.0) * 0.5, cos(t * s * 0.9 + r1 * 7.0) + sin(t * s * 1.3 + r2 * 5.0) * 0.5) * 90.0 + vec2(uWind * t, 0.0);',
    '    size *= 0.6 + 0.6 * r5; alpha = pow(0.5 + 0.5 * sin(t * uSpeed * (0.6 + r3 * 1.2) + r4 * TAU), 3.0);',
    '  } else if (uKind == 4) {', // embers: rise from the bottom and fade out
    '    float life = fract(t * uSpeed * (0.05 + 0.07 * r4) + r1);',
    '    p = vec2(r2 * uArea.z + sin(life * 7.0 + r3 * TAU) * 30.0 + uWind * life * 6.0, uArea.w * (1.0 - life));',
    '    size *= (0.5 + 0.8 * r5) * (1.0 - life * 0.6);',
    '    alpha = sin(life * 3.14159) * (0.6 + 0.4 * sin(t * 13.0 * (0.5 + r3) + r4 * 20.0));',
    '  } else if (uKind == 5) {', // bubbles
    '    float z = 0.4 + 0.6 * r3;',
    '    p += vec2(sin(t * (0.8 + r5) * uSpeed + r4 * TAU) * 14.0 + uWind * t * z, -uSpeed * 45.0 * z * (0.7 + 0.6 * r4) * t);',
    '    size *= 0.35 + z * 0.8; alpha = 0.5 + 0.5 * z;',
    '  } else if (uKind == 6) {', // stars
    '    size *= 0.25 + 0.75 * r5 * r5;',
    '    alpha = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(t * uSpeed * (0.5 + 2.0 * r3) + r4 * TAU), 2.0);',
    '    p += vec2(uWind * t * 0.2, 0.0);',
    '  } else {', // petals and leaves
    '    float z = 0.4 + 0.6 * r3;',
    '    p += vec2(uWind * z * t + sin(t * (0.5 + r5) * uSpeed + r4 * TAU) * 40.0 * z, uSpeed * 40.0 * z * (0.7 + 0.6 * r4) * t);',
    '    ang = t * (r5 - 0.5) * 2.5 * uSpeed + r1 * TAU;',
    '    stretch = vec2(0.55 + 0.45 * abs(sin(t * (0.6 + r4) * uSpeed + r2 * 5.0)), 1.0);',
    '    size *= 0.5 + z * 0.8; alpha = 0.6 + 0.4 * z;',
    '  }',
    '  vec2 m = vec2(size * max(stretch.x, stretch.y) + 8.0);',
    '  p = mod(p + m, uArea.zw + 2.0 * m) - m + uArea.xy;',
    '  vec2 local = rot(aPos * size * stretch, ang);',
    '  vec3 c = uCam * vec3(p + uOffset + local, 1.0);',
    '  gl_Position = vec4(c.xy, 0.0, 1.0);',
    '  vQ = aPos * 2.0; vA = alpha; vT = r5;',
    '}',
  ].join('\n');

  var PARTICLE_FS = FS_COMMON + [
    'in vec2 vQ; in float vA; in float vT; out vec4 o;',
    'uniform vec3 uColor; uniform float uOpacity; uniform int uKind;',
    'void main() {',
    '  float r = length(vQ); float a;',
    '  if (uKind == 1) {',
    '    a = (1.0 - smoothstep(0.0, 1.0, abs(vQ.x))) * (1.0 - smoothstep(0.5, 1.0, abs(vQ.y))) * (0.35 + 0.65 * (0.5 + 0.5 * vQ.y));',
    '  } else if (uKind == 3 || uKind == 4) {',
    '    a = (exp(-r * r * 5.0) * 0.7 + exp(-r * r * 40.0)) * (1.0 - smoothstep(0.85, 1.0, r));',
    '  } else if (uKind == 5) {',
    '    float ring = smoothstep(0.62, 0.82, r) * (1.0 - smoothstep(0.86, 1.0, r));',
    '    vec2 hp = vQ - vec2(-0.35, -0.35);',
    '    a = ring * 0.9 + exp(-dot(hp, hp) * 30.0) * 0.8 + 0.08 * (1.0 - smoothstep(0.8, 1.0, r));',
    '  } else if (uKind == 6) {',
    '    float core = exp(-r * r * 18.0);',
    '    float rays = (exp(-abs(vQ.x) * 30.0) + exp(-abs(vQ.y) * 30.0)) * (1.0 - smoothstep(0.0, 1.0, r)) * step(0.75, vT);',
    '    a = core + rays * 0.6;',
    '  } else if (uKind == 7) {',
    '    a = 1.0 - smoothstep(0.72, 1.0, r);',
    '  } else {',
    '    a = pow(1.0 - smoothstep(0.0, 1.0, r), 1.4);',
    '  }',
    '  a = clamp(a, 0.0, 1.0) * vA * uOpacity;',
    '  o = vec4(uColor * a, a);',
    '}',
  ].join('\n');

  var AUDIO_VS = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 aPos;',
    'uniform mat3 uCam; uniform vec2 uOffset;',
    'uniform float uBars[64]; uniform int uN; uniform int uStyle;',
    'uniform vec4 uRect;', // center x, y, width (or ring diameter), max bar height
    'uniform float uGap; uniform float uRot;',
    'out vec2 vQ; out vec2 vSize; out float vV;',
    'vec2 rot(vec2 v, float a) { float c = cos(a); float s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }',
    'void main() {',
    '  int i = gl_InstanceID; float n = float(uN); float v = clamp(uBars[i], 0.0, 1.5);',
    '  vec2 center; vec2 size; float ang = 0.0;',
    '  if (uStyle == 2) {',
    '    float a = (float(i) + 0.5) / n * 6.28318530718 - 1.57079632679;',
    '    float r = uRect.z * 0.5; float hh = max(3.0, v * uRect.w);',
    '    float w = 6.28318530718 * r / n * (1.0 - uGap);',
    '    center = vec2(cos(a), sin(a)) * (r + hh * 0.5); size = vec2(w, hh); ang = a + 1.57079632679;',
    '  } else {',
    '    float slot = uRect.z / n; float bw = slot * (1.0 - uGap);',
    '    float x = -uRect.z * 0.5 + (float(i) + 0.5) * slot;',
    '    float hh = max(bw * 0.5, v * uRect.w * (uStyle == 1 ? 2.0 : 1.0));',
    '    if (uStyle == 0) { center = vec2(x, uRect.w * 0.5 - hh * 0.5); } else { center = vec2(x, 0.0); }',
    '    size = vec2(bw, hh);',
    '  }',
    '  vec2 local = rot(aPos * size, ang);',
    '  vec2 p = uRect.xy + rot(center + local, uRot);',
    '  vec3 c = uCam * vec3(p + uOffset, 1.0);',
    '  gl_Position = vec4(c.xy, 0.0, 1.0);',
    '  vQ = aPos; vSize = size; vV = v;',
    '}',
  ].join('\n');

  var AUDIO_FS = FS_COMMON + [
    'in vec2 vQ; in vec2 vSize; in float vV; out vec4 o;',
    'uniform vec3 uColor; uniform vec3 uColor2; uniform float uOpacity;',
    'void main() {',
    '  vec2 p = vQ * vSize; vec2 hs = vSize * 0.5; float r = min(hs.x, hs.y) * 0.9;',
    '  vec2 q = abs(p) - hs + r;',
    '  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;',
    '  float a = 1.0 - smoothstep(-1.0, 0.5, d);',
    '  vec3 col = mix(uColor, uColor2, clamp(0.5 - vQ.y, 0.0, 1.0) * clamp(vV, 0.0, 1.0));',
    '  a *= uOpacity;',
    '  o = vec4(col * a, a);',
    '}',
  ].join('\n');

  // ------------------------------------------------------------------ engine

  function FweScene(canvas, opts) {
    opts = opts || {};
    this.canvas = canvas;
    this.opts = opts;
    this.fit = opts.fit || 'cover';
    this.maxDpr = opts.maxDpr || 3; // full sharpness on 4K laptop panels at up to 300% scaling
    this.scale = 1;
    this.fps = 0;
    this.time = opts.startTime || 0;
    this.running = false;
    this.scene = null;
    this.baseUrl = '';
    this.values = { speed: 1, parallax: 1, particles: 1 };
    this.parallaxEnabled = opts.parallax !== false;
    this.mouse = { x: 0, y: 0, tx: 0, ty: 0 };
    this.spectrum = new Float32Array(64);
    this.bass = 0;
    this.audioAt = 0;
    this.textures = {}; // url → { tex, w, h, ready, failed, promise, src, mask }
    this.useVariants = opts.variants !== false;
    this.picks = {}; // src -> { dir, scale }: which copy of each image is in use (none: the original)
    this.variantFor = '';
    this.layerData = {}; // layer id → { tex, key, canvas, w, h, bars }
    this.liveMasks = {}; // 'layerId/effectId' → { canvas, tex, dirty }
    this.maskOverlay = null; // { layerId, effectId } (editor)
    this.programs = {};
    this.measuredFps = 60;
    this.lastNow = 0;
    this.lastDraw = 0;
    this.lost = false;
    this.onFrame = null;
    this._loop = this._loop.bind(this);
    var self = this;
    canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); self.lost = true; });
    canvas.addEventListener('webglcontextrestored', function () {
      self.lost = false;
      self._initGL();
      self.textures = {};
      self.layerData = {};
      for (var k in self.liveMasks) self.liveMasks[k].tex = null;
      if (self.scene) self._prepare();
    });
    this._initGL();
  }

  FweScene.prototype._initGL = function () {
    var gl = this.canvas.getContext('webgl2', {
      alpha: false, antialias: true, depth: false, stencil: false, premultipliedAlpha: true,
      preserveDrawingBuffer: !!this.opts.preserveDrawingBuffer,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL 2 is not available on this system');
    this.gl = gl;
    this.programs = {};
    this.maxTex = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096, 8192);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    var mk = function (wrapS, wrapT, mip) {
      var s = gl.createSampler();
      gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, wrapS);
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, wrapT);
      return s;
    };
    this.sClamp = mk(gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE, true);
    this.sRepeat = mk(gl.REPEAT, gl.REPEAT, true);
    // A layer scrolling one way wraps only that way, so its other edges do not bleed into each other.
    this.sRepeatX = mk(gl.REPEAT, gl.CLAMP_TO_EDGE, true);
    this.sRepeatY = mk(gl.CLAMP_TO_EDGE, gl.REPEAT, true);
    this.sMask = mk(gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE, false);
    this.white = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.white);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.generateMipmap(gl.TEXTURE_2D);
  };

  // ---------------------------------------------------------------- programs

  FweScene.prototype._compile = function (key, vsSrc, fsSrc, uniforms) {
    var gl = this.gl;
    if (this.programs[key]) return this.programs[key];
    var make = function (type, src) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        var log = gl.getShaderInfoLog(sh);
        gl.deleteShader(sh);
        throw new Error('Scene shader failed to compile: ' + log);
      }
      return sh;
    };
    var vs = make(gl.VERTEX_SHADER, vsSrc);
    var fs = make(gl.FRAGMENT_SHADER, fsSrc);
    var prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('Scene shader failed to link: ' + gl.getProgramInfoLog(prog));
    var u = {};
    uniforms.forEach(function (n) { u[n] = gl.getUniformLocation(prog, n); });
    var p = { prog: prog, u: u };
    this.programs[key] = p;
    return p;
  };

  FweScene.prototype._layerProgram = function (effects) {
    var sig = effects.map(function (e) { return e.type + (e.mask ? '+m' : ''); }).join(',');
    var names = ['uM', 'uTex', 'uOpacity', 'uTime', 'uBass', 'uSize', 'uTexRes'];
    effects.forEach(function (e, i) { names.push('uA' + i, 'uB' + i); if (e.mask) names.push('uM' + i); });
    return this._compile('layer:' + sig, QUAD_VS, buildLayerFS(effects), names);
  };

  // ---------------------------------------------------------------- resources

  FweScene.prototype._url = function (src) {
    if (!src) return '';
    if (/^(data|blob|file|https?):/i.test(src)) return src;
    try { return new URL(src, this.baseUrl).href; } catch (e) { return src; }
  };

  /** Load an image. src is a path relative to the scene (or a URL); variant is { dir, scale } to load a smaller copy. */
  FweScene.prototype._texture = function (src, isMask, variant) {
    var orig = this._url(src);
    var url = variant ? this._url(variant.dir + '/' + src) : orig;
    if (!url) return null;
    var t = this.textures[url];
    if (t) return t;
    var self = this;
    t = this.textures[url] = { tex: null, w: 0, h: 0, ready: false, failed: false, src: src, mask: !!isMask, scale: variant ? variant.scale : 1 };
    t.promise = new Promise(function (resolve) {
      var img = new Image();
      img.decoding = 'async';
      img.onload = function () {
        (img.decode ? img.decode() : Promise.resolve()).catch(function () {}).then(function () {
          if (self.textures[url] === t && !self.lost) self._upload(t, img, isMask);
          resolve(t);
        });
      };
      img.onerror = function () {
        // No smaller copy of this one: use the original.
        if (url !== orig && t.scale !== 1) { t.scale = 1; img.src = orig; return; }
        t.failed = true;
        resolve(t);
      };
      img.src = url;
    });
    return t;
  };

  /** The image texture to draw for a layer's src: the copy for the current screen size, or while that loads, any loaded copy. */
  FweScene.prototype._image = function (src) {
    if (!src) return null;
    var t = this.textures[this._variantUrl(src, this.picks[src])];
    if (t && t.ready) return t;
    for (var k in this.textures) {
      var o = this.textures[k];
      if (o.ready && !o.mask && o.src === src) return o;
    }
    return t || null;
  };

  FweScene.prototype._variantUrl = function (src, v) {
    return v ? this._url(v.dir + '/' + src) : this._url(src);
  };

  /** Which copy of one image fits the current canvas: the smallest whose scale still covers the
   *  largest size the image is drawn at (12% upscaling allowed), or null for the original. */
  FweScene.prototype._pickVariant = function (src) {
    var list = this.useVariants && this.scene && Array.isArray(this.scene.variants) ? this.scene.variants : [];
    if (!list.length) return null;
    var drawn = 0;
    (this.scene.layers || []).forEach(function (l) {
      if (l.type === 'image' && l.src === src) drawn = Math.max(drawn, Math.abs(num(l.scale, 1)));
    });
    var need = this.camera().k * (drawn || 1) / 1.12;
    var best = null;
    list.forEach(function (v) {
      var s = num(v && v.scale, 0);
      if (!(s > 0 && s < 1) || typeof v.dir !== 'string' || !/^variants\/[\w-]+$/.test(v.dir)) return;
      if (s >= need && (!best || s < best.scale)) best = { dir: v.dir, scale: s };
    });
    return best;
  };

  /** Re-pick the image copies when the canvas size changed; load the new ones, then free the old. */
  FweScene.prototype._updateVariant = function () {
    if (!this.useVariants || !this.scene || !this.scene.variants) return;
    var key = this.canvas.width + 'x' + this.canvas.height + '/' + this.scene.width + 'x' + this.scene.height;
    if (key === this.variantFor) return;
    this.variantFor = key;
    var self = this;
    var picks = {};
    var changed = false;
    (this.scene.layers || []).forEach(function (l) {
      if (l.type !== 'image' || !l.src || l.src in picks) return;
      var v = picks[l.src] = self._pickVariant(l.src);
      var cur = self.picks[l.src];
      if ((v && v.dir) !== (cur && cur.dir)) changed = true;
    });
    if (!changed) return;
    this.picks = picks;
    this._prepare().then(function () {
      if (self.picks !== picks) return;
      for (var k in self.textures) {
        var t = self.textures[k];
        if (t.mask || !t.src) continue;
        if (k !== self._variantUrl(t.src, picks[t.src])) self._drop(k);
      }
    });
  };

  FweScene.prototype._drop = function (url) {
    var t = this.textures[url];
    if (t && t.tex && this.gl && !this.lost) this.gl.deleteTexture(t.tex);
    delete this.textures[url];
  };

  FweScene.prototype._upload = function (t, source, isMask) {
    var gl = this.gl;
    var w = source.naturalWidth || source.width;
    var h = source.naturalHeight || source.height;
    if (!w || !h) { t.failed = true; return; }
    var max = this.maxTex;
    if (w > max || h > max) {
      var k = max / Math.max(w, h);
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * k));
      c.height = Math.max(1, Math.round(h * k));
      c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
      source = c;
    }
    if (!t.tex) t.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !isMask);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (!isMask) gl.generateMipmap(gl.TEXTURE_2D);
    // A smaller copy still stands for the original's size in design pixels.
    var k0 = t.scale > 0 && t.scale < 1 ? t.scale : 1;
    t.w = Math.round(w / k0);
    t.h = Math.round(h / k0);
    t.texW = source.width || w;
    t.texH = source.height || h;
    t.ready = true;
  };

  /** Request every texture the scene needs. Resolves when all have loaded (or failed). */
  FweScene.prototype._prepare = function () {
    var self = this;
    var waits = [];
    (this.scene.layers || []).forEach(function (l) {
      if (l.type === 'image' && l.src) { var t = self._texture(l.src, false, self.picks[l.src]); if (t) waits.push(t.promise); }
      (l.effects || []).forEach(function (e) {
        if (e.mask && !self.liveMasks[l.id + '/' + e.id]) { var m = self._texture(e.mask, true); if (m) waits.push(m.promise); }
      });
    });
    return Promise.all(waits);
  };

  /** Show a scene. baseUrl is the folder its relative asset paths resolve against (ending in "/"). */
  FweScene.prototype.load = function (scene, baseUrl) {
    this.scene = scene;
    if (baseUrl != null) this.baseUrl = baseUrl;
    this.picks = {};
    this.variantFor = '';
    this.resize();
    this._updateVariant();
    return this._prepare();
  };

  /** Call after editing the scene object in place. */
  FweScene.prototype.refresh = function () {
    if (!this.scene) return Promise.resolve();
    var ids = {};
    (this.scene.layers || []).forEach(function (l) { ids[l.id] = true; });
    for (var id in this.layerData) {
      if (!ids[id]) { this._freeLayer(id); }
    }
    return this._prepare();
  };

  FweScene.prototype._freeLayer = function (id) {
    var d = this.layerData[id];
    if (d && d.tex && this.gl && !this.lost) this.gl.deleteTexture(d.tex);
    delete this.layerData[id];
  };

  /** Drop cached image textures (e.g. after an asset file was replaced). */
  FweScene.prototype.forget = function (src) {
    for (var k in this.textures) if (this.textures[k].src === src) this._drop(k);
    this._drop(this._url(src));
  };

  FweScene.prototype.isReady = function () {
    var self = this;
    if (!this.scene) return false;
    return (this.scene.layers || []).every(function (l) {
      if (l.type !== 'image' || !l.src) return true;
      var t = self._image(l.src);
      return !t || t.ready || t.failed;
    });
  };

  FweScene.prototype.failedImages = function () {
    var self = this;
    var out = [];
    (this.scene && this.scene.layers || []).forEach(function (l) {
      if (l.type !== 'image') return;
      var t = self._image(l.src);
      if (!l.src || (t && t.failed)) out.push(l);
    });
    return out;
  };

  // ---------------------------------------------------------------- live masks (editor painting)

  FweScene.prototype.setLiveMask = function (layerId, effectId, canvas) {
    var key = layerId + '/' + effectId;
    var cur = this.liveMasks[key];
    if (!canvas) {
      if (cur && cur.tex && !this.lost) this.gl.deleteTexture(cur.tex);
      delete this.liveMasks[key];
      return;
    }
    this.liveMasks[key] = { canvas: canvas, tex: cur ? cur.tex : null, dirty: true };
  };

  FweScene.prototype.updateLiveMask = function (layerId, effectId) {
    var m = this.liveMasks[layerId + '/' + effectId];
    if (m) m.dirty = true;
  };

  FweScene.prototype._maskTex = function (layer, e) {
    var live = this.liveMasks[layer.id + '/' + e.id];
    if (live) {
      var gl = this.gl;
      if (!live.tex) { live.tex = gl.createTexture(); live.dirty = true; }
      if (live.dirty) {
        gl.bindTexture(gl.TEXTURE_2D, live.tex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, live.canvas);
        live.dirty = false;
      }
      return live.tex;
    }
    if (!e.mask) return null;
    var t = this._texture(e.mask, true);
    return t && t.ready ? t.tex : null;
  };

  // ---------------------------------------------------------------- inputs

  /** Mouse position normalized to -1..1 over the wallpaper. */
  FweScene.prototype.setMouse = function (nx, ny) {
    this.mouse.tx = clamp(num(nx, 0), -1, 1);
    this.mouse.ty = clamp(num(ny, 0), -1, 1);
  };

  /** 128 values: [0..63] left, [64..127] right, ~0..1. */
  FweScene.prototype.setAudio = function (arr) {
    if (!arr || arr.length < 128) return;
    for (var i = 0; i < 64; i++) this.spectrum[i] = Math.max(0, (num(arr[i], 0) + num(arr[i + 64], 0)) * 0.5);
    this.audioAt = global.performance ? global.performance.now() : Date.now();
  };

  FweScene.prototype.setValues = function (v) {
    this.values = Object.assign({ speed: 1, parallax: 1, particles: 1 }, v || {});
  };

  FweScene.prototype.usesAudio = function () {
    return !!(this.scene && (this.scene.layers || []).some(function (l) {
      return l.type === 'audio' || (l.effects || []).some(function (e) { return e.type === 'pulse' && e.on !== false && param(e, 'mode') === 'audio'; });
    }));
  };

  // ---------------------------------------------------------------- geometry

  FweScene.prototype.layerVisible = function (l) {
    if (!l || l.visible === false) return false;
    if (l.exposed && this.values['layer_' + l.id] === false) return false;
    return true;
  };

  /** Size of a layer in its own pixels (before scale). */
  FweScene.prototype.layerSize = function (l) {
    var sc = this.scene || {};
    if (l.type === 'image') {
      var t = this._image(l.src);
      return { w: num(l.w, t && t.w || 512), h: num(l.h, t && t.h || 512) };
    }
    if (l.type === 'text') {
      var d = this.layerData[l.id];
      if (d && d.w) return { w: d.w, h: d.h };
      var size = num(l.size, 96);
      return { w: Math.max(1, String(l.text || '').length) * size * 0.55, h: size * 1.4 };
    }
    if (l.type === 'audio') {
      var w = num(l.w, 1200);
      var h = num(l.h, 220);
      if (l.style === 'circle') return { w: w + 2 * h, h: w + 2 * h };
      return { w: w, h: l.style === 'mirror' ? h * 2 : h };
    }
    if (l.type === 'particles') {
      var a = l.area;
      return a ? { w: num(a.w, sc.width), h: num(a.h, sc.height) } : { w: num(sc.width, 1920), h: num(sc.height, 1080) };
    }
    return { w: num(l.w, sc.width || 1920), h: num(l.h, sc.height || 1080) };
  };

  FweScene.prototype._parallax = function () {
    if (!this.parallaxEnabled || !this.scene) return 0;
    return Math.max(0, num(this.scene.parallax, 1) * num(this.values.parallax, 1));
  };

  /** Center, size and rotation of a layer in design pixels at the current time (motion + parallax). */
  FweScene.prototype.geom = function (l, noAnim) {
    var sc = this.scene;
    var W = num(sc.width, 1920);
    var H = num(sc.height, 1080);
    var sz = this.layerSize(l);
    var scale = num(l.scale, 1);
    var cx = num(l.x, W / 2);
    var cy = num(l.y, H / 2);
    if (l.type === 'particles' && !l.area) { cx = W / 2; cy = H / 2; scale = 1; }
    var rot = num(l.rotation, 0);
    var w = sz.w * scale;
    var h = sz.h * scale;
    if (!noAnim) {
      var mo = l.motion || {};
      var t = this.time;
      var sp = num(mo.speed, 0.2);
      var amt = num(mo.amount, 0);
      switch (mo.type) {
        case 'float': cy += Math.sin(t * sp * TAU) * amt; break;
        case 'drift': {
          var span = W + w;
          cx = (((cx + num(mo.speed, 15) * t + w / 2) % span) + span) % span - w / 2;
          break;
        }
        case 'rotate': rot += num(mo.speed, 6) * t; break;
        case 'rock': rot += amt * Math.sin(t * sp * TAU); break;
        case 'breathe': { var k = 1 + amt / 100 * Math.sin(t * sp * TAU); w *= k; h *= k; break; }
        default: break;
      }
      var par = this._parallax();
      var depth = num(l.depth, 0);
      if (par && depth) {
        cx -= this.mouse.x * depth * par * 0.03 * W;
        cy -= this.mouse.y * depth * par * 0.03 * H;
      }
    }
    return { cx: cx, cy: cy, w: w, h: h, rot: rot * Math.PI / 180, flip: !!l.flip };
  };

  /** Design-space → clip-space mapping for the current canvas size. */
  FweScene.prototype.camera = function () {
    var sc = this.scene;
    var W = num(sc.width, 1920);
    var H = num(sc.height, 1080);
    var vw = this.canvas.width;
    var vh = this.canvas.height;
    var s = this.fit === 'contain' ? Math.min(vw / W, vh / H) : Math.max(vw / W, vh / H);
    var par = this._parallax();
    var z = 1;
    if (par > 0) {
      var maxDepth = 0;
      var self = this;
      (sc.layers || []).forEach(function (l) {
        if ((l.type === 'image' || l.type === 'fill') && self.layerVisible(l)) maxDepth = Math.max(maxDepth, Math.abs(num(l.depth, 0)));
      });
      z = 1 + 0.06 * par * Math.min(2, maxDepth);
    }
    var k = s * z;
    return { W: W, H: H, vw: vw, vh: vh, k: k, a: 2 * k / vw, c: -W * k / vw, d: -2 * k / vh, f: H * k / vh };
  };

  function layerMatrix(cam, g, sx, sy) {
    var cos = Math.cos(g.rot);
    var sin = Math.sin(g.rot);
    var fx = g.flip ? -1 : 1;
    sx *= fx;
    return new Float32Array([
      cam.a * cos * sx, cam.d * sin * sx, 0,
      cam.a * -sin * sy, cam.d * cos * sy, 0,
      cam.a * g.cx + cam.c, cam.d * g.cy + cam.f, 1,
    ]);
  }

  function camMatrix(cam) {
    return new Float32Array([cam.a, 0, 0, 0, cam.d, 0, cam.c, cam.f, 1]);
  }

  /** Design pixels → CSS pixels relative to the canvas element. */
  FweScene.prototype.designToView = function (x, y) {
    var cam = this.camera();
    var css = this.canvas.clientWidth / Math.max(1, this.canvas.width);
    return { x: (cam.vw / 2 + (x - cam.W / 2) * cam.k) * css, y: (cam.vh / 2 + (y - cam.H / 2) * cam.k) * css };
  };

  /** CSS pixels relative to the canvas element → design pixels. */
  FweScene.prototype.viewToDesign = function (x, y) {
    var cam = this.camera();
    var dev = this.canvas.width / Math.max(1, this.canvas.clientWidth);
    return { x: (x * dev - cam.vw / 2) / cam.k + cam.W / 2, y: (y * dev - cam.vh / 2) / cam.k + cam.H / 2 };
  };

  /** CSS pixels per design pixel. */
  FweScene.prototype.viewScale = function () {
    var cam = this.camera();
    return cam.k * this.canvas.clientWidth / Math.max(1, this.canvas.width);
  };

  /** Topmost visible layer under a design-space point (by its box), or null. */
  FweScene.prototype.hitTest = function (x, y, skipIds) {
    var layers = (this.scene && this.scene.layers) || [];
    for (var i = layers.length - 1; i >= 0; i--) {
      var l = layers[i];
      if (!this.layerVisible(l) || l.locked || (skipIds && skipIds[l.id])) continue;
      if (l.type === 'particles' && !l.area) continue;
      var g = this.geom(l);
      var dx = x - g.cx;
      var dy = y - g.cy;
      var c = Math.cos(-g.rot);
      var s = Math.sin(-g.rot);
      var lx = dx * c - dy * s;
      var ly = dx * s + dy * c;
      if (Math.abs(lx) <= Math.abs(g.w) / 2 && Math.abs(ly) <= Math.abs(g.h) / 2) return l;
    }
    return null;
  };

  // ---------------------------------------------------------------- generated textures (text, fill)

  FweScene.prototype._canvasTexture = function (d, canvas) {
    var gl = this.gl;
    if (!d.tex) d.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, d.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
  };

  FweScene.prototype._textTexture = function (l, res) {
    var d = this.layerData[l.id] || (this.layerData[l.id] = {});
    var now = new Date();
    var str = formatText(l.text, !!l.clock24, now);
    var size = clamp(num(l.size, 96), 4, 1000);
    var weight = num(l.weight, 600);
    var font = String(l.font || 'Segoe UI Variable Display').replace(/["\\]/g, '');
    var shadow = clamp(num(l.shadow, 0.4), 0, 1);
    var spacing = num(l.letterSpacing, 0);
    var key = [str, size, weight, font, shadow, spacing, l.color, l.align, l.italic, res].join('§');
    if (d.key === key && d.tex) return d;
    var c = d.canvas || (d.canvas = document.createElement('canvas'));
    var g = c.getContext('2d');
    var fontCss = (l.italic ? 'italic ' : '') + weight + ' ' + size + 'px "' + font + '", "Segoe UI", sans-serif';
    g.font = fontCss;
    try { g.letterSpacing = spacing + 'px'; } catch (e) { /* older engines */ }
    var lines = str.split('\n');
    var widths = lines.map(function (s) { return g.measureText(s || ' ').width; });
    var lineH = size * 1.22;
    var pad = Math.ceil(size * 0.25 + shadow * size * 0.35);
    var w = Math.ceil(Math.max.apply(null, widths.concat([size * 0.3])) + pad * 2);
    var h = Math.ceil(lineH * lines.length + pad * 2);
    var r = clamp(res, 0.5, 4);
    var cw = Math.min(this.maxTex, Math.max(1, Math.round(w * r)));
    var ch = Math.min(this.maxTex, Math.max(1, Math.round(h * r)));
    c.width = cw;
    c.height = ch;
    g = c.getContext('2d');
    g.setTransform(cw / w, 0, 0, ch / h, 0, 0);
    g.font = fontCss;
    try { g.letterSpacing = spacing + 'px'; } catch (e) { /* ignore */ }
    g.textBaseline = 'middle';
    var align = l.align === 'left' || l.align === 'right' ? l.align : 'center';
    g.textAlign = align;
    var x = align === 'left' ? pad : align === 'right' ? w - pad : w / 2;
    if (shadow > 0) {
      g.shadowColor = 'rgba(0,0,0,' + (0.35 + shadow * 0.5) + ')';
      g.shadowBlur = size * 0.25 * shadow;
      g.shadowOffsetY = size * 0.04 * shadow;
    }
    g.fillStyle = cssColor(l.color || '1 1 1');
    lines.forEach(function (s, i) { g.fillText(s, x, pad + lineH * (i + 0.5)); });
    this._canvasTexture(d, c);
    d.key = key;
    d.w = w;
    d.h = h;
    d.texW = cw;
    d.texH = ch;
    return d;
  };

  FweScene.prototype._fillTexture = function (l) {
    var d = this.layerData[l.id] || (this.layerData[l.id] = {});
    var sz = this.layerSize(l);
    var mode = l.fill || 'linear';
    var key = [mode, l.color, l.color2, l.angle, mode === 'solid' ? 0 : Math.round(sz.w / sz.h * 100)].join('§');
    if (d.key === key && d.tex) return d;
    var c = d.canvas || (d.canvas = document.createElement('canvas'));
    if (mode === 'solid') { c.width = 4; c.height = 4; } else {
      var ar = clamp(sz.w / Math.max(1, sz.h), 0.05, 20);
      c.width = ar >= 1 ? 512 : Math.max(8, Math.round(512 * ar));
      c.height = ar >= 1 ? Math.max(8, Math.round(512 / ar)) : 512;
    }
    var g = c.getContext('2d');
    var cw = c.width;
    var ch = c.height;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cw, ch);
    if (mode === 'solid') {
      g.fillStyle = cssColor(l.color || '0.2 0.2 0.3');
      g.fillRect(0, 0, cw, ch);
    } else if (mode === 'radial') {
      // An ellipse that fits the box: the outer color is reached at every edge, so a glow never shows its box.
      g.fillStyle = cssColor(l.color2 || '0.02 0.02 0.05');
      g.fillRect(0, 0, cw, ch);
      g.setTransform(cw / 2, 0, 0, ch / 2, cw / 2, ch / 2);
      var rg = g.createRadialGradient(0, 0, 0, 0, 0, 1);
      rg.addColorStop(0, cssColor(l.color || '0.25 0.3 0.5'));
      rg.addColorStop(1, cssColor(l.color2 || '0.02 0.02 0.05'));
      g.fillStyle = rg;
      g.fillRect(-1, -1, 2, 2);
      g.setTransform(1, 0, 0, 1, 0, 0);
    } else {
      var a = num(l.angle, 180) * Math.PI / 180;
      var dx = Math.sin(a);
      var dy = -Math.cos(a);
      var len = Math.abs(cw * dx) / 2 + Math.abs(ch * dy) / 2;
      var lg = g.createLinearGradient(cw / 2 - dx * len, ch / 2 - dy * len, cw / 2 + dx * len, ch / 2 + dy * len);
      lg.addColorStop(0, cssColor(l.color || '0.25 0.3 0.5'));
      lg.addColorStop(1, cssColor(l.color2 || '0.02 0.02 0.05'));
      g.fillStyle = lg;
      g.fillRect(0, 0, cw, ch);
    }
    this._canvasTexture(d, c);
    d.key = key;
    d.texW = cw;
    d.texH = ch;
    return d;
  };

  // ---------------------------------------------------------------- drawing

  FweScene.prototype._blend = function (mode) {
    var gl = this.gl;
    switch (mode) {
      case 'add': gl.blendFunc(gl.ONE, gl.ONE); break;
      case 'screen': gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR); break;
      case 'multiply': gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA); break;
      default: gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); break;
    }
  };

  function effectUniforms(e) {
    var p = function (k) { return param(e, k); };
    switch (e.type) {
      case 'ripple': return [[num(p('strength'), 5), num(p('scale'), 36), num(p('speed'), 0.8), 0], [0, 0, 0, 0]];
      case 'waves': return [[num(p('strength'), 6), num(p('wavelength'), 140), num(p('speed'), 0.5), num(p('angle'), 90) * Math.PI / 180], [0, 0, 0, 0]];
      case 'sway': return [[num(p('strength'), 8), num(p('speed'), 0.4), num(p('angle'), 0) * Math.PI / 180, num(p('variation'), 3)], [0, 0, 0, 0]];
      case 'scroll': return [[num(p('speedX'), 20), num(p('speedY'), 0), 0, 0], [0, 0, 0, 0]];
      case 'pulse': {
        var mode = { smooth: 0, flicker: 1, audio: 2 }[p('mode')] || 0;
        return [[num(p('amount'), 0.4), num(p('speed'), 0.5), mode, p('target') === 'opacity' ? 1 : 0], [0, 0, 0, 0]];
      }
      case 'color': {
        var t = rgb(p('tint'), '1 0.6 0.3');
        return [[num(p('brightness'), 1), num(p('contrast'), 1), num(p('saturation'), 1), num(p('hue'), 0) * Math.PI / 180], [t[0], t[1], t[2], num(p('tintAmount'), 0)]];
      }
      case 'blur': return [[num(p('radius'), 6), 0, 0, 0], [0, 0, 0, 0]];
      default: return [[0, 0, 0, 0], [0, 0, 0, 0]];
    }
  }

  FweScene.prototype._drawQuadLayer = function (l, cam) {
    var gl = this.gl;
    var tex;
    var texW;
    var texH;
    var size = this.layerSize(l);
    if (l.type === 'image') {
      var t = this._image(l.src);
      if (!t || !t.ready) return;
      tex = t.tex; texW = t.texW; texH = t.texH;
    } else if (l.type === 'text') {
      var res = Math.ceil(clamp(cam.k * num(l.scale, 1), 0.5, 4) * 2) / 2;
      var td = this._textTexture(l, res);
      tex = td.tex; texW = td.texW; texH = td.texH;
      size = { w: td.w, h: td.h };
    } else {
      var fd = this._fillTexture(l);
      tex = fd.tex; texW = fd.texW; texH = fd.texH;
    }
    var self = this;
    var effects = (l.effects || []).filter(function (e) { return e.on !== false && EFFECTS[e.type]; }).slice(0, MAX_EFFECTS);
    var resolved = effects.map(function (e) {
      var mt = self._maskTex(l, e);
      return { e: e, type: e.type, mask: !!mt, maskTex: mt };
    });
    var prog;
    try { prog = this._layerProgram(resolved); } catch (err) {
      if (!this._warned) { this._warned = true; console.error(err.message); }
      return;
    }
    var g = this.geom(l);
    gl.useProgram(prog.prog);
    var u = prog.u;
    gl.uniformMatrix3fv(u.uM, false, layerMatrix(cam, g, g.w, g.h));
    gl.uniform1f(u.uOpacity, clamp(num(l.opacity, 1), 0, 1));
    gl.uniform1f(u.uTime, this.time);
    gl.uniform1f(u.uBass, this.bass);
    gl.uniform2f(u.uSize, Math.max(1, size.w), Math.max(1, size.h));
    gl.uniform2f(u.uTexRes, texW || size.w, texH || size.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    var wrapX = false;
    var wrapY = false;
    resolved.forEach(function (r) {
      if (r.type !== 'scroll') return;
      var a = effectUniforms(r.e)[0];
      if (a[0]) wrapX = true;
      if (a[1]) wrapY = true;
    });
    gl.bindSampler(0, wrapX && wrapY ? this.sRepeat : wrapX ? this.sRepeatX : wrapY ? this.sRepeatY : this.sClamp);
    gl.uniform1i(u.uTex, 0);
    var unit = 1;
    resolved.forEach(function (r, i) {
      var v = effectUniforms(r.e);
      gl.uniform4fv(u['uA' + i], v[0]);
      gl.uniform4fv(u['uB' + i], v[1]);
      if (r.mask) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, r.maskTex);
        gl.bindSampler(unit, self.sMask);
        gl.uniform1i(u['uM' + i], unit);
        unit++;
      }
    });
    this._blend(l.blend);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    for (var k = 1; k < unit; k++) gl.bindSampler(k, null);
    gl.activeTexture(gl.TEXTURE0);
  };

  FweScene.prototype._drawParticles = function (l, cam) {
    var gl = this.gl;
    var preset = PARTICLES[l.preset] ? l.preset : 'snow';
    var def = PARTICLES[preset];
    var count = Math.round(clamp(num(l.count, def.count), 0, 8000) * clamp(num(this.values.particles, 1), 0, 3));
    if (count <= 0) return;
    var p = this._compile('particles', PARTICLE_VS, PARTICLE_FS,
      ['uCam', 'uArea', 'uOffset', 'uTime', 'uSize', 'uSpeed', 'uWind', 'uSeed', 'uKind', 'uColor', 'uOpacity']);
    var sc = this.scene;
    var W = num(sc.width, 1920);
    var H = num(sc.height, 1080);
    // With an area the particles stay inside that box, which is positioned like any other layer.
    // Without one they fill the whole canvas; geom() then only carries motion and parallax.
    var g = this.geom(l);
    var ax = 0;
    var ay = 0;
    var aw = W;
    var ah = H;
    var ox = g.cx - W / 2;
    var oy = g.cy - H / 2;
    if (l.area) {
      aw = Math.abs(g.w);
      ah = Math.abs(g.h);
      ax = g.cx - aw / 2;
      ay = g.cy - ah / 2;
      ox = 0;
      oy = 0;
    }
    var c = rgb(l.color, def.color);
    gl.useProgram(p.prog);
    var u = p.u;
    gl.uniformMatrix3fv(u.uCam, false, camMatrix(cam));
    gl.uniform4f(u.uArea, ax, ay, Math.max(1, aw), Math.max(1, ah));
    gl.uniform2f(u.uOffset, ox, oy);
    gl.uniform1f(u.uTime, this.time + 37.0);
    gl.uniform1f(u.uSize, Math.max(0.2, num(l.size, def.size)));
    gl.uniform1f(u.uSpeed, num(l.speed, def.speed));
    gl.uniform1f(u.uWind, num(l.wind, def.wind));
    gl.uniform1f(u.uSeed, hashSeed(l.id));
    gl.uniform1i(u.uKind, PARTICLE_KIND[preset]);
    gl.uniform3f(u.uColor, c[0], c[1], c[2]);
    gl.uniform1f(u.uOpacity, clamp(num(l.opacity, def.opacity), 0, 1));
    this._blend(l.blend || def.blend);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
  };

  FweScene.prototype._drawAudio = function (l, cam, dt) {
    var gl = this.gl;
    var d = this.layerData[l.id] || (this.layerData[l.id] = {});
    var n = Math.round(clamp(num(l.bars, 48), 4, 64));
    if (!d.bars || d.bars.length !== 64) d.bars = new Float32Array(64);
    var sens = num(l.sensitivity, 1);
    var smooth = clamp(num(l.smoothing, 0.6), 0, 0.98);
    var kUp = 1 - Math.exp(-dt * 30);
    var kDown = 1 - Math.exp(-dt * (1.5 + (1 - smooth) * 18));
    var live = this.audioAt && ((global.performance ? global.performance.now() : Date.now()) - this.audioAt) < 1500;
    for (var i = 0; i < n; i++) {
      var a = Math.floor(i * 64 / n);
      var b = Math.max(a + 1, Math.floor((i + 1) * 64 / n));
      var s = 0;
      for (var j = a; j < b; j++) s += live ? this.spectrum[j] : 0;
      var v = Math.min(1.5, (s / (b - a)) * sens * (1 + i / n * 0.6));
      d.bars[i] += (v - d.bars[i]) * (v > d.bars[i] ? kUp : kDown);
    }
    var p = this._compile('audio', AUDIO_VS, AUDIO_FS,
      ['uCam', 'uOffset', 'uBars', 'uN', 'uStyle', 'uRect', 'uGap', 'uRot', 'uColor', 'uColor2', 'uOpacity']);
    var g = this.geom(l);
    var scale = num(l.scale, 1);
    var c1 = rgb(l.color, '0.55 0.5 1');
    var c2 = rgb(l.color2 || l.color, '0.25 0.85 0.8');
    gl.useProgram(p.prog);
    var u = p.u;
    gl.uniformMatrix3fv(u.uCam, false, camMatrix(cam));
    gl.uniform2f(u.uOffset, 0, 0);
    gl.uniform1fv(u.uBars, d.bars);
    gl.uniform1i(u.uN, n);
    var style = AUDIO_STYLES[l.style] == null ? 0 : AUDIO_STYLES[l.style];
    gl.uniform1i(u.uStyle, style);
    gl.uniform4f(u.uRect, g.cx, g.cy, num(l.w, 1200) * scale, num(l.h, 220) * scale);
    gl.uniform1f(u.uGap, clamp(num(l.gap, 0.35), 0, 0.95));
    gl.uniform1f(u.uRot, g.rot);
    gl.uniform3f(u.uColor, c1[0], c1[1], c1[2]);
    gl.uniform3f(u.uColor2, c2[0], c2[1], c2[2]);
    gl.uniform1f(u.uOpacity, clamp(num(l.opacity, 1), 0, 1));
    this._blend(l.blend);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
  };

  FweScene.prototype._drawMaskOverlay = function (l, cam) {
    var gl = this.gl;
    var o = this.maskOverlay;
    var e = (l.effects || []).find(function (x) { return x.id === o.effectId; });
    if (!e) return;
    var tex = this._maskTex(l, e);
    var p = this._compile('mask', QUAD_VS, MASK_FS, ['uM', 'uMask', 'uHas']);
    var g = this.geom(l);
    gl.useProgram(p.prog);
    gl.uniformMatrix3fv(p.u.uM, false, layerMatrix(cam, g, g.w, g.h));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex || this.white);
    gl.bindSampler(0, this.sMask);
    gl.uniform1i(p.u.uMask, 0);
    gl.uniform1f(p.u.uHas, tex ? 1 : 0);
    this._blend('normal');
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  };

  FweScene.prototype._drawVignette = function (amt) {
    var gl = this.gl;
    var p = this._compile('vignette', QUAD_VS, VIGNETTE_FS, ['uM', 'uAmt', 'uAspect']);
    gl.useProgram(p.prog);
    gl.uniformMatrix3fv(p.u.uM, false, new Float32Array([2, 0, 0, 0, 2, 0, 0, 0, 1]));
    gl.uniform1f(p.u.uAmt, amt);
    var vw = this.canvas.width;
    var vh = this.canvas.height;
    gl.uniform2f(p.u.uAspect, vw >= vh ? vw / vh : 1, vw >= vh ? 1 : vh / vw);
    this._blend('normal');
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  };

  FweScene.prototype.resize = function () {
    var dpr = Math.min(global.devicePixelRatio || 1, this.maxDpr);
    var w = Math.max(1, Math.round(this.canvas.clientWidth * dpr * this.scale));
    var h = Math.max(1, Math.round(this.canvas.clientHeight * dpr * this.scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  };

  FweScene.prototype.draw = function (dt) {
    var gl = this.gl;
    var sc = this.scene;
    if (!sc || this.lost) return;
    dt = dt || 0;
    this.resize();
    this._updateVariant();
    var k = 1 - Math.exp(-dt * 3.5);
    this.mouse.x += (this.mouse.tx - this.mouse.x) * k;
    this.mouse.y += (this.mouse.ty - this.mouse.y) * k;
    var bassNow = 0;
    var live = this.audioAt && ((global.performance ? global.performance.now() : Date.now()) - this.audioAt) < 1500;
    if (live) for (var i = 0; i < 6; i++) bassNow += this.spectrum[i];
    bassNow = Math.min(1, bassNow / 6 * 1.4);
    this.bass += (bassNow - this.bass) * (bassNow > this.bass ? 1 - Math.exp(-dt * 30) : 1 - Math.exp(-dt * 6));

    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    var bg = rgb(sc.background, '0 0 0');
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    var cam = this.camera();
    var layers = sc.layers || [];
    var overlayLayer = null;
    for (var li = 0; li < layers.length; li++) {
      var l = layers[li];
      if (this.maskOverlay && this.maskOverlay.layerId === l.id) overlayLayer = l;
      if (!this.layerVisible(l)) continue;
      if (num(l.opacity, 1) <= 0) continue;
      try {
        if (l.type === 'particles') this._drawParticles(l, cam);
        else if (l.type === 'audio') this._drawAudio(l, cam, dt);
        else this._drawQuadLayer(l, cam);
      } catch (err) {
        if (!this._warned) { this._warned = true; console.error('[scene] layer failed', err); }
      }
    }
    var vig = clamp(num(sc.vignette, 0), 0, 1);
    if (vig > 0) this._drawVignette(vig);
    if (overlayLayer) this._drawMaskOverlay(overlayLayer, cam);
    gl.bindSampler(0, null);
  };

  FweScene.prototype._loop = function (now) {
    if (!this.running) return;
    this.raf = global.requestAnimationFrame(this._loop);
    if (this.fps > 0 && this.lastDraw && now - this.lastDraw < 1000 / this.fps - 2) return;
    var dt = this.lastNow ? Math.min(0.1, (now - this.lastNow) / 1000) : 0;
    this.lastNow = now;
    this.lastDraw = now;
    if (dt > 0) this.measuredFps = this.measuredFps * 0.9 + (1 / dt) * 0.1;
    this.time += dt * clamp(num(this.values.speed, 1), 0, 10);
    this.draw(dt);
    if (this.onFrame) this.onFrame(this, dt);
  };

  FweScene.prototype.start = function () {
    if (this.running) return;
    this.running = true;
    this.lastNow = 0;
    this.lastDraw = 0;
    this.raf = global.requestAnimationFrame(this._loop);
  };

  FweScene.prototype.stop = function () {
    this.running = false;
    if (this.raf) global.cancelAnimationFrame(this.raf);
    this.raf = 0;
  };

  FweScene.prototype.destroy = function () {
    this.stop();
    var gl = this.gl;
    if (gl && !this.lost) {
      var ext = gl.getExtension('WEBGL_lose_context');
      if (ext) ext.loseContext();
    }
    this.textures = {};
    this.layerData = {};
    this.liveMasks = {};
  };

  FweScene.EFFECTS = EFFECTS;
  FweScene.MOTIONS = MOTIONS;
  FweScene.PARTICLES = PARTICLES;
  FweScene.AUDIO_STYLES = AUDIO_STYLES;
  FweScene.BLENDS = BLENDS;
  FweScene.MAX_EFFECTS = MAX_EFFECTS;
  FweScene.formatText = formatText;
  FweScene.effectParam = param;

  global.FweScene = FweScene;
})(window);
