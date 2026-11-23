# Fractal Dream for Windows

An animated desktop wallpaper that endlessly generates and morphs random fractals, in the spirit of
Electric Sheep. Windows port of the KDE Plasma wallpaper of the same name
([DemuthPetr/FractalDream-Plasma](https://github.com/DemuthPetr/FractalDream-Plasma)).

- Renders behind the desktop icons on every monitor: **Span** (one image across all), **Mirror**, or **Independent**.
- **Stories**: looping arcs (onset → peak → afterglow, form constants, breakthrough…) that drive tunnels,
  spirals, lattices, breathing, flashes and colour.
- **Two engines**: classic escape-time fractals (mandalas, tunnels, bubbles in bubbles) and **fractal flames**
  (glowing filaments, like Electric Sheep), mixed or on their own.
- **Trip-simulation stories** (Mushroom trip, Acid peak, Hyperspace, Salvia pull, Dark turn, Geometry ladder, Flame voyage).
- **Story from a video**: paste a YouTube link (or pick a file) in Settings and the analyzer turns its motion,
  zoom, spin, colour, symmetry, flashes and darkness into a new story. Links are streamed, nothing is saved, and it shows the title and size first.
- Pauses automatically on screens covered by a maximised or fullscreen window (games), and when the PC is locked.
- **Diagnostics**: debug overlay (FPS, frame and GPU timings, CPU/GPU/VRAM/RAM of the app, story values),
  live per-screen table in Settings, optional DevTools remote debugging, copyable report.
- Tray icon: settings with live preview, story picker, monitor mode, next fractal, pause, start with Windows.

## Requirements
Windows 10/11, .NET 8 Desktop Runtime, Microsoft Edge WebView2 Runtime (preinstalled on current Windows).
For stories from videos: Python 3, ffmpeg and, for links, yt-dlp:
```powershell
winget install Python.Python.3.13
winget install Gyan.FFmpeg
winget install yt-dlp.yt-dlp
```

## Build
```powershell
.\build.ps1 -Run
```
The app ends up in `dist\` (`FractalDream.exe` plus the `web` folder).

See [docs/stories.md](docs/stories.md) for everything about stories.
