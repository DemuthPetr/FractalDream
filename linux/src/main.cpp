// Fractal Dream for Linux: a tray app that shows the shared web renderer behind the desktop on every
// monitor, on any desktop environment or window manager (Wayland layer-shell, or an X11 desktop window).
#include "app.h"
#include "settings.h"
#include "webhost.h"

#include <QApplication>
#include <QFileInfo>
#include <QLocalServer>
#include <QLocalSocket>
#include <QThread>
#include <unistd.h>

static QString instanceName() { return QStringLiteral("fractaldream-%1").arg(getuid()); }

int main(int argc, char **argv)
{
    QCoreApplication::setApplicationName("fractaldream");
    QCoreApplication::setApplicationVersion("1.0");
    QCoreApplication::setOrganizationName("fractaldream");

    QStringList args;
    for (int i = 1; i < argc; ++i)
        args << QString::fromLocal8Bit(argv[i]);

    // Restart (remote debugging toggled): wait until the old instance is gone.
    const int waitIdx = args.indexOf("--wait-for");
    if (waitIdx >= 0 && waitIdx + 1 < args.size()) {
        const QString proc = "/proc/" + args[waitIdx + 1];
        for (int i = 0; i < 100 && QFileInfo::exists(proc); ++i)
            QThread::msleep(100);
    }

    // Chromium flags: the views sit behind the desktop, so never throttle them as "background" pages.
    QByteArray flags = qgetenv("QTWEBENGINE_CHROMIUM_FLAGS");
    flags += " --disable-background-timer-throttling --disable-renderer-backgrounding"
             " --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required";
    qputenv("QTWEBENGINE_CHROMIUM_FLAGS", flags.trimmed());
    if (AppSettings::load().remoteDebugging())
        qputenv("QTWEBENGINE_REMOTE_DEBUGGING", "127.0.0.1:9333");
    WebHost::registerScheme();
    // Web views render through RHI. Without this, Qt switches a top-level widget to RHI on its first
    // show by recreating the native window, which drops the layer-shell role set before show().
    qputenv("QT_WIDGETS_RHI", "1");

    QApplication app(argc, argv);
    QApplication::setQuitOnLastWindowClosed(false);
    QGuiApplication::setDesktopFileName("fractaldream");
    QGuiApplication::setApplicationDisplayName("Fractal Dream");   // tray item title
    const bool showSettings = args.contains("--settings");

    // Single instance: a second start just opens the settings of the running one.
    {
        QLocalSocket probe;
        probe.connectToServer(instanceName());
        if (probe.waitForConnected(300)) {
            probe.write("settings\n");
            probe.waitForBytesWritten(300);
            return 0;
        }
    }
    QLocalServer::removeServer(instanceName());
    QLocalServer server;
    server.listen(instanceName());

    App fd(showSettings);
    QObject::connect(&server, &QLocalServer::newConnection, &fd, [&server, &fd] {
        QLocalSocket *s = server.nextPendingConnection();
        QObject::connect(s, &QLocalSocket::readyRead, &fd, [s, &fd] {
            if (s->readAll().startsWith("settings"))
                fd.showSettings();
            s->deleteLater();
        });
    });
    return app.exec();
}
