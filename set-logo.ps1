# Remplace le logo de DarkGPT par ta propre image, sans l'afficher.
# Usage : set-logo.ps1 "C:\chemin\vers\ton\image.png"
param([Parameter(Mandatory = $true)][string]$src)

Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Test-Path -LiteralPath $src)) { Write-Host "Introuvable : $src"; exit 1 }

# Charge l'image depuis ses octets (sans la verrouiller ni l'afficher)
$bytes = [IO.File]::ReadAllBytes($src)
$ms = New-Object IO.MemoryStream (, $bytes)
$imgSrc = [System.Drawing.Image]::FromStream($ms)

function Render-Square([int]$n) {
  $bmp = New-Object System.Drawing.Bitmap $n, $n
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = 'HighQualityBicubic'; $g.SmoothingMode = 'AntiAlias'; $g.PixelOffsetMode = 'HighQuality'
  $g.Clear([System.Drawing.Color]::Transparent)
  # Recadre au centre en carré, puis met à l'échelle
  $side = [Math]::Min($imgSrc.Width, $imgSrc.Height)
  $sx = [int](($imgSrc.Width - $side) / 2); $sy = [int](($imgSrc.Height - $side) / 2)
  $dst = New-Object System.Drawing.Rectangle 0, 0, $n, $n
  $g.DrawImage($imgSrc, $dst, $sx, $sy, $side, $side, [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose()
  $o = New-Object IO.MemoryStream
  $bmp.Save($o, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  , $o.ToArray()
}

# logo.png et user.png : version carrée 256 px (l'app les arrondit)
$png = Render-Square 256
[IO.File]::WriteAllBytes((Join-Path $dir 'logo.png'), $png)

# icon.ico : plusieurs tailles pour la fenêtre et le raccourci
$sizes = 256, 48, 32, 16
$imgs = $sizes | ForEach-Object { , (Render-Square $_) }
$fs = [IO.File]::Create((Join-Path $dir 'icon.ico'))
$w = New-Object IO.BinaryWriter $fs
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
$off = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]; $v = if ($s -ge 256) { 0 } else { $s }
  $w.Write([byte]$v); $w.Write([byte]$v); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$imgs[$i].Length); $w.Write([uint32]$off)
  $off += $imgs[$i].Length
}
foreach ($im in $imgs) { $w.Write($im) }
$w.Close(); $imgSrc.Dispose(); $ms.Dispose()

# Rafraîchit l'icône du bureau
ie4uinit.exe -ClearIconCache 2>$null; ie4uinit.exe -show 2>$null
Write-Host "OK : logo remplace. Appuie sur F5 dans DarkGPT."
