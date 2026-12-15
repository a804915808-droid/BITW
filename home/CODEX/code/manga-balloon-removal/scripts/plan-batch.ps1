param(
    [Parameter(Mandatory)]
    [string]$Source,

    [Parameter(Mandatory)]
    [ValidateRange(0, 999999999)]
    [int]$First,

    [Parameter(Mandatory)]
    [ValidateRange(0, 999999999)]
    [int]$Last,

    [string[]]$Exclude = @()
)

$ErrorActionPreference = 'Stop'
if ($Last -lt $First) {
    throw 'Last must be greater than or equal to First.'
}
if (-not (Test-Path -LiteralPath $Source -PathType Container)) {
    throw "Source folder does not exist: $Source"
}

$excludedRanges = foreach ($token in $Exclude) {
    if ($token -notmatch '^\s*([0-9]{1,9})(?:\s*[-\u2013]\s*([0-9]{1,9}))?\s*$') {
        throw "Invalid exclusion: $token"
    }

    $start = [int]$Matches[1]
    $end = $start
    if ($Matches[2]) {
        $end = [int]$Matches[2]
    }
    if ($end -lt $start) {
        throw "Reversed exclusion range: $token"
    }
    [pscustomobject]@{ First = $start; Last = $end }
}

$extensions = '.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff'
$filesByNumber = @{}
foreach ($file in Get-ChildItem -LiteralPath $Source -File) {
    if ($file.Extension -notin $extensions -or $file.BaseName -notmatch '^[0-9]{1,9}$') {
        continue
    }

    $number = [int]$file.BaseName
    if (-not $filesByNumber.ContainsKey($number)) {
        $filesByNumber[$number] = [System.Collections.Generic.List[string]]::new()
    }
    $filesByNumber[$number].Add($file.FullName)
}

$pages = for ($number = $First; $number -le $Last; $number++) {
    $files = @($filesByNumber[$number] | Sort-Object)
    $inExcludedRange = $excludedRanges | Where-Object { $_.First -le $number -and $_.Last -ge $number } | Select-Object -First 1
    $status = switch ($true) {
        ([bool]$inExcludedRange) { 'skipped'; break }
        ($files.Count -eq 0) { 'missing'; break }
        ($files.Count -gt 1) { 'duplicate'; break }
        default { 'ready' }
    }

    [pscustomobject]@{ number = $number; status = $status; files = $files }
}

ConvertTo-Json -InputObject @($pages) -Depth 4
