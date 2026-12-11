'use strict';
// Property schemas. Web wallpapers bring their own (project.json "general.properties"); the built-in
// renderer types (video / image / shader / scene) get these generated schemas. Scenes add one toggle
// per layer their creator exposed. All use the same format so the UI renders one kind of form.

const FILTERS = {
  brightness: { order: 100, text: 'Brightness', type: 'slider', value: 100, min: 0, max: 200, step: 1, group: 'Adjustments' },
  contrast: { order: 101, text: 'Contrast', type: 'slider', value: 100, min: 0, max: 200, step: 1, group: 'Adjustments' },
  saturation: { order: 102, text: 'Saturation', type: 'slider', value: 100, min: 0, max: 200, step: 1, group: 'Adjustments' },
  hue: { order: 103, text: 'Hue shift', type: 'slider', value: 0, min: -180, max: 180, step: 1, group: 'Adjustments' },
  blur: { order: 104, text: 'Blur', type: 'slider', value: 0, min: 0, max: 30, step: 0.5, group: 'Adjustments' },
};

const FIT = {
  order: 0, text: 'Scaling', type: 'combo', value: 'cover',
  options: [
    { label: 'Fill screen (crop)', value: 'cover' },
    { label: 'Fit (letterbox)', value: 'contain' },
    { label: 'Stretch', value: 'fill' },
    { label: 'Original size', value: 'none' },
  ],
};
const ALIGN = {
  order: 1, text: 'Alignment', type: 'combo', value: 'center',
  options: [
    { label: 'Center', value: 'center' },
    { label: 'Top', value: 'top' },
    { label: 'Bottom', value: 'bottom' },
    { label: 'Left', value: 'left' },
    { label: 'Right', value: 'right' },
  ],
};
const BG = { order: 2, text: 'Background color', type: 'color', value: '0 0 0', condition: "fit.value == 'contain' || fit.value == 'none'" };

const TYPE_SCHEMAS = {
  video: {
    fit: FIT,
    align: ALIGN,
    bgcolor: BG,
    rate: { order: 10, text: 'Playback speed', type: 'slider', value: 1, min: 0.25, max: 2, step: 0.05 },
    audio: { order: 11, text: 'Play sound', type: 'bool', value: true },
    volume: { order: 12, text: 'Volume', type: 'slider', value: 70, min: 0, max: 100, step: 1, condition: 'audio.value == true' },
    mirror: { order: 13, text: 'Mirror horizontally', type: 'bool', value: false },
    ...FILTERS,
  },
  image: {
    fit: FIT,
    align: ALIGN,
    bgcolor: BG,
    motion: {
      order: 10, text: 'Motion', type: 'combo', value: 'none',
      options: [
        { label: 'None', value: 'none' },
        { label: 'Slow zoom', value: 'zoom' },
        { label: 'Slow pan', value: 'pan' },
        { label: 'Mouse parallax', value: 'parallax' },
      ],
    },
    motionspeed: { order: 11, text: 'Motion speed', type: 'slider', value: 1, min: 0.2, max: 4, step: 0.1, condition: "motion.value == 'zoom' || motion.value == 'pan'" },
    parallax: { order: 12, text: 'Parallax strength', type: 'slider', value: 30, min: 5, max: 100, step: 1, condition: "motion.value == 'parallax'" },
    mirror: { order: 13, text: 'Mirror horizontally', type: 'bool', value: false },
    ...FILTERS,
  },
  shader: {
    speed: { order: 0, text: 'Speed', type: 'slider', value: 1, min: 0, max: 4, step: 0.05 },
    renderscale: { order: 1, text: 'Render resolution', type: 'slider', value: 1, min: 0.25, max: 1, step: 0.05 },
    mouse: { order: 2, text: 'React to mouse', type: 'bool', value: true },
    brightness: FILTERS.brightness,
    saturation: FILTERS.saturation,
    hue: FILTERS.hue,
  },
  scene: {
    speed: { order: 0, text: 'Animation speed', type: 'slider', value: 1, min: 0, max: 3, step: 0.05 },
    parallax: { order: 1, text: 'Mouse parallax', type: 'slider', value: 1, min: 0, max: 3, step: 0.05 },
    particles: { order: 2, text: 'Particle amount', type: 'slider', value: 1, min: 0, max: 3, step: 0.05 },
    renderscale: { order: 3, text: 'Render resolution', type: 'slider', value: 1, min: 0.25, max: 1, step: 0.05 },
    brightness: FILTERS.brightness,
    saturation: FILTERS.saturation,
    hue: FILTERS.hue,
  },
};

const WEB_EXTRA = {
  fwe_audio: { order: 1000, text: 'Allow sound', type: 'bool', value: true, group: 'Page' },
  fwe_zoom: { order: 1001, text: 'Page zoom (%)', type: 'slider', value: 100, min: 25, max: 300, step: 5, group: 'Page' },
};

const SUPPORTED_TYPES = new Set(['slider', 'color', 'bool', 'combo', 'textinput', 'text', 'file', 'directory']);

const KNOWN_LABELS = {
  ui_browse_properties_scheme_color: 'Scheme color',
  ui_browse_properties_alignment: 'Alignment',
  ui_browse_properties_background_color: 'Background color',
};

/** Turn project.json labels (which may contain HTML or localization keys) into plain text. */
function cleanLabel(text, fallback) {
  let s = String(text ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) s = String(fallback ?? '');
  if (KNOWN_LABELS[s]) return KNOWN_LABELS[s];
  if (/^ui_[a-z0-9_]+$/i.test(s)) {
    s = s.replace(/^ui_(browse_properties_)?/i, '').replace(/_/g, ' ');
    s = s.charAt(0).toUpperCase() + s.slice(1);
  }
  return s;
}

/** Normalize a Wallpaper Engine style property map loaded from project.json. */
function normalizeProjectProps(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  let i = 0;
  for (const [key, def] of Object.entries(raw)) {
    if (!def || typeof def !== 'object') continue;
    const type = String(def.type || '').toLowerCase();
    if (!SUPPORTED_TYPES.has(type)) continue;
    const d = { type, text: cleanLabel(def.text, key), order: Number.isFinite(def.order) ? def.order : i };
    if (def.condition) d.condition = String(def.condition);
    if (type === 'slider') {
      d.min = Number(def.min ?? 0);
      d.max = Number(def.max ?? 100);
      if (def.step) d.step = Number(def.step);
      else if (def.fraction) d.step = def.precision ? Math.pow(10, -Number(def.precision)) : 0.01;
      else d.step = 1;
      d.value = Number(def.value ?? d.min);
    } else if (type === 'bool') {
      d.value = def.value === true || def.value === 'true' || def.value === 1;
    } else if (type === 'combo') {
      d.options = Array.isArray(def.options)
        ? def.options.map((o) => ({ label: cleanLabel(o.label, o.value), value: o.value }))
        : [];
      d.value = def.value ?? (d.options[0] && d.options[0].value);
    } else if (type === 'color') {
      d.value = typeof def.value === 'string' ? def.value : '1 1 1';
    } else if (type === 'text') {
      d.value = '';
    } else {
      d.value = def.value ?? '';
      if (type === 'file' && def.fileType) d.fileType = String(def.fileType);
    }
    out[key] = d;
    i++;
  }
  return out;
}

/** Full schema (key → definition) for an item. */
function schemaFor(item) {
  if (item.type === 'scene') return { ...TYPE_SCHEMAS.scene, ...(item.propDefs || {}) };
  if (TYPE_SCHEMAS[item.type]) return TYPE_SCHEMAS[item.type];
  if (item.type === 'web' || item.type === 'url') return { ...(item.propDefs || {}), ...WEB_EXTRA };
  return {};
}

/** Effective values: schema defaults overridden by the user's saved values. */
function valuesFor(item) {
  const schema = schemaFor(item);
  const out = {};
  for (const [k, def] of Object.entries(schema)) {
    if (def.type === 'text') continue;
    out[k] = item.values && k in item.values ? item.values[k] : def.value;
  }
  return out;
}

/** Values in the shape web wallpapers expect: { key: { value, type } }. Internal fwe_* keys excluded. */
function toWebProperties(item, values) {
  const schema = schemaFor(item);
  const out = {};
  for (const [k, v] of Object.entries(values)) {
    if (k.startsWith('fwe_')) continue;
    const def = schema[k];
    out[k] = { value: v, type: def ? def.type : undefined };
  }
  return out;
}

module.exports = { TYPE_SCHEMAS, WEB_EXTRA, normalizeProjectProps, schemaFor, valuesFor, toWebProperties, cleanLabel };
