// 链接识别与提取（纯函数，无 Chrome API 依赖）。
//
// 用途：
//   - content script 拦截页面内 magnet: 链接点击（BT-08）；
//   - 右键"下载选中文字中的链接"：从用户选中文本提取 magnet / http(s) / tg:// 链接；
//   - X 第三方预览镜像页（fxtwitter / vxtwitter / fixupx 等）归一化为标准 x.com 帖子链接。
// 仅处理用户显式提供的文本或当前活动页地址，不做全页面扫描（AGENTS.md §5）。

const DOWNLOADABLE_MAGNET_RE = /^magnet:\?(?:[^#]*&)?xt(?:\.\d+)?=urn:(?:btih|btmh):[^&#\s]+/i;
const TELEGRAM_URL_RE = /^tg:\/\/(resolve|privatepost)\?([^#\s]+)(?:#[^\s]*)?$/i;
const X_MIRROR_ROOTS = ["fxtwitter.com", "vxtwitter.com", "fixupx.com", "fixvx.com", "twittpr.com"];
const X_MIRROR_STATUS_RE = /^\/(?:i\/(?:web\/)?|[a-zA-Z0-9_]{1,32}\/)status(?:es)?\/(\d{1,20})(?:\/.*)?$/;

/// 判断是否为 magnet: 链接（大小写不敏感；URL 解析失败时退化为前缀判断）。
export function isMagnetUrl(value) {
  const text = String(value || "").trim();
  if (!text) return false;
  try {
    return new URL(text).protocol === "magnet:";
  } catch {
    return /^magnet:/i.test(text);
  }
}

/// 磁力链接至少要包含有效的 v1（urn:btih:）或 v2/混合（urn:btmh:）infohash 参数才算可下载；
/// 只有 magnet: 前缀而无有效 xt 的字符串交给桌面端只会报错，
/// 这里提前识别，让调用方走"不是磁力"的分支。
export function isDownloadableMagnet(value) {
  const text = String(value || "").trim();
  return DOWNLOADABLE_MAGNET_RE.test(text);
}

/// 判断是否为可下载的 Telegram 协议链接（tg://resolve?... 或 tg://privatepost?...）。
export function isTelegramUrl(value) {
  const text = String(value || "").trim();
  const match = text.match(TELEGRAM_URL_RE);
  if (!match) return false;
  const kind = match[1].toLowerCase();
  const params = new URLSearchParams(match[2]);
  const getParam = (name) => {
    for (const [k, v] of params.entries()) {
      if (k.toLowerCase() === name) return v.trim();
    }
    return "";
  };
  const positiveInt = (v) => /^[1-9]\d*$/.test(v);
  const post = getParam("post");
  const thread = getParam("thread");
  if (post && !positiveInt(post)) return false;
  if (thread && !positiveInt(thread)) return false;
  if (kind === "resolve") {
    return /^[a-z0-9_]{3,64}$/i.test(getParam("domain"));
  }
  return positiveInt(getParam("channel")) && Boolean(post);
}

function isXMirrorHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  if (!host || host.startsWith("api.")) return false;
  return X_MIRROR_ROOTS.some((root) => host === root || host.endsWith(`.${root}`));
}

/// 判断是否为 X 第三方预览镜像帖子页（如 fxtwitter.com / vxtwitter.com / fixupx.com）。
export function isXMirrorPostUrl(value) {
  try {
    const parsed = new URL(String(value || "").trim());
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    if (parsed.username || parsed.password || parsed.port) return false;
    return isXMirrorHost(parsed.hostname) && X_MIRROR_STATUS_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

/// 将 X 第三方预览镜像帖子链接与 B 站移动端/多语言视频链接归一化，其余链接原样返回。
export function normalizeMediaPageUrl(value) {
  const raw = String(value || "").trim();
  if (isXMirrorPostUrl(raw)) {
    try {
      const parsed = new URL(raw);
      const normalizedPath = parsed.pathname
        .replace(/\/statuses\/(\d{1,20})/, "/status/$1")
        .replace(/(\/status\/\d{1,20}(?:\/(?:video|photo)\/\d+)?)\/[a-z]{2}\/?$/, "$1");
      return `https://x.com${normalizedPath}${parsed.search}`;
    } catch {
      return raw;
    }
  }
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    if (
      ["http:", "https:"].includes(parsed.protocol)
      && !parsed.username && !parsed.password && !parsed.port
      && (host === "m.bilibili.com" || host === "www.bilibili.com" || host === "bilibili.com")
    ) {
      const match = /^\/(?:zh-(?:Hans|Hant)\/)?video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/.exec(parsed.pathname);
      if (match && (host === "m.bilibili.com" || parsed.pathname.startsWith("/zh-"))) {
        return `https://www.bilibili.com/video/${match[1]}${parsed.search}`;
      }
    }
  } catch {}
  return raw;
}

// 剥离句尾标点：ASCII 与中文全角（。，、；：！？）都常见于正文粘贴。
const TRAILING_PUNCTUATION = /[.,;:!?}>》」』"'。，、；：！？）】〉”’]+$/;
// 扫描时直接截断的边界字符：空白、引号、尖括号、花括号与中文全角标点/括号。
const STOP_CHAR = /[\s"'<>{}，。；：！？、（）【】《》「」『』〈〉“”‘’]/;

function countChar(text, target) {
  let total = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === target) total += 1;
  }
  return total;
}

/// 从 `startIndex` 开始扫描一个带平衡括号（`()` / `[]`）的候选链接。
/// 遇到与内部不配对的 `)` 或 `]` 会立刻停止，避免把 Markdown 或外层括号后的正文粘连进来。
function scanBalancedUrl(source, startIndex) {
  let parenDepth = 0;
  let bracketDepth = 0;
  let index = startIndex;
  while (index < source.length) {
    const ch = source[index];
    if (STOP_CHAR.test(ch)) break;
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      if (parenDepth === 0) break;
      parenDepth -= 1;
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      if (bracketDepth === 0) break;
      bracketDepth -= 1;
    }
    index += 1;
  }
  return { raw: source.slice(startIndex, index), end: index };
}

function cleanCandidate(value) {
  let current = String(value || "");
  while (current) {
    const stripped = current.replace(TRAILING_PUNCTUATION, "");
    if (stripped !== current) {
      current = stripped;
      continue;
    }
    const last = current[current.length - 1];
    if (last === ")" && countChar(current, ")") > countChar(current, "(")) {
      current = current.slice(0, -1);
      continue;
    }
    if (last === "]" && countChar(current, "]") > countChar(current, "[")) {
      current = current.slice(0, -1);
      continue;
    }
    if (last === "(" && countChar(current, "(") > countChar(current, ")")) {
      current = current.slice(0, -1);
      continue;
    }
    if (last === "[" && countChar(current, "[") > countChar(current, "]")) {
      current = current.slice(0, -1);
      continue;
    }
    break;
  }
  return current;
}

const LINK_START_RE = /(?:magnet:\?|https?:\/\/|tg:\/\/(?:resolve|privatepost)\?)/gi;

/// 从任意文本提取下载链接。
///
/// 返回 `{ magnets: string[], urls: string[] }`，各自去重、保序、最多 `max` 条。
/// - magnets：`magnet:?`（支持 v1 `urn:btih:` 与 v2/混合 `urn:btmh:`）
/// - urls：`http(s)://…`（保留平衡括号，剥离句尾标点与不配对括号）及 `tg://resolve?...` / `tg://privatepost?...`
/// 纯文本中的链接由用户选中文本触发提取，不做全页面扫描。
export function extractLinksFromText(text, max = 10) {
  const source = String(text || "");
  const magnets = [];
  const urls = [];
  const pushUnique = (list, value) => {
    if (list.length >= max || list.includes(value)) return;
    list.push(value);
  };
  let cursor = 0;
  LINK_START_RE.lastIndex = 0;
  let match;
  while ((match = LINK_START_RE.exec(source)) !== null) {
    if (match.index < cursor) continue;
    const { raw, end } = scanBalancedUrl(source, match.index);
    cursor = Math.max(end, match.index + match[0].length);
    const candidate = cleanCandidate(raw);
    if (!candidate) continue;
    if (/^magnet:\?/i.test(candidate)) {
      if (isDownloadableMagnet(candidate)) pushUnique(magnets, candidate);
    } else if (/^tg:\/\//i.test(candidate)) {
      if (isTelegramUrl(candidate)) pushUnique(urls, candidate);
    } else if (/^https?:\/\/[^/\s]+/i.test(candidate)) {
      pushUnique(urls, candidate);
    }
  }
  return { magnets, urls };
}
