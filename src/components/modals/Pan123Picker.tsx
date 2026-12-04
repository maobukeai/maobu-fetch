import { useState } from "react";
import type { Pan123ShareInfo } from "../../types";
import { CloudSharePicker } from "./CloudSharePicker";
import { api } from "../../api";

export function Pan123Picker({
  shareInfo,
  selectedIds,
  onChange,
  onVerifyPassCode,
  initialPassCode,
  verifyingPassCode,
  passCodeError,
}: {
  shareInfo: Pan123ShareInfo;
  selectedIds: Set<string>;
  onChange: (next: Set<string>) => void;
  onVerifyPassCode?: (passCode: string) => void;
  initialPassCode?: string;
  verifyingPassCode?: boolean;
  passCodeError?: string;
}) {
  const [showCredForm, setShowCredForm] = useState(false);
  const [credToken, setCredToken] = useState("");
  const [hasStoredCred, setHasStoredCred] = useState(false);
  const [savedMsg, setSavedMsg] = useState("");

  const handleSaveCred = async () => {
    if (!credToken.trim()) return;
    try {
      await api.mediaCredentialSave({
        domain: ".123pan.com",
        cookie: credToken.trim(),
      });
      setHasStoredCred(true);
      setCredToken("");
      setSavedMsg("凭证已保存。公开下载失败并要求权限时，猫步会使用该凭证重试。");
      setTimeout(() => setSavedMsg(""), 4000);
    } catch (e) {
      setSavedMsg(`保存失败：${e}`);
    }
  };

  const totalSize = shareInfo.files.reduce((acc, f) => acc + (f.size || 0), 0);
  const fileCount = shareInfo.files.filter((f) => f.kind !== "folder").length;
  const folderCount = shareInfo.files.filter((f) => f.kind === "folder").length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <CloudSharePicker
        platform="pan123"
        platformDisplayName="123云盘"
        themeColor="#16a34a"
        shareInfo={{
          title: shareInfo.title,
          files: shareInfo.files.map((f) => {
            const dotIdx = f.name.lastIndexOf(".");
            return {
              id: String(f.id),
              name: f.name,
              kind: f.kind === "folder" ? "drive#folder" : "drive#file",
              size: f.size,
              path: f.name,
              extension:
                dotIdx > 0 && dotIdx < f.name.length - 1
                  ? f.name.slice(dotIdx + 1)
                  : undefined,
              category: "file",
              mimeType: "application/octet-stream",
            };
          }),
          fileCount,
          folderCount,
          totalSize,
          passCodeRequired: shareInfo.requires_password,
        }}
        selectedIds={selectedIds}
        onChange={onChange}
        onVerifyPassCode={onVerifyPassCode}
        initialPassCode={initialPassCode}
        verifyingPassCode={verifyingPassCode}
        passCodeError={passCodeError}
        tipText="优先尝试匿名下载。123云盘要求登录时，可展开下方填写本机凭证。"
      />

      <div
        style={{
          border: "1px solid var(--border-color)",
          borderRadius: 6,
          padding: "8px 12px",
          background: "var(--bg-alt)",
          fontSize: 12,
        }}
      >
        <button
          type="button"
          aria-expanded={showCredForm}
          style={{
            display: "flex",
            width: "100%",
            justifyContent: "space-between",
            alignItems: "center",
            cursor: "pointer",
            userSelect: "none",
            background: "transparent",
            border: "none",
            padding: 0,
            color: "inherit",
            font: "inherit",
            textAlign: "left",
          }}
          onClick={() => setShowCredForm((v) => !v)}
        >
          <span style={{ color: "var(--text-secondary)", display: "flex", alignItems: "center", gap: 4 }}>
            <span>🔑</span>
            <span>123云盘登录凭据配置（解决 5112 受限下载）</span>
            {hasStoredCred && (
              <span style={{ color: "var(--success)", fontSize: 11, background: "var(--success-bg)", padding: "1px 6px", borderRadius: 4 }}>
                已配置
              </span>
            )}
          </span>
          <span style={{ color: "var(--text-tertiary)", fontSize: 11 }}>
            {showCredForm ? "收起 ▲" : "展开配置 ▼"}
          </span>
        </button>

        {showCredForm && (
          <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ color: "var(--text-tertiary, #6b7280)", lineHeight: 1.4 }}>
              提示：在 123云盘 网页登录后，按 F12 在控制台或 Application/Cookie 中复制 <code>token</code>（或完整 Cookie），粘贴到下方即可解锁受限文件下载：
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                type="password"
                value={credToken}
                onChange={(e) => setCredToken(e.target.value)}
                placeholder="粘贴 123云盘 Token (如 eyJhbGciOi...) 或完整 Cookie"
                style={{
                  flex: 1,
                  padding: "4px 8px",
                  borderRadius: 4,
                  border: "1px solid var(--border-color, #d1d5db)",
                  background: "var(--bg-input, #fff)",
                  color: "var(--text-primary, #111827)",
                  fontSize: 12,
                }}
              />
              <button
                type="button"
                onClick={handleSaveCred}
                disabled={!credToken.trim()}
                style={{
                  padding: "4px 12px",
                  borderRadius: 4,
                  background: "var(--success, #16a34a)",
                  color: "#fff",
                  border: "none",
                  cursor: credToken.trim() ? "pointer" : "not-allowed",
                  opacity: credToken.trim() ? 1 : 0.5,
                  fontSize: 12,
                  whiteSpace: "nowrap",
                }}
              >
                保存凭据
              </button>
            </div>
            {savedMsg && (
              <div
                style={{
                  color: savedMsg.includes("失败")
                    ? "var(--danger, #ef4444)"
                    : "var(--success, #16a34a)",
                  fontSize: 11,
                }}
              >
                {savedMsg}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
