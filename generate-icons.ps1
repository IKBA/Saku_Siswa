Add-Type -AssemblyName System.Drawing

$srcPath = "D:\ANTIGRAVITY\Saku_Siswa\Ikon Aplikasi Edukasi Saku Siswa.png"
if (-not (Test-Path $srcPath)) {
    Write-Error "Source icon not found: $srcPath"
    exit 1
}

# 1. Copy to icon.png in root
Copy-Item -Path $srcPath -Destination "D:\ANTIGRAVITY\Saku_Siswa\icon.png" -Force
Write-Host "Copied to icon.png"

$srcImg = [System.Drawing.Image]::FromFile($srcPath)
$bgColor = [System.Drawing.Color]::FromArgb(255, 252, 253, 253)

function Resize-Image($img, $w, $h, $dest) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    $g.DrawImage($img, 0, 0, $w, $h)
    $bmp.Save($dest, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
}

# Adaptive foreground: centers the logo in safe-zone (~72% of canvas) with transparent outer margin
function Generate-AdaptiveForeground($img, $canvasSize, $dest) {
    $bmp = New-Object System.Drawing.Bitmap($canvasSize, $canvasSize)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    
    $logoSize = [int]($canvasSize * 0.72)
    $offset = [int](($canvasSize - $logoSize) / 2)
    $g.DrawImage($img, $offset, $offset, $logoSize, $logoSize)
    $bmp.Save($dest, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
}

# Splash screen: centers logo with max width/height ~40% of screen min dimension
function Generate-Splash($img, $w, $h, $bg, $dest) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear($bg)
    
    $minDim = [Math]::Min($w, $h)
    $logoSize = [int]($minDim * 0.40)
    $x = [int](($w - $logoSize) / 2)
    $y = [int](($h - $logoSize) / 2)
    $g.DrawImage($img, $x, $y, $logoSize, $logoSize)
    $bmp.Save($dest, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
}

$densities = @{
    "mipmap-mdpi" = @{ icon = 48; fg = 108 }
    "mipmap-hdpi" = @{ icon = 72; fg = 162 }
    "mipmap-xhdpi" = @{ icon = 96; fg = 216 }
    "mipmap-xxhdpi" = @{ icon = 144; fg = 324 }
    "mipmap-xxxhdpi" = @{ icon = 192; fg = 432 }
}

$resDir = "D:\ANTIGRAVITY\Saku_Siswa\android\app\src\main\res"

# Generate launcher icons
foreach ($k in $densities.Keys) {
    $folder = Join-Path $resDir $k
    if (Test-Path $folder) {
        $iconSize = $densities[$k].icon
        $fgSize = $densities[$k].fg
        
        Resize-Image $srcImg $iconSize $iconSize (Join-Path $folder "ic_launcher.png")
        Resize-Image $srcImg $iconSize $iconSize (Join-Path $folder "ic_launcher_round.png")
        Generate-AdaptiveForeground $srcImg $fgSize (Join-Path $folder "ic_launcher_foreground.png")
        Write-Host "Generated launcher icons for $k"
    }
}

# Update ic_launcher_background.xml
$bgXmlPath = Join-Path $resDir "values\ic_launcher_background.xml"
$bgXmlContent = "<?xml version=""1.0"" encoding=""utf-8""?>`n<resources>`n    <color name=""ic_launcher_background"">#FCFDFD</color>`n</resources>`n"
[System.IO.File]::WriteAllText($bgXmlPath, $bgXmlContent)
Write-Host "Updated ic_launcher_background.xml"

# Generate Google Play Store 512x512 Icon
$playStoreIcon = "D:\ANTIGRAVITY\Saku_Siswa\playstore-icon-512.png"
Resize-Image $srcImg 512 512 $playStoreIcon
Write-Host "Generated Play Store Icon 512x512"

# Generate splash screens
$splashDirs = @(
    @{ dir = "drawable"; w = 480; h = 320 },
    @{ dir = "drawable-land-hdpi"; w = 800; h = 480 },
    @{ dir = "drawable-land-mdpi"; w = 480; h = 320 },
    @{ dir = "drawable-land-xhdpi"; w = 1280; h = 720 },
    @{ dir = "drawable-land-xxhdpi"; w = 1600; h = 960 },
    @{ dir = "drawable-land-xxxhdpi"; w = 1920; h = 1280 },
    @{ dir = "drawable-port-hdpi"; w = 480; h = 800 },
    @{ dir = "drawable-port-mdpi"; w = 320; h = 480 },
    @{ dir = "drawable-port-xhdpi"; w = 720; h = 1280 },
    @{ dir = "drawable-port-xxhdpi"; w = 960; h = 1600 },
    @{ dir = "drawable-port-xxxhdpi"; w = 1280; h = 1920 }
)

foreach ($s in $splashDirs) {
    $folder = Join-Path $resDir $s.dir
    if (Test-Path $folder) {
        $dest = Join-Path $folder "splash.png"
        Generate-Splash $srcImg $s.w $s.h $bgColor $dest
        Write-Host "Generated splash for $($s.dir)"
    }
}

$srcImg.Dispose()
Write-Host "All icons and splash screens successfully generated from 'Ikon Aplikasi Edukasi Saku Siswa.png'!"
