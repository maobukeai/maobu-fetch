// 媒体任务构造：从 /v1/media/probe 结果挑选格式并生成任务载荷（纯函数）。

/// 按用户偏好过滤字幕语言列表。
///
/// probe 返回的 subtitles 是 yt-dlp 字幕键（语言代码，如 "zh-Hans"/"en"）。
///   - "none"：不带字幕；
///   - "zh"：优先中文字幕（没有任何中文时保留全部，避免意外丢失字幕）；
///   - 其余（默认 "all"）：保留全部（上限 20 条）。
export function filterSubtitles(subtitles, preference = "all") {
  const list = Array.isArray(subtitles) ? subtitles.slice(0, 20) : [];
  if (preference === "none") return [];
  if (preference === "zh") {
    const zh = list.filter((item) => /^zh/i.test(String(item || "")));
    return zh.length ? zh : list;
  }
  return list;
}

export function isPublicXExtractor(extractor) {
  return extractor === "FxEmbed" || extractor === "TwitterSyndication";
}

function xAttachmentKey(format) {
  const group = /^fx-([1-9]\d*)-[1-9]\d*$/.exec(format?.id)?.[1];
  if (group) return group;
  // 旧版官方解析仅给出清晰度 ID。只有 CDN 路径能确认同一附件时才比较画质。
  return /^https:\/\/video\.twimg\.com\/((?:ext_tw_video|amplify_video)\/\d+)\//i.exec(format?.url)?.[1];
}

function requiresXAttachmentChoice(mediaType, formats) {
  if (mediaType === "mixed") return true;
  if (formats.length < 2) return false;
  if (mediaType === "gallery" || formats.some((item) => item?.image_url)) return true;
  const first = xAttachmentKey(formats[0]);
  return !first || formats.some((item) => xAttachmentKey(item) !== first);
}

function isXProgressiveMp4(format) {
  const raw = format?.url;
  if (!format?.has_video || format.image_url || format.requires_ffmpeg || typeof raw !== "string"
    || !/^https:\/\//i.test(raw) || /[\\\p{White_Space}\p{Cc}]/u.test(raw)) return false;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.hostname === "video.twimg.com" && /\.mp4$/i.test(url.pathname)
      && !url.username && !url.password && !url.port && !url.hash;
  } catch {
    return false;
  }
}

/// 按用户清晰度偏好挑选格式（P3-17）。
///
/// `preference`：
///   - "best"（默认）：最高清晰度，行为与历史版本一致；
///   - "1080" / "720"：不超过该高度的最高清晰度（无合适项时回退 best）；
///   - "audio"：明确选择音频，优先纯音频流，无则使用带音轨的格式。
/// FFmpeg 可用时优先最佳有声画质；旧桌面响应缺能力字段时保守选择单文件。
export function selectBridgeMediaFormat(result, preference = "best") {
  const rawFormats = Array.isArray(result?.formats) ? result.formats : [];
  const publicX = isPublicXExtractor(result?.extractor);
  if (publicX && requiresXAttachmentChoice(result.media_type, rawFormats)) {
    throw new Error("请在猫步下载器桌面端分析 X 原帖，手动选择要下载的附件");
  }
  const formats = publicX && result?.media_type !== "gallery" ? rawFormats.filter(isXProgressiveMp4) : rawFormats;
  if (publicX && rawFormats.length && !formats.length) throw new Error("X 未返回可下载的原始 MP4，请在桌面端重新分析原帖");
  const originals = formats.filter((item) => item.original_file);
  if (originals.length) {
    if (String(result?.extractor || "").toLowerCase() !== "pikpak" || originals.length !== 1) throw new Error("请在桌面网盘文件选择器中明确选择原文件");
    return originals[0];
  }
  if (result?.media_type === "gallery") return formats.find((item) => item.image_url) || formats.find((item) => item.url);
  if (result?.media_type === "collection") throw new Error("请在猫步下载器桌面端选择需要下载的分集");
  const ffmpegAvailable = result?.ffmpeg_available === true;
  const bitrate = (item) => typeof item.bitrate_kbps === "number"
    && Number.isFinite(item.bitrate_kbps) && item.bitrate_kbps > 0 ? item.bitrate_kbps : undefined;
  const compareBitrate = (left, right) => {
    const leftRate = bitrate(left), rightRate = bitrate(right);
    if (leftRate !== undefined && rightRate !== undefined) return rightRate - leftRate;
    return Number(rightRate !== undefined) - Number(leftRate !== undefined);
  };
  const quality = (left, right) => Number(right.height || 0) - Number(left.height || 0)
    || Number(right.width || 0) - Number(left.width || 0)
    || compareBitrate(left, right)
    || Number(Boolean(left.requires_ffmpeg)) - Number(Boolean(right.requires_ffmpeg))
    || Number(right.file_size || 0) - Number(left.file_size || 0);
  const allowed = formats.filter((item) => ffmpegAvailable || !item.requires_ffmpeg);
  if (preference === "audio" || result?.media_type === "audio") {
    const audio = allowed.filter((item) => item.has_audio && !item.audio_unknown).sort(quality);
    const selected = audio.find((item) => !item.has_video) || audio[0];
    if (selected) return selected;
    throw new Error("未找到可下载的音轨，请检查媒体权限与组件状态");
  }
  const PUBLIC_DIRECT_AUDIO_UNKNOWN_EXTRACTORS = new Set([
    "TikTokPublic",
    "KuaishouPublic",
    "Xiaohongshu",
    "XiguaPublic",
    "WeiboPublic",
  ]);
  const audible = formats.filter((item) => item.has_video && item.has_audio && !item.audio_unknown);
  const candidates = audible.filter((item) => ffmpegAvailable || !item.requires_ffmpeg).sort(quality);
  const heightCap = preference === "1080" ? 1080 : preference === "720" ? 720 : 0;
  if (heightCap > 0) {
    const withinCap = candidates.filter((item) => Number(item.height || 0) <= heightCap);
    if (withinCap.length) return withinCap[0];
  }
  if (candidates.length) return candidates[0];
  if (publicX || PUBLIC_DIRECT_AUDIO_UNKNOWN_EXTRACTORS.has(String(result?.extractor || ""))) {
    const publicDirect = formats
      .filter((item) => item.has_video && item.audio_unknown && !item.requires_ffmpeg && item.url)
      .sort(quality);
    if (heightCap > 0) {
      const withinCap = publicDirect.filter((item) => Number(item.height || 0) <= heightCap);
      if (withinCap.length) return withinCap[0];
    }
    if (publicDirect.length) return publicDirect[0];
  }
  if (audible.some((item) => item.requires_ffmpeg)) throw new Error("当前有声画质需要 FFmpeg 合并组件，请在桌面端设置中安装后重试");
  if (formats.some((item) => item.audio_unknown)) throw new Error("来源未确认音轨，未自动下载；请在桌面端手动选择‘音轨未确认’原文件，或更新组件后重新分析");
  throw new Error("未找到已确认带音轨的视频格式，请在桌面端检查并明确选择确定无声视频或纯音频");
}

function inferMediaExtension(format, isGallery) {
  if (format.extension) return format.extension;
  if (format.original_file) return "";
  if (isGallery || (format.image_url && !format.has_video)) {
    const candidate = String(format.image_url || format.url || "");
    try {
      const path = new URL(candidate).pathname;
      const match = path.match(/\.(jpe?g|png|webp|gif|avif)$/i);
      if (match) return match[1].toLowerCase().replace("jpeg", "jpg");
    } catch {}
    return "jpg";
  }
  if (format.has_audio && !format.has_video) return "m4a";
  return "mp4";
}

export function bridgeMediaTask(result, pageTitle = "媒体下载", preference = "best", subtitlePreference = "all") {
  if (result?.drm) throw new Error("检测到 DRM 保护，猫步下载器不会处理此内容");
  const format = selectBridgeMediaFormat(result, preference);
  if (!format) throw new Error("没有找到可下载的媒体格式");
  const isGallery = result?.media_type === "gallery";
  const extension = inferMediaExtension(format, isGallery);
  const baseName = String(result.title || pageTitle || "媒体下载")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 150) || "媒体下载";
  return {
    fileName: format.original_file && (!extension || baseName.toLowerCase().endsWith(`.${extension.toLowerCase()}`)) ? baseName : `${baseName}.${extension}`,
    format,
    media: {
      is_live: result.is_live === true,
      extractor: result.extractor,
      format_id: format.id,
      format_label: format.label,
      // 字幕语言按用户偏好过滤后透传给桌面端（P3-17 字幕接线 + 偏好）。
      subtitles: filterSubtitles(result.subtitles, subtitlePreference),
      thumbnail: result.thumbnail,
      requires_ffmpeg: Boolean(format.requires_ffmpeg),
      url: format.url || format.image_url || undefined,
    },
  };
}
