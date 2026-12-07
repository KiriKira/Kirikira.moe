import { defineHastPlugin, defineMdastPlugin } from 'satteri';
import { probeImage } from './image-size.mjs';
import { layoutAlbum, splitAlbums } from './album-layout.mjs';

/**
 * Media in plain Markdown, so posts never need hand-written HTML:
 *
 *   ![说明](a.webp)                 alone on a line -> figure sized by orientation
 *                                   (landscape 80%, portrait 50%, square 60%), click to zoom
 *   ![说明](a.webp "图注")          the same, with a caption
 *   ![a](1.webp)                     several images/videos on consecutive lines (no blank
 *   ![b](2.webp)                     line between them) -> gallery: a Telegram-style album
 *                                    on desktop, a stack of cards on touch screens
 *   ![说明](a.mp4)                   <video controls>; "loop" title = muted autoplay loop (GIF-like)
 *   ![说明](a.mp3)                   <audio controls>
 *   https://www.bilibili.com/video/BV1xx411c7mD   a bare link alone in its paragraph ->
 *   https://www.youtube.com/watch?v=dQw4w9WgXcQ   embedded player (also music.163.com songs)
 *
 * Image sizes are read at build time (image-size.mjs); the browser side lives in
 * src/scripts/media.ts (gallery controls, lightbox, sizing of unknown/video media).
 */

const VIDEO_RE = /\.(mp4|webm|m4v|mov|ogv)(\?.*)?$/i;
const AUDIO_RE = /\.(mp3|m4a|aac|ogg|oga|opus|flac|wav)(\?.*)?$/i;

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Seconds from YouTube's t= / start= ("90", "1m30s", "1h2m3s"). */
function seconds(t) {
  if (!t) return 0;
  if (/^\d+$/.test(t)) return Number(t);
  const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
}

/** Player iframe for a supported video/music page URL, or null. */
export function embedFor(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m)\./, '');

  if (host === 'youtube.com' || host === 'youtu.be' || host === 'youtube-nocookie.com') {
    let id = null;
    if (host === 'youtu.be') id = url.pathname.slice(1);
    else if (url.pathname === '/watch') id = url.searchParams.get('v');
    else id = url.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/)?.[1] ?? null;
    if (!id || !/^[\w-]{6,}$/.test(id)) return null;
    const start = seconds(url.searchParams.get('t') ?? url.searchParams.get('start'));
    const src = `https://www.youtube-nocookie.com/embed/${id}${start ? `?start=${start}` : ''}`;
    return { kind: 'video', src, title: 'YouTube video' };
  }

  if (host === 'bilibili.com' || host === 'player.bilibili.com') {
    const m = url.pathname.match(/^\/video\/(BV[\w]+|av\d+)/i);
    const bvid = url.searchParams.get('bvid') ?? (m && /^BV/i.test(m[1]) ? m[1] : null);
    const aid = url.searchParams.get('aid') ?? (m && /^av/i.test(m[1]) ? m[1].slice(2) : null);
    if (!bvid && !aid) return null;
    const params = new URLSearchParams(bvid ? { bvid } : { aid });
    params.set('page', url.searchParams.get('p') ?? '1');
    params.set('autoplay', '0');
    params.set('high_quality', '1');
    return { kind: 'video', src: `https://player.bilibili.com/player.html?${params}`, title: 'Bilibili video' };
  }

  if (host === 'music.163.com') {
    // Song pages live in the hash: https://music.163.com/#/song?id=123
    const id = (url.hash.match(/song\?id=(\d+)/) ?? url.search.match(/[?&]id=(\d+)/))?.[1];
    if (!id || !/song/.test(url.hash + url.pathname)) return null;
    return {
      kind: 'music',
      src: `https://music.163.com/outchain/player?type=2&id=${id}&auto=0&height=66`,
      title: 'NetEase Cloud Music',
    };
  }
  return null;
}

/** landscape / portrait / square, the classes the CSS sizes figures by. */
export function orientation(width, height) {
  const r = width / height;
  return r >= 1.15 ? 'landscape' : r <= 0.87 ? 'portrait' : 'square';
}

const kindOf = (url) => (VIDEO_RE.test(url) ? 'video' : AUDIO_RE.test(url) ? 'audio' : 'image');

function captionHtml(title) {
  return title && title !== 'loop' ? `<figcaption>${esc(title)}</figcaption>` : '';
}

function videoTag(url, alt, title) {
  const attrs = title === 'loop' ? 'autoplay muted loop playsinline' : 'controls preload="metadata" playsinline';
  return `<video ${attrs} src="${esc(url)}"${alt ? ` aria-label="${esc(alt)}"` : ''}></video>`;
}

function audioTag(url, alt) {
  return `<audio controls preload="metadata" src="${esc(url)}"${alt ? ` aria-label="${esc(alt)}"` : ''}></audio>`;
}

function imgTag(url, alt, size) {
  const dims = size ? ` width="${size.width}" height="${size.height}"` : '';
  return `<img src="${esc(url)}" alt="${esc(alt ?? '')}"${dims} loading="lazy" decoding="async">`;
}

/** One image/video/audio alone in its paragraph. */
async function figureHtml(node) {
  const kind = kindOf(node.url);
  const caption = captionHtml(node.title);
  if (kind === 'audio') return `<figure class="media media-audio">${audioTag(node.url, node.alt)}${caption}</figure>`;
  if (kind === 'video') {
    // Orientation of videos is only known once metadata loads (src/scripts/media.ts).
    return `<figure class="media media-video is-unknown">${videoTag(node.url, node.alt, node.title)}${caption}</figure>`;
  }
  const size = await probeImage(node.url);
  const cls = size ? `is-${orientation(size.width, size.height)}` : 'is-unknown';
  const style = size ? ` style="--w:${size.width}px;--ar:${+(size.width / size.height).toFixed(4)}"` : '';
  return `<figure class="media media-image ${cls}"${style}>${imgTag(node.url, node.alt, size)}${caption}</figure>`;
}

/**
 * Two or more images/videos on consecutive lines. One HTML structure, two presentations
 * (global.css picks by input device, src/scripts/gallery-stack.ts adds behaviour):
 *
 *  - mouse (desktop): Telegram-style albums (album-layout.mjs). The mosaic is computed here
 *    from the image sizes read at build time and written as percentages (--x/--y/--w/--h)
 *    inside album boxes of fixed aspect ratio, so it needs no script. More than ten pictures
 *    become several albums of even size. Captions sit on their own picture.
 *  - touch (phones, tablets): a stack of cards. Its height must never change, or the text
 *    below would jump, so it is fixed by the HTML too: --min-ar (the narrowest picture; left
 *    out when a shape is unknown, and CSS then reserves the maximum), and all captions in one
 *    slot as tall as the longest.
 */
const pct = (v, total) => `${+((v / total) * 100).toFixed(3)}%`;
const CORNER = '6px';

/**
 * Mouse hover: how much a picture grows, and from where (transform-origin), so small ones
 * grow more and edge pictures grow towards the inside: at most 2% of the album's width past
 * its sides (within the article card's padding, never over the sidebar), 6% above/below.
 */
function hoverFit(x, y, w, h, W, H) {
  const target = Math.min(1.28, Math.max(1.1, 1.06 + 0.24 * (1 - Math.sqrt((w * h) / (W * H)))));
  const ox = W > w ? x / (W - w) : 0.5;
  const oy = H > h ? y / (H - h) : 0.5;
  // Growth past each edge must stay within this margin.
  const mx = 0.02 * W; // <= ~26px on the widest column: inside the article card's 30px padding
  const my = 0.06 * H;
  // A side that grows by (scale - 1) * size * share must fit in `room`.
  const limit = (room, size, share) => (share > 0 ? 1 + room / (size * share) : Infinity);
  const scale = Math.min(
    target,
    limit(x + mx, w, ox),
    limit(W - x - w + mx, w, 1 - ox),
    limit(y + my, h, oy),
    limit(H - y - h + my, h, 1 - oy),
  );
  return { hs: +Math.max(1.03, scale).toFixed(3), ox: `${+(ox * 100).toFixed(1)}%`, oy: `${+(oy * 100).toFixed(1)}%` };
}

async function galleryHtml(images) {
  let minAr = Infinity;
  let unknown = false;
  const captions = images.map((node) => (node.title && node.title !== 'loop' ? node.title : ''));
  const items = await Promise.all(
    images.map(async (node) => {
      const caption = captionHtml(node.title);
      if (kindOf(node.url) === 'video') {
        unknown = true; // shape known only once its metadata loads
        return { ratio: 16 / 9, ar: '', cls: 'gallery-item gallery-video', inner: `${videoTag(node.url, node.alt, node.title)}${caption}` };
      }
      const size = await probeImage(node.url);
      if (size) minAr = Math.min(minAr, size.width / size.height);
      else unknown = true;
      return {
        ratio: size ? size.width / size.height : 0, // unknown: a square in the album
        ar: size ? `--ar:${size.width}/${size.height};` : '',
        cls: 'gallery-item',
        inner: `${imgTag(node.url, node.alt, size)}${caption}`,
      };
    }),
  );

  let offset = 0;
  const albums = splitAlbums(items.length).map((count) => {
    const group = items.slice(offset, (offset += count));
    const { width, height, items: rects } = layoutAlbum(group.map((i) => i.ratio));
    const cells = group.map((item, k) => {
      const { x, y, w, h } = rects[k];
      // Round only the album's outer corners, like Telegram.
      const left = x === 0;
      const top = y === 0;
      const right = x + w >= width;
      const bottom = y + h >= height;
      const corner = (a, b) => (a && b ? CORNER : '0');
      const rad = `${corner(top, left)} ${corner(top, right)} ${corner(bottom, right)} ${corner(bottom, left)}`;
      const { hs, ox, oy } = hoverFit(x, y, w, h, width, height);
      const pos =
        `--x:${pct(x, width)};--y:${pct(y, height)};--w:${pct(w, width)};--h:${pct(h, height)};--rad:${rad};` +
        `--hs:${hs};--ox:${ox};--oy:${oy}`;
      return `<figure class="${item.cls}" style="${item.ar}${pos}">${item.inner}</figure>`;
    });
    return `<div class="album" style="--album-ar:${width}/${height}">${cells.join('')}</div>`;
  });

  const style = unknown ? '' : ` style="--min-ar:${+minAr.toFixed(4)}"`;
  const captionSlot = captions.some(Boolean)
    ? `<div class="gallery-captions">${captions.map((c, i) => `<p${i === 0 ? ' class="is-current"' : ''}>${esc(c)}</p>`).join('')}</div>`
    : '';
  return (
    `<div class="gallery" role="group" aria-label="图集，共 ${images.length} 张"${style}>` +
    `<div class="gallery-track" tabindex="0">${albums.join('')}</div>${captionSlot}</div>`
  );
}

/** An image inside running text: small ones (icons, emoji) stay inline, big ones break out. */
async function inlineImage(node) {
  const size = await probeImage(node.url);
  const small = size && size.height <= 64;
  const cls = small ? 'img-inline' : 'img-block';
  const dims = size ? ` width="${size.width}" height="${size.height}"` : '';
  return `<img class="${cls}" src="${esc(node.url)}" alt="${esc(node.alt ?? '')}"${dims} loading="lazy" decoding="async">`;
}

const isBlank = (n) => n.type === 'break' || (n.type === 'text' && n.value.trim() === '');

export const mediaEmbeds = defineMdastPlugin({
  name: 'kirikira-media-embeds',

  async paragraph(node) {
    const children = (node.children ?? []).filter((n) => !isBlank(n));
    if (!children.length) return;

    // Only images (each on its own line) -> figure or gallery
    if (children.every((n) => n.type === 'image')) {
      if (children.length === 1) return { type: 'html', value: await figureHtml(children[0]) };
      if (children.some((n) => kindOf(n.url) === 'audio')) {
        const figures = await Promise.all(children.map(figureHtml));
        return { type: 'html', value: figures.join('\n') };
      }
      return { type: 'html', value: await galleryHtml(children) };
    }

    // Images/videos mixed into running text: swap just those nodes
    if (children.some((n) => n.type === 'image')) {
      return {
        type: 'paragraph',
        children: await Promise.all(
          node.children.map(async (n) => {
            if (n.type !== 'image') return n;
            const kind = kindOf(n.url);
            if (kind === 'video') return { type: 'html', value: videoTag(n.url, n.alt, null) };
            if (kind === 'audio') return { type: 'html', value: audioTag(n.url, n.alt) };
            return { type: 'html', value: await inlineImage(n) };
          }),
        ),
      };
    }

    // A bare link alone in its paragraph -> embedded player
    if (children.length === 1 && children[0].type === 'link') {
      const only = children[0];
      const text = only.children?.length === 1 && only.children[0].type === 'text' ? only.children[0].value : null;
      if (text === null || text.trim() !== only.url) return;
      const embed = embedFor(only.url);
      if (!embed) return;
      const cls = embed.kind === 'music' ? 'embed embed-music' : 'embed';
      return {
        type: 'html',
        value:
          `<div class="${cls}"><iframe src="${esc(embed.src)}" title="${embed.title}" loading="lazy" ` +
          `allow="encrypted-media; fullscreen; picture-in-picture" allowfullscreen ` +
          `referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"></iframe></div>`,
      };
    }
  },
});

/** Lazy-load every Markdown image. */
export const lazyImages = defineHastPlugin({
  name: 'kirikira-lazy-images',
  element: {
    filter: ['img'],
    visit(node, ctx) {
      if (node.properties.loading === undefined) ctx.setProperty(node, 'loading', 'lazy');
      if (node.properties.decoding === undefined) ctx.setProperty(node, 'decoding', 'async');
    },
  },
});
