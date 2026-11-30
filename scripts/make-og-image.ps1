Add-Type -AssemblyName System.Drawing

$repoRoot = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { (Get-Location).Path }
$outPath = Join-Path $repoRoot 'public\assets\og-landing.png'
$width = 1200
$height = 630

$bitmap = New-Object System.Drawing.Bitmap($width, $height)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

$rect = New-Object System.Drawing.Rectangle(0, 0, $width, $height)
$background = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  $rect,
  [System.Drawing.ColorTranslator]::FromHtml('#7A5AF8'),
  [System.Drawing.ColorTranslator]::FromHtml('#FF6B9D'),
  15
)
$graphics.FillRectangle($background, $rect)

$rng = New-Object System.Random(12)
$confettiColors = @('#FFC93C', '#FFFFFF', '#FFD3E6', '#E8E2FF')
for ($i = 0; $i -lt 42; $i++) {
  $size = $rng.Next(8, 26)
  $x = $rng.Next(20, $width - $size - 20)
  $y = $rng.Next(20, $height - $size - 20)
  $color = [System.Drawing.ColorTranslator]::FromHtml($confettiColors[$rng.Next(0, $confettiColors.Count)])
  $alpha = $rng.Next(45, 145)
  $brush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb($alpha, $color))
  $graphics.FillEllipse($brush, $x, $y, $size, $size)
  $brush.Dispose()
}

$cardX = 70
$cardY = 68
$cardW = 1060
$cardH = 494
$radius = 42
$cardBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(238, 255, 250, 253))
$cardPath = New-Object System.Drawing.Drawing2D.GraphicsPath
$cardPath.AddArc($cardX, $cardY, $radius, $radius, 180, 90)
$cardPath.AddArc($cardX + $cardW - $radius, $cardY, $radius, $radius, 270, 90)
$cardPath.AddArc($cardX + $cardW - $radius, $cardY + $cardH - $radius, $radius, $radius, 0, 90)
$cardPath.AddArc($cardX, $cardY + $cardH - $radius, $radius, $radius, 90, 90)
$cardPath.CloseFigure()
$graphics.FillPath($cardBrush, $cardPath)

$brandFont = New-Object System.Drawing.Font('Segoe UI', 24, [System.Drawing.FontStyle]::Bold)
$titleFont = New-Object System.Drawing.Font('Segoe UI', 46, [System.Drawing.FontStyle]::Bold)
$subFont = New-Object System.Drawing.Font('Segoe UI', 24, [System.Drawing.FontStyle]::Regular)
$badgeFont = New-Object System.Drawing.Font('Segoe UI', 16, [System.Drawing.FontStyle]::Bold)
$ink = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#2A1A30'))
$muted = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#6B5673'))
$pink = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#C92D68'))
$yellow = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#FFC93C'))
$white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)

$graphics.DrawString('LITTLE MUNCHKINS', $badgeFont, $pink, 122, 116)
$graphics.FillEllipse($yellow, 132, 166, 54, 54)
$graphics.FillEllipse($white, 133, 167, 52, 52)
$graphics.FillEllipse($yellow, 141, 175, 36, 36)

$title = "Your child's celebration`ndeserves its own website"
$titleRect = New-Object System.Drawing.RectangleF(122, 242, 875, 142)
$graphics.DrawString($title, $titleFont, $ink, $titleRect)

$subtitle = 'Six beautiful themes  •  Drive photos  •  Private guest links  •  RSVPs'
$graphics.DrawString($subtitle, $subFont, $muted, 124, 406)
$graphics.DrawString('littlemunchkins.in', $brandFont, $pink, 122, 464)

$stampBrush = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#FFF7FB'))
$graphics.FillEllipse($stampBrush, 858, 420, 190, 94)
$stampFont = New-Object System.Drawing.Font('Segoe UI', 18, [System.Drawing.FontStyle]::Bold)
$stampRect = New-Object System.Drawing.RectangleF(858, 447, 190, 40)
$center = New-Object System.Drawing.StringFormat
$center.Alignment = [System.Drawing.StringAlignment]::Center
$center.LineAlignment = [System.Drawing.StringAlignment]::Center
$graphics.DrawString('Party starts here', $stampFont, $pink, $stampRect, $center)

$bitmap.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)

$stampBrush.Dispose()
$stampFont.Dispose()
$yellow.Dispose()
$white.Dispose()
$pink.Dispose()
$muted.Dispose()
$ink.Dispose()
$badgeFont.Dispose()
$subFont.Dispose()
$titleFont.Dispose()
$brandFont.Dispose()
$cardPath.Dispose()
$cardBrush.Dispose()
$background.Dispose()
$graphics.Dispose()
$bitmap.Dispose()

Write-Output "Wrote $outPath"
