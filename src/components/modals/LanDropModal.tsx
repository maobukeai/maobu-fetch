import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Download, RefreshCw, Send, Smartphone } from "lucide-react";
import { api, type LanDropReceivedPayload, type LanDropSession } from "../../api";
import { Modal } from "../common/Modal";
import { encodeQrMatrix, qrToSvgPath } from "./lan-drop-qr";

export function LanDropModal({
  onClose,
  onOpenNewTask,
  notify,
}: {
  onClose: () => void;
  onOpenNewTask: (links: string[]) => void;
  notify: (text: string, kind?: "ok" | "error") => void;
}) {
  const [interfaces, setInterfaces] = useState<string[]>([]);
  const [selectedIp, setSelectedIp] = useState("");
  const [session, setSession] = useState<LanDropSession | null>(null);
  const [outboundText, setOutboundText] = useState("");
  const [received, setReceived] = useState<LanDropReceivedPayload[]>([]);
  const [remaining, setRemaining] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState<"" | "uri" | "addr" | "key">("");

  const outboundLinks = useMemo(
    () => outboundText.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
    [outboundText]
  );

  async function startSession(ip: string, links: string[]) {
    setBusy(true);
    setError("");
    try {
      const started = await api.lanDropStart(ip, links);
      setSession(started);
      setRemaining(Math.max(0, started.expires_at - Math.floor(Date.now() / 1000)));
    } catch (reason) {
      setError(String(reason).replace(/^Error:\s*/, ""));
      setSession(null);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;

    void (async () => {
      try {
        unlisten = await api.subscribeLanDropReceived(payload => {
          if (!alive) return;
          setReceived(prev => [payload, ...prev].slice(0, 12));
          notify(`收到来自「${payload.device}」的 ${payload.links.length} 条链接`);
        });
      } catch {
        /* Running outside Tauri desktop */
      }
      try {
        const list = await api.lanDropInterfaces();
        if (!alive) return;
        setInterfaces(list);
        const first = list[0] || "";
        setSelectedIp(first);
        if (first) await startSession(first, []);
      } catch (reason) {
        if (alive) setError(String(reason).replace(/^Error:\s*/, ""));
      }
    })();

    return () => {
      alive = false;
      unlisten?.();
      void api.lanDropStop().catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!session) {
      setRemaining(0);
      return;
    }
    const tick = () => {
      const left = Math.max(0, session.expires_at - Math.floor(Date.now() / 1000));
      setRemaining(left);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [session]);

  const qrSvg = useMemo(() => {
    if (!session || remaining <= 0) return null;
    try {
      return qrToSvgPath(encodeQrMatrix(session.uri));
    } catch {
      return null;
    }
  }, [session, remaining]);

  function copyValue(kind: "uri" | "addr" | "key", text: string) {
    if (!text) return;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(kind);
      window.setTimeout(() => setCopied(""), 1600);
    }).catch(() => notify("复制失败，请手动选中复制", "error"));
  }

  async function syncOutbound() {
    if (!session) return;
    setBusy(true);
    setError("");
    try {
      const saved = await api.lanDropUpdateLinks(outboundLinks);
      setSession(prev => (prev ? { ...prev, links: saved } : prev));
      notify(saved.length ? `已准备 ${saved.length} 条链接供手机拉取` : "已清空待拉取链接");
    } catch (reason) {
      setError(String(reason).replace(/^Error:\s*/, ""));
    } finally {
      setBusy(false);
    }
  }

  const mm = String(Math.floor(remaining / 60)).padStart(2, "0");
  const ss = String(remaining % 60).padStart(2, "0");

  return (
    <Modal title="局域网传链接（电脑 ↔ 手机）" onClose={onClose} wide>
      <div style={{ display: "grid", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <span>局域网网卡</span>
            <select
              value={selectedIp}
              disabled={busy || interfaces.length === 0}
              onChange={event => {
                const nextIp = event.target.value;
                setSelectedIp(nextIp);
                void startSession(nextIp, outboundLinks);
              }}
              style={{ padding: "4px 8px", borderRadius: 4, border: "1px solid var(--border-color, #8884)", background: "var(--surface, transparent)", color: "inherit" }}
            >
              {interfaces.map(ip => <option key={ip} value={ip}>{ip}</option>)}
            </select>
          </label>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
            <span style={{ color: remaining > 0 ? "var(--text-secondary)" : "var(--danger, #c42b1c)" }}>
              {session ? (remaining > 0 ? `临时端口有效 · 剩余 ${mm}:${ss}` : "会话已过期") : "未启动"}
            </span>
            <button
              type="button"
              className="input-button compact"
              disabled={busy || !selectedIp}
              onClick={() => void startSession(selectedIp, outboundLinks)}
            >
              <RefreshCw size={12} />重新生成
            </button>
          </div>
        </div>

        {error && <div className="media-empty-hint" role="alert">{error}</div>}

        <div style={{ display: "grid", gridTemplateColumns: "220px minmax(0, 1fr)", gap: 14, alignItems: "start" }}>
          <div style={{ display: "grid", gap: 8, justifyItems: "center", padding: 12, border: "1px solid var(--border-color, #8884)", borderRadius: 6 }}>
            <div style={{ width: 184, height: 184, background: "#ffffff", padding: 6, borderRadius: 4, display: "grid", placeItems: "center" }}>
              {qrSvg ? (
                <svg
                  viewBox={`0 0 ${qrSvg.viewBox} ${qrSvg.viewBox}`}
                  width="172"
                  height="172"
                  role="img"
                  aria-label="局域网传链接二维码"
                  shapeRendering="crispEdges"
                >
                  <rect width={qrSvg.viewBox} height={qrSvg.viewBox} fill="#ffffff" />
                  <path d={qrSvg.path} fill="#000000" />
                </svg>
              ) : (
                <span style={{ color: "#555", fontSize: 12, textAlign: "center" }}>
                  {busy ? "正在启动临时服务…" : "请点击重新生成"}
                </span>
              )}
            </div>
            <small style={{ color: "var(--text-secondary)", textAlign: "center", fontSize: 11, lineHeight: 1.45 }}>
              仅局域网生效，关窗或 5 分钟后自动关闭，零云端中转
            </small>
            {session && (
              <div style={{ width: "100%", display: "grid", gap: 4, fontSize: 11 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4 }}>
                  <code style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{session.addr}</code>
                  <button type="button" className="input-button compact" onClick={() => copyValue("addr", session.addr)}>
                    {copied === "addr" ? <Check size={11} /> : <Copy size={11} />}
                  </button>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4 }}>
                  <code style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{session.key.slice(0, 14)}…</code>
                  <button type="button" className="input-button compact" onClick={() => copyValue("key", session.key)}>
                    {copied === "key" ? <Check size={11} /> : <Copy size={11} />}
                  </button>
                </div>
                <button type="button" className="input-button compact" onClick={() => copyValue("uri", session.uri)}>
                  {copied === "uri" ? <Check size={12} /> : <Copy size={12} />}
                  {copied === "uri" ? "已复制完整 URI" : "复制二维码 URI"}
                </button>
              </div>
            )}
          </div>

          <div style={{ display: "grid", gap: 12, minWidth: 0 }}>
            <div style={{ display: "grid", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong style={{ fontSize: 13 }}>电脑 → 手机（待手机拉取）</strong>
                <button
                  type="button"
                  className="input-button compact"
                  disabled={busy || !session || remaining <= 0}
                  onClick={() => void syncOutbound()}
                >
                  <Send size={12} />更新待拉取列表
                </button>
              </div>
              <textarea
                rows={4}
                value={outboundText}
                onChange={event => setOutboundText(event.target.value)}
                placeholder="每行粘贴一条 http(s) / magnet / tg 链接，点击「更新待拉取列表」后，在手机端扫码即可一键拉取"
                style={{ width: "100%", resize: "vertical", padding: 8, borderRadius: 4, border: "1px solid var(--border-color, #8884)", background: "var(--surface, transparent)", color: "inherit", fontSize: 12 }}
              />
            </div>

            <div style={{ display: "grid", gap: 6 }}>
              <strong style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 6 }}>
                <Smartphone size={14} />手机 → 电脑（收到后需手动确认）
              </strong>
              {received.length === 0 ? (
                <div className="media-empty-hint">
                  在手机端猫步下载器「局域网联动」中扫码或输入地址与口令，点击发送后链接会实时显示在这里。
                </div>
              ) : (
                <div style={{ display: "grid", gap: 6, maxHeight: 168, overflow: "auto" }}>
                  {received.map((batch, idx) => (
                    <div
                      key={`${batch.received_at}-${idx}`}
                      style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "6px 8px", border: "1px solid var(--border-color, #8884)", borderRadius: 4, fontSize: 12 }}
                    >
                      <div style={{ minWidth: 0, overflow: "hidden" }}>
                        <div style={{ fontWeight: 600 }}>{batch.device} · {batch.links.length} 条链接</div>
                        <div style={{ color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {batch.links[0]}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="input-button compact"
                        onClick={() => onOpenNewTask(batch.links)}
                      >
                        <Download size={12} />导入新建下载
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
