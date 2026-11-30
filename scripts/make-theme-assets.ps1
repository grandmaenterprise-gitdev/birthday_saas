Add-Type -AssemblyName System.Drawing

# Generates the bundled Theme 2.0 background artwork in public/assets/themes.
# The AI only ever returns a short scene description, so lib/theme-compiler.js
# maps known scenes (Bheem, Doraemon, mermaid/underwater) to these files and
# falls back to a CSS pattern for everything else. Re-run this script after
# changing the palette table below.

$repoRoot = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { (Get-Location).Path }
$root = Join-Path $repoRoot 'public\assets\themes'
New-Item -ItemType Directory -Force -Path $root | Out-Null

function New-Backdrop {
  param(
    [string]$Path,
    [string]$ColorA,
    [string]$ColorB,
    [string]$Accent,
    [ValidateSet('village', 'sky', 'sea')]
    [string]$Mood,
    [int]$Width = 1600,
    [int]$Height = 1000
  )

  $bitmap = New-Object System.Drawing.Bitmap($Width, $Height)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias

  $rect = New-Object System.Drawing.Rectangle(0, 0, $Width, $Height)
  $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect,
    [System.Drawing.ColorTranslator]::FromHtml($ColorA),
    [System.Drawing.ColorTranslator]::FromHtml($ColorB),
    90
  )
  $graphics.FillRectangle($bg, $rect)

  $accentColor = [System.Drawing.ColorTranslator]::FromHtml($Accent)
  $white = [System.Drawing.Color]::White
  $rng = New-Object System.Random(11)

  if ($Mood -eq 'village') {
    # rolling hills
    $hills = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(150, $accentColor))
    $graphics.FillEllipse($hills, -260, ($Height - 420), 1100, 720)
    $graphics.FillEllipse($hills, 900, ($Height - 470), 1000, 760)
    $hills.Dispose()
    # sun
    $sun = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(120, 255, 214, 102))
    $graphics.FillEllipse($sun, [int]($Width * 0.72), [int]($Height * 0.1), 260, 260)
    $sun.Dispose()
  }

  if ($Mood -eq 'sky') {
    # soft cloud banks
    for ($i = 0; $i -lt 7; $i++) {
      $cloud = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(120, $white))
      $x = $rng.Next(-120, $Width - 200)
      $y = $rng.Next(60, [int]($Height * 0.55))
      $graphics.FillEllipse($cloud, $x, $y, $rng.Next(240, 460), $rng.Next(110, 190))
      $graphics.FillEllipse($cloud, $x + 90, $y - 55, $rng.Next(190, 300), $rng.Next(110, 170))
      $graphics.FillEllipse($cloud, $x + 200, $y + 24, $rng.Next(180, 320), $rng.Next(100, 150))
      $cloud.Dispose()
    }
  }

  if ($Mood -eq 'sea') {
    # bubbles
    for ($i = 0; $i -lt 40; $i++) {
      $size = $rng.Next(10, 90)
      $bubble = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb($rng.Next(50, 140), $white), 3)
      $graphics.DrawEllipse($bubble, $rng.Next(0, $Width - $size), $rng.Next(0, $Height - $size), $size, $size)
      $bubble.Dispose()
    }
  }

  # gentle wave band across the bottom keeps body text legible
  $wave = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.Rectangle(0, [int]($Height * 0.66), $Width, [int]($Height * 0.34))),
    [System.Drawing.Color]::FromArgb(0, $white),
    [System.Drawing.Color]::FromArgb(90, $white),
    90
  )
  $graphics.FillRectangle($wave, 0, [int]($Height * 0.66), $Width, [int]($Height * 0.34))
  $wave.Dispose()

  $graphics.Dispose()
  $bg.Dispose()

  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $options = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $options.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter(
    [System.Drawing.Imaging.Encoder]::Quality,
    [long]86
  )
  $bitmap.Save($Path, $codec, $options)
  $options.Dispose()
  $bitmap.Dispose()
  Write-Output ('{0,-24} {1,8} bytes' -f (Split-Path -Leaf $Path), (Get-Item -LiteralPath $Path).Length)
}

New-Backdrop -Path (Join-Path $root 'chhota-bheem-bg.jpg') -ColorA '#FFE7B8' -ColorB '#F6A93B' -Accent '#2F9E44' -Mood 'village'
New-Backdrop -Path (Join-Path $root 'doraemon-bg.jpg') -ColorA '#E8F6FF' -ColorB '#7CC6F2' -Accent '#1C7ED6' -Mood 'sky'
New-Backdrop -Path (Join-Path $root 'mermaid-bg.jpg') -ColorA '#E6FBFF' -ColorB '#0E7C99' -Accent '#00B4D8' -Mood 'sea'
