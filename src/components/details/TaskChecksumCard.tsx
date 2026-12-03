import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Loader2, ShieldCheck, X } from "lucide-react";
import { api } from "../../api";
import { t, useLocale } from "../../i18n";
import type { DownloadTask } from "../../types";
import { compareChecksums } from "./task-checksum-model";

export function TaskChecksumCard({
  task,
  notify,
}: {
  task: DownloadTask;
  notify: (text: string, kind?: "ok" | "error") => void;
}) {
  useLocale();
  const [cachedSha256, setCachedSha256] = useState<string | null>(
    task.checksum_sha256 ?? null
  );
  const [verifying, setVerifying] = useState(false);
  const [expectedInput, setExpectedInput] = useState(
    task.expected_checksum ?? ""
  );
  const [copied, setCopied] = useState(false);

  const activeTaskIdRef = useRef(task.id);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    activeTaskIdRef.current = task.id;
    setCachedSha256(task.checksum_sha256 ?? null);
    setExpectedInput(task.expected_checksum ?? "");
    setVerifying(false);
    setCopied(false);
  }, [task.id]);

  useEffect(() => {
    if (task.checksum_sha256) {
      setCachedSha256(task.checksum_sha256);
    }
  }, [task.checksum_sha256]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const actualSha256 = task.checksum_sha256 || cachedSha256;
  const canVerify = task.status === "completed" && task.task_kind !== "bt";

  const comparison = useMemo(
    () => compareChecksums(actualSha256, expectedInput),
    [actualSha256, expectedInput]
  );

  const handleVerify = async () => {
    if (verifying || !canVerify) return;
    const reqTaskId = task.id;
    setVerifying(true);
    try {
      const hash = await api.verify(reqTaskId);
      if (activeTaskIdRef.current !== reqTaskId) return;
      setCachedSha256(hash);
      notify(t("toasts.verifyComplete", { hash: hash.slice(0, 12) }));
    } catch (error) {
      if (activeTaskIdRef.current !== reqTaskId) return;
      notify(String(error), "error");
    } finally {
      if (activeTaskIdRef.current === reqTaskId) {
        setVerifying(false);
      }
    }
  };

  const handleCopyHash = () => {
    if (!actualSha256) return;
    void navigator.clipboard
      .writeText(actualSha256)
      .then(() => {
        notify(t("details.copied", { label: "SHA-256" }));
        setCopied(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopied(false);
          copyTimerRef.current = null;
        }, 950);
      })
      .catch((error) => notify(String(error), "error"));
  };

  const hasExpectedText = expectedInput.trim().length > 0;

  return (
    <div className="checksum-card">
      <div className="checksum-card-header">
        <span className="checksum-card-title">
          <ShieldCheck size={12} />
          {t("details.sha256")}
        </span>
        {canVerify && (
          <button
            type="button"
            className="checksum-verify-btn"
            disabled={verifying}
            onClick={() => void handleVerify()}
          >
            {verifying ? (
              <Loader2 size={11} className="checksum-spin" />
            ) : (
              <ShieldCheck size={11} />
            )}
            <span>
              {verifying
                ? "计算中…"
                : actualSha256
                  ? "重新校验"
                  : "计算 SHA-256"}
            </span>
          </button>
        )}
      </div>

      {actualSha256 ? (
        <div className="checksum-hash-pill" title={actualSha256}>
          <code>{actualSha256}</code>
          <button
            type="button"
            className={`checksum-copy-btn ${copied ? "is-copied" : ""}`}
            onClick={handleCopyHash}
            title="复制完整 SHA-256"
            aria-label="复制完整 SHA-256"
          >
            {copied ? <Check size={11} /> : <Copy size={11} />}
          </button>
        </div>
      ) : (
        <div className="checksum-empty-hint">
          尚未计算本地文件 SHA-256，点击上方按钮即可校验。
        </div>
      )}

      <div className="checksum-compare-wrap">
        <input
          type="text"
          className="checksum-compare-input"
          value={expectedInput}
          onChange={(e) => setExpectedInput(e.target.value)}
          placeholder="粘贴预期 SHA-256 或 sha256sum 行进行比对…"
          aria-label="粘贴预期 SHA-256 或 sha256sum 行进行比对"
          spellCheck={false}
          autoComplete="off"
        />
        {expectedInput.length > 0 && (
          <button
            type="button"
            className="checksum-clear-btn"
            onClick={() => setExpectedInput("")}
            title="清空比对输入"
            aria-label="清空比对输入"
          >
            <X size={11} />
          </button>
        )}
      </div>

      {hasExpectedText && (
        <div className="checksum-status-row" role="status" aria-live="polite">
          {comparison.state === "matched" && (
            <span className="checksum-status-badge tone-success">
              ✓ 校验一致
            </span>
          )}
          {comparison.state === "mismatch" && (
            <span className="checksum-status-badge tone-danger">
              ✗ 哈希不匹配
            </span>
          )}
          {comparison.state === "algo-mismatch" && (
            <span className="checksum-status-badge tone-warning">
              仅支持比对 SHA-256
              {comparison.algorithm ? `（当前为 ${comparison.algorithm}）` : ""}
            </span>
          )}
          {comparison.state === "invalid" && (
            <span className="checksum-status-badge tone-muted">
              未识别有效哈希格式
            </span>
          )}
          {comparison.state === "idle" && comparison.expectedDigest && (
            <span className="checksum-status-badge tone-muted">
              已识别 SHA-256，计算后自动比对
            </span>
          )}
        </div>
      )}
    </div>
  );
}
