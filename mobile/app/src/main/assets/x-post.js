(function readXPost(id) {
  'use strict';
  function link(s) { try { return new URL(s, location.href); } catch (_) { return null; } }
  function xHost(host) { return /^(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com$/i.test(host); }
  function postId(url) {
    return url && url.protocol === 'https:' && xHost(url.hostname) && (/(?:^|\/)status(?:es)?\/(\d+)(?:\/|$)/.exec(url.pathname)||[])[1];
  }
  if (!/^\d{1,24}$/.test(id) || !xHost(location.hostname)) return {state:'foreign'};
  if (/\/i\/flow\/login|^\/login\b/.test(location.pathname)) return {state:'login'};
  if (postId(location) !== id) return {state:'navigation'};
  function accessMessage(text) {
    if (/\b(?:verify your age|confirm your age|age[- ]restrict(?:ed|ion)|age verification|at least 18 years old)\b|(?:验证|确认|驗證|確認).{0,8}(?:年龄|年齡)|(?:年龄|年齡).{0,4}(?:限制|受限|验证|驗證)|(?:年满|年滿|未满|未滿|至少)\s*18\s*[岁歲]/i.test(text)) return 'age';
    if (/(?:sign|log) in to (?:view|see|continue)|(?:登录|登入).{0,12}(?:查看|继续|繼續|瀏覽)/i.test(text)) return 'login';
    if (/sensitive content|sensitive media|content warning|敏感(?:内容|媒体|內容|媒體)|内容警告|內容警告/i.test(text)) return 'confirm';
    return '';
  }
  var dialog=document.querySelector('[role="dialog"][aria-modal="true"]');
  if(dialog && dialog.getClientRects().length) {
    var prompt=(dialog.innerText||'').slice(0,2000);
    var promptState=accessMessage(prompt);
    if(promptState) return {state:promptState};
    if(dialog.querySelector('input[autocomplete="username"],[data-testid="loginButton"]') ||
        /sign in|log in|登录|登入/i.test(prompt)) return {state:'login'};
  }
  var article = Array.from(document.querySelectorAll('article')).find(function (node) {
    return Array.from(node.querySelectorAll('a[href] time')).some(function(time) {
      var anchor=time.closest('a');
      return time.closest('article') === node && postId(link(anchor.href)) === id;
    });
  });
  if (!article) {
    var main=document.querySelector('main') || document.body;
    var text=(main.innerText||'').slice(0,5000);
    var access=accessMessage(text);
    if (access) return {state:access};
    if (/something went wrong|try reloading|出了点问题|出错了|发生错误/i.test(text)) return {state:'error'};
    if (/doesn.t exist|has been deleted|not authorized|account is protected|不可用|帖子不存在|帖子已删除/i.test(text)) return {state:'unavailable'};
    if (main.querySelector('input[autocomplete="username"],[data-testid="loginButton"]') && /sign in to|log in to|登录.*(?:查看|继续)|登入.*(?:查看|繼續)/i.test(text)) return {state:'login'};
    return {state:'waiting'};
  }
  function belongs(node) {
    if (node.closest('article') !== article) return false;
    var quote=node.closest('[data-testid="quoteTweet"],div[role="link"]');
    if (quote && quote.matches('[data-testid="quoteTweet"]')) return false;
    if (!quote || quote===article) return true;
    return !Array.from(quote.querySelectorAll('a[href]')).some(function(a) { var status=postId(link(a.href)); return status && status!==id; });
  }
  function displayed(node) {
    for (var e=node;e && e!==article.parentElement;e=e.parentElement) {
      var css=getComputedStyle(e);
      if (e.hidden || e.inert || css.display==='none' || css.visibility==='hidden' || Number(css.opacity)===0 || /blur\((?!0(?:px)?\))/.test(css.filter||'')) return false;
    }
    var bounds=node.getBoundingClientRect(); return bounds.width>1 && bounds.height>1;
  }
  var guarded=Array.from(article.querySelectorAll('[data-testid*="ensitive"],[data-testid*="ombstone"],[data-testid*="nterstitial"],[data-testid="coverMediaComponent"],button,[role="button"]')).some(function(node){
    if (!belongs(node) || !displayed(node)) return false;
    var key=node.getAttribute('data-testid')||'', label=(node.innerText||node.getAttribute('aria-label')||'').trim();
    return /sensitive|tombstone|interstitial|coverMediaComponent/i.test(key) || /^(?:show|view anyway|show media|显示|展示|查看内容|仍要查看|顯示|檢視|mostrar|exibir|afficher|anzeigen|表示する|표시)$/i.test(label);
  });
  if (guarded) return {state:'confirm'};
  var items=[], groups=0, unique=new Set();
  function direct(raw,filter) {
    var u=link(raw); return u && u.protocol==='https:' && !u.username && !u.password && (!u.port||u.port==='443') && filter(u) ? u : null;
  }
  function videoId(u) {
    var m=/\/(?:ext_tw_video|amplify_video)(?:_thumb)?\/(\d+)(?:\/|$)/.exec(u.pathname);
    if(m) return m[1];
    m=/\/tweet_video(?:_thumb)?\/([\w-]+)(?:\.|\/|$)/.exec(u.pathname);
    return m ? m[1] : '';
  }
  function emit(url,kind,group,bitrate) {
    if (unique.has(url)||items.length>=128||url.length>12000) return;
    unique.add(url);items.push({url:url,kind:kind,group:group,bitrate:Number(bitrate)||0});
  }
  function addVideo(raw,group,rate,match,fromPerformance) {
    var u=direct(raw,function(v){ return v.hostname==='video.twimg.com' && /\.(?:m3u8|mp4)$/i.test(v.pathname); });
    if(!u || (match && videoId(u)!==match)) return;
    // The HLS player also requests audio-only and video-only child manifests and initialization chunks.
    if(fromPerformance && (/\/(?:pl|vid)\/(?:mp4a|aac)\//i.test(u.pathname) || /\/pl\/(?:avc1|hvc1|hev1|av01)\//i.test(u.pathname) ||
       /\/\d+\/\d+\/(?:[^/]+\/)*[^/]*\.mp4$/i.test(u.pathname))) return;
    emit(u.href,/\.m3u8$/i.test(u.pathname)?'hls':'http',group,rate);
  }
  function videoVariants(node, group) {
    var src=node.currentSrc||node.src||'', poster=direct(node.poster,function(u){return u.hostname==='pbs.twimg.com';});
    var resourceId=poster && videoId(poster);
    if(!resourceId) {
      var player=node.closest('[data-testid="videoPlayer"],[data-testid="videoComponent"]');
      var thumb=player && Array.from(player.querySelectorAll('img')).map(function(img){
        return direct(img.currentSrc||img.src,function(v){return v.hostname==='pbs.twimg.com' && /_thumb\//.test(v.pathname);});
      }).find(function(v){return v && videoId(v);});
      var directSrc=direct(src,function(v){return v.hostname==='video.twimg.com';});
      resourceId=(thumb && videoId(thumb)) || (directSrc && videoId(directSrc));
    }
    if(src) addVideo(src,group,0,'');
    if(!resourceId) return;
    // The visible player's own component can expose format choices even when its video uses a blob.
    // Only accept video URLs belonging to the media ID printed on this player's actual poster.
    var seen=new Set(), inspected=0;
    function inspect(value,depth) {
      if (!value || typeof value!=='object' || seen.has(value) || depth>7 || inspected++>500) return;
      seen.add(value);
      if (Array.isArray(value)) { value.slice(0,40).forEach(function(v){inspect(v,depth+1);});return; }
      if(typeof value.url==='string') addVideo(value.url,group,value.bitrate,resourceId);
      ['video_info','videoInfo','videoConfig','variants','videoVariants','playbackSources','media','mediaDetails','mediaEntity','video','source','sources','config','player','props'].forEach(function(k){inspect(value[k],depth+1);});
    }
    for(var e=node;e && e!==article;e=e.parentElement) {
      var key=Object.keys(e).find(function(k){return /^__react(?:Fiber|Props|InternalInstance)\$/.test(k);});
      var owner=key && e[key];
      for(var i=0;owner && i<10;i++,owner=owner.return) {
        inspect(owner.memoizedProps||owner.pendingProps||owner,0);
      }
    }
    performance.getEntriesByType('resource').forEach(function(entry){addVideo(entry.name,group,0,resourceId,true);});
  }
  Array.from(article.querySelectorAll('video,[data-testid="tweetPhoto"] img')).forEach(function(node){
    if(!belongs(node) || !displayed(node)) return;
    if(node.tagName==='VIDEO') {
      if(node.mediaKeys) return;
      videoVariants(node,++groups);return;
    }
    var u=direct(node.currentSrc||node.src,function(v){return v.hostname==='pbs.twimg.com' && v.pathname.indexOf('/media/')===0;});
    if(!u) return;
    var anchor=node.closest('a[href]');if(anchor && postId(link(anchor.href))!==id) return;
    emit(u.href,'image',++groups,0);
  });
  var title=article.querySelector('[data-testid="tweetText"]');
  return {state:items.length?'ready':'waiting',id:id,title:title?(title.innerText||'').slice(0,220):'',items:items};
})
