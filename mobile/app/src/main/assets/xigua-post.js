(() => {
  const wait = {done: false};
  const expected = "__MAOBU_ID__";
  if (location.protocol !== "https:" || location.hostname !== "m.ixigua.com") return wait;
  const match = location.pathname.match(/^\/(?:video\/|group\/|i)?(\d{15,22})\/?$/);
  if (!match || (expected && match[1] !== expected)) return wait;
  const id = match[1];
  const detail = window._SSR_DATA?.data?.storeState?.detail;
  const post = detail?.videoData?.result;
  if (!post || String(post.gid) !== id) return wait;
  if (!window.__maobuXiguaMuted) {
    window.__maobuXiguaMuted=true;
    document.addEventListener("play", event => {
      if (event.target instanceof HTMLVideoElement && event.target.closest(".xigua-detailvideo-video")) event.target.muted=true;
    }, true);
  }
  const stop = status => ({done:true,id,page:location.origin+location.pathname,status});
  if (detail.isForbiden?.result === true || post.is_private === true || post.pay_required === true) return stop("access");
  if (post.has_drm || post.is_drm || post.drm_info) return stop("drm");
  if (post.prevent_download === true || post.can_download === false) return stop("denied");
  const video = document.querySelector(".xigua-detailvideo-video video");
  if (video?.mediaKeys) return stop("drm");
  if (video && video.readyState >= 2 && video.videoWidth && video.videoHeight && video.currentSrc.startsWith("https://")) {
    // An app-only preview can have a different duration from the original work.
    if (!Number.isFinite(post.duration) || !Number.isFinite(video.duration) ||
        post.duration < 1 || Math.abs(post.duration-video.duration)>1.5) return stop("preview");
    return {...stop("ok"),title:String(post.title || "").slice(0,240),url:video.currentSrc,
      width:video.videoWidth,height:video.videoHeight,duration:video.duration,
      audio:video.webkitAudioDecodedByteCount > 0};
  }
  const shown = e => e && e.getBoundingClientRect().width && e.getBoundingClientRect().height &&
    getComputedStyle(e).display !== "none" && getComputedStyle(e).visibility !== "hidden";
  const modal = document.querySelector(".primary-modal");
  if (shown(modal)) {
    const stay = modal.querySelector("button.primary-modal__cancel");
    if (modal.innerText.includes("打开App看完整内容") && stay?.textContent.trim()==="否" && shown(stay)) stay.click();
    return wait;
  }
  const play = document.querySelector(".big-card-content .big-card-button");
  if (shown(play) && play.textContent.trim()==="立即播放" && !play.hasAttribute("data-maobu-played")) {
    play.setAttribute("data-maobu-played","");play.click();
  }
  return wait;
})()
