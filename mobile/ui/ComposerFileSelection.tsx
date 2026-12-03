import { useMemo, useState } from "react";
import { Archive, File, FileText, Film, Image, Music, Search, X } from "lucide-react";
import { bytes } from "./model";
import { useComposerText } from "./composer-text";

export type ComposerFile = { index: number; name: string; size: number };

const PAGE_SIZE = 100;

type FileKind = "video" | "image" | "audio" | "archive" | "document" | "other";

const FILE_EXT_KINDS: ReadonlyArray<readonly [FileKind, RegExp]> = [
  ["video", /\.(?:mp4|m4v|mkv|webm|mov|avi|flv|ts|wmv|rmvb|m2ts)$/i],
  ["image", /\.(?:jpe?g|png|webp|gif|bmp|svg|avif|heic|ico)$/i],
  ["audio", /\.(?:mp3|flac|wav|aac|m4a|ogg|opus|wma|ape)$/i],
  ["archive", /\.(?:zip|rar|7z|tar|gz|bz2|xz|zst|iso|dmg|cab|apk)$/i],
  ["document", /\.(?:pdf|docx?|xlsx?|pptx?|txt|md|epub|csv|json|xml|srt|ass|vtt|nfo)$/i],
];

function detectFileKind(name: string): FileKind {
  for (const [kind, pattern] of FILE_EXT_KINDS) {
    if (pattern.test(name)) return kind;
  }
  return "other";
}

function FileKindIcon({ kind }: { kind: FileKind }) {
  switch (kind) {
    case "video": return <Film size={14} aria-hidden="true" />;
    case "image": return <Image size={14} aria-hidden="true" />;
    case "audio": return <Music size={14} aria-hidden="true" />;
    case "archive": return <Archive size={14} aria-hidden="true" />;
    case "document": return <FileText size={14} aria-hidden="true" />;
    default: return <File size={14} aria-hidden="true" />;
  }
}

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
  const selectedBytes = useMemo(
    () => rows.reduce((sum, row) => selected.has(row.index) ? sum + Math.max(0, row.size || 0) : sum, 0),
    [rows, selected],
  );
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

  function invertResults() {
    const next = new Set(selected);
    for (const row of results) {
      if (next.has(row.index)) next.delete(row.index);
      else next.add(row.index);
    }
    onChange(Array.from(next));
  }

  return (
    <section className="composerFileCard" aria-label={tr("files")}>
      {rows.length > 1 && (
        <div className="composer-selection-tools">
          <div className="pageSearchBox">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              aria-label={tr("files.searchAria")}
              placeholder={tr("files.searchHint")}
              value={query}
              disabled={busy}
              onChange={e => { setQuery(e.target.value); setVisibleCount(PAGE_SIZE); }}
            />
            {query && (
              <button
                type="button"
                className="icon searchClear"
                aria-label={tr("cancel")}
                disabled={busy}
                onClick={() => { setQuery(""); setVisibleCount(PAGE_SIZE); }}
              >
                <X size={14} />
              </button>
            )}
          </div>
          <button
            type="button"
            className={"miniBtn pageToggleBtn" + (selectedOnly ? " active" : "")}
            aria-pressed={selectedOnly}
            disabled={busy}
            onClick={() => { setSelectedOnly(!selectedOnly); setVisibleCount(PAGE_SIZE); }}
          >
            {tr("files.selectedOnly")}
          </button>
        </div>
      )}

      <div className="composerFileHead">
        <span className="composerFileSummary num" aria-live="polite">
          {tr("files.count", { count: indices.length, total: rows.length })}
          {selectedBytes > 0 ? ` · ${bytes(selectedBytes)}` : ""}
          {scoped ? ` · ${tr("files.matches", { count: results.length })}` : ""}
        </span>
        {!individualSelection && (
          <div className="composerFileActions">
            <button
              type="button"
              className="miniBtn"
              disabled={busy || !results.length}
              onClick={toggleResults}
            >
              {tr(allResultsSelected ? scoped ? "files.deselectResults" : "files.deselectAll" : scoped ? "files.selectResults" : "files.selectAll")}
            </button>
            {rows.length > 1 && (
              <button
                type="button"
                className="miniBtn"
                disabled={busy || !results.length}
                onClick={invertResults}
              >
                {tr("files.invert")}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="choices composerFileList">
        {results.slice(0, visibleCount).map(row => {
          const isChecked = selected.has(row.index);
          const kind = detectFileKind(row.name);
          return (
            <label key={row.index} className={"composerFileRow" + (isChecked ? " isSelected" : "")}>
              <input
                type="checkbox"
                checked={isChecked}
                disabled={busy}
                onChange={event => onChange(event.target.checked ? [...indices, row.index] : indices.filter(index => index !== row.index))}
              />
              <span className={`fileKindIcon kind-${kind}`} aria-hidden="true">
                <FileKindIcon kind={kind} />
              </span>
              <span className="composerFileMeta">
                <span className="composerFileName">{row.name}</span>
                <small className="num">{bytes(row.size)}</small>
              </span>
            </label>
          );
        })}
      </div>

      {!results.length && (
        <p className="mutedSmall composerFileEmpty">{tr(selectedOnly ? "files.noMatchingSelected" : "files.noMatching")}</p>
      )}
      {visibleCount < results.length && (
        <button
          type="button"
          className="textBtn pageMoreBtn"
          disabled={busy}
          onClick={() => setVisibleCount(count => count + PAGE_SIZE)}
        >
          {tr("files.showMore")}
        </button>
      )}
    </section>
  );
}
