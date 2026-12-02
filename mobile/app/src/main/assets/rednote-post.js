(() => {
  const wait = {done:false};
  if (location.protocol !== "https:" || !["rednote.com", "www.rednote.com"].includes(location.hostname)) return wait;
  const path = location.pathname.replace(/^\/[a-z]{2}(?:-[a-zA-Z]{2})?(?=\/)/, "");
  const page = location.origin + location.pathname;
  if (/^\/(?:login|404|verify|captcha)(?:\/|$)/.test(path)) return {done:true,page};
  const expected = "__MAOBU_REDNOTE_ID__";
  const match = /^\/(?:explore|discovery\/item|user\/profile\/[^/]+)\/([A-Za-z0-9_-]{1,96})\/?$/.exec(path);
  if (!match || !expected || match[1] !== expected) return wait;
  const note = window.__INITIAL_STATE__?.note?.noteDetailMap?.[expected]?.note;
  if (!note || String(note.noteId || note.id || "") !== expected || !["normal", "video"].includes(note.type)) return wait;
  const visible = el => !!el?.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  if (![...document.querySelectorAll("img.ssr-first-image, #noteContainer img, #noteContainer video, .note-container video")].some(visible)) return wait;

  const drm = value => ["drm", "hasDrm", "has_drm", "isDrm"].some(field => value?.[field] === true || value?.[field] === 1);
  const noDownload = value => value?.allowDownload === false || value?.allowDownload === 0 || value?.downloadDisabled === true;
  const video = note.video;
  const title = String(note.title || note.desc || "").slice(0, 240);
  const output = {noteId:expected, title, type:note.type, allowDownload:!noDownload(note) && !noDownload(video),
    drm:drm(note) || drm(video) || drm(video?.media) || [...document.querySelectorAll("#noteContainer video, .note-container video")].some(v => v.mediaKeys)};
  const result = {done:true,id:expected,page,note:output};
  if (!output.allowDownload || output.drm) return result;

  const address = value => {
    if (typeof value !== "string" || value.length > 4096) return undefined;
    try {
      const u = new URL(value);
      if (!['http:', 'https:'].includes(u.protocol) || u.port || u.username || u.password ||
          !/(^|\.)(rednotecdn|xhscdn)\.com$/.test(u.hostname)) return undefined;
      return value;
    } catch (_) { return undefined; }
  };
  if (note.type === "normal") {
    if (!Array.isArray(note.imageList) || !note.imageList.length || note.imageList.length > 64) return wait;
    output.imageList = note.imageList.map(img => ({urlDefault:address(img.urlDefault),url:address(img.url),
      width:Number(img.width)||undefined,height:Number(img.height)||undefined,
      infoList:Array.isArray(img.infoList) ? img.infoList.slice(0,4).map(v => ({imageScene:String(v.imageScene||"").slice(0,24),url:address(v.url)})) : []}));
  } else {
    const stream = video?.media?.stream;
    if (!stream || typeof stream !== "object") return wait;
    const selected = {};
    for (const codec of ["h264", "h265", "h266", "av1", "ef4", "ef5", "EF4", "EF5"]) {
      if (!Array.isArray(stream[codec])) continue;
      if (stream[codec].some(drm)) return {...result,note:{...output,drm:true}};
      selected[codec] = stream[codec].slice(0,8).map(v => ({masterUrl:address(v.masterUrl),url:address(v.url),
        backupUrls:Array.isArray(v.backupUrls)?v.backupUrls.slice(0,2).map(address):[],
        width:Number(v.width)||undefined,height:Number(v.height)||undefined,size:Number(v.size)||undefined,
        audioCodec:String(v.audioCodec||"").slice(0,24),qualityType:String(v.qualityType||"").slice(0,24),videoBitrate:Number(v.videoBitrate)||undefined}));
    }
    output.video={media:{stream:selected},capa:{duration:Number(video?.capa?.duration)||undefined}};
  }
  return JSON.stringify(result).length < 180_000 ? result : wait;
})()
