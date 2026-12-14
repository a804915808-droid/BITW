<#
  一键启动：本地静态服务 + 公网隧道
  用法：右键 -> 使用 PowerShell 运行
#>
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$site = Join-Path $root "site"
$py = "C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe"
$cf = Join-Path $root "tools\cloudflared.exe"
$port = 8099

Write-Host "== FC Pro 27 用卡统计 ==" -ForegroundColor Green

# 1) 本地服务
$existing = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if (-not $existing) {
    Write-Host "启动本地服务 http://127.0.0.1:$port ..."
    Start-Process -FilePath $py -ArgumentList "-m","http.server",$port,"--bind","127.0.0.1" -WorkingDirectory $site -WindowStyle Minimized
    Start-Sleep -Seconds 2
} else {
    Write-Host "本地服务已在运行"
}
Write-Host "本机访问: http://127.0.0.1:$port" -ForegroundColor Cyan

# 2) 公网隧道
if (Test-Path $cf) {
    Write-Host "启动公网隧道（首次连接需要 10 秒左右，公网地址会打印在下方，重启后会变化）..." -ForegroundColor Yellow
    & $cf tunnel --url "http://127.0.0.1:$port" --no-autoupdate 2>&1 |
        ForEach-Object {
            $line = $_.ToString()
            if ($line -match "https://[a-z0-9\-]+\.trycloudflare\.com") {
                Write-Host ""
                Write-Host "公网地址: $($Matches[0])" -ForegroundColor Green
                Write-Host ""
            }
            Write-Host $line
        }
} else {
    Write-Host "未找到 tools\cloudflared.exe，只启动本地服务。" -ForegroundColor Red
}
