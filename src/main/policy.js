'use strict';
// Performance policy: decides per wallpaper slot whether to run, mute, pause or stop, based on what
// else is happening (focused / maximized / fullscreen apps, battery power).

const { powerMonitor } = require('electron');
const w = require('./win32');
const { SEVERITY } = require('./wallpapers');
const log = require('./log');

// Shell / system windows that should never count as "another application".
const SHELL_CLASSES = new Set([
  'Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'NotifyIconOverflowWindow',
  'TopLevelWindowForOverflowXamlIsland', 'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow',
  'ForegroundStaging', 'MultitaskingViewFrame', 'TaskSwitcherWnd', 'XamlExplorerHostIslandWindow_WASDK',
  '#32768', 'SysShadow', 'tooltips_class32', 'Shell_InputSwitchTopLevelWindow', 'LauncherTipWnd',
  'Windows.Internal.Shell.TabProxyWindow', 'ControlCenterWindow', 'Shell_LightDismissOverlay',
  'NativeHWNDHost', 'DummyDWMListenerWindow', 'EdgeUiInputTopWndClass', 'EdgeUiInputWndClass',
  'ApplicationManager_ImmersiveShellWindow', 'Internet Explorer_Hidden', 'IME', 'MSCTFIME UI',
  'CicMarshalWndClass', 'PseudoConsoleWindow', 'TaskListThumbnailWnd', 'Xaml_WindowedPopupClass',
]);

function rectCovers(r, m) {
  return r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom;
}

function intersects(a, m) {
  return a.x < m.right && a.x + a.width > m.left && a.y < m.bottom && a.y + a.height > m.top;
}

/** Click-through or never-active topmost windows: game/recording overlays, screen dimmers. */
function isOverlay(ex) {
  return (ex & w.C.WS_EX_TRANSPARENT) !== 0 || ((ex & w.C.WS_EX_NOACTIVATE) !== 0 && (ex & w.C.WS_EX_TOPMOST) !== 0);
}

function describe(hwnd) {
  if (!hwnd) return '';
  try { return `${w.className(hwnd)} (${w.processName(w.processId(hwnd)) || 'pid ' + w.processId(hwnd)})`; } catch { return '?'; }
}

const LABEL = {
  focused: 'Another app is focused',
  maximized: 'An app is maximized',
  fullscreen: 'A fullscreen app is running',
  battery: 'Running on battery',
};

class Policy {
  constructor({ settings, manager }) {
    this.settings = settings;
    this.manager = manager;
    this.timer = null;
    this.ownPid = process.pid;
    this.ownPids = new Set([process.pid]);
    this.last = '';
  }

  start() {
    this.timer = setInterval(() => this.tick(), 1000);
    powerMonitor.on('on-battery', () => this.tick());
    powerMonitor.on('on-ac', () => this.tick());
    this.tick();
  }

  stop() {
    clearInterval(this.timer);
  }

  isOwn(pid) {
    return this.ownPids.has(pid);
  }

  refreshOwnPids() {
    try {
      const { app } = require('electron');
      this.ownPids = new Set([process.pid, ...app.getAppMetrics().map((m) => m.pid)]);
    } catch { /* ignore */ }
  }

  /** Inspect the desktop: foreground window, maximized/fullscreen windows per monitor. */
  scan() {
    this.scanCount = (this.scanCount || 0) + 1;
    if (this.scanCount % 30 === 1) this.refreshOwnPids();
    const fg = w.fn.GetForegroundWindow();
    const fgRoot = fg ? w.fn.GetAncestor(fg, w.C.GA_ROOT) || fg : 0;
    // After an app is minimized or the user switches virtual desktops, Windows can leave that
    // minimized or cloaked (other-desktop) window as the foreground window. It covers nothing.
    const fgLive = !!fgRoot && !w.fn.IsIconic(fgRoot) && !w.isCloaked(fgRoot);
    const fgOther = fgLive && !SHELL_CLASSES.has(w.className(fgRoot)) && !this.isOwn(w.processId(fgRoot));

    const maximized = []; // { monitor, hwnd }
    const fullscreen = [];
    if (fgOther) {
      const mi = w.monitorInfoForWindow(fgRoot);
      const r = w.windowRect(fgRoot);
      if (mi && r && rectCovers(r, mi.monitor) && !isOverlay(w.getExStyle(fgRoot))) {
        fullscreen.push({ monitor: mi.monitor, hwnd: fgRoot });
      } else if (mi && w.userNotificationState() === w.C.QUNS_RUNNING_D3D_FULL_SCREEN) {
        // Exclusive-mode D3D game whose window rect lags the mode switch. The shell's flag is global
        // and can go stale, so it only counts while that game is the live foreground window.
        fullscreen.push({ monitor: mi.monitor, hwnd: fgRoot });
      }
    }

    w.enumWindows((h) => {
      if (!w.fn.IsWindowVisible(h) || w.fn.IsIconic(h)) return true;
      const ex = w.getExStyle(h);
      if (ex & w.C.WS_EX_TOOLWINDOW || isOverlay(ex)) return true;
      const cls = w.className(h);
      if (SHELL_CLASSES.has(cls)) return true;
      if (w.isCloaked(h)) return true; // other virtual desktops, suspended UWP apps
      const zoomed = w.fn.IsZoomed(h);
      let mi = null;
      if (zoomed) {
        mi = w.monitorInfoForWindow(h);
      } else {
        // Borderless windows that cover a whole monitor (games, video players) count as fullscreen.
        const r = w.windowRect(h);
        if (!r || r.right - r.left < 200) return true;
        mi = w.monitorInfoForWindow(h);
        if (!mi || !rectCovers(r, mi.monitor)) return true;
      }
      if (!mi || this.isOwn(w.processId(h))) return true;
      (zoomed ? maximized : fullscreen).push({ monitor: mi.monitor, hwnd: h });
      return true;
    });

    return { fg: fgOther ? fgRoot : 0, fgOther, maximized, fullscreen };
  }

  tick() {
    const perf = this.settings.data.performance;
    const slots = [...this.manager.slots.values()];
    if (!slots.length) return;
    let info;
    try { info = this.scan(); } catch (err) { console.error('[policy] scan failed', err.message); return; }
    const onBattery = powerMonitor.isOnBatteryPower ? powerMonitor.isOnBatteryPower() : false;
    const perMonitor = perf.scope !== 'all';

    // The strongest rule that applies to one display area.
    const decide = (rect) => {
      const hit = (list) => list.find((e) => !perMonitor || intersects(rect, e.monitor));
      const candidates = [];
      if (info.fgOther) candidates.push([perf.otherFocused, 'focused', info.fg]);
      const mx = hit(info.maximized);
      if (mx) candidates.push([perf.otherMaximized, 'maximized', mx.hwnd]);
      const fs = hit(info.fullscreen);
      if (fs) candidates.push([perf.otherFullscreen, 'fullscreen', fs.hwnd]);
      if (onBattery) candidates.push([perf.onBattery, 'battery', 0]);
      let best = { action: 'run', reason: '' };
      let src = 0;
      for (const [action, why, h] of candidates) {
        if (action && SEVERITY[action] > SEVERITY[best.action]) {
          best = { action, reason: LABEL[why] };
          src = h;
        }
      }
      return { best, src };
    };

    const result = new Map();
    const sources = new Map();
    for (const slot of slots) {
      // A spanned wallpaper is one window across several displays: it keeps running while any of
      // them can still see it, so it takes the mildest of its displays' decisions.
      const areas = slot.target.parts && slot.target.parts.length ? slot.target.parts : [slot.target];
      let pick = null;
      for (const area of areas) {
        const d = decide(area.rect);
        if (!pick || SEVERITY[d.best.action] < SEVERITY[pick.best.action]) pick = d;
      }
      result.set(slot.key, pick.best);
      sources.set(slot.key, pick.src);
    }
    const sig = JSON.stringify([...result]);
    if (sig === this.last) return;
    this.last = sig;
    for (const slot of slots) {
      const r = result.get(slot.key);
      const src = sources.get(slot.key);
      log.event('policy', `${slot.target.label || slot.key}: ${r.action}${r.reason ? ' (' + r.reason + ')' : ''}${src ? ' by ' + describe(src) : ''}`);
    }
    this.manager.applyPolicy(result);
  }
}

module.exports = { Policy };
