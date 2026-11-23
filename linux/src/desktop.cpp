#include "desktop.h"

#include <QDBusConnection>
#include <QDBusInterface>
#include <QDBusReply>
#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QGuiApplication>
#include <QHash>
#include <QScreen>
#include <QThread>
#include <QWidget>
#include <QWindow>
#include <unistd.h>

#ifdef HAVE_LAYERSHELL
#include <LayerShellQt/Window>
#endif
#ifdef HAVE_XCB
#include <xcb/xcb.h>
#endif

namespace Desktop {

Backend backend()
{
    const QString p = QGuiApplication::platformName();
#ifdef HAVE_LAYERSHELL
    if (p.startsWith("wayland"))
        return Backend::LayerShell;
#endif
#ifdef HAVE_XCB
    if (p == "xcb")
        return Backend::X11Desktop;
#endif
    return Backend::Unsupported;
}

QString backendName()
{
    switch (backend()) {
    case Backend::LayerShell: return "Wayland layer-shell";
    case Backend::X11Desktop: return "X11 desktop window";
    default: return "unsupported (" + QGuiApplication::platformName() + ")";
    }
}

QString desktopName()
{
    QString d = qEnvironmentVariable("XDG_CURRENT_DESKTOP");
    if (d.isEmpty())
        d = qEnvironmentVariable("DESKTOP_SESSION");
    return d.isEmpty() ? QStringLiteral("unknown") : d;
}

#ifdef HAVE_XCB
static xcb_connection_t *xconn()
{
    auto *x = qGuiApp->nativeInterface<QNativeInterface::QX11Application>();
    return x ? x->connection() : nullptr;
}

static xcb_atom_t atom(xcb_connection_t *c, const char *name)
{
    auto cookie = xcb_intern_atom(c, 0, strlen(name), name);
    auto *r = xcb_intern_atom_reply(c, cookie, nullptr);
    xcb_atom_t a = r ? r->atom : XCB_ATOM_NONE;
    free(r);
    return a;
}

static QList<uint32_t> cardinals(xcb_connection_t *c, xcb_window_t w, xcb_atom_t prop, xcb_atom_t type)
{
    QList<uint32_t> out;
    auto cookie = xcb_get_property(c, 0, w, prop, type, 0, 4096);
    auto *r = xcb_get_property_reply(c, cookie, nullptr);
    if (r && r->format == 32) {
        auto *v = static_cast<uint32_t *>(xcb_get_property_value(r));
        out = QList<uint32_t>(v, v + xcb_get_property_value_length(r) / 4);
    }
    free(r);
    return out;
}
#endif

bool placeBehindDesktop(QWidget *w, QScreen *screen)
{
    QWindow *win = w->windowHandle();
    if (!win)
        return false;
    switch (backend()) {
#ifdef HAVE_LAYERSHELL
    case Backend::LayerShell: {
        auto *ls = LayerShellQt::Window::get(win);
        ls->setLayer(LayerShellQt::Window::LayerBackground);
        ls->setAnchors(LayerShellQt::Window::Anchors(LayerShellQt::Window::AnchorTop | LayerShellQt::Window::AnchorBottom
                                                     | LayerShellQt::Window::AnchorLeft | LayerShellQt::Window::AnchorRight));
        ls->setExclusiveZone(-1);   // extend under panels instead of being pushed aside by them
        ls->setKeyboardInteractivity(LayerShellQt::Window::KeyboardInteractivityNone);
        ls->setActivateOnShow(false);
        ls->setScope("fractaldream");
        ls->setScreen(screen);
        win->setScreen(screen);
        return true;
    }
#endif
#ifdef HAVE_XCB
    case Backend::X11Desktop: {
        xcb_connection_t *c = xconn();
        if (!c)
            return false;
        const xcb_window_t id = win->winId();
        const xcb_atom_t type = atom(c, "_NET_WM_WINDOW_TYPE"), desk = atom(c, "_NET_WM_WINDOW_TYPE_DESKTOP");
        xcb_change_property(c, XCB_PROP_MODE_REPLACE, id, type, XCB_ATOM_ATOM, 32, 1, &desk);
        const xcb_atom_t states[] = {atom(c, "_NET_WM_STATE_BELOW"), atom(c, "_NET_WM_STATE_STICKY"),
                                     atom(c, "_NET_WM_STATE_SKIP_TASKBAR"), atom(c, "_NET_WM_STATE_SKIP_PAGER")};
        xcb_change_property(c, XCB_PROP_MODE_REPLACE, id, atom(c, "_NET_WM_STATE"), XCB_ATOM_ATOM, 32, 4, states);
        const uint32_t all = 0xFFFFFFFF;   // every workspace
        xcb_change_property(c, XCB_PROP_MODE_REPLACE, id, atom(c, "_NET_WM_DESKTOP"), XCB_ATOM_CARDINAL, 32, 1, &all);
        xcb_flush(c);
        win->setScreen(screen);
        w->setGeometry(screen->geometry());
        return true;
    }
#endif
    default:
        Q_UNUSED(screen);
        return false;
    }
}

QList<QRect> coveringRects(bool *supported)
{
    QList<QRect> out;
    *supported = false;
#ifdef HAVE_XCB
    if (backend() != Backend::X11Desktop)
        return out;
    xcb_connection_t *c = xconn();
    if (!c)
        return out;
    *supported = true;
    const xcb_window_t root = xcb_setup_roots_iterator(xcb_get_setup(c)).data->root;
    const xcb_atom_t aState = atom(c, "_NET_WM_STATE"), aFull = atom(c, "_NET_WM_STATE_FULLSCREEN"),
                     aMaxV = atom(c, "_NET_WM_STATE_MAXIMIZED_VERT"), aMaxH = atom(c, "_NET_WM_STATE_MAXIMIZED_HORZ"),
                     aHidden = atom(c, "_NET_WM_STATE_HIDDEN"), aDesk = atom(c, "_NET_WM_DESKTOP"),
                     aCur = atom(c, "_NET_CURRENT_DESKTOP"), aType = atom(c, "_NET_WM_WINDOW_TYPE"),
                     aTypeDesk = atom(c, "_NET_WM_WINDOW_TYPE_DESKTOP");
    const auto cur = cardinals(c, root, aCur, XCB_ATOM_CARDINAL);
    // Show Desktop hides windows without changing their state: nothing covers the desktop then.
    const auto showing = cardinals(c, root, atom(c, "_NET_SHOWING_DESKTOP"), XCB_ATOM_CARDINAL);
    if (!showing.isEmpty() && showing[0])
        return out;
    const qreal dpr = qGuiApp->primaryScreen() ? qGuiApp->primaryScreen()->devicePixelRatio() : 1.0;
    for (uint32_t w : cardinals(c, root, atom(c, "_NET_CLIENT_LIST"), XCB_ATOM_WINDOW)) {
        if (cardinals(c, w, aType, XCB_ATOM_ATOM).contains(aTypeDesk))
            continue;   // other desktop windows (ours, file managers' desktops)
        const auto st = cardinals(c, w, aState, XCB_ATOM_ATOM);
        if (st.contains(aHidden))
            continue;
        if (!st.contains(aFull) && !(st.contains(aMaxV) && st.contains(aMaxH)))
            continue;
        const auto d = cardinals(c, w, aDesk, XCB_ATOM_CARDINAL);
        if (!cur.isEmpty() && !d.isEmpty() && d[0] != 0xFFFFFFFF && d[0] != cur[0])
            continue;
        auto *g = xcb_get_geometry_reply(c, xcb_get_geometry(c, w), nullptr);
        if (!g)
            continue;
        auto *t = xcb_translate_coordinates_reply(c, xcb_translate_coordinates(c, w, root, 0, 0), nullptr);
        if (t) {
            out.append(QRect(qRound(t->dst_x / dpr), qRound(t->dst_y / dpr), qRound(g->width / dpr), qRound(g->height / dpr)));
            free(t);
        }
        free(g);
    }
#endif
    return out;
}

bool sessionLocked()
{
    // /org/freedesktop/login1/session/auto is the caller's session.
    QDBusInterface s("org.freedesktop.login1", "/org/freedesktop/login1/session/auto",
                     "org.freedesktop.login1.Session", QDBusConnection::systemBus());
    if (!s.isValid())
        return false;
    return s.property("LockedHint").toBool();
}

// ---------- process stats (/proc) ----------
static QList<int> processTree(int root)
{
    QHash<int, QList<int>> children;
    const QStringList pids = QDir("/proc").entryList(QDir::Dirs | QDir::NoDotAndDotDot);
    for (const QString &p : pids) {
        bool ok = false;
        const int pid = p.toInt(&ok);
        if (!ok)
            continue;
        QFile f("/proc/" + p + "/stat");
        if (!f.open(QIODevice::ReadOnly))
            continue;
        const QByteArray s = f.readAll();
        const int close = s.lastIndexOf(')');
        const QList<QByteArray> rest = s.mid(close + 2).split(' ');
        if (rest.size() > 2)
            children[rest[1].toInt()].append(pid);
    }
    QList<int> out{root};
    for (int i = 0; i < out.size(); ++i)
        out += children.value(out[i]);
    return out;
}

static quint64 cpuTicks(int pid, quint64 *rssKb)
{
    QFile f(QStringLiteral("/proc/%1/stat").arg(pid));
    if (!f.open(QIODevice::ReadOnly))
        return 0;
    const QByteArray s = f.readAll();
    const QList<QByteArray> rest = s.mid(s.lastIndexOf(')') + 2).split(' ');
    if (rest.size() < 22)
        return 0;
    *rssKb += rest[21].toULongLong() * (sysconf(_SC_PAGESIZE) / 1024);   // field 24: rss in pages
    return rest[11].toULongLong() + rest[12].toULongLong();               // utime + stime
}

QJsonObject processStats()
{
    static QElapsedTimer clock;
    static quint64 lastTicks = 0;
    const QList<int> pids = processTree(getpid());
    quint64 ticks = 0, rss = 0;
    for (int p : pids)
        ticks += cpuTicks(p, &rss);
    double cpu = 0;
    if (clock.isValid() && clock.elapsed() > 0 && ticks >= lastTicks)
        cpu = (ticks - lastTicks) * 100.0 / sysconf(_SC_CLK_TCK) / (clock.elapsed() / 1000.0) / QThread::idealThreadCount();
    lastTicks = ticks;
    clock.restart();
    // GPU use isn't exposed in a driver-neutral way on Linux: the page shows "n/a" for null.
    return {{"cpu", cpu}, {"ramMB", int(rss / 1024)}, {"processes", int(pids.size())},
            {"gpu", QJsonValue::Null}, {"gpuTotal", QJsonValue::Null}, {"vramMB", QJsonValue::Null}};
}

} // namespace Desktop
