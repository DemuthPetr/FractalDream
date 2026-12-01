#pragma once
#include "settings.h"

#include <QJsonObject>
#include <QList>
#include <QObject>
#include <QPointer>
#include <QSystemTrayIcon>
#include <QTimer>

class QMenu;
class SettingsWindow;
class VideoImport;
class VideoServer;
class WallpaperWindow;

// Tray app: owns the per-monitor wallpaper windows, settings and pause logic (like host/App.cs on Windows).
class App : public QObject
{
    Q_OBJECT
public:
    explicit App(bool showSettings);
    ~App() override;

    QJsonObject state() const;
    void applySettings(const QJsonObject &incoming);
    void restartStory();
    void skipFractal();
    void showSettings();
    VideoImport *import() const { return m_import; }
    VideoServer *video() const { return m_video; }
    bool plasmaMode() const { return m_plasmaMode; }
    void setVideo(const QString &source);   // "" | "file:<path>" | "url:<link>", remembered in videoRecent
    void clearVideoHistory();               // forgets videoRecent; the playing video stays
    QString videoState() const;             // playing | paused | stopped
    void pauseVideo();                      // holds the frame (it stays in the mix)
    void playVideo();                       // on from where it was paused, or from the start after Stop
    void togglePlayVideo();
    void stopVideo();                       // rewinds; fractals only until Play
    static const QList<int> &videoQualities();   // 0 = auto, then max heights
    static QString qualityLabel(int q);
    QString iconPath() const;
    QJsonObject diagnostics() const;
    static double previewAspect(const QString &mode);   // shape of what the wallpaper shows: all screens (span) or one screen

private:
    void rebuild();
    void updatePause();
    void updateDiagnostics();
    void buildMenu();
    void onImportStatus(const QJsonObject &st);
    void setPlasmaMode(bool on);
    void restart(bool openSettings);
    QJsonObject pageSettings() const;   // settings + videoSrc, as the pages get them
    void sendToPages();
    int videoHeight() const;

    AppSettings m_settings;
    QSystemTrayIcon m_tray;
    QMenu *m_menu;
    QList<WallpaperWindow *> m_windows;
    QPointer<SettingsWindow> m_settingsWindow;
    VideoImport *m_import;
    VideoServer *m_video;
    QTimer m_coverTimer, m_rebuildTimer, m_diagTimer, m_plasmaTimer;
    QJsonObject m_lastHostStats;
    bool m_userPaused = false, m_locked = false, m_coverSupported = false;
    bool m_plasmaMode = false;   // KDE: the Plasma wallpaper plugin draws, this app only drives it
    QString m_plasmaStamp;
    QString m_unsupported;       // why no wallpaper windows could be created
};
