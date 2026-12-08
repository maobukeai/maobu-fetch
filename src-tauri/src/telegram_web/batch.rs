//! Self-contained Shadow-DOM batch media selector overlay injected into Desktop Telegram Web K.
//! Keeps WebView2 fully isolated (`SetIsWebMessageEnabled(false)`) while letting users
//! scan loaded chat media (honoring `noforwards`) and trigger official downloads sequentially.

pub(super) const BATCH_OVERLAY_JS: &str = r#"(function(){
if(window.__maobuDesktopBatchMounted)return;
window.__maobuDesktopBatchMounted=true;
function boot(){
  if(location.origin!=='https://web.telegram.org')return;
  if(!document.body){setTimeout(boot,200);return;}
  if(document.getElementById('maobu-tg-batch-host'))return;

  var host=document.createElement('div');
  host.id='maobu-tg-batch-host';
  host.style.cssText='position:fixed;top:10px;right:14px;z-index:2147483647;font-family:"Segoe UI",system-ui,sans-serif;';
  var shadow=host.attachShadow({mode:'open'});
  shadow.innerHTML='<style>'
    +':host{all:initial;font-family:"Segoe UI",system-ui,sans-serif;}'
    +'.bar{display:flex;align-items:center;gap:6px;background:rgba(24,26,30,.94);color:#f3f4f6;border:1px solid rgba(255,255,255,.14);border-radius:8px;padding:6px 10px;box-shadow:0 6px 20px rgba(0,0,0,.35);font-size:12px;}'
    +'button{background:#2563eb;color:#fff;border:0;border-radius:5px;padding:4px 9px;font-size:12px;cursor:pointer;line-height:1.3;}'
    +'button.sec{background:rgba(255,255,255,.12);color:#e5e7eb;}'
    +'button.danger{background:#dc2626;}'
    +'button:disabled{opacity:.45;cursor:not-allowed;}'
    +'.panel{margin-top:6px;width:360px;max-height:460px;display:flex;flex-direction:column;gap:6px;background:rgba(24,26,30,.96);color:#f3f4f6;border:1px solid rgba(255,255,255,.14);border-radius:8px;padding:10px;box-shadow:0 10px 28px rgba(0,0,0,.45);font-size:12px;}'
    +'.panel.hidden{display:none;}'
    +'.row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}'
    +'.list{overflow-y:auto;max-height:290px;display:flex;flex-direction:column;gap:4px;border-top:1px solid rgba(255,255,255,.08);border-bottom:1px solid rgba(255,255,255,.08);padding:6px 0;}'
    +'.item{display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:5px;cursor:pointer;}'
    +'.item:hover{background:rgba(255,255,255,.06);}'
    +'.name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}'
    +'.meta{color:#9ca3af;font-size:11px;flex-shrink:0;}'
    +'.status{color:#93c5fd;font-size:11px;line-height:1.4;}'
    +'</style>'
    +'<div class="bar">'
    +'  <span>猫步批量</span>'
    +'  <button id="scanBtn">扫描本页媒体</button>'
    +'  <button id="stopBtn" class="danger" style="display:none">停止队列</button>'
    +'  <button id="toggleBtn" class="sec" style="display:none">收起</button>'
    +'</div>'
    +'<div id="panel" class="panel hidden">'
    +'  <div id="status" class="status"></div>'
    +'  <div class="row">'
    +'    <button id="fAll" class="sec">全选</button>'
    +'    <button id="fNone" class="sec">清空</button>'
    +'    <button id="fVid" class="sec">仅视频</button>'
    +'    <button id="fDoc" class="sec">仅文档</button>'
    +'    <button id="fImg" class="sec">仅图片</button>'
    +'  </div>'
    +'  <div id="list" class="list"></div>'
    +'  <div class="row" style="justify-content:space-between">'
    +'    <span id="countText" class="meta">已选 0 项</span>'
    +'    <button id="startBtn">排队下载已选</button>'
    +'  </div>'
    +'</div>';
  document.body.appendChild(host);

  var scanBtn=shadow.getElementById('scanBtn');
  var stopBtn=shadow.getElementById('stopBtn');
  var toggleBtn=shadow.getElementById('toggleBtn');
  var panel=shadow.getElementById('panel');
  var statusEl=shadow.getElementById('status');
  var listEl=shadow.getElementById('list');
  var countEl=shadow.getElementById('countText');
  var startBtn=shadow.getElementById('startBtn');

  var items=[];
  var selected=new Set();
  var queue=[];
  var activeItem=null;
  var totalPlanned=0;
  var doneCount=0;
  var skippedCount=0;
  var watchdog=null;

  function cleanText(s){return String(s||'').replace(/[\uE000-\uF8FF]/g,'').replace(/\s+/g,' ').trim();}
  function isValidMid(mid){return /^\d+$/.test(String(mid||''))&&Number(mid)>0;}
  function fullClick(node,x,y){
    if(!node)return;
    var r=node.getBoundingClientRect();
    var cx=typeof x==='number'?x:Math.max(4,Math.min(window.innerWidth-4,r.left+r.width/2));
    var cy=typeof y==='number'?y:Math.max(4,Math.min(window.innerHeight-4,r.top+r.height/2));
    node.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,view:window,clientX:cx,clientY:cy,button:0,buttons:1}));
    node.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,view:window,clientX:cx,clientY:cy,button:0,buttons:0}));
    node.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window,clientX:cx,clientY:cy,button:0,buttons:0}));
  }
  function isProtectedChat(){
    var chat=document.querySelector('.chat.active')||document;
    if(chat.classList&&chat.classList.contains('no-forwards'))return true;
    return !!chat.querySelector('.bubbles.no-forwards,.bubbles-inner.no-forwards');
  }
  function detectKind(el){
    if(el.querySelector('video,.video-time,.media-video,.document-ico.document-ico-mp4'))return 'video';
    if(el.querySelector('.audio,.audio-title,audio-element'))return 'audio';
    if(el.querySelector('.document-container,.document')){
      var dn=cleanText((el.querySelector('.document-name')||{}).textContent).toLowerCase();
      if(/\.(mp4|mkv|mov|webm|avi|ts|m4v)$/.test(dn))return 'video';
      if(/\.(mp3|flac|ogg|m4a|wav|aac)$/.test(dn))return 'audio';
      if(/\.(jpe?g|png|webp|gif|avif)$/.test(dn))return 'image';
      return 'document';
    }
    if(el.querySelector('.media-photo,.album-item-media,img.media-photo'))return 'image';
    return '';
  }
  function extractName(el,mid,kind){
    var docName=cleanText((el.querySelector('.document-name')||{}).textContent);
    if(docName)return docName.slice(0,90);
    var audioTitle=cleanText((el.querySelector('.audio-title')||{}).textContent);
    if(audioTitle)return audioTitle.slice(0,90);
    var msgNode=el.querySelector('.translatable-message')||el.querySelector('.message');
    if(msgNode){
      var clone=msgNode.cloneNode(true);
      clone.querySelectorAll('.time,.reactions-element,.document-container,.attachment').forEach(function(n){n.remove();});
      var txt=cleanText(clone.textContent);
      if(txt)return txt.slice(0,60);
    }
    return (kind==='video'?'视频':kind==='audio'?'音频':kind==='image'?'图片':'文件')+' #'+mid;
  }
  function extractMeta(el){
    var s=cleanText((el.querySelector('.document-size')||{}).textContent);
    if(s)return s.slice(0,40);
    var vt=cleanText((el.querySelector('.video-time')||{}).textContent);
    if(vt)return vt.slice(0,40);
    var as=cleanText((el.querySelector('.audio-subtitle')||{}).textContent);
    return as?as.slice(0,40):'';
  }
  function kindLabel(k){return k==='video'?'视频':k==='document'?'文档':k==='audio'?'音频':k==='image'?'图片':'媒体';}

  function updateCount(){
    countEl.textContent='已选 '+selected.size+' / '+items.length+' 项';
    startBtn.disabled=!!activeItem||selected.size===0;
  }
  function renderList(){
    listEl.innerHTML='';
    items.forEach(function(it){
      var lbl=document.createElement('label');
      lbl.className='item';
      var cb=document.createElement('input');
      cb.type='checkbox';
      cb.checked=selected.has(it.mid);
      cb.disabled=!!activeItem;
      cb.onchange=function(){
        if(cb.checked)selected.add(it.mid); else selected.delete(it.mid);
        updateCount();
      };
      var nm=document.createElement('span');
      nm.className='name';
      nm.title=it.name;
      nm.textContent='['+kindLabel(it.kind)+'] '+it.name;
      var mt=document.createElement('span');
      mt.className='meta';
      mt.textContent=it.meta;
      lbl.appendChild(cb);lbl.appendChild(nm);if(it.meta)lbl.appendChild(mt);
      listEl.appendChild(lbl);
    });
    updateCount();
  }

  function scanPage(){
    panel.classList.remove('hidden');
    toggleBtn.style.display='';
    toggleBtn.textContent='收起';
    if(isProtectedChat()){
      items=[];selected.clear();renderList();
      statusEl.textContent='该频道已开启防转发保护，猫步不绕过受保护内容。';
      return;
    }
    var chat=document.querySelector('.chat.active')||document;
    var seen={};items=[];selected.clear();
    var nodes=chat.querySelectorAll('.album-item[data-mid],.bubble[data-mid]');
    for(var i=0;i<nodes.length&&items.length<200;i++){
      var el=nodes[i];
      var mid=el.getAttribute('data-mid')||'';
      if(!isValidMid(mid)||seen[mid])continue;
      if(el.classList.contains('is-service')||el.classList.contains('is-sponsored')||el.classList.contains('no-forwards'))continue;
      if(el.classList.contains('bubble')&&el.querySelector('.album-item[data-mid]'))continue;
      var kind=detectKind(el);
      if(!kind)continue;
      seen[mid]=true;
      items.push({mid:mid,kind:kind,name:extractName(el,mid,kind),meta:extractMeta(el)});
      selected.add(mid);
    }
    renderList();
    statusEl.textContent=items.length
      ? '已扫描到 '+items.length+' 个本页媒体（频道向上滚动可加载更多旧消息）'
      : '未扫描到媒体，请先登录并进入目标频道、滚动加载消息后重试。';
  }

  function isDownloadLabel(raw){
    var t=cleanText(raw).toLowerCase();
    if(!t||t.indexOf('saved message')>=0||t.indexOf('收藏')>=0)return false;
    return /^(?:download|save(?:\s+(?:to\s+downloads|video|photo|file|as\.?\.?\.?))?|下载|保存(?:视频|图片|文件|到本地|到相册)?|另存为)$/.test(t)
      || t.indexOf('download')===0 || t.indexOf('下载')===0;
  }
  function findDownloadMenuItem(){
    var menus=document.querySelectorAll('#bubble-contextmenu .btn-menu-item,.btn-menu.active .btn-menu-item,.btn-menu.was-open .btn-menu-item,.contextmenu .btn-menu-item,[role="menuitem"]');
    for(var i=0;i<menus.length;i++){
      var m=menus[i];
      if(m.offsetParent===null)continue;
      if(m.querySelector('.tgico-download,.btn-menu-item-icon.tgico-download'))return m;
      var i18n=m.querySelector('[data-i18n]');
      if(i18n&&/download|save/i.test(i18n.getAttribute('data-i18n')||''))return m;
      var labelEl=m.querySelector('.btn-menu-item-text,.i18n');
      if(labelEl&&isDownloadLabel(labelEl.textContent))return m;
      if(isDownloadLabel(m.textContent)||isDownloadLabel(m.getAttribute('title'))||isDownloadLabel(m.getAttribute('aria-label')))return m;
    }
    return null;
  }
  function findViewerDownloadBtn(){
    var btns=document.querySelectorAll('.media-viewer-buttons button,.media-viewer-topbar button,.media-viewer-whole button');
    for(var i=0;i<btns.length;i++){
      var b=btns[i];
      if(b.offsetParent===null)continue;
      var cls=String(b.className||'');
      if(cls.indexOf('download')>=0||b.querySelector('.tgico-download'))return b;
      if(isDownloadLabel(b.getAttribute('title'))||isDownloadLabel(b.getAttribute('aria-label'))||isDownloadLabel(b.textContent))return b;
    }
    return null;
  }
  function findViewerCloseBtn(){
    var btns=document.querySelectorAll('.media-viewer-buttons button,.media-viewer-topbar button');
    for(var i=0;i<btns.length;i++){
      var b=btns[i];
      var cls=String(b.className||'');
      if(cls.indexOf('close')>=0||b.querySelector('.tgico-close')||/close|关闭/i.test(String(b.getAttribute('title')||b.getAttribute('aria-label')||'')))return b;
    }
    return null;
  }
  function closeMenu(){
    try{window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,bubbles:true}));}catch(e){}
    try{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,bubbles:true}));}catch(e){}
    try{var ov=document.querySelector('.btn-menu-overlay');if(ov)fullClick(ov,5,5);}catch(e){}
  }

  function findBubbleByMid(chat,mid){
    return chat.querySelector('.album-item[data-mid="'+mid+'"]')||chat.querySelector('.bubble[data-mid="'+mid+'"]');
  }
  function triggerOnElement(el){
    if(el.classList.contains('no-forwards')||el.classList.contains('is-sponsored'))return;
    closeMenu();
    try{el.scrollIntoView({block:'center'});}catch(e){}
    setTimeout(function(){
      var target=el.querySelector('.document,.attachment,.media-container,.bubble-content')||el;
      var rect=target.getBoundingClientRect();
      var cx=Math.max(10,Math.min(window.innerWidth-10,rect.left+rect.width/2));
      var cy=Math.max(10,Math.min(window.innerHeight-10,rect.top+rect.height/2));
      target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,view:window,clientX:cx,clientY:cy,button:2,buttons:2}));
      var tries=0;
      function pollMenu(){
        var btn=findDownloadMenuItem();
        if(btn){fullClick(btn);return;}
        tries++;
        if(tries<14){setTimeout(pollMenu,60);return;}
        closeMenu();
        var direct=el.querySelector('.preloader-download,.btn-icon.tgico-download,.document-ico,.document');
        if(direct){fullClick(direct);return;}
        var mediaClick=el.querySelector('button.video-play,.media-container,.attachment,video,img.media-photo');
        if(mediaClick){
          fullClick(mediaClick);
          var vtries=0;
          function pollViewer(){
            var dl=findViewerDownloadBtn();
            if(dl){
              fullClick(dl);
              setTimeout(function(){var cl=findViewerCloseBtn();if(cl)fullClick(cl);},600);
              return;
            }
            vtries++;
            if(vtries<20)setTimeout(pollViewer,100);
          }
          setTimeout(pollViewer,180);
        }
      }
      setTimeout(pollMenu,120);
    },180);
  }
  function triggerDownload(mid){
    if(isProtectedChat())return 'protected';
    if(!isValidMid(mid))return 'missing';
    var chat=document.querySelector('.chat.active')||document;
    var el=findBubbleByMid(chat,mid);
    if(el){
      if(el.classList.contains('no-forwards')||el.classList.contains('is-sponsored'))return 'protected';
      triggerOnElement(el);
      return 'triggered';
    }
    var scroller=chat.querySelector('.bubbles .scrollable-y,.bubbles .scrollable');
    if(!scroller)return 'missing';
    var targetNum=Number(mid);
    var seekStep=0;
    function seek(){
      var found=findBubbleByMid(chat,mid);
      if(found){triggerOnElement(found);return;}
      if(seekStep>=18)return;
      seekStep++;
      var mounted=chat.querySelectorAll('.bubble[data-mid]');
      var minM=Infinity,maxM=0;
      for(var i=0;i<mounted.length;i++){
        var v=Number(mounted[i].getAttribute('data-mid'));
        if(v>0){if(v<minM)minM=v;if(v>maxM)maxM=v;}
      }
      var delta=Math.max(500,(scroller.clientHeight||600)*0.85);
      if(targetNum<minM){scroller.scrollTop=Math.max(0,scroller.scrollTop-delta);}
      else if(targetNum>maxM){scroller.scrollTop=scroller.scrollTop+delta;}
      else{scroller.scrollTop=Math.max(0,scroller.scrollTop-(seekStep%2===0?delta:-delta));}
      setTimeout(seek,260);
    }
    seek();
    return 'triggered';
  }

  function clearWatchdog(){if(watchdog){clearTimeout(watchdog);watchdog=null;}}
  function finishQueue(msg){
    clearWatchdog();queue=[];activeItem=null;
    stopBtn.style.display='none';scanBtn.disabled=false;
    renderList();statusEl.textContent=msg;
  }
  function triggerNext(){
    clearWatchdog();
    activeItem=queue.shift()||null;
    if(!activeItem){
      finishQueue('批量导入完成：成功 '+doneCount+' 个'+(skippedCount?'（跳过 '+skippedCount+' 个）':''));
      return;
    }
    var idx=doneCount+skippedCount+1;
    statusEl.textContent='队列 '+idx+'/'+totalPlanned+' · 正在触发：'+activeItem.name+'…';
    var state=triggerDownload(activeItem.mid);
    if(state==='protected'){finishQueue('该频道或消息已开启防转发保护，已停止队列。');return;}
    if(state==='missing'){skippedCount++;setTimeout(triggerNext,600);return;}
    var expectedItem=activeItem;
    watchdog=setTimeout(function(){
      if(activeItem!==expectedItem)return;
      skippedCount++;
      statusEl.textContent='队列 '+idx+'/'+totalPlanned+' 等待超时，已跳过：'+expectedItem.name;
      setTimeout(triggerNext,600);
    },30000);
  }

  window.addEventListener('maobu-tg-batch-step',function(ev){
    if(!activeItem)return;
    var detail=ev&&ev.detail||{};
    if(detail.phase==='downloading'){
      clearWatchdog();
      var idx=doneCount+skippedCount+1;
      statusEl.textContent='队列 '+idx+'/'+totalPlanned+' · 正在接收：'+(detail.filename||activeItem.name);
    }else if(detail.phase==='saved'){
      clearWatchdog();doneCount++;
      statusEl.textContent='队列 '+(doneCount+skippedCount)+'/'+totalPlanned+' 已保存：'+(detail.filename||activeItem.name);
      setTimeout(triggerNext,700);
    }else if(detail.phase==='failed'){
      clearWatchdog();skippedCount++;
      statusEl.textContent='队列第 '+(doneCount+skippedCount)+' 项失败已跳过';
      setTimeout(triggerNext,700);
    }
  });

  scanBtn.onclick=scanPage;
  toggleBtn.onclick=function(){
    var hidden=panel.classList.toggle('hidden');
    toggleBtn.textContent=hidden?'展开':'收起';
  };
  stopBtn.onclick=function(){finishQueue('已停止批量队列（已完成 '+doneCount+' 个）。');};
  shadow.getElementById('fAll').onclick=function(){items.forEach(function(i){selected.add(i.mid);});renderList();};
  shadow.getElementById('fNone').onclick=function(){selected.clear();renderList();};
  shadow.getElementById('fVid').onclick=function(){selected.clear();items.forEach(function(i){if(i.kind==='video')selected.add(i.mid);});renderList();};
  shadow.getElementById('fDoc').onclick=function(){selected.clear();items.forEach(function(i){if(i.kind==='document')selected.add(i.mid);});renderList();};
  shadow.getElementById('fImg').onclick=function(){selected.clear();items.forEach(function(i){if(i.kind==='image')selected.add(i.mid);});renderList();};
  startBtn.onclick=function(){
    if(activeItem)return;
    queue=items.filter(function(i){return selected.has(i.mid);});
    if(!queue.length)return;
    totalPlanned=queue.length;doneCount=0;skippedCount=0;
    stopBtn.style.display='';scanBtn.disabled=true;
    renderList();triggerNext();
  };
}
if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',boot);}else{boot();}
})();"#;
