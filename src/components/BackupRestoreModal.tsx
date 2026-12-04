import { useEffect, useId, useState, type CSSProperties } from "react";
import { open as pickPath, save as savePath } from "@tauri-apps/plugin-dialog";
import {
  AlertCircle,
  Eye,
  EyeOff,
  LoaderCircle,
  Lock,
  ShieldCheck,
} from "lucide-react";
import { api } from "../api";
import type { RestorePreview } from "../types";
import { Modal } from "./common/Modal";

interface BackupRestoreModalProps {
  notify: (msg: string, kind?: "ok" | "error") => void;
  backupOpen: boolean;
  setBackupOpen: (open: boolean) => void;
  restoreOpen: boolean;
  setRestoreOpen: (open: boolean) => void;
}

const eyeBtnStyle: CSSProperties = {
  position: "absolute",
  right: "6px",
  top: "50%",
  transform: "translateY(-50%)",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: "24px",
  height: "24px",
  padding: 0,
  border: "none",
  borderRadius: "5px",
  background: "transparent",
  color: "var(--muted)",
  cursor: "pointer",
};

const statsGridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: "8px",
};

const statCardStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "2px",
  padding: "8px 10px",
  borderRadius: "8px",
  background: "var(--bg-alt)",
  border: "1px solid var(--border)",
};

const statLabelStyle: CSSProperties = {
  fontSize: "11px",
  color: "var(--muted)",
  lineHeight: 1.3,
};

const statValueStyle: CSSProperties = {
  fontSize: "13px",
  fontWeight: 600,
  color: "var(--text)",
  fontVariantNumeric: "tabular-nums",
  lineHeight: 1.35,
};

function PasswordField({
  id,
  label,
  value,
  visible,
  placeholder,
  disabled,
  autoFocus,
  autoComplete,
  invalid,
  onChange,
  onToggleVisible,
  onEnter,
}: {
  id: string;
  label: string;
  value: string;
  visible: boolean;
  placeholder: string;
  disabled?: boolean;
  autoFocus?: boolean;
  autoComplete: string;
  invalid?: boolean;
  onChange: (next: string) => void;
  onToggleVisible: () => void;
  onEnter?: () => void;
}) {
  return (
    <div className="lm-field">
      <div className="lm-field-header">
        <label htmlFor={id} className="lm-field-label">
          {label}
        </label>
      </div>
      <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
        <input
          id={id}
          type={visible ? "text" : "password"}
          className="lm-input"
          style={{
            paddingRight: "34px",
            borderColor: invalid ? "var(--danger)" : undefined,
          }}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && onEnter) {
              e.preventDefault();
              onEnter();
            }
          }}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          autoComplete={autoComplete}
          aria-invalid={invalid || undefined}
        />
        <button
          type="button"
          style={eyeBtnStyle}
          onClick={onToggleVisible}
          disabled={disabled}
          aria-label={visible ? `隐藏${label}` : `显示${label}`}
          aria-pressed={visible}
          title={visible ? "隐藏密码" : "显示密码"}
        >
          {visible ? (
            <EyeOff size={14} aria-hidden="true" />
          ) : (
            <Eye size={14} aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}

export function BackupRestoreModal({
  notify,
  backupOpen,
  setBackupOpen,
  restoreOpen,
  setRestoreOpen,
}: BackupRestoreModalProps) {
  const backupPwdId = useId();
  const backupConfirmPwdId = useId();
  const restorePwdId = useId();

  const [backupIncludeAuth, setBackupIncludeAuth] = useState(false);
  const [backupPassword, setBackupPassword] = useState("");
  const [backupConfirmPassword, setBackupConfirmPassword] = useState("");
  const [showBackupPassword, setShowBackupPassword] = useState(false);
  const [showBackupConfirmPassword, setShowBackupConfirmPassword] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);

  const [restorePath, setRestorePath] = useState<string | null>(null);
  const [restorePasswordOpen, setRestorePasswordOpen] = useState(false);
  const [restorePassword, setRestorePassword] = useState("");
  const [showRestorePassword, setShowRestorePassword] = useState(false);
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);

  const passwordMismatch =
    backupIncludeAuth &&
    backupConfirmPassword.length > 0 &&
    backupPassword !== backupConfirmPassword;

  const canConfirmBackup =
    !backupBusy &&
    (!backupIncludeAuth ||
      (backupPassword.length > 0 &&
        backupConfirmPassword.length > 0 &&
        backupPassword === backupConfirmPassword));

  const closeBackupModal = () => {
    if (backupBusy) return;
    setBackupOpen(false);
    setBackupPassword("");
    setBackupConfirmPassword("");
    setShowBackupPassword(false);
    setShowBackupConfirmPassword(false);
  };

  const startRestore = async () => {
    try {
      const path = await pickPath({
        multiple: false,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof path !== "string") return;
      setRestorePath(path);
      setRestorePassword("");
      setShowRestorePassword(false);
      // 先尝试无密码预览；若文件已加密，后端返回"备份文件已加密，请输入密码"，前端弹密码框。
      const preview = await api.backupPreview(path, null);
      setRestorePreview(preview);
    } catch (error) {
      const message = String(error);
      // P2#7 修复：使用局部变量 path 替代还未更新的 React state restorePath
      if (message.includes("加密")) {
        setRestorePasswordOpen(true);
      } else {
        notify(message, "error");
        setRestorePath(null);
      }
    }
  };

  useEffect(() => {
    if (!restoreOpen) return;
    setRestoreOpen(false);
    void startRestore();
  }, [restoreOpen]);

  const confirmBackup = async () => {
    if (backupIncludeAuth) {
      if (!backupPassword) {
        notify("包含认证信息的备份必须设置密码", "error");
        return;
      }
      if (backupPassword !== backupConfirmPassword) {
        notify("两次输入的加密密码不一致，请重新确认", "error");
        return;
      }
    }
    setBackupBusy(true);
    try {
      const path = await savePath({
        defaultPath: "maobu-backup.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!path) {
        setBackupOpen(false);
        return;
      }
      await api.backupExport(path, backupIncludeAuth, backupIncludeAuth ? backupPassword : null);
      notify(backupIncludeAuth ? "已创建加密备份" : "已创建完整备份");
      setBackupOpen(false);
      setBackupPassword("");
      setBackupConfirmPassword("");
      setShowBackupPassword(false);
      setShowBackupConfirmPassword(false);
    } catch (error) {
      notify(String(error), "error");
    } finally {
      setBackupBusy(false);
    }
  };

  const submitRestorePassword = async () => {
    if (!restorePath || !restorePassword || restoreBusy) return;
    setRestoreBusy(true);
    try {
      const preview = await api.backupPreview(restorePath, restorePassword || null);
      setRestorePreview(preview);
      setRestorePasswordOpen(false);
      setShowRestorePassword(false);
    } catch (error) {
      notify(String(error), "error");
    } finally {
      setRestoreBusy(false);
    }
  };

  const confirmRestore = async () => {
    if (!restorePath || restoreBusy) return;
    setRestoreBusy(true);
    try {
      const stats = await api.backupRestore(restorePath, restorePassword || null);
      notify(
        `恢复完成：新增 ${stats.added_tasks} 个任务，跳过 ${stats.skipped_tasks} 个，应用 ${stats.rules_applied} 条规则${
          stats.settings_replaced ? "，设置已替换" : ""
        }`
      );
      // 通知 App 层刷新快捷视图等衍生状态（恢复可能改写 saved_views 表）。
      window.dispatchEvent(new CustomEvent("maobu:backup-restored"));
      setRestorePreview(null);
      setRestorePath(null);
      setRestorePassword("");
      setShowRestorePassword(false);
    } catch (error) {
      notify(String(error), "error");
    } finally {
      setRestoreBusy(false);
    }
  };

  const cancelRestore = () => {
    if (restoreBusy) return;
    setRestorePreview(null);
    setRestorePath(null);
    setRestorePassword("");
    setShowRestorePassword(false);
    setRestorePasswordOpen(false);
  };

  const totalRulesApplied = restorePreview
    ? restorePreview.new_category_rules +
      restorePreview.override_category_rules +
      restorePreview.new_filename_cleanup_rules +
      restorePreview.override_filename_cleanup_rules +
      restorePreview.new_presets +
      restorePreview.override_presets
    : 0;

  return (
    <>
      {backupOpen && (
        <Modal
          title="创建完整备份"
          onClose={closeBackupModal}
          dialogClassName="lm-dialog"
          escapeClosable={!backupBusy}
          headerAction={
            backupIncludeAuth ? (
              <span className="lm-eyebrow">
                <Lock size={11} aria-hidden="true" />
                加密导出
              </span>
            ) : undefined
          }
        >
          <div className="lm-body">
            <p className="lm-lead">
              导出下载记录、分类规则、文件名清理规则、平台命名模板、下载预设与全局设置。
            </p>
            <label className="lm-check">
              <input
                type="checkbox"
                checked={backupIncludeAuth}
                disabled={backupBusy}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setBackupIncludeAuth(checked);
                  if (!checked) {
                    setBackupPassword("");
                    setBackupConfirmPassword("");
                    setShowBackupPassword(false);
                    setShowBackupConfirmPassword(false);
                  }
                }}
              />
              <span>包含认证信息（Cookie / Authorization / 代理密码）</span>
            </label>
            {backupIncludeAuth && (
              <>
                <PasswordField
                  id={backupPwdId}
                  label="加密密码"
                  value={backupPassword}
                  visible={showBackupPassword}
                  placeholder="包含认证信息的备份必须设置密码"
                  disabled={backupBusy}
                  autoFocus
                  autoComplete="new-password"
                  onChange={setBackupPassword}
                  onToggleVisible={() => setShowBackupPassword((v) => !v)}
                />
                <PasswordField
                  id={backupConfirmPwdId}
                  label="确认密码"
                  value={backupConfirmPassword}
                  visible={showBackupConfirmPassword}
                  placeholder="再次输入加密密码以确认"
                  disabled={backupBusy}
                  autoComplete="new-password"
                  invalid={passwordMismatch}
                  onChange={setBackupConfirmPassword}
                  onToggleVisible={() => setShowBackupConfirmPassword((v) => !v)}
                  onEnter={canConfirmBackup ? () => void confirmBackup() : undefined}
                />
                {passwordMismatch && (
                  <div className="lm-error" role="alert">
                    <AlertCircle size={13} aria-hidden="true" />
                    <span>两次输入的密码不一致，请核对后再导出。</span>
                  </div>
                )}
              </>
            )}
          </div>
          <div className="dialog-actions">
            <button type="button" onClick={closeBackupModal} disabled={backupBusy}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={!canConfirmBackup}
              onClick={() => void confirmBackup()}
            >
              {backupBusy ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : "导出备份"}
            </button>
          </div>
        </Modal>
      )}

      {restorePasswordOpen && (
        <Modal
          title="输入备份解密密码"
          onClose={cancelRestore}
          dialogClassName="lm-dialog lm-dialog-compact"
          escapeClosable={!restoreBusy}
          headerAction={
            <span className="lm-eyebrow">
              <Lock size={11} aria-hidden="true" />
              已加密
            </span>
          }
        >
          <div className="lm-body">
            <p className="lm-lead">
              该备份文件已包含加密的认证信息，请输入导出时设置的解密密码。
            </p>
            <PasswordField
              id={restorePwdId}
              label="解密密码"
              value={restorePassword}
              visible={showRestorePassword}
              placeholder="输入备份密码"
              disabled={restoreBusy}
              autoFocus
              autoComplete="current-password"
              onChange={setRestorePassword}
              onToggleVisible={() => setShowRestorePassword((v) => !v)}
              onEnter={() => void submitRestorePassword()}
            />
          </div>
          <div className="dialog-actions">
            <button type="button" onClick={cancelRestore} disabled={restoreBusy}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={restoreBusy || !restorePassword}
              onClick={() => void submitRestorePassword()}
            >
              {restoreBusy ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : "确认"}
            </button>
          </div>
        </Modal>
      )}

      {restorePreview && (
        <Modal
          title="恢复备份预览"
          onClose={cancelRestore}
          dialogClassName="lm-dialog"
          escapeClosable={!restoreBusy}
          headerAction={
            restorePreview.app_version ? (
              <span className="lm-eyebrow">
                <ShieldCheck size={11} aria-hidden="true" />
                v{restorePreview.app_version}
              </span>
            ) : undefined
          }
        >
          <div className="lm-body">
            <p className="lm-lead">确认将以下数据应用到当前应用程序：</p>

            <div style={statsGridStyle} role="region" aria-label="恢复统计概览">
              <div style={statCardStyle}>
                <span style={statLabelStyle}>新增任务</span>
                <strong style={{ ...statValueStyle, color: "var(--accent)" }}>
                  {restorePreview.new_tasks} 个
                </strong>
              </div>
              <div style={statCardStyle}>
                <span style={statLabelStyle}>跳过任务</span>
                <strong style={statValueStyle}>
                  {restorePreview.duplicate_tasks} 个
                </strong>
              </div>
              <div style={statCardStyle}>
                <span style={statLabelStyle}>应用规则</span>
                <strong style={statValueStyle}>
                  {totalRulesApplied} 条
                </strong>
              </div>
              <div style={statCardStyle}>
                <span style={statLabelStyle}>设置覆盖</span>
                <strong
                  style={{
                    ...statValueStyle,
                    color: !restorePreview.settings_diff.identical
                      ? "var(--warning)"
                      : "var(--muted)",
                  }}
                >
                  {!restorePreview.settings_diff.identical ? "将覆盖当前设置" : "与当前设置相同"}
                </strong>
              </div>
            </div>

            <ul className="lm-file-list" aria-label="恢复明细">
              <li>
                分类规则：新增 {restorePreview.new_category_rules} 条（覆盖{" "}
                {restorePreview.override_category_rules} 条）
              </li>
              <li>
                文件名清理规则：新增 {restorePreview.new_filename_cleanup_rules} 条（覆盖{" "}
                {restorePreview.override_filename_cleanup_rules} 条）
              </li>
              <li>
                下载预设：新增 {restorePreview.new_presets} 条（覆盖{" "}
                {restorePreview.override_presets} 条）
              </li>
              <li>URL 历史：新增 {restorePreview.new_url_history} 条</li>
              <li>应用快捷视图：{restorePreview.new_saved_views ?? 0} 条</li>
            </ul>
          </div>
          <div className="dialog-actions">
            <button type="button" onClick={cancelRestore} disabled={restoreBusy}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={restoreBusy}
              onClick={() => void confirmRestore()}
            >
              {restoreBusy ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : "确认恢复"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
