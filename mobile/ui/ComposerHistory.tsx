import { useState } from "react";
import { History } from "lucide-react";
import { call, message } from "./bridge";
import { useComposerText } from "./composer-text";

type Entry = { url: string; last_used: number };

export function ComposerHistory({ disabled, onChoose }: { disabled: boolean; onChoose: (url: string) => void }) {
  const tr = useComposerText();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);

  async function load(clear = false) {
    setBusy(true);
    setError("");
    try {
      if (clear) {
        await call("composer_history_clear");
        setEntries([]);
        setConfirm(false);
      } else {
        setEntries(await call<Entry[]>("composer_history_list"));
      }
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }

  return <details className="composer-history" onToggle={e => {
    if (e.currentTarget.open) void load();
    else setConfirm(false);
  }}>
    <summary><History size={15} /> {tr("history.title")}</summary>
    {busy && <p role="status" className="mutedSmall">{tr("history.loading")}</p>}
    {error && <p role="alert" className="error">{error}</p>}
    {!busy && !error && entries?.length === 0 && <p className="mutedSmall">{tr("history.empty")}</p>}
    {!!entries?.length && <>
      <ul className="composer-history-list">
        {entries.map(({ url }) => <li key={url}><button type="button" disabled={disabled || busy}
          onClick={() => onChoose(url)}>{url}</button></li>)}
      </ul>
      {confirm ? <div className="tools">
        <button type="button" disabled={disabled || busy} onClick={() => void load(true)}>{tr("history.confirmClear")}</button>
        <button type="button" disabled={busy} onClick={() => setConfirm(false)}>{tr("cancel")}</button>
      </div> : <button type="button" className="textBtn" disabled={disabled || busy}
        onClick={() => setConfirm(true)}>{tr("history.clear")}</button>}
    </>}
  </details>;
}
