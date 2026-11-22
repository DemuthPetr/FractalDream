using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;

namespace FractalDream;

/// <summary>
/// Resource usage of this app: the tray process plus its WebView2 children (browser, GPU, renderers).
/// CPU from process times, RAM from working sets, GPU 3D utilisation and dedicated VRAM from the
/// Windows "GPU Engine" / "GPU Process Memory" performance counters (the same numbers as Task Manager).
/// Only sampled while diagnostics are on.
/// </summary>
sealed class Diagnostics
{
    readonly int self = Environment.ProcessId;
    HashSet<int> pids = new();
    DateTime pidsAt = DateTime.MinValue;
    readonly Dictionary<int, TimeSpan> lastCpu = new();
    DateTime lastSample = DateTime.MinValue;
    readonly Dictionary<string, PerformanceCounter> gpuCounters = new();
    readonly Dictionary<string, PerformanceCounter> memCounters = new();
    DateTime countersAt = DateTime.MinValue;

    public JsonObject Sample()
    {
        var now = DateTime.UtcNow;
        if ((now - pidsAt).TotalSeconds > 5) { pids = ProcessTree(self); pidsAt = now; }
        if ((now - countersAt).TotalSeconds > 10) { RefreshCounters(); countersAt = now; }

        // CPU (% of the whole machine, like Task Manager) and RAM
        double cpuSec = 0; long ram = 0; int alive = 0;
        foreach (int pid in pids)
        {
            try
            {
                using var p = Process.GetProcessById(pid);
                var t = p.TotalProcessorTime;
                if (lastCpu.TryGetValue(pid, out var prev)) cpuSec += (t - prev).TotalSeconds;
                lastCpu[pid] = t;
                ram += p.WorkingSet64;
                alive++;
            }
            catch { lastCpu.Remove(pid); }
        }
        double wall = lastSample == DateTime.MinValue ? 0 : (now - lastSample).TotalSeconds;
        lastSample = now;
        double cpu = wall > 0 ? cpuSec / wall / Environment.ProcessorCount * 100 : 0;

        // GPU 3D engine utilisation: ours and the whole system
        double gpuApp = 0, gpuAll = 0;
        foreach (var (name, c) in gpuCounters)
        {
            float v;
            try { v = c.NextValue(); } catch { continue; }
            gpuAll += v;
            if (PidOf(name) is int pid && pids.Contains(pid)) gpuApp += v;
        }
        long vram = 0;
        foreach (var (name, c) in memCounters)
        {
            if (PidOf(name) is not int pid || !pids.Contains(pid)) continue;
            try { vram += (long)c.NextValue(); } catch { }
        }

        return new JsonObject
        {
            ["cpu"] = Math.Round(cpu, 1),
            ["gpu"] = Math.Round(Math.Min(100, gpuApp), 1),
            ["gpuTotal"] = Math.Round(Math.Min(100, gpuAll), 1),
            ["vramMB"] = vram / (1024 * 1024),
            ["ramMB"] = ram / (1024 * 1024),
            ["processes"] = alive,
        };
    }

    void RefreshCounters()
    {
        Refresh(gpuCounters, "GPU Engine", "Utilization Percentage", n => n.EndsWith("engtype_3D", StringComparison.Ordinal));
        Refresh(memCounters, "GPU Process Memory", "Dedicated Usage", _ => true);
    }

    static void Refresh(Dictionary<string, PerformanceCounter> dict, string category, string counter, Func<string, bool> filter)
    {
        string[] names;
        try { names = new PerformanceCounterCategory(category).GetInstanceNames(); }
        catch { return; }   // counters not available (old Windows / disabled)
        var wanted = new HashSet<string>(names.Where(filter));
        foreach (var gone in dict.Keys.Where(k => !wanted.Contains(k)).ToList()) { dict[gone].Dispose(); dict.Remove(gone); }
        foreach (var n in wanted)
        {
            if (dict.ContainsKey(n)) continue;
            try { var c = new PerformanceCounter(category, counter, n, true); c.NextValue(); dict[n] = c; } catch { }
        }
    }

    static int? PidOf(string instance)
    {
        // "pid_1234_luid_0x..._engtype_3D"
        if (!instance.StartsWith("pid_", StringComparison.Ordinal)) return null;
        int end = instance.IndexOf('_', 4);
        return end > 4 && int.TryParse(instance.AsSpan(4, end - 4), out int pid) ? pid : null;
    }

    /// <summary>Our process and all its descendants (WebView2 runs as children of the host).</summary>
    static HashSet<int> ProcessTree(int root)
    {
        var children = new Dictionary<int, List<int>>();
        IntPtr snap = CreateToolhelp32Snapshot(0x2 /*TH32CS_SNAPPROCESS*/, 0);
        if (snap != new IntPtr(-1))
        {
            try
            {
                var e = new PROCESSENTRY32 { dwSize = (uint)Marshal.SizeOf<PROCESSENTRY32>() };
                for (bool ok = Process32First(snap, ref e); ok; ok = Process32Next(snap, ref e))
                {
                    int parent = (int)e.th32ParentProcessID, pid = (int)e.th32ProcessID;
                    if (!children.TryGetValue(parent, out var l)) children[parent] = l = new List<int>();
                    l.Add(pid);
                }
            }
            finally { CloseHandle(snap); }
        }
        var set = new HashSet<int> { root };
        var queue = new Queue<int>(new[] { root });
        while (queue.Count > 0)
            if (children.TryGetValue(queue.Dequeue(), out var kids))
                foreach (int k in kids) if (set.Add(k)) queue.Enqueue(k);
        return set;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32
    {
        public uint dwSize, cntUsage, th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID, cntThreads, th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }

    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32First(IntPtr snap, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32Next(IntPtr snap, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
}
