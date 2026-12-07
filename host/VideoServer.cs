using System.Diagnostics;
using System.Net;
using System.Net.Http;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;

namespace FractalDream;

/// <summary>
/// Serves the wallpaper video (setting <c>video</c> = "" | "file:&lt;path&gt;" | "url:&lt;link&gt;") to the pages on their own
/// origin, <c>https://app.fractaldream/video/v&lt;gen&gt;</c>, with byte ranges. WebGL can only read same-origin (or CORS)
/// frames, and YouTube's servers send no CORS headers. Counterpart of linux/src/videoserver.cpp.
/// - Files are read from disk.
/// - Links: yt-dlp resolves the stream URL (video only, https, VP9 first, height ≤ H); it's fetched in 1 MiB range
///   blocks into a 64 MiB LRU shared by every screen and the preview, 4 blocks ahead. 403/410 re-resolve.
/// Each response is at most 2 MiB (206 with a shorter range): Chromium's media loader asks again for the rest,
/// so no request ever blocks the UI thread for long.
/// </summary>
sealed class VideoServer
{
    const long Block = 1 << 20;
    const int CacheBlocks = 64;
    const int Ahead = 4;
    const long MaxResponse = 2 << 20;

    public static VideoServer Current { get; private set; }

    readonly HttpClient http = new(new SocketsHttpHandler { AutomaticDecompression = DecompressionMethods.None });
    readonly Dictionary<long, byte[]> cache = new();
    readonly LinkedList<long> lru = new();
    readonly Dictionary<long, Task<byte[]>> inFlight = new();
    string source = "", mime = "video/mp4", title = "", filePath;
    int gen, maxHeight, failures;
    long size = -1;
    Uri stream;
    Dictionary<string, string> headers = new();
    Task resolving;

    public string Status { get; private set; } = "";
    public bool Error { get; private set; }
    public event Action Changed;

    public VideoServer() { Current = this; }

    /// <summary>The URL the pages play, or "" while nothing is playable.</summary>
    public string Url
    {
        get
        {
            bool ready = source.StartsWith("file:") ? filePath != null : size > 0;
            return source.Length == 0 || !ready ? "" : $"https://{WebHost.AppHost}/video/v{gen}";
        }
    }

    void SetStatus(string text, bool error)
    {
        Status = text ?? "";
        Error = error;
        Changed?.Invoke();
    }

    public void SetSource(string src, int height)
    {
        src ??= "";
        if (src == source && height == maxHeight) return;
        source = src;
        maxHeight = height;
        gen++;                       // pages see a new URL and reload
        filePath = null; stream = null; size = -1; failures = 0; title = "";
        cache.Clear(); lru.Clear(); inFlight.Clear();
        resolving = null;

        if (src.Length == 0) { SetStatus("", false); return; }
        if (src.StartsWith("file:"))
        {
            string path = src[5..];
            if (!File.Exists(path)) { SetStatus("Can't open " + Path.GetFileName(path), true); return; }
            filePath = path;
            size = new FileInfo(path).Length;
            string ext = Path.GetExtension(path).ToLowerInvariant();
            mime = ext is ".webm" or ".mkv" ? "video/webm" : ext == ".ogv" ? "video/ogg" : "video/mp4";
            title = Path.GetFileNameWithoutExtension(path);
            SetStatus("Playing " + Path.GetFileName(path), false);
        }
        else if (src.StartsWith("url:")) _ = Resolve();
        else SetStatus("Unknown video source", true);
    }

    // ---------- links: yt-dlp -> stream URL ----------
    Task Resolve()
    {
        if (resolving is { IsCompleted: false }) return resolving;
        return resolving = ResolveAsync(gen);
    }

    async Task ResolveAsync(int g)
    {
        string tool = Tools.Find("yt-dlp");
        if (tool == null) { SetStatus("Playing links needs yt-dlp. Install it with: winget install yt-dlp.yt-dlp", true); return; }
        if (size <= 0) SetStatus("Opening the link…", false);
        string h = maxHeight.ToString();
        // video only (the wallpaper is silent), over plain https (byte ranges), VP9 first
        string format = $"bv*[height<={h}][protocol=https][vcodec^=vp]/bv*[height<={h}][protocol=https]/b[height<={h}][protocol=https]/b[protocol=https]";
        var psi = new ProcessStartInfo(tool)
        {
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = System.Text.Encoding.UTF8, StandardErrorEncoding = System.Text.Encoding.UTF8,
        };
        foreach (var a in new[] { "-J", "--no-playlist", "--no-warnings", "-f", format, source[4..] }) psi.ArgumentList.Add(a);
        string outText, errText; int code;
        try
        {
            using var p = Process.Start(psi);
            var o = p.StandardOutput.ReadToEndAsync();
            var e = p.StandardError.ReadToEndAsync();
            await p.WaitForExitAsync();
            outText = await o; errText = await e; code = p.ExitCode;
        }
        catch (Exception ex) { if (g == gen) SetStatus("Can't play the link: " + ex.Message, true); return; }
        if (g != gen) return;
        JsonObject j = null;
        try { j = JsonNode.Parse(outText) as JsonObject; } catch { }
        string url = (string)j?["url"];
        if (code != 0 || string.IsNullOrEmpty(url))
        {
            string err = errText.Trim().Split('\n').LastOrDefault()?.Trim();
            SetStatus("Can't play the link: " + (string.IsNullOrEmpty(err) ? "yt-dlp failed" : err), true);
            return;
        }
        stream = new Uri(url);
        headers = new();
        if (j["http_headers"] is JsonObject hdr)
            foreach (var (k, v) in hdr) headers[k] = (string)v;
        mime = (string)j["ext"] == "webm" ? "video/webm" : "video/mp4";
        title = (string)j["title"] ?? "";
        long fs = j["filesize"]?.GetValueKind() == System.Text.Json.JsonValueKind.Number ? (long)j["filesize"] : 0;
        if (size <= 0)
        {
            if (fs <= 0) fs = await ProbeSize(g);
            if (g != gen) return;
            if (fs <= 0) { SetStatus("Can't play the link: no size", true); return; }
            size = fs;
            int height = j["height"]?.GetValueKind() == System.Text.Json.JsonValueKind.Number ? (int)j["height"] : 0;
            SetStatus($"Streaming {title}" + (height > 0 ? $" ({height}p)" : ""), false);
        }
    }

    HttpRequestMessage Request(long from, long to)
    {
        var req = new HttpRequestMessage(HttpMethod.Get, stream);
        foreach (var (k, v) in headers) req.Headers.TryAddWithoutValidation(k, v);
        req.Headers.Range = new System.Net.Http.Headers.RangeHeaderValue(from, to);
        return req;
    }

    async Task<long> ProbeSize(int g)
    {
        try
        {
            using var r = await http.SendAsync(Request(0, 0), HttpCompletionOption.ResponseHeadersRead);
            return r.Content.Headers.ContentRange?.Length ?? 0;
        }
        catch { return 0; }
    }

    // ---------- block cache ----------
    Task<byte[]> GetBlock(long b)
    {
        if (cache.TryGetValue(b, out var data))
        {
            lru.Remove(b); lru.AddLast(b);
            return Task.FromResult(data);
        }
        if (inFlight.TryGetValue(b, out var t)) return t;
        if (b < 0 || b * Block >= size) return Task.FromResult<byte[]>(null);
        t = Fetch(b, gen);
        inFlight[b] = t;
        return t;
    }

    async Task<byte[]> Fetch(long b, int g)
    {
        for (int attempt = 0; attempt < 6 && g == gen; attempt++)
        {
            if (resolving is { IsCompleted: false }) await resolving;
            if (g != gen || stream == null) break;
            try
            {
                using var r = await http.SendAsync(Request(b * Block, Math.Min(size, (b + 1) * Block) - 1));
                if (r.StatusCode == HttpStatusCode.PartialContent)
                {
                    var data = await r.Content.ReadAsByteArrayAsync();
                    if (g != gen) break;
                    failures = 0;
                    if (Error) SetStatus($"Streaming {title}", false);   // recovered (e.g. after a burst of 403s)
                    inFlight.Remove(b);
                    cache[b] = data;
                    lru.AddLast(b);
                    while (lru.Count > CacheBlocks) { cache.Remove(lru.First.Value); lru.RemoveFirst(); }
                    return data;
                }
                // 403 / 410: the stream URL expired (they last some hours) -> ask yt-dlp again
                if (r.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.Gone) await Resolve();
                else await Task.Delay(1000 * (attempt + 1));
            }
            catch (HttpRequestException) { await Task.Delay(1000 * (attempt + 1)); }
        }
        if (g == gen)
        {
            inFlight.Remove(b);
            if (++failures > 5) SetStatus("The stream stopped.", true);
        }
        return null;
    }

    // ---------- HTTP (WebView2 WebResourceRequested, same origin) ----------
    public async Task<CoreWebView2WebResourceResponse> RespondAsync(CoreWebView2Environment env, string path, string range)
    {
        CoreWebView2WebResourceResponse Empty(int status, string reason, string extra = "") =>
            env.CreateWebResourceResponse(null, status, reason, extra + "Cache-Control: no-store");

        if (path != $"/video/v{gen}") return Empty(404, "Not Found");
        if (source.StartsWith("url:") && size <= 0 && resolving != null) await resolving;
        if (size <= 0) return Empty(503, "Service Unavailable");
        long total = size, a = 0, b = total - 1;
        bool partial = false;
        if (range != null && range.StartsWith("bytes="))
        {
            var ab = range[6..].Split(',')[0].Split('-');
            if (ab[0].Length > 0)
            {
                a = long.Parse(ab[0]);
                if (ab.Length > 1 && ab[1].Length > 0) b = Math.Min(b, long.Parse(ab[1]));
            }
            else if (ab.Length > 1 && ab[1].Length > 0) a = Math.Max(0, total - long.Parse(ab[1]));   // last n bytes
            partial = true;
        }
        if (a > b || a >= total) return Empty(416, "Range Not Satisfiable", $"Content-Range: bytes */{total}\r\n");
        b = Math.Min(b, a + MaxResponse - 1);
        partial |= b < total - 1;

        byte[] body;
        if (filePath != null)
        {
            body = new byte[b - a + 1];
            await using var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 1 << 16, true);
            fs.Seek(a, SeekOrigin.Begin);
            int n = 0;
            while (n < body.Length) { int k = await fs.ReadAsync(body.AsMemory(n)); if (k <= 0) break; n += k; }
            if (n < body.Length) Array.Resize(ref body, n);
        }
        else
        {
            long first = a / Block, last = b / Block;
            for (long k = last + 1; k <= last + Ahead; k++) _ = GetBlock(k);   // prefetch ahead of the playing screens
            using var ms = new MemoryStream();
            for (long k = first; k <= last; k++)
            {
                var data = await GetBlock(k);
                if (data == null) break;
                long off = k == first ? a - k * Block : 0;
                long end = Math.Min(data.Length, b - k * Block + 1);
                if (end > off) ms.Write(data, (int)off, (int)(end - off));
            }
            body = ms.ToArray();
            if (body.Length == 0) return Empty(503, "Service Unavailable");
        }
        b = a + body.Length - 1;
        string head = $"Content-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Length: {body.Length}\r\nCache-Control: no-store";
        if (partial) head = $"Content-Range: bytes {a}-{b}/{total}\r\n" + head;
        return env.CreateWebResourceResponse(new MemoryStream(body), partial ? 206 : 200, partial ? "Partial Content" : "OK", head);
    }
}

/// <summary>Finds a command-line tool like analyzer/analyze_video.py's find_tool: PATH, the registry PATH (a tool
/// winget just installed isn't in our inherited PATH yet), WinGet Links and Packages.</summary>
static class Tools
{
    public static string Find(string name)
    {
        string exe = name + ".exe";
        var dirs = new List<string>();
        dirs.AddRange((System.Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'));
        foreach (var target in new[] { EnvironmentVariableTarget.User, EnvironmentVariableTarget.Machine })
            dirs.AddRange((System.Environment.GetEnvironmentVariable("Path", target) ?? "").Split(';'));
        string local = System.Environment.GetFolderPath(System.Environment.SpecialFolder.LocalApplicationData);
        dirs.Add(Path.Combine(local, "Microsoft", "WinGet", "Links"));
        foreach (var d in dirs)
        {
            if (string.IsNullOrWhiteSpace(d)) continue;
            try
            {
                var p = Path.Combine(System.Environment.ExpandEnvironmentVariables(d.Trim('"')), exe);
                if (File.Exists(p)) return p;
            }
            catch (ArgumentException) { }
        }
        var packages = Path.Combine(local, "Microsoft", "WinGet", "Packages");
        if (Directory.Exists(packages))
            foreach (var p in Directory.EnumerateFiles(packages, exe, SearchOption.AllDirectories)) return p;
        return null;
    }
}
