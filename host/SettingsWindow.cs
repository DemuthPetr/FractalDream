using System.Diagnostics;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.WinForms;

namespace FractalDream;

/// <summary>Settings page (web/settings.html) with a live preview.</summary>
sealed class SettingsWindow : Form
{
    readonly App app;
    readonly WebView2 view = new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(24, 24, 28) };

    public SettingsWindow(App app)
    {
        this.app = app;
        Text = "Fractal Dream – Settings";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1100, 720);
        MinimumSize = new Size(760, 560);
        BackColor = Color.FromArgb(24, 24, 28);
        Controls.Add(view);
        Load += async (_, _) =>
        {
            await view.EnsureCoreWebView2Async(app.Environment);
            WebHost.Configure(view.CoreWebView2, devTools: Debugger.IsAttached);
            view.CoreWebView2.WebMessageReceived += (_, e) => OnMessage(JsonNode.Parse(e.WebMessageAsJson) as JsonObject);
            view.CoreWebView2.Navigate($"https://{WebHost.AppHost}/settings.html");
        };
    }

    void OnMessage(JsonObject msg)
    {
        switch ((string)msg?["type"])
        {
            case "getState":
                break;
            case "set":
                if (msg["settings"] is JsonObject s) app.ApplySettings(s);
                break;
            case "restartStory":
                app.RestartStory();
                break;
            case "skip":
                app.SkipFractal();
                break;
            case "startWithWindows":
                AppSettings.StartWithWindows = (bool?)msg["value"] ?? false;
                break;
            case "videoCheck":
                _ = ReplyAsync("videoTools", "tools", VideoImport.CheckToolsAsync());
                return;
            case "videoInfo":
                _ = ReplyAsync("videoInfo", "info", VideoImport.InfoAsync((string)msg["src"] ?? ""));
                return;
            case "videoBrowse":
                using (var dlg = new OpenFileDialog
                {
                    Title = "Choose a video",
                    Filter = "Videos|*.mp4;*.mkv;*.webm;*.mov;*.avi;*.m4v;*.wmv;*.mpg;*.mpeg;*.gif|All files|*.*",
                })
                {
                    if (dlg.ShowDialog(this) == DialogResult.OK) Post(new JsonObject { ["type"] = "videoBrowse", ["path"] = dlg.FileName });
                }
                return;
            case "videoStart":
                app.Import.Start((string)msg["src"] ?? "", (string)msg["name"]);
                return;
            case "copyReport":
                try { Clipboard.SetText((string)msg["text"] ?? ""); } catch { }
                return;
            case "videoCancel":
                app.Import.Cancel();
                return;
            case "openStoriesFolder":
                Directory.CreateDirectory(AppSettings.UserStoriesDir);
                Process.Start(new ProcessStartInfo("explorer.exe", $"\"{AppSettings.UserStoriesDir}\"") { UseShellExecute = true });
                return;
            default:
                return;
        }
        PushState();
        if (msg?["type"]?.ToString() == "getState" && app.Import.Last is JsonObject last)
            Post(new JsonObject { ["type"] = "videoStatus", ["status"] = last.DeepClone(), ["running"] = app.Import.Running });
    }

    void PushState()
    {
        var state = app.GetState();
        state["type"] = "state";
        Post(state);
    }

    void Post(JsonObject msg)
    {
        if (IsDisposed || view.CoreWebView2 == null) return;
        view.CoreWebView2.PostWebMessageAsJson(msg.ToJsonString());
    }

    async Task ReplyAsync(string type, string key, Task<JsonObject> work)
    {
        var result = await work;
        Post(new JsonObject { ["type"] = type, [key] = result });
    }

    /// <summary>Live diagnostics from App, once a second while this window is open.</summary>
    public void OnDiagnostics(JsonObject d)
    {
        d["type"] = "diag";
        Post(d);
    }

    /// <summary>Progress of a video import (from App). After "done" the story list has changed.</summary>
    public void OnImportStatus(JsonObject st, bool storiesChanged)
    {
        if (storiesChanged) PushState();
        Post(new JsonObject { ["type"] = "videoStatus", ["status"] = st.DeepClone(), ["running"] = app.Import.Running });
    }
}
