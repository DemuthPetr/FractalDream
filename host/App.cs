using System.Text.Json.Nodes;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;

namespace FractalDream;

/// <summary>Tray app: owns the per-monitor wallpaper windows, settings and pause logic.</summary>
sealed class App : ApplicationContext
{
    readonly AppSettings settings = AppSettings.Load();
    readonly NotifyIcon tray = new();
    readonly List<WallpaperWindow> windows = new();
    readonly System.Windows.Forms.Timer coverTimer = new() { Interval = 1000 };
    readonly System.Windows.Forms.Timer rebuildTimer = new() { Interval = 1500 };
    readonly System.Windows.Forms.Timer diagTimer = new() { Interval = 1000 };
    readonly Diagnostics diagnostics = new();
    JsonObject lastHostStats;
    readonly bool showSettingsOnStart;
    readonly MessageWindow messages;
    CoreWebView2Environment env;
    SettingsWindow settingsWindow;
    public readonly VideoImport Import = new();
    bool userPaused, locked;

    public App(bool showSettings = false)
    {
        showSettingsOnStart = showSettings;
        tray.Icon = LoadIcon();
        tray.Text = "Fractal Dream";
        tray.Visible = true;
        tray.ContextMenuStrip = new ContextMenuStrip();
        tray.ContextMenuStrip.Opening += (_, _) => BuildMenu();
        tray.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) ShowSettings(); };
        BuildMenu();

        coverTimer.Tick += (_, _) => UpdatePause();
        diagTimer.Tick += (_, _) => UpdateDiagnostics();
        rebuildTimer.Tick += async (_, _) => { rebuildTimer.Stop(); await RebuildAsync(); };
        SystemEvents.DisplaySettingsChanged += OnDisplayChanged;
        SystemEvents.SessionSwitch += OnSessionSwitch;
        // Explorer restart destroys the WorkerW: rebuild when the taskbar is recreated.
        messages = new MessageWindow(Native.RegisterWindowMessage("TaskbarCreated"), () => rebuildTimer.Start());

        Import.Status += OnImportStatus;
        _ = StartAsync();
    }

    async Task StartAsync()
    {
        try
        {
            env = await WebHost.CreateEnvironmentAsync(settings.RemoteDebugging);
        }
        catch (Exception ex)
        {
            MessageBox.Show("Fractal Dream needs the Microsoft Edge WebView2 Runtime.\n\n" + ex.Message, "Fractal Dream",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            ExitThread();
            return;
        }
        await RebuildAsync();
        coverTimer.Start();
        diagTimer.Start();
        if (showSettingsOnStart) ShowSettings();
    }

    // ---------- diagnostics ----------
    // Off by default: nothing is sampled unless the user turns debugging on.
    bool DiagnosticsWanted => settings.Debug;

    /// <summary>Every second while debugging is on: sample CPU/GPU/RAM and share it with the screens and Settings.</summary>
    void UpdateDiagnostics()
    {
        if (!DiagnosticsWanted)
        {
            if (lastHostStats != null && settingsWindow is { IsDisposed: false }) settingsWindow.OnDiagnostics(GetDiagnostics());
            lastHostStats = null;
            return;
        }
        lastHostStats = diagnostics.Sample();
        if (settings.Debug) foreach (var w in windows) w.SendHostStats(lastHostStats);
        if (settingsWindow is { IsDisposed: false }) settingsWindow.OnDiagnostics(GetDiagnostics());
    }

    public JsonObject GetDiagnostics() => new()
    {
        ["host"] = lastHostStats?.DeepClone(),
        ["screens"] = new JsonArray(windows.Select(w => (JsonNode)new JsonObject
        {
            ["screen"] = w.Index,
            ["bounds"] = $"{w.ScreenRect.X},{w.ScreenRect.Y} {w.ScreenRect.Width}×{w.ScreenRect.Height}",
            ["paused"] = w.Paused,
            ["stats"] = w.LastStats?.DeepClone(),
        }).ToArray()),
        ["app"] = $"Fractal Dream {typeof(App).Assembly.GetName().Version}",
        ["webview"] = env?.BrowserVersionString,
        ["os"] = System.Environment.OSVersion.VersionString,
        ["remoteDebugging"] = settings.RemoteDebugging ? $"http://127.0.0.1:{WebHost.DebugPort}" : null,
        ["userPaused"] = userPaused,
        ["locked"] = locked,
    };

    /// <summary>Starts a new instance (it waits for this one to exit) and quits.</summary>
    public void Restart(bool openSettings)
    {
        var psi = new System.Diagnostics.ProcessStartInfo(Application.ExecutablePath) { UseShellExecute = false };
        psi.ArgumentList.Add("--wait-for");
        psi.ArgumentList.Add(System.Environment.ProcessId.ToString());
        if (openSettings) psi.ArgumentList.Add("--settings");
        System.Diagnostics.Process.Start(psi);
        ExitThread();
    }

    async Task RebuildAsync()
    {
        foreach (var w in windows) { w.Close(); w.Dispose(); }
        windows.Clear();
        if (env == null) return;

        IntPtr host = Native.GetDesktopHost();
        var screens = Screen.AllScreens.OrderBy(s => s.Bounds.X).ThenBy(s => s.Bounds.Y).ToArray();
        var field = screens.Select(s => s.Bounds).Aggregate(Rectangle.Union);
        for (int i = 0; i < screens.Length; i++)
        {
            var w = new WallpaperWindow(screens[i].Bounds, field, i);
            windows.Add(w);
            await w.InitAsync(env, host, settings.Values);
        }
        UpdatePause();
    }

    void OnDisplayChanged(object sender, EventArgs e) { rebuildTimer.Stop(); rebuildTimer.Start(); }

    void OnSessionSwitch(object sender, SessionSwitchEventArgs e)
    {
        if (e.Reason is SessionSwitchReason.SessionLock or SessionSwitchReason.ConsoleDisconnect or SessionSwitchReason.RemoteDisconnect) locked = true;
        if (e.Reason is SessionSwitchReason.SessionUnlock or SessionSwitchReason.ConsoleConnect) locked = false;
        UpdatePause();
    }

    /// <summary>Pauses rendering on screens hidden by a maximised/fullscreen window (games etc.).</summary>
    void UpdatePause()
    {
        if (windows.Count == 0) return;
        List<Rectangle> covering = null;
        if (settings.PauseWhenCovered && !userPaused && !locked) covering = Native.CoveringWindowRects(IntPtr.Zero);
        foreach (var w in windows)
        {
            bool pause = userPaused || locked;
            if (!pause && covering != null)
            {
                var scr = Screen.FromRectangle(w.ScreenRect);
                var work = scr.WorkingArea;
                long need = (long)(work.Width * (long)work.Height * 0.92);
                foreach (var r in covering)
                {
                    var x = Rectangle.Intersect(r, w.ScreenRect);
                    if ((long)x.Width * x.Height >= need) { pause = true; break; }
                }
            }
            w.SetPaused(pause);
        }
        tray.Text = userPaused ? "Fractal Dream (paused)" : "Fractal Dream";
    }

    // ---------- settings ----------
    public JsonObject GetState() => new()
    {
        ["settings"] = settings.Values.DeepClone(),
        ["stories"] = new JsonArray(Stories.List().Select(s => (JsonNode)new JsonObject
        {
            ["id"] = s.Id, ["name"] = s.Name, ["description"] = s.Description,
        }).ToArray()),
        ["startWithWindows"] = AppSettings.StartWithWindows,
        ["userStoriesDir"] = AppSettings.UserStoriesDir,
        ["screens"] = Screen.AllScreens.Length,
    };

    public void ApplySettings(JsonObject incoming)
    {
        bool cdpBefore = settings.RemoteDebugging;
        if (!settings.Merge(incoming)) return;
        settings.Save();
        // The DevTools port is a browser start-up flag: switching it needs a fresh WebView2 environment.
        if (settings.RemoteDebugging != cdpBefore) { Restart(openSettings: settingsWindow is { IsDisposed: false }); return; }
        foreach (var w in windows) w.SendSettings(settings.Values);
        UpdatePause();
    }

    public void RestartStory() => ApplySettings(new JsonObject { ["storyStart"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds() });
    public void SkipFractal() { foreach (var w in windows) w.Skip(); }
    public CoreWebView2Environment Environment => env;

    /// <summary>A finished video import starts playing its new story right away.</summary>
    void OnImportStatus(JsonObject st)
    {
        string stage = (string)st["stage"];
        bool settingsOpen = settingsWindow is { IsDisposed: false };
        if (stage == "done")
        {
            ApplySettings(new JsonObject
            {
                ["story"] = "user:" + Path.GetFileNameWithoutExtension((string)st["text"]),
                ["storyStart"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
            });
            if (!settingsOpen) tray.ShowBalloonTip(5000, "Fractal Dream", "The story made from your video is playing now.", ToolTipIcon.Info);
        }
        else if (stage == "error" && !settingsOpen)
            tray.ShowBalloonTip(8000, "Fractal Dream – video import failed", (string)st["text"], ToolTipIcon.Warning);
        if (settingsOpen) settingsWindow.OnImportStatus(st, stage == "done");
    }

    void ShowSettings()
    {
        if (env == null) return;
        if (settingsWindow == null || settingsWindow.IsDisposed)
        {
            settingsWindow = new SettingsWindow(this);
            settingsWindow.Show();
        }
        else
        {
            if (settingsWindow.WindowState == FormWindowState.Minimized) settingsWindow.WindowState = FormWindowState.Normal;
            settingsWindow.Activate();
        }
    }

    // ---------- tray menu ----------
    void BuildMenu()
    {
        var m = tray.ContextMenuStrip;
        m.Items.Clear();
        m.Items.Add(new ToolStripMenuItem("Settings…", null, (_, _) => ShowSettings()) { Font = new Font(m.Font, FontStyle.Bold) });
        m.Items.Add("Next fractal", null, (_, _) => SkipFractal());

        var story = new ToolStripMenuItem("Story");
        string cur = (string)settings.Values["story"] ?? "";
        story.DropDownItems.Add(new ToolStripMenuItem("None (free running)", null, (_, _) => ApplySettings(new JsonObject { ["story"] = "" })) { Checked = cur == "" });
        foreach (var s in Stories.List())
        {
            string id = s.Id;
            story.DropDownItems.Add(new ToolStripMenuItem(s.Name, null, (_, _) => ApplySettings(new JsonObject
            {
                ["story"] = id, ["storyStart"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
            })) { Checked = cur == id, ToolTipText = s.Description });
        }
        story.DropDownItems.Add(new ToolStripSeparator());
        story.DropDownItems.Add("Restart story", null, (_, _) => RestartStory());
        m.Items.Add(story);

        var engine = new ToolStripMenuItem("Engine");
        string eng = (string)settings.Values["engine"] ?? "both";
        foreach (var (id, label) in new[] { ("both", "Both (classic and flames)"), ("classic", "Classic fractals"), ("flames", "Fractal flames") })
            engine.DropDownItems.Add(new ToolStripMenuItem(label, null, (_, _) => ApplySettings(new JsonObject { ["engine"] = id })) { Checked = eng == id });
        m.Items.Add(engine);

        var look = new ToolStripMenuItem("Look");   // which classic shader (same names as the Linux tray)
        string sty = (string)settings.Values["style"] ?? "bold";
        foreach (var (id, label) in new[] { ("bold", "Bold (big graphic shapes, deep blacks)"), ("lace", "Lace (dense glowing filaments)") })
            look.DropDownItems.Add(new ToolStripMenuItem(label, null, (_, _) => ApplySettings(new JsonObject { ["style"] = id })) { Checked = sty == id });
        m.Items.Add(look);

        var mode = new ToolStripMenuItem("Monitors");
        foreach (var (id, label) in new[] { ("span", "Span (one image across all)"), ("mirror", "Mirror (same on each)"), ("independent", "Independent (different on each)") })
            mode.DropDownItems.Add(new ToolStripMenuItem(label, null, (_, _) => ApplySettings(new JsonObject { ["mode"] = id })) { Checked = settings.Mode == id });
        m.Items.Add(mode);

        m.Items.Add(new ToolStripSeparator());
        m.Items.Add(new ToolStripMenuItem("Pause", null, (_, _) => { userPaused = !userPaused; UpdatePause(); }) { Checked = userPaused });
        m.Items.Add(new ToolStripMenuItem("Pause when a window covers the screen", null, (_, _) =>
            ApplySettings(new JsonObject { ["pauseWhenCovered"] = !settings.PauseWhenCovered })) { Checked = settings.PauseWhenCovered });
        m.Items.Add(new ToolStripMenuItem("Start with Windows", null, (_, _) => AppSettings.StartWithWindows = !AppSettings.StartWithWindows)
            { Checked = AppSettings.StartWithWindows });
        m.Items.Add(new ToolStripMenuItem("Debug overlay", null, (_, _) => ApplySettings(new JsonObject { ["debug"] = !settings.Debug }))
            { Checked = settings.Debug, ToolTipText = "FPS, frame and GPU timings, CPU/GPU/RAM use, story values on every screen" });
        m.Items.Add(new ToolStripSeparator());
        m.Items.Add("Exit", null, (_, _) => ExitThread());
    }

    static Icon LoadIcon()
    {
        using var s = typeof(App).Assembly.GetManifestResourceStream("FractalDream.icon.ico");
        return s != null ? new Icon(s) : SystemIcons.Application;
    }

    protected override void ExitThreadCore()
    {
        coverTimer.Stop();
        diagTimer.Stop();
        Import.Kill();
        SystemEvents.DisplaySettingsChanged -= OnDisplayChanged;
        SystemEvents.SessionSwitch -= OnSessionSwitch;
        settingsWindow?.Close();
        foreach (var w in windows) { w.Close(); w.Dispose(); }
        windows.Clear();
        tray.Visible = false;
        tray.Dispose();
        messages.DestroyHandle();
        Native.RefreshStaticWallpaper();
        base.ExitThreadCore();
    }

    /// <summary>Hidden window that listens for one registered broadcast message.</summary>
    sealed class MessageWindow : NativeWindow
    {
        readonly uint msg; readonly Action onMsg;
        public MessageWindow(uint msg, Action onMsg) { this.msg = msg; this.onMsg = onMsg; CreateHandle(new CreateParams()); }
        protected override void WndProc(ref Message m)
        {
            if ((uint)m.Msg == msg) onMsg();
            base.WndProc(ref m);
        }
    }
}
