/**
 * What a place on a planted area knows about its surroundings, as one small
 * texture: how far it is from the outline, and how much tree stands over it.
 * Blades and ground read the same field, so height, density, worn spots and
 * fallen leaves change together and without a line.
 */
import * as THREE from 'three';
import { boundsOf, type Polygon } from './polygon';

export interface FieldTree {
  x: number;
  y: number;
  crownRadiusMm: number;
}

export interface GrassFieldOptions {
  areas: readonly Polygon[];
  holes?: readonly Polygon[];
  /** Open ground within holes. */
  islands?: readonly Polygon[];
  trees?: readonly FieldTree[];
  /** Wanted texel, mm. Grows when the texture would pass `maxSize`. Default 120. */
  texelMm?: number;
  maxSize?: number;
}

export interface GrassField {
  /** R = distance to the outline in metres, inside positive, up to FIELD_REACH_MM; G = cover by trees 0..1. */
  readonly texture: THREE.DataTexture;
  /** minX, minY, 1 / width, 1 / height. */
  readonly rect: THREE.Vector4;
  readonly texelMm: number;
  /** Signed distance (mm) and tree cover at a point: the shader's lookup, on the CPU. */
  at(x: number, y: number): { edgeMm: number; trees: number };
  /** Other trees over the same outline: the distances stay. The same trees cost nothing, and those before them little. */
  setTrees(trees: readonly FieldTree[]): void;
  dispose(): void;
}

/** Distances beyond this are not told apart. */
export const FIELD_REACH_MM = 6000;

export function bakeGrassField(o: GrassFieldOptions): GrassField {
  const holes = o.holes ?? [];
  const islands = o.islands ?? [];
  const b = boundsOf(o.areas.flat());
  const pad = FIELD_REACH_MM;
  const minX = b.minX - pad;
  const minY = b.minY - pad;
  const w = Math.max(1, b.maxX - b.minX + 2 * pad);
  const h = Math.max(1, b.maxY - b.minY + 2 * pad);
  const max = o.maxSize ?? 1024;
  const texel = Math.max(o.texelMm ?? 120, w / max, h / max);
  const nx = Math.max(2, Math.ceil(w / texel));
  const ny = Math.max(2, Math.ceil(h / texel));
  const dist = new Float32Array(nx * ny).fill(pad * pad);
  const col = (x: number): number => (x - minX) / texel - 0.5;
  const row = (y: number): number => (y - minY) / texel - 0.5;

  for (const ring of [...o.areas, ...holes, ...islands]) {
    for (let k = 0, l = ring.length - 1; k < ring.length; l = k++) {
      const [ax, ay] = ring[l];
      const [bx, by] = ring[k];
      const dx = bx - ax;
      const dy = by - ay;
      const long = dx * dx + dy * dy;
      if (long === 0) continue;
      const i0 = Math.max(0, Math.floor(col(Math.min(ax, bx) - pad)));
      const i1 = Math.min(nx - 1, Math.ceil(col(Math.max(ax, bx) + pad)));
      const j0 = Math.max(0, Math.floor(row(Math.min(ay, by) - pad)));
      const j1 = Math.min(ny - 1, Math.ceil(row(Math.max(ay, by) + pad)));
      for (let j = j0; j <= j1; j++) {
        const y = minY + (j + 0.5) * texel - ay;
        for (let i = i0; i <= i1; i++) {
          const x = minX + (i + 0.5) * texel - ax;
          const t = Math.min(1, Math.max(0, (x * dx + y * dy) / long));
          const ex = x - t * dx;
          const ey = y - t * dy;
          const d = ex * ex + ey * ey;
          const at = j * nx + i;
          if (d < dist[at]) dist[at] = d;
        }
      }
    }
  }

  /** Cover by trees, and the same as it goes to the texture. */
  interface Cover {
    list: readonly FieldTree[];
    trees: Float32Array;
    half: Uint16Array;
  }
  const cover = (trees: Float32Array, p: FieldTree): void => {
    const r = p.crownRadiusMm * 1.15;
    const i0 = Math.max(0, Math.floor(col(p.x - r)));
    const i1 = Math.min(nx - 1, Math.ceil(col(p.x + r)));
    const j0 = Math.max(0, Math.floor(row(p.y - r)));
    const j1 = Math.min(ny - 1, Math.ceil(row(p.y + r)));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const x = minX + (i + 0.5) * texel - p.x;
        const y = minY + (j + 0.5) * texel - p.y;
        const t = 1 - (x * x + y * y) / (r * r);
        if (t > 0) trees[j * nx + i] = 1 - (1 - trees[j * nx + i]) * (1 - Math.min(1, 1.4 * t) * 0.85);
      }
    }
  };
  const coverBy = (list: readonly FieldTree[]): Cover => {
    const trees = new Float32Array(nx * ny);
    for (const p of list) cover(trees, p);
    const half = new Uint16Array(nx * ny);
    for (let i = 0; i < trees.length; i++) if (trees[i] > 0) half[i] = THREE.DataUtils.toHalfFloat(trees[i]);
    return { list, trees, half };
  };
  const sameTrees = (a: readonly FieldTree[], b: readonly FieldTree[]): boolean =>
    a.length === b.length && a.every((p, i) => p.x === b[i].x && p.y === b[i].y && p.crownRadiusMm === b[i].crownRadiusMm);
  let now = coverBy(o.trees ?? []);
  /** The trees before these: a layer that is switched off comes back on. */
  let before: Cover | null = null;

  const data = new Uint16Array(nx * ny * 2);
  const values = new Float32Array(nx * ny);
  // Row by row: the texels between two crossings of a ring lie inside it.
  const mark = new Int32Array(nx);
  const fill = (ring: Polygon, y: number, value: number): void => {
    const cross: number[] = [];
    for (let k = 0, l = ring.length - 1; k < ring.length; l = k++) {
      const [ax, ay] = ring[l];
      const [bx, by] = ring[k];
      if (ay > y !== by > y) cross.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
    }
    cross.sort((p, q) => p - q);
    for (let k = 0; k + 1 < cross.length; k += 2) {
      const from = Math.max(0, Math.ceil(col(cross[k])));
      const to = Math.min(nx - 1, Math.floor(col(cross[k + 1])));
      for (let i = from; i <= to; i++) mark[i] += value;
    }
  };
  for (let j = 0; j < ny; j++) {
    const y = minY + (j + 0.5) * texel;
    mark.fill(0);
    for (const a of o.areas) fill(a, y, 1);
    for (const a of holes) fill(a, y, -1e4);
    for (const a of islands) fill(a, y, 1e4);
    for (let i = 0; i < nx; i++) {
      const at = j * nx + i;
      const inside = mark[i] > 0;
      values[at] = Math.sqrt(dist[at]) * (inside ? 1 : -1);
      data[2 * at] = THREE.DataUtils.toHalfFloat(values[at] / 1000);
      data[2 * at + 1] = now.half[at];
    }
  }
  const texture = new THREE.DataTexture(data, nx, ny, THREE.RGFormat, THREE.HalfFloatType);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return {
    texture,
    rect: new THREE.Vector4(minX, minY, 1 / (nx * texel), 1 / (ny * texel)),
    texelMm: texel,
    at(x, y) {
      const u = Math.min(nx - 1, Math.max(0, col(x)));
      const v = Math.min(ny - 1, Math.max(0, row(y)));
      const i = Math.min(nx - 2, Math.floor(u));
      const j = Math.min(ny - 2, Math.floor(v));
      const mix = (f: Float32Array): number =>
        (f[j * nx + i] * (1 - u + i) + f[j * nx + i + 1] * (u - i)) * (1 - v + j) +
        (f[(j + 1) * nx + i] * (1 - u + i) + f[(j + 1) * nx + i + 1] * (u - i)) * (v - j);
      return { edgeMm: mix(values), trees: mix(now.trees) };
    },
    setTrees(list) {
      if (sameTrees(list, now.list)) return;
      const next = before && sameTrees(list, before.list) ? before : coverBy(list);
      before = now;
      now = next;
      for (let i = 0; i < next.half.length; i++) data[2 * i + 1] = next.half[i];
      texture.needsUpdate = true;
    },
    dispose: () => texture.dispose(),
  };
}
