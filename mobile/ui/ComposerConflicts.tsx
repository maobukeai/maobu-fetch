import { AlertTriangle, ChevronRight } from "lucide-react";
import type { PrecheckConflict } from "../../src/types";
import { useComposerText } from "./composer-text";

export function ComposerConflicts({ conflicts, fromPrecheck, busy, locate }: {
  conflicts: readonly PrecheckConflict[];
  fromPrecheck: boolean;
  busy: boolean;
  locate: (id: string) => void;
}) {
  const tr = useComposerText();
  return (
    <div className="composerConflictWrap">
      <div className="composerConflictHead">
        <AlertTriangle size={14} aria-hidden="true" />
        <small className="warnText">{tr(fromPrecheck ? "conflict.precheckCount" : "conflict.localCount", { count: conflicts.length })}</small>
      </div>
      <ul className="composerConflictList" aria-label={tr(fromPrecheck ? "conflict.precheckList" : "conflict.localList")}>
        {conflicts.map(conflict => {
          const type = conflict.conflict_type;
          const label = tr(type === "duplicate-url" || type === "duplicate-final-url" || type === "duplicate-target-path"
            ? `conflict.${type}` : "conflict.other");
          return (
            <li key={`${conflict.existing_task_id}-${conflict.conflict_type}`}>
              <button
                type="button"
                disabled={busy}
                className="composerConflictTask"
                aria-label={tr("conflict.locate", { name: conflict.existing_task_label, reason: label })}
                onClick={() => locate(conflict.existing_task_id)}
              >
                <span>
                  <strong>{conflict.existing_task_label}</strong>
                  <small className="mutedSmall">{label}</small>
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
