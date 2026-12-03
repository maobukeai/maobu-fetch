import { useId, useState, type KeyboardEvent } from "react";
import { Check, Radio, Search, X } from "lucide-react";
import { groups, type Format, type Media, type Picks } from "./media";
import { ToggleSwitch } from "./components/ToggleSwitch";
import { useComposerText } from "./composer-text";
import {
  countSelectedMediaGroups,
  invertEpisodesMatching,
  invertMediaGroups,
  selectAllMediaGroups,
  selectCurrentEpisodeOnly,
  selectEpisodesMatching,
  selectFirstMediaGroupOnly,
  selectFirstNEpisodes,
} from "./media-picker-actions";
import "./media-picker.css";

interface Props {
  media: Media;
  picks: Picks;
  choose: (p: Picks) => void;
  ids: string[];
  select: (ids: string[]) => void;
  authorize: () => void;
  preview: (id: string) => void;
  busy: boolean;
  isX: boolean;
  resume: boolean;
}

const COMPACT_FORMAT_LIMIT = 6;

function QualityPillGroup({
  label,
  formats,
  selectedId,
  disabled,
  onSelect,
}: {
  label: string;
  formats: Format[];
  selectedId: number;
  disabled: boolean;
  onSelect: (id: number) => void;
}) {
  const tr = useComposerText();
  const labelId = useId();
  const [expanded, setExpanded] = useState(false);
  const selectedFormat = formats.find(f => f.id === selectedId);
  const needsFold = formats.length > COMPACT_FORMAT_LIMIT;
  let visibleFormats = needsFold && !expanded ? formats.slice(0, COMPACT_FORMAT_LIMIT) : formats;
  if (needsFold && !expanded && selectedFormat && !visibleFormats.some(f => f.id === selectedFormat.id)) {
    visibleFormats = [...visibleFormats.slice(0, COMPACT_FORMAT_LIMIT - 1), selectedFormat];
  }
  const hiddenCount = formats.length - visibleFormats.length;

  function onRadioKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    if (disabled || formats.length < 2) return;
    let delta = 0;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") delta = 1;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") delta = -1;
    if (!delta) return;
    event.preventDefault();
    const next = formats[(currentIndex + delta + formats.length) % formats.length];
    if (next) onSelect(next.id);
  }

  return (
    <div className="mediaQualityBlock">
      <div className="mediaQualityHead">
        <span id={labelId} className="mediaQualityLabel">{label}</span>
        <span className="mediaQualitySelected">
          {selectedId < 0 ? tr("picker.unselected") : (selectedFormat?.label ?? "")}
        </span>
      </div>
      <div
        className="mediaQualityGrid"
        role="radiogroup"
        aria-labelledby={labelId}
        aria-disabled={disabled || undefined}
      >
        {visibleFormats.map((format, index) => {
          const isBest = formats.length > 1 && format.id === formats[0].id;
          const isSelected = selectedId === format.id;
          const fullIndex = formats.findIndex(item => item.id === format.id);
          return (
            <button
              key={format.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              aria-label={isBest ? tr("picker.best", { label: format.label }) : format.label}
              data-format-id={String(format.id)}
              className={"mediaQualityPill" + (isSelected ? " isSelected" : "")}
              disabled={disabled}
              onClick={() => onSelect(format.id)}
              onKeyDown={event => onRadioKeyDown(event, fullIndex >= 0 ? fullIndex : index)}
            >
              {isSelected && <Check size={13} aria-hidden="true" />}
              <span>{format.label}</span>
              {isBest && <em className="mediaBestTag">{tr("picker.bestTag")}</em>}
            </button>
          );
        })}
      </div>
      {needsFold && (
        <button
          type="button"
          className="textBtn mediaMoreFormatsBtn"
          disabled={disabled}
          onClick={() => setExpanded(value => !value)}
        >
          {expanded ? tr("picker.fewerFormats") : tr("picker.moreFormats", { count: hiddenCount })}
        </button>
      )}
    </div>
  );
}

export function MediaPicker({
  media, picks, choose, ids, select, authorize, preview, busy, isX, resume,
}: Props) {
  const tr = useComposerText();
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(40);
  const query = search.trim().toLowerCase();
  const rows = query
    ? media.episodes.filter(e => e.label.toLowerCase().includes(query))
    : media.episodes;
  const all = Array.from(groups(media));
  const selectedGroupCount = countSelectedMediaGroups(all, picks);
  const hasLive = media.formats.some(f => f.live);

  return (
    <section className="mediaPicker" aria-label={tr("picker.options")}>
      {(media.title || hasLive || (isX && media.source && media.formats.length > 0)) && (
        <div className="mediaPickerHead">
          {media.title && <h3 className="mediaPickerTitle">{media.title}</h3>}
          {(hasLive || (isX && media.source && media.formats.length > 0)) && (
            <div className="mediaPickerMetaRow">
              {hasLive && (
                <span className="mediaLivePill">
                  <Radio size={12} aria-hidden="true" />
                  {tr("picker.liveHint")}
                </span>
              )}
              {isX && media.source && media.formats.length > 0 && (
                <>
                  <small className="mutedSmall">{tr("picker.source", { source: media.source })}</small>
                  {media.canAuthorize && (
                    <button type="button" className="textBtn compactBtn" onClick={authorize} disabled={busy}>
                      {tr("picker.openX")}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {media.access && (
        <div className="access mediaAccessCard">
          <p>{media.access}</p>
          {isX && media.canAuthorize && <small>{tr(resume ? "picker.xResume" : "picker.xChoose")}</small>}
          {media.canAuthorize && (
            <button type="button" onClick={authorize} disabled={busy}>
              {tr(isX ? "picker.openX" : media.source === "Telegram" ? "picker.openTelegram" : "picker.retryOfficial")}
            </button>
          )}
        </div>
      )}

      {all.length > 0 && (
        <div className="mediaSectionCard">
          {all.length > 1 && (
            <div className="mediaBatchBar">
              <span className="mediaCountBadge" aria-live="polite">
                {tr("picker.itemsSelected", { count: selectedGroupCount, total: all.length })}
              </span>
              <div className="mediaQuickActions" role="group" aria-label={tr("picker.batchItemsAria")}>
                <button
                  type="button"
                  className="mediaQuickBtn"
                  disabled={busy}
                  onClick={() => choose(selectAllMediaGroups(all, picks))}
                >
                  {tr("files.selectAll")}
                </button>
                <button
                  type="button"
                  className="mediaQuickBtn"
                  disabled={busy}
                  onClick={() => choose(invertMediaGroups(all, picks))}
                >
                  {tr("picker.invert")}
                </button>
                <button
                  type="button"
                  className="mediaQuickBtn"
                  disabled={busy}
                  onClick={() => choose(selectFirstMediaGroupOnly(all, picks))}
                >
                  {tr("picker.firstOnly")}
                </button>
              </div>
            </div>
          )}

          <div className="mediaGroupList">
            {all.map(([group, formats], index) => {
              const groupSelected = (picks[group] ?? -1) >= 0;
              return (
                <div className={"mediaGroup" + (all.length > 1 && !groupSelected ? " isOff" : "")} key={group}>
                  {all.length > 1 && (
                    <ToggleSwitch
                      label={formats[0].kind === "image" ? formats[0].label : tr("picker.item", { count: index + 1 })}
                      checked={groupSelected}
                      disabled={busy}
                      onChange={checked => choose({ ...picks, [group]: checked ? formats[0].id : -1 })}
                    />
                  )}
                  {(all.length === 1 || formats.length > 1) && (
                    <QualityPillGroup
                      label={tr(media.source === "Telegram" && formats.length === 1 ? "picker.video" : "picker.quality")}
                      formats={formats}
                      selectedId={picks[group] ?? -1}
                      disabled={busy || !groupSelected}
                      onSelect={id => choose({ ...picks, [group]: id })}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {media.episodes.length > 0 && (
        <div className="mediaSectionCard">
          <div className="mediaBatchBar">
            <strong>{tr("picker.episodesTitle")}</strong>
            <span className="mediaCountBadge" aria-live="polite">
              {tr("picker.episodes", { count: ids.length, total: media.episodes.length })}
            </span>
          </div>

          {media.episodes.length > 1 && (
            <div className="mediaEpisodeToolbar">
              {media.episodes.length > 6 && (
                <div className="mediaEpisodeSearch">
                  <Search size={14} aria-hidden="true" />
                  <input
                    aria-label={tr("picker.findEpisode")}
                    value={search}
                    onChange={e => { setSearch(e.target.value); setLimit(40); }}
                    placeholder={tr("picker.episodesHint")}
                  />
                  {search && (
                    <button
                      type="button"
                      className="icon searchClear"
                      aria-label={tr("picker.clearEpisodeSearch")}
                      onClick={() => { setSearch(""); setLimit(40); }}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              )}
              <div className="mediaQuickActions" role="group" aria-label={tr("picker.batchEpisodesAria")}>
                <button
                  type="button"
                  className="mediaQuickBtn"
                  disabled={busy || !rows.length}
                  onClick={() => select(selectEpisodesMatching(media.episodes, rows, ids))}
                >
                  {tr("files.selectAll")}
                </button>
                <button
                  type="button"
                  className="mediaQuickBtn"
                  disabled={busy || !rows.length}
                  onClick={() => select(invertEpisodesMatching(media.episodes, rows, ids))}
                >
                  {tr("picker.invert")}
                </button>
                <button
                  type="button"
                  className="mediaQuickBtn"
                  disabled={busy}
                  onClick={() => select(selectCurrentEpisodeOnly(media.episodes))}
                >
                  {tr("picker.currentOnly")}
                </button>
                <button
                  type="button"
                  className="mediaQuickBtn"
                  disabled={busy}
                  onClick={() => select(selectFirstNEpisodes(media.episodes, 10))}
                >
                  {tr("picker.firstTen")}
                </button>
              </div>
            </div>
          )}

          <div className="mediaEpisodeList">
            {rows.slice(0, limit).map(e => {
              const checked = ids.includes(e.id);
              return (
                <div className={"episode mediaEpisodeRow" + (checked ? " isSelected" : "")} key={e.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      onChange={v => select(v.target.checked ? [...ids, e.id] : ids.filter(id => id !== e.id))}
                    />
                    <span className="mediaEpisodeLabel">{e.label}</span>
                    {e.current && <span className="mediaCurrentTag">{tr("picker.currentBadge")}</span>}
                  </label>
                  <button
                    type="button"
                    className="textBtn mediaEpisodeAction"
                    disabled={busy || e.current}
                    onClick={() => preview(e.id)}
                  >
                    {tr(e.current ? "picker.currentQuality" : "picker.viewQuality")}
                  </button>
                </div>
              );
            })}
            {!rows.length && <p className="mutedSmall">{tr("picker.noEpisodes")}</p>}
            {rows.length > limit && (
              <button type="button" className="textBtn" onClick={() => setLimit(limit + 40)}>
                {tr("picker.moreEpisodes")}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
