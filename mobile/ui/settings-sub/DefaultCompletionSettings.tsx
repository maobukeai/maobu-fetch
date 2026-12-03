import { useSettingsText } from "../settings-text";
import { MOBILE_COMPLETION_OPTIONS, normalizeMobileCompletionAction, type MobileCompletionAction } from "../completion-action";

const ACTION_LABELS = { none: "noAction", open: "previewAction", export: "exportAction" } as const;

export function DefaultCompletionSettings({ value, disabled, onChange }: {
  value: MobileCompletionAction;
  disabled: boolean;
  onChange: (value: MobileCompletionAction) => void;
}) {
  const text = useSettingsText();
  return <label className="field fieldInline">{text("completedAction")}<select aria-label={text("completedAction")} value={value} disabled={disabled}
    onChange={event => onChange(normalizeMobileCompletionAction(event.target.value))}>
    {MOBILE_COMPLETION_OPTIONS.map(action => <option key={action.value} value={action.value}>{text(ACTION_LABELS[action.value])}</option>)}
  </select><small>{text("completionHint")}</small></label>;
}
