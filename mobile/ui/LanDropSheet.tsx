import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownToLine, ClipboardPaste, History, KeyRound, Laptop, LoaderCircle, ScanLine, Send, ShieldCheck, X,
} from "lucide-react";
import {
  call, message,
  type LanDropPullResult, type LanDropPushResult, type LanDropScanResult, type LanDropSyncedSessions, type LanDropTarget,
} from "./bridge";
import { SegmentedSlider } from "./components/SegmentedSlider";
import {
  clearRecentLanSessionRecord,
  loadRecentLanSessionRecord,
  recentLanSessionRemainingMinutes,
  saveRecentLanSessionRecord,
  type RecentLanSession,
} from "./curl-builder";
import { useMobileLocale } from "./locale";
import { links } from "./model";
import { Sheet } from "./Sheet";
import { useWorkspaceText, workspaceText } from "./workspace-text";

type LanTab = "receive" | "send";

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map(p => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some(n => n < 0 || n > 255)) return false;
  const [a, b] = nums;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function validateLanDropInput(addr: string, key: string): string | null {
  const trimmedAddr = addr.trim();
  const colon = trimmedAddr.lastIndexOf(":");
  if (colon <= 0) return workspaceText("lan.addressRequired");
  const host = trimmedAddr.slice(0, colon);
  const port = Number(trimmedAddr.slice(colon + 1));
  if (!isPrivateIpv4(host)) return workspaceText("lan.privateAddress");
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 17433) {
    return workspaceText("lan.invalidPort");
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(key.trim())) return workspaceText("lan.invalidKey");
  return null;
}

export function parseLanDropUriLocal(raw: string): { target?: LanDropTarget; error?: string } | null {
  try {
    const u = new URL(raw.trim());
    if (
      u.protocol !== "maobu-lan:"
      || u.hostname.toLowerCase() !== "v1"
      || u.port
      || u.username
      || u.password
      || (u.pathname !== "" && u.pathname !== "/")
    ) {
      return null;
    }
    const parsedAddr = u.searchParams.get("addr") || "";
    const parsedKey = u.searchParams.get("k") || "";
    const issue = validateLanDropInput(parsedAddr, parsedKey);
    if (issue) return { error: issue };
    return { target: { addr: parsedAddr.trim(), key: parsedKey.trim() } };
  } catch {
    return null;
  }
}

function buildLanUri(addr: string, key: string): string {
  return `maobu-lan://v1?addr=${encodeURIComponent(addr.trim())}&k=${encodeURIComponent(key.trim())}`;
}

export function saveRecentLanSession(target: LanDropTarget, nowMs = Date.now()): RecentLanSession | null {
  return saveRecentLanSessionRecord(target, validateLanDropInput, nowMs);
}

export function loadRecentLanSession(nowMs = Date.now()): RecentLanSession | null {
  return loadRecentLanSessionRecord(validateLanDropInput, nowMs);
}

export function clearRecentLanSession(): void {
  clearRecentLanSessionRecord();
}

function formatSyncedSiteList(summary: LanDropSyncedSessions): string {
  const names = (summary.site_names?.length ? summary.site_names : summary.site_ids ?? [])
    .map(item => item.trim())
    .filter(Boolean);
  if (!names.length) return "";
  const sep = workspaceText("lan.siteListSep");
  if (names.length > 4) {
    return `${names.slice(0, 4).join(sep)}${workspaceText("lan.siteListMore")}`;
  }
  return names.join(sep);
}

export function LanDropSheet({
  initialUri = "",
  initialSendText = "",
  onPullLinks,
  onSessionsSynced,
  close,
  backRef,
}: {
  initialUri?: string;
  initialSendText?: string;
  onPullLinks: (pulled: string[], device: string) => void;
  onSessionsSynced?: (summary: LanDropSyncedSessions) => void;
  close: () => void;
  backRef?: { current: (() => boolean) | null };
}) {
  const t = useWorkspaceText();
  const isEn = useMobileLocale() === "en";
  const [tab, setTab] = useState<LanTab>(() => (initialSendText.trim() ? "send" : "receive"));
  const [addr, setAddr] = useState("");
  const [key, setKey] = useState("");
  const [sendText, setSendText] = useState(initialSendText);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [showAllPulled, setShowAllPulled] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pulled, setPulled] = useState<LanDropPullResult | null>(null);
  const [syncedSessions, setSyncedSessions] = useState<LanDropSyncedSessions | null>(null);
  const [recentSession, setRecentSession] = useState<RecentLanSession | null>(() => (
    initialUri ? null : loadRecentLanSession()
  ));
  const [nowMs, setNowMs] = useState(() => Date.now());

  const extractedLinks = useMemo(() => links(sendText), [sendText]);
  const targetReady = validateLanDropInput(addr, key) === null;

  function rememberSession(target: LanDropTarget) {
    const saved = saveRecentLanSession(target);
    if (saved) {
      setRecentSession(saved);
      setNowMs(saved.savedAt);
    }
  }

  useEffect(() => {
    if (initialUri || !recentSession) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      const fresh = loadRecentLanSession(now);
      if (!fresh) setRecentSession(null);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [initialUri, recentSession]);

  function applyRecentSession() {
    const now = Date.now();
    setNowMs(now);
    const fresh = loadRecentLanSession(now);
    if (!fresh) {
      setRecentSession(null);
      setNotice(isEn ? "Recent connection expired (5 min limit)" : "最近连接已过期（超过 5 分钟），请重新扫码");
      return;
    }
    setAddr(fresh.addr);
    setKey(fresh.key);
    setError("");
    setNotice(workspaceText("lan.targetReady"));
  }

  function dismissRecentSession() {
    clearRecentLanSession();
    setRecentSession(null);
  }

  async function applyUri(raw: string): Promise<LanDropTarget | null> {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    setError(""); setNotice("");
    try {
      const parsed = await call<LanDropTarget>("lan_drop_parse_uri", { uri: trimmed });
      if (parsed?.addr && parsed?.key) {
        const issue = validateLanDropInput(parsed.addr, parsed.key);
        if (issue) { setError(issue); return null; }
        setAddr(parsed.addr);
        setKey(parsed.key);
        rememberSession(parsed);
        setNotice(workspaceText("lan.targetReady"));
        return parsed;
      }
      throw new Error(workspaceText("lan.cannotRecognize"));
    } catch (e) {
      const fallback = parseLanDropUriLocal(trimmed);
      if (fallback?.error) { setError(fallback.error); return null; }
      if (fallback?.target) {
        setAddr(fallback.target.addr);
        setKey(fallback.target.key);
        rememberSession(fallback.target);
        setNotice(workspaceText("lan.targetReady"));
        return fallback.target;
      }
      setError(message(e));
      return null;
    }
  }

  useEffect(() => {
    if (initialUri) void applyUri(initialUri);
  }, [initialUri]);

  useEffect(() => {
    if (initialSendText.trim()) setTab("send");
  }, [initialSendText]);

  async function scanQrCode() {
    if (busy || scanning) return;
    setScanning(true);
    setError("");
    try {
      const res = await call<LanDropScanResult>("lan_drop_scan_qr");
      if (!res?.uri || res.cancelled) return;
      const target = await applyUri(res.uri);
      if (!target) return;
      if (tab === "receive") {
        await pullFromDesktop(target.addr, target.key);
        return;
      }
      const outgoing = links(sendText);
      if (outgoing.length > 0 && outgoing.length <= 30) {
        await pushToDesktop(target.addr, target.key, outgoing);
      } else if (outgoing.length > 30) {
        setError(workspaceText("lan.tooMany"));
      } else {
        setNotice(workspaceText("lan.connectedReadySend", { addr: target.addr }));
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setScanning(false);
    }
  }

  async function pasteQrUri() {
    setError("");
    try {
      const clip = (await call<string>("clipboard")).trim();
      if (!clip) { setError(workspaceText("lan.emptyClipboard")); return; }
      if (/^maobu-lan:\/\//i.test(clip)) { await applyUri(clip); return; }
      setError(workspaceText("lan.invalidClipboard"));
    } catch (e) { setError(message(e)); }
  }

  async function pasteSendClipboard() {
    setError("");
    try {
      const clip = await call<string>("clipboard");
      if (!clip || !clip.trim()) {
        setNotice(workspaceText("lan.clipEmptyNotice"));
        return;
      }
      const found = links(clip);
      if (found.length > 0) {
        setSendText(found.join("\n"));
        setNotice(workspaceText("lan.pastedExtracted", { count: found.length }));
      } else {
        setSendText(clip);
        setNotice("");
      }
    } catch (e) {
      setError(message(e));
    }
  }

  function handleSyncedSessions(synced?: LanDropSyncedSessions): LanDropSyncedSessions | null {
    if (!synced || typeof synced.count !== "number" || synced.count <= 0) return null;
    setSyncedSessions(synced);
    onSessionsSynced?.(synced);
    return synced;
  }

  async function pullFromDesktop(targetAddr = addr, targetKey = key) {
    const issue = validateLanDropInput(targetAddr, targetKey);
    if (issue) { setError(issue); return; }
    setBusy(true); setError(""); setNotice(""); setPulled(null); setSyncedSessions(null);
    try {
      const res = await call<LanDropPullResult>("lan_drop_pull", {
        uri: buildLanUri(targetAddr, targetKey), addr: targetAddr.trim(), key: targetKey.trim(),
      });
      rememberSession({ addr: targetAddr.trim(), key: targetKey.trim() });
      const synced = handleSyncedSessions(res?.synced_sessions);
      const list = Array.isArray(res?.links) ? res.links : [];
      if (!list.length) {
        setNotice(synced
          ? workspaceText("lan.pulledEmptyWithSessions", { count: synced.count })
          : workspaceText("lan.noQueuedLinks", { device: res?.device || workspaceText("lan.desktop") }));
      } else {
        setPulled({
          device: res.device || workspaceText("lan.desktop"),
          links: list,
          expires_at: res.expires_at,
          synced_sessions: res.synced_sessions,
        });
      }
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  async function pushToDesktop(targetAddr = addr, targetKey = key, outgoingOverride?: string[]) {
    const issue = validateLanDropInput(targetAddr, targetKey);
    if (issue) { setError(issue); return; }
    const outgoing = outgoingOverride ?? links(sendText);
    if (!outgoing.length) { setError(workspaceText("lan.badLinks")); return; }
    if (outgoing.length > 30) { setError(workspaceText("lan.tooMany")); return; }
    setBusy(true); setError(""); setNotice(""); setSyncedSessions(null);
    try {
      const res = await call<LanDropPushResult>("lan_drop_push", {
        uri: buildLanUri(targetAddr, targetKey), addr: targetAddr.trim(), key: targetKey.trim(),
        links: outgoing, device: "猫步手机端",
      });
      rememberSession({ addr: targetAddr.trim(), key: targetKey.trim() });
      handleSyncedSessions(res?.synced_sessions);
      setNotice(workspaceText("lan.sent", { count: res?.accepted ?? outgoing.length, device: res?.device || workspaceText("lan.desktop") }));
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  useEffect(() => {
    if (!backRef) return;
    backRef.current = () => {
      if (!busy && !scanning) close();
      return true;
    };
    return () => { backRef.current = null; };
  }, [backRef, busy, scanning, close]);

  return (
    <Sheet
      variant="dialog"
      title={t("lan.title")}
      className="lanDropDialog"
      dismissible={!busy && !scanning}
      close={() => { if (!busy && !scanning) close(); }}
    >
      <SegmentedSlider
        variant="pill"
        size="sm"
        ariaLabel={t("lan.title")}
        value={tab}
        onChange={setTab}
        options={[
          { value: "receive", label: t("lan.tabReceive") },
          { value: "send", label: t("lan.tabSend") },
        ]}
      />

      <div className="lanConnBlock">
        {targetReady && (
          <div className="lanConnectedBanner" role="status">
            <span className="lanLiveDot" aria-hidden="true" />
            <span>{t("lan.connectedBadge", { addr: addr.trim() })}</span>
          </div>
        )}
        <div className="lanScanActions">
          <button
            type="button"
            className={targetReady ? "lanScanBtn isSecondary" : "primary lanScanBtn"}
            disabled={busy || scanning}
            onClick={() => void scanQrCode()}
          >
            {scanning ? <LoaderCircle className="spin" /> : <ScanLine />}
            <span>{scanning ? t("lan.scanning") : t("lan.scanQr")}</span>
          </button>
          <button type="button" className="lanPasteBtn" disabled={busy || scanning} onClick={() => void pasteQrUri()}>
            <ClipboardPaste />
            <span>{t("lan.pasteQr")}</span>
          </button>
        </div>
        {!initialUri && recentSession && !targetReady && (
          <div
            className="lanRecentChip"
            role="group"
            aria-label={isEn ? "Recent LAN connection" : "最近局域网连接"}
          >
            <button
              type="button"
              className="lanRecentApplyBtn"
              disabled={busy || scanning}
              onClick={applyRecentSession}
            >
              <History size={13} aria-hidden="true" />
              <span>
                {isEn
                  ? `Reuse recent (${recentSession.addr} · ${recentLanSessionRemainingMinutes(recentSession, nowMs)} min left)`
                  : `复用最近连接（${recentSession.addr} · 剩余 ${recentLanSessionRemainingMinutes(recentSession, nowMs)} 分钟）`}
              </span>
            </button>
            <button
              type="button"
              className="lanRecentDismissBtn"
              disabled={busy || scanning}
              aria-label={isEn ? "Clear recent connection" : "清除最近连接"}
              onClick={dismissRecentSession}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        )}
        <div className="lanFields">
          <label className="field">
            {t("lan.address")}
            <input
              autoCapitalize="none"
              spellCheck={false}
              value={addr}
              onChange={e => { setAddr(e.target.value); setError(""); }}
              placeholder={t("lan.addressExample")}
            />
          </label>
          <label className="field">
            {t("lan.key")}
            <input
              autoCapitalize="none"
              spellCheck={false}
              value={key}
              onChange={e => { setKey(e.target.value); setError(""); }}
              placeholder={t("lan.keyPlaceholder")}
            />
          </label>
        </div>
      </div>

      {tab === "receive" ? (
        <div key="receive" className="lanTabPanel mbFadeLift">
          <button
            type="button"
            className={(targetReady ? "primary " : "") + "full"}
            disabled={busy || !addr.trim() || !key.trim()}
            onClick={() => void pullFromDesktop()}
          >
            {busy ? <LoaderCircle className="spin" /> : <ArrowDownToLine />}
            {t("lan.pull")}
          </button>

          {pulled && (
            <section className="precheckBox" aria-label={t("lan.pulledGroup")}>
              <div className="between">
                <strong><Laptop size={15} /> {t("lan.pulledSummary", { device: pulled.device, count: pulled.links.length })}</strong>
                <button type="button" className="miniBtn" onClick={() => onPullLinks(pulled.links, pulled.device)}>
                  {t("lan.useLinks")}
                </button>
              </div>
              <div className="lanLinksList">
                {(showAllPulled ? pulled.links : pulled.links.slice(0, 5)).map((u, i) => <small key={i} className="lanLinkItem">{u}</small>)}
                {pulled.links.length > 5 && (
                  <button
                    type="button"
                    className="miniBtn"
                    onClick={() => setShowAllPulled(v => !v)}
                  >
                    {showAllPulled ? "收起多余链接" : t("lan.pulledMore", { count: pulled.links.length - 5 })}
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
      ) : (
        <div key="send" className="lanTabPanel mbFadeLift">
          <div className="field">
            <div className="lanSendHead">
              <label htmlFor="lan-send-textarea">{t("lan.outgoingLinks")}</label>
              {extractedLinks.length > 0 ? (
                <span className={"lanCountBadge" + (extractedLinks.length > 30 ? " isWarn" : "")} role="status">
                  {extractedLinks.length > 30
                    ? t("lan.detectedTooMany", { count: extractedLinks.length })
                    : t("lan.detectedLinks", { count: extractedLinks.length })}
                </span>
              ) : sendText.trim() ? (
                <span className="lanCountBadge isWarn" role="status">{t("lan.noValidLinks")}</span>
              ) : null}
            </div>
            <textarea
              id="lan-send-textarea"
              rows={3}
              autoCapitalize="none"
              spellCheck={false}
              value={sendText}
              onChange={e => { setSendText(e.target.value); setError(""); }}
              placeholder={t("lan.linkPlaceholder")}
            />
          </div>
          <div className="lanSendActions">
            <button type="button" disabled={busy} onClick={() => void pasteSendClipboard()}>
              <ClipboardPaste />
              {t("lan.pasteClipboard")}
            </button>
            {sendText.trim() && (
              <button type="button" disabled={busy} onClick={() => { setSendText(""); setError(""); }}>
                清空
              </button>
            )}
            <button
              type="button"
              className={targetReady && sendText.trim() ? "primary" : undefined}
              disabled={busy || !addr.trim() || !key.trim() || !sendText.trim()}
              onClick={() => void pushToDesktop()}
            >
              {busy ? <LoaderCircle className="spin" /> : <Send />}
              {t("lan.send")}
            </button>
          </div>
        </div>
      )}

      {syncedSessions && syncedSessions.count > 0 && (() => {
        const siteList = formatSyncedSiteList(syncedSessions);
        return (
          <div className="lanSyncSuccessBanner" role="status" data-lan-sessions-synced={syncedSessions.count}>
            <span className="lanSyncSuccessIcon" aria-hidden="true">
              <KeyRound size={15} />
            </span>
            <div className="lanSyncSuccessText">
              <strong>{t("lan.syncBannerTitle", { count: syncedSessions.count })}</strong>
              {siteList && <small>{siteList}</small>}
            </div>
          </div>
        );
      })()}

      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="notice">{notice}</p>}
      <p className="lanFootnote"><ShieldCheck size={13} /><span>{t("lan.footnote")}</span></p>
    </Sheet>
  );
}
