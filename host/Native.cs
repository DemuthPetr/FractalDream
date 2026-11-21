using System.Runtime.InteropServices;
using System.Text;

namespace FractalDream;

/// <summary>Win32 plumbing: the desktop WorkerW (behind the icons) and window coverage checks.</summary>
static class Native
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string name);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern IntPtr SetParent(IntPtr child, IntPtr parent);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int idx, int v);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] static extern bool MapWindowPoints(IntPtr from, IntPtr to, ref RECT r, int n);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern uint RegisterWindowMessage(string s);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool SystemParametersInfo(int a, int p, StringBuilder s, int f);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool SystemParametersInfo(int a, int p, string s, int f);

    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

    const int GWL_STYLE = -16, GWL_EXSTYLE = -20;
    const int WS_CHILD = 0x40000000, WS_POPUP = unchecked((int)0x80000000), WS_EX_TOOLWINDOW = 0x80, WS_EX_APPWINDOW = 0x40000;
    const uint SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10, SWP_SHOWWINDOW = 0x40;

    /// <summary>
    /// Returns the window that sits between the wallpaper and the desktop icons.
    /// Message 0x052C asks Progman to spawn a WorkerW behind SHELLDLL_DefView.
    /// </summary>
    public static IntPtr GetDesktopHost()
    {
        IntPtr progman = FindWindow("Progman", null);
        SendMessageTimeout(progman, 0x052C, new IntPtr(0xD), new IntPtr(0x1), 0, 1000, out _);
        SendMessageTimeout(progman, 0x052C, IntPtr.Zero, IntPtr.Zero, 0, 1000, out _);

        IntPtr workerw = IntPtr.Zero;
        EnumWindows((top, _) =>
        {
            if (FindWindowEx(top, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero)
                workerw = FindWindowEx(IntPtr.Zero, top, "WorkerW", null); // the WorkerW right after it
            return true;
        }, IntPtr.Zero);

        // Windows 11 24H2+: the WorkerW is a child of Progman.
        if (workerw == IntPtr.Zero) workerw = FindWindowEx(progman, IntPtr.Zero, "WorkerW", null);
        return workerw != IntPtr.Zero ? workerw : progman;
    }

    /// <summary>Re-parents a form into the desktop host and places it at the given screen rect.</summary>
    public static void AttachToDesktop(IntPtr hwnd, IntPtr host, Rectangle screenRect)
    {
        int style = GetWindowLong(hwnd, GWL_STYLE);
        SetWindowLong(hwnd, GWL_STYLE, (style | WS_CHILD) & ~WS_POPUP);
        int ex = GetWindowLong(hwnd, GWL_EXSTYLE);
        SetWindowLong(hwnd, GWL_EXSTYLE, (ex | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW);
        SetParent(hwnd, host);
        var r = new RECT { Left = screenRect.Left, Top = screenRect.Top, Right = screenRect.Right, Bottom = screenRect.Bottom };
        MapWindowPoints(IntPtr.Zero, host, ref r, 2); // screen -> host client coordinates
        SetWindowPos(hwnd, IntPtr.Zero, r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top, SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW);
    }

    static readonly HashSet<string> ShellClasses = new(StringComparer.OrdinalIgnoreCase)
    {
        "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Windows.UI.Core.CoreWindow",
        "NotifyIconOverflowWindow", "TopLevelWindowForOverflowXamlIsland", "Xaml_WindowedPopupClass",
    };

    /// <summary>Visible top-level window rects that may hide the wallpaper (skips shell and cloaked windows).</summary>
    public static List<Rectangle> CoveringWindowRects(IntPtr ownProcessExclude)
    {
        var list = new List<Rectangle>();
        IntPtr shell = GetShellWindow();
        var sb = new StringBuilder(128);
        EnumWindows((h, _) =>
        {
            if (h == shell || !IsWindowVisible(h) || IsIconic(h)) return true;
            if (DwmGetWindowAttribute(h, 14 /*DWMWA_CLOAKED*/, out int cloaked, 4) == 0 && cloaked != 0) return true;
            sb.Clear();
            GetClassName(h, sb, sb.Capacity);
            if (ShellClasses.Contains(sb.ToString())) return true;
            if (!GetWindowRect(h, out var r)) return true;
            list.Add(Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom));
            return true;
        }, IntPtr.Zero);
        return list;
    }

    /// <summary>Re-applies the current static wallpaper so Windows repaints the desktop after we leave.</summary>
    public static void RefreshStaticWallpaper()
    {
        var sb = new StringBuilder(520);
        if (SystemParametersInfo(0x73 /*SPI_GETDESKWALLPAPER*/, sb.Capacity, sb, 0))
            SystemParametersInfo(0x14 /*SPI_SETDESKWALLPAPER*/, 0, sb.ToString(), 0x2 /*SPIF_SENDCHANGE*/);
    }
}
