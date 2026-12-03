import { useState } from "react";
import { History, Link2, Trash2 } from "lucide-react";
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

  return (
    <details className="composer-history" onToggle={e => {
      if (e.currentTarget.open) void load();
      else setConfirm(false);
    }}>
      <summary><History size={15} aria-hidden="true" /> {tr("history.title")}</summary>
      {busy && <p role="status" className="mutedSmall composerHistoryState">{tr("history.loading")}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {!busy && !error && entries?.length === 0 && <p className="mutedSmall composerHistoryState">{tr("history.empty")}</p>}
      {!!entries?.length && (
        <div className="composerHistoryBody">
          <ul className="composer-history-list">
            {entries.map(({ url }) => (
              <li key={url}>
                <button
                  type="button"
                  className="composerHistoryPill"
                  disabled={disabled || busy}
                  onClick={() => onChoose(url)}
                >
                  <Link2 size={13} aria-hidden="true" />
                  <span>{url}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="composerHistoryFooter">
            {confirm ? (
              <div className="tools">
                <button type="button" className="dangerBtn" disabled={disabled || busy} onClick={() => void load(true)}>
                  {tr("history.confirmClear")}
                </button>
                <button type="button" disabled={busy} onClick={() => setConfirm(false)}>{tr("cancel")}</button>
              </div>
            ) : (
              <button type="button" className="textBtn composerHistoryClearBtn" disabled={disabled || busy}
                onClick={() => setConfirm(true)}>
                <Trash2 size={13} aria-hidden="true" />
                {tr("history.clear")}
              </button>
            )}
          </div>
        </div>
      )}
    </details>
  );
}
