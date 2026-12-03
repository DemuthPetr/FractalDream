#include "app.h"
#include "desktop.h"
#include "plasma.h"
#include "settingswindow.h"
#include "videoimport.h"
#include "videoserver.h"
#include "wallpaperwindow.h"

#include <QAction>
#include <QActionGroup>
#include <QApplication>
#include <QDesktopServices>
#include <QDir>
#include <QUrl>
#include <functional>
#include <QDateTime>
#include <QDebug>
#include <QFileInfo>
#include <QJsonArray>
#include <QMenu>
#include <QMessageBox>
#include <QProcess>
#include <QScreen>
#include <QWebEngineProfile>
#include <algorithm>

static qint64 nowSec() { return QDateTime::currentSecsSinceEpoch(); }

App::App(bool showSettings) : m_settings(AppSettings::load()), m_menu(new QMenu), m_import(new VideoImport(this)),
      m_video(new VideoServer(this))
{
    m_tray.setIcon(QIcon::fromTheme("fractaldream", QIcon(iconPath())));
    m_tray.setToolTip("Fractal Dream");
    m_tray.setContextMenu(m_menu);
    connect(m_menu, &QMenu::aboutToShow, this, &App::buildMenu);
    connect(&m_tray, &QSystemTrayIcon::activated, this, [this](QSystemTrayIcon::ActivationReason r) {
        if (r == QSystemTrayIcon::Trigger)
            this->showSettings();
    });
    buildMenu();
    m_tray.show();

    m_coverTimer.setInterval(1000);
    connect(&m_coverTimer, &QTimer::timeout, this, &App::updatePause);
    m_diagTimer.setInterval(1000);
    connect(&m_diagTimer, &QTimer::timeout, this, &App::updateDiagnostics);
    m_rebuildTimer.setSingleShot(true);
    m_rebuildTimer.setInterval(1500);
    connect(&m_rebuildTimer, &QTimer::timeout, this, &App::rebuild);
    // Plugin side edits (Plasma's own wallpaper dialog) flow back into this app's settings.
    m_plasmaTimer.setInterval(1500);
    connect(&m_plasmaTimer, &QTimer::timeout, this, [this] {
        QJsonObject s = m_settings.values;
        if (Plasma::pullSettings(&s, &m_plasmaStamp) && m_settings.merge(s)) {
            m_settings.save();
            if (m_settingsWindow)
                m_settingsWindow->pushState();
        }
    });

    auto screensChanged = [this] { m_rebuildTimer.start(); };
    connect(qApp, &QGuiApplication::screenAdded, this, screensChanged);
    connect(qApp, &QGuiApplication::screenRemoved, this, screensChanged);
    for (QScreen *s : QGuiApplication::screens())
        connect(s, &QScreen::geometryChanged, this, screensChanged);
    connect(qApp, &QGuiApplication::screenAdded, this, [this, screensChanged](QScreen *s) {
        connect(s, &QScreen::geometryChanged, this, screensChanged);
    });
    connect(m_import, &VideoImport::status, this, &App::onImportStatus);
    connect(m_video, &VideoServer::changed, this, [this] {
        qInfo().noquote() << "video:" << m_video->status() << m_video->url();
        sendToPages();
        if (m_settingsWindow)
            m_settingsWindow->pushState();
    });
    m_video->setSource(m_settings.values.value("video").toString(), videoHeight());

    // On KDE Plasma with the plugin installed, the plugin is the wallpaper (under Plasma's icons and widgets).
    // FRACTALDREAM_PLASMA=0 forces own windows (testing the layer-shell path on KDE).
    m_plasmaMode = qEnvironmentVariable("FRACTALDREAM_PLASMA") != "0" && Plasma::session() && Plasma::pluginInstalled()
        && Plasma::pluginActive();
    if (m_plasmaMode) {
        Plasma::pushSettings(pageSettings());
        Plasma::setPaused(false);   // a fresh start is never paused
        m_plasmaTimer.start();
    }
    rebuild();
    m_coverTimer.start();
    m_diagTimer.start();
    if (showSettings)
        this->showSettings();
}

App::~App()
{
    if (m_plasmaMode && m_userPaused)
        Plasma::setPaused(false);   // don't leave the Plasma wallpaper frozen after quitting
    if (m_plasmaMode && !m_video->url().isEmpty()) {
        QJsonObject s = m_settings.values;   // the video is served by this process: stop it in the plugin
        s.insert("videoSrc", "");
        Plasma::pushSettings(s);
    }
    m_import->kill();
    qDeleteAll(m_windows);
    delete m_settingsWindow;
    delete m_menu;
}

QString App::iconPath() const
{
    const QStringList c = {Paths::dataDir() + "/linux/fractaldream.png", QApplication::applicationDirPath() + "/../share/icons/hicolor/256x256/apps/fractaldream.png"};
    for (const QString &p : c)
        if (QFileInfo::exists(p))
            return p;
    return {};
}

void App::rebuild()
{
    qDeleteAll(m_windows);
    m_windows.clear();
    m_unsupported.clear();
    if (m_plasmaMode)
        return;
    if (Desktop::backend() == Desktop::Backend::Unsupported) {
        m_unsupported = "This session (" + QGuiApplication::platformName() + ") has no way to place windows behind the desktop.";
        return;
    }
    QList<QScreen *> screens = QGuiApplication::screens();
    std::sort(screens.begin(), screens.end(), [](QScreen *a, QScreen *b) {
        return a->geometry().x() != b->geometry().x() ? a->geometry().x() < b->geometry().x() : a->geometry().y() < b->geometry().y();
    });
    QRect field;
    for (QScreen *s : screens)
        field = field.united(s->geometry());
    for (int i = 0; i < screens.size(); ++i) {
        auto *w = new WallpaperWindow(screens[i], field, i);
        if (!w->start(pageSettings())) {
            delete w;
            m_unsupported = "Could not place the wallpaper behind the desktop (" + Desktop::backendName() + ").";
            continue;
        }
        m_windows.append(w);
    }
    updatePause();
}

void App::updatePause()
{
    m_locked = Desktop::sessionLocked();
    QList<QRect> covering;
    if (m_settings.pauseWhenCovered() && !m_userPaused && !m_locked)
        covering = Desktop::coveringRects(&m_coverSupported);
    for (WallpaperWindow *w : m_windows) {
        bool pause = m_userPaused || m_locked;
        if (!pause && !covering.isEmpty() && w->screenPtr()) {
            const QRect work = w->screenPtr()->availableGeometry();
            const qint64 need = qint64(work.width()) * work.height() * 92 / 100;
            for (const QRect &r : covering) {
                const QRect x = r.intersected(w->screenRect());
                if (qint64(x.width()) * x.height() >= need) {
                    pause = true;
                    break;
                }
            }
        }
        w->setPaused(pause);
    }
    m_tray.setToolTip(m_userPaused ? "Fractal Dream (paused)" : "Fractal Dream");
}

// ---------- diagnostics (off by default: nothing is sampled unless debugging is on) ----------
void App::updateDiagnostics()
{
    if (!m_settings.debug()) {
        if (!m_lastHostStats.isEmpty() && m_settingsWindow)
            m_settingsWindow->onDiagnostics(diagnostics());
        m_lastHostStats = {};
        return;
    }
    m_lastHostStats = Desktop::processStats();
    for (WallpaperWindow *w : m_windows)
        w->sendHostStats(m_lastHostStats);
    if (m_settingsWindow)
        m_settingsWindow->onDiagnostics(diagnostics());
}

QJsonObject App::diagnostics() const
{
    QJsonArray screens;
    for (WallpaperWindow *w : m_windows) {
        const QRect r = w->screenRect();
        screens.append(QJsonObject{{"screen", w->index()},
                                   {"bounds", QStringLiteral("%1,%2 %3×%4").arg(r.x()).arg(r.y()).arg(r.width()).arg(r.height())},
                                   {"paused", w->paused()},
                                   {"stats", w->lastStats().isEmpty() ? QJsonValue() : QJsonValue(w->lastStats())}});
    }
    return {
        {"host", m_lastHostStats.isEmpty() ? QJsonValue() : QJsonValue(m_lastHostStats)},
        {"screens", screens},
        {"app", "Fractal Dream for Linux " + QApplication::applicationVersion()},
        {"webview", "Qt WebEngine " + QString(qVersion())},
        {"os", QSysInfo::prettyProductName() + " · " + Desktop::desktopName() + " · " + Desktop::backendName()
                   + (m_plasmaMode ? " · drawn by the Plasma wallpaper plugin" : "")},
        {"remoteDebugging", m_settings.remoteDebugging() ? QJsonValue("http://127.0.0.1:9333") : QJsonValue()},
        {"userPaused", m_userPaused},
        {"locked", m_locked},
    };
}

// ---------- settings ----------
QJsonObject App::state() const
{
    QJsonArray stories;
    for (const StoryInfo &s : Stories::list())
        stories.append(QJsonObject{{"id", s.id}, {"name", s.name}, {"description", s.description}});
    return {
        {"settings", pageSettings()},
        {"stories", stories},
        {"video", QJsonObject{{"status", m_video->status()}, {"error", m_video->error()}}},
        {"startWithWindows", AppSettings::startOnLogin()},
        {"userStoriesDir", Paths::userStoriesDir()},
        {"screens", int(QGuiApplication::screens().size())},
        {"platform", "linux"},
    };
}

void App::applySettings(const QJsonObject &incoming)
{
    const bool cdpBefore = m_settings.remoteDebugging();
    if (!m_settings.merge(incoming))
        return;
    m_settings.save();
    // The DevTools port is a start-up setting of Qt WebEngine: switching it needs a fresh process.
    if (m_settings.remoteDebugging() != cdpBefore) {
        restart(m_settingsWindow != nullptr);
        return;
    }
    m_video->setSource(m_settings.values.value("video").toString(), videoHeight());
    sendToPages();
    updatePause();
}

QJsonObject App::pageSettings() const
{
    QJsonObject s = m_settings.values;
    s.insert("videoSrc", m_video->url());
    return s;
}

void App::sendToPages()
{
    const QJsonObject s = pageSettings();
    if (m_plasmaMode)
        Plasma::pushSettings(s);
    for (WallpaperWindow *w : m_windows)
        w->sendSettings(s);
}

// Stream quality for links: the frames go through the trail pass at render scale, so more is wasted.
int App::videoHeight() const
{
    if (const int chosen = m_settings.values.value("videoQuality").toInt(); chosen > 0)
        return chosen;   // the user's choice (Video → Quality)
    int tallest = 0;
    for (QScreen *s : QGuiApplication::screens())
        tallest = qMax(tallest, qRound(s->geometry().height() * s->devicePixelRatio()));
    const int need = qRound(tallest * qBound(0.25, m_settings.values.value("renderScale").toDouble(), 1.0));
    for (int h : {360, 480, 720, 1080, 1440})
        if (h >= need)
            return h;
    return 2160;
}

double App::previewAspect(const QString &mode)
{
    QRect r;
    if (mode == "span") {
        for (QScreen *s : QGuiApplication::screens())
            r = r.united(s->geometry());
    } else if (QScreen *p = QGuiApplication::primaryScreen()) {
        r = p->geometry();
    }
    return r.height() > 0 ? double(r.width()) / r.height() : 16.0 / 9.0;
}

void App::clearVideoHistory() { applySettings({{"videoRecent", QJsonArray()}}); }

void App::setVideo(const QString &source)
{
    QJsonArray recent;
    if (!source.isEmpty())
        recent.append(source);
    for (const QJsonValue &r : m_settings.values.value("videoRecent").toArray())
        if (r.toString() != source && recent.size() < 10)
            recent.append(r);
    QJsonObject change{{"video", source}, {"videoRecent", recent}, {"videoStart", nowSec()}, {"videoState", "playing"}, {"videoPos", 0.0}};
    if (!source.isEmpty() && m_settings.values.value("videoMix").toDouble() <= 0)
        change.insert("videoMix", 0.5);   // a mix of 0 would show nothing of the chosen video
    applySettings(change);
}

// ---- play / pause / stop: shared state, so every screen holds or plays the same frame ----
QString App::videoState() const { return m_settings.values.value("videoState").toString("playing"); }

void App::pauseVideo()
{
    if (videoState() != "playing")
        return;
    applySettings({{"videoState", "paused"}, {"videoPos", double(nowSec() - qint64(m_settings.values.value("videoStart").toDouble()))}});
}

void App::playVideo()
{
    if (videoState() == "playing")
        return;
    const double pos = videoState() == "paused" ? m_settings.values.value("videoPos").toDouble() : 0;
    applySettings({{"videoState", "playing"}, {"videoStart", double(nowSec() - qRound64(pos))}});
}

void App::togglePlayVideo() { videoState() == "playing" ? pauseVideo() : playVideo(); }

void App::stopVideo() { applySettings({{"videoState", "stopped"}, {"videoPos", 0.0}}); }

const QList<int> &App::videoQualities()
{
    static const QList<int> q = {0, 360, 480, 720, 1080, 1440, 2160};
    return q;
}

QString App::qualityLabel(int q) { return q <= 0 ? QStringLiteral("Auto") : q == 2160 ? QStringLiteral("2160p (4K)") : QStringLiteral("%1p").arg(q); }

void App::restartStory() { applySettings({{"storyStart", nowSec()}}); }

// A setting, not a message: every page (screens, the Plasma plugin, the settings preview) offsets its genomes by
// the same count, so they keep showing the same fractal.
void App::skipFractal()
{
    applySettings({{"skip", m_settings.values.value("skip").toInt() + 1}});
    if (m_settingsWindow)
        m_settingsWindow->pushState();
}

void App::onImportStatus(const QJsonObject &st)
{
    const QString stage = st.value("stage").toString();
    const bool open = m_settingsWindow != nullptr;
    if (stage == "done") {
        applySettings({{"story", "user:" + QFileInfo(st.value("text").toString()).completeBaseName()}, {"storyStart", nowSec()}});
        if (!open)
            m_tray.showMessage("Fractal Dream", "The story made from your video is playing now.", QSystemTrayIcon::Information, 5000);
    } else if (stage == "error" && !open) {
        m_tray.showMessage("Fractal Dream – video import failed", st.value("text").toString(), QSystemTrayIcon::Warning, 8000);
    }
    if (open)
        m_settingsWindow->onImportStatus(st, stage == "done");
}

void App::showSettings()
{
    if (!m_settingsWindow) {
        m_settingsWindow = new SettingsWindow(this);
        m_settingsWindow->show();
    } else {
        m_settingsWindow->showNormal();
        m_settingsWindow->raise();
        m_settingsWindow->activateWindow();
    }
}

void App::setPlasmaMode(bool on)
{
    if (!Plasma::setPluginActive(on)) {
        QMessageBox::warning(nullptr, "Fractal Dream", "Could not reach Plasma to change the wallpaper.");
        return;
    }
    m_plasmaMode = on;
    if (on) {
        Plasma::pushSettings(pageSettings());
        Plasma::setPaused(m_userPaused);
        m_plasmaTimer.start();
    } else {
        m_plasmaTimer.stop();
    }
    rebuild();
}

void App::restart(bool openSettings)
{
    QStringList args{"--wait-for", QString::number(QApplication::applicationPid())};
    if (openSettings)
        args << "--settings";
    QProcess::startDetached(QApplication::applicationFilePath(), args);
    QApplication::quit();
}

// ---------- tray menu: every setting, so the settings window is only needed for a video import ----------
void App::buildMenu()
{
    QMenu *m = m_menu;
    m->clear();
    const QJsonObject &v = m_settings.values;

    // A choice between named values (exclusive, checkable).
    auto radio = [this, &v](QMenu *menu, const QString &key, const QList<QPair<QString, QString>> &items) {
        auto *group = new QActionGroup(menu);
        const QString cur = v.value(key).toString();
        for (const auto &[id, label] : items) {
            QAction *a = menu->addAction(label, this, [this, key, id = id] { applySettings({{key, id}}); });
            a->setCheckable(true);
            a->setChecked(cur == id);
            group->addAction(a);
        }
    };
    // A numeric setting as preset values (tray menus can't hold sliders). A value set elsewhere that
    // isn't a preset shows as a checked "Custom" entry.
    auto number = [this, &v](QMenu *parent, const QString &title, const QString &key, const QList<double> &presets,
                             const std::function<QString(double)> &fmt) {
        QMenu *menu = parent->addMenu(title);
        auto *group = new QActionGroup(menu);
        const double cur = v.value(key).toDouble();
        bool matched = false;
        for (double p : presets) {
            QAction *a = menu->addAction(fmt(p), this, [this, key, p] { applySettings({{key, p}}); });
            a->setCheckable(true);
            const bool on = qAbs(cur - p) < 1e-3;
            a->setChecked(on);
            matched |= on;
            group->addAction(a);
        }
        if (!matched) {
            QAction *c = menu->addAction("Custom: " + fmt(cur));
            c->setCheckable(true);
            c->setChecked(true);
            c->setEnabled(false);
        }
        menu->setTitle(title + "  (" + fmt(cur) + ")");
        return menu;
    };
    auto toggle = [this](QMenu *menu, const QString &label, bool on, std::function<void()> fn) {
        QAction *a = menu->addAction(label, this, std::move(fn));
        a->setCheckable(true);
        a->setChecked(on);
        return a;
    };
    const auto pct = [](double x) { return QString::number(qRound(x * 100)) + " %"; };
    const auto times = [](double x) { return QString::number(x, 'g', 3) + "×"; };
    const auto secs = [](double x) { return QString::number(qRound(x)) + " s"; };

    QAction *settings = m->addAction("Settings…", this, &App::showSettings);
    QFont f = settings->font();
    f.setBold(true);
    settings->setFont(f);
    m->addAction("Next fractal", this, &App::skipFractal);
    m->addSeparator();

    // ---- story ----
    QMenu *story = m->addMenu("Story");
    const QString cur = v.value("story").toString();
    auto *storyGroup = new QActionGroup(story);
    QAction *none = story->addAction("None (free running)", this, [this] { applySettings({{"story", ""}}); });
    none->setCheckable(true);
    none->setChecked(cur.isEmpty());
    storyGroup->addAction(none);
    QString curName = "none";
    for (const StoryInfo &s : Stories::list()) {
        QAction *a = story->addAction(s.name, this, [this, id = s.id] { applySettings({{"story", id}, {"storyStart", nowSec()}}); });
        a->setCheckable(true);
        a->setChecked(cur == s.id);
        a->setToolTip(s.description);
        storyGroup->addAction(a);
        if (cur == s.id)
            curName = s.name;
    }
    // trip simulator: start a substance with the current trip's dose and length, or common and its usual length
    QMenu *trip = story->addMenu("Trip simulator");
    QString tSub;
    int tDose = 2, tMin = 0;
    const bool onTrip = Trips::parse(cur, &tSub, &tDose, &tMin);
    if (onTrip)
        curName = "Trip: " + Trips::label(cur);
    for (const TripSubstance &t : Trips::substances()) {
        const int minutes = onTrip && tSub == t.id ? tMin : t.minutes;
        QAction *a = trip->addAction(t.name, this, [this, id = Trips::id(t.id, tDose, minutes)] {
            applySettings({{"story", id}, {"storyStart", nowSec()}, {"storyPace", 1.0}});
        });
        a->setCheckable(true);
        a->setChecked(onTrip && tSub == t.id);
        a->setToolTip(t.about);
        storyGroup->addAction(a);
    }
    trip->addSeparator();
    QMenu *doseMenu = trip->addMenu("Dose  (" + Trips::doses()[tDose - 1] + ")");
    for (int d = 1; d <= 4; ++d) {
        QAction *a = doseMenu->addAction(Trips::doses()[d - 1], this, [this, d, tSub, tMin] {
            applySettings({{"story", Trips::id(tSub, d, tMin)}, {"storyStart", nowSec()}});
        });
        a->setCheckable(true);
        a->setChecked(d == tDose);
    }
    doseMenu->setEnabled(onTrip);
    trip->addAction("New trip", this, &App::restartStory)->setEnabled(onTrip);
    story->setTitle("Story  (" + curName + ")");
    story->addSeparator();
    story->addAction("Restart story", this, &App::restartStory);
    number(story, "Story length", "storyPace", {0.5, 0.75, 1, 1.5, 2, 3, 4}, times);
    story->addSeparator();
    story->addAction("Make a story from a video…", this, &App::showSettings);
    story->addAction("Open my stories folder", this, [] {
        QDir().mkpath(Paths::userStoriesDir());
        QDesktopServices::openUrl(QUrl::fromLocalFile(Paths::userStoriesDir()));
    });

    // ---- video ----
    QMenu *videoMenu = m->addMenu("Video");
    const QString curVideo = v.value("video").toString();
    auto *videoGroup = new QActionGroup(videoMenu);
    QStringList videos;
    if (!curVideo.isEmpty())
        videos << curVideo;
    for (const QJsonValue &r : v.value("videoRecent").toArray())
        if (!videos.contains(r.toString()) && !r.toString().isEmpty())
            videos << r.toString();
    videos.prepend(QString());
    for (const QString &id : videos) {
        const QString label = id.isEmpty() ? QStringLiteral("None (fractals only)")
                            : id.startsWith("file:") ? QFileInfo(id.mid(5)).fileName() : id.mid(4);
        QAction *a = videoMenu->addAction(label, this, [this, id] { setVideo(id); });
        a->setCheckable(true);
        a->setChecked(id == curVideo);
        videoGroup->addAction(a);
    }
    const QString vstate = videoState();
    videoMenu->setTitle(curVideo.isEmpty() ? QStringLiteral("Video  (none)") : QStringLiteral("Video  (%1)").arg(vstate));
    videoMenu->addSeparator();
    videoMenu->addAction(QIcon::fromTheme(vstate == "playing" ? "media-playback-pause" : "media-playback-start"),
                         vstate == "playing" ? "Pause" : "Play", this, &App::togglePlayVideo)
        ->setEnabled(!curVideo.isEmpty());
    videoMenu->addAction(QIcon::fromTheme("media-playback-stop"), "Stop", this, &App::stopVideo)
        ->setEnabled(!curVideo.isEmpty() && vstate != "stopped");
    const int quality = v.value("videoQuality").toInt();
    QMenu *qualityMenu = videoMenu->addMenu(QStringLiteral("Quality  (%1)").arg(qualityLabel(quality)));
    qualityMenu->setToolTipsVisible(true);
    qualityMenu->menuAction()->setToolTip("For links: the highest video resolution to stream. Auto = your tallest screen × render resolution.");
    auto *qualityGroup = new QActionGroup(qualityMenu);
    for (int q : videoQualities()) {
        QAction *a = qualityMenu->addAction(qualityLabel(q), this, [this, q] { applySettings({{"videoQuality", q}}); });
        a->setCheckable(true);
        a->setChecked(q == quality);
        qualityGroup->addAction(a);
    }
    number(videoMenu, "Video mix", "videoMix", {0.25, 0.5, 0.75, 1}, [pct](double x) {
        return x >= 1 ? QStringLiteral("Video only") : pct(x);
    })->setEnabled(!curVideo.isEmpty());
    videoMenu->addAction("Add a file or a link…", this, &App::showSettings);
    videoMenu->addAction(QIcon::fromTheme("edit-clear-history"), "Clear the history", this, &App::clearVideoHistory)
        ->setEnabled(videos.size() > (curVideo.isEmpty() ? 1 : 2));

    // ---- flight ----
    QMenu *flight = m->addMenu("Flight");
    number(flight, "Fly through", "fly", {0, 0.25, 0.5, 0.75, 1}, [pct](double x) { return x > 0 ? pct(x) : QStringLiteral("Off"); });
    number(flight, "Flight speed", "flyPace", {0.5, 0.75, 1, 1.5, 2, 3}, times);

    // ---- motion ----
    QMenu *motion = m->addMenu("Motion");
    number(motion, "Speed", "speed", {0.25, 0.5, 0.75, 1, 1.5, 2, 3}, times);
    number(motion, "Hold each fractal", "holdSeconds", {0, 5, 12, 20, 30, 60}, secs);
    number(motion, "Morph time", "morphSeconds", {3, 8, 15, 25, 40}, secs);
    number(motion, "Trails", "trail", {0, 0.3, 0.55, 0.75, 0.9}, [pct](double x) { return x > 0 ? pct(x) : QStringLiteral("Off"); });

    // ---- look ----
    QMenu *look = m->addMenu("Look");
    radio(look, "engine", {{"both", "Classic fractals and flames"}, {"classic", "Classic fractals only"}, {"flames", "Fractal flames only"},
                           {"journey", "Journey: fly through 3D worlds"}});
    look->addSeparator();
    radio(look, "style", {{"varied", "Varied: many fractal families"}, {"bold", "Bold: big shapes, deep blacks"}, {"lace", "Lace: dense glowing filaments"}});
    look->addSeparator();
    number(look, "Share of flames", "flameShare", {0.25, 0.5, 0.75}, pct)->setEnabled(v.value("engine").toString() == "both");
    number(look, "Brightness", "brightness", {0.6, 0.8, 1, 1.2, 1.5}, pct);
    number(look, "Vignette", "vignette", {0, 0.25, 0.5, 0.75, 1}, [pct](double x) { return x > 0 ? pct(x) : QStringLiteral("Off"); });

    // ---- monitors ----
    radio(m->addMenu("Monitors"), "mode", {{"span", "Span (one image across all)"}, {"mirror", "Mirror (same on each)"},
                                           {"independent", "Independent (different on each)"}});

    // ---- performance ----
    QMenu *perf = m->addMenu("Performance");
    number(perf, "Render resolution", "renderScale", {0.25, 0.4, 0.6, 0.8, 1}, pct);
    number(perf, "Frame rate limit", "fps", {15, 24, 30, 45, 60}, [](double x) { return QString::number(qRound(x)) + " fps"; });
    QAction *cover = toggle(perf, "Pause when a window covers the screen", m_settings.pauseWhenCovered(),
                            [this] { applySettings({{"pauseWhenCovered", !m_settings.pauseWhenCovered()}}); });
    if (!m_coverSupported && !m_plasmaMode)
        cover->setToolTip("Only on X11; Wayland compositors stop drawing hidden surfaces by themselves.");

    // ---- diagnostics ----
    QMenu *diag = m->addMenu("Diagnostics");
    toggle(diag, "Debug overlay", m_settings.debug(), [this] { applySettings({{"debug", !m_settings.debug()}}); })
        ->setToolTip("FPS, timings and story values on every screen");
    toggle(diag, "Remote debugging (restarts)", m_settings.remoteDebugging(),
           [this] { applySettings({{"remoteDebugging", !m_settings.remoteDebugging()}}); })
        ->setToolTip("Developer tools for the wallpaper on 127.0.0.1:9333");

    m->addSeparator();
    toggle(m, "Pause", m_userPaused, [this] {
        m_userPaused = !m_userPaused;
        if (m_plasmaMode)
            Plasma::setPaused(m_userPaused);
        updatePause();
    });
    toggle(m, "Start on login", AppSettings::startOnLogin(), [] { AppSettings::setStartOnLogin(!AppSettings::startOnLogin()); });
    if (Plasma::session() && Plasma::pluginInstalled())
        toggle(m, "Use the Plasma wallpaper plugin", m_plasmaMode, [this] { setPlasmaMode(!m_plasmaMode); })
            ->setToolTip("Recommended on KDE: Plasma draws Fractal Dream under its own desktop icons and widgets.");
    if (!m_unsupported.isEmpty())
        m->addAction(m_unsupported)->setEnabled(false);
    m->addSeparator();
    m->addAction("Quit", qApp, &QApplication::quit);
}
