import { TASK_PRIORITY_PRESETS } from "../../src/priority";
import { Sheet } from "./Sheet";
import { useWorkspaceText } from "./workspace-text";

export type QueuePriorityAction = { action: "raise" | "lower" | "tail" } | { action: "set"; priority: number };

const priorityActions = [
  { label: "raisePriority", value: { action: "raise" } },
  { label: "lowerPriority", value: { action: "lower" } },
  { label: "highPriority", value: { action: "set", priority: TASK_PRIORITY_PRESETS.high } },
  { label: "normalPriority", value: { action: "set", priority: TASK_PRIORITY_PRESETS.normal } },
  { label: "lowPriority", value: { action: "set", priority: TASK_PRIORITY_PRESETS.low } },
  { label: "moveToTail", value: { action: "tail" } },
] as const satisfies ReadonlyArray<{ label: string; value: QueuePriorityAction }>;

export function QueuePrioritySheet({ count, working, close, onSelect }: {
  count: number;
  working: boolean;
  close: () => void;
  onSelect: (value: QueuePriorityAction) => void;
}) {
  const t = useWorkspaceText();
  return <Sheet title={t("batchPriority")} subtitle={t("selectedCount", { count })} close={close} dismissible={!working}>
    {priorityActions.map(({ label, value }) => <button type="button" key={label} className="sortItem"
      disabled={working} onClick={() => onSelect(value)}>{t(label)}</button>)}
  </Sheet>;
}
