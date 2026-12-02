import { useEffect, useRef, useState } from "react";
import { call, type MobilePrefs } from "./bridge";
import type { MobileCompletionAction } from "./completion-action";
import { ComposerError, useComposerText } from "./composer-text";

export interface Format { id:number; label:string; kind:string; group:string; height:number; width?:number; live?:boolean }
interface Episode { id:string; label:string; current:boolean }
export interface Media { key:string; title:string; formats:Format[]; episodes:Episode[]; access?:string; canAuthorize?:boolean; source?:string }
export type Picks = Record<string,number>;
const QUALITY_KEY = "media-quality-max";
let cachedQuality: number | null = null;
export const qualityLimit = () => {
  const stored = localStorage.getItem(QUALITY_KEY);
  if (stored !== null) return Number(stored) || 0;
  return cachedQuality ?? 0;
};
export function syncQualityLimit(value: number) {
  const normalized = Number.isFinite(value) && value > 0 ? Math.min(4320, Math.round(value)) : 0;
  cachedQuality = normalized;
  try { localStorage.setItem(QUALITY_KEY, String(normalized)); } catch { /* Ignore storage quota issues. */ }
}
export async function loadQualityPreference(): Promise<number> {
  const legacy = Number(localStorage.getItem(QUALITY_KEY)) || 0;
  try {
    const prefs = await call<MobilePrefs>("mobile_prefs_get");
    const nativeValue = Number(prefs?.media_quality_max) || 0;
    if (nativeValue > 0) {
      syncQualityLimit(nativeValue);
      return nativeValue;
    }
    if (legacy > 0) {
      await call("mobile_prefs_set", { media_quality_max: legacy }).catch(() => {});
      cachedQuality = legacy;
      return legacy;
    }
    cachedQuality = 0;
    return 0;
  } catch {
    return legacy;
  }
}
export async function saveQualityPreference(value: number): Promise<void> {
  const normalized = Number.isFinite(value) && value > 0 ? Math.min(4320, Math.round(value)) : 0;
  syncQualityLimit(normalized);
  await call("mobile_prefs_set", { media_quality_max: normalized }).catch(() => {});
}
export function groups(media:Media) {
  const all = new Map<string,Format[]>();
  for (const f of media.formats) {
    const key=f.group || "main";
    const row=all.get(key);
    if (row) row.push(f); else all.set(key,[f]);
  }
  return all;
}
function pixels(row:Format) {
  const label = Number(row.label.match(/(?:^|\s)([1-9]\d{2,3})\s*p\b/i)?.[1]);
  if (label > 0) return label;
  const width=row.width ?? 0;
  return width>0 && row.height>0 ? Math.min(width,row.height) : row.height;
}
function preferred(rows:Format[],cap:number) {
  if (!cap) return rows[0];
  let withinCap: { row:Format; size:number } | undefined;
  let lowest: { row:Format; size:number } | undefined;
  for (const row of rows) {
    const size=pixels(row);
    if (size<=0) continue;
    if (size<=cap && (!withinCap || size>withinCap.size)) withinCap={row,size};
    if (!lowest || size<lowest.size) lowest={row,size};
  }
  return withinCap?.row || lowest?.row || rows[0];
}
function initial(media:Media,cap:number):Picks {
  const picks:Picks={};
  for (const [group,rows] of groups(media)) picks[group]=preferred(rows,cap).id;
  return picks;
}
const current = (media:Media) => media.episodes.find(e=>e.current)?.id || "";
let nextRequest=0;
type MediaStage =
  | { key: "media.reading" | "media.creating" }
  | { key: "media.adding"; params: { current: number; total: number } };

export function useMediaDownload() {
  const tr = useComposerText();
  const [view,setView]=useState<Media>();
  const [episodes,setEpisodes]=useState<string[]>([]);
  const [picks,setPicks]=useState<Picks>({});
  const active=useRef(""), stopped=useRef(false), completed=useRef(new Set<string>());
  const account=useRef<{url:string;key:string} | undefined>(undefined);
  const [stage,setStage]=useState<MediaStage>();
  function cancel() {
    stopped.current=true;
    if (active.current) void call("media_cancel",{request:active.current}).catch(()=>{});
  }
  useEffect(()=>()=>cancel(),[]);
  function reset() {setView(undefined);setEpisodes([]);setPicks({});completed.current.clear();account.current=undefined;setStage(undefined);}
  function start() {stopped.current=false;}
  async function inspect(url:string,enhanced:boolean,episode="") {
    if (stopped.current) return;
    const request=String(++nextRequest);
    active.current=request;
    setStage({ key: "media.reading" });
    try {
      const accountKey=account.current?.url===url?account.current.key:undefined;
      const raw=await call<Media|null>("media_inspect",{request,url,episode,enhanced,accountKey});
      if (raw && !stopped.current) {
        if (accountKey) account.current={url,key:raw.key};
        return {...raw,formats:raw.formats||[],episodes:raw.episodes||[]};
      }
    } finally {if (active.current===request) active.current="";setStage(undefined);}
  }
  function show(media:Media,retainSelection=false) {
    setView(media);setPicks(initial(media,qualityLimit()));
    const defaultId=current(media);
    if (!retainSelection || !media.episodes.length) {setEpisodes([defaultId]);return;}
    const available=new Set(media.episodes.map(e=>e.id));
    setEpisodes(prior=>{
      const kept=prior.filter(id=>available.has(id));
      return kept.length || !prior.length ? kept : [defaultId];
    });
  }
  async function authorize(url:string,enhanced:boolean) {
    if (!view || !await call<boolean>("media_authorize",{key:view.key}) || stopped.current) return;
    account.current={url,key:view.key};
    const media=await inspect(url,enhanced,current(view));
    if(media) {show(media,true);return media;}
  }
  async function enqueue(url:string,enhanced:boolean,options:object & {completion_action?:MobileCompletionAction},
    chosen?:Media,resolved?:Media,inheritedAction?:MobileCompletionAction):Promise<number|null> {
    const base=chosen || resolved || await inspect(url,enhanced);
    if (!base || stopped.current) return null;
    const baseId=current(base), selected=chosen?episodes:[baseId], formats=chosen?picks:initial(base,qualityLimit());
    if (!selected.length) throw new ComposerError("error.noEpisodes");
    const entries=selected.includes(baseId)?[baseId,...selected.filter(id=>id!==baseId)]:selected;
    if (selected.includes(baseId) && !base.formats.length) {show(base,!!chosen);return null;}
    if (chosen && base.formats.length && !Object.values(formats).some(id=>id>=0)) throw new ComposerError("error.noMedia");
    let count=0;
    for (const id of entries) {
      if(stopped.current) return null;
      const prefix=JSON.stringify([url,id]);
      if(completed.current.has(prefix)) continue;
      const media=id===baseId?base:await inspect(url,enhanced,id);
      if (!media || stopped.current) return null;
      if (!media.formats.length) {
        show(media,true);
        const item = media.episodes.find(e => e.current)?.label;
        throw item ? new ComposerError("error.mediaUnavailable", { item }) : new ComposerError("error.mediaUnavailableCurrent");
      }
      const selectedIds=Object.values(formats).filter(f=>f>=0);
      const baseFormat=base.formats.find(f=>f.id===selectedIds[0]);
      const ids=id===baseId?selectedIds:Array.from(groups(media).values()).map(rows=>
        (baseFormat && rows.find(f=>f.label===baseFormat.label) || preferred(rows,baseFormat ? pixels(baseFormat) : qualityLimit())).id);
      const taskOptions = entries.length === 1 && ids.length === 1 && inheritedAction && inheritedAction !== "none"
        && options.completion_action === undefined ? { ...options, completion_action: inheritedAction } : options;
      setStage(entries.length > 1
        ? { key: "media.adding", params: { current: entries.indexOf(id) + 1, total: entries.length } }
        : { key: "media.creating" });
      try {
        for (const f of ids) {
          if(stopped.current) return null;
          const identity=prefix+":"+f;
          if(completed.current.has(identity))continue;
          await call("media_add",{key:media.key,format:f,options:taskOptions});
          completed.current.add(identity);count++;
        }
        completed.current.add(prefix);
      } finally {setStage(undefined);}
    }
    return count;
  }
  const stageText = stage ? tr(stage.key, "params" in stage ? stage.params : undefined) : "";
  return {view,picks,setPicks,episodes,setEpisodes,stage:stageText,cancel,start,reset,inspect,show,authorize,enqueue};
}
