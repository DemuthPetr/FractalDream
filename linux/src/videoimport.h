#pragma once
#include <QJsonObject>
#include <QObject>
#include <QTimer>
#include <functional>

class QProcess;

// Runs analyzer/analyze_video.py (stdlib Python + ffmpeg, yt-dlp for links) to turn a video into a user
// story. One import at a time; it keeps running when the settings window is closed.
class VideoImport : public QObject
{
    Q_OBJECT
public:
    explicit VideoImport(QObject *parent = nullptr);
    ~VideoImport() override;

    // {python, ffmpeg, ffprobe, yt-dlp} -> path or null.
    static void checkTools(QObject *ctx, std::function<void(QJsonObject)> done);
    // Metadata only (title, duration, size, source); downloads nothing.
    static void info(const QString &url, QObject *ctx, std::function<void(QJsonObject)> done);

    void start(const QString &src, const QString &name);
    void cancel();
    void kill();
    bool running() const { return m_proc != nullptr; }
    QJsonObject last() const { return m_last; }

Q_SIGNALS:
    // stage (start/download/analyze/done/error/cancelled), fraction, text
    void status(const QJsonObject &st);

private:
    void poll();
    QJsonObject readProgress() const;
    void cleanup();
    void publish(const QString &stage, double fraction, const QString &text);
    void publish(const QJsonObject &st);

    QProcess *m_proc = nullptr;
    QString m_progress;
    QTimer m_poll;
    QJsonObject m_last;
};
