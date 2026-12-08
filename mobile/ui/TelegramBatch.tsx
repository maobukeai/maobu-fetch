import { useMemo, useState } from "react";
import {
  ArrowDownToLine, ArrowLeft, Calendar, CheckCircle2, ExternalLink, FileText,
  Film, FolderInput, Globe, Image, Music, Search, Send,
} from "lucide-react";
import { call } from "./bridge";
import { ComposerError, useComposerText } from "./composer-text";
import { bytes } from "./model";
import { telegramMessageLink, telegramScopeUrl } from "../../src/media-page-url";
import { normalizeTelegramUrl } from "../../src/telegram-downloads";
import { TelegramMtprotoPanel } from "./TelegramMtprotoPanel";
import "./composer.css";

interface Attachment {
  id: number;
  filename: string;
  kind: "video" | "image" | "audio" | "document";
  bytes?: number;
}
interface Post {
  id: number;
  url: string;
  title: string;
  date?: string;
  attachments: Attachment[];
  error?: string;
  canOpen?: boolean;
}
interface Review {
  key: string;
  posts: Post[];
  next_before?: number;
  truncated?: boolean;
  error?: string;
}
interface Props {
  urls: string[];
  busy: boolean;
  work: (operation: () => Promise<void>) => Promise<void>;
  options: () => object;
  added: (count: number) => void;
  resumeMessage?: string;
}

type Notice =
  | { key: "telegram.imported" }
  | { key: "telegram.partial"; params: { added: number; remaining: number } }
  | { key: "telegram.added"; params: { added: number } };

function localDaysAgo(days: number) {
  const now = new Date();
  return new Date(now.valueOf() - days * 86_400_000 - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function publicScope(value: string): string | undefined {
  const normalized = normalizeTelegramUrl(value);
  const home = telegramScopeUrl(normalized);
  if (home) return home;
  const message = telegramMessageLink(normalized);
  if (message?.kind === "public"
    && /^https:\/\/t\.me\/[a-z0-9_]+\/\d+(?:\/\d+)?(?:\?.*)?$/i.test(message.url)) {
    return message.url;
  }
}

function isAuthorizedOnly(value: string): boolean {
  const normalized = normalizeTelegramUrl(value);
  const message = telegramMessageLink(normalized);
  return message?.kind === "authorized" || /^https:\/\/t\.me\/c\/\d+(?:\/|$)/i.test(normalized);
}

function toggle<T>(selected: T[], id: T, checked: boolean) {
  return checked ? [...selected, id] : selected.filter(value => value !== id);
}

function postAttachments(posts: readonly Post[]): Attachment[] {
  const attachments: Attachment[] = [];
  for (const post of posts) {
    for (const file of post.attachments) attachments.push(file);
  }
  return attachments;
}

function AttachmentKindIcon({ kind }: { kind: Attachment["kind"] }) {
  switch (kind) {
    case "video": return <Film size={15} aria-hidden="true" />;
    case "image": return <Image size={15} aria-hidden="true" />;
    case "audio": return <Music size={15} aria-hidden="true" />;
    default: return <FileText size={15} aria-hidden="true" />;
  }
}

function OpenPost({ post, review, busy, work, fetched, onWebSaved }: Pick<Props, "busy" | "work"> & {
  post: Post; review: Review; fetched: (message: string) => void; onWebSaved: (count: number) => void;
}) {
  const tr = useComposerText();
  if (!post.canOpen) return null;
  return (
    <span className="tgPostActions" style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
      <button type="button" className="miniBtn tgOpenBtn" disabled={busy} onClick={() => void work(async () => {
        const result = await call<{ saved?: number }>("telegram_web_open", { key: review.key, post: post.id });
        if (result?.saved && result.saved > 0) onWebSaved(result.saved);
      })}>
        <Globe size={13} aria-hidden="true" />
        网页授权下载
      </button>
      <button type="button" className="miniBtn tgOpenBtn" disabled={busy} onClick={() => void work(async () => {
        const result = await call<{ message?: string }>("telegram_open", { key: review.key, post: post.id });
        if (result?.message) fetched(result.message);
      })}>
        <ExternalLink size={13} aria-hidden="true" />
        {tr("telegram.open")}
      </button>
    </span>
  );
}

export function TelegramBatch({ urls, busy, work, options, added, resumeMessage }: Props) {
  const tr = useComposerText();
  const normalizedUrls = urls.map(normalizeTelegramUrl).filter(Boolean);
  const scope = normalizedUrls.length === 1 ? publicScope(normalizedUrls[0]) : undefined;
  const scopeOnly = normalizedUrls.length === 1 && !!telegramScopeUrl(normalizedUrls[0]);
  const authorizedOnly = normalizedUrls.length === 1 && isAuthorizedOnly(normalizedUrls[0]);
  const [range, setRange] = useState(scopeOnly);
  const [from, setFrom] = useState(() => localDaysAgo(7));
  const [to, setTo] = useState(() => localDaysAgo(0));
  const [datePage, setDatePage] = useState<Review>();
  const [dateSelected, setDateSelected] = useState<number[]>([]);
  const [review, setReview] = useState<Review>();
  const [selected, setSelected] = useState<number[]>([]);
  const [submitted, setSubmitted] = useState<number[]>([]);
  const [notice, setNotice] = useState<Notice>();
  const [webHint, setWebHint] = useState("");
  const [pendingMessage, setPendingMessage] = useState(resumeMessage || "");
  const [imported, setImported] = useState(0);

  const available = review ? postAttachments(review.posts).filter(file => !submitted.includes(file.id)) : [];
  const selectedBytes = useMemo(() => {
    if (!review || !selected.length) return 0;
    const picked = new Set(selected);
    return postAttachments(review.posts).reduce((sum, file) => picked.has(file.id) ? sum + Math.max(0, file.bytes || 0) : sum, 0);
  }, [review, selected]);
  const made = submitted.length + imported;
  const issues = !!review?.error || !!review?.posts.some(post => !!post.error);
  const today = localDaysAgo(0);

  async function readMessages(messages: string[]) {
    const published = await call<Review>("telegram_scan", { urls: messages.map(normalizeTelegramUrl) });
    setReview(published);
    setSelected(postAttachments(published.posts).map(file => file.id));
    setSubmitted([]);
    setNotice(undefined);
  }

  async function readDates(before?: number) {
    if (!scope || !from || !to || from > to) throw new ComposerError("error.telegramDateRange");
    const result = await call<Review>("telegram_scan", {
      scope_url: scope, date_from: from, date_to: to, before,
      utc_offset_minutes: -new Date(`${from}T12:00:00`).getTimezoneOffset(),
    });
    setDatePage(result);
    setDateSelected(result.posts.filter(post => !post.error).map(post => post.id));
  }

  function applyPreset(days: number) {
    setFrom(localDaysAgo(days));
    setTo(localDaysAgo(0));
    setDatePage(undefined);
  }

  async function queue() {
    const ids = [...selected];
    const result = await call<{ added: number; remaining: number[] }>("telegram_add", { key: review?.key, ids, options: options() });
    const completed = ids.filter(id => !result.remaining.includes(id));
    setSubmitted(prev => [...prev, ...completed]);
    setSelected(result.remaining);
    if (!result.remaining.length && !issues) added(made + result.added);
    else setNotice(result.remaining.length > 0
      ? { key: "telegram.partial", params: { added: made + result.added, remaining: result.remaining.length } }
      : { key: "telegram.added", params: { added: made + result.added } });
  }

  function backToMessages() {
    setReview(undefined);
    setSelected([]);
    setSubmitted([]);
    setNotice(undefined);
  }

  const shareHelp = tr("telegram.shareHelp");
  const returnFromTelegram = pendingMessage && (
    <div className="tgCard tgImportCard" aria-label={tr("telegram.importGroup")}>
      <div className="tgImportBody">
        <FolderInput size={16} aria-hidden="true" />
        <p>{shareHelp}</p>
      </div>
      <div className="tools tgImportActions">
        <button type="button" className="primary" disabled={busy} onClick={() => void work(async () => {
          if (!await call<boolean | null>("telegram_pick_saved", { message: pendingMessage })) return;
          setPendingMessage("");
          if (!available.length) added(made + 1);
          else {
            setImported(count => count + 1);
            setNotice({ key: "telegram.imported" });
          }
        })}>{tr("telegram.pickSaved")}</button>
        <button type="button" disabled={busy} onClick={() => void work(async () => {
          await call("telegram_cancel_import", { message: pendingMessage });
          setPendingMessage("");
        })}>{tr("telegram.cancelImport")}</button>
      </div>
    </div>
  );

  if (review) return (
    <section aria-label={tr("telegram.attachments")} className="mediaPicker tgBatch" aria-busy={busy}>
      {review.error && <p className="error" role="alert">{review.error}</p>}
      {notice && <p className="notice" role="status">{tr(notice.key, "params" in notice ? notice.params : undefined)}</p>}
      {returnFromTelegram}
      {!pendingMessage && review.posts.some(post => post.canOpen) && (
        <p className="tgHintCard">{shareHelp}</p>
      )}
      <div className="tgSectionCard">
        {available.length > 0 && (
          <div className="tgBatchHead">
            <span className="tgCountBadge num" aria-live="polite">
              <strong>{tr("telegram.selected", { count: selected.length, total: available.length })}</strong>
              {selectedBytes > 0 ? ` · ${bytes(selectedBytes)}` : ""}
            </span>
            <button type="button" className="tgQuickBtn" disabled={busy} onClick={() => setSelected(selected.length === available.length
              ? [] : available.map(file => file.id))}>
              {tr(selected.length === available.length ? "files.deselectAll" : "telegram.selectAll")}
            </button>
          </div>
        )}
        <div className="choices tgAttachmentList" aria-label={tr("telegram.downloadable")}>
          {review.posts.map(post => (
            <article className="tgPostCard" key={post.id}>
              {(review.posts.length > 1 || post.date || post.canOpen) && (
                <div className="tgPostHeader">
                  <div className="tgPostTitleGroup">
                    {review.posts.length > 1 && <strong className="tgPostTitle">{post.title}</strong>}
                    {post.date && <span className="tgDateTag num">{post.date}</span>}
                  </div>
                  <OpenPost post={post} review={review} busy={busy} work={work} fetched={setPendingMessage} onWebSaved={count => {
                    setImported(prev => prev + count);
                    if (!available.length) added(made + count);
                    else setNotice({ key: "telegram.imported" });
                  }} />
                </div>
              )}
              {post.error && <p className="tgPostError">{post.error}</p>}
              {post.attachments.length > 0 && (
                <div className="tgFileRows">
                  {post.attachments.map(file => {
                    const isChecked = selected.includes(file.id);
                    const isSubmitted = submitted.includes(file.id);
                    return (
                      <label
                        key={file.id}
                        className={"tgAttachmentRow" + (isChecked ? " isSelected" : "") + (isSubmitted ? " isSubmitted" : "")}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={busy || isSubmitted}
                          onChange={event => setSelected(toggle(selected, file.id, event.target.checked))}
                        />
                        <span className={`fileKindIcon kind-${file.kind}`} aria-hidden="true">
                          <AttachmentKindIcon kind={file.kind} />
                        </span>
                        <span className="tgAttachmentMeta">
                          <span className="tgAttachmentName">{file.filename}</span>
                          <small className="tgAttachmentSub">
                            <span className={`fileKindBadge kind-${file.kind}`}>{tr(`page.${file.kind}`)}</span>
                            {file.bytes ? <span className="num">{bytes(file.bytes)}</span> : null}
                            {isSubmitted && (
                              <span className="tgSubmittedBadge">
                                <CheckCircle2 size={11} aria-hidden="true" />
                                {tr("telegram.submitted")}
                              </span>
                            )}
                          </small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </article>
          ))}
        </div>
      </div>

      {(!!selected.length || datePage || made > 0) && (
        <div className="tgActionBar">
          {!!selected.length && (
            <button type="button" className="primary full tgPrimaryBtn" disabled={busy} onClick={() => void work(queue)}>
              <ArrowDownToLine size={16} aria-hidden="true" />
              {tr(busy ? "telegram.adding" : selected.length === available.length ? "telegram.downloadAll" : "telegram.downloadSelected", { count: selected.length })}
            </button>
          )}
          {(datePage || made > 0) && (
            <div className="tgSecondaryBar">
              {datePage && (
                <button type="button" className="textBtn" disabled={busy} onClick={backToMessages}>
                  <ArrowLeft size={14} aria-hidden="true" />
                  {tr("telegram.backDates")}
                </button>
              )}
              {made > 0 && (
                <button type="button" className="textBtn" disabled={busy} onClick={() => added(made)}>
                  {tr("telegram.done")}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );

  const datePresets = [
    { days: 0, key: "telegram.today" as const },
    { days: 7, key: "telegram.lastWeek" as const },
    { days: 30, key: "telegram.lastMonth" as const },
  ];

  return (
    <section aria-label={tr("telegram.downloads")} className="mediaPicker tgBatch" aria-busy={busy}>
      {returnFromTelegram}
      {range ? (
        <>
          <div className="tgCard" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <button type="button" className="primary full tgPrimaryBtn" disabled={busy} onClick={() => void work(async () => {
              setWebHint("");
              const target = (scope || normalizedUrls[0] || "").replace(/^https:\/\/t\.me\/s\//i, "https://t.me/");
              const res = await call<{ saved?: number }>("telegram_web_open", { url: target });
              if (res?.saved && res.saved > 0) added(made + res.saved);
              else setWebHint("未收到网页窗口的下载触发。请再次打开「网页授权下载」，登录后点右上角「批量选择」勾选视频并保持窗口打开等待下载完成。");
            })}>
              <Globe size={15} aria-hidden="true" />
              网页授权下载（免 API · 支持批量选集）
            </button>
            {webHint && <p className="notice" role="status" style={{ margin: 0 }}>{webHint}</p>}
          </div>
          <TelegramMtprotoPanel
            targetUrl={scope || normalizedUrls[0] || ""}
            busy={busy}
            work={work}
            added={added}
            downloadOptions={() => options() as Record<string, unknown>}
          />
          <div className="tgCard tgDateCard">
            <div className="pair">
              <label className="field">{tr("telegram.dateFrom")}
                <input type="date" disabled={busy} value={from} onChange={event => {
                  setFrom(event.target.value); setDatePage(undefined);
                }} />
              </label>
              <label className="field">{tr("telegram.dateTo")}
                <input type="date" disabled={busy} value={to} min={from} onChange={event => {
                  setTo(event.target.value); setDatePage(undefined);
                }} />
              </label>
            </div>
            <div className="tgPresetStrip" role="group" aria-label={tr("telegram.datePresets")}>
              {datePresets.map(preset => {
                const isActive = to === today && from === localDaysAgo(preset.days);
                return (
                  <button
                    key={preset.days}
                    type="button"
                    className={"tgPresetChip" + (isActive ? " active" : "")}
                    aria-pressed={isActive}
                    disabled={busy}
                    onClick={() => applyPreset(preset.days)}
                  >
                    {tr(preset.key)}
                  </button>
                );
              })}
            </div>
            <button type="button" className="tgSecondaryActionBtn" disabled={busy || !from || !to || from > to} onClick={() => void work(() => readDates())}>
              <Search size={15} aria-hidden="true" />
              {tr(busy ? "telegram.readingHistory" : "telegram.searchPublic")}（仅限开放匿名预览的频道）
            </button>
          </div>

          {datePage && (
            <div className="tgSectionCard">
              {datePage.error && <p role="alert" className="error">{datePage.error}</p>}
              {!pendingMessage && datePage.posts.some(post => post.canOpen) && <p className="tgHintCard">{shareHelp}</p>}
              {!datePage.posts.length && <p className="mutedSmall">{tr("telegram.noInRange")}</p>}
              {datePage.posts.length > 0 && (
                <div className="choices tgDateList" aria-label={tr("telegram.inRange")}>
                  {datePage.posts.map(post => {
                    const isChecked = dateSelected.includes(post.id);
                    return (
                      <article className={"tgPostCard" + (!post.error && isChecked ? " isSelected" : "")} key={post.id}>
                        {post.error ? (
                          <div className="tgPostRestricted">
                            <p className="tgPostError">{post.error}</p>
                            <OpenPost post={post} review={datePage} busy={busy} work={work} fetched={setPendingMessage} onWebSaved={count => {
                              setImported(prev => prev + count);
                              setNotice({ key: "telegram.imported" });
                            }} />
                          </div>
                        ) : (
                          <label className="tgDateRow">
                            <input
                              type="checkbox"
                              disabled={busy}
                              checked={isChecked}
                              onChange={event => setDateSelected(toggle(dateSelected, post.id, event.target.checked))}
                            />
                            <span className="tgAttachmentMeta">
                              <span className="tgAttachmentName">{post.title}</span>
                              {post.date && <small className="tgDateTag num">{post.date}</small>}
                            </span>
                          </label>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
              {!!dateSelected.length && (
                <button type="button" className="primary full tgPrimaryBtn" disabled={busy} onClick={() => void work(() => readMessages(
                  datePage.posts.filter(post => dateSelected.includes(post.id)).map(post => post.url)))}>
                  {tr(busy ? "telegram.readingAttachments" : "telegram.viewMultiple", { count: dateSelected.length })}
                </button>
              )}
              {datePage.next_before != null && (
                <button type="button" className="textBtn" disabled={busy} onClick={() => void work(() => readDates(datePage.next_before))}>
                  {tr("telegram.searchEarlier")}
                </button>
              )}
              {datePage.truncated && datePage.next_before == null && <p className="mutedSmall">{tr("telegram.historyLimit")}</p>}
            </div>
          )}

          {notice && <p className="notice" role="status">{tr(notice.key, "params" in notice ? notice.params : undefined)}</p>}
          {made > 0 && (
            <button type="button" className="primary full tgPrimaryBtn" disabled={busy} onClick={() => added(made)}>
              {tr("telegram.done", { count: made })}
            </button>
          )}
          <div className="tgSecondaryBar">
            <button type="button" className="textBtn" disabled={busy} onClick={() => void work(async () => {
              await call("resolve_page", { url: scope });
            })}>
              <ExternalLink size={14} aria-hidden="true" />
              {tr("telegram.open")}
            </button>
            {!scopeOnly && (
              <button type="button" className="textBtn" disabled={busy} onClick={() => setRange(false)}>
                <ArrowLeft size={14} aria-hidden="true" />
                {tr("telegram.backLinks")}
              </button>
            )}
          </div>
        </>
      ) : (
        <div className="tgCard tgIntroCard">
          <div className="tgIntroHead">
            <span className="tgBrandIcon" aria-hidden="true"><Send size={15} /></span>
            <small className="tgModeHint">{tr(authorizedOnly ? "telegram.private" : "telegram.public")}</small>
          </div>
          <div className="tgActionBar isInline">
            <button type="button" className="primary full tgPrimaryBtn" disabled={busy} onClick={() => void work(() => readMessages(normalizedUrls))}>
              {tr(busy ? "telegram.readingAttachments" : normalizedUrls.length > 1 ? "telegram.viewMultiple" : "telegram.viewOne", { count: normalizedUrls.length })}
            </button>
            {normalizedUrls.length === 1 && (
              <button type="button" className="tgSecondaryActionBtn" disabled={busy} onClick={() => void work(async () => {
                const res = await call<{ saved?: number }>("telegram_web_open", { url: normalizedUrls[0] });
                if (res?.saved && res.saved > 0) added(made + res.saved);
              })}>
                <Globe size={14} aria-hidden="true" />
                网页授权下载（支持私有群/大文件）
              </button>
            )}
            {scope && (
              <button type="button" className="tgSecondaryActionBtn" disabled={busy} onClick={() => setRange(true)}>
                <Calendar size={14} aria-hidden="true" />
                {tr("telegram.searchDate")}
              </button>
            )}
          </div>
          {normalizedUrls.length === 1 && (
            <TelegramMtprotoPanel
              targetUrl={normalizedUrls[0]}
              busy={busy}
              work={work}
              added={added}
              downloadOptions={() => options() as Record<string, unknown>}
            />
          )}
        </div>
      )}
    </section>
  );
}
