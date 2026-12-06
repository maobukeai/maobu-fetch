import { useEffect, useRef, useState } from "react";
import { Check, RefreshCw, SearchCheck, Terminal } from "lucide-react";
import type { BackoffStrategy, RetryPolicy } from "../../src/types";
import { call, copyToClipboard, message, type MobileAppSettings, type PrecheckResult } from "./bridge";
import { CustomSelect } from "./components/CustomSelect";
import { buildMobileSafeCurl } from "./curl-builder";
import { useMobileLocale } from "./locale";
import { bytes, retryPolicyFromSettings } from "./model";
import { useTaskDetailText, type TaskDetailMessage } from "./task-detail-text";
import { loadTaskLinks } from "./task-links";
import "./task-detail.css";

type RetryNumberField = Exclude<keyof RetryPolicy, "backoff">;
type RetryDraft = Record<RetryNumberField, string> & { backoff: BackoffStrategy };

const RETRY_FIELDS = [
  { key: "connection_timeout_secs", label: "network.connectionTimeout", min: 1, max: 600 },
  { key: "task_timeout_secs", label: "network.taskTimeout", min: 1, max: 31_622_400, optional: true },
  { key: "max_retries", label: "network.maxConnectionRetries", min: 0, max: 32 },
  { key: "initial_backoff_ms", label: "network.initialDelay", min: 1, max: 3_600_000 },
  { key: "max_backoff_ms", label: "network.maxDelay", min: 1, max: 3_600_000 },
] as const satisfies ReadonlyArray<{ key: RetryNumberField; label: TaskDetailMessage; min: number; max: number; optional?: true }>;

function retryDraft(policy: RetryPolicy): RetryDraft {
  return {
    connection_timeout_secs: String(policy.connection_timeout_secs),
    task_timeout_secs: policy.task_timeout_secs == null ? "" : String(policy.task_timeout_secs),
    max_retries: String(policy.max_retries),
    initial_backoff_ms: String(policy.initial_backoff_ms),
    max_backoff_ms: String(policy.max_backoff_ms),
    backoff: policy.backoff,
  };
}

export function TaskRetrySection({ policy, busy, onSave }: {
  policy?: RetryPolicy | null;
  busy: boolean;
  onSave: (policy: RetryPolicy | null) => Promise<boolean>;
}) {
  const detailText = useTaskDetailText();
  const [draft, setDraft] = useState<RetryDraft>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function edit() {
    setError("");
    if (policy) { setDraft(retryDraft(policy)); return; }
    setLoading(true);
    try {
      const settings = await call<MobileAppSettings>("settings_get");
      setDraft(retryDraft(retryPolicyFromSettings(settings)));
    } catch (e) { setError(message(e)); }
    finally { setLoading(false); }
  }

  async function save(value: RetryDraft) {
    setError("");
    const policy: RetryPolicy = {
      connection_timeout_secs: Number(value.connection_timeout_secs),
      task_timeout_secs: value.task_timeout_secs === "" ? null : Number(value.task_timeout_secs),
      max_retries: Number(value.max_retries),
      backoff: value.backoff,
      initial_backoff_ms: Number(value.initial_backoff_ms),
      max_backoff_ms: Number(value.max_backoff_ms),
    };
    if (policy.max_backoff_ms < policy.initial_backoff_ms) {
      setError(detailText("network.delayInvalid"));
      return;
    }
    if (await onSave(policy)) setDraft(undefined);
  }

  return <details className="taskNetworkSection">
    <summary><RefreshCw size={15} aria-hidden="true" />{detailText("network.retryTimeout")}</summary>
    <p className="mutedSmall">{policy ? detailText("network.policySummary", { timeout: policy.connection_timeout_secs, retries: policy.max_retries, strategy: detailText(policy.backoff === "fixed" ? "network.fixed" : "network.exponential") }) : detailText("network.followGlobal")}</p>
    {draft ? <form onSubmit={e => { e.preventDefault(); void save(draft); }}>
      <div className="taskNetworkGrid">
        {RETRY_FIELDS.map(field => {
          const optional = "optional" in field && field.optional;
          return <label key={field.key} className="field">{detailText(field.label)}
            <input type="number" inputMode="numeric" min={field.min} max={field.max} step={1} required={!optional}
              placeholder={optional ? detailText("network.unlimited") : undefined} disabled={busy} value={draft[field.key]}
              onChange={e => setDraft({ ...draft, [field.key]: e.currentTarget.value })} />
          </label>;
        })}
        <label className="field">{detailText("network.strategy")}<CustomSelect
          value={draft.backoff}
          disabled={busy}
          onChange={next => setDraft({ ...draft, backoff: next as BackoffStrategy })}
          options={[
            { value: "exponential", label: detailText("network.exponential") },
            { value: "fixed", label: detailText("network.fixed") },
          ]}
        /></label>
      </div>
      <div className="tools">
        <button type="submit" disabled={busy}>{detailText("network.save")}</button>
        <button type="button" disabled={busy} onClick={() => { setDraft(undefined); setError(""); }}>{detailText("network.cancelEdit")}</button>
      </div>
    </form> : <div className="tools">
      <button type="button" disabled={busy || loading} onClick={() => void edit()}>{detailText("network.custom")}</button>
      {policy && <button type="button" disabled={busy} onClick={() => void onSave(null)}>{detailText("network.reset")}</button>}
    </div>}
    {error && <p className="error" role="alert">{error}</p>}
  </details>;
}

type TaskPrecheckResult = Pick<PrecheckResult, "file_size" | "content_type" | "accepts_ranges" | "supports_resume" | "available_disk_bytes" | "disk_state">;
const DISK_STATE = { sufficient: "network.diskSufficient", insufficient: "network.diskInsufficient", unknown: "network.unconfirmed" } as const;

export function TaskPrecheckSection({
  id,
  disabled,
  url,
  headers,
}: {
  id: string;
  disabled: boolean;
  url?: string;
  headers?: Record<string, string> | null;
}) {
  const detailText = useTaskDetailText();
  const isEn = useMobileLocale() === "en";
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<TaskPrecheckResult>();
  const [copyingCurl, setCopyingCurl] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [curlNotice, setCurlNotice] = useState("");
  const [error, setError] = useState("");
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  async function check() {
    setChecking(true); setResult(undefined); setError(""); setCurlNotice("");
    try { setResult(await call<TaskPrecheckResult>("precheck_url", { task_id: id })); }
    catch (e) { setError(message(e)); }
    finally { setChecking(false); }
  }

  async function copySafeCurl() {
    if (copyingCurl) return;
    setCopyingCurl(true);
    setError("");
    setCurlNotice("");
    try {
      let targetUrl = typeof url === "string" ? url.trim() : "";
      if (!targetUrl) {
        const exported = await loadTaskLinks([id]);
        targetUrl = exported.text.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? "";
      }
      const command = buildMobileSafeCurl(targetUrl, headers);
      if (!command) {
        setError(isEn ? "Only HTTP(S) download links can be copied as cURL" : "仅支持为 HTTP(S) 下载链接生成 cURL 命令");
        return;
      }
      await copyToClipboard("cURL", command);
      setCopiedCurl(true);
      setCurlNotice(isEn ? "Copied cURL command (credentials stripped)" : "已复制 cURL 命令（已移除敏感凭据）");
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedCurl(false);
        copyTimerRef.current = null;
      }, 2000);
    } catch (e) {
      setError(message(e));
    } finally {
      setCopyingCurl(false);
    }
  }

  return <details className="taskNetworkSection">
    <summary><SearchCheck size={15} aria-hidden="true" />{detailText("network.precheck")}</summary>
    <div className="tools">
      <button type="button" disabled={disabled || checking} onClick={() => void check()}>
        {checking ? detailText("network.checking") : detailText("network.check")}
      </button>
      <button
        type="button"
        className={copiedCurl ? "isCopied" : undefined}
        disabled={copyingCurl}
        onClick={() => void copySafeCurl()}
      >
        {copiedCurl ? <Check size={14} aria-hidden="true" /> : <Terminal size={14} aria-hidden="true" />}
        {copyingCurl
          ? (isEn ? "Copying cURL…" : "正在生成 cURL…")
          : copiedCurl
            ? (isEn ? "cURL copied" : "已复制 cURL")
            : (isEn ? "Copy as cURL (no credentials)" : "复制为 cURL（不含凭据）")}
      </button>
    </div>
    {curlNotice && <p className="notice" role="status">{curlNotice}</p>}
    {result && <dl className="facts metaFacts" aria-label={detailText("network.results")}>
      <div><dt>{detailText("network.fileSize")}</dt><dd>{result.file_size == null ? detailText("detail.pending") : bytes(result.file_size)}</dd></div>
      {result.content_type && <div><dt>Content-Type</dt><dd>{result.content_type}</dd></div>}
      <div><dt>HTTP Range</dt><dd>{result.accepts_ranges ? detailText("network.supported") : detailText("network.supportUnknown")}</dd></div>
      <div><dt>{detailText("detail.resumeSupport")}</dt><dd>{result.supports_resume ? detailText("network.supported") : detailText("network.supportUnknown")}</dd></div>
      <div><dt>{detailText("network.availableSpace")}</dt><dd>{result.available_disk_bytes == null ? detailText("network.unconfirmed") : bytes(result.available_disk_bytes)}</dd></div>
      <div><dt>{detailText("network.diskSpace")}</dt><dd>{result.disk_state ? detailText(DISK_STATE[result.disk_state]) : detailText("network.unconfirmed")}</dd></div>
    </dl>}
    {error && <p className="error" role="alert">{error}</p>}
  </details>;
}
