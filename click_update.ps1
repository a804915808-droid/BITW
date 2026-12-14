$src = @"
using System;
using System.Runtime.InteropServices;
public class Inp2 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  public static void Click(int x, int y) {
    POINT old; GetCursorPos(out old);
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(200);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(90);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(150);
    SetCursorPos(old.X, old.Y);
    Console.WriteLine("clicked " + x + "," + y + " cursorWas " + old.X + "," + old.Y);
  }
}
"@
Add-Type -TypeDefinition $src
$h = [Inp2]::FindWindow($null, 'SDKDNS')
Write-Output ("hwnd=" + $h)
[Inp2]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 400
[Inp2]::Click(1236, 578)
