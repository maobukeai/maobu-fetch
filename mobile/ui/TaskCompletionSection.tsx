import { useEffect, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { call, message } from "./bridge";
import { CustomSelect } from "./components/CustomSelect";
import { useTaskDetailText } from "./task-detail-text";

type CompletionAction = "none" | "open" | "export";

export function TaskCompletionSection({ id, busy, onSave }: {
  id: string;
  busy: boolean;
  onSave: (action: CompletionAction) => Promise<boolean>;
}) {
  const detailText = useTaskDetailText();
  const [saved, setSaved] = useState<CompletionAction>();
  const [draft, setDraft] = useState<CompletionAction>("none");
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    call<CompletionAction>("task_completion_action_get", { id }).then(action => {
      if (cancelled) return;
      const value = action === "open" || action === "export" ? action : "none";
      setSaved(value);
      setDraft(value);
    }).catch(cause => { if (!cancelled) setError(message(cause)); });
    return () => { cancelled = true; };
  }, [id]);

  return <details><summary><CheckCircle2 size={15} aria-hidden="true" />{detailText("completion.title")}</summary>
    {error ? <p role="alert" className="error">{error}</p> : <label className="field">{detailText("completion.afterTask")}
      <CustomSelect
        ariaLabel={detailText("completion.aria")}
        value={draft}
        disabled={busy || saved === undefined}
        onChange={next => setDraft(next as CompletionAction)}
        options={[
          { value: "none", label: detailText("completion.none") },
          { value: "open", label: detailText("completion.preview") },
          { value: "export", label: detailText("completion.export") },
        ]}
      />
      <small>{detailText("completion.autoSaveHint")}</small>
    </label>}
    <div className="tools"><button type="button" disabled={busy || saved === undefined || draft === saved}
      onClick={async () => { if (await onSave(draft)) setSaved(draft); }}>{detailText("completion.save")}</button></div>
  </details>;
}
