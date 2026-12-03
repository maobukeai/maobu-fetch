import { useState } from "react";
import { ClipboardPaste, ExternalLink, Link2, Terminal } from "lucide-react";
import { buildRefreshHeaderUpdates, REFRESH_HEADER_NAMES, validRefreshUrl, type RefreshHeaderName } from "../../src/components/modals/light-modals-model";
import { call, message } from "./bridge";
import { parseMobileCurlCommand } from "./curl-parser";
import { useTaskDetailText } from "./task-detail-text";
import "./task-detail.css";
import "./task-file-workflows.css";

type RefreshInput = { url: string; header_updates?: Record<string, string> };

export function TaskRefreshSection({
  taskId, originalUrl, autoOpen, busy, working, url, onUrlChange, onSubmit, onError, onNotice,
}: {
  taskId: string;
  originalUrl: string;
  autoOpen: boolean;
  busy: boolean;
  working: boolean;
  url: string;
  onUrlChange: (url: string) => void;
  onSubmit: (input: RefreshInput, resume: boolean) => Promise<boolean>;
  onError: (error: string) => void;
  onNotice: (notice: string) => void;
}) {
  const detailText = useTaskDetailText();
  const [showHeaders, setShowHeaders] = useState(false);
  const [values, setValues] = useState<Partial<Record<RefreshHeaderName, string>>>({});
  const [openingSource, setOpeningSource] = useState(false);
  const [curlHeaderCount, setCurlHeaderCount] = useState<number | null>(null);

  function applyCurlHeaders(
    base: Partial<Record<RefreshHeaderName, string>>,
    parsed: NonNullable<ReturnType<typeof parseMobileCurlCommand>>,
  ): Partial<Record<RefreshHeaderName, string>> {
    const next: Partial<Record<RefreshHeaderName, string>> = { ...base };
    if (parsed.referer) next.Referer = parsed.referer;
    if (parsed.userAgent) next["User-Agent"] = parsed.userAgent;
    if (parsed.cookie) next.Cookie = parsed.cookie;
    if (parsed.authorization) next.Authorization = parsed.authorization;
    return next;
  }

  function handleUrlInput(raw: string) {
    const parsed = parseMobileCurlCommand(raw);
    if (parsed) {
      onUrlChange(parsed.url);
      setValues(current => applyCurlHeaders(current, parsed));
      if (parsed.headerCount > 0) setShowHeaders(true);
      setCurlHeaderCount(parsed.headerCount);
      onError("");
      onNotice(
        parsed.headerCount > 0
          ? detailText("refresh.curlParsedHeaders", { count: parsed.headerCount })
          : detailText("refresh.curlParsedUrl"),
      );
      return;
    }
    setCurlHeaderCount(null);
    onUrlChange(raw);
  }

  async function openSource() {
    setOpeningSource(true);
    onError("");
    try {
      await call("task_open_source", { id: taskId });
    } catch (error) {
      onError(message(error));
    } finally {
      setOpeningSource(false);
    }
  }

  async function paste() {
    try {
      const text = await call<string>("clipboard");
      if (text) handleUrlInput(text.trim());
      else onNotice(detailText("refresh.clipboardEmpty"));
    } catch (error) {
      onError(message(error));
    }
  }

  async function submit(resume: boolean) {
    const trimmed = url.trim();
    const parsedOnSubmit = parseMobileCurlCommand(trimmed);
    const effectiveUrl = parsedOnSubmit ? parsedOnSubmit.url : trimmed;
    const effectiveValues = parsedOnSubmit ? applyCurlHeaders(values, parsedOnSubmit) : values;
    if (!validRefreshUrl(effectiveUrl)) {
      onError(detailText("refresh.urlInvalid"));
      return;
    }
    const { updates, invalidHeader } = buildRefreshHeaderUpdates(effectiveValues);
    if (invalidHeader) {
      setShowHeaders(true);
      onError(detailText("refresh.headerInvalid", { header: invalidHeader }));
      return;
    }
    if (updates && (updates.Cookie || updates.Authorization) && new URL(effectiveUrl).protocol !== "https:") {
      onError(detailText("refresh.httpsRequired"));
      return;
    }
    if (await onSubmit({ url: effectiveUrl, header_updates: updates }, resume)) {
      onUrlChange("");
      setValues({});
      setShowHeaders(false);
      setCurlHeaderCount(null);
    }
  }

  return <details className="taskRefresh" open={autoOpen}>
    <summary><Link2 size={15} aria-hidden="true" />{detailText("refresh.title")}</summary>
    <p className="muted">{working ? detailText("refresh.pauseHint") : detailText("refresh.resumeHint")}</p>
    {validRefreshUrl(originalUrl) && <div className="tools">
      <button type="button" disabled={busy || openingSource} onClick={() => void openSource()}><ExternalLink />{detailText("refresh.openOriginal")}</button>
    </div>}
    <label className="field">{detailText("refresh.newUrl")}<input inputMode="url" autoCapitalize="none" autoComplete="off" spellCheck={false}
      value={url}
      onPaste={e => {
        const pasted = e.clipboardData?.getData("text");
        if (pasted && parseMobileCurlCommand(pasted)) {
          e.preventDefault();
          handleUrlInput(pasted);
        }
      }}
      onChange={e => handleUrlInput(e.target.value)} disabled={busy} placeholder={detailText("refresh.newUrlHint")} /></label>
    {curlHeaderCount !== null && (
      <div className="taskRefreshCurlBadge" role="status">
        <Terminal size={13} aria-hidden="true" />
        <span>
          {curlHeaderCount > 0
            ? detailText("refresh.curlParsedHeaders", { count: curlHeaderCount })
            : detailText("refresh.curlParsedUrl")}
        </span>
      </div>
    )}
    <details className="taskRefreshFields" open={showHeaders} onToggle={e => setShowHeaders(e.currentTarget.open)}>
      <summary>{detailText("refresh.headers")}</summary>
      <p className="mutedSmall">{detailText("refresh.headersHint")}</p>
      <div className="taskRefreshHeaderGrid">
        {REFRESH_HEADER_NAMES.map(name => <label key={name} className="field">{name}
          <input type={name === "Cookie" || name === "Authorization" ? "password" : "text"} autoCapitalize="none"
            autoComplete="off" spellCheck={false} disabled={busy} value={values[name] ?? ""}
            onChange={e => setValues({ ...values, [name]: e.currentTarget.value })} />
        </label>)}
      </div>
    </details>
    <div className="tools">
      <button type="button" disabled={busy} onClick={() => void paste()}><ClipboardPaste />{detailText("refresh.paste")}</button>
      <button type="button" disabled={busy || working || !url.trim()} onClick={() => void submit(false)}>{detailText("refresh.update")}</button>
      <button type="button" className="primary" disabled={busy || working || !url.trim()} onClick={() => void submit(true)}>{detailText("refresh.updateAndResume")}</button>
    </div>
  </details>;
}
