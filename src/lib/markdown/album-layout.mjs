/**
 * Telegram-style album layout ("media group" mosaic) for galleries.
 *
 * Reimplemented from the rules of Telegram Desktop's grouped layout
 * (Telegram/SourceFiles/ui/grouped_layout.cpp, Ui::LayoutMediaGroup), with its constants
 * (chat.style: maxMediaSize 430, minPhotoSize 100, historyGroupSkip 4):
 *  - every item is classed by aspect ratio r = w / h: wide 'w' (r > 1.2), narrow 'n'
 *    (r < 0.8), square-ish 'q';
 *  - 2, 3 and 4 items get hand-tuned layouts (side by side, one big + the rest, ...);
 *  - 5+ items, or any ratio above 2, try every split into 2-4 rows of at most 3 items and
 *    keep the one whose total height is closest to 4/3 of the width (penalising rows thinner
 *    than the minimum and rows that get fuller towards the top).
 *
 * Pure function, run at build time: the result is written into the HTML as percentages, so
 * the browser needs no script for it and the album's height is fixed before anything loads.
 */

export const ALBUM_MAX_WIDTH = 430;
export const ALBUM_MIN_WIDTH = 100;
export const ALBUM_SPACING = 4;
/** Telegram's limit; longer galleries become several albums (see splitAlbums). */
export const ALBUM_MAX_ITEMS = 10;

const round = Math.round;
const idiv = (a, b) => Math.floor(a / b); // C++ integer division (all operands positive here)

/**
 * @param {number[]} ratios width / height of each item (0 or NaN = unknown, treated as square)
 * @returns {{ width: number, height: number, items: { x: number, y: number, w: number, h: number }[] }}
 */
export function layoutAlbum(ratios, maxWidth = ALBUM_MAX_WIDTH, minWidth = ALBUM_MIN_WIDTH, sp = ALBUM_SPACING) {
  const r = ratios.map((x) => (Number.isFinite(x) && x > 0 ? x : 1));
  const n = r.length;
  let rects;
  if (n === 0) rects = [];
  else if (n === 1) rects = [[0, 0, maxWidth, idiv(maxWidth, r[0])]];
  else if (n >= 5 || r.some((x) => x > 2)) rects = complex(r, maxWidth, minWidth, sp);
  else {
    const props = r.map((x) => (x > 1.2 ? 'w' : x < 0.8 ? 'n' : 'q')).join('');
    const avg = (1 + r.reduce((a, b) => a + b, 0)) / n;
    const maxHeight = maxWidth;
    rects =
      n === 2 ? two(r, props, avg, maxWidth, maxHeight, minWidth, sp)
      : n === 3 ? three(r, props, maxWidth, maxHeight, minWidth, sp)
      : four(r, props, maxWidth, maxHeight, minWidth, sp);
    // The hand-tuned formulas can degenerate for extreme shape mixes (a cell of size <= 0,
    // or wider than the album): fall back to the general row layout, which can't.
    if (rects.some(([x, y, w, h]) => w < 1 || h < 1 || x + w > maxWidth)) rects = complex(r, maxWidth, minWidth, sp);
  }
  const items = rects.map(([x, y, w, h]) => ({ x, y, w, h }));
  return {
    width: Math.max(0, ...items.map((i) => i.x + i.w)),
    height: Math.max(0, ...items.map((i) => i.y + i.h)),
    items,
  };
}

function two(r, props, avg, maxWidth, maxHeight, minWidth, sp) {
  if (props === 'ww' && avg > 1.4 && r[1] - r[0] < 0.2) {
    // Two similar wide pictures: one above the other.
    const width = maxWidth;
    const height = round(Math.min(width / r[0], width / r[1], idiv(maxHeight - sp, 2)));
    return [[0, 0, width, height], [0, height + sp, width, height]];
  }
  if (props === 'ww' || props === 'qq') {
    // Side by side, equal widths.
    const width = idiv(maxWidth - sp, 2);
    const height = round(Math.min(width / r[0], width / r[1], maxHeight));
    return [[0, 0, width, height], [width + sp, 0, width, height]];
  }
  // Side by side, widths by shape (two portraits fill the width at one height).
  const minimalWidth = round(minWidth * 1.5);
  const secondWidth = Math.min(
    round(Math.max(0.4 * (maxWidth - sp), (maxWidth - sp) / r[0] / (1 / r[0] + 1 / r[1]))),
    maxWidth - sp - minimalWidth,
  );
  const firstWidth = maxWidth - secondWidth - sp;
  const height = Math.min(maxHeight, round(Math.min(firstWidth / r[0], secondWidth / r[1])));
  return [[0, 0, firstWidth, height], [firstWidth + sp, 0, secondWidth, height]];
}

function three(r, props, maxWidth, maxHeight, minWidth, sp) {
  if (props[0] === 'n') {
    // A tall first picture on the left, the other two stacked on the right.
    const firstHeight = maxHeight;
    const thirdHeight = round(Math.min(idiv(maxHeight - sp, 2), (r[1] * (maxWidth - sp)) / (r[2] + r[1])));
    const secondHeight = firstHeight - thirdHeight - sp;
    const rightWidth = Math.max(minWidth, round(Math.min(idiv(maxWidth - sp, 2), Math.min(thirdHeight * r[2], secondHeight * r[1]))));
    const leftWidth = Math.min(round(firstHeight * r[0]), maxWidth - sp - rightWidth);
    return [
      [0, 0, leftWidth, firstHeight],
      [leftWidth + sp, 0, rightWidth, secondHeight],
      [leftWidth + sp, secondHeight + sp, rightWidth, thirdHeight],
    ];
  }
  // The first picture across the top, two below.
  const firstWidth = maxWidth;
  const firstHeight = round(Math.min(firstWidth / r[0], (maxHeight - sp) * 0.66));
  const secondWidth = idiv(maxWidth - sp, 2);
  const secondHeight = Math.min(maxHeight - firstHeight - sp, round(Math.min(secondWidth / r[1], secondWidth / r[2])));
  const thirdWidth = firstWidth - secondWidth - sp;
  return [
    [0, 0, firstWidth, firstHeight],
    [0, firstHeight + sp, secondWidth, secondHeight],
    [secondWidth + sp, firstHeight + sp, thirdWidth, secondHeight],
  ];
}

function four(r, props, maxWidth, maxHeight, minWidth, sp) {
  if (props[0] === 'w') {
    // A wide first picture across the top, three below.
    const w = maxWidth;
    const h0 = round(Math.min(w / r[0], (maxHeight - sp) * 0.66));
    const h = round((maxWidth - 2 * sp) / (r[1] + r[2] + r[3]));
    const w0 = Math.max(minWidth, round(Math.min((maxWidth - 2 * sp) * 0.4, h * r[1])));
    const w2 = round(Math.max(Math.max(minWidth, (maxWidth - 2 * sp) * 0.33), h * r[3]));
    const w1 = w - w0 - w2 - 2 * sp;
    const h1 = Math.min(maxHeight - h0 - sp, h);
    return [
      [0, 0, w, h0],
      [0, h0 + sp, w0, h1],
      [w0 + sp, h0 + sp, w1, h1],
      [w0 + sp + w1 + sp, h0 + sp, w2, h1],
    ];
  }
  // A tall first picture on the left, three stacked on the right.
  const h = maxHeight;
  const w0 = round(Math.min(h * r[0], (maxWidth - sp) * 0.6));
  const w = round((maxHeight - 2 * sp) / (1 / r[1] + 1 / r[2] + 1 / r[3]));
  const h0 = round(w / r[1]);
  const h1 = round(w / r[2]);
  const h2 = h - h0 - h1 - 2 * sp;
  const w1 = Math.max(minWidth, Math.min(maxWidth - w0 - sp, w));
  return [
    [0, 0, w0, h],
    [w0 + sp, 0, w1, h0],
    [w0 + sp, h0 + sp, w1, h1],
    [w0 + sp, h0 + h1 + 2 * sp, w1, h2],
  ];
}

function complex(ratios, maxWidth, minWidth, sp) {
  const n = ratios.length;
  const avgRaw = (1 + ratios.reduce((a, b) => a + b, 0)) / n;
  // Crop extreme shapes so rows stay reasonable (cells use object-fit: cover).
  const r = ratios.map((x) => (avgRaw > 1.1 ? Math.min(Math.max(x, 1), 2.75) : Math.min(Math.max(x, 0.6667), 1)));
  const maxHeight = idiv(maxWidth * 4, 3);
  const lineHeight = (offset, count) => {
    let sum = 0;
    for (let i = offset; i < offset + count; i++) sum += r[i];
    return (maxWidth - (count - 1) * sp) / sum;
  };

  const attempts = [];
  const add = (counts) => {
    let offset = 0;
    const heights = counts.map((c) => {
      const h = lineHeight(offset, c);
      offset += c;
      return h;
    });
    attempts.push({ counts, heights });
  };
  for (let first = 1; first !== n; first++) {
    const second = n - first;
    if (first > 3 || second > 3) continue;
    add([first, second]);
  }
  for (let first = 1; first !== n - 1; first++) {
    for (let second = 1; second !== n - first; second++) {
      const third = n - first - second;
      if (first > 3 || second > (avgRaw < 0.85 ? 4 : 3) || third > 3) continue;
      add([first, second, third]);
    }
  }
  for (let first = 1; first !== n - 1; first++) {
    for (let second = 1; second !== n - first; second++) {
      for (let third = 1; third !== n - first - second; third++) {
        const fourth = n - first - second - third;
        if (first > 3 || second > 3 || third > 3 || fourth > 3) continue;
        add([first, second, third, fourth]);
      }
    }
  }

  let best = null;
  let bestDiff = Infinity;
  for (const a of attempts) {
    const total = a.heights.reduce((x, y) => x + y, 0) + sp * (a.counts.length - 1);
    const bad1 = Math.min(...a.heights) < minWidth ? 1.5 : 1;
    const bad2 = a.counts.some((c, i) => i > 0 && a.counts[i - 1] > c) ? 1.5 : 1;
    const diff = Math.abs(total - maxHeight) * bad1 * bad2;
    if (diff < bestDiff) {
      bestDiff = diff;
      best = a;
    }
  }
  if (!best) throw new Error(`album layout: no row split for ${n} items (max 12)`);

  const rects = [];
  let index = 0;
  let y = 0;
  best.counts.forEach((count, row) => {
    const lh = best.heights[row];
    const height = round(lh);
    let x = 0;
    for (let col = 0; col < count; col++) {
      const width = col === count - 1 ? maxWidth - x : round(r[index] * lh);
      rects.push([x, y, width, height]);
      x += width + sp;
      index++;
    }
    y += height + sp;
  });
  return rects;
}

/**
 * Split a gallery into albums of at most ALBUM_MAX_ITEMS, as evenly as possible
 * (16 -> 8 + 8, 13 -> 7 + 6), so no album ends with a lonely leftover picture.
 * @returns {number[]} album sizes
 */
export function splitAlbums(n, max = ALBUM_MAX_ITEMS) {
  const count = Math.ceil(n / max);
  const base = Math.floor(n / count);
  return Array.from({ length: count }, (_, i) => base + (i < n % count ? 1 : 0));
}
