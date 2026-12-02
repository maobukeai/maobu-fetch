import { useCallback, useEffect, useMemo, useState } from "react";
import { call, message } from "./bridge";
import { useComposerText } from "./composer-text";
import { pageLinkCategories, type PageFileLink, type PageFileLinks } from "./page-file-links";
import { Sheet } from "./Sheet";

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

  return <Sheet title={tr("page.title")} close={back} closeLabel={tr("close")}
    footer={<button type="button" className="primary full" disabled={!selected.size}
      onClick={() => useSelection(result.links.filter(link => selected.has(link.url)).map(link => link.url))}>
      {tr("page.use", { count: selected.size })}</button>}>
    <div className="composer-selection-tools">
      <input type="search" aria-label={tr("page.search")} placeholder={tr(regex ? "page.regexHint" : "page.searchHint")}
        maxLength={120} value={query} onChange={event => { setQuery(event.target.value); setShown(50); }} />
      <button type="button" className="miniBtn" aria-pressed={regex}
        onClick={() => { setRegex(!regex); setMatches(undefined); setShown(50); }}>{tr("page.regex")}</button>
    </div>
    <div className="chipWrap" role="group" aria-label={tr("page.types")}>
      <button type="button" className={"chipBtn" + (category ? "" : " active")} aria-pressed={!category}
        onClick={() => { setCategory(""); setShown(50); }}>{tr("page.all")}</button>
      {pageLinkCategories.filter(type => availableTypes.has(type)).map(type =>
        <button key={type} type="button" className={"chipBtn" + (category === type ? " active" : "")}
          aria-pressed={category === type} onClick={() => { setCategory(type); setShown(50); }}>{tr(`page.${type}`)}</button>)}
    </div>
    <div className="tools">
      <button type="button" className="miniBtn" disabled={!filtered.length}
        onClick={() => selectResults(false)}>{tr(visibleAllSelected ? "files.deselectResults" : "files.selectResults")}</button>
      <button type="button" className="miniBtn" disabled={!filtered.length} onClick={() => selectResults(true)}>{tr("page.invert")}</button>
      <button type="button" className="miniBtn" aria-pressed={selectedOnly}
        onClick={() => { setSelectedOnly(!selectedOnly); setShown(50); }}>{tr("files.selectedOnly")}</button>
    </div>
    {result.truncated && <p className="mutedSmall" role="status">{tr("page.truncated")}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {!error && <p className="mutedSmall" role="status">{pending ? tr("page.matching") : tr("page.summary", { count: filtered.length, selected: selected.size })}</p>}
    <div className="choices">{filtered.slice(0, shown).map(link => <label key={link.url}>
      <input type="checkbox" checked={selected.has(link.url)} onChange={event => pick(link.url, event.target.checked)} />
      <span>{linkName(link)}{link.host && <small>{link.host}</small>}</span>
    </label>)}</div>
    {shown < filtered.length && <button type="button" className="textBtn" onClick={() => setShown(shown + 50)}>{tr("page.more")}</button>}
    <button type="button" className="textBtn" onClick={back}>{tr("page.back")}</button>
  </Sheet>;
}
