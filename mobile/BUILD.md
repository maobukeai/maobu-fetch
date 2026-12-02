# 构建猫步下载器 Android 版

手机用户可直接安装交付目录中的 APK。构建环境使用 Windows、JDK 17 或 21、Node.js、项目指定的 pnpm、Rust 和 Python 3.12。Windows Python Launcher 的 `py -3.12` 用于编译增强解析的本地调用模块。安装 Android SDK Platform 35、Build Tools 35.0.0、Platform Tools 和 NDK 26.3.11579264 后，把 `ANDROID_HOME` 指向 SDK。脚本也会查找 Windows 用户的默认 SDK 目录。

Windows 默认把 Rust 中间文件写在 `%LOCALAPPDATA%\MaobuFetch\build\android-cargo`，以兼容中文项目目录。如果 Windows 用户目录本身也含中文，可将环境变量 `MAOBU_ANDROID_CARGO_TARGET` 指向仅含英文和数字的绝对目录。

首次构建时在项目根目录执行以下命令。

```powershell
pnpm install --frozen-lockfile
rustup target add aarch64-linux-android x86_64-linux-android
cargo install cargo-ndk --version 4.1.2 --locked
pwsh -NoProfile -File mobile\build.ps1
```

后续只需运行最后一行。上例使用 PowerShell 7，使用 Windows 自带的 PowerShell 5.1 时可改用 `powershell -NoProfile -ExecutionPolicy Bypass -File mobile\build.ps1`。依赖已下载时可传入 `-Offline` 让 Gradle 使用本地缓存。

`mobile\build.ps1` 支持 `-Abi` 参数按需裁剪架构：

- 默认 `-Abi arm64-v8a`：输出面向主流 64 位 ARM 真机的瘦身包（`maobu-fetch-android-v{version}-arm64-v8a.apk`，较双架构包体积缩减约 46%）。
- `-Abi x86_64`：输出面向 Android x86_64 模拟器的单架构包（`maobu-fetch-android-v{version}-x86_64.apk`）。
- `-Abi universal`：同时打包 `arm64-v8a` 与 `x86_64` 双架构（`maobu-fetch-android-v{version}.apk`）。

Gradle Wrapper 会编译前端和所选架构的 Rust 下载内核。APK 支持 Android 8.0 及以上系统，产物与 SHA-256 校验文件在 `releases_out/android/`。构建脚本逐一核对本地库的架构和 16 KB 内存页对齐，验证 APK 签名和 ZIP 对齐，再写入交付目录。

首次签名在当前 Windows 用户的 `%LOCALAPPDATA%\MaobuFetch\signing\` 生成专属发布密钥。以后在同一台电脑、同一 Windows 用户下构建，脚本会复用该密钥，手机可覆盖升级。请备份签名材料，换电脑时需要原密钥及其密码。密码文件使用当前用户的 Windows DPAPI 加密，迁移前可在原电脑上用 `ConvertTo-SecureString` 读取它，使用安全的密码管理器另行保管密码。

## 下载行为验收

上版 v0.10.16 签名 APK 为 71,239,895 字节，SHA-256 为 `a636c246f5d5e5f2fa5eb91717eafe68a888d99617b23fd0ef8d4a3f54514c5e`。该版本在 Android 8、14、15 三台测试设备覆盖安装后，回读的 APK 与交付文件逐字节一致，已有任务保留。后续 Android 独立修订号由 `mobile/gradle.properties` 的 `androidRevision` 指定。每个交付包的实测摘要见同名 `.sha256` 文件。

在项目根目录用以下命令检查 Android 界面、网页媒体识别及安装后的下载内核。界面测试需要本机 Chrome 或 Edge。设备测试需要已连接的测试机或模拟器，以及主机上的 FFmpeg 来生成测试素材。`$device` 填入 `adb devices` 返回的序列号。

```powershell
$device = 'emulator-5554'
$env:ANDROID_SERIAL = $device
if (!$env:ANDROID_HOME) { $env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
pnpm run check:mobile
mobile\gradlew.bat -p mobile -PmaobuAbis=x86_64 :app:installDebug :app:installDebugAndroidTest
powershell -ExecutionPolicy Bypass -File mobile\scripts\test-engine.ps1 -Device $device
```

`pnpm run check:mobile` 会依次执行移动端 TypeScript 类型检查、`media-probe.test.mjs`、`douyin-work.test.mjs`、`media_session.py`、无头浏览器界面回归 `mobile/tests/ui.mjs` 以及 Rust 原生单测（`dash_manifest`、`flv_frames`、`flat_tables`）。

这些测试使用独立的 debug 应用。设备测试会建立可控的 HTTP Range 源、BT Tracker 和 peer，比对真实落盘内容，并在新进程中检查恢复状态。播放器测试用三段纯色视频比对暂停跳转后的实际屏幕和系统剪贴板 PNG，并检查恢复播放后画面是否继续变化。正式 APK 还需覆盖安装上一个同签名版本，检查已有任务、系统分享、打开文件和“另存到手机”。

设备回归包含 `bt_completed_subtitles` 和 `composer_and_tags_bridge`。前者用自建种子和真实分片校验验证同目录字幕归属。后者通过真实 Android 下载弹窗提交普通链接，并经应用界面的原生桥创建和关联标签。两项都可用 `-e mode` 指定名称单独运行。

在专用测试机或模拟器上，还可以分别验证系统剪贴板、B 站目录、X 网页确认与 Telegram 系统分享导入流程（剪贴板用例会写入测试文字）：

```powershell
$adb = Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe'
foreach ($mode in @('clipboard','bili','official','xmedia','telegram_share')) {
    & $adb -s $device shell am instrument -w -e mode $mode app.maobu.fetch.debug.test/app.maobu.fetch.EngineSmokeRunner
}
```

### Android v0.10.29.2

Telegram 官方客户端的「分享文件」可将附件直接交给猫步。使用 `-e mode telegram_share` 运行设备测试，可检查 Android 分享数据、重复附件和无授权文件的处理。共用的导入流程通过 Android 内容提供器读取并保存了真实 W3C PDF，成品为 13,264 字节，SHA-256 为 `3df79d34abbca99308e79cb94461c1893582604d68329a41fd4bec1885e6adb4`。设备测试使用独立提供器，Telegram 账号内的原帖仍需在有保存权限的设备上验收。

签名 APK 为 72,155,740 字节，比前一修订增加 16,384 字节。Android 14 模拟器从 0.10.19.1 覆盖升级后可正常打开，安装文件的校验值与交付文件一致。签名包与已测试的调试包中两个架构的下载内核和前端入口逐字节一致。[校验文件](../releases_out/android/maobu-fetch-android-v0.10.29.2.apk.sha256)

### Android v0.10.17.1

X 原帖的官方解析未返回媒体时，点「免登录解析」可将帖子编号发送给 FxEmbed。成功后先显示画质，选择后再开始下载。官方页面的登录确认仍可使用。FxEmbed 解析请求固定发送到其公开 API，下载交由原有的下载内核直接访问 X 媒体源。

指定样例返回 270p、360p、720p 和 1080p 四档 MP4，以及单独列出的 HLS。正式 APK 经 Android 14 的分享入口打开这条帖后，默认选中 1080p，可以改选 360p。另用公开体育帖走原生调度完成 720p 和 360p 下载。两档均有一条视频轨和一条音轨。720p 为 18,026,188 字节，SHA-256 为 `f7578de8a5bf5478b09a8b7140790e97a5a86887214ac8e52bfff05758cfcf85`。360p 为 6,190,690 字节，SHA-256 为 `388def26d7166b4e3a383682b706ec13d6991072b198698bbda0155312a513cd`。

签名 APK 为 71,559,512 字节，SHA-256 为 `4650fcc2ecd6bd25b036383eb9db704beff263a3e8eee7bd74980080d2122207`。[校验文件](../releases_out/android/maobu-fetch-android-v0.10.17.1.apk.sha256)

### Android v0.10.16.6

Android 的 B 站分轨任务使用固定的 HTTP/2 接收窗口。对 GAMES101 P23 的三条官方音轨线路使用同一代理串行测量，自适应窗口下 6 个大响应都在途中断开。固定窗口的 6 个响应均读满 2,402,426 字节，完整 SHA-256 一致。原任务的代理选择、连接数、断点与带宽限制沿用已有设置。

签名 APK 为 71,559,512 字节，SHA-256 为 `c30b748feea3eab7590a1bed3bb1c52186719e317811a006427dc28bf31f1b41`。两个 ABI 的下载内核与设备测试包逐字节相同。[校验文件](../releases_out/android/maobu-fetch-android-v0.10.16.6.apk.sha256)

在曾连续失败的 Android 14 设备上，使用系统分享将 GAMES101 P23 传入正式版，默认最高可用 480P。通过系统文件选择器保存的 MP4 为 21,681,162 字节，SHA-256 为 `9199eb6c569a368c35e8255dff2631a84a08fbe07c6d21bbde95fb67b06711f2`。与独立核验过音视频逐包内容和时间戳的成片逐字节一致，在第 3、100、197 秒处均可定位并解码。另一台 Android 14 模拟器上的同版下载内核重新完成 P23、《我是不白吃》第 1 集、Mari 合集首项及 B 站直播间 24527385 的录制与保存。

同版在可连接 X 的 Android 14 测试网络上，重新保存了 1280×720 的 BrooklynNets 公开视频，文件为 18,026,188 字节，音视频轨齐全，SHA-256 与前版实测一致。无 X 网络连通性的设备显示了加载超时提示。前台剪贴板测试验证了复制后自动填入、同一内容仅提示一次及关闭识别的行为。复测时“小卷”已下播，应用报告下播状态。该直播间开播期间的实际录制结果见 v0.10.16.3。用户提供的年龄受限 X 原帖仍待具备观看权限的账号核验下载结果。

已直接比对 v0.10.16.3 与本版签名 APK。XPostView、XDirect、TweetMedia 及其内部类共 29 个类、154 个方法的反汇编一致，官方原帖识别脚本和 React 入口也一致。v0.10.16.3 的设备记录覆盖官方年龄提示、登录表单、内容偏好、返回原帖和关闭。尚缺的实测步骤是账号获准显示该帖后，确认猫步能将媒体保存为文件。

### Android v0.10.16.5

B 站部分节点在同一次取链中，对视频开头和后续位置返回不同的 ETag 与修改日期。新建分轨任务会在写分片前检查这种情况；若开头稳定但不同位置冲突，改用单次完整响应，并核对实际写入字节数与探测长度。已有分片的续传仍校验原始验证器。网络中断后重试较长范围时，内核可改用连续的小范围请求，每次校验响应的起止位置、资源总长和验证器，完整后才登记该逻辑分片。

系统文件选择器开启期间，如果 Android 回收了猫步进程，返回应用时会根据原任务和用户选定的文档继续导出。文件选择器前台回收进程的回归脚本在 `mobile/tests/document_export_death.py`。

本版 APK 为 71,559,512 字节，SHA-256 为 `d37b0793f993b8f5501fd71683d4f121e19f380856c17edd51359ab94bf3af85`。Android 8 和 Android 15（16 KB 页大小）模拟器已验证覆盖安装。Android 15 回读的安装包摘要与交付包一致。打开系统文件选择器后主动终止应用进程，再确认保存，1,134 字节的旧任务原件与导出文件 SHA-256 一致。[校验文件](../releases_out/android/maobu-fetch-android-v0.10.16.5.apk.sha256)

Android 8 上，GAMES101 P23 的最高可用 480P 下载得到 21,681,162 字节的 MP4。系统播放器识别时长 203,685 毫秒，完整解码通过。独立下载官方视频与音频原轨后逐包比对，6,098 个视频样本和 8,772 个音频样本的内容、PTS 和 DTS 均一致。成品 SHA-256 为 `9199eb6c569a368c35e8255dff2631a84a08fbe07c6d21bbde95fb67b06711f2`。Android 8/14/15 的运行验证使用 x86_64 模拟器；ARM64 完成编译、签名打包和 ELF 对齐检查，尚未在 ARM 实体手机核验。

### Android v0.10.16.4

B 站 DASH 视频在选定画质后，会保存该视频轨和音轨各自的官方备用线路。主线路传输中断时，手机会自动尝试同一轨道的备用线路。换线时独立获取并校验文件，各线路分别保存恢复记录。远端内容变化仍会停止任务。

旧任务保留原有分片和下载地址。如果从旧版升级后，原有 B 站任务在重试时仍遇到相同的传输中断，可重新分享该集链接，让猫步取得当前有效的主备线路。

签名 APK 为 71,526,744 字节，SHA-256 为 `efd0507e5e35377fe328830bd6bc97162fa8c4c1d803080a91a20f85a80a879f`。签名脚本通过两个 ABI、140 个 ELF 文件、16 KB 对齐和 APK v2/v3 签名检查。Android 14 模拟器上的十次下载内核验收均通过。主视频响应中途截断、主音轨返回 HTTP 503 时，备用线路输出的音视频编码样本与预期逐个一致。模拟远端 ETag 变化时，任务进入“远端资源已变化”状态。用户的 ep334570 和 Mari 短链在新版分别列出 1,109 集和 32 项，默认选择当时可用的 480P，均成功保存并可以拖动播放。[校验文件](../releases_out/android/maobu-fetch-android-v0.10.16.4.apk.sha256)

### Android v0.10.16.3

签名交付包为 71,477,592 字节，SHA-256 为 `f472d25a1b920b39dfc2b24057e7f2b98b8c577cd373d49018c8e1c04f41c179`。签名脚本已检查两个 ABI、140 个 ELF 文件、16 KB 对齐和 APK v2/v3 签名。以下数据来自本次测试当天的官方播放源。[校验文件](../releases_out/android/maobu-fetch-android-v0.10.16.3.apk.sha256)

| 入口 | 设备验证 |
| --- | --- |
| B 站剧集 ep334570 | 返回 1,109 集。当前可用最高 480P 的第 1 集、手选 360P 的第 2 集均已保存。系统播放器显示第 1 集 55,637 ms，可拖动到第 20 秒。 |
| B 站视频合集 BV177Hf6HE5Z | 返回 32 项。Mari 和另选的 Nuke 视频均有 H.264 视频和 AAC 音轨。Mari 时长 83,638 ms，可拖动播放。 |
| B 站多 P 视频 | 已保存 21P 教程的 P10 和短片的 P2，均可播放。另一视频 GAMES101 的 P23 在测试时遇到 CDN 传输中断。 |
| B 站直播间 24527385 | 录制与结束保存实际输出 1280×720 H.264 和 AAC。 |
| 抖音直播“小卷” | 提供四档画质。HLS、FLV 均已录制并解码。FLV 暂停后继续再保存，得到 9.54 秒 1088×1920 视频和 AAC 音轨。 |
| X 公开视频 1349794411333394432 | 最高档下载并导出的文件为 18,026,188 字节，1280×720 H.264 和 AAC。SHA-256 为 `f7578de8a5bf5478b09a8b7140790e97a5a86887214ac8e52bfff05758cfcf85`。 |
| X 年龄受限帖子 | 从系统分享进入猫步后，未登录环境在官方原帖读到 `Age-restricted`。已操作官方登录、内容偏好、返回原帖和关闭。回归用例覆盖确认后继续下载。此帖的账号授权后完整传输需用有权查看该帖的账号核验。 |

Android 8 和 Android 15 的 x86_64 模拟器已从旧版覆盖安装，回读的 APK 与交付文件摘要一致。Android 8 保留了原有任务；Android 15 的 16 KB 页设备保留了四条任务和四个已下载文件，逐一比对 SHA-256 一致。Android 14 已验证覆盖升级和系统分享。ARM64 已完成编译及打包校验，尚未在 ARM 实体手机上运行。

### Android v0.10.16

以下结果可用于复核 v0.10.16 的第三方下载。将作品分享给签名版，在系统文件选择器中另存 MP4，再用 `Get-FileHash -Algorithm SHA256` 检查。记录对应测试当天来源提供的版本，站点日后可能更换编码。

| 公开作品与选项 | 已保存媒体 | SHA-256 |
| --- | --- | --- |
| 抖音短链 `v.douyin.com/qpAHxWnLbQw/`，作品 7504198396488551730 | 71,122,009 字节，1920 × 1080，H.264 + AAC | `2d8d1b2f417b3e22016b4f146b6c5ff47fdeee941f10646eb065bc9ab73c1f37` |
| X 上 BrooklynNets 的帖子 1349794411333394432，选择 480 × 270 | 2,664,147 字节，H.264 + AAC | `71431b4e9eb32d59d89b35d941f1d4235cc90427629c4cf13d747859277694b0` |
| X 上 perrypumas 的帖子 894001459754180609，从四张图中选择第 1 和第 3 张 | 第 1 张为 560,558 字节，2048 × 1536。第 3 张为 310,131 字节，1536 × 2048 | 第 1 张 `ea5b33860a0975fb9766c0a1dd64f141de3be3185cb848db8700e046c7b7e0ce`，第 3 张 `4adfd759c44b99bb5200b6f5334f349f38769f8bee75cf6263cf34675556e48f` |
| 哔哩哔哩作品 BV1Sp4y1n7hn | 667,518 字节，450 × 360，H.264 + AAC | `f55ccd3200b77e9df08fc111c85e2156276da7fc96a53e38ac189065c1435b44` |
| YouTube 作品 jNQXAC9IVRw，增强解析中选择 240p H.264 含音频 | 746,914 字节，320 × 240，H.264 + AAC | `c31064a792df94ce50c159c2d70936902e7e5e40fb0b2413e92b75b5e75a699c` |

Android 8、14、15 的下载与系统文件导出均在 x86_64 模拟器上执行。Android 15 使用 16 KB 内存页。ARM64 库已通过构建、架构和对齐检查，本次没有在 ARM 实体手机上运行。

在断网条件下重试已经保存完整音轨和视频轨的 YouTube 旧任务时，先改坏已保存音轨的一个字节，校验识别了损坏，任务保持失败状态。恢复该字节后重试，设备在本机合并成功。成品的 284 个视频帧和 821 个音频样本与源轨的时间戳逐项一致。

蓝奏作者公开样本通过官方分享页取得的文件为 30,920 字节，与独立取得的文件 SHA-256 相同。百度、夸克、123 云盘和 PikPak 的公开样本分别列出了 274、105、3 和 80 项。百度、夸克和 123 的所选文件受到账号或分享权限限制。PikPak 在测试网络使用代理后能列目录，所选文件没有返回可用直链。这四项的登录后文件传输仍待带相应权限的账号验证。

本版与桌面端分别保存任务和设置。移动端共用桌面 HTTP、BT、网盘及流媒体内核。桌面桥接协议、已有数据库、Windows 应用标识和下载目录沿用原设置。
