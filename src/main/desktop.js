'use strict';
// Embeds windows into the Windows desktop, behind the desktop icons.
//
// Two shell layouts exist:
//  * classic (Windows 10 .. Windows 11 23H2): after sending 0x052C to Progman, the icon view
//    (SHELLDLL_DefView) lives in a top-level WorkerW and a *separate* top-level WorkerW is created
//    right behind it. Wallpaper windows become children of that second WorkerW.
//  * raised (Windows 11 24H2+): Progman (WS_EX_NOREDIRECTIONBITMAP) keeps SHELLDLL_DefView as a
//    child, and the shell wallpaper is drawn by a WorkerW *child* of Progman, below DefView.
//    Wallpaper windows go either inside that WorkerW, or directly into Progman between DefView and
//    the WorkerW.
//
// Because Explorer's composition rules changed between builds, several attach methods exist and
// the app can verify visibility with a screen probe (see probe.js) and pick the one that works.

const w = require('./win32');
const { C, fn } = w;

const METHODS = {
  worker: { label: 'WorkerW child', parent: 'worker', layered: false },
  progman: { label: 'Progman child (below icons)', parent: 'progman', layered: false },
  'progman-layered': { label: 'Progman child, layered', parent: 'progman', layered: true },
  'worker-layered': { label: 'WorkerW child, layered', parent: 'worker', layered: true },
};
const METHOD_ORDER = ['worker', 'progman', 'progman-layered', 'worker-layered'];

let lastSpawn = 0;

function spawnWorker(force) {
  const progman = fn.FindWindowW('Progman', null);
  if (!progman) return 0;
  const now = Date.now();
  // 0x052C makes Explorer (re)build its desktop windows; spamming it steals focus, so rate-limit.
  if (force || now - lastSpawn > 10000) {
    lastSpawn = now;
    w.sendMessageTimeout(progman, 0x052c, 0xd, 0x1, 1000);
    w.sendMessageTimeout(progman, 0x052c, 0, 0, 1000);
  }
  return progman;
}

/** Inspect the shell and describe the desktop layout. */
function detect(force = false) {
  const progman = spawnWorker(force);
  if (!progman) return { layout: 'none' };
  const noRedirection = (w.getExStyle(progman) & C.WS_EX_NOREDIRECTIONBITMAP) !== 0;

  const defViewInProgman = fn.FindWindowExW(progman, 0, 'SHELLDLL_DefView', null);
  if (defViewInProgman) {
    const worker = fn.FindWindowExW(progman, 0, 'WorkerW', null);
    return { layout: 'raised', progman, defView: defViewInProgman, worker, noRedirection };
  }

  let defViewHost = 0;
  let defView = 0;
  let worker = 0;
  w.enumWindows((h) => {
    const dv = fn.FindWindowExW(h, 0, 'SHELLDLL_DefView', null);
    if (dv) {
      defViewHost = h;
      defView = dv;
      worker = fn.FindWindowExW(0, h, 'WorkerW', null);
      return false;
    }
    return true;
  });
  if (worker) return { layout: 'classic', progman, defView, defViewHost, worker, noRedirection };
  return { layout: 'unknown', progman, defView, defViewHost, worker: 0, noRedirection };
}

function defaultMethod(desk) {
  return 'worker';
}

/** Figure out parent window + z-order anchor for a method. */
function resolveParent(desk, method) {
  const m = METHODS[method] || METHODS.worker;
  if (desk.layout === 'none') return null;
  if (desk.layout === 'classic') {
    return { parent: desk.worker, insertAfter: C.HWND_TOP, layered: m.layered, method, pushWorker: false };
  }
  if (desk.layout === 'raised') {
    if (m.parent === 'worker' && desk.worker) {
      return { parent: desk.worker, insertAfter: C.HWND_TOP, layered: m.layered, method, pushWorker: false };
    }
    return { parent: desk.progman, insertAfter: desk.defView, layered: m.layered, method, pushWorker: true };
  }
  // Unknown layout: best effort, put it at the bottom of Progman.
  return { parent: desk.progman, insertAfter: desk.defView || C.HWND_BOTTOM, layered: m.layered, method, pushWorker: false };
}

/**
 * Re-parent `hwnd` into the desktop. `rect` is the physical-pixel screen rectangle to cover.
 * The window is positioned but left hidden; call show() once its content is ready.
 */
function attach(hwnd, rect, desk, method) {
  const target = resolveParent(desk, method);
  if (!target || !target.parent || !fn.IsWindow(target.parent)) return null;

  // A WS_POPUP window must become WS_CHILD *before* SetParent (see SetParent docs).
  let style = w.getStyle(hwnd);
  style &= ~(C.WS_POPUP | C.WS_CAPTION | C.WS_THICKFRAME | C.WS_SYSMENU | C.WS_MINIMIZEBOX | C.WS_MAXIMIZEBOX);
  style |= C.WS_CHILD | C.WS_CLIPSIBLINGS;
  w.setStyle(hwnd, style);

  let ex = w.getExStyle(hwnd);
  ex &= ~(C.WS_EX_APPWINDOW | C.WS_EX_TOPMOST);
  ex |= C.WS_EX_NOACTIVATE | C.WS_EX_TOOLWINDOW;
  if (target.layered) ex |= C.WS_EX_LAYERED;
  else ex &= ~C.WS_EX_LAYERED;
  w.setExStyle(hwnd, ex);
  if (target.layered) fn.SetLayeredWindowAttributes(hwnd, 0, 255, C.LWA_ALPHA);

  fn.SetParent(hwnd, target.parent);
  if (fn.GetParent(hwnd) !== target.parent) return null;

  const att = { ...target, hwnd, rect: { ...rect }, layout: desk.layout, desk };
  position(att);
  if (target.pushWorker && desk.worker && fn.IsWindow(desk.worker)) {
    fn.SetWindowPos(desk.worker, C.HWND_BOTTOM, 0, 0, 0, 0, C.SWP_NOMOVE | C.SWP_NOSIZE | C.SWP_NOACTIVATE);
  }
  return att;
}

/**
 * The size a wallpaper window really gets: one pixel short of the bottom of its screen rect.
 *
 * A window that covers a monitor exactly can be treated by Windows like a fullscreen game. After a
 * fullscreen game has run, a variable refresh rate (FreeSync) monitor then takes its timing from the
 * wallpaper's frames (about 50 a second, unevenly spaced) instead of its own clock, and everything on it
 * stutters until the wallpaper stops. One pixel short, the wallpaper is an ordinary window and the monitor
 * keeps its full refresh rate (measured: 95/s uneven → 165/s steady on a 165 Hz monitor, nothing else
 * changed). The row left over shows the Windows background: usually under the taskbar, and with "Match the
 * Windows background" a still of the same wallpaper. Keep the rect itself whole: the policy, the mouse
 * and the matcher work with the monitor's area, not the window's.
 */
const EDGE_GAP = 1;
function windowSize(rect) {
  return { width: rect.width, height: Math.max(1, rect.height - EDGE_GAP) };
}

/** Move/resize an attached window to its screen rect (converted to parent client coordinates). */
function position(att, flags = 0) {
  const { x, y } = w.screenToClient(att.parent, att.rect.x, att.rect.y);
  const size = windowSize(att.rect);
  return fn.SetWindowPos(att.hwnd, att.insertAfter, x, y, size.width, size.height,
    C.SWP_NOACTIVATE | C.SWP_FRAMECHANGED | C.SWP_NOOWNERZORDER | flags);
}

/** Show an attached window at the top of its sibling stack (still below the icons). */
function show(att) {
  position(att, C.SWP_SHOWWINDOW);
  // Explorer hides its WorkerW at times (wallpaper changes); our windows live inside it.
  if (att.parent !== (att.desk && att.desk.progman) && !fn.IsWindowVisible(att.parent)) fn.ShowWindow(att.parent, C.SW_SHOWNA);
}

/**
 * Raised layout: has Explorer replaced its WorkerW, or put a new one above it? Either way the layer
 * our windows live in is no longer the top wallpaper layer.
 */
function workerChanged(desk) {
  if (!desk || desk.layout !== 'raised' || !desk.progman || !fn.IsWindow(desk.progman)) return false;
  const cur = fn.FindWindowExW(desk.progman, 0, 'WorkerW', null);
  return !!cur && cur !== desk.worker;
}

/** Is the attachment still valid (Explorer not restarted, parent unchanged)? */
function isAttached(att) {
  return !!att && fn.IsWindow(att.hwnd) && fn.IsWindow(att.parent) && fn.GetParent(att.hwnd) === att.parent;
}

/**
 * On the raised desktop the shell can keep painting a stale snapshot of the icon layer;
 * hiding and re-showing SHELLDLL_DefView drops it.
 */
function refreshIconLayer(desk) {
  if (!desk || desk.layout !== 'raised' || !desk.defView || !fn.IsWindow(desk.defView)) return;
  if (!fn.IsWindowVisible(desk.defView)) return; // user has desktop icons hidden; leave alone
  fn.ShowWindow(desk.defView, C.SW_HIDE);
  fn.ShowWindow(desk.defView, C.SW_SHOWNOACTIVATE);
}

function refreshWallpaper() {
  try { w.refreshDesktopWallpaper(); } catch (err) { console.error('[desktop] refresh failed', err.message); }
}

/** Human-readable dump of the desktop window tree, for the diagnostics panel. */
function diagnose() {
  const hex = (h) => '0x' + (h >>> 0).toString(16).toUpperCase();
  const desc = (h) => {
    const r = w.windowRect(h) || {};
    return `${hex(h)} ${w.className(h)} visible=${fn.IsWindowVisible(h)} style=${hex(w.getStyle(h))} ex=${hex(w.getExStyle(h))} rect=(${r.left}, ${r.top}, ${r.right}, ${r.bottom})`;
  };
  const desk = detect(false);
  const lines = [`Layout: ${desk.layout}${desk.noRedirection ? ' (Progman has WS_EX_NOREDIRECTIONBITMAP)' : ''}`];
  if (desk.progman) {
    lines.push('Progman: ' + desc(desk.progman));
    for (const c of w.directChildren(desk.progman)) {
      lines.push('  ' + desc(c));
      for (const cc of w.directChildren(c)) lines.push('    ' + desc(cc));
    }
  }
  const workers = [];
  w.enumWindows((h) => {
    if (w.className(h) === 'WorkerW' && fn.IsWindowVisible(h)) workers.push(h);
    return true;
  });
  lines.push(`Visible top-level WorkerW windows: ${workers.length}`);
  for (const h of workers) {
    lines.push('  ' + desc(h));
    for (const c of w.directChildren(h)) lines.push('    ' + desc(c));
  }
  return { desk: { layout: desk.layout, noRedirection: !!desk.noRedirection }, text: lines.join('\n') };
}

module.exports = {
  METHODS, METHOD_ORDER, detect, defaultMethod, attach, position, show, isAttached, workerChanged,
  refreshIconLayer, refreshWallpaper, diagnose, spawnWorker, windowSize,
};
