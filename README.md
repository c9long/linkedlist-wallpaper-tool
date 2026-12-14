# LinkedList's Wallpaper Tool

An animated-wallpaper app for Windows 10/11. It puts videos, images, web pages, GLSL shaders and layered scenes you make yourself **behind your desktop icons**. Everything is stored locally: there is no account, no Workshop and no network service.

## Run it

```powershell
npm install                       # installs koffi (the Win32 bridge) and Electron's dev tools
node node_modules/electron/install.js   # only if Electron's binary is missing (npm 11 skips install scripts)
npm start                         # run from source
npm run dist                      # build dist\LinkedList's Wallpaper Tool Setup <version>.exe
npm run dist:dir                  # unpacked build in dist\win-unpacked (no installer)
npm run update                    # build, then update the installed app in place (see below)
npm run check                     # syntax-check all JS/JSON
```

`npm run update` updates an installed copy in place. It quits the running app cleanly, copies the new build over the install folder, and changes the version shown in Installed apps, then starts the app again in the tray if it was running. Shortcuts, the startup entry and your data stay as they are. Install the first time with the installer from `npm run dist`; the installer itself updates by uninstalling and reinstalling. `"LinkedList's Wallpaper Tool.exe" --quit` asks a running copy to quit.

The installer is unsigned, so SmartScreen may show "Windows protected your PC". Choose **More info → Run anyway**.

When the app is launched with `--hidden` (as the "Start with Windows" login item does), it starts in the tray.

Windows shows its own desktop background before any app has started, so your old background can flash for a moment at sign-in. To avoid that, turn on **Settings → General → Match the Windows background**. It sets the Windows background of each monitor to a still of the wallpaper playing there, and updates it when you change wallpapers. It saves your original background first, and turning the setting off puts that background back (a picture you choose in Windows Settings while it is on becomes the one that is restored).

## What it does

| Area | Details |
|---|---|
| Wallpaper types | **Video** (mp4, webm, mov, mkv, m4v, ogv), **image** (jpg, png, gif, webp, avif, bmp, svg), **web** (a local folder with `index.html` or a `project.json`), **URL** (any site; YouTube links become a muted, looping embed) **shader** (Shadertoy-style GLSL) and **scene** (layered wallpapers made in the scene editor, see below). |
| Library | Add items by drag-and-drop or the **Add** button (files, folders, URLs). It has search, type filters, favorites, sorting, auto thumbnails, and "On 1 / On 2" badges showing where each wallpaper is in use. Removing an item from the library never deletes your files. |
| Displays | Choose a wallpaper or playlist per monitor, apply one to all monitors, or span one wallpaper across the whole desktop. Displays are numbered like Windows does: the main display is Display 1, and the others follow Windows' own order. **Re-attach** rebuilds the desktop windows if Explorer restarts. Explorer crashes are detected and handled automatically every 3 s. |
| Customize | Each wallpaper keeps its own settings. Videos and images: scaling, alignment, background color, mirror, brightness/contrast/saturation/hue/blur. Images can also zoom, pan or follow the mouse (parallax). Videos have speed, sound and volume. Shaders have speed, render scale, mouse and color controls. Scenes have speed, mouse parallax, particle amount, render resolution and color controls, plus a switch for each layer its creator chose to make optional. Web wallpapers show the properties defined in their `project.json`. |
| Playlists | Rotate wallpapers in order or shuffled, every 1 minute to every day, or only when you click **Next** (in the Displays view and the tray). The order is edited by dragging. |
| Performance | Separate rules for when another app is focused, maximized or fullscreen, and when on battery. Each rule can keep running, mute, pause or fully stop (which frees the GPU and RAM). Rules apply per monitor or to all monitors. A spanned wallpaper pauses only when every monitor it covers is hidden. Also: an FPS cap and pausing while the PC is locked. |
| Audio | Audio-reactive wallpapers (including scenes with an audio visualizer or a pulse-to-music effect) get a live 64-band spectrum of your system output via loopback capture. No microphone is used. Capture runs only while a visible wallpaper is listening. |
| Mouse | Web and shader wallpapers receive mouse movement and clicks whenever the cursor is over the bare desktop. Scenes use the mouse for parallax. |
| Create | A **scene editor** for layered wallpapers (images, text and clocks, gradients, particles, audio bars) with effects, painted masks and mouse parallax. Also a **shader editor** with live preview, error highlighting on the offending line, templates, and Ctrl+S to save. Everything you save is added to the library with its own controls. |
| Tray | Open, Pause, Mute, Next wallpaper, jump to a view, Quit. Closing the window keeps the app in the tray (this can be changed in Settings). |

## Included wallpapers

**Web:** Aurora Night, Constellation, Audio Spectrum, Liquid Gradient, Code Rain, Minimal Clock and Starfield Warp. Each has its own properties (colors, speed, density and similar).
**Shaders:** Neon Plasma, Retro Horizon, Pulse Rings (audio), Drifting Clouds and Glass Cells (mouse).
**Scenes** (made in the scene editor, with 4K pictures and 2K and 1080p versions): Moonlit Lake, Sakura Breeze, Neon Rain and Deep Sea. Each has mouse parallax and a switch for its optional layers; **Edit a copy** opens one in the editor.
**Vertical scenes** (2160 × 3840, for portrait monitors, with 2K and 1080p versions): Bamboo Grove, Canyon Falls, Storm Lighthouse, Winter Cabin, Lantern Festival, Balloon Valley, Ringed Planet (clock), Volcano, Koi Pond and Sea of Clouds (clock). Search the Library for "vertical" to list them. On a landscape screen they are cropped to cover it.

Every included wallpaper is sharp at 1080p, 2K and 4K. Web and shader wallpapers are drawn live at the screen's own resolution, up to 4K, including at display scaling up to 300%. Scenes load the version of each picture that matches the screen. The Library shows this in a wallpaper's details as 4K · 2K · 1080p.

To hide an included wallpaper, use **Remove** on it. Hidden wallpapers can be brought back in Settings.

## Web wallpapers and `project.json`

Folders that follow the common web-wallpaper layout work as-is:

```json
{
  "title": "My Wallpaper",
  "type": "web",
  "file": "index.html",
  "preview": "preview.jpg",
  "general": {
    "properties": {
      "speed":  { "type": "slider", "text": "Speed", "value": 1, "min": 0, "max": 5, "step": 0.1, "order": 1 },
      "color":  { "type": "color",  "text": "Tint",  "value": "0.2 0.6 1" },
      "stars":  { "type": "bool",   "text": "Stars", "value": true },
      "mode":   { "type": "combo",  "text": "Mode",  "value": "a", "options": [ { "label": "A", "value": "a" }, { "label": "B", "value": "b" } ] },
      "extra":  { "type": "slider", "text": "Star count", "value": 50, "min": 0, "max": 200, "condition": "stars.value == true" }
    }
  }
}
```

Supported property types: `slider`, `color` (`"r g b"` with values from 0 to 1), `bool`, `combo`, `textinput`, `text` (a label), `file` and `directory`. The `condition` field is also supported.

Your page can use these APIs:

```js
window.wallpaperPropertyListener = {
  applyUserProperties(props) { if (props.speed) speed = props.speed.value; },
  applyGeneralProperties(g)  { /* g.fps */ },
  setPaused(paused)          { /* stop your loop */ }
};
window.wallpaperRegisterAudioListener(bins => { /* 128 floats: 64 left + 64 right, 0..1 */ });
```

Wallpaper Engine's own scene wallpapers (`project.json` with `"type": "scene"`) are not supported: they need its proprietary renderer. Build your own in the scene editor instead.

## Scene editor

**Create → Scene** makes layered, animated wallpapers. Start from an image, a blank canvas or a template (Starry night, Snowfall, Rainy evening, Ember glow, Music visualizer). In the Library you can also use **More → Make a scene from this image**.

| Part | What you can do |
|---|---|
| Layers | **Image** (from a file, from your library, or dropped onto the editor), **text** with live clock and date tokens (`{time}`, `{time:s}`, `{date}`, `{weekday}`, `{shortdate}`, `{year}`, …), **color or gradient** (linear or radial), **particles** (snow, rain, dust motes, fireflies, embers, bubbles, twinkling stars, petals) and **audio visualizer** (bars, mirrored bars or a ring). Reorder by dragging in the layer list; hide with the eye icon. |
| Placement | Drag layers on the canvas. The handles scale and rotate (Shift snaps rotation to 15°), and the edge handles resize gradients, visualizers and particle areas. Layers snap to the canvas center and edges; hold Shift to place freely. Arrow keys nudge by 1 px (Shift: 10 px). Each layer also has opacity, a blend mode (normal, add, screen, multiply) and mirroring. |
| Effects | Up to 8 per image, text or gradient layer: **water ripple**, **waves**, **sway** (trees, grass), **scroll** (clouds, fog; wraps around), **pulse & flicker** (smooth, flickering or following the bass), **color adjust** and **blur**. |
| Masks | **Paint mask** limits an effect to the part of the layer you paint, so only the water ripples or only the lamp flickers. Right mouse button or Alt erases; the mouse wheel or `[` `]` changes the brush size; `X` switches paint and erase. Fill, Clear, Invert and stroke undo are in the bar under the canvas. |
| Motion | Per layer: float, drift, rotate, rock or breathe. **Mouse depth** sets how much a layer follows the mouse (negative values move it the other way), and **Mouse parallax** in Scene settings scales the whole effect. Turn on **Preview parallax** under the canvas to try it. |
| Options for users | "Let users hide this layer" adds a switch for that layer to the wallpaper's settings in the Library. |
| Saving | Ctrl+S saves to the library, **Save & apply** also puts it on your desktop, and **Save as new** keeps the original. A wallpaper that is on screen updates as soon as you save. Undo and redo cover every change (Ctrl+Z, Ctrl+Y). Ctrl+D duplicates a layer; Delete removes it. |
| Sharing | **Library → More → Export scene…** writes a self-contained folder (`scene.json`, `assets\`, `masks\`). Drop that folder, or its `scene.json`, into the app to import it. |

The canvas size defaults to your main display; Scene settings also offer vertical sizes (1080 × 1920, 1440 × 2560, 2160 × 3840) for portrait monitors. On other screens the scene is scaled to cover them, like a background picture, so edges can be cropped on screens with a different shape.

Scenes whose pictures are sharper than Full HD also get smaller copies of their images when you save them (`variants\2k\`, `variants\1080p\`). For each picture, every screen loads the smallest copy that is still sharp at the size it is drawn, so a 4K scene on a 1080p monitor decodes and keeps a quarter of the pixels in GPU memory. A canvas can stay 1920 × 1080 and still be 4K: use pictures twice its size and place them at half scale (a picture at least half the canvas size is placed to cover it, which does this for you). Effect strengths such as ripple, sway and blur are measured in the picture's own pixels, so a twice-as-big picture needs twice the strength for the same look. The Library shows a scene's sizes in its details (for example 4K · 2K · 1080p).

## Shader uniforms

Write a `mainImage(out vec4 fragColor, in vec2 fragCoord)` function. These uniforms are available:

| Uniform | Meaning |
|---|---|
| `iResolution` | Canvas size in pixels (`vec3`) |
| `iTime`, `iTimeDelta`, `iFrame`, `iFrameRate` | Clock and frame counters (`iTime` is scaled by the Speed control) |
| `iMouse` | `xy` = cursor in pixels; `zw` = position of the last click while the button is held |
| `iDate` | Year, month, day, seconds since midnight |
| `iChannel0` | 64×2 audio texture: `texture(iChannel0, vec2(f, 0.25)).r` gives the level at frequency `f` from 0 to 1 (row 0 is the left channel, row 1 the right) |

GLSL ES 3.0 (WebGL2) is used. `texture2D` and `gl_FragColor` are aliased, so most older snippets compile.

## Where things are stored

`%APPDATA%\LinkedList's Wallpaper Tool\`:
- `library.json`, `playlists.json`, `settings.json`: your data, saved atomically. A corrupt file is backed up and replaced with defaults.
- `thumbs\`: generated thumbnails.
- `creations\`: shaders you wrote in Create.
- `scenes\`: scenes you made, one folder each with `scene.json`, the images it uses, the painted masks and, for scenes with pictures sharper than Full HD, smaller copies of the images in `variants\`. Images you add are copied here, so moving the originals does not break a scene. Unsaved drafts older than a day are removed at startup.
- `background\`: the stills used by **Match the Windows background**, a copy of your original background, and `state.json`. Emptied when the setting is turned off.
- `logs\events.log`: why wallpapers paused, resumed or were re-attached (for example `Display 2: pause (An app is maximized) by Notepad (notepad.exe)`).

**Settings → Data folder → Open** opens it. Your own videos and images stay where they are; the library only references them.

Before 1.5.0 the app was called Free Wallpaper Engine and used `%APPDATA%\Free Wallpaper Engine\`. The first start of 1.5.0 copies your library, settings, playlists, scenes, shaders and thumbnails from there and turns off the old version's start-with-Windows entry. The old folder is left untouched, so you can delete it, and uninstall the old version, once everything is there.

## How it sits behind the icons

On every Windows version the app sends Explorer's undocumented `0x052C` message, which creates the `WorkerW` layer that sits between the wallpaper and the icons. The app then makes each wallpaper a child window of that layer. How the window tree looks depends on the Windows version:

- **Older Windows 10/11:** the icons live in one top-level `WorkerW` and the wallpaper goes into the next one.
- **Windows 11 24H2 and later:** the icon view (`SHELLDLL_DefView`) and the `WorkerW` are both children of `Progman`. The app detects this automatically.

On first launch the app briefly shows a magenta test window behind the icons. It checks a screenshot to confirm the window is visible, then remembers which attach method worked. A different method can be chosen in **Settings → Desktop integration**, which also has the **Run test** button and **Desktop window tree → Show** (a dump of the shell windows).

### Troubleshooting

- **The wallpaper is not visible, or covers the icons:** go to **Settings → Desktop integration → Visibility test → Run test**. If it still fails, pick another method, then click **Re-attach wallpapers**.
- **The wallpaper disappeared after Explorer restarted:** it re-attaches within a few seconds. **Re-attach** (Displays view) does it immediately.
- **A video will not play:** Chromium decodes H.264, VP8/VP9 and AV1. HEVC/H.265 works only with hardware support. Re-encode to H.264 or VP9.
- **A web wallpaper shows a blank page:** open it in Library and check its file path. URL wallpapers need the site to allow being displayed (some sites block it).
- **A wallpaper stays paused:** open `logs\events.log` in the data folder. Each pause names the window that caused it. A maximized or fullscreen window on that monitor pauses it on purpose; change the rules in Settings → Performance.
- **High GPU use:** lower the FPS cap in Settings, lower a shader's render scale, or set the "maximized/fullscreen" rules to **Stop**.
- **An audio-reactive wallpaper stops reacting:** the system-audio capture restarts itself when its track ends, when your audio devices change, and after 15 s of pure silence (then less often while the silence lasts), so it should come back within seconds of sound playing. Restarts for a reason other than silence are listed in `logs\events.log` as `[audio] capture restarted`.
- **A thin line at the bottom edge of a monitor:** each wallpaper stops one pixel short of the bottom on purpose. A window that covers a monitor exactly can make Windows treat it like a fullscreen game. After you play a game in fullscreen, a FreeSync or other variable refresh rate monitor would then follow the wallpaper's frame rate instead of its own, and the whole screen would stutter. The row usually sits under the taskbar, and with **Match the Windows background** it shows a still of the same wallpaper.

## Project layout

```
src/main/        Electron main process: desktop embedding (win32.js, desktop.js), wallpaper windows,
                 library, playlists, performance policy, audio, mouse, tray, IPC, the Windows background
                 (desktop-wallpaper.js, background.js)
src/preload/     Bridges for the UI, the wallpaper pages and the audio capture page
src/renderer/    ui/ (the app window), host/ (video/image/shader/scene renderer), audio/ (loopback FFT),
                 shared/shader-engine.js, shared/scene-engine.js (WebGL2 scene renderer)
src/builtin/     Included web wallpapers
src/shaders/     Included shaders
src/scenes/      Included scenes (index.json + one folder per scene, same format as an export)
scripts/         make-icons.js, check.js
```

## License

MIT. See [LICENSE](LICENSE).
