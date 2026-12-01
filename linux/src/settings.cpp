#include "settings.h"

#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QStandardPaths>

namespace Paths {

QString dataDir()
{
    static QString dir;
    if (!dir.isEmpty())
        return dir;
    const QString exe = QCoreApplication::applicationDirPath();
    const QStringList candidates = {
        qEnvironmentVariable("FRACTALDREAM_DATA"),
        exe + "/../share/fractaldream",   // installed: <prefix>/bin + <prefix>/share/fractaldream
        exe + "/../..",                   // source tree: linux/build/fractaldream
        exe + "/../../..",
    };
    for (const QString &c : candidates) {
        if (!c.isEmpty() && QFileInfo::exists(c + "/web/index.html")) {
            dir = QDir(c).canonicalPath();
            break;
        }
    }
    if (dir.isEmpty())
        dir = QStandardPaths::locate(QStandardPaths::GenericDataLocation, "fractaldream", QStandardPaths::LocateDirectory);
    return dir;
}

QString webDir() { return dataDir() + "/web"; }
QString analyzer() { return dataDir() + "/analyzer/analyze_video.py"; }

QString configFile()
{
    return QStandardPaths::writableLocation(QStandardPaths::GenericConfigLocation) + "/fractaldream/settings.json";
}

QString userStoriesDir()
{
    return QStandardPaths::writableLocation(QStandardPaths::GenericDataLocation) + "/fractaldream/stories";
}

} // namespace Paths

QJsonObject AppSettings::defaults()
{
    return {
        {"mode", "span"},
        {"speed", 1.0},
        {"holdSeconds", 12},
        {"morphSeconds", 8},
        {"brightness", 1.0},
        {"renderScale", 0.6},
        {"trail", 0.55},
        {"fps", 30},
        {"story", ""},
        {"storyStart", 0},
        {"storyPace", 1.0},
        {"vignette", 0.5},
        {"engine", "both"},
        {"flameShare", 0.5},
        {"levelSeconds", 90},   // journey engine: seconds per level (world)
        {"style", "varied"},
        {"fly", 0.0},
        {"flyPace", 1.0},
        {"videoMix", 0.5},
        {"videoStart", 0},
        {"videoState", "playing"}, // playing | paused | stopped (same on every screen)
        {"videoPos", 0.0},         // seconds since videoStart where a paused video is held
        {"skip", 0},            // "Next fractal" count; every page offsets its genomes by it
        {"debug", false},
        // host only
        {"pauseWhenCovered", true},
        {"remoteDebugging", false},
        {"video", ""},            // "" | "file:<path>" | "url:<link>"; the page gets videoSrc from VideoServer
        {"videoRecent", QJsonArray()},
        {"videoQuality", 0},      // links: max video height (360…2160); 0 = auto (tallest screen × render scale)
    };
}

AppSettings AppSettings::load()
{
    AppSettings s;
    s.values = defaults();
    QFile f(Paths::configFile());
    if (f.open(QIODevice::ReadOnly)) {
        const auto doc = QJsonDocument::fromJson(f.readAll());
        if (doc.isObject())
            s.merge(doc.object());
    }
    return s;
}

bool AppSettings::merge(const QJsonObject &incoming)
{
    const QJsonObject known = defaults();
    bool changed = false;
    for (auto it = incoming.begin(); it != incoming.end(); ++it) {
        if (!known.contains(it.key()) || it.value().isNull() || it.value().isUndefined())
            continue;
        if (values.value(it.key()) != it.value()) {
            values.insert(it.key(), it.value());
            changed = true;
        }
    }
    return changed;
}

void AppSettings::save() const
{
    QDir().mkpath(QFileInfo(Paths::configFile()).path());
    QFile f(Paths::configFile());
    if (f.open(QIODevice::WriteOnly | QIODevice::Truncate))
        f.write(QJsonDocument(values).toJson(QJsonDocument::Indented));
}

static QString autostartFile()
{
    return QStandardPaths::writableLocation(QStandardPaths::GenericConfigLocation) + "/autostart/fractaldream.desktop";
}

bool AppSettings::startOnLogin() { return QFileInfo::exists(autostartFile()); }

void AppSettings::setStartOnLogin(bool on)
{
    if (!on) {
        QFile::remove(autostartFile());
        return;
    }
    QDir().mkpath(QFileInfo(autostartFile()).path());
    QFile f(autostartFile());
    if (!f.open(QIODevice::WriteOnly | QIODevice::Truncate))
        return;
    const QString exe = QCoreApplication::applicationFilePath();
    f.write(QStringLiteral("[Desktop Entry]\nType=Application\nName=Fractal Dream\n"
                           "Comment=Animated fractal wallpaper\nExec=\"%1\"\nIcon=fractaldream\n"
                           "X-GNOME-Autostart-enabled=true\n").arg(exe).toUtf8());
}

namespace Stories {

static void add(QList<StoryInfo> &list, const QString &dir, const QString &kind)
{
    const QFileInfoList files = QDir(dir).entryInfoList({"*.json"}, QDir::Files, QDir::Name);
    for (const QFileInfo &fi : files) {
        const QString id = fi.completeBaseName();
        if (id == "index")
            continue;
        QFile f(fi.absoluteFilePath());
        if (!f.open(QIODevice::ReadOnly))
            continue;
        const QJsonObject o = QJsonDocument::fromJson(f.readAll()).object();
        if (o.isEmpty())
            continue;   // broken story
        QString name = o.value("name").toString(id);
        if (kind == "user")
            name += " (from video)";
        list.append({kind + ":" + id, name, o.value("description").toString(), fi.absoluteFilePath()});
    }
}

QList<StoryInfo> list()
{
    QList<StoryInfo> out;
    add(out, Paths::webDir() + "/stories", "builtin");
    QDir().mkpath(Paths::userStoriesDir());
    add(out, Paths::userStoriesDir(), "user");
    return out;
}

} // namespace Stories

namespace Trips {

QList<TripSubstance> substances()
{
    // same profiles as web/trip.js
    return {
        {"lsd", "LSD", 60, "Long and clear: breathing, drifting surfaces, symmetrical textures, strong tracers and bright colour, in waves. About 10 h for real."},
        {"mushrooms", "Psilocybin mushrooms", 60, "Organic and earthy: melting, breathing surfaces, swirling tunnels, deep waves and introspective dips. About 5½ h for real."},
        {"dmt", "DMT", 15, "Seconds to come on: a chrysanthemum, then hyperspace, dense geometry, tunnels and rushes, a quick return. About 15 min for real."},
        {"mescaline", "Mescaline", 90, "Slow and very colourful: vivid saturated colour, lattices and form constants, a long gentle plateau. About 12 h for real."},
    };
}

QStringList doses() { return {"light", "common", "strong", "heroic"}; }

QString id(const QString &substance, int dose, int minutes)
{
    return QStringLiteral("trip:%1:%2:%3").arg(substance).arg(qBound(1, dose, 4)).arg(qBound(3, minutes, 1440));
}

bool parse(const QString &id, QString *substance, int *dose, int *minutes)
{
    const QStringList p = id.split(':');
    if (p.size() != 4 || p[0] != "trip")
        return false;
    *substance = p[1];
    *dose = qBound(1, p[2].toInt(), 4);
    *minutes = qBound(3, p[3].toInt(), 1440);
    return true;
}

QString label(const QString &tripId)
{
    QString s;
    int d, m;
    if (!parse(tripId, &s, &d, &m))
        return {};
    for (const TripSubstance &t : substances())
        if (t.id == s)
            return QStringLiteral("%1, %2, %3 min").arg(t.name, doses()[d - 1]).arg(m);
    return {};
}

} // namespace Trips
