'use strict';
// Small JSON persistence helper with debounced, atomic writes.
const fs = require('fs');
const path = require('path');

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Deep-merge `patch` into `target` (mutates target). Arrays and primitives are replaced. */
function deepMerge(target, patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    if (isPlainObject(v) && isPlainObject(target[k])) deepMerge(target[k], v);
    else target[k] = isPlainObject(v) ? deepMerge({}, v) : v;
  }
  return target;
}

/** Fill in any keys missing from `data` with values from `defaults` (recursively). */
function withDefaults(data, defaults) {
  const out = isPlainObject(data) ? data : {};
  for (const [k, v] of Object.entries(defaults)) {
    if (!(k in out)) out[k] = isPlainObject(v) ? withDefaults({}, v) : Array.isArray(v) ? v.slice() : v;
    else if (isPlainObject(v) && isPlainObject(out[k])) withDefaults(out[k], v);
  }
  return out;
}

class JsonStore {
  constructor(file, defaults) {
    this.file = file;
    this.timer = null;
    let data = null;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // Keep a copy of a corrupt file instead of silently discarding the user's data.
        try { fs.copyFileSync(file, file + '.corrupt-' + Date.now()); } catch { /* ignore */ }
        console.error('[store] failed to read', file, err.message);
      }
    }
    this.data = withDefaults(data, defaults);
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[store] failed to write', this.file, err.message);
    }
  }
}

module.exports = { JsonStore, deepMerge, withDefaults, isPlainObject };
