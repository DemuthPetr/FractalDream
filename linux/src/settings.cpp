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
        {"style", "varied"},
        {"fly", 0.0},
        {"flyPace", 1.0},
        {"videoMix", 0.5},
        {"videoStart", 0},
        {"debug", false},
        // host only
        {"pauseWhenCovered", true},
        {"remoteDebugging", false},
        {"video", ""},            // "" | "file:<path>" | "url:<link>"; the page gets videoSrc from VideoServer
        {"videoRecent", QJsonArray()},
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
