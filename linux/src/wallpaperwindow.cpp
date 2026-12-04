#include "wallpaperwindow.h"
#include "desktop.h"
#include "webhost.h"

#include <QScreen>
#include <QWebEnginePage>
#include <QWindow>

WallpaperWindow::WallpaperWindow(QScreen *screen, const QRect &field, int index)
    : m_screen(screen), m_rect(screen->geometry()), m_index(index), m_bridge(new HostBridge(this))
{
    // Transparent for input: clicks reach the compositor's desktop (root menu in Window Maker / wlmaker).
    setWindowFlags(Qt::FramelessWindowHint | Qt::WindowDoesNotAcceptFocus | Qt::WindowStaysOnBottomHint
                   | Qt::WindowTransparentForInput);
    setAttribute(Qt::WA_ShowWithoutActivating);
    setWindowTitle(QStringLiteral("Fractal Dream %1").arg(index));
    setContextMenuPolicy(Qt::NoContextMenu);
    setFocusPolicy(Qt::NoFocus);
    setPage(new QWebEnginePage(WebHost::profile(), this));
    page()->setBackgroundColor(Qt::black);
    WebHost::attach(page(), m_bridge);

    // This screen's normalised rect inside the bounding box of all screens (Span mode).
    auto n = [](double v) { return QString::number(v, 'g', 10); };
    m_query = QStringLiteral("vr=%1,%2,%3,%4&aspect=%5&screen=%6")
                  .arg(n((m_rect.x() - field.x()) / double(field.width())), n((m_rect.y() - field.y()) / double(field.height())),
                       n(m_rect.width() / double(field.width())), n(m_rect.height() / double(field.height())),
                       n(field.width() / double(field.height())))
                  .arg(index);

    connect(m_bridge, &HostBridge::received, this, [this](const QJsonObject &msg) {
        const QString type = msg.value("type").toString();
        if (type == "stats") {
            m_stats = msg;
        } else if (type == "ready") {
            m_ready = true;
            if (!m_pendingSettings.isEmpty())
                sendSettings(m_pendingSettings);
            if (m_paused)
                post({{"type", "pause"}, {"value", true}});
        }
    });
}

bool WallpaperWindow::start(const QJsonObject &settings)
{
    m_pendingSettings = settings;
    setAttribute(Qt::WA_NativeWindow);
    winId();   // native window, before show(): layer-shell and X11 window types must be set first
    if (!Desktop::placeBehindDesktop(this, m_screen))
        return false;
    resize(m_rect.size());
    show();
    load(WebHost::url("index.html", m_query));
    return true;
}

void WallpaperWindow::sendSettings(const QJsonObject &settings)
{
    m_pendingSettings = settings;
    if (m_ready)
        post({{"type", "settings"}, {"settings", settings}});
}

void WallpaperWindow::setPaused(bool p)
{
    if (p == m_paused)
        return;
    m_paused = p;
    if (m_ready)
        post({{"type", "pause"}, {"value", p}});
}

void WallpaperWindow::sendHostStats(const QJsonObject &stats)
{
    if (m_ready)
        post({{"type", "hostStats"}, {"stats", stats}});
}

void WallpaperWindow::post(const QJsonObject &msg) { m_bridge->post(msg); }
