import { describe, expect, it } from 'vitest';
import { markdownToHtml } from 'satteri';
import { embedFor, lazyImages, mediaEmbeds, orientation } from '../src/lib/markdown/media.mjs';
import { externalLinks } from '../src/lib/markdown/external-links.mjs';

// Same pipeline as astro.config.mjs (minus Shiki). Local /img/... files are measured
// from public/; remote probing is off in tests (vitest.config.ts).
const render = async (md: string) =>
  (
    await markdownToHtml(md, {
      features: { gfm: true, subscript: true, smartPunctuation: false },
      mdastPlugins: [mediaEmbeds],
      hastPlugins: [externalLinks, lazyImages],
    })
  ).html.trim();

describe('standalone images', () => {
  it('sizes by orientation using the real file size (public/img/kiri.jpg is 640x640)', async () => {
    expect(await render('![方](/img/kiri.jpg)')).toBe(
      '<figure class="media media-image is-square" style="--w:640px;--ar:1"><img src="/img/kiri.jpg" alt="方" width="640" height="640" loading="lazy" decoding="async"></figure>',
    );
  });

  it('adds a caption from the title', async () => {
    expect(await render('![图](/img/kiri.jpg "标题")')).toContain('<figcaption>标题</figcaption></figure>');
  });

  it('falls back to browser-side sizing when the size is unknown', async () => {
    expect(await render('![x](https://media.example/a.webp)')).toBe(
      '<figure class="media media-image is-unknown"><img src="https://media.example/a.webp" alt="x" loading="lazy" decoding="async"></figure>',
    );
  });

  it('classifies orientation', () => {
    expect(orientation(1600, 900)).toBe('landscape');
    expect(orientation(600, 1080)).toBe('portrait');
    expect(orientation(1000, 1050)).toBe('square');
  });
});

describe('galleries', () => {
  it('builds one structure for both layouts: album positions, stack shape, caption slot', async () => {
    const html = await render('![a](/img/kiri.jpg "一")\n![b](https://media.example/b.webp)\n![c](https://media.example/c.mp4)');
    // A video / an unreadable image: no --min-ar, so the touch stack reserves the full height.
    expect(html).toMatch(/^<div class="gallery" role="group" aria-label="图集，共 3 张"><div class="gallery-track" tabindex="0"><div class="album" style="--album-ar:\d+\/\d+">/);
    // Every cell has its album place as percentages, and its outer corners.
    expect(html.match(/<figure class="gallery-item[^"]*" style="(--ar:\d+\/\d+;)?--x:[\d.]+%;--y:[\d.]+%;--w:[\d.]+%;--h:[\d.]+%;--rad:[^;]+;--hs:[\d.]+;--ox:[\d.]+%;--oy:[\d.]+%">/g)).toHaveLength(3);
    expect(html).toContain('style="--ar:640/640;--x:'); // known shape, for the stack
    expect(html).toContain('<figcaption>一</figcaption>'); // on its own picture (album)
    expect(html).toMatch(/<figure class="gallery-item gallery-video"[^>]*><video controls/);
    // ...and every caption in one slot for the stack (as tall as the longest).
    expect(html).toContain('<div class="gallery-captions"><p class="is-current">一</p><p></p><p></p></div></div>');
  });

  it('lays out two squares side by side, rounding only the outer corners', async () => {
    const html = await render('![a](/img/kiri.jpg)\n![b](/img/kiri.jpg)');
    expect(html).toMatch(/^<div class="gallery"[^>]* style="--min-ar:1">/);
    expect(html).toContain('<div class="album" style="--album-ar:430/213">');
    // Hover (mouse): each grows towards the inside, from its outer edge.
    expect(html).toContain('--x:0%;--y:0%;--w:49.535%;--h:100%;--rad:6px 0 0 6px;--hs:1.12;--ox:0%;--oy:50%"');
    expect(html).toContain('--x:50.465%;--y:0%;--w:49.535%;--h:100%;--rad:0 6px 6px 0;--hs:1.12;--ox:100%;--oy:50%"');
    expect(html).not.toContain('gallery-captions');
  });

  it('splits more than ten pictures into even albums', async () => {
    const html = await render(Array.from({ length: 13 }, (_, i) => `![${i}](/img/kiri.jpg)`).join('\n'));
    const albums = html.split('<div class="album"').slice(1);
    expect(albums.map((a) => (a.match(/<figure/g) ?? []).length)).toEqual([7, 6]);
  });

  it('keeps blank-line-separated images as separate figures', async () => {
    const html = await render('![a](/img/kiri.jpg)\n\n![b](/img/kiri.jpg)');
    expect(html).not.toContain('gallery');
    expect(html.match(/<figure/g)).toHaveLength(2);
  });
});

describe('video, audio, inline media', () => {
  it('turns a video "image" on its own line into a figure', async () => {
    expect(await render('![猫猫](https://media.kirikira.moe/2026/cat.mp4)')).toBe(
      '<figure class="media media-video is-unknown"><video controls preload="metadata" playsinline src="https://media.kirikira.moe/2026/cat.mp4" aria-label="猫猫"></video></figure>',
    );
  });

  it('supports GIF-like looping videos and captions', async () => {
    expect(await render('![x](https://m.example/a.webm "loop")')).toContain('<video autoplay muted loop playsinline');
    expect(await render('![x](https://m.example/a.mp4 "第一次见面")')).toContain('<figcaption>第一次见面</figcaption>');
  });

  it('turns audio files into <audio>', async () => {
    expect(await render('![歌](https://m.example/song.mp3)')).toContain('<audio controls preload="metadata" src="https://m.example/song.mp3"');
  });

  it('handles media inside running text', async () => {
    expect(await render('看 ![x](https://m.example/a.mp4) 这个')).toBe(
      '<p>看 <video controls preload="metadata" playsinline src="https://m.example/a.mp4" aria-label="x"></video> 这个</p>',
    );
    // favicon.ico is 16px tall: stays inline like an emoji
    expect(await render('图标 ![i](/favicon.ico) 在文字里')).toContain('<img class="img-inline" src="/favicon.ico"');
    expect(await render('照片 ![p](/img/kiri.jpg) 在文字里')).toContain('<img class="img-block" src="/img/kiri.jpg"');
  });

  it('escapes attribute values', async () => {
    const html = await render('![a"b](https://m.example/a.mp4 "<x>")');
    expect(html).toContain('aria-label="a&quot;b"');
    expect(html).toContain('<figcaption>&lt;x&gt;</figcaption>');
  });
});

describe('embeds', () => {
  it('embeds a bare Bilibili/YouTube link that stands alone', async () => {
    expect(await render('https://www.bilibili.com/video/BV1xx411c7mD?p=2')).toContain(
      '<div class="embed"><iframe src="https://player.bilibili.com/player.html?bvid=BV1xx411c7mD&amp;page=2',
    );
    expect(await render('<https://youtu.be/dQw4w9WgXcQ>')).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
  });

  it('leaves named links and links inside sentences alone', async () => {
    expect(await render('[视频](https://www.youtube.com/watch?v=dQw4w9WgXcQ)')).not.toContain('iframe');
    expect(await render('看 https://www.youtube.com/watch?v=dQw4w9WgXcQ 吧')).not.toContain('iframe');
  });

  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90'],
    ['https://youtube.com/shorts/abcdefghijk', 'https://www.youtube-nocookie.com/embed/abcdefghijk'],
    ['https://www.bilibili.com/video/av170001', 'https://player.bilibili.com/player.html?aid=170001&page=1&autoplay=0&high_quality=1'],
    ['https://music.163.com/#/song?id=28391863', 'https://music.163.com/outchain/player?type=2&id=28391863&auto=0&height=66'],
  ])('embedFor %s', (url, src) => {
    expect(embedFor(url)?.src).toBe(src);
  });

  it('ignores everything else', () => {
    expect(embedFor('https://github.com/x')).toBeNull();
    expect(embedFor('https://www.youtube.com/channel/abc')).toBeNull();
    expect(embedFor('not a url')).toBeNull();
  });
});
