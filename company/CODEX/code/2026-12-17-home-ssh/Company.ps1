param([string]$HomeIP, [string]$UserName)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\Network.ps1"
$key = Join-Path $env:USERPROFILE '.ssh\bitw_home_ed25519'
if (!(Test-Path $key)) { throw 'Run this on the original company PC under the original Windows account.' }
$public = (Get-Content "$PSScriptRoot\client-public.txt" -Raw).Trim().Split(' ')[1]
$derived = ssh-keygen.exe -y -f $key
if (!$derived -or $derived.Split(' ')[1] -ne $public) { throw 'Client key mismatch.' }
$address = Get-TailAddress
Write-Host "Company Tailscale IP: $address"
if (!$HomeIP) { return }
Assert-TailAddress $HomeIP
if (!$UserName -or $UserName -notmatch '^[\p{L}\d_.-]+$') { throw 'Supply -UserName using the name printed by Home.ps1.' }
Write-Host 'On first use, match the ED25519 fingerprint against the one shown on the home PC before accepting.'
ssh.exe -F none -o IdentitiesOnly=yes -o ForwardAgent=no -o StrictHostKeyChecking=ask -o HostKeyAlgorithms=ssh-ed25519 -i $key -p 22222 -l $UserName $HomeIP
if ($LASTEXITCODE -ne 0) { throw "SSH exited with code $LASTEXITCODE" }
