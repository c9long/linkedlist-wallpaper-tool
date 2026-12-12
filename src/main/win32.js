'use strict';
// Thin Win32 bindings (via koffi) used for desktop embedding, policy detection and input forwarding.
// Window handles are represented as plain JS numbers (intptr_t). HWNDs are 32-bit significant on
// 64-bit Windows, so they always fit in a double and can be compared / sent over IPC directly.

const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const dwmapi = koffi.load('dwmapi.dll');
const shell32 = koffi.load('shell32.dll');
const kernel32 = koffi.load('kernel32.dll');

koffi.alias('HWND', 'intptr_t');
const RECT = koffi.struct('RECT', { left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' });
const POINT = koffi.struct('POINT', { x: 'int32_t', y: 'int32_t' });
koffi.struct('MONITORINFO', { cbSize: 'uint32_t', rcMonitor: RECT, rcWork: RECT, dwFlags: 'uint32_t' });
const EnumWindowsProc = koffi.proto('bool __stdcall EnumWindowsProc(HWND hwnd, intptr_t lParam)');

const fn = {
  FindWindowW: user32.func('HWND __stdcall FindWindowW(const char16_t *cls, const char16_t *name)'),
  FindWindowExW: user32.func('HWND __stdcall FindWindowExW(HWND parent, HWND after, const char16_t *cls, const char16_t *name)'),
  SendMessageTimeoutW: user32.func('intptr_t __stdcall SendMessageTimeoutW(HWND hwnd, uint32_t msg, uintptr_t wParam, intptr_t lParam, uint32_t flags, uint32_t timeout, _Out_ uintptr_t *result)'),
  EnumWindows: user32.func('bool __stdcall EnumWindows(EnumWindowsProc *cb, intptr_t lParam)'),
  EnumChildWindows: user32.func('bool __stdcall EnumChildWindows(HWND parent, EnumWindowsProc *cb, intptr_t lParam)'),
  GetClassNameW: user32.func('int __stdcall GetClassNameW(HWND hwnd, _Out_ uint8_t *buf, int max)'),
  GetWindowTextW: user32.func('int __stdcall GetWindowTextW(HWND hwnd, _Out_ uint8_t *buf, int max)'),
  SetParent: user32.func('HWND __stdcall SetParent(HWND child, HWND parent)'),
  GetParent: user32.func('HWND __stdcall GetParent(HWND hwnd)'),
  GetAncestor: user32.func('HWND __stdcall GetAncestor(HWND hwnd, uint32_t flags)'),
  GetWindow: user32.func('HWND __stdcall GetWindow(HWND hwnd, uint32_t cmd)'),
  GetWindowLongPtrW: user32.func('intptr_t __stdcall GetWindowLongPtrW(HWND hwnd, int index)'),
  SetWindowLongPtrW: user32.func('intptr_t __stdcall SetWindowLongPtrW(HWND hwnd, int index, intptr_t value)'),
  SetLayeredWindowAttributes: user32.func('bool __stdcall SetLayeredWindowAttributes(HWND hwnd, uint32_t key, uint8_t alpha, uint32_t flags)'),
  SetWindowPos: user32.func('bool __stdcall SetWindowPos(HWND hwnd, HWND after, int x, int y, int cx, int cy, uint32_t flags)'),
  ShowWindow: user32.func('bool __stdcall ShowWindow(HWND hwnd, int cmd)'),
  IsWindow: user32.func('bool __stdcall IsWindow(HWND hwnd)'),
  IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(HWND hwnd)'),
  IsZoomed: user32.func('bool __stdcall IsZoomed(HWND hwnd)'),
  IsIconic: user32.func('bool __stdcall IsIconic(HWND hwnd)'),
  GetWindowRect: user32.func('bool __stdcall GetWindowRect(HWND hwnd, _Out_ RECT *rect)'),
  GetClientRect: user32.func('bool __stdcall GetClientRect(HWND hwnd, _Out_ RECT *rect)'),
  ScreenToClient: user32.func('bool __stdcall ScreenToClient(HWND hwnd, _Inout_ POINT *pt)'),
  ClientToScreen: user32.func('bool __stdcall ClientToScreen(HWND hwnd, _Inout_ POINT *pt)'),
  GetForegroundWindow: user32.func('HWND __stdcall GetForegroundWindow()'),
  WindowFromPoint: user32.func('HWND __stdcall WindowFromPoint(POINT pt)'),
  GetCursorPos: user32.func('bool __stdcall GetCursorPos(_Out_ POINT *pt)'),
  GetAsyncKeyState: user32.func('int16_t __stdcall GetAsyncKeyState(int vkey)'),
  MonitorFromWindow: user32.func('intptr_t __stdcall MonitorFromWindow(HWND hwnd, uint32_t flags)'),
  GetMonitorInfoW: user32.func('bool __stdcall GetMonitorInfoW(intptr_t monitor, _Inout_ MONITORINFO *info)'),
  GetMonitorInfoExW: user32.func('bool __stdcall GetMonitorInfoW(intptr_t monitor, _Inout_ uint8_t *info)'),
  MonitorFromPoint: user32.func('intptr_t __stdcall MonitorFromPoint(POINT pt, uint32_t flags)'),
  GetWindowThreadProcessId: user32.func('uint32_t __stdcall GetWindowThreadProcessId(HWND hwnd, _Out_ uint32_t *pid)'),
  SystemParametersInfoW: user32.func('bool __stdcall SystemParametersInfoW(uint32_t action, uint32_t param, void *pv, uint32_t winIni)'),
  GetDpiForWindow: user32.func('uint32_t __stdcall GetDpiForWindow(HWND hwnd)'),
  GetShellWindow: user32.func('HWND __stdcall GetShellWindow()'),
  RedrawWindow: user32.func('bool __stdcall RedrawWindow(HWND hwnd, void *rect, void *rgn, uint32_t flags)'),
  DwmGetWindowAttribute: dwmapi.func('int32_t __stdcall DwmGetWindowAttribute(HWND hwnd, uint32_t attr, _Out_ uint32_t *value, uint32_t size)'),
  SHQueryUserNotificationState: shell32.func('int32_t __stdcall SHQueryUserNotificationState(_Out_ int32_t *state)'),
  OpenProcess: kernel32.func('intptr_t __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)'),
  QueryFullProcessImageNameW: kernel32.func('bool __stdcall QueryFullProcessImageNameW(intptr_t process, uint32_t flags, _Out_ uint8_t *buf, _Inout_ uint32_t *size)'),
  CloseHandle: kernel32.func('bool __stdcall CloseHandle(intptr_t handle)'),
};

const C = {
  GWL_STYLE: -16,
  GWL_EXSTYLE: -20,
  WS_CHILD: 0x40000000,
  WS_POPUP: 0x80000000,
  WS_VISIBLE: 0x10000000,
  WS_CLIPSIBLINGS: 0x04000000,
  WS_CLIPCHILDREN: 0x02000000,
  WS_CAPTION: 0x00C00000,
  WS_THICKFRAME: 0x00040000,
  WS_SYSMENU: 0x00080000,
  WS_MINIMIZEBOX: 0x00020000,
  WS_MAXIMIZEBOX: 0x00010000,
  WS_EX_LAYERED: 0x00080000,
  WS_EX_TOOLWINDOW: 0x00000080,
  WS_EX_NOACTIVATE: 0x08000000,
  WS_EX_APPWINDOW: 0x00040000,
  WS_EX_TOPMOST: 0x00000008,
  WS_EX_TRANSPARENT: 0x00000020,
  WS_EX_NOREDIRECTIONBITMAP: 0x00200000,
  LWA_ALPHA: 0x2,
  HWND_TOP: 0,
  HWND_BOTTOM: 1,
  SWP_NOSIZE: 0x0001,
  SWP_NOMOVE: 0x0002,
  SWP_NOZORDER: 0x0004,
  SWP_NOACTIVATE: 0x0010,
  SWP_FRAMECHANGED: 0x0020,
  SWP_SHOWWINDOW: 0x0040,
  SWP_HIDEWINDOW: 0x0080,
  SWP_NOOWNERZORDER: 0x0200,
  SW_HIDE: 0,
  SW_SHOWNOACTIVATE: 4,
  SW_SHOWNA: 8,
  SMTO_NORMAL: 0x0,
  GA_PARENT: 1,
  GA_ROOT: 2,
  GA_ROOTOWNER: 3,
  GW_HWNDNEXT: 2,
  GW_CHILD: 5,
  MONITOR_DEFAULTTONULL: 0,
  MONITOR_DEFAULTTONEAREST: 2,
  DWMWA_CLOAKED: 14,
  SPI_GETDESKWALLPAPER: 0x0073,
  SPI_SETDESKWALLPAPER: 0x0014,
  SPIF_UPDATEINIFILE: 0x01,
  RDW_INVALIDATE: 0x0001,
  RDW_ERASE: 0x0004,
  RDW_ALLCHILDREN: 0x0080,
  RDW_UPDATENOW: 0x0100,
  RDW_FRAME: 0x0400,
  VK_LBUTTON: 0x01,
  VK_RBUTTON: 0x02,
  // SHQueryUserNotificationState results
  QUNS_BUSY: 2,
  QUNS_RUNNING_D3D_FULL_SCREEN: 3,
  QUNS_PRESENTATION_MODE: 4,
};

const nameBuf = Buffer.alloc(512);

function utf16(buf, chars) {
  return buf.toString('utf16le', 0, Math.max(0, chars) * 2);
}

function className(hwnd) {
  if (!hwnd) return '';
  const n = fn.GetClassNameW(hwnd, nameBuf, 256);
  return utf16(nameBuf, n);
}

function windowText(hwnd) {
  if (!hwnd) return '';
  const n = fn.GetWindowTextW(hwnd, nameBuf, 256);
  return utf16(nameBuf, n);
}

function enumWindows(cb) {
  fn.EnumWindows((h) => cb(h) !== false, 0);
}

function enumChildWindows(parent, cb) {
  fn.EnumChildWindows(parent, (h) => cb(h) !== false, 0);
}

/** Direct children of a window, top of z-order first. */
function directChildren(parent) {
  const out = [];
  let c = fn.GetWindow(parent, C.GW_CHILD);
  let guard = 0;
  while (c && guard++ < 4096) {
    out.push(c);
    c = fn.GetWindow(c, C.GW_HWNDNEXT);
  }
  return out;
}

function windowRect(hwnd) {
  const r = {};
  if (!fn.GetWindowRect(hwnd, r)) return null;
  return r;
}

function clientRect(hwnd) {
  const r = {};
  if (!fn.GetClientRect(hwnd, r)) return null;
  return r;
}

function screenToClient(hwnd, x, y) {
  const pt = { x, y };
  fn.ScreenToClient(hwnd, pt);
  return pt;
}

function clientToScreen(hwnd, x, y) {
  const pt = { x, y };
  fn.ClientToScreen(hwnd, pt);
  return pt;
}

function getStyle(hwnd) { return Number(fn.GetWindowLongPtrW(hwnd, C.GWL_STYLE)); }
function getExStyle(hwnd) { return Number(fn.GetWindowLongPtrW(hwnd, C.GWL_EXSTYLE)); }
// Styles are 32-bit flags; convert to a signed 32-bit int so koffi accepts the value for intptr_t.
function setStyle(hwnd, v) { return fn.SetWindowLongPtrW(hwnd, C.GWL_STYLE, v | 0); }
function setExStyle(hwnd, v) { return fn.SetWindowLongPtrW(hwnd, C.GWL_EXSTYLE, v | 0); }

function isCloaked(hwnd) {
  const out = [0];
  const hr = fn.DwmGetWindowAttribute(hwnd, C.DWMWA_CLOAKED, out, 4);
  return hr === 0 && out[0] !== 0;
}

function processId(hwnd) {
  const out = [0];
  fn.GetWindowThreadProcessId(hwnd, out);
  return out[0];
}

/** Executable file name of a process ("chrome.exe"), or '' if it cannot be read. */
function processName(pid) {
  const h = pid ? fn.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid) : 0;
  if (!h) return '';
  try {
    const buf = Buffer.alloc(1040);
    const size = [520];
    if (!fn.QueryFullProcessImageNameW(h, 0, buf, size)) return '';
    return buf.toString('utf16le', 0, size[0] * 2).split(/[\\/]/).pop();
  } finally {
    fn.CloseHandle(h);
  }
}

function monitorInfoForWindow(hwnd) {
  const mon = fn.MonitorFromWindow(hwnd, C.MONITOR_DEFAULTTONEAREST);
  if (!mon) return null;
  const info = { cbSize: 40, rcMonitor: {}, rcWork: {}, dwFlags: 0 };
  if (!fn.GetMonitorInfoW(mon, info)) return null;
  return { handle: Number(mon), monitor: info.rcMonitor, work: info.rcWork, primary: (info.dwFlags & 1) === 1 };
}

/**
 * Windows' number for the monitor at a screen point (physical pixels): n from its device name \\.\DISPLAYn,
 * or 0 if there is no monitor there.
 */
function displayNumberAt(x, y) {
  const mon = fn.MonitorFromPoint({ x: Math.round(x), y: Math.round(y) }, C.MONITOR_DEFAULTTONULL);
  if (!mon) return 0;
  const info = Buffer.alloc(104); // MONITORINFOEXW: MONITORINFO (40 bytes) + szDevice[32] (UTF-16)
  info.writeUInt32LE(104, 0);
  if (!fn.GetMonitorInfoExW(mon, info)) return 0;
  const device = info.toString('utf16le', 40, 104).split('\0')[0];
  const m = /DISPLAY(\d+)$/i.exec(device);
  return m ? Number(m[1]) : 0;
}

function cursorPos() {
  const pt = {};
  if (!fn.GetCursorPos(pt)) return null;
  return pt;
}

function isKeyDown(vk) {
  return (fn.GetAsyncKeyState(vk) & 0x8000) !== 0;
}

function userNotificationState() {
  const out = [0];
  if (fn.SHQueryUserNotificationState(out) !== 0) return 0;
  return out[0];
}

function sendMessageTimeout(hwnd, msg, wParam, lParam, timeout = 1000) {
  const out = [0];
  return fn.SendMessageTimeoutW(hwnd, msg, wParam, lParam, C.SMTO_NORMAL, timeout, out);
}

function getDesktopWallpaperPath() {
  const buf = Buffer.alloc(1040);
  if (!fn.SystemParametersInfoW(C.SPI_GETDESKWALLPAPER, 520, buf, 0)) return '';
  const s = buf.toString('utf16le');
  const nul = s.indexOf('\0');
  return nul >= 0 ? s.slice(0, nul) : s;
}

/** Re-applies the current Windows wallpaper, forcing the shell to repaint the desktop background. */
function refreshDesktopWallpaper() {
  const p = getDesktopWallpaperPath();
  const buf = Buffer.from(p + '\0', 'utf16le');
  return fn.SystemParametersInfoW(C.SPI_SETDESKWALLPAPER, 0, buf, C.SPIF_UPDATEINIFILE);
}

function hwndFromBuffer(buf) {
  if (!buf || buf.length < 4) return 0;
  return buf.length >= 8 ? Number(buf.readBigInt64LE(0)) : buf.readInt32LE(0);
}

module.exports = {
  koffi, fn, C,
  className, windowText, enumWindows, enumChildWindows, directChildren,
  windowRect, clientRect, screenToClient, clientToScreen,
  getStyle, getExStyle, setStyle, setExStyle,
  isCloaked, processId, processName, monitorInfoForWindow, displayNumberAt, cursorPos, isKeyDown,
  userNotificationState, sendMessageTimeout,
  getDesktopWallpaperPath, refreshDesktopWallpaper, hwndFromBuffer,
};
