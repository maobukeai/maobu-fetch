import { ArrowDown, ArrowDownToLine, ArrowUp, ChevronsDown, ChevronsUp, Equal } from "lucide-react";
import { TASK_PRIORITY_PRESETS } from "../../src/priority";
import { Sheet } from "./Sheet";
import { useWorkspaceText } from "./workspace-text";

export type QueuePriorityAction = { action: "raise" | "lower" | "tail" } | { action: "set"; priority: number };

const priorityActions = [
  { label: "raisePriority", value: { action: "raise" }, icon: ArrowUp, tone: "isHigh" },
  { label: "lowerPriority", value: { action: "lower" }, icon: ArrowDown, tone: "isAmber" },
  { label: "highPriority", value: { action: "set", priority: TASK_PRIORITY_PRESETS.high }, icon: ChevronsUp, tone: "isOk" },
  { label: "normalPriority", value: { action: "set", priority: TASK_PRIORITY_PRESETS.normal }, icon: Equal, tone: "isHigh" },
  { label: "lowPriority", value: { action: "set", priority: TASK_PRIORITY_PRESETS.low }, icon: ChevronsDown, tone: "isAmber" },
  { label: "moveToTail", value: { action: "tail" }, icon: ArrowDownToLine, tone: "isMuted" },
] as const;

export function QueuePrioritySheet({ count, working, close, onSelect }: {
  count: number;
  working: boolean;
  close: () => void;
  onSelect: (value: QueuePriorityAction) => void;
}) {
  const t = useWorkspaceText();
  return <Sheet variant="dialog" title={t("batchPriority")} subtitle={t("selectedCount", { count })} className="queuePrioritySheet" close={close} dismissible={!working}>
    <p className="wsSheetHint">{t("queuePriorityHint")}</p>
    <div className="queuePriorityGrid">
      {priorityActions.map(({ label, value, icon: Icon, tone }) => (
        <button type="button" key={label} className="queuePriorityTile" disabled={working} onClick={() => onSelect(value)}>
          <span className={`wsPriorityIcon ${tone}`} aria-hidden="true"><Icon /></span>
          <span>{t(label)}</span>
        </button>
      ))}
    </div>
  </Sheet>;
}
