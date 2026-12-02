import { useState } from "react";
import { call } from "./bridge";
import { ComposerError, useComposerText } from "./composer-text";
import { bytes } from "./model";
import { telegramMessageLink, telegramScopeUrl } from "../../src/media-page-url";
import { normalizeTelegramUrl } from "../../src/telegram-downloads";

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
  const message = telegramMessageLink(normalizeTelegramUrl(value));
  return message?.kind === "authorized";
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

function OpenPost({ post, review, busy, work, fetched }: Pick<Props, "busy" | "work"> & {
  post: Post; review: Review; fetched: (message: string) => void;
}) {
  const tr = useComposerText();
  if (!post.canOpen) return null;
  return <button type="button" className="textBtn" disabled={busy} onClick={() => void work(async () => {
    const result = await call<{ message?: string }>("telegram_open", { key: review.key, post: post.id });
    if (result?.message) fetched(result.message);
  })}>{tr("telegram.open")}</button>;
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
  const [pendingMessage, setPendingMessage] = useState(resumeMessage || "");
  const [imported, setImported] = useState(0);

  const available = review ? postAttachments(review.posts).filter(file => !submitted.includes(file.id)) : [];
  const made = submitted.length + imported;
  const issues = !!review?.error || !!review?.posts.some(post => !!post.error);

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
  const returnFromTelegram = pendingMessage && <div className="telegramPost" aria-label={tr("telegram.importGroup")}>
    <p>{shareHelp}</p>
    <div className="tools">
      <button type="button" className="textBtn" disabled={busy} onClick={() => void work(async () => {
        if (!await call<boolean | null>("telegram_pick_saved", { message: pendingMessage })) return;
        setPendingMessage("");
        if (!available.length) added(made + 1);
        else {
          setImported(count => count + 1);
          setNotice({ key: "telegram.imported" });
        }
      })}>{tr("telegram.pickSaved")}</button>
      <button type="button" className="textBtn" disabled={busy} onClick={() => void work(async () => {
        await call("telegram_cancel_import", { message: pendingMessage });
        setPendingMessage("");
      })}>{tr("telegram.cancelImport")}</button>
    </div>
  </div>;

  if (review) return <section aria-label={tr("telegram.attachments")} className="mediaPicker" aria-busy={busy}>
    {review.error && <p className="error" role="alert">{review.error}</p>}
    {notice && <p role="status">{tr(notice.key, "params" in notice ? notice.params : undefined)}</p>}
    {returnFromTelegram}
    {!pendingMessage && review.posts.some(post => post.canOpen) && <p className="muted">{shareHelp}</p>}
    {available.length > 0 && <div className="between"><strong>{tr("telegram.selected", { count: selected.length, total: available.length })}</strong>
      <button className="textBtn" disabled={busy} onClick={() => setSelected(selected.length === available.length
        ? [] : available.map(file => file.id))}>{tr(selected.length === available.length ? "files.deselectAll" : "telegram.selectAll")}</button></div>}
    <div className="choices" aria-label={tr("telegram.downloadable")}>
      {review.posts.map(post => <div className="telegramPost" key={post.id}>
        {review.posts.length > 1 && <strong>{post.title}</strong>}
        {post.error && <p>{post.error}</p>}
        <OpenPost post={post} review={review} busy={busy} work={work} fetched={setPendingMessage}/>
        {post.attachments.map(file => <label key={file.id}>
          <input type="checkbox" checked={selected.includes(file.id)} disabled={busy || submitted.includes(file.id)}
            onChange={event => setSelected(toggle(selected, file.id, event.target.checked))}/>
          <span>{file.filename}<small>{tr(`page.${file.kind}`)}{file.bytes ? ` · ${bytes(file.bytes)}` : ""}
            {submitted.includes(file.id) ? ` · ${tr("telegram.submitted")}` : ""}</small></span>
        </label>)}
      </div>)}
    </div>
    {!!selected.length && <button className="primary full composeAction" disabled={busy} onClick={() => void work(queue)}>
      {tr(busy ? "telegram.adding" : selected.length === available.length ? "telegram.downloadAll" : "telegram.downloadSelected", { count: selected.length })}</button>}
    {datePage && <button className="textBtn" disabled={busy} onClick={backToMessages}>{tr("telegram.backDates")}</button>}
    {made > 0 && <button className="textBtn" disabled={busy} onClick={() => added(made)}>{tr("telegram.done")}</button>}
  </section>;

  return <section aria-label={tr("telegram.downloads")} className="mediaPicker" aria-busy={busy}>
    {returnFromTelegram}
    {range ? <>
      <div className="pair">
        <label className="field">{tr("telegram.dateFrom")}<input type="date" disabled={busy} value={from} onChange={event => {
          setFrom(event.target.value); setDatePage(undefined);
        }}/></label>
        <label className="field">{tr("telegram.dateTo")}<input type="date" disabled={busy} value={to} min={from} onChange={event => {
          setTo(event.target.value); setDatePage(undefined);
        }}/></label>
      </div>
      <div className="tools" aria-label={tr("telegram.datePresets")}>
        <button type="button" className="textBtn" disabled={busy} onClick={() => applyPreset(0)}>{tr("telegram.today")}</button>
        <button type="button" className="textBtn" disabled={busy} onClick={() => applyPreset(7)}>{tr("telegram.lastWeek")}</button>
        <button type="button" className="textBtn" disabled={busy} onClick={() => applyPreset(30)}>{tr("telegram.lastMonth")}</button>
      </div>
      <button className="primary full" disabled={busy || !from || !to || from > to} onClick={() => void work(() => readDates())}>
        {tr(busy ? "telegram.readingHistory" : "telegram.searchPublic")}</button>
      {datePage && <>
        {datePage.error && <p role="alert" className="error">{datePage.error}</p>}
        {!pendingMessage && datePage.posts.some(post => post.canOpen) && <p className="muted">{shareHelp}</p>}
        {!datePage.posts.length && <p>{tr("telegram.noInRange")}</p>}
        <div className="choices" aria-label={tr("telegram.inRange")}>
          {datePage.posts.map(post => <div className="telegramPost" key={post.id}>
            {post.error ? <><p>{post.error}</p><OpenPost post={post} review={datePage} busy={busy} work={work} fetched={setPendingMessage}/></> :
              <label><input type="checkbox" disabled={busy} checked={dateSelected.includes(post.id)}
                onChange={event => setDateSelected(toggle(dateSelected, post.id, event.target.checked))}/>
              <span>{post.title}<small>{post.date}</small></span></label>}
          </div>)}
        </div>
        {!!dateSelected.length && <button className="primary full" disabled={busy} onClick={() => void work(() => readMessages(
          datePage.posts.filter(post => dateSelected.includes(post.id)).map(post => post.url)))}>
          {tr(busy ? "telegram.readingAttachments" : "telegram.viewMultiple", { count: dateSelected.length })}</button>}
        {datePage.next_before != null && <button className="textBtn" disabled={busy} onClick={() => void work(() => readDates(datePage.next_before))}>
          {tr("telegram.searchEarlier")}</button>}
        {datePage.truncated && datePage.next_before == null && <p>{tr("telegram.historyLimit")}</p>}
      </>}
      <button className="textBtn" disabled={busy} onClick={() => void work(async () => {
        await call("resolve_page", { url: scope });
      })}>{tr("telegram.open")}</button>
      {!scopeOnly && <button className="textBtn" disabled={busy} onClick={() => setRange(false)}>{tr("telegram.backLinks")}</button>}
    </> : <>
      <small>{tr(authorizedOnly ? "telegram.private" : "telegram.public")}</small>
      <button className="primary full composeAction" disabled={busy} onClick={() => void work(() => readMessages(normalizedUrls))}>
        {tr(busy ? "telegram.readingAttachments" : normalizedUrls.length > 1 ? "telegram.viewMultiple" : "telegram.viewOne", { count: normalizedUrls.length })}</button>
      {scope && <button className="textBtn" disabled={busy} onClick={() => setRange(true)}>{tr("telegram.searchDate")}</button>}
    </>}
  </section>;
}
