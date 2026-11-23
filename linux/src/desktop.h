#pragma once
#include <QJsonObject>
#include <QList>
#include <QRect>
#include <QString>

class QScreen;
class QWidget;

// Desktop-environment-agnostic placement of the wallpaper windows and the facts the pause logic needs.
namespace Desktop {

enum class Backend { LayerShell, X11Desktop, Unsupported };
Backend backend();
QString backendName();
QString desktopName();   // XDG_CURRENT_DESKTOP / session, for diagnostics

// Must be called after the widget has a native window and before show().
// Wayland: a wlr-layer-shell surface on the background layer of `screen` (KDE, Sway, Hyprland, river,
// Wayfire, labwc, niri, COSMIC…). X11: a _NET_WM_WINDOW_TYPE_DESKTOP window below everything, on all
// workspaces, skipped by taskbars and pagers (XFCE, MATE, Cinnamon, LXQt, i3, Openbox, bspwm…).
bool placeBehindDesktop(QWidget *w, QScreen *screen);

// Frames of visible fullscreen or maximised windows on the current workspace, in logical desktop
// coordinates. X11 only (Wayland gives clients no view of other windows; there the compositor
// stops frame callbacks for hidden surfaces instead). `supported` tells which case applies.
QList<QRect> coveringRects(bool *supported);

// systemd-logind LockedHint of this session (most DEs set it when the screen locks).
bool sessionLocked();

// CPU % (of one core × cores) and RSS of this process and its children (QtWebEngineProcess…).
QJsonObject processStats();

} // namespace Desktop
