/**
 * An image made smaller by a ratio that is no exact half: each new pixel is the
 * mean of the area it covers (src/state/import3d/shrinkImage.ts).
 */
import { describe, expect, it } from 'vitest';
import { areaAverage } from '../src/state/import3d/shrinkImage';

type Rgba = [number, number, number, number];
/** `w` x `h` pixels, given row by row as the browser gives them. */
const image = (w: number, h: number, at: (x: number, y: number) => Rgba) => {
  const all = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) all.set(at(x, y), (y * w + x) * 4);
  return { all, rows: (y: number, n: number) => all.slice(y * w * 4, (y + n) * w * 4) };
};
const grey = (v: number): Rgba => [v, v, v, 255];
const mean = (d: Uint8ClampedArray): number => d.reduce((s, v, i) => (i % 4 === 0 ? s + v : s), 0) / (d.length / 4);

describe('areaAverage', () => {
  it('each pixel counts for the share that is covered', () => {
    // 3 to 2: a new pixel takes one whole and half of the middle one.
    const { rows } = image(3, 1, (x) => grey([0, 90, 240][x]));
    expect([...areaAverage(rows, 3, 1, 2, 1)]).toEqual([...grey(30), ...grey(190)]);
  });

  it('is the mean over a whole block, in both directions', () => {
    let r = 7;
    const { all, rows } = image(90, 1200, () => grey((r = (r * 75 + 74) % 65537) % 256));
    const out = areaAverage(rows, 90, 1200, 30, 400);
    for (const [x, y] of [[0, 0], [29, 399], [12, 171], [3, 170]]) {
      let s = 0;
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) s += all[((y * 3 + j) * 90 + x * 3 + i) * 4];
      expect(Math.abs(out[(y * 30 + x) * 4] - s / 9)).toBeLessThanOrEqual(0.51);
    }
  });

  it('keeps the mean of fine stripes, and leaves no pattern at nearly half the size', () => {
    const stripes = (n: number) => image(n, 4, (x) => grey(x & 1 ? 255 : 0)).rows;
    const half = areaAverage(stripes(2047), 2047, 4, 1024, 2);
    expect(Math.abs(mean(half) - 127.5)).toBeLessThan(1);
    expect(Math.max(...half.filter((_, i) => i % 4 === 0)) - Math.min(...half.filter((_, i) => i % 4 === 0))).toBeLessThanOrEqual(2);
    expect(Math.abs(mean(areaAverage(stripes(1500), 1500, 4, 1024, 3)) - 127.5)).toBeLessThan(1);
  });

  it('the colour of a clear pixel does not count', () => {
    const { rows } = image(2, 1, (x) => (x ? [200, 100, 50, 255] : [0, 0, 0, 0]));
    expect([...areaAverage(rows, 2, 1, 1, 1)]).toEqual([200, 100, 50, 128]);
  });
});
