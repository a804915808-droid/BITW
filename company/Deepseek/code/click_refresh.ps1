Add-Type -AssemblyName System.Drawing
$src = @"
using System;
using System.Runtime.InteropServices;
public class Clicker {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  public static void Click(IntPtr h, int x, int y) {
    IntPtr lp = (IntPtr)((y << 16) | (x & 0xFFFF));
    PostMessage(h, 0x0200, IntPtr.Zero, lp);
    System.Threading.Thread.Sleep(120);
    PostMessage(h, 0x0201, (IntPtr)1, lp);
    System.Threading.Thread.Sleep(60);
    PostMessage(h, 0x0202, IntPtr.Zero, lp);
  }
}
"@
Add-Type -TypeDefinition $src
$h = [IntPtr]266236
Write-Output ("hwnd valid: " + ($h -ne [IntPtr]::Zero))
[Clicker]::Click($h, 852, 84)   # 更新 button in client coords
Write-Output 'clicked'
Start-Sleep -Milliseconds 800
$pids = @(416,23732,27180)
$seen = @{}
$deadline = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $deadline) {
  $lines = (netstat -ano) | Select-String 'TCP' | ForEach-Object { $_.Line.Trim() }
  foreach ($l in $lines) {
    $parts = $l -split '\s+'
    if ($parts.Length -ge 5 -and $pids -contains [int]$parts[4]) {
      $key = $parts[1] + ' -> ' + $parts[2] + ' ' + $parts[3]
      if (-not $seen.ContainsKey($key)) { $seen[$key] = (Get-Date).ToString('HH:mm:ss'); Write-Output ("CONN " + $seen[$key] + "  " + $key) }
    }
  }
  Start-Sleep -Milliseconds 400
}
Write-Output '--- dns cache ---'
Get-DnsClientCache -ErrorAction SilentlyContinue | Where-Object { $_.Entry -match 'dmitai|sdkdns' } | Select-Object Entry,RecordName,Data,TimeToLive | Format-Table -AutoSize
