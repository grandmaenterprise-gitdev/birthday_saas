Add-Type -AssemblyName System.Drawing

# repo root = parent of this script folder (so the script works from any checkout path)
$repoRoot = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { (Get-Location).Path }
$root = Join-Path $repoRoot 'public\assets'
$frames = Join-Path $env:TEMP 'bday-frames'
New-Item -ItemType Directory -Force -Path (Join-Path $root 'photos'), (Join-Path $root 'videos'), $frames | Out-Null

function New-Poster {
  param(
    [string]$Path,
    [int]$Width,
    [int]$Height,
    [string]$Title,
    [string]$Sub,
    [string]$ColorA,
    [string]$ColorB,
    [string]$Badge
  )

  $bitmap = New-Object System.Drawing.Bitmap($Width, $Height)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

  $rect = New-Object System.Drawing.Rectangle(0, 0, $Width, $Height)
  $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect,
    [System.Drawing.ColorTranslator]::FromHtml($ColorA),
    [System.Drawing.ColorTranslator]::FromHtml($ColorB),
    55
  )
  $graphics.FillRectangle($bg, $rect)

  # soft confetti dots
  $dotColors = @('#ffffff', '#ffe9a8', '#ffd3e6', '#d9f4ef')
  $rng = New-Object System.Random(7)
  for ($i = 0; $i -lt 46; $i++) {
    $size = $rng.Next(8, 34)
    $x = $rng.Next(0, $Width - $size)
    $y = $rng.Next(0, $Height - $size)
    $color = [System.Drawing.ColorTranslator]::FromHtml($dotColors[$rng.Next(0, $dotColors.Count)])
    $alpha = $rng.Next(28, 90)
    $dot = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb($alpha, $color))
    $graphics.FillEllipse($dot, $x, $y, $size, $size)
    $dot.Dispose()
  }

  # translucent card
  $cardWidth = [int]($Width * 0.78)
  $cardHeight = [int]($Height * 0.42)
  $cardX = [int](($Width - $cardWidth) / 2)
  $cardY = [int](($Height - $cardHeight) / 2)
  $cardBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(214, 255, 255, 255))
  $cardPath = New-Object System.Drawing.Drawing2D.GraphicsPath
  $radius = 40
  $cardPath.AddArc($cardX, $cardY, $radius, $radius, 180, 90)
  $cardPath.AddArc($cardX + $cardWidth - $radius, $cardY, $radius, $radius, 270, 90)
  $cardPath.AddArc($cardX + $cardWidth - $radius, $cardY + $cardHeight - $radius, $radius, $radius, 0, 90)
  $cardPath.AddArc($cardX, $cardY + $cardHeight - $radius, $radius, $radius, 90, 90)
  $cardPath.CloseFigure()
  $graphics.FillPath($cardBrush, $cardPath)

  $center = New-Object System.Drawing.StringFormat
  $center.Alignment = [System.Drawing.StringAlignment]::Center
  $center.LineAlignment = [System.Drawing.StringAlignment]::Center

  $badgeFont = New-Object System.Drawing.Font('Segoe UI', [int]($Height * 0.062), [System.Drawing.FontStyle]::Regular)
  $titleFont = New-Object System.Drawing.Font('Segoe UI', [int]($Height * 0.075), [System.Drawing.FontStyle]::Bold)
  $subFont = New-Object System.Drawing.Font('Segoe UI', [int]($Height * 0.031), [System.Drawing.FontStyle]::Regular)
  $ink = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#2a1a30'))
  $soft = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#6b5b71'))
  $accent = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml($ColorB))

  $badgeRect = New-Object System.Drawing.RectangleF(0, ($cardY + $cardHeight * 0.04), $Width, ($cardHeight * 0.20))
  $graphics.DrawString($Badge, $badgeFont, $accent, $badgeRect, $center)

  $titleRect = New-Object System.Drawing.RectangleF(20, ($cardY + $cardHeight * 0.24), ($Width - 40), ($cardHeight * 0.34))
  $graphics.DrawString($Title, $titleFont, $ink, $titleRect, $center)

  $subRect = New-Object System.Drawing.RectangleF(20, ($cardY + $cardHeight * 0.60), ($Width - 40), ($cardHeight * 0.34))
  $graphics.DrawString($Sub, $subFont, $soft, $subRect, $center)

  $graphics.Dispose()
  $bg.Dispose()
  $cardBrush.Dispose()
  $cardPath.Dispose()
  $center.Dispose()
  $badgeFont.Dispose()
  $titleFont.Dispose()
  $subFont.Dispose()
  $ink.Dispose()
  $soft.Dispose()
  $accent.Dispose()

  $bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  $bitmap.Dispose()
}

New-Poster -Path "$root\photos\shivani.jpg" -Width 800 -Height 1000 -Title 'Shivani' -Sub 'Turning 8 - Lego architect, unicorn whisperer' -ColorA '#ffe4ee' -ColorB '#e9407b' -Badge 'Birthday girl'
New-Poster -Path "$root\photos\shivangi.jpg" -Width 800 -Height 1000 -Title 'Shivangi' -Sub 'Turning 6 - doll mummy, puzzle queen' -ColorA '#ece8ff' -ColorB '#7a5af8' -Badge 'Birthday girl'
New-Poster -Path "$root\photos\shivanshi.jpg" -Width 800 -Height 1000 -Title 'Shivanshi' -Sub 'Turning 4 - chief balloon officer' -ColorA '#dcf7f2' -ColorB '#0f9d8f' -Badge 'Birthday girl'
New-Poster -Path "$frames\intro.jpg" -Width 1280 -Height 720 -Title 'Three little stars' -Sub 'Shivani - Shivangi - Shivanshi are turning 8, 6 and 4' -ColorA '#fff2f7' -ColorB '#e9407b' -Badge 'Birthday invitation'

$ffmpeg = if ($env:FFMPEG_PATH) { $env:FFMPEG_PATH } else { 'C:\ffmpeg\bin\ffmpeg.exe' }
if (-not (Test-Path $ffmpeg)) { throw "ffmpeg not found at $ffmpeg - set FFMPEG_PATH or edit scripts/make-assets.ps1" }
$jobs = @(
  @{ In = "$root\photos\shivani.jpg"; Out = "$root\videos\shivani.mp4"; W = 720; H = 900 },
  @{ In = "$root\photos\shivangi.jpg"; Out = "$root\videos\shivangi.mp4"; W = 720; H = 900 },
  @{ In = "$root\photos\shivanshi.jpg"; Out = "$root\videos\shivanshi.mp4"; W = 720; H = 900 },
  @{ In = "$frames\intro.jpg"; Out = "$root\videos\intro.mp4"; W = 960; H = 540 }
)

foreach ($job in $jobs) {
  $filter = "scale=$($job.W):$($job.H):force_original_aspect_ratio=decrease,pad=$($job.W):$($job.H):(ow-iw)/2:(oh-ih)/2,format=yuv420p"
  & $ffmpeg -y -loglevel error -loop 1 -i $job.In -t 4 -r 24 -vf $filter -c:v libx264 -preset veryfast -crf 26 -movflags +faststart $job.Out
  if ($LASTEXITCODE -ne 0) { Write-Output "encode failed: $($job.Out)" }
}

Get-ChildItem "$root\photos", "$root\videos" | ForEach-Object { '{0,-46} {1,8} bytes' -f $_.Name, $_.Length }
