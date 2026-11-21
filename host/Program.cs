namespace FractalDream;

static class Program
{
    [STAThread]
    static void Main()
    {
        using var mutex = new Mutex(true, @"Local\FractalDream.SingleInstance", out bool first);
        if (!first) return; // already running (tray)
        ApplicationConfiguration.Initialize();
        Application.Run(new App());
    }
}
