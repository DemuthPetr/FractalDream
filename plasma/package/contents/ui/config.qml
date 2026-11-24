import QtQuick
import QtQuick.Controls as QQC2
import QtQuick.Layouts
import org.kde.kirigami as Kirigami
import org.kde.plasma.plasma5support as P5Support

// Fractal Dream is set up from its tray app (taskbar menu and its Settings window); the wallpaper follows
// those settings through ~/.config/fractaldreamrc. This page only points there.
ColumnLayout {
    id: page
    spacing: Kirigami.Units.largeSpacing

    property bool trayInstalled: true

    P5Support.DataSource {
        id: runner
        engine: "executable"
        onNewData: (source, data) => {
            if (source.indexOf("command -v") === 0)
                page.trayInstalled = String(data.stdout).trim() !== ""
            disconnectSource(source)
        }
        Component.onCompleted: connectSource("command -v fractaldream || ls \"$HOME/.local/bin/fractaldream\" 2>/dev/null")
    }

    QQC2.Label {
        Layout.fillWidth: true
        Layout.maximumWidth: Kirigami.Units.gridUnit * 26
        wrapMode: Text.WordWrap
        text: page.trayInstalled
            ? "Fractal Dream is set up from its icon in the system tray: right-click it for stories, flight, look, "
              + "monitors and more, or open its Settings window. This wallpaper follows those settings on every screen."
            : "Fractal Dream is set up from its tray app, which isn't installed. Build and install it from the "
              + "FractalDream repository (linux/), then right-click its tray icon."
    }

    QQC2.Button {
        visible: page.trayInstalled
        text: "Open Fractal Dream settings"
        icon.name: "configure"
        // a second start of the tray app opens the running one's settings (or starts it)
        onClicked: runner.connectSource("setsid fractaldream --settings >/dev/null 2>&1 || setsid \"$HOME/.local/bin/fractaldream\" --settings >/dev/null 2>&1 &")
    }

    Item { Layout.fillHeight: true }
}
