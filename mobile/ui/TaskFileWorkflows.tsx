import { useState } from "react";
import { Bookmark, Copy } from "lucide-react";
import type { DownloadTask } from "./bridge";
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
    <summary><Bookmark size={15} /> {detailText("file.saveAsTemplate")}</summary>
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

export function TaskIntegrityRow({ task, busy, onVerify, onCopy }: {
  task: DownloadTask;
  busy: boolean;
  onVerify: () => void;
  onCopy: (label: string, text: string) => void;
}) {
  const detailText = useTaskDetailText();
  if (task.task_kind === "bt") return null;
  const digest = task.checksum_sha256;
  const label = digest ? digestLabel(digest, detailText) : detailText("file.integrity");
  const verifying = task.status === "verifying";
  const verifiedOutput = task.status === "completed" || (task.status === "failed" && task.completed_at != null);
  if (!digest && !verifiedOutput && !verifying) return null;
  return <div>
    <dt>{label}</dt>
    <dd className="factAction">
      {digest && <>
        <span className="hash">{digest}</span>
        <button type="button" className="miniBtn" aria-label={detailText("detail.copyNamed", { label })} onClick={() => onCopy(label, digest)}><Copy />{detailText("detail.copy")}</button>
      </>}
      {(verifiedOutput || verifying) && <button type="button" className="miniBtn" disabled={busy || verifying} onClick={onVerify}>
        {verifying ? detailText("file.verifying") : digest ? detailText("file.verifyAgain") : detailText("file.verify")}
      </button>}
    </dd>
  </div>;
}
