using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.WinForms;

namespace FractalDream;

/// <summary>
/// Native settings window (no HTML settings page). Same options as the Linux dialog
/// (linux/src/settingswindow.cpp). The right side is a live preview: the wallpaper renderer itself
/// (index.html?preview=1), letterboxed to the wallpaper's shape.
/// </summary>
sealed class SettingsWindow : Form
{
    readonly App app;
    JsonObject s = new();          // current settings as shown (page settings incl. videoSrc)
    JsonObject lastDiag = new();
    bool updating, previewReady;

    readonly TableLayoutPanel table = new() { ColumnCount = 2, Dock = DockStyle.Top, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Padding = new Padding(12, 4, 16, 16) };
    readonly Panel scroll = new() { Dock = DockStyle.Fill, AutoScroll = true };
    readonly List<Label> notes = new();
    readonly Dictionary<string, (TrackBar bar, Label value, double from, double step, Func<double, string> fmt)> sliders = new();
    readonly Dictionary<string, List<RadioButton>> radios = new();

    readonly WebView2 preview = new() { DefaultBackgroundColor = Color.Black };
    readonly AspectBox previewBox;

    ComboBox story, tripSubstance, tripDose, tripLength, videoPick, videoQuality;
    Button videoPlay, videoStop;
    Label storyDesc, tripAbout, videoStatus, confirmText, importText, toolsNote, diagHost, cdpNote;
    TextBox videoLink, importSrc, importName;
    Button importMake, importCancel, copyReport;
    Panel confirm;
    ProgressBar importBar;
    Control flameShareRow, levelRow;
    CheckBox pauseCovered, debug, remote, startWithWindows;
    ListView diagTable;

    static string Pct(double v) => $"{Math.Round(v * 100)} %";
    static string Times(double v) => $"{v:0.00}×";
    static string Secs(double v) => $"{Math.Round(v)} s";
    static long NowSec => DateTimeOffset.UtcNow.ToUnixTimeSeconds();

    public SettingsWindow(App app)
    {
        this.app = app;
        Text = "Fractal Dream – Settings";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(1280, 820);
        MinimumSize = new Size(900, 560);
        Font = new Font("Segoe UI", 9f);

        table.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 150));
        table.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        BuildForm();
        scroll.Controls.Add(table);
        scroll.Resize += (_, _) => WrapNotes();

        previewBox = new AspectBox(preview) { Dock = DockStyle.Fill };
        var split = new SplitContainer { Dock = DockStyle.Fill, FixedPanel = FixedPanel.None };
        split.Panel1.Controls.Add(scroll);
        split.Panel2.Controls.Add(previewBox);
        Controls.Add(split);
        Load += async (_, _) =>
        {
            split.SplitterDistance = Math.Max(560, ClientSize.Width / 2);
            WrapNotes();
            PushState();
            if (app.Import.Last is JsonObject last) OnImportStatus(last, false);
            _ = CheckTools();
            // live preview: the renderer itself, fed this window's settings
            await preview.EnsureCoreWebView2Async(app.Environment);
            WebHost.Configure(preview.CoreWebView2, devTools: false);
            preview.CoreWebView2.WebMessageReceived += (_, e) =>
            {
                if (JsonNode.Parse(e.WebMessageAsJson) is JsonObject m && (string)m["type"] == "ready") { previewReady = true; SendPreview(); }
            };
            preview.CoreWebView2.Navigate($"https://{WebHost.AppHost}/index.html?preview=1");
        };
    }

    // ---------- layout helpers ----------
    void Section(string title)
    {
        var l = new Label { Text = title, Font = new Font(Font, FontStyle.Bold), AutoSize = true, Margin = new Padding(0, 16, 0, 4) };
        table.Controls.Add(l);
        table.SetColumnSpan(l, 2);
    }

    void Row(string label, Control c)
    {
        c.Dock = DockStyle.Fill;
        c.Margin = new Padding(3, 3, 3, 3);
        if (label == null)
        {
            table.Controls.Add(c);
            table.SetColumnSpan(c, 2);
            return;
        }
        table.Controls.Add(new Label { Text = label, AutoSize = true, Anchor = AnchorStyles.Left, Margin = new Padding(3, 8, 3, 3) });
        table.Controls.Add(c);
    }

    Label Note(string text = "")
    {
        var l = new Label { Text = text, AutoSize = true, ForeColor = SystemColors.GrayText, Margin = new Padding(3, 2, 3, 4) };
        notes.Add(l);
        return l;
    }

    void WrapNotes()
    {
        int w = Math.Max(200, scroll.ClientSize.Width - 60);
        foreach (var l in notes) l.MaximumSize = new Size(w, 0);
        if (confirmText != null) confirmText.MaximumSize = new Size(w - 20, 0);
        if (importText != null) importText.MaximumSize = new Size(w - 120, 0);
    }

    static FlowLayoutPanel Buttons(params Control[] items)
    {
        var f = new FlowLayoutPanel { AutoSize = true, WrapContents = true, Margin = new Padding(0) };
        f.Controls.AddRange(items);
        return f;
    }

    static Button Btn(string text, Action fn)
    {
        var b = new Button { Text = text, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Padding = new Padding(6, 1, 6, 1) };
        b.Click += (_, _) => fn();
        return b;
    }

    Control Slider(string key, double from, double to, double step, Func<double, string> fmt)
    {
        var p = new TableLayoutPanel { ColumnCount = 2, AutoSize = true, Height = 34, Margin = new Padding(0) };
        p.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        p.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 80));
        var bar = new TrackBar { Minimum = 0, Maximum = (int)Math.Round((to - from) / step), TickStyle = TickStyle.None, Dock = DockStyle.Fill, AutoSize = false, Height = 28 };
        var value = new Label { AutoSize = false, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleRight };
        p.Controls.Add(bar, 0, 0);
        p.Controls.Add(value, 1, 0);
        sliders[key] = (bar, value, from, step, fmt);
        bar.ValueChanged += (_, _) =>
        {
            double val = Math.Round((from + bar.Value * step) * 1000) / 1000;
            value.Text = fmt(val);
            if (!updating) Change(new JsonObject { [key] = val });
        };
        return p;
    }

    Control Radios(string key, params (string id, string label)[] items)
    {
        var f = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, WrapContents = false, Margin = new Padding(0) };
        var list = new List<RadioButton>();
        foreach (var (id, label) in items)
        {
            var r = new RadioButton { Text = label, Tag = id, AutoSize = true, Margin = new Padding(3, 2, 3, 2) };
            r.CheckedChanged += (_, _) =>
            {
                if (updating || !r.Checked) return;
                Change(new JsonObject { [key] = id });
                Render();
            };
            list.Add(r);
            f.Controls.Add(r);
        }
        radios[key] = list;
        return f;
    }

    static ComboBox Combo() => new() { DropDownStyle = ComboBoxStyle.DropDownList, IntegralHeight = false, MaxDropDownItems = 20 };

    record Item(string Text, object Value) { public override string ToString() => Text; }

    // ---------- the form ----------
    void BuildForm()
    {
        table.SuspendLayout();

        // ---- story ----
        Section("Story");
        story = Combo();
        story.SelectionChangeCommitted += (_, _) =>
        {
            Change(new JsonObject { ["story"] = (string)((Item)story.SelectedItem).Value, ["storyStart"] = NowSec });
            Render();
        };
        Row(null, story);
        Row(null, storyDesc = Note());
        Row("Story length", Slider("storyPace", 0.25, 4, 0.05, Times));
        Row(null, Buttons(Btn("Restart story", app.RestartStory), Btn("Next fractal", app.SkipFractal), Btn("Open my stories folder", App.OpenStoriesFolder)));

        // ---- trip simulator ----
        Section("Trip simulator");
        tripSubstance = Combo();
        foreach (var t in Trips.Substances) tripSubstance.Items.Add(new Item(t.Name, t.Id));
        tripDose = Combo();
        foreach (var d in Trips.Doses) tripDose.Items.Add(new Item(char.ToUpper(d[0]) + d[1..], d));
        tripDose.SelectedIndex = 1;
        tripLength = Combo();
        foreach (int min in Trips.Lengths) tripLength.Items.Add(new Item(Trips.LengthLabel(min), min));
        tripAbout = Note();
        tripSubstance.SelectionChangeCommitted += (_, _) =>
        {
            var t = Trips.Substances[tripSubstance.SelectedIndex];   // each substance has its own usual length (DMT is short)
            SelectLength(t.Minutes);
            tripAbout.Text = t.About;
        };
        tripSubstance.SelectedIndex = 0;
        SelectLength(Trips.Substances[0].Minutes);
        tripAbout.Text = Trips.Substances[0].About;
        Row("Substance", tripSubstance);
        Row("Dose", tripDose);
        Row("Length", tripLength);
        Row(null, tripAbout);
        Row(null, Buttons(Btn("Start trip", () =>
        {
            app.StartTrip(Trips.Id(Trips.Substances[tripSubstance.SelectedIndex].Id, tripDose.SelectedIndex + 1, (int)((Item)tripLength.SelectedItem).Value));
            PushState();
        })));
        Row(null, Note("A visual simulation from the effects people describe: onset, waves, a peak with its own events, " +
                       "comedown and afterglow. Every start is a new random trip. Restart story starts another one."));

        // ---- video ----
        Section("Video");
        videoPick = Combo();
        videoPick.SelectionChangeCommitted += (_, _) =>
        {
            string id = (string)((Item)videoPick.SelectedItem).Value;
            if (id == "?clear") { app.ClearVideoHistory(); PushState(); return; }
            if (id == "?file")
            {
                using var dlg = new OpenFileDialog { Title = "Choose a video", Filter = "Videos|*.mp4;*.webm;*.mkv;*.mov;*.m4v;*.ogv|All files|*.*" };
                if (dlg.ShowDialog(this) == DialogResult.OK) app.SetVideo("file:" + dlg.FileName);
                PushState();
                return;
            }
            app.SetVideo(id);
            PushState();
        };
        Row(null, videoPick);
        videoLink = new TextBox { PlaceholderText = "YouTube link to stream" };
        void PlayLink()
        {
            string link = videoLink.Text.Trim();
            if (link.Length == 0) return;
            app.SetVideo("url:" + (link.Contains("://") ? link : "https://" + link));
            videoLink.Clear();
            PushState();
        }
        videoLink.KeyDown += (_, e) => { if (e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; PlayLink(); } };
        var linkRow = new TableLayoutPanel { ColumnCount = 2, AutoSize = true, Margin = new Padding(0) };
        linkRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        linkRow.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        videoLink.Dock = DockStyle.Fill;
        linkRow.Controls.Add(videoLink, 0, 0);
        linkRow.Controls.Add(Btn("Play link", PlayLink), 1, 0);
        Row(null, linkRow);
        Row(null, videoStatus = Note());
        videoPlay = Btn("Pause", () => { app.TogglePlayVideo(); PushState(); });
        videoStop = Btn("Stop", () => { app.StopVideo(); PushState(); });
        videoQuality = Combo();
        videoQuality.Width = 130;
        foreach (int q in App.VideoQualities) videoQuality.Items.Add(new Item(App.QualityLabel(q), q));
        videoQuality.SelectionChangeCommitted += (_, _) => Change(new JsonObject { ["videoQuality"] = (int)((Item)videoQuality.SelectedItem).Value });
        var qualityLabel = new Label { Text = "Quality", AutoSize = true, Margin = new Padding(16, 8, 3, 3) };
        Row(null, Buttons(videoPlay, videoStop, qualityLabel, videoQuality));
        Row("Video mix", Slider("videoMix", 0, 1, 0.05, v => v <= 0 ? "fractals" : v >= 1 ? "video" : Pct(v)));
        Row(null, Note("Plays a video inside the wallpaper, silent and looping, in step on every screen. Trails, flight " +
                       "and colour run over it; in the middle both are blended. Stories can change the mix. Links are " +
                       "streamed with yt-dlp while they play, nothing is saved."));

        // ---- story from a video ----
        Section("Story from a video");
        Row(null, Note("Turn a video, such as a trip simulation from YouTube or a file of your own, into a story. " +
                       "Its motion, flight, zoom, spin, colour, symmetry, flashes and darkness drive the effects."));
        importSrc = new TextBox { PlaceholderText = "YouTube link or video file", Dock = DockStyle.Fill };
        importSrc.KeyDown += (_, e) => { if (e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; MakeStory(); } };
        var srcRow = new TableLayoutPanel { ColumnCount = 2, AutoSize = true, Margin = new Padding(0) };
        srcRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        srcRow.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        srcRow.Controls.Add(importSrc, 0, 0);
        srcRow.Controls.Add(Btn("Browse…", () =>
        {
            using var dlg = new OpenFileDialog { Title = "Choose a video", Filter = "Videos|*.mp4;*.mkv;*.webm;*.mov;*.avi;*.m4v;*.wmv;*.mpg;*.mpeg;*.gif|All files|*.*" };
            if (dlg.ShowDialog(this) == DialogResult.OK) importSrc.Text = dlg.FileName;
        }), 1, 0);
        Row(null, srcRow);
        Row(null, importName = new TextBox { PlaceholderText = "Story name (optional, default: video title)" });
        Row(null, Buttons(importMake = Btn("Make story", MakeStory)));
        // ask before downloading: title, source and size first
        confirm = new Panel { AutoSize = true, BorderStyle = BorderStyle.FixedSingle, Padding = new Padding(6), Visible = false };
        var cflow = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, Dock = DockStyle.Fill, WrapContents = false };
        confirmText = new Label { AutoSize = true };
        cflow.Controls.Add(confirmText);
        cflow.Controls.Add(Buttons(Btn("Download and analyze", StartImport), Btn("Cancel", () => { confirm.Visible = false; ImportShow("", -1, false, false); })));
        confirm.Controls.Add(cflow);
        Row(null, confirm);
        Row(null, importBar = new ProgressBar { Maximum = 1000, Height = 14, Visible = false });
        var statusRow = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(0) };
        importText = new Label { AutoSize = true, Visible = false, Margin = new Padding(3, 6, 3, 3) };
        importCancel = Btn("Cancel", () => { app.Import.Cancel(); ImportShow("Cancelling…", -1, false, true); });
        importCancel.Visible = false;
        statusRow.Controls.Add(importText);
        statusRow.Controls.Add(importCancel);
        Row(null, statusRow);
        Row(null, toolsNote = Note());
        toolsNote.Visible = false;

        // ---- flight ----
        Section("Flight");
        Row("Fly through", Slider("fly", 0, 1, 0.05, v => v > 0 ? Pct(v) : "off"));
        Row("Flight speed", Slider("flyPace", 0.25, 3, 0.05, Times));
        Row(null, Note("Layers of the image come towards you and pass by, so you fly through it instead of watching it. " +
                       "Stories can fly on their own (with surges and banking); this sets it when they don't."));

        // ---- motion ----
        Section("Motion");
        Row("Speed", Slider("speed", 0.1, 3, 0.05, Times));
        Row("Hold each fractal", Slider("holdSeconds", 0, 60, 1, Secs));
        Row("Morph time", Slider("morphSeconds", 1, 40, 1, Secs));
        Row("Trails", Slider("trail", 0, 0.95, 0.01, Pct));

        // ---- look ----
        Section("Look");
        Row("Engine", Radios("engine", ("both", "Both, alternating"), ("classic", "Classic fractals"), ("flames", "Fractal flames"),
                                   ("journey", "Journey: fly through 3D worlds, level after level")));
        flameShareRow = Slider("flameShare", 0, 1, 0.05, Pct);
        Row("Share of flames", flameShareRow);
        levelRow = Slider("levelSeconds", 30, 300, 10, Secs);
        Row("Journey level length", levelRow);
        Row("Classic style", Radios("style", ("varied", "Varied: Julia, Newton, Mandelbox, Kleinian, liquid, bold and lace"),
                                             ("bold", "Bold: big shapes, deep blacks"), ("lace", "Lace: dense glowing filaments")));
        Row("Brightness", Slider("brightness", 0.2, 1.8, 0.05, Pct));
        Row("Vignette", Slider("vignette", 0, 1, 0.05, Pct));

        // ---- performance ----
        Section("Performance");
        Row("Render resolution", Slider("renderScale", 0.25, 1, 0.05, Pct));
        Row("Frame rate limit", Slider("fps", 10, 60, 5, v => $"{Math.Round(v)}"));
        pauseCovered = new CheckBox { Text = "Pause when a window covers the screen (games, maximised apps)", AutoSize = true };
        pauseCovered.CheckedChanged += (_, _) => { if (!updating) Change(new JsonObject { ["pauseWhenCovered"] = pauseCovered.Checked }); };
        Row(null, pauseCovered);

        // ---- monitors ----
        Section("Monitors");
        Row(null, Radios("mode", ("span", "Span: one image across all"), ("mirror", "Mirror: the same image on each"), ("independent", "Independent: different on each")));

        // ---- diagnostics ----
        Section("Diagnostics");
        debug = new CheckBox { Text = "Debugging: overlay and stats (nothing is measured while it is off)", AutoSize = true };
        debug.CheckedChanged += (_, _) =>
        {
            if (updating) return;
            Change(new JsonObject { ["debug"] = debug.Checked });
            diagHost.Text = debug.Checked ? "measuring…" : "Off. Turn on Debugging to measure.";
            if (!debug.Checked) diagTable.Items.Clear();
        };
        Row(null, debug);
        Row(null, diagHost = Note("Off. Turn on Debugging to measure."));
        diagTable = new ListView { View = View.Details, FullRowSelect = true, HeaderStyle = ColumnHeaderStyle.Nonclickable, Height = 110 };
        foreach (var (h, w) in new[] { ("Screen", 150), ("State", 110), ("FPS", 60), ("JS ms", 55), ("GPU ms (flame / classic / post)", 180), ("Engine", 65), ("Render", 80) })
            diagTable.Columns.Add(h, w);
        Row(null, diagTable);
        remote = new CheckBox { Text = "Remote debugging: developer tools on 127.0.0.1:9333, only for troubleshooting (restarts the app)", AutoSize = true };
        remote.CheckedChanged += (_, _) =>
        {
            if (updating) return;
            cdpNote.Text = "Restarting…";
            Change(new JsonObject { ["remoteDebugging"] = remote.Checked });
        };
        Row(null, remote);
        Row(null, cdpNote = Note());
        copyReport = Btn("Copy diagnostics report", () =>
        {
            try { Clipboard.SetText(DiagReport()); } catch { }
            copyReport.Text = "Copied";
            var t = new System.Windows.Forms.Timer { Interval = 1500 };
            t.Tick += (_, _) => { t.Dispose(); copyReport.Text = "Copy diagnostics report"; };
            t.Start();
        });
        Row(null, Buttons(copyReport));

        // ---- windows ----
        Section("Windows");
        startWithWindows = new CheckBox { Text = "Start with Windows", AutoSize = true };
        startWithWindows.CheckedChanged += (_, _) => { if (!updating) AppSettings.StartWithWindows = startWithWindows.Checked; };
        Row(null, startWithWindows);
        Row(null, Note("Changes apply immediately to every monitor."));

        table.ResumeLayout();
    }

    void SelectLength(int minutes)
    {
        int i = Array.IndexOf(Trips.Lengths, minutes);
        if (i < 0)
        {
            foreach (Item it in tripLength.Items) if ((int)it.Value == minutes) { tripLength.SelectedItem = it; return; }
            tripLength.Items.Add(new Item($"{minutes} min", minutes));
            tripLength.SelectedIndex = tripLength.Items.Count - 1;
            return;
        }
        tripLength.SelectedIndex = i;
    }

    // ---------- settings <-> controls ----------
    void Change(JsonObject partial)
    {
        if (updating) return;
        foreach (var (k, v) in partial) s[k] = v?.DeepClone();
        SendPreview();
        app.ApplySettings(partial);
    }

    public void PushState()
    {
        if (IsDisposed) return;
        s = (JsonObject)app.GetState()["settings"].DeepClone();
        Render();
    }

    /// <summary>The app sent new page settings (e.g. the video URL became ready).</summary>
    public void OnPageSettings(JsonObject page)
    {
        if (IsDisposed) return;
        s["videoSrc"] = page["videoSrc"]?.DeepClone();
        SendPreview();
    }

    void Render()
    {
        updating = true;
        var state = app.GetState();
        foreach (var (key, sl) in sliders)
        {
            double val = AppSettings.Num(s[key]);
            sl.bar.Value = Math.Clamp((int)Math.Round((val - sl.from) / sl.step), sl.bar.Minimum, sl.bar.Maximum);
            sl.value.Text = sl.fmt(val);
        }
        foreach (var (key, list) in radios)
        {
            string cur = (string)s[key];
            foreach (var r in list) r.Checked = (string)r.Tag == cur;
        }

        // story list (a running trip shows as "Trip: …")
        string curStory = (string)s["story"] ?? "";
        string desc = "Fractals morph endlessly without a scripted arc.";
        story.Items.Clear();
        story.Items.Add(new Item("None – free running", ""));
        if (Trips.Parse(curStory, out string sub, out int dose, out int minutes))
        {
            story.Items.Add(new Item("Trip: " + Trips.Label(curStory), curStory));
            desc = "A generated trip (Trip simulator below). Every start is a new random arc.";
            int si = Array.FindIndex(Trips.Substances, t => t.Id == sub);
            if (si >= 0) { tripSubstance.SelectedIndex = si; tripAbout.Text = Trips.Substances[si].About; }
            tripDose.SelectedIndex = dose - 1;
            SelectLength(minutes);
        }
        foreach (var st in state["stories"] as JsonArray ?? new JsonArray())
        {
            string id = (string)st["id"];
            story.Items.Add(new Item((string)st["name"], id));
            if (id == curStory) desc = (string)st["description"] ?? "";
        }
        story.SelectedIndex = Math.Max(0, story.Items.Cast<Item>().ToList().FindIndex(i => (string)i.Value == curStory));
        storyDesc.Text = desc;

        // video list: none, current + recent, choose file, clear history
        string video = (string)s["video"] ?? "";
        var ids = new List<string>();
        if (video != "") ids.Add(video);
        foreach (var r in s["videoRecent"] as JsonArray ?? new JsonArray())
            if (!string.IsNullOrEmpty((string)r) && !ids.Contains((string)r)) ids.Add((string)r);
        videoPick.Items.Clear();
        videoPick.Items.Add(new Item("None – fractals only", ""));
        foreach (var id in ids) videoPick.Items.Add(new Item(App.VideoLabel(id), id));
        videoPick.Items.Add(new Item("Choose a video file…", "?file"));
        if (ids.Count > (video == "" ? 0 : 1)) videoPick.Items.Add(new Item("Clear the history", "?clear"));
        videoPick.SelectedIndex = Math.Max(0, videoPick.Items.Cast<Item>().ToList().FindIndex(i => (string)i.Value == video));
        var vs = state["video"] as JsonObject;
        bool verr = (bool?)vs?["error"] ?? false;
        videoStatus.Text = video == "" ? "" : (string)vs?["status"] ?? "";
        videoStatus.ForeColor = verr ? Color.Firebrick : SystemColors.GrayText;
        videoStatus.Visible = video != "";
        string vstate = (string)s["videoState"] ?? "playing";
        if (video != "" && vstate != "playing") videoStatus.Text = (vstate == "paused" ? "Paused. " : "Stopped. ") + videoStatus.Text;
        videoPlay.Text = vstate == "playing" ? "Pause" : "Play";
        videoPlay.Enabled = video != "";
        videoStop.Enabled = video != "" && vstate != "stopped";
        int quality = (int)AppSettings.Num(s["videoQuality"]);
        videoQuality.SelectedIndex = Math.Max(0, Array.IndexOf(App.VideoQualities, quality));

        flameShareRow.Enabled = ((string)s["engine"] ?? "both") == "both";
        levelRow.Enabled = (string)s["engine"] == "journey" || curStory.StartsWith("trip:");
        pauseCovered.Checked = (bool?)s["pauseWhenCovered"] ?? true;
        debug.Checked = (bool?)s["debug"] ?? false;
        remote.Checked = (bool?)s["remoteDebugging"] ?? false;
        startWithWindows.Checked = (bool?)state["startWithWindows"] ?? false;
        updating = false;
        SendPreview();
    }

    /// <summary>The preview shows what the wallpaper shows: span = the whole field (the box has its shape), otherwise
    /// one screen. No debug overlay.</summary>
    void SendPreview()
    {
        previewBox.SetAspect(App.PreviewAspect((string)s["mode"] ?? "span"));
        if (!previewReady || preview.CoreWebView2 == null) return;
        var p = (JsonObject)s.DeepClone();
        p["debug"] = false;
        try { preview.CoreWebView2.PostWebMessageAsJson(new JsonObject { ["type"] = "settings", ["settings"] = p }.ToJsonString()); } catch { }
    }

    // ---------- story from a video ----------
    static bool IsUrl(string x) =>
        Regex.IsMatch(x, "^[a-z][a-z0-9+.-]*://", RegexOptions.IgnoreCase) || Regex.IsMatch(x, "^(www\\.|youtu\\.be/|youtube\\.com/)", RegexOptions.IgnoreCase);

    static string Mmss(double sec)
    {
        int t = (int)Math.Round(sec), h = t / 3600, m = t / 60 % 60, x = t % 60;
        return (h > 0 ? $"{h}:{m:00}" : $"{m}") + $":{x:00}";
    }

    void ImportShow(string text, double bar, bool error, bool running)
    {
        importText.Text = text;
        importText.Visible = text.Length > 0;
        importText.ForeColor = error ? Color.Firebrick : SystemColors.ControlText;
        importBar.Visible = bar >= 0;
        if (bar >= 0) importBar.Value = Math.Clamp((int)Math.Round(bar * 1000), 0, 1000);
        importCancel.Visible = running;
        importMake.Enabled = !running;
    }

    async void MakeStory()
    {
        string src = importSrc.Text.Trim().Trim('"');
        if (src.Length == 0 || app.Import.Running) return;
        if (!IsUrl(src)) { StartImport(); return; }
        ImportShow("Checking the link…", -1, false, false);
        var i = await VideoImport.InfoAsync(src);
        if (IsDisposed) return;
        if (i["error"] != null) { ImportShow((string)i["error"], -1, true, false); return; }
        ImportShow("", -1, false, false);
        double size = AppSettings.Num(i["size"]), dur = AppSettings.Num(i["duration"]);
        string sizeText = size > 0 ? $"about {(size / 1e6).ToString(size < 1e7 ? "0.0" : "0")} MB" : "size unknown";
        string uploader = (string)i["uploader"];
        confirmText.Text = $"Download \"{(string)i["title"]}\"" + (string.IsNullOrEmpty(uploader) ? "" : $" by {uploader}") +
                           $" from {((string)i["source"] is { Length: > 0 } so ? so : "the web")}?\n" +
                           sizeText + (dur > 0 ? $", {Mmss(dur)} long" : "") + ". Only the 360p video track is streamed and analyzed; nothing is saved.";
        confirm.Visible = true;
    }

    void StartImport()
    {
        confirm.Visible = false;
        app.Import.Start(importSrc.Text.Trim().Trim('"'), importName.Text.Trim());
        ImportShow("Starting…", 0, false, true);
    }

    /// <summary>Progress of a video import (from App). After "done" the story list has changed.</summary>
    public void OnImportStatus(JsonObject st, bool storiesChanged)
    {
        if (IsDisposed) return;
        if (storiesChanged) PushState();
        string stage = (string)st["stage"];
        bool running = app.Import.Running;
        if (stage == "done") ImportShow("Done. The new story is selected and playing.", 1, false, false);
        else if (stage == "error") ImportShow((string)st["text"] ?? "", -1, true, false);
        else if (stage == "cancelled") ImportShow("Cancelled.", -1, false, false);
        else ImportShow((string)st["text"] ?? stage, AppSettings.Num(st["fraction"]), false, running);
    }

    async Task CheckTools()
    {
        var t = await VideoImport.CheckToolsAsync();
        if (IsDisposed) return;
        var miss = new List<string>();
        if (t["python"] == null) miss.Add("Python 3 (winget install Python.Python.3.13)");
        if (t["ffmpeg"] == null || t["ffprobe"] == null) miss.Add("ffmpeg (winget install Gyan.FFmpeg)");
        if (t["yt-dlp"] == null) miss.Add("for links also yt-dlp (winget install yt-dlp.yt-dlp)");
        toolsNote.Text = miss.Count == 0 ? "" : "Needs " + string.Join(", ", miss) + ". Install, then reopen this window.";
        toolsNote.Visible = miss.Count > 0;
    }

    // ---------- diagnostics (the app sends them once a second while debugging is on) ----------
    public void OnDiagnostics(JsonObject d)
    {
        if (IsDisposed) return;
        lastDiag = d;
        if (d["host"] is JsonObject h)
            diagHost.Text = $"App: CPU {AppSettings.Num(h["cpu"]):0.0} %  ·  GPU 3D {AppSettings.Num(h["gpu"]):0.0} % (whole system {AppSettings.Num(h["gpuTotal"]):0.0} %)  ·  " +
                            $"VRAM {AppSettings.Num(h["vramMB"])} MB  ·  RAM {AppSettings.Num(h["ramMB"])} MB  ·  {AppSettings.Num(h["processes"])} processes";
        else diagHost.Text = ((bool?)s["debug"] ?? false) ? "measuring…" : "Off. Turn on Debugging to measure.";
        diagTable.BeginUpdate();
        diagTable.Items.Clear();
        if ((bool?)s["debug"] ?? false)
            foreach (var node in d["screens"] as JsonArray ?? new JsonArray())
            {
                var sc = node as JsonObject;
                var st = sc?["stats"] as JsonObject;
                var g = st?["gpu"] as JsonObject;
                bool paused = (bool?)sc?["paused"] ?? false, run = !paused && st?["fps"] != null;
                string state = ((bool?)d["locked"] ?? false) ? "locked" : ((bool?)d["userPaused"] ?? false) ? "paused (tray)" : paused ? "paused (covered)" : "running";
                var cells = new[]
                {
                    $"{AppSettings.Num(sc?["screen"])}  {(string)sc?["bounds"]}", state,
                    run ? $"{AppSettings.Num(st["fps"])} / {AppSettings.Num(st["cap"])}" : "–",
                    run ? $"{AppSettings.Num(st["cpuMs"]):0.00}" : "–",
                    run && g != null ? $"{AppSettings.Num(g["flame"]):0.0} / {AppSettings.Num(g["classic"]):0.0} / {AppSettings.Num(g["post"]):0.0}" : "–",
                    (string)st?["engine"] ?? "–",
                    st?["w"] != null ? $"{AppSettings.Num(st["w"])}×{AppSettings.Num(st["h"])}" : "–",
                };
                diagTable.Items.Add(new ListViewItem(cells));
            }
        diagTable.EndUpdate();
        string cdp = (string)d["remoteDebugging"];
        cdpNote.Text = string.IsNullOrEmpty(cdp) ? "" :
            $"DevTools: open edge://inspect (or chrome://inspect), add 127.0.0.1:9333, or read {cdp}/json. Only reachable from this computer.";
    }

    string DiagReport()
    {
        var d = lastDiag.Count > 0 ? lastDiag : app.GetDiagnostics();
        JsonObject gl = null;
        foreach (var sc in d["screens"] as JsonArray ?? new JsonArray())
            if (sc?["stats"]?["gl"] is JsonObject x) { gl = x; break; }
        var lines = new List<string>
        {
            $"{(string)d["app"] ?? "Fractal Dream"}  ·  {(string)d["webview"]}  ·  {(string)d["os"]}",
            $"GPU: {(string)gl?["renderer"] ?? "?"}  ·  WebGL {(string)gl?["version"] ?? "?"}",
            diagHost.Text,
        };
        foreach (var node in d["screens"] as JsonArray ?? new JsonArray())
        {
            var st = node?["stats"]?.DeepClone() as JsonObject ?? new JsonObject();
            st.Remove("gl"); st.Remove("type");
            lines.Add($"screen {AppSettings.Num(node?["screen"])} {(string)node?["bounds"]}: {(((bool?)node?["paused"] ?? false) ? "paused" : "running")}  {st.ToJsonString()}");
        }
        lines.Add("settings: " + s.ToJsonString());
        return string.Join(Environment.NewLine, lines);
    }

    /// <summary>Holds the preview at the wallpaper's own shape (letterboxed), so it frames the fractal like the desktop.</summary>
    sealed class AspectBox : Panel
    {
        readonly Control child;
        double aspect = 16.0 / 9.0;
        public AspectBox(Control child)
        {
            this.child = child;
            BackColor = Color.Black;
            Controls.Add(child);
        }
        public void SetAspect(double a)
        {
            if (Math.Abs(a - aspect) < 1e-3) return;
            aspect = a;
            Place();
        }
        protected override void OnResize(EventArgs e) { base.OnResize(e); Place(); }
        void Place()
        {
            int w = Width, h = (int)Math.Round(w / aspect);
            if (h > Height) { h = Height; w = (int)Math.Round(h * aspect); }
            child.SetBounds((Width - w) / 2, (Height - h) / 2, Math.Max(1, w), Math.Max(1, h));
        }
    }
}
