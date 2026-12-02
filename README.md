<div align="center">

<img src="extension/src/icon128.png" width="76" height="76" alt="猫步下载器 (Maobu Fetch) 图标" />

# 猫步下载器 · Maobu Fetch

<p>
  <b>面向 Windows 10/11 与 Android 8.0+ 的本地优先、高效紧凑型多线程 &amp; BT/磁力下载管理器</b>
</p>

[![Latest Release](https://img.shields.io/github/v/release/maobukeai/maobu-fetch?label=release&color=0067c0)](https://github.com/maobukeai/maobu-fetch/releases/latest)
[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078d4?logo=windows&logoColor=white)](https://github.com/maobukeai/maobu-fetch/releases/latest)
[![Android](https://img.shields.io/badge/Android-8.0%2B%20ARM64-3ddc84?logo=android&logoColor=black)](mobile/README.md)
[![Tauri](https://img.shields.io/badge/Tauri-v2-24C8D8?logo=tauri&logoColor=white)](https://tauri.app)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![Rust](https://img.shields.io/badge/Rust-1.80%2B-1f2328?logo=rust&logoColor=white)](https://www.rust-lang.org)
[![License](https://img.shields.io/badge/license-MIT-16814c)](LICENSE)

[下载安装包](https://github.com/maobukeai/maobu-fetch/releases/latest) · [下载浏览器扩展](https://github.com/maobukeai/maobu-fetch/releases/latest) · [核心能力](#核心能力) · [界面预览](#界面预览) · [扩展安装](#浏览器扩展安装与配对) · [开发与构建](#开发与构建指南) · [发布记录](https://github.com/maobukeai/maobu-fetch/releases)

</div>

---

## 项目简介

Android 手机可在本项目的 [Android 版使用说明](mobile/README.md) 中找到本地 APK、支持的机型和分享下载操作。

**猫步下载器（Maobu Fetch）** 是一款遵循 **本地优先（Local-First）** 原则打造的 Windows 原生下载管理器。桌面内核基于 Rust 与 Tauri v2，界面层采用紧凑高效的 React + TypeScript 实现，不绑定账号、不经过云端中转、不依赖外部下载守护进程，所有任务队列、会话快照与下载数据均保留在本地设备。

> [!NOTE]
> **本地优先承诺**：零广告、零遥测、零强制登录、零与下载无关的后台请求。Windows 基础安装包仅 **5–8 MB**（远低于 30 MB 上限），Android 手机默认提供 `arm64-v8a` 瘦身安装包，普通 HTTP 与 BT/磁力开箱即用。

---

## 核心能力

- **HTTP Range 并发分片内核**：支持 `1 / 2 / 4 / 8 / 16 / 32` 路并发 Range 请求，严格校验 `206` 与 `Content-Range` 起止偏移；支持有界窗口精确续接、ETag / Last-Modified 变更检测、临时文件原子替换及下载完成 SHA-256 哈希比对。
- **原生纯 Rust `librqbit` BT/磁力引擎**：进程内嵌入式运行，无需额外下载或启动外部二进制；支持磁力 URI 与 `.torrent` 种子解析、元数据拉取前“待获取”隔离、文件勾选、fastresume 持久化恢复、默认关闭做种（按需显式开启）以及基于统一速率限制器的上下行限速（详见 [MAOBU-PATCHES.md](src-tauri/vendor/librqbit/MAOBU-PATCHES.md)）。
- **本地安全桥与 Chrome / Edge MV3 扩展**：桥接服务仅监听 `127.0.0.1:17433`，通过精确扩展 Origin 校验、6 位一次性配对码、持久令牌与 HMAC-SHA256 请求签名隔离非授权调用；桌面端离线时自动回退浏览器原生下载，并支持当前站点快捷规则、临时暂停接管与网页批量资源提取器。
- **Android 移动端与按需局域网链接投递**：Android 版（`mobile/`）复用同一 Rust 下载与流媒体内核，提供紧凑三标签页架构（下载任务 / 媒体库 / 应用设置）及内置视频播放器与看图器；支持通过**按需临时局域网投递（`maobu-lan://v1`）**在桌面端与手机端间扫码或复制口令安全互传下载链接（默认关闭、5 分钟自动停服、HMAC-SHA256 防重放、绝不静默下载）。
- **按需解耦媒体组件与网盘管线**：`yt-dlp`、`FFmpeg / FFprobe`、桌面端 `Deno` 运行时与移动端 PyPI `yt-dlp` wheel 均不打包进基础安装包，仅在用户确认后按需校验 SHA-256 下载至应用数据目录；支持主流视频站、直播录制与部分网盘分享解析及分离音视频混流（可用清晰度与站点风控以实际返回为准，DRM 与受保护内容明确拒绝处理）。
- **内置影院播放器、看图器与桌面轻窗**：双击媒体即可在独立轻量播放器（200% 软增益、外挂字幕、跳过片头片尾、播放列表）与中性石墨灰看图器（像素锚定缩放、缩略图胶卷、属性抽屉）中查看；配备 `224×28` 桌面边缘进度条与独立桌面完成提醒卡。
- **Windows 11 效率型界面规范**：保留 `184px` 分类导航、约 `40px` 快捷命令栏、`36px / 32px` 紧凑任务行与可折叠结构化详情抽屉，自动跟随系统深浅色与 `100% / 125%+` DPI 缩放。

---

## 界面预览

以下预览图支持 **GitHub 浅色 / 深色主题自动适配**，展示桌面端与浏览器扩展的最新实际渲染效果。

### 1. 主工作台、实时速度曲线与并发分片调度

选中任务即可展开右侧结构化详情抽屉，实时查看最近 5 分钟速度采样曲线、核心属性与每路 HTTP 分片（1–32 路）或 BT 节点状态。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/01_hero_workspace_dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/01_hero_workspace_light.webp" />
  <img src="docs/assets/01_hero_workspace_light.webp" alt="猫步下载器主工作台与并发分片详情" width="100%" />
</picture>

### 2. 结构化新建任务弹窗与多维高级筛选

支持多行与序号批量链接、链接规范化、前置可用空间/断点预检、并发连接滑块及重名策略；高级筛选面板可按状态、来源、标签、域名与体积区间组合过滤并保存为快捷视图。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/02_composer_and_filter_dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/02_composer_and_filter_light.webp" />
  <img src="docs/assets/02_composer_and_filter_light.webp" alt="新建任务弹窗与高级筛选面板" width="100%" />
</picture>

### 3. Chrome / Edge MV3 扩展弹窗与批量资源提取器

弹窗实时反馈本地桥安全连接状态与桌面端下载进度，提供当前站点快捷决策（总是接管 / 总是放行 / 抓取资源 / 内存级流嗅探）与一次性登录态传递；批量提取器支持按视频、音频、压缩包、安装包、图片、文档、磁力及正则实时筛选发送。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/03_extension_suite_dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/03_extension_suite_light.webp" />
  <img src="docs/assets/03_extension_suite_light.webp" alt="Chrome 与 Edge MV3 扩展弹窗及批量链接提取器" width="100%" />
</picture>

### 4. 内置影院播放器与猫步原生看图器

专为沉浸观影与高速阅图打造的独立暗色窗体：播放器支持浮动 Dock 播控、200% 音量增益、ASS/SRT 外挂字幕与剧集片头片尾记忆；看图器采用中性石墨灰画布，支持滚轮光标锚定缩放、缩略图胶卷与图片元数据抽屉。

<div align="center">
  <img src="docs/assets/04_player_and_viewer.webp" alt="内置影院播放器与猫步原生看图器" width="100%" />
</div>

### 5. 桌面边缘悬浮进度窗与独立完成提醒卡

无需频繁切回主窗口：下载期间可在桌面角落折叠为 `224×28` 极简进度条，悬停展开多任务控制面板；任务完成时弹出独立桌面完成提醒卡，支持一键打开文件、定位文件夹、查看详情及可暂停的自动关闭倒计时。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/05_floating_and_completion_dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/05_floating_and_completion_light.webp" />
  <img src="docs/assets/05_floating_and_completion_light.webp" alt="桌面悬浮进度窗与独立完成提醒卡" width="100%" />
</picture>

### 6. 融合设置工作台与平台兼容矩阵

系统设置划分为「核心配置」「扩展与自动化」「界面与交互」「系统维护」四大分组共 17 个分区，支持即时搜索定位；媒体组件与主流平台兼容状态一目了然，拒绝静默降级与未校验组件。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/06_settings_workbench_dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/06_settings_workbench_light.webp" />
  <img src="docs/assets/06_settings_workbench_light.webp" alt="下载与并发设置工作台" width="100%" />
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/07_platform_matrix_dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/07_platform_matrix_light.webp" />
  <img src="docs/assets/07_platform_matrix_light.webp" alt="媒体组件按需管理与平台兼容矩阵" width="100%" />
</picture>

### 7. Android 移动端实机界面（17.4 MB 瘦身 APK · 原生硬解影院播放）

移动端（`mobile/`）复用同一套 Rust HTTP / BT(uTP + 2-hop DHT) / 流媒体核心引擎，提供 `arm64-v8a` 瘦身安装包、Android Adaptive 桌面图标、SAF 下载目录自动分类落盘、桌面同款「精密影院浮岛」原生硬解播放器（支持 H.265/HEVC、FLV 无损秒转 MP4、画中画 PiP 与多音轨切换）、按需自动更新及 15 平台验证矩阵。

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/assets/mobile_tasks_light.webp" alt="Android 移动端任务队列与滑动状态栏" width="100%" />
      <sub>任务列表 · 滑动分段筛选与快捷菜单</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/assets/mobile_settings_dark.webp" alt="Android 移动端深色设置与下载目录管理" width="100%" />
      <sub>深色主题 · SAF 下载目录与滑动开关</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/assets/mobile_about_matrix.webp" alt="Android 移动端关于页与 15 平台验证矩阵" width="100%" />
      <sub>关于与更新 · 15 平台实时验证矩阵</sub>
    </td>
  </tr>
</table>

<div align="center">
  <img src="docs/assets/mobile_player_cinema.webp" alt="Android 移动端横屏沉浸精密影院浮岛与 FLV 原生硬解实播" width="100%" />
  <sub>横屏沉浸精密影院浮岛 · FLV 无损重封装 60fps 原生硬解播放</sub>
</div>

---

## 浏览器扩展安装与配对

1. **下载扩展包**：前往 [GitHub Releases](https://github.com/maobukeai/maobu-fetch/releases/latest) 下载 `maobu-fetch-extension-v{version}.zip`（或通用兼容包 `extension.zip`）并解压至本地目录（也可在客户端 **设置 → 关于** 中一键下载托管解压）。
2. **开启开发者模式**：
   - **Chrome**：打开 `chrome://extensions/`，开启右上角 **开发者模式**。
   - **Edge**：打开 `edge://extensions/`，开启左侧 **开发者模式**。
3. **加载扩展**：点击 **加载已解压的扩展程序**，选中包含 `manifest.json` 的解压目录。
4. **安全配对授权**：打开客户端 **设置 → 浏览器** 查看 6 位一次性配对码，在扩展弹窗中输入完成 HMAC-SHA256 绑定。

---

## 设置与机制说明

<details>
<summary>展开查看：通知提醒策略、下载并发控制、BT 隐私声明与媒体组件边界</summary>

- **完成提醒方式（设置 → 常规 → 通知与提示音）**：默认使用 **独立桌面提示窗**，显示在桌面右下角，可快捷打开文件、打开文件夹或跳转任务详情，多条提醒依次队列呈现，支持 15 / 30 / 60 秒后自动关闭（鼠标悬停或焦点停留自动暂停倒计时）或设为手动关闭；切换为 **Windows 系统通知** 时，外观、横幅与停留时间由系统控制并收入通知中心。每次完成仅发送一种提醒。
- **下载与磁盘保护**：支持全局最大并发任务数、`1–32` 单任务连接数、统一覆盖 HTTP 与 BT 的全局/分时段/单任务限速、重名策略（`rename / overwrite / skip`）、低内存保护以及 `.lumaget` 孤立缓存巡检清理。
- **BT / 磁力隐私说明**：BT 下载基于进程内纯 Rust `librqbit` 引擎运行，连接 Tracker 与 peers 时会按 BitTorrent 协议特性暴露本机公网 IP；任务完成后默认停止上传，仅当用户显式开启做种策略后才会继续做种。
- **按需媒体增强组件**：`yt-dlp`、`FFmpeg / FFprobe`、桌面端 `Deno` 运行时与移动端 PyPI `yt-dlp` wheel 仅在用户确认后按固定可信来源与 SHA-256 清单下载安装到应用数据目录，支持系统 `PATH` 自动探测与手动更新检查（只检查提醒，不后台静默覆盖）。
- **按需临时局域网链接投递**：仅在用户显式打开桌面端“局域网传链”弹窗时临时监听本机私有局域网随机端口（5 分钟超时或关窗即停），采用 256-bit 一次性随机密钥与 HMAC-SHA256 防重放校验，不开放公网监听，也不影响 `127.0.0.1:17433` 扩展桥。

</details>

---

## 开发与构建指南

### 环境要求

- **操作系统**：Windows 10 / 11 (x64)
- **Node.js**：`v20.0.0+`
- **pnpm**：`v9.0.0+`
- **Rust**：`1.80.0+`（`x86_64-pc-windows-msvc`）
- **C++ 构建工具**：Visual Studio Build Tools & Windows 10/11 SDK（含 `rc.exe`）

### 本地开发与测试

```powershell
# 1. 克隆仓库并安装依赖
git clone https://github.com/maobukeai/maobu-fetch.git
cd maobu-fetch
pnpm install

# 2. 启动前端与 Tauri 桌面端开发模式
pnpm tauri dev

# 3. 运行桌面端与扩展校验（TypeScript + 原生契约 + 扩展模拟测试）
pnpm run check

# 4. 运行移动端前端、解析脚本与原生单测
pnpm run check:mobile

# 5. 运行 Rust 内核、SQLite 迁移、BT 引擎及本地 Range 测试
cargo test --manifest-path src-tauri\Cargo.toml

# 6. 构建前端与扩展产物
pnpm run build
pnpm run extension:build
```

Android 端构建与模拟器验收说明见 [mobile/BUILD.md](mobile/BUILD.md)。

### 发布打包

```powershell
# 编译前端、嵌入资源并生成 Windows NSIS / MSI 基础安装包
pnpm tauri build
```

安装包输出至 `src-tauri/target/release/bundle/nsis/` 与 `src-tauri/target/release/bundle/msi/`。

---

## 开源许可证

本项目基于 [MIT License](LICENSE) 开源。

<div align="center">
  <sub>Made by <a href="https://github.com/maobukeai">maobukeai</a> · Designed for Windows 10/11</sub>
</div>
