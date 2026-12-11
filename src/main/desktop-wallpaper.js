'use strict';
// Windows' own desktop background, per monitor, through the IDesktopWallpaper COM interface (Windows 8+).
// Used by "Match the Windows background". Monitor ids are device paths, which stay the same across restarts.

const koffi = require('koffi');

const ole32 = koffi.load('ole32.dll');
const shell32 = koffi.load('shell32.dll');

koffi.struct('DW_GUID', { Data1: 'uint32_t', Data2: 'uint16_t', Data3: 'uint16_t', Data4: koffi.array('uint8_t', 8) });
koffi.struct('DW_RECT', { left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' });

const CoInitializeEx = ole32.func('int32_t __stdcall CoInitializeEx(void *reserved, uint32_t coinit)');
const CoCreateInstance = ole32.func('int32_t __stdcall CoCreateInstance(DW_GUID *clsid, void *outer, uint32_t ctx, DW_GUID *iid, _Out_ void **out)');
const CoTaskMemFree = ole32.func('void __stdcall CoTaskMemFree(void *p)');
const SHParseDisplayName = shell32.func('int32_t __stdcall SHParseDisplayName(const char16_t *name, void *bindCtx, _Out_ void **pidl, uint32_t sfgaoIn, void *sfgaoOut)');
const SHCreateShellItemArrayFromIDLists = shell32.func('int32_t __stdcall SHCreateShellItemArrayFromIDLists(uint32_t count, void **pidls, _Out_ void **array)');

// IUnknown (0-2), then IDesktopWallpaper in declaration order.
const SLOT = { Release: 2, SetWallpaper: 3, GetWallpaper: 4, GetMonitorDevicePathAt: 5, GetMonitorDevicePathCount: 6, GetMonitorRECT: 7, SetBackgroundColor: 8, GetBackgroundColor: 9, SetPosition: 10, GetPosition: 11, SetSlideshow: 12, GetSlideshow: 13, SetSlideshowOptions: 14, GetSlideshowOptions: 15, GetStatus: 17 };
// IShellItemArray: GetCount 7, GetItemAt 8. IShellItem: GetDisplayName 5.
const SIGDN_FILESYSPATH = 0x80058000;
const PROTO = {
  Release: koffi.proto('uint32_t __stdcall DW_Release(void *self)'),
  SetWallpaper: koffi.proto('int32_t __stdcall DW_SetWallpaper(void *self, const char16_t *monitor, const char16_t *path)'),
  GetWallpaper: koffi.proto('int32_t __stdcall DW_GetWallpaper(void *self, const char16_t *monitor, _Out_ void **path)'),
  GetMonitorDevicePathAt: koffi.proto('int32_t __stdcall DW_GetMonitorDevicePathAt(void *self, uint32_t index, _Out_ void **id)'),
  GetMonitorDevicePathCount: koffi.proto('int32_t __stdcall DW_GetMonitorDevicePathCount(void *self, _Out_ uint32_t *count)'),
  GetMonitorRECT: koffi.proto('int32_t __stdcall DW_GetMonitorRECT(void *self, const char16_t *monitor, _Out_ DW_RECT *rect)'),
  SetBackgroundColor: koffi.proto('int32_t __stdcall DW_SetBackgroundColor(void *self, uint32_t color)'),
  GetBackgroundColor: koffi.proto('int32_t __stdcall DW_GetBackgroundColor(void *self, _Out_ uint32_t *color)'),
  SetPosition: koffi.proto('int32_t __stdcall DW_SetPosition(void *self, int32_t position)'),
  GetPosition: koffi.proto('int32_t __stdcall DW_GetPosition(void *self, _Out_ int32_t *position)'),
  GetStatus: koffi.proto('int32_t __stdcall DW_GetStatus(void *self, _Out_ uint32_t *state)'),
  SetSlideshow: koffi.proto('int32_t __stdcall DW_SetSlideshow(void *self, void *items)'),
  GetSlideshow: koffi.proto('int32_t __stdcall DW_GetSlideshow(void *self, _Out_ void **items)'),
  SetSlideshowOptions: koffi.proto('int32_t __stdcall DW_SetSlideshowOptions(void *self, uint32_t options, uint32_t tickMs)'),
  GetSlideshowOptions: koffi.proto('int32_t __stdcall DW_GetSlideshowOptions(void *self, _Out_ uint32_t *options, _Out_ uint32_t *tickMs)'),
  ArrayGetCount: koffi.proto('int32_t __stdcall DW_ArrayGetCount(void *self, _Out_ uint32_t *count)'),
  ArrayGetItemAt: koffi.proto('int32_t __stdcall DW_ArrayGetItemAt(void *self, uint32_t index, _Out_ void **item)'),
  ItemGetDisplayName: koffi.proto('int32_t __stdcall DW_ItemGetDisplayName(void *self, uint32_t sigdn, _Out_ void **name)'),
};

/** Call method `slot` of any COM object. */
function comCall(self, slot, proto, ...args) {
  const vtbl = koffi.decode(self, 'void *');
  const fn = koffi.decode(vtbl, 'void *', slot + 1)[slot];
  return koffi.call(fn, proto, self, ...args);
}
const release = (obj) => { if (obj) comCall(obj, 2, PROTO.Release); };

/** DESKTOP_WALLPAPER_POSITION */
const POSITION = { center: 0, tile: 1, stretch: 2, fit: 3, fill: 4, span: 5 };
const DSS_SLIDESHOW = 2; // DESKTOP_SLIDESHOW_STATE: a slideshow is configured (DSS_ENABLED = 1 only means it could be)

function guid(s) {
  const h = s.replace(/[{}-]/g, '');
  const data4 = [];
  for (let i = 0; i < 8; i++) data4.push(parseInt(h.substr(16 + i * 2, 2), 16));
  return { Data1: parseInt(h.substr(0, 8), 16), Data2: parseInt(h.substr(8, 4), 16), Data3: parseInt(h.substr(12, 4), 16), Data4: data4 };
}
const CLSID_DesktopWallpaper = guid('C2CF3110-460E-4fc1-B9D0-8A1C0C9CC4BD');
const IID_IDesktopWallpaper = guid('B92B56A9-8B55-4E14-9A89-0199BBB6F93B');

const failed = (hr) => hr < 0;
const hex = (hr) => '0x' + (hr >>> 0).toString(16);

/** Run fn(dw) with a fresh IDesktopWallpaper, released afterwards. */
function withDesktopWallpaper(fn) {
  CoInitializeEx(null, 0x2); // apartment-threaded; already initialized on Electron's main thread is fine
  const out = [null];
  const hr = CoCreateInstance(CLSID_DesktopWallpaper, null, 0x17, IID_IDesktopWallpaper, out);
  if (failed(hr) || !out[0]) throw new Error('IDesktopWallpaper unavailable (' + hex(hr) + ')');
  const self = out[0];
  const call = (name, ...args) => comCall(self, SLOT[name], PROTO[name], ...args);
  const takeString = (p) => {
    if (!p) return '';
    const s = koffi.decode(p, 'char16_t', -1);
    CoTaskMemFree(p);
    return s;
  };
  const dw = {
    /** Monitors Windows knows that are connected: [{ id, rect: { x, y, width, height } }] in physical pixels. */
    monitors() {
      const count = [0];
      if (failed(call('GetMonitorDevicePathCount', count))) return [];
      const list = [];
      for (let i = 0; i < count[0]; i++) {
        const p = [null];
        if (failed(call('GetMonitorDevicePathAt', i, p))) continue;
        const id = takeString(p[0]);
        const r = {};
        if (!id || call('GetMonitorRECT', id, r) !== 0) continue; // not connected
        if (r.right <= r.left || r.bottom <= r.top) continue;
        list.push({ id, rect: { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top } });
      }
      return list;
    },
    /** The picture on one monitor ('' for a solid color). */
    get(id) {
      const p = [null];
      const hr = call('GetWallpaper', id, p);
      if (failed(hr)) throw new Error('GetWallpaper failed (' + hex(hr) + ')');
      return takeString(p[0]);
    },
    set(id, file) {
      const hr = call('SetWallpaper', id, file || '');
      if (failed(hr)) throw new Error('SetWallpaper failed (' + hex(hr) + ')');
    },
    /** The solid color behind the pictures (COLORREF), or null. */
    color() {
      const v = [0];
      return failed(call('GetBackgroundColor', v)) ? null : v[0];
    },
    setColor(c) {
      const hr = call('SetBackgroundColor', c >>> 0);
      if (failed(hr)) throw new Error('SetBackgroundColor failed (' + hex(hr) + ')');
    },
    position() {
      const v = [0];
      return failed(call('GetPosition', v)) ? POSITION.fill : v[0];
    },
    setPosition(v) {
      const hr = call('SetPosition', v);
      if (failed(hr)) throw new Error('SetPosition failed (' + hex(hr) + ')');
    },
    /** The running Windows slideshow: { paths, options, tickMs }, or null when there is none. */
    slideshow() {
      const v = [0];
      if (failed(call('GetStatus', v)) || !(v[0] & DSS_SLIDESHOW)) return null;
      const arr = [null];
      if (failed(call('GetSlideshow', arr)) || !arr[0]) return null;
      const paths = [];
      try {
        const n = [0];
        comCall(arr[0], 7, PROTO.ArrayGetCount, n);
        for (let i = 0; i < n[0]; i++) {
          const item = [null];
          if (failed(comCall(arr[0], 8, PROTO.ArrayGetItemAt, i, item)) || !item[0]) continue;
          const name = [null];
          if (!failed(comCall(item[0], 5, PROTO.ItemGetDisplayName, SIGDN_FILESYSPATH, name))) {
            const p = takeString(name[0]);
            if (p) paths.push(p);
          }
          release(item[0]);
        }
      } finally {
        release(arr[0]);
      }
      const options = [0];
      const tick = [0];
      call('GetSlideshowOptions', options, tick);
      return paths.length ? { paths, options: options[0], tickMs: tick[0] } : null;
    },
    /** Start a slideshow of these files or folders (as saved by slideshow()). */
    setSlideshow(show) {
      const pidls = [];
      try {
        for (const p of show.paths) {
          const out = [null];
          if (!failed(SHParseDisplayName(p, null, out, 0, null)) && out[0]) pidls.push(out[0]);
        }
        if (!pidls.length) throw new Error('slideshow folder not found');
        const arr = [null];
        const hr = SHCreateShellItemArrayFromIDLists(pidls.length, pidls, arr);
        if (failed(hr) || !arr[0]) throw new Error('slideshow list not made (' + hex(hr) + ')');
        try {
          const set = call('SetSlideshow', arr[0]);
          if (failed(set)) throw new Error('SetSlideshow failed (' + hex(set) + ')');
        } finally {
          release(arr[0]);
        }
        if (show.tickMs) call('SetSlideshowOptions', show.options >>> 0, show.tickMs >>> 0);
      } finally {
        for (const p of pidls) CoTaskMemFree(p);
      }
    },
  };
  try {
    return fn(dw);
  } finally {
    release(self);
  }
}

module.exports = { withDesktopWallpaper, POSITION };
