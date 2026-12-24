import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const script = fs.readFileSync(new URL('../app/src/main/assets/douyin-work.js',import.meta.url),'utf8');
const id = '7510000000000000001';
function read(input, gallery=false, captchas=[]) {
  const window = {_ROUTER_DATA:input};
  const document = {
    getElementById:()=>null,
    querySelector:()=>null,
    querySelectorAll:selector=>selector.includes('captcha')?captchas:[],
  };
  const location = new URL('https://open.douyin.com/player/video?vid='+id);
  return vm.runInNewContext(script.replace('__MAOBU_ID__',id).replace('__MAOBU_GALLERY__',gallery?'yes':'no'),
    {window,URL,document,location,performance:{getEntriesByType:()=>[]},Set});
}

test('different bitrates and portrait dimensions come only from the selected work',()=>{
  const quality=(s,width,height,bit_rate)=>({play_addr:{url_list:['https://example.test/'+s],width,height},bit_rate});
  const out=read({related:{aweme_id:'900',video:{play_addr:{url_list:['https://bad.test/other']}}},
    detail:{aweme_id:id,desc:'测试',video:{bit_rate:[quality('big',1080,1920,2000000),quality('small',720,1280,1100000)]}}});
  assert.deepEqual(Array.from(out.items,f=>[f.height,f.bitrate]),[[1080,2000000],[720,1100000]]);
  assert.equal(out.title,'测试');
});

test('gallery preserves every original position and permission gates',()=>{
  const img=n=>({url_list:['https://img.example/'+n+'.webp']});
  const value={aweme_id:id,images:[img(1),img(2)]};
  assert.deepEqual(Array.from(read(value,true).items,f=>[f.kind,f.index,f.ext]),[['image',1,'webp'],['image',2,'webp']]);
  assert.equal(read({...value,prevent_download:true},true).denied,true);
  assert.equal(read({aweme_id:id,video:{is_drm:true}}).drm,true);
});

test('captcha gate marks access only when visible and no items were found',()=>{
  const box=(width,height)=>({getBoundingClientRect:()=>({width,height})});
  assert.equal(read({},false,[box(320,240)]).access,true);
  assert.equal(read({},false,[box(0,0)]).access,false);
  assert.equal(read({},false,[box(320,0)]).access,false);
  const ready={aweme_id:id,images:[{display_image:{url_list:['https://img.example/1.webp~tplv-noop.image']}}]};
  const out=read(ready,true,[box(320,240)]);
  assert.equal(out.access,false);
  assert.deepEqual(Array.from(out.items,f=>[f.kind,f.index,f.ext]),[['image',1,'webp']]);
});

test('video url_list prefers https and keeps deduplicated backup alternates',()=>{
  const out=read({
    aweme_id:id,
    desc:'备用节点测试',
    video:{
      bit_rate:[{
        play_addr:{
          url_list:[
            'http://v1.douyinvod.com/a.mp4',
            'https://v2.douyinvod.com/a.mp4',
            'https://v3.zjcdn.com/a.mp4',
            'https://v2.douyinvod.com/a.mp4',
            '//v4.douyincdn.com/a.mp4',
          ],
          width:720,
          height:1280,
        },
        bit_rate:1200000,
      }],
    },
  });
  assert.equal(out.items.length,1);
  assert.equal(out.items[0].url,'https://v2.douyinvod.com/a.mp4');
  assert.deepEqual(Array.from(out.items[0].alternates),[
    'https://v3.zjcdn.com/a.mp4',
    'https://v4.douyincdn.com/a.mp4',
    'http://v1.douyinvod.com/a.mp4',
  ]);
});

test('non-embed work page supports aweme_id query, play_addr_h264, and video fallback',()=>{
  const window = {_ROUTER_DATA:{aweme_id:id,desc:'回退测试',video:{play_addr_h264:{url_list:['https://v3-dy-o.zjcdn.com/h264.mp4'],width:720,height:1280}}}};
  const document = {getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[]};
  const location = new URL('https://www.douyin.com/discover?aweme_id='+id);
  const out = vm.runInNewContext(script.replace('__MAOBU_ID__',id).replace('__MAOBU_GALLERY__','no'),
    {window,URL,document,location,performance:{getEntriesByType:()=>[]},Set});
  assert.equal(out.items.length,1);
  assert.equal(out.items[0].url,'https://v3-dy-o.zjcdn.com/h264.mp4');
  assert.equal(out.structured,true);

  const fallbackOut = vm.runInNewContext(script.replace('__MAOBU_ID__',id).replace('__MAOBU_GALLERY__','no'),
    {
      window:{},
      URL,
      document:{
        getElementById:()=>null,
        querySelector:s=>s==='video'?{currentSrc:'https://v26.douyinvod.com/live.mp4',videoWidth:720,videoHeight:1280}:null,
        querySelectorAll:()=>[],
      },
      location:new URL('https://www.iesdouyin.com/share/video/'+id+'/'),
      performance:{getEntriesByType:()=>[]},
      Set,
    });
  assert.equal(fallbackOut.items.length,1);
  assert.equal(fallbackOut.items[0].url,'https://v26.douyinvod.com/live.mp4');
});
