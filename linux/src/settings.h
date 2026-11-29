#pragma once
#include <QJsonObject>
#include <QList>
#include <QString>

// Paths of the shared data (web renderer, analyzer) and of the user's files.
namespace Paths {
QString dataDir();        // contains web/ and analyzer/ (installed share dir, or the source tree)
QString webDir();
QString analyzer();
QString configFile();     // ~/.config/fractaldream/settings.json
QString userStoriesDir(); // ~/.local/share/fractaldream/stories (same as analyze_video.py and the Plasma plugin)
}

// Settings with the same keys and defaults as the Windows app (host/AppSettings.cs).
class AppSettings
{
public:
    static QJsonObject defaults();
    static AppSettings load();
    // Merges known keys; returns true if anything changed.
    bool merge(const QJsonObject &incoming);
    void save() const;

    QJsonObject values;
    QString mode() const { return values.value("mode").toString("span"); }
    bool pauseWhenCovered() const { return values.value("pauseWhenCovered").toBool(true); }
    bool debug() const { return values.value("debug").toBool(false); }
    bool remoteDebugging() const { return values.value("remoteDebugging").toBool(false); }

    // XDG autostart entry (~/.config/autostart/fractaldream.desktop).
    static bool startOnLogin();
    static void setStartOnLogin(bool on);
};

// Built-in stories (web/stories) and the user's stories made from videos.
struct StoryInfo
{
    QString id, name, description, path;
};
namespace Stories {
QList<StoryInfo> list();
}

// Trip simulator (web/trip.js generates the story): story id trip:<substance>:<dose 1-4>:<minutes>.
struct TripSubstance
{
    QString id, name;
    int minutes;   // default length
    QString about;
};
namespace Trips {
QList<TripSubstance> substances();
QStringList doses();                       // index 0 = dose 1 (light)
QString id(const QString &substance, int dose, int minutes);
bool parse(const QString &id, QString *substance, int *dose, int *minutes);
QString label(const QString &id);          // "LSD, strong, 60 min" or ""
}
