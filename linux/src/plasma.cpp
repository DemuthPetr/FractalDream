#include "plasma.h"

#include <QDateTime>
#include <QDBusInterface>
#include <QDBusReply>
#include <QFileInfo>
#include <QRandomGenerator>
#include <QSettings>
#include <QStandardPaths>

namespace Plasma {

static const char *PluginId = "org.petr.fractaldream";

bool session()
{
    return qEnvironmentVariable("XDG_CURRENT_DESKTOP").contains("KDE", Qt::CaseInsensitive)
        || qEnvironmentVariable("KDE_FULL_SESSION") == "true";
}

bool pluginInstalled()
{
    return !QStandardPaths::locate(QStandardPaths::GenericDataLocation,
                                   QStringLiteral("plasma/wallpapers/%1/metadata.json").arg(PluginId)).isEmpty();
}

static QString evaluate(const QString &script, bool *ok = nullptr)
{
    QDBusInterface shell("org.kde.plasmashell", "/PlasmaShell", "org.kde.PlasmaShell");
    QDBusReply<QString> r = shell.call("evaluateScript", script);
    if (ok)
        *ok = r.isValid();
    return r.isValid() ? r.value() : QString();
}

bool pluginActive()
{
    if (!session())
        return false;
    const QString out = evaluate(QStringLiteral(
        "var n = 0; desktops().forEach(function (d) { if (d.wallpaperPlugin === '%1') n++; }); print(n);").arg(PluginId));
    return out.trimmed().toInt() > 0;
}

bool setPluginActive(bool on)
{
    bool ok = false;
    evaluate(QStringLiteral("desktops().forEach(function (d) { d.wallpaperPlugin = '%1'; });")
                 .arg(on ? PluginId : "org.kde.image"), &ok);
    return ok;
}

QString rcFile()
{
    return QStandardPaths::writableLocation(QStandardPaths::GenericConfigLocation) + "/fractaldreamrc";
}

// Same keys the plugin's main.xml uses; the plugin's QtCore Settings reads category "General".
static const QList<QPair<QString, QString>> Keys = {
    {"speed", "Speed"}, {"holdSeconds", "HoldSeconds"}, {"morphSeconds", "MorphSeconds"},
    {"brightness", "Brightness"}, {"renderScale", "RenderScale"}, {"trail", "Trail"}, {"fps", "Fps"},
    {"story", "Story"}, {"storyStart", "StoryStart"}, {"storyPace", "StoryPace"}, {"vignette", "Vignette"},
    {"engine", "Engine"}, {"flameShare", "FlameShare"}, {"style", "Style"}, {"debug", "Debug"},
    {"fly", "Fly"}, {"flyPace", "FlyPace"},
    {"videoSrc", "VideoSrc"}, {"videoMix", "VideoMix"}, {"videoStart", "VideoStart"},
};
static const QStringList Modes = {"span", "mirror", "independent"};   // plugin MultiMonitor index

void pushSettings(const QJsonObject &s)
{
    QSettings rc(rcFile(), QSettings::IniFormat);
    rc.beginGroup("General");
    for (const auto &[json, key] : Keys)
        rc.setValue(key, s.value(json).toVariant());
    rc.setValue("MultiMonitor", qMax(0, Modes.indexOf(s.value("mode").toString())));
    rc.setValue("Stamp", QStringLiteral("tray-%1-%2").arg(QDateTime::currentMSecsSinceEpoch())
                             .arg(QRandomGenerator::global()->generate()));
    rc.endGroup();
    rc.sync();
}

void skip()
{
    QSettings rc(rcFile(), QSettings::IniFormat);
    rc.beginGroup("General");
    rc.setValue("Skip", rc.value("Skip", 0).toInt() + 1);
    rc.setValue("Stamp", QStringLiteral("tray-%1-%2").arg(QDateTime::currentMSecsSinceEpoch())
                             .arg(QRandomGenerator::global()->generate()));
    rc.endGroup();
    rc.sync();
}

void setPaused(bool paused)
{
    QSettings rc(rcFile(), QSettings::IniFormat);
    rc.beginGroup("General");
    rc.setValue("Paused", paused);
    rc.setValue("Stamp", QStringLiteral("tray-%1-%2").arg(QDateTime::currentMSecsSinceEpoch())
                             .arg(QRandomGenerator::global()->generate()));
    rc.endGroup();
    rc.sync();
}

bool pullSettings(QJsonObject *s, QString *seenStamp)
{
    if (!QFileInfo::exists(rcFile()))
        return false;
    QSettings rc(rcFile(), QSettings::IniFormat);
    rc.beginGroup("General");
    const QString stamp = rc.value("Stamp").toString();
    if (stamp.isEmpty() || stamp == *seenStamp)
        return false;
    *seenStamp = stamp;
    if (stamp.startsWith("tray-"))
        return false;   // our own write
    bool changed = false;
    for (const auto &[json, key] : Keys) {
        if (!rc.contains(key))
            continue;
        const QJsonValue cur = s->value(json);
        QJsonValue v;
        if (cur.isBool())
            v = rc.value(key).toBool();
        else if (cur.isDouble())
            v = rc.value(key).toDouble();
        else
            v = rc.value(key).toString();
        if (v != cur) {
            s->insert(json, v);
            changed = true;
        }
    }
    const int mm = rc.value("MultiMonitor", 0).toInt();
    if (mm >= 0 && mm < Modes.size() && s->value("mode").toString() != Modes[mm]) {
        s->insert("mode", Modes[mm]);
        changed = true;
    }
    return changed;
}

} // namespace Plasma
