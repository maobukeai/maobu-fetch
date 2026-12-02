import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const script = await readFile(new URL(process.env.MAOBU_TEST_BUILT_PROBE
  ? '../app/build/generated/webAssets/media-probe.js' : '../ui/media-probe.js', import.meta.url), 'utf8')
const linkScript = await readFile(new URL(process.env.MAOBU_TEST_BUILT_PROBE
  ? '../app/build/generated/webAssets/web-download-links.js' : '../ui/web-download-links.js', import.meta.url), 'utf8')
const page = 'https://open.douyin.com/player/video?vid=7408129200156101907'
const video = (url, extra = {}) => ({
  currentSrc: url, tagName: 'VIDEO', paused: false, querySelector: () => null,
  getBoundingClientRect: () => ({top: 0, bottom: 190, width: 240, height: 190, right: 240, left: 0}), ...extra
})
function probe(url, id, media, data, requests = [], player = {}) {
  return vm.runInNewContext(script.replace('__MAOBU_ID__',id), {
    URL, URLSearchParams, location: new URL(url), innerHeight: 840, innerWidth: 390,
    document: {querySelectorAll: () => media, getElementById: () => null,
      querySelector: () => null, title: '作品', baseURI: url},
    window: {_ROUTER_DATA: data, ...player}, performance: {getEntriesByType: () => requests.map(name => ({name}))},
  })
}

test('The webpage link picker leaves protected documents alone', () => {
  for (const [url, media] of [
    ['https://example.test/watch', [{ mediaKeys: {} }]],
    ['https://web.telegram.org/k/', []],
  ]) {
    const result = vm.runInNewContext(linkScript, { location: new URL(url), document: {
      querySelectorAll(selector) {
        assert.equal(selector, 'audio,video', 'must stop before reading links');
        return media;
      },
    } })
    assert.equal(result.protectedMedia, true)
    assert.equal(result.links.length, 0)
  }
})
test('Douyin only offers the active work and requires the expected ID', () => {
  const paused = video('https://media.example/other.mp4',{paused:true})
  const active = video('https://media.example/current.mp4')
  assert.equal(probe(page,'7408129200156101907',[paused,active]).items[0].url,active.currentSrc)
  assert.equal(probe(page,'999',[active]).items.length,0)
})

test('YouTube uses the current playable video with an audio-bearing format', () => {
  const input = 'https://youtube.com/watch?v=abcXYZ'
  const player = {ytInitialPlayerResponse:{videoDetails:{videoId:'abcXYZ'},playabilityStatus:{status:'OK'},
    streamingData:{formats:[{url:'https://cdn.example/full',mimeType:'video/mp4; codecs="avc1, mp4a.40.2"'}],
    adaptiveFormats:[{url:'https://cdn.example/video-only',mimeType:'video/mp4'}]}}}
  const result = probe(input,'',[video('https://cdn.example/video-only')],null,[],player)
  assert.equal(result.items.length,1)
  assert.equal(result.items[0].url,'https://cdn.example/full')
  assert.equal(probe(input.replace('abcXYZ','different'),'',[],null,[],player).items.length,0)
})
test('Bilibili requires the current work and never offers one piece of a multipart durl as a complete file', () => {
  const input = 'https://www.bilibili.com/video/BV1A1B1C/'
  const player = {__INITIAL_STATE__:{videoData:{bvid:'BV1A1B1C'}},__playinfo__:{data:{format:'mp4',durl:[
    {url:'https://cdn.example/first.mp4'}]}}}
  assert.equal(probe(input,'',[],null,[],player).items[0].url,'https://cdn.example/first.mp4')
  player.__playinfo__.data.durl.push({url:'https://cdn.example/second.mp4'})
  assert.equal(probe(input,'',[video('https://cdn.example/raw-video.m4s')],null,[],player).items.length,0)
})
test('gallery only returns original items for the requested work', () => {
  const data = {recommendations: [{aweme_id:'9', images:[{url_list:['https://i.example/other.jpg']}]}],
    detail: {aweme_id:'123', images:[{url_list:['//i.example/current.jpg']}]}}
  const result = probe('https://www.douyin.com/note/123','123',[video('https://media.example/music.mp4')],data)
  assert.equal(result.items.length,1)
  assert.equal(result.items[0].url,'https://i.example/current.jpg')
})
test('protected media is refused even if a manifest URL is visible', () => {
  const result = probe(page,'',[video('blob:opaque',{mediaKeys:{}})],null,['https://cdn.example/v.mpd'])
  assert.equal(result.protectedMedia,true)
  assert.equal(result.items.length,0)
})
test('YouTube pairs clear MP4 renditions with default audio from the same work', () => {
  const input='https://youtube.com/watch?v=test123'
  const formats=[
    {url:'https://cdn.example/av1',mimeType:'video/mp4; codecs="av01.0"',qualityLabel:'720p',height:720},
    {url:'https://cdn.example/v',mimeType:'video/mp4; codecs="avc1.4d"',qualityLabel:'720p',height:720},
    {url:'https://cdn.example/locked',mimeType:'video/mp4',signatureCipher:'opaque'},
    {url:'https://cdn.example/protected',mimeType:'video/mp4',drmFamilies:['widevine']},
    {url:'https://cdn.example/other',mimeType:'audio/mp4',bitrate:200000},
    {url:'https://cdn.example/a',mimeType:'audio/mp4',bitrate:64000,audioTrack:{audioIsDefault:true}}
  ]
  const source={ytInitialPlayerResponse:{videoDetails:{videoId:'test123'},playabilityStatus:{status:'OK'},streamingData:{adaptiveFormats:formats}}}
  const result=probe(input,'',[],null,[],source)
  assert.equal(result.items.length,2)
  assert.equal(result.items[0].url,'https://cdn.example/v')
  assert.match(result.items[0].label,/H\.264/)
  assert.match(result.items[1].label,/AV1/)
  assert.equal(result.items[0].audioUrl,'https://cdn.example/a')
  assert.equal(result.items[0].kind,'tracks')
})

test('Bilibili pairs the requested work with clear DASH audio and handles both field spellings', () => {
  const input='https://www.bilibili.com/video/BVtest/'
  const source={__INITIAL_STATE__:{videoData:{bvid:'BVtest'}},__playinfo__:{data:{dash:{
    video:[{mime_type:'video/mp4',base_url:'//cdn.example/v.m4s',height:1080}],
    audio:[{mimeType:'audio/mp4',baseUrl:'https://cdn.example/a.m4s',bandwidth:64},
      {mimeType:'audio/mp4',baseUrl:'https://cdn.example/locked',bandwidth:255,contentProtection:'encrypted'}]
  }}}}
  const result=probe(input,'',[],null,[],source)
  assert.equal(result.items.length,1)
  assert.equal(result.items[0].kind,'tracks')
  assert.equal(result.items[0].audioUrl,'https://cdn.example/a.m4s')
  assert.equal(probe(input.replace('BVtest','BVother'),'',[],null,[],source).items.length,0)
})

test('Bilibili mobile returns the page-scoped H5 video and respects the selected episode', () => {
  const input='https://m.bilibili.com/video/BVtest?p=2'
  const source={__INITIAL_STATE__:{video:{viewInfo:{bvid:'BVtest'},p:2,error:0,
    playUrlInfo:[{url:'https://cdn.example/name.mp4?signature=sample'}]}}}
  assert.equal(probe(input,'',[],null,[],source).items[0].kind,'http')
  assert.equal(probe(input.replace('p=2','p=3'),'',[],null,[],source).items.length,0)
})
test('a MediaSource player exposes manifests but never individual chunks', () => {
  const result = probe('https://example.org/player','',[video('blob:opaque')],null,[
    'https://cdn.example/index.m3u8?q=1','https://cdn.example/video-1.ts','https://cdn.example/video-2.m4s',
    'https://cdn.example/ads/preroll.m3u8'])
  assert.equal(result.items.length,1)
  assert.equal(result.items[0].url,'https://cdn.example/index.m3u8?q=1')
  assert.equal(result.items[0].kind,'hls')
})
