<#
  Turn a working directory into a git repo that is safe to push to GitHub.

  It writes a .gitignore that keeps credentials and throwaway artifacts out,
  refuses to stage anything that looks like a secret, and only then commits.
  Nothing is pushed unless you pass -Remote and -Push.

  Examples:
    # local only, then push later by hand
    .\git-init-repo.ps1 -Path C:\work\my-task

    # create the repo on GitHub first (private!), then:
    .\git-init-repo.ps1 -Path C:\work\my-task `
        -Remote https://github.com/<you>/<repo>.git -Push
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$Remote = '',
  [string]$Branch = 'main',
  [switch]$Push,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
# Chinese file names must survive the round trip; without this git quotes them as
# octal escapes and every path check below fails.
try {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch { }
if (-not (Test-Path -LiteralPath $Path)) { throw "path not found: $Path" }
$Path = (Resolve-Path -LiteralPath $Path).Path
$git = (Get-Command git -ErrorAction Stop).Source

function Invoke-Git {
  # Windows PowerShell turns a native command's stderr into a terminating error
  # under ErrorActionPreference=Stop, and git writes ordinary warnings there.
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $out = & $git -c core.quotepath=false -C $Path @args 2>&1
    $code = $LASTEXITCODE
  } finally { $ErrorActionPreference = $previous }
  if ($code -ne 0) { throw "git $($args -join ' ') failed:`n$(($out | Out-String).Trim())" }
  return $out
}

# Patterns that must never reach a public or even a private remote.
$ignore = @'
# ── credentials and account material: never commit ──────────────────────────
.credentials*
*.credentials*
cookies.db
*cookie*
*.pem
*.key
*.pfx
.env
.env.*
# proxy / VPN subscription dumps and machine dumps that carry tokens
*sub*.yaml
*sub*.json
*proxy*.yaml
profiles*.yaml
*backup*.yaml
old_core.yaml
test_core.yaml
vortex*.json

# ── DSH runtime state ───────────────────────────────────────────────────────
.dsh-web/
__pycache__/
*.pyc

# ── throwaway artifacts ─────────────────────────────────────────────────────
*.log
tmp*.html
test_*.html
netlog.json
sdkdns_out.txt
sdkdns_err.txt
test_err.txt
decoded_strings.txt
asar_out/
out/
'@

$ignorePath = Join-Path $Path '.gitignore'
if (-not (Test-Path -LiteralPath $ignorePath) -or $Force) {
  Set-Content -LiteralPath $ignorePath -Value $ignore -Encoding UTF8
  Write-Host "wrote .gitignore"
} else {
  Write-Host ".gitignore already exists - left untouched (use -Force to overwrite)"
}

if (-not (Test-Path -LiteralPath (Join-Path $Path '.git'))) {
  Invoke-Git init -b $Branch | Out-Null
  Write-Host "git init -b $Branch"
} else {
  Write-Host "already a repository: $Path"
}

Invoke-Git add -A | Out-Null

# Refuse obvious secrets that the ignore list does not cover by name.
$staged = @(Invoke-Git diff --cached --name-only)
$suspects = $staged | Where-Object {
  $_ -match '(?i)(credential|secret|token|passwd|password|cookie|\.pem$|\.key$|id_rsa)'
}
if ($suspects) {
  throw ("refusing to commit — these staged files look like secrets:`n  " + ($suspects -join "`n  ") +
    "`nadd them to .gitignore or move them out of the repository first")
}

# Warn about anything large enough that git will regret it.
$large = @()
foreach ($rel in $staged) {
  if ([string]::IsNullOrWhiteSpace($rel)) { continue }
  $full = Join-Path $Path $rel
  try {
    if (Test-Path -LiteralPath $full -PathType Leaf) {
      $len = (Get-Item -LiteralPath $full).Length
      if ($len -gt 5MB) { $large += ('{0,8:N1} MB  {1}' -f ($len / 1MB), $rel) }
    }
  } catch {
    Write-Host "warning: could not size-check $rel"
  }
}
if ($large) {
  Write-Host "warning: large staged files (consider .gitignore / Git LFS):"
  $large | ForEach-Object { Write-Host "  $_" }
}

if ($staged.Count -gt 0) {
  # git refuses to commit without an identity; a repo-local default keeps the
  # first snapshot working without touching the machine's global config.
  $name = $null
  $mail = $null
  try { $name = (Invoke-Git config --get user.name) -join '' } catch { $name = $null }
  try { $mail = (Invoke-Git config --get user.email) -join '' } catch { $mail = $null }
  if (-not $name) {
    $name = $env:USERNAME
    Invoke-Git config user.name $name | Out-Null
    Write-Host "set repo-local user.name = $name (adjust with: git -C `"$Path`" config user.name `"...`")"
  }
  if (-not $mail) {
    $mail = "$($env:USERNAME)@users.noreply.github.com"
    Invoke-Git config user.email $mail | Out-Null
    Write-Host "set repo-local user.email = $mail (use your GitHub noreply address to link commits)"
  }
  $msg = "snapshot $(Get-Date -Format 'yyyy-MM-dd HH:mm')"
  Invoke-Git commit -m $msg | Out-Null
  Write-Host "committed $($staged.Count) file(s): $msg"
} else {
  Write-Host "nothing to commit"
}

if ($Remote) {
  $existing = & $git -C $Path remote 2>&1
  if ($existing -contains 'origin') {
    Invoke-Git remote set-url origin $Remote | Out-Null
  } else {
    Invoke-Git remote add origin $Remote | Out-Null
  }
  Write-Host "remote origin -> $Remote"
}

if ($Push -and $Remote) {
  Invoke-Git push -u origin $Branch
  Write-Host "pushed to $Remote ($Branch)"
} elseif ($Remote) {
  Write-Host "next: git -C `"$Path`" push -u origin $Branch"
}
