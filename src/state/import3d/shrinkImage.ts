/**
 * An image brought to fewer pixels so that every pixel of it counts for its
 * share. A browser asked for a smaller picture reads a few pixels around each
 * new one, whatever the size it comes from: fine grain turns into noise and fine
 * lines into a false pattern. Only an exact half comes out as an average.
 */

/** Anything drawImage accepts and that has pixel dimensions. */
export interface DrawableImage {
  width: number;
  height: number;
}

/** For each place along `to`: the first place along `from` it covers, and the share of each one from there on (together 1). */
const shares = (from: number, to: number): { at: number; share: number[] }[] => {
  const step = from / to;
  return Array.from({ length: to }, (_, i) => {
    const [a, b] = [i * step, Math.min(from, (i + 1) * step)];
    const at = Math.floor(a);
    const share: number[] = [];
    for (let k = at; k < b; k++) share.push((Math.min(k + 1, b) - Math.max(k, a)) / (b - a));
    return { at, share };
  });
};

/** Source rows read at once: an image is held in pieces, not as a whole. */
const ROWS = 512;

/**
 * The mean of the area each new pixel covers, red, green, blue and alpha. `rows`
 * gives the pixels of `n` rows from `y` on. A colour counts by its alpha, so what
 * stands behind a clear pixel does not show at an edge.
 */
export const areaAverage = (rows: (y: number, n: number) => Uint8ClampedArray, width: number, height: number, w: number, h: number): Uint8ClampedArray<ArrayBuffer> => {
  const out = new Uint8ClampedArray(w * h * 4);
  const [across, down] = [shares(width, w), shares(height, h)];
  const sum = new Float64Array(w * 4);
  let piece: Uint8ClampedArray = new Uint8ClampedArray();
  let [from, to] = [0, 0];
  for (let y = 0; y < h; y++) {
    sum.fill(0);
    for (const [k, part] of down[y].share.entries()) {
      const row = down[y].at + k;
      if (row >= to) {
        [from, to] = [row, Math.min(height, row + ROWS)];
        piece = rows(from, to - from);
      }
      const start = (row - from) * width * 4;
      for (let x = 0; x < w; x++) {
        const { at, share } = across[x];
        for (let j = 0; j < share.length; j++) {
          const p = start + (at + j) * 4;
          const alpha = part * share[j] * piece[p + 3];
          sum[x * 4] += alpha * piece[p];
          sum[x * 4 + 1] += alpha * piece[p + 1];
          sum[x * 4 + 2] += alpha * piece[p + 2];
          sum[x * 4 + 3] += alpha;
        }
      }
    }
    for (let x = 0; x < w * 4; x += 4) {
      const alpha = sum[x + 3];
      if (alpha === 0) continue;
      const o = y * w * 4 + x;
      for (let c = 0; c < 3; c++) out[o + c] = sum[x + c] / alpha;
      out[o + 3] = alpha;
    }
  }
  return out;
};

/** An empty canvas of `w` x `h`; null where there is none. */
const canvasOf = (w: number, h: number, read = false): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null => {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [w, h];
  const ctx = canvas.getContext('2d', { willReadFrequently: read });
  return ctx && { canvas, ctx };
};

/** `img` on a canvas of `w` x `h`, its own size or less; null where there is no canvas or it does not draw. */
export const drawScaled = (img: DrawableImage, w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null => {
  let from = img;
  try {
    // Exact halves are a matter of the browser; what is left over is summed here.
    while (from.width % 2 === 0 && from.height % 2 === 0 && from.width >= 2 * w && from.height >= 2 * h) {
      const half = canvasOf(from.width / 2, from.height / 2);
      if (!half) return null;
      half.ctx.imageSmoothingQuality = 'high';
      half.ctx.drawImage(from as unknown as CanvasImageSource, 0, 0, half.canvas.width, half.canvas.height);
      if (half.canvas.width === w && half.canvas.height === h) return half;
      from = half.canvas;
    }
    const out = canvasOf(w, h);
    if (!out) return null;
    if (from.width === w && from.height === h) {
      out.ctx.drawImage(from as unknown as CanvasImageSource, 0, 0);
      return out;
    }
    const piece = canvasOf(from.width, Math.min(from.height, ROWS), true);
    if (!piece) return null;
    const rows = (y: number, n: number): Uint8ClampedArray => {
      piece.ctx.clearRect(0, 0, piece.canvas.width, piece.canvas.height);
      piece.ctx.drawImage(from as unknown as CanvasImageSource, 0, -y);
      return piece.ctx.getImageData(0, 0, piece.canvas.width, n).data;
    };
    out.ctx.putImageData(new ImageData(areaAverage(rows, from.width, from.height, w, h), w, h), 0, 0);
    return out;
  } catch {
    return null;
  }
};
