'use strict';
// Scene wallpapers on disk. Each scene is a folder under <userData>/scenes/<id>/ holding scene.json,
// the images it uses (assets/) and painted effect masks (masks/). The editor works in that folder
// directly; images are copied in when added, scene.json and masks are written on save, and files no
// longer referenced are removed on save. A folder with a scene.json can be exported and imported.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const paths = require('./paths');

const FORMAT = 'fwe-scene';
const ID_RE = /^[a-f0-9]{12}$/;
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.jfif', '.png', '.apng', '.gif', '.webp', '.avif', '.bmp', '.svg']);
const DRAFT_MAX_AGE_MS = 24 * 3600 * 1000;

function newId() {
  return crypto.randomBytes(6).toString('hex');
}

function root() {
  return paths.ensureDir(path.join(paths.data(), 'scenes'));
}

function dirOf(sceneId) {
  if (!ID_RE.test(String(sceneId || ''))) throw new Error('Invalid scene id');
  return path.join(root(), sceneId);
}

function baseUrl(sceneId) {
  return paths.fileUrl(dirOf(sceneId) + path.sep);
}

function readJson(file) {
  let s = fs.readFileSync(file, 'utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  return JSON.parse(s);
}

function isSceneJson(obj) {
  return !!obj && typeof obj === 'object' && obj.format === FORMAT && Array.isArray(obj.layers);
}

function isSceneFolder(dir) {
  try { return isSceneJson(readJson(path.join(dir, 'scene.json'))); } catch { return false; }
}

function emptyScene(opts = {}) {
  return {
    format: FORMAT,
    version: 1,
    title: opts.title || 'My scene',
    width: Math.round(opts.width || 1920),
    height: Math.round(opts.height || 1080),
    background: '0.03 0.04 0.07',
    parallax: 1,
    vignette: 0,
    layers: [],
  };
}

/** A new, empty scene folder (a draft until it is saved to the library). */
function createDraft() {
  const sceneId = newId();
  const dir = dirOf(sceneId);
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  return { sceneId, dir, baseUrl: baseUrl(sceneId) };
}

function safeName(name) {
  const ext = path.extname(name).toLowerCase();
  const base = path.basename(name, path.extname(name)).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'image';
  return { base, ext };
}

/** Copy an image into the scene's assets folder. Returns its path relative to the scene folder. */
function addImage(sceneId, file) {
  const ext = path.extname(file).toLowerCase();
  if (!IMAGE_EXT.has(ext)) throw new Error('Not a supported image: ' + path.basename(file));
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error('Not a file: ' + file);
  const dir = path.join(dirOf(sceneId), 'assets');
  fs.mkdirSync(dir, { recursive: true });
  const { base } = safeName(path.basename(file));
  // Same file added twice (same name and size) is reused.
  let name = base + ext;
  for (let i = 2; fs.existsSync(path.join(dir, name)); i++) {
    try {
      if (fs.statSync(path.join(dir, name)).size === st.size) return 'assets/' + name;
    } catch { /* fall through */ }
    name = base + '-' + i + ext;
  }
  fs.copyFileSync(file, path.join(dir, name));
  return 'assets/' + name;
}

/** Every relative file path a scene refers to. */
function referencedFiles(scene) {
  const set = new Set();
  for (const l of scene.layers || []) {
    if (l && typeof l.src === 'string') set.add(path.normalize(l.src).toLowerCase());
    for (const e of (l && l.effects) || []) if (e && typeof e.mask === 'string') set.add(path.normalize(e.mask).toLowerCase());
  }
  return set;
}

/** Remove files in assets/ and masks/ that the scene no longer uses. */
function collectGarbage(sceneId, scene) {
  const dir = dirOf(sceneId);
  const used = referencedFiles(scene);
  for (const sub of ['assets', 'masks']) {
    let entries = [];
    try { entries = fs.readdirSync(path.join(dir, sub)); } catch { continue; }
    for (const f of entries) {
      const rel = path.normalize(sub + '/' + f).toLowerCase();
      if (!used.has(rel)) fs.rmSync(path.join(dir, sub, f), { force: true, recursive: true });
    }
  }
}

/** Keep only what the renderer needs, with sane types; refuses paths that escape the folder. */
function sanitize(scene) {
  if (!isSceneJson(scene)) throw new Error('Not a scene');
  const clean = JSON.parse(JSON.stringify(scene));
  const okRel = (p) => typeof p === 'string' && /^(assets|masks)\/[^\\/:*?"<>|]+$/.test(p) && !p.includes('..');
  clean.version = 1;
  clean.width = Math.max(64, Math.min(16384, Math.round(Number(clean.width) || 1920)));
  clean.height = Math.max(64, Math.min(16384, Math.round(Number(clean.height) || 1080)));
  clean.title = String(clean.title || 'My scene').slice(0, 200);
  clean.layers = clean.layers.filter((l) => l && typeof l === 'object' && typeof l.id === 'string').slice(0, 200);
  for (const l of clean.layers) {
    if (l.src != null && !okRel(l.src)) delete l.src;
    if (!Array.isArray(l.effects)) l.effects = [];
    for (const e of l.effects) if (e.mask != null && !okRel(e.mask)) e.mask = null;
  }
  if (Array.isArray(clean.variants)) {
    clean.variants = clean.variants
      .filter((v) => v && typeof v.dir === 'string' && /^variants\/[a-z0-9-]+$/.test(v.dir) && Number(v.scale) > 0.05 && Number(v.scale) < 1)
      .map((v) => ({ name: String(v.name || v.dir.slice(9)).slice(0, 20), dir: v.dir, scale: Number(v.scale) }))
      .slice(0, 4);
    if (!clean.variants.length) delete clean.variants;
  } else delete clean.variants;
  return clean;
}

// ------------------------------------------------------------------ resolution variants
// A scene whose pictures are sharper than Full HD also keeps smaller copies of its images
// (variants/<name>/assets/...), so a 1080p or 2K screen does not decode and hold 4K textures. The renderer
// picks, per image, the smallest copy still sharp at the size it is drawn, and falls back to the original
// for anything missing. Pictures can be sharper than the design canvas: a 3840 x 2160 photo placed at
// scale 0.5 in a 1920 x 1080 scene makes it a 4K scene.

const VARIANT_TARGETS = [
  { name: '2K', dir: 'variants/2k', short: 1440 },
  { name: '1080p', dir: 'variants/1080p', short: 1080 },
];
const VARIANT_EXT = new Set(['.png', '.jpg', '.jpeg', '.jfif']); // what nativeImage can decode and encode

/**
 * The short side, in screen pixels, at which a scene's big pictures are shown 1:1: the design canvas's
 * short side times the pixel density of its sharpest image covering at least a quarter of the canvas.
 */
function effectiveShort(scene) {
  const W = Number(scene.width) || 1920;
  const H = Number(scene.height) || 1080;
  let density = 0;
  for (const l of scene.layers || []) {
    if (l.type !== 'image') continue;
    const s = Math.abs(Number(l.scale) || 1);
    const w = Number(l.w) || 0;
    const h = Number(l.h) || 0;
    if (w * s * h * s >= 0.25 * W * H) density = Math.max(density, 1 / s);
  }
  density = Math.min(4, Math.max(0.25, density || 1));
  return Math.round(Math.min(W, H) * density);
}

/** The smaller copies a scene gets: [{ name, dir, scale }], scale being the size of a copy against its original. */
function variantTargets(scene) {
  const short = effectiveShort(scene);
  return VARIANT_TARGETS.filter((t) => t.short <= short * 0.9).map((t) => ({ name: t.name, dir: t.dir, scale: Math.round(t.short / short * 10000) / 10000 }));
}

/** Short names of a scene's resolutions, biggest first, e.g. ['4K', '2K', '1080p']. */
function resolutionNames(scene) {
  const short = effectiveShort(scene);
  const own = short >= 2100 ? '4K' : short >= 1400 ? '2K' : short >= 1060 ? '1080p' : short + 'p';
  return [own, ...(scene.variants || []).map((v) => v.name).filter((n) => n !== own)];
}

const tick = () => new Promise((r) => setImmediate(r));

/**
 * Bring a saved scene's smaller copies up to date: write missing or outdated ones, delete those of images
 * the scene no longer uses, and record them in scene.json. Works on any scene folder. Returns the scene.
 */
async function buildVariants(dir) {
  const { nativeImage } = require('electron');
  const file = path.join(dir, 'scene.json');
  const scene = sanitize(readJson(file));
  const targets = variantTargets(scene);
  const images = [...new Set((scene.layers || []).filter((l) => l.type === 'image' && typeof l.src === 'string').map((l) => l.src))]
    .filter((src) => VARIANT_EXT.has(path.extname(src).toLowerCase()));
  const keep = new Set();
  for (const t of targets) {
    for (const src of images) {
      const from = path.join(dir, src);
      const to = path.join(dir, t.dir, src);
      keep.add(path.normalize(to).toLowerCase());
      let srcStat;
      try { srcStat = fs.statSync(from); } catch { continue; }
      try { if (fs.statSync(to).mtimeMs >= srcStat.mtimeMs) continue; } catch { /* not made yet */ }
      await tick(); // let other IPC through between images: decoding and encoding are synchronous
      const img = nativeImage.createFromPath(from);
      if (img.isEmpty()) continue;
      const { width, height } = img.getSize();
      const w = Math.max(1, Math.round(width * t.scale));
      const h = Math.max(1, Math.round(height * t.scale));
      const small = img.resize({ width: w, height: h, quality: 'best' });
      const jpeg = /\.(jpe?g|jfif)$/i.test(src);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to + '.tmp', jpeg ? small.toJPEG(92) : small.toPNG());
      fs.renameSync(to + '.tmp', to);
    }
  }
  // Remove copies of images that are gone, and whole resolutions the scene no longer needs.
  const prune = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { prune(p); try { fs.rmdirSync(p); } catch { /* not empty */ } } else if (!keep.has(path.normalize(p).toLowerCase())) fs.rmSync(p, { force: true });
    }
  };
  prune(path.join(dir, 'variants'));
  try { fs.rmdirSync(path.join(dir, 'variants')); } catch { /* in use */ }
  const before = JSON.stringify(scene.variants || null);
  if (targets.length && images.length) scene.variants = targets;
  else delete scene.variants;
  if (JSON.stringify(scene.variants || null) !== before) {
    fs.writeFileSync(file + '.tmp', JSON.stringify(scene, null, 1), 'utf8');
    fs.renameSync(file + '.tmp', file);
  }
  return scene;
}

/** Write masks ({ 'masks/name.png': dataUrl }) and scene.json, then drop unused files. */
function save(sceneId, scene, masks = {}) {
  const dir = dirOf(sceneId);
  const clean = sanitize(scene);
  fs.mkdirSync(path.join(dir, 'masks'), { recursive: true });
  for (const [rel, data] of Object.entries(masks || {})) {
    if (!/^masks\/[\w.-]+\.png$/.test(rel)) continue;
    const m = /^data:image\/png;base64,(.+)$/.exec(String(data || ''));
    if (!m) continue;
    fs.writeFileSync(path.join(dir, rel), Buffer.from(m[1], 'base64'));
  }
  const tmp = path.join(dir, 'scene.json.tmp');
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 1), 'utf8');
  fs.renameSync(tmp, path.join(dir, 'scene.json'));
  collectGarbage(sceneId, clean);
  return clean;
}

function read(sceneId) {
  return readJson(path.join(dirOf(sceneId), 'scene.json'));
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else if (e.isFile() && !e.name.endsWith('.tmp')) fs.copyFileSync(s, d);
  }
}

/** A full copy of a scene folder under a new id. */
function duplicate(sceneId) {
  const copy = newId();
  copyDir(dirOf(sceneId), dirOf(copy));
  return copy;
}

/** Copy a scene folder from anywhere (an export) into the scenes folder. Returns the new id. */
function importFolder(src) {
  if (!isSceneFolder(src)) throw new Error('Not a scene folder');
  const sceneId = newId();
  const dest = dirOf(sceneId);
  copyDir(src, dest);
  try {
    const clean = sanitize(readJson(path.join(dest, 'scene.json')));
    fs.writeFileSync(path.join(dest, 'scene.json'), JSON.stringify(clean, null, 1), 'utf8');
    return { sceneId, scene: clean };
  } catch (err) {
    fs.rmSync(dest, { recursive: true, force: true });
    throw err;
  }
}

/** Copy a scene folder (by id, or any scene folder path) to <parent>/<title>/ (a new name if that exists). Returns the folder. */
function exportTo(sceneIdOrDir, parent, title) {
  const src = ID_RE.test(sceneIdOrDir) ? dirOf(sceneIdOrDir) : sceneIdOrDir;
  if (!isSceneFolder(src)) throw new Error('Not a scene folder');
  const base = String(title || 'Scene').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Scene';
  let dest = path.join(parent, base);
  for (let i = 2; fs.existsSync(dest); i++) dest = path.join(parent, base + ' (' + i + ')');
  copyDir(src, dest);
  return dest;
}

function remove(sceneId) {
  fs.rmSync(dirOf(sceneId), { recursive: true, force: true });
}

/** Delete draft folders that never made it into the library (older than a day). */
function cleanupDrafts(usedIds) {
  const used = new Set(usedIds);
  let entries = [];
  try { entries = fs.readdirSync(root(), { withFileTypes: true }); } catch { return 0; }
  let removed = 0;
  for (const e of entries) {
    if (!e.isDirectory() || !ID_RE.test(e.name) || used.has(e.name)) continue;
    const dir = path.join(root(), e.name);
    try {
      const newest = Math.max(fs.statSync(dir).mtimeMs, ...['assets', 'masks', 'scene.json'].map((f) => {
        try { return fs.statSync(path.join(dir, f)).mtimeMs; } catch { return 0; }
      }));
      if (Date.now() - newest < DRAFT_MAX_AGE_MS) continue;
      fs.rmSync(dir, { recursive: true, force: true });
      removed++;
    } catch { /* in use or gone */ }
  }
  return removed;
}

/** Library properties for layers the creator let users hide. */
function propDefsFor(scene) {
  const out = {};
  (scene.layers || []).forEach((l, i) => {
    if (!l.exposed) return;
    out['layer_' + l.id] = {
      type: 'bool',
      text: 'Show ' + String(l.name || 'layer ' + (i + 1)).slice(0, 60),
      value: l.visible !== false,
      order: 50 + i,
      group: 'Layers',
    };
  });
  return out;
}

module.exports = {
  FORMAT, IMAGE_EXT, root, dirOf, baseUrl, isSceneJson, isSceneFolder, emptyScene, createDraft, addImage,
  save, read, duplicate, importFolder, exportTo, remove, cleanupDrafts, propDefsFor, sanitize,
  variantTargets, resolutionNames, buildVariants,
};
