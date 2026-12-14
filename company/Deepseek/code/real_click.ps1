Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$src = @"
using System;
using System.Runtime.InteropServices;
public class Inp {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int data, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  public static void RealClick(int x, int y) {
    POINT old; GetCursorPos(out old);
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(150);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); // left down
    System.Threading.Thread.Sleep(80);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero); // left up
    System.Threading.Thread.Sleep(120);
    SetCursorPos(old.X, old.Y);
  }
}
"@
Add-Type -TypeDefinition $src
$h = [IntPtr]266236
[Inp]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 300
[Inp]::RealClick(1352, 310)
Write-Output 'clicked at 1352,310'
$pids = @(416,23732,27180)
$seen = @{}
$deadline = (Get-Date).AddSeconds(25)
while ((Get-Date) -lt $deadline) {
  $out = netstat -ano 2>$null
  foreach ($l in ($out | Select-String 'TCP')) {
    $parts = ($l.Line.Trim() -split '\s+')
    if ($parts.Length -ge 5 -and $pids -contains [int]$parts[4]) {
      $key = $parts[1] + ' -> ' + $parts[2] + ' ' + $parts[3]
      if (-not $seen.ContainsKey($key)) { $seen[$key] = 1; Write-Output ("CONN " + (Get-Date).ToString('HH:mm:ss') + "  " + $key) }
    }
  }
  Start-Sleep -Milliseconds 300
}
Write-Output '--- dns ---'
Get-DnsClientCache -ErrorAction SilentlyContinue | Where-Object { $_.Entry -match 'dmitai|sdkdns' } | Select-Object Entry,Data | Format-Table -AutoSize
Write-Output '--- new procs ---'
Get-Process | Where-Object { $_.ProcessName -match 'core|service|sysproxy|SDKDNS' } | Select-Object Id,ProcessName,StartTime | Format-Table -AutoSize
