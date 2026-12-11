'use strict';
// Small event log in <userData>/logs/events.log: pause/resume decisions, desktop re-attaches and
// similar state changes, so "why is my wallpaper paused?" can be answered after the fact.
// Rotates at 512 KB (keeps one previous file). Never throws.

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 512 * 1024;
let file = null;

function init(dataDir) {
  try {
    const dir = path.join(dataDir, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'events.log');
  } catch {
    file = null;
  }
}

function stamp() {
  const d = new Date();
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function event(topic, message) {
  if (!file) return;
  try {
    try {
      if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, file.replace(/\.log$/, '.1.log'));
    } catch { /* no file yet */ }
    fs.appendFileSync(file, `${stamp()} [${topic}] ${message}\n`);
  } catch { /* logging must never break the app */ }
}

module.exports = { init, event, get file() { return file; } };
