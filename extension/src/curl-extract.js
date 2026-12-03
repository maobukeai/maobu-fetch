// 智能 cURL 快速下载提取器（纯函数，无 Chrome API / DOM 依赖）。
//
// 安全约束（AGENTS.md §3 / §5）：
//   - 仅提取目标 http(s) URL 与安全公开请求头（Referer / User-Agent / Origin）；
//   - 严禁提取、持久化或日志输出 Cookie / Authorization / Proxy-Authorization / -u / -b 等敏感凭证；
//   - 所有请求头值均校验并剥离控制字符（防 CRLF 注入）。

const CURL_PREFIX_RE = /^curl(?:\.exe)?(?:\s|$)/i;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

const SAFE_HEADER_MAP = new Map([
  ["referer", "Referer"],
  ["user-agent", "User-Agent"],
  ["origin", "Origin"],
]);

const SENSITIVE_HEADER_RE = /^(?:cookie|authorization|proxy-authorization|x-api-key|x-auth-token|x-access-token|x-csrf-token|x-xsrf-token)$/i;

// 必须消费紧随其后的单个参数值的常见 cURL 选项，避免把代理/表单/数据/Cookie 中的 URL 误判为下载目标。
const VALUE_FLAGS = new Set([
  "-X", "--request",
  "-H", "--header",
  "-A", "--user-agent",
  "-e", "--referer",
  "-b", "--cookie",
  "-c", "--cookie-jar",
  "-u", "--user",
  "-U", "--proxy-user",
  "-x", "--proxy", "--socks5", "--socks5-hostname", "--socks4", "--noproxy",
  "-d", "--data", "--data-raw", "--data-binary", "--data-ascii", "--data-urlencode", "--json",
  "-F", "--form", "--form-string",
  "-o", "--output",
  "-T", "--upload-file",
  "-m", "--max-time", "--connect-timeout",
  "-r", "--range",
  "-w", "--write-out",
  "-K", "--config",
  "-D", "--dump-header",
  "--url",
  "--resolve", "--connect-to", "--interface", "--cacert", "--cert", "--key",
  "--retry", "--retry-delay", "--limit-rate",
]);

const SENSITIVE_VALUE_FLAGS = new Set(["-b", "--cookie", "-u", "--user", "-U", "--proxy-user"]);

/// 判断文本是否以 `curl` 或 `curl.exe` 命令开头。
export function isCurlCommand(raw) {
  const text = String(raw || "").trim();
  return Boolean(text) && CURL_PREFIX_RE.test(text);
}

/// 预处理跨平台换行续行（bash `\` 与 Windows cmd `^`）及 cmd 常见转义。
function normalizeCurlSource(raw) {
  let text = String(raw || "").trim();
  const isCmdStyle = /\^"/.test(text) || /\^\r?\n/.test(text);
  if (isCmdStyle) {
    // 折叠 Windows cmd 行尾续行符 `^` + 换行
    text = text.replace(/\^\r?\n\s*/g, " ");
    // 折叠粘贴进单行 <input> 时被浏览器剥离换行后残留的独立 `^` 续行符
    text = text.replace(/(^|\s)\^[ \t]+(?=-|\^"|["']|https?:)/gi, "$1 ");
    // 还原 cmd 常见转义字符（保持成对双引号结构可被词法器正常切分）
    text = text.replace(/\^([&|<>%!^"])/g, "$1");
  } else {
    // 折叠 bash 行尾续行符 `\` + 换行
    text = text.replace(/\\\r?\n\s*/g, " ");
    // 折叠粘贴进单行 <input> 后残留的独立 `\` 续行符
    text = text.replace(/(^|\s)\\[ \t]+(?=-|['"]|https?:)/gi, "$1 ");
  }
  return text;
}

/// 词法切分 cURL 命令行参数，支持单引号、双引号、ANSI-C `$'...'` 与反斜杠转义。
function tokenizeCurl(command) {
  const tokens = [];
  let current = "";
  let hasToken = false;
  let i = 0;

  while (i < command.length) {
    const ch = command[i];

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      i += 1;
      continue;
    }

    // ANSI-C quoting: $'...'
    if (ch === "$" && command[i + 1] === "'") {
      hasToken = true;
      i += 2;
      while (i < command.length && command[i] !== "'") {
        if (command[i] === "\\" && i + 1 < command.length) {
          const next = command[i + 1];
          if (next === "n") current += "\n";
          else if (next === "r") current += "\r";
          else if (next === "t") current += "\t";
          else current += next;
          i += 2;
        } else {
          current += command[i];
          i += 1;
        }
      }
      if (command[i] === "'") i += 1;
      continue;
    }

    // 单引号：内部字符完全按字面量保留
    if (ch === "'") {
      hasToken = true;
      i += 1;
      while (i < command.length && command[i] !== "'") {
        current += command[i];
        i += 1;
      }
      if (command[i] === "'") i += 1;
      continue;
    }

    // 双引号：支持 \" \\ \$ \` 反转义
    if (ch === '"') {
      hasToken = true;
      i += 1;
      while (i < command.length && command[i] !== '"') {
        if (command[i] === "\\" && i + 1 < command.length && /["\\$`]/.test(command[i + 1])) {
          current += command[i + 1];
          i += 2;
        } else {
          current += command[i];
          i += 1;
        }
      }
      if (command[i] === '"') i += 1;
      continue;
    }

    // 引号外反斜杠转义
    if (ch === "\\" && i + 1 < command.length) {
      hasToken = true;
      current += command[i + 1];
      i += 2;
      continue;
    }

    hasToken = true;
    current += ch;
    i += 1;
  }

  if (hasToken) tokens.push(current);
  return tokens;
}

/// 校验并返回合法的 http(s) URL（不接收 file:/javascript:/ftp: 等协议）。
function validateHttpUrl(candidate) {
  const value = String(candidate || "").trim();
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    // 安全兜底：剥离 URL 内嵌 userinfo，防止凭据透传或意外暴露
    if (parsed.username || parsed.password) {
      parsed.username = "";
      parsed.password = "";
      return parsed.toString();
    }
    return value;
  } catch {
    return null;
  }
}

/// 校验并写入白名单安全头（Referer / User-Agent / Origin）。
function applySafeHeader(headers, rawName, rawValue) {
  const nameKey = String(rawName || "").trim().toLowerCase();
  if (!nameKey) return { sensitive: false };
  if (SENSITIVE_HEADER_RE.test(nameKey)) return { sensitive: true };

  const canonical = SAFE_HEADER_MAP.get(nameKey);
  if (!canonical) return { sensitive: false };

  let value = String(rawValue || "").trim();
  if (!value || CONTROL_CHAR_RE.test(value)) return { sensitive: false };

  if (canonical === "Referer") {
    value = value.replace(/;auto$/i, "").trim();
    if (!validateHttpUrl(value)) return { sensitive: false };
  } else if (canonical === "Origin") {
    if (!validateHttpUrl(value)) return { sensitive: false };
    try {
      const origin = new URL(value).origin;
      if (origin && origin !== "null") value = origin;
    } catch {
      return { sensitive: false };
    }
  }

  headers[canonical] = value;
  return { sensitive: false };
}

function parseHeaderLine(headers, rawHeader) {
  const line = String(rawHeader || "");
  const colonIdx = line.indexOf(":");
  if (colonIdx <= 0) return { sensitive: false };
  return applySafeHeader(headers, line.slice(0, colonIdx), line.slice(colonIdx + 1));
}

/// 从粘贴的 cURL 命令中提取目标下载 URL 与安全公开请求头。
///
/// 非 cURL 输入或无法提取合法 http(s) URL 时返回 `null`。
/// 返回 `{ url, headers, strippedSensitive }`，其中 `headers` 仅含
/// `Referer`、`User-Agent`、`Origin`（已按白名单过滤，绝不含 Cookie/Authorization）。
export function parseExtensionCurl(raw) {
  if (!isCurlCommand(raw)) return null;
  const normalized = normalizeCurlSource(raw);
  const tokens = tokenizeCurl(normalized);
  if (!tokens.length || !/^curl(?:\.exe)?$/i.test(tokens[0])) return null;

  let targetUrl = null;
  const headers = {};
  let strippedSensitive = false;
  let endOfOptions = false;

  const setUrlIfEmpty = (candidate) => {
    if (targetUrl) return;
    const valid = validateHttpUrl(candidate);
    if (valid) targetUrl = valid;
  };

  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token === "\\" || token === "^") continue;

    if (endOfOptions) {
      setUrlIfEmpty(token);
      continue;
    }

    if (token === "--") {
      endOfOptions = true;
      continue;
    }

    // 处理 --flag=value 形式
    if (token.startsWith("--") && token.includes("=")) {
      const eqIdx = token.indexOf("=");
      const flag = token.slice(0, eqIdx);
      const value = token.slice(eqIdx + 1);
      if (flag === "--url") {
        setUrlIfEmpty(value);
      } else if (flag === "--header") {
        if (parseHeaderLine(headers, value).sensitive) strippedSensitive = true;
      } else if (flag === "--referer") {
        applySafeHeader(headers, "Referer", value);
      } else if (flag === "--user-agent") {
        applySafeHeader(headers, "User-Agent", value);
      } else if (SENSITIVE_VALUE_FLAGS.has(flag)) {
        strippedSensitive = true;
      }
      continue;
    }

    // 处理短参数粘连值形式（如 -H"Referer: ..." / -A"UA" / -e"https://..." / -b"a=1" / -u"a:b"）
    if (/^-[HAebu]/.test(token) && token.length > 2) {
      const shortFlag = token.slice(0, 2);
      const inlineValue = token.slice(2);
      if (shortFlag === "-H") {
        if (parseHeaderLine(headers, inlineValue).sensitive) strippedSensitive = true;
      } else if (shortFlag === "-A") {
        applySafeHeader(headers, "User-Agent", inlineValue);
      } else if (shortFlag === "-e") {
        applySafeHeader(headers, "Referer", inlineValue);
      } else if (shortFlag === "-b" || shortFlag === "-u") {
        strippedSensitive = true;
      }
      continue;
    }

    if (VALUE_FLAGS.has(token)) {
      const nextVal = i + 1 < tokens.length ? tokens[++i] : "";
      if (token === "--url") {
        setUrlIfEmpty(nextVal);
      } else if (token === "-H" || token === "--header") {
        if (parseHeaderLine(headers, nextVal).sensitive) strippedSensitive = true;
      } else if (token === "-e" || token === "--referer") {
        applySafeHeader(headers, "Referer", nextVal);
      } else if (token === "-A" || token === "--user-agent") {
        applySafeHeader(headers, "User-Agent", nextVal);
      } else if (SENSITIVE_VALUE_FLAGS.has(token)) {
        strippedSensitive = true;
      }
      continue;
    }

    // 其他布尔开关（如 -L, -s, --compressed, -k, -i）直接跳过
    if (token.startsWith("-")) continue;

    setUrlIfEmpty(token);
  }

  if (!targetUrl) return null;
  return { url: targetUrl, headers, strippedSensitive };
}
