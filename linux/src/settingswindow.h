#pragma once
#include <QJsonObject>
#include <QWebEngineView>

class App;
class HostBridge;

// Settings page (web/settings.html) with a live preview; the same page and messages as on Windows.
class SettingsWindow : public QWebEngineView
{
    Q_OBJECT
public:
    explicit SettingsWindow(App *app);

    void pushState();
    void onDiagnostics(QJsonObject d);
    void onImportStatus(const QJsonObject &st, bool storiesChanged);

private:
    void onMessage(const QJsonObject &msg);
    void post(const QJsonObject &msg);

    App *m_app;
    HostBridge *m_bridge;
};
