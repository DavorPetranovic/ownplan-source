/**
 * The ground under a plant, read from the slabs and terrains of the model.
 * Heights are derived on read, so an edit of either moves every plant on it.
 *
 * A plant stands on the highest slab of its own storey at its foot, else on
 * the terrain, else at its storey's height. An area lies on the slabs of its
 * storey when they carry most of it, else on the terrain; the parts with
 * nothing under them lie at its storey's height.
 *
 * A slab carries planting only where the terrain does not cover it: where a
 * slab runs on into a bank, or the water of a river under it, it is no floor,
 * and what is drawn there stands on the terrain. A slab one can walk under is
 * no floor at all (floors.ts).
 *
 * That is all there is to it: a record says something else (`Plant.ground`,
 * `PlantingArea.standsOn`) only where the user chose, so a paste, a storey
 * moved or gone and an undo have nothing to keep in step.
 *
 * Where several terrains overlap, finished ground goes before existing ground,
 * then the highest wins. A terrain cut by a solid operation is read as cut.
 */
import { LEVEL_0_ID, type Id, type Plant, type PlantingArea, type SceneModel, type Terrain } from '../types';
import { booleanTargetIds } from '../boolean/display2d';
import { terrainCutSurfaces } from '../terrain/cutSurfaces';
import { terrainBaseMesh, terrainSampler, tinGrid } from '../terrain/triangulate';
import type { MeshData } from '../mesh/extrude';
import { boxOf, boxesMeet, floorOf, slabFloors, storeyOf, type SlabFloor, type SlabTop } from './floors';

/** Ground height at a plan point (world mm), or null where there is none. */
export interface GroundReader {
  (x: number, y: number): number | null;
  /**
   * The objects the heights come from: the same list = the same ground (memo
   * key). Terrains, the surfaces a solid operation left of one, and marks that
   * stand for slab tops and draw nothing. The reader of a model reads the
   * terrains alone; its list also names the tops under planting. The reader of
   * an area on slabs names the tops near it, and the terrains where one is high
   * enough to cover a top.
   */
  parts: readonly object[];
  /** Of the reader of a model: the slabs of a storey, and the reader of the terrains alone. `areaGround` chooses between them. */
  floor?: (levelId?: Id) => SlabFloor;
  terrain?: GroundReader;
  /** Of the reader of an area on slabs: the tops near it, and the terrains that may cover them. */
  slabs?: SlabFloor & { terrain: GroundReader };
}

type Cut = { kind: string; positions: Float32Array; indices: Uint32Array }[];
const cutMemo = new WeakMap<object, (x: number, y: number) => number | null>();

/** The surface a solid operation left: the surviving top first, then the earth it exposed. */
const cutSampler = (surfaces: Cut): ((x: number, y: number) => number | null) => {
  const hit = cutMemo.get(surfaces);
  if (hit) return hit;
  const grids = [...surfaces]
    .sort((a, b) => Number(b.kind === 'top') - Number(a.kind === 'top'))
    .map((s) => tinGrid({ positions: s.positions, indices: s.indices } satisfies MeshData));
  const at = (x: number, y: number): number | null => {
    for (const g of grids) {
      const z = g.zAt(x, y);
      if (z !== null) return z;
    }
    return null;
  };
  cutMemo.set(surfaces, at);
  return at;
};

const noGround: GroundReader = Object.assign(() => null, { parts: [] as const });

/** Which of two terrains is the ground where both lie: the one that ranks higher. */
export const terrainRank = (t: Terrain): number => (t.ground === 'finished' ? 1 : 0);

const terrainReader = (model: SceneModel): GroundReader => {
  const terrains = Object.values(model.terrains);
  if (terrains.length === 0) return noGround;
  const targets = Object.keys(model.solidOps).length > 0 ? booleanTargetIds(model) : new Set<Id>();
  const parts: object[] = [];
  const readers = [...terrains]
    .sort((a, b) => terrainRank(b) - terrainRank(a))
    .map((t) => {
      const cut = targets.has(t.id) ? terrainCutSurfaces(model, t) : null;
      parts.push(cut ?? t);
      return { rank: terrainRank(t), at: cut ? cutSampler(cut) : terrainSampler(t) };
    });
  const at = (x: number, y: number): number | null => {
    let best: number | null = null;
    let bestRank = -1;
    for (const r of readers) {
      if (best !== null && r.rank < bestRank) break;
      const z = r.at(x, y);
      if (z !== null && (best === null || z > best)) {
        best = z;
        bestRank = r.rank;
      }
    }
    return best;
  };
  return Object.assign(at, { parts });
};

const peaks = new WeakMap<object, number>();

/** The highest point of a terrain, or of what a solid operation left of it. */
const peakOf = (part: object): number => {
  let peak = peaks.get(part);
  if (peak !== undefined) return peak;
  peak = -Infinity;
  const meshes = Array.isArray(part) ? (part as Cut) : [terrainBaseMesh(part as Terrain)];
  for (const mesh of meshes) for (let i = 2; mesh && i < mesh.positions.length; i += 3) peak = Math.max(peak, mesh.positions[i]);
  peaks.set(part, peak);
  return peak;
};

/** How far the terrain may rise over the top of a slab that still carries planting (mm). */
export const COVER = 50;

/** The highest top over a point, unless the terrain covers it there. */
const carrierAt = (floor: SlabFloor, terrain: GroundReader, x: number, y: number): SlabTop | null => {
  const top = floor.at(x, y);
  return top && (terrain(x, y) ?? -Infinity) <= top.z + COVER ? top : null;
};

type Outline = Pick<PlantingArea, 'boundary' | 'holes'>;

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean => a === b || (a.length === b.length && a.every((v, i) => v === b[i]));

/** The slabs this far around an area count as near it: a view draws its rim past the outline (mm). */
const REACH = 2500;

const nearAreas = new WeakMap<object, { boundary: unknown; floor: SlabFloor; near: SlabFloor }>();

/** The tops of a floor near an area, as a floor of their own: the same one while none of them changes. */
const nearArea = (area: Outline, floor: SlabFloor): SlabFloor => {
  const { boundary } = area;
  const was = nearAreas.get(area);
  const before = was?.boundary === boundary ? was : undefined;
  if (before?.floor === floor) return before.near;
  const [x0, y0, x1, y1] = boxOf(boundary);
  const tops = floor.tops.filter((t) => boxesMeet(t.box, [x0 - REACH, y0 - REACH, x1 + REACH, y1 + REACH]));
  const near = before && before.near.storey === floor.storey && sameList(before.near.tops, tops) ? before.near : floorOf(floor.storey, tops);
  nearAreas.set(area, { boundary, floor, near });
  return near;
};

/** One reader for many points of one model. Called, it reads the terrains. */
export const groundReader = (model: SceneModel): GroundReader => {
  const terrain = terrainReader(model);
  const floor = slabFloors(model);
  const storeys = new Set<Id>();
  const under = new Set<SlabTop>();
  for (const p of Object.values(model.plants ?? {})) {
    const top = p.ground ? null : floor(p.levelId).at(p.position[0], p.position[1]);
    if (!top) continue;
    storeys.add(storeyOf(model.levels, p.levelId));
    under.add(top);
  }
  for (const a of Object.values(model.plantingAreas ?? {})) {
    if (a.standsOn) continue;
    storeys.add(storeyOf(model.levels, a.levelId));
    for (const top of nearArea(a, floor(a.levelId)).tops) under.add(top);
  }
  // In the order of the floors, which no edit of the planting changes.
  const slabs = under.size === 0 ? [] : [...storeys].sort().flatMap((id) => floor(id).tops.filter((t) => under.has(t)).map((t) => t.mark));
  return Object.assign((x: number, y: number) => terrain(x, y), { parts: [...terrain.parts, ...slabs], floor, terrain });
};

/**
 * `kept`, the reader of an earlier model, while the ground under all planting
 * is the same as that of `next`; else `next`. It answers from the newest slabs
 * from then on, so a plant that moves later is read right as well.
 */
export const keptReader = (kept: GroundReader | null, next: GroundReader): GroundReader =>
  kept && sameList(kept.parts, next.parts) ? Object.assign(kept, { floor: next.floor, terrain: next.terrain }) : next;

/** Elevation of a storey (the ground storey when absent). */
export const plantLevelZ = (model: Pick<SceneModel, 'levels'>, levelId?: Id): number => (model.levels[levelId ?? LEVEL_0_ID] ?? model.levels[LEVEL_0_ID])?.elevation ?? 0;

/** Lines read across an area, and points on each stretch of a line inside it. */
const ROWS = 16;
const STRETCH = 8;

/**
 * Points spread over the inside of an area, each with the length it stands for.
 * They follow its shape alone: a corner added on a straight edge moves none.
 */
const pointsWithin = ({ boundary, holes }: Outline): [x: number, y: number, weight: number][] => {
  const rings = [boundary, ...(holes ?? [])];
  let [low, high] = [Infinity, -Infinity];
  for (const [, y] of boundary) {
    low = Math.min(low, y);
    high = Math.max(high, y);
  }
  const out: [number, number, number][] = [];
  for (let k = 0; k < ROWS; k++) {
    const y = low + ((k + 0.5) * (high - low)) / ROWS;
    const shift = ((k + 0.5) * 0.618) % 1; // each line starts elsewhere, so the points do not stand in columns
    const xs: number[] = [];
    for (const r of rings)
      for (let i = 0, j = r.length - 1; i < r.length; j = i++)
        if (r[i][1] > y !== r[j][1] > y) xs.push(r[i][0] + ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]));
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const step = (xs[i + 1] - xs[i]) / STRETCH;
      for (let q = 0; q < STRETCH; q++) out.push([xs[i] + (q + shift) * step, y, step]);
    }
  }
  return out;
};

/** Whether a floor carries more than half of an area. */
const mostlyOn = (area: Outline, floor: SlabFloor, terrain: GroundReader): boolean => {
  let [on, all] = [0, 0];
  for (const [x, y, weight] of pointsWithin(area)) {
    all += weight;
    if (carrierAt(floor, terrain, x, y)) on += weight;
  }
  // Half and half is not most of it, whatever the sums round to.
  return on > all * (0.5 + 1e-6);
};

/** The slabs near an area with the terrain over them, as a ground: the top, or the terrain where it covers the top. */
const slabReader = (near: SlabFloor, terrain: GroundReader): GroundReader =>
  Object.assign(
    (x: number, y: number): number | null => {
      const top = near.at(x, y);
      if (!top) return null;
      const z = terrain(x, y);
      return z !== null && z > top.z + COVER ? z : top.z;
    },
    { parts: [...near.tops.map((t) => t.mark), ...terrain.parts], slabs: { ...near, terrain } },
  );

const onSlabs = new WeakMap<object, { holes: unknown; near: SlabFloor; over: readonly object[]; reader: GroundReader | null }>();

/** The ground of an area whose slabs carry most of it, else null. The same reader while its outline, the slabs near it and the terrain over them stay. */
const slabGround = (area: Outline, floor: SlabFloor, terrains: GroundReader): GroundReader | null => {
  const near = nearArea(area, floor);
  if (near.tops.length === 0) return null;
  const lowest = near.tops[near.tops.length - 1].z;
  const terrain = terrains.parts.some((p) => peakOf(p) > lowest + COVER) ? terrains : noGround;
  const was = onSlabs.get(area);
  if (was && was.holes === area.holes && was.near === near && sameList(was.over, terrain.parts)) return was.reader;
  const reader = mostlyOn(area, near, terrain) ? slabReader(near, terrain) : null;
  onSlabs.set(area, { holes: area.holes, near, over: terrain.parts, reader });
  return reader;
};

/**
 * The ground an area's skin and plants lie on, from the reader of its model:
 * the slabs of its storey, the terrain, or none for an area the user put on its
 * storey. Where the result reads null the area lies at its storey's height.
 */
export const areaGround = (area: Pick<PlantingArea, 'standsOn' | 'levelId' | 'boundary' | 'holes'>, reader: GroundReader): GroundReader => {
  if (area.standsOn === 'level') return noGround;
  const terrain = reader.terrain ?? reader;
  return (reader.floor && !area.standsOn ? slabGround(area, reader.floor(area.levelId), terrain) : null) ?? terrain;
};

type Standing = Pick<Plant, 'position' | 'levelId' | 'ground'>;

/** The height of the slab a plant stands on, when it stands on one. */
const slabUnder = (p: Standing, reader: GroundReader): number | undefined =>
  p.ground || !reader.floor ? undefined : carrierAt(reader.floor(p.levelId), reader, p.position[0], p.position[1])?.z;

/** The height of the terrain below a plant, unless the user put it on its storey. */
const terrainUnder = (p: Standing, reader: GroundReader): number | null => (p.ground === 'level' ? null : reader(p.position[0], p.position[1]));

/** The z a plant stands at, its own offset included. */
export const plantZ = (model: SceneModel, p: Standing & Pick<Plant, 'baseOffset'>, reader: GroundReader = groundReader(model)): number =>
  (slabUnder(p, reader) ?? terrainUnder(p, reader) ?? plantLevelZ(model, p.levelId)) + (p.baseOffset ?? 0);

/** What a plant or an area stands on in fact: 'terrain' also for an area that only partly lies on one. */
export const plantingStandsOn = (model: SceneModel, rec: Plant | PlantingArea, reader: GroundReader = groundReader(model)): 'slab' | 'terrain' | 'storey' => {
  if (!('boundary' in rec)) return slabUnder(rec, reader) !== undefined ? 'slab' : terrainUnder(rec, reader) !== null ? 'terrain' : 'storey';
  const ground = areaGround(rec, reader);
  if (ground.slabs) return 'slab';
  return ground.parts.length > 0 && pointsWithin(rec).some(([x, y]) => ground(x, y) !== null) ? 'terrain' : 'storey';
};

/** Hand the planting of storeys about to go to other storeys (`to`: old id to new). */
export const rehomePlanting = (model: SceneModel, to: ReadonlyMap<Id, Id>): void => {
  for (const rec of [...Object.values(model.plants ?? {}), ...Object.values(model.plantingAreas ?? {})]) {
    const home = to.get(rec.levelId ?? LEVEL_0_ID);
    if (home !== undefined) rec.levelId = home;
  }
};
