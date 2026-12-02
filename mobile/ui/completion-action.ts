export type MobileCompletionAction = "none" | "open" | "export";

export const MOBILE_COMPLETION_OPTIONS = [
  { value: "none", label: "无操作" },
  { value: "open", label: "前台预览音视频和图片" },
  { value: "export", label: "导出到目录" },
] as const satisfies readonly { value: MobileCompletionAction; label: string }[];

export function normalizeMobileCompletionAction(action: unknown): MobileCompletionAction {
  return action === "open" || action === "export" ? action : "none";
}
