# Run in separate Windows PowerShell 5.1 processes with -Browser Whale or -Browser Edge.
# Exercise the built EXE without launching its UI or writing to the real desktop.
param([ValidateSet('Whale','Edge')][string]$Browser = 'Whale')

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$exe = Join-Path $PSScriptRoot "DongbuMT-ERP-$Browser.exe"
$assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($exe))
$browserPath = [DongbuMT.ErpShortcut]::FindBrowser()
$expectedExe = if ($Browser -eq 'Whale') { 'whale.exe' } else { 'msedge.exe' }
if (-not [IO.Path]::IsPathRooted($browserPath) -or -not [IO.File]::Exists($browserPath) -or
    [IO.Path]::GetFileName($browserPath) -ne $expectedExe) {
    throw "$Browser executable not found: $browserPath"
}

$shell = New-Object -ComObject WScript.Shell
$temp = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).ProviderPath
$root = Join-Path $temp ('동부엠티 ERP 테스트 ' + [Guid]::NewGuid().ToString('N'))
$local = Join-Path $root '로컬 앱 데이터'
$name = '동부엠티 ERP.lnk'

function Test-ErpLink([string]$path, [string]$desktop) {
    if (-not [IO.File]::Exists($path) -or [IO.Path]::GetDirectoryName($path) -ne $desktop) {
        throw "Shortcut missing or misplaced: $path"
    }
    $link = $shell.CreateShortcut($path)
    if ($link.TargetPath -ne $browserPath -or $link.WindowStyle -ne 3 -or
        $link.Arguments -cne '--app=https://dongbumt.github.io/dongbu-inventory/ --start-maximized') {
        throw "Wrong target, window style or arguments: $path"
    }
    $ico = ($link.IconLocation -replace ',\s*0$', '').Trim('"')
    if (-not [IO.Path]::GetFullPath($ico).StartsWith($local + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Icon must be stored in the supplied LocalAppData: $ico"
    }
    $icon = [Drawing.Icon]::new($ico, 48, 48)
    try {
        if ($icon.Width -ne 48 -or $icon.Height -ne 48) { throw 'Missing 48px logo' }
    } finally { $icon.Dispose() }
    $resource = $assembly.GetManifestResourceStream('Company.ico')
    try {
        if ((Get-FileHash -InputStream $resource).Hash -ne (Get-FileHash -LiteralPath $ico).Hash) {
            throw 'The icon differs from the embedded company logo'
        }
    } finally { $resource.Dispose() }
}

[void][IO.Directory]::CreateDirectory($root)
try {
    [void][IO.Directory]::CreateDirectory($local)
    foreach ($conflict in @($false, $true)) {
        $folder = if ($conflict) { '동명 파일 있음' } else { '바탕 화면' }
        $desktop = [IO.Directory]::CreateDirectory((Join-Path $root $folder)).FullName
        $expected = Join-Path $desktop $name
        if ($conflict) {
            $existing = $shell.CreateShortcut($expected)
            $existing.TargetPath = Join-Path $env:WINDIR 'explorer.exe'
            $existing.Save()
            $originalHash = (Get-FileHash -LiteralPath $expected).Hash
        }
        $first = [DongbuMT.ErpShortcut]::CreateShortcut($browserPath, $desktop, $local)
        if (($first -eq $expected) -eq $conflict) { throw "Unexpected shortcut name: $first" }
        Test-ErpLink $first $desktop
        $second = [DongbuMT.ErpShortcut]::CreateShortcut($browserPath, $desktop, $local)
        Test-ErpLink $second $desktop
        if ($first -ne $second -or [IO.Directory]::GetFiles($desktop, '*.lnk').Length -ne (1 + [int]$conflict)) {
            throw 'Running the creator twice produced duplicate shortcuts'
        }
        if ($conflict -and (Get-FileHash -LiteralPath $expected).Hash -ne $originalHash) {
            throw 'An unrelated shortcut was overwritten'
        }
    }
    # Also exercise both launchers in the same desktop directory, in either order.
    $other = if ($Browser -eq 'Whale') { 'Edge' } else { 'Whale' }
    $otherFile = Join-Path $PSScriptRoot "DongbuMT-ERP-$other.exe"
    $otherType = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($otherFile)).GetType('DongbuMT.ErpShortcut')
    $otherPath = $otherType::FindBrowser()
    if ($otherPath) {
        $both = [IO.Directory]::CreateDirectory((Join-Path $root '두 브라우저')).FullName
        $primary = [DongbuMT.ErpShortcut]::CreateShortcut($browserPath, $both, $local)
        $secondary = $otherType::CreateShortcut($otherPath, $both, $local)
        if ($secondary -eq $primary -or $secondary -ne $otherType::CreateShortcut($otherPath, $both, $local) -or
            $shell.CreateShortcut($secondary).TargetPath -ne $otherPath -or
            [IO.Directory]::GetFiles($both, '*.lnk').Length -ne 2) {
            throw 'Expected distinct, stable shortcuts for both browsers'
        }
        Test-ErpLink $primary $both
    }
    Write-Output "PASS: $Browser discovery, app mode, maximized window, embedded logo, duplicate and conflict handling"
} finally {
    $resolved = (Resolve-Path -LiteralPath $root).ProviderPath
    if ($resolved -eq $root -and [IO.Path]::GetDirectoryName($resolved) -eq $temp.TrimEnd('\')) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
