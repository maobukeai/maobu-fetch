import { useState } from "react";
import { groups, type Media, type Picks } from "./media";
import { ToggleSwitch } from "./components/ToggleSwitch";
import { useComposerText } from "./composer-text";

interface Props {
  media:Media; picks:Picks; choose:(p:Picks)=>void; ids:string[]; select:(ids:string[])=>void;
  authorize:()=>void; preview:(id:string)=>void; busy:boolean; isX:boolean; resume:boolean;
}
export function MediaPicker({media,picks,choose,ids,select,authorize,preview,busy,isX,resume}:Props) {
  const tr = useComposerText();
  const [search,setSearch]=useState(""), [limit,setLimit]=useState(40);
  const rows=media.episodes.filter(e=>e.label.toLowerCase().includes(search.trim().toLowerCase()));
  const all=Array.from(groups(media));
  return <section className="mediaPicker" aria-label={tr("picker.options")}>
    {media.title && <h3>{media.title}</h3>}
    {media.formats.some(f=>f.live) && <small>{tr("picker.liveHint")}</small>}
    {isX && media.source && media.formats.length>0 && <div className="between"><small>{tr("picker.source", { source: media.source })}</small>
      {media.canAuthorize && <button type="button" className="textBtn" onClick={authorize} disabled={busy}>{tr("picker.openX")}</button>}</div>}
    {media.access && <div className="access">
      {media.access && <p>{media.access}</p>}
      {isX && media.canAuthorize && <small>{tr(resume ? "picker.xResume" : "picker.xChoose")}</small>}
      {media.canAuthorize && <button type="button" onClick={authorize} disabled={busy}>
        {tr(isX ? "picker.openX" : media.source === "Telegram" ? "picker.openTelegram" : "picker.retryOfficial")}</button>}
    </div>}
    {all.map(([group,formats],index)=><div className="mediaGroup" key={group}>
      {all.length>1 && <ToggleSwitch
        label={formats[0].kind==="image"?formats[0].label:tr("picker.item", { count: index + 1 })}
        checked={picks[group]>=0}
        disabled={busy}
        onChange={checked=>choose({...picks,[group]:checked?formats[0].id:-1})} />}
      {(all.length===1 || formats.length>1) && <label className="field">{tr(media.source === "Telegram" && formats.length===1 ? "picker.video" : "picker.quality")}
        <select value={picks[group]} disabled={busy || picks[group]<0} onChange={e=>choose({...picks,[group]:Number(e.target.value)})}>
          {picks[group]<0 && <option value={-1}>{tr("picker.unselected")}</option>}
          {formats.map((f,i)=><option value={f.id} key={f.id}>{i===0 && formats.length>1 ? tr("picker.best", { label: f.label }) : f.label}</option>)}</select></label>}
    </div>)}
    {media.episodes.length>0 && <>
      <div className="between"><strong>{tr("picker.episodes", { count: ids.length, total: media.episodes.length })}</strong>
        <button className="textBtn" disabled={busy} onClick={()=>select(ids.length===media.episodes.length?[]:media.episodes.map(e=>e.id))}>
          {tr(ids.length===media.episodes.length ? "files.deselectAll" : "files.selectAll")}</button></div>
      {media.episodes.length>20 && <label className="field">{tr("picker.findEpisode")}<input value={search} onChange={e=>{setSearch(e.target.value);setLimit(40);}} placeholder={tr("picker.episodesHint")}/></label>}
      <div className="choices episodes">{rows.slice(0,limit).map(e=><div className="episode" key={e.id}>
        <label><input type="checkbox" checked={ids.includes(e.id)} disabled={busy}
          onChange={v=>select(v.target.checked?[...ids,e.id]:ids.filter(id=>id!==e.id))}/><span>{e.label}</span></label>
        <button className="textBtn" disabled={busy||e.current} onClick={()=>preview(e.id)}>{tr(e.current ? "picker.currentQuality" : "picker.viewQuality")}</button></div>)}
        {!rows.length && <p>{tr("picker.noEpisodes")}</p>}
        {rows.length>limit && <button className="textBtn" onClick={()=>setLimit(limit+40)}>{tr("picker.moreEpisodes")}</button>}</div>
    </>}
  </section>;
}
