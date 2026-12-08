import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { encodeQrMatrix, qrToSvgPath } from "./lan-drop-qr";
import { TelegramMtprotoBatchSection } from "./TelegramMtprotoBatchSection";

interface MtprotoStatus {
  configured: boolean;
  config_source?: "user" | "builtin" | "none";
  authorized: boolean;
  user_display?: string;
  needs_password: boolean;
  password_hint?: string;
}

/** Desktop panel wiring pure-Rust grammers MTProto login (QR / phone / local tdata import) and multi-TCP batch downloads. */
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
  const [tdataFound, setTdataFound] = useState(false);
  const [tdataDir, setTdataDir] = useState("");
  const [tdataPasscode, setTdataPasscode] = useState("");
  const [showTdata, setShowTdata] = useState(false);

  const qrSvg = useMemo(() => {
    if (!qrUrl) return null;
    try {
      return qrToSvgPath(encodeQrMatrix(qrUrl), 4);
    } catch {
      return null;
    }
  }, [qrUrl]);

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

  useEffect(() => {
    if (!open || !status?.configured || status.authorized) return;
    let alive = true;
    void api.tgMtprotoDetectTdata()
      .then((res) => {
        if (!alive) return;
        setTdataFound(res.found);
        if (res.default_path && !tdataDir) {
          setTdataDir(res.default_path);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [open, status?.configured, status?.authorized]);

  useEffect(() => {
    if (!open || !qrUrl || status?.authorized || needsPassword) return;
    let alive = true;
    let polling = false;
    const timer = window.setInterval(() => {
      if (!alive || polling) return;
      polling = true;
      void api.tgMtprotoQrPoll()
        .then(async (res) => {
          if (!alive) return;
          if (res.state === "authorized") {
            setQrUrl("");
            setNeedsPassword(false);
            await refreshStatus();
            setNotice("扫码登录成功，已启用独立多 TCP 连接池加速。");
          } else if (res.state === "password_required") {
            setQrUrl("");
            setNeedsPassword(true);
            setPasswordHint(res.password_hint || "");
          } else if (res.qr_url && res.qr_url !== qrUrl) {
            setQrUrl(res.qr_url);
          }
        })
        .catch(() => {})
        .finally(() => { polling = false; });
    }, 2500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [open, qrUrl, status?.authorized, needsPassword]);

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
    setNotice("API 配置已通过 Windows DPAPI 加密保存，现在可直接扫码、验证码或导入本机 Telegram Desktop 会话登录。");
  }

  async function pollQr() {
    const res = await (qrUrl ? api.tgMtprotoQrPoll() : api.tgMtprotoQrStart());
    if (res.state === "authorized") {
      setQrUrl("");
      setNeedsPassword(false);
      await refreshStatus();
      setNotice("扫码登录成功，已启用独立多 TCP 连接池加速。");
    } else if (res.state === "password_required") {
      setQrUrl("");
      setNeedsPassword(true);
      setPasswordHint(res.password_hint || "");
    } else if (res.qr_url) {
      setQrUrl(res.qr_url);
      setNotice("请用手机 Telegram「设置 → 设备 → 连接桌面设备」扫描下方二维码，系统将自动检测登录状态。");
    } else {
      setNotice("等待 Telegram 确认登录中，系统每 2.5 秒自动轮询。");
    }
  }

  async function importTdata() {
    const next = await api.tgMtprotoImportTdata(
      tdataDir.trim() || undefined,
      tdataPasscode || undefined
    );
    setTdataPasscode("");
    setStatus(next);
    setShowTdata(false);
    setNotice("已安全导入本机 Telegram Desktop 会话（经 Windows DPAPI 加密存储），可直接多连接加速下载。");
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
                    {qrUrl ? "刷新二维码" : "生成登录二维码"}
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
                    onClick={() => setShowTdata((v) => !v)}
                  >
                    {showTdata ? "收起桌面导入" : tdataFound ? "导入本机 Telegram Desktop（已检测）" : "导入本地 tdata 目录"}
                  </button>
                  {status.config_source !== "builtin" && (
                    <button
                      type="button"
                      className="input-button compact"
                      disabled={busy}
                      onClick={() => void run(async () => { await api.tgMtprotoLogout(true); setQrUrl(""); setStatus(null); await refreshStatus(); })}
                    >
                      重设 API 配置
                    </button>
                  )}
                </div>
                {qrSvg && (
                  <div style={{ display: "flex", gap: 10, alignItems: "center", padding: 8, borderRadius: 6, border: "1px solid var(--border)", background: "var(--surface-2, rgba(128,128,128,0.06))" }}>
                    <svg
                      width={132}
                      height={132}
                      viewBox={`0 0 ${qrSvg.viewBox} ${qrSvg.viewBox}`}
                      role="img"
                      aria-label="Telegram 登录二维码"
                      style={{ flexShrink: 0, borderRadius: 4, border: "1px solid rgba(0,0,0,0.08)" }}
                    >
                      <rect width={qrSvg.viewBox} height={qrSvg.viewBox} fill="#ffffff" />
                      <path d={qrSvg.path} fill="#000000" />
                    </svg>
                    <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                      <strong>手机 Telegram 扫码直连</strong>
                      <small>打开手机 Telegram → 设置 → 设备 → 连接桌面设备，扫描左侧二维码。</small>
                      <small style={{ opacity: 0.78 }}>二维码纯本地离线生成，每 2.5 秒自动检测确认状态，登录成功后自动启用多 TCP 连接池加速。</small>
                    </div>
                  </div>
                )}
                {showTdata && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: 8, borderRadius: 6, border: "1px solid var(--border)" }}>
                    <small>仅在你主动点击导入时读取本机 Telegram Desktop 的 tdata 会话，读取后通过 Windows DPAPI 加密存入猫步：</small>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <input
                        type="text"
                        style={{ flex: 1, minWidth: 200 }}
                        placeholder="Telegram Desktop 的 tdata 目录路径（留空则读取默认路径）"
                        value={tdataDir}
                        disabled={busy}
                        onChange={(e) => setTdataDir(e.target.value)}
                      />
                      <input
                        type="password"
                        style={{ width: 150 }}
                        placeholder="本地锁屏密码（无则留空）"
                        value={tdataPasscode}
                        disabled={busy}
                        onChange={(e) => setTdataPasscode(e.target.value)}
                      />
                      <button
                        type="button"
                        className="input-button compact"
                        disabled={busy}
                        onClick={() => void run(importTdata)}
                      >
                        确认导入会话
                      </button>
                    </div>
                  </div>
                )}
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
            <TelegramMtprotoBatchSection
              targetUrl={targetUrl}
              busy={busy}
              run={run}
              onLogout={async () => {
                await api.tgMtprotoLogout(false);
                await refreshStatus();
                setNotice("已退出 MTProto 会话。");
              }}
              onNotice={setNotice}
              onDownloaded={onDownloaded}
            />
          )}
        </div>
      )}
    </div>
  );
}
