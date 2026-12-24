// Read only the requested work from the state and same-origin/CORS responses of the official player.
(function (expected) {
  var output = {items: [], title: ''};
  var allowed = /(?:^|\.)(?:douyin|iesdouyin)\.com$/i;
  if (!allowed.test(location.hostname)) return output;
  var workId = /\/(?:video|note|slides)\/(\d+)(?:\/|$)/.exec(location.pathname);
  var params = new URL(location.href).searchParams;
  var current = (workId && workId[1]) || params.get('vid') ||
      params.get('modal_id') || params.get('aweme_id') || params.get('item_id');
  if (current !== expected) return output;
  var embed = location.hostname === 'open.douyin.com' && location.pathname === '/player/video';
  function normalizeUrl(value) {
    return typeof value === 'string' && /^(?:https?:)?\/\//i.test(value)
      ? (value.indexOf('//') === 0 ? 'https:' : '') + value : '';
  }
  function addresses(value) {
    var single = normalizeUrl(value);
    if (single) return [single];
    var list = value && (value.url_list || value.urlList || value.src_list);
    var https = [], http = [], seenUrls = new Set();
    for (var i = 0; Array.isArray(list) && i < list.length && https.length + http.length < 16; i++) {
      var candidate = list[i];
      var found = typeof candidate === 'string' ? [normalizeUrl(candidate)] : addresses(candidate);
      for (var j = 0; j < found.length; j++) {
        var u = found[j];
        if (!u || seenUrls.has(u)) continue;
        seenUrls.add(u);
        if (/^https:\/\//i.test(u)) https.push(u);
        else http.push(u);
      }
    }
    return https.concat(http).slice(0, 8);
  }
  function address(value) {
    var list = addresses(value);
    return list.length ? list[0] : '';
  }
  function positive(value) { return typeof value === 'number' && value > 0 ? Math.round(value) : 0; }
  function video(addr, width, height, rate, name, codec, audio) {
    var list = addresses(addr);
    if (!list.length) return;
    var url = list[0], alternates = list.slice(1);
    var known=output.items.find(function (f) {return f.url === url;});
    if (known) {
      if (audio && !known.acodec) known.acodec=audio;
      if (alternates.length) {
        var merged = (known.alternates || []).slice();
        alternates.forEach(function (alt) {
          if (alt !== known.url && merged.indexOf(alt) < 0 && merged.length < 7) merged.push(alt);
        });
        if (merged.length) known.alternates = merged;
      }
      return;
    }
    var w = positive((addr || {}).width) || positive(width), h = positive((addr || {}).height) || positive(height);
    var label = w && h ? w + '×' + h : (name || '官方播放画质');
    if (codec) label += ' · ' + codec;
    if (rate) label += ' · ' + Math.round(rate / 1000) + ' kbps';
    var entry = {url: url, label: label, height: w && h ? Math.min(w,h) : h, bitrate: rate, acodec:audio || null, kind: 'http', ext: 'mp4'};
    if (alternates.length) entry.alternates = alternates;
    output.items.push(entry);
  }
  function item(value) {
    if (String(value.aweme_id || value.awemeId || '') !== expected) return;
    if (value.prevent_download || (value.aweme_control && value.aweme_control.can_download === false)) {
      output.denied = true; return;
    }
    if (value.desc) output.title = String(value.desc).slice(0,150);
    var author=value.author || value.authorInfo;
    if (author && typeof author.nickname === 'string') output.uploader=author.nickname.slice(0,180);
    if (author && typeof (author.sec_uid || author.secUid) === 'string') output.uploader_id=(author.sec_uid || author.secUid).slice(0,256);
    var created=value.create_time || value.createTime;
    if (Number.isSafeInteger(created) && created>0) output.create_time=created;
    var images = value.images || value.image_post_info && value.image_post_info.images;
    if (Array.isArray(images) && images.length) {
      if (images.length > 300) return;
      var album = [];
      for (var i=0; i<images.length; i++) {
        var image = images[i] || {}, url = address(image.display_image || image);
        if (!url) return;
        var ext = /\.(avif|webp|png|jpeg|jpg)(?:$|[~?!])/i.exec(new URL(url).pathname);
        album.push({url:url, label:'图片 '+(i+1), kind:'image', ext:ext ? ext[1].toLowerCase() : 'jpg', index:i+1});
      }
      output.items = album; output.structured = true; return;
    }
    var v = value.video;
    if (!v) return;
    if (v.is_drm || v.isDrm || v.drm_info || v.drmInfo) {output.drm = true; return;}
    var formats = v.bit_rate || v.bitRateList || v.bitRate || [];
    if (Array.isArray(formats)) formats.slice(0,60).forEach(function (f) {
      if (!f || f.is_drm || f.isDrm || f.drm_info || f.drmInfo) return;
      var descriptor = String(f.codec_type || f.codecType || f.format || f.gear_name || f.gearName || '');
      var codec = /(?:avc|h.?264)/i.test(descriptor) ? 'H.264' : /(?:hevc|h.?265|bytevc1)/i.test(descriptor) ||
          f.is_h265 === 1 || f.isH265 === true ? 'H.265' : /av0?1/i.test(descriptor) ? 'AV1' : '';
      var extra = f.video_extra || f.videoExtra;
      if (typeof extra === 'string' && extra.length <= 65536) {
        try { extra = JSON.parse(extra); } catch (ignored) { extra = null; }
      }
      var audio = f.audio_codec || f.audioCodec || (extra && extra.audio_profile);
      if (typeof audio !== 'string' || !/^(?:aac(?:[_.-][a-z0-9]+)*|mp4a(?:\.[0-9]+)*|opus|mp3|ac3|eac3|flac|none)$/i.test(audio)) audio = null;
      video(f.play_addr || f.playAddr, f.width, f.height, positive(f.bit_rate || f.bitRate), f.gear_name || f.gearName, codec, audio);
    });
    video(v.play_addr || v.playAddr, v.width, v.height, 0);
    video(v.play_addr_h264 || v.playAddrH264, v.width, v.height, 0, 'H.264', 'H.264');
    video(v.play_addr_265 || v.playAddr265, v.width, v.height, 0, 'H.265', 'H.265');
    output.structured = output.items.length > 0;
  }
  var seen = new Set();
  function scan(obj, depth) {
    if (!obj || typeof obj !== 'object' || depth > 14 || seen.size > 6000 || seen.has(obj)) return;
    seen.add(obj);
    item(obj);
    Object.keys(obj).slice(0,400).forEach(function (key) { scan(obj[key],depth+1); });
  }
  scan(window._ROUTER_DATA,0);
  var render = document.getElementById('RENDER_DATA');
  if (render && render.textContent.length < 4000000) {
    try { scan(JSON.parse(decodeURIComponent(render.textContent)),0); } catch (ignored) {}
  }
  // The official player itself requests detail for this work. Read its GET
  // result through the browser under the page's existing origin and session.
  var cache = window.__maobuDouyinWork;
  if (!cache || cache.id !== expected) cache = window.__maobuDouyinWork = {id:expected, requests:{}};
  if (cache.response) scan(cache.response,0);
  if ((!output.structured || output.items.some(function(f){return f.kind==='http' && !f.acodec;})) && !cache.response && !output.denied && !output.drm) {
    performance.getEntriesByType('resource').filter(function (entry) {
      return entry.initiatorType === 'fetch' || entry.initiatorType === 'xmlhttprequest';
    }).slice(-180).some(function (entry) {
      var url = new URL(entry.name,location.href);
      if (url.protocol !== 'https:' || !allowed.test(url.hostname) || url.pathname !== '/aweme/v1/web/aweme/detail/' ||
          url.searchParams.get('aweme_id') !== expected || cache.requests[url.href]) return false;
      cache.requests[url.href] = true;
      fetch(url.href,{credentials:'include'}).then(function (r) {
        if (r.status === 401 || r.status === 403) cache.restricted = true;
        return r.ok ? r.json() : null;
      }).then(function (d) {
        if (d && d.aweme_detail) cache.response = d.aweme_detail;
        else if (d && /请登录|需要登录|身份验证|login required/i.test(String(d.status_msg || ''))) cache.restricted = true;
      }).catch(function(){});
      return true;
    });
  }
  if (!output.structured && Array.isArray(window.__pace_f)) {
    window.__pace_f.slice(0,100).forEach(function (chunk) {
      var text = Array.isArray(chunk) ? chunk[1] : null;
      if (typeof text !== 'string' || text.length > 4000000 || text.indexOf(expected) < 0) return;
      text.split('\n').forEach(function (line) {try {scan(JSON.parse(line.replace(/^[a-f0-9]+:/i,'')),0);} catch (ignored) {}});
    });
  }
  if (!output.items.length && !output.drm && !output.denied && '__MAOBU_GALLERY__' !== 'yes') {
    var el = document.querySelector('video');
    if (el && el.mediaKeys) output.drm = true;
    else if (el) {
      var url = address(el.currentSrc || el.src);
      if (url) video(url, el.videoWidth, el.videoHeight, 0);
      if (embed && el.paused && !el.ended && !cache.started) {
        cache.started = true; el.muted = true;
        var play = el.play(); if (play && play.catch) play.catch(function(){});
      }
    }
  }
  output.title = output.title || (document.querySelector('meta[property="og:title"]') || {}).content || '';
  output.access = !output.items.length && (cache.restricted === true || Array.from(
      document.querySelectorAll('iframe[src*="captcha"],[id*="captcha"]')).some(function (el) {
        var bounds = el.getBoundingClientRect(); return bounds.width > 0 && bounds.height > 0;
      }));
  output.readPlayer = !!cache.response;
  return output;
})('__MAOBU_ID__')
