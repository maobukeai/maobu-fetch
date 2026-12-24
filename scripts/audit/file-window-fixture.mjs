// This fixture runs only on the local audit server and never opens a user file.
export const fileWindowFixture = `<!doctype html><html><head><meta charset="utf-8"></head>
<body><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { api } from '/src/api.ts';
import { MediaPlayerView } from '/src/components/player/MediaPlayerView.tsx';
import { ImageViewerView } from '/src/components/viewer/ImageViewerView.tsx';
import '/src/styles.css';
const image = location.search.includes('image');
mockIPC(() => null, { shouldMockEvents: true });
mockWindows(image ? 'image-viewer-1' : 'player');
const waiting = new Map();
const scans = [];
const sources = [];
const released = [];
let currentPreview;
const wait = name => new Promise(resolve => waiting.set(name, resolve));
const names = ['old', 'new', 'next'].map(name => name + (image ? '.png' : '.mp4'));
const item = path => ({ path, name: path, size_bytes: 128, ext: path.split('.').pop() });
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2200" height="1200"><rect width="100%" height="100%" fill="#339966"/></svg>';
window.__TAURI_INTERNALS__.convertFileSrc = (path, protocol) => {
  sources.push({path, protocol});
  return image ? 'data:image/svg+xml,' + encodeURIComponent(svg) : 'data:video/mp4;base64,AAAA';
};
api.imageViewerGetCurrentFile = () => wait('startup');
api.playerGetCurrentFile = () => currentPreview ? Promise.resolve(currentPreview) : wait('startup');
api.imageViewerGetInfo = path => path === names[0] ? wait('old-info') : Promise.resolve(item(path));
api.imageViewerNotifyFileChanged = async () => {};
api.imageViewerGetFolderImages = async path => {
  scans.push(path);
  return path === names[0] ? wait('old-folder') : names.slice(1).map(item);
};
api.playerGetFolderVideos = api.imageViewerGetFolderImages;
api.releaseHttpDownloadPreview = async source => { released.push(source); };
api.playerGetMatchedSubtitles = async path => [item(path + '.srt')];
api.playerGetChapters = async () => [];
api.playerReadSubtitleContent = async path => path.startsWith('old') ? wait('old-subtitle') : '1\\n00:00:00,000 --> 00:00:10,000\\nnew subtitle';
window.audit = { waiting, scans, sources, released, names, item,
  open: (path, title) => emit(image ? 'image-viewer-load-file' : 'player-load-file', {file:path, title}),
  openPreview: (path, title) => {
    currentPreview = [path, title];
    return emit('player-load-file', {refresh:true});
  } };
createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode, null,
  React.createElement(image ? ImageViewerView : MediaPlayerView)));
</script></body></html>`;
