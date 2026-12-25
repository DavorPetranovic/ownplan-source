/**
 * Close-up ground textures, drawn once on the CPU from small shapes (blades,
 * bark chips, pebbles). They repeat without seams and their mean tone is
 * exactly 1, so a texture that has blurred to its last mip level equals the
 * flat colour of the surface.
 */
import * as THREE from 'three';

export type GroundKind = 'lawn' | 'meadow' | 'bed' | 'gravel' | 'paving';

export interface CarpetPixels {
  /** RGBA: tone / 2, hue share, normal x, normal y (both * 0.5 + 0.5). */
  data: Uint8Array<ArrayBuffer>;
  res: number;
  sizeMm: number;
}

interface Recipe {
  sizeMm: number;
  count: number;
  length: [number, number];
  width: [number, number];
  /** Height difference along a piece, as a share of its length. */
  rise: number;
  /** Depth of the pile, mm. */
  pile: number;
  /** Tone of the bare bottom, and tone spread between pieces. */
  bottom: number;
  spread: number;
  round: boolean;
  /** How far the pieces tip their normals. */
  relief: number;
}

const RECIPES: Record<GroundKind, Recipe> = {
  lawn: {
    sizeMm: 640, count: 9000, length: [18, 44], width: [2.6, 4.6], rise: 0.5, pile: 26,
    bottom: 0.3, spread: 0.45, round: false, relief: 0.3,
  },
  meadow: {
    sizeMm: 1280, count: 6500, length: [60, 240], width: [3.5, 8], rise: 0.35, pile: 90,
    bottom: 0.3, spread: 0.5, round: false, relief: 0.3,
  },
  bed: {
    sizeMm: 800, count: 3600, length: [16, 62], width: [6, 19], rise: 0.12, pile: 26,
    bottom: 0.25, spread: 0.6, round: false, relief: 0.45,
  },
  gravel: {
    sizeMm: 520, count: 5200, length: [8, 19], width: [7, 15], rise: 0, pile: 9,
    bottom: 0.28, spread: 0.5, round: true, relief: 0.9,
  },
  paving: {
    sizeMm: 640, count: 14000, length: [2, 9], width: [2, 8], rise: 0, pile: 1,
    bottom: 0.96, spread: 0.16, round: true, relief: 0.04,
  },
};

/** Small seeded generator (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function drawCarpet(kind: GroundKind, res = 512, seed = 7): CarpetPixels {
  const r = RECIPES[kind];
  const rnd = seeded(seed * 97 + r.count);
  const n = res * res;
  const z = new Float32Array(n).fill(-1);
  const tone = new Float32Array(n).fill(r.bottom);
  const hue = new Float32Array(n).fill(0.5);
  const nx = new Float32Array(n);
  const ny = new Float32Array(n);
  const px = res / r.sizeMm;
  const between = (a: [number, number]) => a[0] + (a[1] - a[0]) * rnd();
  const wrap = (i: number) => ((i % res) + res) % res;
  for (let k = 0; k < r.count; k++) {
    const cx = rnd() * res;
    const cy = rnd() * res;
    const ang = rnd() * Math.PI * 2;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const L = between(r.length) * px * 0.5;
    const W = Math.max(0.6, between(r.width) * px * 0.5);
    const base = rnd() * r.pile;
    const rise = (r.rise * L) / px;
    const own = 1 + (rnd() - 0.5) * 2 * r.spread;
    const tint = rnd();
    // Pieces lie at their own small angle.
    const tipX = (rnd() - 0.5) * 2 * r.relief;
    const tipY = (rnd() - 0.5) * 2 * r.relief;
    const reach = Math.ceil(Math.hypot(L, W)) + 1;
    for (let dy = -reach; dy <= reach; dy++) {
      const row = wrap(Math.round(cy + dy)) * res;
      for (let dx = -reach; dx <= reach; dx++) {
        const u = (dx * c + dy * s) / L;
        const v = (-dx * s + dy * c) / W;
        let dome = 0;
        if (r.round) {
          const d = u * u + v * v;
          if (d > 1) continue;
          dome = Math.sqrt(1 - d);
        } else if (Math.abs(u) > 1 || Math.abs(v) > 1 - 0.175 * (u + 1)) continue;
        const height = base + rise * (u + 1) + dome * 4;
        const i = row + wrap(Math.round(cx + dx));
        if (height <= z[i]) continue;
        z[i] = height;
        // Deep pieces get less light; a round piece darkens to its rim.
        const depth = Math.min(1, height / (r.pile * 1.1));
        tone[i] = own * (0.45 + 0.75 * depth) * (r.round ? 0.7 + 0.3 * dome : 1);
        hue[i] = tint;
        nx[i] = r.round ? (c * u - s * v) * r.relief : tipX;
        ny[i] = r.round ? (s * u + c * v) * r.relief : tipY;
      }
    }
  }
  if (kind === 'paving') for (let i = 0; i < n; i++) tone[i] = 1 + (tone[i] - 1) * 0.22;

  const data = new Uint8Array(n * 4);
  encodeTone(tone, data);
  const signed = (v: number) => Math.round((Math.max(-1, Math.min(1, v)) * 0.5 + 0.5) * 255);
  for (let i = 0; i < n; i++) {
    data[4 * i + 1] = Math.round(hue[i] * 255);
    data[4 * i + 2] = signed(nx[i]);
    data[4 * i + 3] = signed(ny[i]);
  }
  return { data, res, sizeMm: r.sizeMm };
}

const drawn = new Map<GroundKind, CarpetPixels>();
/** The carpet of a kind, drawn when first asked for. One for all: areas that meet show no seam in it. */
export const carpetOf = (kind: GroundKind): CarpetPixels => {
  let p = drawn.get(kind);
  if (!p) drawn.set(kind, (p = drawCarpet(kind)));
  return p;
};

/** Writes tone / 2 to the red channel with a mean of 1 after clamping. */
function encodeTone(tone: Float32Array, data: Uint8Array): void {
  let gain = 1;
  for (let pass = 0; pass < 8; pass++) {
    let sum = 0;
    for (const t of tone) sum += Math.min(2, t * gain);
    gain *= tone.length / sum;
  }
  for (let i = 0; i < tone.length; i++) data[4 * i] = Math.round(Math.min(2, tone[i] * gain) * 127.5);
}

export function carpetTexture(p: CarpetPixels): THREE.DataTexture {
  const t = new THREE.DataTexture(p.data, p.res, p.res, THREE.RGBAFormat);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 16;
  t.needsUpdate = true;
  return t;
}
