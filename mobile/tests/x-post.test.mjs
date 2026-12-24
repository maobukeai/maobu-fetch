import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const script = fs.readFileSync(new URL('../app/src/main/assets/x-post.js', import.meta.url), 'utf8');

class El {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.parentElement = null;
    this.hidden = false;
    this.inert = false;
    this.style = attrs.style || {};
    this.innerText = attrs.innerText || '';
    this.rect = attrs.rect || { width: 320, height: 180 };
    this.clicked = false;
    if (attrs.href !== undefined) this.href = attrs.href;
    if (attrs.src !== undefined) this.src = attrs.src;
    if (attrs.currentSrc !== undefined) this.currentSrc = attrs.currentSrc;
    if (attrs.poster !== undefined) this.poster = attrs.poster;
    children.forEach(c => this.append(c));
  }
  append(child) {
    child.parentElement = this;
    this.children.push(child);
    return this;
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  getBoundingClientRect() { return this.rect; }
  getClientRects() { return this.rect.width > 0 && this.rect.height > 0 ? [this.rect] : []; }
  click() {
    this.clicked = true;
    if (typeof this.attrs.onClick === 'function') this.attrs.onClick(this);
  }
  matches(selector) {
    return selector.split(',').some(raw => {
      const part = raw.trim();
      if (!part) return false;
      if (part === 'article' || part === 'video' || part === 'img' || part === 'button' || part === 'a' || part === 'time') {
        return this.tagName === part.toUpperCase();
      }
      if (part === 'a[href]') return this.tagName === 'A' && typeof this.href === 'string';
      if (part === 'div[role="link"]') return this.tagName === 'DIV' && this.getAttribute('role') === 'link';
      if (part === '[role="button"]') return this.getAttribute('role') === 'button';
      if (part === '[role="dialog"][aria-modal="true"]') {
        return this.getAttribute('role') === 'dialog' && this.getAttribute('aria-modal') === 'true';
      }
      if (part === 'input[autocomplete="username"]') {
        return this.tagName === 'INPUT' && this.getAttribute('autocomplete') === 'username';
      }
      const exactAttr = /^(?:([a-z]+))?\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/.exec(part);
      if (exactAttr) {
        const [, tag, attr, val] = exactAttr;
        if (tag && this.tagName !== tag.toUpperCase()) return false;
        return this.getAttribute(attr) === val;
      }
      const subAttr = /^\[([a-zA-Z0-9_-]+)\*="([^"]*)"\]$/.exec(part);
      if (subAttr) {
        const val = this.getAttribute(subAttr[1]) || '';
        return val.includes(subAttr[2]);
      }
      return false;
    });
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) {
      if (node.matches(selector)) return node;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const parts = selector.split(',').map(s => s.trim()).filter(Boolean);
    const visit = node => {
      for (const child of node.children) {
        for (const part of parts) {
          if (part.includes(' ')) {
            const [anc, desc] = part.split(/\s+/, 2);
            if (child.matches(desc) && child.parentElement && child.parentElement.closest(anc)) {
              out.push(child);
              break;
            }
          } else if (child.matches(part)) {
            out.push(child);
            break;
          }
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function runReader({ url, title = '', body, id, perf = [], extraUrls }) {
  const doc = {
    title,
    body,
    querySelector: s => body.querySelector(s),
    querySelectorAll: s => body.querySelectorAll(s),
  };
  const location = new URL(url);
  const fn = vm.runInNewContext(script, {
    URL,
    Set,
    Array,
    Object,
    Number,
    location,
    document: doc,
    getComputedStyle: el => ({
      display: el.style.display || 'block',
      visibility: el.style.visibility || 'visible',
      opacity: el.style.opacity !== undefined ? String(el.style.opacity) : '1',
      filter: el.style.filter || 'none',
    }),
    performance: { getEntriesByType: () => perf.map(name => ({ name })) },
  });
  return extraUrls !== undefined ? fn(id, extraUrls) : fn(id);
}

test('2026 X mobile web without <time> or data-testid dismisses app nag and extracts progressive/fiber variants', () => {
  const id = '2136034985047912656';
  const vid = '2136033230830571520';
  const dismissBtn = new El('button', { 'aria-label': 'Dismiss' });
  const appNag = new El('div', {
    role: 'dialog',
    'aria-modal': 'true',
    innerText: 'See this post in the app\nOpen X\nNot now',
  }, [dismissBtn]);

  const video = new El('video', {
    poster: `https://pbs.twimg.com/amplify_video_thumb/${vid}/img/thumb.jpg`,
    src: 'blob:https://x.com/mock-blob',
  });
  const playerWrap = new El('div', {}, [video]);
  playerWrap['__reactProps$abc'] = { className: 'player-wrap' };
  playerWrap['__reactFiber$abc'] = {
    memoizedProps: {
      children: [null, null, null, [null, null, {
        props: {
          controlBarTopContent: {
            props: {
              media: {
                video_info: {
                  variants: [
                    { url: `https://video.twimg.com/amplify_video/${vid}/pl/master.m3u8?tag=29` },
                    { url: `https://video.twimg.com/amplify_video/${vid}/vid/avc1/1920x1080/hi.mp4?tag=29`, bitrate: 10368000 },
                    { url: `https://video.twimg.com/amplify_video/${vid}/vid/avc1/1280x720/md.mp4?tag=29`, bitrate: 2176000 },
                    { url: 'https://video.twimg.com/amplify_video/999999999/vid/avc1/1920x1080/foreign.mp4', bitrate: 9999999 },
                  ],
                },
              },
            },
          },
        },
      }]],
    },
    return: {
      memoizedProps: {
        progressiveSrc: `https://video.twimg.com/amplify_video/${vid}/vid/avc1/1920x1080/hi.mp4?tag=29`,
        downloadUrl: `https://video.twimg.com/amplify_video/${vid}/vid/avc1/640x360/lo.mp4?tag=29`,
      },
    },
  };

  const article = new El('article', {}, [
    new El('a', { href: `https://m.x.com/JoachimDan87142/status/${id}?launch_app_store=true` }),
    playerWrap,
  ]);
  const replyArticle = new El('article', {}, [
    new El('a', { href: 'https://m.x.com/other/status/9999999999999' }),
    new El('img', { src: 'https://pbs.twimg.com/media/reply-pic.jpg' }),
  ]);
  const body = new El('body', {}, [appNag, article, replyArticle]);

  const res = runReader({
    url: `https://x.com/JoachimDan87142/status/${id}?s=19`,
    title: 'Joachim Danielsen on X: "Opus 5.6 onboarding animations" / X',
    body,
    id,
  });

  assert.equal(dismissBtn.clicked, true);
  assert.equal(res.state, 'ready');
  assert.equal(res.title, 'Opus 5.6 onboarding animations');
  const urls = res.items.map(i => i.url);
  assert.ok(urls.some(u => u.includes('/1920x1080/hi.mp4')));
  assert.ok(urls.some(u => u.includes('/1280x720/md.mp4')));
  assert.ok(urls.some(u => u.includes('/640x360/lo.mp4')));
  assert.ok(urls.some(u => u.includes('/pl/master.m3u8')));
  assert.ok(!urls.some(u => u.includes('999999999')), 'Foreign video ID must be rejected');
  assert.ok(!urls.some(u => u.includes('reply-pic')), 'Reply media must be rejected');
});

test('2026 X mobile photo album without data-testid extracts own photos inside inert wrappers and excludes quote & avatars', () => {
  const id = '894001459754180609';
  const quoteCard = new El('div', { role: 'link' }, [
    new El('a', { href: 'https://m.x.com/other/status/111111111' }),
    new El('img', { src: 'https://pbs.twimg.com/media/quoted.jpg' }),
  ]);
  const inertWrap = new El('div', {}, [
    new El('a', { href: `https://m.x.com/perrypumas/status/${id}/photo/1` }, [
      new El('img', { src: 'https://pbs.twimg.com/media/pic1?format=jpg&name=small' }),
    ]),
    new El('a', { href: `https://m.x.com/perrypumas/status/${id}/photo/2` }, [
      new El('img', { src: 'https://pbs.twimg.com/media/pic2?format=png&name=small' }),
    ]),
  ]);
  inertWrap.inert = true;
  const article = new El('article', {}, [
    new El('a', { href: `https://m.x.com/perrypumas/status/${id}` }),
    new El('img', { src: 'https://pbs.twimg.com/profile_images/123/avatar.jpg' }),
    inertWrap,
    quoteCard,
  ]);
  const body = new El('body', {}, [article]);

  const res = runReader({
    url: `https://x.com/perrypumas/status/${id}`,
    title: 'X 上的 Perry High Football：“Thank you Big Two Toyota!” / X',
    body,
    id,
  });

  assert.equal(res.state, 'ready');
  assert.equal(res.title, 'Thank you Big Two Toyota!');
  assert.deepEqual(Array.from(res.items, i => [i.kind, i.group, i.url]), [
    ['image', 1, 'https://pbs.twimg.com/media/pic1?format=jpg&name=small'],
    ['image', 2, 'https://pbs.twimg.com/media/pic2?format=png&name=small'],
  ]);
});

test('extraUrls from WebView interception supplies video when React props are unavailable while filtering chunks', () => {
  const id = '2136034985047912656';
  const vid = '2136033230830571520';
  const video = new El('video', {
    poster: `https://pbs.twimg.com/amplify_video_thumb/${vid}/img/thumb.jpg`,
  });
  const article = new El('article', {}, [
    new El('a', { href: `https://m.x.com/user/status/${id}` }),
    video,
  ]);
  const body = new El('body', {}, [article]);

  const res = runReader({
    url: `https://x.com/user/status/${id}`,
    body,
    id,
    extraUrls: [
      `https://video.twimg.com/amplify_video/${vid}/pl/master.m3u8?tag=29`,
      `https://video.twimg.com/amplify_video/${vid}/pl/avc1/1280x720/child.m3u8`,
      `https://video.twimg.com/amplify_video/${vid}/vid/mp4a/audio.mp4`,
      `https://video.twimg.com/amplify_video/999999/pl/foreign.m3u8`,
    ],
  });

  assert.equal(res.state, 'ready');
  assert.deepEqual(Array.from(res.items, i => [i.kind, i.url]), [
    ['hls', `https://video.twimg.com/amplify_video/${vid}/pl/master.m3u8?tag=29`],
  ]);
});

test('real login modal and age modal are still strictly gated', () => {
  const id = '2136034985047912656';
  const loginModal = new El('div', {
    role: 'dialog',
    'aria-modal': 'true',
    innerText: 'Sign in to X to continue',
  }, [new El('input', { autocomplete: 'username' })]);
  const resLogin = runReader({
    url: `https://x.com/user/status/${id}`,
    body: new El('body', {}, [loginModal]),
    id,
  });
  assert.equal(resLogin.state, 'login');

  const ageModal = new El('div', {
    role: 'dialog',
    'aria-modal': 'true',
    innerText: 'Verify your age to view this post',
  });
  const resAge = runReader({
    url: `https://x.com/user/status/${id}`,
    body: new El('body', {}, [ageModal]),
    id,
  });
  assert.equal(resAge.state, 'age');
});
