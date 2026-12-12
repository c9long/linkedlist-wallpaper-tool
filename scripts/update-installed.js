'use strict';
// Update the installed app in place from dist\win-unpacked (`npm run update` builds it first).
//
// The NSIS installer updates by uninstalling the old version and installing the new one, which rewrites the shortcuts
// and re-registers the app with Windows. This instead quits the running app cleanly, copies the new files over the
// install folder, and changes the version shown in Settings → Apps → Installed apps. Shortcuts, the "Start with
// Windows" entry and your data (%APPDATA%\LinkedList's Wallpaper Tool) are left alone. If the app was running, it is
// started again in the tray.
//
// The first install still uses the installer from `npm run dist`.
const { execFileSync, spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const product = pkg.build.productName;
const exeName = product + '.exe';
const uninstallerName = 'Uninstall ' + product + '.exe';
const source = path.join(root, 'dist', 'win-unpacked');
const UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

function fail(msg) {
  console.error('update-installed: ' + msg);
  process.exit(1);
}

/** The app's entry in Installed apps: { key, dir }, found by the uninstaller the installer registered. */
function findInstall() {
  let out = '';
  try {
    out = execFileSync('reg', ['query', UNINSTALL_KEY, '/s', '/v', 'UninstallString'], { encoding: 'utf8' });
  } catch {
    return null;
  }
  let key = null;
  for (const line of out.split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) key = line.trim();
    const m = /^\s+UninstallString\s+REG_\w+\s+(.*)$/.exec(line);
    if (!m || !key) continue;
    const exe = (/^"([^"]+)"/.exec(m[1]) || [null, m[1].split(' /')[0]])[1];
    if (path.basename(exe).toLowerCase() === uninstallerName.toLowerCase()) return { key, dir: path.dirname(exe) };
  }
  return null;
}

/** Process ids of everything running from the install folder. */
function runningFrom(dir) {
  const ps = '$d = $env:FWE_INSTALL_DIR.TrimEnd("\\") + "\\"; ' +
    'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($d, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.ProcessId }';
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8', env: { ...process.env, FWE_INSTALL_DIR: dir },
  });
  return (r.stdout || '').split(/\s+/).filter(Boolean).map(Number);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function waitForExit(dir, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!runningFrom(dir).length) return true;
    sleep(500);
  }
  return !runningFrom(dir).length;
}

// ------------------------------------------------------------------ checks

if (process.platform !== 'win32') fail('Windows only.');
const built = path.join(source, 'resources', 'app', 'package.json');
if (!fs.existsSync(path.join(source, exeName)) || !fs.existsSync(built)) fail('no build in dist\\win-unpacked: run `npm run dist:dir` first.');
const builtVersion = JSON.parse(fs.readFileSync(built, 'utf8')).version;
if (builtVersion !== pkg.version) fail(`dist\\win-unpacked is ${builtVersion} but package.json is ${pkg.version}: run \`npm run dist:dir\` again.`);

const install = findInstall();
if (!install || !fs.existsSync(path.join(install.dir, exeName))) {
  fail(`${product} is not installed. Install it once with the installer from \`npm run dist\`, then use this for updates.`);
}
const installedPkg = path.join(install.dir, 'resources', 'app', 'package.json');
const from = fs.existsSync(installedPkg) ? JSON.parse(fs.readFileSync(installedPkg, 'utf8')).version : '?';
console.log(`Updating ${product} ${from} → ${pkg.version} in ${install.dir}`);

// ------------------------------------------------------------------ quit

const wasRunning = runningFrom(install.dir).length > 0;
if (wasRunning) {
  const mainJs = path.join(install.dir, 'resources', 'app', 'src', 'main', 'main.js');
  const knowsQuit = fs.existsSync(mainJs) && fs.readFileSync(mainJs, 'utf8').includes("'--quit'");
  if (knowsQuit) {
    // Ask the running copy to quit: it saves its settings, library and playlists and takes its windows off the desktop.
    spawn(path.join(install.dir, exeName), ['--quit'], { detached: true, stdio: 'ignore' }).unref();
    if (!waitForExit(install.dir, 15000)) console.log('The app did not quit within 15 s; stopping it.');
  } else {
    console.log(`${from} cannot be asked to quit (that came in 1.5.8); stopping it.`);
  }
  for (const pid of runningFrom(install.dir)) {
    try { process.kill(pid); } catch { /* already gone */ }
  }
  if (!waitForExit(install.dir, 10000)) fail('the app is still running; quit it from the tray icon and try again.');
}

// ------------------------------------------------------------------ copy

// /MIR also removes files the new version no longer has. The uninstaller is not part of the build, so it is excluded
// (robocopy neither copies nor deletes excluded files).
const r = spawnSync('robocopy', [source, install.dir, '/MIR', '/XF', uninstallerName, '/R:3', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { encoding: 'utf8' });
if (r.status === null || r.status >= 8) fail('copying failed (robocopy exit ' + r.status + '):\n' + (r.stdout || '') + (r.stderr || ''));
if (!fs.existsSync(path.join(install.dir, uninstallerName))) console.warn('Warning: the uninstaller is missing from the install folder.');

// ------------------------------------------------------------------ Installed apps entry

for (const [name, value] of [['DisplayVersion', pkg.version], ['DisplayName', product]]) {
  execFileSync('reg', ['add', install.key, '/v', name, '/t', 'REG_SZ', '/d', value, '/f'], { stdio: 'ignore' });
}

// ------------------------------------------------------------------ start again

if (wasRunning) spawn(path.join(install.dir, exeName), ['--hidden'], { detached: true, stdio: 'ignore' }).unref();
console.log(`Updated to ${pkg.version}${wasRunning ? ' and started it again in the tray' : ''}.`);
