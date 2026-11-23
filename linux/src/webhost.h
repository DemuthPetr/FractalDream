#pragma once
#include <QJsonObject>
#include <QObject>
#include <QWebEngineUrlSchemeHandler>

class QWebEnginePage;
class QWebEngineProfile;

// Page <-> host bridge over Qt WebChannel (web/bridge.js): the same JSON messages as WebView2 on Windows.
class HostBridge : public QObject
{
    Q_OBJECT
public:
    using QObject::QObject;
    void post(const QJsonObject &msg);

public Q_SLOTS:
    void fromPage(const QString &json);

Q_SIGNALS:
    void toPage(const QString &json);
    void received(const QJsonObject &msg);
};

// Everything is served from one origin, fractaldream://app/: files from web/ and
// /userstories/<name>.json from the user stories dir (the same layout the Windows host serves).
class WebHost : public QWebEngineUrlSchemeHandler
{
    Q_OBJECT
public:
    static constexpr const char *Scheme = "fractaldream";
    static void registerScheme();   // before QApplication
    static QWebEngineProfile *profile();
    static QUrl url(const QString &page, const QString &query = {});
    // Installs the bridge (qwebchannel.js injected before the page's scripts) on a page.
    static void attach(QWebEnginePage *page, HostBridge *bridge);

    void requestStarted(QWebEngineUrlRequestJob *job) override;

private:
    using QWebEngineUrlSchemeHandler::QWebEngineUrlSchemeHandler;
};
