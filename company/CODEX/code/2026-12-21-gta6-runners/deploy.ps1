param([string]$Destination = (Join-Path $env:LOCALAPPDATA 'GTA6-Runners'))
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.IO.Compression.FileSystem
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = [IO.Directory]::CreateDirectory($Destination).FullName
function Install-Runner($name, $url, $hash, $launcher, $nested) {
    $target = Join-Path $root $name
    if (Test-Path -LiteralPath $target) {
        if ((Test-Path -LiteralPath "$target\$launcher") -and
            (Test-Path -LiteralPath "$target\.release-sha256") -and
            (Get-Content -LiteralPath "$target\.release-sha256" -Raw).Trim() -eq $hash) {
            Write-Host "Already installed, skipped: $target"
            return
        }
        throw "Existing directory left untouched: $target. Choose another -Destination."
    }
    $stage = Join-Path $root ([guid]::NewGuid().ToString())
    [IO.Directory]::CreateDirectory($stage) | Out-Null
    try {
        $zip = Join-Path $PSScriptRoot ($url.Split('/')[-1])
        if (!(Test-Path -LiteralPath $zip -PathType Leaf)) {
            Write-Host "Downloading $name from GitHub..."
            $zip = Join-Path $stage 'package.zip'
            Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip
        }
        if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $hash) { throw "SHA256 mismatch: $name" }
        $src = Join-Path $stage 'unpacked'
        [IO.Compression.ZipFile]::ExtractToDirectory($zip, $src)
        if ($nested) { $src = Join-Path $src $name }
        if (!(Test-Path -LiteralPath "$src\$launcher" -PathType Leaf)) { throw "Missing $launcher" }
        Set-Content -LiteralPath "$src\.release-sha256" -Value $hash -Encoding Ascii
        [IO.Directory]::Move($src, $target)
        Write-Host "Ready: $target\$launcher"
    } finally {
        if ((Split-Path $stage -Parent) -eq $root) { Remove-Item -LiteralPath $stage -Recurse -Force }
    }
}
Install-Runner 'VODKA-v0.9.0-rc.2' 'https://github.com/skuza-oss/vodka/releases/download/v0.9.0-rc.2/vodka-win64.zip' '0b8826ab41f5bbe0300dfe9142a1ce267826075cffbd5dd09193d086c6217306' 'vodka-launcher.exe' $false
Install-Runner 'LarpMoreBetter-0.8.0' 'https://github.com/larp-more-better/larp-more-better/releases/download/v0.8.0/LarpMoreBetter-0.8.0.zip' 'b258ed956be4346b0cfeba69b39c643eb77f33552e16ce46c1cae800beed3e52' 'larp-launcher.exe' $true
