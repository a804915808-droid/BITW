Add-Type -AssemblyName System.Drawing
$src = @"
using System;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Drawing.Imaging;
public class Cap {
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int n);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static void Shot(IntPtr hwnd, string path) {
    RECT r; GetWindowRect(hwnd, out r);
    int w = r.Right - r.Left, h = r.Bottom - r.Top;
    if (w <= 0 || h <= 0) { Console.WriteLine("bad rect"); return; }
    using (Bitmap bmp = new Bitmap(w, h)) {
      using (Graphics g = Graphics.FromImage(bmp)) {
        IntPtr hdc = g.GetHdc();
        bool ok = PrintWindow(hwnd, hdc, 2);
        g.ReleaseHdc(hdc);
        Console.WriteLine("PrintWindow=" + ok + " size=" + w + "x" + h);
      }
      bmp.Save(path, ImageFormat.Png);
    }
  }
}
"@
Add-Type -TypeDefinition $src -ReferencedAssemblies System.Drawing
$procs = Get-Process SDKDNS | Where-Object { $_.MainWindowHandle -ne 0 }
foreach ($p in $procs) {
  Write-Output ("PID " + $p.Id + " HWND " + $p.MainWindowHandle + " TITLE " + $p.MainWindowTitle)
  if ($p.MainWindowTitle -ne '') {
    $out = "C:\Users\Administrator\Documents\deepseek-harness\default-workspace\sdkdns_window.png"
    [Cap]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
    Start-Sleep -Milliseconds 400
    [Cap]::Shot($p.MainWindowHandle, $out)
    Write-Output ("saved " + $out)
  }
}
