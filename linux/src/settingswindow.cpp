#include "settingswindow.h"
#include "app.h"
#include "settings.h"
#include "videoimport.h"
#include "webhost.h"

#include <QClipboard>
#include <QDesktopServices>
#include <QDir>
#include <QFileDialog>
#include <QGuiApplication>
#include <QIcon>
#include <QPointer>
#include <QUrl>
#include <QWebEnginePage>

SettingsWindow::SettingsWindow(App *app) : m_app(app), m_bridge(new HostBridge(this))
{
    setAttribute(Qt::WA_DeleteOnClose);
    setWindowTitle("Fractal Dream – Settings");
    setWindowIcon(QIcon::fromTheme("fractaldream", QIcon(app->iconPath())));
    resize(1100, 720);
    setMinimumSize(760, 560);
    setPage(new QWebEnginePage(WebHost::profile(), this));
    page()->setBackgroundColor(QColor(24, 24, 28));
    WebHost::attach(page(), m_bridge);
    connect(m_bridge, &HostBridge::received, this, &SettingsWindow::onMessage);
    load(WebHost::url("settings.html"));
}

void SettingsWindow::onMessage(const QJsonObject &msg)
{
    const QString type = msg.value("type").toString();
    QPointer<SettingsWindow> self(this);
    if (type == "getState") {
        // reply below
    } else if (type == "set") {
        m_app->applySettings(msg.value("settings").toObject());
    } else if (type == "restartStory") {
        m_app->restartStory();
    } else if (type == "skip") {
        m_app->skipFractal();
    } else if (type == "startWithWindows") {   // the page's "start automatically" switch
        AppSettings::setStartOnLogin(msg.value("value").toBool());
    } else if (type == "videoCheck") {
        VideoImport::checkTools(this, [self](QJsonObject r) {
            if (self) self->post({{"type", "videoTools"}, {"tools", r}});
        });
        return;
    } else if (type == "videoInfo") {
        VideoImport::info(msg.value("src").toString(), this, [self](QJsonObject r) {
            if (self) self->post({{"type", "videoInfo"}, {"info", r}});
        });
        return;
    } else if (type == "videoBrowse") {
        const QString f = QFileDialog::getOpenFileName(this, "Choose a video", QDir::homePath(),
            "Videos (*.mp4 *.mkv *.webm *.mov *.avi *.m4v *.wmv *.mpg *.mpeg *.gif);;All files (*)");
        if (!f.isEmpty())
            post({{"type", "videoBrowse"}, {"path", f}});
        return;
    } else if (type == "videoStart") {
        m_app->import()->start(msg.value("src").toString(), msg.value("name").toString());
        return;
    } else if (type == "videoCancel") {
        m_app->import()->cancel();
        return;
    } else if (type == "copyReport") {
        QGuiApplication::clipboard()->setText(msg.value("text").toString());
        return;
    } else if (type == "openStoriesFolder") {
        QDir().mkpath(Paths::userStoriesDir());
        QDesktopServices::openUrl(QUrl::fromLocalFile(Paths::userStoriesDir()));
        return;
    } else {
        return;
    }
    pushState();
    if (type == "getState" && !m_app->import()->last().isEmpty())
        post({{"type", "videoStatus"}, {"status", m_app->import()->last()}, {"running", m_app->import()->running()}});
}

void SettingsWindow::pushState()
{
    QJsonObject state = m_app->state();
    state["type"] = "state";
    post(state);
}

void SettingsWindow::onDiagnostics(QJsonObject d)
{
    d["type"] = "diag";
    post(d);
}

void SettingsWindow::onImportStatus(const QJsonObject &st, bool storiesChanged)
{
    if (storiesChanged)
        pushState();
    post({{"type", "videoStatus"}, {"status", st}, {"running", m_app->import()->running()}});
}

void SettingsWindow::post(const QJsonObject &msg) { m_bridge->post(msg); }
