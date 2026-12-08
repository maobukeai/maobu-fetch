import { useEffect, useMemo, useState } from "react";
import { Copy, KeyRound, QrCode, ShieldCheck, Zap } from "lucide-react";
import { encodeQrMatrix, qrToSvgPath } from "../../src/components/modals/lan-drop-qr";
import { call } from "./bridge";
import { TelegramMtprotoBatchSection } from "./TelegramMtprotoBatchSection";

interface MtprotoStatus {
  configured: boolean;
  config_source?: "user" | "builtin" | "none";
  authorized: boolean;
  user_display?: string;
  needs_password: boolean;
  password_hint?: string;
}

interface QrState {
  state: "pending" | "authorized" | "password_required";
  qr_url?: string;
  expires?: number;
  user_display?: string;
  password_hint?: string;
}

export function TelegramMtprotoPanel({
  targetUrl,
  busy,
  work,
  added,
  downloadOptions,
}: {
  targetUrl: string;
  busy: boolean;
  work: (op: () => Promise<void>) => Promise<void>;
  added: (count: number) => void;
  downloadOptions?: () => Record<string, unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<MtprotoStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState("");
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [loginMode, setLoginMode] = useState<"phone" | "qr">("phone");
  const [phone, setPhone] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");
  const [qrUrl, setQrUrl] = useState("");
  const [password, setPassword] = useState("");
  const [passwordHint, setPasswordHint] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [info, setInfo] = useState("");

  const qrSvg = useMemo(() => {
    if (!qrUrl) return null;
    try {
      return qrToSvgPath(encodeQrMatrix(qrUrl), 4);
    } catch {
      return null;
    }
  }, [qrUrl]);

  useEffect(() => {
    if (!open || !qrUrl || status?.authorized || needsPassword) return;
    let alive = true;
    let polling = false;
    const timer = window.setInterval(() => {
      if (!alive || polling) return;
      polling = true;
      void call<QrState>("tg_mtproto_qr_poll")
        .then(async res => {
          if (!alive) return;
          if (res.state === "authorized") {
            setQrUrl("");
            setNeedsPassword(false);
            await refreshStatus();
            setInfo("MTProto 授权登录成功，已启用独立多 TCP 连接池加速");
          } else if (res.state === "password_required") {
            setQrUrl("");
            setNeedsPassword(true);
            setPasswordHint(res.password_hint || "");
            setInfo("账号已开启两步验证，请输入云密码");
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

  useEffect(() => {
    let alive = true;
    setStatusLoading(true);
    setStatusError("");
    void call<MtprotoStatus>("tg_mtproto_status")
      .then(s => {
        if (!alive || !s) return;
        setStatus(s);
        setNeedsPassword(!!s.needs_password);
        setPasswordHint(s.password_hint || "");
      })
      .catch(e => {
        if (!alive) return;
        setStatusError(e instanceof Error ? e.message : String(e || "读取 MTProto 状态失败"));
      })
      .finally(() => {
        if (alive) setStatusLoading(false);
      });
    return () => { alive = false; };
  }, []);

  async function refreshStatus() {
    setStatusLoading(true);
    setStatusError("");
    try {
      const s = await call<MtprotoStatus>("tg_mtproto_status");
      setStatus(s);
      setNeedsPassword(!!s.needs_password);
      setPasswordHint(s.password_hint || "");
      return s;
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : String(e || "读取 MTProto 状态失败"));
      throw e;
    } finally {
      setStatusLoading(false);
    }
  }

  async function saveApi() {
    const parsed = Number.parseInt(apiId.trim(), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) throw new Error("请输入有效的正整数 API ID");
    const next = await call<MtprotoStatus>("tg_mtproto_configure", {
      api_id: parsed,
      api_hash: apiHash.trim(),
    });
    setStatus(next);
    setApiHash("");
    setInfo("API 配置已加密保存，请选择下方方式登录 Telegram");
  }

  async function requestCode() {
    await call("tg_mtproto_send_code", { phone: phone.trim() });
    setCodeSent(true);
    setInfo("验证码已发送到您的 Telegram 客户端或短信");
  }

  async function verifyCode() {
    const res = await call<QrState>("tg_mtproto_sign_in", { code: code.trim() });
    setCode("");
    if (res.state === "password_required") {
      setNeedsPassword(true);
      setPasswordHint(res.password_hint || "");
      setInfo("账号已开启两步验证，请输入云密码");
    } else {
      await refreshStatus();
      setInfo("MTProto 登录成功，可直接多连接极速下载");
    }
  }

  async function startOrPollQr() {
    const res = await call<QrState>(qrUrl ? "tg_mtproto_qr_poll" : "tg_mtproto_qr_start");
    if (res.state === "authorized") {
      setQrUrl("");
      await refreshStatus();
      setInfo("MTProto 授权登录成功");
    } else if (res.state === "password_required") {
      setQrUrl("");
      setNeedsPassword(true);
      setPasswordHint(res.password_hint || "");
      setInfo("账号已开启两步验证，请输入云密码");
    } else if (res.qr_url) {
      setQrUrl(res.qr_url);
      setInfo("请在已登录的 Telegram 客户端确认登录链接，然后点击下方「检查登录状态」");
    } else {
      setInfo("正在等待 Telegram 确认或切换数据中心，请稍后再次点击「检查授权登录状态」");
    }
  }

  async function verifyPassword() {
    await call<QrState>("tg_mtproto_password", { password });
    setPassword("");
    setNeedsPassword(false);
    await refreshStatus();
    setInfo("MTProto 登录成功");
  }

  async function doLogout(clearConfig = false) {
    await call("tg_mtproto_logout", { clear_config: clearConfig });
    setQrUrl("");
    setCodeSent(false);
    setNeedsPassword(false);
    setPassword("");
    await refreshStatus();
    setInfo(clearConfig ? "已清除 API 配置与本地会话" : "已退出并清除本地加密会话");
  }

  const authorized = !!status?.authorized;

  return (
    <div className="tgCard" style={{ marginTop: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 13 }}>
          <Zap size={14} aria-hidden="true" />
          MTProto 多连接极速直连
          {authorized && (
            <span style={{ fontSize: 11, fontWeight: 500, opacity: 0.78 }}>
              · {status?.user_display || "已登录"}
            </span>
          )}
        </span>
        <button type="button" className="miniBtn" disabled={busy} onClick={() => setOpen(v => !v)}>
          {open ? "收起" : authorized ? "极速解析" : "配置 / 登录"}
        </button>
      </div>

      {open && (
        <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
          {info && <p className="notice" style={{ margin: 0, fontSize: 12 }}>{info}</p>}
          {statusError && <p role="alert" className="error" style={{ margin: 0, fontSize: 12 }}>{statusError}</p>}

          {statusLoading && !status ? (
            <small style={{ opacity: 0.78 }}>正在读取 MTProto 会话状态…</small>
          ) : !status ? (
            <button type="button" className="miniBtn" disabled={busy} onClick={() => void work(async () => { await refreshStatus(); })}>
              重试读取 MTProto 状态
            </button>
          ) : !status.configured ? (
            <>
              <small style={{ opacity: 0.78, lineHeight: 1.45 }}>
                纯 Rust 原生 MTProto（独立多 TCP 连接池并发 512KB 分块、过期引用自动续期、断点续传、支持 2GB+ 大文件与私有群）。密钥经系统 Keystore 加密，绝不明文保存。请先在 my.telegram.org 申请个人 API ID 与 API Hash：
              </small>
              <input
                type="number"
                inputMode="numeric"
                placeholder="API ID（正整数）"
                disabled={busy}
                value={apiId}
                onChange={e => setApiId(e.target.value)}
              />
              <input
                type="password"
                placeholder="API Hash（32 位十六进制）"
                disabled={busy}
                value={apiHash}
                onChange={e => setApiHash(e.target.value)}
              />
              <button type="button" className="primary full" disabled={busy || !apiId.trim() || !apiHash.trim()} onClick={() => void work(saveApi)}>
                <KeyRound size={14} aria-hidden="true" />
                加密保存 API 配置
              </button>
            </>
          ) : !authorized ? (
            <>
              {needsPassword ? (
                <>
                  <small style={{ opacity: 0.8 }}>
                    请输入 Telegram 两步验证密码{passwordHint ? `（提示：${passwordHint}）` : ""}
                  </small>
                  <input
                    type="password"
                    placeholder="两步验证密码"
                    disabled={busy}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                  />
                  <button type="button" className="primary full" disabled={busy || !password} onClick={() => void work(verifyPassword)}>
                    <ShieldCheck size={14} aria-hidden="true" />
                    验证密码并登录
                  </button>
                  <button
                    type="button"
                    className="miniBtn"
                    disabled={busy}
                    onClick={() => {
                      setNeedsPassword(false);
                      setPassword("");
                      setCodeSent(false);
                      setQrUrl("");
                      setInfo("已返回登录步骤，请重新获取验证码或登录令牌");
                    }}
                  >
                    返回重新登录
                  </button>
                </>
              ) : (
                <>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button type="button" className={"miniBtn" + (loginMode === "phone" ? " primary" : "")} disabled={busy} onClick={() => setLoginMode("phone")}>
                      手机号验证码
                    </button>
                    <button type="button" className={"miniBtn" + (loginMode === "qr" ? " primary" : "")} disabled={busy} onClick={() => setLoginMode("qr")}>
                      <QrCode size={12} aria-hidden="true" />
                      扫码 / 授权链接
                    </button>
                    {status.config_source !== "builtin" && (
                      <button type="button" className="miniBtn" disabled={busy} onClick={() => void work(() => doLogout(true))}>
                        重设 API 配置
                      </button>
                    )}
                  </div>

                  {loginMode === "phone" ? (
                    <>
                      <input
                        type="tel"
                        placeholder="手机号（带区号，如 +8613800138000）"
                        disabled={busy}
                        value={phone}
                        onChange={e => setPhone(e.target.value)}
                      />
                      <button type="button" className="miniBtn" disabled={busy || !phone.trim()} onClick={() => void work(requestCode)}>
                        {codeSent ? "重新发送验证码" : "发送登录验证码"}
                      </button>
                      {codeSent && (
                        <>
                          <input
                            type="text"
                            inputMode="numeric"
                            placeholder="输入 Telegram 收到的验证码"
                            disabled={busy}
                            value={code}
                            onChange={e => setCode(e.target.value)}
                          />
                          <button type="button" className="primary full" disabled={busy || !code.trim()} onClick={() => void work(verifyCode)}>
                            登录 Telegram
                          </button>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <button type="button" className="primary full" disabled={busy} onClick={() => void work(startOrPollQr)}>
                        <QrCode size={14} aria-hidden="true" />
                        {qrUrl ? "刷新二维码 / 检查状态" : "生成离线登录二维码"}
                      </button>
                      {qrUrl && (
                        <>
                          {qrSvg && (
                            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, padding: 10, borderRadius: 10, background: "rgba(255,255,255,0.04)", border: "1px solid var(--border)" }}>
                              <svg
                                width={156}
                                height={156}
                                viewBox={`0 0 ${qrSvg.viewBox} ${qrSvg.viewBox}`}
                                role="img"
                                aria-label="Telegram 登录二维码"
                                style={{ borderRadius: 6 }}
                              >
                                <rect width={qrSvg.viewBox} height={qrSvg.viewBox} fill="#ffffff" />
                                <path d={qrSvg.path} fill="#000000" />
                              </svg>
                              <small style={{ opacity: 0.78, textAlign: "center" }}>
                                用另一台已登录 Telegram 的设备扫码，或复制下方链接确认（每 2.5 秒自动检测）
                              </small>
                            </div>
                          )}
                          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                            <code style={{ flex: 1, fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {qrUrl}
                            </code>
                            <button
                              type="button"
                              className="miniBtn"
                              onClick={() => void call("copy_text", { label: "Telegram Login", text: qrUrl })
                                .then(() => setInfo("已复制 tg://login 登录链接"))
                                .catch(() => setInfo("复制失败，请长按上方链接手动复制"))}
                            >
                              <Copy size={12} aria-hidden="true" />
                              复制
                            </button>
                          </div>
                        </>
                      )}
                    </>
                  )}
                </>
              )}
            </>
          ) : (
            <TelegramMtprotoBatchSection
              targetUrl={targetUrl}
              busy={busy}
              work={work}
              added={added}
              downloadOptions={downloadOptions}
              onLogout={() => doLogout(false)}
              onInfo={setInfo}
            />
          )}
        </div>
      )}
    </div>
  );
}
