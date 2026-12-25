import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Download, RefreshCw, Send, Smartphone } from "lucide-react";
import { api, type LanDropReceivedPayload, type LanDropSession } from "../../api";
import { t, useLocale } from "../../i18n";
import { Select } from "../Select";
import { Modal } from "../common/Modal";
import { extractLanDropLinks } from "./lan-drop-links";
import { encodeQrMatrix, qrToSvgPath } from "./lan-drop-qr";

export function LanDropModal({
  onClose,
  onOpenNewTask,
  notify,
  initialLinks,
}: {
  onClose: () => void;
  onOpenNewTask: (links: string[]) => void;
  notify: (text: string, kind?: "ok" | "error") => void;
  initialLinks?: string[];
}) {
  useLocale();
  const initialExtracted = useMemo(
    () => extractLanDropLinks((initialLinks ?? []).join("\n")),
    [initialLinks]
  );
  const initialLinksRef = useRef(initialExtracted);
  const aliveRef = useRef(true);
  const startSeqRef = useRef(0);
  const lastAttemptedKeyRef = useRef<string | null>(null);
  const notifyRef = useRef(notify);
  const copyTimerRef = useRef<number | null>(null);
  notifyRef.current = notify;

  const [interfaces, setInterfaces] = useState<string[]>([]);
  const [selectedIp, setSelectedIp] = useState("");
  const [session, setSession] = useState<LanDropSession | null>(null);
  const [outboundText, setOutboundText] = useState(() => initialExtracted.join("\n"));
  const [received, setReceived] = useState<LanDropReceivedPayload[]>([]);
  const [remaining, setRemaining] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState<"" | "uri" | "addr" | "key">("");
  const [syncingLinks, setSyncingLinks] = useState(false);

  const outboundLinks = useMemo(
    () => extractLanDropLinks(outboundText),
    [outboundText]
  );
  const outboundKey = useMemo(() => outboundLinks.join("\n"), [outboundLinks]);
  const sessionLinksKey = useMemo(
    () => (session?.links ?? []).join("\n"),
    [session?.links]
  );
  const isSessionActive = Boolean(session && remaining > 0);

  async function startSession(ip: string, links: string[]) {
    const seq = ++startSeqRef.current;
    setBusy(true);
    setError("");
    try {
      const started = await api.lanDropStart(ip, links);
      if (!aliveRef.current) {
        // Modal closed before lanDropStart resolved: stop immediately to prevent orphan listener.
        void api.lanDropStop().catch(() => {});
        return;
      }
      if (seq !== startSeqRef.current) return;
      lastAttemptedKeyRef.current = links.join("\n");
      setSession(started);
      setRemaining(Math.max(0, started.expires_at - Math.floor(Date.now() / 1000)));
    } catch (reason) {
      if (!aliveRef.current || seq !== startSeqRef.current) return;
      setError(String(reason).replace(/^Error:\s*/, ""));
      setSession(null);
    } finally {
      if (aliveRef.current && seq === startSeqRef.current) {
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    aliveRef.current = true;
    let unlisten: (() => void) | undefined;

    void (async () => {
      try {
        const stopListening = await api.subscribeLanDropReceived((payload) => {
          if (!aliveRef.current) return;
          setReceived((prev) => [payload, ...prev].slice(0, 12));
          notifyRef.current(
            t("lanDrop.receivedToast", {
              device: payload.device,
              count: payload.links.length,
            })
          );
        });
        if (!aliveRef.current) {
          stopListening?.();
          return;
        }
        unlisten = stopListening;
      } catch {
        /* Running outside Tauri desktop */
      }
      try {
        const list = await api.lanDropInterfaces();
        if (!aliveRef.current) return;
        setInterfaces(list);
        const first = list[0] || "";
        setSelectedIp(first);
        if (first) await startSession(first, initialLinksRef.current);
      } catch (reason) {
        if (aliveRef.current) {
          setError(String(reason).replace(/^Error:\s*/, ""));
        }
      }
    })();

    return () => {
      aliveRef.current = false;
      ++startSeqRef.current;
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
    if (!session || !isSessionActive) return null;
    try {
      return qrToSvgPath(encodeQrMatrix(session.uri), 4);
    } catch {
      return null;
    }
  }, [session, isSessionActive]);

  // Auto-sync extracted links to active session; depends on boolean isSessionActive, never on ticking remaining.
  useEffect(() => {
    if (!isSessionActive) return;
    if (outboundKey === sessionLinksKey || outboundKey === lastAttemptedKeyRef.current) {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      lastAttemptedKeyRef.current = outboundKey;
      setSyncingLinks(true);
      void api
        .lanDropUpdateLinks(outboundLinks)
        .then((saved) => {
          if (cancelled || !aliveRef.current) return;
          setSession((prev) => (prev ? { ...prev, links: saved } : prev));
        })
        .catch((reason) => {
          if (!cancelled && aliveRef.current) {
            setError(String(reason).replace(/^Error:\s*/, ""));
          }
        })
        .finally(() => {
          if (!cancelled && aliveRef.current) setSyncingLinks(false);
        });
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isSessionActive, outboundKey, sessionLinksKey, outboundLinks]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  function copyValue(kind: "uri" | "addr" | "key", text: string) {
    if (!text) return;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(kind);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopied("");
        }, 1600);
      })
      .catch(() => notify(t("lanDrop.copyFailed"), "error"));
  }

  async function syncOutbound() {
    if (!session || !isSessionActive) return;
    setBusy(true);
    setError("");
    lastAttemptedKeyRef.current = outboundKey;
    try {
      const saved = await api.lanDropUpdateLinks(outboundLinks);
      if (!aliveRef.current) return;
      setSession((prev) => (prev ? { ...prev, links: saved } : prev));
      notify(
        saved.length
          ? t("lanDrop.syncedToast", { count: saved.length })
          : t("lanDrop.clearedToast")
      );
    } catch (reason) {
      if (aliveRef.current) {
        setError(String(reason).replace(/^Error:\s*/, ""));
      }
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  }

  const mm = String(Math.floor(remaining / 60)).padStart(2, "0");
  const ss = String(remaining % 60).padStart(2, "0");
  const syncedCount = session?.links.length ?? 0;
  const hasRawText = outboundText.trim().length > 0;
  const interfaceOptions = useMemo(
    () => interfaces.map((ip) => ({ value: ip, label: ip })),
    [interfaces]
  );

  return (
    <Modal title={t("lanDrop.title")} onClose={onClose} wide>
      <div className="lan-drop-root">
        <div className="lan-drop-topbar">
          <div className="lan-drop-nic-group">
            <span className="lan-drop-nic-label">{t("lanDrop.networkInterface")}</span>
            <Select
              className="lan-drop-nic-select"
              value={selectedIp}
              options={interfaceOptions}
              placeholder={t("lanDrop.selectInterfacePlaceholder")}
              ariaLabel={t("lanDrop.networkInterface")}
              disabled={busy || interfaces.length === 0}
              onChange={(nextIp) => {
                setSelectedIp(nextIp);
                void startSession(nextIp, outboundLinks);
              }}
            />
          </div>
          <div className="lan-drop-status-group">
            <span
              className={`lan-drop-ttl-pill${!isSessionActive ? " is-expired" : ""}`}
            >
              {session
                ? isSessionActive
                  ? t("lanDrop.remaining", { time: `${mm}:${ss}` })
                  : t("lanDrop.expired")
                : t("lanDrop.notStarted")}
            </span>
            <button
              type="button"
              className="input-button compact"
              disabled={busy || !selectedIp}
              onClick={() => void startSession(selectedIp, outboundLinks)}
            >
              <RefreshCw size={12} />
              {t("lanDrop.regenerate")}
            </button>
          </div>
        </div>

        {error && (
          <div className="media-empty-hint" role="alert">
            {error}
          </div>
        )}

        <div className="lan-drop-layout">
          <div className="lan-drop-qr-panel">
            <div className="lan-drop-qr-frame">
              {qrSvg ? (
                <svg
                  viewBox={`0 0 ${qrSvg.viewBox} ${qrSvg.viewBox}`}
                  width="196"
                  height="196"
                  role="img"
                  aria-label={t("lanDrop.qrAria")}
                  shapeRendering="crispEdges"
                >
                  <rect width={qrSvg.viewBox} height={qrSvg.viewBox} fill="#ffffff" />
                  <path d={qrSvg.path} fill="#000000" />
                </svg>
              ) : (
                <div className="lan-drop-qr-placeholder">
                  {busy ? (
                    t("lanDrop.startingService")
                  ) : (
                    <button
                      type="button"
                      className="input-button compact"
                      onClick={() => void startSession(selectedIp, outboundLinks)}
                    >
                      {t("lanDrop.regenerate")}
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="lan-drop-qr-title">{t("lanDrop.scanGuide")}</div>
            <small className="lan-drop-qr-note">{t("lanDrop.securityNote")}</small>
            {session && (
              <details className="lan-drop-manual">
                <summary className="lan-drop-manual-summary">
                  {t("lanDrop.manualInfo")}
                </summary>
                <div className="lan-drop-manual-body">
                  <div className="lan-drop-manual-row">
                    <code className="lan-drop-manual-code">{session.addr}</code>
                    <button
                      type="button"
                      className="input-button compact"
                      aria-label={t("lanDrop.copyAddr")}
                      title={t("lanDrop.copyAddr")}
                      onClick={() => copyValue("addr", session.addr)}
                    >
                      {copied === "addr" ? <Check size={11} /> : <Copy size={11} />}
                    </button>
                  </div>
                  <div className="lan-drop-manual-row">
                    <code className="lan-drop-manual-code">
                      {session.key.slice(0, 14)}…
                    </code>
                    <button
                      type="button"
                      className="input-button compact"
                      aria-label={t("lanDrop.copyKey")}
                      title={t("lanDrop.copyKey")}
                      onClick={() => copyValue("key", session.key)}
                    >
                      {copied === "key" ? <Check size={11} /> : <Copy size={11} />}
                    </button>
                  </div>
                  <button
                    type="button"
                    className="input-button compact"
                    onClick={() => copyValue("uri", session.uri)}
                  >
                    {copied === "uri" ? <Check size={12} /> : <Copy size={12} />}
                    {copied === "uri" ? t("lanDrop.copiedUri") : t("lanDrop.copyUri")}
                  </button>
                </div>
              </details>
            )}
          </div>

          <div className="lan-drop-panels">
            <div className="lan-drop-section">
              <div className="lan-drop-section-head">
                <div className="lan-drop-section-title-group">
                  <strong className="lan-drop-section-title">
                    {t("lanDrop.outboundTitle")}
                  </strong>
                  {isSessionActive && (
                    <span
                      className={`lan-drop-sync-badge${
                        syncingLinks
                          ? " is-syncing"
                          : syncedCount > 0
                          ? " is-ready"
                          : ""
                      }`}
                    >
                      {syncingLinks
                        ? t("lanDrop.syncing")
                        : syncedCount > 0
                        ? t("lanDrop.readyCount", { count: syncedCount })
                        : t("lanDrop.autoReadyHint")}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="input-button compact"
                  disabled={busy || !isSessionActive}
                  onClick={() => void syncOutbound()}
                >
                  <Send size={12} />
                  {t("lanDrop.updateList")}
                </button>
              </div>
              <textarea
                rows={4}
                className="lan-drop-textarea"
                value={outboundText}
                onChange={(event) => setOutboundText(event.target.value)}
                placeholder={t("lanDrop.outboundPlaceholder")}
                aria-label={t("lanDrop.outboundTitle")}
              />
              {hasRawText && (
                <div className="lan-drop-extract-meta" role="status">
                  <span className={outboundLinks.length === 0 ? "is-warn" : undefined}>
                    {outboundLinks.length > 0
                      ? t("lanDrop.extractedCount", { count: outboundLinks.length })
                      : t("lanDrop.noValidLinks")}
                  </span>
                </div>
              )}
            </div>

            <div className="lan-drop-section">
              <strong className="lan-drop-section-title">
                <Smartphone size={14} />
                {t("lanDrop.inboundTitle")}
              </strong>
              {received.length === 0 ? (
                <div className="media-empty-hint">{t("lanDrop.inboundEmpty")}</div>
              ) : (
                <div className="lan-drop-received-list">
                  {received.map((batch, idx) => (
                    <div
                      key={`${batch.received_at}-${idx}`}
                      className="lan-drop-received-item"
                    >
                      <div className="lan-drop-received-info">
                        <div className="lan-drop-received-title">
                          {t("lanDrop.receivedBatchTitle", {
                            device: batch.device,
                            count: batch.links.length,
                          })}
                        </div>
                        <div
                          className="lan-drop-received-preview"
                          title={batch.links[0]}
                        >
                          {batch.links[0]}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="input-button compact"
                        onClick={() => onOpenNewTask(batch.links)}
                      >
                        <Download size={12} />
                        {t("lanDrop.importNewTask")}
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
