import { useEffect, useState } from "react";
import { api } from "../../api";
import { formatBytes } from "../../formatters";

export interface MtprotoItem {
  id: number;
  message_id: number;
  kind: string;
  filename: string;
  mime: string;
  bytes: number;
  date?: string;
}

interface MtprotoDialog {
  peer_id: number;
  peer_kind: string;
  title: string;
  username?: string;
  target: string;
  protected: boolean;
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
  run,
  onLogout,
  onNotice,
  onDownloaded,
}: {
  targetUrl?: string;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
  onLogout: () => Promise<void>;
  onNotice: (text: string) => void;
  onDownloaded?: (count: number) => void;
}) {
  const [mode, setMode] = useState<"message" | "chat">(() =>
    targetUrl && /\/c\/\d+\/?$|^https:\/\/t\.me\/(?:s\/)?[A-Za-z][A-Za-z0-9_]{0,31}\/?$/i.test(targetUrl)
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
  const [resultTitle, setResultTitle] = useState("");
  const [items, setItems] = useState<MtprotoItem[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [nextBeforeId, setNextBeforeId] = useState<number | undefined>();
  const [hasMore, setHasMore] = useState(false);
  const [skippedProtected, setSkippedProtected] = useState(0);
  const [workers, setWorkers] = useState(4);

  useEffect(() => {
    if (targetUrl) {
      const clean = targetUrl.replace(/^https:\/\/t\.me\/s\//i, "https://t.me/");
      setChatTarget((prev) => prev || clean);
    }
  }, [targetUrl]);

  async function inspectSingle() {
    if (!targetUrl) return;
    const res = await api.tgMtprotoInspect(targetUrl);
    setReviewKey(res.key);
    setResultTitle(res.title);
    setItems(res.attachments);
    setSelected(res.attachments.map((a) => a.id));
    setNextBeforeId(undefined);
    setHasMore(false);
    setSkippedProtected(0);
    if (!res.attachments.length) {
      onNotice("该消息未包含可下载的媒体或文档附件。");
    }
  }

  async function loadDialogs() {
    const list = await api.tgMtprotoDialogs();
    setDialogs(list);
    if (!list.length) {
      onNotice("当前账号未读取到已加入的群组或频道。");
    } else {
      onNotice(`已加载 ${list.length} 个群组/频道，可直接从下拉列表选择。`);
    }
  }

  async function scanChat(append: boolean) {
    const target = (chatTarget || targetUrl || "").trim();
    if (!target) return;
    const utcOffset = -new Date().getTimezoneOffset();
    const res = await api.tgMtprotoScanChat({
      target,
      limit: pageLimit,
      before_id: append ? nextBeforeId : undefined,
      date_from: dateFrom || undefined,
      date_to: dateTo || undefined,
      utc_offset_minutes: utcOffset,
      media_filter: mediaFilter,
      append_key: append && reviewKey ? reviewKey : undefined,
    });
    setReviewKey(res.key);
    setResultTitle(res.title);
    if (append) {
      setItems((prev) => [...prev, ...res.attachments]);
      setSelected((prev) => [...prev, ...res.attachments.map((a) => a.id)]);
      setSkippedProtected((prev) => prev + res.skipped_protected);
    } else {
      setItems(res.attachments);
      setSelected(res.attachments.map((a) => a.id));
      setSkippedProtected(res.skipped_protected);
    }
    setNextBeforeId(res.next_before_id);
    setHasMore(res.has_more);
    if (!res.attachments.length) {
      onNotice(
        append
          ? "更早一页未找到符合筛选条件的附件。"
          : `已扫描 ${res.scanned_messages} 条消息，未找到符合条件的附件。`
      );
    } else {
      onNotice(
        `已从「${res.title}」扫描 ${res.scanned_messages} 条消息，新增 ${res.attachments.length} 个附件。`
      );
    }
  }

  async function downloadSelected() {
    if (!reviewKey || !selected.length) return;
    const created = await api.tgMtprotoDownload(reviewKey, selected, { connections: workers });
    onNotice(`已加入 ${created.length} 个 MTProto 多连接下载任务。`);
    onDownloaded?.(created.length);
  }

  const allSelected = items.length > 0 && selected.length === items.length;
  const selectedBytes = items
    .filter((item) => selected.includes(item.id))
    .reduce((sum, item) => sum + Math.max(0, item.bytes || 0), 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <button
          type="button"
          className={`input-button compact${mode === "message" ? " active" : ""}`}
          disabled={busy}
          onClick={() => setMode("message")}
        >
          单条消息直连
        </button>
        <button
          type="button"
          className={`input-button compact${mode === "chat" ? " active" : ""}`}
          disabled={busy}
          onClick={() => setMode("chat")}
        >
          群组/频道批量扫描
        </button>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <small>并发分块</small>
          <select value={workers} disabled={busy} onChange={(e) => setWorkers(Number(e.target.value))}>
            <option value={2}>2 路</option>
            <option value={4}>4 路</option>
            <option value={8}>8 路</option>
          </select>
        </label>
        <button
          type="button"
          className="input-button compact"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await onLogout();
              setItems([]);
              setSelected([]);
              setReviewKey("");
              setDialogs([]);
            })
          }
        >
          退出登录
        </button>
      </div>

      {mode === "message" ? (
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <button
            type="button"
            className="input-button compact"
            disabled={busy || !targetUrl}
            onClick={() => void run(inspectSingle)}
          >
            用 MTProto 解析当前消息
          </button>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <input
              type="text"
              style={{ flex: 1, minWidth: 180 }}
              placeholder="群/频道链接或 @用户名（如 t.me/c/123456、t.me/群名）"
              value={chatTarget}
              disabled={busy}
              onChange={(e) => setChatTarget(e.target.value)}
            />
            <button
              type="button"
              className="input-button compact"
              disabled={busy}
              onClick={() => void run(loadDialogs)}
            >
              读取我的群组
            </button>
          </div>

          {dialogs.length > 0 && (
            <select
              value={dialogs.some((d) => d.target === chatTarget) ? chatTarget : ""}
              disabled={busy}
              onChange={(e) => {
                if (e.target.value) setChatTarget(e.target.value);
              }}
            >
              <option value="">-- 从已加入的群组/频道选择（共 {dialogs.length} 个）--</option>
              {dialogs.map((d) => (
                <option key={`${d.peer_kind}-${d.peer_id}`} value={d.target} disabled={d.protected}>
                  {d.peer_kind === "channel" ? "[频道]" : "[群组]"} {d.title}
                  {d.username ? ` (@${d.username})` : ""}
                  {d.protected ? " [已开启防转发保护]" : ""}
                </option>
              ))}
            </select>
          )}

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <small>类型</small>
              <select
                value={mediaFilter}
                disabled={busy}
                onChange={(e) => setMediaFilter(e.target.value as typeof mediaFilter)}
              >
                {Object.entries(KIND_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <small>每页</small>
              <select value={pageLimit} disabled={busy} onChange={(e) => setPageLimit(Number(e.target.value))}>
                <option value={20}>20 个</option>
                <option value={40}>40 个</option>
                <option value={80}>80 个</option>
              </select>
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <small>从</small>
              <input type="date" value={dateFrom} disabled={busy} onChange={(e) => setDateFrom(e.target.value)} />
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <small>到</small>
              <input type="date" value={dateTo} disabled={busy} onChange={(e) => setDateTo(e.target.value)} />
            </label>
            <button type="button" className="input-button compact" disabled={busy} onClick={() => { setDateFrom(localDaysAgo(7)); setDateTo(localDaysAgo(0)); }}>近7天</button>
            <button type="button" className="input-button compact" disabled={busy} onClick={() => { setDateFrom(localDaysAgo(30)); setDateTo(localDaysAgo(0)); }}>近30天</button>
            {(dateFrom || dateTo) && (
              <button type="button" className="input-button compact" disabled={busy} onClick={() => { setDateFrom(""); setDateTo(""); }}>不限日期</button>
            )}
            <button
              type="button"
              className="input-button compact"
              disabled={busy || !(chatTarget || targetUrl || "").trim()}
              onClick={() => void run(() => scanChat(false))}
            >
              开始批量扫描
            </button>
          </div>
        </div>
      )}

      {items.length > 0 && (
        <>
          <div className="telegram-toolbar">
            <small>
              {resultTitle && `${resultTitle} · `}
              已选 {selected.length} / {items.length} 个
              {selectedBytes > 0 ? `（${formatBytes(selectedBytes)}）` : ""}
              {skippedProtected > 0 ? ` · 已跳过 ${skippedProtected} 条防转发保护消息` : ""}
            </small>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="input-button compact"
                disabled={busy}
                onClick={() => setSelected(allSelected ? [] : items.map((item) => item.id))}
              >
                {allSelected ? "取消全选" : "全选"}
              </button>
              {mode === "chat" && hasMore && nextBeforeId && (
                <button
                  type="button"
                  className="input-button compact"
                  disabled={busy}
                  onClick={() => void run(() => scanChat(true))}
                >
                  加载更早媒体
                </button>
              )}
            </div>
          </div>
          <div className="telegram-list" aria-label="MTProto 附件列表">
            {items.map((item) => (
              <label className="telegram-row" key={item.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(item.id)}
                  disabled={busy}
                  onChange={(e) =>
                    setSelected((prev) =>
                      e.target.checked ? [...prev, item.id] : prev.filter((id) => id !== item.id)
                    )
                  }
                />
                <span className="telegram-name" title={item.filename}>{item.filename}</span>
                <small>
                  {KIND_LABELS[item.kind] || item.kind}
                  {item.bytes > 0 ? ` · ${formatBytes(item.bytes)}` : ""}
                  {item.date ? ` · ${formatShortDate(item.date)}` : ""}
                </small>
              </label>
            ))}
          </div>
          <button
            type="button"
            className="input-button compact"
            disabled={busy || !selected.length}
            onClick={() => void run(downloadSelected)}
          >
            MTProto 极速批量下载已选 {selected.length} 项
          </button>
        </>
      )}
    </div>
  );
}
