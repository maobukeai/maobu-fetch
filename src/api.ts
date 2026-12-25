import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { TelegramScanInput, TelegramScanResult } from "./telegram-downloads";
import type { QuarkDirectUrlResult, QuarkNativeShareInfo, QuarkResolveParams, QuarkShareInfo } from "./services/quark";
import type { AppInfo, AppSettings, BtFileEntry, BtNewTaskRequest, BtTorrentInspectResult, CacheClearResult, CacheInspectResult, CategoryRule, CategoryRuleTestResult, CompletionAction, DeepLinkReceivedPayload, DetectedMediaTools, DownloadPreset, DownloadTask, DuplicateCheckResult, ErrorDiagnosis, ExtensionCompatibilityResult, ExtensionUpdateResult, FileAssocInfo, FilenameCleanupRule, ImageFileInfo, ImageItem, LanzouDirectUrlResult, LanzouShareInfo, MediaCredential, MediaCredentialCheckResult, MediaPlatform, MediaProbeResult, MeteredNetworkDetectedPayload, NewTaskRequest, PairingInfo, Pan123DirectUrlResult, Pan123ShareInfo, PlatformCompatibility, PlatformNamingTemplate, PlaylistItem, PowerAction, PowerActionState, PrecheckRequest, PrecheckResult, ProxyAuth, ProxyTestResult, QuickView, RestorePreview, RestoreStats, RetryPolicy, SelfcheckReport, SubtitleItem, Tag, TaskEvent, TaskNotificationPayload, TaskTagsMap, TaskTemplate, TaskTemplateTestResult, ToolComponent, ToolStatus, UpdateCheckResult, UpdateDownloadResult, UpdateProgressPayload, UrlHistoryEntry, WaitReason, YtDlpUpdateInfo } from "./types";

export const isDesktop = () => "__TAURI_INTERNALS__" in window;
const call = <T>(command: string, args?: Record<string, unknown>): Promise<T> => isDesktop() ? invoke<T>(command, args) : Promise.reject(new Error("请运行猫步下载器桌面应用"));

export interface TelegramWebCaptureStatus {
  session_id: string;
  phase: "waiting" | "downloading" | "ready" | "saving" | "saved" | "failed";
  filename?: string;
  size?: number;
  message?: string;
}

export interface LanDropSession {
  addr: string;
  key: string;
  uri: string;
  device: string;
  expires_at: number;
  links: string[];
}

export interface LanDropReceivedPayload {
  links: string[];
  device: string;
  received_at: number;
}

export const api = {
  list: () => isDesktop() ? call<DownloadTask[]>("tasks_list") : Promise.resolve([]),
  add: (request: NewTaskRequest) => call<DownloadTask>("task_add", { request }),
  /**
   * 新建 BT/磁力任务（2026-08-16 批准）。`source` 为 magnet: URI 或本地
   * .torrent 文件绝对路径。元数据获取前任务不携带文件名/大小。
   */
  addBt: (request: BtNewTaskRequest) => call<DownloadTask>("bt_task_add", { request }),
  /** 预解析种子文件或磁力链接（新建任务前预览文件列表与总大小）。 */
  inspectTorrent: (params: { source?: string; torrentPath?: string; torrentBase64?: string }) =>
    call<BtTorrentInspectResult>("bt_inspect_torrent", {
      source: params.source,
      torrentPath: params.torrentPath,
      torrentBase64: params.torrentBase64,
    }),
  /** 列出 BT 任务种子内文件。磁力元数据未就绪时抛 `BT_METADATA_PENDING:` 前缀错误。 */
  btTaskFiles: (id: string) => call<BtFileEntry[]>("bt_task_files", { id }),
  /** 勾选/取消勾选 BT 任务内文件（1 基索引，至少保留一个）。 */
  btSelectFiles: (id: string, indices: number[]) => call<void>("bt_select_files", { id, indices }),
  btRequestSeeding: (id: string, requested: boolean) => call<void>("bt_request_seeding", { id, requested }),
  addBatch: (urls: string[], template: Omit<NewTaskRequest, "url">) => call<DownloadTask[]>("tasks_add_batch", { request: { urls, destination: template.destination, headers: template.headers, scheduled_at: template.scheduled_at, priority: template.priority, per_task_speed_limit: template.per_task_speed_limit, collision_policy: template.collision_policy, completion_action: template.completion_action, connection_count: template.connection_count } }),
  exportTasks: (path: string) => call<number>("tasks_export", { path }),
  exportPortableTasks: (path: string) => call<{ task_count: number; skipped_tasks: number }>("tasks_export_portable", { path }),
  importTasks: (path: string, destination: string) => call<DownloadTask[]>("tasks_import", { path, destination }),
  importTaskFile: (path: string, destination: string) =>
    call<{ task_count: number; skipped_tasks: number; failed_tasks: number }>("tasks_import_report", { path, destination }),
  action: (id: string, action: string) => call<void>("task_action", { id, action }),
  updateTaskOptions: (id: string, options: { priority?: number; perTaskSpeedLimit?: number; completionAction?: CompletionAction }) => call<DownloadTask>("task_update_options", { id, priority: options.priority, perTaskSpeedLimit: options.perTaskSpeedLimit, completionAction: options.completionAction }),
  /** 更新任务级重试策略覆盖（Task 14）。`null` 表示清除覆盖、回退到全局默认。 */
  updateRetryPolicy: (id: string, policy: RetryPolicy | null) => call<DownloadTask>("task_update_retry_policy", { id, policy }),
  /**
   * Task 31：更新任务级代理覆盖与代理认证。
   * - `proxyOverride = null`：清除覆盖、回退到全局。
   * - `proxyOverride = ""`：显式禁用代理。
   * - `proxyOverride = "http://..."`：使用指定代理 URL。
   * - `proxyAuth`：可选认证；密码非空时由后端 DPAPI 加密后落库。
   *   返回的 task.proxy_auth.password 是 DPAPI 密文，前端不应展示。
   */
  updateTaskProxy: (id: string, proxyOverride: string | null, proxyAuth: ProxyAuth | null) =>
    call<DownloadTask>("task_update_proxy", { id, proxyOverride, proxyAuth }),
  /**
   * Task 31：测试代理连通性与实际出口 IP。
   * 通过指定代理 URL 请求 ipify，返回出口 IP 与延迟。
   * `auth.password` 应为明文（前端输入），此命令不读取数据库。
   * 失败时 `success = false`，`error` 为脱敏后的中文说明。
   */
  proxyTest: (proxyUrl: string, auth: ProxyAuth | null) =>
    call<ProxyTestResult>("proxy_test", { proxyUrl, auth }),
  bulkAction: (ids: string[], action: string) => call<void>("tasks_bulk_action", { ids, action }),
  remove: (id: string, deleteFile: boolean) => call<void>("task_remove", { id, deleteFile }),
  archive: (id: string, deleteFile: boolean) => call<void>("task_archive", { id, deleteFile }),
  /** Task 21.2：重命名任务文件名。仅 Queued 状态可用；后端会校验合法性和重名。 */
  rename: (id: string, newFilename: string) => call<DownloadTask>("task_rename", { id, newFilename }),
  /** 刷新/更新任务的下载链接（支持过期临时直链无缝刷新续传）。 */
  refreshTaskUrl: (
    id: string,
    newUrl: string,
    headers?: Record<string, string>,
    headerUpdates?: Record<string, string>,
  ) => call<DownloadTask>("task_refresh_url", { id, newUrl, headers, headerUpdates }),
  /** 从订阅源拉取并更新 BT Trackers。 */
  updateBtTrackers: (subscribeUrl?: string) =>
    call<number>("bt_update_trackers", { subscribeUrl }),
  reorder: (ids: string[]) => call<void>("queue_reorder", { ids }),
  settings: () => call<AppSettings>("settings_get"),
  saveSettings: (settings: AppSettings) => call<void>("settings_save", { settings }),
  /** 获取操作系统真实配置的默认下载目录（支持 Win11 重定向路径） */
  getSystemDownloadDir: () => call<string>("system_get_download_dir"),
  /** 检查是否为静默启动（开机自启或开启了启动时最小化） */
  isSilentStartup: () =>
    isDesktop() ? call<boolean>("is_silent_startup") : Promise.resolve(false),
  /** 将主窗口隐藏到托盘并触发后台 WebView2 休眠/内存回收 */
  hideToTray: (destroyable: boolean) =>
    isDesktop()
      ? call<void>("window_hide_to_tray", { destroyable })
      : Promise.resolve(),
  /** 消费懒创建主窗口期间暂存的定位任务/深链意图 */
  drainMainPending: () =>
    isDesktop()
      ? call<{ focus_task_id: string | null; deep_link_url: string | null }>(
          "main_window_drain_pending"
        )
      : Promise.resolve({ focus_task_id: null, deep_link_url: null }),
  powerActionState: () => isDesktop() ? call<PowerActionState>("power_action_get") : Promise.resolve({ action: "none", phase: "idle", remaining_seconds: 0, target_count: 0 } as PowerActionState),
  armPowerAction: (action: PowerAction) => call<PowerActionState>("power_action_arm", { action }),
  cancelPowerAction: () => call<PowerActionState>("power_action_cancel"),
  openFile: (id: string, filePath?: string) => call<void>("task_open_file", { id, filePath }),
  openFolder: (id: string) => call<void>("task_open_folder", { id }),
  openExternalUrl: (url: string) => call<void>("open_external_url", { url }),
  verify: (id: string) => call<string>("task_verify", { id }),
  logToBackend: (message: string) => call<void>("log_to_backend", { message }),
  diagnose: (id: string) => call<ErrorDiagnosis | null>("task_diagnose", { id }),
  getWaitReason: (id: string) => call<WaitReason>("task_wait_reason", { id }),
  precheck: (request: PrecheckRequest, lookupMedia = true) => call<PrecheckResult>("task_precheck", { request, lookupMedia }),
  /** 检测新任务是否与已有任务重复（Task 10）。`fileSize` 和 `sha256` 可选，用于 SameChecksum 检测。 */
  duplicateCheck: (url: string, targetPath: string, options?: { fileSize?: number; sha256?: string }) => call<DuplicateCheckResult>("duplicate_check", { url, targetPath, fileSize: options?.fileSize, sha256: options?.sha256 }),
  clearHistory: (includeCompleted: boolean) => call<void>("history_clear", { includeCompleted }),
  /** 检查软件无用缓存（孤立分片、过期日志、媒体探测临时文件）的大小与数量。 */
  cacheInspect: () => isDesktop() ? call<CacheInspectResult>("cache_inspect") : Promise.resolve({ total_bytes: 0, file_count: 0 }),
  /** 安全清理无用缓存，返回释放的空间字节数。 */
  cacheClear: () => isDesktop() ? call<CacheClearResult>("cache_clear") : Promise.resolve({ freed_bytes: 0, deleted_files_count: 0 }),
  pairing: () => call<PairingInfo>("pairing_info"),
  rotatePairing: () => call<PairingInfo>("pairing_rotate"),
  revokePairing: () => call<void>("pairing_revoke"),
  probeMedia: (url: string, options?: { cookie?: string; referer?: string; user_agent?: string; include_collection?: boolean }) => call<MediaProbeResult>("media_probe", { url, cookie: options?.cookie, referer: options?.referer, userAgent: options?.user_agent, includeCollection: options?.include_collection }),
  probeFxEmbed: (postId: string) => call<MediaProbeResult>("media_probe_fxembed", { postId }),
  telegramScan: (input: TelegramScanInput) => call<TelegramScanResult>("telegram_scan", { input }),
  telegramWebOpen: (messageUrl: string) => call<string>("telegram_web_open", { messageUrl }),
  telegramWebStatus: (sessionId: string) => call<TelegramWebCaptureStatus>("telegram_web_status", { sessionId }),
  telegramWebAccept: (sessionId: string) => call<DownloadTask>("telegram_web_accept", { sessionId }),
  telegramWebClose: (sessionId: string) => call<void>("telegram_web_close", { sessionId }),
  telegramWebSetAutoSave: (sessionId: string, enabled: boolean) => call<boolean>("telegram_web_set_auto_save", { sessionId, enabled }),
  tgMtprotoStatus: () => call<{ configured: boolean; config_source?: "user" | "builtin" | "none"; authorized: boolean; user_display?: string; needs_password: boolean; password_hint?: string }>("tg_mtproto_status"),
  tgMtprotoConfigure: (apiId: number, apiHash: string) => call<{ configured: boolean; config_source?: "user" | "builtin" | "none"; authorized: boolean; user_display?: string; needs_password: boolean; password_hint?: string }>("tg_mtproto_configure", { apiId, apiHash }),
  tgMtprotoQrStart: () => call<{ state: string; qr_url?: string; expires?: number; user_display?: string; password_hint?: string }>("tg_mtproto_qr_start"),
  tgMtprotoQrPoll: () => call<{ state: string; qr_url?: string; expires?: number; user_display?: string; password_hint?: string }>("tg_mtproto_qr_poll"),
  tgMtprotoSendCode: (phone: string) => call<void>("tg_mtproto_send_code", { phone }),
  tgMtprotoSignIn: (code: string) => call<{ state: string; user_display?: string; password_hint?: string }>("tg_mtproto_sign_in", { code }),
  tgMtprotoPassword: (password: string) => call<{ state: string; user_display?: string }>("tg_mtproto_password", { password }),
  tgMtprotoDetectTdata: () => call<{ found: boolean; default_path?: string }>("tg_mtproto_detect_tdata"),
  tgMtprotoImportTdata: (dir?: string, passcode?: string) => call<{ configured: boolean; config_source?: "user" | "builtin" | "none"; authorized: boolean; user_display?: string; needs_password: boolean; password_hint?: string }>("tg_mtproto_import_tdata", { dir, passcode }),
  tgMtprotoLogout: (clearConfig = false) => call<void>("tg_mtproto_logout", { clearConfig }),
  tgMtprotoInspect: (url: string) => call<{ key: string; url: string; title: string; attachments: Array<{ id: number; message_id: number; kind: string; filename: string; mime: string; bytes: number; date?: string }> }>("tg_mtproto_inspect", { url }),
  tgMtprotoDialogs: () => call<Array<{ peer_id: number; peer_kind: string; title: string; username?: string; target: string; protected: boolean }>>("tg_mtproto_dialogs"),
  tgMtprotoScanChat: (request: {
    target: string;
    limit?: number;
    before_id?: number;
    date_from?: string;
    date_to?: string;
    utc_offset_minutes?: number;
    media_filter?: string;
    append_key?: string;
  }) => call<{
    key: string;
    target: string;
    title: string;
    attachments: Array<{ id: number; message_id: number; kind: string; filename: string; mime: string; bytes: number; date?: string }>;
    next_before_id?: number;
    scanned_messages: number;
    skipped_protected: number;
    has_more: boolean;
  }>("tg_mtproto_scan_chat", { request }),
  tgMtprotoDownload: (key: string, ids: number[], options?: { filename?: string; connections?: number; perTaskSpeedLimit?: number }) =>
    call<DownloadTask[]>("tg_mtproto_download", { key, ids, filename: options?.filename, connections: options?.connections, perTaskSpeedLimit: options?.perTaskSpeedLimit }),
  subscribeTelegramWeb: (handler: (value: TelegramWebCaptureStatus) => void) =>
    listen<TelegramWebCaptureStatus>("telegram-web-capture", event => handler(event.payload)),
  lanDropInterfaces: () => call<string[]>("lan_drop_interfaces"),
  lanDropStart: (bindIp: string, links: string[]) =>
    call<LanDropSession>("lan_drop_start", { bindIp, links }),
  lanDropUpdateLinks: (links: string[]) => call<string[]>("lan_drop_update_links", { links }),
  lanDropStop: () => call<void>("lan_drop_stop"),
  subscribeLanDropReceived: async (handler: (payload: LanDropReceivedPayload) => void): Promise<UnlistenFn | undefined> =>
    isDesktop() ? listen<LanDropReceivedPayload>("lan-drop-received", event => handler(event.payload)) : undefined,
  /**
   * Task 37.1：识别 URL 所属媒体平台。
   *
   * 返回平台名字符串（`"douyin"` / `"tiktok"` / `"twitter"` / `"youtube"` /
   * `"bilibili"` / `"weibo"` / `"unknown"`），前端用于在新建任务对话框展示
   * "检测到：抖音" 等提示，帮助用户预期下载行为。
   *
   * 仅基于 URL host 模式匹配，不发起新的网络请求。`"unknown"` 不阻止 yt-dlp 通用流程。
   */
  mediaDetectPlatform: (url: string) => call<MediaPlatform>("media_detect_platform", { url }),
  /**
   * Task 41：规范化用户输入的 URL（分享文本提取 + 短链跟随 + 跟踪参数剥离）。
   *
   * 调用顺序与 `probeMedia` 一致：
   * 1. 从分享文本（如"xxx https://v.douyin.com/yyy 复制此链接..."）中提取首个 URL。
   * 2. 若是已知短链域名，跟随 HTTP 302 到最终地址；失败时回退到提取后的 URL。
   * 3. 剥离 utm_* / fbclid / gclid 等跟踪参数。
   *
   * 前端在新建任务对话框中调用此 API，展示"原文本 → 规范化 URL"预览，
   * 帮助用户确认分享文本已被正确解析（如抖音分享 → 抖音长链）。
   * 失败时返回中文错误（如"未识别到有效链接"）。
   */
  mediaNormalizeUrl: (input: string) => call<string>("media_normalize_url", { input }),
  detectSystemMediaTools: () => call<DetectedMediaTools>("media_tools_detect_system"),
  toolStatus: () => isDesktop() ? call<ToolStatus>("media_tool_status") : Promise.resolve({ state: "missing", version: "yt-dlp 2026.11.23 · FFmpeg 8.1.2", downloaded_bytes: 0, total_bytes: 0, installed_bytes: 0, yt_dlp_available: false, ffmpeg_available: false, yt_dlp_version: "2026.11.23", ffmpeg_version: "8.1.2 essentials", yt_dlp_download_bytes: 23_627_865, ffmpeg_download_bytes: 109_728_040, yt_dlp_installed_bytes: 0, ffmpeg_installed_bytes: 0, yt_dlp_source: "missing", ffmpeg_source: "missing" } as ToolStatus),
  installMediaTool: (component: ToolComponent) => call<void>("media_tool_install", { component }),
  installMediaTools: () => call<void>("media_tools_install"),
  cancelMediaTools: () => call<void>("media_tools_cancel"),
  removeMediaTools: () => call<void>("media_tools_remove"),
  removeMediaTool: (component: ToolComponent) => call<void>("media_tool_remove", { component }),
  checkMediaToolsUpdate: () => call<ToolStatus>("media_tools_check_update"),
  /**
   * 检查 yt-dlp 官方最新版本（仅检查，不下载）。通过 GitHub API 获取
   * 最新版本号与官方 SHA-256，与本地已安装版本比较。失败时抛出中文错误
   * （限流/网络不可达），不会静默降级。
   */
  checkYtDlpUpdate: () => call<YtDlpUpdateInfo>("media_tools_check_yt_dlp_update"),
  /**
   * 用户确认后把 yt-dlp 更新到官方最新版本。后端安装时重新拉取最新规格
   * 并强制 SHA-256 校验，校验失败不落盘为可用版本。
   */
  updateYtDlp: () => call<void>("media_tools_update_yt_dlp"),
  /** Task 26.2 / 26.5：检查猫步下载器应用更新。只检查不自动下载，结果仅用于提醒用户。 */
  appCheckUpdate: () => call<UpdateCheckResult>("app_check_update"),
  /** Task 26.3 / 26.6：检查浏览器扩展版本与桌面端兼容性。`extVersion` 为扩展 manifest 中的 version。 */
  extensionCheckCompatibility: (extVersion: string) => call<ExtensionCompatibilityResult>("extension_check_compatibility", { extVersion }),
  // ===== 一键更新（用户主动触发；下载强制官方 SHA-256 校验） =====
  /** 下载最新 release 的 NSIS 安装包到系统临时目录并校验，返回待确认运行的路径。 */
  appUpdateDownload: () => call<UpdateDownloadResult>("app_update_download"),
  /** 运行已下载校验通过的安装包。默认 silent = true 进行后台静默安装并自动重启，无需人为点击。 */
  appUpdateRunInstaller: (path: string, silent: boolean = true) => call<void>("app_update_run_installer", { path, silent }),
  /** 下载最新 extension.zip 并解压到应用数据目录的扩展托管目录。 */
  extensionUpdateDownload: () => call<ExtensionUpdateResult>("extension_update_download"),
  /** 在资源管理器中打开扩展托管目录（供浏览器"加载已解压的扩展程序"使用）。 */
  extensionUpdateOpenFolder: () => call<void>("extension_update_open_folder"),
  /** 订阅一键更新下载进度（kind 区分 app / extension）。 */
  subscribeUpdateProgress: async (handler: (payload: UpdateProgressPayload) => void): Promise<UnlistenFn | undefined> => isDesktop() ? listen<UpdateProgressPayload>("update-download-progress", event => handler(event.payload)) : undefined,
  categoryRuleList: () => isDesktop() ? call<CategoryRule[]>("category_rule_list") : Promise.resolve([]),
  categoryRuleAdd: (rule: CategoryRule) => call<CategoryRule>("category_rule_add", { rule }),
  categoryRuleUpdate: (rule: CategoryRule) => call<void>("category_rule_update", { rule }),
  categoryRuleDelete: (id: string) => call<void>("category_rule_delete", { id }),
  categoryRuleTest: (rule: CategoryRule, url: string, fileName: string, contentType?: string) => call<CategoryRuleTestResult>("category_rule_test", { rule, url, fileName, contentType: contentType ?? null }),
  categoryRuleApply: (url: string, fileName: string, contentType?: string) => call<string | null>("category_rule_apply", { url, fileName, contentType: contentType ?? null }),
  // ===== Task 36: 任务模板 CRUD 与匹配测试 =====
  /** 列出全部任务模板，按 priority 升序、name 升序返回（Task 36）。 */
  taskTemplateList: () => isDesktop() ? call<TaskTemplate[]>("task_template_list") : Promise.resolve([] as TaskTemplate[]),
  /** 新增任务模板（Task 36）。前端应生成 UUID 作为 id。 */
  taskTemplateAdd: (template: TaskTemplate) => call<TaskTemplate>("task_template_add", { template }),
  /** 更新任务模板字段（Task 36）。所有字段都会被覆盖。 */
  taskTemplateUpdate: (template: TaskTemplate) => call<void>("task_template_update", { template }),
  /** 删除任务模板（Task 36）。 */
  taskTemplateDelete: (id: string) => call<void>("task_template_delete", { id }),
  /** 测试给定 URL 是否命中任意模板（Task 36）。供新建任务对话框展示"已匹配模板"提示。 */
  taskTemplateTest: (url: string) => call<TaskTemplateTestResult>("task_template_test", { url }),
  // ===== Task 46: 媒体凭证 CRUD =====
  /** 列出全部已存储的媒体凭证，按 domain 升序返回。任一行解密失败时该行被跳过。 */
  mediaCredentialList: () => isDesktop() ? call<MediaCredential[]>("media_credential_list") : Promise.resolve([] as MediaCredential[]),
  /** 保存（新增或更新）一条媒体凭证。`cookie` 为明文，后端用 DPAPI 加密落库。 */
  mediaCredentialSave: (credential: MediaCredential) => call<MediaCredential>("media_credential_save", { credential }),
  /** 按 domain 查询单条凭证。解密失败时后端返回中文错误；不存在返回 null。 */
  mediaCredentialGet: (domain: string) => call<MediaCredential | null>("media_credential_get", { domain }),
  /** 按 domain 删除单条凭证。不存在不算错误（幂等）。 */
  mediaCredentialDelete: (domain: string) => call<void>("media_credential_delete", { domain }),
  /** 按 domain 在线检测凭证有效性。 */
  mediaCredentialCheck: (domain: string) => call<MediaCredentialCheckResult>("media_credential_check", { domain }),
  // ===== Task 44: 平台兼容性矩阵（只读） =====
  /**
   * 列出全部平台兼容性记录，按 platform 升序返回。
   *
   * 内置 6 条默认记录（哔哩哔哩/抖音/Twitter=Verified，
   * TikTok/微博/YouTube=Experimental）由后端 `Store::open` 自动 seed，
   * 用户修改不会被覆盖。用于设置页"关于 > 平台兼容性"子区域展示矩阵。
   */
  platformCompatibilityList: () => isDesktop() ? call<PlatformCompatibility[]>("platform_compatibility_list") : Promise.resolve([] as PlatformCompatibility[]),
  /**
   * 按 platform 查询单条兼容性记录。不存在返回 null。
   *
   * `platform` 应为 `MediaPlatform` 序列化值（`"douyin"` / `"tiktok"` /
   * `"twitter"` / `"youtube"` / `"bilibili"` / `"weibo"` / `"unknown"`）。
   * 新建任务对话框检测到平台后调用此命令展示徽章（已验证/实验性/不支持）。
   */
  platformCompatibilityGet: (platform: string) => call<PlatformCompatibility | null>("platform_compatibility_get", { platform }),
  /** 按需单平台验证（仅用户点击触发，不后台扫描）。 */
  platformCompatibilityVerify: (platform: string) => call<PlatformCompatibility>("platform_compatibility_verify", { platform }),
  /** 列出全部文件名清理规则（内置 + 自定义），Task 20。 */
  filenameCleanupRuleList: () => isDesktop() ? call<FilenameCleanupRule[]>("filename_cleanup_rule_list") : Promise.resolve([]),
  /** 新增文件名清理规则，Task 20。后端会校验正则可编译。 */
  filenameCleanupRuleAdd: (rule: FilenameCleanupRule) => call<FilenameCleanupRule>("filename_cleanup_rule_add", { rule }),
  /** 更新文件名清理规则。内置规则可编辑字段，Task 20。 */
  filenameCleanupRuleUpdate: (rule: FilenameCleanupRule) => call<void>("filename_cleanup_rule_update", { rule }),
  /** 删除文件名清理规则，Task 20。 */
  filenameCleanupRuleDelete: (id: string) => call<void>("filename_cleanup_rule_delete", { id }),
  /** 预览文件名清理结果。`rules` 省略时使用数据库中启用的规则，Task 20。 */
  filenameCleanupPreview: (fileName: string, rules?: FilenameCleanupRule[]) => call<string>("filename_cleanup_preview", { fileName, rules: rules ?? null }),
  // ===== Task 43: 平台命名模板 CRUD =====
  /**
   * 列出全部平台命名模板（内置 + 自定义）。
   *
   * 排序：platform 升序、enabled 降序（启用的在前）、id 升序。
   * 设置页与下载流程均使用此方法读取模板列表。
   */
  platformNamingTemplateList: () => isDesktop() ? call<PlatformNamingTemplate[]>("platform_naming_template_list") : Promise.resolve([] as PlatformNamingTemplate[]),
  /**
   * 新增一条平台命名模板。
   *
   * 校验：`id` / `platform` / `template` 不能为空（trim 后）。
   * `platform` 会被后端转为小写存储。`is_builtin` 应为 false（自定义模板）。
   */
  platformNamingTemplateAdd: (template: PlatformNamingTemplate) => call<PlatformNamingTemplate>("platform_naming_template_add", { template }),
  /**
   * 更新一条平台命名模板。
   *
   * `is_builtin` 字段由数据库既有值决定，前端不应修改。
   * 内置模板可编辑、可禁用，但删除按钮在前端隐藏。
   */
  platformNamingTemplateUpdate: (template: PlatformNamingTemplate) => call<void>("platform_naming_template_update", { template }),
  /** 按 id 删除一条平台命名模板。内置模板的删除按钮在前端隐藏。 */
  platformNamingTemplateDelete: (id: string) => call<void>("platform_naming_template_delete", { id }),
  /** 列出全部下载预设（内置 + 自定义），Task 12。 */
  presetList: () => isDesktop() ? call<DownloadPreset[]>("preset_list") : Promise.resolve([]),
  /** 新增自定义下载预设（`is_builtin` 强制为 false），Task 12。 */
  presetAdd: (preset: DownloadPreset) => call<DownloadPreset>("preset_add", { preset }),
  /** 更新预设字段。内置预设可编辑字段，但 `is_builtin` 标志不可修改，Task 12。 */
  presetUpdate: (preset: DownloadPreset) => call<void>("preset_update", { preset }),
  /** 删除预设。内置预设不可删除（后端返回中文错误），Task 12。 */
  presetDelete: (id: string) => call<void>("preset_delete", { id }),
  /** 把预设套用到指定任务：覆盖连接数/限速/完成动作/校验/计划时间。仅 Queued/Paused/Scheduled/Failed/Cancelled 状态可用，Task 12。 */
  presetApplyToTask: (taskId: string, presetId: string) => call<DownloadTask>("preset_apply_to_task", { taskId, presetId }),
  /** 打开日志目录（Task 23.3）。路径不返回前端，仅在系统文件管理器中打开。 */
  openLogsDir: () => call<void>("open_logs_dir"),
  /** 导出最近 24 小时日志到指定路径（Task 23.4）。返回包含的日志文件数。 */
  exportRecentLogs: (outputPath: string) => call<number>("export_recent_logs", { outputPath }),
  /** 新增或更新一条 URL 历史（Task 19）。同一 URL 重复添加只更新 last_used（LRU）。 */
  urlHistoryAdd: (url: string) => isDesktop() ? call<void>("url_history_add", { url }) : Promise.resolve(),
  /** 列出最近 20 条 URL 历史，按 last_used 降序返回（Task 19）。 */
  urlHistoryList: () => isDesktop() ? call<UrlHistoryEntry[]>("url_history_list") : Promise.resolve([] as UrlHistoryEntry[]),
  /** 清空全部 URL 历史（Task 19）。 */
  urlHistoryClear: () => call<void>("url_history_clear"),
  // ===== 快捷视图 CRUD（2026-08-17 从 localStorage 迁入 SQLite，随完整备份导出）=====
  /** 列出全部快捷视图，按创建时间升序。 */
  savedViewList: () => isDesktop() ? call<QuickView[]>("saved_view_list") : Promise.resolve([] as QuickView[]),
  /** 新增或更新快捷视图（按 id upsert）。 */
  savedViewUpsert: (view: QuickView) => isDesktop() ? call<void>("saved_view_upsert", { view }) : Promise.resolve(),
  /** 删除快捷视图（幂等）。 */
  savedViewDelete: (id: string) => isDesktop() ? call<void>("saved_view_delete", { id }) : Promise.resolve(),
  /** 整体替换快捷视图列表（localStorage 一次性迁移用）。 */
  savedViewReplaceAll: (views: QuickView[]) => isDesktop() ? call<void>("saved_view_replace_all", { views }) : Promise.resolve(),
  // ===== Task 25: 标签 CRUD 与任务-标签关联 =====
  /** 列出全部标签，按 name 升序排列。 */
  tagList: () => isDesktop() ? call<Tag[]>("tag_list") : Promise.resolve([] as Tag[]),
  /** 新增用户标签。name 重复时后端返回中文错误。 */
  tagAdd: (tag: Tag) => call<Tag>("tag_add", { tag }),
  /** 更新标签字段。 */
  tagUpdate: (tag: Tag) => call<void>("tag_update", { tag }),
  /** 删除标签。关联的 task_tags 由外键级联清理。 */
  tagDelete: (id: string) => call<void>("tag_delete", { id }),
  /** 替换任务的全部标签关联。传入空数组清空该任务的标签。 */
  taskTagsSet: (taskId: string, tagIds: string[]) => call<void>("task_tags_set", { taskId, tagIds }),
  /** 获取单个任务的标签列表。 */
  taskTagsGet: (taskId: string) => isDesktop() ? call<Tag[]>("task_tags_get", { taskId }) : Promise.resolve([] as Tag[]),
  /** 列出全部任务-标签关联，按 task_id 分组返回。 */
  taskTagsListAll: () => isDesktop() ? call<TaskTagsMap>("task_tags_list_all") : Promise.resolve({} as TaskTagsMap),
  /** Task 27.2：导出完整备份到 JSON 文件。
   *  `includeAuth = true` 时必须提供 `password`，备份文件会被 AES-256-GCM 加密；
   *  `includeAuth = false` 时认证字段（Cookie/Authorization/代理密码）会被清空。 */
  backupExport: (path: string, includeAuth: boolean, password: string | null) => call<void>("backup_export", { path, includeAuth, password }),
  /** Task 27.3：读取备份文件并计算恢复预览，不修改任何状态。
   *  加密文件必须提供密码。返回新增/覆盖/跳过的条数。 */
  backupPreview: (path: string, password: string | null) => call<RestorePreview>("backup_preview", { path, password }),
  /** Task 27.4：应用备份恢复。设置覆盖；规则/预设按 ID upsert；
   *  URL 历史去重；任务按 ID 去重（已存在的跳过，不覆盖用户进度）。 */
  backupRestore: (path: string, password: string | null) => call<RestoreStats>("backup_restore", { path, password }),
  subscribeMediaTools: async (handler: (status: ToolStatus) => void): Promise<UnlistenFn | undefined> => isDesktop() ? listen<ToolStatus>("media-tools-progress", event => handler(event.payload)) : undefined,
  subscribeSettings: async (handler: (settings: AppSettings) => void): Promise<UnlistenFn | undefined> => isDesktop() ? listen<AppSettings>("settings-changed", event => handler(event.payload)) : undefined,
  subscribePowerAction: async (handler: (state: PowerActionState) => void): Promise<UnlistenFn | undefined> => isDesktop() ? listen<PowerActionState>("power-action-state", event => handler(event.payload)) : undefined,
  subscribeNotificationErrors: async (handler: (message: string) => void): Promise<UnlistenFn | undefined> => isDesktop() ? listen<string>("notification-error", event => handler(event.payload)) : undefined,
  subscribeShutdownErrors: async (handler: (message: string) => void): Promise<UnlistenFn | undefined> => isDesktop() ? listen<string>("shutdown-error", event => handler(event.payload)) : undefined,
  subscribeStartupSelfcheck: async (handler: (report: SelfcheckReport) => void): Promise<UnlistenFn | undefined> => isDesktop() ? listen<SelfcheckReport>("startup-selfcheck", event => handler(event.payload)) : undefined,
  /** Task 29：监听 maobu:// 深链错误（URL 无效、任务不存在等）。 */
  subscribeDeepLinkErrors: async (handler: (message: string) => void): Promise<UnlistenFn | undefined> => isDesktop() ? listen<string>("deep-link-error", event => handler(event.payload)) : undefined,
  /** Task 29：监听 maobu:// 深链与 .maobu-task 文件导入事件。 */
  subscribeDeepLinkReceived: async (handler: (payload: DeepLinkReceivedPayload) => void): Promise<UnlistenFn | undefined> => isDesktop() ? listen<DeepLinkReceivedPayload>("deep-link-received", event => handler(event.payload)) : undefined,
  /** Task 30：监听任务完成/失败通知事件。前端据此播放提示音并展示带"一键重试"按钮的 toast。 */
  subscribeTaskNotification: async (handler: (payload: TaskNotificationPayload) => void): Promise<UnlistenFn | undefined> => isDesktop() ? listen<TaskNotificationPayload>("task-notification", event => handler(event.payload)) : undefined,
  /** Task 32：立即检测当前网络是否为计量网络。失败时返回 false（安全回退）。 */
  networkCheckMetered: () => call<boolean>("network_check_metered"),
  /** Task 32：监听计量网络自动暂停事件。后端在暂停 ≥1 个任务时 emit，前端展示 toast。 */
  subscribeMeteredNetwork: async (handler: (payload: MeteredNetworkDetectedPayload) => void): Promise<UnlistenFn | undefined> => isDesktop() ? listen<MeteredNetworkDetectedPayload>("metered-network-detected", event => handler(event.payload)) : undefined,
  /** Task 34.3：获取应用信息（版本、便携模式、数据目录）。
   * 前端在设置页"关于"分组调用此命令，便携模式启用时显示醒目提示。
   */
  appGetInfo: () => isDesktop() ? call<AppInfo>("app_get_info") : Promise.resolve({ version: "0.0.0", portable_mode: false, data_dir: "" } as AppInfo),
  /** PikPak 网盘免登录分享解析（Rust 后端发起，彻底规避 Webview CORS）。 */
  pikpakInspectShare: (params: { url: string; passCode?: string; deviceId: string }) =>
    call<any>("pikpak_inspect_share", {
      url: params.url,
      pass_code: params.passCode || null,
      passCode: params.passCode || null,
      device_id: params.deviceId,
      deviceId: params.deviceId,
    }),
  /** PikPak 单文件直链获取（Rust 后端发起）。 */
  pikpakResolveFile: (params: { shareId: string; fileId: string; passCodeToken?: string; deviceId: string }) =>
    call<any>("pikpak_resolve_file", {
      share_id: params.shareId,
      shareId: params.shareId,
      file_id: params.fileId,
      fileId: params.fileId,
      pass_code_token: params.passCodeToken || null,
      passCodeToken: params.passCodeToken || null,
      device_id: params.deviceId,
      deviceId: params.deviceId,
    }),
  /** 夸克网盘分享解析（Rust 后端发起，彻底规避 Webview CORS）。 */
  quarkInspectShare: (params: { url: string; pass_code?: string; cookie?: string; allowVisible?: boolean }) =>
    call<QuarkNativeShareInfo | QuarkShareInfo>("quark_inspect_share", {
      url: params.url,
      pass_code: params.pass_code || null,
      passCode: params.pass_code || null,
      cookie: params.cookie || null,
      allowVisible: params.allowVisible ?? null,
    }),
  /** 夸克网盘单文件直链获取（Rust 后端发起）。 */
  quarkResolveFile: (params: QuarkResolveParams) =>
    call<QuarkDirectUrlResult>("quark_resolve_file", {
      pwd_id: params.pwd_id,
      pwdId: params.pwd_id,
      fid: params.fid,
      share_fid_token: params.share_fid_token || null,
      shareFidToken: params.share_fid_token || null,
      stoken: params.stoken || null,
      cookie: params.cookie || null,
      allow_save: params.allow_save === true,
      allowSave: params.allow_save === true,
      trackRefresh: params.refresh != null,
      passCode: params.refresh?.passCode,
      expectedSize: params.refresh?.expectedSize,
    }),
  /** 百度网盘分享解析（Rust 后端发起，彻底规避 Webview CORS）。 */
  baidupanInspectShare: (params: { url: string; pass_code?: string; cookie?: string }) =>
    call<any>("baidupan_inspect_share", {
      url: params.url,
      pass_code: params.pass_code || null,
      passCode: params.pass_code || null,
      cookie: params.cookie || null,
    }),
  /** 百度网盘单文件直链获取（Rust 后端发起）。 */
  baidupanResolveFile: (params: {
    surl: string;
    fs_id: string;
    share_id?: string;
    uk?: string;
    sign?: string;
    timestamp?: number;
    seckey?: string;
    randsk?: string;
    cookie?: string;
  }) =>
    call<any>("baidupan_resolve_file", {
      surl: params.surl,
      fs_id: params.fs_id,
      fsId: params.fs_id,
      share_id: params.share_id || null,
      shareId: params.share_id || null,
      uk: params.uk || null,
      sign: params.sign || null,
      timestamp: params.timestamp || null,
      seckey: params.seckey || null,
      randsk: params.randsk || null,
      cookie: params.cookie || null,
    }),
  /** 蓝奏云分享解析（Rust 后端发起）。 */
  lanzouInspectShare: (params: { url: string; pass_code?: string }) =>
    call<LanzouShareInfo>("lanzou_inspect_share", {
      url: params.url,
      pass_code: params.pass_code || null,
      passCode: params.pass_code || null,
    }),
  /** 蓝奏云单文件直链获取（Rust 后端发起）。 */
  lanzouResolveFile: (params: { share_url: string; file_id?: string; pass_code?: string }) =>
    call<LanzouDirectUrlResult>("lanzou_resolve_file", {
      share_url: params.share_url,
      shareUrl: params.share_url,
      file_id: params.file_id || null,
      fileId: params.file_id || null,
      pass_code: params.pass_code || null,
      passCode: params.pass_code || null,
    }),
  /** 123云盘公开分享解析（Rust 后端发起）。 */
  pan123InspectShare: (params: { url: string; pass_code?: string }) =>
    call<Pan123ShareInfo>("pan123_inspect_share", {
      url: params.url,
      pass_code: params.pass_code || null,
      passCode: params.pass_code || null,
    }),
  /** 123云盘单文件直链获取（Rust 后端发起）。 */
  pan123ResolveFile: (params: {
    share_key: string;
    file_id: number;
    s3_key_flag: string;
    size: number;
    etag: string;
    pass_code?: string;
  }) =>
    call<Pan123DirectUrlResult>("pan123_resolve_file", {
      share_key: params.share_key,
      shareKey: params.share_key,
      file_id: params.file_id,
      fileId: params.file_id,
      s3_key_flag: params.s3_key_flag,
      s3KeyFlag: params.s3_key_flag,
      size: params.size,
      etag: params.etag,
      pass_code: params.pass_code || null,
      passCode: params.pass_code || null,
    }),
  /** 唤起内置媒体播放器独立窗口播放指定文件。 */
  openMediaPlayer: (filePath: string, title?: string) =>
    call<void>("open_media_player", { filePath, title }),
  httpDownloadPreviewAvailable: (id: string) =>
    call<boolean>("http_download_preview_available", { id }),
  openHttpDownloadPreview: (id: string) =>
    call<void>("open_http_download_preview", { id }),
  releaseHttpDownloadPreview: (source: string) =>
    call<void>("release_http_download_preview", { source }),
  /** 获取 Windows 视频与图片文件关联列表与当前状态。 */
  getFileAssociations: () =>
    isDesktop() ? call<FileAssocInfo[]>("file_associations_get") : Promise.resolve([]),
  /** 设置/更新 Windows 视频与图片文件关联。 */
  setFileAssociations: (exts: string[], enable: boolean) =>
    call<void>("file_associations_set", { exts, enable }),
  /** 打开 Windows 默认应用设置面板。 */
  openDefaultAppsSettings: () =>
    call<void>("default_apps_settings_open"),
  /** 获取当前待播放的文件信息。 */
  playerGetCurrentFile: () =>
    isDesktop() ? call<[string, string | null] | null>("player_get_current_file") : Promise.resolve(null),
  /** 最小化播放器窗口。 */
  playerWindowMinimize: () =>
    isDesktop() ? call<void>("player_window_minimize") : Promise.resolve(),
  /** 最大化/还原播放器窗口。 */
  playerWindowToggleMaximize: () =>
    isDesktop() ? call<boolean>("player_window_toggle_maximize") : Promise.resolve(false),
  /** 全屏切换播放器窗口。 */
  playerWindowToggleFullscreen: () =>
    isDesktop() ? call<boolean>("player_window_toggle_fullscreen") : Promise.resolve(false),
  /** 关闭播放器窗口。 */
  playerWindowClose: () =>
    isDesktop() ? call<void>("player_window_close") : Promise.resolve(),
  /** 置顶/取消置顶播放器窗口。 */
  playerWindowSetAlwaysOnTop: (alwaysOnTop: boolean) =>
    isDesktop() ? call<void>("player_window_set_always_on_top", { alwaysOnTop }) : Promise.resolve(),
  /** 切换迷你无边框画中画悬浮窗模式。 */
  playerWindowToggleMiniMode: (mini: boolean) =>
    isDesktop() ? call<boolean>("player_window_toggle_mini_mode", { mini }) : Promise.resolve(false),
  /** 使用系统默认程序直接打开物理文件。 */
  openPathDirect: (path: string) =>
    isDesktop() ? call<void>("open_path_direct", { path }) : Promise.resolve(),
  /** 在系统文件管理器中定位并选中指定文件。 */
  revealPathInFolder: (path: string) =>
    isDesktop() ? call<void>("reveal_path_in_folder", { path }) : Promise.resolve(),
  /** 保存视频截图到本地默认下载/视频所在目录。 */
  playerSaveScreenshot: (dataBase64: string, videoTitle?: string, currentTimeSec?: number, videoFilePath?: string) =>
    isDesktop()
      ? call<string>("player_save_screenshot", {
          data_base64: dataBase64,
          dataBase64,
          video_title: videoTitle || null,
          videoTitle: videoTitle || null,
          current_time_sec: currentTimeSec ?? null,
          currentTimeSec: currentTimeSec ?? null,
          video_file_path: videoFilePath || null,
          videoFilePath: videoFilePath || null,
        })
      : Promise.resolve(""),
  /** 扫描并获取指定视频所在目录的所有相关视频文件。 */
  playerGetFolderVideos: (currentFilePath: string) =>
    isDesktop()
      ? call<PlaylistItem[]>("player_get_folder_videos", {
          current_file_path: currentFilePath,
          currentFilePath,
        })
      : Promise.resolve([]),
  /** 智能扫描并获取指定视频所在目录的匹配外挂字幕文件。 */
  playerGetMatchedSubtitles: (videoPath: string) =>
    isDesktop()
      ? call<SubtitleItem[]>("player_get_matched_subtitles", {
          video_path: videoPath,
          videoPath,
        })
      : Promise.resolve([]),
  /** 原生解析本地 MKV / WebM / MP4 / M4V / MOV 容器内嵌章节列表（零外部进程依赖）。 */
  playerGetChapters: (videoPath: string) =>
    isDesktop()
      ? call<Array<{ title: string; start_seconds: number; end_seconds: number | null }>>(
          "player_get_chapters",
          {
            video_path: videoPath,
            videoPath,
          }
        )
      : Promise.resolve([]),
  /** 读取指定本地字幕文件的文本内容。 */
  playerReadSubtitleContent: (subtitlePath: string) =>
    isDesktop()
      ? call<string>("player_read_subtitle_content", {
          subtitle_path: subtitlePath,
          subtitlePath,
        })
      : Promise.resolve(""),
  /** 唤起内置看图器独立窗口查看指定图片。 */
  openImageViewer: (filePath: string, title?: string) =>
    call<void>("open_image_viewer", { filePath, title }),
  /** 获取看图器当前待打开的文件信息。 */
  imageViewerGetCurrentFile: () =>
    isDesktop() ? call<[string, string | null] | null>("image_viewer_get_current_file") : Promise.resolve(null),
  /** 向主进程登记当前窗口正在浏览的图片路径。 */
  imageViewerNotifyFileChanged: (filePath: string, title?: string) =>
    isDesktop()
      ? call<void>("image_viewer_notify_file_changed", {
          file_path: filePath,
          filePath,
          title,
        })
      : Promise.resolve(),
  /** 最小化看图器窗口。 */
  imageViewerWindowMinimize: () =>
    isDesktop() ? call<void>("image_viewer_window_minimize") : Promise.resolve(),
  /** 最大化/还原看图器窗口。 */
  imageViewerWindowToggleMaximize: () =>
    isDesktop() ? call<boolean>("image_viewer_window_toggle_maximize") : Promise.resolve(false),
  /** 全屏切换看图器窗口。 */
  imageViewerWindowToggleFullscreen: () =>
    isDesktop() ? call<boolean>("image_viewer_window_toggle_fullscreen") : Promise.resolve(false),
  /** 关闭看图器窗口。 */
  imageViewerWindowClose: () =>
    isDesktop() ? call<void>("image_viewer_window_close") : Promise.resolve(),
  /** 置顶/取消置顶看图器窗口。 */
  imageViewerWindowToggleAlwaysOnTop: () =>
    isDesktop() ? call<boolean>("image_viewer_window_toggle_always_on_top") : Promise.resolve(false),
  /** 自适应根据图片真实尺寸重设看图器窗口大小。 */
  imageViewerWindowSetSize: (width: number, height: number, center?: boolean) =>
    isDesktop() ? call<void>("image_viewer_window_set_size", { width, height, center }) : Promise.resolve(),
  /** 扫描并获取指定图片所在目录的所有图片文件列表。 */
  imageViewerGetFolderImages: (currentFilePath: string) =>
    isDesktop()
      ? call<ImageItem[]>("image_viewer_get_folder_images", {
          current_file_path: currentFilePath,
          currentFilePath,
        })
      : Promise.resolve([]),
  /** 获取图片的物理元数据信息。 */
  imageViewerGetInfo: (filePath: string) =>
    isDesktop()
      ? call<ImageFileInfo>("image_viewer_get_info", {
          file_path: filePath,
          filePath,
        })
      : Promise.resolve({ path: filePath, name: "", size_bytes: 0, ext: "", modified_ms: 0 }),
  subscribe: async (handler: (event: TaskEvent | { removed: string }) => void): Promise<UnlistenFn[]> => {
    if (!isDesktop()) return [];
    return Promise.all([
      listen<TaskEvent>("task-created", event => handler(event.payload)),
      listen<TaskEvent>("task-updated", event => handler(event.payload)),
      listen<string>("task-removed", event => handler({ removed: event.payload }))
    ]);
  }
};
