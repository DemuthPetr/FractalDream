using System.Globalization;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace FractalDream;

/// <summary>One borderless WebView2 window per monitor, parented behind the desktop icons.</summary>
sealed class WallpaperWindow : Form
{
    readonly WebView2 view = new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.Black };
    readonly Rectangle screenRect;
    readonly string query;
    bool ready, paused;
    JsonObject pendingSettings;

    public Rectangle ScreenRect => screenRect;

    public WallpaperWindow(Rectangle screenRect, Rectangle field, int index)
    {
        this.screenRect = screenRect;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        Bounds = screenRect;
        BackColor = Color.Black;
        Controls.Add(view);

        // This screen's normalised rect inside the bounding box of all screens (for Span mode).
        var ci = CultureInfo.InvariantCulture;
        string vr = string.Join(",",
            ((screenRect.X - field.X) / (double)field.Width).ToString(ci),
            ((screenRect.Y - field.Y) / (double)field.Height).ToString(ci),
            (screenRect.Width / (double)field.Width).ToString(ci),
            (screenRect.Height / (double)field.Height).ToString(ci));
        query = $"vr={vr}&aspect={(field.Width / (double)field.Height).ToString(ci)}&screen={index}";
    }

    public async Task InitAsync(CoreWebView2Environment env, IntPtr desktopHost, JsonObject settings)
    {
        CreateHandle();
        Native.AttachToDesktop(Handle, desktopHost, screenRect);
        Show();
        pendingSettings = settings;

        await view.EnsureCoreWebView2Async(env);
        var core = view.CoreWebView2;
        WebHost.Configure(core, devTools: false);
        core.WebMessageReceived += (_, e) =>
        {
            var msg = JsonNode.Parse(e.WebMessageAsJson) as JsonObject;
            if ((string)msg?["type"] == "ready")
            {
                ready = true;
                if (pendingSettings != null) SendSettings(pendingSettings);
                if (paused) Post(new JsonObject { ["type"] = "pause", ["value"] = true });
            }
        };
        core.Navigate($"https://{WebHost.AppHost}/index.html?{query}");
    }

    public void SendSettings(JsonObject settings)
    {
        pendingSettings = settings;
        if (ready) Post(new JsonObject { ["type"] = "settings", ["settings"] = settings.DeepClone() });
    }

    public void SetPaused(bool p)
    {
        if (p == paused) return;
        paused = p;
        if (ready) Post(new JsonObject { ["type"] = "pause", ["value"] = p });
    }

    public void Skip() { if (ready) Post(new JsonObject { ["type"] = "skip" }); }

    void Post(JsonObject o)
    {
        try { view.CoreWebView2?.PostWebMessageAsJson(o.ToJsonString()); } catch { /* view going away */ }
    }

    // Never take focus or show in Alt+Tab.
    protected override bool ShowWithoutActivation => true;
    protected override CreateParams CreateParams
    {
        get { var cp = base.CreateParams; cp.ExStyle |= 0x80 /*TOOLWINDOW*/ | 0x08000000 /*NOACTIVATE*/; return cp; }
    }
}

/// <summary>Shared WebView2 setup: virtual hosts for the app files and user stories.</summary>
static class WebHost
{
    public const string AppHost = "app.fractaldream";
    public const string UserStoriesHost = "userstories.fractaldream";

    public static Task<CoreWebView2Environment> CreateEnvironmentAsync()
    {
        string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FractalDream", "WebView2");
        // Chromium would otherwise treat the view behind the desktop icons as occluded and stop rendering.
        var opts = new CoreWebView2EnvironmentOptions(
            "--disable-features=CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-renderer-backgrounding --autoplay-policy=no-user-gesture-required");
        return CoreWebView2Environment.CreateAsync(null, data, opts);
    }

    public static void Configure(CoreWebView2 core, bool devTools)
    {
        string web = Path.Combine(AppContext.BaseDirectory, "web");
        Directory.CreateDirectory(AppSettings.UserStoriesDir);
        core.SetVirtualHostNameToFolderMapping(AppHost, web, CoreWebView2HostResourceAccessKind.Allow);
        core.SetVirtualHostNameToFolderMapping(UserStoriesHost, AppSettings.UserStoriesDir, CoreWebView2HostResourceAccessKind.Allow);
        var s = core.Settings;
        s.AreDefaultContextMenusEnabled = devTools;
        s.AreDevToolsEnabled = devTools;
        s.IsStatusBarEnabled = false;
        s.IsZoomControlEnabled = false;
        s.AreBrowserAcceleratorKeysEnabled = devTools;
    }
}
