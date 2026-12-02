// Runs in the source page's isolated WebView. The final expression returns data to its caller.
(() => {
  const protectedMedia = [...document.querySelectorAll('video,audio')].some(el => el.mediaKeys);
  if (protectedMedia) return { protectedMedia: true, items: [] };
  const items = [];
  const add = (url, ext, label, kind = 'http', audioUrl = '') => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || items.some(i => i.url === url) || items.length >= 100) return;
    items.push({ url, ext, label, kind, ...(audioUrl ? {audioUrl} : {}) });
  };
  const host = location.hostname.toLowerCase();
  const isDouyin = /(?:^|\.)(?:ies)?douyin\.com$/.test(host);
  const isYouTube = /(?:^|\.)youtube\.com$/.test(host);
  const isBilibili = /(?:^|\.)bilibili\.com$/.test(host);
  const id = /\/(?:video|note|slides)\/(\d+)/.exec(location.pathname)?.[1] ||
    new URLSearchParams(location.search).get('vid') || new URLSearchParams(location.search).get('modal_id') || '';
  const expected = '__MAOBU_ID__';
  let mediaSource = false;
  if (isDouyin && expected && id !== expected) return { items: [] };
  const title = (document.querySelector('meta[property="og:title"]')?.content || document.title || '').trim().slice(0,150);
  const codec = f => {
    const raw = f.codecs || /codecs="([^",]+)/i.exec(f.mimeType || '')?.[1] || '';
    return /^(avc|h264)/i.test(raw) ? 'H.264' : /^(hev|hvc)/i.test(raw) ? 'H.265' :
      /^(av01|av1)/i.test(raw) ? 'AV1' : /^(vp09|vp9)/i.test(raw) ? 'VP9' : raw.split('.')[0].slice(0,16);
  };
  const rank = (a,b) => (b.height||0) - (a.height||0) || Number(codec(b)==='H.264') - Number(codec(a)==='H.264');
  if (isYouTube) {
    const videoId = new URLSearchParams(location.search).get('v') ||
      /\/(?:shorts|embed|live)\/([\w-]+)/.exec(location.pathname)?.[1];
    const player = window.ytInitialPlayerResponse;
    const data = player?.streamingData;
    if (videoId && videoId === player?.videoDetails?.videoId && player?.playabilityStatus?.status === 'OK' && data) {
      if (data.licenseInfos?.length || player.playabilityStatus?.drmFamilies?.length) return {protectedMedia:true, items:[]};
      for (const f of (data.formats || [])) {
        if (!f?.url || f.drmFamilies?.length || !/^video\/(?:mp4|webm)\b/i.test(f.mimeType || '')) continue;
        if (!f.audioQuality && !f.audioChannels && !/\b(mp4a|opus|vorbis)\b/i.test(f.mimeType)) continue;
        const ext = /webm/i.test(f.mimeType) ? 'webm' : 'mp4';
        add(f.url, ext, [f.qualityLabel, ext.toUpperCase()].filter(Boolean).join(' · '));
      }
      const adaptive = (data.adaptiveFormats || []).filter(f => f && !f.drmFamilies?.length &&
        /^https?:\/\//i.test(f.url || '') && !f.signatureCipher && !f.cipher);
      const audio = adaptive.filter(f => /^audio\/mp4\b/i.test(f.mimeType)).sort((a,b) =>
        Number(!!b.audioTrack?.audioIsDefault) - Number(!!a.audioTrack?.audioIsDefault) || (b.bitrate||0)-(a.bitrate||0))[0];
      if (audio) for (const f of adaptive.filter(f => /^video\/mp4\b/i.test(f.mimeType)).sort(rank)) {
        add(f.url,'mp4',[f.qualityLabel || '视频',codec(f),'MP4 含音频'].filter(Boolean).join(' · '),'tracks',audio.url);
      }
      add(data.hlsManifestUrl,'ts','HLS 播放清单','hls');
      add(data.dashManifestUrl,'mp4','DASH 播放清单','dash');
    }
  }
  if (isBilibili) {
    const requested = /\/video\/(BV[\w]+|av\d+)(?:\/|$)/i.exec(location.pathname)?.[1];
    const mobile = window.__INITIAL_STATE__?.video;
    const part = Number(new URLSearchParams(location.search).get('p') || 1);
    if (requested && mobile && (requested === mobile.viewInfo?.bvid || requested === 'av'+mobile.viewInfo?.aid)
        && part === Number(mobile.p) && mobile.playUrlInfo?.length === 1 && !mobile.error && !mobile.is_drm) {
      const url = mobile.playUrlInfo[0]?.url;
      if (typeof url === 'string' && /^https?:\/\//.test(url)) {
        const ext = /\.(mp4|flv)$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase();
        if (ext) add(url,ext,'手机播放画质 · '+ext.toUpperCase());
      }
    }
    const video = window.__INITIAL_STATE__?.videoData;
    const play = window.__playinfo__?.data;
    if (requested && (requested === video?.bvid || requested === 'av' + video?.aid) && play) {
      // A list with several durl entries is sequential, not independent qualities.
      const direct = f => {
        const url = f?.baseUrl || f?.base_url || '';
        return url.startsWith('//') ? 'https:'+url : /^https?:\/\//i.test(url) ? url : '';
      };
      const clear = f => f && !f.drm && !f.contentProtection && !f.content_protection;
      const audio = (play.dash?.audio || []).filter(f => clear(f) && direct(f) && /^audio\/mp4\b/i.test(f.mimeType || f.mime_type))
        .sort((a,b) => (b.bandwidth||0)-(a.bandwidth||0))[0];
      if (audio && !play.drm && !play.is_drm) for (const f of (play.dash?.video || []).filter(clear).sort(rank)) {
        if (/^video\/mp4\b/i.test(f.mimeType || f.mime_type))
          add(direct(f),'mp4', [f.height ? f.height+'p' : '视频', codec(f), '含音频'].filter(Boolean).join(' · '),
            'tracks',direct(audio));
      }
      if (play.durl?.length === 1) {
        const url = play.durl[0]?.url;
        const format = (play.format || '').toLowerCase();
        if (format.includes('mp4') || format.includes('flv')) {
          const ext = format.includes('flv') ? 'flv' : 'mp4';
          add(url,ext,'单文件 · ' + ext.toUpperCase());
        }
      }
    }
  }
  const imageUrl = image => {
    const urls = image?.url_list || image?.urlList;
    if (!Array.isArray(urls)) return null;
    const url = urls.find(u => typeof u === 'string' && /^(?:https?:)?\/\//i.test(u));
    return url?.startsWith('//') ? 'https:' + url : url;
  };
  if (isDouyin && id) {
    // Only extract a gallery when the data identifies the specific requested work.
    const work = value => {
      if (!value || typeof value !== 'object') return;
      if (String(value.aweme_id || value.awemeId || '') === id && Array.isArray(value.images)) {
        value.images.forEach((img,i) => {
          const url = imageUrl(img);
          if (url) add(url, /\.webp/i.test(url) ? 'webp' : /\.png/i.test(url) ? 'png' : 'jpg', '图片 ' + (i+1));
        });
      }
    };
    const seen = new Set();
    const scan = (obj, depth) => {
      if (!obj || typeof obj !== 'object' || seen.has(obj) || depth > 12 || seen.size > 5000) return;
      seen.add(obj);
      work(obj);
      for (const v of Object.values(obj)) scan(v, depth + 1);
    };
    scan(window._ROUTER_DATA);
    const render = document.getElementById('RENDER_DATA');
    if (render && render.textContent.length < 4e6) try { scan(JSON.parse(decodeURIComponent(render.textContent))); } catch {}
    // SSR can stream JSON records as numbered flight rows. Read just the data
    // rows containing this ID instead of evaluating script text.
    if (!items.length && Array.isArray(window.__pace_f)) {
      let budget = 4_000_000;
      for (const chunk of window.__pace_f) {
        const payload = Array.isArray(chunk) ? chunk[1] : null;
        if (typeof payload !== 'string') continue;
        if ((budget -= payload.length) < 0) break;
        if (!payload.includes(id)) continue;
        for (const row of payload.split('\n')) {
          const json = row.replace(/^[a-f\d]+:/i,'').trim();
          if (json.startsWith('{') || json.startsWith('[')) try { scan(JSON.parse(json)); } catch {}
        }
      }
    }
  }
  if (!items.length && !(isDouyin && /\/(?:note|slides)\//.test(location.pathname))) {
    const visible = [...document.querySelectorAll('video,audio')].filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    });
    visible.sort((a,b) => Number(a.paused) - Number(b.paused));
    // A feed can preload recommendations. Keep only the focused work on Douyin.
    for (const el of (isYouTube || isBilibili ? [] : isDouyin ? visible.slice(0,1) : visible)) {
      const url = el.currentSrc || el.src || el.querySelector('source')?.src;
      if (!url) continue;
      const p = new URL(url, document.baseURI).pathname.toLowerCase();
      const type = el.querySelector('source')?.type || '';
      const ext = /\.m3u8$/.test(p) ? 'ts' : /\.webm$/.test(p) || /webm/i.test(type) ? 'webm' :
        /\.mp3$/.test(p) ? 'mp3' : /\.mpd$/.test(p) ? 'mp4' : el.tagName === 'AUDIO' ? 'm4a' : 'mp4';
      const kind = /\.m3u8$/.test(p) || /mpegurl/i.test(type) ? 'hls' :
        /\.mpd$/.test(p) || /dash\+xml/i.test(type) ? 'dash' : 'http';
      add(url, ext, el.tagName === 'AUDIO' ? '当前音频' : '当前视频', kind);
    }
    mediaSource = !items.length && (!isDouyin || host === 'open.douyin.com') && visible.some(el => el.currentSrc?.startsWith('blob:'));
    if (mediaSource) {
      // MediaSource players attach an in-memory URL. Offer only full manifests requested by
      // this document during playback; individual fragments are never presented as videos.
      for (const resource of performance.getEntriesByType('resource').reverse()) {
        let url;
        try { url = new URL(resource.name); } catch { continue; }
        if (/(?:^|[\/.\-_])(?:ads?|advertising|preroll|vast)(?:[\/.\-_]|$)/i.test(url.hostname + url.pathname)) continue;
        const hls = /\.m3u8$/i.test(url.pathname) || /mpegurl/i.test(resource.contentType || '');
        const dash = /\.mpd$/i.test(url.pathname) || /dash\+xml/i.test(resource.contentType || '');
        if (!hls && !dash) continue;
        const basename = url.pathname.split('/').pop().slice(0,48);
        add(url.href, hls ? 'ts' : 'mp4', (hls ? 'HLS' : 'DASH') + ' · ' + url.hostname + '/' + basename, hls ? 'hls' : 'dash');
      }
    }
  }
  return { title, items, mediaSource };
})()
