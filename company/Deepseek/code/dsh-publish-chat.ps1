<#
  Publish exactly one DSH conversation into this repository — and nothing else.

  What it does:
    1. exports the chosen session to company/Deepseek/conversations/<date>-<shortid>.md
       (optionally its raw log, for resuming on the other machine)
    2. stages ONLY that path
    3. refuses to commit if anything else got staged
    4. commits, and pushes with -Push

  Sessions live under %USERPROFILE%\.dsh\sessions, outside the working tree,
  so no conversation reaches the repository unless you run this for it.

  Examples:
    .\dsh-publish-chat.ps1 -Session latest
    .\dsh-publish-chat.ps1 -Session session-d003ecef -Push
    .\dsh-publish-chat.ps1 -Session latest -WithLog -Push
#>
[CmdletBinding()]
param(
  [string]$Session = 'latest',
  [string]$Cwd = (Get-Location).Path,
  [string]$OutDir = 'company/Deepseek/conversations',
  [switch]$WithLog,
  [switch]$Push,
  [string]$Message
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }

$git = (Get-Command git -ErrorAction Stop).Source
$node = (Get-Command node -ErrorAction Stop).Source
$exporter = Join-Path $PSScriptRoot 'dsh-export-chat.mjs'
if (-not (Test-Path -LiteralPath $exporter)) { throw "exporter not found: $exporter" }

$top = (& $git -C $Cwd rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or -not $top) { throw "not inside a git repository: $Cwd" }
$top = $top.Trim()
# git reports the toplevel with forward slashes on Windows; normalise before comparing.
$top = ([System.IO.Path]::GetFullPath($top)).TrimEnd('\')
$target = Join-Path $top $OutDir

# 1) export
$exportArgs = @($exporter, '--session', $Session, '--out', $target)
if ($WithLog) { $exportArgs += '--with-log' }
$json = & $node @exportArgs
if ($LASTEXITCODE -ne 0) { throw "export failed (exit $LASTEXITCODE)" }
$info = $json | ConvertFrom-Json

# 2) stage only the exported artifacts (git speaks repo-relative '/' paths)
$rootPrefix = $top.TrimEnd('\') + '\'
function ConvertTo-RepoRelative([string]$abs) {
  $full = [System.IO.Path]::GetFullPath($abs)
  if (-not $full.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "exported file is outside the repository: $abs"
  }
  return $full.Substring($rootPrefix.Length).Replace('\', '/')
}

$paths = @(ConvertTo-RepoRelative $info.out)
if ($info.log) { $paths += ConvertTo-RepoRelative $info.log }
foreach ($p in $paths) { & $git -C $top add -- $p | Out-Null }

# 3) guard: nothing else may be staged
$staged = @(& $git -C $top -c core.quotepath=false diff --cached --name-only)
$unexpected = $staged | Where-Object { $paths -notcontains $_ }
if ($unexpected) {
  foreach ($u in $unexpected) { & $git -C $top restore --staged -- $u 2>$null | Out-Null }
  Write-Host "unstaged unrelated paths:" -ForegroundColor Yellow
  $unexpected | ForEach-Object { Write-Host "  $_" }
  $staged = @(& $git -C $top -c core.quotepath=false diff --cached --name-only)
}
if ($staged.Count -eq 0) { Write-Host 'nothing staged - conversation already published?'; return }

# 4) commit
$label = if ($Message) { $Message } elseif ($info.title) { "chat: $($info.title)" } else { "chat: $($info.id)" }
& $git -C $top commit -q -m $label -- @paths | Out-Null

Write-Host "session : $($info.id)"
Write-Host "title   : $($info.title)"
Write-Host "exported: $($info.out)  ($($info.chars) chars, $($info.events) events)"
if ($info.log) { Write-Host "raw log : $($info.log)" }
Write-Host "committed only: $($staged -join ', ')" -ForegroundColor Green

if ($Push) {
  & $git -C $top push 2>&1 | ForEach-Object { Write-Host $_ }
  if ($LASTEXITCODE -ne 0) { throw "push failed (exit $LASTEXITCODE)" }
  Write-Host "pushed" -ForegroundColor Green
} else {
  Write-Host "next: git -C `"$top`" push"
}
