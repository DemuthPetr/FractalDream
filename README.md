# Fractal Dream for Windows

An animated desktop wallpaper that endlessly generates and morphs random fractals, in the spirit of
Electric Sheep. Windows port of the KDE Plasma wallpaper of the same name.

- Renders behind the desktop icons on every monitor: **Span** (one image across all), **Mirror**, or **Independent**.
- **Stories**: looping arcs (onset → peak → afterglow, form constants, breakthrough…) that drive tunnels,
  spirals, lattices, breathing, flashes and colour.
- Pauses automatically on screens covered by a maximised or fullscreen window (games), and when the PC is locked.
- Tray icon: settings with live preview, story picker, monitor mode, next fractal, pause, start with Windows.

## Requirements
Windows 10/11, .NET 8 Desktop Runtime, Microsoft Edge WebView2 Runtime (preinstalled on current Windows).

## Build
```powershell
.\build.ps1 -Run
```
The app ends up in `dist\` (`FractalDream.exe` plus the `web` folder).
