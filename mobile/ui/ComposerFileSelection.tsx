import { useMemo, useState } from "react";
import { bytes } from "./model";
import { useComposerText } from "./composer-text";

export type ComposerFile = { index: number; name: string; size: number };

const PAGE_SIZE = 100;

export function ComposerFileSelection({ rows, indices, onChange, busy, individualSelection = false }: {
  rows: ComposerFile[];
  indices: number[];
  onChange: (indices: number[]) => void;
  busy: boolean;
  individualSelection?: boolean;
}) {
  const tr = useComposerText();
  const [query, setQuery] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const selected = useMemo(() => new Set(indices), [indices]);
  const search = query.trim().toLocaleLowerCase();
  const results = useMemo(() => rows.filter(row => (!selectedOnly || selected.has(row.index))
    && (!search || row.name.toLocaleLowerCase().includes(search))), [rows, selected, selectedOnly, search]);
  const allResultsSelected = results.length > 0 && results.every(row => selected.has(row.index));
  const scoped = !!search || selectedOnly;

  function toggleResults() {
    const next = new Set(selected);
    for (const row of results) {
      if (allResultsSelected) next.delete(row.index);
      else next.add(row.index);
    }
    onChange(Array.from(next));
  }

  return <section aria-label={tr("files")}>
    {rows.length > 1 && <div className="composer-selection-tools">
      <input type="search" aria-label={tr("files.searchAria")} placeholder={tr("files.searchHint")} value={query} disabled={busy}
        onChange={e => { setQuery(e.target.value); setVisibleCount(PAGE_SIZE); }} />
      <button type="button" className="miniBtn" aria-pressed={selectedOnly} disabled={busy}
        onClick={() => { setSelectedOnly(!selectedOnly); setVisibleCount(PAGE_SIZE); }}>{tr("files.selectedOnly")}</button>
    </div>}
    <div className="between"><span>{tr("files.count", { count: indices.length, total: rows.length })}
      {scoped ? ` · ${tr("files.matches", { count: results.length })}` : ""}</span>
      {!individualSelection && <button type="button" className="textBtn" disabled={busy || !results.length} onClick={toggleResults}>
        {tr(allResultsSelected ? scoped ? "files.deselectResults" : "files.deselectAll" : scoped ? "files.selectResults" : "files.selectAll")}
      </button>}
    </div>
    <div className="choices">{results.slice(0, visibleCount).map(row => <label key={row.index}>
      <input type="checkbox" checked={selected.has(row.index)} disabled={busy}
        onChange={event => onChange(event.target.checked ? [...indices, row.index] : indices.filter(index => index !== row.index))} />
      <span>{row.name}<small>{bytes(row.size)}</small></span>
    </label>)}</div>
    {!results.length && <p className="mutedSmall">{tr(selectedOnly ? "files.noMatchingSelected" : "files.noMatching")}</p>}
    {visibleCount < results.length && <button type="button" className="textBtn" disabled={busy}
      onClick={() => setVisibleCount(count => count + PAGE_SIZE)}>{tr("files.showMore")}</button>}
  </section>;
}
