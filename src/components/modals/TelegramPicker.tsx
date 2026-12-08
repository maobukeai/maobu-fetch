import { useEffect, useState } from "react";
import { ExternalLink, RotateCw, Check } from "lucide-react";
import { api, type TelegramWebCaptureStatus } from "../../api";
import { formatBytes } from "../../formatters";
import type { TelegramAttachment, TelegramInput } from "../../telegram-downloads";
import type { useTelegramSelection } from "./useTelegramSelection";
import { TelegramMtprotoDesktopPanel } from "./TelegramMtprotoDesktopPanel";
import "./telegram-picker.css";

const kindNames: Record<TelegramAttachment["kind"], string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
  document: "文档",
};

export function TelegramPicker({ input, state, busy, open, authorize, capture, discard, loadMore }: {
  input: TelegramInput;
  state: ReturnType<typeof useTelegramSelection>;
  busy: boolean;
  open: (url: string) => void;
  authorize: (url: string) => void;
  capture?: TelegramWebCaptureStatus;
  discard: () => void;
  loadMore: () => void;
}) {
  const [kindFilter, setKindFilter] = useState<TelegramAttachment["kind"] | "all">("all");
  const [savingContinue, setSavingContinue] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const [saveError, setSaveError] = useState<string>();
  const [lastAuthUrl, setLastAuthUrl] = useState<string>();
  const [autoSave, setAutoSave] = useState(true);

  useEffect(() => {
    setKindFilter("all");
  }, [state.preview]);

  useEffect(() => {
    if (!capture) {
      setSavedCount(0);
      setSaveError(undefined);
    } else if (capture.phase === "saved") {
      setSavedCount(count => count + 1);
    }
  }, [capture?.session_id, capture?.phase, capture?.filename]);

  function openAuthorized(url: string) {
    setLastAuthUrl(url);
    authorize(url);
  }

  async function saveAndContinue() {
    if (!capture || capture.phase !== "ready" || savingContinue) return;
    setSavingContinue(true);
    setSaveError(undefined);
    try {
      await api.telegramWebAccept(capture.session_id);
    } catch (reason) {
      setSaveError(String(reason).replace(/^Error:\s*/, ""));
    } finally {
      setSavingContinue(false);
    }
  }

  if (capture) {
    const retryUrl = lastAuthUrl || (input.kind === "authorized" ? input.url : undefined);
    const statusText = capture.message || (
      capture.phase === "ready"
        ? `已就绪：${capture.filename || "附件"}${capture.size == null ? "" : ` · ${formatBytes(capture.size)}`}，点击下方「保存到猫步」或「保存并继续」。`
        : capture.phase === "downloading"
          ? `正在接收「${capture.filename || "附件"}」${capture.size ? `（已接收 ${formatBytes(capture.size)}）` : ""}…`
          : capture.phase === "saving"
            ? `正在保存「${capture.filename || "附件"}」到下载目录…`
            : capture.phase === "saved"
              ? `已保存「${capture.filename || "附件"}」到下载列表${savedCount > 1 ? `（本次共 ${savedCount} 个）` : ""}，可在窗口右上角「猫步批量 → 扫描本页媒体」自动排队导入。`
              : "请在 Telegram 官方窗口登录进入频道；点右上角「扫描本页媒体」可批量勾选自动排队下载，也可直接点消息下载按钮。"
    );
    return <section className="telegram-picker media-result-card" aria-label="Telegram 授权下载">
      <div className="telegram-capture-status">
        <span role="status">{statusText}</span>
        {saveError && <small className="telegram-inline-error" role="alert">{saveError}</small>}
      </div>
      <div className="telegram-toolbar">
        <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={autoSave}
            disabled={busy}
            onChange={e => {
              const next = e.target.checked;
              setAutoSave(next);
              void api.telegramWebSetAutoSave(capture.session_id, next).catch(() => {});
            }}
          />
          <span>批量自动保存</span>
        </label>
        {capture.phase === "ready" && (
          <button type="button" className="input-button compact" disabled={busy || savingContinue} onClick={() => void saveAndContinue()}>
            <Check size={12} />{savingContinue ? "保存中…" : "保存并继续"}
          </button>
        )}
        {capture.phase === "failed" && retryUrl && (
          <button type="button" className="input-button compact" disabled={busy} onClick={() => openAuthorized(retryUrl)}>
            <RotateCw size={12} />重新打开授权窗口
          </button>
        )}
        <button type="button" className="input-button compact" disabled={busy || savingContinue} onClick={discard}>
          {capture.phase === "ready" ? "放弃这次下载" : capture.phase === "saved" ? "完成并关闭窗口" : "关闭授权下载"}
        </button>
      </div>
    </section>;
  }

  if (input.kind === "invalid") return <div className="media-empty-hint" role="status">{input.message}</div>;
  if (input.kind === "authorized") return <section className="telegram-picker media-result-card" aria-label="Telegram 授权下载">
    <div className="media-empty-hint" role="status">
      这条消息需要 Telegram 访问权限。可点击下方「官方窗口授权」连续保存附件，或展开 MTProto 原生多连接直连。
    </div>
    <TelegramMtprotoDesktopPanel targetUrl={input.url} disabled={busy} />
  </section>;

  const { history, preview, files, selected } = state;
  const unavailable = preview?.posts.filter(post => post.error || !post.attachments.length) || [];
  const kindCounts = files.reduce<Partial<Record<TelegramAttachment["kind"], number>>>((acc, file) => {
    acc[file.kind] = (acc[file.kind] || 0) + 1;
    return acc;
  }, {});
  const presentKinds = Object.keys(kindCounts) as TelegramAttachment["kind"][];
  const visibleFiles = kindFilter === "all" ? files : files.filter(file => file.kind === kindFilter);
  const allVisibleSelected = visibleFiles.length > 0 && visibleFiles.every(file => selected.has(file.key));

  return <section className="telegram-picker media-result-card" aria-label="Telegram 下载选择">
    {input.kind === "history" && <>
      <div className="telegram-date-fields">
        <label>从<input type="date" value={state.dateFrom} disabled={busy}
          onChange={event => state.changeDate(true, event.target.value)} /></label>
        <label>到<input type="date" value={state.dateTo} disabled={busy}
          onChange={event => state.changeDate(false, event.target.value)} /></label>
        <div className="telegram-presets" aria-label="快捷日期">
          <button type="button" className="input-button compact" disabled={busy} onClick={() => state.applyDatePreset(0)}>今天</button>
          <button type="button" className="input-button compact" disabled={busy} onClick={() => state.applyDatePreset(7)}>近 7 天</button>
          <button type="button" className="input-button compact" disabled={busy} onClick={() => state.applyDatePreset(30)}>近 30 天</button>
        </div>
        <button
          type="button"
          className="input-button compact"
          disabled={busy}
          onClick={() => openAuthorized(input.url.replace(/^https:\/\/t\.me\/s\//i, "https://t.me/"))}
        >
          网页授权下载
        </button>
        <button type="button" className="input-button compact" disabled={busy} onClick={() => open(input.url)}>
          <ExternalLink size={12} />打开 Telegram
        </button>
      </div>
      {!history && <small>按本机日期查找群组或频道公开网页中可见的媒体消息。</small>}
      {history && preview && <button type="button" className="input-button compact" disabled={busy}
        onClick={state.clearPreview}>返回消息列表</button>}
      {history && !preview && <>
        {history.posts.length ? <div className="telegram-list" aria-label="Telegram 历史消息">
          {history.posts.map(post => <label className="telegram-row" key={post.url}>
            <input type="checkbox" checked={state.messages.has(post.url)} disabled={busy}
              onChange={event => state.selectMessage(post.url, event.target.checked)} />
            <span className="telegram-name" title={post.title}>{post.title}</span>
            {post.date && <small>{localTimestamp(post.date)}</small>}
          </label>)}
        </div> : <small role="status">本次公开网页中未找到这段日期的消息，可调整日期或加载更早消息。</small>}
        {history.next_before != null && <button type="button" className="input-button compact"
          disabled={busy} onClick={loadMore}>加载更早消息</button>}
        {history.truncated && history.next_before == null && <small>公开网页只提供了部分历史消息。</small>}
      </>}
    </>}
    {preview && <>
      {files.length > 0 && <>
        <div className="telegram-toolbar">
          <span role="status">
            已选 {selected.size} / {files.length} 个附件
            {presentKinds.length > 1 && `（${presentKinds.map(kind => `${kindNames[kind]} ${kindCounts[kind]}`).join(" · ")}）`}
          </span>
          <div className="telegram-presets">
            {presentKinds.length > 1 && (
              <>
                <button type="button" className={`input-button compact${kindFilter === "all" ? " active" : ""}`} disabled={busy}
                  onClick={() => setKindFilter("all")}>全部</button>
                {presentKinds.map(kind => (
                  <button key={kind} type="button" className={`input-button compact${kindFilter === kind ? " active" : ""}`} disabled={busy}
                    onClick={() => setKindFilter(kind)}>{kindNames[kind]}</button>
                ))}
              </>
            )}
            <button type="button" className="input-button compact" disabled={busy}
              onClick={() => {
                const next = new Set(selected);
                for (const file of visibleFiles) {
                  if (allVisibleSelected) next.delete(file.key);
                  else next.add(file.key);
                }
                state.setSelected(next);
              }}>
              {allVisibleSelected ? "取消全选" : "全选当前"}
            </button>
          </div>
        </div>
        <div className="telegram-list" aria-label="Telegram 附件列表">
          {visibleFiles.map(file => <label className="telegram-row" key={file.key}>
            <input type="checkbox" checked={selected.has(file.key)} disabled={busy}
              onChange={event => state.selectFile(file.key, event.target.checked)} />
            <span className="telegram-name" title={file.filename}>{file.filename}</span>
            <small>{kindNames[file.kind]}{file.bytes == null ? "" : ` · ${formatBytes(file.bytes)}`}</small>
          </label>)}
        </div>
      </>}
      {preview.truncated && <small>这次只显示公开页面返回的部分附件，请在 Telegram 中查看其余内容。</small>}
      {unavailable.map(post => <div className="telegram-unavailable" key={post.url}>
        <span>{post.title && `${post.title} · `}{(post.error || "公开页面未提供可下载附件").replace(/^MEDIA_[A-Z_]+:\s*/, "")}</span>
        {post.official_url && <button type="button" className="input-button compact" disabled={busy}
          onClick={() => openAuthorized(post.official_url!)}><ExternalLink size={12} />在 Telegram 授权下载</button>}
      </div>)}
      {!files.length && !unavailable.length && <small role="status">没有可下载的公开附件。</small>}
    </>}
    <TelegramMtprotoDesktopPanel
      targetUrl={input.kind === "messages" ? input.urls[0] : input.url}
      disabled={busy}
    />
  </section>;
}

function localTimestamp(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
}
