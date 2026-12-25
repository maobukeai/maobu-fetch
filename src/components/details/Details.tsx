import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Film, Info, Terminal, X } from "lucide-react";
import { api } from "../../api";
import { t, useLocale } from "../../i18n";
import type { DownloadTask, PrecheckResult, TaskStatus } from "../../types";
import { BtDetailsPanel } from "../BtDetailsPanel";
import { DiagnosisPanel } from "../DiagnosisPanel";
import { PrecheckPanel } from "../PrecheckPanel";
import { canRefreshTaskUrl } from "../modals/light-modals-model";
import { useHttpDownloadPreview } from "../player/http-download-preview";
import { DetailsConnectionsTab } from "./DetailsConnectionsTab";
import { DetailsInfoTab } from "./DetailsInfoTab";
import { SpeedHistoryCard } from "./SpeedHistoryCard";
import {
  type DetailsTabKey,
  type DetailsTabSlideDirection,
  getTabSlideDirection,
} from "./details-motion";
import { buildSafeCurlCommand, canCopyAsCurl } from "./task-checksum-model";

const DETAILS_TAB_ORDER: DetailsTabKey[] = [
  "info",
  "diagnosis",
  "precheck",
  "connections",
];

const DIAGNOSIS_TAB_STATUSES: TaskStatus[] = [
  "failed",
  "interrupted",
  "remote-changed",
  "paused-by-low-disk",
];

const SPEED_HISTORY_MAX = 300;

export function Details({
  task,
  onClose,
  notify,
  selectedCount,
  onOpenProxySettings,
  onOpenYouTubeModal,
  onOpenRefreshUrl,
  onTagsChanged,
  onSendToPhone,
}: {
  task?: DownloadTask;
  onClose: () => void;
  notify: (text: string, kind?: "ok" | "error") => void;
  selectedCount: number;
  onOpenProxySettings?: () => void;
  onOpenYouTubeModal?: () => void;
  onOpenRefreshUrl?: (task: DownloadTask) => void;
  onTagsChanged?: () => void;
  onSendToPhone?: (task: DownloadTask) => void;
}) {
  useLocale();
  const [showMore, setShowMore] = useState(false);
  const [tab, setTab] = useState<DetailsTabKey>("info");
  const [slideDir, setSlideDir] = useState<DetailsTabSlideDirection>("none");
  const prevTabRef = useRef<DetailsTabKey>("info");
  const [precheck, setPrecheck] = useState<{
    loading: boolean;
    result?: PrecheckResult;
    error?: string;
  }>({ loading: false });

  const taskId = task?.id;
  const taskStatus = task?.status;
  const previewAvailable = useHttpDownloadPreview(selectedCount <= 1 ? task : undefined);

  const activeRequestRef = useRef<string | null>(null);

  const selectTab = (nextTab: DetailsTabKey) => {
    setSlideDir(getTabSlideDirection(prevTabRef.current, nextTab));
    prevTabRef.current = nextTab;
    setTab(nextTab);
  };

  useEffect(() => {
    activeRequestRef.current = null;
    setPrecheck({ loading: false });
    setShowMore(false);
    const initialTab: DetailsTabKey =
      taskStatus && DIAGNOSIS_TAB_STATUSES.includes(taskStatus)
        ? "diagnosis"
        : "info";
    setSlideDir("none");
    prevTabRef.current = initialTab;
    setTab(initialTab);
  }, [taskId]);

  useEffect(() => {
    if (taskId === undefined) return;
    activeRequestRef.current = null;
    setPrecheck({ loading: false });
    if (taskStatus && DIAGNOSIS_TAB_STATUSES.includes(taskStatus)) {
      selectTab("diagnosis");
    }
  }, [taskStatus]);

  const runPrecheck = async () => {
    if (!task) return;
    const reqId = Math.random().toString(36).slice(2);
    activeRequestRef.current = reqId;
    setPrecheck({ loading: true });

    try {
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("前端预检等待超时（20 秒），请重试或检查网络")),
          20_000
        )
      );
      const result = await Promise.race([
        api.precheck({
          url: task.url,
          target_directory: task.destination,
          suggested_filename: task.file_name,
          headers:
            Object.keys(task.headers || {}).length > 0 ? task.headers : undefined,
          proxy_override: task.proxy_override,
          proxy_auth: task.proxy_auth,
        }),
        timeoutPromise,
      ]);
      if (activeRequestRef.current === reqId) {
        setPrecheck({ loading: false, result });
      }
    } catch (err) {
      if (activeRequestRef.current === reqId) {
        setPrecheck({ loading: false, error: String(err) });
      }
    }
  };

  useEffect(() => {
    if (
      tab === "precheck" &&
      task &&
      !precheck.result &&
      !precheck.loading &&
      !precheck.error
    ) {
      void runPrecheck();
    }
  }, [tab, taskId, precheck.loading, precheck.result, precheck.error]);

  const [speedHistory, setSpeedHistory] = useState<number[]>([]);
  const latestSpeedRef = useRef(0);
  const activeTaskIdRef = useRef<string | undefined>(undefined);
  const isTaskDownloading = task?.status === "downloading";
  useEffect(() => {
    latestSpeedRef.current = task?.speed ?? 0;
  }, [task?.speed]);
  useEffect(() => {
    activeTaskIdRef.current = taskId;
    setSpeedHistory([]);
  }, [taskId]);
  useEffect(() => {
    // 仅在选中任务处于下载中且页面可见时采样速率曲线，空闲/已完成/后台隐藏零定时重渲染。
    if (!taskId || !isTaskDownloading) return;
    let timer: number | undefined;
    const start = () => {
      if (timer !== undefined || document.hidden) return;
      timer = window.setInterval(() => {
        if (activeTaskIdRef.current === undefined || document.hidden) return;
        setSpeedHistory((prev) => {
          const next =
            prev.length >= SPEED_HISTORY_MAX
              ? prev.slice(prev.length - SPEED_HISTORY_MAX + 1)
              : prev.slice();
          next.push(latestSpeedRef.current);
          return next;
        });
      }, 1000);
    };
    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [taskId, isTaskDownloading]);

  if (!task) {
    return (
      <aside className="details-pane">
        <div className="details-header">
          <h2>{t("details.title")}</h2>
          <button onClick={onClose} title={t("common.close")}>
            <X size={14} />
          </button>
        </div>
        <div className="details-scroll details-empty-state">
          <Info size={32} strokeWidth={1.5} className="details-empty-icon" />
          {selectedCount > 1 ? (
            <>
              <h3>{t("details.selectedCount", { count: selectedCount })}</h3>
              <p>{t("details.selectedCountDesc")}</p>
            </>
          ) : (
            <>
              <h3>{t("details.notSelected")}</h3>
              <p>{t("details.notSelectedDesc")}</p>
            </>
          )}
        </div>
      </aside>
    );
  }

  const action = async (value: string) => {
    try {
      await api.action(task.id, value);
    } catch (error) {
      notify(String(error), "error");
    }
  };

  const handleTabsKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = DETAILS_TAB_ORDER.indexOf(tab);
    if (idx < 0) return;
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % DETAILS_TAB_ORDER.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + DETAILS_TAB_ORDER.length) % DETAILS_TAB_ORDER.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = DETAILS_TAB_ORDER.length - 1;
    if (nextIdx < 0) return;
    e.preventDefault();
    const nextTab = DETAILS_TAB_ORDER[nextIdx];
    selectTab(nextTab);
    const tabs = e.currentTarget.querySelectorAll<HTMLButtonElement>(
      'button[role="tab"]'
    );
    tabs[nextIdx]?.focus();
  };

  const canCopyCurl = canCopyAsCurl(task);
  const handleHeaderCopyCurl = () => {
    const cmd = buildSafeCurlCommand(task.url, task.headers);
    if (!cmd) return;
    void navigator.clipboard
      .writeText(cmd)
      .then(() => notify("已复制 cURL 命令（已剔除敏感凭据）"))
      .catch((error) => notify(String(error), "error"));
  };

  return (
    <aside className="details-pane">
      <div className="details-header">
        <h2>
          {task.file_name}
          {selectedCount > 1 && (
            <span
              style={{
                fontSize: "11px",
                fontWeight: 400,
                color: "var(--subtle)",
                marginLeft: "8px",
              }}
            >
              ({t("details.selectedCount", { count: selectedCount })})
            </span>
          )}
        </h2>
        <div className="details-header-actions">
          {canCopyCurl && (
            <button
              type="button"
              title="复制为 cURL（不含敏感凭据）"
              aria-label="复制为 cURL（不含敏感凭据）"
              onClick={handleHeaderCopyCurl}
            >
              <Terminal size={13} />
            </button>
          )}
          {previewAvailable && <button type="button" title={t("contextMenu.streamPlay")}
            aria-label={t("contextMenu.streamPlay")}
            onClick={() => void api.openHttpDownloadPreview(task.id).catch(error => notify(String(error), "error"))}>
            <Film size={14} />
          </button>}
          <button type="button" onClick={onClose} title={t("common.close")} aria-label={t("common.close")}>
            <X size={14} />
          </button>
        </div>
      </div>
      <div
        className="details-tabs"
        role="tablist"
        aria-label={t("details.title")}
        onKeyDown={handleTabsKeyDown}
      >
        <button
          role="tab"
          aria-selected={tab === "info"}
          className={tab === "info" ? "active" : ""}
          onClick={() => selectTab("info")}
        >
          {t("details.tabInfo")}
        </button>
        <button
          role="tab"
          aria-selected={tab === "diagnosis"}
          className={tab === "diagnosis" ? "active" : ""}
          onClick={() => selectTab("diagnosis")}
        >
          {t("details.tabDiagnosis")}
        </button>
        <button
          role="tab"
          aria-selected={tab === "precheck"}
          className={tab === "precheck" ? "active" : ""}
          onClick={() => selectTab("precheck")}
        >
          {t("details.tabPrecheck")}
        </button>
        <button
          role="tab"
          aria-selected={tab === "connections"}
          className={tab === "connections" ? "active" : ""}
          onClick={() => selectTab("connections")}
        >
          {t("details.tabConnections")}
        </button>
      </div>
      <div className="details-scroll">
        <div
          key={`${task.id}-${tab}`}
          className="details-tab-panel"
          data-slide-dir={slideDir}
        >
          {tab === "info" && (
            <>
              <section className="details-section-group">
                <div className="details-eyebrow">{t("details.sectionTelemetry")}</div>
                <SpeedHistoryCard samples={speedHistory} />
              </section>
              <DetailsInfoTab
                task={task}
                showMore={showMore}
                onToggleMore={() => setShowMore((v) => !v)}
                notify={notify}
                action={action}
                onTagsChanged={onTagsChanged}
                onSendToPhone={onSendToPhone}
              />
            </>
          )}
          {tab === "diagnosis" && (
            <DiagnosisPanel
              taskId={task.id}
              status={task.status}
              notify={notify}
              onOpenProxySettings={onOpenProxySettings}
              onOpenYouTubeModal={onOpenYouTubeModal}
              onOpenRefreshUrl={canRefreshTaskUrl(task) && onOpenRefreshUrl
                ? () => onOpenRefreshUrl(task)
                : undefined}
              onTaskChanged={() => {}}
            />
          )}
          {tab === "precheck" && (
            <PrecheckPanel
              result={precheck.result}
              loading={precheck.loading}
              error={precheck.error}
              onRefresh={() => void runPrecheck()}
              compact
            />
          )}
          {tab === "connections" &&
            (task.task_kind === "bt" ? (
              <BtDetailsPanel task={task} notify={notify} />
            ) : (
              <DetailsConnectionsTab task={task} />
            ))}
        </div>
      </div>
    </aside>
  );
}
