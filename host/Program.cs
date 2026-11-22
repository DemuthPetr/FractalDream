using System.Diagnostics;

namespace FractalDream;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        // "--wait-for <pid>": started by App.Restart(); let the old instance exit and release the mutex first.
        int i = Array.IndexOf(args, "--wait-for");
        if (i >= 0 && i + 1 < args.Length && int.TryParse(args[i + 1], out int pid))
        {
            try { using var old = Process.GetProcessById(pid); old.WaitForExit(15000); } catch { /* already gone */ }
        }
        using var mutex = new Mutex(true, @"Local\FractalDream.SingleInstance", out bool first);
        if (!first) return; // already running (tray)
        ApplicationConfiguration.Initialize();
        Application.Run(new App(showSettings: args.Contains("--settings")));
    }
}
