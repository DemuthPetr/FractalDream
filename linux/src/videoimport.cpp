#include "videoimport.h"
#include "settings.h"

#include <QDir>
#include <QFile>
#include <QJsonDocument>
#include <QPointer>
#include <QProcess>
#include <QStandardPaths>
#include <QUuid>

static QString python() { return QStandardPaths::findExecutable("python3"); }

static QProcess *startPython(const QStringList &args, QObject *parent)
{
    auto *p = new QProcess(parent);
    p->setProgram(python());
    p->setArguments(QStringList{"-I", Paths::analyzer()} + args);
    auto env = QProcessEnvironment::systemEnvironment();
    env.insert("PYTHONIOENCODING", "utf-8");
    p->setProcessEnvironment(env);
    return p;
}

// Runs the analyzer with `args` and hands the JSON on its last stdout line to `done`.
static void runJson(const QStringList &args, int timeoutMs, QObject *ctx, std::function<void(QJsonObject)> done)
{
    if (python().isEmpty()) {
        done({{"error", "Python 3 was not found."}});
        return;
    }
    QProcess *p = startPython(args, ctx);
    auto *timer = new QTimer(p);
    timer->setSingleShot(true);
    QObject::connect(timer, &QTimer::timeout, p, [p] { p->kill(); });
    QObject::connect(p, &QProcess::finished, ctx, [p, done](int, QProcess::ExitStatus st) {
        const QList<QByteArray> lines = p->readAllStandardOutput().trimmed().split('\n');
        QJsonObject r = QJsonDocument::fromJson(lines.isEmpty() ? QByteArray() : lines.last().trimmed()).object();
        if (r.isEmpty())
            r = {{"error", st == QProcess::CrashExit ? "Timed out." : "No answer from the analyzer."}};
        p->deleteLater();
        done(r);
    });
    QObject::connect(p, &QProcess::errorOccurred, ctx, [p, done](QProcess::ProcessError e) {
        if (e != QProcess::FailedToStart)
            return;
        p->deleteLater();
        done({{"error", "Could not start Python."}});
    });
    p->start();
    timer->start(timeoutMs);
}

VideoImport::VideoImport(QObject *parent) : QObject(parent)
{
    m_poll.setInterval(500);
    connect(&m_poll, &QTimer::timeout, this, &VideoImport::poll);
}

VideoImport::~VideoImport() { kill(); }

void VideoImport::checkTools(QObject *ctx, std::function<void(QJsonObject)> done)
{
    const QString py = python();
    if (py.isEmpty()) {
        done({{"python", QJsonValue::Null}});
        return;
    }
    runJson({"--check"}, 15000, ctx, [py, done](QJsonObject r) {
        r["python"] = py;
        done(r);
    });
}

void VideoImport::info(const QString &url, QObject *ctx, std::function<void(QJsonObject)> done)
{
    runJson({"--info", url}, 60000, ctx, std::move(done));
}

void VideoImport::start(const QString &src, const QString &name)
{
    if (running())
        return;
    if (python().isEmpty()) {
        publish("error", 0, "Python 3 was not found.");
        return;
    }
    m_progress = QDir::tempPath() + "/fractaldream-progress-" + QUuid::createUuid().toString(QUuid::Id128) + ".txt";
    QStringList args{src, "--progress", m_progress};
    if (!name.trimmed().isEmpty())
        args << "--name" << name.trimmed();
    m_proc = startPython(args, this);
    m_proc->setProcessChannelMode(QProcess::ForwardedErrorChannel);
    m_proc->start();
    if (!m_proc->waitForStarted(5000)) {
        m_proc->deleteLater();
        m_proc = nullptr;
        publish("error", 0, "Could not start Python.");
        return;
    }
    publish("start", 0, "Starting");
    m_poll.start();
}

void VideoImport::cancel()
{
    if (!running())
        return;
    QFile f(m_progress + ".cancel");
    if (f.open(QIODevice::WriteOnly))
        f.write("cancel");
    m_proc->terminate();   // the analyzer also handles SIGTERM cleanly
    QPointer<QProcess> p = m_proc;
    QTimer::singleShot(5000, this, [p] {
        if (p && p->state() != QProcess::NotRunning)
            p->kill();
    });
}

void VideoImport::kill()
{
    m_poll.stop();
    if (m_proc) {
        m_proc->kill();
        m_proc->waitForFinished(2000);
        delete m_proc;
        m_proc = nullptr;
    }
    cleanup();
}

void VideoImport::poll()
{
    if (!m_proc) {
        m_poll.stop();
        return;
    }
    const QJsonObject st = readProgress();
    const bool exited = m_proc->state() == QProcess::NotRunning;
    if (!st.isEmpty() && st != m_last)
        publish(st);
    if (!exited)
        return;
    m_poll.stop();
    const QString stage = m_last.value("stage").toString();
    if (stage != "done" && stage != "error" && stage != "cancelled") {
        const int code = m_proc->exitCode();
        publish(code == 2 ? "cancelled" : "error", 0,
                code == 2 ? QStringLiteral("Cancelled") : QStringLiteral("The analyzer stopped (exit code %1).").arg(code));
    }
    m_proc->deleteLater();
    m_proc = nullptr;
    cleanup();
}

QJsonObject VideoImport::readProgress() const
{
    QFile f(m_progress);
    if (!f.open(QIODevice::ReadOnly))
        return {};
    const QString line = QString::fromUtf8(f.readLine()).trimmed();
    const QStringList parts = line.split(' ');
    if (parts.size() < 3)
        return {};
    return {{"stage", parts[1]}, {"fraction", parts[2].toDouble()}, {"text", parts.mid(3).join(' ')}};
}

void VideoImport::cleanup()
{
    if (m_progress.isEmpty())
        return;
    for (const QString &f : {m_progress, m_progress + ".tmp", m_progress + ".cancel"})
        QFile::remove(f);
}

void VideoImport::publish(const QString &stage, double fraction, const QString &text)
{
    publish(QJsonObject{{"stage", stage}, {"fraction", fraction}, {"text", text}});
}

void VideoImport::publish(const QJsonObject &st)
{
    m_last = st;
    Q_EMIT status(st);
}
