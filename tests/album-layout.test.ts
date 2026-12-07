import { describe, expect, it } from 'vitest';
import { ALBUM_MAX_WIDTH, ALBUM_SPACING, layoutAlbum, splitAlbums } from '../src/lib/markdown/album-layout.mjs';

const W = ALBUM_MAX_WIDTH;
const sp = ALBUM_SPACING;

describe('layoutAlbum (Telegram media-group rules)', () => {
  it('stacks two similar wide pictures', () => {
    const { items } = layoutAlbum([16 / 9, 16 / 9]);
    expect(items[0]).toMatchObject({ x: 0, y: 0, w: W });
    expect(items[1]).toMatchObject({ x: 0, w: W, y: items[0].h + sp });
  });

  it('puts two portraits side by side at one height, filling the width', () => {
    const { items, width } = layoutAlbum([3 / 4, 3 / 4]);
    expect(items[0].y).toBe(0);
    expect(items[1].y).toBe(0);
    expect(items[0].h).toBe(items[1].h);
    expect(items[1].x + items[1].w).toBe(W);
    expect(width).toBe(W);
  });

  it('gives a landscape and a portrait widths by shape', () => {
    const { items } = layoutAlbum([3 / 2, 3 / 4]);
    expect(items[0].w).toBeGreaterThan(items[1].w);
    expect(items[0].h).toBe(items[1].h);
  });

  it('three pictures: a tall first one on the left, else the first one across the top', () => {
    const tall = layoutAlbum([9 / 16, 3 / 2, 1]).items;
    expect(tall[0]).toMatchObject({ x: 0, y: 0 });
    expect(tall[1].x).toBe(tall[2].x);
    expect(tall[2].y).toBeGreaterThan(tall[1].y);
    const wide = layoutAlbum([3 / 2, 1, 3 / 4]).items;
    expect(wide[0]).toMatchObject({ x: 0, y: 0, w: W });
    expect(wide[1].y).toBe(wide[2].y);
  });

  it('four pictures with a wide first one: it goes across the top, three below (the screenshot)', () => {
    const { items } = layoutAlbum([16 / 9, 3 / 4, 3 / 4, 3 / 4]);
    expect(items[0]).toMatchObject({ x: 0, y: 0, w: W });
    expect(new Set(items.slice(1).map((i) => i.y)).size).toBe(1);
    expect(items[3].x + items[3].w).toBe(W);
  });

  it('five or more pictures go into rows of at most three, each row filling the width', () => {
    const { items } = layoutAlbum([1.5, 1.5, 0.75, 1.33, 1, 1.78, 0.56]);
    const rows = new Map<number, typeof items>();
    for (const i of items) rows.set(i.y, [...(rows.get(i.y) ?? []), i]);
    for (const row of rows.values()) {
      expect(row.length).toBeLessThanOrEqual(3);
      const last = row[row.length - 1];
      expect(last.x + last.w).toBe(W);
    }
  });

  it('treats unknown sizes as squares', () => {
    expect(layoutAlbum([0, Number.NaN])).toEqual(layoutAlbum([1, 1]));
  });

  it('never produces empty, overflowing or overlapping cells (random shape mixes)', () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const shapes = [9 / 16, 2 / 3, 3 / 4, 1, 4 / 3, 3 / 2, 16 / 9, 2.4, 3.2];
    for (let run = 0; run < 3000; run++) {
      const n = 2 + Math.floor(rand() * 9);
      const ratios = Array.from({ length: n }, () => shapes[Math.floor(rand() * shapes.length)] * (0.9 + rand() * 0.2));
      const { items, width, height } = layoutAlbum(ratios);
      expect(items).toHaveLength(n);
      for (const [k, a] of items.entries()) {
        expect(a.w, JSON.stringify({ ratios, a })).toBeGreaterThan(0);
        expect(a.h, JSON.stringify({ ratios, a })).toBeGreaterThan(0);
        expect(a.x + a.w).toBeLessThanOrEqual(width);
        expect(a.y + a.h).toBeLessThanOrEqual(height);
        for (const b of items.slice(k + 1)) {
          const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
          expect(overlap, JSON.stringify({ ratios, a, b })).toBe(false);
        }
      }
    }
  });
});

describe('splitAlbums', () => {
  it('keeps up to ten pictures in one album and splits longer galleries evenly', () => {
    expect(splitAlbums(2)).toEqual([2]);
    expect(splitAlbums(10)).toEqual([10]);
    expect(splitAlbums(11)).toEqual([6, 5]);
    expect(splitAlbums(13)).toEqual([7, 6]);
    expect(splitAlbums(16)).toEqual([8, 8]);
    expect(splitAlbums(21)).toEqual([7, 7, 7]);
  });
});
