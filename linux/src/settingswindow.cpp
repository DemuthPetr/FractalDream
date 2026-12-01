#include "settingswindow.h"
#include "app.h"
#include "desktop.h"
#include "settings.h"
#include "videoimport.h"
#include "webhost.h"

#include <QButtonGroup>
#include <QCheckBox>
#include <QClipboard>
#include <QComboBox>
#include <QDateTime>
#include <QDesktopServices>
#include <QDir>
#include <QFileDialog>
#include <QFileInfo>
#include <QFormLayout>
#include <QFrame>
#include <QGuiApplication>
#include <QHBoxLayout>
#include <QHeaderView>
#include <QIcon>
#include <QJsonArray>
#include <QJsonDocument>
#include <QLabel>
#include <QLineEdit>
#include <QPointer>
#include <QProgressBar>
#include <QPushButton>
#include <QRadioButton>
#include <QResizeEvent>
#include <QRegularExpression>
#include <QScrollArea>
#include <QSlider>
#include <QSplitter>
#include <QTableWidget>
#include <QTimer>
#include <QUrl>
#include <QVBoxLayout>
#include <QWebEnginePage>
#include <QWebEngineView>
#include <cmath>

static QString pct(double v) { return QString::number(qRound(v * 100)) + " %"; }
static QString times(double v) { return QString::number(v, 'f', 2) + "×"; }
static QString secs(double v) { return QString::number(qRound(v)) + " s"; }

static QLabel *note(const QString &text)
{
    auto *l = new QLabel(text);
    l->setWordWrap(true);
    l->setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Preferred);   // wrap instead of widening the form
    l->setTextFormat(Qt::RichText);
    QFont f = l->font();
    f.setPointSizeF(f.pointSizeF() * 0.92);
    l->setFont(f);
    l->setEnabled(false);   // dimmed, like a hint
    return l;
}

static QString mmss(double s)
{
    const int t = qRound(s), h = t / 3600, m = t / 60 % 60, x = t % 60;
    return (h ? QString::number(h) + ":" + QString::number(m).rightJustified(2, '0') : QString::number(m)) + ":"
        + QString::number(x).rightJustified(2, '0');
}

static bool isUrl(const QString &s)
{
    static const QRegularExpression scheme("^[a-z][a-z0-9+.-]*://", QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression bare("^(www\\.|youtu\\.be/|youtube\\.com/)", QRegularExpression::CaseInsensitiveOption);
    return scheme.match(s).hasMatch() || bare.match(s).hasMatch();
}

// Holds the preview at the wallpaper's own shape (letterboxed), so it frames the fractal like the desktop does.
class AspectBox : public QWidget
{
public:
    explicit AspectBox(QWidget *child) : m_child(child)
    {
        child->setParent(this);
        setAutoFillBackground(true);
        QPalette p = palette();
        p.setColor(QPalette::Window, Qt::black);
        setPalette(p);
    }
    void setAspect(double a)
    {
        if (qAbs(a - m_aspect) < 1e-3)
            return;
        m_aspect = a;
        place();
    }

protected:
    void resizeEvent(QResizeEvent *) override { place(); }

private:
    void place()
    {
        int w = width(), h = qRound(w / m_aspect);
        if (h > height()) {
            h = height();
            w = qRound(h * m_aspect);
        }
        m_child->setGeometry((width() - w) / 2, (height() - h) / 2, w, h);
    }
    QWidget *m_child;
    double m_aspect = 16.0 / 9.0;
};

SettingsWindow::SettingsWindow(App *app) : m_app(app), m_previewBridge(new HostBridge(this))
{
    setAttribute(Qt::WA_DeleteOnClose);
    setWindowTitle("Settings");   // Qt adds the app name: "Settings — Fractal Dream"
    setWindowIcon(QIcon::fromTheme("fractaldream", QIcon(app->iconPath())));
    resize(1280, 800);
    setMinimumSize(900, 560);

    auto *form = new QWidget;
    auto *v = new QVBoxLayout(form);
    auto section = [v](const QString &title) {
        auto *h = new QLabel("<b>" + title + "</b>");
        h->setContentsMargins(0, 12, 0, 2);
        v->addWidget(h);
        auto *f = new QFormLayout;
        f->setFieldGrowthPolicy(QFormLayout::AllNonFixedFieldsGrow);
        v->addLayout(f);
        return f;
    };

    // ---- story ----
    QFormLayout *f = section("Story");
    m_story = new QComboBox;
    // long story names (video titles) must not widen the form
    m_story->setSizeAdjustPolicy(QComboBox::AdjustToMinimumContentsLengthWithIcon);
    m_story->setMinimumContentsLength(24);
    connect(m_story, &QComboBox::activated, this, [this] {
        change({{"story", m_story->currentData().toString()}, {"storyStart", QDateTime::currentSecsSinceEpoch()}});
        render();
    });
    f->addRow(m_story);
    m_storyDesc = note({});
    f->addRow(m_storyDesc);
    f->addRow("Story length", slider("storyPace", 0.25, 4, 0.05, times));
    auto *buttons = new QHBoxLayout;
    auto *restart = new QPushButton("Restart story");
    connect(restart, &QPushButton::clicked, this, [this] { change({{"storyStart", QDateTime::currentSecsSinceEpoch()}}); });
    auto *skip = new QPushButton("Next fractal");
    connect(skip, &QPushButton::clicked, this, [this] {
        m_app->skipFractal();
    });
    auto *folder = new QPushButton("Open my stories folder");
    connect(folder, &QPushButton::clicked, this, [] {
        QDir().mkpath(Paths::userStoriesDir());
        QDesktopServices::openUrl(QUrl::fromLocalFile(Paths::userStoriesDir()));
    });
    buttons->addWidget(restart);
    buttons->addWidget(skip);
    buttons->addWidget(folder);
    buttons->addStretch();
    f->addRow(buttons);

    // ---- trip simulator ----
    f = section("Trip simulator");
    m_tripSubstance = new QComboBox;
    for (const TripSubstance &t : Trips::substances())
        m_tripSubstance->addItem(t.name, t.id);
    m_tripDose = new QComboBox;
    for (const QString &d : Trips::doses())
        m_tripDose->addItem(d.left(1).toUpper() + d.mid(1));
    m_tripDose->setCurrentIndex(1);
    m_tripLength = new QComboBox;
    for (int min : {10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 330, 600, 720})
        m_tripLength->addItem(min < 120 ? QStringLiteral("%1 min").arg(min) : QStringLiteral("%1 h").arg(min / 60.0, 0, 'g', 3), min);
    m_tripAbout = note({});
    connect(m_tripSubstance, &QComboBox::activated, this, [this] {
        // each substance has its own usual length (DMT is short)
        for (const TripSubstance &t : Trips::substances())
            if (t.id == m_tripSubstance->currentData().toString()) {
                m_tripLength->setCurrentIndex(qMax(0, m_tripLength->findData(t.minutes)));
                m_tripAbout->setText(t.about);
            }
    });
    m_tripLength->setCurrentIndex(qMax(0, m_tripLength->findData(Trips::substances().first().minutes)));
    m_tripAbout->setText(Trips::substances().first().about);
    f->addRow("Substance", m_tripSubstance);
    f->addRow("Dose", m_tripDose);
    f->addRow("Length", m_tripLength);
    f->addRow(m_tripAbout);
    auto *tripRow = new QHBoxLayout;
    auto *startTrip = new QPushButton("Start trip");
    connect(startTrip, &QPushButton::clicked, this, &SettingsWindow::startTrip);
    tripRow->addWidget(startTrip);
    tripRow->addStretch();
    f->addRow(tripRow);
    f->addRow(note("A visual simulation from the effects people describe: onset, waves, a peak with its own events, "
                   "comedown and afterglow. Every start is a new random trip. Restart story starts another one."));

    // ---- video ----
    f = section("Video");
    m_videoPick = new QComboBox;
    m_videoPick->setSizeAdjustPolicy(QComboBox::AdjustToMinimumContentsLengthWithIcon);
    m_videoPick->setMinimumContentsLength(24);
    connect(m_videoPick, &QComboBox::activated, this, [this] {
        const QString id = m_videoPick->currentData().toString();
        if (id == "?clear") {
            m_app->clearVideoHistory();
            pushState();
            return;
        }
        if (id == "?file") {
            const QString file = QFileDialog::getOpenFileName(this, "Choose a video", QDir::homePath(),
                "Videos (*.mp4 *.webm *.mkv *.mov *.m4v *.ogv);;All files (*)");
            if (!file.isEmpty())
                m_app->setVideo("file:" + file);
            render();
            return;
        }
        m_app->setVideo(id);
    });
    f->addRow(m_videoPick);
    auto *linkRow = new QHBoxLayout;
    m_videoLink = new QLineEdit;
    m_videoLink->setPlaceholderText("YouTube link to stream");
    auto *play = new QPushButton("Play link");
    auto playLink = [this] {
        const QString link = m_videoLink->text().trimmed();
        if (link.isEmpty())
            return;
        m_app->setVideo("url:" + (link.contains("://") ? link : "https://" + link));
        m_videoLink->clear();
    };
    connect(m_videoLink, &QLineEdit::returnPressed, this, playLink);
    connect(play, &QPushButton::clicked, this, playLink);
    linkRow->addWidget(m_videoLink, 1);
    linkRow->addWidget(play);
    f->addRow(linkRow);
    m_videoStatus = note({});
    f->addRow(m_videoStatus);
    m_videoPlay = new QPushButton;
    connect(m_videoPlay, &QPushButton::clicked, this, [this] { m_app->togglePlayVideo(); pushState(); });
    m_videoStop = new QPushButton(QIcon::fromTheme("media-playback-stop"), "Stop");
    connect(m_videoStop, &QPushButton::clicked, this, [this] { m_app->stopVideo(); pushState(); });
    m_videoQuality = new QComboBox;
    for (int q : App::videoQualities())
        m_videoQuality->addItem(App::qualityLabel(q), q);
    m_videoQuality->setToolTip("For links: the highest video resolution to stream. Auto = your tallest screen × render resolution.");
    connect(m_videoQuality, &QComboBox::activated, this, [this] { change({{"videoQuality", m_videoQuality->currentData().toInt()}}); });
    auto *playRow = new QHBoxLayout;
    playRow->addWidget(m_videoPlay);
    playRow->addWidget(m_videoStop);
    playRow->addStretch(1);
    playRow->addWidget(new QLabel("Quality"));
    playRow->addWidget(m_videoQuality);
    f->addRow(playRow);
    f->addRow("Video mix", slider("videoMix", 0, 1, 0.05, [](double v) {
        return v <= 0 ? QStringLiteral("fractals") : v >= 1 ? QStringLiteral("video") : pct(v);
    }));
    f->addRow(note("Plays a video inside the wallpaper, silent and looping, in step on every screen. Trails, flight "
                   "and colour run over it; in the middle both are blended. Stories can change the mix. Links are "
                   "streamed with yt-dlp while they play, nothing is saved."));

    // ---- story from a video ----
    f = section("Story from a video");
    f->addRow(note("Turn a video, such as a trip simulation from YouTube or a file of your own, into a story. "
                   "Its motion, flight, zoom, spin, colour, symmetry, flashes and darkness drive the effects."));
    auto *srcRow = new QHBoxLayout;
    m_videoSrc = new QLineEdit;
    m_videoSrc->setPlaceholderText("YouTube link or video file");
    connect(m_videoSrc, &QLineEdit::returnPressed, this, &SettingsWindow::makeStory);
    auto *browse = new QPushButton("Browse…");
    connect(browse, &QPushButton::clicked, this, [this] {
        const QString file = QFileDialog::getOpenFileName(this, "Choose a video", QDir::homePath(),
            "Videos (*.mp4 *.mkv *.webm *.mov *.avi *.m4v *.wmv *.mpg *.mpeg *.gif);;All files (*)");
        if (!file.isEmpty())
            m_videoSrc->setText(file);
    });
    srcRow->addWidget(m_videoSrc, 1);
    srcRow->addWidget(browse);
    f->addRow(srcRow);
    m_videoName = new QLineEdit;
    m_videoName->setPlaceholderText("Story name (optional, default: video title)");
    f->addRow(m_videoName);
    m_videoMake = new QPushButton("Make story");
    connect(m_videoMake, &QPushButton::clicked, this, &SettingsWindow::makeStory);
    auto *makeRow = new QHBoxLayout;
    makeRow->addWidget(m_videoMake);
    makeRow->addStretch();
    f->addRow(makeRow);
    // ask before downloading: title, source and size first
    m_confirm = new QFrame;
    m_confirm->setFrameShape(QFrame::StyledPanel);
    auto *cv = new QVBoxLayout(m_confirm);
    m_confirmText = new QLabel;
    m_confirmText->setWordWrap(true);
    m_confirmText->setTextFormat(Qt::RichText);
    auto *cb = new QHBoxLayout;
    auto *download = new QPushButton("Download and analyze");
    connect(download, &QPushButton::clicked, this, &SettingsWindow::startImport);
    auto *no = new QPushButton("Cancel");
    connect(no, &QPushButton::clicked, this, [this] { m_confirm->hide(); videoShow({}, -1, false, false); });
    cb->addWidget(download);
    cb->addWidget(no);
    cb->addStretch();
    cv->addWidget(m_confirmText);
    cv->addLayout(cb);
    m_confirm->hide();
    f->addRow(m_confirm);
    m_videoBar = new QProgressBar;
    m_videoBar->setRange(0, 1000);
    m_videoBar->hide();
    f->addRow(m_videoBar);
    auto *statusRow = new QHBoxLayout;
    m_videoText = new QLabel;
    m_videoText->setWordWrap(true);
    m_videoCancel = new QPushButton("Cancel");
    m_videoCancel->hide();
    connect(m_videoCancel, &QPushButton::clicked, this, [this] {
        m_app->import()->cancel();
        videoShow("Cancelling…", -1, false, true);
    });
    m_videoText->hide();
    statusRow->addWidget(m_videoText, 1);
    statusRow->addWidget(m_videoCancel);
    f->addRow(statusRow);
    m_videoTools = note({});
    m_videoTools->hide();
    f->addRow(m_videoTools);

    // ---- flight ----
    f = section("Flight");
    f->addRow("Fly through", slider("fly", 0, 1, 0.05, [](double v) { return v > 0 ? pct(v) : QStringLiteral("off"); }));
    f->addRow("Flight speed", slider("flyPace", 0.25, 3, 0.05, times));
    f->addRow(note("Layers of the image come towards you and pass by, so you fly through it instead of watching it. "
                   "Stories can fly on their own (with surges and banking); this sets it when they don't."));

    // ---- motion ----
    f = section("Motion");
    f->addRow("Speed", slider("speed", 0.1, 3, 0.05, times));
    f->addRow("Hold each fractal", slider("holdSeconds", 0, 60, 1, secs));
    f->addRow("Morph time", slider("morphSeconds", 1, 40, 1, secs));
    f->addRow("Trails", slider("trail", 0, 0.95, 0.01, pct));

    // ---- look ----
    f = section("Look");
    f->addRow("Engine", radios("engine", {{"both", "Both, alternating"},
                                          {"classic", "Classic fractals"},
                                          {"flames", "Fractal flames"},
                                          {"journey", "Journey: fly through 3D worlds, level after level"}}));
    m_flameShareRow = slider("flameShare", 0, 1, 0.05, pct);
    f->addRow("Share of flames", m_flameShareRow);
    m_levelRow = slider("levelSeconds", 30, 300, 10, secs);
    f->addRow("Journey level length", m_levelRow);
    f->addRow("Classic style", radios("style", {{"varied", "Varied: Julia, Newton, Mandelbox, Kleinian, liquid, bold and lace"},
                                                {"bold", "Bold: big shapes, deep blacks"},
                                                {"lace", "Lace: dense glowing filaments"}}));
    f->addRow("Brightness", slider("brightness", 0.2, 1.8, 0.05, pct));
    f->addRow("Vignette", slider("vignette", 0, 1, 0.05, pct));

    // ---- performance ----
    f = section("Performance");
    f->addRow("Render resolution", slider("renderScale", 0.25, 1, 0.05, pct));
    f->addRow("Frame rate limit", slider("fps", 10, 60, 5, [](double v) { return QString::number(qRound(v)); }));
    m_pauseCovered = new QCheckBox("Pause when a window covers the screen");
    m_pauseCovered->setToolTip("Games, maximised and fullscreen apps");
    connect(m_pauseCovered, &QCheckBox::toggled, this, [this](bool on) { change({{"pauseWhenCovered", on}}); });
    f->addRow(m_pauseCovered);
    if (Desktop::backend() == Desktop::Backend::LayerShell && !m_app->plasmaMode())   // the Plasma plugin sees windows
        f->addRow(note("On Wayland only the compositor knows what covers the screen; it stops drawing hidden "
                       "surfaces by itself."));

    // ---- monitors ----
    f = section("Monitors");
    f->addRow(radios("mode", {{"span", "Span: one image across all"},
                              {"mirror", "Mirror: the same image on each"},
                              {"independent", "Independent: different on each"}}));

    // ---- diagnostics ----
    f = section("Diagnostics");
    m_debug = new QCheckBox("Debugging: overlay and stats");
    m_debug->setToolTip("Overlay on the wallpaper and the stats below; nothing is measured while it is off");
    connect(m_debug, &QCheckBox::toggled, this, [this](bool on) {
        change({{"debug", on}});
        m_diagHost->setText(on ? "measuring…" : "Off. Turn on Debugging to measure.");
        if (!on)
            m_diagTable->setRowCount(0);
    });
    f->addRow(m_debug);
    m_diagHost = note("Off. Turn on Debugging to measure.");
    f->addRow(m_diagHost);
    m_diagTable = new QTableWidget(0, 7);
    m_diagTable->setHorizontalHeaderLabels({"Screen", "State", "FPS", "JS ms", "GPU ms", "Engine", "Render"});
    m_diagTable->verticalHeader()->hide();
    m_diagTable->horizontalHeader()->setSectionResizeMode(QHeaderView::ResizeToContents);
    m_diagTable->setEditTriggers(QAbstractItemView::NoEditTriggers);
    m_diagTable->setMaximumHeight(140);
    m_diagTable->setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Preferred);   // scroll inside, don't widen the form
    f->addRow(m_diagTable);
    m_remote = new QCheckBox("Remote debugging (restarts the app)");
    m_remote->setToolTip("Developer tools for the wallpaper on 127.0.0.1:9333, only for troubleshooting");
    connect(m_remote, &QCheckBox::toggled, this, [this](bool on) {
        m_cdpNote->setText("Restarting…");
        change({{"remoteDebugging", on}});
    });
    f->addRow(m_remote);
    m_cdpNote = note({});
    f->addRow(m_cdpNote);
    auto *copy = new QPushButton("Copy diagnostics report");
    connect(copy, &QPushButton::clicked, this, [this, copy] {
        QGuiApplication::clipboard()->setText(diagReport());
        copy->setText("Copied");
        QTimer::singleShot(1500, copy, [copy] { copy->setText("Copy diagnostics report"); });
    });
    auto *copyRow = new QHBoxLayout;
    copyRow->addWidget(copy);
    copyRow->addStretch();
    f->addRow(copyRow);

    // ---- session ----
    f = section("Session");
    m_login = new QCheckBox("Start on login");
    connect(m_login, &QCheckBox::toggled, this, [this](bool on) {
        if (!m_updating)
            AppSettings::setStartOnLogin(on);
    });
    f->addRow(m_login);
    v->addWidget(note("Changes apply immediately to every monitor."));
    v->addStretch();

    auto *scroll = new QScrollArea;
    scroll->setWidget(form);
    scroll->setWidgetResizable(true);
    scroll->setHorizontalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
    scroll->setMinimumWidth(560);   // room for the labels, combos and buttons side by side

    // ---- live preview: the wallpaper renderer itself, one screen, current settings ----
    m_preview = new QWebEngineView;
    m_preview->setPage(new QWebEnginePage(WebHost::profile(), m_preview));
    m_preview->page()->setBackgroundColor(Qt::black);
    WebHost::attach(m_preview->page(), m_previewBridge);
    connect(m_previewBridge, &HostBridge::received, this, [this](const QJsonObject &msg) {
        if (msg.value("type").toString() == "ready") {
            m_previewReady = true;
            sendPreview();
        }
    });
    m_preview->load(WebHost::url("index.html", "preview=1"));

    auto *split = new QSplitter;
    split->addWidget(scroll);
    m_previewBox = new AspectBox(m_preview);
    split->addWidget(m_previewBox);
    split->setStretchFactor(0, 1);
    split->setStretchFactor(1, 1);
    split->setSizes({640, 640});
    auto *root = new QHBoxLayout(this);
    root->setContentsMargins(0, 0, 0, 0);
    root->addWidget(split);

    pushState();
    if (!m_app->import()->last().isEmpty())
        onImportStatus(m_app->import()->last(), false);
    QPointer<SettingsWindow> self(this);
    VideoImport::checkTools(this, [self](QJsonObject t) {
        if (!self)
            return;
        QStringList miss;
        if (t.value("python").isNull())
            miss << "Python 3";
        if (t.value("ffmpeg").isNull() || t.value("ffprobe").isNull())
            miss << "ffmpeg (from your distribution)";
        if (t.value("yt-dlp").isNull())
            miss << "for links also yt-dlp";
        self->m_videoTools->setText(miss.isEmpty() ? QString() : "Needs " + miss.join(", ") + ". Install, then reopen this window.");
        self->m_videoTools->setVisible(!miss.isEmpty());
    });
}

// A slider for a numeric setting: integer steps mapped to [from, to].
QWidget *SettingsWindow::slider(const QString &key, double from, double to, double step, std::function<QString(double)> fmt)
{
    auto *w = new QWidget;
    auto *h = new QHBoxLayout(w);
    h->setContentsMargins(0, 0, 0, 0);
    auto *s = new QSlider(Qt::Horizontal);
    s->setRange(0, qRound((to - from) / step));
    auto *label = new QLabel;
    label->setMinimumWidth(56);
    label->setAlignment(Qt::AlignRight | Qt::AlignVCenter);
    h->addWidget(s, 1);
    h->addWidget(label);
    m_sliders.insert(key, {s, label, from, step, fmt});
    connect(s, &QSlider::valueChanged, this, [this, key](int i) {
        const Slider &sl = m_sliders[key];
        const double val = std::round((sl.from + i * sl.step) * 1000) / 1000;
        sl.value->setText(sl.fmt(val));
        change({{key, val}});
    });
    return w;
}

QWidget *SettingsWindow::radios(const QString &key, const QList<QPair<QString, QString>> &items)
{
    auto *w = new QWidget;
    auto *v = new QVBoxLayout(w);
    v->setContentsMargins(0, 0, 0, 0);
    auto *group = new QButtonGroup(w);
    for (int i = 0; i < items.size(); ++i) {
        auto *r = new QRadioButton(items[i].second);
        r->setProperty("id", items[i].first);
        group->addButton(r, i);
        v->addWidget(r);
    }
    connect(group, &QButtonGroup::buttonClicked, this, [this, key](QAbstractButton *b) {
        change({{key, b->property("id").toString()}});
        render();
    });
    m_radios.insert(key, group);
    return w;
}

void SettingsWindow::change(const QJsonObject &partial)
{
    if (m_updating)
        return;
    for (auto it = partial.begin(); it != partial.end(); ++it)
        m_settings.insert(it.key(), it.value());
    sendPreview();
    m_app->applySettings(partial);
}

void SettingsWindow::pushState()
{
    m_settings = m_app->state().value("settings").toObject();
    render();
}

// Settings -> controls, without feeding the changes back.
void SettingsWindow::render()
{
    m_updating = true;
    const QJsonObject state = m_app->state();
    const QJsonObject &s = m_settings;
    for (auto it = m_sliders.begin(); it != m_sliders.end(); ++it) {
        const double val = s.value(it.key()).toDouble();
        it->slider->setValue(qRound((val - it->from) / it->step));
        it->value->setText(it->fmt(val));
    }
    for (auto it = m_radios.begin(); it != m_radios.end(); ++it) {
        const QString cur = s.value(it.key()).toString();
        for (QAbstractButton *b : it.value()->buttons())
            b->setChecked(b->property("id").toString() == cur);
    }
    const QString cur = s.value("story").toString();
    m_story->clear();
    m_story->addItem("None – free running", QString());
    QString desc = "Fractals morph endlessly without a scripted arc.";
    for (const QJsonValue &st : state.value("stories").toArray()) {
        const QJsonObject o = st.toObject();
        m_story->addItem(o.value("name").toString(), o.value("id").toString());
        if (o.value("id").toString() == cur)
            desc = o.value("description").toString();
    }
    if (cur.startsWith("trip:")) {
        m_story->insertItem(1, "Trip: " + Trips::label(cur), cur);
        desc = "A generated trip (Trip simulator below). Every start is a new random arc.";
        QString sub;
        int dose, minutes;
        if (Trips::parse(cur, &sub, &dose, &minutes)) {
            m_tripSubstance->setCurrentIndex(qMax(0, m_tripSubstance->findData(sub)));
            m_tripDose->setCurrentIndex(dose - 1);
            if (m_tripLength->findData(minutes) < 0)
                m_tripLength->addItem(QStringLiteral("%1 min").arg(minutes), minutes);
            m_tripLength->setCurrentIndex(m_tripLength->findData(minutes));
        }
    }
    m_story->setCurrentIndex(qMax(0, m_story->findData(cur)));
    for (const TripSubstance &t : Trips::substances())
        if (t.id == m_tripSubstance->currentData().toString())
            m_tripAbout->setText(t.about);

    const QString video = s.value("video").toString();
    auto videoLabel = [](const QString &id) {
        return id.startsWith("file:") ? QFileInfo(id.mid(5)).fileName() : id.mid(4);
    };
    m_videoPick->clear();
    m_videoPick->addItem("None – fractals only", QString());
    QStringList ids;
    if (!video.isEmpty())
        ids << video;
    for (const QJsonValue &r : s.value("videoRecent").toArray())
        if (!ids.contains(r.toString()) && !r.toString().isEmpty())
            ids << r.toString();
    for (const QString &id : ids)
        m_videoPick->addItem(QIcon::fromTheme(id.startsWith("url:") ? "internet-services" : "video-x-generic"), videoLabel(id), id);
    m_videoPick->addItem(QIcon::fromTheme("document-open"), "Choose a video file…", QStringLiteral("?file"));
    if (ids.size() > (video.isEmpty() ? 0 : 1))
        m_videoPick->addItem(QIcon::fromTheme("edit-clear-history"), "Clear the history", QStringLiteral("?clear"));
    m_videoPick->setCurrentIndex(qMax(0, m_videoPick->findData(video)));
    const QJsonObject vs = state.value("video").toObject();
    const QString vstate = s.value("videoState").toString("playing");
    const QString prefix = vstate == "paused" ? QStringLiteral("Paused. ") : vstate == "stopped" ? QStringLiteral("Stopped. ") : QString();
    m_videoStatus->setText(video.isEmpty() ? QString() : (prefix + vs.value("status").toString()).toHtmlEscaped());
    m_videoPlay->setIcon(QIcon::fromTheme(vstate == "playing" ? "media-playback-pause" : "media-playback-start"));
    m_videoPlay->setText(vstate == "playing" ? "Pause" : "Play");
    m_videoPlay->setEnabled(!video.isEmpty());
    m_videoStop->setEnabled(!video.isEmpty() && vstate != "stopped");
    m_videoQuality->setCurrentIndex(qMax(0, m_videoQuality->findData(s.value("videoQuality").toInt())));
    m_videoStatus->setStyleSheet(vs.value("error").toBool() ? "color: #d65050;" : QString());
    m_videoStatus->setEnabled(vs.value("error").toBool());   // errors not dimmed
    m_videoStatus->setVisible(!video.isEmpty());
    m_storyDesc->setText(desc);
    m_flameShareRow->setEnabled(s.value("engine").toString("both") == "both");
    m_levelRow->setEnabled(s.value("engine").toString() == "journey" || s.value("story").toString().startsWith("trip:"));
    m_pauseCovered->setChecked(s.value("pauseWhenCovered").toBool());
    m_debug->setChecked(s.value("debug").toBool());
    m_remote->setChecked(s.value("remoteDebugging").toBool());
    m_login->setChecked(state.value("startWithWindows").toBool());
    m_updating = false;
    sendPreview();
}

// The preview shows what the wallpaper shows: in span the whole field of all screens (the box has its shape),
// otherwise one screen (independent: the first). No debug overlay.
void SettingsWindow::sendPreview()
{
    m_previewBox->setAspect(App::previewAspect(m_settings.value("mode").toString()));
    if (!m_previewReady)
        return;
    QJsonObject s = m_settings;
    s["debug"] = false;
    m_previewBridge->post({{"type", "settings"}, {"settings", s}});
}

void SettingsWindow::startTrip()
{
    const QString id = Trips::id(m_tripSubstance->currentData().toString(), m_tripDose->currentIndex() + 1,
                                 m_tripLength->currentData().toInt());
    change({{"story", id}, {"storyStart", QDateTime::currentSecsSinceEpoch()}, {"storyPace", 1.0}});
    render();
}

// ---------- story from a video ----------
void SettingsWindow::videoShow(const QString &text, double bar, bool error, bool running)
{
    m_videoText->setText(text);
    m_videoText->setVisible(!text.isEmpty());
    m_videoText->setStyleSheet(error ? "color: #d65050;" : QString());
    m_videoBar->setVisible(bar >= 0);
    if (bar >= 0)
        m_videoBar->setValue(qRound(bar * 1000));
    m_videoCancel->setVisible(running);
    m_videoMake->setEnabled(!running);
}

void SettingsWindow::makeStory()
{
    const QString src = m_videoSrc->text().trimmed();
    if (src.isEmpty() || m_app->import()->running())
        return;
    if (!isUrl(src)) {
        startImport();
        return;
    }
    videoShow("Checking the link…", -1, false, false);
    QPointer<SettingsWindow> self(this);
    VideoImport::info(src, this, [self](QJsonObject i) {
        if (!self)
            return;
        if (i.contains("error")) {
            self->videoShow(i.value("error").toString(), -1, true, false);
            return;
        }
        self->videoShow({}, -1, false, false);
        const double size = i.value("size").toDouble();
        const QString sizeText = size > 0 ? QStringLiteral("about %1 MB").arg(size / 1e6, 0, 'f', size < 1e7 ? 1 : 0)
                                          : QStringLiteral("size unknown");
        const double dur = i.value("duration").toDouble();
        auto esc = [](const QString &t) { return t.toHtmlEscaped(); };
        self->m_confirmText->setText("Download <b>" + esc(i.value("title").toString()) + "</b>"
            + (i.value("uploader").toString().isEmpty() ? QString() : " by " + esc(i.value("uploader").toString()))
            + " from " + esc(i.value("source").toString("the web")) + "?<br><small>" + sizeText
            + (dur > 0 ? ", " + mmss(dur) + " long" : QString())
            + ". Only the 360p video track is streamed and analyzed; nothing is saved.</small>");
        self->m_confirm->show();
    });
}

void SettingsWindow::startImport()
{
    m_confirm->hide();
    m_app->import()->start(m_videoSrc->text().trimmed(), m_videoName->text().trimmed());
    videoShow("Starting…", 0, false, true);
}

void SettingsWindow::onImportStatus(const QJsonObject &st, bool storiesChanged)
{
    if (storiesChanged)
        pushState();
    const QString stage = st.value("stage").toString();
    const bool running = m_app->import()->running();
    if (stage == "done")
        videoShow("Done. The new story is selected and playing.", 1, false, false);
    else if (stage == "error")
        videoShow(st.value("text").toString(), -1, true, false);
    else if (stage == "cancelled")
        videoShow("Cancelled.", -1, false, false);
    else
        videoShow(st.value("text").toString(stage), st.value("fraction").toDouble(), false, running);
}

// ---------- diagnostics (the app sends them once a second while this window is open) ----------
void SettingsWindow::onDiagnostics(QJsonObject d)
{
    m_lastDiag = d;
    const QJsonObject h = d.value("host").toObject();
    if (!h.isEmpty())
        m_diagHost->setText(QStringLiteral("App: CPU %1 %  ·  GPU n/a  ·  RAM %2 MB  ·  %3 processes")
                                .arg(h.value("cpu").toDouble(), 0, 'f', 1).arg(h.value("ramMB").toInt()).arg(h.value("processes").toInt()));
    else
        m_diagHost->setText(m_settings.value("debug").toBool() ? "measuring…" : "Off. Turn on Debugging to measure.");
    const QJsonArray screens = d.value("screens").toArray();
    m_diagTable->setRowCount(screens.size());
    for (int r = 0; r < screens.size(); ++r) {
        const QJsonObject s = screens[r].toObject(), st = s.value("stats").toObject(), g = st.value("gpu").toObject();
        const bool run = !s.value("paused").toBool() && st.contains("fps");
        const QString state = d.value("locked").toBool() ? "locked" : d.value("userPaused").toBool() ? "paused (tray)"
                            : s.value("paused").toBool() ? "paused (covered)" : "running";
        const QStringList cells = {
            QString::number(s.value("screen").toInt()) + "  " + s.value("bounds").toString(), state,
            run ? QStringLiteral("%1 / %2").arg(st.value("fps").toDouble()).arg(st.value("cap").toInt()) : "–",
            run ? QString::number(st.value("cpuMs").toDouble(), 'f', 2) : "–",
            run && !g.isEmpty() ? QStringLiteral("%1 / %2 / %3").arg(g.value("flame").toDouble(), 0, 'f', 1)
                                      .arg(g.value("classic").toDouble(), 0, 'f', 1).arg(g.value("post").toDouble(), 0, 'f', 1) : "–",
            st.value("engine").toString("–"),
            st.contains("w") ? QStringLiteral("%1×%2").arg(st.value("w").toInt()).arg(st.value("h").toInt()) : "–",
        };
        for (int c = 0; c < cells.size(); ++c)
            m_diagTable->setItem(r, c, new QTableWidgetItem(cells[c]));
    }
    const QString cdp = d.value("remoteDebugging").toString();
    m_cdpNote->setText(cdp.isEmpty() ? QString()
        : "DevTools: open <b>chrome://inspect</b>, add <code>127.0.0.1:9333</code>, or read <code>" + cdp + "/json</code>. "
          "Only reachable from this computer.");
}

QString SettingsWindow::diagReport() const
{
    const QJsonObject &d = m_lastDiag;
    QJsonObject gl;
    for (const QJsonValue &s : d.value("screens").toArray())
        if (s.toObject().value("stats").toObject().contains("gl")) {
            gl = s.toObject().value("stats").toObject().value("gl").toObject();
            break;
        }
    QStringList lines = {
        d.value("app").toString("Fractal Dream") + "  ·  " + d.value("webview").toString() + "  ·  " + d.value("os").toString(),
        "GPU: " + gl.value("renderer").toString("?") + "  ·  WebGL " + gl.value("version").toString("?"),
        m_diagHost->text(),
    };
    for (const QJsonValue &v : d.value("screens").toArray()) {
        QJsonObject s = v.toObject(), st = s.value("stats").toObject();
        st.remove("gl");
        st.remove("type");
        lines << QStringLiteral("screen %1 %2: %3  %4").arg(s.value("screen").toInt()).arg(s.value("bounds").toString(),
                     s.value("paused").toBool() ? "paused" : "running", QString::fromUtf8(QJsonDocument(st).toJson(QJsonDocument::Compact)));
    }
    lines << "settings: " + QString::fromUtf8(QJsonDocument(m_settings).toJson(QJsonDocument::Compact));
    return lines.join('\n');
}
