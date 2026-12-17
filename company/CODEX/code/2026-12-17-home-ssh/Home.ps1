#Requires -RunAsAdministrator
param(
    [Parameter(Mandatory=$true)][string]$CompanyIP,
    [Parameter(Mandatory=$true)][string]$ClientFingerprint
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\Network.ps1"
Assert-TailAddress $CompanyIP
$address = Get-TailAddress
if ($CompanyIP -eq $address) { throw 'Enter the other computer IP.' }
$userName = $env:USERNAME.ToLowerInvariant()
if ($env:USERDOMAIN -ne $env:COMPUTERNAME -or $userName -notmatch '^[\p{L}\d_.-]+$') {
    throw 'Use a local Windows administrator account with a simple user name.'
}
$folder = Join-Path $env:ProgramData 'ssh'
$config = Join-Path $folder 'sshd_config'
$keys = Join-Path $folder 'bitw_authorized_keys'
$marker = '# BITW home SSH v1'
$owned = (Test-Path $config) -and (Get-Content $config -First 1) -eq $marker
if (!$owned -and ((Test-Path $config) -or (Test-Path $keys) -or (Get-Service sshd -ErrorAction SilentlyContinue))) {
    throw 'Existing SSH server or configuration detected. Review it manually before proceeding.'
}
$publicPath = "$PSScriptRoot\client-public.txt"
$public = (Get-Content $publicPath -Raw).Trim()
if ($public -notmatch '^ssh-ed25519 [A-Za-z0-9+/]{68} bitw-client$') { throw 'Unexpected client key format.' }
$hash = [Security.Cryptography.SHA256]::Create()
$digest = $hash.ComputeHash([Convert]::FromBase64String($public.Split(' ')[1]))
$hash.Dispose()
$expected = 'SHA256:' + [Convert]::ToBase64String($digest).TrimEnd('=')
if ($expected -cne $ClientFingerprint) { throw 'Check the fingerprint with the company PC.' }
$adapter = Get-NetIPAddress -IPAddress $address -AddressFamily IPv4
if ($adapter.InterfaceAlias -notlike 'Tailscale*') { throw 'Tailscale adapter not found.' }
if (Get-NetFirewallProfile | Where-Object Enabled -ne 'True') { throw 'Enable Windows Firewall for all profiles first.' }
$capability = Get-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0'
if ($capability.State -ne 'Installed') {
    $result = Add-WindowsCapability -Online -Name $capability.Name
    if ($result.RestartNeeded) { throw 'Restart Windows and check SSH service state before continuing.' }
}
$bin = Join-Path $env:WINDIR 'System32\OpenSSH'
$rule = 'BITW-Home-SSH'
Stop-Service sshd
Set-Service sshd -StartupType Manual
Get-NetFirewallRule -Name OpenSSH-Server-In-TCP -ErrorAction SilentlyContinue | Disable-NetFirewallRule
New-Item -Path $folder -ItemType Directory -Force | Out-Null
& "$bin\ssh-keygen.exe" -A
if ($LASTEXITCODE -ne 0) { throw 'Host key creation failed.' }
$settings = @"
$marker
Port 22222
AddressFamily inet
ListenAddress 0.0.0.0
HostKey "$($folder.Replace('\','/'))/ssh_host_ed25519_key"
AllowUsers $userName
PubkeyAuthentication yes
AuthenticationMethods publickey
PasswordAuthentication no
AuthorizedKeysFile __PROGRAMDATA__/ssh/bitw_authorized_keys
DisableForwarding yes
Subsystem sftp sftp-server.exe
"@
[IO.File]::WriteAllText($config, $settings + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
Set-Content -LiteralPath $keys -Encoding ascii -Value ('from="' + $CompanyIP + '" ' + $public)
foreach ($file in @($keys,$config)) {
    icacls.exe $file /inheritance:r /grant:r '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Failed to restrict file permissions.' }
}
& "$bin\sshd.exe" -t -f $config
if ($LASTEXITCODE -ne 0) { throw 'Invalid SSH configuration. Service left stopped.' }
Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -Name $rule -DisplayName 'BITW home SSH' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22222 -InterfaceAlias $adapter.InterfaceAlias -LocalAddress $address -RemoteAddress $CompanyIP -Program "$bin\sshd.exe" | Out-Null
Start-Service sshd
Set-Service sshd -StartupType Automatic
Write-Host "Home IP: $address   UserName: $userName"
& "$bin\ssh-keygen.exe" -lf "$folder\ssh_host_ed25519_key.pub"
Write-Host 'Enable Run unattended in Tailscale preferences to stay connected after reboot.'
