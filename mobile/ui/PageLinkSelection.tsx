import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive, ArrowLeft, File, FileText, Film, Image, Magnet, Music, Package, Search, X,
} from "lucide-react";
import { call, message } from "./bridge";
import { useComposerText } from "./composer-text";
import { pageLinkCategories, type PageFileLink, type PageFileLinks } from "./page-file-links";
import { Sheet } from "./Sheet";
import "./composer.css";

type PageCategory = (typeof pageLinkCategories)[number];

function pageLinkCategory(type: string): PageCategory {
  return (pageLinkCategories as readonly string[]).includes(type) ? (type as PageCategory) : "other";
}

function PageLinkKindIcon({ type }: { type: PageCategory }) {
  switch (type) {
    case "video": return <Film size={14} aria-hidden="true" />;
    case "audio": return <Music size={14} aria-hidden="true" />;
    case "image": return <Image size={14} aria-hidden="true" />;
    case "document": return <FileText size={14} aria-hidden="true" />;
    case "archive": return <Archive size={14} aria-hidden="true" />;
    case "installer": return <Package size={14} aria-hidden="true" />;
    case "torrent":
    case "magnet": return <Magnet size={14} aria-hidden="true" />;
    default: return <File size={14} aria-hidden="true" />;
  }
}

export function PageLinkSelection({ result, back, useSelection }: {
  result: PageFileLinks;
  back: () => void;
  useSelection: (links: string[]) => void;
}) {
  const tr = useComposerText();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [category, setCategory] = useState("");
  const [query, setQuery] = useState("");
  const [regex, setRegex] = useState(false);
  const [matches, setMatches] = useState<{ query: string; linkName: (link: PageFileLink) => string; indices?: number[]; error?: string }>();
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [shown, setShown] = useState(50);
  const availableTypes = useMemo(() => new Set(result.links.map(link => link.type)), [result]);
  const search = query.trim();
  const linkName = useCallback((link: PageFileLink) => link.name || tr(link.type === "magnet" ? "page.magnetName" : "page.fileName"), [tr]);

  useEffect(() => {
    if (!regex || !search) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const subjects = result.links.map(link => linkName(link) + "\n" + link.url);
      void call<number[]>("page_filter_links", { pattern: search, subjects }).then(indices => {
        if (active) setMatches({ query: search, linkName, indices });
      }).catch(error => {
        if (active) setMatches({ query: search, linkName, error: message(error) });
      });
    }, 180);
    return () => { active = false; window.clearTimeout(timer); };
  }, [regex, search, result.links, linkName]);

  const searchMatches = regex && search && matches?.query === search && matches.linkName === linkName ? matches : undefined;
  const matchingIndices = searchMatches ? new Set(searchMatches.indices || []) : null;
  const pending = !!(regex && search && !matchingIndices);
  const error = searchMatches?.error;
  const keyword = search.toLocaleLowerCase();
  const filtered = result.links.filter((link, index) => (!category || category === link.type)
    && (!selectedOnly || selected.has(link.url))
    && (!search || (regex ? matchingIndices?.has(index) : (linkName(link) + "\n" + link.url).toLocaleLowerCase().includes(keyword))));
  const visibleAllSelected = filtered.length > 0 && filtered.every(link => selected.has(link.url));

  function pick(url: string, value: boolean) {
    setSelected(current => {
      const next = new Set(current);
      if (value) next.add(url);
      else next.delete(url);
      return next;
    });
  }

  function selectResults(invert: boolean) {
    setSelected(current => {
      const next = new Set(current);
      for (const link of filtered) {
        if (invert ? current.has(link.url) : visibleAllSelected) next.delete(link.url);
        else next.add(link.url);
      }
      return next;
    });
  }

  return (
    <Sheet
      title={tr("page.title")}
      close={back}
      closeLabel={tr("close")}
      className="pageLinkSheet"
      footer={
        <div className="pageFooterRow">
          <button
            type="button"
            className="primary full"
            disabled={!selected.size}
            onClick={() => useSelection(result.links.filter(link => selected.has(link.url)).map(link => link.url))}
          >
            {tr("page.use", { count: selected.size })}
          </button>
        </div>
      }
    >
      <section className="pageFilterCard">
        <div className="composer-selection-tools pageSearchRow">
          <div className="pageSearchBox">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              aria-label={tr("page.search")}
              placeholder={tr(regex ? "page.regexHint" : "page.searchHint")}
              maxLength={120}
              value={query}
              onChange={event => { setQuery(event.target.value); setShown(50); }}
            />
            {query && (
              <button
                type="button"
                className="icon searchClear"
                aria-label={tr("cancel")}
                onClick={() => { setQuery(""); setMatches(undefined); setShown(50); }}
              >
                <X size={14} />
              </button>
            )}
          </div>
          <button
            type="button"
            className={"miniBtn pageToggleBtn" + (regex ? " active" : "")}
            aria-pressed={regex}
            onClick={() => { setRegex(!regex); setMatches(undefined); setShown(50); }}
          >
            {tr("page.regex")}
          </button>
        </div>

        <div className="chipWrap pageTypeChips" role="group" aria-label={tr("page.types")}>
          <button
            type="button"
            className={"chipBtn" + (category ? "" : " active")}
            aria-pressed={!category}
            onClick={() => { setCategory(""); setShown(50); }}
          >
            {tr("page.all")}
          </button>
          {pageLinkCategories.filter(type => availableTypes.has(type)).map(type => (
            <button
              key={type}
              type="button"
              className={"chipBtn" + (category === type ? " active" : "")}
              aria-pressed={category === type}
              onClick={() => { setCategory(type); setShown(50); }}
            >
              {tr(`page.${type}`)}
            </button>
          ))}
        </div>

        <div className="pageQuickBar">
          {!error && (
            <span className="pageCountBadge num" role="status">
              {pending ? tr("page.matching") : tr("page.summary", { count: filtered.length, selected: selected.size })}
            </span>
          )}
          <div className="pageQuickActions">
            <button
              type="button"
              className="miniBtn"
              disabled={!filtered.length}
              onClick={() => selectResults(false)}
            >
              {tr(visibleAllSelected ? "files.deselectResults" : "files.selectResults")}
            </button>
            <button
              type="button"
              className="miniBtn"
              disabled={!filtered.length}
              onClick={() => selectResults(true)}
            >
              {tr("page.invert")}
            </button>
            <button
              type="button"
              className={"miniBtn pageToggleBtn" + (selectedOnly ? " active" : "")}
              aria-pressed={selectedOnly}
              onClick={() => { setSelectedOnly(!selectedOnly); setShown(50); }}
            >
              {tr("files.selectedOnly")}
            </button>
          </div>
        </div>
      </section>

      {result.truncated && <p className="pageNoticeCard" role="status">{tr("page.truncated")}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      <section className="pageListCard">
        <div className="choices pageLinkList">
          {filtered.slice(0, shown).map(link => {
            const isChecked = selected.has(link.url);
            const kind = pageLinkCategory(link.type);
            return (
              <label key={link.url} className={"pageLinkRow" + (isChecked ? " isSelected" : "")}>
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={event => pick(link.url, event.target.checked)}
                />
                <span className={`fileKindIcon kind-${kind}`} aria-hidden="true">
                  <PageLinkKindIcon type={kind} />
                </span>
                <span className="pageLinkMeta">
                  <span className="pageLinkName">{linkName(link)}</span>
                  <small className="pageLinkSub">
                    <span className={`fileKindBadge kind-${kind}`}>{tr(`page.${kind}`)}</span>
                    {link.host && <span className="pageLinkHost">{link.host}</span>}
                  </small>
                </span>
              </label>
            );
          })}
        </div>
        {shown < filtered.length && (
          <button type="button" className="textBtn pageMoreBtn" onClick={() => setShown(shown + 50)}>
            {tr("page.more")}
          </button>
        )}
      </section>

      <button type="button" className="textBtn pageBackBtn" onClick={back}>
        <ArrowLeft size={14} aria-hidden="true" />
        {tr("page.back")}
      </button>
    </Sheet>
  );
}
