function Assert-TailAddress([string]$Address) {
    $ip = [ipaddress]::Parse($Address)
    $bytes = $ip.GetAddressBytes()
    if ($bytes.Length -ne 4 -or $ip.ToString() -ne $Address -or
        $bytes[0] -ne 100 -or $bytes[1] -lt 64 -or $bytes[1] -gt 127) {
        throw 'Enter a Tailscale IPv4 address (100.64.0.0/10).'
    }
}

function Get-TailAddress {
    $cli = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
    if (!(Test-Path $cli)) {
        Start-Process 'https://tailscale.com/download/windows'
        throw 'Install Tailscale from the official page, sign in, then run this script again.'
    }
    $status = & $cli status --json | ConvertFrom-Json
    if ($status.BackendState -ne 'Running') {
        throw 'Connect Tailscale and sign in to the same private network on both PCs.'
    }
    $address = (& $cli ip -4 | Select-Object -First 1)
    Assert-TailAddress $address
    return $address
}
