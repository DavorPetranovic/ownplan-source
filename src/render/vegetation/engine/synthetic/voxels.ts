/**
 * Voxel levels of the synthetic plant. The surface is sampled densely; a cell
 * is kept with a probability equal to how much of it blocks the view, then the
 * point size of each level is set so the picture covers what the mesh covers.
 */
import { VOXEL_STRIDE, type PackMaterial, type PackVoxelLevel, type Vec3 } from '../types';
import type { DensityField } from './density';
import { toSrgb, type PixelLevel } from './leafTexture';
import type { Random } from './random';

export interface BakeVertex {
  p: Vec3;
  n: Vec3;
  uv: [number, number];
  flex: number;
  /** Random per leaf card, 0 for wood. */
  leaf: number;
  /** Branch diameter, mm; 0 for leaves. */
  thick: number;
}

const LEVELS = [128, 64, 32, 16, 8, 4, 2];
/** From this opacity on, wood is always kept, so trunks have no holes. */
const SOLID_WOOD = 0.35;
/** Samples along one cell of the finest level. */
const SAMPLES_PER_CELL = 3;
const MASK = 224;
/** Brightness against the mesh, measured in the renderer over a front lit and a back lit view. */
const GAIN = 0.94;
// How a leaf is turned towards the crown; the mesh shader does the same.
const LEAF_FACING = 0.35;

interface Samples {
  count: number;
  p: Float32Array;
  n: Float32Array;
  rgb: Float32Array;
  flex: Float32Array;
  thick: Float32Array;
  wood: Uint8Array;
  /** Surface per sample, mm2. */
  area: Float32Array;
}

const linear = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function sampleSurface(
  vertices: readonly BakeVertex[],
  indices: readonly number[][],
  materials: readonly PackMaterial[],
  texture: PixelLevel,
  step: number,
  random: Random,
): Samples {
  const p: number[] = [];
  const n: number[] = [];
  const rgb: number[] = [];
  const flex: number[] = [];
  const thick: number[] = [];
  const wood: number[] = [];
  const areas: number[] = [];
  indices.forEach((list, m) => {
    const material = materials[m];
    for (let i = 0; i < list.length; i += 3) {
      const a = vertices[list[i]];
      const b = vertices[list[i + 1]];
      const c = vertices[list[i + 2]];
      const u = [0, 1, 2].map((k) => b.p[k] - a.p[k]);
      const v = [0, 1, 2].map((k) => c.p[k] - a.p[k]);
      const area =
        Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
      const want = area / (step * step);
      const count = Math.floor(want) + (random() < want % 1 ? 1 : 0);
      for (let s = 0; s < count; s++) {
        // R2 sequence: even cover without clumps.
        let x = (0.5 + (s + 1) * 0.7548776662) % 1;
        let y = (0.5 + (s + 1) * 0.5698402909) % 1;
        if (x + y > 1) {
          x = 1 - x;
          y = 1 - y;
        }
        const w = 1 - x - y;
        let color: readonly number[] = material.color;
        if (material.texture >= 0) {
          const tu = a.uv[0] * w + b.uv[0] * x + c.uv[0] * y;
          const tv = 1 - (a.uv[1] * w + b.uv[1] * x + c.uv[1] * y);
          const tx = Math.min(texture.width - 1, Math.floor(tu * texture.width));
          const ty = Math.min(texture.height - 1, Math.floor(tv * texture.height));
          const t = (ty * texture.width + tx) * 4;
          if (texture.data[t + 3] < material.alphaCutoff * 255) continue;
          color = material.color.map((value, k) => value * linear[texture.data[t + k]]);
        }
        for (let k = 0; k < 3; k++) {
          p.push(a.p[k] * w + b.p[k] * x + c.p[k] * y);
          n.push(a.n[k] * w + b.n[k] * x + c.n[k] * y);
          rgb.push(color[k]);
        }
        flex.push(a.flex * w + b.flex * x + c.flex * y);
        thick.push(a.thick);
        wood.push(material.role === 'wood' ? 1 : 0);
        areas.push(step * step);
      }
    }
  });
  return {
    count: flex.length,
    p: Float32Array.from(p),
    n: Float32Array.from(n),
    rgb: Float32Array.from(rgb),
    flex: Float32Array.from(flex),
    thick: Float32Array.from(thick),
    wood: Uint8Array.from(wood),
    area: Float32Array.from(areas),
  };
}

/** Three side views and one slanted from above, as right and up axes. */
const VIEWS: readonly (readonly [Vec3, Vec3])[] = [
  [[1, 0, 0], [0, 0, 1]],
  [[0, 1, 0], [0, 0, 1]],
  [[0.7071, 0.7071, 0], [0, 0, 1]],
  [[1, 0, 0], [0, 0.5, 0.866]],
];

/** Share of the mask that squares of this size cover, summed over the views. */
function covered(points: Float32Array, count: number, size: number, origin: Vec3, edge: number): number {
  const mask = new Uint8Array(MASK * MASK);
  const px = MASK / (edge * 1.5);
  const half = (size * px) / 2;
  let sum = 0;
  for (const [right, up] of VIEWS) {
    mask.fill(0);
    for (let i = 0; i < count; i++) {
      const x = points[i * 3] - origin[0] - edge / 2;
      const y = points[i * 3 + 1] - origin[1] - edge / 2;
      const z = points[i * 3 + 2] - origin[2] - edge / 2;
      const cx = (x * right[0] + y * right[1] + z * right[2]) * px + MASK / 2;
      const cy = (x * up[0] + y * up[1] + z * up[2]) * px + MASK / 2;
      const x0 = Math.max(0, Math.ceil(cx - half - 0.5));
      const x1 = Math.min(MASK - 1, Math.ceil(cx + half - 0.5) - 1);
      const y0 = Math.max(0, Math.ceil(cy - half - 0.5));
      const y1 = Math.min(MASK - 1, Math.ceil(cy + half - 0.5) - 1);
      for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) mask[yy * MASK + xx] = 1;
    }
    for (const v of mask) sum += v;
  }
  return sum / (MASK * MASK * VIEWS.length);
}

export function bakeVoxels(
  vertices: readonly BakeVertex[],
  indices: readonly number[][],
  materials: readonly PackMaterial[],
  texture: PixelLevel,
  origin: Vec3,
  edge: number,
  field: DensityField,
  random: Random,
): { bytes: ArrayBuffer; levels: PackVoxelLevel[] } {
  const step = edge / LEVELS[0] / SAMPLES_PER_CELL;
  const s = sampleSurface(vertices, indices, materials, texture, step, random);
  const target = covered(s.p, s.count, step * 1.4, origin, edge);
  const byRole = (wood: boolean) => materials.find((m) => (m.role === 'wood') === wood)!;

  const parts: Uint8Array[] = [];
  const levels: PackVoxelLevel[] = [];
  let offset = 0;
  for (const res of LEVELS) {
    const cell = edge / res;
    const ids = new Map<number, number>();
    const sampleCell = new Int32Array(s.count);
    for (let i = 0; i < s.count; i++) {
      const at = (k: number) => Math.min(res - 1, Math.max(0, Math.floor((s.p[i * 3 + k] - origin[k]) / cell)));
      const key = (at(2) * res + at(1)) * res + at(0);
      let id = ids.get(key);
      if (id === undefined) {
        id = ids.size;
        ids.set(key, id);
      }
      sampleCell[i] = id;
    }
    const n = ids.size;
    const area = [new Float32Array(n), new Float32Array(n)];
    const sum = [new Float32Array(n * 7), new Float32Array(n * 7)];
    const thickest = new Float32Array(n);
    for (let i = 0; i < s.count; i++) {
      const id = sampleCell[i];
      const w = s.wood[i];
      area[w][id] += s.area[i];
      thickest[id] = Math.max(thickest[id], s.thick[i]);
      const o = sum[w];
      for (let k = 0; k < 3; k++) {
        o[id * 7 + k] += s.rgb[i * 3 + k];
        o[id * 7 + 3 + k] += s.n[i * 3 + k];
      }
      o[id * 7 + 6] += s.flex[i];
    }

    const kept: Uint8Array[] = [];
    for (const [key, id] of ids) {
      // Leaves show both sides, so half their surface faces a view; a closed branch shows a quarter.
      const leaf = 1 - Math.exp((-0.5 * area[0][id]) / (cell * cell));
      const wood = 1 - Math.exp((-0.25 * area[1][id]) / (cell * cell));
      const solid = wood >= SOLID_WOOD || thickest[id] >= cell * 0.8;
      if (!solid && random() >= 1 - (1 - leaf) * (1 - wood)) continue;
      const isWood = solid || random() * (leaf + wood) < wood;
      const of = sum[isWood ? 1 : 0];
      const samples = area[isWood ? 1 : 0][id] / (step * step);
      const ix = key % res;
      const iy = Math.floor(key / res) % res;
      const iz = Math.floor(key / res / res);
      const mid: Vec3 = [origin[0] + (ix + 0.5) * cell, origin[1] + (iy + 0.5) * cell, origin[2] + (iz + 0.5) * cell];
      const crown = field.normal(mid);
      const own = [of[id * 7 + 3], of[id * 7 + 4], of[id * 7 + 5]];
      const length = Math.hypot(own[0], own[1], own[2]) || 1;
      const turn = isWood ? 1 : LEAF_FACING;
      const normal = crown.map((c, k) => c * (1 - turn) + (own[k] / length) * turn);
      const l = Math.hypot(...normal) || 1;

      const v = new Uint8Array(VOXEL_STRIDE);
      v[0] = ix;
      v[1] = iy;
      v[2] = iz;
      v[3] = Math.round(field.open(mid) * 255);
      for (let k = 0; k < 3; k++) {
        v[4 + k] = Math.round((normal[k] / l) * 127);
        v[8 + k] = Math.round(Math.min(1, toSrgb(of[id * 7 + k] / samples)) * 255);
      }
      v[7] = Math.round(byRole(isWood).translucency * 255);
      v[11] = Math.round((of[id * 7 + 6] / samples) * 255);
      kept.push(v);
    }
    for (let i = kept.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [kept[i], kept[j]] = [kept[j], kept[i]];
    }

    const points = new Float32Array(kept.length * 3);
    kept.forEach((v, i) => {
      for (let k = 0; k < 3; k++) points[i * 3 + k] = origin[k] + (v[k] + 0.5) * cell;
    });
    let low = 0.5;
    let high = 2.5;
    for (let k = 0; k < 10; k++) {
      const mid = (low + high) / 2;
      if (covered(points, kept.length, cell * mid, origin, edge) < target) low = mid;
      else high = mid;
    }

    const bytes = new Uint8Array(kept.length * VOXEL_STRIDE);
    kept.forEach((v, i) => bytes.set(v, i * VOXEL_STRIDE));
    parts.push(bytes);
    levels.push({ res, cellMm: cell, count: kept.length, byteOffset: offset, sizeScale: (low + high) / 2, gain: GAIN });
    offset += bytes.length;
  }
  const all = new Uint8Array(offset);
  parts.reduce((at, b) => (all.set(b, at), at + b.length), 0);
  return { bytes: all.buffer, levels };
}
