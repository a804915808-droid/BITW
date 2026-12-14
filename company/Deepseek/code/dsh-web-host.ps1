<#
  Start a DSH web Host that is reachable from another machine.

  The Host owns the conversation, the files, and the shell. The other machine
  only opens a browser and drives it. Bind one concrete local interface address:
  a wildcard address is rejected by design.

  Examples:
    # same LAN
    .\dsh-web-host.ps1 -BindHost 192.168.1.13
    # across the internet over Tailscale (stable 100.x.y.z address)
    .\dsh-web-host.ps1 -BindHost 100.101.102.103
    # loopback + your own SSH port forward
    .\dsh-web-host.ps1 -BindHost 127.0.0.1
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$BindHost,
  [int]$Port = 3080,
  [ValidateSet('web', 'desktop', 'headless', 'acp', 'sdk')][string]$Profile = 'web',
  [string]$WorkDir = 'C:\Users\Administrator\Documents\deepseek-harness\default-workspace',
  [string]$DshBin = 'E:\deepseek harness\resources\app\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js',
  [switch]$Wait,
  [switch]$Stop
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $DshBin)) { throw "dsh CLI not found: $DshBin" }
if (-not (Test-Path -LiteralPath $WorkDir)) { throw "working directory not found: $WorkDir" }
$node = (Get-Command node -ErrorAction Stop).Source

$logDir = Join-Path $WorkDir '.dsh-web'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$outLog = Join-Path $logDir "host-$Port-$stamp.log"
$errLog = Join-Path $logDir "host-$Port-$stamp.err.log"
$urlFile = Join-Path $logDir "url-$Port.txt"
$pidFile = Join-Path $logDir "pid-$Port.txt"

if ($Stop) {
  if (-not (Test-Path -LiteralPath $pidFile)) { throw "no pid file: $pidFile" }
  $oldPid = [int](Get-Content -LiteralPath $pidFile -Raw)
  $old = Get-Process -Id $oldPid -ErrorAction SilentlyContinue
  if ($old) { Stop-Process -Id $oldPid -Force; Write-Host "stopped PID $oldPid" }
  else { Write-Host "PID $oldPid is not running" }
  Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
  return
}

# Same working directory as the workspace whose conversations you want listed:
# the session store keys project directories by normalized cwd.
$quotedBin = '"{0}"' -f $DshBin
$argLine = @(
  $quotedBin, '--profile', $Profile, '--host', $BindHost, '--port', "$Port", '--no-open'
) -join ' '

$proc = Start-Process -FilePath $node -ArgumentList $argLine `
  -WorkingDirectory $WorkDir `
  -RedirectStandardOutput $outLog -RedirectStandardError $errLog `
  -PassThru -WindowStyle Hidden

Set-Content -LiteralPath $pidFile -Value $proc.Id -NoNewline

# The launch URL is printed exactly once per process; grab it before it scrolls away.
$url = $null
$deadline = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $deadline) {
  if (Test-Path -LiteralPath $outLog) {
    $hit = Select-String -LiteralPath $outLog -Pattern 'dsh web:\s*(\S+)' -AllMatches |
      Select-Object -First 1
    if ($hit) { $url = $hit.Matches[0].Groups[1].Value; break }
  }
  if ($proc.HasExited) { break }
  Start-Sleep -Milliseconds 300
}

if (-not $url) {
  $tail = @()
  foreach ($f in @($outLog, $errLog)) {
    if (Test-Path -LiteralPath $f) { $tail += (Get-Content -LiteralPath $f -Tail 20) }
  }
  throw "no launch URL after 90s (exited=$($proc.HasExited)); log tail:`n$($tail -join "`n")"
}

Set-Content -LiteralPath $urlFile -Value $url -NoNewline
Write-Host "PID    : $($proc.Id)"
Write-Host "URL    : $url"
Write-Host "URLfile: $urlFile"
Write-Host "logs   : $outLog"

if ($Wait) { $proc.WaitForExit(); exit $proc.ExitCode }
