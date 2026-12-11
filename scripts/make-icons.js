// Renders the app icon SVG to PNGs and a multi-size .ico using Electron's offscreen renderer.
// Run with: npx electron scripts/make-icons.js
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const OUT = path.join(__dirname, '..', 'assets');

const SVG = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#a194ff"/>
      <stop offset="0.5" stop-color="#5a4bf0"/>
      <stop offset="1" stop-color="#1fc2b2"/>
    </linearGradient>
    <linearGradient id="sun" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffe7a0"/>
      <stop offset="1" stop-color="#ff9a66"/>
    </linearGradient>
    <clipPath id="r"><rect x="8" y="8" width="240" height="240" rx="58"/></clipPath>
  </defs>
  <g clip-path="url(#r)">
    <rect width="256" height="256" fill="url(#bg)"/>
    <circle cx="168" cy="96" r="38" fill="url(#sun)"/>
    <path d="M0 172 C 52 136, 92 146, 130 166 S 212 198, 256 156 V256 H0Z" fill="#1b1544" opacity="0.6"/>
    <path d="M0 204 C 62 172, 112 184, 152 204 S 222 224, 256 198 V256 H0Z" fill="#0d0e12" opacity="0.88"/>
  </g>
  <rect x="9" y="9" width="238" height="238" rx="57" fill="none" stroke="#ffffff" stroke-opacity="0.2" stroke-width="2"/>
</svg>`;

async function render(win, size) {
  const html = `<html><body style="margin:0;background:transparent">${SVG(size)}</body></html>`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 150));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
  return img.resize({ width: size, height: size }).toPNG();
}

function ico(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const win = new BrowserWindow({
    show: false, width: 256, height: 256, transparent: true, frame: false,
    webPreferences: { offscreen: true },
  });
  win.webContents.setZoomFactor(1);
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
  const pngs = [];
  for (const s of sizes) pngs.push({ size: s, data: await render(win, s) });
  const by = (s) => pngs.find((p) => p.size === s).data;
  fs.writeFileSync(path.join(OUT, 'icon.png'), by(256));
  fs.writeFileSync(path.join(OUT, 'tray.png'), by(16));
  fs.writeFileSync(path.join(OUT, 'tray@2x.png'), by(32));
  fs.writeFileSync(path.join(OUT, 'icon.ico'), ico(pngs.filter((p) => [16, 24, 32, 48, 64, 128, 256].includes(p.size))));
  console.log('icons written to', OUT);
  app.quit();
});
