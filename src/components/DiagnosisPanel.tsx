import { useEffect, useId, useRef, useState } from "react";
import {
  AlertCircle, Check, ChevronDown, ChevronRight, ClipboardCopy, Copy, FolderOpen,
  Info, LoaderCircle, RefreshCw, RotateCcw, Settings, ShieldCheck, Stethoscope,
} from "lucide-react";
import { open as pickPath } from "@tauri-apps/plugin-dialog";
import type { ErrorDiagnosis, SuggestedAction, TaskStatus } from "../types";
import { api } from "../api";
import { formatRedactedDiagnosisReport, redactDiagnosisText } from "./diagnosis-report";

/** 触发诊断面板自动加载的状态集合。 */
const TRIGGERING_STATUSES: TaskStatus[] = ["failed", "interrupted", "remote-changed", "paused-by-low-disk"];

const actionIcon: Record<SuggestedAction["action_id"], typeof RefreshCw> = {
  refetch_url: ClipboardCopy,
  clear_shards: RotateCcw,
  change_dir: FolderOpen,
  disable_proxy: Settings,
  reverify: ShieldCheck,
  retry: RefreshCw,
  redownload: RotateCcw,
};

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(textarea);
  if (!ok) {
    throw new Error("剪贴板写入失败");
  }
}

export interface DiagnosisPanelProps {
  taskId: string;
  status: TaskStatus;
  notify: (text: string, kind?: "ok" | "error") => void;
  /** 跳转到设置页的代理部分（disable_proxy 动作）。 */
  onOpenProxySettings?: () => void;
  onOpenYouTubeModal?: () => void;
  onOpenRefreshUrl?: () => void;
  /** 完成诊断后建议刷新任务列表，调用方传入。 */
  onTaskChanged?: () => void;
}

/**
 * 错误诊断面板：在任务详情中显示错误类别、中文说明、建议操作按钮和脱敏原始错误。
 *
 * 当任务进入 Failed / Interrupted / RemoteChanged / PausedByLowDisk 时自动调用
 * `api.diagnose(id)` 获取诊断结果。
 */
export function DiagnosisPanel({ taskId, status, notify, onOpenProxySettings, onOpenYouTubeModal, onOpenRefreshUrl, onTaskChanged }: DiagnosisPanelProps) {
  const [diagnosis, setDiagnosis] = useState<ErrorDiagnosis | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [rawOpen, setRawOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string>();
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const diagnoseSeqRef = useRef(0);
  const rawContentId = useId();

  const shouldDiagnose = TRIGGERING_STATUSES.includes(status);

  useEffect(() => {
    const seq = ++diagnoseSeqRef.current;
    setDiagnosis(undefined);
    setError(undefined);
    setRawOpen(false);
    setCopied(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    if (!shouldDiagnose) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void api.diagnose(taskId)
      .then((result) => { if (!cancelled && diagnoseSeqRef.current === seq) setDiagnosis(result); })
      .catch((err) => { if (!cancelled && diagnoseSeqRef.current === seq) setError(String(err)); })
      .finally(() => { if (!cancelled && diagnoseSeqRef.current === seq) setLoading(false); });
    return () => { cancelled = true; };
  }, [taskId, status, shouldDiagnose]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  if (!shouldDiagnose) {
    return (
      <div className="diagnosis-panel diagnosis-empty" role="status">
        <Stethoscope size={16} aria-hidden="true" />
        <p>任务未进入错误状态，无需诊断。</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="diagnosis-panel diagnosis-loading" role="status" aria-live="polite">
        <LoaderCircle className="spin" size={14} aria-hidden="true" />
        <span>正在诊断错误...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="diagnosis-panel diagnosis-error" role="alert">
        <AlertCircle size={14} aria-hidden="true" />
        <span>诊断请求失败：{error}</span>
        <button type="button" className="diagnosis-retry" onClick={() => {
          const seq = ++diagnoseSeqRef.current;
          setError(undefined);
          setLoading(true);
          void api.diagnose(taskId)
            .then((result) => { if (diagnoseSeqRef.current === seq) setDiagnosis(result); })
            .catch((err) => { if (diagnoseSeqRef.current === seq) setError(String(err)); })
            .finally(() => { if (diagnoseSeqRef.current === seq) setLoading(false); });
        }}>重试</button>
      </div>
    );
  }

  if (!diagnosis) {
    return (
      <div className="diagnosis-panel diagnosis-empty" role="status">
        <Info size={14} aria-hidden="true" />
        <span>未记录错误信息。可尝试重试或检查链接、登录态、网络。</span>
      </div>
    );
  }

  const handleCopyReport = async () => {
    try {
      const report = formatRedactedDiagnosisReport({ taskId, status, diagnosis });
      await copyTextToClipboard(report);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
      notify("已复制脱敏诊断报告");
    } catch (err) {
      notify(`复制诊断报告失败：${String(err)}`, "error");
    }
  };

  const runAction = async (action: SuggestedAction) => {
    if (busyAction) return;
    setBusyAction(action.action_id);
    try {
      switch (action.action_id) {
        case "refetch_url":
          if (onOpenRefreshUrl) {
            onOpenRefreshUrl();
          } else {
            notify("请从浏览器重新获取链接，粘贴后再次创建任务。");
          }
          break;
        case "clear_shards":
          // 后端未提供独立 "clear-shards" 动作时回退到 redownload。
          try {
            await api.action(taskId, "clear-shards");
          } catch (e) {
            if (String(e).includes("Unknown action") || String(e).includes("未知动作")) {
              await api.action(taskId, "redownload");
            } else {
              throw e;
            }
          }
          notify("已清除旧分片，将重新下载。");
          onTaskChanged?.();
          break;
        case "change_dir": {
          const picked = await pickPath({ directory: true, multiple: false, title: "选择新的保存目录" });
          if (typeof picked !== "string") break;
          notify(`已选择目录：${picked}。请使用新目录重新创建任务，或暂停后修改保存位置。`);
          break;
        }
        case "disable_proxy":
          onOpenProxySettings?.();
          notify("已跳转到代理设置。");
          break;
        case "reverify": {
          const hash = await api.verify(taskId);
          notify(`校验完成：${hash.slice(0, 12)}…`);
          onTaskChanged?.();
          break;
        }
        case "retry":
          await api.action(taskId, "retry");
          notify("已重试任务。");
          onTaskChanged?.();
          break;
        case "redownload":
          await api.action(taskId, "redownload");
          notify("已保留旧文件并重新开始下载。");
          onTaskChanged?.();
          break;
      }
    } catch (err) {
      notify(String(err), "error");
    } finally {
      setBusyAction(undefined);
    }
  };

  const safeRawText = redactDiagnosisText(diagnosis.raw_error_redacted || "");

  return (
    <div className="diagnosis-panel">
      <div
        className="diagnosis-header"
        style={{ display: "flex", width: "100%", justifyContent: "space-between", gap: "8px" }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
          <AlertCircle size={14} aria-hidden="true" style={{ flexShrink: 0 }} />
          <strong>{diagnosis.title}</strong>
        </span>
        <button
          type="button"
          className="lm-ghost-btn"
          style={{
            height: "22px",
            padding: "0 7px",
            fontSize: "10.5px",
            flexShrink: 0,
            color: copied ? "var(--success)" : undefined,
            borderColor: copied ? "var(--success)" : undefined,
          }}
          onClick={() => void handleCopyReport()}
          title="复制已脱敏的诊断报告（不含 Cookie、Authorization 与代理密码）"
          aria-label="复制诊断报告"
        >
          {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
          <span>{copied ? "已复制" : "复制诊断报告"}</span>
        </button>
      </div>
      <p className="diagnosis-description">{diagnosis.description}</p>

      <div className="diagnosis-actions">
        {diagnosis.suggested_actions.map((action, idx) => {
          const Icon = actionIcon[action.action_id] ?? RefreshCw;
          const isBusy = busyAction === action.action_id;
          return (
            <button
              key={`${action.action_id}-${idx}`}
              type="button"
              className="diagnosis-action-btn"
              disabled={Boolean(busyAction)}
              onClick={() => void runAction(action)}
            >
              {isBusy ? (
                <LoaderCircle className="spin" size={12} aria-hidden="true" />
              ) : (
                <Icon size={12} aria-hidden="true" />
              )}
              <span>{action.label}</span>
            </button>
          );
        })}
        {diagnosis.description.includes("YouTube") && (
          <button
            type="button"
            className="diagnosis-action-btn"
            onClick={() => {
              if (onOpenYouTubeModal) {
                onOpenYouTubeModal();
              } else {
                void api.openExternalUrl("https://www.youtube.com");
              }
            }}
          >
            <ShieldCheck size={12} aria-hidden="true" />
            <span>解决 YouTube 凭证与验证</span>
          </button>
        )}
      </div>

      <button
        type="button"
        className={`diagnosis-raw-toggle ${rawOpen ? "open" : ""}`}
        onClick={() => setRawOpen((v) => !v)}
        aria-expanded={rawOpen}
        aria-controls={rawContentId}
      >
        {rawOpen ? <ChevronDown size={11} aria-hidden="true" /> : <ChevronRight size={11} aria-hidden="true" />}
        <span>原始错误（已脱敏）</span>
      </button>
      {rawOpen && (
        <pre id={rawContentId} className="diagnosis-raw-text">
          {safeRawText || "（无原始错误文本）"}
        </pre>
      )}
    </div>
  );
}
