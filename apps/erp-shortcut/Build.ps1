# Build both standalone Windows launchers using the .NET Framework tools on Windows.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
$source = Join-Path $PSScriptRoot 'Shortcut.cs'
$logo = Join-Path $PSScriptRoot '..\..\assets\company-logo.png'
$icon = Join-Path ([IO.Path]::GetTempPath()) ('DongbuMT-' + [guid]::NewGuid().ToString('N') + '.ico')

function Write-CompanyIcon([string]$png, [string]$ico) {
    $sizes = @(16,24,32,48,64,96,128,256)
    $frames = [Collections.Generic.List[byte[]]]::new()
    $image = [Drawing.Image]::FromFile($png)
    try {
        foreach ($size in $sizes) {
            $bitmap = [Drawing.Bitmap]::new($size, $size)
            $canvas = [Drawing.Graphics]::FromImage($bitmap)
            $stream = [IO.MemoryStream]::new()
            try {
                $canvas.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $canvas.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
                $scale = $size / [Math]::Max($image.Width, $image.Height)
                $w = [int]($image.Width * $scale)
                $h = [int]($image.Height * $scale)
                $canvas.DrawImage($image, [Drawing.Rectangle]::new(($size-$w)/2, ($size-$h)/2, $w, $h))
                $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
                $frames.Add($stream.ToArray())
            } finally { $stream.Dispose(); $canvas.Dispose(); $bitmap.Dispose() }
        }
    } finally { $image.Dispose() }

    # ICO directory followed by the eight transparent PNG frames.
    $writer = [IO.BinaryWriter]::new([IO.File]::Open($ico, [IO.FileMode]::CreateNew))
    try {
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]$sizes.Count)
        $offset = 6 + 16 * $sizes.Count
        for ($i = 0; $i -lt $sizes.Count; ++$i) {
            $side = [byte]($sizes[$i] % 256)
            $writer.Write($side)
            $writer.Write($side)
            $writer.Write([uint16]0)
            $writer.Write([uint16]1)
            $writer.Write([uint16]32)
            $writer.Write([uint32]$frames[$i].Length)
            $writer.Write([uint32]$offset)
            $offset += $frames[$i].Length
        }
        foreach ($frame in $frames) { $writer.Write([byte[]]$frame) }
    } finally { $writer.Dispose() }
}

try {
    Write-CompanyIcon $logo $icon
    foreach ($browser in 'Whale','Edge') {
        $out = Join-Path $PSScriptRoot "DongbuMT-ERP-$browser.exe"
        $symbol = $browser.ToUpperInvariant()
        $options = @('/nologo','/codepage:65001','/target:winexe','/platform:anycpu','/optimize+','/warnaserror',
            '/reference:Microsoft.CSharp.dll','/reference:System.Windows.Forms.dll',"/define:$symbol",
            "/win32icon:$icon","/resource:$icon,Company.ico","/out:$out")
        & $compiler @options $source
        if ($LASTEXITCODE -ne 0) { throw "Could not build $browser" }
        Write-Output "Built $out"
    }
} finally {
    if (Test-Path -LiteralPath $icon) { Remove-Item -LiteralPath $icon }
}
