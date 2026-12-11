'use strict';
const { Tray, Menu, nativeImage, app } = require('electron');
const paths = require('./paths');

function createTray(ctx) {
  const { manager, settings, playlists } = ctx;
  let icon = nativeImage.createFromPath(paths.assets('tray.png'));
  if (icon.isEmpty()) icon = nativeImage.createFromPath(paths.assets('icon.png')).resize({ width: 16, height: 16 });
  const tray = new Tray(icon);
  tray.setToolTip("LinkedList's Wallpaper Tool");

  const hasPlaylist = () => [...manager.slots.keys()].some((k) => {
    const a = manager.assignmentFor(k);
    return a && a.kind === 'playlist';
  });

  const build = () => Menu.buildFromTemplate([
    { label: "Open LinkedList's Wallpaper Tool", click: () => ctx.showUi() },
    { type: 'separator' },
    {
      label: 'Pause wallpapers',
      type: 'checkbox',
      checked: manager.userPaused,
      click: (mi) => { manager.setUserPaused(mi.checked); refresh(); },
    },
    {
      label: 'Mute',
      type: 'checkbox',
      checked: !!settings.data.audio.muted,
      click: (mi) => {
        settings.data.audio.muted = mi.checked;
        settings.save();
        manager.audioSettingsChanged();
        if (ctx.ui && !ctx.ui.isDestroyed()) ctx.ui.webContents.send('fwe:settings', settings.data);
      },
    },
    {
      label: 'Next wallpaper',
      enabled: hasPlaylist(),
      click: () => require('./ipc').nextWallpaper(ctx),
    },
    { type: 'separator' },
    { label: 'Library', click: () => ctx.showUi('library') },
    { label: 'Displays', click: () => ctx.showUi('displays') },
    { label: 'Settings', click: () => ctx.showUi('settings') },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]);

  function refresh() {
    if (tray.isDestroyed()) return;
    tray.setContextMenu(build());
    const paused = manager.userPaused;
    tray.setToolTip("LinkedList's Wallpaper Tool" + (paused ? ' (paused)' : ''));
  }

  tray.on('click', () => ctx.showUi());
  manager.on('status', refresh);
  playlists.on('changed', refresh);
  refresh();
  tray.refresh = refresh;
  return tray;
}

module.exports = { createTray };
