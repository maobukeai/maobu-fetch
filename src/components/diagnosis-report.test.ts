import type { ErrorDiagnosis } from "../types";
import {
  formatRedactedDiagnosisReport,
  redactDiagnosisText,
} from "./diagnosis-report";

const assert = {
  equal<T>(actual: T, expected: T, message?: string) {
    if (actual !== expected) {
      throw new Error(
        `${message ? `${message}: ` : ""}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      );
    }
  },
  ok(condition: unknown, message?: string) {
    if (!condition) {
      throw new Error(message || "assertion failed");
    }
  },
};

function runTests() {
  // 1. Strips URL query strings, hash fragments, and embedded user:pass credentials
  {
    const raw =
      "GET https://alice:superSecret@cdn.example.com/files/archive.zip?token=tok_999&sig=abc123#access_token=frag_xyz failed with 403";
    const redacted = redactDiagnosisText(raw);

    assert.equal(
      redacted,
      "GET https://[redacted]@cdn.example.com/files/archive.zip failed with 403",
      "URL user:pass, query, and hash should be stripped"
    );
    assert.ok(!redacted.includes("alice"), "username must not remain");
    assert.ok(!redacted.includes("superSecret"), "password must not remain");
    assert.ok(!redacted.includes("tok_999"), "query token must not remain");
    assert.ok(!redacted.includes("abc123"), "query sig must not remain");
    assert.ok(!redacted.includes("frag_xyz"), "hash fragment must not remain");
  }

  // 2. Handles passwords containing '@' inside scheme URLs
  {
    const raw =
      "proxy error on socks5h://ops:p@ssw0rd@proxy.internal:1080/tunnel?auth=1";
    const redacted = redactDiagnosisText(raw);

    assert.equal(
      redacted,
      "proxy error on socks5h://[redacted]@proxy.internal:1080/tunnel",
      "password containing @ should be stripped up to final @"
    );
    assert.ok(!redacted.includes("p@ssw0rd"), "embedded password must not remain");
    assert.ok(!redacted.includes("ops:"), "embedded user must not remain");
  }

  // 3. Redacts Cookie, Set-Cookie, Authorization, Proxy-Authorization, and X-Luma headers
  {
    const raw = [
      "HTTP 401 Unauthorized",
      "Cookie: session=abc123; SESSDATA=secret_val",
      "Set-Cookie: sid=xyz789; HttpOnly",
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
      "Proxy-Authorization: Basic dXNlcjpwYXNz",
      "X-Luma-Token: luma_secret_token",
    ].join("\n");

    const redacted = redactDiagnosisText(raw);

    assert.ok(redacted.includes("Cookie: [redacted]"), "Cookie header redacted");
    assert.ok(redacted.includes("Set-Cookie: [redacted]"), "Set-Cookie header redacted");
    assert.ok(redacted.includes("Authorization: [redacted]"), "Authorization header redacted");
    assert.ok(
      redacted.includes("Proxy-Authorization: [redacted]"),
      "Proxy-Authorization header redacted"
    );
    assert.ok(redacted.includes("X-Luma-Token: [redacted]"), "X-Luma-Token header redacted");
    assert.ok(!redacted.includes("SESSDATA"), "cookie value must not leak");
    assert.ok(!redacted.includes("eyJhbGciOiJIUzI1NiJ9"), "JWT must not leak");
    assert.ok(!redacted.includes("dXNlcjpwYXNz"), "Basic auth must not leak");
    assert.ok(!redacted.includes("luma_secret_token"), "X-Luma token must not leak");
  }

  // 4. Redacts inline Bearer/Basic tokens, bare user:pass@host, and secret key=value pairs
  {
    const raw =
      "upstream rejected Bearer sk_live_12345 via admin:proxySecret@127.0.0.1:7890 with access_token=tok_abc&password=pw_999";
    const redacted = redactDiagnosisText(raw);

    assert.ok(redacted.includes("Bearer [redacted]"), "Bearer token redacted");
    assert.ok(redacted.includes("[redacted]@127.0.0.1:7890"), "bare user:pass@host redacted");
    assert.ok(redacted.includes("access_token=[redacted]"), "access_token redacted");
    assert.ok(redacted.includes("password=[redacted]"), "password redacted");
    assert.ok(!redacted.includes("sk_live_12345"), "Bearer secret must not leak");
    assert.ok(!redacted.includes("proxySecret"), "proxy password must not leak");
    assert.ok(!redacted.includes("tok_abc"), "access_token value must not leak");
    assert.ok(!redacted.includes("pw_999"), "password value must not leak");
  }

  // 5. Redacts JSON-encoded secrets and relative path query strings
  {
    const raw =
      'failed request /api/download/movie.mp4?expires=170000&sig=deadbeef payload={"Cookie":"a=1","proxy_password":"secret"}';
    const redacted = redactDiagnosisText(raw);

    assert.ok(redacted.includes("/api/download/movie.mp4 "), "relative path query stripped");
    assert.ok(redacted.includes('"Cookie": "[redacted]"'), "JSON Cookie redacted");
    assert.ok(
      redacted.includes('"proxy_password": "[redacted]"'),
      "JSON proxy_password redacted"
    );
    assert.ok(!redacted.includes("deadbeef"), "sig must not leak");
    assert.ok(!redacted.includes("secret"), "JSON secret must not leak");
  }

  // 6. Preserves non-sensitive troubleshooting details
  {
    const raw = "HTTP 503 Service Unavailable; ETag mismatch; available=120MB required=512MB";
    assert.equal(redactDiagnosisText(raw), raw, "non-sensitive diagnostics preserved");
  }

  // 7. Formats structured troubleshooting report with all required sections and redacted fields
  {
    const diagnosis: ErrorDiagnosis = {
      category: "auth-expired",
      title: "链接鉴权已过期",
      description: "访问 https://cdn.example.com/v.mp4?token=secret_in_desc 时返回 403。",
      suggested_actions: [
        { action_id: "refetch_url", label: "重新获取下载链接" },
        { action_id: "retry", label: "重试下载" },
      ],
      raw_error_redacted:
        "403 Forbidden\nAuthorization: Bearer top_secret_jwt\nCookie: sid=my_cookie\nProxy: user:pw@10.0.0.1:8080",
    };

    const report = formatRedactedDiagnosisReport({
      taskId: "task-42",
      status: "failed",
      diagnosis,
    });

    assert.ok(report.includes("猫步下载器 错误诊断报告"), "includes header");
    assert.ok(report.includes("任务 ID: task-42"), "includes taskId");
    assert.ok(report.includes("任务状态: 失败 (failed)"), "includes task status");
    assert.ok(
      report.includes("错误分类: 认证过期 / 权限拒绝 (auth-expired)"),
      "includes error category"
    );
    assert.ok(report.includes("错误摘要: 链接鉴权已过期"), "includes summary");
    assert.ok(report.includes("https://cdn.example.com/v.mp4"), "preserves clean URL");
    assert.ok(report.includes("- 重新获取下载链接"), "includes action 1");
    assert.ok(report.includes("- 重试下载"), "includes action 2");
    assert.ok(report.includes("403 Forbidden"), "includes status error");
    assert.ok(report.includes("Authorization: [redacted]"), "redacts Authorization");
    assert.ok(report.includes("Cookie: [redacted]"), "redacts Cookie");
    assert.ok(report.includes("[redacted]@10.0.0.1:8080"), "redacts proxy credentials");

    assert.ok(!report.includes("secret_in_desc"), "description query secret must not leak");
    assert.ok(!report.includes("top_secret_jwt"), "JWT must not leak");
    assert.ok(!report.includes("my_cookie"), "Cookie must not leak");
    assert.ok(!report.includes("user:pw"), "proxy user:pw must not leak");
  }

  // 8. Handles empty raw_error_redacted and empty suggested_actions gracefully
  {
    const diagnosis: ErrorDiagnosis = {
      category: "disk-full",
      title: "磁盘剩余空间不足",
      description: "请清理磁盘空间或更换保存目录。",
      suggested_actions: [],
      raw_error_redacted: "   ",
    };

    const report = formatRedactedDiagnosisReport({
      taskId: "task-low-disk",
      status: "paused-by-low-disk",
      diagnosis,
    });

    assert.ok(
      report.includes("任务状态: 磁盘空间不足暂停 (paused-by-low-disk)"),
      "maps low-disk status"
    );
    assert.ok(report.includes("- 无"), "handles empty actions");
    assert.ok(report.includes("（无原始错误文本）"), "handles empty raw error");
  }

  console.log("diagnosis-report.test.ts: all assertions passed");
}

runTests();
