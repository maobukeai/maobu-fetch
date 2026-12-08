import { useEffect, useState } from "react";
import { ArrowDownToLine, LogOut, Search, Users, Zap } from "lucide-react";
import { call } from "./bridge";
import { bytes } from "./model";

interface MtprotoAttachment {
  id: number;
  message_id: number;
  kind: "video" | "image" | "audio" | "document";
  filename: string;
  mime: string;
  bytes: number;
  date?: string;
}

interface MtprotoInspect {
  key: string;
  url: string;
  title: string;
  attachments: MtprotoAttachment[];
}

interface MtprotoDialog {
  peer_id: number;
  peer_kind: string;
  title: string;
  username?: string;
  target: string;
  protected: boolean;
}

interface MtprotoChatScan {
  key: string;
  target: string;
  title: string;
  attachments: MtprotoAttachment[];
  next_before_id?: number;
  scanned_messages: number;
  skipped_protected: number;
  has_more: boolean;
}

const KIND_LABELS: Record<string, string> = {
  all: "全部",
  video: "视频",
  image: "图片",
  audio: "音频",
  document: "文档",
};

function localDaysAgo(days: number): string {
  const now = new Date();
  return new Date(now.valueOf() - days * 86_400_000 - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10);
}

function formatShortDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.valueOf()) ? "" : d.toLocaleDateString();
}

export function TelegramMtprotoBatchSection({
  targetUrl,
  busy,
  work,
  added,
  downloadOptions,
  onLogout,
  onInfo,
}: {
  targetUrl: string;
  busy: boolean;
  work: (op: () => Promise<void>) => Promise<void>;
  added: (count: number) => void;
  downloadOptions?: () => Record<string, unknown>;
  onLogout: () => Promise<void>;
  onInfo: (msg: string) => void;
}) {
  const [mode, setMode] = useState<"message" | "chat">(() =>
    /\/c\/\d+\/?$|^https:\/\/t\.me\/(?:s\/)?[A-Za-z][A-Za-z0-9_]{0,31}\/?$/i.test(targetUrl)
      ? "chat"
      : "message"
  );
  const [chatTarget, setChatTarget] = useState((targetUrl || "").replace(/^https:\/\/t\.me\/s\//i, "https://t.me/"));
  const [dialogs, setDialogs] = useState<MtprotoDialog[]>([]);
  const [mediaFilter, setMediaFilter] = useState<"all" | "video" | "image" | "audio" | "document">("all");
  const [pageLimit, setPageLimit] = useState(40);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [reviewKey, setReviewKey] = useState("");
  const [title, setTitle] = useState("");
  const [attachments, setAttachments] = useState<MtprotoAttachment[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [nextBeforeId, setNextBeforeId] = useState<number | undefined>();
  const [hasMore, setHasMore] = useState(false);
  const [skippedProtected, setSkippedProtected] = useState(0);
  const [connections, setConnections] = useState(4);

  useEffect(() => {
    if (targetUrl) {
      const clean = targetUrl.replace(/^https:\/\/t\.me\/s\//i, "https://t.me/");
      setChatTarget(prev => prev || clean);
    }
  }, [targetUrl]);

  async function inspectSingle() {
    const res = await call<MtprotoInspect>("tg_mtproto_inspect", { url: targetUrl });
    setReviewKey(res.key);
    setTitle(res.title);
    setAttachments(res.attachments);
    setSelected(res.attachments.map(a => a.id));
    setNextBeforeId(undefined);
    setHasMore(false);
    setSkippedProtected(0);
    onInfo("");
  }

  async function loadDialogs() {
    const list = await call<MtprotoDialog[]>("tg_mtproto_dialogs");
    setDialogs(Array.isArray(list) ? list : []);
    onInfo(list?.length ? `已读取 ${list.length} 个已加入的群组/频道` : "未读取到已加入的群组或频道");
  }

  async function scanChat(append: boolean) {
    const target = (chatTarget || targetUrl).trim();
    if (!target) return;
    const res = await call<MtprotoChatScan>("tg_mtproto_scan_chat", {
      target,
      limit: pageLimit,
      before_id: append ? nextBeforeId : undefined,
      date_from: dateFrom || undefined,
      date_to: dateTo || undefined,
      utc_offset_minutes: -new Date().getTimezoneOffset(),
      media_filter: mediaFilter,
      append_key: append && reviewKey ? reviewKey : undefined,
    });
    setReviewKey(res.key);
    setTitle(res.title);
    if (append) {
      setAttachments(prev => [...prev, ...res.attachments]);
      setSelected(prev => [...prev, ...res.attachments.map(a => a.id)]);
      setSkippedProtected(prev => prev + res.skipped_protected);
    } else {
      setAttachments(res.attachments);
      setSelected(res.attachments.map(a => a.id));
      setSkippedProtected(res.skipped_protected);
    }
    setNextBeforeId(res.next_before_id);
    setHasMore(res.has_more);
    onInfo(
      res.attachments.length
        ? `已扫描 ${res.scanned_messages} 条消息，新增 ${res.attachments.length} 个附件`
        : `已扫描 ${res.scanned_messages} 条消息，未找到符合条件的附件`
    );
  }

  async function startDownload() {
    if (!reviewKey || !selected.length) return;
    const extra = downloadOptions ? downloadOptions() : {};
    const payload: Record<string, unknown> = {
      key: reviewKey,
      ids: selected,
      connections,
    };
    if (selected.length === 1 && typeof extra.filename === "string" && extra.filename.trim()) {
      payload.filename = extra.filename.trim();
    }
    if (typeof extra.per_task_speed_limit === "number" && extra.per_task_speed_limit > 0) {
      payload.per_task_speed_limit = extra.per_task_speed_limit;
    }
    const tasks = await call<unknown[]>("tg_mtproto_download", payload);
    added(Array.isArray(tasks) ? tasks.length : selected.length);
  }

  const allSelected = attachments.length > 0 && selected.length === attachments.length;
  const selectedBytes = attachments
    .filter(a => selected.includes(a.id))
    .reduce((sum, a) => sum + Math.max(0, a.bytes || 0), 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <button
          type="button"
          className={"miniBtn" + (mode === "message" ? " primary" : "")}
          disabled={busy}
          onClick={() => setMode("message")}
        >
          单条直连
        </button>
        <button
          type="button"
          className={"miniBtn" + (mode === "chat" ? " primary" : "")}
          disabled={busy}
          onClick={() => setMode("chat")}
        >
          群/频道批量
        </button>
        <button
          type="button"
          className="miniBtn"
          style={{ marginLeft: "auto" }}
          disabled={busy}
          onClick={() =>
            void work(async () => {
              await onLogout();
              setAttachments([]);
              setSelected([]);
              setReviewKey("");
              setDialogs([]);
            })
          }
        >
          <LogOut size={12} aria-hidden="true" />
          注销
        </button>
      </div>

      {mode === "message" ? (
        <button
          type="button"
          className="primary full"
          disabled={busy || !targetUrl}
          onClick={() => void work(inspectSingle)}
        >
          <Zap size={14} aria-hidden="true" />
          MTProto 极速解析消息
        </button>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <input
            type="text"
            placeholder="群/频道链接或 @用户名（支持私有群 t.me/c/...）"
            disabled={busy}
            value={chatTarget}
            onChange={e => setChatTarget(e.target.value)}
          />
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" className="miniBtn" disabled={busy} onClick={() => void work(loadDialogs)}>
              <Users size={12} aria-hidden="true" />
              读取我的群组
            </button>
            <button type="button" className="miniBtn" disabled={busy} onClick={() => { setDateFrom(localDaysAgo(7)); setDateTo(localDaysAgo(0)); }}>
              近7天
            </button>
            <button type="button" className="miniBtn" disabled={busy} onClick={() => { setDateFrom(localDaysAgo(30)); setDateTo(localDaysAgo(0)); }}>
              近30天
            </button>
            {(dateFrom || dateTo) && (
              <button type="button" className="miniBtn" disabled={busy} onClick={() => { setDateFrom(""); setDateTo(""); }}>
                全部时间
              </button>
            )}
          </div>

          {dialogs.length > 0 && (
            <select
              value={dialogs.some(d => d.target === chatTarget) ? chatTarget : ""}
              disabled={busy}
              onChange={e => { if (e.target.value) setChatTarget(e.target.value); }}
            >
              <option value="">从已加入群组/频道选择（{dialogs.length}）</option>
              {dialogs.map(d => (
                <option key={`${d.peer_kind}-${d.peer_id}`} value={d.target} disabled={d.protected}>
                  {d.peer_kind === "channel" ? "[频道]" : "[群组]"} {d.title}
                  {d.username ? ` (@${d.username})` : ""}
                  {d.protected ? " [防转发保护]" : ""}
                </option>
              ))}
            </select>
          )}

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {(["all", "video", "image", "audio", "document"] as const).map(k => (
              <button
                key={k}
                type="button"
                className={"miniBtn" + (mediaFilter === k ? " primary" : "")}
                disabled={busy}
                onClick={() => setMediaFilter(k)}
              >
                {KIND_LABELS[k]}
              </button>
            ))}
          </div>

          <div className="pair">
            <label className="field">
              起始日期
              <input type="date" disabled={busy} value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
            </label>
            <label className="field">
              结束日期
              <input type="date" disabled={busy} value={dateTo} min={dateFrom || undefined} onChange={e => setDateTo(e.target.value)} />
            </label>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
            <span>每页数量：</span>
            {[20, 40, 80].map(n => (
              <button
                key={n}
                type="button"
                className={"miniBtn" + (pageLimit === n ? " primary" : "")}
                disabled={busy}
                onClick={() => setPageLimit(n)}
              >
                {n}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="primary full"
            disabled={busy || !(chatTarget || targetUrl).trim()}
            onClick={() => void work(() => scanChat(false))}
          >
            <Search size={14} aria-hidden="true" />
            MTProto 批量扫描群媒体
          </button>
        </div>
      )}

      {attachments.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
            <strong style={{ fontSize: 12 }}>
              {title} · 已选 {selected.length}/{attachments.length}
              {selectedBytes > 0 ? ` (${bytes(selectedBytes)})` : ""}
            </strong>
            <button
              type="button"
              className="miniBtn"
              disabled={busy}
              onClick={() => setSelected(allSelected ? [] : attachments.map(a => a.id))}
            >
              {allSelected ? "取消全选" : "全选"}
            </button>
          </div>
          {skippedProtected > 0 && (
            <small style={{ opacity: 0.78 }}>已跳过 {skippedProtected} 条开启防转发保护的消息</small>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
            <span>并发连接数：</span>
            {[1, 2, 4, 8].map(n => (
              <button
                key={n}
                type="button"
                className={"miniBtn" + (connections === n ? " primary" : "")}
                disabled={busy}
                onClick={() => setConnections(n)}
              >
                {n}
              </button>
            ))}
          </div>
          <div style={{ maxHeight: 280, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
            {attachments.map(att => {
              const checked = selected.includes(att.id);
              return (
                <label key={att.id} className={"tgAttachmentRow" + (checked ? " isSelected" : "")}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy}
                    onChange={e => setSelected(e.target.checked ? [...selected, att.id] : selected.filter(x => x !== att.id))}
                  />
                  <span className="tgAttachmentMeta">
                    <span className="tgAttachmentName">{att.filename}</span>
                    <small className="tgAttachmentSub">
                      <span className={`fileKindBadge kind-${att.kind}`}>{KIND_LABELS[att.kind] || att.kind}</span>
                      {att.bytes > 0 ? <span className="num">{bytes(att.bytes)}</span> : null}
                      {att.date ? <span className="num">{formatShortDate(att.date)}</span> : null}
                    </small>
                  </span>
                </label>
              );
            })}
          </div>
          {mode === "chat" && hasMore && nextBeforeId && (
            <button type="button" className="miniBtn" disabled={busy} onClick={() => void work(() => scanChat(true))}>
              加载更早媒体
            </button>
          )}
          <button
            type="button"
            className="primary full"
            disabled={busy || !selected.length}
            onClick={() => void work(startDownload)}
          >
            <ArrowDownToLine size={14} aria-hidden="true" />
            MTProto 多连接批量下载（{selected.length}）
          </button>
        </div>
      )}
    </div>
  );
}
