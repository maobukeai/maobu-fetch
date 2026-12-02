import { useMemo, useState } from "react";
import { Wifi } from "lucide-react";
import { call, message, type ProxyTestResult } from "./bridge";
import { validateProxyUrl } from "./model";
import { useSettingsText } from "./settings-text";
import { useTaskDetailText, type TaskDetailText } from "./task-detail-text";

export interface TaskProxyDraft {
  url: string;
  username: string;
  password: string;
  clearAuth: boolean;
}

export function taskProxyParams(draft: TaskProxyDraft, text: TaskDetailText) {
  const proxy_override = validateProxyUrl(draft.url, reason => text(`detail.proxy${reason}`));
  const username = draft.username.trim();
  if (!draft.clearAuth && draft.password && !username) throw new Error(text("detail.proxyUserRequired"));
  const proxy_auth = draft.clearAuth ? null : username ? { username, password: draft.password } : undefined;
  return { proxy_override, proxy_auth };
}

type ProbeOutcome = { result: ProxyTestResult } | { error: string };

export function TaskProxyTest({ id, draft, disabled }: { id: string; draft: TaskProxyDraft; disabled: boolean }) {
  const detailText = useTaskDetailText();
  const text = useSettingsText();
  const revision = useMemo(() => Symbol(), [draft]);
  const [testing, setTesting] = useState(false);
  const [probe, setProbe] = useState<{ revision: symbol; outcome: ProbeOutcome }>();
  const outcome = probe?.revision === revision ? probe.outcome : undefined;
  const result = outcome && "result" in outcome ? outcome.result : null;

  async function test() {
    if (testing || disabled) return;
    setProbe(undefined);
    setTesting(true);
    try {
      const result = await call<ProxyTestResult>("task_proxy_test", { id, ...taskProxyParams(draft, detailText) });
      setProbe({ revision, outcome: { result } });
    } catch (e) { setProbe({ revision, outcome: { error: message(e) } }); }
    finally { setTesting(false); }
  }

  const error = outcome && "error" in outcome ? outcome.error : result && !result.success ? result.error || text("timeout") : "";
  return <>
    <div className="tools"><button type="button" disabled={disabled || testing || !draft.url.trim()}
      onClick={() => void test()}><Wifi />{text(testing ? "testingProxy" : "testProxy")}</button></div>
    {error && <p className="error" role="alert">{text("proxyFailed", { error })}</p>}
    {result?.success && <p className="notice" role="status">
      {text("proxyConnected", { ms: result.latency_ms })}{result.exit_ip && text("proxyExit", { ip: result.exit_ip })}
    </p>}
  </>;
}
