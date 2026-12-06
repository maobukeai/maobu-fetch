# 生成猫步下载器 NSIS 方案 A（Win11 极简一键安装卡）品牌图片：
# header 150x57（纯白底与 MUI2 顶栏无缝融合）/ sidebar 164x314（与主程序侧栏 #F1F2F4 同源，24bpp BMP）
Add-Type -AssemblyName System.Drawing

$dir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$iconPath = Join-Path $dir "icons\128x128.png"
$headerBg = [System.Drawing.Color]::FromArgb(0xFF, 0xFF, 0xFF)
$sideBg = [System.Drawing.Color]::FromArgb(0xF1, 0xF2, 0xF4)
$borderColor = [System.Drawing.Color]::FromArgb(0xE2, 0xE5, 0xEC)
$accentColor = [System.Drawing.Color]::FromArgb(0x1D, 0x5B, 0xD6)
$mainColor = [System.Drawing.Color]::FromArgb(0x11, 0x18, 0x27)
$subColor = [System.Drawing.Color]::FromArgb(0x6B, 0x72, 0x80)

function Save-Bmp24($bmp, $path) {
  $rect = New-Object System.Drawing.Rectangle(0, 0, $bmp.Width, $bmp.Height)
  $locked = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadWrite, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $out = New-Object System.Drawing.Bitmap($bmp.Width, $bmp.Height, $locked.Stride, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb, $locked.Scan0)
  $out.Save($path, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $out.Dispose()
  $bmp.UnlockBits($locked)
}

# ---- header 150x57：右侧猫图标 + 品牌名（纯白底无缝融合 MUI2 顶栏） ----
$hBmp = New-Object System.Drawing.Bitmap(150, 57)
$hg = [System.Drawing.Graphics]::FromImage($hBmp)
$hg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$hg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$hg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$hg.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
$hg.Clear($headerBg)
$icon = [System.Drawing.Image]::FromFile($iconPath)
$hg.DrawImage($icon, (150 - 12 - 34), 11, 34, 34)
$icon.Dispose()
$fontH = New-Object System.Drawing.Font("Microsoft YaHei UI", 12, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$fontHSub = New-Object System.Drawing.Font("Segoe UI", 9, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$brushMain = New-Object System.Drawing.SolidBrush($mainColor)
$brushSub = New-Object System.Drawing.SolidBrush($subColor)
$fmtRight = New-Object System.Drawing.StringFormat
$fmtRight.Alignment = [System.Drawing.StringAlignment]::Far
$hg.DrawString("猫步下载器", $fontH, $brushMain, (150 - 12 - 34 - 8), 14, $fmtRight)
$hg.DrawString("Maobu Fetch", $fontHSub, $brushSub, (150 - 12 - 34 - 8), 31, $fmtRight)
$hg.Dispose()
Save-Bmp24 $hBmp (Join-Path $dir "installer-header.bmp")
$hBmp.Dispose()

# ---- sidebar 164x314：Win11 极简侧栏（用于安装/卸载完成页） ----
$sBmp = New-Object System.Drawing.Bitmap(164, 314)
$sg = [System.Drawing.Graphics]::FromImage($sBmp)
$sg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$sg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$sg.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
$sg.Clear($sideBg)
$brushAccent = New-Object System.Drawing.SolidBrush($accentColor)
$sg.FillRectangle($brushAccent, 0, 0, 164, 3)
$penBorder = New-Object System.Drawing.Pen($borderColor, 1)
$sg.DrawLine($penBorder, 163, 0, 163, 314)
$icon2 = [System.Drawing.Image]::FromFile($iconPath)
$sg.DrawImage($icon2, ((164 - 76) / 2), 68, 76, 76)
$icon2.Dispose()
$fmtCenter = New-Object System.Drawing.StringFormat
$fmtCenter.Alignment = [System.Drawing.StringAlignment]::Center
$fontTitle = New-Object System.Drawing.Font("Microsoft YaHei UI", 18, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$fontSub = New-Object System.Drawing.Font("Segoe UI", 11, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$fontFeat = New-Object System.Drawing.Font("Microsoft YaHei UI", 11, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$sg.DrawString("猫步下载器", $fontTitle, $brushMain, 82, 160, $fmtCenter)
$sg.DrawString("Maobu Fetch", $fontSub, $brushSub, 82, 188, $fmtCenter)
$sg.DrawLine($penBorder, 32, 224, 132, 224)
$sg.DrawString("本地优先 · 断点续传", $fontFeat, $brushSub, 82, 240, $fmtCenter)
$sg.DrawString("浏览器接管 · BT / 媒体", $fontFeat, $brushSub, 82, 260, $fmtCenter)
$sg.DrawString("开源免费 · 零捆绑", $fontFeat, $brushSub, 82, 280, $fmtCenter)
$sg.Dispose()
Save-Bmp24 $sBmp (Join-Path $dir "installer-sidebar.bmp")
$sBmp.Dispose()

Write-Host "branding BMPs generated"
