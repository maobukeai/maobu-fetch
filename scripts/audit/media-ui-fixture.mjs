// Isolated component fixture: synthetic metadata only, no native commands or accounts.
export const mediaUiFixture = `<!doctype html><html><head><meta charset="UTF-8"><link rel="icon" href="data:,"></head>
<body><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
import { mockIPC } from '@tauri-apps/api/mocks';
import { NewTaskDialog } from '/src/components/modals/NewTaskDialog.tsx';
import { MediaToolsCard } from '/src/components/settings/MediaSettingsGroup.tsx';
import { api } from '/src/api.ts';
import '/src/styles.css';
import '/src/styles/magnetic-switch.css';
import '/src/styles/new-task-composer.css';
import '/src/styles/modal-motion.css';
import { installGlobalMagneticSwitch } from '/src/components/common/magnetic-switch/engine.ts';
import { installGlobalModalMotion } from '/src/components/common/modal-motion/engine.ts';
installGlobalMagneticSwitch();
installGlobalModalMotion();
const params = new URLSearchParams(location.search);
const quarkIncomplete = params.get('mode') === 'quark-incomplete';
const ffmpeg = params.get('ffmpeg') !== 'false';
const format = (id,height,video,audio,merge=false) => ({id,label:id,height,has_video:video,has_audio:audio,requires_ffmpeg:merge,extension:'mp4'});
const video = {title:'有声画质选择',media_type:'video',formats:[format('silent-4k',2160,true,false),{...format('direct-360',360,true,true),file_size:113054403,file_size_approximate:true},format('merged-1080',1080,true,true,true)],subtitles:[],ffmpeg_available:ffmpeg};
const collection = {title:'真实分集URL'.repeat(12),media_type:'collection',formats:[],subtitles:[],ffmpeg_available:ffmpeg,extractor:'BiliBili',episodes:[
 {index:1,title:'第一集'+ '长标题'.repeat(30),url:'https://www.bilibili.com/video/BV1TEST?p=1',duration:42},
 {index:2,title:'第二集',url:'https://www.bilibili.com/video/BV1TEST?p=2',duration:60}]};
const original = {title:'actual-source.mp4',extractor:'pikpak',media_type:'video',formats:[{id:'original',label:'原文件（音视频属性待检测）',original_file:true,has_video:false,has_audio:false,requires_ffmpeg:false,extension:'mp4',url:'https://cdn.example.test/actual-source.mp4'}],subtitles:[],ffmpeg_available:false};
const unknown = {...video,title:'未确认音轨原文件',formats:[{...format('unknown-4k',2160,true,false),audio_unknown:true}]};
const audit = window.audit = {calls:[],batchCalls:[],probeOptions:[],probeUrls:[],telegramInputs:[],result:params.get('mode') === 'collection' ? collection : params.get('mode') === 'original' ? original : params.get('mode') === 'unknown' ? unknown : video};
const quarkCommands = {quarkInspectShare:api.quarkInspectShare,quarkResolveFile:api.quarkResolveFile};
for (const name of Object.keys(api)) api[name] = async () => [];
if (quarkIncomplete) {
  Object.assign(api, quarkCommands);
  audit.quarkCalls = [];
  audit.quarkNotices = [];
  mockIPC((command, args) => {
    audit.quarkCalls.push({command,args});
    if (command === 'quark_inspect_share') {
      if (args.allowVisible !== true) throw new Error('夸克网盘文件列表未完整：目录分页未返回全部条目');
      return {pwdId:'partial-fixture',title:'夸克分页缺项样本',omittedItems:7,passCodeRequired:false,
        fileCount:2,folderCount:0,totalSize:768,stoken:'synthetic-stoken',files:[
          {id:'fixture-first',name:'第一份.zip',kind:'drive#file',size:256,path:'第一份.zip',shareFidToken:'synthetic-first'},
          {id:'fixture-second',name:'第二份.zip',kind:'drive#file',size:512,path:'第二份.zip',shareFidToken:'synthetic-second'},
        ]};
    }
    if (command === 'quark_resolve_file') {
      return {url:'https://cdn.example.test/' + args.fid + '.zip', headers:{Referer:'https://pan.quark.cn/'}};
    }
    throw new Error('未预期的模拟桌面命令 ' + command);
  });
}
api.toolStatus = async () => ({state:'ready',yt_dlp_available:params.get('toolsMissing') !== '1',ffmpeg_available:ffmpeg});
api.subscribeMediaTools = async () => () => {};
api.categoryRuleApply = async () => null;
api.taskTemplateTest = async () => ({matched:false});
api.mediaDetectPlatform = async () => params.get('pendingPlatform') === '1' ? new Promise(() => {}) : 'bilibili';
api.mediaNormalizeUrl = async input => input;
api.platformCompatibilityGet = async () => null;
api.mediaCredentialGet = async () => null;
api.precheck = async () => {throw new Error('隔离审查未调用网络预检');};
api.probeMedia = async (url,options) => {audit.probeUrls.push(url);audit.probeOptions.push(options);return audit.result;};
api.telegramScan = async input => {audit.telegramInputs.push(input);return audit.telegramResult(input);};
api.telegramWebOpen = async url => {audit.openedTelegram = url;return 'telegram-fixture';};
api.telegramWebStatus = async session_id => ({session_id,phase:'waiting'});
api.subscribeTelegramWeb = async handler => {audit.telegramWebEvent=handler; return () => {audit.telegramWebEvent=undefined;};};
api.telegramWebAccept = async id => {audit.acceptedTelegram=id;return {id:'completed-telegram-fixture',status:'completed'};};
api.telegramWebClose = async id => {audit.closedTelegram=id;};
api.openExternalUrl = async url => {audit.openedTelegram = url;};
api.add = async request => {audit.calls.push(request);return {id:'fixture-'+audit.calls.length,...request};};
api.addBatch = async (urls,request) => {audit.batchCalls.push({urls,request});return [];};
const settings = {download_dir:'C:/AuditOnly',connections_per_download:4,default_collision_policy:'rename',default_completion_action:'none'};
const defaultTorrent = params.get('mode') === 'torrent' ? {name:'sample.torrent',base64:'Zml4dHVyZQ=='} : null;
api.inspectTorrent = async () => {
  audit.inspectCount = (audit.inspectCount || 0) + 1;
  return {name:'种子测试',info_hash:'fixture',total_bytes:1024,files:[{index:0,path:'movie.mkv',length_bytes:1024,selected:true}]};
};
function ToolFixture() {
  const [status, setStatus] = React.useState({state:'ready',version:'',downloaded_bytes:0,total_bytes:0,installed_bytes:0,
    yt_dlp_available:true,yt_dlp_source:'bundled',yt_dlp_version:'2026.11.23',yt_dlp_installed_bytes:23627865,
    ffmpeg_available:true,ffmpeg_source:'bundled',ffmpeg_version:'8.1.2 essentials',ffmpeg_installed_bytes:199 * 1024 * 1024,
    deno_available:false,deno_version:'2.9.8',deno_download_bytes:42917472,deno_install_bytes:98081568,deno_installed_bytes:0});
  api.installMediaTool = async component => { audit.calls.push(['install', component]); };
  api.removeMediaTool = async component => { audit.calls.push(['remove', component]); };
  api.toolStatus = async () => audit.calls.at(-1)?.[0] === 'install'
    ? {...status,deno_available:true,deno_installed_bytes:status.deno_install_bytes}
    : {...status,deno_available:false,deno_installed_bytes:0};
  return React.createElement(MediaToolsCard,{status,onStatus:setStatus});
}
const root = createRoot(document.getElementById('root'));
if (params.get('mode') === 'tools') root.render(React.createElement(ToolFixture));
else root.render(React.createElement(NewTaskDialog,{settings,allTasks:[],defaultTorrent,defaultUrl:'https://www.bilibili.com/video/BV1TEST',
  onClose:()=>{},onCreated:tasks=>{audit.created=tasks;},notify:quarkIncomplete ? (text, kind) => audit.quarkNotices.push({text,kind}) : undefined}));
</script></body></html>`;
