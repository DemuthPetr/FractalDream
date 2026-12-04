#pragma once
#include <QByteArray>
#include <QHash>
#include <QList>
#include <QMap>
#include <QObject>
#include <QPointer>
#include <QSet>
#include <QUrl>

class QFile;
class QNetworkAccessManager;
class QNetworkReply;
class QProcess;
class QTcpServer;
class QTcpSocket;

// Serves the wallpaper's video on http://127.0.0.1:<port>/<token>/... with CORS and byte ranges, so every page
// (the app's own windows, the settings preview and the Plasma plugin on file://) can play it and WebGL may
// read its frames. YouTube's servers send no CORS headers, so links are proxied: yt-dlp resolves the link to a
// stream URL, and the stream is fetched in 1 MiB blocks into a small cache shared by all screens (they play the
// same position, so one fetch serves them all). Local files are served straight from disk.
class VideoServer : public QObject
{
    Q_OBJECT
public:
    explicit VideoServer(QObject *parent = nullptr);
    ~VideoServer() override;

    // "" (none), "file:<absolute path>" or "url:<link>"; maxHeight picks the stream quality for links.
    void setSource(const QString &source, int maxHeight);
    QString source() const { return m_source; }
    QString url() const;      // what pages load ("" until playable)
    QString status() const { return m_status; }
    bool error() const { return m_error; }

signals:
    void changed();           // url() or status() changed

private:
    struct Client {
        QTcpSocket *socket;
        QByteArray request;
        bool headerDone = false;
        qint64 pos = 0, end = -1;   // bytes still to send: [pos, end]
        int gen = 0;
    };
    void onConnection();
    void onRead(Client *c);
    void respond(Client *c, const QByteArray &method, const QByteArray &path, const QByteArray &range);
    void pump(Client *c);
    void drop(Client *c);
    void setStatus(const QString &text, bool error);
    void resolve();
    void probeSize();
    void fetch(qint64 block);
    void fetchDone(qint64 block, QNetworkReply *r, int url);
    QByteArray block(qint64 b);   // cached block (touches the LRU) or empty

    QTcpServer *m_server;
    QNetworkAccessManager *m_net;
    QByteArray m_token;
    QString m_source, m_status;
    bool m_error = false;
    int m_gen = 0, m_maxHeight = 1080;
    QList<Client *> m_clients;

    // local file
    QFile *m_file = nullptr;
    // link
    QPointer<QProcess> m_ytdlp;
    QUrl m_stream;
    int m_urlGen = 0;            // bumps with every resolved stream URL; replies for an older one are stale
    QMap<QByteArray, QByteArray> m_headers;
    QString m_title, m_mime = "video/mp4";
    qint64 m_size = -1;          // bytes of the stream / file
    qint64 m_resolvedAt = 0;     // ms; stream URLs expire after some hours
    QHash<qint64, QByteArray> m_cache;
    QList<qint64> m_lru;         // most recent last
    QSet<qint64> m_inFlight;
    int m_failures = 0;
};
