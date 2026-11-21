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
            case "openStoriesFolder":
                Directory.CreateDirectory(AppSettings.UserStoriesDir);
                Process.Start(new ProcessStartInfo("explorer.exe", $"\"{AppSettings.UserStoriesDir}\"") { UseShellExecute = true });
                return;
            default:
                return;
        }
        var state = app.GetState();
        state["type"] = "state";
        view.CoreWebView2.PostWebMessageAsJson(state.ToJsonString());
    }
}
