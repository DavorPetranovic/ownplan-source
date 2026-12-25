/**
 * Who casts into the near shadow map, and with what.
 *
 * Every plant that can reach the map has a weight: the share of the map its
 * shadow takes, and how large that shadow stands before the eye. The weightiest
 * cast with their leaf mesh, within a fixed number of triangles. All others
 * cast voxels, each as fine as its own shadow can show: no finer than a texel,
 * than the soft edge the sun gives at that height, or than a few pixels of the
 * picture. Where that asks for more points than there are, all of them grow
 * coarser by the same step.
 *
 * A map that covers the whole model stands still while the view moves. As long as
 * all can cast what they ask for there, the choice leaves the eye out, and holds
 * from wherever one looks.
 *
 * Both choices have inertia and are made only when the near map is drawn anew,
 * so nothing switches while the map stands.
 */
import { INSTANCE_STRIDE, LEVEL_MESH1, LEVEL_VOXEL0, type Quality } from '../types';
import { sphereInside, type PlantGrid, type PlanView } from './cells';
import type { LevelMemory } from './levelMemory';
import { DEFAULT_SHADOW_LEVEL, HYSTERESIS, LEVEL_NONE, MAX_LEVELS, costFactor, shadowPointBudget, voxelLevel } from './planLod';
import { PrefixSorter } from './prefixSorter';

/** What one near map may draw. */
export interface ShadowBudget {
  triangles: number;
  points: number;
  /** A voxel in a shadow may be this large in the picture, pixels. */
  voxelPx: number;
}

/** Share of the triangle budget that shadow meshes may draw. */
const SHADOW_TRIANGLES = 0.5;

/** The same whatever the view shows: it depends on the quality alone (pure). */
export const shadowBudget = (q: Quality): ShadowBudget => ({
  triangles: q.triangleBudget * SHADOW_TRIANGLES,
  points: shadowPointBudget(q.voxelPx),
  voxelPx: q.voxelPx,
});

/** Where the map stands and who looks at it. */
export interface CasterAim {
  /** The four sides of the map, inside positive, or null where everything casts. */
  sides: Float64Array | null;
  /** Size of a texel, mm; 0 = unknown: everything casts at a fixed medium level. */
  texelMm: number;
  /** Unit vector towards the sun. */
  toSun: { x: number; y: number; z: number };
  /** Width of the half-shade per mm between caster and ground; 0 where the map is read with one width. */
  softness: number;
  /** The eye, or null: then all of the map counts alike. */
  eye: PlanView | null;
  /** The map covers the whole model: the eye is asked only where the budget does not hold what all ask for. */
  whole?: boolean;
}

/** Height of the middle of a crown, as a share of the plant's. */
const CROWN = 0.55;
/** The sun counts as no lower than this: a shadow many times longer than its tree is faint all along. */
const LOWEST_SUN = 0.15;
/** The eye comes no nearer to a shadow than this, mm: it stands that far above the ground. */
const NEAREST = 1_500;
/** How far past the picture's edge a shadow still counts in full, per mm of distance: it is there before a turn shows it. */
const BESIDE = 0.35;
/** What a shadow outside the picture counts, and how much coarser its voxels may be. */
const UNSEEN = 0.1;
const UNSEEN_COARSER = 3;
/** A plant that casts its mesh keeps it until another weighs this much more. */
export const KEEP_MESH = 1.35;
/** Shares of the point budget below which all voxels become finer again. */
const FINER_BELOW = 0.85;
/** Steps of the common coarsening to one voxel level: with several, one step changes a few plants and not all. */
const STEPS = 4;
const COARSEST = 12 * STEPS;

/** The largest voxel that does not show in a shadow, mm (pure). */
export const shadowCellLimit = (texelMm: number, softMm: number, pixelsMm: number): number => Math.max(1.5 * texelMm, softMm, pixelsMm);

/**
 * Weight of a shadow (pure). `share`: how much of it the map holds, 0..1;
 * `across` and `distance` in mm, the same unit; `cellMm` its finest voxel and
 * `limitMm` the largest that does not show: a plant whose voxels hardly show
 * gains little from its mesh.
 */
export const shadowWeight = (share: number, across: number, distance: number, cellMm: number, limitMm: number): number => {
  const size = across / distance;
  return share * size * size * Math.max(0, 1 - limitMm / cellMm);
};

/**
 * Hands `triangles` to the candidates in the order of their weight, those that
 * `held` one a little before others (pure). One that no longer fits is passed
 * over, so a smaller plant behind it can still have its mesh. A costly mesh
 * asks with less weight, as it does in the picture. Writes 1 or 0 per
 * candidate and returns the triangles spent.
 */
export function grantMeshes(
  n: number,
  weight: ArrayLike<number>,
  cost: ArrayLike<number>,
  held: ArrayLike<number>,
  triangles: number,
  out: Uint8Array,
  sorter = new PrefixSorter(n),
): number {
  let spent = 0;
  for (let i = 0; i < n; i++) {
    out[i] = 0;
    const w = (weight[i] * (held[i] ? KEEP_MESH : 1)) / costFactor(cost[i]) ** 2;
    // Steps of a hundredth, heaviest first; equal ones in the order they came.
    const rank = Math.min(8_000, Math.max(0, Math.round(4_000 - 64 * Math.log2(Math.max(w, 1e-30)))));
    sorter.keys[i] = rank * 16_777_216 + i;
  }
  sorter.sort(n);
  for (let k = 0; k < n; k++) {
    const i = sorter.keys[k] % 16_777_216;
    if (!(weight[i] > 0) || spent + cost[i] > triangles) continue;
    spent += cost[i];
    out[i] = 1;
  }
  return spent;
}

/**
 * The smallest common step that keeps `points(step)` within `budget`, from the
 * one in use (pure). It goes finer only with room to spare, or it would go to
 * and fro.
 */
export function commonStep(points: (step: number) => number, budget: number, current: number): number {
  let step = current;
  while (step < COARSEST && points(step) > budget) step++;
  if (step === current) while (step > 0 && points(step - 1) <= budget * FINER_BELOW) step--;
  return step;
}

const S = INSTANCE_STRIDE;

export class CasterPlan {
  /** Plants per species and level code of the last plan: LEVEL_MESH1 = the light mesh. */
  readonly counts: Int32Array;
  /** Triangles and points that the last plan draws. */
  triangles = 0;
  points = 0;
  /**
   * How far the eye was from the nearest shadow when the last plan chose by it,
   * mm; null when the plan holds for any eye.
   */
  eyeDistance: number | null = null;
  private step = 0;
  /** Level code per plant; LEVEL_NONE outside the map. */
  private state: Uint8Array;
  private next: Uint8Array;
  // The plants of the map, and what their voxels may measure, as a size per unit of scale.
  private near: Int32Array;
  private limit: Float64Array;
  private nearCount = 0;
  // Those that ask for their mesh.
  private asks: Int32Array;
  private weight: Float64Array;
  private cost: Float64Array;
  private held: Uint8Array;
  private granted: Uint8Array;
  private sorter: PrefixSorter;
  private cursor: Int32Array;

  constructor(
    private readonly grid: PlantGrid,
    /** Points per species and voxel level. */
    private readonly voxels: readonly ArrayLike<number>[],
  ) {
    const n = grid.count;
    this.counts = new Int32Array(grid.species.length * MAX_LEVELS);
    this.cursor = new Int32Array(this.counts.length);
    this.state = new Uint8Array(n).fill(LEVEL_NONE);
    this.next = new Uint8Array(n);
    this.near = new Int32Array(n);
    this.limit = new Float64Array(n);
    this.asks = new Int32Array(n);
    this.weight = new Float64Array(n);
    this.cost = new Float64Array(n);
    this.held = new Uint8Array(n);
    this.granted = new Uint8Array(n);
    this.sorter = new PrefixSorter(n);
  }

  /** Level code this plant casts with, or LEVEL_NONE. */
  levelAt(plant: number): number {
    return this.state[plant];
  }

  /** Notes the level of every plant in the map. `pictures`: a number per species of the grid. */
  tell(memory: LevelMemory, pictures: ArrayLike<number>): void {
    memory.make(this.nearCount);
    for (let i = 0; i < this.nearCount; i++) memory.note(this.grid.data, this.near[i], pictures[this.grid.data[this.near[i] * S + 7]], this.state[this.near[i]]);
  }

  /** After an edit: plants that stand where one stood keep what it had, so the rest of the shadows stay as they are. */
  adopt(before: CasterPlan, memory: LevelMemory, pictures: ArrayLike<number>): void {
    for (let p = 0; p < this.grid.count; p++) this.state[p] = memory.of(this.grid.data, p, pictures[this.grid.data[p * S + 7]]);
    this.step = before.step;
  }

  plan(aim: CasterAim, budget: ShadowBudget): void {
    const { grid, state, next } = this;
    if (aim.eye && aim.whole && this.grant({ ...aim, eye: null }, budget) && this.assign(0) <= budget.points) this.step = 0;
    else {
      this.grant(aim, budget);
      this.step = commonStep((step) => this.assign(step), budget.points, this.step);
    }
    this.points = this.assign(this.step);

    this.counts.fill(0);
    for (let i = 0; i < this.nearCount; i++) {
      const p = this.near[i];
      this.counts[grid.data[p * S + 7] * MAX_LEVELS + next[p]]++;
    }
    this.next = state;
    this.state = next;
  }

  /** Hands out the meshes. True when all that ask for one have it. */
  private grant(aim: CasterAim, budget: ShadowBudget): boolean {
    const { asks, granted, next } = this;
    const asking = this.gather(aim, budget);
    this.triangles = grantMeshes(asking, this.weight, this.cost, this.held, budget.triangles, granted, this.sorter);
    next.fill(LEVEL_NONE);
    let without = 0;
    for (let i = 0; i < asking; i++) {
      if (granted[i]) next[asks[i]] = LEVEL_MESH1;
      else without++;
    }
    return without === 0;
  }

  /** Lists the plants that reach the map and those that ask for a mesh. Returns the number of the latter. */
  private gather(aim: CasterAim, budget: ShadowBudget): number {
    const { grid } = this;
    const { sides, eye, texelMm } = aim;
    const up = Math.max(aim.toSun.z, LOWEST_SUN);
    this.nearCount = 0;
    let asking = 0;
    let nearest = Infinity;
    for (let c = 0; c < grid.cellCount; c++) {
      const b = grid.cellSphere;
      if (sides && !sphereInside(sides, 4, b[c * 4], b[c * 4 + 1], b[c * 4 + 2], b[c * 4 + 3])) continue;
      for (let r = grid.cellRun[c]; r < grid.cellRun[c + 1]; r++) {
        const sp = grid.species[grid.runSpecies[r]];
        const cost = sp.triangles[1] || sp.triangles[0];
        const cell = sp.cellMm[0];
        for (let p = grid.runStart[r]; p < grid.runStart[r + 1]; p++) {
          const o = p * S;
          const s = grid.data[o + 3];
          const x = grid.data[o];
          const y = grid.data[o + 1];
          const z = grid.data[o + 2];
          const high = sp.heightMm * s;
          const reach = grid.reachOf(sp, o) * s;
          // How deep the plant stands in the map, by the side it is nearest to.
          const ball = Math.hypot(reach, high / 2);
          let deep = ball;
          if (sides) {
            for (let i = 0; i < 16; i += 4) deep = Math.min(deep, sides[i] * x + sides[i + 1] * y + sides[i + 2] * (z + high / 2) + sides[i + 3]);
            if (deep < -ball) continue;
          }
          const n = this.nearCount++;
          this.near[n] = p;
          if (texelMm <= 0) {
            this.limit[n] = sp.cellMm[Math.min(DEFAULT_SHADOW_LEVEL, sp.cellMm.length - 1)];
            continue;
          }
          const across = sp.radiusMm * grid.data[o + 8] * s;
          const fall = CROWN * high;
          let distance = 1;
          let pixels = 0;
          let seen = true;
          if (eye) {
            // The shadow lies somewhere on the way from the crown to the ground: on the floor, a wall, a column.
            const along = fall / up;
            const gx = x - aim.toSun.x * along;
            const gy = y - aim.toSun.y * along;
            const t = Math.min(1, Math.max(0, ((eye.x - gx) * (x - gx) + (eye.y - gy) * (y - gy) + (eye.z - z) * fall) / ((x - gx) ** 2 + (y - gy) ** 2 + fall * fall + 1)));
            // The place on that way nearest to the eye.
            const nx = gx + t * (x - gx);
            const ny = gy + t * (y - gy);
            const nz = z + t * fall;
            const d = Math.hypot(eye.x - nx, eye.y - ny, eye.z - nz);
            distance = Math.max(NEAREST, d - 0.7 * across);
            nearest = Math.min(nearest, distance);
            const round = across + BESIDE * d;
            // A long shadow can cross the picture with both its ends outside.
            seen = sphereInside(eye.planes, 6, gx, gy, z, round) || sphereInside(eye.planes, 6, x, y, z + fall, round) || sphereInside(eye.planes, 6, nx, ny, nz, round);
            pixels = ((seen ? 1 : UNSEEN_COARSER) * budget.voxelPx * distance) / eye.factor;
          }
          const limit = shadowCellLimit(texelMm, aim.softness * fall, pixels);
          // Nobody looks: a map that is drawn with every frame. One level a species then, for the fewest draws.
          this.limit[n] = limit / (eye ? s : grid.meanScale[grid.runSpecies[r]]);
          if (!(cost > 0) || !(cell > 0)) continue;
          const held = this.state[p] === LEVEL_MESH1;
          const share = Math.min(1, (deep + ball) / (2 * ball));
          const weight = (seen ? 1 : UNSEEN) * shadowWeight(share, across, distance, cell * s, held ? limit * (1 - HYSTERESIS) : limit);
          if (!(weight > 0)) continue;
          this.asks[asking] = p;
          this.weight[asking] = weight;
          this.cost[asking] = cost;
          this.held[asking] = held ? 1 : 0;
          asking++;
        }
      }
    }
    this.eyeDistance = nearest < Infinity ? nearest : null;
    return asking;
  }

  /** Voxel levels for all that have no mesh, `step` steps coarser than they would be. Returns the points. */
  private assign(step: number): number {
    const { grid, state, next } = this;
    const coarser = 2 ** (step / STEPS);
    let points = 0;
    for (let i = 0; i < this.nearCount; i++) {
      const p = this.near[i];
      if (next[p] === LEVEL_MESH1) continue;
      const sp = grid.data[p * S + 7];
      const before = state[p];
      const current = before >= LEVEL_VOXEL0 && before !== LEVEL_NONE ? before - LEVEL_VOXEL0 : -1;
      const level = voxelLevel(grid.species[sp].cellMm, 1 / (this.limit[i] * coarser), 1, current);
      next[p] = LEVEL_VOXEL0 + level;
      points += this.voxels[sp][level] ?? 0;
    }
    return points;
  }

  /** Where the plants of a species and level begin in what `fill` writes. */
  startOf(species: number, level: number): number {
    let at = 0;
    for (let l = 0; l < level; l++) at += this.counts[species * MAX_LEVELS + l];
    return at;
  }

  /** Writes the plants of the last plan into one array per species, by level code. */
  fill(target: (species: number) => Float32Array): void {
    const { grid, state, cursor, counts } = this;
    for (let s = 0; s < grid.species.length; s++) {
      for (let l = 0, at = 0; l < MAX_LEVELS; l++) {
        cursor[s * MAX_LEVELS + l] = at;
        at += counts[s * MAX_LEVELS + l];
      }
    }
    for (let i = 0; i < this.nearCount; i++) {
      const o = this.near[i] * S;
      const species = grid.data[o + 7];
      const level = state[this.near[i]];
      const out = target(species);
      const t = cursor[species * MAX_LEVELS + level]++ * S;
      for (let k = 0; k < S; k++) out[t + k] = grid.data[o + k];
    }
  }
}
