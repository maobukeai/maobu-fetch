import type { DownloadTask } from "./bridge";

export type TaskMediaFile = DownloadTask & { fileRelative?: string; completed_bt_files?: readonly string[] };

export function taskMediaFile(task: DownloadTask, relative: string, size?: number): TaskMediaFile {
  return {
    ...task,
    fileRelative: relative,
    file_name: relative.split(/[\\/]/).pop() || relative,
    total_bytes: size ?? 0,
    downloaded_bytes: size ?? 0,
  };
}

export function singleTaskMediaFile(task: TaskMediaFile): TaskMediaFile | undefined {
  if (task.task_kind !== "bt" || task.fileRelative) return task;
  const files = task.completed_bt_files;
  if (files?.length === 1) return taskMediaFile(task, files[0]);
}

export function taskMediaFiles(task: TaskMediaFile): TaskMediaFile[] {
  if (task.task_kind !== "bt" || task.fileRelative) return [task];
  return (task.completed_bt_files ?? []).map(relative => taskMediaFile(task, relative));
}

export function taskFileArgs(task: Pick<TaskMediaFile, "id" | "fileRelative">) {
  return { id: task.id, relative: task.fileRelative };
}

export function taskMediaKey(id: string, relative?: string): string {
  return relative ? JSON.stringify([id, relative]) : id;
}

export function mediaFileFolder(relative?: string): string {
  if (!relative) return "";
  const slash = Math.max(relative.lastIndexOf("/"), relative.lastIndexOf("\\"));
  return slash > 0 ? relative.slice(0, slash) : "";
}
