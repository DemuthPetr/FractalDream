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
        ["flameShare"] = 0.5,
        ["style"] = "varied",      // classic shader: varied (many families) | bold | lace
        ["fly"] = 0.0,             // layered flight when no story sets it (0 = off)
        ["flyPace"] = 1.0,
        ["videoMix"] = 0.5,
        ["videoStart"] = 0,
        ["videoState"] = "playing", // playing | paused | stopped (same on every screen)
        ["videoPos"] = 0.0,         // seconds since videoStart where a paused video is held
        ["skip"] = 0,
        ["levelSeconds"] = 90,    // journey engine: seconds per level (world)              // "Next fractal" count; every page offsets its genomes by it
        ["debug"] = false,
        // host only (same keys and defaults as linux/src/settings.cpp)
        ["pauseWhenCovered"] = true,
        ["remoteDebugging"] = false,
        ["video"] = "",            // "" | "file:<path>" | "url:<link>"; the pages get videoSrc from VideoServer
        ["videoRecent"] = new JsonArray(),
        ["videoQuality"] = 0,       // links: max video height (360…2160); 0 = auto (tallest screen × render scale)
    };

    public JsonObject Values { get; private set; } = (JsonObject)Defaults.DeepClone();

    /// <summary>A JSON number as double, whether it was stored as int, long or double (casts throw on a mismatch).</summary>
    public static double Num(JsonNode n, double fallback = 0)
    {
        if (n is not JsonValue v) return fallback;
        if (v.TryGetValue(out double d)) return d;
        if (v.TryGetValue(out int i)) return i;
        if (v.TryGetValue(out long l)) return l;
        if (v.TryGetValue(out System.Text.Json.JsonElement e) && e.ValueKind == System.Text.Json.JsonValueKind.Number) return e.GetDouble();
        return fallback;
    }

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

/// <summary>Trip simulator ids <c>trip:&lt;substance&gt;:&lt;dose 1-4&gt;:&lt;minutes&gt;</c>; the page generates the story (web/trip.js).</summary>
static class Trips
{
    public record Substance(string Id, string Name, int Minutes, string About);

    // same profiles as web/trip.js and linux/src/settings.cpp
    public static readonly Substance[] Substances =
    {
        new("lsd", "LSD", 60, "Long and clear: breathing, drifting surfaces, symmetrical textures, strong tracers and bright colour, in waves. About 10 h for real."),
        new("mushrooms", "Psilocybin mushrooms", 60, "Organic and earthy: melting, breathing surfaces, swirling tunnels, deep waves and introspective dips. About 5½ h for real."),
        new("dmt", "DMT", 15, "Seconds to come on: a chrysanthemum, then hyperspace, dense geometry, tunnels and rushes, a quick return. About 15 min for real."),
        new("mescaline", "Mescaline", 90, "Slow and very colourful: vivid saturated colour, lattices and form constants, a long gentle plateau. About 12 h for real."),
    };

    public static readonly string[] Doses = { "light", "common", "strong", "heroic" };
    public static readonly int[] Lengths = { 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 330, 600, 720 };

    public static string Id(string substance, int dose, int minutes) =>
        $"trip:{substance}:{Math.Clamp(dose, 1, 4)}:{Math.Clamp(minutes, 3, 1440)}";

    public static bool Parse(string id, out string substance, out int dose, out int minutes)
    {
        substance = null; dose = 2; minutes = 60;
        var p = (id ?? "").Split(':');
        if (p.Length != 4 || p[0] != "trip") return false;
        substance = p[1];
        dose = Math.Clamp(int.TryParse(p[2], out int d) ? d : 2, 1, 4);
        minutes = Math.Clamp(int.TryParse(p[3], out int m) ? m : 60, 3, 1440);
        return true;
    }

    public static string Label(string id)
    {
        if (!Parse(id, out var s, out int d, out int m)) return null;
        var t = Substances.FirstOrDefault(x => x.Id == s);
        return t == null ? null : $"{t.Name}, {Doses[d - 1]}, {m} min";
    }

    public static string LengthLabel(int min) => min < 120 ? $"{min} min" : $"{min / 60.0:0.##} h";
}
