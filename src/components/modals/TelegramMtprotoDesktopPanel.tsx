import { useEffect, useState } from "react";
import { api } from "../../api";
import { formatBytes } from "../../formatters";

interface MtprotoStatus {
  configured: boolean;
  authorized: boolean;
  user_display?: string;
  needs_password: boolean;
  password_hint?: string;
}

interface MtprotoItem {
  id: number;
  message_id: number;
  kind: string;
  filename: string;
  mime: string;
  bytes: number;
}

/** Desktop panel wiring the 10 pure-Rust grammers MTProto commands inside TelegramPicker. */
export function TelegramMtprotoDesktopPanel({
  targetUrl,
  disabled,
  onDownloaded,
}: {
  targetUrl?: string;
  disabled?: boolean;
  onDownloaded?: (count: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<MtprotoStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [qrUrl, setQrUrl] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [passwordHint, setPasswordHint] = useState("");
  const [password, setPassword] = useState("");
  const [reviewKey, setReviewKey] = useState("");
  const [items, setItems] = useState<MtprotoItem[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [workers, setWorkers] = useState(4);

  async function refreshStatus() {
    setLoadingStatus(true);
    try {
      const s = await api.tgMtprotoStatus();
      setStatus(s);
      setNeedsPassword(s.needs_password);
      setPasswordHint(s.password_hint || "");
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setLoadingStatus(false);
    }
  }

  useEffect(() => {
    if (open && !status && !loadingStatus) {
      void refreshStatus();
    }
  }, [open, status, loadingStatus]);

  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setBusy(false);
    }
  }

  async function saveConfig() {
    const parsed = Number.parseInt(apiId.trim(), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setError("请输入有效的正整数 API ID");
      return;
    }
    const next = await api.tgMtprotoConfigure(parsed, apiHash.trim());
    setStatus(next);
    setApiHash("");
    setNotice("API 配置已通过 Windows DPAPI 加密保存。");
  }

  async function pollQr() {
    const res = await (qrUrl ? api.tgMtprotoQrPoll() : api.tgMtprotoQrStart());
    if (res.state === "authorized") {
      setQrUrl("");
      setNeedsPassword(false);
      await refreshStatus();
      setNotice("扫码登录成功，可开始多连接直连下载。");
    } else if (res.state === "password_required") {
      setQrUrl("");
      setNeedsPassword(true);
      setPasswordHint(res.password_hint || "");
    } else if (res.qr_url) {
      setQrUrl(res.qr_url);
      setNotice("请复制下方 tg://login 链接或用手机 Telegram 确认登录后，点击「刷新扫码状态」。");
    } else {
      setNotice("等待 Telegram 确认登录中，请稍后再点一次「刷新扫码状态」。");
    }
  }

  async function submitPhoneCode() {
    if (!codeSent) {
      await api.tgMtprotoSendCode(phone.trim());
      setCodeSent(true);
      setNotice("验证码已发送至 Telegram 客户端或短信。");
      return;
    }
    const res = await api.tgMtprotoSignIn(code.trim());
    if (res.state === "password_required") {
      setNeedsPassword(true);
      setPasswordHint(res.password_hint || "");
    } else {
      setCode("");
      setCodeSent(false);
      await refreshStatus();
      setNotice("登录成功。");
    }
  }

  async function submitPassword() {
    const res = await api.tgMtprotoPassword(password);
    if (res.state === "authorized") {
      setPassword("");
      setNeedsPassword(false);
      await refreshStatus();
      setNotice("两步验证通过。");
    }
  }

  async function inspectCurrent() {
    if (!targetUrl) return;
    const res = await api.tgMtprotoInspect(targetUrl);
    setReviewKey(res.key);
    setItems(res.attachments);
    setSelected(res.attachments.map((a) => a.id));
    if (!res.attachments.length) {
      setNotice("该消息未包含可下载的媒体或文档附件。");
    }
  }

  async function downloadSelected() {
    if (!reviewKey || !selected.length) return;
    const created = await api.tgMtprotoDownload(reviewKey, selected, { connections: workers });
    setNotice(`已加入 ${created.length} 个 MTProto 多连接下载任务。`);
    onDownloaded?.(created.length);
  }

  return (
    <div className="telegram-mtproto-box" style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--border)" }}>
      <div className="telegram-toolbar">
        <span>
          MTProto 原生多连接直连
          {status?.authorized && `（已登录${status.user_display ? `：${status.user_display}` : ""}）`}
        </span>
        <button
          type="button"
          className="input-button compact"
          disabled={disabled || busy}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "收起" : status?.authorized ? "展开直连" : "配置 / 登录"}
        </button>
      </div>
      {open && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
          {error && <small className="telegram-inline-error" role="alert">{error}</small>}
          {notice && <small role="status">{notice}</small>}
          {loadingStatus && !status ? (
            <small>正在检查 MTProto 会话状态…</small>
          ) : !status ? (
            <button type="button" className="input-button compact" disabled={busy} onClick={() => void refreshStatus()}>
              重试读取状态
            </button>
          ) : !status.configured ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <small>在 my.telegram.org 申请个人 API ID / API Hash，本机经 DPAPI 加密保存：</small>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="API ID（纯数字）"
                  value={apiId}
                  disabled={busy}
                  onChange={(e) => setApiId(e.target.value)}
                />
                <input
                  type="password"
                  placeholder="API Hash（32 位十六进制）"
                  value={apiHash}
                  disabled={busy}
                  onChange={(e) => setApiHash(e.target.value)}
                />
                <button
                  type="button"
                  className="input-button compact"
                  disabled={busy || !apiId.trim() || !apiHash.trim()}
                  onClick={() => void run(saveConfig)}
                >
                  加密保存
                </button>
              </div>
            </div>
          ) : !status.authorized ? (
            needsPassword ? (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <input
                  type="password"
                  placeholder={passwordHint ? `两步验证密码（提示：${passwordHint}）` : "输入两步验证密码"}
                  value={password}
                  disabled={busy}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="input-button compact"
                  disabled={busy || !password}
                  onClick={() => void run(submitPassword)}
                >
                  验证并登录
                </button>
                <button
                  type="button"
                  className="input-button compact"
                  disabled={busy}
                  onClick={() => { setNeedsPassword(false); setPassword(""); setError(""); }}
                >
                  返回重新登录
                </button>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button type="button" className="input-button compact" disabled={busy} onClick={() => void run(pollQr)}>
                    {qrUrl ? "刷新扫码状态" : "生成登录令牌"}
                  </button>
                  {qrUrl && (
                    <button
                      type="button"
                      className="input-button compact"
                      onClick={() => void navigator.clipboard?.writeText(qrUrl).then(() => setNotice("已复制 tg://login 链接")).catch(() => {})}
                    >
                      复制 tg://login
                    </button>
                  )}
                  <button
                    type="button"
                    className="input-button compact"
                    disabled={busy}
                    onClick={() => void run(async () => { await api.tgMtprotoLogout(true); setStatus(null); await refreshStatus(); })}
                  >
                    重设 API 配置
                  </button>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <input
                    type="tel"
                    placeholder="手机号（含区号，如 +86...）"
                    value={phone}
                    disabled={busy || codeSent}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                  {codeSent && (
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="验证码"
                      value={code}
                      disabled={busy}
                      onChange={(e) => setCode(e.target.value)}
                    />
                  )}
                  <button
                    type="button"
                    className="input-button compact"
                    disabled={busy || !phone.trim() || (codeSent && !code.trim())}
                    onClick={() => void run(submitPhoneCode)}
                  >
                    {codeSent ? "验证码登录" : "发送验证码"}
                  </button>
                </div>
              </div>
            )
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="input-button compact"
                  disabled={busy || !targetUrl}
                  onClick={() => void run(inspectCurrent)}
                >
                  用 MTProto 解析当前链接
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
                  onClick={() => void run(async () => {
                    await api.tgMtprotoLogout(false);
                    setItems([]);
                    setReviewKey("");
                    await refreshStatus();
                    setNotice("已退出 MTProto 会话。");
                  })}
                >
                  退出登录
                </button>
              </div>
              {items.length > 0 && (
                <>
                  <div className="telegram-list" aria-label="MTProto 附件列表">
                    {items.map((item) => (
                      <label className="telegram-row" key={item.id}>
                        <input
                          type="checkbox"
                          checked={selected.includes(item.id)}
                          disabled={busy}
                          onChange={(e) => setSelected((prev) =>
                            e.target.checked ? [...prev, item.id] : prev.filter((id) => id !== item.id)
                          )}
                        />
                        <span className="telegram-name" title={item.filename}>{item.filename}</span>
                        <small>{item.kind}{item.bytes > 0 ? ` · ${formatBytes(item.bytes)}` : ""}</small>
                      </label>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="input-button compact"
                    disabled={busy || !selected.length}
                    onClick={() => void run(downloadSelected)}
                  >
                    MTProto 极速下载已选 {selected.length} 项
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
