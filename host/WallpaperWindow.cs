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
    public int Index { get; }
    public bool Paused => paused;
    /// <summary>Latest per-second stats posted by the page while diagnostics are on.</summary>
    public JsonObject LastStats { get; private set; }

    public WallpaperWindow(Rectangle screenRect, Rectangle field, int index)
    {
        this.screenRect = screenRect;
        Index = index;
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
            if ((string)msg?["type"] == "stats") { LastStats = msg; return; }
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

    public void SendHostStats(JsonObject stats) { if (ready) Post(new JsonObject { ["type"] = "hostStats", ["stats"] = stats.DeepClone() }); }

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

/// <summary>
/// Shared WebView2 setup. Everything is served from one origin, https://app.fractaldream/, by a request
/// handler: app files from web\ next to the exe, and /userstories/&lt;name&gt;.json from the user stories dir.
/// (SetVirtualHostNameToFolderMapping can't do this: a mapped host never reaches WebResourceRequested,
/// and a second host would be cross-origin without CORS headers.)
/// </summary>
static class WebHost
{
    public const string AppHost = "app.fractaldream";
    public const string UserStoriesPath = "userstories";
    static readonly string WebDir = Path.Combine(AppContext.BaseDirectory, "web");

    static readonly Dictionary<string, string> Types = new(StringComparer.OrdinalIgnoreCase)
    {
        [".html"] = "text/html; charset=utf-8", [".js"] = "text/javascript; charset=utf-8",
        [".json"] = "application/json; charset=utf-8", [".css"] = "text/css; charset=utf-8",
        [".png"] = "image/png", [".jpg"] = "image/jpeg", [".svg"] = "image/svg+xml", [".ico"] = "image/x-icon",
    };

    public const int DebugPort = 9333;

    public static Task<CoreWebView2Environment> CreateEnvironmentAsync(bool remoteDebugging)
    {
        string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FractalDream", "WebView2");
        // Chromium would otherwise treat the view behind the desktop icons as occluded and stop rendering.
        string args = "--disable-features=CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-renderer-backgrounding --autoplay-policy=no-user-gesture-required";
        // Remote debugging (Settings → Diagnostics): DevTools / CDP for every view on 127.0.0.1 only.
        if (remoteDebugging) args += $" --remote-debugging-port={DebugPort} --remote-allow-origins=*";
        var opts = new CoreWebView2EnvironmentOptions(args);
        return CoreWebView2Environment.CreateAsync(null, data, opts);
    }

    public static void Configure(CoreWebView2 core, bool devTools)
    {
        Directory.CreateDirectory(AppSettings.UserStoriesDir);
        core.AddWebResourceRequestedFilter($"https://{AppHost}/*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += async (_, e) =>
        {
            var uri = new Uri(e.Request.Uri);
            if (uri.AbsolutePath.StartsWith("/video/") && VideoServer.Current != null)
            {
                // the wallpaper video, with byte ranges (VideoServer); may wait for a stream block, so deferred
                var deferral = e.GetDeferral();
                try
                {
                    string range = e.Request.Headers.Contains("Range") ? e.Request.Headers.GetHeader("Range") : null;
                    e.Response = await VideoServer.Current.RespondAsync(core.Environment, uri.AbsolutePath, range);
                }
                catch (Exception)
                {
                    e.Response = core.Environment.CreateWebResourceResponse(null, 500, "Error", "");
                }
                finally { deferral.Complete(); }
                return;
            }
            e.Response = Serve(core.Environment, e.Request.Uri);
        };
        var s = core.Settings;
        s.AreDefaultContextMenusEnabled = devTools;
        s.AreDevToolsEnabled = devTools;
        s.IsStatusBarEnabled = false;
        s.IsZoomControlEnabled = false;
        s.AreBrowserAcceleratorKeysEnabled = devTools;
    }

    /// <summary>Maps a URL path to a file under web\ or the user stories dir; never outside them.</summary>
    static string Resolve(string urlPath)
    {
        string rel = Uri.UnescapeDataString(urlPath).TrimStart('/');
        string root = WebDir;
        if (rel.StartsWith(UserStoriesPath + "/", StringComparison.OrdinalIgnoreCase))
        {
            rel = rel[(UserStoriesPath.Length + 1)..];
            if (rel != Path.GetFileName(rel) || !rel.EndsWith(".json", StringComparison.OrdinalIgnoreCase)) return null;
            root = AppSettings.UserStoriesDir;
        }
        string full = Path.GetFullPath(Path.Combine(root, rel.Replace('/', Path.DirectorySeparatorChar)));
        string rootFull = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        return full.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase) && File.Exists(full) ? full : null;
    }

    static CoreWebView2WebResourceResponse Serve(CoreWebView2Environment env, string url)
    {
        try
        {
            string path = Resolve(new Uri(url).AbsolutePath);
            if (path == null) return env.CreateWebResourceResponse(null, 404, "Not Found", "");
            var type = Types.GetValueOrDefault(Path.GetExtension(path), "application/octet-stream");
            return env.CreateWebResourceResponse(new MemoryStream(File.ReadAllBytes(path)), 200, "OK",
                $"Content-Type: {type}\r\nCache-Control: no-store");
        }
        catch (Exception)
        {
            return env.CreateWebResourceResponse(null, 500, "Error", "");
        }
    }
}