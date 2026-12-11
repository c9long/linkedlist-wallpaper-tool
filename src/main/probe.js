'use strict';
// Visibility probe: attaches a solid magenta window behind the icons with a given method, samples
// the screen and measures how much magenta is visible. Used to pick a working attach method on
// shell builds where Explorer's composition rules differ. Only pixel statistics are computed;
// no screen image is kept.

const { BrowserWindow, screen, desktopCapturer } = require('electron');
const w = require('./win32');
const desktop = require('./desktop');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function magentaFractions() {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 320, height: 320 } });
  const out = {};
  for (const s of sources) {
    const bmp = s.thumbnail.toBitmap(); // BGRA
    let hit = 0;
    let n = 0;
    for (let i = 0; i < bmp.length; i += 12) {
      n++;
      if (bmp[i + 2] > 200 && bmp[i + 1] < 80 && bmp[i] > 200) hit++;
    }
    out[s.display_id || s.id] = n ? hit / n : 0;
  }
  return out;
}

async function testMethod(desk, method) {
  const wins = [];
  try {
    for (const d of screen.getAllDisplays()) {
      const win = new BrowserWindow({
        x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
        show: false, frame: false, thickFrame: false, skipTaskbar: true, focusable: false,
        backgroundColor: '#ff00ff', enableLargerThanScreen: true,
        webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true },
      });
      wins.push(win);
      await win.loadURL('data:text/html,<body style="margin:0;background:%23ff00ff"></body>');
      const hwnd = w.hwndFromBuffer(win.getNativeWindowHandle());
      const att = desktop.attach(hwnd, screen.dipToScreenRect(null, d.bounds), desk, method);
      if (!att) return { method, attached: false, visible: false, fraction: 0 };
      win.showInactive();
      desktop.show(att);
    }
    await sleep(900);
    const fr = await magentaFractions();
    const best = Math.max(0, ...Object.values(fr));
    return { method, attached: true, visible: best >= 0.01, fraction: best };
  } finally {
    for (const win of wins) if (!win.isDestroyed()) win.destroy();
    await sleep(250);
  }
}

/**
 * Probe methods in order. With `stopAtFirst`, returns as soon as one is visible.
 * Result: { layout, results: [...], chosen: method|null, inconclusive: bool }
 */
async function probe(methods = desktop.METHOD_ORDER, { stopAtFirst = true } = {}) {
  const desk = desktop.detect(true);
  if (desk.layout === 'none') return { layout: 'none', results: [], chosen: null, inconclusive: true };
  const baseline = Math.max(0, ...Object.values(await magentaFractions().catch(() => ({}))));
  const results = [];
  let chosen = null;
  for (const m of methods) {
    let r;
    try { r = await testMethod(desk, m); } catch (err) { r = { method: m, attached: false, visible: false, error: err.message }; }
    if (r.visible && r.fraction <= baseline + 0.005) r.visible = false; // magenta was already on screen
    results.push(r);
    if (r.visible && !chosen) {
      chosen = m;
      if (stopAtFirst) break;
    }
  }
  if (desk.layout === 'classic') desktop.refreshWallpaper();
  return { layout: desk.layout, results, chosen, inconclusive: !chosen };
}

module.exports = { probe };
