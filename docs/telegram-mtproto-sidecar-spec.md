# Telegram MTProto 按需独立 Sidecar 架构与安全规范

> **状态**：架构设计规范（Design Spec）  
> **适用范围**：猫步下载器（Maobu Fetch）Windows 桌面端与 Android 移动端可选扩展能力  
> **前置约束**：严格遵守根目录 [AGENTS.md](../AGENTS.md) §1、§6、§7、§8 强约束

---

## 1. 背景与设计目标

当前猫步下载器的内置 Telegram 模块（`src-tauri/src/media_platforms/telegram.rs` 与 Android `TelegramPublic`）优先采用零登录的官方公开预览（`t.me` embed widget），并在需要账号权限时提供桌面端独立 Telegram Web 授权保存与 Android 端系统分享导入。

对于用户自身账号拥有合法访问与保存权限、但超出公开预览能力边界的场景（如大于 20 MB 的公开频道大附件、或需本人账号登录访问且**未开启内容保护**的群组/频道文件），本规范定义一套基于 **纯 Rust `grammers` 生态** 的**按需独立 Sidecar 组件**（`maobu-tg-mtproto`），满足以下目标：

1. **严格解耦、基础包零膨胀**：Sidecar **绝不打包**进入 Windows 基础安装包（NSIS/MSI < 30 MB）或 Android 基础 APK；仅在用户明确触发并确认后按需下载至应用数据目录。
2. **供应链可验证**：采用独立可复现构建管线、固定版本、可信官方发布源与双重 SHA-256 强校验（压缩归档包 + 展开后二进制）。**在真实构建发布并经 `Get-FileHash` 实测前，严禁在主仓库代码中预置占位哈希或虚构下载地址。**
3. **本地加密与最小权限**：MTProto 会话密钥在 Windows 上使用 DPAPI 加密、在 Android 上使用 Android Keystore (`AES-256-GCM`) 加密，绝不明文落盘，绝不上传第三方服务器。
4. **内容保护红线**：强制尊重 Telegram 频道、群组与单条消息的 `noforwards` 标志，严禁任何绕过受保护内容的尝试。

### 明确非目标（Non-Goals）
- 不绕过 Telegram 内容保护（`noforwards` / DRM）；
- 不提供账号云同步、后台常驻保活、自动监听频道刷量或自动转发功能；
- 不监听任何 TCP/UDP 外部网络端口（禁止开设本地 HTTP/WS 服务供其他进程访问）。

---

## 2. 架构与进程通信契约

### 2.1 运行形态
- **核心技术栈**：纯 Rust，基于 `grammers-client`、`grammers-mtsender`、`grammers-session`、`grammers-tl-types`（零 C/C++ TDLib 动态库依赖，降低跨平台编译体积与 ABI 风险）。
- **生命周期**：按需拉起、空闲自动退出（例如无活动任务 120 秒自动退出）；主程序退出、暂停或取消任务时立即通知优雅关闭并在超时后终止子进程。
- **平台部署**：
  - **Windows 桌面端**：独立可执行文件 `maobu-tg-mtproto.exe`，存放于 `<app_data_dir>/tools/tg-mtproto-<version>/`。
  - **Android 移动端**：遵循 Android SELinux `W^X` 与 `noexec` 应用数据目录限制，不可直接从 `filesDir` 执行下载的 ELF 二进制；Android 端后续采用 **Play Feature Delivery / 独立可校验动态模块或独立签名的伴生插件 APK（AIDL + 签名级权限绑定）**，由主 App 校验伴生包签名指纹与版本后再通过绑定服务通信。

### 2.2 本地 IPC 协议（Windows Sidecar）
- 通信信道仅使用父子进程标准输入输出（`stdin` / `stdout`）的 **NDJSON（每行一条 UTF-8 JSON-RPC 2.0 消息）**；日志仅写脱敏后的非敏感诊断信息至 `stderr`。
- 核心方法集（示例）：
  - `auth.status`：查询当前是否已存在有效本地会话（不返回手机号或密钥明文）；
  - `auth.start_login` / `auth.submit_code` / `auth.submit_password` / `auth.logout`：交互式登录与彻底注销；
  - `message.inspect`：解析 `t.me/<channel>/<id>` 或 `t.me/c/<internal_id>/<id>`，返回附件元数据与 `noforwards` 状态；
  - `media.download`：按指定 `task_id`、输出临时路径、起始偏移（支持断点续传）及字节/秒限速上限流式拉取分块，并通过 `media.progress` 通知事件回传真实字节进度；
  - `media.cancel`：立即中止指定下载并刷新部分状态。
- 所有写盘操作先写临时文件（`.lumaget` 后缀），完整校验长度后由主程序原子替换目标文件（遵守 `AGENTS.md §3 & §7`）。

---

## 3. 构建、发布与清单校验管线

### 3.1 独立可复现构建
- 独立仓库或子工作区目录（与主应用构建解耦，不拖慢桌面/移动端常规编译）。
- 使用 GitHub Actions 官方托管 Runner 在隔离环境中锁定 `Cargo.lock` 构建：
  - Windows：`x86_64-pc-windows-msvc`、`aarch64-pc-windows-msvc`
  - Android（伴生插件模块）：`aarch64-linux-android`、`x86_64-linux-android`
- 每次发布必须同时生成：
  - 单文件 ZIP 归档（归档内仅允许存在唯一目标可执行文件，无子目录、无符号链接）；
  - 对应 `.sha256` 校验清单（包含归档包字节数、归档包 SHA-256、展开后二进制精确字节数、展开后二进制 SHA-256）。

### 3.2 按需安装器强约束（对标 `src-tauri/src/media_tools/deno.rs`）
主程序按需安装器必须严格落实以下全部校验步骤：
1. **显式用户确认**：首次触发时弹窗告知组件来源、版本与磁盘占用，用户点击确认后才发起下载。
2. **磁盘空间预检与代理继承**：检查应用数据目录可用空间（至少覆盖 `archive_bytes + exe_bytes` 余量），复用用户配置的 HTTP/SOCKS 代理。
3. **断点续传、取消与失败清理**：暂存目录使用隐藏安装目录（`.tg-mtproto-<version>.installing`），支持中途取消；非网络错误立即清理暂存残留。
4. **防路径穿越与双重 SHA-256 校验**：
   - 归档下载完成后先校验归档字节数与 SHA-256；
   - 解压时断言归档条目数 `== 1`、文件名精确匹配 `maobu-tg-mtproto.exe`、`enclosed_name()` 合法、非符号链接、展开长度精确等于清单值（读取上限 `expected_bytes + 1` 防 ZIP 炸弹）；
   - 解压落盘后再校验展开后二进制的 SHA-256；
   - 全部通过后才原子移动至最终版本目录；任一步失败绝不切换为可用状态。
5. **零伪造哈希红线**：在首个正式可复现发布产物诞生并通过 `Get-FileHash -Algorithm SHA256` 核验之前，主程序不得合并带有硬编码假哈希或占位 URL 的安装清单代码。

---

## 4. 会话与凭证加密存储规范

| 平台 | 加密机制 | 存储位置 | 密钥与备份隔离 |
| :--- | :--- | :--- | :--- |
| **Windows 10/11** | Windows DPAPI (`CryptProtectData`，带 `CRYPTPROTECT_UI_FORBIDDEN` 与应用专属 entropy) | `<app_data_dir>/tools/tg-mtproto/session.dpapi` | 绑定当前 Windows 用户账户；仅当前用户上下文可解密；禁止放入临时目录 |
| **Android 8.0+** | Android Keystore 生成不可导出 `AES-256-GCM` 主密钥，密文含随机 12 字节 IV 与认证标签 | `context.getNoBackupFilesDir()/tg-mtproto/session.enc` | 严禁写入外部存储、严禁纳入 Android Auto Backup；支持强盒（StrongBox）优先降级 TEE |

### 凭证脱敏与注销要求
- 手机号、验证码、两步验证（2FA）密码、`api_id` / `api_hash`、MTProto `auth_key` 与 session payload **严禁写入日志文件、SQLite 错误历史、崩溃转储或前端调试输出**；
- 内存中持有敏感明文的缓冲区使用 `zeroize` 在作用域结束时清零；
- 提供一键「注销并清除 Telegram 会话」操作：优先向 Telegram 发送 `auth.logOut`，随后覆写并删除本地加密会话文件与临时分片缓存。

---

## 5. `noforwards` 与内容保护强制尊重规范

1. **前置强制检查（不可跳过）**：
   - 在拉取任意消息附件前，Sidecar 必须同时检查所属对话（`Channel.noforwards` / `Chat.noforwards`）与目标消息本身（`Message.noforwards`）的内容保护标志；
   - 只要任一标志为 `true`，**立即终止操作**，不请求 `upload.getFile`，不写入任何字节到磁盘，并返回标准错误码：
     ```
     MEDIA_DRM_PROTECTED: Telegram 已限制保存这条消息的媒体。
     ```
2. **禁止规避与风控合规**：
   - 严禁通过截屏录屏、私有未公开协议字段篡改或绕过客户端标志位等方式保存受保护内容；
   - 收到 `FLOOD_WAIT_X` 时严格按服务端返回的等待时长退避并在 UI 展示明确中文提示，严禁并发重试撞击接口；
   - 下载流量严格服从猫步下载器的单任务限速与全局限速配置，并保留与主内核一致的暂停、取消与重启恢复语义。

---

## 6. 落地前置验收门禁

在未来排期实现本 Sidecar 并接入主仓库时，必须全部通过以下验收项方可合入：
1. **构建与体积门禁**：Windows NSIS/MSI 安装包仍 < 30 MB 且不含 `maobu-tg-mtproto.exe`；Android 基础 APK 零增量。
2. **安装器安全单测**：覆盖归档哈希不匹配拒装、展开后二进制哈希不匹配拒装、ZIP 路径穿越（`../`、绝对路径、符号链接、多文件）拒绝、ZIP 炸弹超长截断拒绝、取消与失败清理。
3. **内容保护红线测试**：针对 `Channel.noforwards = true`、`Chat.noforwards = true` 与 `Message.noforwards = true` 三种模拟响应，断言 100% 返回 `MEDIA_DRM_PROTECTED` 且零文件落盘。
4. **凭证与日志脱敏测试**：断言登录、下载失败及异常堆栈输出中不包含手机号、验证码、2FA 密码及会话密文/明文；断言注销后本地会话文件彻底移除。
5. **与既有链路兼容**：未安装 Sidecar 时，原有公开预览解析、桌面端独立 Web 授权保存及 Android 端系统分享导入功能 100% 保持原样可用。
