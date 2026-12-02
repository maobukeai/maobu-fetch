import { useEffect, useRef, useState } from "react";
import { api, type TelegramWebCaptureStatus } from "../../api";

export function useTelegramWebCapture() {
  const [capture, setCapture] = useState<TelegramWebCaptureStatus>();
  const active = useRef<string | undefined>(undefined);
  const listener = useRef<(() => void) | undefined>(undefined);
  const alive = useRef(false);
  const observed = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      listener.current?.();
      const id = active.current;
      if (id) void api.telegramWebClose(id).catch(() => undefined);
    };
  }, []);

  async function discard() {
    const id = active.current;
    if (id) await api.telegramWebClose(id);
    active.current = undefined;
    listener.current?.();
    listener.current = undefined;
    setCapture(undefined);
  }

  async function begin(url: string) {
    await discard();
    const id = await api.telegramWebOpen(url);
    if (!alive.current) { await api.telegramWebClose(id); return; }
    active.current = id;
    try {
      const stop = await api.subscribeTelegramWeb(value => {
        if (alive.current && value.session_id === active.current) {
          observed.current += 1;
          setCapture(value);
        }
      });
      if (!alive.current) { stop(); return; }
      listener.current = stop;
      const prior = observed.current;
      const first = await api.telegramWebStatus(id);
      if (alive.current && active.current === id && observed.current === prior) setCapture(first);
    } catch (error) {
      await discard();
      throw error;
    }
  }

  async function accept() {
    if (capture?.phase !== "ready") throw new Error("请等待 Telegram 网页完成下载");
    const task = await api.telegramWebAccept(capture.session_id);
    await discard();
    return task;
  }

  return { capture, begin, discard, accept };
}
