Add-Type -AssemblyName System.Drawing
$src = @"
using System;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Drawing.Imaging;
public class WinCap {
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hwnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
  public static void Shot(IntPtr hwnd, string path) {
    RECT r; GetWindowRect(hwnd, out r);
    int w = r.R-r.L, h = r.B-r.T;
    using (Bitmap bmp = new Bitmap(w, h)) {
      using (Graphics g = Graphics.FromImage(bmp)) {
        IntPtr hdc = g.GetHdc();
        bool ok = PrintWindow(hwnd, hdc, 3);
        g.ReleaseHdc(hdc);
        Console.WriteLine("PrintWindow=" + ok + " " + w + "x" + h);
      }
      bmp.Save(path, ImageFormat.Png);
    }
  }
  public static void Click(IntPtr hwnd, int x, int y) {
    IntPtr lp = (IntPtr)((y << 16) | (x & 0xFFFF));
    SendMessage(hwnd, 0x0200, IntPtr.Zero, lp);      // WM_MOUSEMOVE
    SendMessage(hwnd, 0x0201, (IntPtr)1, lp);        // WM_LBUTTONDOWN
    SendMessage(hwnd, 0x0202, IntPtr.Zero, lp);      // WM_LBUTTONUP
  }
}
"@
Add-Type -TypeDefinition $src -ReferencedAssemblies System.Drawing
$h = [IntPtr]266236
[WinCap]::Shot($h, 'C:\Users\Administrator\Documents\deepseek-harness\default-workspace\app_window.png')
