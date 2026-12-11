'use strict';
const path = require('path');
const fs = require('fs');
const { app } = require('electron');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
  return p;
}

module.exports = {
  root: ROOT,
  renderer: (...p) => path.join(ROOT, 'src', 'renderer', ...p),
  preload: (name) => path.join(ROOT, 'src', 'preload', name),
  builtin: path.join(ROOT, 'src', 'builtin'),
  shaders: path.join(ROOT, 'src', 'shaders'),
  builtinScenes: path.join(ROOT, 'src', 'scenes'),
  assets: (...p) => path.join(ROOT, 'assets', ...p),
  data: () => app.getPath('userData'),
  thumbs: () => ensureDir(path.join(app.getPath('userData'), 'thumbs')),
  creations: () => ensureDir(path.join(app.getPath('userData'), 'creations')),
  fileUrl: (p) => pathToFileURL(p).href,
  ensureDir,
};
