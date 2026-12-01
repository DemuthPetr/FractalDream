#pragma once
#include <QHash>
#include <QJsonObject>
#include <QWidget>
#include <functional>

class App;
class HostBridge;
class QButtonGroup;
class QCheckBox;
class QComboBox;
class QFrame;
class QLabel;
class QLineEdit;
class QProgressBar;
class QPushButton;
class QSlider;
class QTableWidget;
class QWebEngineView;
class AspectBox;

// Native settings dialog (Qt Widgets) with a live preview of the wallpaper on the right. The same options
// as the Windows app; changes apply immediately to every monitor.
class SettingsWindow : public QWidget
{
    Q_OBJECT
public:
    explicit SettingsWindow(App *app);

    void pushState();   // settings or story list changed elsewhere: refresh the controls
    void onDiagnostics(QJsonObject d);
    void onImportStatus(const QJsonObject &st, bool storiesChanged);

private:
    struct Slider {
        QSlider *slider;
        QLabel *value;
        double from, step;
        std::function<QString(double)> fmt;
    };
    QWidget *slider(const QString &key, double from, double to, double step, std::function<QString(double)> fmt);
    QWidget *radios(const QString &key, const QList<QPair<QString, QString>> &items);
    void change(const QJsonObject &partial);
    void render();
    void sendPreview();
    void makeStory();
    void startTrip();
    void startImport();
    void videoShow(const QString &text, double bar, bool error, bool running);
    QString diagReport() const;

    App *m_app;
    QJsonObject m_settings;
    bool m_updating = false;
    QHash<QString, Slider> m_sliders;
    QHash<QString, QButtonGroup *> m_radios;

    QComboBox *m_story, *m_videoPick, *m_tripSubstance, *m_tripDose, *m_tripLength;
    QLabel *m_tripAbout;
    QLineEdit *m_videoLink;
    QLabel *m_videoStatus;
    QLabel *m_storyDesc;
    QLineEdit *m_videoSrc, *m_videoName;
    QPushButton *m_videoMake, *m_videoCancel;
    QFrame *m_confirm;
    QLabel *m_confirmText, *m_videoText, *m_videoTools;
    QProgressBar *m_videoBar;
    QWidget *m_flameShareRow;
    QWidget *m_levelRow;
    QPushButton *m_videoPlay, *m_videoStop;
    QComboBox *m_videoQuality;
    QCheckBox *m_pauseCovered, *m_debug, *m_remote, *m_login;
    QLabel *m_diagHost, *m_cdpNote;
    QTableWidget *m_diagTable;
    QJsonObject m_lastDiag;

    QWebEngineView *m_preview;
    AspectBox *m_previewBox;
    HostBridge *m_previewBridge;
    bool m_previewReady = false;
};
