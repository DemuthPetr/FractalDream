using System.Text.Json.Nodes;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;

namespace FractalDream;

/// <summary>Tray app: owns the per-monitor wallpaper windows, settings and pause logic. Mirrors linux/src/app.cpp.</summary>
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
    public readonly VideoServer Video = new();
    bool userPaused, locked;

    static long NowSec => DateTimeOffset.UtcNow.ToUnixTimeSeconds();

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
        Video.Changed += () =>
        {
            SendToPages();
            if (settingsWindow is { IsDisposed: false }) settingsWindow.PushState();
        };
        Video.SetSource((string)settings.Values["video"] ?? "", VideoHeight());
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

    // ---------- diagnostics (off by default: nothing is sampled unless debugging is on) ----------
    void UpdateDiagnostics()
    {
        if (!settings.Debug)
        {
            if (lastHostStats != null && settingsWindow is { IsDisposed: false }) settingsWindow.OnDiagnostics(GetDiagnostics());
            lastHostStats = null;
            return;
        }
        lastHostStats = diagnostics.Sample();
        foreach (var w in windows) w.SendHostStats(lastHostStats);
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
        ["app"] = $"Fractal Dream for Windows {typeof(App).Assembly.GetName().Version}",
        ["webview"] = "WebView2 " + env?.BrowserVersionString,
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
            await w.InitAsync(env, host, PageSettings());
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
                var work = Screen.FromRectangle(w.ScreenRect).WorkingArea;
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
    public JsonObject Settings => settings.Values;

    public JsonObject GetState() => new()
    {
        ["settings"] = PageSettings(),
        ["stories"] = new JsonArray(Stories.List().Select(s => (JsonNode)new JsonObject
        {
            ["id"] = s.Id, ["name"] = s.Name, ["description"] = s.Description,
        }).ToArray()),
        ["video"] = new JsonObject { ["status"] = Video.Status, ["error"] = Video.Error },
        ["startWithWindows"] = AppSettings.StartWithWindows,
        ["userStoriesDir"] = AppSettings.UserStoriesDir,
        ["screens"] = Screen.AllScreens.Length,
        ["platform"] = "windows",
    };

    public void ApplySettings(JsonObject incoming)
    {
        bool cdpBefore = settings.RemoteDebugging;
        if (!settings.Merge(incoming)) return;
        settings.Save();
        // The DevTools port is a browser start-up flag: switching it needs a fresh WebView2 environment.
        if (settings.RemoteDebugging != cdpBefore) { Restart(openSettings: settingsWindow is { IsDisposed: false }); return; }
        Video.SetSource((string)settings.Values["video"] ?? "", VideoHeight());
        SendToPages();
        UpdatePause();
    }

    /// <summary>What the pages get: the settings plus the URL the video server plays (or "").</summary>
    public JsonObject PageSettings()
    {
        var s = (JsonObject)settings.Values.DeepClone();
        s["videoSrc"] = Video.Url;
        return s;
    }

    void SendToPages()
    {
        var s = PageSettings();
        foreach (var w in windows) w.SendSettings(s);
        if (settingsWindow is { IsDisposed: false }) settingsWindow.OnPageSettings(s);
    }

    /// <summary>Stream quality for links: tallest screen × render scale, rounded up to a usual height.</summary>
    int VideoHeight()
    {
        int chosen = (int)AppSettings.Num(settings.Values["videoQuality"]);
        if (chosen > 0) return chosen;   // the user's choice (Video → Quality)
        int tallest = Screen.AllScreens.Max(s => s.Bounds.Height);
        double scale = Math.Clamp(AppSettings.Num(settings.Values["renderScale"], 0.6), 0.25, 1.0);
        int need = (int)Math.Round(tallest * scale);
        foreach (int h in new[] { 360, 480, 720, 1080, 1440 }) if (h >= need) return h;
        return 2160;
    }

    /// <summary>The preview shows what the wallpaper shows: span = the bounding box of all screens, else one screen.</summary>
    public static double PreviewAspect(string mode)
    {
        var r = mode == "span" ? Screen.AllScreens.Select(s => s.Bounds).Aggregate(Rectangle.Union) : Screen.PrimaryScreen.Bounds;
        return r.Height > 0 ? (double)r.Width / r.Height : 16.0 / 9.0;
    }

    public void SetVideo(string source)
    {
        var recent = new JsonArray();
        if (!string.IsNullOrEmpty(source)) recent.Add(source);
        foreach (var r in settings.Values["videoRecent"] as JsonArray ?? new JsonArray())
            if ((string)r != source && recent.Count < 10) recent.Add((string)r);
        var change = new JsonObject
        {
            ["video"] = source ?? "", ["videoRecent"] = recent, ["videoStart"] = NowSec, ["videoState"] = "playing", ["videoPos"] = 0.0,
        };
        // a mix of 0 shows nothing of the video, so a chosen video would look broken (as on Linux, ffca2e8)
        if (!string.IsNullOrEmpty(source) && AppSettings.Num(settings.Values["videoMix"], 0.5) <= 0) change["videoMix"] = 0.5;
        ApplySettings(change);
    }

    // ---- play / pause / stop: shared state, so every screen holds or plays the same frame ----
    public string VideoState => (string)settings.Values["videoState"] ?? "playing";

    /// <summary>Holds the video where it is (the frame stays in the mix).</summary>
    public void PauseVideo()
    {
        if (VideoState != "playing") return;
        ApplySettings(new JsonObject { ["videoState"] = "paused", ["videoPos"] = (double)(NowSec - (long)AppSettings.Num(settings.Values["videoStart"])) });
    }

    /// <summary>Plays on from where it was paused, or from the start after Stop.</summary>
    public void PlayVideo()
    {
        if (VideoState == "playing") return;
        double pos = VideoState == "paused" ? AppSettings.Num(settings.Values["videoPos"]) : 0;
        ApplySettings(new JsonObject { ["videoState"] = "playing", ["videoStart"] = NowSec - (long)Math.Round(pos) });
    }

    public void TogglePlayVideo() { if (VideoState == "playing") PauseVideo(); else PlayVideo(); }

    /// <summary>Stops and rewinds: fractals only until Play (the video stays selected, nothing more is streamed).</summary>
    public void StopVideo() => ApplySettings(new JsonObject { ["videoState"] = "stopped", ["videoPos"] = 0.0 });

    public static readonly int[] VideoQualities = { 0, 360, 480, 720, 1080, 1440, 2160 };
    public static string QualityLabel(int q) => q <= 0 ? "Auto" : q == 2160 ? "2160p (4K)" : $"{q}p";

    public void ClearVideoHistory() => ApplySettings(new JsonObject { ["videoRecent"] = new JsonArray() });

    public void RestartStory() => ApplySettings(new JsonObject { ["storyStart"] = NowSec });

    /// <summary>A setting, not a message: every page (screens and the settings preview) offsets its genomes by the same
    /// count, so they keep showing the same fractal.</summary>
    public void SkipFractal()
    {
        ApplySettings(new JsonObject { ["skip"] = (int)AppSettings.Num(settings.Values["skip"]) + 1 });
        if (settingsWindow is { IsDisposed: false }) settingsWindow.PushState();
    }

    public void StartTrip(string id) =>
        ApplySettings(new JsonObject { ["story"] = id, ["storyStart"] = NowSec, ["storyPace"] = 1.0 });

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
                ["storyStart"] = NowSec,
            });
            if (!settingsOpen) tray.ShowBalloonTip(5000, "Fractal Dream", "The story made from your video is playing now.", ToolTipIcon.Info);
        }
        else if (stage == "error" && !settingsOpen)
            tray.ShowBalloonTip(8000, "Fractal Dream – video import failed", (string)st["text"], ToolTipIcon.Warning);
        if (settingsOpen) settingsWindow.OnImportStatus(st, stage == "done");
    }

    public void ShowSettings()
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

    public static void OpenStoriesFolder()
    {
        Directory.CreateDirectory(AppSettings.UserStoriesDir);
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("explorer.exe", $"\"{AppSettings.UserStoriesDir}\"") { UseShellExecute = true });
    }

    // ---------- tray menu: every setting, like the Linux tray ----------
    void BuildMenu()
    {
        var m = tray.ContextMenuStrip;
        m.Items.Clear();
        var v = settings.Values;

        ToolStripMenuItem Item(string text, Action fn, bool? check = null)
        {
            var it = new ToolStripMenuItem(text, null, (_, _) => fn());
            if (check.HasValue) it.Checked = check.Value;
            return it;
        }
        // a choice between named values
        void Radio(ToolStripMenuItem menu, string key, params (string id, string label)[] items)
        {
            string cur = (string)v[key];
            foreach (var (id, label) in items)
                menu.DropDownItems.Add(Item(label, () => ApplySettings(new JsonObject { [key] = id }), cur == id));
        }
        // a numeric setting as presets (tray menus can't hold sliders); a value set elsewhere shows as "Custom"
        ToolStripMenuItem Number(ToolStripMenuItem parent, string title, string key, double[] presets, Func<double, string> fmt)
        {
            var menu = new ToolStripMenuItem(title);
            double cur = AppSettings.Num(v[key]);
            bool matched = false;
            foreach (double p in presets)
            {
                bool on = Math.Abs(cur - p) < 1e-3;
                matched |= on;
                menu.DropDownItems.Add(Item(fmt(p), () => ApplySettings(new JsonObject { [key] = p }), on));
            }
            if (!matched) menu.DropDownItems.Add(new ToolStripMenuItem("Custom: " + fmt(cur)) { Checked = true, Enabled = false });
            menu.Text = $"{title}  ({fmt(cur)})";
            parent.DropDownItems.Add(menu);
            return menu;
        }
        static string Pct(double x) => $"{Math.Round(x * 100)} %";
        static string Times(double x) => $"{x:0.##}×";
        static string Secs(double x) => $"{Math.Round(x)} s";

        m.Items.Add(new ToolStripMenuItem("Settings…", null, (_, _) => ShowSettings()) { Font = new Font(m.Font, FontStyle.Bold) });
        m.Items.Add(Item("Next fractal", SkipFractal));
        m.Items.Add(new ToolStripSeparator());

        // ---- story ----
        var story = new ToolStripMenuItem("Story");
        string cur = (string)v["story"] ?? "";
        string curName = "none";
        story.DropDownItems.Add(Item("None (free running)", () => ApplySettings(new JsonObject { ["story"] = "" }), cur == ""));
        foreach (var s in Stories.List())
        {
            string id = s.Id;
            var it = Item(s.Name, () => ApplySettings(new JsonObject { ["story"] = id, ["storyStart"] = NowSec }), cur == id);
            it.ToolTipText = s.Description;
            story.DropDownItems.Add(it);
            if (cur == id) curName = s.Name;
        }
        // trip simulator: a substance with the current trip's dose and length, or common and its usual length
        var trip = new ToolStripMenuItem("Trip simulator");
        bool onTrip = Trips.Parse(cur, out string tSub, out int tDose, out int tMin);
        if (onTrip) curName = "Trip: " + Trips.Label(cur);
        foreach (var t in Trips.Substances)
        {
            int minutes = onTrip && tSub == t.Id ? tMin : t.Minutes;
            string id = Trips.Id(t.Id, tDose, minutes);
            var it = Item(t.Name, () => StartTrip(id), onTrip && tSub == t.Id);
            it.ToolTipText = t.About;
            trip.DropDownItems.Add(it);
        }
        trip.DropDownItems.Add(new ToolStripSeparator());
        var dose = new ToolStripMenuItem($"Dose  ({Trips.Doses[tDose - 1]})") { Enabled = onTrip };
        for (int d = 1; d <= 4; d++)
        {
            int dd = d;
            dose.DropDownItems.Add(Item(Trips.Doses[d - 1], () =>
                ApplySettings(new JsonObject { ["story"] = Trips.Id(tSub, dd, tMin), ["storyStart"] = NowSec }), d == tDose));
        }
        trip.DropDownItems.Add(dose);
        trip.DropDownItems.Add(new ToolStripMenuItem("New trip", null, (_, _) => RestartStory()) { Enabled = onTrip });
        story.DropDownItems.Add(trip);
        story.Text = $"Story  ({curName})";
        story.DropDownItems.Add(new ToolStripSeparator());
        story.DropDownItems.Add(Item("Restart story", RestartStory));
        Number(story, "Story length", "storyPace", new[] { 0.5, 0.75, 1, 1.5, 2, 3, 4 }, Times);
        story.DropDownItems.Add(new ToolStripSeparator());
        story.DropDownItems.Add(Item("Make a story from a video…", ShowSettings));
        story.DropDownItems.Add(Item("Open my stories folder", OpenStoriesFolder));
        m.Items.Add(story);

        // ---- video ----
        string curVideo = (string)v["video"] ?? "";
        var videos = new List<string> { "" };
        if (curVideo != "") videos.Add(curVideo);
        foreach (var r in v["videoRecent"] as JsonArray ?? new JsonArray())
            if (!string.IsNullOrEmpty((string)r) && !videos.Contains((string)r)) videos.Add((string)r);
        var video = new ToolStripMenuItem(curVideo == "" ? "Video  (none)" : "Video  (playing)");
        foreach (var id in videos)
        {
            string label = id == "" ? "None (fractals only)" : VideoLabel(id);
            string vid = id;
            video.DropDownItems.Add(Item(label, () => SetVideo(vid), id == curVideo));
        }
        video.DropDownItems.Add(new ToolStripSeparator());
        string vstate = VideoState;
        video.DropDownItems.Add(new ToolStripMenuItem(vstate == "playing" ? "Pause" : "Play", null, (_, _) => TogglePlayVideo()) { Enabled = curVideo != "" });
        video.DropDownItems.Add(new ToolStripMenuItem("Stop", null, (_, _) => StopVideo()) { Enabled = curVideo != "" && vstate != "stopped" });
        if (curVideo != "" && vstate != "playing") video.Text = $"Video  ({vstate})";
        var quality = new ToolStripMenuItem("Quality");
        int q = (int)AppSettings.Num(v["videoQuality"]);
        foreach (int option in VideoQualities)
        {
            int o = option;
            quality.DropDownItems.Add(Item(QualityLabel(o), () => ApplySettings(new JsonObject { ["videoQuality"] = o }), q == o));
        }
        quality.Text = $"Quality  ({QualityLabel(q)})";
        quality.ToolTipText = "For links: the highest video resolution to stream. Auto = your tallest screen × render resolution.";
        video.DropDownItems.Add(quality);
        Number(video, "Video mix", "videoMix", new[] { 0.25, 0.5, 0.75, 1 }, x => x >= 1 ? "Video only" : Pct(x)).Enabled = curVideo != "";
        video.DropDownItems.Add(Item("Add a file or a link…", ShowSettings));
        video.DropDownItems.Add(new ToolStripMenuItem("Clear the history", null, (_, _) => ClearVideoHistory())
            { Enabled = videos.Count > (curVideo == "" ? 1 : 2) });
        m.Items.Add(video);

        // ---- flight ----
        var flight = new ToolStripMenuItem("Flight");
        Number(flight, "Fly through", "fly", new[] { 0, 0.25, 0.5, 0.75, 1 }, x => x > 0 ? Pct(x) : "Off");
        Number(flight, "Flight speed", "flyPace", new[] { 0.5, 0.75, 1, 1.5, 2, 3 }, Times);
        m.Items.Add(flight);

        // ---- motion ----
        var motion = new ToolStripMenuItem("Motion");
        Number(motion, "Speed", "speed", new[] { 0.25, 0.5, 0.75, 1, 1.5, 2, 3 }, Times);
        Number(motion, "Hold each fractal", "holdSeconds", new double[] { 0, 5, 12, 20, 30, 60 }, Secs);
        Number(motion, "Morph time", "morphSeconds", new double[] { 3, 8, 15, 25, 40 }, Secs);
        Number(motion, "Trails", "trail", new[] { 0, 0.3, 0.55, 0.75, 0.9 }, x => x > 0 ? Pct(x) : "Off");
        m.Items.Add(motion);

        // ---- look ----
        var look = new ToolStripMenuItem("Look");
        Radio(look, "engine", ("both", "Classic fractals and flames"), ("classic", "Classic fractals only"), ("flames", "Fractal flames only"),
            ("journey", "Journey: fly through 3D worlds"));
        look.DropDownItems.Add(new ToolStripSeparator());
        Radio(look, "style", ("varied", "Varied: many fractal families"), ("bold", "Bold: big shapes, deep blacks"), ("lace", "Lace: dense glowing filaments"));
        look.DropDownItems.Add(new ToolStripSeparator());
        Number(look, "Share of flames", "flameShare", new[] { 0.25, 0.5, 0.75 }, Pct).Enabled = (string)v["engine"] == "both";
        Number(look, "Brightness", "brightness", new[] { 0.6, 0.8, 1, 1.2, 1.5 }, Pct);
        Number(look, "Vignette", "vignette", new[] { 0, 0.25, 0.5, 0.75, 1 }, x => x > 0 ? Pct(x) : "Off");
        m.Items.Add(look);

        // ---- monitors ----
        var mode = new ToolStripMenuItem("Monitors");
        Radio(mode, "mode", ("span", "Span (one image across all)"), ("mirror", "Mirror (same on each)"), ("independent", "Independent (different on each)"));
        m.Items.Add(mode);

        // ---- performance ----
        var perf = new ToolStripMenuItem("Performance");
        Number(perf, "Render resolution", "renderScale", new[] { 0.25, 0.4, 0.6, 0.8, 1 }, Pct);
        Number(perf, "Frame rate limit", "fps", new double[] { 15, 24, 30, 45, 60 }, x => $"{Math.Round(x)} fps");
        perf.DropDownItems.Add(Item("Pause when a window covers the screen",
            () => ApplySettings(new JsonObject { ["pauseWhenCovered"] = !settings.PauseWhenCovered }), settings.PauseWhenCovered));
        m.Items.Add(perf);

        // ---- diagnostics ----
        var diag = new ToolStripMenuItem("Diagnostics");
        var overlay = Item("Debug overlay", () => ApplySettings(new JsonObject { ["debug"] = !settings.Debug }), settings.Debug);
        overlay.ToolTipText = "FPS, frame and GPU timings, CPU/GPU/RAM use, story values on every screen";
        diag.DropDownItems.Add(overlay);
        var remote = Item("Remote debugging (restarts)", () => ApplySettings(new JsonObject { ["remoteDebugging"] = !settings.RemoteDebugging }), settings.RemoteDebugging);
        remote.ToolTipText = "Developer tools for the wallpaper on 127.0.0.1:9333";
        diag.DropDownItems.Add(remote);
        m.Items.Add(diag);

        m.Items.Add(new ToolStripSeparator());
        m.Items.Add(Item("Pause", () => { userPaused = !userPaused; UpdatePause(); }, userPaused));
        m.Items.Add(Item("Start with Windows", () => AppSettings.StartWithWindows = !AppSettings.StartWithWindows, AppSettings.StartWithWindows));
        m.Items.Add(new ToolStripSeparator());
        m.Items.Add(Item("Exit", ExitThread));
    }

    public static string VideoLabel(string id) => id.StartsWith("file:") ? Path.GetFileName(id[5..]) : id.Length > 4 ? id[4..] : id;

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
