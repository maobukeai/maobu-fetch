(() => {
  const pageHosts = new Set([
    "www.kuaishou.com", "kuaishou.com", "m.kuaishou.com", "v.kuaishou.com",
    "m.gifshow.com", "chenzhongtech.com", "v.m.chenzhongtech.com"
  ]);
  if (location.hostname === "captcha.zt.kuaishou.com" ||
      (pageHosts.has(location.hostname) && /^\/login(?:\/|$)/.test(location.pathname))) {
    return {done: true, access: true};
  }
  const work = /^\/(?:fw\/photo|short-video)\/([a-z\d_-]{5,64})\/?$/i.exec(location.pathname);
  const guestShare = /^kph[a-z0-9]{5}\.m\.chenzhongtech\.com$/.test(location.hostname)
    && location.pathname.startsWith("/fw/photo/");
  if (location.protocol !== "https:" || !(pageHosts.has(location.hostname) || guestShare) || !work) return {done: false};
  const expected = "__MAOBU_ATLAS_ID__";
  if (expected && work[1] !== expected) return {done: true};
  const active = document.querySelector(".swiper-slide-active .player");
  if (!active || !active.getClientRects().length) return {done: false};
  const images = new Map();
  for (const img of active.querySelectorAll("img")) {
    const source = img.currentSrc || img.getAttribute("src");
    if (!source) continue;
    try {
      const url = new URL(source, location.href);
      if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash ||
          !/(^|\.)(yximgs|kwimgs)\.com$/.test(url.hostname) || !url.pathname.startsWith("/ufile/atlas/")) continue;
      if (!images.has(url.pathname)) images.set(url.pathname, url.href);
    } catch (_) {}
  }
  if (!images.size || images.size > 64) return {done: false};
  const key = [...images.keys()].join("\n");
  const now = Date.now();
  const previous = window.__maobuAtlasObservation;
  if (previous?.key !== key) {
    window.__maobuAtlasObservation = {key, now};
    return {done: false};
  }
  if (now - previous.now < 650) return {done: false};
  const title = document.querySelector('meta[property="og:title"]')?.content || document.title;
  return {done: true, id: work[1], page: location.origin + location.pathname,
    title: title.slice(0, 240), items: [...images.values()]};
})()
