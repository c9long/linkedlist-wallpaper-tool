'use strict';
// Thumbnail generation. Images use nativeImage / the Windows shell thumbnailer; everything else is
// rendered in an offscreen window (same loader as live wallpapers) and captured.

const fs = require('fs');
const path = require('path');
const { BrowserWindow, nativeImage } = require('electron');
const paths = require('./paths');
const { loadItem, wallpaperWebPreferences, harden } = require('./wallpapers');

const W = 480;
const H = 270;

/** Crop/resize to exactly W×H (cover). */
function coverResize(img) {
  const { width, height } = img.getSize();
  if (!width || !height) return null;
  const target = W / H;
  let cw = width;
  let ch = height;
  if (width / height > target) cw = Math.round(height * target);
  else ch = Math.round(width / target);
  const cropped = img.crop({ x: Math.floor((width - cw) / 2), y: Math.floor((height - ch) / 2), width: cw, height: ch });
  return cropped.resize({ width: W, height: H, quality: 'best' });
}

/** Box blur (three passes ≈ Gaussian) of a 4-channel bitmap, in place. */
function blur(buf, w, h, r, passes = 3) {
  const tmp = new Float32Array(Math.max(w, h) * 4);
  const run = (len, stride, start) => {
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += buf[start + Math.min(len - 1, Math.max(0, i)) * stride + c];
      for (let i = 0; i < len; i++) {
        tmp[i * 4 + c] = sum / (2 * r + 1);
        sum += buf[start + Math.min(len - 1, i + r + 1) * stride + c] - buf[start + Math.max(0, i - r) * stride + c];
      }
    }
    for (let i = 0; i < len; i++) for (let c = 0; c < 4; c++) buf[start + i * stride + c] = tmp[i * 4 + c];
  };
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) run(w, 4, y * w * 4);
    for (let x = 0; x < w; x++) run(h, w * 4, x * 4);
  }
  return buf;
}

/** A tall picture fitted to the thumbnail's height, over a blurred, darkened copy of itself. */
function portraitThumb(img) {
  const { width, height } = img.getSize();
  if (!width || !height) return null;
  const pw = Math.min(W, Math.max(1, Math.round(H * width / height)));
  const fg = img.resize({ width: pw, height: H, quality: 'best' }).toBitmap();
  const out = Buffer.from(coverResize(img).toBitmap());
  if (out.length !== W * H * 4 || fg.length !== pw * H * 4) return coverResize(img);
  blur(out, W, H, 14);
  for (let i = 0; i < out.length; i += 4) { out[i] *= 0.5; out[i + 1] *= 0.5; out[i + 2] *= 0.5; }
  const x0 = Math.floor((W - pw) / 2);
  for (let y = 0; y < H; y++) fg.copy(out, (y * W + x0) * 4, y * pw * 4, (y + 1) * pw * 4);
  return nativeImage.createFromBitmap(out, { width: W, height: H });
}

/** Width and height of a scene item's design canvas, or null. */
function sceneSize(item) {
  if (Array.isArray(item.size) && item.size[0] > 0 && item.size[1] > 0) return { w: item.size[0], h: item.size[1] };
  try {
    const sc = JSON.parse(fs.readFileSync(item.source, 'utf8').replace(/^\uFEFF/, ''));
    if (sc.width > 0 && sc.height > 0) return { w: sc.width, h: sc.height };
  } catch { /* unreadable */ }
  return null;
}

class Thumbnailer {
  constructor(library) {
    this.library = library;
    this.queue = [];
    this.running = false;
  }

  enqueue(ids, { force = false } = {}) {
    for (const id of ids) {
      const item = this.library.get(id);
      if (!item) continue;
      if (!force && item.thumb && fs.existsSync(path.join(paths.thumbs(), item.thumb))) continue;
      if (!this.queue.includes(id)) this.queue.push(id);
    }
    this.pump();
  }

  /** Queue every item lacking a thumbnail. */
  fillMissing() {
    this.enqueue(this.library.items.map((i) => i.id));
  }

  async pump() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        const id = this.queue.shift();
        const item = this.library.get(id);
        if (!item) continue;
        try {
          const img = await this.render(item);
          if (img && !img.isEmpty()) {
            const name = item.id + '.jpg';
            fs.writeFileSync(path.join(paths.thumbs(), name), img.toJPEG(85));
            this.library.setThumb(item.id, name);
          }
        } catch (err) {
          console.warn('[thumbs] failed for', item.title, '-', err.message);
        }
      }
    } finally {
      this.running = false;
    }
  }

  async fromFile(file) {
    let img = nativeImage.createFromPath(file);
    if (img.isEmpty()) {
      try { img = await nativeImage.createThumbnailFromPath(file, { width: 960, height: 540 }); } catch { /* unsupported */ }
    }
    return img && !img.isEmpty() ? coverResize(img) : null;
  }

  async render(item) {
    if (item.preview && fs.existsSync(item.preview)) {
      const img = await this.fromFile(item.preview);
      if (img) return img;
    }
    if (item.type === 'image') {
      const img = await this.fromFile(item.source);
      if (img) return img;
    }
    return this.capture(item);
  }

  async capture(item) {
    const size = item.type === 'scene' ? sceneSize(item) : null;
    const tall = !!size && size.h > size.w * 1.05;
    const win = new BrowserWindow({
      show: false,
      width: tall ? 540 : 1280,
      height: tall ? 960 : 720,
      frame: false,
      skipTaskbar: true,
      webPreferences: wallpaperWebPreferences({ offscreen: true }),
    });
    try {
      harden(win, item);
      win.webContents.setAudioMuted(true);
      win.webContents.setFrameRate(30);
      await loadItem(win, item, { mode: 'thumb', general: { fps: 30 }, volume: 0, timeoutMs: 15000 });
      if (item.type === 'shader' || item.type === 'scene') await new Promise((r) => setTimeout(r, 400));
      const img = await win.webContents.capturePage();
      return tall ? portraitThumb(img) : coverResize(img);
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
  }
}

module.exports = { Thumbnailer };
