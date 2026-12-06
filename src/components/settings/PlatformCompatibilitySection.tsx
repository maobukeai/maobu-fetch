import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, isDesktop } from "../../api";
import type { PlatformCompatibility } from "../../types";
import { compatibilityBadge, verificationScopeLabel } from "./platform-compatibility";

const names: Record<string, string> = {
  bilibili: "哔哩哔哩", douyin: "抖音", tiktok: "TikTok", twitter: "Twitter/X", youtube: "YouTube",
  weibo: "微博", pikpak: "PikPak", quark: "夸克网盘", baidupan: "百度网盘", baidu: "百度网盘",
  lanzou: "蓝奏云", pan123: "123云盘", "123pan": "123云盘", xiaohongshu: "小红书",
  kuaishou: "快手", xigua: "西瓜视频", telegram: "Telegram（电报）",
};
const cell = { padding: "7px 8px", borderBottom: "1px solid var(--border)", verticalAlign: "top" } as const;

export function PlatformCompatibilitySection({ items, appVersion }: { items: PlatformCompatibility[]; appVersion?: string }) {
  const [rows, setRows] = useState<PlatformCompatibility[]>(items);
  const [verifying, setVerifying] = useState<string>("");
  const [verifyError, setVerifyError] = useState<string>("");

  useEffect(() => { setRows(items); }, [items]);

  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<PlatformCompatibility>("platform-compatibility-updated", (event) => {
      if (!active || !event.payload?.platform) return;
      setRows((prev) => prev.map((r) => (r.platform === event.payload.platform ? event.payload : r)));
    }).then((fn) => {
      if (!active) {
        fn();
        return;
      }
      unlisten = fn;
    }).catch(() => {});
    return () => { active = false; unlisten?.(); };
  }, []);

  async function handleVerify(platform: string) {
    if (verifying) return;
    setVerifying(platform);
    setVerifyError("");
    try {
      const updated = await api.platformCompatibilityVerify(platform);
      if (updated?.platform) {
        setRows((prev) => prev.map((r) => (r.platform === updated.platform ? updated : r)));
      }
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifying("");
    }
  }

  return <section style={{ borderTop: "1px solid var(--border)", paddingTop: 14, display: "grid", gap: 8 }}>
    <h3 style={{ margin: 0, fontSize: 12, fontWeight: 600 }}>平台兼容性</h3>
    <p style={{ margin: 0, fontSize: 11, color: "var(--muted)", lineHeight: 1.5 }}>
      能力说明不代表当前可用保证。仅当前软件版本的完整下载样本通过（或本地下载成功自动记录），才标记为「已验证」；仅元数据/协议自检通过标记为「解析已验证」。不会后台联网扫描。
    </p>
    {verifyError && <p role="alert" style={{ margin: 0, fontSize: 11, color: "var(--danger-color, #c94444)" }}>{verifyError}</p>}
    {!rows.length ? <p style={{ color: "var(--muted)", fontSize: 11 }}>暂无兼容性记录</p> :
      <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, textAlign: "left", lineHeight: 1.5 }}>
        <thead><tr><th style={cell}>平台</th><th style={cell}>验证状态</th><th style={cell}>能力说明与限制</th><th style={cell}>验证记录</th><th style={cell}>操作</th></tr></thead>
        <tbody>{rows.map(item => {
          const badge = compatibilityBadge(item, appVersion);
          const record = item.verification;
          const busy = verifying === item.platform;
          return <tr key={item.platform}>
            <th scope="row" style={{ ...cell, minWidth: 70, fontWeight: 600 }}>{names[item.platform] || item.platform}</th>
            <td style={{ ...cell, minWidth: 84 }}><span style={{ color: "var(--text)", borderLeft: `3px solid ${badge.color}`, paddingLeft: 5 }}>{badge.label}</span></td>
            <td style={{ ...cell, minWidth: 180 }}>
              <p style={{ margin: 0 }}>{item.notes || "暂无能力说明"}</p>
              {!!item.known_issues?.length && <ul style={{ margin: "3px 0 0", paddingLeft: 16, color: "var(--muted)" }}>{item.known_issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
            </td>
            <td style={{ ...cell, minWidth: 125, maxWidth: 210, overflowWrap: "anywhere" }}>
              {!record ? <span style={{ color: "var(--muted)" }}>{item.last_tested_at ? `${item.last_tested_at} · 缺少样本与版本记录` : "未记录测试证据"}</span> :
                <details><summary style={{ cursor: "pointer", outlineColor: "var(--accent)", outlineOffset: 2 }}>{item.last_tested_at || "日期未记录"}<br />{verificationScopeLabel(record.scope)}</summary>
                  <dl style={{ margin: "5px 0 0", color: "var(--muted)" }}>
                    <dt>软件版本</dt><dd style={{ marginLeft: 8 }}>{record.app_version || "未记录"}</dd>
                    <dt>工具版本</dt><dd style={{ marginLeft: 8 }}>{record.tool_version || "未记录"}</dd>
                    <dt>样本</dt><dd style={{ marginLeft: 8, userSelect: "text" }}>{record.sample || "未记录"}</dd>
                    <dt>结果</dt><dd style={{ marginLeft: 8 }}>{record.result === "passed" ? "该层级样本通过" : record.result === "failed" ? "未通过" : "未记录"}</dd>
                  </dl>
                </details>}
            </td>
            <td style={{ ...cell, width: 64 }}>
              <button
                type="button"
                disabled={!!verifying || item.level === "unsupported"}
                onClick={() => void handleVerify(item.platform)}
                style={{ fontSize: 11, padding: "2px 8px", borderRadius: 5, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", cursor: verifying ? "default" : "pointer" }}
              >{busy ? "验证中…" : "验证"}</button>
            </td>
          </tr>;
        })}</tbody>
      </table></div>}
  </section>;
}
