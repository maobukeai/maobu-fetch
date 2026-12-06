import { useSettingsText } from "../settings-text";
import { CustomSelect } from "../components/CustomSelect";
import { MOBILE_COMPLETION_OPTIONS, normalizeMobileCompletionAction, type MobileCompletionAction } from "../completion-action";

const ACTION_LABELS = { none: "noAction", open: "previewAction", export: "exportAction" } as const;

export function DefaultCompletionSettings({ value, disabled, onChange }: {
  value: MobileCompletionAction;
  disabled: boolean;
  onChange: (value: MobileCompletionAction) => void;
}) {
  const text = useSettingsText();
  return <label className="field fieldInline">{text("completedAction")}<CustomSelect
    ariaLabel={text("completedAction")}
    value={value}
    disabled={disabled}
    onChange={next => onChange(normalizeMobileCompletionAction(String(next)))}
    options={MOBILE_COMPLETION_OPTIONS.map(action => ({ value: action.value, label: text(ACTION_LABELS[action.value]) }))}
  /></label>;
}
