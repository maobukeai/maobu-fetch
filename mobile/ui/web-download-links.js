(() => {
  const maxResults = 200;
  const maxScan = 6000;
  const maxChars = 100000;
  const protectedHost = /(?:^|\.)(?:t\.me|telegram\.me|telegram\.dog|telegram\.org)$/i;
  if (protectedHost.test(location.hostname)) return { links: [], protectedMedia: true };
  const media = document.querySelectorAll("audio,video");
  for (let i = 0; i < media.length; i++) {
    if (media[i].mediaKeys) return { links: [], protectedMedia: true };
  }

  const known = /\.(?:mp4|mkv|avi|webm|mov|flv|ts|m4v|wmv|m3u8|mpd|mp3|flac|aac|ogg|opus|wav|m4a|wma|zip|rar|7z|tar|gz|bz2|xz|iso|tgz|exe|msi|apk|dmg|deb|rpm|pkg|jpg|jpeg|png|gif|webp|svg|bmp|ico|avif|doc|docx|pdf|txt|ppt|pptx|xls|xlsx|epub|mobi|md|torrent)$/i;
  const hash = /^urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})$/i;
  const elements = document.querySelectorAll("a[href],img[src],audio[src],video[src],audio source[src],video source[src]");
  const links = new Set();
  let totalChars = 0;
  let truncated = elements.length > maxScan;

  for (let i = 0; i < Math.min(elements.length, maxScan); i++) {
    const item = elements[i];
    const anchor = item.localName === "a";
    const raw = anchor ? item.getAttribute("href") : item.currentSrc || item.getAttribute("src");
    if (!raw || raw.length > 4096 || /[\x00-\x1f\x7f]/.test(raw)) continue;
    let value;
    try {
      const url = new URL(raw, document.baseURI);
      if (url.protocol === "magnet:") {
        if (!anchor || !url.searchParams.getAll("xt").some(part => hash.test(part))) continue;
      } else {
        if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password ||
            protectedHost.test(url.hostname)) continue;
        if (anchor && !item.hasAttribute("download") && !known.test(url.pathname)) continue;
        url.hash = "";
      }
      value = url.href;
    } catch {
      continue;
    }
    if (value.length > 4096 || links.has(value)) continue;
    if (links.size === maxResults || totalChars + value.length > maxChars) {
      truncated = true;
      break;
    }
    links.add(value);
    totalChars += value.length;
  }
  return { links: Array.from(links), truncated };
})();
