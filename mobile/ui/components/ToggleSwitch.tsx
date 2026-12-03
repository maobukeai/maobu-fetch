import { useId } from "react";
import "./ui-primitives.css";

export interface ToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
  hint?: string;
  ariaLabel?: string;
  id?: string;
  className?: string;
}

export function ToggleSwitch({
  checked,
  onChange,
  disabled = false,
  label,
  hint,
  ariaLabel,
  id,
  className = "",
}: ToggleSwitchProps) {
  const autoId = useId();
  const controlId = id || autoId;

  const button = (
    <button
      id={controlId}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel || label}
      data-checked={checked ? "true" : "false"}
      disabled={disabled}
      className={"mbSwitch" + (checked ? " isOn" : "") + (!label && className ? ` ${className}` : "")}
      onClick={e => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
    >
      <span className="mbSwitchTrack" aria-hidden="true">
        <span className="mbSwitchThumb" />
      </span>
    </button>
  );

  if (!label) return button;

  return (
    <div
      data-checked={checked ? "true" : "false"}
      className={"mbToggleRow" + (disabled ? " isDisabled" : "") + (className ? ` ${className}` : "")}
      onClick={() => { if (!disabled) onChange(!checked); }}
    >
      <span className="mbToggleText">
        <strong className="mbToggleLabel">{label}</strong>
        {hint && <small className="mbToggleHint">{hint}</small>}
      </span>
      {button}
    </div>
  );
}
