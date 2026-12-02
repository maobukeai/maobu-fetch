import { useEffect, useState } from "react";
import { api } from "../../api";
import type { PairingInfo, ToolStatus } from "../../types";

export function useSettingsServices(section: string, notify: (text: string, kind: "error") => void) {
  const [pair, setPair] = useState<PairingInfo>();
  const [tools, setTools] = useState<ToolStatus>();
  const [serviceError, setServiceError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let disposed = false;
    let receivedEvent = false;
    let stop: (() => void) | undefined;
    setServiceError("");
    if (section === "browser") {
      setPair(undefined);
      void api.pairing().then(info => {
        if (!disposed) setPair(info);
      }).catch(() => { if (!disposed) setServiceError("无法读取配对状态"); });
    } else if (section === "media") {
      setTools(undefined);
      void (async () => {
        try {
          const unsubscribe = await api.subscribeMediaTools(status => {
            if (disposed) return;
            receivedEvent = true;
            setServiceError("");
            setTools(status);
          });
          if (disposed) { unsubscribe?.(); return; }
          stop = unsubscribe;
        } catch {
          if (disposed) return;
          notify("无法接收媒体组件进度，请重新进入媒体设置", "error");
        }
        try {
          const status = await api.toolStatus();
          if (!disposed && !receivedEvent) setTools(status);
        } catch {
          if (!disposed && !receivedEvent) setServiceError("无法读取媒体组件状态");
        }
      })();
    }
    return () => { disposed = true; stop?.(); };
  }, [section, attempt, notify]);
  return { pair, setPair, tools, setTools, serviceError, retryService: () => setAttempt(n => n + 1) };
}
