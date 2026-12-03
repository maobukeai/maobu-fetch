import { useEffect, useRef, useState } from "react";
import { AlertCircle, ChevronDown, Clipboard, ExternalLink, Link2, RefreshCw, Terminal } from "lucide-react";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { api } from "../../api";
import { t, useLocale } from "../../i18n";
import { parseCurlCommand } from "../../services/curl-parser";
import type { DownloadTask } from "../../types";
import { Modal } from "../common/Modal";
import { buildRefreshHeaderUpdates, REFRESH_HEADER_NAMES, validRefreshUrl, type RefreshHeaderName } from "./light-modals-model";

export function RefreshUrlDialog({
  task,
  onClose,
  notify,
}: {
  task: DownloadTask;
  onClose: () => void;
  notify?: (msg: string, type?: "ok" | "error") => void;
}) {
  useLocale();
  const [newUrl, setNewUrl] = useState("");
  const [showHeaders, setShowHeaders] = useState(false);
  const [headerValues, setHeaderValues] = useState<Partial<Record<RefreshHeaderName, string>>>({});
  const [curlNotice, setCurlNotice] = useState<{ url: string; headerCount: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const applyUrlInput = (raw: string) => {
    const parsed = parseCurlCommand(raw);
    if (parsed) {
      const nextHeaders: Partial<Record<RefreshHeaderName, string>> = {};
      let appliedCount = 0;
      if (parsed.referer) {
        nextHeaders.Referer = parsed.referer;
        appliedCount += 1;
      }
      if (parsed.userAgent) {
        nextHeaders["User-Agent"] = parsed.userAgent;
        appliedCount += 1;
      }
      if (parsed.cookie) {
        nextHeaders.Cookie = parsed.cookie;
        appliedCount += 1;
      }
      if (parsed.authorization) {
        nextHeaders.Authorization = parsed.authorization;
        appliedCount += 1;
      }
      setNewUrl(parsed.url);
      setHeaderValues(nextHeaders);
      setCurlNotice({ url: parsed.url, headerCount: appliedCount });
      setError(undefined);
      return;
    }
    setNewUrl(raw);
    setCurlNotice((current) => (current && raw.trim() === current.url ? current : null));
    setError(undefined);
  };

  useEffect(() => {
    inputRef.current?.focus();
    let active = true;
    // 尝试读取剪贴板中是否有可用链接或 cURL 命令
    void readText()
      .then((clip) => {
        if (!active || !clip) return;
        const parsedCurl = parseCurlCommand(clip);
        if (parsedCurl && validRefreshUrl(parsedCurl.url) && parsedCurl.url !== task.url) {
          if (!inputRef.current?.value) {
            applyUrlInput(clip);
          }
          return;
        }
        const trimmed = clip.trim();
        if (validRefreshUrl(trimmed) && trimmed !== task.url) {
          setNewUrl(current => current || trimmed);
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [task.url]);

  const handlePasteClipboard = async () => {
    try {
      const clip = await readText();
      if (clip) {
        applyUrlInput(clip.trim());
      }
    } catch {
      notify?.(t("common.copyFailed") || "读取剪贴板失败", "error");
    }
  };

  const handleOpenSource = () => {
    if (task.url.startsWith("http://") || task.url.startsWith("https://")) {
      void api.openExternalUrl(task.url).catch(err => setError(String(err)));
    }
  };

  const submit = async (andResume = true) => {
    const trimmed = newUrl.trim();
    if (!trimmed) {
      setError(t("dialogs.urlRequired") || "请输入新的下载链接");
      return;
    }
    if (!validRefreshUrl(trimmed)) {
      setError(t("dialogs.invalidUrlProtocol"));
      return;
    }
    const { updates, invalidHeader } = buildRefreshHeaderUpdates(headerValues);
    if (invalidHeader) {
      setShowHeaders(true);
      setError(t("dialogs.invalidRefreshHeader", { header: invalidHeader }));
      return;
    }

    setBusy(true);
    setError(undefined);
    try {
      await api.refreshTaskUrl(task.id, trimmed, undefined, updates);
      if (andResume) {
        try {
          await api.action(task.id, "resume");
        } catch (err) {
          notify?.(t("dialogs.urlResumeFailed", { error: String(err) }), "error");
          onClose();
          return;
        }
      }
      notify?.(t("dialogs.urlRefreshed") || "下载链接已更新", "ok");
      onClose();
    } catch (err: unknown) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t("dialogs.refreshUrlTitle") || "刷新下载链接"}
      onClose={onClose}
      dialogClassName="lm-dialog lm-refresh-dialog"
      headerAction={
        <span className="lm-eyebrow">{t("dialogs.refreshResumeBadge")}</span>
      }
    >
      <div className="lm-body">
        <div className="lm-file-pill">
          <Link2 size={13} aria-hidden="true" />
          <span className="lm-file-pill-name" title={task.file_name}>
            {task.file_name}
          </span>
        </div>

        <div className="lm-field">
          <div className="lm-field-header">
            <span className="lm-field-label">
              {t("dialogs.originalUrl") || "原链接"}
            </span>
            {task.url.startsWith("http") && (
              <button
                type="button"
                className="lm-ghost-btn"
                onClick={handleOpenSource}
                title={
                  t("dialogs.openOriginalInBrowser") || "在浏览器中打开原网页"
                }
              >
                <ExternalLink size={11} />
                {t("dialogs.openInBrowser") || "打开原链接"}
              </button>
            )}
          </div>
          <div className="lm-url-box">{task.url}</div>
        </div>

        <div className="lm-field">
          <div className="lm-field-header">
            <label htmlFor="refresh-url-input" className="lm-field-label">
              {t("dialogs.newUrl") || "新链接"}
            </label>
            <button
              type="button"
              className="lm-ghost-btn"
              onClick={handlePasteClipboard}
            >
              <Clipboard size={11} />
              {t("common.paste") || "粘贴"}
            </button>
          </div>
          <input
            id="refresh-url-input"
            ref={inputRef}
            className="lm-input"
            type="text"
            placeholder="https://... 或粘贴 cURL 命令"
            value={newUrl}
            onChange={(e) => applyUrlInput(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData?.getData("text");
              if (pasted && parseCurlCommand(pasted)) {
                e.preventDefault();
                applyUrlInput(pasted);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !busy) {
                void submit(true);
              }
            }}
            disabled={busy}
          />
          {curlNotice && (
            <div className="lm-curl-badge-row">
              <button
                type="button"
                className="nt-curl-badge"
                onClick={() => setShowHeaders(true)}
                title="点击展开请求头区域查看已提取的字段"
              >
                <Terminal size={10} strokeWidth={2.3} />
                {curlNotice.headerCount > 0
                  ? `已从 cURL 提取新链接与 ${curlNotice.headerCount} 项请求头`
                  : "已从 cURL 提取新链接"}
              </button>
            </div>
          )}
        </div>

        <div className="lm-field lm-refresh-headers">
          <button
            type="button"
            className="lm-ghost-btn"
            aria-expanded={showHeaders}
            aria-controls="refresh-url-headers"
            onClick={() => setShowHeaders((current) => !current)}
          >
            <ChevronDown size={13} aria-hidden="true" />
            {t("dialogs.refreshHeaders")}
          </button>
          <div id="refresh-url-headers" hidden={!showHeaders}>
            <p className="lm-refresh-header-hint">{t("dialogs.refreshHeadersHint")}</p>
            <div className="lm-refresh-header-grid">
              {REFRESH_HEADER_NAMES.map((name) => (
                <label key={name} className="lm-field">
                  <span className="lm-field-label">{name}</span>
                  <input
                    className="lm-input"
                    type={name === "Cookie" || name === "Authorization" ? "password" : "text"}
                    autoComplete="off"
                    spellCheck={false}
                    value={headerValues[name] ?? ""}
                    onChange={(e) => {
                      const value = e.currentTarget.value;
                      setHeaderValues((current) => ({ ...current, [name]: value }));
                      setError(undefined);
                    }}
                    disabled={busy}
                  />
                </label>
              ))}
            </div>
          </div>
        </div>

        {error && (
          <div className="lm-error" role="alert">
            <AlertCircle size={13} />
            <span>{error}</span>
          </div>
        )}
      </div>

      <div className="dialog-actions">
        <button type="button" onClick={onClose} disabled={busy}>
          {t("common.cancel")}
        </button>
        <button
          type="button"
          onClick={() => void submit(false)}
          disabled={busy || !newUrl.trim()}
        >
          {t("dialogs.updateOnly") || "仅更新链接"}
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => void submit(true)}
          disabled={busy || !newUrl.trim()}
          style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
        >
          <RefreshCw size={13} className={busy ? "spin" : ""} />
          {busy
            ? t("common.saving")
            : t("dialogs.updateAndResume") || "更新并继续下载"}
        </button>
      </div>
    </Modal>
  );
}
