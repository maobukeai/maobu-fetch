import { useEffect, useRef, useState } from "react";
import { Bookmark, Check, ClipboardPaste, Copy, SearchCheck, ShieldCheck, X } from "lucide-react";
import { call, type DownloadTask } from "./bridge";
import { compareTaskHash } from "./curl-parser";
import { bytes } from "./model";
import { useTaskDetailText, type TaskDetailText } from "./task-detail-text";
import { ALLOWED_CONNECTIONS } from "./settings-sub/category-templates-model";
import "./task-file-workflows.css";

export function TaskTemplateSection({ host, task, busy, onSave }: {
  host: string;
  task: DownloadTask;
  busy: boolean;
  onSave: (name: string) => Promise<boolean>;
}) {
  const detailText = useTaskDetailText();
  const [name, setName] = useState("");
  const limit = task.per_task_speed_limit;
  const connections = ALLOWED_CONNECTIONS.some(count => count === task.connection_count) ? detailText("detail.connectionCount", { count: task.connection_count }) : detailText("file.useTaskSettings");
  const trimmed = name.trim();
  const valid = trimmed.length > 0 && Array.from(trimmed).length <= 64;
  return <details>
    <summary><Bookmark size={15} aria-hidden="true" />{detailText("file.saveAsTemplate")}</summary>
    <form className="taskTemplateForm" onSubmit={event => {
      event.preventDefault();
      if (valid && !busy) void onSave(trimmed).then(ok => { if (ok) setName(""); });
    }}>
      <dl className="facts">
        <div><dt>{detailText("file.matchedDomain")}</dt><dd className="hash">{host}</dd></div>
        <div><dt>{detailText("detail.connections")}</dt><dd>{connections}</dd></div>
        <div><dt>{detailText("file.taskSpeedLimit")}</dt><dd>{limit > 0 ? `${bytes(limit)}/s` : detailText("file.useTaskSettings")}</dd></div>
      </dl>
      <label className="field">{detailText("file.templateName")}<input aria-label={detailText("file.templateName")} value={name} onChange={event => setName(event.target.value)}
        placeholder={detailText("file.templateHint")} disabled={busy} /></label>
      {trimmed && !valid && <p className="error" role="alert">{detailText("file.templateNameTooLong")}</p>}
      <div className="tools"><button type="submit" disabled={busy || !valid}>{detailText("file.saveTemplate")}</button></div>
    </form>
  </details>;
}

function digestLabel(digest: string, detailText: TaskDetailText): string {
  if (/^[0-9a-f]{32}$/i.test(digest)) return "MD5";
  if (/^[0-9a-f]{40}$/i.test(digest)) return "SHA-1";
  if (/^[0-9a-f]{64}$/i.test(digest)) return "SHA-256";
  return detailText("file.digest");
}

function normalizedDigest(raw?: string | null): string {
  return (raw || "").trim().replace(/^(?:md5|sha-?1|sha-?256):/i, "").toLowerCase();
}

export function TaskIntegrityRow({ task, busy, onVerify, onCopy }: {
  task: DownloadTask;
  busy: boolean;
  onVerify: () => void;
  onCopy: (label: string, text: string) => void;
}) {
  const detailText = useTaskDetailText();
  const [copied, setCopied] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [expectedInput, setExpectedInput] = useState("");
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  useEffect(() => {
    setCompareOpen(false);
    setExpectedInput("");
  }, [task.id]);

  if (task.task_kind === "bt") return null;
  const digest = task.checksum_sha256;
  const label = digest ? digestLabel(digest, detailText) : detailText("file.integrity");
  const verifying = task.status === "verifying";
  const verifiedOutput = task.status === "completed" || (task.status === "failed" && task.completed_at != null);
  if (!digest && !verifiedOutput && !verifying) return null;

  const canCompare = task.status === "completed";
  const expected = normalizedDigest(task.expected_checksum);
  const matched = Boolean(digest && expected && normalizedDigest(digest) === expected);
  const comparison = compareTaskHash(digest, expectedInput);

  function triggerCopy() {
    if (!digest) return;
    onCopy(label, digest);
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1800);
  }

  async function pasteExpectedHash() {
    try {
      const text = await call<string>("clipboard");
      if (text) setExpectedInput(text.trim());
    } catch {
      // Ignore clipboard permission/empty failures; user can still paste directly into input.
    }
  }

  return (
    <div className="checksumFactRow">
      <dt className="checksumFactLabel">
        <span>{label}</span>
        {matched && (
          <span className="checksumMatchBadge">
            <ShieldCheck size={12} aria-hidden="true" />
            {detailText("file.matched")}
          </span>
        )}
      </dt>
      <dd className="factAction checksumFactBody">
        {digest && (
          <button
            type="button"
            className="checksumDigestBox"
            title={detailText("detail.copyNamed", { label })}
            onClick={triggerCopy}
          >
            <span className="hash">{digest}</span>
          </button>
        )}
        <div className="checksumFactActions">
          {digest && (
            <button
              type="button"
              className={"miniBtn" + (copied ? " isCopied" : "")}
              aria-label={detailText("detail.copyNamed", { label })}
              onClick={triggerCopy}
            >
              {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              {copied ? detailText("detail.copied") : detailText("detail.copy")}
            </button>
          )}
          {(verifiedOutput || verifying) && (
            <button type="button" className="miniBtn" disabled={busy || verifying} onClick={onVerify}>
              {verifying ? detailText("file.verifying") : digest ? detailText("file.verifyAgain") : detailText("file.verify")}
            </button>
          )}
          {canCompare && (
            <button
              type="button"
              className={"miniBtn" + (compareOpen ? " isCompareOpen" : "")}
              aria-expanded={compareOpen}
              onClick={() => setCompareOpen(open => !open)}
            >
              <SearchCheck size={13} aria-hidden="true" />
              {detailText("file.compareHash")}
            </button>
          )}
        </div>
        {canCompare && compareOpen && (
          <div className="checksumCompareBox">
            <div className="checksumCompareInputRow">
              <input
                type="text"
                className="checksumCompareInput"
                aria-label={detailText("file.compareHashInput")}
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                value={expectedInput}
                onChange={event => setExpectedInput(event.target.value)}
                placeholder={detailText("file.compareHashHint")}
              />
              {expectedInput ? (
                <button
                  type="button"
                  className="checksumCompareToolBtn"
                  aria-label={detailText("file.clearCompare")}
                  onClick={() => setExpectedInput("")}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  className="checksumCompareToolBtn"
                  aria-label={detailText("refresh.paste")}
                  onClick={() => void pasteExpectedHash()}
                >
                  <ClipboardPaste size={13} aria-hidden="true" />
                </button>
              )}
            </div>
            <div className="checksumCompareStatus" role="status">
              {comparison.state === "matched" && (
                <span className="checksumStatusPill isMatched">{detailText("file.compareMatched")}</span>
              )}
              {comparison.state === "mismatch" && (
                <span className="checksumStatusPill isMismatch">{detailText("file.compareMismatch")}</span>
              )}
              {comparison.state === "algo-mismatch" && (
                <span className="checksumStatusPill isMuted">
                  {detailText("file.compareAlgoMismatch", {
                    expected: comparison.algorithm ?? "",
                    actual: digest ? digestLabel(digest, detailText) : "",
                  })}
                </span>
              )}
              {comparison.state === "invalid" && (
                <span className="checksumStatusPill isMuted">{detailText("file.compareInvalid")}</span>
              )}
              {comparison.state === "idle" && expectedInput.trim() && !digest && (
                <span className="checksumStatusPill isMuted">{detailText("file.compareNeedVerify")}</span>
              )}
              {comparison.state === "idle" && !expectedInput.trim() && (
                <span className="checksumCompareHint">{detailText("file.compareReadyHint")}</span>
              )}
            </div>
          </div>
        )}
      </dd>
    </div>
  );
}
