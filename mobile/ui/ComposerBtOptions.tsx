import { SlidersHorizontal } from "lucide-react";
import type { CollisionPolicy } from "./bridge";
import { ToggleSwitch } from "./components/ToggleSwitch";
import { useComposerText } from "./composer-text";

interface Props {
  limit: string;
  collision: "" | CollisionPolicy;
  paused: boolean;
  streaming: boolean;
  busy: boolean;
  onLimit: (value: string) => void;
  onCollision: (value: "" | CollisionPolicy) => void;
  onPaused: (enabled: boolean) => void;
  onStreaming: (enabled: boolean) => void;
}

export function ComposerBtOptions(props: Props) {
  const tr = useComposerText();
  return <details className="composerBtFold">
    <summary><SlidersHorizontal size={15} aria-hidden="true" /> {tr("bt.options")}</summary>
    <fieldset className="composer-options" disabled={props.busy}>
      <div className="pair">
        <label className="field">{tr("speedLimit")}<input type="number" min="0" inputMode="decimal" value={props.limit}
          placeholder={tr("unlimited")} onChange={e => props.onLimit(e.target.value)} /></label>
        <label className="field">{tr("collision")}<select aria-label={tr("bt.collision")} value={props.collision}
          onChange={e => props.onCollision(e.target.value as "" | CollisionPolicy)}>
          <option value="">{tr("inheritGlobal")}</option>
          {(["rename", "skip", "overwrite"] as const).map(id => <option value={id} key={id}>{tr(id)}</option>)}
        </select></label>
      </div>
      <ToggleSwitch label={tr("bt.paused")} checked={props.paused} disabled={props.busy} onChange={props.onPaused} />
      <ToggleSwitch label={tr("bt.streaming")} hint={tr("bt.streamingHint")} checked={props.streaming}
        disabled={props.busy} onChange={props.onStreaming} />
    </fieldset>
  </details>;
}
