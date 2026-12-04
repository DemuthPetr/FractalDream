#include "videoserver.h"

#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QHostAddress>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QProcess>
#include <QRandomGenerator>
#include <QStandardPaths>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTimer>

static const qint64 Block = 1 << 20;     // fetch unit for links
static const int CacheBlocks = 64;       // 64 MiB: a minute or more of video around what the screens play
static const int Ahead = 4;              // blocks fetched ahead of a playing screen
static const qint64 SendBuffer = 4 << 20;

static QString ytdlp()
{
    QString p = QStandardPaths::findExecutable("yt-dlp");
    if (p.isEmpty())
        p = QStandardPaths::findExecutable("yt-dlp", {QDir::homePath() + "/.local/bin"});
    return p;
}

VideoServer::VideoServer(QObject *parent)
    : QObject(parent), m_server(new QTcpServer(this)), m_net(new QNetworkAccessManager(this))
{
    m_token = QByteArray::number(QRandomGenerator::global()->generate64(), 16);
    connect(m_server, &QTcpServer::newConnection, this, &VideoServer::onConnection);
    if (!m_server->listen(QHostAddress::LocalHost, 0))
        setStatus("Can't serve videos: " + m_server->errorString(), true);
}

VideoServer::~VideoServer()
{
    if (m_ytdlp)
        m_ytdlp->kill();
    for (Client *c : std::as_const(m_clients))
        delete c;
}

QString VideoServer::url() const
{
    const bool ready = m_source.startsWith("file:") ? m_file != nullptr : m_size > 0;
    if (m_source.isEmpty() || !ready || !m_server->isListening())
        return {};
    return QStringLiteral("http://127.0.0.1:%1/%2/v%3").arg(m_server->serverPort()).arg(QString::fromLatin1(m_token)).arg(m_gen);
}

void VideoServer::setStatus(const QString &text, bool error)
{
    m_status = text;
    m_error = error;
    emit changed();
}

void VideoServer::setSource(const QString &source, int maxHeight)
{
    if (source == m_source && maxHeight == m_maxHeight)
        return;
    m_source = source;
    m_maxHeight = maxHeight;
    ++m_gen;   // pages see a new URL and reload; old connections are dropped
    for (Client *c : std::as_const(m_clients))
        c->socket->abort();
    if (m_ytdlp) {
        m_ytdlp->disconnect(this);
        m_ytdlp->kill();
        m_ytdlp->deleteLater();
        m_ytdlp = nullptr;
    }
    delete m_file;
    m_file = nullptr;
    m_stream.clear();
    m_size = -1;
    m_cache.clear();
    m_lru.clear();
    m_inFlight.clear();
    m_failures = 0;
    m_title.clear();

    if (source.isEmpty()) {
        setStatus({}, false);
    } else if (source.startsWith("file:")) {
        const QString path = source.mid(5);
        auto *f = new QFile(path);
        if (!f->open(QIODevice::ReadOnly)) {
            delete f;
            setStatus("Can't open " + QFileInfo(path).fileName(), true);
            return;
        }
        m_file = f;
        m_size = f->size();
        const QString ext = QFileInfo(path).suffix().toLower();
        m_mime = ext == "webm" || ext == "mkv" ? "video/webm" : ext == "ogv" ? "video/ogg" : "video/mp4";
        m_title = QFileInfo(path).completeBaseName();
        setStatus("Playing " + QFileInfo(path).fileName(), false);
    } else if (source.startsWith("url:")) {
        resolve();
    } else {
        setStatus("Unknown video source", true);
    }
}

// ---------- links: yt-dlp -> stream URL ----------
void VideoServer::resolve()
{
    const QString tool = ytdlp();
    if (tool.isEmpty()) {
        setStatus("Playing links needs yt-dlp (install it from your distribution).", true);
        return;
    }
    if (m_ytdlp)
        return;   // already resolving
    const QString link = m_source.mid(4);
    const QString h = QString::number(m_maxHeight);
    // video only (the wallpaper is silent), over plain https (byte ranges), VP9 first (decodes everywhere)
    const QString format = QStringLiteral("bv*[height<=%1][protocol=https][vcodec^=vp]/bv*[height<=%1][protocol=https]/"
                                          "b[height<=%1][protocol=https]/b[protocol=https]").arg(h);
    auto *p = new QProcess(this);
    m_ytdlp = p;
    if (m_size <= 0)
        setStatus("Opening the link…", false);
    const int gen = m_gen;
    connect(p, &QProcess::finished, this, [this, p, gen](int code) {
        p->deleteLater();
        if (gen != m_gen)
            return;
        m_ytdlp = nullptr;   // fetch() waits while it is set; the QPointer only clears after deleteLater
        const QJsonObject j = QJsonDocument::fromJson(p->readAllStandardOutput()).object();
        const QString url = j.value("url").toString();
        if (code != 0 || url.isEmpty()) {
            QString err = QString::fromUtf8(p->readAllStandardError()).trimmed().split('\n').last();
            setStatus("Can't play the link: " + (err.isEmpty() ? QStringLiteral("yt-dlp failed") : err), true);
            return;
        }
        m_stream = QUrl(url);
        ++m_urlGen;
        m_headers.clear();
        const QJsonObject hdr = j.value("http_headers").toObject();
        for (auto it = hdr.begin(); it != hdr.end(); ++it)
            m_headers.insert(it.key().toUtf8(), it.value().toString().toUtf8());
        m_mime = j.value("ext").toString() == "webm" ? "video/webm" : "video/mp4";
        m_title = j.value("title").toString();
        m_resolvedAt = QDateTime::currentMSecsSinceEpoch();
        const qint64 size = j.value("filesize").toVariant().toLongLong();
        if (size > 0 && m_size <= 0) {
            m_size = size;
            setStatus(QStringLiteral("Streaming %1 (%2p)").arg(m_title).arg(j.value("height").toInt()), false);
        } else if (m_size <= 0) {
            probeSize();
        }
        // a re-resolve (expired URL): carry on where the screens are
        for (Client *c : std::as_const(m_clients))
            pump(c);
    });
    p->start(tool, {"-J", "--no-playlist", "--no-warnings", "-f", format, link});
}

void VideoServer::probeSize()
{
    QNetworkRequest req(m_stream);
    for (auto it = m_headers.begin(); it != m_headers.end(); ++it)
        req.setRawHeader(it.key(), it.value());
    req.setRawHeader("Range", "bytes=0-0");
    QNetworkReply *r = m_net->get(req);
    const int gen = m_gen;
    connect(r, &QNetworkReply::finished, this, [this, r, gen] {
        r->deleteLater();
        if (gen != m_gen)
            return;
        const QByteArray range = r->rawHeader("Content-Range");   // bytes 0-0/<total>
        const qint64 total = range.mid(range.lastIndexOf('/') + 1).toLongLong();
        if (r->error() != QNetworkReply::NoError || total <= 0) {
            setStatus("Can't play the link: " + r->errorString(), true);
            return;
        }
        m_size = total;
        setStatus("Streaming " + m_title, false);
    });
}

QByteArray VideoServer::block(qint64 b)
{
    auto it = m_cache.constFind(b);
    if (it == m_cache.constEnd())
        return {};
    m_lru.removeOne(b);
    m_lru.append(b);
    return *it;
}

void VideoServer::fetch(qint64 b)
{
    if (b < 0 || b * Block >= m_size || m_cache.contains(b) || m_inFlight.contains(b) || m_stream.isEmpty() || m_ytdlp)
        return;
    m_inFlight.insert(b);
    QNetworkRequest req(m_stream);
    for (auto it = m_headers.begin(); it != m_headers.end(); ++it)
        req.setRawHeader(it.key(), it.value());
    req.setRawHeader("Range", QStringLiteral("bytes=%1-%2").arg(b * Block).arg(qMin(m_size, (b + 1) * Block) - 1).toLatin1());
    QNetworkReply *r = m_net->get(req);
    const int gen = m_gen, url = m_urlGen;
    connect(r, &QNetworkReply::finished, this, [this, r, b, gen, url] {
        r->deleteLater();
        if (gen == m_gen)
            fetchDone(b, r, url);
    });
}

void VideoServer::fetchDone(qint64 b, QNetworkReply *r, int url)
{
    m_inFlight.remove(b);
    const int http = r->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    if (r->error() != QNetworkReply::NoError || http != 206) {
        // YouTube now and then refuses a fresh URL (403). The other blocks in flight with the same URL
        // fail too: count that once, and fetch again when the new URL arrives.
        if (url != m_urlGen || m_ytdlp)
            return;
        // 403 / 410: the stream URL expired (they last some hours) -> ask yt-dlp again
        if (++m_failures > 5) {
            setStatus("The stream stopped: " + r->errorString(), true);
            return;
        }
        if (http == 403 || http == 410)
            resolve();
        else
            QTimer::singleShot(1000 * m_failures, this, [this, b, gen = m_gen] {
                if (gen != m_gen)
                    return;
                for (Client *c : std::as_const(m_clients))
                    pump(c);
            });
        return;
    }
    m_failures = 0;
    m_cache.insert(b, r->readAll());
    m_lru.append(b);
    while (m_lru.size() > CacheBlocks)
        m_cache.remove(m_lru.takeFirst());
    for (Client *c : std::as_const(m_clients))
        pump(c);
}

// ---------- HTTP ----------
void VideoServer::onConnection()
{
    while (QTcpSocket *s = m_server->nextPendingConnection()) {
        auto *c = new Client{s};
        m_clients.append(c);
        connect(s, &QTcpSocket::readyRead, this, [this, c] { onRead(c); });
        connect(s, &QTcpSocket::bytesWritten, this, [this, c] { pump(c); });
        connect(s, &QTcpSocket::disconnected, this, [this, c] { drop(c); });
    }
}

void VideoServer::drop(Client *c)
{
    if (!m_clients.removeOne(c))
        return;
    c->socket->deleteLater();
    delete c;
}

void VideoServer::onRead(Client *c)
{
    if (c->headerDone) {
        c->socket->readAll();
        return;
    }
    c->request += c->socket->readAll();
    const int end = c->request.indexOf("\r\n\r\n");
    if (end < 0) {
        if (c->request.size() > 16384)
            c->socket->abort();
        return;
    }
    c->headerDone = true;
    const QList<QByteArray> lines = c->request.left(end).split('\n');
    const QList<QByteArray> first = lines.value(0).trimmed().split(' ');
    QByteArray range;
    for (const QByteArray &l : lines.mid(1)) {
        const int colon = l.indexOf(':');
        if (colon > 0 && l.left(colon).trimmed().toLower() == "range")
            range = l.mid(colon + 1).trimmed();
    }
    respond(c, first.value(0), first.value(1), range);
}

void VideoServer::respond(Client *c, const QByteArray &method, const QByteArray &path, const QByteArray &range)
{
    QByteArray head;
    auto finish = [c, &head](const QByteArray &status) {
        c->socket->write("HTTP/1.1 " + status + "\r\nAccess-Control-Allow-Origin: *\r\n"
                         "Access-Control-Allow-Headers: Range\r\nConnection: close\r\n" + head + "\r\n");
    };
    if (method == "OPTIONS") {
        finish("204 No Content");
        c->socket->disconnectFromHost();
        return;
    }
    const QByteArray want = "/" + m_token + "/v" + QByteArray::number(m_gen);
    const bool ok = (method == "GET" || method == "HEAD") && path == want && m_size > 0;
    if (!ok) {
        head = "Content-Length: 0\r\n";
        finish(path == want ? "503 Service Unavailable" : "404 Not Found");
        c->socket->disconnectFromHost();
        return;
    }
    qint64 a = 0, b = m_size - 1;
    bool partial = false;
    if (range.startsWith("bytes=")) {
        const QList<QByteArray> ab = range.mid(6).split(',').value(0).split('-');
        if (!ab.value(0).isEmpty()) {
            a = ab.value(0).toLongLong();
            if (!ab.value(1).isEmpty())
                b = qMin(b, ab.value(1).toLongLong());
        } else if (!ab.value(1).isEmpty()) {
            a = qMax<qint64>(0, m_size - ab.value(1).toLongLong());   // suffix range: the last n bytes
        }
        partial = true;
    }
    if (a > b || a >= m_size) {
        head = "Content-Range: bytes */" + QByteArray::number(m_size) + "\r\nContent-Length: 0\r\n";
        finish("416 Range Not Satisfiable");
        c->socket->disconnectFromHost();
        return;
    }
    head = "Content-Type: " + m_mime.toLatin1() + "\r\nAccept-Ranges: bytes\r\nContent-Length: "
         + QByteArray::number(b - a + 1) + "\r\n";
    if (partial)
        head += "Content-Range: bytes " + QByteArray::number(a) + "-" + QByteArray::number(b) + "/"
              + QByteArray::number(m_size) + "\r\n";
    finish(partial ? "206 Partial Content" : "200 OK");
    if (method == "HEAD") {
        c->socket->disconnectFromHost();
        return;
    }
    c->pos = a;
    c->end = b;
    c->gen = m_gen;
    pump(c);
}

void VideoServer::pump(Client *c)
{
    if (c->end < 0 || c->gen != m_gen || c->socket->state() != QAbstractSocket::ConnectedState)
        return;
    while (c->pos <= c->end && c->socket->bytesToWrite() < SendBuffer) {
        QByteArray chunk;
        if (m_file) {
            m_file->seek(c->pos);
            chunk = m_file->read(qMin<qint64>(256 * 1024, c->end - c->pos + 1));
        } else {
            const qint64 bi = c->pos / Block;
            for (int k = 0; k <= Ahead; ++k)
                fetch(bi + k);
            const QByteArray data = block(bi);
            if (data.isEmpty())
                return;   // waiting for the fetch; fetchDone pumps again
            const qint64 off = c->pos - bi * Block;
            chunk = data.mid(off, qMin<qint64>(data.size() - off, c->end - c->pos + 1));
        }
        if (chunk.isEmpty()) {
            c->socket->abort();   // the file shrank or the stream is shorter than announced
            return;
        }
        c->socket->write(chunk);
        c->pos += chunk.size();
    }
    if (c->pos > c->end) {
        c->end = -1;
        c->socket->disconnectFromHost();
    }
}
