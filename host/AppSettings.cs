using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Win32;

namespace FractalDream;

/// <summary>
/// Settings shared with the renderer (same keys as DEFAULT_SETTINGS in web/fractal.js) plus host-only options.
/// Stored as JSON in %APPDATA%\FractalDream\settings.json.
/// </summary>
sealed class AppSettings
{
    public static readonly string Dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "FractalDream");
    public static readonly string UserStoriesDir = Path.Combine(Dir, "stories");
    static readonly string FilePath = Path.Combine(Dir, "settings.json");

    static readonly JsonObject Defaults = new()
    {
        ["mode"] = "span",
        ["speed"] = 1.0,
        ["holdSeconds"] = 12,
        ["morphSeconds"] = 8,
        ["brightness"] = 1.0,
        ["renderScale"] = 0.6,
        ["trail"] = 0.55,
        ["fps"] = 30,
        ["story"] = "",
        ["storyStart"] = 0,
        ["storyPace"] = 1.0,
        ["vignette"] = 0.5,
        ["engine"] = "both",
        ["style"] = "bold",        // classic shader: bold (Windows' original) | lace (Plasma's)
        ["flameShare"] = 0.5,
        ["debug"] = false,
        // host only
        ["pauseWhenCovered"] = true,
        ["remoteDebugging"] = false,
    };

    public JsonObject Values { get; private set; } = (JsonObject)Defaults.DeepClone();

    public string Mode => (string)Values["mode"] ?? "span";
    public bool PauseWhenCovered => (bool?)Values["pauseWhenCovered"] ?? true;
    public bool Debug => (bool?)Values["debug"] ?? false;
    public bool RemoteDebugging => (bool?)Values["remoteDebugging"] ?? false;

    public static AppSettings Load()
    {
        var s = new AppSettings();
        try
        {
            if (File.Exists(FilePath) && JsonNode.Parse(File.ReadAllText(FilePath)) is JsonObject o)
                s.Merge(o);
        }
        catch { /* corrupt file: keep defaults */ }
        return s;
    }

    /// <summary>Merges known keys from an incoming object. Returns true if anything changed.</summary>
    public bool Merge(JsonObject incoming)
    {
        bool changed = false;
        foreach (var (k, v) in incoming)
        {
            if (!Defaults.ContainsKey(k) || v == null) continue;
            if (!JsonNode.DeepEquals(Values[k], v)) { Values[k] = v.DeepClone(); changed = true; }
        }
        return changed;
    }

    public void Set(string key, JsonNode value) => Merge(new JsonObject { [key] = value });

    public void Save()
    {
        Directory.CreateDirectory(Dir);
        File.WriteAllText(FilePath, Values.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
    }

    // ---- Start with Windows (HKCU Run) ----
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    public static bool StartWithWindows
    {
        get { using var k = Registry.CurrentUser.OpenSubKey(RunKey); return k?.GetValue("FractalDream") != null; }
        set
        {
            using var k = Registry.CurrentUser.CreateSubKey(RunKey);
            if (value) k.SetValue("FractalDream", $"\"{Application.ExecutablePath}\"");
            else k.DeleteValue("FractalDream", false);
        }
    }
}

/// <summary>Built-in stories (web\stories) and user stories (%APPDATA%\FractalDream\stories).</summary>
static class Stories
{
    public record Info(string Id, string Name, string Description);

    public static List<Info> List()
    {
        var list = new List<Info>();
        string builtin = Path.Combine(AppContext.BaseDirectory, "web", "stories");
        Add(list, builtin, "builtin");
        Directory.CreateDirectory(AppSettings.UserStoriesDir);
        Add(list, AppSettings.UserStoriesDir, "user");
        return list;
    }

    static void Add(List<Info> list, string dir, string kind)
    {
        if (!Directory.Exists(dir)) return;
        foreach (var f in Directory.GetFiles(dir, "*.json").OrderBy(f => f))
        {
            string id = Path.GetFileNameWithoutExtension(f);
            if (id == "index") continue;
            try
            {
                var o = JsonNode.Parse(File.ReadAllText(f)) as JsonObject;
                string name = (string)o?["name"] ?? id;
                if (kind == "user") name += " (from video)";
                list.Add(new Info($"{kind}:{id}", name, (string)o?["description"] ?? ""));
            }
            catch { /* skip broken story */ }
        }
    }
}
