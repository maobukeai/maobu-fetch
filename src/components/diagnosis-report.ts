import type { ErrorCategory, ErrorDiagnosis, TaskStatus } from "../types";

export interface DiagnosisReportParams {
  taskId: string;
  status: TaskStatus;
  diagnosis: ErrorDiagnosis;
}

const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  queued: "排队中",
  downloading: "下载中",
  paused: "已暂停",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  scheduled: "计划任务",
  verifying: "校验中",
  "waiting-network": "等待网络",
  "remote-changed": "远端文件已变化",
  interrupted: "已中断",
  "paused-by-low-disk": "磁盘空间不足暂停",
  "paused-by-metered": "计费网络暂停",
};

const ERROR_CATEGORY_LABELS: Record<ErrorCategory, string> = {
  "auth-expired": "认证过期 / 权限拒绝",
  "range-invalid": "分片 Range 响应异常",
  "disk-full": "磁盘空间不足",
  "proxy-failed": "代理连接失败",
  "etag-changed": "远端文件已变更 (ETag)",
  "checksum-failed": "校验失败",
  "network-reset": "网络连接重置",
  "tls-failed": "TLS / 证书错误",
  "server-error": "服务端错误",
  timeout: "连接超时",
  "disk-io": "磁盘读写错误",
  "remote-changed": "远端资源变化",
  unknown: "未知错误",
};

const SCHEME_URL_PATTERN =
  /\b((?:https?|wss?|ftp|socks[45][ah]?):\/\/)([^\s"'<>)\]#?]+)(?:[?#][^\s"'<>)\]]*)?/gi;

const RELATIVE_QUERY_PATTERN =
  /(\/[A-Za-z0-9._~/%-]+)\?[^\s"'<>)\]]+/g;

const JSON_SECRET_FIELD_PATTERN =
  /"((?:set-)?cookie|(?:proxy-)?authorization|x-(?:luma-(?:token|signature)|auth-token|api-key|access-token|session-token)|password|passwd|proxy_password|proxy_pass|token|access_token|refresh_token|secret|api_key|apikey)"\s*:\s*"[^"]*"/gi;

const HEADER_SECRET_PATTERN =
  /\b((?:set-)?cookie|(?:proxy-)?authorization|x-(?:luma-(?:token|signature)|auth-token|api-key|access-token|session-token))\s*:\s*([^\r\n]+)/gi;

const AUTH_SCHEME_TOKEN_PATTERN =
  /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/=]+/gi;

const DIGEST_AUTH_PATTERN =
  /\b(Digest)\s+[^\r\n]+/gi;

const EMBEDDED_USERPASS_PATTERN =
  /\b([A-Za-z0-9._~%+-]+):([^@\s/"'<>]+)@([A-Za-z0-9.-]+(?::\d+)?)/g;

const SECRET_KV_PATTERN =
  /\b(token|access_token|refresh_token|auth|auth_token|sig|signature|sign|key|api_key|apikey|secret|password|passwd|pwd|proxy_pass|proxy_password|cookie|session|session_id|sid|jwt)\s*=\s*([^\s&;,"'<>)\]]+)/gi;

/**
 * 防御性脱敏诊断文本：剥离 URL 查询/哈希参数、内嵌 user:pass@ 凭证、
 * Cookie/Authorization 等敏感头、Bearer/Basic 令牌及常见 key=value 密钥。
 */
export function redactDiagnosisText(raw: string): string {
  if (!raw) return "";

  let text = raw;

  // 1. 剥离带协议 URL 中的 userinfo@、?query 与 #hash
  text = text.replace(SCHEME_URL_PATTERN, (_match, scheme: string, authorityAndPath: string) => {
    const slashIdx = authorityAndPath.indexOf("/");
    const authority = slashIdx === -1 ? authorityAndPath : authorityAndPath.slice(0, slashIdx);
    const pathPart = slashIdx === -1 ? "" : authorityAndPath.slice(slashIdx);
    const atIdx = authority.lastIndexOf("@");
    const safeAuthority =
      atIdx !== -1 ? `[redacted]@${authority.slice(atIdx + 1)}` : authority;
    return `${scheme}${safeAuthority}${pathPart}`;
  });

  // 2. 剥离相对路径后的查询字符串（如 /download/file.mp4?token=xxx）
  text = text.replace(RELATIVE_QUERY_PATTERN, "$1");

  // 3. 脱敏 JSON 键值对中的敏感字段
  text = text.replace(JSON_SECRET_FIELD_PATTERN, '"$1": "[redacted]"');

  // 4. 脱敏 HTTP 敏感请求头/响应头（Cookie / Authorization / Proxy-Authorization / X-Luma-* 等）
  text = text.replace(HEADER_SECRET_PATTERN, "$1: [redacted]");

  // 5. 脱敏文本中裸露的 Bearer / Basic / Digest 凭据
  text = text.replace(AUTH_SCHEME_TOKEN_PATTERN, "$1 [redacted]");
  text = text.replace(DIGEST_AUTH_PATTERN, "$1 [redacted]");

  // 6. 脱敏不带协议的内嵌 user:pass@host（如代理配置报错）
  text = text.replace(EMBEDDED_USERPASS_PATTERN, "[redacted]@$3");

  // 7. 脱敏残留的敏感 key=value 参数
  text = text.replace(SECRET_KV_PATTERN, "$1=[redacted]");

  return text;
}

/**
 * 格式化脱敏后的纯文本错误诊断报告，供用户一键复制到剪贴板用于排障反馈。
 */
export function formatRedactedDiagnosisReport({
  taskId,
  status,
  diagnosis,
}: DiagnosisReportParams): string {
  const statusLabel = TASK_STATUS_LABELS[status] ?? status;
  const categoryLabel = ERROR_CATEGORY_LABELS[diagnosis.category] ?? diagnosis.category;
  const safeTitle = redactDiagnosisText(diagnosis.title.trim()) || "未知错误";
  const safeDesc = redactDiagnosisText(diagnosis.description.trim()) || "（无详细说明）";
  const safeDetail = redactDiagnosisText((diagnosis.raw_error_redacted ?? "").trim());

  const actionsLines =
    diagnosis.suggested_actions.length > 0
      ? diagnosis.suggested_actions.map(
          (action) => `- ${redactDiagnosisText(action.label.trim())}`
        )
      : ["- 无"];

  return [
    "猫步下载器 错误诊断报告",
    `任务 ID: ${taskId}`,
    `任务状态: ${statusLabel} (${status})`,
    `错误分类: ${categoryLabel} (${diagnosis.category})`,
    `错误摘要: ${safeTitle}`,
    `详细说明: ${safeDesc}`,
    "建议操作:",
    ...actionsLines,
    "脱敏错误详情:",
    safeDetail || "（无原始错误文本）",
  ].join("\n");
}
