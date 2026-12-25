/** A painted spray of leaves with its mip levels: colour filled out under the gaps, coverage kept per level. */
import type { Random } from './random';

export interface PixelLevel {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

export function paintLeaves(size: number, cutoff: number, random: Random): PixelLevel[] {
  const rgb = new Float32Array(size * size * 3);
  const alpha = new Float32Array(size * size);
  const leaves: { x: number; y: number; cos: number; sin: number; long: number; wide: number; shade: number }[] = [];
  // A stem up the middle with leaves to both sides and one at the tip.
  for (let i = 0; i < 11; i++) {
    const t = i / 10;
    const side = i % 2 === 0 ? 1 : -1;
    const angle = i === 10 ? Math.PI / 2 : Math.PI / 2 - side * (1.05 - 0.45 * t);
    const long = (0.2 + 0.05 * random()) * (1 - 0.3 * t);
    const baseY = 0.1 + 0.6 * t;
    leaves.push({
      x: 0.5 + Math.cos(angle) * long,
      y: baseY + Math.sin(angle) * long,
      cos: Math.cos(angle),
      sin: Math.sin(angle),
      long,
      wide: long * 0.44,
      shade: 0.82 + 0.36 * random(),
    });
  }
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const i = py * size + px;
      const x = (px + 0.5) / size;
      const y = 1 - (py + 0.5) / size;
      let shade = 0.9;
      let vein = 0;
      let cover = y < 0.75 && Math.abs(x - 0.5) < 0.007 ? 1 : 0;
      for (const l of leaves) {
        const dx = x - l.x;
        const dy = y - l.y;
        const u = (dx * l.cos + dy * l.sin) / l.long;
        const v = (-dx * l.sin + dy * l.cos) / l.wide;
        const edge = 1 - u * u - Math.abs(v) ** 1.6;
        if (edge > 0) {
          cover = 1;
          shade = l.shade;
          vein = Math.abs(v) < 0.08 ? 1 : 0;
        }
      }
      alpha[i] = cover;
      rgb[i * 3] = toLinear((0.36 + 0.1 * vein) * shade);
      rgb[i * 3 + 1] = toLinear((0.47 + 0.1 * vein) * shade);
      rgb[i * 3 + 2] = toLinear((0.2 + 0.06 * vein) * shade);
    }
  }
  const covered = (a: Float32Array, scale: number) => {
    let n = 0;
    for (const v of a) if (v * scale >= cutoff) n++;
    return n / a.length;
  };
  const target = covered(alpha, 1);

  const levels: PixelLevel[] = [];
  let w = size;
  let c = rgb;
  let a = alpha;
  for (;;) {
    // Scale alpha so the cut keeps the same share of the picture as level 0.
    let low = 0.25;
    let high = 8;
    for (let k = 0; k < 18; k++) {
      const mid = (low + high) / 2;
      if (covered(a, mid) < target) low = mid;
      else high = mid;
    }
    const scale = levels.length === 0 ? 1 : high;
    const data = new Uint8ClampedArray(w * w * 4);
    for (let i = 0; i < w * w; i++) {
      for (let k = 0; k < 3; k++) data[i * 4 + k] = Math.round(toSrgb(c[i * 3 + k]) * 255);
      data[i * 4 + 3] = Math.round(Math.min(1, a[i] * scale) * 255);
    }
    levels.push({ data, width: w, height: w });
    if (w === 1) return levels;

    const half = w / 2;
    const nextC = new Float32Array(half * half * 3);
    const nextA = new Float32Array(half * half);
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        const o = y * half + x;
        let weight = 0;
        for (let k = 0; k < 4; k++) {
          const s = (y * 2 + (k >> 1)) * w + x * 2 + (k & 1);
          const g = a[s] + 1e-3;
          weight += g;
          nextA[o] += a[s] / 4;
          for (let j = 0; j < 3; j++) nextC[o * 3 + j] += c[s * 3 + j] * g;
        }
        for (let j = 0; j < 3; j++) nextC[o * 3 + j] /= weight;
      }
    }
    w = half;
    c = nextC;
    a = nextA;
  }
}
