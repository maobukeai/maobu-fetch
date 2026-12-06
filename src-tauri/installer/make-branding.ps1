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

# ---- WiX MSI banner 493x58：纯白顶栏 + 右侧猫步品牌标识 + 底部细分割线 ----
$wbBmp = New-Object System.Drawing.Bitmap(493, 58)
$wbg = [System.Drawing.Graphics]::FromImage($wbBmp)
$wbg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$wbg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$wbg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$wbg.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
$wbg.Clear($headerBg)
$icon3 = [System.Drawing.Image]::FromFile($iconPath)
$wbg.DrawImage($icon3, (493 - 14 - 34), 12, 34, 34)
$icon3.Dispose()
$wbg.DrawString("猫步下载器", $fontH, $brushMain, (493 - 14 - 34 - 8), 15, $fmtRight)
$wbg.DrawString("Maobu Fetch", $fontHSub, $brushSub, (493 - 14 - 34 - 8), 32, $fmtRight)
$wbg.DrawLine($penBorder, 0, 57, 493, 57)
$wbg.Dispose()
Save-Bmp24 $wbBmp (Join-Path $dir "wix-banner.bmp")
$wbBmp.Dispose()

# ---- WiX MSI dialog 493x312：左 164px 猫步侧栏 + 右纯白内容区（彻底替换默认暗红光盘图） ----
$wdBmp = New-Object System.Drawing.Bitmap(493, 312)
$wdg = [System.Drawing.Graphics]::FromImage($wdBmp)
$wdg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$wdg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$wdg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$wdg.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
$wdg.Clear($headerBg)
$brushSide = New-Object System.Drawing.SolidBrush($sideBg)
$wdg.FillRectangle($brushSide, 0, 0, 164, 312)
$wdg.FillRectangle($brushAccent, 0, 0, 164, 3)
$wdg.DrawLine($penBorder, 164, 0, 164, 312)
$icon4 = [System.Drawing.Image]::FromFile($iconPath)
$wdg.DrawImage($icon4, ((164 - 76) / 2), 64, 76, 76)
$icon4.Dispose()
$wdg.DrawString("猫步下载器", $fontTitle, $brushMain, 82, 156, $fmtCenter)
$wdg.DrawString("Maobu Fetch", $fontSub, $brushSub, 82, 184, $fmtCenter)
$wdg.DrawLine($penBorder, 32, 220, 132, 220)
$wdg.DrawString("本地优先 · 断点续传", $fontFeat, $brushSub, 82, 236, $fmtCenter)
$wdg.DrawString("浏览器接管 · BT / 媒体", $fontFeat, $brushSub, 82, 256, $fmtCenter)
$wdg.DrawString("开源免费 · 零捆绑", $fontFeat, $brushSub, 82, 276, $fmtCenter)
$wdg.Dispose()
Save-Bmp24 $wdBmp (Join-Path $dir "wix-dialog.bmp")
$wdBmp.Dispose()

Write-Host "branding BMPs generated (NSIS + WiX MSI)"
