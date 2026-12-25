import { useSettingsText } from "../settings-text";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Download, ListChecks, Upload } from "lucide-react";
import { call, message } from "../bridge";
import { Sheet } from "../Sheet";
import { saveTaskListJson, type TaskListCounts } from "../task-list-files";

interface TaskListFile {
  name: string;
  content: string;
}

export function TaskListSettings({ onNotify, onReview, backRef, defaultOpen = false }: {
  onNotify: (message: string) => void;
  onReview?: () => void;
  backRef?: RefObject<(() => boolean) | null>;
  defaultOpen?: boolean;
}) {
  const text = useSettingsText();
  const [review, setReview] = useState<{ file: TaskListFile; counts: TaskListCounts }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);

  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(message(failure));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const cancel = useCallback(() => {
    setReview(undefined);
    setError("");
  }, []);
  const reviewOpen = Boolean(review);
  useEffect(() => {
    if (!backRef || !reviewOpen) return;
    const back = () => {
      if (!running.current) cancel();
      return true;
    };
    backRef.current = back;
    return () => { if (backRef.current === back) backRef.current = null; };
  }, [backRef, cancel, reviewOpen]);

  const exportTasks = () => void run(async () => {
    const notice = await saveTaskListJson();
    if (notice) onNotify(notice);
  });

  const selectFile = () => void run(async () => {
    const file = await call<TaskListFile | null>("pick_json_file");
    if (!file) return;
    onReview?.();
    const counts = await call<TaskListCounts>("task_list_import_preview", { json: file.content });
    setReview({ file, counts });
  });

  const importTasks = () => void run(async () => {
    if (!review || review.counts.task_count <= 0) return;
    const result = await call<{ tasks_imported: number; tasks_skipped: number; tasks_failed?: number }>("task_list_import", {
      json: review.file.content,
    });
    setReview(undefined);
    const skipped = result.tasks_skipped > 0 ? text("skippedInline", { count: result.tasks_skipped }) : "";
    const failed = result.tasks_failed ? text("failedInline", { count: result.tasks_failed }) : "";
    onNotify(text("taskListImported", { count: result.tasks_imported, skipped, failed }));
  });

  return <div className="settingsHubGroup">
    <div className="settingsCardHead settingsBtGroupHead">
      <h3 className="settingsHubGroupLabel">{text("taskListGroupLabel")}</h3>
      <span className="settingsStateBadge tone-muted">{text("summaryTaskList")}</span>
    </div>
    <details className="settingsFold settingsFlatHeaderFold" aria-busy={busy} open={defaultOpen || undefined} data-focus-target="taskList">
      <summary data-summary={text("summaryTaskList")}><ListChecks size={14} aria-hidden="true" /><span>{text("taskList")}</span></summary>
      <div className="settingsCard settingsFlatCard settingsDataCard">
        <div className="settingsDataBtnRow">
          <button type="button" disabled={busy} aria-label={text("exportTaskList")} onClick={exportTasks}>
            <Download size={14} aria-hidden="true" /><span>{text("taskListExportShort")}</span>
          </button>
          <button type="button" disabled={busy} aria-label={text("chooseTaskList")} onClick={selectFile}>
            <Upload size={14} aria-hidden="true" /><span>{text("taskListImportShort")}</span>
          </button>
        </div>
        {error && !review && <p className="error" role="alert">{error}</p>}
      </div>
      <p className="settingsGroupFooterNote">{text("taskListHint")}</p>
      {review && <Sheet title={text("previewTaskList")} subtitle={review.file.name} close={cancel} closeLabel={text("close")} dismissible={!busy}
        className="taskListImportSheet" footer={<div className="tools">
          <button type="button" disabled={busy} onClick={cancel}>{text("cancel")}</button>
          <button type="button" className="primary" disabled={busy || review.counts.task_count <= 0} onClick={importTasks}>
            {text(busy ? "importing" : "confirmImportTasks")}
          </button>
        </div>}>
        <dl className="facts">
          <div><dt>{text("eligibleTasks")}</dt><dd>{text("completedCount", { count: review.counts.task_count })}</dd></div>
          <div><dt>{text("skippedTasks")}</dt><dd>{text("completedCount", { count: review.counts.skipped_tasks })}</dd></div>
        </dl>
        {review.counts.media_task_count > 0 && <p className="mutedSmall">{text("countMediaTasks", { count: review.counts.media_task_count })}</p>}
        {review.counts.magnet_task_count > 0 && <p className="mutedSmall">{text("countMagnetTasks", { count: review.counts.magnet_task_count })}</p>}
        {review.counts.task_count > 0
          ? <p className="muted">{text("importedPaused")}</p>
          : <p className="muted" role="status">{text("nothingToImport")}</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </Sheet>}
    </details>
  </div>;
}
