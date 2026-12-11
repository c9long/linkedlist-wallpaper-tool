'use strict';
// Until 1.5.0 the app was called "Free Wallpaper Engine" and kept its data in %APPDATA%\Free Wallpaper Engine.
// On the first start under the new name, copy the library, settings, scenes, shaders, thumbnails and log over
// (the old folder is left as it was), and remove the old name's start-with-Windows entry so the old version
// does not start alongside this one. Paths the library saved inside the old folder are repaired when it loads
// (Library.repairPaths).
const fs = require('fs');
const path = require('path');

const OLD_NAME = 'Free Wallpaper Engine';
const OLD_APP_ID = 'com.personal.free-wallpaper-engine';
const APP_FILES = ['library.json', 'settings.json', 'playlists.json', 'scenes', 'creations', 'thumbs', 'logs'];

const hasData = (dir) => fs.existsSync(path.join(dir, 'library.json')) || fs.existsSync(path.join(dir, 'settings.json'));

/** Copy the app's own files (not Chromium's caches) from one data folder to another. Returns what was copied. */
function copyData(from, to) {
  const copied = [];
  fs.mkdirSync(to, { recursive: true });
  for (const name of APP_FILES) {
    const src = path.join(from, name);
    if (!fs.existsSync(src)) continue;
    fs.cpSync(src, path.join(to, name), { recursive: true, force: false, errorOnExist: false, filter: (p) => !p.endsWith('.tmp') });
    copied.push(name);
  }
  return copied;
}

/** Run once at startup, before anything reads the data folder. Returns { from, copied } when data was moved over. */
function fromOldName(app) {
  if (process.env.FWE_USER_DATA) return null; // test runs use their own folder
  const to = app.getPath('userData');
  const from = path.join(app.getPath('appData'), OLD_NAME);
  if (path.resolve(from).toLowerCase() === path.resolve(to).toLowerCase()) return null;
  if (hasData(to) || !hasData(from)) return null;
  const copied = copyData(from, to);
  try {
    app.setLoginItemSettings({ openAtLogin: false, name: OLD_APP_ID });
  } catch (err) {
    console.warn('[migrate] old start-with-Windows entry not removed', err.message);
  }
  return { from, copied };
}

module.exports = { fromOldName, copyData, OLD_NAME };
