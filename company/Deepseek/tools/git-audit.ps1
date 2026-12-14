<#
  Repo audit before you commit or push.

  Answers three questions in one pass:
    1. what is already tracked, and how big is it
    2. what would a `git add -A` newly pull in (and is any of it a secret or a large binary)
    3. what is being ignored but still taking disk space

  Usage:
    .\git-audit.ps1                       # audit current directory
    .\git-audit.ps1 -MaxMB 2              # tighter large-file threshold
    .\git-audit.ps1 -FailOnSuspect        # exit 1 when a credential-shaped name is staged/new
#>
[CmdletBinding()]
param(
  [string]$Path = (Get-Location).Path,
  [int]$MaxMB = 5,
  [switch]$FailOnSuspect
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }
$Path = (Resolve-Path -LiteralPath $Path).Path
$git = (Get-Command git -ErrorAction Stop).Source

function Git {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $out = & $git -c core.quotepath=false -C $Path @args 2>&1
    $code = $LASTEXITCODE
  } finally { $ErrorActionPreference = $previous }
  [pscustomobject]@{ Out = $out; Code = $code }
}

$head = Git rev-parse --verify HEAD
if ($head.Code -ne 0) { Write-Host "not a repository with commits yet: $Path" -ForegroundColor Yellow; exit 2 }

# ── 1. tracked tree, sized by git itself (no filesystem path parsing) ─────────
$tracked = @()
$tree = Git -c core.quotepath=false ls-tree -r -l HEAD
foreach ($line in $tree.Out) {
  if ($line -match '^\d+ (\w+) ([0-9a-f]+) +(\d+)\t(.+)$') {
    $tracked += [pscustomobject]@{ Type = $matches[1]; Size = [int64]$matches[3]; Path = $matches[4] }
  }
}
$totalMB = if ($tracked.Count) { ($tracked | Measure-Object Size -Sum).Sum / 1MB } else { 0 }

Write-Host "`n=== tracked ===" -ForegroundColor Cyan
Write-Host ("{0} files / {1:N1} MB   (commit {2})" -f $tracked.Count, $totalMB, ($head.Out | Select-Object -First 1).Substring(0, 7))

Write-Host "`n-- by top-level path --"
$tracked | Group-Object { ($_.Path -split '/')[0] } | ForEach-Object {
  [pscustomobject]@{
    Path  = $_.Name
    Files = $_.Count
    MB    = [math]::Round((($_.Group | Measure-Object Size -Sum).Sum) / 1MB, 2)
  }
} | Sort-Object MB -Descending | Select-Object -First 12 | Format-Table -AutoSize

Write-Host "-- by extension --"
$tracked | Group-Object { if ($_.Path -match '\.([A-Za-z0-9]+)$') { $matches[1].ToLower() } else { '(none)' } } |
  Sort-Object Count -Descending | Select-Object -First 12 Count, Name | Format-Table -AutoSize

$bigTracked = $tracked | Where-Object { $_.Size -gt ($MaxMB * 1MB) } | Sort-Object Size -Descending
if ($bigTracked) {
  Write-Host "-- already tracked and over $MaxMB MB (history will carry these) --" -ForegroundColor Yellow
  $bigTracked | ForEach-Object { Write-Host ('  {0,8:N1} MB  {1}' -f ($_.Size / 1MB), $_.Path) }
}

# ── 2. what a `git add -A` would newly pull in ───────────────────────────────
Write-Host "`n=== would be added by git add -A ===" -ForegroundColor Cyan
$status = Git status --porcelain --untracked-files=all
$untracked = @()
foreach ($line in $status.Out) {
  if ($line -match '^\?\? (.+)$') { $untracked += $matches[1] }
}
Write-Host ("{0} untracked path(s)" -f $untracked.Count)

$suspectPattern = '(?i)(credential|secret|token|passwd|password|cookie|\.pem$|\.key$|\.pfx$|id_rsa|\.env($|\.)|_sub|subscribe)'
$suspects = $untracked | Where-Object { $_ -match $suspectPattern }
if ($suspects) {
  Write-Host "-- names that look like credentials --" -ForegroundColor Red
  $suspects | ForEach-Object { Write-Host "  $_" }
} else {
  Write-Host "no credential-shaped names among untracked paths" -ForegroundColor Green
}

$largeNew = @()
foreach ($rel in $untracked) {
  $full = Join-Path $Path $rel
  try {
    if (Test-Path -LiteralPath $full -PathType Leaf) {
      $len = (Get-Item -LiteralPath $full).Length
      if ($len -gt ($MaxMB * 1MB)) { $largeNew += [pscustomobject]@{ MB = $len / 1MB; Path = $rel } }
    }
  } catch { }
}
if ($largeNew) {
  Write-Host "-- untracked files over $MaxMB MB --" -ForegroundColor Yellow
  $largeNew | Sort-Object MB -Descending | Select-Object -First 15 | ForEach-Object { Write-Host ('  {0,8:N1} MB  {1}' -f $_.MB, $_.Path) }
}

# ── 3. ignored-but-present weight, and repository overhead ───────────────────
Write-Host "`n=== ignored but on disk ===" -ForegroundColor Cyan
$ignoredDirs = @{}
$allDirs = Get-ChildItem -LiteralPath $Path -Directory -Force -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -ne '.git' }
foreach ($d in $allDirs) {
  $probe = Git check-ignore --quiet -- $d.Name
  if ($probe.Code -eq 0) {
    $sum = (Get-ChildItem -LiteralPath $d.FullName -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
    $ignoredDirs[$d.Name] = $sum / 1MB
  }
}
if ($ignoredDirs.Count) {
  $ignoredDirs.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 10 |
    ForEach-Object { Write-Host ('  {0,8:N1} MB  {1}/  (ignored)' -f $_.Value, $_.Key) }
} else {
  Write-Host "no wholly-ignored top-level directory"
}

$count = Git count-objects -vH
Write-Host "`n-- repository size --"
$count.Out | Where-Object { $_ -match '^(size|size-pack|count|in-pack):' } | ForEach-Object { Write-Host "  $_" }

Write-Host "`n=== verdict ===" -ForegroundColor Cyan
if ($suspects) {
  Write-Host "STOP: credential-shaped paths are untracked and would be added." -ForegroundColor Red
  if ($FailOnSuspect) { exit 1 }
} else {
  Write-Host "ok: nothing credential-shaped would be added" -ForegroundColor Green
}
