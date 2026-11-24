import QtQuick
import QtQuick.Controls as QQC2
import QtQuick.Layouts
import org.kde.kirigami as Kirigami
import QtCore
import QtQuick.Dialogs
import Qt.labs.folderlistmodel
import org.kde.plasma.plasma5support as P5Support

Kirigami.FormLayout {
    id: page

    property alias cfg_MultiMonitor: multi.currentIndex
    property alias cfg_Speed: speed.value
    property alias cfg_HoldSeconds: hold.value
    property alias cfg_MorphSeconds: morph.value
    property alias cfg_Brightness: brightness.value
    property alias cfg_RenderScale: scale.value
    property alias cfg_Trail: trail.value
    property alias cfg_Fps: fps.value
    property string cfg_Story
    property real cfg_StoryStart
    property alias cfg_StoryPace: pace.value
    property alias cfg_Vignette: vignette.value
    property alias cfg_FlameShare: flameShare.value
    property string cfg_Engine
    property string cfg_Style
    property alias cfg_Debug: debug.checked
    property alias cfg_PauseWhenCovered: pauseCovered.checked
    property alias cfg_Fly: fly.value
    property alias cfg_FlyPace: flyPace.value

    // Built-in stories ship in the package; the video analyzer writes to the user dir.
    readonly property url userStoryDir: StandardPaths.writableLocation(StandardPaths.GenericDataLocation) + "/fractaldream/stories"
    readonly property url builtinStoryDir: Qt.resolvedUrl("../web/stories/")
    property var stories: []
    // Text of stories by url, read with `cat` (stories are JSON; reading them as text also avoids
    // the QML loader's caches, which can't see a story created after it looked).
    property var storyText: ({})
    property var storyReads: ({})        // pending "cat" source -> url

    function readStory(url) {
        var cmd = "cat " + shq(localPath(url))
        storyReads[cmd] = url
        storyText[url] = null
        runner.connectSource(cmd)
    }

    function forgetStory(url) {
        delete storyText[url]
    }

    function parseStory(text) {
        try {
            var d = JSON.parse(text)
            return Array.isArray(d.phases) ? d : null
        } catch (e) {
            return null
        }
    }

    // Story ids are shared with the Windows and Linux apps: builtin:<file> or user:<file>.
    function storyId(kind, url) {
        return kind + ":" + decodeURIComponent(String(url).replace(/^.*\//, "").replace(/\.json$/, ""))
    }
    function userStoryUrl(id) {
        return String(userStoryDir) + "/" + encodeURIComponent(id.replace(/^user:/, "")) + ".json"
    }

    function rebuildStories() {
        var list = [{ name: "None (free running)", id: "", url: "", minutes: 0,
                      description: "Endless random fractals with no scripted arc." }]
        var sources = [[builtinStories, "", builtinStoryDir, "builtin"], [userStories, " (from video)", userStoryDir, "user"]]
        for (var m = 0; m < sources.length; ++m) {
            var model = sources[m][0]
            // FolderListModel falls back to the working directory when its
            // folder is missing, so only accept files really inside it
            var dir = String(sources[m][2]).replace(/\/?$/, "/")
            var urls = []
            for (var i = 0; i < model.count; ++i)
                urls.push(String(model.get(i, "fileUrl")))
            // a just-imported story may not be picked up by the folder watcher yet
            if (m === 1 && cfg_Story.indexOf("user:") === 0 && urls.indexOf(userStoryUrl(cfg_Story)) < 0)
                urls.push(userStoryUrl(cfg_Story))
            for (var j = 0; j < urls.length; ++j) {
                var url = urls[j]
                if (url.indexOf(dir) !== 0 || url.slice(dir.length).indexOf("/") >= 0 || /\/index\.json$/.test(url))
                    continue
                if (storyText[url] === undefined) {
                    readStory(url)       // rebuilds again once read
                    continue
                }
                var o = parseStory(storyText[url])
                if (!o)
                    continue
                var secs = 0
                for (var k = 0; k < o.phases.length; ++k)
                    secs += Number(o.phases[k].duration) || 60
                list.push({ name: o.name + sources[m][1], id: storyId(sources[m][3], url), url: url, description: o.description,
                            minutes: secs / 60, phases: o.phases.map(function (p) { return p.name }) })
            }
        }
        stories = list
        storyBox.currentIndex = storyIndex(cfg_Story)
    }

    function storyIndex(id) {
        for (var i = 0; i < stories.length; ++i)
            if (stories[i].id === id)
                return i
        return 0
    }

    FolderListModel {
        id: builtinStories
        folder: page.builtinStoryDir
        nameFilters: ["*.json"]
        showDirs: false
        onStatusChanged: page.rebuildStories()
        onCountChanged: page.rebuildStories()
    }
    FolderListModel {
        id: userStories
        folder: page.userStoryDir
        nameFilters: ["*.json"]
        showDirs: false
        onStatusChanged: page.rebuildStories()
        onCountChanged: page.rebuildStories()
    }

    // ---- video import: runs the packaged analyzer detached, so closing this
    // page doesn't kill it, and follows it through a one-line status file
    readonly property string analyzer: localPath(Qt.resolvedUrl("../code/analyze_video.py"))
    readonly property string statusFile: localPath(StandardPaths.writableLocation(StandardPaths.GenericCacheLocation))
                                         + "/fractaldream-import.status"
    property string importStage: ""      // "", start, download, analyze, done, error, cancelled
    property real importFraction: 0
    property string importText: ""
    property int importPid: 0
    property bool watching: false        // this page saw the import running
    readonly property bool importing: importStage === "start" || importStage === "download" || importStage === "analyze"
    readonly property string pollCommand: "cat " + shq(statusFile) + " 2>/dev/null; echo; "
        + "kill -0 \"$(cut -d' ' -f1 " + shq(statusFile) + " 2>/dev/null)\" 2>/dev/null && echo ALIVE"

    function localPath(url) {
        return decodeURIComponent(String(url).replace(/^file:\/\//, ""))
    }
    function shq(str) {
        return "'" + String(str).replace(/'/g, "'\\''") + "'"
    }
    function validSource(str) {
        str = str.trim()
        return /^https?:\/\/\S+$/.test(str) || /^(\/|file:\/\/)/.test(str)
    }
    function isLink(str) {
        return /^https?:\/\//.test(str.trim())
    }

    // Links are checked first (--info: title, channel, length, size, no
    // download) and only fetched after the user confirms.
    property var linkInfo: null          // info for the link currently in the field
    property bool checkingLink: false
    property string infoCommand: ""

    function primaryAction() {
        if (isLink(importSource.text) && !linkInfo)
            checkLink()
        else
            startImport()
    }

    function infoCommandFor(link) {
        return "python3 -I " + shq(analyzer) + " --info " + shq(link.trim())
    }

    function checkLink() {
        infoCommand = infoCommandFor(importSource.text)
        checkingLink = true
        importStage = ""; importText = ""
        runner.connectSource(infoCommand)
    }

    function handleInfo(out) {
        checkingLink = false
        if (infoCommand !== infoCommandFor(importSource.text))
            return                       // the link was edited while checking
        var d = null
        try { d = JSON.parse(out) } catch (e) { d = null }
        if (!d || d.error) {
            importStage = "error"
            importText = d && d.error ? d.error : "Could not read the link."
            return
        }
        linkInfo = d
    }

    function describeLink(d) {
        if (!d)
            return ""
        function clock(sec) {
            sec = Math.round(sec)
            var m = Math.floor(sec / 60) % 60, h = Math.floor(sec / 3600), ss = sec % 60
            return (h ? h + ":" + (m < 10 ? "0" : "") : "") + m + ":" + (ss < 10 ? "0" : "") + ss
        }
        var bits = []
        if (d.uploader) bits.push(d.uploader)
        if (d.source) bits.push(d.source)
        if (d.duration) bits.push(clock(d.duration))
        bits.push(d.size ? "about " + Math.max(1, Math.round(d.size / 1048576)) + " MB of video data" : "size unknown")
        return "“" + d.title + "”\n" + bits.join(" · ")
    }

    function startImport() {
        var src = importSource.text.trim()
        if (src.indexOf("file://") === 0)
            src = localPath(src)
        var cmd = "exec python3 -I " + shq(analyzer) + " " + shq(src) + " --progress " + shq(statusFile)
        if (importName.text.trim())
            cmd += " --name " + shq(importName.text.trim())
        // $$ is the shell, which exec turns into the analyzer: same pid
        var inner = "echo \"$$ start 0 Starting…\" > " + shq(statusFile) + "; " + cmd
        runner.connectSource("setsid sh -c " + shq(inner) + " >/dev/null 2>&1 &")
        importStage = "start"; importFraction = 0; importText = "Starting…"; importPid = 0
        watching = true
        pollTimer.ticks = 1
    }

    function cancelImport() {
        if (importPid > 0)
            runner.connectSource("kill " + importPid)
    }

    function handleStatus(out) {
        var alive = out.indexOf("ALIVE") >= 0
        var line = out.split("\n")[0].trim()
        var m = line.match(/^(\d+) (\w+) ([\d.]+) ?(.*)$/)
        if (!m) {
            if (importStage === "start" && !alive && pollTimer.ticks > 10)
                setResult("error", "The analyzer did not start (is python3 installed?)")
            return
        }
        importPid = Number(m[1])
        var stage = m[2], text = m[4]
        if ((stage === "start" || stage === "download" || stage === "analyze") && !alive) {
            setResult("error", "The import stopped unexpectedly.")
            return
        }
        if (stage === "done") {
            var url = "file://" + text
            forgetStory(url)                   // may replace an older import
            if (watching) {
                page.cfg_Story = storyId("user", url)
                page.cfg_StoryStart = Date.now() / 1000
                page.rebuildStories()
                setResult("done", "Story created and selected. Press Apply to start it.")
            } else {
                setResult("done", "Your last import finished; pick it in the Story list.")
            }
            importSource.text = ""; importName.text = ""; linkInfo = null
            return
        }
        if (stage === "error" || stage === "cancelled") {
            setResult(stage, text)
            return
        }
        importStage = stage; importFraction = Number(m[3]); importText = text
        if (!watching)
            watching = true    // reopened while an import was running
    }

    function setResult(stage, text) {
        importStage = stage; importText = text; importFraction = stage === "done" ? 1 : 0
        runner.connectSource("rm -f " + shq(statusFile))
    }

    P5Support.DataSource {
        id: runner
        engine: "executable"
        onNewData: (source, data) => {
            if (source === page.infoCommand) {
                page.handleInfo(String(data.stdout || ""))
            } else if (source === page.pollCommand) {
                page.handleStatus(String(data.stdout || ""))
            } else if (page.storyReads[source] !== undefined) {
                page.storyText[page.storyReads[source]] = data["exit code"] === 0 ? String(data.stdout) : ""
                delete page.storyReads[source]
                page.rebuildStories()
            }
            disconnectSource(source)
        }
    }

    Timer {
        id: pollTimer
        property int ticks: 0
        interval: 700
        repeat: true
        running: page.importing || ticks === 0
        onTriggered: {
            ++ticks
            if (runner.connectedSources.indexOf(page.pollCommand) < 0)
                runner.connectSource(page.pollCommand)
        }
    }

    FileDialog {
        id: fileDialog
        title: "Choose a video"
        nameFilters: ["Videos (*.mp4 *.mkv *.webm *.mov *.avi *.m4v *.gif)", "All files (*)"]
        onAccepted: importSource.text = page.localPath(selectedFile)
    }

    component Slider: RowLayout {
        property alias value: s.value
        property alias from: s.from
        property alias to: s.to
        property alias stepSize: s.stepSize
        property int decimals: 2
        property string suffix: ""
        QQC2.Slider { id: s; Layout.preferredWidth: Kirigami.Units.gridUnit * 14 }
        QQC2.Label { text: s.value.toFixed(parent.decimals) + parent.suffix }
    }

    QQC2.ComboBox {
        id: multi
        Kirigami.FormData.label: "Multiple monitors:"
        // order matches FractalView.Mode
        model: ["Span one image across all screens", "Same image on every screen", "Different image on each screen"]
    }

    RowLayout {
        Kirigami.FormData.label: "Story:"
        QQC2.ComboBox {
            id: storyBox
            Layout.preferredWidth: Kirigami.Units.gridUnit * 18
            model: page.stories
            textRole: "name"
            currentIndex: page.storyIndex(page.cfg_Story)
            onActivated: {
                page.cfg_Story = page.stories[currentIndex].id
                page.cfg_StoryStart = Date.now() / 1000
            }
        }
        QQC2.Button {
            readonly property var story: page.stories[storyBox.currentIndex]
            // only stories made from videos can be deleted, not built-in ones
            visible: !!story && story.id.indexOf("user:") === 0
            icon.name: "edit-delete"
            display: QQC2.AbstractButton.IconOnly
            text: "Delete this story"
            QQC2.ToolTip.text: text
            QQC2.ToolTip.visible: hovered
            onClicked: {
                runner.connectSource("rm -f " + page.shq(page.localPath(story.url)))
                page.forgetStory(story.url)
                page.cfg_Story = ""
                page.rebuildStories()
            }
        }
    }

    QQC2.Label {
        readonly property var story: page.stories[storyBox.currentIndex]
        Layout.maximumWidth: Kirigami.Units.gridUnit * 22
        wrapMode: Text.WordWrap
        opacity: 0.7
        text: !story ? "" : story.description + (story.minutes
              ? "\n" + story.phases.join(" → ") + "  ·  ≈ " + Math.round(story.minutes * pace.value) + " min, then loops"
              : "")
    }

    RowLayout {
        Kirigami.FormData.label: "Story length:"
        enabled: page.cfg_Story !== ""
        Slider { id: pace; from: 0.25; to: 8; stepSize: 0.25; suffix: "×" }
        QQC2.Button {
            text: "Restart story"
            icon.name: "media-skip-backward"
            onClicked: page.cfg_StoryStart = Date.now() / 1000
        }
    }

    RowLayout {
        Kirigami.FormData.label: "Story from video:"
        enabled: !page.importing
        QQC2.TextField {
            id: importSource
            Layout.preferredWidth: Kirigami.Units.gridUnit * 14
            placeholderText: "YouTube link or video file"
            onTextChanged: page.linkInfo = null
            onAccepted: if (page.validSource(text) && !page.checkingLink) page.primaryAction()
        }
        QQC2.Button {
            icon.name: "document-open"
            display: QQC2.AbstractButton.IconOnly
            text: "Choose a video file"
            QQC2.ToolTip.text: text
            QQC2.ToolTip.visible: hovered
            onClicked: fileDialog.open()
        }
    }

    RowLayout {
        enabled: !page.importing
        QQC2.TextField {
            id: importName
            Layout.preferredWidth: Kirigami.Units.gridUnit * 14
            placeholderText: "Story name (optional)"
        }
        QQC2.Button {
            text: !page.isLink(importSource.text) ? "Create story"
                : page.checkingLink ? "Checking…" : page.linkInfo ? "Download and analyze" : "Check link"
            icon.name: page.isLink(importSource.text) && !page.linkInfo ? "view-preview" : "run-build"
            enabled: page.validSource(importSource.text) && !page.checkingLink
            onClicked: page.primaryAction()
        }
    }

    QQC2.Label {
        visible: page.linkInfo !== null && !page.importing
        Layout.maximumWidth: Kirigami.Units.gridUnit * 22
        wrapMode: Text.WordWrap
        text: page.describeLink(page.linkInfo)
    }

    RowLayout {
        visible: page.importStage !== ""
        Layout.maximumWidth: Kirigami.Units.gridUnit * 22
        QQC2.ProgressBar {
            visible: page.importing
            Layout.preferredWidth: Kirigami.Units.gridUnit * 8
            from: 0; to: 1
            value: page.importFraction
        }
        Kirigami.Icon {
            visible: !page.importing
            implicitWidth: Kirigami.Units.iconSizes.small
            implicitHeight: implicitWidth
            source: page.importStage === "done" ? "dialog-ok" : page.importStage === "error" ? "dialog-error" : "dialog-cancel"
        }
        QQC2.Label {
            Layout.fillWidth: true
            wrapMode: Text.WordWrap
            text: page.importText
        }
        QQC2.Button {
            visible: page.importing
            text: "Cancel"
            icon.name: "dialog-cancel"
            enabled: page.importPid > 0
            onClicked: page.cancelImport()
        }
    }

    QQC2.Label {
        Layout.maximumWidth: Kirigami.Units.gridUnit * 22
        wrapMode: Text.WordWrap
        opacity: 0.7
        text: "Measures the video's brightness, colour, motion, zoom, rotation and symmetry and turns it "
            + "into a story. Links are checked first; after you confirm, a low-resolution copy (about 2 MB "
            + "per minute) is streamed with yt-dlp straight into the analysis, so nothing is saved. Analyzing "
            + "takes a few seconds per minute of video. Needs ffmpeg, and yt-dlp for links."
    }

    Item { Kirigami.FormData.isSection: true; Kirigami.FormData.label: "Flight" }

    Slider { id: fly; Kirigami.FormData.label: "Fly through:"; from: 0; to: 1; stepSize: 0.05 }
    Slider { id: flyPace; Kirigami.FormData.label: "Flight speed:"; from: 0.25; to: 3; stepSize: 0.05; suffix: "×" }

    Item { Kirigami.FormData.isSection: true; Kirigami.FormData.label: "Look" }

    // Same choices as the Windows and Linux apps (web/settings.html).
    QQC2.ComboBox {
        id: engineBox
        Kirigami.FormData.label: "Engine:"
        readonly property var ids: ["both", "classic", "flames"]
        model: ["Both: classic fractals and flames", "Classic fractals", "Fractal flames"]
        currentIndex: Math.max(0, ids.indexOf(page.cfg_Engine))
        onActivated: page.cfg_Engine = ids[currentIndex]
    }
    Slider { id: flameShare; Kirigami.FormData.label: "Share of flames:"; visible: engineBox.currentIndex === 0; from: 0; to: 1; stepSize: 0.05 }
    QQC2.ComboBox {
        Kirigami.FormData.label: "Classic style:"
        readonly property var ids: ["bold", "lace"]
        model: ["Bold: big graphic shapes, deep blacks", "Lace: dense glowing filaments"]
        currentIndex: Math.max(0, ids.indexOf(page.cfg_Style))
        onActivated: page.cfg_Style = ids[currentIndex]
    }
    Slider { id: brightness; Kirigami.FormData.label: "Brightness:"; from: 0.2; to: 1.8; stepSize: 0.05 }
    Slider { id: vignette; Kirigami.FormData.label: "Vignette:"; from: 0; to: 1; stepSize: 0.05 }

    Item { Kirigami.FormData.isSection: true; Kirigami.FormData.label: "Motion" }

    Slider { id: speed; Kirigami.FormData.label: "Speed:"; from: 0.1; to: 3; stepSize: 0.05; suffix: "×" }
    Slider { id: hold; Kirigami.FormData.label: "Hold each fractal:"; from: 0; to: 60; stepSize: 1; decimals: 0; suffix: " s" }
    Slider { id: morph; Kirigami.FormData.label: "Morph time:"; from: 1; to: 40; stepSize: 1; decimals: 0; suffix: " s" }
    Slider { id: trail; Kirigami.FormData.label: "Trails:"; from: 0; to: 0.95; stepSize: 0.01 }

    Item { Kirigami.FormData.isSection: true; Kirigami.FormData.label: "Performance" }

    Slider { id: scale; Kirigami.FormData.label: "Render resolution:"; from: 0.25; to: 1; stepSize: 0.05 }
    QQC2.SpinBox { id: fps; Kirigami.FormData.label: "Frame rate limit:"; from: 10; to: 60; stepSize: 5 }
    QQC2.CheckBox { id: pauseCovered; text: "Pause when a window covers the screen (games, maximised apps)" }
    QQC2.CheckBox { id: debug; text: "Debug overlay (FPS, timings, story values)" }

    QQC2.Label {
        Layout.maximumWidth: Kirigami.Units.gridUnit * 22
        wrapMode: Text.WordWrap
        opacity: 0.7
        text: "Lower the render resolution or frame rate if the GPU runs warm. These settings are shared with "
            + "the Fractal Dream tray app, if you run it."
    }
}
