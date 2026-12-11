'use strict';
// Mouse forwarding. The desktop icon layer sits above the wallpaper windows, so they never receive
// real mouse input. While the cursor is over the bare desktop we poll its position and buttons and
// replay them into the wallpaper as synthetic input events (so interactive web wallpapers work).

const w = require('./win32');

const DESKTOP_ROOTS = new Set(['Progman', 'WorkerW']);

class MouseForwarder {
  constructor({ settings, manager }) {
    this.settings = settings;
    this.manager = manager;
    this.timer = null;
    this.last = { x: NaN, y: NaN, down: false, over: false };
  }

  start() {
    this.timer = setInterval(() => this.tick(), 16);
  }

  stop() {
    clearInterval(this.timer);
  }

  tick() {
    const cfg = this.settings.data.input;
    if (!cfg.mouse) return;
    const views = this.manager.views().filter((v) => !v.paused && v.item.type !== 'video');
    if (!views.length) return;

    const pt = w.cursorPos();
    if (!pt) return;
    const down = cfg.clicks ? w.isKeyDown(w.C.VK_LBUTTON) : false;
    const moved = pt.x !== this.last.x || pt.y !== this.last.y;
    if (!moved && down === this.last.down) return;

    const under = w.fn.WindowFromPoint(pt);
    const root = under ? w.fn.GetAncestor(under, w.C.GA_ROOT) : 0;
    const over = !!root && DESKTOP_ROOTS.has(w.className(root));
    const prevDown = this.last.down;
    this.last = { x: pt.x, y: pt.y, down, over };
    if (!over) return;

    for (const v of views) {
      const r = v.target.rect;
      if (pt.x < r.x || pt.y < r.y || pt.x >= r.x + r.width || pt.y >= r.y + r.height) continue;
      const wc = v.wc;
      if (!wc) continue;
      const scale = (w.fn.GetDpiForWindow(v.hwnd) || 96) / 96;
      const x = Math.round((pt.x - r.x) / scale);
      const y = Math.round((pt.y - r.y) / scale);
      try {
        if (moved) wc.sendInputEvent({ type: 'mouseMove', x, y });
        if (down && !prevDown) wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
        if (!down && prevDown) wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      } catch { /* window going away */ }
    }
  }
}

module.exports = { MouseForwarder };
