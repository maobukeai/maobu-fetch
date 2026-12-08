package app.maobu.fetch;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * In-page batch media scanner and sequential download queue for Telegram Web K.
 * Runs strictly inside the user's logged-in official Web K session and honors noforwards.
 */
final class TelegramWebBatch {
    private static final long START_TIMEOUT_MS = 45_000L;
    private static final long BETWEEN_ITEMS_DELAY_MS = 700L;

    private TelegramWebBatch() {}

    static final class Item {
        final String mid;
        final String kind;
        final String name;
        final String meta;

        Item(String mid, String kind, String name, String meta) {
            this.mid = mid;
            this.kind = kind;
            this.name = name;
            this.meta = meta;
        }

        String kindLabel() {
            switch (kind) {
                case "video": return "视频";
                case "document": return "文档";
                case "audio": return "音频";
                case "image": return "图片";
                default: return "媒体";
            }
        }
    }

    /** Injected into official Telegram Web K to scan loaded chat media and trigger official downloads. */
    static String batchScript() {
        return "(function(){"
                + "if(window.__maobuTgBatchReady)return;"
                + "window.__maobuTgBatchReady=true;"
                + "function cleanText(s){return String(s||'').replace(/[\\uE000-\\uF8FF]/g,'').replace(/\\s+/g,' ').trim();}"
                + "function isValidMid(mid){return /^\\d+$/.test(String(mid||''))&&Number(mid)>0;}"
                + "function fullClick(node,x,y){"
                + "  if(!node)return;"
                + "  var r=node.getBoundingClientRect();"
                + "  var cx=typeof x==='number'?x:Math.max(4,Math.min(window.innerWidth-4,r.left+r.width/2));"
                + "  var cy=typeof y==='number'?y:Math.max(4,Math.min(window.innerHeight-4,r.top+r.height/2));"
                + "  var opts={bubbles:true,cancelable:true,view:window,clientX:cx,clientY:cy,button:0,buttons:1};"
                + "  node.dispatchEvent(new MouseEvent('mousedown',opts));"
                + "  node.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,view:window,clientX:cx,clientY:cy,button:0,buttons:0}));"
                + "  node.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window,clientX:cx,clientY:cy,button:0,buttons:0}));"
                + "}"
                + "function isProtectedChat(){"
                + "  var chat=document.querySelector('.chat.active')||document;"
                + "  if(chat.classList&&chat.classList.contains('no-forwards'))return true;"
                + "  if(chat.querySelector('.bubbles.no-forwards,.bubbles-inner.no-forwards'))return true;"
                + "  return false;"
                + "}"
                + "function detectKind(el){"
                + "  if(el.querySelector('video,.video-time,.media-video,.document-ico.document-ico-mp4'))return 'video';"
                + "  if(el.querySelector('.audio,.audio-title,audio-element'))return 'audio';"
                + "  if(el.querySelector('.document-container,.document')){"
                + "    var dn=cleanText((el.querySelector('.document-name')||{}).textContent).toLowerCase();"
                + "    if(/\\.(mp4|mkv|mov|webm|avi|ts|m4v)$/.test(dn))return 'video';"
                + "    if(/\\.(mp3|flac|ogg|m4a|wav|aac)$/.test(dn))return 'audio';"
                + "    if(/\\.(jpe?g|png|webp|gif|avif)$/.test(dn))return 'image';"
                + "    return 'document';"
                + "  }"
                + "  if(el.querySelector('.media-photo,.album-item-media,img.media-photo'))return 'image';"
                + "  return '';"
                + "}"
                + "function extractName(el,mid,kind){"
                + "  var docName=cleanText((el.querySelector('.document-name')||{}).textContent);"
                + "  if(docName)return docName.slice(0,90);"
                + "  var audioTitle=cleanText((el.querySelector('.audio-title')||{}).textContent);"
                + "  if(audioTitle)return audioTitle.slice(0,90);"
                + "  var msgNode=el.querySelector('.translatable-message')||el.querySelector('.message');"
                + "  if(msgNode){"
                + "    var clone=msgNode.cloneNode(true);"
                + "    clone.querySelectorAll('.time,.reactions-element,.document-container,.attachment').forEach(function(n){n.remove();});"
                + "    var txt=cleanText(clone.textContent);"
                + "    if(txt)return txt.slice(0,60);"
                + "  }"
                + "  var prefix=kind==='video'?'视频':kind==='audio'?'音频':kind==='image'?'图片':'文件';"
                + "  return prefix+' #'+mid;"
                + "}"
                + "function extractMeta(el){"
                + "  var s=cleanText((el.querySelector('.document-size')||{}).textContent);"
                + "  if(s)return s.slice(0,40);"
                + "  var vt=cleanText((el.querySelector('.video-time')||{}).textContent);"
                + "  if(vt)return vt.slice(0,40);"
                + "  var as=cleanText((el.querySelector('.audio-subtitle')||{}).textContent);"
                + "  if(as)return as.slice(0,40);"
                + "  return '';"
                + "}"
                + "window.__maobuScanChatMedia=function(){"
                + "  if(isProtectedChat())return JSON.stringify({protected:true,chatTitle:'',items:[]});"
                + "  var chat=document.querySelector('.chat.active')||document;"
                + "  var title=cleanText((chat.querySelector('.chat-info .peer-title,.top .peer-title')||{}).textContent);"
                + "  var seen={};"
                + "  var items=[];"
                + "  var nodes=chat.querySelectorAll('.album-item[data-mid],.bubble[data-mid]');"
                + "  for(var i=0;i<nodes.length&&items.length<200;i++){"
                + "    var el=nodes[i];"
                + "    var mid=el.getAttribute('data-mid')||'';"
                + "    if(!isValidMid(mid)||seen[mid])continue;"
                + "    if(el.classList.contains('is-service')||el.classList.contains('is-sponsored')||el.classList.contains('no-forwards'))continue;"
                + "    if(el.classList.contains('bubble')&&el.querySelector('.album-item[data-mid]'))continue;"
                + "    var kind=detectKind(el);"
                + "    if(!kind)continue;"
                + "    seen[mid]=true;"
                + "    items.push({mid:mid,kind:kind,name:extractName(el,mid,kind),meta:extractMeta(el)});"
                + "  }"
                + "  return JSON.stringify({protected:false,chatTitle:title,items:items});"
                + "};"
                + "function isDownloadLabel(raw){"
                + "  var t=cleanText(raw).toLowerCase();"
                + "  if(!t)return false;"
                + "  if(t.indexOf('saved message')>=0||t.indexOf('收藏')>=0)return false;"
                + "  return /^(?:download|save(?:\\s+(?:to\\s+downloads|video|photo|file|as\\.?\\.?\\.?))?|下载|保存(?:视频|图片|文件|到本地|到相册)?|另存为)$/.test(t)"
                + "    || t.indexOf('download')===0 || t.indexOf('下载')===0;"
                + "}"
                + "function findDownloadMenuItem(){"
                + "  var menus=document.querySelectorAll('#bubble-contextmenu .btn-menu-item,.btn-menu.active .btn-menu-item,.btn-menu.was-open .btn-menu-item,.contextmenu .btn-menu-item,[role=\"menuitem\"]');"
                + "  for(var i=0;i<menus.length;i++){"
                + "    var m=menus[i];"
                + "    if(m.offsetParent===null)continue;"
                + "    if(m.querySelector('.tgico-download,.btn-menu-item-icon.tgico-download'))return m;"
                + "    var i18n=m.querySelector('[data-i18n]');"
                + "    if(i18n&&/download|save/i.test(i18n.getAttribute('data-i18n')||''))return m;"
                + "    var labelEl=m.querySelector('.btn-menu-item-text,.i18n');"
                + "    if(labelEl&&isDownloadLabel(labelEl.textContent))return m;"
                + "    if(isDownloadLabel(m.textContent)||isDownloadLabel(m.getAttribute('title'))||isDownloadLabel(m.getAttribute('aria-label')))return m;"
                + "  }"
                + "  return null;"
                + "}"
                + "function findViewerDownloadBtn(){"
                + "  var btns=document.querySelectorAll('.media-viewer-buttons button,.media-viewer-topbar button,.media-viewer-whole button');"
                + "  for(var i=0;i<btns.length;i++){"
                + "    var b=btns[i];"
                + "    if(b.offsetParent===null)continue;"
                + "    var cls=String(b.className||'');"
                + "    if(cls.indexOf('download')>=0||b.querySelector('.tgico-download'))return b;"
                + "    if(isDownloadLabel(b.getAttribute('title'))||isDownloadLabel(b.getAttribute('aria-label'))||isDownloadLabel(b.textContent))return b;"
                + "  }"
                + "  return null;"
                + "}"
                + "function findViewerCloseBtn(){"
                + "  var btns=document.querySelectorAll('.media-viewer-buttons button,.media-viewer-topbar button');"
                + "  for(var i=0;i<btns.length;i++){"
                + "    var b=btns[i];"
                + "    var cls=String(b.className||'');"
                + "    if(cls.indexOf('close')>=0||b.querySelector('.tgico-close')||/close|关闭/i.test(String(b.getAttribute('title')||b.getAttribute('aria-label')||'')))return b;"
                + "  }"
                + "  return null;"
                + "}"
                + "function closeContextMenu(){"
                + "  try{window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,bubbles:true}));}catch(e){}"
                + "  try{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,bubbles:true}));}catch(e){}"
                + "  try{var ov=document.querySelector('.btn-menu-overlay');if(ov)fullClick(ov,5,5);}catch(e){}"
                + "}"
                + "function pickSafeBubbleTarget(el){"
                + "  var cands=[el.querySelector('.time'),el.querySelector('.bubble-content'),el.querySelector('.message'),el];"
                + "  for(var i=0;i<cands.length;i++){"
                + "    var c=cands[i];"
                + "    if(!c)continue;"
                + "    var r=c.getBoundingClientRect();"
                + "    if(r.width<4||r.height<4)continue;"
                + "    var pts=[[r.right-Math.min(12,r.width/3),r.bottom-Math.min(10,r.height/3)],[r.left+Math.min(14,r.width/3),r.top+Math.min(10,r.height/3)],[r.left+r.width/2,r.top+r.height/2]];"
                + "    for(var j=0;j<pts.length;j++){"
                + "      var px=Math.max(4,Math.min(window.innerWidth-4,pts[j][0]));"
                + "      var py=Math.max(4,Math.min(window.innerHeight-4,pts[j][1]));"
                + "      var hit=document.elementFromPoint(px,py);"
                + "      if(hit&&el.contains(hit)&&!hit.closest('a,button,input,reaction-element,.reaction'))return {node:hit,x:px,y:py};"
                + "    }"
                + "  }"
                + "  var fb=el.querySelector('.bubble-content')||el;"
                + "  var fr=fb.getBoundingClientRect();"
                + "  return {node:fb,x:Math.max(4,Math.min(window.innerWidth-4,fr.left+fr.width/2)),y:Math.max(4,Math.min(window.innerHeight-4,fr.top+fr.height/2))};"
                + "}"
                + "function findBubbleByMid(chat,mid){"
                + "  return chat.querySelector('.album-item[data-mid=\"'+mid+'\"]')||chat.querySelector('.bubble[data-mid=\"'+mid+'\"]');"
                + "}"
                + "function triggerOnElement(el){"
                + "  if(el.classList.contains('no-forwards')||el.classList.contains('is-sponsored'))return;"
                + "  closeContextMenu();"
                + "  try{el.scrollIntoView({block:'center'});}catch(e){}"
                + "  var isTouch=document.documentElement.classList.contains('is-touch')||document.documentElement.classList.contains('is-mobile');"
                + "  setTimeout(function(){"
                + "    var target=el.querySelector('.document,.attachment,.media-container,.bubble-content')||el;"
                + "    var rect=target.getBoundingClientRect();"
                + "    var cx=Math.max(10,Math.min(window.innerWidth-10,rect.left+rect.width/2));"
                + "    var cy=Math.max(10,Math.min(window.innerHeight-10,rect.top+rect.height/2));"
                + "    if(isTouch){"
                + "      var safe=pickSafeBubbleTarget(el);"
                + "      console.log('[MaobuTgBatch] touch menu tap on '+safe.node.tagName+'.'+String(safe.node.className||'').slice(0,24));"
                + "      fullClick(safe.node,safe.x,safe.y);"
                + "    }else{"
                + "      target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,view:window,clientX:cx,clientY:cy,button:2,buttons:2}));"
                + "    }"
                + "    var tries=0;"
                + "    var retriedAlt=false;"
                + "    function pollMenu(){"
                + "      var btn=findDownloadMenuItem();"
                + "      if(btn){console.log('[MaobuTgBatch] clicked context menu download');fullClick(btn);return;}"
                + "      tries++;"
                + "      if(tries===6&&!retriedAlt){"
                + "        retriedAlt=true;"
                + "        if(isTouch){"
                + "          target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,view:window,clientX:cx,clientY:cy,button:2,buttons:2}));"
                + "        }else{"
                + "          var safe2=pickSafeBubbleTarget(el);fullClick(safe2.node,safe2.x,safe2.y);"
                + "        }"
                + "      }"
                + "      if(tries<14){setTimeout(pollMenu,60);return;}"
                + "      var menuDump=Array.prototype.map.call(document.querySelectorAll('.btn-menu.active .btn-menu-item,#bubble-contextmenu .btn-menu-item'),function(x){return cleanText((x.querySelector('.btn-menu-item-text,.i18n')||x).textContent);}).slice(0,8).join('|');"
                + "      console.log('[MaobuTgBatch] no menu download item; menus='+menuDump);"
                + "      closeContextMenu();"
                + "      var direct=el.querySelector('.preloader-download,.btn-icon.tgico-download,.document-ico,.document');"
                + "      if(direct){console.log('[MaobuTgBatch] clicked direct document/preloader');fullClick(direct);return;}"
                + "      var mediaClick=el.querySelector('button.video-play,.media-container,.attachment,video,img.media-photo');"
                + "      if(mediaClick){"
                + "        console.log('[MaobuTgBatch] opening media viewer');"
                + "        fullClick(mediaClick);"
                + "        var vtries=0;"
                + "        function pollViewer(){"
                + "          var dl=findViewerDownloadBtn();"
                + "          if(dl){"
                + "            console.log('[MaobuTgBatch] clicked viewer download btn');"
                + "            fullClick(dl);"
                + "            setTimeout(function(){var cl=findViewerCloseBtn();if(cl)fullClick(cl);},600);"
                + "            return;"
                + "          }"
                + "          vtries++;"
                + "          if(vtries<20)setTimeout(pollViewer,100);"
                + "          else console.log('[MaobuTgBatch] viewer download btn not found');"
                + "        }"
                + "        setTimeout(pollViewer,180);"
                + "      }"
                + "    }"
                + "    setTimeout(pollMenu,120);"
                + "  },220);"
                + "}"
                + "window.__maobuTriggerDownload=function(mid){"
                + "  if(isProtectedChat())return 'protected';"
                + "  if(!isValidMid(mid))return 'missing';"
                + "  var chat=document.querySelector('.chat.active')||document;"
                + "  var el=findBubbleByMid(chat,mid);"
                + "  if(el){"
                + "    if(el.classList.contains('no-forwards')||el.classList.contains('is-sponsored'))return 'protected';"
                + "    triggerOnElement(el);"
                + "    return 'triggered';"
                + "  }"
                + "  var scroller=chat.querySelector('.bubbles .scrollable-y,.bubbles .scrollable');"
                + "  if(!scroller)return 'missing';"
                + "  var targetNum=Number(mid);"
                + "  var seekStep=0;"
                + "  console.log('[MaobuTgBatch] seeking virtualized mid='+mid);"
                + "  function seek(){"
                + "    var found=findBubbleByMid(chat,mid);"
                + "    if(found){console.log('[MaobuTgBatch] found virtualized mid after '+seekStep+' steps');triggerOnElement(found);return;}"
                + "    if(seekStep>=18){console.log('[MaobuTgBatch] virtualized mid not found');return;}"
                + "    seekStep++;"
                + "    var mounted=chat.querySelectorAll('.bubble[data-mid]');"
                + "    var minM=Infinity,maxM=0;"
                + "    for(var i=0;i<mounted.length;i++){"
                + "      var v=Number(mounted[i].getAttribute('data-mid'));"
                + "      if(v>0){if(v<minM)minM=v;if(v>maxM)maxM=v;}"
                + "    }"
                + "    var delta=Math.max(500,(scroller.clientHeight||600)*0.85);"
                + "    if(targetNum<minM){scroller.scrollTop=Math.max(0,scroller.scrollTop-delta);}"
                + "    else if(targetNum>maxM){scroller.scrollTop=scroller.scrollTop+delta;}"
                + "    else{scroller.scrollTop=Math.max(0,scroller.scrollTop-(seekStep%2===0?delta:-delta));}"
                + "    setTimeout(seek,260);"
                + "  }"
                + "  seek();"
                + "  return 'triggered';"
                + "};"
                + "})();";
    }

    static final class Controller {
        private final Activity activity;
        private final WebView web;
        private final TextView statusView;
        private final Button cancelBtn;
        private final Button batchBtn;
        private final Handler main = new Handler(Looper.getMainLooper());
        private final Deque<Item> queue = new ArrayDeque<>();
        private Item currentItem;
        private int totalPlanned;
        private int doneCount;
        private int skippedCount;
        private boolean receivingCurrent;
        private boolean disposed;
        private Runnable watchdog;

        Controller(Activity activity, WebView web, TextView statusView, Button cancelBtn, Button batchBtn) {
            this.activity = activity;
            this.web = web;
            this.statusView = statusView;
            this.cancelBtn = cancelBtn;
            this.batchBtn = batchBtn;
        }

        boolean isRunning() {
            return currentItem != null || !queue.isEmpty();
        }

        void openPicker() {
            if (disposed) return;
            if (isRunning()) {
                statusView.setText(String.format(Locale.ROOT,
                        "批量队列运行中（%d/%d），可点击「取消」停止", doneCount + skippedCount, totalPlanned));
                return;
            }
            statusView.setText("正在扫描当前频道已加载的媒体消息…");
            web.evaluateJavascript(
                    "(function(){return window.__maobuScanChatMedia?window.__maobuScanChatMedia():'';})()",
                    raw -> {
                        if (disposed) return;
                        handleScanResult(raw);
                    });
        }

        private void handleScanResult(String raw) {
            try {
                if (raw == null || "null".equals(raw) || "\"\"".equals(raw)) {
                    statusView.setText("请先在下方网页完成登录并进入目标频道，再点「批量选择」");
                    return;
                }
                String unwrapped = new JSONArray("[" + raw + "]").optString(0, "");
                if (unwrapped.isEmpty()) {
                    statusView.setText("请先进入目标频道并等待消息加载，再点「批量选择」");
                    return;
                }
                JSONObject data = new JSONObject(unwrapped);
                if (data.optBoolean("protected", false)) {
                    statusView.setText("该频道已开启 Telegram 防转发保护，猫步不绕过受保护内容");
                    return;
                }
                JSONArray arr = data.optJSONArray("items");
                List<Item> items = new ArrayList<>();
                if (arr != null) {
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject row = arr.optJSONObject(i);
                        if (row == null) continue;
                        String mid = row.optString("mid", "").trim();
                        if (mid.isEmpty()) continue;
                        items.add(new Item(
                                mid,
                                row.optString("kind", "document"),
                                row.optString("name", "媒体 #" + mid),
                                row.optString("meta", "")));
                    }
                }
                if (items.isEmpty()) {
                    statusView.setText("当前页面未扫描到已加载的媒体；请先进入频道并上下滑动加载消息后重试");
                    return;
                }
                showSelectionDialog(data.optString("chatTitle", ""), items);
            } catch (Exception e) {
                statusView.setText("扫描当前频道媒体失败，请确认已进入频道后重试");
            }
        }

        private void showSelectionDialog(String chatTitle, List<Item> items) {
            float dp = activity.getResources().getDisplayMetrics().density;
            int pad = Math.round(12 * dp);

            LinearLayout container = new LinearLayout(activity);
            container.setOrientation(LinearLayout.VERTICAL);
            container.setPadding(pad, pad, pad, pad);

            TextView tip = new TextView(activity);
            tip.setText("共扫描到 " + items.size() + " 个已加载媒体（频道页往上滑动可加载更多旧消息）");
            tip.setTextSize(12);
            container.addView(tip);

            LinearLayout filters = new LinearLayout(activity);
            filters.setOrientation(LinearLayout.HORIZONTAL);
            filters.setPadding(0, Math.round(8 * dp), 0, Math.round(8 * dp));

            List<CheckBox> boxes = new ArrayList<>(items.size());
            Button allBtn = smallFilterButton("全选");
            Button noneBtn = smallFilterButton("清空");
            Button vidBtn = smallFilterButton("仅视频");
            Button docBtn = smallFilterButton("仅文档");
            Button imgBtn = smallFilterButton("仅图片");
            filters.addView(allBtn);
            filters.addView(noneBtn);
            filters.addView(vidBtn);
            filters.addView(docBtn);
            filters.addView(imgBtn);
            container.addView(filters);

            ScrollView scroll = new ScrollView(activity);
            LinearLayout list = new LinearLayout(activity);
            list.setOrientation(LinearLayout.VERTICAL);
            for (Item item : items) {
                CheckBox cb = new CheckBox(activity);
                String label = "[" + item.kindLabel() + "] " + item.name
                        + (item.meta.isEmpty() ? "" : " · " + item.meta);
                cb.setText(label);
                cb.setChecked(true);
                cb.setPadding(0, Math.round(6 * dp), 0, Math.round(6 * dp));
                boxes.add(cb);
                list.addView(cb);
            }
            scroll.addView(list);
            container.addView(scroll, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, Math.round(340 * dp)));

            allBtn.setOnClickListener(v -> { for (CheckBox cb : boxes) cb.setChecked(true); });
            noneBtn.setOnClickListener(v -> { for (CheckBox cb : boxes) cb.setChecked(false); });
            vidBtn.setOnClickListener(v -> {
                for (int i = 0; i < items.size(); i++) boxes.get(i).setChecked("video".equals(items.get(i).kind));
            });
            docBtn.setOnClickListener(v -> {
                for (int i = 0; i < items.size(); i++) boxes.get(i).setChecked("document".equals(items.get(i).kind));
            });
            imgBtn.setOnClickListener(v -> {
                for (int i = 0; i < items.size(); i++) boxes.get(i).setChecked("image".equals(items.get(i).kind));
            });

            String dialogTitle = chatTitle.isEmpty() ? "批量选择当前频道媒体" : "批量选择 · " + chatTitle;
            new AlertDialog.Builder(activity)
                    .setTitle(dialogTitle)
                    .setView(container)
                    .setNegativeButton("取消", null)
                    .setPositiveButton("排队下载已选", (d, which) -> {
                        List<Item> chosen = new ArrayList<>();
                        for (int i = 0; i < items.size(); i++) {
                            if (boxes.get(i).isChecked()) chosen.add(items.get(i));
                        }
                        if (chosen.isEmpty()) {
                            statusView.setText("未勾选任何媒体");
                            return;
                        }
                        startQueue(chosen);
                    })
                    .show();
        }

        private Button smallFilterButton(String label) {
            Button btn = new Button(activity, null, android.R.attr.buttonStyleSmall);
            btn.setText(label);
            btn.setTextSize(11);
            btn.setMinimumWidth(0);
            btn.setMinWidth(0);
            return btn;
        }

        private void startQueue(List<Item> chosen) {
            queue.clear();
            queue.addAll(chosen);
            currentItem = null;
            totalPlanned = chosen.size();
            doneCount = 0;
            skippedCount = 0;
            receivingCurrent = false;
            batchBtn.setEnabled(false);
            cancelBtn.setVisibility(View.VISIBLE);
            cancelBtn.setText("停止队列");
            triggerNext();
        }

        private void triggerNext() {
            clearWatchdog();
            if (disposed) return;
            currentItem = queue.pollFirst();
            receivingCurrent = false;
            if (currentItem == null) {
                finishQueue("批量导入完成：成功 " + doneCount + " 个"
                        + (skippedCount > 0 ? "（跳过 " + skippedCount + " 个）" : ""));
                return;
            }
            int idx = doneCount + skippedCount + 1;
            Item active = currentItem;
            statusView.setText(String.format(Locale.ROOT,
                    "队列 %d/%d · 正在触发下载：%s（大视频缓冲需数秒，请勿关闭窗口）", idx, totalPlanned, active.name));
            String js = "window.__maobuTriggerDownload && window.__maobuTriggerDownload("
                    + JSONObject.quote(active.mid) + ");";
            web.evaluateJavascript(js, res -> {
                if (disposed || currentItem != active) return;
                String state = res == null ? "" : res.replace("\"", "");
                if ("protected".equals(state)) {
                    stopQueue("该频道或消息已开启防转发保护，已停止批量下载");
                    return;
                }
                if ("missing".equals(state)) {
                    skippedCount++;
                    main.postDelayed(this::triggerNext, BETWEEN_ITEMS_DELAY_MS);
                    return;
                }
                watchdog = () -> {
                    if (disposed || currentItem != active || receivingCurrent) return;
                    skippedCount++;
                    statusView.setText(String.format(Locale.ROOT,
                            "队列 %d/%d 触发超时，已跳过：%s", idx, totalPlanned, active.name));
                    main.postDelayed(this::triggerNext, BETWEEN_ITEMS_DELAY_MS);
                };
                main.postDelayed(watchdog, START_TIMEOUT_MS);
            });
        }

        boolean onProgress(String filename, String formattedProgress) {
            if (currentItem == null) return false;
            receivingCurrent = true;
            clearWatchdog();
            int idx = doneCount + skippedCount + 1;
            statusView.setText(String.format(Locale.ROOT, "队列 %d/%d · %s", idx, totalPlanned, formattedProgress));
            return true;
        }

        boolean onSaved(String filename) {
            if (currentItem == null) return false;
            clearWatchdog();
            doneCount++;
            statusView.setText(String.format(Locale.ROOT,
                    "队列 %d/%d 已导入：%s%s",
                    doneCount + skippedCount, totalPlanned, filename,
                    queue.isEmpty() ? "" : "，准备下一个…"));
            main.postDelayed(this::triggerNext, BETWEEN_ITEMS_DELAY_MS);
            return true;
        }

        boolean onError(String message) {
            if (currentItem == null) return false;
            clearWatchdog();
            if (message != null && message.contains("存储空间不足")) {
                stopQueue(message);
                return true;
            }
            skippedCount++;
            statusView.setText(String.format(Locale.ROOT,
                    "队列第 %d 项失败已跳过：%s", doneCount + skippedCount,
                    message == null ? "请重试" : message));
            main.postDelayed(this::triggerNext, BETWEEN_ITEMS_DELAY_MS);
            return true;
        }

        void stopQueue(String reason) {
            clearWatchdog();
            queue.clear();
            currentItem = null;
            receivingCurrent = false;
            finishQueue(reason);
        }

        private void finishQueue(String message) {
            batchBtn.setEnabled(true);
            cancelBtn.setVisibility(View.GONE);
            cancelBtn.setText("取消");
            statusView.setText(message);
        }

        void dispose() {
            disposed = true;
            clearWatchdog();
            queue.clear();
            currentItem = null;
        }

        private void clearWatchdog() {
            if (watchdog != null) {
                main.removeCallbacks(watchdog);
                watchdog = null;
            }
        }
    }
}
