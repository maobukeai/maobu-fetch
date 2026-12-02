import { call } from "./bridge";
import { settingsText } from "./settings-text";

export interface TaskListCounts {
  task_count: number;
  skipped_tasks: number;
  media_task_count: number;
  magnet_task_count: number;
}

export async function saveTaskListJson(taskIds?: string[]): Promise<string | undefined> {
  if (taskIds?.length === 0) return;
  const result = await call<TaskListCounts & { json: string }>("task_list_export", taskIds ? { task_ids: taskIds } : undefined);
  const skipped = result.skipped_tasks > 0 ? settingsText("skippedInline", { count: result.skipped_tasks }) : "";
  if (result.task_count === 0) return settingsText("nothingToExport", { skipped });

  const saved = await call<{ saved: boolean } | null>("export_json_file", {
    filename: `maobu-tasks-${new Date().toISOString().slice(0, 10)}.json`, content: result.json,
  });
  if (saved?.saved) return settingsText("taskListExported", { count: result.task_count, skipped });
}
