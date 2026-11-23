#pragma once
#include <QJsonObject>
#include <QPointer>
#include <QRect>
#include <QScreen>
#include <QWebEngineView>

class HostBridge;

// One borderless web view per monitor, placed behind the desktop (see Desktop::placeBehindDesktop).
class WallpaperWindow : public QWebEngineView
{
    Q_OBJECT
public:
    WallpaperWindow(QScreen *screen, const QRect &field, int index);

    bool start(const QJsonObject &settings);   // false: this desktop can't host a wallpaper window
    void sendSettings(const QJsonObject &settings);
    void setPaused(bool p);
    void skip();
    void sendHostStats(const QJsonObject &stats);

    int index() const { return m_index; }
    QRect screenRect() const { return m_rect; }
    QScreen *screenPtr() const { return m_screen; }
    bool paused() const { return m_paused; }
    QJsonObject lastStats() const { return m_stats; }

private:
    void post(const QJsonObject &msg);

    QPointer<QScreen> m_screen;
    QRect m_rect;
    int m_index;
    QString m_query;
    HostBridge *m_bridge;
    bool m_ready = false, m_paused = false;
    QJsonObject m_pendingSettings, m_stats;
};
