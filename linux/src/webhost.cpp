#include "webhost.h"
#include "settings.h"

#include <QBuffer>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QMimeDatabase>
#include <QStandardPaths>
#include <QWebChannel>
#include <QWebEnginePage>
#include <QWebEngineProfile>
#include <QWebEngineScript>
#include <QWebEngineScriptCollection>
#include <QWebEngineSettings>
#include <QWebEngineUrlRequestJob>
#include <QWebEngineUrlScheme>

void HostBridge::post(const QJsonObject &msg)
{
    Q_EMIT toPage(QString::fromUtf8(QJsonDocument(msg).toJson(QJsonDocument::Compact)));
}

void HostBridge::fromPage(const QString &json)
{
    const auto doc = QJsonDocument::fromJson(json.toUtf8());
    if (doc.isObject())
        Q_EMIT received(doc.object());
}

void WebHost::registerScheme()
{
    QWebEngineUrlScheme s(Scheme);
    s.setSyntax(QWebEngineUrlScheme::Syntax::Host);
    // Secure and CORS-enabled so fetch() of stories works like on https://app.fractaldream/ under Windows.
    s.setFlags(QWebEngineUrlScheme::SecureScheme | QWebEngineUrlScheme::LocalAccessAllowed
               | QWebEngineUrlScheme::CorsEnabled | QWebEngineUrlScheme::FetchApiAllowed);
    QWebEngineUrlScheme::registerScheme(s);
}

QWebEngineProfile *WebHost::profile()
{
    static QWebEngineProfile *p = nullptr;
    if (p)
        return p;
    const QString store = QStandardPaths::writableLocation(QStandardPaths::GenericCacheLocation) + "/fractaldream/webengine";
    p = new QWebEngineProfile("fractaldream");
    p->setPersistentStoragePath(store);
    p->setCachePath(store + "/cache");
    p->setHttpCacheType(QWebEngineProfile::NoCache);
    p->installUrlSchemeHandler(Scheme, new WebHost(p));
    auto *s = p->settings();
    s->setAttribute(QWebEngineSettings::WebGLEnabled, true);
    s->setAttribute(QWebEngineSettings::Accelerated2dCanvasEnabled, true);
    s->setAttribute(QWebEngineSettings::ShowScrollBars, false);
    s->setAttribute(QWebEngineSettings::FocusOnNavigationEnabled, false);
    return p;
}

QUrl WebHost::url(const QString &page, const QString &query)
{
    QUrl u(QStringLiteral("%1://app/%2").arg(Scheme, page));
    if (!query.isEmpty())
        u.setQuery(query);
    return u;
}

void WebHost::attach(QWebEnginePage *page, HostBridge *bridge)
{
    // qwebchannel.js ships inside Qt WebChannel as a resource; it must run before web/bridge.js.
    QFile js(":/qtwebchannel/qwebchannel.js");
    if (js.open(QIODevice::ReadOnly)) {
        QWebEngineScript script;
        script.setName("qwebchannel");
        script.setSourceCode(QString::fromUtf8(js.readAll()));
        script.setInjectionPoint(QWebEngineScript::DocumentCreation);
        script.setWorldId(QWebEngineScript::MainWorld);
        script.setRunsOnSubFrames(false);
        page->scripts().insert(script);
    }
    auto *channel = new QWebChannel(page);
    channel->registerObject("host", bridge);
    page->setWebChannel(channel);
}

// Maps a URL path to a file under web/ or the user stories dir; never outside them.
static QString resolve(const QString &urlPath)
{
    QString rel = QUrl::fromPercentEncoding(urlPath.toUtf8());
    while (rel.startsWith('/'))
        rel.remove(0, 1);
    QString root = Paths::webDir();
    const QString user = QStringLiteral("userstories/");
    if (rel.startsWith(user)) {
        rel = rel.mid(user.size());
        if (rel.contains('/') || !rel.endsWith(".json"))
            return {};
        root = Paths::userStoriesDir();
    }
    const QString rootFull = QDir(root).canonicalPath() + '/';
    const QString full = QFileInfo(root + '/' + rel).canonicalFilePath();
    return !full.isEmpty() && full.startsWith(rootFull) && QFileInfo(full).isFile() ? full : QString();
}

void WebHost::requestStarted(QWebEngineUrlRequestJob *job)
{
    const QString path = resolve(job->requestUrl().path());
    QFile f(path);
    if (path.isEmpty() || !f.open(QIODevice::ReadOnly)) {
        job->fail(QWebEngineUrlRequestJob::UrlNotFound);
        return;
    }
    static const QMimeDatabase mimes;
    QByteArray type = mimes.mimeTypeForFile(path, QMimeDatabase::MatchExtension).name().toUtf8();
    if (path.endsWith(".js"))
        type = "text/javascript";
    auto *buf = new QBuffer(job);
    buf->setData(f.readAll());
    job->reply(type, buf);
}
