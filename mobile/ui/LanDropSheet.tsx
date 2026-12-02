import { useEffect, useState } from "react";
import { ArrowDownToLine, ClipboardPaste, Laptop, LoaderCircle, QrCode, Send } from "lucide-react";
import { call, message, type LanDropPullResult, type LanDropPushResult, type LanDropTarget } from "./bridge";
import { links } from "./model";
import { Sheet } from "./Sheet";
import { useWorkspaceText, workspaceText } from "./workspace-text";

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

function buildLanUri(addr: string, key: string): string {
  return `maobu-lan://v1?addr=${encodeURIComponent(addr.trim())}&k=${encodeURIComponent(key.trim())}`;
}

export function LanDropSheet({
  initialUri = "",
  initialSendText = "",
  onPullLinks,
  close,
}: {
  initialUri?: string;
  initialSendText?: string;
  onPullLinks: (pulled: string[], device: string) => void;
  close: () => void;
}) {
  const t = useWorkspaceText();
  const [addr, setAddr] = useState("");
  const [key, setKey] = useState("");
  const [sendText, setSendText] = useState(initialSendText);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pulled, setPulled] = useState<LanDropPullResult | null>(null);

  async function applyUri(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setError(""); setNotice("");
    try {
      const parsed = await call<LanDropTarget>("lan_drop_parse_uri", { uri: trimmed });
      if (parsed?.addr && parsed?.key) {
        setAddr(parsed.addr);
        setKey(parsed.key);
        setNotice(workspaceText("lan.targetReady"));
        return;
      }
      throw new Error(workspaceText("lan.cannotRecognize"));
    } catch (e) {
      // Fallback local URI parsing for clear user feedback even before native parses.
      try {
        const u = new URL(trimmed);
        if (u.protocol === "maobu-lan:") {
          const parsedAddr = u.searchParams.get("addr") || "";
          const parsedKey = u.searchParams.get("k") || "";
          const issue = validateLanDropInput(parsedAddr, parsedKey);
          if (issue) { setError(issue); return; }
          setAddr(parsedAddr); setKey(parsedKey);
          setNotice(workspaceText("lan.targetReady"));
          return;
        }
      } catch { /* Fall through to error message. */ }
      setError(message(e));
    }
  }

  useEffect(() => {
    if (initialUri) void applyUri(initialUri);
  }, [initialUri]);

  async function pasteQrUri() {
    setError("");
    try {
      const clip = (await call<string>("clipboard")).trim();
      if (!clip) { setError(workspaceText("lan.emptyClipboard")); return; }
      if (/^maobu-lan:\/\//i.test(clip)) { await applyUri(clip); return; }
      setError(workspaceText("lan.invalidClipboard"));
    } catch (e) { setError(message(e)); }
  }

  async function pullFromDesktop() {
    const issue = validateLanDropInput(addr, key);
    if (issue) { setError(issue); return; }
    setBusy(true); setError(""); setNotice(""); setPulled(null);
    try {
      const res = await call<LanDropPullResult>("lan_drop_pull", {
        uri: buildLanUri(addr, key), addr: addr.trim(), key: key.trim(),
      });
      const list = Array.isArray(res?.links) ? res.links : [];
      if (!list.length) {
        setNotice(workspaceText("lan.noQueuedLinks", { device: res?.device || workspaceText("lan.desktop") }));
      } else {
        setPulled({ device: res.device || workspaceText("lan.desktop"), links: list, expires_at: res.expires_at });
      }
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  async function pushToDesktop() {
    const issue = validateLanDropInput(addr, key);
    if (issue) { setError(issue); return; }
    const outgoing = links(sendText);
    if (!outgoing.length) { setError(workspaceText("lan.badLinks")); return; }
    if (outgoing.length > 30) { setError(workspaceText("lan.tooMany")); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await call<LanDropPushResult>("lan_drop_push", {
        uri: buildLanUri(addr, key), addr: addr.trim(), key: key.trim(),
        links: outgoing, device: "猫步手机端",
      });
      setNotice(workspaceText("lan.sent", { count: res?.accepted ?? outgoing.length, device: res?.device || workspaceText("lan.desktop") }));
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  return <Sheet title={t("lan.title")} close={() => { if (!busy) close(); }}>
    <p className="muted">{t("lan.description")}</p>

    <div className="tools">
      <button type="button" disabled={busy} onClick={() => void pasteQrUri()}><QrCode />{t("lan.pasteQr")}</button>
    </div>

    <div className="lanFields">
      <label className="field">{t("lan.address")}<input autoCapitalize="none" spellCheck={false} value={addr}
        onChange={e => { setAddr(e.target.value); setError(""); }} placeholder={t("lan.addressExample")} /></label>
      <label className="field">{t("lan.key")}<input autoCapitalize="none" spellCheck={false} value={key}
        onChange={e => { setKey(e.target.value); setError(""); }} placeholder={t("lan.keyPlaceholder")} /></label>
    </div>

    <div className="tools">
      <button type="button" className="primary" disabled={busy || !addr.trim() || !key.trim()} onClick={() => void pullFromDesktop()}>
        {busy ? <LoaderCircle className="spin" /> : <ArrowDownToLine />}拉取电脑链接</button>
    </div>

    {pulled && <section className="precheckBox" aria-label={t("lan.pulledGroup")}>
      <div className="between">
        <strong><Laptop size={15} /> {t("lan.pulledSummary", { device: pulled.device, count: pulled.links.length })}</strong>
        <button type="button" className="miniBtn" onClick={() => onPullLinks(pulled.links, pulled.device)}>{t("lan.useLinks")}</button>
      </div>
      <div className="lanLinksList">{pulled.links.slice(0, 5).map((u, i) => <small key={i} className="lanLinkItem">{u}</small>)}</div>
    </section>}

    <details open={!!initialSendText}><summary>{t("lan.sendHeading")}</summary>
      <label className="field">{t("lan.outgoingLinks")}<textarea rows={2} autoCapitalize="none" spellCheck={false} value={sendText}
        onChange={e => { setSendText(e.target.value); setError(""); }} placeholder={t("lan.linkPlaceholder")} /></label>
      <div className="tools">
        <button type="button" disabled={busy} onClick={() => void call<string>("clipboard").then(v => {
          if (v) setSendText(v); else setNotice(workspaceText("lan.clipEmptyNotice"));
        }).catch(e => setError(message(e)))}><ClipboardPaste />{t("lan.pasteClipboard")}</button>
        <button type="button" disabled={busy || !addr.trim() || !key.trim() || !sendText.trim()} onClick={() => void pushToDesktop()}>
          <Send />{t("lan.send")}</button>
      </div>
    </details>

    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}
  </Sheet>;
}
