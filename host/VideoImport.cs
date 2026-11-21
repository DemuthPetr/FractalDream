using System.Diagnostics;
using System.Text.Json.Nodes;

namespace FractalDream;

/// <summary>
/// Runs analyzer\analyze_video.py (stdlib Python + ffmpeg, yt-dlp for URLs) to turn a video into a
/// user story. One import at a time; it keeps running when the settings window is closed.
/// </summary>
sealed class VideoImport
{
    static readonly string Script = Path.Combine(AppContext.BaseDirectory, "analyzer", "analyze_video.py");
    readonly System.Windows.Forms.Timer poll = new() { Interval = 500 };
    Process proc;
    string progressFile;

    /// <summary>stage, fraction, text (stage: start/download/analyze/done/error/cancelled).</summary>
    public event Action<JsonObject> Status;
    public JsonObject Last { get; private set; }
    public bool Running => proc != null;

    public VideoImport() { poll.Tick += (_, _) => Poll(); }

    // ---------- python ----------
    static string python;
    static string FindPython()
    {
        if (python != null && File.Exists(python)) return python;
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            if (dir.Length == 0 || dir.Contains("WindowsApps", StringComparison.OrdinalIgnoreCase)) continue; // Store stub
            try
            {
                var p = Path.Combine(dir.Trim('"'), "python.exe");
                if (File.Exists(p)) return python = p;
            }
            catch (ArgumentException) { }
        }
        var py = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "py.exe");
        return File.Exists(py) ? python = py : null;
    }

    static ProcessStartInfo Psi(params string[] args)
    {
        var exe = FindPython() ?? throw new InvalidOperationException("Python 3 was not found. Install it with: winget install Python.Python.3.13");
        var psi = new ProcessStartInfo(exe)
        {
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = System.Text.Encoding.UTF8,
        };
        if (exe.EndsWith("py.exe", StringComparison.OrdinalIgnoreCase)) psi.ArgumentList.Add("-3");
        psi.ArgumentList.Add("-I");
        psi.ArgumentList.Add(Script);
        foreach (var a in args) psi.ArgumentList.Add(a);
        psi.Environment["PYTHONIOENCODING"] = "utf-8";
        return psi;
    }

    static async Task<JsonObject> RunJsonAsync(TimeSpan timeout, params string[] args)
    {
        try
        {
            using var p = Process.Start(Psi(args));
            var outTask = p.StandardOutput.ReadToEndAsync();
            _ = p.StandardError.ReadToEndAsync();
            using var cts = new CancellationTokenSource(timeout);
            try { await p.WaitForExitAsync(cts.Token); }
            catch (OperationCanceledException) { p.Kill(true); return new JsonObject { ["error"] = "Timed out." }; }
            var text = (await outTask).Trim();
            var line = text.Split('\n').LastOrDefault()?.Trim();
            return (line != null ? JsonNode.Parse(line) as JsonObject : null) ?? new JsonObject { ["error"] = "No answer from the analyzer." };
        }
        catch (Exception ex) { return new JsonObject { ["error"] = ex.Message }; }
    }

    /// <summary>{ python, ffmpeg, ffprobe, yt-dlp } -> path or null.</summary>
    public static async Task<JsonObject> CheckToolsAsync()
    {
        var py = FindPython();
        var r = py == null ? new JsonObject() : await RunJsonAsync(TimeSpan.FromSeconds(15), "--check");
        r["python"] = py;
        return r;
    }

    /// <summary>Metadata only (title, duration, size, source); downloads nothing.</summary>
    public static Task<JsonObject> InfoAsync(string url) => RunJsonAsync(TimeSpan.FromSeconds(60), "--info", url);

    // ---------- import ----------
    public void Start(string src, string name)
    {
        if (Running) return;
        progressFile = Path.Combine(Path.GetTempPath(), $"FractalDream-progress-{Guid.NewGuid():N}.txt");
        var args = new List<string> { src, "--progress", progressFile };
        if (!string.IsNullOrWhiteSpace(name)) { args.Add("--name"); args.Add(name.Trim()); }
        try
        {
            proc = Process.Start(Psi(args.ToArray()));
            proc.OutputDataReceived += (_, _) => { };
            proc.ErrorDataReceived += (_, _) => { };
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();
        }
        catch (Exception ex)
        {
            proc = null;
            Publish("error", 0, ex.Message);
            return;
        }
        Publish("start", 0, "Starting");
        poll.Start();
    }

    public void Cancel()
    {
        if (!Running) return;
        try { File.WriteAllText(progressFile + ".cancel", "cancel"); } catch { }
        var p = proc;
        _ = Task.Delay(5000).ContinueWith(_ => { try { if (!p.HasExited) p.Kill(true); } catch { } });
    }

    /// <summary>On app exit: stop now.</summary>
    public void Kill()
    {
        poll.Stop();
        try { if (proc is { HasExited: false }) proc.Kill(true); } catch { }
        Cleanup();
    }

    void Poll()
    {
        if (proc == null) { poll.Stop(); return; }
        var st = ReadProgress();
        bool exited = proc.HasExited;
        if (st != null && !JsonNode.DeepEquals(st, Last)) Publish(st);
        if (!exited) return;
        poll.Stop();
        var stage = (string)Last?["stage"];
        if (stage is not ("done" or "error" or "cancelled"))
            Publish(proc.ExitCode == 2 ? "cancelled" : "error", 0, proc.ExitCode == 2 ? "Cancelled" : $"The analyzer stopped (exit code {proc.ExitCode}).");
        proc.Dispose();
        proc = null;
        Cleanup();
    }

    JsonObject ReadProgress()
    {
        try
        {
            using var fs = new FileStream(progressFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var sr = new StreamReader(fs, System.Text.Encoding.UTF8);
            var parts = (sr.ReadLine() ?? "").Split(' ', 4);
            if (parts.Length < 3) return null;
            return new JsonObject
            {
                ["stage"] = parts[1],
                ["fraction"] = double.TryParse(parts[2], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var f) ? f : 0,
                ["text"] = parts.Length > 3 ? parts[3] : "",
            };
        }
        catch { return null; }
    }

    void Cleanup()
    {
        if (progressFile == null) return;
        foreach (var f in new[] { progressFile, progressFile + ".tmp", progressFile + ".cancel" })
            try { File.Delete(f); } catch { }
    }

    void Publish(string stage, double fraction, string text) =>
        Publish(new JsonObject { ["stage"] = stage, ["fraction"] = fraction, ["text"] = text });

    void Publish(JsonObject st)
    {
        Last = st;
        Status?.Invoke(st);
    }
}
