import assert from 'node:assert/strict';

async function enterUrl(page, url) {
  await page.waitForSelector('.new-task-form textarea');
  await page.focus('.new-task-form textarea');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.type(url);
}

export async function checkQuarkIncompleteSelection(page, base, results) {
  const url = 'https://pan.quark.cn/s/partial-fixture';
  const fixtureOrigin = new URL(base).origin;
  const outsideRequests = [];
  const restrictRequests = request => {
    const target = new URL(request.url());
    if (['http:', 'https:'].includes(target.protocol) && target.origin !== fixtureOrigin) {
      outsideRequests.push(target.hostname);
      void request.abort();
    } else {
      void request.continue();
    }
  };
  await page.setRequestInterception(true);
  page.on('request', restrictRequests);
  try {
    await page.goto(base + '?mode=quark-incomplete', {waitUntil:'domcontentloaded'});
    await enterUrl(page, url);
    await page.waitForFunction(() => window.audit.quarkNotices.some(notice => notice.kind === 'error'
      && notice.text === '夸克网盘文件列表未完整：目录分页未返回全部条目'));
    const strict = {command:'quark_inspect_share',args:{url,pass_code:null,passCode:null,cookie:null,allowVisible:false}};
    assert.deepEqual(await page.evaluate(() => window.audit.quarkCalls), [strict]);
    assert.equal(await page.$('.cloud-share-file-list'), null);
    assert.equal(await page.$eval('.confirm-btn', button => button.disabled), true);

    await page.evaluate(() => [...document.querySelectorAll('.torrent-pick-button')]
      .find(button => button.textContent.trim() === '查看夸克已返回的文件').click());
    await page.waitForFunction(() => [...document.querySelectorAll('[role="status"]')]
      .some(status => status.textContent.includes('夸克未返回 7 项目录记录。请逐项选择下方文件。')));
    const visible = {command:strict.command,args:{...strict.args,allowVisible:true}};
    assert.deepEqual(await page.evaluate(() => window.audit.quarkCalls), [strict,visible]);
    assert.deepEqual(await page.$$eval('.cloud-share-file-list label input', inputs => inputs.map(input => input.checked)), [false,false]);
    const pickerButtons = await page.$$eval('.cloud-share-picker-container button', buttons =>
      buttons.map(button => button.textContent.trim()));
    assert.ok(!pickerButtons.some(text => ['全选','全不选','反选'].includes(text)));
    assert.equal(await page.$eval('.confirm-btn', button => button.disabled), true);

    await page.evaluate(() => [...document.querySelectorAll('.cloud-share-file-list label')]
      .find(label => label.textContent.includes('第二份.zip')).querySelector('input').focus());
    await page.keyboard.press('Space');
    await page.waitForFunction(() => !document.querySelector('.confirm-btn').disabled);
    const selected = await page.$$eval('.cloud-share-file-list label', rows =>
      rows.filter(row => row.querySelector('input').checked).map(row => row.textContent));
    assert.equal(selected.length, 1);
    assert.match(selected[0], /第二份\.zip/);
    await page.click('.confirm-btn');
    await page.waitForFunction(() => window.audit.created?.id === 'fixture-1');
    const actual = await page.evaluate(() => ({commands:window.audit.quarkCalls,tasks:window.audit.calls,batches:window.audit.batchCalls}));
    assert.deepEqual(actual.commands.slice(0,2), [strict,visible]);
    assert.equal(actual.commands.length, 3);
    assert.equal(actual.commands[2].command, 'quark_resolve_file');
    assert.equal(actual.commands[2].args.fid, 'fixture-second');
    assert.equal(actual.commands[2].args.shareFidToken, 'synthetic-second');
    assert.equal(actual.commands[2].args.allowSave, false);
    assert.equal(actual.tasks.length, 1);
    assert.equal(actual.tasks[0].file_name, '第二份.zip');
    assert.equal(actual.tasks[0].url, 'https://cdn.example.test/fixture-second.zip');
    assert.deepEqual(actual.batches, []);
    assert.deepEqual(outsideRequests, []);
    results.push('Quark missing directory items require explicit partial inspection and one manually checked fid');
  } finally {
    await page.goto('about:blank');
    page.off('request', restrictRequests);
    await page.setRequestInterception(false);
  }
}

export async function checkDouyinSubmit(page, base, results) {
  const shortUrl = 'https://v.douyin.com/SyntheticShare/';
  await page.goto(base + '?mode=unknown&pendingPlatform=1');
  await enterUrl(page, `6.94 作品分享文案 ${shortUrl} 复制此链接，打开抖音观看视频！`);
  await page.click('.confirm-btn');
  await page.waitForFunction(() => window.audit.probeOptions.length === 1 || window.audit.calls.length > 0);
  assert.equal(await page.evaluate(() => window.audit.calls.length), 0, 'A Douyin page must never become a bare HTTP task');
  assert.deepEqual(await page.evaluate(() => window.audit.probeUrls), [shortUrl]);
  await page.waitForSelector('.media-result-card [role="status"]');
  await page.focus('[aria-label="视频格式选择"]');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.click('.confirm-btn');
  await page.waitForFunction(() => window.audit.calls.length === 1);
  assert.equal(await page.evaluate(() => window.audit.calls[0].media.format_id), 'unknown-4k');
  results.push('Direct submit of Douyin share text probes first while platform detection is pending; only explicit format selection creates a media task');

  await page.goto(base + '?pendingPlatform=1');
  await enterUrl(page, shortUrl + '\nhttps://example.test/file.bin');
  await page.click('.confirm-btn');
  await page.waitForFunction(() => document.querySelector('.inline-error')?.textContent.includes('逐条添加'));
  assert.deepEqual(await page.evaluate(() => [window.audit.calls.length, window.audit.batchCalls.length, window.audit.probeUrls.length]), [0, 0, 0]);
  results.push('Mixed batches containing Douyin pages require individual analysis and never submit bare pages');

  for (const url of ['https://example.test/file.bin', 'https://v3-web.douyinvod.com/video/tos/file.mp4']) {
    await page.goto(base + '?pendingPlatform=1');
    await enterUrl(page, url);
    await page.click('.confirm-btn');
    await page.waitForFunction(() => window.audit.calls.length === 1);
    assert.equal(await page.evaluate(() => window.audit.probeOptions.length), 0);
    assert.equal(await page.evaluate(() => window.audit.calls[0].url), url);
    assert.equal(await page.evaluate(() => window.audit.calls[0].media), undefined);
  }
  results.push('Ordinary HTTP and direct CDN files still submit directly without media probing');
}

export async function checkGallerySubmit(page, base, results) {
  for (const [source, extractor, referer, cdn] of [
    ['https://v.kuaishou.com/Example', 'KuaishouPublic', 'https://www.kuaishou.com/', 'cdn.example.test'],
    ['https://xhslink.cn/o/example', 'Xiaohongshu', 'https://www.xiaohongshu.com/', 'cdn.example.test'],
    ['https://www.rednote.com/en/discovery/item/670000000000000000000001', 'Xiaohongshu', 'https://www.rednote.com/', 'fixture.rednotecdn.com'],
  ]) {
    await page.goto(base + '?pendingPlatform=1');
    await page.waitForSelector('.new-task-form textarea');
    await page.evaluate(({extractor,cdn}) => {
      window.audit.result = {
        title: '图集', extractor, media_type: 'gallery', subtitles: [],
        formats: [1, 2].map(index => ({
          id: `image-${index}`, label: `图片 ${index}`, extension: 'jpg',
          image_url: `https://${cdn}/photo-${index}.jpg`,
        })),
      };
    }, {extractor,cdn});
    await enterUrl(page, source);
    await page.click('.confirm-btn');
    const first = '[aria-label="图集图片选择"] [aria-label="图片 1"]';
    await page.waitForSelector(first);
    assert.deepEqual(await page.evaluate(() => window.audit.probeUrls), [source]);
    assert.equal(await page.evaluate(() => window.audit.calls.length), 0);
    const toggleAll = () => page.evaluate(() => Array.from(document.querySelectorAll('.episode-picker-toolbar button'))
      .find(button => /全选/.test(button.textContent)).click());
    await toggleAll();
    await page.waitForFunction(() => document.querySelector('.confirm-btn').disabled);
    await toggleAll();
    await page.waitForFunction(() => !document.querySelector('.confirm-btn').disabled);
    await page.focus(first);
    await page.keyboard.press('Space');
    await page.waitForFunction(selector => document.querySelector(selector).getAttribute('aria-checked') === 'false', {}, first);
    await page.click('.confirm-btn');
    await page.waitForFunction(() => window.audit.calls.length === 1);
    const request = await page.evaluate(() => window.audit.calls[0]);
    assert.equal(request.url, `https://${cdn}/photo-2.jpg`);
    assert.equal(request.file_name, '图集_2.jpg');
    assert.equal(request.headers.Referer, referer);
    assert.equal(request.headers.Cookie, undefined);
  }
  results.push('Kuaishou and Xiaohongshu share submission opens selection and saves only the chosen image with its original index.');
}

export async function checkWeiboSubmit(page, base, results) {
  const source = 'https://weibo.com/5926682210/FBqgOmDxO';
  const select = '[aria-label="视频格式选择"]';
  const standard = 'https://fixture.sinaimg.cn/standard.mp4';
  await page.goto(base + '?pendingPlatform=1&ffmpeg=false&toolsMissing=1');
  await page.waitForSelector('.new-task-form textarea');
  await page.evaluate(standard => {
    const format = (id, label, height, url) => ({
      id, label, height, width: height, url, has_video: true, has_audio: true,
      requires_ffmpeg: false, extension: 'mp4',
    });
    window.audit.result = {
      title: '微博公开视频', extractor: 'WeiboPublic', media_type: 'video', subtitles: [],
      ffmpeg_available: false, formats: [
        format('weibo-hd', '官方高清', 480, 'https://fixture.sinaimg.cn/hd.mp4'),
        format('weibo-sd', '官方普通', 360, standard),
      ],
    };
  }, standard);
  await enterUrl(page, source);
  await page.click('.confirm-btn');
  await page.waitForSelector(select);
  assert.match(await page.$eval(select, node => node.textContent), /官方高清/);
  assert.equal(await page.$('.media-tools-card'), null);
  await page.locator(select).click();
  await page.waitForFunction(() => [...document.querySelectorAll('[role="option"]')].some(node => node.textContent.includes('官方普通')));
  await page.evaluate(() => [...document.querySelectorAll('[role="option"]')].find(node => node.textContent.includes('官方普通'))?.click());
  await page.click('.confirm-btn');
  await page.waitForFunction(() => window.audit.calls.length === 1);
  const task = await page.evaluate(() => window.audit.calls[0]);
  assert.deepEqual([task.url, task.media.extractor, task.media.format_id, task.media.url, task.media.requires_ffmpeg],
    [source, 'WeiboPublic', 'weibo-sd', standard, false]);
  results.push('Weibo selects an official quality and submits its exact URL without asking for unavailable media tools.');
}

export async function checkTelegramSubmit(page, base, results) {
  const album = 'https://t.me/example_group/123';
  const audio = 'https://t.me/example_group/124';
  const document = 'https://t.me/example_group/125';
  const unavailable = 'https://t.me/c/3221225472/12/126';
  const file = (filename, kind) => ({ filename, kind, bytes: 1200, url: `https://cdn4.telesco.pe/file/${filename}?token=fixture` });
  const fixtures = [
    {url:album,title:'图集',attachments:[file('picture-one.jpg','image'),file('picture-two.jpg','image')]},
    {url:audio,title:'录音',attachments:[file('sample.ogg','audio')]},
    {url:document,title:'附件',attachments:[file('sample.pdf','document')]},
    {url:unavailable,title:'私有消息',attachments:[],error:'请使用有权限的账号',official_url:unavailable},
  ];
  await page.goto(base + '?ffmpeg=false&toolsMissing=1', { waitUntil:'domcontentloaded' });
  await page.waitForSelector('.new-task-form textarea');
  await page.evaluate(posts => { window.audit.telegramResult = input => ({ posts:posts.filter(post => input.urls.includes(post.url)) }); }, fixtures);
  await enterUrl(page, 'https://telegram.me/s/example_group/123?tracking=fixture');
  await page.click('.confirm-btn');
  await page.waitForFunction(() => document.querySelectorAll('.telegram-list input:checked').length === 2);
  assert.equal(await page.$('.media-tools-card'), null);
  assert.deepEqual(await page.evaluate(() => window.audit.telegramInputs), [{urls:[album]}]);
  assert.equal(await page.evaluate(() => window.audit.calls.length), 0);
  await page.click('.confirm-btn');
  await page.waitForFunction(() => window.audit.calls.length === 2);
  const albumTasks = await page.evaluate(() => window.audit.calls.map(task => [task.file_name, task.source, task.headers]));
  assert.deepEqual(albumTasks, [['picture-one.jpg','telegram',{}],['picture-two.jpg','telegram',{}]]);

  await page.goto(base, { waitUntil:'domcontentloaded' });
  await page.waitForSelector('.new-task-form');
  await page.evaluate(posts => { window.audit.telegramResult = input => ({ posts:posts.filter(post => input.urls.includes(post.url)) }); }, fixtures);
  await enterUrl(page, [audio, document, unavailable].join('\n'));
  await page.click('.confirm-btn');
  await page.waitForSelector('.telegram-unavailable');
  await page.waitForFunction(() => document.querySelectorAll('.telegram-list input:checked').length === 2);
  assert.deepEqual(await page.evaluate(() => window.audit.telegramInputs), [{urls:[audio,document,unavailable]}]);
  await page.click('.confirm-btn');
  await page.waitForFunction(() => window.audit.calls.length === 2);
  assert.deepEqual(await page.evaluate(() => window.audit.calls.map(task => [task.file_name, task.source])), [['sample.ogg','telegram'],['sample.pdf','telegram']]);

  await page.goto(base, { waitUntil:'domcontentloaded' });
  await page.waitForSelector('.new-task-form');
  await page.evaluate(posts => { window.audit.telegramResult = input => input.urls
    ? {posts:posts.filter(post => input.urls.includes(post.url))}
    : {posts:(input.before ? [posts[2],posts[1]] : [posts[1]]).map(post => ({...post,date:'2026-11-28T08:00:00Z',attachments:[]})),
       next_before:input.before ? undefined : 124}; }, fixtures);
  await enterUrl(page, 'https://telegram.dog/example_group');
  await page.waitForSelector('.telegram-date-fields input[type="date"]');
  await page.click('.confirm-btn');
  await page.waitForSelector('.telegram-list input');
  assert.equal(await page.evaluate(() => window.audit.telegramInputs[0].scope_url), 'https://t.me/s/example_group');
  assert.equal(await page.evaluate(() => window.audit.telegramInputs[0].date_from), await page.$eval('.telegram-date-fields input', el=>el.value));
  assert.equal(await page.evaluate(() => window.audit.telegramInputs[0].utc_offset_minutes === -new Date().getTimezoneOffset()), true);
  await page.waitForFunction(() => [...document.querySelectorAll('.telegram-picker button')]
    .some(button => button.textContent === '加载更早消息' && !button.disabled));
  await page.evaluate(() => [...document.querySelectorAll('.telegram-picker button')]
    .find(button => button.textContent === '加载更早消息').click());
  await page.waitForFunction(() => document.querySelectorAll('.telegram-list input').length === 2);
  assert.equal(await page.evaluate(() => window.audit.telegramInputs[1].before), 124);
  await page.click('.telegram-list input');
  await page.click('.confirm-btn');
  await page.waitForSelector('[aria-label="Telegram 附件列表"]');
  assert.deepEqual(await page.evaluate(() => window.audit.telegramInputs[2]), {urls:[document]});

  await page.goto(base, { waitUntil:'domcontentloaded' });
  await page.waitForSelector('.new-task-form');
  await enterUrl(page, 'https://telegram.dog/c/3221225472/12/123?token=fixture');
  await page.waitForFunction(() => document.querySelector('.confirm-btn')?.textContent === '在 Telegram 授权下载');
  assert.equal(await page.evaluate(() => window.audit.openedTelegram), undefined);
  await page.click('.confirm-btn');
  await page.waitForFunction(() => window.audit.openedTelegram === 'https://t.me/c/3221225472/12/123');
  await page.waitForFunction(() => document.querySelector('.confirm-btn')?.textContent === '等待 Telegram 下载');
  assert.equal(await page.$eval('.confirm-btn', button => button.disabled), true);
  await page.evaluate(() => window.audit.telegramWebEvent({session_id:'wrong-window',phase:'ready',filename:'unexpected.pdf',size:256}));
  assert.equal(await page.$eval('.confirm-btn', button => button.disabled), true);
  await page.evaluate(() => window.audit.telegramWebEvent({session_id:'telegram-fixture',phase:'ready',filename:'document.pdf',size:256}));
  await page.waitForFunction(() => document.querySelector('.confirm-btn')?.textContent === '保存到猫步');
  assert.equal(await page.$eval('[aria-label="Telegram 授权下载"]', card => card.textContent.includes('document.pdf')), true);
  assert.equal(await page.evaluate(() => window.audit.acceptedTelegram), undefined);
  await page.click('.confirm-btn');
  await page.waitForFunction(() => window.audit.created?.id === 'completed-telegram-fixture');
  assert.deepEqual(await page.evaluate(() => [window.audit.acceptedTelegram,window.audit.closedTelegram]), ['telegram-fixture','telegram-fixture']);
  assert.deepEqual(await page.evaluate(() => [window.audit.calls.length, window.audit.telegramInputs.length]), [0, 0]);
  await enterUrl(page, 'https://t.me/+synthetic');
  await page.waitForFunction(() => document.querySelector('.confirm-btn').disabled
    && document.querySelector('.media-empty-hint')?.textContent.includes('具体的 Telegram 消息链接'));
  assert.deepEqual(await page.evaluate(() => [window.audit.calls.length, window.audit.telegramInputs.length]), [0, 0]);
  results.push('Telegram album, paste batch, date paging and selection queue exact attachments. Official private attachment goes through download-ready state and explicit local save.');
}

export async function checkBilibiliCollectionSubmit(page, base, results) {
  const source = 'https://b23.tv/AIbnit0';
  const chosen = 'https://www.bilibili.com/video/BV1KkHf6NEV4';
  await page.goto(base + '?pendingPlatform=1');
  await page.waitForSelector('.new-task-form textarea');
  await page.evaluate(chosen => {
    window.audit.result = {
      title: '官方合集', extractor: 'BiliBiliUgc', media_type: 'collection',
      subtitles: [], formats: [], ffmpeg_available: true, episodes: [
        { index: 17, title: 'Nuke', url: chosen },
        { index: 18, title: 'Mari', url: 'https://www.bilibili.com/video/BV177Hf6HE5Z', current: true },
      ],
    };
  }, chosen);
  await enterUrl(page, source);
  await page.click('.confirm-btn');
  const mari = '[aria-label="P18 Mari"]', nuke = '[aria-label="P17 Nuke"]';
  await page.waitForSelector(mari);
  assert.deepEqual(await page.$$eval('.episode-picker-list [aria-checked="true"]', nodes =>
    nodes.map(node => node.getAttribute('aria-label'))), ['P18 Mari']);
  await page.focus(mari);
  await page.keyboard.press('Space');
  await page.focus(nuke);
  await page.keyboard.press('Space');
  await page.click('[aria-label="画质偏好"]');
  await page.waitForFunction(() => [...document.querySelectorAll('[role="option"]')].some(node => node.textContent.includes('360P')));
  await page.evaluate(() => [...document.querySelectorAll('[role="option"]')].find(node => node.textContent.includes('360P'))?.click());
  await page.click('.confirm-btn');
  await page.waitForFunction(() => window.audit.calls.length === 1);
  const task = await page.evaluate(() => window.audit.calls[0]);
  assert.equal(task.url, chosen);
  assert.match(task.media.format_id, /height<=360/);
  results.push('Bilibili UGC short link checks only the current item and submits a different episode only after explicit selection.');
}

export async function checkXSpaceSubmit(page, base, results) {
  const space = 'https://x.com/i/spaces/1OwxWwQOPlNxQ';
  for (const source of [space, 'https://t.co/SpaceExample']) {
    await page.goto(base + '?pendingPlatform=1');
    await page.waitForSelector('.new-task-form');
    await page.evaluate(async space => {
      const {api}=await import('/src/api.ts');
      api.mediaNormalizeUrl = async () => space;
      window.audit.result={title:'X Spaces 回放',extractor:'TwitterSpaces',media_type:'audio',subtitles:[],formats:[
        {id:'0',label:'AAC 音轨',has_video:false,has_audio:true,requires_ffmpeg:false,extension:'m4a'},
      ]};
    }, space);
    await enterUrl(page, source);
    await page.click('.confirm-btn');
    await page.waitForSelector('[aria-label="音频格式选择"]');
    assert.deepEqual(await page.evaluate(() => window.audit.probeUrls), [source]);
    assert.equal(await page.evaluate(() => window.audit.calls.length), 0);
    await page.click('.confirm-btn');
    await page.waitForFunction(() => window.audit.calls.length === 1);
    const request = await page.evaluate(() => window.audit.calls[0]);
    assert.equal(request.media.format_id, '0');
  }
  results.push('Official X Spaces and its short redirects open the audio selector before creating tasks.');
}

export async function checkCloudOfficialFallback(page, base, results) {
  await page.goto(base);
  await page.waitForSelector('.new-task-form');
  await page.evaluate(async () => {
    const { api } = await import('/src/api.ts');
    api.lanzouInspectShare = async () => { throw new Error('请在官方页面完成验证'); };
    api.openExternalUrl = async url => { window.audit.openedCloudPage = url; };
  });
  const url = 'https://wwx.lanzoux.com/example';
  await enterUrl(page, url);
  const label = '打开官方分享页';
  await page.waitForFunction(label => Array.from(document.querySelectorAll('.new-task-form button'))
    .some(button => button.textContent.includes(label)), {}, label);
  await page.evaluate(label => Array.from(document.querySelectorAll('.new-task-form button'))
    .find(button => button.textContent.includes(label)).click(), label);
  assert.equal(await page.evaluate(() => window.audit.openedCloudPage), url);
  assert.equal(await page.evaluate(() => window.audit.calls.length), 0);
  await enterUrl(page, 'https://www.lanzoux.com.example.test/file');
  await page.waitForFunction(label => !Array.from(document.querySelectorAll('.new-task-form button'))
    .some(button => button.textContent.includes(label)), {}, label);
  const enterprise = 'https://pan.baidu.com/apaas/share?surl=public-fixture_01&pwd=test';
  await enterUrl(page, enterprise);
  await page.waitForFunction(() => document.querySelector('.confirm-btn')?.textContent === '打开官方分享页');
  assert.equal(await page.evaluate(() => window.audit.openedCloudPage), url);
  await page.click('.confirm-btn');
  await page.waitForFunction(value => window.audit.openedCloudPage === value, {}, enterprise);
  assert.deepEqual(await page.evaluate(() => [window.audit.calls.length, window.audit.batchCalls.length]), [0, 0]);
  results.push('Cloud fallback opens only the original official share on an explicit click.');
}

export async function checkPan123PassCode(page, base, results) {
  await page.goto(base);
  await page.waitForSelector('.new-task-form');
  await page.evaluate(async () => {
    const { api } = await import('/src/api.ts');
    window.audit.pan123Passwords = [];
    api.pan123InspectShare = async ({ url, pass_code }) => {
      const shareKey = new URL(url).pathname.split('/').pop();
      const ready = pass_code === (shareKey === 'linked' ? 'url-code' : 'new-code');
      return { title: shareKey, share_key: shareKey, requires_password: !ready,
        files: ready ? [{ id: 123, name: shareKey + '.json', kind: 'file', size: 25,
          s3_key_flag: 'bucket', etag: 'fixture' }] : [] };
    };
    api.pan123ResolveFile = async ({ share_key, pass_code }) => {
      window.audit.pan123Passwords.push([share_key, pass_code]);
      return { url: 'https://cdn.example.test/file.json', headers: {} };
    };
  });
  await enterUrl(page, 'https://www.123pan.com/s/linked?SharePwd=url-code');
  await page.waitForSelector('.cloud-share-file-list label input:checked');
  await page.click('.confirm-btn');
  await page.waitForFunction(() => window.audit.calls.length === 1);
  await enterUrl(page, 'https://www.123pan.com/s/manual');
  const passwordInput = '.cloud-share-passcode-box input';
  await page.waitForSelector(passwordInput);
  assert.equal(await page.$eval('.confirm-btn', button => button.disabled), true);
  await page.type(passwordInput, 'new-code');
  await page.click('.cloud-share-passcode-box button');
  await page.waitForSelector('.cloud-share-file-list label input:checked');
  await page.click('.confirm-btn');
  await page.waitForFunction(() => window.audit.calls.length === 2);
  assert.deepEqual(await page.evaluate(() => window.audit.pan123Passwords), [['linked', 'url-code'], ['manual', 'new-code']]);
  const tasks = await page.evaluate(() => window.audit.calls);
  assert.deepEqual(tasks.map(task => [task.source, task.file_name, task.headers]), [
    ['pan123', 'linked.json', {}], ['pan123', 'manual.json', {}],
  ]);
  results.push('123 shares resolve with their own accepted URL or manually entered code, without putting codes in download headers');
}

export async function checkSourceSelection(page, base, results) {
  await page.goto(base + '?mode=torrent');
  await page.waitForFunction(() => window.audit.inspectCount === 1 && document.body.textContent.includes('movie.mkv'));
  await page.evaluate(() => [...document.querySelectorAll('button')]
    .find(button => /全不选|取消全选|全取消/.test(button.textContent.trim())).click());
  assert.equal(await page.$eval('.confirm-btn', button => button.disabled), true);
  assert.equal(await page.evaluate(() => window.audit.inspectCount), 1);
  results.push('Dropped torrent is inspected once; empty selection cannot download all files');

  await page.goto(base);
  await page.waitForSelector('.new-task-form');
  const batch = await page.evaluate(async () => {
    const { createSelectedTasks } = await import('/src/components/modals/create-selected-tasks.ts');
    let active = 0, peak = 0;
    const results = await createSelectedTasks(Array.from({ length: 11 }, (_, i) => i), async i => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      if (i === 3) throw new Error('fixture');
      return i;
    });
    return { peak, order: results.map(result => result.status === 'fulfilled' ? result.value : -1) };
  });
  assert.deepEqual(batch, { peak: 4, order: [0,1,2,-1,4,5,6,7,8,9,10] });
  results.push('A failed item does not stop a bounded batch or reorder its results');
  await page.evaluate(async () => {
    const { api } = await import('/src/api.ts');
    window.audit.pendingShares = {};
    api.lanzouInspectShare = async ({url}) => new Promise(resolve => {
      const id = new URL(url).pathname.slice(1);
      window.audit.pendingShares[id] = () => resolve({title:id,
        files: Array.from({length:6}, (_, i) => ({
          id:id+i, name:id+i+'.zip', size:123,url,kind:'file'
        }))
      });
    });
  });
  await enterUrl(page, 'https://wwx.lanzoux.com/previous');
  await page.waitForFunction(() => typeof window.audit.pendingShares.previous === 'function');
  await enterUrl(page, 'https://wwx.lanzoux.com/current');
  await page.waitForFunction(() => typeof window.audit.pendingShares.current === 'function');
  assert.equal(await page.$eval('.confirm-btn', button => button.disabled), true);
  await page.evaluate(() => window.audit.pendingShares.current());
  await page.waitForSelector('.cloud-share-file-list label input:checked');
  await page.evaluate(() => window.audit.pendingShares.previous());
  assert.match(await page.$eval('.cloud-share-file-list', list => list.textContent), /current0\.zip/);
  const selectCurrentFiles = () => page.evaluate(() => [...document.querySelectorAll('button')]
    .find(button => button.title === '选择或取消选择当前显示的文件').click());
  await selectCurrentFiles();
  assert.equal(await page.$eval('.confirm-btn', button => button.disabled), true);
  await page.type('input[placeholder="搜索文件或路径..."]', 'current2');
  await selectCurrentFiles();
  await page.focus('input[placeholder="搜索文件或路径..."]');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  assert.equal(await page.$$eval('.cloud-share-file-list input:checked', els => els.length), 1);
  results.push('Late share inspection cannot replace current files; filtered select-all selects only the visible item');

  for (const [url, inspect, resolve] of [
    ['https://pan.baidu.com/s/1fixture', 'baidupanInspectShare', 'baidupanResolveFile'],
    ['https://pan.quark.cn/s/fixture', 'quarkInspectShare', 'quarkResolveFile'],
  ]) {
    await page.goto(base);
    await page.waitForSelector('.new-task-form');
    await page.evaluate(async ({inspect, resolve}) => {
      const { api } = await import('/src/api.ts');
      window.__TAURI_INTERNALS__ = {};
      api[inspect] = async () => ({
        title:'share title', files:[{ id:'fixture', name:'file.zip', path:'file.zip', size:55, kind:'drive#file' }],
        pwd_id:'fixture', surl:'fixture', file_count:1, folder_count:0, total_size:55,
      });
      api.mediaCredentialGet = async () => ({cookie:'fixture-only'});
      api[resolve] = async () => ({url:'https://cdn.example.test/file.zip', headers:{Referer:'https://example.test/'}});
    }, { inspect, resolve });
    await enterUrl(page, url);
    await page.waitForSelector('.cloud-share-file-list label input:checked');
    await page.click('.confirm-btn');
    await page.waitForFunction(() => window.audit.calls.length === 1);
    const request = await page.evaluate(() => window.audit.calls[0]);
    assert.equal(request.file_name, 'file.zip');
    assert.deepEqual(request.headers, {Referer:'https://example.test/'});
  }
  results.push('Baidu and Quark use the resolved file name and target-scoped headers');
}
