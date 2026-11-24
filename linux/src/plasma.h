#pragma once
#include <QJsonObject>
#include <QString>

// KDE Plasma integration. On Plasma the native wallpaper plugin (plasma/, "Fractal Dream") is the better
// host: it sits under Plasma's own desktop icons and widgets. The tray app then draws nothing itself and
// drives the plugin through the shared file the plugin already syncs across screens (~/.config/fractaldreamrc).
namespace Plasma {

bool session();          // running in a KDE Plasma session
bool pluginInstalled();  // org.petr.fractaldream wallpaper package present
bool pluginActive();     // set on at least one desktop
bool setPluginActive(bool on);   // on every desktop (off: back to the plain image wallpaper)

// Tray settings -> plugin (writes fractaldreamrc and bumps its Stamp so every screen picks it up).
void pushSettings(const QJsonObject &settings);
// Plugin -> tray settings, if the plugin side changed since `seenStamp` (edits in Plasma's dialog).
bool pullSettings(QJsonObject *settings, QString *seenStamp);
// "Next fractal": bumps the plugin's Skip counter.
void skip();
// "Pause": the plugin stops rendering on every screen.
void setPaused(bool paused);
QString rcFile();

} // namespace Plasma
