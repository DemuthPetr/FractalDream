# Fractal Dream

An animated desktop wallpaper that endlessly generates and morphs random fractals, in the spirit of
Electric Sheep. It runs on **Windows**, on **any Linux desktop** (tray app), and as a native
**KDE Plasma** wallpaper. All three use the same renderer, stories and video analyzer, so they look the same.

- **Two engines**: classic escape-time fractals (mandalas, tunnels, bubbles in bubbles) and **fractal
  flames** (glowing filaments, like Electric Sheep), mixed or on their own.
- **Journey**: a steady flight through lit 3D fractal worlds (Mandelbox caverns, Kleinian caves, Menger
  cathedrals) that sinks into ever finer detail, then passes through a portal into the next world. Levels go
  through seven depths, from *Surface* to *Source*, each stranger than the last. Trips fly here in their
  flight and hyperspace phases.
- **Three classic styles**: *Varied* (the default: Julia, Newton, Mandelbox, Kleinian and liquid families,
  each framed by a camera probe), *Bold* (big graphic shapes, deep blacks) and *Lace* (dense glowing filaments).
- **Multi-monitor**: **Span** (one image across all), **Mirror**, or **Independent**. Screens stay in
  sync without talking to each other.
- **Stories**: looping trip arcs (onset → peak → afterglow, form constants, breakthrough, mushroom
  trip, hyperspace…) that drive tunnels, spirals, lattices, breathing, flashes and colour.
- **Story from a video**: paste a YouTube link (or pick a file) in Settings. The analyzer turns its
  motion, zoom, spin, colour, symmetry, flashes and darkness into a new story. Links show the title
  and size first, then are streamed; nothing is saved.
- Pauses on screens covered by a maximised or fullscreen window (games), and when the session locks.
- **Diagnostics**: debug overlay (FPS, timings, story values), per-screen stats, optional DevTools.

## Screenshots
Taken from the running Windows wallpaper (1920×1200, render resolution 100 %).

| | |
|---|---|
| ![Varied: Newton basins](docs/screenshots/varied-newton.jpg) | ![Varied: kaleidoscope](docs/screenshots/varied-kaleidoscope.jpg) |
| *Varied style: spiralling basins* | *Varied style: a kaleidoscope* |
| ![Fractal flame: spiral](docs/screenshots/flame-spiral.jpg) | ![Fractal flame: orb](docs/screenshots/flame-orb.jpg) |
| *Fractal flame: a glowing spiral* | *Fractal flame: an orb of filaments* |
| ![Journey: star](docs/screenshots/journey-star.jpg) | ![Journey: cave](docs/screenshots/journey-cave.jpg) |
| *Journey: a structure floating in space* | *Journey: deep in a cave world* |
| ![Varied: mandala](docs/screenshots/varied-mandala.jpg) | ![Lace](docs/screenshots/lace.jpg) |
| *Varied style: a liquid mandala* | *Lace style: dense glowing filaments* |
| ![Trip simulator: DMT breakthrough](docs/screenshots/trip-dmt-breakthrough.jpg) | ![Settings window](docs/screenshots/settings-window.png) |
| *Trip simulator: DMT, the breakthrough* | *Windows: the Settings window with live preview* |

## Windows
Windows 10/11, .NET 8 Desktop Runtime, WebView2 Runtime (preinstalled on current Windows).
```powershell
.\build.ps1 -Run
```
The app ends up in `dist\` (`FractalDream.exe` plus the `web` folder). It lives in the tray.

## Linux (any desktop environment or window manager)
A tray app that draws behind the desktop on every monitor:
- **Wayland**: a layer-shell background surface. Works on KDE Plasma, Sway, Hyprland, river, Wayfire,
  labwc, niri and COSMIC. GNOME has no layer-shell; there it runs through XWayland and is best-effort.
- **X11**: a desktop-type window below everything. Works on XFCE, MATE, Cinnamon, LXQt, i3, Openbox,
  bspwm and others.
- **Tray icon**: StatusNotifier/XEmbed. On GNOME it needs the AppIndicator extension, which Ubuntu
  ships.

Needs Qt 6 (Widgets, WebEngine, WebChannel, DBus), `layer-shell-qt` for Wayland and `libxcb` for X11.
```bash
cmake -S linux -B linux/build -DCMAKE_BUILD_TYPE=Release
cmake --build linux/build -j
sudo cmake --install linux/build        # or run linux/build/fractaldream from the source tree
```
Arch: `pacman -S qt6-webengine layer-shell-qt cmake`; Debian/Ubuntu: `apt install qt6-webengine-dev
liblayershellqtinterface-dev libxcb1-dev cmake`. Settings live in `~/.config/fractaldream/settings.json`,
stories made from videos in `~/.local/share/fractaldream/stories/`.

## KDE Plasma wallpaper
On Plasma the native wallpaper plugin is the better host: it sits under Plasma's own desktop icons and
widgets.
```bash
plasma/build.sh install
systemctl --user restart plasma-plasmashell.service
```
Then pick **Fractal Dream** in *Desktop and Wallpaper* (per screen; settings are shared by all screens).
If the tray app also runs, it detects the plugin and drives it instead of drawing on its own. Its
settings, story list and "Next fractal" then apply to the Plasma wallpaper.

## Video
Settings → Video (or the tray's Video menu) plays a video inside the wallpaper: a file, or a YouTube link
streamed with yt-dlp while it plays (nothing is saved). It's silent, loops, and runs in step on every
screen. Trails, flight and colour run over it, and Video mix blends it with the fractals.

## Stories from videos
Python 3, ffmpeg and, for links, yt-dlp (Windows: `winget install Python.Python.3.13 Gyan.FFmpeg
yt-dlp.yt-dlp`; Linux: from your distribution). See [docs/stories.md](docs/stories.md) for everything
about stories.

## Layout
| Path | What |
|---|---|
| `web/` | Shared renderer (WebGL2) and stories. Used unchanged by all three hosts; each host has a native settings window. |
| `analyzer/` | Shared video → story analyzer (stdlib Python + ffmpeg, yt-dlp for links). |
| `host/` | Windows tray app (C# .NET 8, WebView2). |
| `linux/` | Linux tray app (C++ Qt 6, Qt WebEngine). |
| `plasma/` | KDE Plasma wallpaper plugin (QML WebEngineView). |

## License and credit
Copyright © 2026 [DemuthPetr](https://github.com/DemuthPetr), the original author.

Fractal Dream is free software under the [GNU General Public License](LICENSE), version 3 or (at your option)
any later version. It comes without any warranty. Forks and modified versions are welcome under the same license.

**Forks must credit the original author.** As an additional term under section 7(b) of the GPLv3, copies and modified
versions must keep this notice: *"Based on Fractal Dream by DemuthPetr,
https://github.com/DemuthPetr/FractalDream"*, in the README or the app's legal notices.
