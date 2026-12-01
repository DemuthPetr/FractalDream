import QtQuick
import QtQuick.Window
import QtCore
import QtWebEngine
import QtWebChannel
import org.kde.plasma.plasmoid
import org.kde.plasma.plasma5support as P5Support
import org.kde.taskmanager as TaskManager
import org.kde.kwindowsystem

// Fractal Dream for Plasma: the shared web renderer (contents/web, the same files as the Windows and
// Linux apps) in a WebEngineView, one per screen. Plasma keeps a separate config per screen, so every
// setting is mirrored through one shared file (~/.config/fractaldreamrc), which the tray app also uses.
WallpaperItem {
    id: root

    // ---------- settings shared across screens (and with the tray app) ----------
    readonly property var sharedKeys: ["MultiMonitor", "Speed", "HoldSeconds", "MorphSeconds", "Brightness",
                                       "RenderScale", "Trail", "Fps", "Story", "StoryStart", "StoryPace",
                                       "Vignette", "Engine", "FlameShare", "Style", "Debug", "PauseWhenCovered", "Skip",
                                       "Fly", "FlyPace", "Paused", "VideoSrc", "VideoMix", "VideoStart", "LevelSeconds",
                                       "VideoState", "VideoPos"]
    readonly property var stringKeys: ["Story", "Engine", "Style", "VideoSrc", "VideoState"]
    readonly property var boolKeys: ["Debug", "PauseWhenCovered", "Paused"]
    property bool applyingShared: false
    property string seenStamp: ""

    Settings {
        id: shared
        location: StandardPaths.writableLocation(StandardPaths.GenericConfigLocation) + "/fractaldreamrc"
        category: "General"
    }

    function publish(keys) {
        for (var i = 0; i < keys.length; ++i)
            shared.setValue(keys[i], root.configuration[keys[i]])
        seenStamp = String(Date.now()) + "-" + Math.random()
        shared.setValue("Stamp", seenStamp)
        shared.sync()
    }

    function pullShared() {
        shared.sync()
        var stamp = String(shared.value("Stamp", ""))
        if (stamp === "" || stamp === seenStamp)
            return
        seenStamp = stamp
        applyingShared = true
        for (var i = 0; i < sharedKeys.length; ++i) {
            var key = sharedKeys[i]
            var v = shared.value(key, undefined)
            if (v === undefined)
                continue
            if (stringKeys.indexOf(key) >= 0)
                v = String(v)
            else if (boolKeys.indexOf(key) >= 0)
                v = v === true || String(v) === "true"
            else
                v = Number(v)
            if (v !== root.configuration[key])
                root.configuration[key] = v
        }
        if (typeof root.configuration.writeConfig === "function")
            root.configuration.writeConfig()
        applyingShared = false
    }

    Connections {
        target: root.configuration
        function onValueChanged(key, value) {
            if (!root.applyingShared && root.sharedKeys.indexOf(key) >= 0)
                root.publish([key])
            root.sendSettings()
            if (key === "Story")
                root.loadStory()
        }
    }

    Component.onCompleted: {
        // Stories used to be stored as file URLs; they are ids now (builtin:<file> / user:<file>).
        var st = String(root.configuration.Story || "")
        if (st.indexOf("file://") === 0) {
            var base = decodeURIComponent(st.replace(/^.*\//, "").replace(/\.(json|qml)$/, ""))
            root.configuration.Story = (st.indexOf("/fractaldream/stories/") >= 0 ? "user:" : "builtin:") + base
        }
        shared.sync()
        if (String(shared.value("Stamp", "")) === "")
            publish(sharedKeys)   // first run: seed from this screen
        else
            pullShared()
    }

    Timer {
        interval: 1500
        repeat: true
        running: true
        onTriggered: root.pullShared()
    }

    // Settings in the shape the page expects (the same keys as on Windows / the Linux tray app).
    function pageSettings() {
        var c = root.configuration
        return {
            mode: ["span", "mirror", "independent"][c.MultiMonitor] || "span",
            speed: c.Speed, holdSeconds: c.HoldSeconds, morphSeconds: c.MorphSeconds,
            brightness: c.Brightness, renderScale: c.RenderScale, trail: c.Trail, fps: c.Fps,
            story: String(c.Story || ""), storyStart: c.StoryStart, storyPace: c.StoryPace,
            vignette: c.Vignette, engine: String(c.Engine || "both"), flameShare: c.FlameShare,
            style: String(c.Style || "varied"), debug: !!c.Debug,
            fly: Number(c.Fly) || 0, flyPace: Number(c.FlyPace) || 1, skip: Number(c.Skip) || 0,
            levelSeconds: Number(c.LevelSeconds) || 90,
            videoSrc: String(c.VideoSrc || ""), videoMix: Number(c.VideoMix), videoStart: Number(c.VideoStart) || 0,
            videoState: String(c.VideoState || "playing"), videoPos: Number(c.VideoPos) || 0,
        }
    }

    // ---------- page bridge (web/bridge.js: Qt WebChannel object "host") ----------
    property bool pageReady: false

    QtObject {
        id: bridge
        WebChannel.id: "host"
        signal toPage(string json)
        function fromPage(json) {
            var m = null
            try { m = JSON.parse(json) } catch (e) { return }
            if (m.type === "ready") {
                root.pageReady = true
                root.sendSettings()
                root.loadStory()
                root.post({ type: "pause", value: root.paused })
            }
        }
    }

    WebChannel {
        id: channel
        registeredObjects: [bridge]
    }

    function post(msg) {
        if (pageReady)
            bridge.toPage(JSON.stringify(msg))
    }

    function sendSettings() { post({ type: "settings", settings: pageSettings() }) }

    // The page is loaded from file://, where fetch() is blocked: hand it the story's JSON instead.
    readonly property string userStoryDir: StandardPaths.writableLocation(StandardPaths.GenericDataLocation) + "/fractaldream/stories"
    property string storyCommand: ""

    function localPath(url) { return decodeURIComponent(String(url).replace(/^file:\/\//, "")) }
    function shq(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'" }

    function loadStory() {
        var id = String(root.configuration.Story || "")
        var m = id.match(/^(builtin|user):(.+)$/)
        if (!m || !pageReady)
            return
        var file = m[1] === "builtin" ? localPath(Qt.resolvedUrl("../web/stories/" + m[2] + ".json"))
                                      : localPath(userStoryDir) + "/" + m[2] + ".json"
        storyCommand = "cat " + shq(file)
        reader.connectSource(storyCommand)
    }

    P5Support.DataSource {
        id: reader
        engine: "executable"
        onNewData: (source, data) => {
            disconnectSource(source)
            if (source !== root.storyCommand || data["exit code"] !== 0)
                return
            var story = null
            try { story = JSON.parse(String(data.stdout)) } catch (e) { story = null }
            if (story && Array.isArray(story.phases))
                root.post({ type: "storyData", id: String(root.configuration.Story), story: story })
        }
    }

    // ---------- span geometry: this screen's slice of the bounding box of all screens ----------
    readonly property rect desktopRect: {
        var s = Qt.application.screens
        var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
        for (var i = 0; i < s.length; ++i) {
            x0 = Math.min(x0, s[i].virtualX); y0 = Math.min(y0, s[i].virtualY)
            x1 = Math.max(x1, s[i].virtualX + s[i].width); y1 = Math.max(y1, s[i].virtualY + s[i].height)
        }
        return s.length ? Qt.rect(x0, y0, x1 - x0, y1 - y0) : Qt.rect(0, 0, 1, 1)
    }
    readonly property int screenIndex: {
        var s = Qt.application.screens
        for (var i = 0; i < s.length; ++i)
            if (s[i].name === Screen.name)
                return i
        return 0
    }
    readonly property string query: {
        var d = desktopRect
        if (d.width <= 0 || d.height <= 0)
            return "screen=" + screenIndex
        return "vr=" + [(Screen.virtualX - d.x) / d.width, (Screen.virtualY - d.y) / d.height,
                        Screen.width / d.width, Screen.height / d.height].join(",")
            + "&aspect=" + (d.width / d.height) + "&screen=" + screenIndex
    }

    // ---------- pause when a maximised or fullscreen window covers this screen ----------
    TaskManager.VirtualDesktopInfo { id: desktops }
    TaskManager.ActivityInfo { id: activities }
    TaskManager.TasksModel {
        id: tasks
        filterByScreen: true
        screenGeometry: Qt.rect(Screen.virtualX, Screen.virtualY, Screen.width, Screen.height)
        filterByVirtualDesktop: true
        virtualDesktop: desktops.currentDesktop
        filterByActivity: true
        activity: activities.currentActivity
        filterMinimized: true
    }
    property bool paused: false
    onPausedChanged: post({ type: "pause", value: paused })

    Timer {
        interval: 1000
        repeat: true
        running: true
        onTriggered: {
            var covered = false
            // Show Desktop hides windows without minimising them: the desktop is visible then.
            if (root.configuration.PauseWhenCovered && !KWindowSystem.showingDesktop) {
                for (var i = 0; i < tasks.count && !covered; ++i) {
                    var idx = tasks.index(i, 0)
                    covered = tasks.data(idx, TaskManager.AbstractTasksModel.IsFullScreen) === true
                           || tasks.data(idx, TaskManager.AbstractTasksModel.IsMaximized) === true
                }
            }
            root.paused = covered || !!root.configuration.Paused   // tray app's Pause
        }
    }

    Rectangle { anchors.fill: parent; color: "black" }

    WebEngineView {
        id: web
        anchors.fill: parent
        backgroundColor: "black"
        url: Qt.resolvedUrl("../web/index.html") + "?" + root.query
        webChannel: channel
        // qwebchannel.js (from Qt WebChannel) must run before the page's bridge.js
        userScripts.collection: [{
            name: "qwebchannel",
            sourceUrl: "qrc:///qtwebchannel/qwebchannel.js",
            injectionPoint: WebEngineScript.DocumentCreation,
            worldId: WebEngineScript.MainWorld,
        }]
        settings.localContentCanAccessFileUrls: true
        // the video comes from the tray app's server on 127.0.0.1; file:// pages may not load http:// otherwise
        settings.localContentCanAccessRemoteUrls: true
        settings.focusOnNavigationEnabled: false
        settings.showScrollBars: false
        onUrlChanged: root.pageReady = false
        onContextMenuRequested: (request) => request.accepted = true
    }
}
