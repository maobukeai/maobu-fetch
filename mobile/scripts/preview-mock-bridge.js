// Local browser-only mock for window.Maobu so mobile/ui can be reviewed interactively on desktop.
// Never bundled into the Android APK or desktop installers.
(() => {
  const params = new URLSearchParams(location.search);
  const scene = params.get("scene") || "demo";
  const initialTheme = params.get("theme") || "light";
  let simulateUpdate = params.get("update") === "1";

  if (initialTheme === "light" || initialTheme === "dark") {
    document.documentElement.dataset.theme = initialTheme;
    document.documentElement.style.colorScheme = initialTheme;
  }

  const MB = 1024 * 1024;
  const now = Date.now();
  const updateSha = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

  function buildSegments(totalBytes, count, ratios) {
    const chunk = Math.floor(totalBytes / count);
    return Array.from({ length: count }, (_, index) => {
      const start = index * chunk;
      const end = index === count - 1 ? totalBytes - 1 : (index + 1) * chunk - 1;
      const segSize = end - start + 1;
      const ratio = ratios[index] ?? 0.5;
      const done = Math.min(segSize, Math.round(segSize * ratio));
      return {
        index,
        start_byte: start,
        end_byte: end,
        downloaded_bytes: done,
        status: done >= segSize ? "completed" : "downloading",
      };
    });
  }

  function createDemoTasks() {
    const segs = buildSegments(64 * MB, 8, [1, 1, 0.82, 0.64, 0.51, 0.36, 0.24, 0.14]);
    const segDone = segs.reduce((sum, s) => sum + s.downloaded_bytes, 0);
    return [
      {
        id: "http-seg",
        file_name: "Ubuntu-26.04-desktop-amd64.iso",
        status: "downloading",
        task_kind: "http",
        url: "https://mirror.example.org/ubuntu/26.04/Ubuntu-26.04-desktop-amd64.iso",
        source: "mobile",
        created_at: now - 95_000,
        downloaded_bytes: segDone,
        total_bytes: 64 * MB,
        speed: 4_850_000,
        eta_seconds: 8,
        connection_count: 8,
        active_connections: 6,
        priority: 1000,
        queue_position: 0,
        accepts_ranges: true,
        segments: segs,
      },
      {
        id: "bt-studio",
        file_name: "Blender-4.3-Studio-Assets",
        status: "downloading",
        task_kind: "bt",
        url: "magnet:?xt=urn:btih:89abcdef0123456789abcdef0123456789abcdef&dn=Blender-4.3-Studio-Assets",
        source: "mobile",
        created_at: now - 240_000,
        downloaded_bytes: 3000 * MB,
        total_bytes: 4800 * MB,
        speed: 2_420_000,
        eta_seconds: 760,
        connection_count: 8,
        active_connections: 8,
        priority: 0,
        queue_position: 1,
        bt_meta: {
          info_hash: "89abcdef0123456789abcdef0123456789abcdef",
          selected_files: [1, 2],
          metadata_ready: true,
          seeding_requested: false,
          uploaded_bytes: 75 * MB,
        },
        bt_runtime: {
          num_peers: 18,
          num_seeds: 6,
          seeds_known: true,
          live_peers: 14,
          queued_peers: 4,
          connecting_peers: 2,
          dht_nodes: 128,
          tracker_count: 12,
          upload_speed: 320_000,
          seeding: false,
          fetching_metadata: false,
        },
      },
      {
        id: "done-vid",
        file_name: "4K-城市航拍延时摄影.mp4",
        status: "completed",
        task_kind: "http",
        url: "https://cinema.maobu.test/city-4k.mp4",
        source: "mobile",
        created_at: now - 3_600_000,
        completed_at: now - 1_800_000,
        downloaded_bytes: 50 * MB,
        total_bytes: 50 * MB,
        speed: 0,
        connection_count: 8,
        priority: 0,
        queue_position: 2,
      },
      {
        id: "done-img",
        file_name: "海岸几何概念海报-透明底.png",
        status: "completed",
        task_kind: "http",
        url: "https://gallery.example.net/poster-alpha.png",
        source: "mobile",
        created_at: now - 7_200_000,
        completed_at: now - 7_100_000,
        downloaded_bytes: Math.round(2.4 * MB),
        total_bytes: Math.round(2.4 * MB),
        speed: 0,
        connection_count: 2,
        priority: 0,
        queue_position: 3,
      },
      {
        id: "done-img-2",
        file_name: "极简建筑摄影集-02.png",
        status: "completed",
        task_kind: "http",
        url: "https://gallery.example.net/architecture-02.png",
        source: "mobile",
        created_at: now - 86_400_000,
        completed_at: now - 86_350_000,
        downloaded_bytes: Math.round(1.8 * MB),
        total_bytes: Math.round(1.8 * MB),
        speed: 0,
        connection_count: 2,
        priority: 0,
        queue_position: 4,
      },
      {
        id: "done-audio",
        file_name: "深夜电台-无损特辑.flac",
        status: "completed",
        task_kind: "http",
        url: "https://podcast.example.org/lossless-night.flac",
        source: "mobile",
        created_at: now - 2 * 86_400_000,
        completed_at: now - 2 * 86_400_000 + 25_000,
        downloaded_bytes: 34 * MB,
        total_bytes: 34 * MB,
        speed: 0,
        connection_count: 4,
        priority: 0,
        queue_position: 5,
      },
      {
        id: "paused-curl",
        file_name: "发行版源码归档-v0.10.32.tar.gz",
        status: "paused",
        task_kind: "http",
        url: "https://mirror.example.org/releases/maobu-v0.10.32.tar.gz",
        source: "mobile",
        created_at: now - 420_000,
        downloaded_bytes: 12 * MB,
        total_bytes: 42 * MB,
        speed: 0,
        connection_count: 4,
        priority: 0,
        queue_position: 6,
        accepts_ranges: true,
        has_temporary_headers: true,
      },
      {
        id: "failed-model",
        file_name: "开源多模态权重分卷-01.safetensors",
        status: "failed",
        task_kind: "http",
        url: "https://weights.example.net/model-part-01.safetensors",
        source: "mobile",
        created_at: now - 540_000,
        downloaded_bytes: 200 * MB,
        total_bytes: 1_503_238_554,
        speed: 0,
        connection_count: 8,
        priority: 0,
        queue_position: 7,
        error: "HTTP 403 Forbidden",
      },
      {
        id: "sched-1",
        file_name: "夜间自动备份镜像.iso",
        status: "scheduled",
        task_kind: "http",
        url: "https://mirror.example.org/night-backup.iso",
        source: "mobile",
        created_at: now - 120_000,
        scheduled_at: now + 45 * 60_000,
        downloaded_bytes: 0,
        total_bytes: 256 * MB,
        speed: 0,
        connection_count: 8,
        priority: 0,
        queue_position: 8,
      },
    ];
  }

  let tasks = scene === "empty" ? []
    : scene === "recovery" ? [{
      id: "recovery-1",
      file_name: "上次中断的大文件.iso",
      status: "interrupted",
      task_kind: "http",
      url: "https://mirror.example.org/interrupted-archive.iso",
      source: "mobile",
      created_at: now - 600_000,
      downloaded_bytes: 48 * MB,
      total_bytes: 128 * MB,
      speed: 0,
      connection_count: 8,
      priority: 0,
      queue_position: 0,
      segments: [],
    }]
    : createDemoTasks();

  const settings = {
    language: "zh-CN",
    concurrent_downloads: 3,
    connections_per_download: 8,
    speed_limit_kbps: 0,
    default_collision_policy: "rename",
    open_file_action: "builtin",
    bt_seed_enabled: false,
    bt_upload_limit_kbps: 0,
    bt_dht_enabled: true,
    bt_pex_enabled: true,
    bt_listen_port: 0,
    default_retry_max: 5,
    default_retry_base_ms: 1000,
    default_retry_max_ms: 30000,
    default_retry_policy: {
      connection_timeout_secs: 60,
      task_timeout_secs: null,
      max_retries: 5,
      backoff: "exponential",
      initial_backoff_ms: 1000,
      max_backoff_ms: 30000,
    },
    completion_sound_enabled: true,
    live_remux_mp4: true,
    metered_auto_pause: true,
    proxy_mode: "system",
    proxy_url: "",
    proxy_username: "",
    proxy_has_password: false,
    bt_tracker_subscribe_url: "",
  };

  let mobilePrefs = { media_quality_max: 0, theme_mode: initialTheme, default_completion_action: "none" };
  let dirConfig = { mode: "default_downloads", label: "Download/MaobuFetch", treeUri: "", autoSaveOnComplete: true, autoCategorySubfolder: false };
  let clipboardEnabled = true;
  let extractor = { installed: true, version: "2026.11.23", size_bytes: 3_186_416, total_bytes: 3_186_416 };
  let updatePrefs = { auto_check_update: true, last_check_at: now - 3_600_000 };
  let tags = [
    { id: "tag-work", name: "工作资料", color: "#0866be" },
    { id: "tag-media", name: "精选影音", color: "#177a48" },
    { id: "tag-archive", name: "归档素材", color: "#b45309" },
  ];
  const taskTagsMap = { "http-seg": [tags[0]], "done-vid": [tags[1]] };
  let savedViews = [];
  let categoryRules = [
    { id: "cat-video", name: "视频归档", rule_type: "ext", pattern: "mp4,mkv,mov,flv,webm", target_directory: "视频", enabled: true, priority: 10 },
    { id: "cat-image", name: "图片归档", rule_type: "ext", pattern: "jpg,jpeg,png,webp,gif", target_directory: "图片", enabled: true, priority: 20 },
  ];
  let cleanupRules = [
    { id: "builtin-brackets", name: "去除常见网站前缀", pattern: "^\\[[^\\]]+\\]\\s*", replacement: "", enabled: true, priority: 10 },
    { id: "custom-promo", name: "去除广告水印", pattern: "_广告后缀", replacement: "", enabled: true, priority: 50 },
  ];
  let taskTemplates = [
    { id: "tpl-fast", name: "高速 16 路", connections: 16, speed_limit_kbps: 0, collision_policy: "rename" },
    { id: "tpl-lite", name: "省流 2 路", connections: 2, speed_limit_kbps: 1024, collision_policy: "rename" },
  ];
  let domainTemplates = [];
  let platformNamingTemplates = [{ id: "twitter-default", platform: "twitter", template: "{title}_{id}", enabled: true, is_builtin: true }];
  let composerHistory = [{ url: "https://mirror.example.org/ubuntu/26.04/Ubuntu-26.04-desktop-amd64.iso", last_used: now - 300_000 }];
  let siteSessions = [
    { key: "douyin", name: "抖音", category: "media", host: "www.douyin.com", logged_in: true },
    { key: "bilibili", name: "哔哩哔哩", category: "media", host: "www.bilibili.com", logged_in: true },
    { key: "twitter", name: "X / Twitter", category: "media", host: "x.com", logged_in: false },
    { key: "baidupan", name: "百度网盘", category: "drive", host: "pan.baidu.com", logged_in: true },
    { key: "quark", name: "夸克网盘", category: "drive", host: "pan.quark.cn", logged_in: false },
  ];
  const verified = { app_version: "0.10.32.1", tool_version: "builtin", sample: "公开视频实测通过", scope: "download", result: "passed" };
  let compatList = [
    { platform: "bilibili", level: "verified", notes: "支持多 P、番剧与 FLV/HLS 直播录制", verification: verified, last_tested_at: "2026-12-04" },
    { platform: "douyin", level: "verified", notes: "支持无水印视频、图集与直播录制", verification: verified, last_tested_at: "2026-12-04" },
    { platform: "telegram", level: "verified", notes: "公开消息、频道按日期查找与分享导入", verification: verified, last_tested_at: "2026-12-04" },
    { platform: "youtube", level: "experimental", notes: "支持按需增强解析组件获取高画质", verification: null, last_tested_at: "2026-12-04" },
    { platform: "baidupan", level: "experimental", notes: "百度网盘分享解析与登录态直链", verification: null, last_tested_at: "" },
    { platform: "quark", level: "experimental", notes: "夸克网盘分享文件高速直链", verification: null, last_tested_at: "" },
  ];
  let btFiles = [
    { index: 1, path: "scenes/studio_hero_4k.blend", length_bytes: 2_800 * MB, selected: true, downloaded_bytes: 1_960 * MB },
    { index: 2, path: "textures/pbr_pack_8k.zip", length_bytes: 1_850 * MB, selected: true, downloaded_bytes: 1_040 * MB },
    { index: 3, path: "README_license.txt", length_bytes: 4096, selected: false, downloaded_bytes: 0 },
  ];
  let playerTracks = [
    { index: 1, kind: "audio", language: "zh", label: "中文立体声 (AAC)", selected: true },
    { index: 2, kind: "audio", language: "en", label: "English (AAC)", selected: false },
    { index: 3, kind: "subtitle", language: "zh", label: "内封中文字幕", selected: false },
  ];
  const taskCompletionActions = {};
  let nextTaskSeq = 1;

  function emit(events) {
    if (typeof window.maobuEvents === "function") window.maobuEvents(events);
  }

  function guessFilename(rawUrl, fallback) {
    try {
      const u = new URL(rawUrl);
      const seg = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || "");
      if (seg) return seg;
    } catch {}
    return fallback || ("新下载任务-" + nextTaskSeq + ".bin");
  }

  function pushNewTask(partial) {
    const task = {
      id: "preview-task-" + (nextTaskSeq++),
      file_name: partial.file_name || guessFilename(partial.url || ""),
      status: partial.status || "downloading",
      task_kind: partial.task_kind || "http",
      url: partial.url || "https://example.org/file.zip",
      source: "mobile",
      created_at: Date.now(),
      downloaded_bytes: partial.downloaded_bytes ?? 0,
      total_bytes: partial.total_bytes ?? 32 * MB,
      speed: partial.status === "scheduled" ? 0 : 3_200_000,
      connection_count: partial.connection_count || settings.connections_per_download || 8,
      active_connections: partial.status === "scheduled" ? 0 : 4,
      priority: 0,
      queue_position: 0,
      accepts_ranges: true,
      ...partial,
    };
    tasks = [task, ...tasks];
    emit([{ name: "task-added", payload: { task } }]);
    return task;
  }

  let liveTickEnabled = scene === "demo";
  setInterval(() => {
    if (!liveTickEnabled || !tasks.length) return;
    const updates = [];
    for (const task of tasks) {
      if (task.status !== "downloading") continue;
      const jitter = Math.round((Math.random() - 0.45) * 650_000);
      task.speed = Math.max(950_000, Math.min(8_200_000, (task.speed || 3_000_000) + jitter));
      if (task.total_bytes > 0) {
        const inc = Math.round(task.speed * 0.25);
        task.downloaded_bytes = (task.downloaded_bytes + inc) >= task.total_bytes * 0.96
          ? Math.round(task.total_bytes * 0.35)
          : task.downloaded_bytes + inc;
        task.eta_seconds = Math.max(1, Math.round((task.total_bytes - task.downloaded_bytes) / Math.max(1, task.speed)));
      }
      if (Array.isArray(task.segments) && task.segments.length) {
        const segPayload = task.segments.map(seg => {
          const size = seg.end_byte - seg.start_byte + 1;
          if (seg.status !== "completed" && seg.downloaded_bytes < size) {
            seg.downloaded_bytes = Math.min(size, seg.downloaded_bytes + Math.round(task.speed * 0.04));
            if (seg.downloaded_bytes >= size * 0.98) seg.downloaded_bytes = Math.round(size * 0.2);
          }
          return {
            segment_id: seg.index,
            start_offset: seg.start_byte,
            total_bytes: size,
            downloaded_bytes: seg.downloaded_bytes,
            state: seg.status === "completed" ? "completed" : "downloading",
            speed: seg.status === "completed" ? 0 : Math.round(task.speed / 6),
            retry_count: 0,
          };
        });
        emit([{ name: "task-connections", payload: { task_id: task.id, timestamp: Date.now(), segments: segPayload } }]);
      }
      updates.push({ name: "task-updated", payload: { task: { ...task } } });
    }
    if (updates.length) emit(updates);
  }, 1200);

  window.__previewSetTheme = mode => {
    mobilePrefs.theme_mode = mode;
    if (mode === "light" || mode === "dark") {
      document.documentElement.dataset.theme = mode;
      document.documentElement.style.colorScheme = mode;
    } else {
      delete document.documentElement.dataset.theme;
      document.documentElement.style.colorScheme = "light dark";
    }
  };
  window.__previewToggleLiveTick = enabled => {
    liveTickEnabled = Boolean(enabled);
    return liveTickEnabled;
  };
  window.__previewTriggerLanDrop = () => {
    if (typeof window.maobuIncoming === "function") {
      window.maobuIncoming({
        lanDrop: "maobu-lan://v1?addr=192.168.1.8%3A45123&k=MaobuLanDropKey_0123456789abcdefghijkLMNOPQ",
      });
    }
  };
  window.__previewTriggerClipboard = () => {
    if (typeof window.maobuIncoming === "function") {
      window.maobuIncoming({
        text: "https://mirror.example.org/releases/maobu-fetch-sample-4k.mp4",
        clipboard: true,
      });
    }
  };
  window.__previewSetSimulateUpdate = enabled => {
    simulateUpdate = Boolean(enabled);
  };

  function handleRequest(name, a, ok, fail) {
    switch (name) {
      case "bootstrap":
        return ok({
          tasks: tasks.map(t => ({ ...t })),
          version: "0.10.32.1",
          online: true,
          metered: false,
          theme_mode: mobilePrefs.theme_mode,
          openFileAction: settings.open_file_action,
          language: settings.language,
          startup_recovery: scene === "recovery"
            ? { interrupted_count: 1, dropped_shards: 2, recovered_tasks: ["recovery-1"] }
            : undefined,
        });
      case "startup_recovery_dismiss": return ok(null);
      case "settings_get": return ok({ ...settings });
      case "settings_save":
        Object.assign(settings, a);
        emit([{ name: "settings-updated", payload: { ...settings } }]);
        return ok(null);
      case "mobile_prefs_get": return ok({ ...mobilePrefs });
      case "mobile_prefs_set":
        if ("media_quality_max" in a) mobilePrefs.media_quality_max = Number(a.media_quality_max) || 0;
        if ("theme_mode" in a) { mobilePrefs.theme_mode = a.theme_mode; window.__previewSetTheme(a.theme_mode); }
        if ("default_completion_action" in a) mobilePrefs.default_completion_action = a.default_completion_action;
        return ok({ ...mobilePrefs });
      case "app_info":
        return ok({
          version: "0.10.32.1", core_version: "0.10.32", version_code: 1003201, abi: "arm64-v8a",
          supported_abis: ["arm64-v8a", "x86_64"], android_sdk: 35,
          engines: ["Rust HTTP Range", "librqbit BT", "原生混流"],
          used_bytes: 168 * MB, available_bytes: 24 * 1024 * MB, file_count: 4,
          total_tasks: tasks.length, completed_tasks: tasks.filter(t => t.status === "completed").length,
          total_downloaded_bytes: 2_350 * MB,
        });
      case "update_prefs_get": return ok({ ...updatePrefs });
      case "update_prefs_set":
        updatePrefs = { ...updatePrefs, auto_check_update: a.auto_check_update !== false };
        return ok({ ...updatePrefs });
      case "app_check_update":
        updatePrefs.last_check_at = Date.now();
        if (!simulateUpdate) {
          return ok({ current_version: "0.10.32.1", has_update: false, abi: "arm64-v8a", checked_at: updatePrefs.last_check_at });
        }
        return ok({
          current_version: "0.10.32.1", has_update: true, abi: "arm64-v8a", checked_at: updatePrefs.last_check_at,
          latest: {
            version: "0.10.33.1", release_date: "2026-12-05",
            release_notes: "- 预览模拟更新弹窗展示\n- 支持包内 SHA-256 校验与系统安装器唤起",
            html_url: "https://github.com/maobukeai/maobu-fetch/releases/tag/v0.10.32",
            sha256: updateSha,
          },
          selected_apk: {
            name: "maobu-fetch-android-v0.10.33.1-arm64-v8a.apk",
            download_url: "https://github.com/maobukeai/maobu-fetch/releases/tag/v0.10.32",
            size_bytes: 18_765_829, sha256: updateSha, abi: "arm64-v8a",
          },
        });
      case "app_update_download":
        setTimeout(() => emit([{ name: "update-progress", payload: { kind: "app", downloaded: 9_382_914, total: 18_765_829, percent: 50, stage: "downloading" } }]), 180);
        setTimeout(() => emit([{ name: "update-progress", payload: { kind: "app", downloaded: 18_765_829, total: 18_765_829, percent: 100, stage: "verifying" } }]), 450);
        setTimeout(() => ok({ path: "/downloads/updates/maobu-fetch-android-v0.10.33.1-arm64-v8a.apk", version: "0.10.33.1", size: 18_765_829, sha256: updateSha }), 720);
        return;
      case "app_install_apk": return ok({ started: true, needs_permission: false, message: "预览模式：已模拟调起系统安装器" });
      case "task_add": {
        const created = pushNewTask({
          url: a.url,
          file_name: a.file_name || guessFilename(a.url),
          status: a.scheduled_at ? "scheduled" : "downloading",
          scheduled_at: a.scheduled_at || null,
          connection_count: a.connections || settings.connections_per_download,
        });
        return ok({ id: created.id });
      }
      case "bt_task_add": {
        const created = pushNewTask({
          url: a.source || "magnet:?xt=urn:btih:abcdef0123456789abcdef0123456789abcdef01",
          file_name: "新添加的磁力种子任务",
          task_kind: "bt",
          total_bytes: 1_200 * MB,
          bt_meta: { info_hash: "abcdef0123456789abcdef0123456789abcdef01", selected_files: a.selected_files || [1], metadata_ready: true, seeding_requested: false, uploaded_bytes: 0 },
          bt_runtime: {
            num_peers: 12,
            num_seeds: 4,
            seeds_known: true,
            live_peers: 10,
            queued_peers: 2,
            connecting_peers: 1,
            dht_nodes: 86,
            tracker_count: 8,
            upload_speed: 0,
            seeding: false,
            fetching_metadata: false,
          },
        });
        return ok({ id: created.id, task_kind: "bt", status: "downloading" });
      }
      case "task_action": {
        const task = tasks.find(t => t.id === a.id);
        if (!task) return fail("任务不存在");
        if (a.action === "pause") { task.status = "paused"; task.speed = 0; task.active_connections = 0; }
        else if (a.action === "resume" || a.action === "retry" || a.action === "redownload") {
          task.status = "downloading"; task.speed = 3_400_000; task.error = undefined; task.active_connections = task.connection_count || 4;
        } else if (a.action === "finish") {
          task.status = "completed"; task.speed = 0; task.downloaded_bytes = task.total_bytes; task.completed_at = Date.now();
        }
        emit([{ name: "task-updated", payload: { task: { ...task } } }]);
        return ok(true);
      }
      case "task_remove":
        tasks = tasks.filter(t => t.id !== a.id);
        emit([{ name: "task-removed", payload: { id: a.id } }]);
        return ok(true);
      case "task_archive": {
        const task = tasks.find(t => t.id === a.id);
        if (!task) return fail("任务不存在");
        task.status = "cancelled"; task.speed = 0; task.completed_at = Date.now();
        emit([{ name: "task-updated", payload: { task: { ...task } } }]);
        return ok(null);
      }
      case "batch_action": {
        if (a.action === "clear_completed_records") {
          const ids = new Set((a.records || []).map(r => r.id));
          tasks = tasks.filter(t => !ids.has(t.id));
          emit([...ids].map(id => ({ name: "task-removed", payload: { id } })));
          return ok({ affected: ids.size, skipped: 0, failed: 0 });
        }
        let affected = 0;
        const events = [];
        for (const task of tasks) {
          if (a.action === "pause_all" && ["downloading", "queued", "scheduled"].includes(task.status)) {
            task.status = "paused"; task.speed = 0; affected++;
            events.push({ name: "task-updated", payload: { task: { ...task } } });
          } else if (a.action === "resume_all" && ["paused", "failed", "interrupted"].includes(task.status)) {
            task.status = "downloading"; task.speed = 2_800_000; affected++;
            events.push({ name: "task-updated", payload: { task: { ...task } } });
          }
        }
        if (events.length) emit(events);
        return ok({ affected });
      }
      case "task_start_scheduled_now": {
        const task = tasks.find(t => t.id === a.id);
        if (task) {
          task.status = "downloading"; task.scheduled_at = null; task.speed = 3_100_000;
          emit([{ name: "task-updated", payload: { task: { ...task } } }]);
        }
        return ok(null);
      }
      case "task_rename": {
        const task = tasks.find(t => t.id === a.id);
        const nextName = a.file_name || a.new_filename;
        if (task && nextName) { task.file_name = nextName; emit([{ name: "task-updated", payload: { task: { ...task } } }]); }
        return ok({ id: a.id, file_name: nextName });
      }
      case "task_update_advanced": {
        const task = tasks.find(t => t.id === a.id);
        if (task) {
          if (typeof a.priority === "number") task.priority = a.priority;
          if ("per_task_speed_limit" in a) task.per_task_speed_limit = a.per_task_speed_limit;
          emit([{ name: "task-updated", payload: { task: { ...task } } }]);
        }
        return ok({ id: a.id, ...a });
      }
      case "queue_priority_batch": {
        const updates = tasks.filter(t => (a.ids || []).includes(t.id)).map((t, idx) => {
          t.priority = a.priority ?? 1000; t.queue_position = idx;
          return { id: t.id, priority: t.priority, queue_position: t.queue_position };
        });
        emit([{ name: "queue-priority-updated", payload: updates }]);
        return ok({ affected: updates.length, skipped: (a.ids || []).length - updates.length });
      }
      case "queue_reorder": return ok(tasks.map(t => t.id));
      case "task_wait_reason": return ok({ kind: "not-waiting" });
      case "task_history_output_available": return ok(true);
      case "task_completion_action_get": return ok(taskCompletionActions[a.id] || "none");
      case "task_completion_action_set": taskCompletionActions[a.id] = a.action; return ok(a.action);
      case "task_refresh_url": return ok(true);
      case "task_verify": return ok({ id: a.id, checksum_sha256: "71ab1c878823d6fa0f8c83a2bb94edeb6b54883b1066f5d845ef9283436d798a" });
      case "diagnose_task":
        return ok({
          category: "auth-expired", title: "临时下载链接已失效",
          description: "服务器返回 HTTP 403，签名直链可能已过期。请刷新有效链接后继续断点续传。",
          suggested_actions: [{ action_id: "refetch_url", label: "刷新下载链接" }, { action_id: "retry", label: "直接重试" }],
          raw_error_redacted: "HTTP 403 Forbidden (token=***)",
        });
      case "tags_list": return ok([...tags]);
      case "task_tags_map": return ok({ ...taskTagsMap });
      case "tag_create": {
        if (tags.some(t => t.name === a.name)) return fail("标签名称已存在");
        const created = { id: "tag-" + (tags.length + 1), name: a.name, color: a.color || "#0866be" };
        tags = [...tags, created]; return ok(created);
      }
      case "tag_update": {
        const item = tags.find(t => t.id === a.id);
        if (!item) return fail("标签不存在");
        Object.assign(item, { name: a.name, color: a.color }); return ok(null);
      }
      case "tag_delete": tags = tags.filter(t => t.id !== a.id); return ok(null);
      case "task_set_tags": {
        const tid = a.task_id || a.id;
        const next = tags.filter(t => (a.tag_ids || []).includes(t.id));
        taskTagsMap[tid] = next; return ok({ task_id: tid, tags: next });
      }
      case "saved_views_list": return ok(savedViews.map(v => ({ ...v })));
      case "saved_view_save": {
        const item = { id: a.id || "view-" + (savedViews.length + 1), name: a.name, filter: a.filter };
        savedViews = [...savedViews.filter(v => v.id !== item.id), item]; return ok(item);
      }
      case "saved_view_delete": savedViews = savedViews.filter(v => v.id !== a.id); return ok(true);
      case "lan_drop_parse_uri": {
        try {
          const parsed = new URL(a.uri);
          if (parsed.protocol !== "maobu-lan:" || parsed.hostname.toLowerCase() !== "v1") return fail("无法识别此局域网二维码链接");
          return ok({ addr: parsed.searchParams.get("addr") || "", key: parsed.searchParams.get("k") || "" });
        } catch { return fail("无法识别此局域网二维码链接"); }
      }
      case "lan_drop_scan_qr":
        return ok({ uri: "maobu-lan://v1?addr=192.168.1.8%3A45123&k=MaobuLanDropKey_0123456789abcdefghijkLMNOPQ", cancelled: false });
      case "lan_drop_pull":
        siteSessions = siteSessions.map(s => (s.key === "bilibili" || s.key === "quark") ? { ...s, logged_in: true } : s);
        return ok({
          device: "桌面工作站 (Windows 11)",
          links: ["https://mirror.example.org/from-desktop-2026.iso", "https://example.org/project-spec.pdf"],
          expires_at: Date.now() + 295_000,
          synced_sessions: { count: 2, site_ids: ["bilibili", "quark"], site_names: ["哔哩哔哩", "夸克网盘"] },
        });
      case "lan_drop_push":
        return ok({ accepted: (a.links || []).length, device: "桌面工作站 (Windows 11)" });
      case "clipboard": return ok("https://mirror.example.org/releases/sample-archive-v2.zip");
      case "clipboard_enabled":
        if ("value" in a) clipboardEnabled = Boolean(a.value);
        return ok(clipboardEnabled);
      case "copy_text":
        if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(a.text || "").catch(() => {});
        return ok(true);
      case "precheck_url":
        return ok({
          original_url: a.url, final_url: a.url, redirect_chain: [], file_name: guessFilename(a.url, "sample-archive.zip"),
          file_size: 128 * MB, accepts_ranges: true, supports_resume: true, content_type: "application/octet-stream",
          suggested_connections: 8, target_directory: "/downloads", available_disk_bytes: 24 * 1024 * MB,
          required_disk_bytes: 128 * MB, disk_ok: true, disk_state: "sufficient", conflicts: [], warnings: [],
        });
      case "composer_duplicate_check": return ok([]);
      case "composer_history_list": return ok(composerHistory);
      case "composer_history_remember":
        composerHistory = [{ url: a.url, last_used: Date.now() }, ...composerHistory.filter(i => i.url !== a.url)].slice(0, 10);
        return ok(null);
      case "composer_history_clear": composerHistory = []; return ok(null);
      case "preview_prepare": {
        const isVideo = a.id === "done-vid";
        const isAudio = a.id === "done-audio";
        const token = (isVideo ? "vid-" : isAudio ? "aud-" : "img-") + a.id;
        return ok({
          token, url: "/preview/" + token,
          mime: isVideo ? "video/mp4" : isAudio ? "audio/mp4" : "image/svg+xml",
          kind: isVideo ? "video" : isAudio ? "audio" : "image",
          size: isVideo ? 50 * MB : 2_400_000,
        });
      }
      case "media_thumb":
        return ok({ token: "img-thumb-" + a.id, url: "/preview/img-" + a.id, width: 1600, height: 1000, duration_ms: a.id === "done-vid" ? 185_000 : 0 });
      case "media_subtitles":
        return ok({ items: [{ name: "城市航拍.zh.vtt", ext: "vtt", language: "zh", token: "sub-1", url: "/preview/sub-1", size: 96 }] });
      case "subtitle_read": return ok("WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n猫步下载器移动端内置影院字幕预览\n");
      case "image_file_info": return ok({ ext: "png", mime: "image/png", modified_ms: now - 7_100_000, size_bytes: 2_516_582 });
      case "image_copy": return ok(true);
      case "preview_release": return ok(true);
      case "native_player_load": return fail("Browser preview uses HTML5 video element");
      case "native_player_tracks": return ok({ tracks: playerTracks });
      case "native_player_select_track": {
        const picked = playerTracks.find(t => t.index === a.index);
        playerTracks = playerTracks.map(t => picked && t.kind === picked.kind ? { ...t, selected: t.index === a.index } : t);
        return ok({ ok: true, tracks: playerTracks });
      }
      case "bt_task_files": return ok(btFiles.map(f => ({ ...f })));
      case "bt_select_files":
        btFiles = btFiles.map(f => ({ ...f, selected: (a.selected_files || []).includes(f.index) }));
        return ok(null);
      case "bt_update_trackers": return ok({ count: 68, trackers: "https://tracker.example.org/announce" });
      case "dir_get": return ok({ ...dirConfig });
      case "dir_pick": dirConfig = { ...dirConfig, mode: "saf_tree", label: "Documents/MaobuDownloads", treeUri: "content://tree/maobu" }; return ok({ ...dirConfig });
      case "dir_pick_for_task": return ok({ treeUri: "content://tree/custom", label: "Download/CustomFolder" });
      case "dir_reset": dirConfig = { ...dirConfig, mode: "default_downloads", label: "Download/MaobuFetch", treeUri: "" }; return ok({ ...dirConfig });
      case "dir_open": return ok(true);
      case "dir_set_auto_save":
        if ("autoSaveOnComplete" in a) dirConfig.autoSaveOnComplete = Boolean(a.autoSaveOnComplete);
        if ("autoCategorySubfolder" in a) dirConfig.autoCategorySubfolder = Boolean(a.autoCategorySubfolder);
        return ok({ ...dirConfig });
      case "category_rules_list": return ok(categoryRules.map(r => ({ ...r })));
      case "category_rule_save": {
        const idx = categoryRules.findIndex(r => r.id === a.id);
        if (idx >= 0) categoryRules[idx] = { ...categoryRules[idx], ...a };
        else categoryRules = [...categoryRules, { ...a, id: a.id || "cat-" + (categoryRules.length + 1) }];
        return ok(a);
      }
      case "category_rule_delete": categoryRules = categoryRules.filter(r => r.id !== a.id); return ok(true);
      case "cleanup_rules_list": return ok(cleanupRules.map(r => ({ ...r })));
      case "cleanup_rule_save": {
        const idx = cleanupRules.findIndex(r => r.id === a.id);
        if (idx >= 0) cleanupRules[idx] = { ...cleanupRules[idx], ...a };
        else cleanupRules = [...cleanupRules, { ...a, id: a.id || "clean-" + (cleanupRules.length + 1) }];
        return ok(a);
      }
      case "cleanup_rule_delete": cleanupRules = cleanupRules.filter(r => r.id !== a.id); return ok(true);
      case "task_templates_list": return ok(taskTemplates.map(t => ({ ...t })));
      case "task_template_save": {
        const idx = taskTemplates.findIndex(t => t.id === a.id);
        if (idx >= 0) taskTemplates[idx] = { ...taskTemplates[idx], ...a };
        else taskTemplates = [...taskTemplates, { ...a, id: a.id || "tpl-" + (taskTemplates.length + 1) }];
        return ok(a);
      }
      case "task_template_delete": taskTemplates = taskTemplates.filter(t => t.id !== a.id); return ok(true);
      case "domain_templates_list": return ok(domainTemplates);
      case "domain_template_save": {
        const item = { ...a, id: a.id || "dt-" + (domainTemplates.length + 1) };
        domainTemplates = [...domainTemplates.filter(i => i.id !== item.id), item]; return ok(item);
      }
      case "domain_template_delete": domainTemplates = domainTemplates.filter(i => i.id !== a.id); return ok(null);
      case "domain_template_defaults": return ok({});
      case "platform_naming_list": return ok({ platforms: [{ id: "twitter", label: "Twitter/X" }], items: platformNamingTemplates });
      case "platform_naming_preview": return ok("twitter_作品标题_1234567890.mp4");
      case "platform_naming_save": {
        const item = { ...a, id: a.id || "pn-" + (platformNamingTemplates.length + 1) };
        platformNamingTemplates = [item, ...platformNamingTemplates.filter(i => i.id !== item.id)]; return ok(item);
      }
      case "platform_naming_delete": platformNamingTemplates = platformNamingTemplates.filter(i => i.id !== a.id); return ok(null);
      case "site_sessions_list": return ok(siteSessions.map(s => ({ ...s })));
      case "site_session_open": return ok(siteSessions.map(s => ({ ...s })));
      case "site_session_clear":
        if (a.all) siteSessions = siteSessions.map(s => ({ ...s, logged_in: false }));
        else if (a.key) siteSessions = siteSessions.map(s => s.key === a.key ? { ...s, logged_in: false } : s);
        return ok({ cleared: true, sites: siteSessions.map(s => ({ ...s })) });
      case "platform_compatibility_list": return ok(compatList.map(c => ({ ...c })));
      case "extractor_status": return ok({ ...extractor });
      case "extractor_clear": {
        const cleared = extractor.total_bytes;
        extractor = { installed: false, version: "", size_bytes: 0, total_bytes: 0 };
        return ok({ cleared_bytes: cleared, installed: false });
      }
      case "storage_info": return ok({ used_bytes: 168 * MB, file_count: 4, available_bytes: 24 * 1024 * MB });
      case "download_residue_inspect": return ok({ review: "preview-residue-1", file_count: 3, total_bytes: 4096 });
      case "download_residue_clear": return ok({ freed_bytes: 4096, deleted_files_count: 3 });
      case "cache_clear": return ok({ freed_bytes: 2 * MB, cleared_bytes: 2 * MB });
      case "proxy_test":
      case "task_proxy_test": return ok({ success: true, exit_ip: "203.0.113.8", latency_ms: 36, error: null });
      case "notification_access": return ok({ appEnabled: true, completed: "enabled", failed: "enabled" });
      case "tasks_export_links": return ok({ count: tasks.length, text: tasks.map(t => t.url).join("\n") });
      case "settings_export": return ok({ json: JSON.stringify({ schema_version: 1, settings }), task_count: tasks.length, tag_count: tags.length, encrypted: Boolean(a.password) });
      case "export_json_file": return ok({ saved: true, name: a.filename || "maobu-backup.json" });
      case "media_inspect":
        return ok({
          key: "preview-media", title: "4K 航拍演示合集", source: "网页媒体",
          formats: [{ id: 0, height: 1080, kind: "tracks", label: "1080p 原画", group: "" }, { id: 1, height: 720, kind: "tracks", label: "720p 高清", group: "" }],
          episodes: [{ id: "ep1", label: "P1 城市夜景", current: true }, { id: "ep2", label: "P2 海岸日出", current: false }],
        });
      case "media_add":
        pushNewTask({ file_name: "4K 航拍演示合集.mp4", url: "https://media.example.org/ep1.mp4", total_bytes: 85 * MB });
        return ok(true);
      default:
        return ok(name.startsWith("native_player_") ? true : {});
    }
  }

  window.Maobu = {
    request: (id, name, rawArgs) => {
      let args = {};
      try { args = rawArgs ? JSON.parse(rawArgs) : {}; } catch {}
      const ok = value => queueMicrotask(() => window.maobuReply(id, { ok: true, value }));
      const fail = error => queueMicrotask(() => window.maobuReply(id, { ok: false, error }));
      handleRequest(name, args, ok, fail);
    },
  };
})();
