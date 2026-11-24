#include "app.h"
#include "desktop.h"
#include "plasma.h"
#include "settingswindow.h"
#include "videoimport.h"
#include "wallpaperwindow.h"

#include <QAction>
#include <QActionGroup>
#include <QApplication>
#include <QDateTime>
#include <QFileInfo>
#include <QJsonArray>
#include <QMenu>
#include <QMessageBox>
#include <QProcess>
#include <QScreen>
#include <QWebEngineProfile>
#include <algorithm>

static qint64 nowSec() { return QDateTime::currentSecsSinceEpoch(); }

App::App(bool showSettings) : m_settings(AppSettings::load()), m_menu(new QMenu), m_import(new VideoImport(this))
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

    // On KDE Plasma with the plugin installed, the plugin is the wallpaper (under Plasma's icons and widgets).
    // FRACTALDREAM_PLASMA=0 forces own windows (testing the layer-shell path on KDE).
    m_plasmaMode = qEnvironmentVariable("FRACTALDREAM_PLASMA") != "0" && Plasma::session() && Plasma::pluginInstalled()
        && Plasma::pluginActive();
    if (m_plasmaMode) {
        Plasma::pushSettings(m_settings.values);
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
        if (!w->start(m_settings.values)) {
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
        {"settings", m_settings.values},
        {"stories", stories},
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
    if (m_plasmaMode)
        Plasma::pushSettings(m_settings.values);
    for (WallpaperWindow *w : m_windows)
        w->sendSettings(m_settings.values);
    updatePause();
}

void App::restartStory() { applySettings({{"storyStart", nowSec()}}); }

void App::skipFractal()
{
    if (m_plasmaMode)
        Plasma::skip();
    for (WallpaperWindow *w : m_windows)
        w->skip();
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
        Plasma::pushSettings(m_settings.values);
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

// ---------- tray menu ----------
void App::buildMenu()
{
    QMenu *m = m_menu;
    m->clear();
    QAction *settings = m->addAction("Settings…", this, &App::showSettings);
    QFont f = settings->font();
    f.setBold(true);
    settings->setFont(f);
    m->addAction("Next fractal", this, &App::skipFractal);

    auto radio = [this](QMenu *menu, const QString &key, const QList<QPair<QString, QString>> &items) {
        auto *group = new QActionGroup(menu);
        const QString cur = m_settings.values.value(key).toString();
        for (const auto &[id, label] : items) {
            QAction *a = menu->addAction(label, this, [this, key, id = id] { applySettings({{key, id}}); });
            a->setCheckable(true);
            a->setChecked(cur == id);
            group->addAction(a);
        }
    };

    QMenu *story = m->addMenu("Story");
    const QString cur = m_settings.values.value("story").toString();
    QAction *none = story->addAction("None (free running)", this, [this] { applySettings({{"story", ""}}); });
    none->setCheckable(true);
    none->setChecked(cur.isEmpty());
    for (const StoryInfo &s : Stories::list()) {
        QAction *a = story->addAction(s.name, this, [this, id = s.id] { applySettings({{"story", id}, {"storyStart", nowSec()}}); });
        a->setCheckable(true);
        a->setChecked(cur == s.id);
        a->setToolTip(s.description);
    }
    story->addSeparator();
    story->addAction("Restart story", this, &App::restartStory);

    radio(m->addMenu("Engine"), "engine", {{"both", "Both (classic and flames)"}, {"classic", "Classic fractals"}, {"flames", "Fractal flames"}});
    radio(m->addMenu("Look"), "style", {{"bold", "Bold (big graphic shapes)"}, {"lace", "Lace (dense glowing filaments)"}});
    QMenu *flight = m->addMenu("Fly through");
    auto *flightGroup = new QActionGroup(flight);
    const double curFly = m_settings.values.value("fly").toDouble();
    for (const auto &[v, label] : QList<QPair<double, QString>>{{0.0, "Off"}, {0.5, "Half"}, {1.0, "Full"}}) {
        QAction *a = flight->addAction(label, this, [this, v = v] { applySettings({{"fly", v}}); });
        a->setCheckable(true);
        a->setChecked(qAbs(curFly - v) < 0.01);
        flightGroup->addAction(a);
    }
    radio(m->addMenu("Monitors"), "mode", {{"span", "Span (one image across all)"}, {"mirror", "Mirror (same on each)"},
                                           {"independent", "Independent (different on each)"}});

    m->addSeparator();
    QAction *pause = m->addAction("Pause", this, [this] {
        m_userPaused = !m_userPaused;
        if (m_plasmaMode)
            Plasma::setPaused(m_userPaused);
        updatePause();
    });
    pause->setCheckable(true);
    pause->setChecked(m_userPaused);
    QAction *cover = m->addAction("Pause when a window covers the screen", this,
                                  [this] { applySettings({{"pauseWhenCovered", !m_settings.pauseWhenCovered()}}); });
    cover->setCheckable(true);
    cover->setChecked(m_settings.pauseWhenCovered());
    if (!m_coverSupported && !m_plasmaMode)
        cover->setToolTip("Only on X11; Wayland compositors stop drawing hidden surfaces by themselves.");
    QAction *login = m->addAction("Start on login", this, [] { AppSettings::setStartOnLogin(!AppSettings::startOnLogin()); });
    login->setCheckable(true);
    login->setChecked(AppSettings::startOnLogin());
    QAction *dbg = m->addAction("Debug overlay", this, [this] { applySettings({{"debug", !m_settings.debug()}}); });
    dbg->setCheckable(true);
    dbg->setChecked(m_settings.debug());
    if (Plasma::session() && Plasma::pluginInstalled()) {
        QAction *pl = m->addAction("Use the Plasma wallpaper plugin", this, [this] { setPlasmaMode(!m_plasmaMode); });
        pl->setCheckable(true);
        pl->setChecked(m_plasmaMode);
        pl->setToolTip("Recommended on KDE: Plasma draws Fractal Dream under its own desktop icons and widgets.");
    }
    if (!m_unsupported.isEmpty())
        m->addAction(m_unsupported)->setEnabled(false);
    m->addSeparator();
    m->addAction("Quit", qApp, &QApplication::quit);
}
