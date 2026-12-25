/**
 * Level choice, as pure functions. Level codes: 0 and 1 are meshes, 2.. are
 * voxel levels from finest. Distances are straight-line distances to the
 * plant, so turning the camera in place never changes a level.
 */
import { LEVEL_MESH0, LEVEL_MESH1, LEVEL_VOXEL0, type PlantKind, type PlantManifest, type Quality } from '../types';

/** A level is left only when the neighbour is this much better. */
export const HYSTERESIS = 0.1;
/** State of a plant that has not been planned yet. */
export const LEVEL_NONE = 255;
/** Room for both meshes and every voxel level a pack may hold. */
export const MAX_LEVELS = 16;

/** What the planner needs to know about one species, at scale 1. */
export interface SpeciesLod {
  heightMm: number;
  /** The size that decides between mesh and voxels: the voxel box for trees and shrubs, as a low wide bush shows squares long before its height says so. */
  sizeMm: number;
  /** Largest horizontal distance of any plant point from the origin. */
  radiusMm: number;
  /** Voxel cell size per voxel level, finest first. */
  cellMm: Float64Array;
  /** Triangles per mesh level; 0 where the pack has no such mesh. */
  triangles: [number, number];
  /** Plants of long leaves, which need more detail than a tree crown of their size. */
  fine: boolean;
}

/**
 * Long smooth leaves break into dots where a tree crown still looks whole, so
 * these kinds stay meshes to a smaller size and then use smaller voxels.
 */
const FINE: Record<PlantKind, boolean> = { tree: false, shrub: false, plant: true, grass: true };
/** The voxel limit of a fine plant, as a share of a tree's. */
const FINE_VOXEL = 0.67;
/** The same where voxels are coarse: a plume drawn in squares of over 2 pixels looks torn. */
const FINE_VOXEL_COARSE = 0.45;
/** A fine plant asks for its mesh as if it were this much nearer: it needs it more, and costs a tenth of a tree's. */
export const FINE_FIRST = 10;

/** The smallest mesh of this species on screen, pixels of `sizeMm`. */
export function meshLimit(s: SpeciesLod, q: Quality): number {
  return s.fine ? q.minFinePx : q.minMeshPx;
}

/** The largest voxel of this species on screen, pixels. */
export function voxelLimit(s: SpeciesLod, voxelPx: number): number {
  return s.fine ? voxelPx * (voxelPx > 2 ? FINE_VOXEL_COARSE : FINE_VOXEL) : voxelPx;
}

export function speciesLod(m: PlantManifest): SpeciesLod {
  const { min, max } = m.boundsMm;
  const triangles: [number, number] = [0, 0];
  for (const mesh of m.meshes) triangles[mesh.lod] = Math.round(mesh.indexCount / 3);
  const heightMm = Math.max(m.heightMm, max[2], 1);
  const finest = m.voxels.levels[0];
  const fine = FINE[m.kind];
  return {
    heightMm,
    sizeMm: fine || !finest ? heightMm : Math.max(heightMm, finest.cellMm * finest.res),
    radiusMm: Math.hypot(Math.max(-min[0], max[0]), Math.max(-min[1], max[1])),
    cellMm: Float64Array.from(m.voxels.levels, (l) => l.cellMm),
    triangles,
    fine,
  };
}

/** Pixels covered by 1 mm at a distance of 1 mm. */
export function pixelFactor(projectionYScale: number, viewportPx: number): number {
  return Math.abs(projectionYScale) * viewportPx * 0.5;
}

/** Size on screen in device pixels. */
export function projectedPx(sizeMm: number, distMm: number, factor: number): number {
  return (sizeMm * factor) / Math.max(distMm, 1);
}

/**
 * Voxel level index: the coarsest whose cell is at most `voxelPx` on screen.
 * `pxPerMm` is already multiplied by the plant's scale. `current` is the level
 * index in use, or -1; going coarser waits until the cell is 10% under the
 * limit, so the limit itself is never exceeded by waiting.
 */
export function voxelLevel(cellMm: Float64Array, pxPerMm: number, voxelPx: number, current: number): number {
  let best = 0;
  for (let i = cellMm.length - 1; i > 0; i--) {
    const limit = i > current && current >= 0 ? voxelPx * (1 - HYSTERESIS) : voxelPx;
    if (cellMm[i] * pxPerMm <= limit) {
      best = i;
      break;
    }
  }
  return best;
}

/** Below this size on screen a plant is not a mesh. A plant that is one keeps it 10% longer. */
export function meshCandidate(heightPx: number, minMeshPx: number, current: number): boolean {
  return heightPx >= (current <= LEVEL_MESH1 ? minMeshPx * (1 - HYSTERESIS) : minMeshPx);
}

/** Size on screen, in multiples of `minMeshPx`, from which the full mesh shows more than the light one. */
export const FULL_MESH = 2.5;

/** Whether the full mesh is worth its triangles. A plant that has it keeps it 10% longer. */
export function fullCandidate(heightPx: number, minMeshPx: number, current: number): boolean {
  return heightPx >= FULL_MESH * (current === LEVEL_MESH0 ? minMeshPx * (1 - HYSTERESIS) : minMeshPx);
}

/**
 * A costly mesh asks as if it were farther, a cheap one as if it were nearer:
 * a tree behind the fence costs as much as ten bushes before the eye.
 */
export function costFactor(triangles: number): number {
  return Math.min(1.5, Math.max(0.6, (triangles / 20_000) ** 0.3));
}

/** Distance used for ranking: plants already drawn better rank a little nearer. */
export function rankDistance(distMm: number, current: number): number {
  if (current === LEVEL_MESH0) return distMm * (1 - HYSTERESIS) * (1 - HYSTERESIS);
  if (current === LEVEL_MESH1) return distMm * (1 - HYSTERESIS);
  return distMm;
}

/**
 * Spend the triangle budget on candidates sorted nearest first.
 *
 * Writes LEVEL_MESH0, LEVEL_MESH1 or LEVEL_NONE (stays voxels) per candidate.
 * Each step is a prefix of the order, so a farther plant is never drawn better
 * than a nearer one. Returns the triangles spent.
 *
 * `tri0` and `tri1` hold the triangles of each candidate's two meshes; 0 means
 * the pack has no such mesh. `lightShare` of the budget spreads the light mesh
 * before any plant gets the full one.
 */
export function spendTriangles(
  n: number,
  tri0: ArrayLike<number>,
  tri1: ArrayLike<number>,
  budget: number,
  out: Uint8Array,
  lightShare = 0.6,
): number {
  out.fill(LEVEL_NONE, 0, n);
  let spent = 0;
  let assigned = 0;
  const light = (i: number) => tri1[i] || tri0[i];

  const spread = (limit: number) => {
    while (assigned < n) {
      const t = light(assigned);
      if (spent + t > limit) return;
      spent += t;
      out[assigned] = tri1[assigned] ? LEVEL_MESH1 : LEVEL_MESH0;
      assigned++;
    }
  };

  spread(budget * lightShare);
  for (let i = 0; i < assigned; i++) {
    if (!tri0[i] || out[i] === LEVEL_MESH0) continue;
    const extra = tri0[i] - tri1[i];
    if (spent + extra > budget) {
      break;
    }
    spent += extra;
    out[i] = LEVEL_MESH0;
  }
  // Whatever the full meshes left over carries the light mesh further out.
  spread(budget);
  return spent;
}

/** A level code the species really has, nearest to the one asked for. */
export function availableLevel(s: SpeciesLod, level: number): number {
  const voxels = s.cellMm.length;
  if (level >= LEVEL_VOXEL0 && voxels > 0) return Math.min(level, LEVEL_VOXEL0 + voxels - 1);
  if (level <= LEVEL_MESH1 && s.triangles[level]) return level;
  if (s.triangles[0]) return LEVEL_MESH0;
  if (s.triangles[1]) return LEVEL_MESH1;
  return LEVEL_VOXEL0;
}

/** Points a shadow map may draw, all plants together. */
export function shadowPointBudget(voxelPx: number): number {
  return voxelPx < 2.5 ? 4_000_000 : 1_000_000;
}

/** Without a known shadow texel: a level that keeps trunks and crowns solid at a low cost. */
export const DEFAULT_SHADOW_LEVEL = 2;

/**
 * Voxel level index each species casts its shadow with into the map over
 * everything. It depends on the map's texel and on the number of casters,
 * never on the viewer. The near map chooses per plant (casters.ts).
 * `texelMm` 0 means unknown.
 */
export function shadowLevels(
  species: readonly { cellMm: Float64Array; counts: ArrayLike<number>; meanScale: number; plants: number }[],
  texelMm: number,
  pointBudget: number,
): number[] {
  const levels = species.map((s) => {
    const last = s.cellMm.length - 1;
    if (texelMm <= 0) return Math.min(DEFAULT_SHADOW_LEVEL, last);
    let best = 0;
    for (let i = last; i > 0; i--) {
      if (s.cellMm[i] * s.meanScale <= 1.5 * texelMm) {
        best = i;
        break;
      }
    }
    return best;
  });
  // Too many points: coarsen the most expensive species first.
  for (;;) {
    let total = 0;
    let worst = -1;
    let worstCost = 0;
    species.forEach((s, i) => {
      const cost = s.plants * (s.counts[levels[i]] ?? 0);
      total += cost;
      if (cost > worstCost && levels[i] < s.cellMm.length - 1) {
        worstCost = cost;
        worst = i;
      }
    });
    if (total <= pointBudget || worst < 0) return levels;
    levels[worst]++;
  }
}
