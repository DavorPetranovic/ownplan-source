/**
 * Which solids are the site rather than the building. One rule, for the width
 * of exterior elevations and for the box new ones are set out around.
 *
 * Site is:
 * - terrain, planting, imported models, fences, retaining walls and landscape
 *   objects;
 * - anything on a layer whose name starts with a site word ({@link isSiteLayerName});
 * - a plain solid more than {@link WIDE_TIMES} times as wide as the widest
 *   connected part of the building, with its top below that part's top: a
 *   river bed, a road, a lawn, steps of contours. Neighbours stand apart, so
 *   they do not add up to one wide building. Until the building has a closed
 *   floor or room it counts as at least {@link LEAST_BUILDING} wide. A slab
 *   that walls, structure or stairs stand on directly is building, unless the
 *   building has a floor of its own there: the plate, the lawn or the contour
 *   step under or round that floor is site.
 * Neighbours on a context layer are not site: an elevation that shows them
 * reaches them.
 */
import { LEVEL_0_ID, type Id, type SceneModel } from '../types';
import type { MeshData } from '../mesh/extrude';
import type { RenovationAware } from '../renovation';
import { terrainMesh } from '../terrain/triangulate';
import { storeyWallUnion } from '../wall/enclosure';

interface Job {
  solidId: string;
  meshes: readonly MeshData[];
}

/**
 * The element a job belongs to: the part before a `/` (group or wall of an
 * opening, or a free opening itself) or a `#` (part or copy index) is the
 * owner's id.
 */
export const jobOwner = (m: SceneModel, solidId: string): (RenovationAware & { layerId?: Id }) | undefined => {
  const id = solidId.split('/')[0].split('#')[0];
  return (
    m.extrusions[id] ??
    m.revolves[id] ??
    m.sweeps[id] ??
    m.lofts[id] ??
    m.walls[id] ??
    m.terrains[id] ??
    m.groups[id] ??
    m.stairs?.[id] ??
    m.roofs?.[id] ??
    m.structuralMembers?.[id] ??
    m.importedModels?.[id] ??
    m.railings?.[id] ??
    m.openings?.[id] ??
    m.freeforms?.[id] ??
    m.plants?.[id]
  );
};

/** The solid a job of a group draws (`group/member`), or null. */
const memberOf = (m: SceneModel, solidId: string) => {
  const id = solidId.split('/')[1]?.split('#')[0];
  return id ? m.extrusions[id] ?? m.revolves[id] ?? null : null;
};

/** The site word first, after a number, a one-letter discipline code or a status. */
const SITE_LAYER =
  /^(?:\d+[-_ .]+)?(?:[a-z][-_ .]+)?(?:(?:existing|proposed|new)[-_ .]+)?(?:site|landscape|landscaped|landscaping|terrain|topo|topography|topographic|topographical)(?:[-_ ]*works?)?(?![a-z])(.*)$/i;
/** What follows the site word when the layer holds a building on the site. */
const BUILDING_WORD = /(?:^|[^a-z])(?:office|building|house|home|dwelling|shed|hut|cabin|garage|accommodation|structure|block(?![-_ ]*paving))s?(?![a-z])/i;

/**
 * True for a layer whose name starts with a site word: "Site", "L-SITE",
 * "01 Site", "Site contours", "Existing landscape", "Topographic survey". Not
 * when it goes on to name a building ("Site office", "Site - House").
 */
export const isSiteLayerName = (name: string | undefined): boolean => {
  const rest = SITE_LAYER.exec(name?.trim() ?? '');
  return !!rest && !BUILDING_WORD.test(rest[1]);
};

const onSiteLayer = (m: SceneModel, layerId: Id | undefined): boolean => !!layerId && isSiteLayerName(m.layers[layerId]?.name);

/** [minX, minY, maxX, maxY, maxZ, minZ] of a mesh; the gathered meshes are never written in place. */
export type MeshBox = [number, number, number, number, number, number];
const meshBoxes = new WeakMap<MeshData, MeshBox>();
export const meshBox = (mesh: MeshData): MeshBox => {
  let b = meshBoxes.get(mesh);
  if (!b) {
    b = [Infinity, Infinity, -Infinity, -Infinity, -Infinity, Infinity];
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < b[0]) b[0] = p[i];
      if (p[i + 1] < b[1]) b[1] = p[i + 1];
      if (p[i] > b[2]) b[2] = p[i];
      if (p[i + 1] > b[3]) b[3] = p[i + 1];
      if (p[i + 2] > b[4]) b[4] = p[i + 2];
      if (p[i + 2] < b[5]) b[5] = p[i + 2];
    }
    meshBoxes.set(mesh, b);
  }
  return b;
};

const boxOf = (meshes: readonly MeshData[]): MeshBox => {
  const out: MeshBox = [Infinity, Infinity, -Infinity, -Infinity, -Infinity, Infinity];
  for (const mesh of meshes) grow(out, meshBox(mesh));
  return out;
};
const grow = (out: MeshBox, b: MeshBox): void => {
  out[0] = Math.min(out[0], b[0]);
  out[1] = Math.min(out[1], b[1]);
  for (const i of [2, 3, 4]) out[i] = Math.max(out[i], b[i]);
  out[5] = Math.min(out[5], b[5]);
};
const boxAround = (boxes: readonly MeshBox[]): MeshBox => {
  const out = boxOf([]);
  for (const b of boxes) grow(out, b);
  return out;
};
const widthOf = (b: MeshBox): number => Math.max(b[2] - b[0], b[3] - b[1]);

/** A plain solid is site when it is more than this many times as wide as the widest connected part of the building. */
export const WIDE_TIMES = 5;
/** With no closed floor or room yet the building counts as this wide (mm), so the first wall drawn makes no site of what comes next. */
const LEAST_BUILDING = 10000;
/** A plain solid this tall (mm) stands up: a building block to measure by. A flat one is not. Slab tops nearer than this are of one storey. */
const STANDING = 2000;
/** Parts this near to each other (mm) are one building. */
const TOUCH = 100;
/** A slab that carries the building is no thicker than this, and what stands on it has its foot this near its top (mm). */
const SLAB_MAX = 600;
const FOOT_TOL = 50;
/** Walls that close round less than this each way (mm) make a shaft, not a room. */
const ROOM_LEAST = 1000;
/** How far a solid may rise over ground level and still lie on it (mm). */
const LOW_RISE = 300;

/** Ground level: the ground storey, or the top of the terrain where that is higher. */
const groundTop = (m: SceneModel): number => {
  let z = m.levels[LEVEL_0_ID]?.elevation ?? 0;
  for (const t of Object.values(m.terrains)) {
    const mesh = terrainMesh(t);
    if (mesh) z = Math.max(z, meshBox(mesh)[4]);
  }
  return z;
};

/** The extrusion a job draws, on its own or in a group. */
const extrusionOf = (m: SceneModel, solidId: string) =>
  m.extrusions[solidId.split('/')[0].split('#')[0]] ?? m.extrusions[solidId.split('/')[1]?.split('#')[0]];

/** Whether a job is a plain solid that may be shaped ground: not a typed slab or building part, a wall, a stair and so on. */
const plainSolid = (m: SceneModel, solidId: string): boolean => {
  const id = solidId.split('/')[0].split('#')[0];
  const ex = extrusionOf(m, solidId);
  if (ex) return !ex.slabTypeId && !ex.part;
  return !!(m.revolves[id] ?? m.sweeps[id] ?? m.lofts[id] ?? m.freeforms?.[id] ?? memberOf(m, solidId));
};

/** The widest group of boxes that touch one another, with its members. */
const widestPart = (boxes: readonly MeshBox[]): { box: MeshBox; members: MeshBox[] } => {
  const sorted = [...boxes].sort((a, b) => a[0] - b[0]);
  const parent = sorted.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length && sorted[j][0] <= a[2] + TOUCH; j++) {
      const b = sorted[j];
      if (b[1] <= a[3] + TOUCH && b[3] >= a[1] - TOUCH && b[5] <= a[4] + TOUCH && b[4] >= a[5] - TOUCH) parent[root(j)] = root(i);
    }
  }
  const parts = new Map<number, { box: MeshBox; members: MeshBox[] }>();
  sorted.forEach((b, i) => {
    let part = parts.get(root(i));
    if (!part) parts.set(root(i), (part = { box: boxOf([]), members: [] }));
    grow(part.box, b);
    part.members.push(b);
  });
  let out = { box: boxOf([]), members: [] as MeshBox[] };
  for (const part of parts.values()) if (out.members.length === 0 || widthOf(part.box) > widthOf(out.box)) out = part;
  return out;
};

/** Whether the plan point lies within the outline of a mesh. */
const coversPoint = ({ positions: p, indices: ix }: MeshData, x: number, y: number): boolean => {
  for (let t = 0; t < ix.length; t += 3) {
    const [a, b, c] = [ix[t] * 3, ix[t + 1] * 3, ix[t + 2] * 3];
    const side = (i: number, j: number): number => (p[j] - p[i]) * (y - p[i + 1]) - (p[j + 1] - p[i + 1]) * (x - p[i]);
    const [s0, s1, s2] = [side(a, b), side(b, c), side(c, a)];
    if (s0 + s1 + s2 !== 0 && ((s0 >= 0 && s1 >= 0 && s2 >= 0) || (s0 <= 0 && s1 <= 0 && s2 <= 0))) return true;
  }
  return false;
};

type Part = ReturnType<typeof widestPart>;

/** Whether the walls, structure and stairs of the part stand on this solid: a slab with its top at their feet, under most of those that start there. */
const carries = (job: Job, box: MeshBox, part: Part): boolean => {
  if (box[4] - box[5] > SLAB_MAX) return false;
  const feet = part.members.filter((b) => Math.abs(b[5] - box[4]) <= FOOT_TOL);
  const on = feet.filter((b) => job.meshes.some((mesh) => coversPoint(mesh, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2)));
  return on.length > 0 && on.length * 2 >= feet.length;
};

/** Whether the part has a floor of its own at height z: slabs of that storey that reach over half of it each way. */
const hasFloor = (floors: readonly MeshBox[], part: Part, z: number): boolean => {
  const [x0, y0, x1, y1] = part.box;
  const over = boxOf([]);
  for (const f of floors) {
    if (Math.abs(f[4] - z) >= STANDING) continue;
    const cut: MeshBox = [Math.max(f[0], x0), Math.max(f[1], y0), Math.min(f[2], x1), Math.min(f[3], y1), f[4], f[5]];
    if (cut[0] < cut[2] && cut[1] < cut[3]) grow(over, cut);
  }
  return (over[2] - over[0]) * 2 >= x1 - x0 && (over[3] - over[1]) * 2 >= y1 - y0;
};

/**
 * Whether a plain solid is a floor of the part by itself: no thicker than a
 * slab, reaching over half of the part each way, its top no lower than the
 * feet of the walls. Furniture is too small for that, footings lie below.
 */
const isFloor = (box: MeshBox, part: Part): boolean =>
  box[4] - box[5] <= SLAB_MAX && (part.members.length === 0 || (box[4] >= part.box[5] - FOOT_TOL && hasFloor([box], part, box[4])));

/** Whether walls close round a room within the plan of the box (a fence round the building closes round more). */
const hasRoom = (m: SceneModel, [x0, y0, x1, y1]: MeshBox): boolean =>
  [...new Set([LEVEL_0_ID, ...Object.keys(m.levels)])].some((level) =>
    (storeyWallUnion(m, level) ?? []).some((piece) =>
      piece.holes.some((hole) => {
        const xs = hole.map((p) => p[0]);
        const ys = hole.map((p) => p[1]);
        const [a, b, c, d] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
        return a >= x0 && b >= y0 && c <= x1 && d <= y1 && c - a >= ROOM_LEAST && d - b >= ROOM_LEAST;
      }),
    ),
  );

/** `jobs` without the plain solids far wider than the building. `beside` is what else is drawn, to measure by when there is no building. */
const withoutWideGround = <J extends Job>(m: SceneModel, jobs: readonly J[], beside: readonly Job[]): readonly J[] => {
  const built: MeshBox[] = [];
  /** The walls, structure and stairs, and the slabs that are floors. */
  const standing: MeshBox[] = [];
  const floors: MeshBox[] = [];
  const plain: { job: J; box: MeshBox; stands: boolean }[] = [];
  let widest = 0;
  /** The widest single thing of the building: its widest part is no narrower. */
  let least = 0;
  for (const job of jobs) {
    const box = boxOf(job.meshes);
    if (!(box[0] <= box[2])) continue;
    if (plainSolid(m, job.solidId)) {
      plain.push({ job, box, stands: box[4] - box[5] >= STANDING });
      widest = Math.max(widest, widthOf(box));
      continue;
    }
    built.push(box);
    least = Math.max(least, widthOf(box));
    const id = job.solidId.split('/')[0].split('#')[0];
    if (m.walls[id] || m.structuralMembers?.[id] || m.stairs?.[id]) standing.push(box);
    else if (extrusionOf(m, job.solidId)?.slabTypeId) floors.push(box);
  }
  if (widest <= WIDE_TIMES * least) return jobs;
  // What stands up first, narrowest first: one that counts as building is what the next is measured by.
  plain.sort((a, b) => Number(b.stands) - Number(a.stands) || widthOf(a.box) - widthOf(b.box));
  if (built.length === 0 && !plain[0].stands) for (const job of beside) built.push(boxOf(job.meshes));
  const frame = widestPart(standing);
  let room: boolean | null = null;
  const closed = (): boolean =>
    (frame.members.length ? hasFloor(floors, frame, frame.box[5]) : floors.length > 0) || (room ??= standing.length > 0 && hasRoom(m, boxAround(standing)));
  const site = new Set<J>();
  let part: Part | null = null;
  for (const { job, box, stands } of plain) {
    const width = widthOf(box);
    if (stands && width <= WIDE_TIMES * least) {
      built.push(box);
      part = null;
      continue;
    }
    part ??= widestPart(built);
    const wide = width > WIDE_TIMES * widthOf(part.box) && (width > WIDE_TIMES * LEAST_BUILDING || closed());
    const carrying = !stands && carries(job, box, frame) && !hasFloor(floors, frame, box[4]);
    if (wide && !carrying && box[4] < part.box[4]) {
      site.add(job);
      continue;
    }
    if (isFloor(box, frame)) floors.push(box);
    if (stands || carrying || built.length === 0) {
      built.push(box);
      least = Math.max(least, width);
      part = null;
    }
  }
  return site.size ? jobs.filter((j) => !site.has(j)) : jobs;
};

/** What a job that is always site is (terrain and planting aside, which a building is never measured by); null for any other. */
const siteKind = (m: SceneModel, job: Job): 'ground' | 'beside' | null => {
  const id = job.solidId.split('/')[0].split('#')[0];
  if (m.terrains[id] || m.plants?.[id]) return 'ground';
  return m.importedModels?.[id] || m.walls[id]?.siteKind || m.groups[id]?.category === 'landscape' ? 'beside' : null;
};

/**
 * The jobs that are the building, what is always site taken out. `beside` holds what is drawn and is never the
 * building. With only solids on a site layer left, those are the building when
 * one of them stands above the ground or nothing else is drawn; else there is
 * no building to frame.
 */
const buildingJobs = <J extends Job>(m: SceneModel, jobs: readonly J[], beside: readonly Job[]): readonly J[] => {
  const built = jobs.filter((j) => !onSiteLayer(m, jobOwner(m, j.solidId)?.layerId) && !onSiteLayer(m, memberOf(m, j.solidId)?.layerId));
  const out = withoutWideGround(m, built.length === jobs.length ? jobs : built, beside);
  if (out.length || jobs.length === 0) return out;
  if (beside.length === 0) return withoutWideGround(m, jobs, beside);
  const top = groundTop(m) + LOW_RISE;
  return jobs.some((j) => boxOf(j.meshes)[4] > top) ? withoutWideGround(m, jobs, beside) : [];
};

/** Of everything a section draws, the jobs that are the building (the rule at the top). */
export const framedJobs = <J extends Job>(m: SceneModel, jobs: readonly J[]): readonly J[] => {
  const beside: J[] = [];
  const rest = jobs.filter((j) => {
    const kind = siteKind(m, j);
    if (kind === 'beside') beside.push(j);
    return !kind;
  });
  return buildingJobs(m, rest, beside);
};

/** The fences, retaining walls and landscape objects: what new elevations are set out around while there is no building. */
export const siteWorkJobs = <J extends Job>(m: SceneModel, jobs: readonly J[]): readonly J[] =>
  jobs.filter((j) => siteKind(m, j) === 'beside' && !m.importedModels?.[j.solidId]);
